'use strict';
/* 渲染端宠物库客户端单例回归（pet-library.md（git 历史），实现合同 §10.1，E）：
 * 仿 tests/overlay-project-icons-store.test.cjs 的 VM 夹具——探测单飞与 unknown-action
 * 降级、能力旗标零请求、推送 revision 去重、config CAS 冲突上抛、分块重组与 sha256 复核、
 * dispose/旧代（stale）后迟到回执丢弃、progress 续命与 tasks 记账。不联网、不触真实宿主。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { Blob } = require('node:buffer');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pet-client.js');

const PKG = {
  key: 'local-pika', provider: 'local', id: 'pika', displayName: 'Pika', author: null,
  license: null, format: 1, width: 1536, height: 1872, createdAt: 1, rev: 1, sourceUrl: null,
  manifest: { name: 'pet.json', sha256: 'aa'.repeat(32), bytes: 10 },
  atlas: { name: 'spritesheet.webp', mime: 'image/webp', sha256: 'bb'.repeat(32), bytes: 12 },
};

function makeHarness(opts) {
  opts = opts || {};
  const state = { requests: [], handler: opts.handler || null, staleFlag: false, waits: 0 };
  const sandbox = {
    window: { __zusagePluginRequests: [], __zusagePluginState: opts.pluginState || null },
    document: opts.document,
    JSON, Object, Array, Number, String, Boolean, Date, Math, Set, Map, RegExp, Error, Promise,
    pluginRequest: (action, extra, done) => {
      const id = 'req-' + (state.requests.length + 1);
      const req = { action, extra, done, id };
      state.requests.push(req);
      sandbox.window.__zusagePluginRequests.push({ action });   // 镜像 02 分片：全局 pluginRequest 把请求 push 进 window 发送队列（撤回侧剪的就是它）
      if (state.handler) setTimeout(() => state.handler(req), 0);   // 调度时快照各自请求，回调不串台
      return id;
    },
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 30)),
    clearTimeout,
    stale: () => state.staleFlag,
    FATAL: {},
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    Blob,
    crypto: { subtle: crypto.webcrypto.subtle },
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: '05-pet-client.js' });
  state.client = sandbox.zuPetClient;
  state.sandbox = sandbox;
  return state;
}

const b64 = (s) => Buffer.from(s, 'binary').toString('base64');
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) {
  const dl = Date.now() + ms;
  for (;;) {
    if (fn()) return;
    if (Date.now() > dl) throw new Error("until: 条件在时限内未满足");
    await sleep(2);
  }
}

test('client: probe 成功 -> supported+ready；旧 revision 推送丢弃；单飞', async () => {
  let readyCount = 0;
  const events = [];
  const state = makeHarness({
    handler: (req) => {
      if (req.action === 'pet-lib-list') req.done({ ok: true, protocol: 1, revision: 5, packages: [PKG], totalBytes: 22, caps: { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 } });
      else if (req.action === 'pet-config-get') req.done({ ok: true, protocol: 1, revision: 2, config: { schemaVersion: 1, revision: 2, enabledCustomIds: ['local-pika'], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} } });
    },
  });
  const unsub = state.client.subscribe((m) => { events.push(m); if (m.kind === 'ready') readyCount++; });
  state.client.probe(false);
  await sleep(10);
  assert.equal(state.client.get().supported, true);
  assert.equal(state.client.get().libRevision, 5);
  assert.equal(state.client.get().packages.length, 1);
  assert.equal(state.client.get().cfgRevision, 2);
  assert.deepEqual(Array.from(state.client.enabledKeys()), ['local-pika']);
  assert.equal(readyCount, 1, 'ready 只发一次');
  // 旧 revision 推送不得回退
  state.client.onPush({ protocol: 1, kind: 'view', revision: 4, packages: [], totalBytes: 0 });
  assert.equal(state.client.get().packages.length, 1, '旧快照丢弃');
  state.client.onPush({ protocol: 1, kind: 'view', revision: 6, packages: [PKG, Object.assign({}, PKG, { key: 'local-b', rev: 2 })], totalBytes: 24 });
  assert.equal(state.client.get().packages.length, 2);
  assert.ok(events.some((m) => m.kind === 'view'));
  // 单飞：不再发探测
  const n = state.requests.length;
  state.client.probe(false);
  await sleep(5);
  assert.equal(state.requests.length, n);
  state.client.probe(true);   // force 重探
  await sleep(10);
  assert.equal(state.requests.length, n + 2);
  unsub();
});

test('client: 探测不带看门定时器——发探测后定时器表为空，主进程不回也不留残留（v554 生命周期修复）', async () => {
  /* 客户端是文档级单例，浮层实例的 __zusageDispose 清不到它的定时器：开机探测若带 8s 看门，
   * 销毁后会留下 2 个定时器（overlay-lifecycle / overlay-bridge 等 22 个用例因此转红）。 */
  const timers = new Set();
  const state = makeHarness({});   // 没有 handler：主进程永不回执
  state.sandbox.setTimeout = (fn) => { const id = setTimeout(fn, 60000); timers.add(id); return id; };
  state.sandbox.clearTimeout = (id) => { timers.delete(id); clearTimeout(id); };
  state.client.probe(false);
  assert.equal(state.requests.length, 2, '两路探测照发');
  assert.equal(timers.size, 0, '探测不注册任何定时器');
  assert.equal(state.client.get().probed, true, '发出即记「已探」');
  assert.equal(state.client.get().supported, null, '没有回执就不下结论');
  state.client.probe(false);
  assert.equal(state.requests.length, 2, '被动探测每文档只发一次（不因无回执而重发刷请求）');
  state.client.probe(true);
  assert.equal(state.requests.length, 2, '单飞：上一轮还没落定，8s 内强制重探也先不发');
  state.client.dispose();
  assert.equal(timers.size, 0);
});

