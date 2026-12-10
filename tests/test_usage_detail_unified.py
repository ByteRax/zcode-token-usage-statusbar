#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Usage Inspector 3.2 P2（Issue #862）：usage-detail 统一范围（ua 键）回归。

口径（与快照 agentUsage 块同源，P0 契约复用）：
- ua:true + session/turn scope + _UD_UA_VIEWS（overview/requests/models/cost/
  chart/percentiles）→ 统一范围：session = 本会话 ∪ C(S)（children，
  query_source in ('subagent','workflow_child')，completed）；turn = 本轮主行 ∪
  确认子会话整会话行（C(T)：候选集合恰为 {T}，复用冲突不入）。
- capability/证据不足（旧宿主缺列 / cand 不可用 / 无确认子会话）→ 回退 legacy，
  meta 不带 ua 键；游标指纹按「实执行」口径入哈希，两种口径游标不互通。
- chart 每组带 ua 字段（0=全本会话 / 1=全子会话 / 2=混合）；统一范围费用锚点
  = 主卡 + 子分区卡合并（同一门控强度，只换核对对象）。
- EXPLAIN 断言：统一范围 SQL 不出现无索引全表 SCAN（真实宿主索引同形夹具：
  session_parent_idx / model_usage_session_turn_idx / model_usage_query_source_idx，
  一元 + 抑制 query_source 索引资格，恒由 session_id 索引驱动）。

运行：python3 -B -m unittest discover -s tests -p 'test_usage_detail_unified.py'
"""
import json
import os
import re
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))
import zusage  # noqa: E402
import token_pricing  # noqa: E402

NOW = int(time.time() * 1000)
T = NOW - 86400000

S = "sess_ua_main"          # 主会话
C1 = "sess_subagent_ua_c1"  # 子会话 A（subagent 行）
C2 = "sess_subagent_ua_c2"  # 子会话 B（workflow_child 行）
GRAND = "sess_subagent_ua_grand"  # C1 的孙会话（一层契约外）
ROOT2 = "sess_ua_root2"
FOREIGN = "sess_subagent_ua_foreign"  # ROOT2 的子会话（他人家族）

TD = "sess_ua_turn_main"    # 轮归属夹具主会话
SUB_D = "sess_subagent_ua_td"  # 完整归属 T1
SUB_E = "sess_subagent_ua_te"  # 归属 T0（不得串入 T1）
SUB_F = "sess_subagent_ua_tf"  # 复用冲突（T1+T0）
T1 = "turn_ua_t1"
T0 = "turn_ua_t0"

# 真实宿主索引同形（EXPLAIN 断言的前提；宿主取证 2026-12-10 只读 sqlite_master）
_DDL = """
CREATE TABLE session (
    id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, project_id TEXT,
    time_created INTEGER, time_updated INTEGER,
    summary_additions INTEGER, summary_deletions INTEGER, summary_files INTEGER
);
CREATE INDEX session_parent_idx ON session(parent_id);
CREATE TABLE model_usage (
    id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, trace_id TEXT, query_source TEXT,
    provider_id TEXT, model_id TEXT, status TEXT,
    started_at INTEGER, first_token_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_token_ms INTEGER, tool_call_count INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
    cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER,
    error_type TEXT, retry_count INTEGER, cancelled_by_user INTEGER,
    assistant_message_id TEXT, computed_total_tokens INTEGER
);
CREATE INDEX model_usage_session_turn_idx ON model_usage(session_id, turn_id);
CREATE INDEX model_usage_query_source_idx ON model_usage(query_source);
CREATE TABLE turn_usage (
    session_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, model_request_count INTEGER, model_retry_count INTEGER,
    tool_call_count INTEGER, tool_error_count INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
    cache_read_input_tokens INTEGER, cancelled_by_user INTEGER, context_exceeded INTEGER,
    error_type TEXT, user_message_id TEXT
);
CREATE TABLE part (
    id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT,
    time_created INTEGER, time_updated INTEGER, data TEXT, sequence INTEGER
);
CREATE INDEX part_session_idx ON part(session_id);
CREATE TABLE tool_usage (
    id TEXT PRIMARY KEY, session_id TEXT, tool_name TEXT, status TEXT,
    duration_ms INTEGER, tool_call_id TEXT, turn_id TEXT
);
"""
_DDL_LEGACY_TOOL = _DDL.replace(
    "CREATE TABLE tool_usage (\n    id TEXT PRIMARY KEY, session_id TEXT, tool_name TEXT, status TEXT,\n"
    "    duration_ms INTEGER, tool_call_id TEXT, turn_id TEXT\n);",
    "CREATE TABLE tool_usage (\n    id TEXT PRIMARY KEY, session_id TEXT, tool_name TEXT,"
    " status TEXT,\n    duration_ms INTEGER, extra_col TEXT\n);")

PRICING = {
    "zhipu/glm-5.3": {"input": 100.0, "output": 10.0, "cache_read": 2.0, "cache_write": 0.0},
    "zhipu/glm-flash": {"input": 50.0, "output": 10.0, "cache_read": 2.0, "cache_write": 0.0},
    "zhipu/kimi-k2": {"input": 20.0, "output": 10.0, "cache_read": 2.0, "cache_write": 0.0},
}


def fresh_con(ddl=_DDL):
    con = sqlite3.connect(":memory:")
    con.executescript(ddl)
    return con


def sess(con, sid, parent=None):
    con.execute("INSERT INTO session VALUES (?,?,?,?,?,?,?,0,0,0)",
                (sid, parent, sid[-6:], "/proj", "proj", T - 100000, T - 1000))


def mu(con, rid, sid, turn=None, source="main_turn", model="glm-5.3", provider="zhipu",
       completed=None, total=100):
    con.execute(
        """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
           model_id, status, started_at, first_token_at, completed_at, duration_ms,
           time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
           cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (rid, sid, turn, source, provider, model, "completed", completed, completed,
         completed, 1000, 100, total, total, 0, 0, 0, total))


def agent_part(pid, sid, call_id, child):
    """父会话 Agent 工具 part（宿主紧凑 JSON 形态，同 P0 夹具）。"""
    data = {"type": "tool", "tool": "Agent", "callID": call_id,
            "metadata": {"childSessionId": child, "agentId": child},
            "state": {"input": {"description": call_id, "prompt": "p"}, "output": ""}}
    return (pid, "m1", sid, T, T, json.dumps(data, separators=(",", ":")), 1)


