const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { after } = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
const mainRuntime = require('./helpers/main-runtime-fixture.cjs');   // 主进程业务域夹具：turn-text 等域经真实监督核装配
/* 夹具真实加载账号管家引擎（见 harness 的 require 桩），引擎在加载期按环境变量缓存 HOME 与数据目录：
 * 指到临时目录，测试不碰开发者真实的 ~/.zcode——退出接线会写 last-switch.json，启用态的加载期对账
 * 会读 setting.json、建数据目录。必须在第一个 harness 建立之前设置，整个文件共用。
 * 引擎解构的是真实的 child_process.execFile（Windows 上数据目录 ACL 的 PowerShell）：换成只记录调用
 * 的替身，任何平台都不冷启真实进程，「非主实例零 ACL 子进程」才可断言。 */
const SANDBOX_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-lifecycle-home-'));
const sandboxEnv = { ZCODE_DESKTOP_HOME_DIR: SANDBOX_HOME, ZUSAGE_ACCOUNTS_DIR: path.join(SANDBOX_HOME, 'zusage-accounts') };
const savedEnv = Object.fromEntries(Object.keys(sandboxEnv).map((key) => [key, process.env[key]]));
Object.assign(process.env, sandboxEnv);
const aclSpawns = [];
const childProcess = require('node:child_process');
const realExecFile = childProcess.execFile;
childProcess.execFile = (program, args, options, done) => { aclSpawns.push([program, args, options]); done(); };
after(() => {
  childProcess.execFile = realExecFile;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  fs.rmSync(SANDBOX_HOME, { recursive: true, force: true });
});
/* 夹具根按平台取合法形态：win32 的 fileURLToPath 拒绝无盘符的 file:///fixture/...（ERR 没
 * 有「File URL path must be absolute」之外的分支——pollPluginRequests 逐 wc 用它核验宿主
 * 本地页，假 URL 一旦非法，整个 poll 每拍中止，turn-text 域全部空转）。真实宿主 URL 恒带
 * 盘符，产品行为无涉，这里只修夹具。 */
const FIXTURE = process.platform === 'win32' ? 'C:\\fixture' : '/fixture';
/* primary=false 模拟深链拉起的第二实例：宿主已持有单实例锁，hasSingleInstanceLock() 为 false（issue #638）。
 * 缺省不定义这个方法——「宿主没暴露判据」的形态，账号管家按主实例放行。 */
function harness(initialCfg, { primary = true, kernelFiles = null, kernelMtime = 1, pycWarm = undefined, pycSpawnThrows = false } = {}) {
  const timers = new Map(), intervals = [], procs = [], injected = [], deliveries = [];
  const app = new EventEmitter(); app.getPath = () => FIXTURE;
  if (!primary) app.hasSingleInstanceLock = () => false;
  let id = 0, cfg = initialCfg || {}, overlay = 'window.revision=1;', mtime = 1, reads = 0, diagReply = 'null', remoteLoads = 0;
  /* issue #926 T2：内核文件在场名单与 mtime。缺省「一个都不在」，与既有用例的 fs 桩形态完全一致
   * （预热进程只在有文件可编译时才起，既有 spawn 计数断言一条不动）。 */
  let kernelPresent = kernelFiles, kernelStamp = kernelMtime;
  const queue = [];   // 页面 __zusagePluginRequests 的替代：测试往这里推动作，poll 取走
  const wc = new EventEmitter(); Object.assign(wc, { id: 1, getType: () => 'window', isDestroyed: () => false,
    getURL: () => (process.platform === 'win32' ? 'file:///C:/fixture/index.html' : 'file:///fixture/index.html'), isLoading: () => false,
    executeJavaScript: async s => {
      injected.push(s);
      if (s.includes('__zusageDeliverTurnText')) deliveries.push(s);
      if (s.includes('__zusagePluginRequests')) return queue.splice(0, 8);   // poll 每秒取走页面队列
      if (s.includes('window.__zusageDiag')) return diagReply;   // 规则 26：渲染端 __zusageDiag 的读回（缺省 null = 尚未注入）
      return s.includes('WantSids') ? '[]' : null;
    } });
  const windows = [wc];
  const spawn = () => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = new EventEmitter();
    p.stdin.writable = true; p.stdin.write = (s, cb) => { p.request = s; if (p.writeError) throw p.writeError; if (cb) cb(p.callbackError); };
    p.kill = () => { p.kills = (p.kills || 0) + 1; };
    procs.push(p); return p;
  };
  let pycWarmAttempts = 0;   // issue #926 T2：预热进程的 spawn 尝试次数（含同步抛错的那些）
  const spawnRecording = (bin, args, opts) => {
    if (pycSpawnThrows && Array.isArray(args) && args.includes('-c')) { pycWarmAttempts++; throw new Error('spawn EACCES'); }   // 解释器都拉不起来的形态
    const p = spawn(); p.bin = bin; p.args = args; p.opts = opts; return p;
  };
  const consoleErrors = [];   // loader 的 console.error（LOG）：诊断行在这里可断言
  const sandbox = vm.createContext({ __dirname: FIXTURE, console: { error: (...a) => { consoleErrors.push(a.map(String).join(" ")); } },
    Buffer,   // 主进程全局（turn-text 子进程输出按 Buffer 收集后统一解码）
    module: { exports: {} },   // 内核测试接缝（__zusageTest）的挂点
    __zusagePycWarm: pycWarm,   // issue #926 T2：预热接缝要在内核加载前装上（常驻进程在加载那一刻就预热）；缺省 undefined＝走默认的预热进程
    process: { uptime: () => 1, platform: process.platform, resourcesPath: FIXTURE, execPath: process.execPath },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { const intervalId = ++id; intervals.push({ fn, ms, id: intervalId }); return intervalId; },
    clearInterval: n => { const i = intervals.findIndex(t => t.id === n); if (i >= 0) intervals.splice(i, 1); },
    require(name) {
      if (name === 'fs') return {
        readFileSync: p => p.endsWith('config.json') ? JSON.stringify(cfg) : p.endsWith('overlay.js') ? (reads++, overlay)
          : mainRuntime.isRuntimeModule(p) ? mainRuntime.readRuntimeModule(p) : '',
        statSync: p => ({ mtimeMs: p.endsWith('overlay.js') ? mtime : (kernelPresent && String(p).endsWith('zusage.py') ? kernelStamp : 1) }),
        existsSync: p => (kernelPresent ? kernelPresent.some(n => String(p).endsWith(n)) : false),
        watch: () => ({ on() {}, close() {} }), writeFileSync() {},
      };
      if (name === 'child_process') return { spawn: spawnRecording, execFile() {} };
      if (name === 'electron') return { app, webContents: { getAllWebContents: () => windows }, ipcMain: new EventEmitter() };
      if (name === './plugin-updater.cjs') return { createUpdater: () => ({ status: () => ({}), tick: async () => {}, request: async () => {} }) };
      if (name === './main-supervisor.cjs') return mainRuntime.supervisor();   // 主进程代际监督核（真实模块，只依赖 node 内建）
      if (name === './account-core.cjs' || name === './account-quota.cjs') return require(path.join(__dirname, '..', name));   // 账号管家引擎（真实加载：顶层无 Electron 依赖、keychain 读取惰性）
      if (name === './account-remote.cjs') { remoteLoads++; return require(path.join(__dirname, '..', name)); }   // 远控桥懒加载计数（issue #638 主实例门）
      return require(name);
    },
  });
  vm.runInContext(source, sandbox);
  const evalCode = s => vm.runInContext(s, sandbox);
  const api = sandbox.module.exports.__zusageTest;
  const ps = () => api.statsState();   // 泵内状态（实现在 stats-pump 域）：经内核测试接缝读
  const runTimer = ms => { const entry = [...timers].find(([, t]) => t.ms === ms); assert.ok(entry, 'timer ' + ms); timers.delete(entry[0]); entry[1].fn(); };
  /* 常驻泵启动/重启也挂 15000ms 超时哨兵：取最新的那一个，正好是刚入队查询的守护计时器 */
  const runLastTimer = ms => {
    const entry = [...timers].filter(([, t]) => t.ms === ms).pop();
    assert.ok(entry, 'timer ' + ms);
    timers.delete(entry[0]);
    entry[1].fn();
  };
  const timersAt = ms => [...timers.values()].filter(t => t.ms === ms).length;
  return { timers, intervals, procs, windows, wc, app, injected, deliveries, queue, evalCode, runTimer, runLastTimer, timersAt, api, ps,
    setCfg: c => { cfg = c; evalCode('cfgCache = null'); },
    setOverlay: (s, m) => { overlay = s; mtime = m; }, reads: () => reads,
    setKernel: (files, stamp) => { kernelPresent = files; kernelStamp = stamp; },
    pycWarmAttempts: () => pycWarmAttempts,
    remoteLoads: () => remoteLoads,
    aclSpawns: () => aclSpawns.length,
    consoleErrors: () => consoleErrors,
    setDiagReply: (s) => { diagReply = s; },
    poll: () => intervals.find(t => t.ms === 1000).fn() };
}
/* v12 融合后收集链多一层 Promise.resolve().then（renderer 同步销毁防御），microtask 深度 +2；
 * 16 轮覆盖 maybeSpawn→wants 收集→runQuery→resident spawn 全链 */
