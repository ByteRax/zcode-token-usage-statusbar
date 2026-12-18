# -*- coding: utf-8 -*-
"""MiniMax Code 本地记账表的只读查询。独立扩展和仓库宿主适配器共用。"""

import math
import os
import sqlite3
import time
from collections import deque
from contextlib import closing, contextmanager
from datetime import datetime, timedelta
from functools import lru_cache
from pathlib import Path

import token_pricing
import usage_stats


TABLE = "local_runtime_token_usage"
SCHEMA_PROBE = "PRAGMA table_info(local_runtime_token_usage)"
BUSY_MS = 250
MAX_REPORT_DAYS = 366
_UD_COST_GROUP_CAP = 200
PROJECT_NAME_LIMIT = 80
MINIMAX_USAGE_REQUIRED_COLUMNS = frozenset({
    "id", "session_id", "agent_name", "ts", "input_tokens", "output_tokens",
    "cache_read_tokens", "cache_write_tokens",
})
MINIMAX_USAGE_OPTIONAL_COLUMNS = frozenset({
    "model", "turn_id", "reasoning_tokens", "cost_usd",
})
MINIMAX_USAGE_KNOWN_UNPROJECTED = frozenset({"framework_type", "raw"})
_ALLOWED = MINIMAX_USAGE_REQUIRED_COLUMNS | MINIMAX_USAGE_OPTIONAL_COLUMNS
_TOTALS = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens",
           "reasoning_tokens", "cost_usd")


class SchemaError(RuntimeError):
    def __init__(self, info):
        super().__init__(info["blocker"])
        self.info = info


class ProjectUnavailable(RuntimeError):
    pass


class AgentUnavailable(RuntimeError):
    pass


class TurnUnavailable(RuntimeError):
    pass


def detect_minimax_usage_schema(columns):
    columns = set(columns)
    missing = sorted(MINIMAX_USAGE_REQUIRED_COLUMNS - columns)
    if missing:
        return False, {"blocker": "usage table missing required columns", "missing": missing}
    return True, {
        "optional_missing": sorted(MINIMAX_USAGE_OPTIONAL_COLUMNS - columns),
        "known_unprojected": sorted(columns & MINIMAX_USAGE_KNOWN_UNPROJECTED),
        "additive_columns": sorted(columns - _ALLOWED - MINIMAX_USAGE_KNOWN_UNPROJECTED),
    }


def _local_profile():
    return Path.home() / '.minimax' / 'v2' / 'sqlite' / 'runtime-state.sqlite'


def database_path(configured=None):
    """只认一个 profile。旧 .mavis 路径也必须明确指定，绝不按文件时间猜库。"""
    override = os.environ.get("ZUSAGE_MINIMAX_DB") or configured
    if not override:
        return _local_profile()
    if not isinstance(override, (str, os.PathLike)):
        raise ValueError("invalid MiniMax database override")
    path = Path(override)
    if not path.is_absolute():
        raise ValueError("MiniMax database override must be absolute")
    return path


def error_code(exc):
    """公开失败分类。兼容没有 sqlite_errorcode 的 Python 3.8～3.10。"""
    if isinstance(exc, FileNotFoundError):
        return "missing_database"
    if isinstance(exc, PermissionError):
        return "permission_denied"
    if isinstance(exc, SchemaError):
        return "unsupported_schema"
    if isinstance(exc, AgentUnavailable):
        return 'agent_unavailable'
    if isinstance(exc, TurnUnavailable):
        return 'turn_unavailable'
    if isinstance(exc, ProjectUnavailable):
        return "project_unavailable"
    if isinstance(exc, sqlite3.Error):
        code = getattr(exc, "sqlite_errorcode", 0) & 255
        message = str(exc).lower()
        if code in (5, 6) or "locked" in message or "busy" in message:
            return "busy"
        if code in (11, 26) or "malformed" in message or "not a database" in message:
            return "corrupt_database"
        if code in (3, 8, 14, 23) or any(text in message for text in
                                         ("readonly", "permission", "unable to open")):
            return "permission_denied"
        return "database_error"
    if isinstance(exc, ValueError):
        return "invalid_request"
    return "unsupported"


def _authorize(action, table, column, database, source):
    if action == sqlite3.SQLITE_READ:
        if table == TABLE and column == "" and database in (None, "main"):
            return sqlite3.SQLITE_OK
        if database != "main" or table != TABLE or column not in _ALLOWED:
            return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


def check_schema(con):
    columns = {row[1] for row in con.execute(SCHEMA_PROBE)}
    ok, info = detect_minimax_usage_schema(columns)
    if not ok:
        raise SchemaError(info)
    return columns


def prepare_reader(con):
    """由调用方先开启 query_only。对共同的 SELECT 接口也只放行用量列。"""
    try:
        con.set_authorizer(_authorize)
        check_schema(con)
    except BaseException:
        con.close()
        raise
    return con


def require_file(path):
    try:
        path.stat()
    except FileNotFoundError:
        raise FileNotFoundError("MiniMax database not found") from None
    except PermissionError:
        raise PermissionError("MiniMax database is not readable") from None


def open_reader():
    return _open_database(database_path())


def _open_database(path):
    require_file(path)
    con = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=BUSY_MS / 1000)
    try:
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA query_only=ON")
    except BaseException:
        con.close()
        raise
    return prepare_reader(con)


def project_minimax_usage_row(row):
    """v1 输入含缓存读。ts 是唯一的记账时刻，不提供生成窗口。"""
    def value(name):
        try:
            return row[name]
        except (KeyError, IndexError):
            return None

    original, cached = value("input_tokens"), value("cache_read_tokens")
    row_id = value("id")
    return {
        "rowid": row_id if row_id is not None else value("rowid"), "session_id": value("session_id"),
        "agent_name": value("agent_name"), "turn_id": value("turn_id"),
        "model": value("model"), "provider_id": None,
        "started_at": value("ts"), "completed_at": value("ts"), "first_token_at": None,
        "source_input_tokens": original,
        "input_tokens": original if original is None or cached is None else original + cached,
        "output_tokens": value("output_tokens"), "reasoning_tokens": value("reasoning_tokens"),
        "cache_read_tokens": cached, "cache_write_tokens": value("cache_write_tokens"),
        "cost_usd": value("cost_usd"),
    }


def _require_session_id(session_id):
    if not isinstance(session_id, str) or not session_id.strip():
        raise ValueError("session_id required")


def read_page(con, *, since_ms=None, until_ms=None, session_id=None, limit=200, after=None):
    """按 (ts,id) 游标继续，跨同一毫秒的分页也不会漏行。"""
    if type(limit) is not int or not 1 <= limit <= 1000:
        raise ValueError("limit must be 1..1000")
    where, args = [], []
    if since_ms is not None:
        where.append("ts >= ?")
        args.append(since_ms)
    if until_ms is not None:
        where.append("ts < ?")
        args.append(until_ms)
    if session_id is not None:
        _require_session_id(session_id)
        where.append("session_id = ? COLLATE BINARY")
        args.append(session_id)
    if after is not None:
        if not isinstance(after, (tuple, list)) or len(after) != 2 or not all(
                type(item) is int and 0 <= item < 2**63 for item in after):
            raise ValueError("after must be a (ts,id) cursor")
        where.append("(ts,id) > (?,?)")
        args.extend(after)
    columns = ",".join(sorted(_ALLOWED & check_schema(con)))
    clause = " WHERE " + " AND ".join(where) if where else ""
    sql = f"SELECT {columns} FROM {TABLE}{clause} ORDER BY ts,id LIMIT ?"
    rows = [project_minimax_usage_row(row) for row in con.execute(sql, (*args, limit + 1))]
    complete = len(rows) <= limit
    rows = rows[:limit]
    cursor = None if complete else [rows[-1]["completed_at"], rows[-1]["rowid"]]
    return {"rows": rows, "coverage": {"returned": len(rows), "limit": limit,
                                      "complete": complete, "next_cursor": cursor}}


def local_day_bounds(now=None):
    """对两个当地午夜分别换算 epoch。夏令时切换日可以有 23 或 25 小时。"""
    current = now if now is not None else datetime.now()
    start = current.replace(hour=0, minute=0, second=0, microsecond=0, fold=0)
    end = start + timedelta(days=1)
    return int(start.timestamp() * 1000), int(end.timestamp() * 1000)


def _sum_fields(columns):
    fields = ["COUNT(*) AS rows"]
    for name in _TOTALS:
        expr = f"CASE WHEN COUNT({name}) = COUNT(*) THEN SUM({name}) END" if name in columns else "NULL"
        fields.append(f"{expr} AS {name}")
    return fields


def _price_match(model):
    """兼容 route~model 和 model~参数。所有候选中的精确命中优先。"""
    if not isinstance(model, str) or not model.strip() or len(model) > 128:
        return None, 'missing'
    route, separator, model_id = model.rpartition('~')
    names = (model_id, route) if separator and '/' in route else (model,)
    tier = 'default'
    for name in names:
        rates, _, match = token_pricing.lookup_full(name)
        if match == 'exact':
            return rates, match
        if match == 'fuzzy':
            tier = 'fuzzy'
    return None, tier


def _price_components(rates, original, output, read, write):
    return (original * rates['input'], output * rates['output'],
            read * rates['cache_read'], write * rates['cache_write'])


def _estimate_function(*, breakdown=False):
    """MiniMax 的输入与缓存分列。只用共享价表的精确匹配，在整组求和后舍入。"""
    rates_for = lru_cache(maxsize=256)(_price_match)

    def estimate(model, original, output, read, write):
        if not isinstance(model, str) or not model or len(model) > 128:
            return None
        if not all(type(value) is int and value >= 0 for value in (original, output, read, write)):
            return None
        rates, _ = rates_for(model)
        if rates:
            components = _price_components(rates, original, output, read, write)
            return components if breakdown else sum(components) / 1e6
        return None

    return estimate


_ESTIMATE = 'minimax_estimate(model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens)'


@contextmanager
def _report_snapshot(con, *, with_speed=False, show_cost=True, with_routes=False):
    """所有范围及明细共享同一只读快照，结束后撤回元数据和价格函数。"""
    con.execute('SAVEPOINT minimax_report')
    try:
        if with_routes:
            con.set_authorizer(_route_authorize)
            con.create_function('minimax_valid_id', 1, _valid_exact_id)
        else:
            con.set_authorizer(_dashboard_authorize if with_speed else _history_authorize)
        con.create_function('minimax_estimate', 5, _estimate_function() if show_cost else lambda *args: None)
        yield check_schema(con)
    finally:
        con.set_authorizer(_authorize)
        con.create_function('minimax_estimate', 5, None)
        if with_routes:
            con.create_function('minimax_valid_id', 1, None)
        con.execute('RELEASE minimax_report')


def _dashboard_fields(columns):
    fields = _sum_fields(columns)
    for function, name in [('MIN', 'first_ms'), ('MAX', 'last_ms')]:
        fields.append(f"CASE WHEN COUNT(ts) = COUNT(*) THEN {function}(ts) END AS {name}")
    fields.append("CASE WHEN COUNT(NULLIF(TRIM(session_id),'')) = COUNT(*) "
                  "THEN COUNT(DISTINCT session_id COLLATE BINARY) END AS sessions")
    if 'turn_id' in columns:
        fields.append("CASE WHEN COUNT(NULLIF(TRIM(session_id),'')) = COUNT(*) "
                      "AND COUNT(NULLIF(TRIM(turn_id),'')) = COUNT(*) "
                      "THEN COUNT(DISTINCT hex(session_id) || ':' || hex(turn_id)) END AS turns")
    else:
        fields.append('NULL AS turns')
    fields.append('CASE WHEN COUNT(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) = COUNT(*) '
                  'THEN SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) END AS sort_tokens')
    if 'model' in columns:
        fields.append(f'CASE WHEN COUNT({_ESTIMATE}) = COUNT(*) THEN ROUND(SUM({_ESTIMATE}),8) END AS cost_est_usd')
    else:
        fields.append('NULL AS cost_est_usd')
    return fields


def _with_total(row):
    result = dict(row)
    result.pop('sort_tokens', None)
    counts = [result[name] for name in _TOTALS[:4]]
    result['total_tokens'] = sum(counts) if None not in counts else None
    return result


def _dashboard_totals(con, columns, where, params):
    fields = _dashboard_fields(columns)
    sql = f"SELECT {', '.join(fields)} FROM {TABLE} WHERE {where}"
    return _with_total(con.execute(sql, params).fetchone())


