#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""WP5.2 sub.list 逐任务费用批取的刻画测试。

把两侧既有过滤条件各自钉住（核对结果：不一致，属既有口径，本批不统一、留待维护者决策）：
- 单任务明细（_sub_item → 原 _scope_models_cost 现批取 _sub_models_cost_rows）：
  status='completed' and session_id=?——不过滤 query_source；
- 父级汇总（sub 块 _scope_models_cost）：query_source in ('subagent','workflow_child')
  and session_id in (select id from session where parent_id=?)。
并锁定：批路径输出与逐任务路径逐字段全等；分片上限 500；片失败/后处理失败回退
逐任务路径（单任务隔离语义）。

运行：python3 -B -m unittest discover -s tests -p 'test_zusage_sublist_batch.py'
"""
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

MAIN = "sess_main_wp52"
SUB_A = "sess_subagent_wp52a"   # 多模型 + 一行 compact + 缺价模型
SUB_B = "sess_subagent_wp52b"
SUB_C = "sess_subagent_wp52c"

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
create table turn_usage (id text primary key, session_id text, turn_id text, status text);
create table part (id text primary key, message_id text, session_id text,
  time_created integer, time_updated integer, data text, sequence integer);
create table tool_usage (id text primary key, session_id text, tool_name text,
  status text, duration_ms integer);
"""

T = 1_000_000


def _mu(rid, sid, model, source="subagent", out=500, provider="account:fixture"):
    return (rid, sid, "turn_x", source, "completed", model, provider,
            T, T + 1000, T + 5000, 800, out)


