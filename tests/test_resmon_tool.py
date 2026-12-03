# -*- coding: utf-8 -*-
"""resmon_tool.py 的行为测试：子命令输出形状、路径脱敏、只读边界、Python 3.8 语法门。

status 的真实采样默认跳过（需要 node 与 sysmon-client.cjs，且消耗约 8 秒真实时钟）；
其余用例全部用注入的假采样与临时运行目录，不碰真实 HOME、不联网、不写任何文件。
"""
import ast
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

resmon = load_module("resmon_tool_under_test", ROOT / "resmon_tool.py")


def run_cmd(argv, env_runtime=None, patches=None):
    """跑子命令并捕获 stdout；env_runtime 设 ZUSAGE_PLUGIN_RUNTIME 指向临时目录。"""
    out = io.StringIO()
    env = {"ZUSAGE_PLUGIN_RUNTIME": str(env_runtime)} if env_runtime else {}
    with mock.patch.dict(os.environ, env), contextlib.redirect_stdout(out):
        code = resmon.main(list(argv))
    return code, out.getvalue()


class MaskSanitizeTests(unittest.TestCase):
    def test_mask_keeps_only_basename_and_truncates(self):
        self.assertEqual(resmon.mask("/Users/someone/.zcode/cli/db/db.sqlite"), "db.sqlite")
        self.assertEqual(resmon.mask("C:\\Users\\someone\\secret.log"), "secret.log")
        self.assertEqual(resmon.mask("plain-token"), "plain-token")
        self.assertEqual(len(resmon.mask("x" * 500)), resmon.STR_MAX + 1)
        self.assertTrue(resmon.mask("x" * 500).endswith("…"))

    def test_sanitize_passes_numbers_and_masks_nested_paths(self):
        payload = {"n": 3, "ok": True, "none": None, "p": "/home/u/x/dir",
                   "d": {"inner": ["a/b/c.txt", 7]}, "deep": {"a": {"b": {"c": {"x": 1}}}}}
        clean = resmon.sanitize(payload)
        self.assertEqual((clean["n"], clean["ok"], clean["none"]), (3, True, None))
        self.assertEqual(clean["p"], "dir")
        self.assertEqual(clean["d"]["inner"], ["c.txt", 7])
        self.assertEqual(clean["deep"]["a"]["b"], "…", "超深容器截断")


class StatusTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.runtime = Path(self._tmp.name)

    def test_status_renders_fake_sample_payload(self):
        payload = {
            "caps": {"network:system": "available", "cpu:plugin": "unavailable"},
            "samples": {
                "cpu:system": {"state": "ok", "quality": "measured", "unit": "percent",
                               "value": 23.4, "values": {"cores": 8}},
                "cpu:plugin": {"state": "unavailable", "value": None, "reason": "shared-process"},
            },
            "frame": {"v": 1, "cpu": {"state": "ok"}, "mem": {"state": "ok"}, "disk": {"state": "loading"}},
        }
        with mock.patch.object(resmon, "run_sampling", return_value=(payload, None)):
            code, out = run_cmd(["status"], env_runtime=self.runtime)
        self.assertEqual(code, 0)
        for expected in ("plugin_version: ", "platform: ", "== capabilities (v2.caps) ==",
                         "cpu:plugin: unavailable", "== samples ==",
                         "cpu:system state=ok quality=measured unit=percent value=23.4",
                         "reason=shared-process", "== v1 frame ==", "disk: state=loading"):
            self.assertIn(expected, out)

    # ---------- WP09：Node 候选分级（显式 env > 独立 node > 宿主 Electron） ----------

    def test_node_candidates_explicit_env_wins(self):
        with mock.patch.dict(os.environ, {"ZUSAGE_RESMON_NODE": "/explicit/node"}),                 mock.patch.object(resmon.shutil, "which", return_value="/path/node"):
            got = resmon._node_candidates()
        self.assertEqual(got, [("/explicit/node", False)])

    def test_node_candidates_path_node_before_host(self):
        with mock.patch.dict(os.environ, {"ZUSAGE_RESMON_NODE": ""}, clear=False),                 mock.patch.object(resmon.shutil, "which", return_value="/path/node"):
            got = resmon._node_candidates()
        self.assertEqual(got, [("/path/node", False)])

    def test_node_candidates_host_fallback_marks_electron(self):
        with mock.patch.dict(os.environ, {"ZUSAGE_RESMON_NODE": ""}, clear=False),                 mock.patch.object(resmon.shutil, "which", return_value=None):
            exe_file = Path(self.runtime) / "ZCode.exe"
            exe_file.write_bytes(b"")
            fake_pi = type("PI", (), {"ASAR": exe_file.parent / "app.asar",
                                      "zcode_exe_for": lambda self, a: str(exe_file)})()
            with mock.patch.dict(sys.modules, {"overlay_install": type("M", (), {"resolve_paths": lambda: (None, fake_pi)})}):
                got = resmon._node_candidates()
        self.assertEqual(got, [(str(exe_file), True)])

    def test_node_candidates_empty_when_nothing_available(self):
        with mock.patch.dict(os.environ, {"ZUSAGE_RESMON_NODE": ""}, clear=False),                 mock.patch.object(resmon.shutil, "which", return_value=None):
            with mock.patch.dict(sys.modules, {"overlay_install": None}):
                got = resmon._node_candidates()
        self.assertEqual(got, [])

    def test_run_sampling_uses_electron_run_as_node_env_for_host(self):
        captured = {}
        real_run = resmon.subprocess.run

        def fake_run(argv, **kwargs):
            captured["argv"] = argv
            captured["env"] = kwargs.get("env")
            return type("R", (), {"stdout": b'{"v1": 1}', "returncode": 0})()

        with mock.patch.object(resmon, "_node_candidates", return_value=[("/x/ZCode.exe", True)]),                 mock.patch.object(resmon.subprocess, "run", fake_run):
            payload, err = resmon.run_sampling("/t/sysmon-client.cjs")
        self.assertIsNone(err)
        self.assertEqual(payload, {"v1": 1})
        self.assertEqual(captured["argv"][0], "/x/ZCode.exe")
        self.assertEqual(captured["env"].get("ELECTRON_RUN_AS_NODE"), "1")
        self.assertEqual(captured["env"].get("ZU_RC_SYSMON_PATH"), "/t/sysmon-client.cjs")

    def test_run_sampling_reports_not_found_without_candidates(self):
        with mock.patch.object(resmon, "_node_candidates", return_value=[]):
            payload, err = resmon.run_sampling("/t")
        self.assertIsNone(payload)
        self.assertEqual(err, "unavailable(node-not-found)")

    def test_status_degrades_without_fake_zeros_when_sampling_fails(self):
        with mock.patch.object(resmon, "run_sampling", return_value=(None, "unavailable(node-not-found)")):
            code, out = run_cmd(["status"], env_runtime=self.runtime)
        self.assertEqual(code, 0)
        self.assertIn("sample: unavailable(node-not-found)", out)
        self.assertIn("不返回假 0", out)
        self.assertNotIn("value=0", out)
        self.assertNotIn("== samples ==", out)

    def test_status_reads_diag_rc_fields_and_skips_path_strings(self):
        (self.runtime / "diag-1.json").write_text(
            json.dumps({"rcFrame": 109, "perfErr": 0, "patchState": "off",
                        "somePath": "/Users/u/secret/dir", "other": {"nested": 1}}),
            encoding="utf-8")
        with mock.patch.object(resmon, "run_sampling", return_value=(None, "unavailable(skip)")):
            code, out = run_cmd(["status"], env_runtime=self.runtime)
        self.assertEqual(code, 0)
        self.assertIn("diag_file: diag-1.json", out)
        self.assertIn("rcFrame: 109", out)
        self.assertIn("perfErr: 0", out)
        self.assertIn("patchState: \"off\"", out)
        self.assertNotIn("somePath", out)
        self.assertNotIn("secret", out)
        self.assertNotIn("other", out)

    def test_status_reports_log_directory_state(self):
        # 只验证日志目录状态，不验证采样：run_sampling 打桩，省掉两次 8 秒真实采样窗口（P2 实证慢项）
        with mock.patch.object(resmon, "run_sampling", return_value=(None, "unavailable(skip)")):
            code, out = run_cmd(["status"], env_runtime=self.runtime)
            self.assertIn("enabled: false", out)
            log_dir = self.runtime / "resmon-log"
            log_dir.mkdir()
            (log_dir / "observe-20261128.jsonl").write_text("x", encoding="utf-8")
            code, out = run_cmd(["status"], env_runtime=self.runtime)
            self.assertRegex(out, r"enabled: files=1 bytes=1")


class ReportTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.runtime = Path(self._tmp.name)

    def test_report_without_logs_points_to_settings_export(self):
        with mock.patch.object(resmon, "run_sampling", return_value=(None, "unavailable(skip)")):
            code, out = run_cmd(["report"], env_runtime=self.runtime)
        self.assertEqual(code, 0)
        self.assertIn("持久诊断日志未开启", out)
        self.assertIn("维护诊断 导出", out)

    def test_report_counts_categories_and_never_echoes_raw_lines(self):
        log_dir = self.runtime / "resmon-log"
        log_dir.mkdir()
        secret_line = '{"k":"frame","note":"/Users/u/secret-token-context"}'
        (log_dir / "observe-20261128.jsonl").write_text(
            secret_line + "\n" + '{"k":"scroll"}\n' + '{"k":"frame"}\n', encoding="utf-8")
        with mock.patch.object(resmon, "run_sampling", return_value=(None, "unavailable(skip)")):
            code, out = run_cmd(["report"], env_runtime=self.runtime)
        self.assertEqual(code, 0)
        self.assertIn("log_lines_read: 3", out)
        self.assertIn("category frame: 2", out)
        self.assertIn("category scroll: 1", out)
        self.assertNotIn("secret", out, "原始日志行不得回显")
        self.assertNotIn("note", out)

    def test_report_counts_text_log_lines_evt_and_patch(self):
        # 持久日志是文本行（evt/patch），此前按 JSON 解析恒输出 category not-json（issue：A3）
        log_dir = self.runtime / "resmon-log"
        log_dir.mkdir()
        (log_dir / "observe-20261204.log").write_text(
            "evt laf at=13:00:01 ms=186 style=42 scripts=2\n"
            "evt task at=13:00:02 ms=8 name=track\n"
            "evt laf at=13:00:03 ms=120 style=9 scripts=1 fn=track type=user-callback\n"
            "patch throttle applied\n"
            "not a log line at all\n"
            '{"k":"frame","t":1}\n',
            encoding="utf-8")
        with mock.patch.object(resmon, "run_sampling", return_value=(None, "unavailable(skip)")):
            code, out = run_cmd(["report"], env_runtime=self.runtime)
        self.assertEqual(code, 0)
        self.assertIn("log_lines_read: 6", out)
        self.assertIn("category laf: 2", out)
        self.assertIn("category task: 1", out)
        self.assertIn("category patch: 1", out)
        self.assertIn("category frame: 1", out, "JSON 行兼容保留")
        self.assertIn("category other: 1", out, "非 evt/patch/JSON 记 other（替代误导的 not-json）")
        self.assertNotIn("not-json", out)
        # 只回显类别与计数，不回显原始行 / 归因细节
        self.assertNotIn("at=13", out)
        self.assertNotIn("name=track", out)
        self.assertNotIn("fn=track", out)
        self.assertNotIn("not a log line", out)


class BenchmarkAndRestoreTests(unittest.TestCase):
    def test_benchmark_prints_protocol_without_measuring(self):
        code, out = run_cmd(["benchmark"])
        self.assertEqual(code, 0)
        for expected in ("A  ", "B  ", "C  ", "D  ", ">= 3", "P50", "P95", "max",
                         "隐藏窗", "收益门禁", "本命令不执行测量", "结果记录模板"):
            self.assertIn(expected, out)

    def test_restore_is_read_only_and_prints_manual_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            runtime = Path(tmp)
            (runtime / "resmon-reports").mkdir()
            (runtime / "resmon-reports" / "r.txt").write_text("x", encoding="utf-8")
            before = sorted((p.name, p.stat().st_size) for p in runtime.rglob("*"))
            with mock.patch("pathlib.Path.home", return_value=runtime):
                code, out = run_cmd(["restore"], env_runtime=runtime)
            after = sorted((p.name, p.stat().st_size) for p in runtime.rglob("*"))
            self.assertEqual(code, 0)
            self.assertEqual(after, before, "restore 不得新建或修改任何文件")
            for expected in ("external_lagfix_home_dir: absent", "external_lagfix_settings: absent",
                             "external_lagfix_optout: absent", "⚙ → 资源与性能中心 → 性能优化 → 一键还原",
                             "resmon-reports: 1 files", "还原后验证"):
                self.assertIn(expected, out)


class Py38CompatTests(unittest.TestCase):
    def test_module_parses_and_avoids_39_plus_syntax(self):
        source = (ROOT / "resmon_tool.py").read_text(encoding="utf-8")
        tree = ast.parse(source, "resmon_tool.py")   # 当前解释器可解析
        for node in ast.walk(tree):
            self.assertNotIsInstance(node, getattr(ast, "Match", ()), "match 语句是 3.10 语法")
        for banned in ("removeprefix", "removesuffix"):
            self.assertNotIn(banned, source)
        # 运行时泛型下标（3.9）：注解里出现 list[ / dict[ 即违规（本文件不用注解泛型）
        for node in ast.walk(tree):
            if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) \
                    and node.value.id in ("list", "dict", "tuple", "set"):
                self.fail("resmon_tool.py 使用了 3.9+ 的运行时泛型下标")

    def test_module_docstring_declares_read_only_boundary(self):
        self.assertIn("只读", resmon.__doc__)
        self.assertIn("不读取 quota-secrets.json", resmon.__doc__)


