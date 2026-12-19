# -*- coding: utf-8 -*-
"""MiniMax 生产查询、只读隔离及宿主分发的离线契约。"""

import io
import json
import os
import sqlite3
import stat
import sys
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from datetime import datetime, timedelta, tzinfo
from pathlib import Path
from unittest import mock

import minimax_usage as usage
import usage_mcp
import zusage


CORE = ("id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, agent_name TEXT, ts INTEGER, "
        "input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER")
EXTRA = ",turn_id TEXT, model TEXT, reasoning_tokens INTEGER, cost_usd REAL, raw TEXT, future TEXT"
INSERT = "INSERT INTO local_runtime_token_usage VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"


def sample(index=1, sid="A", stamp=10, model="m1", cost=0.125):
    return (index, sid, "main", stamp, 100, 40, 60, 40, "same-turn", model, 6, cost, "PRIVATE", "PRIVATE")


class ChangeZone(tzinfo):
    def utcoffset(self, date):
        return timedelta(hours=-4 if (3, 8, 2) <= (date.month, date.day, date.hour) < (11, 1, 2) else -5)


class MiniMaxTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.db = self.home / "用量 # %22.sqlite"
        env = {"USERPROFILE": tmp.name, "HOME": tmp.name, "ZUSAGE_MINIMAX_DB": str(self.db),
               "ZUSAGE_AGENT": "cli"}
        for patcher in (mock.patch.dict(os.environ, env, clear=True),
                        mock.patch.object(zusage, "_HOST_OVERRIDE", None),
                        mock.patch.object(zusage, "CONFIG_PATH", self.home / "config.json"),
                        mock.patch.object(zusage, "_open_ro", side_effect=AssertionError("legacy fallback")),
                        mock.patch.object(zusage, "zcode_db_path", side_effect=AssertionError("zcode")),
                        mock.patch.object(zusage, "workbuddy_db_path", side_effect=AssertionError("workbuddy")),
                        mock.patch("subprocess.Popen", side_effect=AssertionError("process")),
                        mock.patch("socket.create_connection", side_effect=AssertionError("network"))):
            patcher.start()
            self.addCleanup(patcher.stop)

    def seed(self, rows=(), ddl=CORE + EXTRA):
        with closing(sqlite3.connect(self.db)) as con:
            con.execute(f"CREATE TABLE local_runtime_token_usage ({ddl})")
            con.execute("CREATE TABLE private_data (body TEXT)")
            if rows:
                con.executemany(INSERT, rows)
            con.commit()

    def cli(self, *argv):
        output = io.StringIO()
        with redirect_stdout(output):
            status = zusage.main(list(argv))
        return status, output.getvalue()

    def standalone(self, *argv):
        output = io.StringIO()
        with redirect_stdout(output):
            status = usage.main(list(argv))
        self.assertNotIn('PRIVATE', output.getvalue())
        self.assertNotIn(str(self.home), output.getvalue())
        result = json.loads(output.getvalue())
        self.assertEqual(result['version'], 1)
        self.assertEqual(result['ok'], status == 0)
        return status, result

    def test_standalone_cli_separates_local_mounted_and_mcp_profiles(self):
        today, _ = usage.local_day_bounds()
        self.seed([sample(1, '本地', today), sample(2, 'B', today)])
        mounted = self.db
        self.db = self.home / '.minimax' / 'v2' / 'sqlite' / 'runtime-state.sqlite'
        self.db.parent.mkdir(parents=True)
        self.seed([sample(1, 'local', today)])
        environment = os.environ.copy()
        before = {path: path.read_bytes() for path in self.home.rglob('*') if path.is_file()}
        with mock.patch.object(usage, 'prepare_reader', wraps=usage.prepare_reader) as prepare:
            self.assertEqual(self.standalone()[1]['data']['rows'], 1)
            self.assertEqual(self.standalone('--database', str(mounted), '--scope', 'days:7')[1]['data']['days'][0]['rows'], 2)
            self.assertEqual(self.standalone('--database', str(mounted), '--scope', 'session:本地')[1]['data']['rows'], 1)
            self.assertEqual(self.standalone('--scope', 'session', '--session-id', '本地')[1]['data']['rows'], 0)
            self.assertEqual(usage.query_summary('today', None)['rows'], 2)
            self.assertEqual(prepare.call_count, 5)
        self.assertEqual(os.environ.copy(), environment)
        self.assertEqual(before, {path: path.read_bytes() for path in self.home.rglob('*') if path.is_file()})

    def test_standalone_cli_read_only_filters_and_wal(self):
        self.seed()
        args = ['--database', str(self.db)]
        today, _ = usage.local_day_bounds()
        seen = []
        prepare = usage.prepare_reader

        def check_reader(con):
            seen.append(con.execute('PRAGMA query_only').fetchone()[0])
            return prepare(con)

        with closing(sqlite3.connect(self.db)) as writer, mock.patch.object(usage, 'prepare_reader', check_reader):
            self.assertEqual(writer.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
            writer.executemany(INSERT, [sample(1, 'A', today), sample(2, 'A', today), sample(3, 'a', today)])
            writer.commit()
            query = [*args, '--scope', 'insights', '--session-id', 'A', '--range', 'session',
                     '--search', 'm1', '--days', '7', '--limit', '1']
            page = self.standalone(*query)[1]['data']
            self.assertEqual(page['all_projects']['rows'], 2)
            self.assertEqual(page['next_cursor'], [today, 2])
            other = self.standalone(*query, '--after', str(today), '2')[1]['data']
            self.assertEqual([row['id'] for row in other['records']], [1])
            self.assertEqual(self.standalone(*args, '--scope', 'dashboard', '--session-id', 'A')[1]['data']['session']['rows'], 2)
            self.assertEqual(self.standalone(*args, '--scope', 'models:7')[1]['data']['models'][0]['rows'], 3)
            self.assertEqual(self.standalone(*args, '--scope', 'models', '--session-id', 'A')[1]['data']['models'][0]['rows'], 2)
            self.assertEqual(seen, [1] * 5)

    def test_standalone_cli_rejects_nonlocal_paths_and_invalid_queries_without_disclosure(self):
        invalid = [('--database', path) for path in ('', 'relative.sqlite', 'ssh://PRIVATE/profile',
                   'file:///PRIVATE?mode=rw', '//PRIVATE/share/profile')]
        invalid.extend([('--unknown', 'PRIVATE'), ('--scope', 'days:367'), ('--scope', 'models:367'),
                        ('--scope', 'insights', '--session-id', 'A', '--days', '367'), ('--scope', 'session'),
                        ('--scope', 'insights'), ('--scope', 'git'), ('--scope', 'quota'), ('--scope', 'PRIVATE'),
                        ('--scope', 'today', '--session-id', 'A'), ('--scope', 'week', '--limit', '1'),
                        ('--scope', 'insights', '--session-id', 'A', '--limit', '51')])
        with mock.patch.object(usage, '_open_database', side_effect=AssertionError('unexpected open')):
            for argv in invalid:
                code, result = self.standalone(*argv)
                self.assertEqual((code, result['error']), (2, 'invalid_request'), argv)
        missing = self.home / 'PRIVATE.sqlite'
        code, result = self.standalone('--database', str(missing))
        self.assertEqual((code, result['error']), (1, 'missing_database'))
        self.assertFalse(missing.exists())
        self.seed([sample()])
        missing.write_bytes(b'corrupt data' * 80)
        code, result = self.standalone('--database', str(missing))
        self.assertEqual((code, result['error']), (1, 'corrupt_database'))
        self.assertNotIn('data', result)

    def test_one_profile_and_explicit_routing_only(self):
        self.assertEqual(zusage.resolve_host(), "zcode")
        self.assertEqual(zusage.normalize_host("MCode"), "minimax")
        self.assertEqual(zusage.host_db_path("mcode"), self.db)
        self.assertEqual(zusage.host_source("mcode"), "cli")
        self.assertEqual(zusage.host_source(cfg={"host": "minimax"}), "config")
        os.environ.pop("ZUSAGE_MINIMAX_DB")
        self.assertEqual(usage.database_path(), self.home / ".minimax/v2/sqlite/runtime-state.sqlite")
        self.assertEqual(zusage.host_db_path("minimax", {"hosts": {"minimax": {"db_path": str(self.db)}}}), self.db)
        os.environ["ZUSAGE_MINIMAX_DB"] = "relative.sqlite"
        with self.assertRaises(ValueError):
            usage.query_summary("today", "A")
        os.environ["ZUSAGE_AGENT"] = "mcode"
        self.assertEqual(zusage.detect_agent(), "minimax")
        self.assertEqual(zusage.resolve_host(), "minimax")
        self.assertEqual(zusage.host_source(), "agent")
        self.assertEqual(zusage.resolve_host(follow_agent=False), "zcode")
        self.assertEqual(zusage.detect_agent({"MINIMAX_PLUGIN_ROOT": "fixture"}), "minimax")
        for mode in (True, "asar", "cdp"):
            self.assertIsNone(zusage.overlay_mode(cfg={"agents": {"minimax": {"overlay": mode}}}))
        self.assertEqual(zusage.adapter_capabilities("minimax")["data_read"], "experimental")
        self.assertEqual(zusage.host_caps("mcode"), {"tokens": True, "cost": True, "tps": False,
                         "tools": False, "credits": False, "context": False, "transcript": False})

    def test_raw_totals_and_v1_are_distinct(self):
        self.seed([sample(), sample(2, "a"), sample(3, "A2"), sample(4, "A' OR 1=1")])
        expected = {"rows": 1, "input_tokens": 100, "output_tokens": 40, "reasoning_tokens": 6,
                    "cache_read_tokens": 60, "cache_write_tokens": 40, "cost_usd": 0.125}
        self.assertEqual(usage.query_summary("session", "A"), expected)
        self.assertEqual(usage.query_summary("session", "A' OR 1=1"), expected)
        self.assertEqual(usage.query_summary("session", "A%")["rows"], 0)
        data = zusage.usage_v1_query(zusage.default_context("mcode"), {"session_id": "A"})
        self.assertNotIn("PRIVATE", json.dumps(data))
        row, record = data["rows"][0], data["records"][0]
        self.assertEqual(row["source_input_tokens"], 100)
        self.assertEqual((row["input_tokens"], row["output_tokens"]), (160, 40))
        self.assertEqual(record["identity"]["record_key"], "minimax:1")
        self.assertEqual(record["metrics"]["input_total"]["quality"], "derived")
        for name, value in (("input_total", 160), ("output_total", 40), ("source_input_tokens", 100),
                            ("cache_read", 60), ("cache_write", 40), ("reasoning", 6), ("cost_usd", 0.125)):
            self.assertEqual(record["metrics"][name]["value"], value)
        for name in ("ttft_ms", "generation_window_ms", "output_tps"):
            self.assertEqual(record["metrics"][name]["quality"], "unavailable")
            self.assertIsNone(record["metrics"][name]["value"])
        self.assertFalse(record["rate_sample"]["eligible"])
        raw_row = {"rowid": 7, "input_tokens": 100, "cache_read_tokens": 60, "output_tokens": 40}
        raw_record = zusage.usage_record_v1(raw_row, "mcode")
        self.assertEqual(raw_record["identity"]["record_key"], "minimax:7")
        self.assertEqual(raw_record["metrics"]["input_total"]["value"], 160)
        with self.assertRaises(ValueError):
            zusage.usage_record_v1({"id": None}, "minimax")

    def test_multi_row_turn_paging_and_unbounded_sums(self):
        self.seed([sample(index, model="m2" if index == 1001 else "m1") for index in range(1, 1002)] +
                  [sample(1002, stamp=11, cost=None), sample(1003, sid="other")])
        self.assertEqual(usage.query_summary("session", "A")["input_tokens"], 100200)
        self.assertIsNone(usage.query_summary("session", "A")["cost_usd"])
        models = usage.query_summary("models", "A")["models"]
        self.assertEqual([(item["model"], item["rows"]) for item in models], [("m1", 1001), ("m2", 1)])
        query = {"session_id": "A", "since_ms": 10, "until_ms": 11, "limit": 1000}
        context = zusage.default_context("minimax")
        page = zusage.usage_v1_query(context, query)
        self.assertEqual(page["coverage"]["next_cursor"], [10, 1000])
        self.assertEqual(len({rec["identity"]["record_key"] for rec in page["records"]}), 1000)
        query["after"] = page["coverage"]["next_cursor"]
        next_page = zusage.usage_v1_query(context, query)
        self.assertEqual([row["rowid"] for row in next_page["rows"]], [1001])
        self.assertTrue(next_page["coverage"]["complete"])
        code, output = self.cli("usage-v1", "--host=mcode", "--session-id", "A", "--after", "10,1000",
                                "--limit", "1", "--summary")
        self.assertEqual(code, 0, output)
        self.assertEqual(json.loads(output)["summary"]["scope"], "page")
        self.assertEqual(json.loads(output)["rows"][0]["rowid"], 1001)

    def test_today_all_sessions_local_dst_midnights(self):
        start, end = usage.local_day_bounds(datetime(2026, 3, 8, 13, tzinfo=ChangeZone()))
        self.assertEqual(end - start, 23 * 3600000)
        fall_start, fall_end = usage.local_day_bounds(datetime(2026, 11, 1, 13, tzinfo=ChangeZone()))
        self.assertEqual(fall_end - fall_start, 25 * 3600000)
        self.seed([sample(1, stamp=start - 1), sample(2, stamp=start), sample(3, "B", end - 1),
                   sample(4, stamp=end)])
        with mock.patch.object(usage, "local_day_bounds", return_value=(start, end)):
            self.assertEqual(usage.query_summary("today", "A")["rows"], 2)
            self.assertEqual(usage.query_summary("session", "A")["rows"], 3)

    def test_optional_schema_and_zero_values(self):
        self.seed(ddl=CORE)
        with closing(sqlite3.connect(self.db)) as con:
            con.execute("INSERT INTO local_runtime_token_usage VALUES(1,'A','main',10,0,0,0,0)")
            con.commit()
        data = usage.query_summary("session", "A")
        self.assertEqual(data["cache_read_tokens"], 0)
        self.assertIsNone(data["reasoning_tokens"])
        self.assertIsNone(data["cost_usd"])
        self.assertEqual(usage.query_summary("models", "A"), {"models": [{**data, "model": None}]})
        page = zusage.usage_v1_query(zusage.default_context("minimax"))
        self.assertEqual(page["records"][0]["metrics"]["input_total"]["value"], 0)
        self.assertIsNone(page["records"][0]["metrics"]["cost_usd"]["value"])
        dashboard = usage.query_summary("dashboard", "A")
        self.assertEqual(dashboard["session"]["total_tokens"], 0)
        self.assertIsNone(dashboard["session"]["turns"])
        for field in ("turn", "project", "speed_tps"):
            self.assertIsNone(dashboard[field])

    def test_dashboard_exact_scope_and_no_default_project(self):
        self.seed([sample(), sample(2, stamp=12), sample(3, stamp=12), sample(4, stamp=12),
                   sample(5, "a", 13), sample(6, "B", 11), sample(7, "C", 11), sample(8, "D", 11)])
        with closing(sqlite3.connect(self.db)) as con:
            con.execute("UPDATE local_runtime_token_usage SET turn_id='SAME-TURN' WHERE id IN (1,3)")
            con.execute("CREATE TABLE local_runtime_sessions(session_id TEXT COLLATE NOCASE, project_id INTEGER, "
                        "is_default_workspace INTEGER, record_json TEXT DEFAULT 'PRIVATE')")
            con.executemany("INSERT INTO local_runtime_sessions(session_id,project_id,is_default_workspace) VALUES(?,?,?)",
                            [("A", 1, 0), ("a", 2, 0), ("B", 1, 0), ("C", 1, 1), ("D", 0, 0)])
            con.commit()
        with mock.patch.object(usage, "local_day_bounds", return_value=(11, 13)):
            data = usage.query_summary("dashboard", "A")
        self.assertEqual((data['today']['first_ms'], data['today']['last_ms']), (11, 12))
        for scope, rows, turns, sessions in [("turn", 2, 1, 1), ("session", 4, 2, 1),
                                            ("today", 6, 5, 4), ("project", 5, 3, 2)]:
            item = data[scope]
            self.assertEqual((item["rows"], item["turns"], item["sessions"]), (rows, turns, sessions), scope)
            self.assertEqual(item["total_tokens"], rows * 240)
            self.assertEqual(item["reasoning_tokens"], rows * 6)
        self.assertNotIn("PRIVATE", str(data))
        for session in ("C", "D", "unknown"):
            self.assertIsNone(usage.query_summary("dashboard", session)["project"])
        with closing(sqlite3.connect(self.db)) as con:
            con.execute("UPDATE local_runtime_token_usage SET turn_id=NULL, input_tokens=NULL WHERE id=4")
            con.commit()
        data = usage.query_summary("dashboard", "A")
        self.assertIsNone(data["turn"])
        self.assertIsNone(data["session"]["turns"])
        self.assertIsNone(data["session"]["total_tokens"])

    def test_speed_turn_id_tracks_first_valid_sample_independently_of_dashboard_turn(self):
        self.seed([sample(), sample(2, stamp=12)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='new' WHERE id=2")
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, '
                           'turn_id TEXT, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for stamp, turn_id, elapsed in [(1, 'older', 100), (2, 'same-turn', 200), (3, 'new', 0)]:
                payload = json.dumps({'usage': {'output_tokens': 40, 'decode_duration_ms': elapsed}, 'text': 'PRIVATE'})
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,'A',?,'assistant',?,?)",
                               (turn_id, stamp, payload))
            writer.commit()
            board = usage.query_summary('dashboard', 'A')
            self.assertEqual(board['turn_id'], 'new')
            self.assertEqual(board['turn']['turn_id'], 'new')
            self.assertEqual(board['previous_turn']['turn_id'], 'same-turn')
            self.assertEqual(board['sample_turn_id'], 'same-turn')
            self.assertEqual(usage.query_summary('speed', 'A')['sample_turn_id'], 'same-turn')
            self.assertNotIn('PRIVATE', str(board))
            for value in ('轮' * 256, None, '', '   ', 'tab\t', 'bad\n', 'bad\x00', 'bad\u200b', 'x' * 257):
                with self.subTest(value=value):
                    writer.execute('UPDATE local_runtime_message_rows SET turn_id=? WHERE id=2', (value,))
                    writer.execute('UPDATE local_runtime_token_usage SET turn_id=? WHERE id=2', (value,))
                    writer.commit()
                    data = usage.query_summary('dashboard', 'A')
                    self.assertEqual(data['sample_id'], 2)
                    if value == '轮' * 256:
                        self.assertEqual(data['sample_turn_id'], value)
                        self.assertEqual(data['turn_id'], value)
                        self.assertEqual(data['turn']['turn_id'], value)
                    else:
                        self.assertNotIn('sample_turn_id', data)
                        self.assertNotIn('turn_id', data)
                        self.assertNotIn('turn_id', data['turn'] or {})
        self.assertNotIn('turn_id', usage.query_summary('dashboard', 'unknown'))

    def test_thinking_duration_only_from_latest_valid_assistant_speed_sample(self):
        self.seed([sample()])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'role TEXT, created_at_ms INTEGER, data_json TEXT)')
            metrics = dict(output_tokens=40, decode_duration_ms=500, request_duration_ms=700,
                           thinking_duration_ms=9999)
            for sid, role, stamp, decode in [('A', 'assistant', 1, 1000), ('A', 'assistant', 2, 500),
                                              ('A', 'assistant', 3, 0), ('a', 'assistant', 4, 400),
                                              ('A', 'user', 5, 100)]:
                payload = dict(usage=dict(metrics, decode_duration_ms=decode), thinking_duration_ms=stamp * 100,
                               text='PRIVATE')
                writer.execute('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)',
                               (sid, role, stamp, json.dumps(payload)))
            writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,'A','assistant',6,'broken')")
            for value in ('missing', None, -1, True, False, 1.0, 1.25, '120', [], {}, 2**53, 2**64,
                          0, 1700, 2**53 - 1):
                with self.subTest(value=value):
                    payload = dict(usage=metrics, text='PRIVATE')
                    if value != 'missing':
                        payload['thinking_duration_ms'] = value
                    writer.execute('UPDATE local_runtime_message_rows SET data_json=? WHERE id=2',
                                   (json.dumps(payload),))
                    writer.commit()
                    expected = dict(model=None, output_tokens=40, decode_ms=500, duration_ms=700,
                                    average_tps=80000 / 1500, history=[40, 80])
                    if type(value) is int and 0 <= value < 2**53:
                        expected['thinking_duration_ms'] = value
                    for scope in ('speed', 'dashboard'):
                        result = usage.query_summary(scope, 'A')
                        self.assertEqual((result['sample_id'], result['speed_tps']), (2, 80))
                        self.assertEqual(result['performance'], expected)
                        self.assertNotIn('PRIVATE', str(result))
            self.assertEqual(usage.query_summary('speed', 'a')['performance']['thinking_duration_ms'], 400)

    def test_dashboard_speed_uses_only_paired_assistant_metrics_and_restores_reader(self):
        self.seed([sample()])
        with closing(sqlite3.connect(self.db)) as con:
            try:
                con.execute("SELECT json_valid('{}')")
            except sqlite3.OperationalError:
                self.skipTest("SQLite JSON unavailable")
            con.execute("CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, "
                        "role TEXT, created_at_ms INTEGER, data_json TEXT)")
            for sid, role, stamp, output, ms in [("A", "assistant", 10, 40, 1000), ("A", "assistant", 10, 40, 500),
                                                 ("A", "assistant", 9, 40, 2000), ("A", "assistant", 12, None, 120),
                                                 ("A", "assistant", 13, 30, None), ("A", "assistant", 14, 30, 0),
                                                 ("A", "assistant", 15, True, 1), ("A", "assistant", 16, 40, "10"),
                                                 ("A", "user", 17, 9, 100), ("a", "assistant", 18, 2, 20)]:
                metrics = {"usage": {"output_tokens": output, "decode_duration_ms": ms}, "text": "PRIVATE"}
                con.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)",
                            (sid, role, stamp, json.dumps(metrics)))
            con.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,'A','assistant',19,'broken')")
            con.commit()
        before = self.db.read_bytes()
        with closing(usage.open_reader()) as con:
            data = usage.summary(con, "dashboard", "A")
            self.assertEqual(data["speed_tps"], 80)
            self.assertNotIn("PRIVATE", str(data))
            self.assertIsNone(usage.summary(con, "dashboard", "B")["speed_tps"])
            with mock.patch.object(usage, '_dashboard', side_effect=AssertionError):
                current = usage.summary(con, 'speed', 'A')
                self.assertEqual(current.pop('speed_ranges')['recent']['history'], [20, 40, 80])
                self.assertEqual(current,
                                 dict(speed_tps=80, sample_id=2, sample_at_ms=10, performance=dict(
                                     model=None, output_tokens=40, decode_ms=500, duration_ms=None,
                                     average_tps=120000 / 3500, history=[20, 40, 80])))
                other = usage.summary(con, 'speed', 'B')
                self.assertTrue(all(item['samples'] == 0 for item in other.pop('speed_ranges').values()))
                self.assertEqual(other,
                                 dict(speed_tps=None, sample_id=None, sample_at_ms=None, performance=None))
            with self.assertRaises(sqlite3.Error):
                con.execute("SELECT data_json FROM local_runtime_message_rows")
            self.assertFalse(con.in_transaction)
        self.assertEqual(before, self.db.read_bytes())

    def seed_speed_ranges(self, entries, *, timestamps=True):
        self.seed([sample()])
        with closing(sqlite3.connect(self.db)) as writer:
            stamp_column = 'created_at_ms INTEGER,' if timestamps else ''
            writer.execute(f'CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           f'role TEXT, {stamp_column} data_json TEXT)')
            for sid, role, stamp, output, elapsed in entries:
                payload = json.dumps(dict(usage=dict(output_tokens=output, decode_duration_ms=elapsed), text='PRIVATE'))
                if timestamps:
                    writer.execute('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?)', (sid, role, stamp, payload))
                else:
                    writer.execute('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?)', (sid, role, payload))
            writer.commit()

    def test_speed_ranges_local_boundaries_and_weighted_averages(self):
        now = datetime(2026, 3, 9, 12, 30, 0, 123000, tzinfo=ChangeZone())
        until = int(now.timestamp() * 1000)
        starts = [usage.local_day_bounds(now - timedelta(days=days))[0] for days in (0, 6, 29)]
        entries = [('A', 'assistant', stamp, output, elapsed) for stamp, output, elapsed in (
            (starts[2] - 1, 1, 1000), (starts[2], 3, 1000), (starts[1] - 1, 4, 1000),
            (starts[1], 5, 1000), (starts[0] - 1, 6, 1000), (starts[0], 20, 500),
            (until, 60, 3000), (until + 1, 900, 1), (until, 0, 1), (until, 400, 0))]
        entries.extend([('a', 'assistant', until, 1, 1), ('A', 'user', until, 100, 1)])
        self.seed_speed_ranges(entries)
        with mock.patch.object(usage, '_comparison_now', return_value=now):
            speed = usage.query_summary('speed', 'A')
            dashboard = usage.query_summary('dashboard', 'A')
        self.assertEqual(speed['speed_ranges'], dashboard['speed_ranges'])
        self.assertNotIn('PRIVATE', str(speed))
        self.assertEqual(speed['speed_tps'], 20)
        ranges = speed['speed_ranges']
        self.assertEqual(ranges['recent']['history'], speed['performance']['history'])
        self.assertEqual(ranges['recent']['average_tps'], speed['performance']['average_tps'])
        self.assertEqual(ranges['recent']['samples'], 7)
        for key, start, history, average in [('today', starts[0], [40, 20], 80000/3500),
                                              ('7d', starts[1], [5, 6, 40, 20], 91000/5500),
                                              ('30d', starts[2], [3, 4, 5, 6, 40, 20], 98000/7500)]:
            self.assertEqual(ranges[key], dict(samples=len(history), average_tps=average, history=history,
                                               since_ms=start, until_ms=until, partial=False))

    def test_speed_ranges_trend_limit_row_cap_and_interruption_leave_reader_usable(self):
        now = datetime(2026, 12, 2, 10)
        start = usage.local_day_bounds(now)[0]
        self.seed_speed_ranges([('A', 'assistant', start + index, index, 1000) for index in range(1, 201)])
        with closing(usage.open_reader()) as con, mock.patch.object(usage, '_comparison_now', return_value=now):
            speed = usage.summary(con, 'speed', 'A')
            recent = speed['speed_ranges']['recent']
            self.assertEqual(recent['history'], list(range(185, 201)))
            self.assertEqual(recent['average_tps'], 192.5)
            today = speed['speed_ranges']['today']
            self.assertEqual((today['samples'], today['average_tps'], today['partial']), (200, 100.5, False))
            self.assertEqual(today['history'], list(range(169, 201)))
            with mock.patch.object(usage, '_SPEED_RANGE_ROWS', 130):
                reduced = usage.summary(con, 'speed', 'A')['speed_ranges']
                self.assertEqual(reduced['recent'], recent)
                self.assertEqual(reduced['30d']['since_ms'], start + 71)
                self.assertEqual(reduced['30d']['samples'], 130)
                self.assertTrue(reduced['30d']['partial'])
            with mock.patch.object(usage, '_SPEED_RANGE_SECONDS', 0):
                timed = usage.summary(con, 'speed', 'A')
                self.assertEqual(timed['performance'], speed['performance'])
                for key in ('today', '7d', '30d'):
                    self.assertEqual(timed['speed_ranges'][key], dict(samples=0, average_tps=None, history=[],
                                                                    since_ms=None, until_ms=None, partial=True))
            self.assertEqual(usage.summary(con, 'session', 'A')['rows'], 1)
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT data_json FROM local_runtime_message_rows')

    def test_speed_ranges_without_timestamps_keep_legacy_recent(self):
        self.seed_speed_ranges([('A', 'assistant', 0, 50, 200)], timestamps=False)
        speed = usage.query_summary('speed', 'A')
        self.assertEqual(speed['speed_tps'], 250)
        self.assertEqual(speed['speed_ranges']['recent'], dict(samples=1, average_tps=250, history=[250],
                                                               since_ms=None, until_ms=None, partial=False))
        for key in ('today', '7d', '30d'):
            self.assertEqual(speed['speed_ranges'][key], dict(samples=0, average_tps=None, history=[],
                                                              since_ms=None, until_ms=None, partial=False))

    def seed_hover_speed(self, entries, projects=()):
        rows = []
        for index, (sid, turn, stamp, model, output, elapsed) in enumerate(entries, 1):
            if model is not None:
                row = list(sample(index, sid, stamp, model))
                row[5], row[8] = output, turn
                rows.append(tuple(row))
        self.seed(rows)
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT COLLATE NOCASE, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES(?,?)', projects)
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'turn_id TEXT COLLATE NOCASE, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for sid, turn, stamp, model, output, elapsed in entries:
                payload = json.dumps(dict(usage=dict(output_tokens=output, decode_duration_ms=elapsed), text='PRIVATE'))
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,'assistant',?,?)",
                               (sid, turn, stamp, payload))
            writer.commit()

    def test_hover_speed_scope_intersections_models_and_monthly_calendar(self):
        now = datetime(2026, 3, 1, 11, 15)
        start = usage.local_day_bounds(now)[0]
        cutoff = int(now.timestamp() * 1000)
        previous_year = int(datetime(2025, 3, 20).timestamp() * 1000)
        sid = 'PRIVATE-SID'
        self.seed_hover_speed([
            (sid, 'turn-old', previous_year, '历史', 20, 1000),
            (sid, 'turn-1', start - 1, 'DS', 50, 500),
            (sid, 'turn-2', start, 'DS', 20, 500),
            (sid, 'turn-2', start + 1, '小模型', 30, 1500),
            (sid, 'turn-3', start + 2, None, 10, 200),
            (sid, 'turn-4', start + 3, '无速度', 60, 0),
            ('PRIVATE-OTHER', 'turn-2', start + 4, 'DS', 20, 1000),
            (sid.lower(), 'turn-2', start + 5, '其他项目', 20, 100),
            ('PRIVATE-NO-PROJECT', 'turn-2', cutoff, '未绑定', 20, 200),
            (sid, 'turn-future', cutoff + 1, '未来', 80, 200)],
            [(sid, 1), ('PRIVATE-OTHER', 1), (sid.lower(), 10)])
        before = self.db.read_bytes()
        private, dashboard = {}, {}
        with mock.patch.object(usage, '_comparison_now', return_value=now):
            expected = usage.query_summary('speed', sid)
            with mock.patch.object(usage, 'open_reader', wraps=usage.open_reader) as reader:
                actual = usage.query_summary('speed', sid, hover_speed=private)
                reader.assert_called_once_with()
            self.assertEqual(expected, actual)
            board = usage.query_summary('dashboard', sid, hover_speed=dashboard)
            self.assertNotIn('hover_speed', board)
            self.assertEqual(private, dashboard)
            missing = {}
            usage.query_summary('speed', 'PRIVATE-NO-PROJECT', hover_speed=missing)
        self.assertFalse(missing['project_available'])
        self.assertIsNone(missing['scopes']['project'])
        self.assertEqual(missing['scopes']['session']['today']['samples'], 1)
        self.assertEqual(before, self.db.read_bytes())
        self.assertEqual(private['as_of_ms'], cutoff)
        self.assertTrue(private['project_available'])
        self.assertEqual(len(private['months']), 13)
        self.assertEqual((private['months'][0], private['months'][-1]), ('2026-03', '2025-03'))
        for forbidden in ('PRIVATE', sid.lower(), 'turn-2', 'session_id', 'turn_id', '未来'):
            self.assertNotIn(forbidden, str(private))
        scopes = private['scopes']
        for name, count in [('recent', 3), ('session', 3), ('project', 4), ('all', 6)]:
            data = scopes[name]
            self.assertEqual(data['today']['samples'], count)
            self.assertEqual(data['month']['samples'], count)
            self.assertEqual(data['week']['samples'], count + 1)
            self.assertEqual(data['30d']['samples'], count + 1)
            self.assertEqual(data['all']['samples'], count + 2)
            self.assertEqual(data['months']['2025-03']['samples'], 1)
            self.assertEqual(data['months']['2026-02']['samples'], 1)
            self.assertEqual(len(data['months']['2026-02']['buckets']), 28)
            self.assertEqual(data['months']['2026-02']['buckets'][-1]['average_tps'], 100)
            self.assertEqual(len(data['today']['buckets']), 24)
            self.assertEqual(len(data['week']['buckets']), 7)
            self.assertEqual(len(data['30d']['buckets']), 30)
            self.assertEqual(len(data['all']['buckets']), 13)
            self.assertEqual(data['today']['missing_samples'], 1)
            self.assertEqual(data['today']['unattributed_samples'], 1)
            self.assertAlmostEqual(sum(item['share'] for item in data['today']['models']), 1)
        current = scopes['session']['today']
        self.assertAlmostEqual(current['average_tps'], 60000 / 2200)
        self.assertEqual(current['buckets'][0]['samples'], 3)
        self.assertIsNone(current['buckets'][1]['average_tps'])
        self.assertEqual(scopes['project']['today']['models'][0]['model'], 'DS')
        self.assertAlmostEqual(scopes['project']['today']['models'][0]['average_tps'], 40000 / 1500)
        self.assertEqual(len(scopes['session']['recent']['buckets']), 5)

    def test_hover_speed_limits_unique_matching_and_transaction_cleanup(self):
        now = datetime(2026, 1, 10, 12)
        start = usage.local_day_bounds(now)[0]
        rows = [('S', f'turn-{index}', start + index, f'model-{index}', index, 1000) for index in range(1, 42)]
        rows.extend([('S', 'ambiguous', start - 1, None, 42, 200),
                     ('S', 'ambiguous', start + 42, 'duplicate', 42, 500)])
        self.seed_hover_speed(rows)
        private = {}
        with closing(usage.open_reader()) as con, mock.patch.object(usage, '_comparison_now', return_value=now):
            speed = usage.summary(con, 'speed', 'S', hover_speed=private)
            self.assertEqual(speed['speed_ranges']['recent']['samples'], 16)
            self.assertEqual(private['scopes']['recent']['today']['samples'], 18)
            self.assertEqual(private['scopes']['session']['today']['samples'], 42)
            self.assertEqual(private['scopes']['session']['today']['unattributed_samples'], 1)
            self.assertEqual(private['scopes']['session']['all']['unattributed_samples'], 2)
            self.assertEqual(len(private['scopes']['all']['all']['models']), 32)
            self.assertTrue(private['scopes']['all']['all']['partial'])
            with mock.patch.object(usage, '_HOVER_SPEED_ROWS', 21):
                usage.summary(con, 'speed', 'S', hover_speed=private)
                self.assertTrue(private['partial'])
                self.assertEqual(private['scopes']['all']['today']['samples'], 21)
                self.assertEqual(private['scopes']['all']['today']['unattributed_samples'], 1)
                self.assertTrue(private['scopes']['all']['today']['partial'])
            with mock.patch.object(usage, '_HOVER_SPEED_SECONDS', 0):
                self.assertEqual(usage.summary(con, 'speed', 'S', hover_speed=private), speed)
                self.assertEqual(private, {})
            self.assertFalse(con.in_transaction)
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT data_json FROM local_runtime_message_rows')

    def test_hover_speed_old_schema_and_explicit_opt_in(self):
        self.seed_speed_ranges([('A', 'assistant', 0, 50, 200)], timestamps=False)
        private = {'old': 1}
        with mock.patch.object(usage, '_populate_hover_speed', side_effect=AssertionError('unexpected query')):
            self.assertEqual(usage.query_summary('speed', 'A', hover_speed=private)['speed_tps'], 250)
            self.assertEqual(private, {})
            self.assertEqual(usage.query_summary('speed', 'A')['speed_tps'], 250)
        with self.assertRaises(ValueError):
            usage.query_summary('speed', 'A', hover_speed=[])

    def test_insights_ranges_search_cursor_and_cost_are_independent(self):
        start, end = usage.local_day_bounds()
        model = 'custom:DS/route~deepseek-v4.1-flash'
        self.seed([sample(1, 'A', start - 1, model), sample(2, 'A', start, model),
                   sample(3, 'B', start, model), sample(4, 'A', start, model, None),
                   sample(5, 'a', start, 'unknown'), sample(6, 'C', end, model)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("CREATE TABLE local_runtime_sessions(session_id TEXT COLLATE NOCASE, project_id INTEGER, "
                           "is_default_workspace INTEGER, record_json TEXT DEFAULT 'PRIVATE')")
            writer.executemany("INSERT INTO local_runtime_sessions(session_id,project_id,is_default_workspace) VALUES (?,?,?)",
                               [('A', 9, 0), ('B', 9, 0), ('a', 2, 0), ('a', 3, 0), ('C', 9, 1)])
            writer.execute("UPDATE local_runtime_token_usage SET agent_name='reader_%' WHERE id=3")
            writer.commit()
        before = self.db.read_bytes()
        with closing(usage.open_reader()) as con, mock.patch.object(usage.token_pricing, 'start_refresh') as refresh:
            args = dict(days=1, range='project', limit=2, search='DeEpSeEk')
            first = usage.insights(con, 'A', **args)
            self.assertNotIn('PRIVATE', json.dumps(first))
            self.assertEqual([row['id'] for row in first['records']], [4, 3])
            self.assertEqual(first['next_cursor'], [start, 3])
            self.assertTrue(first['has_more'])
            self.assertEqual(first['latest']['id'], 4)
            self.assertEqual(first['latest']['model'], model)
            self.assertEqual(first['projects'][0]['project_id'], '9')
            self.assertEqual(first['days'][0]['day'], datetime.fromtimestamp(start / 1000).date().isoformat())
            self.assertEqual(first['hours'][0]['hour'], 0)
            totals = first['all_projects']
            self.assertEqual((totals['rows'], totals['turns'], totals['sessions'], totals['total_tokens']), (3, 2, 2, 720))
            self.assertIsNone(totals['cost_usd'])
            expected = usage.token_pricing.compute_group_cost('deepseek-v4.1-flash', '', 600, 120, 180, 120)
            self.assertEqual(totals['cost_est_usd'], expected)
            self.assertEqual(usage._estimate_function()('custom:DS/deepseek-v4.1-flash~high', 300, 120, 180, 120),
                             expected)
            second = usage.insights(con, 'A', after=first['next_cursor'], **args)
            self.assertEqual([row['id'] for row in second['records']], [2])
            self.assertIsNone(second['next_cursor'])
            self.assertFalse(second['has_more'])
            self.assertEqual(second['all_projects'], totals)
            all_rows = usage.insights(con, 'A', days=2)
            self.assertEqual(all_rows['all_projects']['rows'], 5)
            self.assertIsNone(all_rows['all_projects']['cost_est_usd'])
            self.assertEqual(all_rows['records'][0]['session_id'], 'a')
            self.assertIsNone(all_rows['records'][0]['project_id'])
            self.assertEqual(len(usage.insights(con, 'A', days=2, range='session')['records']), 3)
            self.assertEqual(len(usage.insights(con, 'A', search='_%')['records']), 1)
            self.assertEqual(usage.insights(con, 'A', search="' OR 1=1")['records'], [])
            self.assertEqual(usage.summary(con, 'dashboard', 'A')['all_projects']['rows'], 6)
            for invalid_session in ('C', 'a', 'missing'):
                with self.assertRaises(usage.ProjectUnavailable):
                    usage.insights(con, invalid_session, range='project')
            self.assertFalse(con.in_transaction)
            for statement in ('SELECT record_json FROM local_runtime_sessions',
                              'SELECT project_id FROM local_runtime_sessions', 'SELECT raw FROM local_runtime_token_usage'):
                with self.assertRaises(sqlite3.Error):
                    con.execute(statement)
            refresh.assert_not_called()
        self.assertEqual(before, self.db.read_bytes())

    def test_insights_sparse_schema_and_history_scopes(self):
        self.seed(ddl=CORE)
        start, _ = usage.local_day_bounds()
        with closing(sqlite3.connect(self.db)) as writer:
            writer.executemany("INSERT INTO local_runtime_token_usage VALUES(?,?,'main',?,0,10,0,0)",
                               [(index, f'S{index}', start + index) for index in range(1, 74)])
            writer.commit()
        with closing(usage.open_reader()) as con:
            data = usage.insights(con, 'missing', days=365)
            self.assertIsNone(data['performance'])
            self.assertEqual(data['truncated'], ['sessions'])
            self.assertEqual(len(data['sessions']), 20)
            self.assertEqual(len(data['records']), 50)
            self.assertEqual(data['all_projects']['rows'], 73)
            self.assertEqual(data['all_projects']['total_tokens'], 730)
            self.assertIsNone(data['latest'])
            self.assertIsNone(data['all_projects']['cost_est_usd'])
            self.assertIsNone(data['models'][0]['model'])
            self.assertIsNone(data['projects'][0]['project_id'])
            self.assertIsNone(data['records'][0]['turn_id'])
            self.assertEqual(usage.history(con, 'current', 'S2')['session']['rows'], 1)
            self.assertEqual(usage.history(con, 'session:S')['rows'], 0)
            self.assertEqual(usage.history(con, 'week')['days'][0]['rows'], 73)
            self.assertEqual(usage.history(con, 'days:1')['days'][0]['rows'], 73)
            self.assertEqual(usage.history(con, 'sessions:2')['sessions'][0]['session_id'], 'S73')
            self.assertEqual(usage.history(con, 'models:90')['models'][0]['rows'], 73)
            for scope in ('workspace:path', 'days:0', 'days:367', 'models:367', 'current', 'session:', 'sessions:101'):
                with self.assertRaises(ValueError):
                    usage.history(con, scope)

    def test_dashboard_scoped_models_weighted_speed_and_project_rank(self):
        today, _ = usage.local_day_bounds()
        rows = [sample(index, sid, stamp, model) for index, (sid, stamp, model) in enumerate([
            ('A', today, 'DS'), ('A', today, 'DS'), ('A', today, '另一'), ('A', today, '另一'),
            ('A', today - 1, '外'), ('B', today, '附加'), ('C', today, '项目二'), ('a', today, '小写')], 1)]
        self.seed(rows)
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES(?,?)', [('A', 1), ('B', 1), ('C', 2), ('a', 3)])
            writer.execute('UPDATE local_runtime_token_usage SET output_tokens=60 WHERE id=2')
            writer.execute("UPDATE local_runtime_token_usage SET input_tokens=3000 WHERE id=7")
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='older' WHERE id=5")
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'turn_id TEXT, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for sid, output, elapsed in [('A', 40, 500), ('A', 60, 1500), ('a', 40, 100)]:
                metrics = json.dumps({'usage': {'output_tokens': output, 'decode_duration_ms': elapsed}})
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'same-turn','assistant',?,?)",
                               (sid, today, metrics))
            writer.commit()
        board = usage.query_summary('dashboard', 'A')
        for key, expected in [('turn', 2), ('session', 3), ('today', 5), ('project', 4)]:
            self.assertEqual(board[key]['model_count'], expected)
            self.assertEqual(len(board[key]['models']), min(3, expected))
            self.assertEqual([item['total_tokens'] for item in board[key]['models']],
                             sorted((item['total_tokens'] for item in board[key]['models']), reverse=True))
        self.assertEqual((board['project']['rank'], board['project']['project_count']), (2, 3))
        self.assertEqual(board['turn']['models'][0], dict(model='DS', total_tokens=500, rows=2, average_tps=40))
        self.assertIsNone(board['turn']['models'][1]['average_tps'])
        self.assertEqual(usage.query_summary('dashboard', 'a')['session']['models'][0]['average_tps'], 400)

    def test_hover_models_all_scopes_exact_name_and_shared_read_only_snapshot(self):
        today, _ = usage.local_day_bounds()
        rows = [sample(index, 'A', today, f'模型{index:03d}') for index in range(1, 26)]
        rows.extend([sample(26, 'A', today - 1, '模型024'), sample(27, 'B', today, '模型024'),
                     sample(28, 'a', today, '模型024'), sample(29, 'C', today - 1, '项目外'),
                     sample(30, 'C', today, None), sample(31, 'A', today, 'DS'), sample(32, 'A', today, 'ds')])
        self.seed(rows)
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT COLLATE NOCASE, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES(?,?)', [('A', 1), ('B', 1), ('a', 2)])
            writer.execute("UPDATE local_runtime_token_usage SET input_tokens=id,output_tokens=id WHERE id <= 25")
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='old' WHERE id=26")
            writer.execute('UPDATE local_runtime_token_usage SET cache_read_tokens=NULL WHERE id=27')
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'role TEXT, turn_id TEXT, created_at_ms INTEGER, data_json TEXT)')
            for sid, turn, output, elapsed in [('A', 'same-turn', 24, 200), ('A', 'old', 40, 800),
                                               ('B', 'same-turn', 40, 1000), ('a', 'same-turn', 40, 2000),
                                               ('A', 'same-turn', 40, 10), ('A', 'same-turn', 2, 500)]:
                payload = json.dumps(dict(usage=dict(output_tokens=output, decode_duration_ms=elapsed), text='PRIVATE'))
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'assistant',?,?,?)",
                               (sid, turn, today, payload))
            writer.commit()
        before = self.db.read_bytes()
        detail = {'stale': True}
        with mock.patch.object(usage, '_comparison_now', return_value=datetime.fromtimestamp(today/1000 + 10)):
            plain = usage.query_summary('dashboard', 'A')
            with mock.patch.object(usage, 'open_reader', wraps=usage.open_reader) as opened:
                board = usage.query_summary('dashboard', 'A', hover_models=detail)
                opened.assert_called_once_with()
        self.assertEqual(board, plain)
        self.assertNotIn('hover_models', board)
        self.assertNotIn('models', board['all_projects'])
        self.assertEqual(set(detail), {'session', 'today', 'turn', 'project', 'all', 'project_comparison'})
        self.assertNotIn('project_comparison', board)
        comparison = detail['project_comparison']
        self.assertEqual((comparison['total'], comparison['partial']), (2, False))
        self.assertEqual([row['project_id'] for row in comparison['rows']], ['2', '1'])
        self.assertEqual(comparison['rows'][0]['average_tps'], 20)
        self.assertEqual(comparison['rows'][1]['samples'], 4)
        self.assertIsNone(comparison['rows'][1]['request_ms'])
        self.assertEqual(comparison['rows'][1]['request_samples'], 0)
        self.assertNotIn('PRIVATE', str(detail))
        for key, expected in [('turn', 27), ('session', 27), ('project', 27), ('today', 28), ('all', 29)]:
            self.assertEqual((detail[key]['total'], detail[key]['partial']), (expected, False))
            group = detail[key]['rows']
            self.assertEqual(len(group), expected)
            self.assertEqual(sum(item['rows'] for item in group), board['all_projects' if key == 'all' else key]['rows'])
            if key != 'all':
                self.assertEqual(len(board[key]['models']), 3)
                self.assertEqual(set(board[key]['models'][0]), {'model', 'total_tokens', 'rows', 'average_tps'})
        def item(scope, name):
            return next(row for row in detail[scope]['rows'] if row['model'] == name)
        self.assertEqual(item('turn', '模型024'), dict(model='模型024', total_tokens=148, rows=1, average_tps=120,
                                                     input_tokens=24, output_tokens=24, cache_read_tokens=60,
                                                     cache_write_tokens=40, cost_usd=0.125, cost_est_usd=None))
        self.assertEqual(item('session', '模型024')['average_tps'], 64)
        self.assertEqual(item('project', '模型024')['average_tps'], 52)
        self.assertEqual(item('all', '模型024')['average_tps'], 36)
        self.assertEqual(item('all', '模型002')['average_tps'], 4)
        self.assertIsNone(item('project', '模型024')['total_tokens'])
        self.assertIsNone(item('project', '模型024')['cache_read_tokens'])
        self.assertEqual(item('project', '模型024')['input_tokens'], 224)
        self.assertIsNone(item('turn', 'DS')['average_tps'])
        self.assertIsNone(item('turn', 'ds')['average_tps'])
        self.assertIsNone(item('all', None)['average_tps'])
        self.assertEqual(before, self.db.read_bytes())

    def test_hover_model_costs_match_all_five_scopes_without_extra_queries(self):
        today, _ = usage.local_day_bounds()
        model = 'deepseek-v4-flash'
        self.seed([sample(1, 'A', today, model, 0), sample(2, 'A', today - 1, model, 0.25),
                   sample(3, 'B', today, model, None), sample(4, 'a', today, model, 0.75),
                   sample(5, 'C', today - 1, model, 1), sample(6, 'A', today, model.upper(), 0),
                   sample(7, 'A', today, 'unpriced', 0.125)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT COLLATE NOCASE, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES(?,?)', [('A', 1), ('B', 1), ('a', 2)])
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='previous' WHERE id=2")
            writer.execute('UPDATE local_runtime_token_usage SET cache_write_tokens=NULL WHERE id=5')
            writer.execute('UPDATE local_runtime_token_usage SET input_tokens=0,output_tokens=0,'
                           'cache_read_tokens=0,cache_write_tokens=0 WHERE id=6')
            writer.commit()
        private = {}
        statements = []
        with closing(usage.open_reader()) as reader:
            reader.set_trace_callback(statements.append)
            board = usage.summary(reader, 'dashboard', 'A', hover_models=private)
            reader.set_trace_callback(None)
            self.assertEqual(board, usage.summary(reader, 'dashboard', 'A'))
        self.assertEqual(sum(' AS mask, COUNT(*)' in sql for sql in statements), 1)
        self.assertEqual(sum('SAVEPOINT minimax_report' in sql for sql in statements), 1)
        self.assertNotIn('hover_models', board)
        for scope, count, recorded in [('turn', 1, 0), ('session', 2, 0.25), ('today', 3, None),
                                       ('project', 3, None), ('all', 5, None)]:
            with self.subTest(scope=scope):
                rows = {item['model']: item for item in private[scope]['rows']}
                item = rows[model]
                self.assertEqual((item['rows'], item['cost_usd']), (count, recorded))
                expected = usage.token_pricing.compute_group_cost(model, '', count * 200, count * 40,
                                                                  count * 60, count * 40)
                self.assertEqual(item['cost_est_usd'], None if scope == 'all' else expected)
                self.assertEqual((rows[model.upper()]['cost_usd'], rows[model.upper()]['cost_est_usd']), (0, 0))
                self.assertEqual((rows['unpriced']['cost_usd'], rows['unpriced']['cost_est_usd']), (0.125, None))
                if scope != 'all':
                    self.assertTrue(all('cost_usd' not in row and 'cost_est_usd' not in row
                                        for row in board[scope]['models']))
        self.assertTrue(all('cost_usd' not in item for item in private['project_comparison']['rows']))

    def test_hover_model_costs_without_recorded_cost_column(self):
        self.seed(ddl=CORE + ', model TEXT')
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("INSERT INTO local_runtime_token_usage VALUES(1,'A','main',?,100,40,60,40,'deepseek-v4-flash')",
                           (usage.local_day_bounds()[0],))
            writer.commit()
        private = {}
        board = usage.query_summary('dashboard', 'A', hover_models=private)
        for key in ('session', 'today', 'all'):
            item = private[key]['rows'][0]
            self.assertIsNone(item['cost_usd'])
            self.assertGreater(item['cost_est_usd'], 0)
            self.assertEqual(item['cost_est_usd'], board['session']['cost_est_usd'])
        self.assertEqual(private['turn']['rows'], [])
        self.assertEqual(private['project']['rows'], [])

    def test_hover_models_full_sort_before_limit_and_missing_scope(self):
        today, _ = usage.local_day_bounds()
        self.seed([sample(index, 'A', today, f'模型{index:03d}') for index in range(1, 141)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET input_tokens=id')
            writer.commit()
        private = {}
        with closing(usage.open_reader()) as con:
            response = usage.summary(con, 'dashboard', 'A', hover_models=private)
            self.assertFalse(con.in_transaction)
            self.assertEqual(con.execute('PRAGMA query_only').fetchone()[0], 1)
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT raw FROM local_runtime_token_usage')
        self.assertEqual(private['project'], dict(rows=[], total=None, partial=False))
        self.assertEqual(response['turn']['model_count'], 140)
        self.assertEqual([row['model'] for row in response['turn']['models']], ['模型140', '模型139', '模型138'])
        for key in ('turn', 'session', 'today', 'all'):
            self.assertEqual((private[key]['total'], private[key]['partial']), (140, True))
            self.assertEqual([row['input_tokens'] for row in private[key]['rows']], list(range(140, 12, -1)))
            self.assertTrue(all(item['cost_usd'] == 0.125 and item['cost_est_usd'] is None
                                for item in private[key]['rows']))
        private['turn']['rows'][0]['model'] = 'changed'
        self.assertEqual(response['turn']['models'][0]['model'], '模型140')
        usage.query_summary('dashboard', 'missing', hover_models=private)
        self.assertEqual(private['turn'], dict(rows=[], total=None, partial=False))
        self.assertEqual(private['session'], dict(rows=[], total=0, partial=False))

    def test_hover_models_optional_schema_and_no_cross_scope_leak(self):
        self.seed(ddl=CORE)
        private = {}
        response = usage.query_summary('dashboard', 'A', hover_models=private)
        self.assertEqual(private, {key: dict(rows=[], total=None, partial=False)
                                   for key in ('turn', 'session', 'today', 'project', 'all', 'project_comparison')})
        self.assertIsNone(response['session']['model_count'])
        self.assertNotIn('hover_models', usage.query_summary('speed', 'A', hover_models=private))
        self.assertEqual(private, {})
        with self.assertRaises(ValueError):
            usage.query_summary('dashboard', 'A', hover_models=[])

    def test_ranking_after_insights_keeps_message_column_restrictions_and_snapshot(self):
        today, _ = usage.local_day_bounds()
        self.seed([sample(1, 'A', today, '中文'), sample(2, 'B', today, 'beta')])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, '
                           'turn_id TEXT, role TEXT, created_at_ms INTEGER, data_json TEXT, private_data TEXT)')
            def message(sid, role, elapsed):
                metrics = dict(usage=dict(output_tokens=40, decode_duration_ms=elapsed, request_duration_ms=elapsed+5),
                               text='PRIVATE')
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'same-turn',?,?,?,'PRIVATE')",
                               (sid, role, today, json.dumps(metrics)))
            message('A', 'assistant', 1000)
            message('B', 'assistant', 2000)
            message('B', 'user', 1)
            writer.commit()
            with closing(usage.open_reader()) as con:
                usage.insights(con, 'A', days=1)
                args = dict(group='models', days=1, limit=1, sort='speed')
                first = usage.ranking(con, 'A', **args)
                self.assertEqual(first['items'][0]['model'], '中文')
                self.assertEqual(first['items'][0]['performance']['average_tps'], 40)
                self.assertEqual(first['snapshot']['max_message_id'], 2)
                self.assertEqual(first['snapshot']['max_id'], 2)
                message('B', 'assistant', 100)
                writer.execute(INSERT, sample(3, 'A', today, 'duplicate'))
                writer.commit()
                second = usage.ranking(con, 'A', **args, snapshot=first['snapshot'], offset=1)
                self.assertEqual(second['items'][0]['model'], 'beta')
                self.assertEqual(second['items'][0]['performance']['average_tps'], 20)
                self.assertEqual(second['total'], 2)
                # A replay retains the original sample time, including across a change of day.
                self.assertEqual(first['snapshot']['sampled_at_ms'], first['sampled_at_ms'])
                self.assertEqual(second['sampled_at_ms'], first['sampled_at_ms'])
                later = datetime.fromtimestamp(today / 1000) + timedelta(hours=12)
                with mock.patch.object(usage, '_comparison_now', return_value=later):
                    replay = usage.ranking(con, 'A', **args, snapshot=first['snapshot'])
                    legacy = dict(first['snapshot'])
                    del legacy['sampled_at_ms']
                    older = usage.ranking(con, 'A', **args, snapshot=legacy)
                    self.assertEqual(older, dict(first, snapshot=legacy, sampled_at_ms=int(later.timestamp() * 1000)))
                self.assertEqual(replay, first)
                self.assertEqual(usage.ranking(con, 'A', **args)['total'], 3)
                self.assertNotIn('PRIVATE', str(first))
                for column in ('data_json', 'private_data', 'id'):
                    with self.assertRaises(sqlite3.Error):
                        con.execute(f'SELECT {column} FROM local_runtime_message_rows')
                self.assertFalse(con.in_transaction)

    def test_ranking_global_order_paging_and_shares_for_all_groups(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(index, f'会话{index:02d}', start, f'模型{index:02d}', index / 10)
                   for index in range(1, 34)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.execute('INSERT INTO local_runtime_sessions SELECT session_id,id FROM local_runtime_token_usage')
            writer.execute("UPDATE local_runtime_token_usage SET agent_name='代理'||id, output_tokens=id")
            writer.commit()
        with closing(usage.open_reader()) as con:
            for group in usage.RANK_GROUPS:
                with self.subTest(group=group):
                    args = dict(group=group, limit=9, days=1)
                    first = usage.ranking(con, '会话01', **args)
                    self.assertEqual(first['total'], 33)
                    self.assertEqual(first['items'][0]['output_tokens'], 33)
                    self.assertEqual(first['items'][0]['position'], 1)
                    self.assertTrue(first['has_more'])
                    self.assertAlmostEqual(first['items'][0]['share'], 233 / sum(range(201, 234)))
                    pages = [usage.ranking(con, '会话01', **args, offset=offset, snapshot=first['snapshot'])
                             for offset in (0, 9, 18, 27)]
                    self.assertFalse(pages[-1]['has_more'])
                    items = [item for page in pages for item in page['items']]
                    self.assertEqual([item['output_tokens'] for item in items], list(range(33, 0, -1)))
                    self.assertEqual([item['position'] for item in items], list(range(1, 34)))
                    self.assertAlmostEqual(sum(item['share'] for item in items), 1)
                    ascending = usage.ranking(con, '会话01', **args, sort='actual', direction='asc')
                    self.assertEqual(ascending['items'][0]['output_tokens'], 1)
                    self.assertAlmostEqual(ascending['items'][0]['share'], 1 / sum(range(1, 34)))
                    empty = usage.ranking(con, '会话01', **args, offset=44)
                    self.assertEqual((empty['total'], empty['items'], empty['has_more']), (33, [], False))
            self.assertEqual(len(usage.insights(con, '会话01')['models']), 20)

    def test_ranking_exact_model_filter_nulls_zero_and_binary_ties(self):
        start, _ = usage.local_day_bounds()
        names = ['DS', 'ds', '中文', '中文', None, '', '—', '中文 ', '100%_', "' OR 1=1"]
        self.seed([sample(index, 'A', start, name, 0 if name else None) for index, name in enumerate(names, 1)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET input_tokens=0,output_tokens=0,'
                           'cache_read_tokens=0,cache_write_tokens=0 WHERE id=1')
            writer.execute('UPDATE local_runtime_token_usage SET input_tokens=NULL WHERE id=2')
            writer.commit()
        with closing(usage.open_reader()) as con:
            args = dict(group='models', sort='name', direction='asc')
            names_page = usage.ranking(con, 'A', **args)
            self.assertEqual([row['model'] for row in names_page['items']], sorted(set(names) - {None}) + [None])
            self.assertEqual(names_page['total'], 9)
            for chosen in ([None], [''], ['中文', '中文'], ['DS', None, '—'], ['100%_', "' OR 1=1"]):
                with self.subTest(chosen=chosen):
                    page = usage.ranking(con, 'A', models=chosen, **args)
                    self.assertEqual({item['model'] for item in page['items']}, set(chosen))
                    self.assertEqual(page['totals']['rows'], sum(name in chosen for name in names))
                    classic = usage.insights(con, 'A', models=chosen)
                    self.assertEqual(page['totals'], classic['all_projects'])
            for direction in ('asc', 'desc'):
                page = usage.ranking(con, 'A', group='models', direction=direction)
                self.assertEqual(page['items'][-1]['model'], 'ds')
                self.assertTrue(all(item['share'] is None for item in page['items']))
                zero = usage.ranking(con, 'A', group='cost', models=['DS'], sort='actual', direction=direction)
                self.assertEqual(zero['items'][0]['cost_usd'], 0)
                self.assertIsNone(zero['items'][0]['share'])
                tied = usage.ranking(con, 'A', group='records', direction=direction, sort='calls')
                self.assertEqual([item['id'] for item in tied['items']], list(range(10, 0, -1)))

    def test_ranking_export_limit_and_pinned_previous_turn_across_midnight(self):
        start, until = usage.local_day_bounds()
        self.seed([sample(index, 'A', start) for index in range(1, 5003)])
        with closing(sqlite3.connect(self.db)) as writer, closing(usage.open_reader()) as con:
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='new' WHERE id=5002")
            writer.commit()
            batch = usage.ranking(con, 'A', group='records', sort='last_ms', days=1, limit=5001)
            self.assertEqual((batch['total'], len(batch['items']), batch['has_more']), (5002, 5001, True))
            self.assertEqual((batch['items'][0]['id'], batch['items'][-1]['id']), (5002, 2))
            with self.assertRaises(ValueError):
                usage.ranking(con, 'A', group='records', limit=5002)
            writer.execute(INSERT, sample(5003, 'A', start))
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='newest' WHERE id=5003")
            writer.commit()
            with mock.patch.object(usage, 'local_day_bounds', return_value=(until, until + 86400000)):
                previous = usage.ranking(con, 'A', group='records', sort='last_ms', range='previous_turn',
                                         snapshot=batch['snapshot'], days=1, limit=2)
                self.assertEqual(previous['total'], 5001)
                self.assertEqual([item['id'] for item in previous['items']], [5001, 5000])
                self.assertEqual(usage.ranking(con, 'A', group='records', days=1)['total'], 0)

    def test_custom_dates_filter_pages_groups_and_last_day_hours(self):
        start = int(datetime(2024, 2, 28).timestamp() * 1000)
        last = int(datetime(2024, 2, 29).timestamp() * 1000)
        until = int(datetime(2024, 3, 1).timestamp() * 1000)
        self.seed([sample(index, 'A', stamp, 'deepseek-v4-flash') for index, stamp in
                   enumerate((start - 1, start, last, until - 1, until), 1)])
        options = dict(start_date='2024-02-28', end_date='2024-02-29', days=1, limit=2)
        page = usage.query_summary('insights', 'A', **options)
        self.assertEqual((page['since_ms'], page['until_ms']), (start, until))
        self.assertEqual([item['id'] for item in page['records']], [4, 3])
        self.assertEqual(page['latest']['id'], 4)
        self.assertEqual(page['all_projects']['rows'], 3)
        self.assertEqual(page['all_projects']['cost_usd'], 0.375)
        self.assertGreater(page['all_projects']['cost_est_usd'], 0)
        self.assertEqual([item['day'] for item in page['days']], ['2024-02-28', '2024-02-29'])
        self.assertEqual([(item['hour'], item['rows']) for item in page['hours']], [(0, 1), (23, 1)])
        self.assertEqual(page['trend_unit'], 'hour')
        self.assertEqual([(item['day'], item['hour'], item['bucket_ms'], item['rows']) for item in page['hourly']],
                         [('2024-02-28', 0, start, 1), ('2024-02-29', 0, last, 1),
                          ('2024-02-29', 23, until - 3600000, 1)])
        other = usage.query_summary('insights', 'A', after=page['next_cursor'], **options)
        self.assertEqual([item['id'] for item in other['records']], [2])
        self.assertEqual(page['all_projects'], other['all_projects'])
        self.assertEqual(usage.query_summary('insights', 'A', start_date='2024-02-29', end_date='2024-02-29')
                         ['all_projects']['rows'], 2)
        self.assertEqual(usage.validate_insights(start_date='2024-01-01', end_date='2024-12-30')[-1], 365)
        for first, final in [('2024-01-01', '2025-01-01'), ('2024-03-01', '2024-02-29'),
                             ('2023-02-29', '2023-03-01'), ('2024-01-01', None), (None, '2024-01-01')]:
            with self.assertRaises(ValueError):
                usage.validate_insights(start_date=first, end_date=final)

    def test_leap_year_366_days_inclusive_for_trends_rank_snapshot_and_cli(self):
        first, end = datetime(2024, 1, 1), datetime(2025, 1, 1)
        start, until = int(first.timestamp() * 1000), int(end.timestamp() * 1000)
        rows = [sample(i + 1, 'A', int((first + timedelta(days=i)).timestamp() * 1000)) for i in range(366)]
        self.seed([sample(0, 'A', start - 1), *rows, sample(367, 'A', until)])
        opts = dict(start_date='2024-01-01', end_date='2024-12-31', limit=1)
        with closing(usage.open_reader()) as con, mock.patch.object(usage, '_comparison_now',
                                                                  return_value=datetime(2024, 12, 31, 23, 45)):
            data = usage.insights(con, 'A', **opts)
            self.assertEqual((data['since_ms'], data['until_ms']), (start, until))
            self.assertEqual(data['all_projects']['rows'], 366)
            self.assertEqual(data['trend_unit'], 'day')
            self.assertEqual([row['day'] for row in data['days']],
                             [(first + timedelta(days=i)).date().isoformat() for i in range(366)])
            self.assertEqual(usage.insights(con, 'A', days=366, limit=1), data)
            self.assertEqual(usage.insights(con, 'A', days=365)['days'][0]['day'], '2024-01-02')
            self.assertEqual(usage.insights(con, 'A', after=data['next_cursor'], **opts)['records'][0]['id'], 365)
            batch = usage.ranking(con, 'A', group='records', sort='last_ms', **opts)
            self.assertEqual(batch['total'], 366)
            self.assertEqual(batch['items'][0]['id'], 366)
            with closing(sqlite3.connect(self.db)) as writer:
                writer.execute(INSERT, sample(368, 'A', until - 1))
                writer.commit()
            frozen = batch['snapshot']
            last = usage.ranking(con, 'A', group='records', sort='last_ms', snapshot=frozen, offset=365, **opts)
            self.assertEqual((last['total'], last['items'][0]['id'], last['has_more']), (366, 1, False))
            self.assertEqual(last['snapshot'], frozen)
            self.assertEqual(usage.ranking(con, 'A', group='records', days=366)['total'], 367)
            for bad in (dict(days=367), dict(start_date='2024-01-01', end_date='2025-01-01'),
                        dict(snapshot=dict(frozen, until_ms=int((end + timedelta(days=1)).timestamp() * 1000)))):
                with self.assertRaises(ValueError):
                    usage.ranking(con, 'A', group='records', **bad)
            code, cli = self.standalone('--database', str(self.db), '--scope', 'insights', '--session-id', 'A',
                                        '--days', '366')
            self.assertEqual(code, 0)
            self.assertEqual(len(cli['data']['days']), 366)
        with mock.patch.object(usage, 'local_day_bounds', wraps=usage.local_day_bounds) as day_bounds:
            for scope in ('days:365', 'days:366', 'models:366'):
                status, report = self.standalone('--database', str(self.db), '--scope', scope)
                self.assertEqual((status, report['scope']), (0, scope))
            self.assertTrue(day_bounds.called)

    def test_366_local_days_across_year_and_daylight_saving_offsets(self):
        self.assertEqual(usage.validate_insights(start_date='2024-02-29', end_date='2025-02-28')[-1], 366)
        with self.assertRaises(ValueError):
            usage.validate_insights(start_date='2024-02-29', end_date='2025-03-01')
        for month, day, hours in ((3, 8, -1), (11, 1, 1)):
            now = datetime(2026, month, day, 14, tzinfo=ChangeZone())
            since, today, until = usage._calendar_bounds(366, now)
            self.assertEqual(until - since, (366 * 24 + hours) * 3600000)
            self.assertEqual(until - today, (24 + hours) * 3600000)
            self.assertEqual(since, int(datetime(2025, month, day, tzinfo=ChangeZone()).timestamp() * 1000))

    def test_exact_session_is_binary_complete_and_independent_of_current_identity(self):
        now = datetime(2026, 2, 3, 9, 30, 5, 126000)
        start, until = usage.local_day_bounds(now)
        prefix = '同' * 252
        selected = ' ' + prefix + '-A '
        model = 'deepseek-v4-flash'
        ids = [selected, selected.lower(), selected.strip(), prefix, 'current', selected, selected]
        self.seed([sample(i, value, start + i, model if i != 7 else 'extra') for i, value in enumerate(ids, 1)]
                  + [sample(8, selected, start - 1, model), sample(9, selected, until, model)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT COLLATE NOCASE, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES (?,1)', [(value,) for value in ids[:5]])
            writer.execute("UPDATE local_runtime_token_usage SET turn_id = 't' || id")
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE,'
                           'turn_id TEXT, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for i, sid in enumerate(ids, 1):
                body = json.dumps(dict(usage=dict(output_tokens=40, decode_duration_ms=i * 1000), text='PRIVATE'))
                writer.execute("INSERT INTO local_runtime_message_rows VALUES (?,?,?,'assistant',?,?)",
                               (i, sid, f't{i}', start + i, body))
            writer.commit()
            opts = dict(project_id='1', range='project', search='main', models=[model], session_exact=selected,
                        start_date='2026-02-03', end_date='2026-02-03', limit=1)
            with closing(usage.open_reader()) as con, mock.patch.object(usage, '_comparison_now', return_value=now):
                data = usage.insights(con, 'current', **opts)
                self.assertNotIn('PRIVATE', json.dumps(data))
                self.assertEqual(data['sampled_at_ms'], int(now.timestamp() * 1000))
                self.assertEqual((data['all_projects']['rows'], data['latest']['id']), (2, 6))
                self.assertEqual(data['sessions'][0]['session_id'], selected)
                self.assertEqual(data['records'][0]['session_id'], selected)
                self.assertEqual([row['id'] for row in data['records']], [6])
                self.assertEqual(data['performance']['samples'], 2)
                self.assertAlmostEqual(data['performance']['average_tps'], 80 / 7)
                self.assertEqual(data['comparison']['today']['rows'], 2)
                self.assertEqual(data['hourly'][0]['rows'], 2)
                page = usage.insights(con, 'current', after=data['next_cursor'], **opts)
                self.assertEqual([row['id'] for row in page['records']], [1])
                self.assertEqual(page['cost_coverage'], data['cost_coverage'])
                for group in usage.RANK_GROUPS:
                    rank = usage.ranking(con, 'current', group=group, sort='speed', **opts)
                    self.assertEqual(rank['totals'], data['all_projects'])
                    self.assertEqual(rank['cost_coverage'], data['cost_coverage'])
                    self.assertEqual(rank['trend_unit'], 'hour')
                    self.assertNotIn('hourly', rank)
                    if group == 'sessions' or group == 'records':
                        self.assertEqual(rank['items'][0]['session_id'], selected)
                    self.assertEqual(rank['items'][0]['performance']['samples'], 1 if group == 'records' else 2)
                writer.execute(INSERT, sample(10, selected, start + 20, model))
                writer.commit()
                pinned = usage.ranking(con, 'current', group='records', snapshot=rank['snapshot'], **opts)
                self.assertEqual(pinned['total'], 2)
                self.assertEqual(pinned['cost_coverage']['rows'], 2)
                self.assertEqual(usage.ranking(con, 'current', group='records', **opts)['total'], 3)
                for changes in (dict(session_exact=prefix[:128]), dict(session_exact="' OR 1=1"),
                                dict(project_id='10'), dict(range='session'), dict(range='turn')):
                    empty = usage.insights(con, 'current', **{**opts, **changes})
                    self.assertEqual(empty['all_projects']['rows'], 0)
                    self.assertIsNone(empty['performance'])
                    self.assertIsNone(empty['latest'])
                direct = usage.insights(con, 'current', days=1, session_exact=selected)
                self.assertEqual(direct['performance']['samples'], 3)
        status, report = self.standalone('--database', str(self.db), '--scope', 'insights', '--session-id', 'current',
                                         '--session-exact', selected, '--project-id', '1', '--start-date', '2026-02-03',
                                         '--end-date', '2026-02-03')
        self.assertEqual(status, 0)
        self.assertEqual(report['data']['sessions'][0]['session_id'], selected)
        self.assertEqual(report['data']['all_projects']['rows'], 4)

    def test_agent_id_is_child_session_and_main_is_verified_root_with_real_turn(self):
        start, _ = usage.local_day_bounds()
        child = ' ' + '代理' * 126 + '-A '
        turn = ' ' + '轮' * 252 + '-A '
        model = 'deepseek-v4-flash'
        ids = ('root', child, child, child.lower(), 'second', 'orphan', 'unmigrated', 'root', 'root', child)
        self.seed([sample(i, sid, start + i, model) for i, sid in enumerate(ids, 1)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT COLLATE NOCASE, parent_session_id TEXT, '
                           "columnar_version INTEGER, project_id INTEGER, record_json TEXT DEFAULT 'PRIVATE')")
            writer.executemany('INSERT INTO local_runtime_sessions(session_id,parent_session_id,columnar_version,project_id) '
                               'VALUES(?,?,?,?)', [('root', None, 3, 1), ('middle', 'root', 3, 1), (child, 'middle', 3, 1),
                               (child.lower(), 'root', 3, 1), ('second', None, 3, 10), ('unmigrated', None, 0, 1)])
            writer.execute('UPDATE local_runtime_token_usage SET turn_id=?, output_tokens=id*10, agent_name=?', (turn, 'same-name'))
            writer.execute('UPDATE local_runtime_token_usage SET turn_id=NULL WHERE id=8')
            writer.execute("UPDATE local_runtime_token_usage SET agent_name=' ' WHERE id=9")
            writer.execute('UPDATE local_runtime_token_usage SET turn_id=? WHERE id=10', (turn.lower(),))
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'turn_id TEXT COLLATE NOCASE, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for i, sid in enumerate(ids, 1):
                body = json.dumps(dict(usage=dict(output_tokens=i*10, decode_duration_ms=100,
                                                   request_duration_ms=150), text='PRIVATE'))
                writer.execute("INSERT INTO local_runtime_message_rows VALUES (?,?,?,'assistant',?,?)",
                               (i, sid, turn.lower() if i == 10 else turn, start + i, body))
            writer.commit()
        before = self.db.read_bytes()
        opts = dict(session_exact='root', agent_exact=child, turn_exact=turn, project_id='1', range='session',
                    models=[model], search='same-name', days=1, limit=1)
        with closing(usage.open_reader()) as con:
            report = usage.insights(con, 'root', **opts)
            self.assertNotIn('PRIVATE', str(report))
            self.assertEqual(report['all_projects']['rows'], 2)
            self.assertEqual(report['sessions'][0]['session_id'], child)
            self.assertEqual(report['agents'][0]['agent_name'], 'same-name')
            self.assertEqual(report['records'][0]['id'], 3)
            self.assertEqual(report['latest']['id'], 3)
            self.assertEqual(report['cost_coverage']['rows'], 2)
            self.assertEqual(report['hourly'][0]['rows'], 2)
            self.assertEqual(report['performance']['samples'], 2)
            self.assertEqual(report['performance']['average_tps'], 250)
            self.assertEqual(report['performance']['latest_turn_samples'], 2)
            next_page = usage.insights(con, 'root', after=report['next_cursor'], **opts)
            self.assertEqual([row['id'] for row in next_page['records']], [2])
            self.assertEqual(next_page['performance'], report['performance'])
            for group in usage.RANK_GROUPS:
                ranked = usage.ranking(con, 'root', group=group, sort='speed', **opts)
                self.assertEqual(ranked['totals'], report['all_projects'])
                self.assertEqual(ranked['items'][0]['performance']['samples'], 1 if group == 'records' else 2)
                self.assertEqual(ranked['cost_coverage'], report['cost_coverage'])
            rows = usage.ranking(con, 'root', group='records', sort='speed', snapshot=ranked['snapshot'],
                                 **dict(opts, limit=5001))['items']
            self.assertEqual([row['id'] for row in rows], [3, 2])
            self.assertEqual(usage.insights(con, 'root', **dict(opts, range='project'))['all_projects']['rows'], 2)
            self.assertEqual(usage.insights(con, 'root', **dict(opts, session_exact=child))['all_projects']['rows'], 2)
            for changes in (dict(session_exact='second'), dict(project_id='10'), dict(turn_exact=turn[:128]),
                            dict(turn_exact=turn.strip()), dict(turn_exact="' OR 1=1"), dict(models=['x'])):
                empty = usage.insights(con, 'root', **dict(opts, **changes))
                self.assertEqual(empty['all_projects']['rows'], 0, changes)
                self.assertIsNone(empty['performance'])
            self.assertEqual(usage.insights(con, 'second', **opts)['all_projects']['rows'], 0)
            self.assertEqual([x['id'] for x in usage.insights(con, 'root', main_only=True)['records']], [5, 1])
            main = usage.insights(con, 'root', range='session', main_only=True, turn_exact=turn)
            self.assertEqual([row['id'] for row in main['records']], [1])
            self.assertEqual(main['performance']['samples'], 1)
            self.assertEqual(main['performance']['average_tps'], 100)
            self.assertEqual(usage.insights(con, 'root', session_exact=child, main_only=True)['records'], [])
            self.assertEqual(usage.insights(con, 'root', session_exact=child, turn_exact=turn.lower())['latest']['id'], 10)
            for column in ('parent_session_id', 'columnar_version', 'record_json'):
                with self.assertRaises(sqlite3.Error):
                    con.execute(f'SELECT {column} FROM local_runtime_sessions')
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT data_json FROM local_runtime_message_rows')
            self.assertFalse(con.in_transaction)
        self.assertEqual(self.db.read_bytes(), before)

    def test_agent_routes_fail_closed_for_legacy_missing_duplicate_cyclic_and_deep_metadata(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(1, 'root', start)])
        with closing(usage.open_reader()) as con, closing(sqlite3.connect(self.db)) as writer:
            for opts in (dict(main_only=True), dict(agent_exact='child')):
                with self.assertRaises(usage.AgentUnavailable) as denied:
                    usage.insights(con, 'root', **opts)
                self.assertEqual(usage.error_code(denied.exception), 'agent_unavailable')
            self.assertEqual(usage.insights(con, 'root', turn_exact='same-turn')['all_projects']['rows'], 1)
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, parent_session_id TEXT, columnar_version INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES(?,?,?)', [
                ('root', None, 3), ('first', 'second', 3), ('second', 'first', 3), ('blank', '', 3),
                ('unverified', None, 0), ('broken', 'absent', 3), ('duplicate', 'root', 3), ('duplicate', None, 3),
                *[(str(i), str(i-1) if i > 1 else 'root', 3) for i in range(1, 10)]])
            writer.commit()
            for identifier in ('first', 'blank', 'unverified', 'broken', 'duplicate', 'absent', '9'):
                for opts in (dict(agent_exact=identifier), dict(session_exact=identifier, main_only=True)):
                    with self.assertRaises(usage.AgentUnavailable):
                        usage.ranking(con, 'root', group='records', **opts)
            with self.assertRaises(usage.AgentUnavailable):
                usage.insights(con, 'root', agent_exact='root')
            self.assertEqual(usage.insights(con, 'root', agent_exact='8')['all_projects']['rows'], 0)
            self.assertFalse(con.in_transaction)
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT parent_session_id FROM local_runtime_sessions')

    def test_turn_exact_legacy_missing_column_and_main_only_refuse_unidentified_turns(self):
        self.seed(ddl=CORE)
        for opts in (dict(turn_exact='t'), dict(main_only=True)):
            with self.assertRaises(usage.TurnUnavailable) as denied:
                usage.query_summary('insights', 'root', **opts)
            self.assertEqual(usage.error_code(denied.exception), 'turn_unavailable')

    def test_agent_and_turn_filters_never_disambiguate_duplicate_message_or_usage_rows(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(1, 'child', start, 'match'), sample(2, 'root', start, 'match')])
        with closing(sqlite3.connect(self.db)) as writer, closing(usage.open_reader()) as con:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, parent_session_id TEXT, '
                           'columnar_version INTEGER, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES (?,?,3,7)', [('root', None), ('child', 'root')])
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, turn_id TEXT, '
                           'role TEXT, created_at_ms INTEGER, data_json TEXT)')
            body = json.dumps(dict(usage=dict(output_tokens=40, decode_duration_ms=100), text='PRIVATE'))
            insert = "INSERT INTO local_runtime_message_rows VALUES(NULL,?,'same-turn','assistant',?,?)"
            writer.executemany(insert, [('child', start, body), ('root', start, body)])
            writer.commit()
            filters = dict(days=1, turn_exact='same-turn', session_exact='root', models=['match'], search='match')
            snapshot = usage.ranking(con, 'root', group='records', agent_exact='child', **filters)['snapshot']
            writer.execute(insert, ('child', start - 1, body))
            writer.execute(INSERT, sample(3, 'root', start - 1, 'other'))
            writer.execute("UPDATE local_runtime_token_usage SET agent_name='other' WHERE id=3")
            writer.commit()
            for opts in (dict(agent_exact='child'), dict(main_only=True)):
                current = usage.insights(con, 'root', **opts, **filters)
                self.assertEqual(current['all_projects']['rows'], 1)
                self.assertIsNone(current['performance'])
                self.assertIsNone(current['records'][0]['performance'])
                for group in usage.RANK_GROUPS:
                    page = usage.ranking(con, 'root', group=group, sort='speed', **opts, **filters)
                    self.assertIsNone(page['items'][0]['performance'])
                    pinned = usage.ranking(con, 'root', group=group, sort='speed', snapshot=snapshot, **opts, **filters)
                    self.assertEqual(pinned['items'][0]['performance']['average_tps'], 400)
                raw = usage.insights(con, 'root', session_exact='root', **opts)
                self.assertIsNone(raw['performance'])

    def test_hourly_uses_elapsed_window_and_legacy_sparse_schema(self):
        now = datetime(2026, 1, 1, 13, 30, 0, 123000)
        start, end = usage.local_day_bounds(now)
        self.seed(ddl=CORE)
        with closing(sqlite3.connect(self.db)) as con:
            con.executemany("INSERT INTO local_runtime_token_usage VALUES(?,'A','agent',?,1,2,0,0)",
                            [(1, start - 1), (2, start), (3, start + 3599999), (4, start + 3600000), (5, end)])
            con.commit()
        with mock.patch.object(usage, '_comparison_now', return_value=now):
            data = usage.query_summary('insights', 'current', days=2, session_exact='A')
            self.assertEqual(data['sampled_at_ms'], data['comparison']['as_of_ms'])
            self.assertEqual(data['trend_unit'], 'hour')
            self.assertEqual([(row['day'], row['hour'], row['rows'], row['total_tokens']) for row in data['hourly']],
                             [('2025-12-31', 23, 1, 3), ('2026-01-01', 0, 2, 6), ('2026-01-01', 1, 1, 3)])
            self.assertEqual(data['cost_coverage'], dict(rows=4, missing=4, exact=0, default=0, fuzzy=0,
                                                         estimated_rows=0, recorded_rows=0))
            daily = usage.query_summary('insights', 'current', days=3)
            self.assertEqual(daily['trend_unit'], 'day')
            self.assertNotIn('hourly', daily)
            self.assertEqual([row['rows'] for row in daily['days']], [1, 3])
            empty = usage.query_summary('insights', 'current', days=1, session_exact='missing')
            self.assertEqual(empty['hourly'], [])
            self.assertEqual(set(empty['cost_coverage'].values()), {0})
        for delta, unit in ((-3600000, 'hour'), (0, 'hour'), (1, 'day'), (3600000, 'day')):
            self.assertEqual(usage._trend_window(now, start, start + 48 * 3600000 + delta)['trend_unit'], unit)

    def test_turn_and_previous_turn_are_exact_and_share_measured_speed(self):
        start = int(datetime(2024, 2, 28).timestamp() * 1000)
        end = int(datetime(2024, 2, 29).timestamp() * 1000)
        model = 'local:DS/route~deepseek-v4.1-flash'
        self.seed([sample(1, 'A', start - 1, model), sample(2, 'A', start, model),
                   sample(3, 'A', start, model), sample(4, 'A', end, model), sample(5, 'a', end, model)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='old' WHERE id=1")
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='SAME-TURN' WHERE id=4")
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'turn_id TEXT COLLATE NOCASE, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for sid, turn, ts, elapsed in [('A', 'same-turn', start, 500), ('A', 'same-turn', start, 1500),
                                            ('A', 'SAME-TURN', end, 200), ('a', 'same-turn', start, 50)]:
                values = json.dumps({'usage': {'output_tokens': 40, 'decode_duration_ms': elapsed}, 'text': 'PRIVATE'})
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,'assistant',?,?)",
                               (sid, turn, ts, values))
            writer.commit()
        board = usage.query_summary('dashboard', 'A')
        self.assertEqual((board['turn']['rows'], board['turn']['decode_ms'], board['turn']['speed_tps']), (1, 200, 200))
        previous = board['previous_turn']
        self.assertEqual((previous['rows'], previous['decode_ms'], previous['speed_tps']), (2, 2000, 40))
        self.assertGreater(previous['cost_est_usd'], 0)
        self.assertIsNone(usage.query_summary('dashboard', 'a')['previous_turn'])
        self.assertIsNone(usage.query_summary('dashboard', 'missing')['turn'])
        window = dict(start_date='2024-02-28', end_date='2024-02-29', search='DS')
        for scope, ids, speed in [('turn', [4], 200), ('previous_turn', [3, 2], 40)]:
            report = usage.query_summary('insights', 'A', range=scope, **window)
            self.assertEqual([item['id'] for item in report['records']], ids)
            self.assertEqual(report['performance']['average_tps'], speed)
            self.assertEqual(report['all_projects']['cost_est_usd'], board[scope]['cost_est_usd'])
            self.assertNotIn('PRIVATE', str(report))
        for sid in ('A', 'a', 'missing'):
            empty = usage.query_summary('insights', sid, start_date='2024-02-29', end_date='2024-02-29',
                                        range='previous_turn')
            self.assertIsNone(empty['performance'])
            self.assertIsNone(empty['latest'])
            self.assertEqual(empty['records'], [])

    def test_insights_speed_limits_and_exact_match_do_not_multiply_assistant_samples(self):
        start, end = usage.local_day_bounds()
        self.seed([sample(1, 'A', start, 'DS'), sample(2, 'A', start, 'DS'),
                   sample(3, 'a', start, 'other'), sample(4, 'B', start, 'DS')])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES (?,?)', [('A', 1), ('a', 2), ('B', 1)])
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'turn_id TEXT COLLATE NOCASE, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for sid, role, stamp, output, elapsed in (
                    ('A', 'assistant', start - 1, 20, 200), ('A', 'assistant', start, 40, 500),
                    ('A', 'assistant', start, 60, 1500), ('a', 'assistant', start, 40, 100),
                    ('B', 'assistant', end - 1, 40, 1000), ('B', 'assistant', end, 40, 20),
                    ('A', 'assistant', start, 10, 0), ('A', 'assistant', start, True, 40),
                    ('A', 'assistant', start, 10, '10'), ('A', 'assistant', start, 10, None),
                    ('A', 'user', start, 40, 10)):
                metrics = {'usage': {'output_tokens': output, 'decode_duration_ms': elapsed}, 'text': 'PRIVATE'}
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'same-turn',?,?,?)",
                               (sid, role, stamp, json.dumps(metrics)))
            writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,'A','same-turn','assistant',?,'broken')", (start,))
            writer.commit()
        with closing(usage.open_reader()) as con:
            current = usage.insights(con, 'A', days=1, range='session', limit=1)
            measured = current['performance']
            expected = dict(samples=2, average_tps=50, peak_tps=80, output_tokens=100, decode_ms=2000,
                            history=[80, 40], request_samples=0, request_ms=None,
                            attributed_samples=0, ambiguous_samples=1, unmatched_samples=1)
            self.assertEqual({key: measured[key] for key in expected}, expected)
            self.assertEqual([item['attribution'] for item in measured['latest_turn']], ['ambiguous', 'unmatched'])
            self.assertIsNone(current['models'][0]['performance'])
            next_page = usage.insights(con, 'A', days=1, range='session', after=current['next_cursor'])
            self.assertEqual(next_page['performance'], current['performance'])
            self.assertEqual(usage.insights(con, 'A', days=7, range='session')['performance']['samples'], 3)
            project = usage.insights(con, 'A', days=1, range='project')['performance']
            self.assertEqual(project['history'], [80, 40, 40])
            self.assertAlmostEqual(project['average_tps'], 140000 / 3000)
            self.assertEqual(usage.insights(con, 'A', days=1)['performance']['history'], [80, 40, 400, 40])
            filtered = usage.insights(con, 'A', days=1, search='ds')['performance']
            self.assertEqual(filtered['history'], [80, 40])
            self.assertIsNone(usage.insights(con, 'A', days=1, search='PRIVATE')['performance'])
            self.assertNotIn('PRIVATE', json.dumps(current))
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT data_json FROM local_runtime_message_rows')

    def test_insights_model_speed_exact_joins_and_request_duration_coverage(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(1, 'A', start, 'DS'), sample(2, 'A', start, 'DS'),
                   sample(3, 'A', start, 'DS'), sample(4, 'A', start, 'Other'),
                   sample(5, 'a', start, 'Other'), sample(6, 'A', start, 'Other')])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET output_tokens=60 WHERE id=2')
            writer.execute('UPDATE local_runtime_token_usage SET output_tokens=90 WHERE id IN (3,4)')
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='SAME-TURN', ts=? WHERE id=6", (start - 1,))
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'turn_id TEXT COLLATE NOCASE, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for sid, output, elapsed, request in [('A', 40, 500, 720), ('A', 60, 1500, 1250),
                                                  ('A', 90, 900, 1000), ('A', 15, 100, '250'), ('a', 40, 400, 800)]:
                metrics = dict(output_tokens=output, decode_duration_ms=elapsed, request_duration_ms=request)
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'same-turn','assistant',?,?)",
                               (sid, start, json.dumps({'usage': metrics, 'text': 'PRIVATE'})))
            writer.commit()
        report = usage.query_summary('insights', 'A', days=1, limit=1)
        perf = report['performance']
        self.assertEqual((perf['samples'], perf['request_samples'], perf['request_ms']), (5, 3, 2520))
        self.assertEqual((perf['attributed_samples'], perf['ambiguous_samples'], perf['unmatched_samples']), (3, 1, 1))
        by_model = {item['model']: item['performance'] for item in report['models']}
        self.assertEqual(by_model['DS'], dict(samples=2, output_tokens=100, decode_ms=2000, request_samples=1,
                                              request_ms=720, peak_tps=80, average_tps=50, average_request_ms=720,
                                              thinking_samples=0, thinking_duration_ms=None))
        self.assertEqual(by_model['Other']['request_ms'], 800)
        self.assertEqual(perf['latest_turn_samples'], 4)
        self.assertEqual([row['model'] for row in perf['latest_turn']], ['DS', 'DS', None, None])
        self.assertEqual([row['request_ms'] for row in perf['latest_turn']], [720, None, 1000, None])
        self.assertNotIn('PRIVATE', str(report))
        self.assertNotIn('ttft', str(report).lower())
        filtered = usage.query_summary('insights', 'A', days=1, search='DS')
        self.assertEqual(filtered['performance']['ambiguous_samples'], 1)
        self.assertEqual(filtered['models'][0]['performance'], by_model['DS'])

    def test_project_filter_and_measured_rankings_across_all_six_groups(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(index, f'S{index}', start, f'模型{index}') for index in range(1, 26)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("UPDATE local_runtime_token_usage SET output_tokens=id*id, agent_name='agent'||id")
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.execute('INSERT INTO local_runtime_sessions SELECT session_id,id FROM local_runtime_token_usage')
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, turn_id TEXT, '
                           'role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for index in range(1, 25):
                metrics = dict(output_tokens=index * index, decode_duration_ms=index * 10,
                               request_duration_ms=index * 15)
                body = dict(usage=metrics, thinking_duration_ms=index-1, text='PRIVATE')
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'same-turn','assistant',?,?)",
                               (f'S{index}', start, json.dumps(body)))
            writer.commit()
        args = dict(days=1, models=['模型1', '模型10'], search='模型', project_id='1')
        with closing(usage.open_reader()) as con:
            report = usage.insights(con, 'S1', **args)
            self.assertEqual(report['all_projects']['rows'], 1)
            self.assertEqual(report['performance']['samples'], 1)
            self.assertEqual(report['records'][0]['project_id'], '1')
            self.assertEqual(usage.insights(con, 'S10', range='project', **args)['records'], [])
            expected = dict(samples=1, output_tokens=1, decode_ms=10, request_samples=1, request_ms=15,
                            average_request_ms=15, thinking_duration_ms=0, thinking_samples=1,
                            average_tps=100, peak_tps=100)
            for group in usage.RANK_GROUPS:
                with self.subTest(group=group):
                    if group != 'cost':
                        self.assertEqual(report[group][0]['performance'], expected)
                    page = usage.ranking(con, 'S1', group=group, **args)
                    self.assertEqual(page['total'], 1)
                    self.assertEqual(page['items'][0]['performance'], expected)
                    for metric in usage.RANK_MEASUREMENTS:
                        options = dict(group=group, sort=metric, limit=2, days=1)
                        for direction in ('asc', 'desc'):
                            first = usage.ranking(con, 'S1', direction=direction, **options)
                            last = usage.ranking(con, 'S1', direction=direction, offset=23,
                                                 snapshot=first['snapshot'], **options)
                            self.assertEqual(first['total'], 25)
                            self.assertIsNone(last['items'][1]['performance'])
                            if metric != 'samples':
                                self.assertEqual(first['items'][0]['performance']['output_tokens'],
                                                 576 if direction == 'desc' else 1)
                            if metric in ('speed', 'avg_request'):
                                self.assertIsNone(first['items'][0]['share'])
                            if metric == 'measured_output':
                                amount = first['items'][0]['performance']['output_tokens']
                                self.assertAlmostEqual(first['items'][0]['share'], amount / sum(i*i for i in range(1, 25)))
            self.assertNotIn('PRIVATE', str(report))
            for invalid in ('', '0', '01', 1, False, '-1', '９', '1 ', '1.0', '1 OR 1=1', str(2**63)):
                with self.assertRaises(ValueError):
                    usage.insights(con, 'S1', project_id=invalid)
            self.assertEqual(usage.ranking(con, 'S1', group='records', project_id=str(2**63-1))['total'], 0)
            self.assertFalse(con.in_transaction)
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT data_json FROM local_runtime_message_rows')
        private = {}
        response = usage.query_summary('dashboard', 'S1', hover_models=private)
        self.assertNotIn('project_comparison', response)
        projects = private['project_comparison']
        self.assertEqual(projects['total'], 25)
        self.assertEqual(projects['rows'][0]['samples'], 0)
        self.assertEqual(projects['rows'][1]['request_ms'], 360)
        self.assertEqual(projects['rows'][1]['request_samples'], 1)
        self.assertEqual(projects['rows'][1]['average_tps'], 2400)

    def test_reciprocal_uniqueness_precedes_date_model_search_and_respects_snapshot(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(1, 'A', start, 'match')])
        with closing(sqlite3.connect(self.db)) as writer, closing(usage.open_reader()) as con:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.execute("INSERT INTO local_runtime_sessions VALUES('A',1)")
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, turn_id TEXT, '
                           'role TEXT, created_at_ms INTEGER, data_json TEXT)')
            body = json.dumps(dict(usage=dict(output_tokens=40, decode_duration_ms=500, request_duration_ms=700),
                                   thinking_duration_ms=0, text='PRIVATE'))
            insert = "INSERT INTO local_runtime_message_rows VALUES(NULL,'A','same-turn','assistant',?,?)"
            writer.execute(insert, (start, body))
            writer.commit()
            options = dict(project_id='1', range='session', days=1, search='match', models=['match'])
            first = usage.ranking(con, 'A', group='records', sort='speed', **options)
            self.assertEqual(first['items'][0]['performance']['average_tps'], 80)
            writer.execute(insert, (start - 1, body))
            writer.commit()
            for duplicate in ('assistant', 'usage'):
                with self.subTest(duplicate=duplicate):
                    if duplicate == 'usage':
                        writer.execute('DELETE FROM local_runtime_message_rows WHERE id=2')
                        writer.execute(INSERT, sample(2, 'A', start - 1, 'other'))
                        writer.commit()
                    for group in usage.RANK_GROUPS:
                        current = usage.ranking(con, 'A', group=group, sort='speed', **options)
                        self.assertEqual(current['total'], 1)
                        self.assertIsNone(current['items'][0]['performance'])
                        pinned = usage.ranking(con, 'A', group=group, sort='speed', snapshot=first['snapshot'], **options)
                        self.assertEqual(pinned['items'][0]['performance']['average_tps'], 80)
                    plain = usage.insights(con, 'A', **options)
                    for group in ('models', 'projects', 'sessions', 'agents', 'records'):
                        self.assertIsNone(plain[group][0]['performance'])

    def test_private_project_comparison_limit_counts_all_groups_without_public_leak(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(index, f'S{index}', start) for index in range(1, 131)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET input_tokens=id')
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.execute('INSERT INTO local_runtime_sessions SELECT session_id,id FROM local_runtime_token_usage')
            writer.commit()
        private = {}
        board = usage.query_summary('dashboard', 'S1', hover_models=private)
        self.assertNotIn('project_comparison', board)
        comparison = private['project_comparison']
        self.assertEqual((comparison['total'], comparison['partial'], len(comparison['rows'])), (130, True, 128))
        self.assertEqual([row['project_id'] for row in comparison['rows']], [str(i) for i in range(130, 2, -1)])
        self.assertTrue(all(item['average_tps'] is None and item['request_ms'] is None for item in comparison['rows']))

    def test_insights_latest_turn_limit_does_not_limit_model_totals(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(index, 'A', start, 'DS') for index in range(1, 24)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET output_tokens=id')
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, turn_id TEXT, '
                           'role TEXT, created_at_ms INTEGER, data_json TEXT)')
            writer.executemany("INSERT INTO local_runtime_message_rows VALUES(NULL, 'A', 'same-turn', 'assistant', ?, ?)",
                               [(start + index, json.dumps({'usage': {'output_tokens': index, 'decode_duration_ms': 1000,
                                                                     'request_duration_ms': 1200}}))
                                for index in range(1, 24)])
            writer.commit()
        result = usage.query_summary('insights', 'A', days=1)
        perf = result['performance']
        self.assertEqual((perf['latest_turn_samples'], len(perf['latest_turn'])), (23, 16))
        self.assertEqual([row['output_tokens'] for row in perf['latest_turn']], list(range(8, 24)))
        self.assertEqual(result['models'][0]['performance']['samples'], 23)
        self.assertEqual(result['models'][0]['performance']['request_ms'], 23 * 1200)
        self.assertEqual(usage.query_summary('insights', 'missing')['performance']['latest_turn'], [])

    def test_insights_speed_aggregate_includes_samples_outside_visible_trend(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(1, 'A', start)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, '
                           'role TEXT, created_at_ms INTEGER, data_json TEXT)')
            writer.executemany("INSERT INTO local_runtime_message_rows VALUES(NULL, 'A', 'assistant', ?, ?)",
                               [(start + index, json.dumps({'usage': {'output_tokens': index, 'decode_duration_ms': 1000}}))
                                for index in range(1, 151)])
            writer.commit()
        result = usage.query_summary('insights', 'A', days=30)['performance']
        self.assertEqual(result['history'], list(range(119, 151)))
        self.assertEqual((result['samples'], result['average_tps'], result['peak_tps']), (150, 75.5, 150))
        self.assertIsNone(usage.query_summary('insights', 'A', days=30, search='m1')['performance'])

    def test_percentile_sample_thresholds_match_usage_detail(self):
        self.assertEqual(usage._PERCENTILE_MIN_SAMPLES, {
            10: zusage._UD_PCT_MIN_P10, 50: zusage._UD_PCT_MIN_P50, 95: zusage._UD_PCT_MIN_P95})
        for count, low, median, high in [(0, None, None, None), (1, None, None, None),
                                         (4, None, None, None), (5, None, 3, None),
                                         (19, None, 10, None), (20, 2, 10, 19)]:
            with self.subTest(samples=count):
                values = list(range(count, 0, -1))
                self.assertEqual(usage._measured_percentiles(values),
                                 dict(samples=count, p10=low, p50=median, p95=high))

    def test_percentile_gates_use_each_metrics_own_valid_samples(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(1, 'A', start, 'DS')])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, '
                           'turn_id TEXT, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for index in range(1, 21):
                metrics = dict(output_tokens=index, decode_duration_ms=1000,
                               request_duration_ms=2000 + index if index <= 5 else 999)
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,'A','same-turn','assistant',?,?)",
                               (start + index, json.dumps({'usage': metrics})))
            writer.commit()
        result = usage.query_summary('insights', 'A', range='session', days=1, limit=1)
        metrics = result['performance']['percentiles']
        self.assertEqual(metrics['speed_tps'], dict(samples=20, p10=2, p50=10, p95=19))
        self.assertEqual(metrics['decode_ms'], dict(samples=20, p10=1000, p50=1000, p95=1000))
        self.assertEqual(metrics['request_ms'], dict(samples=5, p10=None, p50=2003, p95=None))

    def test_percentiles_use_entire_filtered_range_independent_of_visible_history(self):
        start, _ = usage.local_day_bounds()
        rows = [sample(index, 'A', start, 'DS') for index in range(1, 101)]
        self.seed(rows + [sample(101, 'A', start, 'unrelated'), sample(102, 'B', start, 'DS')])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET output_tokens=id')
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, turn_id TEXT, '
                           'role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for index in range(1, 103):
                elapsed = 1000 + index
                request = 2000 + index if index <= 60 else 1
                metrics = dict(output_tokens=index, decode_duration_ms=elapsed, request_duration_ms=request)
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,'same-turn','assistant',?,?)",
                               ('B' if index == 102 else 'A', start + index, json.dumps({'usage': metrics})))
            writer.commit()
        args = dict(range='session', models=['DS'], limit=1)
        report = usage.query_summary('insights', 'A', **args)
        self.assertEqual(len(report['performance']['history']), 32)
        metrics = report['performance']['percentiles']
        self.assertEqual(metrics['speed_tps'], dict(samples=100, p10=10000/1010, p50=50000/1050, p95=95000/1095))
        self.assertEqual(metrics['decode_ms'], dict(samples=100, p10=1010, p50=1050, p95=1095))
        self.assertEqual(metrics['request_ms'], dict(samples=60, p10=2006, p50=2030, p95=2057))
        next_page = usage.query_summary('insights', 'A', after=report['next_cursor'], **args)
        self.assertEqual(next_page['performance']['percentiles'], metrics)
        single = usage.query_summary('insights', 'A', models=['unrelated'])['performance']['percentiles']
        self.assertEqual(single['decode_ms'], dict(samples=1, p10=None, p50=None, p95=None))
        self.assertEqual(single['request_ms'], dict(samples=0, p10=None, p50=None, p95=None))
        self.assertNotIn('ttft', str(metrics).lower())

    def test_cost_breakdown_uses_exact_prices_and_hidden_queries_exclude_costs(self):
        start, _ = usage.local_day_bounds()
        model = 'deepseek-v4-flash'
        self.seed([sample(1, 'A', start, model, 0), sample(2, 'A', start, model, None),
                   sample(3, 'A', start, 'unknown', 0.75)])
        report = usage.query_summary('insights', 'A', models=[model])
        parts = report['cost_breakdown']
        self.assertEqual((parts['estimated_rows'], parts['recorded_rows']), (2, 1))
        rates = usage.token_pricing.lookup(model)
        for key, count in [('input', 200), ('output', 80), ('cache_read', 120), ('cache_write', 80)]:
            self.assertEqual(parts[key + '_usd'], round(rates[key] * count / 1e6, 8))
        self.assertIsNone(report['all_projects']['cost_usd'])
        self.assertAlmostEqual(sum(value for key, value in parts.items() if key.endswith('_usd')),
                               report['all_projects']['cost_est_usd'], places=7)
        mixed = usage.query_summary('insights', 'A')['cost_breakdown']
        self.assertEqual((mixed['estimated_rows'], mixed['recorded_rows']), (2, 2))
        self.assertTrue(all(value is None for key, value in mixed.items() if key.endswith('_usd')))
        with mock.patch.object(usage.token_pricing, 'lookup_full', side_effect=AssertionError('unexpected price lookup')):
            for options in ({}, {'group': 'models'}, {'group': 'records'}):
                hidden = usage.query_summary('insights', 'A', show_cost=False, **options)
                self.assertNotIn('cost_', json.dumps(hidden))
            with self.assertRaises(ValueError):
                usage.query_summary('insights', 'A', show_cost=False, group='models', sort='actual')

    def test_cost_coverage_matches_real_lookup_tiers_and_uses_all_filtered_rows(self):
        start, _ = usage.local_day_bounds()
        names = ('custom:DS/route~deepseek-v4-flash', 'custom:DS/deepseek-v4-flash~high',
                 'deepseek-v4-flash-unknown-version', '无此模型', None, '', 'deepseek-v4-flash')
        self.seed([sample(i, 'A', start, name, 0 if i < 4 else None) for i, name in enumerate(names, 1)] +
                  [sample(8, 'a', start, names[0])])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET cache_write_tokens=NULL WHERE id=7')
            writer.commit()
        opts = dict(session_exact='A', days=1, limit=1)
        for options in ({}, {'group': 'cost'}, {'group': 'records', 'offset': 4}):
            data = usage.query_summary('insights', 'other', **opts, **options)
            self.assertEqual(data['cost_coverage'], dict(rows=7, exact=2, fuzzy=1, default=1, missing=3,
                                                         estimated_rows=2, recorded_rows=3))
        for value in names[2:4]:
            report = usage.query_summary('insights', 'other', models=[value], **opts)
            self.assertIsNone(report['all_projects']['cost_est_usd'])
            self.assertEqual(report['cost_coverage']['estimated_rows'], 0)
        with mock.patch.object(usage.token_pricing, 'lookup_full', side_effect=AssertionError('unexpected lookup')):
            hidden = usage.query_summary('insights', 'other', show_cost=False, **opts)
            self.assertNotIn('cost_', json.dumps(hidden))

    def test_overview_cost_averages_exact_prices_and_rounding(self):
        start, _ = usage.local_day_bounds()
        model = 'deepseek-v4-flash'

        def row(index, sid, turn, tokens, stamp=start, model_name=model, cost=None):
            return (index, sid, 'main', stamp, *tokens, turn, model_name, 0, cost, 'PRIVATE', 'PRIVATE')

        rows = [row(1, 'A', 'turn-1', (120, 30, 20, 10)),
                row(2, 'A', 'turn-1', (80, 10, 5, 5)),
                row(3, 'A', 'turn-2', (200, 50, 30, 20))]
        self.seed(rows)
        estimate = usage._estimate_function()
        costs = [estimate(model, *item[4:8]) for item in rows]
        turn1 = round(costs[0] + costs[1], 8)
        turn2 = round(costs[2], 8)
        total_cost = round(sum(costs), 8)
        total_tokens = sum(sum(item[4:8]) for item in rows)
        report = usage.query_summary('insights', 'A', range='session', days=1)
        self.assertEqual(report['all_projects']['rows'], 3)
        self.assertAlmostEqual(report['all_projects']['cost_est_usd'], total_cost, places=8)
        self.assertEqual(report['cost_breakdown']['estimated_rows'], 3)
        self.assertIsNotNone(report['cost_breakdown']['input_usd'])
        self.assertEqual(report['cost_per_request_usd'], round(total_cost / 3, 8))
        self.assertEqual(report['cost_per_million_tokens_usd'], round(total_cost / total_tokens * 1e6, 4))
        self.assertEqual(report['per_turn_avg_cost_usd'], round((turn1 + turn2) / 2, 8))

    def test_overview_cost_averages_zero_values_and_missing_tokens(self):
        start, _ = usage.local_day_bounds()
        model = 'deepseek-v4-flash'
        self.seed([(1, 'A', 'main', start, 0, 0, 0, 0, 'turn-zero', model, 0, None, 'PRIVATE', 'PRIVATE')])
        report = usage.query_summary('insights', 'A', range='session', days=1)
        self.assertEqual(report['all_projects']['rows'], 1)
        self.assertEqual(report['all_projects']['cost_est_usd'], 0)
        self.assertEqual(report['cost_per_request_usd'], 0)
        self.assertEqual(report['per_turn_avg_cost_usd'], 0)
        self.assertIsNone(report['cost_per_million_tokens_usd'])

    def test_overview_cost_averages_zero_price_with_tokens(self):
        start, _ = usage.local_day_bounds()
        model = 'deepseek-v4-flash'
        zero = dict(input=0.0, output=0.0, cache_read=0.0, cache_write=0.0)
        with mock.patch.object(usage, '_price_match', return_value=(zero, 'exact')):
            self.seed([(1, 'A', 'main', start, 100, 40, 60, 40, 'turn-zero', model, 0, None, 'PRIVATE', 'PRIVATE')])
            report = usage.query_summary('insights', 'A', range='session', days=1)
            self.assertEqual(report['all_projects']['cost_est_usd'], 0)
            self.assertEqual(report['cost_per_request_usd'], 0)
            self.assertEqual(report['cost_per_million_tokens_usd'], 0)
            self.assertEqual(report['per_turn_avg_cost_usd'], 0)

    def test_overview_cost_averages_mixed_prices_and_missing_turn_ids(self):
        start, _ = usage.local_day_bounds()
        exact = 'deepseek-v4-flash'
        fuzzy = 'deepseek-v4-flash-unknown-version'
        default = '无此模型'

        def row(index, sid, turn, tokens, model_name=exact, cost=None):
            return (index, sid, 'main', start, *tokens, turn, model_name, 0, cost, 'PRIVATE', 'PRIVATE')

        rows = [row(1, 'A', 'T1', (100, 20, 10, 5)),
                row(2, 'A', 'T1', (100, 20, 10, 5), model_name=fuzzy),
                row(3, 'A', 'T2', (200, 30, 10, 10)),
                row(4, 'A', 'T2', (100, 10, 5, 5)),
                row(5, 'A', 'T3', (50, 10, 5, 5)),
                row(6, 'A', 'T3', (50, 10, 5, 5), model_name=default),
                row(7, 'A', 'T4', (10, 1, 0, 0), model_name=None),
                row(8, 'A', 'T5', (30, 5, 2, 2)),
                row(9, 'A', '', (400, 50, 20, 20)),
                row(10, '  ', 'T6', (300, 40, 10, 10))]
        self.seed(rows)
        estimate = usage._estimate_function()
        exact_indices = [0, 2, 3, 4, 7, 8, 9]
        exact_cost = sum(estimate(exact, *rows[i][4:8]) for i in exact_indices)
        exact_tokens = sum(sum(rows[i][4:8]) for i in exact_indices)
        report = usage.query_summary('insights', 'A', days=1)
        self.assertEqual(report['all_projects']['rows'], 10)
        self.assertIsNone(report['all_projects']['cost_est_usd'])
        self.assertIsNone(report['cost_per_request_usd'])
        self.assertEqual(report['cost_breakdown']['estimated_rows'], 7)
        self.assertEqual(report['cost_breakdown']['recorded_rows'], 0)
        for key in ('input_usd', 'output_usd', 'cache_read_usd', 'cache_write_usd'):
            self.assertIsNone(report['cost_breakdown'][key])
        self.assertEqual(report['cost_coverage'], dict(rows=10, exact=7, fuzzy=1, default=1, missing=1,
                                                       estimated_rows=7, recorded_rows=0))
        self.assertEqual(report['cost_per_million_tokens_usd'], round(exact_cost / exact_tokens * 1e6, 4))
        t2 = round(estimate(exact, *rows[2][4:8]) + estimate(exact, *rows[3][4:8]), 8)
        t5 = round(estimate(exact, *rows[7][4:8]), 8)
        self.assertEqual(report['per_turn_avg_cost_usd'], round((t2 + t5) / 2, 8))

    def test_overview_cost_averages_respect_filters_and_ranking_shape(self):
        start, _ = usage.local_day_bounds()
        m1 = 'deepseek-v4-flash'
        m2 = 'deepseek-v4-pro'

        def row(index, sid, turn, tokens, model_name, stamp=start):
            return (index, sid, 'main', stamp, *tokens, turn, model_name, 0, None, 'PRIVATE', 'PRIVATE')

        rows = [row(1, 'A', 'T1', (100, 20, 10, 5), m1),
                row(2, 'B', 'T1', (200, 40, 20, 10), m1),
                row(3, 'A', 'T2', (50, 10, 5, 5), m2),
                row(4, 'B', 'T4', (300, 60, 30, 15), m1, start - 1000)]
        self.seed(rows)
        estimate = usage._estimate_function()
        c = [estimate(item[9], *item[4:8]) for item in rows]
        def cost_per_million(indexes):
            return round(sum(c[i] for i in indexes) /
                         sum(sum(rows[i][4:8]) for i in indexes) * 1e6, 4)
        def average_turn(indexes):
            return round(sum(round(c[i], 8) for i in indexes) / len(indexes), 8)

        full = usage.query_summary('insights', 'A', days=1)
        self.assertEqual(full['cost_per_request_usd'], round(round(sum(c[:3]), 8) / 3, 8))
        self.assertEqual(full['cost_per_million_tokens_usd'], cost_per_million([0, 1, 2]))
        self.assertEqual(full['per_turn_avg_cost_usd'], average_turn([0, 1, 2]))

        filtered = usage.query_summary('insights', 'A', days=1, models=[m1])
        self.assertEqual(filtered['cost_per_request_usd'], round(round(c[0] + c[1], 8) / 2, 8))
        self.assertEqual(filtered['cost_per_million_tokens_usd'], cost_per_million([0, 1]))
        self.assertEqual(filtered['per_turn_avg_cost_usd'], average_turn([0, 1]))

        session_b = usage.query_summary('insights', 'A', days=1, session_exact='B')
        self.assertEqual(session_b['cost_per_request_usd'], round(c[1], 8))
        self.assertEqual(session_b['cost_per_million_tokens_usd'], cost_per_million([1]))
        self.assertEqual(session_b['per_turn_avg_cost_usd'], round(c[1], 8))

        turn = usage.query_summary('insights', 'A', days=1, session_exact='A', turn_exact='T2')
        self.assertEqual(turn['cost_per_request_usd'], round(c[2], 8))
        self.assertEqual(turn['cost_per_million_tokens_usd'], cost_per_million([2]))
        self.assertEqual(turn['per_turn_avg_cost_usd'], round(c[2], 8))

        searched = usage.query_summary('insights', 'A', days=1, search='B')
        self.assertEqual(searched['cost_per_request_usd'], round(c[1], 8))
        self.assertEqual(searched['per_turn_avg_cost_usd'], round(c[1], 8))

        ranged = usage.query_summary('insights', 'A', range='session', days=1)
        self.assertEqual(ranged['cost_per_request_usd'], round(round(c[0] + c[2], 8) / 2, 8))
        self.assertEqual(ranged['cost_per_million_tokens_usd'], cost_per_million([0, 2]))
        self.assertEqual(ranged['per_turn_avg_cost_usd'], average_turn([0, 2]))

        two_days = usage.query_summary('insights', 'A', days=2)
        self.assertEqual(two_days['cost_per_request_usd'], round(round(sum(c), 8) / 4, 8))
        self.assertEqual(two_days['per_turn_avg_cost_usd'], average_turn([0, 1, 2, 3]))

        ranking = usage.query_summary('insights', 'A', group='models', days=1, show_cost=True)
        for key in ('cost_per_request_usd', 'cost_per_million_tokens_usd', 'per_turn_avg_cost_usd'):
            self.assertNotIn(key, ranking)
        hidden = usage.query_summary('insights', 'A', group='models', days=1, show_cost=False)
        for key in ('cost_per_request_usd', 'cost_per_million_tokens_usd', 'per_turn_avg_cost_usd'):
            self.assertNotIn(key, hidden)

    def test_overview_cost_averages_turn_cap_and_hidden_cost(self):
        start, _ = usage.local_day_bounds()
        model = 'deepseek-v4-flash'

        def row(index, turn):
            return (index, 'A', 'main', start, 10, 2, 1, 1, turn, model, 0, None, 'PRIVATE', 'PRIVATE')

        self.seed([row(i, f'turn-{i}') for i in range(1, 201)])
        report = usage.query_summary('insights', 'A', range='session', days=1)
        self.assertEqual(report['all_projects']['turns'], 200)
        estimate = usage._estimate_function()
        turn_cost = round(estimate(model, 10, 2, 1, 1), 8)
        self.assertEqual(report['per_turn_avg_cost_usd'], turn_cost)
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute(INSERT, row(201, 'turn-201'))
            writer.commit()
        report = usage.query_summary('insights', 'A', range='session', days=1)
        self.assertEqual(report['all_projects']['turns'], 201)
        self.assertIsNone(report['per_turn_avg_cost_usd'])
        self.assertIsNotNone(report['cost_per_request_usd'])
        self.assertIsNotNone(report['cost_per_million_tokens_usd'])
        with mock.patch.object(usage.token_pricing, 'lookup_full', side_effect=AssertionError('unexpected price lookup')):
            hidden = usage.query_summary('insights', 'A', range='session', days=1, show_cost=False)
            payload = json.dumps(hidden)
            self.assertNotIn('cost_', payload)
            self.assertNotIn('per_turn_', payload)
            for key in ('cost_per_request_usd', 'cost_per_million_tokens_usd', 'per_turn_avg_cost_usd'):
                self.assertNotIn(key, hidden)
            stripped = usage._without_cost({'cost_per_request_usd': 1, 'cost_per_million_tokens_usd': 2,
                                            'per_turn_avg_cost_usd': 3, 'keep': 4})
            self.assertEqual(stripped, {'keep': 4})

    def test_same_local_time_comparison_filters_midnight_missing_hours_and_zero(self):
        now = datetime(2026, 1, 1, 10, 30, 15, 250000)
        start, _ = usage.local_day_bounds(now)
        previous, _ = usage.local_day_bounds(now - timedelta(days=1))
        cutoff = int(now.timestamp() * 1000)
        yesterday_cutoff = int((now - timedelta(days=1)).timestamp() * 1000)
        self.seed([sample(index, 'A', stamp, 'DS') for index, stamp in enumerate(
            (previous - 1, previous, yesterday_cutoff, yesterday_cutoff + 1, start - 1,
             start, start + 3600000, cutoff, cutoff + 1, cutoff + 3600000), 1)] +
                  [sample(11, 'B', start, 'DS'), sample(12, 'A', previous, 'other')])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET input_tokens=0,output_tokens=0,'
                           'cache_read_tokens=0,cache_write_tokens=0 WHERE id=7')
            writer.commit()
        with mock.patch.object(usage, '_comparison_now', return_value=now):
            result = usage.query_summary('insights', 'A', range='session', days=1, models=['DS'], search='main')
            comparison = result['comparison']
            self.assertEqual((comparison['cutoff'], comparison['as_of_ms']), ('10:30:15', cutoff))
            self.assertEqual((comparison['today']['rows'], comparison['yesterday']['rows']), (3, 2))
            self.assertEqual(len(comparison['hours']), 24)
            hours = comparison['hours']
            self.assertEqual([row['state'] for row in hours], ['past'] * 10 + ['current'] + ['future'] * 13)
            self.assertEqual(hours[1]['today']['total_tokens'], 0)
            self.assertIsNone(hours[1]['yesterday'])
            self.assertIsNone(hours[2]['today'])
            self.assertEqual(hours[10]['today']['rows'], 1)
            self.assertEqual(hours[10]['yesterday']['rows'], 1)
            self.assertIsNone(hours[11]['today'])
            missing = usage.query_summary('insights', 'missing', range='session')['comparison']
            self.assertEqual((missing['today']['rows'], missing['yesterday']['rows']), (0, 0))
            self.assertIsNone(usage.query_summary('insights', 'A', start_date='2025-12-31',
                                                  end_date='2025-12-31')['comparison'])
        with mock.patch.object(usage, '_comparison_now', return_value=now.replace(hour=0, minute=0, second=0, microsecond=0)):
            midnight = usage.query_summary('insights', 'A', range='session', models=['DS'])['comparison']
            self.assertEqual((midnight['today']['rows'], midnight['yesterday']['rows']), (1, 1))
            self.assertEqual(midnight['hours'][0]['state'], 'current')
            self.assertTrue(all(item['state'] == 'future' for item in midnight['hours'][1:]))

    def test_comparison_bounds_follow_local_dst_midnights(self):
        for month, day, duration in [(3, 9, 23), (11, 2, 25)]:
            now = datetime(2026, month, day, 10, 30, tzinfo=ChangeZone())
            yesterday, start, cutoff = usage._comparison_bounds(now)
            self.assertEqual(start - yesterday, duration * 3600000)
            self.assertEqual(cutoff - start, 10 * 3600000 + 30 * 60000)

    def test_turn_timing_independent_measurements_exact_scope_and_no_inferred_ttft(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(1, 'A', start), sample(2, 'A', start + 1), sample(3, 'a', start + 2)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='SAME-TURN' WHERE id=1")
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'turn_id TEXT COLLATE NOCASE, role TEXT COLLATE NOCASE, created_at_ms INTEGER, '
                           'data_json TEXT, private_body TEXT)')

            def add(metrics, thinking=None, *, sid='A', tid='same-turn', role='assistant'):
                data = dict(usage=metrics, text='PRIVATE', tool_calls=[dict(duration_ms=97543, input='PRIVATE')],
                            thinking_duration_ms=thinking, first_text_delta_ms=1900, ttft_ms=90, duration_ms=95282)
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?,?,'PRIVATE')",
                               (sid, tid, role, start, json.dumps(data)))

            add(dict(output_tokens=40, decode_duration_ms=250, request_duration_ms=500), 0)
            add(dict(output_tokens=60, decode_duration_ms=1000, request_duration_ms=1200), 2000)
            add(dict(output_tokens=0, decode_duration_ms=80, request_duration_ms=240))
            add(dict(request_duration_ms=250), 100)
            add(dict(output_tokens=None, decode_duration_ms=0, request_duration_ms=0), False)
            add(dict(output_tokens='90', decode_duration_ms=120, request_duration_ms=20), -5)
            add(dict(output_tokens=1, decode_duration_ms=True, request_duration_ms=2**53), 2**53)
            add(dict(output_tokens=1, decode_duration_ms=-100, request_duration_ms='170'), 1.5)
            writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,'A','same-turn','assistant',?,?,'PRIVATE')",
                           (start, 'malformed'))
            for other in (dict(role='user'), dict(role='Assistant'), dict(role='tool'), dict(sid='a'),
                          dict(tid='other'), dict(tid='SAME-TURN')):
                add(dict(output_tokens=999, decode_duration_ms=1, request_duration_ms=15), 3, **other)
            writer.commit()
        before = self.db.read_bytes()
        with closing(usage.open_reader()) as con:
            sql = []
            con.set_trace_callback(sql.append)
            board = usage.summary(con, 'dashboard', 'A')
            turn = board['turn']
            self.assertEqual(turn['timing'], dict(assistant_rows=9, samples=2, output_tokens=100,
                                                 decode_ms=1250, average_tps=80, peak_tps=160,
                                                 total_decode_ms=1450, decode_samples=5,
                                                 request_ms=2190, request_samples=4, average_request_ms=547.5,
                                                 thinking_duration_ms=2100, thinking_samples=3))
            self.assertEqual((turn['decode_ms'], turn['speed_tps'], turn['peak_tps']), (1250, 80, 160))
            self.assertEqual(board['previous_turn']['timing']['assistant_rows'], 1)
            self.assertEqual(board['previous_turn']['timing']['thinking_duration_ms'], 3)
            self.assertEqual(board['previous_turn']['timing']['peak_tps'], 999000)
            self.assertEqual(sum("AND turn_id = 'same-turn' COLLATE BINARY AND role = 'assistant'" in q for q in sql), 1)
            for field in ('ttft', 'first_text', 'tool_calls', 'private_body', '$.text', '$.tool', 'PRIVATE'):
                self.assertNotIn(field, json.dumps(board) + str(sql))
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT data_json FROM local_runtime_message_rows')
            self.assertFalse(con.in_transaction)
        self.assertEqual(before, self.db.read_bytes())

    def test_turn_timing_without_any_speed_or_timestamps_keeps_direct_durations(self):
        self.seed([sample()])
        self.assertNotIn('timing', usage.query_summary('dashboard', 'A')['turn'])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_message_rows(session_id TEXT, turn_id TEXT, role TEXT, data_json TEXT)')
            self.assertNotIn('timing', usage.query_summary('dashboard', 'A')['turn'])
            body = dict(usage=dict(request_duration_ms=32, output_tokens=5), thinking_duration_ms=0)
            writer.execute("INSERT INTO local_runtime_message_rows VALUES('A','same-turn','assistant',?)", (json.dumps(body),))
            writer.commit()
            turn = usage.query_summary('dashboard', 'A')['turn']
            self.assertEqual(turn['timing'], dict(assistant_rows=1, request_ms=32, average_request_ms=32,
                                                request_samples=1, thinking_samples=1, thinking_duration_ms=0,
                                                total_decode_ms=None, decode_samples=0, samples=0,
                                                average_tps=None, peak_tps=None, output_tokens=None, decode_ms=None))
            self.assertIsNone(turn['speed_tps'])
            self.assertIsNone(turn['decode_ms'])
            self.assertNotIn('peak_tps', turn)
            writer.execute("UPDATE local_runtime_token_usage SET turn_id='invalid' || char(10)")
            writer.execute("UPDATE local_runtime_message_rows SET turn_id='invalid' || char(10)")
            writer.commit()
            self.assertNotIn('timing', usage.query_summary('dashboard', 'A')['turn'])

    def test_turn_timing_all_samples_and_unrounded_band_boundary(self):
        start, _ = usage.local_day_bounds()
        self.seed([sample(1, 'A', start)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, '
                           'turn_id TEXT, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            body = json.dumps(dict(usage=dict(output_tokens=4999, decode_duration_ms=25000)))
            writer.executemany("INSERT INTO local_runtime_message_rows VALUES(NULL,'A','same-turn','assistant',?,?)",
                               [(start, body)] * 150)
            writer.commit()
        board = usage.query_summary('dashboard', 'A')
        timing = board['turn']['timing']
        self.assertEqual((timing['assistant_rows'], timing['samples'], timing['decode_samples']), (150, 150, 150))
        self.assertEqual((timing['output_tokens'], timing['decode_ms']), (749850, 3750000))
        self.assertEqual(timing['average_tps'], 199.96)
        self.assertEqual(timing['peak_tps'], 199.96)
        self.assertEqual((timing['request_samples'], timing['thinking_samples']), (0, 0))
        for field in ('request_ms', 'average_request_ms', 'thinking_duration_ms'):
            self.assertIsNone(timing[field])
        self.assertEqual(len(board['performance']['history']), 16)

    def test_peak_and_sample_cost_require_unambiguous_matches_on_both_sides(self):
        start, _ = usage.local_day_bounds()
        model = 'deepseek-v4-flash'
        self.seed([sample(1, 'A', start, model, 0.25), sample(2, 'A', start, model, 0),
                   sample(3, 'a', start, model, 0.5)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('UPDATE local_runtime_token_usage SET output_tokens=60 WHERE id=2')
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT COLLATE NOCASE, '
                           'turn_id TEXT, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            def add_sample(output, elapsed):
                body = json.dumps({'usage': {'output_tokens': output, 'decode_duration_ms': elapsed}, 'text': 'PRIVATE'})
                writer.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,'A','same-turn','assistant',?,?)",
                               (start, body))
                writer.commit()
            add_sample(40, 100)
            add_sample(60, 1000)
            dashboard = usage.query_summary('dashboard', 'A')
            self.assertEqual(dashboard['turn']['peak_tps'], 400)
            self.assertEqual(dashboard['turn']['cost_usd'], 0.25)
            sample_details = usage.query_summary('speed', 'A')['performance']
            self.assertEqual(dashboard['performance'], sample_details)
            self.assertEqual(sample_details['cost_usd'], 0)
            self.assertEqual(sample_details['cost_est_usd'], usage.token_pricing.compute_group_cost(model, '', 200, 60, 60, 40))
            add_sample(60, 500)
            duplicate = usage.query_summary('speed', 'A')['performance']
            self.assertEqual(duplicate['model'], model)
            self.assertNotIn('cost_usd', duplicate)
            self.assertNotIn('cost_est_usd', duplicate)
            writer.execute(INSERT, sample(4, 'A', start, model, 0.75))
            add_sample(40, 250)
            ambiguous = usage.query_summary('speed', 'A')['performance']
            self.assertIsNone(ambiguous['model'])
            self.assertNotIn('cost_usd', ambiguous)
            self.assertNotIn('PRIVATE', str(ambiguous))

    def test_performance_uses_recent_weighted_window_and_exact_record_only(self):
        self.seed([sample(), sample(2, 'a', model='PRIVATE'), sample(3, model='PRIVATE')])
        with closing(sqlite3.connect(self.db)) as con:
            con.execute("UPDATE local_runtime_token_usage SET turn_id='SAME-TURN' WHERE id=3")
            con.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, '
                        'turn_id TEXT COLLATE NOCASE, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for index in range(20, 0, -1):
                payload = {'usage': {'output_tokens': 40, 'decode_duration_ms': index * 10,
                                     'request_duration_ms': index * 12}, 'text': 'PRIVATE'}
                con.execute("INSERT INTO local_runtime_message_rows VALUES(NULL,'A','same-turn','assistant',?,?)",
                            (index, json.dumps(payload)))
            con.commit()
            result = usage.query_summary('speed', 'A')
            self.assertEqual(result['sample_at_ms'], 20)
            self.assertEqual(result['speed_tps'], 200)
            self.assertEqual(result['performance'], dict(
                model='m1', output_tokens=40, decode_ms=200, duration_ms=240,
                average_tps=16 * 40000 / sum(range(50, 201, 10)),
                history=[40000 / ms for ms in range(50, 201, 10)]))
            self.assertEqual(usage.query_summary('dashboard', 'A')['performance'], result['performance'])
            self.assertNotIn('PRIVATE', str(result))
            con.execute(INSERT, sample(4, model='ambiguous'))
            con.execute("UPDATE local_runtime_message_rows SET data_json=json_set(data_json, "
                        "'$.usage.request_duration_ms', 1)")
            con.commit()
            result = usage.query_summary('speed', 'A')['performance']
            self.assertIsNone(result['duration_ms'])
            self.assertIsNone(result['model'])

    def test_missing_schema_corrupt_empty_and_busy_are_distinct(self):
        with self.assertRaises(FileNotFoundError):
            usage.query_summary("session", "A")
        self.assertEqual(zusage.minimax_snapshot("A")["error"], "missing_database")
        self.assertFalse(self.db.exists())
        self.db.write_bytes(b"not a database" * 100)
        self.assertEqual(zusage.minimax_snapshot("A")["error"], "corrupt_database")
        self.db.unlink()
        self.seed(ddl=CORE.replace("cache_write_tokens", "other"))
        with self.assertRaises(usage.SchemaError) as caught:
            usage.query_summary("session", "A")
        self.assertEqual(caught.exception.info["missing"], ["cache_write_tokens"])
        self.assertEqual(zusage.minimax_snapshot("A")["error"], "unsupported_schema")
        self.db.unlink()
        self.seed()
        self.assertEqual(usage.query_summary("session", "A")["rows"], 0)
        self.assertEqual(usage.query_summary("models", "A"), {"models": []})
        self.assertIn("empty", zusage.describe_host({"host": "minimax"}))
        with closing(sqlite3.connect(self.db)) as lock:
            lock.execute("BEGIN EXCLUSIVE")
            self.assertEqual(zusage.minimax_snapshot("A")["error"], "busy")
            with self.assertRaises(sqlite3.OperationalError) as caught:
                usage.query_summary("today", "A")
            self.assertEqual(usage.error_code(caught.exception), "busy")

    def test_all_readers_are_strict_and_private_columns_refused(self):
        self.seed([sample()])
        before = self.db.read_bytes()
        self.db.chmod(stat.S_IREAD)
        try:
            for factory in (usage.open_reader, lambda: zusage.connect("mcode"),
                            lambda: zusage.open_registered("minimax"),
                            zusage._BUILTIN_ADAPTERS["minimax"]["strict_reader"]):
                with closing(factory()) as reader:
                    self.assertEqual(reader.execute("PRAGMA query_only").fetchone()[0], 1)
                    self.assertLessEqual(reader.execute("PRAGMA busy_timeout").fetchone()[0], 250)
                    self.assertEqual(usage.summary(reader, "session", "A")["rows"], 1)
                    self.assertEqual(reader.execute("SELECT COUNT(*) FROM local_runtime_token_usage").fetchone()[0], 1)
                    for statement in ("DELETE FROM local_runtime_token_usage", "SELECT * FROM private_data",
                                      "SELECT COUNT(*) FROM private_data",
                                      "SELECT raw FROM local_runtime_token_usage", "SELECT future FROM local_runtime_token_usage"):
                        with self.assertRaises(sqlite3.Error):
                            reader.execute(statement)
        finally:
            self.db.chmod(stat.S_IREAD | stat.S_IWRITE)
        self.assertEqual(before, self.db.read_bytes())
        with mock.patch.object(Path, "stat", side_effect=PermissionError("PRIVATE")):
            with self.assertRaises(PermissionError) as caught:
                usage.query_summary("session", "A")
            self.assertNotIn("PRIVATE", str(caught.exception))
            self.assertEqual(usage.error_code(caught.exception), "permission_denied")

    def test_active_wal_is_read_and_missing_session_never_guessed(self):
        self.seed()
        with closing(sqlite3.connect(self.db)) as writer:
            self.assertEqual(writer.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
            writer.execute(INSERT, sample())
            writer.commit()
            self.assertTrue(Path(str(self.db) + "-wal").exists())
            self.assertEqual(usage.query_summary("session", "A")["rows"], 1)
            self.assertEqual(zusage.minimax_snapshot("A")["session"]["rows"], 1)
        self.assertEqual(zusage.minimax_snapshot("")["error"], "session_id_required")
        for scope in ("session", "models", "dashboard", "speed"):
            with self.assertRaises(ValueError):
                usage.query_summary(scope, "")
        self.assertEqual(zusage.minimax_snapshot("A,B")["error"], "unsupported")
        self.assertEqual(zusage.minimax_snapshot("A", {"remote": "other"})["error"], "unsupported")

    def test_mcp_compatibility_does_not_change_default_host(self):
        self.seed([sample(), sample(2, "B")])
        self.assertEqual(usage_mcp.TOOLS[0]["inputSchema"]["properties"]["host"]["enum"],
                         ["zcode", "workbuddy", "minimax"])
        self.assertIn("input_tokens=100", usage_mcp.tool_token_usage("session:A", "mcode"))
        self.assertNotIn("input_tokens=", usage_mcp.tool_token_usage("current", "minimax"))
        self.assertIn("unsupported", usage_mcp.tool_token_usage("workspace:path", "minimax"))
        self.assertEqual(zusage.resolve_host(), "zcode")
        with mock.patch.object(zusage, "_minimax_usage", None):
            self.assertEqual(zusage.resolve_host(), "zcode")
            self.assertFalse(any(zusage.host_caps("minimax").values()))
            self.assertEqual(zusage.adapter_capabilities("minimax")["data_read"], "unsupported")
            self.assertEqual(zusage.minimax_snapshot("A")["error"], "unsupported")
            with self.assertRaisesRegex(RuntimeError, "unsupported"):
                zusage.connect("minimax")
            code, output = self.cli("usage-v1", "--host", "minimax")
            self.assertEqual(code, 2)
            self.assertEqual(json.loads(output)["error"]["code"], "UNSUPPORTED")

    def test_serve_snapshot_and_unsupported_commands_do_not_touch_old_paths(self):
        self.seed([sample(), sample(2, "B"), sample(3, "B")])
        os.environ["ZUSAGE_HOST"] = "mcode"
        pricing = mock.Mock()
        with mock.patch.object(zusage, "_pricing", pricing), mock.patch.object(
                sys, "stdin", io.StringIO('A\n{"sids":["B"]}\n\n')):
            status, output = self.cli("serve")
            self.assertEqual(status, 0)
            first, second, empty = [json.loads(line) for line in output.splitlines()]
            self.assertEqual(first["session"]["rows"], 1)
            self.assertEqual(second["session"]["rows"], 2)
            self.assertEqual(first["today_scope"], "all_local_sessions")
            self.assertEqual(empty["error"], "session_id_required")
            self.assertEqual(zusage.snapshot("B")["host"], "minimax")
            self.assertEqual(pricing.mock_calls, [])
        for command, argument, key in (("sessions", "2", "sessions"), ("days", "7", "days"),
                                       ("models", "30", "models"), ("workspace", "9", "project")):
            status, output = self.cli(command, argument)
            self.assertEqual(status, 0, output)
            result = json.loads(output)
            self.assertIn(key, result)
            if command == "sessions":
                self.assertEqual(sum(item["rows"] for item in result["sessions"]), 3)
            if command == "workspace":
                self.assertEqual(result["project_id"], "9")
        for command in ("session-stats", "watch", "tool-usage", "pet-events", "export",
                        "quota-usage", "usage-detail", "session-browser", "insights"):
            status, output = self.cli(command)
            self.assertEqual(status, 2)
            self.assertEqual(json.loads(output)["error"]["code"], "UNSUPPORTED")
        status, output = self.cli("perf", "caps")
        self.assertEqual(status, 2)
        self.assertEqual(json.loads(output)["error"]["code"], "UNSUPPORTED")


    def test_project_name_cleaning_bounds_and_priority_across_outputs(self):
        for raw, expected in [
            ('  Alpha  ', 'Alpha'), ('C:' + chr(92) + 'work' + chr(92) + 'Beta' + chr(92), 'Beta'), ('/x/Y/', 'Y'),
            ('..', None), ('.', None), ('C:', None), ('C:/', None), ('  ', None), ('', None),
            ('bad\x00name', None), ('bad\x01name', None), ('a\tb', None), ('=cmd', '=cmd'),
            ('项目😀', '项目😀'),
        ]:
            self.assertEqual(usage.clean_project_name(raw), expected, repr(raw))
        cleaned = usage.clean_project_name('x' * 200)
        self.assertEqual(len(cleaned), usage.PROJECT_NAME_LIMIT)
        self.assertTrue(cleaned.endswith('…'))

        today, _ = usage.local_day_bounds()
        sessions = [(f'S{i}', p, 1 if i == 7 else 0, pd, wd) for i, p, pd, wd in [
            (1, 1, None, r'C:\work\Wrong'),
            (2, 2, None, None), (3, 3, None, None), (4, 4, r'C:\work\Delta', None),
            (5, 5, None, None), (6, 6, 'bad\x03dir', r'C:\work\Echo'),
            (7, 7, None, None), (8, 8, None, r'D:\work\Foxtrot'),
            (9, 4, r'C:\work\Delta', None), (10, 4, r'C:\work\Other', None),
            (11, 9, r'C:\work\Yankee', r'C:\work\Zulu'),
            (12, 9, r'C:\work\Xray', r'C:\work\Zulu'),
            (13, 10, None, None), (14, 11, None, None),
            (15, 12, None, None),
        ]]
        self.seed([sample(i, sid, today + i, f'model{i}') for i, (sid, *_rest) in enumerate(sessions, 1)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER, '
                           'is_default_workspace INTEGER DEFAULT 0, project_workspace_dir TEXT, workspace_dir TEXT, '
                           "record_json TEXT DEFAULT 'PRIVATE')")
            writer.executemany('INSERT INTO local_runtime_sessions VALUES(?,?,?,?,?,?)',
                               [(*row, 'PRIVATE') for row in sessions])
            writer.execute('CREATE TABLE local_runtime_projects(project_id INTEGER, display_name TEXT, '
                           'workspace_dir TEXT, secret TEXT)')
            writer.executemany('INSERT INTO local_runtime_projects VALUES(?,?,?,?)', [
                (1, 'Alpha', r'C:\work\Wrong', 'PRIVATE'),
                (2, '   ', 'C:' + chr(92) + 'work' + chr(92) + 'Beta' + chr(92), 'PRIVATE'),
                (3, 'C:' + chr(92) + 'work' + chr(92) + 'Gamma' + chr(92), r'C:\other', 'PRIVATE'),
                (4, '..', '..', 'PRIVATE'), (5, '=cmd', 'x', 'PRIVATE'),
                (6, 'bad\x01name', 'bad\x02path', 'PRIVATE'),
                (7, 'Default', r'C:\default', 'PRIVATE'),
                (10, 'L' * 120, 'long', 'PRIVATE'),
                (12, '  项目😀  ', 'emoji', 'PRIVATE'),
            ])
            writer.commit()
        before = self.db.read_bytes()
        with closing(usage.open_reader()) as con:
            board = usage.query_summary('dashboard', 'S1')
            self.assertEqual(board['project']['project_name'], 'Alpha')
            self.assertNotIn('C:', json.dumps(board, ensure_ascii=False))
            self.assertNotIn('PRIVATE', json.dumps(board, ensure_ascii=False))
            hover = {}
            usage.query_summary('dashboard', 'S1', hover_models=hover)
            comparison = {row['project_id']: row['project_name'] for row in hover['project_comparison']['rows']}
            expected = {'1': 'Alpha', '2': 'Beta', '3': 'Gamma', '4': 'Delta', '5': '=cmd',
                        '6': 'Echo', '8': 'Foxtrot', '9': 'Xray', '10': 'L' * 79 + '…',
                        '11': None, '12': '项目😀'}
            self.assertEqual(comparison, expected)
            report = usage.insights(con, 'S1', days=1)
            project_rows = {row['project_id']: row['project_name'] for row in report['projects']}
            self.assertIsNone(project_rows.pop(None))
            self.assertEqual(project_rows, expected)
            records = {row['session_id']: row['project_name'] for row in report['records']}
            self.assertEqual((records['S1'], records['S6'], records['S7'], records['S8'], records['S11'], records['S14']),
                             ('Alpha', 'Echo', None, 'Foxtrot', 'Xray', None))
            ranked = usage.ranking(con, 'S1', group='projects', days=1)
            ranked_rows = {row['project_id']: row['project_name'] for row in ranked['items']}
            self.assertIsNone(ranked_rows.pop(None))
            self.assertEqual(ranked_rows, expected)
            sortable = [value if value is not None else key for key, value in expected.items()]
            sorted_names = sorted(sortable, key=str.casefold)
            label = lambda row: row['project_name'] if row['project_name'] is not None else row['project_id']
            asc = usage.ranking(con, 'S1', group='projects', sort='name', direction='asc', days=1, limit=3)
            all_asc = usage.ranking(con, 'S1', group='projects', sort='name', direction='asc', days=1)['items']
            self.assertEqual([label(row) for row in all_asc], sorted_names + [None])
            self.assertEqual(asc['total'], len(expected) + 1)
            self.assertEqual([label(row) for row in asc['items']], sorted_names[:3])
            second = usage.ranking(con, 'S1', group='projects', sort='name', direction='asc', days=1, limit=3,
                                   offset=3, snapshot=asc['snapshot'])
            self.assertEqual([label(row) for row in second['items']], sorted_names[3:6])
            self.assertEqual(second['total'], asc['total'])
            desc = usage.ranking(con, 'S1', group='projects', sort='name', direction='desc', days=1)
            self.assertEqual([label(row) for row in desc['items']], sorted(sorted_names, key=str.casefold, reverse=True) + [None])
            self.assertEqual(usage.history(con, 'workspace:1')['project_name'], 'Alpha')
            record_rank = usage.ranking(con, 'S1', group='records', days=1, limit=50)
            self.assertEqual({row['session_id']: row['project_name'] for row in record_rank['items']}, records)
            self.assertFalse(con.in_transaction)
            self.assertEqual(con.execute('PRAGMA query_only').fetchone()[0], 1)
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT record_json FROM local_runtime_sessions')
            with self.assertRaises(sqlite3.Error):
                con.execute('SELECT secret FROM local_runtime_projects')
        self.assertEqual(usage._history_authorize(sqlite3.SQLITE_READ, 'local_runtime_projects', 'display_name', 'main', None),
                         sqlite3.SQLITE_OK)
        self.assertEqual(usage._history_authorize(sqlite3.SQLITE_READ, 'local_runtime_projects', 'secret', 'main', None),
                         sqlite3.SQLITE_DENY)
        self.assertEqual(usage._history_authorize(sqlite3.SQLITE_READ, 'local_runtime_sessions', 'project_workspace_dir', 'main', None),
                         sqlite3.SQLITE_OK)
        self.assertEqual(usage._history_authorize(sqlite3.SQLITE_READ, 'local_runtime_sessions', 'record_json', 'main', None),
                         sqlite3.SQLITE_DENY)
        self.assertEqual(before, self.db.read_bytes())


    def test_project_names_gracefully_degrade_on_old_schemas(self):
        today, _ = usage.local_day_bounds()
        self.seed([sample(1, 'S1', today), sample(2, 'S1', today + 1)])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.execute("INSERT INTO local_runtime_sessions VALUES('S1', 1)")
            writer.commit()

        def assert_name(expected):
            before = self.db.read_bytes()
            with closing(usage.open_reader()) as con:
                hover = {}
                board = usage.query_summary('dashboard', 'S1', hover_models=hover)
                self.assertEqual(board['project']['project_name'], expected)
                self.assertEqual({row['project_id']: row['project_name']
                                  for row in hover['project_comparison']['rows']}, {'1': expected})
                report = usage.insights(con, 'S1', days=1)
                self.assertEqual({row['project_id']: row['project_name'] for row in report['projects']},
                                 {'1': expected})
                records = usage.ranking(con, 'S1', group='records', days=1)
                self.assertEqual({row['project_id']: row['project_name'] for row in records['items']},
                                 {'1': expected})
                ranked = usage.ranking(con, 'S1', group='projects', sort='name', days=1)
                self.assertEqual({row['project_id']: row['project_name'] for row in ranked['items']},
                                 {'1': expected})
                payload = json.dumps([board, hover, report, records, ranked], ensure_ascii=False)
                self.assertNotIn('PRIVATE', payload)
                self.assertNotIn('C:', payload)
                self.assertNotIn('D:', payload)
            self.assertEqual(before, self.db.read_bytes())

        assert_name(None)
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('ALTER TABLE local_runtime_sessions ADD COLUMN workspace_dir TEXT')
            writer.execute("UPDATE local_runtime_sessions SET workspace_dir = ? WHERE session_id = 'S1'",
                           ('C:' + chr(92) + 'legacy' + chr(92) + 'Fallback' + chr(92),))
            writer.commit()
        assert_name('Fallback')
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_projects(project_id INTEGER, workspace_dir TEXT)')
            writer.execute('INSERT INTO local_runtime_projects VALUES(1, ?)',
                           ('D:' + chr(92) + 'proj' + chr(92) + 'FromProject',))
            writer.commit()
        assert_name('FromProject')
        self.assertEqual(usage.clean_project_name(None), None)



    def test_project_name_search_matches_display_paths_filters_rankings_and_performance(self):
        fixed = datetime.now()
        today, _ = usage.local_day_bounds(fixed)
        old = today - 1000
        records = [
            (1, 'S1', 'main', today + 10, 100, 40, 60, 40, 'T-ALPHA', 'model-a', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (2, 'S1', 'main', today + 20, 100, 40, 60, 40, 'T-ALPHA2', 'model-b', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (3, 'S2', 'main', today + 30, 100, 40, 60, 40, 'T-BETA', 'model-a', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (4, 'S3', 'main', today + 40, 100, 40, 60, 40, 'T-GAMMA', 'model-b', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (5, 'S4', 'main', today + 50, 100, 40, 60, 40, 'T-DELTA', 'model-c', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (6, 'S5', 'main', today + 60, 100, 40, 60, 40, 'T-LONG', 'model-a', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (7, 'S6', 'main', today + 70, 100, 40, 60, 40, 'T-NONE', 'model-b', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (8, 'S0', '专用代理', today + 80, 100, 40, 60, 40, 'T-ZERO', 'model-c', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (9, 'SX', 'main', today + 90, 100, 40, 60, 40, 'T-UNOWNED', 'model-c', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (10, 'S7', 'main', today + 100, 100, 40, 60, 40, 'T-LITERAL', 'model-a', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (11, 'S1', 'main', old, 100, 40, 60, 40, 'T-OLD', 'model-a', 6, 0.125, 'PRIVATE', 'PRIVATE'),
            (13, 'SC', 'main', today + 110, 100, 40, 60, 40, 'T-CHILD', 'model-a', 6, 0.125, 'PRIVATE', 'PRIVATE'),
        ]
        self.seed(records)
        long_name = '长项目' + 'x' * 100
        cleaned_long = usage.clean_project_name(long_name)
        sessions = [
            ('S1', 1, 0, None, None, None, 3), ('S2', 2, 0, None, None, None, 3),
            ('S3', 3, 0, 'C:' + chr(92) + 'work' + chr(92) + 'Gamma Folder', None, None, 3),
            ('S4', 4, 0, None, 'D:' + chr(92) + 'work' + chr(92) + 'Delta', None, 3),
            ('S5', 5, 0, None, None, None, 3), ('S6', 6, 0, None, None, None, 3),
            ('S7', 7, 0, None, None, None, 3), ('S0', 0, 0, None, None, None, 3),
            ('SC', 1, 0, None, None, 'S1', 3),
        ]
        projects = [
            (1, 'Alpha项目😀', 'C:' + chr(92) + 'wrong' + chr(92) + 'Ignored', 'PRIVATE'),
            (1, 'Zzz', 'x', 'PRIVATE'),
            (2, '   ', 'C:' + chr(92) + 'work' + chr(92) + 'BetaDir' + chr(92), 'PRIVATE'),
            (3, '..', '..', 'PRIVATE'),
            (5, long_name, 'x', 'PRIVATE'),
            (6, 'bad\x01name', 'C:', 'PRIVATE'),
            (7, "100%_O'Brien--", 'x', 'PRIVATE'),
            (0, 'ZeroName', 'C:' + chr(92) + 'zero', 'PRIVATE'),
        ]
        durations = {1: 500, 2: 1000, 3: 250, 4: 400, 5: 300, 6: 600, 7: 450, 8: 350,
                     9: 550, 10: 650, 11: 1000, 13: 2000}
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER, '
                           'is_default_workspace INTEGER DEFAULT 0, project_workspace_dir TEXT, workspace_dir TEXT, '
                           "parent_session_id TEXT, columnar_version INTEGER DEFAULT 3, record_json TEXT DEFAULT 'PRIVATE')")
            writer.executemany('INSERT INTO local_runtime_sessions VALUES(?,?,?,?,?,?,?,?)',
                               [(*row, 'PRIVATE') for row in sessions])
            writer.execute('CREATE TABLE local_runtime_projects(project_id INTEGER, display_name TEXT, '
                           'workspace_dir TEXT, secret TEXT)')
            writer.executemany('INSERT INTO local_runtime_projects VALUES(?,?,?,?)', projects)
            writer.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, '
                           'turn_id TEXT, role TEXT, created_at_ms INTEGER, data_json TEXT)')
            for index, sid, _, stamp, _, _, _, _, turn, *_rest in records:
                body = dict(usage=dict(output_tokens=40, decode_duration_ms=durations[index],
                                       request_duration_ms=700), text='PRIVATE')
                writer.execute('INSERT INTO local_runtime_message_rows VALUES(NULL,?,?,?,?,?)',
                               (sid, turn, 'assistant', stamp, json.dumps(body)))
            writer.commit()
        before = self.db.read_bytes()
        with mock.patch.object(usage, '_comparison_now', return_value=fixed):
            with closing(usage.open_reader()) as con, \
                    mock.patch.object(usage.token_pricing, 'start_refresh') as refresh:
                def rows(result, key='records'):
                    return [item.get('id') for item in result[key]]
                # Display name, workspace_dir basename, session fallbacks, case/partial, CJK, emoji, truncation.
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='alpha项目')), [13, 2, 1])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='ALPHA')), [13, 2, 1])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='😀')), [13, 2, 1])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='betadir')), [3])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='BETAD')), [3])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='gamma folder')), [4])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='DELTA')), [5])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='长项目')), [6])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search=cleaned_long[-1])), [6])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='Zzz')), [])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='bad')), [])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='ZeroName')), [])
                # Literal matching: wildcard, underscore, quote, comment-like text never become SQL syntax.
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='100%')), [10])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search="o'brien")), [10])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='--')), [10])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='_%')), [])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search="' OR 1=1")), [])
                # Legacy search targets remain intact.
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='model-c')), [9, 8, 5])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='T-GAMMA')), [4])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='专用代理')), [8])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='S3')), [4])
                # Pagination, date, model and exact scope combinations.
                first = usage.insights(con, 'S1', days=1, search='alpha', limit=2)
                self.assertEqual(rows(first), [13, 2])
                self.assertTrue(first['has_more'])
                self.assertEqual(first['next_cursor'], [today + 20, 2])
                self.assertEqual(first['all_projects']['rows'], 3)
                second = usage.insights(con, 'S1', days=1, search='alpha', limit=2, after=first['next_cursor'])
                self.assertEqual(rows(second), [1])
                self.assertFalse(second['has_more'])
                self.assertIsNone(second['next_cursor'])
                self.assertEqual(second['all_projects']['rows'], 3)
                self.assertEqual(rows(usage.insights(con, 'S1', days=2, search='alpha')), [13, 2, 1, 11])
                self.assertEqual(usage.insights(con, 'S1', days=2, search='alpha')['all_projects']['rows'], 4)
                model_a = usage.insights(con, 'S1', days=1, search='alpha', models=['model-a'])
                self.assertEqual(rows(model_a), [13, 1])
                self.assertEqual(model_a['all_projects']['rows'], 2)
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='alpha', project_id='1')), [13, 2, 1])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='alpha', project_id='2')), [])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='alpha', session_exact='S1')), [2, 1])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='alpha', session_exact='SC')), [13])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='alpha', turn_exact='T-ALPHA')), [1])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, search='alpha', main_only=True)), [2, 1])
                self.assertEqual(rows(usage.insights(con, 'S2', days=1, range='session', search='alpha')), [])
                self.assertEqual(rows(usage.insights(con, 'S1', days=1, range='session', search='alpha')), [2, 1])
                # Performance samples follow the same project-name search and filters.
                perf = usage.insights(con, 'S1', days=1, search='alpha')['performance']
                self.assertEqual(perf['samples'], 3)
                self.assertEqual(perf['history'], [80, 40, 20])
                self.assertAlmostEqual(perf['average_tps'], 120000 / 3500)
                self.assertEqual(usage.insights(con, 'S1', days=1, search='alpha', models=['model-a'])['performance']['history'], [80, 20])
                self.assertEqual(usage.insights(con, 'S1', days=1, search='alpha', main_only=True)['performance']['history'], [80, 40])
                self.assertEqual(usage.insights(con, 'S1', days=2, search='alpha')['performance']['history'], [40, 80, 40, 20])
                self.assertIsNone(usage.insights(con, 'S1', days=1, search='alpha', project_id='2')['performance'])
                # Ranking groups and snapshot/offset/limit all use the same filtered where clause.
                record_rank = usage.ranking(con, 'S1', group='records', days=1, search='alpha', limit=2)
                self.assertEqual(record_rank['total'], 3)
                self.assertEqual(rows(record_rank, 'items'), [13, 2])
                self.assertTrue(record_rank['has_more'])
                offset_rank = usage.ranking(con, 'S1', group='records', days=1, search='alpha', limit=2,
                                            offset=2, snapshot=record_rank['snapshot'])
                self.assertEqual(rows(offset_rank, 'items'), [1])
                self.assertEqual(offset_rank['total'], 3)
                self.assertFalse(offset_rank['has_more'])
                project_rank = usage.ranking(con, 'S1', group='projects', days=1, search='alpha', limit=2)
                self.assertEqual(project_rank['total'], 1)
                self.assertEqual([item['project_id'] for item in project_rank['items']], ['1'])
                model_rank = usage.ranking(con, 'S1', group='models', days=1, search='alpha', limit=1)
                self.assertEqual(model_rank['total'], 2)
                self.assertEqual(model_rank['items'][0]['model'], 'model-a')
                session_rank = usage.ranking(con, 'S1', group='sessions', days=1, search='alpha', limit=1)
                self.assertEqual(session_rank['total'], 2)
                self.assertEqual(session_rank['items'][0]['session_id'], 'S1')
                cost_rank = usage.ranking(con, 'S1', group='cost', days=1, search='alpha')
                self.assertEqual(cost_rank['total'], 2)
                self.assertEqual({item['model'] for item in cost_rank['items']}, {'model-a', 'model-b'})
                self.assertEqual(cost_rank['totals']['rows'], 3)
                with usage._report_snapshot(con):
                    self.assertEqual(usage._search_project_ids(con, 'alpha项目'), ['1'])
                    self.assertEqual(usage._search_project_ids(con, '100%'), ['7'])
                    self.assertEqual(usage._search_project_ids(con, "' OR 1=1"), [])
                payload = json.dumps([first, second, record_rank, project_rank, model_rank, session_rank, cost_rank,
                                      perf], ensure_ascii=False)
                for forbidden in ('PRIVATE', 'C:', 'D:'):
                    self.assertNotIn(forbidden, payload)
                self.assertEqual(con.execute('PRAGMA query_only').fetchone()[0], 1)
                with self.assertRaises(sqlite3.Error):
                    con.execute('SELECT record_json FROM local_runtime_sessions')
                with self.assertRaises(sqlite3.Error):
                    con.execute('SELECT secret FROM local_runtime_projects')
                with self.assertRaises(sqlite3.Error):
                    con.execute('SELECT raw FROM local_runtime_token_usage')
                self.assertFalse(con.in_transaction)
                refresh.assert_not_called()
        self.assertEqual(before, self.db.read_bytes())

    def test_project_name_search_degrades_without_name_metadata_tables(self):
        today, _ = usage.local_day_bounds()
        self.seed([sample(1, 'A', today, 'm1'), sample(2, 'B', today, 'm2')])
        before = self.db.read_bytes()
        with closing(usage.open_reader()) as con:
            self.assertEqual([row['id'] for row in usage.insights(con, 'A', days=1, search='m1')['records']], [1])
            self.assertEqual(usage.insights(con, 'A', days=1, search='ProjectName')['records'], [])
            self.assertEqual(usage.ranking(con, 'A', group='records', days=1, search='m2')['total'], 1)
            self.assertEqual(con.execute('PRAGMA query_only').fetchone()[0], 1)
        self.assertEqual(before, self.db.read_bytes())
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES (?,?)', [('A', 1), ('B', 2)])
            writer.execute('CREATE TABLE local_runtime_projects(project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_projects VALUES (?)', [(1,), (2,)])
            writer.commit()
        before = self.db.read_bytes()
        with closing(usage.open_reader()) as con:
            self.assertEqual(usage.insights(con, 'A', days=1, search='Alpha')['records'], [])
            self.assertEqual([row['id'] for row in usage.insights(con, 'A', days=1, search='m2')['records']], [2])
            self.assertEqual([row['id'] for row in usage.insights(con, 'A', days=1, search='1')['records']], [1])
        self.assertEqual(before, self.db.read_bytes())

    def test_project_name_search_batches_large_project_id_matches(self):
        today, _ = usage.local_day_bounds()
        count = 1205
        rows = [(index, f'S{index}', 'main', today + index, 100, 40, 60, 40, f'T{index}', 'm1', 6, 0.125,
                 'PRIVATE', 'PRIVATE') for index in range(1, count + 1)]
        self.seed(rows)
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute('CREATE TABLE local_runtime_sessions(session_id TEXT, project_id INTEGER)')
            writer.executemany('INSERT INTO local_runtime_sessions VALUES (?,?)',
                               [(f'S{index}', index) for index in range(1, count + 1)])
            writer.execute('CREATE TABLE local_runtime_projects(project_id INTEGER, display_name TEXT)')
            writer.executemany('INSERT INTO local_runtime_projects VALUES (?,?)',
                               [(index, f'Batch Project {index}') for index in range(1, count + 1)])
            writer.commit()
        before = self.db.read_bytes()
        with closing(usage.open_reader()) as con:
            report = usage.insights(con, 'S1', days=1, search='batch project', limit=3)
            self.assertEqual(report['all_projects']['rows'], count)
            self.assertEqual(len(report['records']), 3)
            self.assertTrue(report['has_more'])
            self.assertIsNotNone(report['next_cursor'])
            ranking = usage.ranking(con, 'S1', group='records', days=1, search='batch project', limit=3)
            self.assertEqual(ranking['total'], count)
            self.assertEqual(len(ranking['items']), 3)
            self.assertTrue(ranking['has_more'])
            projects = usage.ranking(con, 'S1', group='projects', days=1, search='batch project', limit=2)
            self.assertEqual(projects['total'], count)
            self.assertEqual(len(projects['items']), 2)
            self.assertEqual(con.execute('PRAGMA query_only').fetchone()[0], 1)
        self.assertEqual(before, self.db.read_bytes())



if __name__ == "__main__":
    unittest.main()
