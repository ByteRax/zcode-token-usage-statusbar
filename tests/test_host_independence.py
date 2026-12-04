# -*- coding: utf-8 -*-
"""宿主独立性与损坏恢复（RaxBox Foundation P05，验收矩阵 I04/I05 抽样/I06）。

I04（独立插件缓存运行）：把 plugins/workbuddy-token-usage/ 与
plugins/zcode-token-usage-statusbar/ 整树复制到临时目录，在隔离 HOME/env 下从**副本**
路径 spawn 子进程——WB 侧跑 usage_mcp.py 全链（initialize/tools/list/tools/call today），
ZCode 侧跑 zusage.py today——证明两份插件副本脱离源码树自足运行（副本内运行时文件即
全部依赖，不回读仓库根）。
I05（抽样）：副本 usage_mcp 的 tools/list 只含 token_usage、serverInfo 名不变——独立
运行时契约不因副本而变。
I06（损坏与恢复）：WB 库 busy（EXCLUSIVE 锁）、WB 正文 JSONL 截断/坏行、ZCode 库
截断/非 SQLite 内容、无权限文件——全部有界（不挂起），行为按现实现锁定。

子进程统一 encoding="utf-8" 读输出、带超时保护、Windows 下 CREATE_NO_WINDOW。
全部合成夹具与隔离 env/HOME，不读开发机真实数据源。
"""
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

import importlib.util

ROOT = Path(__file__).resolve().parents[1]
# 直跑脚本形态（python3 tests/xxx.py）下 sys.path[0]=tests/：把仓库根放进 path，
# zusage 内部的可选 import（wb_usage/usage_stats）才与 -m unittest / discover 形态同源。
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
WB_PLUGIN = ROOT / "plugins" / "workbuddy-token-usage"
ZC_PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
SUBPROC_TIMEOUT = 120

_ISOLATED_ENV_KEYS = ("ZUSAGE_HOST", "ZUSAGE_WORKBUDDY_DB", "WORKBUDDY_HOME", "ZUSAGE_AGENT",
                      "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR",
                      "CODEBUDDY_PLUGIN_ROOT", "ZCODE_PLUGIN_ROOT",
                      "ZCODE_DESKTOP_HOME_DIR", "ZUSAGE_REMOTE_CHILD",
                      "PYTHONPATH", "PYTHONHOME")   # PYTHON* 防副本自足证明被回读削弱（R09J F1）


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = _load("host_independence_zusage", ROOT / "zusage.py")
wb_usage = _load("host_independence_wb_usage", ROOT / "wb_usage.py")

ZCODE_SCHEMA = """
create table session (id text primary key, title text, parent_id text, time_created integer,
  summary_additions integer, summary_deletions integer, summary_files integer,
  project_id text, directory text);
create table model_usage (id text primary key, session_id text, turn_id text, query_source text,
  agent text, provider_id text, model_id text, status text, started_at integer, first_token_at integer,
  completed_at integer, duration_ms integer, time_to_first_token_ms integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, tool_call_count integer,
  retry_count integer, context_exceeded integer);
create table turn_usage (session_id text, turn_id text, status text, model_request_count integer,
  model_retry_count integer, tool_call_count integer, tool_error_count integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, duration_ms integer,
  time_to_first_token_ms integer);
create table tool_usage (session_id text, tool_name text, status text, duration_ms integer);
"""

WB_SCHEMA = """
create table sessions (
  id text primary key, cwd text, user_id text, title text, custom_title text, status text,
  created_at integer, updated_at integer, last_activity_at integer, deleted_at integer,
  is_playground integer default 0, is_background_automation integer,
  model text, context_window integer
);
create table session_usage (
  session_id text primary key, used integer not null, size integer not null,
  updated_at integer not null, credit_json text
);
"""


def isolate_env(test):
    patcher = mock.patch.dict(os.environ, {}, clear=False)
    patcher.start()
    test.addCleanup(patcher.stop)
    for name in _ISOLATED_ENV_KEYS:
        if name in os.environ:
            saved = os.environ.pop(name)
            test.addCleanup(os.environ.__setitem__, name, saved)


def sandbox_env(home, extra=None):
    """子进程隔离 env：保留 PATH 等系统项，HOME/数据源键全部重定向到沙箱。"""
    env = dict(os.environ)
    for key in _ISOLATED_ENV_KEYS:
        env.pop(key, None)
    env["HOME"] = str(home)
    env["USERPROFILE"] = str(home)   # Windows 路径族同隔离
    for key, value in (extra or {}).items():
        env[key] = str(value)
    return env


