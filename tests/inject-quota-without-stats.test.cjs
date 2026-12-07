const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const mainRuntime = require('./helpers/main-runtime-fixture.cjs');
/* 额度补推不以统计快照为前提：整份装载 inject-main.cjs，
 * 常驻子进程用替身回帧，额度模块用可控替身。统计链一帧都没成功时，四处额度补推入口与统计失败通告
 * 都改用空壳基帧，并且通告帧自身带上额度。 */
const source = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
const FIXTURE = process.platform === 'win32' ? path.resolve(path.sep, 'fixture') : '/fixture';
/* 页面 URL 必须与 resourcesPath（FIXTURE）同盘：宿主页门按 path.relative 判内外。win32 下 FIXTURE 取的是当前盘
 * （仓库不在 C: 盘时不是 C:\fixture），页面 URL 不能写死盘符，由 FIXTURE 推导（同 inject-git-status.test.cjs）。 */
const PAGE_URL = require('node:url').pathToFileURL(path.join(FIXTURE, 'index.html')).href;
const PUSH_HEAD = 'window.__zusageUpdate && window.__zusageUpdate(';
const STATS_ERROR = '{"error":"boom"}\n';
const QUOTA = { active: 'zai', byProvider: {}, sources: { zai: { status: 'ok', windows: { fiveHour: { percent: 11 } } } } };
const ALL_OFF = '{"quota_enabled":false,"reset_badge_enabled":false}';
function goodFrame(today) {
  return JSON.stringify({ recent: [{ sid: 'sid_a', requests: 3 }], session: { sid: 'sid_a' }, today: { requests: today } }) + '\n';
}
function harness(cfg) {
  const timers = new Map(), intervals = [], procs = [], injected = [], logs = [];
  const app = new EventEmitter(); app.getPath = () => FIXTURE;
  const quota = { viewThrows: false,
    view() { if (this.viewThrows) throw new Error('quota view exploded'); return QUOTA; },
    noteSnapshotExtras() {}, setProviders() {}, credentialsChanged() {}, dispose() {}, sourcesConfig: () => [],
    tick() { return 0; } };
  const wc = new EventEmitter();
  Object.assign(wc, { id: 1, getType: () => 'window', isDestroyed: () => false, getURL: () => PAGE_URL, isLoading: () => false,
    executeJavaScript: async s => {
      injected.push(s);
      if (s.includes('__zusagePluginRequests')) return [];
      if (s.includes('window.__zusageDiag')) return 'null';
      return s.includes('WantSids') ? '[]' : null;
    } });
  const windows = [wc];
  const spawn = () => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = new EventEmitter();
    p.stdin.writable = true; p.stdin.write = (s, cb) => { p.request = s; if (cb) cb(); };
    p.kill = () => { };
    procs.push(p); return p;
  };
  const sandbox = vm.createContext({ __dirname: FIXTURE, Buffer, URL, module: { exports: {} },
    console: { error: (...a) => logs.push(a.join(' ')), log: (...a) => logs.push(a.join(' ')), warn() {} },
    process: { uptime: () => 1, platform: process.platform, resourcesPath: FIXTURE, execPath: process.execPath },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval() {},
    require(name) {
      if (name === "./account-core.cjs" || name === "./account-quota.cjs") return require(path.join(__dirname, "..", name));   // 账号管家引擎（真实模块，只读）
      if (name === "./main-supervisor.cjs") return mainRuntime.supervisor();   // 主进程代际监督核（真实模块，只依赖 node 内建）：常驻查询泵等业务域经它装配
      if (name === 'fs') return {
        readFileSync: p => p.endsWith('config.json') ? (cfg || '{}') : p.endsWith('overlay.js') ? 'window.revision=1;' : mainRuntime.isRuntimeModule(p) ? mainRuntime.readRuntimeModule(p) : '',
        statSync: () => ({ mtimeMs: 1 }), existsSync: () => false,
        watch: () => ({ on() {}, close() {} }),
        writeFileSync() {}, renameSync() {}, chmodSync() {}, unlinkSync() {},
      };
      if (name === 'child_process') return { spawn, execFile() {} };
      if (name === 'electron') return { app, webContents: { getAllWebContents: () => windows }, ipcMain: new EventEmitter() };
      if (name === './plugin-updater.cjs') return { createUpdater: () => ({ status: () => ({}), tick: async () => {}, request: async () => {} }) };
      /* 额度模块替身：路径解析给空对象（不监听任何目录）；回调用 createQuotaClient 的入参留给用例触发 */
      if (name === './quota-client.cjs') return { resolveQuotaPaths: () => ({}), createQuotaClient: (opts) => { quota.opts = opts; return quota; } };
      return require(name);
    },
  });
  let id = 0;
  vm.runInContext(source, sandbox);
  const evalCode = s => vm.runInContext(s, sandbox);
  const ps = () => sandbox.module.exports.__zusageTest.statsState();   // 泵内状态（实现在 stats-pump 域）：经内核测试接缝读
  const pushes = () => injected.filter(s => s.startsWith(PUSH_HEAD)).map(s => JSON.parse(s.slice(PUSH_HEAD.length, s.lastIndexOf(')'))));
  const outage = () => { procs[0].stdout.emit('data', STATS_ERROR); };   // 统计失败帧：推一帧通告，不留成功快照
  const firstWindow = 'webContents.getAllWebContents()[0]';
  return { timers, procs, wc, windows, app, quota, injected, logs, pushes, evalCode, outage, firstWindow, ps };
}
async function flush() { for (let i = 0; i < 16; i++) await Promise.resolve(); }
function assertShell(frame) {
  assert.deepEqual(frame.recent, []);
  assert.deepEqual(frame.session, {});
  assert.deepEqual(frame.last_turn, {});
  assert.deepEqual(frame.today, {});
  assert.equal(frame.error, undefined, 'shell frame must not carry error: the renderer drops such frames whole');
}
function assertNotice(frame) {
  assert.equal(frame.stats_error.message, 'boom');
  assert.ok(Number.isFinite(frame.stats_error.at) && frame.stats_error.at > 0);
}
const last = (h) => h.pushes()[h.pushes().length - 1];

