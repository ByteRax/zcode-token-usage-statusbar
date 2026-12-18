"""Off-screen MiniMax metric cards for a Win32 layered window."""

import math
import os
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


INK, MUTED, FAINT = '#f5f6f8', '#b7bbc4', '#969da8'
GREEN, BLUE, GOLD, VIOLET, RED = '#62c799', '#44c4ff', '#edb052', '#bd9bff', '#ff8587'
TRACK = '#3d4045'
MISSING = '—'

_ICONS = {
    'turn': [[(1, 2), (17, 2), (17, 13), (7, 13), (2, 17), (2, 2)], [(5, 6), (13, 6)], [(5, 9), (10, 9)]],
    'session': [[(1, 5), (13, 5), (13, 14), (6, 14), (1, 17), (1, 5)], [(5, 1), (17, 1), (17, 10)]],
    'today': [[(1, 3), (17, 3), (17, 17), (1, 17), (1, 3)], [(1, 8), (17, 8)],
              [(5, 1), (5, 5)], [(13, 1), (13, 5)], [(5, 12), (8, 12)]],
    'project': [[(1, 3), (7, 3), (9, 6), (17, 6), (17, 16), (1, 16), (1, 3)]],
    'all': [[(1, 5), (9, 1), (17, 5), (9, 9), (1, 5)], [(1, 9), (9, 13), (17, 9)], [(1, 13), (9, 17), (17, 13)]],
    'system': [[(1, 2), (17, 2), (17, 13), (1, 13), (1, 2)], [(9, 13), (9, 17)], [(5, 17), (13, 17)],
               [(3, 9), (6, 9), (8, 5), (10, 10), (13, 7), (15, 7)]],
    'tools': [[(17, 4), (13, 8), (10, 5), (14, 1), (9, 2), (7, 5), (7, 8), (1, 14),
               (4, 17), (10, 11), (14, 11), (17, 8), (17, 4)]],
    'git': [[(4, 4), (4, 14)], [(14, 4), (14, 7), (12, 9), (7, 9), (4, 12)]],
    'context': [[(10, 1), (10, 8), (17, 8)]],
    'cache': [[(2, 4), (2, 14)], [(16, 4), (16, 14)]],
    'model': [[(9, 0), (12, 6), (18, 9), (12, 12), (9, 18), (6, 12), (0, 9), (6, 6), (9, 0)]],
    'quota': [[(9, 11), (14, 6)]],
}


@lru_cache(maxsize=24)
def _font(size, bold):
    fonts = Path(os.environ.get('WINDIR', 'C:/Windows')) / 'Fonts'
    return ImageFont.truetype(str(fonts / ('msyhbd.ttc' if bold else 'msyh.ttc')), size)


def _positive(value):
    return type(value) in (int, float) and 0 < value < 2**53 and math.isfinite(value)


def _rate(value):
    return f'{value:.1f}' if value < 100000 else f'{value:.2g}'


def _elapsed(ms):
    return f'{ms:.0f} ms' if ms < 1000 else f'{ms / 1000:.2f} s'


class _Canvas:
    def __init__(self, width, height, scale, data=None, zh=False):
        self.controls = data if data is not None and data.get('interactive') is True else None
        self.zh = zh
        if self.controls is not None:
            width = _interactive_width(data)
        self.scale = max(0.75, min(4, scale))
        self.factor = max(2, self.scale)
        self.width, self.height = width, height
        self.right = width - 19
        self.image = Image.new('RGBA', self.box(width, height))
        self.draw = ImageDraw.Draw(self.image)
        self.draw.rounded_rectangle((0, 0, self.image.width - 1, self.image.height - 1), self.px(12),
                                    fill='#262729', outline='#45474c', width=self.px(1))

    def px(self, value):
        return round(value * self.factor)

    def box(self, *coords):
        return tuple(map(self.px, coords))

    def text(self, left, middle, value, size=13, color=INK, bold=False, right=False, limit=None, center=False):
        font = _font(self.px(size), bold)
        if limit and font.getlength(value) > self.px(limit):
            value = _prefix(value, font, self.px(limit), '…') + '…'
        anchor = 'mm' if center else 'rm' if right else 'lm'
        self.draw.text(self.box(left, middle), value, fill=color, font=font, anchor=anchor)
        return left + font.getlength(value) / self.factor

    def dot(self, left, middle, radius, color):
        self.draw.ellipse(self.box(left - radius, middle - radius, left + radius, middle + radius), fill=color)

    def line(self, coords, color, thickness=1):
        self.draw.line([self.box(*point) for point in coords], fill=color,
                       width=max(1, self.px(thickness)), joint='curve')

    def header(self, metric, title, scope, accent):
        for path in _ICONS[metric]:
            self.line([(19 + left, 14 + top) for left, top in path], accent, 1.6)
        if metric == 'git':
            for left, top in ((23, 17), (23, 29), (33, 17)):
                self.dot(left, top, 2.6, accent)
                self.dot(left, top, 1, '#262729')
        elif metric == 'cache':
            for top in (15, 20, 25):
                self.draw.arc(self.box(21, top, 35, top + 6), 0, 360 if top == 15 else 180,
                              fill=accent, width=self.px(1.5))
        elif metric in ('context', 'quota'):
            gauge = metric == 'quota'
            self.draw.arc(self.box(19, 15, 37, 32), 150 if gauge else 0, 390 if gauge else 360,
                          fill=accent, width=self.px(1.5))
            if gauge:
                self.dot(28, 25, 2, accent)
        self.text(45, 22, title, 14, bold=True)
        if self.controls is not None:
            _popup_controls(self, self.controls, self.zh, _pin_close(self.width))
        self.text(self.right - (180 if self.controls is not None else 0), 22, scope, 12, MUTED, right=True)

    def divider(self, top):
        self.line([(19, top), (self.right, top)], TRACK)

    def bar(self, left, middle, right, parts, height=8):
        def segment(start, end, color):
            if self.px(end) <= self.px(start):
                return
            self.draw.rounded_rectangle(self.box(start, middle - height / 2, end, middle + height / 2),
                                        self.px(min(height, end - start) / 2), fill=color)

        segment(left, right, TRACK)
        cursor = left
        for fraction, color in parts:
            end = min(right, cursor + (right - left) * fraction)
            segment(cursor, end, color)
            cursor = end

    def number(self, value, middle, unit, color=BLUE):
        end = self.text(18, middle, value, 31 if len(value) <= 10 else 21, color, True)
        self.text(end + 8, middle + 5, unit, 13, MUTED)

    def columns(self, middle, entries):
        for index, (name, value, color) in enumerate(entries):
            left = 19 + (self.width - 30) * index / len(entries)
            self.dot(left + 3, middle + 1, 3, color)
            self.text(left + 13, middle, name, 12, MUTED)
            self.text(left, middle + 23, _amount(value), 16, bold=True)

    def finish(self):
        image = self.image.resize((round(self.width * self.scale), round(self.height * self.scale)),
                                  Image.Resampling.LANCZOS)
        red, green, blue, alpha = image.convert('RGBa').split()
        return image.width, image.height, Image.merge('RGBA', (blue, green, red, alpha)).tobytes()


_SPEED_RANGES = {
    'recent': ('最近', 'Recent'), 'today': ('今天', 'Today'),
    '7d': ('7天', '7 days'), '30d': ('30天', '30 days'),
}
_SPEED_BUTTONS = {
    **{key: (19 + 129 * index, 125, 142 + 129 * index, 157)
       for index, key in enumerate(_SPEED_RANGES)},
    'pin': (365, 8, 452, 38), 'close': (458, 8, 529, 38),
}


_HISTORY_SIZE = (920, 506)
_HISTORY_SCOPES = {'recent': ('最近', 'Recent'), 'session': ('会话', 'Session'),
                   'project': ('项目', 'Project'), 'all': ('全部', 'All')}
_HISTORY_PERIODS = {**_SPEED_RANGES, 'month': ('本月', 'Month'), 'all': ('全部', 'All time')}
_HISTORY_PAGE = 5


# TPS_BANDS from src/overlay/02-store-bridge-and-speed-v2.js. Verified against that table in tests.
_SPEED_TIERS = (
    (2000, 0, 'Ultra', 'Ultra', '#ffcc68'),
    (1000, 2000, '极高速', 'Hyper', '#f89ddb'),
    (800, 1000, '超高速', 'Extreme', '#da9dfa'),
    (500, 800, '极速', 'Very fast', '#bc9bff'),
    (300, 500, '高速', 'Rapid', '#88b8ff'),
    (200, 300, '快速', 'Fast', '#62c8ff'),
    (150, 200, '较快', 'Brisk', '#42d9bb'),
    (70, 150, '流畅', 'Smooth', '#62c799'),
    (40, 70, '一般', 'Moderate', '#edb052'),
    (0, 40, '低速', 'Slow', '#ff8587'),
)


def _tier(rate, zh):
    if not _positive(rate):
        return MISSING, MUTED
    for lo, _, cn, en, color in _SPEED_TIERS:
        if rate >= lo:
            return cn if zh else en, color


