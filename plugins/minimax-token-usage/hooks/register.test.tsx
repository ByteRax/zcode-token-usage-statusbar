import { expect, find, listCommands, mount, press, test } from '@minimax/mcode-plugin-extension/testing';
import { register } from './register';
import { supported } from './enhanced';
import { mainVolume, preferences, systemConfig, systemReading } from './metrics';

const totals = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 60, cacheWriteTokens: 40 };
const usage = { startedAt: 1, context: { window: 200000, tokens: 0, percent: 0 }, totals, rateLimits: [] as never[] };
const id = 'minimax-token-usage-detail';

test('实测零值和主会话缓存率保留，点击详情才打开面板', async () => {
  const site = await mount({ register, site: 'above-prompt', usage, mcp: () => ({ content: [] }) });
  expect(find(site, { text: '上下文 0%' })).toBeDefined();
  expect(find(site, { text: /缓存读 30%/ })).toBeDefined();
  if (supported) {
    expect(find(site,{text:'t/s'})).toBeDefined();
    expect(find(site,{key:'query-dashboard'})).not.toBeDefined();
    await press(site,{key:'more'});
  }
  expect(Boolean(find(site, { text: 'token/s' }))).toBe(supported);
  expect(find(site, { text: /TTFT|额度/ })).not.toBeDefined();
  expect(find(site, { key: 'settings' })?.node.type).toBe('Button');
  expect(find(site, { key: supported ? 'query-dashboard' : 'refresh' })).toBeDefined();
  expect(site.effects).toEqual([]);
  await press(site, { key: 'detail' });
  expect(site.effects.length).toBe(1);
  const effect = site.effects[0];
  expect(effect.type === 'ui.open' && effect.id === id && effect.title === '用量详情' && effect.focus).toBe(true);
  await press(site, { key: 'settings' });
  expect(site.state().page).toBe('display');
  const settings = site.effects[1];
  expect(settings.type === 'ui.open' && settings.id === id && settings.title === '状态条设置' && settings.focus).toBe(true);
  expect(site.diagnostics).toEqual([]);
});

test('旧设置缺省项目卷与系统卷开关，归一化后生成主卷读数', () => {
  const defaults = systemConfig(null);
  expect([defaults.projectVol, defaults.systemVol]).toEqual([true, true]);
  expect(systemConfig({ projectVol: 'bad', systemVol: false, extra: 'drop' })).toEqual({ ...defaults, systemVol: false });
  const legacy = preferences({ sysmon: { cpuWarn: 70, cpuCrit: 80, extra: 'drop' } });
  expect([legacy.sysmon.projectVol, legacy.sysmon.systemVol]).toEqual([true, true]);
  expect(legacy.sysmon.cpuWarn).toBe(70);
  expect('extra' in legacy.sysmon).toBe(false);
  const point = { at: 1, cpu: 10, memory: 20, disk: 50, used: null, total: null, free: 48 * 2 ** 30,
    capacity: 100 * 2 ** 30, projectDisk: 60, projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30,
    pluginCpu: null, pluginMemory: null, sampleMs: null };
  const read = (sysmon: object) => systemReading(preferences({ sysmon: { format: 'full', cpu: false,
    memory: false, disk: true, ...sysmon } }), point);
  expect(read({})).toBe('磁盘 可用40G');
  expect(read({ projectVol: false, format: 'compact' })).toBe('磁盘 50%');
  expect(read({ projectVol: false, systemVol: false })).toBe('');
});

test('两卷关闭时额外卷仍作主卷回退，缺 used 不伪造百分比', () => {
  const defaults = systemConfig(null);
  const extra = { at: 1, cpu: 10, memory: 20, disk: 50, used: null, total: null, free: 48 * 2 ** 30,
    capacity: 100 * 2 ** 30, projectDisk: 60, projectFree: 40 * 2 ** 30, projectCapacity: 100 * 2 ** 30,
    extraVolumes: [{ used: 85, free: 15 * 2 ** 30, capacity: 100 * 2 ** 30 },
      { used: 40, free: 60 * 2 ** 30, capacity: 100 * 2 ** 30 }],
    pluginCpu: null, pluginMemory: null, sampleMs: null };
  expect(mainVolume({ ...defaults, projectVol: false, systemVol: false }, extra as never))
    .toEqual({ role: 'extra', used: 85, free: 15 * 2 ** 30, capacity: 100 * 2 ** 30 });
  const read = (sysmon: object, point: unknown = extra) => systemReading(preferences({
    sysmon: { format: 'full', cpu: false, memory: false, disk: true, ...sysmon } }), point as never);
  expect(read({ projectVol: false, systemVol: false })).toBe('磁盘 可用15G');
  expect(read({ projectVol: false, systemVol: false, format: 'compact' })).toBe('磁盘 85%');
  const missing = { ...extra, extraVolumes: [{ free: 40 * 2 ** 30, capacity: 100 * 2 ** 30 }] };
  expect(mainVolume({ ...defaults, projectVol: false, systemVol: false }, missing as never))
    .toEqual({ role: 'extra', used: null, free: 40 * 2 ** 30, capacity: 100 * 2 ** 30 });
  expect(read({ projectVol: false, systemVol: false }, missing)).toBe('磁盘 可用40G');
  expect(read({ projectVol: false, systemVol: false, format: 'compact' }, missing)).toBe('磁盘 —');
});

