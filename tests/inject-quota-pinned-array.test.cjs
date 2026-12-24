"use strict";
/* issue 982 多来源额度监控——引导层（冷文件）的固定来源数组协议。
 * fixedSourceIds 数组存在即权威（空数组＝明确无固定，不把旧单值并回）；只有旧渲染器才单带 fixedSourceId。
 * 任一表项不合法整包原子拒绝；合法但未知的来源放行到额度客户端（由它按适配器存在性过滤）。
 * 每窗口全量替换、跨窗口取并集；关窗 / 导航只释放本窗口的那一份。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { pathToFileURL } = require("url");
const mainRuntime = require('./helpers/main-runtime-fixture.cjs');   // 主进程业务域夹具：常驻查询泵域经真实监督核装配

function boot() {
  const source = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
  const intervals = [], providerSets = [], pinnedSets = [], modelSets = [], windows = [], scripts = [];
  const queues = [[], [], []];
  const resources = path.resolve('/fixture/resources');
  const makeWindow = (id, url, queue) => ({
    id, dead: false, listeners: new Map(),
    getURL() { return url; }, getType: () => 'window', isDestroyed() { return this.dead; }, isLoading: () => false,
    on(type, fn) { this.listeners.set(type, fn); },
    async executeJavaScript(script) { scripts.push({ id, script }); return script.includes('q.splice') ? queue.splice(0, 8) : null; },
  });
  const localUrl = pathToFileURL(path.join(resources, 'app.asar', 'out', 'renderer', 'index.html')).href;
  windows.push(makeWindow(1, localUrl, queues[0]), makeWindow(2, localUrl, queues[1]), makeWindow(3, localUrl, queues[2]));
  const request = (panes, extra) => Object.assign({ action: 'quota-providers', panes }, extra || {});
  const pane = providerId => ({ sid: 'session_fixture', providerId, modelId: 'model-fixture' });
  const mockFs = {
    readFileSync: file => String(file).endsWith('config.json') ? '{"quota_enabled":true}'
      : mainRuntime.isRuntimeModule(file) ? mainRuntime.readRuntimeModule(file) : '{}',
    statSync: () => ({ mtimeMs: 1, size: 1 }), existsSync: () => true,
    watch: () => ({ on() {}, close() {} }),
  };
  const sandbox = {
    __dirname: '/fixture/runtime', console: { error() {} },
    process: { resourcesPath: resources, execPath: process.execPath, env: {}, uptime: () => 1 },
    setInterval: (fn, delay) => { intervals.push({ fn, delay }); },
    setTimeout: () => 1, clearTimeout() {}, clearInterval() {}, module: { exports: {} },
    require(id) {
      if (id === "./account-core.cjs" || id === "./account-quota.cjs") return require(path.join(__dirname, "..", id));
      if (id === "./main-supervisor.cjs") return mainRuntime.supervisor();
      if (id === 'path') return path;
      if (id === 'fs') return mockFs;
      if (id === 'url') return require('url');
      if (id === 'crypto') return require('crypto');
      if (id === 'child_process') return { spawn() { throw Error('isolated'); }, execFile(c, a, o, cb) { cb(null); } };
      if (id === './plugin-updater.cjs') return { createUpdater: () => ({ status: () => ({}), tick: async () => {} }) };
      if (id === './quota-client.cjs') return { resolveQuotaPaths: () => ({ credsPath: '/fixture/home/credentials.json', credsDir: '/fixture/home', customCfgPath: '/fixture/home/provider.json', customCfgDir: '/fixture/home', builtinCfgPath: '/fixture/home/builtin.json', builtinCfgDir: '/fixture/home' }), createQuotaClient: () => ({
        setProviders(ids, pins, models) { providerSets.push(Array.from(ids).sort()); pinnedSets.push(Array.from(pins || [])); modelSets.push(Object.assign({}, models || {})); },
        tick() {}, view: () => ({ sources: {}, byProvider: {} }),
        sourcesConfig: () => [], noteSnapshotExtras() {}, dispose() {},
      }) };
      if (id === 'electron') return { app: { getPath: () => '/fixture/home', on() {} },
        webContents: { getAllWebContents: () => windows, ipcMain: { on() {} } } };
      throw Error(id);
    },
  };
  vm.runInNewContext(source, sandbox);
  return { poll: () => intervals.find(t => t.delay === 1000).fn(), queues, windows, providerSets, pinnedSets, modelSets, scripts, request, pane, sandbox, intervals };
}

test('issue 982: fixedSourceIds is authoritative including [] and merges across windows; the legacy single value still works', async () => {
  const f = boot();
  /* 旧渲染器：只带单值 → 包成单元素 */
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceId: 'custom:pinned-a' }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1), ['custom:pinned-a'], 'legacy single value is wrapped into a one-element set');
  /* 新渲染器：数组权威，去重保序；兼容字段 fixedSourceId 被忽略（不并回） */
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceIds: ['deepseek:ds-b', 'bigmodel', 'deepseek:ds-b'], fixedSourceId: 'custom:legacy-shadow' }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1), ['deepseek:ds-b', 'bigmodel'], 'array replaces the window set; legacy field is not merged back');
  /* 第二个窗口各有自己的集合：跨窗口取并集 */
  f.queues[1].push(f.request({ b: f.pane('relay-b') }, { fixedSourceIds: ['zcode-start', 'bigmodel'] }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1).slice().sort(), ['bigmodel', 'deepseek:ds-b', 'zcode-start'], 'pinned sources are the union of live windows');
  assert.deepEqual(f.providerSets.at(-1), ['relay-a', 'relay-b']);
  /* 显式空数组：本窗口释放，不动别的窗口仍订阅的来源 */
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceIds: [], fixedSourceId: 'custom:stale-single' }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1).slice().sort(), ['bigmodel', 'zcode-start'], 'explicit [] clears only this window; the stale single value does not revive it');
  /* 跟随当前＝空集合＋空兼容字段（渲染端关闭 / 跟随时的形态） */
  f.queues[1].push(f.request({ b: f.pane('relay-b') }, { fixedSourceIds: [], fixedSourceId: '' }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1), [], 'every window following current leaves nothing pinned');
  /* 合法但未知的来源：放行到额度客户端（它按适配器存在性过滤、不请求未知来源） */
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceIds: ['unknown-vendor', 'custom:relay-a'], fixedSourceId: 'custom:relay-a' }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1), ['unknown-vendor', 'custom:relay-a'], 'well-formed unknown ids reach the client untouched');
});