class SubListBatchTests(unittest.TestCase):
    """批路径等价、分片上限、两处过滤条件现状与失败回退。"""

    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(REPO))
        import zusage
        import token_pricing
        cls.zs = zusage
        cls.tmp = tempfile.TemporaryDirectory()
        token_pricing.configure({"pricing": {"fetch": False}}, cls.tmp.name)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.addCleanup(self.con.close)
        self.con.executescript(SESSION_DDL)
        self.con.executemany(
            "insert into session (id, project_id, slug, directory, title, version,"
            " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
            [(MAIN, "p1", "main", "/w", "main", "3.19.0", T, T, None),
             (SUB_A, "p1", "a", "/w", "a", "3.19.0", T, T, MAIN),
             (SUB_B, "p1", "b", "/w", "b", "3.19.0", T, T, MAIN),
             (SUB_C, "p1", "c", "/w", "c", "3.19.0", T, T, MAIN)])
        # 主会话一行 main_turn（turn_id 置空：轮块走缺省）
        self.con.execute(
            "insert into model_usage (id, session_id, query_source, status, model_id,"
            " provider_id, started_at, first_token_at, completed_at,"
            " time_to_first_token_ms, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?)",
            ("m1", MAIN, "main_turn", "completed", "glm-x", "p1", T, T + 1000, T + 5000, 800, 300))
        # SUB_A：两个模型（glm + 缺价 wb-ghost-x）+ 一行 compact（明细含、汇总不含）
        for i, (rid, model, source) in enumerate([
                ("a1", "glm-x", "subagent"), ("a2", "wb-ghost-x", "subagent"),
                ("a3", "compact-x", "compact")]):
            self.con.execute(
                "insert into model_usage (id, session_id, query_source, status, model_id,"
                " provider_id, started_at, first_token_at, completed_at,"
                " time_to_first_token_ms, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?)",
                (rid, SUB_A, source, "completed", model, "p1", T + i, T + i + 1000,
                 T + i + 5000, 800, 500))
        for i, sid in enumerate([SUB_B, SUB_C]):
            self.con.execute(
                "insert into model_usage (id, session_id, query_source, status, model_id,"
                " provider_id, started_at, first_token_at, completed_at,"
                " time_to_first_token_ms, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?)",
                ("r" + sid[-1], sid, "subagent", "completed", "glm-x", "p1",
                 T + i, T + i + 1000, T + i + 5000, 800, 400))
        self.con.commit()
        self.addCleanup(lambda: getattr(self.zs, "_pricing", None))

    def _snapshot_list(self, con, sid):
        snap = self.zs._session_snapshot(con, sid, {"context_window": 200000})
        return (snap.get("sub") or {}).get("list") or []

    def test_batch_list_identical_to_per_task_path(self):
        # 批路径（默认）与强制逐任务路径（_sub_models_cost_rows 置全失败）输出逐字段全等
        batch = self._snapshot_list(self.con, MAIN)
        self.assertEqual(len(batch), 3)
        origin = self.zs._sub_models_cost_rows
        try:
            self.zs._sub_models_cost_rows = lambda con, sids: ({}, set(sids))
            per_task = self._snapshot_list(self.con, MAIN)
        finally:
            self.zs._sub_models_cost_rows = origin
        self.assertEqual(json_round(batch), json_round(per_task))
        for item in batch:
            self.assertIn("cost_usd", item)   # 两条路径都出费用与模型明细
            self.assertIn("models", item)

    def test_existing_filter_gap_pinned_both_sides(self):
        # 既有口径钉住：compact 行进单任务明细（明细不过滤 query_source）、不进父级汇总
        snap = self.zs._session_snapshot(self.con, MAIN, {"context_window": 200000})
        sub = snap.get("sub") or {}
        item_a = next(i for i in sub["list"] if i["sid"] == SUB_A)
        self.assertIn("compact-x", [m["model"] for m in item_a["models"]])
        summary_models = [m["model"] for m in (sub.get("models") or [])]
        self.assertNotIn("compact-x", summary_models)
        self.assertIn("glm-x", summary_models)

    def test_batch_chunks_bounded_by_500(self):
        self.assertEqual(self.zs._SUB_COST_BATCH, 500)
        sids = ["s%04d" % i for i in range(1200)]   # 500/500/200 三片
        stmts = []
        self.con.set_trace_callback(stmts.append)
        rows, failed = self.zs._sub_models_cost_rows(self.con, sids)
        self.con.set_trace_callback(None)
        chunks = [s for s in stmts if "session_id in (" in s and "group by session_id" in s]
        self.assertEqual(len(chunks), 3, [c[:80] for c in chunks])
        self.assertEqual(failed, set())
        self.assertEqual(set(rows), set())   # 这些 id 无行：不产生分组
        # 真实会话命中分片时按会话归组
        rows, failed = self.zs._sub_models_cost_rows(self.con, [SUB_A, SUB_B, SUB_C])
        self.assertEqual(failed, set())
        self.assertEqual(set(rows), {SUB_A, SUB_B, SUB_C})
        # 行序=GROUP BY 键升序（与原单会话查询一致）：compact-x < glm-x < wb-ghost-x
        self.assertEqual([tuple(r)[:2] for r in rows[SUB_A]],
                         [("compact-x", "p1"), ("glm-x", "p1"), ("wb-ghost-x", "p1")])

    def test_chunk_failure_isolated_and_falls_back(self):
        class _FailIn:
            def __init__(self, con):
                self._con = con

            def execute(self, sql, args=()):
                if "session_id in (" in sql:
                    raise sqlite3.OperationalError("injected boom")
                return self._con.execute(sql, args)

        rows, failed = self.zs._sub_models_cost_rows(_FailIn(self.con), [SUB_A, SUB_B])
        self.assertEqual(rows, {})
        self.assertEqual(failed, {SUB_A, SUB_B})
        # 片失败 → 逐任务回退，条目照常出费用/模型（隔离语义）
        origin = self.zs._sub_models_cost_rows
        try:
            self.zs._sub_models_cost_rows = lambda con, sids: ({}, set(sids))
            items = self._snapshot_list(self.con, MAIN)
        finally:
            self.zs._sub_models_cost_rows = origin
        for item in items:
            self.assertIn("cost_usd", item)

    def test_sub_item_falls_back_when_rows_defective(self):
        # 后处理层回退：cost_rows 形状异常（短元组）→ 回退逐任务查询，照常出明细并保留单任务速率桶
        r = (SUB_A, "agent", "a", 3, 1500, 100, 1500, 0, 0, T + 5000, T, 0, T)
        item = self.zs._sub_item(self.con, r, {}, {}, {}, {"glm-x": [500, 4000]},
                                 cost_rows=[("glm-x", "p1")])
        self.assertIn("cost_usd", item)
        self.assertIn("models", item)
        glm = next(m for m in item["models"] if m["model"] == "glm-x")
        self.assertEqual(glm["avg_tps"], 125.0)

    def test_models_cost_from_rows_matches_scope_models_cost(self):
        rows = [tuple(r) for r in self.con.execute(
            """select model_id, provider_id, count(*), coalesce(sum(computed_total_tokens),0),
                      coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                      coalesce(sum(cache_read_input_tokens),0), coalesce(sum(cache_creation_input_tokens),0)
               from model_usage where status='completed' and session_id=?
               group by model_id, provider_id""", (SUB_A,))]
        self.assertEqual(json_round(self.zs._models_cost_from_rows(rows, None)),
                         json_round(self.zs._scope_models_cost(
                             self.con, "session_id=?", (SUB_A,), None)))

    def test_no_pricing_module_skips_batch_query(self):
        # 价表模块缺失（旧运行目录 / 精简包）：字段整体省略，批取不发任何 SQL（与 _scope_models_cost 的早退同款）
        prev = self.zs._pricing
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            self.zs._pricing = None
            rows, failed = self.zs._sub_models_cost_rows(self.con, [SUB_A, SUB_B])
        finally:
            self.zs._pricing = prev
            self.con.set_trace_callback(None)
        self.assertEqual((rows, failed), ({}, set()))
        self.assertEqual(stmts, [])

    def test_empty_cost_rows_skip_query_and_match_per_task_path(self):
        # 空行列表（批里没有该会话的分组行）走同一后处理、不发 SQL；输出与逐任务路径逐字段相同
        sid = "sess_subagent_wp52d"   # 没有任何已完成行
        r = (sid, "agent", "d", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            batched = self.zs._sub_item(self.con, r, {}, {}, {}, None, cost_rows=[])
        finally:
            self.con.set_trace_callback(None)
        self.assertEqual(stmts, [])
        per_task = self.zs._sub_item(self.con, r, {}, {}, {}, None)
        self.assertEqual(json_round(batched), json_round(per_task))

    def test_subagent_model_rates_are_session_local_and_bucketed_once(self):
        # 48 个会话复用相同模型名但有不同速率，防止按模型汇总串到任务明细。
        count = 48
        sessions = []
        for i in range(count):
            sid = "sess_subagent_rate_%02d" % i
            sessions.append(sid)
            self.con.execute(
                "insert into session (id, project_id, slug, directory, title, version,"
                " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
                (sid, "p1", "rate-%02d" % i, "/w", "rate-%02d" % i,
                 "3.19.0", T + i, T + i, MAIN))
            for model, output in (("Shared-Rate-Model", 200 + i),
                                  ("unique-rate-%02d" % i, 100 + i)):
                self.con.execute(
                    "insert into model_usage (id, session_id, query_source, status, model_id,"
                    " provider_id, started_at, first_token_at, completed_at,"
                    " time_to_first_token_ms, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?)",
                    ("rate-%02d-%s" % (i, model), sid, "subagent", "completed", model,
                     "p1", T + i, T + i + 1000, T + i + 3000, 1000, output))
        unrated_sid = "sess_subagent_rate_unrated"
        self.con.execute(
            "insert into session (id, project_id, slug, directory, title, version,"
            " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
            (unrated_sid, "p1", "rate-unrated", "/w", "rate-unrated",
             "3.19.0", T + count, T + count, MAIN))
        self.con.execute(
            "insert into model_usage (id, session_id, query_source, status, model_id,"
            " provider_id, started_at, first_token_at, completed_at,"
            " time_to_first_token_ms, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?)",
            ("rate-unrated", unrated_sid, "subagent", "completed", "unrated-rate-model",
             "p1", None, None, T + count + 5000, None, 700))   # 无窗行（缺首字且缺 started_at）
        self.con.commit()

        class CountedRateMap(dict):
            def __init__(self, source):
                super().__init__(source)
                self.visited = 0

            def items(self):
                pairs = list(super().items())
                self.visited += len(pairs)
                return pairs

        bucket_visits = []
        item_visits = []
        received = {}
        cost_rows_by_sid = {}
        bucket = getattr(self.zs, "_bucket_sub_model_gen", None)
        sub_item = self.zs._sub_item

        if bucket is not None:
            def count_bucket_visits(source):
                counted = CountedRateMap(source)
                result = bucket(counted)
                bucket_visits.append(counted.visited)
                return result
            self.zs._bucket_sub_model_gen = count_bucket_visits

        def capture_sub_item(con, row, sub_tasks, sub_gen, sub_timing=None,
                             sid_model_gen=None, cost_rows=None):
            received[row[0]] = sid_model_gen
            counted = None if sid_model_gen is None else CountedRateMap(sid_model_gen)
            item_visits.append(counted)
            cost_rows_by_sid[row[0]] = cost_rows or []
            return sub_item(con, row, sub_tasks, sub_gen, sub_timing,
                            counted, cost_rows)

        self.zs._sub_item = capture_sub_item
        try:
            result = self.zs._session_snapshot(
                self.con, MAIN, {"context_window": 200000})["sub"]["list"]
        finally:
            if bucket is not None:
                self.zs._bucket_sub_model_gen = bucket
            self.zs._sub_item = sub_item

        expected_groups = count * 2 + 4  # 48×2 plus the four original child/model groups
        self.assertEqual((bucket_visits, [0 if item is None else item.visited for item in item_visits]),
                         ([expected_groups], [0] * (count + 4)))
        self.assertEqual(set(received),
                         set(sessions) | {SUB_A, SUB_B, SUB_C, unrated_sid})
        self.assertEqual(received[unrated_sid], {})
        legacy_map = CountedRateMap({(sid, model): parts
                                     for sid, by_model in received.items()
                                     for model, parts in by_model.items()})
        for sid in received:
            # 原 _sub_item 的逐任务字典推导：每个任务都扫描全部 (sid, model) 分组。
            {key[1]: value for key, value in legacy_map.items() if key[0] == sid}
        self.assertEqual(legacy_map.visited, (count + 4) * expected_groups)
        by_sid = {item["sid"]: item for item in result}
        for i, sid in enumerate(sessions):
            expected_keys = {"shared-rate-model", "unique-rate-%02d" % i}
            self.assertEqual(set(received[sid]), expected_keys)
            item_rates = {model["model"].lower(): model["avg_tps"]
                          for model in by_sid[sid]["models"]}
            self.assertEqual(item_rates, {
                "shared-rate-model": 100.0 + i / 2,
                "unique-rate-%02d" % i: 50.0 + i / 2,
            })
        self.assertTrue(all(all(isinstance(key, str) for key in mapping)
                            for mapping in received.values()))

        # 全部 52 个子任务完整条目仍与原平面映射按 SID 过滤后的逐模型明细逐字段相等。
        legacy = {}
        for row in self.con.execute(
                """select m.session_id, m.model_id, m.output_tokens, m.first_token_at,
                          m.completed_at, m.started_at, m.reasoning_tokens, m.provider_id
                   from model_usage m join session s on m.session_id=s.id
                   where s.parent_id=? and m.query_source in ('subagent','workflow_child')
                     and m.status='completed'""", (MAIN,)):
            gen_ms = self.zs._row_gen_ms(row)
            tokens = row["output_tokens"] or 0
            if (tokens > 0 and gen_ms and
                    self.zs._TPS_MIN_GEN_MS <= gen_ms < self.zs._TPS_MAX_GEN_MS):
                parts = legacy.setdefault((row["session_id"],
                                           (row["model_id"] or "").lower()), [0, 0])
                parts[0] += tokens
                parts[1] += gen_ms
        for sid in received:
            reference_rates = {model: parts for (owner, model), parts in legacy.items()
                               if owner == sid}
            expected_models, _ = self.zs._models_cost_from_rows(
                cost_rows_by_sid[sid], reference_rates)
            self.assertEqual(json_round(by_sid[sid]["models"]),
                             json_round(expected_models))
        unrated_model = next(model for model in by_sid[unrated_sid]["models"]
                             if model["model"] == "unrated-rate-model")
        self.assertEqual(unrated_model["avg_tps"], 0)

    def test_unrated_subagent_omits_avg_tps_when_parent_has_no_valid_rates(self):
        parent_sid = "sess_main_all_unrated"
        child_sid = "sess_subagent_all_unrated"
        self.con.executemany(
            "insert into session (id, project_id, slug, directory, title, version,"
            " time_created, time_updated, parent_id) values (?,?,?,?,?,?,?,?,?)",
            [(parent_sid, "p1", "all-unrated", "/w", "all-unrated", "3.19.0",
              T + 100, T + 100, None),
             (child_sid, "p1", "all-unrated-child", "/w", "all-unrated-child",
              "3.19.0", T + 101, T + 101, parent_sid)])
        self.con.execute(
            "insert into model_usage (id, session_id, query_source, status, model_id,"
            " provider_id, started_at, first_token_at, completed_at,"
            " time_to_first_token_ms, output_tokens) values (?,?,?,?,?,?,?,?,?,?,?)",
            ("all-unrated", child_sid, "subagent", "completed", "all-unrated-model",
             "p1", None, None, T + 5101, None, 700))   # 无窗行（缺首字且缺 started_at）
        self.con.commit()

        result = self._snapshot_list(self.con, parent_sid)
        child = next(item for item in result if item["sid"] == child_sid)
        model = next(model for model in child["models"]
                     if model["model"] == "all-unrated-model")
        self.assertNotIn("avg_tps", model)


def json_round(obj):
    import json
    return json.dumps(obj, ensure_ascii=False, sort_keys=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