def _strip_project_text(value):
    if not isinstance(value, str):
        return None
    start, end = 0, len(value)
    def edge(character):
        return character.isspace() or not character.isprintable()
    while start < end and edge(value[start]):
        start += 1
    while end > start and edge(value[end - 1]):
        end -= 1
    return value[start:end]


def clean_project_name(value):
    """Return a bounded printable basename only; never a path, drive or control text."""
    if not isinstance(value, str):
        return None
    text = _strip_project_text(value)
    if not text:
        return None
    normalized = text.replace(chr(92), '/').rstrip('/')
    if not normalized:
        return None
    base = _strip_project_text(normalized.rsplit('/', 1)[-1])
    if not base or base in ('.', '..') or not base.isprintable():
        return None
    if len(base) == 2 and base[0].isalpha() and base[1] == ':':
        return None
    if len(base) > PROJECT_NAME_LIMIT:
        base = base[:PROJECT_NAME_LIMIT - 1] + '…'
    return base


def _project_names(con, project_ids):
    """Resolve project names from the same read transaction, with old-schema fallbacks."""
    ids, seen = [], set()
    for value in project_ids:
        if value is None:
            continue
        key = str(value)
        if key and key not in seen:
            seen.add(key)
            ids.append(key)
    if not ids:
        return {}
    project_columns = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_projects)')}
    session_columns = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_sessions)')}
    result = {}
    project_fields = [column for column in ('display_name', 'workspace_dir') if column in project_columns]
    if 'project_id' in project_columns and project_fields:
        for start in range(0, len(ids), 400):
            chunk = ids[start:start + 400]
            marks = ','.join('?' for _ in chunk)
            columns = ', '.join(['CAST(project_id AS TEXT) AS pid'] + project_fields)
            query = (f'SELECT {columns} FROM local_runtime_projects '
                     f'WHERE CAST(project_id AS TEXT) IN ({marks}) ORDER BY project_id')
            rows = sorted(con.execute(query, chunk), key=lambda row: tuple(str(value) for value in row))
            for row in rows:
                pid = row[0]
                if pid in result:
                    continue
                values = dict(zip(project_fields, row[1:]))
                name = clean_project_name(values.get('display_name'))
                if name is None:
                    name = clean_project_name(values.get('workspace_dir'))
                if name is not None:
                    result[pid] = name
    unresolved = [pid for pid in ids if pid not in result]
    session_fields = [column for column in ('project_workspace_dir', 'workspace_dir')
                      if column in session_columns]
    if unresolved and {'session_id', 'project_id'} <= session_columns and session_fields:
        project_map = _project_map(con)
        columns = ', '.join(f's.{column}' for column in session_fields)
        counts = {}
        for start in range(0, len(unresolved), 400):
            chunk = unresolved[start:start + 400]
            marks = ','.join('?' for _ in chunk)
            query = (f'SELECT p.project_id, {columns} FROM ({project_map}) AS p '
                     f'JOIN local_runtime_sessions AS s ON s.session_id = p.sid COLLATE BINARY '
                     f'WHERE p.project_id IN ({marks}) ORDER BY p.project_id')
            for row in con.execute(query, chunk):
                pid = row[0]
                name = next((candidate for value in row[1:]
                             if (candidate := clean_project_name(value)) is not None), None)
                if name is not None:
                    bucket = counts.setdefault(pid, {})
                    bucket[name] = bucket.get(name, 0) + 1
        for pid, bucket in counts.items():
            result[pid] = sorted(bucket.items(), key=lambda item: (-item[1], item[0]))[0][0]
    return result


def _attach_project_names(con, rows):
    ids = [row.get('project_id') for row in rows if isinstance(row, dict) and row.get('project_id') is not None]
    names = _project_names(con, ids)
    for row in rows:
        if isinstance(row, dict) and 'project_id' in row:
            pid = row.get('project_id')
            row['project_name'] = names.get(str(pid)) if pid is not None else None
    return rows


def _project_map(con):
    """按精确会话 ID 收束为零或一个项目，不因重复元数据倍增用量。"""
    metadata = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_sessions)')}
    if not {'session_id', 'project_id'} <= metadata:
        return 'SELECT NULL AS sid, NULL AS project_id WHERE 0'
    guard = ' AND is_default_workspace = 0' if 'is_default_workspace' in metadata else ''
    return ("SELECT session_id COLLATE BINARY AS sid, CAST(project_id AS TEXT) AS project_id "
            "FROM local_runtime_sessions GROUP BY session_id COLLATE BINARY "
            "HAVING COUNT(*) = 1 AND typeof(project_id) = 'integer' AND project_id > 0" + guard)


def _search_project_ids(con, search):
    """Resolve cleaned project names matching the literal search and return their IDs."""
    if not isinstance(search, str) or not search:
        return []
    project_columns = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_projects)')}
    ids, seen = [], set()

    def add(value):
        if value is None:
            return
        key = str(value)
        if key and key not in seen:
            seen.add(key)
            ids.append(key)

    if 'project_id' in project_columns:
        for row in con.execute('SELECT DISTINCT CAST(project_id AS TEXT) AS pid '
                               'FROM local_runtime_projects WHERE project_id IS NOT NULL ORDER BY pid'):
            add(row[0])
    for row in con.execute(f'SELECT DISTINCT project_id FROM ({_project_map(con)}) '
                           'WHERE project_id IS NOT NULL ORDER BY project_id'):
        add(row[0])
    if not ids:
        return []
    names = _project_names(con, ids)
    needle = search.casefold()
    return sorted((pid for pid in ids
                   if (name := names.get(pid)) is not None and needle in name.casefold()),
                  key=lambda value: value)


def _current_project(con, session_id):
    row = con.execute(f'SELECT project_id FROM ({_project_map(con)}) WHERE sid = ? COLLATE BINARY',
                      (session_id,)).fetchone()
    return row[0] if row else None


def _project(con, columns, project_id):
    if project_id is None:
        return None
    where = f'session_id COLLATE BINARY IN (SELECT sid FROM ({_project_map(con)}) WHERE project_id = ?)'
    totals = _dashboard_totals(con, columns, where, (project_id,))
    source = _history_source(con, columns)
    aggregate = ('SELECT project_id, CASE WHEN COUNT(input_tokens + output_tokens + cache_read_tokens + '
                 'cache_write_tokens) = COUNT(*) THEN SUM(input_tokens + output_tokens + cache_read_tokens + '
                 f'cache_write_tokens) END AS tokens FROM {source} WHERE project_id IS NOT NULL GROUP BY project_id')
    count, rank = con.execute('SELECT COUNT(*), CASE WHEN COUNT(tokens) = COUNT(*) THEN 1 + SUM(tokens > ?) END '
                              f'FROM ({aggregate})', (totals['total_tokens'],)).fetchone()
    name = _project_names(con, [project_id]).get(str(project_id))
    return {**totals, 'rank': rank if totals['rows'] else None, 'project_count': count, 'project_name': name}


def _valid_model(model):
    return isinstance(model, str) and model.isprintable() and 0 < len(model.strip()) <= 128


def _sample_details(con, session_id, row_id, output):
    columns = check_schema(con)
    if 'turn_id' not in columns:
        return {'model': None}
    model_column = 'usage.model' if 'model' in columns else 'NULL'
    cost_column = 'usage.cost_usd' if 'cost_usd' in columns else 'NULL'
    matches = con.execute(f'''
        SELECT {model_column}, {cost_column}, usage.input_tokens, usage.cache_read_tokens,
               usage.cache_write_tokens, message.turn_id FROM local_runtime_message_rows AS message
        JOIN local_runtime_token_usage AS usage
          ON usage.session_id = message.session_id COLLATE BINARY
         AND usage.turn_id = message.turn_id COLLATE BINARY
        WHERE message.id = ? AND message.session_id = ? COLLATE BINARY
          AND message.role = 'assistant' COLLATE BINARY AND TRIM(message.turn_id) <> ''
          AND usage.output_tokens = ?
        LIMIT 2
    ''', (row_id, session_id, output)).fetchall()
    if len(matches) != 1:
        return {'model': None}
    model, recorded, original, read, write, turn_id = matches[0]
    result = {'model': model.strip() if _valid_model(model) else None}
    paired = con.execute('''
        SELECT id FROM local_runtime_message_rows
        WHERE session_id = ? COLLATE BINARY AND turn_id = ? COLLATE BINARY
          AND role = 'assistant' COLLATE BINARY
          AND CASE WHEN json_valid(data_json) THEN
              json_type(data_json, '$.usage.output_tokens') = 'integer'
              AND json_extract(data_json, '$.usage.output_tokens') = ? END
        LIMIT 2
    ''', (session_id, turn_id, output)).fetchall()
    if len(paired) == 1 and paired[0][0] == row_id:
        if type(recorded) in (int, float) and math.isfinite(recorded) and recorded >= 0:
            result['cost_usd'] = recorded
        estimated = _estimate_function()(model, original, output, read, write)
        if estimated is not None:
            result['cost_est_usd'] = round(estimated, 8)
    return result


_DECODE_METRICS = """
    CASE WHEN json_valid(data_json) THEN CASE
        WHEN json_type(data_json, '$.usage.output_tokens') = 'integer'
        THEN json_extract(data_json, '$.usage.output_tokens') END END AS measured_output,
    CASE WHEN json_valid(data_json) THEN CASE
        WHEN json_type(data_json, '$.usage.decode_duration_ms') IN ('integer','real')
        THEN json_extract(data_json, '$.usage.decode_duration_ms') END END AS measured_ms
"""

_REQUEST_METRIC = """
    CASE WHEN json_valid(data_json) THEN CASE
        WHEN json_type(data_json, '$.usage.request_duration_ms') IN ('integer','real')
        THEN json_extract(data_json, '$.usage.request_duration_ms') END END AS measured_request
"""

_THINKING_METRIC = """
    CASE WHEN json_valid(data_json) THEN CASE
        WHEN json_type(data_json, '$.thinking_duration_ms') = 'integer'
        THEN json_extract(data_json, '$.thinking_duration_ms') END END AS thinking_ms
"""


def _request_duration(duration_ms, decode_ms):
    return duration_ms if type(duration_ms) in (int, float) and decode_ms <= duration_ms < 2**53 else None


def _measured_speed(output, decode_ms):
    if (type(output) is int and 0 < output < 2**53 and
            type(decode_ms) in (int, float) and 0 < decode_ms < 2**53):
        rate = 1000 * output / decode_ms
        if math.isfinite(rate):
            return rate
    return None


def _turn_field(value, key='turn_id'):
    if isinstance(value, str) and 0 < len(value) <= 256 and value.isprintable() and value.strip():
        return {key: value}
    return {}


_SPEED_RANGE_ROWS = 4096
_SPEED_RANGE_SECONDS = 0.20


def _speed_range(samples=(), since=None, until=None, partial=False):
    output = sum(item[1] for item in samples)
    duration = sum(item[2] for item in samples)
    return dict(samples=len(samples), average_tps=1000 * output / duration if duration else None,
                history=[item[3] for item in reversed(samples[:32])],
                since_ms=since, until_ms=until, partial=partial)


def _dated_speed_ranges(con, session_id, now, deadline):
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0, fold=0)
    starts = {key: int((midnight - timedelta(days=days)).timestamp() * 1000)
              for key, days in (('today', 0), ('7d', 6), ('30d', 29))}
    until = int(now.timestamp() * 1000)
    first_omitted = until
    oldest_checked = None
    samples = []
    deadline = min(deadline, time.monotonic() + _SPEED_RANGE_SECONDS)

    def expired():
        return time.monotonic() >= deadline

    con.set_progress_handler(expired, 1000)
    try:
        if not expired():
            ids = con.execute('''SELECT id, created_at_ms FROM local_runtime_message_rows
                WHERE session_id = ? COLLATE BINARY AND role = 'assistant' COLLATE BINARY
                  AND created_at_ms BETWEEN ? AND ? AND id > 0
                ORDER BY created_at_ms DESC, id DESC LIMIT ?''',
                (session_id, starts['30d'], until, _SPEED_RANGE_ROWS + 1)).fetchall()
            first_omitted = ids[_SPEED_RANGE_ROWS][1] if len(ids) > _SPEED_RANGE_ROWS else None
            for index in range(0, min(len(ids), _SPEED_RANGE_ROWS), 128):
                batch = ids[index:min(index + 128, _SPEED_RANGE_ROWS)]
                if expired():
                    first_omitted = batch[0][1]
                    break
                previous_limit = first_omitted
                first_omitted = batch[0][1]
                markers = ','.join('?' for _ in batch)
                sql = f'''SELECT id, created_at_ms, {_DECODE_METRICS} FROM local_runtime_message_rows
                          WHERE session_id = ? COLLATE BINARY AND role = 'assistant' COLLATE BINARY
                            AND id IN ({markers})'''
                measured = {(row_id, stamp): (output, elapsed) for row_id, stamp, output, elapsed in
                            con.execute(sql, (session_id, *(row[0] for row in batch)))}
                for row_id, stamp in batch:
                    if (row_id, stamp) not in measured:
                        continue
                    output, elapsed = measured[(row_id, stamp)]
                    rate = _measured_speed(output, elapsed)
                    if rate is not None:
                        samples.append((stamp, output, elapsed, rate))
                oldest_checked = batch[-1][1]
                first_omitted = previous_limit
    except sqlite3.OperationalError as exc:
        if 'interrupted' not in str(exc).lower() and 'no such function: json_' not in str(exc).lower():
            raise
    finally:
        con.set_progress_handler(None, 0)
    ranges = {}
    for key, start in starts.items():
        partial = first_omitted is not None and first_omitted >= start
        since = oldest_checked if partial else start
        ranges[key] = _speed_range([row for row in samples if row[0] >= start], since,
                                   until if since is not None else None, partial)
    return ranges