test('client: 旧主进程 unknown action -> supported=false；旗标 petLibrary=false 零请求', async () => {
  const state = makeHarness({ handler: (req) => req.done({ ok: false, error: 'unknown action: ' + req.action }) });
  state.client.probe(false);
  await sleep(10);
  assert.equal(state.client.get().supported, false);
  const n = state.requests.length;
  state.client.probe(false);
  await sleep(5);
  assert.equal(state.requests.length, n, '已判定不支持：不再发');
  state.client.probe(true);
  await sleep(10);
  assert.equal(state.requests.length, n + 2, 'force 允许重探');
  // 旗标先行：全新实例，主进程明说没有 → 一次请求都不发
  const state2 = makeHarness({ pluginState: { petLibrary: false } });
  state2.client.probe(false);
  await sleep(5);
  assert.equal(state2.client.get().supported, false);
  assert.equal(state2.requests.length, 0, '旗标否定：零请求');
});

test('client: setConfig 带 CAS expectedRevision；conflict 原样上抛不改能力判定', async () => {
  const state = makeHarness();
  const st = state.client.get();
  st.supported = true; st.probed = true; st.cfgRevision = 3; st.config = { radius: 220 };
  state.handler = (req) => {
    assert.equal(req.action, 'pet-config-set');
    assert.equal(req.extra.expectedRevision, 3);
    assert.equal(req.extra.patch.radius, 300);
    req.done({ ok: false, error: 'conflict' });
  };
  const out = await new Promise((res) => state.client.setConfig({ radius: 300 }, res));
  assert.equal(out.ok, false);
  assert.equal(out.error, 'conflict');
  assert.equal(state.client.get().supported, true, '业务错误不降级能力');
});

test('client: 未知动作回执把 supported 拉成 false（动作路径同样降级）', async () => {
  const state = makeHarness({ handler: (req) => req.done({ ok: false, error: 'unknown action: ' + req.action }) });
  const st = state.client.get();
  st.supported = true; st.probed = true;
  const out = await new Promise((res) => state.client.remove('local-pika', 1, res));
  assert.equal(out.ok, false);
  assert.equal(state.client.get().supported, false);
});

test('client: 分块重组 -> Blob 缓存；有 WebCrypto 复核；哈希不符丢弃并回报', async () => {
  const atlas = 'ATLAS-BYTES-0123456789';
  const sha = crypto.createHash('sha256').update(atlas, 'binary').digest('hex');
  const state = makeHarness({
    handler: (req) => {
      if (req.action !== 'pet-lib-get-asset') return;
      assert.equal(req.extra.key, 'local-pika');
      assert.equal(req.extra.sha256, sha);
      req.done({ ok: true, protocol: 1, key: 'local-pika', kind: 'atlas', mime: 'image/webp', sha256: sha, bytes: atlas.length, chunkBytes: 8, chunks: 3 });
    },
  });
  const st = state.client.get();
  st.supported = true; st.probed = true;
  const chunks = [];
  for (let i = 0; i < atlas.length; i += 8) chunks.push(b64(atlas.slice(i, i + 8)));
  const p1 = new Promise((res) => state.client.loadAsset('local-pika', sha, res));
  await sleep(5);   // 生产链路：get-asset 回执（deliver）先于分块推送（同 wc executeJavaScript 有序）
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 0, total: 3, b64: chunks[0] });
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 2, total: 3, b64: chunks[2] });
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 1, total: 3, b64: chunks[1] });
  state.client.onPush({ protocol: 1, kind: 'chunk-end', key: 'local-pika', sha256: sha, bytes: atlas.length });
  const r1 = await p1;
  assert.equal(r1.ok, true);
  assert.equal(r1.blob.size, atlas.length);
  assert.equal(r1.blob.type, 'image/webp');
  assert.equal(await r1.blob.text(), atlas, '乱序分块按 seq 重组');
  const r2 = await new Promise((res) => state.client.loadAsset('local-pika', sha, res));
  assert.equal(r2.ok, true);
  assert.equal(r2.cached, true, '按 key:sha256 缓存命中');
  // 哈希不符：内容 A、声称 sha(B) -> hash_mismatch 且不入缓存
  const other = 'TAMPERED-CONTENT';
  const shaB = crypto.createHash('sha256').update('OTHER', 'binary').digest('hex');
  state.handler = (req) => {
    req.done({ ok: true, protocol: 1, key: 'local-b', kind: 'atlas', mime: 'image/webp', sha256: shaB, bytes: other.length, chunkBytes: 8, chunks: 2 });
  };
  const p3 = new Promise((res) => state.client.loadAsset('local-b', shaB, res));
  await sleep(5);   // 同上：回执先落，分块后到
  const parts = [];
  for (let i = 0; i < other.length; i += 8) parts.push(b64(other.slice(i, i + 8)));
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-b', sha256: shaB, seq: 0, total: 2, b64: parts[0] });
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-b', sha256: shaB, seq: 1, total: 2, b64: parts[1] });
  state.client.onPush({ protocol: 1, kind: 'chunk-end', key: 'local-b', sha256: shaB, bytes: other.length });
  const r3 = await p3;
  assert.equal(r3.ok, false);
  assert.equal(r3.error, 'hash_mismatch');
  const r4bad = state.client.get();
  assert.equal(r4bad.assetCache['local-b:' + shaB], undefined, '不符的资产不得进缓存');
});

