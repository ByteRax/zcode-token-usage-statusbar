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
import json
import os
import random
import sqlite3
import sys
import tempfile
import unittest
from datetime import timedelta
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


class TodayScopeFromIncrementalStateTests(unittest.TestCase):
    """今日主/子分区由增量状态推导（冷建那一遍扫描与后续 delta 顺带累加分区桶）后，必须与原分区 SQL
    路径的结果逐字段、序列化逐字节相等：含 models 明细的行序（同 total 平局依赖行序）、同名不同大小写
    模型的展示名折叠序、NULL 聚合边界（turn_id / started_at / duration / ttft）、窗口两端闭区间、
    非完成行不计。变异：分区桶口径偏一列，随机对拍变红；分组行序由下面那条确定性用例钉住（随机数据造不出 total 平局与首供应商翻转）。"""

    SESSIONS = (("s_main", None), ("s_sub1", "s_main"), ("s_sub2", "s_main"), ("s_other", None))
    MODEL_NAMES = ("GLM-5.3", "glm-5.3", "Glm-5.3", "claude-opus-x", "M-A", "m-a", "unknown-model-xyz", None)
    PROVIDERS = ("p1", "account:zai", "", "acct-synthetic-plan", None)
    SOURCES = (None, "main_turn", "subagent", "workflow_child", "compact", "summary")

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="today-scope-")
        self.addCleanup(self.tmp.cleanup)
        self.path = str(Path(self.tmp.name) / "scope.sqlite")
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV", "_SESS_CACHE",
                     "_SESS_WM", "_SESS_REV", "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE",
                     "_DAYS_WM", "_INCR_STATES"):
            getattr(zusage, name).clear()
            self.addCleanup(getattr(zusage, name).clear)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        day = zusage._day_start()
        self.s_ms, self.e_ms = zusage._epoch_ms(day), zusage._epoch_ms(day + timedelta(days=1))
        self.con = None
        self.addCleanup(lambda: self.con and self.con.close())
        self._fresh_db()

    def _fresh_db(self):
        """换一个全新的库文件（新 inode → 新的增量状态）。"""
        if self.con is not None:
            self.con.close()
        try:
            os.remove(self.path)
        except OSError:
            pass
        self.con = sqlite3.connect(self.path)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SESSION_DDL)
        for sid, parent in self.SESSIONS:
            self.con.execute(
                "insert into session (id, project_id, slug, directory, title, version,"
                " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
                (sid, "p1", sid, "/w", sid, "3.19.0", T, T, parent))
        self.con.commit()
        zusage._INCR_STATES.clear()

    def _add_rows(self, con, rng, n, prefix):
        """铺随机行；返回本批里落进今日窗口且模型/供应商为 NULL 的标记（对拍必须覆盖到 NULL 分组）。"""
        sids = tuple(sid for sid, _ in self.SESSIONS)
        seen = set()
        for i in range(n):
            # 完成时刻铺在窗口前、窗口内、窗口两端（闭区间）与窗口后
            ct = rng.choice((self.s_ms - rng.randint(1, 3 * 86_400_000),
                             self.s_ms + rng.randint(0, 86_300_000),
                             self.e_ms + rng.randint(1, 86_400_000), self.s_ms, self.e_ms))
            status = rng.choices(("completed", "error", "cancelled", "running"), (80, 8, 6, 6))[0]
            started = rng.choice((None, ct - 5000, ct + 100))      # NULL / 正常 / 晚于完成时刻
            inp, out = rng.randint(0, 4000), rng.randint(0, 900)
            con.execute(
                "insert into model_usage (id, session_id, turn_id, query_source, status, model_id,"
                " provider_id, started_at, first_token_at, completed_at, time_to_first_token_ms,"
                " duration_ms, input_tokens, output_tokens, reasoning_tokens, cache_read_input_tokens,"
                " cache_creation_input_tokens, computed_total_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                ("%s-%d" % (prefix, i), rng.choice(sids), rng.choice((None, "t%d" % rng.randint(1, 6))),
                 rng.choice(self.SOURCES), status, rng.choice(self.MODEL_NAMES),
                 rng.choice(self.PROVIDERS), started, ct - 1000 if started is not None else None,
                 ct if status == "completed" else rng.choice((None, ct)),
                 rng.choice((None, 0, -3, 800)), rng.choice((None, 0, -5, 1200)),
                 inp, out, rng.choice((0, 0, 120)), rng.choice((0, 300)), rng.choice((0, 50)), inp + out))
            model, provider = con.execute("select model_id, provider_id from model_usage where id=?",
                                           ("%s-%d" % (prefix, i),)).fetchone()
            if self.s_ms <= ct <= self.e_ms and status == "completed":
                if model is None:
                    seen.add("null_model")
                if provider is None:
                    seen.add("null_provider")
        con.commit()
        return seen

    def _state_scope(self):
        """与 snapshot 同款：帧内已取到状态对象，再算今日分区。"""
        st = zusage._incr_get(self.con)
        self.assertIsNotNone(st)
        st._ensure_unified(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
        try:
            return zusage._scope_agent_usage_scope(
                self.con, "today", base=None, start_ms=st.today_start_ms, end_ms=st.today_end_ms)
        finally:
            zusage._FRAME_CONTEXT.reset(token)

    def _sql_scope(self):
        """参考路径：分区桶当不可用，强制走原分区 SQL（同一窗口）。"""
        with mock.patch.object(zusage._IncrState, "get_today_scope", return_value=None):
            return self._state_scope()

    def test_state_partition_equals_partition_sql_on_randomized_rows(self):
        rng = random.Random(20261212)
        saw_children = saw_models = False
        coverage = set()
        for trial in range(30):
            self._fresh_db()
            coverage |= self._add_rows(self.con, rng, rng.randint(0, 70), "c%d" % trial)
            cold_state = self._state_scope()
            saw_children = saw_children or cold_state["children"]["requests"] > 0
            saw_models = saw_models or bool(cold_state["main"].get("models"))
            self.assertEqual(json.dumps(cold_state, ensure_ascii=False),
                             json.dumps(self._sql_scope(), ensure_ascii=False),
                             "trial %d：冷建后" % trial)
            # 追加一批（另一个连接提交）→ 走 delta 路径维护分区桶
            other = sqlite3.connect(self.path)
            other.row_factory = sqlite3.Row
            try:
                coverage |= self._add_rows(other, rng, rng.randint(0, 25), "d%d" % trial)
            finally:
                other.close()
            self.assertEqual(json.dumps(self._state_scope(), ensure_ascii=False),
                             json.dumps(self._sql_scope(), ensure_ascii=False),
                             "trial %d：增量同步后" % trial)
        self.assertTrue(saw_children, "随机数据必须覆盖到子分区有行的情形")
        self.assertTrue(saw_models, "随机数据必须覆盖到带模型明细的情形")
        self.assertEqual(coverage, {"null_model", "null_provider"}, "随机数据必须覆盖到模型/供应商为 NULL 的今日分组")

    def _fixed_row(self, rid, model, provider, total, sid="s_main", qs="main_turn"):
        ct = self.s_ms + 3_600_000
        self.con.execute(
            "insert into model_usage (id, session_id, turn_id, query_source, status, model_id,"
            " provider_id, started_at, first_token_at, completed_at, time_to_first_token_ms,"
            " duration_ms, input_tokens, output_tokens, reasoning_tokens, cache_read_input_tokens,"
            " cache_creation_input_tokens, computed_total_tokens) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rid, sid, "t-" + rid, qs, "completed", model, provider, ct - 5000, ct - 4000, ct, 100, 3000,
             total, 0, 0, 0, 0, total))
        self.con.commit()

    def test_group_rows_follow_the_sql_group_by_order_not_the_scan_order(self):
        """行序敏感的确定性对拍（随机对拍造不出这种平局）：两个模型的 total 相同——models 明细按 -total 做
        稳定排序，平局保持分组行的行序；同名模型挂两个供应商——每个模型的首个供应商取分组行里最先出现
        的那个。行按 rowid 序铺成与 GROUP BY 输出序相反，状态路径仍必须与原分区 SQL 逐字节相等。
        （变异：分组行在使用点不排序，本用例变红。）"""
        self._fixed_row("a1", "zeta-model", "prov-z", 100)
        self._fixed_row("a2", "alpha-model", "zz-prov", 50)
        self._fixed_row("a3", "alpha-model", "aa-prov", 50)
        real = zusage._model_rates
        with mock.patch.object(zusage, "_model_rates",
                               side_effect=lambda name, prov: {"rates": {"_first_provider": prov}}):
            state, sql = self._state_scope(), self._sql_scope()
        self.assertEqual(json.dumps(state, ensure_ascii=False), json.dumps(sql, ensure_ascii=False))
        models = state["main"]["models"]
        self.assertEqual([(m["model"], m["total"]) for m in models], [("alpha-model", 100), ("zeta-model", 100)],
                         "平局按 GROUP BY 序（alpha 在前），不按扫描序")
        self.assertEqual(models[0]["rates"], {"_first_provider": "aa-prov"})
        self.assertIs(zusage._model_rates, real)

    def test_today_block_not_built_yet_falls_back_to_the_partition_sql(self):
        """today 块还没建出分区桶（懒态：today_main / today_sub 仍是 None）：今日块回退原分区 SQL，结果非 None
        且与直查相等。（审查 B 路：把 get_today_scope 的懒态返回 None 去掉，这里会整块缺失。）"""
        self._fixed_row("a1", "alpha-model", "prov-z", 100)
        self.assertEqual(json.dumps(self._state_scope(), ensure_ascii=False),
                         json.dumps(self._sql_scope(), ensure_ascii=False))
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        built = (st.today_sub, st.today_main, st.today_sub_raw, st.today_main_raw)
        try:
            st.today_sub = st.today_main = None                 # 回到 today 块建出分区桶之前的样子
            scope = self._state_scope()
        finally:
            st.today_sub, st.today_main, st.today_sub_raw, st.today_main_raw = built
        self.assertIsNotNone(scope, "懒态下今日块整块缺失")
        self.assertEqual(scope["main"]["requests"], 1)

    def test_today_block_with_another_day_window_uses_the_partition_sql(self):
        """帧上下文里有状态，但调用方要的日窗口与状态的今天不是同一个（起点差 1 毫秒）：不能用状态的分区，
        回退原分区 SQL。（审查 B 路：去掉「日窗口等于状态窗口」的判断，本用例变红。）"""
        self._fixed_row("a1", "alpha-model", "prov-z", 100)
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        with mock.patch.object(zusage._IncrState, "get_today_scope",
                               side_effect=AssertionError("窗口不同却读了状态的分区")):
            token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
            try:
                scope = zusage._scope_agent_usage_scope(self.con, "today", base=None,
                                                        start_ms=st.today_start_ms + 1, end_ms=st.today_end_ms)
            finally:
                zusage._FRAME_CONTEXT.reset(token)
        self.assertIsNotNone(scope)
        self.assertEqual(scope["main"]["requests"], 1)          # 那一行在挪动后的窗口里

    def test_today_block_is_never_memoized_across_windows(self):
        """今日块不进记忆：它的键里没有起止时间，记下之后同一状态版本里换个日窗口就会拿到上一个窗口的结果。
        夹具：主分区两行，完成时刻在当天起点后 1 小时与 3 小时；窗口起点后挪到 2 小时后只剩一行。
        （审查 B 路：去掉 _scope_au_memo_key 入口对 kind 的限制，本用例变红。）"""
        self._fixed_row("a1", "alpha-model", "prov-z", 100)
        self._fixed_row("a2", "alpha-model", "prov-z", 100)
        self.con.execute("update model_usage set completed_at=? where id='a2'", (self.s_ms + 3 * 3_600_000,))
        self.con.commit()
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
        try:
            whole = zusage._scope_agent_usage_scope(self.con, "today", base=None,
                                                    start_ms=st.today_start_ms, end_ms=st.today_end_ms)
            later = zusage._scope_agent_usage_scope(self.con, "today", base=None,
                                                    start_ms=st.today_start_ms + 2 * 3_600_000, end_ms=st.today_end_ms)
        finally:
            zusage._FRAME_CONTEXT.reset(token)
        self.assertEqual(whole["main"]["requests"], 2)
        self.assertEqual(later["main"]["requests"], 1, "第二个窗口拿到了上一个窗口的结果（今日块被记忆了）")

    def test_today_block_with_the_same_start_but_another_end_uses_the_partition_sql(self):
        """日窗口两端的核对各钉一次：上面那条用例的窗口起点不同，只删「终点相等」那半句比较时它仍绿
        （第二轮审查）。这里起点相同、终点早 1 毫秒。"""
        self._fixed_row("a1", "alpha-model", "prov-z", 100)
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        with mock.patch.object(zusage._IncrState, "get_today_scope",
                               side_effect=AssertionError("终点不同却读了状态的分区")):
            token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
            try:
                scope = zusage._scope_agent_usage_scope(self.con, "today", base=None,
                                                        start_ms=st.today_start_ms, end_ms=st.today_end_ms - 1)
            finally:
                zusage._FRAME_CONTEXT.reset(token)
        self.assertIsNotNone(scope)
        self.assertEqual(scope["main"]["requests"], 1)          # 那一行完成于当天起点后 1 小时，仍在窗口里

    def test_today_block_does_not_read_state_partitions_for_another_connection(self):
        """帧上下文里记的连接与本次调用的连接不是同一个对象：不读状态的分区（那是另一个连接上建的状态），
        回退原分区 SQL。（第二轮审查：去掉今日块取帧上下文状态时对连接对象的校验，此前没有用例变红。）"""
        self._fixed_row("a1", "alpha-model", "prov-z", 100)
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        other = sqlite3.connect(self.path)
        other.row_factory = sqlite3.Row
        try:
            with mock.patch.object(zusage._IncrState, "get_today_scope",
                                   side_effect=AssertionError("换了连接对象却读了状态的分区")):
                token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
                try:
                    scope = zusage._scope_agent_usage_scope(other, "today", base=None,
                                                            start_ms=st.today_start_ms, end_ms=st.today_end_ms)
                finally:
                    zusage._FRAME_CONTEXT.reset(token)
        finally:
            other.close()
        self.assertIsNotNone(scope)
        self.assertEqual(scope["main"]["requests"], 1)

    def test_state_partition_never_runs_the_full_table_partition_sql(self):
        rng = random.Random(7)
        self._add_rows(self.con, rng, 40, "n")
        self.assertIsNotNone(self._state_scope())             # 先把状态建好
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            scope = self._state_scope()
        finally:
            self.con.set_trace_callback(None)
        self.assertIsNotNone(scope)
        self.assertEqual([s for s in stmts if "completed_at between" in " ".join(s.split())], [],
                         "增量态可用时不得再跑今日分区的全表扫描 SQL")