_HOVER_SPEED_ROWS = 4096
_HOVER_SPEED_SECONDS = 0.40
_HOVER_SPEED_TURNS = 18
_HOVER_SPEED_MONTHS = 13
_HOVER_SPEED_MODELS = 32


def _hover_speed_rows(con, session_id, columns, now, deadline):
    """先限定助手行数量，再投影用量。缺少双向唯一证据的样本保留实测值。"""
    project_id = _current_project(con, session_id)
    project_members = set()
    if project_id is not None:
        project_members = {row[0] for row in con.execute(
            f'SELECT sid FROM ({_project_map(con)}) WHERE project_id = ?', (project_id,))}
    turn = 'message.turn_id' if 'turn_id' in columns else 'NULL'
    cutoff = int(now.timestamp() * 1000)
    query = f'''SELECT recent.id, recent.stamp, message.session_id, {turn}, {_DECODE_METRICS}
                FROM (SELECT id, created_at_ms AS stamp
                      FROM local_runtime_message_rows
                      WHERE role = 'assistant' COLLATE BINARY AND created_at_ms BETWEEN 0 AND ? AND id > 0
                      ORDER BY created_at_ms DESC, id DESC LIMIT ?) AS recent
                JOIN local_runtime_message_rows AS message ON message.id = recent.id
                ORDER BY recent.stamp DESC, recent.id DESC'''
    rows = con.execute(query, (cutoff, _HOVER_SPEED_ROWS + 1)).fetchall()
    omitted = rows.pop()[1] if len(rows) > _HOVER_SPEED_ROWS else None
    identities = {}
    turn_sizes = {}
    selected = []
    for row_id, stamp, sid, tid, output, elapsed in rows:
        if type(stamp) is not int or type(row_id) is not int:
            continue
        paired = isinstance(sid, str) and sid.strip() and isinstance(tid, str) and tid.strip()
        key = (sid, tid) if paired else (None, row_id)
        if paired:
            turn_sizes[key] = turn_sizes.get(key, 0) + 1
            if type(output) is int and output > 0:
                identity = (sid, tid, output)
                identities[identity] = identities.get(identity, 0) + 1
        member = sid == session_id
        same_project = sid in project_members
        usable = _measured_speed(output, elapsed) is not None
        selected.append((stamp, key, output if usable else None, elapsed if usable else None, member, same_project))
    models = {}
    if identities and {'turn_id', 'model'} <= check_schema(con):
        try:
            complete = set()
            for sid, tid, count in con.execute('''SELECT session_id COLLATE BINARY, turn_id COLLATE BINARY, COUNT(*)
                  FROM local_runtime_message_rows WHERE role = 'assistant' COLLATE BINARY GROUP BY 1,2'''):
                if turn_sizes.get((sid, tid)) == count:
                    complete.add((sid, tid))
            if time.monotonic() >= deadline:
                raise TimeoutError()
            for sid, tid, output, model in con.execute(f'''SELECT session_id COLLATE BINARY, turn_id COLLATE BINARY,
                    output_tokens, MIN(model) FROM {TABLE} WHERE output_tokens > 0 GROUP BY 1,2,3 HAVING COUNT(*) = 1'''):
                identity = (sid, tid, output)
                if ((sid, tid) in complete and identities.get(identity) == 1 and _valid_model(model)
                        and model not in (sid, tid)):
                    models[identity] = model
        except (sqlite3.OperationalError, TimeoutError):
            omitted = cutoff
    return selected, models, project_id is not None, omitted


def _hover_speed_totals():
    return dict(samples=0, output_tokens=0, decode_ms=0, average_tps=None)


def _hover_speed_add(target, output, elapsed):
    target['samples'] += 1
    target['output_tokens'] += output
    target['decode_ms'] += elapsed
    target['average_tps'] = 1000 * target['output_tokens'] / target['decode_ms']


def _hover_speed_calendar(now):
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0, fold=0)
    current = midnight.replace(day=1)
    starts = [current]
    for _ in range(_HOVER_SPEED_MONTHS - 1):
        starts.append((starts[-1] - timedelta(days=1)).replace(day=1))
    months = [start.strftime('%Y-%m') for start in starts]
    hours = [f'{hour:02d}:00' for hour in range(24)]
    calendar = {'today': ('hour', midnight, hours)}
    for period, length in (('week', 7), ('30d', 30)):
        start = midnight - timedelta(days=length - 1)
        calendar[period] = ('day', start, [(start + timedelta(days=index)).date().isoformat()
                                          for index in range(length)])
    for month, start in zip(months, starts):
        end = (start + timedelta(days=32)).replace(day=1)
        calendar[month] = ('day', start, [(start + timedelta(days=index)).date().isoformat()
                                         for index in range((end - start).days)])
    calendar['all'] = ('month', None, list(reversed(months)))
    return months, calendar


def _hover_speed_view(rows, models, unit, labels, since, until, partial):
    result = dict(_hover_speed_totals(), missing_samples=0, unattributed_samples=0, since_ms=since,
                  until_ms=until, partial=partial, unit=unit)
    grouped = {}
    buckets = {label: dict(_hover_speed_totals(), label=label) for label in labels}
    for stamp, key, output, elapsed, labels_by_unit in rows:
        if unit == 'turn':
            if key not in buckets:
                buckets[key] = dict(_hover_speed_totals(), label=labels_by_unit['turn'])
            bucket = buckets[key]
        else:
            bucket = buckets.get(labels_by_unit[unit])
            if unit == 'month' and bucket is None:
                bucket = buckets['0000-00']
        if output is None:
            result['missing_samples'] += 1
            continue
        model = models.get((*key, output)) if key[0] is not None else None
        if model is None:
            result['unattributed_samples'] += 1
        if model not in grouped:
            grouped[model] = dict(_hover_speed_totals(), model=model)
        _hover_speed_add(grouped[model], output, elapsed)
        _hover_speed_add(result, output, elapsed)
        if bucket is not None:
            _hover_speed_add(bucket, output, elapsed)
    ordered = sorted(grouped.values(), key=lambda item: (-item['output_tokens'], item['model'] or ''))
    result['models'] = ordered[:_HOVER_SPEED_MODELS]
    result['model_count'] = len(ordered)
    result['partial'] = partial or len(ordered) > _HOVER_SPEED_MODELS
    for item in result['models']:
        item['share'] = item['output_tokens'] / result['output_tokens']
    result['buckets'] = list(reversed(buckets.values())) if unit == 'turn' else list(buckets.values())
    return result


def _recent_turn_rows(rows):
    turns = set()
    recent = []
    for row in rows:
        if len(turns) < _HOVER_SPEED_TURNS or row[1] in turns:
            turns.add(row[1])
            recent.append(row)
    return recent


def _hover_speed_scope(rows, models, months, calendar, now, omitted):
    cutoff = int(now.timestamp() * 1000)
    recent = _recent_turn_rows(rows)
    result = {'recent': _hover_speed_view(recent, models, 'turn', (), recent[-1][0] if recent else None,
                                           cutoff, omitted is not None and len(recent) == len(rows)), 'months': {}}
    by_month = {month: [] for month in months}
    for row in rows:
        month = row[-1]['month']
        if month in by_month:
            by_month[month].append(row)
    for period, (unit, start, labels) in calendar.items():
        since = int(start.timestamp() * 1000) if start else (rows[-1][0] if rows else None)
        until = cutoff
        if period in by_month:
            end = (start + timedelta(days=32)).replace(day=1)
            until = min(cutoff, int(end.timestamp() * 1000) - 1)
            selected = by_month[period]
        elif start:
            selected = [row for row in rows if row[0] >= since]
        else:
            selected = rows
        partial = omitted is not None and (period == 'all' or omitted >= since)
        if unit == 'month' and rows and rows[-1][-1]['month'] < labels[0]:
            labels = ['0000-00', *labels]
        view = _hover_speed_view(selected, models, unit, labels, since, until, partial)
        if period in by_month:
            result['months'][period] = view
        else:
            result[period] = view
    result['month'] = result['months'][months[0]]
    return result


def _populate_hover_speed(con, session_id, columns, now, deadline, target):
    if not {'id', 'role', 'session_id', 'created_at_ms', 'data_json'} <= columns:
        return
    deadline = min(deadline, time.monotonic() + _HOVER_SPEED_SECONDS)
    def expired():
        return time.monotonic() >= deadline
    if expired():
        return
    con.set_progress_handler(expired, 1000)
    try:
        rows, models, available, omitted = _hover_speed_rows(con, session_id, columns, now, deadline)
    except (TimeoutError, sqlite3.OperationalError):
        return
    finally:
        con.set_progress_handler(None, 0)
    months, calendar = _hover_speed_calendar(now)
    scopes = {'session': [], 'project': [], 'all': []}
    for stamp, key, output, elapsed, member, same_project in rows:
        moment = datetime.fromtimestamp(stamp / 1000, now.tzinfo)
        day = moment.date().isoformat()
        labels = dict(month=day[:7], day=day, hour=f'{moment.hour:02d}:00',
                      turn=f'{moment.hour:02d}:{moment.minute:02d}')
        row = (stamp, key, output, elapsed, labels)
        scopes['all'].append(row)
        if member:
            scopes['session'].append(row)
        if same_project:
            scopes['project'].append(row)
    scopes['recent'] = _recent_turn_rows(scopes['session'])
    views = {}
    for name, scope in scopes.items():
        if name == 'project' and not available:
            views[name] = None
        elif name != 'session' and scope == scopes['session']:
            views[name] = views['session']
        elif name == 'all' and available and scope == scopes['project']:
            views[name] = views['project']
        else:
            views[name] = _hover_speed_scope(scope, models, months, calendar, now, omitted)
    target.update(as_of_ms=int(now.timestamp() * 1000), months=months, project_available=available,
                  partial=omitted is not None, scopes=views)