test('issue 982: a malformed array is rejected atomically — the window keeps its previous selection', async () => {
  const f = boot();
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceIds: ['custom:good-1', 'custom:good-2'], fixedSourceId: 'custom:good-1' }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1), ['custom:good-1', 'custom:good-2']);
  const bad = [
    { fixedSourceIds: ['custom:ok', 'bad\nsource'] },          // 控制字符
    { fixedSourceIds: ['custom:ok', ''] },                      // 空串
    { fixedSourceIds: ['custom:ok', 7] },                       // 非字符串
    { fixedSourceIds: ['custom:ok', 'x'.repeat(257)] },         // 超长
    { fixedSourceIds: ['Custom:Upper', 'custom:ok'] },          // 前缀必须小写适配器名
    { fixedSourceIds: 'custom:not-an-array' },                  // 非数组
    { fixedSourceIds: null },                                   // null
    { fixedSourceIds: Array.from({ length: 17 }, (_, i) => 'custom:s' + i) },   // 超条数上限
    { fixedSourceIds: [{ id: 'custom:ok' }] },                  // 对象元素
  ];
  for (const extra of bad) {
    f.queues[0].push(f.request({ a: f.pane('relay-a') }, extra));
    await f.poll();
    assert.deepEqual(f.pinnedSets.at(-1), ['custom:good-1', 'custom:good-2'], 'malformed report must not overwrite the last valid set: ' + JSON.stringify(extra).slice(0, 60));
  }
  /* 旧单值形态的畸形同样原子拒绝（与数组分支同一口径） */
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceId: 'custom:bad\nsource' }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1), ['custom:good-1', 'custom:good-2']);
  /* 条数恰好等于上限（16）合法 */
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceIds: Array.from({ length: 16 }, (_, i) => 'custom:s' + i) }));
  await f.poll();
  assert.equal(f.pinnedSets.at(-1).length, 16);
});

