# -*- coding: utf-8 -*-
"""Usage Inspector 3.0 A3 数据面指标扩展。

覆盖四项交付的隔离回归（合成内存库，绝不读真实用量库）：
- A：overview 扩展键（cacheHit/reasoningShare/avgTokens·Input·OutputPerRequest/
  costPerRequest/costPerMillion）——只在有效分母/约束成立时给键，缺失绝不伪造 0；
- B：chart frame 每字段独立已知标志（inputKnown/cacheReadKnown/cacheWriteKnown/
  reasoningKnown，组内缺失计数=0 才 known，不被跨组 SUM 抹平）；
- C：请求行 agent 键（条件探测列，列缺失/NULL/空串省键）；
- D：chart 行 sourceKey（NULL → "unknown"，原值保留，NULL 绝不归并 main_turn）
  与 requests 的 source 精确筛选（unknown 只命中 NULL；指纹随筛选变化）。

运行：python3 -B -m unittest tests/test_inspector_metrics.py
"""
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock
from unittest.mock import patch

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers.py_test_support import load_module  # noqa: E402
from tests.test_usage_detail import (  # noqa: E402  共享合成库夹具（包导入，非裸同级）
    _SCHEMA, CountingCon, fresh_con, add_session, add_row, NOW)

ZUSAGE = load_module("zusage_inspector_metrics", REPO / "zusage.py")


def run_query(con, body):
    """走本文件独立加载的 zusage 实例查询面（跳过宿主门/开库门）。"""
    return ZUSAGE._ud_query(con, body)


def chart_row(**overrides):
    """_ud_chart_aggregate 直测用最小行（与 stat-chart 既有夹具同构）。"""
    row = {"model_id": "model-a", "provider_id": "vendor", "agent": "agent-a",
           "query_source": "main_turn", "started_at": NOW - 13000,
           "first_token_at": NOW - 12000, "completed_at": NOW - 10000,
           "time_to_first_token_ms": 1000, "input_tokens": 100,
           "output_tokens": 50, "reasoning_tokens": 0,
           "cache_read_input_tokens": 40, "cache_creation_input_tokens": 0,
           "computed_total_tokens": 150}
    row.update(overrides)
    return row


class UsageDetailBase(unittest.TestCase):
    def setUp(self):
        ZUSAGE._COVERS_CACHE.update(ts=0.0, set=frozenset())

    def tearDown(self):
        ZUSAGE._COVERS_CACHE.update(ts=0.0, set=frozenset())