def _decode_speed(con, session_id, hover_speed=None):
    deadline = time.monotonic() + 1.0
    now = _comparison_now()
    ranges = {key: _speed_range() for key in ('recent', 'today', '7d', '30d')}
    empty = {'speed_tps': None, 'sample_id': None, 'sample_at_ms': None, 'performance': None,
             'speed_ranges': ranges}
    columns = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_message_rows)')}
    if not {'session_id', 'role', 'id', 'data_json'} <= columns:
        return empty
    stamp = 'created_at_ms' if 'created_at_ms' in columns else '0'
    turn_column = 'message.turn_id' if 'turn_id' in columns else 'NULL'
    sql = f"""
        SELECT message.id, recent.sample_at_ms, {_DECODE_METRICS}, {_REQUEST_METRIC}, {turn_column}, {_THINKING_METRIC}
        FROM (
            SELECT id, {stamp} AS sample_at_ms FROM local_runtime_message_rows
            WHERE session_id = ? COLLATE BINARY AND role = 'assistant' COLLATE BINARY AND {stamp} <= ?
            ORDER BY sample_at_ms DESC, id DESC LIMIT 129
        ) AS recent
        JOIN local_runtime_message_rows AS message ON message.id = recent.id
        WHERE message.session_id = ? COLLATE BINARY AND message.role = 'assistant' COLLATE BINARY
        ORDER BY recent.sample_at_ms DESC, recent.id DESC
    """
    samples = []
    sample_turn = {}
    sample_thinking_ms = None
    limited = False
    try:
        rows = con.execute(sql, (session_id, int(now.timestamp() * 1000), session_id))
        for index, (row_id, created, output, decode_ms, duration_ms, turn_id, thinking_ms) in enumerate(rows):
            if index == 128:
                limited = True
                break
            if type(row_id) is not int or row_id <= 0 or type(created) is not int or created < 0:
                continue
            rate = _measured_speed(output, decode_ms)
            if rate is not None:
                if not samples:
                    sample_turn = _turn_field(turn_id, 'sample_turn_id')
                    if type(thinking_ms) is int and 0 <= thinking_ms < 2**53:
                        sample_thinking_ms = thinking_ms
                samples.append((row_id, created, output, decode_ms, duration_ms, rate))
                if len(samples) == 16:
                    break
    except sqlite3.OperationalError as exc:
        if 'no such function: json_' not in str(exc).lower():
            raise
        return empty
    if 'created_at_ms' in columns:
        ranges.update(_dated_speed_ranges(con, session_id, now, deadline))
        if hover_speed is not None:
            _populate_hover_speed(con, session_id, columns, now, deadline, hover_speed)
    ranges['recent']['partial'] = limited
    if not samples:
        return empty
    row_id, created, output, decode_ms, duration_ms, rate = samples[0]
    details = _sample_details(con, session_id, row_id, output) if sample_turn else {'model': None}
    if sample_thinking_ms is not None:
        details['thinking_duration_ms'] = sample_thinking_ms
    duration_ms = _request_duration(duration_ms, decode_ms)
    aggregate = usage_stats.aggregate_requests(
        {'outputTokens': output_count, 'reasoningTokens': 0, 'tokPerSec': speed, 'genMs': elapsed}
        for _, _, output_count, elapsed, _, speed in samples)
    average = 1000 * aggregate['ratedOutput'] / aggregate['genMs']
    recent = _speed_range([(item[1], item[2], item[3], item[5]) for item in samples],
                          samples[-1][1] if 'created_at_ms' in columns else None,
                          created if 'created_at_ms' in columns else None, limited)
    ranges['recent'] = recent
    return {**sample_turn, 'speed_ranges': ranges, 'speed_tps': rate, 'sample_id': row_id, 'sample_at_ms': created, 'performance': {
        **details, 'output_tokens': output, 'decode_ms': decode_ms, 'duration_ms': duration_ms,
        'average_tps': average if math.isfinite(average) else None,
        'history': [sample[5] for sample in reversed(samples)],
    }}


def _history_authorize(action, table, column, database, source):
    if action == sqlite3.SQLITE_READ and database == 'main' and source is None:
        if table == 'local_runtime_sessions' and column in (
                'session_id', 'project_id', 'is_default_workspace', 'project_workspace_dir', 'workspace_dir'):
            return sqlite3.SQLITE_OK
        if table == 'local_runtime_projects' and column in ('project_id', 'display_name', 'workspace_dir'):
            return sqlite3.SQLITE_OK
    return _authorize(action, table, column, database, source)


def _dashboard_authorize(action, table, column, database, source):
    if action == sqlite3.SQLITE_READ and database == 'main' and source is None:
        if table == 'local_runtime_message_rows' and column in ('id', 'session_id', 'role', 'turn_id', 'created_at_ms', 'data_json'):
            return sqlite3.SQLITE_OK
    return _history_authorize(action, table, column, database, source)


def _route_authorize(action, table, column, database, source):
    if (action == sqlite3.SQLITE_READ and database == 'main' and source is None
            and table == 'local_runtime_sessions' and column in ('parent_session_id', 'columnar_version')):
        return sqlite3.SQLITE_OK
    return _dashboard_authorize(action, table, column, database, source)


def _recent_turns(con, columns, session_id, max_id=None):
    if 'turn_id' not in columns:
        return None, None
    query = f'SELECT turn_id FROM {TABLE} WHERE session_id = ? COLLATE BINARY'
    params = [session_id]
    if max_id is not None:
        query += ' AND id <= ?'
        params.append(max_id)
    order = ' ORDER BY ts DESC,id DESC LIMIT 1'
    latest = con.execute(query + order, params).fetchone()
    if not latest or not isinstance(latest[0], str) or not latest[0].strip():
        return None, None
    previous = con.execute(query + ' AND (turn_id IS NULL OR turn_id <> ? COLLATE BINARY)' + order,
                           (*params, latest[0])).fetchone()
    if not previous or not isinstance(previous[0], str) or not previous[0].strip():
        return latest[0], None
    return latest[0], previous[0]


def _turn_timing(con, session_id, turn_id):
    """同轮助手行单次投影。计时窗口可能重叠，单独记覆盖；不推断首字、工具或墙钟时间。"""
    columns = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_message_rows)')}
    if not {'session_id', 'turn_id', 'role', 'data_json'} <= columns:
        return None
    sql = f"""SELECT {_DECODE_METRICS}, {_REQUEST_METRIC}, {_THINKING_METRIC}
              FROM local_runtime_message_rows WHERE session_id = ? COLLATE BINARY
              AND turn_id = ? COLLATE BINARY AND role = 'assistant' COLLATE BINARY"""
    timing = dict(assistant_rows=0, request_ms=None, request_samples=0, average_request_ms=None,
                  thinking_duration_ms=None, thinking_samples=0, total_decode_ms=None, decode_samples=0)

    def samples():
        for output, decode, request, thinking in con.execute(sql, (session_id, turn_id)):
            timing['assistant_rows'] += 1
            measured_decode = type(decode) in (int, float) and 0 <= decode < 2**53
            if measured_decode:
                timing['decode_samples'] += 1
                timing['total_decode_ms'] = (timing['total_decode_ms'] or 0) + decode
            request = _request_duration(request, decode if measured_decode else 0)
            if request is not None and request > 0:
                timing['request_samples'] += 1
                timing['request_ms'] = (timing['request_ms'] or 0) + request
            if type(thinking) is int and 0 <= thinking < 2**53:
                timing['thinking_samples'] += 1
                timing['thinking_duration_ms'] = (timing['thinking_duration_ms'] or 0) + thinking
            rate = _measured_speed(output, decode)
            if rate is not None:
                yield {'outputTokens': output, 'reasoningTokens': 0, 'tokPerSec': rate, 'genMs': decode}

    try:
        speed = usage_stats.aggregate_requests(samples())
    except sqlite3.OperationalError as exc:
        if 'no such function: json_' in str(exc).lower():
            return None
        raise
    if not timing['assistant_rows']:
        return None
    if timing['request_samples']:
        timing['average_request_ms'] = timing['request_ms'] / timing['request_samples']
    # The legacy decode_ms and average_tps refer only to valid output/decode pairs.
    rated = speed['rated']
    timing.update(samples=rated, output_tokens=speed['ratedOutput'] if rated else None,
                  decode_ms=speed['genMs'] if rated else None, peak_tps=speed['peak'],
                  average_tps=1000 * speed['ratedOutput'] / speed['genMs'] if rated else None)
    return timing


def _turn_totals(con, columns, session_id, turn_id):
    if turn_id is None:
        return None
    match = 'session_id = ? COLLATE BINARY AND turn_id = ? COLLATE BINARY'
    totals = _dashboard_totals(con, columns, match, (session_id, turn_id))
    identity = _turn_field(turn_id)
    timing = _turn_timing(con, session_id, turn_id) if identity else None
    if timing:
        totals['timing'] = timing
        if timing['peak_tps'] is not None:
            totals['peak_tps'] = timing['peak_tps']
    return {**totals, **identity, 'decode_ms': timing['decode_ms'] if timing else None,
            'speed_tps': timing['average_tps'] if timing else None}


_HOVER_MODEL_LIMIT = 128
_PUBLIC_MODEL_FIELDS = ('model', 'total_tokens', 'rows', 'average_tps')


def _dashboard_models(con, columns, dashboard, session_id, project_id, latest, bounds, hover_models=None):
    scopes = {'session': 1, 'turn': 2, 'today': 4, 'project': 8}
    buckets = {key: {} for key in scopes if dashboard[key] is not None}
    for key in buckets:
        dashboard[key].update(models=[], model_count=None)
    detailed = hover_models is not None
    projects = {}
    if detailed:
        scopes['all'] = 16
        buckets['all'] = {}
        hover_models.update({key: dict(rows=[], total=None, partial=False) for key in scopes})
        hover_models['project_comparison'] = dict(rows=[], total=None, partial=False)
    if 'model' not in columns and not detailed:
        return
    source = _history_source(con, columns)
    flags = ('(CASE WHEN session_id = :sid COLLATE BINARY THEN 1 ELSE 0 END + '
             'CASE WHEN session_id = :sid COLLATE BINARY AND turn_id = :tid COLLATE BINARY THEN 2 ELSE 0 END + '
             'CASE WHEN ts >= :since AND ts < :until THEN 4 ELSE 0 END + '
             'CASE WHEN project_id = :project THEN 8 ELSE 0 END)')
    params = dict(sid=session_id, tid=latest, since=bounds[0], until=bounds[1], project=project_id)
    tokens = 'input_tokens + output_tokens + cache_read_tokens + cache_write_tokens'
    if detailed and {'session_id', 'project_id'} <= {row[1] for row in con.execute('PRAGMA table_info(local_runtime_sessions)')}:
        fields = ', '.join(_sum_fields(columns)[:5])
        sql = (f'SELECT project_id, {fields}, COUNT(*) OVER () AS group_count FROM {source} '
               'WHERE project_id IS NOT NULL GROUP BY project_id '
               f'ORDER BY CASE WHEN COUNT({tokens}) = COUNT(*) THEN SUM({tokens}) END DESC, '
               'project_id COLLATE BINARY LIMIT ?')
        total = 0
        for row in con.execute(sql, (_HOVER_MODEL_LIMIT,)):
            item = _with_total(row)
            total = item.pop('group_count')
            item.update(average_tps=None, request_ms=None, samples=0, request_samples=0)
            projects[item['project_id']] = item
        _attach_project_names(con, list(projects.values()))
        hover_models['project_comparison'].update(rows=list(projects.values()), total=total,
                                                  partial=total > len(projects))
    if 'model' not in columns:
        buckets.clear()
    components = (*_TOTALS[:4], 'cost_usd') if detailed else ()
    extra = ''.join(f', CASE WHEN COUNT({name}) = COUNT(*) THEN SUM({name}) END' for name in components)
    if detailed:
        components += ('cost_est_usd',)
        extra += f', CASE WHEN COUNT({_ESTIMATE}) = COUNT(*) THEN SUM({_ESTIMATE}) END'
        flags = f'({flags} + 16)'
    sql = (f'SELECT model COLLATE BINARY, {flags} AS mask, COUNT(*){extra}, '
           f'CASE WHEN COUNT({tokens}) = COUNT(*) THEN SUM({tokens}) END FROM {source} '
           'WHERE mask <> 0 GROUP BY 1,2')
    for model, mask, count, *amounts in con.execute(sql, params) if buckets else ():
        if not _valid_model(model):
            if not detailed:
                continue
            model = None
        for key, bucket in buckets.items():
            if mask & scopes[key]:
                entry = bucket.setdefault(model, dict(model=model, rows=0, average_tps=None))
                entry['rows'] += count
                for name, amount in zip((*components, 'total_tokens'), amounts):
                    previous = entry.get(name, 0)
                    entry[name] = None if previous is None or amount is None else previous + amount
    selected = set()
    for key, bucket in buckets.items():
        ordered = sorted(bucket.values(), key=lambda item: (item['total_tokens'] is None,
                                                           -(item['total_tokens'] or 0), item['model'] is None,
                                                           item['model']))
        if detailed:
            visible = ordered[:_HOVER_MODEL_LIMIT]
            for item in visible:
                if item['cost_est_usd'] is not None:
                    item['cost_est_usd'] = round(item['cost_est_usd'], 8)
            hover_models[key].update(rows=visible, total=len(ordered), partial=len(ordered) > len(visible))
            selected.update(item['model'] for item in visible if item['model'] is not None)
        if key != 'all':
            known = [item for item in ordered if item['model'] is not None]
            public = [{field: item[field] for field in _PUBLIC_MODEL_FIELDS} for item in known[:3]]
            dashboard[key].update(models=public, model_count=len(known) if known or not dashboard[key]['rows'] else None)
            selected.update(item['model'] for item in public)
    if not (selected or projects) or 'turn_id' not in columns:
        return
    message_columns = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_message_rows)')}
    if not {'session_id', 'turn_id', 'role', 'data_json'} <= message_columns:
        return
    params.update({f'model{index}': name for index, name in enumerate(sorted(selected))})
    names = ','.join(f':model{index}' for index in range(len(selected)))
    wanted = [f'chosen COLLATE BINARY IN ({names})'] if selected else []
    if projects:
        params.update({f'project{index}': name for index, name in enumerate(projects)})
        ids = ','.join(f':project{index}' for index in range(len(projects)))
        wanted.append(f'pid IN ({ids})')
    request = _REQUEST_METRIC if projects else 'NULL AS measured_request'
    sql = f'''SELECT chosen, mask, produced, MIN(measured_ms), pid, MIN(measured_request)
              FROM (SELECT session_id COLLATE BINARY AS usage_sid, turn_id COLLATE BINARY AS usage_tid,
                           output_tokens AS produced, MIN(model) AS chosen, MIN({flags}) AS mask, MIN(project_id) AS pid
                    FROM {source} WHERE TRIM(turn_id) <> '' AND TRIM(session_id) <> '' AND output_tokens > 0
                    GROUP BY 1,2,3 HAVING COUNT(*) = 1 AND mask <> 0 AND ({' OR '.join(wanted)}))
              JOIN (SELECT session_id, turn_id, {_DECODE_METRICS}, {request} FROM local_runtime_message_rows
                    WHERE role = 'assistant' COLLATE BINARY)
                ON usage_sid = session_id COLLATE BINARY AND usage_tid = turn_id COLLATE BINARY
               AND produced = measured_output
              GROUP BY usage_sid, usage_tid, produced HAVING COUNT(*) = 1'''
    measurements = {}
    project_measurements = {}
    try:
        for model, mask, output, elapsed, pid, duration in con.execute(sql, params):
            rate = _measured_speed(output, elapsed)
            if rate is None:
                continue
            if pid in projects:
                _add_measurement(project_measurements, pid, output, elapsed, rate,
                                 _request_duration(duration, elapsed), None)
            if model not in selected:
                continue
            for key in buckets:
                if mask & scopes[key]:
                    sums = measurements.setdefault((key, model), [0, 0])
                    sums[0] += output
                    sums[1] += elapsed
    except sqlite3.OperationalError as exc:
        if 'no such function: json_' in str(exc).lower():
            return
        raise
    for (key, model), (output, elapsed) in measurements.items():
        buckets[key][model]['average_tps'] = 1000 * output / elapsed
    for pid, measured in project_measurements.items():
        projects[pid].update(samples=measured['samples'], request_ms=measured['request_ms'],
                             request_samples=measured['request_samples'],
                             average_tps=1000 * measured['output_tokens'] / measured['decode_ms'])
    for key, bucket in buckets.items():
        if key != 'all':
            for item in dashboard[key]['models']:
                item['average_tps'] = bucket[item['model']]['average_tps']


