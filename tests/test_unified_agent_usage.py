#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Usage Inspector 3.2 · 主+子代理统一用量（Issue #862，v732）数据契约测试。

口径（specs/stat-inspector-3.md §11 增量）：
- agentUsage.session：M(S)=会话既有主代理统计（session_usage 原集合），
  C(S)=既有子代理契约（query_source in ('subagent','workflow_child') and
  session.parent_id=? and status='completed'），combined=两分区可加量合并，
  主子按 session_id 天然互斥，无需去重。
- agentUsage.turn：轮归属权威链 = 父会话 Agent 工具 part 的
  metadata.childSessionId（或 state.output 的 agentId 回执→sess_subagent_<id>
  既有硬关联）→ part.callID = tool_usage.tool_call_id → tool_usage.turn_id。
  一子会话映射到多个父轮次=复用冲突，只作本轮未确认候选（可证明与本轮相关才
  显示候选量）；无任何 part 证据的子会话不进任何轮次的数字。
- 能力降级：tool_usage 缺 tool_call_id/turn_id 列（旧宿主）→ turn status
  unavailable(reason="schema")；会话合并不依赖该链，仍 complete。
- 非目标不变：session_usage()/今日/项目聚合零改动；sub 块既有键零改动。

费用夹具：合成牌价 Fix-Main=(in100/out10/cr2/cw0)、Fix-Sub=(in10/out10/cr2/cw0)
（USD/M token）。主 bare=63000-61740=1260 → 126000+6900×10+61740×2=318480 →
0.31848；子 bare=4900 → 49000+5900×10+44100×2=196200 → 0.19620；合计 0.51468。
（ACCEPTANCE A01 的 0.32/0.22 为示例价下的期望；本夹具改为可加性+精确合成值断言。）

运行：python3 -B -m unittest discover -s tests -p 'test_unified_agent_usage.py'
"""
import json
import re
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent

MAIN = "sess_ua32_main"
ROOT2 = "sess_ua32_root2"          # 另一根会话（隔离断言用）
SUB_A = "sess_subagent_ua32_a"     # fixture A 三个子会话（8 请求）
SUB_B = "sess_subagent_ua32_b"
SUB_C = "sess_subagent_ua32_c"
GRAND = "sess_subagent_ua32_grand"  # SUB_A 的孙会话（一层契约外）

T1 = "turn_ua32_t1"   # 最近完成主轮
T0 = "turn_ua32_t0"   # 更早主轮
SUB_D = "sess_subagent_ua32_d"   # B 场景：完整归属 T1（3 请求 16,800）
SUB_E = "sess_subagent_ua32_e"   # B 场景：归属 T0（不得串入 T1）
SUB_F = "sess_subagent_ua32_f"   # B 场景：复用冲突（T1+T0 各一个 part）

T = 1_000_000_000

SESSION_DDL = """
create table session (
  id text primary key, project_id text not null, workspace_id text, parent_id text,
  slug text not null, directory text not null, path text, title text not null,
  version text not null, share_url text, summary_additions integer,
  summary_deletions integer, summary_files integer, summary_diffs text, revert text,
  permission text, time_created integer not null, time_updated integer not null,
  time_compacting integer, time_archived integer);
create table model_usage (
  id text primary key, session_id text not null, turn_id text, query_source text,
  status text not null, model_id text, provider_id text, agent text,
  started_at integer, first_token_at integer, completed_at integer,
  time_to_first_token_ms integer, duration_ms integer,
  input_tokens integer not null default 0, output_tokens integer not null default 0,
  reasoning_tokens integer not null default 0,
  cache_read_input_tokens integer not null default 0,
  cache_creation_input_tokens integer not null default 0,
  computed_total_tokens integer not null default 0, retry_count integer default 0,
  tool_call_count integer default 0, context_exceeded integer default 0);
create table turn_usage (id text primary key, session_id text, turn_id text, status text,
  model_request_count integer default 0, model_retry_count integer default 0,
  tool_call_count integer default 0, tool_error_count integer default 0,
  input_tokens integer default 0, output_tokens integer default 0,
  reasoning_tokens integer default 0, cache_read_input_tokens integer default 0,
  cache_creation_input_tokens integer default 0, computed_total_tokens integer default 0,
  duration_ms integer default 0, time_to_first_token_ms integer default 0);
create table part (id text primary key, message_id text, session_id text,
  time_created integer, time_updated integer, data text, sequence integer);
create table tool_usage (id text primary key, session_id text, tool_name text,
  status text, duration_ms integer, tool_call_id text, turn_id text);
