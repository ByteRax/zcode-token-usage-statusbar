'use strict';
/* 全面热更新 3.0 · 引导层的热更新调度（specs/hot-update-3.md §S5，cases U01／E03／E04）：
 * - 重注入串开头在同一次脚本执行里先取旧代 UI 快照、再摘旧代、再起新代（没有可被导航／输入插队的空隙）；
 * - 输入法组合中把这一窗的重注入延后，只认严格的 true 为忙，延后次数有界，在问／在等时的并发触发并入在途的一次；
 * - 问页面的求值不回由看门狗接管，迟到的回答作废；
 * - 运行目录的目录监听驱动与热更节拍同款的三步（渲染端资产／热主模块／常驻 Python 闭包），不等待轮询。
 * 整份装载 inject-main.cjs；窗口的 executeJavaScript 是替身（记录脚本，输入法探针按用例应答）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const mainRuntime = require('./helpers/main-runtime-fixture.cjs');

const source = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
const FIXTURE = process.platform === 'win32' ? path.resolve(path.sep, 'fixture') : '/fixture';
const PAGE_URL = require('node:url').pathToFileURL(path.join(FIXTURE, 'index.html')).href;
const IME_PROBE = "!!(window.__zusageUiBusy && window.__zusageUiBusy())";
const CLOSURE = JSON.stringify({ schema: 1, entry: 'zusage.py', files: ['zusage.py', 'token_pricing.py', 'usage_stats.py'] });
const base = (p) => path.basename(String(p));
const goodFrame = (today) => JSON.stringify({ recent: [{ sid: 'sid_a', requests: 3 }], session: { sid: 'sid_a' }, today: { requests: today } }) + '\n';
const transfers = (w) => w.injected.filter((s) => s.includes('//# sourceURL=zusage-overlay.js'));
const probes = (w) => w.injected.filter((s) => s === IME_PROBE).length;

function harness(opts = {}) {
  const timers = new Map(), intervals = [], procs = [], injected = [], logs = [], watches = [];
  const mtimes = {};            // 各内核文件的 mtime（缺省 1）；用例改它再触发热更检查
  const h = { timers, intervals, procs, injected, logs, mtimes, watches, cfg: opts.cfg || '{}', overlay: opts.overlay || 'window.revision=1;',
    closureFile: opts.closureFile === undefined ? null : opts.closureFile, turnStats: opts.turnStats === undefined ? 'window.ts=1;' : opts.turnStats };
  const app = new EventEmitter(); app.getPath = () => FIXTURE;
  const quota = { noteSnapshotExtras() {}, setProviders() {}, credentialsChanged() {}, dispose() {}, sourcesConfig: () => [], tick() { return 0; },
    view() { return { active: false, byProvider: {}, sources: [] }; } };
  function makeWc(id) {
    const w = new EventEmitter(); w.injected = []; w.ime = () => false;   // 输入法探针的可编程应答（缺省不忙）
    Object.assign(w, { id, getType: () => 'window', isDestroyed: () => !!w.dead, getURL: () => PAGE_URL, isLoading: () => false,
      executeJavaScript: async (s) => {
        w.injected.push(s); injected.push(s);
        if (s === IME_PROBE) return w.ime();
        if (s.includes('__zusagePluginRequests')) return [];
        if (s.includes('__zusageLocalUpdate')) return w.local ? w.local(s) : undefined;   // 就地更新入口的可编程应答（缺省：页面没有这个入口）
        if (s.includes('window.__zusageDiag')) return 'null';
        return s.includes('WantSids') ? '[]' : null;
      } });
    return w;
  }
  const wc = makeWc(1);
  const windows = [wc];
  const spawn = () => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = new EventEmitter();
    p.stdin.writable = true; p.lines = [];
    p.stdin.write = (s, cb) => { p.lines.push(String(s)); if (cb) cb(); };
    p.kill = () => { p.killed = true; };
    procs.push(p); return p;
  };
  const sandbox = vm.createContext({ __dirname: FIXTURE, Buffer, URL, module: { exports: {} },
    console: { error: (...a) => logs.push(a.join(' ')), log: (...a) => logs.push(a.join(' ')), warn() {} },
    process: { uptime: () => 1, platform: process.platform, resourcesPath: FIXTURE, execPath: process.execPath },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval() {},
    require(name) {
      if (name === "./account-core.cjs" || name === "./account-quota.cjs") return require(path.join(__dirname, "..", name));
      if (name === "./main-supervisor.cjs") return mainRuntime.supervisor();
      if (name === 'fs') return {
        readFileSync: p => p.endsWith('config.json') ? h.cfg : p.endsWith('overlay.js') ? h.overlay : p.endsWith('turn-stats.js') ? h.turnStats
          : p.endsWith('py-closure.json') ? (h.closureFile || '') : mainRuntime.isRuntimeModule(p) ? mainRuntime.readRuntimeModule(p) : '',
        statSync: (p) => ({ mtimeMs: mtimes[base(p)] || 1, size: 1 }), existsSync: () => false,
        writeFileSync() {}, mkdirSync() {},
        watch: (dir, o, fn) => {
          if (opts.watchThrows) throw new Error("ENOSPC: System may be out of resources");   // 建不了监听的形态
          const w = new EventEmitter(); Object.assign(w, { dir, opts: o || {}, fn, closed: 0, close() { this.closed++; } });
          watches.push(w); return w;
        },
      };
      if (name === 'child_process') return { spawn, execFile() {} };
      if (name === 'electron') return { app, webContents: { getAllWebContents: () => windows }, ipcMain: new EventEmitter(),
        ...(opts.browserWindow ? { BrowserWindow: Object.assign(function BrowserWindow() {}, { fromWebContents: () => opts.browserWindow }) } : {}) };   // 给了窗口替身才谈得上「可见／聚焦」（须是函数：引导层按 typeof 判）
      if (name === './plugin-updater.cjs') return { createUpdater: () => ({ status: () => ({}), tick: async () => {}, request: async () => {} }) };
      if (name === './quota-client.cjs') return { resolveQuotaPaths: () => ({}), createQuotaClient: () => quota };
      return require(name);
    },
  });
  let id = 0;
  vm.runInContext(source, sandbox);
  h.evalCode = s => vm.runInContext(s, sandbox);
  h.api = sandbox.module.exports.__zusageTest;
  h.wc = wc; h.windows = windows; h.makeWc = makeWc;
  h.ps = () => h.api.statsState();
  h.assetWatch = () => watches.find((w) => w.fn === h.api.hotWatch().handler);
  h.pending = () => [...timers.values()].map(t => t.ms);
  h.count = (ms) => h.pending().filter((x) => x === ms).length;
  h.runTimer = (ms, last = true) => {   // 同毫秒的多只里缺省取最后登记的（最新的那只）
    const hits = [...timers].filter(([, t]) => t.ms === ms); const entry = last ? hits.pop() : hits.shift();
    assert.ok(entry, 'timer ' + ms + '; pending ' + JSON.stringify(h.pending())); timers.delete(entry[0]); entry[1].fn();
  };
  /* 一次热更新检查：改 overlay 的 mtime 与内容后推 hotReloadIfChanged（等价于热更节拍或目录监听去抖后的那一拍） */
  h.setCfg = (json) => { h.cfg = json; h.mtimes['config.json'] = (h.mtimes['config.json'] || 1) + 1; };   // 配置缓存按 mtime 失效
  h.asset = (revision) => { h.mtimes['overlay.js'] = revision; h.overlay = 'window.revision=' + revision + ';'; };   // 只落盘（部署），不推进任何检查
  h.reload = (revision) => { h.asset(revision); h.evalCode('hotReloadIfChanged()'); };
  return h;
}
async function flush() { for (let i = 0; i < 16; i++) await Promise.resolve(); }
async function booted(opts) {
  const h = harness(opts);
  await flush();
  h.wc.emit('dom-ready'); await flush();   // 本文档的首注入（不带快照前缀、不带清理前缀）
  h.injected.length = 0; h.wc.injected.length = 0;
  return h;
}
/* 从注入串开头取快照前缀（ capture … })();\n），在假 window 上执行验证语义——测的是真实串，不是抄下来的常量 */
function capturePrefix(transfer) {
  const m = /^\(function\(\)\{try\{var f=window\.__zusageExportState[\s\S]*?\}\)\(\);\n/.exec(transfer);
  assert.ok(m, '注入串以快照前缀开头：' + transfer.slice(0, 80));
  return m[0];
}

test('[U01] a hot reload transfers one script: capture the old UI state, dispose the old generation, then boot the new one', async () => {
  const h = await booted();
  assert.equal(h.api.hotWatch().active, true, '运行目录的目录监听在启动时建立');
  h.reload(2);
  await flush();
  assert.equal(probes(h.wc), 1, '先问一次输入法是否忙（唯一的额外往返）');
  const t = transfers(h.wc);
  assert.equal(t.length, 1, '重注入恰好一次传输');
  const capture = capturePrefix(t[0]);
  assert.ok(t[0].startsWith(capture), '快照前缀在最前');
  assert.equal(t[0].indexOf('(function(){if(window.__zusageDispose)'), capture.length, '清理前缀紧接快照前缀');
  const order = [capture.length, t[0].indexOf('window.__zusageDigest='), t[0].indexOf('window.__zusageTurnStatsDigest='),
    t[0].indexOf('window.revision=2;'), t[0].indexOf('//# sourceURL=zusage-overlay.js')];
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), '快照 → 清理 → 摘要行 → 新代源码 → sourceURL 依次排开：' + JSON.stringify(order));
  assert.equal(h.injected.filter((s) => s.includes('__zusageExportState')).length, 1, '导出入口只出现在注入串里：没有单独的导出求值');
  assert.equal(h.api.perfState().overlaySentByWc.has(h.wc.id), true, '记账照旧同步建立');
  assert.equal(h.api.hotWatch().schedules.length, 0, '重注入完成后调度账清空');
  /* 首注入（上一行 booted 之前）与重注入不同：不带快照前缀 */
  const first = harness(); await flush(); first.wc.emit('dom-ready'); await flush();
  const firstTransfer = transfers(first.wc)[0];
  assert.equal(firstTransfer.indexOf('__zusagePendingState'), -1, '首注入没有可迁移的旧代：不带快照前缀');
  assert.equal(firstTransfer.indexOf('(function(){if(window.__zusageDispose)'), -1, '首注入不带清理前缀');
  assert.ok(firstTransfer.indexOf('window.__zusageDigest=') === 0, '首注入以摘要行开头');
});

