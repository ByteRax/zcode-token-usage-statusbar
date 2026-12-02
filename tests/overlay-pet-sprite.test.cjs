'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pet-sprite.js');

function makeCtx(opts = {}) {
  const clock = { now: opts.now === undefined ? 1000 : opts.now };
  const timers = [];
  const docListeners = [];
  const winListeners = [];
  const drawCalls = [];
  let scanData = opts.scanData || null;
  let measureCount = 0;
  const canvasCtx = {
    imageSmoothingEnabled: undefined,
    drawImage(...args) { drawCalls.push(args); },
    getImageData() {
      if (scanData) return { data: scanData };
      throw new Error('no pixels in fixture');
    },
  };
  const doc = {
    createElement() {
      return { tagName: 'CANVAS', width: 0, height: 0, getContext: () => canvasCtx };
    },
    addEventListener(type, fn, cap) { docListeners.push({ type, fn, cap: !!cap }); },
    removeEventListener(type, fn, cap) {
      const i = docListeners.findIndex((r) => r.type === type && r.fn === fn && r.cap === !!cap);
      if (i >= 0) docListeners.splice(i, 1);
    },
  };
  const win = {
    __zusageDiag: opts.diag === null ? undefined : (opts.diag || { gen: 1 }),
    addEventListener(type, fn) { winListeners.push({ type, fn }); },
    removeEventListener(type, fn) {
      const i = winListeners.findIndex((r) => r.type === type && r.fn === fn);
      if (i >= 0) winListeners.splice(i, 1);
    },
  };
  const sandbox = {
    MY_GEN: 'gen-pet-1',
    stale: () => false,
    zuDocHidden: () => false,
    mobileMode: false,
    perfMs: () => clock.now,
    window: win,
    document: doc,
    Date, Math, JSON, Map, Set, Promise, String, Number, Object, Array, Boolean,
    setTimeout(fn, ms) {
      const t = { fn, ms, cleared: false, unref() { } };
      timers.push(t);
      return t;
    },
    clearTimeout(t) {
      if (t) { t.cleared = true; const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); }
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return {
    ctx: sandbox, clock, timers, docListeners, winListeners, drawCalls, canvasCtx, win,
    setScanData(v) { scanData = v; },
    flushTimers() { while (timers.length) timers.shift().fn(); },
    flushMicrotasks: () => new Promise((resolve) => setImmediate(resolve)),
  };
}

function makeBitmap(w, h) {
  return { width: w, height: h, closed: false, close() { this.closed = true; } };
}

function makeEl(rect) {
  let calls = 0;
  return {
    getBoundingClientRect() {
      calls++;
      return rect || { left: 100, top: 100, width: 72, height: 78 };
    },
    get measureCount() { return calls; },
  };
}

function readyAdapter(h, opts = {}) {
  const bitmap = opts.bitmap || makeBitmap(1536, 2288);
  const adapter = h.ctx.zuPetCreateSpriteAdapter(Object.assign({
    petKey: 'local-glm-girl', sha256: 'a'.repeat(64), asset: bitmap,
  }, opts.adapter || {}));
  return { adapter, bitmap };
}

test('top-level evaluation has zero side effects', () => {
  const sandbox = { MY_GEN: '1', stale: () => false, zuDocHidden: () => false };
  vm.createContext(sandbox);
  assert.doesNotThrow(() => vm.runInContext(SRC, sandbox));
  for (const name of ['zuPetCreateSpriteAdapter', 'zuPetAnimator', 'zuPetSpriteGeometry',
    'zuPetPhasePose', 'zuPetLookFrame', 'zuPetLookSubscribe', 'zuPetLookUnsubscribe',
    'zuPetLookInvalidateRect', 'zuPetLookSyncArm', 'zuPetDiag']) {
    assert.equal(typeof sandbox[name], 'function', name);
  }
});

test('hover dwell, cooldown, return to current phase', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.hover(true, 0);
  assert.equal(a.tick(299).row, 0);
  assert.equal(a.tick(300).row, 3);
  a.updatePhase('typing', 'a', 310);
  assert.equal(a.tick(310).row, 7);
  a.hover(true, 500);
  assert.equal(a.tick(800).row, 7);
});

