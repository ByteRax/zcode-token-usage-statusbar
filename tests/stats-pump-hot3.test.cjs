'use strict';
/* 全面热更新 3.0 · 常驻 Python 服务的热切换（specs/hot-update-3.md §S4）：闭包登记驱动的升级、预热换新
 * （短时双实例）、旧实例迟到帧的纪元隔离、候选失败回退、内存受限走串行、退出回收候选。
 * 整份装载 inject-main.cjs，常驻子进程用替身（记录请求行、由用例决定何时回帧、kill 只打标记）。 */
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
const PUSH_HEAD = 'window.__zusageUpdate && window.__zusageUpdate(';
const base = (p) => path.basename(String(p));
function goodFrame(today) { return JSON.stringify({ recent: [{ sid: 'sid_a', requests: 3 }], session: { sid: 'sid_a' }, today: { requests: today } }) + '\n'; }

function harness(opts = {}) {
  const timers = new Map(), intervals = [], procs = [], injected = [], logs = [];
  const mtimes = {};            // 各内核文件的 mtime（缺省 1）；用例改它再推一拍热更检查
  const h = { timers, intervals, procs, injected, logs, mtimes, files: {}, closureFile: opts.closureFile === undefined ? null : opts.closureFile };
  const app = new EventEmitter(); app.getPath = () => FIXTURE;
  const quota = { noteSnapshotExtras() {}, setProviders() {}, credentialsChanged() {}, dispose() {}, sourcesConfig: () => [], tick() { return 0; },
    view() { return { active: false, byProvider: {}, sources: [] }; } };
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
  const wc = makeWc(1);
  const windows = [wc];
  const spawn = () => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = new EventEmitter();
    p.stdin.writable = true; p.lines = [];
    p.stdin.write = (s, cb) => { p.lines.push(String(s)); if (cb) cb(); };
    p.pid = 4000 + procs.length;   // 真实子进程有 pid：常驻状态记录要带它
    p.kill = () => { p.killed = true; };
    p.on("close", () => { p.closed = true; });   // 自己退了（用例发 close）的进程同样不在了
    procs.push(p); return p;
  };
  const sandbox = vm.createContext({ __dirname: FIXTURE, Buffer, URL, module: { exports: {} },
    console: { error: (...a) => logs.push(a.join(' ')), log: (...a) => logs.push(a.join(' ')), warn() {} },
    process: { uptime: () => 1, platform: process.platform, resourcesPath: FIXTURE, execPath: process.execPath,
      constrainedMemory: opts.constrainedMemory ? () => opts.constrainedMemory : undefined },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval() {},
    require(name) {
      if (name === "./account-core.cjs" || name === "./account-quota.cjs") return require(path.join(__dirname, "..", name));
      if (name === "./main-supervisor.cjs") return mainRuntime.supervisor();
      if (name === 'fs') return {
        readFileSync: p => p.endsWith('config.json') ? '{}' : p.endsWith('overlay.js') ? 'window.revision=1;'
          : p.endsWith('py-closure.json') ? (h.closureFile || '') : mainRuntime.isRuntimeModule(p) ? mainRuntime.readRuntimeModule(p) : '',
        statSync: (p) => ({ mtimeMs: mtimes[base(p)] || 1, size: 1 }), existsSync: () => false,
        watch: () => ({ on() {}, close() {} }), mkdirSync() {},
        writeFileSync: (p, d) => { h.files[base(p)] = String(d); },   // 常驻状态记录的原子写：临时名 → 改名
        renameSync: (a, b) => { h.files[base(b)] = h.files[base(a)]; delete h.files[base(a)]; },
      };
      if (name === 'child_process') return { spawn, execFile() {} };
      if (name === 'electron') return { app, webContents: { getAllWebContents: () => windows }, ipcMain: new EventEmitter() };
      if (name === './plugin-updater.cjs') return { createUpdater: () => ({ status: () => ({}), tick: async () => {}, request: async () => {} }) };
      if (name === './quota-client.cjs') return { resolveQuotaPaths: () => ({}), createQuotaClient: () => quota };
      return require(name);
    },
  });
  let id = 0;
  vm.runInContext(source, sandbox);
  h.evalCode = s => vm.runInContext(s, sandbox);
  h.api = sandbox.module.exports.__zusageTest;
  h.ps = () => h.api.statsState();
  h.pushes = () => injected.filter(s => s.startsWith(PUSH_HEAD)).map(s => JSON.parse(s.slice(PUSH_HEAD.length, s.lastIndexOf(')'))));
  h.query = () => h.evalCode('runQuery({ sids: ["sid_a"], scopes: [] })');
  h.tick = () => h.evalCode('pumpSync("checkScriptMtime")');   // 内核热更节拍里推常驻闭包检查的那一拍
  const runTimer = (ms, last) => { const hits = [...timers].filter(([, t]) => t.ms === ms); const entry = last ? hits.pop() : hits.shift(); assert.ok(entry, 'timer ' + ms + '; pending ' + JSON.stringify([...timers.values()].map(t => t.ms))); timers.delete(entry[0]); entry[1].fn(); };
  h.runTimer = (ms) => runTimer(ms, true);        // 同毫秒的多只里取最后登记的（最新的那只）
  h.runTimerFirst = (ms) => runTimer(ms, false);  // 取最早登记的那只
  h.json = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));   // 跨 realm 的数组／对象先展开再比
  h.pending = () => [...timers.values()].map(t => t.ms);
  h.alive = () => procs.filter(p => !p.killed && !p.closed).length;
  return h;
}
async function flush() { for (let i = 0; i < 16; i++) await Promise.resolve(); }
async function booted(opts) {
  const h = harness(opts);
  await flush();
  h.injected.length = 0;
  h.tick();   // 第一拍只记 stamp（与真实节拍一致：此后才有「变了」可比）
  return h;
}
const CLOSURE = JSON.stringify({ schema: 1, entry: 'zusage.py', files: ['zusage.py', 'token_pricing.py', 'usage_stats.py'] });

