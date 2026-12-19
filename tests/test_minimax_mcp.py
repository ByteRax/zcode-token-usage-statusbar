"""Offline MCP tests. No account, desktop runtime or existing repository required."""

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
try:
    import minimax_mcp as mcp
    import minimax_usage
finally:
    sys.path.pop(0)


def request(scope="session", session_id="本地-1", **extra):
    return {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
        "name": "usage_summary", "arguments": {"scope": scope, "session_id": session_id, **extra},
    }}


def summary(scope="session", session_id="本地-1"):
    result = mcp.dispatch(request(scope, session_id))["result"]
    return json.loads(result["content"][0]["text"])


def environment(home):
    env = {name: os.environ[name] for name in ("PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "ELECTRON_RUN_AS_NODE")
           if name in os.environ}
    return dict(env, HOME=str(home), USERPROFILE=str(home), ZUSAGE_MINIMAX_DB=str(home / "missing.sqlite"))


class ProtocolTests(unittest.TestCase):
    def test_hover_only_accepts_event_counters_and_does_not_query(self):
        metrics = {'tools': {'total': 8, 'main': None, 'agents': None}, 'turn': {'status': 'running'},
                   'context': {'used': None, 'limit': 4000, 'percent': 12.3}, 'model': {'model': 'sample'}}
        with patch.object(mcp, 'usage_summary') as query, patch.object(mcp, '_now_ms', return_value=123), \
                patch.object(mcp, '_git') as git, patch.object(mcp, '_quota') as plan:
            from unittest.mock import Mock
            service = Mock()
            service.publish_metrics.return_value = 'abcd1234'
            result = mcp.dispatch(request('hover', metrics=metrics), service)['result']
            value = json.loads(result['content'][0]['text'])
            self.assertEqual(value['data'], {'hover_id': 'abcd1234'})
            service.publish_metrics.assert_called_once_with('本地-1', 'hover', metrics, 123)
            for payload in [None, {}, {'turn': {'status': 'text'}}, {'model': {'model': 'a\n'}},
                            {'session': {'input_tokens': True}}, {'tools': {'total': 1.5}},
                            {'context': {'percent': float('inf')}}, {'quota': {}}, {'tools': {'args': 'private'}}]:
                self.assertEqual(mcp.dispatch(request('hover', metrics=payload), service)['error']['code'], -32602)
            self.assertEqual(mcp.dispatch(request('dashboard', metrics=metrics), service)['error']['code'], -32602)
            self.assertEqual(mcp.dispatch(request('hover'), service)['error']['code'], -32602)
            for helper in (query, git, plan, service.publish):
                helper.assert_not_called()

    def test_hover_accepts_bounded_categories_and_complete_or_partial_tool_counters_only(self):
        from unittest.mock import Mock
        service = Mock()
        service.publish_metrics.return_value = 'abcd1234'
        parts = [dict(kind='files', tokens=10), dict(kind='system', tokens=0)]
        context = dict(percent=32.5, used=13, limit=40, breakdown=parts, show_tips=False)
        row = dict(name='Read', calls=2, errors=1, denied=0, timed=1, milliseconds=0)
        tools = dict(total=3, main=2, agents=1, results=2, timed=1, milliseconds=0, group_count=1,
                     errors=1, denied=0, groups=[row], order='duration')
        more = dict(tools, groups=[dict(row, name=f'Tool{n}') for n in range(5)], group_count=6,
                    results=12, total=13, main=12, errors=6, timed=6, milliseconds=11)
        with patch.object(mcp, 'usage_summary') as query, patch.object(mcp, '_now_ms', return_value=123), \
                patch.object(mcp, '_git') as git, patch.object(mcp, '_quota') as plan:
            for sample in [tools, more, dict(tools, order='errors'), dict(total=3, groups=[row])]:
                metrics = {'tools': sample, 'context': context}
                response = mcp.dispatch(request('hover', metrics=metrics), service)
                self.assertIn('result', response)
                service.publish_metrics.assert_called_with('本地-1', 'hover', metrics, 123)
            service.reset_mock()
            for bad in [None, 1, 'yes']:
                invalid = {'context': dict(context, show_tips=bad)}
                self.assertEqual(mcp.dispatch(request('hover', metrics=invalid), service)['error']['code'], -32602)
            for part in [None, {}, {'kind': [], 'tokens': 1}, dict(kind='private-path', tokens=12),
                         dict(parts[0], raw='not allowed'), dict(parts[0], tokens=True), dict(parts[0], tokens=2**53),
                         dict(parts[0], tokens=-1), dict(parts[0], tokens=0.5)]:
                self.assertFalse(mcp._valid_metrics({'context': dict(context, breakdown=[part])}))
            for invalid in [None, 'system', parts * 2, parts * 7, [dict(parts[0], tokens=2**53-1), dict(parts[1], tokens=1)]]:
                self.assertFalse(mcp._valid_metrics({'context': dict(context, breakdown=invalid)}))
            for invalid in [dict(tools, order='private'), dict(tools, timed=True), dict(tools, timed=2),
                            dict(tools, total=1), dict(tools, results=3), dict(tools, milliseconds=1),
                            dict(tools, group_count=33), dict(tools, errors=0), dict(tools, groups=None),
                            dict(tools, groups=[dict(row, args='private')]), dict(tools, groups=[row, row]),
                            dict(more, timed=5), dict(more, results=10), dict(more, results=None),
                            dict(more, groups=more['groups']+[row]), {'results': 0}]:
                self.assertEqual(mcp.dispatch(request('hover', metrics={'tools': invalid}), service)['error']['code'], -32602)
            for helper in (service.publish_metrics, query, git, plan):
                helper.assert_not_called()

    def test_speed_only_reads_local_session_sample(self):
        self.assertIn('speed', mcp.TOOL['inputSchema']['properties']['scope']['enum'])
        sample = dict(speed_tps=257.57, sample_id=125, sample_at_ms=1000)
        with patch.object(minimax_usage, 'query_summary', return_value=sample) as query, \
                patch.object(mcp, '_resources') as resources, patch.object(mcp, '_bound_root') as root, \
                patch.object(mcp, '_quota') as quota, patch.object(mcp, '_git') as git:
            value = summary('speed')
            self.assertEqual(value['data'], sample)
            self.assertNotIn('git_available', value)
            query.assert_called_once_with('speed', '本地-1')
            for helper in (resources, root, quota, git):
                helper.assert_not_called()

    def test_dashboard_resources_and_opt_in_isolation(self):
        self.assertIn("dashboard", mcp.TOOL["inputSchema"]["properties"]["scope"]["enum"])
        with patch.dict(os.environ, {"ZUSAGE_MINIMAX_QUOTA": "1"}, clear=True), \
                patch.object(minimax_usage, "query_summary", return_value={"speed_tps": 60}) as query, \
                patch.object(mcp, "_quota") as quota, patch.object(mcp, "_git") as git, \
                patch.object(sys, "platform", "unsupported"):
            value = summary("dashboard")
            self.assertTrue(value["ok"])
            resources = value['data']['resources']
            self.assertEqual(resources['quality'], 'unavailable')
            self.assertTrue(resources['local'])
            for name in ('cpu_percent', 'memory_percent', 'memory_used_bytes', 'memory_total_bytes', 'disk_percent',
                         'disk_free_bytes', 'disk_total_bytes', 'project_disk_percent', 'project_disk_free_bytes',
                         'project_disk_total_bytes', 'plugin_cpu_percent', 'plugin_memory_bytes',
                         'sample_ms', 'sampled_at_ms', 'uptime_seconds', 'process_count',
                         'battery_percent', 'battery_plugged', 'battery_charging',
                         'plugin_io_read_bytes', 'plugin_io_write_bytes',
                         'disk_read_bytes_per_sec', 'disk_write_bytes_per_sec',
                         'network_rx_bytes_per_sec', 'network_tx_bytes_per_sec', 'gpu_percent'):
                self.assertIsNone(resources[name])
            self.assertEqual(resources['extra_disk_volumes'], [])
            self.assertEqual(value["data"]["speed_tps"], 60)
            query.assert_called_once_with("dashboard", "本地-1")
            quota.assert_not_called()
            git.assert_not_called()
        self.assertEqual(mcp._cpu_percent((0, 10), (9, 22)), 25)
        for value in (None, (1, 1), (0, 10), (20, 12)):
            self.assertIsNone(mcp._cpu_percent((0, 10), value))

    def test_resources_are_independent_and_publish_only_measurements(self):
        from unittest.mock import Mock
        self.assertIn('resources', mcp.TOOL['inputSchema']['properties']['scope']['enum'])
        service = Mock()
        service.publish_metrics.return_value = 'abcd1234'
        resources = dict(cpu_percent=12.5, plugin_cpu_percent=0, local=True, sampled_at_ms=777)
        with patch.object(mcp, '_resources', return_value=resources) as read, \
                patch.object(minimax_usage, 'query_summary') as query, patch.object(minimax_usage, 'open_reader') as db, \
                patch.object(mcp, '_bound_root') as root, patch.object(mcp, '_git') as git, \
                patch.object(mcp, '_quota') as quota, patch.object(socket, 'create_connection') as network, \
                patch.object(subprocess, 'Popen') as process:
            frame = mcp.dispatch(request('resources'), service)['result']
            self.assertFalse(frame['isError'])
            result = json.loads(frame['content'][0]['text'])
            self.assertEqual(result['observed_at_ms'], 777)
            self.assertNotIn('git_available', result)
            self.assertEqual(result['data'], dict(resources=resources, metric_hover_id='abcd1234'))
            service.publish_metrics.assert_called_once_with('本地-1', 'resources', {'resources': resources}, 777)
            read.assert_called_once_with(None)
            service.publish_metrics.side_effect = RuntimeError('PRIVATE')
            retry = mcp.dispatch(request('resources'), service)['result']
            self.assertEqual(json.loads(retry['content'][0]['text'])['data'], {'resources': resources})
            self.assertEqual(summary('resources')['data'], {'resources': resources})
            for helper in (query, db, root, git, quota, network, process, service.publish):
                helper.assert_not_called()

    def test_resources_reject_extra_inputs_before_sampling(self):
        invalid = [request('resources', **options) for options in (
            dict(path='X:/'), dict(host='local'), dict(metrics={}), dict(show_cost=False), dict(days=1),
            dict(project_id='2'), dict(session_id=''), dict(session_id=' x'), dict(process_id=1),
            dict(command='PRIVATE'), dict(interval=2),
            dict(workspace_drive='D:\\work'), dict(workspace_drive='D:/'),
            dict(workspace_drive='D'), dict(workspace_drive='DD:'), dict(workspace_drive='1:'),
            dict(workspace_drive=''), dict(workspace_drive=None), dict(workspace_drive=True),
            dict(workspace_drive=4), dict(workspace_drive=['D:']))]
        legacy = request('resources')
        legacy['params']['name'] = 'token_usage'
        invalid.append(legacy)
        missing = request('resources')
        del missing['params']['arguments']['session_id']
        invalid.append(missing)
        with patch.object(mcp, '_resources') as read, patch.object(minimax_usage, 'open_reader') as reader:
            for item in invalid:
                self.assertEqual(mcp.dispatch(item)['error']['code'], -32602, item)
            read.assert_not_called()
            reader.assert_not_called()

    def test_resource_samples_reuse_short_windows_and_reset_after_idle(self):
        import ctypes
        clock = [1_000_000_000]
        def sleep(seconds):
            clock[0] += round(seconds * 1_000_000_000)
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), patch.object(mcp, '_now_ms', side_effect=lambda: clock[0] // 1000000), \
                patch.object(mcp.time, 'monotonic_ns', side_effect=lambda: clock[0]), \
                patch.object(mcp.time, 'sleep', side_effect=sleep) as delay, patch.object(mcp.os, 'cpu_count', return_value=4), \
                patch.object(mcp, '_windows_ticks', side_effect=[(5, 10), (8, 20), (18, 30), (2, 5), (2, 10)]) as ticks, \
                patch.object(mcp.time, 'process_time_ns', side_effect=[0, 100_000_000, 100_000_000, 0, 100_000_000]), \
                patch.object(mcp, '_windows_memory', return_value=(800, 200)) as mem, \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 0)), \
                patch.object(mcp, '_windows_working_set', return_value=42), \
                patch.object(mcp, '_windows_gpu_percent', return_value=None), \
                patch.object(minimax_usage, 'query_summary', return_value={}), patch.object(mcp, '_bound_root', return_value=None):
            first = summary('dashboard')['data']['resources']
            self.assertEqual(first, dict(local=True, disk_scope='system', plugin_scope='mcp', quality='measured',
                                         cpu_percent=70, plugin_cpu_percent=25, plugin_memory_bytes=42, memory_percent=75,
                                         memory_used_bytes=600, memory_total_bytes=800, disk_percent=100,
                                         disk_total_bytes=1000, disk_free_bytes=0, project_disk_percent=None,
                                         project_disk_free_bytes=None, project_disk_total_bytes=None,
                                         extra_disk_volumes=[],
                                         sample_ms=100, sampled_at_ms=1100,
                                         uptime_seconds=None, process_count=None,
                                         battery_percent=None, battery_plugged=None, battery_charging=None,
                                         plugin_io_read_bytes=None, plugin_io_write_bytes=None,
                                         disk_read_bytes_per_sec=None, disk_write_bytes_per_sec=None,
                                         network_rx_bytes_per_sec=None, network_tx_bytes_per_sec=None,
                                         gpu_percent=None))
            clock[0] += 99_000_000
            fast = mcp._resources()
            self.assertEqual(fast, first)
            fast['memory_used_bytes'] = -1
            self.assertEqual(summary('resources')['data']['resources'], first)
            self.assertEqual((ticks.call_count, mem.call_count, delay.call_count), (2, 1, 1))
            clock[0] += 401_000_000
            warm = summary('resources')['data']['resources']
            self.assertEqual((warm['sample_ms'], warm['sampled_at_ms'], warm['cpu_percent'], warm['plugin_cpu_percent']),
                             (500, 1600, 0, 0))
            self.assertEqual((ticks.call_count, delay.call_count), (3, 1))
            clock[0] += 30_000_000_000
            cold = mcp._resources()
            self.assertEqual((cold['cpu_percent'], cold['sample_ms'], cold['sampled_at_ms']), (100, 100, 31700))
            self.assertEqual((ticks.call_count, mem.call_count, delay.call_count), (5, 3, 2))

    def test_resource_missing_counters_preserve_other_measurements(self):
        import ctypes
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, (1, 5), 5, 2), (100000000, (0, 10), 4, 2)]), \
                patch.object(mcp, '_windows_memory', return_value=(200, 200)), \
                patch.object(mcp, '_windows_system_disk', side_effect=OSError('PRIVATE')), \
                patch.object(mcp, '_windows_working_set', side_effect=AttributeError('PRIVATE')), \
                patch.object(mcp, '_windows_gpu_percent', return_value=None):
            sample = mcp._resources()
            self.assertEqual(sample['quality'], 'partial')
            self.assertEqual((sample['memory_percent'], sample['memory_used_bytes']), (0, 0))
            self.assertNotIn('PRIVATE', str(sample))
            for field in ('cpu_percent', 'disk_percent', 'disk_total_bytes', 'disk_free_bytes',
                          'plugin_cpu_percent', 'plugin_memory_bytes', 'sample_ms',
                          'uptime_seconds', 'process_count', 'battery_percent', 'battery_plugged',
                          'battery_charging', 'plugin_io_read_bytes', 'plugin_io_write_bytes',
                          'disk_read_bytes_per_sec', 'disk_write_bytes_per_sec',
                          'network_rx_bytes_per_sec', 'network_tx_bytes_per_sec', 'gpu_percent'):
                self.assertIsNone(sample[field])
            self.assertEqual(sample['extra_disk_volumes'], [])
        for pair in (None, (0, 0), (8, -1), (6, 7), (False, 0), (10, None), (2**53, 0)):
            self.assertEqual(mcp._usage_capacity(pair), (None, None, None))
        for after in ((1, None, 11, 1), (11, None, 110, 1), (11, None, 1, 1), (11, None, None, 1),
                      (11, None, 12, 0), (11, None, 12, 2), (11, None, 12, None)):
            self.assertIsNone(mcp._process_cpu_percent((1, None, 10, 1), after))

    def test_system_disk_checks_fixed_local_root_without_project_or_home_lookup(self):
        from unittest.mock import Mock
        kernel = Mock()
        def windows_dir(buffer, length):
            buffer.value = 'X:\\Windows'
            return len(buffer.value)
        kernel.GetSystemWindowsDirectoryW.side_effect = windows_dir
        with patch.object(mcp.shutil, 'disk_usage', return_value=Mock(total=700, free=500)) as read, \
                patch.object(Path, 'home', side_effect=AssertionError('profile')):
            for kind in (0, 1, 2, 4, 5, 6):
                kernel.GetDriveTypeW.return_value = kind
                self.assertIsNone(mcp._windows_system_disk(kernel))
            read.assert_not_called()
            kernel.GetDriveTypeW.return_value = 3
            self.assertEqual(mcp._windows_system_disk(kernel), (700, 500))
            read.assert_called_once_with('X:\\')

    def test_windows_drive_disk_accepts_only_fixed_drive_letters(self):
        from unittest.mock import Mock
        kernel = Mock()
        with patch.object(mcp.shutil, 'disk_usage', return_value=Mock(total=700, free=500)) as read, \
                patch.object(Path, 'home', side_effect=AssertionError('profile')):
            for invalid in (None, '', 'D', 'D:\\', 'D:/', 'D:\\work', 'DD:', '1:', 'd:\n', 4, ['D:']):
                self.assertIsNone(mcp._windows_drive_disk(kernel, invalid))
            kernel.GetDriveTypeW.assert_not_called()
            read.assert_not_called()
            for kind in (0, 1, 2, 4, 5, 6):
                kernel.GetDriveTypeW.return_value = kind
                self.assertIsNone(mcp._windows_drive_disk(kernel, 'd:'))
            self.assertEqual(kernel.GetDriveTypeW.call_args.args, ('D:\\',))
            read.assert_not_called()
            kernel.GetDriveTypeW.return_value = 3
            self.assertEqual(mcp._windows_drive_disk(kernel, 'd:'), (700, 500))
            self.assertEqual(kernel.GetDriveTypeW.call_args.args, ('D:\\',))
            read.assert_called_once_with('D:\\')

    def test_windows_extra_disks_are_fixed_sorted_limited_and_anonymous(self):
        from unittest.mock import Mock
        kernel = Mock()
        kinds = {'C:': 3, 'D:': 3, 'E:': 2, 'F:': 3, 'G:': 3, 'H:': 3,
                 'I:': 3, 'J:': 3, 'K:': 3, 'L:': 3, 'M:': 3, 'N:': 3}
        kernel.GetDriveTypeW.side_effect = lambda root: kinds[root[:2]]
        capacities = {'F:\\': (100, 40), 'G:\\': OSError('PRIVATE'), 'H:\\': (0, 0),
                      'I:\\': (100, 50), 'J:\\': (100, 20), 'K:\\': (100, 10),
                      'L:\\': (100, 0), 'M:\\': (100, 30), 'N:\\': (100, 99)}
        def disk_usage(root):
            value = capacities[root]
            if isinstance(value, BaseException):
                raise value
            total, free = value
            return Mock(total=total, free=free)
        with patch.object(mcp.shutil, 'disk_usage', side_effect=disk_usage) as read, \
                patch.object(Path, 'home', side_effect=AssertionError('profile')):
            volumes = mcp._windows_extra_disks(kernel, ('c:', 'D:'))
        self.assertEqual(volumes, [
            dict(used_percent=60.0, free_bytes=40, total_bytes=100),
            dict(used_percent=50.0, free_bytes=50, total_bytes=100),
            dict(used_percent=80.0, free_bytes=20, total_bytes=100),
            dict(used_percent=90.0, free_bytes=10, total_bytes=100),
            dict(used_percent=100.0, free_bytes=0, total_bytes=100),
            dict(used_percent=70.0, free_bytes=30, total_bytes=100)])
        self.assertEqual(mcp._json(volumes), mcp._json([dict(used_percent=v['used_percent'],
            free_bytes=v['free_bytes'], total_bytes=v['total_bytes']) for v in volumes]))
        self.assertNotIn('PRIVATE', mcp._json(volumes))
        self.assertTrue(all(set(item.keys()) == {'used_percent', 'free_bytes', 'total_bytes'} for item in volumes))
        self.assertEqual([call.args[0] for call in read.call_args_list],
                         ['F:\\', 'G:\\', 'H:\\', 'I:\\', 'J:\\', 'K:\\', 'L:\\', 'M:\\'])
        self.assertNotIn('C:\\', [call.args[0] for call in read.call_args_list])
        self.assertNotIn('D:\\', [call.args[0] for call in read.call_args_list])
        self.assertNotIn('N:\\', [call.args[0] for call in read.call_args_list])
        kernel.GetDriveTypeW.side_effect = AttributeError('PRIVATE')
        self.assertEqual(mcp._windows_extra_disks(kernel), [])

    def test_clean_extra_volumes_whitelist_and_limits(self):
        valid = dict(used_percent=40, free_bytes=60, total_bytes=100)
        malicious = [
            valid, dict(valid, drive='D:'), dict(valid, name='Data'), dict(valid, path='D:\\PRIVATE'),
            dict(valid, extra='PRIVATE'), [valid], None, 'D:', {},
            dict(valid, used_percent=True), dict(valid, used_percent=float('nan')),
            dict(valid, used_percent=10**400), dict(valid, used_percent=-(10**400)),
            dict(valid, used_percent=101), dict(valid, used_percent=-1),
            dict(valid, free_bytes=-1), dict(valid, free_bytes=1.5), dict(valid, free_bytes=True),
            dict(valid, free_bytes=101), dict(valid, free_bytes=10, total_bytes=0),
            dict(valid, free_bytes=10, total_bytes=2**53), dict(valid, free_bytes=10, total_bytes='100'),
            dict(valid, used_percent=0, free_bytes=0, total_bytes=1),
        ]
        cleaned = mcp._clean_extra_volumes(malicious)
        self.assertEqual(cleaned, [valid, dict(used_percent=0, free_bytes=0, total_bytes=1)])
        self.assertNotIn('PRIVATE', mcp._json(cleaned))
        for value in (None, {}, 'D:', 4, [valid] * 7):
            result = mcp._clean_extra_volumes(value)
            self.assertEqual(len(result), 0 if not isinstance(value, list) else 6)
        self.assertEqual(mcp._clean_extra_volumes([dict(valid, used_percent=False)]), [])
        self.assertEqual(mcp._clean_extra_volumes([dict(valid, used_percent=10**400)]), [])
        self.assertEqual(mcp._clean_extra_volumes([dict(valid, used_percent=float('inf'))]), [])

    def test_resources_extra_disk_volumes_are_isolated_sanitized_and_fail_open_safe(self):
        import ctypes
        sample_extra = [dict(used_percent=25.0, free_bytes=75, total_bytes=100)]
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, (1, 5), 5, 2), (100_000_000, (0, 10), 10_000_000, 2)]), \
                patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_windows_memory', return_value=(200, 200)), \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 0)), \
                patch.object(mcp, '_windows_drive_disk', return_value=(1000, 600)) as project, \
                patch.object(mcp, '_windows_system_drive', return_value='C:'), \
                patch.object(mcp, '_windows_extra_disks', return_value=sample_extra) as extra, \
                patch.object(mcp, '_windows_working_set', return_value=42):
            sample = mcp._resources('d:')
            extra.assert_called_once()
            self.assertEqual(extra.call_args.args[1], ('C:', 'D:'))
            self.assertEqual(project.call_args.args[1], 'D:')
            self.assertEqual(sample['extra_disk_volumes'], sample_extra)
            self.assertEqual(sample['project_disk_percent'], 40.0)
            self.assertEqual((sample['disk_percent'], sample['memory_percent']), (100, 0))
            self.assertNotIn('D:', mcp._json(sample))
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, (1, 5), 5, 2), (100_000_000, (0, 10), 10_000_000, 2)]), \
                patch.object(mcp, '_windows_memory', return_value=(200, 200)), \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 0)), \
                patch.object(mcp, '_windows_system_drive', return_value='C:'), \
                patch.object(mcp, '_windows_extra_disks', side_effect=RuntimeError('PRIVATE')), \
                patch.object(mcp, '_windows_working_set', return_value=42):
            sample = mcp._resources('D:')
            self.assertEqual(sample['extra_disk_volumes'], [])
            self.assertEqual((sample['memory_percent'], sample['disk_percent']), (0, 100))
            self.assertNotIn('PRIVATE', mcp._json(sample))
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, None, 0, 2), (100_000_000, None, 0, 2)]), \
                patch.object(mcp, '_windows_memory', return_value=None), \
                patch.object(mcp, '_windows_system_disk', return_value=None), \
                patch.object(mcp, '_windows_system_drive', return_value=None), \
                patch.object(mcp, '_windows_extra_disks', return_value=sample_extra), \
                patch.object(mcp, '_windows_working_set', return_value=None):
            sample = mcp._resources()
            self.assertEqual(sample['extra_disk_volumes'], sample_extra)
            self.assertEqual(sample['quality'], 'partial')
            self.assertIsNotNone(sample['sampled_at_ms'])
        with patch.object(mcp, '_resources', return_value=dict(local=True, sampled_at_ms=777,
                extra_disk_volumes=[dict(used_percent=40, free_bytes=60, total_bytes=100, drive='D:', path='PRIVATE'),
                                    dict(used_percent=50, free_bytes=50, total_bytes=100)])):
            result = mcp.usage_summary('resources', '本地-1')
            self.assertTrue(result['ok'])
            self.assertEqual(result['data']['resources']['extra_disk_volumes'],
                             [dict(used_percent=50, free_bytes=50, total_bytes=100)])
            self.assertNotIn('PRIVATE', mcp._json(result))
            self.assertNotIn('D:', mcp._json(result))

    def test_resources_project_disk_is_numeric_only_and_isolated(self):
        import ctypes
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, (1, 5), 5, 2), (100_000_000, (0, 10), 10_000_000, 2)]), \
                patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_windows_memory', return_value=(200, 200)), \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 0)), \
                patch.object(mcp, '_windows_working_set', return_value=42), \
                patch.object(mcp, '_windows_drive_disk', return_value=(1000, 600)) as project:
            sample = mcp._resources('d:')
            project.assert_called_once()
            self.assertEqual(project.call_args.args[1], 'D:')
            self.assertEqual((sample['project_disk_percent'], sample['project_disk_free_bytes'],
                              sample['project_disk_total_bytes']), (40.0, 600, 1000))
            payload = mcp._json(sample)
            self.assertNotIn('D:', payload)
            self.assertNotIn('project_path', payload)
            self.assertNotIn('workspace_drive', payload)
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, (1, 5), 5, 2), (100_000_000, (0, 10), 10_000_000, 2)]), \
                patch.object(mcp, '_windows_memory', return_value=(200, 200)), \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 0)), \
                patch.object(mcp, '_windows_working_set', return_value=42), \
                patch.object(mcp, '_windows_drive_disk') as project:
            sample = mcp._resources('D:\\work')
            project.assert_not_called()
            self.assertEqual((sample['project_disk_percent'], sample['project_disk_free_bytes'],
                              sample['project_disk_total_bytes']), (None, None, None))
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, (1, 5), 5, 2), (100_000_000, (0, 10), 10_000_000, 2)]), \
                patch.object(mcp, '_windows_memory', return_value=(200, 200)), \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 0)), \
                patch.object(mcp, '_windows_working_set', return_value=42), \
                patch.object(mcp, '_windows_drive_disk', side_effect=OSError('PRIVATE')) as project:
            sample = mcp._resources('D:')
            self.assertIsNone(sample['project_disk_percent'])
            self.assertIsNone(sample['project_disk_free_bytes'])
            self.assertIsNone(sample['project_disk_total_bytes'])
            self.assertNotIn('PRIVATE', mcp._json(sample))
            self.assertEqual((sample['memory_percent'], sample['disk_percent']), (0, 100))

    def test_resource_cache_tracks_workspace_drive_without_cross_drive_reuse(self):
        import ctypes
        clock = [1_000_000_000]
        def sleep(seconds):
            clock[0] += round(seconds * 1_000_000_000)
        def cpu_sample(_kernel):
            return (clock[0], (1, 5), 0, 4)
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), \
                patch.object(mcp.time, 'monotonic_ns', side_effect=lambda: clock[0]), \
                patch.object(mcp.time, 'sleep', side_effect=sleep) as delay, \
                patch.object(mcp, '_cpu_sample', side_effect=cpu_sample), \
                patch.object(mcp, '_windows_memory', return_value=(800, 200)), \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 0)), \
                patch.object(mcp, '_windows_working_set', return_value=42), \
                patch.object(mcp, '_windows_system_drive', return_value='C:'), \
                patch.object(mcp, '_windows_extra_disks', side_effect=[
                    [dict(used_percent=10, free_bytes=90, total_bytes=100)],
                    [dict(used_percent=20, free_bytes=80, total_bytes=100)]]) as extra, \
                patch.object(mcp, '_windows_drive_disk', side_effect=[(1000, 600), (2000, 500)]) as project:
            first = mcp._resources('d:')
            self.assertEqual((first['project_disk_percent'], first['project_disk_free_bytes'],
                              first['project_disk_total_bytes']), (40.0, 600, 1000))
            self.assertEqual(first['extra_disk_volumes'], [dict(used_percent=10, free_bytes=90, total_bytes=100)])
            self.assertEqual(extra.call_args.args[1], ('C:', 'D:'))
            self.assertEqual((project.call_count, extra.call_count, delay.call_count), (1, 1, 1))
            clock[0] += 50_000_000
            cached = mcp._resources('D:')
            self.assertEqual(cached, first)
            self.assertEqual((project.call_count, extra.call_count, delay.call_count), (1, 1, 1))
            cached['extra_disk_volumes'][0]['used_percent'] = -1
            self.assertEqual(mcp._resources('d:')['extra_disk_volumes'][0]['used_percent'], 10)
            clock[0] += 10_000_000
            second = mcp._resources('E:')
            self.assertEqual((project.call_count, extra.call_count), (2, 2))
            self.assertEqual(project.call_args.args[1], 'E:')
            self.assertEqual(extra.call_args.args[1], ('C:', 'E:'))
            self.assertEqual((second['project_disk_percent'], second['project_disk_free_bytes'],
                              second['project_disk_total_bytes']), (75.0, 500, 2000))
            self.assertEqual(second['extra_disk_volumes'], [dict(used_percent=20, free_bytes=80, total_bytes=100)])
            self.assertEqual(delay.call_count, 2)
            clock[0] += 50_000_000
            cached_second = mcp._resources('e:')
            self.assertEqual(cached_second, second)
            self.assertEqual((project.call_count, extra.call_count, delay.call_count), (2, 2, 2))

    def test_workspace_drive_validation_and_forwarding_stay_local(self):
        properties = mcp.TOOL['inputSchema']['properties']
        self.assertEqual(properties['workspace_drive']['type'], 'string')
        self.assertEqual(properties['workspace_drive']['pattern'], '^[A-Za-z]:$')
        self.assertNotIn('workspace_drive', mcp.TOOL['inputSchema']['required'])
        self.assertNotIn('workspace_drive', mcp.HISTORY_TOOL['inputSchema']['properties'])
        self.assertIn('workspace_drive', mcp.TOOL['description'])
        with patch.object(mcp, '_resources', return_value={'local': True, 'sampled_at_ms': 77}) as read, \
                patch.object(minimax_usage, 'query_summary', return_value={'speed_tps': 1}) as query, \
                patch.object(mcp, '_bound_root', return_value=None):
            resources = json.loads(mcp.dispatch(request('resources', workspace_drive='d:'))['result']
                                   ['content'][0]['text'])
            self.assertTrue(resources['ok'])
            read.assert_called_once_with('d:')
            self.assertNotIn('workspace_drive', resources)
            self.assertNotIn('d:', str(resources))
            read.reset_mock()
            dashboard = json.loads(mcp.dispatch(request('dashboard', workspace_drive='D:'))['result']
                                   ['content'][0]['text'])
            self.assertTrue(dashboard['ok'])
            read.assert_called_once_with('D:')
            self.assertEqual(query.call_args.args, ('dashboard', '本地-1'))
            self.assertNotIn('workspace_drive', query.call_args.kwargs)
        with patch.object(minimax_usage, 'query_summary', return_value={}) as query, \
                patch.object(mcp, '_bound_root', return_value=None):
            value = mcp.usage_summary('today', '本地-1', workspace_drive='D:')
            self.assertTrue(value['ok'])
            query.assert_called_once_with('today', '本地-1')
            self.assertNotIn('workspace_drive', value)
        bad_values = (None, True, 1, '', 'D', 'DD:', 'D:\\', 'D:/', 'D:\\work', ' D:', 'D: ', '1:', 'd:\n', ['D:'])
        legacy = request('resources', workspace_drive='D:')
        legacy['params']['name'] = 'token_usage'
        legacy_dashboard = request('dashboard', workspace_drive='D:')
        legacy_dashboard['params']['name'] = 'token_usage'
        with patch.object(mcp, '_resources') as read, patch.object(minimax_usage, 'open_reader') as reader, \
                patch.object(minimax_usage, 'query_summary') as query, patch.object(mcp, '_with_hover') as hover:
            for value in bad_values:
                for scope in ('resources', 'dashboard'):
                    self.assertEqual(mcp.dispatch(request(scope, workspace_drive=value))['error']['code'], -32602,
                                     (scope, value))
            for scope in ('session', 'today', 'models', 'git', 'quota', 'speed', 'hover', 'insights'):
                self.assertEqual(mcp.dispatch(request(scope, workspace_drive='D:'))['error']['code'], -32602, scope)
            for item in (legacy, legacy_dashboard):
                self.assertEqual(mcp.dispatch(item)['error']['code'], -32602)
            for helper in (read, reader, query, hover):
                helper.assert_not_called()

    def test_resources_with_workspace_drive_stays_offline(self):
        from unittest.mock import Mock
        service = Mock()
        service.publish_metrics.return_value = 'abcd1234'
        resources = dict(local=True, disk_scope='system', plugin_scope='mcp', quality='partial',
                         project_disk_percent=40.0, project_disk_free_bytes=600, project_disk_total_bytes=1000,
                         sampled_at_ms=777)
        with patch.object(mcp, '_resources', return_value=resources) as read, \
                patch.object(minimax_usage, 'query_summary') as query, patch.object(minimax_usage, 'open_reader') as db, \
                patch.object(mcp, '_bound_root') as root, patch.object(mcp, '_git') as git, \
                patch.object(mcp, '_quota') as quota, patch.object(socket, 'create_connection') as network, \
                patch.object(subprocess, 'Popen') as process, patch.object(threading, 'Thread') as thread:
            frame = mcp.dispatch(request('resources', workspace_drive='D:'), service)['result']
            self.assertFalse(frame['isError'])
            result = json.loads(frame['content'][0]['text'])
            self.assertTrue(result['ok'])
            read.assert_called_once_with('D:')
            service.publish_metrics.assert_called_once_with('本地-1', 'resources', {'resources': resources}, 777)
            for helper in (query, db, root, git, quota, network, process, thread, service.publish):
                helper.assert_not_called()

    @unittest.skipUnless(sys.platform == 'win32', 'Windows system counters')
    def test_real_windows_resources_no_database_network_or_other_processes(self):
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(mcp, '_PDH_IO_STATE', None), \
                patch.object(mcp, '_PDH_GPU_STATE', None), \
                patch.object(minimax_usage, 'open_reader') as reader, \
                patch.object(socket, 'create_connection') as network, patch.object(subprocess, 'Popen') as process:
            result = summary('resources')
            self.assertTrue(result['ok'])
            sample = result['data']['resources']
            self.assertIn(sample['quality'], ('partial', 'measured'))
            self.assertEqual(sample['sampled_at_ms'], result['observed_at_ms'])
            self.assertGreater(sample['plugin_memory_bytes'], 0)
            self.assertGreaterEqual(sample['sample_ms'], 100)
            for name in ('cpu_percent', 'memory_percent', 'disk_percent', 'plugin_cpu_percent'):
                if sample[name] is not None:
                    self.assertTrue(0 <= sample[name] <= 100)
            for name in ('disk_read_bytes_per_sec', 'disk_write_bytes_per_sec',
                         'network_rx_bytes_per_sec', 'network_tx_bytes_per_sec'):
                self.assertTrue(sample[name] is None or (type(sample[name]) is int and 0 <= sample[name] < 2**53), name)
            self.assertTrue(sample['gpu_percent'] is None or (
                type(sample['gpu_percent']) in (int, float) and 0 <= sample['gpu_percent'] <= 100), sample['gpu_percent'])
            for helper in (reader, network, process):
                helper.assert_not_called()

    def test_stdio_recovers_and_never_starts_helpers(self):
        guard = """
import sys, runpy
def audit(event, args):
    if event in ('subprocess.Popen', 'os.system', 'socket.connect', 'socket.getaddrinfo'):
        raise SystemExit(83)
sys.addaudithook(audit)
runpy.run_path('minimax_mcp.py', run_name='__main__')
"""
        with tempfile.TemporaryDirectory() as temp:
            messages = [
                {"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                request(), request("git"), request("quota"), [],
                {"jsonrpc": "2.0", "method": "ping", "id": 2},
            ]
            payload = b'broken\n\xff\n' + b''.join((json.dumps(item, ensure_ascii=False) + '\n').encode() for item in messages)
            child = subprocess.run([sys.executable, "-B", "-c", guard], cwd=ROOT, env=environment(Path(temp)),
                                   input=payload, capture_output=True, timeout=10,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            self.assertEqual(child.returncode, 0, child.stderr)
            self.assertEqual(child.stderr, b"")
            self.assertNotIn(b"\r", child.stdout)
            self.assertNotIn(b"missing.sqlite", child.stdout)
            frames = [json.loads(line) for line in child.stdout.decode("utf-8").splitlines()]
            self.assertEqual(len(frames), 9)
            self.assertEqual([item["error"]["code"] for item in frames[:2]], [-32700, -32700])
            self.assertEqual(frames[2]["result"]["protocolVersion"], "2025-06-18")
            self.assertEqual(frames[3]["result"]["tools"], [mcp.TOOL, mcp.HISTORY_TOOL])
            self.assertFalse(mcp.TOOL["inputSchema"]["additionalProperties"])
            for frame, reason in zip(frames[4:7], [minimax_usage.error_code(FileNotFoundError()),
                                                  "git_unavailable", "quota_disabled"]):
                self.assertTrue(frame["result"]["isError"])
                value = json.loads(frame["result"]["content"][0]["text"])
                self.assertEqual(value["error"], reason)
                self.assertEqual(value["session_id"], "本地-1")
                self.assertNotIn("data", value)
            self.assertEqual(frames[-2]["error"]["code"], -32600)
            self.assertEqual(frames[-1]["result"], {})
            self.assertFalse((Path(temp) / "missing.sqlite").exists())

    def test_invalid_inputs_do_not_dispatch(self):
        invalid = [request(sql="SELECT"), request(path="."), request(command="git"), request(key="fake"),
                   request("all"), request(None), request([]), request(session_id=" "), request(session_id=None),
                   request(session_id="a\nb"), request(session_id="x" * 257)]
        wrong = request()
        wrong["params"]["name"] = "unknown_tool"
        invalid.append(wrong)
        missing = request()
        del missing["params"]["arguments"]["session_id"]
        invalid.append(missing)
        with patch.object(mcp, "usage_summary") as call:
            for value in invalid:
                self.assertEqual(mcp.dispatch(value)["error"]["code"], -32602)
            notification = request("quota")
            del notification["id"]
            self.assertIsNone(mcp.dispatch(notification))
            call.assert_not_called()

    def test_no_session_fallback_or_raw_error(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(minimax_usage, "query_summary") as query:
            query.return_value = {"rows": 0}
            self.assertFalse(summary("today")["git_available"])
            query.assert_called_once_with("today", "本地-1")
            query.side_effect = RuntimeError("private data")
            result = summary("models")
            self.assertFalse(result["ok"])
            self.assertNotIn("private data", str(result))

    def test_insights_options_and_legacy_reports_use_local_reader_only(self):
        options = dict(days=90, search='DS', limit=10, after=[111, 5], range='project')
        with patch.object(minimax_usage, 'query_summary', return_value={'records': []}) as query, \
                patch.object(minimax_usage, 'open_reader') as reader, \
                patch.object(minimax_usage, 'history', return_value={'days': []}) as history, \
                patch.object(mcp, '_resources') as resources, patch.object(mcp, '_quota') as quota, \
                patch.object(mcp, '_git') as git:
            response = mcp.dispatch(request('insights', **options))['result']
            self.assertFalse(response['isError'])
            query.assert_called_once_with('insights', '本地-1', **options)
            legacy = request('days:30')
            legacy['params'] = {'name': 'token_usage', 'arguments': {'scope': 'days:30', 'host': 'minimax'}}
            response = mcp.dispatch(legacy)['result']
            self.assertEqual(json.loads(response['content'][0]['text'])['data'], {'days': []})
            history.assert_called_once_with(reader.return_value, 'days:30', None)
            reader.return_value.close.assert_called_once_with()
            for helper in (resources, quota, git):
                helper.assert_not_called()

    def test_custom_dates_forwarded_for_both_tools_and_invalid_values_refused(self):
        dates = dict(start_date='2024-01-01', end_date='2024-12-31')
        with patch.object(minimax_usage, 'query_summary', return_value={'records': []}) as query:
            for tool, scope in [('token_usage', 'turn'), ('usage_summary', 'previous_turn')]:
                value = request('insights', range=scope, **dates)
                value['params']['name'] = tool
                self.assertFalse(mcp.dispatch(value)['result']['isError'])
                query.assert_called_once_with('insights', '本地-1', range=scope, **dates)
                query.reset_mock()
            for options in (dict(start_date='2026-01-01'), dict(end_date='2026-01-01'),
                            dict(start_date=None, end_date=None), dict(start_date=1, end_date=2),
                            dict(start_date='2024-01-01', end_date='2025-01-01'),
                            dict(start_date='2026-00-01', end_date='2026-02-01')):
                self.assertEqual(mcp.dispatch(request('insights', **options))['error']['code'], -32602)
            self.assertEqual(mcp.dispatch(request('dashboard', **dates))['error']['code'], -32602)
            query.assert_not_called()

    def test_366_days_in_both_schemas_and_pinned_ranking(self):
        start, _, until, _ = minimax_usage.validate_insights(start_date='2024-02-29', end_date='2025-02-28')
        snapshot = dict(since_ms=start, until_ms=until, max_id=30, max_message_id=41)
        with patch.object(minimax_usage, 'query_summary', return_value={'items': []}) as query:
            for tool in (mcp.TOOL, mcp.HISTORY_TOOL):
                self.assertEqual(tool['inputSchema']['properties']['days']['maximum'], 366)
                for args in (dict(days=365), dict(days=366), dict(days=366, group='records', snapshot=snapshot)):
                    req = request('insights', **args)
                    req['params']['name'] = tool['name']
                    self.assertFalse(mcp.dispatch(req)['result']['isError'])
                    query.assert_called_once_with('insights', '本地-1', **args)
                    query.reset_mock()

    def test_ranked_insights_mcp_validation_and_legacy_filters(self):
        since, until = minimax_usage.local_day_bounds()
        snapshot = dict(since_ms=since, until_ms=until, max_id=103, max_message_id=2)
        args = dict(group='models', sort='speed', direction='asc', models=['中文', None, ''],
                    offset=20, limit=10, snapshot=snapshot)
        with patch.object(minimax_usage, 'query_summary', return_value={'items': []}) as query:
            for name in ('usage_summary', 'token_usage'):
                req = request('insights', **args)
                req['params']['name'] = name
                self.assertFalse(mcp.dispatch(req)['result']['isError'])
                query.assert_called_once_with('insights', '本地-1', **args)
                query.reset_mock()
            self.assertFalse(mcp.dispatch(request('insights', models=['甲', None]))['result']['isError'])
            query.assert_called_once_with('insights', '本地-1', models=['甲', None])
            query.reset_mock()
            for changed in (dict(group=[]), dict(group='SQL'), dict(group='unknown'), dict(sort='unknown'),
                            dict(direction='desc;'), dict(offset=False), dict(offset=-1), dict(offset=2**53),
                            dict(limit=51), dict(limit=5001), dict(after=[1, 2]), dict(models=None),
                            dict(models=[True]), dict(models=['x'] * 33), dict(models=['x' * 257]),
                            dict(models=['bad\n']), dict(snapshot=None), dict(snapshot={'max_id': 10}),
                            dict(snapshot=dict(snapshot, unsafe=1)), dict(snapshot=dict(snapshot, max_message_id=False)),
                            dict(snapshot=dict(snapshot, max_id=-1)), dict(snapshot=dict(snapshot, since_ms=since+1)),
                            dict(snapshot=dict(snapshot, until_ms=since))):
                req = request('insights', **{**args, **changed})
                self.assertEqual(mcp.dispatch(req)['error']['code'], -32602, changed)
            for invalid in (request('insights', offset=0), request('insights', direction='asc'),
                            request('dashboard', models=['DS']), request('session', group='models')):
                self.assertEqual(mcp.dispatch(invalid)['error']['code'], -32602)
            query.assert_not_called()

    def test_exact_project_and_measured_sort_are_insights_only(self):
        with patch.object(minimax_usage, 'query_summary', return_value={}) as query:
            for tool in ('usage_summary', 'token_usage'):
                for group in (*minimax_usage.RANK_GROUPS, None):
                    for sort in ('speed', 'decode', 'request', 'avg_request', 'thinking', 'samples', 'measured_output'):
                        args = dict(project_id='9223372036854775807', range='project', models=['中文'], search='A')
                        if group:
                            args.update(group=group, sort=sort, direction='asc', limit=5)
                        req = request('insights', **args)
                        req['params']['name'] = tool
                        self.assertFalse(mcp.dispatch(req)['result']['isError'])
                        query.assert_called_once_with('insights', '本地-1', **args)
                        query.reset_mock()
                        if group is None:
                            break
            for bad in ('0', '01', '+1', '９', '1.1', '1 ', '9223372036854775808', 1, True, [], None):
                self.assertEqual(mcp.dispatch(request('insights', project_id=bad))['error']['code'], -32602)
            for scope in ('dashboard', 'hover', 'session', 'today'):
                self.assertEqual(mcp.dispatch(request(scope, project_id='1'))['error']['code'], -32602)
            query.assert_not_called()

    def test_exact_session_filter_is_distinct_from_identity_for_both_tools(self):
        selected = ' ' + '会话' * 127 + ' '
        with patch.object(minimax_usage, 'query_summary', return_value={}) as query:
            for tool in ('usage_summary', 'token_usage'):
                for opts in ({}, {'group': 'sessions'}, {'group': 'records', 'sort': 'last_ms'}):
                    args = dict(session_exact=selected, range='project', project_id='10', days=2, **opts)
                    req = request('insights', **args)
                    req['params']['name'] = tool
                    self.assertFalse(mcp.dispatch(req)['result']['isError'])
                    query.assert_called_once_with('insights', '本地-1', **args)
                    query.reset_mock()
                for value in (None, 1, True, [], '', '   ', 'a\nb', 'x' * 257, 'x\0'):
                    req = request('insights', session_exact=value)
                    req['params']['name'] = tool
                    self.assertEqual(mcp.dispatch(req)['error']['code'], -32602)
            for scope in ('dashboard', 'speed', 'session', 'today', 'models'):
                self.assertEqual(mcp.dispatch(request(scope, session_exact='1'))['error']['code'], -32602)
            query.assert_not_called()

    def test_agent_turn_and_verified_main_filters_are_only_available_on_insights(self):
        child = ' ' + '子代理' * 84 + '-A '
        with patch.object(minimax_usage, 'query_summary', return_value={}) as query:
            for tool in (mcp.TOOL, mcp.HISTORY_TOOL):
                properties = tool['inputSchema']['properties']
                self.assertEqual(properties['main_only']['enum'], [True])
                for key in ('agent_exact', 'turn_exact'):
                    self.assertEqual(properties[key]['maxLength'], 256)
                for options in (dict(agent_exact=child), dict(main_only=True), dict(turn_exact='轮')):
                    for group in (*minimax_usage.RANK_GROUPS, None):
                        args = dict(range='session', session_exact='root', project_id='7', days=1,
                                    models=['DS'], search='DS', turn_exact=' 轮-A ')
                        args.update(options)
                        if group:
                            args.update(group=group, sort='samples', limit=5)
                        req = request('insights', **args)
                        req['params']['name'] = tool['name']
                        self.assertFalse(mcp.dispatch(req)['result']['isError'])
                        query.assert_called_once_with('insights', '本地-1', **args)
                        query.reset_mock()
                invalid = [dict(main_only=True, agent_exact='child'), dict(main_only=None), dict(main_only=0),
                           dict(main_only=1), dict(main_only=False), dict(main_only='true')]
                invalid += [{key: value} for key in ('agent_exact', 'turn_exact')
                            for value in ('', '   ', 'a\nb', 'X' * 257, 'x\0', 1, True, [], None)]
                for args in invalid:
                    req = request('insights', **args)
                    req['params']['name'] = tool['name']
                    self.assertEqual(mcp.dispatch(req)['error']['code'], -32602, args)
            for scope in ('dashboard', 'resources', 'session', 'speed', 'today'):
                for option in (dict(agent_exact='child'), dict(main_only=True), dict(turn_exact='t')):
                    self.assertEqual(mcp.dispatch(request(scope, **option))['error']['code'], -32602)
            query.assert_not_called()
            for exc, code in ((minimax_usage.AgentUnavailable, 'agent_unavailable'),
                              (minimax_usage.TurnUnavailable, 'turn_unavailable')):
                query.side_effect = exc('PRIVATE')
                result = mcp.dispatch(request('insights', main_only=True))['result']
                self.assertTrue(result['isError'])
                self.assertEqual(json.loads(result['content'][0]['text'])['error'], code)
                self.assertNotIn('PRIVATE', str(result))

    def test_insights_hidden_cost_forwarding_and_restricted_sorting(self):
        with patch.object(minimax_usage, 'query_summary', return_value={}) as query:
            for tool in ('usage_summary', 'token_usage'):
                req = request('insights', show_cost=False)
                req['params']['name'] = tool
                self.assertFalse(mcp.dispatch(req)['result']['isError'])
                query.assert_called_once_with('insights', '本地-1', show_cost=False)
                query.reset_mock()
            for options in (dict(show_cost='false'), dict(show_cost=0), dict(show_cost=False, group='cost'),
                            dict(show_cost=False, group='records', sort='actual'),
                            dict(show_cost=False, group='models', sort='cost')):
                self.assertEqual(mcp.dispatch(request('insights', **options))['error']['code'], -32602)
            query.assert_not_called()

    def test_invalid_insights_and_legacy_arguments_refused_before_opening_database(self):
        invalid = [request('insights', **options) for options in (
            dict(days=True), dict(days=0), dict(days=367), dict(limit=51), dict(range='remote'),
            dict(search='\n'), dict(search='x' * 129), dict(after=[False, 1]), dict(after=[1, 2**53]),
            dict(after=[1]), dict(after=None), dict(after=[0, -1]), dict(path='db'))]
        invalid += [request('session', days=7), request('dashboard', range='all'), request('speed', after=[0, 1])]
        for args in ({'scope': 'git'}, {'scope': 'quota'}, {'scope': 'current'}, {'scope': 'workspace:.'},
                     {'scope': 'week', 'host': 'zcode'}, {'scope': 'days:367'}, {'scope': 'models:367'}, {'scope': 'today', 'sql': 'SELECT'}):
            value = request()
            value['params'] = {'name': 'token_usage', 'arguments': args}
            invalid.append(value)
        with patch.object(minimax_usage, 'open_reader') as reader, patch.object(mcp, 'usage_summary') as query:
            for value in invalid:
                self.assertEqual(mcp.dispatch(value)['error']['code'], -32602, value)
            reader.assert_not_called()
            query.assert_not_called()


    def test_windows_supplementary_counters_validate_and_fail_open(self):
        import ctypes
        from ctypes import wintypes
        from unittest.mock import Mock

        class Empty:
            pass

        kernel = Mock()
        kernel.GetTickCount64.return_value = 12_345_678
        self.assertEqual(mcp._windows_uptime(kernel), 12345)
        for bad in (-1, True, 1.5, '123', None, 2**53 * 1000):
            kernel.GetTickCount64.return_value = bad
            self.assertIsNone(mcp._windows_uptime(kernel), bad)
        kernel.GetTickCount64.side_effect = OSError('PRIVATE')
        self.assertIsNone(mcp._windows_uptime(kernel))
        self.assertIsNone(mcp._windows_uptime(Empty()))

        kernel = Mock()
        kernel.CreateToolhelp32Snapshot.return_value = 321
        kernel.Process32FirstW.return_value = 1
        kernel.Process32NextW.side_effect = [1, 1, 0]
        self.assertEqual(mcp._windows_process_count(kernel), 3)
        kernel.CloseHandle.assert_called_once_with(321)
        self.assertEqual(kernel.CreateToolhelp32Snapshot.call_args.args, (2, 0))
        kernel.CloseHandle.reset_mock()
        kernel.Process32FirstW.return_value = 0
        self.assertIsNone(mcp._windows_process_count(kernel))
        kernel.CloseHandle.assert_called_once_with(321)
        kernel = Mock()
        kernel.CreateToolhelp32Snapshot.return_value = 7
        kernel.Process32FirstW.return_value = 1
        kernel.Process32NextW.side_effect = RuntimeError('PRIVATE')
        self.assertIsNone(mcp._windows_process_count(kernel))
        kernel.CloseHandle.assert_called_once_with(7)
        kernel = Mock()
        kernel.CreateToolhelp32Snapshot.side_effect = OSError('PRIVATE')
        self.assertIsNone(mcp._windows_process_count(kernel))
        for bad in (None, 0, -1, ctypes.c_void_p(-1).value, wintypes.HANDLE(-1)):
            kernel = Mock()
            kernel.CreateToolhelp32Snapshot.return_value = bad
            self.assertIsNone(mcp._windows_process_count(kernel), bad)
            kernel.CloseHandle.assert_not_called()
            kernel.Process32FirstW.assert_not_called()
        self.assertIsNone(mcp._windows_process_count(Mock()))

        def battery_kernel(ac, flag, percent, ok=1):
            kernel = Mock()
            def fill(ptr):
                raw = ctypes.cast(ptr, ctypes.POINTER(ctypes.c_ubyte * 12)).contents
                raw[0], raw[1], raw[2], raw[3] = ac, flag, percent, 0
                return ok
            kernel.GetSystemPowerStatus.side_effect = fill
            return kernel

        self.assertEqual(mcp._windows_battery(battery_kernel(1, 8, 85)), (85, 1, 1))
        self.assertEqual(mcp._windows_battery(battery_kernel(0, 2, 50)), (50, 0, 0))
        self.assertEqual(mcp._windows_battery(battery_kernel(1, 1, 100)), (100, 1, 0))
        self.assertEqual(mcp._windows_battery(battery_kernel(255, 0, 20)), (20, None, 0))
        for args in ((1, 128, 50), (1, 255, 50), (1, 8, 101), (1, 8, 255), (1, 0, 50, 0)):
            self.assertEqual(mcp._windows_battery(battery_kernel(*args)), (None, None, None))
        kernel = Mock()
        kernel.GetSystemPowerStatus.side_effect = OSError('PRIVATE')
        self.assertEqual(mcp._windows_battery(kernel), (None, None, None))
        self.assertEqual(mcp._windows_battery(Empty()), (None, None, None))

        def io_kernel(read_value, write_value, ok=1, fail=False):
            kernel = Mock()
            kernel.GetCurrentProcess.return_value = 77
            def fill(handle, ptr):
                if fail:
                    raise OSError('PRIVATE')
                raw = ctypes.cast(ptr, ctypes.POINTER(ctypes.c_uint64 * 6)).contents
                for index in range(6):
                    raw[index] = 0
                raw[3], raw[4] = read_value, write_value
                return ok
            kernel.GetProcessIoCounters.side_effect = fill
            return kernel

        kernel = io_kernel(4096, 8192)
        self.assertEqual(mcp._windows_process_io(kernel), (4096, 8192))
        self.assertEqual(kernel.GetProcessIoCounters.call_args.args[0], 77)
        self.assertEqual(mcp._windows_process_io(io_kernel(2**53, 5)), (None, 5))
        self.assertEqual(mcp._windows_process_io(io_kernel(5, 2**53)), (5, None))
        self.assertEqual(mcp._windows_process_io(io_kernel(2**64 - 1, 2**64 - 1)), (None, None))
        self.assertEqual(mcp._windows_process_io(io_kernel(0, 0)), (0, 0))
        self.assertEqual(mcp._windows_process_io(io_kernel(1, 2, 0)), (None, None))
        self.assertEqual(mcp._windows_process_io(io_kernel(1, 2, fail=True)), (None, None))
        self.assertEqual(mcp._windows_process_io(Empty()), (None, None))
        self.assertEqual(mcp._windows_battery(Mock()), (None, None, None))
        self.assertEqual(mcp._windows_process_io(Mock()), (None, None))

    def test_resources_include_local_supplements_and_cache_copy(self):
        import ctypes
        clock = [1_000_000_000]
        stages = [((2, 10), 0), ((4, 20), 100_000_000)]

        def cpu_sample(_kernel):
            ticks, used = stages.pop(0)
            return (clock[0], ticks, used, 2)

        def sleep(seconds):
            clock[0] += round(seconds * 1_000_000_000)

        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), \
                patch.object(mcp.time, 'monotonic_ns', side_effect=lambda: clock[0]), \
                patch.object(mcp.time, 'sleep', side_effect=sleep), \
                patch.object(mcp, '_cpu_sample', side_effect=cpu_sample), \
                patch.object(mcp, '_windows_memory', return_value=(200, 200)), \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 500)), \
                patch.object(mcp, '_windows_working_set', return_value=42), \
                patch.object(mcp, '_windows_extra_disks', return_value=[]), \
                patch.object(mcp, '_windows_drive_disk', return_value=None), \
                patch.object(mcp, '_windows_uptime', return_value=90061) as uptime, \
                patch.object(mcp, '_windows_process_count', return_value=123) as processes, \
                patch.object(mcp, '_windows_battery', return_value=(85, 1, 1)) as battery, \
                patch.object(mcp, '_windows_process_io', return_value=(2048, 1024)) as io, \
                patch.object(mcp, '_windows_gpu_percent', return_value=12.3) as gpu:
            first = mcp._resources()
            self.assertEqual((first['uptime_seconds'], first['process_count']), (90061, 123))
            self.assertEqual((first['battery_percent'], first['battery_plugged'], first['battery_charging']),
                             (85, 1, 1))
            self.assertEqual((first['plugin_io_read_bytes'], first['plugin_io_write_bytes']), (2048, 1024))
            self.assertEqual(first['gpu_percent'], 12.3)
            self.assertEqual(first['quality'], 'measured')
            self.assertIsNotNone(first['sampled_at_ms'])
            self.assertNotIn('PRIVATE', mcp._json(first))
            clock[0] += 50_000_000
            cached = mcp._resources()
            self.assertEqual(cached, first)
            cached['process_count'] = 0
            cached['battery_percent'] = 0
            cached['plugin_io_write_bytes'] = 0
            cached['gpu_percent'] = -1
            self.assertEqual(mcp._resources(), first)
            self.assertEqual((uptime.call_count, processes.call_count, battery.call_count, io.call_count,
                              gpu.call_count), (1, 1, 1, 1, 1))
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, None, 0, 2), (100_000_000, None, 0, 2)]), \
                patch.object(mcp, '_windows_memory', return_value=None), \
                patch.object(mcp, '_windows_system_disk', return_value=None), \
                patch.object(mcp, '_windows_system_drive', return_value=None), \
                patch.object(mcp, '_windows_extra_disks', return_value=[]), \
                patch.object(mcp, '_windows_working_set', return_value=None), \
                patch.object(mcp, '_windows_uptime', return_value=3600), \
                patch.object(mcp, '_windows_process_count', return_value=5), \
                patch.object(mcp, '_windows_battery', return_value=(None, None, None)), \
                patch.object(mcp, '_windows_process_io', return_value=(0, None)), \
                patch.object(mcp, '_windows_gpu_percent', return_value=None):
            sample = mcp._resources()
            self.assertEqual(sample['quality'], 'partial')
            self.assertIsNotNone(sample['sampled_at_ms'])
            self.assertEqual((sample['uptime_seconds'], sample['process_count']), (3600, 5))
            self.assertEqual((sample['plugin_io_read_bytes'], sample['plugin_io_write_bytes']), (0, None))
            self.assertEqual((sample['battery_percent'], sample['battery_plugged'], sample['battery_charging']),
                             (None, None, None))
            self.assertIsNone(sample['gpu_percent'])
        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', create=True), patch.object(mcp.time, 'sleep'), \
                patch.object(mcp, '_cpu_sample', side_effect=[(0, None, None, 2), (100_000_000, None, None, 2)]), \
                patch.object(mcp, '_windows_memory', return_value=None), \
                patch.object(mcp, '_windows_system_disk', return_value=None), \
                patch.object(mcp, '_windows_system_drive', return_value=None), \
                patch.object(mcp, '_windows_extra_disks', return_value=[]), \
                patch.object(mcp, '_windows_working_set', return_value=None), \
                patch.object(mcp, '_windows_uptime', return_value=None), \
                patch.object(mcp, '_windows_process_count', return_value=None), \
                patch.object(mcp, '_windows_battery', return_value=(None, None, None)), \
                patch.object(mcp, '_windows_process_io', return_value=(None, None)), \
                patch.object(mcp, '_windows_io_rates', return_value=(None, None, None, None)), \
                patch.object(mcp, '_windows_gpu_percent', return_value=42.5):
            only_gpu = mcp._resources()
            self.assertEqual(only_gpu['quality'], 'partial')
            self.assertIsNotNone(only_gpu['sampled_at_ms'])
            self.assertEqual(only_gpu['gpu_percent'], 42.5)
            for name in ('cpu_percent', 'memory_percent', 'disk_percent', 'plugin_cpu_percent', 'plugin_memory_bytes'):
                self.assertIsNone(only_gpu[name])
        clean = mcp._sanitize_resources(dict(local=True, gpu_percent=12.3, uptime_seconds=3600, process_count=5,
                                             battery_percent=85, battery_plugged=1, battery_charging=0,
                                             plugin_io_read_bytes=2048, plugin_io_write_bytes=1024,
                                             disk_read_bytes_per_sec=4096, disk_write_bytes_per_sec=8192,
                                             network_rx_bytes_per_sec=1024, network_tx_bytes_per_sec=512,
                                             extra_disk_volumes=[dict(used_percent=40, free_bytes=60, total_bytes=100,
                                                                      path='PRIVATE')]))
        self.assertEqual((clean['gpu_percent'], clean['uptime_seconds'], clean['process_count']), (12.3, 3600, 5))
        self.assertEqual((clean['battery_percent'], clean['battery_plugged'], clean['battery_charging']), (85, 1, 0))
        self.assertEqual((clean['plugin_io_read_bytes'], clean['plugin_io_write_bytes']), (2048, 1024))
        self.assertEqual((clean['disk_read_bytes_per_sec'], clean['disk_write_bytes_per_sec'],
                          clean['network_rx_bytes_per_sec'], clean['network_tx_bytes_per_sec']), (4096, 8192, 1024, 512))
        self.assertNotIn('PRIVATE', mcp._json(clean))


    def _fake_pdh(self, *, query_status=0, collect_status=0, disk_read=0.0, disk_write=0.0,
                  rx_paths=(), rx_values=(), tx_paths=(), tx_values=(), gpu_paths=(), gpu_values=(),
                  expand_status=0, add_fail=(), fail_paths=(), cstatus_invalid=()):
        import ctypes
        from unittest.mock import Mock

        pdh = Mock()
        counters = {}
        next_handle = [100]
        calls = {'open': 0, 'close': 0, 'collect': 0, 'add': [], 'expand': []}
        rx_list = list(rx_paths)
        tx_list = list(tx_paths)
        gpu_list = list(gpu_paths)
        values = dict(zip(rx_list, rx_values))
        values.update(dict(zip(tx_list, tx_values)))
        values.update(dict(zip(gpu_list, gpu_values)))
        values[self.disk_read_path()] = disk_read
        values[self.disk_write_path()] = disk_write

        def open_fn(source, user, query_ptr):
            calls['open'] += 1
            if query_status == 0:
                query_ptr._obj.value = 501
            return query_status

        def add_fn(query, path, user, counter_ptr):
            calls['add'].append(path)
            if path in add_fail:
                return 5
            handle = next_handle[0]
            next_handle[0] += 1
            counter_ptr._obj.value = handle
            counters[handle] = path
            return 0

        def expand_fn(source, wildcard, buf, size_ptr, flags):
            calls['expand'].append(wildcard)
            if expand_status:
                return expand_status
            if 'GPU Engine' in wildcard:
                paths = gpu_list
            elif 'Received' in wildcard:
                paths = rx_list
            else:
                paths = tx_list
            raw = '\x00'.join(paths) + '\x00\x00'
            if buf is None:
                size_ptr._obj.value = len(raw)
                return 0x800007D2
            addr = buf.value if isinstance(buf, ctypes.c_void_p) else ctypes.addressof(buf)
            data = raw.encode('utf-16-le')
            ctypes.memmove(addr, data, len(data))
            length_ptr = size_ptr
            length_ptr._obj.value = len(raw)
            return 0

        collect_sequence = list(collect_status) if isinstance(collect_status, list) else None

        def collect_fn(query):
            calls['collect'] += 1
            if collect_sequence is not None:
                return collect_sequence.pop(0) if collect_sequence else 0
            return collect_status

        def close_fn(query):
            calls['close'] += 1
            return 0

        def formatted_fn(counter, fmt, type_ptr, value_ptr):
            handle = counter.value if isinstance(counter, ctypes.c_void_p) else int(counter)
            path = counters.get(handle, '')
            if path in fail_paths:
                return 5
            value = value_ptr._obj
            if path in cstatus_invalid:
                value.CStatus = 0xC0000BC6
            else:
                value.CStatus = 0
                value.doubleValue = float(values.get(path, 0.0))
            return 0

        pdh.PdhOpenQueryW.side_effect = open_fn
        pdh.PdhAddEnglishCounterW.side_effect = add_fn
        pdh.PdhExpandWildCardPathW.side_effect = expand_fn
        pdh.PdhCollectQueryData.side_effect = collect_fn
        pdh.PdhCloseQuery.side_effect = close_fn
        pdh.PdhGetFormattedCounterValue.side_effect = formatted_fn
        return pdh, calls

    @staticmethod
    def disk_read_path():
        return '\\PhysicalDisk(_Total)\\Disk Read Bytes/sec'

    @staticmethod
    def disk_write_path():
        return '\\PhysicalDisk(_Total)\\Disk Write Bytes/sec'

    def test_pdh_io_rates_collect_baseline_sum_and_sanitize(self):
        import ctypes
        from unittest.mock import Mock

        rx1 = '\\\\HOST\\Network Interface(eth0)\\Bytes Received/sec'
        rx2 = '\\\\HOST\\Network Interface(eth1)\\Bytes Received/sec'
        tx1 = '\\\\HOST\\Network Interface(eth0)\\Bytes Sent/sec'
        pdh, calls = self._fake_pdh(
            disk_read=1234.4, disk_write=5678.6,
            rx_paths=(rx1, rx2), rx_values=(100.4, 200.4),
            tx_paths=(tx1,), tx_values=(32768.0,))
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh) as windll:
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual((calls['open'], calls['collect'], calls['close']), (1, 1, 0))
            self.assertEqual(mcp._windows_io_rates(), (1234, 5679, 301, 32768))
            self.assertEqual((calls['open'], calls['collect'], calls['close']), (1, 2, 0))
            windll.assert_called_once_with('pdh', use_last_error=True)
            added = calls['add']
            self.assertEqual(added[:2], [self.disk_read_path(), self.disk_write_path()])
            self.assertIn(rx1, added)
            self.assertIn(rx2, added)
            self.assertIn(tx1, added)
            self.assertIsNotNone(mcp._PDH_IO_STATE)
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=self._fake_pdh(
                    disk_read=-1, disk_write=float('nan'),
                    rx_paths=(rx1, rx2), rx_values=(float('inf'), 50.0),
                    tx_paths=(tx1,), tx_values=(2**53,))[0]):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(mcp._windows_io_rates(), (None, None, 50, None))
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=self._fake_pdh(
                    disk_read=2**53 - 0.4, disk_write=0,
                    rx_paths=(rx1, rx2), rx_values=(100.0, 200.0),
                    tx_paths=(tx1,), tx_values=(2**53 - 1,))[0]):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(mcp._windows_io_rates(), (None, 0, 300, 2**53 - 1))
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=self._fake_pdh(
                    rx_paths=(rx1, rx2), rx_values=(100.0, 200.0),
                    tx_paths=(tx1,), tx_values=(32768.0,), fail_paths=(rx1,))[0]):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(mcp._windows_io_rates(), (0, 0, 200, 32768))
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=self._fake_pdh(
                    rx_paths=(rx1,), rx_values=(100.0,),
                    tx_paths=(tx1,), tx_values=(10.0,), add_fail=(tx1,))[0]):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(mcp._windows_io_rates(), (0, 0, 100, None))
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=self._fake_pdh(
                    rx_paths=(rx1,), rx_values=(100.0,), cstatus_invalid=(rx1,))[0]):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(mcp._windows_io_rates(), (0, 0, None, None))

    def test_pdh_io_rates_fail_open_non_windows_and_resources_cache(self):
        import ctypes
        from unittest.mock import Mock

        rx1 = '\\\\HOST\\Network Interface(eth0)\\Bytes Received/sec'
        pdh, calls = self._fake_pdh(query_status=5)
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual((calls['open'], calls['close'], calls['collect']), (1, 0, 0))
        pdh, calls = self._fake_pdh(collect_status=[0, 5], rx_paths=(rx1,), rx_values=(10.0,))
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(calls['close'], 1)
            self.assertIsNone(mcp._PDH_IO_STATE)
        pdh, calls = self._fake_pdh(add_fail=(self.disk_read_path(), self.disk_write_path()), rx_paths=())
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(calls['close'], 1)
            self.assertIsNone(mcp._PDH_IO_STATE)
        pdh, calls = self._fake_pdh(expand_status=5, disk_read=123.0)
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            self.assertEqual(mcp._windows_io_rates(), (123, 0, None, None))
        windll = Mock()
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'linux'), \
                patch.object(ctypes, 'WinDLL', windll):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
            windll.assert_not_called()
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', side_effect=OSError('PRIVATE')):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))
        from types import SimpleNamespace
        pdh = SimpleNamespace()
        with patch.object(mcp, '_PDH_IO_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertEqual(mcp._windows_io_rates(), (None, None, None, None))

        clock = [1_000_000_000]

        def sleep(seconds):
            clock[0] += round(seconds * 1_000_000_000)

        stages = [((2, 10), 0), ((4, 20), 100_000_000)]

        def cpu_sample(_kernel):
            ticks, used = stages.pop(0)
            return (clock[0], ticks, used, 2)

        with patch.object(mcp, '_RESOURCE_LAST', None), patch.object(mcp, '_PDH_IO_STATE', None), \
                patch.object(sys, 'platform', 'win32'), patch.object(ctypes, 'WinDLL', create=True), \
                patch.object(mcp.time, 'monotonic_ns', side_effect=lambda: clock[0]), \
                patch.object(mcp.time, 'sleep', side_effect=sleep), \
                patch.object(mcp, '_cpu_sample', side_effect=cpu_sample), \
                patch.object(mcp, '_windows_memory', return_value=(200, 200)), \
                patch.object(mcp, '_windows_system_disk', return_value=(1000, 500)), \
                patch.object(mcp, '_windows_working_set', return_value=42), \
                patch.object(mcp, '_windows_extra_disks', return_value=[]), \
                patch.object(mcp, '_windows_drive_disk', return_value=None), \
                patch.object(mcp, '_windows_io_rates', return_value=(4096, 8192, 1024, 512)) as rates:
            first = mcp._resources()
            self.assertEqual((first['disk_read_bytes_per_sec'], first['disk_write_bytes_per_sec'],
                              first['network_rx_bytes_per_sec'], first['network_tx_bytes_per_sec']),
                             (4096, 8192, 1024, 512))
            self.assertEqual(first['quality'], 'measured')
            self.assertIsNotNone(first['sampled_at_ms'])
            clock[0] += 50_000_000
            cached = mcp._resources()
            self.assertEqual(cached, first)
            cached['disk_read_bytes_per_sec'] = -1
            cached['network_tx_bytes_per_sec'] = 0
            self.assertEqual(mcp._resources(), first)
            self.assertEqual(rates.call_count, 1)
            self.assertNotIn('PRIVATE', mcp._json(first))

    def test_pdh_gpu_percent_uses_max_3d_counter_and_baseline(self):
        import ctypes
        gpu_a = r'\GPU Engine(pid_100_luid_0x0_phys_0_eng_0_engtype_3D)\Utilization Percentage'
        gpu_b = r'\GPU Engine(pid_200_luid_0x0_phys_0_eng_1_engtype_3d)\Utilization Percentage'
        gpu_c = r'\GPU Engine(pid_300_luid_0x0_phys_0_eng_2_ENGTYPE_3D)\Utilization Percentage'
        video = r'\GPU Engine(pid_400_luid_0x0_phys_0_eng_3_engtype_VideoDecode)\Utilization Percentage'
        copy = r'\GPU Engine(pid_500_luid_0x0_phys_0_eng_4_engtype_Copy)\Utilization Percentage'
        pdh, calls = self._fake_pdh(
            gpu_paths=(gpu_a, gpu_b, gpu_c, gpu_b.upper(), video, copy),
            gpu_values=(12.34, 47.86, 5.04, 99.0, 100.0, 100.0))
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh) as windll:
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertEqual((calls['open'], calls['collect'], calls['close']), (1, 1, 0))
            self.assertEqual(mcp._windows_gpu_percent(), 47.9)
            self.assertEqual((calls['open'], calls['collect'], calls['close']), (1, 2, 0))
            self.assertIn(r'\GPU Engine(*)\Utilization Percentage', calls['expand'])
            self.assertEqual(calls['add'], [gpu_a, gpu_b, gpu_c])
            windll.assert_called_once_with('pdh', use_last_error=True)
            self.assertIsNotNone(mcp._PDH_GPU_STATE)

        bad_paths = tuple(f'\\GPU Engine(pid_{i}_engtype_3D)\\Utilization Percentage' for i in range(1, 8))
        pdh, _ = self._fake_pdh(gpu_paths=bad_paths,
                                gpu_values=(float('nan'), -1.0, 100.01, float('inf'), 2**53, 55.57, 0.0))
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertEqual(mcp._windows_gpu_percent(), 55.6)
        pdh, _ = self._fake_pdh(gpu_paths=bad_paths[:7],
                                gpu_values=(float('nan'), -1.0, 100.01, float('inf'), 2**53, float('-inf'), 101.0))
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertIsNone(mcp._windows_gpu_percent())
        pdh, _ = self._fake_pdh(gpu_paths=(gpu_a, gpu_b), gpu_values=(0.0, -1.0))
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertEqual(mcp._windows_gpu_percent(), 0.0)

    def test_pdh_gpu_percent_fail_open_resets_and_non_windows(self):
        import ctypes
        from unittest.mock import Mock
        from types import SimpleNamespace
        gpu = r'\GPU Engine(pid_1_luid_0x0_phys_0_eng_0_engtype_3D)\Utilization Percentage'
        pdh, calls = self._fake_pdh(collect_status=[0, 5], gpu_paths=(gpu,), gpu_values=(10.0,))
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertEqual(calls['close'], 1)
            self.assertIsNone(mcp._PDH_GPU_STATE)
        pdh, calls = self._fake_pdh(gpu_paths=(gpu.replace('3D', 'Copy'),), gpu_values=(50.0,))
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertEqual((calls['open'], calls['close'], calls['collect'], calls['add']), (1, 1, 0, []))
            self.assertIsNone(mcp._PDH_GPU_STATE)
        pdh, calls = self._fake_pdh(query_status=5)
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertEqual((calls['open'], calls['close'], calls['collect']), (1, 0, 0))
        pdh, calls = self._fake_pdh(expand_status=5)
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertEqual((calls['close'], calls['collect'], calls['add']), (1, 0, []))
        pdh, calls = self._fake_pdh(gpu_paths=(gpu,), gpu_values=(10.0,), add_fail=(gpu,))
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=pdh):
            self.assertIsNone(mcp._windows_gpu_percent())
            self.assertEqual((calls['close'], calls['collect'], calls['add']), (1, 0, [gpu]))
        windll = Mock()
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'linux'), \
                patch.object(ctypes, 'WinDLL', windll):
            self.assertIsNone(mcp._windows_gpu_percent())
            windll.assert_not_called()
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', side_effect=OSError('PRIVATE')):
            self.assertIsNone(mcp._windows_gpu_percent())
        with patch.object(mcp, '_PDH_GPU_STATE', None), patch.object(sys, 'platform', 'win32'), \
                patch.object(ctypes, 'WinDLL', return_value=SimpleNamespace()):
            self.assertIsNone(mcp._windows_gpu_percent())