test('client: dispose 后迟到回执/分块丢弃；在途分块以 cancelled 收尾且只收一次', async () => {
  const atlas = 'ZZZZ';
  const sha = crypto.createHash('sha256').update(atlas, 'binary').digest('hex');
  const state = makeHarness({
    handler: (req) => {
      req.done({ ok: true, protocol: 1, key: 'local-pika', kind: 'atlas', mime: 'image/webp', sha256: sha, bytes: atlas.length, chunkBytes: 4, chunks: 1 });
    },
  });
  const st = state.client.get();
  st.supported = true; st.probed = true;
  let doneCalls = 0, lastErr = null;
  state.client.loadAsset('local-pika', sha, (r) => { doneCalls++; lastErr = r; });
  await sleep(5);
  assert.equal(doneCalls, 0, '等分块');
  state.client.dispose();
  assert.equal(doneCalls, 1);
  assert.equal(lastErr.error, 'cancelled');
  // 迟到的分块与回执不得再触发
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 0, total: 1, b64: b64(atlas) });
  state.client.onPush({ protocol: 1, kind: 'chunk-end', key: 'local-pika', sha256: sha, bytes: atlas.length });
  await sleep(5);
  assert.equal(doneCalls, 1, 'dispose 后不再回调');
  // 在途普通请求：dispose 后其回执一律丢弃（done 不再被调）
  const state2 = makeHarness({ handler: null });
  const st2 = state2.client.get();
  st2.supported = true; st2.probed = true;
  let doneCalls2 = 0;
  state2.client.remove('local-pika', 1, () => { doneCalls2++; });
  state2.client.dispose();
  const pending = state2.requests[state2.requests.length - 1];
  pending.done({ ok: true, revision: 2 });   // 迟到回执
  await sleep(5);
  assert.equal(doneCalls2, 0, 'dispose 后普通回执丢弃（含超时看门已静默结算）');
});

test('client: stale()（旧代）后探测回执与推送一律丢弃', async () => {
  const state = makeHarness({ handler: (req) => req.done({ ok: true, protocol: 1, revision: 5, packages: [PKG], totalBytes: 22 }) });
  state.staleFlag = true;   // 旧代自卫
  state.client.probe(false);
  await sleep(10);
  assert.equal(state.client.get().supported, null, '旧代回执不下任何结论');
  assert.equal(state.client.get().packages.length, 0);
  state.staleFlag = false;
  state.client.onPush({ protocol: 1, kind: 'view', revision: 7, packages: [PKG], totalBytes: 22 });
  state.staleFlag = true;
  state.client.onPush({ protocol: 1, kind: 'view', revision: 8, packages: [], totalBytes: 0 });
  assert.equal(state.client.get().packages.length, 1, '旧代推送丢弃');
});

test('client: 动作 30s 超时兜底；progress 推送续命并记 tasks', async () => {
  const state = makeHarness({ handler: null });   // 永不回执
  const st = state.client.get();
  st.supported = true; st.probed = true;
  const slow = new Promise((res) => state.client.install('tok', false, res));
  await sleep(2);
  state.client.onPush({ protocol: 1, kind: 'progress', taskId: 't1', phase: 'download', received: 512, total: null });
  state.client.onPush({ protocol: 1, kind: 'progress', taskId: 't1', phase: 'download', received: 1024, total: 4096 });
  await sleep(2);
  state.client.onPush({ protocol: 1, kind: 'progress', taskId: 't1', phase: 'verify', received: 4096, total: 4096 });
  await sleep(2);
  const tasks = state.client.get().tasks;
  assert.equal(tasks.t1.phase, 'verify');
  assert.equal(tasks.t1.received, 4096);
  assert.equal(tasks.t1.total, 4096);
  // 续命后仍在途（未超时），主进程此时回执成功
  const first = state.requests.find((r) => r.action === 'pet-lib-install');
  first.done({ ok: true, protocol: 1, revision: 2, package: PKG, taskId: 't1' });
  const r = await slow;
  assert.equal(r.ok, true, 'progress 续命期间未超时，成功回执到达');
  // 无 progress 的请求按兜底超时（夹具钳到 30ms）
  state.handler = null;
  const t0 = Date.now();
  const dead = await new Promise((res) => state.client.cancel('nope', res));
  assert.equal(dead.ok, false);
  assert.equal(dead.error, 'timeout');
  assert.ok(Date.now() - t0 >= 8, '超时兜底生效');
});

test('client: subscribe 返回退订函数；enabledKeys 过滤库里不存在的键', async () => {
  const state = makeHarness({ handler: null });
  let n = 0;
  const unsub = state.client.subscribe(() => { n++; });
  const st = state.client.get();
  st.supported = true; st.probed = true;
  st.config = { enabledCustomIds: ['local-pika', 'local-ghost'] };
  st.packages = [PKG];
  assert.deepEqual(Array.from(state.client.enabledKeys()), ['local-pika']);
  st.libRevision = 3;
  state.client.onPush({ protocol: 1, kind: 'view', revision: 3, packages: [PKG], totalBytes: 22 });
  assert.equal(n, 1);
  unsub();
  state.client.onPush({ protocol: 1, kind: 'view', revision: 4, packages: [], totalBytes: 0 });
  assert.equal(n, 1, '退订后不再通知');
});