class OverviewMetricTests(UsageDetailBase):
    """A：overview 扩展键的门控与取值（缺失显 —，不伪造 0）。"""

    def overview(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        return con, run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})

    def test_cache_hit_same_set_ratio_and_zero_denominator_omits_key(self):
        con, env = self.overview()
        add_row(con, "r1", "s1", completed=NOW - 1000)   # inp=1000 cr=600 → 0.6
        env = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        item = env["items"][0]
        self.assertEqual(item["cacheHit"], 0.6)
        self.assertEqual(item["cacheRead"], 600)
        con2 = fresh_con()
        self.addCleanup(con2.close)
        add_session(con2, "s2")
        add_row(con2, "z1", "s2", completed=NOW - 1000, inp=0, out=5, cr=0, cw=0, total=5)
        item2 = run_query(con2, {"view": "overview", "scope": {"kind": "all_projects"}})["items"][0]
        self.assertNotIn("cacheHit", item2)   # 分母 0：省键，不显 0
        self.assertNotIn("cacheRead", item2)

    def test_reasoning_share_gated_by_positive_and_upper_bound(self):
        con, env = self.overview()
        add_row(con, "r1", "s1", completed=NOW - 1000)   # reas=50 / out=200 → 0.25
        env = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["items"][0]["reasoningShare"], 0.25)
        con1 = fresh_con()
        self.addCleanup(con1.close)
        add_session(con1, "s1")
        add_row(con1, "r2", "s1", completed=NOW - 900, reas=200, out=200)
        env = run_query(con1, {"view": "overview", "scope": {"kind": "all_projects"}})
        self.assertEqual(env["items"][0]["reasoningShare"], 1.0)   # reasoning<=output 边界仍有效
        con2 = fresh_con()
        self.addCleanup(con2.close)
        add_session(con2, "s2")
        add_row(con2, "x1", "s2", completed=NOW - 1000, out=10, reas=50)
        item = run_query(con2, {"view": "overview", "scope": {"kind": "all_projects"}})["items"][0]
        self.assertNotIn("reasoningShare", item)   # reasoning>output：反例省键
        self.assertEqual(item["reasoning"], 50)

    def test_avg_per_request_keys_are_valid_values(self):
        con, env = self.overview()
        add_row(con, "r1", "s1", completed=NOW - 1000)               # total=1200
        add_row(con, "r2", "s1", completed=NOW - 900, inp=11, out=4,
                reas=0, cw=0, cr=0, total=15)
        env = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        item = env["items"][0]
        self.assertEqual(item["requests"], 2)
        self.assertEqual(item["avgTokensPerRequest"], int(round((1200 + 15) / 2)))
        self.assertEqual(item["avgInputPerRequest"], int(round((1000 + 11) / 2)))
        self.assertEqual(item["avgOutputPerRequest"], int(round((200 + 4) / 2)))

    def test_cost_per_request_and_million_follow_cost_gate(self):
        if ZUSAGE._pricing is None:
            self.skipTest("价表模块缺失")
        con, env = self.overview()
        add_row(con, "r1", "s1", completed=NOW - 1000)   # glm-5.3/zhipu：inp=1000 out=200 cr=600 cw=100
        env = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        item = env["items"][0]
        expected = ZUSAGE._pricing.compute_group_cost("glm-5.3", "zhipu", 1000, 200, 600, 100)
        self.assertEqual(item["costEstUsd"], expected)
        self.assertEqual(item["costPerRequest"], round(item["costEstUsd"] / 1, 8))
        _rates, _key, tier = ZUSAGE._pricing.lookup_full("glm-5.3", "zhipu")
        if tier == "default":
            self.assertNotIn("costPerMillion", item)   # 全兜底档：无可靠计价分母省键
        else:
            self.assertEqual(item["costPerMillion"],
                             round(item["costEstUsd"] / 1200 * 1e6, 4))
        # 费用关（价表缺失 = state.cost 关的 Python 侧等价门控）：整组键缺席
        with patch.object(ZUSAGE, "_pricing", None):
            env2 = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        item2 = env2["items"][0]
        for key in ("costEstUsd", "costPerRequest", "costPerMillion"):
            self.assertNotIn(key, item2)

    def test_cost_per_million_omitted_when_no_priced_denominator(self):
        if ZUSAGE._pricing is None:
            self.skipTest("价表模块缺失")
        con, env = self.overview()
        add_row(con, "r1", "s1", model="zz-unknown-model-xyz", provider="ghost",
                completed=NOW - 1000, inp=0, out=0, reas=0, cw=0, cr=0, total=0)
        env = run_query(con, {"view": "overview", "scope": {"kind": "all_projects"}})
        item = env["items"][0]
        self.assertEqual(item["costEstUsd"], 0.0)   # 0 是有效值（兜底档由 tier 承载）
        self.assertEqual(item["costPerRequest"], 0.0)
        self.assertNotIn("costPerMillion", item)   # 计价覆盖分母（exact+fuzzy）为 0：省键


class ChartKnownFlagTests(UsageDetailBase):
    """B：chart frame 每字段独立已知标志。"""

    def aggregate(self, rows, **kwargs):
        return ZUSAGE._ud_chart_aggregate(rows, frozenset(), "day", **kwargs)

    def test_per_field_known_flags_track_own_missing_counts(self):
        item = self.aggregate([chart_row(input_tokens=None)])[0]
        self.assertFalse(item["inputKnown"])
        self.assertTrue(item["cacheReadKnown"])
        self.assertTrue(item["cacheWriteKnown"])
        self.assertTrue(item["reasoningKnown"])   # reasoning=0 是已知（IS NOT NULL）
        item = self.aggregate([chart_row(reasoning_tokens=None)])[0]
        self.assertFalse(item["reasoningKnown"])
        item = self.aggregate([chart_row(cache_read_input_tokens=None,
                                         cache_creation_input_tokens=None)])[0]
        self.assertFalse(item["cacheReadKnown"])
        self.assertFalse(item["cacheWriteKnown"])
        self.assertTrue(item["inputKnown"])   # 本组 input 齐全，只按本组缺失计数

    def test_known_flags_are_not_flattened_across_groups(self):
        # 同批行里 A 组 input 缺失、B 组齐全：B 的 known 不得被整体 SUM 抹平。
        items = self.aggregate([chart_row(input_tokens=None),
                                chart_row(model_id="model-b")])
        flags = {x["modelKey"]: x["inputKnown"] for x in items}
        self.assertEqual(flags, {"model-a": False, "model-b": True})

    def test_old_known_keys_keep_semantics_and_internal_counts_not_emitted(self):
        item = self.aggregate([chart_row(computed_total_tokens=None,
                                         input_tokens=None)])[0]
        self.assertFalse(item["tokensKnown"])
        self.assertFalse(item["cacheKnown"])   # input 缺失 → cacheKnown False（原语义）
        self.assertFalse(item["costKnown"])
        self.assertNotIn("costEstUsd", item)
        for counter in ("inputMissing", "cacheReadMissing", "cacheWriteMissing",
                        "reasoningMissing"):
            self.assertNotIn(counter, item)   # 内部计数键不随 frame 外发


