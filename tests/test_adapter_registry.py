# -*- coding: utf-8 -*-
"""RaxBox Foundation Phase II S02：adapter registry 分派契约与断路变异
。

锁定：
- R03 旧 connect() 行为逐字不变：优先级/别名/未知宿主回落 zcode/连接标记/缺库报错不新建。
- R01/R06 真实生产入口断路变异：把注册表里的 reader 换成 sentinel 后，真实 CLI 入口
  （zusage.main(["now"])）与真实 MCP 链（usage_mcp.tool_token_usage，子进程）必须失败
  或改变；另一宿主不受影响；恢复原 reader 后全绿。禁止只断言工厂被调用。
- R02 两个内置适配器：同一 _BUILTIN_ADAPTERS 播种，无第二事实源；registry_adapters 内省。
- R04 独立 Fake Host：fake-contract 独立 id + 真实 in-memory reader（tests/hosts/
  fake_contract_reader.py）走同一 _adapter_open 分派；生产注册表不含 fake（AST 断言
  zusage.py 无 registry_register 调用）；未知/空 id/重复/覆盖内置一律 fail-closed。
- R05 兼容独立产物：子进程用「仅 zusage.py + usage_mcp.py」两文件目录跑 MCP 链
  （可选伴随模块缺席降级 + MCP 生产入口消费注册表）。

隔离：os.environ 清 ZUSAGE_*/DB env；config 走 _effective_host_cfg 替身；detect_agent
钉 zcode；DB 路径 patch 到临时目录（不触真实库，无网络）。

运行：python3 -B -m unittest tests/test_adapter_registry.py
"""
import ast
import importlib.util
import io
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("adapter_registry_zusage", REPO / "zusage.py")
fake_reader_mod = load(
    "adapter_registry_fake_reader", REPO / "tests" / "hosts" / "fake_contract_reader.py")

CLEAN_ENV = {k: v for k, v in os.environ.items()
             if k not in ("ZUSAGE_HOST", "ZUSAGE_AGENT", "ZUSAGE_WORKBUDDY_DB",
                          "CODEBUDDY_PLUGIN_ROOT", "ZCODE_PLUGIN_ROOT",
                          "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR")}
CFG = {"context_window": 128000}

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

# 与 tests/test_data_contract.py 同款 22 列 model_usage 行；时间戳钉「刚刚」，
# 让「当前会话」与「今日」两个口径都能看到这行（旧时间戳两格都会是 0）
_NOW = int(time.time() * 1000)
_FAKE_ROW = fake_reader_mod.fake_row(started_at=_NOW - 30_000,
                                     first_token_at=_NOW - 29_000,
                                     completed_at=_NOW - 20_000)


def _seed_zcode_db(path):
    con = sqlite3.connect(str(path))
    con.executescript(ZCODE_SCHEMA)
    con.execute("insert into session (id, title) values ('sess-1', '基线会话')")
    con.execute("insert into model_usage values (" + ",".join("?" * 22) + ")", _FAKE_ROW)
    con.commit()
    con.close()


def _seed_wb_db(path):
    con = sqlite3.connect(str(path))
    con.executescript(WB_SCHEMA)
    con.execute(
        "insert into sessions (id, cwd, user_id, title, custom_title, status, created_at,"
        " updated_at, last_activity_at, deleted_at, is_playground, is_background_automation,"
        " model, context_window) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ("sess-wb-1", "D:/work/alpha", "u1", "WB 基线会话", None, "working",
         _NOW, _NOW, _NOW, None, 0, None, "wb-model", 1000000))
    con.execute(
        "insert into session_usage (session_id, used, size, updated_at, credit_json)"
        " values (?,?,?,?,?)", ("sess-wb-1", 83004, 1000000, _NOW, None))
    con.commit()
    con.close()


def _sentinel_reader(host_hint):
    def _reader():
        raise RuntimeError(f"sentinel reader: {host_hint} 被断路变异替换")
    return _reader


