# -*- coding: utf-8 -*-
"""Hooks 启动与稳态延迟优化回归（specs/hooks-startup-perf.md）。

覆盖四项治本优化与安全边界：
1. hooks/prompt-submit.py & hooks/session-start.py 轻量宿主判定与 zusage.detect_agent 逐值等价，
   真实子进程不加载 zusage / token_pricing；
2. token_rate.py 懒加载 token_pricing（hook 路径免加载，费用路径按需加载，patch 接缝不变）；
3. patch_install.py Windows 共享冲突快速探测（复用 pending 且真实占锁时跳过白哈希、仍保活监控，
   未占锁/非 Windows 照常完整验包）与 _lookup_node 定向节点定位；
4. overlay_install.py 只读归档缓存（稳态免重扫 asar、副作用零跳过、逐维失效、optout 零新写）。
"""
import contextlib
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module, make_asar

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"
PROMPT_HOOK = PLUGIN / "hooks" / "prompt-submit.py"
SESSION_HOOK = PLUGIN / "hooks" / "session-start.py"


def _isolated_env(home, runtime, **extra):
    env = {
        "HOME": str(home),
        "USERPROFILE": str(home),
        "ZUSAGE_PLUGIN_RUNTIME": str(runtime),
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUTF8": "1",
        "PATH": os.environ.get("PATH", ""),
    }
    for key in ("SystemRoot", "WINDIR", "TEMP", "TMP"):
        if os.name == "nt" and key in os.environ:
            env[key] = os.environ[key]
    env.update(extra)
    return env


