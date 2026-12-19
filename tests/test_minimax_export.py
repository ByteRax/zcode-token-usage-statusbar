"""End-to-end bulk exports against isolated MiniMax accounting data."""
import csv
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from datetime import datetime


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'export_minimax.py'


class ExportTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.db = self.base / '隔离 #1.sqlite'
        self.start = int(datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)
        self.env = {k: os.environ[k] for k in ('PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'ELECTRON_RUN_AS_NODE') if k in os.environ}
        self.env.update(PYTHONUTF8='1', USERPROFILE=str(self.base), HOME=str(self.base),
                        ZUSAGE_MINIMAX_DB=str(self.base / 'unused.sqlite'), ZUSAGE_MINIMAX_CN_KEY='NEVER-EXPORT')
        with closing(sqlite3.connect(self.db)) as con:
            con.execute('CREATE TABLE local_runtime_token_usage(id INTEGER PRIMARY KEY,session_id TEXT,agent_name TEXT,'
                        'ts INTEGER,input_tokens INTEGER,output_tokens INTEGER,cache_read_tokens INTEGER,'
                        'cache_write_tokens INTEGER,turn_id TEXT,model TEXT,reasoning_tokens INTEGER,cost_usd REAL,raw TEXT)')
            con.execute('CREATE TABLE local_runtime_sessions(session_id TEXT,project_id INTEGER,is_default_workspace INTEGER DEFAULT 0)')
            con.executemany('INSERT INTO local_runtime_sessions(session_id,project_id) VALUES (?,?)', [('会话%d' % i, i+1) for i in range(30)])
            con.execute('CREATE TABLE secret(body TEXT)')
            con.execute("INSERT INTO secret VALUES ('NEVER-EXPORT')")
            con.commit()

    def seed(self, names):
        with closing(sqlite3.connect(self.db)) as con:
            con.executemany('INSERT INTO local_runtime_token_usage VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                            [(i, '会话%d' % (i % 30), 'agent%d' % (i % 27), self.start + i,
                              i, 5, 0, 0, '轮次%d' % i, model, None, 0 if i == 1 else 0.125, 'NEVER-EXPORT')
                             for i, model in enumerate(names, 1)])
            con.commit()

    def run_export(self, filename, *extra, ok=True):
        before = self.db.read_bytes()
        run = subprocess.run([sys.executable, '-B', str(SCRIPT), '--database', str(self.db), '--output', filename, *extra],
                             cwd=self.base, capture_output=True, env=self.env, timeout=45,
                             creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        self.assertEqual(run.returncode == 0, ok, (run.stdout[:240], run.stderr[:520]))
        self.assertEqual(before, self.db.read_bytes())
        self.assertNotIn(b'NEVER-EXPORT', run.stdout + run.stderr)
        if not ok:
            return
        blob = (self.base / filename).read_bytes()
        self.assertNotIn(b'NEVER-EXPORT', blob)
        return json.loads(run.stdout), blob

    def test_cli_agent_and_turn_exact_filter_use_verified_routes_not_names(self):
        self.seed(['m'] * 32)
        with closing(sqlite3.connect(self.db)) as con:
            con.execute('ALTER TABLE local_runtime_sessions ADD COLUMN parent_session_id TEXT')
            con.execute('ALTER TABLE local_runtime_sessions ADD COLUMN columnar_version INTEGER DEFAULT 3')
            con.execute("UPDATE local_runtime_sessions SET parent_session_id='会话0' WHERE session_id IN ('会话1','会话10')")
            con.execute("UPDATE local_runtime_token_usage SET agent_name='same-name'")
            con.commit()
        child = ('--session-exact','会话0','--agent-exact','会话1')
        _, payload = self.run_export('task.json', *child, '--turn-exact','轮次1', '--hide-cost')
        report = json.loads(payload)
        self.assertEqual(report['selection']['count'], 1)
        self.assertEqual(report['selection']['agentExact'], '会话1')
        self.assertEqual(report['selection']['turnExact'], '轮次1')
        self.assertNotIn('会话10', payload.decode('utf-8'))
        _, series = self.run_export('child.csv', *child)
        rows = list(csv.reader(io.StringIO(series.decode('utf-8-sig'))))
        self.assertEqual(len(rows), 3)
        self.assertNotIn('会话10', series.decode('utf-8-sig'))
        _, root = self.run_export('root.json', '--session-exact','会话0','--main-only')
        self.assertEqual(json.loads(root)['selection']['count'], 1)
        self.assertTrue(json.loads(root)['selection']['mainOnly'])
        self.run_export('mixed.json', *child, '--main-only', ok=False)

    def test_cli_5001_records_are_sorted_before_the_5000_row_cutoff(self):
        self.seed(['原生模型%d' % (i % 35) for i in range(5001)])
        meta, blob = self.run_export('详情.json', '--sort', 'tokens', '--days', '1', '--hide-cost')
        doc = json.loads(blob)
        self.assertEqual((meta['total'], meta['count'], meta['truncated']), (5001, 5000, True))
        self.assertEqual(doc['selection'], meta)
        self.assertEqual(doc['view'], 'records')
        self.assertTrue(doc['warnings'])
        self.assertNotIn('pricing', doc)
        self.assertNotIn(b'cost', blob.lower())
        self.assertEqual(len(doc['rows']), 5000)
        self.assertEqual([row['position'] for row in doc['rows']], list(range(1, 5001)))
        self.assertEqual([int(row['id']) for row in doc['rows']], list(range(5001, 1, -1)))
        self.assertEqual(doc['rows'][0]['completedAt'], self.start + 5001)
        self.assertEqual(doc['rows'][0]['total'], 5006)
        self.assertEqual(doc['rows'][0]['cacheRead'], 0)
        self.assertIsNone(doc['rows'][0]['reasoning'])
        self.assertEqual(meta['snapshot']['since_ms'], self.start)
        self.assertEqual(meta['snapshot']['max_id'], 5001)

    def test_cli_full_groups_over_twenty_and_exact_models(self):
        names = ['模型%d' % i for i in range(33)] + [None, '', '模型0']
        self.seed(names)
        for group, count in [('models', 35), ('cost', 35), ('agents', 27), ('sessions', 30), ('projects', 30)]:
            with self.subTest(group=group):
                meta, blob = self.run_export(group + '.json', '--group', group)
                rows = json.loads(blob)['rows']
                self.assertEqual((meta['total'], len(rows), meta['truncated']), (count, count, False))
                self.assertEqual(sum(row['requests'] for row in rows), len(names))
                self.assertEqual(sum(row['total'] for row in rows), sum(i + 5 for i in range(1, len(names)+1)))
        meta, blob = self.run_export('选择.json', '--group', 'models', '--model', '模型0', '--unknown-model',
                                     '--currency', 'CNY', '--exchange-rate', '7.2')
        rows = json.loads(blob)['rows']
        self.assertEqual({r['modelId'] for r in rows}, {'模型0', None})
        self.assertEqual(meta['currency'], 'CNY')
        self.assertEqual(meta['exchangeRate'], 7.2)
        self.assertTrue(all(r['costCny'] == round(r['costUsd'] * 7.2, 8) for r in rows))

    def test_cli_csv_includes_local_and_epoch_time_and_quotes_formula_prefixes(self):
        names = ['=1+2', '+1', '-2', '@VALUE', '  =1', '中文,"模型"', '＝2', 'a/b']
        self.seed(names)
        meta, blob = self.run_export('usage.csv', '--sort', 'last_ms', '--direction', 'asc')
        self.assertTrue(blob.startswith(b'\xef\xbb\xbf'))
        self.assertTrue(blob.endswith(b'\r\n'))
        self.assertFalse(meta['truncated'])
        rows = list(csv.DictReader(io.StringIO(blob.decode('utf-8-sig'), newline='')))
        self.assertEqual([row['model_id'] for row in rows], ["'"+v if i in [0,1,2,3,4,6] else v for i,v in enumerate(names)])
        self.assertEqual(int(rows[0]['completed_at_ms']), self.start + 1)
        self.assertRegex(rows[0]['completed_at_local'], r'T\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$')
        self.assertEqual(float(rows[0]['cost_recorded_usd']), 0)
        _, hidden = self.run_export('hidden.csv', '--hide-cost')
        self.assertNotIn(b'cost', hidden.lower())

    def test_measured_model_order_and_frozen_bounds_include_no_messages(self):
        self.seed(['slow', 'fast', 'missing'])
        with closing(sqlite3.connect(self.db)) as con:
            con.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id TEXT,turn_id TEXT,'
                        'role TEXT,created_at_ms INTEGER,data_json TEXT)')
            for i, elapsed in ((1, 1000), (2, 250)):
                usage = dict(output_tokens=5, decode_duration_ms=elapsed, request_duration_ms=elapsed+500)
                data = json.dumps(dict(usage=usage, text='NEVER-EXPORT', tool_input='NEVER-EXPORT'))
                con.execute('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?,?,?)',
                            (i, '会话%d' % i, '轮次%d' % i, 'assistant', self.start + i, data))
            con.commit()
        args = ('--group', 'models', '--sort', 'speed')
        meta, blob = self.run_export('rates.json', *args)
        rows = json.loads(blob)['rows']
        self.assertEqual([r['modelId'] for r in rows], ['fast', 'slow', 'missing'])
        self.assertEqual([r['avgTps'] for r in rows], [20, 5, None])
        self.assertEqual(rows[0]['decodeMs'], 250)
        self.assertEqual(rows[0]['requestMs'], 750)
        with closing(sqlite3.connect(self.db)) as con:
            con.execute("INSERT INTO local_runtime_token_usage SELECT 4, session_id, agent_name, ts, 500, 5, 0, 0, "
                        "'next', 'new', NULL, 0, raw FROM local_runtime_token_usage WHERE id=1")
            con.commit()
        frozen = [str(meta['snapshot'][k]) for k in ('since_ms', 'until_ms', 'max_id', 'max_message_id')]
        same, again = self.run_export('again.json', *args, '--snapshot', *frozen)
        self.assertEqual(same['snapshot'], meta['snapshot'])
        self.assertEqual(json.loads(again)['rows'], rows)
        latest, _ = self.run_export('latest.csv', '--group', 'models', '--sort', 'decode')
        self.assertEqual(latest['total'], 4)

    def test_measured_columns_in_all_six_groups_with_exact_composable_project(self):
        self.seed(['模型甲'] * 60)
        with closing(sqlite3.connect(self.db)) as con:
            con.execute('CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY,session_id TEXT,turn_id TEXT,'
                        'role TEXT,created_at_ms INTEGER,data_json TEXT)')
            for i, elapsed in ((9, 50), (30, 250), (60, 1000)):
                data = dict(usage=dict(output_tokens=5, decode_duration_ms=elapsed, request_duration_ms=elapsed+500),
                            text='NEVER-EXPORT', tool_result='NEVER-EXPORT')
                if i != 60:
                    data['thinking_duration_ms'] = 0
                con.execute('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?,?,?)',
                            (i, '会话%d' % (i % 30), '轮次%d' % i, 'assistant', self.start + i, json.dumps(data)))
            con.commit()
        opts = ('--project-id', '1', '--model', '模型甲', '--sort', 'avg_request', '--direction', 'asc', '--days', '1')
        for group in ('models', 'sessions', 'projects', 'agents', 'cost', 'records'):
            with self.subTest(group=group):
                meta, raw = self.run_export(group + '.json', '--group', group, *opts)
                self.assertEqual(meta['projectId'], '1')
                self.assertTrue(meta['filtered'])
                rows = json.loads(raw)['rows']
                self.assertEqual(sum(r['requests'] for r in rows), 2)
                self.assertEqual(sum(r['samples'] for r in rows), 2)
                self.assertEqual(sum(r['ratedOutput'] for r in rows), 10)
                self.assertEqual(sum(r['decodeMs'] for r in rows), 1250)
                self.assertEqual(sum(r['requestMs'] for r in rows), 2250)
                self.assertEqual(sum(r['requestSamples'] for r in rows), 2)
                self.assertEqual(sum(r['thinkingSamples'] for r in rows), 1)
                self.assertEqual(rows[0]['thinkingDurationMs'], 0)
                if group in ('agents', 'records'):
                    self.assertEqual([r['averageRequestMs'] for r in rows], [750, 1500])
                    self.assertEqual([r['avgTps'] for r in rows], [20, 5])
                    self.assertIsNone(rows[1]['thinkingDurationMs'])
                else:
                    self.assertEqual([r['avgTps'] for r in rows], [8])
                    self.assertEqual(rows[0]['averageRequestMs'], 1125)
        _, raw = self.run_export('report.csv', '--hide-cost', '--range', 'session', '--session-id', '会话0', *opts)
        self.assertNotIn(b'cost', raw.lower())
        csv_rows = list(csv.DictReader(io.StringIO(raw.decode('utf-8-sig'), newline='')))
        self.assertEqual([r['thinking_duration_ms'] for r in csv_rows], ['0', ''])
        self.assertEqual([r['average_request_ms'] for r in csv_rows], ['750', '1500'])
        self.assertEqual([r['project_id'] for r in csv_rows], ['1', '1'])
        meta, _ = self.run_export('empty.json', '--range', 'session', '--session-id', '会话9', *opts)
        self.assertEqual(meta['count'], 0)

    def test_session_exact_filter_and_coverage_survive_json_and_csv_snapshots(self):
        selected = '长' * 150 + '-A'
        model = 'deepseek-v4-flash'
        self.seed([model] * 4 + ['unknown'])
        with closing(sqlite3.connect(self.db)) as con:
            con.executemany('UPDATE local_runtime_token_usage SET session_id=? WHERE id=?',
                            [(selected, 1), (selected.lower(), 2), (selected[:128], 3), (selected, 4), (selected, 5)])
            con.execute('INSERT INTO local_runtime_sessions(session_id,project_id) VALUES (?,2)', (selected,))
            con.commit()
        args = ('--session-exact', selected, '--project-id', '2', '--model', model)
        meta, blob = self.run_export('details.json', '--days', '1', '--limit', '1', *args)
        self.assertEqual(meta['sessionExact'], selected)
        self.assertTrue(meta['filtered'])
        self.assertEqual((meta['total'], meta['count'], meta['trendUnit']), (2, 1, 'hour'))
        self.assertEqual(meta['costCoverage'], dict(rows=2, exact=2, fuzzy=0, default=0, missing=0,
                                                    estimated_rows=2, recorded_rows=2))
        self.assertEqual(json.loads(blob)['rows'][0]['sessionId'], selected)
        frozen = [str(meta['snapshot'][key]) for key in ('since_ms', 'until_ms', 'max_id', 'max_message_id')]
        with closing(sqlite3.connect(self.db)) as con:
            con.execute('INSERT INTO local_runtime_token_usage SELECT 6,session_id,agent_name,ts,100,1,1,1,turn_id,'
                        'model,NULL,0,raw FROM local_runtime_token_usage WHERE id=1')
            con.commit()
        again, csv_body = self.run_export('details.csv', '--snapshot', *frozen, '--hide-cost', *args)
        self.assertEqual(again['total'], 2)
        self.assertNotIn('costCoverage', again)
        self.assertNotIn(b'cost', csv_body.lower())
        rows = list(csv.DictReader(io.StringIO(csv_body.decode('utf-8-sig'), newline='')))
        self.assertEqual([row['session_id'] for row in rows], [selected, selected])
        session, _ = self.run_export('sessions.json', '--session-exact', selected, '--group', 'sessions')
        self.assertTrue(session['filtered'])
        self.assertEqual(session['costCoverage']['rows'], 4)
        empty, _ = self.run_export('empty.json', '--range', 'session', '--session-id', 'current', *args)
        self.assertEqual(empty['total'], 0)

    def test_366_day_export_leap_boundaries_and_frozen_end_exclusive(self):
        self.seed(['DS'] * 5)
        start = int(datetime(2024, 1, 1).timestamp() * 1000)
        leap = int(datetime(2024, 2, 29).timestamp() * 1000)
        until = int(datetime(2025, 1, 1).timestamp() * 1000)
        with closing(sqlite3.connect(self.db)) as con:
            con.executemany('UPDATE local_runtime_token_usage SET ts=? WHERE id=?',
                            [(stamp, i) for i, stamp in enumerate((start - 1, start, leap, until - 1, until), 1)])
            con.commit()
        meta, raw = self.run_export('annual.json', '--start-date', '2024-01-01', '--end-date', '2024-12-31')
        self.assertEqual([row['completedAt'] for row in json.loads(raw)['rows']], [until - 1, leap, start])
        self.assertEqual((meta['snapshot']['since_ms'], meta['snapshot']['until_ms']), (start, until))
        frozen = [str(meta['snapshot'][name]) for name in ('since_ms', 'until_ms', 'max_id', 'max_message_id')]
        again, raw = self.run_export('annual.csv', '--snapshot', *frozen)
        self.assertEqual(again['snapshot'], meta['snapshot'])
        rows = list(csv.DictReader(io.StringIO(raw.decode('utf-8-sig'), newline='')))
        self.assertEqual([int(row['completed_at_ms']) for row in rows], [until - 1, leap, start])
        for count in (365, 366):
            rolling, _ = self.run_export(f'rolling-{count}.json', '--days', str(count))
            first, end = (datetime.fromtimestamp(rolling['snapshot'][key] / 1000).date()
                          for key in ('since_ms', 'until_ms'))
            self.assertEqual((end - first).days, count)
        frozen[1] = str(int(datetime(2025, 1, 2).timestamp() * 1000))
        for args in (('--snapshot', *frozen), ('--start-date', '2024-01-01', '--end-date', '2025-01-01')):
            self.run_export('invalidly-long.json', *args, ok=False)
            self.assertFalse((self.base / 'invalidly-long.json').exists())

    def test_cli_export_project_names_are_cleaned_bounded_and_formula_safe(self):
        self.seed(['m'] * 7)
        with closing(sqlite3.connect(self.db)) as con:
            con.execute('ALTER TABLE local_runtime_sessions ADD COLUMN project_workspace_dir TEXT')
            con.execute('ALTER TABLE local_runtime_sessions ADD COLUMN workspace_dir TEXT')
            con.execute('UPDATE local_runtime_sessions SET workspace_dir=? WHERE session_id=?',
                        ('C:' + chr(92) + 'work' + chr(92) + 'Ignored', '会话1'))
            con.execute('UPDATE local_runtime_sessions SET project_workspace_dir=? WHERE session_id=?',
                        ('C:' + chr(92) + 'work' + chr(92) + 'FromSession', '会话4'))
            con.execute('UPDATE local_runtime_sessions SET project_workspace_dir=? WHERE session_id=?',
                        ('C:' + chr(92) + 'work' + chr(92) + 'Delta', '会话5'))
            con.execute('UPDATE local_runtime_sessions SET project_workspace_dir=? WHERE session_id=?',
                        ('C:', '会话6'))
            con.execute('CREATE TABLE local_runtime_projects(project_id INTEGER, display_name TEXT, '
                        'workspace_dir TEXT, secret TEXT)')
            con.executemany('INSERT INTO local_runtime_projects VALUES (?,?,?,?)', [
                (2, '  Alpha  ', 'C:' + chr(92) + 'wrong' + chr(92) + 'Alpha', 'PRIVATE'),
                (3, '=cmd', 'x', 'PRIVATE'),
                (4, '   ', 'C:' + chr(92) + 'work' + chr(92) + 'Beta' + chr(92), 'PRIVATE'),
                (5, 'badname', '..', 'PRIVATE'),
                (8, 'x' * 120, 'long', 'PRIVATE'),
            ])
            con.commit()
        meta, blob = self.run_export('projects.json', '--group', 'projects')
        rows = {row['projectId']: row for row in json.loads(blob)['rows']}
        self.assertEqual(meta['count'], 7)
        names = {key: row['projectName'] for key, row in rows.items()}
        self.assertEqual(names, {'2': 'Alpha', '3': '=cmd', '4': 'Beta', '5': 'FromSession',
                                 '6': 'Delta', '7': None, '8': 'x' * 79 + '…'})
        text = blob.decode('utf-8')
        for forbidden in ('PRIVATE', 'C:' + chr(92), 'C:/', 'wrong', 'Ignored', 'Hidden'):
            self.assertNotIn(forbidden, text)
        meta, csv_blob = self.run_export('projects.csv', '--group', 'projects')
        csv_rows = {row['project_id']: row for row in
                    csv.DictReader(io.StringIO(csv_blob.decode('utf-8-sig'), newline=''))}
        self.assertEqual([row['project_name'] for row in csv_rows.values()],
                         ["'=cmd" if key == '3' else (names[key] or '') for key in csv_rows])
        meta, records_blob = self.run_export('records.json')
        self.assertTrue(all('projectName' in row for row in json.loads(records_blob)['rows']))
        self.assertEqual({row['sessionId']: row['projectName'] for row in json.loads(records_blob)['rows']},
                         {'会话1': 'Alpha', '会话2': '=cmd', '会话3': 'Beta', '会话4': 'FromSession',
                          '会话5': 'Delta', '会话6': None, '会话7': 'x' * 79 + '…'})
        meta, records_csv = self.run_export('records.csv')
        csv_rows = list(csv.DictReader(io.StringIO(records_csv.decode('utf-8-sig'), newline='')))
        self.assertIn('project_name', csv_rows[0])
        self.assertEqual({row['session_id']: row['project_name'] for row in csv_rows},
                         {'会话1': 'Alpha', '会话2': "'=cmd", '会话3': 'Beta', '会话4': 'FromSession',
                          '会话5': 'Delta', '会话6': '', '会话7': 'x' * 79 + '…'})


    def test_cli_search_matches_project_names_and_session_fallbacks(self):
        self.seed(['m'] * 4)
        with closing(sqlite3.connect(self.db)) as con:
            con.execute('ALTER TABLE local_runtime_sessions ADD COLUMN project_workspace_dir TEXT')
            con.execute('ALTER TABLE local_runtime_sessions ADD COLUMN workspace_dir TEXT')
            con.execute("UPDATE local_runtime_sessions SET workspace_dir=? WHERE session_id='会话3'",
                        ('D:' + chr(92) + 'work' + chr(92) + 'Gamma',))
            con.execute('CREATE TABLE local_runtime_projects(project_id INTEGER, display_name TEXT, '
                        'workspace_dir TEXT, secret TEXT)')
            con.executemany('INSERT INTO local_runtime_projects VALUES (?,?,?,?)', [
                (2, 'Alpha Project', 'C:' + chr(92) + 'wrong', 'PRIVATE'),
                (3, '   ', 'C:' + chr(92) + 'work' + chr(92) + 'BetaDir', 'PRIVATE'),
            ])
            con.commit()
        meta, blob = self.run_export('search-alpha.json', '--group', 'records', '--search', 'alpha project')
        rows = json.loads(blob)['rows']
        self.assertEqual(meta['total'], 1)
        self.assertEqual([row['sessionId'] for row in rows], ['会话1'])
        meta, blob = self.run_export('search-beta.csv', '--group', 'records', '--search', 'BETADIR')
        rows = list(csv.DictReader(io.StringIO(blob.decode('utf-8-sig'), newline='')))
        self.assertEqual([row['session_id'] for row in rows], ['会话2'])
        meta, blob = self.run_export('search-gamma.json', '--group', 'projects', '--search', 'gamma')
        rows = json.loads(blob)['rows']
        self.assertEqual([row['projectId'] for row in rows], ['4'])
        meta, blob = self.run_export('search-literal.json', '--group', 'records', '--search', "' OR 1=1")
        self.assertEqual(json.loads(blob)['rows'], [])

    def test_no_overwrite_and_invalid_range_cannot_create_files(self):
        destination = self.base / 'existing.csv'
        destination.write_bytes(b'KEEP')
        self.run_export(destination.name, ok=False)
        self.assertEqual(destination.read_bytes(), b'KEEP')
        for options in [('--session-exact', '   '), ('--session-exact', 'x' * 257),
                        ('--project-id', '1%'), ('--project-id', '01'), ('--limit', '5001'), ('--days', '367'), ('--range', 'session'), ('--currency', 'CNY'),
                        ('--hide-cost', '--sort', 'actual'), ('--start-date', '2026-01-01'),
                        ('--group', 'cost', '--hide-cost'), ('--database', 'relative.sqlite')]:
            self.run_export('invalid.json', *options, ok=False)
            self.assertFalse((self.base / 'invalid.json').exists())
        meta, blob = self.run_export('empty.json')
        self.assertEqual(meta['total'], 0)
        self.assertEqual(json.loads(blob)['rows'], [])