test('[P01] the resident upgrade watches the deployed closure: usage_stats.py alone triggers it when registered, and nothing happens without the registry', async () => {
  let h = await booted();
  assert.deepEqual(h.json(h.ps().pyClosure), ['zusage.py', 'token_pricing.py'], '没有登记：沿用只盯入口与价表的旧口径');
  h.mtimes['usage_stats.py'] = 2;
  h.tick();
  assert.equal(h.procs.length, 1, '未登记的文件不在监视面内（旧行为不变）');
  h = await booted({ closureFile: CLOSURE });
  assert.deepEqual(h.json(h.ps().pyClosure), ['zusage.py', 'token_pricing.py', 'usage_stats.py']);
  h.procs[0].stdout.emit('data', goodFrame(1));   // 启动预热的那笔先结清：旧实例空闲
  h.mtimes['usage_stats.py'] = 2;   // 只改被导入的模块，入口的 mtime 一动不动
  h.tick();
  assert.equal(h.procs.length, 2, '入口没 touch，常驻照样换新');
  h.procs[1].stdout.emit('data', goodFrame(8));
  assert.equal(h.ps().pyRes.epoch, 2);
  assert.equal(h.procs[0].killed, true, '旧实例空闲：立即回收');
  h.query();
  assert.ok(h.procs[1].lines.length >= 2, '新请求只走新实例');
  assert.equal(h.procs[0].lines.length, 1, '旧实例只收到过启动预热那一笔，之后再没被用到');
  // 登记清单本身变了（闭包新增文件）：只重记 stamp，不误判成「文件变了」
  h.closureFile = JSON.stringify({ schema: 1, entry: 'zusage.py', files: ['zusage.py', 'token_pricing.py', 'usage_stats.py', 'wb_usage.py'] });
  h.mtimes['py-closure.json'] = 2;            // 登记文件被重写（mtime 前进）才会被重读
  h.tick();
  assert.equal(h.procs.length, 2, '清单变化不是热更');
  assert.deepEqual(h.json(h.ps().pyClosure), ['zusage.py', 'token_pricing.py', 'usage_stats.py', 'wb_usage.py']);
});

