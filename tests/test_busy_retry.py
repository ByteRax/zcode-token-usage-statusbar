#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""读库忙锁的静默重试与对外文案（2026-12-23，用户反馈「Linux 一直报 database is locked」排查批）。

WAL 库上读连接撞到 "database is locked"，几乎都是宿主提交 / 检查点 / 恢复的瞬时占用。此前各入口
第一次撞锁就把 SQLite 原话报出去：状态条徽标（serve 的 error 载荷）、明细弹窗（db_locked）、
MCP 工具回文（还会给它附上「库结构变了」的误导提示）。现在：

- usage_stats.is_busy_error：忙锁判定——先认 sqlite_errorcode（SQLITE_BUSY / SQLITE_LOCKED 及扩展码），
  没有错误码再按完整报文匹配，不用裸子串。
- zusage.retry_on_busy：短退避重试，只重试忙锁；非忙锁异常原样立即抛出。
- connect()：打开阶段的忙锁重试。
- _open_ro_probe：工具用量 / 宠物事件 / 用量明细三个打开入口共用，忙锁重试三轮（3s / 1s / 1s），
  仍忙才按各入口既有枚举 reason 报不可用；库级错误映射不变。
- serve()：查询期忙锁原样重试一次；仍忙回可读文案，不出 SQLite 原话。
- usage_mcp：工具调用忙锁重试；仍忙回「暂时被宿主占用」而不是「库结构变了」。

运行：python3 -B -m unittest discover -s tests -p 'test_*.py'
"""
import contextlib
import importlib.util
import io
import json
import sqlite3
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import usage_stats as us  # noqa: E402
from tests.helpers.py_test_support import load_module  # noqa: E402

BUSY = sqlite3.OperationalError("database is locked")
# snapshot 全链实际读取的表（与 test_serve_conn_reuse 同款）
SCHEMA = """
create table session (id text primary key, title text, parent_id text, time_created integer,
  summary_additions integer, summary_deletions integer, summary_files integer);
create table model_usage (id text primary key, session_id text, turn_id text, query_source text,
  agent text, provider_id text, model_id text, status text, started_at integer, first_token_at integer,
  completed_at integer, duration_ms integer, time_to_first_token_ms integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, tool_call_count integer,
  retry_count integer, context_exceeded integer);
create table turn_usage (session_id text, turn_id text, status text, model_request_count integer,
  model_retry_count integer, tool_call_count integer, tool_error_count integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, duration_ms integer,
  time_to_first_token_ms integer);