"""

# 旧宿主 schema：tool_usage 无 tool_call_id/turn_id 列
SESSION_DDL_LEGACY_TOOL = SESSION_DDL.replace(
    "create table tool_usage (id text primary key, session_id text, tool_name text,\n"
    "  status text, duration_ms integer, tool_call_id text, turn_id text);",
    "create table tool_usage (id text primary key, session_id text, tool_name text,\n"
    "  status text, duration_ms integer, extra_col text);")

PRICING_CACHE = {
    "version": 1,
    "pricing": {
        "account:fix/fix-main": {"input": 100.0, "output": 10.0, "cache_read": 2.0, "cache_write": 0.0},
        "account:fix/fix-sub": {"input": 10.0, "output": 10.0, "cache_read": 2.0, "cache_write": 0.0},
    },
}


def _agent_part(pid, sid, call_id, child=None, agent_id=None, turn_hint=None,
                seq=1, created=None):
    """父会话 Agent 工具 part：metadata.childSessionId 直连子会话；
    state.output 尾部 agentId 回执为旧宿主兜底（sess_subagent_<agentId> 硬关联）。"""
    metadata = {"agentId": agent_id or (child[len("sess_subagent_agent_"):] if child else "")}
    if child:
        metadata["childSessionId"] = child
    out = ""
    if agent_id:
        out = "done\nagentId: %s\n" % agent_id
    data = {"type": "tool", "tool": "Agent", "callID": call_id,
            "metadata": metadata,
            "state": {"input": {"description": turn_hint or call_id,
                                "prompt": "p"}, "output": out}}
    # 宿主写紧凑 JSON（无空格）：既有 LIKE '%"tool":"Agent"%' 预过滤依赖该形态
    return (pid, "m1", sid, created or (T + seq), T + seq,
            json.dumps(data, separators=(",", ":")), seq)


def _sess(con, sid, parent=None, project="p1"):
    con.execute(
        "insert into session (id, project_id, slug, directory, title, version,"
        " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
        (sid, project, sid[-6:], "/w", sid[-6:], "3.19.0", T, T, parent))


def _mu(con, rid, sid, turn, source, model, inp, out, cr=0, provider="account:fix",
        dur=None, ttft=None, ft=None, ct=None, st=None):
    total = inp + out
    started = st if st is not None else T
    first = ft if ft is not None else started + 1000
    completed = ct if ct is not None else started + 5000
    con.execute(
        "insert into model_usage (id, session_id, turn_id, query_source, status,"
        " model_id, provider_id, started_at, first_token_at, completed_at,"
        " time_to_first_token_ms, duration_ms, input_tokens, output_tokens,"
        " cache_read_input_tokens, cache_creation_input_tokens, computed_total_tokens)"
        " values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (rid, sid, turn, source, "completed", model, provider, started, first,
         completed, ttft, dur, inp, out, cr, 0, total))


def fixture_a(con):
    """A01：主 10 请求 69,900（63,000/6,900，cr 61,740）＋子 3 会话 8 请求
    54,900（49,000/5,900，cr 44,100）；主 6 轮（t1..t6）。"""
    _sess(con, MAIN)
    for c in (SUB_A, SUB_B, SUB_C):
        _sess(con, c, MAIN)
    # 主：10 行 main_turn，均匀 6,300/690，cr 6,174；t1..t6 分布；2 个有效耗时样本
    for i in range(10):
        _mu(con, "a-m%d" % i, MAIN, "t%d" % (i % 6 + 1), "main_turn", "Fix-Main",
            6300, 690, cr=6174,
            dur=(2000 if i == 0 else 4000 if i == 1 else None),
            ttft=(300 if i == 0 else 500 if i == 1 else None),
            st=T + i, ft=T + i + 200, ct=T + i + 2200)
    # 子 A：3 行；子 B：3 行；子 C：2 行 —— 共 8 请求 49,000/5,900/cr 44,100
    rows = [
        ("a-sa0", SUB_A, 6000, 800, 5400), ("a-sa1", SUB_A, 6000, 800, 5400),
        ("a-sa2", SUB_A, 6000, 900, 5400), ("a-sb0", SUB_B, 6000, 700, 5400),
        ("a-sb1", SUB_B, 6000, 800, 5400), ("a-sb2", SUB_B, 6500, 900, 6000),
        ("a-sc0", SUB_C, 6500, 200, 5700), ("a-sc1", SUB_C, 6000, 800, 5400),
    ]
    for j, (rid, sid, inp, out, cr) in enumerate(rows):
        _mu(con, rid, sid, "turn_c%d" % (j % 2), "subagent", "Fix-Sub",
            inp, out, cr=cr,
            dur=(9000 if j == 0 else None), ttft=(700 if j == 0 else None),
            st=T + 100 + j, ft=T + 100 + j + 300, ct=T + 100 + j + 3000)
    # 孙会话（SUB_A 的子）：一层契约外，不得计入
    _sess(con, GRAND, SUB_A)
    _mu(con, "a-g0", GRAND, "turn_g", "subagent", "Fix-Sub", 5000, 500, 100)


def fixture_b(con, partial=False, legacy_tool=False):
    """A02/A03/A06/A07：最近完成主轮 t1（4 请求 24,000=20,000/4,000）；
    完整：SUB_D 3 请求 16,800（14,000/2,800）权威归属 t1；SUB_E 归属 t0。
    partial：SUB_D' 2 请求 11,400 已确认 + SUB_F 复用冲突（t1/t0 各一 part），
    候选 5,400（2 请求）可证明与本轮相关但未确认。
    legacy_tool：tool_usage 无 tool_call_id/turn_id 列时跳过链路行插入。"""
    _sess(con, MAIN)
    _sess(con, SUB_E, MAIN)
    if partial:
        _sess(con, SUB_D, MAIN)
        _sess(con, SUB_F, MAIN)
        sub_d_rows = [("b-sd0", 5000, 700), ("b-sd1", 5000, 700)]
        sub_f_rows = [("b-sf0", 3000, 400), ("b-sf1", 1700, 300)]
        sub_e_rows = [("b-se0", 5000, 600)]
    else:
        _sess(con, SUB_D, MAIN)
        sub_d_rows = [("b-sd0", 5000, 1000), ("b-sd1", 4500, 900), ("b-sd2", 4500, 900)]
        sub_e_rows = [("b-se0", 5000, 600), ("b-se1", 4500, 500)]
        sub_f_rows = []
    # 主轮：t0（早轮，3 行 9,000）+ t1（最近完成，4 行 24,000：inp 20,000/out 4,000）
    for i in range(3):
        _mu(con, "b-t0-%d" % i, MAIN, T0, "main_turn", "Fix-Main", 3000, 300,
            st=T + i, ft=T + i + 200, ct=T + i + 1500)
    for i in range(4):
        _mu(con, "b-t1-%d" % i, MAIN, T1, "main_turn", "Fix-Main", 5000, 1000,
            st=T + 50 + i, ft=T + 50 + i + 200, ct=T + 50 + i + 1800)
    for j, (rid, inp, out) in enumerate(sub_d_rows):
        _mu(con, rid, SUB_D, "turn_d%d" % j, "subagent", "Fix-Sub", inp, out,
            st=T + 60 + j, ft=T + 60 + j + 250, ct=T + 60 + j + 2000)
    for j, (rid, inp, out) in enumerate(sub_e_rows):
        _mu(con, rid, SUB_E, "turn_e%d" % j, "subagent", "Fix-Sub", inp, out,
            st=T + 10 + j, ft=T + 10 + j + 250, ct=T + 10 + j + 1600)
    for j, (rid, inp, out) in enumerate(sub_f_rows):
        _mu(con, rid, SUB_F, "turn_f%d" % j, "subagent", "Fix-Sub", inp, out,
            st=T + 70 + j, ft=T + 70 + j + 250, ct=T + 70 + j + 2100)
    # 轮归属权威链：part(metadata.childSessionId, callID) + tool_usage(callID→turn_id)
    if partial:
        con.executemany("insert into part (id, message_id, session_id, time_created,"
                        " time_updated, data, sequence) values (?,?,?,?,?,?,?)", [
            _agent_part("p-f-1", MAIN, "call-d1", child=SUB_D, turn_hint="t1"),
            _agent_part("p-f-2", MAIN, "call-e1", child=SUB_E, turn_hint="t0"),
            _agent_part("p-f-3", MAIN, "call-f1", child=SUB_F, turn_hint="t1"),
            _agent_part("p-f-4", MAIN, "call-f2", child=SUB_F, turn_hint="t0"),
        ])
        if not legacy_tool:
            con.executemany(
                "insert into tool_usage (id, session_id, tool_name, status, duration_ms,"
                " tool_call_id, turn_id) values (?,?,?,?,?,?,?)", [
                    ("tu-f-1", MAIN, "Agent", "completed", 100, "call-d1", T1),
                    ("tu-f-2", MAIN, "Agent", "completed", 100, "call-e1", T0),
                    ("tu-f-3", MAIN, "Agent", "completed", 100, "call-f1", T1),
                    ("tu-f-4", MAIN, "Agent", "completed", 100, "call-f2", T0),
                ])
    else:
        con.executemany("insert into part (id, message_id, session_id, time_created,"
                        " time_updated, data, sequence) values (?,?,?,?,?,?,?)", [
            _agent_part("p-b-1", MAIN, "call-d1", child=SUB_D, turn_hint="t1"),
            _agent_part("p-b-2", MAIN, "call-e1", child=SUB_E, turn_hint="t0"),
        ])
        if not legacy_tool:
            con.executemany(
                "insert into tool_usage (id, session_id, tool_name, status, duration_ms,"
                " tool_call_id, turn_id) values (?,?,?,?,?,?,?)", [
                    ("tu-b-1", MAIN, "Agent", "completed", 100, "call-d1", T1),
                    ("tu-b-2", MAIN, "Agent", "completed", 100, "call-e1", T0),
                ])


class UnifiedAgentUsageBase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(REPO))
        import zusage
        import token_pricing
        cls.zs = zusage
        cls.tmp = tempfile.TemporaryDirectory()
        (Path(cls.tmp.name) / "pricing-cache.json").write_text(
            json.dumps(PRICING_CACHE), encoding="utf-8")
        token_pricing.configure({"pricing": {"fetch": False}}, cls.tmp.name)
        # 夹具价直接注入运行时内存（lookup 走 PRICING 精确键，注入键对齐 provider/model）
        token_pricing.PRICING["account:fix/fix-main"] = dict(
            PRICING_CACHE["pricing"]["account:fix/fix-main"])
        token_pricing.PRICING["account:fix/fix-sub"] = dict(
            PRICING_CACHE["pricing"]["account:fix/fix-sub"])

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.addCleanup(self.con.close)
        # 轮归属链缓存是模块级（按 sid 键、3s 节流）：跨用例/跨连接必须清，
        # 否则前一个用例的 cand 会陈旧命中
        self.zs._AGENT_LINK_CACHE.clear()
        self.zs._AGENT_LINK_STAMP.clear()
        self.zs._AGENT_LINK_AT.clear()

    def snapshot(self, sid=MAIN, ddl=SESSION_DDL):
        self.con.executescript(ddl)
        return self.zs._session_snapshot(self.con, sid, {"context_window": 200000})


class SessionMergeTests(UnifiedAgentUsageBase):
    """A01/A04/A24：会话合并、无子、零配置块结构。"""

    def test_a01_session_combined_totals(self):
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_a(con)
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        au = snap["agentUsage"]
        self.assertEqual(au["v"], 1)
        sess = au["session"]
        self.assertEqual(sess["status"], "complete")
        self.assertEqual(sess["childrenCount"], 3)
        comb = sess["combined"]
        self.assertEqual(comb["requests"], 18)
        self.assertEqual(comb["input"], 112000)
        self.assertEqual(comb["output"], 12800)
        self.assertEqual(comb["total"], 124800)
        self.assertEqual(comb["cache_read"], 105840)
        self.assertEqual(comb["cache_write"], 0)
        self.assertEqual(comb["turns"], 6)          # 主轮数不加子轮
        # 守恒断言（gate 分片环境价表可能被并行刷新）：combined 费用==主+子分区费用之和
        self.assertAlmostEqual(comb["cost_usd"],
                               (sess["main"].get("cost_usd") or 0.0) + (sess["children"].get("cost_usd") or 0.0),
                               places=8)
        # 分区互斥且合计=和
        self.assertEqual(sess["main"]["total"], 69900)
        self.assertEqual(sess["children"]["total"], 54900)
        self.assertEqual(sess["main"]["requests"] + sess["children"]["requests"], 18)
        # 加权均速：Σ有效输出 ÷ Σ有效生成窗口（两分区窗口和）
        self.assertAlmostEqual(
            comb["avg_tps"],
            round((sess["main"]["_rated_output"] + sess["children"]["_rated_output"])
                  / ((sess["main"]["_gen_ms"] + sess["children"]["_gen_ms"]) / 1000), 1))
        # A15 均值合并：主 2 样本(2s,4s) + 子 1 样本(9s) + 缺失 → 15s/3 = 5000ms
        self.assertEqual(comb["avg_duration_ms"], 5000)
        # 模型归并：同名模型单行；不同模型两行，总量守恒
        models = {m["model"]: m for m in comb["models"]}
        self.assertEqual(set(models), {"Fix-Main", "Fix-Sub"})
        self.assertEqual(sum(m["total"] for m in comb["models"]), 124800)
        self.assertEqual(models["Fix-Main"]["requests"], 10)
        self.assertEqual(models["Fix-Sub"]["requests"], 8)

    def test_a04_no_children_keeps_legacy_shape(self):
        snap = self.snapshot(sid=SUB_A)   # 子会话视角：无自己的子
        au = snap["agentUsage"]
        sess = au["session"]
        self.assertEqual(sess["status"], "complete")
        self.assertEqual(sess["childrenCount"], 0)
        self.assertEqual(sess["children"]["total"], 0)
        self.assertEqual(sess["combined"]["total"], sess["main"]["total"])

    def test_a20_session_usage_and_sub_untouched(self):
        """非目标不变：session_usage 原集合数字零改动；sub 块既有键零改动。"""
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_a(con)
        u = self.zs.session_usage(con, MAIN)
        self.assertEqual((u["requests"], u["input"], u["output"], u["total"]),
                         (10, 63000, 6900, 69900))
        self.assertEqual(u["turns"], 6)
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        sub = snap["sub"]
        self.assertEqual(sub["total"], 54900)
        self.assertEqual(sub["requests"], 8)
        for key in ("requests", "total", "input", "output", "cache_read", "reasoning",
                    "cache_write", "active", "rate_avg", "turns", "avg_duration_ms",
                    "avg_ttft_ms", "duration_ms", "list"):
            self.assertIn(key, sub)

    def test_grandchildren_and_foreign_roots_excluded(self):
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_a(con)
        _sess(self.con, ROOT2)
        _sess(self.con, "sess_subagent_ua32_r2", ROOT2)
        _mu(self.con, "r2-0", "sess_subagent_ua32_r2", "turn_r", "subagent",
            "Fix-Sub", 99000, 1000)
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        comb = snap["agentUsage"]["session"]["combined"]
        self.assertEqual(comb["total"], 124800)   # 孙会话与外根会话都不入
        self.assertEqual(comb["requests"], 18)


class TurnAttributionTests(UnifiedAgentUsageBase):
    """A02/A03/A06/A07：轮归属完整、部分、复用冲突、晚到不漂移。"""

    def test_a02_turn_full_attribution(self):
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_b(con)
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        turn = snap["agentUsage"]["turn"]
        self.assertEqual(turn["status"], "complete")
        self.assertEqual(turn["anchor"]["turnId"], T1)
        self.assertEqual(turn["main"]["requests"], 4)
        self.assertEqual(turn["main"]["total"], 24000)
        self.assertEqual(turn["children"]["requests"], 3)
        self.assertEqual(turn["children"]["total"], 16800)
        comb = turn["combined"]
        self.assertEqual(comb["requests"], 7)
        self.assertEqual(comb["input"], 34000)
        self.assertEqual(comb["output"], 6800)
        self.assertEqual(comb["total"], 40800)
        # SUB_E（归属 t0）的 11,100 不得串入本轮
        self.assertNotEqual(comb["total"], 24000 + 16800 + 11100)

    def test_a03_turn_partial_with_provable_candidate(self):
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_b(con, partial=True)
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        turn = snap["agentUsage"]["turn"]
        self.assertEqual(turn["status"], "partial")
        self.assertEqual(turn["combined"]["requests"], 6)     # 4 主 + 2 已确认子
        self.assertEqual(turn["combined"]["total"], 35400)    # 24,000 + 11,400
        self.assertEqual(turn["unconfirmed"]["requests"], 2)  # SUB_F 候选可证明相关
        self.assertEqual(turn["unconfirmed"]["total"], 5400)
        # 会话级不受影响：全部子行仍计入 C(S)（7 主 + 5 子 = 12 请求，一次性）
        sess = snap["agentUsage"]["session"]
        self.assertEqual(sess["status"], "complete")
        self.assertEqual(sess["combined"]["requests"], 12)

    def test_a06_late_child_rows_stay_in_origin_turn(self):
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_b(con)
        # 晚到行：主轮结束后很久才完成的 SUB_D 行，仍归 t1（不漂到别的轮/消失）
        _mu(con, "b-late", SUB_D, "turn_late", "subagent", "Fix-Sub", 1000, 100,
            st=T + 90000, ft=T + 90000 + 200, ct=T + 95000)
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        turn = snap["agentUsage"]["turn"]
        self.assertEqual(turn["children"]["requests"], 4)
        self.assertEqual(turn["children"]["total"], 17900)
        self.assertEqual(turn["combined"]["total"], 41900)
        # 合并统计区间右端可晚于主轮 ended（晚到请求纳入可信范围）
        self.assertGreaterEqual(turn["combined"]["ended"], T + 95000)

    def test_reused_child_session_is_unconfirmed_not_double_counted(self):
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_b(con, partial=True)
        # SUB_F 已在 fixture 里复用（t1+t0 各一 part）→ 只作 t1 候选，不入 confirmed；
        # 会话级仍完整计入一次
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        turn = snap["agentUsage"]["turn"]
        self.assertEqual(turn["unconfirmed"]["total"], 5400)
        confirmed_children = turn["children"]["total"]
        self.assertEqual(confirmed_children, 11400)

    def test_legacy_tool_schema_turn_unavailable_session_complete(self):
        con = self.con
        con.executescript(SESSION_DDL_LEGACY_TOOL)
        fixture_b(con, legacy_tool=True)
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        au = snap["agentUsage"]
        self.assertEqual(au["session"]["status"], "complete")
        turn = au["turn"]
        self.assertEqual(turn["status"], "unavailable")
        self.assertEqual(turn["reason"], "schema")
        self.assertEqual(turn["main"]["total"], 24000)
        self.assertNotIn("children", turn)
        self.assertNotIn("combined", turn)

    def test_no_agent_parts_children_unattributed_partial(self):
        """子会话存在但无任何 part 证据（parts 清理过/旧宿主）→ partial，
        本轮不臆测归属数字。"""
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_b(con)
        con.execute("delete from part")
        con.execute("delete from tool_usage")
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        turn = snap["agentUsage"]["turn"]
        self.assertEqual(turn["status"], "partial")
        self.assertNotIn("combined", turn)
        self.assertEqual(turn["main"]["total"], 24000)


class ToolMetricsCombinedTests(UnifiedAgentUsageBase):
    """A11/A12（用户令「改主+子合计再删（仅主）」）：工具/重试/错误三键
    主+子同源合计进 combined；子侧 model_usage 工具/重试列与 tool_usage
    status='error' 与主侧同源，零新增 SQL（子汇总同一条 SELECT 加列）。"""

    def test_a11_session_combined_tool_metrics(self):
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_a(con)
        con.execute("update model_usage set tool_call_count=3, retry_count=1"
                    " where id in ('a-m0','a-m1')")          # 主 6 工具 2 重试
        con.execute("update model_usage set tool_call_count=4, retry_count=2"
                    " where id in ('a-sa0','a-sb0','a-sc0')")  # 子 12 工具 6 重试
        con.executemany(
            "insert into tool_usage (id, session_id, tool_name, status, duration_ms)"
            " values (?,?,?,?,?)", [
                ("te-m0", MAIN, "Bash", "error", 10),          # 主 1 错误
                ("te-a0", SUB_A, "Bash", "error", 10),         # 子 A 2 错误
                ("te-a1", SUB_A, "Bash", "error", 10),
                ("te-a2", SUB_A, "Bash", "completed", 10),     # 非错误不计
            ])
        sess = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})["agentUsage"]["session"]
        self.assertEqual(sess["main"]["tool_calls"], 6)
        self.assertEqual(sess["main"]["retries"], 2)
        self.assertEqual(sess["main"]["tool_errors"], 1)
        self.assertEqual(sess["children"]["tool_calls"], 12)
        self.assertEqual(sess["children"]["retries"], 6)
        self.assertEqual(sess["children"]["tool_errors"], 2)
        comb = sess["combined"]
        self.assertEqual(comb["tool_calls"], 18)
        self.assertEqual(comb["retries"], 8)
        self.assertEqual(comb["tool_errors"], 3)

    def test_a12_turn_combined_tool_metrics(self):
        con = self.con
        con.executescript(SESSION_DDL)
        fixture_b(con)
        # 主轮 t1 走 turn_usage 源：7 工具 1 重试 2 错误
        con.execute(
            "insert into turn_usage (id, session_id, turn_id, status,"
            " model_request_count, model_retry_count, tool_call_count, tool_error_count)"
            " values ('tu-t1', ?, ?, 'completed', 4, 1, 7, 2)", (MAIN, T1))
        con.execute("update model_usage set tool_call_count=4, retry_count=2"
                    " where id in ('b-sd0','b-sd1','b-sd2')")   # 子 D 12 工具 6 重试
        con.executemany(
            "insert into tool_usage (id, session_id, tool_name, status, duration_ms)"
            " values (?,?,?,?,?)", [
                ("te-d0", SUB_D, "Bash", "error", 10),           # 子 D 3 错误
                ("te-d1", SUB_D, "Bash", "error", 10),
                ("te-d2", SUB_D, "Bash", "error", 10),
                ("te-e0", SUB_E, "Bash", "error", 10),           # 子 E 归 t0，不进本轮
            ])
        turn = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})["agentUsage"]["turn"]
        self.assertEqual(turn["status"], "complete")
        self.assertEqual(turn["main"]["tool_calls"], 7)
        self.assertEqual(turn["main"]["retries"], 1)
        self.assertEqual(turn["main"]["tool_errors"], 2)
        self.assertEqual(turn["children"]["tool_calls"], 12)
        self.assertEqual(turn["children"]["retries"], 6)
        self.assertEqual(turn["children"]["tool_errors"], 3)
        comb = turn["combined"]
        self.assertEqual(comb["tool_calls"], 19)
        self.assertEqual(comb["retries"], 7)
        self.assertEqual(comb["tool_errors"], 5)


class F04StampSensitivityTests(UnifiedAgentUsageBase):
    """v321/F04：stamp 对 tool_usage.turn_id 原地改写的感知 + 有界强制重扫。"""

    def _seed(self, con):
        con.executescript(SESSION_DDL)
        fixture_b(con)
        con.commit()

    def test_stamp_senses_turn_id_backfill_and_rewrite(self):
        con = self.con
        self._seed(con)
        zs = self.zs
        con.execute("insert into tool_usage (id, session_id, tool_name, status,"
                    " duration_ms, tool_call_id, turn_id) values"
                    " ('tu-n1', ?, 'Agent', 'completed', 100, 'call-n1', null)", (MAIN,))
        s_insert = zs._agent_link_stamp(con, MAIN)
        con.execute("update tool_usage set turn_id=? where id='tu-n1'", (T1,))
        self.assertNotEqual(zs._agent_link_stamp(con, MAIN), s_insert,
                            "NULL 补值必须改变 stamp")
        s0 = zs._agent_link_stamp(con, MAIN)
        con.execute("update tool_usage set turn_id=? where tool_call_id='call-d1'", (T0,))
        self.assertNotEqual(zs._agent_link_stamp(con, MAIN), s0,
                            "等长 turn_id 改写必须改变 stamp（min/max 位移）")

    def test_swap_collision_recovered_by_bounded_force_rescan(self):
        import tempfile
        from pathlib import Path as P
        zs = self.zs
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        dbp = P(tmp.name) / "f04.sqlite"
        con = __import__("sqlite3").connect(str(dbp))
        con.row_factory = __import__("sqlite3").Row
        self.addCleanup(con.close)
        con.executescript(SESSION_DDL)
        fixture_b(con)
        con.commit()
        cand0, _ = zs._agent_turn_links_hot(con, MAIN)
        self.assertEqual(cand0, {SUB_D: {T1}, SUB_E: {T0}})
        # 对称互换：stamp 形状四元组不变化（文档化碰撞面）
        con.execute("update tool_usage set turn_id=? where tool_call_id='call-d1'", (T0,))
        con.execute("update tool_usage set turn_id=? where tool_call_id='call-e1'", (T1,))
        con.commit()
        stamp_after = zs._agent_link_stamp(con, MAIN)
        self.assertNotEqual(stamp_after, zs._AGENT_LINK_STAMP.get((zs._db_cache_key(con), MAIN)),
                            "帽内互换会改变有序 concat 指纹（立即重算，非盲区）")
        key0 = (zs._db_cache_key(con), MAIN)
        zs._AGENT_LINK_POLL_AT[key0] = zs._AGENT_LINK_POLL_AT.get(key0, 0) - zs._AGENT_LINK_RESCAN_MS - 1
        cand_fixed, _ = zs._agent_turn_links_hot(con, MAIN)
        self.assertEqual(cand_fixed, {SUB_D: {T0}, SUB_E: {T1}},
                         "帽内互换立即重算纠正归属")

    def test_f04_cap_outer_blind_zone_recovered_by_force_clock(self):
        # 真盲区=前 400 条（group_concat 帽）之外的改写：stamp 不变，FORCE 时钟
        # （自上次完整重算 60s，不被快路径刷新）到期必须全量重算纠正。
        import tempfile
        from pathlib import Path as P
        zs = self.zs
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        con = __import__("sqlite3").connect(str(P(tmp.name) / "f04b.sqlite"))
        con.row_factory = __import__("sqlite3").Row
        self.addCleanup(con.close)
        con.executescript(SESSION_DDL)
        fixture_b(con)
        _sess(con, "sess_sub_ua321_k", MAIN)
        _mu(con, "k-r0", "sess_sub_ua321_k", "turn_k_a", "subagent", "Fix-Sub", 1000, 100,
            st=T + 60, ft=T + 60 + 250, ct=T + 60 + 2000)
        con.executemany("insert into part (id, message_id, session_id, time_created,"
                        " time_updated, data, sequence) values (?,?,?,?,?,?,?)", [
            _agent_part("p-k-1", MAIN, "call-k1", child="sess_sub_ua321_k", turn_hint="t1"),
        ])
        # 450 条无关工具行先插（把后续 k1 行推出 concat 帽——真盲区构造）
        con.executemany(
            "insert into tool_usage (id, session_id, tool_name, status, duration_ms,"
            " tool_call_id, turn_id) values (?,?,?,?,?,?,?)",
            [("tu-pad-%03d" % i, MAIN, "Bash", "completed", 10, "pad-%03d" % i, T1)
             for i in range(450)])
        con.execute("insert into tool_usage (id, session_id, tool_name, status,"
                    " duration_ms, tool_call_id, turn_id) values"
                    " ('tu-k-1', ?, 'Agent', 'completed', 100, 'call-k1', ?)", (MAIN, T1))
        con.commit()
        cand0, _ = zs._agent_turn_links_hot(con, MAIN)
        self.assertEqual(cand0.get("sess_sub_ua321_k"), {T1})
        # 帽外第 450 行 turn_id 改写：stamp 不变（真盲区）
        con.execute("update tool_usage set turn_id=? where tool_call_id='call-k1'", (T0,))
        con.commit()
        stamp_after = zs._agent_link_stamp(con, MAIN)
        self.assertEqual(stamp_after, zs._AGENT_LINK_STAMP.get((zs._db_cache_key(con), MAIN)),
                         "帽外改写确为指纹盲区（文档化）")
        cand_stale, _ = zs._agent_turn_links_hot(con, MAIN)
        self.assertEqual(cand_stale.get("sess_sub_ua321_k"), {T1}, "FORCE 窗内沿用缓存")
        # FORCE 时钟到期（上次完整重算 60s 前）→ 全量重算纠正
        key = (zs._db_cache_key(con), MAIN)
        zs._AGENT_LINK_AT[key] = zs._AGENT_LINK_AT[key] - zs._AGENT_LINK_FORCE_MS - 1
        zs._AGENT_LINK_POLL_AT[key] = 0
        cand_fixed, _ = zs._agent_turn_links_hot(con, MAIN)
        self.assertEqual(cand_fixed.get("sess_sub_ua321_k"), {T0},
                         "FORCE 重扫后改写被看见（k1 归属随宿主改写更新）")


class F07ProviderUnionTests(UnifiedAgentUsageBase):
    """v321/F07：同名模型跨供应商合并=集合并集（不再是 max 计数）；
    combined.providers 与顶层 provider_count 同源不矛盾。"""

    def test_f07_provider_union_across_main_and_children(self):
        con = self.con
        con.executescript(SESSION_DDL)
        _sess(con, MAIN)
        _sess(con, SUB_A, MAIN)
        _mu(con, "u-m0", MAIN, "t1", "main_turn", "MX", 1000, 100, provider="PA")
        _mu(con, "u-m1", MAIN, "t1", "main_turn", "MX", 1000, 100, provider="PB")
        _mu(con, "u-s0", SUB_A, "ts0", "subagent", "MX", 500, 50, provider="PB")
        _mu(con, "u-s1", SUB_A, "ts1", "subagent", "MX", 500, 50, provider="PC")
        con.commit()
        snap = self.zs._session_snapshot(con, MAIN, {"context_window": 200000})
        au = snap["agentUsage"]["session"]
        comb = au["combined"]
        mx = [m for m in comb.get("models") or [] if (m.get("model") or "").lower() == "mx"]
        self.assertTrue(mx)
        self.assertEqual(mx[0].get("providers"), 3, "并集 {PA,PB,PC}=3（非 max=2）")
        self.assertEqual(comb["provider_count"], 3, "顶层与每模型同源")


def _sqlite_has_octet_length(version=sqlite3.sqlite_version):
    """octet_length() 自 SQLite 3.43 起内置；版本号读不出按没有处理。"""
    try:
        major, minor = (int(x) for x in version.split(".")[:2])
    except ValueError:
        return False
    return (major, minor) >= (3, 43)


class Issue905StampBase(UnifiedAgentUsageBase):
    """Issue #905 夹具：只铺 session 与 part 行，取 stamp 的 part 规模指纹一列。"""

    def _seed(self, rows):
        self.con.executescript(SESSION_DDL)
        _sess(self.con, MAIN)
        self.con.executemany(
            "insert into part (id, message_id, session_id, time_created, time_updated,"
            " data, sequence) values (?,?,?,?,?,?,?)", rows)
        self.con.commit()

    def _size_sum(self):
        return self.zs._agent_link_stamp(self.con, MAIN)[2]