def spawn(cmd, input_text="", env=None, cwd=None, timeout=SUBPROC_TIMEOUT):
    """有界子进程：UTF-8 解码、超时保护、Windows 防闪窗（tests.md §Windows 纪律）。"""
    return subprocess.run([str(c) for c in cmd], input=input_text, capture_output=True,
                          encoding="utf-8", timeout=timeout,   # 严格解码（tests.md ①）：产品钉子坏时才看得见
                          env=env, cwd=None if cwd is None else str(cwd),
                          creationflags=CREATE_NO_WINDOW)


def now_ms():
    return int(time.time() * 1000)


def today_ms(now):
    """今天本地零点之后的可靠时间戳（零点后 1 小时内压回零点与 now 的中点，
    手法同 tests/test_hosts_workbuddy.py 的 _today_ms）。"""
    day = int(datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)
    stamp = now - 3600_000
    return stamp if stamp >= day else day + (now - day) // 2


def build_wb_fixture(root):
    """最小 WB 夹具：wb-live（working，今日，含正文两次有效调用）+ wb-done（2 天前）。
    返回 (db_path, projects_root)。正文 ts 钉在真实今天（子进程不共享测试进程的打桩）。"""
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    db_path = root / "workbuddy.db"
    now = now_ms()
    t0 = today_ms(now)
    con = sqlite3.connect(str(db_path))
    con.executescript(WB_SCHEMA)
    con.executemany(
        "insert into sessions (id, cwd, user_id, title, custom_title, status, created_at,"
        " updated_at, last_activity_at, deleted_at, is_playground, is_background_automation,"
        " model, context_window) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [("wb-live", "D:/work/alpha", "u1", "独立运行会话", None, "working",
          t0, t0 + 9000, t0 + 9000, None, 0, None, "deepseek-v4.1-flash", 1000000),
         ("wb-done", "D:/work/beta", "u1", "历史会话", None, "completed",
          now - 3 * 86400_000, now - 2 * 86400_000, now - 2 * 86400_000, None, 0, None,
          "deepseek-v4-pro", 300000)])
    con.executemany(
        "insert into session_usage (session_id, used, size, updated_at, credit_json)"
        " values (?,?,?,?,?)",
        [("wb-live", 83004, 1000000, t0 + 9000, json.dumps({"01a1a635": 2.5})),
         ("wb-done", 44583, 0, now - 2 * 86400_000, json.dumps({"01a19ce": 0.72}))])
    con.commit()
    con.close()

    def call(ts, req, prompt, completion):
        return {"id": f"call-{req}", "type": "function_call", "timestamp": ts,
                "sessionId": "wb-live", "cwd": "D:/work/alpha", "callId": f"c-{req}",
                "name": "Bash",
                "providerData": {"conversationRequestId": req, "stepSeq": 1,
                                 "model": "deepseek-v4.1-flash", "agent": "cli",
                                 "rawUsage": {"prompt_tokens": prompt,
                                              "completion_tokens": completion,
                                              "total_tokens": prompt + completion,
                                              "completion_tokens_details": {"reasoning_tokens": 0},
                                              "prompt_tokens_details": {"cached_tokens": 0},
                                              "credit": 0.1}}}

    rows = [
        {"id": "m0", "type": "message", "role": "user", "timestamp": t0,
         "sessionId": "wb-live", "cwd": "D:/work/alpha"},
        call(t0 + 2000, "req-1", 1000, 200),                      # 窗口 2000ms → 100 t/s
        {"id": "res-1", "type": "function_call_result", "timestamp": t0 + 5000,
         "sessionId": "wb-live", "cwd": "D:/work/alpha", "callId": "c-req-1",
         "name": "Bash", "status": "completed"},
        call(t0 + 9000, "req-2", 500, 300),                       # 窗口 4000ms → 75 t/s
    ]
    proj = root / "projects" / "d-work-alpha"
    proj.mkdir(parents=True, exist_ok=True)
    (proj / "wb-live.jsonl").write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
    return db_path, root / "projects"


