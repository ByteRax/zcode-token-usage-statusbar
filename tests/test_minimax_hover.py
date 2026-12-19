import ctypes as ct
import json
import sys
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import Mock, patch

import minimax_hover as hover
import minimax_mcp as mcp


SAMPLE = dict(speed_tps=258, sample_id=125, sample_at_ms=1797407295937,
              performance=dict(model='provider~deepseek-v4.1-flash', output_tokens=238,
                               decode_ms=924, duration_ms=2189, average_tps=257.88,
                               history=[255, 325, 155, 262, 258]))


class FakeUia:
    """Small vtable stand-in for bounded UIA tree traversal; never exposes text content."""

    def __init__(self):
        self.client = 1
        self.roots = {}
        self.elements = {}
        self.children = {}
        self.conditions = {}
        self.arrays = {}
        self.next_element = 1000
        self.next_condition = 5000
        self.next_array = 9000
        self.find_all_calls = []
        self.find_first_checked = []
        self.property_reads = []
        self.released = set()
        self.fail_slots = set()
        self.walker = 6000
        self.point_elements = None
        self.point_calls = 0

    @staticmethod
    def _handle(value):
        if isinstance(value, ct.c_void_p):
            return value.value
        return value

    def add_root(self, window, pid):
        handle = self._new(pid, 50026, (341, 738, 1109, 792), '插件状态')
        self.roots[window] = handle
        return handle

    def add(self, parent, control, rect, name=None, pid=None):
        if pid is None:
            pid = self.elements[parent]['pid']
        handle = self._new(pid, control, rect, name)
        self.children.setdefault(parent, []).append(handle)
        return handle

    def _new(self, pid, control, rect, name):
        handle = self.next_element
        self.next_element += 1
        self.elements[handle] = dict(pid=pid, control=control, rect=tuple(rect), name=name)
        self.children[handle] = []
        return handle

    def _condition(self, entry):
        handle = self.next_condition
        self.next_condition += 1
        self.conditions[handle] = entry
        return handle

    @contextmanager
    def name_condition(self, client, label):
        handle = self._condition(dict(kind='name', names=frozenset([label])))
        yield ct.c_void_p(handle)

    def method(self, interface, slot, *types):
        def invoke(*args):
            handle = self._handle(args[0])
            actual = args[1:]
            if slot == 2:
                self.released.add(handle)
                return 0
            if slot in self.fail_slots:
                raise OSError('simulated UI automation failure')
            if handle == self.client:
                if slot == 6:
                    window = self._handle(actual[0])
                    actual[1]._obj.value = self.roots.get(window)
                    return 0
                if slot == 7:
                    self.point_calls += 1
                    point = actual[0]
                    handle_at = self.point_elements(point.x, point.y) if self.point_elements else None
                    actual[1]._obj.value = handle_at
                    return 0
                if slot == 14:
                    actual[0]._obj.value = self.walker
                    return 0
                if slot == 23:
                    if actual[0] != 30003:
                        raise RuntimeError('unexpected property condition')
                    control = int.from_bytes(bytes(actual[1])[8:12], 'little')
                    actual[2]._obj.value = self._condition(dict(kind='control', control=control))
                    return 0
                if slot == 30:
                    names = set()
                    for index in range(actual[1]):
                        entry = self.conditions[self._handle(actual[0][index])]
                        if entry['kind'] != 'name':
                            raise RuntimeError('unexpected condition')
                        names.update(entry['names'])
                    actual[2]._obj.value = self._condition(dict(kind='name', names=frozenset(names)))
                    return 0
                raise RuntimeError(f'unexpected client slot {slot}')
            if handle == self.walker:
                if slot == 2:
                    self.released.add(handle)
                    return 0
                if slot == 3:
                    target = self._handle(actual[0])
                    actual[1]._obj.value = next(
                        (parent for parent, children in self.children.items() if target in children), None)
                    return 0
                raise RuntimeError(f'unexpected walker slot {slot}')
            if handle in self.arrays:
                items = self.arrays[handle]
                if slot == 3:
                    actual[0]._obj.value = len(items)
                    return 0
                if slot == 4:
                    index = actual[0]
                    if 0 <= index < len(items):
                        actual[1]._obj.value = items[index]
                        return 0
                    actual[1]._obj.value = None
                    return -1
                raise RuntimeError(f'unexpected array slot {slot}')
            if handle in self.elements:
                element = self.elements[handle]
                if slot == 20:
                    self.property_reads.append((handle, 20))
                    actual[0]._obj.value = element['pid']
                    return 0
                if slot == 43:
                    self.property_reads.append((handle, 43))
                    rect = actual[0]._obj
                    rect.left, rect.top, rect.right, rect.bottom = element['rect']
                    return 0
                if slot == 5:
                    if actual[0] != 1:
                        raise RuntimeError('unexpected scope')
                    self.find_first_checked.append(handle)
                    entry = self.conditions[self._handle(actual[1])]
                    if entry['kind'] != 'name':
                            raise RuntimeError('unexpected condition')
                    actual[2]._obj.value = handle if element['name'] in entry['names'] else None
                    return 0
                if slot == 6:
                    if actual[0] != 4:
                        raise RuntimeError('unexpected scope')
                    entry = self.conditions[self._handle(actual[1])]
                    if entry['kind'] != 'control':
                        raise RuntimeError('unexpected condition')
                    self.find_all_calls.append((handle, entry['control']))
                    found = []
                    def walk(node):
                        for child in self.children.get(node, []):
                            found.append(child)
                            walk(child)
                    walk(handle)
                    items = [item for item in found if self.elements[item]['control'] == entry['control']]
                    array = self.next_array
                    self.next_array += 1
                    self.arrays[array] = items
                    actual[2]._obj.value = array
                    return 0
                if slot in (10, 23):
                    self.property_reads.append((handle, slot))
                    raise RuntimeError('element content property must not be read')
                if slot == 21:
                    self.property_reads.append((handle, 21))
                    actual[0]._obj.value = element['control']
                    return 0
                raise RuntimeError(f'unexpected element slot {slot}')
            raise RuntimeError(f'unknown interface {handle} slot {slot}')
        return invoke