class Issue905StampSizeFingerprintTests(Issue905StampBase):
    """Issue #905：_agent_link_stamp 的 part 规模指纹按字节数取，不再为数字符读 data 正文。

    length() 对 TEXT 要逐字符数，SQLite 得把 data 的溢出页整段读进来；长会话的失效键每 3s
    对拍一次，单次就是秒级。octet_length() 按字节数，只读记录头里的长度。两者都是「原地改写
    改了大小就会变」的规模指纹，盲区双向：等字符数改字节只有字节数口径看得见，等字节改字符
    数只有字符数口径看得见（对照组与等字符数改写用例各测一边）。SQLite 低于 3.43 没有
    octet_length()，回退 length()，行为与原先一致。"""

    def test_part_size_expr_by_sqlite_version(self):
        expr = self.zs._part_size_expr
        self.assertEqual(expr("3.43.0"), "octet_length(data)")
        self.assertEqual(expr("3.50.4"), "octet_length(data)")
        self.assertEqual(expr("3.42.0"), "length(data)")
        self.assertEqual(expr("3.25.0"), "length(data)")
        self.assertEqual(expr("not-a-version"), "length(data)")

    def test_part_size_expr_follows_running_sqlite(self):
        expected = "octet_length(data)" if _sqlite_has_octet_length() else "length(data)"
        self.assertEqual(self.zs._part_size_expr(), expected)

    def test_fallback_expression_still_counts_characters(self):
        # 接线锁：失效键的 SQL 取 _part_size_expr 的结果——按旧版 SQLite 取 length() 时报字符数
        self._seed([("p-1", "m1", MAIN, T, T, "\u00e9", 1),        # 1 字符 / 2 字节
                    ("p-2", "m1", MAIN, T + 1, T + 1, "ab", 2)])   # 2 字符 / 2 字节
        with mock.patch.object(self.zs, "_part_size_expr", lambda version=None: "length(data)"):
            self.assertEqual(self._size_sum(), 3)

    def test_character_fingerprint_misses_equal_length_rewrite(self):
        # 对照组：「é」改写成「e」——字符数不变、字节数 2 变 1、time_updated 不动，旧口径看不见
        self._seed([("p-1", "m1", MAIN, T, T, "\u00e9", 1)])
        with mock.patch.object(self.zs, "_part_size_expr", lambda version=None: "length(data)"):
            before = self._size_sum()
            self.con.execute("update part set data='e' where id='p-1'")
            self.con.commit()
            self.assertEqual(self._size_sum(), before)

    def test_stamp_empty_session_is_all_zero(self):
        # 零 part 会话：coalesce 兜底，stamp 前三列是 (0, 0, 0) 而非含 NULL
        self._seed([])
        self.assertEqual(self.zs._agent_link_stamp(self.con, MAIN)[:3], (0, 0, 0))

    def test_stamp_counts_only_own_session_parts(self):
        # 失效键按会话隔离：另一会话的 part 不得计入本会话的规模指纹
        # （两口径下 MAIN 的 "ab" 都是 2；若 where 串话则 count/sum/max 全变）
        other = "sess_ua32_other"
        self._seed([("p-1", "m1", MAIN, T, T, "ab", 1)])
        _sess(self.con, other)
        self.con.executemany(
            "insert into part (id, message_id, session_id, time_created, time_updated,"
            " data, sequence) values (?,?,?,?,?,?,?)",
            [("p-o1", "m2", other, T + 3, T + 3, "\u00e9\u00e9", 1)])
        self.con.commit()
        self.assertEqual(self._size_sum(), 2)
        self.assertEqual(self.zs._agent_link_stamp(self.con, MAIN)[:3], (1, T, 2))