class WindowsSpawnTests(unittest.TestCase):
    def test_run_sampling_passes_create_no_window_on_win32(self):
        """Windows：GUI 语境（/resource-monitor 命令链）下 node 子进程必须带 CREATE_NO_WINDOW，
        否则无控制台父进程会为其分配新控制台闪黑框；非 Windows 平台不传 creationflags。"""
        source = (ROOT / "resmon_tool.py").read_text(encoding="utf-8")
        self.assertIn("CREATE_NO_WINDOW", source)
        self.assertIn("creationflags", source)
        self.assertIn('sys.platform == "win32"', source)
        # 行为验证：Windows 上替身捕获的 kwargs 必须带该标志；其它平台必须不带
        calls = {}

        def fake_run(argv, **kwargs):
            calls.update(kwargs)
            return mock.Mock(stdout=b'{"caps":{},"samples":{}}', stderr=b"", returncode=0)

        if sys.platform == "win32" and hasattr(sys.modules["subprocess"], "CREATE_NO_WINDOW"):
            expect = sys.modules["subprocess"].CREATE_NO_WINDOW
        else:
            expect = None
        with mock.patch.object(resmon.shutil, "which", return_value="node-placeholder"), \
                mock.patch.object(resmon.subprocess, "run", side_effect=fake_run):
            resmon.run_sampling(ROOT / "sysmon-client.cjs")
        flags = calls.get("creationflags")
        if sys.platform == "win32" and expect is not None:
            self.assertEqual(flags, expect, "win32 采样子进程必须带 CREATE_NO_WINDOW")
        else:
            self.assertNotIn("creationflags", calls, "非 win32 不传 creationflags")


@unittest.skipUnless(shutil.which("node") and (ROOT / "sysmon-client.cjs").is_file(),
                     "需要 node 可执行文件与 sysmon-client.cjs 产物")
class RealSamplingSmokeTests(unittest.TestCase):
    def test_real_sampling_returns_structured_payload(self):
        """真机冒烟：只验证形状（caps/samples 是对象、样本带 state），不断言具体数值。"""
        payload, error = resmon.run_sampling(ROOT / "sysmon-client.cjs")
        if error:
            self.skipTest("真实采样未成立：%s" % error)
        self.assertIsInstance(payload, dict)
        self.assertNotIn("error", payload)
        self.assertIsInstance(payload.get("caps"), dict)
        self.assertIsInstance(payload.get("samples"), dict)
        for sample in payload["samples"].values():
            self.assertIn("state", sample)


@unittest.skipUnless(shutil.which("node"), "需要 node 可执行文件")
class NodeScriptFailureTests(unittest.TestCase):
    """采样脚本的失败分支：只输出一行 JSON、刷完即自然退出（不拖到采样窗口结束）。
    Windows 管道异步写下 process.exit 会截尾；改成自然退出后，失败分支若继续往下跑会双发
    两段 JSON 到同一行，把具体错误掩蔽成 node-output-not-json（review/12 r2）。"""

    def _run_with_fake(self, body):
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "fake-sysmon.cjs"
            fake.write_text(body, encoding="utf-8")
            started = time.monotonic()
            payload, error = resmon.run_sampling(fake)
        return payload, error, time.monotonic() - started

    def test_require_failure_emits_single_json(self):
        payload, error = resmon.run_sampling(Path("/nonexistent-dir/none-sysmon.cjs"))
        self.assertIsNone(error)
        self.assertTrue(str(payload.get("error", "")).startswith("require failed:"))

    def test_config_failure_emits_single_json_and_exits_before_sample_window(self):
        payload, error, elapsed = self._run_with_fake(
            "exports.createSysmonClient = function () { return {\n"
            "  applyConfig: function () { throw new Error('cfg boom'); },\n"
            "  setSubscribed: function () {}, dispose: function () {} };\n};\n")
        self.assertIsNone(error)
        self.assertEqual(payload, {"error": "config failed: cfg boom"})
        self.assertLess(elapsed, resmon.SAMPLE_MS / 1000.0, "失败分支不再等采样窗口结束才退出")

    def test_sampling_failure_emits_single_json(self):
        # capabilities()/samples() 在采样窗口结束时才调用（resmon_tool.py NODE_SCRIPT）：这里的 8 秒是产品真实
        # 采样时序，不能靠打桩或提前退出压缩（那要改产品行为）。故意不断言耗时。
        payload, error, _elapsed = self._run_with_fake(
            "var disposed = 0;\n"
            "exports.createSysmonClient = function () { return {\n"
            "  applyConfig: function () {}, setSubscribed: function () {},\n"
            "  capabilities: function () { throw new Error('caps boom'); }, samples: function () { return {}; },\n"
            "  dispose: function () { disposed++; } };\n};\n")
        self.assertIsNone(error)
        self.assertEqual(payload, {"error": "sample failed: caps boom"})


if __name__ == "__main__":
    unittest.main()