/* 启动即注入：注入暖推在没有成功快照时也发一帧空壳（此时额度尚未结算，quota 是初始状态）。
 * 各用例以启动后的帧数为基线，只断言自己触发的增量。 */
async function booted(cfg) {
  const h = harness(cfg); await flush();
  return { h, base: h.pushes().length };
}

test('boot without a stats snapshot warms the page with a shell frame carrying quota', async () => {
  const { h, base } = await booted();
  assert.equal(base, 1);
  assertShell(h.pushes()[0]);
  assert.deepEqual(h.pushes()[0].quota, QUOTA);
  assert.equal(h.ps().lastGoodPayload, null, 'the shell frame never poses as a good stats snapshot');
});

test('stats failure notice carries quota on a shell frame and becomes the re-push baseline', async () => {
  const { h, base } = await booted();
  h.outage();
  assert.equal(h.pushes().length, base + 1);
  assertShell(last(h));
  assertNotice(last(h));
  assert.deepEqual(last(h).quota, QUOTA);
  assert.equal(h.ps().lastGoodPayload.stats_error.message, 'boom');
});

test('quota settled before the first stats failure is not stripped by the failure notice', async () => {
  // 报告者现场：统计自启动起持续失败。额度若先于第一次失败结算，界面上的 chip 只靠额度补推帧维持；
  // 通告帧不带 quota 会让渲染端按「帧无 quota 即隐藏」把 chip 摘掉，直到下一次额度结算。
  const { h, base } = await booted();
  h.quota.opts.onUpdate();   // 额度先结算：统计还没有任何一帧成功
  assert.equal(h.pushes().length, base + 1);
  assert.equal(last(h).stats_error, undefined);
  assert.deepEqual(last(h).quota, QUOTA);
  h.outage();                // 随后统计失败：通告帧必须仍然带着额度
  assert.equal(h.pushes().length, base + 2);
  assertNotice(last(h));
  assertShell(last(h));
  assert.deepEqual(last(h).quota, QUOTA, 'the failure notice must not strip the quota the chip depends on');
});

