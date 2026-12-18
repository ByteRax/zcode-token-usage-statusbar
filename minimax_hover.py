"""Optional, process-local Windows hover for the installed MiniMax usage bar."""

import ctypes as ct
from ctypes import wintypes as wt
from collections import OrderedDict, deque
from contextlib import contextmanager, ExitStack
from datetime import datetime, time as day_time, timedelta
import math
from pathlib import Path
import secrets
import sys
import threading
import time
import uuid


LABELS = {'zh': '生成速度 · 用量状态栏 #', 'en': 'Generation speed · Usage bar #'}
NAMES = {
    'speed': ('生成速度', 'Generation speed'), 'turn': ('本轮', 'Turn'), 'session': ('会话', 'Session'),
    'today': ('今日', 'Today'), 'project': ('项目', 'Project'), 'tools': ('工具', 'Tools'),
    'git': ('Git 分支', 'Git branch'), 'quota': ('套餐已用', 'Plan used'), 'context': ('上下文', 'Context'),
    'cache': ('缓存读', 'Cache read'), 'model': ('下一轮模型', 'Next model'),
    'all': ('全部项目', 'All projects'), 'system': ('系统状态', 'System'),
}
STAT_FIELDS = ('rows', 'turns', 'sessions', 'total_tokens', 'input_tokens', 'output_tokens', 'cache_read_tokens',
               'cache_write_tokens', 'reasoning_tokens', 'cost_usd', 'cost_est_usd', 'first_ms', 'last_ms',
               'decode_ms', 'speed_tps', 'peak_tps', 'model_count', 'rank', 'project_count')
HOST = 'minimax code.exe'
PTR = ct.c_void_p
OUT = ct.POINTER(PTR)
INT = ct.c_int
DWORD = wt.DWORD