class AdapterRegistryBase(unittest.TestCase):
    def setUp(self):
        env_patch = mock.patch.dict(os.environ, CLEAN_ENV, clear=True)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-adapter-registry-")
        self.addCleanup(self.tmp.cleanup)
        self.zcode_db = Path(self.tmp.name) / "zcode.db"
        self.wb_db = Path(self.tmp.name) / "workbuddy.db"
        _seed_zcode_db(self.zcode_db)
        _seed_wb_db(self.wb_db)
        self._patch(zusage, "zcode_db_path", lambda cfg=None: self.zcode_db)
        self._patch(zusage, "workbuddy_db_path", lambda cfg=None: self.wb_db)
        self._patch(zusage, "_effective_host_cfg",
                    lambda cfg=None, **kw: dict(CFG))
        self._patch(zusage, "detect_agent", lambda env=None: zusage.AGENT_ZCODE)
        # 注册表状态守恒：每个用例结束恢复出厂播种（防变异泄漏到同进程其他用例）。
        # 注意 new=：_ADAPTERS 是普通 dict，不能让 patch 造出 MagicMock。
        patch = mock.patch.object(
            zusage, "_ADAPTERS",
            {host: dict(entry) for host, entry in zusage._BUILTIN_ADAPTERS.items()})
        patch.start()
        self.addCleanup(patch.stop)

    def _patch(self, target, name, side_effect):
        patch = mock.patch.object(target, name, side_effect=side_effect)
        patch.start()
        self.addCleanup(patch.stop)


class LegacyConnectTests(AdapterRegistryBase):
    """R03：旧入口行为逐字不变（优先级、别名、回落、标记、缺库）。"""

    def test_connect_explicit_hosts_marked(self):
        con = zusage.connect("zcode")
        self.addCleanup(con.close)
        self.assertEqual(con.zusage_host, zusage.HOST_ZCODE)
        con_wb = zusage.connect("workbuddy")
        self.addCleanup(con_wb.close)
        self.assertEqual(con_wb.zusage_host, zusage.HOST_WORKBUDDY)

    def test_connect_alias_and_unknown_fallback_to_zcode(self):
        con = zusage.connect("wb")   # 别名 → workbuddy
        self.addCleanup(con.close)
        self.assertEqual(con.zusage_host, zusage.HOST_WORKBUDDY)
        con_unknown = zusage.connect("bogus-host")   # 未知 → 默认 zcode（旧语义，不报错）
        self.addCleanup(con_unknown.close)
        self.assertEqual(con_unknown.zusage_host, zusage.HOST_ZCODE)

    def test_connect_missing_db_raises_without_creating_file(self):
        missing = Path(self.tmp.name) / "missing.db"
        self._patch(zusage, "zcode_db_path", lambda cfg=None: missing)
        with self.assertRaises((sqlite3.Error, OSError, ValueError)):
            zusage.connect("zcode")
        self.assertFalse(missing.exists(), "缺库不得新建空库（v32 审查修复语义）")

    def test_connect_output_matches_legacy_golden(self):
        # 真实渲染链消费注册表分派的连接（同进程真实入口；跨进程断路见 MutationTests）
        out = io.StringIO()
        with redirect_stdout(out):
            zusage.main(["now"])
        text = out.getvalue()
        self.assertIn("output 100", text)