def build_zcode_fixture(path, out_tokens=333):
    now = now_ms()
    t0 = today_ms(now)
    con = sqlite3.connect(str(path))
    con.row_factory = sqlite3.Row
    con.executescript(ZCODE_SCHEMA)
    con.execute("insert into session (id, title, time_created, directory) values (?,?,?,?)",
                ("s", "独立运行", t0 - 1000, "/w/alpha"))
    con.execute(
        "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ("r1", "s", "t1", "main_turn", "", "account:test", "GLM-5.3", "completed",
         t0, t0 + 1000, t0 + 5000, 4000, 1000, 10, out_tokens, 0, 0, 0, out_tokens + 10, 0, 0, 0))
    con.commit()
    con.close()
    return path


def parse_mcp_responses(text):
    """stdout 按行解析 JSON-RPC 响应，按 id 索引（usage_mcp 每响应一行）。"""
    out = {}
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        if isinstance(msg, dict) and "id" in msg:
            out[msg["id"]] = msg
    return out


class I04WorkbuddyCopyIndependenceTests(unittest.TestCase):
    """I04：WB 插件副本（整树复制到临时目录）脱离源码树跑通 MCP 全链。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.tmp_path = Path(self.tmp.name)
        self.copy_root = self.tmp_path / "wb-plugin-copy"
        shutil.copytree(WB_PLUGIN, self.copy_root)
        # 产品 sanctioned 的浮层关闭方式（docs/hosts.md §6）：沙箱里绝不拉起 CDP 注入器
        (self.copy_root / "config.json").write_text(
            json.dumps({"agents": {"workbuddy": {"overlay": False}}}), encoding="utf-8")
        home = self.tmp_path / "home"
        home.mkdir()
        self.db, self.projects = build_wb_fixture(self.tmp_path / "data")
        self.env = sandbox_env(home, {"ZUSAGE_HOST": "workbuddy",       # 与插件清单 mcpServers.env 同款
                                      "ZUSAGE_WORKBUDDY_DB": self.db,
                                      "WORKBUDDY_HOME": self.tmp_path / "data"})

    def mcp_roundtrip(self, frames):
        done = spawn([sys.executable, self.copy_root / "usage_mcp.py"],
                     input_text="".join(json.dumps(f) + "\n" for f in frames),
                     env=self.env, cwd=self.tmp_path / "home")
        self.assertNotIn("Traceback", done.stderr, done.stderr)
        resp = parse_mcp_responses(done.stdout)
        for frame_id in (f.get("id") for f in frames):
            self.assertIn(frame_id, resp, "MCP 响应缺帧：\n" + done.stdout[:2000])
        return resp

    def test_i04_copy_runs_full_mcp_chain_today(self):
        """副本 usage_mcp.py：initialize → tools/call(today, host=workbuddy) 全链绿，
        数据读自沙箱夹具库与沙箱正文（副本即全部运行时依赖）。"""
        resp = self.mcp_roundtrip([
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2024-11-05", "capabilities": {},
                        "clientInfo": {"name": "contract-test", "version": "0"}}},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
             "params": {"name": "token_usage",
                        "arguments": {"scope": "today", "host": "workbuddy"}}},
        ])
        call = resp[3]["result"]
        self.assertFalse(call.get("isError"), call.get("content"))
        text = call["content"][0]["text"]
        self.assertIn("[WorkBuddy]", text)
        self.assertIn("deepseek-v4.1-flash", text)   # 今日模型明细来自沙箱正文
        self.assertIn("500", text)                    # 出 500（200+300，正文逐请求聚合）
        self.assertIn("2.0K", text)                   # 合计 2000（入 1500 + 出 500）
        self.assertNotIn("查询失败", text)

    def test_i05_tools_list_and_server_info_contract_in_copy(self):
        """I05 抽样：独立运行时契约不因副本而变——tools/list 只含 token_usage、
        serverInfo 名与 host 参数枚举不变。"""
        resp = self.mcp_roundtrip([
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2024-11-05", "capabilities": {},
                        "clientInfo": {"name": "contract-test", "version": "0"}}},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        ])
        init = resp[1]["result"]
        self.assertEqual(init["serverInfo"]["name"], "zcode-token-usage")
        self.assertEqual(init["protocolVersion"], "2024-11-05")
        tools = resp[2]["result"]["tools"]
        self.assertEqual([t["name"] for t in tools], ["token_usage"])
        host_schema = tools[0]["inputSchema"]["properties"]["host"]
        self.assertEqual(host_schema["enum"], ["zcode", "workbuddy"])


class I04ZcodeCopyIndependenceTests(unittest.TestCase):
    """I04：ZCode 插件副本（整树复制到临时目录）独立跑 CLI today 报表。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.tmp_path = Path(self.tmp.name)
        self.copy_root = self.tmp_path / "zc-plugin-copy"
        shutil.copytree(ZC_PLUGIN, self.copy_root)
        self.db = build_zcode_fixture(self.tmp_path / "zcode-fixture.sqlite")
        # 副本 config 显式钉库位置（hosts.zcode.db_path 是产品覆盖层，specs/db-path-config-override.md）
        (self.copy_root / "config.json").write_text(
            json.dumps({"hosts": {"zcode": {"db_path": str(self.db)}}}), encoding="utf-8")
        home = self.tmp_path / "home"
        home.mkdir()
        self.env = sandbox_env(home)

    def test_i04_copy_renders_today_report_off_the_repo(self):
        done = spawn([sys.executable, self.copy_root / "zusage.py", "today"],
                     env=self.env, cwd=self.tmp_path / "home")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertNotIn("Traceback", done.stdout + done.stderr)
        self.assertIn("■", done.stdout)               # 报表头
        self.assertIn("333", done.stdout)             # 夹具输出 tokens 出现在今日行
        self.assertNotIn("查询失败", done.stdout)


