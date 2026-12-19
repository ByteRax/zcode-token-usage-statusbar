import { metrics, preferences, dashboardView, workspaceDrive, projectName, systemConfig, systemReading,
  resourceLevel, resourceView, mainVolume } from './metrics';
import { readResources, resourceReport } from './performance';
import type { Query, Speed } from './state';
import { expect, find, listCommands, mount, press, runCommand, test } from '@minimax/mcode-plugin-extension/testing';
import { register } from './register';

const id = 'minimax-token-usage-detail';
const commandText = (result: { text?: string }) => result.text ?? '';
const data = { rows: 1, input_tokens: 100, output_tokens: 40, cache_read_tokens: 60,
  cache_write_tokens: 40, reasoning_tokens: 7, cost_usd: null };
const stat = { ...data, turns: 1, sessions: 1, total_tokens: 240 };
const dashboard = { turn: stat, session: stat, today: stat, project: null, speed_tps: 12.5,
  sample_id: 1, sample_at_ms: 0, hover_id: '1234abcd',
  performance: { model: 'measured-model', output_tokens: 25, decode_ms: 2000, duration_ms: 3500,
    average_tps: 15, history: [20, 12.5] },
  resources: { cpu_percent: 0, memory_percent: 50, memory_used_bytes: 2 ** 30, memory_total_bytes: 2 ** 31 } };

test('刷新统计与按模型查询分别保留结果，切换页面不触发 MCP', async () => {
  const calls: string[] = [];
  let started = () => 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (server, tool, args) => {
    const { scope } = args as { scope: string };
    calls.push(scope);
    const payload = { version: 1, ok: true, ...args as object, observed_at_ms: started(),
      data: scope === 'dashboard' ? dashboard : { models: [{ ...data, model: 'history-model' }] } };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  started = () => (site.state().query as { started: number }).started;
  await site.advance(1000);
  await press(site, { key: 'query-dashboard' });
  expect(find(site, { text: /CPU 0% · 内存 50%/ })).toBeDefined();
  expect(find(site, { text: '当轮 240 tokens' })).toBeDefined();
  expect(find(site, { text: '项目 —' })).toBeDefined();
  expect(find(site, { text: '解码速度 13 token/s' })).toBeDefined();
  expect(find(site, { text: '生成性能' })).toBeDefined();
  expect(find(site, { text: 'measured-model' })).toBeDefined();
  expect(find(site, { text: '近期均速 15.0 token/s' })).toBeDefined();
  expect(find(site, { text: '25 tokens' })).toBeDefined();
  expect(find(site, { text: '3.50 s' })).toBeDefined();
  expect(find(site, { key: 'speed-trend' })?.node.type).toBe('Svg');
  await press(site, { key: 'nav-models' });
  expect(find(site, { key: 'query-dashboard' })).not.toBeDefined();
  await press(site, { key: 'query-models' });
  expect(find(site, { text: 'history-model' })).toBeDefined();
  await press(site, { key: 'nav-overview' });
  expect(find(site, { text: 'history-model' })).not.toBeDefined();
  expect(find(site, { text: '解码速度 13 token/s' })).toBeDefined();
  await site.advance(31000);
  expect(find(site, { text: /快照 .*刷新查看最新统计/ })).toBeDefined();
  expect(calls).toEqual(['dashboard', 'hover', 'dashboard', 'models']);
});

test('项目名称在面板显示且拒绝路径、控制字符和超长文本', async () => {
  let value: unknown = '  Alpha  ';
  let started = () => 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const scope = (args as { scope: string }).scope;
    const project = { ...stat, project_name: value, model_count: 1, rank: 2, project_count: 3,
      models: [{ model: 'm', total_tokens: 240, average_tps: 12.5 }] };
    const data = scope === 'dashboard' ? { ...dashboard, project } : { models: [] };
    return { content: [{ type: 'text', text: JSON.stringify({
      version: 1, ok: true, ...args as object, observed_at_ms: started(), data }) }] };
  } });
  started = () => (site.state().query as { started: number }).started;
  const projectState = () => (site.state().query as { dashboard?: { project?: { project_name?: string } } }).dashboard?.project;
  await press(site, { key: 'query-dashboard' });
  expect(find(site, { text: '当前项目 · Alpha · 1 组' })).toBeDefined();
  expect(find(site, { text: '已归属项目用量排名 #2 / 3' })).toBeDefined();
  expect(projectState()?.project_name).toBe('Alpha');
  for (const bad of ['C:' + String.fromCharCode(92) + 'secret' + String.fromCharCode(92) + 'path',
    'a/b', 'bad' + String.fromCharCode(1) + 'name', '.', '..', 'C:', 'x'.repeat(81), null]) {
    value = bad;
    await site.advance(1000);
    await press(site, { key: 'query-dashboard' });
    expect(find(site, { text: '当前项目 · 1 组' })).toBeDefined();
    expect(projectState()?.project_name).toBe(undefined);
    expect(JSON.stringify(site.state())).not.toContain('secret');
  }
  value = '名'.repeat(80);
  await site.advance(1000);
  await press(site, { key: 'query-dashboard' });
  expect(projectState()?.project_name).toBe(value);
  expect(projectName('  Alpha  ')).toBe('Alpha');
  expect(projectName('项目😀')).toBe('项目😀');
  for (const bad of [null, 7, '', '   ', '.', '..', 'C:', 'a/b', 'a' + String.fromCharCode(92) + 'b',
    'bad' + String.fromCharCode(1) + 'name', '名'.repeat(81)]) {
    expect(projectName(bad)).toBe(undefined);
  }
  expect(site.diagnostics).toEqual([]);
});

test('无效资源百分比不更新统计', async () => {
  let started = () => 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (server, tool, args) => {
    const payload = { version: 1, ok: true, ...args as object, observed_at_ms: started(),
      data: { ...dashboard, resources: { ...dashboard.resources, cpu_percent: 101 } } };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  started = () => (site.state().query as { started: number }).started;
  await press(site, { key: 'query-dashboard' });
  expect(find(site, { text: '返回数据无效' })).toBeDefined();
  expect(find(site, { text: '当轮 240 tokens' })).not.toBeDefined();
});

test('激活合并本地统计与速度，其他范围点击时请求，旧值过期不自动续查', async () => {
  const calls: unknown[][] = [];
  let started = () => 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (server, tool, args) => {
    calls.push([server, tool, args]);
    const payload = { version: 1, ok: true, ...args as object, observed_at_ms: started(), data };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  started = () => (site.state().query as { started: number }).started;
  await site.advance(1000);
  expect(calls.length).toBe(2);
  expect(find(site, { key: 'query-quota' })).not.toBeDefined();
  expect(find(site, { key: 'query-git' })).not.toBeDefined();
  await press(site, { key: 'query-today' });
  const sessionId = (site.state().query as { sessionId: string }).sessionId;
  expect(sessionId).toBeTruthy();
  expect(calls[1].slice(0, 2)).toEqual(['minimax-usage', 'usage_summary']);
  const hover = calls[1][2] as { scope: string; session_id: string; metrics: object };
  expect(hover.scope).toBe('hover');
  expect(hover.session_id).toBe(sessionId);
  expect(hover.metrics).toBeTruthy();
  expect([calls[0], calls[2]]).toEqual([['minimax-usage', 'usage_summary', { session_id: sessionId, scope: 'dashboard', show_cost: true, currency: 'USD', exchange_rate: null }],
    ['minimax-usage', 'usage_summary', { session_id: sessionId, scope: 'today' }]]);
  expect(find(site, { text: '今日 · 本地全部会话' })).toBeDefined();
  expect(find(site, { text: /输入 100 · 输出 40/ })).toBeDefined();
  expect(find(site, { text: /缓存读 60 · 缓存写 40 · 思考 7/ })).toBeDefined();
  await site.advance(31000);
  expect(find(site, { text: /上次结果 · 已过期/ })).toBeDefined();
  expect(calls.length).toBe(3);
});

test('激活前关闭本地统计仍采样速度，重新打开开关不触发后台查询', async () => {
  const calls: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const { scope } = args as { scope: string };
    calls.push(scope);
    const payload = { version: 1, ok: true, ...args as object, observed_at_ms: 0, data: dashboard };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  await press(site, { key: 'nav-general' });
  const control = find(site, { key: 'autoStats' })?.node;
  expect(control?.type === 'Switch' && control.props.checked).toBe(true);
  await press(site, { key: 'autoStats' });
  await site.advance(1000);
  expect(calls).toEqual(['speed', 'hover']);
  await press(site, { key: 'autoStats' });
  await press(site, { key: 'nav-overview' });
  expect(find(site, { text: 'measured-model' })).toBeDefined();
  expect(find(site, { text: '当轮 240 tokens' })).not.toBeDefined();
  await site.advance(31000);
  expect(calls).toEqual(['speed', 'hover']);
  expect(site.diagnostics).toEqual([]);
});

test('拒绝自动统计后停止采样，手动刷新成功后恢复并保留同日系统快照', async () => {
  const calls: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    calls.push((args as { scope: string }).scope);
    const result = calls.length === 1 ? { ok: false, error: 'permission_denied' } : { ok: true, data: dashboard };
    const payload = { version: 1, ...args as object, observed_at_ms: 1000, ...result };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  await site.advance(1000);
  expect(calls).toEqual(['dashboard']);
  expect(find(site, { text: /自动采样已暂停/ })).toBeDefined();
  await press(site, { key: 'query-dashboard' });
  expect(find(site, { text: /自动采样已暂停/ })).not.toBeDefined();
  expect(find(site, { text: '当轮 240 tokens' })).toBeDefined();
  await site.advance(31000);
  await press(site, { key: 'nav-system' });
  expect(find(site, { text: /快照 .*刷新查看最新统计/ })).toBeDefined();
  expect(find(site, { key: 'resource-memory' })).toBeDefined();
  expect(calls).toEqual(['dashboard', 'dashboard']);
  expect(site.diagnostics).toEqual([]);
});

test('额度需单独启用，拒绝错误和非文本结果均保留原生面板', async () => {
  let calls = 0;
  const site = await mount({ register, site: 'pane', id, mcp: (server, tool, args) => {
    if (['speed', 'dashboard', 'hover'].includes((args as { scope: string }).scope)) return { content: [] };
    calls++;
    if (calls === 1) throw { code: 'PERMISSION_DENIED' };
    return { content: [{ type: 'image' }] };
  } });
  await press(site, { key: 'nav-quota' });
  await press(site, { key: 'quota' });
  expect(calls).toBe(0);
  await press(site, { key: 'query-quota' });
  expect(calls).toBe(1);
  expect(find(site, { text: /未获得授权|增强服务不可用/ })).toBeDefined();
  await press(site, { key: 'nav-overview' });
  await press(site, { key: 'query-session' });
  expect(find(site, { text: '返回数据无效' })).toBeDefined();
  expect(find(site, { key: 'query-dashboard' })).toBeDefined();
  await press(site, { key: 'nav-quota' });
  await press(site, { key: 'quota' });
  expect(find(site, { key: 'query-quota' })).not.toBeDefined();
  expect(calls).toBe(2);
});

test('命令进入统计详情，切换排行和导出时沿用当次结果', async () => {
  const calls: string[] = [];
  let started = () => 0;
  const report = { all_projects: stat, models: [{ ...stat, model: 'test-model' }, { ...stat, model: 'lab/qualified' }],
    sessions: [{ ...stat, session_id: 'test-session' }], projects: [{ ...stat, project_id: '1' }],
    agents: [{ ...stat, agent_name: 'test-agent' }], days: [{ ...stat, day: '2026-12-01' }],
    hours: [{ ...stat, hour: 14 }], records: [{ ...stat, id: 8, ts: 1800000000000, session_id: 'test-session',
      turn_id: 'test-turn', model: 'test-model', raw: 'never-export' }], next_cursor: null, truncated: [] };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (server, tool, args) => {
    const query = args as { scope: string; days?: number };
    calls.push(`${query.scope}/${query.days}`);
    const payload = { version: 1, ok: true, ...args as object, observed_at_ms: started(), data: report };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  started = () => (site.state().query as { started: number }).started;
  const names = (await listCommands(site)).map(command => command.name);
  expect(names).toContain('zusage');
  expect(names).toContain('zusage-doctor');
  expect((await runCommand(site, 'zusage-doctor')).text).toMatch(/MCP/);
  await runCommand(site, 'zusage', 'week');
  expect(site.state().page).toBe('insights');
  const searchInput = find(site, { key: 'inspect-search' })?.node;
  expect(searchInput?.type === 'Input' && searchInput.props.label).toBe('搜索项目名、模型、会话等');
  expect(find(site, { key: 'usage-trend' })?.node.type).toBe('Svg');
  await press(site, { key: 'tab-models' });
  await press(site, { key: 'export-csv' });
  const csv = find(site, { key: 'export-data-0' })?.node;
  expect(csv?.type === 'Code' && typeof csv.props.source === 'string' && csv.props.source.includes('test-model')).toBe(true);
  await press(site, { key: 'tab-records' });
  await press(site, { key: 'export-json' });
  const json = find(site, { key: 'export-data-0' })?.node;
  expect(json?.type === 'Code' && typeof json.props.source === 'string' && JSON.parse(json.props.source).rows.length).toBe(1);
  expect(JSON.stringify(site.state())).not.toContain('never-export');
  expect(calls).toEqual(['insights/7']);
  await press(site, { key: 'nav-tools-extra' });
  expect(find(site, { text: /test-model · 供应商待确认/ })).toBeDefined();
  await press(site, { key: 'model-filter' }, 'qualified');
  expect(find(site, { text: /供应商待确认/ })).not.toBeDefined();
  await press(site, { key: 'history-model-0' });
  expect(find(site, { label: '增强草稿 · lab/qualified' })).toBeDefined();
  expect(calls).toEqual(['insights/7']);
  await runCommand(site, 'zusage', 'tools');
  expect(find(site, { text: '工具调用' })).toBeDefined();
  expect(site.diagnostics).toEqual([]);
});

test('资源监控命令只在增强版注册，空参数与未知参数返回用法', async () => {
  const calls: unknown[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    calls.push(args);
    return { content: [] };
  } });
  expect((await listCommands(site)).map(command => command.name))
    .toEqual(['zusage', 'zusage-doctor', 'resource-monitor']);
  const before = JSON.stringify(site.state());
  const effects = site.effects.length;
  for (const args of ['', 'unknown', 'STATUS extra']) {
    expect(await runCommand(site, 'resource-monitor', args))
      .toEqual({ text: '/resource-monitor [status|report|benchmark|restore]' });
  }
  expect(calls).toEqual([]);
  expect(JSON.stringify(site.state())).toBe(before);
  expect(site.effects.length).toBe(effects);
  expect(site.diagnostics).toEqual([]);
});

test('资源监控 status 与 report 各读取一次采样，输出读数且不泄露会话或路径', async () => {
  const sample = {
    local: true, disk_scope: 'system', plugin_scope: 'mcp', quality: 'measured',
    cpu_percent: 12.5, memory_percent: 45.2, memory_used_bytes: 4294967296, memory_total_bytes: 8589934592,
    disk_percent: 62.5, disk_free_bytes: 1073741824, disk_total_bytes: 4294967296,
    project_disk_percent: 40, project_disk_free_bytes: 2147483648, project_disk_total_bytes: 4294967296,
    extra_disk_volumes: [{ used_percent: 30, free_bytes: 3221225472, total_bytes: 10737418240 }],
    gpu_percent: 12.3, uptime_seconds: 123456, process_count: 1234,
    battery_percent: 85, battery_plugged: 1, battery_charging: 1,
    plugin_cpu_percent: 1.2, plugin_memory_bytes: 25165824, sample_ms: 100,
    plugin_io_read_bytes: 2048, plugin_io_write_bytes: 1024,
    disk_read_bytes_per_sec: 1024, disk_write_bytes_per_sec: 512,
    network_rx_bytes_per_sec: 2048, network_tx_bytes_per_sec: 1024,
    sampled_at_ms: 1234567890,
  };
  const calls: unknown[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (server, tool, args) => {
    calls.push([server, tool, args]);
    const payload = { version: 1, ok: true, scope: 'resources', session_id: 'extension-test',
      observed_at_ms: 1234567890, data: { resources: sample } };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  const before = JSON.stringify(site.state());
  const effects = site.effects.length;
  const status = await runCommand(site, 'resource-monitor', 'status');
  const statusText = commandText(status);
  expect(calls.length).toBe(1);
  expect(calls[0]).toEqual(['minimax-usage', 'usage_summary', { scope: 'resources', session_id: 'extension-test' }]);
  for (const text of ['平台 ', 'sample: ok', 'CPU 12.5%', '内存 45.2%', '用4294967296B/总8589934592B',
    '系统卷 62.5%', '余1073741824B/总4294967296B', '项目卷 40%', '余2147483648B/总4294967296B',
    '额外卷1 30%', 'GPU 12.3%', '运行时间 123456s', '进程数 1234',
    '电池 85% 充电中', '磁盘 I/O 读1024B/s 写512B/s', '网络 接收2048B/s 发送1024B/s',
    'MCP 进程 CPU 1.2% 内存 25165824B 累计I/O 读2048B 写1024B', 'quality=measured',
    'sampled_at_ms=1234567890', 'diag unavailable', 'resmon-log enabled:false']) {
    expect(statusText).toContain(text);
  }
  expect(statusText.split('\n')[0]).toMatch(/^资源监控 \S+·平台 /);
  expect(statusText).not.toContain('资源监控 unavailable');
  expect(statusText.length <= 500).toBe(true);
  expect(/extension-test|\/workspace|C:|D:/.test(statusText)).toBe(false);
  const report = await runCommand(site, 'resource-monitor', 'report');
  const reportText = commandText(report);
  expect(calls.length).toBe(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(reportText.startsWith(statusText)).toBe(true);
  expect(reportText).toContain('持久诊断日志未开启');
  expect(reportText).toContain('不显示假日志计数');
  expect(reportText).not.toContain('log_lines_read');
  expect(reportText.length <= 500).toBe(true);
  expect(JSON.stringify(site.state())).toBe(before);
  expect(site.effects.length).toBe(effects);
  expect(site.diagnostics).toEqual([]);
});

test('资源监控缺失与非法字段标 unavailable，异常、畸形与超时安全降级', async () => {
  let reply: () => unknown = () => { throw new Error('PRIVATE C:\\Users\\alice\\secret extension-test'); };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: () => reply() as never });
  const secret = /extension-test|\/workspace|PRIVATE|alice|C:|D:/;
  const check = async () => {
    const result = await runCommand(site, 'resource-monitor', 'status');
    const resultText = commandText(result);
    expect(resultText).toContain('unavailable');
    expect(resultText).toContain('diag unavailable');
    expect(resultText).toContain('resmon-log enabled:false');
    expect(resultText.length <= 500).toBe(true);
    expect(secret.test(resultText)).toBe(false);
    return resultText;
  };
  const failed = await check();
  expect(failed).toContain('sample: unavailable');
  const envelope = (data: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({
    version: 1, ok: true, scope: 'resources', session_id: 'extension-test', observed_at_ms: 1000, data, ...extra });
  const malformed = [
    { content: [{ type: 'text', text: 'not json' }] },
    { content: [{ type: 'text', text: envelope({ resources: { local: true } }, { session_id: 'other-session' }) }] },
    { content: [{ type: 'text', text: envelope({ resources: { local: true } }, { ok: false, error: 'PRIVATE' }) }] },
    { isError: true, content: [{ type: 'text', text: envelope({ resources: { local: true } }) }] },
    { content: [{ type: 'text', text: envelope({ resources: { local: false } }) }] },
    { content: [{ type: 'text', text: envelope({ resources: { local: true, disk_scope: 'other' } }) }] },
  ];
  for (const item of malformed) {
    reply = () => item;
    expect(await check()).toContain('sample: unavailable');
  }
  reply = () => ({ content: [{ type: 'text', text: envelope({ resources: {
    local: true, disk_scope: 'system', plugin_scope: 'mcp', quality: 'partial', sampled_at_ms: 2000,
    cpu_percent: 101, memory_percent: null, memory_used_bytes: -5, memory_total_bytes: 8589934592,
    disk_percent: true, disk_free_bytes: 1073741824, disk_total_bytes: 4294967296,
    project_disk_percent: 40, project_disk_free_bytes: null, project_disk_total_bytes: null,
    extra_disk_volumes: [{ used_percent: 30, free_bytes: 60, total_bytes: 100 }],
    gpu_percent: 0, uptime_seconds: 0, process_count: 0,
    battery_percent: 101, battery_plugged: 1, battery_charging: 0,
    plugin_cpu_percent: '1', plugin_memory_bytes: 25165824,
    plugin_io_read_bytes: 0, plugin_io_write_bytes: 1024,
    disk_read_bytes_per_sec: -1, disk_write_bytes_per_sec: 0,
    network_rx_bytes_per_sec: 1, network_tx_bytes_per_sec: 2,
  } }, { observed_at_ms: 2000 }) }] });
  const partial = await check();
  expect(partial).toContain('sample: ok');
  expect(partial).toContain('quality=partial');
  expect(partial).toContain('sampled_at_ms=2000');
  for (const text of ['CPU unavailable', '内存 unavailable', '系统卷 unavailable', '项目卷 40%',
    '额外卷1 30%', 'GPU 0%', '运行时间 0s', '进程数 0', '电池 unavailable 接通电源',
    '磁盘 I/O 读unavailable 写0B/s', '网络 接收1B/s 发送2B/s',
    'MCP 进程 CPU unavailable 内存 25165824B 累计I/O 读0B 写1024B']) {
    expect(partial).toContain(text);
  }
  expect(partial).not.toContain('101');
  reply = () => new Promise(() => {});
  const pending = runCommand(site, 'resource-monitor', 'status');
  await site.advance(0);
  await site.advance(8000);
  const timed = await pending;
  const timedText = commandText(timed);
  expect(timedText).toContain('sample: unavailable');
  expect(timedText.length <= 500).toBe(true);
  expect(secret.test(timedText)).toBe(false);
  expect(site.diagnostics).toEqual([]);
});

test('资源监控 benchmark 与 restore 不调用 MCP 并包含验收与只读要点', async () => {
  let calls = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: () => {
    calls++;
    return { content: [] };
  } });
  const before = JSON.stringify(site.state());
  const effects = site.effects.length;
  const benchmark = await runCommand(site, 'resource-monitor', 'benchmark');
  const benchmarkText = commandText(benchmark);
  expect(calls).toBe(0);
  for (const text of ['不执行测量', 'A 宿主基线', 'B 增强版仅观测', 'C/D 宿主保护补丁组不适用', '交替', '>=3 次',
    '11 个场景', 'P50 / P95 / max', '收益门禁', '记录模板',
    'group= scenario= runs= p50= p95= max= hidden_window=(yes/no) notes=']) {
    expect(benchmarkText).toContain(text);
  }
  expect(benchmarkText.length <= 500).toBe(true);
  const restore = await runCommand(site, 'resource-monitor', 'restore');
  const restoreText = commandText(restore);
  expect(calls).toBe(0);
  for (const text of ['只读', 'ZCode 外部 lagfix 标记', '宿主保护补丁', '不修改任何文件/配置',
    '无需还原', '不读取文件', '不调用后端']) {
    expect(restoreText).toContain(text);
  }
  expect(restoreText.length <= 500).toBe(true);
  expect(JSON.stringify(site.state())).toBe(before);
  expect(site.effects.length).toBe(effects);
  expect(site.diagnostics).toEqual([]);
});

test('工具页的草稿、模型、项目标记与压缩命令均需手动操作', async () => {
  const requests: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft: 'fixture draft' },
    model: options => {
      requests.push(options.model + '/' + options.prompt);
      return { isAnswered: true, text: 'fixture revision', usage: { inputTokens: 12, outputTokens: 18 } };
    }, mcp: () => ({ content: [] }) });
  await press(site, { key: 'nav-tools-extra' });
  expect(requests).toEqual([]);
  await press(site, { key: 'project-icon' }, 'Lab');
  expect(find(site, { text: /Lab .*workspace/ })).toBeDefined();
  const path = find(site, { key: 'workspace-path' })?.node;
  expect(path?.type === 'Code' && path.props.source).toBe('/workspace');
  expect(find(site, { key: 'diagnostic-title' })).toBeDefined();
  expect(find(site, { text: /0.3.3 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.2 ·/ })).toBeDefined();
  await press(site, { key: 'enhance-model' }, 'bare-id');
  expect(site.effects.some(effect => effect.type === 'ui.toast' && effect.text.includes('provider/model'))).toBe(true);
  expect(requests).toEqual([]);
  await press(site, { key: 'enhance-model' }, 'test/enhancer');
  await press(site, { key: 'enhance-draft' });
  expect(requests).toEqual(['test/enhancer/fixture draft']);
  expect(find(site, { text: 'fixture revision' })).toBeDefined();
  await press(site, { key: 'clear-revisions' });
  expect(find(site, { text: 'fixture revision' })).not.toBeDefined();
  await press(site, { key: 'compact-draft' });
  expect(site.effects.some(effect => effect.type === 'prompt.fill')).toBe(false);
  expect(site.diagnostics).toEqual([]);
});

