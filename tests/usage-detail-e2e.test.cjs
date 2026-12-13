'use strict';
// 统计详情中心跨层端到端（真实 Python zusage.py × 冷文件 handleUsageDetailRequest/usageDetailLocal）。
// 切片方式仿 tests/inject-usage-detail.test.cjs，但 spawn 指向真实解释器与本树 zusage.py；
// 合成库由 tests/helpers/usage_detail_e2e_fixture.py 造（多会话/子代理/多 provider/turn_usage 部分缺行），
// 子进程用 ZCODE_SESSION_DB_PATH + HOME 指向临时目录，零接触真实库（G6）。
// 断言一律按 usage-detail-query.md（git 历史） §7：timeout/too_large/spawn_failed/bad_output/busy/internal
// 的 status 为 "error"（IPC 修复轮 70c91c31 已合入本树并对齐）。
const test = require('node:test');
const { after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');
const { pathToFileURL } = require('url');
const { sliceInject } = require('./helpers/overlay-extract.cjs');

const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === 'win32' ? 'python' : 'python3');
const ROOT = path.resolve(__dirname, '..');
/* 宿主页夹具：窗口 URL 与 resourcesPath 必须同盘、带盘符（同 tests/inject-quota-detail.test.cjs 的 FX 写法，
 * tests/test_fixture_portability.py 守护：不手写无盘符的 file:///…） */
const FX = process.platform === 'win32' ? path.resolve(path.sep, 'client') : '/client';
const HOST_PAGE = pathToFileURL(path.join(FX, 'resources', 'app', 'out', 'renderer', 'index.html')).href;
const ZUSAGE_PY = path.join(ROOT, 'zusage.py');
const FIXTURE = path.join(__dirname, 'helpers', 'usage_detail_e2e_fixture.py');
const ROOT_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-detail-e2e-'));
const DB_SMALL = path.join(ROOT_TMP, 'small.sqlite');
const DB_BIG = path.join(ROOT_TMP, 'big.sqlite');
const TIMINGS_FILE = path.join(ROOT_TMP, 'timings.json');

const avail = cp.spawnSync(PY, ['-c', 'import sqlite3; print("ok")'], { encoding: 'utf8', timeout: 15000 });
const PY_OK = avail.status === 0;

/* 实现在 domain-usage-detail.cjs（主进程业务域）：一段切片取全部常量、在途表、窗口清理与两个处理器 */
const UD_SOURCE = sliceInject('const USAGE_DETAIL_KEYS', '\nmodule.exports = {', { file: 'domain-usage-detail.cjs' });
const REMOTE_IDENTITY_RE = /^remote:(?:ssh|wsl|docker|server):/;

/* 内核以模块方式启动（python -m zusage，工作目录＝内核所在目录）：桩脚本得叫 zusage.py，各占一个目录 */
const STUB_BIG = path.join(ROOT_TMP, 'stub_big', 'zusage.py');
const STUB_BAD = path.join(ROOT_TMP, 'stub_bad', 'zusage.py');
const STUB_SLOW = path.join(ROOT_TMP, 'stub_slow', 'zusage.py');
for (const stub of [STUB_BIG, STUB_BAD, STUB_SLOW]) fs.mkdirSync(path.dirname(stub));
fs.writeFileSync(STUB_BIG, 'import sys\nsys.stdout.write("x" * (5 * 1024 * 1024))\nsys.stdout.flush()\n');
fs.writeFileSync(STUB_BAD, 'import sys\nsys.stdout.write("not json at all")\nsys.stderr.write("secret-token=abc\\n")\n');
fs.writeFileSync(STUB_SLOW, 'import sys, time\nsys.stderr.write("busy-stub-secret\\n")\ntime.sleep(0.6)\nsys.stdout.write(\'{"v":1,"ok":true,"status":"ready","items":[],"asOfMs":1}\\n\')\n');

