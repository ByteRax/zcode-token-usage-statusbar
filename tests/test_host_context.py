# -*- coding: utf-8 -*-
"""RaxBox Foundation Phase II S03：HostContext、五态能力与严格只读查询
（specs/raxbox-foundation.md §3.2；验收矩阵 C01-C06）。

锁定：
- C01 HostContext 不可变/opaque + usage-v1 真实 CLI 链（default_context → capability
  gate → strict ro → 有界窗口），不写 _HOST_OVERRIDE。
- C02 strict 只读：query_only 钳制（写拒绝）、无 fallback（缺库 FileNotFoundError，
  绝不新建/绝不读另一个库）、存在性预检。
- C03 双实例/双 profile 并发 interleave 无串、跨 host 同 id 不互认、错误隔离。
- C04 五态能力真实 gate：unknown 拒绝（open_context/usage-v1 双路）；supported/partial
  派生与 host_caps 同因；摘 gate 变异必红。
- C05 生命周期：close 100 次幂等；会话关后查询拒绝；probe 纯派生不触库。
- C06 legacy 回归：connect/resolve_host/旧子命令零改动（由既有套件继续锁定，本文件
  只加一条 usage-v1 与 legacy 并存冒烟）。

隔离：env 清空、config 替身、DB patch 到临时目录、fake-contract 注入走本侧
registry_register（不触真实库）。
"""
import importlib.util
import io
import os
import sqlite3
import tempfile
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


zusage = load("host_context_zusage", REPO / "zusage.py")
fake_reader_mod = load(
    "host_context_fake_reader", REPO / "tests" / "hosts" / "fake_contract_reader.py")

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

import time as _time
_NOW = int(_time.time() * 1000)


def _seed_row(rid, completed_at, output_tokens=100):
    return (rid, "sess-1", "turn1", "main_turn", "", "account:test", "GLM-5.3",
            "completed", completed_at - 30_000, completed_at - 29_000,
            completed_at, 30_000, 29_000, 10, output_tokens, 0, 0, 0,
            output_tokens + 10, 0, 0, 0)


class HostContextBase(unittest.TestCase):
    def setUp(self):
        env_patch = mock.patch.dict(os.environ, CLEAN_ENV, clear=True)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-host-context-")
        self.addCleanup(self.tmp.cleanup)
        self.zcode_db = Path(self.tmp.name) / "zcode.db"
        con = sqlite3.connect(str(self.zcode_db))
        con.executescript(ZCODE_SCHEMA)
        con.execute("insert into session (id, title) values ('sess-1', '基线会话')")
        con.execute("insert into model_usage values (" + ",".join("?" * 22) + ")",
                    _seed_row("req-1", _NOW - 20_000))
        con.execute("insert into model_usage values (" + ",".join("?" * 22) + ")",
                    _seed_row("req-2", _NOW - 10_000, output_tokens=200))
        con.commit()
        con.close()
        for name, fn in (("zcode_db_path", lambda cfg=None: self.zcode_db),):
            patch = mock.patch.object(zusage, name, side_effect=fn)
            patch.start()
            self.addCleanup(patch.stop)
        patch = mock.patch.object(zusage, "_effective_host_cfg",
                                  side_effect=lambda cfg=None, **kw: dict(CFG))
        patch.start()
        self.addCleanup(patch.stop)
        patch = mock.patch.object(zusage, "detect_agent",
                                  side_effect=lambda env=None: zusage.AGENT_ZCODE)
        patch.start()
        self.addCleanup(patch.stop)
        patch = mock.patch.object(
            zusage, "_ADAPTERS",
            {host: dict(entry) for host, entry in zusage._BUILTIN_ADAPTERS.items()})
        patch.start()
        self.addCleanup(patch.stop)


