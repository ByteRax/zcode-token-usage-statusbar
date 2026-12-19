"""Export a bounded MiniMax report using the same query and serializers as the plugin."""

import argparse
import json
import math
import os
import shutil
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import minimax_usage as usage


MAX_ROWS = 5000
GROUPS = usage.RANK_GROUPS
METRICS = usage.RANK_SORTS
MEASURED = {'avgTps': 'average_tps', 'peakTps': 'peak_tps', 'ratedOutput': 'output_tokens',
            'samples': 'samples', 'decodeMs': 'decode_ms', 'requestMs': 'request_ms',
            'requestSamples': 'request_samples', 'averageRequestMs': 'average_request_ms',
            'thinkingDurationMs': 'thinking_duration_ms', 'thinkingSamples': 'thinking_samples'}
NUMBERS = {'position': 'position', 'share': 'share', 'requests': 'rows', 'total': 'total_tokens',
           'input': 'input_tokens', 'output': 'output_tokens', 'cacheRead': 'cache_read_tokens',
           'cacheWrite': 'cache_write_tokens', 'reasoning': 'reasoning_tokens', 'turns': 'turns',
           'sessions': 'sessions', 'firstAt': 'first_ms', 'lastAt': 'last_ms'}
IDS = {'sessionId': 'session_id', 'turnId': 'turn_id', 'projectId': 'project_id', 'projectName': 'project_name',
       'modelId': 'model', 'agentName': 'agent_name', 'id': 'id'}
KEYS = {'models': ['modelId'], 'sessions': ['sessionId'], 'projects': ['projectId', 'projectName'],
        'agents': ['agentName'], 'cost': ['modelId'], 'records': list(IDS)}


def parse(argv):
    cli = argparse.ArgumentParser(description='Read local MiniMax usage and create a new CSV or JSON file.',
                                  allow_abbrev=False)
    cli.add_argument('--output', required=True, type=Path, help='New local .csv or .json file, never overwritten')
    cli.add_argument('--database', type=Path, help='Absolute path to an existing local or mounted database')
    cli.add_argument('--group', choices=GROUPS, default='records')
    cli.add_argument('--range', choices=('all', 'session', 'turn', 'previous_turn', 'project'), default='all')
    cli.add_argument('--project-id', help='Exact numeric project ID. May be combined with range, date and model filters')
    cli.add_argument('--session-id', help='Required for session, project and turn ranges')
    cli.add_argument('--agent-exact', help='Exact child session ID, with --session-exact for the root session')
    cli.add_argument('--turn-exact', help='Exact recorded turn ID')
    cli.add_argument('--main-only', action='store_true', help='Root session only')
    cli.add_argument('--session-exact', help='Filter by complete, case-sensitive session ID within the selected range')
    cli.add_argument('--days', type=int, help=f'Local calendar days (1 to {usage.MAX_REPORT_DAYS}, default 30)')
    cli.add_argument('--start-date', help=f'YYYY-MM-DD with --end-date, up to {usage.MAX_REPORT_DAYS} days inclusive')
    cli.add_argument('--end-date', help='YYYY-MM-DD, inclusive')
    cli.add_argument('--snapshot', type=int, nargs=4, metavar=('SINCE_MS', 'UNTIL_MS', 'MAX_ID', 'MAX_MESSAGE_ID'),
                     help='Reuse report boundaries and ID ceilings from a previous export or panel page')
    cli.add_argument('--model', dest='models', action='append', help='Exact model name, repeat to select several')
    cli.add_argument('--unknown-model', action='store_true', help='Include the SQL NULL model bucket')
    cli.add_argument('--search', default='', help='Search project display names and statistical identifiers')
    cli.add_argument('--sort', choices=METRICS, help='Default: last_ms for records, cost for cost, tokens otherwise')
    cli.add_argument('--direction', choices=('asc', 'desc'), default='desc')
    cli.add_argument('--hide-cost', action='store_true', help='Omit all cost and pricing columns')
    cli.add_argument('--currency', choices=('USD', 'CNY'), default='USD')
    cli.add_argument('--exchange-rate', type=float, help='CNY per USD, required with --currency CNY')
    cli.add_argument('--limit', type=int, default=MAX_ROWS, help='Maximum rows to export, up to 5000')
    args = cli.parse_args(argv)
    if args.range != 'all' and not args.session_id:
        raise ValueError('missing session ID')
    if args.session_id is not None:
        usage.parse_history('session', args.session_id)
    if args.days is not None and (args.start_date or args.end_date):
        raise ValueError('ambiguous date range')
    if (args.start_date is None) != (args.end_date is None) or not 1 <= args.limit <= MAX_ROWS:
        raise ValueError('invalid range or limit')
    if args.snapshot is not None:
        if args.days is not None or args.start_date is not None:
            raise ValueError('snapshot already specifies interval')
        args.snapshot = dict(zip(('since_ms', 'until_ms', 'max_id', 'max_message_id'), args.snapshot))
    if args.unknown_model:
        args.models = [*(args.models or []), None]
    if args.sort is None:
        args.sort = {'records': 'last_ms', 'cost': 'cost'}.get(args.group, 'tokens')
    if args.hide_cost and (args.group == 'cost' or args.sort in ('cost', 'actual') or args.currency != 'USD'):
        raise ValueError('costs disabled')
    if args.currency == 'CNY':
        if args.exchange_rate is None or not 0 < args.exchange_rate < 1000:
            raise ValueError('invalid exchange rate')
    elif args.exchange_rate is not None:
        raise ValueError('rate only applies to CNY')
    return args