test('abort is not success; successful turn only once; missing turnKey never celebrates', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.updatePhase('thinking', 'a', 0);
  a.updatePhase('idle', 'a', 5);
  assert.equal(a.name, 'idle');
  a.updatePhase('success', 'a', 10);
  assert.equal(a.name, 'review');
  a.updatePhase('success', 'a', 11);
  assert.equal(a.name, 'review');
  a.updatePhase('idle', 'a', 20);
  assert.equal(a.name, 'review');
  a.tick(2000);
  a.updatePhase('success', 'a', 2030);
  assert.equal(a.name, 'idle');
  const b = new h.ctx.zuPetAnimator({});
  b.updatePhase('thinking', 't', 0);
  b.updatePhase('abort', 't', 5);
  assert.equal(b.name, 'idle');
  b.updatePhase('success', 't', 6);
  assert.equal(b.name, 'idle', 'abort invalidates pending celebration for that turn');
  const c = new h.ctx.zuPetAnimator({});
  c.updatePhase('completedInterrupted', 't', 0);
  c.updatePhase('success', 't', 5);
  assert.equal(c.name, 'idle', 'completedInterrupted behaves as abort: no celebration');
  const d = new h.ctx.zuPetAnimator({});
  d.updatePhase('thinking', 't', 0);
  d.updatePhase('success', null, 5);
  d.updatePhase('success', '', 6);
  assert.equal(d.name, 'idle', 'fail-closed: success without turnKey does not celebrate');
});

test('drag direction and pending success', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.updatePhase('thinking', 'a', 0);
  a.dragStart(10);
  a.dragMove(8, 0, 20);
  assert.equal(a.name, 'idle');
  a.dragMove(5, 0, 30);
  assert.equal(a.name, 'running-right');
  a.updatePhase('success', 'a', 40);
  a.dragEnd(50);
  assert.equal(a.name, 'review');
});

test('drag cancellation uses same release and latest error', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.dragStart(0);
  a.dragMove(-13, 1, 10);
  assert.equal(a.name, 'running-left');
  a.tick(300);
  assert.equal(a.name, 'idle');
  a.updatePhase('error', 'a', 310);
  a.dragEnd(320);
  assert.equal(a.name, 'failed');
});

test('look hysteresis, v1/reduced fallback', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({ radius: 100 });
  a.pointerGaze(100, 0, 0);
  assert.equal(a.tick(1).row, 9);
  a.pointerGaze(130, 0, 2);
  assert.equal(a.tick(2).row, 9);
  a.pointerGaze(151, 0, 3);
  assert.equal(a.tick(3).row, 0);
  a.updatePhase('thinking', 'a', 4);
  a.pointerGaze(50, 0, 5);
  assert.equal(a.tick(5).row, 7);
  a.setReduced(true, 6);
  assert.deepEqual({ ...a.tick(7) }, { row: 7, col: 0 }, 'reduced shows static first frame of current base pose');
  a.updatePhase('idle', 'a', 8);
  assert.deepEqual({ ...a.tick(9) }, { row: 0, col: 0 });
  const v1 = new h.ctx.zuPetAnimator({ version: 1 });
  v1.pointerGaze(50, 0, 0);
  assert.equal(v1.tick(0).row, 0);
  assert.equal(v1.gaze, null);
});

test('pending completion survives same-turn idle; new turn invalidates it', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.dragStart(0);
  a.updatePhase('success', 's/a', 10);
  a.updatePhase('idle', 's/a', 20);
  a.dragEnd(30);
  assert.equal(a.name, 'review');
  a.dragStart(40);
  a.updatePhase('success', 's/b', 50);
  a.updatePhase('thinking', 's/c', 60);
  a.dragEnd(70);
  assert.equal(a.name, 'running');
});

test('hide or cancel clears drag and pending success; hidden completion not replayed', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.dragStart(0);
  a.updatePhase('success', 's/a', 10);
  a.setHidden(true, 20);
  assert.equal(a.drag, false);
  a.updatePhase('success', 's/b', 30);
  a.setHidden(false, 40);
  assert.equal(a.name, 'idle');
  const b = new h.ctx.zuPetAnimator({});
  b.dragStart(50);
  b.updatePhase('success', 's/c', 60);
  b.dragEnd(70, { cancel: true });
  assert.equal(b.name, 'idle');
});

test('waiting/error override pending hover; switching turn clears dwell', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.hover(true, 0);
  a.updatePhase('error', 's/a', 100);
  assert.equal(a.tick(400).row, 5);
  a.hover(true, 500);
  assert.equal(a.tick(900).row, 5);
  a.updatePhase('waiting', 's/b', 1000);
  a.hover(true, 1000);
  assert.equal(a.tick(1400).row, 6);
  a.updatePhase('idle', 's/c', 1500);
  a.hover(true, 1600);
  a.updatePhase('idle', 's/d', 1700);
  assert.equal(a.tick(2000).row, 0);
});

test('same running phase preserves frame deadline and elapsed time catches up', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.updatePhase('thinking', 's/a', 0);
  a.tick(130);
  const next = a.next;
  a.updatePhase('typing', 's/a', 150);
  assert.equal(a.next, next);
  assert.equal(a.tick(490).col, 4);
});

test('gaze deadzone returns idle, revisit old completion is not repeated', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  a.pointerGaze(0, -100, 0);
  assert.equal(a.tick(1).row, 9);
  a.pointerGaze(2, 1, 10);
  assert.equal(a.tick(11).row, 0);
  a.updatePhase('success', 's/a', 20);
  a.updatePhase('success', 's/b', 30);
  a.updatePhase('success', 's/a', 40);
  assert.equal(a.name, 'idle');
});