class RequestAgentTests(UsageDetailBase):
    """C：请求行 agent 键（条件探测列）。"""

    def test_agent_key_absent_when_column_missing(self):
        con = fresh_con()   # 基线 schema 无 agent 列
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "r1", "s1", completed=NOW - 1000)
        env = run_query(con, {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertEqual(env["status"], "ready")
        self.assertEqual(len(env["items"]), 1)
        self.assertNotIn("agent", env["items"][0])

    def test_agent_key_present_only_for_non_empty_values(self):
        con = fresh_con()
        self.addCleanup(con.close)
        con.execute("ALTER TABLE model_usage ADD COLUMN agent TEXT")
        add_session(con, "s1")
        for rid in ("a", "b", "c"):
            add_row(con, rid, "s1", completed=NOW - 1000)
        con.execute("UPDATE model_usage SET agent='worker' WHERE id='a'")
        con.execute("UPDATE model_usage SET agent='' WHERE id='b'")   # 空串省键
        # id='c' 保持 NULL → 省键
        env = run_query(con, {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"}})
        agents = {it["id"]: it.get("agent") for it in env["items"]}
        self.assertEqual(agents, {"a": "worker", "b": None, "c": None})
        by_id = {it["id"]: it for it in env["items"]}
        self.assertEqual(by_id["a"]["agent"], "worker")
        self.assertNotIn("agent", by_id["c"])


class SourceFilterTests(UsageDetailBase):
    """D：requests 的 source 精确筛选（unknown 只命中 NULL，绝不归并 main_turn）。"""

    def fixture(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "r_null", "s1", source=None, completed=NOW - 3000)
        add_row(con, "r_null2", "s1", source=None, completed=NOW - 2500)
        add_row(con, "r_sub", "s1", source="subagent", completed=NOW - 2000)
        add_row(con, "r_main", "s1", source="main_turn", completed=NOW - 1000)
        return con

    def ids(self, con, filters):
        env = run_query(con, {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
                              "filters": filters})
        self.assertIn(env["status"], ("ready", "empty"), env)
        return sorted(it["id"] for it in env["items"])

    def test_unknown_matches_only_null_rows(self):
        con = self.fixture()
        self.assertEqual(self.ids(con, {"source": "unknown"}), ["r_null", "r_null2"])
        self.assertEqual(self.ids(con, {"source": "main_turn"}), ["r_main"])
        self.assertEqual(self.ids(con, {"source": "subagent"}), ["r_sub"])
        self.assertEqual(self.ids(con, {}), ["r_main", "r_null", "r_null2", "r_sub"])   # 无筛选语义不变
        env = run_query(con, {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
                              "filters": {"source": "compact"}})
        self.assertEqual((env["status"], env["items"]), ("empty", []))

    def test_source_filter_combines_and_respects_whitelist(self):
        con = self.fixture()
        self.assertEqual(self.ids(con, {"source": "subagent", "model": "glm-5.3"}), ["r_sub"])
        self.assertEqual(self.ids(con, {"source": "subagent", "model": "other"}), [])
        scope = {"kind": "session", "sessionId": "s1"}
        for view in ("overview", "chart", "models", "cost"):
            env = run_query(con, {"view": view, "scope": scope, "filters": {"source": "unknown"}})
            self.assertEqual(env["reason"], "bad_request", view)   # 精确筛选仅 requests 视图
        env = run_query(con, {"view": "requests", "scope": scope, "filters": {"bogus": "x"}})
        self.assertEqual(env["reason"], "bad_request")   # 白名单外筛选键仍拒绝
        env = run_query(con, {"view": "requests", "scope": scope, "filters": {"source": "x" * 121}})
        self.assertEqual(env["reason"], "bad_request")   # 超长与 provider/agent 同款

    def test_cursor_fingerprint_includes_source(self):
        con = fresh_con()
        add_session(con, "s1")
        for i in range(21):   # >limit(20) 制造翻页
            add_row(con, "n%02d" % i, "s1", source=None, completed=NOW - 5000 + i)
        add_row(con, "r_sub", "s1", source="subagent", completed=NOW - 1000)
        req = {"view": "requests", "scope": {"kind": "session", "sessionId": "s1"},
               "filters": {"source": "unknown"}, "limit": 20}
        first = run_query(con, req)
        self.assertEqual(first["status"], "ready")
        self.assertIsNotNone(first.get("nextCursor"))
        self.assertEqual(first["totalCount"], 21)
        # 跨筛选游标必须失效（指纹含 source，与 provider/agent 同款）
        stale = run_query(con, dict(req, filters={"source": "subagent"},
                                    cursor=first["nextCursor"]))
        self.assertEqual(stale["reason"], "cursor_stale")
        ok = run_query(con, dict(req, cursor=first["nextCursor"]))
        self.assertEqual(ok["status"], "ready")
        ids = [it["id"] for it in ok["items"]]
        self.assertEqual(len(ids), 1)
        self.assertNotIn(ids[0], {it["id"] for it in first["items"]})


class ChartSourceSplitTests(UsageDetailBase):
    """D：chart 行 sourceKey（原值保留；NULL → "unknown" 未知桶）。"""

    def test_source_key_preserved_and_null_is_not_merged_into_main_turn(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "r_null", "s1", source=None, completed=NOW - 3000)
        add_row(con, "r_main", "s1", source="main_turn", completed=NOW - 2000)
        add_row(con, "r_sub", "s1", source="subagent", completed=NOW - 1000)
        with patch.object(ZUSAGE, "_pricing", None):
            env = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertEqual(env["status"], "ready")
        by_source = {it["sourceKey"]: it for it in env["items"]}
        self.assertEqual(set(by_source), {"unknown", "main_turn", "subagent"})
        self.assertEqual(by_source["unknown"]["requests"], 1)   # NULL 原生未知桶，不并入 main_turn
        self.assertEqual(by_source["main_turn"]["requests"], 1)
        self.assertEqual(by_source["subagent"]["requests"], 1)
        self.assertEqual(by_source["subagent"]["sourceKey"], "subagent")   # 原值保留

    def test_aggregate_splits_same_identity_by_source(self):
        rows = [chart_row(input_tokens=10),
                chart_row(query_source=None, input_tokens=20),
                chart_row(query_source="compact", input_tokens=30)]
        items = ZUSAGE._ud_chart_aggregate(rows, frozenset(), "day")
        self.assertEqual(len(items), 3)
        sums = {it["sourceKey"]: it["input"] for it in items}
        self.assertEqual(sums, {"main_turn": 10, "unknown": 20, "compact": 30})


# ==================== A05（usage-inspector 3.1）：范围级供应商统计 ====================

_SNAP_EXTRA_SCHEMA = """
create table tool_usage (session_id text, tool_name text, status text, duration_ms integer);
create table part (id text primary key, session_id text, data text,
                   time_created integer, time_updated integer);
alter table turn_usage add column cache_creation_input_tokens integer;
alter table turn_usage add column computed_total_tokens integer;
alter table turn_usage add column time_to_first_token_ms integer;
alter table model_usage add column agent text;
alter table model_usage add column context_exceeded integer;
"""

_SNAP_CFG = {"context_window": 200000}


class ScopeProviderStatsTests(UsageDetailBase):
    """范围级供应商统计：provider_count=本范围去重非空 provider_id 数
    （绝不 Σ 每模型 providers，绝不把空串/NULL 计入），provider_unknown 仅在存在
    空/NULL provider 分组时下发 True（全部有值省键）。5 条范围链全部从既有
    (model, provider) 分组行/分组键派生，零新增 SQL；_session_models_cost /
    _scope_models_cost / _models_cost_from_rows 返回保持二元组，统计经可选
    prov_out dict 旁路传递，旧解包方兼容。"""

    def setUp(self):
        super().setUp()
        for name in ("_AGG_CACHE", "_PROJ_CACHE"):
            getattr(ZUSAGE, name).clear()
        ZUSAGE._INCR_STATES.clear()

    def tearDown(self):
        super().tearDown()
        for name in ("_AGG_CACHE", "_PROJ_CACHE"):
            getattr(ZUSAGE, name).clear()
        ZUSAGE._INCR_STATES.clear()

    def snap_con(self):
        con = fresh_con()
        self.addCleanup(con.close)
        con.executescript(_SNAP_EXTRA_SCHEMA)   # _session_snapshot 另需 tool_usage/part
        con.row_factory = sqlite3.Row
        return con

    def file_con(self, tmp):
        con = sqlite3.connect(os.path.join(tmp.name, "usage.sqlite"))
        self.addCleanup(con.close)
        con.executescript(_SCHEMA)
        con.row_factory = sqlite3.Row
        return con

    def frame(self, con, force_sid):
        """驱动真实 snapshot() 帧组装（connect/scan/remote 打桩，all_projects 帧测试同款）。"""
        proxy = mock.Mock(wraps=con)
        proxy.close = mock.Mock()
        with mock.patch.object(ZUSAGE, "connect", return_value=proxy), \
                mock.patch.object(ZUSAGE, "load_config", return_value=dict(_SNAP_CFG)), \
                mock.patch.object(ZUSAGE, "_AGG_CACHE", {}), \
                mock.patch.object(ZUSAGE, "_scan_session_ids", return_value=[(force_sid, NOW)]), \
                mock.patch.object(ZUSAGE, "_remote_setup", return_value=None):
            return ZUSAGE.snapshot(force_sid=force_sid)

    # ---- 纯辅助：去重 / strip / 空值语义 ----

    def test_scope_stats_dedup_strip_and_unknown(self):
        f = ZUSAGE._scope_provider_stats
        # 多模型共用同一供应商 → 1（绝不是模型数 2）
        self.assertEqual(f([("m1", "provA"), ("m2", "provA")]), (1, False))
        # 同模型跨多供应商 + 多模型跨供应商 → 全范围去重供应商数
        self.assertEqual(f([("m1", "provA"), ("m1", "provB"), ("m2", "provC")]), (3, False))
        # 空串/NULL 只进 unknown 不进 count；全空 → (0, True)
        self.assertEqual(f([("m1", ""), ("m2", None)]), (0, True))
        self.assertEqual(f([("m1", "provA"), ("m2", "")]), (1, True))
        # 空白归一：同一供应商不同包裹空白视为同一家
        self.assertEqual(f([("m1", " provA "), ("m2", "provA")]), (1, False))
        # 空范围 → (0, False)
        self.assertEqual(f([]), (0, False))

    # ---- session / turn（_session_snapshot）----

    def test_session_count_is_distinct_providers_not_models_or_sum(self):
        if ZUSAGE._pricing is None:
            self.skipTest("价表模块缺失")
        con = self.snap_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 3000)
        add_row(con, "r2", "s1", turn="t1", model="glm-5.3", provider="provB", completed=NOW - 2000)
        add_row(con, "r3", "s1", turn="t1", model="glm-flash", provider="provC", completed=NOW - 1000)
        snap = ZUSAGE._session_snapshot(con, "s1", dict(_SNAP_CFG))
        self.assertEqual(snap["provider_count"], 3)      # 2 模型 3 供应商：≠模型数 2
        self.assertNotIn("provider_unknown", snap)       # 全部有值省键
        by = {m["model"]: m for m in snap["models"]}
        self.assertEqual(by["glm-5.3"]["providers"], 2)  # 每模型 providers 与范围口径并存不混淆
        self.assertNotIn("providers", by["glm-flash"])

    def test_session_shared_provider_not_summed(self):
        con = self.snap_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 2000)
        add_row(con, "r2", "s1", turn="t2", model="glm-flash", provider="provA", completed=NOW - 1000)
        snap = ZUSAGE._session_snapshot(con, "s1", dict(_SNAP_CFG))
        self.assertEqual(snap["provider_count"], 1)      # 2 模型共用 provA：绝不是 2
        self.assertNotIn("provider_unknown", snap)
        self.assertTrue(all("providers" not in m for m in snap["models"]))
        lt = snap["last_turn"]                           # 末轮 t2：单模型单供应商
        self.assertEqual(lt["provider_count"], 1)
        self.assertNotIn("provider_unknown", lt)

    def test_session_unknown_and_all_empty_providers(self):
        con = self.snap_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 2000)
        add_row(con, "r2", "s1", turn="t1", model="glm-flash", provider="", completed=NOW - 1000)
        snap = ZUSAGE._session_snapshot(con, "s1", dict(_SNAP_CFG))
        self.assertEqual(snap["provider_count"], 1)      # 空串不算有效供应商
        self.assertIs(snap["provider_unknown"], True)
        con2 = self.snap_con()
        add_session(con2, "s2")
        add_row(con2, "r1", "s2", turn="t1", model="glm-5.3", provider="", completed=NOW - 1000)
        snap2 = ZUSAGE._session_snapshot(con2, "s2", dict(_SNAP_CFG))
        self.assertEqual(snap2["provider_count"], 0)     # 全空：真实 0，不省键
        self.assertIs(snap2["provider_unknown"], True)

    def test_turn_unknown_provider_and_pricing_none_degrades(self):
        if ZUSAGE._pricing is None:
            self.skipTest("价表模块缺失")
        con = self.snap_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 2000)
        add_row(con, "r2", "s1", turn="t1", model="glm-flash", provider="", completed=NOW - 1000)
        lt = ZUSAGE._session_snapshot(con, "s1", dict(_SNAP_CFG))["last_turn"]
        self.assertEqual(lt["provider_count"], 1)        # 空串分组只进 unknown
        self.assertIs(lt["provider_unknown"], True)
        with patch.object(ZUSAGE, "_pricing", None):
            lt2 = ZUSAGE._session_snapshot(con, "s1", dict(_SNAP_CFG))["last_turn"]
            self.assertNotIn("provider_count", lt2)      # 价表缺失：分组查询不执行，省键同旧行为
            self.assertNotIn("provider_unknown", lt2)

    def test_session_provider_count_survives_pricing_missing(self):
        con = self.snap_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 2000)
        add_row(con, "r2", "s1", turn="t1", model="glm-flash", provider="provA", completed=NOW - 1000)
        with patch.object(ZUSAGE, "_pricing", None):
            snap = ZUSAGE._session_snapshot(con, "s1", dict(_SNAP_CFG))
            self.assertEqual(snap["provider_count"], 1)   # raw_groups 恒在：价表缺失也下发
            self.assertNotIn("cost_usd", snap)
            self.assertNotIn("provider_unknown", snap)

    def _file_con(self):
        """文件库夹具：_db_cache_key 非 None → _incr_get 可建态 → 走增量 fast-path（生产常态）。"""
        import os as _os
        import sqlite3 as _sq
        import tempfile as _tf
        from tests.test_usage_detail import _SCHEMA
        self._file_tmp = _tf.mkdtemp(prefix="prov_file_")
        self.addCleanup(self._cleanup_file_con)
        con = _sq.connect(_os.path.join(self._file_tmp, "usage.sqlite"))
        con.executescript(_SCHEMA)
        try:
            con.executescript("""
                create table tool_usage (session_id text, tool_name text, status text, duration_ms integer);
                create table part (id text primary key, session_id text, data text,
                                   time_created integer, time_updated integer);
                alter table turn_usage add column cache_creation_input_tokens integer;
                alter table turn_usage add column computed_total_tokens integer;
                alter table turn_usage add column time_to_first_token_ms integer;
                alter table model_usage add column agent text;
                alter table model_usage add column context_exceeded integer;
            """)
        except Exception:
            pass
        con.row_factory = _sq.Row
        self.addCleanup(con.close)
        return con

    def _cleanup_file_con(self):
        import shutil as _sh
        _sh.rmtree(self._file_tmp, ignore_errors=True)

    def test_project_incremental_fastpath_emits_provider_keys(self):
        """文件库（增量就绪=生产常态）：project 增量 fast-path 与 SQL fallback 同口径下发 provider 键。"""
        from tests.test_usage_detail import add_row, add_session
        con = self._file_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 2000)
        add_row(con, "r2", "s1", turn="t1", model="glm-flash", provider="provA", completed=NOW - 1000)
        con.commit()
        st = ZUSAGE._incr_get(con)
        self.assertIsNotNone(st, "文件库应能建增量态")
        snap = ZUSAGE._project_usage(con, "s1")
        self.assertEqual(snap["provider_count"], 1)        # 两个模型共用 provA：去重=1，绝不 Σ
        self.assertNotIn("provider_unknown", snap)

    def test_session_fastpath_emits_provider_keys_without_pricing(self):
        """文件库 + 价表缺失 + 增量就绪：session fast-path 与慢路径同口径写 prov_out。"""
        from tests.test_usage_detail import add_row, add_session
        con = self._file_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 2000)
        add_row(con, "r2", "s1", turn="t1", model="glm-flash", provider="", completed=NOW - 1000)
        con.commit()
        st = ZUSAGE._incr_get(con)
        self.assertIsNotNone(st)
        st._ensure_all_projects(con)   # R5：建全量就绪态，逼 _session_models_cost 走 fast-path（否则落慢路径测不到目标）
        with patch.object(ZUSAGE, "_pricing", None):
            snap = ZUSAGE._session_snapshot(con, "s1", dict(_SNAP_CFG))
            self.assertEqual(snap["provider_count"], 1)    # 空串分组只进 unknown
            self.assertIs(snap["provider_unknown"], True)

    # ---- 零新增 SQL + 二元组兼容钉子 ----

    def test_prov_out_channel_adds_zero_sql_and_keeps_tuple(self):
        con = self.snap_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 2000)
        add_row(con, "r2", "s1", turn="t1", model="glm-5.3", provider="provB", completed=NOW - 1000)
        base, opt = CountingCon(con), CountingCon(con)
        out = {}
        self.assertEqual(len(ZUSAGE._session_models_cost(base, "s1")), 2)      # 旧契约：二元组
        self.assertEqual(len(ZUSAGE._session_models_cost(opt, "s1", prov_out=out)), 2)
        self.assertEqual(len(base.sqls), len(opt.sqls))                        # 旁路零新增 SQL
        self.assertEqual(out.get("count"), 2)                                  # provA/provB 去重
        self.assertIsNot(out.get("unknown"), True)
        b2, o2 = CountingCon(con), CountingCon(con)
        s_out = {}
        ZUSAGE._scope_models_cost(b2, "session_id=?", ("s1",))
        ZUSAGE._scope_models_cost(o2, "session_id=?", ("s1",), prov_out=s_out)
        self.assertEqual(len(b2.sqls), len(o2.sqls))
        rows = [("glm-5.3", "provA", 1, 100, 60, 0, 0, 100),
                ("glm-flash", "", 1, 50, 30, 0, 0, 50)]
        m_out = {}
        self.assertEqual(len(ZUSAGE._models_cost_from_rows(rows, prov_out=m_out)), 2)
        if ZUSAGE._pricing is not None:
            self.assertEqual(s_out["count"], 2)                                # 库行 provA/provB
            self.assertIsNot(s_out["unknown"], True)
            self.assertEqual((m_out["count"], m_out["unknown"]), (1, True))    # 合成行 provA + 空串
        else:
            self.assertEqual(s_out, {})                                        # 价表缺失早退不写
            self.assertEqual(m_out, {})

    # ---- today（snapshot 帧透传 + 增量孪生）----

    def test_today_frame_provider_stats_and_pricing_none_degrades(self):
        if ZUSAGE._pricing is None:
            self.skipTest("价表模块缺失")
        con = self.snap_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", model="glm-5.3", provider="provA", completed=NOW - 4000)
        add_row(con, "r2", "s1", model="glm-flash", provider="provA", completed=NOW - 3000)
        add_row(con, "r3", "s1", model="glm-5.3", provider="provB", completed=NOW - 2000)
        add_row(con, "r4", "s1", model="glm-flash", provider="", completed=NOW - 1000)
        today = self.frame(con, "s1")["today"]
        self.assertEqual(today["requests"], 4)
        self.assertEqual(today["provider_count"], 2)     # provA/provB 去重；空串不计
        self.assertIs(today["provider_unknown"], True)
        self.assertTrue(today["models"])                 # 既有明细块不受影响
        with patch.object(ZUSAGE, "_pricing", None):
            today2 = self.frame(con, "s1")["today"]
            self.assertNotIn("provider_count", today2)   # 明细早退省键，不伪造 0
            self.assertNotIn("provider_unknown", today2)

    def test_today_incremental_detail_provider_stats(self):
        if ZUSAGE._pricing is None:
            self.skipTest("价表模块缺失")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        con = self.file_con(tmp)
        add_session(con, "s1")
        add_row(con, "r1", "s1", model="glm-5.3", provider="provA", completed=NOW - 3000)
        add_row(con, "r2", "s1", model="glm-flash", provider="provA", completed=NOW - 2000)
        st = ZUSAGE._incr_get(con)
        self.assertIsNotNone(st, "文件库应建增量状态")
        d1 = st.get_today_detail(con)
        self.assertEqual(d1["provider_count"], 1)        # 全量建态即带供应商统计
        self.assertNotIn("provider_unknown", d1)
        add_row(con, "r3", "s1", model="glm-5.3", provider="provB", completed=NOW - 1000)
        add_row(con, "r4", "s1", model="glm-flash", provider="", completed=NOW - 500)
        self.assertTrue(st.sync(con))
        d2 = st.get_today_detail(con)                    # 增量孪生：delta 累加后同款键
        self.assertEqual(d2["provider_count"], 2)
        self.assertIs(d2["provider_unknown"], True)

    # ---- project（全量 + 轻量行）----

    def test_project_scope_provider_stats_and_light_row(self):
        con = self.snap_con()
        add_session(con, "s1")
        add_row(con, "r1", "s1", turn="t1", model="glm-5.3", provider="provA", completed=NOW - 3000)
        add_row(con, "r2", "s1", turn="t1", model="glm-flash", provider="provA", completed=NOW - 2000)
        add_row(con, "r3", "s1", turn="t2", model="glm-5.3", provider="provB", completed=NOW - 1000)
        proj = ZUSAGE._project_usage(con, "s1")
        self.assertEqual(proj["provider_count"], 2)      # 去重 provA/provB；≠Σ每模型(1+2=3)
        self.assertNotIn("provider_unknown", proj)
        light = ZUSAGE._project_usage(con, "s1", with_models=False)
        self.assertEqual(light["provider_count"], 2)     # 轻量行浅拷贝自动保留
        self.assertEqual(light["models"], [])
        con2 = self.snap_con()
        add_session(con2, "s1")
        add_row(con2, "r1", "s1", turn="t1", model="glm-5.3", provider="", completed=NOW - 1000)
        proj2 = ZUSAGE._project_usage(con2, "s1")
        self.assertEqual(proj2["provider_count"], 0)     # 全空：真实 0 + unknown
        self.assertIs(proj2["provider_unknown"], True)

    # ---- all_projects（全量 + 增量孪生）----

    def test_all_projects_full_and_incremental_twin(self):
        con = self.snap_con()   # 内存库 → _incr_get None → 全量路径
        add_session(con, "s1")
        add_row(con, "r1", "s1", model="glm-5.3", provider="provA", completed=NOW - 3000)
        add_row(con, "r2", "s1", model="glm-flash", provider="provA", completed=NOW - 2000)
        add_row(con, "r3", "s1", model="glm-5.3", provider="provB", completed=NOW - 1000)
        ap = ZUSAGE._all_projects_usage(con)
        self.assertEqual(ap["provider_count"], 2)
        self.assertNotIn("provider_unknown", ap)
        tmp = tempfile.TemporaryDirectory()   # 文件库 → _IncrState.get_all_projects 增量孪生
        self.addCleanup(tmp.cleanup)
        con2 = self.file_con(tmp)
        add_session(con2, "s1")
        add_row(con2, "r1", "s1", model="glm-5.3", provider="provA", completed=NOW - 3000)
        add_row(con2, "r2", "s1", model="glm-flash", provider="provA", completed=NOW - 2000)
        ap1 = ZUSAGE._all_projects_usage(con2)
        self.assertEqual(ap1["provider_count"], 1)       # 2 模型共用 provA：绝不是 2
        self.assertNotIn("provider_unknown", ap1)
        add_row(con2, "r3", "s1", model="glm-5.3", provider="provB", completed=NOW - 1000)
        add_row(con2, "r4", "s1", model="glm-flash", provider="", completed=NOW - 500)
        # _cached_project 的 2s TTL 内无条件续用旧值（沿 test_all_projects_usage 成法拨表过期）
        full = (ZUSAGE._db_cache_key(con2), ZUSAGE._ALLPROJ_CACHE_KEY)
        ts, val = ZUSAGE._PROJ_CACHE[full]
        ZUSAGE._PROJ_CACHE[full] = (ts - ZUSAGE._AGG_TTL_MS - 1, val)
        ap2 = ZUSAGE._all_projects_usage(con2)           # 水位变化重算 → delta 同步后累加器重聚合
        self.assertEqual(ap2["provider_count"], 2)
        self.assertIs(ap2["provider_unknown"], True)


if __name__ == "__main__":
    unittest.main()