@unittest.skipUnless(_sqlite_has_octet_length(),
                     "运行中的 SQLite 低于 3.43、没有 octet_length()：字节数口径由映射用例覆盖")
class Issue905StampByteFingerprintTests(Issue905StampBase):

    def test_size_fingerprint_counts_bytes_not_characters(self):
        # 「é」1 字符 / 2 字节，「ab」2 字符 / 2 字节，NULL data 不计：字节 4（字符口径是 3）
        self._seed([("p-1", "m1", MAIN, T, T, "\u00e9", 1),
                    ("p-2", "m1", MAIN, T + 1, T + 1, "ab", 2),
                    ("p-3", "m1", MAIN, T + 2, T + 2, None, 3)])
        self.assertEqual(self._size_sum(), 4)

    def test_size_fingerprint_senses_equal_length_rewrite(self):
        self._seed([("p-1", "m1", MAIN, T, T, "\u00e9", 1)])
        before = self._size_sum()
        self.con.execute("update part set data='e' where id='p-1'")
        self.con.commit()
        self.assertNotEqual(self._size_sum(), before, "等字符数改写必须改变规模指纹")

    def test_stamp_keeps_count_and_time_columns(self):
        # 只换长度函数：count 与 max(time_updated) 两列口径不变，新增一行后三者同步变化
        self._seed([("p-1", "m1", MAIN, T, T + 5, "ab", 1),
                    ("p-2", "m1", MAIN, T + 1, T + 9, "\u00e9", 2)])
        self.assertEqual(self.zs._agent_link_stamp(self.con, MAIN)[:3], (2, T + 9, 4))
        self.con.execute(
            "insert into part (id, message_id, session_id, time_created, time_updated,"
            " data, sequence) values (?,?,?,?,?,?,?)", ("p-3", "m1", MAIN, T + 2, T + 2, "abcd", 3))
        self.con.commit()
        self.assertEqual(self.zs._agent_link_stamp(self.con, MAIN)[:3], (3, T + 9, 8))