class HostContextContractTests(HostContextBase):
    """C01：不可变、校验、opaque 键。"""

    def test_immutable(self):
        ctx = zusage.default_context("zcode")
        with self.assertRaises(AttributeError):
            ctx.data_host_id = "workbuddy"
        with self.assertRaises(AttributeError):
            del ctx.generation

    def test_unregistered_host_fail_closed(self):
        with self.assertRaises(ValueError):
            zusage.HostContext(data_host_id="bogus-host")
        with self.assertRaises(ValueError):
            zusage.HostContext(data_host_id="")
        with self.assertRaises(ValueError):
            zusage.default_context("bogus-host")

    def test_opaque_machine_and_unique_instance(self):
        ctx1 = zusage.default_context("zcode")
        ctx2 = zusage.default_context("zcode")
        self.assertEqual(len(ctx1.machine_id), 16)
        self.assertRegex(ctx1.machine_id, r"^[0-9a-f]{16}$")
        # 不落主机名明文（hostname 即便很短也不应原样出现在 token 里）
        self.assertNotIn(ctx1.machine_id, ctx1.host_instance_id)
        self.assertNotEqual(ctx1.host_instance_id, ctx2.host_instance_id,
                            "instance 是进程内唯一 opaque token")
        self.assertRegex(ctx1.host_instance_id, r"^inst-[0-9a-f]{16}$")
        self.assertNotEqual(ctx1.generation, ctx2.generation, "运行代际单调")

    def test_scope_limited_profile(self):
        limited = zusage.default_context("zcode")
        self.assertTrue(limited.scope_limited)
        self.assertIsNone(limited.profile_id)
        scoped = zusage.HostContext(data_host_id="zcode", profile_id="prof-a")
        self.assertFalse(scoped.scope_limited)
        self.assertEqual(scoped.profile_id, "prof-a")
        with self.assertRaises(ValueError):
            zusage.HostContext(data_host_id="zcode", profile_id="x" * 129)

    def test_machine_id_deterministic_no_hostname_leak(self):
        import socket
        ctx = zusage.default_context("zcode")
        host = socket.gethostname()
        self.assertNotIn(host, ctx.machine_id, "机器 token 不得包含主机名明文")
        ctx2 = zusage.HostContext(data_host_id="zcode")
        self.assertEqual(ctx.machine_id, ctx2.machine_id, "同机可复现")


class StrictReadonlyTests(HostContextBase):
    """C02：strict ro 面。"""

    def test_strict_connection_rejects_writes(self):
        ctx = zusage.default_context("zcode")
        session = zusage.open_context(ctx)
        self.addCleanup(session.close)
        with self.assertRaises(sqlite3.Error):
            session._con.execute(
                "insert into model_usage values (" + ",".join("?" * 22) + ")",
                _seed_row("req-write", _NOW))

    def test_strict_missing_db_no_fallback_no_create(self):
        missing = Path(self.tmp.name) / "missing.db"
        patch = mock.patch.object(zusage, "zcode_db_path",
                                  side_effect=lambda cfg=None: missing)
        patch.start()
        self.addCleanup(patch.stop)
        ctx = zusage.default_context("zcode")
        with self.assertRaises(FileNotFoundError):
            zusage.open_context(ctx)
        self.assertFalse(missing.exists(), "strict 路径绝不新建库")

    def test_query_only_pragma_is_on(self):
        ctx = zusage.default_context("zcode")
        session = zusage.open_context(ctx)
        self.addCleanup(session.close)
        mode = session._con.execute("PRAGMA query_only").fetchone()[0]
        self.assertEqual(mode, 1)