create table tool_usage (session_id text, tool_name text, status text, duration_ms integer);
"""


zusage = load_module("zusage_busy_retry", REPO / "zusage.py")

# 进程内 serve 会起价表同步线程（真请求 models.dev 并写 pricing-cache.json）：回归不出网（CV-81）
_NO_PRICING_REFRESH = None


def setUpModule():
    global _NO_PRICING_REFRESH
    if zusage._pricing is None:
        return   # 导不到 token_pricing 时 serve 本就不刷新价表
    _NO_PRICING_REFRESH = mock.patch.object(zusage._pricing, "start_refresh", return_value=None)
    _NO_PRICING_REFRESH.start()


def tearDownModule():
    global _NO_PRICING_REFRESH
    if _NO_PRICING_REFRESH is not None:
        _NO_PRICING_REFRESH.stop()
        _NO_PRICING_REFRESH = None


def _cleanup(tmp):
    for attempt in range(5):
        try:
            tmp.cleanup()
            return
        except OSError:
            time.sleep(0.2 * (attempt + 1))


def raising(sequence):
    """mock side_effect 用：逐次抛出序列里的异常、原样返回其它对象（序列用尽后抛 BUSY）。
    别让 side_effect 的 lambda 直接 pop 出异常实例——那会被当成返回值，mock 并不会抛。"""
    seq = list(sequence)

    def fn(*args, **kwargs):
        item = seq.pop(0) if seq else BUSY
        if isinstance(item, Exception):
            raise item
        return item
    return fn


class BusyClassifierTests(unittest.TestCase):
    def test_busy_family(self):
        for text in ("database is locked", "database table is locked", "database is busy",
                     "database schema is locked", "SQLITE_BUSY"):
            self.assertTrue(us.is_busy_error(sqlite3.OperationalError(text)), text)
            self.assertTrue(us.is_busy_error(text), text)

    def test_not_busy(self):
        for exc in (sqlite3.OperationalError("no such table: model_usage"),
                    sqlite3.DatabaseError("file is not a database"),
                    sqlite3.OperationalError("unable to open database file"), ValueError("bad path"),
                    None, "", RuntimeError("x")):
            self.assertFalse(us.is_busy_error(exc), repr(exc))

    def test_bare_words_in_other_messages_are_not_busy(self):
        # 路径或对象名里带 locked / busy 的非忙锁报文：不该被当成忙锁去重试，也不该被换成「库正忙」
        for text in ("unable to open database file: /home/u/locked/db.sqlite",
                     "unable to open database file: C:\\Users\\busy\\db.sqlite",
                     "no such table: busy_rates", "database disk image is malformed (page locked)",
                     "SQLITE_BUSY_LOOKUP", "table_locked_v2: no such table"):
            self.assertFalse(us.is_busy_error(sqlite3.OperationalError(text)), text)
            self.assertFalse(us.is_busy_error(text), text)

    def test_numeric_error_code_wins(self):
        # Python 3.11+ 的驱动把数字错误码写进异常：有码只认码（SQLITE_BUSY 5 / SQLITE_LOCKED 6 及扩展码）
        for code, expected in ((5, True), (6, True), (261, True), (517, True), (262, True),
                               (1, False), (14, False), (11, False)):
            exc = sqlite3.OperationalError("database is locked")
            exc.sqlite_errorcode = code
            self.assertIs(us.is_busy_error(exc), expected, code)
        looks_busy = sqlite3.OperationalError("unable to open database file: /x/locked/db.sqlite")
        looks_busy.sqlite_errorcode = 5
        self.assertTrue(us.is_busy_error(looks_busy), "错误码说是忙锁就算，即使报文不像")
        code_only = sqlite3.OperationalError("x")
        code_only.sqlite_errorcode = True   # 布尔不算错误码
        self.assertFalse(us.is_busy_error(code_only))

    def test_real_driver_errors(self):
        # 真实驱动写进异常的错误码：另一条连接持有写锁时是 SQLITE_BUSY，别的错误不是
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(_cleanup, tmp)
        p = str(Path(tmp.name) / "t.db")
        holder = sqlite3.connect(p)
        self.addCleanup(holder.close)
        holder.execute("create table t (x)")
        holder.execute("insert into t values (1)")
        holder.commit()
        holder.execute("begin immediate")            # 持有写锁（回滚日志库：别的连接的写入立刻撞锁）
        holder.execute("insert into t values (2)")
        other = sqlite3.connect(p, timeout=0.05)
        self.addCleanup(other.close)
        with self.assertRaises(sqlite3.OperationalError) as ctx:
            other.execute("insert into t values (3)")
        self.assertTrue(us.is_busy_error(ctx.exception), repr(ctx.exception))
        with self.assertRaises(sqlite3.OperationalError) as ctx2:
            other.execute("select * from nosuch")
        self.assertFalse(us.is_busy_error(ctx2.exception), repr(ctx2.exception))
        holder.rollback()


class Fixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(_cleanup, tmp)
        self.root = Path(tmp.name)
        self.db = self.root / "db.sqlite"
        with contextlib.closing(sqlite3.connect(str(self.db))) as con:
            con.executescript("create table t (id integer primary key, v text); insert into t values (1, 'a');")
        self.z = zusage
        self.sleeps = []
        patcher = mock.patch.object(self.z.time, "sleep", lambda s: self.sleeps.append(s))
        patcher.start()
        self.addCleanup(patcher.stop)


class RetryHelperTests(Fixture):
    def test_retries_busy_then_returns(self):
        calls = []
        results = [BUSY, sqlite3.OperationalError("database table is locked"), "ok"]

        def fn():
            calls.append(1)
            r = results[len(calls) - 1]
            if isinstance(r, Exception):
                raise r
            return r
        self.assertEqual(self.z.retry_on_busy(fn), "ok")
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.sleeps, [0.15, 0.3])

    def test_raises_last_busy_after_attempts(self):
        calls = []
        last = sqlite3.OperationalError("database is locked (final)")

        def fn():
            calls.append(1)
            raise last if len(calls) == 3 else BUSY
        with self.assertRaises(sqlite3.OperationalError) as ctx:
            self.z.retry_on_busy(fn)
        self.assertIs(ctx.exception, last, "抛最后一次的异常")
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.sleeps, [0.15, 0.3])

    def test_non_busy_errors_are_not_retried(self):
        calls = []

        def fn():
            calls.append(1)
            raise sqlite3.OperationalError("no such table: x")
        with self.assertRaises(sqlite3.OperationalError):
            self.z.retry_on_busy(fn)
        self.assertEqual(calls, [1])
        self.assertEqual(self.sleeps, [])

    def test_non_sqlite_errors_pass_through(self):
        def fn():
            raise RuntimeError("adapter not registered")
        with self.assertRaises(RuntimeError):
            self.z.retry_on_busy(fn)
        self.assertEqual(self.sleeps, [])

    def test_inline_fallback_matches_shared_classifier(self):
        # 远端单文件直跑没有 usage_stats：内联兜底与共享实现同判
        for text in ("database is locked", "database is busy", "database table is locked", "no such table",
                     "unable to open database file: /home/u/locked/db.sqlite", "SQLITE_LOCKED", ""):
            with mock.patch.object(self.z, "_shared_is_busy_error", None):
                inline = self.z._is_busy_error(sqlite3.OperationalError(text))
            self.assertEqual(inline, us.is_busy_error(text), text)
        coded = sqlite3.OperationalError("x")
        coded.sqlite_errorcode = 5
        with mock.patch.object(self.z, "_shared_is_busy_error", None):
            self.assertTrue(self.z._is_busy_error(coded), "内联兜底同样先认错误码")
        not_coded = sqlite3.OperationalError("database is locked")
        not_coded.sqlite_errorcode = 14
        with mock.patch.object(self.z, "_shared_is_busy_error", None):
            self.assertFalse(self.z._is_busy_error(not_coded))

    def test_connect_retries_busy_opens(self):
        con = types.SimpleNamespace(close=lambda: None)
        opens = [BUSY, BUSY, con]
        with mock.patch.object(self.z, "resolve_host", return_value="zcode"), \
                mock.patch.object(self.z, "_adapter_open", side_effect=raising(opens)) as adapter:
            got = self.z.connect()
        self.assertIs(got, con)
        self.assertEqual(adapter.call_count, 3)

    def test_connect_non_busy_failure_is_immediate(self):
        with mock.patch.object(self.z, "resolve_host", return_value="zcode"), \
                mock.patch.object(self.z, "_adapter_open", side_effect=sqlite3.OperationalError("no such table")) as adapter:
            with self.assertRaises(sqlite3.OperationalError):
                self.z.connect()
        self.assertEqual(adapter.call_count, 1)
        self.assertEqual(self.sleeps, [])

    def test_connect_missing_adapter_still_fail_closed(self):
        with mock.patch.object(self.z, "resolve_host", return_value="zcode"), \
                mock.patch.object(self.z, "_adapter_open", return_value=None):
            with self.assertRaises(RuntimeError):
                self.z.connect()


class OpenProbeTests(Fixture):
    def setUp(self):
        super().setUp()
        self.real_connect = sqlite3.connect

    def connect_script(self, outcomes):
        """按脚本逐次生效：异常则抛，'real'（或脚本用尽）则交还真 connect，其它对象原样返回；
        记录每次的 timeout。"""
        calls = []
        outcomes = list(outcomes)

        def fake_connect(*args, **kwargs):
            calls.append(kwargs.get("timeout"))
            outcome = outcomes.pop(0) if outcomes else "real"
            if isinstance(outcome, Exception):
                raise outcome
            return self.real_connect(*args, **kwargs) if outcome == "real" else outcome
        return calls, fake_connect

    raising = staticmethod(raising)

    def test_success_sets_row_factory_and_query_only(self):
        con, err = self.z._open_ro_probe(self.db)
        self.assertIsNone(err)
        try:
            self.assertIs(con.row_factory, sqlite3.Row)
            self.assertEqual(con.execute("PRAGMA query_only").fetchone()[0], 1)
            self.assertEqual(con.execute("select v from t").fetchone()["v"], "a")
        finally:
            con.close()

    def test_without_row_factory(self):
        con, err = self.z._open_ro_probe(self.db, "db_missing", row_factory=False)
        self.assertIsNone(err)
        try:
            self.assertIsNone(con.row_factory)
            self.assertEqual(con.execute("select count(*) from sqlite_master").fetchone()[0], 1)
        finally:
            con.close()

    def test_busy_twice_then_success_retries_with_short_timeouts(self):
        calls, fake = self.connect_script([BUSY, sqlite3.OperationalError("database is locked")])
        with mock.patch.object(sqlite3, "connect", fake):
            con, err = self.z._open_ro_probe(self.db, "db_locked")
        self.assertIsNone(err)
        con.close()
        self.assertEqual(calls, [3, 1, 1])
        self.assertEqual(self.sleeps, [0.15, 0.3])

    def test_persistent_busy_reports_reason_after_three_attempts(self):
        calls, fake = self.connect_script([BUSY, BUSY, BUSY, BUSY])
        with mock.patch.object(sqlite3, "connect", fake):
            self.assertEqual(self.z._open_ro_probe(self.db, "db_locked"), (None, "db_locked"))
        self.assertEqual(calls, [3, 1, 1], "恰三轮，不多试")

    def test_non_busy_open_failure_is_not_retried(self):
        calls, fake = self.connect_script([sqlite3.OperationalError("unable to open database file")])
        with mock.patch.object(sqlite3, "connect", fake):
            self.assertEqual(self.z._open_ro_probe(self.db, "db_locked"), (None, "db_locked"))
        self.assertEqual(calls, [3])
        self.assertEqual(self.sleeps, [])

    def test_open_failure_mentioning_locked_is_not_retried(self):
        calls, fake = self.connect_script(
            [sqlite3.OperationalError("unable to open database file: /home/u/locked/db.sqlite")])
        with mock.patch.object(sqlite3, "connect", fake):
            self.assertEqual(self.z._open_ro_probe(self.db, "db_locked"), (None, "db_locked"))
        self.assertEqual(calls, [3], "不是忙锁：不重试")
        self.assertEqual(self.sleeps, [])

    def test_database_level_error_maps_to_db_reason(self):
        db_error = sqlite3.DatabaseError("file is not a database")
        calls, fake = self.connect_script([db_error, db_error])
        with mock.patch.object(sqlite3, "connect", fake):
            self.assertEqual(self.z._open_ro_probe(self.db, "db_locked", "internal"), (None, "internal"))
            self.assertEqual(self.z._open_ro_probe(self.db, "db_missing"), (None, "db_missing"),
                             "未给 db_reason 时同 reason")
        self.assertEqual(calls, [3, 3])
        # 捕获面统一为 sqlite3.Error：InterfaceError 这类非 DatabaseError 的错误原先在两个入口会外抛，
        # 现在同样按不可用回报（见 _open_ro_probe 的说明）
        with mock.patch.object(sqlite3, "connect", side_effect=sqlite3.InterfaceError("bad connection")):
            self.assertEqual(self.z._open_ro_probe(self.db, "db_locked", "internal"), (None, "internal"))
            self.assertEqual(self.z._open_ro_probe(self.db, "db_missing"), (None, "db_missing"))

    def test_failed_probe_closes_the_connection(self):
        con = mock.MagicMock()
        con.execute.side_effect = BUSY
        with mock.patch.object(sqlite3, "connect", return_value=con):
            self.assertEqual(self.z._open_ro_probe(self.db, "db_locked"), (None, "db_locked"))
        self.assertEqual(con.close.call_count, 3, "每次失败都关掉那条连接")

    def test_probe_failure_midway_then_success(self):
        dead = mock.MagicMock()
        dead.execute.side_effect = [None, BUSY]   # query_only 成功、探测语句撞锁
        calls, fake = self.connect_script([dead])
        with mock.patch.object(sqlite3, "connect", fake):
            con, err = self.z._open_ro_probe(self.db, "db_locked")
        self.assertIsNone(err)
        con.close()
        self.assertEqual(dead.close.call_count, 1)

    def test_entry_points_keep_their_reason_mapping(self):
        with mock.patch.object(self.z, "zcode_db_path", return_value=self.db):
            with mock.patch.object(sqlite3, "connect", side_effect=sqlite3.DatabaseError("file is not a database")):
                self.assertEqual(self.z._tool_usage_open(), (None, "internal"))
                self.assertEqual(self.z._ud_open(), (None, "db_missing"))
                self.assertEqual(self.z._pet_events_open_ro(self.db), (None, "db_error"))
        missing = self.root / "nowhere.sqlite"
        self.assertEqual(self.z._pet_events_open_ro(missing), (None, "db_missing"))
        with mock.patch.object(self.z, "zcode_db_path", return_value=missing):
            self.assertEqual(self.z._tool_usage_open(), (None, "db_missing"))
            self.assertEqual(self.z._ud_open(), (None, "db_missing"))

    def test_entry_points_retry_busy_then_succeed(self):
        calls, fake = self.connect_script([BUSY])
        with mock.patch.object(sqlite3, "connect", fake), mock.patch.object(self.z, "zcode_db_path", return_value=self.db):
            con, err = self.z._tool_usage_open()
        self.assertIsNone(err)
        con.close()
        self.assertEqual(calls, [3, 1])
        self.assertEqual(self.sleeps, [0.15])


class ServeBusyTests(Fixture):
    def setUp(self):
        super().setUp()
        with contextlib.closing(sqlite3.connect(str(self.db))) as con:
            con.executescript(SCHEMA)
            con.execute("insert into session (id, title) values ('s1', 't')")
            con.commit()
        self.connects = []
        real_connect = self.z.connect

        def counting_connect():
            self.connects.append(1)
            return real_connect()
        for patcher in (mock.patch.object(self.z, "DB_PATH", self.db),
                        mock.patch.object(self.z, "connect", counting_connect)):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.z._AGG_CACHE.clear()

    def run_serve(self, lines):
        out = io.StringIO()
        stdin = io.StringIO("".join(lines))
        with mock.patch.object(self.z.sys, "stdin", stdin), mock.patch.object(self.z.sys, "stdout", out):
            self.z.serve()
        return [json.loads(x) for x in out.getvalue().splitlines()]

    def snapshot_script(self, outcomes):
        real = self.z.snapshot
        calls = []
        outcomes = list(outcomes)

        def fake(*args, **kwargs):
            calls.append(1)
            outcome = outcomes.pop(0) if outcomes else "real"
            if isinstance(outcome, Exception):
                raise outcome
            return real(*args, **kwargs)
        return calls, fake

    def test_transient_busy_is_retried_silently(self):
        calls, fake = self.snapshot_script([BUSY])
        with mock.patch.object(self.z, "snapshot", fake):
            payloads = self.run_serve(["\n", ""])
        self.assertEqual(len(payloads), 1)
        self.assertNotIn("error", payloads[0], "一次瞬时忙锁不该变成失败帧")
        self.assertEqual(len(calls), 2, "原样重试一次")
        self.assertEqual(self.sleeps, [0.15])

    def test_persistent_busy_reports_readable_notice_not_sqlite_text(self):
        calls, fake = self.snapshot_script([BUSY, BUSY])
        with mock.patch.object(self.z, "snapshot", fake):
            payloads = self.run_serve(["\n", ""])
        self.assertEqual(len(payloads), 1)
        self.assertEqual(payloads[0], {"error": "用量库正忙（宿主正在写入）"})
        text = json.dumps(payloads, ensure_ascii=False)
        self.assertNotIn("database is locked", text)
        self.assertNotIn("locked", text)
        self.assertEqual(len(calls), 2, "只重试一次")
        self.assertEqual(self.sleeps, [0.15])

    def test_non_busy_error_mentioning_locked_keeps_its_raw_text(self):
        calls, fake = self.snapshot_script(
            [sqlite3.OperationalError("unable to open database file: /home/u/locked/db.sqlite")])
        with mock.patch.object(self.z, "snapshot", fake):
            payloads = self.run_serve(["\n", ""])
        self.assertEqual(payloads, [{"error": "unable to open database file: /home/u/locked/db.sqlite"}])
        self.assertEqual(len(calls), 1, "不是忙锁：不重试、不换成「库正忙」")
        self.assertEqual(self.sleeps, [])

    def test_english_notice(self):
        with mock.patch.object(self.z, "_LANG", "en"):
            self.assertEqual(self.z.busy_notice(), "The usage database is busy (the host is writing)")

    def test_non_busy_errors_are_reported_as_before_without_retry(self):
        calls, fake = self.snapshot_script([ValueError("query must be an object")])
        with mock.patch.object(self.z, "snapshot", fake):
            payloads = self.run_serve(["\n", ""])
        self.assertEqual(payloads, [{"error": "query must be an object"}])
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.sleeps, [])

    def test_retry_runs_on_a_fresh_connection(self):
        calls, fake = self.snapshot_script([BUSY])
        seen = []
        real_connect = self.z.connect

        def tagged_connect():
            con = real_connect()
            seen.append(con)
            return con
        with mock.patch.object(self.z, "snapshot", fake), mock.patch.object(self.z, "connect", tagged_connect):
            payloads = self.run_serve(["\n", ""])
        self.assertNotIn("error", payloads[0])
        self.assertEqual(len(seen), 2, "出错的那条连接被弃用，重试用新连接")

    def test_bad_request_line_is_not_treated_as_busy(self):
        payloads = self.run_serve(["{not json}\n", ""])
        self.assertTrue(payloads[0].get("error"))
        self.assertEqual(self.sleeps, [])


def load_usage_mcp():
    return load_module("usage_mcp_busy_retry", REPO / "usage_mcp.py")


class McpBusyTests(unittest.TestCase):
    """usage_mcp 的 tools/call：忙锁重试；仍忙回可读文案，不附「库结构变了」的提示。"""

    def setUp(self):
        self.mcp = load_usage_mcp()
        self.z = self.mcp.zusage
        self.sleeps = []
        patcher = mock.patch.object(self.z.time, "sleep", lambda s: self.sleeps.append(s))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.con = types.SimpleNamespace(close=lambda: None)

    def call(self):
        class _Stdin:
            def __iter__(self):
                return iter(['{"jsonrpc":"2.0","id":7,"method":"tools/call","params":'
                             '{"name":"token_usage","arguments":{"scope":"today"}}}\n'])
        buf = io.StringIO()
        with mock.patch.object(sys, "stdin", _Stdin()), contextlib.redirect_stdout(buf):
            self.mcp.main()
        lines = [json.loads(x) for x in buf.getvalue().splitlines() if x.strip()]
        self.assertEqual(len(lines), 1)
        return lines[0]

    def test_transient_busy_is_retried(self):
        outcomes = [BUSY, BUSY, self.con]
        with mock.patch.object(self.z, "connect", side_effect=raising(outcomes)), \
                mock.patch.object(self.z, "render_today", lambda c: "ok"):
            reply = self.call()
        self.assertEqual(reply["result"]["isError"], False)
        self.assertEqual(reply["result"]["content"][0]["text"], "ok")
        self.assertEqual(self.sleeps, [0.15, 0.3])

    def test_persistent_busy_gives_calm_text_without_schema_hint(self):
        with mock.patch.object(self.z, "connect", side_effect=BUSY), \
                mock.patch.object(self.z, "render_today", lambda c: "ok"):
            reply = self.call()
        text = reply["result"]["content"][0]["text"]
        self.assertTrue(reply["result"]["isError"])
        self.assertIn("暂时被宿主占用", text)
        self.assertIn("不是库损坏或结构变更", text)
        self.assertNotIn("database is locked", text)
        self.assertNotIn("升级改了用量库结构", text, "忙锁不是库结构漂移")

    def test_non_busy_error_mentioning_locked_is_not_retried_or_reworded(self):
        msg = "unable to open database file: /home/u/locked/db.sqlite"
        with mock.patch.object(self.z, "connect", side_effect=sqlite3.OperationalError(msg)), \
                mock.patch.object(self.z, "render_today", lambda c: "ok"):
            reply = self.call()
        text = reply["result"]["content"][0]["text"]
        self.assertIn(msg, text)
        self.assertNotIn("暂时被宿主占用", text)
        self.assertEqual(self.sleeps, [])

    def test_non_busy_operational_error_keeps_schema_hint(self):
        with mock.patch.object(self.z, "connect", side_effect=sqlite3.OperationalError("no such table: model_usage")), \
                mock.patch.object(self.z, "render_today", lambda c: "ok"):
            reply = self.call()
        text = reply["result"]["content"][0]["text"]
        self.assertTrue(reply["result"]["isError"])
        self.assertIn("查询失败: no such table: model_usage", text)
        self.assertIn("升级改了用量库结构", text)
        self.assertEqual(self.sleeps, [], "非忙锁不重试")

    def test_old_zusage_without_retry_helper_still_answers(self):
        # 热文件分批部署：usage_mcp 先于 zusage 到位时退回直接查询
        with mock.patch.object(self.z, "retry_on_busy", new=None), \
                mock.patch.object(self.z, "connect", return_value=self.con), \
                mock.patch.object(self.z, "render_today", lambda c: "plain"):
            reply = self.call()
        self.assertEqual(reply["result"]["content"][0]["text"], "plain")


if __name__ == "__main__":
    unittest.main()