async function flush() { for (let i = 0; i < 16; i++) await Promise.resolve(); }

/* 排在第一个启用账号管家的夹具之前：引擎模块级的「ACL 已设置」记账还没被别的用例占用，
 * 「非主实例零 ACL 子进程」才是可观测的（主实例对照必须真的发出这一次）。 */
test('a secondary instance never boots the account hub, while the same config boots it in the primary instance', async () => {
  const spawnsBefore = aclSpawns.length;
  const h = harness({ account_hub_enabled: true }, { primary: false }); await flush();
  const degrade = (x) => x.consoleErrors().filter((line) => line.includes("account hub disabled: secondary instance")).length;
  // 加载期的 ahApplyAutoRefresh() 在非主实例里按未启用返回：不建数据目录、不起 ACL 的 PowerShell
  assert.equal(h.aclSpawns(), spawnsBefore);
  assert.equal(h.evalCode('ahFrame().enabled'), false);
  assert.equal(await h.evalCode('ahRefresh()'), false);
  assert.equal(h.remoteLoads(), 0);
  assert.equal(await h.evalCode('globalThis.__zusageRemoteLogin()'), undefined);
  assert.equal(degrade(h), 1);   // 真降级留一行可排查的日志，多次检查不重复
  // 对照：同一份配置、只差单实例锁的主实例照常启用（夹具不定义 hasSingleInstanceLock = 宿主没暴露判据时按主实例放行）
  const p = harness({ account_hub_enabled: true }); await flush();
  assert.equal(p.evalCode('ahFrame().enabled'), true);
  // ACL 的 PowerShell 只在 Windows 上发（其它平台的数据目录靠 0700，没有子进程）：主实例对照按平台取期望
  assert.equal(p.aclSpawns() > spawnsBefore, process.platform === "win32");
  assert.equal(degrade(p), 0);
  // 收尾：停掉主实例加载期起的在途刷新链，否则它会在文件级 after 清理之后重建数据目录
  p.setCfg({}); p.evalCode('ahApplyAutoRefresh()'); await flush();
  // 开关没开时不算降级：非主实例也不留「因非主实例而关闭」的日志（远控桥的门同样先看开关）
  const d = harness({}, { primary: false }); await flush();
  assert.equal(await d.evalCode('globalThis.__zusageRemoteLogin()'), undefined);
  assert.equal(degrade(d), 0);
});

test('the remote login bridge stays off in a secondary instance', async () => {
  const h = harness({ account_hub_enabled: true }); await flush();
  h.app.hasSingleInstanceLock = () => false;
  assert.equal(await h.evalCode('globalThis.__zusageRemoteLogin()'), undefined);
  assert.equal(h.remoteLoads(), 0);   // 深链短命实例：连远控桥都不加载（issue #638）
  h.app.hasSingleInstanceLock = () => true;
  assert.equal(await h.evalCode('globalThis.__zusageRemoteLogin()'), undefined);   // 主实例：远控未启用，原样 fail-open
  assert.equal(h.remoteLoads(), 1);
  h.setCfg({}); h.evalCode('ahApplyAutoRefresh()'); await flush();   // 收尾在途刷新链（同上一条）
});

test('hotreload stats before reading and accepts source only after syntax validation', async () => {
  const h = harness(); await flush();
  const reads = h.reads(); h.evalCode('hotReloadIfChanged()'); assert.equal(h.reads(), reads);
  h.setOverlay('window.revision = ;', 2); h.evalCode('hotReloadIfChanged()');
  assert.equal(h.evalCode('overlayMtime'), 1);
  h.setOverlay('window.revision=2;', 2); h.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(h.evalCode('overlayMtime'), 2);
  const injection = h.injected.find(s => s.includes('window.revision=2;'));   // v0.4.6：注入尾部追加 //# sourceURL，不再以 overlay 源结尾
  assert.ok(injection.includes('__zusageDispose'));
  assert.ok(injection.indexOf('__zusageDispose') < injection.indexOf('window.revision=2'));
  /* v0.4.6：尾部 sourceURL 让 LoAF 明细能认出本插件；必须排在 overlay 源之后 */
  assert.ok(injection.includes('//# sourceURL=zusage-overlay.js'), '注入尾带 sourceURL');
  assert.ok(injection.indexOf('window.revision=2;') < injection.indexOf('//# sourceURL=zusage-overlay.js'), 'sourceURL 在 overlay 源之后');
});

test('resident child error and subsequent close settle once and back off only once', async () => {
  const h = harness(); await flush(); const p = h.procs[0];
  p.emit('error', new Error('ENOENT')); p.emit('close', 1);
  assert.equal(h.ps().busy, false); assert.equal(h.ps().pyFail, 1);
  assert.equal([...h.timers.values()].filter(t => t.ms === 1000).length, 1);
  assert.equal([...h.timers.values()].filter(t => t.ms === 15000).length, 0);
});

test('resident stdin error settles pending request without unhandled EPIPE', async () => {
  const h = harness(); await flush(); const p = h.procs[0];
  p.stdin.emit('error', new Error('EPIPE')); p.emit('close', 1);
  assert.equal(h.ps().busy, false); assert.equal(h.ps().pyFail, 1);
  assert.equal([...h.timers.values()].filter(t => t.ms === 15000).length, 0);
});

test('resident timeout cannot later release a newer query or deliver stale output', async () => {
  const h = harness(); await flush(); const old = h.procs[0];
  h.runTimer(15000); assert.equal(h.ps().busy, false); h.runTimer(0);
  h.evalCode('runQuery({ sids: ["sid_next"], scopes: [] })'); const current = h.procs[1];
  old.emit('close', 0); old.stdout.emit('data', '{"recent":[]}\n');
  assert.equal(h.ps().busy, true); assert.equal(h.ps().pyRes.proc === current, true);
  current.stdout.emit('data', '{"recent":[]}\n'); assert.equal(h.ps().busy, false);
});