class UsageV1QueryTests(HostContextBase):
    """C01：真实入口 + C04 gate + 窗口/limit 校验。"""

    def test_query_returns_rows_and_coverage(self):
        ctx = zusage.default_context("zcode")
        result = zusage.usage_v1_query(ctx, {"limit": 1})
        self.assertTrue(result["ok"])
        self.assertEqual(result["host"], "zcode")
        self.assertEqual(result["capability"]["data_read"], "supported")
        self.assertEqual(len(result["rows"]), 1)
        self.assertFalse(result["coverage"]["complete"])
        full = zusage.usage_v1_query(ctx)
        self.assertEqual(len(full["rows"]), 2)
        self.assertTrue(full["coverage"]["complete"])
        self.assertEqual({r["id"] for r in full["rows"]}, {"req-1", "req-2"})

    def test_query_window_half_open(self):
        ctx = zusage.default_context("zcode")
        result = zusage.usage_v1_query(
            ctx, {"since_ms": _NOW - 15_000, "until_ms": _NOW})
        self.assertEqual({r["id"] for r in result["rows"]}, {"req-2"},
                         "半开 [since, until)：边界行按 completed_at 落窗")
        empty = zusage.usage_v1_query(
            ctx, {"since_ms": _NOW + 1_000_000, "until_ms": _NOW + 2_000_000})
        self.assertEqual(empty["rows"], [])
        self.assertTrue(empty["coverage"]["complete"], "真实空与截断可区分")

    def test_query_validation_fail_closed(self):
        ctx = zusage.default_context("zcode")
        with self.assertRaises(ValueError):
            zusage.usage_v1_query(ctx, {"limit": 0})
        with self.assertRaises(ValueError):
            zusage.usage_v1_query(ctx, {"limit": 1001})
        with self.assertRaises(ValueError):
            zusage.usage_v1_query(ctx, {"since_ms": 100, "until_ms": 100})
        with self.assertRaises(ValueError):
            zusage.usage_v1_query(ctx, {"limit": True})
        # SQLite INTEGER 上限：越界必须 ValueError（不得 OverflowError 裸穿）
        with self.assertRaises(ValueError):
            zusage.usage_v1_query(ctx, {"until_ms": 1 << 63})
        with self.assertRaises(ValueError):
            zusage.usage_v1_query(ctx, {"since_ms": -5})
        closed = zusage.open_context(ctx)
        closed.close()
        with self.assertRaises(ValueError):
            closed.get_usage()

    def test_strict_factory_pragma_direct(self):
        # strict 工厂自身的 query_only 契约直断言（不依赖 ReadSession 二次钳制兜底）
        con = zusage._zcode_reader_strict()
        self.addCleanup(con.close)
        self.assertEqual(con.execute("PRAGMA query_only").fetchone()[0], 1)

    def test_capability_gate_refuses_unknown(self):
        zusage.registry_register(fake_reader_mod.FAKE_HOST_ID,
                                 fake_reader_mod.FakeContractReader())
        self.addCleanup(zusage._ADAPTERS.pop, "fake-contract", None)
        ctx = zusage.default_context("fake-contract")
        result = zusage.usage_v1_query(ctx, {"limit": 5})
        self.assertTrue(result["ok"], "注册过的 fake 走 supported 同一 gate")
        zusage._ADAPTERS["fake-contract"]["reader"] = fake_reader_mod.FakeContractReader()
        # 摘 gate 变异：把能力派生换成 unknown → open_context/usage_v1 必须拒绝
        patch = mock.patch.object(
            zusage, "adapter_capabilities",
            side_effect=lambda hid: {"host_id": hid, "data_read": "unknown",
                                     "reason": "mutation: gate removed",
                                     "observed_at_ms": 0, "health": "unknown",
                                     "permission": "unknown"})
        patch.start()
        self.addCleanup(patch.stop)
        with self.assertRaises(ValueError):
            zusage.open_context(ctx)
        with self.assertRaises(ValueError):
            zusage.usage_v1_query(ctx)