test('[U01] the capture prefix yields the exported snapshot, or null when there is nothing usable to carry', async () => {
  const h = await booted();
  h.reload(2); await flush();
  const prefix = capturePrefix(transfers(h.wc)[0]);
  const run = (fn) => { const w = {}; if (fn !== undefined) w.__zusageExportState = fn; vm.runInNewContext(prefix, { window: w }); return w.__zusagePendingState; };
  assert.equal(run(undefined), null, '旧浮层没有导出入口：不带快照');
  assert.equal(run(() => null), null, '导出入口答 null：不带');
  assert.equal(run(() => undefined), null, '导出入口答 undefined：不带');
  assert.equal(run(() => { throw new Error('boom'); }), null, '导出抛错：不带，且不让异常冒出来中断后面的重注入');
  const snap = { schema: 1, gen: 3, instances: [{ owner: 'set-a-1', open: true, drafts: { min_used_percent: '77' } }] };
  assert.equal(run(() => snap), snap, '有快照：原对象放进 window.__zusagePendingState（新代按 owner 认领）');
  assert.equal(run(() => ({ big: 'x'.repeat(262144) })), null, '结果大得离谱：不带（新代从零开始）');
  assert.equal(run(() => ({ ok: 'y'.repeat(1000) })).ok.length, 1000, '正常大小照常带');
});