test('只有容量时不估算占比和缓存率', async () => {
  const site = await mount({ register, site: 'above-prompt', mcp: () => ({ content: [] }),
    usage: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } });
  if (supported) await press(site,{key:'more'});
  expect(find(site, { text: '上下文 待测' })).toBeDefined();
  expect(find(site, { text: /缓存读/ })).not.toBeDefined();
  expect(find(site, { type: 'Button', key: 'detail' })).toBeDefined();
  await press(site,{key:'detail'});
  expect(site.state().page).toBe('overview');
  expect(site.effects.some(effect=>effect.type==='ui.open' && effect.id===id)).toBe(true);
  expect(site.diagnostics).toEqual([]);
});

test('详情原始四项、上下文构成与独立显示偏好，重绘不触发后台', async () => {
  let calls = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake',
    usage: { ...usage, context: { ...usage.context, breakdown: [{ kind: 'system', tokens: 0 }] } },
    mcp: () => { calls++; throw new Error('offline'); },
  });
  for (const text of ['最近主轮', '主会话累计', '上下文构成', '子代理', '状态条设置', 'system 0',
    '输入 100 · 输出 40 · 缓存读 60 · 缓存写 40', '240 tokens']) {
    expect(find(site, { text })).toBeDefined();
  }
  const rate = find(site, { type: 'Progress' })?.node;
  expect(rate?.type === 'Progress' && rate.props.value).toBe(30);
  expect(find(site, { text: /容量 20万/ })).toBeDefined();
  await press(site, { key: 'nav-display' });
  for (const text of ['状态语言', '状态条样式', '水平对齐', '统计卡密度', '数字单位', '溢出处理', '状态栏项目排序与优先级']) {
    expect(find(site, { text })).toBeDefined();
  }
  for (const key of ['show-turn', 'up-cache', 'unit-full', 'style-pill', 'align-right', 'density-detail']) {
    await press(site, { key });
  }
  await press(site, { key: 'nav-overview' });
  expect(find(site, { text: /容量 200000/ })).toBeDefined();
  await press(site, { key: 'nav-display' });
  for (const [key, checked] of [['show-turn', false], ['show-cache', true]] as const) {
    const node = find(site, { key })?.node;
    expect(node?.type === 'Switch' && node.props.checked).toBe(checked);
  }
  await press(site, { key: 'reset-order' });
  const showTurn = find(site, { key: 'show-turn' })?.node;
  expect(showTurn?.type === 'Switch' && showTurn.props.checked).toBe(true);
  await press(site, { key: 'lang-en' });
  expect(find(site, { text: 'Alignment' })).toBeDefined();
  await press(site, { key: 'fold' });
  expect(find(site, { key: 'nav-display' })).not.toBeDefined();
  await press(site, { key: 'fold' });
  for (const key of ['nav-companion', 'companion-cat', 'nav-carousel', 'interval-5', 'carousel']) {
    await press(site, { key });
  }
  await site.advance(20000);
  await press(site, { key: 'nav-general' });
  await press(site, { key: 'reset-display' });
  expect(find(site, { text: '状态栏细节' })).toBeDefined();
  await press(site, { key: 'close' });
  expect(site.effects[0]?.type).toBe('ui.close');
  expect(calls).toBe(supported ? 2 : 0);
  expect(site.diagnostics).toEqual([]);
});