test('模型测试只在按下时发送一条固定短句，失败不重试，不更改草稿', async () => {
  const requests: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft: 'private fixture' },
    model: options => {
      requests.push(`${options.model}|${options.prompt}|${options.maxTokens}`);
      return requests.length === 1 ? { isAnswered: true, text: '1' } : { isAnswered: false, reason: 'timeout' };
    }, mcp: () => ({ content: [] }) });
  await press(site, { key: 'nav-tools-extra' });
  expect(requests).toEqual([]);
  await press(site, { key: 'probe-model' });
  expect(requests).toEqual(['test/model|Reply 1|1']);
  await press(site, { key: 'probe-model' });
  expect(requests.length).toBe(2);
  expect(site.effects.some(effect => effect.type === 'ui.toast' && effect.text.includes('无法确认'))).toBe(true);
  expect(site.effects.some(effect => effect.type === 'prompt.fill')).toBe(false);
  expect(site.diagnostics).toEqual([]);
});

test('双伙伴、工作短语、预警和计时器均可通过设置调整', async () => {
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: () => ({ content: [] }) });
  await press(site, { key: 'nav-companion' });
  await press(site, { key: 'companion-pair' });
  await press(site, { key: 'nav-carousel' });
  await press(site, { key: 'workMode-custom' });
  await press(site, { key: 'work-phrases' }, 'one\ntwo');
  await press(site, { key: 'interval-5' });
  await press(site, { key: 'carousel' });
  await site.advance(15000);
  await press(site, { key: 'carousel' });
  await press(site, { key: 'nav-general' });
  await press(site, { key: 'contextWarning-90' });
  await press(site, { key: 'nav-carousel' });
  const input = find(site, { key: 'work-phrases' })?.node;
  expect(input?.type === 'Input' && input.props.value).toBe('one\ntwo');
  expect(site.diagnostics).toEqual([]);
});

test('会话标识不一致时丢弃结果', async () => {
  const site = await mount({ register, site: 'pane', id, mcp: () => ({ content: [{ type: 'text',
    text: JSON.stringify({ version: 1, ok: true, session_id: '', scope: 'session', observed_at_ms: 0, data }),
  }] }) });
  await press(site, { key: 'query-session' });
  expect(find(site, { text: '返回的会话或范围不匹配' })).toBeDefined();
  expect(find(site, { text: /输入 100/ })).not.toBeDefined();
});

test('原生离线词包保存、拒绝非法导入并保留排程与选择，伙伴按钮连续四次触发互动', async () => {
  const calls: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    calls.push((args as { scope: string }).scope);
    return { content: [] };
  } });
  for (const key of ['nav-carousel', 'workMode-packs', 'pack-none', 'pack-cat', 'workPackLang-en', 'workPackAuto']) await press(site, { key });
  const checked = (key: string) => {
    const node = find(site, { key })?.node;
    return node?.type === 'Switch' && node.props.checked;
  };
  expect(checked('pack-cat')).toBe(true);
  expect(checked('pack-coding')).toBe(false);
  await press(site, { key: 'pack-schedule' }, '12345 09:00-18:00 work-focus');
  expect(find(site, { text: '排程已保存。' })).toBeDefined();
  await press(site, { key: 'pack-import' }, JSON.stringify({ id: 'hello', label: { zh: '测试', en: 'Example' }, phrases: { en: { running: ['Hello'] } } }));
  expect(checked('user-pack-hello')).toBe(true);
  await press(site, { key: 'pack-import' }, '[{}]');
  expect(find(site, { text: /导入失败/ })).toBeDefined();
  expect(checked('user-pack-hello')).toBe(true);
  await press(site, { key: 'delete-pack-hello' });
  expect(find(site, { key: 'user-pack-hello' })).not.toBeDefined();
  for (const key of ['nav-companion', 'pal-choose-whale', 'pal-choose-bee', 'palLayout-stack', 'pal-decor-next', 'poke-pal',
    'poke-pal-right', 'poke-pal', 'poke-pal-right']) await press(site, { key });
  expect(checked('pal-choose-whale')).toBe(true);
  const face = find(site, { key: 'pal-whale' })?.node;
  expect(face?.type === 'Svg' && face.props.source).toContain('#ff5380');
  expect(calls).toEqual([]);
  expect(site.diagnostics).toEqual([]);
});

test('最近响应只显示已完成主轮中的实测样本，上下文预警环仍提供辅助名称', async () => {
  const sessionId = 'extension-test';
  const usage = { startedAt: 0, context: { percent: 90, tokens: 900, window: 1000 }, rateLimits: [] as never[] };
  const turns = [{ sessionId, turnId: 'primary', agentId: null, startedAt: 0, status: 'completed', durationMs: 4200, usage: null }];
  for (const turnId of ['primary', 'older', '']) {
    const sample = { rate: 12.5, at: 0, id: 1, turnId, performance: dashboard.performance };
    const site = await mount({ register, site: 'above-prompt', clock: 'fake', usage, state: { speed: { sessionId, sample }, turns },
      mcp: () => ({ content: [] }) });
    const ring = find(site, { key: 'context-ring' })?.node;
    expect(ring?.type === 'Svg' && ring.props.alt).toBe('上下文');
    expect(ring?.type === 'Svg' && ring.props.source).toContain('#e36b45');
    expect(Boolean(find(site, { text: /最近响应 · 12.5 token\/s · 25 tokens · 解码 2.00 s · 整轮 4.20 s/ }))).toBe(turnId === 'primary');
    expect(site.diagnostics).toEqual([]);
  }
});

test('最近响应仅在已完成主轮与会话计数均一致时显示会话加权均速和累计输出', async () => {
  const sessionId = 'extension-test';
  const turnId = 'verified-primary';
  const totals = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 60, cacheWriteTokens: 40 };
  const usage = { totals, startedAt: 0, context: { percent: 0, tokens: 0, window: 1000 }, rateLimits: [] as never[] };
  const turns = [{ sessionId, turnId, agentId: null, startedAt: 0, status: 'completed', durationMs: 4000, usage: totals }];
  for (const scenario of ['same', 'old-turn', 'different-turn-usage', 'different-session-usage', 'no-samples']) {
    const calls: string[] = [];
    const changed = { ...stat, input_tokens: 101, cache_read_tokens: 59 };
    const observed = scenario === 'old-turn' ? 'another' : turnId;
    const board = { ...dashboard, sample_turn_id: turnId, turn_id: observed,
      turn: { ...(scenario === 'different-turn-usage' ? changed : stat), turn_id: observed },
      session: scenario === 'different-session-usage' ? changed : stat,
      session_mean_tps: 16, session_speed_samples: scenario === 'no-samples' ? 0 : 2 };
    const site = await mount({ register, site: 'above-prompt', clock: 'fake', usage, state: { turns }, mcp: (_server, _tool, args) => {
      const scope = (args as { scope: string }).scope;
      calls.push(scope);
      const data = scope === 'dashboard' ? board : { hover_id: 'aaaa1234' };
      return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, data, observed_at_ms: 1000 }) }] };
    } });
    await site.advance(1000);
    const verified = () => Boolean(find(site, { text: /会话加权均速 16\.0 token\/s（2 个样本） · 会话累计输出 40 tokens/ }));
    expect(find(site, { text: /最近响应 · 12\.5 token\/s · 25 tokens/ })).toBeDefined();
    expect(verified()).toBe(scenario === 'same');
    await site.advance(31000);
    expect(verified()).toBe(scenario === 'same');
    expect(calls).toEqual(['dashboard', 'hover']);
    expect(site.diagnostics).toEqual([]);
  }
});

test('计时分布按助手记录显示独立覆盖、主轮和工具，保留零值并拒绝错轮', async () => {
  const sessionId = 'extension-test';
  const turnId = 'main';
  const totals = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 60, cacheWriteTokens: 40 };
  const turns = [{ sessionId, turnId, agentId: null, startedAt: 0, status: 'completed', durationMs: 4000, usage: totals }];
  const tools = { sessionId, recent: [], total: 2, results: [
    { name: 'Read', turn: turnId, agent: null, duration: 135, status: 'ok' },
    { name: 'Edit', turn: turnId, agent: 'agent', duration: 6000, status: 'ok' }] };
  for (const match of [true, false]) {
    const calls: string[] = [];
    const timing = { assistant_rows: 3, samples: 2, output_tokens: 40, decode_ms: 2500, total_decode_ms: 2500,
      decode_samples: 3, request_ms: 3550, request_samples: 2, thinking_duration_ms: 0, thinking_samples: 1 };
    const snapshot = { ...dashboard, sample_turn_id: match ? turnId : 'other', turn_id: turnId, turn: { ...stat, turn_id: turnId, timing } };
    const site = await mount({ register, site: 'pane', id, clock: 'fake', state: { turns, tools }, mcp: (_s, _t, args) => {
      calls.push((args as { scope: string }).scope);
      return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: snapshot }) }] };
    } });
    await press(site, { key: 'query-dashboard' });
    expect(find(site, { key: 'sample-tier' })).toBeDefined();
    expect(Boolean(find(site, { text: /最近一轮耗时分布/ }))).toBe(match);
    if (match) {
      for (const [key, ms, caption] of [['wall', 4000, '4.00 s · 1/1'], ['decode', 2500, '2.50 s · 3/3'],
        ['request', 3550, '3.55 s · 2/3'], ['thinking', 0, '0 ms · 1/3'], ['tools', 135, '135 ms · 1/1']] as const) {
        const row = find(site, { key: `turn-time-${key}` })?.node;
        expect(row?.type === 'Progress' && row.props.value).toBe(ms);
        expect(row?.type === 'Progress' && row.props.valueText).toBe(caption);
      }
      expect(find(site, { text: /加权均速 16\.0 token\/s · 低速 · 2\/3/ })).toBeDefined();
    }
    expect(calls).toEqual(['dashboard']);
    expect(site.diagnostics).toEqual([]);
  }
});