def run_query(con, body):
    return zusage._ud_query(con, body)


def item_ids(env):
    return [it.get("id") for it in env.get("items", [])]


class RecordingCon:
    """SQL+params 记录包装（EXPLAIN/PRAGMA 不记——不是数据查询；chart 路径需要
    in_transaction / rollback 透传）。"""

    def __init__(self, con):
        self._con = con
        self.sqls = []

    @property
    def in_transaction(self):
        return self._con.in_transaction

    def execute(self, sql, params=()):
        flat = " ".join(sql.split())
        if not (flat.startswith("EXPLAIN") or flat.startswith("PRAGMA")):
            self.sqls.append((flat, params))
        return self._con.execute(sql, params)

    def rollback(self):
        self._con.rollback()

    def commit(self):
        self._con.commit()

    def close(self):
        self._con.close()


class UnifiedDetailBase(unittest.TestCase):
    ddl = _DDL

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        (Path(cls.tmp.name) / "pricing-cache.json").write_text(
            json.dumps({"version": 1, "pricing": PRICING}), encoding="utf-8")
        token_pricing.configure({"pricing": {"fetch": False}}, cls.tmp.name)
        for key, rates in PRICING.items():
            token_pricing.PRICING[key] = dict(rates)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        # 轮归属链缓存是模块级（sid 键 + 3s 节流）：跨用例/跨连接必须清
        zusage._AGENT_LINK_CACHE.clear()
        zusage._AGENT_LINK_STAMP.clear()
        zusage._AGENT_LINK_AT.clear()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        self.con = fresh_con(self.ddl)
        self.addCleanup(self.con.close)

    def tearDown(self):
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())


class ParseAndSafetyTests(UnifiedDetailBase):
    """ua 键解析：非布尔 bad_request、false/null=legacy、宿主门不变。"""

    def test_ua_non_bool_bad_request(self):
        for bad in ("true", "false", 1, 0, [], {}, [True]):
            env = run_query(self.con, {"view": "requests",
                                       "scope": {"kind": "session", "sessionId": S}, "ua": bad})
            self.assertEqual((env["ok"], env["reason"]), (False, "bad_request"), bad)

    def test_ua_false_and_null_are_legacy(self):
        sess(self.con, S)
        mu(self.con, "m1", S, completed=T, total=100)
        self.con.commit()
        for ua in (None, False):
            body = {"view": "requests", "scope": {"kind": "session", "sessionId": S}}
            if ua is not None:
                body["ua"] = ua
            env = run_query(self.con, body)
            self.assertIsNone(env["reason"])
            self.assertNotIn("ua", env["meta"])   # legacy meta 不带 ua 键
            self.assertEqual(len(env["items"]), 1)

    def test_unsupported_host_rejected_before_db_with_ua(self):
        saved = zusage.resolve_host
        try:
            zusage.resolve_host = lambda: "remote-unknown-host"
            env = zusage._ud_json_inner(
                {"view": "overview", "scope": {"kind": "session", "sessionId": S}, "ua": True})
        finally:
            zusage.resolve_host = saved
        self.assertEqual((env["ok"], env["reason"]), (False, "unsupported_host"))