test('16 compass frames; v1 never reaches rows 9-10 on any path', () => {
  const h = makeCtx();
  const lookFrame = h.ctx.zuPetLookFrame;
  for (let i = 0; i < 16; i++) {
    const ang = i * Math.PI / 8;
    assert.deepEqual({ ...lookFrame(Math.sin(ang), -Math.cos(ang)) }, { row: 9 + Math.floor(i / 8), col: i % 8 });
  }
  assert.equal(lookFrame(0, 0), null);
  assert.equal(lookFrame(NaN, 5), null);
  assert.equal(lookFrame(3, Infinity), null);
  const v1 = new h.ctx.zuPetAnimator({ version: 1 });
  for (const [dx, dy] of [[0, -100], [100, 0], [0, 100], [-100, 0], [70, -70]]) {
    v1.pointerGaze(dx, dy, 0);
    const f = v1.tick(1);
    assert.equal(v1.gaze, null, 'v1 must not hold a gaze frame');
    assert.ok(f.row >= 0 && f.row <= 8, 'v1 frame row stays in the standard nine rows');
  }
  const v1drag = new h.ctx.zuPetAnimator({ version: 1 });
  v1drag.dragStart(0);
  v1drag.pointerGaze(0, -300, 1);
  assert.equal(v1drag.gaze, null, 'v1 gaze is refused even from the drag path');
});

test('success dedup caps at 256 with oldest-turn eviction', () => {
  const h = makeCtx();
  const a = new h.ctx.zuPetAnimator({});
  for (let i = 0; i < 256; i++) a.updatePhase('success', 'turn-' + i, i);
  assert.equal(a.successKeys.length, 256);
  a.updatePhase('success', 'turn-256', 256);
  assert.equal(a.successKeys.length, 256, 'cap holds');
  assert.equal(a.successMap['turn-0'], undefined, 'oldest turn evicted');
  assert.equal(a.successMap['turn-1'], 1);
  a.updatePhase('success', 'turn-0', 257);
  assert.equal(a.name, 'review', 'evicted turn may celebrate again');
});

test('phasePose maps contract 5 plus pendingApproval and completedInterrupted', () => {
  const h = makeCtx();
  const pp = h.ctx.zuPetPhasePose;
  for (const p of ['thinking', 'typing', 'building', 'compacting', 'subagent']) assert.equal(pp(p), 'running', p);
  assert.equal(pp('waiting'), 'waiting');
  assert.equal(pp('pendingApproval'), 'waiting');
  for (const p of ['failed', 'error', 'ratelimit']) assert.equal(pp(p), 'failed', p);
  for (const p of ['success', 'abort', 'completedInterrupted', 'idle', 'unknown-thing']) assert.equal(pp(p), 'idle', p);
  assert.equal(pp(undefined), 'idle');
  const a = new h.ctx.zuPetAnimator({});
  a.updatePhase('pendingApproval', 's', 0);
  assert.equal(a.tick(1).row, 6, 'pendingApproval drives the waiting row');
  const b = new h.ctx.zuPetAnimator({});
  b.dragStart(0);
  b.updatePhase('success', 's/a', 10);
  b.updatePhase('completedInterrupted', 's/a', 20);
  b.dragEnd(30);
  assert.equal(b.name, 'idle', 'completedInterrupted clears the pending celebration');
});

test('geometry integer sizes across the seven slider steps', () => {
  const h = makeCtx();
  const geo = h.ctx.zuPetSpriteGeometry;
  const table = [
    [50, 3, 36, 39], [67, 4, 48, 52], [83, 5, 60, 65], [100, 6, 72, 78],
    [117, 7, 84, 91], [133, 8, 96, 104], [150, 9, 108, 117],
  ];
  for (const [pct, k, w, hh] of table) {
    const g = geo(2, pct, null);
    assert.equal(g.k, k, 'k at ' + pct + '%');
    assert.equal(g.drawScale, k / 16, 'drawScale at ' + pct + '%');
    assert.equal(g.w, w, 'canvas w at ' + pct + '%');
    assert.equal(g.h, hh, 'canvas h at ' + pct + '%');
  }
  assert.equal(geo(2, 40, null).k, 3, 'clamped low');
  assert.equal(geo(2, 200, null).k, 9, 'clamped high');
  assert.equal(geo(2, 0, null).k, 6, 'invalid percent falls back to 100');
});