test('issue 982: closing or navigating a window releases only its own pinned sources', async () => {
  const f = boot();
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceIds: ['bigmodel', 'custom:only-a'] }));
  f.queues[1].push(f.request({ b: f.pane('relay-b') }, { fixedSourceIds: ['bigmodel', 'zai'] }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1).slice().sort(), ['bigmodel', 'custom:only-a', 'zai']);
  f.windows[0].dead = true;
  f.windows[0].listeners.get('destroyed')();
  assert.deepEqual(f.pinnedSets.at(-1).slice().sort(), ['bigmodel', 'zai'], 'closing a window drops only its own pins');
  /* 主文档导航：该窗口的选择整份重置（旧形状 {panes:{}} 没有数组字段 → 视为空集合） */
  f.windows[1].listeners.get('did-start-navigation')({}, 'file:///next', false, true);
  assert.deepEqual(f.pinnedSets.at(-1), [], 'navigation clears the window selection without reviving anything');
  /* 双窗口各自关闭后不残留：两个存活窗口先后上报，再先后清空 */
  f.queues[2].push(f.request({ c: f.pane('relay-c') }, { fixedSourceIds: ['custom:only-a'] }));
  f.queues[1].push(f.request({ b: f.pane('relay-b') }, { fixedSourceIds: ['zai'] }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1).slice().sort(), ['custom:only-a', 'zai']);
  f.queues[2].push(f.request({ c: f.pane('relay-c') }, { fixedSourceIds: [] }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1), ['zai']);
  f.queues[1].push(f.request({ b: f.pane('relay-b') }, { fixedSourceIds: [] }));
  await f.poll();
  assert.deepEqual(f.pinnedSets.at(-1), []);
});

test('issue 982: the plugin state advertises the quotaPinnedArray capability next to the other additive markers', async () => {
  const f = boot();
  f.queues[0].push(f.request({ a: f.pane('relay-a') }, { fixedSourceIds: [] }));
  await f.poll();
  const push = f.scripts.find(entry => entry.script.includes('__zusagePluginUpdate'));
  assert.ok(push, 'plugin state is pushed after a report');
  assert.match(push.script, /"quotaPinnedArray":true/, 'renderer reads this marker to tell a restarted loader from an old one');
});

test('magpie: every model in use on a provider is forwarded as a model hint (array, first is primary) — not just the first pane', async () => {
  const f = boot();
  f.queues[0].push(f.request({ a: { sid: 'session_fixture', providerId: 'magpie', modelId: 'r4coder/deepseek-v4.1-flash' },
    b: { sid: 'session_fixture', providerId: 'magpie', modelId: 'codexapis/gpt-6-astra' } }, { fixedSourceIds: [] }));
  f.queues[1].push(f.request({ c: { sid: 'session_fixture', providerId: 'magpie', modelId: 'r4coder/deepseek-v4.1-flash' } },
    { fixedSourceIds: [] }));
  await f.poll();
  // 沙箱里建的数组与测试进程的 Array 原型不同：按 JSON 往返后的纯数据比较
  assert.deepEqual(JSON.parse(JSON.stringify(f.modelSets.at(-1))), { magpie: ['r4coder/deepseek-v4.1-flash', 'codexapis/gpt-6-astra'] },
    '同一窗口两个 pane 用不同上游：两个模型都收集（重复上报的去重），首个为主');
  assert.deepEqual(f.providerSets.at(-1), ['magpie']);
});