class CapabilitiesTests(HostContextBase):
    """C04：五态派生与 host_caps 同因。"""

    def test_zcode_supported(self):
        caps = zusage.adapter_capabilities("zcode")
        self.assertEqual(caps["data_read"], "supported")
        self.assertEqual(caps["health"], "ok")
        self.assertEqual(caps["permission"], "granted")

    def test_unknown_state(self):
        caps = zusage.adapter_capabilities("no-such-host")
        self.assertEqual(caps["data_read"], "unknown")
        self.assertEqual(caps["health"], "unknown")
        self.assertEqual(caps["permission"], "unknown")

    def test_wb_partial_same_reason_as_host_caps(self):
        patch = mock.patch.object(zusage, "_wb_usage", None)
        patch.start()
        self.addCleanup(patch.stop)
        caps = zusage.adapter_capabilities("workbuddy")
        self.assertEqual(caps["data_read"], "partial")
        self.assertIn("wb_usage", caps["reason"])
        legacy = zusage.host_caps("workbuddy")
        self.assertFalse(legacy["tokens"], "partial 派生与 host_caps 运行时降级同因")
        patch2 = mock.patch.object(zusage, "_wb_usage",
                                   mock.MagicMock(_pricing=None))
        patch2.start()
        self.addCleanup(patch2.stop)
        caps2 = zusage.adapter_capabilities("workbuddy")
        self.assertEqual(caps2["data_read"], "partial")
        self.assertIn("pricing", caps2["reason"])

    def test_capabilities_pure_no_fs(self):
        before = sorted(os.listdir(self.tmp.name))
        zusage.adapter_capabilities("zcode")
        zusage.adapter_capabilities("bogus")
        self.assertEqual(sorted(os.listdir(self.tmp.name)), before)