function buildDb(dbPath, bigRows) {
  const args = [FIXTURE, dbPath];
  if (bigRows) args.push('--big', String(bigRows));
  const r = cp.spawnSync(PY, args, { encoding: 'utf8', timeout: 240000 });
  if (r.status !== 0) throw new Error('fixture failed: ' + (r.stderr || r.stdout));
  return r;
}

const UD_WARNINGS = new Set(['range_clamped', 'groups_truncated', 'unlinked_sessions', 'turn_fallback', 'cost_fuzzy', 'partial_sessions', 'index_unknown_fullscan']);
const plain = (x) => JSON.parse(JSON.stringify(x));   // 沙箱 realm 对象转宿主 realm 再 deepEqual（跨原型严格比较会假失败）
const timings = [];
let seq = 0;

function mkEnv({ dbPath, hostEnv, zusage } = {}) {
  const deliveries = [], spawned = [], pending = new Map();
  const sandbox = {
    Buffer, Map, JSON, Object, String, Math, Promise, Array,
    setTimeout, clearTimeout,
    deliverPluginRequest: (w, id, result) => {
      deliveries.push({ id, result: { ...result } });
      const p = pending.get(id);
      if (p) { pending.delete(id); p({ id, result }); }
    },
    spawn: (exe, args, opts) => {
      /* HOME 与 USERPROFILE 一并指向夹具：Windows 的 Path.home() 只认后者，只设 HOME 时子进程仍会读到
       * 真实用户目录下的插件配置（用量库已由 ZCODE_SESSION_DB_PATH 钉死） */
      const env = Object.assign({}, process.env, { HOME: ROOT_TMP, USERPROFILE: ROOT_TMP, PYTHONUTF8: '1' },
        dbPath ? { ZCODE_SESSION_DB_PATH: dbPath } : {}, hostEnv || {});
      const child = cp.spawn(exe, args, Object.assign({}, opts, { env }));
      spawned.push(child);
      return child;
    },
    pythonArgv: () => ({ exe: PY, pre: [], source: 'stub', epoch: 0 }),
    ZUSAGE: zusage || ZUSAGE_PY,
    REMOTE_IDENTITY_RE,
    quotaClient: { detailEpoch: () => 42 },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(UD_SOURCE, sandbox);
  const target = { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 7 };
  const send = (req, label) => new Promise((resolve) => {
    const t0 = Date.now();
    pending.set(req.requestId, (d) => {
      timings.push({ label: label || req.action, ms: Date.now() - t0, status: d.result.status, reason: d.result.reason });
      resolve(d.result);
    });
    sandbox.handleUsageDetailRequest(req, target);
  });
  return { sandbox, send, deliveries, spawned, target };
}

const req7 = (over) => Object.assign({
  action: 'usage-detail-requests', requestId: 'zusage-e2e-' + (++seq), view: 'requests',
  scope: { kind: 'session', sessionId: 's1' }, filters: {}, limit: 50, cursor: null,
}, over);

const SEVEN_VIEWS = [
  ['overview', { scope: { kind: 'session', sessionId: 's1' } }, 'local:session:s1'],
  ['requests', { scope: { kind: 'session', sessionId: 's1' } }, 'local:session:s1'],
  ['models', { scope: { kind: 'all_projects' } }, 'local:all_projects:'],
  ['sessions', { scope: { kind: 'all_projects' } }, 'local:all_projects:'],
  ['projects', { scope: { kind: 'all_projects' } }, 'local:all_projects:'],
  ['cost', { scope: { kind: 'all_projects' } }, 'local:all_projects:'],
  ['turns', { scope: { kind: 'session', sessionId: 's1' } }, 'local:session:s1'],
];

test('fixture builds synthetic databases (small + 100k perf)', { skip: !PY_OK, timeout: 300000 }, () => {
  buildDb(DB_SMALL, 0);
  buildDb(DB_BIG, 100000);
  assert.ok(fs.existsSync(DB_SMALL) && fs.existsSync(DB_BIG));
});

test('chart travels through the main bridge to real Python in four scopes and drills into its pinned turn', { skip: !PY_OK, timeout: 30000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL });
  const scopes = [
    [{ kind: 'turn', sessionId: 's1', chartTurnId: 't9' }, 'local:turn:s1'],
    [{ kind: 'session', sessionId: 's1' }, 'local:session:s1'],
    [{ kind: 'today' }, 'local:today:'],
    [{ kind: 'project', directory: '/proj', projectId: 'proj' }, 'local:project:/proj'],
    [{ kind: 'all_projects' }, 'local:all_projects:'],
  ];
  let turn;
  for (const [scope, key] of scopes) {
    const res = await env.send(req7({ action: 'usage-detail-chart', view: 'chart', scope }));
    assert.equal(res.ok, true, key);
    assert.equal(res.scopeKey, key);
    assert.ok(res.items.length > 0, key);
    assert.ok(res.items.every(row => row.bucketStartMs < row.bucketEndMs));
    if (scope.kind === 'turn') turn = res;
  }
  const row = turn.items[0];
  const drill = await env.send(req7({ action: 'usage-detail-requests', view: 'requests',
    scope: { kind: 'turn', sessionId: 's1', chartTurnId: turn.meta.turnId },
    filters: { chartRange: true, fromMs: row.bucketStartMs, toMs: Math.min(row.bucketEndMs, turn.meta.windowEndMs),
      model: row.modelId, provider: row.providerId } }));
  assert.equal(drill.ok, true);
  assert.equal(drill.meta.turnId, turn.meta.turnId);
  assert.equal(drill.items.length, row.requests);
  assert.ok(drill.items.every(item => item.modelId === row.modelId && item.providerId === row.providerId));
});