def _project(item, args):
    # Keep the export allowlist independent of future SQLite columns or MCP metadata.
    record = {}
    for key in KEYS[args.group]:
        value = item.get(IDS[key])
        if key == 'projectName':
            record[key] = usage.clean_project_name(value)
        else:
            record[key] = None if value is None else str(value)
    columns = dict(NUMBERS)
    if args.group == 'records':
        columns['completedAt'] = 'ts'
    if not args.hide_cost:
        columns.update(costEstUsd='cost_est_usd', costUsd='cost_usd')
    columns.update(MEASURED)
    for key, name in columns.items():
        value = (item.get('performance') or {}).get(name) if key in MEASURED else item.get(name)
        if value is not None and (type(value) not in (float, int) or not math.isfinite(value)
                                  or value < 0 or value > 2 ** 53 - 1):
            raise ValueError('invalid number')
        record[key] = value
    if args.currency == 'CNY':
        for key in ('costEst', 'cost'):
            usd = record[key + 'Usd']
            record[key + 'Cny'] = None if usd is None else round(usd * args.exchange_rate, 8)
    return record


def report(args):
    database = args.database if args.database is not None else usage._local_profile()
    if not database.is_absolute() or database.as_posix().startswith('//'):
        raise ValueError('expected an absolute local database path')
    with closing(usage._open_database(database)) as con:
        con.execute('PRAGMA temp_store=MEMORY')
        # The all-projects query never uses the current-session filter.
        result = usage.ranking(con, args.session_id or 'all', group=args.group, range=args.range,
                               sort=args.sort, direction=args.direction, models=args.models,
                               project_id=args.project_id, session_exact=args.session_exact,
                               agent_exact=args.agent_exact, turn_exact=args.turn_exact, main_only=args.main_only, show_cost=not args.hide_cost,
                               search=args.search, limit=args.limit, snapshot=args.snapshot,
                               days=30 if args.days is None else args.days,
                               start_date=args.start_date, end_date=args.end_date)
    total = result['total']
    rows = [_project(item, args) for item in result['items']]
    if len(rows) != min(total, args.limit):
        raise RuntimeError('unexpected report size')
    snapshot = result['snapshot']
    window = {key: snapshot[key] for key in ('since_ms', 'until_ms', 'max_id', 'max_message_id')}
    meta = dict(group=args.group, sort=args.sort, direction=args.direction, range=args.range,
                total=total, count=len(rows), truncated=total > len(rows), snapshot=window,
                filtered=bool(args.search or args.models or args.project_id or args.session_exact or args.agent_exact or args.turn_exact or args.main_only),
                selectedModels=len(args.models or []),
                projectId=args.project_id,
                currency=None if args.hide_cost else args.currency, exchangeRate=args.exchange_rate,
                asOfMs=result['sampled_at_ms'], trendUnit=result['trend_unit'], format=args.output.suffix[1:].lower())
    if args.agent_exact: meta['agentExact'] = args.agent_exact
    if args.turn_exact: meta['turnExact'] = args.turn_exact
    if args.main_only: meta['mainOnly'] = True
    if args.session_exact is not None:
        meta['sessionExact'] = args.session_exact
    if not args.hide_cost:
        meta['costCoverage'] = result['cost_coverage']
    return dict(meta=meta, rows=rows, keys=KEYS[args.group])


def export(args):
    output = args.output.absolute()
    if output.as_posix().startswith('//') or output.suffix.lower() not in ('.json', '.csv') or ':' in output.name:
        raise ValueError('expected a new local JSON or CSV file')
    if output.exists() or output.is_symlink():
        raise FileExistsError('output exists')
    node = shutil.which('node')
    if not node:
        raise RuntimeError('Node.js is required')
    payload = report(args)
    # Pass only projected statistics through stdin. Do not forward profile or credential variables.
    env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR', 'TZ', 'ELECTRON_RUN_AS_NODE') if key in os.environ}
    js = subprocess.run([node, str(ROOT / 'scripts' / 'minimax_export.cjs')], cwd=ROOT, env=env,
                        input=json.dumps(payload, allow_nan=False).encode(), capture_output=True, timeout=60,
                        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if js.returncode or not js.stdout:
        raise RuntimeError('export serializer failed')
    # Exclusive creation prevents overwriting a database, plugin, or existing export.
    with open(output, 'xb', opener=lambda path, flags: os.open(path, flags, 0o600)) as stream:
        stream.write(js.stdout)
    return payload['meta']


def main(argv=None):
    try:
        meta = export(parse(argv))
    except FileExistsError:
        print('Output exists. Choose a new local file.', file=sys.stderr)
        return 1
    except (OSError, ValueError, RuntimeError, TypeError, OverflowError, sqlite3.Error, subprocess.SubprocessError) as exc:
        print('Export failed (' + usage.error_code(exc) + '). Check --help, Node.js, and local file access.', file=sys.stderr)
        return 1
    print(json.dumps(meta, allow_nan=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