class IsolationLifecycleTests(HostContextBase):
    """C03/C05：双实例并发无串、close 幂等 100 次；S04 增补 WB 分支/partial 腿。"""

    def test_wb_get_usage_branch(self):
        # S04 补盲区：WB 分支 SQL（session_usage 投影、updated_at 半开窗）
        wb_db = Path(self.tmp.name) / "wb.db"
        con = sqlite3.connect(str(wb_db))
        con.executescript(
            "create table sessions (id text primary key, cwd text, user_id text,"
            " title text, custom_title text, status text, created_at integer,"
            " updated_at integer, last_activity_at integer, deleted_at integer,"
            " is_playground integer default 0, is_background_automation integer,"
            " model text, context_window integer);"
            "create table session_usage (session_id text primary key, used integer"
            " not null, size integer not null, updated_at integer not null,"
            " credit_json text);")
        con.execute("insert into sessions (id, cwd, user_id, title, custom_title,"
                    " status, created_at, updated_at, last_activity_at, deleted_at,"
                    " is_playground, is_background_automation, model, context_window)"
                    " values ('wb-1', 'D:/w', 'u', 't', NULL, 'working', 1, 1, 1,"
                    " NULL, 0, NULL, 'm', 100000)")
        con.executemany(
            "insert into session_usage (session_id, used, size, updated_at,"
            " credit_json) values (?,?,?,?,?)",
            [("wb-2", 100, 1000, _NOW - 5_000, None),
             ("wb-1", 100, 1000, _NOW - 15_000, None)])
        con.commit()
        con.close()
        patch = mock.patch.object(zusage, "workbuddy_db_path",
                                  side_effect=lambda cfg=None: wb_db)
        patch.start()
        self.addCleanup(patch.stop)
        session = zusage.open_context(zusage.default_context("workbuddy"))
        try:
            page = session.get_usage({"since_ms": _NOW - 10_000, "until_ms": _NOW})
            self.assertEqual(len(page["rows"]), 1, "updated_at 半开窗")
            self.assertEqual(page["rows"][0]["session_id"], "wb-2")
        finally:
            session.close()
        rec = zusage.usage_record_v1(
            {"session_id": "wb-1", "updated_at": _NOW, "used": 100, "size": 1000},
            "workbuddy", 1)
        self.assertIsNone(rec["metrics"]["output_total"]["value"],
                          "wb 会话行分项 unavailable，不冒充请求分项")

    def test_partial_capability_gate_passes(self):
        # S04 补盲区：partial 放行腿（WB _wb_usage 缺席 → partial → 可开）
        patch = mock.patch.object(zusage, "_wb_usage", None)
        patch.start()
        self.addCleanup(patch.stop)
        self.assertEqual(zusage.adapter_capabilities("workbuddy")["data_read"],
                         "partial")
        wb_db = Path(self.tmp.name) / "wb-partial.db"
        con = sqlite3.connect(str(wb_db))
        con.executescript(
            "create table sessions (id text primary key);"
            "create table session_usage (session_id text primary key);")
        con.commit()
        con.close()
        patch2 = mock.patch.object(zusage, "workbuddy_db_path",
                                   side_effect=lambda cfg=None: wb_db)
        patch2.start()
        self.addCleanup(patch2.stop)
        session = zusage.open_context(zusage.default_context("workbuddy"))
        session.close()

    def test_open_context_rejects_non_hostcontext(self):
        with self.assertRaises(ValueError):
            zusage.open_context("zcode")

    def test_openable_states_derived_from_constant(self):
        self.assertEqual(zusage._OPENABLE_CAPABILITY_STATES,
                         frozenset(("supported", "partial", "experimental")))
        self.assertNotIn("unsupported", zusage._OPENABLE_CAPABILITY_STATES)
        self.assertNotIn("unknown", zusage._OPENABLE_CAPABILITY_STATES)

    def test_dual_instances_interleave_no_bleed(self):
        s1 = zusage.open_context(
            zusage.HostContext(data_host_id="zcode", profile_id="prof-a"))
        s2 = zusage.open_context(
            zusage.HostContext(data_host_id="zcode", profile_id="prof-b"))
        try:
            self.assertIsNot(s1._con, s2._con, "连接按 context 各自打开")
            r1 = s1.get_usage({"limit": 1})
            r2 = s2.get_usage()
            self.assertEqual(len(r1["rows"]), 1)
            self.assertEqual(len(r2["rows"]), 2)
            self.assertNotEqual(s1.context.host_instance_id,
                                s2.context.host_instance_id)
        finally:
            s1.close()
            s2.close()

    def test_close_idempotent_100x(self):
        session = zusage.open_context(zusage.default_context("zcode"))
        session.get_usage()
        for _ in range(100):
            session.close()
        self.assertTrue(session._closed)
        with self.assertRaises(ValueError):
            session.get_usage()

    def test_cross_host_same_id_not_confused(self):
        zusage.registry_register(
            fake_reader_mod.FAKE_HOST_ID,
            fake_reader_mod.FakeContractReader(
                rows=[fake_reader_mod.fake_row(rid="req-fake",
                                               started_at=_NOW - 30_000,
                                               first_token_at=_NOW - 29_000,
                                               completed_at=_NOW - 20_000)]))
        self.addCleanup(zusage._ADAPTERS.pop, "fake-contract", None)
        s_zcode = zusage.open_context(zusage.default_context("zcode"))
        s_fake = zusage.open_context(zusage.default_context("fake-contract"))
        try:
            rz = s_zcode.get_usage()
            rf = s_fake.get_usage()
            self.assertEqual({r["id"] for r in rz["rows"]}, {"req-1", "req-2"})
            self.assertEqual({r["id"] for r in rf["rows"]}, {"req-fake"},
                             "跨 host 同 window 各读各源，不互认不串")
        finally:
            s_zcode.close()
            s_fake.close()


