#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""常驻泵每帧里子代理相关语句的查询计划守卫（2026-12-23，用户反馈「卡界面」排查批）。

背景：宿主 4.2.x 的 model_usage 带 query_source 单列索引，而 query_source 只有寥寥几个取值。
`_session_snapshot` 里「父会话的子代理行扫描」与「子代理范围模型费用」两条语句原本由
query_source 索引驱动：每帧把全库的子代理请求行扫一遍再按父会话过滤，耗时随历史总量线性增长
（真库实测 44–54 ms 与 36–45 ms，占热帧 SQL 耗时的 95%）。给 query_source 前置一元 +（不参与
索引约束）、子会话集合走 session 的 parent_id 子查询后，计划改走 (session_id, turn_id) 索引，
只读本父会话的子会话行（真库实测 2–14 ms 与 0.5–4.6 ms）。

真库上新旧语句的输出逐行同序（扫描语句显式钉 order by m.query_source, m.rowid——逐任务模型
明细按首次出现排序，依赖这个顺序）。本文件在宿主同构索引的夹具上钉住：计划不走 query_source、
结果与旧语句逐行同序、行序是时间序而不是 turn_id 序。

运行：python3 -B -m unittest discover -s tests -p 'test_*.py'
"""
import contextlib
import importlib.util
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.test_statusbar_rate import SCHEMA  # noqa: E402  （_session_snapshot 实际读取的表与列）

# 宿主 4.2.x 在 model_usage / session 上的索引（只列与本处计划相关的）
HOST_INDEXES = """
create index model_usage_query_source_idx on model_usage(query_source);
create index model_usage_session_turn_idx on model_usage(session_id, turn_id);
create index model_usage_started_model_idx on model_usage(started_at, provider_id, model_id);
create index session_parent_idx on session(parent_id);
"""
# 改动前的两条语句（参考实现：结果与行序的对照基准）
OLD_SCAN_SQL = """select m.session_id, m.output_tokens, m.first_token_at, m.completed_at,
                      m.started_at, m.reasoning_tokens, m.model_id, m.provider_id,
                      m.duration_ms, m.time_to_first_token_ms, m.turn_id,
                      m.input_tokens, m.cache_read_input_tokens,
                      m.cache_creation_input_tokens, m.computed_total_tokens
               from model_usage m join session s2 on m.session_id = s2.id
               where m.query_source in ('subagent','workflow_child') and s2.parent_id=? and m.status='completed'"""


def _cleanup(tmp):
    # Windows：刚关闭的连接或杀软扫描可能仍短暂持有库文件句柄，重试几轮
    for attempt in range(5):
        try:
            tmp.cleanup()
            return
        except OSError:
            time.sleep(0.2 * (attempt + 1))
    import shutil
    shutil.rmtree(tmp.name, ignore_errors=True)


def load_zusage():
    spec = importlib.util.spec_from_file_location("pump_query_plans_zusage", REPO / "zusage.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


zusage = load_zusage()


def sub_row(rid, sid, turn, model, started, completed, output):
    return (rid, sid, turn, "subagent", "sub-a", "account:test", model, "completed",
            started, started + 1000, completed, completed - started,
            (completed - started - 1000) if started is not None else None, 10, output, 0, 0, 0,
            output + 10, 0, 0, 0)


class SubagentQueryPlanTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(_cleanup, tmp)
        self.db = str(Path(tmp.name) / "db.sqlite")
        with contextlib.closing(sqlite3.connect(self.db)) as con:
            con.executescript(SCHEMA + "create table part (session_id text, data text, time_created integer, time_updated integer);"
                              + HOST_INDEXES)
            con.execute("insert into session (id, title) values ('s', 't')")
            con.execute("insert into session (id, title, parent_id) values ('sess_subagent_a1', 'a1', 's')")
            # 诱饵：别的父会话下的大量子代理行——旧计划会把它们全部扫一遍再过滤
            con.execute("insert into session (id, title, parent_id) values ('other', 'o', NULL)")
            con.execute("insert into session (id, title, parent_id) values ('sess_subagent_other', 'c', 'other')")
            base = 1_000_000
            # 本父会话的子会话：先用了 m-zeta（turn_b），后用 m-alpha（turn_a）——
            # 时间序与 turn_id 字典序相反，行序是不是时间序一测便知
            rows = [
                sub_row("sa1", "sess_subagent_a1", "turn_b", "m-zeta", base, base + 30000, 2000),
                sub_row("sa2", "sess_subagent_a1", "turn_a", "m-alpha", base + 30000, base + 50000, 1000),
            ]
            rows += [sub_row("o%04d" % i, "sess_subagent_other", "turn_o%d" % (i % 3), "m-decoy",
                             base + i * 10, base + i * 10 + 500, 1) for i in range(300)]
            con.executemany("insert into model_usage values (%s)" % ",".join("?" * 22), rows)
            con.commit()

    def connect(self):
        con = sqlite3.connect(self.db)
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        return con

    def traced_snapshot(self):
        """真实路径跑一遍 _session_snapshot，返回它在该连接上执行过的语句。"""
        con = self.connect()
        stmts = []
        con.set_trace_callback(stmts.append)
        try:
            zusage._session_snapshot(con, "s", {"context_window": 200000})
        finally:
            con.set_trace_callback(None)
        return con, stmts

    def plan(self, con, sql):
        return " | ".join(r[3] for r in con.execute("explain query plan " + sql))

    def scan_statement(self, stmts):
        hits = [s for s in stmts if "m.time_to_first_token_ms, m.turn_id" in s]
        self.assertEqual(len(hits), 1, "子代理行扫描语句应恰好执行一次，实测 %d" % len(hits))
        return hits[0]

    def cost_statement(self, stmts):
        hits = [s for s in stmts if "group by model_id, provider_id" in s and "parent_id" in s]
        self.assertEqual(len(hits), 1, "子代理范围模型费用语句应恰好执行一次，实测 %d（价表缺席时不执行？）" % len(hits))
        return hits[0]

    def test_scan_uses_the_session_index_not_query_source(self):
        con, stmts = self.traced_snapshot()
        sql = self.scan_statement(stmts)
        self.assertNotIn("join session s2", sql)
        self.assertIn("+m.query_source in ('subagent','workflow_child')", sql)
        self.assertIn("m.session_id in (select id from session where parent_id=", sql)
        detail = self.plan(con, sql)
        self.assertIn("session_id=", detail)
        self.assertNotIn("query_source=", detail)

    def test_scope_cost_uses_the_session_index_not_query_source(self):
        con, stmts = self.traced_snapshot()
        sql = self.cost_statement(stmts)
        self.assertIn("+query_source in ('subagent','workflow_child')", sql)
        detail = self.plan(con, sql)
        self.assertIn("session_id=", detail)
        self.assertNotIn("query_source=", detail)

    def test_old_statements_really_did_drive_on_query_source(self):
        # 对照：改动前的语句在这套索引上确实由 query_source 索引驱动（否则上面的守卫是空转）
        con = self.connect()
        detail = self.plan(con, OLD_SCAN_SQL.replace("parent_id=?", "parent_id='s'"))
        self.assertIn("query_source=", detail)
        old_cost = ("select model_id, provider_id, count(*), coalesce(sum(computed_total_tokens),0), coalesce(sum(input_tokens),0),"
                    " coalesce(sum(output_tokens),0), coalesce(sum(cache_read_input_tokens),0), coalesce(sum(cache_creation_input_tokens),0)"
                    " from model_usage where status='completed' and query_source in ('subagent','workflow_child')"
                    " and session_id in (select id from session where parent_id='s') group by model_id, provider_id")
        self.assertIn("query_source=", self.plan(con, old_cost))

    def test_scan_rows_equal_the_old_statement_in_the_same_order(self):
        con, stmts = self.traced_snapshot()
        sql = self.scan_statement(stmts)
        new_rows = [tuple(r) for r in con.execute(sql)]
        old_rows = [tuple(r) for r in con.execute(OLD_SCAN_SQL, ("s",))]
        self.assertEqual(len(old_rows), 2)
        self.assertEqual(new_rows, old_rows, "新语句须与旧语句逐行同序")
        # 行序是时间序（rowid 序）：先用的模型排前，不是 turn_id 字典序
        self.assertEqual([r[6] for r in new_rows], ["m-zeta", "m-alpha"])
        self.assertTrue(sql.rstrip().endswith("order by m.query_source, m.rowid"), sql[-80:])

    def test_scope_cost_groups_equal_the_old_statement(self):
        con, stmts = self.traced_snapshot()
        sql = self.cost_statement(stmts)
        new_rows = [tuple(r) for r in con.execute(sql)]
        old_sql = sql.replace("+query_source in", "query_source in", 1)
        self.assertNotEqual(old_sql, sql)
        old_rows = [tuple(r) for r in con.execute(old_sql)]
        self.assertEqual(len(old_rows), 2)   # m-zeta、m-alpha 两组；诱饵会话的行不在内
        self.assertEqual(new_rows, old_rows)
        self.assertEqual(sorted(r[0] for r in new_rows), ["m-alpha", "m-zeta"])

    def test_workflow_child_rows_come_after_subagent_rows(self):
        # 行序 (query_source, rowid)：与原计划（query_source 索引顺序）一致——
        # 即使 workflow_child 行更早，也排在 subagent 行之后
        with contextlib.closing(sqlite3.connect(self.db)) as w:
            w.execute("insert into model_usage values (%s)" % ",".join("?" * 22),
                      sub_row("wf0", "sess_subagent_a1", "turn_z", "m-wf", 900_000, 910_000, 5))
            w.commit()
        con, stmts = self.traced_snapshot()
        sql = self.scan_statement(stmts)
        rows = [tuple(r) for r in con.execute(sql)]
        self.assertEqual([r[6] for r in rows], ["m-zeta", "m-alpha", "m-wf"])
        self.assertEqual(rows, [tuple(r) for r in con.execute(OLD_SCAN_SQL, ("s",))])


if __name__ == "__main__":
    unittest.main()