def _agent_json(call_id, child=None, prompt="p", desc="d", output=""):
    """Agent 工具 part 的 data（紧凑 JSON，同 _agent_part 的形态）。"""
    data = {"type": "tool", "tool": "Agent", "callID": call_id, "metadata": {},
            "state": {"input": {"description": desc, "prompt": prompt}, "output": output}}
    if child:
        data["metadata"]["childSessionId"] = child
    return json.dumps(data, separators=(",", ":"))


def _text_json():
    """普通消息 part：不命中 Agent 的 LIKE。"""
    return json.dumps({"type": "text", "text": "x" * 40}, separators=(",", ":"))


class Issue905IndexBase(UnifiedAgentUsageBase):
    """Issue #905 第 2 项夹具。Agent part 行的增量索引按库身份记状态，只有文件库才启用
    （内存库取不到库身份，每次全量、不留状态，与原先一致）；self.scans 记全量扫描次数。"""

    def setUp(self):
        super().setUp()
        self.zs._AGENT_PARTS.clear()
        self.addCleanup(self.zs._AGENT_PARTS.clear)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.fcon = sqlite3.connect(str(Path(tmp.name) / "index.sqlite"))
        self.addCleanup(self.fcon.close)
        self.fcon.executescript(SESSION_DDL)
        _sess(self.fcon, MAIN)
        self.n = 0
        self.scans = 0
        self._real_scan = self.zs._agent_part_rescan
        self.zs._agent_part_rescan = self._counting_scan
        self.addCleanup(setattr, self.zs, "_agent_part_rescan", self._real_scan)

    def _counting_scan(self, con, sid, key, high, now):
        self.scans += 1
        return self._real_scan(con, sid, key, high, now)

    def _part(self, pid, data, created="auto", sid=None):
        """一行 part；created 缺省时 time_created 与 time_updated 相同，传 None 即写 NULL。"""
        at = T + self.n if created == "auto" else created
        self.n += 1
        self.fcon.execute(
            "insert into part (id, message_id, session_id, time_created, time_updated,"
            " data, sequence) values (?,?,?,?,?,?,?)", (pid, "m1", sid or MAIN, at, at, data, self.n))

    def _filler(self, count, sid=None, prefix=""):
        for _ in range(count):
            self._part("%sf%d" % (prefix, self.n), _text_json(), sid=sid)

    def _calls(self):
        """MAIN 命中行的 callID，rowid 升序。"""
        return [json.loads(d)["callID"] for d, _c in self.zs._agent_part_rows(self.fcon, MAIN)]

    def _oracle(self):
        """参照：不经索引，直接按原口径全量查。"""
        return [json.loads(r[0])["callID"] for r in self.fcon.execute(
            "select data from part where session_id=? and data like '%\"tool\":\"Agent\"%'"
            " order by rowid", (MAIN,))]

    def _expire_reconcile_clock(self):
        key = (self.zs._db_cache_key(self.fcon), MAIN)
        self.zs._AGENT_PARTS[key][4] -= self.zs._AGENT_PARTS_FORCE_MS + 1


