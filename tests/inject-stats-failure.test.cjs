const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const mainRuntime = require('./helpers/main-runtime-fixture.cjs');
/* 统计查询失败通告与额度隔离（stats-query-failure-visibility.md（git 历史），issue #547 加固）：
 * 整份装载 inject-main.cjs，常驻子进程用替身回帧。 */
const source = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
const FIXTURE = process.platform === 'win32' ? path.resolve(path.sep, 'fixture') : '/fixture';
/* 页面 URL 必须与 resourcesPath（FIXTURE）同盘：宿主页门按 path.relative 判内外。win32 下 FIXTURE 取的是当前盘
 * （仓库不在 C: 盘时不是 C:\fixture），页面 URL 不能写死盘符，由 FIXTURE 推导（同 inject-git-status.test.cjs）。 */
const PAGE_URL = require('node:url').pathToFileURL(path.join(FIXTURE, 'index.html')).href;
const PUSH_HEAD = 'window.__zusageUpdate && window.__zusageUpdate(';
function goodFrame(today) { return JSON.stringify({ recent: [{ sid: 'sid_a', requests: 3 }], session: { sid: 'sid_a' }, today: { requests: today } }) + '\n'; }
function harness() {
  const timers = new Map(), intervals = [], procs = [], injected = [], logs = [];
  const app = new EventEmitter(); app.getPath = () => FIXTURE;
  const quota = { viewThrows: false,
    noteSnapshotExtras() {}, setProviders() {}, credentialsChanged() {}, dispose() {}, sourcesConfig: () => [],
    tick() { return 0; },
    view() { if (this.viewThrows) throw new Error('quota view exploded'); return { active: false, byProvider: {}, sources: [] }; } };
  /* 每个窗口各记一份注入串（多窗口断言用），injected 是全部窗口的汇总 */
  function makeWc(id) {
    const w = new EventEmitter(); w.injected = [];
    Object.assign(w, { id, getType: () => 'window', isDestroyed: () => false, getURL: () => PAGE_URL, isLoading: () => false,
      executeJavaScript: async s => {
        w.injected.push(s); injected.push(s);
        if (s.includes('__zusagePluginRequests')) return [];
        if (s.includes('window.__zusageDiag')) return 'null';
        return s.includes('WantSids') ? '[]' : null;
      } });
    return w;
  }
  const wc = makeWc(1), wc2 = makeWc(2);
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
        readFileSync: p => p.endsWith('config.json') ? '{}' : p.endsWith('overlay.js') ? 'window.revision=1;' : mainRuntime.isRuntimeModule(p) ? mainRuntime.readRuntimeModule(p) : '',
        statSync: () => ({ mtimeMs: 1 }), existsSync: () => false,
        watch: () => ({ on() {}, close() {} }), writeFileSync() {},
      };
      if (name === 'child_process') return { spawn, execFile() {} };
      if (name === 'electron') return { app, webContents: { getAllWebContents: () => windows }, ipcMain: new EventEmitter() };
      if (name === './plugin-updater.cjs') return { createUpdater: () => ({ status: () => ({}), tick: async () => {}, request: async () => {} }) };
      /* 额度模块替身：路径解析给空对象（不监听任何目录），客户端本体可控抛错 */
      if (name === './quota-client.cjs') return { resolveQuotaPaths: () => ({}), createQuotaClient: () => quota };
      return require(name);
    },
  });
  let id = 0;
  vm.runInContext(source, sandbox);
  const evalCode = s => vm.runInContext(s, sandbox);
  const api = sandbox.module.exports.__zusageTest;
  const ps = () => api.statsState();   // 泵内状态（实现在 stats-pump 域）：经内核测试接缝读
  const pushes = () => injected.filter(s => s.startsWith(PUSH_HEAD)).map(s => JSON.parse(s.slice(PUSH_HEAD.length, s.lastIndexOf(')'))));
  /* 跑掉最新的那一个 ms 毫秒超时哨兵（常驻查询的 15s 超时守护） */
  const runLastTimer = (ms) => { const entry = [...timers].filter(([, t]) => t.ms === ms).pop(); assert.ok(entry, 'timer ' + ms); timers.delete(entry[0]); entry[1].fn(); };
  const pushesOf = (w) => w.injected.filter(s => s.startsWith(PUSH_HEAD)).map(s => JSON.parse(s.slice(PUSH_HEAD.length, s.lastIndexOf(')'))));
  return { timers, procs, wc, wc2, windows, app, quota, logs, pushes, pushesOf, injected, evalCode, runLastTimer, api, ps };
}
async function flush() { for (let i = 0; i < 16; i++) await Promise.resolve(); }
/* 启动暖推不计：没有成功快照时注入也会推一帧只带额度的空壳，
 * 这里只验统计失败通告。各用例以启动后的帧数为基线。 */