test('feet anchor rounds source (100,182) per k', () => {
  const h = makeCtx();
  const geo = h.ctx.zuPetSpriteGeometry;
  const expect = [[50, 19, 34], [67, 25, 46], [83, 31, 57], [100, 38, 68], [117, 44, 80], [133, 50, 91], [150, 56, 102]];
  for (const [pct, ax, ay] of expect) {
    const g = geo(2, pct, null);
    assert.equal(g.feetAnchorX, ax, 'anchorX at ' + pct + '%');
    assert.equal(g.feetAnchorY, ay, 'anchorY at ' + pct + '%');
  }
});

test('floor collision uses opaque bounds not the whole cell; static fallback when scan fails', () => {
  const h = makeCtx();
  const geo = h.ctx.zuPetSpriteGeometry;
  const g1 = geo(2, 100, { x0: 40, y0: 30, x1: 150, y1: 180 });
  assert.equal(g1.collisionW, 42);
  assert.equal(g1.collisionH, 57);
  assert.equal(g1.collisionOffsetX, 15);
  assert.equal(g1.collisionOffsetY, 11);
  const g0 = geo(2, 100, null);
  assert.deepEqual({ ...g0.bounds }, { x0: 26, y0: 22, x1: 172, y1: 182 }, 'static fallback bounds');
  assert.equal(g0.collisionW, 55);
  assert.equal(g0.collisionH, 60);
  assert.equal(g0.collisionOffsetX, 9);
  assert.equal(g0.collisionOffsetY, 8);
  assert.equal(g0.collisionW < g0.w, true, 'collision is smaller than the full cell');
  const gBad = geo(2, 100, { x0: 10, y0: 10, x1: 5, y1: 20 });
  assert.deepEqual({ ...gBad.bounds }, { x0: 26, y0: 22, x1: 172, y1: 182 }, 'degenerate bounds fall back');
});

test('adapter scans idle frame alpha and shares the bitmap by refcount per key+sha', async () => {
  const h = makeCtx();
  const bitmap = makeBitmap(1536, 1872);
  const data = new Uint8Array(192 * 208 * 4);
  for (let y = 30; y < 180; y++) {
    for (let x = 40; x < 150; x++) data[(y * 192 + x) * 4 + 3] = 255;
  }
  h.setScanData(data);
  let decodeCalls = 0;
  h.ctx.createImageBitmap = () => { decodeCalls++; return Promise.resolve(bitmap); };
  const blob = { size: 15536, type: 'image/webp' };
  const a = h.ctx.zuPetCreateSpriteAdapter({ petKey: 'local-glm-girl', sha256: 'b'.repeat(64), asset: blob });
  const b = h.ctx.zuPetCreateSpriteAdapter({ petKey: 'local-glm-girl', sha256: 'b'.repeat(64), asset: blob });
  await h.flushMicrotasks();
  assert.equal(decodeCalls, 1, 'one decode per key+sha');
  assert.equal(a.slot.state, 'ready');
  assert.ok(a.slot === b.slot, 'shared decode slot');
  assert.deepEqual({ ...a.slot.bounds }, { x0: 40, y0: 30, x1: 150, y1: 180 }, 'alpha scan of idle frame');
  assert.equal(a.geo().collisionW, 42, 'geo uses scanned bounds');
  assert.equal(h.ctx.zuPetDiag().decodeCacheBytes, 1536 * 1872 * 4);
  assert.equal(h.ctx.zuPetDiag().sprites, 1, 'one live slot despite two adapters');
  a.dispose();
  assert.equal(bitmap.closed, false, 'bitmap survives while one adapter still holds it');
  assert.equal(a.slot.refs, 1);
  b.dispose();
  assert.equal(bitmap.closed, true, 'bitmap closed when the last reference drops');
  assert.equal(h.ctx.zuPetDiag().decodeCacheBytes, 0);
  assert.equal(h.ctx.zuPetDiag().sprites, 0);
});

test('adapter rejects wrong atlas dimensions with bad_atlas', () => {
  const h = makeCtx();
  const errors = [];
  const small = makeBitmap(100, 100);
  const a = h.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-x', sha256: 'c'.repeat(64), asset: small, onError: (code) => errors.push(code),
  });
  assert.deepEqual(errors, ['bad_atlas']);
  assert.equal(a.slot.state, 'failed');
  assert.equal(h.ctx.zuPetDiag().sprites, 0, 'failed slot never counts as live');
  const b = h.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-x', sha256: 'c'.repeat(64), asset: makeBitmap(1536, 2080), onError: (code) => errors.push(code),
  });
  assert.deepEqual(errors, ['bad_atlas', 'bad_atlas']);
  assert.equal(b.frameAt(1000).row, 0, 'failed adapter still answers frames');
  assert.equal(b.draw(h.canvasCtx, 0, 0), false, 'failed adapter never draws');
});