test('hidden-idle/config-off/no-window/quit stop resident and never schedule unconditional restarts', async () => {
  for (const mode of ['idle', 'config', 'window', 'quit', 'armed-quit']) {
    const h = harness(); await flush(); const p = h.procs[0];
    p.stdout.emit('data', '{"recent":[]}\n');
    if (mode === 'idle') {
      h.evalCode('windowActivity = () => "hidden"');
      h.api.hotTickBody();
      h.runTimer(h.ps().residentIdleMs);
    }
    if (mode === 'config') { h.setCfg({ resident: false, hot_reload: false }); h.intervals.find(t => t.ms === 5000).fn(); }
    if (mode === 'window') { h.windows.length = 0; h.wc.emit('destroyed'); assert.equal(h.ps().lastStamp, 0); }
    if (mode === 'quit' || mode === 'armed-quit') {
      // pending zip 60s 兜底轮询必须随退出注销；quota 段另有恒在的 60s
      // 兜底（dispose 由模块内部处理），只能按数量差断言。pending zip 轮询仅 darwin
      // 注册（pending_zip_patch 是 macOS 自愈链）：win32 上没有可注销项，数量不变。
      const before = h.intervals.filter(t => t.ms === 60000).length;
      if (mode === 'quit') h.app.emit('before-quit');   // 普通退出：第一拍 before-quit 就停常驻、注销轮询
      else {
        // 账号切换已进入退出确认：第一拍 before-quit 可能被宿主取消，清理延后到最终 quit
        h.evalCode('ahPendingSwitch = { armed: true, unwatch: [], timers: [] };');
        h.app.emit('before-quit');
        assert.equal(h.intervals.filter(t => t.ms === 60000).length, before, 'armed switch defers cleanup');
        assert.equal(h.evalCode('shuttingDown'), false);
        h.app.emit('quit', {}, 0);
        assert.equal(h.evalCode('ahPendingSwitch'), null);
      }
      assert.equal(h.intervals.filter(t => t.ms === 60000).length,
        process.platform === 'darwin' ? before - 1 : before, mode);
    }
    p.emit('close', 0);
    /* 退出两种模式：常驻泵整域随监督核释放，泵内状态不再可读（内核转发一律回 undefined）——断言域已不在用；
     * 其余模式域仍在用，断言常驻槽已清。kill 恰好一次说明停泵走的是 stopResident（先清槽再 kill）。 */
    if (mode === 'quit' || mode === 'armed-quit') assert.equal(h.evalCode('mainRuntime.ready("stats-pump")'), false, mode);
    else assert.equal(h.ps().pyRes, null, mode);
    assert.equal(p.kills, 1, mode);
    assert.equal([...h.timers.values()].filter(t => t.ms === 0).length, 0, mode);
  }
});

test('one-shot error/close and timeout share single settlement, preserving remote polling', async () => {
  const h = harness(); await flush(); h.evalCode('stopResident()'); h.setCfg({ resident: false });
  h.api.statsSet({ lastHadRemote: true }); h.evalCode('runQuery({ sids: ["remote_sid"], scopes: [] })'); const p = h.procs.at(-1);
  assert.equal(p.request, undefined);
  p.emit('error', new Error('ENOENT')); h.api.statsSet({ busy: true }); p.emit('close', 1);
  assert.equal(h.ps().busy, true);
  assert.equal([...h.timers.values()].filter(t => t.ms === 3000).length, 1);
  h.api.statsSet({ busy: false }); h.evalCode('runQuery({ sids: ["remote_sid"], scopes: [] })'); h.runTimer(15000);
  assert.equal(h.ps().busy, false);
});

test('page wants reads are serialized and successful reads clear their timeout', async () => {
  const h = harness(); h.evalCode('maybeSpawn(); maybeSpawn()'); await flush();
  assert.equal(h.injected.filter(s => s.includes('var a=window.__zusageWantSids')).length, 1);
  assert.equal([...h.timers.values()].filter(t => t.ms === 1000).length, 0);
});

test('resident synchronous and callback stdin failures release busy immediately', async () => {
  for (const mode of ['writeError', 'callbackError']) {
    const h = harness(); await flush(); const p = h.procs[0];
    p.stdout.emit('data', '{"recent":[]}\n');
    p[mode] = new Error('EPIPE'); h.evalCode('runQuery({ sids: ["next_sid"], scopes: [] })');
    assert.equal(h.ps().busy, false);
    p.emit('close', 1); assert.equal(h.ps().pyFail, 1);
    assert.equal([...h.timers.values()].filter(t => t.ms === 15000).length, 0);
  }
});

test('three early resident failures fall back to one-shot without another resident', async () => {
  const h = harness(); await flush();
  for (let i = 0; i < 3; i++) {
    const p = h.procs.at(-1); p.emit('error', new Error('ENOENT')); p.emit('close', 1);
    if (i < 2) h.runTimer(i === 0 ? 1000 : 2000);
  }
  assert.equal(h.ps().pyFail, 3);
  h.evalCode('runQuery({ sids: ["fallback_sid"], scopes: [] })');
  assert.equal(h.procs.length, 4); assert.equal(h.procs[3].request, undefined);
  h.procs[3].emit('close', 0); assert.equal(h.ps().busy, false);
});

/* v75：确定性历史行的数据库富文本 —— overlay 每 2s 把 {action:'turn-text'} 推进页面
 * 队列，pollPluginRequests 每秒取走并按 session 跑一次 token_rate.py --current（纯文本
 * 模式）；不带显式 turn-id——数据库 turn_id（turn_<uuid>）和渲染器投影的 turnId/
 * productTurnId（msg_<uuid>）是两套互不相通的标识，前端查不到后者对应的数据库主键，
 * 只能复用 Hook 原本依赖的「按 session 记录的提问时刻」推断路径。结果（含空串）一律
 * 按 sid 回推请求它的那个渲染进程；不走常驻泵的 stdin 行协议。 */
test('turn-text request runs a one-shot token_rate --current query by session', async () => {
  const h = harness(); await flush();
  const before = h.procs.length;
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  assert.equal(h.procs.length, before + 1);              // 旁路一次性 spawn，不占用常驻泵
  const p = h.procs.at(-1);
  assert.equal(p.request, undefined);                    // 未写常驻 stdin
  assert.equal(p.bin, process.platform === 'win32' ? 'python' : 'python3');   // 缺省按平台
  assert.equal(p.args[0], path.join(FIXTURE, 'token_rate.py'));
  assert.equal(p.args.slice(1).join(' '), '--turn --current --session sid_a');   // 纯文本模式，不带 --json/--turn-id
  const before15 = h.timersAt(15000);
  p.stdout.emit('data', Buffer.from('⚡ 82.6 token/s(本轮) · 首字 1.4s\n'));   // 真实 stdout 恒发 Buffer
  p.emit('close', 0); await flush();
  assert.equal(h.deliveries.length, 1);
  assert.ok(h.deliveries[0].includes(JSON.stringify('sid_a')));
  assert.ok(h.deliveries[0].includes(JSON.stringify('⚡ 82.6 token/s(本轮) · 首字 1.4s')));   // trim 掉尾换行
  assert.ok(h.timersAt(15000) <= before15);   // 不再往计时器表里堆积（自己的哨兵已清）
});

/* v85：渲染端万/亿开关随 turn-text 请求转达——Python 缺省万/亿（与产品默认一致，旧渲染端不带 cn
 * 也如此），只有显式 cn === 0 才传 --no-cn-units；其它形状一律按缺省处理 */
test('turn-text request passes --no-cn-units only when cn === 0', async () => {
  const h = harness(); await flush();
  h.queue.push({ action: 'turn-text', sid: 'sid_a', cn: 0 });
  h.poll(); await flush();
  assert.equal(h.procs.at(-1).args.slice(1).join(' '), '--turn --current --session sid_a --no-cn-units');
  for (const cn of [1, false, '0', undefined]) {
    h.queue.push({ action: 'turn-text', sid: 'sid_a', cn });
    h.poll(); await flush();
    assert.equal(h.procs.at(-1).args.slice(1).join(' '), '--turn --current --session sid_a');
  }
});

/* v376：渲染端预估费用开关随 turn-text 请求转达——缺省（旧渲染端不带 cost）与产品默认一致，
 * 只有显式 cost === 0 才传 --no-cost；其它形状一律按缺省（带费用）。 */
test('turn-text passes --no-cost only when cost === 0', async () => {
  const h = harness(); await flush();
  h.queue.push({ action: 'turn-text', sid: 'sid_a', cost: 0 });
  h.poll(); await flush();
  assert.equal(h.procs.at(-1).args.slice(1).join(' '), '--turn --current --session sid_a --no-cost');
  for (const cost of [1, false, '0', undefined]) {
    h.queue.push({ action: 'turn-text', sid: 'sid_a', cost });
    h.poll(); await flush();
    assert.equal(h.procs.at(-1).args.slice(1).join(' '), '--turn --current --session sid_a');
  }
});