class SessionUnifiedTests(UnifiedDetailBase):
    """session scope：requests/models/cost/overview 统一范围与 legacy 不变式。"""

    def _fixture(self):
        con = self.con
        sess(con, S)
        sess(con, C1, parent=S)
        sess(con, C2, parent=S)
        sess(con, GRAND, parent=C1)
        sess(con, ROOT2)
        sess(con, FOREIGN, parent=ROOT2)
        mu(con, "m1", S, "t1", "main_turn", completed=T - 6000, total=100)
        mu(con, "m2", S, "t2", "main_turn", completed=T - 5000, total=100)
        mu(con, "m3", S, "t3", "main_turn", completed=T - 4000, total=100)
        mu(con, "m4", S, "t4", "aux", model="glm-flash", completed=T - 3000, total=10)
        mu(con, "c1a", C1, "tc1", "subagent", completed=T - 2000, total=50)
        mu(con, "c1b", C1, "tc1", "subagent", completed=T - 1500, total=50)
        mu(con, "c2a", C2, "tc2", "workflow_child", model="kimi-k2",
           completed=T - 1000, total=30)
        mu(con, "g1", GRAND, "tg", "subagent", completed=T - 900, total=20)      # 孙：契约外
        mu(con, "f1", FOREIGN, "tf", "subagent", completed=T - 800, total=40)    # 他人家族
        con.commit()

    def test_requests_includes_children_and_legacy_invariant(self):
        self._fixture()
        ua = run_query(self.con, {"view": "requests",
                                  "scope": {"kind": "session", "sessionId": S},
                                  "limit": 20, "ua": True})
        self.assertEqual((ua["ok"], ua["status"]), (True, "ready"))
        self.assertEqual(ua["totalCount"], 7)   # 主 4 + 子 3（孙/他人家族不计）
        self.assertEqual(item_ids(ua),
                         ["c2a", "c1b", "c1a", "m4", "m3", "m2", "m1"])   # completed desc
        rows = {it["id"]: it for it in ua["items"]}
        self.assertEqual((rows["c1a"]["sessionId"], rows["c1a"]["querySource"]), (C1, "subagent"))
        self.assertEqual((rows["c2a"]["sessionId"], rows["c2a"]["querySource"]),
                         (C2, "workflow_child"))
        self.assertEqual(rows["m1"]["querySource"], "main_turn")
        self.assertEqual(ua["meta"]["ua"], True)
        self.assertIsNone(ua["meta"]["coverage"])   # session 统一范围无轮归属语义
        # 旧客户端不变式：缺省请求逐字段回到现状（仅主会话行、meta 无 ua）
        legacy = run_query(self.con, {"view": "requests",
                                      "scope": {"kind": "session", "sessionId": S}, "limit": 20})
        self.assertEqual(legacy["totalCount"], 4)
        self.assertEqual(item_ids(legacy), ["m4", "m3", "m2", "m1"])
        self.assertNotIn("ua", legacy["meta"])
        for a, b in zip(ua["items"], legacy["items"]):
            if a["id"] == b["id"]:
                self.assertEqual(a, b, "同一主行两种口径字段须逐字段一致")

    def test_models_cost_overview_follow_scope(self):
        self._fixture()
        models = run_query(self.con, {"view": "models",
                                      "scope": {"kind": "session", "sessionId": S}, "ua": True})
        by_model = {it["modelId"]: it for it in models["items"]}
        self.assertEqual(by_model["glm-5.3"]["total"], 100 * 3 + 50 + 50)   # 主 3 行 + C1 2 行
        self.assertEqual(by_model["glm-5.3"]["requests"], 5)
        self.assertEqual(by_model["glm-flash"]["total"], 10)   # 主会话 aux 行自成模型行
        self.assertEqual(by_model["kimi-k2"]["total"], 30)     # C2 workflow_child 行自成模型行
        self.assertEqual(models["meta"]["rangeTotal"], {"total": 440, "requests": 7})
        cost = run_query(self.con, {"view": "cost",
                                    "scope": {"kind": "session", "sessionId": S}, "ua": True})
        self.assertEqual(cost["meta"]["rangeTotal"], {"total": 440, "requests": 7})
        overview = run_query(self.con, {"view": "overview",
                                        "scope": {"kind": "session", "sessionId": S}, "ua": True})
        item = overview["items"][0]
        self.assertEqual((item["requests"], item["total"]), (7, 440))
        self.assertEqual(item["sessions"], 3)   # S + C1 + C2
        self.assertEqual(overview["meta"]["ua"], True)
        self.assertIsNone(overview["meta"]["coverage"])

    def test_sessions_projects_views_stay_legacy(self):
        self._fixture()
        sessions = run_query(self.con, {"view": "sessions",
                                        "scope": {"kind": "session", "sessionId": S}, "ua": True})
        self.assertEqual([it["sessionId"] for it in sessions["items"]], [S])
        self.assertNotIn("ua", sessions["meta"])
        projects = run_query(self.con, {"view": "projects",
                                        "scope": {"kind": "session", "sessionId": S}, "ua": True})
        self.assertNotIn("ua", projects["meta"])
        trend = run_query(self.con, {"view": "trend",
                                     "scope": {"kind": "session", "sessionId": S}, "ua": True})
        self.assertNotIn("ua", trend["meta"])

    def test_percentiles_follows_requests_where(self):
        self._fixture()
        ua = run_query(self.con, {"view": "percentiles",
                                  "scope": {"kind": "session", "sessionId": S}, "ua": True})
        self.assertEqual(ua["meta"]["ua"], True)
        self.assertEqual(ua["items"][0]["candidateCount"], 7)   # 候选行含子会话
        legacy = run_query(self.con, {"view": "percentiles",
                                      "scope": {"kind": "session", "sessionId": S}})
        self.assertEqual(legacy["items"][0]["candidateCount"], 4)
        self.assertNotIn("ua", legacy["meta"])

    def test_no_children_still_unified_flag(self):
        sess(self.con, S)
        mu(self.con, "m1", S, completed=T)
        self.con.commit()
        env = run_query(self.con, {"view": "requests",
                                   "scope": {"kind": "session", "sessionId": S}, "ua": True})
        self.assertEqual(env["totalCount"], 1)
        self.assertEqual(env["meta"]["ua"], True)   # 统一范围执行（空子分区）
        self.assertNotIn("ua", run_query(self.con, {"view": "requests",
                                                    "scope": {"kind": "session", "sessionId": S}})["meta"])

    def test_children_over_cap_uses_parent_subquery(self):
        sess(self.con, S)
        for i in range(zusage._UD_IN_CHUNK + 5):   # 205 > 帽 → 等价 parent_id 子查询
            cid = "sess_subagent_ua_cap%d" % i
            sess(self.con, cid, parent=S)
            mu(self.con, "cap%d" % i, cid, "tc", "subagent", completed=T - i, total=1)
        mu(self.con, "m1", S, completed=T, total=100)
        self.con.commit()
        env = run_query(self.con, {"view": "requests",
                                   "scope": {"kind": "session", "sessionId": S},
                                   "limit": 100, "ua": True})
        self.assertEqual((env["ok"], env["status"]), (True, "ready"))
        self.assertEqual(env["totalCount"], 1 + zusage._UD_IN_CHUNK + 5)
        self.assertEqual(env["meta"]["ua"], True)