async function booted(setup) {
  const h = harness();
  if (setup) setup(h);
  await flush();
  h.injected.length = 0;
  for (const w of h.windows) w.injected.length = 0;
  return h;
}

test('stats error frame is announced once on top of the last good snapshot', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', goodFrame(5));
  assert.equal(h.pushes().length, 1);
  assert.equal(h.pushes()[0].stats_error, undefined);
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');
  const frames = h.pushes();
  assert.equal(frames.length, 2);
  assert.equal(frames[1].stats_error.message, 'boom');
  assert.equal(typeof frames[1].stats_error.at, 'number');
  assert.equal(frames[1].today.requests, 5);   // 数据部分仍是上一次成功快照
  assert.equal(frames[1].error, undefined);     // 不带 error：渲染端对带 error 的帧整帧丢弃
  assert.equal(h.ps().statsError.message, 'boom');
});

test('no response is announced as "no response" on an empty shell', async () => {
  const h = await booted();
  h.procs[0].emit('close', 1);   // 常驻进程退出：在途请求以 null 结算
  const frames = h.pushes();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].stats_error.message, 'no response');
  assert.deepEqual(frames[0].recent, []);
  assert.deepEqual(frames[0].session, {});
  assert.equal(h.ps().pyFail, 1);
});

test('the same failure message is not re-announced; a new message is', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');
  assert.equal(h.pushes().length, 1);
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');
  assert.equal(h.pushes().length, 1);
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.procs[0].stdout.emit('data', '{"error":"other"}\n');
  assert.equal(h.pushes().length, 2);
  assert.equal(h.pushes()[1].stats_error.message, 'other');
});

test('a later success clears the failure record and the re-push baseline', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.procs[0].stdout.emit('data', goodFrame(9));
  const frames = h.pushes();
  assert.equal(frames.length, 2);
  assert.equal(frames[1].stats_error, undefined);
  assert.equal(frames[1].today.requests, 9);
  assert.equal(h.ps().statsError, null);
  assert.equal(h.ps().lastGoodPayload.stats_error, undefined);
});

test('re-pushes built on the last payload keep the failure until a success arrives', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');
  assert.equal(h.evalCode('pushLastGoodFull(webContents.getAllWebContents()[0])'), true);
  const again = h.pushes()[1];
  assert.equal(again.stats_error.message, 'boom');
  assert.deepEqual(again.recent, []);
});

test('quota throwing inside handlePayload does not block the stats push', async () => {
  const h = await booted();
  h.quota.viewThrows = true;
  h.procs[0].stdout.emit('data', goodFrame(7));
  const frames = h.pushes();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].today.requests, 7);
  assert.equal(frames[0].quota, undefined);
  assert.ok(h.logs.some(line => line.includes('quota update failed; pushing stats without quota: quota view exploded')));
  h.quota.viewThrows = false;
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.procs[0].stdout.emit('data', goodFrame(8));
  assert.equal(h.pushes()[1].quota.active, false);   // 额度恢复后照常合并
});

test('the remote retry chain after a failed frame is unchanged', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');   // 启动首帧：请求集为空
  assert.equal(h.ps().busy, false);
  assert.equal(h.ps().lastHadRemote, false);            // 没有可登记的 key，与改动前一致
  assert.equal([...h.timers.values()].filter(t => t.ms === 3000).length, 0);
  assert.equal(h.pushes()[0].stats_error.message, 'boom');    // 通告不依赖重试链
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');
  assert.equal(h.ps().pendingSids.has('["sid_a",""]'), true);
  assert.equal(h.ps().lastHadRemote, true);
  assert.equal([...h.timers.values()].filter(t => t.ms === 3000).length, 1);
  assert.equal(h.pushes().length, 1);                         // 同一条失败不重推
});

test('an intentional resident stop (hot reload / upgrade / shutdown) does not announce the cancelled request', async () => {
  const h = await booted();
  h.evalCode('stopResident(true)');   // zusage.py 热更 / 插件升级：在途请求在同一调用栈里被有意作废
  assert.equal(h.pushes().length, 0);
  assert.equal(h.ps().statsError, null);
  assert.equal(h.ps().lastGoodPayload, null);
  assert.equal(h.ps().busy, false);
  h.evalCode('killResidentForUpgrade()');   // 没有常驻进程时无副作用
  assert.equal(h.pushes().length, 0);
});