test('按实测上下文组成列出节省建议，用户可关闭最近响应行', async () => {
  const breakdown = ['history', 'tool_output', 'system', 'files', 'attachment'].map(kind => ({ kind, tokens: 10 }));
  const site = await mount({ register, site: 'pane', id, clock: 'fake', usage: { startedAt: 0,
    context: { window: 100, percent: 50, tokens: 50, breakdown }, rateLimits: [] }, mcp: () => ({ content: [] }) });
  for (const text of [/提炼已确认/, /限制日志/, /合并重复/, /先检索符号/, /只附上相关/]) expect(find(site, { text })).toBeDefined();
  await press(site, { key: 'nav-display' });
  await press(site, { key: 'showResponse' });
  const control = find(site, { key: 'showResponse' })?.node;
  expect(control?.type === 'Switch' && control.props.checked).toBe(false);
  expect(site.diagnostics).toEqual([]);
});

test('项目最近使用排序，按日排行和全表导出共用已加载数据，图表保留时间顺序', async () => {
  const days = Array.from({ length: 15 }, (_, i) => ({ ...stat, day: `2026-12-${String(i + 1).padStart(2, '0')}`, total_tokens: 240 + i }));
  const projects = [{ ...stat, project_id: 'A', project_name: 'Alpha', last_ms: 12 },
    { ...stat, project_id: 'B', project_name: 'Beta', last_ms: 15 }];
  let calls = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    calls++;
    const report = { all_projects: stat, models: [], sessions: [], projects, agents: [], days, hours: [], records: [], next_cursor: null, truncated: [] };
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: report }) }] };
  } });
  await runCommand(site, 'zusage', 'week');
  await press(site, { key: 'tab-projects' });
  await press(site, { key: 'sort-recent' });
  const first = find(site, { type: 'Progress' })?.node;
  expect(first?.type === 'Progress' && first.props.label).toBe('Beta');
  await press(site, { key: 'sort-name' });
  const alphabetical = find(site, { type: 'Progress' })?.node;
  expect(alphabetical?.type === 'Progress' && alphabetical.props.label).toBe('Alpha');
  await press(site, { key: 'tab-days' });
  await press(site, { key: 'sort-tokens' });
  const chart = find(site, { key: 'usage-trend' })?.node;
  expect(chart?.type === 'Svg' && chart.props.alt).toContain('2026-12-01 – 2026-12-15');
  await press(site, { key: 'export-loaded' });
  await press(site, { key: 'export-json' });
  const json = find(site, { key: 'export-data-0' })?.node;
  expect(json?.type === 'Code' && typeof json.props.source === 'string' && JSON.parse(json.props.source).rows.length).toBe(15);
  await press(site, { key: 'sort-calendar' });
  await press(site, { key: 'daily-0' });
  const filter = site.state().inspect as { startDate: string; endDate: string; tab: string };
  expect([filter.startDate, filter.endDate, filter.tab]).toEqual(['2026-12-01', '2026-12-01', 'hours']);
  expect(calls).toBe(1);
  expect(site.diagnostics).toEqual([]);
});


test('项目名称在预览、排行、记录和导出中显示，重名钻取仍按项目编号', async () => {
  const projectRows = [
    { ...stat, project_id: '7', project_name: 'Alpha', total_tokens: 300, last_ms: 20 },
    { ...stat, project_id: '8', project_name: 'Alpha', total_tokens: 200, last_ms: 10 },
    { ...stat, project_id: '9', project_name: '=cmd', total_tokens: 100, last_ms: 5 },
    { ...stat, project_id: '10', project_name: null, total_tokens: 50, last_ms: 1 },
  ];
  const recordRows = [
    { ...stat, id: 11, ts: 1800000000000, session_id: 'sess', turn_id: 'turn', model: 'm', project_id: '8', project_name: 'Alpha' },
    { ...stat, id: 12, ts: 1800000000001, session_id: 'sess', turn_id: 'turn2', model: 'm', project_id: '9', project_name: '=cmd' },
    { ...stat, id: 13, ts: 1800000000002, session_id: 'sess', turn_id: 'turn3', model: 'm', project_id: '10', project_name: null },
  ];
  const report = { all_projects: stat, models: [], sessions: [], projects: projectRows, agents: [], days: [], hours: [],
    records: recordRows, next_cursor: null, truncated: [] };
  const calls: Array<Record<string, unknown>> = [];
  let started = () => 0;
  const snapshot = { since_ms: 0, until_ms: 86400000, max_id: 100 };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const query = args as { scope: string; group?: string; [key: string]: unknown };
    calls.push(query);
    let data: unknown = report;
    const common = { group: query.group, sort: query.sort, direction: query.direction, offset: query.offset ?? 0,
      limit: query.limit ?? 10, snapshot };
    if (query.group === 'projects') {
      data = { ...common, total: 4, has_more: false, totals: { ...stat, rows: 400, turns: 4, sessions: 4 },
        items: projectRows.map((row, index) => ({ ...row, position: index + 1, share: 0.25, raw: 'hidden' })) };
    } else if (query.group === 'records') {
      data = { ...common, total: 2, has_more: false, totals: { ...stat, rows: 400, turns: 2, sessions: 1 },
        items: recordRows.slice(0, 2).map((row, index) => ({ ...row, position: index + 1, share: 0.5 })) };
    }
    return { content: [{ type: 'text', text: JSON.stringify({
      version: 1, ok: true, ...query, observed_at_ms: started(), data }) }] };
  } });
  started = () => (site.state().query as { started: number }).started;
  const exportNode = (key: string) => find(site, { key })?.node;
  const exported = async (format: string, key = 'export-data-0') => {
    if ((site.state().inspect as { format?: string }).format !== format) await press(site, { key: `export-${format}` });
    const node = exportNode(key);
    return node?.type === 'Code' && typeof node.props.source === 'string' ? node.props.source : undefined;
  };
  await press(site, { key: 'nav-insights' });
  await press(site, { key: 'query-insights' });
  await press(site, { key: 'tab-projects' });
  expect(JSON.stringify(find(site, { key: 'datum-0' })?.node)).toContain('Alpha');
  expect(JSON.stringify(find(site, { key: 'datum-2' })?.node)).toContain('=cmd');
  expect(JSON.stringify(find(site, { key: 'datum-3' })?.node)).toContain('项目 #10');
  const projectDoc = await exported('json');
  const projects = projectDoc ? JSON.parse(projectDoc).rows : undefined;
  expect(projects?.map((row: { name: string | null; projectId: string; projectName: string | null }) =>
    [row.name, row.projectId, row.projectName])).toEqual([
    ['Alpha', '7', 'Alpha'], ['Alpha', '8', 'Alpha'], ['=cmd', '9', '=cmd'], [null, '10', null]]);
  const csv = await exported('csv');
  expect(typeof csv === 'string' && csv.includes('project_name')).toBe(true);
  expect(typeof csv === 'string' && csv.includes("'=cmd")).toBe(true);
  await press(site, { key: 'drill-1' });
  expect((site.state().inspect as { projectId?: string }).projectId).toBe('8');
  expect((site.state().inspect as { tab?: string }).tab).toBe('records');
  expect(calls.length).toBe(1);
  await press(site, { key: 'query-insights' });
  expect((calls[1] as { scope?: string }).scope).toBe('insights');
  expect((calls[1] as { project_id?: string }).project_id).toBe('8');
  await press(site, { key: 'clear-project' });
  await press(site, { key: 'query-insights' });
  await press(site, { key: 'rank-mode' });
  await press(site, { key: 'rank-projects' });
  await press(site, { key: 'query-insights' });
  expect(find(site, { text: '#1 · Alpha' })).toBeDefined();
  expect(find(site, { text: '#2 · Alpha' })).toBeDefined();
  expect(find(site, { text: '#4 · 项目 #10' })).toBeDefined();
  const rankedProjectDoc = await exported('json');
  const rankedProjects = rankedProjectDoc ? JSON.parse(rankedProjectDoc).rows : undefined;
  expect(rankedProjects?.map((row: { projectId: string; projectName: string | null }) =>
    [row.projectId, row.projectName])).toEqual([['7', 'Alpha'], ['8', 'Alpha'], ['9', '=cmd'], ['10', null]]);
  await press(site, { key: 'rank-drill-1' });
  expect((site.state().inspect as { projectId?: string }).projectId).toBe('8');
  expect((site.state().inspect as { tab?: string }).tab).toBe('records');
  expect((site.state().inspect as { rankGroup?: string }).rankGroup).toBe('records');
  await press(site, { key: 'query-insights' });
  expect((calls.at(-1) as { group?: string }).group).toBe('records');
  expect((calls.at(-1) as { project_id?: string }).project_id).toBe('8');
  expect(find(site, { text: 'sess · turn · Alpha' })).toBeDefined();
  expect(find(site, { text: /sess · turn2 · =cmd/ })).toBeDefined();
  const rankedRecordDoc = await exported('json');
  const rankedRecords = rankedRecordDoc ? JSON.parse(rankedRecordDoc).rows : undefined;
  expect(rankedRecords?.map((row: { projectId: string; projectName: string | null }) =>
    [row.projectId, row.projectName])).toEqual([['8', 'Alpha'], ['9', '=cmd']]);
  const recordsCsv = await exported('csv');
  expect(typeof recordsCsv === 'string' && recordsCsv.includes('project_name')).toBe(true);
  expect(typeof recordsCsv === 'string' && recordsCsv.includes("'=cmd")).toBe(true);
  expect(site.diagnostics).toEqual([]);
});

test('模型占比使用整个范围，四张用量卡和项目排名可预选完整排行且不发请求', async () => {
  const mix = { ...stat, model_count: 4, models: [
    { model: 'lab/中文', total_tokens: 120, average_tps: 37.5 }, { model: 'lab/second', total_tokens: 70, average_tps: null },
  ] };
  const board = { ...dashboard, turn: mix, session: mix, today: mix, project: { ...mix, rank: 2, project_count: 11 } };
  let calls = 0;
  const site = await mount({ register, id, site: 'pane', clock: 'fake', mcp: (_server, _tool, args) => {
    calls++;
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: board }) }] };
  } });
  await press(site, { key: 'query-dashboard' });
  expect(find(site, { text: '已归属项目用量排名 #2 / 11' })).toBeDefined();
  for (const scope of ['turn', 'session', 'today', 'project', 'projects']) {
    if (scope !== 'projects') {
      const bar = find(site, { key: `share-${scope}-0` })?.node;
      expect(bar?.type === 'Progress' && bar.props.valueText).toBe('50% · 120 tokens · 37.5 token/s');
    }
    await press(site, { key: `inspect-${scope}` });
    expect(site.state().page).toBe('insights');
    const args = site.state().inspect as { range: string; rankGroup: string; days: number };
    expect(args.rankGroup).toBe(scope === 'projects' ? 'projects' : 'models');
    expect(args.range).toBe(scope === 'today' || scope === 'projects' ? 'all' : scope);
    expect(args.days).toBe(scope === 'today' ? 1 : 365);
    await press(site, { key: 'nav-overview' });
  }
  expect(calls).toBe(1);
  expect(site.diagnostics).toEqual([]);
});


test('完整排行沿用同一快照翻到第 21 组，模型多选只在应用并查询后生效', async () => {
  const calls: object[] = [];
  const snapshot = { since_ms: 0, until_ms: 86400000, max_id: 230, max_message_id: 13 };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const query = args as { group: string; sort: string; direction: string; offset: number; limit: number };
    calls.push(query);
    const total = 23;
    const items = Array.from({ length: Math.min(query.limit, total - query.offset) }, (_, i) => {
      const position = query.offset + i + 1;
      const model = position === 1 ? null : position === 2 ? '' : position === 3 ? '—' : `实际模型-${position}`;
      return { ...stat, model, position, share: position === 1 ? 0 : 0.01 };
    });
    const report = { ...query, total, totals: stat, snapshot, has_more: query.offset + items.length < total, items };
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...query, observed_at_ms: 0, data: report }) }] };
  } });
  await press(site, { key: 'nav-insights' });
  await press(site, { key: 'rank-mode' });
  expect(calls).toEqual([]);
  await press(site, { key: 'query-insights' });
  expect(find(site, { text: /模型 · 1–10 \/ 23/ })).toBeDefined();
  expect(find(site, { text: /#1 · （未记录）/ })).toBeDefined();
  expect(find(site, { text: /#2 · （空字符串）/ })).toBeDefined();
  await press(site, { key: 'rank-model-0' });
  await press(site, { key: 'rank-model-1' });
  await press(site, { key: 'rank-model-2' });
  await press(site, { key: 'rank-last' });
  expect(calls.length).toBe(1);
  await press(site, { key: 'query-insights' });
  expect(calls[1]).toEqual({ ...calls[0], offset: 20, snapshot });
  expect(find(site, { text: '#21 · 实际模型-21' })).toBeDefined();
  await press(site, { key: 'rank-model-0' });
  await press(site, { key: 'apply-models' });
  expect(calls.length).toBe(2);
  await press(site, { key: 'query-insights' });
  expect(calls[2]).toEqual({ ...calls[0], models: [null, '', '—', '实际模型-21'] });
  await press(site, { key: 'rank-cost' });
  await press(site, { key: 'nav-general' });
  await press(site, { key: 'showCost' });
  await press(site, { key: 'nav-insights' });
  expect(find(site, { key: 'rank-cost' })).not.toBeDefined();
  expect(find(site, { key: 'rank-sort-actual' })).not.toBeDefined();
  expect(calls.length).toBe(3);
  expect(site.diagnostics).toEqual([]);
});

test('月历热力图在本地切月，闰日筛选不会自行发起查询', async () => {
  let calls = 0;
  const days = Array.from({ length: 365 }, (_, index) => ({ ...stat, day: new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10),
    total_tokens: index === 58 ? null : index === 59 ? 0 : index }));
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    calls++;
    const report = { all_projects: stat, models: [], projects: [], sessions: [], agents: [], days, hours: [], records: [] };
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: report }) }] };
  } });
  await press(site, { key: 'nav-insights' });
  await press(site, { key: 'days-365' });
  await press(site, { key: 'query-insights' });
  await press(site, { key: 'tab-days' });
  expect(find(site, { key: 'calendar-heatmap' })).toBeDefined();
  for (let i = 0; i < 10; i++) await press(site, { key: 'month-prev' });
  await press(site, { key: 'day-2024-02-29' });
  expect(find(site, { text: /2024-02-29 · 0 · 1 条记录/ })).toBeDefined();
  await press(site, { key: 'calendar-hours' });
  const filter = site.state().inspect as { startDate: string; endDate: string; tab: string };
  expect([filter.startDate, filter.endDate, filter.tab]).toEqual(['2024-02-29', '2024-02-29', 'hours']);
  expect(calls).toBe(1);
  expect(site.diagnostics).toEqual([]);
});


test('全筛选范围分位数与同一时刻对比保留实测零值，按日按小时切换仅使用缓存', async () => {
  const today = { ...stat, total_tokens: 0, cost_est_usd: 0 };
  const yesterday = { ...stat, total_tokens: 80, cost_est_usd: 0.5 };
  const performance = { samples: 84, average_tps: 41, peak_tps: 190, decode_ms: 4000, output_tokens: 164,
    request_samples: 0, request_ms: null, history: Array(32).fill(11), percentiles: {
      speed_tps: { samples: 84, p10: 4, p50: 52, p95: 171 },
      decode_ms: { samples: 84, p10: 7, p50: 20, p95: 90 },
      request_ms: { samples: 0, p10: null, p50: null, p95: null },
    } };
  const comparison = { as_of_ms: 0, cutoff: '08:00:00', today, yesterday,
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, state: hour < 8 ? 'past' : hour === 8 ? 'current' : 'future',
      today: hour === 8 ? today : null, yesterday: hour === 8 ? yesterday : null })) };
  const cost_breakdown = { input_usd: 0.125, output_usd: 0.25, cache_read_usd: 0, cache_write_usd: null, recorded_rows: 0, estimated_rows: 1 };
  const report = { all_projects: { ...stat, cost_est_usd: 0.375 }, performance, comparison, cost_breakdown,
    models: [], sessions: [], projects: [], agents: [], records: [], days: [], hours: [] };
  let calls = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    calls++;
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: report }) }] };
  } });
  await runCommand(site, 'zusage', 'today');
  await press(site, { key: 'tab-overview' });
  expect(find(site, { text: '解码速度 · 84 个样本' })).toBeDefined();
  expect(find(site, { text: /P50 52.0 token\/s · P95 171.0 token\/s/ })).toBeDefined();
  expect(find(site, { text: /P50 20 ms · P95 90 ms/ })).toBeDefined();
  expect(find(site, { text: '请求耗时 · 0 个样本' })).toBeDefined();
  expect(find(site, { text: '输入 · $0.125' })).toBeDefined();
  expect(find(site, { text: '缓存读 · $0' })).toBeDefined();
  await press(site, { key: 'compare-hour' });
  expect(find(site, { key: 'comparison-chart' })?.node.type).toBe('Svg');
  expect(find(site, { text: /08:00 · 进行中 · 今日 0 tokens · 昨日 80 tokens/ })).toBeDefined();
  expect(find(site, { text: '23:00 · 未来时段' })).toBeDefined();
  await press(site, { key: 'compare-cost' });
  expect(find(site, { text: /今日 \$0 · 昨日 \$0\.5/ })).toBeDefined();
  await press(site, { key: 'compare-day' });
  expect(find(site, { key: 'comparison-chart' })).not.toBeDefined();
  await press(site, { key: 'nav-general' });
  await press(site, { key: 'showCost' });
  await press(site, { key: 'nav-insights' });
  expect(find(site, { key: 'cost-breakdown' })).not.toBeDefined();
  expect(find(site, { key: 'compare-cost' })).not.toBeDefined();
  expect(calls).toBe(1);
  expect(site.diagnostics).toEqual([]);
});