test('[U01] IME composition in the plugin defers this window\'s reload; only a strict true counts as busy', async () => {
  const h = await booted();
  h.wc.ime = () => true;
  h.reload(2); await flush();
  assert.equal(transfers(h.wc).length, 0, '组合进行中：不重注入');
  assert.equal(h.count(400), 1, '延后 400ms 再问');
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.hotWatch().schedules)), [{ id: 1, asking: false, deferred: 1, waiting: true }]);
  /* 真值但不是布尔、或假值：一律当不忙（替身与异常回包不得卡住热更新） */
  let rev = 2, carried = 0;
  for (const lazy of ["null", 1, "true", {}, null, undefined, 0, false]) {
    h.wc.ime = () => lazy;
    if (carried === 0) { h.runTimer(400); } else { h.reload(++rev); }   // 第一轮接住上面那笔在等的；之后每轮各起一笔新的
    await flush();
    carried++;
    assert.equal(transfers(h.wc).length, carried, '非严格 true 的回答 ' + JSON.stringify(lazy) + ' + ' + typeof lazy + ' 按不忙处理');
    assert.equal(h.count(400), 0, '重注入后不再留延后定时器');
  }
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.hotWatch().schedules)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.hotWatch().schedules)), []);
  /* 求值抛错（同步或拒绝）：按不忙处理 */
  const k = await booted();
  k.wc.ime = () => Promise.reject(new Error('Render frame was disposed before Serialize called'));
  k.reload(2); await flush();
  assert.equal(transfers(k.wc).length, 1, '探针被拒：照常重注入');
  const s = await booted();
  const orig = s.wc.executeJavaScript;
  s.wc.executeJavaScript = (js) => { if (js === IME_PROBE) throw new Error('Object has been destroyed'); return orig(js); };
  s.reload(2); await flush();
  assert.equal(transfers(s.wc).length, 1, '探针同步抛错：照常重注入（不冒成未处理的拒绝）');
});

test('[U01] the IME deferral is bounded: after the retry budget the reload proceeds anyway', async () => {
  const h = await booted();
  h.wc.ime = () => true;
  h.reload(2); await flush();
  for (let i = 0; i < 298; i++) { h.runTimer(400); await flush(); assert.equal(transfers(h.wc).length, 0, '第 ' + (i + 1) + ' 次重问仍忙：继续等'); }
  assert.equal(h.count(400), 1, '预算内始终只有一只延后定时器');
  h.runTimer(400); await flush();   // 第 300 次回答仍忙：到上限
  assert.equal(transfers(h.wc).length, 1, '到上限照常重注入（不让热更新被永久卡住）');
  assert.equal(h.count(400), 0);
  assert.ok(h.logs.some((l) => l.includes('IME composition still busy after bounded retries')), h.logs.join('\n'));
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.hotWatch().schedules)), []);
});

test('[U01] a trigger that arrives while this window is asking or waiting folds into the pending one: one transfer carrying the newest assets', async () => {
  const h = await booted();
  let busy = true;
  h.wc.ime = () => busy;
  h.reload(2); await flush();
  assert.equal(probes(h.wc), 1);
  /* 等待期间资产又变了一版（目录监听与节拍各触发一次） */
  h.reload(3); await flush();
  h.evalCode('hotReloadIfChanged()');   // 节拍再来：mtime 已记，不再触发
  assert.equal(probes(h.wc), 1, '在等的窗口不再问第二次');
  assert.equal(h.count(400), 1, '不叠加第二只延后定时器');
  busy = false;
  h.runTimer(400); await flush();
  const t = transfers(h.wc);
  assert.equal(t.length, 1, '只传输一次');
  assert.ok(t[0].includes('window.revision=3;') && !t[0].includes('window.revision=2;'), '传的是最新一版资产（注入那一刻才拼串）');
  /* 在问（求值未回）期间的并发触发同样并入 */
  let resolve;
  h.wc.ime = () => new Promise((r) => { resolve = r; });
  h.reload(4); await flush();
  const asked = probes(h.wc);
  h.reload(5); await flush();
  assert.equal(probes(h.wc), asked, '在问的窗口不再问第二次');
  resolve(false); await flush(); await flush();
  assert.equal(transfers(h.wc).length, 2, '原来那一问回来后只注入一次');
  assert.ok(transfers(h.wc)[1].includes('window.revision=5;'), '带的是最新一版');
  assert.equal(h.count(400) + h.count(10000), 0, '没有遗留定时器');
});