test('[S4] warmed replacement: the candidate is spawned beside the old instance, routing switches only after its first valid frame, then the old one is retired', async () => {
  const h = await booted();
  assert.equal(h.ps().pyRes.epoch, 1);
  h.procs[0].stdout.emit('data', goodFrame(3));   // 启动预热那笔先结清（空 sids）
  h.query();                                  // 最近一次请求带 sids
  h.procs[0].stdout.emit('data', goodFrame(4));
  assert.equal(h.procs[0].lines.length, 2);
  assert.equal(h.ps().busy, false);
  h.mtimes['zusage.py'] = 2;
  h.tick();
  assert.equal(h.procs.length, 2, '短时双实例：旧实例没有被杀');
  assert.ok(!h.procs[0].killed);
  assert.ok(h.ps().pyCand, '候选在预热');
  const warm = JSON.parse(h.procs[1].lines[0]);
  assert.deepEqual(h.json(warm.sids), ['sid_a'], '候选收到的预热请求就是最近一次请求');
  assert.equal(warm.since, undefined, '预热不带 since：新内核给的是全量帧');
  /* 切换前旧实例照常服务：它的帧正常落缓存、正常推送 */
  const before = h.pushes().length;
  h.query();
  assert.equal(h.procs[0].lines.length, 3, '切换前新请求仍走旧实例');
  h.procs[0].stdout.emit('data', goodFrame(5));
  assert.equal(h.pushes().length, before + 1);
  assert.equal(h.pushes().at(-1).today.requests, 5);
  /* 候选的第一帧：切换 */
  h.procs[1].stdout.emit('data', goodFrame(6));
  assert.equal(h.ps().pyCand, null);
  assert.equal(h.ps().pyRes.epoch, 2);
  assert.equal(h.procs[0].killed, true, '旧实例没有在途请求：立即回收');
  assert.equal(h.alive(), 1, '同一时刻只有一个常驻在服务');
  assert.equal(h.pushes().length, before + 1, '预热帧只进缓存与补推基线，不推送');
  assert.equal(h.ps().lastGoodPayload.today.requests, 6, '补推基线是新内核的帧');
  h.query();
  assert.equal(h.procs[1].lines.length, 2, '之后的请求只走新实例');
  assert.equal(h.procs[0].lines.length, 3, '旧实例不再收到请求');
  const next = JSON.parse(h.procs[1].lines[1]);
  assert.equal(next.since, undefined, '夹具帧不带 rev：缓存里没有可附的 since');
  h.procs[1].stdout.emit('data', goodFrame(7));
  assert.equal(h.pushes().length, before + 2);
  assert.equal(h.pushes().at(-1).today.requests, 7);
  assert.ok(h.logs.some(l => /replaced by warmed instance/.test(l)), h.logs.join('\n'));
});

test('[S4/P02] a late frame from the retired instance never over the new instance: no push, no cache, no error notice, a retry is armed', async () => {
  const h = await booted();
  h.query();                                  // 旧实例上有一笔在途请求 Q1
  assert.equal(h.procs[0].lines.length, 2);
  h.mtimes['token_pricing.py'] = 2;
  h.tick();                                   // 候选预热（Q1 还在旧实例上）
  assert.equal(h.procs.length, 2);
  h.procs[1].stdout.emit('data', goodFrame(6));
  assert.equal(h.ps().pyRes.epoch, 2);
  assert.ok(!h.procs[0].killed, '旧实例还有在途请求：等它结算再回收');
  assert.equal(h.ps().busy, true);
  h.procs[0].stdout.emit('data', goodFrame(99));   // 旧实例对 Q1 的迟到回答
  assert.equal(h.ps().busy, false);
  assert.equal(h.pushes().filter(p => p.today && p.today.requests === 99).length, 0, '旧帧不推送');
  assert.equal(h.ps().statsError, null, '纪元过期的帧不是查询失败：不通告');
  assert.equal(h.ps().lastGoodPayload.today.requests, 6, '补推基线是新实例的帧');
  assert.ok(!h.procs[0].killed, '旧实例还有一笔在途（启动预热那笔）：等它结算');
  h.procs[0].stdout.emit('data', goodFrame(98));   // 旧实例的最后一笔在途结算
  assert.equal(h.pushes().filter(p => p.today && p.today.requests === 98).length, 0, '同样是旧帧：不推送');
  assert.equal(h.procs[0].killed, true, '在途全部结算完旧实例回收');
  assert.equal(h.alive(), 1);
  assert.ok(h.pending().includes(300), '被丢弃的这一帧安排了补拍');
  h.query();
  assert.equal(h.procs[1].lines.length, 2, '之后的请求只走新实例');
});