test('turn-text echoes only a valid unit epoch on success and timeout', async () => {
  const h = harness(); await flush();
  for (const [epoch, expected] of [['42:3', '"42:3"'], [undefined, 'null'], ['1:2);evil()', 'null'], ['1'.repeat(16) + ':0', 'null'], [42, 'null']]) {
    h.queue.push({ action: 'turn-text', sid: 'sid_a', unitEpoch: epoch });
    h.poll(); await flush();
    const p = h.procs.at(-1);
    p.stdout.emit('data', Buffer.from('ok'));
    p.emit('close', 0); await flush();
    assert.ok(h.deliveries.at(-1).endsWith(',"ok",' + expected + ',null)'));   // v343：第 4 参=原因标签，成功交付为 null
  }
  h.queue.push({ action: 'turn-text', sid: 'sid_a', unitEpoch: '42:4' });
  h.poll(); await flush();
  h.runLastTimer(15000); await flush();
  assert.ok(h.deliveries.at(-1).endsWith(',"","42:4","timeout")'));
});

/* v343（issue #321）：空交付带原因标签——渲染端据此把「占位行每轮常驻」的失败层细分进
 * diag（spawn=解释器拉不起、timeout=15s 超时、pyerr=Python 非零退出、empty=exit 0 空输出
 * 即「库没追上」）；非空交付恒 null，旧渲染端忽略第 4 参 */
test('turn-text empty deliveries carry a reason tag for the renderer diag', async () => {
  const h = harness(); await flush();
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  h.procs.at(-1).emit('close', 1); await flush();   // Python 非零退出
  assert.ok(h.deliveries.at(-1).endsWith(',"pyerr")'));
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  h.procs.at(-1).emit('close', null); await flush();   // 信号杀死（外部 kill/OOM，code=null）空输出也归 pyerr，不误当「库没追上」
  assert.ok(h.deliveries.at(-1).endsWith(',"pyerr")'));
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  h.procs.at(-1).emit('close', 0); await flush();   // exit 0 空输出 = 库没追上
  assert.ok(h.deliveries.at(-1).endsWith(',"empty")'));
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  h.procs.at(-1).emit('error', new Error('spawn python ENOENT')); await flush();   // 解释器拉不起
  assert.ok(h.deliveries.at(-1).endsWith(',"spawn")'));
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  h.runLastTimer(15000); await flush();             // 15s 超时
  assert.ok(h.deliveries.at(-1).endsWith(',"timeout")'));
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  h.procs.at(-1).stdout.emit('data', Buffer.from('⚡ ok'));
  h.procs.at(-1).emit('close', 0); await flush();   // 成功：reason 恒 null，渲染端按非空文本记 ok
  assert.ok(h.deliveries.at(-1).endsWith(',"⚡ ok",null,null)'));
});

test('turn-text passes force KMB only for explicit true, independently of cn', async () => {
  const h = harness(); await flush();
  for (const cn of [0, 1, undefined]) {
    h.queue.push({ action: 'turn-text', sid: 'sid_a', cn, forceKmb: true });
    h.poll(); await flush();
    assert.deepEqual([...h.procs.at(-1).args.slice(1)], ['--turn', '--current', '--session', 'sid_a', ...(cn === 0 ? ['--no-cn-units'] : []), '--force-kmb']);
  }
  for (const forceKmb of [false, 1, 'true', undefined]) {
    h.queue.push({ action: 'turn-text', sid: 'sid_a', forceKmb });
    h.poll(); await flush();
    assert.equal(h.procs.at(-1).args.includes('--force-kmb'), false);
  }
});

/* 缺省/空值归一：Windows 无 python3、macOS/Linux 未必有 python；三个 spawn 点都直接读
 * python_path，空字符串也必须回落到平台默认，显式配置仍优先 */
test('python_path default and empty value normalize to the platform interpreter', async () => {
  const platformPy = process.platform === 'win32' ? 'python' : 'python3';
  const h = harness(); await flush();
  assert.equal(h.procs[0].bin, platformPy);              // 常驻泵缺省解释器
  h.queue.push({ action: 'turn-text', sid: 'sid_a' }); h.poll(); await flush();
  assert.equal(h.procs.at(-1).bin, platformPy);          // config.json 缺 python_path
  h.setCfg({ python_path: '' });
  h.queue.push({ action: 'turn-text', sid: 'sid_a' }); h.poll(); await flush();
  assert.equal(h.procs.at(-1).bin, platformPy);          // 显式空值不会被 spawn 成空命令
  h.setCfg({ python_path: '/opt/custom/python' });
  h.queue.push({ action: 'turn-text', sid: 'sid_a' }); h.poll(); await flush();
  assert.equal(h.procs.at(-1).bin, '/opt/custom/python');   // 显式配置优先
});

test('turn-text request with a suspicious sid never spawns', async () => {
  const h = harness(); await flush();
  const before = h.procs.length;
  h.queue.push({ action: 'turn-text', sid: 'sid_a; rm -rf /' });
  h.queue.push({ action: 'turn-text', sid: 'bad id!(1)' });
  h.queue.push({ action: 'turn-text' });                 // 缺 sid：非字符串
  h.poll(); await flush();
  assert.equal(h.procs.length, before);   // 校验失败一律不 spawn，也不抛错
  assert.equal(h.deliveries.length, 0);
});

test('turn-text timeout kills the child and reports an empty result so the page can retry', async () => {
  const h = harness(); await flush();
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  const p = h.procs.at(-1);
  h.runLastTimer(15000);                  // 本轮查询自己的守护计时器：15s 未结算 → 杀进程 + 回推空串
  assert.equal(p.kills, 1);
  await flush();
  assert.equal(h.deliveries.length, 1);
  assert.ok(h.deliveries[0].includes(JSON.stringify('')));
  p.emit('close', 0); p.stdout.emit('data', 'late\n'); await flush();
  assert.equal(h.deliveries.length, 1);   // 超时后迟到的 close 不再二次结算
});

test('turn-text child error settles once with an empty result', async () => {
  const h = harness(); await flush();
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  const p = h.procs.at(-1);
  const before15 = h.timersAt(15000);
  p.emit('error', new Error('ENOENT')); p.emit('close', 1); await flush();
  assert.equal(h.deliveries.length, 1);
  assert.ok(h.deliveries[0].includes(JSON.stringify('')));
  assert.ok(h.timersAt(15000) <= before15);
  p.emit('close', 1); await flush();
  assert.equal(h.deliveries.length, 1);   // error 之后 close 不再结算
});

/* 2026-10-24 夜间扫描回归：turn-text 子进程输出按 Buffer 收集、close 时统一解码，
 * 多字节字符跨 data chunk 边界不再变成替换符（曾逐 chunk 隐式 toString 截断）。 */
test('turn-text multibyte output split across stdout chunks is decoded intact', async () => {
  const h = harness(); await flush();
  h.queue.push({ action: 'turn-text', sid: 'sid_a' });
  h.poll(); await flush();
  const p = h.procs.at(-1);
  const text = '⚡ 输出 1.2万 token / 生成 3.5s';
  const buf = Buffer.from(text);
  const cut = Buffer.byteLength('⚡ ') + 1;   // 切在「输」这个多字节字符的中间
  p.stdout.emit('data', buf.subarray(0, cut));
  p.stdout.emit('data', buf.subarray(cut));
  p.emit('close', 0); await flush();
  assert.equal(h.deliveries.length, 1);
  assert.ok(h.deliveries[0].includes(JSON.stringify(text)), 'decoded: ' + h.deliveries[0]);
});

/* v13（上游 xhwxt PR #26 同源问题）：dom-ready 即注入 + 注入完成后补推最近成功快照。
 * maybeSpawn 的去重在 wants/db mtime 均未变化时直接短路——新窗口/整页重载后若无新写入
 * 就没有下一次推送，条只能停在零值；注入成功后必须立刻喂上一帧 lastGoodPayload。
 * 无快照时（首启）不得推空数据，等启动查询接管。 */
/* v14 收编回归 → F-01 规则 26诊断落盘门控：缺省由开改关。
 * 首个推送帧（pushCount === 1）恒收集——install_monitor.py 只靠 diag-<n>.json 的更新时间确认注入
 * 链路已加载；此后仅 config.diag === true 时按原节奏（每 15 次拉取）收集，缺省 / false / 非布尔
 * 一律不再执行那次 executeJavaScript。首帧渲染端尚无 __zusageDiag 时沿原节奏续探到首次成功落盘
 * （否则 monitor 永远等不到注入证据）；injectOverlay 成功后若首份 diag 仍未落盘，立即补探一次
 * （首帧可能早于注入，而空闲会话的下一帧要等到第 16 次推送）。完整矩阵见
 * tests/inject-speed-dedup.test.cjs。 */