test('[U01] an unanswered probe is taken over by the watchdog: the reload proceeds and the late answer is discarded', async () => {
  const h = await booted();
  let resolve;
  h.wc.ime = () => new Promise((r) => { resolve = r; });
  h.reload(2); await flush();
  assert.equal(h.count(10000), 1, '问页面时挂一只看门狗');
  assert.equal(transfers(h.wc).length, 0);
  h.runTimer(10000); await flush();
  assert.equal(transfers(h.wc).length, 1, '渲染进程迟迟不答：到点直接重注入，不让这一窗停在旧代');
  assert.ok(h.logs.some((l) => l.includes('IME probe unanswered')), h.logs.join('\n'));
  resolve(true); await flush(); await flush();   // 迟到的回答
  assert.equal(transfers(h.wc).length, 1, '迟到的回答作废：不重注入');
  assert.equal(h.count(400), 0, '迟到的「忙」也不排延后定时器');
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.hotWatch().schedules)), []);
  /* 看门狗触发后同一窗的新触发照常进行 */
  h.wc.ime = () => false;
  h.reload(3); await flush();
  assert.equal(transfers(h.wc).length, 2, '之后的触发不被卡住');
});

test('[U01] navigation, destroy, the dead-window sweep and quit all release the pending schedule', async () => {
  const schedules = (h) => JSON.parse(JSON.stringify(h.api.hotWatch().schedules));
  const h = await booted();
  /* 文档换新：新文档由 dom-ready 注入最新一版，这一份延后作废 */
  h.wc.ime = () => true;
  h.reload(2); await flush();
  assert.equal(h.count(400), 1, '前置：在等');
  h.wc.emit('did-navigate');
  assert.equal(h.count(400), 0, '导航撤销延后定时器');
  assert.deepEqual(schedules(h), []);
  /* 在问时窗口销毁：看门狗撤销，迟到的回答不触发注入 */
  let resolve;
  h.wc.ime = () => new Promise((r) => { resolve = r; });
  h.reload(3); await flush();
  assert.equal(h.count(10000), 1, '前置：在问（看门狗在）');
  h.wc.dead = true; h.wc.emit('destroyed');
  assert.equal(h.count(10000), 0, '销毁撤销看门狗');
  resolve(false); await flush(); await flush();
  assert.equal(transfers(h.wc).length, 0, '销毁后迟到的回答不触发注入');
  assert.deepEqual(schedules(h), []);
  /* destroyed 漏发时的兜底修剪：第二窗在等的延后随修剪撤销 */
  const c = h.makeWc(2); h.windows.push(c);
  c.ime = () => true; c.emit('dom-ready'); await flush();
  h.reload(4); await flush();
  assert.equal(h.count(400), 1, '前置：第二窗在等');
  assert.deepEqual(schedules(h), [{ id: 2, asking: false, deferred: 1, waiting: true }]);
  h.windows.splice(h.windows.indexOf(c), 1);
  h.evalCode('pruneDeadWindows(new Set([1]))');
  assert.equal(h.count(400), 0, '修剪撤销死窗的延后定时器');
  assert.deepEqual(schedules(h), []);
  /* 退出：定时器、看门狗与目录监听一并收掉 */
  const d = h.makeWc(3); h.windows.push(d);
  d.ime = () => true; d.emit('dom-ready'); await flush();
  h.reload(5); await flush();
  assert.equal(h.count(400), 1, '前置：第三窗在等');
  const e = h.makeWc(4); h.windows.push(e);
  e.ime = () => new Promise(() => {}); e.emit('dom-ready'); await flush();
  h.reload(6); await flush();
  assert.equal(h.count(10000), 1, '前置：第四窗在问');
  h.evalCode('disposePluginOnQuit()');
  assert.equal(h.count(400), 0, '退出撤销延后定时器');
  assert.equal(h.count(10000), 0, '退出撤销看门狗');
  assert.deepEqual(schedules(h), []);
  assert.equal(h.api.hotWatch().active, false, '退出关掉目录监听');
  assert.equal(h.assetWatch().closed, 1, '目录监听句柄已关');
  assert.equal(h.count(50), 0, '在途的去抖定时器一并撤销');
});