test('[S4/P02] a frame from another protocol is not a valid first frame: the candidate is released, the old instance keeps serving, nothing is pushed or cached', async () => {
  const h = await booted();
  let serving = h.procs[0];
  serving.stdout.emit('data', goodFrame(1));   // 启动预热那笔先结清
  h.query(); serving.stdout.emit('data', goodFrame(2));   // 旧实例空闲、留有最近一次请求
  const pushes0 = h.pushes().length;
  assert.equal(serving.lines.length, 2);
  /* 真实会出现的别协议行：性能实例的 stale 自报、新协议的握手帧、数组、字段形状不对、空对象 */
  const foreign = ['{"zusage_stale":1}\n', '{"ready":true,"proto":2}\n', '[]\n', '{"recent":"not-a-list"}\n', '{}\n'];
  let round = 0;
  for (const line of foreign) {
    round++;
    const n = h.procs.length;
    h.mtimes['zusage.py'] = round + 1;
    h.tick();                                   // 闭包变了：起候选
    assert.equal(h.procs.length, n + 1, '第 ' + round + ' 轮恰好起一个候选');
    const cand = h.procs[n];
    assert.equal(h.ps().pyCand && h.ps().pyCand.state.proc, cand, '候选在预热');
    const servingEpoch = h.ps().pyRes.epoch;
    const sent0 = serving.lines.length;
    h.query();                                  // 预热期间请求照常走在用实例
    assert.equal(serving.lines.length, sent0 + 1);
    serving.stdout.emit('data', goodFrame(30 + round));
    const pushes = h.pushes().length;
    assert.equal(pushes, pushes0 + round, '在用实例的帧照常推送');
    cand.stdout.emit('data', line);             // 候选回了别的协议的行
    assert.equal(h.ps().pyCand, null, '候选没留在预热态');
    assert.equal(h.ps().pyRes.epoch, servingEpoch, '没有切换：在用实例还是原来那个');
    assert.equal(h.ps().pyRes.proc, serving);
    assert.equal(cand.killed, true, '读不懂的候选被释放');
    assert.ok(!serving.killed, '旧实例继续服务');
    assert.equal(h.pushes().length, pushes, '别的协议的行不推送');
    assert.equal(h.ps().lastGoodPayload.today.requests, 30 + round, '补推基线没有被它覆盖');
    assert.equal(h.ps().statsError, null, '候选读不懂不是查询失败：不通告');
    assert.ok(h.logs.some(l => l.includes('incompatible first frame')), '点名是协议不兼容：' + h.logs.join('\n'));
    assert.ok(h.pending().includes(1000), '退避 1s 后重试预热');
    assert.equal(h.alive(), 1);
    h.runTimer(1000);                           // 重试：这次是读得懂的快照 → 切换
    assert.equal(h.procs.length, n + 2, '重试又起一个候选');
    const good = h.procs[n + 1];
    good.stdout.emit('data', goodFrame(40 + round));
    assert.equal(h.ps().pyRes.epoch, 2 * round + 1, '第 ' + round + ' 轮重试后换新成功（每轮恰好起过两个进程：读不懂的候选与接任者）');
    assert.equal(h.ps().pyRes.proc, good);
    assert.equal(h.ps().lastGoodPayload.today.requests, 40 + round);
    assert.equal(serving.killed, true, '换下的是还在服务的那个旧实例：空闲即回收');
    assert.equal(h.alive(), 1);
    assert.equal(h.pushes().length, pushes, '预热帧只进缓存与补推基线，不推送');
    serving = good;
  }
  assert.equal(round, foreign.length);
});