test('in-flight decode is discarded when dispose wins the race', async () => {
  const h = makeCtx();
  const bitmap = makeBitmap(1536, 2288);
  let resolveDecode;
  h.ctx.createImageBitmap = () => new Promise((resolve) => { resolveDecode = resolve; });
  const blob = { size: 18894, type: 'image/webp' };
  const a = h.ctx.zuPetCreateSpriteAdapter({ petKey: 'local-y', sha256: 'd'.repeat(64), asset: blob });
  assert.equal(a.slot.state, 'pending');
  a.dispose();
  resolveDecode(bitmap);
  await h.flushMicrotasks();
  assert.equal(bitmap.closed, true, 'late decode result is closed, not cached');
  assert.equal(a.slot.state, 'discarded');
  assert.equal(h.ctx.zuPetDiag().decodeCacheBytes, 0);
  const again = h.ctx.zuPetCreateSpriteAdapter({ petKey: 'local-y', sha256: 'd'.repeat(64), asset: blob });
  assert.equal(again.slot.state, 'pending', 'next adapter starts a fresh decode');
});

test('onReady fires once when the bitmap becomes usable: async on first decode, sync on a cache hit, never after dispose', async () => {
  const h = makeCtx();
  const bitmap = makeBitmap(1536, 2288);
  let resolveDecode;
  let decodeCalls = 0;
  h.ctx.createImageBitmap = () => { decodeCalls++; return new Promise((resolve) => { resolveDecode = resolve; }); };
  const opts = { petKey: 'local-z', sha256: 'e'.repeat(64), asset: { size: 18894, type: 'image/webp' } };
  const calls = [];
  let a;
  a = h.ctx.zuPetCreateSpriteAdapter(Object.assign({ onReady: function (ad) { calls.push(['a', ad === a, ad.slot.state]); } }, opts));
  assert.deepEqual(calls, [], 'not ready before the decode settles');
  resolveDecode(bitmap);
  await h.flushMicrotasks();
  assert.deepEqual(calls, [['a', true, 'ready']], 'fired once, with the adapter itself, when the slot turns ready');
  const b = h.ctx.zuPetCreateSpriteAdapter(Object.assign({ onReady: function () { calls.push(['b']); } }, opts));
  assert.deepEqual(calls[1], ['b'], 'cache hit: onReady fires synchronously at creation');
  assert.equal(decodeCalls, 1, 'the second adapter shares the decoded bitmap');
  a.dispose();
  b.dispose();
  let resolve2;
  h.ctx.createImageBitmap = () => new Promise((resolve) => { resolve2 = resolve; });
  let late = 0;
  const c = h.ctx.zuPetCreateSpriteAdapter({ petKey: 'local-w', sha256: 'f'.repeat(64), asset: { size: 10, type: 'image/webp' }, onReady: function () { late++; } });
  c.dispose();
  resolve2(bitmap);
  await h.flushMicrotasks();
  assert.equal(late, 0, 'an adapter disposed before the decode settles never hears onReady');
});

test('drawImage subrect with smoothing off for pixel atlas; draws only the current frame', () => {
  const h = makeCtx();
  const { adapter, bitmap } = readyAdapter(h);
  adapter.frameAt(1000);
  const base = h.drawCalls.length;   // decode settle 的 alpha 扫描也走同一 canvasCtx，先记基线
  const ok = adapter.draw(h.canvasCtx, 10, 20);
  assert.equal(ok, true);
  assert.equal(h.drawCalls.length, base + 1);
  assert.deepEqual(h.drawCalls[base], [bitmap, 0, 0, 192, 208, 10, 20, 72, 78], 'idle frame 0,0 at 100%');
  assert.equal(h.canvasCtx.imageSmoothingEnabled, false, 'pixel art: smoothing off');
  adapter.setPointer(0, -100, 1000);
  adapter.frameAt(1001);
  adapter.draw(h.canvasCtx, 0, 0);
  assert.deepEqual(h.drawCalls[base + 1], [bitmap, 0, 9 * 208, 192, 208, 0, 0, 72, 78], 'gaze row 9 subrect');
  const smooth = h.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-smooth', sha256: 'e'.repeat(64), asset: makeBitmap(1536, 1872), pixelated: false,
  });
  smooth.draw(h.canvasCtx, 0, 0);
  assert.equal(h.canvasCtx.imageSmoothingEnabled, true, 'non-pixel source opts in');
  assert.ok(h.ctx.zuPetDiag().draws >= 2);
});