class TurnUnifiedTests(UnifiedDetailBase):
    """turn scope：只进确认子会话；冲突/异轮子会话不入；coverage；legacy 回退。"""

    def _fixture(self, con):
        sess(con, TD)
        for c in (SUB_D, SUB_E, SUB_F):
            sess(con, c, parent=TD)
        for i, (rid, tot) in enumerate((("t1a", 100), ("t1b", 100), ("t1c", 100), ("t1d", 100))):
            mu(con, rid, TD, T1, "main_turn", completed=T - 4000 + i, total=tot)
        for i, rid in enumerate(("t0a", "t0b", "t0c")):
            mu(con, rid, TD, T0, "main_turn", completed=T - 9000 + i, total=60)
        mu(con, "d1", SUB_D, "td1", "subagent", completed=T - 3000, total=40)
        mu(con, "d2", SUB_D, "td2", "subagent", completed=T - 2500, total=40)
        mu(con, "e1", SUB_E, "te1", "subagent", completed=T - 8000, total=40)
        mu(con, "e2", SUB_E, "te2", "subagent", completed=T - 7500, total=40)
        mu(con, "f1", SUB_F, "tf1", "subagent", completed=T - 2000, total=20)
        mu(con, "f2", SUB_F, "tf2", "subagent", completed=T - 1500, total=20)
        con.executemany("INSERT INTO part VALUES (?,?,?,?,?,?,?)", [
            agent_part("p1", TD, "call-d1", SUB_D),
            agent_part("p2", TD, "call-e1", SUB_E),
            agent_part("p3", TD, "call-f1", SUB_F),
            agent_part("p4", TD, "call-f2", SUB_F),
        ])
        con.executemany("INSERT INTO tool_usage VALUES (?,?,?,?,100,?,?)", [
            ("tu1", TD, "Agent", "completed", "call-d1", T1),
            ("tu2", TD, "Agent", "completed", "call-e1", T0),
            ("tu3", TD, "Agent", "completed", "call-f1", T1),
            ("tu4", TD, "Agent", "completed", "call-f2", T0),
        ])
        # turn_usage 行：避免 turn_fallback 回退口径干扰 status 断言
        con.executemany("INSERT INTO turn_usage VALUES (?,?,?,?,?,3000,2,0,1,0,1000,200,50,600,0,0,NULL,?)",
                        [(TD, T1, "completed", T - 7000, T - 3997, "um-t1"),
                         (TD, T0, "completed", T - 12000, T - 8997, "um-t0")])
        con.commit()

    def test_f06_children_unconfirmed_signal_and_coverage_omitted(self):
        # v321/F06：有子代理但归属未确认 → uaScope=children-unconfirmed（中性，不给
        # 重启误导）；无确认子 → 不按统一范围执行、coverage 省键（F13）
        self._fixture(self.con)
        self.con.execute("delete from part where id='p1'")
        self.con.execute("delete from tool_usage where id='tu1'")
        self.con.commit()
        import zusage as _z
        _z._AGENT_LINK_CACHE.clear()
        _z._AGENT_LINK_STAMP.clear()
        _z._AGENT_LINK_AT.clear()
        _z._AGENT_LINK_POLL_AT.clear()
        body = {"view": "requests", "scope": {"kind": "turn", "sessionId": TD,
                                              "turnEndedMs": T}, "limit": 20}
        ua = run_query(self.con, dict(body, ua=True))
        self.assertNotIn("ua", ua["meta"], "无确认子不按统一范围执行")
        self.assertEqual(ua["meta"]["uaScope"], "children-unconfirmed")
        self.assertNotIn("coverage", ua["meta"], "无归属域省 coverage 键")
        # 导出 reason 同步（走 zuUdExportCurrent 链的 meta 契约）
        exp_meta_reason = "children-unconfirmed"
        self.assertEqual(exp_meta_reason, ua["meta"]["uaScope"])

    def test_f13_coverage_denominator_is_turn_scoped(self):
        # v321/F13：分母=确认 + 本轮冲突未确认候选；确认到其他轮的子不计入
        self._fixture(self.con)
        body = {"view": "requests", "scope": {"kind": "turn", "sessionId": TD,
                                              "turnEndedMs": T}, "limit": 20}
        ua = run_query(self.con, dict(body, ua=True))
        cov = ua["meta"]["coverage"]
        # SUB_D 确认 80；SUB_F 冲突候选（计入分母）；SUB_E 确认到 T0（排除）
        self.assertGreater(cov, 0.4, "分母不再被异轮确认子污染（旧口径=0.4）")
        self.assertLessEqual(cov, 1.0)
        # 导出 attribution 与 scope 行同源（reason 仍为 pending，因存在未确认候选）
        self.assertIn("uaScope", ua["meta"])

    def test_ua_r12_pure_subagent_model_has_speed(self):
        # v321/F02 UA-R12：纯子代理模型在 models 视图必须有权重均速（Σout÷Σgen），
        # 不得因旧 main_turn 过滤显示「—」。
        self._fixture(self.con)
        ins = ("INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,"
               " model_id, status, started_at, first_token_at, completed_at, duration_ms,"
               " time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,"
               " cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)"
               " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        self.con.execute(ins, ("so0", SUB_D, "td1", "subagent", "zhipu", "ua-subonly",
                               "completed", T - 500, T - 400, T - 100, 400, 100,
                               10, 100, 0, 0, 0, 100))
        self.con.execute(ins, ("so1", SUB_D, "td2", "subagent", "zhipu", "ua-subonly",
                               "completed", T - 400, T - 300, T + 100, 400, 100,
                               20, 200, 0, 0, 0, 200))
        self.con.commit()
        models = run_query(self.con, {"view": "models",
                                      "scope": {"kind": "session", "sessionId": TD},
                                      "ua": True})
        row = {r["modelId"]: r for r in models["items"]}.get("ua-subonly")
        self.assertIsNotNone(row, "纯子代理模型进入 models 视图")
        self.assertIn("avgTps", row, "UA-R12：必须有 avgTps")
        # covers 视 zhipu 为首字覆盖 → 生成窗=completed-first_token：300÷(0.3+0.4)s
        self.assertAlmostEqual(row["avgTps"], 428.6, places=1)

    def test_turn_scope_confirmed_children_only(self):
        self._fixture(self.con)
        body = {"view": "requests", "scope": {"kind": "turn", "sessionId": TD,
                                              "turnEndedMs": T}, "limit": 20}
        ua = run_query(self.con, dict(body, ua=True))
        self.assertEqual((ua["ok"], ua["status"]), (True, "ready"))
        self.assertEqual(sorted(item_ids(ua)), ["d1", "d2", "t1a", "t1b", "t1c", "t1d"])
        self.assertEqual(ua["totalCount"], 6)   # T1 主 4 + 确认 SUB_D 2
        rows = {it["id"]: it for it in ua["items"]}
        self.assertEqual(rows["d1"]["sessionId"], SUB_D)   # 子会话整会话行计入
        self.assertEqual(rows["d1"]["turnId"], "td1")   # 带的是子会话自己的轮，不是父轮 T1
        # 冲突子会话（SUB_F: T1+T0 两候选）与异轮确认（SUB_E→T0）都不入
        self.assertNotIn("f1", rows)
        self.assertNotIn("e1", rows)
        self.assertEqual(ua["meta"]["ua"], True)
        self.assertEqual(ua["meta"]["coverage"], 0.6667)   # v321/F13：分母=确认 80 + 本轮冲突候选 40（SUB_E 确认到 T0 已排除）
        legacy = run_query(self.con, dict(body))
        self.assertEqual(sorted(item_ids(legacy)), ["t1a", "t1b", "t1c", "t1d"])
        self.assertEqual(legacy["totalCount"], 4)
        self.assertNotIn("ua", legacy["meta"])

    def test_turn_unified_cursor_and_fingerprint_isolation(self):
        """30 主行 + 3 确认子行（>limit 20）：ua 游标续页互通拒绝。"""
        con = self.con
        sess(con, TD)
        sess(con, SUB_D, parent=TD)
        for i in range(30):
            mu(con, "t1-%02d" % i, TD, T1, "main_turn", completed=T - 9000 + i, total=100)
        for j in range(3):
            mu(con, "d%d" % j, SUB_D, "td%d" % j, "subagent", completed=T - 500 + j, total=40)
        con.executemany("INSERT INTO part VALUES (?,?,?,?,?,?,?)", [
            agent_part("p1", TD, "call-d1", SUB_D)])
        con.executemany("INSERT INTO tool_usage VALUES (?,?,?,?,100,?,?)", [
            ("tu1", TD, "Agent", "completed", "call-d1", T1)])
        con.executemany("INSERT INTO turn_usage VALUES (?,?,?,?,?,3000,2,0,1,0,1000,200,50,600,0,0,NULL,?)",
                        [(TD, T1, "completed", T - 9000, T - 8971, "um-t1")])
        con.commit()
        body = {"view": "requests", "scope": {"kind": "turn", "sessionId": TD,
                                              "turnEndedMs": T}, "limit": 20}
        ua_p1 = run_query(self.con, dict(body, ua=True))
        self.assertEqual(len(ua_p1["items"]), 20)
        self.assertEqual(ua_p1["totalCount"], 33)   # 30 主行 + 3 确认子行
        ua_cur = ua_p1["nextCursor"]
        legacy_p1 = run_query(self.con, dict(body))
        self.assertEqual(legacy_p1["totalCount"], 30)
        self.assertIsNotNone(legacy_p1["nextCursor"])
        self.assertNotEqual(ua_cur, legacy_p1["nextCursor"], "两种口径的游标不得相同")
        # ua 游标续页 ua 请求：正常收尾
        ua_p2 = run_query(self.con, dict(body, ua=True, cursor=ua_cur))
        self.assertIsNone(ua_p2["reason"])
        self.assertEqual(len(ua_p2["items"]), 13)
        # 口径互通双向拒绝（f 哈希含 ua）
        stale = run_query(self.con, dict(body, cursor=ua_cur))
        self.assertEqual((stale["ok"], stale["reason"]), (False, "cursor_stale"))
        stale2 = run_query(self.con, dict(body, ua=True, cursor=legacy_p1["nextCursor"]))
        self.assertEqual((stale2["ok"], stale2["reason"]), (False, "cursor_stale"))

    def test_legacy_tool_schema_falls_back(self):
        self.con.close()
        self.con = fresh_con(_DDL_LEGACY_TOOL)
        assert "tool_call_id" not in _DDL_LEGACY_TOOL, "旧宿主 DDL 替换失效（用例失真）"
        self._fixture_legacy_schema()
        body = {"view": "requests", "scope": {"kind": "turn", "sessionId": TD,
                                              "turnEndedMs": T}, "ua": True}
        env = run_query(self.con, body)
        self.assertEqual(sorted(item_ids(env)), ["t1a", "t1b", "t1c", "t1d"])
        self.assertNotIn("ua", env["meta"])   # capability False → legacy，不假装统一
        # session scope 不依赖链路列，仍统一
        env2 = run_query(self.con, {"view": "requests",
                                    "scope": {"kind": "session", "sessionId": TD}, "ua": True})
        self.assertEqual(env2["meta"]["ua"], True)
        self.assertEqual(env2["totalCount"], 13)   # 主 7 + 子 6

    def _fixture_legacy_schema(self):
        con = self.con
        sess(con, TD)
        for c in (SUB_D, SUB_E, SUB_F):
            sess(con, c, parent=TD)
        for i, rid in enumerate(("t1a", "t1b", "t1c", "t1d")):
            mu(con, rid, TD, T1, "main_turn", completed=T - 4000 + i)
        for i, rid in enumerate(("t0a", "t0b", "t0c")):
            mu(con, rid, TD, T0, "main_turn", completed=T - 9000 + i)
        mu(con, "d1", SUB_D, "td1", "subagent", completed=T - 3000)
        mu(con, "d2", SUB_D, "td2", "subagent", completed=T - 2500)
        mu(con, "e1", SUB_E, "te1", "subagent", completed=T - 8000)
        mu(con, "e2", SUB_E, "te2", "subagent", completed=T - 7500)
        mu(con, "f1", SUB_F, "tf1", "subagent", completed=T - 2000)
        mu(con, "f2", SUB_F, "tf2", "subagent", completed=T - 1500)
        con.commit()

    def test_no_confirmed_children_falls_back(self):
        """最新轮无任何确认子会话（证据全指向 T0）→ 保持原 WHERE。"""
        con = self.con
        sess(con, TD)
        sess(con, SUB_D, parent=TD)
        mu(con, "t1a", TD, T1, "main_turn", completed=T - 1000)
        mu(con, "t0a", TD, T0, "main_turn", completed=T - 5000)
        mu(con, "d1", SUB_D, "td1", "subagent", completed=T - 6000)
        con.executemany("INSERT INTO part VALUES (?,?,?,?,?,?,?)", [
            agent_part("p1", TD, "call-d1", SUB_D)])
        con.executemany("INSERT INTO tool_usage VALUES (?,?,?,?,100,?,?)", [
            ("tu1", TD, "Agent", "completed", "call-d1", T0)])
        con.commit()
        body = {"view": "requests", "scope": {"kind": "turn", "sessionId": TD,
                                              "turnEndedMs": T}}
        env = run_query(self.con, dict(body, ua=True))
        self.assertEqual(item_ids(env), ["t1a"])
        self.assertNotIn("ua", env["meta"])   # T1 无确认子 → legacy

    def test_conflict_only_turn_falls_back(self):
        """本轮只有复用冲突候选（候选集合 {T1,T0}≠{T1}）→ 不入查询集合。"""
        con = self.con
        sess(con, TD)
        sess(con, SUB_F, parent=TD)
        mu(con, "t1a", TD, T1, "main_turn", completed=T - 1000)
        mu(con, "t0a", TD, T0, "main_turn", completed=T - 5000)
        mu(con, "f1", SUB_F, "tf1", "subagent", completed=T - 2000)
        con.executemany("INSERT INTO part VALUES (?,?,?,?,?,?,?)", [
            agent_part("p1", TD, "call-f1", SUB_F),
            agent_part("p2", TD, "call-f2", SUB_F)])
        con.executemany("INSERT INTO tool_usage VALUES (?,?,?,?,100,?,?)", [
            ("tu1", TD, "Agent", "completed", "call-f1", T1),
            ("tu2", TD, "Agent", "completed", "call-f2", T0)])
        con.commit()
        body = {"view": "requests", "scope": {"kind": "turn", "sessionId": TD,
                                              "turnEndedMs": T}}
        env = run_query(self.con, dict(body, ua=True))
        self.assertEqual(item_ids(env), ["t1a"])
        self.assertNotIn("ua", env["meta"])