test('[E03] the directory watch drives renderer assets, hot main modules and the resident Python closure without waiting for the tick', async () => {
  const h = await booted({ closureFile: CLOSURE });
  const watch = h.assetWatch();
  assert.equal(watch.dir, FIXTURE, '监听的是运行目录本身（原子替换后目录 inode 不变；按文件监听在第一次替换后跟的就是被换走的旧 inode）');
  assert.equal(watch.opts.persistent, false, '不阻止事件循环退出');
  h.procs[0].stdout.emit('data', goodFrame(1));   // 启动预热那笔先结清
  watch.fn('rename', 'usage_stats.py'); h.runTimer(50);   // 第一拍只记 stamp（与节拍一致：此后才有「变了」可比）
  assert.equal(h.procs.length, 1);
  watch.fn('rename', 'config.json'); watch.fn('rename', 'hot-reload.json'); watch.fn('rename', '.overlay.js.tmp');
  assert.equal(h.count(50), 0, '非热资产的落盘不触发核对');
  /* 一次部署同时换了三类热资产：连续事件合并成一只去抖定时器、一拍核对全部到位 */
  h.mtimes['usage_stats.py'] = 2;
  h.mtimes['token_pricing.py'] = 2;
  h.asset(7);
  watch.fn('rename', 'usage_stats.py');
  watch.fn('rename', 'overlay.js');
  assert.equal(h.count(50), 1, '连续事件合并成一次核对');
  assert.equal(transfers(h.wc).length, 0, '去抖窗内还没传输');
  h.runTimer(50); await flush();
  assert.equal(transfers(h.wc).length, 1, '渲染端资产：没推热更节拍就重注入了');
  assert.ok(transfers(h.wc)[0].includes('window.revision=7;'));
  assert.equal(h.procs.length, 2, '常驻 Python：闭包里的依赖变了就换新（没推 checkScriptMtime 节拍）');
  h.procs[1].stdout.emit('data', goodFrame(2));
  assert.equal(h.ps().pyRes.epoch, 2);
  assert.equal(h.procs[0].killed, true);
  /* 文件名未知（个别平台不给）：按可能是热资产处理 */
  h.asset(8); watch.fn('change', null);
  assert.equal(h.count(50), 1);
  h.runTimer(50); await flush();
  assert.equal(transfers(h.wc).length, 2);
  assert.ok(transfers(h.wc)[1].includes('window.revision=8;'));
  assert.equal(h.procs.length, 2, 'Python 没再变：不换新');
  /* 轮询与监听谁先到都只换代一次：同一变化再推节拍不再传输 */
  h.evalCode('hotTickBody()'); await flush();
  assert.equal(transfers(h.wc).length, 2);
  /* 热更关闭：事件照收，但不核对（节拍同门） */
  h.setCfg('{"hot_reload":false}');
  h.asset(9); watch.fn('rename', 'overlay.js');
  assert.equal(h.count(50), 1, '关闭期间去抖定时器照排');
  h.runTimer(50); await flush();
  assert.equal(transfers(h.wc).length, 2, 'hot_reload:false 时目录事件不触发热更新');
  assert.equal(h.evalCode('overlayMtime'), 8, '关闭期间不读资产');
  h.evalCode('hotTickBody()'); await flush();
  assert.equal(transfers(h.wc).length, 2, '节拍同样被门挡住');
  /* 恢复：下一次事件补上关闭期间落盘的那一版 */
  h.setCfg('{}');
  watch.fn('rename', 'overlay.js'); h.runTimer(50); await flush();
  assert.equal(transfers(h.wc).length, 3, '恢复后补上');
  assert.ok(transfers(h.wc)[2].includes('window.revision=9;'));
  /* 退出中：事件照收但不核对 */
  h.evalCode('shuttingDown = true');
  h.asset(10); watch.fn('rename', 'overlay.js'); h.runTimer(50); await flush();
  assert.equal(transfers(h.wc).length, 3, '退出中不再重注入');
});

test('[E03] a directory watch that cannot be built or fails later leaves polling as the only path', async () => {
  const h = await booted();
  const watch = h.assetWatch();
  watch.emit('error', new Error('EMFILE'));   // 句柄出错：关掉，读口如实报未在监听（轮询兜底还在）
  assert.equal(watch.closed, 1, '出错的句柄已关');
  assert.equal(h.api.hotWatch().active, false);
  h.reload(2); await flush();
  assert.equal(transfers(h.wc).length, 1, '没有监听时热更节拍／手动检查照常工作');
  /* 建不了监听（残缺安装／系统资源不足）：启动不受影响，轮询照常 */
  const k = await booted({ watchThrows: true });
  assert.equal(k.api.hotWatch().active, false);
  assert.ok(k.watches.every((w) => w.dir !== FIXTURE || w.fn !== k.api.hotWatch().handler), '运行目录上没有留下监听');
  k.reload(2); await flush();
  assert.equal(transfers(k.wc).length, 1);
});

/* ---------- 请求通道事件驱动（specs/hot-update-3.md §5；cases B01 配置延迟）---------- */
const picksOf = (h) => h.wc.injected.filter((s) => s.includes('__zusagePluginRequests')).length;
test('[S5] a request queued in the page is picked up on the console mark, without waiting for the 1s tick', async () => {
  const h = await booted();
  const base = picksOf(h);
  h.wc.emit('console-message', {}, 0, 'unrelated message', 1, 'x'); await flush();
  assert.equal(picksOf(h), base, '别的控制台消息不触发取件');
  h.wc.emit('console-message', {}, 0, '__zusage_req__', 1, 'x'); await flush();   // 旧形态：(event, level, message, line, sourceId)
  assert.equal(picksOf(h), base + 1, '标记一到就取一拍');
  h.wc.emit('console-message', { level: 0, message: '__zusage_req__', lineNumber: 1, sourceId: 'y' }); await flush();   // 新形态：属性挂在 event 上
  assert.equal(picksOf(h), base + 2);
  /* 节拍照旧：标记丢了也有兜底 */
  const ticks = h.intervals.filter((i) => i.ms === 1000);
  assert.equal(ticks.length, 1, '1 秒节拍只有一只');
  ticks[0].fn(); await flush();
  assert.equal(picksOf(h), base + 3, '节拍仍取件');
  /* 窗口销毁：挂载记账释放 */
  h.wc.emit('destroyed');
  assert.equal(h.evalCode('requestConsoleHooked.has(1)'), false, '控制台标记监听随窗释放');
});

