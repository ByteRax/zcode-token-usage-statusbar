# -*- coding: utf-8 -*-
import copy
import sqlite3
import time
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module
from tests.test_project_usage import SCHEMA


zusage = load_module("issue816_cache_zusage", "zusage.py")


class Issue816CacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="issue816-cache-")
        self.addCleanup(self.tmp.cleanup)
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                     "_SESS_CACHE", "_SESS_WM", "_SESS_REV", "_COMPACT_CACHE", "_SPEED_CACHE",
                     "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM", "_INCR_STATES"):
            getattr(zusage, name).clear()
            self.addCleanup(getattr(zusage, name).clear)
        self.db = str(Path(self.tmp.name) / "usage.sqlite")
        self.con = sqlite3.connect(self.db)
        self.addCleanup(self.con.close)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)

    def session(self, sid, project="p1", directory="/one", parent=None):
        self.con.execute(
            "insert into session (id,title,parent_id,project_id,directory,time_created) values (?,?,?,?,?,?)",
            (sid, sid, parent, project, directory, 100))
        self.con.commit()

    def usage(self, rid, sid, status="completed"):
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,reasoning_tokens,
               cache_read_input_tokens,cache_creation_input_tokens,computed_total_tokens,tool_call_count,retry_count)
               values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (rid, sid, rid, "main_turn", "account:test", "GLM-5.3", status,
             1000, 1500, 2000, 60, 30, 0, 0, 0, 100, 0, 0))
        self.con.commit()

    def test_frame_scope_reuses_identity_and_sync_per_connection(self):
        self.session("s1")
        self.usage("r1", "s1")
        zusage._incr_get(self.con)
        zusage._FRAME_CONTEXT.set(None)
        scopes = []

        def scope_for(con):
            return [con, zusage._FRAME_UNSET, zusage._FRAME_UNSET, {}]

        token = zusage._FRAME_CONTEXT.set(scope_for(self.con))
        try:
            real_sync = zusage._IncrState.sync
            with mock.patch.object(zusage._IncrState, "sync", autospec=True,
                                   side_effect=lambda state, con: real_sync(state, con)) as sync:
                first = zusage._incr_get(self.con)
                second = zusage._incr_get(self.con)
                self.assertIs(first, second)
                self.assertEqual(sync.call_count, 1)
            scopes.append(zusage._FRAME_CONTEXT.get())
        finally:
            zusage._FRAME_CONTEXT.reset(token)
        self.assertIsNone(zusage._FRAME_CONTEXT.get())
        self.assertIsNotNone(scopes[0][2])

        other = sqlite3.connect(self.db)
        self.addCleanup(other.close)
        token = zusage._FRAME_CONTEXT.set(scope_for(other))
        try:
            real_sync = zusage._IncrState.sync
            with mock.patch.object(zusage._IncrState, "sync", autospec=True,
                                   side_effect=lambda state, con: real_sync(state, con)) as sync:
                zusage._incr_get(other)
                zusage._incr_get(other)
                self.assertEqual(sync.call_count, 1)
        finally:
            zusage._FRAME_CONTEXT.reset(token)

    def test_frame_scope_isolation_and_reset_after_error(self):
        self.session("s1")
        self.usage("r1", "s1")
        frames = []

        def work(con):
            try:
                zusage.snapshot("s1", serve_con=con)
            except sqlite3.Error:
                pass
            finally:
                frames.append(zusage._FRAME_CONTEXT.get())

        with mock.patch.object(zusage, "_AGG_CACHE", {}), \
                mock.patch.object(zusage, "_PROJ_CACHE", {}), \
                mock.patch.object(zusage, "_remote_setup", return_value=None), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_today_usage", side_effect=sqlite3.Error("sentinel")):
            work(self.con)
            with ThreadPoolExecutor(max_workers=2) as pool:
                def threaded(_):
                    con = sqlite3.connect(self.db)
                    try:
                        work(con)
                    finally:
                        con.close()
                list(pool.map(threaded, range(2)))
        self.assertEqual(frames, [None, None, None])

    def test_none_probe_result_is_memoized_inside_frame(self):
        mem = sqlite3.connect(":memory:")
        self.addCleanup(mem.close)
        token = zusage._FRAME_CONTEXT.set([mem, zusage._FRAME_UNSET, zusage._FRAME_UNSET, {}])
        try:
            with mock.patch.object(zusage, "_db_cache_key", return_value=None) as identity:
                self.assertIsNone(zusage._incr_get(mem))
                self.assertIsNone(zusage._incr_get(mem))
                self.assertEqual(identity.call_count, 1)
        finally:
            zusage._FRAME_CONTEXT.reset(token)

    def test_sync_failure_evicts_state_and_frame_does_not_cache_stale_object(self):
        self.session("s1")
        self.usage("r1", "s1")
        st = zusage._incr_get(self.con)
        dbkey = zusage._db_cache_key(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, dbkey, zusage._FRAME_UNSET, {}])
        try:
            with mock.patch.object(zusage._IncrState, "sync", side_effect=sqlite3.Error("broken delta")), \
                    mock.patch.object(zusage, "_IncrState", side_effect=AssertionError("must not rebuild in this probe")):
                self.assertIsNone(zusage._incr_get(self.con))
                self.assertNotIn(dbkey, zusage._INCR_STATES)
        finally:
            zusage._FRAME_CONTEXT.reset(token)

    def test_project_revision_ignores_unrelated_session_after_ttl(self):
        self.session("a", directory="/a")
        self.session("b", directory="/b")
        self.usage("a1", "a")
        self.usage("b1", "b")
        self.assertEqual(zusage._project_usage(self.con, "a")["total"], 100)
        self.assertEqual(zusage._project_usage(self.con, "b")["total"], 100)
        key = (zusage._db_cache_key(self.con), ("p1", "/a"))
        stamp, value = zusage._PROJ_CACHE[key]
        zusage._PROJ_CACHE[key] = (stamp - zusage._AGG_TTL_MS - 1, value)
        self.usage("b2", "b")
        with mock.patch.object(zusage, "_turn_rate", side_effect=AssertionError("project A recomputed")):
            self.assertEqual(zusage._project_usage(self.con, "a")["total"], 100)

    def test_incremental_revision_detects_new_rows_after_ttl(self):
        self.session("a", directory="/a")
        self.usage("a1", "a")
        self.assertEqual(zusage.session_usage(self.con, "a")["total"], 100)
        self.assertEqual(zusage._project_usage(self.con, "a")["total"], 100)
        for cache in (zusage._SESS_CACHE, zusage._PROJ_CACHE):
            for key, (stamp, value) in list(cache.items()):
                cache[key] = (stamp - zusage._AGG_TTL_MS - 1, value)
        self.usage("a2", "a")
        self.assertEqual(zusage.session_usage(self.con, "a")["total"], 200)
        self.assertEqual(zusage._project_usage(self.con, "a")["total"], 200)

    def test_reused_session_matches_sql_for_ttft_and_null_turns(self):
        self.session("s1")
        self.usage("r1", "s1")
        self.usage("r2", "s1")
        self.con.execute("update model_usage set time_to_first_token_ms=400 where id='r1'")
        self.con.execute("update model_usage set time_to_first_token_ms=800 where id='r2'")
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._session_snapshot(self.con, "s1", {"context_window": 200000})
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        with mock.patch.object(zusage, "_turn_rate", wraps=zusage._turn_rate) as rate:
            actual = zusage._session_snapshot(self.con, "s1", {"context_window": 200000})
        self.assertEqual(rate.call_count, 1, "仅本轮实时统计允许一次扫描；全会话均速须复用")
        self.assertEqual(actual["turns"], expected["turns"])
        self.assertEqual(actual["avg_ttft_ms"], expected["avg_ttft_ms"])
        self.assertEqual(actual["avg_tps"], expected["avg_tps"])
        self.assertEqual(actual["models"], expected["models"])

    def test_reused_session_null_turn_matches_distinct_semantics(self):
        self.session("s1")
        self.usage("r1", "s1")
        self.con.execute("update model_usage set turn_id=null where id='r1'")
        self.con.commit()
        zusage._INCR_STATES.clear()
        with mock.patch.object(zusage, "_cached_session", side_effect=lambda con, sid, kind, fn: fn()):
            expected = zusage.session_usage(self.con, "s1")
            zusage._INCR_STATES.clear()
        zusage._SESS_CACHE.clear()
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        self.assertEqual(zusage.session_usage(self.con, "s1"), expected)
        self.assertEqual(expected["turns"], 0)

    def test_incremental_null_and_empty_turns_match_distinct_sql(self):
        self.session("s1")
        for rid, turn in (("r1", None), ("r2", "t0")):
            self.usage(rid, "s1")
            self.con.execute("update model_usage set turn_id=? where id=?", (turn, rid))
        self.con.commit()
        zusage._INCR_STATES.clear()
        with mock.patch.object(zusage, "_cached_session", side_effect=lambda con, sid, kind, fn: fn()):
            expected = zusage.session_usage(self.con, "s1")
            self.assertEqual(expected["turns"], 1)
            zusage._INCR_STATES.clear()
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        zusage._SESS_CACHE.clear()
        self.assertEqual(zusage.session_usage(self.con, "s1"), expected)
        for rid, turn in (("r3", "t1"), ("r4", ""), ("r5", None)):
            self.usage(rid, "s1")
            self.con.execute("update model_usage set turn_id=? where id=?", (turn, rid))
            self.con.commit()
            with mock.patch.object(zusage, "_cached_session", side_effect=lambda con, sid, kind, fn: fn()):
                expected = zusage.session_usage(self.con, "s1")
            zusage._SESS_CACHE.clear()
            self.assertEqual(zusage.session_usage(self.con, "s1"), expected)

    def test_failed_all_projects_build_cannot_publish_partial_session(self):
        self.session("a")
        self.session("b")
        self.usage("a1", "a")
        self.usage("b1", "b")
        st = zusage._incr_get(self.con)
        real = zusage._IncrState._apply_all_projects

        def fail(state, delta):
            real(state, [next(delta)])
            raise sqlite3.OperationalError("injected after first session")

        with mock.patch.object(zusage._IncrState, "_apply_all_projects", autospec=True, side_effect=fail):
            with self.assertRaises(sqlite3.OperationalError):
                st._ensure_all_projects(self.con)
        with mock.patch.object(zusage._IncrState, "_apply_all_projects",
                               side_effect=AssertionError("partial state must not be reused")):
            self.assertEqual(zusage.session_usage(self.con, "a")["total"], 100)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._session_snapshot(self.con, "a", {"context_window": 200000})
        for cache in (zusage._SESS_CACHE, zusage._SESS_WM, zusage._SESS_REV):
            cache.clear()
        self.assertEqual(zusage._session_snapshot(self.con, "a", {"context_window": 200000}), expected)

    def test_reused_project_matches_sql_group_order_and_provider_rates(self):
        self.session("s1")
        for rid, turn, model, provider in (
                ("r1", "t1", "GLM-X", "provider-b"),
                ("r2", "t2", "glm-x", "provider-a")):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,computed_total_tokens)
                   values (?,?,?,'main_turn',?,?,'completed',1000,1500,2000,1000,500,60,30,100)""",
                (rid, "s1", turn, provider, model))
        self.con.commit()
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._project_usage(self.con, "s1", with_models=True)
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        with mock.patch.object(zusage, "_turn_rate", side_effect=AssertionError("old scan used")):
            actual = zusage._project_usage(self.con, "s1", with_models=True)
        self.assertEqual(actual, expected)

    def test_reused_cost_and_model_order_match_sql_oracle(self):
        self.session("s1")
        for rid, turn, model in (("r1", "t1", "z"), ("r2", "t2", "a"),
                                 ("r3", "t3", "GLM-X"), ("r4", "t4", "glm-x")):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,computed_total_tokens)
                   values (?,?,?,'main_turn','provider-b',?,'completed',1000,1500,2000,1000,500,60,30,100)""",
                (rid, "s1", turn, model))
        self.con.commit()
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._session_snapshot(self.con, "s1", {"context_window": 200000})
            expected_project = zusage._project_usage(self.con, "s1", with_models=True)
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        actual = zusage._session_snapshot(self.con, "s1", {"context_window": 200000})
        actual_project = zusage._project_usage(self.con, "s1", with_models=True)
        self.assertEqual(actual["models"], expected["models"])
        self.assertEqual(actual["cost_usd"], expected["cost_usd"])
        self.assertEqual(actual_project["models"], expected_project["models"])
        self.assertEqual(actual_project["cost_usd"], expected_project["cost_usd"])

    def test_reused_project_canonical_name_matches_sql(self):
        self.session("a")
        self.session("b")
        for rid, sid, model in (("r1", "a", "GLM-X"), ("r2", "b", "glm-x")):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
                   values (?,?,'turn','main_turn','provider-b',?,'completed',1000,1500,2000,60,30,100)""",
                (rid, sid, model))
        self.con.commit()
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._project_usage(self.con, "a", with_models=True)
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        self.assertEqual(zusage._project_usage(self.con, "a", with_models=True), expected)

    def test_sync_failure_does_not_mutate_session_rate_or_main(self):
        self.session("s1")
        self.usage("r1", "s1")
        st = zusage._incr_get(self.con)
        st.get_all_projects(self.con)
        st.get_speed_history(self.con)
        before = copy.deepcopy((st.ap_sess_rate, st.ap_sess_main))
        self.usage("r2", "s1")
        real = zusage._IncrState._apply_speed_history

        def fail(state, delta, trim=True):
            real(state, delta)
            raise sqlite3.Error("injected after all_projects")

        with mock.patch.object(zusage._IncrState, "_apply_speed_history", autospec=True, side_effect=fail):
            with self.assertRaises(sqlite3.Error):
                st.sync(self.con)
        self.assertEqual((st.ap_sess_rate, st.ap_sess_main), before)

    def test_sync_failure_does_not_mutate_raw_cost_groups(self):
        self.session("s1")
        self.usage("r1", "s1")
        st = zusage._incr_get(self.con)
        st.get_all_projects(self.con)
        st.get_speed_history(self.con)
        before = copy.deepcopy(st.ap_sess_raw_groups)
        self.usage("r2", "s1")
        real = zusage._IncrState._apply_speed_history

        def fail(state, delta, trim=True):
            real(state, delta)
            raise sqlite3.Error("injected after all_projects")

        with mock.patch.object(zusage._IncrState, "_apply_speed_history", autospec=True, side_effect=fail):
            with self.assertRaises(sqlite3.Error):
                st.sync(self.con)
        self.assertEqual(st.ap_sess_raw_groups, before)

    def test_project_reuse_ignores_sessions_without_completed_rows(self):
        self.session("s1")
        self.session("empty")
        self.usage("r1", "s1")
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._project_usage(self.con, "s1", with_models=True)
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        with mock.patch.object(zusage, "_turn_rate", side_effect=AssertionError("old scan used")):
            self.assertEqual(zusage._project_usage(self.con, "s1", with_models=True), expected)

    def test_project_reuse_without_completed_rows_preserves_zero_shape(self):
        self.session("s1")
        self.usage("r1", "s1", status="error")
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._project_usage(self.con, "s1", with_models=True)
        self.assertEqual(expected["sessions"], 0)
        st = zusage._incr_get(self.con)
        st._ensure_all_projects(self.con)
        with mock.patch.object(zusage, "_turn_rate", side_effect=AssertionError("old scan used")):
            self.assertEqual(zusage._project_usage(self.con, "s1", with_models=True), expected)

    def test_trusted_revision_is_checked_before_ttl(self):
        self.session("s1")
        self.usage("r1", "s1")
        self.assertEqual(zusage.session_usage(self.con, "s1")["total"], 100)
        self.assertEqual(zusage._project_usage(self.con, "s1")["total"], 100)
        self.usage("r2", "s1")
        self.assertEqual(zusage.session_usage(self.con, "s1")["total"], 200)
        self.assertEqual(zusage._project_usage(self.con, "s1")["total"], 200)

    def test_sync_failure_does_not_mutate_speed_model_lists(self):
        self.session("s1")
        now = int(zusage.time.time() * 1000)
        self.usage("r1", "s1")
        self.con.execute("update model_usage set started_at=?,first_token_at=?,completed_at=?",
                         (now - 500, now - 400, now))
        self.con.commit()
        st = zusage._incr_get(self.con)
        st.get_today_detail(self.con)
        st.get_all_projects(self.con)
        st.get_speed_days(self.con)
        before = copy.deepcopy((st.today_per_model, st.today_models, st.ap_per_model, st.sd_days))
        self.usage("r2", "s1")
        self.con.execute("update model_usage set started_at=?,first_token_at=?,completed_at=? where id='r2'",
                         (now - 500, now - 400, now))
        self.con.commit()
        real = zusage._IncrState._apply_speed_days

        def fail(state, delta):
            real(state, delta)
            raise sqlite3.Error("injected after model lists")

        with mock.patch.object(zusage._IncrState, "_apply_speed_days", autospec=True, side_effect=fail):
            with self.assertRaises(sqlite3.Error):
                st.sync(self.con)
        self.assertEqual((st.today_per_model, st.today_models, st.ap_per_model, st.sd_days), before)

    def test_writes_during_compute_are_not_bound_to_the_new_revision(self):
        self.session("s1")
        self.usage("r1", "s1")
        dbkey = zusage._db_cache_key(self.con)

        def session_compute():
            self.usage("r2", "s1")
            return {"value": "before-r2"}

        zusage._cached_session(self.con, "s1", "race", session_compute)
        st = zusage._incr_get(self.con)
        current = (st.epoch, st.sess_rev["s1"])
        self.assertNotEqual(zusage._SESS_REV.get((dbkey, "s1", "race")), current)

        def project_compute():
            self.usage("r3", "s1")
            return {"value": "before-r3"}

        zusage._cached_project(dbkey, ("p1", "/one"), project_compute, self.con)
        st = zusage._incr_get(self.con)
        current = zusage._project_rev_token(st, self.con, ("p1", "/one"))
        self.assertNotEqual(zusage._PROJ_REV.get((dbkey, ("p1", "/one"))), current)

    def test_compaction_write_during_compute_is_not_cached_as_current(self):
        self.session("s1")
        self.usage("r1", "s1")
        self.assertIsNone(zusage._session_compactions(self.con, ["s1"]))
        real = zusage._session_compactions_uncached

        def compute(con, sids):
            result = real(con, sids)
            con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,completed_at,input_tokens,output_tokens) values
                   ('c1','s1','c1','compact','p','m','completed',1500,1600,0,10)""")
            con.commit()
            return result

        with mock.patch.object(zusage, "_session_compactions_uncached", side_effect=compute):
            self.assertIsNone(zusage._session_compactions(self.con, ["s1"]))
        self.assertEqual(zusage._session_compactions(self.con, ["s1"])["s1"][0]["out"], 10)

    def test_frame_compute_write_uses_fresh_revision_and_metadata(self):
        self.session("s1")
        self.usage("r1", "s1")
        dbkey = zusage._db_cache_key(self.con)
        token = zusage._FRAME_CONTEXT.set([self.con, dbkey, zusage._FRAME_UNSET, {}])
        writer = sqlite3.connect(self.db)
        self.addCleanup(writer.close)

        def write_other(rid):
            writer.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
                   values (?, 's1', ?, 'main_turn', 'p', 'm', 'completed', 1000, 1500, 2000, 60, 30, 100)""",
                (rid, rid))
            writer.commit()

        try:
            def session_compute():
                write_other("r2")
                return {"value": "race"}

            zusage._cached_session(self.con, "s1", "frame-race", session_compute)
            st = zusage._INCR_STATES[dbkey]
            self.assertGreater(st.sync_seq, 0)
            self.assertNotEqual(zusage._SESS_REV.get((dbkey, "s1", "frame-race")),
                                (st.epoch, st.sess_rev["s1"]))
            self.assertEqual(zusage._cached_session(
                self.con, "s1", "frame-race", lambda: {"value": "fresh"}), {"value": "fresh"})

            def project_compute():
                write_other("r3")
                return {"value": "race"}

            zusage._cached_project(dbkey, ("p1", "/one"), project_compute, self.con)
            current = zusage._project_rev_token(st, self.con, ("p1", "/one"), fresh=True)
            self.assertNotEqual(zusage._PROJ_REV.get((dbkey, ("p1", "/one"))), current)

            real = zusage._session_compactions_uncached

            def compact_compute(con, sids):
                result = real(con, sids)
                write_other("c1")
                return result

            with mock.patch.object(zusage, "_session_compactions_uncached", side_effect=compact_compute):
                zusage._session_compactions(self.con, ["s1"])
            self.assertNotIn((dbkey, "s1"), zusage._COMPACT_CACHE,
                             "计算期间 revision 变化的 compact 结果不得登记为可信缓存")
        finally:
            zusage._FRAME_CONTEXT.reset(token)

    def test_raced_cache_recomputes_in_an_independent_frame(self):
        self.session("s1")
        self.usage("r1", "s1")
        self.usage("r2", "s1")
        zusage._incr_get(self.con)
        dbkey = zusage._db_cache_key(self.con)
        writer = sqlite3.connect(self.db)
        self.addCleanup(writer.close)
        try:
            token = zusage._FRAME_CONTEXT.set([self.con, dbkey, zusage._FRAME_UNSET, {}])

            def raced_compute():
                writer.execute(
                    """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                       started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
                       values ('r3','s1','r3','main_turn','p','m','completed',1000,1500,2000,60,30,100)""")
                writer.commit()
                return {"total": 200}

            self.assertEqual(zusage._cached_session(
                self.con, "s1", "usage", raced_compute)["total"], 200)
            full = (dbkey, "s1", "usage")
            self.assertNotIn(full, zusage._SESS_CACHE)
            self.assertNotIn(full, zusage._SESS_REV)
            self.assertGreater(zusage._INCR_STATES[dbkey].sess_rev["s1"], 0)
            zusage._FRAME_CONTEXT.reset(token)
            token = zusage._FRAME_CONTEXT.set([self.con, dbkey, zusage._FRAME_UNSET, {}])
            self.assertEqual(zusage._cached_session(
                self.con, "s1", "usage", lambda: {"total": 300})["total"], 300)
            zusage._FRAME_CONTEXT.reset(token)
        finally:
            zusage._FRAME_CONTEXT.set(None)

    def test_project_signature_is_stable_value_data(self):
        self.session("s1")
        self.usage("r1", "s1")
        dbkey = zusage._db_cache_key(self.con)
        zusage._project_usage(self.con, "s1")
        key = (dbkey, ("p1", "/one"))
        with mock.patch.object(zusage, "_usage_watermark", side_effect=AssertionError("must use revision")):
            self.assertEqual(zusage._project_usage(self.con, "s1")["total"], 100)
        self.assertIn(key, zusage._PROJ_REV)

    def test_project_cache_hit_skips_all_reuse_compute(self):
        self.session("s1")
        self.usage("r1", "s1")
        expected = zusage._project_usage(self.con, "s1", with_models=True)
        st = zusage._INCR_STATES[zusage._db_cache_key(self.con)]
        st.ready.discard("all_projects")
        with mock.patch.object(zusage._IncrState, "get_all_projects",
                               side_effect=AssertionError("cache hit recomputed all_projects")):
            self.assertEqual(zusage._project_usage(self.con, "s1", with_models=True), expected)

    def test_all_projects_metadata_change_invalidates_old_and_new_keys(self):
        self.session("a", project="pa", directory="/a")
        self.session("b", project="pb", directory="/b", parent="a")
        self.usage("a1", "a")
        self.usage("b1", "b")
        before = zusage._all_projects_usage(self.con)
        self.assertEqual(before["projects"][0]["total"], 200)
        key = (zusage._db_cache_key(self.con), zusage._ALLPROJ_CACHE_KEY)
        stamp, value = zusage._PROJ_CACHE[key]
        zusage._PROJ_CACHE[key] = (stamp - zusage._AGG_TTL_MS - 1, value)
        writer = sqlite3.connect(self.db)
        try:
            writer.execute("update session set parent_id=null where id='b'")
            writer.commit()
        finally:
            writer.close()
        after = zusage._all_projects_usage(self.con)
        self.assertEqual(sorted(p["total"] for p in after["projects"]), [100, 100])

    def test_sync_failure_does_not_mutate_published_nested_state(self):
        self.session("s1")
        self.usage("r1", "s1")
        st = zusage._incr_get(self.con)
        st.get_all_projects(self.con)
        st.get_speed_history(self.con)
        before = st.ap_sess_agg["s1"][1]
        self.usage("r2", "s1")
        real = zusage._IncrState._apply_speed_history

        def fail(state, delta, trim=True):
            real(state, delta)
            raise sqlite3.Error("injected after all_projects")

        with mock.patch.object(zusage._IncrState, "_apply_speed_history", autospec=True, side_effect=fail):
            with self.assertRaises(sqlite3.Error):
                st.sync(self.con)
        self.assertEqual(st.ap_sess_agg["s1"][1], before)

    def _sub_usage(self, rid, sid, model="GLM-5.3"):
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,computed_total_tokens)
               values (?,?,?,'subagent','account:test',?,'completed',
                       2500,2700,3200,700,200,40,20,60)""", (rid, sid, rid, model))
        self.con.commit()

    @staticmethod
    def _agg_view(agg):
        return (sorted(agg[0]), list(agg[1:]))

    def test_owned_connection_gets_frame_scope(self):
        self.session("s1")
        self.usage("r1", "s1")
        real = zusage._IncrState.sync
        proxy = mock.Mock(wraps=self.con)
        proxy.close = mock.Mock()
        with mock.patch.object(zusage, "connect", return_value=proxy), \
                mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_remote_setup", return_value=None), \
                mock.patch.object(zusage._IncrState, "sync", autospec=True,
                                  side_effect=lambda state, con: real(state, con)) as sync:
            zusage.snapshot("s1", include_compactions=True)
            self.assertLessEqual(sync.call_count, 7, "普通帧内一次同步；最近轮新增计算后各自最多一次一致性复核")
        self.assertIsNone(zusage._FRAME_CONTEXT.get())

    def test_compaction_cache_returns_independent_records(self):
        self.session("s1")
        self.usage("r1", "s1")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,completed_at,input_tokens,output_tokens) values
               ('c1','s1','c1','compact','p','m','completed',1500,1600,0,10)""")
        self.con.commit()
        first = zusage._session_compactions(self.con, ["s1"])
        first["s1"][0]["out"] = 99999
        second = zusage._session_compactions(self.con, ["s1"])
        self.assertEqual(second["s1"][0]["out"], 10)

    def test_session_revisions_include_noncompleted_rows_and_bound_memory(self):
        self.session("s1")
        self.usage("r1", "s1")
        st = zusage._incr_get(self.con)
        self.assertEqual(st.sess_rev["s1"], 0)
        before = st.sess_rev["s1"]
        self.usage("r2", "s1", status="error")
        self.assertGreater(zusage._incr_get(self.con).sess_rev["s1"], before)
        st.sess_rev.update({str(i): 1 for i in range(zusage._INCR_MAX_SESS_REVS)})
        self.usage("r3", "s1")
        self.assertFalse(zusage._incr_get(self.con).sess_rev_complete)

    def test_deepcopy_is_not_used_for_sync(self):
        self.session("s1")
        self.usage("r1", "s1")
        st = zusage._incr_get(self.con)
        st.get_speed_history(self.con)
        self.usage("r2", "s1")
        with mock.patch.object(zusage.copy, "deepcopy", side_effect=AssertionError("full-state copy")):
            self.assertTrue(st.sync(self.con))

    def test_speed_history_late_turn_reentry_restores_evicted_contributions(self):
        self.session("s1")
        limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 1
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", limit)
        try:
            self.usage("old-a", "s1")
            first = zusage._speed_history(self.con)
            self.assertEqual(sum(turn["o"] for turn in first["turns"]), 30)
            for index in range(65):
                self.con.execute(
                    """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                       started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
                       values (?, 's1', ?, 'main_turn', 'p', 'm', 'completed', ?, ?, ?, 60, 100, 160)""",
                    ("new-%d" % index, "new-%d" % index, 3000 + index * 1000,
                     4000 + index * 1000, 5000 + index * 1000))
            self.con.commit()
            zusage._speed_history(self.con)
            st = zusage._INCR_STATES[zusage._db_cache_key(self.con)]
            self.assertNotIn(("s1", "r1"), st.sh_turns)
            self.con.execute(
                """update model_usage set turn_id='r1' where id='r1'""")
            self.con.commit()
            self.con.execute("delete from model_usage where id='r1'")
            self.usage("late-a", "s1")
            self.con.execute("update model_usage set turn_id='r1' where id='late-a'")
            self.con.commit()
            incremental = zusage._speed_history(self.con)
            with mock.patch.object(zusage, "_incr_get", return_value=None):
                fallback = zusage._speed_history(self.con)
            self.assertEqual(incremental, fallback)
        finally:
            zusage._SPEED_HISTORY_MAX_TURNS = limit

    def test_speed_value_metadata_multi_session_order_hits_watermark_cache(self):
        # 会话按完成时间先后为 z -> a -> m（与字母序不同）：TTL 后水位与元数据未变必须命中缓存。
        for sid, ct in (("z_first", 1000), ("a_second", 2000), ("m_third", 3000)):
            self.session(sid)
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
                   values (?,?,'t1','main_turn','account:test','GLM-5.3','completed',?,?,?,60,30,90)""",
                ("r-" + sid, sid, ct - 500, ct - 300, ct))
        self.con.commit()
        now = 1_000_000.0
        with mock.patch.object(zusage.time, "time", return_value=now):
            first = zusage._speed_history_cached(self.con)
        self.assertEqual(first["sids"], ["z_first", "a_second", "m_third"])
        with mock.patch.object(zusage.time, "time", return_value=now + 2.5), \
                mock.patch.object(zusage, "_speed_history",
                                  side_effect=AssertionError("多会话未变时不得因排序失配重算")):
            second = zusage._speed_history_cached(self.con)
        self.assertIs(second, first)

    def test_active_write_speed_history_incremental_avoids_full_rebuild(self):
        self.session("s1")
        self.session("s2", project="p2", directory="/two")
        for idx, (sid, tid, ct) in enumerate((("s1", "t1", 2000), ("s2", "t2", 3000))):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,computed_total_tokens)
                   values (?,?,?,'main_turn','account:test','GLM-5.3','completed',?,?,?,1000,400,60,30,90)""",
                ("base-%d" % idx, sid, tid, ct - 1000, ct - 600, ct))
        self.con.commit()
        now = 1_000_000.0
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_remote_setup", return_value=None):
            with mock.patch.object(zusage.time, "time", return_value=now):
                zusage.snapshot("s1", serve_con=self.con, include_speed_history=True,
                                include_all_projects=True, include_speed_days=True)
            # 追加一个全新轮 + 已有轮第 2 条请求
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,computed_total_tokens)
                   values ('new-1','s1','t-new','main_turn','account:test','GLM-5.3','completed',
                           3500,3700,4500,1000,200,80,40,120)""")
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,computed_total_tokens)
                   values ('ext-1','s2','t2','main_turn','account:test','GLM-5.3','completed',
                           4600,4800,5600,1000,200,70,50,120)""")
            self.con.commit()
            with mock.patch.object(zusage.time, "time", return_value=now + 2.5), \
                    mock.patch.object(zusage._IncrState, "_speed_window",
                                      side_effect=AssertionError("普通追加写不得触发 speed_history 全表窗口重建")):
                actual = zusage.snapshot("s1", serve_con=self.con, include_speed_history=True,
                                         include_all_projects=True, include_speed_days=True)
            for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                         "_SESS_CACHE", "_SESS_WM", "_SESS_REV", "_SPEED_CACHE", "_SPEED_WM",
                         "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM"):
                getattr(zusage, name).clear()
            with mock.patch.object(zusage.time, "time", return_value=now + 2.5), \
                    mock.patch.object(zusage, "_incr_get", return_value=None):
                expected = zusage.snapshot("s1", serve_con=self.con, include_speed_history=True,
                                           include_all_projects=True, include_speed_days=True)
        for field in ("speed_history", "all_projects", "speed_days"):
            self.assertEqual(actual[field], expected[field])
        self.assertEqual(actual["session"]["speed_segs"], expected["session"]["speed_segs"])
        self.assertEqual(actual["session"]["total"], expected["session"]["total"])

    def test_covers_incremental_agg_avoids_rescan_and_rebuilds_on_flip(self):
        self.session("s1")
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        for i in range(4):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,reasoning_tokens,computed_total_tokens)
                   values (?,'s1',?,'main_turn','prov-cov','m1','completed',?,?,?,8000,3000,10,500,?,510)""",
                ("c%d" % i, "t%d" % i, 10000 + i * 10000, 13000 + i * 10000, 18000 + i * 10000, 100 + 50 * i))
        self.con.commit()
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        self.assertTrue(st.covers_agg_valid)
        self.assertFalse(st.covers.covers("prov-cov", "m1"))

        # 非思考行追加：复用 covers_agg，不得回查全表 covers SQL
        self.usage("plain-1", "s1")
        with mock.patch.object(zusage, "_query_first_token_cover_rules",
                               side_effect=AssertionError("delta 不得重扫 covers 全表")):
            st_same = zusage._incr_get(self.con)
        self.assertIs(st_same, st)

        # 第 5 条思考行把斜率翻成 covers=True：增量充分统计量立即识别并触发重建
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,reasoning_tokens,computed_total_tokens)
               values ('c4','s1','t4','main_turn','prov-cov','m1','completed',
                       50000,53000,58000,8000,3000,10,500,300,510)""")
        self.con.commit()
        st_flipped = zusage._incr_get(self.con)
        self.assertIsNot(st_flipped, st)
        self.assertTrue(st_flipped.covers.covers("prov-cov", "m1"))

        # 手工清 _COVERS_CACHE 时回退 SQL 且将 covers_agg_valid 置 False，不信任失步聚合
        st_flipped._ensure_unified(self.con)
        self.assertTrue(st_flipped.covers_agg_valid)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        self.usage("plain-2", "s1")
        self.assertIs(zusage._incr_get(self.con), st_flipped)
        self.assertFalse(st_flipped.covers_agg_valid)

    def test_unified_cold_scan_single_pass_and_midstream_atomicity(self):
        self.con.executescript("""
            create table if not exists turn_usage (
                session_id text, turn_id text, status text,
                model_request_count integer, model_retry_count integer,
                tool_call_count integer, tool_error_count integer,
                input_tokens integer, output_tokens integer, reasoning_tokens integer,
                cache_read_input_tokens integer, cache_creation_input_tokens integer,
                computed_total_tokens integer, duration_ms integer, time_to_first_token_ms integer
            );
            create table if not exists tool_usage (
                session_id text, tool_name text, status text, duration_ms integer
            );
            create table if not exists part (
                session_id text, data text, time_created integer, time_updated integer
            );
        """)
        self.session("s1")
        self.session("sub1", parent="s1")
        self.con.execute(
            "insert into tool_usage (session_id, tool_name, status, duration_ms) values ('s1','Read','completed',12)")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,computed_total_tokens,context_exceeded)
               values ('m1','s1','t1','main_turn','account:test','GLM-5.3','completed',
                       1000,1400,2400,1400,400,100,50,150,0)""")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,computed_total_tokens,context_exceeded)
               values ('e1','s1','t2','main_turn','account:test','GLM-5.3','error',
                       3000,null,3100,100,null,0,0,0,1)""")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,computed_total_tokens,context_exceeded)
               values ('subr1','sub1','ts1','subagent','account:test','GLM-5.3','completed',
                       2500,2700,3200,700,200,40,20,60,0)""")
        self.con.commit()

        # 中途失败不得发布任何 ready 块
        st = zusage._incr_get(self.con)
        orig_exec = self.con.execute

        class BoomCursor:
            def __init__(self, cur):
                self._cur = cur
                self.closed = False
                self._n = 0

            def __iter__(self):
                return self

            def __next__(self):
                if self._n >= 1:
                    raise sqlite3.OperationalError("boom unified")
                self._n += 1
                return next(self._cur)

            def close(self):
                self.closed = True
                self._cur.close()

        created = []

        class Proxy:
            def execute(self, sql, params=()):
                cur = orig_exec(sql, params)
                if "from model_usage where rowid <= ?" in sql:
                    bc = BoomCursor(cur)
                    created.append(bc)
                    return bc
                return cur

        with self.assertRaises(sqlite3.OperationalError):
            st._ensure_unified(Proxy(), need_speed_history=True, need_speed_days=True)
        self.assertEqual(st.ready, set())
        self.assertEqual(len(created), 1)
        self.assertTrue(created[0].closed)

        # 正常冷建：单遍扫描后与关闭增量的全量路径逐字段一致
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                    mock.patch.object(zusage, "_remote_setup", return_value=None):
                actual = zusage.snapshot("s1", serve_con=self.con, include_speed_history=True,
                                         include_all_projects=True, include_speed_days=True,
                                         include_compactions=True)
        finally:
            self.con.set_trace_callback(None)
        payload_scans = [s for s in stmts if "rowid, id, session_id" in " ".join(s.split()).lower()]
        self.assertEqual(len(payload_scans), 1, "冷建只允许一遍 model_usage 全表流式扫描")
        for name in ("_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
                     "_SESS_CACHE", "_SESS_WM", "_SESS_REV", "_COMPACT_CACHE",
                     "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM"):
            getattr(zusage, name).clear()
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_remote_setup", return_value=None), \
                mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage.snapshot("s1", serve_con=self.con, include_speed_history=True,
                                       include_all_projects=True, include_speed_days=True,
                                       include_compactions=True)
        for key in ("session", "today", "all_projects", "speed_history", "speed_days", "recent"):
            self.assertEqual(actual[key], expected[key])
        self.assertIsNone(actual["local_error"])
        self.assertEqual(actual.get("compactions"), expected.get("compactions"))

    def test_speed_segments_reuses_sh_turns_and_null_turn_falls_back(self):
        self.session("s1")
        self.session("s_null")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('r1','s1','t1','main_turn','account:test','Model-A','completed',1000,1500,2500,60,100,160)""")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('r2','s1','t1','main_turn','account:test','Model-B','completed',2600,2800,3800,60,100,160)""")
        # NULL turn 同 output_tokens 不同模型：必须回退 SQL 以维持 completed_at desc 平局序
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('n1','s_null',null,'main_turn','account:test','Model-Old','completed',1000,1500,2500,60,100,160)""")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('n2','s_null',null,'main_turn','account:test','Model-New','completed',3000,3500,4500,60,100,160)""")
        self.con.commit()

        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con, need_speed_history=True)
        covers = st.covers
        # 非 NULL 轮：复用 sh_turns，0 条 model_usage SQL
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            segs = zusage._speed_segments(self.con, "s1", covers)
        finally:
            self.con.set_trace_callback(None)
        self.assertFalse(any("from model_usage" in s.lower() and "group by turn_id" in s.lower() for s in stmts))
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected_s1 = zusage._speed_segments(self.con, "s1", covers)
            expected_null = zusage._speed_segments(self.con, "s_null", covers)
        self.assertEqual(segs, expected_s1)
        self.assertEqual(segs[0]["m"], "Model-A")
        # NULL 轮：回退 SQL，与 oracle 一致取 Model-New
        segs_null = zusage._speed_segments(self.con, "s_null", covers)
        self.assertEqual(segs_null, expected_null)
        self.assertEqual(segs_null[0]["m"], "Model-New")

    def test_compactions_skips_sql_when_no_compact_rows_and_tracks_new_compact(self):
        self.session("s1")
        self.usage("r1", "s1")
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        self.assertNotIn("s1", st.ap_compact_sids)
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            self.assertIsNone(zusage._session_compactions(self.con, ["s1"]))
        finally:
            self.con.set_trace_callback(None)
        self.assertFalse(any("query_source='compact'" in s for s in stmts),
                         "无 compact 行的会话不得扫描 model_usage")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,completed_at,input_tokens,output_tokens)
               values ('c1','s1','tc1','compact','account:test','GLM-5.3','completed',2500,2600,0,42)""")
        self.con.commit()
        after = zusage._session_compactions(self.con, ["s1"])
        self.assertEqual(after["s1"][0]["out"], 42)
        self.assertIn("s1", st.ap_compact_sids)

    def test_last_turn_merged_query_matches_fallback_across_modes(self):
        self.con.executescript("""
            create table if not exists turn_usage (
                session_id text, turn_id text, status text,
                model_request_count integer, model_retry_count integer,
                tool_call_count integer, tool_error_count integer,
                input_tokens integer, output_tokens integer, reasoning_tokens integer,
                cache_read_input_tokens integer, cache_creation_input_tokens integer,
                computed_total_tokens integer, duration_ms integer, time_to_first_token_ms integer
            );
            create table if not exists tool_usage (
                session_id text, tool_name text, status text, duration_ms integer
            );
            create table if not exists part (
                session_id text, data text, time_created integer, time_updated integer
            );
        """)
        self.session("s1")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,
               cache_creation_input_tokens,computed_total_tokens)
               values ('r1','s1','t1','main_turn','account:test','GLM-5.3','completed',
                       1000,1300,2300,1300,300,100,50,10,20,5,175)""")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,
               cache_creation_input_tokens,computed_total_tokens)
               values ('r2','s1','t1','main_turn','account:test','glm-5.3','completed',
                       2400,2800,4800,2400,400,200,80,0,30,10,320)""")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,
               cache_creation_input_tokens,computed_total_tokens)
               values ('r3','s1','t1','compact','account:test','Model-Aux','completed',
                       4900,5000,5500,600,100,40,15,0,0,0,55)""")
        self.con.commit()

        def fallback_snapshot():
            real_exec = self.con.execute

            class DriftProxy:
                def execute(self, sql, params=()):
                    if "select query_source, model_id, provider_id" in sql:
                        raise sqlite3.OperationalError("force fallback path")
                    return real_exec(sql, params)

                def __getattr__(self, name):
                    return getattr(self.con, name)

            return zusage._session_snapshot(DriftProxy(), "s1", {"context_window": 200000})

        # 1. 无 turn_usage 行（fallback 口径）
        merged_no_tu = zusage._session_snapshot(self.con, "s1", {"context_window": 200000})
        fb_no_tu = fallback_snapshot()
        self.assertEqual(merged_no_tu["last_turn"], fb_no_tu["last_turn"])
        self.assertEqual(merged_no_tu["last_turn"]["tools_source"], "fallback")

        # 2. 有 turn_usage 行（turn_usage 口径）
        self.con.execute(
            "insert into turn_usage values ('s1','t1','completed',3,1,4,0,340,145,10,50,15,550,4300,350)")
        self.con.commit()
        merged_tu = zusage._session_snapshot(self.con, "s1", {"context_window": 200000})
        fb_tu = fallback_snapshot()
        self.assertEqual(merged_tu["last_turn"], fb_tu["last_turn"])
        self.assertEqual(merged_tu["last_turn"]["tools_source"], "turn_usage")
        # compact 行不得混入 main_turn 均值（仅 r1=1300 与 r2=2400 -> avg 1850，混入 r3=600 会变 1433）
        self.assertEqual(merged_tu["last_turn"]["avg_duration_ms"], 1850)
        self.assertEqual(merged_tu["last_turn"]["avg_ttft_ms"], 350)

        # 3. 子代理会话：is_child=True 的 last_turn 测速须纳入 subagent 行且与回退一致
        self.session("sess_subagent_child", parent="s1")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,
               cache_creation_input_tokens,computed_total_tokens)
               values ('sub-r1','sess_subagent_child','ts1','subagent','account:test','GLM-5.3','completed',
                       1000,1200,2200,1200,200,50,100,0,0,0,150)""")
        self.con.commit()
        snap_sub = zusage._session_snapshot(self.con, "sess_subagent_child", {"context_window": 200000})
        self.assertEqual(snap_sub["last"]["tps"], 100.0)

    def test_speed_delta_cutoff_tie_nonnull_and_null_turn_trigger_fallback(self):
        orig_limit = zusage._SPEED_HISTORY_MAX_TURNS
        zusage._SPEED_HISTORY_MAX_TURNS = 2
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", orig_limit)
        for sid in ("a_new", "a_null", "m1", "m2", "z0"):
            self.session(sid)
        # 构造截断态（3 轮 > limit=2）：Top-2 为 m1(200000), m2(200000)，z0(100000) 被裁剪
        for rid, sid, tid, ct, outp in (
                ("r-z0", "z0", "t0", 100000, 10),
                ("r-m1", "m1", "t1", 200000, 20),
                ("r-m2", "m2", "t2", 200000, 30)):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
                   values (?,?,?,'main_turn','account:test','GLM-5.3','completed',?,?,?,60,?,100)""",
                (rid, sid, tid, ct - 1000, ct - 500, ct, outp))
        self.con.commit()
        zusage._speed_history(self.con)
        st = zusage._INCR_STATES[zusage._db_cache_key(self.con)]
        self.assertTrue(st.sh_truncated)

        # 1. 非 NULL 新轮恰等于 cutoff_ct=200000 且字典序在 m2 前：必须触发 _speed_window 回退并对拍 SQL
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('r-anew','a_new','t_new','main_turn','account:test','GLM-5.3','completed',
                       199000,199500,200000,60,40,100)""")
        self.con.commit()
        with mock.patch.object(zusage._IncrState, "_speed_window",
                               wraps=zusage._IncrState._speed_window, autospec=True) as sw:
            actual_nonnull = zusage._speed_history(self.con)
            self.assertGreaterEqual(sw.call_count, 1, "delta_max_ct == cutoff_ct 必须回退 _speed_window")
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual_nonnull, zusage._speed_history(self.con))

        # 2. NULL turn_id 轮恰等于 cutoff_ct=200000 且字典序在 m1 前：必须触发回退并对拍 SQL
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('r-anull','a_null',null,'main_turn','account:test','GLM-5.3','completed',
                       199000,199500,200000,60,50,110)""")
        self.con.commit()
        with mock.patch.object(zusage._IncrState, "_speed_window",
                               wraps=zusage._IncrState._speed_window, autospec=True) as sw:
            actual_null = zusage._speed_history(self.con)
            self.assertGreaterEqual(sw.call_count, 1, "NULL turn rebuilt.t == cutoff_ct 必须回退 _speed_window")
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual_null, zusage._speed_history(self.con))

    def test_get_speed_segments_truncated_strict_cutoff_and_covers_mismatch(self):
        orig_sh = zusage._SPEED_HISTORY_MAX_TURNS
        orig_segs = zusage._SPEED_SEGS_MAX
        zusage._SPEED_HISTORY_MAX_TURNS = 3
        zusage._SPEED_SEGS_MAX = 2
        self.addCleanup(setattr, zusage, "_SPEED_HISTORY_MAX_TURNS", orig_sh)
        self.addCleanup(setattr, zusage, "_SPEED_SEGS_MAX", orig_segs)
        self.session("s1")
        self.session("s2")
        # 全局 4 轮 > limit=3：s1 有 1 轮严格高于 cutoff(300000)，1 轮恰等于 cutoff(200000)，
        # 另一轮 s1(t_a, 200000) 或 s2 占满截断线；仅靠严格高于 cutoff 不足 2 轮，必须返回 None 回退 SQL。
        for rid, sid, tid, ct, outp in (
                ("k1", "s1", "t_top", 300000, 100),
                ("k2", "s1", "t_b", 200000, 80),
                ("k3", "s1", "t_a", 200000, 60),
                ("k4", "s2", "t_s2", 200000, 70)):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
                   values (?,?,?,'main_turn','account:test','GLM-5.3','completed',?,?,?,60,?,100)""",
                (rid, sid, tid, ct - 1000, ct - 500, ct, outp))
        self.con.commit()
        zusage._speed_history(self.con)
        st = zusage._INCR_STATES[zusage._db_cache_key(self.con)]
        self.assertTrue(st.sh_truncated)
        self.assertIsNone(st.get_speed_segments("s1", st.covers),
                          "截断态下只有 1 轮严格高于 cutoff、另 1 轮恰在 cutoff 上时不得从 sh_turns 强行作答")
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected_trunc = zusage._speed_segments(self.con, "s1", st.covers)
        self.assertEqual(zusage._speed_segments(self.con, "s1", st.covers), expected_trunc)

        # covers 不匹配时 get_speed_segments 必须拒答（返回 None）并回退 SQL 按调用方 covers 计算
        zusage._SPEED_HISTORY_MAX_TURNS = orig_sh
        zusage._SPEED_SEGS_MAX = orig_segs
        zusage._INCR_STATES.clear()
        zusage._SESS_CACHE.clear()
        zusage._SESS_REV.clear()
        self.session("s_cov")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('cov1','s_cov','tc1','main_turn','prov-p','claude-opus-5-5','completed',
                       1000,6000,11000,60,500,560)""")
        self.con.commit()
        st2 = zusage._incr_get(self.con)
        st2._ensure_unified(self.con, need_speed_history=True)
        alt_covers = frozenset({"prov-p"})
        self.assertIsNone(st2.get_speed_segments("s_cov", alt_covers),
                          "covers 与 st.covers 不一致时必须返回 None")
        got_alt = zusage._speed_segments(self.con, "s_cov", alt_covers)
        got_base = zusage._speed_segments(self.con, "s_cov", st2.covers)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(got_alt, zusage._speed_segments(self.con, "s_cov", alt_covers))
        self.assertNotEqual(got_alt[0]["v"], got_base[0]["v"])

    def test_unified_cold_scan_filters_null_ct_turns_and_caps_null_turn_500(self):
        self.session("s_nullct")
        self.session("s_null500")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('nc1','s_nullct','only_null_ct','main_turn','account:test','GLM-5.3','completed',
                       1000,1500,null,60,10,70)""")
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('ok1','s_nullct','ok','main_turn','account:test','GLM-5.3','completed',
                       2000,2500,3500,60,30,90)""")
        for idx in range(505):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
                   values (?,'s_null500',null,'main_turn','account:test','GLM-5.3','completed',?,?,?,60,?,100)""",
                ("n500-%03d" % idx, 10000 + idx * 10, 10000 + idx * 10 + 200,
                 10000 + idx * 10 + 1000, idx + 1))
        self.con.commit()

        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con, need_speed_history=True)
        self.assertNotIn(("s_nullct", "only_null_ct"), st.sh_turns,
                         "全 NULL completed_at 轮不得留在 sh_turns")
        self.assertIn(("s_nullct", "only_null_ct"), st.sh_all_turn_keys,
                      "全 NULL completed_at 轮须留在 sh_all_turn_keys 以支持后续前缀重载")
        self.assertEqual(st.sh_turns[("s_null500", None)]["n"], 500,
                         "单遍冷建对 >500 行 NULL turn 必须重载维持 500 行上限")
        actual = zusage._speed_history(self.con)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(actual, zusage._speed_history(self.con))

        # 随后给 only_null_ct 追加有效 completed_at 行：须找回前面的 NULL 前缀行
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,input_tokens,output_tokens,computed_total_tokens)
               values ('nc2','s_nullct','only_null_ct','main_turn','account:test','GLM-5.3','completed',
                       4000,4500,5500,60,40,100)""")
        self.con.commit()
        after = zusage._speed_history(self.con)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            self.assertEqual(after, zusage._speed_history(self.con))
        self.assertEqual(st.sh_turns[("s_nullct", "only_null_ct")]["n"], 2)
        self.assertEqual(st.sh_turns[("s_nullct", "only_null_ct")]["tout"], 50)

    def test_covers_cache_ttl_expiry_rechecks_sql_on_equal_watermark(self):
        self.session("s1")
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        for i in range(6):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,reasoning_tokens,computed_total_tokens)
                   values (?,'s1',?,'main_turn','prov-ttl','m1','completed',?,?,?,8000,3000,10,500,?,510)""",
                ("ttl%d" % i, "t%d" % i, 10000 + i * 10000, 13000 + i * 10000, 18000 + i * 10000, 100 + 50 * i))
        self.con.commit()
        mono = [1000.0]
        with mock.patch.object(zusage.time, "monotonic", side_effect=lambda: mono[0]):
            st = zusage._incr_get(self.con)
            st._ensure_unified(self.con)
            self.assertTrue(st.covers.covers("prov-ttl", "m1"))
            # 原地 UPDATE 把斜率翻成 False（rowid/count 不变），超过 _COVERS_TTL_S 后等水位 sync 须复核
            for i in range(6):
                r = 100 + 50 * i
                self.con.execute(
                    "update model_usage set time_to_first_token_ms=? where id=?",
                    (20 * r, "ttl%d" % i))
            self.con.commit()
            mono[0] += zusage._COVERS_TTL_S + 1.0
            st_after = zusage._incr_get(self.con)
        self.assertIsNot(st_after, st)
        self.assertFalse(st_after.covers.covers("prov-ttl", "m1"))

        # 增量分支（max_rid 前进）同样遵守 _COVERS_TTL_S：过期后新写必须复核 SQL 而不盲信旧 covers_agg
        with mock.patch.object(zusage.time, "monotonic", side_effect=lambda: mono[0]):
            st_after._ensure_unified(self.con)
            self.assertTrue(st_after.covers_agg_valid)
            for i in range(6):
                self.con.execute("update model_usage set time_to_first_token_ms=3000 where id=?", ("ttl%d" % i,))
            self.usage("plain-ttl-delta", "s1")
            mono[0] += zusage._COVERS_TTL_S + 1.0
            st_delta = zusage._incr_get(self.con)
        self.assertIsNot(st_delta, st_after)
        self.assertTrue(st_delta.covers.covers("prov-ttl", "m1"))

    def test_covers_ttl_recheck_survives_untouched_database_probe_skip(self):
        """「库未变则跳过探针」的短路不得绕过 covers 的 TTL 复核：别的连接原地改写（rowid/count 不变）
        把斜率翻转，超过 _COVERS_TTL_S 后必须重建。先让未变 sync 走一次短路记下变化戳，再由另一个
        连接提交改写（本连接 total_changes 不动，只有 data_version 能发现）（变异：短路路径不认
        data_version 或漏掉 covers 复核，本用例变红）。"""
        self.session("s1")
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        for i in range(6):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,reasoning_tokens,computed_total_tokens)
                   values (?,'s1',?,'main_turn','prov-ttl','m1','completed',?,?,?,8000,3000,10,500,?,510)""",
                ("skip%d" % i, "t%d" % i, 10000 + i * 10000, 13000 + i * 10000, 18000 + i * 10000, 100 + 50 * i))
        self.con.commit()
        other = sqlite3.connect(self.db)
        self.addCleanup(other.close)
        mono = [1000.0]
        with mock.patch.object(zusage.time, "monotonic", side_effect=lambda: mono[0]):
            st = zusage._incr_get(self.con)
            st._ensure_unified(self.con)
            self.assertTrue(st.covers.covers("prov-ttl", "m1"))
            stmts = []
            self.con.set_trace_callback(stmts.append)
            try:
                self.assertIs(zusage._incr_get(self.con), st)   # 未变：完整探针，记下变化戳
                self.assertIs(zusage._incr_get(self.con), st)   # 再来一次：走短路
                self.assertEqual(len([s for s in stmts if "count(*)" in s]), 1, "第二次未变 sync 不再做 count(*) 探针")
            finally:
                self.con.set_trace_callback(None)
            for i in range(6):
                r = 100 + 50 * i
                other.execute("update model_usage set time_to_first_token_ms=? where id=?", (20 * r, "skip%d" % i))
            other.commit()
            mono[0] += zusage._COVERS_TTL_S + 1.0
            st_after = zusage._incr_get(self.con)
        self.assertIsNot(st_after, st)
        self.assertFalse(st_after.covers.covers("prov-ttl", "m1"))

    def test_covers_ttl_recheck_runs_on_the_untouched_probe_skip_path(self):
        """「库未变则跳过探针」的短路路径上，covers 的 TTL 复核不是恒真：别的连接在 covers 缓存新鲜期内原地
        改写把斜率翻转（探针三项不变，那一次 sync 因缓存未到期而没有回查 SQL），此后库再无变化；缓存
        到期后的下一帧走的是短路路径，必须在那里回查 SQL 并重建。（变异：短路路径直接 return True，
        本用例变红。）"""
        self.session("s1")
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        for i in range(6):
            self.con.execute(
                """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
                   started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
                   input_tokens,output_tokens,reasoning_tokens,computed_total_tokens)
                   values (?,'s1',?,'main_turn','prov-skip2','m1','completed',?,?,?,8000,3000,10,500,?,510)""",
                ("sk2-%d" % i, "t%d" % i, 10000 + i * 10000, 13000 + i * 10000, 18000 + i * 10000, 100 + 50 * i))
        self.con.commit()
        other = sqlite3.connect(self.db)
        self.addCleanup(other.close)
        mono = [1000.0]
        with mock.patch.object(zusage.time, "monotonic", side_effect=lambda: mono[0]):
            st = zusage._incr_get(self.con)
            st._ensure_unified(self.con)
            self.assertTrue(st.covers.covers("prov-skip2", "m1"))
            self.assertIs(zusage._incr_get(self.con), st)      # 完整探针一次并记下变化戳
            for i in range(6):
                r = 100 + 50 * i
                other.execute("update model_usage set time_to_first_token_ms=? where id=?", (20 * r, "sk2-%d" % i))
            other.commit()                                      # 缓存新鲜期内的原地改写
            # 戳变了：完整探针 → 三项未变 → covers 缓存仍新鲜 → 不回查，状态保留（与改动前一致）
            self.assertIs(zusage._incr_get(self.con), st)
            self.assertTrue(st.covers.covers("prov-skip2", "m1"))
            mono[0] += zusage._COVERS_TTL_S + 1.0               # 缓存到期；库自此再无变化
            stmts = []
            self.con.set_trace_callback(stmts.append)
            try:
                after = zusage._incr_get(self.con)
            finally:
                self.con.set_trace_callback(None)
        norm = [" ".join(s.split()).lower() for s in stmts]
        covers_at = [i for i, s in enumerate(norm) if "group by provider_id, model_id" in s]
        self.assertTrue(covers_at, "短路路径上必须回查 covers")
        self.assertEqual([s.split("(")[0].strip() for s in norm[:covers_at[0]]],
                         ["pragma database_list", "pragma data_version"],
                         "回查 covers 之前只许读库身份与变化戳两句，不得出现探针"
                         "（这一帧走的是短路路径；重建自己的建态探针在它之后）")
        self.assertIsNot(after, st, "缓存到期后发现斜率翻转：必须重建")
        self.assertFalse(after.covers.covers("prov-skip2", "m1"))

    def test_delta_branch_remembers_the_stamp_for_the_next_untouched_frame(self):
        """delta 分支结束时也记变化戳。出活期最常见的序列是「一条新请求落库 → 下一帧库没变」：不记戳的话
        下一帧永远走不到短路，「库未变则跳过探针」在真实序列里等于没生效。（变异：去掉 delta 分支末尾的
        _remember_probe，本用例变红。）"""
        self.session("s1")
        self.usage("base-1", "s1")
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            self.usage("after-1", "s1")                    # 本连接提交：total_changes 变化
            st2 = zusage._incr_get(self.con)               # 增量帧：完整探针 + 增量行
            self.assertIs(st2, st)
            self.assertIs(zusage._incr_get(self.con), st)  # 下一帧，库未变：必须走短路
        finally:
            self.con.set_trace_callback(None)
        norm = [" ".join(s.split()).lower() for s in stmts]
        self.assertEqual(sum("pragma data_version" in s for s in norm), 2, "两次 sync 各读一次变化戳")
        self.assertEqual(sum("count(*)" in s for s in norm), 1, "只有增量帧发探针；其后的无变化帧不再 count(*)")
        self.assertEqual(st2.row_count, 2)

    def _today_row(self, rid, sid, qs, out, completed):
        self.con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,computed_total_tokens)
               values (?,?,?,?,'account:test','GLM-5.3','completed',?,?,?,?,?,?,?,?)""",
            (rid, sid, rid, qs, completed - 2000, completed - 1000, completed, 2000, 1000, 60, out, 60 + out))
        self.con.commit()

    def test_sync_failure_after_today_apply_leaves_published_today_partitions_intact(self):
        """delta 路径对今日主/子分区桶的影子拷贝：今日的子行与主行应用完之后、后一个块应用时抛错，已发布的
        四个分区结构（两个桶、两个分组表）内容与对象身份都不变。（去掉这段影子拷贝时本用例变红。）"""
        self.session("s1")
        self.session("c1", parent="s1")
        now_ms = int(time.time() * 1000)
        day = zusage._day_start()
        s_ms, e_ms = zusage._epoch_ms(day), zusage._epoch_ms(day + timedelta(days=1))
        self._today_row("t-sub-1", "c1", "subagent", 30, max(s_ms, now_ms - 3600_000))
        self._today_row("t-main-1", "s1", "main_turn", 40, max(s_ms, now_ms - 3500_000))
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        old = (st.today_sub, st.today_main, st.today_sub_raw, st.today_main_raw)
        old_view = (list(old[0][:7]) + [sorted(old[0][7]), sorted(old[0][8])] + list(old[0][9:]),
                    list(old[1][:7]) + [sorted(old[1][7]), sorted(old[1][8])] + list(old[1][9:]),
                    {k: list(v) for k, v in old[2].items()}, {k: list(v) for k, v in old[3].items()})
        self._today_row("t-sub-2", "c1", "subagent", 70, max(s_ms, now_ms - 3400_000))
        self._today_row("t-main-2", "s1", "main_turn", 80, max(s_ms, now_ms - 3300_000))
        # sync 里块的应用顺序是 … → today → all_projects → …：让 all_projects 一进门就抛，此时 today 已经
        # 应用在影子上
        with mock.patch.object(zusage._IncrState, "_apply_all_projects", autospec=True,
                               side_effect=sqlite3.Error("injected after today partition apply")):
            with self.assertRaises(sqlite3.Error):
                st.sync(self.con)
        new = (st.today_sub, st.today_main, st.today_sub_raw, st.today_main_raw)
        for a, b in zip(old, new):
            self.assertIs(a, b)
        self.assertEqual((list(new[0][:7]) + [sorted(new[0][7]), sorted(new[0][8])] + list(new[0][9:]),
                          list(new[1][:7]) + [sorted(new[1][7]), sorted(new[1][8])] + list(new[1][9:]),
                          {k: list(v) for k, v in new[2].items()}, {k: list(v) for k, v in new[3].items()}), old_view)
        self.assertTrue(st.sync(self.con))
        self.assertEqual((st.today_sub[0], st.today_main[0]), (2, 2))

    def test_today_scope_is_not_served_until_the_today_block_is_ready(self):
        """_ensure_today 先建出空的分区桶、累加完才把 today 放进 ready。它在已发布的状态上重建 today 块时
        中途抛 Python 异常：桶已经存在但没建完，get_today_scope 必须返回 None 让调用方回退分区 SQL，不能把
        空分区当成「今天 0 次请求」。（变异：把 ready 那个判断去掉，本用例变红。）"""
        self.session("s1")
        now_ms = int(time.time() * 1000)
        day = zusage._day_start()
        s_ms, e_ms = zusage._epoch_ms(day), zusage._epoch_ms(day + timedelta(days=1))
        self._today_row("t-main-1", "s1", "main_turn", 40, max(s_ms, now_ms - 3600_000))
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        self.assertEqual(st.get_today_scope()[1][0][0], 1, "建完之后：主分区 1 次请求")
        real = zusage._IncrState._apply_today
        calls = []

        def flaky(self_, rows):
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError("injected into the first today apply")
            return real(self_, rows)

        st.ready.discard("today")                      # 例如跨日之后 today 块要在已发布的状态上重建
        with mock.patch.object(zusage._IncrState, "_apply_today", flaky):
            with self.assertRaises(RuntimeError):
                st._ensure_today(self.con)
        self.assertNotIn("today", st.ready)
        self.assertIsNotNone(st.today_main, "桶已经建出来了")
        self.assertIsNone(st.get_today_scope(), "没建完的 today 块不能当结果")

    def test_sync_success_leaves_published_model_level_nodes_untouched(self):
        """成功的 delta sync 之后，上一帧已发布的模型级节点（今日模型分组、今日逐模型速率、全部项目逐模型
        速率）内容不变、且与新状态里的节点不是同一对象；今日主/子分区桶同理。"""
        self.session("s1")
        now_ms = int(time.time() * 1000)
        day = zusage._day_start()
        s_ms, e_ms = zusage._epoch_ms(day), zusage._epoch_ms(day + timedelta(days=1))
        self._today_row("p-main-1", "s1", "main_turn", 40, max(s_ms, now_ms - 3600_000))
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        self.assertTrue(st.sync(self.con))
        self.assertGreater(st.today_main[0], 0)
        old = {name: getattr(st, name) for name in
               ("today_per_model", "today_models", "ap_per_model", "today_main", "today_main_raw")}
        old_view = ({k: list(v) for k, v in old["today_per_model"].items()},
                    {k: list(v) for k, v in old["today_models"].items()},
                    {k: list(v) for k, v in old["ap_per_model"].items()},
                    list(old["today_main"]), {k: list(v) for k, v in old["today_main_raw"].items()})
        self._today_row("p-main-2", "s1", "main_turn", 90, max(s_ms, now_ms - 3500_000))
        self.assertTrue(st.sync(self.con))
        self.assertEqual(({k: list(v) for k, v in old["today_per_model"].items()},
                          {k: list(v) for k, v in old["today_models"].items()},
                          {k: list(v) for k, v in old["ap_per_model"].items()},
                          list(old["today_main"]), {k: list(v) for k, v in old["today_main_raw"].items()}), old_view)
        for name in ("today_per_model", "today_models", "ap_per_model", "today_main", "today_main_raw"):
            self.assertIsNot(getattr(st, name), old[name], name)
        self.assertEqual(st.today_main[0], 2)

    def test_covers_unchanged_rechecks_unless_cache_watermark_and_rules_both_match(self):
        """未变路径的 covers 复核（抽成函数后第一次单独钉住）：缓存新鲜、水位对得上、规则也对得上，三者齐备才
        免查；水位不同或规则不同都回查 SQL。（审查 B 路：去掉水位比较或规则比较，此前都绿。）"""
        self.session("s1")
        self.usage("base-1", "s1")
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        self.assertTrue(st.covers_agg_valid)
        saved = dict(zusage._COVERS_CACHE)                  # 本用例往里写了水位与规则：结束前复位（这个类的 setUp 不清它）
        self.addCleanup(lambda: (zusage._COVERS_CACHE.clear(), zusage._COVERS_CACHE.update(saved)))
        fresh = lambda wm, rules: zusage._COVERS_CACHE.update(ts=time.monotonic(), wm=wm, rules=rules)  # noqa: E731
        fresh(("another-db", 7), st.covers)                   # 水位不是这个库的这一行
        with mock.patch.object(zusage, "_provider_first_token_cover_rules", return_value=st.covers) as ask:
            self.assertTrue(st._covers_unchanged(self.con, st.last_rowid))
        self.assertEqual(ask.call_count, 1, "水位对不上：必须回查")
        fresh((st.dbkey, st.last_rowid), object())            # 规则对不上
        with mock.patch.object(zusage, "_provider_first_token_cover_rules", return_value=st.covers) as ask:
            self.assertTrue(st._covers_unchanged(self.con, st.last_rowid))
        self.assertEqual(ask.call_count, 1, "规则对不上：必须回查")
        fresh((st.dbkey, st.last_rowid), st.covers)           # 三者齐备：免查
        with mock.patch.object(zusage, "_provider_first_token_cover_rules", side_effect=AssertionError("应当免查")):
            self.assertTrue(st._covers_unchanged(self.con, st.last_rowid))

    def test_frame_without_a_stamp_probes_and_leaves_no_short_circuit_behind(self):
        """取不到变化戳的那一帧（替身连接不支持 pragma data_version 之类）：照常走探针、不抛异常，并且不给下一帧
        留下可短路的戳——下一帧取到了戳，仍要发探针；第三帧才短路。（审查 B 路：去掉 _remember_probe 里
        「戳取不到」的分支，第一帧在记戳时取 stamp[0] 抛 TypeError。）"""
        self.session("s1")
        self.usage("base-1", "s1")
        st = zusage._incr_get(self.con)
        st._ensure_unified(self.con)
        stmts = []
        self.con.set_trace_callback(stmts.append)
        try:
            with mock.patch.object(zusage, "_db_change_stamp", return_value=None):
                self.assertTrue(st.sync(self.con))             # 没有戳：不能短路，发探针
            self.assertEqual((st.probe_dv, st.probe_con, st.probe_changes), (None, None, None))
            first = sum("select (select max(rowid) from model_usage)" in s for s in stmts)
            stmts.clear()
            self.assertTrue(st.sync(self.con))                 # 取到戳：与「没有戳」比对不上，照常发探针
            second = sum("select (select max(rowid) from model_usage)" in s for s in stmts)
            stmts.clear()
            self.assertTrue(st.sync(self.con))                 # 第三帧：上一帧记下了戳，库未变，短路
            third = sum("select (select max(rowid) from model_usage)" in s for s in stmts)
        finally:
            self.con.set_trace_callback(None)
        self.assertEqual((first, second, third), (1, 1, 0))

    def test_snapshot_prefetch_guards_stub_connection_without_row_factory(self):
        # 桩连接（row_factory 非 sqlite3.Row）下帧内预取必须跳过，不触发 tool_usage 批查 KeyError
        class StubCursor(list):
            def fetchone(self):
                return self[0] if self else None

            def fetchall(self):
                return list(self)

        stub = mock.Mock()
        stub.row_factory = None
        executed = []

        def fake_exec(sql, params=()):
            executed.append(sql)
            return StubCursor([(0, 0)])

        stub.execute.side_effect = fake_exec
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_remote_setup", return_value=None), \
                mock.patch.object(zusage, "_today_usage", return_value=(0,) * 16), \
                mock.patch.object(zusage, "_scan_session_ids", return_value=[("s1", 1000)]), \
                mock.patch.object(zusage, "_session_snapshot",
                                  side_effect=lambda c, s, cfg: zusage._empty_snapshot(s, cfg)):
            res = zusage.snapshot("s1", serve_con=stub)
        self.assertEqual(res["session"]["sid"], "s1")
        self.assertFalse(any("from tool_usage where session_id in" in s.lower() for s in executed))


if __name__ == "__main__":
    unittest.main()