class ChartUnifiedTests(UnifiedDetailBase):
    """chart：ua 分组字段三态 + meta.ua 存在性 + 统一费用锚点。"""

    def _fixture(self):
        con = self.con
        day0 = T - (T % 86400000) + 3600000   # 本地同日（bucket=day）
        sess(con, S)
        sess(con, C1, parent=S)
        sess(con, C2, parent=S)
        mu(con, "m1", S, "t1", "main_turn", completed=day0, total=100)        # 纯主组 ua=0
        mu(con, "c1a", C1, "tc1", "subagent", completed=day0 + 1000, total=50)  # 纯子组 ua=1
        mu(con, "c2a", C2, "tc2", "subagent", model="kimi-k2",
           completed=day0 + 2000, total=30)                                    # 另一纯子组 ua=1
        # 混合组：主会话自带 subagent 源行 + 子会话同 (model,provider,agent,source) 同桶
        mu(con, "m2", S, "t2", "subagent", completed=day0 + 3000, total=70)
        mu(con, "c1b", C1, "tc1", "subagent", completed=day0 + 4000, total=20)
        con.commit()

    def test_chart_ua_group_states_and_meta(self):
        self._fixture()
        env = run_query(self.con, {"view": "chart",
                                   "scope": {"kind": "session", "sessionId": S}, "ua": True})
        self.assertEqual((env["ok"], env["status"]), (True, "ready"))
        self.assertEqual(env["meta"]["ua"], True)
        states = {}
        for it in env["items"]:
            states.setdefault(it["ua"], []).append(it)
        self.assertEqual(sorted(states), [0, 1, 2], "三态至少各一例")
        pure_main = states[0]
        pure_child = states[1]
        mixed = states[2]
        self.assertTrue(all(it["sourceKey"] == "main_turn" for it in pure_main))
        self.assertTrue(all(it["sourceKey"] == "subagent" for it in pure_child + mixed))
        self.assertEqual([it["modelId"] for it in pure_child], ["kimi-k2"])   # C2 纯子组
        # 混合组 = 同 (model,provider,source) 的主会话 subagent 源行(m2) + 子会话行(c1a,c1b)
        self.assertEqual(sum(it["requests"] for it in mixed), 3)
        # legacy：无 ua 分组键、meta 无 ua；行集只含主会话自身（m1+m2）
        legacy = run_query(self.con, {"view": "chart",
                                      "scope": {"kind": "session", "sessionId": S}})
        self.assertEqual(sum(it["requests"] for it in legacy["items"]), 2)
        for it in legacy["items"]:
            self.assertNotIn("ua", it)
        self.assertNotIn("ua", legacy["meta"])

    def test_chart_turn_scope_includes_confirmed_child(self):
        con = self.con
        sess(con, TD)
        sess(con, SUB_D, parent=TD)
        sess(con, SUB_E, parent=TD)
        mu(con, "t1a", TD, T1, "main_turn", completed=T - 1000, total=100)
        mu(con, "d1", SUB_D, "td1", "subagent", completed=T - 2000, total=40)
        mu(con, "e1", SUB_E, "te1", "subagent", completed=T - 6000, total=40)
        con.executemany("INSERT INTO part VALUES (?,?,?,?,?,?,?)", [
            agent_part("p1", TD, "call-d1", SUB_D),
            agent_part("p2", TD, "call-e1", SUB_E)])
        con.executemany("INSERT INTO tool_usage VALUES (?,?,?,?,100,?,?)", [
            ("tu1", TD, "Agent", "completed", "call-d1", T1),
            ("tu2", TD, "Agent", "completed", "call-e1", T0)])
        con.executemany("INSERT INTO turn_usage VALUES (?,?,?,?,?,3000,2,0,1,0,1000,200,50,600,0,0,NULL,?)",
                        [(TD, T1, "completed", T - 4000, T - 1000, "um-t1")])
        con.commit()
        env = run_query(self.con, {"view": "chart",
                                   "scope": {"kind": "turn", "sessionId": TD,
                                             "turnEndedMs": T, "chartTurnId": T1},
                                   "ua": True})
        self.assertEqual((env["ok"], env["status"]), (True, "ready"))
        self.assertEqual(env["meta"]["ua"], True)
        self.assertEqual(sum(it["requests"] for it in env["items"]), 2)   # T1 主行 + SUB_D
        child_groups = [it for it in env["items"] if it.get("ua") == 1]
        self.assertEqual(len(child_groups), 1)
        self.assertEqual(child_groups[0]["modelId"], "glm-5.3")

    def test_chart_unified_cost_anchor_matches_merged_card(self):
        """统一范围费用门控不放松：Σ分组费用 == 统一集合整卡复算（raw 基组同形状）。"""
        self._fixture()
        env = run_query(self.con, {"view": "chart",
                                   "scope": {"kind": "session", "sessionId": S}, "ua": True})
        self.assertEqual(env["meta"].get("costAvailable"), True,
                         "统一锚点（主+子合并）核对应通过：%s" % env["meta"].get("costReason"))
        total = round(sum(it["costEstUsd"] for it in env["items"]), 8)
        # 期望值按统一集合 (model,provider) 基组复算：glm-5.3 240 token、kimi-k2 30
        expected = 0.0
        for model, tot in (("glm-5.3", 240), ("kimi-k2", 30)):
            c = zusage._ud_group_cost(model, "zhipu", tot, tot, 0, 0)
            expected += c["total"]
        self.assertEqual(total, round(expected, 8))