test('stats outage: the quota update callback re-pushes on the notice baseline', async () => {
  const { h } = await booted();
  h.outage();
  const base = h.pushes().length;
  h.quota.opts.onUpdate();   // 额度结算：此前因没有成功快照而直接返回
  assert.equal(h.pushes().length, base + 1);
  assertShell(last(h));
  assertNotice(last(h));   // 失败徽标不丢，直到成功帧到达
  assert.deepEqual(last(h).quota, QUOTA);
  assert.equal(h.ps().lastGoodPayload.stats_error.message, 'boom');
});

test('stats outage: a late callback after the quota instance was disposed pushes nothing and does not throw', async () => {
  const { h } = await booted();
  h.outage();
  const base = h.pushes().length;
  const onUpdate = h.quota.opts.onUpdate;
  h.evalCode('quotaClient = null');   // 热换 / 退出路径：旧实例的回调迟到
  assert.doesNotThrow(() => onUpdate());
  assert.equal(h.pushes().length, base);
});

test('stats outage: re-injection warms the page with quota on the notice baseline', async () => {
  const { h } = await booted();
  h.outage();
  const base = h.pushes().length;
  h.evalCode(`injectOverlay(${h.firstWindow}, true)`); await flush();
  assert.equal(h.pushes().length, base + 1);
  assertNotice(last(h));
  assert.deepEqual(last(h).quota, QUOTA);
});

test('stats outage: provider selection report and secrets write re-push quota on the notice baseline', async () => {
  const { h } = await booted();
  h.outage();
  const base = h.pushes().length;
  h.evalCode(`handleQuotaProviders(${h.firstWindow}, { panes: { "workspace-main": ` +
    '{ sid: "sid_a", providerId: "account:zai-individual-coding-plan", modelId: "GLM-5.4" } } })');
  assert.equal(h.pushes().length, base + 1, 'provider selection report re-pushes');
  assertNotice(last(h));
  assert.deepEqual(last(h).quota, QUOTA);
  h.evalCode('writeQuotaSecrets(function (sources) { sources.zai = { apiKey: "k" }; })');
  assert.equal(h.pushes().length, base + 2, 'secrets write re-pushes');
  assertNotice(last(h));
  assert.deepEqual(last(h).quota, QUOTA);
});

test('quota view throwing inside the failure notice does not block the notice', async () => {
  const { h, base } = await booted();
  h.quota.viewThrows = true;
  h.outage();
  assert.equal(h.pushes().length, base + 1);
  assertNotice(last(h));
  assertShell(last(h));
  assert.equal(last(h).quota, undefined, 'stats notice goes out without quota');
  assert.ok(h.logs.some((line) => line.includes('quota view failed; announcing stats error without quota: quota view exploded')),
    'the quota failure is logged');
  h.quota.viewThrows = false;
  h.quota.opts.onUpdate();   // 额度恢复：补推帧重新带上额度
  assert.equal(h.pushes().length, base + 2);
  assertNotice(last(h));
  assert.deepEqual(last(h).quota, QUOTA);
});

test('stats still pending (no success and no failure yet): every quota re-push goes out on a shell frame', async () => {
  // 统计首帧还没回来（大库冷启动、慢查询）：既没有成功快照，也没有失败通告，补推基帧还不存在。
  // 失败通告成为基帧之后这几条路径本来就能通，所以要在「没有任何基帧」的状态下验。
  const { h, base } = await booted();
  assert.equal(h.ps().lastGoodPayload, null);
  h.quota.opts.onUpdate();
  assert.equal(h.pushes().length, base + 1, 'quota settlement pushes without any stats frame');
  h.evalCode(`handleQuotaProviders(${h.firstWindow}, { panes: {} })`);
  assert.equal(h.pushes().length, base + 2, 'provider selection report pushes without any stats frame');
  h.evalCode('writeQuotaSecrets(function (sources) { sources.zai = { apiKey: "k" }; })');
  assert.equal(h.pushes().length, base + 3, 'secrets write pushes without any stats frame');
  h.evalCode(`injectOverlay(${h.firstWindow}, true)`); await flush();
  assert.equal(h.pushes().length, base + 4, 're-injection warms with quota without any stats frame');
  for (let i = 1; i <= 4; i++) {
    assertShell(h.pushes()[base + i - 1]);
    assert.deepEqual(h.pushes()[base + i - 1].quota, QUOTA);
  }
  assert.equal(h.ps().lastGoodPayload, null, 'shell re-pushes never become the baseline');
});