test('分位数按每项的样本量独立显示，保留缺测与原始毫秒导出', async () => {
  const performance = { samples: 20, average_tps: 30, peak_tps: 60, output_tokens: 600, decode_ms: 20000, history: [40],
    percentiles: { speed_tps: { samples: 20, p10: 10, p50: 30, p95: 57 },
      decode_ms: { samples: 19, p10: null, p50: 550, p95: null }, request_ms: { samples: 4, p10: null, p50: null, p95: null } } };
  const report = { all_projects: stat, performance, models: [], sessions: [], projects: [], agents: [], records: [], days: [], hours: [] };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => ({ content: [{ type: 'text',
    text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: report }) }] }) });
  await runCommand(site, 'zusage', 'today');
  await press(site, { key: 'tab-overview' });
  expect(find(site, { text: 'P10 10.0 token/s · P50 30.0 token/s · P95 57.0 token/s' })).toBeDefined();
  expect(find(site, { text: 'P10 — · P50 550 ms · P95 —' })).toBeDefined();
  expect(find(site, { text: '请求耗时 · 4 个样本' })).toBeDefined();
  expect(find(site, { text: '样本不足 · P10 — · P50 — · P95 —' })).toBeDefined();
  await press(site, { key: 'export-json' });
  const json = find(site, { key: 'export-data-0' })?.node;
  const row = json?.type === 'Code' && typeof json.props.source === 'string' && JSON.parse(json.props.source).rows[0];
  expect([row.decode_ms_samples, row.decode_ms_p10, row.decode_ms_p50, row.decode_ms_p95]).toEqual([19, null, 550, null]);
  expect([row.request_ms_samples, row.request_ms_p10, row.request_ms_p50, row.request_ms_p95]).toEqual([4, null, null, null]);
  expect(site.diagnostics).toEqual([]);
});


test('完整工作流在真实工具面板按耗时及错误排序，只保留近期已匹配项', async () => {
  const sessionId = 'extension-test';
  const tools = { sessionId, total: 3, recent: [], errors: 1, denied: 0, agents: 1, groups: [
    { name: 'read', calls: 2, timed: 2, milliseconds: 420, denied: 0, errors: 0 },
    { name: 'write', calls: 1, timed: 1, milliseconds: 120, denied: 0, errors: 1 }],
    results: [{ name: 'write', status: 'error', duration: 120, agent: 'child', turn: 'agent-turn' }] };
  const turns = [{ sessionId, turnId: 'agent-turn', agentId: 'child', startedAt: 0, status: 'error', durationMs: 220, usage: null }];
  const site = await mount({ register, site: 'pane', id, state: { tools, turns }, clock: 'fake', mcp: () => ({ content: [] }) });
  await runCommand(site, 'zusage', 'tools');
  expect(find(site, { text: /工具累计耗时 540 ms · 实测 3\/3 · 均值 180 ms/ })).toBeDefined();
  expect(find(site, { text: /write · 子代理 · error · 120 ms/ })).toBeDefined();
  expect(find(site, { text: /近期工具 1 · 120 ms · 错误 1/ })).toBeDefined();
  const first = () => { const p = find(site, { type: 'Progress' })?.node; return p?.type === 'Progress' && p.props.label; };
  await press(site, { key: 'toolOrder-errors' });
  expect(first()).toBe('write');
  await press(site, { key: 'toolOrder-duration' });
  expect(first()).toBe('read');
  expect(site.diagnostics).toEqual([]);
});

test('项目图标库搜索、选择、清除和状态轮播样式不请求模型', async () => {
  let calls = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: () => { calls++; return { content: [] }; } });
  await press(site, { key: 'nav-tools-extra' });
  await press(site, { key: 'icon-next' });
  await press(site, { key: 'icon-search' }, '笔记本电脑');
  await press(site, { key: 'pick-icon-0' });
  const selected = find(site, { key: 'project-icon' })?.node;
  expect(selected?.type === 'Input' && selected.props.value).toBe('💻');
  await press(site, { key: 'reset-icon' });
  const cleared = find(site, { key: 'project-icon' })?.node;
  expect(cleared?.type === 'Input' && cleared.props.value).toBe('');
  await press(site, { key: 'icon-search' }, '');
  await press(site, { key: 'nav-carousel' });
  await press(site, { key: 'workMode-coding' });
  await press(site, { key: 'phraseStyle-chip' });
  expect(calls).toBe(0);
  expect(site.diagnostics).toEqual([]);
});

test('项目 Lucide 矢量图标支持页签搜索、分页、保存与手动输入校验', async () => {
  let calls = 0;
  let models = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft: 'draft left' },
    model: () => { models++; return { isAnswered: true, text: 'x' }; },
    mcp: () => { calls++; return { content: [] }; } });
  await press(site, { key: 'nav-tools-extra' });
  const labelOf = (key: string) => {
    const node = find(site, { key })?.node;
    return node?.type === 'Button' ? node.props.label : undefined;
  };
  const inputValue = (key: string) => {
    const node = find(site, { key })?.node;
    return node?.type === 'Input' ? node.props.value : undefined;
  };
  expect(labelOf('icon-tab-emoji')).toBe('表情');
  expect(labelOf('icon-tab-lucide')).toBe('矢量图标');
  expect(inputValue('icon-search')).toBe('');
  await press(site, { key: 'icon-tab-lucide' });
  expect(find(site, { text: /1 \/ 17/ })).toBeDefined();
  await press(site, { key: 'icon-next' });
  expect(find(site, { text: /2 \/ 17/ })).toBeDefined();
  await press(site, { key: 'icon-prev' });
  await press(site, { key: 'icon-search' }, '  CODE  ');
  expect(inputValue('icon-search')).toBe('CODE');
  expect(find(site, { key: 'pick-icon-row-0' })?.node.type).toBe('Box');
  const preview = find(site, { key: 'pick-icon-glyph-0' })?.node;
  expect(preview?.type).toBe('Svg');
  expect(preview?.type === 'Svg' && preview.props.width).toBe(18);
  expect(preview?.type === 'Svg' && preview.props.height).toBe(18);
  const previewSource = preview?.type === 'Svg' && typeof preview.props.source === 'string' ? preview.props.source : '';
  expect(previewSource.includes('stroke="#94969f"')).toBe(true);
  expect(find(site, { label: '代码 · code' })).toBeDefined();
  await press(site, { key: 'pick-icon-0' });
  expect(inputValue('project-icon')).toBe('lucide:code');
  const titleGlyph = () => find(site, { key: 'project-glyph' })?.node;
  const titleParts = () => {
    const node = titleGlyph();
    if (node?.type !== 'Svg' || typeof node.props.source !== 'string') return undefined;
    return { width: node.props.width, height: node.props.height, source: node.props.source };
  };
  expect(titleParts()?.width).toBe(14);
  expect(titleParts()?.height).toBe(14);
  expect(titleParts()?.source.includes('stroke="#259eea"')).toBe(true);
  expect(/currentColor|<script|onload|href/i.test(titleParts()?.source ?? '')).toBe(false);
  await press(site, { key: 'project-icon' }, 'lucide:git-branch');
  expect(inputValue('project-icon')).toBe('lucide:git-branch');
  expect(titleGlyph()?.type).toBe('Svg');
  await press(site, { key: 'project-icon' }, 'lucide:not-real');
  expect(inputValue('project-icon')).toBe('lucide:git-branch');
  expect(titleGlyph()?.type).toBe('Svg');
  await press(site, { key: 'project-icon' }, 'Lab');
  expect(inputValue('project-icon')).toBe('Lab');
  expect(find(site, { key: 'project-glyph' })).not.toBeDefined();
  await press(site, { key: 'project-icon' }, 'lucide:terminal');
  expect(inputValue('project-icon')).toBe('lucide:terminal');
  expect(titleGlyph()?.type).toBe('Svg');
  await press(site, { key: 'icon-tab-emoji' });
  expect(inputValue('icon-search')).toBe('');
  await press(site, { key: 'icon-search' }, '笔记本电脑');
  expect(find(site, { key: 'pick-icon-0' })?.node.type).toBe('Button');
  await press(site, { key: 'icon-tab-lucide' });
  expect(inputValue('icon-search')).toBe('CODE');
  await press(site, { key: 'icon-tab-emoji' });
  expect(inputValue('icon-search')).toBe('笔记本电脑');
  await press(site, { key: 'reset-icon' });
  expect(inputValue('project-icon')).toBe('');
  await press(site, { key: 'icon-search' }, '');
  await press(site, { key: 'icon-tab-lucide' });
  await press(site, { key: 'icon-search' }, '');
  await press(site, { key: 'icon-tab-emoji' });
  expect(calls).toBe(0);
  expect(models).toBe(0);
  expect(site.diagnostics).toEqual([]);
});


test('改写风格和历史操作只使用当前草稿，复制区、搜索、重用和清除均不发送请求', async () => {
  const requests: string[] = [];
  const templates: string[] = [];
  const original = '  测试原文\n保留格式  ';
  const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft: original },
    model: request => {
      requests.push(request.prompt);
      templates.push(request.system ?? '');
      return { isAnswered: true, text: requests.length === 1 ? 'First result' : '第二组改写' };
    }, mcp: () => ({ content: [] }) });
  await press(site, { key: 'nav-tools-extra' });
  expect(find(site, { text: /0.3.41 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.40 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.39 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.38 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.37 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.36 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.35 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.34 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.33 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.32 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.31 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.30 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.29 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.28 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.6 · 多仓库 Git/ })).toBeDefined();
  expect(find(site, { text: /0.3.26 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.25 ·/ })).toBeDefined();
  expect(find(site, { text: /0.3.24 ·/ })).toBeDefined();
  expect(find(site, { text: /默认开启/ })).toBeDefined();
  expect(find(site, { text: /所有会话和工作区共享并保存在本机/ })).toBeDefined();
  expect(find(site, { text: /关闭后仅本次运行内存可用，重载后内存清空/ })).toBeDefined();
  expect(find(site, { text: /此前已保存到本机的历史副本保留，重新开启后恢复/ })).toBeDefined();
  expect(find(site, { text: /重用只填入空白输入框，不覆盖草稿/ })).toBeDefined();
  expect(find(site, { text: '增强历史（全部会话）' })).toBeDefined();
  const persist = find(site, { key: 'enhance-history-persist' })?.node;
  expect(persist?.type === 'Switch' && persist.props.checked).toBe(true);
  expect(persist?.type === 'Switch' && persist.props.label).toBe('在本机保存增强历史');
  await press(site, { key: 'style-concise' });
  expect(requests).toEqual([]);
  await press(site, { key: 'enhance-draft' });
  await press(site, { key: 'style-structured' });
  await press(site, { key: 'enhance-draft' });
  expect(requests).toEqual([original, original]);
  expect(templates[0]).not.toBe(templates[1]);
  expect(templates[1]).not.toContain('First result');
  await press(site, { key: 'select-revision-1' });
  expect(find(site, { text: 'First result' })).toBeDefined();
  await press(site, { key: 'copy-before-1' });
  const before = find(site, { key: 'revision-copy-before' })?.node;
  expect(before?.type === 'Code' && before.props.source).toBe(original);
  await press(site, { key: 'copy-after-1' });
  const after = find(site, { key: 'revision-copy-after' })?.node;
  expect(after?.type === 'Code' && after.props.source).toBe('First result');
  await press(site, { key: 'fill-before-1' });
  await press(site, { key: 'fill-1' });
  expect(site.effects.some(effect => effect.type === 'prompt.fill')).toBe(false);
  await press(site, { key: 'revision-filter' }, 'FIRST RESULT');
  expect(find(site, { text: 'First result' })).toBeDefined();
  expect(find(site, { text: '第二组改写' })).not.toBeDefined();
  await press(site, { key: 'revision-filter' }, 'unmatched private search');
  expect(find(site, { text: /没有匹配的增强历史/ })).toBeDefined();
  expect(JSON.stringify(site.state())).not.toContain('unmatched private search');
  await press(site, { key: 'clear-revision-filter' });
  await press(site, { key: 'remove-revision-0' });
  expect(find(site, { text: 'First result' })).toBeDefined();
  await press(site, { key: 'clear-revisions' });
  expect(find(site, { key: 'revision-filter' })).not.toBeDefined();
  expect(JSON.stringify(site.state())).not.toContain('测试原文');
  expect(JSON.stringify(site.state())).not.toContain('First result');
  expect(requests).toEqual([original, original]);
  expect(site.diagnostics).toEqual([]);
});

test('手动选择已查询的备选模型，主模型失败时不自动重试，不合格的模型不能选为备选', async () => {
  const requests: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft: 'only this draft' },
    model: request => {
      requests.push(`${request.model}|${request.prompt}`);
      return requests.length === 1 ? { isAnswered: false, reason: 'timeout' } : { isAnswered: true, text: 'manual alternate result' };
    }, mcp: (_server, _tool, args) => ({ content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true,
      ...args as object, observed_at_ms: 0, data: { models: [{ ...data, model: 'lab/alternate' }, { ...data, model: 'bare' }] } }) }] }) });
  await press(site, { key: 'nav-tools-extra' });
  await press(site, { key: 'enhance-model' }, 'lab/primary');
  await press(site, { key: 'model-filter' }, '');
  await press(site, { key: 'query-models' });
  expect(find(site, { key: 'alternate-model-1' })).not.toBeDefined();
  await press(site, { key: 'alternate-model-0' });
  expect(requests).toEqual([]);
  await press(site, { key: 'enhance-draft' });
  expect(requests).toEqual(['lab/primary|only this draft']);
  expect(find(site, { key: 'revision-0' })).not.toBeDefined();
  await press(site, { key: 'enhance-alternate' });
  expect(requests).toEqual(['lab/primary|only this draft', 'lab/alternate|only this draft']);
  expect(find(site, { text: 'manual alternate result' })).toBeDefined();
  expect(find(site, { label: '增强草稿 · lab/primary' })).toBeDefined();
  await press(site, { key: 'clear-alternate' });
  await press(site, { key: 'clear-revisions' });
  expect(find(site, { key: 'enhance-alternate' })).not.toBeDefined();
  expect(site.effects.some(effect => effect.type === 'prompt.fill')).toBe(false);
  expect(site.diagnostics).toEqual([]);
});

test('空白草稿、过长草稿和空回复均不会生成历史或追加收费请求', async () => {
  for (const draft of ['', '  \n ', 'x'.repeat(4097), 'normal draft']) {
    let calls = 0;
    const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft },
      model: () => { calls++; return { isAnswered: true, text: '   ' }; }, mcp: () => ({ content: [] }) });
    await press(site, { key: 'nav-tools-extra' });
    await press(site, { key: 'alternate-session-model' });
    await press(site, { key: 'enhance-alternate' });
    expect(calls).toBe(draft === 'normal draft' ? 1 : 0);
    expect(find(site, { key: 'revision-0' })).not.toBeDefined();
    await press(site, { key: 'clear-alternate' });
    expect(site.effects.some(effect => effect.type === 'prompt.fill')).toBe(false);
    expect(site.diagnostics).toEqual([]);
  }
});


test('增强历史每组保留最新 100 条，超出裁剪且搜索和选择仍一致', async () => {
  const requests: string[] = [];
  const mcpCalls: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft: 'shared draft' },
    model: request => {
      requests.push(request.prompt);
      return { isAnswered: true, text: `result-${String(requests.length).padStart(4, '0')}` };
    }, mcp: (_server, _tool, args) => { mcpCalls.push(String((args as { scope?: string }).scope)); return { content: [] }; } });
  await press(site, { key: 'nav-tools-extra' });
  for (let i = 0; i < 101; i++) await press(site, { key: 'enhance-draft' });
  expect(requests.length).toBe(101);
  expect(mcpCalls).toEqual([]);
  const button = (index: number) => find(site, { key: `select-revision-${index}` })?.node;
  const label = (index: number) => {
    const node = button(index);
    return node?.type === 'Button' ? node.props.label : undefined;
  };
  expect(label(0)).toBe('#100 · shared draft');
  expect(label(99)).toBe('#1 · shared draft');
  expect(button(100)).not.toBeDefined();
  expect(find(site, { text: 'result-0001' })).not.toBeDefined();
  await press(site, { key: 'revision-filter' }, 'result-0001');
  expect(find(site, { text: /没有匹配的增强历史/ })).toBeDefined();
  await press(site, { key: 'revision-filter' }, 'result-0002');
  expect(label(0)).toBe('#1 · shared draft');
  expect(button(1)).not.toBeDefined();
  expect(find(site, { text: 'result-0002' })).toBeDefined();
  await press(site, { key: 'clear-revision-filter' });
  await press(site, { key: 'select-revision-99' });
  expect(find(site, { text: 'result-0002' })).toBeDefined();
  expect(find(site, { text: 'result-0001' })).not.toBeDefined();
  await press(site, { key: 'select-revision-0' });
  expect(find(site, { text: 'result-0101' })).toBeDefined();
  expect(find(site, { text: 'result-0002' })).not.toBeDefined();
  expect(requests.length).toBe(101);
  expect(mcpCalls).toEqual([]);
  expect(JSON.stringify(site.state())).not.toContain('shared draft');
  expect(JSON.stringify(site.state())).not.toContain('result-0101');
  expect(site.diagnostics).toEqual([]);
});