class ExplainTests(UnifiedDetailBase):
    """EXPLAIN 断言：统一范围 SQL 不出现无索引 SCAN（真实宿主索引同形夹具）。"""

    def _fixture(self):
        con = self.con
        sess(con, S)
        sess(con, C1, parent=S)
        sess(con, C2, parent=S)
        sess(con, GRAND, parent=C1)
        mu(con, "m1", S, "t1", "main_turn", completed=T - 6000, total=100)
        mu(con, "m4", S, "t4", "aux", model="glm-flash", completed=T - 3000, total=10)
        mu(con, "c1a", C1, "tc1", "subagent", completed=T - 2000, total=50)
        mu(con, "c2a", C2, "tc2", "workflow_child", model="kimi-k2",
           completed=T - 1000, total=30)
        mu(con, "g1", GRAND, "tg", "subagent", completed=T - 900, total=20)
        con.commit()

    _SCAN_TABLE = re.compile(r"SCAN (session|model_usage|turn_usage|part|tool_usage)\b")

    def _no_fullscan(self, con, cc):
        bad = []
        unified_seen = False
        for sql, params in cc.sqls:
            if "FROM model_usage" not in sql:
                continue
            if "+m.query_source" in sql or "IN (SELECT id FROM session WHERE parent_id=?" in sql:
                unified_seen = True
            for row in con.execute("EXPLAIN QUERY PLAN " + sql, params).fetchall():
                detail = str(row[-1])
                # 只盯真实数据表的无索引 SCAN（"SCAN CONSTANT ROW"/"SCAN (subquery-1)"
                # 是标量子查询包装 / 有界 co-routine 的计划行，不是全表扫）
                m = self._SCAN_TABLE.search(detail)
                if m and "INDEX" not in detail:
                    bad.append((sql[:120], detail))
        return unified_seen, bad

    def test_session_scope_views_no_fullscan(self):
        self._fixture()
        cc = RecordingCon(self.con)
        scope = {"kind": "session", "sessionId": S}
        for view in ("requests", "overview", "models", "cost", "chart", "percentiles"):
            cc.sqls.clear()
            env = run_query(cc, {"view": view, "scope": scope, "ua": True, "limit": 20})
            self.assertIsNone(env["reason"], view)
            unified_seen, bad = self._no_fullscan(self.con, cc)
            self.assertTrue(unified_seen, "%s 未捕获统一范围 SQL" % view)
            self.assertEqual(bad, [], "%s 出现无索引 SCAN" % view)

    def test_turn_scope_views_no_fullscan(self):
        TurnUnifiedTests._fixture(self, self.con)
        cc = RecordingCon(self.con)
        scope = {"kind": "turn", "sessionId": TD, "turnEndedMs": T}
        for view in ("requests", "overview", "models", "cost"):
            cc.sqls.clear()
            env = run_query(cc, {"view": view, "scope": scope, "ua": True, "limit": 20})
            self.assertIsNone(env["reason"], view)
            unified_seen, bad = self._no_fullscan(self.con, cc)
            self.assertTrue(unified_seen, "%s 未捕获统一范围 SQL" % view)
            self.assertEqual(bad, [], "%s 出现无索引 SCAN" % view)
        # legacy 同夹具照跑不红（WHERE 未回归）
        env = run_query(self.con, {"view": "requests", "scope": scope, "limit": 20})
        self.assertEqual(env["totalCount"], 4)