class TodayPartAddUnitTests(unittest.TestCase):
    """_today_part_add 的逐项语义。宿主 schema 的 session_id 是 NOT NULL，随机对拍造不出 NULL 行，所以这里
    直接调函数钉住「会话集合 = count(distinct session_id)，NULL 不数」。"""

    @staticmethod
    def _row(sid, turn, started, completed):
        r = [None] * 22                      # 行形同增量列序：2=session_id 3=turn_id 4=model_id 5=provider_id
        r[2], r[3], r[4], r[5], r[18], r[20] = sid, turn, "Model-X", "prov-x", started, completed
        return r

    def test_today_part_add_ignores_null_session_id_like_count_distinct(self):
        part, groups = zusage._new_today_part(), {}
        zusage._today_part_add(part, groups, self._row(None, "t1", 5, 9), 10, 5, 0, 0, 0, 15, 100, 200)
        zusage._today_part_add(part, groups, self._row("s1", None, 3, 20), 1, 2, 3, 4, 5, 6, -1, 0)
        self.assertEqual(part[:8], [2, 11, 7, 3, 4, 5, 21, {"t1"}], "计数/各和/turn 集合（NULL turn 不进）")
        self.assertEqual(part[8], {"s1"}, "会话集合不数 NULL session_id")
        self.assertEqual((part[9], part[10]), (3, 20), "最早 started / 最晚 completed")
        self.assertEqual(part[11:16], [99, 100, 1, 200, 1], "Σduration 全量；正 duration 与正 ttft 才进各自分子分母")
        self.assertEqual(groups, {("Model-X", "prov-x"): [2, 21, 11, 7, 4, 5]})

    def test_today_part_add_keeps_null_and_empty_model_as_separate_groups(self):
        part, groups = zusage._new_today_part(), {}
        pairs = [(None, "p"), ("", "p"), ("m", None), (None, None), ("m", "p"), ("M", "p"), ("é", "p")]
        for model, provider in pairs:
            zusage._today_part_add(part, groups, self._row("s", "t", 1, 2)[:4] + [model, provider]
                                   + self._row("s", "t", 1, 2)[6:], 1, 1, 0, 0, 0, 1, 1, 1)
        self.assertEqual(len(groups), len(pairs), "原值入键：SQL 的 GROUP BY 把 NULL 与 '' 算两个组")
        self.assertEqual(part[0], len(pairs))

    def test_group_order_matches_the_partition_sql_byte_for_byte(self):
        """状态分区的分组行序 = 分区 SQL `group by model_id, provider_id` 的输出序（NULL 在最前，其余 BINARY）。
        期望序直接取自 SQLite，不手写。宿主两列 NOT NULL，随机对拍之外单独钉住 NULL 行。"""
        pairs = [("m", "p"), (None, "p"), ("", "p"), ("m", None), (None, None), ("M", "p"), ("m", ""), ("é", "p")]
        con = sqlite3.connect(":memory:")
        try:
            con.execute("create table g (model_id, provider_id)")
            con.executemany("insert into g values (?,?)", pairs)
            expected = [tuple(r[:2]) for r in con.execute(
                "select model_id, provider_id, count(*) from g group by model_id, provider_id")]
        finally:
            con.close()
        got = [k for k, _v in sorted({p: 1 for p in pairs}.items(), key=zusage._sql_group_key)]
        self.assertEqual(got, expected)
        self.assertEqual(got[:2], [(None, None), (None, "p")], "NULL 在最前")

    def test_group_order_puts_null_before_the_empty_string_like_sqlite(self):
        """模型名的 NULL 与 '' 是两个组，NULL 排在前面——靠键里「是否为 NULL」那一位，不靠码点序。上面的用例里
        NULL 恰好先插入，丢掉那一位时排序退化成插入序、结果不变。这里把 '' 放在前面。（审查 B 路）"""
        pairs = [("", "p"), (None, "p")]
        con = sqlite3.connect(":memory:")
        try:
            con.execute("create table g (model_id, provider_id)")
            con.executemany("insert into g values (?,?)", pairs)
            expected = [tuple(r[:2]) for r in con.execute(
                "select model_id, provider_id, count(*) from g group by model_id, provider_id")]
        finally:
            con.close()
        self.assertEqual(expected, [(None, "p"), ("", "p")], "SQLite 升序：NULL 小于空串")
        got = [k for k, _v in sorted({p: 1 for p in pairs}.items(), key=zusage._sql_group_key)]
        self.assertEqual(got, expected)

    def test_group_order_puts_a_null_provider_before_the_empty_string_like_sqlite(self):
        """供应商那一列同理：NULL 排在 '' 之前。模型名全相同、'' 先插入，只看供应商——只去掉键里供应商的
        NULL 位时两者键相同，排序退化成插入序。（第二轮审查）"""
        pairs = [("m", ""), ("m", None)]
        con = sqlite3.connect(":memory:")
        try:
            con.execute("create table g (model_id, provider_id)")
            con.executemany("insert into g values (?,?)", pairs)
            expected = [tuple(r[:2]) for r in con.execute(
                "select model_id, provider_id, count(*) from g group by model_id, provider_id")]
        finally:
            con.close()
        self.assertEqual(expected, [("m", None), ("m", "")], "SQLite 升序：NULL 小于空串")
        got = [k for k, _v in sorted({p: 1 for p in pairs}.items(), key=zusage._sql_group_key)]
        self.assertEqual(got, expected)