test('adapter owns no timers and no raf; teardown leaves nothing behind', () => {
  const h = makeCtx();
  assert.ok(!/setInterval\(/.test(SRC), 'no setInterval literal (contract 11)');
  assert.ok(!/createVisibleInterval\(/.test(SRC), 'no createVisibleInterval literal (contract 11)');
  assert.ok(!/requestAnimationFrame/.test(SRC), 'no raf in the shard');
  assert.ok(!/\*\//.test(SRC), 'no block-comment closer anywhere');
  const { adapter } = readyAdapter(h);
  adapter.setEl(makeEl());
  h.ctx.zuPetLookSubscribe(adapter);
  adapter.dispose();
  h.ctx.zuPetLookSyncArm();
  assert.equal(h.timers.length, 0, 'no pending timers after dispose');
  assert.equal(h.docListeners.length, 0, 'no document listeners after dispose');
  assert.equal(h.winListeners.length, 0, 'no window listeners after dispose');
});

test('shared look tracker mounts one document listener only while an eligible pet exists', () => {
  const h = makeCtx();
  const { adapter } = readyAdapter(h);
  const el = makeEl();
  adapter.setEl(el);
  h.ctx.zuPetLookSubscribe(adapter);
  assert.equal(h.docListeners.filter((r) => r.type === 'pointermove').length, 1, 'exactly one document pointermove');
  assert.equal(h.winListeners.filter((r) => r.type === 'resize').length, 1);
  assert.equal(h.ctx.zuPetDiag().listeners, 2);
  adapter.setHidden(true, 1000);
  h.ctx.zuPetLookSyncArm();
  assert.equal(h.docListeners.length, 0, 'hidden pet disarms the tracker');
  assert.equal(h.ctx.zuPetDiag().listeners, 0);
  adapter.setHidden(false, 1100);
  h.ctx.zuPetLookSyncArm();
  assert.equal(h.docListeners.length, 1, 're-eligible pet re-arms');
  const v1 = h.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-v1', sha256: 'f'.repeat(64), asset: makeBitmap(1536, 1872), version: 1,
  });
  v1.setEl(makeEl());
  h.ctx.zuPetLookSubscribe(v1);
  assert.equal(h.docListeners.length, 1, 'v1 pet alone never arms the tracker');
  h.ctx.zuPetLookUnsubscribe(adapter);
  h.ctx.zuPetLookUnsubscribe(v1);
  assert.equal(h.docListeners.length, 0, 'all pets gone: tracker detached');
  assert.equal(h.ctx.zuPetDiag().listeners, 0);
});

test('look tracker throttles at 80ms with trailing beat and updates all pets in one pass', () => {
  const h = makeCtx();
  const { adapter: a } = readyAdapter(h, { adapter: { petKey: 'p-a' } });
  const { adapter: b } = readyAdapter(h, { adapter: { petKey: 'p-b', sha256: 'b'.repeat(64) } });
  const elA = makeEl({ left: 100, top: 100, width: 72, height: 78 });
  const elB = makeEl({ left: 200, top: 100, width: 72, height: 78 });
  a.setEl(elA);
  b.setEl(elB);
  h.ctx.zuPetLookSubscribe(a);
  h.ctx.zuPetLookSubscribe(b);
  const fire = (x, y) => {
    const listener = h.docListeners.find((r) => r.type === 'pointermove').fn;
    listener({ clientX: x, clientY: y });
  };
  h.clock.now = 1000;
  fire(100, 22);   // straight above a: gaze up for a, above-left for b
  assert.ok(a.animator.gaze, 'leading edge processes immediately');
  assert.ok(b.animator.gaze, 'both pets updated in the same pass');
  const firstA = a.animator.gaze;
  h.clock.now = 1020;
  fire(300, 22);   // within the throttle window: parked as the trailing event
  assert.equal(h.timers.length, 1, 'one trailing timer');
  assert.equal(h.ctx.zuPetDiag().timers, 1);
  assert.deepEqual({ ...a.animator.gaze }, { ...firstA }, 'throttled event does not apply yet');
  h.clock.now = 1040;
  fire(300, 22);   // still inside the same window: trailing event replaced
  h.flushTimers();
  assert.equal(h.timers.length, 0, 'timer settled and cleared');
  assert.deepEqual({ ...a.animator.gaze }, { row: 9, col: 2 }, 'trailing beat applied the last pointer');
  assert.deepEqual({ ...b.animator.gaze }, { row: 9, col: 1 }, 'b updated from the same beat');
  assert.equal(elA.measureCount, 1, 'rect cached, not re-measured per event');
  assert.equal(h.ctx.zuPetDiag().lookActive, 1);
});

test('look rect cache invalidates on demand and on resize', () => {
  const h = makeCtx();
  const { adapter } = readyAdapter(h);
  const el = makeEl();
  adapter.setEl(el);
  h.ctx.zuPetLookSubscribe(adapter);
  const fire = (x, y) => h.docListeners.find((r) => r.type === 'pointermove').fn({ clientX: x, clientY: y });
  h.clock.now = 2000;
  fire(100, 22);
  const afterFirst = el.measureCount;
  assert.equal(afterFirst, 1, 'measured once');
  h.clock.now = 2100;
  fire(100, 22);
  assert.equal(el.measureCount, afterFirst, 'cached rect reused');
  h.ctx.zuPetLookInvalidateRect(adapter);
  h.clock.now = 2200;
  fire(100, 22);
  assert.equal(el.measureCount, afterFirst + 1, 'invalidation forces a re-measure');
  const resize = h.winListeners.find((r) => r.type === 'resize');
  assert.ok(resize, 'resize listener mounted');
  resize.fn();
  h.clock.now = 2300;
  fire(100, 22);
  assert.equal(el.measureCount, afterFirst + 2, 'resize invalidates all cached rects');
});

test('diag probe updates in place and is exposed via zuPetDiag', () => {
  const h = makeCtx();
  const diag = h.ctx.zuPetDiag();
  assert.ok(diag === h.win.__zusageDiag.pet, 'same object reference published on window');
  const before = diag;
  const { adapter } = readyAdapter(h);
  adapter.setEl(makeEl());
  h.ctx.zuPetLookSubscribe(adapter);
  assert.ok(before === h.ctx.zuPetDiag(), 'object identity is never replaced');
  assert.equal(diag.listeners, 2);
  assert.ok(diag.ticks >= 0 && diag.decodeCacheBytes > 0);
  adapter.dispose();
  assert.equal(diag.listeners, 0, 'listener count returns to zero after dispose');
  assert.equal(diag.sprites, 0);
  assert.equal(diag.decodeCacheBytes, 0);
  assert.equal(diag.timers, 0);
  assert.ok(diag.lastTickAt > 0 || diag.draws === 0, 'lastTickAt tracks activity');
});

test('onError fires exactly once with adapter arg; async failure skips disposed and notifies live waiter; bad_atlas closes bitmap', async () => {
  // (a) 同步 bad_image 只触发一次且传入 adapter 自身
  const h1 = makeCtx();
  const syncCalls = [];
  const a1 = h1.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-sync-bad', sha256: '1'.repeat(64), asset: { size: 10 }, version: 2,
    onError: (code, self) => syncCalls.push([code, self]),
  });
  assert.equal(syncCalls.length, 1, 'sync bad_image fires onError exactly once');
  assert.equal(syncCalls[0][0], 'bad_image');
  assert.ok(syncCalls[0][1] === a1, 'onError receives adapter instance');
  a1.dispose();

  // (b) 异步共享槽 bad_image：已 dispose 的 A 不收回调，存活的 B 收到一次
  const h2 = makeCtx();
  let rejectDecode;
  h2.ctx.createImageBitmap = () => new Promise((_, rej) => { rejectDecode = rej; });
  const errA = [], errB = [];
  const sha2 = '2'.repeat(64);
  const a2 = h2.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-shared-err', sha256: sha2, asset: { size: 10 }, version: 2,
    onError: (code, self) => errA.push([code, self]),
  });
  const b2 = h2.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-shared-err', sha256: sha2, asset: { size: 10 }, version: 2,
    onError: (code, self) => errB.push([code, self]),
  });
  a2.dispose();
  rejectDecode(new Error('corrupt'));
  await h2.flushMicrotasks();
  assert.equal(errA.length, 0, 'disposed adapter must not receive onError');
  assert.equal(errB.length, 1, 'live second waiter receives onError once');
  assert.equal(errB[0][0], 'bad_image');
  assert.ok(errB[0][1] === b2);
  b2.dispose();

  // (c) 异步 bad_atlas 必须关闭异常位图不泄漏
  const h3 = makeCtx();
  const badBmp = makeBitmap(500, 500);
  h3.ctx.createImageBitmap = () => Promise.resolve(badBmp);
  const errC = [];
  const a3 = h3.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-bad-atlas-async', sha256: '3'.repeat(64), asset: { size: 10 }, version: 2,
    onError: (code, self) => errC.push([code, self]),
  });
  await h3.flushMicrotasks();
  assert.equal(errC.length, 1);
  assert.equal(errC[0][0], 'bad_atlas');
  assert.ok(errC[0][1] === a3);
  assert.equal(badBmp.closed, true, 'bad_atlas closes decoded bitmap');
  a3.dispose();
});