test('增强历史本机保存开关默认开启，切换只更新本机设置且不触发模型或 MCP', async () => {
  const requests: string[] = [];
  const calls: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft: 'fixture draft' },
    model: request => { requests.push(request.prompt); return { isAnswered: true, text: 'fixture rewrite' }; },
    mcp: (_server, _tool, args) => { calls.push((args as { scope: string }).scope); return { content: [] }; } });
  await press(site, { key: 'nav-tools-extra' });
  expect(find(site, { text: /默认开启/ })).toBeDefined();
  expect(find(site, { text: /所有会话和工作区共享并保存在本机/ })).toBeDefined();
  expect(find(site, { text: /关闭后仅本次运行内存可用，重载后内存清空/ })).toBeDefined();
  const toggle = () => find(site, { key: 'enhance-history-persist' })?.node;
  const unpack = () => {
    const node = toggle();
    return node?.type === 'Switch' ? { checked: node.props.checked, label: node.props.label } : undefined;
  };
  expect(unpack()).toEqual({ checked: true, label: '在本机保存增强历史' });
  expect(requests).toEqual([]);
  expect(calls).toEqual([]);
  await press(site, { key: 'enhance-draft' });
  expect(requests).toEqual(['fixture draft']);
  expect(calls).toEqual([]);
  expect(find(site, { text: 'fixture rewrite' })).toBeDefined();
  expect(find(site, { text: '清除增强历史' })).toBeDefined();
  await press(site, { key: 'enhance-history-persist' });
  expect(unpack()?.checked).toBe(false);
  await press(site, { key: 'nav-display' });
  await press(site, { key: 'lang-en' });
  await press(site, { key: 'nav-tools-extra' });
  expect(unpack()).toEqual({ checked: false, label: 'Save enhancement history on this machine' });
  expect(find(site, { text: 'Enhancement history (all sessions)' })).toBeDefined();
  expect(find(site, { text: /On by default/ })).toBeDefined();
  expect(requests).toEqual(['fixture draft']);
  expect(calls).toEqual([]);
  expect(site.diagnostics).toEqual([]);
});

test('会话上下文开关默认关闭，开启后显示轮数、长度与回退选项，草稿仅发送当前草稿', async () => {
  const requests: { prompt: string; system?: string }[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', composer: { draft: '上下文草稿' },
    model: request => {
      requests.push(request);
      return { isAnswered: true, text: '含上下文改写' };
    }, mcp: () => ({ content: [] }) });
  await press(site, { key: 'nav-tools-extra' });
  const contextSwitch = () => {
    const node = find(site, { key: 'enhance-context-enabled' })?.node;
    return node?.type === 'Switch' ? node : undefined;
  };
  const need = (query: Parameters<typeof find>[1], name: string) => {
    const found = find(site, query);
    if (!found) throw new Error(`missing ${name}: ${JSON.stringify(query)}`);
    return found;
  };
  expect(contextSwitch()?.props.checked).toBe(false);
  expect(contextSwitch()?.props.label).toBe('携带近期会话上下文');
  expect(find(site, { key: 'enhance-context-turns-1' })).not.toBeDefined();
  expect(find(site, { key: 'enhance-context-chars-4000' })).not.toBeDefined();
  expect(find(site, { key: 'enhance-context-fallback' })).not.toBeDefined();
  need({ text: /默认关闭/ }, 'default off explanation');
  need({ text: /工具日志/ }, 'excluded sources explanation');
  need({ text: /暂存在本次运行内存/ }, 'memory only explanation');
  need({ text: /关闭开关会取消在途/ }, 'abort explanation');
  need({ text: /0\.3\.30 ·/ }, 'release note');
  expect(requests).toEqual([]);
  await press(site, { key: 'enhance-context-enabled' });
  expect(contextSwitch()?.props.checked).toBe(true);
  for (const key of ['enhance-context-turns-1', 'enhance-context-turns-3', 'enhance-context-turns-5',
    'enhance-context-turns-10', 'enhance-context-chars-4000', 'enhance-context-chars-8000',
    'enhance-context-chars-12000', 'enhance-context-chars-20000', 'enhance-context-fallback']) {
    need({ key }, key);
  }
  need({ label: '增强草稿（含上下文） · test/model' }, 'context draft label');
  await press(site, { key: 'enhance-context-turns-5' });
  await press(site, { key: 'enhance-context-chars-4000' });
  await press(site, { key: 'enhance-context-fallback' });
  await press(site, { key: 'alternate-session-model' });
  need({ label: '仅用备选增强一次（含上下文） · test/model' }, 'context alternate label');
  await press(site, { key: 'clear-alternate' });
  expect(requests).toEqual([]);
  await press(site, { key: 'enhance-draft' });
  expect(requests.length).toBe(1);
  expect(requests[0].prompt).toBe('上下文草稿');
  expect(requests[0].system).not.toContain('Recent completed conversation');
  expect(need({ key: 'enhance-context-note' }, 'context note').node.type).toBe('Text');
  need({ text: '上下文：无可用历史，本次仅增强草稿' }, 'empty history note');
  need({ text: '含上下文改写' }, 'rewrite result');
  await press(site, { key: 'probe-model' });
  expect(requests.length).toBe(2);
  expect(requests[1].prompt).toBe('Reply 1');
  expect(requests[1].system).toBe(undefined);
  await press(site, { key: 'enhance-context-enabled' });
  expect(contextSwitch()?.props.checked).toBe(false);
  expect(find(site, { key: 'enhance-context-turns-1' })).not.toBeDefined();
  need({ label: '增强草稿 · test/model' }, 'disabled draft label');
  expect(find(site, { label: '仅用备选增强一次 · test/model' })).not.toBeDefined();
  expect(site.diagnostics).toEqual([]);
});

test('多仓库汇总与工作树明细按点击切换，命令和选项不自动读取 Git 或模型', async () => {
  const calls: string[] = [];
  const repos = [
    { name: 'app', branch: 'main', ok: true, changed: 1, added: 2, deleted: 0, ahead: 0, behind: 2 },
    { name: '子目录', branch: 'dev', ok: true, changed: 2, added: 4, deleted: 3, ahead: null, behind: null, worktree: true },
    { name: 'unavailable', ok: false, error: 'git_unavailable' },
  ];
  const git = { branch: 'main', changed: 3, added: 6, deleted: 3, ahead: null, behind: null, worktree: true,
    repos, repo_count: 3, success_count: 2, failed_count: 1 };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const { scope } = args as { scope: string };
    calls.push(scope);
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0,
      git_available: true, data: scope === 'git' ? git : dashboard }) }] };
  } });
  await runCommand(site, 'zusage', 'enhance');
  expect(find(site, { key: 'enhance-draft' })).toBeDefined();
  await runCommand(site, 'zusage', 'git');
  expect(find(site, { key: 'git-help' })).toBeDefined();
  expect(find(site, { key: 'query-git' })).not.toBeDefined();
  expect(calls).toEqual([]);
  await press(site, { key: 'query-dashboard' });
  await press(site, { key: 'query-git' });
  expect(find(site, { text: '工作区汇总 · 2/3 个仓库 · 3 项变更' })).toBeDefined();
  await press(site, { key: 'git-repo-1' });
  expect(find(site, { text: '分支 dev · 2 项变更' })).toBeDefined();
  expect(find(site, { text: '关联工作树' })).toBeDefined();
  await press(site, { key: 'git-repo-2' });
  expect(find(site, { text: '不可用 · 未计入汇总' })).toBeDefined();
  await press(site, { key: 'nav-display' });
  await press(site, { key: 'lang-en' });
  await press(site, { key: 'nav-git' });
  await press(site, { key: 'git-repo-0' });
  expect(find(site, { text: 'Branch main · 1 change' })).toBeDefined();
  expect(find(site, { text: 'Behind 2' })).toBeDefined();
  await press(site, { key: 'git-all' });
  expect(find(site, { text: 'Workspace total · 2/3 repositories · 3 changes' })).toBeDefined();
  expect(calls).toEqual(['dashboard', 'git']);
  expect(site.diagnostics).toEqual([]);
});


test('当前样本的思考时间独立显示，缺测不显示，零值与超过解码时间的值都保留', async () => {
  for (const thinking of [0, 2937, null]) {
    const snapshot = { ...dashboard, performance: { ...dashboard.performance, thinking_duration_ms: thinking } };
    const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => ({ content: [{ type: 'text',
      text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: snapshot }) }] }) });
    await press(site, { key: 'query-dashboard' });
    expect(Boolean(find(site, { text: /思考 \d+ ms（可能与解码、请求耗时重叠）/ }))).toBe(thinking !== null);
    if (thinking !== null) expect(find(site, { text: `思考 ${thinking} ms（可能与解码、请求耗时重叠）` })).toBeDefined();
    expect(find(site, { text: '3.50 s' })).toBeDefined();
    expect(site.diagnostics).toEqual([]);
  }
});

test('六组实测排行保留零毫秒、缺测、项目精度和筛选，钻取与清除只在手动查询后读取', async () => {
  const projectId = '9223372036854775807';
  const performance = { samples: 2, average_tps: 32.5, peak_tps: 60, output_tokens: 130, decode_ms: 4000,
    request_ms: 1550, request_samples: 1, average_request_ms: 1550, thinking_duration_ms: 0, thinking_samples: 2 };
  const row = { ...stat, model: '模型甲', project_id: projectId, agent_name: '代理甲', session_id: '会话甲',
    id: 101, ts: 1000, turn_id: '第一轮', performance };
  const calls: object[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const query = args as { group?: string; sort?: string };
    calls.push(query);
    const report = query.group ? { ...query, total: 2, totals: stat, snapshot: { since_ms: 0, until_ms: 86400000, max_id: 101 },
      has_more: false, items: [{ ...row, position: 1, share: null }, { ...row, position: 2, share: null, performance: null, project_id: null }] }
      : { all_projects: stat, models: [row], sessions: [row], projects: [row], agents: [row], records: [row], days: [], hours: [] };
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...query, observed_at_ms: 0, data: report }) }] };
  } });
  await press(site, { key: 'nav-insights' });
  await press(site, { key: 'range-session' });
  await press(site, { key: 'days-7' });
  await press(site, { key: 'query-insights' });
  for (const group of ['models', 'agents', 'sessions', 'cost', 'records', 'projects']) {
    await press(site, { key: `tab-${group}` });
    await press(site, { key: 'sort-thinking' });
    expect(find(site, { text: /思考耗时 0 ms \(2\/2\)/ })).toBeDefined();
    expect(find(site, { text: /累计请求耗时 1.55 s \(1\/2\) · 平均请求耗时 1.55 s/ })).toBeDefined();
  }
  expect(calls.length).toBe(1);
  await press(site, { key: 'rank-mode' });
  await press(site, { key: 'rank-sort-avg_request' });
  await press(site, { key: 'query-insights' });
  expect(find(site, { text: /加权均速 32.5 token\/s/ })).toBeDefined();
  expect(find(site, { text: /思考耗时 —/ })).toBeDefined();
  expect(find(site, { key: 'rank-drill-1' })).not.toBeDefined();
  await press(site, { key: 'rank-drill-0' });
  expect(find(site, { text: `精确项目筛选 · ${projectId}` })).toBeDefined();
  expect(calls.length).toBe(2);
  await press(site, { key: 'query-insights' });
  expect(calls[2]).toEqual({ ...calls[1], group: 'records', project_id: projectId });
  await press(site, { key: 'export-json' });
  const exported = find(site, { key: 'export-data-0' })?.node;
  expect(exported?.type === 'Code' && exported.props.source).toContain('"thinkingDurationMs": 0');
  await press(site, { key: 'clear-project' });
  expect(calls.length).toBe(3);
  await press(site, { key: 'query-insights' });
  expect(calls[3]).toEqual(calls[1]);
  expect(site.diagnostics).toEqual([]);
});


test('上下文仅保留归并后的固定分类，关闭建议后仍展示分项用量', async () => {
  const breakdown = [{ kind: 'toolResult', tokens: 7 }, { kind: 'tool_output', tokens: 23 },
    { kind: 'history', tokens: 12 }, { kind: 'private file', tokens: 6 }, { kind: 'files', tokens: 0 }];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', usage: {
    startedAt: 0, context: { window: 100, percent: 50, tokens: 50, breakdown }, rateLimits: [] }, mcp: () => ({ content: [] }) });
  expect(find(site, { text: '优先检查 · 工具输出' })).toBeDefined();
  expect(find(site, { text: '未分类 2 tokens' })).toBeDefined();
  expect(find(site, { text: /private file/ })).not.toBeDefined();
  const part = find(site, { key: 'component-0' })?.node;
  expect(part?.type === 'Progress' && part.props.valueText).toBe('30 tokens · 60%');
  await press(site, { key: 'nav-general' });
  await press(site, { key: 'showContextTips' });
  await press(site, { key: 'nav-overview' });
  expect(find(site, { text: /优先检查|限制日志/ })).not.toBeDefined();
  expect(find(site, { key: 'context-part-files' })).toBeDefined();
  expect(site.diagnostics).toEqual([]);
});

// The public SDK mounts session.start and accepts a state seed, but exposes no emit(turn.complete).
// The companion desktop test replays the real turn callbacks before and after the same transitions.
test('主轮完成后同日且用量一致的实时读数仍可打开本轮与会话模型明细', async () => {
  const totals = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 60, cacheWriteTokens: 40 };
  const usage = { totals, startedAt: 0, context: { percent: 0, tokens: 0, window: 1000 }, rateLimits: [] as never[] };
  const sessionId = 'extension-test';
  const turnId = 'offline-primary';
  const model = { ...stat, models: [{ model: 'offline/model', total_tokens: 240, average_tps: 12.5 }], model_count: 1 };
  const turns = [{ sessionId, turnId, agentId: null, startedAt: 0, status: 'completed', durationMs: 400, usage: totals }];
  for (const scenario of ['same', 'other-turn', 'other-counts', 'incomplete']) {
    const calls: string[] = [];
    const report = scenario === 'other-counts' ? { ...model, input_tokens: 101, cache_read_tokens: 59 } :
      scenario === 'incomplete' ? { ...model, input_tokens: null } : model;
    const observed = scenario === 'other-turn' ? 'offline-other' : turnId;
    const site = await mount({ register, site: 'above-prompt', clock: 'fake', usage, state: { turns }, mcp: (_server, _tool, args) => {
      const scope = (args as { scope: string }).scope;
      calls.push(scope);
      const data = scope === 'dashboard' ? { ...dashboard, turn: { ...report, turn_id: observed }, turn_id: observed,
        session: report, metric_hover_id: 'aa22bb33' } : { hover_id: 'ccccdddd' };
      return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, data, observed_at_ms: 1000 }) }] };
    } });
    const icons = () => JSON.stringify(site.tree());
    await site.advance(1000);
    if (scenario === 'same') {
      for (const name of ['本轮', '会话']) expect(icons()).toContain(`${name} · 用量状态栏 #aa22bb33`);
    }
    await site.advance(31000);
    expect(icons()).toContain('↑100 ↓40');
    for (const name of ['本轮', '会话']) {
      const match = icons().match(new RegExp(`${name} · 用量状态栏 #[a-f0-9]+`));
      expect([scenario, name, match?.[0]]).toEqual([scenario, name, `${name} · 用量状态栏 #${scenario === 'same' ? 'aa22bb33' : 'ccccdddd'}`]);
    }
    expect(calls).toEqual(['dashboard','hover']);
    expect(site.diagnostics).toEqual([]);
  }
});


test('会话精确下钻保留完整编号，自动跨日分时和牌价覆盖仅使用已取回的统计', async () => {
  const name = '  ' + '测'.repeat(205) + '尾 ';
  const calls: object[] = [];
  const start = new Date(2026, 11, 14).getTime();
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    calls.push(args as object);
    const report = { all_projects: stat, models: [{ ...stat, model: 'local' }], sessions: [{ ...stat, session_id: name }],
      records: [{ ...stat, session_id: name, id: 12, ts: 200, model: 'local' }], projects: [], agents: [], days: [], hours: [],
      sampled_at_ms: start + 26*3600000, since_ms: start, until_ms: start + 48*3600000, trend_unit: 'hour',
      hourly: [{ ...stat, day: '2026-12-14', hour: 23, bucket_ms: start+23*3600000 },
        { ...stat, day: '2026-12-15', hour: 1, bucket_ms: start+25*3600000 }],
      cost_coverage: { rows: 1, exact: 0, fuzzy: 0, default: 1, missing: 0, estimated_rows: 0, recorded_rows: 0 } };
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: report }) }] };
  } });
  await press(site, { key: 'nav-insights' });
  await press(site, { key: 'query-insights' });
  await press(site, { key: 'tab-days' });
  const chart = find(site, { key: 'usage-trend' })?.node;
  expect(chart?.type === 'Svg' && chart.props.alt).toContain('2026-12-14 23:00 – 2026-12-15 01:00');
  await press(site, { key: 'tab-cost' });
  const tier = find(site, { key: 'cost-tier-default' })?.node;
  expect(tier?.type === 'Progress' && tier.props.valueText).toBe('1 / 1 · 100.0%');
  await press(site, { key: 'tab-sessions' });
  await press(site, { key: 'drill-0' });
  expect(calls.length).toBe(1);
  await press(site, { key: 'query-insights' });
  expect(calls[1]).toEqual({ ...calls[0], session_exact: name });
  await press(site, { key: 'export-json' });
  const doc = find(site, { key: 'export-data-0' })?.node;
  expect(doc?.type === 'Code' && doc.props.source).toContain(name);
  await press(site, { key: 'clear-session' });
  expect(calls.length).toBe(2);
  expect(site.diagnostics).toEqual([]);
});


