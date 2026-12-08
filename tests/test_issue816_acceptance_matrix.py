# -*- coding: utf-8 -*-
import copy
import json
import os
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module
from tests.test_project_usage import DRIFT_SCHEMA, SCHEMA


zusage = load_module("issue816_acceptance_matrix_zusage", "zusage.py")


def setUpModule():
    if zusage._pricing is not None:
        zusage._pricing.start_refresh = mock.Mock(return_value=None)


class MatrixBase(unittest.TestCase):
    CACHE_NAMES = (
        "_AGG_CACHE", "_AGG_WM", "_PROJ_CACHE", "_PROJ_WM", "_PROJ_REV",
        "_SESS_CACHE", "_SESS_WM", "_SESS_REV", "_COMPACT_CACHE",
        "_SPEED_CACHE", "_SPEED_WM", "_SPEED_META", "_DAYS_CACHE", "_DAYS_WM", "_INCR_STATES",
        "_REMOTE_NEG",
    )

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="issue816-matrix-")
        self.addCleanup(self.tmp.cleanup)
        for name in self.CACHE_NAMES:
            getattr(zusage, name).clear()
            self.addCleanup(getattr(zusage, name).clear)
        self.db = str(Path(self.tmp.name) / "usage.sqlite")
        self.con = self.new_connection(self.db)
        self.addCleanup(self.con.close)

    def new_connection(self, path, schema=SCHEMA):
        con = sqlite3.connect(path)
        con.row_factory = sqlite3.Row
        if not con.execute("select 1 from sqlite_master where type='table' and name='session'").fetchone():
            con.executescript(schema)
        return con

    def session(self, sid, project="p1", directory="/one", parent=None,
                title=None, created=100, con=None):
        con = con or self.con
        columns = {row[1] for row in con.execute("pragma table_info(session)")}
        values = {"id": sid, "title": title if title is not None else sid,
                  "parent_id": parent, "project_id": project,
                  "directory": directory, "time_created": created}
        values = {key: value for key, value in values.items() if key in columns}
        con.execute(
            "insert into session (%s) values (%s)" %
            (",".join(values), ",".join("?" * len(values))), tuple(values.values()))
        con.commit()

    def usage(self, rid, sid, turn=None, status="completed", started=1000,
              completed=2000, total=100, query_source="main_turn", model="GLM-5.3",
              provider="account:test", context_exceeded=0, con=None):
        con = con or self.con
        con.execute(
            """insert into model_usage (id,session_id,turn_id,query_source,provider_id,model_id,status,
               started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,
               input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,
               cache_creation_input_tokens,computed_total_tokens,tool_call_count,retry_count,
               context_exceeded) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (rid, sid, turn, query_source, provider, model, status, started,
             started + 500 if started is not None else None, completed, 1000, 500,
             60, 30, 0, 0, 0, total, 0, 0, context_exceeded))
        con.commit()

    def snapshot(self, sid="s", con=None, **kwargs):
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_remote_setup", return_value=None):
            return zusage.snapshot(sid, serve_con=con or self.con, **kwargs)

    def update_session(self, sql):
        writer = self.new_connection(self.db)
        try:
            writer.execute(sql)
            writer.commit()
        finally:
            writer.close()


class Data02FrameIsolationTests(MatrixBase):
    def test_data_01_frame_reuses_watermark_and_project_membership(self):
        self.session("main")
        self.session("child", parent="main")
        self.usage("row", "child")
        scope = [self.con, zusage._FRAME_UNSET, zusage._FRAME_UNSET, {}]
        token = zusage._FRAME_CONTEXT.set(scope)
        self.addCleanup(zusage._FRAME_CONTEXT.reset, token)
        real = self.con.execute
        calls = []

        class Connection:
            def execute(self, *args):
                calls.append(args[0])
                return real(*args)

        con = Connection()
        scope[0] = con
        first = zusage._usage_watermark(con)
        self.assertEqual(zusage._usage_watermark(con), first)
        first_members = zusage._project_members(con, "p1", "/one")
        self.assertEqual(zusage._project_members(con, "p1", "/one"), first_members)
        self.assertEqual(len(calls), 4, "水位 1 次；主会话 1 次；子会话重复键各 1 次")
        zusage._project_members(con, "p1", "/one", fresh=True)
        self.assertEqual(len(calls), 6, "fresh 必须重查主、子会话，不能复用帧结果")

    def test_data_02_nested_frame_restores_outer_scope_and_cleans_on_error(self):
        self.session("s")
        self.usage("r", "s")
        self.assertIsNotNone(zusage._incr_get(self.con))
        outer_scope = None
        inner_scope = None
        real_sync = zusage._IncrState.sync
        sync_calls = []
        nested_running = False

        def nested(con):
            nonlocal outer_scope, inner_scope, nested_running
            if nested_running:
                return []
            nested_running = True
            outer_scope = zusage._FRAME_CONTEXT.get()
            try:
                zusage._incr_get(con)
                self.snapshot("")
                inner_scope = zusage._FRAME_CONTEXT.get()
                self.assertGreater(len(sync_calls), 1,
                                   "内层强制新 scope 必须重新 sync，不能复用外层帧结果")
                self.assertIs(zusage._FRAME_CONTEXT.get(), outer_scope)
                before_outer_resume = len(sync_calls)
                zusage._incr_get(con)
                self.assertEqual(len(sync_calls), before_outer_resume,
                                 "嵌套帧退出后外层继续使用自己的已同步状态")
                self.assertIs(zusage._FRAME_CONTEXT.get(), outer_scope)
            finally:
                nested_running = False
            return []

        with mock.patch.object(zusage, "_scan_session_ids", side_effect=nested), \
                mock.patch.object(zusage._IncrState, "sync", autospec=True,
                                  side_effect=lambda state, conn: sync_calls.append(conn) or real_sync(state, conn)):
            self.snapshot("s")
        self.assertIsNotNone(outer_scope)
        self.assertIsNotNone(inner_scope)
        self.assertIsNone(zusage._FRAME_CONTEXT.get())

        zusage._AGG_CACHE.clear()
        zusage._AGG_WM.clear()
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 200000}), \
                mock.patch.object(zusage, "_scan_session_ids", side_effect=nested), \
                mock.patch.object(zusage, "_remote_setup", side_effect=RuntimeError("inner failure")):
            with self.assertRaises(RuntimeError):
                zusage.snapshot("s", serve_con=self.con)
        self.assertIsNone(zusage._FRAME_CONTEXT.get())

    def test_data_02_close_reopen_and_threads_do_not_share_frame_or_connection(self):
        self.session("s")
        self.usage("r1", "s")
        self.snapshot("s")
        self.con.close()
        self.con = self.new_connection(self.db)
        self.addCleanup(self.con.close)
        self.assertEqual(self.snapshot("s")["session"]["total"], 100)

        scopes = []

        def work(_):
            con = self.new_connection(self.db)
            try:
                self.snapshot("s", con=con)
                scope = zusage._FRAME_CONTEXT.get()
                return scope
            finally:
                con.close()

        with ThreadPoolExecutor(max_workers=2) as pool:
            scopes = list(pool.map(work, range(2)))
        self.assertEqual(scopes, [None, None])


class Data03ConditionalAggregationTests(MatrixBase):
    def test_data_03_empty_null_zero_error_and_running_full_light(self):
        self.session("empty", created=700)
        self.assertEqual(zusage._session_time_and_exc(self.con, "empty", True),
                         (None, None, None, 0))
        empty_full = zusage._session_snapshot(self.con, "empty", {"context_window": 200000})
        empty_light = zusage._light_snapshot(self.con, "empty", {"context_window": 200000})
        for row in (empty_full, empty_light):
            self.assertEqual((row["started"], row["last_at"], row["ctx_exc"]), (700, 0, 0))
            self.assertFalse(row["active"])

        self.session("s", created=700)
        self.usage("null", "s", started=None, completed=None)
        self.usage("zero", "s", started=0, completed=0)
        self.usage("err", "s", status="error", started=3000, completed=4000,
                   context_exceeded=1)
        self.usage("running", "s", status="running", started=5000, completed=None,
                   context_exceeded=1)
        self.assertEqual(zusage._session_time_and_exc(self.con, "s", True),
                         (0, 0, 4000, 5000))
        self.assertEqual(zusage._session_time_and_exc(self.con, "s", False),
                         (0, 0, 4000, 0))
        light = zusage._light_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual((light["started"], light["last_at"], light["ctx_exc"]), (700, 0, 0))
        with mock.patch.object(zusage.time, "time", return_value=5.0):
            light = zusage._light_snapshot(self.con, "s", {"context_window": 200000})
            self.assertTrue(light["active"])

    def test_data_03_light_old_schema_never_references_context_exceeded(self):
        old = self.new_connection(str(Path(self.tmp.name) / "old.sqlite"), DRIFT_SCHEMA)
        self.addCleanup(old.close)
        self.session("s", created=900, con=old)
        statements = []
        old.set_trace_callback(statements.append)
        row = zusage._light_snapshot(old, "s", {"context_window": 200000})
        self.assertEqual((row["started"], row["ctx_exc"]), (900, 0))
        self.assertFalse(any("context_exceeded" in sql for sql in statements))

    def test_data_03_turn_min_max_and_error_only_contract(self):
        self.session("s", created=100)
        self.usage("a", "s", turn="t", started=1000, completed=2000)
        self.usage("b", "s", turn="t", started=500, completed=3000)
        full = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual((full["last_turn"]["started"], full["last_turn"]["ended"]), (500, 3000))

        self.session("errors", created=800)
        self.usage("e", "errors", status="error", started=2000, completed=2500)
        for fn in (zusage._session_snapshot, zusage._light_snapshot):
            row = fn(self.con, "errors", {"context_window": 200000})
            self.assertEqual((row["started"], row["last_at"]), (800, 0))


class Data04CompactionFreshnessTests(MatrixBase):
    def compact(self, rid, sid="s", started=1500, completed=1600, model="compact-model"):
        self.usage(rid, sid, started=started, completed=completed, total=0,
                   query_source="compact", model=model)

    def test_data_04_same_rowid_update_does_not_stay_stale_inside_ttl(self):
        self.session("s")
        self.compact("c1")
        now = 1_000_000.0
        with mock.patch.object(zusage.time, "time", return_value=now):
            first = zusage._session_compactions(self.con, ["s"])
        self.assertEqual(first["s"][0]["out"], 30)
        self.con.execute("update model_usage set output_tokens=99 where id='c1'")
        self.con.commit()
        with mock.patch.object(zusage.time, "time", return_value=now + 0.001):
            second = zusage._session_compactions(self.con, ["s"])
            self.assertEqual(second["s"][0]["out"], 30,
                             "同 rowid UPDATE 无法被低成本水位探针识别")
        with mock.patch.object(zusage.time, "time",
                               return_value=now + zusage._INCR_REBUILD_MS / 1000):
            rebuilt = zusage._session_compactions(self.con, ["s"])
        self.assertEqual(rebuilt["s"][0]["out"], 99)

    def test_data_04_delete_invalidates_immediately(self):
        self.session("s")
        self.compact("c1")
        self.assertIsNotNone(zusage._session_compactions(self.con, ["s"]))
        self.con.execute("delete from model_usage where id='c1'")
        self.con.commit()
        self.assertIsNone(zusage._session_compactions(self.con, ["s"]))

    def test_data_04_same_rowid_replacement_invalidates_immediately(self):
        self.session("s")
        self.compact("c2", started=1700, completed=1800)
        before = zusage._session_compactions(self.con, ["s"])["s"][0]["ts"]
        cursor = self.con.execute("select * from model_usage where id='c2'")
        columns = [item[0] for item in cursor.description]
        values = list(cursor.fetchone())
        old_rowid = self.con.execute("select rowid from model_usage where id='c2'").fetchone()[0]
        self.con.execute("delete from model_usage where id='c2'")
        values[columns.index("id")] = "c3"
        values[columns.index("started_at")] = 1900
        values[columns.index("completed_at")] = 2000
        self.con.execute(
            "insert into model_usage (rowid,%s) values (%s)" %
            (",".join(columns), ",".join("?" * (len(columns) + 1))),
            [old_rowid] + values)
        self.con.commit()
        after = zusage._session_compactions(self.con, ["s"])["s"][0]["ts"]
        self.assertEqual((before, after), (1800, 2000))

    def test_data_04_same_started_order_cap_and_freshness_boundary(self):
        self.session("s")
        for index in range(25):
            self.compact("c%02d" % index, started=1000, completed=2000 + index)
        now = 1_000_000.0
        real_query = zusage._session_compactions_uncached
        nonempty_queries = []

        def counted_query(con, sids):
            if sids:
                nonempty_queries.append(list(sids))
            return real_query(con, sids)

        with mock.patch.object(zusage.time, "time", return_value=now), \
                mock.patch.object(zusage, "_session_compactions_uncached", side_effect=counted_query):
            records = zusage._session_compactions(self.con, ["s"])["s"]
        key = (zusage._db_cache_key(self.con), "s")
        compact_stamp = zusage._COMPACT_CACHE[key][1]
        self.assertEqual([record["ts"] for record in records], list(range(2000, 2024)))
        self.assertEqual(nonempty_queries, [["s"]])
        with mock.patch.object(zusage, "_session_compactions_uncached", side_effect=counted_query):
            with mock.patch.object(zusage.time, "time", return_value=now + 19.999):
                cached = zusage._session_compactions(self.con, ["s"])
            self.assertEqual(nonempty_queries, [["s"]])
            self.assertEqual(len(cached["s"]), 24)
            with mock.patch.object(zusage.time, "time", return_value=now + 20.001):
                refreshed = zusage._session_compactions(self.con, ["s"])
            self.assertEqual(nonempty_queries, [["s"], ["s"]])
            self.assertEqual(len(refreshed["s"]), 24)
        self.assertEqual(compact_stamp, int(now * 1000))


class Cache02MembershipTests(MatrixBase):
    def test_cache_02_empty_directory_wildcard_child_invalidates_without_unrelated_recompute(self):
        self.session("main", project="p", directory=None)
        self.session("child", project="p", directory=None, parent="main")
        self.session("other", project="p", directory="/other")
        self.usage("m1", "main", total=100)
        self.usage("o1", "other", total=50)
        self.assertEqual(zusage._project_usage(self.con, "main")["total"], 150)
        self.usage("c1", "child", total=25)
        self.assertEqual(zusage._project_usage(self.con, "main")["total"], 175)
        other_key = (zusage._db_cache_key(self.con), ("p", "/other"))
        self.assertNotIn(other_key, zusage._PROJ_CACHE)

    def test_cache_02_late_parent_and_orphan_revalidate_old_and_new_projects(self):
        self.session("root", project="new", directory="/new")
        self.session("child", project="old", directory="/old", parent="missing")
        self.usage("root-usage", "root", total=100)
        self.usage("child-usage", "child", total=40)
        old_before = zusage._all_projects_usage(self.con)
        self.assertEqual(old_before["total"], 140)
        all_before = zusage._all_projects_usage(self.con)
        self.assertEqual(sum(p["total"] for p in all_before["projects"]), 140)

        self.update_session("update session set parent_id='root', project_id='new', directory=NULL where id='child'")
        new_after = zusage._project_usage(self.con, "child")
        self.assertEqual(new_after["total"], 140)
        all_after = zusage._all_projects_usage(self.con)
        self.assertEqual(all_after["total"], 140)
        self.assertEqual(len(all_after["projects"]), 1)
        self.assertEqual(all_after["projects"][0]["name"], "new")

        self.update_session("update session set parent_id='missing' where id='child'")
        all_key = (zusage._db_cache_key(self.con), zusage._ALLPROJ_CACHE_KEY)
        stamp = zusage._PROJ_CACHE[all_key][0]
        with mock.patch.object(zusage.time, "time", return_value=stamp / 1000 + 2.001):
            orphan_all = zusage._all_projects_usage(self.con)
        self.assertEqual(sorted(p["total"] for p in orphan_all["projects"]), [40, 100])


class Cache03MetadataTests(MatrixBase):
    def test_cache_03_warm_speed_and_project_do_not_materialize_all_sessions(self):
        self.session("s")
        self.session("unrelated", project="other", directory="/other")
        self.usage("r", "s")
        now = 1_000_000.0
        with mock.patch.object(zusage.time, "time", return_value=now):
            speed = zusage._speed_history_cached(self.con)
            project = zusage._project_usage(self.con, "s")
        statements = []
        self.con.set_trace_callback(statements.append)
        self.addCleanup(self.con.set_trace_callback, None)
        self.con.execute("update session set title='irrelevant' where id='unrelated'")
        self.con.commit()
        with mock.patch.object(zusage.time, "time", return_value=now + 2.001):
            self.assertIs(zusage._speed_history_cached(self.con), speed)
            self.assertEqual(zusage._project_usage(self.con, "s"), project)
        self.assertFalse(any("from session order by rowid" in sql for sql in statements))

    def test_cache_03_speed_delete_and_replace_visible_after_ttl(self):
        self.session("s")
        self.usage("r", "s")
        now = 1_000_000.0
        with mock.patch.object(zusage.time, "time", return_value=now):
            before = zusage._speed_history_cached(self.con)
        self.con.execute("delete from session where id='s'")
        self.con.commit()
        with mock.patch.object(zusage.time, "time", return_value=now + 2.001):
            deleted = zusage._speed_history_cached(self.con)
        self.assertEqual(deleted["turns"], [])
        self.session("s", title="replacement")
        with mock.patch.object(zusage.time, "time", return_value=now + 4.002):
            replaced = zusage._speed_history_cached(self.con)
        self.assertEqual(replaced["snames"], ["replacement"])
        self.assertNotEqual(before["snames"], replaced["snames"])

    def test_cache_03_rename_invalidates_speed_and_session_without_usage(self):
        self.session("s", title="old")
        self.usage("r", "s", started=1000, completed=2000)
        now = 1_000_000.0
        with mock.patch.object(zusage.time, "time", return_value=now):
            first = zusage._speed_history_cached(self.con)
        self.assertEqual(first["snames"], ["old"])
        full_before = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.update_session("update session set title='new' where id='s'")
        full_after = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(full_after["title"], "new")
        self.assertEqual(full_after["total"], full_before["total"])
        with mock.patch.object(zusage.time, "time", return_value=now + 20.001):
            second = zusage._speed_history_cached(self.con)
        self.assertEqual(second["snames"], ["new"],
                         "rename 可沿用原短 TTL，但不得超过 20 秒 freshness 上界")

    def test_cache_03_project_migration_and_directory_change_refresh_old_new(self):
        self.session("a", project="old", directory="/a")
        self.session("b", project="new", directory="/b")
        self.usage("a1", "a", total=100)
        self.usage("b1", "b", total=50)
        self.assertEqual(zusage._project_usage(self.con, "a")["total"], 100)
        self.assertEqual(zusage._project_usage(self.con, "b")["total"], 50)
        self.update_session("update session set project_id='new', directory=NULL where id='a'")
        moved = zusage._project_usage(self.con, "a")
        self.assertEqual(moved["total"], 150)
        self.assertEqual(moved["project_id"], "new")
        self.assertEqual(zusage._project_usage(self.con, "a")["total"], 150)
        self.assertEqual(zusage._project_usage(self.con, "b")["total"], 50)
        self.update_session("update session set directory='/renamed' where id='b'")
        self.assertEqual(zusage._project_usage(self.con, "a")["total"], 150)
        all_projects = zusage._all_projects_usage(self.con)
        self.assertEqual(sorted(p["total"] for p in all_projects["projects"]), [50, 100])

    def test_cache_03_wildcard_project_rename_invalidates_immediately(self):
        self.session("a", project="p", directory=None)
        self.session("b", project="p", directory="/b")
        self.usage("a1", "a", total=100)
        self.usage("b1", "b", total=50)
        self.assertEqual(zusage._project_usage(self.con, "a")["total"], 150)
        self.update_session("update session set directory='/renamed' where id='b'")
        self.assertEqual(zusage._project_usage(self.con, "a")["total"], 150)

    def test_cache_03_all_projects_rechecks_metadata_without_project_helper(self):
        self.session("a", project="p", directory="/a")
        self.session("b", project="p", directory="/b")
        self.usage("a1", "a", total=100)
        self.usage("b1", "b", total=50)
        now = 1_000_000.0
        with mock.patch.object(zusage.time, "time", return_value=now):
            before = zusage._all_projects_usage(self.con)
            self.assertEqual(zusage._project_usage(self.con, "a")["total"], 100)
        self.update_session("update session set directory='/renamed' where id='b'")
        with mock.patch.object(zusage.time, "time", return_value=now + 0.1):
            after = zusage._all_projects_usage(self.con)
        self.assertEqual(sorted(p["directory"] for p in after["projects"]), ["/a", "/renamed"])
        self.assertNotEqual(before["projects"], after["projects"])


class Cache05IdentityAndFreshnessTests(MatrixBase):
    def isolated_pricing(self):
        pricing = zusage._pricing
        if pricing is None:
            self.skipTest("token_pricing 模块缺失")
        for name in ("_CFG", "_CACHE_PATH", "_CACHE_ST", "_OVERLAY", "_FX",
                     "_MERGED", "_GEN", "_IDX", "_IDX_GEN"):
            value = getattr(pricing, name)
            patcher = mock.patch.object(pricing, name, value.copy() if isinstance(value, dict) else value)
            patcher.start()
            self.addCleanup(patcher.stop)
        pricing.configure({}, config_dir=self.tmp.name)
        return pricing

    def write_pricing(self, pricing, factor):
        path = Path(self.tmp.name) / "pricing-cache.json"
        path.write_text(json.dumps({
            "version": pricing.CACHE_VERSION,
            "pricing": {"acceptance-provider/acceptance-model": {
                "input": factor, "output": factor,
                "cache_read": factor, "cache_write": factor,
            }},
        }), encoding="utf-8")
        stat = path.stat()
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
        pricing.current_table()
        self.assertEqual(pricing.lookup_full("acceptance-model", "acceptance-provider")[0]["output"], factor)

    def test_cache_05_same_sid_remote_real_dbkeys_and_route_scopes(self):
        connections = []
        for label, total in (("a", 100), ("b", 200)):
            path = str(Path(self.tmp.name) / (label + ".sqlite"))
            con = self.new_connection(path)
            connections.append(con)
            self.session("shared", con=con)
            self.usage("r-" + label, "shared", total=total, con=con)
            self.assertEqual(zusage.session_usage(con, "shared")["total"], total)
        self.addCleanup(lambda: [con.close() for con in connections])
        keys = {zusage._db_cache_key(con) for con in connections}
        self.assertEqual(len(keys), 2)
        self.assertEqual(zusage.session_usage(connections[0], "shared")["total"], 100)
        self.assertEqual(zusage.session_usage(connections[1], "shared")["total"], 200)
        self.assertEqual(set(zusage._INCR_STATES), keys)

        setup = {"targets": {"a": {"timeout_s": 2}, "b": {"timeout_s": 2}},
                 "identities": {"remote:a": "a", "remote:b": "b"},
                 "default": None}
        def remote(sids, rc, key):
            return ({"shared": {"sid": "shared", "total": 100 if key == "a" else 200}}, None, None)
        with mock.patch.object(zusage, "_remote_exec", side_effect=remote):
            by, _, _ = zusage._remote_fetch(
                ["shared"], set(), setup,
                scopes=[("shared", "remote:a"), ("shared", "remote:b")])
        self.assertEqual(by[("shared", "remote:a")]["total"], 100)
        self.assertEqual(by[("shared", "remote:b")]["total"], 200)

    def test_cache_05_pricing_config_change_refreshes_project_and_all_projects_by_20s(self):
        pricing = self.isolated_pricing()
        self.session("s")
        self.usage("r", "s", model="acceptance-model", provider="acceptance-provider")
        now = 1_000_000.0
        self.write_pricing(pricing, 1)
        with mock.patch.object(zusage.time, "time", return_value=now):
            project_before = zusage._project_usage(self.con, "s", with_models=True)
            all_before = zusage._all_projects_usage(self.con)
        self.write_pricing(pricing, 2)
        with mock.patch.object(zusage.time, "time", return_value=now + 20.001):
            project_after = zusage._project_usage(self.con, "s", with_models=True)
            all_after = zusage._all_projects_usage(self.con)
        self.assertEqual(project_after["cost_usd"], project_before["cost_usd"] * 2)
        self.assertEqual(all_after["cost_usd"], all_before["cost_usd"] * 2)

    def test_cache_05_pricing_config_change_refreshes_session_cost_immediately(self):
        pricing = self.isolated_pricing()
        self.session("s")
        self.usage("r", "s", model="acceptance-model", provider="acceptance-provider")
        self.write_pricing(pricing, 1)
        session_before = zusage._session_models_cost(self.con, "s", {})
        self.write_pricing(pricing, 2)
        session_after = zusage._session_models_cost(self.con, "s", {})
        self.assertEqual(session_after[1], session_before[1] * 2)

    def test_cache_05_pricing_config_change_refreshes_speed_cost_by_20s(self):
        pricing = self.isolated_pricing()
        self.session("s")
        self.usage("r", "s", model="acceptance-model", provider="acceptance-provider")
        now = 1_000_000.0
        self.write_pricing(pricing, 1)
        with mock.patch.object(zusage.time, "time", return_value=now):
            speed_before = zusage._speed_history_cached(self.con)
        self.write_pricing(pricing, 2)
        with mock.patch.object(zusage.time, "time", return_value=now + 20.001):
            speed_after = zusage._speed_history_cached(self.con)
        self.assertEqual(speed_after["turns"][0]["c"], speed_before["turns"][0]["c"] * 2)

    def test_cache_05_time_fields_active_boundary_and_rev(self):
        self.session("s", created=0)
        self.usage("r", "s", started=0, completed=0)
        with mock.patch.object(zusage.time, "time", return_value=1000.0):
            first = zusage._light_snapshot(self.con, "s", {"context_window": 200000})
            self.assertEqual((first["started"], first["active"]), (0, False))
        self.con.execute("update model_usage set completed_at=1000000 where id='r'")
        self.con.commit()
        with mock.patch.object(zusage.time, "time", return_value=1000.0 + zusage.SESSION_TIMEOUT_MS / 1000 - 0.001):
            active = zusage._light_snapshot(self.con, "s", {"context_window": 200000})
        with mock.patch.object(zusage.time, "time", return_value=1000.0 + zusage.SESSION_TIMEOUT_MS / 1000):
            expired = zusage._light_snapshot(self.con, "s", {"context_window": 200000})
        self.assertTrue(active["active"])
        self.assertFalse(expired["active"])

        value = {"turns": []}
        with mock.patch.object(zusage, "_speed_history", return_value=value):
            first_value = zusage._speed_history_cached(self.con)
            first_rev = zusage._rev_of("speed_history", first_value)
            self.assertEqual(zusage._with_rev("speed_history", first_value, first_rev),
                             {"speed_history_rev": first_rev})
        with mock.patch.object(zusage, "_speed_history", return_value={"turns": [1]}):
            for key, (stamp, val) in list(zusage._SPEED_CACHE.items()):
                zusage._SPEED_CACHE[key] = (stamp - zusage._SPEED_HISTORY_TTL_MS - 1, val)
            second_value = zusage._speed_history_cached(self.con)
            second_rev = zusage._rev_of("speed_history", second_value)
        self.assertNotEqual(first_rev, second_rev)


class Data03TurnReuseTests(Cache05IdentityAndFreshnessTests):
    def test_data_03_turn_update_pricing_and_max_age_match_uncached(self):
        pricing = self.isolated_pricing()
        self.session("s", title="old")
        self.usage("r", "s", turn="t", started=1000, completed=2000,
                   model="acceptance-model", provider="acceptance-provider")
        self.con.execute("alter table turn_usage add column time_updated integer")
        self.con.execute(
            "insert into turn_usage values ('s','t','completed',1,0,0,0,60,30,0,0,0,100,1000,500,1000)")
        self.con.commit()
        now = 1_000_000.0
        self.write_pricing(pricing, 1)
        with mock.patch.object(zusage.time, "time", return_value=now):
            first = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
            first_segments = zusage._speed_segments(self.con, "s")
            cached = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(cached, first)
        self.con.execute("update turn_usage set output_tokens=90,computed_total_tokens=150,time_updated=2000 where session_id='s'")
        self.con.commit()
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        actual = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(actual["last_turn"], expected["last_turn"], "轮表原地更新必须立即可见")
        self.write_pricing(pricing, 2)
        self.assertEqual(zusage._session_snapshot(
            self.con, "s", {"context_window": 200000})["last_turn"]["cost_usd"],
                         expected["last_turn"]["cost_usd"] * 2)
        self.assertEqual(zusage._speed_segments(self.con, "s")[0]["c"], first_segments[0]["c"] * 2)
        self.update_session("update session set title='new' where id='s'")
        self.assertEqual(zusage._session_snapshot(
            self.con, "s", {"context_window": 200000})["title"], "new")
        for key, (stamp, value) in list(zusage._SESS_CACHE.items()):
            if "last_turn:" in key[2] or "speed_segs:" in key[2]:
                zusage._SESS_CACHE[key] = (stamp - zusage._WM_MAX_AGE_MS - 1, value)
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(zusage._session_snapshot(
            self.con, "s", {"context_window": 200000})["last_turn"], expected["last_turn"],
                         "20 秒兜底必须重算最近轮")

    def test_data_03_turn_reuse_stays_bounded_and_returns_independent_values(self):
        self.session("s")
        self.usage("r", "s", turn="t")
        now = 1_000_000.0
        with mock.patch.object(zusage.time, "time", return_value=now):
            for index in range(40):
                zusage._turn_state_version(self.con, "s", turn_id="t" if index % 2 == 0 else None)
                zusage._speed_segments(self.con, "s")
            self.assertLessEqual(len(zusage._SESS_CACHE), 34)
        first = zusage._speed_segments(self.con, "s")
        first[0]["v"] = -1
        self.assertNotEqual(zusage._speed_segments(self.con, "s")[0]["v"], -1)

    def test_data_03_turn_schema_without_update_time_uses_uncached_path(self):
        self.session("s")
        self.usage("r", "s", turn="t")
        calls = []
        original = zusage._turn_rate

        def counted(rows, covers, per_model=None):
            calls.append(1)
            return original(rows, covers, per_model)

        with mock.patch.object(zusage, "_turn_rate", side_effect=counted):
            self.con.execute(
                "insert into turn_usage values ('s','t','completed',1,0,0,0,60,30,0,0,0,100,1000,500)")
            self.con.commit()
            zusage._SESS_CACHE.clear()
            zusage._SESS_REV.clear()
            zusage._SESS_WM.clear()
            zusage._session_snapshot(self.con, "s", {"context_window": 200000})
            self.con.execute("update turn_usage set output_tokens=90,computed_total_tokens=150")
            self.con.commit()
            updated = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
            zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(len(calls), 4, "会话均速可跨帧复用；最近轮无内容版本时每帧实时计算")
        self.assertEqual(updated["last_turn"]["output"], 90)
        self.assertFalse(any(key[2].startswith("last_turn:") for key in zusage._SESS_CACHE))

    def test_data_03_speed_segments_key_uses_actual_covers(self):
        self.session("s")
        self.usage("r", "s", turn="t", started=1000, completed=11000,
                   model="claude-opus-5-5", provider="provider-p")
        empty = zusage._speed_segments(self.con, "s", frozenset())
        covered = zusage._speed_segments(self.con, "s", frozenset({"provider-p"}))
        with mock.patch.object(zusage, "_cached_session", side_effect=lambda con, sid, kind, fn: fn()):
            self.assertEqual(covered, zusage._speed_segments(
                self.con, "s", frozenset({"provider-p"})))
            self.assertEqual(empty, zusage._speed_segments(self.con, "s", frozenset()))
        self.assertNotEqual(empty, covered)

    def test_data_03_last_turn_nested_models_are_independent(self):
        pricing = self.isolated_pricing()
        self.session("s")
        self.usage("r", "s", turn="t", model="acceptance-model", provider="acceptance-provider")
        self.con.execute("alter table turn_usage add column time_updated integer")
        self.con.execute(
            "insert into turn_usage values ('s','t','completed',1,0,0,0,60,30,0,0,0,100,1000,500,2000)")
        self.con.commit()
        self.write_pricing(pricing, 1)
        first = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        expected = copy.deepcopy(first["last_turn"])
        first["last_turn"]["models"][0]["model"] = "POISONED"
        first["last_turn"]["models"][0]["rates"]["input"] = -1
        first["last_turn"]["models"].append({"requests": 999999})
        second = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(second["last_turn"], expected)

    def test_data_03_same_timestamp_turn_update_uses_uncached_path(self):
        self.session("s")
        self.usage("r", "s", turn="t")
        self.con.execute("alter table turn_usage add column time_updated integer")
        self.con.execute(
            "insert into turn_usage values ('s','t','completed',1,0,0,0,60,30,0,0,0,100,1000,500,1000)")
        self.con.commit()
        first = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(first["last_turn"]["output"], 30)
        self.con.execute(
            "update turn_usage set output_tokens=90,computed_total_tokens=150 where session_id='s' and turn_id='t'")
        self.con.commit()
        second = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        with mock.patch.object(zusage, "_incr_get", return_value=None):
            expected = zusage._session_snapshot(self.con, "s", {"context_window": 200000})
        self.assertEqual(second["last_turn"], expected["last_turn"])
        self.assertEqual(second["last_turn"]["output"], 90)


if __name__ == "__main__":
    unittest.main()