class HookAgentDetectionTests(unittest.TestCase):
    """两个 hook 的轻量宿主判定必须与 zusage.detect_agent() 逐值等价，且冷启动不载重库。"""

    def setUp(self):
        self.zusage = load_module("perf_zusage", ROOT / "zusage.py")
        self.prompt_hook = load_module("perf_prompt_hook", PROMPT_HOOK)
        self.session_hook = load_module("perf_session_hook", SESSION_HOOK)

    def test_lightweight_agent_detection_matches_zusage_detect_agent_matrix(self):
        fast_cases = [
            {"CODEBUDDY_PLUGIN_ROOT": "/wb/plugin"},
            {"CODEBUDDY_PLUGIN_ROOT": "/wb/plugin", "ZCODE_PLUGIN_ROOT": "/zcode/plugin"},
            {"ZCODE_PLUGIN_ROOT": "/zcode/plugin"},
            {"CODEBUDDY_PLUGIN_ROOT": "   ", "ZCODE_PLUGIN_ROOT": "/zcode/plugin"},
            {"ZUSAGE_AGENT": "   ", "ZCODE_PLUGIN_ROOT": "/zcode/plugin"},
            {"ZUSAGE_AGENT": "   ", "CODEBUDDY_PLUGIN_ROOT": "/wb/plugin"},
        ]
        fallback_cases = [
            {},
            {"ZUSAGE_AGENT": "zcode"},
            {"ZUSAGE_AGENT": "Z-Code"},
            {"ZUSAGE_AGENT": "workbuddy"},
            {"ZUSAGE_AGENT": "Work-Buddy"},
            {"ZUSAGE_AGENT": "wb"},
            {"ZUSAGE_AGENT": "cli"},
            {"ZUSAGE_AGENT": "terminal"},
            {"ZUSAGE_AGENT": "none"},
            {"ZUSAGE_AGENT": "headless"},
            {"ZUSAGE_AGENT": "workbuddy", "ZCODE_PLUGIN_ROOT": "/zcode/plugin"},
            {"ZUSAGE_AGENT": "cli", "ZCODE_PLUGIN_ROOT": "/zcode/plugin"},
            {"ZUSAGE_AGENT": "zcode", "CODEBUDDY_PLUGIN_ROOT": "/wb/plugin"},
            {"ZUSAGE_AGENT": "unknown", "CODEBUDDY_PLUGIN_ROOT": "/wb/plugin"},
            {"ZUSAGE_AGENT": "unknown", "ZCODE_PLUGIN_ROOT": "/zcode/plugin"},
            {"CLIENT_INFO_PLATFORM": "WorkBuddy"},
        ]
        # 快路径（无显式 ZUSAGE_AGENT 且命中插件根变量）不得触发 import zusage
        for env in fast_cases:
            expected = self.zusage.detect_agent(env) == self.zusage.AGENT_ZCODE
            with self.subTest(fast_env=env), \
                    mock.patch.dict(sys.modules, {"zusage": None}), \
                    mock.patch.dict(os.environ, env, clear=True):
                self.assertEqual(self.prompt_hook._is_zcode_agent(), expected)
                self.assertEqual(self.session_hook._is_zcode_agent(), expected)
        # 回退路径（显式 ZUSAGE_AGENT 或两根变量均缺失）交由 zusage.detect_agent 单一事实源判定
        # Windows 上 import zusage 时 Path.home() 依赖 USERPROFILE/HOME，净化环境必须带上临时家目录
        with tempfile.TemporaryDirectory(prefix="zusage-agent-home-") as home_tmp:
            base_home = {"HOME": home_tmp, "USERPROFILE": home_tmp}
            for env in fallback_cases:
                merged = dict(base_home, **env)
                expected = self.zusage.detect_agent(merged) == self.zusage.AGENT_ZCODE
                saved = sys.modules.pop("zusage", None)
                try:
                    with self.subTest(fallback_env=env), \
                            mock.patch.dict(os.environ, merged, clear=True), \
                            mock.patch.object(sys, "path", list(sys.path)):
                        self.assertEqual(self.prompt_hook._is_zcode_agent(), expected)
                        sys.modules.pop("zusage", None)
                        self.assertEqual(self.session_hook._is_zcode_agent(), expected)
                finally:
                    sys.modules.pop("zusage", None)
                    if saved is not None:
                        sys.modules["zusage"] = saved

    def test_missing_plugin_roots_delegates_to_zusage_detect_agent(self):
        # 不预置 sys.modules["zusage"]，确保真正命中缺失双根变量时的 import zusage 回退分支
        with tempfile.TemporaryDirectory(prefix="zusage-missing-roots-") as home_tmp:
            base_home = {"HOME": home_tmp, "USERPROFILE": home_tmp}
            saved = sys.modules.pop("zusage", None)
            try:
                with mock.patch.dict(os.environ, base_home, clear=True), \
                        mock.patch.object(sys, "path", list(sys.path)):
                    self.assertTrue(self.prompt_hook._is_zcode_agent())
                    self.assertIn("zusage", sys.modules)
                    sys.modules.pop("zusage", None)
                    self.assertTrue(self.session_hook._is_zcode_agent())
                    self.assertIn("zusage", sys.modules)
            finally:
                sys.modules.pop("zusage", None)
                if saved is not None:
                    sys.modules["zusage"] = saved

    def test_preloaded_zusage_module_stub_still_takes_precedence(self):
        stub = types.SimpleNamespace(AGENT_ZCODE="zcode", detect_agent=lambda: "workbuddy")
        with mock.patch.dict(sys.modules, {"zusage": stub}), \
                mock.patch.dict(os.environ, {"ZCODE_PLUGIN_ROOT": "/zcode/plugin"}, clear=True):
            self.assertFalse(self.prompt_hook._is_zcode_agent())
            self.assertFalse(self.session_hook._is_zcode_agent())

    def test_real_hook_subprocesses_do_not_import_zusage_or_token_pricing(self):
        with tempfile.TemporaryDirectory(prefix="zusage-hook-import-") as tmp:
            root = Path(tmp).resolve()
            home, runtime_on, runtime_off = root / "home", root / "rt_on", root / "rt_off"
            home.mkdir()
            runtime_on.mkdir()
            runtime_off.mkdir()
            (runtime_off / "config.json").write_text('{"answer_rate_line": false}', encoding="utf-8")
            probe = (
                "import io, json, runpy, sys\n"
                "sys.stdin = io.StringIO(sys.argv[2])\n"
                "runpy.run_path(sys.argv[1], run_name='__main__')\n"
                "sys.stderr.write('IMPORTS=' + json.dumps({"
                "'zusage': 'zusage' in sys.modules, "
                "'token_pricing': 'token_pricing' in sys.modules}) + '\\n')\n"
            )
            scenarios = (
                ("prompt-zcode-on", PROMPT_HOOK, "{}", runtime_on,
                 {"ZCODE_PLUGIN_ROOT": str(PLUGIN), "ZCODE_SESSION_ID": "sess_on",
                  "ZUSAGE_RATE_STATE_FILE": str(root / "state_on.json"),
                  "ZCODE_USAGE_DB": str(root / "missing.sqlite")}),
                ("prompt-zcode-off", PROMPT_HOOK, "{}", runtime_off,
                 {"ZCODE_PLUGIN_ROOT": str(PLUGIN), "ZCODE_SESSION_ID": "sess_off",
                  "ZUSAGE_RATE_STATE_FILE": str(root / "state_off.json"),
                  "ZCODE_USAGE_DB": str(root / "missing.sqlite")}),
                ("prompt-workbuddy", PROMPT_HOOK, "{}", runtime_on,
                 {"CODEBUDDY_PLUGIN_ROOT": str(PLUGIN), "ZCODE_PLUGIN_ROOT": str(PLUGIN)}),
                ("session-workbuddy", SESSION_HOOK, '{"source":"startup"}', runtime_on,
                 {"CODEBUDDY_PLUGIN_ROOT": str(PLUGIN), "ZCODE_PLUGIN_ROOT": str(PLUGIN)}),
                ("session-zcode", SESSION_HOOK, '{"source":"startup"}', runtime_on,
                 {"ZCODE_PLUGIN_ROOT": str(PLUGIN), "ZCODE_SESSION_ID": "sess_start_perf",
                  "ZUSAGE_RATE_STATE_FILE": str(root / "state_session.json"),
                  "ZUSAGE_PLUGIN_ASAR": str(root / "missing.asar")}),
            )
            for label, script, stdin_data, rt, extra in scenarios:
                with self.subTest(scenario=label):
                    if label == "session-zcode":
                        (rt / ".plugin-overlay-optout").write_text("1", encoding="utf-8")
                    env = _isolated_env(home, rt, **extra)
                    proc = subprocess.run(
                        [sys.executable, "-B", "-c", probe, str(script), stdin_data],
                        capture_output=True, encoding="utf-8", env=env, cwd=str(home), timeout=20)
                    self.assertEqual(proc.returncode, 0, proc.stderr)
                    out = json.loads(proc.stdout.strip())
                    if "workbuddy" in label or label == "session-zcode":
                        self.assertEqual(out, {"suppressOutput": True})
                        if label == "session-zcode":
                            state = json.loads((root / "state_session.json").read_text(encoding="utf-8"))
                            self.assertEqual(state["sessionId"], "sess_start_perf")
                    elif label == "prompt-zcode-off":
                        self.assertEqual(out["hookSpecificOutput"]["additionalContext"], "")
                        state = json.loads((root / "state_off.json").read_text(encoding="utf-8"))
                        self.assertEqual(state["sessionId"], "sess_off")
                    else:
                        self.assertIn("【内部背景·勿展示】", out["hookSpecificOutput"]["additionalContext"])
                        state = json.loads((root / "state_on.json").read_text(encoding="utf-8"))
                        self.assertEqual(state["sessionId"], "sess_on")
                    marker = [line for line in proc.stderr.splitlines() if line.startswith("IMPORTS=")]
                    self.assertEqual(len(marker), 1, proc.stderr)
                    loaded = json.loads(marker[0].split("=", 1)[1])
                    self.assertEqual(loaded, {"zusage": False, "token_pricing": False}, label)

    def test_real_hook_subprocesses_conflict_zusage_agent_overrides_plugin_root(self):
        with tempfile.TemporaryDirectory(prefix="zusage-agent-conflict-") as tmp:
            root = Path(tmp).resolve()
            home, runtime = root / "home", root / "runtime"
            home.mkdir()
            runtime.mkdir()
            state_file = root / "state.json"
            for agent in ("workbuddy", "wb", "cli"):
                for label, script, stdin_data in (
                    ("prompt", PROMPT_HOOK, "{}"),
                    ("session", SESSION_HOOK, '{"source":"startup"}'),
                ):
                    with self.subTest(agent=agent, hook=label):
                        env = _isolated_env(
                            home, runtime,
                            ZUSAGE_AGENT=agent,
                            ZCODE_PLUGIN_ROOT=str(PLUGIN),
                            ZCODE_SESSION_ID="sess_conflict",
                            ZUSAGE_RATE_STATE_FILE=str(state_file),
                        )
                        proc = subprocess.run(
                            [sys.executable, "-B", str(script)], input=stdin_data,
                            capture_output=True, encoding="utf-8", env=env, cwd=str(home), timeout=20)
                        self.assertEqual(proc.returncode, 0, proc.stderr)
                        self.assertEqual(json.loads(proc.stdout.strip()), {"suppressOutput": True})
                        self.assertFalse(state_file.exists(), "非 ZCode 宿主不得写提问状态")