test('a query timeout still announces "no response" although it also stops the resident', async () => {
  const h = await booted();
  h.runLastTimer(15000);
  const frames = h.pushes();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].stats_error.message, 'no response');
  assert.equal(h.ps().pyRes, null);   // 超时哨兵确实杀掉了常驻进程
});

test('a success frame arriving with no window open still replaces the stale notice baseline', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');
  assert.equal(h.pushes().length, 1);
  h.windows.length = 0;                       // 窗口全关期间查询恢复：无常驻进程，走一次性进程
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  const py = h.procs.at(-1);
  py.stdout.emit('data', goodFrame(3));
  py.emit('close', 0);
  assert.equal(h.pushes().length, 1);         // 没有窗口：不推送
  assert.equal(h.ps().lastGoodPayload.stats_error, undefined);
  assert.equal(h.ps().lastGoodPayload.today.requests, 3);
  h.windows.push(h.wc);                       // 重开窗口后的补推 / 暖推不带旧失败通告
  assert.equal(h.evalCode('pushLastGoodFull(webContents.getAllWebContents()[0])'), true);
  assert.equal(h.pushes()[1].stats_error, undefined);
  assert.equal(h.pushes()[1].today.requests, 3);
});

test('every window receives the failure notice, not only the first one', async () => {
  const h = await booted(h => h.windows.push(h.wc2));
  h.procs[0].stdout.emit('data', '{"error":"boom"}\n');
  assert.equal(h.pushesOf(h.wc).length, 1);
  assert.equal(h.pushesOf(h.wc2).length, 1);
  assert.equal(h.pushesOf(h.wc2)[0].stats_error.message, 'boom');
});

test('an intentionally cancelled request still goes through the remote retry chain', async () => {
  const h = await booted();
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.evalCode('stopResident(true)');
  assert.equal(h.pushes().length, 0);                                   // 不通告
  assert.equal(h.ps().lastHadRemote, true);                      // 其余与真失败相同
  assert.equal(h.ps().pendingSids.has('["sid_a",""]'), true);
  assert.equal([...h.timers.values()].filter(t => t.ms === 3000).length, 1);
});

test('the failure reason is truncated to 160 characters and carries a real timestamp', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', JSON.stringify({ error: 'x'.repeat(200) }) + '\n');
  const se = h.pushes()[0].stats_error;
  assert.equal(se.message.length, 160);
  assert.ok(Number.isFinite(se.at) && se.at > 0);
});

test('after an intentional restart, a later accidental exit of the resident is still announced', async () => {
  const h = await booted();
  h.evalCode('stopResident(true)');                     // 有意停掉：标志只在这段同步窗口内有效
  assert.equal(h.pushes().length, 0);
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  const py = h.procs.at(-1);
  py.emit('close', 1);                                  // 新常驻进程意外退出：必须通告
  assert.equal(h.pushes().length, 1);
  assert.equal(h.pushes()[0].stats_error.message, 'no response');
});

test('no failure notice is pushed while the app is quitting', async () => {
  const h = await booted();
  /* 退出流程里「shuttingDown 已置位、监督核还没释放各域」的那段窗口（disposePluginOnQuit 先置标志、最后才
   * mainRuntime.shutdown()）：泵域的守卫靠这个标志。整段是同步的，用例没法插在中间，这里直接置位复现同一状态。 */
  h.evalCode('shuttingDown = true');
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');   // 退出中无常驻进程，走一次性进程
  const py = h.procs.at(-1);
  py.stdout.emit('data', '{"error":"boom"}\n');
  py.emit('close', 0);
  assert.equal(h.pushes().length, 0);
  assert.equal(h.ps().statsError, null);
  /* 真实的退出接线（before-quit → disposePluginOnQuit）：各域随监督核一并释放，之后泵不再受理查询——
   * 连一次性进程都不会再起，自然也不会有通告 */
  h.evalCode('shuttingDown = false');
  h.app.emit('before-quit');
  const procs = h.procs.length;
  h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  assert.equal(h.procs.length, procs, '域已释放：查询入口不再起进程');
  assert.equal(h.pushes().length, 0);
});

test('a truthy non-object payload never becomes the re-push baseline', async () => {
  const h = await booted();
  h.api.statsSet({ lastGoodPayload: { marker: 'previous' } });
  h.procs[0].stdout.emit('data', '"ok"\n');                 // 真值标量行：不是快照
  assert.equal(h.pushes().length, 0);                      // handlePayload 入口判空，不推送
  assert.equal(h.ps().lastGoodPayload.marker, 'previous');   // 基线保持上一份
  assert.equal(h.ps().statsError, null);            // 也不算失败
});