test('project chart and detail preserve a trailing-space path through the main bridge and Python', { skip: !PY_OK, timeout: 30000 }, async () => {
  const dbPath = path.join(ROOT_TMP, 'spaces.sqlite');
  buildDb(dbPath, 0);
  const setup = cp.spawnSync(PY, ['-c',
    'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]);'
    + 'c.execute("UPDATE session SET directory=? WHERE id IN (?,?)",("/proj ","s1","sess_subagent_1"));'
    + 'c.execute("UPDATE session SET directory=?, project_id=? WHERE id=?",("/proj","proj","s2"));'
    + 'c.commit();c.close()', dbPath], { encoding: 'utf8', timeout: 20000 });
  assert.equal(setup.status, 0, setup.stderr);
  const env = mkEnv({ dbPath });
  const scope = { kind: 'project', directory: '/proj ', projectId: 'proj' };
  const chart = await env.send(req7({ action: 'usage-detail-chart', view: 'chart', scope }));
  assert.equal(chart.ok, true);
  assert.equal(chart.scopeKey, 'local:project:/proj ');
  const exactScope = { ...scope, chartProjectExact: true };
  const requests = await env.send(req7({ scope: exactScope, filters: { chartRange: true }, limit: 100 }));
  assert.equal(requests.ok, true);
  assert.equal(requests.scopeKey, 'local:project:/proj ');
  assert.ok(requests.items.length > 0);
  assert.ok(requests.items.every(row => row.sessionId === 's1' || row.sessionId === 'sess_subagent_1'));
  const overview = await env.send(req7({ action: 'usage-detail-overview', view: 'overview', scope: exactScope }));
  assert.equal(overview.ok, true);
  assert.equal(overview.scopeKey, 'local:project:/proj ');
});