test('with a good stats snapshot the re-push baseline is still that snapshot', async () => {
  const { h, base } = await booted();
  h.procs[0].stdout.emit('data', goodFrame(5));
  assert.equal(h.pushes().length, base + 1);
  assert.equal(last(h).today.requests, 5);
  assert.equal(last(h).stats_error, undefined);
  assert.deepEqual(last(h).quota, QUOTA);
  h.quota.opts.onUpdate();
  assert.equal(h.pushes().length, base + 2);
  assert.equal(last(h).today.requests, 5, 'quota update re-pushes on the snapshot');
  assert.deepEqual(last(h).quota, QUOTA);
  h.evalCode(`injectOverlay(${h.firstWindow}, true)`); await flush();
  assert.equal(last(h).today.requests, 5, 're-injection warms with the snapshot');
});

test('a good frame after an outage replaces the notice and becomes the baseline', async () => {
  const { h, base } = await booted();
  h.outage();
  h.quota.opts.onUpdate();
  assertNotice(last(h));
  assert.deepEqual(last(h).recent, []);
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.procs[0].stdout.emit('data', goodFrame(9));
  assert.equal(h.pushes().length, base + 3);
  assert.equal(last(h).today.requests, 9);
  assert.equal(last(h).stats_error, undefined);
  h.quota.opts.onUpdate();
  assert.equal(last(h).today.requests, 9, 'later re-pushes use the recovered snapshot');
  assert.equal(last(h).stats_error, undefined);
});

test('existing gates stay: quota and reset badge both off — no warm push, the notice carries no quota, re-pushes stay silent', async () => {
  const off = await booted(ALL_OFF);
  assert.equal(off.base, 0, 'quota off and no snapshot: nothing to warm at injection');
  assert.equal(off.h.evalCode(`pushLastGoodFull(${off.h.firstWindow})`), false, 'no snapshot and no notice yet: nothing to push in full');
  off.h.outage();                              // 失败通告与额度开关无关，照发（徽标要可见）
  assert.equal(off.h.pushes().length, 1);
  assertNotice(last(off.h));
  assert.equal(last(off.h).quota, undefined, 'quota and reset badge both off: the notice carries no quota');
  off.h.evalCode(`injectOverlay(${off.h.firstWindow}, true)`); await flush();
  assert.equal(off.h.pushes().length, 2, 're-injection still warms the failure notice (badge survives re-injection)');
  assert.equal(last(off.h).quota, undefined);
  off.h.evalCode(`handleQuotaProviders(${off.h.firstWindow}, { panes: {} })`);
  off.h.evalCode('writeQuotaSecrets(function (sources) { sources.zai = { apiKey: "k" }; })');
  assert.equal(off.h.pushes().length, 2, 'provider report and secrets write add nothing while quotaDataEnabled is off');
});

test('existing gates stay: with only the reset badge on, the notice and the provider report still carry quota', async () => {
  /* 暖推看 quotaEnabled（此处关 → 注入时不推）；失败通告 / 供应商上报 / 写凭据看 quotaDataEnabled（重置卡仍开着 →
   * 照旧带额度，与有快照时同口径）。两道门都未改动，去掉的只是「先有快照」这一道。 */
  const resetOnly = await booted('{"quota_enabled":false}');
  assert.equal(resetOnly.base, 0);
  resetOnly.h.outage();
  assert.equal(resetOnly.h.pushes().length, 1);
  assertNotice(last(resetOnly.h));
  assert.deepEqual(last(resetOnly.h).quota, QUOTA);
  resetOnly.h.evalCode(`handleQuotaProviders(${resetOnly.h.firstWindow}, { panes: {} })`);
  assert.equal(resetOnly.h.pushes().length, 2);
  assert.deepEqual(last(resetOnly.h).quota, QUOTA);
});