test('[S4/P02] after the successor has died a late frame from the retired instance is still stale: no cache, no push, no failure notice', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', goodFrame(1)); // 启动预热那笔先结清
  h.query();                                    // 旧实例上只剩 Q1 在途
  h.mtimes['zusage.py'] = 2; h.tick();
  h.procs[1].stdout.emit('data', goodFrame(6)); // 候选首帧：切换；旧实例还有 Q1 在途，等它结算
  assert.equal(h.ps().pyRes.epoch, 2);
  assert.ok(!h.procs[0].killed);
  h.procs[1].emit('close', 1, null);            // 接任者随后就崩：此刻没有在用实例
  assert.equal(h.ps().pyRes, null);
  const pushes = h.pushes().length;
  h.procs[0].stdout.emit('data', goodFrame(99));   // 已退役的旧实例对 Q1 的迟到回答
  assert.equal(h.ps().lastGoodPayload.today.requests, 6, '没有在用实例也不让退役实例的帧覆盖补推基线');
  assert.equal(h.pushes().length, pushes, '不推送');
  assert.equal(h.ps().statsError, null, '也不当作查询失败通告');
  assert.equal(h.procs[0].killed, true, '这笔结算完旧实例回收');
  h.runTimer(1000);                             // 接任者生下来 30 秒内就崩：退避 1s 后重启，起新的
  assert.equal(h.alive(), 1);
  assert.equal(h.ps().pyRes.epoch, 3);
});

test('[S4/P02] a retired instance reaped with a request still in flight settles as stale: a re-shoot is armed, no failure is announced', async () => {
  const h = await booted();
  h.query();                                    // 旧实例上 Q1 在途
  h.mtimes['zusage.py'] = 2; h.tick();
  h.procs[1].stdout.emit('data', goodFrame(6)); // 切换；旧实例带着 Q1 等结算
  const pushes = h.pushes().length;
  h.runTimer(16000);                            // 排水超时：旧实例被回收，Q1 空结算
  assert.equal(h.procs[0].killed, true);
  assert.equal(h.ps().statsError, null, '不是查询失败：新实例在服务，不通告');
  assert.equal(h.pushes().length, pushes);
  assert.equal(h.ps().lastGoodPayload.today.requests, 6);
  assert.ok(h.pending().includes(300), '被丢弃的这一笔安排了补拍');
  assert.equal(h.alive(), 1);
});

test('[S4] a candidate that dies before its first frame is released; the old instance keeps serving and a retry is scheduled; three failures fall back to a serial restart', async () => {
  const h = await booted();
  h.mtimes['zusage.py'] = 2;
  h.tick();
  assert.equal(h.procs.length, 2);
  h.procs[1].emit('close', 1, null);          // 候选自己退了
  assert.equal(h.ps().pyCand, null);
  assert.ok(!h.procs[0].killed, '旧实例继续服务');
  assert.equal(h.ps().pyRes.epoch, 1);
  assert.equal(h.ps().pyFail, 0, '候选的失败不记到在用实例头上');
  assert.ok(h.pending().includes(1000), '退避 1s 后重试');
  h.query();
  assert.equal(h.procs[0].lines.length, 2, '退避期间请求照常走旧实例');
  h.runTimer(1000);
  assert.equal(h.procs.length, 3, '第二次预热');
  h.procs[1].emit('close', 1, null);
  h.procs[2].emit('close', 1, null);
  assert.equal(h.ps().pyCand, null, '已结束的候选不再算在途');
  h.runTimer(2000);                           // 第二次失败后的退避
  assert.equal(h.procs.length, 4, '第三次预热');
  h.procs[3].stdout.emit('data', '{"error":"import failed"}\n');   // 第三次：坏帧
  assert.equal(h.procs[3].killed, true, '坏帧的候选被释放');
  assert.equal(h.procs[0].killed, true, '连败三次：退回串行重启（停旧）');
  assert.equal(h.ps().pyRes, null);
  assert.equal(h.ps().pyCand, null);
  h.runTimer(0);                              // slotRestart：起新的
  assert.equal(h.procs.length, 5);
  assert.equal(h.ps().pyRes.epoch, 5);
});