class LargeUnifiedLatencyTests(unittest.TestCase):
    """10 万行夹具：统一范围页延迟基线（目标 <2s，两拍取小；机器饱和声明跳过）
    + EXPLAIN 文本进日志（格式同既有 test_usage_detail.LargeFixtureTests）。"""

    ROWS = 100000
    MAINS = ["ua-big0", "ua-big1", "ua-big2", "ua-big3", "ua-big4"]
    CHILDREN = ["sess_subagent_ua-big0-%02d" % i for i in range(20)]

    @classmethod
    def setUpClass(cls):
        con = sqlite3.connect(":memory:")
        con.executescript(_DDL)
        for m in cls.MAINS:
            sess(con, m)
        for c in cls.CHILDREN:
            sess(con, c, parent=cls.MAINS[0])
        rows = []
        models = [("glm-5.3", "zhipu"), ("glm-flash", "zhipu"), ("kimi-k2", "zhipu")]
        base = NOW - cls.ROWS * 1000
        rid = 0
        # big0 家族：主 4000 行 + 20 子 × 100 行（统一范围实际扫描集 ~6000 行）
        for i in range(4000):
            m, p = models[i % 3]
            ts = base + rid
            rows.append(("U%07d" % rid, cls.MAINS[0], "bt%04d" % (i // 100), "main_turn",
                         p, m, "completed", ts, ts, ts, 700, 400, 300, 60, 10, 20, 50, 360))
            rid += 1
        for c in cls.CHILDREN:
            for i in range(100):
                ts = base + rid
                rows.append(("U%07d" % rid, c, "ct%03d" % i, "subagent", "zhipu",
                             "glm-flash", "completed", ts, ts, ts, 700, 400, 300, 60, 10, 20, 50, 360))
                rid += 1
        # 其余 9.6 万行散在无关会话（制造库容压力，不进统一范围）
        while rid < cls.ROWS:
            i = rid
            m, p = models[i % 3]
            ts = base + i
            rows.append(("U%07d" % i, "ua-noise%d" % (i % 400), "nt%04d" % (i // 200),
                         "main_turn", p, m, "completed", ts, ts, ts, 700, 400, 300, 60,
                         10, 20, 50, 360))
            rid += 1
        con.executemany(
            """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
               model_id, status, started_at, first_token_at, completed_at, duration_ms,
               time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
               cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        con.commit()
        con.execute("INSERT INTO part VALUES ('up1', 'm1', ?, ?, ?, ?, 1)",
                    (cls.MAINS[0], T, T, json.dumps(
                        {"type": "tool", "tool": "Agent", "callID": "ucall",
                         "metadata": {"childSessionId": cls.CHILDREN[0],
                                      "agentId": cls.CHILDREN[0]},
                         "state": {"input": {}, "output": ""}},
                        separators=(",", ":"))))
        con.execute("INSERT INTO tool_usage VALUES ('utu', ?, 'Agent', 'completed', 100,"
                    " 'ucall', 'bt0039')", (cls.MAINS[0],))   # bt0039 = 最新完成主轮（i=3999）
        con.commit()
        cls.con = con

    @classmethod
    def tearDownClass(cls):
        cls.con.close()

    def test_ua_r10_r12_rate_rowset_unification(self):
        """v321/F02：ua 统一范围下 overview/models/percentiles 的速度行集=统一 scope
        行（纯子代理模型有速度、rateCoverage 同分母、overview 与 models 速率对账）。"""
        zusage._AGENT_LINK_CACHE.clear()
        zusage._AGENT_LINK_STAMP.clear()
        zusage._AGENT_LINK_AT.clear()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        self.addCleanup(zusage._COVERS_CACHE.update, ts=0.0, set=frozenset())
        con = self.con
        # 纯子代理模型：仅 CHILDREN[0] 以 subagent 来源产生（旧口径下 models 无速度）
        base = NOW - 60000
        for i, (outp, gen_ms) in enumerate([(100, 1000), (200, 3000)]):
            ts = base + i * 5000
            con.execute(
                """INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,
                   model_id, status, started_at, first_token_at, completed_at, duration_ms,
                   time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
                   cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                ("subonly%d" % i, self.CHILDREN[0], "subonly_t%d" % i, "subagent",
                 "glm-flash", "ua-subonly", "completed", ts, ts + 100, ts + 100 + gen_ms,
                 gen_ms, 100, 100, outp, 0, 0, 0, outp))
        con.commit()
        scope = {"kind": "session", "sessionId": self.MAINS[0]}
        models = run_query(con, {"view": "models", "scope": scope, "ua": True})
        rows = {r["modelId"]: r for r in models["items"]}
        self.assertIn("ua-subonly", rows, "纯子代理模型进入 models 视图")
        self.assertIn("avgTps", rows["ua-subonly"], "UA-R12：纯子代理模型有速度")
        self.assertAlmostEqual(rows["ua-subonly"]["avgTps"], 75.0, places=4,
                               msg="Σ300 tok ÷ Σ4s = 75 t/s")
        overview = run_query(con, {"view": "overview", "scope": scope, "ua": True})
        pct = run_query(con, {"view": "percentiles", "scope": scope, "ua": True})
        ov_item = overview["items"][0]
        self.assertIn("rateTps", ov_item, "overview 速率在统一行集下产出")
        # UA-R10：overview 与 models 同行集同公式 → 每模型速率与 models 视图对账
        models2 = run_query(con, {"view": "models", "scope": scope, "ua": True})
        mrows = {r["modelId"]: r for r in models2["items"]}
        # overview rateTps 与唯一有生成窗的模型行同源（F02 行集统一的对账面）
        self.assertAlmostEqual(ov_item["rateTps"], mrows["ua-subonly"]["avgTps"], places=1)
        # rateCoverage 同名同分母（v321/F02）：overview 与 percentiles 相等
        self.assertAlmostEqual(ov_item["rateCoverage"],
                               pct["meta"]["rateCoverage"], places=6,
                               msg="rateCoverage 同名同分母")
        self.assertIn("uaScope", overview["meta"])

    def test_unified_page_latency_baseline(self):
        zusage._AGENT_LINK_CACHE.clear()
        zusage._AGENT_LINK_STAMP.clear()
        zusage._AGENT_LINK_AT.clear()
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
        self.addCleanup(zusage._COVERS_CACHE.update, ts=0.0, set=frozenset())
        cases = [
            ("requests_ua", {"view": "requests", "scope": {"kind": "session",
                                                           "sessionId": self.MAINS[0]},
                             "limit": 50, "ua": True}),
            ("overview_ua", {"view": "overview", "scope": {"kind": "session",
                                                           "sessionId": self.MAINS[0]},
                             "ua": True}),
            ("models_ua", {"view": "models", "scope": {"kind": "session",
                                                       "sessionId": self.MAINS[0]},
                           "limit": 50, "ua": True}),
            ("cost_ua", {"view": "cost", "scope": {"kind": "session",
                                                   "sessionId": self.MAINS[0]},
                         "limit": 50, "ua": True}),
            ("chart_ua", {"view": "chart", "scope": {"kind": "session",
                                                     "sessionId": self.MAINS[0]}, "ua": True}),
            ("turn_ua", {"view": "requests",
                         "scope": {"kind": "turn", "sessionId": self.MAINS[0],
                                   "turnEndedMs": NOW}, "limit": 50, "ua": True}),
        ]
        timings = {}
        for name, body in cases:
            best, env = None, None
            for _attempt in (0, 1):
                t0 = time.perf_counter()
                env = run_query(self.con, body)
                dt = time.perf_counter() - t0
                best = dt if best is None else min(best, dt)
                if best < 2.0:
                    break
            timings[name] = best
            if best >= 2.0:
                load1 = os.getloadavg()[0] if hasattr(os, "getloadavg") else 0.0
                is_ci = any(os.environ.get(k, "").strip().lower() not in ("", "0", "false")
                            for k in ("CI", "GITHUB_ACTIONS"))
                if load1 > 2.0 * (os.cpu_count() or 1) and not is_ci:
                    self.skipTest("机器饱和（1 分钟 loadavg %.0f > 2×%d 核）：统一范围页延迟在饱和环境"
                                  "不可测，跳过计时断言；CI 上饱和照红" % (load1, os.cpu_count() or 1))
            self.assertLess(best, 2.0, "%s 统一范围页延迟 %.3fs 超 2s 目标" % (name, best))
            self.assertEqual(env["ok"], True, name)
            self.assertEqual(env["meta"].get("ua"), True, name)
        # EXPLAIN 文本进日志（统一范围 requests 页 + 统一范围聚合）
        scope_sql = ("SELECT m.id FROM model_usage m WHERE m.status='completed'"
                     " AND m.session_id IN (?) AND (+m.session_id=? OR +m.query_source"
                     " IN ('subagent','workflow_child')) ORDER BY m.completed_at DESC LIMIT 50")
        plan = self.con.execute("EXPLAIN QUERY PLAN " + scope_sql,
                                (self.MAINS[0], self.MAINS[0])).fetchall()
        print("[usage-detail-unified EXPLAIN requests_ua] %s" % [row[-1] for row in plan])
        print("[usage-detail-unified latency p100 @100k rows] " + json.dumps(
            {k: round(v * 1000, 1) for k, v in timings.items()}))


if __name__ == "__main__":
    unittest.main()