test('V1 bitmap (1536x1872) clamps version to 1 on sync & async decode and draw never clips out of bounds', async () => {
  // 同步 V1 位图但 version 缺省（默认 2）：钳制为 1，不进入 row 9/10，drawImage 不越界
  const h = makeCtx();
  const v1Bmp = makeBitmap(1536, 1872);
  const ad = h.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-v1-clamp', sha256: '4'.repeat(64), asset: v1Bmp,
  });
  assert.equal(ad.version, 1, 'adapter version clamped to 1');
  assert.equal(ad.animator.version, 1, 'animator version clamped to 1');
  assert.equal(ad.geo().version, 1, 'geo reflects clamped version');
  ad.setPointer(0, -100, 1000);
  const fr = ad.frameAt(1000);
  assert.equal(fr.row, 0, 'V1 bitmap refuses gaze rows');
  const base = h.drawCalls.length;
  assert.equal(ad.draw(h.canvasCtx, 0, 0), true);
  const [, sx, sy, sw, sh] = h.drawCalls[base];
  assert.ok(sx >= 0 && sy >= 0 && sx + sw <= v1Bmp.width && sy + sh <= v1Bmp.height, 'draw stays within V1 bounds');
  ad.dispose();

  // 异步解码落定前设过 gaze，落定为 V1 位图时清除 gaze 并钳制 version=1
  const h2 = makeCtx();
  let resolveDecode;
  h2.ctx.createImageBitmap = () => new Promise((r) => { resolveDecode = r; });
  const ad2 = h2.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-v1-async', sha256: '5'.repeat(64), asset: { size: 10 }, version: 2,
  });
  ad2.setPointer(0, -100, 1000);
  assert.equal(ad2.frameAt(1000).row, 9, 'before decode settles, provisional version=2');
  const v1Bmp2 = makeBitmap(1536, 1872);
  resolveDecode(v1Bmp2);
  await h2.flushMicrotasks();
  assert.equal(ad2.version, 1);
  assert.equal(ad2.animator.version, 1);
  assert.equal(ad2.animator.gaze, null, 'provisional gaze cleared on V1 clamp');
  // 即使在 frameAt 重算前立即 draw，draw() 越界兜底也不得越界裁切
  const base2 = h2.drawCalls.length;
  assert.equal(ad2.draw(h2.canvasCtx, 0, 0), true);
  const call2 = h2.drawCalls[base2];
  assert.ok(call2[2] + call2[4] <= v1Bmp2.height, 'draw fallback prevents OOB even before next frameAt');
  ad2.dispose();
});