test('资源中心独立采样，定时体检可取消，离开后不再调用，原生报告只保留数值', async () => {
  let t=0;
  const calls:string[]=[];
  const site=await mount({register,site:'pane',id,clock:'fake',mcp:(_server,_tool,args)=>{
    const {scope}=args as {scope:string};
    if(scope!=='resources') return {content:[]};
    calls.push(scope);
    const resources={local:true,sampled_at_ms:t,cpu_percent:84,memory_percent:35,disk_percent:52,plugin_cpu_percent:0,
      plugin_memory_bytes:3145728,memory_used_bytes:7*2**30,memory_total_bytes:20*2**30,disk_free_bytes:48*2**30,
      disk_total_bytes:100*2**30,project_disk_percent:60,project_disk_free_bytes:40*2**30,
      project_disk_total_bytes:100*2**30,workspace_drive:'D:',project_path:'D:\\PRIVATE',sample_ms:100,private:'no-export'};
    return {content:[{type:'text',text:JSON.stringify({version:1,ok:true,...args as object,observed_at_ms:t,data:{resources,metric_hover_id:'facebead'}})}]};
  }});
  await press(site,{key:'nav-system'});
  expect(calls).toEqual([]);
  await press(site,{key:'sys-cpuWarn'},'75/96');
  const threshold=find(site,{key:'sys-cpuWarn'})?.node;
  expect(threshold?.type==='Input' && threshold.props.value).toBe('75/96');
  await press(site,{key:'resource-start'});
  expect(calls.length).toBe(1);
  expect(find(site,{key:'resource-disk'})).toBeDefined();
  expect(find(site,{key:'resource-project'})).toBeDefined();
  expect(find(site,{text:'项目卷已用 60%'})).toBeDefined();
  expect(find(site,{text:/可用 40 GiB \/ 总量 100 GiB/})).toBeDefined();
  expect(find(site,{text:/CPU 0% · 工作集 3 MiB/})).toBeDefined();
  expect(JSON.stringify(site.state())).not.toMatch(/PRIVATE|workspace_drive|project_path/);
  t=2000;
  await site.advance(2000);
  expect(calls.length).toBe(2);
  expect(find(site,{text:/采样中 · 2\/6/})).toBeDefined();
  const report=find(site,{key:'resource-report'})?.node;
  const source=report?.type==='Code' ? report.props.source : undefined;
  expect(typeof source==='string' && JSON.parse(source).count===2 && !/facebead|no-export|session_id|PRIVATE|workspace_drive/.test(source)).toBe(true);
  const parsed=typeof source==='string' ? JSON.parse(source) : undefined;
  expect(parsed.samples[0].project_disk_percent).toBe(60);
  expect(parsed.samples[0].project_disk_free_bytes).toBe(40*2**30);
  expect(parsed.samples[0].project_disk_total_bytes).toBe(100*2**30);
  expect(parsed.metrics.find((item:{field:string})=>item.field==='projectDisk')?.peak).toBe(60);
  expect(parsed.scope).toBe('local-system-and-plugin-mcp');
  expect(parsed.volume).toBe('system');
  expect(parsed.coverage).toBe('plugin-mcp-only');
  await press(site,{key:'resource-cancel'});
  t=4000;
  await site.advance(2000);
  expect(calls.length).toBe(2);
  expect(find(site,{text:/已取消/})).toBeDefined();
  await press(site,{key:'resource-start'});
  await press(site,{key:'nav-general'});
  t=6000;
  await site.advance(2000);
  expect(calls.length).toBe(3);
  expect(site.diagnostics).toEqual([]);
});

test('工作区盘符只提取盘符，项目卷读数校验并保留系统五项覆盖', async () => {
  expect(workspaceDrive('D:\\work\\proj')).toBe('D:');
  expect(workspaceDrive('d:/work')).toBe('D:');
  expect(workspaceDrive('D:\\')).toBe('D:');
  for (const value of ['/workspace', '\\\\server\\share\\proj', 'D:relative', 'C:', '', undefined, '1:\\work', ' D:\\work']) {
    expect(workspaceDrive(value)).toBe(undefined);
  }
  const observed = 1_700_000_000_000;
  const raw = { local: true, disk_scope: 'system', plugin_scope: 'mcp', sampled_at_ms: observed,
    cpu_percent: 20, disk_percent: 50, disk_free_bytes: 50, disk_total_bytes: 100,
    project_disk_percent: 61, project_disk_free_bytes: 39, project_disk_total_bytes: 100,
    workspace_drive: 'D:', project_path: 'D:\\PRIVATE' };
  const point = readResources(raw, observed);
  expect(point?.projectDisk).toBe(61);
  expect(point?.projectCapacity).toBe(100);
  expect(point?.projectFree).toBe(39);
  expect(JSON.stringify(point)).not.toMatch(/PRIVATE|workspace_drive|D:/);
  for (const bad of [101, -1, true, NaN, Infinity, '60']) {
    const parsed = readResources({ ...raw, project_disk_percent: bad }, observed);
    expect(parsed?.projectDisk).toBe(null);
    expect(parsed?.projectCapacity).toBe(100);
    expect(parsed?.projectFree).toBe(39);
  }
  for (const [patch, capacity, free] of [
    [{ project_disk_total_bytes: 0 }, null, null],
    [{ project_disk_total_bytes: 1.5 }, null, null],
    [{ project_disk_total_bytes: Number.MAX_SAFE_INTEGER + 1 }, null, null],
    [{ project_disk_total_bytes: undefined }, null, null],
    [{ project_disk_free_bytes: 101 }, 100, null],
    [{ project_disk_free_bytes: 1.5 }, 100, null],
    [{ project_disk_free_bytes: -1 }, 100, null],
    [{ project_disk_free_bytes: undefined }, 100, null],
  ] as const) {
    const parsed = readResources({ ...raw, ...patch }, observed);
    expect(parsed?.projectCapacity).toBe(capacity);
    expect(parsed?.projectFree).toBe(free);
  }
  const legacy = readResources({ ...raw, project_disk_percent: undefined, project_disk_free_bytes: undefined,
    project_disk_total_bytes: undefined }, observed);
  expect(legacy?.projectDisk).toBe(null);
  expect(legacy?.projectCapacity).toBe(null);
  expect(legacy?.projectFree).toBe(null);
  const report = resourceReport([point!], observed + 1000);
  expect(report.metrics.length).toBe(18);
  expect(report.metrics.find(item => item.field === 'projectDisk')).toEqual(
    { field: 'projectDisk', unit: 'percent', samples: 1, mean: 61, peak: 61 });
  expect(report.samples[0].project_disk_percent).toBe(61);
  expect(report.samples[0].project_disk_free_bytes).toBe(39);
  expect(report.samples[0].project_disk_total_bytes).toBe(100);
  expect(report.scope).toBe('local-system-and-plugin-mcp');
  expect(report.volume).toBe('system');
  expect(report.coverage).toBe('plugin-mcp-only');
});

