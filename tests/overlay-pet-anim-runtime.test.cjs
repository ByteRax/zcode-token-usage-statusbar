'use strict';
/* overlay-pet-anim-runtime.test.cjs（H）——受信扩展动画运行时：
 * animator 的扩展帧播放（enterExt/tick/回基底/loop）、adapter.attachExt 与 ext 位图 draw、
 * runtime 的惰性发现/解码挂载/引用计数释放/失败降级。
 * 规格 smart-pet-animations.md（git 历史） §8；加载走 tests/helpers/overlay-extract.cjs。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const EXT_SHA = 'c'.repeat(64);
const EXT_ACTIONS_SRC = {
  'ext-gen': [[0, 4, 260], [0, 5, 260]],
  'sleep-crouch-loop': [[7, 2, 800], [7, 3, 500], [7, 4, 800], [7, 5, 500]]
};
const EXT_ACTIONS = EXT_ACTIONS_SRC;
const EXT_DESC = {
  petKey: 'local-glm-girl', schemaVersion: 1,
  actions: ['ext-gen', 'sleep-crouch-loop'],
  actionFrames: EXT_ACTIONS_SRC,
  sleepSets: ['crouch', 'prone'],
  atlas: { path: 'anim-ext.webp', sha256: EXT_SHA, width: 1536, height: 1872, cellWidth: 192, cellHeight: 208, cols: 8, rows: 9 }
};
function makeCtx(opts = {}) {
  const listReply = opts.listReply === undefined
    ? { ok: true, protocol: 1, extensions: [EXT_DESC], caps: { supported: true } }
    : opts.listReply;
  const loadCalls = [];
  const asset = { width: 1536, height: 2288 };   // 标准图集直通位图（zuPetDecodeStart 直通路径）
  const extBitmap = { width: 1536, height: 1872, closed: 0, close() { this.closed++; } };
  const client = {
    request(action, payload, done) {
      if (action !== 'pet-lib-anim-list') { done({ ok: false, kind: 'unsupported', error: 'unsupported' }); return; }
      if (opts.requestFails) done(null);
      else done(listReply);
    },
    loadAsset(key, sha, done) {
      loadCalls.push({ key, sha });
      if (opts.loadFails || sha !== EXT_SHA) done({ ok: false, error: 'not_found' });
      else done({ ok: true, blob: opts.blob || extBitmap, cached: false });
    }
  };
  const ctx = vm.createContext({
    zuPetClient: opts.noClient ? undefined : client,
    perfMs: () => opts.now === undefined ? 1000 : opts.now,
    createImageBitmap: (blob) => Promise.resolve(blob && blob.width ? blob : { width: 1536, height: 1872, closed: 0, close() { this.closed++; } }),
    window: { __zusageDiag: { trackErr: [] } },
    Date, Math, JSON, Promise, Object, Array, String, Number, Boolean, Map, Set, isFinite,
    setTimeout, clearTimeout,
  });
  vm.runInContext(readOverlayPart('05-pet-sprite.js'), ctx, { filename: '05-pet-sprite.js' });
  vm.runInContext(readOverlayPart('05-pet-anim-runtime.js'), ctx, { filename: '05-pet-anim-runtime.js' });
  return { ctx, client, loadCalls, extBitmap };
}

function makeAdapter(ctx, opts = {}) {
  const asset = { width: 1536, height: 2288 };
  return ctx.zuPetCreateSpriteAdapter({
    petKey: opts.petKey || 'local-glm-girl',
    sha256: 'b'.repeat(64),
    asset: asset,
    version: 2,
    scalePercent: 100
  });
}

const flush = () => new Promise((r) => setTimeout(r, 5));

test('animator plays trusted ext action frames then returns to base', () => {
  const h = makeCtx();
  const ad = makeAdapter(h.ctx);
  assert.equal(ad.attachExt(h.extBitmap, EXT_ACTIONS, ['crouch', 'prone']), true);
  assert.equal(ad.animator.attachExtActions(null) === undefined, true);
  ad.attachExt(h.extBitmap, EXT_ACTIONS, ['crouch', 'prone']);
  assert.equal(ad.animator.enterExt('ext-gen', 1000), true, 'enterExt accepts injected action');
  const f0 = ad.frameAt(1100);
  assert.deepEqual({ row: f0.row, col: f0.col, ext: f0.ext }, { row: 0, col: 4, ext: true });
  const f1 = ad.frameAt(1300);
  assert.deepEqual({ row: f1.row, col: f1.col, ext: f1.ext }, { row: 0, col: 5, ext: true });
  const f2 = ad.frameAt(1600);
  assert.equal(f2.ext, undefined, 'one-shot ext returns to base');
  assert.deepEqual({ row: f2.row, col: f2.col }, { row: 0, col: 0 }, 'back to idle row 0');
});

test('ext loop keeps cycling until standard enter breaks it', () => {
  const h = makeCtx();
  const ad = makeAdapter(h.ctx);
  ad.attachExt(h.extBitmap, EXT_ACTIONS, ['crouch', 'prone']);
  assert.equal(ad.animator.enterExt('sleep-crouch-loop', 1000, true), true);
  assert.equal(ad.frameAt(1500).col, 2, 'holds first loop frame before 800ms');
  assert.equal(ad.frameAt(1900).col, 3, 'second loop frame after 800+500 boundary');
  assert.equal(ad.frameAt(2400).col, 4, 'third loop frame');
  assert.equal(ad.frameAt(3700).col, 2, 'wraps back to first loop frame');
  ad.setStatus('error', 'turn-1', 3800);   // 状态机打断扩展循环
  const f = ad.frameAt(3900);
  assert.equal(f.ext, undefined, 'updatePhase clears ext');
  assert.deepEqual({ row: f.row, col: f.col }, { row: 5, col: 0 }, 'error base row');
});

test('ext frames draw from the ext bitmap with standard geometry', () => {
  const h = makeCtx();
  const ad = makeAdapter(h.ctx);
  ad.attachExt(h.extBitmap, EXT_ACTIONS, ['crouch', 'prone']);
  ad.animator.enterExt('ext-gen', 1000);
  ad.frameAt(1100);
  const calls = [];
  const ok = ad.draw({ fillRect: () => { }, drawImage: (bm, sx, sy, sw, sh) => calls.push({ bm, sx, sy, sw, sh }), imageSmoothingEnabled: false }, 0, 0);
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bm, h.extBitmap, 'draw uses ext bitmap');
  assert.deepEqual([calls[0].sx, calls[0].sy, calls[0].sw, calls[0].sh], [4 * 192, 0, 192, 208]);
  // 未知动作不进入扩展态
  assert.equal(ad.animator.enterExt('no-such', 2000), false);
});

test('runtime attaches ext bitmap lazily via pet-lib-anim-list + loadAsset', async () => {
  const h = makeCtx();
  const ad = makeAdapter(h.ctx);
  const handle = h.ctx.zuPetAnimExtRuntimeAttach(ad);
  assert.equal(ad.extHandle, handle, 'runtime self-wires adapter.extHandle');
  await flush();
  assert.deepEqual(h.loadCalls, [{ key: 'local-glm-girl', sha: EXT_SHA }], 'loads atlas by declared sha');
  assert.equal(ad.extBitmap, h.extBitmap, 'ext bitmap attached');
  assert.ok(ad.animator.extActions && ad.animator.extActions['ext-gen'], 'action map injected');
  assert.equal(ad.animator.enterExt('ext-gen', 1000), true, 'ext playable after attach');
  // dispose 释放引用：refs 归零后位图 close
  ad.dispose();
  await flush();
  assert.equal(h.extBitmap.closed, 1, 'bitmap closed once refs hit zero');
  handle.release();
  await flush();
  assert.equal(h.extBitmap.closed, 1, 'double release is idempotent');
});

test('two adapters share one bitmap until both release', async () => {
  const h = makeCtx();
  const a1 = makeAdapter(h.ctx);
  const h1 = h.ctx.zuPetAnimExtRuntimeAttach(a1);
  const a2 = makeAdapter(h.ctx);
  const h2 = h.ctx.zuPetAnimExtRuntimeAttach(a2);
  await flush();
  assert.equal(h.loadCalls.length, 1, 'single loadAsset (shared entry)');
  a1.dispose();
  await flush();
  assert.equal(h.extBitmap.closed, 0, 'bitmap survives while a2 holds a ref');
  a2.dispose();
  await flush();
  assert.equal(h.extBitmap.closed, 1, 'closed after last release');
  h1.release(); h2.release();
});

test('unsupported caps and failed loads degrade without storms', async () => {
  const h = makeCtx({ listReply: { ok: true, protocol: 1, extensions: [], caps: { supported: false, reason: 'no-licensed-assets' } } });
  const ad = makeAdapter(h.ctx);
  const handle = h.ctx.zuPetAnimExtRuntimeAttach(ad);
  await flush();
  assert.deepEqual(h.loadCalls, [], 'no loadAsset when caps unsupported');
  assert.equal(ad.extBitmap, null);
  handle.release();

  const h2 = makeCtx({ loadFails: true });
  const ad2 = makeAdapter(h2.ctx);
  const handle2 = h2.ctx.zuPetAnimExtRuntimeAttach(ad2);
  await flush();
  assert.equal(h2.loadCalls.length, 1);
  const before = h2.loadCalls.length;
  const ad3 = makeAdapter(h2.ctx);
  h2.ctx.zuPetAnimExtRuntimeAttach(ad3);
  await flush();
  assert.ok(h2.loadCalls.length <= before + 1, 'failure cooldown limits retry storm');
  handle2.release();
});

test('caps helper falls back to empty when list is unavailable', async () => {
  const h = makeCtx({ noClient: true });
  let got = null;
  h.ctx.zuPetAnimExtCaps((reply) => { got = reply; });
  await flush();
  const view = JSON.parse(JSON.stringify({ ok: got.ok, caps: got.caps, extensions: got.extensions }));
  assert.deepEqual(view, { ok: true, caps: { supported: false, reason: 'no-licensed-assets' }, extensions: [] });
});
