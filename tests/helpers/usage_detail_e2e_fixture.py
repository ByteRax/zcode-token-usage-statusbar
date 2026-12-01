# -*- coding: utf-8 -*-
"""usage-detail 端到端夹具：构建合成用量库（多会话 / 子代理 / 多 provider / turn_usage 部分缺行）。

用法：
    python3 tests/helpers/usage_detail_e2e_fixture.py <db_path> [--big N]

默认小夹具：3 个 session（主会话 s1/s2 + 子代理 sess_subagent_1）+ 约 73 行
model_usage（60 行等距 completed_at 供 keyset 翻页、aux 行、error 行、已删会话
ghost 的孤儿行、未知模型、多 provider）+ 1 行 turn_usage（s1 的翻页轮次 p0..p5
与 t9 故意无 turn_usage 行 → turn_fallback / turns 视图部分缺行）。
--big N：额外插入 N 行 model_usage（性能冒烟用，executemany 批量）。
schema 与 tests/test_usage_detail.py 的 _SCHEMA 同源。stdout 末行输出 "OK <path>"。
"""
import sqlite3
import sys
import time

NOW = int(time.time() * 1000)

_SCHEMA = """
CREATE TABLE session (
    id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, project_id TEXT,
    time_created INTEGER, time_updated INTEGER,
    summary_additions INTEGER, summary_deletions INTEGER, summary_files INTEGER
);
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
CREATE TABLE turn_usage (
    session_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, model_request_count INTEGER, model_retry_count INTEGER,
    tool_call_count INTEGER, tool_error_count INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
    cache_read_input_tokens INTEGER, cancelled_by_user INTEGER, context_exceeded INTEGER,
    error_type TEXT, user_message_id TEXT
);
"""

_ROW_SQL = ("INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id,"
            " model_id, status, started_at, first_token_at, completed_at, duration_ms,"
            " time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,"
            " cache_creation_input_tokens, cache_read_input_tokens, computed_total_tokens)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")


def build(path, big_rows=0):
    con = sqlite3.connect(path)
    con.executescript(_SCHEMA)
    con.executemany("INSERT INTO session VALUES (?,?,?,?,?,?,?,0,0,0)", [
        ("s1", None, "主会话一", "/proj", "proj", NOW - 86400000, NOW - 1000),
        ("s2", None, "主会话二", "/other", "proj2", NOW - 86400000, NOW - 2000),
        ("sess_subagent_1", "s1", "子任务", "/proj", "proj", NOW - 3600000, NOW - 3000),
    ])
    rows = []

    def row(rid, sid, turn, source="main_turn", provider="zhipu", model="glm-5.3",
            completed=NOW - 100000, inp=1000, out=200, reas=50, cr=600, cw=100,
            dur=2000, ttft=500, status="completed"):
        rows.append((rid, sid, turn, source, provider, model, status,
                     completed - dur, completed - ttft, completed, dur, ttft,
                     inp, out, reas, cw, cr, inp + out))

    # s1：60 行等距 completed_at（keyset 翻页：completed_at desc, id desc）
    base = NOW - 100000
    for i in range(60):
        row("r%04d" % i, "s1", "p%d" % (i // 10),
            "aux" if i == 5 else "main_turn",
            "zhipu" if i % 2 == 0 else "openai",
            "glm-flash" if i % 3 == 0 else "glm-5.3",
            base - i * 1000)
    # s1 最新完成轮 t9：无 turn_usage 行 → turn_fallback / turns 视图部分缺行
    row("t9a", "s1", "t9", provider="zhipu", model="glm-5.3", completed=NOW - 50000)
    # error 行：completed 视图全排除
    row("err1", "s1", "t8", completed=NOW - 60000, status="error")
    # 子代理会话（parent=s1）
    for i in range(3):
        row("sa%d" % i, "sess_subagent_1", "c%d" % i, provider="openai",
            model="claude-x", completed=NOW - 70000 - i * 1000)
    # 已删会话 ghost：model_usage 有行、session 无记录（LEFT JOIN 空标题）
    for i in range(2):
        row("gh%d" % i, "ghost", "g%d" % i, provider="zhipu",
            model="zz-unknown-model-xyz", completed=NOW - 80000 - i * 1000)
    # s2：另一项目（projects 视图多项目）
    for i in range(5):
        row("s2_%d" % i, "s2", "q%d" % i, provider="anthropic", model="claude-x",
            completed=NOW - 90000 - i * 1000)
    con.executemany(_ROW_SQL, rows)
    # s1 有一行 turn_usage（t1，带 user_message_id）；p* / t9 缺行是故意的
    con.execute(
        "INSERT INTO turn_usage VALUES (?,?,?,?,?,?,?,0,1,0,?,?,?,?,0,0,NULL,?)",
        ("s1", "t1", "completed", NOW - 200000, NOW - 197000, 3000, 2,
         1000, 200, 50, 600, "um1"))
    if big_rows:
        batch = []
        for i in range(big_rows):
            started = NOW - 1000000 - i * 10
            batch.append(("b%06d" % i, "s1", "b%d" % (i // 5), "main_turn",
                          "zhipu" if i % 2 == 0 else "openai",
                          "glm-flash" if i % 3 == 0 else "glm-5.3", "completed",
                          started, started + 400, started + 2000, 2000, 400,
                          900 + i % 50, 150 + i % 30, 20, 500, 300,
                          1050 + i % 80))
            if len(batch) >= 20000:
                con.executemany(_ROW_SQL, batch)
                batch = []
        if batch:
            con.executemany(_ROW_SQL, batch)
    con.commit()
    con.close()
    print("OK " + path)


def main(argv):
    path = argv[1] if len(argv) > 1 else None
    if not path:
        print("usage: usage_detail_e2e_fixture.py <db_path> [--big N]", file=sys.stderr)
        return 2
    big_rows = 0
    if "--big" in argv:
        big_rows = int(argv[argv.index("--big") + 1])
    build(path, big_rows)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