test('资源面板英文项目卷字段和缺测省略', async () => {
  const resources = { local: true, sampled_at_ms: 1000, cpu_percent: 10, memory_percent: 20,
    memory_used_bytes: 1, memory_total_bytes: 2, disk_percent: 30, disk_free_bytes: 7, disk_total_bytes: 10,
    project_disk_percent: 60, project_disk_free_bytes: 4 * 2 ** 30, project_disk_total_bytes: 10 * 2 ** 30,
    workspace_drive: 'D:' };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (server, tool, args) => {
    const { scope } = args as { scope: string };
    const payload = { version: 1, ok: true, ...args as object, observed_at_ms: 1000,
      data: scope === 'dashboard' ? { ...dashboard, resources } : {} };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  await site.advance(1000);
  await press(site, { key: 'nav-display' });
  await press(site, { key: 'lang-en' });
  await press(site, { key: 'nav-system' });
  expect(find(site, { key: 'resource-project' })).toBeDefined();
  expect(find(site, { text: 'Project volume used 60%' })).toBeDefined();
  expect(find(site, { text: 'Free 4 GiB / Total 10 GiB' })).toBeDefined();
  expect(JSON.stringify(site.state())).not.toMatch(/workspace_drive|D:\\/);
  expect(site.diagnostics).toEqual([]);
});

test('项目卷主卷优先、两卷开关、阈值边界和状态条读数', () => {
  const blank = systemConfig(null);
  expect([blank.projectVol, blank.systemVol]).toEqual([true, true]);
  expect(systemConfig({ projectVol: 'bad', systemVol: false, extra: 'drop' })).toEqual(
    { ...blank, systemVol: false });
  const point = (fields: Record<string, unknown> = {}) => ({ at: 1000, cpu: 10, memory: 20,
    disk: null, used: null, total: null, free: null, capacity: null, projectDisk: null,
    projectCapacity: null, projectFree: null, pluginCpu: null, pluginMemory: null, sampleMs: null, ...fields } as never);
  const defaults = systemConfig(null);
  const both = point({ disk: 90, free: 10 * 2 ** 30, capacity: 100 * 2 ** 30,
    projectDisk: 60, projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30 });
  expect(mainVolume(defaults, both)).toEqual({ role: 'project', used: 60, free: 40 * 2 ** 30, capacity: 100 * 2 ** 30 });
  expect(resourceLevel(defaults, both).disk).toBe('normal');
  expect(resourceLevel({ ...defaults, projectVol: false }, both).disk).toBe('critical');
  expect(resourceLevel({ ...defaults, systemVol: false }, both).disk).toBe('normal');
  expect(resourceLevel({ ...defaults, projectVol: false, systemVol: false }, both).disk).toBe('normal');
  expect(resourceLevel(defaults, point({ projectDisk: 85, projectFree: 15, projectCapacity: 100 })).disk).toBe('warning');
  expect(resourceLevel(defaults, point({ projectDisk: 84.9, projectFree: 15.1, projectCapacity: 100 })).disk).toBe('normal');
  expect(resourceLevel(defaults, point({ projectDisk: 90, projectFree: 10, projectCapacity: 100 })).disk).toBe('critical');
  expect(resourceLevel(defaults, point({ disk: 90, free: 10 * 2 ** 30, capacity: 100 * 2 ** 30,
    projectDisk: null, projectFree: null, projectCapacity: 100 })).disk).toBe('normal');
  const prefs = preferences({ sysmon: { format: 'full', cpu: false, memory: false, disk: true } });
  expect(systemReading(prefs, point({ projectDisk: 60, projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30 }))).toBe('磁盘 可用40G');
  expect(systemReading(preferences({ lang: 'en', sysmon: prefs.sysmon }),
    point({ projectDisk: 60, projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30 }))).toBe('Disk free 40G');
  expect(systemReading(preferences({ sysmon: { format: 'full', cpu: false, memory: false, disk: true, projectVol: false } }),
    point({ disk: 50, free: 48 * 2 ** 30, capacity: 100 * 2 ** 30, projectDisk: 60, projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30 }))).toBe('磁盘 可用48G');
  expect(systemReading(preferences({ sysmon: { format: 'compact', cpu: false, memory: false, disk: true } }),
    point({ projectDisk: 60, projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30 }))).toBe('磁盘 60%');
  expect(systemReading(preferences({ sysmon: { format: 'full', cpu: false, memory: false, disk: true } }),
    point({ projectDisk: 60, projectCapacity: 100 * 2 ** 30 }))).toBe('磁盘 60%');
  expect(systemReading(preferences({ sysmon: { format: 'full', cpu: false, memory: false, disk: true } }),
    point({ projectCapacity: 100 * 2 ** 30 }))).toBe('磁盘 —');
  expect(systemReading(preferences({ sysmon: { format: 'full', cpu: false, memory: false, disk: true, projectVol: false, systemVol: false } }),
    both)).toBe('');
  const warn = point({ at: 8_000, projectDisk: 85, projectFree: 15, projectCapacity: 100 });
  const warn2 = point({ at: 10_000, projectDisk: 85, projectFree: 15, projectCapacity: 100 });
  const view = (samples: unknown[], at = 10_000) => resourceView({ prefs: preferences(), query: {} as never,
    sessionId: 's', now: at, probe: { sessionId: 's', samples: samples as never, serial: 0, active: false,
      target: 0, done: 0, error: '' } });
  expect([view([warn2]).levels.disk, view([warn2]).caution]).toEqual(['normal', false]);
  expect([view([warn, warn2]).levels.disk, view([warn, warn2]).caution]).toEqual(['warning', true]);
  expect([view([point({ at: 10_000, projectDisk: 90, projectFree: 10, projectCapacity: 100 })]).levels.disk,
    view([point({ at: 10_000, projectDisk: 90, projectFree: 10, projectCapacity: 100 })]).warning]).toEqual(['critical', true]);
  expect(view([point({ at: -10_000, projectDisk: 90, projectFree: 10, projectCapacity: 100 })]).stale).toBe(true);
});

test('系统页项目卷与系统卷开关控制主卷和状态条读数', async () => {
  const resources = { local: true, sampled_at_ms: 0, cpu_percent: 10, memory_percent: 20,
    memory_used_bytes: 1, memory_total_bytes: 2, disk_percent: 50, disk_free_bytes: 48 * 2 ** 30,
    disk_total_bytes: 100 * 2 ** 30, project_disk_percent: 99, project_disk_free_bytes: 1 * 2 ** 30,
    project_disk_total_bytes: 100 * 2 ** 30, plugin_cpu_percent: 0, plugin_memory_bytes: 0,
    workspace_drive: 'D:', project_path: 'D:\\PRIVATE', sample_ms: 100 };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const { scope } = args as { scope: string };
    const payload = { version: 1, ok: true, ...args as object, observed_at_ms: 0,
      data: scope === 'dashboard' ? { ...dashboard, resources } : { resources, metric_hover_id: 'facebead' } };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  await press(site, { key: 'nav-system' });
  await press(site, { key: 'resource-refresh' });
  expect(find(site, { key: 'resource-project' })).toBeDefined();
  expect(find(site, { text: /CPU 10% · 内存 20% · 磁盘 99%/ })).toBeDefined();
  expect(find(site, { text: '当前主卷' })).toBeDefined();
  const toggle = async (key: string, expected: boolean, label: string) => {
    const node = find(site, { key })?.node;
    expect(node?.type === 'Switch' && node.props.checked).toBe(expected);
    expect(node?.type === 'Switch' && node.props.label).toBe(label);
  };
  await toggle('sys-projectVol', true, '当前项目卷');
  await toggle('sys-systemVol', true, '系统卷');
  await press(site, { key: 'sys-projectVol' });
  expect(find(site, { text: /CPU 10% · 内存 20% · 磁盘 50%/ })).toBeDefined();
  await press(site, { key: 'sys-systemVol' });
  expect(find(site, { text: 'CPU 10% · 内存 20%' })).toBeDefined();
  expect(find(site, { key: 'resource-project' })).toBeDefined();
  await press(site, { key: 'sys-systemVol' });
  await press(site, { key: 'sys-projectVol' });
  expect(find(site, { text: /CPU 10% · 内存 20% · 磁盘 99%/ })).toBeDefined();
  await press(site, { key: 'nav-display' });
  await press(site, { key: 'lang-en' });
  await press(site, { key: 'nav-system' });
  await toggle('sys-projectVol', true, 'Project volume');
  await toggle('sys-systemVol', true, 'System volume');
  expect(find(site, { text: /CPU 10% · RAM 20% · Disk 99%/ })).toBeDefined();
  expect(JSON.stringify(site.state())).not.toMatch(/PRIVATE|workspace_drive|project_path|D:\\/);
  expect(site.diagnostics).toEqual([]);
});

test('多卷字段白名单过滤恶意项，仅额外卷也可用且旧快照为空', () => {
  const observed = 1_700_000_000_000;
  const base = { local: true, sampled_at_ms: observed, disk_scope: 'system', plugin_scope: 'mcp' };
  const valid = { used_percent: 40, free_bytes: 60, total_bytes: 100 };
  const zero = { used_percent: 0, free_bytes: 0, total_bytes: 1 };
  const raw = { ...base, extra_disk_volumes: [
    valid, { ...valid, drive: 'D:' }, { ...valid, name: 'Data' }, { ...valid, path: 'D:\\PRIVATE' },
    { ...valid, extra: true }, { ...valid, used_percent: true }, { ...valid, used_percent: NaN },
    { ...valid, used_percent: Infinity }, { ...valid, used_percent: 101 }, { ...valid, used_percent: -1 },
    { ...valid, free_bytes: -1 }, { ...valid, free_bytes: 1.5 }, { ...valid, free_bytes: 101 },
    { ...valid, free_bytes: 10, total_bytes: 0 }, { ...valid, free_bytes: 10, total_bytes: 2 ** 53 },
    { ...valid, free_bytes: 10, total_bytes: '100' }, [valid], null, 'D:', zero,
  ] };
  const point = readResources(raw, observed);
  expect(point?.extraVolumes).toEqual([{ used: 40, free: 60, capacity: 100 }, { used: 0, free: 0, capacity: 1 }]);
  expect(JSON.stringify(point)).not.toMatch(/PRIVATE|workspace_drive|"D:"|Data/);
  expect(readResources({ ...base, cpu_percent: 10 }, observed)?.extraVolumes).toEqual([]);
  expect(readResources({ ...base, extra_disk_volumes: [valid] }, observed)?.extraVolumes)
    .toEqual([{ used: 40, free: 60, capacity: 100 }]);
  expect(readResources({ ...base, extra_disk_volumes: valid }, observed) === undefined).toBe(true);
  expect(readResources({ ...base, extra_disk_volumes: [{ free_bytes: 40, total_bytes: 100 }] }, observed)?.extraVolumes)
    .toEqual([{ used: null, free: 40, capacity: 100 }]);
  const many = Array.from({ length: 8 }, (_, i) => ({ used_percent: i, free_bytes: 100 - i, total_bytes: 100 }));
  expect(readResources({ ...base, extra_disk_volumes: many }, observed)?.extraVolumes?.length).toBe(6);
  const report = resourceReport([point!], observed + 1000);
  expect(report.metrics.length).toBe(18);
  expect(report.samples[0].extra_disk_volumes).toEqual([
    { used_percent: 40, free_bytes: 60, total_bytes: 100 },
    { used_percent: 0, free_bytes: 0, total_bytes: 1 }]);
  expect(JSON.stringify(report)).not.toMatch(/PRIVATE|"drive"|Data/);
  const legacy = { ...report, samples: [{ ...report.samples[0], extra_disk_volumes: undefined }] };
  expect(legacy.samples[0].extra_disk_volumes === undefined).toBe(true);
});

test('额外卷主卷回退、开关组合、阈值去抖、读数和缺测不伪造', () => {
  const point = (fields: Record<string, unknown> = {}) => ({ at: 1000, cpu: 10, memory: 20,
    disk: null, used: null, total: null, free: null, capacity: null, projectDisk: null,
    projectCapacity: null, projectFree: null, extraVolumes: [], pluginCpu: null, pluginMemory: null,
    sampleMs: null, ...fields } as never);
  const defaults = systemConfig(null);
  const extra = [{ used: 85, free: 15 * 2 ** 30, capacity: 100 * 2 ** 30 },
    { used: 40, free: 60 * 2 ** 30, capacity: 100 * 2 ** 30 }];
  const all = point({ disk: 50, free: 48 * 2 ** 30, capacity: 100 * 2 ** 30,
    projectDisk: 60, projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30, extraVolumes: extra });
  expect(mainVolume(defaults, all)).toEqual({ role: 'project', used: 60, free: 40 * 2 ** 30, capacity: 100 * 2 ** 30 });
  expect(mainVolume({ ...defaults, projectVol: false }, all))
    .toEqual({ role: 'system', used: 50, free: 48 * 2 ** 30, capacity: 100 * 2 ** 30 });
  expect(mainVolume({ ...defaults, projectVol: false, systemVol: false }, all))
    .toEqual({ role: 'extra', used: 85, free: 15 * 2 ** 30, capacity: 100 * 2 ** 30 });
  const extraOnly = point({ extraVolumes: extra });
  expect(mainVolume(defaults, extraOnly)).toEqual({ role: 'extra', used: 85, free: 15 * 2 ** 30, capacity: 100 * 2 ** 30 });
  expect(mainVolume({ ...defaults, projectVol: false, systemVol: false }, extraOnly)?.used).toBe(85);
  expect(mainVolume({ ...defaults, projectVol: true }, point({
    projectDisk: 60, projectFree: null, projectCapacity: null, extraVolumes: extra }))?.role).toBe('project');
  expect(mainVolume({ ...defaults, projectVol: true }, point({
    projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30, extraVolumes: extra }))?.role).toBe('project');
  expect(mainVolume({ ...defaults, projectVol: false, systemVol: false }, point({
    disk: 50, free: 48 * 2 ** 30, capacity: 100 * 2 ** 30, extraVolumes: [] })) === undefined).toBe(true);
  expect(resourceLevel(defaults, point({ extraVolumes: [{ used: 85, free: 15, capacity: 100 }] })).disk).toBe('warning');
  expect(resourceLevel(defaults, point({ extraVolumes: [{ used: 84.9, free: 15 * 2 ** 30, capacity: 100 * 2 ** 30 }] })).disk).toBe('normal');
  expect(resourceLevel(defaults, point({ extraVolumes: [{ used: 90, free: 10, capacity: 100 }] })).disk).toBe('critical');
  expect(resourceLevel(defaults, point({ extraVolumes: [{ used: 89.9, free: 10 * 2 ** 30, capacity: 100 * 2 ** 30 }] })).disk).toBe('warning');
  expect(resourceLevel({ ...defaults, alerts: false }, point({
    extraVolumes: [{ used: 90, free: 10, capacity: 100 }] })).disk).toBe('normal');
  expect(resourceLevel({ ...defaults, projectVol: false, systemVol: false }, point({
    disk: 99, free: 1, capacity: 100, extraVolumes: [{ used: 40, free: 60, capacity: 100 }] })).disk).toBe('normal');
  expect(resourceLevel({ ...defaults, projectVol: false, systemVol: false }, point({
    disk: 40, free: 60, capacity: 100, extraVolumes: [{ used: 90, free: 10, capacity: 100 }] })).disk).toBe('critical');
  expect(resourceLevel(defaults, point({
    disk: 50, free: 48, capacity: 100, projectDisk: 60, projectFree: 40, projectCapacity: 100,
    extraVolumes: [{ used: 90, free: 10, capacity: 100 }] })).disk).toBe('normal');
  expect(resourceLevel(defaults, point({
    extraVolumes: [{ used: null, free: 10, capacity: 100 }] })).disk).toBe('normal');
  const read = (sysmon: Record<string, unknown>, item: unknown, extra: Record<string, unknown> = {}) =>
    systemReading(preferences({ ...extra, sysmon: { format: 'full', cpu: false, memory: false,
      disk: true, projectVol: false, systemVol: false, ...sysmon } }), item as never);
  expect(read({}, extraOnly, { lang: 'zh' })).toBe('磁盘 可用15G');
  expect(read({}, extraOnly, { lang: 'en' })).toBe('Disk free 15G');
  expect(read({ format: 'compact' }, extraOnly, { lang: 'zh' })).toBe('磁盘 85%');
  expect(read({ format: 'minimal' }, extraOnly, { lang: 'en' })).toBe('Disk 85%');
  expect(read({ format: 'minimal', cpu: true, memory: true }, extraOnly, { lang: 'zh' })).toBe('10% / 20% / 85%');
  const missing = point({ extraVolumes: [{ used: null, free: 40 * 2 ** 30, capacity: 100 * 2 ** 30 }] });
  expect(read({}, missing, { lang: 'zh' })).toBe('磁盘 可用40G');
  expect(read({ format: 'compact' }, missing, { lang: 'zh' })).toBe('磁盘 —');
  const view = (samples: unknown[], sysmon: Record<string, unknown> = {}, at = 10_000) =>
    resourceView({ prefs: preferences({ sysmon }), query: {} as never, sessionId: 's', now: at,
      probe: { sessionId: 's', samples: samples as never, serial: 0, active: false, target: 0, done: 0, error: '' } });
  const warn = point({ at: 8_000, extraVolumes: [{ used: 85, free: 15, capacity: 100 }] });
  const warn2 = point({ at: 10_000, extraVolumes: [{ used: 85, free: 15, capacity: 100 }] });
  expect([view([warn2]).levels.disk, view([warn2]).caution]).toEqual(['normal', false]);
  expect([view([warn, warn2]).levels.disk, view([warn, warn2]).caution]).toEqual(['warning', true]);
  const crit = point({ at: 10_000, extraVolumes: [{ used: 90, free: 10, capacity: 100 }] });
  expect([view([crit]).levels.disk, view([crit]).warning]).toEqual(['critical', true]);
  const expired = view([point({ at: -10_000, extraVolumes: [{ used: 90, free: 10, capacity: 100 }] })]);
  expect([expired.stale, expired.warning, expired.caution]).toEqual([true, false, false]);
  const off = view([crit], { alerts: false });
  expect([off.levels.disk, off.warning, off.caution]).toEqual(['normal', false, false]);
});

test('资源中心匿名显示额外卷并在回退时标记实际主卷', async () => {
  const resources = { local: true, sampled_at_ms: 0, cpu_percent: 10, memory_percent: 20,
    memory_used_bytes: 1, memory_total_bytes: 2, disk_percent: 50, disk_free_bytes: 48 * 2 ** 30,
    disk_total_bytes: 100 * 2 ** 30, project_disk_percent: 60, project_disk_free_bytes: 40 * 2 ** 30,
    project_disk_total_bytes: 100 * 2 ** 30, plugin_cpu_percent: 0, plugin_memory_bytes: 0,
    workspace_drive: 'D:', project_path: 'D:\\PRIVATE', sample_ms: 100,
    extra_disk_volumes: [
      { used_percent: 90, free_bytes: 10 * 2 ** 30, total_bytes: 100 * 2 ** 30, drive: 'E:', name: 'PRIVATE' },
      { used_percent: 90, free_bytes: 10 * 2 ** 30, total_bytes: 100 * 2 ** 30 },
      { used_percent: 40, free_bytes: 60 * 2 ** 30, total_bytes: 100 * 2 ** 30 }] };
  const calls: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const { scope } = args as { scope: string };
    calls.push(scope);
    const payload = { version: 1, ok: true, ...args as object, observed_at_ms: 0,
      data: scope === 'dashboard' ? { ...dashboard, resources } : { resources, metric_hover_id: 'facebead' } };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  const flatten = (value: unknown): any[] => Array.isArray(value) ? value.flatMap(flatten) :
    value && typeof value === 'object' ? [value, ...flatten((value as { children?: unknown }).children)] : [];
  const nodes = () => flatten(site.tree());
  const node = (key: string) => nodes().find((item: any) => item.key === key);
  const progress = (key: string) => node(key)?.children?.find((item: any) => item?.type === 'Progress')?.props;
  const contains = (value: unknown, label: string): boolean => value === label ||
    (Array.isArray(value) ? value.some(entry => contains(entry, label)) :
    value && typeof value === 'object' ? contains((value as { children?: unknown }).children, label) : false);
  await press(site, { key: 'nav-system' });
  await press(site, { key: 'resource-refresh' });
  expect(calls).toEqual(['resources']);
  expect(node('resource-project')).toBeDefined();
  expect(node('resource-extra-0')).toBeDefined();
  expect(node('resource-extra-1')).toBeDefined();
  expect(node('resource-extra-2')).not.toBeDefined();
  expect(find(site, { text: '其他卷 1 90%' })).toBeDefined();
  expect(find(site, { text: '其他卷 2 40%' })).toBeDefined();
  expect(find(site, { text: '可用 10 GiB / 总量 100 GiB' })).toBeDefined();
  expect(contains(node('resource-project'), '当前主卷')).toBe(true);
  expect(contains(node('resource-extra-0'), '当前主卷')).toBe(false);
  expect(progress('resource-extra-0').tone).toBe('accent');
  await press(site, { key: 'sys-projectVol' });
  await press(site, { key: 'sys-systemVol' });
  expect(contains(node('resource-extra-0'), '当前主卷')).toBe(true);
  expect(contains(node('resource-project'), '当前主卷')).toBe(false);
  expect(progress('resource-extra-0').tone).toBe('danger');
  expect(progress('resource-extra-0').valueText).toBe('90% 危险');
  expect(progress('resource-extra-1').tone).toBe('accent');
  expect(contains(node('resource-extra-1'), '当前主卷')).toBe(false);
  expect(find(site, { text: /CPU 10% · 内存 20% · 磁盘 90%/ })).toBeDefined();
  await press(site, { key: 'nav-display' });
  await press(site, { key: 'lang-en' });
  await press(site, { key: 'nav-system' });
  expect(find(site, { text: 'Volume 1 90%' })).toBeDefined();
  expect(find(site, { text: 'Volume 2 40%' })).toBeDefined();
  expect(find(site, { text: /CPU 10% · RAM 20% · Disk 90%/ })).toBeDefined();
  expect(contains(node('resource-extra-0'), 'Main volume')).toBe(true);
  expect(JSON.stringify(site.state())).not.toMatch(/PRIVATE|workspace_drive|project_path|"drive"|E:/);
  expect(progress('resource-extra-0').valueText).toBe('90% Critical');
  expect(calls).toEqual(['resources']);
  expect(site.diagnostics).toEqual([]);
});

test('离线行情使用原生输入、原版指标和图表，无效输入保留原值，可清除',async()=>{
  let calls=0;
  const site=await mount({register,site:'pane',id,clock:'fake',mcp:()=>{calls++;return {content:[]};}});
  await press(site,{key:'nav-market'});
  await press(site,{key:'market-input'},Array.from({length:500},(_,i)=>String(i+1)).join(' '));
  expect(find(site,{key:'market-chart'})?.node.type).toBe('Svg');
  expect(find(site,{text:/SMA\(5\) 498/})).toBeDefined();
  await press(site,{key:'market-input'},'0 1');
  expect(find(site,{text:/输入无效/})).toBeDefined();
  expect(find(site,{key:'market-chart'})).toBeDefined();
  await press(site,{key:'market-clear'});
  expect(find(site,{key:'market-chart'})).not.toBeDefined();
  expect(calls).toBe(0);
  expect(site.diagnostics).toEqual([]);
});


test('选择代理与主轮时只显示同一任务的工具，精确查询保留根会话和真实子会话',async()=>{
  const root='extension-test',child='agent-1';const calls:unknown[]=[];
  const turn=(agentId:string|null, startedAt:number)=>({sessionId:root,agentId,turnId:'Turn 1',startedAt,status:'completed',durationMs:500,usage:null});
  const site=await mount({register,site:'pane',id,clock:'fake',state:{turns:[turn(child,3),turn('agent-10',2),turn(null,1)],
    tools:{sessionId:root,total:2,recent:[],results:[{turn:'Turn 1',agent:child,status:'ok',name:'child-tool',duration:100},
      {turn:'Turn 1',agent:'agent-10',status:'error',name:'other-tool',duration:20}]}},
    mcp:(_s,_t,args)=>{calls.push(args);return {content:[{type:'text',text:JSON.stringify({version:1,observed_at_ms:0,ok:false,...args as object,error:'agent_unavailable'})}]};}});
  await press(site,{key:'nav-tools'});await press(site,{key:'task-select-0'});
  expect(find(site,{key:'task-tool-0'})).toBeDefined();expect(find(site,{key:'task-tool-1'})).not.toBeDefined();
  await press(site,{key:'task-query-turn'});expect(calls.length).toBe(0);
  await press(site,{key:'query-insights'});
  expect(calls).toEqual([{session_id:root,scope:'insights',range:'all',days:366,limit:10,session_exact:root,agent_exact:child,turn_exact:'Turn 1'}]);
  expect(find(site,{text:/无法确认代理/})).toBeDefined();
  await press(site,{key:'nav-tools'});await press(site,{key:'task-select-2'});await press(site,{key:'task-query-agent'});
  const view=site.state().inspect as {mainOnly?:boolean;agentExact?:string;turnExact?:string};
  expect(view.mainOnly).toBe(true);expect(view.agentExact).not.toBeDefined();expect(view.turnExact).not.toBeDefined();
  expect(site.diagnostics).toEqual([]);
});


test('真实 SDK 采样完成后第 33 秒核对归一化四项，保留 ZCode 本轮和会话记账次数',async()=>{
  const sessionId='extension-test',turnId='matched-primary';
  const totals={inputTokens:100,outputTokens:40,cacheReadTokens:60,cacheWriteTokens:40};
  const usage={startedAt:0,totals,context:{window:12000,tokens:1200,percent:10},rateLimits:[] as never[]};
  const turns=[{sessionId,turnId,agentId:null,startedAt:0,durationMs:700,status:'completed',usage:totals}];
  const calls:string[]=[];
  const site=await mount({register,site:'above-prompt',clock:'fake',usage,state:{turns},mcp:(_s,_t,args)=>{
    const {scope}=args as {scope:string};calls.push(scope);
    const data=scope==='dashboard'?{...dashboard,turn_id:turnId,turn:{...stat,turn_id:turnId,rows:2},session:{...stat,rows:2},metric_hover_id:'abab0101'}:{hover_id:'c2c2c2c2'};
    return {content:[{type:'text',text:JSON.stringify({version:1,ok:true,...args as object,observed_at_ms:1000,data})}]};}});
  await site.advance(1000);await site.advance(33000);
  const speed=site.state().speed as Speed;const prefs=preferences({barLayout:'zcode'});
  expect(speed.local?.dashboard.turn?.components).toEqual([100,40,60,40]);
  const query=dashboardView(site.state().query as Query,speed,sessionId,34000,turns,prefs);
  expect(query.dashboardSnapshot).toBe(true);
  const snapshot={sessionId,model:'m',now:34000,prefs,query,turns,usage,speed,tools:{sessionId,total:0,recent:[]},quota:false,hasRoot:true};
  const readings=metrics(snapshot);
  expect(readings.find(item=>item.id==='turn')?.suffix).toBe('2次');
  expect(readings.find(item=>item.id==='session')?.suffix).toBe('1轮 2次');
  const changed={...totals,cacheReadTokens:59,cacheWriteTokens:41};
  const diff=metrics({...snapshot,usage:{...usage,totals:changed},turns:[{...turns[0],usage:changed}]});
  expect(diff.find(item=>item.id==='turn')?.suffix).toBe('');expect(diff.find(item=>item.id==='session')?.suffix).toBe('');
  expect(calls).toEqual(['dashboard','hover']);expect(site.diagnostics).toEqual([]);
});


test('固定 POSIX 工作区不启动悬停保活', async () => {
  const calls: string[] = [];
  const site = await mount({ register, site: 'above-prompt', clock: 'fake', mcp: (_server, _tool, args) => {
    const { scope } = args as { scope: string };
    calls.push(scope);
    const payload = { version: 1, ok: true, session_id: 'extension-test', ...args as object, observed_at_ms: 1000,
      data: scope === 'hover' ? { hover_id: 'abcdef00' }
        : { turn: null, session: null, today: null, project: null, speed_tps: null, resources: null } };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  } });
  await site.advance(1000);
  expect(calls).toEqual(['dashboard', 'hover']);
  await site.advance(10 * 60 * 1000);
  expect(calls).toEqual(['dashboard', 'hover']);
  expect(site.diagnostics).toEqual([]);
});

test('总览均值指标按精确牌价口径显示并受费用开关控制', async () => {
  const report = { all_projects: { ...stat, rows: 4, total_tokens: 960, reasoning_tokens: 10, cost_usd: 1, cost_est_usd: 1 },
    per_turn_avg_cost_usd: 0.25, cost_per_request_usd: 0, cost_per_million_tokens_usd: 1.2345,
    models: [], sessions: [], projects: [], agents: [], records: [], days: [], hours: [] };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => ({ content: [{ type: 'text',
    text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: 0, data: report }) }] }) });
  await runCommand(site, 'zusage', 'today');
  await press(site, { key: 'tab-overview' });
  expect(find(site, { text: '平均 Token/请求 240' })).toBeDefined();
  expect(find(site, { text: /思考占比 25\.0% · 按上报/ })).toBeDefined();
  expect(find(site, { key: 'cost-averages' })).toBeDefined();
  expect(find(site, { text: /每轮平均费 \$0\.25 · 按当前牌价估算 · 有价轮均摊/ })).toBeDefined();
  expect(find(site, { text: /每请求均价 \$0 · 按当前牌价估算/ })).toBeDefined();
  expect(find(site, { text: /每百万 Token 单价 \$1\.2345 · 仅精确牌价已计价集合/ })).toBeDefined();
  await press(site, { key: 'nav-general' });
  await press(site, { key: 'showCost' });
  await press(site, { key: 'nav-insights' });
  expect(find(site, { key: 'cost-averages' })).not.toBeDefined();
  expect(find(site, { text: /每轮平均费/ })).not.toBeDefined();
  expect(find(site, { text: '平均 Token/请求 240' })).toBeDefined();
  expect(site.diagnostics).toEqual([]);
});