test('client: loadAsset 合并同 key:sha256 并发请求（回执前/后只发 1 次 IPC、不回 busy、广播全部 waiter、零定时器泄漏）', async () => {
  const atlas = 'CONCURRENT-ATLAS-DATA';
  const sha = crypto.createHash('sha256').update(atlas, 'binary').digest('hex');
  const activeTimers = new Set();
  const state = makeHarness({ handler: null });
  state.sandbox.setTimeout = (fn, ms) => {
    const t = setTimeout(fn, Math.min(ms, 5000));
    activeTimers.add(t);
    return t;
  };
  state.sandbox.clearTimeout = (t) => { activeTimers.delete(t); clearTimeout(t); };
  const st = state.client.get();
  st.supported = true; st.probed = true;

  // 回执到达前并发两路：应合并为 1 条 IPC
  const r1 = [], r2 = [], r3 = [];
  state.client.loadAsset('local-pika', sha, (res) => r1.push(res));
  state.client.loadAsset('local-pika', sha, (res) => r2.push(res));
  const assetReqs = state.requests.filter((r) => r.action === 'pet-lib-get-asset');
  assert.equal(assetReqs.length, 1, '回执前并发只发 1 次 IPC');

  // 主进程回执后、分块完成前，第三路并发：继续合并、绝不返回 busy
  assetReqs[0].done({ ok: true, protocol: 1, key: 'local-pika', kind: 'atlas', mime: 'image/webp', sha256: sha, bytes: atlas.length, chunkBytes: atlas.length, chunks: 1 });
  state.client.loadAsset('local-pika', sha, (res) => r3.push(res));
  assert.equal(state.requests.filter((r) => r.action === 'pet-lib-get-asset').length, 1, '回执后并发也不重复发 IPC');
  assert.equal(r3.length, 0, '不立即返回 busy');

  // 推送分块完成：三路全部收到同一合法 Blob，定时器全部清除
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 0, total: 1, b64: b64(atlas) });
  state.client.onPush({ protocol: 1, kind: 'chunk-end', key: 'local-pika', sha256: sha, bytes: atlas.length });
  await sleep(10);
  assert.equal(r1.length, 1);
  assert.equal(r2.length, 1);
  assert.equal(r3.length, 1);
  assert.equal(r1[0].ok, true);
  assert.equal(r2[0].ok, true);
  assert.equal(r3[0].ok, true);
  assert.equal(await r1[0].blob.text(), atlas);
  assert.equal(await r2[0].blob.text(), atlas);
  assert.equal(await r3[0].blob.text(), atlas);
  assert.equal(activeTimers.size, 0, '完成后无残留定时器');
});

test('client: loadAsset 并发请求失败或 dispose 时全部 waiter 均收到结果且可重试', async () => {
  const sha = crypto.createHash('sha256').update('FAIL-ASSET', 'binary').digest('hex');
  const activeTimers = new Set();
  const state = makeHarness({ handler: null });
  state.sandbox.setTimeout = (fn, ms) => {
    const t = setTimeout(fn, Math.min(ms, 5000));
    activeTimers.add(t);
    return t;
  };
  state.sandbox.clearTimeout = (t) => { activeTimers.delete(t); clearTimeout(t); };
  const st = state.client.get();
  st.supported = true; st.probed = true;

  // 失败广播给所有 waiter
  const e1 = [], e2 = [];
  state.client.loadAsset('local-fail', sha, (res) => e1.push(res));
  state.client.loadAsset('local-fail', sha, (res) => e2.push(res));
  assert.equal(state.requests.length, 1);
  state.requests[0].done({ ok: false, error: 'not_found' });
  assert.deepEqual(e1, [{ ok: false, error: 'not_found' }]);
  assert.deepEqual(e2, [{ ok: false, error: 'not_found' }]);
  assert.equal(activeTimers.size, 0);

  // 失败清理后可重新发起，并在分块期 dispose 广播 cancelled 给所有 waiter
  const c1 = [], c2 = [];
  state.client.loadAsset('local-fail', sha, (res) => c1.push(res));
  assert.equal(state.requests.length, 2);
  state.requests[1].done({ ok: true, protocol: 1, key: 'local-fail', kind: 'atlas', mime: 'image/webp', sha256: sha, bytes: 4, chunkBytes: 4, chunks: 1 });
  state.client.loadAsset('local-fail', sha, (res) => c2.push(res));
  state.client.dispose();
  assert.deepEqual(c1.map((x) => ({ ...x })), [{ ok: false, error: 'cancelled' }]);
  assert.deepEqual(c2.map((x) => ({ ...x })), [{ ok: false, error: 'cancelled' }]);
  assert.equal(activeTimers.size, 0, 'dispose 后零定时器残留');
});

// ---------- 第二轮对抗审查与真机预验修复回归（J-R2-RENDER-06、真机问题 4） ----------
test('client: sha256 校验期间的重复 chunk-end 与野块一律丢弃，不把合并 waiter 判 bad-reply（J-R2-RENDER-06）', async () => {
  const atlas = 'DIGEST-RACE-ATLAS';
  const sha = crypto.createHash('sha256').update(atlas, 'binary').digest('hex');
  let resolveDigest = null;
  const state = makeHarness({
    handler: (req) => {
      if (req.action !== 'pet-lib-get-asset') return;
      req.done({ ok: true, protocol: 1, key: 'local-pika', kind: 'atlas', mime: 'image/webp', sha256: sha, bytes: atlas.length, chunkBytes: 16, chunks: 2 });
    },
  });
  const timers = new Set();
  state.sandbox.setTimeout = (fn, ms) => { const t = setTimeout(fn, Math.min(ms, 30)); timers.add(t); return t; };
  state.sandbox.clearTimeout = (t) => { timers.delete(t); clearTimeout(t); };
  state.sandbox.crypto = { subtle: { digest: () => new Promise((res) => { resolveDigest = res; }) } };
  const st = state.client.get();
  st.supported = true; st.probed = true;
  const r1 = [], r2 = [];
  state.client.loadAsset('local-pika', sha, (res) => r1.push(res));
  state.client.loadAsset('local-pika', sha, (res) => r2.push(res));
  await sleep(5);
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 0, total: 2, b64: b64(atlas.slice(0, 16)) });
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 1, total: 2, b64: b64(atlas.slice(16)) });
  state.client.onPush({ protocol: 1, kind: 'chunk-end', key: 'local-pika', sha256: sha, bytes: atlas.length });
  assert.equal(timers.size, 0, '进入异步校验前看门已清');
  // 校验在途：重复 chunk-end 与野块在入口被丢弃
  state.client.onPush({ protocol: 1, kind: 'chunk-end', key: 'local-pika', sha256: sha, bytes: atlas.length });
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 0, total: 2, b64: b64('xx') });
  assert.equal(r1.length, 0, '重复 chunk-end 不把 waiter 判 bad-reply');
  assert.equal(r2.length, 0);
  resolveDigest(Uint8Array.from(Buffer.from(sha, 'hex')).buffer);
  await sleep(10);
  assert.equal(r1.length, 1);
  assert.equal(r2.length, 1);
  assert.equal(r1[0].ok, true);
  assert.equal(await r1[0].blob.text(), atlas);
  assert.equal(timers.size, 0, '完成后零残留定时器');
});