class UsageV1CliTests(HostContextBase):
    """C01：真实 CLI 子命令链 + 失败映射。"""

    def _run_cli(self, argv):
        out = io.StringIO()
        with redirect_stdout(out):
            code = zusage.main(["usage-v1"] + argv)
        return code, out.getvalue()

    def test_cli_ok_json(self):
        code, text = self._run_cli(["--host", "zcode", "--limit", "1"])
        self.assertEqual(code, 0)
        import json
        payload = json.loads(text)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["host"], "zcode")
        self.assertEqual(len(payload["rows"]), 1)

    def test_cli_unknown_host_exit_2(self):
        code, text = self._run_cli(["--host", "bogus"])
        self.assertEqual(code, 2)
        import json
        payload = json.loads(text)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "UNSUPPORTED_HOST")

    def test_cli_bad_args_exit_2(self):
        code, text = self._run_cli(["--limit", "not-an-int"])
        self.assertEqual(code, 2)
        import json
        self.assertEqual(json.loads(text)["error"]["code"], "INVALID_REQUEST")
        code2, text2 = self._run_cli(["--wat"])
        self.assertEqual(code2, 2)

    def test_cli_missing_db_not_installed(self):
        missing = Path(self.tmp.name) / "missing.db"
        patch = mock.patch.object(zusage, "zcode_db_path",
                                  side_effect=lambda cfg=None: missing)
        patch.start()
        self.addCleanup(patch.stop)
        code, text = self._run_cli([])
        self.assertEqual(code, 2)
        import json
        self.assertEqual(json.loads(text)["error"]["code"], "NOT_INSTALLED")

    def test_cli_does_not_write_host_override(self):
        code, _ = self._run_cli(["--host", "zcode"])
        self.assertEqual(code, 0)
        self.assertIsNone(zusage._HOST_OVERRIDE,
                          "usage-v1 的 --host 走 context，不写进程覆盖")

    def test_legacy_chain_unaffected(self):
        # C06 冒烟：usage-v1 落地后 legacy 报表链照常（同一临时库；两行合计 output 300）
        out = io.StringIO()
        with redirect_stdout(out):
            zusage.main(["now"])
        self.assertIn("output 300", out.getvalue())

    def test_cli_window_filter_really_applies(self):
        # R1 BLOCKER 回归锁：CLI 连字符 flag 必须真的落进 SQL 窗口（键名错位时
        # 这里会拿到全量行且回显 null）
        import json
        code, text = self._run_cli(
            ["--since-ms", str(_NOW - 15_000), "--until-ms", str(_NOW)])
        self.assertEqual(code, 0)
        payload = json.loads(text)
        self.assertEqual({r["id"] for r in payload["rows"]}, {"req-2"})
        self.assertEqual(payload["query"]["since_ms"], _NOW - 15_000)
        self.assertEqual(payload["query"]["until_ms"], _NOW)
        # 零行窗口：空窗与错误必须可区分（此前键名错位时此探针返回全量行 exit 0）
        code2, text2 = self._run_cli(["--since-ms", "0", "--until-ms", "1"])
        self.assertEqual(code2, 0)
        self.assertEqual(json.loads(text2)["rows"], [])

    def test_cli_overflow_and_negative_exit_2(self):
        import json
        code, text = self._run_cli(["--until-ms", str(1 << 63)])
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(text)["error"]["code"], "INVALID_REQUEST")
        code2, text2 = self._run_cli(["--since-ms", "-5"])
        self.assertEqual(code2, 2)
        self.assertEqual(json.loads(text2)["error"]["code"], "INVALID_REQUEST")

    def test_cli_capability_gate_refusal(self):
        # CLI 级 gate 拒绝：已注册宿主 + unknown 能力 → exit 2 JSON（非 HostContext
        # 构造错误的 UNSUPPORTED_HOST 路径）
        import json
        patch = mock.patch.object(
            zusage, "adapter_capabilities",
            side_effect=lambda hid: {"host_id": hid, "data_read": "unknown",
                                     "reason": "mutation: gate removed",
                                     "observed_at_ms": 0, "health": "unknown",
                                     "permission": "unknown"})
        patch.start()
        self.addCleanup(patch.stop)
        code, text = self._run_cli(["--host", "zcode"])
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(text)["error"]["code"], "INVALID_REQUEST")


if __name__ == "__main__":
    unittest.main()