test('资源中心补充本地运行时间、进程数、电池状态与 MCP 累计 I/O', async () => {
  const observed = 1_700_000_000_000;
  const raw = { local: true, disk_scope: 'system', plugin_scope: 'mcp', sampled_at_ms: observed,
    cpu_percent: 20, disk_percent: 50, disk_free_bytes: 50, disk_total_bytes: 100,
    uptime_seconds: 90061, process_count: 123, battery_percent: 85, battery_plugged: 1, battery_charging: 1,
    plugin_io_read_bytes: 1258291, plugin_io_write_bytes: 327680, workspace_drive: 'D:', project_path: 'D:\\PRIVATE' };
  const point = readResources(raw, observed);
  expect(point?.uptimeSeconds).toBe(90061);
  expect(point?.processCount).toBe(123);
  expect(point?.batteryPercent).toBe(85);
  expect(point?.batteryPlugged).toBe(1);
  expect(point?.batteryCharging).toBe(1);
  expect(point?.pluginReadBytes).toBe(1258291);
  expect(point?.pluginWriteBytes).toBe(327680);
  for (const [key, field] of [['uptime_seconds', 'uptimeSeconds'], ['process_count', 'processCount'],
    ['battery_percent', 'batteryPercent'], ['battery_plugged', 'batteryPlugged'],
    ['battery_charging', 'batteryCharging'], ['plugin_io_read_bytes', 'pluginReadBytes'],
    ['plugin_io_write_bytes', 'pluginWriteBytes']] as const) {
    for (const bad of [true, NaN, Infinity, -1, 1.5, 2 ** 53, '10']) {
      expect(readResources({ ...raw, [key]: bad }, observed)?.[field]).toBe(null);
    }
  }
  const legacy = readResources({ ...raw, uptime_seconds: undefined, process_count: undefined,
    battery_percent: undefined, battery_plugged: undefined, battery_charging: undefined,
    plugin_io_read_bytes: undefined, plugin_io_write_bytes: undefined }, observed);
  expect(legacy?.uptimeSeconds).toBe(null);
  expect(legacy?.pluginWriteBytes).toBe(null);
  expect(readResources({ ...raw, cpu_percent: undefined, disk_percent: undefined, disk_free_bytes: undefined,
    disk_total_bytes: undefined, uptime_seconds: 3600 }, observed)?.uptimeSeconds).toBe(3600);
  expect(readResources({ local: true, sampled_at_ms: observed, uptime_seconds: -1 }, observed)).toBe(undefined);
  const report = resourceReport([point!], observed + 1000);
  expect(report.metrics.length).toBe(18);
  expect(report.metrics.find(item => item.field === 'uptimeSeconds')?.unit).toBe('seconds');
  expect(report.metrics.find(item => item.field === 'pluginReadBytes')?.unit).toBe('bytes');
  expect(report.samples[0].uptime_seconds).toBe(90061);
  expect(report.samples[0].process_count).toBe(123);
  expect(report.samples[0].battery_percent).toBe(85);
  expect(report.samples[0].battery_plugged).toBe(1);
  expect(report.samples[0].battery_charging).toBe(1);
  expect(report.samples[0].plugin_io_read_bytes).toBe(1258291);
  expect(report.samples[0].plugin_io_write_bytes).toBe(327680);
  expect(JSON.stringify(report)).not.toMatch(/PRIVATE|workspace_drive|D:/);

  let t = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const { scope } = args as { scope: string };
    if (scope !== 'resources') return { content: [] };
    const resources = { ...raw, sampled_at_ms: t };
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: t,
      data: { resources, metric_hover_id: 'facebead' } }) }] };
  } });
  await press(site, { key: 'nav-system' });
  await press(site, { key: 'resource-start' });
  expect(find(site, { key: 'resource-uptime' })).toBeDefined();
  expect(find(site, { text: '运行时间 1d 1h 1m' })).toBeDefined();
  expect(find(site, { text: '系统进程数 123' })).toBeDefined();
  expect(find(site, { text: '电池 85% · 充电中' })).toBeDefined();
  expect(find(site, { text: 'I/O 读 1.2 MiB · 写 320 KiB' })).toBeDefined();
  expect(find(site, { text: /进程启动以来累计.*非磁盘 I\/O/ })).toBeDefined();
  expect(JSON.stringify(site.state())).not.toMatch(/PRIVATE|workspace_drive|project_path/);
  expect(site.diagnostics).toEqual([]);
});

test('费用页签关闭时禁用提示且轮次范围隐藏趋势页签', async () => {
  let calls = 0;
  const cost_breakdown = { input_usd: 0.125, output_usd: 0.25, cache_read_usd: 0, cache_write_usd: null,
    recorded_rows: 0, estimated_rows: 1 };
  const report = { all_projects: stat, cost_breakdown, models: [], sessions: [], projects: [], agents: [],
    records: [], days: [], hours: [] };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    calls++;
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object,
      observed_at_ms: 0, data: report }) }] };
  } });
  await runCommand(site, 'zusage', 'today');
  await press(site, { key: 'query-insights' });
  expect(find(site, { key: 'tab-cost' })?.node.type).toBe('Button');
  expect(find(site, { key: 'tab-days' })).toBeDefined();
  expect(find(site, { key: 'tab-hours' })).toBeDefined();
  await press(site, { key: 'tab-cost' });
  expect(find(site, { key: 'cost-breakdown' })).toBeDefined();
  const before = calls;
  await press(site, { key: 'nav-general' });
  await press(site, { key: 'showCost' });
  await press(site, { key: 'nav-insights' });
  expect(calls).toBe(before);
  const costTab = find(site, { key: 'tab-cost' })?.node;
  expect(costTab?.type === 'Button' && costTab.props.disabled).toBe(true);
  expect(costTab?.type === 'Button' && costTab.props.label).toBe('费用（已关闭）');
  expect(find(site, { text: '费用显示已关闭' })).toBeDefined();
  expect(find(site, { text: /显示与导出费用/ })).toBeDefined();
  expect(find(site, { key: 'cost-breakdown' })).not.toBeDefined();
  expect(find(site, { key: 'cost-coverage' })).not.toBeDefined();
  await press(site, { key: 'tab-overview' });
  expect(find(site, { text: /平均 Token\/请求/ })).toBeDefined();
  expect(calls).toBe(before);
  await press(site, { key: 'range-turn' });
  expect(find(site, { key: 'tab-days' })).not.toBeDefined();
  expect(find(site, { key: 'tab-hours' })).not.toBeDefined();
  expect(find(site, { key: 'tab-overview' })).toBeDefined();
  await press(site, { key: 'range-all' });
  expect(find(site, { key: 'tab-days' })).toBeDefined();
  expect(find(site, { key: 'tab-hours' })).toBeDefined();
  expect(site.diagnostics).toEqual([]);
});

test('资源中心补充磁盘 I/O 与网络速率字段并校验范围', async () => {
  const observed = 1_700_000_000_000;
  const raw = { local: true, sampled_at_ms: observed, cpu_percent: 10,
    disk_read_bytes_per_sec: 1258291, disk_write_bytes_per_sec: 327680,
    network_rx_bytes_per_sec: 2048, network_tx_bytes_per_sec: 0, path: 'D:\\PRIVATE' };
  const point = readResources(raw, observed);
  expect(point?.diskReadBps).toBe(1258291);
  expect(point?.diskWriteBps).toBe(327680);
  expect(point?.networkRxBps).toBe(2048);
  expect(point?.networkTxBps).toBe(0);
  expect(JSON.stringify(point)).not.toMatch(/PRIVATE|D:/);
  for (const [key, field] of [['disk_read_bytes_per_sec', 'diskReadBps'],
    ['disk_write_bytes_per_sec', 'diskWriteBps'], ['network_rx_bytes_per_sec', 'networkRxBps'],
    ['network_tx_bytes_per_sec', 'networkTxBps']] as const) {
    for (const bad of [true, NaN, Infinity, -1, 1.5, 2 ** 53, '10']) {
      expect(readResources({ ...raw, [key]: bad }, observed)?.[field]).toBe(null);
    }
  }
  const legacy = readResources({ ...raw, disk_read_bytes_per_sec: undefined, disk_write_bytes_per_sec: undefined,
    network_rx_bytes_per_sec: undefined, network_tx_bytes_per_sec: undefined }, observed);
  expect(legacy?.diskReadBps).toBe(null);
  expect(legacy?.networkTxBps).toBe(null);
  expect(readResources({ local: true, sampled_at_ms: observed, disk_read_bytes_per_sec: 1024 }, observed)?.diskReadBps).toBe(1024);
  const report = resourceReport([point!], observed + 1000);
  expect(report.metrics.length).toBe(18);
  expect(report.metrics.find(item => item.field === 'diskReadBps')?.unit).toBe('bytes_per_sec');
  expect(report.metrics.find(item => item.field === 'networkTxBps')?.unit).toBe('bytes_per_sec');
  expect(report.samples[0].disk_read_bytes_per_sec).toBe(1258291);
  expect(report.samples[0].network_tx_bytes_per_sec).toBe(0);
  expect(JSON.stringify(report)).not.toMatch(/PRIVATE|workspace/);

  let t = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const { scope } = args as { scope: string };
    if (scope !== 'resources') return { content: [] };
    const resources = { ...raw, sampled_at_ms: t };
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object, observed_at_ms: t,
      data: { resources, metric_hover_id: 'facebead' } }) }] };
  } });
  await press(site, { key: 'nav-system' });
  await press(site, { key: 'resource-start' });
  expect(find(site, { text: '磁盘 I/O 读 1.2 MiB/s · 写 320 KiB/s' })).toBeDefined();
  expect(find(site, { text: '网络 接收 2 KiB/s · 发送 0 B/s' })).toBeDefined();
  expect(JSON.stringify(site.state())).not.toMatch(/PRIVATE|workspace_drive|project_path/);
  expect(site.diagnostics).toEqual([]);
});

test('资源中心补充 GPU 利用率字段并校验范围', async () => {
  const observed = 1_700_000_000_000;
  const raw = { local: true, disk_scope: 'system', plugin_scope: 'mcp', sampled_at_ms: observed,
    cpu_percent: 10, memory_percent: 20, disk_percent: 30, plugin_cpu_percent: 1, plugin_memory_bytes: 1024,
    gpu_percent: 12.3, path: 'D:\\PRIVATE' };
  const point = readResources(raw, observed);
  expect(point?.gpu).toBe(12.3);
  expect(JSON.stringify(point)).not.toMatch(/PRIVATE|D:/);
  for (const bad of [true, false, NaN, Infinity, -Infinity, -1, 101, 100.1, '12', {}, [], 2 ** 53, 10 ** 400]) {
    expect(readResources({ ...raw, gpu_percent: bad }, observed)?.gpu).toBe(null);
  }
  const legacy = readResources({ ...raw, gpu_percent: undefined }, observed);
  expect(legacy?.gpu).toBe(null);
  expect(legacy?.cpu).toBe(10);
  const only = readResources({ local: true, sampled_at_ms: observed, gpu_percent: 0 }, observed);
  expect(only?.gpu).toBe(0);
  expect(only?.cpu).toBe(null);
  expect(readResources({ local: true, sampled_at_ms: observed, gpu_percent: 101 }, observed)).toBe(undefined);
  const report = resourceReport([point!, legacy!], observed + 1000);
  expect(report.metrics.length).toBe(18);
  expect(report.metrics.find(item => item.field === 'gpu')).toEqual(
    { field: 'gpu', unit: 'percent', samples: 1, mean: 12.3, peak: 12.3 });
  expect(report.samples[0].gpu_percent).toBe(12.3);
  expect(report.samples[1].gpu_percent).toBe(null);
  expect(JSON.stringify(report)).not.toMatch(/PRIVATE|workspace|D:/);

  let t = 0;
  let gpu: unknown = 12.3;
  const base = { local: true, disk_scope: 'system', plugin_scope: 'mcp', cpu_percent: 10, memory_percent: 20,
    disk_percent: 30, plugin_cpu_percent: 1, plugin_memory_bytes: 1024, path: 'D:\\PRIVATE' };
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: (_server, _tool, args) => {
    const { scope } = args as { scope: string };
    if (scope !== 'resources') return { content: [] };
    const resources = { ...base, sampled_at_ms: t, gpu_percent: gpu };
    return { content: [{ type: 'text', text: JSON.stringify({ version: 1, ok: true, ...args as object,
      observed_at_ms: t, data: { resources, metric_hover_id: 'facebead' } }) }] };
  } });
  await press(site, { key: 'nav-system' });
  await press(site, { key: 'resource-refresh' });
  expect(find(site, { key: 'resource-gpu' })?.node.type).toBe('Text');
  expect(find(site, { text: 'GPU 12.3%' })).toBeDefined();
  expect(find(site, { text: /实测覆盖 5\/5/ })).toBeDefined();
  t = 2000;
  await site.advance(2000);
  gpu = 0;
  await press(site, { key: 'resource-refresh' });
  expect(find(site, { text: 'GPU 0%' })).toBeDefined();
  t = 4000;
  await site.advance(2000);
  gpu = null;
  await press(site, { key: 'resource-refresh' });
  expect(find(site, { text: 'GPU —' })).toBeDefined();
  t = 6000;
  await site.advance(2000);
  gpu = 101;
  await press(site, { key: 'resource-refresh' });
  expect(find(site, { text: 'GPU —' })).toBeDefined();
  await press(site, { key: 'nav-display' });
  await press(site, { key: 'lang-en' });
  await press(site, { key: 'nav-system' });
  t = 8000;
  await site.advance(2000);
  gpu = 12.3;
  await press(site, { key: 'resource-refresh' });
  expect(find(site, { text: 'GPU 12.3%' })).toBeDefined();
  t = 10000;
  await site.advance(2000);
  gpu = 0;
  await press(site, { key: 'resource-refresh' });
  expect(find(site, { text: 'GPU 0%' })).toBeDefined();
  t = 12000;
  await site.advance(2000);
  gpu = null;
  await press(site, { key: 'resource-refresh' });
  expect(find(site, { text: 'GPU —' })).toBeDefined();
  expect(JSON.stringify(site.state())).not.toMatch(/PRIVATE|D:/);
  expect(site.diagnostics).toEqual([]);
});