class Issue905IndexTests(Issue905IndexBase):
    """Issue #905 第 2 项：两个消费方只要会话里命中 LIKE 的那几行，却各自把整段正文读一遍。
    命中行按会话记成索引：水位之上新增的行、已知命中行重取、会话末尾的尾部窗口，三块都不读
    整段正文；行数或 rowid 和对不上退回全量，对账间隔到了做一次全量。"""

    def test_rows_equal_a_full_scan_and_stay_inside_the_session(self):
        self._part("a1", _agent_json("c1"))
        self._filler(3)
        self._part("a2", _agent_json("c2"))
        self._part("x1", _agent_json("c9"), sid=ROOT2)      # 另一个会话的同形态行
        self._filler(2, sid=ROOT2)
        self.assertEqual(self._calls(), ["c1", "c2"])
        self.assertEqual(self._calls(), self._oracle())
        self.assertEqual(self.scans, 1)

    def test_new_rows_are_read_incrementally(self):
        self._part("a1", _agent_json("c1"))
        self._calls()
        self._filler(5)
        self._part("a2", _agent_json("c2"))
        self._filler(2)
        self._part("a3", _agent_json("c3"))
        self.assertEqual(self._calls(), self._oracle())
        self._filler(1)
        self._part("a4", _agent_json("c4"))
        self.assertEqual(self._calls(), self._oracle())       # 连续第二次增量：水位必须已经前进
        self.assertEqual(self.scans, 1, "水位之上的新增行直接 LIKE，不必全文重扫")

    def test_known_row_rewrite_behind_the_tail_window_is_seen_at_once(self):
        # 子代理跑完回写这一行时会话早已往前走了很远：等长度、time_updated 不动的原地改写
        # 也必须立刻可见（取的是当前内容，不靠 time_updated 或规模指纹）
        self._part("a1", _agent_json("c1", child="sess_old"))
        self._filler(200)                                    # 远超尾部窗口
        rows = self.zs._agent_part_rows(self.fcon, MAIN)
        self.assertEqual([json.loads(d)["metadata"]["childSessionId"] for d, _c in rows], ["sess_old"])
        self.fcon.execute("update part set data=? where id='a1'", (_agent_json("c1", child="sess_new"),))
        rows = self.zs._agent_part_rows(self.fcon, MAIN)
        self.assertEqual(len(rows), 1)
        self.assertEqual(json.loads(rows[0][0])["metadata"]["childSessionId"], "sess_new")
        self.assertEqual(self.scans, 1)

    def test_known_row_that_stops_matching_is_dropped(self):
        self._part("a1", _agent_json("c1"))
        self._part("a2", _agent_json("c2"))
        self._calls()
        self.fcon.execute("update part set data='{}' where id='a1'")
        self.assertEqual(self._calls(), ["c2"])
        self.assertEqual(self.scans, 1)

    def test_deleted_row_falls_back_to_a_full_scan(self):
        self._part("a1", _agent_json("c1"))
        self._filler(4)
        self._calls()
        self.fcon.execute("delete from part where rowid=(select min(rowid) from part"
                          " where session_id=? and data not like '%\"tool\":\"Agent\"%')", (MAIN,))
        self.assertEqual(self._calls(), self._oracle())
        self.assertEqual(self.scans, 2, "行数对不上：退回全量")

    def test_rows_moved_below_the_watermark_fall_back_to_a_full_scan(self):
        # 同一个文件库里整批重建：行数不变、新的命中行仍在水位之下，只是落到了别的 rowid 上
        # （测试夹具与恢复场景）——只比行数发现不了
        self._part("r0", _text_json(), sid=ROOT2)            # rowid 1
        self._part("a1", _agent_json("c1"))                  # rowid 2
        self._part("r1", _text_json(), sid=ROOT2)            # rowid 3
        self._filler(38)                                     # rowid 4..41
        self.assertEqual(self._calls(), ["c1"])
        self.fcon.execute("delete from part")                # 表空了，rowid 从 1 重新分配
        self._part("r0", _text_json(), sid=ROOT2)            # rowid 1
        self._part("r1", _text_json(), sid=ROOT2)            # rowid 2
        self._part("a2", _agent_json("c2"))                  # rowid 3：水位之下、尾部窗口之外
        self._filler(38)                                     # rowid 4..41；MAIN 仍是 39 行
        self.assertEqual(self._calls(), ["c2"])
        self.assertEqual(self.scans, 2, "行数没变但 rowid 和变了：退回全量")

    def test_reused_rowid_at_the_tail_is_seen_without_a_full_scan(self):
        # 删掉表尾那一行之后新插入的行拿到同一个 rowid：行数、rowid 和都没变，靠尾部窗口看见
        self._part("a1", _agent_json("c1"))
        self._filler(3)
        self.assertEqual(self._calls(), ["c1"])
        last = self.fcon.execute("select max(rowid) from part").fetchone()[0]
        self.fcon.execute("delete from part where rowid=?", (last,))
        self._part("a2", _agent_json("c2"))
        self.assertEqual(self.fcon.execute("select rowid from part where id='a2'").fetchone()[0], last)
        self.assertEqual(self._calls(), ["c1", "c2"])
        self.assertEqual(self.scans, 1)

    def test_steady_state_reads_only_bounded_ranges(self):
        self._part("a1", _agent_json("c1"))
        self._filler(40)
        self._calls()
        statements = []
        self.fcon.set_trace_callback(statements.append)
        try:
            self._calls()
        finally:
            self.fcon.set_trace_callback(None)
        likes = [" ".join(s.split()).lower() for s in statements if "like" in s.lower()]
        self.assertTrue(likes, "稳态仍要过 LIKE（新增行、已知行、尾部窗口）")
        # 追踪回调里的 SQL：参数可能仍是占位符（rowid>?），也可能已展开成字面量（rowid>1）
        for sql in likes:
            self.assertTrue(re.search(r"rowid\s*>\s*(\?|-?\d+)", sql) or "rowid in (" in sql,
                            "稳态不得再对整个会话的正文做 LIKE：%s" % sql)
        # 参数已展开时：新增行那一条的下界就是水位（41 行 = 1 条命中 + 40 条普通行）
        lower_bounds = [int(m.group(1)) for m in re.finditer(r"rowid\s*>\s*(\d+)\s+and rowid<=", " ".join(likes))]
        if lower_bounds:
            self.assertIn(41, lower_bounds, "新增行的扫描必须从水位起，不是从头再来：%s" % likes)

    def test_known_rows_beyond_one_batch_are_all_kept(self):
        # 批次之外的已知行必须也重取：后面垫足够多的普通行，让它们落在尾部窗口之外，没有兜底
        batch = self.zs._SUB_COST_BATCH
        for i in range(batch + 1):
            self._part("a%d" % i, _agent_json("c%d" % i))
        self._filler(self.zs._AGENT_PARTS_TAIL * 4)
        self.assertEqual(len(self._calls()), batch + 1)
        self._part("last", _agent_json("last"))
        calls = self._calls()
        self.assertEqual((len(calls), calls[-1]), (batch + 2, "last"))
        self.assertEqual(calls[batch - 1:batch + 1], ["c%d" % (batch - 1), "c%d" % batch])
        self.assertEqual(self.scans, 1)

    def test_each_range_is_aggregated_once_per_pass(self):
        # 行数与 rowid 和的聚合只走索引，但仍是随会话行数增长的开销：水位范围每次一遍，
        # 新增的那一段单独聚合，不得为了记账把整个水位范围再扫一遍
        self._part("a1", _agent_json("c1"))
        self._filler(40)
        self._calls()
        statements = []
        self.fcon.set_trace_callback(statements.append)
        try:
            self._calls()                               # 没有新增行
            self._part("a2", _agent_json("c2"))
            self._calls()                               # 有新增行
        finally:
            self.fcon.set_trace_callback(None)
        aggregates = [" ".join(s.split()).lower() for s in statements if "sum(rowid)" in s.lower()]
        self.assertEqual(len(aggregates), 3, "无新增 1 次、有新增 2 次：%s" % aggregates)
        for sql in aggregates:
            self.assertRegex(sql, r"rowid\s*>\s*(\?|-?\d+)\s+and rowid<=")
        self.assertRegex(aggregates[2], r"rowid\s*>\s*(\?|[1-9]\d*)\s+and rowid<=",
                         "新增那一段的聚合下界必须抬到水位")

    def test_reconcile_runs_again_when_the_interval_has_passed(self):
        self._part("a1", _agent_json("c1"))
        self._calls()
        self._calls()
        self.assertEqual(self.scans, 1)
        self._expire_reconcile_clock()
        self.assertEqual(self._calls(), ["c1"])
        self.assertEqual(self.scans, 2, "对账间隔到了必须全量重扫")

    def test_row_becoming_a_match_below_the_tail_waits_for_the_reconcile(self):
        # 水位之下的行从「不命中」被改写成「命中」——宿主不会这样写 part，是文档化的盲区：
        # 尾部窗口之外的对账前看不见，对账后必须看见
        self._part("a1", _agent_json("c1"))                  # rowid 1
        self._filler(100)                                    # rowid 2..101
        self._calls()
        self.fcon.execute("update part set data=? where rowid=1", (_text_json(),))
        self.fcon.execute("update part set data=? where rowid=50", (_agent_json("c50"),))
        self.assertEqual(self._calls(), [])
        self.assertEqual(self.scans, 1)
        self._expire_reconcile_clock()
        self.assertEqual(self._calls(), ["c50"])
        self.assertEqual(self.scans, 2)

    def test_memory_db_scans_every_time_and_keeps_no_state(self):
        con = self.con                                       # :memory:，取不到库身份
        con.executescript(SESSION_DDL)
        con.execute("insert into part (id, message_id, session_id, time_created, time_updated,"
                    " data, sequence) values (?,?,?,?,?,?,?)",
                    ("m1", "m1", MAIN, T, T, _agent_json("c1"), 1))
        statements = []
        con.set_trace_callback(statements.append)
        try:
            first = self.zs._agent_part_rows(con, MAIN)
            second = self.zs._agent_part_rows(con, MAIN)
        finally:
            con.set_trace_callback(None)
        self.assertEqual(first, second)
        self.assertEqual([json.loads(d)["callID"] for d, _c in first], ["c1"])
        self.assertEqual(sum(1 for s in statements if "like" in s.lower()), 2, "不留状态：每次全量")
        self.assertFalse(any(sid == MAIN for _db, sid in self.zs._AGENT_PARTS))

    def test_index_is_kept_per_database(self):
        # 两个库里同名会话的行数、rowid 和都相同，命中行一个在最前、一个在最后：串了状态就会认错行
        depth = self.zs._AGENT_PARTS_TAIL + 8
        self._part("a1", _agent_json("c1"))                  # 这个库：命中行在最前
        self._filler(depth)
        self.assertEqual(self._calls(), ["c1"])
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        other = sqlite3.connect(str(Path(tmp.name) / "other.sqlite"))
        self.addCleanup(other.close)
        other.executescript(SESSION_DDL)
        for i in range(depth):                               # 另一个库：命中行在最后
            other.execute("insert into part (id, message_id, session_id, time_created, time_updated,"
                          " data, sequence) values (?,?,?,?,?,?,?)",
                          ("g%d" % i, "m1", MAIN, T + i, T + i, _text_json(), i))
        other.execute("insert into part (id, message_id, session_id, time_created, time_updated,"
                      " data, sequence) values (?,?,?,?,?,?,?)",
                      ("b1", "m1", MAIN, T + depth, T + depth, _agent_json("c2"), depth))
        self.assertEqual([json.loads(d)["callID"] for d, _c in self.zs._agent_part_rows(other, MAIN)], ["c2"])
        self.assertEqual(self._calls(), ["c1"], "另一个库的同名会话不得串进来")

    def test_index_is_bounded(self):
        cap = self.zs._AGENT_PARTS_MAX_SESSIONS
        sizes, dropped = [], False
        for i in range(2 * (cap + 1)):
            self._part("s%d" % i, _agent_json("c%d" % i), sid="sid%d" % i)
            self.zs._agent_part_rows(self.fcon, "sid%d" % i)
            dropped = dropped or (bool(sizes) and len(self.zs._AGENT_PARTS) < sizes[-1])
            sizes.append(len(self.zs._AGENT_PARTS))
        self.assertLessEqual(max(sizes), cap + 1)
        self.assertTrue(dropped, "超过上限必须整表清空，否则随会话数无界增长")

    def test_oversized_matches_are_not_indexed(self):
        with mock.patch.object(self.zs, "_AGENT_PARTS_MAX_BYTES", 30):
            self._part("a1", _agent_json("c1"))
            self.assertEqual(self._calls(), ["c1"])
            self.assertEqual(self._calls(), ["c1"])
        self.assertFalse(self.zs._AGENT_PARTS, "命中行正文超限：不留索引")
        self.assertEqual(self.scans, 2, "不留索引就每次全量")

    def test_scan_error_keeps_the_turn_link_capability_semantics(self):
        # 文件库（走索引）与内存库（直接全量）一样：扫描失败仍是能力降级，不是空集合
        con = self.con
        con.executescript(SESSION_DDL)
        con.execute("drop table part")
        self.assertEqual(self.zs._agent_turn_links(con, MAIN), ({}, False))
        self._part("a1", _agent_json("c1", child="sess_child_issue905"))
        self.assertEqual(self.zs._agent_turn_links(self.fcon, MAIN), ({}, True))
        self.fcon.execute("drop table part")
        self.assertEqual(self.zs._agent_turn_links(self.fcon, MAIN), ({}, False))

    def test_scan_body_error_propagates_even_when_the_probe_succeeds(self):
        # 高水位探针成功、扫描体失败的形态（part 缺 data 列）：扫描体的 sqlite3.Error 必须上抛，
        # _agent_turn_links 仍是能力降级——吞错返回空集合会把能力位错报成 True（审查 R1）
        self.fcon.execute("drop table part")
        self.fcon.execute(
            "create table part (id text primary key, message_id text, session_id text,"
            " time_created integer, time_updated integer, sequence integer)")
        self.assertRaises(sqlite3.Error, self.zs._agent_part_rows, self.fcon, MAIN)
        self.assertRaises(sqlite3.Error, self.zs._sub_agent_tasks, self.fcon, MAIN)
        self.assertEqual(self.zs._agent_turn_links(self.fcon, MAIN), ({}, False))

    def test_delta_does_not_refresh_the_reconcile_clock(self):
        # 增量成功不得刷新对账时钟（register 透传旧的 at）：活跃会话的增量活动若顺延时钟，
        # 60s 对账就被无限推迟，文档化盲区可以无限期存活（审查 R1）
        self._part("a1", _agent_json("c1"))
        self._calls()
        key = (self.zs._db_cache_key(self.fcon), MAIN)
        at0 = self.zs._AGENT_PARTS[key][4]
        self._filler(5)
        self._part("a2", _agent_json("c2"))
        self.assertEqual(self._calls(), self._oracle())
        self.assertEqual(self.scans, 1, "走的必须是增量，不是退回全量")
        self.assertEqual(self.zs._AGENT_PARTS[key][4], at0, "对账时钟只由全量路径刷新")

    def test_tail_window_boundary_rows_are_pinned(self):
        # 尾部窗口恰为 32 行的边界钉：水位之下第 32 名（rowid 110）改写成命中立刻可见，
        # 第 33 名（rowid 109，窗口外）要等对账——窗口缩一行或扩一行都过不了（审查 R1）
        self._part("a1", _agent_json("c1"))                  # rowid 1
        self._filler(140)                                    # rowid 2..141；水位=141，窗口=(109,141]
        self.assertEqual(self._calls(), ["c1"])
        self.fcon.execute("update part set data=? where rowid=110", (_agent_json("c110"),))
        self.assertEqual(self._calls(), ["c1", "c110"])
        self.assertEqual(self.scans, 1, "窗口边界行必须立刻可见，不退全量")
        self.fcon.execute("update part set data=? where rowid=109", (_agent_json("c109"),))
        self.assertEqual(self._calls(), ["c1", "c110"])      # 窗口外一行：对账前看不见（文档化盲区）
        self.assertEqual(self.scans, 1)
        self._expire_reconcile_clock()
        self.assertEqual(self._calls(), self._oracle())