def _dashboard(con, session_id, *, hover_models=None, hover_speed=None):
    """所有用量取同一只读快照。扩展列仅供内部固定 SQL 使用。"""
    with _report_snapshot(con, with_speed=True) as columns:
        where = 'session_id = ? COLLATE BINARY'
        session = _dashboard_totals(con, columns, where, (session_id,))
        bounds = local_day_bounds()
        today = _dashboard_totals(con, columns, 'ts >= ? AND ts < ?', bounds)
        latest, previous = _recent_turns(con, columns, session_id)
        project_id = _current_project(con, session_id)
        dashboard = {**_turn_field(latest), 'session': session, 'turn': _turn_totals(con, columns, session_id, latest),
                     'previous_turn': _turn_totals(con, columns, session_id, previous),
                     'today': today, 'project': _project(con, columns, project_id),
                     'all_projects': _dashboard_totals(con, columns, '1', ()),
                     **_decode_speed(con, session_id, hover_speed)}
        _dashboard_models(con, columns, dashboard, session_id, project_id, latest, bounds, hover_models)
        return dashboard


def _history_source(con, columns):
    projection = [f'u.{name}' if name in columns else f'NULL AS {name}' for name in sorted(_ALLOWED)]
    return (f"(SELECT {', '.join(projection)}, p.project_id FROM {TABLE} AS u "
            f"LEFT JOIN ({_project_map(con)}) AS p ON u.session_id = p.sid COLLATE BINARY)")


def _calendar_bounds(days, now=None):
    current = now if now is not None else datetime.now()
    today, tomorrow = local_day_bounds(current)
    # Subtract calendar dates before converting each local midnight to epoch time.
    start = today if days == 1 else local_day_bounds(current - timedelta(days=days - 1))[0]
    return start, today, tomorrow


def _custom_dates(start_date, end_date):
    if not all(isinstance(value, str) and len(value) == 10 for value in (start_date, end_date)):
        raise ValueError('start_date and end_date required together')
    try:
        start = datetime.strptime(start_date, '%Y-%m-%d')
        end = datetime.strptime(end_date, '%Y-%m-%d')
        count = (end - start).days + 1
        if start.date().isoformat() != start_date or end.date().isoformat() != end_date or not 1 <= count <= MAX_REPORT_DAYS:
            raise ValueError('invalid date interval')
        return (int(start.timestamp() * 1000), int(end.timestamp() * 1000),
                int((end + timedelta(days=1)).timestamp() * 1000), count)
    except (ValueError, OSError, OverflowError):
        raise ValueError('invalid date interval') from None


def _valid_exact_id(value):
    return isinstance(value, str) and 1 <= len(value) <= 256 and value.isprintable() and bool(value.strip())


def validate_insights(*, days=30, search='', after=None, range='all', limit=50, start_date=None, end_date=None,
                      models=None, show_cost=True, project_id=None, session_exact=None,
                      agent_exact=None, main_only=False, turn_exact=None):
    if any(item is not None and not _valid_exact_id(item) for item in (session_exact, agent_exact, turn_exact)):
        raise ValueError('invalid exact ID')
    if type(main_only) is not bool or (main_only and agent_exact is not None):
        raise ValueError('invalid agent filter')
    if project_id is not None and (not isinstance(project_id, str) or not 1 <= len(project_id) <= 19
                                   or not project_id.isascii() or not project_id.isdigit()
                                   or project_id.startswith('0') or int(project_id) >= 2**63):
        raise ValueError('invalid project ID')
    if type(show_cost) is not bool:
        raise ValueError('invalid display option')
    if type(days) is not int or not 1 <= days <= MAX_REPORT_DAYS:
        raise ValueError(f'days must be 1..{MAX_REPORT_DAYS}')
    if type(limit) is not int or not 1 <= limit <= 50:
        raise ValueError('limit must be 1..50')
    if range not in ('all', 'session', 'project', 'turn', 'previous_turn'):
        raise ValueError('invalid range')
    if not isinstance(search, str) or len(search) > 128 or not search.isprintable():
        raise ValueError('invalid search')
    if models is not None and (not isinstance(models, list) or len(models) > 32 or any(
            value is not None and (not isinstance(value, str) or len(value) > 256 or not value.isprintable())
            for value in models)):
        raise ValueError('invalid models')
    if after is not None and (not isinstance(after, (tuple, list)) or len(after) != 2 or
                              not all(type(item) is int and 0 <= item < 2**53 for item in after)):
        raise ValueError('invalid cursor')
    if start_date is not None or end_date is not None:
        return _custom_dates(start_date, end_date)
    return None


def _record_fields():
    return ['id', 'ts', 'session_id', 'project_id', 'agent_name', 'turn_id', 'model', *_TOTALS,
              '1 AS rows', 'ts AS first_ms', 'ts AS last_ms',
              "CASE WHEN TRIM(session_id) <> '' THEN 1 END AS sessions",
              "CASE WHEN TRIM(session_id) <> '' AND TRIM(turn_id) <> '' THEN 1 END AS turns",
              f'ROUND({_ESTIMATE}, 8) AS cost_est_usd']


def _records(con, source, where, params, limit):
    fields = _record_fields()
    sql = f"SELECT {', '.join(fields)} FROM {source} WHERE {where} ORDER BY ts DESC,id DESC LIMIT ?"
    rows = [_with_total(row) for row in con.execute(sql, (*params, limit))]
    return _attach_project_names(con, rows)


_GROUPS = {
    'days': ("date(ts / 1000, 'unixepoch', 'localtime')", 'day'),
    'hours': ("CAST(strftime('%H', ts / 1000, 'unixepoch', 'localtime') AS INTEGER)", 'hour'),
    # 从绝对时间减去当地小时内的偏移。夏令时回拨后的同一钟点仍有独立的桶。
    'hourly': ("ts - ts % 60000 - 60000 * CAST(strftime('%M', ts / 1000, 'unixepoch', 'localtime') AS INTEGER)",
               'bucket_ms'),
    'projects': ('project_id', 'project_id'), 'models': ('model', 'model'),
    'sessions': ('session_id', 'session_id'), 'agents': ('agent_name', 'agent_name'),
}


def _grouped(con, source, fields, where, params, group, limit, *, recent=False):
    expr, name = _GROUPS[group]
    order = '1' if group in ('days', 'hours', 'hourly') else ('last_ms DESC, 1' if recent else 'sort_tokens DESC, 1')
    sql = (f"SELECT {expr} COLLATE BINARY AS {name}, {fields} FROM {source} WHERE {where} "
           f"GROUP BY 1 ORDER BY {order} LIMIT ?")
    rows = [_with_total(row) for row in con.execute(sql, (*params, limit))]
    return _attach_project_names(con, rows) if group == 'projects' else rows


def _history_speed(con, source, where, params, scope, search, columns, groups, latest,
                   selected=None, snapshot=None, project_id=None, session_exact=None, strict_match=False):
    """按快照内完整键集合判断归属，筛选只决定哪些样本进入报告。"""
    arguments = params[:2]
    conditions = ['created_at_ms >= ?', 'created_at_ms < ?']
    by_turn = scope in ('turn', 'previous_turn')
    if scope == 'session' or by_turn:
        conditions.append('session_id = ? COLLATE BINARY')
        arguments.append(params[2])
        if by_turn:
            if params[3] is None:
                return None
            conditions.append('turn_id = ? COLLATE BINARY')
            arguments.append(params[3])
    elif scope == 'project':
        conditions.append(f'session_id COLLATE BINARY IN (SELECT sid FROM ({_project_map(con)}) WHERE project_id = ?)')
        arguments.append(params[2])
    if project_id is not None:
        conditions.append(f'session_id COLLATE BINARY IN (SELECT sid FROM ({_project_map(con)}) WHERE project_id = ?)')
        arguments.append(project_id)
    if session_exact is not None:
        conditions.append('session_id = ? COLLATE BINARY')
        arguments.append(session_exact)
    candidates = None
    if 'turn_id' in columns:
        ceiling = 'id <= ? AND ' if snapshot else ''
        candidates = f'''SELECT session_id COLLATE BINARY AS sid, turn_id COLLATE BINARY AS tid,
                                output_tokens AS produced, COUNT(*) AS matches,
                                MIN(model) AS selected_model, MIN(id) AS selected_id,
                                MIN(project_id) AS selected_project, MIN(agent_name) AS selected_agent
                         FROM {source}
                         WHERE {ceiling}(session_id COLLATE BINARY, turn_id COLLATE BINARY, output_tokens) IN (
                             SELECT session_id, turn_id, output_tokens FROM {source}
                             WHERE {where} AND TRIM(turn_id) <> '' AND TRIM(session_id) <> '')
                         GROUP BY 1, 2, 3'''
        if snapshot:
            params = [snapshot['max_id'], *params]
    elif search or selected or strict_match:
        return None
    return _measured_history(con, conditions, arguments, require_turn=bool(search or selected) or by_turn or strict_match,
                             strict_match=strict_match,
                             candidates=candidates, filters=params, search=search, groups=groups, latest=latest,
                             max_message_id=snapshot['max_message_id'] if snapshot else None,
                             selected=selected, with_percentiles=snapshot is None)


_PERCENTILE_MIN_SAMPLES = {10: 20, 50: 5, 95: 20}


