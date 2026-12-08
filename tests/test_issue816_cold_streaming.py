# -*- coding: utf-8 -*-
import copy
import gc
import os
import sqlite3
import tempfile
import time
import unittest
import weakref
import zoneinfo
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module
from tests.test_incremental_agg import _anchor, _insert_usage, _make_db, _unpack_sd


zusage = load_module("issue816_cold_streaming_zusage", "zusage.py")


def setUpModule():
    if zusage._pricing is not None:
        zusage._pricing.start_refresh = lambda *args, **kwargs: None


class _StreamFailure(sqlite3.OperationalError):
    pass


class _TrackingCursor:
    def __init__(self, cursor, owner, fail_after=None, on_first_row=None):
        self._cursor = cursor
        self._owner = owner
        self._fail_after = fail_after
        self._on_first_row = on_first_row
        self._seen = 0
        self.closed = False
        owner.cursors.append(self)

    def __iter__(self):
        return self

    def __next__(self):
        if self._fail_after is not None and self._seen >= self._fail_after:
            raise _StreamFailure("injected mid-stream")
        row = next(self._cursor)
        self._seen += 1
        if self._seen == 1 and self._on_first_row is not None:
            self._on_first_row()
        return row

    def fetchone(self):
        return self._cursor.fetchone()

    def fetchall(self):
        return [row for row in self]

    def close(self):
        self.closed = True
        self._cursor.close()

    def __del__(self):
        if not self.closed:
            try:
                self.close()
            except sqlite3.Error:
                pass

    def __getattr__(self, name):
        return getattr(self._cursor, name)


class _StreamingConnection:
    def __init__(self, con, sql_fragment, fail_after=None, on_first_row=None):
        self._con = con
        self._sql_fragment = sql_fragment
        self._fail_after = fail_after
        self._on_first_row = on_first_row
        self.cursors = []

    def execute(self, sql, params=()):
        cursor = self._con.execute(sql, params)
        if self._sql_fragment in sql:
            return _TrackingCursor(
                cursor, self, fail_after=self._fail_after,
                on_first_row=self._on_first_row)
        return cursor

    def __getattr__(self, name):
        return getattr(self._con, name)


class ColdStreamingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="issue816-cold-streaming-")
        self.addCleanup(self.tmp.cleanup)
        self.db_path = str(Path(self.tmp.name) / "usage.sqlite")
        self.con = _make_db(self.db_path)
        self.addCleanup(self.con.close)
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                     "_SESS_CACHE", "_SESS_WM", "_SESS_REV", "_SPEED_CACHE", "_SPEED_WM",
                     "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM", "_INCR_STATES"):
            cache = getattr(zusage, name)
            cache.clear()
            self.addCleanup(cache.clear)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)

    def _session(self, sid, project="p1", directory="/repo", parent=None):
        self.con.execute(
            "insert into session (id,title,parent_id,project_id,directory) values (?,?,?,?,?)",
            (sid, sid, parent, project, directory))

    def _many(self, rows, con=None):
        con = con or self.con
        con.executemany(
            """insert into model_usage (
                id,session_id,turn_id,model_id,provider_id,status,query_source,
                input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,
                cache_creation_input_tokens,computed_total_tokens,tool_call_count,retry_count,
                duration_ms,time_to_first_token_ms,started_at,first_token_at,completed_at
            ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
        con.commit()

    def _row(self, uid, sid, tid, ct, outp=100, inp=60, qs="main_turn", rowid=None):
        started = ct - 1000 if ct is not None else None
        first_token = ct - 500 if ct is not None else None
        values = [
            uid, sid, tid, "GLM-X", "account:test", "completed", qs,
            inp, outp, 0, 0, 0, inp + outp, 1, 0,
            1000, 200, started, first_token, ct,
        ]
        if rowid is not None:
            values.insert(0, rowid)
        return values

    def _snapshot_all(self, anchor_ms):
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                     "_SESS_CACHE", "_SESS_WM", "_SESS_REV", "_SPEED_CACHE", "_SPEED_WM",
                     "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM"):
            getattr(zusage, name).clear()
        day = zusage._day_start(datetime.fromtimestamp(anchor_ms / 1000.0))
        start_ms = zusage._epoch_ms(day)
        end_ms = zusage._epoch_ms(day + timedelta(days=1))
        return {
            "scan": sorted(tuple(row) for row in zusage._scan_session_ids(self.con)),
            "fallback": zusage._provider_fallback_uncached(self.con),
            "today": tuple(zusage._today_usage(self.con, start_ms, end_ms)),
            "all_projects": zusage._all_projects_usage(self.con),
            "speed_history": zusage._speed_history(self.con),
            "speed_days": _unpack_sd(zusage._speed_days(self.con)),
        }

    def _assert_matches_full(self, actual, anchor_ms):
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                     "_SESS_CACHE", "_SESS_WM", "_SESS_REV", "_SPEED_CACHE", "_SPEED_WM",
                     "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM"):
            getattr(zusage, name).clear()
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual, self._snapshot_all(anchor_ms))

    def test_data05_all_projects_midstream_close_cleanup_and_recovery(self):
        now_ms = int(time.time() * 1000)
        anchor = _anchor(now_ms, 60)
        for sid in ("a", "b", "c"):
            self._session(sid)
        self._many([
            self._row("a1", "a", "ta", anchor),
            self._row("b1", "b", "tb", anchor + 1000),
            self._row("c1", "c", "tc", anchor + 2000),
        ])
        dbkey = zusage._db_cache_key(self.con)
        state = zusage._incr_get(self.con)
        proxy = _StreamingConnection(
            self.con, "where rowid <= ? and status='completed'", fail_after=1)

        self.assertIsNone(zusage._all_projects_usage_safe(proxy))
        partial = zusage._INCR_STATES[dbkey]
        self.assertNotIn("all_projects", partial.ready, "失败块不得标记为可复用")
        self.assertEqual(len(proxy.cursors), 1)
        self.assertEqual(proxy.cursors[0]._seen, 1, "必须在第一行之后失败")
        self.assertTrue(proxy.cursors[0].closed, "异常必须关闭真实 SQLite 游标")
        with mock.patch.object(zusage, "_cached_session",
                               side_effect=lambda con, sid, kind, fn: fn()):
            partial_session = zusage.session_usage(self.con, "a")
        with mock.patch.object(zusage, "_incr_get", return_value=None), \
                mock.patch.object(zusage, "_cached_session",
                                  side_effect=lambda con, sid, kind, fn: fn()):
            self.assertEqual(partial_session, zusage.session_usage(self.con, "a"),
                             "未 ready 的半成品不得进入会话输出")

        recovered = zusage._all_projects_usage_safe(self.con)
        self.assertEqual(recovered["requests"], 3)
        self.assertIn("all_projects", zusage._INCR_STATES[dbkey].ready)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(recovered, zusage._all_projects_usage(self.con))

    def test_data05_speed_history_midstream_close_cleanup_and_recovery(self):
        now_ms = int(time.time() * 1000)
        anchor = _anchor(now_ms, 60)
        for index in range(6):
            sid = "s%d" % index
            self._session(sid)
            self._many([
                self._row("u%d-a" % index, sid, "t%d-a" % index, anchor + index * 2000),
                self._row("u%d-b" % index, sid, "t%d-b" % index, anchor + index * 2000 + 500),
            ])
        dbkey = zusage._db_cache_key(self.con)
        proxy = _StreamingConnection(
            self.con, "and turn_id in (", fail_after=1)

        self.assertIsNone(zusage._speed_history_safe(proxy))
        partial = zusage._INCR_STATES[dbkey]
        self.assertNotIn("speed_history", partial.ready, "失败块不得标记为可复用")
        streamed = [cursor for cursor in proxy.cursors if cursor._seen]
        self.assertTrue(streamed)
        self.assertTrue(any(cursor._seen == 1 for cursor in streamed))
        self.assertTrue(all(cursor.closed for cursor in proxy.cursors),
                        "正常结束和中途失败的游标都必须关闭")

        recovered = zusage._speed_history_safe(self.con)
        self.assertEqual(len(recovered["turns"]), 12)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(recovered, zusage._speed_history(self.con))

    def test_cold05_large_delta_stream_failure_is_atomic_and_wal_writer_commits(self):
        self.assertEqual(self.con.execute("pragma journal_mode=wal").fetchone()[0].lower(), "wal")
        writer = sqlite3.connect(self.db_path, timeout=2)
        writer.row_factory = sqlite3.Row
        self.addCleanup(writer.close)
        now_ms = int(time.time() * 1000)
        anchor = _anchor(now_ms, 90)
        for index in range(48):
            self._session("s%02d" % index)
        rows = []
        for index in range(960):
            sid = "s%02d" % (index % 48)
            ct = anchor + index * 10
            rows.append(self._row("base-%04d" % index, sid, "t-%04d" % index, ct))
        self._many(rows)
        dbkey = zusage._db_cache_key(self.con)
        state = zusage._incr_get(self.con)

        def write_during_stream():
            writer.execute(
                """insert into model_usage (
                    id,session_id,turn_id,model_id,provider_id,status,query_source,
                    input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,
                    cache_creation_input_tokens,computed_total_tokens,tool_call_count,retry_count,
                    duration_ms,time_to_first_token_ms,started_at,first_token_at,completed_at
                ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                self._row("wal-concurrent", "s00", "wal-concurrent", anchor + 20_000))
            writer.commit()

        proxy = _StreamingConnection(
            self.con, "where rowid <= ? and status='completed'", on_first_row=write_during_stream)
        state._ensure_all_projects(proxy)
        self.assertTrue(proxy.cursors[0].closed)
        self.assertEqual(writer.execute(
            "select count(*) from model_usage where id='wal-concurrent'").fetchone()[0], 1)
        self.assertNotIn(("s00", "wal-concurrent"), state.sh_turns or {})

        initial = self._snapshot_all(anchor)
        published = copy.deepcopy(state.ap_sess_agg)
        published_watermark = (state.last_rowid, state.row_count, state.sync_seq)
        rows = []
        for index in range(1200):
            sid = "s%02d" % (index % 48)
            rows.append(self._row(
                "delta-%04d" % index, sid, "delta-t-%04d" % index,
                anchor + 30_000 + index * 10, outp=200 + index % 7))
        self._many(rows)
        failing = _StreamingConnection(
            self.con, "where rowid > ? and rowid <= ? order by rowid asc", fail_after=137)
        with self.assertRaisesRegex(_StreamFailure, "mid-stream"):
            state.sync(failing)
        failed_cursor_ref = weakref.ref(failing.cursors[0])
        self.assertEqual(failing.cursors[0]._seen, 137)
        self.assertEqual(state.ap_sess_agg, published, "失败 delta 不得修改已发布聚合")
        self.assertEqual(
            (state.last_rowid, state.row_count, state.sync_seq), published_watermark)
        failing.cursors.clear()
        del failing
        gc.collect()
        self.assertIsNone(failed_cursor_ref(), "fetchall 失败后临时游标必须随引用释放")

        actual = self._snapshot_all(anchor)
        self.assertNotEqual(actual["all_projects"]["requests"], initial["all_projects"]["requests"])
        self._assert_matches_full(actual, anchor)
        checkpoint = writer.execute("pragma wal_checkpoint(truncate)").fetchone()
        self.assertEqual(checkpoint[0], 0, "读游标关闭后不得长占 WAL checkpoint")

    def test_cold02_top_n_buffer_ties_and_late_reentry(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 8
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        now_ms = int(time.time() * 1000)
        anchor = _anchor(now_ms, 90)
        self._session("s1")
        self._session("s2", project="p2", directory="/two")
        self._session("old")
        self._many([
            self._row("old-a", "old", "old-turn", anchor - 100_000),
            self._row("old-b", "old", "old-turn", anchor - 90_000),
        ])
        first = zusage._speed_history(self.con)
        self.assertEqual(sum(turn["n"] for turn in first["turns"]), 2)
        state = zusage._INCR_STATES[zusage._db_cache_key(self.con)]
        self.assertEqual(state.sh_turns[("old", "old-turn")]["n"], 2)

        rows = []
        for index in range(81):
            sid = "s1" if index % 2 else "s2"
            rows.append(self._row(
                "new-%03d" % index, sid, "new-t-%03d" % index,
                anchor + 100_000, outp=100 + index % 3))
        rows.extend([
            self._row("too-old", "s2", "too-old", anchor - 300_000),
            self._row("ignored-null-ct", "s2", "ignored-null-ct", None),
            self._row("ignored-subagent", "s2", "ignored-subagent", anchor + 400_000, qs="subagent"),
        ])
        self._many(rows)
        combined = zusage._speed_history(self.con)
        self.assertTrue(combined["truncated"])
        self.assertLessEqual(len(combined["turns"]), 8)

        self.assertNotIn(("old", "old-turn"), state.sh_turns, "前提：旧轮已被缓冲裁剪")
        self._many([
            self._row("late-old", "old", "old-turn", anchor + 500_000, outp=999),
            self._row("late-tie", "s2", "late-tie", anchor + 500_000, outp=333),
        ])
        incremental = zusage._speed_history(self.con)
        self._assert_matches_full({"scan": sorted(tuple(row) for row in zusage._scan_session_ids(self.con)),
                                   "fallback": zusage._provider_fallback_uncached(self.con),
                                   "today": tuple(zusage._today_usage(
                                       self.con, state.today_start_ms, state.today_end_ms)),
                                   "all_projects": zusage._all_projects_usage(self.con),
                                   "speed_history": incremental,
                                   "speed_days": _unpack_sd(zusage._speed_days(self.con))}, anchor)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            fallback = zusage._speed_history(self.con)
        self.assertEqual(incremental, fallback)
        old_turn = next(
            turn for turn in incremental["turns"]
            if incremental["sids"][turn["s"]] == "old")
        self.assertEqual(old_turn["n"], 3, "迟到旧轮重入必须找回已裁剪的前两段")
        self.assertEqual(old_turn["o"], 1199)

    def test_cold02_trimmed_non_null_turn_reentry_matches_full(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 4
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        anchor = _anchor(int(time.time() * 1000), 60)
        self._session("s")
        self._many([
            self._row("old-a", "s", "old", anchor - 100_000, outp=100),
            self._row("old-b", "s", "old", anchor - 90_000, outp=200),
        ])
        zusage._speed_history(self.con)
        self._many([self._row(
            "new-%d" % index, "s", "new-%d" % index,
            anchor + 100_000 + index) for index in range(80)])
        zusage._speed_history(self.con)
        state = zusage._INCR_STATES[zusage._db_cache_key(self.con)]
        self.assertNotIn(("s", "old"), state.sh_turns)
        self._many([self._row("old-c", "s", "old", anchor + 500_000, outp=300)])
        incremental = zusage._speed_history(self.con)
        old_turn = incremental["turns"][-1]
        self.assertEqual((old_turn["n"], old_turn["o"]), (3, 600))
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(incremental, zusage._speed_history(self.con))

    def test_cold02_same_timestamp_top_n_member_exchange_matches_full(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 2
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        for sid in ("z", "y", "x"):
            self._session(sid)
        self._many([self._row("old", "z", "old", 100000, outp=10)])
        zusage._speed_history(self.con)
        self._many([
            self._row("y", "y", "y", 200000, outp=20),
            self._row("x", "x", "x", 200000, outp=30),
        ])
        zusage._speed_history(self.con)
        self._many([self._row("old-new", "z", "old", 300000, outp=40)])
        actual = zusage._speed_history(self.con)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual, zusage._speed_history(self.con))

    def test_cold02_empty_retained_null_delta_respects_500_cap(self):
        self._session("s")
        self.assertEqual(zusage._speed_history(self.con)["turns"], [])
        self._many([
            self._row("null-%03d" % index, "s", None, 100000, outp=index + 1)
            for index in range(501)
        ])
        actual = zusage._speed_history(self.con)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual, zusage._speed_history(self.con))

    def test_cold02_null_completed_turn_updates_truncated(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 2
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        self._session("s")
        self._many([
            self._row("valid", "s", "valid", 100000, outp=10),
            self._row("nullct-1", "s", "nullct-1", None),
        ])
        self.assertFalse(zusage._speed_history(self.con)["truncated"])
        self._many([self._row("nullct-2", "s", "nullct-2", None)])
        actual = zusage._speed_history(self.con)
        self.assertTrue(actual["truncated"])
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual, zusage._speed_history(self.con))

    def test_cold02_null_completed_prefix_rebuilds_new_turn(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 2
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        self._session("s")
        self._many([self._row("prefix", "s", "target", None, outp=10)])
        self.assertEqual(zusage._speed_history(self.con)["turns"], [])
        writer = sqlite3.connect(self.db_path)
        try:
            self._many([self._row("valid", "s", "target", 400000, outp=40)], con=writer)
        finally:
            writer.close()
        actual = zusage._speed_history(self.con)
        self.assertEqual([(turn["n"], turn["o"]) for turn in actual["turns"]], [(2, 50)])
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual, zusage._speed_history(self.con))

    def test_cold02_null_completed_reentry_preserves_tie_order(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 2
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        self._session("s")
        self._many([
            self._row("prefix", "s", "old-null", None, outp=10),
            self._row("newer", "s", "newer", 200000, outp=20),
        ])
        zusage._speed_history(self.con)
        writer = sqlite3.connect(self.db_path)
        try:
            self._many([self._row("valid", "s", "old-null", 200000, outp=30)], con=writer)
        finally:
            writer.close()
        actual = zusage._speed_history(self.con)
        self.assertEqual([(turn["n"], turn["o"]) for turn in actual["turns"]], [(1, 20), (2, 40)])
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual, zusage._speed_history(self.con))

    def test_cold02_new_turns_preserve_delta_time_order(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 2
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        for sid in ("a", "b", "c"):
            self._session(sid)
        self._many([self._row("a", "a", "a", 100000, outp=10)])
        zusage._speed_history(self.con)
        writer = sqlite3.connect(self.db_path)
        try:
            self._many([
                self._row("b", "b", "b", 300000, outp=20),
                self._row("c", "c", "c", 200000, outp=30),
            ], con=writer)
        finally:
            writer.close()
        actual = zusage._speed_history(self.con)
        self.assertEqual([(turn["t"], turn["o"]) for turn in actual["turns"]],
                         [(200000, 30), (100000, 20)])
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual, zusage._speed_history(self.con))

    def test_cold02_repeated_ready_rebuild_reloads_selected_turn(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 2
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        self._session("s")
        self._many([
            self._row("old-a", "s", "old", 100000, outp=10),
            self._row("other", "s", "other", 200000, outp=20),
        ])
        zusage._speed_history(self.con)
        state = zusage._INCR_STATES[zusage._db_cache_key(self.con)]
        state.sh_turns[("s", "old")] = state.sh_turns[("s", "old")].copy()
        state.sh_turns[("s", "old")]["n"] = 0
        state.ready.discard("speed_history")
        state._ensure_speed_history(self.con)
        self.assertEqual(state.sh_turns[("s", "old")]["n"], 1)

    def test_cold02_incremental_null_turn_delta_respects_500_cap(self):
        original_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 8
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", original_limit)
        now_ms = int(time.time() * 1000)
        anchor = _anchor(now_ms, 60)
        self._session("s1")
        self._many([
            self._row("old", "s1", "old", anchor - 100_000),
            self._row("null-old", "s1", None, anchor - 90_000),
        ])
        self.assertEqual(zusage._speed_history(self.con)["turns"][-1]["n"], 1)
        rows = []
        for index in range(505):
            rows.append(self._row(
                "null-%03d" % index, "s1", None, anchor + index, outp=10 + index))
        self._many(rows)

        incremental = zusage._speed_history(self.con)
        null_turn = next(
            turn for turn in incremental["turns"]
            if incremental["sids"][turn["s"]] == "s1")
        self.assertLessEqual(null_turn["n"], 500,
                             "NULL turn 增量必须维持旧 SQL 的单 SID 最近 500 行上限")
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(incremental, zusage._speed_history(self.con))

    def test_cold03_dst_23_and_25_hour_days_match_full(self):
        if not hasattr(time, "tzset"):
            self.skipTest("平台不支持 TZ/tzset")
        try:
            zoneinfo.ZoneInfo("America/New_York")
        except zoneinfo.ZoneInfoNotFoundError:
            self.skipTest("系统没有 America/New_York 时区数据")
        old_tz = os.environ.get("TZ")
        os.environ["TZ"] = "America/New_York"
        time.tzset()
        self.addCleanup(self._restore_tz, old_tz)
        today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
        rows = []
        cases = ((datetime(2026, 3, 8), 23), (datetime(2026, 11, 1), 25))
        for day, hours in cases:
            next_day = day + timedelta(days=1)
            self.assertEqual(int((next_day.timestamp() - day.timestamp()) / 3600), hours)
            sid = "spring" if hours == 23 else "fall"
            self._session(sid)
            for label, local_time in (
                    ("before", day - timedelta(milliseconds=1)),
                    ("start", day),
                    ("after", day + timedelta(milliseconds=1)),
                    ("noon", day + timedelta(hours=12)),
                    ("end", next_day - timedelta(milliseconds=1))):
                ct = int(local_time.timestamp() * 1000)
                tid = None if label in ("start", "end") else "%s-%s" % (day.date(), label)
                rows.append(self._row(
                    "%s-%s" % (hours, label), sid, tid, ct, outp=hours))
            rows.append(self._row(
                "%s-future" % hours, "spring", "future-%s" % hours,
                int((next_day + timedelta(days=2)).timestamp() * 1000), qs="subagent"))
        self._many(rows)
        with mock.patch.object(zusage, "_day_start", return_value=today):
            raw = zusage._speed_days(self.con)
            actual = _unpack_sd(raw)
            start_date = datetime.fromtimestamp(raw["start"] / 1000).date()
            by_day = {
                start_date + timedelta(days=index): bucket
                for index, bucket in enumerate(raw["days"]) if bucket[2]
            }
            for name in ("_DAYS_CACHE", "_DAYS_WM"):
                getattr(zusage, name).clear()
            with mock.patch.object(zusage, "_incr_get", return_value=None):
                expected = _unpack_sd(zusage._speed_days(self.con))
        self.assertEqual(actual, expected)
        for day, hours in cases:
            self.assertIn(day.date(), by_day)
            bucket = by_day[day.date()]
            self.assertEqual(bucket[2], 4, "日界起点/后1ms、正午、终点四行进入 DST 日桶")
            self.assertEqual(bucket[3], 4, "两个 NULL turn 行逐行计次，另两行各自独立成轮")

    @staticmethod
    def _restore_tz(old_tz):
        if old_tz is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = old_tz
        time.tzset()

    def test_cold04_continuous_writes_do_not_extend_rebuild_deadline(self):
        now_ms = int(time.time() * 1000)
        anchor = _anchor(now_ms, 60)
        self._session("s1")
        self._many([self._row("r1", "s1", "t1", anchor)])
        clock = [1_000_000_000_000.0]
        with mock.patch.object(zusage.time, "time", side_effect=lambda: clock[0]):
            state = zusage._incr_get(self.con)
            original_epoch = state.epoch
            self.assertEqual(state.get_today_usage(self.con)[0], 1)
            for elapsed in range(30, 300, 30):
                clock[0] += 30
                self._many([self._row(
                    "r%d" % elapsed, "s1", "t%d" % elapsed, anchor + elapsed * 10)])
                state = zusage._incr_get(self.con)
                self.assertEqual(state.epoch, original_epoch, "持续写不得提前重建")
                self.assertEqual(state.get_today_usage(self.con)[0], 1 + elapsed // 30)
            self.assertEqual(state.row_count, 10)
            self.assertLess((clock[0] - 1_000_000_000_000) * 1000, zusage._INCR_REBUILD_MS)

            clock[0] += 31
            self._many([self._row("r301", "s1", "t301", anchor + 3010)])
            rebuilt = zusage._incr_get(self.con)
            self.assertIsNot(rebuilt, state)
            self.assertNotEqual(rebuilt.epoch, original_epoch, "持续写不能把重建截止期顺延")
            self.assertEqual(rebuilt.get_today_usage(self.con)[0], 11)

    def test_cold04_idle_301_seconds_rebuilds_old_update_and_delete_insert(self):
        now_ms = int(time.time() * 1000)
        anchor = _anchor(now_ms, 60)
        self._session("s1")
        self._session("s2")
        self._many([
            self._row("r1", "s1", "t1", anchor, outp=100),
            self._row("r2", "s1", "t2", anchor + 1000, outp=200),
            self._row("anchor", "s1", "t3", anchor + 2000, outp=300),
        ])
        clock = [2_000_000_000_000.0]
        with mock.patch.object(zusage.time, "time", side_effect=lambda: clock[0]):
            first = zusage._incr_get(self.con)
            self.assertEqual(first.get_today_usage(self.con)[2], 600)
            old_watermark = (first.last_rowid, first.row_count, first.last_rowid_id)
            self.con.execute(
                "update model_usage set output_tokens=900,computed_total_tokens=960 where id='r1'")
            self.con.commit()
            self.con.execute("delete from model_usage where rowid=2")
            replacement = self._row("r2-new", "s2", "t2-new", anchor + 1500, outp=700, rowid=2)
            self.con.execute(
                """insert into model_usage (
                    rowid,id,session_id,turn_id,model_id,provider_id,status,query_source,
                    input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,
                    cache_creation_input_tokens,computed_total_tokens,tool_call_count,retry_count,
                    duration_ms,time_to_first_token_ms,started_at,first_token_at,completed_at
                ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", replacement)
            self.con.commit()
            probe = first._probe(self.con, first.last_rowid)
            self.assertEqual((probe[0], probe[1], probe[2]), old_watermark,
                             "反例前提：DELETE+INSERT 抵消 max/count/锚点 id")

            clock[0] += 299
            same = zusage._incr_get(self.con)
            self.assertIs(same, first)
            self.assertEqual(same.get_today_usage(self.con)[2], 600,
                             "探针抵消时，截止期前仍沿用上一份已发布结果")

            clock[0] += 2
            rebuilt = zusage._incr_get(self.con)
            self.assertIsNot(rebuilt, first)
            self.assertNotEqual(rebuilt.epoch, first.epoch)
            actual = rebuilt.get_today_usage(self.con)
            self.assertEqual(actual[0], 3)
            self.assertEqual(actual[2], 1900, "空闲 301 秒后旧 UPDATE 与抵消替换必须生效")
            self.assertEqual(actual[14], 2)
            with mock.patch.object(zusage, "_incr_get", return_value=None):
                expected = zusage._today_usage(self.con, rebuilt.today_start_ms, rebuilt.today_end_ms)
            self.assertEqual(tuple(actual), tuple(expected))


if __name__ == "__main__":
    unittest.main()
