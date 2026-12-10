#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Usage Inspector 3.2 扩展 · 今日/项目/全部项目主+子分区块契约测试（Issue #862，v733）。

口径（specs/stat-inspector-3.md §11.3-ext）：
- 三块的总量恒等既有聚合（今日=全部来源行、项目=主会话+派生会话、全部项目=每请求
  一次）——本层不改变任何总量数字，只拆 main/children 两分区并经同一 reducer 产生
  combined；守恒不变式：combined.total == 既有 total、main.total+children.total == total。
- children = query_source IN ('subagent','workflow_child') 的行（与会话块 C 契约同源）。
- 增量态不可用（内存库无增量/列漂移/降级桩）→ project/all_projects 走
  _full_scope_partitions 全量 SQL 回退，与增量子桶路径逐项相等（issue816
  「增量==全量」不变量）；今日路径为有界直查恒可用（除非 sqlite 错误）。

运行：python3 -B -m unittest discover -s tests -p 'test_scope_agent_usage.py'
"""
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))
import zusage  # noqa: E402

T = 1_000_000_000
MAIN = "sess_scope_main"
SUB = "sess_scope_sub"
OTHER = "sess_scope_other"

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

BASE_TOKENS = 1_000  # 今日窗口锚：本测试可控的「今天」毫秒区间（直接传参，不依赖本地时钟）
DAY_START = T
DAY_END = T + 86_400_000


def _mu(con, rid, sid, qs, inp, out, ct, model="M-A", provider="p1"):
    con.execute(
        "insert into model_usage (id, session_id, turn_id, query_source, status,"
        " model_id, provider_id, started_at, first_token_at, completed_at,"
        " input_tokens, output_tokens, cache_read_input_tokens, computed_total_tokens)"
        " values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (rid, sid, "turn_" + rid, qs, "completed", model, provider,
         ct - 2000, ct - 1000, ct, inp, out, 0, inp + out))


class ScopeAgentUsageTests(unittest.TestCase):
    def setUp(self):
        # 增量态只对文件库建立（内存库 _incr_get 回退 None）：临时文件库走真增量路径
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        con = sqlite3.connect(str(Path(self.tmp.name) / "scope.sqlite"))
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        self.con = con
        con.executescript(SESSION_DDL)
        con.execute(
            "insert into session (id, project_id, slug, directory, title, version,"
            " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
            (MAIN, "p1", "m", "/w", "m", "3.19.0", T, T, None))
        con.execute(
            "insert into session (id, project_id, slug, directory, title, version,"
            " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
            (SUB, "p1", "s", "/w", "s", "3.19.0", T, T, MAIN))
        # 主代理行 ×2（today 3,000 + 全部行同日）+ 子代理行 ×1（2,000）
        _mu(con, "r1", MAIN, "main_turn", 2000, 1000, DAY_START + 100)
        _mu(con, "r2", MAIN, "compact", 800, 200, DAY_START + 200)
        _mu(con, "r3", SUB, "subagent", 1500, 500, DAY_START + 300)
        # 隔离：另一根会话的非今日行（窗口外）——today 不得计入
        _mu(con, "r4", OTHER, "main_turn", 500000, 0, DAY_END + 86_400_000)
        con.execute(
            "insert into session (id, project_id, slug, directory, title, version,"
            " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
            (OTHER, "p2", "o", "/o", "o", "3.19.0", T, T, None))
        con.commit()

    def test_today_partition_conservation_and_split(self):
        au = zusage._scope_agent_usage_scope(
            self.con, "today", base=None, start_ms=DAY_START, end_ms=DAY_END)
        self.assertIsNotNone(au, "今日有界直查恒可用")
        self.assertEqual(au["status"], "complete")
        comb = au["combined"]
        main, children = au["main"], au["children"]
        # 守恒：combined == 既有今日总量（全部来源行：main 3000 + compact 1000 + sub 2000）
        self.assertEqual(comb["total"], 6000)
        self.assertEqual(comb["requests"], 3)
        # 分区互斥且合计=和
        self.assertEqual(main["total"] + children["total"], comb["total"])
        self.assertEqual(main["requests"] + children["requests"], comb["requests"])
        self.assertEqual(children["total"], 2000)      # 子分区=subagent 行
        self.assertEqual(children["requests"], 1)
        self.assertEqual(main["total"], 4000)          # r1+r2（r4 在窗口外不计）
        self.assertEqual(au["childrenSessions"], 1)    # 去重子会话数
        # combined 模型行守恒（Σ模型 total == combined.total）
        self.assertEqual(sum(m["total"] for m in comb.get("models") or []), comb["total"])

    def test_today_excludes_out_of_window_rows(self):
        au = zusage._scope_agent_usage_scope(
            self.con, "today", base=None, start_ms=DAY_START, end_ms=DAY_END)
        # r4（窗口外 500,000）不得进任何分区
        self.assertEqual(au["combined"]["total"], 6000)
        self.assertEqual(au["combined"]["requests"], 3)

    def test_all_projects_partition_via_incremental_buckets(self):
        # 冷建增量态（_ensure_all_projects 全表扫一遍入桶）；生产挂载同传全量桶
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        au = zusage._scope_agent_usage_scope(
            self.con, "all_projects", base={"started": T, "last_at": T + 9000},
            all_agg=st.ap_sess_agg, all_groups=st.ap_sess_groups)
        self.assertIsNotNone(au, "增量态可用时分区必须产出")
        comb = au["combined"]
        # 全部行 4 条（含窗口外 r4）：全量范围每请求一次
        self.assertEqual(comb["total"], 4000 + 2000 + 500000)
        self.assertEqual(comb["requests"], 4)
        self.assertEqual(au["children"]["total"], 2000)
        self.assertEqual(au["main"]["total"], 500000 + 4000)   # r1+r2+窗口外 r4
        self.assertEqual(au["main"]["total"] + au["children"]["total"], comb["total"])
        # 轮数取基座权威值（base.turns 不存在时不伪造）
        self.assertNotIn("turns", comb)   # 轮数不下发（UI 从基座取）

    def test_project_partition_filtered_by_members(self):
        au = zusage._scope_agent_usage_scope(
            self.con, "project", sids=[MAIN, SUB], base={"started": T, "last_at": T + 9000})
        self.assertIsNotNone(au)
        self.assertEqual(au["combined"]["total"], 6000)   # p1 成员=MAIN+SUB（OTHER 不入）
        self.assertEqual(au["children"]["total"], 2000)
        self.assertEqual(au["childrenSessions"], 1)

    def test_incremental_sub_buckets_feed_all_projects_partition(self):
        # 真实增量路径：_session_snapshot 触发冷建后，子桶与直查一致
        snap = zusage._session_snapshot(self.con, MAIN, {"context_window": 200000})
        self.assertIsNotNone(snap)
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        au = zusage._scope_agent_usage_scope(
            self.con, "all_projects", base={"started": T, "last_at": T + 9000},
            all_agg=st.ap_sess_agg, all_groups=st.ap_sess_groups)
        self.assertEqual(au["children"]["total"], 2000)
        self.assertEqual(au["combined"]["total"], 506000)   # 4000+2000+500000

    def test_session_scope_block_unaffected(self):
        # 会话块（v732 路径）不受扩展影响：session.agentUsage.turn 结构原样
        snap = zusage._session_snapshot(self.con, MAIN, {"context_window": 200000})
        au = snap.get("agentUsage") or {}
        self.assertIn("session", au)
        self.assertIn("turn", au)

    def test_project_block_never_stale_in_shared_cache(self):
        # 复审 R2-MAJOR：项目块写进 _PROJ_CACHE 共享基座会让失败/跳过时残留旧数字。
        # 修复=逐行浅拷挂块——失败后行基座与共享缓存都必须无块（legacy），恢复后新块正常。
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}),                 mock.patch.object(zusage, "_remote_setup", return_value=None):
            snap1 = zusage.snapshot(MAIN, serve_con=self.con, include_all_projects=True)
            row1 = [r for r in snap1["recent"] if r.get("sid") == MAIN][0]
            self.assertIn("agentUsage", row1["project"])
            with mock.patch.object(zusage, "_scope_agent_usage_scope", return_value=None):
                snap2 = zusage.snapshot(MAIN, serve_con=self.con, include_all_projects=True)
            row2 = [r for r in snap2["recent"] if r.get("sid") == MAIN][0]
            self.assertNotIn("agentUsage", row2["project"], "失败帧不得残留上一帧的项目块")
            snap3 = zusage.snapshot(MAIN, serve_con=self.con, include_all_projects=True)
            row3 = [r for r in snap3["recent"] if r.get("sid") == MAIN][0]
            self.assertIn("agentUsage", row3["project"], "恢复后新块照常产出")

    def test_today_partition_duration_and_ttft_published(self):
        # 复审 R2-MINOR：今日分支耗时/首字七参原先全 0（把未计算发布成真实 0）
        self.con.execute("update model_usage set duration_ms=1000, time_to_first_token_ms=100 where id='r1'")
        self.con.execute("update model_usage set duration_ms=2000, time_to_first_token_ms=200 where id='r3'")
        self.con.commit()
        au = zusage._scope_agent_usage_scope(
            self.con, "today", base=None, start_ms=DAY_START, end_ms=DAY_END)
        self.assertEqual(au["children"]["duration_ms"], 2000)
        self.assertEqual(au["children"]["avg_duration_ms"], 2000)
        self.assertEqual(au["children"]["avg_ttft_ms"], 200)
        self.assertEqual(au["main"]["duration_ms"], 1000)
        comb = au["combined"]
        self.assertEqual(comb["duration_ms"], 3000)
        self.assertEqual(comb["avg_duration_ms"], 1500)
        self.assertEqual(comb["avg_ttft_ms"], 150)

    def test_all_projects_block_never_stale_on_exception(self):
        # R3-MAJOR：all_projects 基座来自 _cached_project 共享对象，直接挂块会让异常帧
        # 残留旧块。修复=逐帧浅拷+失败/异常省键。
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}),                 mock.patch.object(zusage, "_remote_setup", return_value=None):
            snap1 = zusage.snapshot(MAIN, serve_con=self.con, include_all_projects=True)
            self.assertIn("agentUsage", snap1["all_projects"])
            with mock.patch.object(zusage, "_scope_agent_usage_scope", side_effect=RuntimeError("boom")):
                snap2 = zusage.snapshot(MAIN, serve_con=self.con, include_all_projects=True)
            self.assertNotIn("agentUsage", snap2["all_projects"], "异常帧不得残留上一帧的全部项目块")
            snap3 = zusage.snapshot(MAIN, serve_con=self.con, include_all_projects=True)
            self.assertIn("agentUsage", snap3["all_projects"], "恢复后新块照常产出")

    def test_scope_partition_duration_slots_not_shifted(self):
        # A 审查 BLOCKER：dur_pos_ms/dur_n/dur_ms_all 槽位顺移——项目/全部项目子分区与
        # combined 的耗时总量和均值必须来自正确槽位；全量回退与增量同错路径一起钉。
        self.con.execute("update model_usage set duration_ms=1000, time_to_first_token_ms=100 where id='r1'")
        self.con.execute("update model_usage set duration_ms=2000, time_to_first_token_ms=200 where id='r3'")
        self.con.commit()
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        base = {"started": T, "last_at": T + 9000}
        au = zusage._scope_agent_usage_scope(
            self.con, "all_projects", base=dict(base),
            all_agg=st.ap_sess_agg, all_groups=st.ap_sess_groups)
        ch = au["children"]
        self.assertEqual(ch["duration_ms"], 2000)        # dur_all 总量（不取样本数）
        self.assertEqual(ch["avg_duration_ms"], 2000)    # dur_pos/dur_n=2000/1（不取 dur_all/dur_pos）
        self.assertEqual(ch["avg_ttft_ms"], 200)
        self.assertEqual(au["main"]["duration_ms"], 1000)
        self.assertEqual(au["main"]["avg_duration_ms"], 1000)
        comb = au["combined"]
        self.assertEqual(comb["duration_ms"], 3000)
        self.assertEqual(comb["avg_duration_ms"], 1500)  # (1000+2000)/(1+1)
        self.assertEqual(comb["avg_ttft_ms"], 150)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            au_full = zusage._scope_agent_usage_scope(
                self.con, "all_projects", base=dict(base), all_agg=None, all_groups=None)
        self.assertEqual(au, au_full, "非零耗时下全量回退与增量逐项相等")

    def test_snapshot_scope_blocks_carry_versioned_scope_wrapper(self):
        # 真机回归钉：消费端读 agentUsage.scope（07 statUaView scopeKind）——三处
        # attach 必须带 {v, scope} 包装。初版裸挂分区导致真机今日/项目卡恒 legacy；
        # 复刻页夹具按 G13 手工包装所以没暴露（夹具形状必须对齐生产挂载，不能只
        # 对齐前端期望）。
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_remote_setup", return_value=None):
            snap = zusage.snapshot(MAIN, serve_con=self.con, include_all_projects=True)
        today_au = snap["today"].get("agentUsage") or {}
        self.assertEqual(today_au.get("v"), 1)
        self.assertIn("scope", today_au)
        self.assertIn("combined", today_au["scope"])
        all_au = (snap.get("all_projects") or {}).get("agentUsage") or {}
        self.assertEqual(all_au.get("v"), 1)
        self.assertIn("scope", all_au)
        rows = [r for r in snap.get("recent") or [] if r.get("sid") == MAIN]
        self.assertTrue(rows)
        pj_au = (rows[0].get("project") or {}).get("agentUsage") or {}
        self.assertEqual(pj_au.get("v"), 1)
        self.assertIn("scope", pj_au)
        for tag, au in (("today", today_au), ("all_projects", all_au), ("project", pj_au)):
            scope = au["scope"]
            self.assertIsInstance(scope, dict, tag + " scope 必须是非空字典")
            for key in ("status", "main", "children", "combined"):
                self.assertIn(key, scope, tag + " scope 缺 " + key)

    def test_full_sql_fallback_matches_incremental_with_shared_model_children(self):
        # 回修钉：两个子会话共用同一模型——增量组行必须跨会话合并（原先 sub_map
        # 同键覆盖），children.started/ended 必须取 min/max（原先 [0]*16 初始化让
        # min 永不更新）；全量 SQL 回退与增量子桶逐项相等（issue816 不变量）。
        sub2 = "sess_scope_sub2"
        self.con.execute(
            "insert into session (id, project_id, slug, directory, title, version,"
            " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
            (sub2, "p1", "s2", "/w", "s2", "3.19.0", T, T, MAIN))
        _mu(self.con, "r5", sub2, "subagent", 1000, 500, DAY_START + 400)  # 同 M-A/p1
        self.con.execute("update model_usage set tool_call_count=7, retry_count=1 where id='r3'")
        self.con.execute("update model_usage set tool_call_count=5, retry_count=2 where id='r5'")
        self.con.commit()
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        base = {"started": T, "last_at": T + 9000}
        sub_incr = zusage._incr_scope_sub_totals(self.con, None)
        sub_full = zusage._full_scope_partitions(self.con, None)
        self.assertEqual(sub_incr[0], sub_full[0], "16 槽逐项相等（含 tool_call_count/retry_count）")
        self.assertEqual(sub_incr[0][7], 12)
        self.assertEqual(sub_incr[0][8], 3)
        self.assertEqual(sorted(sub_incr[1]), sorted(sub_full[1]), "子组行合并后相等")
        self.assertEqual(sub_incr[2], sub_full[2], "子会话数相等")
        au_incr = zusage._scope_agent_usage_scope(
            self.con, "all_projects", base=dict(base),
            all_agg=st.ap_sess_agg, all_groups=st.ap_sess_groups)
        au_incr_p = zusage._scope_agent_usage_scope(
            self.con, "project", sids=[MAIN, SUB, sub2], base=dict(base))
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            au_full = zusage._scope_agent_usage_scope(
                self.con, "all_projects", base=dict(base), all_agg=None, all_groups=None)
            au_full_p = zusage._scope_agent_usage_scope(
                self.con, "project", sids=[MAIN, SUB, sub2], base=dict(base))
        self.assertEqual(au_incr, au_full)
        self.assertEqual(au_incr_p, au_full_p)
        ch = au_incr["children"]
        self.assertEqual(ch["total"], 3500)                  # r3(2000)+r5(1500)
        self.assertEqual(ch["started"], DAY_START + 300 - 2000)   # 跨会话 min(started_at)
        self.assertEqual(ch["ended"], DAY_START + 400)            # 跨会话 max(completed_at)
        models = ch.get("models") or []
        self.assertEqual(len(models), 1)                     # 同 (model,provider) 合并为一行
        self.assertEqual(models[0]["total"], 3500)
        self.assertEqual(models[0]["requests"], 2)
        self.assertEqual(au_incr["childrenSessions"], 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