test('reducedMotion shows static first frame of current base pose (failed/waiting/running/idle); hidden stays {0,0}', () => {
  const h = makeCtx();
  const ad = h.ctx.zuPetCreateSpriteAdapter({
    petKey: 'local-red-poses', sha256: '6'.repeat(64), asset: makeBitmap(1536, 2288), version: 2, reducedMotion: true,
  });
  ad.setStatus('failed', 's1:t1', 1000);
  assert.deepEqual({ ...ad.frameAt(1100) }, { row: 5, col: 0 }, 'failed static frame');
  ad.setStatus('waiting', 's1:t1', 1200);
  assert.deepEqual({ ...ad.frameAt(1300) }, { row: 6, col: 0 }, 'waiting static frame');
  ad.setStatus('thinking', 's1:t1', 1400);
  assert.deepEqual({ ...ad.frameAt(1500) }, { row: 7, col: 0 }, 'running static frame');
  ad.setStatus('idle', 's1:t1', 1600);
  assert.deepEqual({ ...ad.frameAt(1700) }, { row: 0, col: 0 }, 'idle static frame');
  // hidden 仍冻结待机首帧 {row:0, col:0}
  ad.setStatus('failed', 's1:t2', 1800);
  ad.setHidden(true, 1850);
  assert.deepEqual({ ...ad.frameAt(1900) }, { row: 0, col: 0 }, 'hidden freezes at {0,0}');
  ad.dispose();
});

test('R2-04: lookEligible and zuPetLookProcess reject gaze while document.hasFocus() is false and resume when refocused', () => {
  const h = makeCtx();
  let focused = true;
  h.ctx.document.hasFocus = () => focused;
  const { adapter } = readyAdapter(h);
  adapter.setEl(makeEl({ left: 200, top: 200, width: 72, height: 68 }));
  h.ctx.zuPetLookSubscribe(adapter);
  const moveFn = h.docListeners.find((r) => r.type === 'pointermove').fn;

  // 失焦后：lookEligible 返回 false，pointermove 拒绝新环视输入
  focused = false;
  assert.equal(adapter.lookEligible(), false, 'blurred window is not lookEligible');
  h.clock.now = 2000;
  moveFn({ clientX: 300, clientY: 234 });
  assert.equal(adapter.animator.gaze, null, 'zuPetLookProcess rejects gaze while blurred');

  // 对账摘除监听；恢复焦点后 lookEligible 恢复并重新响应环视
  h.ctx.zuPetLookSyncArm();
  assert.equal(h.docListeners.filter((r) => r.type === 'pointermove').length, 0, 'look listener disarms while blurred');
  focused = true;
  assert.equal(adapter.lookEligible(), true, 'refocused window becomes lookEligible again');
  h.ctx.zuPetLookSyncArm();
  const moveFn2 = h.docListeners.find((r) => r.type === 'pointermove').fn;
  assert.ok(moveFn2, 'look listener re-arms after focus returns');
  h.clock.now = 2200;
  moveFn2({ clientX: 300, clientY: 234 });
  assert.ok(adapter.animator.gaze !== null, 'gaze works normally once refocused');
  adapter.dispose();
});