class GitTests(unittest.TestCase):
    def test_changes_classify_without_file_names_or_extra_queries(self):
        self.assertEqual(mcp._changes(b'MM file\n?? other\nUU conflict\nA  new\n D deleted\n'),
                         dict(changed=5, staged=2, unstaged=2, untracked=1, conflicts=1))

    def test_binding_required_and_mismatch_rejected(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, environment(Path(temp)), clear=True), \
                patch.object(subprocess, "run") as run:
            root = Path(temp).resolve()
            (root / ".git").mkdir()
            os.environ["ZUSAGE_MINIMAX_GIT_ROOT"] = str(root)
            self.assertFalse(summary("git")["ok"])
            os.environ["ZUSAGE_MINIMAX_GIT_SESSION"] = "other"
            self.assertFalse(summary("git")["ok"])
            run.assert_not_called()
            with patch.object(shutil, "which", return_value=str(root / "git")):
                run.return_value.stdout = b"/wrong-root\n/wrong-root/.git\n"
                self.assertEqual(summary("git", "other")["error"], "git_unavailable")
                self.assertEqual(run.call_count, 1)

    @unittest.skipUnless(shutil.which("git"), "Git executable required for local fixture")
    def test_real_bound_local_repository_without_committing(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, environment(Path(temp)), clear=True):
            root = Path(temp).resolve() / "workspace"
            os.environ.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                              ZUSAGE_MINIMAX_GIT_ROOT=str(root), ZUSAGE_MINIMAX_GIT_SESSION="local")
            subprocess.run(["git", "init", "-q", "-b", "main", str(root)], capture_output=True, check=True,
                           timeout=5, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            (root / "a.txt").touch()
            (root / "b.txt").touch()
            os.environ.update(GIT_DIR="invalid", GIT_WORK_TREE="invalid", ZUSAGE_MINIMAX_CN_KEY="fixture-only")
            with patch.object(subprocess, "run", wraps=subprocess.run) as run:
                self.assertEqual(summary("git", "local")["data"], dict(branch='main', changed=2,
                                 staged=0, unstaged=0, untracked=2, conflicts=0, added=0, deleted=0,
                                 ahead=None, behind=None, worktree=False, detached=False))
                for call in run.call_args_list:
                    self.assertNotIn("ZUSAGE_MINIMAX_CN_KEY", call.kwargs["env"])
                    self.assertNotIn("GIT_DIR", call.kwargs["env"])
                    self.assertEqual(call.kwargs["env"]["GIT_OPTIONAL_LOCKS"], "0")

    def test_untrusted_worktree_pointer_and_invalid_counts(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, environment(Path(temp)), clear=True):
            root = Path(temp).resolve()
            os.environ.update(ZUSAGE_MINIMAX_GIT_ROOT=str(root), ZUSAGE_MINIMAX_GIT_SESSION='A')
            metadata = root / 'other' / '.git' / 'worktrees' / 'linked'
            metadata.mkdir(parents=True)
            (root / '.git').write_text('gitdir: ' + str(metadata), encoding='utf-8')
            (metadata / 'commondir').write_text('../..', encoding='utf-8')
            (metadata / 'gitdir').write_text(str(root / 'other' / '.git'), encoding='utf-8')
            with patch.object(subprocess, 'run') as run:
                self.assertEqual(summary('git', 'A')['error'], 'git_unavailable')
                run.assert_not_called()
        self.assertEqual(mcp._line_counts(b'1\t2\twith\ttab\0-\t-\tbinary\0'), (1, 2))
        self.assertEqual(mcp._line_counts(b'invalid\0'), (None, None))

    def test_multi_repo_rejects_malformed_bindings_and_untrusted_arguments(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, environment(Path(temp)), clear=True), \
                patch.object(subprocess, 'run') as run:
            root = Path(temp).resolve()
            os.environ.update(ZUSAGE_MINIMAX_GIT_ROOT=str(root), ZUSAGE_MINIMAX_GIT_SESSION='local')
            for binding in ('', 'false', '{}', '[]', 'broken', 'x' * 8193, json.dumps(['.'] * 9),
                            json.dumps(['../outside', 'C:/foreign', '/root', 'part/../other', '.git', '//network/share']),
                            json.dumps([None, '', 'NUL.txt', 'bad\n', 1, 'a' * 129])):
                os.environ['ZUSAGE_MINIMAX_GIT_REPOS'] = binding
                self.assertEqual(summary('git', 'local')['error'], 'git_unavailable')
            for arg in ('repos', 'repo', 'root', 'path', 'command'):
                self.assertEqual(mcp.dispatch(request('git', 'local', **{arg: 'test'}))['error']['code'], -32602)
            run.assert_not_called()

    @unittest.skipUnless(shutil.which('git'), 'Git executable required for isolated fixture')
    def test_multi_repo_explicit_subset_aggregation_failures_and_read_only(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, environment(Path(temp)), clear=True):
            root = Path(temp).resolve()
            configured = ['服务', 'web/ui', '服务/', 'web\\ui', 'missing', '../outside', 'filter']
            os.environ.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL='',
                              GIT_TERMINAL_PROMPT='0', ZUSAGE_MINIMAX_GIT_ROOT=str(root),
                              ZUSAGE_MINIMAX_GIT_SESSION='local', ZUSAGE_MINIMAX_GIT_REPOS=json.dumps(configured))
            for folder, branch in [('服务', 'main'), ('web/ui', 'preview'), ('filter', 'filtered'), ('other', 'ignored')]:
                repo = root / folder
                repo.mkdir(parents=True)
                subprocess.run(['git', 'init', '-q', '-b', branch], cwd=repo, check=True, timeout=5,
                               capture_output=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                (repo / 'private-file.txt').write_bytes(b'first\nsecond\n')
            subprocess.run(['git', 'add', '--', 'private-file.txt'], cwd=root / '服务', check=True, timeout=5,
                           capture_output=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            with (root / 'filter' / '.git' / 'config').open('a', encoding='utf-8') as stream:
                stream.write('\n[filter "local"]\n\tclean = disabled-fixture\n')
            def snapshot():
                return {item.relative_to(root): (item.read_bytes(), item.stat().st_mtime_ns)
                        for item in root.rglob('*') if item.is_file()}

            initial = snapshot()
            with patch.object(subprocess, 'run', wraps=subprocess.run) as run:
                self.assertFalse(summary('git', 'wrong')['ok'])
                run.assert_not_called()
                response = summary('git', 'local')
                self.assertTrue(response['ok'], response)
                result = response['data']
                self.assertEqual((result['repo_count'], result['success_count'], result['failed_count']), (5, 2, 3))
                self.assertEqual([item['name'] for item in result['repos']], ['服务', 'web/ui', 'missing', '#6', 'filter'])
                self.assertEqual([item['branch'] for item in result['repos'] if item['ok']], ['main', 'preview'])
                self.assertEqual((result['changed'], result['staged'], result['untracked']), (2, 1, 1))
                self.assertEqual((result['added'], result['deleted'], result['ahead'], result['behind']), (2, 0, None, None))
                self.assertFalse(result['worktree'])
                for private in ('private-file', str(root), 'outside', 'ignored', 'disabled-fixture'):
                    self.assertNotIn(private, str(result))
                for call in run.call_args_list:
                    argv = call.args[0]
                    self.assertNotIn(str(root / 'other'), argv)
                    self.assertIn('core.fsmonitor=false', argv)
                    self.assertIn('core.hooksPath=' + os.devnull, argv)
                    self.assertEqual(call.kwargs['env']['GIT_ALLOW_PROTOCOL'], '')
                    self.assertEqual(call.kwargs['env']['GIT_OPTIONAL_LOCKS'], '0')
                    if str(root / 'filter') in argv:
                        self.assertIn('--no-includes', argv)
                        self.assertEqual(call.kwargs['stdout'], subprocess.DEVNULL)
            self.assertEqual(snapshot(), initial)

    def test_multi_repo_refuses_reparse_and_out_of_boundary_worktree_metadata(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, environment(Path(temp)), clear=True), \
                patch.object(subprocess, 'run') as run:
            base = Path(temp).resolve()
            root = base / 'workspace'
            root.mkdir()
            child = root / 'worktree'
            child.mkdir()
            target = base / 'unbound' / '.git' / 'worktrees' / 'name'
            target.mkdir(parents=True)
            (child / '.git').write_text('gitdir: ' + str(target), encoding='utf-8')
            (target / 'commondir').write_text('../..', encoding='utf-8')
            (target / 'gitdir').write_text(str(child / '.git'), encoding='utf-8')
            os.environ.update(ZUSAGE_MINIMAX_GIT_ROOT=str(root), ZUSAGE_MINIMAX_GIT_SESSION='local',
                              ZUSAGE_MINIMAX_GIT_REPOS='["worktree"]')
            self.assertEqual(summary('git', 'local')['error'], 'git_unavailable')
            (root / 'junction' / 'repo' / '.git').mkdir(parents=True)
            original_stat = Path.lstat
            def synthetic_reparse(path, *args, **kwargs):
                info = original_stat(path, *args, **kwargs)
                if path == root / 'junction':
                    return type('Metadata', (), dict(st_mode=info.st_mode, st_file_attributes=0x400))()
                return info
            os.environ['ZUSAGE_MINIMAX_GIT_REPOS'] = '["junction/repo"]'
            with patch.object(Path, 'lstat', synthetic_reparse):
                self.assertEqual(summary('git', 'local')['error'], 'git_unavailable')
            run.assert_not_called()

    @unittest.skipUnless(shutil.which('git'), 'Git executable required for isolated fixture')
    def test_local_tracking_and_linked_worktree_without_remote_or_user_repo(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, environment(Path(temp)), clear=True):
            home = Path(temp).resolve()
            root = home / 'local'
            root.mkdir()
            os.environ.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL='',
                              GIT_TERMINAL_PROMPT='0', ZUSAGE_MINIMAX_GIT_ROOT=str(root), ZUSAGE_MINIMAX_GIT_SESSION='A')

            def git(*args, payload=None, cwd=root):
                return subprocess.run(['git', *args], cwd=cwd, input=payload, capture_output=True, check=True,
                                      timeout=5, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)).stdout.strip()

            git('init', '-q', '-b', 'main')
            (root / 'tracked.txt').write_bytes(b'keep\nold\n')
            git('add', '--', 'tracked.txt')
            unborn = summary('git', 'A')['data']
            self.assertEqual((unborn['added'], unborn['deleted'], unborn['staged']), (2, 0, 1))
            tree = git('write-tree')

            def revision(label, parent=None):
                metadata = b'tree ' + tree + b'\n'
                if parent:
                    metadata += b'parent ' + parent + b'\n'
                actor = b'Fixture <fixture@example.invalid> 1700000000 +0000\n'
                metadata += b'author ' + actor + b'committer ' + actor + b'\n' + label + b'\n'
                return git('hash-object', '-w', '-t', 'commit', '--stdin', payload=metadata)

            base = revision(b'base')
            current = revision(b'local', base)
            upstream = revision(b'other', base)
            heads = root / '.git' / 'refs' / 'heads'
            (heads / 'main').write_bytes(current + b'\n')
            (heads / 'upstream').write_bytes(upstream + b'\n')
            git('config', '--local', 'branch.main.remote', '.')
            git('config', '--local', 'branch.main.merge', 'refs/heads/upstream')
            (root / 'tracked.txt').write_bytes(b'keep\nnew\nmore\n')
            (root / 'untracked.txt').write_bytes(b'not counted\n')
            result = summary('git', 'A')['data']
            self.assertEqual((result['ahead'], result['behind']), (1, 1))
            self.assertEqual((result['added'], result['deleted'], result['untracked']), (2, 1, 1))
            self.assertNotIn('tracked.txt', str(result))
            linked = home / 'linked'
            linked.mkdir()
            metadata = root / '.git' / 'worktrees' / 'linked'
            metadata.mkdir(parents=True)
            (linked / '.git').write_text('gitdir: ' + metadata.as_posix() + '\n', encoding='utf-8')
            (metadata / 'commondir').write_bytes(b'../..\n')
            (metadata / 'gitdir').write_text((linked / '.git').as_posix() + '\n', encoding='utf-8')
            (metadata / 'HEAD').write_bytes(current + b'\n')
            git('read-tree', 'HEAD', cwd=linked)
            (linked / 'tracked.txt').write_bytes(b'keep\n')
            os.environ['ZUSAGE_MINIMAX_GIT_ROOT'] = str(linked)
            status = summary('git', 'A')['data']
            self.assertTrue(status['worktree'])
            self.assertTrue(status['detached'])
            self.assertEqual((status['added'], status['deleted']), (0, 1))
            self.assertEqual((status['ahead'], status['behind']), (None, None))
            self.assertEqual(summary('git', 'wrong')['error'], 'git_unavailable')
            os.environ.update(ZUSAGE_MINIMAX_GIT_ROOT=str(home), ZUSAGE_MINIMAX_GIT_REPOS='["linked", "local"]')
            combined = summary('git', 'A')['data']
            self.assertEqual((combined['success_count'], combined['failed_count']), (2, 0))
            self.assertEqual((combined['added'], combined['deleted']), (2, 2))
            self.assertTrue(combined['worktree'])
            self.assertEqual([item['worktree'] for item in combined['repos']], [True, False])
            self.assertEqual([item['ahead'] for item in combined['repos']], [None, 1])
            self.assertIsNone(combined['ahead'])