def _measured_percentiles(values):
    """按用量详情的样本门槛逐项计算最近秩分位数，样本不足时保留空值。"""
    values.sort()
    size = len(values)
    result = {'samples': size}
    for percent, minimum in _PERCENTILE_MIN_SAMPLES.items():
        result[f'p{percent}'] = values[(size * percent - 1) // 100] if size >= minimum else None
    return result


def _add_measurement(bucket, key, output, elapsed, rate, request, thinking):
    if key is None:
        return
    if key not in bucket:
        bucket[key] = dict(samples=0, peak_tps=0, output_tokens=0, decode_ms=0,
                           request_ms=None, request_samples=0, thinking_duration_ms=None, thinking_samples=0)
    item = bucket[key]
    item['samples'] += 1
    item['peak_tps'] = max(item['peak_tps'], rate)
    item['output_tokens'] += output
    item['decode_ms'] += elapsed
    if request is not None:
        item['request_samples'] += 1
        item['request_ms'] = (item['request_ms'] or 0) + request
    if thinking is not None:
        item['thinking_samples'] += 1
        item['thinking_duration_ms'] = (item['thinking_duration_ms'] or 0) + thinking


def _group_key(group):
    return {'records': 'id', 'cost': 'model'}.get(group) or _GROUPS[group][1]


def _attach_performance(items, group, bucket):
    column = _group_key(group)
    for item in items:
        item['performance'] = bucket.get(item[column])


def _measured_history(con, conditions, arguments, *, require_turn, candidates=None, filters=(),
                      search='', groups=None, latest=None, selected=None, with_percentiles=False,
                      max_message_id=None, strict_match=False):
    columns = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_message_rows)')}
    if not {'id', 'session_id', 'role', 'created_at_ms', 'data_json'} <= columns:
        return None
    if require_turn and 'turn_id' not in columns:
        return None
    turn_column = 'turn_id' if 'turn_id' in columns else 'NULL'
    join = ''
    attribution = 'NULL, NULL, NULL, NULL, NULL'
    ceiling = ' AND id <= ?' if max_message_id is not None else ''
    projected = f'''SELECT id, created_at_ms, session_id, {turn_column} AS turn_id,
                           {_DECODE_METRICS}, {_REQUEST_METRIC}, {_THINKING_METRIC}
                    FROM local_runtime_message_rows WHERE role = 'assistant' COLLATE BINARY{ceiling}'''
    if max_message_id is not None:
        arguments = [max_message_id, *arguments]
    if candidates and 'turn_id' in columns:
        projected = f'''SELECT *, COUNT(*) OVER (PARTITION BY session_id COLLATE BINARY,
                              turn_id COLLATE BINARY, measured_output) AS message_matches FROM ({projected})'''
        join = f'''{'INNER' if search or strict_match else 'LEFT'} JOIN ({candidates}) AS matched
                   ON matched.sid = samples.session_id COLLATE BINARY
                  AND matched.tid = samples.turn_id COLLATE BINARY
                  AND matched.produced = samples.measured_output'''
        arguments = [*arguments, *filters]
        attribution = ('matched.matches * samples.message_matches, matched.selected_model, matched.selected_id, '
                       'matched.selected_project, matched.selected_agent')
    sql = f'''SELECT created_at_ms, session_id, turn_id, measured_output, measured_ms,
                     measured_request, thinking_ms, {attribution}
              FROM (SELECT * FROM ({projected}) WHERE {" AND ".join(conditions)}) AS samples
              {join} ORDER BY created_at_ms, id'''
    trend = deque(maxlen=32)
    distribution = {'speed_tps': [], 'decode_ms': [], 'request_ms': []} if with_percentiles else None
    latest_samples = deque(maxlen=16)
    latest_key = None
    if latest and isinstance(latest['turn_id'], str) and latest['turn_id'].strip():
        latest_key = latest['session_id'], latest['turn_id']
    groups = groups or {}
    counts = dict(attributed_samples=0, ambiguous_samples=0, unmatched_samples=0,
                  latest_turn_samples=0, request_samples=0, request_ms=None,
                  thinking_samples=0, thinking_duration_ms=None)

    def samples():
        for (stamp, sid, turn, output, elapsed, request, thinking, matches, model,
             row_id, project, agent) in con.execute(sql, arguments):
            # The snapshot establishes both match counts before any report filter is applied.
            if (strict_match and matches != 1) or (selected and (matches != 1 or model not in selected)):
                continue
            rate = _measured_speed(output, elapsed)
            if rate is None:
                continue
            request = _request_duration(request, elapsed)
            if type(thinking) is int and 0 <= thinking < 2**53:
                counts['thinking_samples'] += 1
                counts['thinking_duration_ms'] = (counts['thinking_duration_ms'] or 0) + thinking
            else:
                thinking = None
            if distribution is not None:
                distribution['speed_tps'].append(rate)
                distribution['decode_ms'].append(elapsed)
                if request is not None:
                    distribution['request_ms'].append(request)
            if request is not None:
                counts['request_samples'] += 1
                counts['request_ms'] = (counts['request_ms'] or 0) + request
            if matches == 1 and groups:
                keys = {'model': model if _valid_model(model) else None, 'session_id': sid,
                        'project_id': project, 'agent_name': agent, 'id': row_id}
                for group, bucket in groups.items():
                    _add_measurement(bucket, keys[_group_key(group)], output, elapsed, rate, request, thinking)
            if matches == 1 and _valid_model(model):
                state = 'matched'
                counts['attributed_samples'] += 1
            else:
                model = None
                state = 'ambiguous' if matches and matches > 1 else 'unmatched'
                counts[state + '_samples'] += 1
            if latest_key == (sid, turn):
                counts['latest_turn_samples'] += 1
                latest_samples.append(dict(at_ms=stamp, output_tokens=output, decode_ms=elapsed,
                                           request_ms=request, speed_tps=rate, model=model, attribution=state))
            trend.append(rate)
            yield {'outputTokens': output, 'reasoningTokens': 0, 'tokPerSec': rate, 'genMs': elapsed}

    try:
        totals = usage_stats.aggregate_requests(samples())
    except sqlite3.OperationalError as error:
        if 'no such function: json_' in str(error).lower():
            return None
        raise
    if not totals['rated']:
        return None
    if distribution is not None:
        counts['percentiles'] = {name: _measured_percentiles(values) for name, values in distribution.items()}
    counts['average_request_ms'] = counts['request_ms'] / counts['request_samples'] if counts['request_samples'] else None
    for bucket in groups.values():
        for performance in bucket.values():
            performance['average_tps'] = 1000 * performance['output_tokens'] / performance['decode_ms']
            performance['average_request_ms'] = (performance['request_ms'] / performance['request_samples']
                                                 if performance['request_samples'] else None)
    return {**counts, 'latest_turn': list(latest_samples),
            'samples': totals['rated'], 'average_tps': 1000 * totals['ratedOutput'] / totals['genMs'],
            'peak_tps': totals['peak'], 'output_tokens': totals['ratedOutput'], 'decode_ms': totals['genMs'],
            'history': list(trend)}


RANK_GROUPS = ('models', 'projects', 'sessions', 'agents', 'cost', 'records')
RANK_COLUMNS = {'tokens': 'total_tokens', 'calls': 'rows', 'cost': 'cost_est_usd', 'actual': 'cost_usd',
                'input': 'input_tokens', 'output': 'output_tokens', 'cache_read': 'cache_read_tokens',
                'cache_write': 'cache_write_tokens', 'reasoning': 'reasoning_tokens', 'turns': 'turns',
                'sessions': 'sessions', 'first_ms': 'first_ms', 'last_ms': 'last_ms', 'name': 'name'}
RANK_MEASUREMENTS = {'speed': 'average_tps', 'decode': 'decode_ms', 'request': 'request_ms',
                     'avg_request': 'average_request_ms', 'thinking': 'thinking_duration_ms',
                     'samples': 'samples', 'measured_output': 'output_tokens'}
RANK_SORTS = (*RANK_COLUMNS, *RANK_MEASUREMENTS)


def _validate_snapshot(snapshot):
    required = {'since_ms', 'until_ms', 'max_id'}
    if (not isinstance(snapshot, dict) or not required <= snapshot.keys() <= required | {'max_message_id', 'sampled_at_ms'}
            or not all(type(value) is int and 0 <= value < 2**53 for value in snapshot.values())
            or snapshot.get('sampled_at_ms', 0) > 8640000000000000):
        raise ValueError('invalid snapshot')
    try:
        since = datetime.fromtimestamp(snapshot['since_ms'] / 1000)
        until = datetime.fromtimestamp(snapshot['until_ms'] / 1000)
    except (ValueError, OverflowError, OSError):
        raise ValueError('invalid snapshot dates') from None
    if (not 1 <= (until.date() - since.date()).days <= MAX_REPORT_DAYS
            or since.time() != datetime.min.time() or until.time() != datetime.min.time()):
        raise ValueError('invalid snapshot window')


def validate_ranking(*, group, sort='tokens', direction='desc', offset=0, snapshot=None, limit=50, **options):
    if group not in RANK_GROUPS or sort not in RANK_SORTS or direction not in ('asc', 'desc'):
        raise ValueError('invalid ranking')
    if not options.get('show_cost', True) and (group == 'cost' or sort in ('cost', 'actual')):
        raise ValueError('costs hidden')
    if type(offset) is not int or not 0 <= offset < 2**53 or type(limit) is not int or not 1 <= limit <= 5001:
        raise ValueError('invalid page')
    if 'after' in options:
        raise ValueError('ranking requires offset')
    if snapshot is not None:
        _validate_snapshot(snapshot)
    custom = validate_insights(**options)
    if snapshot and custom and (snapshot['since_ms'], snapshot['until_ms']) != (custom[0], custom[2]):
        raise ValueError('snapshot does not match dates')
    return custom


def _ranking_snapshot(con, custom, days, snapshot, now):
    if snapshot is None:
        since, _, until = custom[:3] if custom else _calendar_bounds(days, now)
        snapshot = dict(since_ms=since, until_ms=until, sampled_at_ms=int(now.timestamp() * 1000),
                        max_id=con.execute(f'SELECT COALESCE(MAX(id),0) FROM {TABLE}').fetchone()[0])
    if 'max_message_id' not in snapshot:
        message_id = 0
        message_columns = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_message_rows)')}
        if {'id', 'role'} <= message_columns:
            row = con.execute("SELECT id FROM local_runtime_message_rows WHERE role = 'assistant' COLLATE BINARY "
                              "ORDER BY id DESC LIMIT 1").fetchone()
            message_id = row[0] if row else 0
        snapshot = dict(snapshot, max_message_id=message_id)
    _validate_snapshot(snapshot)
    return snapshot


# The SDK routes a child as {sessionId: root, agentId: childSessionId}.
# The accounting table's agent_name is a grouping name shared by many agents.
# A NULL parent is authoritative only on a migrated (v3) session row.
_VERIFIED_ROOTS = """SELECT session_id COLLATE BINARY FROM local_runtime_sessions
                     GROUP BY session_id COLLATE BINARY
                     HAVING COUNT(*) = 1 AND columnar_version = 3 AND parent_session_id IS NULL
                            AND minimax_valid_id(session_id)"""


def _route_root(con, sid):
    # Match ExtensionTurnObserver.MAX_PARENT_DEPTH. Resolve only this chain, once per report.
    seen = set()
    for _ in range(9):
        if not _valid_exact_id(sid) or sid in seen:
            break
        seen.add(sid)
        rows = con.execute('SELECT columnar_version, parent_session_id FROM local_runtime_sessions '
                           'WHERE session_id = ? COLLATE BINARY LIMIT 2', (sid,)).fetchall()
        if len(rows) != 1 or rows[0][0] != 3:
            break
        if rows[0][1] is None:
            return sid
        sid = rows[0][1]
    raise AgentUnavailable()


def _report_identity(con, columns, scope, session_id, session_exact, agent_exact, main_only, turn_exact):
    if (turn_exact is not None or main_only) and 'turn_id' not in columns:
        raise TurnUnavailable()
    if not main_only and agent_exact is None:
        return session_id, session_exact
    metadata = {row[1] for row in con.execute('PRAGMA table_info(local_runtime_sessions)')}
    if not {'session_id', 'parent_session_id', 'columnar_version'} <= metadata:
        raise AgentUnavailable()
    if main_only:
        anchor = session_exact or (session_id if scope in ('session', 'turn', 'previous_turn') else None)
        if anchor is not None:
            _route_root(con, anchor)
        elif con.execute(_VERIFIED_ROOTS + ' LIMIT 1').fetchone() is None:
            raise AgentUnavailable()
        return session_id, session_exact
    root = _route_root(con, agent_exact)
    if agent_exact == root:
        raise AgentUnavailable()
    # Either the SDK root or an explicit child drill-down can select this agent.
    # Keep conflicting IDs unchanged so the SQL intersection stays empty.
    if scope == 'session' and session_id == root:
        session_id = agent_exact
    if session_exact is None or session_exact == root:
        session_exact = agent_exact
    return session_id, session_exact