test('[S5] a mark that arrives while a poll is in flight is served by one follow-up poll, never concurrently', async () => {
  const h = await booted();
  let release; const gate = new Promise((r) => { release = r; });
  const orig = h.wc.executeJavaScript;
  let slow = true;
  h.wc.executeJavaScript = async (js) => {
    if (slow && js.includes('__zusagePluginRequests')) { h.wc.injected.push(js); await gate; slow = false; return []; }   // 发起即记账，取件挂起到放行
    return orig(js);
  };
  h.wc.emit('console-message', {}, 0, '__zusage_req__', 1, 'x'); await flush();
  assert.equal(picksOf(h), 1, '第一拍在途');
  h.wc.emit('console-message', {}, 0, '__zusage_req__', 1, 'x');
  h.wc.emit('console-message', {}, 0, '__zusage_req__', 1, 'x'); await flush();
  assert.equal(picksOf(h), 1, '在途期间的标记不并发再取');
  release(); await flush(); await flush(); await flush();
  assert.equal(picksOf(h), 2, '在途结束后补一拍（两条标记合成一拍）');
  assert.equal(h.evalCode('pluginRequestSignalled'), false, '补拍之后不留欠账');
});

test('[S5] the mark is ignored while every window is hidden, and answered as soon as a window is back', async () => {
  const win = { visible: false, on() {}, isVisible() { return this.visible; }, isMinimized: () => false, isFocused: () => false };
  const h = await booted({ browserWindow: win });
  const base = picksOf(h);
  h.wc.emit('console-message', {}, 0, '__zusage_req__', 1, 'x'); await flush();
  assert.equal(picksOf(h), base, '全部隐藏：与节拍同一道门，不取');
  win.visible = true;
  h.evalCode('pluginPolledAt = Date.now() - 1000');   // 失焦可见：按节拍限频要再等约 5 秒
  h.wc.emit('console-message', {}, 0, '__zusage_req__', 1, 'x'); await flush();
  assert.equal(picksOf(h), base + 1, '窗口可见后标记照常触发（失焦可见的 5 秒限频不拦它）');
  h.evalCode('shuttingDown = true');
  h.wc.emit('console-message', {}, 0, '__zusage_req__', 1, 'x'); await flush();
  assert.equal(picksOf(h), base + 1, '退出中不再取');
});

test('[S5] the renderer signals the main process once per synchronous batch of queued requests', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '00-boot-state-i18n.js'), 'utf8');
  const at = src.indexOf('window.__zusagePluginRequests.push(o);');
  assert.ok(at > 0, '请求入队处存在');
  assert.match(src.slice(at, at + 100), /^window\.__zusagePluginRequests\.push\(o\);\s*zuRequestSignal\(\);/, '入队之后紧接着发信号');
  const m = /  var zuRequestSignalPending = false;\n  function zuRequestSignal\(\) \{[\s\S]*?\n  \}\n/.exec(src);
  assert.ok(m, '取到真实的 zuRequestSignal 源码');
  const marks = [];
  const run = (consoleLike, withPromise = true) => {
    const sandbox = { console: consoleLike, Promise: withPromise ? Promise : undefined };   // vm 上下文自带内置 Promise：显式给 undefined 才是「没有微任务」
    vm.createContext(sandbox);
    vm.runInContext(m[0] + '\nthis.signal = zuRequestSignal;', sandbox);
    return sandbox.signal;
  };
  const browserConsole = { log() {}, debug: (s) => marks.push(s) };   // 浏览器：debug 与 log 是两个函数
  const signal = run(browserConsole);
  signal(); signal(); signal();
  assert.deepEqual(marks, [], '同步段里不立即发：等微任务');
  await flush();
  assert.deepEqual(marks, ['__zusage_req__'], '同一同步段的三次入队只发一条标记');
  signal(); await flush();
  assert.deepEqual(marks, ['__zusage_req__', '__zusage_req__'], '下一个同步段再发一条');
  const nodeConsole = {}; nodeConsole.log = nodeConsole.debug = () => marks.push('node');   // Node：debug 就是 log
  run(nodeConsole)(); await flush();
  assert.equal(marks.length, 2, 'Node 的 console 不发标记（测试沙箱与 Node 宿主的输出不被污染）');
  run({ log() {} })(); await flush();
  assert.equal(marks.length, 2, '没有 console.debug：静默跳过');
  run(browserConsole, false)();
  assert.deepEqual(marks, ['__zusage_req__', '__zusage_req__', '__zusage_req__'], '没有微任务：立即发');
  /* console.debug 抛错不冒出来 */
  run({ log() {}, debug() { throw new Error(' QuantumServer.setQuantumObject'); } })();
});

/* ---------- 渲染端就地更新（specs/hot-update-3.md §5.1；规格 S5「整条重注入仅作兼容兜底」）---------- */
const TOKENS1 = '{ color: { "c-bg": { host: "--color-background", fallback: "#161616" } }, fs: { x: "12px" }, z: { tip: "10" } }';
const TOKENS2 = '{ color: { "c-bg": { host: "--color-background", fallback: "#222222" } }, fs: { x: "14px" }, z: { tip: "10" } }';
const ICONS1 = `{ dot: "<circle cx='12' cy='12' r='4'/>", brace: "a}b{c" }`;   // 图标片段的属性用单引号：嵌进外层双引号字符串后仍是合法源码
const ICONS2 = `{ dot: "<rect width='7' height='7'/>", brace: "a}b{c" }`;
const OVERLAY_WITH = (tokens, icons, tail) => '(function(){var MY_GEN=1;\nvar ZU_TOKENS = ' + tokens + ';\nvar ZU_ICONS = ' + icons + ';\n' + (tail || 'window.revision=1;') + '})();';
const OV1 = OVERLAY_WITH(TOKENS1, ICONS1);
const localCalls = (h) => h.wc.injected.filter((s) => s.includes('__zusageLocalUpdate('));
const localArg = (script) => JSON.parse(script.slice(script.indexOf('__zusageLocalUpdate(') + '__zusageLocalUpdate('.length, script.lastIndexOf(')')));
const sha = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
const obj = (text) => JSON.parse(JSON.stringify(vm.runInNewContext('(' + text + ')')));   // 期望值：在测试里独立求值，不经被测代码