test('diag collection: first frame always, afterwards only while the boot diag is missing', async () => {
  const reads = h => h.injected.filter(s => s.includes('window.__zusageDiag')).length;
  for (const cfg of [{}, { diag: false }, { diag: 1 }, { diag: 'true' }]) {
    /* 建 harness 时注入即完成：首份 diag 未落盘 → 立即补探一次（此刻读回 null，不写） */
    const boot = harness(cfg); await flush();
    assert.equal(reads(boot), 1, 'a finished injection probes the still-missing boot diag at once: ' + JSON.stringify(cfg));
    /* 首帧即写成交付（渲染端已有 __zusageDiag）：此后 diag !== true 不再收集 */
    boot.setDiagReply('{"mount":{}}');
    boot.evalCode('handlePayload({ recent: [] })'); await flush();   // 读回经 promise 落账：先让首帧写成交付
    for (let i = 0; i < 29; i++) boot.evalCode('handlePayload({ recent: [] })');
    assert.equal(reads(boot), 2, 'first frame always collects; diag !== true collects nothing more: ' + JSON.stringify(cfg));
    /* 渲染端一直没有 __zusageDiag（读回 null = 注入失败或被拦）：沿每 15 次续探到首次成功落盘 */
    const pending = harness(cfg); await flush();
    pending.evalCode('handlePayload({ recent: [] })');
    for (let i = 0; i < 14; i++) pending.evalCode('handlePayload({ recent: [] })');
    assert.equal(reads(pending), 2, 'frames 2..15 never collect (injection probe + first frame only): ' + JSON.stringify(cfg));
    pending.setDiagReply('{"mount":{}}');
    pending.evalCode('handlePayload({ recent: [] })'); await flush();   // 第 16 帧：续探并写成交付
    for (let i = 0; i < 15; i++) pending.evalCode('handlePayload({ recent: [] })');
    assert.equal(reads(pending), 3, 'boot diag delivered on the 16th frame; no further collection while diag !== true: ' + JSON.stringify(cfg));
  }
  const on = harness({ diag: true }); await flush();
  on.setDiagReply('{"mount":{}}');
  on.evalCode('handlePayload({ recent: [] })'); await flush();
  for (let i = 0; i < 14; i++) on.evalCode('handlePayload({ recent: [] })');
  assert.equal(reads(on), 2, 'diag:true keeps the 15-frame cadence (injection probe + first frame, no extra reads)');
  on.evalCode('handlePayload({ recent: [] })');
  assert.equal(reads(on), 3, 'diag:true collects again on the 16th frame');
  on.evalCode('handlePayload({ recent: [] })');
  for (let i = 0; i < 13; i++) on.evalCode('handlePayload({ recent: [] })');
  assert.equal(reads(on), 3, 'diag:true: frames 17..30 collect nothing');
  on.evalCode('handlePayload({ recent: [] })');
  assert.equal(reads(on), 4, 'diag:true collects again on the 31st frame');
});

/* v14 收编回归：热更新检查心跳缺省降频到 5s，显式 hot_reload: true 保持开发档 2s；
 * false 的禁用语义仍在每次 tick 内现读（上方 config-off 用例）。 */
test('hot tick interval defaults to 5s; explicit hot_reload keeps the 2s dev cadence', async () => {
  const h = harness(); await flush();
  assert.ok(h.intervals.find(t => t.ms === 5000), 'default hot tick is 5000ms');
  assert.equal(h.intervals.filter(t => t.ms === 2000).length, 0, 'no 2s tick unless explicitly requested');
  const dev = harness({ hot_reload: true }); await flush();
  assert.ok(dev.intervals.find(t => t.ms === 2000), 'hot_reload:true registers the 2s dev tick');
});

/* 有可见窗口时不再按 120s 空闲杀进程；全部隐藏仍有有界回收，末窗沿用原有即时清理。 */
test('first main window warm-starts resident python; visible stays resident and hidden idle reclaims it', async () => {
  const h = harness();
  assert.equal(h.procs.length, 1, 'warm-up spawns the resident at module load (hook path)');
  assert.equal(h.ps().busy, false, 'warm-up does not occupy the query slot');
  assert.equal(h.ps().timers.idle, 0, 'visible window has no idle-kill slot');
  h.evalCode('windowActivity = () => "hidden"');
  h.api.hotTickBody();
  h.runTimer(h.ps().residentIdleMs);
  assert.equal(h.ps().pyRes, null);
  assert.equal(h.procs[0].kills, 1, 'warm-up resident reclaimed by the 120s idle guard');
});

/* ---------- 快照按修订下发：since 附着 / 回填 / 降级 / 新旧组合 ---------- */

/* pushOnce 注入串里的 __zusageUpdate(...) 载荷（mine/scope_bindings/remote_evidence 合并后） */
const pushedFrames = (h) => h.injected
  .filter((s) => s.includes('window.__zusageUpdate('))
  .map((s) => JSON.parse(s.slice(s.indexOf('window.__zusageUpdate(') + 'window.__zusageUpdate('.length, -1)));

const FULL_FRAME = () => ({
  recent: [],
  speed_history: { turns: ['t1'], pids: [], sids: [], snames: [], mkeys: [], mnames: [], source: 'x', truncated: false },
  speed_history_rev: 'R1',
  speed_days: { days: [1], mkeys: [], mnames: [], start: 0, source: 'x', v: 1, truncated: 0 },
  speed_days_rev: 'D1',
  all_projects: { projects: {}, totals: {} },
  all_projects_rev: 'A1',
});
/* 修订未变帧：三个块体省略、只留 _rev（新 zusage.py 对 since 命中帧的输出形状） */
const OMITTED_FRAME = () => ({ recent: [], speed_history_rev: 'R1', speed_days_rev: 'D1', all_projects_rev: 'A1' });
const REQ = 'runQuery({ sids: ["s1"], scopes: [] })';
/* maybeSpawn 在模块加载即跑一次（inject-main 尾部「启动先拉一次」）：先结算这笔幽灵查询
 * 并清掉它触发的推送，后续用例的「发起 runQuery → 喂一行应答」才一一对应。 */
const drainBootQuery = (h) => { h.procs[0].stdout.emit('data', '{"recent":[]}\n'); h.injected.length = 0; };

test('snapshot since: omitted blocks are refilled and the pushed frame equals a full frame', async () => {
  const h = harness(); await flush(); drainBootQuery(h);
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', JSON.stringify(FULL_FRAME()) + '\n');
  h.evalCode(REQ);   // 同一请求集合的第二帧：请求行必须带 since
  const sent = JSON.parse(h.procs[0].request);
  assert.deepEqual(sent.since, { speed_history: 'R1', all_projects: 'A1', speed_days: 'D1' });
  h.procs[0].stdout.emit('data', JSON.stringify(OMITTED_FRAME()) + '\n');
  // 对照组：同一第二帧按全量喂（旧 Python 行为），推给渲染端的结果必须与回填路径一致
  const h2 = harness(); await flush(); drainBootQuery(h2);
  h2.evalCode(REQ);
  h2.procs[0].stdout.emit('data', JSON.stringify(FULL_FRAME()) + '\n');
  h2.evalCode(REQ);
  h2.procs[0].stdout.emit('data', JSON.stringify(FULL_FRAME()) + '\n');
  const [firstFull, refilled] = pushedFrames(h);
  const [, fullAgain] = pushedFrames(h2);
  assert.deepEqual(firstFull.speed_history, FULL_FRAME().speed_history, '首帧全量上帧');
  assert.deepEqual(refilled, fullAgain, '回填后的推送帧与全量帧深度相等（规则 27 已把未变 rev 折成 _ref）');
  // 回填只发生在推送前：lastGoodPayload 存的也是完整帧（need-full-snapshot 补推不缺块）。
  // vm 夹具返回的是另一重对象，JSON 往返归一到测试侧再比。
  const last = JSON.parse(JSON.stringify(h.ps().lastGoodPayload));
  assert.deepEqual(last.speed_history, FULL_FRAME().speed_history);
  assert.equal(last.speed_history_rev, 'R1');
});