test('client: 迟到的 sha256 校验结果按 pendingAssets 身份核对丢弃——未 dispose 但槽已换代或已移除时不写缓存（J-R2-RENDER-06）', async () => {
  const atlas = 'LATE-DIGEST';
  const sha = crypto.createHash('sha256').update(atlas, 'binary').digest('hex');
  let resolveDigest = null;
  const state = makeHarness({
    handler: (req) => req.done({ ok: true, protocol: 1, key: 'local-pika', kind: 'atlas', mime: 'image/webp', sha256: sha, bytes: atlas.length, chunkBytes: 16, chunks: 1 }),
  });
  state.sandbox.crypto = { subtle: { digest: () => new Promise((res) => { resolveDigest = res; }) } };
  const st = state.client.get();
  st.supported = true; st.probed = true;
  const r1 = [];
  state.client.loadAsset('local-pika', sha, (res) => r1.push(res));
  await sleep(5);
  state.client.onPush({ protocol: 1, kind: 'chunk', key: 'local-pika', sha256: sha, seq: 0, total: 1, b64: b64(atlas) });
  state.client.onPush({ protocol: 1, kind: 'chunk-end', key: 'local-pika', sha256: sha, bytes: atlas.length });
  assert.equal(r1.length, 0);
  // 模拟未 dispose 但 pendingAssets[ck] 已被清出（例如超时/取消竞争后）
  delete st.pendingAssets['local-pika:' + sha];
  resolveDigest(Uint8Array.from(Buffer.from(sha, 'hex')).buffer);
  await sleep(10);
  assert.equal(r1.length, 0, '槽位身份已失效时迟到校验不再回调');
  assert.equal(Object.keys(st.assetCache).length, 0, '槽位身份已失效时不写缓存');
});

test('client: 窗口隐藏时看门挂起不判失败并挂 visibilitychange，恢复可见重新计时并收 suspend 通知（真机问题 4）', async () => {
  const docListeners = [];
  const doc = {
    hidden: true,
    visibilityState: 'hidden',
    addEventListener(t, f) { docListeners.push([t, f]); },
    removeEventListener(t, f) { const i = docListeners.findIndex((r) => r[0] === t && r[1] === f); if (i >= 0) docListeners.splice(i, 1); },
  };
  const state = makeHarness({ document: doc, handler: null });
  const st = state.client.get();
  st.supported = true; st.probed = true;
  const suspends = [];
  const unsub = state.client.subscribe((m) => { if (m.kind === 'suspend') suspends.push(m.on); });
  const outP = new Promise((res) => state.client.cancel('t-hidden', res));
  await sleep(40);   // 原超时点早已过去：隐藏期间不判失败
  assert.equal(docListeners.filter((r) => r[0] === 'visibilitychange').length, 1, '挂起期挂一次性 visibilitychange');
  assert.deepEqual(suspends, [true], '挂起发 suspend on');
  assert.equal(state.client.get().waits.length, 1, '请求仍在途');
  doc.hidden = false;
  doc.visibilityState = 'visible';
  docListeners.find((r) => r[0] === 'visibilitychange')[1]();   // 恢复可见：重新计时（夹具钳 30ms）
  const r = await outP;
  assert.equal(r.ok, false);
  assert.equal(r.error, 'timeout');
  assert.equal(docListeners.length, 0, '结算后监听摘除');
  assert.deepEqual(suspends, [true, false], '恢复发 suspend off');

  // 场景 B：发起时可见，中途窗口被遮挡（visibilityState 变为 hidden），超时点不判失败；恢复可见后主进程回执成功
  doc.hidden = false;
  doc.visibilityState = 'visible';
  suspends.length = 0;
  let cfgRes = null;
  state.client.setConfig({ enabledCustomIds: ['local-pika'] }, (res) => { cfgRes = res; });
  const req = state.requests[state.requests.length - 1];
  doc.visibilityState = 'hidden';   // 仅 visibilityState !== 'visible' 也视为隐藏
  await sleep(45);   // 超时点已过但窗口隐藏 → 转为挂起，绝不误报失败
  assert.equal(cfgRes, null, '中途隐藏到超时点不误报失败');
  assert.deepEqual(suspends, [true], '中途隐藏到点进入挂起通知');
  assert.equal(docListeners.length, 1);
  doc.visibilityState = 'visible';
  docListeners.find((r) => r[0] === 'visibilitychange')[1]();   // 恢复可见重新计时
  assert.deepEqual(suspends, [true, false], '恢复可见通知结束挂起');
  req.done({ ok: true, protocol: 1, revision: 9 });
  assert.equal(cfgRes && cfgRes.ok, true, '恢复后主进程回执正常成功');
  assert.equal(docListeners.length, 0, '成功结算后监听归零');
  unsub();
});