class I06InProcessBase(unittest.TestCase):
    """I06 进程内面：与 test_cross_host_contract 同款隔离层（本文件自包含副本）。"""

    def setUp(self):
        isolate_env(self)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.tmp_path = Path(self.tmp.name)
        home_patcher = mock.patch.object(zusage.Path, "home", return_value=self.tmp_path)
        home_patcher.start()
        self.addCleanup(home_patcher.stop)
        cfg_patcher = mock.patch.object(zusage, "CONFIG_PATH", self.tmp_path / "absent-config.json")
        cfg_patcher.start()
        self.addCleanup(cfg_patcher.stop)
        self.addCleanup(zusage.set_host, None)
        lang_patcher = mock.patch.object(zusage, "_LANG", "zh")
        lang_patcher.start()
        self.addCleanup(lang_patcher.stop)
        agg_patcher = mock.patch.object(zusage, "_AGG_CACHE", {})
        agg_patcher.start()
        self.addCleanup(agg_patcher.stop)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        zusage._INCR_STATES.clear()
        self.addCleanup(zusage._INCR_STATES.clear)
        if zusage._wb_usage is not None:
            zusage._wb_usage.cache_clear()


class I06BusyDbTests(I06InProcessBase):
    """I06-①：WB 库被 EXCLUSIVE 锁占住——查询有界（3s busy timeout × 探测+查询两跳），
    不挂起；行为按现实现锁定。ZCode 侧同场景降级零值帧（对照现行不对称语义）。"""

    @staticmethod
    def lock_db(db_path):
        holder = sqlite3.connect(str(db_path))
        holder.execute("BEGIN EXCLUSIVE")
        return holder

    def test_i06_wb_busy_snapshot_raises_bounded_and_cli_reports(self):
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        db, projects = build_wb_fixture(self.tmp_path / "wbdata")
        holder = self.lock_db(db)
        self.addCleanup(holder.close)
        env = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(db),
                                           "WORKBUDDY_HOME": str(self.tmp_path / "wbdata")})
        env.start()
        self.addCleanup(env.stop)
        host_patcher = mock.patch.object(zusage, "_HOST_OVERRIDE", "workbuddy")
        host_patcher.start()
        self.addCleanup(host_patcher.stop)
        started = time.monotonic()
        with self.assertRaises(sqlite3.OperationalError):   # 现实现：busy 从 wb_snapshot 抛出
            zusage.snapshot()
        self.assertLess(time.monotonic() - started, 30, "busy 查询必须被 busy timeout 有界")
        # CLI 入口把锁库转成可行动提示 + 退出码 1（有界、不挂、无栈回溯）
        home = self.tmp_path / "home-cli"
        home.mkdir(exist_ok=True)
        done = spawn([sys.executable, ROOT / "zusage.py", "--host", "workbuddy", "today"],
                     env=sandbox_env(home, {"ZUSAGE_WORKBUDDY_DB": db,
                                            "WORKBUDDY_HOME": self.tmp_path / "wbdata"}),
                     timeout=60)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn("查询失败", done.stdout + done.stderr)
        self.assertNotIn("Traceback", done.stdout + done.stderr)

    def test_i06_zcode_busy_degrades_to_zero_frame(self):
        """对照面（现行为）：ZCode 库 busy 时 snapshot 不抛——降级零值形 + local_error。"""
        db = self.tmp_path / "zcode-busy.sqlite"
        build_zcode_fixture(db)
        holder = self.lock_db(db)
        self.addCleanup(holder.close)
        db_patcher = mock.patch.object(zusage, "DB_PATH", db)
        db_patcher.start()
        self.addCleanup(db_patcher.stop)
        host_patcher = mock.patch.object(zusage, "_HOST_OVERRIDE", "zcode")
        host_patcher.start()
        self.addCleanup(host_patcher.stop)
        # R08W 第二轮 MAJOR：进程内隔离不弹 HOME（_desktop_home 直读 env），
        # 不打桩 _remote_setup 会实读开发机 ~/.zcode/v2/setting.json（条件性真实远端探测）
        remote_patcher = mock.patch.object(zusage, "_remote_setup", return_value=None)
        remote_patcher.start()
        self.addCleanup(remote_patcher.stop)
        started = time.monotonic()
        snap = zusage.snapshot(force_sid="s")
        self.assertLess(time.monotonic() - started, 30, "busy 查询必须被 busy timeout 有界")
        self.assertEqual(snap["host"], "zcode")
        self.assertTrue(snap["local_error"])
        self.assertEqual(snap["today"]["total"], 0)
        self.assertEqual(snap["session"]["sid"], "")