test('snapshot since: changed revision sends the full body and updates the cached rev', async () => {
  const h = harness(); await flush(); drainBootQuery(h);
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', JSON.stringify(FULL_FRAME()) + '\n');
  const changed = FULL_FRAME();
  changed.speed_history = { ...changed.speed_history, turns: ['t2'] };
  changed.speed_history_rev = 'R2';
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', JSON.stringify(changed) + '\n');
  h.evalCode(REQ);
  const sent = JSON.parse(h.procs[0].request);
  assert.equal(sent.since.speed_history, 'R2', '下一帧 since 携带新 rev');
  assert.equal(sent.since.all_projects, 'A1');
  const [, pushedChanged] = pushedFrames(h);
  assert.deepEqual(pushedChanged.speed_history, changed.speed_history, '修订变化帧全量上帧');
});

test('snapshot since: degraded frame (body and rev both absent) is not refilled and drops out of since', async () => {
  const h = harness(); await flush(); drainBootQuery(h);
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', JSON.stringify(FULL_FRAME()) + '\n');
  // 降级帧：三个字段整键缺席（查询失败/缺列语义），不得拿旧缓存冒充
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', '{"recent":[]}\n');
  const [, degraded] = pushedFrames(h);
  assert.equal(degraded.speed_history, undefined, '降级字段不回填');
  assert.equal(degraded.speed_history_rev, undefined);
  h.evalCode(REQ);
  assert.equal(h.procs[0].request, '{"sids":["s1"],"scopes":[]}\n', '降级后整帧不再附 since');
  h.procs[0].stdout.emit('data', JSON.stringify(FULL_FRAME()) + '\n');   // 先结算上一问并重建缓存
  // 部分降级：speed_history 缺席、另两块 rev 未变——健康的块照常回填
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', '{"recent":[],"speed_days_rev":"D1","all_projects_rev":"A1"}\n');
  const [, , , partial] = pushedFrames(h);
  assert.equal(partial.speed_history, undefined);
  // 未降级块照常回填：填充后规则 27 把未变 rev 折成 _ref——这个 _ref 本身就是「发生过回填」
  // 的证据（省略帧里没有块体，不经回填不可能出现在推送里）。
  assert.deepEqual(partial.speed_days, { _ref: 'unchanged', rev: 'D1' });
  assert.deepEqual(partial.all_projects, { _ref: 'unchanged', rev: 'A1' });
  h.evalCode(REQ);
  const sent = JSON.parse(h.procs[0].request);
  assert.equal(sent.since.speed_history, undefined, '降级字段退出 since');
  assert.equal(sent.since.speed_days, 'D1');
});

test('snapshot since: old python (no rev fields) keeps request lines byte-identical and never fills', async () => {
  const h = harness(); await flush(); drainBootQuery(h);
  const oldFrame = { recent: [], speed_history: { turns: ['t1'] } };
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', JSON.stringify(oldFrame) + '\n');
  h.evalCode(REQ);
  assert.equal(h.procs[0].request, '{"sids":["s1"],"scopes":[]}\n', '无 rev 可缓存时不附 since（旧 Python）');
  h.procs[0].stdout.emit('data', JSON.stringify(oldFrame) + '\n');
  const [first, second] = pushedFrames(h);
  // remote_evidence：启动首拉（模块加载的 maybeSpawn）已按「无远端证据」落为 false
  assert.deepEqual(first, { ...oldFrame, scope_bindings: {}, remote_evidence: false });
  assert.deepEqual(second, first, '旧 Python 帧原样透传，无回填改写');
  assert.equal(h.ps().revCache, null);
});

test('snapshot since: changed request set does not reuse the cache', async () => {
  const h = harness(); await flush(); drainBootQuery(h);
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', JSON.stringify(FULL_FRAME()) + '\n');
  h.evalCode('runQuery({ sids: ["s2"], scopes: [] })');
  assert.equal(h.procs[0].request, '{"sids":["s2"],"scopes":[]}\n', '请求集合变化不附 since、不拼旧缓存');
});

test('snapshot since: an omitted block whose rev differs from the cache is not refilled (defense) and drops out of since', async () => {
  const h = harness(); await flush(); drainBootQuery(h);
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', JSON.stringify(FULL_FRAME()) + '\n');
  /* 防御帧：块体省略但 rev 与缓存不一致（协议上不该出现；出现时不得拿旧缓存冒充新值） */
  h.evalCode(REQ);
  h.procs[0].stdout.emit('data', JSON.stringify({ recent: [], speed_history_rev: 'R9', speed_days_rev: 'D1', all_projects_rev: 'A1' }) + '\n');
  const [, pushed] = pushedFrames(h);
  assert.equal(pushed.speed_history, undefined, 'rev 不一致的省略块不回填');
  // rev 一致的块照常回填：填充后规则 27 把未变 rev 折成 _ref——这个 _ref 本身就是「发生过回填」的证据
  assert.deepEqual(pushed.speed_days, { _ref: 'unchanged', rev: 'D1' }, 'rev 一致的块照常回填');
  const cache = JSON.parse(JSON.stringify(h.ps().revCache));
  assert.equal(cache.blocks.speed_history, undefined, 'rev 不一致的块本轮不进缓存');
  assert.equal(cache.blocks.speed_days.rev, 'D1');
  h.evalCode(REQ);
  const sent = JSON.parse(h.procs[0].request);
  assert.equal(sent.since.speed_history, undefined, '下一帧不带该块的 since → 常驻进程重发全量自愈');
  assert.equal(sent.since.speed_days, 'D1');
});

test('dom-ready injects the overlay and warm-pushes last snapshot after injection', async () => {
  const h = harness(); await flush();
  h.injected.length = 0;
  h.wc.emit('dom-ready'); await flush();
  assert.ok(h.injected.some(s => s.includes('window.revision=1;')), 'overlay injected on dom-ready');
  assert.ok(h.injected.some(s => s.includes('__zusagePluginUpdate')), 'plugin state still pushed');
  assert.ok(!h.injected.some(s => s.includes('__zusageUpdate(')), 'no snapshot cached yet: no data push');
  h.evalCode('handlePayload({ recent: [{ sid: "warm_sid", total: 9 }] })'); await flush();
  h.injected.length = 0;
  h.wc.emit('did-finish-load'); await flush();   // 旧兜底事件路径同样补推
  const warm = h.injected.find(s => s.includes('__zusageUpdate('));
  assert.ok(warm && warm.includes('warm_sid'), 'warm-push after re-injection carries last payload');
});

/* ---------- issue #926 T2：常驻进程启动前补字节码缓存 ----------
 * 预热进程与查询进程靠 argv 区分（-c + py_compile；查询进程是 -m zusage serve|json），不写 stdin。
 * 夹具缺省「内核文件一个都不在」，既有 spawn 计数断言不受影响；这里的用例显式让文件在场。
 * 这里只验调用形状（解释器、参数、目标、工作目录、去重、失败处理）；编译代码本身由
 * tests/test_pyc_warm_code.py 取出来真跑验证，不拿源码子串冒充行为。 */
const pycWarmProcs = (h) => h.procs.filter((p) => Array.isArray(p.args) && p.args.includes('-c')
  && String(p.args[p.args.indexOf('-c') + 1]).includes('py_compile'));
const residentProcs = (h) => h.procs.filter((p) => Array.isArray(p.args) && p.args.includes('serve'));