test('原生伙伴、尺寸、休息和轻戳会随设置变化，定时还原不引入查询', async () => {
  let calls = 0;
  const site = await mount({ register, site: 'pane', id, clock: 'fake', mcp: () => { calls++; throw new Error('offline'); } });
  await press(site, { key: 'nav-companion' });
  for (const key of ['companion-fox', 'companion-turtle', 'companion-bird', 'companion-quad', 'companion-team', 'palSize-large', 'palSleep']) await press(site, { key });
  for (const name of ['cat', 'bot', 'turtle', 'bird', 'fox']) expect(find(site, { key: `pal-${name}` })?.node.type).toBe('Svg');
  const face = () => {
    const node = find(site, { key: 'pal-cat' })?.node;
    return node?.type === 'Svg' ? node.props.source : '';
  };
  const initial = face();
  await press(site, { key: 'poke-pal' });
  expect(face()).toContain('#ff798b');
  expect(calls).toBe(0);
  await site.advance(2100);
  expect(face()).toBe(initial);
  expect(calls).toBe(supported ? 2 : 0);
  await press(site, { key: 'nav-carousel' });
  if (supported) await press(site, { key: 'workMode-coding' });
  else await press(site, { key: 'workMode-builtin' });
  await press(site, { key: 'phraseStyle-signal' });
  await press(site, { key: 'phraseStyle-chip' });
  expect(site.diagnostics).toEqual([]);
});

test('多伙伴独立轻戳、四连击与组按钮只改指定伙伴且不请求后台', async () => {
  const calls: string[] = [];
  const site = await mount({ register, site: 'pane', id, clock: 'fake', usage, mcp: (_server, _tool, args) => {
    calls.push((args as { scope: string }).scope);
    return { content: [] };
  } });
  const palState = () => site.state().pal as {
    target: string;
    pets: Record<string, { taps: number; tappedAt: number; right: boolean; playUntil: number }>;
  };
  expect(palState().target).toBe('');
  for (const pet of ['cat', 'bot', 'fox', 'bird', 'turtle', 'whale', 'crab', 'bee']) {
    expect(palState().pets[pet]).toEqual({ taps: 0, tappedAt: 0, right: false, playUntil: 0 });
  }
  await press(site, { key: 'nav-companion' });
  await press(site, { key: 'pal-choose-whale' });
  await press(site, { key: 'pal-choose-crab' });
  const face = (pet: string) => {
    const node = find(site, { key: `pal-${pet}` })?.node;
    return node?.type === 'Svg' ? node.props.source : '';
  };
  const startWhale = face('whale');
  const startCrab = face('crab');
  expect(find(site, { key: 'pal-poke-left-whale' })?.node.type).toBe('Button');
  expect(find(site, { key: 'pal-poke-right-crab' })?.node.type).toBe('Button');
  expect(find(site, { key: 'pal-poke-left-cat' })).not.toBeDefined();
  await press(site, { key: 'pal-poke-left-whale' });
  expect(face('whale')).toContain('#ff798b');
  expect(face('whale')).not.toBe(startWhale);
  expect(face('crab')).toBe(startCrab);
  expect(palState().pets.whale.taps).toBe(1);
  expect(palState().pets.crab.taps).toBe(0);
  const leftWhale = face('whale');
  await press(site, { key: 'pal-poke-right-whale' });
  expect(face('whale')).not.toBe(leftWhale);
  expect(face('crab')).toBe(startCrab);
  for (const key of ['pal-poke-left-crab', 'pal-poke-right-crab', 'pal-poke-left-crab', 'pal-poke-right-crab']) {
    await press(site, { key });
  }
  expect(face('crab')).toContain('#ff5380');
  expect(face('whale')).not.toContain('#ff5380');
  expect(palState().pets.crab.taps).toBe(4);
  expect(palState().pets.whale.taps).toBe(2);
  const beforeGroup = palState().pets.crab;
  await press(site, { key: 'poke-pal' });
  expect(palState().pets.whale.taps).toBe(3);
  expect(palState().pets.crab).toEqual(beforeGroup);
  expect(calls).toEqual([]);
  expect(site.diagnostics).toEqual([]);
});