class TokenRateLazyPricingTests(unittest.TestCase):
    """token_rate.py 仅在真正算费时才懒加载 token_pricing。"""

    def test_lazy_import_skips_pricing_on_hook_path_and_loads_on_turn_cost(self):
        with tempfile.TemporaryDirectory(prefix="zusage-lazy-pricing-") as tmp:
            root = Path(tmp).resolve()
            db_path = root / "usage.sqlite"
            state_path = root / "state.json"
            with contextlib.closing(sqlite3.connect(str(db_path))) as con:
                con.execute(
                    "create table model_usage (id text primary key, session_id text not null,"
                    " turn_id text, query_source text not null, model_id text not null,"
                    " status text not null, started_at integer not null, first_token_at integer,"
                    " completed_at integer, time_to_first_token_ms integer,"
                    " input_tokens integer not null default 0, output_tokens integer not null default 0,"
                    " reasoning_tokens integer not null default 0,"
                    " cache_read_input_tokens integer not null default 0, provider_id text)"
                )
                con.execute(
                    "insert into model_usage values ('r1','s1','t1','main_turn',"
                    "'claude-sonnet-4-20250514','completed',1000,1500,3500,500,"
                    "10000,2000,0,0,'anthropic')"
                )
                con.commit()
            script = (
                "import json, sys\n"
                "sys.path.insert(0, sys.argv[1])\n"
                "import token_rate\n"
                "after_import = 'token_pricing' in sys.modules\n"
                "token_rate.write_session_state('s1', 'prompt-submit')\n"
                "latest = token_rate.format_line(token_rate.query_latest('s1'))\n"
                "after_latest = 'token_pricing' in sys.modules\n"
                "turn = token_rate.query_turn('s1', turn_id='t1')\n"
                "after_turn = 'token_pricing' in sys.modules\n"
                "print(json.dumps({'after_import': after_import, 'after_latest': after_latest,"
                " 'after_turn': after_turn, 'has_latest': bool(latest),"
                " 'cost': turn['turn'].get('cost_usd')}))\n"
            )
            env = _isolated_env(root, root, ZCODE_USAGE_DB=str(db_path), ZUSAGE_RATE_STATE_FILE=str(state_path))
            proc = subprocess.run(
                [sys.executable, "-B", "-c", script, str(ROOT)],
                capture_output=True, encoding="utf-8", env=env, cwd=str(root), timeout=20)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            result = json.loads(proc.stdout.strip())
            self.assertFalse(result["after_import"])
            self.assertFalse(result["after_latest"])
            self.assertTrue(result["after_turn"])
            self.assertTrue(result["has_latest"])
            self.assertIsNotNone(result["cost"])
            self.assertGreater(result["cost"], 0)

    def test_explicit_pricing_override_and_import_error_fallback(self):
        tr = load_module("perf_token_rate_override", ROOT / "token_rate.py")
        with mock.patch.object(tr, "_pricing", None):
            self.assertIsNone(tr._load_pricing())
            self.assertEqual(tr._money(1.5), "$1.50")
        fake = types.SimpleNamespace(fx_view=lambda: {"rate": 7.0})
        with mock.patch.object(tr, "_pricing", fake):
            self.assertIs(tr._load_pricing(), fake)
            self.assertEqual(tr._money(2.0), "¥14.00")
        # 缺失 token_pricing 时按 ImportError 降级并缓存为 None
        with mock.patch.object(tr, "_pricing", tr._PRICING_UNSET), \
                mock.patch.dict(sys.modules, {"token_pricing": None}):
            self.assertIsNone(tr._load_pricing())
            self.assertIsNone(tr._pricing)


