# -*- coding: utf-8 -*-
"""桌面 JSON 快照附加元数据（Issue #574 P2，specs/stat-kpi-differentiation.md §6）：
模型行 rates.tier（exact/fuzzy/default）、模型行 providers（同名多 provider 数，
>1 才有键）、last_turn.tools_source（turn_usage 轮表行 / fallback 现场聚合）。

只加键不改既有键：断言新输出键集合 ⊇ 旧键集合，既有字段值写成不依赖新键的静态
期望（不与「改前输出」做运行时对照）。三个模型名分别命中内置价表三层，前提条件
在用例内先自证；合成内存库 / 临时文件库隔离，不触真库与真实 pricing-cache.json。

运行：python3 -B -m unittest tests/test_snapshot_additive_meta.py
"""
import contextlib
import importlib.util
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("snapshot_meta_zusage", REPO / "zusage.py")

# 三个分层前提：exact=内置裸名；fuzzy=裸名加后缀（exact 不中、最长子串候选≥5 字符）；
# default=价表完全未知名。用例开头用 lookup_full 自证，价表漂移时先在这里响。
EXACT_M = "GLM-5.3"
FUZZY_M = "GLM-5.3-Pro-Max"
DEFAULT_M = "qq-unmatched-unknown-zz"

SCHEMA = """
create table session (id text primary key, title text, parent_id text, project_id text,
  directory text, time_created integer, summary_additions integer, summary_deletions integer,
  summary_files integer);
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
create table part (id text primary key, session_id text, data text, time_created integer, time_updated integer);
"""

START = 1_000_000
CFG = {"context_window": 200000}
EMPTY_TURN_KEYS = set(zusage._EMPTY_TURN)
RATES_KEYS = {"input", "output", "cache_read", "cache_write", "key"}


class MetaBase(unittest.TestCase):
    def setUp(self):
        zusage._AGG_CACHE.clear()
        zusage._PROJ_CACHE.clear()
        zusage._PROJ_WM.clear()
        zusage._INCR_STATES.clear()
        # covers 60s TTL 会跨测试串库，逐用例重置（同 test_statusbar_rate 纪律）
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        tiers = {m: zusage._pricing.lookup_full(m, "account:bigmodel-x")[2]
                 for m in (EXACT_M, FUZZY_M, DEFAULT_M)}
        self.assertEqual(tiers, {EXACT_M: "exact", FUZZY_M: "fuzzy", DEFAULT_M: "default"},
                         "内置价表漂移：三个分层模型名前提失效，请换名而非改断言")

    tearDown = setUp   # 同一批全局缓存，跑完即清

    def fixture(self):
        con = sqlite3.connect(":memory:")
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title, project_id, directory, time_created)"
                    " values ('s', 't', 'proj_repo', '/repo', 100)")
        return con

    def ins(self, con, rid, sid="s", model=EXACT_M, provider="account:bigmodel-x",
            inp=1_000_000, out=0, turn="t1", completed=START + 1000, tools=1):
        con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, sid, turn, "main_turn", "", provider, model, "completed",
             START, START, completed, 1000, 10, inp, out, 0, 0, 0,
             max(0, inp + out), tools, 0, 0))

    def turn_row(self, con, sid="s", turn="t1", requests=2, retries=1, tools=3, errors=0):
        con.execute(
            "insert into turn_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (sid, turn, "completed", requests, retries, tools, errors,
             2_000_000, 500, 0, 0, 0, 2_000_500, 9000, 12345))

    def seed_tiers(self, con):
        """三条链共用的三层模型行（同轮 t1，GLM-5.3 双 provider）。"""
        self.ins(con, "r1", model=EXACT_M, provider="account:bigmodel-x")
        self.ins(con, "r2", model=EXACT_M, provider="account:zai-x")
        self.ins(con, "r3", model=FUZZY_M)
        self.ins(con, "r4", model=DEFAULT_M, provider="account:x")

    def assert_tiers(self, models):
        by = {m["model"]: m for m in models}
        self.assertEqual(by[EXACT_M]["rates"]["tier"], "exact")
        self.assertEqual(by[FUZZY_M]["rates"]["tier"], "fuzzy")
        self.assertEqual(by[DEFAULT_M]["rates"]["tier"], "default")
        # 命中键与四价不变（exact/fuzzy 同键同价、default 走兜底均价）
        self.assertEqual(by[EXACT_M]["rates"]["key"], "glm-5.3")
        self.assertEqual(by[FUZZY_M]["rates"]["key"], "glm-5.3")
        self.assertEqual(by[DEFAULT_M]["rates"]["key"], "")
        self.assertAlmostEqual(by[EXACT_M]["rates"]["input"], 1.19516)
        self.assertAlmostEqual(by[DEFAULT_M]["rates"]["input"], 1.0)
        # providers：GLM-5.3 双 provider 带数量；单 provider 模型不加键
        self.assertEqual(by[EXACT_M]["providers"], 2)
        self.assertNotIn("providers", by[FUZZY_M])
        self.assertNotIn("providers", by[DEFAULT_M])
        return by