test('client: 挂起期 dispose 摘监听零残留且静默不回调；无 document 的夹具照常超时', async () => {
  const docListeners = [];
  const doc = {
    hidden: true,
    addEventListener(t, f) { docListeners.push([t, f]); },
    removeEventListener(t, f) { const i = docListeners.findIndex((r) => r[0] === t && r[1] === f); if (i >= 0) docListeners.splice(i, 1); },
  };
  const state = makeHarness({ document: doc, handler: null });
  const st = state.client.get();
  st.supported = true; st.probed = true;
  let cb = 0;
  state.client.cancel('t2', () => { cb++; });
  assert.equal(docListeners.length, 1);
  state.client.dispose();
  assert.equal(docListeners.length, 0, 'dispose 摘除挂起监听');
  await sleep(5);
  assert.equal(cb, 0, 'dispose 静默结算不回调');
  // 回归锚：无 document 的既有夹具不受挂起逻辑影响
  const state2 = makeHarness({ handler: null });
  const st2 = state2.client.get();
  st2.supported = true; st2.probed = true;
  const dead = await new Promise((res) => state2.client.cancel('nope', res));
  assert.equal(dead.error, 'timeout');
});

/* Pet 3.0 集成接缝（主 Agent；smart-pet-config.md（git 历史） / smart-pet-behavior.md（git 历史） / smart-pet-quota-notify.md（git 历史））：
 * 行为/通知帧只透传给订阅者（帧字段平铺在订阅消息顶层，与本客户端其它推送同约定；zuPetBhv / zuPetNotify
 * 按顶层字段读），客户端不解析、不改自身库/配置状态；其它未知 kind 与无 protocol:1 的帧仍静默丢弃；
 * 公开的 request() 走同一 pluginRequest + 看门通道（门面发 pet-lib-* 扩展动作用）。 */
test('client: notify pushes pass through to subscribers verbatim; bhv frame retired (X14); unknown kinds stay dropped; request() routes via pluginRequest', async () => {
  const events = [];
  const state = makeHarness({
    handler: (req) => { if (req.action === 'pet-lib-notify-status') req.done({ ok: true, protocol: 1, supported: false, permission: 'unsupported', source: {}, eventSource: 'none', store: false }); },
  });
  state.client.subscribe((m) => events.push(m));
  const bhv = { protocol: 1, kind: 'bhv', bhvRevision: 3, sleep: { 'native:g': { state: 'asleep', epoch: 1, at: 1 } }, primarySpeaker: null };
  const notify = { protocol: 1, kind: 'notify', event: 'goal', title: 't' };
  state.client.onPush(bhv);
  state.client.onPush(notify);
  state.client.onPush({ protocol: 1, kind: 'mystery', x: 1 });
  state.client.onPush({ kind: 'bhv' });
  assert.deepEqual(events.map((e) => e.kind), ['notify'], '只透传 notify（V1 bhv 帧生产者已随 V1 行为分片删除，X14——旧帧静默丢弃）；未知 kind 与缺 protocol 的帧丢弃');
  assert.deepEqual(clone(events[0]), { kind: 'notify', protocol: 1, event: notify.event, title: 't' }, '通知帧字段平铺在顶层（门面读 msg.event / msg.at）');
  assert.equal(events.some((e) => 'data' in e), false, '不包 {kind,data} 外壳');
  assert.equal(state.client.get().packages.length, 0, '透传帧不改客户端自身库状态');
  const reply = await new Promise((resolve) => state.client.request('pet-lib-notify-status', {}, resolve));
  assert.deepEqual([reply.ok, reply.protocol], [true, 1]);
  assert.deepEqual([state.requests.length, state.requests[0].action, state.requests[0].extra], [1, 'pet-lib-notify-status', {}]);
});

/* 集成期补锁（主 Agent）：ms=0 是无看门请求——开机即发、无人等回执的被动读/上报用它，不留定时器
 * （v554 开机探测同款先例：带看门的启动期请求会在浮层 dispose 后留下定时器）；缺省仍带 30s 看门。 */
/* D17/P7：pet-lib-pc4-* 由客户端统一盖 protocol:2（协调器对缺失帧回 protocol_mismatch 并停用表现；
 * V1 动作不带协议字段）；调用方已带 protocol 时不覆盖。 */
test('client: pc4 actions are stamped with protocol:2; explicit protocol is kept; v1 actions stay unstamped', async () => {
  const seen = [];
  const state = makeHarness({
    handler: (req) => { seen.push({ action: req.action, protocol: req.extra ? req.extra.protocol : undefined }); req.done({ ok: true, protocol: 2 }); },
  });
  await new Promise((resolve) => state.client.request('pet-lib-pc4-get', {}, resolve));
  await new Promise((resolve) => state.client.request('pet-lib-pc4-chat-send', { protocol: 2, petKey: 'native:g', text: 'hi' }, resolve));
  await new Promise((resolve) => state.client.request('pet-lib-notify-status', {}, resolve));
  assert.deepEqual(seen, [
    { action: 'pet-lib-pc4-get', protocol: 2 },
    { action: 'pet-lib-pc4-chat-send', protocol: 2 },
    { action: 'pet-lib-notify-status', protocol: undefined },
  ], 'pc4-* 盖 protocol:2；显式 protocol 不覆盖；V1 动作零盖章');
});

test('client: request(..., 0) is watchdog-free and still delivers the reply; default ms keeps the 30s watchdog', async () => {
  const armed = [];
  const state = makeHarness({
    handler: (req) => { if (req.action === 'pet-lib-bhv-get') req.done({ ok: true, protocol: 1, revision: 1, doc: {}, caps: {} }); },
  });
  const orig = state.sandbox.setTimeout;
  state.sandbox.setTimeout = (fn, ms) => { armed.push(ms); return orig(fn, ms); };
  const passive = await new Promise((resolve) => state.client.request('pet-lib-bhv-get', {}, resolve, 0));
  assert.deepEqual([passive.ok, passive.revision, armed], [true, 1, []], 'ms=0 不挂看门');
  const watched = await new Promise((resolve) => state.client.request('pet-lib-bhv-get', {}, resolve));
  assert.deepEqual([watched.ok, armed], [true, [30000]], '缺省仍带 30s 看门');
});

