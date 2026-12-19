"""Render sample MiniMax hover cards off screen. Requires Pillow and Microsoft YaHei."""

import argparse
import sys
from datetime import datetime, timedelta
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from minimax_hover_card import render_card


def speed_example(selected_range='recent', pinned=False, hot=None):
    """Synthetic local measurements for each interactive speed-card state."""
    original = next(sample for sample in _base_examples() if sample['metric'] == 'speed')
    stamp = original['sample_at_ms']
    series = original['performance']['history']
    # The last measured sample was yesterday. This also exercises an empty local day.
    midnight = datetime.fromtimestamp(stamp / 1000).replace(hour=0, minute=0, second=0) + timedelta(days=1)
    until = int((midnight + timedelta(hours=1)).timestamp() * 1000)
    starts = [int((midnight - timedelta(days=days)).timestamp() * 1000) for days in (0, 6, 29)]
    ranges = {
        'recent': dict(samples=len(series), average_tps=original['performance']['average_tps'],
                       history=series, since_ms=stamp - 600000, until_ms=stamp, partial=False),
        'today': dict(samples=0, average_tps=None, history=[], since_ms=starts[0],
                      until_ms=until, partial=False),
        '7d': dict(samples=132, average_tps=103.8, history=(series * 32)[-32:],
                   since_ms=starts[1], until_ms=until, partial=False),
        '30d': dict(samples=1425, average_tps=98.1, history=(series * 32)[-32:],
                    since_ms=starts[2], until_ms=until, partial=True),
    }
    # Vary synthetic observations in the layout sheet, including explicit zero and unavailable.
    if selected_range == 'today':
        original['performance']['thinking_duration_ms'] = None
    elif selected_range == '30d':
        original['performance']['thinking_duration_ms'] = 0
    return dict(original, interactive=True, selected_range=selected_range, pinned=pinned, hot=hot,
                speed_ranges=ranges)


def examples():
    for sample in _base_examples():
        if sample['metric'] == 'speed':
            yield speed_example()
        elif sample['metric'] == 'system':
            yield system_example(supplemental=True)
        else:
            yield sample