class HoverTests(unittest.TestCase):
    def setUp(self):
        self.service = hover.Hover(Mock())
        launch = patch.object(hover.threading, 'Thread')
        self.thread = launch.start()
        self.addCleanup(launch.stop)

    def test_test_process_and_missing_samples_do_not_start_windows(self):
        self.assertIsNone(hover.installed_hover(Path(mcp.__file__)))
        for sample in ({}, dict(SAMPLE, speed_tps=None), dict(SAMPLE, sample_id=0)):
            self.assertIsNone(self.service.publish('test', sample))
        self.thread.assert_not_called()

    def test_bounded_session_cache_and_sample_replacement(self):
        marker = self.service.publish('test', dict(SAMPLE, unrelated='private'))
        self.assertRegex(marker, '^[a-f0-9]{8}$')
        self.assertNotIn('private', str(self.service.snapshot()))
        self.assertEqual(marker, self.service.publish('test', SAMPLE))
        second = self.service.publish('second', SAMPLE)
        self.assertNotEqual(marker, second)
        updated = self.service.publish('test', dict(SAMPLE, sample_id=126))
        self.assertNotIn(marker, self.service.snapshot())
        self.assertIn(updated, self.service.snapshot())
        self.assertIsNone(self.service.publish('test', SAMPLE))
        for index in range(12):
            self.service.publish(str(index), SAMPLE)
        self.assertEqual(len(self.service.snapshot()), 8)
        self.assertNotIn(second, self.service.snapshot())
        self.thread.assert_called_once()
        self.thread.return_value.start.assert_called_once()
        self.service.close()
        self.assertIsNone(self.service.publish('test', SAMPLE))

    def test_mcp_marker_only_for_supported_local_scopes_and_failures_are_isolated(self):
        def call(scope, service):
            request = {'jsonrpc': '2.0', 'method': 'tools/call', 'id': 1, 'params': {
                'name': 'usage_summary', 'arguments': {'scope': scope, 'session_id': 'test'}}}
            with patch.object(mcp, 'usage_summary', return_value={'ok': True, 'data': dict(SAMPLE)}):
                return json.loads(mcp.dispatch(request, service)['result']['content'][0]['text'])['data']
        self.assertEqual(call('speed', None), SAMPLE)
        self.assertEqual(call('session', self.service), SAMPLE)
        self.assertEqual(call('speed', self.service)['hover_id'], call('dashboard', self.service)['hover_id'])
        self.service.publish = Mock(side_effect=OSError)
        self.assertEqual(call('speed', self.service), SAMPLE)

    def test_speed_hover_cost_and_peak_require_preferences_and_matching_turns(self):
        sample = dict(SAMPLE, performance=dict(SAMPLE['performance'], cost_usd=0, cost_est_usd=0.05, other='private'),
                      turn=dict(turn_id='a', peak_tps=456), turn_id='a', sample_turn_id='a')
        def capture(scope='dashboard', **options):
            response = dict(ok=True, observed_at_ms=SAMPLE['sample_at_ms'], data=sample)
            with patch.object(mcp, 'usage_summary', return_value=response):
                value = mcp._tool_call('usage_summary', dict(scope=scope, session_id='a', **options), self.service)
            return self.service.snapshot()[value['data']['hover_id']]
        visible = capture(show_cost=True, currency='CNY', exchange_rate=7.2)
        self.assertEqual(visible['exchange_rate'], 7.2)
        self.assertEqual(visible['performance']['cost_usd'], 0)
        self.assertEqual(visible['turn_peak_tps'], 456)
        self.assertNotIn('private', str(visible))
        self.assertNotIn('turn_id', str(visible))
        sample['sample_turn_id'] = 'b'
        for hidden in [capture(show_cost=False), capture('speed')]:
            self.assertNotIn('cost_', str(hidden))
            self.assertNotIn('turn_peak_tps', hidden)

    def test_speed_turn_timers_are_defensive_and_explicitly_linked(self):
        source = dict(assistant_rows=3, samples=1, output_tokens=20, decode_ms=500,
                      decode_samples=3, total_decode_ms=700, request_ms=950, request_samples=2,
                      thinking_duration_ms=0, thinking_samples=3, private='not-an-output')
        for reported, outer, nested, keep in [('t','t','t',True), ('T','t','t',False),
                ('t','T','t',False), ('t','t','T',False), ('','','',False)]:
            value = dict(SAMPLE, sample_turn_id=reported, turn_id=outer, turn=dict(turn_id=nested, timing=source))
            marker = self.service.publish('test', value)
            sample = self.service.snapshot()[marker]
            self.assertEqual('turn_timing' in sample, keep)
            self.assertNotIn('not-an-output', repr(sample))
            self.assertNotIn('turn_id', repr(sample))
            if keep:
                timing = sample['turn_timing']
                self.assertEqual((timing['average_tps'], timing['total_decode_ms'], timing['thinking_duration_ms']), (40,700,0))
        for invalid in [dict(samples=4), dict(assistant_rows=True), dict(total_decode_ms=499), dict(decode_ms=0),
                        dict(request_ms=None), dict(thinking_duration_ms=-1), dict(thinking_duration_ms=float('inf'))]:
            self.assertIsNone(hover._turn_timing({**source, **invalid}))

    def test_new_tool_fields_are_bounded_and_reject_payloads(self):
        group = dict(name='Edit', calls=4, timed=3, errors=1, denied=0, milliseconds=14)
        self.assertTrue(mcp._valid_metrics({'tools': dict(total=4, errors=1, groups=[group])}))
        for bad in (None, [group] * 6, [dict(group, input='sensitive')], [dict(group, name='bad\nname')],
                    [dict(group, calls=True)], [dict(group, errors=5)], [dict(group, timed=5)]):
            self.assertFalse(mcp._valid_metrics({'tools': dict(total=4, groups=bad)}))

    def test_all_and_system_only_publish_for_current_dashboard(self):
        data = dict(all_projects=dict(rows=1, total_tokens=40, cost_est_usd=.012, private='ignored'),
                    resources=dict(cpu_percent=0, memory_percent=25, private='ignored'))
        marker = self.service.publish_metrics('test', 'dashboard', data, 1000)
        with patch.object(hover.time, 'time_ns', return_value=1200 * 1000000):
            samples = self.service.snapshot()
            self.assertEqual(samples[marker + ':all']['cost_est_usd'], .012)
            self.assertEqual(samples[marker + ':system']['cpu_percent'], 0)
            labels = dict(hover._labels(samples))
            self.assertEqual(labels['All projects · Usage bar #' + marker + '+'], (marker + ':all', 'en', True))
            self.assertEqual(labels['系统状态 · 用量状态栏 #' + marker], (marker + ':system', 'zh', False))
            self.assertNotIn('private', str(samples))
        with patch.object(hover.time, 'time_ns', return_value=31100 * 1000000):
            self.assertEqual(self.service.snapshot(), {})

    def test_project_disk_fields_are_whitelisted_and_range_checked(self):
        observed = hover.time.time_ns() // 1000000
        resources = dict(local=True, sampled_at_ms=observed, cpu_percent=10, disk_percent=50,
                         project_disk_percent=60, project_disk_free_bytes=40, project_disk_total_bytes=100,
                         workspace_drive='D:', path='PRIVATE-PATH', private='ignored')
        with patch.object(hover.time, 'time_ns', return_value=(observed + 1000) * 1000000):
            marker = self.service.publish_metrics('test', 'resources', dict(resources=resources), observed)
            card = self.service.snapshot()[marker + ':system']
            self.assertEqual((card['project_disk_percent'], card['project_disk_free_bytes'],
                              card['project_disk_total_bytes']), (60, 40, 100))
            self.assertNotIn('PRIVATE', str(card))
            self.assertNotIn('workspace_drive', card)
            self.assertNotIn('D:', str(card))
            for field, bad in (('project_disk_percent', 101), ('project_disk_percent', -1),
                               ('project_disk_percent', True), ('project_disk_percent', float('nan')),
                               ('project_disk_free_bytes', 1.5), ('project_disk_free_bytes', -1),
                               ('project_disk_free_bytes', True), ('project_disk_total_bytes', 2**53),
                               ('project_disk_total_bytes', '100')):
                marker = self.service.publish_metrics('test', 'resources',
                                                      dict(resources=dict(resources, **{field: bad})), observed)
                card = self.service.snapshot()[marker + ':system']
                self.assertNotIn(field, card, (field, bad))
            marker = self.service.publish_metrics('zero', 'resources', dict(resources=dict(
                resources, project_disk_percent=0, project_disk_free_bytes=0)), observed)
            card = self.service.snapshot()[marker + ':system']
            self.assertEqual((card['project_disk_percent'], card['project_disk_free_bytes']), (0, 0))
            self.assertIsNone(self.service.publish_metrics('only', 'resources',
                                                           dict(resources={'local': True, 'project_disk_percent': 50}), observed))

    def test_gpu_percent_is_whitelisted_and_range_checked(self):
        observed = hover.time.time_ns() // 1000000
        resources = dict(local=True, sampled_at_ms=observed, cpu_percent=10, gpu_percent=12.3,
                         workspace_drive='D:', path='PRIVATE-PATH', private='ignored')
        with patch.object(hover.time, 'time_ns', return_value=(observed + 1000) * 1000000):
            marker = self.service.publish_metrics('gpu', 'resources', dict(resources=resources), observed)
            card = self.service.snapshot()[marker + ':system']
            self.assertEqual(card['gpu_percent'], 12.3)
            self.assertNotIn('PRIVATE', str(card))
            self.assertNotIn('workspace_drive', card)
            for bad in (101, -1, True, False, '12', float('nan'), float('inf'), 2**53, [1]):
                marker = self.service.publish_metrics('gpu', 'resources',
                                                      dict(resources=dict(resources, gpu_percent=bad)), observed)
                self.assertNotIn('gpu_percent', self.service.snapshot()[marker + ':system'], bad)
            marker = self.service.publish_metrics('gpu-zero', 'resources',
                                                  dict(resources=dict(resources, gpu_percent=0)), observed)
            self.assertEqual(self.service.snapshot()[marker + ':system']['gpu_percent'], 0)
            marker = self.service.publish_metrics('gpu-float', 'resources',
                                                  dict(resources=dict(resources, cpu_percent=10, gpu_percent=0.4)), observed)
            self.assertEqual(self.service.snapshot()[marker + ':system']['gpu_percent'], 0.4)

    def test_extra_disk_volumes_whitelist_bounds_cache_and_private_fields(self):
        observed = hover.time.time_ns() // 1000000
        valid = dict(used_percent=40, free_bytes=60, total_bytes=100)
        zero = dict(used_percent=0, free_bytes=0, total_bytes=1)
        resources = dict(local=True, sampled_at_ms=observed, cpu_percent=10,
                         extra_disk_volumes=[
                             valid, dict(valid, drive='D:'), dict(valid, name='Data'),
                             dict(valid, path='D:\\PRIVATE'), dict(valid, extra='PRIVATE'),
                             dict(valid, used_percent=True), dict(valid, used_percent=float('nan')),
                             dict(valid, used_percent=10**400), dict(valid, used_percent=-(10**400)),
                             dict(valid, used_percent=101), dict(valid, used_percent=-1),
                             dict(valid, free_bytes=-1), dict(valid, free_bytes=1.5),
                             dict(valid, free_bytes=101), dict(valid, free_bytes=10, total_bytes=0),
                             dict(valid, free_bytes=10, total_bytes=2**53),
                             dict(valid, free_bytes=10, total_bytes='100'),
                             dict(valid, used_percent=None), [valid], None, 'D:', zero])
        with patch.object(hover.time, 'time_ns', return_value=(observed + 1000) * 1000000):
            marker = self.service.publish_metrics('extras', 'resources', dict(resources=resources), observed)
            card = self.service.snapshot()[marker + ':system']
            self.assertEqual(card['extra_disk_volumes'], [valid, zero])
            self.assertNotIn('PRIVATE', str(self.service.snapshot()))
            self.assertNotIn('D:', str(self.service.snapshot()))
            self.assertNotIn('Data', str(self.service.snapshot()))
            self.assertNotIn('workspace_drive', card)
            many = [dict(used_percent=i, free_bytes=100 - i, total_bytes=100) for i in range(8)]
            marker = self.service.publish_metrics('many', 'resources',
                                                  dict(resources=dict(resources, extra_disk_volumes=many)), observed)
            card = self.service.snapshot()[marker + ':system']
            self.assertEqual(len(card['extra_disk_volumes']), 6)
            self.assertEqual(card['extra_disk_volumes'][0], dict(used_percent=0, free_bytes=100, total_bytes=100))
            self.assertEqual(card['extra_disk_volumes'][-1], dict(used_percent=5, free_bytes=95, total_bytes=100))
            marker = self.service.publish_metrics('only-extra', 'resources',
                                                  dict(resources={'local': True, 'extra_disk_volumes': [valid]}), observed)
            card = self.service.snapshot()[marker + ':system']
            self.assertEqual(card['extra_disk_volumes'], [valid])
            huge = dict(valid, used_percent=10**400)
            self.assertIsNone(self.service.publish_metrics('huge-only', 'resources',
                                                           dict(resources={'local': True, 'extra_disk_volumes': [huge]}), observed))
            marker = self.service.publish_metrics('huge-with-cpu', 'resources',
                                                  dict(resources=dict(local=True, cpu_percent=10, extra_disk_volumes=[huge])),
                                                  observed)
            self.assertNotIn('extra_disk_volumes', self.service.snapshot()[marker + ':system'])
            for bad in ('D:', {'used_percent': 40, 'free_bytes': 60, 'total_bytes': 100}, None, [], 4):
                marker = self.service.publish_metrics('bad-only', 'resources',
                                                      dict(resources={'local': True, 'extra_disk_volumes': bad}), observed)
                self.assertIsNone(marker)
        marker = self.service.publish_metrics('legacy', 'resources',
                                              dict(resources=dict(local=True, cpu_percent=10)), observed)
        with patch.object(hover.time, 'time_ns', return_value=(observed + 1000) * 1000000):
            self.assertNotIn('extra_disk_volumes', self.service.snapshot()[marker + ':system'])

    def test_local_dashboard_settings_keep_dated_cards_until_local_midnight(self):
        start = datetime(2026, 12, 16, 23, 58)
        stamp = int(start.timestamp() * 1000)
        stat = dict(rows=1, total_tokens=40, cost_usd=1, cost_est_usd=0.75)
        response = dict(ok=True, observed_at_ms=stamp, data=dict(today=stat, session=stat, project=None,
                                                               resources=dict(cpu_percent=0)))
        def invoke(session, **options):
            with patch.object(mcp, 'usage_summary', return_value=response) as query:
                result = mcp._tool_call('usage_summary', dict(scope='dashboard', session_id=session, **options), self.service)
                query.assert_called_once_with('dashboard', session, hover_models={}, hover_speed={})
            return result['data']['metric_hover_id']
        hidden = invoke('a', show_cost=False, currency='USD', exchange_rate=None)
        shown = invoke('b', show_cost=True, currency='CNY', exchange_rate=7.25)
        with patch.object(hover.time, 'time_ns', return_value=(stamp + 60000) * 1000000) as now:
            cards = self.service.snapshot()
            self.assertNotIn('cost_usd', cards[hidden + ':today'])
            self.assertNotIn('cost_est_usd', cards[hidden + ':session'])
            self.assertNotIn(hidden + ':project', cards)
            self.assertEqual(cards[shown + ':today']['cost_usd'], 1)
            self.assertEqual(cards[shown + ':today']['exchange_rate'], 7.25)
            self.assertEqual(cards[shown + ':system']['observed_at_ms'], stamp)
            now.return_value = int((start + timedelta(minutes=2)).timestamp()) * 1000000000
            self.assertEqual(self.service.snapshot(), {})

    def test_model_mix_and_rank_use_a_small_allowlist_without_prices_or_payloads(self):
        row = dict(model='lab/模型', rows=1, total_tokens=25, average_tps=9, raw='never-publish', cost_usd=3)
        stat = dict(rows=4, total_tokens=100, models=[row] * 4, model_count=4, rank=2, project_count=10)
        dashboard = dict(project=stat, today=stat, session=stat, turn=stat, show_cost=False)
        stamp = int(datetime(2026, 12, 16, 16).timestamp() * 1000)
        marker = self.service.publish_metrics('a', 'dashboard', dashboard, stamp)
        with patch.object(hover.time, 'time_ns', return_value=stamp * 1000000):
            for key in ('turn', 'session', 'today', 'project'):
                card = self.service.snapshot()[marker + ':' + key]
                self.assertEqual(len(card['models']), 3)
                self.assertEqual(card['models'][0], dict(model='lab/模型', rows=1, total_tokens=25, average_tps=9))
                self.assertNotIn('never-publish', str(card))
                self.assertEqual((card['rank'], card['project_count'], card['model_count']), (2, 10, 4))

    def test_local_display_options_and_insights_privacy_flag(self):
        for extra in [dict(show_cost='false'), dict(currency='other'), dict(exchange_rate=-2),
                      dict(exchange_rate=True), dict(exchange_rate=float('inf'))]:
            with self.assertRaises(ValueError):
                mcp._tool_call('usage_summary', dict(scope='dashboard', session_id='test', **extra), None)
        for extra in [dict(show_cost='false'), dict(currency='USD'), dict(exchange_rate=7.2)]:
            with self.assertRaises(ValueError):
                mcp._tool_call('usage_summary', dict(scope='insights', session_id='test', **extra), None)
        with patch.object(mcp, '_with_hover') as invoke:
            for flag in (True, False):
                args = dict(scope='insights', session_id='test', show_cost=flag)
                mcp._tool_call('usage_summary', args, None)
                invoke.assert_called_with(None, 'insights', 'test', args)
        for scope in ('speed', 'git', 'quota', 'today', 'session'):
            with self.assertRaises(ValueError):
                mcp._tool_call('usage_summary', dict(scope=scope, session_id='test', show_cost=True), None)

    def test_dpi_and_local_hit_testing_without_tree_walk(self):
        desktop = Mock()
        desktop.inside.return_value = True
        samples = {'abcdef12': {'metric': 'speed'},
                   'ab12cd34:session': {'metric': 'session'},
                   'ab12cd34:context': {'metric': 'context'}}
        base_icons = [
            ((393, 755, 406, 767), ('abcdef12', 'zh', True)),
            ((462, 755, 475, 767), ('ab12cd34:session', 'en', False)),
            ((534, 755, 547, 767), ('ab12cd34:context', 'zh', False)),
        ]
        base_texts = [
            (409, 753, 430, 769), (433, 753, 447, 769),
            (478, 753, 520, 769), (524, 753, 527, 769),
            (550, 753, 607, 769),
        ]
        base_unions = [(393, 753, 447, 769), (462, 753, 520, 769), (534, 753, 607, 769)]
        for scale in (1, 1.25, 1.5, 2):
            def scaled(rect):
                return tuple(round(value * scale) for value in rect)
            icons = [(scaled(rect), hit) for rect, hit in base_icons]
            texts = [scaled(rect) for rect in base_texts]
            pad = round(3 * scale)
            areas = []
            for left, top, right, bottom in base_unions:
                l, t, r, b = scaled((left, top, right, bottom))
                areas.append((l - pad, t - pad, r + pad, b + pad))
            speed_hit = ('abcdef12', 'zh', areas[0])
            session_hit = ('ab12cd34:session', 'en', areas[1])
            context_hit = ('ab12cd34:context', 'zh', areas[2])

            def element(client, pid, point, dpi, markers):
                self.assertEqual(dpi, scale)
                for rect, icon in icons:
                    if hover._contains(point, rect) and icon[0] in markers:
                        return rect, icon
                for rect in texts:
                    if hover._contains(point, rect):
                        return rect, None
                return None

            with patch.object(hover, '_element_at', side_effect=element) as probe:
                icon_rect = icons[0][0]
                value_rect = texts[0]
                suffix_rect = texts[1]
                for point in [
                    ((icon_rect[0] + icon_rect[2]) // 2, (icon_rect[1] + icon_rect[3]) // 2),
                    ((value_rect[0] + value_rect[2]) // 2, (value_rect[1] + value_rect[3]) // 2),
                    ((suffix_rect[0] + suffix_rect[2]) // 2, (suffix_rect[1] + suffix_rect[3]) // 2),
                    (icon_rect[2] + max(1, round(1 * scale)), (icon_rect[1] + icon_rect[3]) // 2),
                    (areas[0][0], (icon_rect[1] + icon_rect[3]) // 2),
                    (areas[0][2] - 1, (icon_rect[1] + icon_rect[3]) // 2),
                    ((icon_rect[0] + suffix_rect[2]) // 2, areas[0][1]),
                    ((icon_rect[0] + suffix_rect[2]) // 2, areas[0][3] - 1),
                    (areas[0][0], areas[0][1]),
                ]:
                    self.assertEqual(hover.locate(desktop, None, 42, 7, point, scale, samples),
                                     speed_hit, (scale, point))
                for point in [
                    ((icons[1][0][0] + icons[1][0][2]) // 2, (icons[1][0][1] + icons[1][0][3]) // 2),
                    ((texts[2][0] + texts[2][2]) // 2, (texts[2][1] + texts[2][3]) // 2),
                    (areas[1][0], areas[1][1]),
                ]:
                    self.assertEqual(hover.locate(desktop, None, 42, 7, point, scale, samples),
                                     session_hit, (scale, point))
                self.assertEqual(hover.locate(desktop, None, 42, 7,
                                 (areas[2][2] - 1, (icons[2][0][1] + icons[2][0][3]) // 2), scale, samples),
                                 context_hit)
                gap_x = (areas[0][2] + areas[1][0]) // 2
                for point in [
                    (gap_x, (icon_rect[1] + icon_rect[3]) // 2),
                    ((texts[3][0] + texts[3][2]) // 2, (texts[3][1] + texts[3][3]) // 2),
                    (areas[1][2] + 1, (icon_rect[1] + icon_rect[3]) // 2),
                    ((areas[0][0] + areas[0][2]) // 2, areas[0][1] - 1),
                ]:
                    self.assertIsNone(hover.locate(desktop, None, 42, 7, point, scale, samples),
                                      (scale, point))
                shown_point = (areas[0][2] - 1, (icon_rect[1] + icon_rect[3]) // 2)
                self.assertTrue(hover._contains(hover._anchor_point(areas[0], scale), icon_rect))
                self.assertEqual(hover.locate(desktop, None, 42, 7, shown_point, scale, samples, speed_hit),
                                 speed_hit)
                self.assertIsNone(hover.locate(desktop, None, 42, 7,
                                               (areas[1][2] + 1, shown_point[1]), scale, samples, speed_hit))
                self.assertIsNone(hover.locate(desktop, None, 42, 7,
                                               (shown_point[0], shown_point[1]), scale,
                                               {'deadbeef': dict(SAMPLE)}))
                desktop.inside.return_value = False
                probe.reset_mock()
                self.assertIsNone(hover.locate(desktop, None, 42, 7, shown_point, scale, samples))
                probe.assert_not_called()
                desktop.inside.return_value = True

    def test_bounded_tree_fallback_uses_full_item_geometry_without_reading_text_names(self):
        uia = FakeUia()
        root = uia.add_root(42, 7)
        marker = '31a8f1d2'
        icons = {}
        def add_icon(parent, name, rect, pid=None):
            handle = uia.add(parent, 50006, rect, name, pid=pid)
            icons[handle] = name
            return handle
        add_icon(root, '生成速度 · 用量状态栏 #' + marker, (393, 755, 406, 767))
        add_icon(root, '会话 · 用量状态栏 #' + marker, (462, 755, 475, 767))
        add_icon(root, '上下文 · 用量状态栏 #' + marker, (534, 755, 547, 767))
        add_icon(root, '缓存读 · 用量状态栏 #' + marker, (621, 755, 634, 767))
        add_icon(root, '全部项目 · 用量状态栏 #' + marker, (725, 755, 738, 767))
        add_icon(root, '系统状态 · 用量状态栏 #' + marker, (797, 755, 810, 767))
        add_icon(root, '无关图片', (300, 755, 313, 767))
        add_icon(root, '系统状态 · 用量状态栏 #deadbeef', (797, 700, 810, 712))
        text_handles = []
        for rect in [(409, 753, 430, 769), (433, 753, 447, 769), (478, 753, 520, 769),
                     (524, 753, 527, 769), (550, 753, 607, 769), (637, 753, 711, 769),
                     (741, 753, 783, 769), (813, 753, 1012, 769), (316, 753, 350, 769),
                     (813, 698, 900, 714)]:
            text_handles.append(uia.add(root, 50020, rect, 'SECRET-TEXT'))
        uia.add(root, 50000, (451, 753, 457, 769), 'PRIVATE BUTTON')
        other_root = uia.add_root(99, 8)
        add_icon(other_root, '生成速度 · 用量状态栏 #' + marker, (393, 755, 406, 767), pid=8)
        uia.add(other_root, 50020, (409, 753, 430, 769), 'SECRET-TEXT', pid=8)
        samples = {marker: {'metric': 'speed'}}
        for metric in ('session', 'context', 'cache', 'all', 'system'):
            samples[marker + ':' + metric] = {'metric': metric}
        desktop = Mock()
        desktop.inside.return_value = True
        expected = {
            (420, 760): (marker, 'zh', (390, 750, 450, 772)),
            (440, 760): (marker, 'zh', (390, 750, 450, 772)),
            (390, 750): (marker, 'zh', (390, 750, 450, 772)),
            (485, 760): (marker + ':session', 'zh', (459, 750, 523, 772)),
            (580, 760): (marker + ':context', 'zh', (531, 750, 610, 772)),
            (650, 760): (marker + ':cache', 'zh', (618, 750, 714, 772)),
            (760, 760): (marker + ':all', 'zh', (722, 750, 786, 772)),
            (900, 760): (marker + ':system', 'zh', (794, 750, 1015, 772)),
        }
        with patch.object(hover, '_method', uia.method),                 patch.object(hover, 'name_condition', uia.name_condition),                 patch.object(hover, '_element_at', return_value=None):
            for point, hit in expected.items():
                self.assertEqual(hover.locate(desktop, uia.client, 42, 7, point, 1, samples), hit, point)
            for point in [(454, 754), (454, 760), (525, 760), (330, 760), (820, 706)]:
                self.assertIsNone(hover.locate(desktop, uia.client, 42, 7, point, 1, samples), point)
            self.assertIsNone(hover.locate(desktop, uia.client, 99, 7, (420, 760), 1, samples))
            self.assertIsNone(hover.locate(desktop, uia.client, 42, 8, (420, 760), 1, samples))
            self.assertIsNone(hover.locate(desktop, uia.client, 42, 7, (420, 760), 1,
                                            {'deadbeef': {'metric': 'speed'}}))
            self.assertFalse(any(slot in (10, 23) for _, slot in uia.property_reads))
            self.assertTrue(all(slot == 43 for handle, slot in uia.property_reads if handle in text_handles))
            self.assertTrue(uia.find_first_checked)
            self.assertTrue(all(uia.elements[handle]['control'] == 50006
                                for handle in uia.find_first_checked))
            self.assertFalse(set(uia.find_first_checked) & set(text_handles))
            self.assertIn(50006, [control for _, control in uia.find_all_calls])
            self.assertIn(50020, [control for _, control in uia.find_all_calls])
            for slot in (6, 23):
                uia.fail_slots = {slot}
                self.assertIsNone(hover.locate(desktop, uia.client, 42, 7, (420, 760), 1, samples))
            uia.fail_slots = set()

    def test_tree_fallback_streams_past_many_unrelated_text_and_images(self):
        uia = FakeUia()
        root = uia.add_root(42, 7)
        marker = '31a8f1d2'
        bulk_texts = []
        bulk_icons = []
        for index in range(1100):
            bulk_texts.append(uia.add(root, 50020, (10 + index % 40 * 30, 60 + index % 20 * 8,
                                                   80 + index % 40 * 30, 76 + index % 20 * 8), 'BULK-TEXT'))
            bulk_icons.append(uia.add(root, 50006, (10 + index % 40 * 30, 90 + index % 20 * 8,
                                                    22 + index % 40 * 30, 102 + index % 20 * 8), 'BULK-ICON'))
        speed_icon = uia.add(root, 50006, (393, 755, 406, 767), '生成速度 · 用量状态栏 #' + marker)
        uia.add(root, 50020, (409, 753, 430, 769), 'SECRET-TEXT')
        uia.add(root, 50020, (433, 753, 447, 769), 'SECRET-TEXT')
        context_icon = uia.add(root, 50006, (534, 755, 547, 767), '上下文 · 用量状态栏 #' + marker)
        uia.add(root, 50020, (550, 753, 607, 769), 'SECRET-TEXT')
        system_icon = uia.add(root, 50006, (797, 755, 810, 767), '系统状态 · 用量状态栏 #' + marker)
        uia.add(root, 50020, (813, 753, 1012, 769), 'SECRET-TEXT')
        samples = {marker: {'metric': 'speed'}, marker + ':context': {'metric': 'context'},
                   marker + ':system': {'metric': 'system'}}
        desktop = Mock()
        desktop.inside.return_value = True
        expected = {
            (440, 760): (marker, 'zh', (390, 750, 450, 772)),
            (580, 760): (marker + ':context', 'zh', (531, 750, 610, 772)),
            (900, 760): (marker + ':system', 'zh', (794, 750, 1015, 772)),
        }
        with patch.object(hover, '_method', uia.method),                 patch.object(hover, 'name_condition', uia.name_condition),                 patch.object(hover, '_element_at', return_value=None):
            for point, hit in expected.items():
                self.assertEqual(hover.locate(desktop, uia.client, 42, 7, point, 1, samples), hit, point)
            self.assertFalse(any(slot in (10, 23) for _, slot in uia.property_reads))
            self.assertTrue(uia.find_first_checked)
            self.assertFalse(set(uia.find_first_checked) & set(bulk_icons + bulk_texts))
            self.assertTrue(set(uia.find_first_checked) <= {speed_icon, context_icon, system_icon})
            self.assertTrue(all(handle in uia.released for handle in uia.elements))

    def test_fast_path_uses_whole_item_without_invoking_tree_fallback(self):
        uia = FakeUia()
        root = uia.add_root(42, 7)
        marker = '31a8f1d2'
        icon = uia.add(root, 50006, (393, 755, 406, 767), '生成速度 · 用量状态栏 #' + marker)
        uia.add(root, 50020, (409, 753, 430, 769), 'SECRET-TEXT')
        uia.add(root, 50020, (433, 753, 447, 769), 'SECRET-TEXT')
        elements = [((393, 755, 406, 767), (marker, 'zh', True)), ((409, 753, 430, 769), None),
                    ((433, 753, 447, 769), None)]
        samples = {marker: {'metric': 'speed'}}
        desktop = Mock()
        desktop.inside.return_value = True
        def element(client, pid, point, scale, markers):
            for rect, icon_hit in elements:
                if hover._contains(point, rect) and (not icon_hit or icon_hit[0] in markers):
                    return rect, icon_hit
            return None
        expected = (marker, 'zh', (390, 750, 450, 772))
        with patch.object(hover, '_method', uia.method),                 patch.object(hover, 'name_condition', uia.name_condition),                 patch.object(hover, '_element_at', side_effect=element),                 patch.object(hover, '_tree_locate') as tree:
            for point in [(400, 760), (420, 760), (440, 760), (408, 760), (390, 750), (449, 760)]:
                self.assertEqual(hover.locate(desktop, uia.client, 42, 7, point, 1, samples), expected, point)
            tree.assert_not_called()
            self.assertEqual(uia.find_all_calls, [])
            self.assertTrue(hover._contains(hover._anchor_point(expected[2], 1), (393, 755, 406, 767)))

    def _row_fixture(self):
        uia = FakeUia()
        root = uia.add_root(42, 7)
        row = uia.add(root, 50026, (700, 744, 1300, 798), '插件状态')
        marker = '31a8f1d2'
        handles = {}
        handles['row'] = row
        handles['speed_icon'] = uia.add(row, 50006, (785, 761, 798, 773), '生成速度 · 用量状态栏 #' + marker)
        handles['speed_text'] = uia.add(row, 50020, (801, 759, 822, 775), 'SECRET-TEXT')
        handles['speed_suffix'] = uia.add(row, 50020, (825, 759, 840, 775), 'SECRET-TEXT')
        handles['session_icon'] = uia.add(row, 50006, (856, 761, 869, 773), '会话 · 用量状态栏 #' + marker)
        handles['session_text'] = uia.add(row, 50020, (872, 759, 914, 775), 'SECRET-TEXT')
        handles['context_icon'] = uia.add(row, 50006, (930, 761, 943, 773), '上下文 · 用量状态栏 #' + marker)
        handles['context_text'] = uia.add(row, 50020, (946, 759, 1003, 775), 'SECRET-TEXT')
        samples = {marker: {'metric': 'speed'}, marker + ':session': {'metric': 'session'},
                   marker + ':context': {'metric': 'context'}}
        expected = {
            'speed': ('31a8f1d2', 'zh', (782, 756, 843, 778)),
            'session': ('31a8f1d2:session', 'zh', (853, 756, 917, 778)),
            'context': ('31a8f1d2:context', 'zh', (927, 756, 1006, 778)),
        }
        return uia, root, handles, samples, expected

    def test_container_hit_test_resolves_text_padding_and_gaps_through_row_container(self):
        uia, root, handles, samples, expected = self._row_fixture()
        row = handles['row']
        points = {
            (811, 767): handles['speed_text'], (893, 767): handles['session_text'],
            (974, 767): handles['context_text'],
            (791, 767): row, (799, 767): row, (811, 756): row,
            (848, 767): row, (720, 767): row, (500, 300): None,
        }
        uia.point_elements = lambda x, y: points.get((x, y))
        desktop = Mock()
        desktop.inside.return_value = True
        with patch.object(hover, '_method', uia.method), \
                patch.object(hover, 'name_condition', uia.name_condition), \
                patch.object(hover, '_element_at', return_value=None) as direct:
            for point, hit in [((811, 767), expected['speed']), ((791, 767), expected['speed']),
                               ((799, 767), expected['speed']), ((811, 756), expected['speed']),
                               ((893, 767), expected['session']), ((974, 767), expected['context'])]:
                self.assertEqual(hover.locate(desktop, uia.client, 42, 7, point, 1, samples,
                                              None, tree=False, shifts=False), hit, point)
            for point in [(848, 767), (720, 767), (500, 300)]:
                self.assertIsNone(hover.locate(desktop, uia.client, 42, 7, point, 1, samples,
                                               None, tree=False, shifts=False), point)
            self.assertEqual(direct.call_count, 9)
            self.assertTrue(uia.find_all_calls)
            self.assertTrue(all(root == row for root, _ in uia.find_all_calls))
            self.assertFalse(any(slot in (10, 23) for _, slot in uia.property_reads))
            self.assertTrue(uia.find_first_checked)
            self.assertTrue(all(uia.elements[handle]['control'] == 50006
                                for handle in uia.find_first_checked))
            self.assertIn(uia.walker, uia.released)
            for name in ('speed_text', 'speed_suffix', 'session_text', 'context_text'):
                self.assertIn(handles[name], uia.released)
            desktop.inside.return_value = False
            uia.point_calls = 0
            self.assertIsNone(hover.locate(desktop, uia.client, 42, 7, (811, 767), 1, samples,
                                           None, tree=False, shifts=False))
            self.assertEqual(uia.point_calls, 0)

    def test_container_hit_test_recovers_when_left_walk_probe_fails(self):
        uia, root, handles, samples, expected = self._row_fixture()
        points = {(811, 767): handles['speed_text'], (893, 767): handles['session_text']}
        uia.point_elements = lambda x, y: points.get((x, y))
        desktop = Mock()
        desktop.inside.return_value = True
        def direct(client, pid, point, scale, markers):
            if hover._contains(point, (801, 759, 822, 775)):
                return (801, 759, 822, 775), None
            return None
        with patch.object(hover, '_method', uia.method), \
                patch.object(hover, 'name_condition', uia.name_condition), \
                patch.object(hover, '_element_at', side_effect=direct), \
                patch.object(hover, '_tree_locate') as tree:
            self.assertEqual(hover.locate(desktop, uia.client, 42, 7, (811, 767), 1, samples,
                                          None, tree=False, shifts=False), expected['speed'])
            self.assertEqual(hover.locate(desktop, uia.client, 42, 7, (893, 767), 1, samples,
                                          None, tree=False, shifts=False), expected['session'])
            tree.assert_not_called()

    def test_container_hit_test_rejects_foreign_leaf_and_oversized_group(self):
        uia = FakeUia()
        root = uia.add_root(42, 7)
        marker = '31a8f1d2'
        huge = uia.add(root, 50026, (0, 0, 1500, 1000), 'Document')
        uia.add(huge, 50006, (785, 761, 798, 773), '生成速度 · 用量状态栏 #' + marker)
        uia.add(huge, 50020, (801, 759, 822, 775), 'SECRET-TEXT')
        chat = uia.add(huge, 50020, (900, 300, 1000, 316), 'SECRET-TEXT')
        pane = uia.add(root, 50033, (0, 0, 1500, 1000), 'Pane')
        leaf = uia.add(pane, 50020, (409, 753, 430, 769), 'SECRET-TEXT')
        wide = uia.add(pane, 50020, (600, 753, 1200, 769), 'SECRET-TEXT')
        row = uia.add(root, 50026, (700, 744, 1300, 798), '插件状态')
        empty_group = uia.add(root, 50026, (200, 750, 260, 770), 'Group')
        note = uia.add(empty_group, 50020, (210, 752, 250, 768), 'SECRET-TEXT')
        samples = {marker: {'metric': 'speed'}}
        def at(x, y):
            if (x, y) == (420, 761):
                return leaf
            if (x, y) == (950, 308):
                return chat
            if (x, y) == (900, 760):
                return wide
            if (x, y) == (230, 760):
                return note
            if (x, y) == (720, 767):
                return row
            return huge
        uia.point_elements = at
        desktop = Mock()
        desktop.inside.return_value = True
        with patch.object(hover, '_method', uia.method), \
                patch.object(hover, 'name_condition', uia.name_condition), \
                patch.object(hover, '_element_at', return_value=None):
            for point in [(420, 760), (420, 761), (950, 308), (900, 760)]:
                self.assertIsNone(hover.locate(desktop, uia.client, 42, 7, point, 1, samples,
                                               None, tree=False, shifts=False), point)
                self.assertEqual(uia.find_all_calls, [], point)
            for point in [(230, 760), (720, 767)]:
                self.assertIsNone(hover.locate(desktop, uia.client, 42, 7, point, 1, samples,
                                               None, tree=False, shifts=False), point)
                self.assertEqual([control for _, control in uia.find_all_calls], [50006], point)
                uia.find_all_calls.clear()

    def test_padded_item_anchor_stays_in_icon_at_each_dpi_and_revalidates(self):
        samples = {'abcdef12': {'metric': 'speed'}}
        for scale in (1, 1.25, 1.5, 2):
            def scaled(rect):
                return tuple(round(value * scale) for value in rect)
            icon = scaled((393, 755, 406, 767))
            value = scaled((409, 753, 430, 769))
            suffix = scaled((433, 753, 447, 769))
            pad = round(3 * scale)
            union = (icon[0], min(icon[1], value[1], suffix[1]), suffix[2], max(icon[3], value[3], suffix[3]))
            area = (union[0] - pad, union[1] - pad, union[2] + pad, union[3] + pad)
            hit = ('abcdef12', 'zh', area)
            anchor = hover._anchor_point(area, scale)
            self.assertTrue(hover._contains(anchor, icon), (scale, anchor, icon))
            elements = [(icon, ('abcdef12', 'zh', True)), (value, None), (suffix, None)]
            def element(client, pid, point, dpi, markers):
                self.assertEqual(dpi, scale)
                for rect, hit_value in elements:
                    if hover._contains(point, rect):
                        return rect, hit_value
                return None
            desktop = Mock()
            desktop.inside.return_value = True
            with patch.object(hover, '_element_at', side_effect=element):
                self.assertEqual(hover.locate(desktop, None, 42, 7, (area[2] - 1, anchor[1]),
                                              scale, samples, hit), hit)

    def test_cursor_guard_rect_covers_text_area_only_and_skips_narrow_items(self):
        hit = ('abcdef12', 'zh', (220, 704, 350, 722), 240)
        for scale in (1, 1.25, 1.5, 2):
            guard = hover._cursor_guard_rect(hit, scale)
            self.assertEqual(guard, (220 + round(18 * scale), 704,
                                     350 - round(3 * scale), 722))
        self.assertIsNone(hover._cursor_guard_rect(('abcdef12', 'zh', (10, 10, 16, 20), 0), 1))

    def test_shown_marker_fast_path_requires_same_icon_marker_and_delay(self):
        samples = {'abcdef12': {'metric': 'speed'}}
        icon = (220, 755, 233, 767)
        area = (217, 752, 353, 770)
        hit = ('abcdef12', 'zh', area, 240)
        point = (226, 761)
        desktop = Mock()
        desktop.inside.return_value = True
        current = [None]
        def element(client, pid, position, scale, markers):
            return (icon, current[0]) if hover._contains(position, icon) else None
        with patch.object(hover, '_element_at', side_effect=element):
            current[0] = ('abcdef12', 'zh', True, 240)
            self.assertEqual(hover.locate(desktop, None, 42, 7, point, 1, samples, hit), hit)
            current[0] = ('other', 'zh', True, 240)
            self.assertIsNone(hover.locate(desktop, None, 42, 7, point, 1, samples, hit))
            current[0] = ('abcdef12', 'zh', True, 240)
            self.assertIsNone(hover.locate(desktop, None, 42, 7, point, 1, samples,
                                           ('abcdef12', 'zh', area, 999)))

    def test_cursor_guard_window_tracks_topmost_visibility_and_hover_root(self):
        desktop = hover.Desktop.__new__(hover.Desktop)
        desktop.user = Mock()
        desktop.user.SetWindowPos.return_value = 1
        desktop.cursor_window = 77
        desktop.cursor_class = 'MiniMaxCursor_test'
        desktop.cursor_visible = False
        desktop.cursor_rect = None
        desktop.show_cursor_guard((10, 20, 110, 40))
        args = desktop.user.SetWindowPos.call_args.args
        self.assertEqual(args[0], 77)
        self.assertIsInstance(args[1], ct.c_void_p)
        self.assertEqual(args[1].value, ct.c_void_p(-1).value)
        self.assertEqual(args[2:], (10, 20, 100, 20, 0x10 | 0x40))
        self.assertTrue(desktop.cursor_visible)
        self.assertEqual(desktop.cursor_rect, (10, 20, 100, 20))
        desktop.user.SetWindowPos.reset_mock()
        desktop.show_cursor_guard((10, 20, 110, 40))
        desktop.user.SetWindowPos.assert_not_called()
        desktop.user.GetForegroundWindow.return_value = 42
        desktop.user.WindowFromPoint.return_value = 88
        desktop.user.GetAncestor.return_value = 77
        self.assertTrue(desktop.inside(42, (12, 24)))
        desktop.cursor_window = None
        self.assertFalse(desktop.inside(42, (12, 24)))
        desktop.cursor_window = 77
        desktop.hide_cursor_guard()
        desktop.user.ShowWindow.assert_called_once_with(77, 0)
        desktop.hide_cursor_guard()
        desktop.user.ShowWindow.assert_called_once_with(77, 0)
        self.assertFalse(desktop.cursor_visible)

    def test_padded_item_region_holds_card_until_pointer_moves_out(self):
        marker = self.service.publish('test', SAMPLE)
        hit = (marker, 'zh', (217, 701, 353, 725), 240)
        points = iter([(228, 708), (229, 709), (230, 709), (300, 712), (345, 712), (218, 702), (360, 712)])
        current = {}
        def wait(_):
            try:
                current['point'] = next(points)
                return False
            except StopIteration:
                return True
        desktop = Mock()
        desktop.foreground.side_effect = lambda: (42, 7, current['point'], 1)
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = wait
        self.service.stop.is_set.return_value = False
        with patch.object(hover.time, 'monotonic', side_effect=[0, .13, .26, .34, .42, .51, .60]),                 patch.object(hover, 'locate', return_value=hit) as locate:
            self.service._watch(desktop, None)
        desktop.show.assert_called_once()
        self.assertGreaterEqual(desktop.hide.call_count, 2)
        self.assertTrue(locate.call_count >= 2)
        calls = [call[0] for call in desktop.method_calls]
        self.assertIn('hide', calls)
        self.assertEqual(calls[-1], 'hide_cursor_guard')

    def test_overlapping_padded_regions_prefer_nearest_item_center(self):
        left = ('left', 'zh', (0, 0, 20, 20))
        right = ('right', 'zh', (10, 0, 30, 20))
        self.assertEqual(min((left, right), key=lambda item: hover._hit_rank(item, (18, 10)))[0], 'right')
        self.assertEqual(min((left, right), key=lambda item: hover._hit_rank(item, (4, 10)))[0], 'left')

    def test_system_warning_uses_local_bar_classification_and_keeps_sample_private(self):
        key = 'aa00ccff:system'
        sample = {'metric': 'system', 'cpu_percent': 84}
        labels = dict(hover._labels({key: sample}))
        for delay in (100, 240, 500, 800, 1000, 1500, 2000):
            marker = 'System · Usage bar #aa00ccff' + ('' if delay == 500 else f'@{delay}')
            for suffix, level in (('!w', 'warning'), ('!c', 'critical'), ('', 'ok')):
                anchor = labels[marker + suffix]
                hit = (anchor[0], anchor[1], (0, 0, 50, 10), *anchor[3:])
                self.assertEqual(hover._marked_card(sample, hit).get('severity', 'ok'), level)
                self.assertEqual(hit[3] if len(hit) >= 4 else 500, delay)
        self.assertNotIn('severity', sample)

    def test_project_volume_marker_alert_keeps_volume_data(self):
        key = 'aa00ccff:system'
        sample = {'metric': 'system', 'disk_percent': 50, 'project_disk_percent': 90,
                  'project_disk_free_bytes': 10 * 2**30, 'project_disk_total_bytes': 100 * 2**30}
        labels = dict(hover._labels({key: sample}))
        for suffix, level in (('!w', 'warning'), ('!c', 'critical'), ('', 'ok')):
            anchor = labels['System · Usage bar #aa00ccff' + suffix]
            hit = (anchor[0], anchor[1], (0, 0, 50, 10), *anchor[3:])
            marked = hover._marked_card(sample, hit)
            self.assertEqual(marked.get('severity', 'ok'), level)
            self.assertEqual((marked['project_disk_percent'], marked['project_disk_free_bytes'],
                              marked['project_disk_total_bytes']), (90, 10 * 2**30, 100 * 2**30))
        self.assertNotIn('severity', sample)

    def test_configured_marker_delays_for_every_card_and_language(self):
        self.assertEqual(len(hover.NAMES), 13)
        for kind, names in hover.NAMES.items():
            key = 'ab1234ef' + (':' + kind if kind != 'speed' else '')
            samples = {key: {'metric': kind}}
            labels = dict(hover._labels(samples))
            for lang, label, ending in zip(('zh', 'en'), names, (' · 用量状态栏 #', ' · Usage bar #')):
                for ms in (100, 240, 500, 800, 1000, 1500, 2000):
                    tag, delay = ('', ()) if ms == 500 else (f'@{ms}', (ms,))
                    name = label + ending + 'ab1234ef' + tag
                    self.assertEqual(labels[name], (key, lang, kind == 'speed', *delay))
                    if kind in (*hover.USAGE_CARDS, 'git'):
                        self.assertEqual(labels[name + '+'], (key, lang, True, *delay))
                    with patch.object(hover, '_element_at', side_effect=[((1, 2, 13, 14), labels[name]), None, None, None]):
                        self.assertEqual(hover.locate(Mock(), None, 42, 7, (5, 6), 1, samples),
                                         (key, lang, (-2, -1, 16, 17), *delay))
                self.assertFalse(any('@off' in label for label in labels))

    def test_all_thirteen_cards_wait_for_configured_deadline_through_locate_and_render(self):
        # Exercise event timing and hit testing together without Windows UI calls.
        for kind, names in hover.NAMES.items():
            key = 'ab1234ef' + (':' + kind if kind != 'speed' else '')
            samples = {key: {'metric': kind}}
            labels = dict(hover._labels(samples))
            for lang, name, ending in zip(('zh', 'en'), names, (' · 用量状态栏 #', ' · Usage bar #')):
                for ms in (100, 240, 500, 800, 1000, 1500, 2000):
                    suffix = kind in (*hover.USAGE_CARDS, 'git')
                    tag = '' if ms == 500 else f'@{ms}'
                    icon = labels[name + ending + 'ab1234ef' + tag + ('+' if suffix else '')]
                    scale = 2 if lang == 'zh' else 1
                    bounds = [(1, 2, 13, 14), (17, 2, 50, 14)]
                    if suffix or kind == 'speed':
                        bounds.append((54, 2, 90, 14))
                    def element(client, pid, pos, dpi, data):
                        for index, rect in enumerate(bounds):
                            scaled = tuple(n * dpi for n in rect)
                            if hover._contains(pos, scaled):
                                return scaled, icon if index == 0 else None
                    desktop = Mock()
                    desktop.foreground.return_value = (42, 7, ((bounds[-1][2] - 1) * scale, 7 * scale), scale)
                    self.service.stop = Mock()
                    self.service.stop.wait.side_effect = [False] * 5 + [True]
                    self.service.stop.is_set.return_value = False
                    times = iter([0, .099, .1, .1 + ms / 1000 - .0001, .1 + ms / 1000])
                    clock = [0]
                    def tick():
                        clock[0] = next(times)
                        return clock[0]
                    def at_deadline(*args):
                        self.assertEqual(clock[0], .1 + ms / 1000, (kind, lang, ms))
                        return 'card'
                    with patch.object(hover, '_element_at', side_effect=element), \
                            patch.object(hover.time, 'monotonic', side_effect=tick), \
                            patch.object(self.service, 'snapshot', return_value=samples), \
                            patch.object(self.service, 'render', side_effect=at_deadline) as render, \
                            patch.object(self.service, '_interact', return_value=False):
                        self.service._watch(desktop, None)
                    render.assert_called_once_with(samples[key], scale, lang)
                    pad = round(3 * scale)
                    expected = (bounds[0][0] * scale - pad, bounds[0][1] * scale - pad,
                                bounds[-1][2] * scale + pad, 14 * scale + pad)
                    desktop.show.assert_called_once_with(expected, 'card', scale)

    def test_delay_elapsed_before_render_and_rechecked_on_replacement(self):
        marker = self.service.publish('test', SAMPLE)
        other = self.service.publish('replacement', SAMPLE)
        focus = (42, 7, (64, 70), 1)
        rect = (20, 60, 120, 74)
        for ms in (100, 240, 500, 800, 1000, 1500, 2000):
            hit = (marker, 'zh', rect) if ms == 500 else (marker, 'zh', rect, ms)
            deadline = .1 + ms / 1000
            for times, expected in [([0, .1, deadline - .0001], 0),
                                    ([0, .1, deadline - .0001, deadline], 1)]:
                desktop = Mock()
                desktop.foreground.return_value = focus
                self.service.stop = Mock()
                self.service.stop.is_set.return_value = False
                self.service.stop.wait.side_effect = [False] * len(times) + [True]
                with patch.object(hover, 'locate', return_value=hit), \
                        patch.object(hover.time, 'monotonic', side_effect=times):
                    self.service._watch(desktop, None)
                self.assertEqual(desktop.show.call_count, expected, (ms, times))
        first = (marker, 'zh', rect, 240)
        second = (other, 'zh', rect, 240)
        for times, locate_results, expected in [
            ([0, .1, .34, .57], [first, second], 0),
            ([0, .1, .34, .57, .58], [first, second, second], 1),
        ]:
            desktop = Mock()
            desktop.foreground.return_value = focus
            self.service.stop = Mock()
            self.service.stop.is_set.return_value = False
            self.service.stop.wait.side_effect = [False] * len(times) + [True]
            with patch.object(hover, 'locate', side_effect=locate_results), \
                    patch.object(hover.time, 'monotonic', side_effect=times):
                self.service._watch(desktop, None)
            self.assertEqual(desktop.show.call_count, expected, times)

    def test_dwell_rechecks_foreground_and_hides_on_blur(self):
        marker = self.service.publish('test', SAMPLE)
        desktop = Mock()
        current = (42, 7, (64, 70), 1)
        desktop.foreground.side_effect = [current] * 5 + [None]
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = [False] * 4 + [True]
        self.service.stop.is_set.return_value = False
        with patch.object(hover.time, 'monotonic', side_effect=[0, .1, .4, .5]), \
                patch.object(hover, 'locate', return_value=(marker, 'zh', (20, 60, 120, 74), 240)) as locate:
            self.service._watch(desktop, None)
            self.assertEqual(locate.call_count, 2)
        desktop.show.assert_called_once()
        self.assertGreaterEqual(desktop.hide.call_count, 1)
        self.assertEqual(desktop.method_calls[-1][0], 'hide_cursor_guard')

    def test_positions_on_negative_monitor_and_top_edge(self):
        work = hover.wt.RECT(-1920, 0, 0, 1040)
        self.assertEqual(hover.position((-20, 500, -6, 514), work, 548, 324, 9), (-548, 167))
        self.assertEqual(hover.position((-800, 30, -786, 44), work, 548, 324, 9), (-800, 53))

    def test_jitter_and_travel_across_speed_do_not_hide_until_exit(self):
        marker = self.service.publish('test', SAMPLE)
        desktop = Mock()
        hit = (marker, 'zh', (20, 60, 120, 74), 240)
        points = iter([(24, 66), (25, 67), (26, 66), (39, 67), (53, 68),
                       (70, 69), (91, 68), (112, 67), (121, 68)])
        current = {}
        def wait(_):
            try:
                current['point'] = next(points)
                return False
            except StopIteration:
                return True
        desktop.foreground.side_effect = lambda: (42, 7, current['point'], 1)
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = wait
        self.service.stop.is_set.return_value = False
        with patch.object(hover.time, 'monotonic', side_effect=[0, .1, .2, .34, .42, .51, .59, .7, .9]), \
                patch.object(hover, 'locate', return_value=hit) as locate:
            self.service._watch(desktop, None)
        self.assertEqual(locate.call_count, 3)
        self.assertEqual(locate.call_args.args[-1], hit)
        desktop.show.assert_called_once()
        calls = [call[0] for call in desktop.method_calls]
        self.assertEqual(calls[calls.index('show') + 1:].count('hide'), 1)
        self.assertEqual(calls[-1], 'hide_cursor_guard')

    def test_jitter_inside_item_keeps_dwell_and_repeats_cycles(self):
        marker = self.service.publish('test', SAMPLE)
        hit = (marker, 'zh', (20, 60, 120, 74), 200)
        a, b, outside = (40, 66), (44, 65), (130, 70)
        steps = [(0, a), (.1, b), (.2, a), (.25, b), (.3, a), (.4, b), (.5, a), (.55, b),
                 (.65, outside), (.75, outside), (.85, a), (.95, b), (1.05, a), (1.15, b),
                 (1.25, a), (1.35, b), (1.45, a), (1.55, b), (1.65, outside), (1.75, outside),
                 (1.85, a), (1.95, b), (2.05, a), (2.15, b), (2.25, a), (2.35, b),
                 (2.45, a), (2.55, outside)]
        state = {'index': 0, 'time': 0, 'point': steps[0][1]}
        def wait(_):
            if state['index'] >= len(steps):
                return True
            state['time'], state['point'] = steps[state['index']]
            state['index'] += 1
            return False
        desktop = Mock()
        desktop.foreground.side_effect = lambda: (42, 7, state['point'], 1)
        def tick():
            return state['time']
        locate_calls = []
        def locate_fn(desktop, client, window, pid, point, scale, samples, shown=None, tree=True, shifts=True):
            locate_calls.append((state['time'], point, shown, tree, shifts))
            return hit if hover._contains(point, hit[2]) else None
        shown_at = []
        desktop.show.side_effect = lambda *args: shown_at.append(state['time']) or True
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = wait
        self.service.stop.is_set.return_value = False
        with patch.object(hover, 'locate', side_effect=locate_fn), patch.object(hover.time, 'monotonic', side_effect=tick):
            self.service._watch(desktop, None)
        self.assertEqual(len(shown_at), 3)
        for actual, expected in zip(shown_at, [.3, 1.35, 2.35]):
            self.assertAlmostEqual(actual, expected)
        self.assertEqual([round(call[0], 2) for call in locate_calls],
                         [.1, .3, .55, .75, 1.15, 1.35, 1.75, 2.15, 2.35])
        self.assertEqual([call[3:] for call in locate_calls if call[0] in (.1, 1.15, 2.15)],
                         [(False, False)] * 3)
        self.assertTrue(all(call[3] and call[4] for call in locate_calls if call[0] not in (.1, 1.15, 2.15)))
        gaps = [right[0] - left[0] for left, right in zip(locate_calls, locate_calls[1:])]
        self.assertTrue(all(gap >= .199 for gap in gaps), gaps)
        self.assertLessEqual(max(gaps), .45)
        self.assertGreaterEqual(desktop.hide.call_count, 3)
        self.assertIn('hide', [call[0] for call in desktop.method_calls])
        self.assertEqual(desktop.method_calls[-1][0], 'hide_cursor_guard')

    def test_smooth_in_item_movement_keeps_dwell_and_switching_item_resets(self):
        marker = self.service.publish('test', SAMPLE)
        first = (marker, 'zh', (20, 60, 120, 74), 200)
        second = (marker, 'zh', (130, 60, 230, 74), 200)
        steps = [(0, (40, 66)), (.1, (60, 66)), (.2, (90, 66)), (.3, (110, 66)),
                 (.4, (150, 66)), (.5, (180, 66)), (.6, (160, 66)), (.7, (200, 66))]
        state = {'index': 0, 'time': 0, 'point': steps[0][1]}
        def wait(_):
            if state['index'] >= len(steps):
                return True
            state['time'], state['point'] = steps[state['index']]
            state['index'] += 1
            return False
        desktop = Mock()
        desktop.foreground.side_effect = lambda: (42, 7, state['point'], 1)
        def locate_fn(desktop, client, window, pid, point, scale, samples, shown=None, tree=True, shifts=True):
            if hover._contains(point, first[2]):
                return first
            if hover._contains(point, second[2]):
                return second
            return None
        shown_at = []
        desktop.show.side_effect = lambda *args: shown_at.append(state['time']) or True
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = wait
        self.service.stop.is_set.return_value = False
        with patch.object(hover, 'locate', side_effect=locate_fn), patch.object(hover.time, 'monotonic', side_effect=lambda: state['time']):
            self.service._watch(desktop, None)
        self.assertEqual(len(shown_at), 2)
        self.assertAlmostEqual(shown_at[0], .3)
        self.assertAlmostEqual(shown_at[1], .7)

    def test_interactive_cards_reset_after_close_and_can_repeat(self):
        ranges = {key: dict(samples=0, average_tps=None, history=[], since_ms=None,
                            until_ms=None, partial=False) for key in hover.RANGES}
        marker = self.service.publish('test', dict(SAMPLE, speed_ranges=ranges))
        hit = (marker, 'zh', (20, 60, 120, 74), 100)
        a, b, outside = (40, 66), (44, 65), (130, 70)
        steps = [(0, a), (.1, b), (.2, a), (.3, outside), (.4, a), (.5, b)]
        state = {'index': 0, 'time': 0, 'point': steps[0][1]}
        def wait(_):
            if state['index'] >= len(steps):
                return True
            state['time'], state['point'] = steps[state['index']]
            state['index'] += 1
            return False
        desktop = Mock()
        desktop.foreground.side_effect = lambda: (42, 7, state['point'], 1)
        def locate_fn(desktop, client, window, pid, point, scale, samples, shown=None, tree=True, shifts=True):
            return hit if hover._contains(point, hit[2]) else None
        interact_at = []
        def interact(desktop, client, focus, hit_value, data):
            interact_at.append(state['time'])
            return True
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = wait
        self.service.stop.is_set.return_value = False
        with patch.object(hover, 'locate', side_effect=locate_fn), patch.object(hover.time, 'monotonic', side_effect=lambda: state['time']), patch.object(self.service, '_interact', side_effect=interact):
            self.service._watch(desktop, None)
        self.assertEqual(interact_at, [.2, .5])
        desktop.show.assert_not_called()

    def test_failed_legacy_show_does_not_mark_item_as_shown(self):
        marker = self.service.publish('test', SAMPLE)
        hit = (marker, 'zh', (20, 60, 120, 74), 100)
        point = (40, 66)
        steps = [(0, point), (.1, point), (.2, point), (1.4, point), (1.5, point)]
        state = {'index': 0, 'time': 0, 'point': point}
        def wait(_):
            if state['index'] >= len(steps):
                return True
            state['time'], state['point'] = steps[state['index']]
            state['index'] += 1
            return False
        desktop = Mock()
        desktop.foreground.side_effect = lambda: (42, 7, state['point'], 1)
        shown_at = []
        desktop.show.side_effect = lambda *args: shown_at.append(state['time']) or len(shown_at) > 1
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = wait
        self.service.stop.is_set.return_value = False
        locate_calls = []
        def locate_fn(desktop, client, window, pid, pos, scale, samples, shown=None, tree=True, shifts=True):
            locate_calls.append((state['time'], shown))
            return hit
        with patch.object(hover, 'locate', side_effect=locate_fn), patch.object(hover.time, 'monotonic', side_effect=lambda: state['time']):
            self.service._watch(desktop, None)
        self.assertEqual(len(shown_at), 2)
        self.assertAlmostEqual(shown_at[0], .2)
        self.assertAlmostEqual(shown_at[1], 1.5)
        self.assertEqual([shown for _, shown in locate_calls], [None, hit, None, hit])
        self.assertGreaterEqual(desktop.hide.call_count, 2)

    def test_continuous_movement_throttles_probes_and_static_uses_full_locate(self):
        steps = [(round(index * .1, 1), (100 + index * 10, 300)) for index in range(21)]
        stopped = steps[-1][1]
        steps += [(round((21 + index) * .1, 1), stopped) for index in range(12)]
        state = {'index': 0, 'time': 0, 'point': steps[0][1]}
        def wait(_):
            if state['index'] >= len(steps):
                return True
            state['time'], state['point'] = steps[state['index']]
            state['index'] += 1
            return False
        desktop = Mock()
        desktop.inside.return_value = True
        desktop.foreground.side_effect = lambda: (42, 7, state['point'], 1)
        probe_times = []
        def element_at(client, pid, pos, scale, markers):
            probe_times.append(state['time'])
            return None
        tree_calls = []
        def tree_locate(*args):
            tree_calls.append(state['time'])
            return None
        self.service.publish('test', SAMPLE)
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = wait
        self.service.stop.is_set.return_value = False
        with patch.object(hover, '_element_at', side_effect=element_at), patch.object(hover, '_tree_locate', side_effect=tree_locate), patch.object(hover.time, 'monotonic', side_effect=lambda: state['time']):
            self.service._watch(desktop, object())
        # Moving probes run at 0.3s, use only the direct ElementFromPoint call and never the tree.
        moving_probes = sorted({time for time in probe_times if time < 2.05})
        self.assertEqual(moving_probes, [.1, .4, .7, 1.0, 1.3, 1.6, 1.9])
        self.assertTrue(all(right - left >= .29 for left, right in zip(moving_probes, moving_probes[1:])))
        self.assertEqual(tree_calls, [2.2])
        # The stopped pointer allowed one full locate (9 probes incl. shifted targets) after ~0.1s;
        # the following idle cooldown kept the remaining polls free of UIA work.
        self.assertEqual(sum(1 for time in probe_times if time == 2.2), 9)
        self.assertEqual(sum(1 for time in probe_times if time > 2.2), 0)

    def test_window_or_marker_change_requires_fresh_dwell(self):
        marker = self.service.publish('test', SAMPLE)
        other = self.service.publish('replacement', SAMPLE)
        current = (42, 7, (64, 70), 1)
        hit = (marker, 'zh', (20, 60, 120, 74), 240)
        desktop = Mock()
        for change in [(43, 7, (64, 70), 1), (42, 8, (64, 70), 1), (42, 7, (64, 70), 2), None]:
            desktop.foreground.return_value = change
            self.assertFalse(hover._still_over(desktop, current, hit))
        desktop.foreground.return_value = current
        self.service.stop = Mock()
        self.service.stop.wait.side_effect = [False] * 6 + [True]
        self.service.stop.is_set.return_value = False
        second = (other, 'zh', hit[2], 240)
        shown_at = []
        clock = [0]
        times = iter([0, .1, .34, .58, .82, .9])
        def tick():
            clock[0] = next(times)
            return clock[0]
        def show(*args):
            shown_at.append(clock[0])
            return True
        desktop.show.side_effect = show
        with patch.object(hover.time, 'monotonic', side_effect=tick), \
                patch.object(hover, 'locate', side_effect=[hit, second, second, None]) as locate:
            self.service._watch(desktop, None)
        self.assertEqual(shown_at, [.58])
        self.assertEqual(desktop.show.call_count, 1)
        actions = [call[0] for call in desktop.method_calls if call[0] in ('show', 'hide')]
        self.assertIn('show', actions)
        self.assertEqual(actions[-1], 'hide')

    @unittest.skipUnless(sys.platform == 'win32', 'Windows only')
    def test_message_includes_private_dword_at_native_offset(self):
        wide = hover.ct.sizeof(hover.PTR) == 8
        self.assertEqual(hover.Message.lPrivate.offset, 44 if wide else 28)
        self.assertEqual(hover.ct.sizeof(hover.Message), 48 if wide else 32)

    @unittest.skipUnless(sys.platform == 'win32', 'Windows only')
    def test_offscreen_render_and_missing_fields(self):
        try:
            from minimax_hover_card import render_card
        except ImportError:
            self.skipTest('Pillow unavailable')
        for lang, scale, data in [('zh', 1.25, SAMPLE), ('en', 1, dict(SAMPLE, performance=None))]:
            width, height, pixels = render_card(data, scale, lang)
            self.assertEqual((width, height), (round(548 * scale), round(324 * scale)))
            self.assertEqual(len(pixels), width * height * 4)
            self.assertEqual(pixels[:4], bytes(4))
            self.assertIn(bytes.fromhex('ffc444ff'), pixels)
        with self.assertRaises(ValueError):
            render_card({}, 1, 'zh')

    @unittest.skipUnless(sys.platform == 'win32', 'Windows only')
    def test_com_name_filter_without_any_window_or_point_access(self):
        with hover.automation() as client:
            with hover.name_condition(client, hover.LABELS['zh'] + '1234abcd') as condition:
                self.assertTrue(condition)
                pointers = (hover.PTR * 2)(condition, condition)
                with hover._result(client, 30, [hover.OUT, hover.INT], pointers, 2) as combined:
                    self.assertTrue(combined)

    def test_git_hover_only_copies_relative_name_and_bounded_visible_fields(self):
        payload = dict(branch='main', changed=1, repos=[dict(name='app', ok=True, branch='main', changed=1,
                       worktree=False, path='private', stderr='private'), dict(name='#2', ok=False, error='private')])
        with patch.object(hover.time, 'time_ns', return_value=1000 * 1000000):
            key = self.service.publish_metrics('session', 'git', payload, 1000)
            item = self.service.snapshot()[key + ':git']
            self.assertNotIn('private', str(item))
            self.assertEqual([entry['name'] for entry in item['repos']], ['app', '#2'])
        with patch.object(hover.time, 'time_ns', return_value=31000 * 1000000):
            self.assertNotIn(key + ':git', self.service.snapshot())

    def test_native_snapshots_and_independent_dashboard_git_quota_expirations(self):
        start = 1234000
        data = {'turn': {'status': 'running'}, 'tools': {'total': 2, 'main': 1, 'agents': 1},
                'context': {'used': None, 'limit': 1000, 'percent': None}, 'model': {'model': 'next'},
                'session': {'input_tokens': 3}, 'cache': {'percent': 23}}
        stat = dict(rows=3, sessions=1, turns=2, first_ms=11, last_ms=200, input_tokens=5,
                    output_tokens=3, cache_read_tokens=80, cache_write_tokens=0, total_tokens=88, private='secret')
        dashboard = dict.fromkeys(('project', 'session', 'turn', 'today'), stat)
        publish = self.service.publish_metrics
        snapshot = self.service.snapshot
        with patch.object(hover.time, 'time_ns', return_value=start * 1000000) as clock:
            native = publish('one', 'hover', data, start)
            self.assertEqual(len(snapshot()), 6)
            self.assertEqual(native, publish('one', 'hover', data, start + 1))
            self.assertNotEqual(native, publish('two', 'hover', data, start + 1))
            dashboard_id = publish('one', 'dashboard', dashboard, start)
            git = publish('one', 'git', dict(branch='main', changed=4), start)
            quota = publish('one', 'quota', dict(weekly=dict(reset_ms=start + 100, used_percent=0, status=1)), start)
            self.assertEqual(len({native, dashboard_id, git, quota}), 4)
            self.assertNotIn('secret', str(snapshot()))
            self.assertEqual(snapshot()[native + ':turn']['status'], 'running')
            self.assertEqual(snapshot()[dashboard_id + ':turn']['total_tokens'], 88)
            self.assertIn(quota + ':quota', snapshot())
            self.assertIn(git + ':git', snapshot())
            names = dict(hover._labels(snapshot()))
            self.assertEqual(names['工具 · 用量状态栏 #' + native], (native + ':tools', 'zh', False))
            self.assertEqual(names['Project · Usage bar #' + dashboard_id + '+'],
                             (dashboard_id + ':project', 'en', True))
            self.assertNotIn('Tools · Usage bar #' + native + '+', names)
            self.assertNotIn('Git branch · Usage bar #' + native, names)
            clock.return_value = (start + 100) * 1000000
            self.assertNotIn(quota + ':quota', snapshot())
            self.assertIn(git + ':git', snapshot())
            clock.return_value = (start + 30000) * 1000000
            self.assertEqual(len(snapshot()), 12)
            fresh = publish('one', 'hover', {'tools': {'total': 5}}, start + 30000)
            self.assertNotEqual(fresh, native)
            self.assertNotIn(native + ':tools', snapshot())
            self.assertIsNone(publish('one', 'hover', data, start))
            self.assertEqual(len(snapshot()), 7)
        self.thread.return_value.start.assert_called_once()


class InteractiveSpeedTests(unittest.TestCase):
    def setUp(self):
        from minimax_hover_card import speed_buttons
        self.now = hover.time.time_ns() // 1000000
        self.when = self.now - 1000
        self.ranges = {key: dict(samples=3, average_tps=200, history=[260, 100, 258],
                                 since_ms=self.when, until_ms=self.now, partial=False)
                       for key in hover.RANGES}
        self.sample = dict(SAMPLE, sample_at_ms=self.when, speed_ranges=self.ranges)
        self.buttons = speed_buttons(dict(interactive=True), 1)
        self.service = hover.Hover(lambda data, scale, lang: (548, 414, b''))
        launch = patch.object(hover.threading, 'Thread')
        self.thread = launch.start()
        self.addCleanup(launch.stop)
        self.marker = self.service.publish('session', self.sample)
        self.hit = (self.marker, 'zh', (220, 704, 350, 722))
        self.focus = (42, 7, (230, 710), 1)

    @staticmethod
    def click(controls, key, up=None):
        for message, button in [(0x201, key), (0x202, up or key)]:
            x, y, right, bottom = controls.buttons[button]
            controls.input(message, ((y + bottom) // 2 << 16) + (x + right) // 2)

    def test_immutable_numeric_windows_and_local_midnight_expiration(self):
        self.ranges['today']['history'].append('private')
        self.assertNotIn('private', str(self.service.snapshot()))
        self.assertNotIn('session', str(self.service.snapshot()))
        self.assertEqual(set(self.service.snapshot()[self.marker]['speed_ranges']), set(hover.RANGES))
        for bad in [dict(history=['text']), dict(history=[1] * 33, samples=40), dict(average_tps=float('nan')),
                    dict(samples=True), dict(since_ms=self.now+2), dict(until_ms=-3)]:
            data = dict(self.ranges, today=dict(self.ranges['7d'], **bad))
            self.assertIsNone(hover._speed_ranges(data))
        self.ranges['today'] = dict(self.ranges['7d'], samples=0, average_tps=None, history=[], ignored='private')
        self.assertNotIn('private', str(hover._speed_ranges(self.ranges)))
        day = datetime.fromtimestamp(self.now / 1000).date()
        tomorrow = int(datetime.combine(day + timedelta(days=1), datetime.min.time()).timestamp())
        with patch.object(hover.time, 'time_ns', return_value=tomorrow * 1000000000 - 1):
            self.assertIn(self.marker, self.service.snapshot())
        with patch.object(hover.time, 'time_ns', return_value=tomorrow * 1000000000):
            self.assertNotIn(self.marker, self.service.snapshot())

    def test_button_gestures_pin_unpin_leave_grace_and_close(self):
        anchor = self.hit[2]
        controls = hover.SpeedControls(42, (100, 280, 648, 694), self.buttons)
        self.assertEqual(controls.update((101, 700), anchor, 0), 'keep')
        self.assertEqual(controls.update((201, 610), anchor, .30), 'keep')
        self.assertIsNone(controls.left_at)
        self.click(controls, 'today', '30d')
        self.assertEqual(controls.update((230, 710), anchor, .31), 'keep')
        self.assertEqual(controls.selected_range, 'recent')
        for key in ('today', '7d', '30d', 'recent'):
            self.click(controls, key)
            self.assertEqual(controls.update((230, 710), anchor, .32), 'redraw')
            self.assertEqual(controls.selected_range, key)
        self.click(controls, 'pin')
        self.assertEqual(controls.update((0, 0), anchor, .33), 'redraw')
        self.assertTrue(controls.pinned)
        self.assertEqual(controls.update((0, 0), anchor, 8), 'keep')
        self.click(controls, 'pin')
        self.assertEqual(controls.update((0, 0), anchor, 9), 'redraw')
        self.assertEqual(controls.update((0, 0), anchor, 9.35), 'keep')
        self.assertEqual(controls.update((0, 0), anchor, 9.37), 'close')
        self.click(controls, 'close')
        self.assertEqual(controls.update((230, 710), anchor, 10), 'close')

    def test_monitor_and_client_boundaries_never_overlap_the_anchor(self):
        for dpi in (1, 1.25, 1.5, 2):
            for rect in [(-1750, 1220, -1680, 1250), (-522, 36, -400, 72), (-640, 725, -520, 755)]:
                work = hover.wt.RECT(-1920, 0, 0, 1400)
                client = hover.wt.RECT(-1800, 20, -100, 1350)
                layout = hover.speed_layout(rect, work, client, round(548*dpi), round(414*dpi), dpi)
                if layout is None:
                    self.assertGreater(dpi, 1.5)
                    continue
                scale, x, y = layout
                right, bottom = x + round(548*scale), y + round(414*scale)
                self.assertTrue(client.left <= x < right <= client.right)
                self.assertTrue(client.top <= y < bottom <= client.bottom)
                self.assertTrue(right <= rect[0] or x >= rect[2] or bottom <= rect[1] or y >= rect[3])
        self.assertIsNone(hover.speed_layout((10, 10, 20, 30), hover.wt.RECT(0, 0, 300, 200),
                                              hover.wt.RECT(0, 0, 300, 200), 548, 414, 1))

    def test_wndproc_uses_only_own_window_no_focus_or_cross_app_events(self):
        desktop = hover.Desktop.__new__(hover.Desktop)
        desktop.user = Mock()
        desktop.user.GetForegroundWindow.return_value = 42
        desktop.popup, desktop.visible = 55, True
        desktop.controls = controls = hover.SpeedControls(42, (0,0,548,414), self.buttons)
        x, y, *_ = self.buttons['today']
        xy = (y << 16) | x
        self.assertEqual(desktop._message(55, 0x21, 0, 0), 3)
        self.assertEqual(desktop._message(55, 0x84, 0, 0), 1)
        for hwnd, foreground in [(88, 42), (55, 87)]:
            desktop.user.GetForegroundWindow.return_value = foreground
            self.assertEqual(desktop._message(hwnd, 0x84, 0, 0), -1)
            for op in (0x201, 0x202):
                desktop._message(hwnd, op, 0, xy)
            self.assertEqual(list(controls.actions), [])
        desktop.user.GetForegroundWindow.return_value = 42
        for op in (0x201, 0x202):
            desktop._message(55, op, 0, xy)
        self.assertEqual(list(controls.actions), ['today'])
        desktop.hide()
        self.assertIsNone(desktop.controls)
        desktop.user.ShowWindow.assert_called_once_with(55, 0)

    def test_pinned_popup_rechecks_same_visible_marker_with_no_queries(self):
        service = self.service
        desktop = Mock(visible=True)
        desktop.speed_layout.return_value = (1, 120, 280)
        desktop.foreground.return_value = self.focus
        displayed = []
        service.render = lambda data, scale, lang: (548, 414, (data['selected_range'], data['pinned']))
        def display(rect, card, scale, controls):
            desktop.controls = controls
            displayed.append(card[2])
            return True
        desktop.show.side_effect = display
        service.stop = Mock()
        service.stop.wait.side_effect = [False] * 6 + [True]
        service.stop.is_set.return_value = False
        def event(key):
            if key is None:
                return
            if key == 'refresh':
                new = service.publish('session', dict(self.sample, sample_id=127))
                probe.return_value = (new, 'zh', self.hit[2])
            elif key == 'switch':
                different = service.publish('other', self.sample)
                probe.return_value = (different, 'zh', self.hit[2])
            else:
                self.click(desktop.controls, key)
        actions = iter(['7d','pin','refresh','switch', None, None])
        desktop.pump.side_effect = lambda: event(next(actions))
        with patch.object(hover.time, 'monotonic', side_effect=[0, .25, .5, .75, .8, .85]), \
                patch.object(hover, 'locate', return_value=self.hit) as probe, \
                patch.object(mcp, 'usage_summary') as query:
            self.assertTrue(service._interact(desktop, None, self.focus, self.hit, service.snapshot()[self.marker]))
            self.assertEqual(displayed, [('recent', False), ('7d', False), ('7d', True), ('7d', True)])
            query.assert_not_called()
            self.assertEqual(desktop.pump.call_count, 6)

    def test_interact_tolerates_two_transient_anchor_mismatches(self):
        service = self.service
        desktop = Mock(visible=True)
        desktop.speed_layout.return_value = (1, 120, 280)
        desktop.foreground.return_value = self.focus
        desktop.in_bounds.return_value = True
        displayed = []
        service.render = lambda data, scale, lang: (548, 414, (data['selected_range'], data['pinned']))
        def display(rect, card, scale, controls):
            desktop.controls = controls
            displayed.append(card[2])
            return True
        desktop.show.side_effect = display
        service.stop = Mock()
        service.stop.wait.side_effect = [False] * 4 + [True]
        service.stop.is_set.return_value = False
        mismatch = (self.marker, 'en', self.hit[2])
        with patch.object(hover.time, 'monotonic', side_effect=[.1, .16, .22, .43]), \
                patch.object(hover, 'locate', side_effect=[mismatch, mismatch, self.hit, self.hit]) as probe:
            self.assertTrue(service._interact(desktop, None, self.focus, self.hit, service.snapshot()[self.marker]))
            self.assertEqual(probe.call_count, 4)
            self.assertEqual(displayed, [('recent', False)])
            self.assertEqual(desktop.show.call_count, 1)

    def test_foreground_and_hidden_anchor_clear_even_a_pinned_speed_card(self):
        for failure in ('blur','hidden','dpi','expired','bounds'):
            service = self.service
            desktop = Mock(visible=True)
            desktop.speed_layout.return_value = (1, 120, 280)
            desktop.foreground.side_effect = [self.focus, None if failure == 'blur' else (*self.focus[:3], 2 if failure == 'dpi' else 1)]
            desktop.in_bounds.return_value = failure != 'bounds'
            def show(rect, card, scale, controls):
                controls.pinned = True
                return True
            desktop.show.side_effect = show
            service.stop = Mock()
            service.stop.wait.side_effect = [False, True]
            service.stop.is_set.return_value = False
            clock = self.now + (86400000 if failure == 'expired' else 0)
            with patch.object(hover, 'locate', return_value=None) as probe, \
                    patch.object(hover.time, 'time_ns', return_value=clock*1000000):
                data = dict(self.sample)
                self.assertTrue(service._interact(desktop, None, self.focus, self.hit, data))
                self.assertEqual(desktop.show.call_count, 0 if failure == 'expired' else 1)
                self.assertEqual(probe.call_count, 1 if failure == 'hidden' else 0)

    @unittest.skipUnless(sys.platform == 'win32', 'Windows only')
    def test_real_hidden_own_window_registration_and_native_callback_without_showing_it(self):
        desktop = hover.Desktop()
        try:
            self.assertTrue(desktop._create(True))
            self.assertFalse(desktop.visible)
            self.assertTrue(desktop.window_class)
            self.assertEqual(desktop.proc(desktop.popup, 0x21, 0, 0), 3)
            self.assertEqual(desktop.proc(desktop.popup, 0x84, 0, 0), -1)
            self.assertTrue(desktop._create(False))
            self.assertFalse(desktop.interactive)
            self.assertTrue(desktop._create(True))
            self.assertTrue(desktop.interactive)
        finally:
            desktop.close()
        self.assertIsNone(desktop.popup)
        self.assertIsNone(desktop.window_class)


    def test_temporary_database_to_mcp_popup_and_range_switch_use_one_query(self):
        import os
        import sqlite3
        import tempfile
        from contextlib import closing
        import minimax_usage as usage
        from minimax_hover_card import render_card
        with tempfile.TemporaryDirectory() as directory:
            db = Path(directory) / 'sample.sqlite'
            with closing(sqlite3.connect(db)) as con:
                con.executescript('CREATE TABLE local_runtime_token_usage (id INTEGER PRIMARY KEY, session_id TEXT, agent_name TEXT, ts INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER);'
                                  'CREATE TABLE local_runtime_message_rows (id INTEGER PRIMARY KEY, created_at_ms INTEGER, session_id TEXT, role TEXT, data_json TEXT);')
                for index, (session, output, duration) in enumerate([('A', 5, 500), ('A', 20, 2000), ('A', 100, 500), ('B', 400, 1)], 1):
                    con.execute('INSERT INTO local_runtime_message_rows VALUES (?,?,?, ?, ?)',
                                (index, self.when, session, 'assistant', json.dumps({'text': 'private-body', 'usage': {'output_tokens': output, 'decode_duration_ms': duration}})))
                con.commit()
            original = db.read_bytes()
            with patch.dict(os.environ, {'ZUSAGE_MINIMAX_DB': str(db)}), patch.object(usage, 'query_summary', wraps=usage.query_summary) as query:
                response = mcp._tool_call('usage_summary', dict(session_id='A', scope='speed'), self.service)
                self.assertTrue(response['ok'], response)
                source = self.service.snapshot()[response['data']['hover_id']]
                self.assertNotIn('private-body', str(source))
                controls = hover.SpeedControls(1, (0, 0, 548, 414), self.buttons)
                controls.compact = True
                for index, key in enumerate(hover.RANGES):
                    self.click(controls, key)
                    controls.update((200, 200), self.hit[2], index)
                    card = controls.payload(source)
                    self.assertEqual(card['selected_range'], key)
                    if key != 'today' or datetime.fromtimestamp(self.when / 1000).date() == datetime.now().date():
                        self.assertEqual(source['speed_ranges'][key]['samples'], 3)
                        self.assertAlmostEqual(source['speed_ranges'][key]['average_tps'], 125 / 3)
                    self.assertEqual(render_card(card, 1, 'zh')[:2], (548, 414))
                self.assertEqual(query.call_count, 1)
                self.assertEqual(query.call_args.args, ('speed', 'A'))
                self.assertNotIn('hover_speed', query.call_args.kwargs)
                self.assertNotIn('speed_history', source)
            self.assertEqual(db.read_bytes(), original)


class SpeedHistoryTests(unittest.TestCase):
    def setUp(self):
        from scripts.minimax_hover_preview import history_example
        from minimax_hover_card import speed_buttons
        self.sample = history_example()
        self.buttons = speed_buttons
        self.controls = hover.CardControls(42, (0,0,920,506), {})
        self.refresh()

    def refresh(self):
        self.payload = self.controls.payload(self.sample)
        self.controls.buttons = self.buttons(self.payload, 1)
        return self.payload['speed_view']

    def press(self, key):
        self.assertIn(key, self.controls.buttons)
        InteractiveSpeedTests.click(self.controls, key)
        self.controls.update((0,0), (0,600,200,620), 1)
        return self.refresh()

    def test_timing_view_closes_on_range_change_or_lost_match_and_preserves_trend_view(self):
        from scripts.minimax_hover_preview import timing_example
        with patch('minimax_usage.open_reader') as query, patch.object(mcp, 'usage_summary') as call:
            for wide in [True, False]:
                self.sample = timing_example(wide)
                self.sample.pop('show_timing')
                self.controls = hover.CardControls(99, (0,0,920,506), {})
                def click(key):
                    payload = self.controls.payload(self.sample)
                    self.controls.buttons = self.buttons(payload, 1)
                    self.assertIn(key, self.controls.buttons)
                    InteractiveSpeedTests.click(self.controls, key)
                    self.controls.update((0,0), (0,600,200,620), 1)
                    return self.controls.payload(self.sample)
                click('pin')
                click('7d')
                opened = click('timing')
                self.assertTrue(opened['show_timing'] and opened['pinned'])
                self.assertFalse(any(key.startswith('bucket-') for key in self.buttons(opened,1)))
                restored = click('timing')
                self.assertEqual(restored['selected_range'], '7d')
                self.assertNotIn('show_timing', restored)
                click('timing')
                self.assertNotIn('show_timing', click('today'))
                click('timing')
                self.sample.pop('turn_timing')
                reset = self.controls.payload(self.sample)
                self.assertNotIn('show_timing', reset)
                self.assertNotIn('timing', self.buttons(reset,1))
            query.assert_not_called()
            call.assert_not_called()

    def test_scopes_periods_month_picker_hovers_and_model_pages_are_local(self):
        from minimax_hover_card import render_card
        with patch('minimax_usage.open_reader') as query, patch.object(mcp, 'usage_summary') as call:
            for scope in hover.SPEED_SCOPES:
                self.press('scope-' + scope)
                for period in hover.SPEED_PERIODS:
                    view = self.press(period)
                    expected = self.sample['speed_history']['scopes'][scope]['week' if period == '7d' else period]
                    self.assertEqual(view, expected)
                    self.assertEqual(sum(row['samples'] for row in view['buckets']), view['samples'])
                    self.assertEqual(sum(row['output_tokens'] for row in view['buckets']), view['output_tokens'])
                    if view['samples']:
                        self.assertAlmostEqual(view['average_tps'], 1000 * view['output_tokens'] / view['decode_ms'])
                        self.assertAlmostEqual(sum(row['share'] for row in view['models']), 1)
            view = self.press('all')
            self.assertEqual(view['buckets'][0]['label'], '0000-00')
            self.assertEqual(view['buckets'][0]['samples'], 3)
            self.press('models-next')
            self.assertEqual(self.payload['speed_page'], 1)
            self.press('models-prev')
            self.press('month')
            self.assertNotIn('month-next', self.controls.buttons)
            self.press('month-prev')
            self.assertEqual(self.payload['speed_month'], '2026-11')
            self.press('month-next')
            self.press('month-picker')
            self.assertNotIn('bucket-0', self.controls.buttons)
            self.press('pick-2025-12')
            self.assertNotIn('month-prev', self.controls.buttons)
            self.assertFalse(self.payload['speed_picker'])
            self.press('month')
            self.press('pin')
            for key in ('chart-bars', 'chart-heat'):
                self.press(key)
                for target in ('bucket-0','speed-model-0'):
                    x,y,*_ = self.controls.buttons[target]
                    self.controls.update((x,y),(0,610,20,630),2)
                    self.refresh()
                    self.assertEqual(self.payload['hot'],target)
                    self.assertTrue(self.payload['pinned'])
                    self.assertEqual(render_card(self.payload,1,'en')[:2],(920,506))
            query.assert_not_called()
            call.assert_not_called()

    def test_dashboard_only_private_history_no_hidden_cost_and_no_untrusted_fields(self):
        source = self.sample['speed_history']
        source['session_id'] = 'secret-id'
        source['scopes']['all']['all']['models'][0]['raw'] = 'secret-body'
        now = hover.time.time_ns() // 1000000
        ranges = {k:dict(samples=1,average_tps=125,history=[125],since_ms=now,until_ms=now) for k in hover.RANGES}
        def sample(scope, session, **options):
            if scope == 'dashboard':
                options['hover_speed'].update(source)
            else:
                self.assertEqual(options,{})
            return dict(SAMPLE, speed_ranges=ranges, performance=dict(SAMPLE['performance'],cost_usd=4,cost_est_usd=5))
        service = hover.Hover(Mock())
        with patch.object(hover.threading, 'Thread'), patch('minimax_usage.query_summary', side_effect=sample) as query, \
                patch.object(mcp, '_resources', return_value={}), patch.object(mcp, '_bound_root', return_value=None):
            for scope in ('dashboard','speed'):
                options = {'show_cost':False} if scope == 'dashboard' else {}
                result = mcp._tool_call('usage_summary',dict(scope=scope,session_id='A',**options),service)
                self.assertTrue(result['ok'])
                card = service.snapshot()[result['data']['hover_id']]
                self.assertEqual('speed_history' in card, scope == 'dashboard')
                self.assertNotIn('secret-', str(card))
                self.assertNotIn('cost_', str(card))
                self.assertNotIn('buckets', str(result))
                self.assertNotIn('secret-', str(result))
            self.assertEqual(query.call_count, 2)
            for key in ('hover_speed','_hover_speed','speed_history'):
                with self.assertRaises(ValueError):
                    mcp._tool_call('usage_summary', dict(scope='speed',session_id='A', **{key:source}),service)

    def test_interactive_layout_retries_normal_speed_controls_before_read_only(self):
        from minimax_hover_card import render_card
        service = hover.Hover(render_card)
        now = hover.time.time_ns() // 1000000
        ranges = {k:dict(samples=1,average_tps=125,history=[125],since_ms=now,until_ms=now) for k in hover.RANGES}
        with patch.object(hover.threading,'Thread'):
            key = service.publish('session',dict(SAMPLE, speed_ranges=ranges, _hover_speed=self.sample['speed_history']))
        service.stop = Mock()
        service.stop.is_set.return_value = False
        service.stop.wait.return_value = True
        focus = (42,7,(100,650),1)
        desktop = Mock()
        desktop.foreground.return_value = focus
        desktop.speed_layout.side_effect = [None,(1,0,100)]
        desktop.show.return_value = True
        self.assertTrue(service._interact(desktop,None,focus,(key,'zh',(50,640,150,660)),service.snapshot()[key]))
        self.assertEqual([call.args[2:4] for call in desktop.speed_layout.call_args_list],[(920,506),(548,414)])
        self.assertEqual(set(desktop.show.call_args.kwargs['controls'].buttons),set(hover.BUTTONS))


class InteractiveCardTests(unittest.TestCase):
    def setUp(self):
        from minimax_hover_card import card_buttons, PAGE_SIZE
        self.buttons = card_buttons
        self.size = PAGE_SIZE
        self.now = hover.time.time_ns() // 1000000
        self.service = hover.Hover(lambda data, scale, lang: (670, 610, b''))
        launch = patch.object(hover.threading, 'Thread')
        launch.start()
        self.addCleanup(launch.stop)
        self.rows = [dict(model=f'模型-{index:03d}', total_tokens=index, rows=41-index,
                          average_tps=1000-index if index != 28 else None,
                          input_tokens=41-index, output_tokens=0, cache_read_tokens=index,
                          cache_write_tokens=0, extra='private') for index in range(41)]
        self.table = dict(rows=self.rows, total=41, partial=False)
        self.stat = dict(rows=41, total_tokens=820, models=[{k:v for k,v in row.items() if k in ('model','total_tokens','rows','average_tps')} for row in self.rows[-3:]])
        self.data = dict(turn=self.stat, session=self.stat, today=self.stat, project=self.stat, all_projects=self.stat)

    def test_private_tables_five_scopes_in_one_dashboard_not_exposed_to_mcp(self):
        def local(scope, session, *, hover_models, hover_speed):
            self.assertEqual(hover_speed, {})
            self.assertEqual((scope, session), ('dashboard', 'local'))
            hover_models.update({name: self.table for name in hover.USAGE_CARDS})
            return self.data
        args = dict(scope='dashboard', session_id='local', show_cost=False)
        with patch('minimax_usage.query_summary', side_effect=local) as query, patch.object(mcp, '_bound_root', return_value=None), patch.object(mcp, '_resources', return_value={}):
            result = mcp._tool_call('usage_summary', args, self.service)
            self.assertTrue(result['ok'], result)
            self.assertEqual(query.call_count, 1)
            self.assertEqual(query.call_args.args, ('dashboard', 'local'))
            key = result['data']['metric_hover_id']
            response = json.dumps(result, ensure_ascii=False)
            for label in ('模型-011', 'model_table', 'hover_models', 'private'):
                self.assertNotIn(label, response)
            cards = self.service.snapshot()
            self.rows[0]['model'] = 'replacement'
            for name in hover.USAGE_CARDS:
                card = cards[key + ':' + name]
                self.assertEqual(self.service._card_session(key + ':' + name), 'local')
                self.assertEqual(len(card['model_table']['rows']), 41)
                self.assertEqual(card['model_table']['rows'][0]['model'], '模型-000')
                self.assertNotIn('private', str(card))
                self.assertNotIn('cost_usd', card)
                self.assertNotIn('cost_est_usd', card)
            self.assertIsNone(self.service._card_session(key + ':quota'))
            self.assertEqual(query.call_count, 1)
        for key in ('hover_models', '_hover_models', 'model_table'):
            with self.assertRaises(ValueError):
                mcp._tool_call('usage_summary', dict(args, **{key: self.table}), self.service)

    def test_compare_projects_switches_local_snapshot_sorts_numerically_and_keeps_hidden_costs_private(self):
        rows = [dict(self.rows[i], project_id=str(i), request_ms=i * 10 if i != 4 else None, samples=1,
                     request_samples=1, cost_usd=17, extra='private') for i in range(1, 41)]
        comparison = dict(rows=rows, total=40, partial=False)
        tables = dict(project_comparison=comparison, project=self.table, all=self.table)
        data = dict(self.data, _hover_models=tables, show_cost=False)
        with patch.object(mcp, 'usage_summary') as query:
            marker = self.service.publish_metrics('session', 'dashboard', data, self.now)
            cards = self.service.snapshot()
            for metric in hover.USAGE_CARDS:
                card = cards[marker + ':' + metric]
                if metric not in ('project', 'all'):
                    self.assertNotIn('project_comparison', card)
                    continue
                self.assertNotIn('private', str(card))
                self.assertNotIn('cost_usd', str(card))
                controls = hover.CardControls(1, (0,0,670,606), {})
                def click(action=None):
                    if action:
                        self.assertIn(action, controls.buttons)
                        InteractiveSpeedTests.click(controls, action)
                        self.assertEqual(controls.update((0,0), (0,650,200,666), 1), 'redraw')
                    payload = controls.payload(card)
                    controls.buttons = self.buttons(payload, 1)
                    return payload['model_table']['rows']
                self.assertIn('model', click()[0])
                self.assertEqual(click('compare-projects')[0]['project_id'], '40')
                self.assertNotIn('sort-cache', controls.buttons)
                self.assertEqual(click('sort-name')[1]['project_id'], '2')
                self.assertEqual(click('sort-request')[-1]['project_id'], '4')
                self.assertEqual(click('sort-request')[0]['project_id'], '1')
                click('next')
                self.assertEqual(controls.page, 1)
                self.assertIn('model', click('compare-projects')[0])
                self.assertEqual(controls.page, 0)
                self.assertNotIn('sort-request', controls.buttons)
                click('compare-projects')
                refreshed = controls.payload(dict(card, project_comparison=None))
                self.assertFalse(refreshed['comparing'])
                self.assertNotIn('compare-projects', self.buttons(refreshed, 1))
            query.assert_not_called()
        bad = [dict(project_id=x) for x in ('', '0', '012', '-4', '１', '9223372036854775808', '1.0', None)]
        self.assertEqual(hover._model_table(dict(rows=bad), projects=True)['rows'], [])

    def test_model_cost_sorts_click_selects_preview_does_not_overwrite_and_refresh_resets(self):
        rows = [dict(row, cost_usd=(i / 100 if i else None), cost_est_usd=(40-i)/100) for i,row in enumerate(self.rows)]
        tables = {key:dict(self.table, rows=rows) for key in hover.USAGE_CARDS}
        for key in hover.USAGE_CARDS:
            data = dict(self.data, _hover_models=tables, show_cost=True, currency='CNY', exchange_rate=7.25)
            marker = self.service.publish_metrics('local', 'dashboard', data, self.now)
            card = self.service.snapshot()[marker + ':' + key]
            controls = hover.CardControls(1, (0,0,670,606), {})
            def click(action=None):
                if action:
                    self.assertIn(action, controls.buttons)
                    InteractiveSpeedTests.click(controls, action)
                    self.assertEqual(controls.update((0,0), (0,650,200,666), 1), 'redraw')
                payload = controls.payload(card)
                controls.buttons = self.buttons(payload, 1)
                return payload
            self.assertEqual(click()['exchange_rate'],7.25)
            values = click('sort-actual')['model_table']['rows']
            self.assertEqual(values[0]['cost_usd'],0.4)
            self.assertIsNone(values[-1]['cost_usd'])
            values = click('sort-actual')['model_table']['rows']
            self.assertEqual(values[0]['cost_usd'],0.01)
            self.assertIsNone(values[-1]['cost_usd'])
            self.assertEqual(click('sort-cost')['model_table']['rows'][0]['cost_est_usd'],0.4)
            values = click('sort-cost')['model_table']['rows']
            self.assertEqual(values[0]['cost_est_usd'],0)
            selected = click('row-0')['selected_row']
            self.assertIs(selected, values[0])
            x,y,*_ = controls.buttons['row-1']
            controls.update((x,y),(0,650,200,666),1)
            self.assertEqual(click()['hot'], 'row-1')
            self.assertIs(click()['selected_row'],selected)
            self.assertIs(click('next')['selected_row'],selected)
            self.assertIs(click('prev')['selected_row'],selected)
            self.assertIsNone(click('row-0')['selected_row'])
            self.assertIs(click('row-1')['selected_row'],values[1])
            self.assertIs(click('sort-speed')['selected_row'],values[1])
            hidden = self.service.publish_metrics('local','dashboard',dict(data,show_cost=False), self.now)
            card = self.service.snapshot()[hidden + ':' + key]
            self.assertIsNone(click()['selected_row'])
            self.assertNotIn('cost_usd',str(card))
            self.assertNotIn('cost_est_usd',str(card))
            self.assertNotIn('sort-cost',controls.buttons)
            self.assertNotIn('sort-actual',controls.buttons)

    def test_all_model_sort_fields_sort_before_paging_and_preserve_zero(self):
        for kind in hover.USAGE_CARDS:
            controls = hover.CardControls(1, (0, 0, 670, 610), {})
            data = dict(metric=kind, total_tokens=820, model_table=hover._model_table(self.table))
            def rows():
                payload = controls.payload(data)
                controls.buttons = self.buttons(payload, 1)
                return payload['model_table']['rows']
            def click(key):
                self.assertIn(key, controls.buttons)
                InteractiveSpeedTests.click(controls, key)
                self.assertEqual(controls.update((5, 75), (0, 650, 200, 666), 1), 'redraw')
                return rows()
            self.assertEqual(rows()[0]['total_tokens'], 40)
            for page in range(1, 7):
                series = click('next')
                self.assertEqual(controls.page, page)
                self.assertEqual(series[controls.page * self.size]['total_tokens'], 40 - page*self.size)
            self.assertNotIn('next', controls.buttons)
            self.assertIn('prev', controls.buttons)
            self.assertNotIn('row-5', controls.buttons)
            self.assertEqual(click('sort-name')[0]['model'], '模型-000')
            self.assertEqual(controls.page, 0)
            self.assertNotIn('prev', controls.buttons)
            self.assertEqual(click('sort-name')[0]['model'], '模型-040')
            for field, first, last in [('calls', 0, 40), ('speed', 0, 40), ('cache', 40, 0), ('share', 40, 0), ('tokens', 40, 0)]:
                series = click('sort-' + field)
                self.assertEqual(series[0]['total_tokens'], first)
                if field == 'speed':
                    self.assertIsNone(series[-1]['average_tps'])
                series = click('sort-' + field)
                self.assertEqual(series[0]['total_tokens'], last)
                if field == 'speed':
                    self.assertIsNone(series[-1]['average_tps'])
            left, top, *_ = controls.buttons['row-2']
            self.assertEqual(controls.update((left,top), (0,650,200,666), 2), 'redraw')
            self.assertEqual(controls.payload(data)['hot'], 'row-2')
            click('next')
            small = controls.payload(dict(data,model_table=dict(rows=self.rows[:1], total=1, partial=False)))
            self.assertEqual(small['page'], 0)
            self.assertEqual(self.rows[0]['model'], '模型-000')

    def test_all_card_controls_update_only_for_same_metric_session_and_anchor(self):
        data = dict(self.data, _hover_models={key:self.table for key in hover.USAGE_CARDS},show_cost=True)
        for failure in ('different-metric','different-session','expired','moved'):
            service = self.service
            service.stop = Mock()
            service.stop.is_set.return_value = False
            service.stop.wait.side_effect = [False] * 7 + [True]
            marker = service.publish_metrics('session', 'dashboard', data, self.now) + ':today'
            rect = (80, 800, 155, 820)
            hit = (marker, 'zh', rect)
            focus = (42,7,(90,810),1)
            desktop = Mock(visible=True)
            desktop.speed_layout.return_value = (1, 70, 100)
            desktop.foreground.return_value = focus
            displayed = []
            def draw(rect, card, scale, controls):
                desktop.controls = controls
                displayed.append((controls.page, controls.pinned))
                return True
            desktop.show.side_effect = draw
            actions = iter(('pin', 'next', 'update', 'stop'))
            def event():
                action = next(actions)
                if action in ('pin','next'):
                    InteractiveSpeedTests.click(desktop.controls, action)
                elif action == 'update':
                    self.now += 1
                    key = service.publish_metrics('session', 'dashboard', data, self.now)
                    probe.return_value = (key + ':today', 'zh', rect)
                else:
                    self.now += 1
                    key = service.publish_metrics('session', 'dashboard', data, self.now)
                    if failure == 'different-session':
                        key = service.publish_metrics('elsewhere', 'dashboard', data, self.now)
                    if failure == 'expired':
                        probe.return_value = None
                    else:
                        probe.return_value = (key + (':turn' if failure == 'different-metric' else ':today'), 'zh',
                                              (70,800,155,820) if failure == 'moved' else rect)
            desktop.pump.side_effect = event
            with patch.object(hover.time, 'monotonic', side_effect=[0,.3,.6,.9]), patch.object(hover, 'locate', return_value=hit) as probe, patch.object(mcp, 'usage_summary') as query:
                self.assertTrue(service._interact(desktop, None, focus, hit, service.snapshot()[marker]))
                self.assertEqual(displayed, [(0,False),(0,True),(1,True),(1,True)])
                query.assert_not_called()

    def test_invalid_or_excess_values_are_bounded_and_missing_ranked_last(self):
        self.assertIsNone(hover._model_table({'rows': 'no'}))
        table = hover._model_table(dict(rows=self.rows*5, total=205))
        self.assertTrue(table['partial'])
        self.assertEqual(len(table['rows']),128)
        data = [dict(self.rows[0], cache_read_tokens=None), self.rows[2], self.rows[1]]
        for ascending in (True, False):
            self.assertIsNone(hover._sorted_models(data,'cache',ascending)[-1]['cache_read_tokens'])
        for duration in (0,2937,None,-1,False,1.5,2**53):
            sample = dict(SAMPLE, performance=dict(SAMPLE['performance'], thinking_duration_ms=duration))
            key = self.service.publish('session',sample)
            perf = self.service.snapshot()[key]['performance']
            if type(duration) is int and 0 <= duration < 2**53:
                self.assertEqual(perf['thinking_duration_ms'],duration)
            else:
                self.assertNotIn('thinking_duration_ms',perf)

    def test_project_comparison_names_are_cleaned_allowlisted_and_sorted(self):
        source = [
            dict(project_id='2', project_name='  Alpha  ', total_tokens=20, secret='PRIVATE'),
            dict(project_id='10', project_name='alpha', total_tokens=10),
            dict(project_id='3', project_name='C:' + chr(92) + 'work' + chr(92) + 'Beta' + chr(92), total_tokens=30),
            dict(project_id='4', project_name='.', total_tokens=40),
            dict(project_id='5', project_name='bad' + chr(1) + 'name', total_tokens=50),
            dict(project_id='6', project_name='x' * 100, total_tokens=60, cost_usd=99),
            dict(project_id='0', project_name='Invalid', total_tokens=70),
            dict(project_id='11', project_name='..', total_tokens=80),
        ]
        table = hover._model_table(dict(rows=source, total=7), projects=True)
        self.assertTrue(table['partial'])
        self.assertEqual(table['total'], 7)
        by_id = {row['project_id']: row for row in table['rows']}
        self.assertEqual(set(by_id), {'2', '3', '4', '5', '6', '10', '11'})
        self.assertEqual({key: row['project_name'] for key, row in by_id.items()}, {
            '2': 'Alpha', '10': 'alpha', '3': 'Beta', '4': None, '5': None,
            '6': 'x' * 79 + '…', '11': None})
        self.assertTrue(all(set(row) == {'project_id', 'project_name', 'total_tokens', 'rows',
                                         'input_tokens', 'output_tokens', 'cache_read_tokens',
                                         'cache_write_tokens', 'request_ms', 'samples',
                                         'request_samples', 'average_tps'} for row in table['rows']))
        self.assertNotIn('PRIVATE', str(table))
        self.assertNotIn('C:', str(table))
        ascending = [row['project_id'] for row in hover._sorted_models(table['rows'], 'name', True)]
        self.assertEqual(ascending, ['11', '4', '5', '2', '10', '3', '6'])
        descending = [row['project_id'] for row in hover._sorted_models(table['rows'], 'name', False)]
        self.assertEqual(descending, ['6', '3', '2', '10', '5', '4', '11'])
        legacy = [dict(row, project_name=None) for row in table['rows']]
        legacy_ids = [row['project_id'] for row in hover._sorted_models(legacy, 'name', True)]
        self.assertEqual(legacy_ids, sorted([row['project_id'] for row in table['rows']], key=int))