test('client: withdrawQueued 只撤回队列里尚未被泵取走的弹框请求（v613 Esc 取消链）', () => {
  const state = makeHarness({});
  state.sandbox.window.__zusagePluginRequests.push(
    { action: 'pet-lib-install', requestId: 'zusage-1-9' },
    { action: 'turn-text', sid: 's1' },
    { action: 'pet-lib-resolve', requestId: 'zusage-1-7' },
    { action: 'pet-lib-import-local', requestId: 'zusage-1-8' },
    { action: 'pet-config-set' },
  );
  const n = state.client.withdrawQueued();
  assert.equal(n, 3, '撤回三条 pet-lib-* 弹框请求（install/resolve/import-local 各一）');
  assert.deepEqual(state.sandbox.window.__zusagePluginRequests.map((r) => r.action), ['turn-text', 'pet-config-set'], '非弹框请求原样保留');
  assert.equal(state.client.withdrawQueued(), 0, '空队列再撤返回 0');
  delete state.sandbox.window.__zusagePluginRequests;
  assert.equal(state.client.withdrawQueued(), 0, '队列缺失（旧宿主/被换形）返回 0');
});

test('client: withdrawQueued 剪的是 request() 实际入队的同一条 window 队列（入队/撤回闭环）', async () => {
  const state = makeHarness({ handler: (req) => { if (req.action === 'pet-lib-install') req.done({ ok: true, protocol: 1, revision: 7, package: { key: 'k' } }); } });
  state.client.request('pet-lib-install', { token: 'tok-e2e' }, () => {});
  assert.deepEqual(state.sandbox.window.__zusagePluginRequests.map((r) => r.action), ['pet-lib-install'], 'request() 经全局 pluginRequest 镜像入队 window 队列');
  assert.equal(state.client.withdrawQueued(), 1, '撤回 request() 入队的 pet-lib-install');
  assert.equal(state.sandbox.window.__zusagePluginRequests.length, 0, '队列已空');
  await sleep(10);   // 让 handler 回执结算看门，不留活定时器（Node 22 运行器对只剩 unref 定时器的文件会整文件取消）
});

// ---------- PC4 V2（协议握手 D17 + pet-lib-pc4-* 包装器；CONTRACT_LOCK §5） ----------
/* V2 包装器 action 名逐字断言、握手 mismatch 归一、视图吸收与 pc4-config/pc4-evt 推送分发、
 * 在途回执按 pc4Gen 防重生（dispose 结算 disposed 且旧回执丢弃）、ms=0 无看门。 */
test('client: PC4 V2 包装器 action 名逐字走 pet-lib-pc4-*；pc4Get/pc4Patch 成功回执吸收视图缓存', async () => {
  const seen = [];
  const state = makeHarness({
    handler: (req) => {
      seen.push(req.action);
      if (req.action === 'pet-lib-pc4-patch') {
        assert.equal(req.extra.expectedRevision, 5);
        assert.deepEqual(req.extra.patch, { 'companion.workMode': 'quiet' });
      }
      if (req.action === 'pet-lib-pc4-state') req.done({ ok: true, protocol: 2, revision: 7, caps: { task: true }, bootGreetDone: true });
      else req.done({ ok: true, protocol: 2, revision: 8, doc: { companion: { workMode: 'quiet' } } });   // 生产契约：get/patch 回执字段=doc（rendererView）
    },
  });
  const st = state.client.get();
  st.supported = true; st.probed = true;
  const wrap = (fn, ...args) => new Promise((res) => fn(...args, res));
  const hs = await wrap(state.client.pc4Handshake);
  /* R1-2 根因链：握手后链一次 pc4-get 吸收权威视图（state 回执无视图）——hs.revision 取 get 的权威 revision */
  assert.deepEqual([hs.ok, hs.protocol, hs.bootGreetDone, hs.revision], [true, 2, true, 8]);
  assert.deepEqual(seen, ['pet-lib-pc4-state', 'pet-lib-pc4-get'], '握手走 state + 链 get 吸收视图');
  const round = await wrap(state.client.pc4Get);
  assert.equal(round.ok, true);
  await wrap(state.client.pc4Patch, 5, { 'companion.workMode': 'quiet' });
  await wrap(state.client.pc4Sleep, {});
  await wrap(state.client.pc4Grant, { candidateId: 'r1' });
  await wrap(state.client.pc4Ack, { grantId: 'g1', result: 'displayed' });
  await wrap(state.client.pc4Event, { type: 'boot-greet-done' });
  await wrap(state.client.pc4State, {});
  await wrap(state.client.pc4WeatherGet, {});
  await wrap(state.client.pc4WeatherSearch, {});
  await wrap(state.client.pc4WeatherSelect, {});
  await wrap(state.client.pc4WeatherRefresh, {});
  await wrap(state.client.pc4WeatherCancel, {});
  await wrap(state.client.pc4ChatHistory, {});
  await wrap(state.client.pc4ChatSend, {});
  await wrap(state.client.pc4ChatCancel, {});
  await wrap(state.client.pc4ChatDelete, {});
  await wrap(state.client.pc4ChatModels, {});
  assert.deepEqual(seen.slice(2), [
    'pet-lib-pc4-get', 'pet-lib-pc4-patch', 'pet-lib-pc4-sleep', 'pet-lib-pc4-grant', 'pet-lib-pc4-ack',
    'pet-lib-pc4-event', 'pet-lib-pc4-state', 'pet-lib-pc4-weather-get', 'pet-lib-pc4-weather-search',
    'pet-lib-pc4-weather-select', 'pet-lib-pc4-weather-refresh', 'pet-lib-pc4-weather-cancel',
    'pet-lib-pc4-chat-history', 'pet-lib-pc4-chat-send', 'pet-lib-pc4-chat-cancel', 'pet-lib-pc4-chat-delete',
    'pet-lib-pc4-chat-models',
  ], '17 个 V2 包装器 action 名逐字匹配（CONTRACT_LOCK §5 名单）');
  assert.deepEqual(state.client.pc4View(), { companion: { workMode: 'quiet' } }, '视图缓存吸收最后一次成功回执');
  assert.equal(state.client.get().pc4Revision, 8);
});