def _base_examples():
    stamp = int(datetime(2026, 12, 16, 15, 17, 48).timestamp() * 1000)
    yield dict(metric='speed', speed_tps=180.0, sample_at_ms=stamp, turn_peak_tps=199.75,
               performance=dict(model='sample/model', output_tokens=360, decode_ms=2000, duration_ms=2750,
                                cost_usd=.036, cost_est_usd=.038, thinking_duration_ms=1370,
                                average_tps=169, history=[166, 153, 177, 180]))
    for metric, counts, rows, turns, sessions, seconds in (
            ('turn', (3162, 1473, 6421, 421), 6, 1, 1, 23),
            ('session', (50241, 17456, 145203, 6408), 89, 18, 1, 8273),
            ('today', (86245, 22965, 171989, 22365), 171, 41, 4, 17664),
            ('project', (476687, 192574, 1532087, 163655), 1040, 264, 23, 903875),
            ('all', (968070, 281546, 3024766, 213415), 1919, 392, 38, 1807350)):
        input_count, output, read, write = counts
        yield dict(metric=metric, input_tokens=input_count, output_tokens=output,
                   cache_read_tokens=read, cache_write_tokens=write, total_tokens=sum(counts),
                   rows=rows, turns=turns, sessions=sessions, first_ms=stamp - seconds * 1000,
                   last_ms=stamp, reasoning_tokens=output // 4, cost_est_usd=rows * .002, observed_at_ms=stamp,
                   models=[] if metric == 'all' else [
                       dict(model='Sample/Fast', total_tokens=sum(counts) * 2 // 3, average_tps=177.5),
                       dict(model='Sample/Standard', total_tokens=sum(counts) - sum(counts) * 2 // 3, average_tps=98.3)],
                   model_count=2, rank=3 if metric == 'project' else None, project_count=10)
    yield dict(metric='tools', total=78, main=60, agents=18, errors=2, denied=1,
               results=74, timed=73, milliseconds=5244, group_count=2, order='duration',
               groups=[dict(name='Edit', calls=42, timed=41, milliseconds=4230, errors=2, denied=1),
                       dict(name='Read', calls=32, timed=32, milliseconds=1014, errors=0, denied=0)])
    yield system_example()
    yield dict(metric='git', branch='feature/statusbar-tooltips', changed=8,
               staged=3, unstaged=5, untracked=1, conflicts=0, added=128, deleted=54, ahead=2, behind=1,
               repos=[dict(name='app', ok=True, branch='feature/statusbar-tooltips', changed=6),
                      dict(name='lib', ok=True, branch='main', changed=2, worktree=True), dict(name='docs', ok=False)])
    yield dict(metric='context', percent=64.5, used=129000, limit=200000, show_tips=True,
               breakdown=[dict(kind=kind, tokens=tokens) for kind, tokens in (
                   ('history', 54000), ('tool_output', 32000), ('files', 18000), ('system', 12000),
                   ('tools', 6700), ('attachment', 5300), ('memory', 0))])
    yield dict(metric='cache', percent=71.9, input_tokens=50241, cache_read_tokens=145203,
               cache_write_tokens=6408)
    yield dict(metric='quota', five_hour=dict(used_percent=36.5, status=1, reset_ms=stamp + 3700000),
               weekly=dict(used_percent=86, status=1, reset_ms=stamp + 345600000))
    yield dict(metric='model', model='MiniMax-M2.5', last_model='MiniMax-M2.1')


def system_example(severity='warning', partial=False, supplemental=False):
    """Synthetic local fixed volumes and MCP measurements, including a stale sample."""
    stamp = int(datetime.now().timestamp() * 1000) - (22000 if severity == 'stale' else 1000)
    sample = dict(metric='system', severity=severity, sampled_at_ms=stamp, sample_ms=250,
                  cpu_percent=37, memory_percent=50, memory_used_bytes=8 * 2**30, memory_total_bytes=16 * 2**30,
                  disk_percent=87.5, disk_free_bytes=64 * 2**30, disk_total_bytes=512 * 2**30,
                  project_disk_percent=61, project_disk_free_bytes=39 * 2**30,
                  project_disk_total_bytes=100 * 2**30,
                  plugin_cpu_percent=0.25, plugin_memory_bytes=37 * 2**20)
    if supplemental:
        sample.update(uptime_seconds=90061, process_count=142, battery_percent=85, battery_plugged=1,
                      battery_charging=0, plugin_io_read_bytes=1258291, plugin_io_write_bytes=327680,
                      disk_read_bytes_per_sec=1258291, disk_write_bytes_per_sec=327680,
                      network_rx_bytes_per_sec=2048, network_tx_bytes_per_sec=0, gpu_percent=12.3)
    if partial:
        sample.update(plugin_cpu_percent=None, plugin_memory_bytes=None, sample_ms=None, disk_total_bytes=None,
                      project_disk_percent=None, project_disk_free_bytes=None, project_disk_total_bytes=None)
    return sample


def system_preview(lang, scale):
    return _sheet([dict(system_example(level, partial=level == 'stale', supplemental=True), interactive=True,
                        pinned=level == 'critical')
                   for level in ('ok', 'warning', 'critical', 'stale')], lang, scale)


def interactive_examples():
    """Exercise real client layouts using only deterministic, synthetic counters."""
    for sample in examples():
        metric = sample['metric']
        if metric == 'speed':
            yield speed_example('7d', pinned=True)
            continue
        if metric not in ('turn', 'session', 'today', 'project', 'all'):
            yield dict(sample, interactive=True, pinned=metric == 'tools', hot='close' if metric == 'system' else None)
            continue
        names = ['Sample/Large', 'Sample/Long-model-name-with-extended-context-and-tools',
                 'Sample/Fast', 'Sample/Standard', 'Sample/Reasoning', 'Sample/Local', '测试/模型', None]
        if metric == 'turn':
            names = names[:3]
        total = sample['total_tokens']
        fields = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'rows']
        remaining = {key: sample[key] for key in fields}
        rows = []
        for index, name in enumerate(names):
            n = len(names) - index
            row = {key: remaining[key] * 2 // (n + 1) for key in fields}
            for key in fields:
                remaining[key] -= row[key]
            row.update(model=name, total_tokens=sum(row[key] for key in fields[:4]),
                       cost_usd=None if index == 2 else 0 if index == 1 else row['rows'] * .0018,
                       cost_est_usd=None if index == 4 else row['rows'] * .002,
                       average_tps=None if not name else round(178.5 - index * 13.25, 2))
            rows.append(row)
        assert sum(row['total_tokens'] for row in rows) == total
        rows.sort(key=lambda row: -row['total_tokens'])
        table = dict(rows=rows, total=len(rows), partial=False)
        if metric == 'all':
            table = dict(rows=rows[:7], total=8, partial=True)
        yield dict(sample, interactive=True, model_table=table, page=int(metric == 'project'),
                   show_cost=metric != 'session', exchange_rate=7.25 if metric == 'today' else None,
                   selected_row=rows[0] if metric in ('turn', 'all') else None,
                   hot={'session': 'row-1', 'project': 'row-0', 'today': 'sort-speed'}.get(metric),
                   pinned=metric == 'session', sort_by='tokens', ascending=False)


def model_cost_examples():
    """Show the same selection during transient hover, after sorting and with costs disabled."""
    from minimax_hover import _sorted_models
    sample = next(row for row in interactive_examples() if row['metric'] == 'today')
    table = sample['model_table']
    selected = table['rows'][0]
    for sort, ascending, hot in [('actual', False, None), ('cost', True, 'row-1')]:
        ordered = _sorted_models(table['rows'], sort, ascending)
        yield dict(sample, sort_by=sort, ascending=ascending, selected_row=selected, hot=hot,
                   model_table=dict(table, rows=ordered), exchange_rate=7.25 if ascending else None)
    yield dict(sample, selected_row=selected, hot=None, show_cost=False)
    yield dict(sample, selected_row=None, hot=None, exchange_rate=None)


def project_examples():
    from minimax_hover import CardControls
    table = dict(rows=[dict(project_id=str(i), rows=i, samples=i - 1, request_samples=i - 1,
                            request_ms=(i * 976) if i > 1 else None, average_tps=120 / i if i > 1 else None,
                            input_tokens=i * 500, output_tokens=i * 300, cache_read_tokens=i * 1500,
                            cache_write_tokens=i * 35, total_tokens=i * 2335) for i in range(1, 11)],
                 total=10, partial=False)
    for sample in interactive_examples():
        if sample['metric'] in ('project', 'all'):
            sample.update(project_comparison=table, comparison_total=2335 * 55)
            controller = CardControls('preview', (0, 0, 670, 606), {})
            controller.comparing = True
            controller.pinned = True
            controller.hot = 'row-2' if sample['metric'] == 'project' else None
            controller.sort_by = 'request'
            yield controller.payload(sample)


def interactive_preview(lang, scale):
    return _sheet(interactive_examples(), lang, scale)


def preview(lang, scale):
    return _sheet(examples(), lang, scale)


def history_example(scope='session', period='month', chart=None, hot=None, picker=False):
    """Off-screen fixture derived with the production aggregators. No profile or other files are opened."""
    from minimax_hover import CardControls, _speed_history
    from minimax_usage import _hover_speed_calendar, _hover_speed_scope
    now = datetime(2026, 12, 16, 18, 40, 52)
    months, calendar = _hover_speed_calendar(now)
    models, rows = {}, []
    for i in range(150):
        when = now - timedelta(hours=3*i + (9000 if i > 146 else 0))
        key = ('synthetic', i)
        day = when.date().isoformat()
        labels = dict(month=day[:7], day=day, hour=when.strftime('%H:00'), turn=when.strftime('%H:%M'))
        output = 135 + (i*73)%211
        if i%11:
            models[(*key, output)] = ['Demo/Fast','Demo/Standard','Local/Small','Example/Chat','Demo/Reasoning','测试/模型'][i%6]
        if i%23 == 1:
            output = None
        rows.append((int(when.timestamp()*1000), key, output, (1150+(i*271)%3200) if output else None, labels))
    scopes = {key:_hover_speed_scope(rows[:size], models, months, calendar, now, None)
              for key,size in [('recent',18),('session',65),('project',121),('all',150)]}
    history = dict(as_of_ms=int(now.timestamp()*1000), months=months, scopes=scopes, project_available=True, partial=False)
    sample = speed_example()
    sample['speed_history'] = _speed_history(history)
    control = CardControls('preview', (), {})
    control.speed_scope, control.selected_range = scope, period
    control.speed_picker, control.speed_chart = picker, chart
    control.hot, control.pinned = hot, True
    return control.payload(sample)


def timing_example(wide=True, missing=False):
    from minimax_hover import CardControls, _turn_timing
    sample = history_example() if wide else speed_example()
    source = dict(assistant_rows=5, samples=4, output_tokens=1800, decode_ms=9600, decode_samples=5,
                  total_decode_ms=9800, request_ms=None if missing else 14120, request_samples=0 if missing else 5,
                  thinking_duration_ms=0 if missing else 11310, thinking_samples=3)
    sample['turn_timing'] = _turn_timing(source)
    control = CardControls('preview', (), {})
    control.show_timing, control.pinned = True, True
    return control.payload(sample)


def history_preview(lang, scale):
    return _sheet([history_example(hot='bucket-13'), history_example('project', '7d', 'bars', 'speed-model-1'),
                   history_example('all', 'all', 'bars', 'bucket-0'), history_example('recent', 'month', picker=True)], lang, scale)


def speed_preview(lang, scale):
    return _sheet((speed_example('recent', hot='7d'), speed_example('today', hot='close'),
                   speed_example('7d', pinned=True, hot='pin'), speed_example('30d', pinned=True)), lang, scale)


def _sheet(samples, lang, scale):
    cards = []
    for sample in samples:
        width, height, pixels = render_card(sample, scale, lang)
        card = Image.frombytes('RGBA', (width, height), pixels, 'raw', 'BGRa')
        cards.append(card)
    gap = round(16 * scale)
    width = max(card.width for card in cards)
    columns = (cards[::2], cards[1::2])
    height = max(sum(card.height + gap for card in column) for column in columns)
    sheet = Image.new('RGB', (2 * width + 3 * gap, height + gap), '#17181a')
    for column, group in enumerate(columns):
        top = gap
        for card in group:
            sheet.paste(card, (gap + column * (width + gap) + (width - card.width) // 2, top), card)
            top += card.height + gap
    return sheet


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--scale', type=float, default=1.25)
    parser.add_argument('--interactive', action='store_true', help='Also render all 13 interactive cards')
    parser.add_argument('--speed-ranges', action='store_true', help='Also render all four interactive speed ranges')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for lang in ('zh', 'en'):
        path = args.output / f'minimax-hover-{lang}.png'
        preview(lang, max(0.75, min(4, args.scale))).save(path)
        print(path)
        if args.interactive:
            path = args.output / f'minimax-hover-interactive-{lang}.png'
            interactive_preview(lang, max(0.75, min(4, args.scale))).save(path)
            print(path)
            path = args.output / f'minimax-hover-system-{lang}.png'
            system_preview(lang, max(0.75, min(4, args.scale))).save(path)
            print(path)
            path = args.output / f'minimax-hover-model-costs-{lang}.png'
            _sheet(model_cost_examples(), lang, max(0.75, min(4, args.scale))).save(path)
            print(path)
            path = args.output / f'minimax-hover-projects-{lang}.png'
            _sheet(project_examples(), lang, max(0.75, min(4, args.scale))).save(path)
            print(path)
        if args.speed_ranges:
            path = args.output / f'minimax-turn-timing-{lang}.png'
            _sheet([timing_example(), timing_example(False, True)], lang, max(0.75, min(4, args.scale))).save(path)
            print(path)
            path = args.output / f'minimax-speed-history-{lang}.png'
            history_preview(lang, max(0.75, min(4, args.scale))).save(path)
            print(path)
            path = args.output / f'minimax-speed-ranges-{lang}.png'
            speed_preview(lang, max(0.75, min(4, args.scale))).save(path)
            print(path)


if __name__ == '__main__':
    main()