test('[S5] a change confined to the token/icon registries yields an in-place patch; anything else does not', async () => {
  const h = await booted();
  const patch = (a, b) => h.evalCode('zuLocalPatch(' + JSON.stringify(a) + ',' + JSON.stringify(b) + ')');
  const p = patch(OV1, OVERLAY_WITH(TOKENS2, ICONS1));
  assert.deepEqual(JSON.parse(JSON.stringify(p)), { tokens: obj(TOKENS2), icons: null }, '只改 Token：补丁只带新 Token');
  assert.deepEqual(JSON.parse(JSON.stringify(patch(OV1, OVERLAY_WITH(TOKENS1, ICONS2)))), { tokens: null, icons: obj(ICONS2) }, '只改图标');
  const both = patch(OV1, OVERLAY_WITH(TOKENS2, ICONS2));
  assert.ok(both.tokens && both.icons, '两段都变：两段都带');
  assert.equal(patch(OV1, OV1), null, '没变');
  assert.equal(patch('', OV1), null, '没有「上一份」（冷启动）：不就地更新');
  assert.equal(patch(OV1, OVERLAY_WITH(TOKENS2, ICONS1, 'window.revision=2;')), null, '两段之外哪怕差一个字符：整条重注入');
  assert.equal(patch(OV1, OV1.replace('var MY_GEN=1;', 'var MY_GEN=2;')), null, '段之前的不同同样不算');
  assert.equal(patch(OV1, OVERLAY_WITH('{ fs: { x: getSize() } }', ICONS1)), null, '字面量里有函数调用（不是纯数据）：不就地更新');
  assert.equal(patch(OV1, OVERLAY_WITH('{ fs: { x: SOME_NAME } }', ICONS1)), null, '字面量里引用标识符：不就地更新');
  assert.equal(patch(OV1, OVERLAY_WITH('{ fs: { x: "1px" }, evil: { k: Infinity } }', ICONS1)), null, '非有限数字不是纯数据');
  assert.equal(patch(OV1, OVERLAY_WITH('{ fs: { x: "1px" }, f: function () {} }', ICONS1)), null, '对象里的函数：不就地更新');
  assert.equal(patch(OV1, '(function(){var ZU_TOKENS = ' + TOKENS2 + ';\nwindow.revision=1;})();'), null, '缺图标段');
  assert.equal(patch(OV1, OVERLAY_WITH(TOKENS2, ICONS1) + 'var ZU_TOKENS = {};'), null, 'Token 段出现两次');
  assert.equal(patch(OV1, '(function(){var MY_GEN=1;\nvar ZU_ICONS = ' + ICONS1 + ';\nvar ZU_TOKENS = ' + TOKENS2 + ';\nwindow.revision=1;})();'), null, '两段互换位置：不算纯数据变化');
  assert.equal(patch(OV1, OVERLAY_WITH('{ fs: { x: "1px", y: 3, much: "longer text than before so the next registry shifts" }, z: { tip: 1, top: 2 } }', ICONS1)).tokens.fs.y, 3, 'Token 段变长把图标段往后推：仍是纯数据变化');
  assert.equal(patch(OV1, OVERLAY_WITH('{ fs: { x: `1${2}px` } }', ICONS1)), null, '段里有模板字符串：不冒险');
  assert.equal(patch(OV1, OVERLAY_WITH('{ fs: { x: "1px", y: 3 }, z: { tip: 1, top: 2 } }', ICONS1)).tokens.fs.y, 3, '数字与新增键照常带');
  assert.equal(patch(OV1, OVERLAY_WITH(TOKENS1, `{ dot: "<circle/>", brace: "a}b{c", q: "it's }" }`)).icons.dot, '<circle/>', '字符串里的花括号不干扰配对');
});

test('[S5] an in-place patch is applied in the page without re-injecting; the page keeps its instances, focus and panels', async () => {
  const h = await booted({ overlay: OV1 });
  assert.equal(h.evalCode('overlayDigest'), sha(OV1));
  h.wc.local = (s) => ({ ok: true, gen: 1, localRev: 1, tokens: true, icons: false, decls: 4 });
  h.mtimes['overlay.js'] = 2; h.overlay = OVERLAY_WITH(TOKENS2, ICONS1);
  h.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(localCalls(h).length, 1, '恰好一次就地更新求值');
  assert.equal(transfers(h.wc).length, 0, '没有重注入传输');
  assert.equal(probes(h.wc), 0, '不问输入法（没有实例被销毁，组合输入不受影响）');
  const arg = localArg(localCalls(h)[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(arg)), { base: sha(OV1), target: sha(h.overlay), tokens: obj(TOKENS2), icons: null }, '补丁带起点与目标摘要');
  assert.equal(h.evalCode('overlayDigest'), sha(h.overlay), '主进程内存里的这份已换新：之后新开的窗口／整页重载注入的是新那一份');
  assert.ok(h.logs.some((l) => l.includes('updating in place')), '日志说明走的是就地更新');
  h.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(localCalls(h).length, 1, 'mtime 没再变：不重复');
});