RANGES = ('recent', 'today', '7d', '30d')
BUTTONS = (*RANGES, 'pin', 'close')
LEAVE_GRACE = .36
MOVE_PROBE_INTERVAL = .30
STILL_PROBE_INTERVAL = .10
IDLE_PROBE_INTERVAL = 1.20
TIME_EPSILON = 1e-9
USAGE_CARDS = ('turn', 'session', 'today', 'project', 'all')
MODEL_SORTS = ('name', 'tokens', 'calls', 'speed', 'cache', 'share', 'actual', 'cost')
MODEL_NUMBERS = ('total_tokens', 'rows', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens')
PROJECT_NAME_LIMIT = 80


def _clean_extra_volumes(value):
    """Keep only anonymous numeric readings for at most six extra local volumes."""
    if not isinstance(value, list):
        return []
    volumes = []
    for item in value:
        if len(volumes) >= 6:
            break
        if not isinstance(item, dict) or set(item.keys()) != {'used_percent', 'free_bytes', 'total_bytes'}:
            continue
        used, free, total = item.get('used_percent'), item.get('free_bytes'), item.get('total_bytes')
        if type(used) not in (int, float) or not 0 <= used <= 100:
            continue
        if type(free) is not int or type(total) is not int or not 0 < total < 2**53 or not 0 <= free <= total:
            continue
        volumes.append(dict(used_percent=used, free_bytes=free, total_bytes=total))
    return volumes


def _clean_project_name(value):
    if not isinstance(value, str):
        return None
    def edge(character):
        return character.isspace() or not character.isprintable()
    start, end = 0, len(value)
    while start < end and edge(value[start]):
        start += 1
    while end > start and edge(value[end - 1]):
        end -= 1
    text = value[start:end]
    if not text:
        return None
    normalized = text.replace(chr(92), '/').rstrip('/')
    if not normalized:
        return None
    base = normalized.rsplit('/', 1)[-1]
    start, end = 0, len(base)
    while start < end and edge(base[start]):
        start += 1
    while end > start and edge(base[end - 1]):
        end -= 1
    base = base[start:end]
    if not base or base in ('.', '..') or not base.isprintable():
        return None
    if len(base) == 2 and base[0].isalpha() and base[1] == ':':
        return None
    if len(base) > PROJECT_NAME_LIMIT:
        base = base[:PROJECT_NAME_LIMIT - 1] + '…'
    return base


def _model_table(table, *, projects=False, show_cost=False):
    if not isinstance(table, dict) or not isinstance(table.get('rows'), list):
        return None
    if not table['rows'] and table.get('total') is None:
        return None
    rows = []
    capped = len(table['rows']) > 128
    for source in table['rows'][:128]:
        if not isinstance(source, dict):
            capped = True
            continue
        if projects:
            label = source.get('project_id')
            if (not isinstance(label, str) or not 1 <= len(label) <= 19 or not label.isascii()
                    or not label.isdecimal() or label.startswith('0') or int(label) > 2**63 - 1):
                capped = True
                continue
            row = {'project_id': label, 'project_name': _clean_project_name(source.get('project_name'))}
        else:
            label = source.get('model')
            if label is not None and (not isinstance(label, str) or not label.isprintable() or len(label) > 128):
                label = None
                capped = True
            row = {'model': label}
        for key in MODEL_NUMBERS + (('request_ms', 'samples', 'request_samples') if projects else ()):
            value = source.get(key)
            row[key] = value if type(value) is int and 0 <= value < 2 ** 53 else None
        if show_cost and not projects:
            for key in ('cost_usd', 'cost_est_usd'):
                value = source.get(key)
                row[key] = value if type(value) in (int, float) and 0 <= value < 2**53 else None
        rate = source.get('average_tps')
        row['average_tps'] = rate if type(rate) in (int, float) and 0 < rate < 2 ** 53 else None
        rows.append(row)
    total = table.get('total')
    if type(total) is not int or not len(rows) <= total < 2 ** 53:
        total = None
    return dict(rows=rows, total=total, partial=capped or total != len(rows) or table.get('partial') is True)


def _model_rank(row, key):
    if key == 'name':
        if 'project_id' in row:
            name = row.get('project_name')
            if isinstance(name, str) and name:
                return name.casefold()
            return str(row.get('project_id') or '').casefold()
        return (row.get('model') or '').casefold() or None
    if key in ('actual', 'cost'):
        return row.get('cost_usd' if key == 'actual' else 'cost_est_usd')
    if key == 'request':
        return row.get('request_ms')
    if key == 'cache':
        values = [row.get(k) for k in ('input_tokens', 'cache_read_tokens', 'cache_write_tokens')]
        if None in values or not sum(values):
            return None
        return values[1] / sum(values)
    return row.get({'tokens': 'total_tokens', 'share': 'total_tokens', 'speed': 'average_tps', 'calls': 'rows'}[key])


def _sorted_models(rows, key, ascending):
    # Missing observations come last in both directions. Preserve deterministic ties across pages.
    def project_order(row):
        try:
            return int(row.get('project_id', 0))
        except (TypeError, ValueError):
            return 0
    ordered = sorted(rows, key=lambda row: ((row.get('model') or '').casefold(), row.get('model') or '',
                                             project_order(row)))
    if key == 'name' and rows and all('project_id' in row for row in rows) and not any(
            isinstance(row.get('project_name'), str) and row.get('project_name') for row in rows):
        ranked = [(row, project_order(row)) for row in ordered]
    else:
        ranked = [(row, _model_rank(row, key)) for row in ordered]
    present = [(row, value) for row, value in ranked if value is not None]
    present.sort(key=lambda pair: pair[1], reverse=not ascending)
    return [row for row, _ in present] + [row for row, value in ranked if value is None]



def _turn_timing(value):
    """Keep only finite scalar measurements. No turn ID, model, tool or message data."""
    if not isinstance(value, dict):
        return None
    total = value.get('assistant_rows')
    if type(total) is not int or not 0 < total < 2**53:
        return None
    result = dict(assistant_rows=total)
    for key, field in [('samples', 'decode_ms'), ('request_samples', 'request_ms'),
                       ('thinking_samples', 'thinking_duration_ms'), ('decode_samples', 'total_decode_ms')]:
        n = value.get(key, value.get('samples') if key == 'decode_samples' else None)
        duration = value.get(field, value.get('decode_ms') if field == 'total_decode_ms' else None)
        if type(n) is not int or not 0 <= n <= total:
            return None
        if n and (type(duration) not in (int, float) or not 0 <= duration < 2**53 or
                  (field in ('decode_ms', 'request_ms') and duration == 0)):
            return None
        result[key] = n
        result[field] = duration if n else None
    output = value.get('output_tokens')
    if result['samples']:
        if (type(output) is not int or not 0 < output < 2**53 or
                result['decode_samples'] < result['samples'] or result['total_decode_ms'] < result['decode_ms']):
            return None
        rate = output * 1000 / result['decode_ms']
        if not 0 < rate < 2**53:
            return None
        result.update(average_tps=rate, output_tokens=output)
    return result


def _speed_ranges(value):
    """Copy only bounded, numeric observations. Never keep the query or session ID in a card."""
    if not isinstance(value, dict):
        return None

    def valid_rate(rate):
        return type(rate) in (int, float) and 0 < rate < 2 ** 53

    result = {}
    for key in RANGES:
        row = value.get(key)
        if not isinstance(row, dict):
            return None
        size = row.get('samples')
        history = row.get('history')
        average = row.get('average_tps')
        start, end = row.get('since_ms'), row.get('until_ms')
        if (type(size) is not int or not 0 <= size < 2 ** 53 or not isinstance(history, list)
                or len(history) > min(size, 32) or not all(map(valid_rate, history))
                or (size and not valid_rate(average)) or (not size and average is not None)
                or any(t is not None and (type(t) is not int or t < 0 or t >= 2 ** 53) for t in (start, end))
                or (start is not None and end is not None and start > end)):
            return None
        result[key] = dict(samples=size, average_tps=average, history=list(history), since_ms=start,
                           until_ms=end, partial=row.get('partial') is True)
    return result


SPEED_SCOPES = ('recent', 'session', 'project', 'all')
SPEED_PERIODS = ('recent', 'today', '7d', '30d', 'month', 'all')
SPEED_PAGE = 5


def _speed_history(value):
    """Keep only measured data, numeric time labels and model names in this process."""
    if not isinstance(value, dict):
        return None

    def count(n):
        return n if type(n) is int and 0 <= n < 2**53 else None

    def record(row):
        item = {key: count(row.get(key)) for key in ('samples', 'output_tokens', 'decode_ms')}
        speed = row.get('average_tps')
        item['average_tps'] = speed if (type(speed) in (int, float) and 0 < speed < 2**53 and item['samples']) else None
        return item

    def project(view):
        clean = record(view)
        for key in ('since_ms', 'until_ms', 'missing_samples', 'unattributed_samples'):
            clean[key] = count(view.get(key))
        unit = view['unit']
        if unit not in ('turn', 'hour', 'day', 'month') or clean['samples'] is None:
            raise ValueError('Bad trend')
        models, buckets = [], []
        for model in view['models'][:128]:
            name = model.get('model')
            if name is not None and (not isinstance(name, str) or len(name) > 256 or not name.isprintable()):
                name = None
            share = model.get('share')
            share = share if type(share) in (float, int) and 0 <= share <= 1 else None
            models.append(dict(record(model), model=name, share=share))
        for bucket in view['buckets'][-120:]:
            label = bucket.get('label')
            if not isinstance(label, str) or not 1 <= len(label) <= 19 or any(c not in '0123456789-: ' for c in label):
                raise ValueError('Bad bucket')
            buckets.append(dict(record(bucket), label=label))
        clean.update(unit=unit, models=models, buckets=buckets,
                     partial=bool(view.get('partial') or len(view['models']) > 128 or len(view['buckets']) > 120))
        return clean

    try:
        months = list(value['months'][:13])
        if not months or any(datetime.strptime(label, '%Y-%m').strftime('%Y-%m') != label for label in months):
            return None
        as_of = count(value['as_of_ms'])
        if as_of is None or months[0] != datetime.fromtimestamp(as_of / 1000).strftime('%Y-%m'):
            return None
        result = dict(as_of_ms=as_of, months=months, scopes={}, partial=value.get('partial') is True,
                      project_available=value.get('project_available') is True)
        for name in SPEED_SCOPES:
            if name == 'project' and not result['project_available']:
                result['scopes'][name] = None
                continue
            source = value['scopes'][name]
            views = {key: project(source[key]) for key in ('recent', 'today', 'week', '30d', 'all')}
            views['months'] = {month: project(source['months'][month]) for month in months}
            views['month'] = views['months'][months[0]]
            result['scopes'][name] = views
        return result
    except (KeyError, ValueError, TypeError, AttributeError, OSError, OverflowError):
        return None


class CardControls:
    """Pointer actions belong to this one popup only. No capture, hooks or input forwarding."""
    def __init__(self, target, bounds, buttons):
        self.target = target
        self.bounds = bounds
        self.buttons = buttons
        self.selected_range = 'recent'
        self.speed_scope = 'session'
        self.speed_month = self.speed_chart = None
        self.speed_picker = self.compact = False
        self.speed_page = 0
        self.show_timing = False
        self.months = []
        self.comparing = False
        self.sort_by = 'tokens'
        self.ascending = False
        self.page = self.last_page = 0
        self._cached = self._ordered = self.selected_row = None
        self._visible = []
        self.pinned = False
        self.pressed = self.hot = self.left_at = None
        self.actions = deque(maxlen=8)

    def button_at(self, point):
        return next((key for key, rect in self.buttons.items() if _contains(point, rect)), None)

    def input(self, message, parameter):
        position = ct.c_short(parameter & 65535).value, ct.c_short((parameter >> 16) & 65535).value
        key = self.button_at(position)
        if message == 0x201:  # WM_LBUTTONDOWN
            self.pressed = key
        elif message == 0x202:  # WM_LBUTTONUP
            if key and key == self.pressed:
                self.actions.append(key)
            self.pressed = None
        elif message == 0x200:  # WM_MOUSEMOVE
            if key != self.pressed:
                self.pressed = None
        elif message in (0x1F, 0x215, 0x2A3):  # cancel, capture changed, mouse leave
            self.pressed = None
        elif message == 0x10:  # WM_CLOSE
            self.actions.append('close')

    def _status(self):
        return (self.selected_range, self.pinned, self.hot, self.sort_by, self.ascending, self.page, self.comparing,
                self.speed_scope, self.speed_month, self.speed_picker, self.speed_chart, self.speed_page, self.selected_row, self.show_timing)

    def _history_action(self, action):
        if action not in self.buttons:
            return
        if action.startswith('scope-') and action[6:] in SPEED_SCOPES:
            self.speed_scope = action[6:]
        elif action in SPEED_PERIODS:
            self.selected_range = action
            if action == 'month':
                self.speed_month = self.months[0]
        elif action == 'month-picker':
            self.speed_picker = not self.speed_picker
            return
        elif action in ('month-prev', 'month-next'):
            index = self.months.index(self.speed_month) + (1 if action == 'month-prev' else -1)
            if 0 <= index < len(self.months):
                self.speed_month = self.months[index]
        elif action.startswith('pick-') and action[5:] in self.months:
            self.speed_month = action[5:]
        elif action in ('chart-heat', 'chart-bars'):
            self.speed_chart = action[6:]
            self.speed_picker = False
            return
        elif action in ('models-prev', 'models-next'):
            self.speed_page += 1 if action == 'models-next' else -1
            return
        else:
            return
        self.speed_page = 0
        self.speed_picker = False

    def _history_payload(self, result):
        history = result['speed_history']
        self.months = history['months']
        if self.speed_month not in self.months:
            self.speed_month = self.months[0]
        scope = history['scopes'].get(self.speed_scope)
        key = 'week' if self.selected_range == '7d' else self.selected_range
        view = None
        if scope:
            view = scope['months'][self.speed_month] if key == 'month' else scope[key]
        count = len(view['models']) if view else 0
        self.speed_page = max(0, min(self.speed_page, (count - 1) // SPEED_PAGE))
        chart = self.speed_chart or ('heat' if key == 'month' else 'bars')
        result.update(speed_scope=self.speed_scope, speed_month=self.speed_month, speed_picker=self.speed_picker,
                      speed_chart=chart, speed_page=self.speed_page, speed_view=view)

    def update(self, point, anchor, now):
        old = self._status()
        while self.actions:
            action = self.actions.popleft()
            if action == 'close':
                return 'close'
            if action == 'pin':
                self.pinned = not self.pinned
                self.left_at = None
            elif action == 'timing' and action in self.buttons:
                self.show_timing = not self.show_timing
                self.speed_picker = False
            elif self.months and not self.compact:
                if action in SPEED_PERIODS or action.startswith('scope-'):
                    self.show_timing = False
                self._history_action(action)
            elif action in RANGES:
                self.show_timing = False
                self.selected_range = action
            elif action.startswith('row-') and action in self.buttons and not self.comparing:
                index = int(action[4:])
                if 0 <= index < len(self._visible):
                    row = self._visible[index]
                    self.selected_row = None if self.selected_row is row else row
            elif action == 'compare-projects' and action in self.buttons:
                self.selected_row = None
                self.comparing = not self.comparing
                self.page = 0
                self.sort_by, self.ascending = 'tokens', False
            elif action.startswith('sort-') and action[5:] in (*MODEL_SORTS, 'request') and action in self.buttons:
                key = action[5:]
                self.ascending = not self.ascending if key == self.sort_by else key == 'name'
                self.sort_by = key
                self.page = 0
            elif action in ('prev', 'next'):
                self.page = max(0, min(self.last_page, self.page + (1 if action == 'next' else -1)))
        inside = _contains(point, self.bounds)
        self.hot = self.button_at((point[0] - self.bounds[0], point[1] - self.bounds[1])) if inside else None
        if not inside:
            self.pressed = None
        if self.pinned or inside or _contains(point, anchor):
            self.left_at = None
        elif self.left_at is None:
            self.left_at = now
        elif now - self.left_at >= LEAVE_GRACE:
            return 'close'
        current = self._status()
        return 'redraw' if old != current else 'keep'

    def payload(self, data):
        result = dict(data, interactive=True, selected_range=self.selected_range, pinned=self.pinned, hot=self.hot)
        if not data.get('turn_timing'):
            self.show_timing = False
        elif self.show_timing:
            result['show_timing'] = True
        if data.get('speed_history') and not self.compact:
            self._history_payload(result)
        elif data.get('metric', 'speed') == 'speed':
            self.months = []
            if self.selected_range not in RANGES:
                self.selected_range = result['selected_range'] = 'recent'
        comparison = data.get('project_comparison')
        if self.comparing and not (comparison and comparison.get('rows')):
            self.comparing = False
            self.sort_by, self.ascending, self.page = 'tokens', False, 0
        result['comparing'] = self.comparing
        table = comparison if self.comparing else data.get('model_table')
        if table is not self._cached:
            self.selected_row = None
            self._visible = []
        if self.sort_by in ('actual', 'cost') and data.get('show_cost') is not True:
            self.sort_by, self.ascending, self.page = 'tokens', False, 0
        if table:
            from minimax_hover_card import PAGE_SIZE
            rows = table['rows']
            if (self._cached is not table or self._ordered[:2] != (self.sort_by, self.ascending)):
                self._cached = table
                self._ordered = (self.sort_by, self.ascending, _sorted_models(rows, self.sort_by, self.ascending))
            self.last_page = max(0, (len(rows) - 1) // PAGE_SIZE)
            self.page = min(self.page, self.last_page)
            self._visible = self._ordered[2][self.page*PAGE_SIZE:(self.page+1)*PAGE_SIZE]
            result.update(page=self.page, sort_by=self.sort_by, ascending=self.ascending, selected_row=self.selected_row,
                          model_table=dict(table, rows=self._ordered[2]))
        return result


# The 0.3.7 speed-only interface remains usable by existing offline tests and previews.
SpeedControls = CardControls


def installed_hover(script):
    expected = Path.home() / '.minimax' / 'plugins' / 'minimax-token-usage' / 'minimax_mcp.py'
    if sys.platform != 'win32' or script.resolve() != expected or not sys.dont_write_bytecode:
        return None
    if not sys.argv or Path(sys.argv[0]).resolve() != expected:
        return None
    from minimax_hover_card import render_card
    return Hover(render_card)


class Hover:
    def __init__(self, render):
        self.render = render
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.thread = None
        self.samples = OrderedDict()

    def publish(self, session, data):
        rate, index, stamp = (data.get(key) for key in ('speed_tps', 'sample_id', 'sample_at_ms'))
        if not (type(index) is int and index > 0 and type(stamp) is int and stamp >= 0 and
                type(rate) in (int, float) and rate > 0 and math.isfinite(rate)):
            return None
        payload = dict(speed_tps=rate, sample_at_ms=stamp)
        details = data.get('performance')
        if isinstance(details, dict):
            allowed = ('model', 'output_tokens', 'decode_ms', 'duration_ms', 'average_tps', 'history')
            if data.get('show_cost') is True:
                allowed += ('cost_usd', 'cost_est_usd')
                if data.get('currency') == 'CNY':
                    payload['exchange_rate'] = data.get('exchange_rate')
            payload['performance'] = {key: details.get(key) for key in allowed if key in details}
            thinking = details.get('thinking_duration_ms')
            if type(thinking) is int and 0 <= thinking < 2**53:
                payload['performance']['thinking_duration_ms'] = thinking
        ranges = _speed_ranges(data.get('speed_ranges'))
        expires = None
        if ranges:
            payload['speed_ranges'] = ranges
            history = _speed_history(data.get('_hover_speed'))
            if history:
                payload['speed_history'] = history
            # Time windows are fixed at sampling. Do not show yesterday as today's data.
            now = time.time_ns() // 1000000
            end = ranges['today']['until_ms']
            try:
                day = datetime.fromtimestamp(now / 1000).date()
                if end is not None and datetime.fromtimestamp(end / 1000).date() != day:
                    return None
                expires = int(datetime.combine(day + timedelta(days=1), day_time.min).timestamp() * 1000)
            except (ValueError, OSError, OverflowError):
                return None
        turn = data.get('turn')
        if (isinstance(turn, dict) and data.get('sample_turn_id') and data['sample_turn_id'] == data.get('turn_id')
                and turn.get('turn_id') == data['sample_turn_id']):
            payload['turn_peak_tps'] = turn.get('peak_tps')
            timing = _turn_timing(turn.get('timing'))
            if timing:
                payload['turn_timing'] = timing
        return self._store(session, 'speed', (stamp, index), {'speed': payload}, expires)

    def publish_metrics(self, session, scope, data, observed):
        expires = observed + 30000
        if scope == 'hover':
            cards = {key: dict(value, native=True, metric=key) for key, value in data.items()}
            expires = None
        elif scope in ('dashboard', 'resources'):
            cards = {}
            retained = 'show_cost' in data or scope == 'resources'
            if retained:
                tomorrow = datetime.fromtimestamp(observed / 1000).date() + timedelta(days=1)
                expires = int(datetime.combine(tomorrow, day_time.min).timestamp() * 1000)
            tables = data.get('_hover_models')
            comparison = _model_table(tables.get('project_comparison'), projects=True) if isinstance(tables, dict) else None
            for key in USAGE_CARDS:
                stat = data.get('all_projects' if key == 'all' else key)
                if isinstance(stat, dict) and stat.get('rows') and stat.get('total_tokens') is not None:
                    cards[key] = dict({field: stat.get(field) for field in STAT_FIELDS}, metric=key)
                    prices = data.get('show_cost') is True
                    table = _model_table(tables.get(key), show_cost=prices) if isinstance(tables, dict) else None
                    if prices:
                        cards[key]['show_cost'] = True
                    if table:
                        cards[key]['model_table'] = table
                    if key in ('project', 'all') and comparison and comparison['rows']:
                        cards[key]['project_comparison'] = comparison
                        all_stats = data.get('all_projects') or {}
                        cards[key]['comparison_total'] = all_stats.get('total_tokens')
                    if isinstance(stat.get('models'), list) and key != 'all':
                        cards[key]['models'] = [
                            {field: row.get(field) for field in ('model', 'rows', 'total_tokens', 'average_tps')}
                            for row in stat['models'][:3] if isinstance(row, dict)
                        ]
                    if not data.get('show_cost', True):
                        cards[key].pop('cost_usd', None)
                        cards[key].pop('cost_est_usd', None)
                    elif data.get('currency') == 'CNY':
                        cards[key]['exchange_rate'] = data.get('exchange_rate')
            resources = data.get('resources')
            if isinstance(resources, dict) and resources.get('local') is not False:
                fields = ('cpu_percent', 'memory_percent', 'memory_used_bytes', 'memory_total_bytes',
                          'disk_percent', 'disk_used_percent', 'disk_free_bytes', 'disk_total_bytes',
                          'project_disk_percent', 'project_disk_free_bytes', 'project_disk_total_bytes',
                          'plugin_cpu_percent', 'plugin_memory_bytes', 'sample_ms', 'sampled_at_ms', 'gpu_percent',
                          'uptime_seconds', 'process_count', 'battery_percent', 'battery_plugged',
                          'battery_charging', 'plugin_io_read_bytes', 'plugin_io_write_bytes',
                          'disk_read_bytes_per_sec', 'disk_write_bytes_per_sec',
                          'network_rx_bytes_per_sec', 'network_tx_bytes_per_sec')

                def valid_number(field, value):
                    if field in ('uptime_seconds', 'process_count', 'plugin_io_read_bytes', 'plugin_io_write_bytes'):
                        return type(value) is int and 0 <= value < 2**53
                    if field in ('disk_read_bytes_per_sec', 'disk_write_bytes_per_sec',
                                 'network_rx_bytes_per_sec', 'network_tx_bytes_per_sec'):
                        return type(value) in (int, float) and 0 <= value < 2**53 and value == value
                    if field == 'battery_percent':
                        return type(value) is int and 0 <= value <= 100
                    if field in ('battery_plugged', 'battery_charging'):
                        return type(value) is int and value in (0, 1)
                    if field.endswith('_percent'):
                        return type(value) in (int, float) and 0 <= value <= 100
                    if field.endswith('_bytes'):
                        return type(value) is int and 0 <= value < 2**53
                    return type(value) in (int, float) and 0 <= value < 2**53

                clean = {field: resources[field] for field in fields
                         if valid_number(field, resources.get(field))}
                extra = _clean_extra_volumes(resources.get('extra_disk_volumes'))
                if extra:
                    clean['extra_disk_volumes'] = extra
                if extra or any(field in clean for field in ('cpu_percent', 'memory_percent', 'disk_percent', 'disk_used_percent')):
                    cards['system'] = dict(clean, metric='system')
            if retained:
                for card in cards.values():
                    card['observed_at_ms'] = observed
        elif scope == 'git':
            fields = ('branch', 'changed', 'staged', 'unstaged', 'untracked', 'conflicts', 'added', 'deleted',
                      'ahead', 'behind', 'worktree', 'detached')
            cards = {'git': dict({field: data.get(field) for field in fields}, metric='git')}
            if isinstance(data.get('repos'), list) and 1 <= len(data['repos']) <= 8:
                cards['git']['repos'] = [{key: repo.get(key) for key in ('name', 'branch', 'ok', 'changed', 'worktree')}
                                         for repo in data['repos'] if isinstance(repo, dict)]
        elif scope == 'quota':
            plan = {'metric': 'quota'}
            for name in ('five_hour', 'weekly'):
                window = data.get(name)
                if window and window.get('status') in (1, 2):
                    plan[name] = {field: window.get(field) for field in ('used_percent', 'reset_ms', 'status')}
                    if window.get('reset_ms') is not None:
                        expires = min(expires, window['reset_ms'])
            cards = {'quota': plan} if len(plan) > 1 else {}
        else:
            return None
        return self._store(session, scope, observed, cards, expires)

    def _store(self, session, scope, key, cards, expires):
        with self.lock:
            if self.stop.is_set():
                return None
            group = self.samples.get(session, {})
            previous = group.get(scope)
            if previous and previous[0] > key:
                return None
            if not cards:
                group.pop(scope, None)
                return None
            if previous and previous[2] == cards and (previous[0] == key or scope == 'hover'):
                marker = previous[1]
            else:
                marker = secrets.token_hex(4)
                while any(item[1] == marker for batch in self.samples.values() for item in batch.values()):
                    marker = secrets.token_hex(4)
            group[scope] = (key, marker, cards, expires)
            self.samples[session] = group
            self.samples.move_to_end(session)
            if len(self.samples) > 8:
                self.samples.popitem(last=False)
            if self.thread is None:
                self.thread = threading.Thread(target=self._run, name='Usage tooltip', daemon=True)
                self.thread.start()
            return marker

    def snapshot(self):
        with self.lock:
            now = time.time_ns() // 1000000
            return {marker if metric == 'speed' else f'{marker}:{metric}': data
                    for batch in reversed(self.samples.values())
                    for observed, marker, cards, expires in batch.values()
                    if expires is None or now < expires and (isinstance(observed, tuple) or observed <= now + 1000)
                    for metric, data in cards.items()}

    def _card_session(self, marker):
        identity, _, kind = marker.partition(':')
        with self.lock:
            return next((session for session, group in self.samples.items()
                         for _, stored, cards, _ in group.values()
                         if stored == identity and (kind or 'speed') in cards), None)

    def _speed_session(self, marker):
        return self._card_session(marker) if ':' not in marker else None

    def close(self):
        self.stop.set()
        if self.thread and self.thread.is_alive():
            self.thread.join(0.4)

    def _run(self):
        try:
            desktop = Desktop()
            with automation() as client:
                try:
                    self._watch(desktop, client)
                finally:
                    desktop.close()
        except Exception:
            pass

    def _watch(self, desktop, client):
        focus = shown = None
        waiting = None
        loose = None
        loose_probe_at = 0
        resting_at = probe_at = 0
        was_moving = False
        # Poll for pointer travel and keep UIA probing throttled instead of requiring a still mouse.
        wait = 0.1
        while not self.stop.wait(wait):
            desktop.pump()
            current = desktop.foreground()
            now = time.monotonic()
            wait = 0.08 if shown else 0.1
            if not current or not focus or not _same_window(current, focus):
                desktop.hide()
                desktop.hide_cursor_guard()
                loose = None
                focus, shown, waiting, resting_at, probe_at = current, None, None, now, now + STILL_PROBE_INTERVAL
                was_moving = False
                continue
            previous_point = focus[2]
            focus = current
            window, pid, point, scale = current
            moved = point != previous_point
            previously_moving = was_moving
            was_moving = moved
            if shown:
                if not _contains(point, shown[2]) or shown[0] not in self.snapshot():
                    desktop.hide()
                    desktop.hide_cursor_guard()
                    loose = None
                    focus, shown, waiting, resting_at, probe_at = current, None, None, now, now + STILL_PROBE_INTERVAL
                    was_moving = False
                    continue
            elif waiting is not None:
                if not _contains(point, waiting[2]):
                    waiting = None
                    desktop.hide_cursor_guard()
                    loose = None
                    resting_at = now
                    probe_at = min(probe_at, now + (MOVE_PROBE_INTERVAL if moved else STILL_PROBE_INTERVAL))
            else:
                if moved:
                    if probe_at > now + MOVE_PROBE_INTERVAL:
                        probe_at = now + MOVE_PROBE_INTERVAL
                elif previously_moving and probe_at > now + STILL_PROBE_INTERVAL:
                    probe_at = now + STILL_PROBE_INTERVAL
            if shown is None and waiting is None:
                if loose is not None:
                    lx, ly, lr, lb = loose
                    if not (lx <= point[0] < lr and ly <= point[1] < lb):
                        desktop.hide_cursor_guard()
                        loose = None
                if loose is None and not desktop.cursor_visible and now >= loose_probe_at:
                    loose_probe_at = now + (MOVE_PROBE_INTERVAL if moved else .4)
                    rect = _band_text_rect(client, pid, point, scale)
                    if rect is not None:
                        loose = rect
                        probe_at = min(probe_at, now)
                if loose is not None and desktop.cursor_visible:
                    probe_at = now + IDLE_PROBE_INTERVAL
                    wait = min(wait, IDLE_PROBE_INTERVAL)
                    continue
            else:
                loose = None
            if now + TIME_EPSILON < probe_at:
                wait = min(wait, max(0.001, probe_at - now))
                continue
            samples = self.snapshot()
            full = shown is not None or waiting is not None or not moved
            target_hit = shown if shown is not None else waiting
            try:
                if full:
                    hit = locate(desktop, client, window, pid, point, scale, samples, target_hit)
                else:
                    hit = locate(desktop, client, window, pid, point, scale, samples, target_hit, tree=False, shifts=False)
            except OSError:
                hit = None
            if hit:
                loose = None
                guard = _cursor_guard_rect(hit, scale)
                if guard is not None:
                    desktop.show_cursor_guard(guard)
            if hit and not shown:
                # The first hit starts dwell; later pointer travel inside the same padded item
                # keeps waiting/resting_at, and the deadline probe verifies the marker again.
                if waiting is None or hit != waiting:
                    waiting = hit
                    resting_at = now
                delay = hit[3] if len(hit) >= 4 else 500
                if now + TIME_EPSILON < resting_at + delay / 1000:
                    probe_at = resting_at + delay / 1000
                    wait = min(wait, max(0.001, probe_at - now))
                    continue
            if not hit or (shown and hit != shown) or not _still_over(desktop, current, hit):
                was_shown = shown
                desktop.hide()
                if loose is not None:
                    desktop.show_cursor_guard(loose)
                else:
                    desktop.hide_cursor_guard()
                focus, shown, waiting, resting_at = current, None, None, now
                if was_shown:
                    probe_at = now + STILL_PROBE_INTERVAL
                elif moved:
                    probe_at = now + MOVE_PROBE_INTERVAL
                else:
                    probe_at = now + IDLE_PROBE_INTERVAL
                continue
            marker, lang, rect = hit[:3]
            if shown != hit:
                desktop.hide()
                try:
                    visible = _marked_card(samples[marker], hit)
                    card = self.render(visible, scale, lang)
                except (ValueError, TypeError, OSError, OverflowError):
                    desktop.hide_cursor_guard()
                    focus, waiting, resting_at, probe_at = current, None, now, now + IDLE_PROBE_INTERVAL
                    was_moving = False
                    continue
                if self.stop.is_set() or not _still_over(desktop, current, hit) or marker not in self.snapshot():
                    desktop.hide_cursor_guard()
                    focus = shown = waiting = None
                    resting_at = probe_at = 0
                    was_moving = False
                    continue
                if samples[marker].get('speed_ranges') or samples[marker].get('metric') in NAMES:
                    if self._interact(desktop, client, current, hit, visible):
                        desktop.hide()
                        desktop.hide_cursor_guard()
                        focus = shown = waiting = None
                        resting_at = probe_at = 0
                        was_moving = False
                        continue
                if not desktop.show(rect, card, scale):
                    desktop.hide()
                    desktop.hide_cursor_guard()
                    focus, shown, waiting, resting_at = current, None, None, now
                    probe_at = now + (MOVE_PROBE_INTERVAL if moved else IDLE_PROBE_INTERVAL)
                    continue
                shown = hit
                waiting = None
                resting_at = now
            probe_at = now + 0.24

    def _interact(self, desktop, client, focus, hit, data):
        """Keep a visible card tied to its foreground host, metric and session marker."""
        from minimax_hover_card import card_buttons
        window, pid, _, scale = focus
        marker, lang, rect = hit[:3]
        session = self._card_session(marker)
        metric = data.get('metric', 'speed')
        if not session:
            return True
        controls = CardControls(window, (), {})
        try:
            card = self.render(controls.payload(data), scale, lang)
            layout = desktop.speed_layout(window, rect, card[0], card[1], scale)
            if not layout and data.get('speed_history'):
                controls.compact = True
                card = self.render(controls.payload(data), scale, lang)
                layout = desktop.speed_layout(window, rect, card[0], card[1], scale)
            if not layout:
                return False
            draw_scale, x, y = layout
            if draw_scale != scale:
                card = self.render(controls.payload(data), draw_scale, lang)
            controls.bounds = x, y, x + card[0], y + card[1]
            controls.buttons = card_buttons(controls.payload(data), draw_scale)
            required = BUTTONS if metric == 'speed' else ('pin', 'close')
            if not set(required) <= controls.buttons.keys():
                return False
            if self.stop.is_set() or not _still_over(desktop, focus, hit) or marker not in self.snapshot():
                return True
            if not desktop.show(rect, card, draw_scale, controls=controls):
                desktop.hide()
                # A failed foreground recheck must never open the legacy popup over another app.
                return not _still_over(desktop, focus, hit)
            next_probe = 0
            changing_since = None
            misses = 0
            while not self.stop.wait(.032):
                desktop.pump()
                current = desktop.foreground()
                if not current or not _same_window(current, focus):
                    break
                now = time.monotonic()
                action = controls.update(current[2], rect, now)
                if action == 'close':
                    break
                samples = self.snapshot()
                if now >= next_probe or marker not in samples or action == 'redraw':
                    # Recheck the same padded item anchor inside its icon, even while the pointer is on the popup.
                    if not desktop.in_bounds(window, controls.bounds):
                        break
                    pos = _anchor_point(rect, scale)
                    if marker in samples:
                        try:
                            check = locate(desktop, client, window, pid, pos, scale, samples, hit)
                        except Exception:
                            check = None
                        if check != hit:
                            misses += 1
                            if misses >= 3:
                                break
                            next_probe = now + .05
                            continue
                        misses = 0
                    elif controls.pinned:
                        check = locate(desktop, client, window, pid, pos, scale, samples)
                        # The helper can publish before the SDK redraws the status bar. Only wait while
                        # the old icon is still verified and a new same-session sample exists.
                        if not check and any(item.get('metric', 'speed') == metric and self._card_session(key) == session
                                             for key, item in samples.items()):
                            old = locate(desktop, client, window, pid, pos, scale, {marker: data}, hit)
                            if changing_since is None:
                                changing_since = now
                            if old == hit and now - changing_since < .35:
                                continue
                        if (not check or check[1] != lang or check[2][:2] != rect[:2]
                                or check[0] not in samples or samples[check[0]].get('metric', 'speed') != metric
                                or self._card_session(check[0]) != session):
                            break
                        changing_since = None
                        hit = check
                        marker, lang, rect = hit[:3]
                        data = _marked_card(samples[marker], hit)
                        action = 'redraw'
                    else:
                        break
                    next_probe = now + .20
                if action == 'redraw':
                    payload = controls.payload(data)
                    updated = self.render(payload, draw_scale, lang)
                    if updated[:2] != card[:2]:
                        natural = self.render(payload, scale, lang) if draw_scale != scale else updated
                        layout = desktop.speed_layout(window, rect, natural[0], natural[1], scale)
                        if not layout:
                            break
                        draw_scale, x, y = layout
                        updated = natural if draw_scale == scale else self.render(payload, draw_scale, lang)
                        controls.bounds = x, y, x + updated[0], y + updated[1]
                        controls.pressed = None
                    controls.buttons = card_buttons(payload, draw_scale)
                    if (not set(required) <= controls.buttons.keys() or marker not in self.snapshot()
                            or not desktop.show(rect, updated, draw_scale, controls=controls)):
                        break
                    card = updated
        except (ValueError, TypeError, OSError, OverflowError, AttributeError, ImportError):
            return bool(desktop.visible) or not _still_over(desktop, focus, hit)
        return True


def _same_window(current, focus):
    return current[:2] == focus[:2] and current[3] == focus[3]


def _contains(point, rect):
    left, top, right, bottom = rect
    return left <= point[0] < right and top <= point[1] < bottom


def _still_over(desktop, focus, hit):
    current = desktop.foreground()
    return current and _same_window(current, focus) and _contains(current[2], hit[2])


def _padded(rect, scale):
    pad = round(3 * scale)
    left, top, right, bottom = rect
    return left - pad, top - pad, right + pad, bottom + pad


def _union_bounds(rects):
    return (min(rect[0] for rect in rects), min(rect[1] for rect in rects),
            max(rect[2] for rect in rects), max(rect[3] for rect in rects))


def _anchor_point(area, scale):
    left, top, _, bottom = area
    return left + round(9 * scale), (top + bottom) // 2


def _cursor_guard_rect(hit, scale):
    left, top, right, bottom = hit[2]
    text_left = left + round(18 * scale)
    text_right = right - round(3 * scale)
    if text_right - text_left < round(2 * scale):
        return None
    return text_left, top, text_right, bottom


def _band_text_rect(client, pid, point, scale):
    """Rect of a status-band text node under the pointer (including labels without a hover marker)."""
    try:
        with _result(client, 7, [wt.POINT], wt.POINT(*point)) as element:
            if not element or _element_process_id(element) != pid or _element_control_type(element) != 50020:
                return None
            bounds = _element_bounds(element)
            if (not _contains(point, bounds) or not 8 * scale <= bounds[3] - bounds[1] <= 28 * scale
                    or not 0 < bounds[2] - bounds[0] <= 560 * scale):
                return None
            with _parent_element(client, element) as parent:
                if not parent or _element_process_id(parent) != pid or _element_control_type(parent) != 50026:
                    return None
                value = Variant()
                hr = _method(parent, 10, ct.c_int, ct.POINTER(Variant))(parent, 30005, ct.byref(value))
                try:
                    if hr < 0 or value.vt != 8 or not value.bstr or ct.wstring_at(value.bstr) != '插件状态':
                        return None
                finally:
                    if value.bstr:
                        ct.WinDLL('oleaut32').SysFreeString(PTR(value.bstr))
            return _padded(bounds, scale)
    except Exception:
        return None


def _hit_rank(hit, point):
    left, top, right, bottom = hit[2]
    center = ((left + right) / 2, (top + bottom) / 2)
    distance = (point[0] - center[0]) ** 2 + (point[1] - center[1]) ** 2
    return distance, (right - left) * (bottom - top)


def _tree_adjacent(origin, boxes, scale):
    left, top, right, bottom = origin
    best = None
    for bounds in boxes:
        gap = bounds[0] - right
        if not (-scale <= gap <= 8 * scale):
            continue
        if abs(bounds[1] + bounds[3] - top - bottom) > 6 * scale:
            continue
        score = (abs(gap), bounds[0], bounds[1], bounds[2])
        if best is None or score < best[0]:
            best = (score, bounds)
    return best[1] if best else None


def locate(desktop, client, window, pid, point, scale, samples, shown=None, tree=True, shifts=True):
    """Measure the named icon and its one or two adjacent text boxes. Never fetch text."""
    if not samples or shown and (shown[0] not in samples or not _contains(point, shown[2])):
        return None
    if shown:
        samples = {shown[0]: samples[shown[0]]}
        start = _anchor_point(shown[2], scale)
    else:
        start = point

    def probe(position):
        if desktop.inside(window, position):
            return _element_at(client, pid, position, scale, samples)
        return None

    def adjacent(rect, direction):
        left, top, right, bottom = rect
        edge = right if direction > 0 else left
        for gap in (6, 3, 9):
            position = (edge + direction * round(gap * scale), (top + bottom) // 2)
            other = probe(position)
            if other:
                bounds = other[0]
                distance = bounds[0] - right if direction > 0 else left - bounds[2]
                if -scale <= distance <= 8 * scale and abs(bounds[1] + bounds[3] - top - bottom) <= 6 * scale:
                    return other
                break
        return None

    def resolve(position):
        current = probe(position)
        for _ in range(2):
            if not current or current[1]:
                break
            current = adjacent(current[0], -1)
        if not current or not current[1]:
            return None
        bounds, (key, lang, suffix, *delay) = current
        left, top, right, bottom = bounds
        for _ in range(2 if suffix else 1):
            part = adjacent(bounds, 1)
            if not part or part[1]:
                break
            bounds = part[0]
            top, right, bottom = min(top, bounds[1]), bounds[2], max(bottom, bounds[3])
        area = _padded((left, top, right, bottom), scale)
        if _contains(point, area):
            return (key, lang, area, *delay)
        return None

    if shown:
        # The cursor guard covers the value text, so verify the icon label instead of re-measuring text boxes.
        current = probe(start)
        if (current and current[1] and current[1][0] == shown[0] and current[1][1] == shown[1]
                and tuple(current[1][3:]) == tuple(shown[3:])):
            return shown
        return None
    hit = resolve(start)
    if hit is None and not shown and client is not None and desktop.inside(window, point):
        hit = _container_locate(client, pid, point, scale, samples)
    if hit is None and not shown and shifts:
        step = max(1, round(6 * scale))
        candidates = []
        for dx, dy in ((step, 0), (-step, 0), (0, step), (0, -step),
                       (step, step), (step, -step), (-step, step), (-step, -step)):
            candidate = resolve((point[0] + dx, point[1] + dy))
            if candidate:
                candidates.append(candidate)
        if candidates:
            hit = min(candidates, key=lambda item: _hit_rank(item, point))
    if tree and hit is None and client is not None and desktop.inside(window, point):
        try:
            hit = _tree_locate(client, window, pid, point, scale, samples)
        except Exception:
            hit = None
    return hit

class Variant(ct.Structure):
    _fields_ = [('vt', wt.WORD), ('reserved', wt.WORD * 3), ('bstr', PTR), ('extra', PTR)]


def _method(interface, slot, *types):
    table = ct.cast(interface, ct.POINTER(ct.POINTER(PTR))).contents
    prototype = ct.WINFUNCTYPE(ct.c_long, PTR, *types)
    return prototype(table[slot])


def _check(status):
    if status < 0:
        raise OSError('UI automation failed')


@contextmanager
def _result(interface, slot, types, *args):
    output = PTR()
    _check(_method(interface, slot, *types, OUT)(interface, *args, ct.byref(output)))
    try:
        yield output
    finally:
        if output:
            _method(output, 2)(output)


@contextmanager
def automation():
    ole = ct.WinDLL('ole32')
    _check(ole.CoInitializeEx(None, 0))
    try:
        clsid = uuid.UUID('ff48dba4-60ef-4201-aa87-54103eef594e').bytes_le
        iid = uuid.UUID('30cbe57d-d9d0-452a-ab13-7ac5ac4825ee').bytes_le
        client = PTR()
        _check(ole.CoCreateInstance(clsid, None, 1, iid, ct.byref(client)))
        try:
            yield client
        finally:
            _method(client, 2)(client)
    finally:
        ole.CoUninitialize()


@contextmanager
def name_condition(client, label):
    strings = ct.WinDLL('oleaut32')
    strings.SysAllocString.restype = PTR
    value = Variant(vt=8, bstr=strings.SysAllocString(ct.c_wchar_p(label)))
    if not value.bstr:
        raise MemoryError()
    try:
        with _result(client, 23, [INT, Variant], 30005, value) as condition:
            yield condition
    finally:
        strings.SysFreeString(PTR(value.bstr))


def _element_process_id(element):
    value = INT()
    _check(_method(element, 20, ct.POINTER(INT))(element, ct.byref(value)))
    return value.value


def _element_control_type(element):
    value = INT()
    _check(_method(element, 21, ct.POINTER(INT))(element, ct.byref(value)))
    return value.value


def _element_bounds(element):
    rect = wt.RECT()
    _check(_method(element, 43, ct.POINTER(wt.RECT))(element, ct.byref(rect)))
    bounds = rect.left, rect.top, rect.right, rect.bottom
    if bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
        raise OSError('Invalid element bounds')
    return bounds


@contextmanager
def control_condition(client, control_type):
    value = Variant(vt=3, bstr=control_type)
    with _result(client, 23, [INT, Variant], 30003, value) as condition:
        yield condition


@contextmanager
def _element_from_handle(client, window):
    with _result(client, 6, [PTR], window) as element:
        yield element


@contextmanager
def _point_element(client, point):
    with _result(client, 7, [wt.POINT], wt.POINT(*point)) as element:
        yield element if element else None


@contextmanager
def _parent_element(client, element):
    walker = PTR()
    _check(_method(client, 14, OUT)(client, ct.byref(walker)))
    if not walker:
        return
    try:
        parent = PTR()
        status = _method(walker, 3, PTR, OUT)(walker, element, ct.byref(parent))
        if status < 0 or not parent:
            return
        try:
            yield parent
        finally:
            _method(parent, 2)(parent)
    finally:
        _method(walker, 2)(walker)


TREE_ELEMENT_LIMIT = 8192
TREE_ROW_TOLERANCE = 48


@contextmanager
def _descendants(client, root, control_type, pid, point, scale, limit=TREE_ELEMENT_LIMIT):
    """Stream FindAll descendants, keeping only same-row candidates and releasing each other element at once.

    Text elements expose only their bounding rectangle; their names and values are never read.
    Candidate Image elements stay referenced until the context exits for marker matching.
    """
    with control_condition(client, control_type) as condition:
        with _result(root, 6, [INT, PTR], 4, condition) as array:
            if not array:
                yield []
                return
            count = INT()
            _check(_method(array, 3, ct.POINTER(INT))(array, ct.byref(count)))
            found = []
            try:
                for index in range(min(max(count.value, 0), limit)):
                    element = PTR()
                    _check(_method(array, 4, INT, OUT)(array, index, ct.byref(element)))
                    if not element:
                        continue
                    keep = False
                    try:
                        if control_type == 50006:
                            if _element_process_id(element) != pid:
                                continue
                            bounds = _element_bounds(element)
                            width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
                            if not (8 * scale <= width <= 24 * scale and 8 * scale <= height <= 28 * scale):
                                continue
                            if abs((bounds[1] + bounds[3]) / 2 - point[1]) > TREE_ROW_TOLERANCE * scale:
                                continue
                            found.append((element, bounds))
                            keep = True
                        else:
                            bounds = _element_bounds(element)
                            width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
                            if not (0 < width <= 560 * scale and 8 * scale <= height <= 28 * scale):
                                continue
                            if abs((bounds[1] + bounds[3]) / 2 - point[1]) > TREE_ROW_TOLERANCE * scale:
                                continue
                            found.append((None, bounds))
                    finally:
                        if not keep:
                            _method(element, 2)(element)
                yield found
            finally:
                for element, _ in found:
                    if element:
                        _method(element, 2)(element)


def _marked_card(sample, hit):
    if sample.get('metric') != 'system':
        return sample
    # The SDK has already applied the user's switches, thresholds and two-sample rule.
    # No settings, numbers, paths or identities travel in the accessibility suffix.
    if len(hit) >= 5 and hit[4] in ('critical', 'warning'):
        return dict(sample, severity=hit[4])
    return dict(sample, severity='ok') if sample.get('sampled_at_ms') else sample


def _labels(samples):
    for key, sample in samples.items():
        metric = sample.get('metric', 'speed')
        marker = key.split(':')[0]
        for lang, label, ending in zip(('zh', 'en'), NAMES[metric], (' · 用量状态栏 #', ' · Usage bar #')):
            for ms in (500, 100, 240, 800, 1000, 1500, 2000):
                delay = () if ms == 500 else (ms,)
                name = label + ending + marker + ('' if ms == 500 else f'@{ms}')
                yield name, (key, lang, metric == 'speed', *delay)
                if metric == 'system':
                    yield name + '!w', (key, lang, False, ms, 'warning')
                    yield name + '!c', (key, lang, False, ms, 'critical')
                if metric in ('turn', 'session', 'today', 'project', 'git', 'all'):
                    yield name + '+', (key, lang, True, *delay)


def _match_label(client, element, samples):
    with ExitStack() as stack:
        labels = [(stack.enter_context(name_condition(client, name)), hit) for name, hit in _labels(samples)]

        def matches(candidates):
            if len(candidates) == 1:
                with _result(element, 5, [INT, PTR], 1, candidates[0][0]) as match:
                    return bool(match)
            conditions = (PTR * len(candidates))(*(item[0] for item in candidates))
            with _result(client, 30, [OUT, INT], conditions, len(candidates)) as condition:
                with _result(element, 5, [INT, PTR], 1, condition) as match:
                    return bool(match)

        if not labels or not matches(labels):
            return None
        while len(labels) > 1:
            middle = len(labels) // 2
            labels = labels[:middle] if matches(labels[:middle]) else labels[middle:]
        return labels[0][1] if matches(labels) else None


def _items_locate(client, icons, boxes, point, scale, samples):
    """Fit icon and adjacent text boxes into item containers and pick the nearest hit."""
    candidates = []
    for element, icon in icons:
        first = _tree_adjacent(icon, boxes, scale)
        if not first:
            continue
        second = _tree_adjacent(first, boxes, scale)
        rough = _padded(_union_bounds((icon, first) + ((second,) if second else ())), scale)
        if not _contains(point, rough):
            continue
        matched = _match_label(client, element, samples)
        if not matched:
            continue
        key, lang, suffix, *delay = matched
        used = (icon, first) + ((second,) if suffix and second else ())
        area = _padded(_union_bounds(used), scale)
        if _contains(point, area):
            candidates.append((key, lang, area, *delay))
    return min(candidates, key=lambda item: _hit_rank(item, point)) if candidates else None


def _row_locate(client, root, pid, point, scale, samples):
    with _descendants(client, root, 50006, pid, point, scale) as icons:
        if not icons:
            return None
        with _descendants(client, root, 50020, pid, point, scale) as texts:
            return _items_locate(client, icons, [bounds for _, bounds in texts], point, scale, samples)


def _container_locate(client, pid, point, scale, samples):
    """Hit-test the shared row container (icon plus following text) returned by UIA at the pointer."""
    try:
        with _point_element(client, point) as element:
            if not element or _element_process_id(element) != pid:
                return None
            control = _element_control_type(element)
            if control not in (50006, 50020, 50026):
                return None
            bounds = _element_bounds(element)
            if not _contains(point, bounds):
                return None
            width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
            if control == 50026:
                if not 12 * scale <= height <= 96 * scale:
                    return None
                return _row_locate(client, element, pid, point, scale, samples)
            if not 8 * scale <= height <= 28 * scale:
                return None
            if control == 50006:
                if not 8 * scale <= width <= 24 * scale:
                    return None
            elif not 0 < width <= 560 * scale:
                return None
            with _parent_element(client, element) as parent:
                if not parent or _element_process_id(parent) != pid or _element_control_type(parent) != 50026:
                    return None
                box = _element_bounds(parent)
                if not _contains(point, box) or not 12 * scale <= box[3] - box[1] <= 96 * scale:
                    return None
                return _row_locate(client, parent, pid, point, scale, samples)
    except Exception:
        return None


def _tree_locate(client, window, pid, point, scale, samples):
    """Bounded geometry fallback inside the foreground window. Text names are never read."""
    try:
        with _element_from_handle(client, window) as root:
            if not root or _element_process_id(root) != pid:
                return None
            return _row_locate(client, root, pid, point, scale, samples)
    except Exception:
        return None

def _element_at(client, pid, point, scale, samples):
    with _result(client, 7, [wt.POINT], wt.POINT(*point)) as element:
        if not element:
            return None
        for slot, allowed in ((20, (pid,)), (21, (50006, 50020))):
            value = INT()
            _check(_method(element, slot, ct.POINTER(INT))(element, ct.byref(value)))
            if value.value not in allowed:
                return None
        image = value.value == 50006
        rect = wt.RECT()
        _check(_method(element, 43, ct.POINTER(wt.RECT))(element, ct.byref(rect)))
        bounds = rect.left, rect.top, rect.right, rect.bottom
        if not _contains(point, bounds) or not 8 * scale <= rect.bottom - rect.top <= 28 * scale:
            return None
        if not image:
            if 0 < rect.right - rect.left <= 560 * scale:
                return bounds, None
            return None
        if 8 * scale <= rect.right - rect.left <= 24 * scale:
            hit = _match_label(client, element, samples)
            if hit:
                return bounds, hit
        return None


class Monitor(ct.Structure):
    _fields_ = [('size', DWORD), ('bounds', wt.RECT), ('work', wt.RECT), ('flags', DWORD)]


def position(rect, work, width, height, gap):
    left, top, _, bottom = rect
    horizontal = min(left, work.right - width)
    vertical = top - height - gap
    if vertical < work.top:
        vertical = bottom + gap
    return max(work.left, horizontal), max(work.top, min(vertical, work.bottom - height))


def speed_layout(rect, work, client, width, height, scale):
    """Stay inside the foreground client and monitor. Never cover the anchor."""
    left, top = max(work.left, client.left), max(work.top, client.top)
    right, bottom = min(work.right, client.right), min(work.bottom, client.bottom)
    if width <= 0 or height <= 0 or not (left <= rect[0] < right and top <= rect[1] < bottom):
        return None
    gap = max(3, round(7 * scale))
    spaces = ((left, top, right, rect[1] - gap), (left, rect[3] + gap, right, bottom),
              (rect[2] + gap, top, right, bottom), (left, top, rect[0] - gap, bottom))
    best = None
    for x0, y0, x1, y1 in spaces:
        ratio = min(1, (x1 - x0 - 2) / width, (y1 - y0 - 2) / height)
        if ratio < .72 or ratio * scale < .75 or (best and ratio * scale <= best[0]):
            continue
        x = max(x0, min(rect[0], x1 - math.ceil(width * ratio) - 1))
        y = max(y0, min(rect[1] - math.ceil(height * ratio) - gap, y1 - math.ceil(height * ratio) - 1))
        best = ratio * scale, x, y
    return best


_WNDPROC = getattr(ct, 'WINFUNCTYPE', ct.CFUNCTYPE)(ct.c_ssize_t, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)


class WindowClass(ct.Structure):
    _fields_ = [('style', wt.UINT), ('proc', _WNDPROC), ('class_extra', INT), ('window_extra', INT),
                ('instance', PTR), ('icon', PTR), ('cursor', PTR), ('brush', PTR),
                ('menu', wt.LPCWSTR), ('name', wt.LPCWSTR)]


def _bind(dll, name, result, *args):
    function = getattr(dll, name)
    function.restype = result
    function.argtypes = args
    return function


class Message(ct.Structure):
    _fields_ = [('hwnd', wt.HWND), ('message', wt.UINT), ('wParam', wt.WPARAM),
                ('lParam', wt.LPARAM), ('time', DWORD), ('pt', wt.POINT), ('lPrivate', DWORD)]


class Desktop:
    def __init__(self):
        user = self.user = ct.WinDLL('user32')
        kernel = self.kernel = ct.WinDLL('kernel32')
        gdi = self.gdi = ct.WinDLL('gdi32')
        self.popup = self.controls = self.window_class = None
        self.interactive = self.visible = False
        self.cursor_window = self.cursor_class = None
        self.cursor_visible = False
        self.cursor_rect = None
        self.proc = _WNDPROC(self._message)
        self.cursor_proc = _WNDPROC(self._cursor_message)
        self.instance = _bind(kernel, 'GetModuleHandleW', PTR, wt.LPCWSTR)(None)
        _bind(user, 'RegisterClassW', wt.WORD, ct.POINTER(WindowClass))
        _bind(user, 'UnregisterClassW', wt.BOOL, wt.LPCWSTR, PTR)
        _bind(user, 'DefWindowProcW', ct.c_ssize_t, PTR, wt.UINT, wt.WPARAM, wt.LPARAM)
        _bind(user, 'LoadCursorW', PTR, PTR, PTR)
        self.cursor_arrow = user.LoadCursorW(None, 32512)
        _bind(user, 'SetCursor', PTR, PTR)
        _bind(user, 'SetWindowPos', wt.BOOL, PTR, PTR, INT, INT, INT, INT, wt.UINT)
        _bind(user, 'GetClientRect', wt.BOOL, PTR, ct.POINTER(wt.RECT))
        _bind(user, 'ClientToScreen', wt.BOOL, PTR, ct.POINTER(wt.POINT))
        _bind(user, 'PeekMessageW', wt.BOOL, ct.POINTER(Message), wt.HWND, wt.UINT, wt.UINT, wt.UINT)
        _bind(user, 'DispatchMessageW', ct.c_ssize_t, ct.POINTER(Message))
        _bind(user, 'SetThreadDpiAwarenessContext', PTR, PTR)(-4)
        _bind(user, 'GetForegroundWindow', PTR)
        _bind(user, 'GetCursorPos', wt.BOOL, ct.POINTER(wt.POINT))
        _bind(user, 'GetWindowThreadProcessId', DWORD, PTR, ct.POINTER(DWORD))
        _bind(user, 'GetDpiForWindow', INT, PTR)
        _bind(user, 'GetAncestor', PTR, PTR, INT)
        _bind(user, 'WindowFromPoint', PTR, wt.POINT)
        _bind(user, 'MonitorFromPoint', PTR, wt.POINT, INT)
        _bind(user, 'GetMonitorInfoW', INT, PTR, ct.POINTER(Monitor))
        _bind(kernel, 'OpenProcess', PTR, DWORD, INT, DWORD)
        _bind(kernel, 'QueryFullProcessImageNameW', INT, PTR, DWORD, wt.LPWSTR, ct.POINTER(DWORD))
        _bind(kernel, 'CloseHandle', INT, PTR)
        _bind(user, 'CreateWindowExW', PTR, DWORD, wt.LPCWSTR, wt.LPCWSTR, DWORD,
              INT, INT, INT, INT, PTR, PTR, PTR, PTR)
        _bind(user, 'ShowWindow', INT, PTR, INT)
        _bind(user, 'DestroyWindow', INT, PTR)
        _bind(user, 'UpdateLayeredWindow', INT, PTR, PTR, PTR, PTR, PTR, PTR, DWORD, PTR, DWORD)
        _bind(gdi, 'CreateCompatibleDC', PTR, PTR)
        _bind(gdi, 'CreateDIBSection', PTR, PTR, PTR, INT, OUT, PTR, DWORD)
        _bind(gdi, 'SelectObject', PTR, PTR, PTR)
        _bind(gdi, 'DeleteObject', INT, PTR)
        _bind(gdi, 'DeleteDC', INT, PTR)

    def _message(self, hwnd, message, wparam, lparam):
        controls = self.controls
        if message == 0x21:  # WM_MOUSEACTIVATE / MA_NOACTIVATE
            return 3
        if controls and hwnd == self.popup and self.visible and self.user.GetForegroundWindow() == controls.target:
            if message == 0x84:  # HTCLIENT
                return 1
            if message == 0x20:  # cursor only while over our popup
                self.user.SetCursor(self.user.LoadCursorW(None, 32649 if controls.hot else 32512))
                return 1
            if message in (0x200, 0x201, 0x202, 0x1F, 0x215, 0x2A3, 0x10):
                controls.input(message, lparam)
                return 0
        if message == 0x84:  # HTTRANSPARENT on loss of foreground
            return -1
        if message in (0x10, 0x201, 0x202):
            return 0
        return self.user.DefWindowProcW(hwnd, message, wparam, lparam)

    def _cursor_message(self, hwnd, message, wparam, lparam):
        # Keep the pointer an arrow while it rests on status-bar text; the guard never paints.
        if message == 0x20:  # WM_SETCURSOR: arrow over protected status text
            self.user.SetCursor(self.cursor_arrow)
            return 1
        if message == 0x84:  # WM_NCHITTEST: stay hit-testable
            return 1
        if message == 0x21:  # WM_MOUSEACTIVATE
            return 3
        if message == 0x14:  # WM_ERASEBKGND: never paint
            return 1
        if message in (0x10, 0x201, 0x202, 0x204, 0x205, 0x20A, 0x20E):
            return 0
        return self.user.DefWindowProcW(hwnd, message, wparam, lparam)

    def _create_cursor(self):
        if self.cursor_window:
            return self.cursor_window
        if not self.cursor_class:
            name = 'MiniMaxCursor_' + secrets.token_hex(8)
            definition = WindowClass(proc=self.cursor_proc, name=name, instance=self.instance,
                                     cursor=self.cursor_arrow)
            if not self.user.RegisterClassW(ct.byref(definition)):
                return None
            self.cursor_class = name
        self.cursor_window = self.user.CreateWindowExW(
            0x08000000 | 0x80 | 0x8, self.cursor_class, '', 0x80000000,
            0, 0, 1, 1, None, None, self.instance, None)
        if not self.cursor_window:
            self.user.UnregisterClassW(self.cursor_class, self.instance)
            self.cursor_class = None
        return self.cursor_window

    def show_cursor_guard(self, rect):
        if rect is None:
            self.hide_cursor_guard()
            return
        hwnd = self._create_cursor()
        if not hwnd:
            return
        left, top, right, bottom = (int(value) for value in rect)
        target = (left, top, max(1, right - left), max(1, bottom - top))
        if self.cursor_visible and self.cursor_rect == target:
            return
        if self.user.SetWindowPos(hwnd, ct.c_void_p(-1), left, top, target[2], target[3],
                                  0x10 | 0x40):  # SWP_NOACTIVATE | SWP_SHOWWINDOW
            self.cursor_visible = True
            self.cursor_rect = target

    def hide_cursor_guard(self):
        if self.cursor_window and self.cursor_visible:
            self.user.ShowWindow(self.cursor_window, 0)
        self.cursor_visible = False
        self.cursor_rect = None

    def _create(self, interactive):
        if self.popup and self.interactive != interactive:
            self.hide()
            self.user.DestroyWindow(self.popup)
            self.popup = None
        if self.popup:
            return self.popup
        if interactive and not self.window_class:
            name = 'MiniMaxLocalUsage_' + secrets.token_hex(8)
            definition = WindowClass(proc=self.proc, name=name, instance=self.instance,
                                     cursor=self.user.LoadCursorW(None, 32512))
            if not self.user.RegisterClassW(ct.byref(definition)):
                return None
            self.window_class = name
        # WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TOOLWINDOW. Only legacy read-only cards are topmost.
        styles = 0x08000000 | 0x80000 | 0x80 | (0 if interactive else 0x20 | 0x8)
        self.interactive = interactive
        self.popup = self.user.CreateWindowExW(styles, self.window_class if interactive else 'STATIC', '',
            0x80000000, 0, 0, 0, 0, None, None, self.instance, None)
        return self.popup

    def speed_layout(self, window, rect, width, height, scale):
        client, origin = wt.RECT(), wt.POINT()
        monitor = self.user.MonitorFromPoint(wt.POINT(*rect[:2]), 2)
        info = Monitor(size=ct.sizeof(Monitor))
        if (not self.user.GetMonitorInfoW(monitor, ct.byref(info)) or not self.user.GetClientRect(window, ct.byref(client))
                or not self.user.ClientToScreen(window, ct.byref(origin))):
            return None
        bounds = wt.RECT(origin.x, origin.y, origin.x + client.right, origin.y + client.bottom)
        return speed_layout(rect, info.work, bounds, width, height, scale)

    def in_bounds(self, window, bounds):
        client, origin = wt.RECT(), wt.POINT()
        if not self.user.GetClientRect(window, ct.byref(client)) or not self.user.ClientToScreen(window, ct.byref(origin)):
            return False
        return (origin.x <= bounds[0] < bounds[2] <= origin.x + client.right and
                origin.y <= bounds[1] < bounds[3] <= origin.y + client.bottom)

    def inside(self, window, point):
        if self.user.GetForegroundWindow() != window:
            return False
        root = self.user.GetAncestor(self.user.WindowFromPoint(wt.POINT(*point)), 2)
        return root == window or (self.cursor_window is not None and root == self.cursor_window)

    def foreground(self):
        window = self.user.GetForegroundWindow()
        pid = DWORD()
        if not window or not self.user.GetWindowThreadProcessId(window, ct.byref(pid)):
            return None
        handle = self.kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return None
        try:
            size = DWORD(1024)
            path = ct.create_unicode_buffer(size.value)
            if not self.kernel.QueryFullProcessImageNameW(handle, 0, path, ct.byref(size)):
                return None
            if Path(path.value).name.casefold() != HOST:
                return None
        finally:
            self.kernel.CloseHandle(handle)
        cursor = wt.POINT()
        if not self.user.GetCursorPos(ct.byref(cursor)):
            return None
        point = cursor.x, cursor.y
        if self.inside(window, point) or (self.controls and window == self.controls.target and self.visible):
            return window, pid.value, point, (self.user.GetDpiForWindow(window) or 96) / 96
        return None

    def pump(self):
        message = Message()
        while self.popup and self.user.PeekMessageW(ct.byref(message), self.popup, 0, 0, 1):
            self.user.DispatchMessageW(ct.byref(message))
        while self.cursor_window and self.user.PeekMessageW(ct.byref(message), self.cursor_window, 0, 0, 1):
            self.user.DispatchMessageW(ct.byref(message))

    def show(self, rect, card, scale, controls=None):
        width, height, pixels = card
        if len(pixels) != width * height * 4:
            return False
        if controls:
            if self.user.GetForegroundWindow() != controls.target:
                return False
            dest = wt.POINT(*controls.bounds[:2])
        else:
            monitor = self.user.MonitorFromPoint(wt.POINT(*rect[:2]), 2)
            info = Monitor(size=ct.sizeof(Monitor))
            if not self.user.GetMonitorInfoW(monitor, ct.byref(info)):
                return False
            dest = wt.POINT(*position(rect, info.work, width, height, round(9 * scale)))
        if not self._create(controls is not None):
            return False
        self.controls = controls
        memory = self.gdi.CreateCompatibleDC(None)
        if not memory:
            return
        bitmap = previous = None
        try:
            header = (ct.c_long * 10)(40, width, -height, (32 << 16) | 1)
            bits = PTR()
            bitmap = self.gdi.CreateDIBSection(memory, header, 0, ct.byref(bits), None, 0)
            if not bitmap or not bits:
                return
            ct.memmove(bits, pixels, len(pixels))
            previous = self.gdi.SelectObject(memory, bitmap)
            blend = (ct.c_ubyte * 4)(0, 0, 255, 1)
            if previous and self.user.UpdateLayeredWindow(self.popup, None, ct.byref(dest),
                    ct.byref(wt.SIZE(width, height)), memory, ct.byref(wt.POINT()), 0, blend, 2):
                if controls:
                    if self.user.GetForegroundWindow() != controls.target or not self.in_bounds(controls.target, controls.bounds):
                        return False
                    # Raise the card above the re-activated host (hidden on foreground loss).
                    if not self.user.SetWindowPos(self.popup, ct.c_void_p(-1), 0, 0, 0, 0,
                            0x01 | 0x02 | 0x10 | 0x40):  # HWND_TOPMOST | NOSIZE | NOMOVE | NOACTIVATE | SHOWWINDOW
                        return False
                else:
                    self.user.ShowWindow(self.popup, 4)
                self.visible = True
                return True
        finally:
            if previous:
                self.gdi.SelectObject(memory, previous)
            if bitmap:
                self.gdi.DeleteObject(bitmap)
            self.gdi.DeleteDC(memory)

    def hide(self):
        self.controls = None
        if self.visible:
            self.user.ShowWindow(self.popup, 0)
            self.visible = False

    def close(self):
        self.hide()
        self.hide_cursor_guard()
        if self.popup:
            self.user.DestroyWindow(self.popup)
            self.popup = None
        if self.window_class:
            self.user.UnregisterClassW(self.window_class, self.instance)
            self.window_class = None
        if self.cursor_window:
            self.user.DestroyWindow(self.cursor_window)
            self.cursor_window = None
        if self.cursor_class:
            self.user.UnregisterClassW(self.cursor_class, self.instance)
            self.cursor_class = None