test('seven views first page: envelope shape, requestId/scopeKey stamp, warnings enum (real python)', { skip: !PY_OK, timeout: 120000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL });
  for (const [view, over, wantScopeKey] of SEVEN_VIEWS) {
    const req = req7(Object.assign({ action: 'usage-detail-' + view, view }, over));
    const res = await env.send(req, view + '@small');
    assert.equal(res.v, 1, view + ' v===1');
    assert.equal(res.ok, true, view + ' ok===true');
    assert.ok(['ready', 'partial', 'empty'].includes(res.status), view + ' status 枚举: ' + res.status);
    assert.equal(res.requestId, req.requestId, view + ' requestId 回显');
    assert.equal(res.scopeKey, wantScopeKey, view + ' scopeKey 盖章');
    assert.equal(typeof res.asOfMs, 'number', view + ' asOfMs 数值');
    assert.equal(Array.isArray(res.items), true, view + ' items 数组');
    assert.ok(res.items.length > 0, view + ' 夹具内应有数据（got ' + res.items.length + '）');
    assert.equal(Array.isArray(res.warnings), true, view + ' warnings 数组');
    for (const w of res.warnings) assert.ok(UD_WARNINGS.has(w), view + ' warnings 全枚举: ' + w);
    if (res.items.length) {
      const it = res.items[0];
      assert.equal(it !== null && typeof it === 'object', true, view + ' items 行是对象');
      for (const k of Object.keys(it)) assert.ok(/^[A-Za-z][A-Za-z0-9_]*$/.test(k), view + ' items 键名形状: ' + k);
    }
    if (view === 'requests') {
      assert.ok(res.items.every((it) => typeof it.sessionId === 'string' && typeof it.total === 'number'), 'requests 行含 session_id/turn_id 元数据（DEC-13）');
    }
    if (view === 'turns') {
      assert.ok(res.items.every((it) => typeof it.turnId === 'string'), 'turns 行带 turn_id');
    }
  }
  // project scope 锚点：目录归一命中 /proj 的主会话 + 子代理（父 s1 直系一层）
  const pj = await env.send(req7({ action: 'usage-detail-sessions', view: 'sessions', scope: { kind: 'project', directory: '/proj' } }), 'sessions@project');
  assert.equal(pj.ok, true);
  assert.ok(pj.items.length >= 2, 'project scope 至少含 s1 + 子代理会话（got ' + pj.items.length + '）');
  assert.equal(pj.scopeKey, 'local:project:/proj');
});

test('requests keyset paging: no overlap/loss; new completed row mid-gap does not leak into page 2 (pinned window)', { skip: !PY_OK, timeout: 120000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL });
  const q = { action: 'usage-detail-requests', view: 'requests', scope: { kind: 'session', sessionId: 's1' }, filters: {}, limit: 50, cursor: null };
  const page1 = await env.send(req7(Object.assign({ requestId: 'zusage-e2e-p1' }, q)), 'requests-page1');
  assert.equal(page1.status, 'ready');
  assert.equal(page1.items.length, 50);
  assert.equal(page1.totalCount, 61, 'requests×session 首页有界 COUNT（60 翻页行 + t9a）');
  assert.equal(typeof page1.nextCursor, 'string', '满页给 nextCursor');
  // 翻页间隙插入一条更新的完成行（仍在钉住的窗口内）
  const r = cp.spawnSync(PY, ['-c',
    'import sqlite3,sys,time;con=sqlite3.connect(sys.argv[1]);n=int(time.time()*1000);'
    + 'con.execute("INSERT INTO model_usage (id,session_id,turn_id,trace_id,query_source,provider_id,model_id,status,started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,input_tokens,output_tokens,reasoning_tokens,cache_creation_input_tokens,cache_read_input_tokens,computed_total_tokens) VALUES (\'rNEW\',\'s1\',\'pX\',NULL,\'main_turn\',\'zhipu\',\'glm-5.3\',\'completed\',?,?,?,2000,400,10,20,1,0,0,30)",(n-2400,n-2200,n-2000));'
    + 'con.commit();con.close()',
    DB_SMALL], { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  const page2 = await env.send(req7({
    requestId: 'zusage-e2e-p2', scope: { kind: 'session', sessionId: 's1' }, filters: {}, limit: 50,
    cursor: page1.nextCursor,
  }), 'requests-page2');
  assert.equal(page2.ok, true, '续页成功（cursor 未变筛选）');
  const ids1 = page1.items.map((it) => it.id);
  const ids2 = page2.items.map((it) => it.id);
  assert.equal(ids2.length, 11, '第二页 11 行（r0049..r0059）');
  assert.equal(page2.nextCursor, null, '非满页 nextCursor null');
  const overlap = ids1.filter((x) => ids2.includes(x));
  assert.deepEqual(overlap, [], '两页无重复');
  const union = new Set(ids1.concat(ids2));
  assert.equal(union.size, 61, '并集 = 预期 61 行');
  assert.equal(ids2.includes('rNEW'), false, '间隙新行不漏进续页（窗口钉住）');
  for (let i = 49; i < 60; i++) assert.ok(union.has('r' + String(i).padStart(4, '0')), 'r' + String(i).padStart(4, '0') + ' 在并集里');
});