def plan_body(**fields):
    return {"base_resp": {"status_code": 0}, "model_remains": [
        {"model_name": "other", "current_interval_status": 1, "current_interval_used_percent": "90"},
        {"model_name": "general", **fields},
    ]}


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.enter(patch.dict(os.environ, {"ZUSAGE_MINIMAX_QUOTA": "1", "ZUSAGE_MINIMAX_REGION": "cn",
                                          "ZUSAGE_MINIMAX_CN_KEY": "dummy-cn", "ZUSAGE_MINIMAX_IO_KEY": "dummy-io"},
                              clear=True))
        self.enter(patch.object(mcp, "_plan_cache", None))
        self.clock = self.enter(patch.object(mcp, "_now_ms", return_value=1900000000000))
        self.connection = self.enter(patch.object(mcp.http.client, "HTTPSConnection"))
        self.response = self.connection.return_value.getresponse.return_value.__enter__.return_value
        self.response.status = 200
        self.body = plan_body(current_interval_status=1, current_interval_used_percent="27.5", end_time=1900000010000,
                              current_weekly_status=2, current_weekly_used_percent="100", weekly_end_time=1900500000000)
        self.response.read.return_value = json.dumps(self.body).encode()

    def enter(self, context):
        self.addCleanup(context.stop)
        return context.start()

    def test_quota_requires_separate_opt_in_and_matching_region_key(self):
        os.environ.pop("ZUSAGE_MINIMAX_QUOTA")
        self.assertEqual(summary("quota")["error"], "quota_disabled")
        os.environ.update(ZUSAGE_MINIMAX_QUOTA="1", ZUSAGE_MINIMAX_REGION="other")
        self.assertEqual(summary("quota")["error"], "quota_region_required")
        os.environ.update(ZUSAGE_MINIMAX_REGION="io", ZUSAGE_MINIMAX_IO_KEY="")
        self.assertEqual(summary("quota")["error"], "quota_key_required")
        self.connection.assert_not_called()

    def test_windows_and_only_matching_region(self):
        for region in ("cn", "io"):
            os.environ["ZUSAGE_MINIMAX_REGION"] = region
            result = summary("quota")
            self.assertEqual(result["data"], {
                "five_hour": {"status": 1, "used_percent": 27.5, "reset_ms": 1900000010000},
                "weekly": {"status": 2, "used_percent": 100, "reset_ms": 1900500000000},
            })
            self.connection.assert_called_with("api.minimax." + region, timeout=4)
            self.connection.return_value.request.assert_called_with(
                "GET", "/backend/account/token_plan/remains_percent",
                headers={"Authorization": "Bearer dummy-" + region, "Accept": "application/json"})
            self.assertNotIn("dummy-", str(result))

    def test_week_only_and_no_legacy_remaining_fallback(self):
        body = plan_body(current_interval_status=3, current_interval_used_percent="0",
                         current_weekly_status=1, current_weekly_used_percent="0%")
        self.assertEqual(mcp._plan_windows(body), {"weekly": {"status": 1, "used_percent": 0, "reset_ms": None}})
        with self.assertRaisesRegex(mcp.Unavailable, "quota_no_window"):
            mcp._plan_windows(plan_body(current_interval_status=1, current_interval_remaining_percent=72))
        with self.assertRaisesRegex(mcp.Unavailable, "quota_no_general"):
            mcp._plan_windows({"base_resp": {"status_code": 0}, "model_remains": [{"model_name": "other"}]})

    def test_redirect_and_server_errors_do_not_retry_or_echo(self):
        self.response.status = 302
        self.assertEqual(summary("quota")["error"], "quota_redirect")
        self.response.read.assert_not_called()
        self.connection.assert_called_once_with("api.minimax.cn", timeout=4)
        self.response.status = 200
        for code in (1016, 1003):
            self.response.read.return_value = json.dumps({"base_resp": {"status_code": code, "status_msg": "dummy-cn"}}).encode()
            result = summary("quota")
            self.assertEqual(result["error"], "quota_%d" % code)
            self.assertNotIn("dummy-cn", str(result))
        self.assertEqual(self.connection.call_count, 3)

    def test_expiry_respects_reset_and_never_relabels_old_values(self):
        first = summary("quota")
        self.clock.return_value += 5000
        self.assertEqual(summary("quota"), first)
        self.assertEqual(self.connection.call_count, 1)
        self.clock.return_value += 5000
        self.connection.side_effect = socket.timeout("dummy-cn")
        failed = summary("quota")
        self.assertEqual(failed["error"], "quota_timeout")
        self.assertNotIn("data", failed)
        self.assertNotIn("dummy-cn", str(failed))
        self.assertEqual(self.connection.call_count, 2)

    def test_ttl_key_and_session_partition(self):
        self.response.read.return_value = json.dumps(plan_body(current_interval_status=1,
                                                               current_interval_used_percent="10")).encode()
        summary("quota")
        summary("quota", "another")
        os.environ["ZUSAGE_MINIMAX_CN_KEY"] = "new-dummy"
        summary("quota", "another")
        self.clock.return_value += 30001
        summary("quota", "another")
        self.assertEqual(self.connection.call_count, 4)


if __name__ == "__main__":
    unittest.main()