test('通用设置切换等待时间，读数按钮预选范围，不发起查询', async () => {
  const offline = () => { throw new Error('no query on navigation'); };
  const pane = await mount({ register, site: 'pane', id, clock: 'fake', usage, mcp: offline });
  await press(pane, { key: 'nav-general' });
  if (!supported) {
    expect(find(pane, { key: 'hoverDelay-off' })).not.toBeDefined();
    return;
  }
  for (const delay of ['100','240','800','500','1000','1500','2000','off']) {
    await press(pane, { key: `hoverDelay-${delay}` });
    const button = find(pane, { key: `hoverDelay-${delay}` })?.node;
    expect(button?.type === 'Button' && typeof button.props.label === 'string' && button.props.label.startsWith('◉')).toBe(true);
  }
  const site = await mount({ register, site: 'above-prompt', clock: 'fake', usage, mcp: offline });
  expect(find(site, { key: 'open-session' })).not.toBeDefined();
  await press(site, { key: 'more' });
  const session = find(site, { key: 'open-session' })?.node;
  expect(session?.type === 'Button' && session.props.icon === 'info').toBe(true);
  await press(site, { key: 'open-session' });
  expect(site.state().page).toBe('insights');
  const filter = site.state().inspect as { days: number; range: string };
  expect(filter.range).toBe('session');
  expect(filter.days).toBe(365);
  await press(site, { key: 'open-context' });
  expect(site.state().page).toBe('overview');
  expect(site.effects.filter(effect => effect.type === 'ui.open').length).toBe(2);
  await press(site, { key: 'less' });
  expect(find(site, { key: 'open-session' })).not.toBeDefined();
  await press(pane, { key: 'nav-display' });
  const compact = () => {
    const node = find(pane, { key: 'compactBar' })?.node;
    return node?.type === 'Switch' ? node.props.checked : undefined;
  };
  expect(compact()).toBe(true);
  await press(pane, { key: 'compactBar' });
  expect(compact()).toBe(false);
  await press(pane, { key: 'lang-en' });
  expect(compact()).toBe(false);
  await press(pane, { key: 'compactBar' });
  expect(compact()).toBe(true);
  const toggle = () => {
    const node = find(pane, { key: 'showItemDetails' })?.node;
    return node?.type === 'Switch' ? node.props.checked : undefined;
  };
  expect(toggle()).toBe(false);
  await press(pane, { key: 'showItemDetails' });
  expect(toggle()).toBe(true);
  expect(site.diagnostics).toEqual([]);
  expect(pane.diagnostics).toEqual([]);
});

test('置顶只改变排序，保留隐藏项和显示偏好且不查询 Git', async () => {
  const calls: string[] = [];
  const site = await mount({ register, site: 'pane', id, usage, clock: 'fake', mcp: (_server, _tool, args) => {
    calls.push((args as { scope: string }).scope);
    return { content: [] };
  } });
  const item = supported ? 'git' : 'cache';
  const first = supported ? 'speed' : 'turn';
  const button = (key: string) => {
    const node = find(site, { key })?.node;
    return node?.type === 'Button' ? node.props : undefined;
  };
  await press(site, { key: 'nav-display' });
  if (supported) expect(find(site, { text: /前六个/ })).toBeDefined();
  expect(button(`top-${first}`)?.disabled).toBe(true);
  expect(button(`top-${item}`)?.label).toBe('置顶');
  for (const key of ['unit-full', 'style-pill', `show-${item}`, `top-${item}`, 'nav-overview', 'nav-display', 'lang-en']) {
    await press(site, { key });
  }
  expect(button(`top-${item}`)?.label).toBe('Move to top');
  expect(button(`top-${item}`)?.disabled).toBe(true);
  expect(button(`up-${item}`)?.disabled).toBe(true);
  const visibility = find(site, { key: `show-${item}` })?.node;
  expect(visibility?.type === 'Switch' ? visibility.props.checked : undefined).toBe(false);
  for (const key of ['unit-full', 'style-pill']) {
    const label = button(key)?.label;
    expect(typeof label === 'string' && label.startsWith('◉')).toBe(true);
  }
  await press(site, { key: `down-${item}` });
  expect(button(`top-${first}`)?.disabled).toBe(true);
  await press(site, { key: `up-${item}` });
  expect(button(`top-${item}`)?.disabled).toBe(true);
  expect(calls).toEqual([]);
  expect(site.diagnostics).toEqual([]);
});

test('基础包不注册资源监控命令，增强版按需注册', async () => {
  const site = await mount({ register, site: 'above-prompt', mcp: () => ({ content: [] }) });
  const names = (await listCommands(site)).map(command => command.name);
  expect(names).toEqual(supported ? ['zusage', 'zusage-doctor', 'resource-monitor'] : ['zusage', 'zusage-doctor']);
  expect(site.diagnostics).toEqual([]);
});
