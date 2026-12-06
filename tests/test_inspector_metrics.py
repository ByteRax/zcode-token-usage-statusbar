# -*- coding: utf-8 -*-
"""Usage Inspector 3.0 A3 数据面指标扩展（specs/stat-inspector-3.md §6）。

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
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers.py_test_support import load_module  # noqa: E402
from tests.test_usage_detail import (  # noqa: E402  共享合成库夹具（包导入，非裸同级）
    _SCHEMA, fresh_con, add_session, add_row, NOW)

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


if __name__ == "__main__":
    unittest.main()
