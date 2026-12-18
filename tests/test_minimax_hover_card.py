import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


@unittest.skipUnless(sys.platform == 'win32', 'MiniMax layered windows require Windows fonts')
class HoverCardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import minimax_hover_card
        except ImportError as exc:
            raise unittest.SkipTest('Pillow unavailable') from exc
        cls.cards = minimax_hover_card

    def captions(self, metric, lang='en', **data):
        canvas = self.cards._Canvas
        with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
            self.cards.render_card(dict(metric=metric, **data), 1, lang)
        return [call.args[3] for call in text.call_args_list]

    def test_premultiplied_bgra_and_scale_for_all_metrics(self):
        for metric in ('turn', 'session', 'today', 'project', 'all', 'system', 'tools', 'git', 'quota', 'cache', 'context', 'model'):
            with self.subTest(metric=metric):
                data = dict(metric=metric)
                width, height, english = self.cards.render_card(data, 1, 'en')
                self.assertNotEqual(english, self.cards.render_card(data, 1, 'zh')[2])
                scaled_width, scaled_height, pixels = self.cards.render_card(data, 1.25, 'zh')
                self.assertEqual((scaled_width, scaled_height), (round(width * 1.25), round(height * 1.25)))
                self.assertEqual(len(pixels), scaled_width * scaled_height * 4)
                self.assertEqual(pixels[:4], bytes(4))
                self.assertIn(bytes.fromhex('292726ff'), pixels)
                for offset in range(0, scaled_width * 4, 4):
                    self.assertLessEqual(max(pixels[offset:offset + 3]), pixels[offset + 3])
        with self.assertRaises(ValueError):
            self.cards.render_card(dict(metric='other'), 1, 'en')

    def test_preview_covers_every_native_marker_once(self):
        import minimax_hover
        from scripts.minimax_hover_preview import examples, preview
        metrics = [sample['metric'] for sample in examples()]
        self.assertEqual(len(metrics), 13)
        self.assertEqual(set(metrics), set(minimax_hover.NAMES))
        for lang in ('zh', 'en'):
            sheet = preview(lang, 1)
            self.assertGreater(sheet.height, 1000)
            self.assertGreater(sheet.width, 1000)

    def test_four_scopes_separate_cache_from_output_and_reasoning(self):
        data = dict(total_tokens=240, input_tokens=100, output_tokens=40, cache_read_tokens=60,
                    cache_write_tokens=40, reasoning_tokens=15, rows=5, turns=None, sessions=2,
                    first_ms=1797407295000, last_ms=1797407296000)
        titles = set()
        for metric in ('turn', 'session', 'today', 'project'):
            captions = self.captions(metric, **data)
            titles.add(captions[0])
            for text in ('240', '100', '40', '60', 'Cache read rate  30%', 'Reasoning  15'):
                self.assertIn(text, captions)
            self.assertTrue(any('Records  5' in line and 'Turns  —' in line and 'Sessions  2' in line
                                for line in captions))
            self.assertRegex(captions[-1], r'^Recorded  .*\d:\d\d  –  \d\d:\d\d:\d\d$')
        self.assertEqual(len(titles), 4)
        entries = self.cards._tokens(data, False)
        self.assertEqual([value for value, _ in self.cards._shares(entries, 240)],
                         [100 / 240, 40 / 240, 60 / 240, 40 / 240])
        self.assertEqual(self.cards._shares(entries, 255), [])

    def test_extended_cards_show_only_measured_costs_errors_and_resources(self):
        captions = self.captions('all', cost_usd=0, cost_est_usd=0.12)
        self.assertEqual(captions[0], 'All projects')
        self.assertIn('Cost  $0', ' '.join(captions))
        self.assertIn('Estimate  $0.12', ' '.join(captions))
        captions = self.captions('turn', speed_tps=52.5, decode_ms=2000)
        self.assertIn('Turn average  52.5 token/s', ' '.join(captions))
        self.assertIn('Decode  2.00 s', ' '.join(captions))
        captions = self.captions('system', cpu_percent=0, memory_percent=45, disk_used_percent=97,
                                 memory_used_bytes=2**30, memory_total_bytes=2**31, disk_free_bytes=3 * 2**30)
        self.assertTrue({'0%', '45%', '97%', '1.0 GiB / 2.0 GiB', 'Free  3.0 GiB'} <= set(captions))
        self.assertNotIn('0%', self.captions('system', cpu_percent=-1, memory_percent=150))
        captions = self.captions('tools', total=3, errors=1, denied=1, groups=[
            dict(name='Read', calls=3, errors=1, denied=1, timed=2, milliseconds=1500)])
        self.assertTrue({'Read', '1.50 s', '3 calls · 1 errors · 1 denied'} <= set(captions))
        captions = self.captions('git', changed=4, added=3, deleted=2, ahead=0, behind=1, worktree=True)
        self.assertTrue(any('+3  −2' in text and '↑0  ↓1' in text and 'Worktree' in text for text in captions))

    def test_speed_tiers_match_original_unrounded_lookup_and_timing_has_independent_coverage(self):
        import re
        from itertools import combinations
        from scripts.minimax_hover_preview import timing_example
        original = (Path(__file__).resolve().parents[1] / 'src/overlay/02-store-bridge-and-speed-v2.js').read_text('utf8')
        entries = re.findall(r'lo: (\d+),\s+hi: (\d+),\s+cls: "[^"]+",\s+zh: "([^"]+)",\s+en: "([^"]+)"', original)
        self.assertEqual([(int(lo),int(hi),cn,en) for lo,hi,cn,en in entries], [r[:4] for r in self.cards._SPEED_TIERS])
        self.assertEqual(self.cards._tier(199.96, False)[0], 'Brisk')
        self.assertEqual(self.cards._tier(200, False)[0], 'Fast')
        self.assertEqual(self.cards._tier(0, True)[0], '—')
        for lang in ['en','zh']:
            for wide in [True,False]:
                for missing in [True, False]:
                    sample = timing_example(wide, missing)
                    sample.pop('metric')
                    words = ' '.join(self.captions('speed', lang, **sample))
                    self.assertIn('187.5 token/s', words)
                    self.assertIn('9.80 s  ·  5/5', words)
                    self.assertIn('—  ·  0/5' if missing else '14.12 s  ·  5/5', words)
                    self.assertIn('0 ms  ·  3/5' if missing else '11.31 s  ·  3/5', words)
                    self.assertNotIn('TTFT', words)
                    for scale in [.75,1.25,2]:
                        buttons = self.cards.speed_buttons(sample,scale)
                        self.assertIn('timing', buttons)
                        for (a,b,c,d),(x,y,u,v) in combinations(buttons.values(),2):
                            self.assertTrue(c<=x or a>=u or d<=y or b>=v)
                        self.assertEqual(self.cards.render_card(sample,scale,lang)[:2],
                          self.cards.render_card(dict(sample,show_timing=False),scale,lang)[:2])

    def test_speed_costs_and_turn_peak_stay_separate_from_window_average(self):
        details = dict(average_tps=30, cost_usd=0, cost_est_usd=.25, history=[80, 40])
        words = ' '.join(self.captions('speed', speed_tps=40, turn_peak_tps=50, performance=details, exchange_rate=7))
        self.assertIn('Turn peak  50.0 token/s', words)
        self.assertIn('Recent avg  30.0 token/s', words)
        self.assertIn('Recorded  ¥0', words)
        self.assertIn('Estimate  ¥1.75', words)
        self.assertNotIn('TTFT', words)

    def test_history_calendar_and_bars_are_bilingual_dpi_safe_and_keep_missing_gaps(self):
        from itertools import combinations
        from scripts.minimax_hover_preview import history_example
        for lang in ('zh','en'):
            for period, chart, hot in [('month','heat','bucket-30'), ('all','bars','bucket-0'), ('7d','bars','speed-model-0')]:
                sample = history_example('all',period,chart,hot)
                sample.pop('metric')
                labels = self.captions('speed', lang, **sample)
                if period == 'month':
                    self.assertIn(sample['speed_month'], labels)
                    self.assertFalse(any('▾' in word for word in labels))
                if period == 'all':
                    self.assertIn('早于 2025-12' if lang == 'zh' else 'Before 2025-12', labels)
                if period == 'month':
                    self.assertTrue(any('— token/s' in label for label in labels))
                for scale in (.75,1.25,2):
                    w,h,pixels = self.cards.render_card(sample,scale,lang)
                    buttons = self.cards.card_buttons(sample,scale)
                    self.assertEqual((w,h),(round(920*scale),round(506*scale)))
                    self.assertEqual(len(pixels),w*h*4)
                    for x,y,r,b in buttons.values():
                        self.assertTrue(0 <= x < r <= w and 0 <= y < b <= h)
                    for (x,y,r,b),(left,top,right,bottom) in combinations(buttons.values(),2):
                        self.assertTrue(r <= left or right <= x or b <= top or bottom <= y)
        sample = history_example('project')
        sample.pop('metric')
        sample['speed_view'] = None
        labels = self.captions('speed','en',**sample)
        self.assertIn('Current project unavailable',labels)
        self.assertNotIn('bucket-0', self.cards.speed_buttons(sample,1))

    def test_speed_button_geometry_follows_interactive_pixels_and_dpi(self):
        from itertools import combinations
        from scripts.minimax_hover_preview import speed_example
        data = speed_example()
        expected = {'recent', 'today', '7d', '30d', 'pin', 'close'}
        original = self.cards.speed_buttons(data, 1)
        self.assertEqual(set(original), expected)
        for scale in (0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 3, 4, 5):
            with self.subTest(scale=scale):
                ratio = max(0.75, min(4, scale))
                width, height, pixels = self.cards.render_card(data, scale, 'en')
                self.assertEqual((width, height), (round(548 * ratio), round(414 * ratio)))
                self.assertEqual(len(pixels), width * height * 4)
                buttons = self.cards.speed_buttons(data, scale)
                self.assertEqual(set(buttons), expected)
                for name, (left, top, right, bottom) in buttons.items():
                    self.assertEqual(buttons[name], tuple(round(n * ratio) for n in original[name]))
                    self.assertTrue(0 < left < right < width and 0 < top < bottom < height)
                    self.assertGreaterEqual(right - left, 50)
                    self.assertGreaterEqual(bottom - top, 22)
                    offset = ((top + bottom) // 2 * width + (left + right) // 2) * 4
                    self.assertEqual(pixels[offset + 3], 255)
                for (x, y, r, b), (left, top, right, bottom) in combinations(buttons.values(), 2):
                    self.assertTrue(r < left or x > right or b < top or y > bottom)
        original.clear()
        self.assertEqual(set(self.cards.speed_buttons(data, 1)), expected)

    def test_interactive_card_and_native_controller_share_physical_client_coordinates(self):
        import minimax_hover
        from scripts.minimax_hover_preview import speed_example
        data = speed_example()
        self.assertEqual(minimax_hover._speed_ranges(data['speed_ranges']), data['speed_ranges'])
        for scale in (0.75, 1.25, 2):
            width, height, _ = self.cards.render_card(data, scale, 'en')
            bounds = (-100, 300, width - 100, height + 300)
            buttons = self.cards.speed_buttons(data, scale)
            controller = minimax_hover.SpeedControls('synthetic', bounds, buttons)
            for index, key in enumerate(('today', '7d', '30d', 'recent', 'pin', 'pin', 'close')):
                left, top, right, bottom = buttons[key]
                x, y = (left + right) // 2, (top + bottom) // 2
                self.assertEqual(controller.button_at((x, y)), key)
                self.assertIsNone(controller.button_at((right + 1, y)))
                controller.input(0x201, (y << 16) + x)
                controller.input(0x202, (y << 16) + x)
                action = controller.update((x + bounds[0], y + bounds[1]), (0, 0, 1, 1), index)
                self.assertEqual(action, 'close' if key == 'close' else 'redraw')
                if key == 'close':
                    continue
                payload = controller.payload(data)
                self.assertEqual(payload['hot'], key)
                self.assertEqual(payload['pinned'], index == 4)
                self.assertEqual(payload['selected_range'], 'recent' if key == 'pin' else key)
                self.assertEqual(self.cards.speed_buttons(payload, scale), buttons)
                self.assertEqual(self.cards.render_card(payload, scale, 'zh')[:2], (width, height))

    def test_speed_controls_are_opt_in_and_do_not_change_other_cards(self):
        from scripts.minimax_hover_preview import speed_example
        data = speed_example('7d', pinned=True, hot='pin')
        data['performance'].pop('thinking_duration_ms', None)  # Legacy payloads have no separate thinking timer.
        static = dict(data, interactive=False)
        width, height, pixels = self.cards.render_card(static, 1, 'zh')
        self.assertEqual((width, height), (548, 350))
        for flag in (False, 1, 'yes', None):
            sample = dict(data, interactive=flag)
            self.assertEqual(self.cards.speed_buttons(sample, 1), {})
            self.assertEqual(self.cards.render_card(sample, 1, 'zh')[2], pixels)
        self.assertEqual(self.cards.render_card(dict(speed_tps=20), 1, 'en')[:2], (548, 324))
        self.assertEqual(self.cards.speed_buttons(dict(data, metric='today'), 1), {})
        for name in ('system', 'git', 'session'):
            basic = dict(metric=name)
            self.assertEqual(self.cards.render_card(basic, 1, 'zh'),
                             self.cards.render_card(dict(basic, interactive=False, pinned=True, hot='close'), 1, 'zh'))

    def test_speed_controls_highlight_inside_each_hit_target_without_resizing(self):
        from scripts.minimax_hover_preview import speed_example
        from PIL import Image, ImageChops
        data = speed_example()
        for scale in (1, 1.25, 2):
            width, height, pixels = self.cards.render_card(data, scale, 'zh')
            base = Image.frombytes('RGBA', (width, height), pixels).convert('RGB')
            buttons = self.cards.speed_buttons(data, scale)
            for name, rect in buttons.items():
                with self.subTest(scale=scale, hot=name):
                    current = dict(data, hot=name)
                    self.assertEqual(self.cards.speed_buttons(current, scale), buttons)
                    w, h, new_pixels = self.cards.render_card(current, scale, 'zh')
                    self.assertEqual((w, h), (width, height))
                    hover = Image.frombytes('RGBA', (w, h), new_pixels).convert('RGB')
                    diff = ImageChops.difference(hover, base)
                    self.assertIsNotNone(diff.crop(rect).getbbox())
                    for other, other_rect in buttons.items():
                        if other != name:
                            self.assertIsNone(diff.crop(other_rect).getbbox())
            for name in ('recent', 'today', '7d', '30d'):
                current = dict(data, selected_range=name, pinned=True, performance={})
                self.assertEqual(self.cards.speed_buttons(current, scale), buttons)
                self.assertEqual(self.cards.render_card(current, scale, 'en')[:2], (width, height))

    def test_speed_ranges_use_actual_bounds_and_weighted_average_in_both_languages(self):
        from scripts.minimax_hover_preview import speed_example, speed_preview
        for lang, controls, avg, partial, missing, unpin in [
                ('en', ['Recent', 'Today', '7 days', '30 days', 'Pin', 'Close'],
                 'Weighted avg  ', 'Partial data', 'No measured trend in this range', 'Unpin'),
                ('zh', ['最近', '今天', '7天', '30天', '固定', '关闭'],
                 '加权均速  ', '数据已截断', '此范围暂无有效趋势数据', '取消固定')]:
            data = speed_example('30d')
            data.pop('metric')
            entry = data['speed_ranges']['30d']
            captions = self.captions('speed', lang, **data)
            self.assertTrue(set(controls) <= set(captions))
            self.assertIn(avg + '98.1 token/s', captions)
            self.assertIn(partial, captions)
            self.assertIn(self.cards._time(entry['since_ms']) + '  –  ' + self.cards._time(entry['until_ms']), captions)
            self.assertTrue(any('1,425' in phrase and '32' in phrase for phrase in captions))
            self.assertTrue(any('199.8 token/s' in phrase and '$0.036' in phrase for phrase in captions))
            self.assertIn('180.0', captions)
            data.update(pinned=True, selected_range='today')
            captions = self.captions('speed', lang, **data)
            self.assertIn(unpin, captions)
            self.assertIn(missing, captions)
            self.assertIn(avg + '—', captions)
            self.assertNotIn(partial, captions)
            self.assertNotIn(avg + '98.1 token/s', captions)
            self.assertEqual(speed_preview(lang, 1).size, (1144, 876))

    def test_speed_range_partial_and_missing_results_never_reuse_another_range(self):
        from scripts.minimax_hover_preview import speed_example
        sample = speed_example('7d')
        sample.pop('metric')
        for ranges in (None, {}, {'7d': None}, {'7d': dict(samples=0, average_tps=45, history=[30])},
                       {'7d': dict(samples=True, average_tps=True, history=['secret'])}):
            captions = self.captions('speed', **dict(sample, speed_ranges=ranges))
            self.assertIn('Weighted avg  —', captions)
            self.assertIn('No measured trend in this range', captions)
            self.assertNotIn('secret', str(captions))
        sample['speed_ranges']['7d'] = dict(samples=52, average_tps=42.5, history=[999] + list(range(1, 33)),
                                            since_ms=None, until_ms=sample['sample_at_ms'], partial=True)
        captions = self.captions('speed', **sample)
        self.assertIn('Partial data', captions)
        self.assertIn('Weighted avg  42.5 token/s', captions)
        self.assertIn('32.0', captions)
        self.assertNotIn('999.0', captions)
        self.assertIn('Through  ' + self.cards._time(sample['sample_at_ms']), captions)
        self.assertIn('1.0', captions)
        sample['selected_range'] = 'other'
        self.assertIn('Weighted avg  169.0 token/s', self.captions('speed', **sample))

    def test_all_interactive_headers_share_dpi_scaled_buttons_and_preserve_static_mode(self):
        import minimax_hover
        from scripts.minimax_hover_preview import interactive_examples, interactive_preview
        samples = list(interactive_examples())
        self.assertEqual(len(samples), 13)
        self.assertEqual({item['metric'] for item in samples}, set(minimax_hover.NAMES))
        for item in samples:
            metric = item['metric']
            static = dict(item, interactive=False)
            self.assertEqual(self.cards.card_buttons(static, 1), {})
            self.assertEqual(self.cards.card_buttons(dict(item, interactive=1), 1), {})
            for scale in (.75, 1.25, 2):
                with self.subTest(metric=metric, scale=scale):
                    buttons = self.cards.card_buttons(item, scale)
                    logical = self.cards.card_buttons(item, 1)
                    self.assertEqual(buttons, {k: tuple(round(v * scale) for v in rect) for k, rect in logical.items()})
                    self.assertTrue({'pin', 'close'} <= buttons.keys())
                    if metric == 'speed':
                        self.assertEqual(buttons, self.cards.speed_buttons(item, scale))
                    width, height, pixels = self.cards.render_card(item, scale, 'zh')
                    for key, (x1, y1, x2, y2) in buttons.items():
                        self.assertTrue(0 < x1 < x2 < width and 0 < y1 < y2 < height, key)
                        self.assertGreaterEqual(y2-y1, 18, key)
                        self.assertEqual(pixels[4 * (((y1+y2)//2)*width + (x1+x2)//2) + 3], 255)
                    for key, (x, y, r, b) in buttons.items():
                        for other, (x2, y2, r2, b2) in buttons.items():
                            self.assertTrue(key == other or r <= x2 or x >= r2 or b <= y2 or y >= b2)
                    alternate = dict(item, pinned=not item.get('pinned'), hot='close', ascending=True)
                    self.assertEqual(self.cards.render_card(alternate, scale, 'en')[:2], (width, height))
                    self.assertEqual(self.cards.card_buttons(alternate, scale), buttons)
        for lang in ('zh', 'en'):
            sheet = interactive_preview(lang, 1)
            self.assertGreater(sheet.width, 1300)
            self.assertGreater(sheet.height, 2000)

    def test_model_table_page_boundaries_and_hot_rows_use_scope_totals(self):
        from scripts.minimax_hover_preview import interactive_examples
        self.assertEqual(self.cards.PAGE_SIZE, 6)
        sample = next(item for item in interactive_examples() if item['metric'] == 'session')
        sample.pop('metric')
        sample['total_tokens'] = 1000
        row = dict(total_tokens=120, rows=5, average_tps=49.2, input_tokens=40, output_tokens=20,
                   cache_read_tokens=30, cache_write_tokens=30)
        rows = [dict(row, model='sample-' + str(i)) for i in range(14)]
        long_name = '长模型名称' * 50 + 'TAIL'
        rows[6]['model'] = long_name
        sample.update(model_table=dict(rows=rows, total=70, partial=True), page=1, hot='row-0', sort_by='cache', ascending=True)
        for metric in ('turn', 'session', 'today', 'project', 'all'):
            with self.subTest(metric=metric):
                payload = dict(sample, metric=metric)
                keys = set(self.cards.card_buttons(payload, 1.25))
                expected = {'pin', 'close', 'prev', 'next'} | {f'row-{i}' for i in range(6)}
                expected |= {f'sort-{field}' for field in ('name', 'tokens', 'calls', 'speed', 'cache', 'share')}
                self.assertEqual(keys, expected)
                captions = self.captions(metric, **sample)
                self.assertIn('Model usage  7–12 / 70', captions)
                self.assertIn('Partial · 14 loaded', captions)
                self.assertIn('Cache ↑', captions)
                self.assertIn('30%', captions)
                self.assertIn('12%', captions)
                self.assertIn('49.2', captions)
                self.assertIn('sample-11', captions)
                self.assertNotIn('sample-12', captions)
                self.assertNotIn('sample-5', captions)
                self.assertIn(long_name, ''.join(captions[captions.index('sample-11'):]))
                self.assertTrue({'Input', 'Output', 'Cache read', 'Cache write', '40', '20', '30'} <= set(captions))
                first = dict(payload, page=0, hot='sort-share')
                last = dict(payload, page=2, hot='row-1')
                self.assertNotIn('prev', self.cards.card_buttons(first, 1))
                self.assertNotIn('next', self.cards.card_buttons(last, 1))
                self.assertNotIn('row-2', self.cards.card_buttons(last, 1))
                self.assertIn('row-1', self.cards.card_buttons(last, 1))
                for scale in (1, 1.5):
                    self.assertEqual(self.cards.render_card(first, scale, 'en')[:2],
                                     self.cards.render_card(last, scale, 'zh')[:2])

    def test_project_comparison_controls_layout_and_coverage(self):
        from itertools import combinations
        from scripts.minimax_hover_preview import project_examples
        for sample in project_examples():
            for lang in ('zh', 'en'):
                metric = sample['metric']
                args = {k:v for k,v in sample.items() if k != 'metric'}
                captions = self.captions(metric, lang, **dict(args, hot='row-0'))
                self.assertIn('返回模型' if lang == 'zh' else 'Back to models', captions)
                self.assertIn('项目 #10' if lang == 'zh' else 'Project #10', captions)
                self.assertTrue(any('9/10' in text and '9.76 s' in text for text in captions))
                self.assertIn('18.18%', captions)
                for scale in (.75, 1, 1.25, 2):
                    width, height, _ = self.cards.render_card(sample, scale, lang)
                    buttons = self.cards.card_buttons(sample, scale)
                    self.assertIn('compare-projects', buttons)
                    self.assertIn('sort-request', buttons)
                    self.assertNotIn('sort-cache', buttons)
                    for left, top, right, bottom in buttons.values():
                        self.assertTrue(0 <= left < right <= width and 0 <= top < bottom <= height)
                    for (x,y,r,b), (left,top,right,bottom) in combinations(buttons.values(), 2):
                        self.assertTrue(r <= left or x >= right or b <= top or y >= bottom)

    def test_project_names_show_clean_bilingual_labels_with_id_fallback_and_fixed_layout(self):
        from copy import deepcopy
        from scripts.minimax_hover_preview import project_examples
        sample = next(project_examples())
        metric = sample.pop('metric')
        template = sample['project_comparison']['rows'][0]
        values = [
            ('1', '  Alpha  '), ('2', 'C:' + chr(92) + 'work' + chr(92) + 'Beta'),
            ('3', 'x' * 100), ('4', None), ('5', '项目😀'),
            ('6', 'bad' + chr(0) + 'name'),
        ]
        rows = [dict(template, project_id=pid, project_name=name, total_tokens=100 - index,
                     rows=8 - index, request_ms=None, average_tps=None)
                for index, (pid, name) in enumerate(values)]
        table = dict(rows=rows, total=len(rows), partial=False)
        data = dict(sample, interactive=True, comparing=True, hot='row-0', show_cost=False, page=0,
                    selected_row=None, project_comparison=table, model_table=table)
        render_data = dict(data, metric=metric)
        for lang, prefix, note in [
            ('zh', '项目 #', '已归属项目按名称列出'),
            ('en', 'Project #', 'Identified projects are listed by name'),
        ]:
            with self.subTest(lang=lang):
                captions = self.captions(metric, lang, **data)
                self.assertIn('Alpha', captions)
                self.assertIn('x' * 79 + '…', captions)
                self.assertIn('项目😀', captions)
                self.assertIn(prefix + '2', captions)
                self.assertIn(prefix + '4', captions)
                self.assertIn(prefix + '6', captions)
                self.assertNotIn('C:', ' '.join(captions))
                focused = self.captions(metric, lang, **dict(data, hot='row-1'))
                self.assertIn('Preview  ·  99 tokens  ·  ' + prefix + '2' if lang == 'en' else
                              '预览  ·  99 tokens  ·  ' + prefix + '2', focused)
                note_captions = self.captions(metric, lang, **dict(data, hot=None))
                self.assertTrue(any(note in text for text in note_captions))
                base_table = deepcopy(sample['project_comparison'])
                base_size = self.cards.render_card(dict(sample, metric=metric, interactive=True, comparing=True,
                                                        hot='row-0', show_cost=False,
                                                        project_comparison=base_table, model_table=base_table),
                                                   1, lang)[:2]
                for scale in (.75, 1, 1.25, 2):
                    width, height, _ = self.cards.render_card(render_data, scale, lang)
                    buttons = self.cards.card_buttons(render_data, scale)
                    self.assertIn('compare-projects', buttons)
                    self.assertIn('sort-name', buttons)
                    self.assertIn('sort-request', buttons)
                    for left, top, right, bottom in buttons.values():
                        self.assertTrue(0 <= left < right <= width and 0 <= top < bottom <= height)
                    self.assertEqual(self.cards.render_card(render_data, scale, lang)[:2],
                                     self.cards.render_card(dict(render_data, hot=None), scale, lang)[:2])
                self.assertEqual(self.cards.render_card(render_data, 1, lang)[:2], base_size)
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': '  Named  '}, True), 'Named')
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': 'a/b'}, False), 'Project #1')
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': '.'}, True), '项目 #1')
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': '..'}, False), 'Project #1')
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': 'C:'}, True), '项目 #1')
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': 'bad' + chr(0)}, True), '项目 #1')
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': ' '}, True), '项目 #1')
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': 7}, False), 'Project #1')
        self.assertEqual(self.cards._project_display({'project_id': '1', 'project_name': 'z' * 81}, True),
                         'z' * 79 + '…')
        self.assertEqual(self.cards._project_display({'project_name': 'n'}, False), 'n')
        self.assertEqual(self.cards._project_display({'project_name': None}, False), 'Project')

    def test_missing_and_empty_model_tables_preserve_previous_preview_and_unknown_values(self):
        basic = dict(interactive=True, total_tokens=70, models=[dict(model='old', total_tokens=10)])
        self.assertIn('Model details unavailable', self.captions('session', **basic))
        self.assertIn('old', self.captions('session', **basic))
        self.assertEqual(set(self.cards.card_buttons(dict(basic, metric='session'), 1)), {'pin', 'close'})
        self.assertIn('模型明细不可用', self.captions('session', 'zh', **basic))
        empty = dict(basic, model_table=dict(rows=[], total=0, partial=False))
        self.assertIn('No model records', self.captions('turn', **empty))
        self.assertIn('模型用量  0 / 0', self.captions('turn', 'zh', **empty))
        model = dict(model=None, rows=0, total_tokens=0, input_tokens=0, output_tokens=0,
                     cache_read_tokens=0, cache_write_tokens=0, average_tps=None)
        data = dict(basic, model_table=dict(rows=[model, dict(model, model='', input_tokens=1)], total=None, partial=True))
        captions = self.captions('turn', **data)
        self.assertTrue({'Model usage  1–2 / —', 'Unattributed', 'Empty model ID', '0%', '—'} <= set(captions))
        self.assertIn('No data on this page', self.captions('turn', **dict(data, page=3)))
        self.assertNotIn('0.0', captions)
        self.assertIn('本页无数据', self.captions('turn', 'zh', **dict(data, page=3)))

    def test_thinking_is_an_independent_optional_observation_and_preserves_fixed_layout(self):
        from scripts.minimax_hover_preview import speed_example
        sample = speed_example()
        sample.pop('metric')
        for lang, prefix, note in [('zh', '思考时间  ', '可能与解码和请求耗时重叠'),
                                   ('en', 'Thinking time  ', 'May overlap decode and request time')]:
            for ms, display in ((0, '0 ms'), (123, '123 ms'), (5270, '5.27 s'), (None, '—'),
                                (-1, '—'), (True, '—'), ('123', '—'), (55.5, '—')):
                with self.subTest(lang=lang, ms=ms):
                    data = dict(sample, performance=dict(sample['performance'], thinking_duration_ms=ms))
                    labels = self.captions('speed', lang, **data)
                    self.assertIn(prefix + display, labels)
                    self.assertIn(note, labels)
                    words = ' '.join(labels)
                    for measured in ('2.00 s', '2.75 s', '750 ms', '$0.036', '$0.038'):
                        self.assertIn(measured, words)
                    self.assertNotIn('TTFT', words)
                    self.assertNotIn('首字', words)
                    self.assertEqual(self.cards.render_card(data, 1.25, lang)[:2], (685, 518))
                    self.assertEqual(self.cards.card_buttons(data, 1.25), self.cards.speed_buttons(sample, 1.25))
        self.assertIn('Thinking time  —', self.captions('speed', speed_tps=1, interactive=True))
        static = dict(speed_tps=25, performance=dict(thinking_duration_ms=0))
        self.assertIn('Thinking time  0 ms', self.captions('speed', **static))
        self.assertEqual(self.cards.render_card(static, 1, 'en')[:2], (548, 350))
        self.assertEqual(self.cards.render_card(dict(speed_tps=25), 1, 'en')[:2], (548, 324))

    def test_model_controls_sort_globally_before_paging_and_hover_the_selected_row(self):
        from minimax_hover import CardControls
        rows = [dict(model=f'lab/item-{index:02}', rows=25-index, total_tokens=index*10,
                     average_tps=index+5, input_tokens=100-index, cache_read_tokens=index,
                     output_tokens=7, cache_write_tokens=0) for index in range(15)]
        data = dict(metric='session', total_tokens=1050, model_table=dict(rows=rows, total=len(rows), partial=False))
        scale = 1.25
        controls = CardControls('test', (-100, 60, 738, 818), {})
        original_size = self.cards.render_card(controls.payload(data), scale, 'en')[:2]

        def act(key, click=True):
            controls.buttons = self.cards.card_buttons(controls.payload(data), scale)
            left, top, right, bottom = controls.buttons[key]
            x, y = (left + right) // 2, (top + bottom) // 2
            self.assertEqual(controls.button_at((x, y)), key)
            if click:
                controls.input(0x201, (y << 16) + x)
                controls.input(0x202, (y << 16) + x)
            controls.update((x - 100, y + 60), (0, 0, 1, 1), 1.0)
            payload = controls.payload(data)
            self.assertEqual(self.cards.render_card(payload, scale, 'en')[:2], original_size)
            self.assertEqual(payload['hot'], key)
            return payload

        self.assertEqual(act('next')['page'], 1)
        self.assertEqual(act('next')['page'], 2)
        self.assertEqual(act('prev')['page'], 1)
        for key, first in [('calls', 'lab/item-00'), ('name', 'lab/item-00'), ('speed', 'lab/item-14'),
                           ('share', 'lab/item-14'), ('tokens', 'lab/item-14'), ('cache', 'lab/item-14')]:
            payload = act('sort-' + key)
            self.assertEqual(payload['page'], 0)
            self.assertEqual(payload['model_table']['rows'][0]['model'], first)
        self.assertTrue(act('sort-cache')['ascending'])
        self.assertEqual(act('next')['page'], 1)
        row = act('row-2', click=False)
        row.pop('metric')
        captions = self.captions('session', **row)
        self.assertEqual(captions.count('lab/item-08'), 2)
        self.assertIn('8%', captions)
        self.assertTrue(act('pin')['pinned'])
        self.assertFalse(act('pin')['pinned'])

    def test_model_shares_use_entire_scope_and_skip_unknown_speeds(self):
        models = [dict(model='lab/模型', total_tokens=60, average_tps=57.25),
                  dict(model='other', total_tokens=20), dict(model=None, total_tokens=0),
                  dict(model='fourth', total_tokens=10)]
        for metric in ('turn', 'session', 'today', 'project'):
            values = self.captions(metric, models=models, total_tokens=100, model_count=5, rank=2, project_count=8)
            self.assertTrue({'lab/模型', '60%', '20%', '0%', '57.2 token/s', 'Unattributed', 'Model usage  3 / 5'} <= set(values))
            self.assertNotIn('fourth', values)
            self.assertEqual('Rank among attributed projects  #2 / 8' in values, metric == 'project')
        self.assertNotIn('Model usage', self.captions('turn', native=True, models=models))
        missing = self.captions('session', models=[dict(model='x', total_tokens=0, average_tps=0)], total_tokens=0)
        self.assertNotIn('0%', missing)
        self.assertNotIn('0.0 token/s', missing)

    def test_native_turn_and_missing_fields_do_not_invent_records(self):
        captions = self.captions('turn', 'zh', native=True, status='running', input_tokens=0,
                                 output_tokens=None, cache_read_tokens=0, cache_write_tokens=None)
        self.assertIn('运行中', captions)
        self.assertIn('0', captions)
        self.assertIn('—', captions)
        self.assertFalse(any('记账' in text or '%' in text for text in captions))
        completed = self.captions('turn', native=True, status='completed', duration_ms=2400)
        self.assertTrue(any('Completed' in line and '2.40 s' in line for line in completed))

    def test_dated_snapshot_and_currency(self):
        captured = 1797407295000
        captions = self.captions('today', cost_est_usd=0.5, cost_usd=1, exchange_rate=7.25, observed_at_ms=captured)
        self.assertIn('Sampled  ' + self.cards._time(captured), captions)
        self.assertIn('Estimate  ¥3.625', ' '.join(captions))
        self.assertIn('Cost  ¥7.25', ' '.join(captions))
        self.assertIn('Cost  $1', self.captions('today', cost_usd=1, exchange_rate=None))
        self.assertIn('采样  ' + self.cards._time(captured), self.captions('system', 'zh', observed_at_ms=captured))

    def test_multi_git_hover_shows_summary_success_and_exclusion(self):
        data = dict(branch='main', changed=4, staged=1, unstaged=3, added=15, deleted=2,
                    repos=[dict(name='app', ok=True, branch='main', changed=1),
                           dict(name='服务', ok=True, branch='dev', changed=3, worktree=True),
                           dict(name='docs', ok=False)])
        for lang, label, failure, worktree in [('zh', '工作区汇总 · 2/3 个仓库', '未计入', '服务 · dev · 工作树'),
                                              ('en', 'Workspace total · 2/3 repos', 'Excluded', '服务 · dev · WT')]:
            captions = self.captions('git', lang=lang, **data)
            for item in (label, failure, worktree, 'app · main', 'docs'):
                self.assertIn(item, captions)

    def test_tool_split_and_overlapping_git_categories(self):
        self.assertIn('No calls recorded', self.captions('tools', total=0))
        self.assertNotIn('0', self.captions('tools', total=3))
        captions = self.captions('tools', total=3, main=2, agents=1)
        self.assertTrue({'3', '2', '1', 'Main session', 'Subagents'} <= set(captions))
        branch = 'feature/' + 'long-name-' * 7
        captions = self.captions('git', branch=branch, changed=4, staged=3, unstaged=2, untracked=0)
        self.assertIn(branch, ''.join(captions))
        self.assertTrue({'4', '3', '2', '0', '—'} <= set(captions))
        self.assertNotIn('Staged', self.captions('git', branch='main', changed=0))

    def test_context_cache_and_model_hold_their_own_scope(self):
        captions = self.captions('context', percent=40, used=400, limit=1000)
        self.assertTrue({'40%', '400', '600', '1,000'} <= set(captions))
        self.assertNotIn('0', self.captions('context', percent=None))
        self.assertIn('125%', self.captions('context', percent=125, used=1250, limit=1000))
        cache = self.captions('cache', percent=30, input_tokens=100, cache_read_tokens=60, cache_write_tokens=40)
        self.assertTrue({'30%', 'Total input  200 tokens'} <= set(cache))
        self.assertNotIn('0%', self.captions('cache', percent=0, input_tokens=0, cache_read_tokens=0, cache_write_tokens=0))
        model = 'provider~' + 'new-model-' * 8
        self.assertIn(model, ''.join(self.captions('model', model=model)))
        self.assertIn('—', self.captions('model', model='bad\nname'))
        captions = self.captions('model', model='next', last_model='previous')
        self.assertTrue({'next', 'Model in the latest speed sample', 'previous'} <= set(captions))

    def test_quota_ignores_disabled_windows_and_uses_local_reset(self):
        window = dict(status=2, used_percent=100, reset_ms=1797407295000)
        captions = self.captions('quota', five_hour=window, weekly=dict(status=3, used_percent=0))
        self.assertTrue({'5 hours', '100%', 'Exhausted'} <= set(captions))
        self.assertNotIn('Weekly', captions)
        self.assertRegex(captions[-1], r'^Resets  \d{4}-\d\d-\d\d \d\d:\d\d:\d\d$')
        captions = self.captions('quota', weekly=dict(status=1, used_percent=0))
        self.assertIn('0%', captions)
        self.assertIn('Resets  —', captions)


    def test_context_parts_show_host_counts_and_only_the_two_largest_tips(self):
        parts = [dict(kind=kind, tokens=amount) for kind, amount in
                 [('attachment', 0), ('history', 30), ('files', 15), ('tool_output', 40)]]
        data = dict(percent=25, used=100, limit=400, breakdown=parts, show_tips=True)
        en = self.captions('context', **data)
        self.assertTrue({'40%', '30%', '15%', '0%', 'History', 'Files', 'Tool output', 'Attachments',
                         'Unclassified  15', 'Saving tips by usage'} <= set(en))
        self.assertLess(en.index('Tool output'), en.index('History'))
        self.assertIn('Limit logs', ' '.join(en))
        self.assertIn('Summarize decisions', ' '.join(en))
        self.assertNotIn('Locate symbols', ' '.join(en))
        zh = self.captions('context', 'zh', **data)
        self.assertTrue({'工具输出', '对话历史', '文件', '附件', '未分类  15'} <= set(zh))
        self.assertIn('限制日志', ' '.join(zh))
        self.assertNotIn('只附上', ' '.join(zh))
        for lang in ('zh', 'en'):
            hidden = self.captions('context', lang, **dict(data, show_tips=False))
            self.assertIn('40%', hidden)
            self.assertNotRegex(' '.join(hidden), '节省建议|限制日志|Saving tips|Limit logs')
        overlap = self.captions('context', **dict(data, used=70))
        self.assertIn('Parts exceed usage and may overlap.', overlap)
        self.assertNotIn('40%', overlap)
        unknown = self.captions('context', **dict(data, used=None, percent=None))
        self.assertIn('Usage unknown. Shares unavailable.', unknown)
        self.assertIn('40', unknown)
        self.assertNotIn('%', ' '.join(unknown))
        zero = self.captions('context', used=0, limit=100, breakdown=parts[:1], show_tips=True)
        self.assertNotIn('Saving tips by usage', zero)
        self.assertIn('Attachments', zero)
        self.assertNotIn('private', ' '.join(self.captions('context', breakdown=[dict(kind='private', tokens=10)])))

    def test_timed_tools_separate_all_totals_from_partial_rows_and_zero_from_missing(self):
        groups = [dict(name='Read', calls=2, errors=0, denied=1, timed=1, milliseconds=0),
                  dict(name='Edit', calls=1, errors=1, denied=0, timed=0, milliseconds=0)]
        groups.extend(dict(name='Tool' + str(n), calls=1, errors=0, denied=0, timed=1, milliseconds=250) for n in range(3))
        data = dict(total=10, main=7, agents=3, errors=2, denied=1, groups=groups,
                    results=8, timed=5, milliseconds=2000, group_count=6, order='errors')
        words = self.captions('tools', **data)
        self.assertTrue({'Read', 'Edit', 'Matched  8/10  ·  Unmatched  2', 'Timed  5/8', 'Sum  2.00 s',
                         'Mean  400 ms', 'By issues  ·  5/6 groups', 'All groups in Tools', 'Timed  1/2',
                         'Sum  0 ms', 'Mean  0 ms', 'Timed  0/1', 'Sum  —', 'Mean  —',
                         '1 calls · 1 errors · 0 denied', '2 calls · 0 errors · 1 denied'} <= set(words))
        zh = self.captions('tools', 'zh', **data)
        self.assertTrue({'实测  5/8', '均值  400 ms', '按错误与拒绝排序  ·  5/6 组', '全部分组见工具页'} <= set(zh))
        self.assertNotIn('Sum  0 ms', self.captions('tools', total=2, groups=groups[:1]))

    def test_tool_and_context_preview_buttons_and_text_fit_at_multiple_scales(self):
        from scripts.minimax_hover_preview import _base_examples
        samples = [item for item in _base_examples() if item['metric'] in ('context', 'tools')]
        self.assertEqual(len(samples), 2)
        for sample in samples:
            data = dict(sample, interactive=True)
            if sample['metric'] == 'context':
                data['breakdown'] = [dict(kind=kind, tokens=1) for kind in self.cards._CONTEXT_PARTS]
            for lang in ('zh', 'en'):
                for scale in (.75, 1, 1.25, 2):
                    width, height, pixels = self.cards.render_card(data, scale, lang)
                    self.assertEqual(len(pixels), width * height * 4)
                    buttons = self.cards.card_buttons(data, scale)
                    self.assertEqual(set(buttons), {'pin', 'close'})
                    for left, top, right, bottom in buttons.values():
                        self.assertTrue(0 <= left < right <= width and 0 <= top < bottom <= height)
                    alt = dict(data, hot='pin', pinned=True)
                    self.assertEqual(self.cards.render_card(alt, scale, lang)[:2], (width, height))


    def test_usage_cost_headers_are_opt_in_and_match_each_dpi_and_scope(self):
        from itertools import combinations
        from scripts.minimax_hover_preview import interactive_examples
        for sample in interactive_examples():
            metric = sample['metric']
            if metric not in ('turn', 'session', 'today', 'project', 'all'):
                continue
            sample.update(show_cost=True, hot=None, selected_row=None, page=0, cost_usd=1.25, cost_est_usd=2)
            for scale in (.75, 1, 1.25, 1.5, 2):
                buttons = self.cards.card_buttons(sample, scale)
                self.assertEqual({key for key in buttons if key.startswith('sort-')},
                                 {'sort-' + k for k in ('name', 'tokens', 'calls', 'speed', 'cache', 'actual', 'cost', 'share')})
                self.assertEqual(buttons, {k:tuple(round(x * scale) for x in v)
                                           for k,v in self.cards.card_buttons(sample, 1).items()})
                for (x,y,r,b), (left,top,right,bottom) in combinations(buttons.values(), 2):
                    self.assertTrue(r <= left or x >= right or b <= top or y >= bottom)
                width, height, _ = self.cards.render_card(sample, scale, 'zh')
                self.assertEqual((width, height), (round(670 * scale), round(606 * scale)))
            args = {k:v for k,v in sample.items() if k != 'metric'}
            for lang, actual, estimate in [('zh', '实记', '牌价估价'), ('en', 'Actual', 'Estimate')]:
                for key, label in [('actual', actual), ('cost', estimate)]:
                    for asc in (True, False):
                        words = self.captions(metric, lang, **dict(args, sort_by=key, ascending=asc))
                        self.assertIn(label + (' ↑' if asc else ' ↓'), words)
                for setting in [False, None, 1, 'true', 'absent']:
                    hidden = dict(args, show_cost=setting, selected_row=sample['model_table']['rows'][0], hot='row-1')
                    if setting == 'absent':
                        hidden.pop('show_cost')
                    words = self.captions(metric, lang, **hidden)
                    self.assertNotIn(actual, words)
                    self.assertNotIn(estimate, words)
                    self.assertNotRegex(' '.join(words), r'[$¥]|实记|估价|List estimate')
                    buttons = self.cards.card_buttons(dict(hidden, metric=metric), 1)
                    self.assertNotIn('sort-actual', buttons)
                    self.assertNotIn('sort-cost', buttons)

    def test_selected_model_and_preview_switch_component_bar_without_changing_scope(self):
        one = dict(model='一号', total_tokens=100, input_tokens=10, output_tokens=20, cache_read_tokens=30,
                   cache_write_tokens=40, rows=3, cost_usd=0, cost_est_usd=.5)
        two = dict(one, model='Second', input_tokens=65, output_tokens=5, cache_read_tokens=0,
                   cache_write_tokens=0, total_tokens=70, cost_usd=1.25, cost_est_usd=None)
        rows = [one, two] + [dict(two, model=str(i)) for i in range(5)]
        sample = dict(metric='session', interactive=True, model_table=dict(rows=rows, total=7, partial=False),
                      total_tokens=1000, input_tokens=250, output_tokens=500, cache_read_tokens=250, cache_write_tokens=0,
                      show_cost=True, exchange_rate=7.25, selected_row=dict(one))
        def display(lang='en', **options):
            data = dict(sample, **options)
            canvas = self.cards._Canvas
            with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text, \
                    patch.object(canvas, 'bar', autospec=True, side_effect=canvas.bar) as bars, \
                    patch.object(canvas, 'columns', autospec=True, side_effect=canvas.columns) as columns:
                width, height, pixels = self.cards.render_card(data, 1, lang)
            self.assertEqual((width, height), (670, 606))
            active = options.get('hot')
            chosen = (two if active == 'row-1' else one) if data.get('selected_row') in rows else sample
            self.assertEqual(columns.call_args_list[0].args[2], self.cards._tokens(chosen, lang == 'zh'))
            self.assertEqual(bars.call_args_list[0].args[4], self.cards._shares(self.cards._tokens(chosen, lang == 'zh'), chosen['total_tokens']))
            return [call.args[3] for call in text.call_args_list], pixels
        words, selected = display()
        self.assertTrue({'1,000', 'tokens · Scope total', 'Scope cache read rate  50%', 'Selected  ·  100 tokens  ·  一号',
                         '10%', '7%', '¥0', '¥3.625'} <= set(words))
        self.assertIn('Recorded  ¥0    ·    List estimate  ¥3.625', ' '.join(words))
        preview, over = display(hot='row-1')
        self.assertIn('Preview  ·  70 tokens  ·  Second', preview)
        self.assertIn('Recorded  ¥9.0625    ·    List estimate  —', ' '.join(preview))
        self.assertNotEqual(over, selected)
        self.assertEqual(display(hot=None)[1], selected)
        self.assertEqual(display(hot='row-0')[1], selected)
        self.assertIn('Selected  ·  100 tokens  ·  一号', display(page=1, hot='row-5')[0])
        self.assertIn('已选  ·  100 tokens  ·  一号', display('zh')[0])
        self.assertIn('预览  ·  70 tokens  ·  Second', display('zh', hot='row-1')[0])
        for empty in (None, {}, dict(one, model='stale')):
            words, _ = display(selected_row=empty)
            self.assertNotIn('Selected', ' '.join(words))
            self.assertIn('Cache read rate  50%', words)
        self.assertEqual(sample['selected_row'], one)
        self.assertIn('$0.5', display(exchange_rate=None)[0])
        self.assertIn('$1.25', display(exchange_rate=False)[0])

    def test_selected_model_missing_parts_and_cost_do_not_fall_back_to_scope_values(self):
        row = dict(model=None, total_tokens=0, rows=1, input_tokens=0, output_tokens=0,
                   cache_read_tokens=None, cache_write_tokens=0, cost_usd=False, cost_est_usd=-1)
        sample = dict(interactive=True, model_table=dict(rows=[row], total=1, partial=False), selected_row=row,
                      show_cost=True, total_tokens=100, input_tokens=100, output_tokens=0,
                      cache_read_tokens=0, cache_write_tokens=0, cost_usd=9, cost_est_usd=10)
        with patch.object(self.cards._Canvas, 'bar', autospec=True, side_effect=self.cards._Canvas.bar) as bars:
            words = self.captions('turn', **sample)
        self.assertEqual(bars.call_args_list[0].args[4], [])
        self.assertIn('Selected  ·  0 tokens  ·  Unattributed', words)
        self.assertIn('Recorded  —    ·    List estimate  —', ' '.join(words))
        for missing in (None, False, True, '0', float('nan'), float('inf'), -0.1, 2**53):
            self.assertEqual(self.cards._usage_money(missing, 7), '—')
        self.assertEqual(self.cards._usage_money(0, 7), '¥0')
        self.assertEqual(self.cards._usage_money(0, None), '$0')
        self.assertEqual(self.cards._usage_money(.001, 7.25), '¥0.00725')

    def test_model_selection_preview_sheets_and_project_comparison_are_separate(self):
        from scripts.minimax_hover_preview import model_cost_examples, project_examples, _sheet
        samples = list(model_cost_examples())
        self.assertEqual(len(samples), 4)
        for lang in ('zh', 'en'):
            self.assertEqual(_sheet(samples, lang, 1).size, (1388, 1260))
        for data in project_examples():
            sample = dict(data, show_cost=True, hot='row-0', selected_row=samples[0]['selected_row'])
            buttons = self.cards.card_buttons(sample, 1)
            self.assertIn('sort-request', buttons)
            self.assertNotIn('sort-actual', buttons)
            self.assertNotIn('sort-cost', buttons)
            metric = sample.pop('metric')
            words = self.captions(metric, **sample)
            self.assertIn('Project #10', words)
            self.assertNotIn('Selected', ' '.join(words))
            self.assertIn('Request time', ' '.join(words))


    def test_model_selection_with_controller_follows_the_row_across_sort_and_page(self):
        from minimax_hover import CardControls
        rows = [dict(model=f'model-{n}', rows=1, total_tokens=100-n, input_tokens=90-n, output_tokens=10,
                     cache_read_tokens=0, cache_write_tokens=0, cost_usd=n if n < 7 else None,
                     cost_est_usd=6-n if n < 7 else None) for n in range(8)]
        data = dict(metric='today', total_tokens=sum(row['total_tokens'] for row in rows), show_cost=True,
                    model_table=dict(rows=rows, total=8, partial=False))
        control = CardControls('fixture', (0, 0, 670, 606), {})

        def hover(key=None, click=False):
            control.buttons = self.cards.card_buttons(control.payload(data), 1)
            x, y = 100, 110
            if key:
                left, top, right, bottom = control.buttons[key]
                x, y = (left+right)//2, (top+bottom)//2
            if click:
                control.input(0x201, (y << 16) + x)
                control.input(0x202, (y << 16) + x)
            control.update((x, y), (0, 0, 1, 1), 1.0)
            result = control.payload(data)
            self.assertEqual(result['hot'], key)
            return result

        selected = hover('row-0', True)
        self.assertIs(selected['selected_row'], rows[0])
        for sort, first in [('actual', 6), ('cost', 0)]:
            for ascending, index in [(False, first), (True, 6-first)]:
                payload = hover('sort-'+sort, True)
                self.assertEqual(payload['ascending'], ascending)
                self.assertIs(payload['model_table']['rows'][0], rows[index])
                self.assertIs(payload['model_table']['rows'][-1], rows[7])
                self.assertEqual(self.cards._table_focus(payload), (rows[0], rows[0]))
        self.assertEqual(self.cards._table_focus(hover('row-1')), (rows[0], rows[5]))
        self.assertEqual(self.cards._table_focus(hover()), (rows[0], rows[0]))
        self.assertEqual(hover('next', True)['page'], 1)
        self.assertIsNone(hover('row-0', True)['selected_row'])
        self.assertEqual(self.cards._table_focus(hover()), (None, None))


    def test_system_volume_plugin_sampling_and_measured_coverage(self):
        from scripts.minimax_hover_preview import system_example
        sample = system_example('warning')
        sample.pop('metric')
        sample['observed_at_ms'] = sample['sampled_at_ms'] - 60000
        stamp = self.cards._time(sample['sampled_at_ms'])
        for lang, expected in [('zh', ['采样  ' + stamp, '本机综合  预警', '实测覆盖  5/5', '采样窗口  250 ms',
                                      '可用  64.0 GiB', '总量  512.0 GiB', '项目卷已用', '61%',
                                      '可用  39.0 GiB', '总量  100.0 GiB', '本插件 · MCP 进程', '工作集  37.0 MiB']),
                               ('en', ['Sampled  ' + stamp, 'Overall system  Warning', 'Measured  5/5', 'Sample window  250 ms',
                                       'Free  64.0 GiB', 'Total  512.0 GiB', 'Project disk', '61%',
                                       'Free  39.0 GiB', 'Total  100.0 GiB', 'Plugin · MCP process', 'Working set  37.0 MiB'])]:
            captions = self.captions('system', lang, **sample)
            self.assertTrue(set(expected + ['37%', '50%', '87.5%', 'CPU  0.25%']) <= set(captions))
            self.assertIn('系统固定卷' if lang == 'zh' else 'fixed system volume', ' '.join(captions))
            self.assertIn('项目卷' if lang == 'zh' else 'project volume', ' '.join(captions))
            self.assertIn('不含路径' if lang == 'zh' else 'no paths', ' '.join(captions))
        empty = self.captions('system', cpu_percent=True, memory_percent=float('nan'), disk_percent=-5,
                              plugin_cpu_percent=101, plugin_memory_bytes=-1, disk_total_bytes=0, sample_ms=False)
        self.assertTrue({'Measured  0/5', 'Working set  —', 'CPU  —', 'Total  —', 'Sample window  —',
                         'Overall system  —'} <= set(empty))
        zero = self.captions('system', cpu_percent=0, memory_percent=0, disk_percent=0,
                             plugin_cpu_percent=0, plugin_memory_bytes=0, sample_ms=0)
        self.assertTrue({'Measured  5/5', '0%', 'Working set  0.0 MiB', 'CPU  0%', 'Sample window  0 ms'} <= set(zero))

    def test_system_alert_is_aggregate_only_and_fades_at_twenty_seconds(self):
        from datetime import datetime
        at = datetime(2026, 12, 16, 15, 20, 0)
        clock = int(at.timestamp() * 1000)
        canvas = self.cards._Canvas
        def colors(age, level):
            data = dict(metric='system', severity=level, sampled_at_ms=clock - age, cpu_percent=99, memory_percent=88,
                        disk_used_percent=97, plugin_cpu_percent=0, plugin_memory_bytes=2**20)
            with patch.object(self.cards, 'datetime', wraps=datetime) as wall, \
                    patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
                wall.now.return_value = at
                self.cards.render_card(data, 1, 'en')
            return {call.args[3]: call.args[5] for call in text.call_args_list if len(call.args) > 5}
        for level, label, color in [('ok', 'No alert', self.cards.GREEN), ('warning', 'Warning', self.cards.GOLD),
                                    ('critical', 'Critical', self.cards.RED), (None, '—', self.cards.MUTED)]:
            values = colors(19999, level)
            self.assertEqual(values['Overall system  ' + label], color)
            for key in ('99%', '88%', '97%', 'CPU  0%', 'Working set  1.0 MiB'):
                self.assertEqual(values[key], self.cards.BLUE)
        for age, level in ((20000, 'critical'), (90000, 'warning'), (1, 'stale')):
            values = colors(age, level)
            self.assertIn('Overall system  Stale · ≥20 s', values)
            for key in ('99%', '88%', '97%', 'CPU  0%', 'Working set  1.0 MiB'):
                self.assertEqual(values[key], self.cards.FAINT)

    def test_system_preview_is_bilingual_and_keeps_controls_at_each_dpi(self):
        from scripts.minimax_hover_preview import system_example, system_preview
        for lang in ('zh', 'en'):
            preview = system_preview(lang, 1)
            self.assertGreater(preview.width, 1000)
            for scale in (.75, 1, 1.25, 2):
                data = dict(system_example('stale', partial=True), interactive=True)
                width, height, pixels = self.cards.render_card(data, scale, lang)
                buttons = self.cards.card_buttons(data, scale)
                self.assertEqual(set(buttons), {'pin', 'close'})
                self.assertEqual((width, height), (round(548 * scale), round(345 * scale)))
                for action in buttons:
                    changed = self.cards.render_card(dict(data, hot=action), scale, lang)
                    self.assertEqual(changed[:2], (width, height))
                    self.assertNotEqual(changed[2], pixels)

    def test_project_volume_card_height_layout_and_missing_or_legacy_data(self):
        from scripts.minimax_hover_preview import system_example
        raw = system_example('warning')
        sample = {key: value for key, value in raw.items() if key != 'metric'}
        self.assertEqual((sample['project_disk_percent'], sample['project_disk_free_bytes'],
                          sample['project_disk_total_bytes']), (61, 39 * 2**30, 100 * 2**30))
        def render(data, scale, lang):
            return self.cards.render_card(dict(metric='system', **data), scale, lang)
        for lang in ('zh', 'en'):
            for scale in (.75, 1, 1.25, 2):
                ratio = max(0.75, min(4, scale))
                static = render(sample, scale, lang)
                self.assertEqual(static[:2], (round(442 * ratio), round(397 * ratio)))
                self.assertEqual(len(static[2]), static[0] * static[1] * 4)
                interactive = dict(sample, interactive=True)
                width, height, pixels = render(interactive, scale, lang)
                self.assertEqual((width, height), (round(548 * ratio), round(397 * ratio)))
                buttons = self.cards.card_buttons(dict(metric='system', **interactive), scale)
                self.assertEqual(set(buttons), {'pin', 'close'})
                for left, top, right, bottom in buttons.values():
                    self.assertTrue(0 < left < right < width and 0 < top < bottom < height)
            legacy = {key: value for key, value in sample.items() if not key.startswith('project_disk_')}
            self.assertEqual(render(legacy, 1, lang)[:2], (442, 345))
            missing = dict(sample, project_disk_percent=None, project_disk_free_bytes=None,
                           project_disk_total_bytes=None)
            self.assertEqual(render(missing, 1, lang)[:2], (442, 345))
            self.assertNotIn('项目卷已用' if lang == 'zh' else 'Project disk',
                             self.captions('system', lang, **missing))
        captions = self.captions('system', 'en', **sample)
        self.assertIn('Project disk', captions)
        self.assertIn('Free  39.0 GiB', captions)
        self.assertIn('Total  100.0 GiB', captions)
        zero = self.captions('system', 'zh', **dict(sample, project_disk_percent=0,
                                                    project_disk_free_bytes=0, project_disk_total_bytes=2**30))
        self.assertTrue({'项目卷已用', '0%', '可用  0.0 GiB', '总量  1.0 GiB'} <= set(zero))
        partial_captions = self.captions('system', 'en', **dict(sample, project_disk_free_bytes=None))
        self.assertTrue({'Project disk', '61%', 'Free  —', 'Total  100.0 GiB'} <= set(partial_captions))
        invalid = self.captions('system', 'en', **dict(sample, project_disk_percent=101,
                                                       project_disk_free_bytes=-1,
                                                       project_disk_total_bytes=0))
        self.assertNotIn('Project disk', invalid)

    def test_extra_volume_card_rows_bilingual_dynamic_height_and_malicious_data(self):
        from scripts.minimax_hover_preview import system_example
        raw = system_example('warning')
        sample = {key: value for key, value in raw.items() if key != 'metric'}
        extras = [dict(used_percent=40, free_bytes=60 * 2**30, total_bytes=100 * 2**30),
                  dict(used_percent=87.5, free_bytes=64 * 2**30, total_bytes=512 * 2**30)]
        for lang, labels in (('zh', ['其他卷 1', '其他卷 2', '可用  60.0 GiB', '总量  100.0 GiB', '40%',
                                     '可用  64.0 GiB', '总量  512.0 GiB', '87.5%']),
                             ('en', ['Other volume 1', 'Other volume 2', 'Free  60.0 GiB', 'Total  100.0 GiB',
                                     '40%', 'Free  64.0 GiB', 'Total  512.0 GiB', '87.5%'])):
            with_extras = dict(sample, extra_disk_volumes=extras)
            captions = self.captions('system', lang, **with_extras)
            self.assertTrue(set(labels) <= set(captions), (lang, captions))
            self.assertIn('不含路径' if lang == 'zh' else 'no paths', ' '.join(captions))
            for count, expected in ((0, 397), (1, 449), (2, 501), (6, 709)):
                payload = dict(sample, extra_disk_volumes=extras[:1] * 0 +
                               [dict(used_percent=10 * (i + 1), free_bytes=(100 - 10 * (i + 1)) * 2**30,
                                     total_bytes=100 * 2**30) for i in range(count)])
                for scale in (.75, 1, 1.25, 2):
                    ratio = max(.75, min(4, scale))
                    width, height, pixels = self.cards.render_card(dict(metric='system', **payload), scale, lang)
                    self.assertEqual((width, height), (round(442 * ratio), round(expected * ratio)))
                    self.assertEqual(len(pixels), width * height * 4)
                    interactive = dict(payload, interactive=True)
                    width, height, _ = self.cards.render_card(dict(metric='system', **interactive), scale, lang)
                    self.assertEqual((width, height), (round(548 * ratio), round(expected * ratio)))
                    buttons = self.cards.card_buttons(dict(metric='system', **interactive), scale)
                    self.assertEqual(set(buttons), {'pin', 'close'})
                    for left, top, right, bottom in buttons.values():
                        self.assertTrue(0 < left < right < width and 0 < top < bottom < height)
            # Six extras without a project row keep predictable spacing.
            no_project = {key: value for key, value in sample.items() if not key.startswith('project_disk_')}
            six = [dict(used_percent=10, free_bytes=90 * 2**30, total_bytes=100 * 2**30)] * 6
            self.assertEqual(self.cards.render_card(dict(metric='system', **dict(no_project,
                             extra_disk_volumes=six)), 1, lang)[:2], (442, 657))
            # Extra fields, paths, bad numbers and excess rows are dropped together with their strings.
            malicious = [
                dict(extras[0], drive='D:', name='Data', path='D:\\PRIVATE', extra='PRIVATE'),
                dict(used_percent=True, free_bytes=1, total_bytes=2),
                dict(used_percent=float('nan'), free_bytes=1, total_bytes=2),
                dict(used_percent=10**400, free_bytes=1, total_bytes=2),
                dict(used_percent=-(10**400), free_bytes=1, total_bytes=2),
                dict(used_percent=101, free_bytes=1, total_bytes=2),
                dict(used_percent=40, free_bytes=-1, total_bytes=100),
                dict(used_percent=40, free_bytes=101, total_bytes=100),
                dict(used_percent=40, free_bytes=0, total_bytes=0),
                dict(used_percent=40, free_bytes=1.5, total_bytes=100),
                'D:', None, [], extras[0],
            ]
            bad_captions = self.captions('system', lang, **dict(sample, extra_disk_volumes=malicious))
            self.assertNotIn('PRIVATE', ' '.join(bad_captions))
            self.assertNotIn('Data', ' '.join(bad_captions))
            self.assertNotIn('D:', ' '.join(bad_captions))
            self.assertEqual(self.cards.render_card(dict(metric='system', **dict(
                sample, extra_disk_volumes=malicious)), 1, lang)[:2], (442, 449))
            plain = self.captions('system', lang, **dict(sample, extra_disk_volumes='D:\\PRIVATE'))
            self.assertEqual(self.cards.render_card(dict(metric='system', **dict(
                sample, extra_disk_volumes='D:\\PRIVATE')), 1, lang)[:2], (442, 397))
            self.assertNotIn('PRIVATE', ' '.join(plain))
            huge_only = dict(sample, extra_disk_volumes=[dict(used_percent=10**400, free_bytes=1, total_bytes=2)])
            huge_captions = self.captions('system', lang, **huge_only)
            self.assertEqual(self.cards.render_card(dict(metric='system', **huge_only), 1, lang)[:2], (442, 397))
            self.assertNotIn('其他卷' if lang == 'zh' else 'Other volume', ' '.join(huge_captions))
        # Geometry: each extra row's label, free/total columns and right-aligned percent stay inside the card.
        payload = dict(sample, extra_disk_volumes=extras)
        canvas = self.cards._Canvas
        for scale in (.75, 1, 1.25, 2):
            with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
                width, height, _ = self.cards.render_card(dict(metric='system', **payload), scale, 'en')
            ratio = max(.75, min(4, scale))
            factor = max(2, ratio)
            logical_width, logical_height = 442, 501
            for call in text.call_args_list:
                value = call.args[3]
                if value in ('Other volume 1', 'Other volume 2'):
                    font = self.cards._font(round(12 * factor), True)
                elif value.startswith(('Free  ', 'Total  ')):
                    font = self.cards._font(round(12 * factor), False)
                elif value in ('40%', '87.5%'):
                    font = self.cards._font(round(14 * factor), True)
                else:
                    continue
                left, middle = call.args[1], call.args[2]
                right = call.kwargs.get('right', False)
                span = font.getlength(value) / factor
                start = left - span if right else left
                end = left if right else left + span
                self.assertGreaterEqual(start, 0, (value, start))
                self.assertLessEqual(end, logical_width, (value, end))
                self.assertGreaterEqual(middle, 0, (value, middle))
                self.assertLessEqual(middle, logical_height, (value, middle))
        self.assertNotIn('PRIVATE', ' '.join(captions))
        self.assertNotIn('Other volume 3', captions)


    def test_system_supplemental_metrics_bilingual_layout_and_legacy(self):
        from scripts.minimax_hover_preview import system_example
        raw = system_example('warning')
        base = {key: value for key, value in raw.items()
                if key != 'metric' and not key.startswith('project_disk_')}
        full = dict(base, uptime_seconds=90061, process_count=12345,
                    battery_percent=85, battery_plugged=1, battery_charging=0,
                    plugin_io_read_bytes=1258291, plugin_io_write_bytes=327680,
                    disk_read_bytes_per_sec=1258291, disk_write_bytes_per_sec=327680,
                    network_rx_bytes_per_sec=2048, network_tx_bytes_per_sec=0)

        def render(data, scale, lang):
            return self.cards.render_card(dict(metric='system', **data), scale, lang)

        expected = {
            'zh': ['运行时间 1d 1h 1m · 进程 12,345', '电池 85% · 接通电源',
                   '磁盘 I/O 读 1.2 MiB/s · 写 320 KiB/s', '网络 接收 2 KiB/s · 发送 0 B/s',
                   'I/O 读 1.2 MiB · 写 320 KiB',
                   '进程启动以来累计 · Windows 含管道等非磁盘 I/O',
                   '本机统计已包含该进程。工作集仅计 MCP 进程。'],
            'en': ['Uptime 1d 1h 1m · Processes 12,345', 'Battery 85% · Plugged in',
                   'Disk I/O read 1.2 MiB/s · write 320 KiB/s', 'Network receive 2 KiB/s · send 0 B/s',
                   'I/O read 1.2 MiB · write 320 KiB',
                   'Cumulative since start · Windows includes pipes / non-disk I/O',
                   'System totals include MCP. Working set covers MCP only.']}
        for lang in ('zh', 'en'):
            legacy_captions = self.captions('system', lang, **base)
            self.assertIn('工作集  37.0 MiB' if lang == 'zh' else 'Working set  37.0 MiB', legacy_captions)
            self.assertIn('CPU  0.25%', legacy_captions)
            legacy_prefixes = (['运行时间', '电池', '磁盘 I/O', '网络', 'GPU', 'I/O 读', '进程启动以来累计']
                               if lang == 'zh' else ['Uptime', 'Battery', 'Disk I/O', 'Network', 'GPU', 'I/O read',
                                                     'Cumulative since start'])
            for prefix in legacy_prefixes:
                self.assertFalse(any(text.startswith(prefix) for text in legacy_captions),
                                 (lang, prefix, legacy_captions))
            self.assertEqual(render(base, 1, lang)[:2], (442, 345))

            captions = self.captions('system', lang, **full)
            self.assertTrue(set(expected[lang]) <= set(captions), (lang, captions))
            self.assertIn('CPU  0.25%', captions)
            self.assertIn('工作集  37.0 MiB' if lang == 'zh' else 'Working set  37.0 MiB', captions)
            prefixes = (['运行时间 ', '电池 ', '磁盘 I/O ', '网络 ', 'I/O 读 '] if lang == 'zh'
                        else ['Uptime ', 'Battery ', 'Disk I/O ', 'Network ', 'I/O read '])
            positions = [next(index for index, text in enumerate(captions) if text.startswith(prefix))
                         for prefix in prefixes]
            self.assertEqual(positions, sorted(positions))
            for scale in (.75, 1, 1.25, 2):
                ratio = max(.75, min(4, scale))
                static = render(full, scale, lang)
                self.assertEqual(static[:2], (round(442 * ratio), round(485 * ratio)))
                self.assertEqual(len(static[2]), static[0] * static[1] * 4)
                interactive = dict(full, interactive=True)
                width, height, pixels = render(interactive, scale, lang)
                self.assertEqual((width, height), (round(548 * ratio), round(485 * ratio)))
                self.assertEqual(len(pixels), width * height * 4)
                buttons = self.cards.card_buttons(dict(metric='system', **interactive), scale)
                self.assertEqual(set(buttons), {'pin', 'close'})
                for left, top, right, bottom in buttons.values():
                    self.assertTrue(0 < left < right < width and 0 < top < bottom < height)
            payload = dict(metric='system', **full)
            before = dict(payload)
            self.cards.render_card(payload, 1, lang)
            self.assertEqual(payload, before)

        canvas = self.cards._Canvas

        def colors(severity):
            payload = dict(metric='system', **dict(full, severity=severity))
            with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
                self.cards.render_card(payload, 1, 'en')
            return {call.args[3]: call.args[5] for call in text.call_args_list if len(call.args) > 5}

        normal = colors('warning')
        self.assertEqual(normal['Uptime 1d 1h 1m · Processes 12,345'], self.cards.MUTED)
        self.assertEqual(normal['I/O read 1.2 MiB · write 320 KiB'], self.cards.BLUE)
        stale = colors('stale')
        self.assertEqual(stale['Uptime 1d 1h 1m · Processes 12,345'], self.cards.FAINT)
        self.assertEqual(stale['I/O read 1.2 MiB · write 320 KiB'], self.cards.FAINT)
        self.assertEqual(stale['CPU  0.25%'], self.cards.FAINT)

    def test_system_supplemental_battery_uptime_formats_and_invalid_values(self):
        from scripts.minimax_hover_preview import system_example
        base = {key: value for key, value in system_example('warning').items()
                if key != 'metric' and not key.startswith('project_disk_')}
        canvas = self.cards._Canvas

        def capture(extra, lang='en'):
            with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
                width, height, _ = self.cards.render_card(dict(metric='system', **dict(base, **extra)), 1, lang)
            return (width, height), [call.args[3] for call in text.call_args_list]

        battery_cases = [
            (dict(battery_percent=85, battery_plugged=1, battery_charging=0),
             '电池 85% · 接通电源', 'Battery 85% · Plugged in'),
            (dict(battery_percent=85, battery_plugged=0, battery_charging=0),
             '电池 85% · 使用电池', 'Battery 85% · On battery'),
            (dict(battery_percent=50, battery_plugged=1, battery_charging=1),
             '电池 50% · 充电中', 'Battery 50% · Charging'),
            (dict(battery_percent=0, battery_charging=1), '电池 0% · 充电中', 'Battery 0% · Charging'),
            (dict(battery_plugged=0), '电池 — · 使用电池', 'Battery — · On battery'),
            (dict(battery_percent=50), '电池 50% · 电源未知', 'Battery 50% · Power unknown'),
            (dict(battery_plugged=2, battery_percent=50), '电池 50% · 电源未知', 'Battery 50% · Power unknown'),
            (dict(battery_plugged=True, battery_charging=False), '电池 — · 接通电源', 'Battery — · Plugged in'),
            (dict(battery_plugged=False), '电池 — · 使用电池', 'Battery — · On battery'),
            (dict(battery_charging=True), '电池 — · 充电中', 'Battery — · Charging'),
            (dict(battery_charging=False, battery_plugged=1), '电池 — · 接通电源', 'Battery — · Plugged in'),
        ]
        for extra, zh_line, en_line in battery_cases:
            for lang, expected in (('zh', zh_line), ('en', en_line)):
                size, captions = capture(extra, lang)
                self.assertEqual(size, (442, 369))
                prefix = '电池' if lang == 'zh' else 'Battery'
                self.assertIn(expected, [text for text in captions if text.startswith(prefix)])

        invalid_battery = [
            dict(battery_percent=101), dict(battery_percent=-1), dict(battery_percent=50.5),
            dict(battery_percent=True), dict(battery_percent='85'), dict(battery_percent=float('nan')),
            dict(battery_percent=2**53), dict(battery_plugged=2), dict(battery_plugged=-1),
            dict(battery_plugged='1'), dict(battery_plugged=0.0), dict(battery_plugged=None),
            dict(battery_charging=2), dict(battery_charging=-1), dict(battery_charging='true'),
            dict(battery_charging=None), dict(battery_percent=True, battery_plugged=2, battery_charging=3),
        ]
        for extra in invalid_battery:
            for lang in ('zh', 'en'):
                size, captions = capture(extra, lang)
                prefix = '电池' if lang == 'zh' else 'Battery'
                self.assertFalse(any(text.startswith(prefix) for text in captions), (lang, extra, captions))
                self.assertEqual(size, (442, 345))
        for lang, expected, forbidden in (('zh', '电池 — · 使用电池', '电池 0% · 使用电池'),
                                          ('en', 'Battery — · On battery', 'Battery 0% · On battery')):
            _, captions = capture(dict(battery_percent=101, battery_plugged=0), lang)
            self.assertIn(expected, captions)
            self.assertNotIn(forbidden, captions)

        uptime_cases = [
            (dict(uptime_seconds=0, process_count=0), '运行时间 0s · 进程 0', 'Uptime 0s · Processes 0'),
            (dict(uptime_seconds=59, process_count=None), '运行时间 59s · 进程 —', 'Uptime 59s · Processes —'),
            (dict(uptime_seconds=3600), '运行时间 1h 0m · 进程 —', 'Uptime 1h 0m · Processes —'),
            (dict(uptime_seconds=3660, process_count=7), '运行时间 1h 1m · 进程 7', 'Uptime 1h 1m · Processes 7'),
            (dict(uptime_seconds=90061, process_count=12345), '运行时间 1d 1h 1m · 进程 12,345',
             'Uptime 1d 1h 1m · Processes 12,345'),
            (dict(process_count=0), '运行时间 — · 进程 0', 'Uptime — · Processes 0'),
        ]
        for extra, zh_line, en_line in uptime_cases:
            for lang, expected in (('zh', zh_line), ('en', en_line)):
                size, captions = capture(extra, lang)
                self.assertEqual(size, (442, 369))
                prefix = '运行时间' if lang == 'zh' else 'Uptime'
                self.assertIn(expected, [text for text in captions if text.startswith(prefix)])

        invalid_uptime = [
            dict(uptime_seconds=True), dict(uptime_seconds=-1), dict(uptime_seconds=1.5),
            dict(uptime_seconds=2**53), dict(uptime_seconds='10'), dict(uptime_seconds=float('nan')),
            dict(uptime_seconds=float('inf')), dict(uptime_seconds=10**400),
            dict(process_count=True), dict(process_count=-1), dict(process_count=1.5),
            dict(process_count=2**53), dict(process_count='5'), dict(process_count=float('nan')),
            dict(process_count=10**400), dict(uptime_seconds=True, process_count=1.5),
        ]
        for extra in invalid_uptime:
            for lang in ('zh', 'en'):
                size, captions = capture(extra, lang)
                prefix = '运行时间' if lang == 'zh' else 'Uptime'
                self.assertFalse(any(text.startswith(prefix) for text in captions), (lang, extra, captions))
                self.assertEqual(size, (442, 345))
        for lang, expected in (('zh', '运行时间 5s · 进程 —'), ('en', 'Uptime 5s · Processes —')):
            _, captions = capture(dict(uptime_seconds=5, process_count=1.5), lang)
            self.assertIn(expected, captions)
        for lang, expected in (('zh', '运行时间 — · 进程 3'), ('en', 'Uptime — · Processes 3')):
            _, captions = capture(dict(uptime_seconds=-1, process_count=3), lang)
            self.assertIn(expected, captions)

    def test_system_supplemental_rates_plugin_io_zero_missing_and_malformed(self):
        from scripts.minimax_hover_preview import system_example
        base = {key: value for key, value in system_example('warning').items()
                if key != 'metric' and not key.startswith('project_disk_')}
        canvas = self.cards._Canvas

        def capture(extra, lang='en'):
            with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
                width, height, _ = self.cards.render_card(dict(metric='system', **dict(base, **extra)), 1, lang)
            return (width, height), [call.args[3] for call in text.call_args_list]

        rate_cases = [
            (dict(disk_read_bytes_per_sec=1258291, disk_write_bytes_per_sec=327680),
             '磁盘 I/O 读 1.2 MiB/s · 写 320 KiB/s', 'Disk I/O read 1.2 MiB/s · write 320 KiB/s'),
            (dict(disk_read_bytes_per_sec=0, disk_write_bytes_per_sec=0),
             '磁盘 I/O 读 0 B/s · 写 0 B/s', 'Disk I/O read 0 B/s · write 0 B/s'),
            (dict(disk_read_bytes_per_sec=1024), '磁盘 I/O 读 1 KiB/s · 写 —', 'Disk I/O read 1 KiB/s · write —'),
            (dict(disk_write_bytes_per_sec=1023), '磁盘 I/O 读 — · 写 1023 B/s',
             'Disk I/O read — · write 1023 B/s'),
            (dict(disk_write_bytes_per_sec=1536), '磁盘 I/O 读 — · 写 1.5 KiB/s',
             'Disk I/O read — · write 1.5 KiB/s'),
            (dict(disk_read_bytes_per_sec=1073741824, disk_write_bytes_per_sec=1023 * 1024 * 1024),
             '磁盘 I/O 读 1 GiB/s · 写 1023 MiB/s', 'Disk I/O read 1 GiB/s · write 1023 MiB/s'),
            (dict(network_rx_bytes_per_sec=2048, network_tx_bytes_per_sec=0),
             '网络 接收 2 KiB/s · 发送 0 B/s', 'Network receive 2 KiB/s · send 0 B/s'),
            (dict(network_rx_bytes_per_sec=1023), '网络 接收 1023 B/s · 发送 —',
             'Network receive 1023 B/s · send —'),
            (dict(network_tx_bytes_per_sec=1024), '网络 接收 — · 发送 1 KiB/s',
             'Network receive — · send 1 KiB/s'),
        ]
        for extra, zh_line, en_line in rate_cases:
            for lang, expected in (('zh', zh_line), ('en', en_line)):
                size, captions = capture(extra, lang)
                self.assertEqual(size, (442, 369))
                self.assertIn(expected, captions)
        both = dict(disk_read_bytes_per_sec=1, disk_write_bytes_per_sec=2,
                    network_rx_bytes_per_sec=3, network_tx_bytes_per_sec=4)
        self.assertEqual(capture(both)[0], (442, 393))

        bad_numbers = [True, -1, 2**53, float('nan'), float('inf'), float('-inf'), '10', [1], {'x': 1}, 10**400]
        for field in ('disk_read_bytes_per_sec', 'disk_write_bytes_per_sec',
                      'network_rx_bytes_per_sec', 'network_tx_bytes_per_sec'):
            for bad in bad_numbers:
                for lang in ('zh', 'en'):
                    size, captions = capture({field: bad}, lang)
                    prefixes = ('磁盘 I/O', '网络') if lang == 'zh' else ('Disk I/O', 'Network')
                    prefix = prefixes[0 if field.startswith('disk_') else 1]
                    self.assertFalse(any(text.startswith(prefix) for text in captions),
                                     (lang, field, bad, captions))
                    self.assertEqual(size, (442, 345))
        _, captions = capture(dict(disk_read_bytes_per_sec=5, disk_write_bytes_per_sec=True))
        self.assertIn('Disk I/O read 5 B/s · write —', captions)
        _, captions = capture(dict(disk_read_bytes_per_sec=False, disk_write_bytes_per_sec=0))
        self.assertIn('Disk I/O read — · write 0 B/s', captions)
        _, captions = capture(dict(network_tx_bytes_per_sec=-0.0))
        self.assertIn('Network receive — · send 0 B/s', captions)
        _, captions = capture(dict(disk_read_bytes_per_sec=-1, disk_write_bytes_per_sec='0',
                                   network_rx_bytes_per_sec=True, network_tx_bytes_per_sec=-2))
        self.assertFalse(any(text.startswith(('Disk I/O', 'Network')) for text in captions))

        io_cases = [
            (dict(plugin_io_read_bytes=1258291, plugin_io_write_bytes=327680),
             'I/O 读 1.2 MiB · 写 320 KiB', 'I/O read 1.2 MiB · write 320 KiB'),
            (dict(plugin_io_read_bytes=0, plugin_io_write_bytes=0),
             'I/O 读 0 B · 写 0 B', 'I/O read 0 B · write 0 B'),
            (dict(plugin_io_read_bytes=1024), 'I/O 读 1 KiB · 写 —', 'I/O read 1 KiB · write —'),
            (dict(plugin_io_write_bytes=2048), 'I/O 读 — · 写 2 KiB', 'I/O read — · write 2 KiB'),
        ]
        for extra, zh_line, en_line in io_cases:
            for lang, expected, note in (('zh', zh_line, '进程启动以来累计 · Windows 含管道等非磁盘 I/O'),
                                         ('en', en_line, 'Cumulative since start · Windows includes pipes / non-disk I/O')):
                size, captions = capture(extra, lang)
                self.assertEqual(size, (442, 389))
                self.assertIn(expected, captions)
                self.assertIn(note, captions)
                self.assertIn('CPU  0.25%', captions)
                self.assertIn('工作集  37.0 MiB' if lang == 'zh' else 'Working set  37.0 MiB', captions)
                self.assertIn('本机统计已包含该进程。工作集仅计 MCP 进程。' if lang == 'zh'
                              else 'System totals include MCP. Working set covers MCP only.', captions)
        for bad in [True, -1, 1.5, 2**53, '10', float('nan'), float('inf'), float('-inf'), 10**400, [1]]:
            for field in ('plugin_io_read_bytes', 'plugin_io_write_bytes'):
                size, captions = capture({field: bad}, 'en')
                self.assertEqual(size, (442, 345), (field, bad))
                self.assertFalse(any(text.startswith('I/O read') for text in captions), (field, bad, captions))
                self.assertFalse(any(text.startswith('Cumulative since start') for text in captions))
                self.assertIn('System totals include MCP. Working set covers MCP only.', captions)
        size, captions = capture(dict(plugin_io_read_bytes=True, plugin_io_write_bytes=5))
        self.assertEqual(size, (442, 389))
        self.assertIn('I/O read — · write 5 B', captions)

    def test_system_supplemental_gpu_percent_display_compat_and_bounds(self):
        from scripts.minimax_hover_preview import system_example
        base = {key: value for key, value in system_example('warning').items()
                if key != 'metric' and not key.startswith('project_disk_')}
        canvas = self.cards._Canvas

        def capture(extra, lang='en'):
            with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
                width, height, _ = self.cards.render_card(dict(metric='system', **dict(base, **extra)), 1, lang)
            return (width, height), [call.args[3] for call in text.call_args_list]

        _, legacy = capture({})
        self.assertFalse(any(text.startswith('GPU') for text in legacy))
        self.assertEqual(capture({})[0], (442, 345))
        for lang in ('zh', 'en'):
            for value, expected in ((12.3, 'GPU 12.3%'), (0, 'GPU 0%'), (100, 'GPU 100%'),
                                    (0.25, 'GPU 0.25%'), (37.0, 'GPU 37%')):
                size, captions = capture(dict(gpu_percent=value), lang)
                self.assertEqual(size, (442, 369))
                self.assertIn(expected, captions)
            for bad in (True, False, -1, 101, 100.1, '12.3', float('nan'), float('inf'), float('-inf'),
                        2**53, 10**400, [1], {'value': 12}):
                size, captions = capture(dict(gpu_percent=bad), lang)
                self.assertEqual(size, (442, 345), (lang, bad))
                self.assertFalse(any(text.startswith('GPU') for text in captions), (lang, bad, captions))
        full = dict(base, uptime_seconds=90061, process_count=12345, battery_percent=85, battery_plugged=1,
                    battery_charging=0, disk_read_bytes_per_sec=1258291, disk_write_bytes_per_sec=327680,
                    network_rx_bytes_per_sec=2048, network_tx_bytes_per_sec=0, gpu_percent=12.3,
                    plugin_io_read_bytes=1258291, plugin_io_write_bytes=327680)
        captions = self.captions('system', 'en', **full)
        self.assertIn('GPU 12.3%', captions)
        self.assertLess(captions.index('Network receive 2 KiB/s · send 0 B/s'), captions.index('GPU 12.3%'))
        self.assertLess(captions.index('GPU 12.3%'), captions.index('I/O read 1.2 MiB · write 320 KiB'))
        self.assertEqual(self.cards.render_card(dict(metric='system', **full), 1, 'en')[:2], (442, 509))
        with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
            self.cards.render_card(dict(metric='system', **dict(full, severity='stale')), 1, 'en')
        colors = {call.args[3]: call.args[5] for call in text.call_args_list if len(call.args) > 5}
        self.assertEqual(colors['GPU 12.3%'], self.cards.FAINT)
        with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
            self.cards.render_card(dict(metric='system', **full), 1, 'en')
        colors = {call.args[3]: call.args[5] for call in text.call_args_list if len(call.args) > 5}
        self.assertEqual(colors['GPU 12.3%'], self.cards.MUTED)

    def test_system_supplemental_geometry_overlap_preview_and_other_cards(self):
        from scripts.minimax_hover_preview import examples, system_example, system_preview
        raw = system_example('warning', supplemental=True)
        self.assertTrue({'gpu_percent', 'uptime_seconds', 'process_count', 'battery_percent', 'battery_plugged',
                         'battery_charging', 'plugin_io_read_bytes', 'plugin_io_write_bytes',
                         'disk_read_bytes_per_sec', 'disk_write_bytes_per_sec',
                         'network_rx_bytes_per_sec', 'network_tx_bytes_per_sec'} <= set(raw))
        sample = {key: value for key, value in raw.items() if key != 'metric'}
        expected_zh = ['运行时间 1d 1h 1m · 进程 142', '电池 85% · 接通电源',
                       '磁盘 I/O 读 1.2 MiB/s · 写 320 KiB/s', '网络 接收 2 KiB/s · 发送 0 B/s',
                       'GPU 12.3%', 'I/O 读 1.2 MiB · 写 320 KiB',
                       '进程启动以来累计 · Windows 含管道等非磁盘 I/O',
                       '本机统计已包含该进程。工作集仅计 MCP 进程。']
        expected_en = ['Uptime 1d 1h 1m · Processes 142', 'Battery 85% · Plugged in',
                       'Disk I/O read 1.2 MiB/s · write 320 KiB/s', 'Network receive 2 KiB/s · send 0 B/s',
                       'GPU 12.3%', 'I/O read 1.2 MiB · write 320 KiB',
                       'Cumulative since start · Windows includes pipes / non-disk I/O',
                       'System totals include MCP. Working set covers MCP only.']
        canvas = self.cards._Canvas
        for lang, expected in (('zh', expected_zh), ('en', expected_en)):
            for scale in (.75, 1, 1.25, 2):
                ratio = max(.75, min(4, scale))
                factor = max(2, ratio)
                for interactive, logical_width in ((False, 442), (True, 548)):
                    payload = dict(metric='system', **sample)
                    if interactive:
                        payload['interactive'] = True
                    with patch.object(canvas, 'text', autospec=True, side_effect=canvas.text) as text:
                        width, height, pixels = self.cards.render_card(payload, scale, lang)
                    self.assertEqual((width, height), (round(logical_width * ratio), round(561 * ratio)))
                    self.assertEqual(len(pixels), width * height * 4)
                    calls = text.call_args_list

                    def rect(call):
                        value = call.args[3]
                        left, middle = call.args[1], call.args[2]
                        size = call.args[4]
                        bold = call.kwargs.get('bold', call.args[6] if len(call.args) > 6 else False)
                        right = call.kwargs.get('right', call.args[7] if len(call.args) > 7 else False)
                        center = call.kwargs.get('center', False)
                        font = self.cards._font(round(size * factor), bool(bold))
                        span = font.getlength(value) / factor
                        start = left - span if right else left - span / 2 if center else left
                        return (start, middle - size * .6, start + span, middle + size * .6)

                    by_value = {}
                    for call in calls:
                        value = call.args[3]
                        if value in expected:
                            self.assertNotIn(value, by_value, (lang, value))
                            by_value[value] = call
                    self.assertEqual(set(by_value), set(expected))
                    for value, call in by_value.items():
                        limit = call.kwargs.get('limit')
                        self.assertTrue(limit is not None, (lang, value))
                        bold = call.kwargs.get('bold', call.args[6] if len(call.args) > 6 else False)
                        font = self.cards._font(round(call.args[4] * factor), bool(bold))
                        self.assertLessEqual(font.getlength(value), round(limit * factor), (lang, value, limit))
                        self.assertNotIn('…', value)
                        start, top, end, bottom = rect(call)
                        self.assertGreaterEqual(start, 0, (lang, value, start))
                        self.assertLessEqual(end, logical_width, (lang, value, end))
                        self.assertGreaterEqual(top, 0, (lang, value, top))
                        self.assertLessEqual(bottom, 561, (lang, value, bottom))
                        for other in calls:
                            if other is call:
                                continue
                            o = rect(other)
                            if min(end, o[2]) - max(start, o[0]) > .5 and min(bottom, o[3]) - max(top, o[1]) > .5:
                                self.fail((lang, scale, interactive, value, other.args[3], rect(call), o))
                    if interactive:
                        buttons = self.cards.card_buttons(payload, scale)
                        self.assertEqual(set(buttons), {'pin', 'close'})
                        for left, top, right, bottom in buttons.values():
                            self.assertTrue(0 < left < right < width and 0 < top < bottom < height)
            preview = system_preview(lang, 1)
            self.assertGreater(preview.width, 1000)
            self.assertGreater(preview.height, 1000)

        turn = next(dict(item) for item in examples() if item['metric'] == 'turn')
        extra = {key: raw[key] for key in ('gpu_percent', 'uptime_seconds', 'process_count', 'battery_percent',
                                           'battery_plugged', 'battery_charging', 'plugin_io_read_bytes',
                                           'plugin_io_write_bytes', 'disk_read_bytes_per_sec',
                                           'disk_write_bytes_per_sec', 'network_rx_bytes_per_sec',
                                           'network_tx_bytes_per_sec')}
        for lang in ('zh', 'en'):
            self.assertEqual(self.cards.render_card(turn, 1, lang),
                             self.cards.render_card(dict(turn, **extra), 1, lang))
        legacy = {key: value for key, value in system_example('warning').items() if key != 'metric'}
        self.assertNotIn('uptime_seconds', legacy)
        self.assertEqual(self.cards.render_card(dict(metric='system', **legacy), 1, 'en')[:2], (442, 397))


if __name__ == '__main__':
    unittest.main()