test('[S4/P03] constrained memory takes the serial path: the old instance is stopped first and the new one starts after it', async () => {
  const h = await booted({ constrainedMemory: 256 * 1024 * 1024 });
  h.mtimes['zusage.py'] = 2;
  h.tick();
  assert.equal(h.procs.length, 1, '内存受限：不起第二个实例');
  assert.equal(h.procs[0].killed, true);
  assert.equal(h.ps().pyRes, null);
  h.runTimer(0);
  assert.equal(h.procs.length, 2);
  assert.equal(h.ps().pyRes.epoch, 2);
  assert.equal(h.alive(), 1);
});

test('[S4] quitting while a candidate is warming reclaims both processes; draining defers the retry instead of losing it', async () => {
  const h = await booted();
  h.mtimes['zusage.py'] = 2;
  h.tick();
  assert.equal(h.procs.length, 2);
  h.evalCode('disposePluginOnQuit()');
  assert.equal(h.procs[0].killed, true);
  assert.equal(h.procs[1].killed, true, '预热中的候选随插件退出一起回收');
  assert.equal(h.ps(), undefined, '退出后泵域已释放：接缝回 undefined');
  assert.equal(h.alive(), 0, 'quitting leaves no resident behind');
});

test('[S4/P02] a query that times out while a candidate warms is still announced as no response: the instance was not superseded', async () => {
  const h = await booted();
  h.query();                                  // 旧实例在途
  h.mtimes['zusage.py'] = 2;
  h.tick();
  assert.equal(h.procs.length, 2);
  h.runTimerFirst(15000);                     // 旧实例上这笔请求的超时哨兵（候选的预热超时也是 15000ms，取先登记的这只）
  assert.equal(h.pushes().length, 1);
  assert.equal(h.pushes()[0].stats_error.message, 'no response', '在用实例自己的超时是真正的失败');
  assert.equal(h.procs[0].killed, true);
  assert.equal(h.procs[1].killed, true, '停常驻时预热候选一并收掉，不留第二个实例');
  assert.equal(h.alive(), 0);
  h.runTimer(0);
  assert.equal(h.alive(), 1, '重启后只有一个常驻');
});

test('[T04] py-state.json records the turning points, and a closure change restarts the resident after a one-shot fallback', async () => {
  const h = await booted();
  const state = () => JSON.parse(h.files['py-state.json'] || 'null');
  assert.equal(state().reason, 'resident', '在用实例换人即落一笔');
  assert.equal(state().mode, 'resident');
  assert.equal(state().epoch, 1);
  assert.ok(state().at > 0 && state().pid === h.procs[0].pid, '带时刻与在用实例的进程号');
  const writes0 = Object.keys(h.files).length;
  h.query(); h.procs[0].stdout.emit('data', goodFrame(1)); h.tick();
  assert.equal(Object.keys(h.files).length, writes0, '不是心跳：平常查询与节拍不写');
  /* 候选连败三次 → 串行重启（停旧起新） */
  h.mtimes['zusage.py'] = 2; h.tick();
  h.procs[1].emit('close', 1, null); h.runTimer(1000);
  h.procs[2].emit('close', 1, null); h.runTimer(2000);
  h.procs[3].stdout.emit('data', '{"error":"import failed"}\n');
  assert.equal(h.ps().pyRes, null);
  assert.equal(state().resident, false, '旧实例已为串行重启停掉、新的还没起（最后一笔是有意停掉：candidate-exhausted 那笔已被它覆盖）');
  assert.ok(h.logs.some((l) => l.includes('falling back to a serial restart')), h.logs.join('\n'));
  assert.equal(h.procs[0].killed, true);
  h.runTimer(0);
  assert.equal(h.procs.length, 5);
  assert.equal(state().reason, 'resident', '新字节的在用实例起来了');
  assert.equal(state().epoch, 5);
  /* 新字节的在用实例连着早退：逐次记，第三次落回一次性查询 */
  h.procs[4].emit('close', 1, null);
  assert.deepEqual([state().reason, state().failures, state().mode], ['exit', 1, 'resident']);
  h.runTimer(1000);
  h.procs[5].emit('close', 1, null);
  assert.deepEqual([state().reason, state().failures, state().mode], ['exit', 2, 'resident']);
  h.runTimer(2000);
  h.procs[6].emit('close', 1, null);
  assert.deepEqual([state().reason, state().failures, state().mode, state().resident], ['fallback', 3, 'oneshot', false], '部署工具据此判定失败并联动恢复');
  assert.equal(h.ps().pyRes, null);
  assert.equal(h.pending().includes(0), false, '回退后不再安排常驻重启');
  /* 闭包又变了（回滚到好字节或修复）：上一轮的不稳定判定属于旧字节，清掉重试——否则常驻永远回不来 */
  h.mtimes['zusage.py'] = 3; h.tick();
  assert.equal(h.procs.length, 8, '一次性回退中闭包变化也重新预热');
  assert.equal(h.ps().pyRes.epoch, 8);
  assert.deepEqual([state().reason, state().failures, state().mode, state().resident], ['resident', 0, 'resident', true]);
  assert.ok(h.logs.some((l) => l.includes('restarting resident python after one-shot fallback')), h.logs.join('\n'));
  /* 坏字节再次连败：照样落回一次性回退（不会崩不停） */
  h.procs[7].emit('close', 1, null); h.runTimer(1000);
  h.procs[8].emit('close', 1, null); h.runTimer(2000);
  h.procs[9].emit('close', 1, null);
  assert.deepEqual([state().reason, state().mode], ['fallback', 'oneshot']);
  /* 没有变化时不重试：下一拍不起新进程 */
  h.tick();
  assert.equal(h.procs.length, 10);
  /* 有意停掉（空闲回收）：记一笔，不算失败 */
  const k = await booted();
  k.procs[0].stdout.emit('data', goodFrame(1));
  k.evalCode('stopResident()');
  assert.deepEqual([JSON.parse(k.files['py-state.json']).reason, JSON.parse(k.files['py-state.json']).failures], ['stopped', 0]);
});