class DelegationTests(AdapterRegistryBase):
    """R01/R06：分派权在注册表——sentinel 断路必须改变真实入口行为。"""

    def _replace_reader(self, host_id, factory):
        original = zusage._ADAPTERS[host_id]["reader"]
        zusage._ADAPTERS[host_id]["reader"] = factory
        self.addCleanup(zusage._ADAPTERS.__setitem__, host_id,
                        {"reader": original})

    def test_registry_reader_is_the_dispatch(self):
        calls = []
        original = zusage._ADAPTERS[zusage.HOST_ZCODE]["reader"]

        def recording():
            calls.append("zcode")
            return original()
        self._replace_reader(zusage.HOST_ZCODE, recording)
        con = zusage.connect("zcode")
        self.addCleanup(con.close)
        self.assertEqual(calls, ["zcode"], "connect 必须经注册表工厂")

    def test_sentinel_breaks_real_cli_entry_and_restores(self):
        baseline = io.StringIO()
        with redirect_stdout(baseline):
            zusage.main(["now"])
        self.assertIn("output 100", baseline.getvalue())

        host_id = zusage.HOST_ZCODE
        original = zusage._ADAPTERS[host_id]["reader"]
        self._replace_reader(host_id, _sentinel_reader("zcode"))
        # S04 起 main 的失败映射含 RuntimeError（注册表 fail-closed 同走可行动提示，
        # specs/raxbox-foundation.md §3.3 收口）：断路观测从「裸抛」改为「exit 1 +
        # 查询失败提示 + 无正常统计」，变异杀伤等价。
        out = io.StringIO()
        with redirect_stdout(out):
            code = zusage.main(["now"])
        self.assertEqual(code, 1)
        self.assertIn("查询失败", out.getvalue())
        self.assertNotIn("output 100", out.getvalue())

        zusage._ADAPTERS[host_id]["reader"] = original   # 测试内显式还原（cleanup 兜底）
        restored = io.StringIO()
        with redirect_stdout(restored):
            zusage.main(["now"])
        self.assertIn("output 100", restored.getvalue(), "恢复原 reader 后真实入口必须回绿")

    def test_sentinel_on_zcode_leaves_workbuddy_untouched(self):
        self._replace_reader(zusage.HOST_ZCODE, _sentinel_reader("zcode"))
        out = io.StringIO()
        with redirect_stdout(out):
            zusage.main(["--host", "workbuddy", "now"])
        self.addCleanup(zusage.set_host, None)   # main 里 set_host 写了进程覆盖
        text = out.getvalue()
        self.assertIn("WorkBuddy", text)
        self.assertIn("credit", text)

    def test_both_sentinels_no_hidden_fallback(self):
        # 两个内置 reader 同时断路：connect 对两宿主都必须失败——证明没有绕开注册表的
        # if/else 回退路径（「实际路由仍走分支」的变异存活形态被此用例否决）
        self._replace_reader(zusage.HOST_ZCODE, _sentinel_reader("zcode"))
        self._replace_reader(zusage.HOST_WORKBUDDY, _sentinel_reader("wb"))
        with self.assertRaises(RuntimeError):
            zusage.connect("zcode")
        with self.assertRaises(RuntimeError):
            zusage.connect("workbuddy")

    def test_missing_builtin_entry_fails_closed(self):
        del zusage._ADAPTERS[zusage.HOST_ZCODE]
        with self.assertRaises(RuntimeError) as ctx:
            zusage.connect()
        self.assertIn("adapter not registered", str(ctx.exception))


class McpEntryMutationTests(AdapterRegistryBase):
    """R01/R06 跨进程证明：usage_mcp.tool_token_usage 的真实 MCP 链消费注册表分派。
    子进程目录只放 zusage.py + usage_mcp.py（R05：无伴随模块的独立产物形态）。"""

    def _run_mcp_probe(self, extra_code):
        solo = Path(self.tmp.name) / "solo"
        solo.mkdir(exist_ok=True)
        for name in ("zusage.py", "usage_mcp.py"):
            (solo / name).write_bytes((REPO / name).read_bytes())
        code = (
            "import sys; sys.path.insert(0, r'%s')\n"
            "%s\n"
            "import usage_mcp\n"
            "text = usage_mcp.tool_token_usage('today')\n"
            "assert 'input' in text, text[:200]\n"
            "print('MCP-PROBE-OK')\n" % (solo, extra_code))
        env = dict(CLEAN_ENV)
        env["ZCODE_SESSION_DB_PATH"] = str(self.zcode_db)
        env["PYTHONIOENCODING"] = "utf-8"
        # HOME 指向临时目录：隔离真实运行目录 config.json（hosts.zcode.db_path 覆盖
        # 优先于 env 注入，不隔离会在配了覆盖的机器上假红；Path.home 跟随 HOME）
        for home_key in ("HOME", "USERPROFILE"):
            env[home_key] = str(self.tmp.name)
        proc = subprocess.run([sys.executable, "-B", "-c", code],
                              capture_output=True, encoding="utf-8", errors="replace",
                              cwd=str(solo), env=env, timeout=60)
        return proc

    def test_mcp_entry_baseline_and_sentinel(self):
        proc = self._run_mcp_probe("")
        self.assertEqual(proc.returncode, 0, proc.stderr[-800:])
        self.assertIn("MCP-PROBE-OK", proc.stdout)

        mutated = self._run_mcp_probe(
            "import zusage\n"
            "def _sentinel(): raise RuntimeError('sentinel: registry reader replaced')\n"
            "zusage._ADAPTERS['zcode']['reader'] = _sentinel\n")
        self.assertNotEqual(mutated.returncode, 0,
                            "MCP 真实入口在注册表断路后必须失败")
        self.assertIn("sentinel", (mutated.stderr + mutated.stdout)[-800:])