class I06CorruptionTests(I06InProcessBase):
    """I06-②③④：截断/坏行/非 SQLite 内容/无权限——解析跳过与降级零值形。"""

    def test_i06_wb_transcript_bad_and_truncated_lines_partial_output(self):
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        db, projects = build_wb_fixture(self.tmp_path / "wbdata")
        good = (projects / "d-work-alpha" / "wb-live.jsonl").read_text(encoding="utf-8")
        lines = good.splitlines()
        # 好行×2 + 坏 JSON 行 + 合法 JSON 非对象行 + 截断尾行（无换行的半条记录）
        poisoned = "\n".join([lines[0], lines[1], "{not json", "[1, 2]",
                              lines[3][:60]]) + "\n"
        target = projects / "d-work-alpha" / "wb-live.jsonl"
        target.write_text(poisoned, encoding="utf-8")
        zusage._wb_usage.cache_clear()
        # 既有 wb_usage 测试手法：直接锁解析层的跳过语义
        parsed = wb_usage.parse_transcript(target)
        self.assertEqual(parsed["turns"], 1)          # 坏行/截断行跳过，好记录照常出数
        self.assertEqual(len(parsed["requests"]), 1)
        # 生产入口（snapshot → wb_snapshot）部分产出、不整帧失败
        env = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(db),
                                           "WORKBUDDY_HOME": str(self.tmp_path / "wbdata")})
        env.start()
        self.addCleanup(env.stop)
        host_patcher = mock.patch.object(zusage, "_HOST_OVERRIDE", "workbuddy")
        host_patcher.start()
        self.addCleanup(host_patcher.stop)
        if zusage._pricing is not None:
            real_configure = zusage._pricing.configure
            pricing = mock.patch.object(
                zusage._pricing, "configure",
                lambda *a, **k: real_configure({}, config_dir=self.tmp_path))
            pricing.start()
            self.addCleanup(pricing.stop)
        snap = zusage.snapshot()
        self.assertEqual(snap["host"], "workbuddy")
        self.assertFalse(snap["local_error"])
        base = snap["session"]
        self.assertEqual(base["requests"], 1)         # 只剩首行用户消息后的第一次有效调用
        self.assertEqual(base["input"], 1000)
        self.assertEqual(base["output"], 200)

    def test_i06_zcode_garbage_and_truncated_db_degrade_with_local_error(self):
        remote_patcher = mock.patch.object(zusage, "_remote_setup", return_value=None)
        remote_patcher.start()
        self.addCleanup(remote_patcher.stop)
        host_patcher = mock.patch.object(zusage, "_HOST_OVERRIDE", "zcode")
        host_patcher.start()
        self.addCleanup(host_patcher.stop)
        garbage = self.tmp_path / "garbage.sqlite"
        garbage.write_bytes(b"definitely not a sqlite database header ......")
        truncated = self.tmp_path / "truncated.sqlite"
        build_zcode_fixture(truncated)
        truncated.write_bytes(truncated.read_bytes()[:len(truncated.read_bytes()) // 3])
        for name, path in (("garbage", garbage), ("truncated", truncated)):
            with self.subTest(db=name):
                with mock.patch.object(zusage, "DB_PATH", path):
                    snap = zusage.snapshot(force_sid="s")
                self.assertEqual(snap["host"], "zcode")
                self.assertTrue(snap["local_error"], "坏库文件必须带 local_error 降级")
                self.assertEqual(snap["today"]["total"], 0)
                self.assertEqual(snap["today"]["requests"], 0)
                self.assertEqual(snap["session"]["sid"], "")   # 本地明细不可用：零值形
                self.assertEqual([r["sid"] for r in snap["recent"]], ["s"])
                self.assertEqual(snap["recent"][0]["total"], 0)
                self.assertEqual(snap["not_local"], ["s"])

    def test_i06_zcode_corrupt_db_cli_reports_bounded(self):
        garbage = self.tmp_path / "garbage-cli.sqlite"
        garbage.write_bytes(b"not a database")
        home = self.tmp_path / "home-cli"
        home.mkdir()
        done = spawn([sys.executable, ROOT / "zusage.py", "today"],
                     env=sandbox_env(home, {"ZCODE_SESSION_DB_PATH": garbage}),
                     timeout=60)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn("查询失败", done.stdout + done.stderr)
        self.assertNotIn("Traceback", done.stdout + done.stderr)

    @unittest.skipUnless(os.name == "posix", "chmod 000 权限面只在 POSIX 有意义")
    def test_i06_unreadable_db_degrades(self):
        if os.name == "posix" and hasattr(os, "geteuid") and os.geteuid() == 0:
            self.skipTest("root 可读任意文件，权限面不成立")
        db = self.tmp_path / "noperm.sqlite"
        build_zcode_fixture(db)
        os.chmod(db, 0)
        self.addCleanup(os.chmod, db, 0o644)   # 先于 tmp 清理恢复（LIFO）
        db_patcher = mock.patch.object(zusage, "DB_PATH", db)
        db_patcher.start()
        self.addCleanup(db_patcher.stop)
        host_patcher = mock.patch.object(zusage, "_HOST_OVERRIDE", "zcode")
        host_patcher.start()
        self.addCleanup(host_patcher.stop)
        remote_patcher = mock.patch.object(zusage, "_remote_setup", return_value=None)
        remote_patcher.start()
        self.addCleanup(remote_patcher.stop)
        snap = zusage.snapshot(force_sid="s")
        self.assertTrue(snap["local_error"])
        self.assertEqual(snap["session"]["sid"], "")
        self.assertEqual(snap["today"]["total"], 0)


class I04DistributionCompletenessTests(unittest.TestCase):
    """R09J F2：副本树 ⊇ sync_workbuddy FILES 全清单——「自足」从跑通的链升格为分发完整性。"""

    def test_workbuddy_copy_tree_contains_all_runtime_files(self):
        import importlib.util
        repo = Path(__file__).resolve().parent.parent
        spec = importlib.util.spec_from_file_location(
            "p05_sync_wb", repo / "scripts" / "sync_workbuddy_plugin.py")
        sync = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sync)
        copy_root = repo / "plugins" / "workbuddy-token-usage"
        for name in sync.FILES:
            self.assertTrue((copy_root / name).is_file(),
                            f"WB 副本缺运行时文件 {name}（同步链漏登记时本测试报警）")


class I06MissingPathTests(unittest.TestCase):
    """R08V F2：库路径不存在 → connect 抛错且不创建文件（v32「路径不存在不许建空库」守卫的直接断言）。"""

    def test_connect_missing_db_raises_and_creates_nothing(self):
        load = importlib.util.spec_from_file_location
        repo = Path(__file__).resolve().parent.parent
        spec = importlib.util.spec_from_file_location("p05_zusage_missing", repo / "zusage.py")
        zusage = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(zusage)
        missing = Path(tempfile.mkdtemp(prefix="zusage-p05-missing-")) / "nope.db"
        env_patch = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(missing),
                                                 "ZUSAGE_HOST": "workbuddy"}, clear=False)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.addCleanup(lambda: missing.parent.exists() and shutil.rmtree(missing.parent, True))
        with self.assertRaises(sqlite3.Error):
            zusage.connect()
        self.assertFalse(missing.exists(), "路径不存在时不许建空库（v32 守卫）")


if __name__ == "__main__":
    unittest.main()