test('[B03] 50 warmed upgrades in one process: exactly one live resident after each, timers bounded, quit reclaims it', async () => {
  const h = await booted();
  h.procs[0].stdout.emit('data', goodFrame(0));   // 启动预热那笔结清：旧实例空闲
  const baseline = h.pending().slice().sort((a, b) => a - b);
  assert.ok(baseline.length > 0, '基线里本来就有排程中的定时器（空闲回收等）');
  for (let k = 1; k <= 50; k++) {
    h.mtimes['zusage.py'] = k + 1;
    h.tick();                                   // 闭包变了：起候选
    assert.equal(h.procs.length, k + 1, '第 ' + k + ' 次换新恰好起一个新进程');
    const cand = h.procs[k];
    assert.equal(h.alive(), 2, '短时双实例');
    cand.stdout.emit('data', goodFrame(k));     // 候选首帧：切换，旧实例空闲立即回收
    assert.equal(h.ps().pyRes.epoch, k + 1);
    assert.equal(h.alive(), 1, '第 ' + k + ' 次换新后只有一个常驻在服务');
    assert.equal(h.procs[k - 1].killed, true);
    assert.ok(!cand.killed, '新实例没有被误回收');
    assert.deepEqual(h.pending().slice().sort((a, b) => a - b), baseline, '第 ' + k + ' 次换新后排程中的定时器与基线逐只相同，不累积');
  }
  assert.equal(h.alive(), 1);
  assert.equal(h.ps().pyCand, null);
  /* 请求照常只走最新的那一个 */
  h.query();
  assert.equal(h.procs[50].lines.length, 2);
  assert.ok(h.procs.slice(0, 50).every((p) => p.killed), '被换下的 50 个实例全部回收');
  assert.ok(h.procs.slice(0, 50).every((p) => p.lines.length === 1 && Array.isArray(JSON.parse(p.lines[0]).sids)), '每个被换下的实例只收到过自己那笔预热请求');
  assert.equal(new Set(h.procs.map((p) => p.pid)).size, h.procs.length, '50 次换新没有复用进程对象');
  h.evalCode('disposePluginOnQuit()');
  assert.equal(h.alive(), 0, '退出后不留常驻');
  assert.equal(h.pending().length, 0);
});