test('resident start warms the bytecode cache once, compiling only the kernel files that exist', async () => {
  const h = harness({}, { kernelFiles: ['zusage.py', 'token_pricing.py', 'usage_stats.py'], kernelMtime: 7 });
  await flush();
  const warm = pycWarmProcs(h);
  assert.equal(warm.length, 1, '首次启动触发一次预热');
  const args = warm[0].args, i = args.indexOf('-c');
  assert.equal(args[i - 1], '-B', '-B 照旧带');
  assert.equal(warm[0].opts && warm[0].opts.cwd, FIXTURE, '工作目录与常驻进程一致：内核所在目录');
  assert.equal(warm[0].opts && warm[0].opts.windowsHide, true, '不弹控制台窗口');
  assert.ok(args[i + 1].length > 0, '-c 后面跟着要执行的代码');
  assert.deepEqual([...args.slice(i + 2)], ['zusage.py', 'token_pricing.py', 'usage_stats.py'].map((n) => path.join(FIXTURE, n)),   // 域代码在沙箱 realm 里建数组：展开成本 realm 再比
    '传绝对路径，不存在的 wb_usage.py 跳过');
  assert.equal(warm[0].request, undefined, '预热进程不是查询进程：不写 stdin');
  assert.equal(residentProcs(h).length, 1, '预热不挡常驻进程启动');
});

test('an unchanged kernel mtime never warms twice; a new mtime warms again', async () => {
  const h = harness({}, { kernelFiles: ['zusage.py'], kernelMtime: 7 });
  await flush();
  assert.equal(pycWarmProcs(h).length, 1);
  residentProcs(h).at(-1).emit('close', 1);   // 非有意退出：按退避排重启
  h.runTimer(1000);
  assert.equal(pycWarmProcs(h).length, 1, '同一 mtime 不再预热');
  h.setKernel(['zusage.py'], 9);
  residentProcs(h).at(-1).emit('close', 1);
  h.runTimer(2000);
  assert.equal(pycWarmProcs(h).length, 2, 'mtime 变了再预热一次');
});

test('a kernel whose mtime went backwards warms again (rolling back to an older build)', async () => {
  const h = harness({}, { kernelFiles: ['zusage.py'], kernelMtime: 9 });
  await flush();
  h.setKernel(['zusage.py'], 5);   // 换回了 mtime 更早的版本：对这一代来说仍是没见过的内核文件
  residentProcs(h).at(-1).emit('close', 1);
  h.runTimer(1000);
  assert.equal(pycWarmProcs(h).length, 2, 'mtime 变小也要重新预热');
});

test('a warm-up process that cannot even be spawned is attempted once and logged once', async () => {
  const h = harness({}, { kernelFiles: ['zusage.py'], kernelMtime: 7, pycSpawnThrows: true });
  await flush();
  const failed = () => h.consoleErrors().filter((l) => l.includes('pyc warm spawn failed')).length;
  assert.equal(residentProcs(h).length, 1, '预热起不来不挡常驻进程');
  assert.deepEqual([h.pycWarmAttempts(), failed()], [1, 1], '试一次、记一行');
  residentProcs(h).at(-1).emit('close', 1);
  h.runTimer(1000);
  assert.deepEqual([h.pycWarmAttempts(), failed()], [1, 1], '同一 mtime 不再重试、不再记日志');
});

test('a failing bytecode warm-up logs once and leaves resident queries working', async () => {
  const h = harness({}, { kernelFiles: ['zusage.py'], kernelMtime: 7 });
  await flush();
  const warm = pycWarmProcs(h)[0], resident = residentProcs(h).at(-1);
  warm.stderr.emit('data', 'PermissionError: [Errno 13] Permission denied');
  warm.emit('error', new Error('EACCES'));
  warm.emit('close', 1);
  assert.equal(h.consoleErrors().filter((l) => l.includes('pyc warm')).length, 1, '失败只记一行');
  resident.stdout.emit('data', '{"recent":[]}\n');   // 先结算启动时的幽灵查询
  h.evalCode('runQuery({ sids: ["warm_sid"], scopes: [] })');
  assert.equal(h.ps().busy, true, '查询照常受理');
  resident.stdout.emit('data', '{"recent":[]}\n');
  assert.equal(h.ps().busy, false, '查询照常返回');
});

test('an installed warm-up seam takes over with the same targets and spawns nothing', async () => {
  const seen = [];
  const h = harness({}, { kernelFiles: ['zusage.py', 'usage_stats.py'], kernelMtime: 7,
    pycWarm: (info) => seen.push(JSON.parse(JSON.stringify({ dir: info.dir, targets: info.targets, mtime: info.mtime, exe: info.pa.exe }))) });
  await flush();
  assert.equal(pycWarmProcs(h).length, 0, '接缝在场：不起预热进程');
  assert.deepEqual(seen, [{ dir: FIXTURE, targets: ['zusage.py', 'usage_stats.py'].map((n) => path.join(FIXTURE, n)), mtime: 7,   // 接缝收到的东西在沙箱 realm 里：桩里先 JSON 往返
    exe: process.platform === 'win32' ? 'python' : 'python3' }]);
  assert.equal(residentProcs(h).length, 1, '常驻进程照常启动');
});

/* ---------- issue #926 T3：注入记账的回收与跳过分支的容错 ----------
 * 记账表经 __zusageTest.perfState() 读。只有装载事件（dom-ready / did-finish-load）触发的注入才记账，
 * 挂钩时的首注入不记——所以每条用例先清掉挂钩那次留下的注入记录。 */
const overlayTransfers = (h) => h.injected.filter((s) => s.includes('//# sourceURL=zusage-overlay.js'));

test('window destroy and the dead-window sweep both drop the overlay injection record', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.api.perfState().overlaySentByWc.has(h.wc.id), true, '前置：本文档的注入已记账');
  h.wc.emit('destroyed');
  assert.equal(h.api.perfState().overlaySentByWc.has(h.wc.id), false, '窗口销毁即清记录');
  // destroyed 事件漏发时的兜底：按存活窗口集合修剪
  const ghost = new EventEmitter();   // 原生 on/emit：挂钩照常登记 dom-ready
  Object.assign(ghost, { id: 7, getType: () => 'window', isDestroyed: () => false, getURL: () => h.wc.getURL(), isLoading: () => true,
    executeJavaScript: async (s) => { h.injected.push(s); return null; } });
  h.windows.push(ghost);
  h.app.emit('web-contents-created', {}, ghost);   // 与生产同一条挂钩路径
  ghost.emit('dom-ready'); await flush();
  assert.equal(h.api.perfState().overlaySentByWc.has(7), true, '前置：另一个窗口也记了账');
  h.windows.splice(h.windows.indexOf(ghost), 1);   // 窗口没了、destroyed 却没发
  h.evalCode(`pruneDeadWindows(new Set([${h.wc.id}]))`);
  assert.equal(h.api.perfState().overlaySentByWc.has(7), false, '兜底修剪按存活窗口集合清记录');
  assert.equal(overlayTransfers(h).length, 2, '两个窗口各注入一次');
});

test('a throwing follow-up push on the skip path is swallowed and keeps the record', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  h.wc.emit('dom-ready'); await flush();
  h.evalCode('scheduleRetry = () => { throw new Error("boom"); }');   // 补推链里的一步抛错
  assert.doesNotThrow(() => h.wc.emit('did-finish-load'), '补推照旧经 Promise：错误不冒到窗口事件处理器');
  await flush();
  assert.equal(h.api.perfState().overlaySentByWc.has(h.wc.id), true, '补推出错不算注入失败：记录保留');
  assert.equal(overlayTransfers(h).length, 1, '仍然只传了一次');
});

/* ---------- issue #1010：注入失败落日志、有界退避重试与守卫跳过可见性 ----------
 * 记账表经 __zusageTest.perfState() 读；失败路径把 executeJavaScript 换成恒拒绝的替身，
 * 重试定时器经夹具的 setTimeout 桩按毫秒值逐档推进。 */