class TierAllChainsTests(MetaBase):
    def test_session_chain(self):
        con = self.fixture()
        self.seed_tiers(con)
        models, total = zusage._session_models_cost(con, "s")
        self.assert_tiers(models)
        self.assertAlmostEqual(total, 1.19516 + 1.4 + 1.19516 + 1.0)

    def test_turn_chain(self):
        con = self.fixture()
        self.seed_tiers(con)
        self.turn_row(con)
        lt = zusage._session_snapshot(con, "s", CFG)["last_turn"]
        self.assertEqual(lt["tools_source"], "turn_usage")
        self.assert_tiers(lt["models"])

    def test_project_chain(self):
        con = self.fixture()
        self.seed_tiers(con)
        pj = zusage._project_usage(con, "s", with_models=True)
        self.assert_tiers(pj["models"])

    def test_today_chain(self):
        """今日明细主路径（增量状态 get_today_detail，须文件库让 _incr_get 生效）。"""
        t0 = zusage._epoch_ms(zusage._day_start()) + 3_600_000   # 今天本地 01:01，恒在今日窗口内
        # 连接随 with 块关闭：Windows 上临时目录清理时库文件还开着会 WinError 32（addCleanup 晚于目录清理）
        with tempfile.TemporaryDirectory() as td, \
                contextlib.closing(sqlite3.connect(str(Path(td) / "db.sqlite"))) as con:
            con.row_factory = sqlite3.Row
            con.executescript(SCHEMA)
            con.execute("insert into session (id, title, project_id, directory, time_created)"
                        " values ('s', 't', 'proj_repo', '/repo', 100)")
            for rid, model, prov in (("r1", EXACT_M, "account:bigmodel-x"),
                                     ("r2", EXACT_M, "account:zai-x"),
                                     ("r3", FUZZY_M, "account:bigmodel-x"),
                                     ("r4", DEFAULT_M, "account:x")):
                con.execute(
                    "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (rid, "s", "t1", "main_turn", "", prov, model, "completed",
                     t0, t0, t0 + 1000, 1000, 10, 1_000_000, 0, 0, 0, 0,
                     1_000_000, 0, 0, 0))
            st = zusage._incr_get(con)
            self.assertIsNotNone(st, "临时文件库未建起增量状态，今日主路径无法驱动")
            self.assert_tiers(st.get_today_detail(con)["models"])

    def test_all_projects_chain(self):
        con = self.fixture()
        con.execute("insert into session (id, title, project_id, directory, time_created)"
                    " values ('s2', 't', 'proj_repo', '/repo', 101)")
        self.seed_tiers(con)
        self.ins(con, "r5", sid="s2", model=EXACT_M, provider="account:bigmodel-x")
        ap = zusage._all_projects_usage(con)
        self.assert_tiers(ap["models"])

    def test_incr_all_projects_chain(self):
        """增量态全部项目链（文件库 _incr_get + get_all_projects）同样挂 providers/tier。

        钉住增量链第六处挂载点（_IncrState.get_all_projects 内）：删挂载即红，
        与 test_all_projects_chain（非增量 _all_projects_usage）互不替代。"""
        with tempfile.TemporaryDirectory() as td, \
                contextlib.closing(sqlite3.connect(str(Path(td) / "db.sqlite"))) as con:
            con.row_factory = sqlite3.Row
            con.executescript(SCHEMA)
            con.execute("insert into session (id, title, project_id, directory, time_created)"
                        " values ('s', 't', 'proj_repo', '/repo', 100)")
            self.seed_tiers(con)
            st = zusage._incr_get(con)
            self.assertIsNotNone(st, "临时文件库未建起增量状态，增量全项目链无法驱动")
            self.assert_tiers(st.get_all_projects(con)["models"])