test('[S5] a page that cannot take the patch (no entry, wrong base, refusal, timeout) falls back to a full hot reload', async () => {
  const cases = [
    ['页面没有入口（上一代还没有）', undefined, 0],
    ['起点摘要对不上', () => ({ ok: false, reason: 'base' }), 0],
    ['页面判应用不了', () => ({ ok: false, reason: 'css' }), 0],
  ];
  for (const [label, answer] of cases) {
    const h = await booted({ overlay: OV1 });
    h.wc.local = answer;
    h.mtimes['overlay.js'] = 2; h.overlay = OVERLAY_WITH(TOKENS2, ICONS1);
    h.evalCode('hotReloadIfChanged()'); await flush();
    assert.equal(localCalls(h).length, 1, label);
    assert.equal(transfers(h.wc).length, 1, label + '：回退整条重注入恰好一次');
    assert.ok(h.logs.some((l) => l.includes('declined') && l.includes('hot-reloading instead')), label + '：日志如实说明回退');
  }
  /* 求值超时：看门狗放行后照常整条重注入 */
  const t = await booted({ overlay: OV1 });
  t.wc.local = () => new Promise(() => {});
  t.mtimes['overlay.js'] = 2; t.overlay = OVERLAY_WITH(TOKENS2, ICONS1);
  t.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(transfers(t.wc).length, 0, '在等页面');
  t.runTimer(1500); await flush();
  assert.equal(transfers(t.wc).length, 1, '超时：整条重注入');
  /* 多窗口：能就地更新的就地更新，不能的那一窗回退；两窗都到新摘要 */
  const m = harness({ overlay: OV1 });
  await flush();
  const second = m.makeWc(2); second.local = () => ({ ok: true, gen: 1, localRev: 1 }); m.windows.push(second);
  for (const w of m.windows) w.emit('dom-ready');
  await flush();
  m.wc.local = () => ({ ok: true, gen: 1, localRev: 1 });
  m.mtimes['overlay.js'] = 2; m.overlay = OVERLAY_WITH(TOKENS2, ICONS1);
  m.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(localCalls(m).length + second.injected.filter((s) => s.includes('__zusageLocalUpdate(')).length, 2, '两窗各一次就地更新');
  const firstBefore = transfers(m.wc).length, secondBefore = transfers(second).length;   // 各窗 dom-ready 时的首注入已计入
  second.local = () => ({ ok: false, reason: 'base' });
  m.mtimes['overlay.js'] = 3; m.overlay = OVERLAY_WITH(TOKENS1, ICONS2);
  m.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(transfers(second).length, secondBefore + 1, '拒绝的那一窗整条重注入');
  assert.equal(transfers(m.wc).length, firstBefore, '接受的那一窗不重注入');
});

test('[S5] turn-stats.js changing alongside overlay.js always means a full hot reload', async () => {
  const h = await booted({ overlay: OV1 });
  h.wc.local = () => ({ ok: true, gen: 1, localRev: 1 });
  h.mtimes['overlay.js'] = 2; h.overlay = OVERLAY_WITH(TOKENS2, ICONS1);
  h.mtimes['turn-stats.js'] = 2; h.turnStats = 'window.ts=2;';
  h.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(localCalls(h).length, 0, 'turn-stats 也变了：不就地更新');
  assert.equal(transfers(h.wc).length, 1, '整条重注入');
});

test('[S5] a rewrite that lands the same bytes only advances the mtime bookkeeping: nothing is reloaded', async () => {
  const h = await booted();
  const digest = h.evalCode('overlayDigest');
  h.mtimes['overlay.js'] = 5;            // 内容没变，只是 mtime 变了（touch／同字节重写）
  h.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(transfers(h.wc).length, 0, '不重注入');
  assert.equal(localCalls(h).length, 0, '也没有东西可就地更新');
  assert.equal(h.evalCode('overlayMtime'), 5, '记下新 mtime：下一拍不再重读');
  assert.equal(h.evalCode('overlayDigest'), digest, '摘要没变');
  h.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(h.wc.injected.filter((s) => s.includes('window.revision')).length, 0, 'mtime 记过之后不重复核对');
  /* turn-stats.js 同理 */
  h.mtimes['turn-stats.js'] = 7;
  h.evalCode('hotReloadIfChanged()'); await flush();
  assert.equal(transfers(h.wc).length, 0);
  assert.equal(h.evalCode('turnStatsMtime'), 7);
});

test('[S5] after a renderer asset swap the persisted evidence carries the digests the main process now holds', async () => {
  const h = await booted();
  const loaded = () => JSON.parse(JSON.stringify(h.evalCode('mainRuntime.evidence().loaded.renderer')));
  assert.deepEqual(loaded(), { "overlay.js": sha('window.revision=1;'), "turn-stats.js": sha(h.turnStats) }, '启动时：内存里的这一份');
  h.reload(2); await flush();
  assert.deepEqual(loaded(), { "overlay.js": sha('window.revision=2;'), "turn-stats.js": sha(h.turnStats) }, '渲染端资产换新后（没有域换代）：读证据拿到的是换新后的摘要，不是停在上一次域换代那一刻的旧值');
  assert.equal(typeof h.evalCode('mainRuntime.persistEvidence'), 'function', '监督核把「重写证据」暴露给引导层：渲染端资产换新后引导层调它');
});