test('a rejected overlay injection logs the failure and recovers on the backoff retry', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  h.wc.executeJavaScript = async () => { throw new Error('An object could not be cloned.'); };
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.api.perfState().overlaySentByWc.has(h.wc.id), false, '失败即清记账：后续装载事件仍按未注入处理');
  assert.ok(h.consoleErrors().some((l) => l.includes('overlay inject failed') && l.includes('An object could not be cloned')),
    '失败落一行带错误摘要的日志，不再静默');
  assert.equal(h.api.perfState().overlayRetryCountByWc.get(h.wc.id), 1, '第一次失败计 1 次');
  assert.equal(h.timersAt(2000), 1, '第一档 2s 的重试已安排');
  // 等待期间 did-finish-load 也来了：记账已清，会再发一次并再失败——计数增长但不叠加定时器
  h.wc.emit('did-finish-load'); await flush();
  assert.equal(h.api.perfState().overlayRetryCountByWc.get(h.wc.id), 2);
  assert.equal(h.timersAt(2000), 1, '仍只有待触发的那一个重试定时器');
  assert.equal(h.timersAt(5000), 0, '定时器在途时后续失败不排第二档');
  // 渲染层恢复：重试到点即成功，记账恢复、计数清空、不再排后续档
  h.wc.executeJavaScript = async (s) => { h.injected.push(s); return null; };
  h.runTimer(2000); await flush();
  assert.equal(h.api.perfState().overlaySentByWc.has(h.wc.id), true, '重试成功：注入记账恢复');
  assert.equal(h.api.perfState().overlayRetryCountByWc.has(h.wc.id), false, '成功即清空重试计数');
  assert.equal(h.timersAt(5000), 0, '成功后不再排下一次重试');
  assert.equal(overlayTransfers(h).length, 1, '失败的两回都没把脚本送出去：只有重试这回真正传输');
  // 夹具的 overlay 桩是 'window.revision=1;'，自身不含 __zusageDispose：断言只可能来自 cleanup 前缀。
  // 换成真实 overlay.js 作桩会让这条变恒真——改桩时这里要跟着改判据。
  assert.ok(h.injected[0].includes('__zusageDispose'), '重试带 cleanup 前缀：半途执行过的旧实例先摘再挂');
});

test('overlay injection retry budget is bounded, resets on navigation and is withdrawn on destroy', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  h.wc.executeJavaScript = async () => { throw new Error('render frame gone'); };
  h.wc.emit('dom-ready'); await flush();
  for (const ms of [2000, 5000, 20000, 30000]) { h.runTimer(ms); await flush(); }
  assert.ok(h.consoleErrors().some((l) => l.includes('retry budget exhausted')), '预算用完留一行可排查的日志');
  assert.equal(h.timersAt(2000) + h.timersAt(5000) + h.timersAt(20000) + h.timersAt(30000), 0, '预算用完不再安排重试');
  assert.equal(h.api.perfState().overlayRetryCountByWc.get(h.wc.id), 5, '计到 5 次（1 次原始 + 4 次重试）');
  // 新文档重置预算：did-navigate 后再失败，从第一档重新开始
  h.wc.emit('did-navigate'); await flush();
  assert.equal(h.api.perfState().overlayRetryCountByWc.has(h.wc.id), false, '新文档重置重试计数');
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.timersAt(2000), 1, '新文档从第一档重新开始重试');
  // 窗口销毁：待触发定时器随窗撤销，计数与跳过日志限流标记一并清
  h.wc.getURL = () => 'https://example.com/late';   // 不发 did-navigate：同文档内先留下跳过限流标记
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.api.perfState().overlaySkipLoggedByWc.has(h.wc.id), true, '前置：跳过限流标记在');
  h.wc.emit('destroyed');
  assert.equal(h.timersAt(2000), 0, '销毁即撤重试定时器');
  assert.equal(h.api.perfState().overlayRetryCountByWc.has(h.wc.id), false, '销毁即清重试计数');
  assert.equal(h.api.perfState().overlaySkipLoggedByWc.has(h.wc.id), false, '销毁即清跳过日志限流标记');
});

test('a non-host page on a main window is skipped with one log line per document', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  const realGetURL = h.wc.getURL;
  h.wc.getURL = () => '';
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.consoleErrors().filter((l) => l.includes('overlay inject skipped')).length, 0, '瞬时空 URL（loadURL 未起）是每个新窗口的必经正常态：静默不记');
  h.wc.getURL = () => 'https://example.com/app';
  h.wc.emit('dom-ready'); await flush();
  h.wc.emit('did-finish-load'); await flush();
  assert.equal(h.consoleErrors().filter((l) => l.includes('overlay inject skipped')).length, 1, '同一文档只记一行跳过日志');
  assert.equal(overlayTransfers(h).length, 0, '外页不注入');
  h.wc.getURL = () => realGetURL();   // 回到宿主页：did-navigate 开新文档，注入与日志预算都恢复
  h.wc.emit('did-navigate'); await flush();
  h.wc.emit('dom-ready'); await flush();
  assert.equal(overlayTransfers(h).length, 1, '回到宿主页恢复注入');
  assert.equal(h.consoleErrors().filter((l) => l.includes('overlay inject skipped')).length, 1, '首个文档只记过一行');
  // 限流重置必须可观测：新文档再次跳外页时，第二行跳过日志要真的出现（否则 did-navigate 的重置形同虚设）
  h.wc.getURL = () => 'https://example.com/other';
  h.wc.emit('did-finish-load'); await flush();
  assert.equal(h.consoleErrors().filter((l) => l.includes('overlay inject skipped')).length, 2, '新文档重新获得一行跳过日志预算');
  h.wc.getURL = () => realGetURL();
});

test('the dead-window sweep also withdraws the injection retry bookkeeping', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  h.wc.executeJavaScript = async () => { throw new Error('render frame gone'); };
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.api.perfState().overlayRetryCountByWc.get(h.wc.id), 1, '前置：失败已入重试记账');
  assert.equal(h.timersAt(2000), 1, '前置：重试定时器在途');
  h.wc.getURL = () => 'https://example.com/app';   // 不发 did-navigate：同一文档内再跳外页，守卫跳过留下限流标记
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.api.perfState().overlaySkipLoggedByWc.has(h.wc.id), true, '前置：跳过限流标记在');
  // destroyed 事件漏发时的兜底：按存活窗口集合修剪，三项注入重试记账一并撤
  h.windows.splice(h.windows.indexOf(h.wc), 1);
  h.evalCode('pruneDeadWindows(new Set([]))');
  assert.equal(h.timersAt(2000), 0, '兜底修剪撤待触发重试定时器');
  assert.equal(h.api.perfState().overlayRetryCountByWc.has(h.wc.id), false, '兜底修剪清重试计数');
  assert.equal(h.api.perfState().overlaySkipLoggedByWc.has(h.wc.id), false, '兜底修剪清跳过日志限流标记');
});

test('a load-event success inside the backoff window withdraws the pending retry', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  h.wc.executeJavaScript = async () => { throw new Error('first attempt rejected'); };
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.timersAt(2000), 1, '前置：退避定时器在途');
  h.wc.executeJavaScript = async (s) => { h.injected.push(s); return null; };
  h.wc.emit('did-finish-load'); await flush();   // 装载事件在退避窗内先成功
  assert.equal(h.api.perfState().overlaySentByWc.has(h.wc.id), true, '装载事件注入成功：记账恢复');
  assert.equal(h.timersAt(2000), 0, '在途重试被撤销：健康实例不会被过期定时器摘了重挂');
  assert.equal(overlayTransfers(h).length, 1, '只发生了一次真实传输');
});

test('a throwing post-inject push is not miscounted as an injection failure', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  h.evalCode('scheduleRetry = () => { throw new Error("boom"); }');   // afterInject 末步抛错：注入本身已成功
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.api.perfState().overlaySentByWc.has(h.wc.id), true, '补推抛错不算注入失败：记账保留');
  assert.equal(h.consoleErrors().filter((l) => l.includes('overlay inject failed')).length, 0, '不误标注入失败、不排重试');
  assert.equal(h.timersAt(2000) + h.timersAt(5000), 0, '不安排任何重试定时器');
  assert.ok(h.consoleErrors().some((l) => l.includes('overlay post-inject push failed')), '补推错误留一行自己的日志');
});

test('the pending retry stands down while the host is shutting down', async () => {
  const h = harness(); await flush(); h.injected.length = 0;
  h.wc.executeJavaScript = async () => { throw new Error('rejected'); };
  h.wc.emit('dom-ready'); await flush();
  assert.equal(h.timersAt(2000), 1, '前置：退避定时器在途');
  h.evalCode('shuttingDown = true');
  h.runTimer(2000); await flush();
  assert.equal(overlayTransfers(h).length, 0, '退出中不再向活页发脚本');
  assert.equal(h.consoleErrors().filter((l) => l.includes('overlay inject failed')).length, 1, '只留原始失败那一行日志');
});