def _timing_bars(card, timing, zh, wide):
    """Independent elapsed sums have the same scale, never a stacked breakdown."""
    n = timing['assistant_rows']
    rows = [('请求累计' if zh else 'Request sum', 'request_ms', 'request_samples', BLUE),
            ('解码累计' if zh else 'Decode sum', 'total_decode_ms', 'decode_samples', GREEN),
            ('思考累计' if zh else 'Thinking sum', 'thinking_duration_ms', 'thinking_samples', VIOLET)]
    maximum = max([1] + [timing[key] or 0 for _,key,_,_ in rows])
    if wide:
        card.text(19, 111, '最近一轮耗时分布' if zh else 'Latest turn timings', 16, INK, True)
        card.text(901, 111, (f'本会话  ·  {n} 条助手记录' if zh else f'This session  ·  {n} assistant records'), 13, MUTED, right=True)
        card.text(19, 142, '各项计时可能重叠，不可相加。各条采用同一刻度，覆盖数按本轮助手记录计。' if zh else
                  'Timers may overlap. Do not add them. Bars use one scale. Coverage counts timed assistant records.', 12, MUTED)
        card.divider(166)
        card.line([(518, 181), (518, 395)], TRACK)
        start, step, left, right, end = 211, 56, 135, 344, 495
    else:
        start, step, left, right, end = 190, 29, 130, 347, 528
    for i,(title, field, key, color) in enumerate(rows):
        value = timing[field]
        y = start + i*step
        card.text(19, y, title, 12, color, True, limit=105)
        card.bar(left, y, right, [(value / maximum, color)] if value else [], 8)
        label = (_elapsed(value) if value is not None else MISSING) + f'  ·  {timing[key]}/{n}'
        card.text(end, y, label, 12, INK, right=True, limit=end-right-8)
    rate = timing.get('average_tps')
    level, color = _tier(rate, zh)
    label = _rate(rate) + ' token/s' if _positive(rate) else MISSING
    heading = ('轮均速  ' if zh else 'Turn mean  ') + label + f"  ·  {level}  ·  {timing['samples']}/{n}"
    if not wide:
        card.text(19, 272, heading, 11, color, True, limit=290)
        card.text(528, 272, '计时重叠，不可相加' if zh else 'Overlapping timers. Do not add.', 11, MUTED, right=True, limit=209)
        return
    card.text(19, 362, heading, 14, color, True, limit=482)
    if timing.get('samples'):
        suffix = f"{timing['output_tokens']:,} tokens  /  {_elapsed(timing['decode_ms'])}"
        card.text(19, 389, ('实测输出 / 配对解码  ' if zh else 'Paired output / decode  ') + suffix, 12, MUTED, limit=482)
    card.text(540, 191, '轮均速档位  ·  token/s' if zh else 'Turn speed tiers  ·  token/s', 13, INK, True)
    for index,(lo,hi,cn,en,tint) in enumerate(reversed(_SPEED_TIERS)):
        x, y = 540 + 185*(index//5), 226 + 37*(index%5)
        active = _positive(rate) and rate >= lo and (not hi or rate < hi)
        if active:
            card.draw.rounded_rectangle(card.box(x-6, y-15, x+173, y+15), radius=card.px(6), fill='#36414b', outline=tint)
        card.dot(x+6, y, 3, tint)
        card.text(x+16, y, cn if zh else en, 12, tint, active, limit=71)
        bounds = f'{lo}–<{hi}' if hi else f'≥{lo}'
        card.text(x+166, y, bounds, 11, INK if active else MUTED, right=True, limit=82)


def _history_layout(data):
    """Use the same logical rectangles for drawing, hover readouts and click targets."""
    buttons = _pin_close(_HISTORY_SIZE[0])
    for i, name in enumerate(_HISTORY_SCOPES):
        buttons['scope-' + name] = (79 + i*77, 48, 151 + i*77, 78)
    for i, name in enumerate(_HISTORY_PERIODS):
        buttons[name] = (450 + i*76, 48, 521 + i*76, 78)
    if data.get('turn_timing'):
        buttons['timing'] = (259, 8, 404, 38)
        if data.get('show_timing'):
            return buttons
    view = data.get('speed_view') or {}
    page = data.get('speed_page', 0)
    models = view.get('models', [])
    if page > 0:
        buttons['models-prev'] = (258, 181, 303, 205)
    if len(models) > (page+1) * _HISTORY_PAGE:
        buttons['models-next'] = (316, 181, 361, 205)
    for i, _ in enumerate(models[page*_HISTORY_PAGE:(page+1)*_HISTORY_PAGE]):
        buttons[f'speed-model-{i}'] = (19, 230 + 31*i, 361, 258 + 31*i)
    if data.get('selected_range') == 'month':
        months = data['speed_history']['months']
        index = months.index(data['speed_month'])
        if index + 1 < len(months):
            buttons['month-prev'] = (397, 180, 431, 207)
        if index:
            buttons['month-next'] = (546, 180, 580, 207)
        buttons['month-picker'] = (436, 180, 541, 207)
        if data.get('speed_picker'):
            for i, name in enumerate(months):
                x, y = 401 + 125*(i%4), 220 + 40*(i//4)
                buttons['pick-' + name] = (x, y, x+118, y+34)
            return buttons
    buckets = view.get('buckets', [])
    if buckets:
        buttons['chart-heat'] = (729, 180, 812, 207)
        buttons['chart-bars'] = (818, 180, 901, 207)
        if data['speed_chart'] == 'heat':
            cols = {'day': 7, 'turn': 6, 'hour': 6, 'month': 4}[view['unit']]
            offset = datetime.strptime(buckets[0]['label'], '%Y-%m-%d').weekday() if view['unit'] == 'day' else 0
            rows = (len(buckets)+offset+cols-1)//cols
            h = min(45, 151 / rows)
            for i in range(len(buckets)):
                x, y = (i + offset) % cols, (i + offset) // cols
                buttons[f'bucket-{i}'] = (397 + 505*x/cols, 231 + h*y, 394 + 505*(x+1)/cols, 228 + h*(y+1))
        else:
            for i in range(len(buckets)):
                buttons[f'bucket-{i}'] = (397 + i*504/len(buckets), 220, 397 + (i+1)*504/len(buckets), 379)
    return buttons


def _history_rate(row):
    speed = row.get('average_tps')
    return _rate(speed) if _positive(speed) and row.get('samples') else MISSING


def _history_plot(card, data, buttons, view, zh):
    hot = data.get('hot')
    if data.get('selected_range') == 'month':
        for action, name in [('month-prev', '‹'), ('month-next', '›'), ('month-picker', data['speed_month'])]:
            if action in buttons:
                _table_control(card, buttons[action], name, hot == action, action == 'month-picker')
                if action == 'month-picker':
                    # Some Windows UI fonts lack the small down-triangle glyph.
                    _, top, right, bottom = buttons[action]
                    x, y = right - 12, (top + bottom) / 2
                    card.draw.polygon([card.box(x-4, y-2), card.box(x+4, y-2), card.box(x, y+2)], fill=BLUE)
        if data['speed_picker']:
            for name in data['speed_history']['months']:
                key = 'pick-' + name
                _table_control(card, buttons[key], name, hot == key, name == data['speed_month'])
            return None
    else:
        title = {'turn': ('按轮', 'Per turn'), 'day': ('按日', 'Daily'), 'hour': ('按小时', 'Hourly'),
                 'month': ('按月', 'Monthly')}.get(view.get('unit'))
        if title:
            card.text(397, 193, title[0 if zh else 1] + '  ·  token/s', 13, INK, True)
    buckets = view.get('buckets', [])
    if not buckets:
        card.text(648, 292, '暂无实测趋势' if zh else 'No measured trend', 13, MUTED, center=True)
        return None
    for key, name in [('chart-heat', '热力图' if zh else 'Heatmap'), ('chart-bars', '柱状图' if zh else 'Bars')]:
        _table_control(card, buttons[key], name, hot == key, data['speed_chart'] == key[6:])
    peak = max((row.get('average_tps') or 0 for row in buckets), default=0)
    heat = data['speed_chart'] == 'heat'
    if heat and view['unit'] == 'day':
        for i, day in enumerate(('一二三四五六日' if zh else ('Mon','Tue','Wed','Thu','Fri','Sat','Sun'))):
            card.text(431 + 505*i/7, 220, day, 10, FAINT, center=True)
    if not heat:
        for y in [223, 268, 313, 358]:
            card.line([(397, y), (901, y)], TRACK)
    selection = None
    for index, row in enumerate(buckets):
        key = f'bucket-{index}'
        x, y, right, bottom = buttons[key]
        value = row.get('average_tps') if row.get('samples') else None
        ratio = value / peak if value and peak else 0
        text = row['label']
        if text == '0000-00':
            text = '更早' if zh else 'Earlier'
        focus = hot == key
        if focus:
            selection = row
        middle = (x + right)/2
        if heat:
            color = ['#19404b', '#215568', '#266d82', '#217d78', '#248760'][min(4, int(ratio*5))] if value else '#313438'
            card.draw.rounded_rectangle(card.box(x, y, right, bottom), card.px(4), fill=color,
                                        outline=INK if focus else color, width=card.px(2 if focus else 1))
            label = text[-2:] if view['unit'] == 'day' else text
            if not value:
                label += '  ' + MISSING
            card.text(middle, (y+bottom)/2, label, 11, INK if value else FAINT, bool(value), center=True, limit=right-x-3)
        else:
            width = min(33, (right-x)*.73)
            if focus:
                card.draw.rectangle(card.box(x, 217, right, 359), fill='#354753')
            if value:
                height = max(2, 127*ratio)
                card.draw.rounded_rectangle(card.box(middle-width/2, 358-height, middle+width/2, 358),
                                            card.px(min(4, height/2, width/2)), fill=GREEN if focus else BLUE)
                if len(buckets) <= 10:
                    card.text(middle, 348-height, _history_rate(row), 10, INK, center=True, limit=right-x-2)
            else:
                card.text(middle, 349, MISSING, 10, FAINT, center=True, limit=right-x)
            step = max(1, math.ceil(len(buckets) / (6 if view['unit'] == 'month' else 8)))
            if index % step == 0:
                name = text[5:] if view['unit'] == 'day' else text
                card.text(max(422,min(875,middle)), 371, name, 10, FAINT, center=True, limit=53)
    return selection


def _history_card(data, scale, zh, extra):
    card = _Canvas(*_HISTORY_SIZE, scale)
    buttons = _history_layout(data)
    hot = data.get('hot')
    history = data['speed_history']
    view = data['speed_view'] or {}
    period = data['selected_range']
    scope = data['speed_scope']
    card.line([(27, 12), (19, 24), (26, 24), (23, 34), (36, 20), (29, 20), (33, 12), (27, 12)], BLUE, 1.7)
    card.text(46, 22, '生成性能' if zh else 'Generation performance', 15, INK, True)
    card.text(719, 22, ('本地采样  ' if zh else 'Sampled  ') + (_time(history['as_of_ms']) or MISSING), 12, MUTED, right=True)
    _popup_controls(card, data, zh, _pin_close(_HISTORY_SIZE[0]))
    card.text(19, 63, '范围' if zh else 'Scope', 12, MUTED)
    card.text(395, 63, '时间' if zh else 'Time', 12, MUTED)
    for name, pair in _HISTORY_SCOPES.items():
        key = 'scope-' + name
        _table_control(card, buttons[key], pair[0 if zh else 1], hot == key, name == scope)
    for key, pair in _HISTORY_PERIODS.items():
        title = pair[0 if zh else 1]
        if key == 'month' and data.get('speed_month') != history['months'][0] and period == 'month':
            title = '月份' if zh else 'Month'
        _table_control(card, buttons[key], title, hot == key, key == period)
    card.divider(89)
    if 'timing' in buttons:
        opened = data.get('show_timing')
        caption = ('返回趋势' if zh else 'Back to trends') if opened else ('最近轮耗时' if zh else 'Latest turn timing')
        _table_control(card, buttons['timing'], caption, hot == 'timing', bool(opened))
        if opened:
            _timing_bars(card, data['turn_timing'], zh, True)
            return _latest_footer(card, data, zh, extra)
    card.text(19, 107, '加权均速' if zh else 'Weighted mean', 12, MUTED)
    name, tint = _tier(view.get('average_tps'), zh)
    card.number(_history_rate(view), 139, 'token/s', tint)
    if name != MISSING:
        card.text(189, 107, name, 12, tint, True, right=True, limit=88)
    card.text(204, 108, _speed_interval(view, zh) if view else ('当前项目无法确认' if zh else 'Current project unavailable'), 12, MUTED, limit=486)
    samples = _amount(view.get('samples'))
    output = _amount(view.get('output_tokens')) if view.get('samples') else MISSING
    elapsed = _elapsed(view['decode_ms']) if view.get('samples') and view.get('decode_ms') else MISSING
    summary = (f'实测 {samples} 次    ·    输出 {output} tokens    ·    解码 {elapsed}' if zh else
               f'{samples} samples    ·    Output {output} tokens    ·    Decode {elapsed}')
    card.text(204, 137, summary, 13, INK, True, limit=478)
    if view.get('partial'):
        card.text(901, 108, '部分数据 · 已截断' if zh else 'Partial data', 12, GOLD, True, right=True)
    missing, unknown = _amount(view.get('missing_samples')), _amount(view.get('unattributed_samples'))
    warning = f'缺测 {missing}  ·  未归属模型 {unknown}' if zh else f'Missing {missing}  ·  Unattributed {unknown}'
    card.text(901, 138, warning, 12, MUTED, right=True, limit=216)
    card.divider(166)
    card.line([(380, 175), (380, 382)], TRACK)
    page = data['speed_page']
    models = view.get('models', [])
    title = '模型分布' if zh else 'Models'
    card.text(19, 193, title + f'   {page+1}/{max(1, math.ceil(len(models)/_HISTORY_PAGE))}', 13, INK, True, limit=218)
    for key, caption in [('models-prev','‹'),('models-next','›')]:
        if key in buttons:
            _table_control(card, buttons[key], caption, hot == key)
    card.text(19, 218, '模型' if zh else 'Model', 11, MUTED)
    card.text(276, 218, '均速' if zh else 'token/s', 11, MUTED, right=True)
    card.text(358, 218, '输出占比' if zh else 'Output %', 11, MUTED, right=True)
    focused = None
    for i, row in enumerate(models[page*_HISTORY_PAGE:(page+1)*_HISTORY_PAGE]):
        key = f'speed-model-{i}'
        box = buttons[key]
        middle = (box[1] + box[3])/2
        if key == hot:
            focused = row
            card.draw.rounded_rectangle(card.box(*box), card.px(5), fill='#224056')
        card.text(22, middle-2, _model_identity(row.get('model'), zh), 12, INK, True, limit=178)
        card.text(276, middle-2, _history_rate(row), 12, GREEN, right=True, limit=70)
        fraction = row.get('share')
        card.text(358, middle-2, _percent(100*fraction if fraction is not None else None), 12, BLUE, right=True, limit=76)
        if fraction is not None:
            card.bar(22, middle+10, 358, [(fraction, BLUE)], 2)
    if not models:
        card.text(189, 293, '暂无实测样本' if zh else 'No measured samples', 13, MUTED, center=True)
    bucket = _history_plot(card, data, buttons, view, zh)
    observed = focused or bucket
    if observed:
        name = _model_identity(focused.get('model'), zh) if focused else bucket['label']
        if bucket and name == '0000-00':
            name = ('早于 ' if zh else 'Before ') + history['months'][-1]
        duration = _elapsed(observed['decode_ms']) if observed.get('decode_ms') else MISSING
        n = _amount(observed.get('samples'))
        tokens = _amount(observed.get('output_tokens')) if observed.get('samples') else MISSING
        subtitle = (_history_rate(observed) + ' token/s   ·   ' + (f'{n} 次   ·   输出 {tokens}   ·   解码 {duration}' if zh else
                                                               f'{n} samples   ·   Output {tokens}   ·   Decode {duration}'))
        card.text(19, 401, name, 12, BLUE, True, limit=411)
        card.text(901, 401, subtitle, 12, INK, right=True, limit=460)
    else:
        hint = ('悬停模型或图表查看明细。灰色表示缺测，占比按实测输出计算。' if zh else
                'Hover a model or chart entry for details. Gray indicates missing data. Shares use measured output.')
        card.text(19, 401, hint, 12, MUTED, limit=876)
    return _latest_footer(card, data, zh, extra)


def _latest_footer(card, data, zh, extra):
    card.divider(419)
    details = data.get('performance') or {}
    last = ('本会话最近一次实测  ' if zh else 'Latest session sample  ') + _rate(data['speed_tps']) + ' token/s'
    model = details.get('model')
    tier, color = _tier(data['speed_tps'], zh)
    card.text(19, 438, last + '  ·  ' + tier + ('   ·   ' + model if model else ''), 13, color, True, limit=649)
    card.text(901, 438, _time(data.get('sample_at_ms')) or MISSING, 12, MUTED, right=True)
    timers = []
    for key, chinese, english in [('decode_ms','解码','Decode'),('duration_ms','请求','Request'),('thinking_duration_ms','思考','Thinking')]:
        ms = _count(details.get(key))
        timers.append((chinese if zh else english) + '  ' + (_elapsed(ms) if ms is not None else MISSING))
    end = ('输出 ' if zh else 'Output ') + _amount(_count(details.get('output_tokens'))) + ' tokens'
    card.text(19, 462, end + '   ·   ' + '   ·   '.join(timers), 12, INK, limit=588)
    card.text(901, 462, '思考可与解码及请求重叠' if zh else 'Thinking can overlap decode and request', 12, VIOLET, right=True, limit=286)
    if extra:
        card.text(19, 485, '    ·    '.join(extra), 12, MUTED, limit=880)
    return card.finish()


def speed_buttons(data, scale):
    """Physical client pixels with exclusive right and bottom edges, as in Win32 RECT."""
    if data.get('interactive') is not True or data.get('metric', 'speed') != 'speed':
        return {}
    scale = max(0.75, min(4, scale))
    buttons = _history_layout(data) if 'speed_view' in data else _SPEED_BUTTONS
    if data.get('turn_timing') and 'speed_view' not in data:
        buttons = dict(buttons, timing=(199, 73, 316, 106))
    return {key: tuple(round(coord * scale) for coord in rect) for key, rect in buttons.items()}


def _popup_controls(card, data, zh, buttons, selected=None):
    pinned = data.get('pinned') is True
    captions = {**_SPEED_RANGES, 'pin': ('取消固定', 'Unpin') if pinned else ('固定', 'Pin'),
                'close': ('关闭', 'Close')}
    for key, (left, top, right, bottom) in buttons.items():
        active = key == selected or (key == 'pin' and pinned)
        hot = data.get('hot') == key
        accent = RED if key == 'close' else GREEN if key == 'pin' else BLUE
        fill = '#454950' if hot else '#303236'
        if active:
            fill = '#214e41' if key == 'pin' else '#174866'
        if hot and key == 'close':
            fill = '#633638'
        x1, y1, x2, y2 = card.box(left, top, right, bottom)
        card.draw.rounded_rectangle((x1, y1, x2 - 1, y2 - 1), card.px(7), fill=fill,
                                    outline=accent if hot or active else '#45494f',
                                    width=card.px(2 if hot else 1))
        middle = (top + bottom) / 2
        center = (left + right) / 2
        color = accent if active or hot else INK
        if key == 'close':
            x = left + 14
            card.line([(x - 4, middle - 4), (x + 4, middle + 4)], color, 1.5)
            card.line([(x + 4, middle - 4), (x - 4, middle + 4)], color, 1.5)
            center += 7
        elif key == 'pin':
            x = left + 14
            card.line([(x - 4, middle - 6), (x + 4, middle - 6), (x + 3, middle - 5),
                       (x + 3, middle), (x + 5, middle + 2), (x - 5, middle + 2),
                       (x - 3, middle), (x - 3, middle - 5), (x - 4, middle - 6)], color, 1.3)
            card.line([(x, middle + 2), (x, middle + 7)], color, 1.3)
            center += 8
        card.text(center, middle, captions[key][0 if zh else 1], 12 if key in ('pin', 'close') else 13,
                  color, active or hot, center=True)


def _speed_interval(window, zh):
    since, until = (_count(window.get(key)) for key in ('since_ms', 'until_ms'))
    if since is not None and until is not None and since > until:
        return '时间范围无效' if zh else 'Invalid time range'
    start = _time(since) if since != 0 else datetime.fromtimestamp(0).strftime('%Y-%m-%d %H:%M:%S')
    end = _time(until) if until != 0 else datetime.fromtimestamp(0).strftime('%Y-%m-%d %H:%M:%S')
    if start and end:
        if start[:10] == end[:10]:
            end = end[11:]
        return f'{start}  –  {end}'
    if end:
        return ('截至  ' if zh else 'Through  ') + end
    if start:
        return ('起始  ' if zh else 'From  ') + start
    return '时间范围未记录' if zh else 'Time range unavailable'


def _speed_window(card, data, selected, zh):
    ranges = data.get('speed_ranges')
    window = ranges.get(selected) if isinstance(ranges, dict) else None
    if not isinstance(window, dict):
        window = {}
    samples = _count(window.get('samples'))
    average = window.get('average_tps')
    series = window.get('history')
    history = []
    if samples and isinstance(series, list):
        history = [point for point in series[-min(32, samples):] if _positive(point)]
    interval = _speed_interval(window, zh)
    partial = window.get('partial') is True
    card.text(19, 176, interval, 12, MUTED, limit=373)
    if partial:
        card.text(card.right, 176, '数据已截断' if zh else 'Partial data', 12, GOLD, True, right=True)
    count = _amount(samples)
    label = f'{count} 个样本' if zh else f'{count} sample' + ('' if samples == 1 else 's')
    if history and samples > len(history):
        label += f' · 图示最近 {len(history)} 点' if zh else f' · Last {len(history)} plotted'
    card.text(19, 201, label, 12, MUTED, limit=251)
    value = _rate(average) + ' token/s' if samples and _positive(average) else MISSING
    card.text(card.right, 201, ('加权均速  ' if zh else 'Weighted avg  ') + value, 13, BLUE, True, right=True, limit=250)
    return history


def _speed(data, scale, lang):
    details = data.get('performance') or {}
    zh = lang == 'zh'
    speed = data.get('speed_tps')
    if not _positive(speed):
        raise ValueError('No speed sample')
    extra = []
    peak = data.get('turn_peak_tps')
    if _positive(peak):
        extra.append(('轮内峰值  ' if zh else 'Turn peak  ') + _rate(peak) + ' token/s')
    rate = data.get('exchange_rate')
    symbol, factor = ('¥', rate) if _positive(rate) and rate < 1000 else ('$', 1)
    for key, title in [('cost_usd', '响应记账' if zh else 'Recorded'), ('cost_est_usd', '响应估价' if zh else 'Estimate')]:
        value = details.get(key)
        if type(value) in (float, int) and 0 <= value < 2**53:
            extra.append(f'{title}  {symbol}{value * factor:.6g}')
    interactive = data.get('interactive') is True
    if interactive and 'speed_view' in data:
        return _history_card(data, scale, zh, extra)
    selected = data.get('selected_range')
    if not isinstance(selected, str) or selected not in _SPEED_RANGES:
        selected = 'recent'
    # Thinking is an independent measurement. It need not fit inside either timer.
    show_thinking = interactive or 'thinking_duration_ms' in details
    thinking = _count(details.get('thinking_duration_ms'))
    plot_center = 247 if interactive else 197
    plot_half = 24 if interactive else 30
    shift = 42 if interactive else 0
    card = _Canvas(548, 414 if interactive else 324 + 26 * (bool(extra) + show_thinking), scale)
    px, box, draw = card.px, card.box, card.draw
    text, dot, line = card.text, card.dot, card.line
    ink, muted, faint = INK, MUTED, FAINT
    green, blue, gold = GREEN, BLUE, GOLD

    line([(18, 23), (22, 23), (25, 17), (29, 29), (32, 23), (36, 23)], green, 1.6)
    text(44, 22, '生成性能' if zh else 'Generation performance', 14, bold=True)
    latest_right = 349 if interactive else 529
    dot(latest_right - (64 if zh else 104), 23, 3, green)
    text(latest_right, 22, '最近采样' if zh else 'Latest sample', 13, green, right=True)
    if interactive:
        _popup_controls(card, data, zh, _SPEED_BUTTONS, selected)
    model = details.get('model')
    if isinstance(model, str) and model and model.isprintable():
        dot(22, 54, 3, gold)
        text(32, 53, model.rsplit('~', 1)[-1][:128], 14, bold=True, limit=300)
    stamp = data.get('sample_at_ms')
    if _positive(stamp):
        try:
            label = datetime.fromtimestamp(stamp / 1000).strftime('%Y-%m-%d  %H:%M:%S')
            text(529, 53, label, 13, muted, right=True)
        except (ValueError, OverflowError, OSError):
            pass
    tier, tint = _tier(speed, zh)
    end = text(17, 88, _rate(speed), 33, blue, True, limit=120)
    text(end + 9, 94, 'token/s', 14, muted)
    timing = interactive and data.get('turn_timing')
    if timing:
        label = ('返回趋势' if zh else 'Back to trends') if data.get('show_timing') else ('最近轮耗时' if zh else 'Turn timing')
        _table_control(card, (199, 73, 316, 106), label, data.get('hot') == 'timing', bool(data.get('show_timing')))
    else:
        text(256, 88, tier, 13, tint, True, center=True)
    average = details.get('average_tps')
    if _positive(average):
        text(529, 88, ('近期均速  ' if zh else 'Recent avg  ') + _rate(average) + ' token/s',
             13, muted, right=True, limit=205)
    line([(19, 118), (529, 118)], '#3d4045')
    if timing and data.get('show_timing'):
        _timing_bars(card, timing, zh, False)
        history = []
    elif interactive:
        history = _speed_window(card, data, selected, zh)
    else:
        text(19, 138, '性能趋势' if zh else 'Speed trend', 13, bold=True)
        history = [value for value in (details.get('history') or [])[-16:] if _positive(value)]
    if history:
        count = len(history)
        if not interactive:
            recent = f'最近 {count} 次请求' if zh else (f'Last {count} requests' if count > 1 else 'Last request')
            text(529, 138, recent, 12, faint, right=True)
        low, high = min(history), max(history)
        for top in (plot_center - plot_half, plot_center, plot_center + plot_half):
            line([(66, top), (523, top)], '#373b40')
        if low == high:
            text(57, plot_center - 1, _rate(low), 11, muted, right=True)
        else:
            text(57, plot_center - plot_half - 1, _rate(high), 11, muted, right=True)
            text(57, plot_center + plot_half - 1, _rate(low), 11, muted, right=True)
        points = [(523 if count == 1 else 66 + 457 * index / (count - 1),
                   plot_center if low == high else plot_center + plot_half - 2 * plot_half * (value - low) / (high - low))
                  for index, value in enumerate(history)]
        if count > 1:
            line(points, blue, 2)
        for left, top in points[:-1]:
            dot(left, top, 2.5, blue)
        dot(*points[-1], 5.6, ink)
        dot(*points[-1], 3.8, '#ff9b49')
    elif interactive and not (timing and data.get('show_timing')):
        card.text(274, plot_center - 1, '此范围暂无有效趋势数据' if zh else 'No measured trend in this range',
                  13, muted, center=True)
    elif not interactive:
        text(19, 196, '暂无趋势数据' if zh else 'Trend unavailable', 13, muted)
    line([(19, 248 + shift), (529, 248 + shift)], '#3d4045')
    output = details.get('output_tokens')
    if _positive(output):
        text(19, 267 + shift, ('输出  ' if zh else 'Output  ') + f'{output:,} tokens', 13, bold=True)
    decode, duration = details.get('decode_ms'), details.get('duration_ms')
    if _positive(decode):
        dot(22, 305 + shift, 3.3, green)
        text(32, 304 + shift, ('解码  ' if zh else 'Decode  ') + _elapsed(decode), 12, green)
    if _positive(duration) and _positive(decode) and duration >= decode:
        text(529, 267 + shift, ('请求总时长  ' if zh else 'Total time  ') + _elapsed(duration), 13, muted, right=True)
        # The arithmetic difference is descriptive only. Keep the measured timers on separate tracks.
        card.bar(19, 283 + shift, 529, [(1, gold)], 4)
        card.bar(19, 290 + shift, 529, [(decode / duration, green)], 4)
        dot(209, 305 + shift, 3.3, gold)
        text(219, 304 + shift, ('请求与解码差值  ' if zh else 'Request − decode  ') + _elapsed(duration - decode), 12, gold, limit=305)
    if show_thinking:
        thinking_y = 369 if interactive else 330
        value = _elapsed(thinking) if thinking is not None else MISSING
        dot(22, thinking_y + 1, 3.3, VIOLET)
        text(32, thinking_y, ('思考时间  ' if zh else 'Thinking time  ') + value, 12, VIOLET, limit=222)
        text(529, thinking_y, '可能与解码和请求耗时重叠' if zh else 'May overlap decode and request time',
             12, muted, right=True, limit=268)
    if extra:
        extra_y = 394 if interactive else 330 + 26 * show_thinking
        text(19, extra_y, '    ·    '.join(extra), 12, muted, limit=510)
    return card.finish()


def _count(value):
    if type(value) is int and 0 <= value < 2**53:
        return value
    return None


def _measure(value):
    if type(value) is int:
        return value if 0 <= value < 2**53 else None
    if type(value) is float and math.isfinite(value) and 0 <= value < 2**53:
        return value
    return None


def _flag(value):
    if type(value) is bool:
        return int(value)
    if type(value) is int and value in (0, 1):
        return value
    return None


def _bytes(value):
    if value is None:
        return MISSING
    if value == 0:
        return '0 B'
    if value < 1024:
        return (f'{value:g}' if type(value) is float else str(value)) + ' B'
    amount = float(value)
    unit = 'B'
    for unit in ('KiB', 'MiB', 'GiB', 'TiB'):
        amount /= 1024
        if amount < 1024:
            break
    return f'{amount:.1f}'.rstrip('0').rstrip('.') + ' ' + unit


def _byte_rate(value):
    return MISSING if value is None else _bytes(value) + '/s'


def _uptime_seconds(value):
    if value is None:
        return MISSING
    total = int(value)
    days, hours, minutes = total // 86400, (total % 86400) // 3600, (total % 3600) // 60
    if days:
        return f'{days}d {hours}h {minutes}m'
    if hours:
        return f'{hours}h {minutes}m'
    return f'{total}s'


def _extra_volumes(value):
    if not isinstance(value, list):
        return []
    rows = []
    for item in value:
        if len(rows) >= 6:
            break
        if not isinstance(item, dict) or set(item.keys()) != {'used_percent', 'free_bytes', 'total_bytes'}:
            continue
        used, free, total = item.get('used_percent'), item.get('free_bytes'), item.get('total_bytes')
        if type(used) not in (int, float) or not 0 <= used <= 100:
            continue
        if type(free) is not int or type(total) is not int or not 0 < total < 2**53 or not 0 <= free <= total:
            continue
        rows.append((used, free, total))
    return rows


def _amount(value):
    if value is None:
        return MISSING
    for divisor, suffix in ((10**15, 'P'), (10**12, 'T'), (10**9, 'B')):
        if value >= divisor:
            return f'{value / divisor:,.3f}'.rstrip('0').rstrip('.') + suffix
    return f'{value:,}'


def _percent(value):
    if type(value) not in (float, int) or not 0 <= value < 2**53:
        return MISSING
    if value > 9999:
        return f'{value:.2g}%'
    return f'{value:.2f}'.rstrip('0').rstrip('.') + '%'


def _time(value):
    if _positive(value):
        try:
            return datetime.fromtimestamp(value / 1000).strftime('%Y-%m-%d %H:%M:%S')
        except (ValueError, OverflowError, OSError):
            pass
    return None


def _shares(entries, total):
    if not total or any(value is None for _, value, _ in entries):
        return []
    if sum(value for _, value, _ in entries) != total:
        return []
    return [(value / total, color) for _, value, color in entries if value]


def _tokens(data, zh):
    return [('输入' if zh else 'Input', _count(data.get('input_tokens')), BLUE),
            ('输出' if zh else 'Output', _count(data.get('output_tokens')), VIOLET),
            ('缓存读' if zh else 'Cache read', _count(data.get('cache_read_tokens')), GREEN),
            ('缓存写' if zh else 'Cache write', _count(data.get('cache_write_tokens')), GOLD)]


_SCOPES = {
    'turn': ('本轮用量', 'Turn usage', '当前会话最近记账的一轮', 'Latest recorded turn', BLUE),
    'session': ('会话累计', 'Session usage', '当前会话', 'Current session', GREEN),
    'today': ('今日合计', 'Today’s usage', '本地全部会话', 'All local sessions', GOLD),
    'project': ('项目累计', 'Project usage', '当前项目的会话', 'Sessions in this project', VIOLET),
    'all': ('全部项目', 'All projects', '本地全部会话', 'All local sessions', GREEN),
}
_STATUS = {'running': ('运行中', 'Running'), 'completed': ('已完成', 'Completed'),
           'error': ('出错', 'Failed'), 'aborted': ('已中止', 'Stopped')}


PAGE_SIZE = 6
_TABLE_WIDTH = 670
_TABLE_HEIGHT = 606
_TABLE_HEAD = 287
_TABLE_COLUMNS = (
    ('name', '模型', 'Model', 19, 211), ('tokens', '用量', 'Tokens', 215, 317),
    ('calls', '请求', 'Calls', 321, 387), ('speed', '均速', 'token/s', 391, 481),
    ('cache', '缓存读', 'Cache', 485, 567), ('share', '占比', 'Share', 571, 651),
)
_COST_COLUMNS = (
    ('name', '模型', 'Model', 19, 141), ('tokens', '用量', 'Tokens', 145, 228),
    ('calls', '请求', 'Calls', 232, 287), ('speed', '均速', 'token/s', 291, 356),
    ('cache', '缓存读', 'Cache', 360, 426), ('actual', '实记', 'Actual', 430, 505),
    ('cost', '牌价估价', 'Estimate', 509, 586), ('share', '占比', 'Share', 590, 651),
)
_PROJECT_COLUMNS = (
    ('name', '项目', 'Project', 19, 172), ('tokens', '用量', 'Tokens', 176, 275),
    ('calls', '请求', 'Calls', 279, 345), ('speed', '均速', 'token/s', 349, 438),
    ('request', '累计请求耗时', 'Request time', 442, 567), ('share', '占比', 'Share', 571, 651),
)
_COMPARE_BUTTON = (510, 201, 651, 232)


def _comparison_ready(data):
    table = data.get('project_comparison')
    return data.get('metric') in ('project', 'all') and isinstance(table, dict) and bool(table.get('rows'))


def _sort_buttons(columns):
    return {f'sort-{key}': (left, _TABLE_HEAD, right, _TABLE_HEAD + 29)
            for key, _, _, left, right in columns}


_TABLE_SORTS = _sort_buttons(_TABLE_COLUMNS)
_COST_SORTS = _sort_buttons(_COST_COLUMNS)
_PROJECT_SORTS = _sort_buttons(_PROJECT_COLUMNS)
_TABLE_ROWS = {f'row-{i}': (19, _TABLE_HEAD + 32 + 26 * i, 651, _TABLE_HEAD + 57 + 26 * i)
               for i in range(PAGE_SIZE)}
_PAGE_BUTTONS = {'prev': (441, 246, 524, 277), 'next': (568, 246, 651, 277)}


def _interactive_width(data):
    return _TABLE_WIDTH if data.get('metric') in _SCOPES else 548


def _pin_close(width):
    return {key: (x1 + width - 548, y1, x2 + width - 548, y2)
            for key, (x1, y1, x2, y2) in _SPEED_BUTTONS.items() if key in ('pin', 'close')}


def _table_page(data):
    table = data.get('model_table')
    if not isinstance(table, dict) or not isinstance(table.get('rows'), list):
        return None, 0, 0, [], None, False
    rows = table['rows']
    total = _count(table.get('total'))
    page = _count(data.get('page')) or 0
    start = page * PAGE_SIZE
    # The host sorts the entire list before handing it to us. Never reorder a slice.
    partial = table.get('partial') is True or (total is not None and total > len(rows))
    return rows, page, start, rows[start:start + PAGE_SIZE], total, partial


def _table_layout(data):
    if data.get('comparing'):
        return _PROJECT_COLUMNS, _PROJECT_SORTS
    if data.get('show_cost') is True:
        return _COST_COLUMNS, _COST_SORTS
    return _TABLE_COLUMNS, _TABLE_SORTS


def _table_focus(data):
    # The selection follows a row through sorting and paging. Only the hover key is page-relative.
    rows, _, _, visible, _, _ = _table_page(data)
    selected = data.get('selected_row')
    if not isinstance(selected, dict) or not rows:
        selected = None
    elif not any(row is selected for row in rows):
        selected = next((row for row in rows if row == selected), None)
    hot = data.get('hot')
    for index, row in enumerate(visible):
        if hot == f'row-{index}' and isinstance(row, dict):
            return selected, row
    return selected, selected


def _usage_money(value, rate, digits=5):
    if type(value) not in (int, float) or not 0 <= value < 2**53:
        return MISSING
    symbol, factor = ('¥', rate) if _positive(rate) and rate <= 1000000 else ('$', 1)
    return f'{symbol}{value * factor:.{digits}g}'


def card_buttons(data, scale):
    """Hit targets in physical client pixels, with exclusive right and bottom edges."""
    metric = data.get('metric', 'speed')
    if metric == 'speed':
        return speed_buttons(data, scale)
    if data.get('interactive') is not True or metric not in _RENDERERS:
        return {}
    buttons = _pin_close(_interactive_width(data))
    if metric in _SCOPES:
        rows, page, start, visible, _, _ = _table_page(data)
        if _comparison_ready(data):
            buttons['compare-projects'] = _COMPARE_BUTTON
        if rows:
            buttons.update(_table_layout(data)[1])
            if page:
                buttons['prev'] = _PAGE_BUTTONS['prev']
            if start + PAGE_SIZE < len(rows):
                buttons['next'] = _PAGE_BUTTONS['next']
            for index, row in enumerate(visible):
                if isinstance(row, dict):
                    buttons[f'row-{index}'] = _TABLE_ROWS[f'row-{index}']
    scale = max(0.75, min(4, scale))
    return {key: tuple(round(coord * scale) for coord in rect) for key, rect in buttons.items()}


def _table_control(card, bounds, label, hot, selected=False, disabled=False):
    x1, y1, x2, y2 = card.box(*bounds)
    color = FAINT if disabled else BLUE if selected or hot else INK
    fill = '#262729' if disabled else '#174866' if selected else '#454950' if hot else '#303236'
    card.draw.rounded_rectangle((x1, y1, x2 - 1, y2 - 1), card.px(6), fill=fill,
                                outline=BLUE if hot and not disabled else '#45494f',
                                width=card.px(2 if hot and not disabled else 1))
    left, top, right, bottom = bounds
    card.text((left + right) / 2, (top + bottom) / 2, label, 12, color, selected, center=True, limit=right-left-6)


def _model_identity(value, zh):
    if value is None:
        return '未记录模型' if zh else 'Unattributed'
    if value == '':
        return '空白模型名' if zh else 'Empty model ID'
    if not isinstance(value, str) or not value.isprintable():
        return MISSING
    return value[:256]


def _project_display(row, zh):
    name = row.get('project_name') if isinstance(row, dict) else None
    if isinstance(name, str):
        cleaned = name.strip()
        if (cleaned and cleaned not in ('.', '..') and cleaned.isprintable() and '/' not in cleaned and
                chr(92) not in cleaned and
                not (len(cleaned) == 2 and cleaned[0].isalpha() and cleaned[1] == ':')):
            chars = list(cleaned)
            return ''.join(chars[:79]) + '…' if len(chars) > 80 else cleaned
    project_id = row.get('project_id') if isinstance(row, dict) else None
    return ('项目 #' if zh else 'Project #') + str(project_id) if project_id is not None else ('项目' if zh else 'Project')


def _model_detail(card, row, zh, data):
    if 'project_id' in row:
        name = _project_display(row, zh)
        n = _amount(_count(row.get('rows')))
        speed_n = _amount(_count(row.get('samples')))
        req_n = _amount(_count(row.get('request_samples')))
        request = _count(row.get('request_ms'))
        elapsed = _elapsed(request) if request is not None else MISSING
        speed = _rate(row['average_tps']) + ' token/s' if _positive(row.get('average_tps')) else MISSING
        line = (f'加权均速  {speed}  ({speed_n}/{n})    ·    累计请求耗时  {elapsed}  ({req_n}/{n})' if zh else
                f'Weighted speed  {speed}  ({speed_n}/{n})    ·    Request time  {elapsed}  ({req_n}/{n})')
        card.text(21, 515, line, 12, INK, limit=626)
        card.text(21, 536, '请求可能并行，累计耗时不代表实际经过的时间。' if zh else
                  'Requests can overlap. Their summed duration is not wall time.', 11, MUTED, limit=626)
    else:
        name = _model_identity(row.get('model'), zh)
        stats = [('用量  ' if zh else 'Tokens  ') + _amount(_count(row.get('total_tokens'))),
                 ('请求  ' if zh else 'Calls  ') + _amount(_count(row.get('rows')))]
        if data.get('show_cost') is True:
            rate = data.get('exchange_rate')
            stats.append(('实记  ' if zh else 'Recorded  ') + _usage_money(row.get('cost_usd'), rate, 6))
            stats.append(('牌价估价  ' if zh else 'List estimate  ') + _usage_money(row.get('cost_est_usd'), rate, 6))
        card.text(21, 553, '    ·    '.join(stats), 12, INK, limit=628)
    # Four lines leave space for the selected model's numeric details.
    size = 12
    while size >= 9:
        font = _font(card.px(size), True)
        rest, lines = name, []
        while rest and len(lines) < 4:
            part = _prefix(rest, font, card.px(628))
            lines.append(part)
            rest = rest[len(part):]
        if not rest:
            break
        size -= 1
    for index, line in enumerate(lines):
        card.text(21, 493 + index * 15, line, max(size, 9), BLUE, bold=True)
    entries = _tokens(row, zh)
    for i, (title, value, color) in enumerate(entries):
        left = 21 + i * 158
        card.dot(left + 3, 572, 3, color)
        card.text(left + 13, 571, title, 11, MUTED)
        card.text(left, 589, _amount(value), 12, INK, True, limit=146)


def _model_table(card, data, total, zh, selected, focused):
    rows, page, start, visible, known, partial = _table_page(data)
    comparing = bool(data.get('comparing'))
    if comparing:
        total = _count(data.get('comparison_total'))
    columns, sorts = _table_layout(data)
    show_cost = columns is _COST_COLUMNS
    hot = data.get('hot')
    sort_by = data.get('sort_by', 'tokens')
    ascending = data.get('ascending') is True
    card.divider(238)
    if rows is None:
        card.text(19, 262, '模型明细不可用' if zh else 'Model details unavailable', 14, MUTED, True)
        return
    size = len(rows)
    shown = f'{start + 1}–{start + len(visible)}' if visible else '0'
    count = _amount(known) if known is not None else MISSING
    heading = f'模型用量  {shown} / {count}' if zh else f'Model usage  {shown} / {count}'
    if comparing:
        heading = f'项目对比  {shown} / {count}' if zh else f'Projects  {shown} / {count}'
    card.text(19, 261, heading, 13, INK, True, limit=231)
    if partial:
        note = f'已截断 · 仅 {size} 组' if zh else f'Partial · {size} loaded'
        card.text(256, 261, note, 12, GOLD, True, limit=175)
    if not rows:
        card.text(335, 333, '暂无模型记录' if zh else 'No model records', 13, MUTED, center=True)
        return
    for key, bounds in _PAGE_BUTTONS.items():
        prev = key == 'prev'
        title = ('上一页' if prev else '下一页') if zh else ('Previous' if prev else 'Next')
        _table_control(card, bounds, title, hot == key, disabled=page == 0 if prev else start + PAGE_SIZE >= size)
    card.text(546, 261, str(page + 1), 12, MUTED, center=True, limit=38)
    for key, cn, en, left, right in columns:
        chosen = key == sort_by
        label = cn if zh else en
        if chosen:
            label += ' ↑' if ascending else ' ↓'
        action = 'sort-' + key
        _table_control(card, sorts[action], label, hot == action, chosen)
    if not visible:
        card.text(335, 361, '本页无数据' if zh else 'No data on this page', 13, MUTED, center=True)
    for index, row in enumerate(visible):
        if not isinstance(row, dict):
            continue
        key = f'row-{index}'
        box = _TABLE_ROWS[key]
        if selected is row:
            card.draw.rounded_rectangle(card.box(*box), card.px(5), fill='#214e41', outline=GREEN, width=card.px(1))
        elif hot == key:
            card.draw.rounded_rectangle(card.box(*box), card.px(5), fill='#224056')
        middle = (box[1] + box[3]) / 2
        name = _model_identity(row.get('model'), zh)
        value = _count(row.get('total_tokens'))
        calls = _count(row.get('rows'))
        speed = row.get('average_tps')
        inputs = [_count(row.get(k)) for k in ('input_tokens', 'cache_read_tokens', 'cache_write_tokens')]
        input_total = sum(inputs) if None not in inputs else None
        cache = 100 * inputs[1] / input_total if input_total else None
        share = 100 * value / total if total and value is not None and value <= total else None
        if comparing:
            name = _project_display(row, zh)
            request = _count(row.get('request_ms'))
            extra = _elapsed(request) if request is not None else MISSING
        else:
            extra = _percent(cache)
        values = [name, _amount(value), _amount(calls), _rate(speed) if _positive(speed) else MISSING, extra]
        if show_cost:
            for field, column in zip(('cost_usd', 'cost_est_usd'), columns[5:7]):
                # Fit small nonzero prices in the cell without clipping an exponent or rounding to zero.
                width = card.px(column[4] - column[3] - 12)
                for digits in range(5, 0, -1):
                    price = _usage_money(row.get(field), data.get('exchange_rate'), digits)
                    if _font(card.px(12), False).getlength(price) <= width:
                        break
                values.append(price)
        values.append(_percent(share))
        for (field, _, _, left, right), text in zip(columns, values):
            color = {'cache': GREEN, 'share': BLUE, 'cost': GOLD}.get(field, INK)
            if text == MISSING:
                color = FAINT
            first = field == 'name'
            card.text(left + 6 if first else right - 6, middle, text, 12, color, first, right=not first, limit=right-left-12)
        if share is not None:
            left, right = columns[-1][3:]
            card.bar(left + 6, box[3] - 2, right - 6, [(share / 100, BLUE)], 2)
    card.divider(479)
    if focused is not None:
        _model_detail(card, focused, zh, data)
    elif comparing:
        card.text(20, 504, '已归属项目按名称列出，名称重复时按编号区分；占比以全部项目的累计用量为准。' if zh else
                  'Identified projects are listed by name (IDs distinguish duplicates). Shares use all local tokens, including unattributed usage.', 12, MUTED, limit=630)
        card.text(20, 530, '加权均速为实测输出量除以总解码时长。悬停行查看覆盖数和用量明细。' if zh else
                  'Weighted speed uses measured output and decode time. Hover for coverage and usage.', 12, MUTED, limit=630)
        card.text(20, 556, '请求耗时为有效样本之和，并行请求可能重叠。' if zh else
                  'Request time sums measured durations. Concurrent requests can overlap.', 12, MUTED, limit=630)
    else:
        help_text = ('点击表头排序。悬停预览模型，单击选中，再次单击取消。' if zh else
                     'Click a header to sort. Hover to preview a model. Click a row to select or clear it.')
        card.text(20, 504, help_text, 12, MUTED)
        hint = ('占比以当前范围的全部用量为准。均速单位为 token/s。' if zh else
                'Shares use all tokens in this scope. Speed is measured in token/s.')
        card.text(20, 530, hint, 12, MUTED)
        hint = ('缓存读取率 = 缓存读 ÷（输入 + 缓存读 + 缓存写）' if zh else
                'Cache read rate = cache read / (input + cache read + cache write)')
        card.text(20, 556, hint, 12, MUTED)
        if show_cost:
            card.text(20, 582, '实记来自本地记录，牌价估价仅供参考。缺测显示 —。' if zh else
                      'Actual costs come from local records. List prices are estimates. Missing values show —.', 12, GOLD, limit=630)


def _model_rows(data, total, zh):
    if not isinstance(data.get('models'), list) or data.get('native'):
        return []
    result = []
    for item in data['models'][:3]:
        if not isinstance(item, dict):
            continue
        model = item.get('model')
        if model is None:
            model = '未记录模型' if zh else 'Unattributed'
        elif model == '':
            model = '空白模型名' if zh else 'Empty model ID'
        elif not isinstance(model, str) or not model.isprintable():
            continue
        value = _count(item.get('total_tokens'))
        share = value / total if total and value is not None and value <= total else None
        speed = item.get('average_tps')
        result.append((model[:256], value, share, speed if _positive(speed) else None))
    return result


def _usage(data, scale, zh):
    metric = data['metric']
    title, english, caption, scope, accent = _SCOPES[metric]
    captured = _time(data.get('observed_at_ms'))
    if captured:
        caption, scope = '采样  ' + captured, 'Sampled  ' + captured
    entries = _tokens(data, zh)
    total = _count(data.get('total_tokens'))
    notes = []
    if data.get('native'):
        caption, scope = ('主会话 · 本轮', 'Main session · This turn') if metric == 'turn' else (
            '当前会话 · 宿主统计', 'Current session · Host totals')
        status = _STATUS.get(data.get('status'))
        if status:
            notes.append(status[0 if zh else 1])
        duration = _count(data.get('duration_ms'))
        if duration is not None:
            notes.append(('整轮耗时  ' if zh else 'Turn time  ') + _elapsed(duration))
    else:
        for key, label, name in [('rows', '记账记录', 'Records'), ('turns', '对话轮', 'Turns'),
                                 ('sessions', '会话', 'Sessions')]:
            notes.append((label if zh else name) + '  ' + _amount(_count(data.get(key))))
    first, last = _time(data.get('first_ms')), _time(data.get('last_ms'))
    period = None
    if first and last and first <= last:
        period = first
        if first != last:
            period += '  –  ' + (last[11:] if first[:10] == last[:10] else last)
    reasoning = _count(data.get('reasoning_tokens'))
    extra = []
    if reasoning is not None:
        extra.append(('思考  ' if zh else 'Reasoning  ') + _amount(reasoning))
    interactive = data.get('interactive') is True
    # Legacy static snapshots predate show_cost and supplied only the costs allowed for display.
    if data.get('show_cost') is True or (not interactive and 'show_cost' not in data):
        for field, label in [('cost_usd', '费用' if zh else 'Cost'), ('cost_est_usd', '估算' if zh else 'Estimate')]:
            amount = _usage_money(data.get(field), data.get('exchange_rate'))
            if amount != MISSING:
                extra.append(f'{label}  {amount}')
    performance = []
    if _positive(data.get('speed_tps')):
        performance.append(('轮均速  ' if zh else 'Turn average  ') + _rate(data['speed_tps']) + ' token/s')
    if _positive(data.get('peak_tps')):
        performance.append(('轮峰值  ' if zh else 'Turn peak  ') + _rate(data['peak_tps']) + ' token/s')
    if _positive(data.get('decode_ms')):
        performance.append(('解码  ' if zh else 'Decode  ') + _elapsed(data['decode_ms']))
    models = _model_rows(data, total, zh)
    model_count = _count(data.get('model_count'))
    rank, project_count = _count(data.get('rank')), _count(data.get('project_count'))
    ranked = metric == 'project' and rank and project_count and rank <= project_count
    bottom = 169 + 29 * bool(notes) + 26 * (bool(extra) + bool(period) + bool(performance))
    bottom += (32 + 29 * len(models) if models else 0) + (26 if ranked else 0)
    selected, focused = _table_focus(data) if interactive else (None, None)
    card = _Canvas(508, _TABLE_HEIGHT if interactive else bottom, scale, data, zh)
    card.header(metric, title if zh else english, caption if zh else scope, accent)
    unit = 'tokens' if focused is None else ('tokens · 范围合计' if zh else 'tokens · Scope total')
    card.number(_amount(total), 62, unit)
    _, input_count, _ = entries[0]
    read, write = entries[2][1], entries[3][1]
    if None not in (input_count, read, write) and input_count + read + write:
        rate = math.floor(1000 * read / (input_count + read + write) + 0.5) / 10
        label = '缓存读取率  ' if zh else 'Cache read rate  '
        if focused is not None:
            label = '范围缓存读取率  ' if zh else 'Scope cache read rate  '
        card.text(card.right, 51 if focused is not None else 64, label + _percent(rate), 13, GREEN, True, right=True)
    component_total = total
    if focused is not None:
        entries = _tokens(focused, zh)
        component_total = _count(focused.get('total_tokens'))
        name = _project_display(focused, zh) if 'project_id' in focused else _model_identity(focused.get('model'), zh)
        mode = ('已选' if zh else 'Selected') if selected is focused else ('预览' if zh else 'Preview')
        card.text(card.right, 75, f'{mode}  ·  {_amount(component_total)} tokens  ·  {name}',
                  12, GREEN if selected is focused else BLUE, True, right=True, limit=302)
    card.bar(19, 95, card.right, _shares(entries, component_total), 9)
    card.columns(119, entries)
    if interactive:
        card.divider(158)
        if notes:
            card.text(19, 171, '   ·   '.join(notes), 12, bold=True, limit=337 if ranked else 630)
        if ranked:
            label = '已归属项目用量排名' if zh else 'Rank among attributed projects'
            card.text(card.right, 171, f'{label}  #{rank} / {project_count}', 12, VIOLET, True, right=True, limit=289)
        compare = _comparison_ready(data)
        if compare:
            title = ('返回模型' if zh else 'Back to models') if data.get('comparing') else (
                '项目对比' if zh else 'Compare projects')
            _table_control(card, _COMPARE_BUTTON, title, data.get('hot') == 'compare-projects', data.get('comparing'))
        middle = 191
        for parts, color in ((extra, MUTED), (performance, BLUE)):
            if parts:
                card.text(19, middle, '   ·   '.join(parts), 12, color, limit=481 if compare else 630)
                middle += 19
        if period:
            card.text(19, middle, ('记账时间  ' if zh else 'Recorded  ') + period, 12, MUTED, limit=481 if compare else 630)
        _model_table(card, data, total, zh, selected, focused)
        if not models or _table_page(data)[0] is not None:
            return card.finish()
        # Older snapshots may carry a three-model preview without the per-model breakdown.
        top = 278
    else:
        top = 158
    if not interactive and notes:
        card.divider(top)
        card.text(19, top + 19, '     ·     '.join(notes), 13, bold=True)
        top += 29
    if not interactive and extra:
        card.text(19, top + 16, '   ·   '.join(extra), 12, MUTED, limit=466)
        top += 26
    if not interactive and performance:
        card.text(19, top + 16, '   ·   '.join(performance), 12, BLUE, limit=466)
        top += 26
    if not interactive and period:
        card.text(19, top + 16, ('记账时间  ' if zh else 'Recorded  ') + period, 12, MUTED)
        top += 26
    if not interactive and ranked:
        label = '已归属项目用量排名' if zh else 'Rank among attributed projects'
        card.text(19, top + 16, f'{label}  #{rank} / {project_count}', 13, VIOLET, True)
        top += 26
    if models:
        card.divider(top + 4)
        heading = ('旧版模型预览' if zh else 'Legacy model preview') if interactive else ('模型用量' if zh else 'Model usage')
        if model_count and model_count > len(models):
            heading += f'  {len(models)} / {model_count}'
        card.text(19, top + 20, heading, 12, MUTED, True)
        card.text(303, top + 20, 'tokens', 12, MUTED, right=True)
        card.text(370, top + 20, '占比' if zh else 'Share', 12, MUTED, right=True)
        card.text(card.right, top + 20, '实测均速' if zh else 'Avg. speed', 12, MUTED, right=True)
        top += 32
        for index, (name, value, share, speed) in enumerate(models):
            color = (BLUE, GREEN, VIOLET)[index]
            card.dot(22, top + 12, 3, color)
            card.text(32, top + 12, name, 12, bold=True, limit=173)
            card.text(303, top + 12, _amount(value), 12, right=True, limit=91)
            card.text(370, top + 12, _percent(share * 100) if share is not None else MISSING, 12, color, True, right=True)
            card.text(card.right, top + 12, _rate(speed) + ' token/s' if speed else MISSING, 12, right=True, limit=111)
            if share is not None:
                card.bar(32, top + 24, 370, [(share, color)], 2)
            top += 29
    return card.finish()


def _timed_tools(data, scale, zh):
    groups = data.get('groups')
    groups = [row for row in groups[:5] if isinstance(row, dict)] if isinstance(groups, list) else []
    total, matched, size = (_count(data.get(key)) for key in ('total', 'results', 'group_count'))
    entries = [('主会话' if zh else 'Main session', _count(data.get('main')), BLUE),
               ('子代理' if zh else 'Subagents', _count(data.get('agents')), VIOLET),
               ('错误' if zh else 'Errors', _count(data.get('errors')), RED),
               ('拒绝' if zh else 'Denied', _count(data.get('denied')), GOLD)]
    card = _Canvas(548, 246 + 45 * len(groups), scale, data, zh)
    card.header('tools', '工具调用' if zh else 'Tool calls', '本会话 · 插件记录' if zh else 'Observed in this session', VIOLET)
    card.number(_amount(total), 60, '次' if zh else ('call' if total == 1 else 'calls'))
    pending = total - matched if total is not None and matched is not None and matched <= total else None
    pair = ('已配对' if zh else 'Matched') + f'  {_amount(matched)}/{_amount(total)}'
    pair += ('  ·  未配对  ' if zh else '  ·  Unmatched  ') + _amount(pending)
    card.text(card.right, 62, pair, 12, MUTED, right=True, limit=298)
    card.bar(19, 90, card.right, _shares(entries[:2], total))
    card.columns(111, entries)
    card.divider(153)

    def timing(row, calls, top):
        timed = _count(row.get('timed'))
        ms = _count(row.get('milliseconds')) if timed and calls is not None and timed <= calls else None
        duration = _elapsed(ms) if ms is not None else MISSING
        mean = _elapsed(ms / timed) if ms is not None else MISSING
        card.text(19, top, ('实测  ' if zh else 'Timed  ') + f'{_amount(timed)}/{_amount(calls)}', 12, MUTED, limit=156)
        card.text(181, top, ('累计  ' if zh else 'Sum  ') + duration, 12, BLUE, limit=160)
        card.text(card.right, top, ('均值  ' if zh else 'Mean  ') + mean, 12, GREEN, right=True, limit=180)

    timing(data, matched, 171)
    card.text(19, 193, '并行调用的耗时可能重叠。' if zh else 'Concurrent calls can overlap.', 12, FAINT)
    order = {'duration': '累计耗时' if zh else 'Duration', 'errors': '错误与拒绝' if zh else 'Issues'}.get(
        data.get('order'), '次数' if zh else 'Calls')
    title = (f'按{order}排序  ·  {len(groups)}/{_amount(size)} 组' if zh else
             f'By {order.lower()}  ·  {len(groups)}/{_amount(size)} groups')
    card.text(19, 217, title, 13, bold=True)
    if size is not None and size > len(groups):
        card.text(card.right, 217, '全部分组见工具页' if zh else 'All groups in Tools', 12, GOLD, right=True)
    for index, group in enumerate(groups):
        top = 244 + index * 45
        card.divider(top - 13)
        name = group.get('name')
        if name == '…':
            name = '其他工具' if zh else 'Other tools'
        label = name if isinstance(name, str) and name.isprintable() else MISSING
        calls, errors, denied = (_count(group.get(key)) for key in ('calls', 'errors', 'denied'))
        detail = (f'{_amount(calls)} 次 · 错误 {_amount(errors)} · 拒绝 {_amount(denied)}' if zh else
                  f'{_amount(calls)} calls · {_amount(errors)} errors · {_amount(denied)} denied')
        card.text(19, top, label, 12, bold=True, limit=200)
        card.text(card.right, top, detail, 12, RED if errors else GOLD if denied else MUTED, right=True, limit=302)
        timing(group, calls, top + 20)
    return card.finish()


def _tools(data, scale, zh):
    total = _count(data.get('total'))
    entries = [('主会话' if zh else 'Main session', _count(data.get('main')), BLUE),
               ('子代理' if zh else 'Subagents', _count(data.get('agents')), VIOLET)]
    card = _Canvas(376, 163, scale, data, zh)
    card.header('tools', '工具调用' if zh else 'Tool calls',
                '本会话 · 插件记录' if zh else 'Observed in this session', VIOLET)
    card.number(_amount(total), 60, '次' if zh else ('call' if total == 1 else 'calls'))
    if total == 0:
        card.text(card.right, 61, '尚未记录调用' if zh else 'No calls recorded', 12, MUTED, right=True)
    card.bar(19, 90, card.right, _shares(entries, total))
    card.columns(114, entries)
    return card.finish()


def _tool_details(data, scale, zh):
    if 'results' in data:
        return _timed_tools(data, scale, zh)
    errors = _count(data.get('errors'))
    denied = _count(data.get('denied'))
    groups = [item for item in (data.get('groups') or [])[:5] if isinstance(item, dict)]
    if errors is None and denied is None and not groups:
        return _tools(data, scale, zh)
    total = _count(data.get('total'))
    entries = [('主会话' if zh else 'Main session', _count(data.get('main')), BLUE),
               ('子代理' if zh else 'Subagents', _count(data.get('agents')), VIOLET),
               ('错误' if zh else 'Errors', errors, RED), ('拒绝' if zh else 'Denied', denied, GOLD)]
    card = _Canvas(498, 164 + 26 * len(groups), scale, data, zh)
    card.header('tools', '工具调用' if zh else 'Tool calls', '本会话 · 插件记录' if zh else 'Observed in this session', VIOLET)
    card.number(_amount(total), 60, '次' if zh else ('call' if total == 1 else 'calls'))
    card.bar(19, 90, card.right, _shares(entries[:2], total))
    card.columns(111, entries)
    if groups:
        card.divider(151)
    for index, group in enumerate(groups):
        name = group.get('name')
        label = name if isinstance(name, str) and name.isprintable() else MISSING
        elapsed = _count(group.get('milliseconds')) if _count(group.get('timed')) else None
        duration = _elapsed(elapsed) if elapsed is not None else MISSING
        counts = [_amount(_count(group.get(key))) for key in ('calls', 'errors', 'denied')]
        detail = (f'{counts[0]} 次 · 错误 {counts[1]} · 拒绝 {counts[2]}' if zh else
                  f'{counts[0]} calls · {counts[1]} errors · {counts[2]} denied')
        top = 169 + index * 26
        card.text(19, top, label, 12, bold=True, limit=134)
        card.text(160, top, detail, 12, RED if group.get('errors') else MUTED, limit=222)
        card.text(card.right, top, duration, 12, BLUE, right=True, limit=82)
    return card.finish()


def _system(data, scale, zh):
    def percent(field):
        value = data.get(field)
        return value if type(value) in (int, float) and 0 <= value <= 100 else None

    def capacity(amount, divisor=2**30, unit='GiB'):
        if amount is None:
            return MISSING
        value = amount / divisor
        return ('<0.1' if 0 < value < .05 else f'{value:.1f}') + ' ' + unit

    def memory_pair(part, total):
        amount, size = _count(data.get(part)), _count(data.get(total)) or None
        if size is not None and amount is not None and amount > size:
            amount = None
        return capacity(amount), capacity(size)

    cpu, ram, disk = (percent(key) for key in ('cpu_percent', 'memory_percent', 'disk_used_percent'))
    if disk is None:
        disk = percent('disk_percent')
    used, total = memory_pair('memory_used_bytes', 'memory_total_bytes')
    free, volume = memory_pair('disk_free_bytes', 'disk_total_bytes')
    project_percent = percent('project_disk_percent')
    project_total_raw = _count(data.get('project_disk_total_bytes'))
    project_total = project_total_raw if project_total_raw and project_total_raw > 0 else None
    project_free_raw = _count(data.get('project_disk_free_bytes'))
    project_free = project_free_raw if (project_free_raw is not None and project_total is not None
                                        and project_free_raw <= project_total) else None
    project_present = project_percent is not None or project_total is not None or project_free is not None
    extras = _extra_volumes(data.get('extra_disk_volumes'))
    shift = 52 * ((1 if project_present else 0) + len(extras))
    uptime = _count(data.get('uptime_seconds'))
    processes = _count(data.get('process_count'))
    battery_value = data.get('battery_percent')
    battery_percent = battery_value if type(battery_value) is int and 0 <= battery_value <= 100 else None
    battery_plugged = _flag(data.get('battery_plugged'))
    battery_charging = _flag(data.get('battery_charging'))
    plugin_read = _count(data.get('plugin_io_read_bytes'))
    plugin_write = _count(data.get('plugin_io_write_bytes'))
    disk_read = _measure(data.get('disk_read_bytes_per_sec'))
    disk_write = _measure(data.get('disk_write_bytes_per_sec'))
    network_rx = _measure(data.get('network_rx_bytes_per_sec'))
    network_tx = _measure(data.get('network_tx_bytes_per_sec'))
    gpu = percent('gpu_percent')
    supplemental = []
    if uptime is not None or processes is not None:
        supplemental.append(
            f"{'运行时间' if zh else 'Uptime'} {_uptime_seconds(uptime)} · "
            f"{'进程' if zh else 'Processes'} {_amount(processes) if processes is not None else MISSING}")
    if battery_percent is not None or battery_plugged is not None or battery_charging is not None:
        if battery_charging == 1:
            battery_state = '充电中' if zh else 'Charging'
        elif battery_plugged == 1:
            battery_state = '接通电源' if zh else 'Plugged in'
        elif battery_plugged == 0:
            battery_state = '使用电池' if zh else 'On battery'
        else:
            battery_state = '电源未知' if zh else 'Power unknown'
        supplemental.append(f"{'电池' if zh else 'Battery'} "
                            f"{MISSING if battery_percent is None else _percent(battery_percent)} · {battery_state}")
    if disk_read is not None or disk_write is not None:
        supplemental.append(f"{'磁盘 I/O' if zh else 'Disk I/O'} {'读' if zh else 'read'} "
                            f"{_byte_rate(disk_read)} · {'写' if zh else 'write'} {_byte_rate(disk_write)}")
    if network_rx is not None or network_tx is not None:
        supplemental.append(f"{'网络' if zh else 'Network'} {'接收' if zh else 'receive'} "
                            f"{_byte_rate(network_rx)} · {'发送' if zh else 'send'} {_byte_rate(network_tx)}")
    if gpu is not None:
        supplemental.append(f'GPU {_percent(gpu)}')
    block_height = 24 * len(supplemental)
    plugin_io = plugin_read is not None or plugin_write is not None
    base_shift = shift + block_height
    plugin_height = 44 if plugin_io else 0
    plugin_cpu, working = percent('plugin_cpu_percent'), _count(data.get('plugin_memory_bytes'))
    coverage = sum(value is not None for value in (cpu, ram, disk, plugin_cpu, working))
    window = data.get('sample_ms')
    interval = f'{window:g} ms' if type(window) in (float, int) and 0 <= window < 2**53 else MISSING
    stamp = _count(data.get('sampled_at_ms')) or _count(data.get('observed_at_ms'))
    captured = _time(stamp)
    caption = (('采样  ' if zh else 'Sampled  ') + captured if captured else
               ('本机 · 采样时间未知' if zh else 'Local · Time unavailable'))
    # The bar owns alert thresholds and debounce. An old snapshot cannot retain a live warning.
    level = data.get('severity')
    stale = level == 'stale' or bool(captured and int(datetime.now().timestamp() * 1000) - stamp >= 20000)
    if stale:
        status, accent = ('已过期 · ≥20 秒' if zh else 'Stale · ≥20 s'), FAINT
    elif level == 'critical':
        status, accent = ('危险' if zh else 'Critical'), RED
    elif level == 'warning':
        status, accent = ('预警' if zh else 'Warning'), GOLD
    elif level == 'ok':
        status, accent = ('无预警' if zh else 'No alert'), GREEN
    else:
        status, accent = MISSING, MUTED
    text, secondary, reading = (FAINT, FAINT, FAINT) if stale else (INK, MUTED, BLUE)
    card = _Canvas(442, 345 + base_shift + plugin_height, scale, data, zh)
    card.header('system', '系统状态' if zh else 'System', caption, accent)
    card.text(19, 54, ('本机综合  ' if zh else 'Overall system  ') + status, 13, accent, True)
    card.text(card.right, 54, ('实测覆盖  ' if zh else 'Measured  ') + f'{coverage}/5', 12, secondary, right=True)
    card.divider(72)
    for index, (label, value) in enumerate((('CPU', cpu), ('内存' if zh else 'Memory', ram),
                                            ('磁盘已用' if zh else 'Disk used', disk))):
        top = 94 + index * 48
        card.text(19, top, label, 13, text, True)
        if index == 0:
            card.text(100, top, ('采样窗口  ' if zh else 'Sample window  ') + interval, 12, secondary, limit=244)
        elif index == 1:
            card.text(100, top, used + ' / ' + total, 12, secondary, limit=244)
        else:
            card.text(100, top, ('可用  ' if zh else 'Free  ') + free, 12, secondary, limit=117)
            card.text(222, top, ('总量  ' if zh else 'Total  ') + volume, 12, secondary, limit=122)
        card.text(card.right, top, _percent(value), 14, reading if value is not None else FAINT, True, right=True)
        card.bar(19, top + 18, card.right, [(value / 100, reading)] if value is not None else [])
    if project_present:
        project_top = 238
        card.text(19, project_top, '项目卷已用' if zh else 'Project disk', 13, text, True)
        card.text(100, project_top, ('可用  ' if zh else 'Free  ') + capacity(project_free), 12, secondary, limit=117)
        card.text(222, project_top, ('总量  ' if zh else 'Total  ') + capacity(project_total), 12, secondary, limit=122)
        card.text(card.right, project_top, _percent(project_percent), 14,
                  reading if project_percent is not None else FAINT, True, right=True)
        card.bar(19, project_top + 18, card.right,
                 [(project_percent / 100, reading)] if project_percent is not None else [])
    for index, (used, free_amount, total_amount) in enumerate(extras):
        top = 238 + 52 * ((1 if project_present else 0) + index)
        label = ('其他卷 ' if zh else 'Other volume ') + str(index + 1)
        card.text(19, top, label, 12, text, True, limit=110)
        card.text(132, top, ('可用  ' if zh else 'Free  ') + capacity(free_amount), 12, secondary, limit=94)
        card.text(226, top, ('总量  ' if zh else 'Total  ') + capacity(total_amount), 12, secondary, limit=142)
        card.text(card.right, top, _percent(used), 14, reading if used is not None else FAINT, True, right=True)
        card.bar(19, top + 18, card.right, [(used / 100, reading)] if used is not None else [])
    if extras:
        note = ('本机固定卷与其他卷 · 仅数值，不含路径' if zh else
                'Local fixed volumes · numbers only, no paths')
    elif project_present:
        note = ('本机系统固定卷与项目卷 · 仅数值，不含路径' if zh else
                'Local fixed system volume and project volume · numbers only, no paths')
    else:
        note = ('本机系统固定卷 · 与项目路径无关' if zh else
                'Local fixed system volume · independent of the project path')
    card.text(19, 230 + shift, note, 12, secondary, limit=card.right - 19)
    for index, line in enumerate(supplemental):
        card.text(19, 250 + shift + index * 24, line, 12, secondary, limit=card.right - 19)
    card.divider(248 + base_shift)
    card.text(19, 269 + base_shift, '本插件 · MCP 进程' if zh else 'Plugin · MCP process', 13, text, True)
    card.text(19, 293 + base_shift, 'CPU  ' + _percent(plugin_cpu), 13, reading if plugin_cpu is not None else FAINT)
    card.text(card.right, 293 + base_shift, ('工作集  ' if zh else 'Working set  ') + capacity(working, 2**20, 'MiB'),
              13, reading if working is not None else FAINT, right=True, limit=248)
    if plugin_io:
        card.text(19, 317 + base_shift, f"I/O {'读' if zh else 'read'} {_bytes(plugin_read)} · "
                  f"{'写' if zh else 'write'} {_bytes(plugin_write)}", 12, reading, limit=card.right - 19)
        card.text(19, 339 + base_shift,
                  '进程启动以来累计 · Windows 含管道等非磁盘 I/O' if zh else
                  'Cumulative since start · Windows includes pipes / non-disk I/O',
                  12, secondary, limit=card.right - 19)
        card.text(19, 363 + base_shift, '本机统计已包含该进程。工作集仅计 MCP 进程。' if zh else 'System totals include MCP. Working set covers MCP only.',
                  12, secondary, limit=card.right - 19)
    else:
        card.text(19, 319 + base_shift, '本机统计已包含该进程。工作集仅计 MCP 进程。' if zh else 'System totals include MCP. Working set covers MCP only.',
                  12, secondary, limit=card.right - 19)
    return card.finish()


def _prefix(value, font, width, suffix=''):
    low, high = 0, len(value) + 1
    while low + 1 < high:
        split = (low + high) // 2
        if font.getlength(value[:split] + suffix) <= width:
            low = split
        else:
            high = split
    return value[:low]


def _name_lines(value, scale):
    if not isinstance(value, str) or not value.strip() or not value.isprintable():
        return [MISSING]
    factor = max(2, min(4, scale))
    font = _font(round(18 * factor), True)
    width = round(396 * factor)
    lines = []
    while len(lines) < 4 and font.getlength(value) > width:
        line = _prefix(value, font, width)
        lines.append(line)
        value = value[len(line):]
    lines.append(value)
    return lines


def _git(data, scale, zh):
    changed = _count(data.get('changed'))
    entries = [('已暂存' if zh else 'Staged', _count(data.get('staged')), GREEN),
               ('未暂存' if zh else 'Unstaged', _count(data.get('unstaged')), BLUE),
               ('未跟踪' if zh else 'Untracked', _count(data.get('untracked')), GOLD),
               ('冲突' if zh else 'Conflicts', _count(data.get('conflicts')), RED)]
    details = any(value is not None for _, value, _ in entries)
    repos = data.get('repos') or []
    ok = sum(repo.get('ok') is True for repo in repos)
    title = f'工作区汇总 · {ok}/{len(repos)} 个仓库' if zh else f'Workspace total · {ok}/{len(repos)} repos'
    branch = [title] if repos else _name_lines(data.get('branch'), scale)
    offset = 25 * (len(branch) - 1)
    stats = []
    if any(_count(data.get(field)) is not None for field in ('added', 'deleted')):
        stats.append(f"+{_amount(_count(data.get('added')))}  −{_amount(_count(data.get('deleted')))}")
    if any(_count(data.get(field)) is not None for field in ('ahead', 'behind')):
        stats.append(f"↑{_amount(_count(data.get('ahead')))}  ↓{_amount(_count(data.get('behind')))}")
    if data.get('worktree'):
        stats.append('工作树' if zh else 'Worktree')
    if data.get('detached') and not repos:
        stats.append('分离 HEAD' if zh else 'Detached HEAD')
    base = (245 if details else 120) + offset
    height = base + 27 * bool(stats)
    card = _Canvas(436, height + (18 + len(repos) * 22 if repos else 0), scale, data, zh)
    card.header('git', 'Git 状态' if zh else 'Git status', '当前工作区' if zh else 'Current workspace', GREEN)
    for index, line in enumerate(branch):
        card.text(19, 58 + index * 25, line, 18, bold=True, limit=398)
    card.divider(80 + offset)
    card.text(19, 99 + offset, '变更条目' if zh else 'Changed entries', 13, MUTED)
    card.text(card.right, 99 + offset, _amount(changed), 16, GREEN if changed == 0 else GOLD, True, right=True)
    if details:
        for index, (label, value, color) in enumerate(entries):
            middle = 125 + offset + index * 24
            card.text(19, middle, label, 12)
            if value is not None and changed and value <= changed:
                card.bar(105, middle, 317, [(value / changed, color)], 6)
            card.text(card.right, middle, _amount(value), 13, color, True, right=True)
        card.text(19, 224 + offset, '同一条目可能同时有已暂存和未暂存的改动。' if zh else
                  'An entry can have both staged and unstaged changes.', 12, MUTED)
    if stats:
        card.text(19, base + 6, '   ·   '.join(stats), 12, BLUE, bold=True, limit=398)
    if repos:
        card.divider(height - 1)
        for i, repo in enumerate(repos):
            middle = height + 18 + 22 * i
            label = str(repo.get('name') or '—')
            if repo.get('ok'):
                label += ' · ' + str(repo.get('branch') or '—')
                if repo.get('worktree'):
                    label += ' · 工作树' if zh else ' · WT'
                value = _amount(_count(repo.get('changed')))
            else:
                value = '未计入' if zh else 'Excluded'
            card.text(19, middle, label, 12, limit=310)
            card.text(card.right, middle, value, 12, BLUE if repo.get('ok') else GOLD, right=True)
    return card.finish()


_CONTEXT_PARTS = {
    'system': ('系统提示', 'System', '合并重复的项目说明。', 'Consolidate repeated workspace instructions.'),
    'rules': ('规则', 'Rules', '合并重复规则，仅保留当前项目所需的约束。', 'Keep rules relevant to the current project.'),
    'memory': ('记忆', 'Memory', '检查过期或重复的记忆。', 'Review stale or duplicate memory entries.'),
    'skills': ('技能', 'Skills', '按需加载技能说明。', 'Load skill instructions on demand.'),
    'tools': ('工具定义', 'Tool definitions', '仅启用当前任务需要的工具。', 'Enable only the tools needed for this task.'),
    'tool_output': ('工具输出', 'Tool output', '限制日志行数，仅保留有关输出。', 'Limit logs and keep relevant output only.'),
    'history': ('对话历史', 'History', '提炼已确认的结论和待办，再开始新会话。', 'Summarize decisions and tasks before starting a new session.'),
    'user': ('用户消息', 'User messages', '引用先前说明，避免重复粘贴长段文字。', 'Refer back to earlier instructions instead of repeating them.'),
    'assistant': ('助手消息', 'Assistant messages', '请助手以简短结论和待办清单回复。', 'Ask for concise conclusions and action items.'),
    'thinking': ('思考', 'Reasoning', '拆分复杂任务，保留关键结论。', 'Split complex tasks and carry forward key conclusions.'),
    'files': ('文件', 'Files', '先检索符号，再读取相关行。', 'Locate symbols first and read only the relevant lines.'),
    'attachment': ('附件', 'Attachments', '只附上相关截图或片段，避免重复上传。', 'Attach relevant crops or excerpts once.'),
    'other': ('其他', 'Other', '检查是否有重复粘贴的材料。', 'Review repeated excerpts.'),
}


def _context_parts(data):
    rows = data.get('breakdown')
    if not isinstance(rows, list):
        return []
    parts = {}
    for row in rows[:len(_CONTEXT_PARTS)]:
        if not isinstance(row, dict):
            continue
        key, tokens = row.get('kind'), _count(row.get('tokens'))
        if isinstance(key, str) and key in _CONTEXT_PARTS and tokens is not None and key not in parts:
            parts[key] = tokens
    return sorted(parts.items(), key=lambda pair: -pair[1])


def _context(data, scale, zh):
    used, limit = _count(data.get('used')), _count(data.get('limit'))
    percent = data.get('percent')
    label = _percent(percent)
    color = BLUE if label == MISSING or percent < 80 else GOLD if percent < 100 else RED
    parts = _context_parts(data)
    tips = [pair for pair in parts if pair[1] > 0][:2] if data.get('show_tips') is True else []
    height = 175 if not parts else 213 + 22 * len(parts) + (33 + 22 * len(tips) if tips else 0)
    card = _Canvas(548 if parts else 394, height, scale, data, zh)
    card.header('context', '上下文窗口' if zh else 'Context window',
                '当前会话 · tokens' if zh else 'Current session · tokens', color)
    ring = card.box(20, 48, 126, 154)
    card.draw.arc(ring, 0, 360, fill=TRACK, width=card.px(9))
    if label != MISSING and percent:
        card.draw.arc(ring, -90, -90 + min(100, percent) * 3.6, fill=color, width=card.px(9))
    card.text(73, 100, label, 18 if len(label) < 7 else 14, color, True, center=True)
    remaining = limit - used if used is not None and limit is not None and limit >= used else None
    for index, (name, amount) in enumerate([('已用' if zh else 'Used', used), ('上限' if zh else 'Limit', limit),
                                            ('剩余' if zh else 'Remaining', remaining)]):
        top = 64 + index * 37
        card.text(150, top, name, 13, MUTED)
        card.text(card.right, top, _amount(amount), 15, bold=True, right=True)
        if index < 2:
            card.line([(150, top + 19), (card.right, top + 19)], TRACK)
    if parts:
        measured = sum(tokens for _, tokens in parts)
        shares = bool(used and measured <= used)
        card.divider(167)
        card.text(19, 184, '当前构成' if zh else 'Breakdown', 13, bold=True)
        if used is None:
            caption = '已用量未知，暂无占比' if zh else 'Usage unknown. Shares unavailable.'
        elif measured > used:
            caption = '合计超过已用量，分项可能重叠' if zh else 'Parts exceed usage and may overlap.'
        elif measured < used:
            caption = ('未分类  ' if zh else 'Unclassified  ') + _amount(used - measured)
        else:
            caption = '占已用量' if zh else 'Share of used tokens'
        card.text(card.right, 184, caption, 12, GOLD if used is not None and measured > used else MUTED, right=True)
        for index, (key, amount) in enumerate(parts):
            top = 209 + 22 * index
            accent = (BLUE, VIOLET, GREEN, GOLD)[index % 4]
            card.dot(22, top + 1, 3, accent)
            card.text(33, top, _CONTEXT_PARTS[key][0 if zh else 1], 12, limit=134)
            card.bar(177, top, 330, [(amount / used, accent)] if shares else [], 6)
            card.text(444, top, _amount(amount), 12, right=True, limit=108)
            card.text(card.right, top, _percent(100 * amount / used) if shares else MISSING, 12, MUTED, right=True, limit=78)
        if tips:
            first = 209 + 22 * len(parts)
            card.divider(first - 7)
            card.text(19, first + 10, '节省建议 · 按占用量' if zh else 'Saving tips by usage', 13, GREEN, bold=True)
            for index, (key, _) in enumerate(tips):
                card.text(19, first + 34 + index * 22, _CONTEXT_PARTS[key][2 if zh else 3], 12, MUTED, limit=card.right - 19)
    return card.finish()


def _cache(data, scale, zh):
    original, _, read, write = _tokens(data, zh)
    entries = [original, read, write]
    values = [value for _, value, _ in entries]
    total = sum(values) if None not in values else None
    percent = data.get('percent')
    label = _percent(percent)
    if total == 0 or (label != MISSING and percent > 100):
        label = MISSING
    card = _Canvas(416, 196, scale, data, zh)
    card.header('cache', '缓存读取率' if zh else 'Cache read rate', '当前会话' if zh else 'Current session', GREEN)
    card.number(label, 61, '', GREEN)
    card.text(card.right, 64, ('输入合计  ' if zh else 'Total input  ') + _amount(total) + ' tokens', 13, MUTED, right=True)
    card.bar(19, 91, card.right, _shares(entries, total), 9)
    card.columns(115, entries)
    card.divider(157)
    card.text(19, 175, '缓存读 ÷（输入 + 缓存读 + 缓存写）' if zh else
              'Cache read ÷ (input + cache read + cache write)', 12, MUTED)
    return card.finish()


def _model(data, scale, zh):
    model = _name_lines(data.get('model'), scale)
    sampled = _name_lines(data.get('last_model'), scale)
    recorded = sampled != [MISSING]
    offset = 25 * (len(model) - 1)
    card = _Canvas(440, 125 + offset + (21 * len(sampled) if recorded else 0), scale, data, zh)
    card.header('model', '下一轮模型' if zh else 'Next model', '当前会话' if zh else 'Current session', VIOLET)
    for index, line in enumerate(model):
        card.text(19, 59 + index * 25, line, 18, VIOLET, True, limit=402)
    card.divider(82 + offset)
    if recorded:
        card.text(19, 102 + offset, '最近速度采样的模型' if zh else 'Model in the latest speed sample', 12, MUTED)
        for index, line in enumerate(sampled):
            card.text(19, 123 + offset + index * 21, line, 15, bold=True, limit=402)
    else:
        card.text(19, 102 + offset, '下次发送时使用，已完成请求的模型可能不同。' if zh else
                  'Previous requests may have used a different model.', 12, MUTED)
    return card.finish()


def _quota(data, scale, zh):
    windows = []
    for field, title in [('five_hour', '五小时' if zh else '5 hours'), ('weekly', '每周' if zh else 'Weekly')]:
        window = data.get(field)
        if not isinstance(window, dict) or window.get('status') not in (1, 2):
            continue
        used = window.get('used_percent')
        if _percent(used) != MISSING and used <= 100:
            windows.append((title, used, window.get('status') == 2, _time(window.get('reset_ms'))))
    card = _Canvas(418, 51 + 91 * len(windows) if windows else 89, scale, data, zh)
    card.header('quota', 'M Plan 额度' if zh else 'M Plan quota', '套餐已用' if zh else 'Plan used', GOLD)
    if not windows:
        card.text(19, 59, '暂无适用的额度窗口' if zh else 'No quota window available', 13, MUTED)
    for index, (title, used, exhausted, reset) in enumerate(windows):
        middle = 61 + index * 91
        color = RED if exhausted else GOLD if used >= 80 else GREEN
        card.text(19, middle, title, 14, bold=True)
        if exhausted:
            card.text(100, middle, '已用尽' if zh else 'Exhausted', 13, RED)
        card.text(card.right, middle - 2, _percent(used), 22, color, True, right=True)
        card.bar(19, middle + 24, card.right, [(used / 100, color)])
        card.text(19, middle + 48, ('重置时间  ' if zh else 'Resets  ') + (reset or MISSING), 12, MUTED)
    return card.finish()


_RENDERERS = {**dict.fromkeys(_SCOPES, _usage), 'tools': _tool_details, 'git': _git, 'context': _context, 'system': _system,
              'cache': _cache, 'model': _model, 'quota': _quota}


def render_card(data, scale, lang):
    """Return physical width, height and top-down premultiplied BGRA bytes."""
    metric = data.get('metric', 'speed')
    if metric == 'speed':
        return _speed(data, scale, lang)
    if metric not in _RENDERERS:
        raise ValueError('Unknown metric')
    return _RENDERERS[metric](data, scale, lang == 'zh')