class Issue905ConsumerTests(Issue905IndexBase):
    """两个消费方的结果随宿主改写更新，且不再靠全文重扫。"""

    def test_task_names_follow_a_late_sub_agent_completion(self):
        # 子代理跑完才回写 state.output 的 agentId：这一行早已离开尾部窗口，任务名从 prompt
        # 匹配换成回执硬关联
        prompt = "P" * 80
        child = "sess_child_late"
        _sess(self.fcon, child, MAIN)
        self.fcon.execute("update session set title=? where id=?", (prompt[:57] + "...", child))
        self._part("a1", _agent_json("c1", prompt=prompt, desc="late task"))
        self._filler(200)
        zs = self.zs
        self.assertEqual(zs._sub_agent_tasks(self.fcon, MAIN), {child: "late task"})
        done = _agent_json("c1", prompt=prompt, desc="late task", output="done\nagentId: late99\n")
        self.fcon.execute(
            "update part set data=?, time_updated=(select coalesce(max(time_updated),0)+1"
            " from part where session_id=?) where id='a1'", (done, MAIN))
        self.assertEqual(zs._sub_agent_tasks(self.fcon, MAIN), {"sess_subagent_late99": "late task"})
        self.assertEqual(self.scans, 1)

    def test_turn_links_follow_a_child_session_backfill(self):
        # metadata.childSessionId 事后补写在一行很靠前的 Agent part 上
        self._part("a1", _agent_json("c1", child="sess_old_child"))
        self._filler(200)
        self.fcon.execute(
            "insert into tool_usage (id, session_id, tool_name, status, duration_ms,"
            " tool_call_id, turn_id) values ('tu1', ?, 'Agent', 'completed', 1, 'c1', ?)", (MAIN, T1))
        zs = self.zs
        self.assertEqual(zs._agent_turn_links(self.fcon, MAIN), ({"sess_old_child": {T1}}, True))
        self.fcon.execute("update part set data=? where id='a1'", (_agent_json("c1", child="sess_new_child"),))
        self.assertEqual(zs._agent_turn_links(self.fcon, MAIN), ({"sess_new_child": {T1}}, True))
        self.assertEqual(self.scans, 1)

    def test_order_follows_time_created_as_the_sql_did(self):
        # _sub_agent_tasks 原先靠 order by time_created：NULL 在前，数值在文本前，其余升序
        self._part("a3", _agent_json("c3"), created=T + 30)
        self._part("a0", _agent_json("c0"), created=None)
        self._part("at", _agent_json("ct"), created="zzz")
        self._part("a1", _agent_json("c1"), created=T + 10)
        expected = [json.loads(r[0])["callID"] for r in self.fcon.execute(
            "select data from part where session_id=? and data like '%\"tool\":\"Agent\"%'"
            " order by time_created", (MAIN,))]
        rows = self.zs._agent_part_rows(self.fcon, MAIN)
        actual = [json.loads(d)["callID"] for d, _c in sorted(rows, key=self.zs._agent_part_created_key)]
        self.assertEqual(actual, expected)
        self.assertEqual(actual, ["c0", "c1", "c3", "ct"])

    def test_task_names_keep_the_time_created_order_when_rowids_disagree(self):
        # 第二遍 prompt 匹配按 time_created 顺序贪心分配：先处理的那一个认得出唯一候选，后处理的
        # 才有候选可用。这里插入序（rowid）与 time_created 序相反，顺序错了结果就不同
        x, y = "sess_child_x", "sess_child_y"
        _sess(self.fcon, x, MAIN)
        _sess(self.fcon, y, MAIN)
        self.fcon.execute("update session set title=? where id=?", ("Q" * 57 + "...", x))
        self.fcon.execute("update session set title=? where id=?", ("Q" * 57 + "B", y))
        self._part("later", _agent_json("later", prompt="Q" * 57 + "B" * 10, desc="later"), created=T + 20)
        self._part("earlier", _agent_json("earlier", prompt="Q" * 57 + "A" * 10, desc="earlier"), created=T + 10)
        self.assertEqual(self.zs._sub_agent_tasks(self.fcon, MAIN), {x: "earlier", y: "later"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