class StateKeyedMemoTests(unittest.TestCase):
    """recent 池分桶按会话列表对象记忆、项目/全部项目主+子分区块按增量状态版本 (epoch, sync_seq) 记忆：
    结果与逐帧现算逐项相同；会话列表换新（缓存重算）或状态前进（新行）、价表换代后重算；回退/测试
    路径（不是状态自己的桶）不记忆；返回值是副本，snapshot 往 ids 里插 force 会话不会写进缓存
    （变异：分区块的键里漏掉 sync_seq，新行后区块不更新的断言变红；返回缓存里的同一个列表，force
    插入污染缓存的断言变红）。"""

    EXTRA = (("sess_subagent_pool_a", "subagent", 100, 50, DAY_START + 9000),
             ("sess_dwf-pool-b", "workflow_child", 100, 50, DAY_START + 9500),
             ("late1", "main_turn", 300, 100, DAY_START + 5000),
             ("late2", "main_turn", 300, 100, DAY_START + 4000))

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="state-memo-")
        self.addCleanup(self.tmp.cleanup)
        self.path = str(Path(self.tmp.name) / "scope.sqlite")
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV", "_SESS_CACHE",
                     "_SESS_WM", "_SESS_REV", "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE",
                     "_DAYS_WM", "_INCR_STATES", "_SCOPE_AU_CACHE"):
            getattr(zusage, name).clear()
            self.addCleanup(getattr(zusage, name).clear)
        zusage._POOL_LAST[0] = None
        self.addCleanup(lambda: zusage._POOL_LAST.__setitem__(0, None))
        zusage._SCOPE_AU_CACHE_GEN[0] = None
        self.addCleanup(lambda: zusage._SCOPE_AU_CACHE_GEN.__setitem__(0, None))
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        self.con = sqlite3.connect(self.path)
        self.con.row_factory = sqlite3.Row
        self.addCleanup(self.con.close)
        self.con.executescript(SESSION_DDL)
        for sid, project, parent in ((MAIN, "p1", None), (SUB, "p1", MAIN), (OTHER, "p2", None),
                                     ("sess_subagent_pool_a", "p1", MAIN), ("sess_dwf-pool-b", "p1", MAIN),
                                     ("late1", "p1", None), ("late2", "p1", None)):
            self.con.execute(
                "insert into session (id, project_id, slug, directory, title, version,"
                " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
                (sid, project, sid, "/w" if project == "p1" else "/o", sid, "3.19.0", T, T, parent))
        _mu(self.con, "r1", MAIN, "main_turn", 2000, 1000, DAY_START + 100)
        _mu(self.con, "r2", SUB, "subagent", 1500, 500, DAY_START + 300)
        _mu(self.con, "r7", OTHER, "main_turn", 700, 300, DAY_START + 6000)
        for i, (sid, qs, inp, out, ct) in enumerate(self.EXTRA):
            _mu(self.con, "x%d" % i, sid, qs, inp, out, ct)
        self.con.commit()

    def _snap(self, force=MAIN):
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_remote_setup", return_value=None):
            return zusage.snapshot(force, serve_con=self.con, include_all_projects=True)

    @staticmethod
    def _shape(snap):
        """与时间无关的结构：最新会话、池内顺序、每行的项目分区块、全部项目分区块。"""
        return {
            "latest": snap["session"]["sid"],
            "recent": [(r.get("sid"), r.get("project", {}).get("agentUsage")) for r in snap["recent"]],
            "all": snap.get("all_projects", {}).get("agentUsage"),
        }

    def test_recent_pool_and_scope_memos_match_recomputation_and_track_state(self):
        first = self._shape(self._snap())
        # 普通子代理保持 latest 候选资格（既有语义）：完成时刻最晚的 sess_subagent_pool_a 是最新会话
        self.assertEqual(first["latest"], "sess_subagent_pool_a")
        self.assertIsNotNone(zusage._POOL_LAST[0])
        self.assertGreater(len(zusage._SCOPE_AU_CACHE), 0)
        # 库没变：第二帧不重排会话池、不重算分区块，结构与逐帧现算完全相同
        with mock.patch.object(zusage, "_rank_pool", side_effect=AssertionError("状态未变不得重排会话池")), \
                mock.patch.object(zusage, "_incr_scope_sub_totals",
                                  side_effect=AssertionError("状态未变不得重算分区合计")):
            second = self._shape(self._snap())
        self.assertEqual(second, first)
        # 参考路径：关掉两个记忆逐帧现算
        with mock.patch.object(zusage, "_recent_pool", side_effect=lambda con, rows: zusage._rank_pool(rows)), \
                mock.patch.object(zusage, "_scope_au_memo_key", return_value=None):
            reference = self._shape(self._snap())
        self.assertEqual(json.dumps(second, ensure_ascii=False, default=str),
                         json.dumps(reference, ensure_ascii=False, default=str))
        # 有新行（别的连接提交）：状态版本前进，池与分区块都要跟着更新
        other = sqlite3.connect(self.path)
        other.row_factory = sqlite3.Row
        try:
            other.execute(
                "insert into session (id, project_id, slug, directory, title, version,"
                " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
                ("newest", "p1", "newest", "/w", "newest", "3.19.0", T, T, None))
            _mu(other, "n1", "newest", "main_turn", 5000, 2000, DAY_START + 20000)
            other.commit()
        finally:
            other.close()
        # 会话列表的 2s 聚合缓存到期重算（与此前一致：缓存有效期内池不变），之后池与分区块都要反映新行
        zusage._AGG_CACHE.clear()
        after = self._shape(self._snap(MAIN))
        self.assertEqual(after["latest"], "newest")
        self.assertEqual(after["recent"][0][0], "newest")
        self.assertNotEqual(after["all"], first["all"])
        with mock.patch.object(zusage, "_recent_pool", side_effect=lambda con, rows: zusage._rank_pool(rows)), \
                mock.patch.object(zusage, "_scope_au_memo_key", return_value=None):
            self.assertEqual(json.dumps(self._shape(self._snap(MAIN)), ensure_ascii=False, default=str),
                             json.dumps(after, ensure_ascii=False, default=str))

    def test_scope_memo_key_includes_state_version_member_list_and_price_inputs(self):
        """记忆键的三项单独钉死（此前的用例里新增行的完成时刻更晚、基座两个标量跟着变，不同项目的基座又恰好
        不同，去掉键里的 sync_seq 或 sids 都杀不死）：补录一行完成时刻更早的行（基座不变）后分区块必须更新；
        同一基座、不同成员列表必须得到不同的分区块。"""
        first = self._shape(self._snap())["all"]
        other = sqlite3.connect(self.path)
        other.row_factory = sqlite3.Row
        try:
            _mu(other, "backfill", MAIN, "main_turn", 300, 100, DAY_START + 200)   # 比池里最新的行早：基座 started/last_at 不变
            other.commit()
        finally:
            other.close()
        zusage._AGG_CACHE.clear()
        after = self._shape(self._snap())["all"]
        self.assertEqual(after["scope"]["main"]["requests"], first["scope"]["main"]["requests"] + 1,
                         "补录行后全部项目主分区没更新（键里缺了状态版本）")
        st = zusage._incr_get(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
        try:
            base = {"started": 1, "last_at": 2}
            a = zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB], base=base)
            b = zusage._scope_agent_usage_scope(self.con, "project", sids=[OTHER], base=base)
        finally:
            zusage._FRAME_CONTEXT.reset(token)
        self.assertEqual((a["main"]["requests"], a["children"]["requests"]), (2, 1))
        self.assertEqual((b["main"]["requests"], b["children"]["requests"]), (1, 0),
                         "同一基座的不同成员列表拿到了同一份分区块（键里缺了 sids）")

    def test_scope_memo_keeps_only_the_current_state_generation(self):
        """记忆键里的状态版本只增不减，旧版本的条目永远不会再命中。状态一前进（新行落库），旧条目必须被
        清掉，缓存里只剩当前版本的条目——常驻体积不随 delta 次数累积（大会话库上 project 的键一条几十 KB）。
        （变异：去掉「版本不同就清空」，本用例变红。）"""
        self._snap()
        self.assertGreater(len(zusage._SCOPE_AU_CACHE), 0)
        st = zusage._incr_get(self.con)
        old_gen = (st.epoch, st.sync_seq)
        self.assertEqual(zusage._SCOPE_AU_CACHE_GEN[0], old_gen)
        for i in range(12):                       # 12 次增量：不清的话会攒下 24 条以上
            _mu(self.con, "g%d" % i, MAIN, "main_turn", 100, 10, DAY_START + 20000 + i)
            self.con.commit()
            zusage._AGG_CACHE.clear()
            self._snap()
        st = zusage._incr_get(self.con)
        new_gen = (st.epoch, st.sync_seq)
        self.assertGreater(new_gen[1], old_gen[1])
        self.assertGreater(len(zusage._SCOPE_AU_CACHE), 0, "当前版本的条目仍在")
        self.assertTrue(all(k[:2] == new_gen for k in zusage._SCOPE_AU_CACHE), "只留当前版本的条目")
        self.assertLessEqual(len(zusage._SCOPE_AU_CACHE), 8)
        hit = zusage._SCOPE_AU_CACHE[next(iter(zusage._SCOPE_AU_CACHE))]
        self.assertEqual(hit["status"], "complete")

    def test_scope_memo_never_caches_a_result_computed_from_an_iterator_of_members(self):
        """成员列表以迭代器传入时不记忆：键里的 tuple(sids) 会把它耗尽，算出的空结果若被记在「全成员」的键
        下，会污染之后的正确调用。（审查 R3 m1；变异：去掉 _scope_au_memo_key 入口的类型判断，本用例变红。）"""
        base = {"started": 1, "last_at": 2}
        st = zusage._incr_get(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
        try:
            good = zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB], base=base)
            zusage._SCOPE_AU_CACHE.clear()
            zusage._SCOPE_AU_CACHE_GEN[0] = None
            zusage._scope_agent_usage_scope(self.con, "project", sids=iter([MAIN, SUB]), base=base)
            self.assertEqual(len(zusage._SCOPE_AU_CACHE), 0, "迭代器入参不进记忆")
            after = zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB], base=base)
        finally:
            zusage._FRAME_CONTEXT.reset(token)
        self.assertEqual((after["main"]["requests"], after["children"]["requests"]),
                         (good["main"]["requests"], good["children"]["requests"]), "后续的列表入参仍是正确结果")

    def test_scope_memo_is_bounded(self):
        """记忆条目有上限（_SCOPE_AU_CACHE_MAX）：超限整体清空，只损失性能、不涨内存。"""
        st = zusage._incr_get(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
        try:
            for i in range(zusage._SCOPE_AU_CACHE_MAX + 5):
                zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, "ghost-%d" % i],
                                                base={"started": 1, "last_at": 2})
        finally:
            zusage._FRAME_CONTEXT.reset(token)
        self.assertTrue(0 < len(zusage._SCOPE_AU_CACHE) <= zusage._SCOPE_AU_CACHE_MAX)

    def test_recent_pool_ids_are_a_copy_so_force_inserts_do_not_pollute_the_memo(self):
        """force 一个排不进前 6 的主会话：snapshot 会把它插进 ids 头部，返回的 ids 必须是副本；随后不带 force
        的一帧，池必须与最初相同。（此前的用例 force 的会话本来就在池里，插入被跳过，污染没发生。）"""
        other = sqlite3.connect(self.path)
        other.row_factory = sqlite3.Row
        try:
            for i in range(3):                      # 主会话凑到 7 个：old2 最老，排不进 top-6
                other.execute(
                    "insert into session (id, project_id, slug, directory, title, version,"
                    " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
                    ("old%d" % i, "p1", "old%d" % i, "/w", "old", "3.19.0", T, T, None))
                _mu(other, "o%d" % i, "old%d" % i, "main_turn", 100, 50, DAY_START + 50 - i)
            other.commit()
        finally:
            other.close()
        first = self._shape(self._snap())
        forced = "old2"
        self.assertNotIn(forced, [r[0] for r in first["recent"]])
        self.assertEqual(self._shape(self._snap(forced))["recent"][0][0], forced, "force 会话进入本帧池首")
        self.assertEqual([r[0] for r in self._shape(self._snap())["recent"]], [r[0] for r in first["recent"]],
                         "force 插入污染了记忆里的会话池")

    def test_recent_pool_first_return_is_a_copy_so_force_inserts_do_not_pollute_the_memo(self):
        """第一次调用（还没有记忆、现排）返回的 ids 也必须是副本：调用方往里插 force 会话，不能写进刚记下的池。
        上面那条只比较了第二次与第一次的返回值，把首次返回改成不拷贝的变异存活。（审查 B 路）"""
        zusage._POOL_LAST[0] = None
        rows = [("sess_b", 200), ("sess_a", 100)]
        first = zusage._recent_pool(None, rows)
        first[1].insert(0, "forced")
        self.assertEqual(zusage._POOL_LAST[0][1][1], ["sess_b", "sess_a"], "记忆里的池被首次调用的返回值污染")
        self.assertEqual(zusage._recent_pool(None, rows), ("sess_b", ["sess_b", "sess_a"]))

    def test_scope_memo_hit_returns_a_copy_so_consumer_edits_do_not_write_back(self):
        """命中记忆返回的也是副本：消费端对顶层键的增删不写回缓存。（审查 B 路：把命中改成直接返回缓存里的
        字典，本用例变红。）"""
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
        try:
            base = {"started": 1, "last_at": 2}
            zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB], base=base)
            children = zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB], base=base)["children"]
            hit = zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB], base=base)   # 命中记忆的那一次
            hit.pop("children")
            hit["extra"] = 1
            third = zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB], base=base)
        finally:
            zusage._FRAME_CONTEXT.reset(token)
        self.assertEqual(third["children"], children, "命中返回的不是副本：消费端的删除写了回去")
        self.assertNotIn("extra", third)

    def test_scope_memo_is_not_used_when_the_connection_is_not_the_frame_context_one(self):
        """帧上下文里记的连接与本次调用的连接不是同一个对象时不记忆：键里不带库身份，别的库的同名成员会命中。
        （审查 B 路：去掉 _scope_au_memo_key 里对连接对象的校验，本用例变红。）"""
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        other = sqlite3.connect(self.path)
        other.row_factory = sqlite3.Row
        try:
            token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
            try:
                base = {"started": 1, "last_at": 2}
                self.assertIsNone(zusage._scope_au_memo_key(other, "project", [MAIN, SUB], base, None, None), "换了连接对象：不记忆")
                zusage._scope_agent_usage_scope(other, "project", sids=[MAIN, SUB], base=base)
            finally:
                zusage._FRAME_CONTEXT.reset(token)
        finally:
            other.close()
        self.assertEqual(len(zusage._SCOPE_AU_CACHE), 0, "别的连接上的调用进了记忆")

    def test_scope_memo_key_needs_the_all_projects_block_to_be_ready(self):
        """全部项目块没建完（例如重建中途失败，ready 里还没有它）时不记忆：键里的状态版本此时对应的是半成品。
        （审查 B 路没能跑的一条变异：去掉 _scope_au_memo_key 里对 ready 的校验。）"""
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        self.assertIn("all_projects", st.ready)
        token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
        try:
            base = {"started": 1, "last_at": 2}
            self.assertIsNotNone(zusage._scope_au_memo_key(self.con, "all_projects", None, base, st.ap_sess_agg, st.ap_sess_groups))
            st.ready.discard("all_projects")
            self.assertIsNone(zusage._scope_au_memo_key(self.con, "all_projects", None, base, st.ap_sess_agg, st.ap_sess_groups),
                              "块没建完也记忆")
        finally:
            zusage._FRAME_CONTEXT.reset(token)
            st.ready.add("all_projects")

    def test_recent_pool_reranks_when_list_content_changes_at_same_length(self):
        """会话池按会话列表**对象**记忆：两个长度相同、内容不同的列表必须各排各的（按长度记忆是错的）。"""
        zusage._POOL_LAST[0] = None
        a = [("sess_b", 200), ("sess_a", 100)]
        b = [("sess_c", 300), ("sess_a", 100)]
        self.assertEqual(zusage._recent_pool(None, a), ("sess_b", ["sess_b", "sess_a"]))
        self.assertEqual(zusage._recent_pool(None, b), ("sess_c", ["sess_c", "sess_a"]))
        cached = zusage._recent_pool(None, a)
        again = zusage._recent_pool(None, a)
        self.assertEqual(again, cached, "同一列表对象的两次调用结果相同（第二次走记忆）")
        self.assertIsNot(again[1], cached[1], "每次返回的 ids 是新列表（调用方会往里插 force 会话）")

    def test_project_scope_memo_follows_session_table_membership_change_without_new_rows(self):
        """只改 session 表的归属、不加任何用量行：项目成员变了，该项目的分区块必须跟着变（成员列表是记忆键的
        一部分）。"""
        first = self._shape(self._snap())
        main_req = [r[1]["scope"]["main"]["requests"] for r in first["recent"] if r[0] == MAIN][0]
        other = sqlite3.connect(self.path)
        other.row_factory = sqlite3.Row
        try:
            other.execute("update session set project_id='p1', directory='/w' where id=?", (OTHER,))
            other.commit()
        finally:
            other.close()
        zusage._AGG_CACHE.clear()
        after = self._shape(self._snap())
        got = [r[1]["scope"]["main"]["requests"] for r in after["recent"] if r[0] == MAIN]
        self.assertEqual(got, [main_req + 1], "另一个会话并入本项目后，项目主分区请求数应加一")

    def test_scope_memo_is_not_used_for_foreign_inputs_and_follows_price_generation(self):
        self._snap()
        st = zusage._incr_get(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, zusage._FRAME_UNSET, st, {}])
        try:
            before = len(zusage._SCOPE_AU_CACHE)
            # 不是状态自己的桶（全量 SQL 回退/测试的传法）：不记忆
            zusage._scope_agent_usage_scope(self.con, "all_projects", base={}, all_agg=None, all_groups=None)
            self.assertEqual(len(zusage._SCOPE_AU_CACHE), before)
            # 基座的两个标量是键的一部分：变了就重算
            a = zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB],
                                                base={"started": 1, "last_at": 2})
            self.assertEqual(len(zusage._SCOPE_AU_CACHE), before + 1)
            b = zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB],
                                                base={"started": 1, "last_at": 3})
            self.assertEqual(len(zusage._SCOPE_AU_CACHE), before + 2)
            self.assertNotEqual(a["main"]["ended"], b["main"]["ended"])
            # 返回的是副本：改顶层键不污染缓存
            a["status"] = "mutated"
            self.assertEqual(zusage._scope_agent_usage_scope(
                self.con, "project", sids=[MAIN, SUB], base={"started": 1, "last_at": 2})["status"], "complete")
            # 价表换代：同键重算并写入新代际的条目
            if zusage._pricing is not None:
                zusage._pricing._bump_gen()
                zusage._scope_agent_usage_scope(self.con, "project", sids=[MAIN, SUB],
                                                base={"started": 1, "last_at": 2})
                self.assertEqual(len(zusage._SCOPE_AU_CACHE), before + 3)
        finally:
            zusage._FRAME_CONTEXT.reset(token)

if __name__ == "__main__":
    unittest.main(verbosity=2)