class ToolsSourceTests(MetaBase):
    def test_turn_usage_row_source(self):
        con = self.fixture()
        self.ins(con, "r1")
        self.ins(con, "r2", completed=START + 2000)
        self.turn_row(con)   # requests=2 retries=1 tools=3
        lt = zusage._session_snapshot(con, "s", CFG)["last_turn"]
        self.assertEqual(lt["tools_source"], "turn_usage")
        # 既有键值来自轮表列（宿主聚合），不因新键改变
        self.assertEqual(lt["requests"], 2)
        self.assertEqual(lt["retries"], 1)
        self.assertEqual(lt["tool_calls"], 3)
        self.assertEqual(lt["duration_ms"], 9000)
        self.assertEqual(lt["ttft_ms"], 12345)

    def test_fallback_source_without_turn_row(self):
        con = self.fixture()
        # model_usage 行各带 1 次工具调用，但轮表无 completed 行（轮进行中）：
        # 回退路径 retries/tool_calls/tool_errors/ttft_ms 恒 0，tools_source 标 fallback
        self.ins(con, "r1")
        self.ins(con, "r2", completed=START + 2000)
        lt = zusage._session_snapshot(con, "s", CFG)["last_turn"]
        self.assertEqual(lt["tools_source"], "fallback")
        self.assertEqual(lt["requests"], 2)
        self.assertEqual(lt["tool_calls"], 0)
        self.assertEqual(lt["retries"], 0)

    def test_empty_turn_shell_has_no_tools_source(self):
        """无任何完成行：last_turn 是空壳，tools_source 缺失=未知（消费端降级）。"""
        con = self.fixture()
        lt = zusage._session_snapshot(con, "s", CFG)["last_turn"]
        self.assertNotIn("tools_source", lt)


class ExistingKeysUnchangedTests(MetaBase):
    def test_last_turn_keys_superset_and_static_values(self):
        con = self.fixture()
        self.ins(con, "r1")
        self.turn_row(con)
        snap = zusage._session_snapshot(con, "s", CFG)
        lt = snap["last_turn"]
        self.assertTrue(EMPTY_TURN_KEYS.issubset(set(lt)), "既有 last_turn 键缺失")
        self.assertIn("tools_source", lt)
        self.assertAlmostEqual(lt["input"], 2_000_000)   # 轮表列（turn_row 的 2 请求合计）
        self.assertAlmostEqual(lt["total"], 2_000_500)
        self.assertAlmostEqual(lt["cost_usd"], 1.19516)
        # last.rates 也经 _model_rates 透传 tier（附加键）
        self.assertEqual(snap["last"]["rates"]["tier"], "exact")
        self.assertEqual(snap["last"]["rates"]["key"], "glm-5.3")

    def test_model_row_keys_superset_and_static_values(self):
        con = self.fixture()
        self.ins(con, "r1")
        models, _ = zusage._session_models_cost(con, "s")
        row = models[0]
        self.assertEqual(row["model"], "GLM-5.3")
        self.assertEqual(row["requests"], 1)
        self.assertEqual(row["total"], 1_000_000)
        self.assertAlmostEqual(row["cost_usd"], 1.19516)
        self.assertTrue({"model", "requests", "total", "cost_usd", "rates"}.issubset(set(row)))
        self.assertTrue(RATES_KEYS.issubset(set(row["rates"])), "既有 rates 四价+键缺失")
        self.assertEqual(row["rates"]["tier"], "exact")

    def test_null_and_empty_provider_counts_as_one(self):
        """NULL 与 '' provider 归并为同一（未知）供应商：不虚增 providers 数。

        六条链路已在行构造/摄取处做 prov 归并（如 zusage.py 3069/1024 行 r[5] or ""），
        _provider_counts 内的 g[1] or "" 是第二道防御：本用例在链级钉住「空/NULL
        provider 不虚增 providers」（'' 与 NULL 各一行 → 仍单供应商、无键），并在助手级
        直接钉住归并契约（防御被删即红）。"""
        con = self.fixture()
        self.ins(con, "r1", model=EXACT_M, provider="")
        self.ins(con, "r2", model=EXACT_M, provider=None)
        models, _ = zusage._session_models_cost(con, "s")
        by = {m["model"]: m for m in models}
        self.assertNotIn("providers", by[EXACT_M])
        self.assertEqual(zusage._provider_counts([("m", None), ("m", "")]), {"m": 1})

    def test_pricing_missing_keeps_old_shape(self):
        """价表模块缺失（旧运行目录）：models 退回 v163 结构，无 rates/tier/providers。"""
        con = self.fixture()
        self.ins(con, "r1")
        self.ins(con, "r2", model=EXACT_M, provider="account:zai-x")
        with mock.patch.object(zusage, "_pricing", None):
            models, total = zusage._session_models_cost(con, "s")
            self.assertIsNone(total)
            for m in models:
                for key in ("rates", "tier", "providers", "cost_usd"):
                    self.assertNotIn(key, m)
            snap = zusage._session_snapshot(con, "s", CFG)
            self.assertNotIn("cost_usd", snap["last_turn"])
            self.assertNotIn("models", snap["last_turn"])

    def test_project_light_row_models_unchanged(self):
        con = self.fixture()
        self.ins(con, "r1")
        pj = zusage._project_usage(con, "s", with_models=False)
        self.assertEqual(pj["models"], [])


if __name__ == "__main__":
    unittest.main()