test('cursor tampering → unavailable/cursor_stale (python-side defense)', { skip: !PY_OK, timeout: 60000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL });
  const q = { action: 'usage-detail-requests', view: 'requests', scope: { kind: 'session', sessionId: 's1' }, filters: {}, limit: 50, cursor: null };
  const page1 = await env.send(req7(Object.assign({ requestId: 'zusage-e2e-t1' }, q)), 'requests-page1-tamper');
  const cur = JSON.parse(page1.nextCursor);
  cur.f = 'deadbeefdead';
  const page2 = await env.send(req7({
    requestId: 'zusage-e2e-t2', scope: { kind: 'session', sessionId: 's1' }, filters: {}, limit: 50,
    cursor: JSON.stringify(cur),
  }), 'requests-page2-tampered');
  assert.equal(page2.ok, false);
  assert.equal(page2.status, 'unavailable');
  assert.equal(page2.reason, 'cursor_stale');
  assert.equal(page2.requestId, 'zusage-e2e-t2');
  // R4-A/C：游标 endMs 超安全整数上界 → Python 侧 bad_request（绝不落 internal）
  const hugeEnd = JSON.parse(page1.nextCursor);
  hugeEnd.endMs = 1e20;
  const pageHuge = await env.send(req7({
    requestId: 'zusage-e2e-t3', scope: { kind: 'session', sessionId: 's1' }, filters: {}, limit: 50,
    cursor: JSON.stringify(hugeEnd),
  }), 'requests-page2-huge-endMs');
  assert.equal(pageHuge.ok, false);
  assert.equal(pageHuge.reason, 'bad_request');
});

test('unavailable family: scope_unknown / db_missing / unsupported_host (host gate reads ZUSAGE_HOST)', { skip: !PY_OK, timeout: 90000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL });
  const missing = await env.send(req7({ requestId: 'zusage-e2e-u1', scope: { kind: 'session', sessionId: 'sess_missing' } }), 'scope_unknown');
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'scope_unknown');
  const noDb = mkEnv({ dbPath: path.join(ROOT_TMP, 'nope', 'missing.sqlite') });
  const dbMiss = await noDb.send(req7({ requestId: 'zusage-e2e-u2' }), 'db_missing');
  assert.equal(dbMiss.ok, false);
  assert.equal(dbMiss.reason, 'db_missing');
  const wb = mkEnv({ dbPath: DB_SMALL, hostEnv: { ZUSAGE_HOST: 'workbuddy' } });
  const host = await wb.send(req7({ requestId: 'zusage-e2e-u3' }), 'unsupported_host');
  assert.equal(host.ok, false);
  assert.equal(host.reason, 'unsupported_host');
});

test('main-process short replies do not reach python: view/suffix mismatch → bad_request, zero spawn', { skip: !PY_OK, timeout: 30000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL });
  const bad = await env.send(req7({ requestId: 'zusage-e2e-b1', view: 'overview', action: 'usage-detail-requests', scope: { kind: 'today' } }));
  assert.deepEqual(plain(bad), { ok: false, status: 'bad_request', reason: 'bad_request' });
  assert.equal(env.spawned.length, 0, '不经 Python');
  // 未知后缀静默忽略（无回执）：不经 send（不会有回执可等），直调 handler 后核对投递表
  env.sandbox.handleUsageDetailRequest(req7({ requestId: 'zusage-e2e-b2', action: 'usage-detail-trendX', view: 'trendX', scope: { kind: 'today' } }), env.target);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(env.deliveries.filter((d) => d.id === 'zusage-e2e-b2').length, 0, '未知后缀无回执');
});