def _report_filter(con, columns, session_id, scope, search, models, since, until, max_id=None,
                   project_id=None, session_exact=None, agent_exact=None, main_only=False, turn_exact=None):
    where, params = 'ts >= ? AND ts < ?', [since, until]
    if scope in ('session', 'turn', 'previous_turn'):
        where += ' AND session_id = ? COLLATE BINARY'
        params.append(session_id)
        if scope != 'session':
            latest, previous = _recent_turns(con, columns, session_id, max_id)
            where += ' AND turn_id = ? COLLATE BINARY'
            params.append(latest if scope == 'turn' else previous)
    elif scope == 'project':
        project = _current_project(con, session_id)
        if project is None:
            raise ProjectUnavailable()
        where += ' AND project_id = ?'
        params.append(project)
    if search:
        targets = ('session_id', 'model', 'turn_id', 'agent_name', 'project_id')
        conditions = [f'instr(lower({key}),lower(?)) > 0' for key in targets]
        search_params = [search] * len(targets)
        project_ids = _search_project_ids(con, search)
        if 0 < len(project_ids) <= 400:
            conditions.append('project_id IN (' + ','.join('?' for _ in project_ids) + ')')
            search_params.extend(project_ids)
        elif project_ids:
            numeric = [pid for pid in project_ids
                       if pid.isascii() and pid.isdigit() and not pid.startswith('0')]
            if numeric:
                conditions.append("instr(?, ',' || project_id || ',') > 0")
                search_params.append(',' + ','.join(numeric) + ',')
        where += ' AND (' + ' OR '.join(conditions) + ')'
        params.extend(search_params)
    if models:
        where += ' AND (' + ' OR '.join('model IS ? COLLATE BINARY' for _ in models) + ')'
        params.extend(models)
    if project_id is not None:
        where += ' AND project_id = ? COLLATE BINARY'
        params.append(project_id)
    if session_exact is not None:
        where += ' AND session_id = ? COLLATE BINARY'
        params.append(session_exact)
    if agent_exact is not None and session_exact != agent_exact:
        where += ' AND session_id = ? COLLATE BINARY'
        params.append(agent_exact)
    if main_only:
        where += (f' AND session_id COLLATE BINARY IN ({_VERIFIED_ROOTS})'
                  ' AND minimax_valid_id(turn_id) AND minimax_valid_id(agent_name)')
    if turn_exact is not None:
        where += ' AND turn_id = ? COLLATE BINARY'
        params.append(turn_exact)
    if max_id is not None:
        where += ' AND id <= ?'
        params.append(max_id)
    return where, params


def _rank_rows(con, source, fields, where, params, group, sort, direction, offset, limit, totals, bucket):
    if group == 'projects' and sort == 'name':
        query = (f'SELECT project_id COLLATE BINARY AS project_id, {fields} '
                 f'FROM {source} WHERE {where} GROUP BY project_id COLLATE BINARY')
        all_items = [_with_total(row) for row in con.execute(query, params)]
        _attach_project_names(con, all_items)
        def project_key(item):
            name = item.get('project_name')
            text = name if isinstance(name, str) and name else item.get('project_id')
            return text.casefold() if isinstance(text, str) else ''
        present = [item for item in all_items if item.get('project_id') is not None]
        absent = [item for item in all_items if item.get('project_id') is None]
        present.sort(key=lambda item: (project_key(item), str(item.get('project_id'))))
        if direction == 'desc':
            present.sort(key=project_key, reverse=True)
        absent.sort(key=project_key)
        ordered = present + absent
        total = len(ordered)
        items = ordered[offset:offset + limit]
        _attach_performance(items, group, bucket)
        return total, items, None
    if group == 'records':
        name = 'model'
        projection = ', '.join(_record_fields())
        projection += ', input_tokens + output_tokens + cache_read_tokens + cache_write_tokens AS sort_tokens'
        query = f'SELECT {projection} FROM {source} WHERE {where}'
        total = totals['rows']
        ties = 'ts DESC, id DESC'
    else:
        name = _GROUPS['models' if group == 'cost' else group][1]
        groups = f'FROM {source} WHERE {where} GROUP BY {name} COLLATE BINARY'
        query = f'SELECT {name} COLLATE BINARY AS {name}, {fields} {groups}'
        total = con.execute(f'SELECT COUNT(*) FROM (SELECT {name} {groups})', params).fetchone()[0]
        ties = f'{name} IS NULL, {name} COLLATE BINARY'
    measured = RANK_MEASUREMENTS.get(sort)
    if measured:
        key = f'minimax_metric({_group_key(group)})'
    else:
        key = {'name': name, 'tokens': 'sort_tokens'}.get(sort, RANK_COLUMNS[sort])
    extra = f', SUM({key}) OVER () AS sum_groups' if sort in ('turns', 'sessions') else ''
    sql = (f'SELECT *{extra} FROM ({query}) ORDER BY {key} IS NULL, {key} COLLATE BINARY '
           f'{direction.upper()}, {ties} LIMIT ? OFFSET ?')
    if measured:
        con.create_function('minimax_metric', 1, lambda value: bucket.get(value, {}).get(measured))
    try:
        items = [_with_total(row) for row in con.execute(sql, (*params, limit, offset))]
    finally:
        if measured:
            con.create_function('minimax_metric', 1, None)
    _attach_performance(items, group, bucket)
    if group in ('projects', 'records'):
        _attach_project_names(con, items)
    if measured:
        denominator = None if sort in ('speed', 'avg_request') else sum(row[measured] or 0 for row in bucket.values())
        return total, items, denominator
    denominator = None
    for item in items:
        denominator = item.pop('sum_groups', None)
    return total, items, denominator if totals.get(key) is not None else None


def _without_cost(data):
    if isinstance(data, list):
        for element in data:
            _without_cost(element)
    elif isinstance(data, dict):
        for key in ('cost_usd', 'cost_est_usd', 'cost_breakdown', 'cost_coverage',
                    'cost_per_request_usd', 'cost_per_million_tokens_usd', 'per_turn_avg_cost_usd'):
            data.pop(key, None)
        for item in data.values():
            _without_cost(item)
    return data


def _trend_window(now, since, until):
    return dict(sampled_at_ms=int(now.timestamp() * 1000), since_ms=since, until_ms=until,
                trend_unit='hour' if until - since <= 48 * 3600000 else 'day')


def ranking(con, session_id, *, group, sort='tokens', direction='desc', offset=0, limit=50, snapshot=None,
            models=None, days=30, range='all', search='', start_date=None, end_date=None, show_cost=True,
            project_id=None, session_exact=None, agent_exact=None, main_only=False, turn_exact=None):
    """同一只读事务内全局排序和汇总。CLI 可读 5001 行用于检测批量导出的截断。"""
    _require_session_id(session_id)
    identity = dict(agent_exact=agent_exact, main_only=main_only, turn_exact=turn_exact)
    custom = validate_ranking(group=group, sort=sort, direction=direction, offset=offset, snapshot=snapshot,
                              limit=limit, days=days, search=search, range=range, models=models,
                              start_date=start_date, end_date=end_date, show_cost=show_cost, project_id=project_id,
                              session_exact=session_exact, **identity)
    with _report_snapshot(con, with_speed=True, show_cost=show_cost,
                          with_routes=main_only or agent_exact is not None) as columns:
        session_id, session_exact = _report_identity(con, columns, range, session_id, session_exact, **identity)
        now = _comparison_now()
        snapshot = _ranking_snapshot(con, custom, days, snapshot, now)
        source = _history_source(con, columns)
        where, params = _report_filter(con, columns, session_id, range, search, models,
                                       snapshot['since_ms'], snapshot['until_ms'], snapshot['max_id'], project_id,
                                       session_exact, **identity)
        fields = ', '.join(_dashboard_fields(columns))
        totals = _with_total(con.execute(f'SELECT {fields} FROM {source} WHERE {where}', params).fetchone())
        bucket = {}
        _history_speed(con, source, where, params, range, search, columns, {group: bucket}, None,
                       models, snapshot, project_id, session_exact, strict_match=any(identity.values()))
        total, items, denominator = _rank_rows(con, source, fields, where, params, group, sort, direction,
                                               offset, limit, totals, bucket)
        metric = 'tokens' if sort in ('name', 'first_ms', 'last_ms') else sort
        if metric not in RANK_MEASUREMENTS and denominator is None:
            denominator = totals[RANK_COLUMNS[metric]]
        for position, item in enumerate(items, offset + 1):
            value = ((item.get('performance') or {}).get(RANK_MEASUREMENTS[metric]) if metric in RANK_MEASUREMENTS
                     else item[RANK_COLUMNS[metric]])
            item.update(position=position, share=value / denominator if value is not None and denominator else None)
        result = dict(group=group, sort=sort, direction=direction, offset=offset, limit=limit, total=total,
                      has_more=offset + len(items) < total, snapshot=snapshot, totals=totals, items=items,
                      **_trend_window(now, snapshot['since_ms'], snapshot['until_ms']))
        # A frozen ranking continues to describe the original read, including its sampling time.
        # Legacy snapshots lack that timestamp and still use the query time.
        if 'sampled_at_ms' in snapshot:
            result['sampled_at_ms'] = snapshot['sampled_at_ms']
        if show_cost:
            _, result['cost_coverage'], _ = _cost_breakdown(con, source, where, params)
        return result if show_cost else _without_cost(result)


def _cost_breakdown(con, source, where, params):
    names = ('input_usd', 'output_usd', 'cache_read_usd', 'cache_write_usd')
    coverage = dict(exact=0, fuzzy=0, default=0, missing=0)
    estimated_rows = recorded_rows = rows = 0
    estimated_tokens = 0
    amounts = [0.0] * len(names)
    counts = _TOTALS[:4]
    valid = ' AND '.join(f"typeof({name}) = 'integer' AND {name} >= 0" for name in counts)
    sums = ', '.join(f'SUM({name})' for name in counts)
    sql = (f'SELECT model, COUNT(*), COUNT(cost_usd), ({valid}) AS eligible, {sums} '
           f'FROM {source} WHERE {where} GROUP BY model COLLATE BINARY, eligible')
    for model, size, recorded, eligible, *values in con.execute(sql, params):
        rows += size
        recorded_rows += recorded
        rates, tier = _price_match(model) if eligible else (None, 'missing')
        coverage[tier] += size
        if rates:
            estimated_rows += size
            estimated_tokens += sum(values)
            for index, amount in enumerate(_price_components(rates, *values)):
                amounts[index] += amount
    result = {name: round(amount / 1e6, 8) if rows and rows == estimated_rows else None
              for name, amount in zip(names, amounts)}
    counts = dict(estimated_rows=estimated_rows, recorded_rows=recorded_rows)
    return ({**result, **counts}, dict(rows=rows, **coverage, **counts),
            dict(tokens=estimated_tokens, cost=sum(amounts) / 1e6))


def _per_turn_avg_cost(con, source, where, params, totals):
    turns = totals.get('turns')
    if turns is not None and turns > _UD_COST_GROUP_CAP:
        return None
    condition = (f"{where} AND TRIM(COALESCE(session_id,'')) <> '' "
                 "AND TRIM(COALESCE(turn_id,'')) <> ''")
    sql = (f"SELECT session_id, turn_id, COUNT(*) AS row_count, COUNT({_ESTIMATE}) AS priced_count, "
           f"SUM({_ESTIMATE}) AS cost FROM {source} WHERE {condition} "
           "GROUP BY session_id COLLATE BINARY, turn_id COLLATE BINARY LIMIT 201")
    rows = con.execute(sql, params).fetchall()
    if len(rows) > _UD_COST_GROUP_CAP:
        return None
    costs = []
    for row in rows:
        if row['row_count'] and row['priced_count'] == row['row_count'] and row['cost'] is not None:
            costs.append(round(row['cost'], 8))
    return round(sum(costs) / len(costs), 8) if costs else None


def _comparison_now():
    return datetime.now()


def _comparison_bounds(now):
    start = now.replace(hour=0, minute=0, second=0, microsecond=0, fold=0)
    yesterday = start - timedelta(days=1)
    return tuple(int(value.timestamp() * 1000) for value in (yesterday, start, now))