class OpenRegisteredTests(AdapterRegistryBase):
    """R04：严格新入口 fail-closed + Fake Host 同分派。"""

    def test_fake_contract_routes_through_same_dispatch(self):
        # 注册进「本测试加载的」zusage 注册表（fake_reader_mod 自持另一份 zusage 加载，
        # 其 register 只作用于它自己的进程内注册表；本用例直接用本侧 registry_register）
        zusage.registry_register(
            fake_reader_mod.FAKE_HOST_ID,
            fake_reader_mod.FakeContractReader(
                rows=[fake_reader_mod.fake_row(rid="req-fake", started_at=_NOW - 30_000,
                                               first_token_at=_NOW - 29_000,
                                               completed_at=_NOW - 20_000)]))
        con = zusage.open_registered("fake-contract")
        self.addCleanup(con.close)
        self.assertEqual(con.zusage_host, "fake-contract",
                         "fake 标记自身 id，不冒充 zcode")
        self.assertIsInstance(con, sqlite3.Connection)
        out = io.StringIO()
        with redirect_stdout(out):
            print(zusage.render_current(con))
        self.assertIn("output 100", out.getvalue(), "真实渲染函数消费 fake 数据（同一分派）")

    def test_open_registered_unknown_and_empty_fail_closed(self):
        with self.assertRaises(ValueError):
            zusage.open_registered("no-such-host")
        with self.assertRaises(ValueError):
            zusage.open_registered("")
        with self.assertRaises(ValueError):
            zusage.open_registered(None)
        with self.assertRaises(ValueError):
            zusage.open_registered("wb")   # 别名不解析：精确 id 入口

    def test_open_registered_ignores_env_and_override(self):
        with mock.patch.dict(os.environ, {"ZUSAGE_HOST": "workbuddy"}):
            zusage.set_host("workbuddy")
            self.addCleanup(zusage.set_host, None)
            with mock.patch.object(zusage, "resolve_host",
                                   side_effect=AssertionError("open_registered 不得做宿主判定")):
                con = zusage.open_registered("zcode")
                self.addCleanup(con.close)
                self.assertEqual(con.zusage_host, zusage.HOST_ZCODE)

    def test_registry_register_fail_closed(self):
        zusage.registry_register("fake-contract", lambda: None)  # 先注册，重复才成立
        with self.assertRaises(ValueError):
            zusage.registry_register("fake-contract", lambda: None)  # 与已注册重复
        with self.assertRaises(ValueError):
            zusage.registry_register(zusage.HOST_ZCODE, lambda: None)  # 覆盖内置
        with self.assertRaises(ValueError):
            zusage.registry_register("   ", lambda: None)  # 空 id
        with self.assertRaises(ValueError):
            zusage.registry_register(123, lambda: None)  # 非 str id fail-closed
        with self.assertRaises(ValueError):
            zusage.registry_register("x-host", "not-callable")  # reader 不可调用
        self.assertNotIn("x-host", zusage._ADAPTERS, "失败的注册不得留下半条目")

    def test_production_source_never_registers(self):
        # R04「无生产自动注册」：zusage.py 全文无 registry_register 调用点（AST 扫描）
        source = (REPO / "zusage.py").read_text(encoding="utf-8")
        tree = ast.parse(source, "zusage.py")
        calls = {node.func.id for node in ast.walk(tree)
                 if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)}
        self.assertNotIn("registry_register", calls,
                         "生产源码出现 registry_register 调用（只允许定义与测试注入）")


class RegistryAdaptersTests(AdapterRegistryBase):
    """R02：注册表内省——单一事实源、稳定顺序、纯函数。"""

    def test_builtin_entries_stable(self):
        entries = zusage.registry_adapters()
        self.assertEqual(entries, [{"host_id": "minimax", "builtin": True},
                                   {"host_id": "workbuddy", "builtin": True},
                                   {"host_id": "zcode", "builtin": True}])

    def test_registry_adapters_lists_injected(self):
        zusage.registry_register(fake_reader_mod.FAKE_HOST_ID, lambda: None)
        entries = zusage.registry_adapters()
        self.assertEqual([e["host_id"] for e in entries],
                         ["fake-contract", "minimax", "workbuddy", "zcode"])
        self.assertEqual([e["builtin"] for e in entries], [False, True, True, True])

    def test_registry_adapters_pure(self):
        before = sorted(os.listdir(self.tmp.name))
        zusage.registry_adapters()
        self.assertEqual(sorted(os.listdir(self.tmp.name)), before, "无文件落盘")


if __name__ == "__main__":
    unittest.main()