test('error family via stub python: too_large (stdout >4MB) — stderr drained, reason enumerated, status per §7', { skip: !PY_OK, timeout: 60000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL, zusage: STUB_BIG });
  const res = await env.send(req7({ requestId: 'zusage-e2e-e1' }), 'too_large@stub');
  assert.equal(res.reason, 'too_large');
  assert.equal(JSON.stringify(res).indexOf('secret'), -1);
  assert.equal(res.status, 'error');   // 规格 §7；现实现 unavailable → 预期红，待 IPC 修复轮合入后转绿
});

test('error family via stub python: bad_output (unparsable stdout) — status per §7', { skip: !PY_OK, timeout: 60000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL, zusage: STUB_BAD });
  const res = await env.send(req7({ requestId: 'zusage-e2e-e2' }), 'bad_output@stub');
  assert.equal(res.reason, 'bad_output');
  assert.equal(JSON.stringify(res).indexOf('secret'), -1, 'stderr 原文不进回包');
  assert.equal(res.status, 'error');   // 预期红（现为 unavailable）
});

test('per-window concurrency 2: the 3rd oldest query gets busy once, others answered, no double replies', { skip: !PY_OK, timeout: 60000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL, zusage: STUB_SLOW });
  const p1 = env.send(req7({ requestId: 'zusage-e2e-c1' }), 'busy-victim');
  const p2 = env.send(req7({ requestId: 'zusage-e2e-c2' }), 'concurrent-2');
  const p3 = env.send(req7({ requestId: 'zusage-e2e-c3' }), 'concurrent-3');
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.reason, 'busy', '最早一条被挤杀并回 busy');
  assert.equal(env.spawned[0].killed >= 1, true, '最早的子进程被 kill');
  assert.equal(r2.status, 'ready');
  assert.equal(r3.status, 'ready');
  assert.equal(env.deliveries.filter((d) => d.id === 'zusage-e2e-c1').length, 1, '被终止那条只回过一次（__zuUdSuperseded）');
  assert.equal(env.deliveries.filter((d) => d.id === 'zusage-e2e-c3').length, 1);
  assert.equal(JSON.stringify(r1).indexOf('secret'), -1);
});

test('busy reply status per spec §7 is "error" (locks the IPC fix-round alignment)', { skip: !PY_OK, timeout: 60000 }, async () => {
  const env = mkEnv({ dbPath: DB_SMALL, zusage: STUB_SLOW });
  const p1 = env.send(req7({ requestId: 'zusage-e2e-d1' }), 'busy-victim-2');
  const p2 = env.send(req7({ requestId: 'zusage-e2e-d2' }), 'concurrent-b-2');
  const p3 = env.send(req7({ requestId: 'zusage-e2e-d3' }), 'concurrent-b-3');
  const [r1] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.status, 'error');   // 预期红（现为 unavailable）
});

test('perf smoke: seven views first page on the 100k-row fixture, end-to-end ms incl. python startup', { skip: !PY_OK, timeout: 300000 }, async () => {
  const env = mkEnv({ dbPath: DB_BIG });
  const row = {};
  for (const [view, over] of SEVEN_VIEWS) {
    const t0 = Date.now();
    const res = await env.send(req7(Object.assign({ action: 'usage-detail-' + view, view }, over)), view + '@100k');
    row[view] = { ms: Date.now() - t0, status: res.status, items: res.items.length };
    assert.equal(res.ok, true, view + ' 100k 首页成功');
    assert.ok(row[view].ms < 20000, view + ' 20s kill 之内完成: ' + row[view].ms + 'ms');
  }
  console.log('[perf-smoke @100k rows]', JSON.stringify(row));
});

after(() => {
  try { fs.writeFileSync(TIMINGS_FILE, JSON.stringify({ timings, timingsFile: TIMINGS_FILE }, null, 2)); } catch (e) { }
});