def _compare_days(con, source, fields, where, params, now):
    """今天按实际时刻截断。昨日按当地钟点比较，夏令时缺失的小时留空，重复小时合并。"""
    yesterday, today, as_of = _comparison_bounds(now)
    if not params[0] <= as_of < params[1]:
        return None
    cutoff = now.strftime('%H:%M:%S')
    clock = "strftime('%H:%M:%S', ts / 1000, 'unixepoch', 'localtime')"
    hours = [{'hour': hour, 'state': 'past' if hour < now.hour else 'current' if hour == now.hour else 'future',
              'today': None, 'yesterday': None} for hour in range(24)]
    result = dict(as_of_ms=as_of, cutoff=cutoff, hours=hours)
    for day, start, end in [('today', today, as_of + 1), ('yesterday', yesterday, today)]:
        condition = where
        args = [start, end, *params[2:]]
        if day == 'yesterday':
            condition += f' AND ({clock} < ? OR ({clock} = ? AND ts % 1000 <= ?))'
            args.extend((cutoff, cutoff, now.microsecond // 1000))
        summary_row = con.execute(f'SELECT {fields} FROM {source} WHERE {condition}', args).fetchone()
        result[day] = _with_total(summary_row)
        for item in _grouped(con, source, fields, condition, args, 'hours', 24):
            hour = item.pop('hour')
            hours[hour][day] = item
    return result


def insights(con, session_id, *, days=30, search='', after=None, range='all', limit=50,
             start_date=None, end_date=None, models=None, show_cost=True, project_id=None, session_exact=None,
             agent_exact=None, main_only=False, turn_exact=None):
    """最近 N 个本地自然日。筛选作用于整个结果集，游标只截取当页明细。"""
    _require_session_id(session_id)
    identity = dict(agent_exact=agent_exact, main_only=main_only, turn_exact=turn_exact)
    custom = validate_insights(days=days, search=search, after=after, range=range, limit=limit,
                               start_date=start_date, end_date=end_date, models=models, show_cost=show_cost,
                               project_id=project_id, session_exact=session_exact, **identity)
    now = _comparison_now()
    since, final_day, until, days = custom or (*_calendar_bounds(days, now), days)
    with _report_snapshot(con, with_speed=True, show_cost=show_cost,
                          with_routes=main_only or agent_exact is not None) as columns:
        session_id, session_exact = _report_identity(con, columns, range, session_id, session_exact, **identity)
        source = _history_source(con, columns)
        fields = ', '.join(_dashboard_fields(columns))
        where, params = _report_filter(con, columns, session_id, range, search, models, since, until,
                                       project_id=project_id, session_exact=session_exact, **identity)
        totals = con.execute(f'SELECT {fields} FROM {source} WHERE {where}', params).fetchone()
        result = {'all_projects': _with_total(totals), 'truncated': [], **_trend_window(now, since, until)}
        if show_cost:
            result['cost_breakdown'], result['cost_coverage'], exact_cost = _cost_breakdown(
                con, source, where, params)
            totals = result['all_projects']
            rows = totals.get('rows') or 0
            cost = totals.get('cost_est_usd')
            result['cost_per_request_usd'] = round(cost / rows, 8) if cost is not None and rows > 0 else None
            result['cost_per_million_tokens_usd'] = (
                round(exact_cost['cost'] / exact_cost['tokens'] * 1e6, 4)
                if exact_cost['tokens'] > 0 else None)
            result['per_turn_avg_cost_usd'] = _per_turn_avg_cost(con, source, where, params, totals)
        result['comparison'] = _compare_days(con, source, fields, where, params, now)
        result['days'] = _grouped(con, source, fields, where, params, 'days', days)
        result['hours'] = _grouped(con, source, fields, where + ' AND ts >= ?', [*params, final_day], 'hours', 24)
        if result['trend_unit'] == 'hour':
            result['hourly'] = _grouped(con, source, fields, where, params, 'hourly', 50)
            for bucket in result['hourly']:
                local = datetime.fromtimestamp(bucket['bucket_ms'] / 1000)
                bucket.update(day=local.date().isoformat(), hour=local.hour)
        for group in ('projects', 'sessions', 'models', 'agents'):
            rows = _grouped(con, source, fields, where, params, group, 21)
            result[group] = rows[:20]
            if len(rows) > 20:
                result['truncated'].append(group)
        latest = _records(con, source, where + ' AND session_id = ? COLLATE BINARY',
                          [*params, session_exact if session_exact is not None else session_id], 1)
        result['latest'] = latest[0] if latest else None
        groups = {key: {} for key in ('projects', 'sessions', 'models', 'agents', 'records')}
        result['performance'] = _history_speed(con, source, where, params, range, search, columns,
                                               groups, result['latest'], models, project_id=project_id,
                                               session_exact=session_exact, strict_match=any(identity.values()))
        if after is not None:
            where += ' AND (ts,id) < (?,?)'
            params.extend(after)
        records = _records(con, source, where, params, limit + 1)
        more = len(records) > limit
        cursor = [records[limit - 1]['ts'], records[limit - 1]['id']] if more else None
        if more:
            validate_insights(after=cursor)
        result.update(records=records[:limit], has_more=more, next_cursor=cursor)
        for group, bucket in groups.items():
            _attach_performance(result[group], group, bucket)
        if result['latest'] is not None:
            _attach_performance(latest, 'records', groups['records'])
        return result if show_cost else _without_cost(result)


def parse_history(scope, session_id=None):
    if not isinstance(scope, str) or not 0 < len(scope) <= 264 or not scope.isprintable():
        raise ValueError('invalid scope')
    name, separator, argument = scope.partition(':')
    if name == 'session' and separator:
        session_id, name, separator = argument, 'session', ''
    if name in ('current', 'now', 'session') and not separator:
        _require_session_id(session_id)
        if len(session_id) > 256 or not session_id.isprintable() or session_id.strip() != session_id:
            raise ValueError('invalid session_id')
        return name, session_id, None
    if scope == 'today':
        return 'today', None, None
    if scope == 'week':
        name, argument, separator = 'days', '7', ':'
    if name not in ('days', 'models', 'sessions', 'workspace'):
        raise ValueError('unsupported scope')
    if separator and not (argument.isascii() and argument.isdigit() and 0 < len(argument) <= 19):
        raise ValueError('invalid history parameter')
    count = int(argument) if separator else (10 if name == 'sessions' else 7)
    maximum = {'sessions': 100, 'workspace': 2**63 - 1}.get(name, MAX_REPORT_DAYS)
    if not 1 <= count <= maximum or (name == 'workspace' and not separator):
        raise ValueError('invalid history parameter')
    return name, None, count


def history(con, scope, session_id=None):
    """兼容 token_usage 的历史范围。禁止用最近活动会话替代当前会话。"""
    name, session_id, count = parse_history(scope, session_id)
    if name in ('today', 'session'):
        return summary(con, name, session_id)
    if name in ('current', 'now'):
        return {'session': summary(con, 'session', session_id), 'today': summary(con, 'today')}
    with _report_snapshot(con) as columns:
        fields = ', '.join(_dashboard_fields(columns))
        source = _history_source(con, columns)
        if name == 'sessions':
            return {name: _grouped(con, source, fields, '1', [], name, count, recent=True)}
        if name == 'workspace':
            where, params = 'project_id = ?', [str(count)]
            item = con.execute(f'SELECT {fields} FROM {source} WHERE {where}', params).fetchone()
            return {'project_id': str(count),
                    'project_name': _project_names(con, [str(count)]).get(str(count)),
                    'project': _with_total(item),
                    'sessions': _grouped(con, source, fields, where, params, 'sessions', 100),
                    'models': _grouped(con, source, fields, where, params, 'models', 100)}
        since, _, until = _calendar_bounds(count)
        return {name: _grouped(con, source, fields, 'ts >= ? AND ts < ?', [since, until], name,
                               count if name == 'days' else 100)}


def summary(con, scope, session_id=None, *, hover_models=None, hover_speed=None, **options):
    """按表中原始口径完整汇总。缺测或部分记录没有费用时，保留 NULL。"""
    if hover_speed is not None:
        if not isinstance(hover_speed, dict):
            raise ValueError('invalid speed hover storage')
        hover_speed.clear()
    if scope == 'insights':
        if 'group' in options:
            return ranking(con, session_id, **options)
        return insights(con, session_id, **options)
    if options:
        raise ValueError('unsupported options')
    if scope == "speed":
        _require_session_id(session_id)
        if hover_speed is not None:
            with _report_snapshot(con, with_speed=True):
                return _decode_speed(con, session_id, hover_speed)
        con.set_authorizer(_dashboard_authorize)
        try:
            return _decode_speed(con, session_id)
        finally:
            con.set_authorizer(_authorize)
    if scope == "dashboard":
        _require_session_id(session_id)
        return _dashboard(con, session_id, hover_models=hover_models, hover_speed=hover_speed)
    if scope == "today":
        where, params = "ts >= ? AND ts < ?", local_day_bounds()
    elif scope in ("session", "models"):
        _require_session_id(session_id)
        where, params = "session_id = ? COLLATE BINARY", (session_id,)
    else:
        raise ValueError("unsupported scope")
    columns = check_schema(con)
    fields = _sum_fields(columns)
    group = ""
    if scope == "models":
        fields.insert(0, "model" if "model" in columns else "NULL AS model")
        group = " GROUP BY 1 ORDER BY 1"
    sql = f"SELECT {', '.join(fields)} FROM {TABLE} WHERE {where}{group}"
    cursor = con.execute(sql, params)
    if scope == "models":
        return {"models": [dict(row) for row in cursor]}
    return dict(cursor.fetchone())


def query_summary(scope, session_id, *, hover_models=None, hover_speed=None, **options):
    if hover_speed is not None:
        if not isinstance(hover_speed, dict):
            raise ValueError('invalid speed hover storage')
        hover_speed.clear()
    if hover_models is not None:
        if not isinstance(hover_models, dict):
            raise ValueError('invalid hover storage')
        hover_models.clear()
    if scope not in ("today", "session", "models", "dashboard", "speed", "insights"):
        raise ValueError("unsupported scope")
    if scope != "today":
        _require_session_id(session_id)
    with closing(open_reader()) as con:
        return summary(con, scope, session_id, hover_models=hover_models, hover_speed=hover_speed, **options)


def _cli_query(argv):
    import argparse

    class ReaderParser(argparse.ArgumentParser):
        def error(self, message):
            raise ValueError('invalid arguments')

    parser = ReaderParser(prog='minimax_usage.py', allow_abbrev=False,
                          description='Read one local or mounted MiniMax Code SQLite profile as JSON.')
    parser.add_argument('--database', metavar='ABSOLUTE_FILE', help='Default: ~/.minimax/v2/sqlite/runtime-state.sqlite')
    parser.add_argument('--scope', default='today', help='today (default), week, days:N, models[:N], sessions[:N], '
                        'workspace:ID, session:ID, session, current, dashboard, speed, insights')
    parser.add_argument('--session-id', help='Exact session ID for session, current, models, dashboard, speed or insights')
    filters = parser.add_argument_group('insights only', f'Up to {MAX_REPORT_DAYS} local calendar days, inclusive')
    filters.add_argument('--main-only', action='store_true', default=argparse.SUPPRESS)
    for name in ('range', 'search', 'start-date', 'end-date', 'session-exact', 'project-id', 'agent-exact', 'turn-exact'):
        filters.add_argument('--' + name, default=argparse.SUPPRESS)
    for name in ('days', 'limit'):
        filters.add_argument('--' + name, type=int, default=argparse.SUPPRESS)
    filters.add_argument('--after', nargs=2, type=int, metavar=('TS', 'ID'), default=argparse.SUPPRESS)
    options = vars(parser.parse_args(argv))
    database = options.pop('database')
    scope = options.pop('scope')
    session_id = options.pop('session_id')
    if options and scope != 'insights':
        raise ValueError('filters require insights')
    direct = scope in ('dashboard', 'speed', 'insights') or (scope == 'models' and session_id is not None)
    if direct:
        parse_history('session', session_id)
        if scope == 'insights':
            validate_insights(**options)
    else:
        if session_id is not None and scope not in ('session', 'current', 'now'):
            raise ValueError('unexpected session ID')
        parse_history(scope, session_id)
    path = _local_profile() if database is None else Path(database)
    if not path.is_absolute() or path.as_posix().startswith('//'):
        raise ValueError('expected absolute local path')
    with closing(_open_database(path)) as con:
        con.execute('PRAGMA temp_store=MEMORY')
        data = summary(con, scope, session_id, **options) if direct else history(con, scope, session_id)
    return {'version': 1, 'ok': True, 'scope': scope, 'data': data}


def main(argv=None):
    import json

    try:
        result = json.dumps(_cli_query(argv), allow_nan=False, separators=(',', ':'))
    except (OSError, sqlite3.Error, RuntimeError, ValueError, TypeError, OverflowError) as exc:
        code = error_code(exc)
        print(json.dumps({'version': 1, 'ok': False, 'error': code}, separators=(',', ':')))
        return 2 if code == 'invalid_request' else 1
    print(result)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