class PatchInstallPerfTests(unittest.TestCase):
    """Windows 占用共享冲突早退与 _lookup_node 定向查找。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="zusage-pi-perf-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_text("// loader\n", encoding="utf-8")
        self.asar = self.root / "app.asar"
        self.body = b"console.log('official v1');"
        make_asar(self.asar, files={
            "out/main/index.js": self.body,
            "package.json": b'{"name":"@zcode/desktop","type":"module","version":"4.1.2"}',
        })
        self.pi = load_module("perf_patch_install", ROOT / "patch_install.py")
        self.pi.set_runtime(self.runtime)
        self.pi.set_target(self.asar)

    def test_lookup_node_matches_iter_files_semantics(self):
        header = {
            "files": {
                "package.json": {"size": 10, "offset": "0"},
                "out": {
                    "files": {
                        "main": {
                            "files": {
                                "index.js": {"size": 20, "offset": "10"},
                                "index.js.map": {"size": 5, "offset": "30"},
                            }
                        }
                    }
                },
            }
        }
        self.assertEqual(self.pi._lookup_node(header, "/package.json"), {"size": 10, "offset": "0"})
        self.assertEqual(self.pi._lookup_node(header, "/out/main/index.js"), {"size": 20, "offset": "10"})
        self.assertEqual(self.pi._lookup_node(header, "/out/main/index.js.map"), {"size": 5, "offset": "30"})
        self.assertIsNone(self.pi._lookup_node(header, "/out/main"))   # 目录节点不返回
        self.assertIsNone(self.pi._lookup_node(header, "/out/missing.js"))
        self.assertIsNone(self.pi._lookup_node({}, "/out/main/index.js"))

    def test_entry_bytes_of_raises_key_error_when_entry_missing(self):
        broken = self.root / "no-entry.asar"
        make_asar(broken, files={"package.json": b'{"name":"@zcode/desktop"}'})
        with self.assertRaises(KeyError):
            self.pi.entry_bytes_of(broken)

    def test_archive_snapshot_still_rejects_source_map_sibling(self):
        mapped = self.root / "mapped.asar"
        make_asar(mapped, files={
            "out/main/index.js": self.body,
            "out/main/index.js.map": b"{}",
            "package.json": b'{"name":"@zcode/desktop","type":"module","version":"4.1.2"}',
        })
        _stamp, _entry, package = self.pi._archive_snapshot(mapped)
        self.assertIsInstance(package, str)
        self.assertIn("source map", package.lower())

    def test_windows_reused_pending_locked_skips_full_hash_and_keeps_monitor_alive(self):
        with mock.patch.object(self.pi, "syntax_check", return_value=True):
            self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.body + self.pi.INJECT_LINE.encode()})
        output = io.StringIO()
        with mock.patch.object(self.pi, "IS_WIN", True), \
                mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "_win_asar_in_use", return_value=True) as probe, \
                mock.patch.object(self.pi, "source_fingerprint", side_effect=AssertionError("must not full hash")), \
                mock.patch.object(self.pi, "_replace_pending", side_effect=AssertionError("must not replace")), \
                mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")), \
                mock.patch.object(self.pi, "launch_monitor") as monitor, \
                contextlib.redirect_stdout(output):
            self.assertFalse(self.pi.install())
        probe.assert_called_once_with(self.asar)
        monitor.assert_called_once()
        self.assertIn("--finalize", output.getvalue())

    def test_windows_reused_pending_unlocked_still_runs_full_verification(self):
        with mock.patch.object(self.pi, "syntax_check", return_value=True):
            self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.body + self.pi.INJECT_LINE.encode()})
        with mock.patch.object(self.pi, "IS_WIN", True), \
                mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "_win_asar_in_use", return_value=False), \
                mock.patch.object(self.pi, "source_fingerprint", wraps=self.pi.source_fingerprint) as hashes, \
                mock.patch.object(self.pi, "launch_monitor"), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(self.pi.install())
        self.assertEqual([Path(call.args[0]) for call in hashes.call_args_list], [self.asar, self.pi.TMP])
        self.assertIn(self.pi.INJECT_LINE.encode(), self.pi.entry_bytes_of(self.asar))

    def test_non_windows_never_skips_replace_pending(self):
        with mock.patch.object(self.pi, "syntax_check", return_value=True):
            self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.body + self.pi.INJECT_LINE.encode()})
        with mock.patch.object(self.pi, "IS_WIN", False), \
                mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "_win_asar_in_use", side_effect=AssertionError("win only")), \
                mock.patch.object(self.pi, "source_fingerprint", wraps=self.pi.source_fingerprint) as hashes, \
                mock.patch.object(self.pi, "launch_monitor"), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(self.pi.install())
        self.assertEqual([Path(call.args[0]) for call in hashes.call_args_list], [self.asar, self.pi.TMP])

    @unittest.skipUnless(sys.platform == "win32", "CreateFileW sharing probe only runs on Windows")
    def test_real_windows_sharing_probe_detects_open_handle(self):
        self.assertFalse(self.pi._win_asar_in_use(self.asar))
        with open(self.asar, "rb"):
            self.assertTrue(self.pi._win_asar_in_use(self.asar))
        self.assertFalse(self.pi._win_asar_in_use(self.asar))
        self.assertFalse(self.pi._win_asar_in_use(self.root / "nonexistent.asar"))

    @unittest.skipUnless(sys.platform == "win32", "real open-handle end-to-end test only runs on Windows")
    def test_real_windows_open_handle_e2e_skips_then_verifies_on_release(self):
        # 不 mock _win_asar_in_use：用真实 OS 句柄验证持锁跳过整包哈希、释锁后仍完整双哈希验包并替换
        with mock.patch.object(self.pi, "syntax_check", return_value=True):
            self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.body + self.pi.INJECT_LINE.encode()})
        with open(self.asar, "rb"):
            with mock.patch.object(self.pi, "client_running", return_value=True), \
                    mock.patch.object(self.pi, "source_fingerprint", side_effect=AssertionError("must not full hash")), \
                    mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")), \
                    mock.patch.object(self.pi, "launch_monitor") as monitor, \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertFalse(self.pi.install())
            monitor.assert_called_once()
        # 句柄释放后，即使 client_running 仍为 True，也必须走 _replace_pending 完整校验来源与 TMP 并完成替换
        with mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "source_fingerprint", wraps=self.pi.source_fingerprint) as hashes, \
                mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")), \
                mock.patch.object(self.pi, "launch_monitor"), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(self.pi.install())
        self.assertEqual([Path(call.args[0]) for call in hashes.call_args_list], [self.asar, self.pi.TMP])
        self.assertIn(self.pi.INJECT_LINE.encode(), self.pi.entry_bytes_of(self.asar))

    @unittest.skipUnless(sys.platform == "win32", "real open-handle invalidation test only runs on Windows")
    def test_real_windows_open_handle_does_not_skip_when_pending_tmp_invalidated(self):
        # 1. 待替换包已取消（或宿主升级导致旧包失效）：reuse_pending=False，绝不误走早退，必须重打包
        with mock.patch.object(self.pi, "syntax_check", return_value=True):
            self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.body + self.pi.INJECT_LINE.encode()})
        self.pi.cancel_pending_install()
        with open(self.asar, "rb"):
            with mock.patch.object(self.pi, "client_running", return_value=True), \
                    mock.patch.object(self.pi, "syntax_check", return_value=True), \
                    mock.patch.object(self.pi, "_win_asar_in_use", side_effect=AssertionError("reuse=False must not skip")), \
                    mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repacked, \
                    mock.patch.object(self.pi, "launch_monitor") as monitor, \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertFalse(self.pi.install())
        self.assertEqual(repacked.call_count, 1)
        monitor.assert_called_once()
        self.assertIn(self.pi.INJECT_LINE.encode(), self.pi.entry_bytes_of(self.pi.TMP))

        # 2. 待替换包被外部篡改：reuse_pending=False，同样不得走占用早退，必须走 _owned_tmp_metadata 拒收
        self.pi.TMP.write_bytes(b"corrupted pending")
        with open(self.asar, "rb"):
            with mock.patch.object(self.pi, "client_running", return_value=True), \
                    mock.patch.object(self.pi, "_win_asar_in_use", side_effect=AssertionError("tampered must not skip")), \
                    mock.patch.object(self.pi, "launch_monitor") as monitor_tampered, \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertFalse(self.pi.install())
        monitor_tampered.assert_not_called()


class AsarReadOnlyCacheTests(unittest.TestCase):
    """overlay_install 只读归档缓存：稳态免重扫、副作用零跳过、逐维失效。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="zusage-asar-cache-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.runtime = self.root / "runtime"
        self.asar = self.root / "client" / "resources" / "app.asar"
        self.home.mkdir()
        self.runtime.mkdir()
        self.asar.parent.mkdir(parents=True)
        env = _isolated_env(
            self.home, self.runtime,
            ZUSAGE_PLUGIN_ASAR=str(self.asar),
            ZCODE_SESSION_ID="sess_cache",
        )
        self.patch(mock.patch.dict(os.environ, env, clear=True))
        self.patch(mock.patch.object(sys, "path", list(sys.path)))
        self.installer = load_module("perf_cache_installer", PLUGIN / "overlay_install.py")
        self.pi = load_module("perf_cache_patch_install", PLUGIN / "patch_install.py")
        self.updater = mock.Mock(spec=["start_auto_update"])
        self.patch(mock.patch.dict(sys.modules, {"plugin_auto_update": self.updater}))
        self.patch(mock.patch.object(self.installer, "load_patch_install", return_value=self.pi))
        self.sync = self.patch(mock.patch.object(self.installer, "sync_runtime", return_value={"changed": []}))
        self.dedupe = self.patch(mock.patch.object(self.installer, "dedupe_legacy_mcp", return_value="absent"))
        self.save_cfg = self.patch(mock.patch.object(self.installer, "save_runtime_config", return_value=True))
        self.revive = self.patch(mock.patch.object(self.installer, "_revive_orphan_pending"))
        self.supplement = self.patch(mock.patch.object(self.pi, "supplement_patches", return_value={
            "archive": {"status": "present"}, "relay": {"status": "present"}, "bridge": {"status": "present"}}))
        self.snapshot = self.patch(mock.patch.object(
            self.pi, "_archive_snapshot", wraps=self.pi._archive_snapshot))
        self.pi.set_runtime(self.runtime)
        self.pi.set_target(self.asar)
        self.write_asar(injected=True)

    def patch(self, patcher):
        value = patcher.start()
        self.addCleanup(patcher.stop)
        return value

    def write_asar(self, *, injected=True, zcode_pkg=True, version="4.1.2", extra_bytes=b""):
        entry = b"official;" + extra_bytes + (self.pi.INJECT_LINE.encode("utf-8") if injected else b"")
        files = {"out/main/index.js": entry}
        if zcode_pkg:
            files["package.json"] = json.dumps({
                "name": "@zcode/desktop", "type": "module", "version": version
            }).encode("utf-8")
        make_asar(self.asar, files=files)

    def cache_file(self):
        return self.runtime / self.installer.ASAR_CACHE_FILE

    def test_steady_cache_skips_archive_scan_while_running_all_side_effects(self):
        first = self.installer.run_hook()
        diag_first = dict(self.installer.LAST_DIAG)
        self.assertEqual(first, {"suppressOutput": True})
        self.assertEqual(self.snapshot.call_count, 1)
        self.assertEqual(self.supplement.call_count, 1)
        self.assertTrue(self.cache_file().is_file())

        second = self.installer.run_hook()
        diag_second = dict(self.installer.LAST_DIAG)
        self.assertEqual(second, {"suppressOutput": True})
        # 纯只读归档扫描被跳过
        self.assertEqual(self.snapshot.call_count, 1)
        self.assertEqual(self.supplement.call_count, 1)
        # 全部副作用与自愈契约照常执行
        self.assertEqual(self.sync.call_count, 2)
        self.assertEqual(self.dedupe.call_count, 2)
        self.assertEqual(self.updater.start_auto_update.call_count, 2)
        self.assertEqual(self.save_cfg.call_count, 2)
        self.assertEqual(self.revive.call_count, 2)
        self.assertEqual(diag_second, diag_first)
        self.assertEqual(diag_second["hostBuild"], "4.1.2")
        self.assertEqual(diag_second["bridge"], "present")
        self.assertEqual(diag_second["mobileRelay"], "present")

    def test_cache_invalidates_on_every_key_dimension_and_pending_artifact(self):
        self.installer.run_hook()
        self.assertEqual(self.snapshot.call_count, 1)

        # 1. 磁盘出现 TMP 或 TMP_META：立即旁路缓存
        self.pi.TMP_META.write_text("{}", encoding="utf-8")
        self.installer.run_hook()
        self.assertEqual(self.snapshot.call_count, 2)
        self.pi.TMP_META.unlink()
        self.installer.run_hook()  # 重新写入稳态缓存
        self.assertEqual(self.snapshot.call_count, 3)

        # 2. asar 变更（内容/size/mtime）
        self.write_asar(injected=True, extra_bytes=b"/* v2 */")
        self.installer.run_hook()
        self.assertEqual(self.snapshot.call_count, 4)

        # 3. 插件版本变化（含空串禁用缓存）
        with mock.patch.object(self.installer, "plugin_version", return_value="9.9.9"):
            self.installer.run_hook()
        self.assertEqual(self.snapshot.call_count, 5)
        with mock.patch.object(self.installer, "plugin_version", return_value=""):
            self.assertIsNone(self.installer._asar_cache_key(self.pi, self.asar))
        self.installer.run_hook()  # 恢复真实版本重填缓存
        self.assertEqual(self.snapshot.call_count, 6)

        # 3b. patch_install.py / renderer_bridge.py 文件身份变化导致缓存失效
        data = json.loads(self.cache_file().read_text(encoding="utf-8"))
        self.assertIn("patchers", data["key"])
        data["key"]["patchers"]["renderer_bridge.py"] = [0, 0]
        self.cache_file().write_text(json.dumps(data), encoding="utf-8")
        self.assertIsNone(self.installer._read_asar_cache(self.runtime, self.pi, self.asar))
        self.installer.run_hook()
        self.assertEqual(self.snapshot.call_count, 7)

        # 4. INJECT_LINE 变化
        original_line = self.pi.INJECT_LINE
        with mock.patch.object(self.pi, "INJECT_LINE", original_line + " "):
            self.assertIsNone(self.installer._read_asar_cache(self.runtime, self.pi, self.asar))

        # 5. UPLINK_GENERATION 变化
        with mock.patch.object(self.pi, "UPLINK_GENERATION", 99):
            self.assertIsNone(self.installer._read_asar_cache(self.runtime, self.pi, self.asar))

        # 6. TTL 超期、时钟回拨与手工篡改 isZcode=False
        data = json.loads(self.cache_file().read_text(encoding="utf-8"))
        for bad_at in (time.time() - self.installer.ASAR_CACHE_TTL_S - 10, time.time() + 60, True, "bad"):
            bad = dict(data, at=bad_at)
            self.cache_file().write_text(json.dumps(bad), encoding="utf-8")
            self.assertIsNone(self.installer._read_asar_cache(self.runtime, self.pi, self.asar))
        self.cache_file().write_text(json.dumps(dict(data, isZcode=False)), encoding="utf-8")
        self.assertIsNone(self.installer._read_asar_cache(self.runtime, self.pi, self.asar))

        # 7. 缓存文件损坏
        self.cache_file().write_text("{broken", encoding="utf-8")
        self.installer.run_hook()
        self.assertEqual(self.snapshot.call_count, 8)

    def test_non_present_patch_clears_stale_cache(self):
        self.installer.run_hook()
        self.assertTrue(self.cache_file().is_file())
        self.write_asar(injected=True, extra_bytes=b"/* changed */")
        self.supplement.return_value = {
            "archive": {"status": "present"},
            "relay": {"status": "present"},
            "bridge": {"status": "skipped-unknown"},
        }
        self.installer.run_hook()
        self.assertFalse(self.cache_file().exists())

    def test_resolve_paths_reuses_is_zcode_cache_and_never_caches_fake_asar(self):
        # 真实 ZCode 归档（未注入 + 安装失败）写入 isZcode=True, patchesPresent=False
        self.write_asar(injected=False, zcode_pkg=True)
        with mock.patch.object(self.pi, "install", return_value=False), \
                mock.patch.object(self.pi, "pending_tmp", side_effect=Exception("none")), \
                mock.patch.object(self.installer, "_host_adapted", return_value=True):
            self.installer.run_hook()
        record = json.loads(self.cache_file().read_text(encoding="utf-8"))
        self.assertTrue(record["isZcode"])
        self.assertFalse(record["patchesPresent"])
        # 生产路径 resolve_paths 命中 isZcode 跳过 is_zcode_asar
        with mock.patch.dict(os.environ, {"ZCODE_ASAR": str(self.asar)}), \
                mock.patch.object(self.installer, "is_zcode_asar", side_effect=AssertionError("cached")):
            os.environ.pop("ZUSAGE_PLUGIN_ASAR", None)
            _rt, resolved_pi = self.installer.resolve_paths(self.runtime)
        self.assertEqual(resolved_pi.ASAR, self.asar)
        # patchesPresent=False 绝不会让 run_hook 误走稳态快路径
        with mock.patch.object(self.pi, "install", return_value=False) as install_mock, \
                mock.patch.object(self.pi, "pending_tmp", side_effect=Exception("none")), \
                mock.patch.object(self.installer, "_host_adapted", return_value=True):
            self.installer.run_hook()
        install_mock.assert_called_once()

        # 非 ZCode 假归档绝不落盘缓存文件（specs/hooks-startup-perf.md：绝不缓存 isZcode=False）
        self.cache_file().unlink(missing_ok=True)
        self.write_asar(injected=True, zcode_pkg=False)
        self.installer.run_hook()
        self.assertFalse(self.cache_file().exists())

    def test_cache_write_and_clear_use_retrying_primitives(self):
        import runtime_lock as rl
        with mock.patch.object(rl, "_replace_retrying", wraps=rl._replace_retrying) as repl, \
                mock.patch.object(rl, "_unlink_retrying", wraps=rl._unlink_retrying) as unlk:
            self.installer.run_hook()
            self.installer._clear_asar_cache(self.runtime)
        repl.assert_called_once()
        unlk.assert_called_once_with(self.cache_file())
        self.assertFalse(self.cache_file().exists())

    def test_optout_does_not_create_cache_and_respects_early_exit(self):
        (self.runtime / ".plugin-overlay-optout").write_text("1", encoding="utf-8")
        (self.runtime / ".plugin-overlay-nudge").write_text(self.installer._plugin_version(), encoding="utf-8")
        self.installer.run_hook()
        self.assertFalse(self.cache_file().exists())

        # 先稳态落缓存，再启用 optout：命中缓存仍走 optout 提前退出、不调 save_runtime_config
        (self.runtime / ".plugin-overlay-optout").unlink()
        self.installer.run_hook()
        self.assertTrue(self.cache_file().is_file())
        self.save_cfg.reset_mock()
        (self.runtime / ".plugin-overlay-optout").write_text("1", encoding="utf-8")
        out = self.installer.run_hook()
        self.assertEqual(out, {"suppressOutput": True})
        self.save_cfg.assert_not_called()
        self.assertNotIn("bridge", self.installer.LAST_DIAG)
        self.assertNotIn("mobileRelay", self.installer.LAST_DIAG)

    def test_cli_install_and_remove_clear_asar_cache(self):
        self.installer.run_hook()
        self.assertTrue(self.cache_file().is_file())
        with mock.patch.object(sys, "argv", ["overlay_install.py", "remove"]), \
                mock.patch.object(self.pi, "remove", return_value=True), \
                mock.patch.object(self.installer, "remove_renderer_bridge", return_value={"status": "absent"}), \
                contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit) as exited:
                self.installer.main()
        self.assertEqual(exited.exception.code, 0)
        self.assertFalse(self.cache_file().exists())

        (self.runtime / ".plugin-overlay-optout").unlink(missing_ok=True)
        self.installer.run_hook()
        self.assertTrue(self.cache_file().is_file())
        with mock.patch.object(sys, "argv", ["overlay_install.py", "install"]), \
                mock.patch.object(self.installer, "_install_overlay", return_value=True), \
                mock.patch.object(self.installer, "ensure_renderer_bridge", return_value={"status": "present"}), \
                contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit) as exited:
                self.installer.main()
        self.assertEqual(exited.exception.code, 0)
        self.assertFalse(self.cache_file().exists())


if __name__ == "__main__":
    unittest.main()
