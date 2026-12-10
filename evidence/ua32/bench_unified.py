#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Usage Inspector 3.2 性能对比基准（Issue #862）。

合成库：1 主会话 + N 子会话（各 5 行 subagent model_usage）+ M 主轮；
冷路径 = 新建连接 + 清空模块缓存后单次 _session_snapshot；
热路径 = 同连接连续 30 次 _session_snapshot 取 p50/p95（进程内缓存命中形态，
等价常驻 serve 同帧重复会话）；SQL 计数 = set_trace_callback 单帧语句数。

用法：python3 bench_unified.py <repo-root> <out-json>
在「本 worktree（3.2 实现）」与「基线 6fa0d8fa worktree」各跑一次，对比输出。
"""
import json
import sqlite3
import sys
import time
from pathlib import Path

repo = Path(sys.argv[1]).resolve()
out = Path(sys.argv[2])
sys.path.insert(0, str(repo))
import zusage  # noqa: E402
import token_pricing  # noqa: E402

import tempfile
tmp = tempfile.TemporaryDirectory()
token_pricing.configure({"pricing": {"fetch": False}}, tmp.name)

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


def build(con, n_children):
    con.executescript(SESSION_DDL)
    con.execute(
        "insert into session (id, project_id, slug, directory, title, version,"
        " time_created, time_updated, parent_id) values ('sess_main','p1','m','/w','m','3.19.0',?,? ,NULL)",
        (T, T))
    rid = 0
    for i in range(n_children):
        sid = "sess_sub_%03d" % i
        con.execute(
            "insert into session (id, project_id, slug, directory, title, version,"
            " time_created, time_updated, parent_id) values (?,?,?,?,'sub','3.19.0',?,?, 'sess_main')",
            (sid, "p1", "s%03d" % i, "/w", T + i, T + i))
        for j in range(5):
            rid += 1
            con.execute(
                "insert into model_usage (id, session_id, turn_id, query_source, status,"
                " model_id, provider_id, started_at, first_token_at, completed_at,"
                " time_to_first_token_ms, duration_ms, input_tokens, output_tokens,"
                " cache_read_input_tokens, computed_total_tokens)"
                " values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                ("r%05d" % rid, sid, "turn_c%d" % j, "subagent", "completed",
                 "GLM-5.4", "account:x", T + j, T + j + 300, T + j + 2500,
                 300, 2200, 5000, 900, 4200, 5900))
    # 主会话 12 轮 × 3 行 main_turn + 1 个 Agent part（带 childSessionId）+ tool_usage 链
    rid += 1
    for t in range(12):
        con.execute(
            "insert into turn_usage (id, session_id, turn_id, status, model_request_count,"
            " tool_call_count, input_tokens, output_tokens, computed_total_tokens,"
            " duration_ms) values (?,?,?,?,?,?,?,?,?,?)",
            ("t%02d" % t, "sess_main", "turn_m%02d" % t, "completed", 3, 2,
             15000, 3000, 18000, 54000))
        for j in range(3):
            rid += 1
            con.execute(
                "insert into model_usage (id, session_id, turn_id, query_source, status,"
                " model_id, provider_id, started_at, first_token_at, completed_at,"
                " time_to_first_token_ms, duration_ms, input_tokens, output_tokens,"
                " cache_read_input_tokens, computed_total_tokens)"
                " values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                ("m%05d" % rid, "sess_main", "turn_m%02d" % t, "main_turn", "completed",
                 "GLM-5.4", "account:x", T + t * 10 + j, T + t * 10 + j + 400,
                 T + t * 10 + j + 3000, 400, 2600, 5000, 1000, 4000, 6000))
    import json as _json
    for i in range(min(n_children, 3)):
        data = _json.dumps({"type": "tool", "tool": "Agent", "callID": "call_%d" % i,
                            "metadata": {"childSessionId": "sess_sub_%03d" % i},
                            "state": {"input": {"description": "d"}, "output": ""}},
                           separators=(",", ":"))
        con.execute("insert into part (id, message_id, session_id, time_created, time_updated, data, sequence)"
                    " values (?,?,?,?,?,?,?)", ("p%d" % i, "msg1", "sess_main", T + i, T + i, data, i))
        con.execute("insert into tool_usage (id, session_id, tool_name, status, duration_ms, tool_call_id, turn_id)"
                    " values (?,?,?,?,?,?,?)",
                    ("tu%d" % i, "sess_main", "Agent", "completed", 100, "call_%d" % i, "turn_m11"))
    con.commit()


def pctl(xs, q):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * q))]


def run(n_children, label):
    con = sqlite3.connect(":memory:")
    con.row_factory = sqlite3.Row
    build(con, n_children)
    cfg = {"context_window": 200000}
    # 冷路径：全新连接（缓存未建立）
    con2 = sqlite3.connect(":memory:")
    con2.row_factory = sqlite3.Row
    build(con2, n_children)
    t0 = time.perf_counter()
    snap_cold = zusage._session_snapshot(con2, "sess_main", cfg)
    cold_ms = (time.perf_counter() - t0) * 1000
    has_au = snap_cold.get("agentUsage") is not None
    # 热路径：30 次连续（进程内缓存命中形态）
    xs = []
    for _ in range(30):
        t0 = time.perf_counter()
        zusage._session_snapshot(con, "sess_main", cfg)
        xs.append((time.perf_counter() - t0) * 1000)
    # SQL 计数：单帧语句数
    stmts = []
    con.set_trace_callback(stmts.append)
    zusage._session_snapshot(con, "sess_main", cfg)
    con.set_trace_callback(None)
    res = {
        "label": label, "children": n_children,
        "cold_ms": round(cold_ms, 2),
        "hot_p50_ms": round(pctl(xs, 0.5), 2),
        "hot_p95_ms": round(pctl(xs, 0.95), 2),
        "sql_statements_per_frame": len(stmts),
        "has_agentUsage": has_au,
    }
    con.close()
    con2.close()
    return res


results = []
for n in (0, 1, 8, 32, 100):
    results.append(run(n, "children=%d" % n))
out.write_text(json.dumps({"repo": str(repo), "results": results}, ensure_ascii=False, indent=1),
               encoding="utf-8")
print(json.dumps({"repo": str(repo), "results": results}, ensure_ascii=False, indent=1))