test('magpie: one model on a provider stays a single string hint (old two-shape contract kept)', async () => {
  const f = boot();
  f.queues[0].push(f.request({ a: { sid: 'session_fixture', providerId: 'magpie', modelId: 'r4coder/deepseek-v4.1-flash' } }, { fixedSourceIds: [] }));
  f.queues[1].push(f.request({ b: { sid: 'session_fixture', providerId: 'magpie', modelId: 'r4coder/deepseek-v4.1-flash' } },
    { fixedSourceIds: [] }));
  await f.poll();
  assert.deepEqual(f.modelSets.at(-1), { magpie: 'r4coder/deepseek-v4.1-flash' }, '两个窗口同一模型：仍是字符串，不升级成数组');
});

test('magpie: legacy renderer (no pane reports) falls back to each session’s last completed request and still collects every model', () => {
  const f = boot();
  const map = Object.create(null), providers = new Set();
  const plain = (x) => JSON.parse(JSON.stringify(x));   // 沙箱 realm 里建的数组／集合：按 JSON 往返后的纯数据比较
  f.sandbox.quotaProvidersFromSnapshot({
    session: { last: { provider_id: 'magpie', model: 'r4coder/a' } },
    recent: [{ last: { provider_id: 'magpie', model: 'codexapis/b' } }, { last: { provider_id: 'other', model: 42 } }, { last: {} }, null],
  }, providers, (pid, m) => f.sandbox.quotaNoteProviderModel(map, pid, m));
  assert.deepEqual(plain(map), { magpie: ['r4coder/a', 'codexapis/b'], other: '42' }, '同一供应商的两个会话用了不同上游：两个模型都收集，模型 id 统一成字符串');
  assert.deepEqual([...providers].sort(), ['magpie', 'other'], '没有 last 的行跳过');
});

test('magpie: the sync itself wires the legacy snapshot path — with no pane reports the models come from the last good payload', async () => {
  const f = boot();
  /* 泵域里的「最近一次成功快照」由 pumpSync 取：这里换成打桩，驱动真实的 syncQuotaProviders 接线 */
  f.sandbox.pumpSync = (method) => (method === 'lastGoodPayload'
    ? { session: { last: { provider_id: 'magpie', model: 'r4coder/a' } }, recent: [{ last: { provider_id: 'magpie', model: 'codexapis/b' } }, { last: {} }] }
    : undefined);
  /* 驱动「兜底每分钟重判 provider 绑定」那个定时器本身（空请求队列时 poll 不会走到同步）：三个主窗口都在、没有任何 pane 上报 → 走快照兼容路径 */
  const syncTick = f.intervals.find(t => t.delay === 60000 && /syncQuotaProviders/.test(String(t.fn)));
  assert.ok(syncTick, '找到兜底重判 provider 绑定的定时器');
  syncTick.fn();
  assert.deepEqual(JSON.parse(JSON.stringify(f.modelSets.at(-1))), { magpie: ['r4coder/a', 'codexapis/b'] }, '同一供应商的两个会话用了不同上游：模型数组（首个为主）送达额度客户端');
  assert.deepEqual(f.providerSets.at(-1), ['magpie']);
});

test('magpie: at most 8 models per provider are noted, duplicates collapse, order keeps the first as primary', () => {
  const f = boot();
  const map = Object.create(null);
  const models = Array.from({ length: 10 }, (_, i) => 'u' + i + '/m');
  for (const m of [...models, 'u1/m', 'u3/m']) f.sandbox.quotaNoteProviderModel(map, 'magpie', m);
  assert.deepEqual(JSON.parse(JSON.stringify(map.magpie)), models.slice(0, 8), '超过 8 个的不同模型截到 8 个；重复的不占位');
  f.sandbox.quotaNoteProviderModel(map, 'single', 'x');
  f.sandbox.quotaNoteProviderModel(map, 'single', 'x');
  assert.equal(map.single, 'x', '重复的同一个模型不升级成数组');
});
