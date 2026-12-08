# -*- coding: utf-8 -*-
import copy
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module
from tests.test_project_usage import SCHEMA


zusage = load_module("issue816_cache_zusage", "zusage.py")


class Issue816CacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="issue816-cache-")
        self.addCleanup(self.tmp.cleanup)
        for name in ("_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV", "_SESS_CACHE", "_SESS_WM",
                     "_SESS_REV", "_COMPACT_CACHE", "_SPEED_CACHE",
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


if __name__ == "__main__":
    unittest.main()