test('client: PC4 握手 protocol!==2 / unknown action 归一 protocol_mismatch；protocol:2 业务错误原样透传', async () => {
  const state1 = makeHarness({ handler: (req) => req.done({ ok: true, protocol: 1, revision: 3, doc: {} }) });
  const st1 = state1.client.get(); st1.supported = true; st1.probed = true;
  const hs1 = await new Promise((res) => state1.client.pc4Handshake(res));
  assert.deepEqual([hs1.ok, hs1.error], [false, 'protocol_mismatch'], 'V1 主进程（protocol:1）→ 停用态判定');
  assert.equal(state1.client.get().supported, true, 'V1 能力判定不受 V2 握手影响');
  const state2 = makeHarness({ handler: (req) => req.done({ ok: false, error: 'unknown action: ' + req.action }) });
  const st2 = state2.client.get(); st2.supported = true; st2.probed = true;
  const hs2 = await new Promise((res) => state2.client.pc4Handshake(res));
  assert.deepEqual([hs2.ok, hs2.error], [false, 'protocol_mismatch']);
  const state3 = makeHarness({ handler: (req) => req.done({ ok: false, protocol: 2, error: 'io_error' }) });
  const st3 = state3.client.get(); st3.supported = true; st3.probed = true;
  const hs3 = await new Promise((res) => state3.client.pc4Handshake(res));
  assert.deepEqual([hs3.ok, hs3.error], [false, 'io_error'], 'protocol:2 业务错误原样透传给 runtime');
});

test('client: PC4 推送分发——pc4-config 吸收视图并通知、pc4-* 原样透传、非 pc4 的 V2 帧与 protocol:3 丢弃', async () => {
  const events = [];
  const state = makeHarness({ handler: null });
  state.client.subscribe((m) => events.push(m));
  const st = state.client.get();
  st.supported = true; st.probed = true;
  state.client.onPush({ protocol: 2, kind: 'pc4-config', revision: 12, view: { companion: { workMode: 'quiet' } } });
  assert.equal(state.client.get().pc4Revision, 12);
  assert.deepEqual(state.client.pc4View(), { companion: { workMode: 'quiet' } });
  const evt = events.filter((e) => e.kind === 'pc4-config');
  assert.equal(evt.length, 1);
  assert.equal(evt[0].revision, 12);
  const pc4evt = { protocol: 2, kind: 'pc4-evt', event: { type: 'task.terminal', verified: true } };
  state.client.onPush(pc4evt);
  assert.deepEqual(clone(events[events.length - 1]), { kind: 'pc4-evt', protocol: 2, event: pc4evt.event }, 'pc4-evt 原样透传（字段平铺）');
  state.client.onPush({ protocol: 2, kind: 'pc4-mystery', x: 1 });
  assert.ok(events.some((e) => e.kind === 'pc4-mystery'), 'pc4-* 前缀帧一律透传给订阅者');
  const n = events.length;
  state.client.onPush({ protocol: 2, kind: 'other', x: 1 });
  state.client.onPush({ protocol: 3, kind: 'pc4-config', revision: 99 });
  state.client.onPush({ kind: 'pc4-config', revision: 98 });
  assert.equal(events.length, n, '非 pc4-* 的 V2 帧、protocol:3 与缺 protocol 帧静默丢弃');
  assert.equal(state.client.get().pc4Revision, 12, '被丢弃的帧不改视图缓存');
});

test('client: PC4 在途回执按 pc4Gen 防重生——dispose 结算 disposed、换代后旧回执丢弃、视图缓存清空', async () => {
  const state = makeHarness({ handler: null });
  const st = state.client.get();
  st.supported = true; st.probed = true;
  const settled = [];
  state.client.pc4Get((r) => settled.push(r));
  assert.equal(state.requests.length, 1);
  state.client.dispose();
  assert.deepEqual([settled[0].ok, settled[0].error], [false, 'disposed'], 'dispose 结算在途 V2 等待者');
  assert.equal(state.client.pc4View(), null, '视图缓存清空');
  const pending = state.requests[state.requests.length - 1];
  pending.done({ ok: true, protocol: 2, revision: 9, view: { companion: {} } });
  for (let t = 0; t < 50 && settled.length < 1; t++) { await sleep(5); }

  assert.equal(settled.length, 1, '换代（pc4Gen++）后旧回执一律丢弃');
  assert.equal(state.client.get().pc4View, null);
});

test('client: PC4 包装器走 ms=0 无看门通道（启动期零定时器残留）', async () => {
  const armed = [];
  const state = makeHarness({ handler: (req) => req.done({ ok: true, protocol: 2, revision: 1, view: { companion: {} } }) });
  const orig = state.sandbox.setTimeout;
  state.sandbox.setTimeout = (fn, ms) => { armed.push(ms); return orig(fn, ms); };
  const st = state.client.get();
  st.supported = true; st.probed = true;
  await new Promise((res) => state.client.pc4Grant({ candidateId: 'r1' }, res));
  assert.deepEqual(armed, [], 'V2 动作不留看门定时器（回执丢失不下结论，由 runtime 门面按拍恢复）');
  state.client.dispose();
});
