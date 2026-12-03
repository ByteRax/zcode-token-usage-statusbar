'use strict';
/* overlay-pet-anim-core.test.cjs（H）—— zuPetAnim 动作 ID 全集/分类、能力表、resolve fallback、
 * sleepPose 三套×三段、与原生绘制层（05-pixel-mascot BuildLayers/Draw）的对接。
 * 规格 specs/smart-pet-animations.md；加载走 tests/helpers/overlay-extract.cjs 分片读取。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

function loadCtx(extraParts) {
  const ctx = vm.createContext({});
  vm.runInContext(readOverlayPart('05-pet-anim-core.js'), ctx, { filename: '05-pet-anim-core.js' });
  if (extraParts) {
    for (const part of extraParts) {
      vm.runInContext(readOverlayPart(part), ctx, { filename: part });
    }
  }
  return ctx;
}

const NATIVE_KINDS = ['native:g', 'native:c', 'native:k', 'native:d', 'native:w', 'native:m0', 'native:m1', 'native:m2'];

test('ids cover every data-pose button in the mascot settings preview', () => {
  const ctx = loadCtx();
  const ids = [...ctx.zuPetAnim.ids];
  assert.ok(ids.length >= 40, 'anim id universe is non-trivial');
  const dom = readOverlayPart('06-instance-dom-and-styles.js');
  const poses = [...dom.matchAll(/data-pose="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(poses.length >= 29, 'fixture extraction sanity');
  for (const pose of poses) {
    assert.ok(ids.indexOf(pose) >= 0, 'data-pose ' + pose + ' reachable via zuPetAnim.ids');
  }
  // 工作相位/标准行/余额/一次性/新睡姿全部在册
  for (const id of ['subagent', 'result', 'waiting', 'success', 'review', 'failed', 'running', 'interrupted',
    'balance-full', 'balance-glow', 'balance-ok', 'balance-worry', 'balance-low', 'balance-empty',
    'click', 'impact', 'whisper', 'dream', 'weather',
    'sleepCrouchStart', 'sleepCrouch', 'sleepCrouchEnd', 'sleepProneStart', 'sleepProne', 'sleepProneEnd']) {
    assert.ok(ids.indexOf(id) >= 0, id + ' in ids');
  }
});

test('categories partition ids exactly', () => {
  const ctx = loadCtx();
  const cats = { ...ctx.zuPetAnim.categories };
  for (const key of ['dailyLife', 'work', 'balance', 'interact', 'sleep', 'exclusive']) {
    assert.ok(Array.isArray(cats[key]) && cats[key].length > 0, 'category ' + key + ' present');
  }
  const union = [...new Set([].concat(...Object.values(cats)))].sort();
  assert.deepEqual(union, [...ctx.zuPetAnim.ids].sort(), 'union of categories === ids');
});

test('resolve maps native pets to native poses without degradation', () => {
  const ctx = loadCtx();
  const nativeWork = { thinking: 'thinking', typing: 'typing', building: 'building', compacting: 'compacting', subagent: 'building', result: 'idle', waiting: 'idle', success: 'happy', error: 'error', interrupted: 'idle' };
  for (const petKey of NATIVE_KINDS) {
    for (const [animId, pose] of Object.entries(nativeWork)) {
      const r = ctx.zuPetAnim.resolve('native', petKey, animId, null);
      assert.equal(r.type, 'native', petKey + ' ' + animId + ' type');
      assert.equal(r.pose, pose, petKey + ' ' + animId + ' pose');
      assert.equal(r.degraded, false, petKey + ' ' + animId + ' not degraded');
      assert.ok(!r.note, petKey + ' ' + animId + ' no note');
    }
  }
});

test('resolve falls back for sprite pets with bilingual non-exclusive note', () => {
  const ctx = loadCtx();
  const fallback = { thinking: 'running', typing: 'running', building: 'running', compacting: 'running', subagent: 'running', result: 'running', waiting: 'waiting', success: 'review', error: 'failed', interrupted: 'idle' };
  for (const petKind of ['sprite-v1', 'sprite-v2', 'builtin']) {
    for (const [animId, row] of Object.entries(fallback)) {
      const r = ctx.zuPetAnim.resolve(petKind, 'local-qa-pet', animId, null);
      assert.equal(r.type, 'sprite', petKind + ' ' + animId + ' type');
      assert.equal(r.row, row, petKind + ' ' + animId + ' row');
      assert.equal(r.degraded, true, petKind + ' ' + animId + ' degraded');
      assert.ok(r.note && r.note.zh && r.note.en, petKind + ' ' + animId + ' bilingual note');
    }
  }
});

test('resolve balance tiers: high waves/jumps, normal idles, low waits, empty fails once', () => {
  const ctx = loadCtx();
  const spriteMap = { 'balance-full': 'waving', 'balance-glow': 'jumping', 'balance-ok': 'idle', 'balance-worry': 'idle', 'balance-low': 'waiting', 'balance-empty': 'failed' };
  for (const [animId, row] of Object.entries(spriteMap)) {
    const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', animId, null);
    assert.equal(r.type, 'sprite');
    assert.equal(r.row, row, animId + ' sprite row');
    assert.equal(r.degraded, true);
  }
  const nativeMap = { 'balance-full': 'idle-wave', 'balance-glow': 'leap', 'balance-ok': 'idle', 'balance-worry': 'idle', 'balance-low': 'idle', 'balance-empty': 'error' };
  for (const [animId, pose] of Object.entries(nativeMap)) {
    const r = ctx.zuPetAnim.resolve('native', 'native:g', animId, null);
    assert.equal(r.type, 'native');
    assert.equal(r.pose, pose, animId + ' native pose');
    assert.equal(r.degraded, false, animId + ' native not degraded');
  }
});

test('resolve uses trusted extension actions when caps carry them', () => {
  const ctx = loadCtx();
  const caps = { extensions: [{ petKey: 'local-qa-pet', actions: ['flutter', 'doze-crouch-loop'], sleepSets: ['crouch'] }] };
  const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', 'flutter', caps);
  assert.deepEqual({ type: r.type, row: r.row, ext: r.ext, degraded: r.degraded }, { type: 'sprite', row: 'flutter', ext: true, degraded: false });
  // 其它宠物不套用扩展（同键绑定）
  const other = ctx.zuPetAnim.resolve('sprite-v2', 'local-other-pet', 'flutter', caps);
  assert.equal(other.degraded, true, 'extension stays bound to its petKey');
  // 无扩展的普通回退仍可用
  const plain = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', 'waiting', caps);
  assert.equal(plain.row, 'waiting');
  assert.equal(plain.ext, undefined);
});

test('resolve degrades sprite sleep to static idle + native Zzz prop', () => {
  const ctx = loadCtx();
  for (const animId of ['sleeping', 'sleepCrouch', 'sleepCrouchStart', 'sleepCrouchEnd', 'sleepProne', 'sleepProneStart', 'sleepProneEnd', 'dream']) {
    const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', animId, null);
    assert.deepEqual({ type: r.type, pose: r.pose, prop: r.prop }, { type: 'prop', pose: 'idle', prop: 'zzz' }, animId + ' sprite sleep fallback');
    assert.equal(r.degraded, true);
  }
  // native 睡姿走原生绘制
  const n = ctx.zuPetAnim.resolve('native', 'native:g', 'sleepProne', null);
  assert.deepEqual({ type: n.type, pose: n.pose }, { type: 'native', pose: 'sleepProne' });
  // whisper/thought 用思考泡道具
  const w = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', 'whisper', null);
  assert.equal(w.prop, 'thought');
});

test('resolve one-shot interactions keep native poses and degrade for sprites', () => {
  const ctx = loadCtx();
  const nativeMap = { click: 'poke-left', impact: 'squash', weather: 'idle' };
  for (const [animId, pose] of Object.entries(nativeMap)) {
    const r = ctx.zuPetAnim.resolve('native', 'native:k', animId, null);
    assert.equal(r.type, 'native');
    assert.equal(r.pose, pose, animId + ' native');
  }
  for (const animId of ['click', 'impact', 'weather']) {
    const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', animId, null);
    assert.equal(r.type, 'static', animId + ' sprite static');
    assert.equal(r.pose, 'idle');
    assert.equal(r.degraded, true);
  }
});

test('resolve unknown ids and kinds fail closed to static idle', () => {
  const ctx = loadCtx();
  const r = ctx.zuPetAnim.resolve('sprite-v2', 'local-qa-pet', 'no-such-anim', null);
  assert.equal(r.type, 'static');
  assert.equal(r.pose, 'idle');
  assert.equal(r.degraded, true);
  const bad = ctx.zuPetAnim.resolve('sprite-v9', 'local-qa-pet', 'idle', null);
  assert.equal(bad.type, 'static');
  assert.equal(bad.degraded, true);
});

test('capsFor: native full, sprite standard rows, prop sleep, static rest', () => {
  const ctx = loadCtx();
  const nativeCaps = ctx.zuPetAnim.capsFor('native:g');
  assert.equal(nativeCaps.kind, 'native');
  assert.equal(nativeCaps.support.thinking, 'native');
  assert.equal(nativeCaps.support.sleepCrouch, 'native');
  assert.equal(nativeCaps.support.whisper, 'prop');
  assert.ok(!nativeCaps.support['no-such-id'], 'unknown id absent from support');
  const spriteCaps = ctx.zuPetAnim.capsFor('local-qa-pet');
  assert.equal(spriteCaps.kind, 'sprite');
  for (const row of ['idle', 'running', 'waving', 'jumping', 'failed', 'waiting', 'review', 'running-left', 'running-right']) {
    assert.equal(spriteCaps.support[row], 'sprite', row + ' standard sprite');
  }
  assert.equal(spriteCaps.support.sleepCrouch, 'prop', 'sprite sleep = Zzz prop');
  assert.equal(spriteCaps.support.thinking, 'sprite', 'sprite work plays the running row');
  assert.equal(spriteCaps.support.click, 'static', 'sprite one-shot = static fallback');
  assert.ok(!spriteCaps.support['no-such-id'], 'unknown id absent from support');
});

test('capsFor upgrades support when trusted extensions exist', () => {
  const ctx = loadCtx();
  const caps = { extensions: [{ petKey: 'local-qa-pet', actions: ['flutter'], sleepSets: ['crouch'] }] };
  const c = ctx.zuPetAnim.capsFor('local-qa-pet', caps);
  assert.equal(c.support.flutter, 'sprite');
  assert.equal(c.support.sleepCrouch, 'sprite', 'sleep set crouch upgrades');
  const other = ctx.zuPetAnim.capsFor('local-other', caps);
  assert.ok(!other.support.flutter, 'extension bound per petKey');
});

test('capsFor rejects malformed keys and carries V1/V2 alike (gaze is consumer-side)', () => {
  const ctx = loadCtx();
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.zuPetAnim.capsFor('not a key'))), { kind: 'none', support: {} });
  assert.equal(ctx.zuPetAnim.capsFor('acp-qa', { version: 1 }).kind, 'sprite');
  assert.equal(ctx.zuPetAnim.capsFor('acp-qa', { version: 1 }).support.waiting, 'sprite');
  assert.equal(ctx.zuPetAnim.capsFor('acp-qa', { version: 2 }).support.waiting, 'sprite');
  // 动作词表不含环视（V1 位图绝不访问 row9/10，环视资格是 adapter 消费侧概念）
  const lookIds = [...ctx.zuPetAnim.ids].filter((id) => /look16|gaze/i.test(id));
  assert.deepEqual(lookIds, []);
});

test('sleepPose maps three sets across three phases with safe fallbacks', () => {
  const ctx = loadCtx();
  assert.deepEqual(
    ['start', 'loop', 'end'].map((p) => ctx.zuPetAnim.sleepPose('default', p)),
    ['sleeping', 'sleeping', 'waking']);
  assert.deepEqual(
    ['start', 'loop', 'end'].map((p) => ctx.zuPetAnim.sleepPose('crouch', p)),
    ['sleepCrouchStart', 'sleepCrouch', 'sleepCrouchEnd']);
  assert.deepEqual(
    ['start', 'loop', 'end'].map((p) => ctx.zuPetAnim.sleepPose('prone', p)),
    ['sleepProneStart', 'sleepProne', 'sleepProneEnd']);
  assert.equal(ctx.zuPetAnim.sleepPose('bogus', 'loop'), 'sleeping', 'unknown set -> default');
  assert.equal(ctx.zuPetAnim.sleepPose('crouch', 'bogus'), 'sleepCrouch', 'unknown phase -> loop');
  assert.equal(ctx.zuPetAnim.sleepPose(null, null), 'sleeping', 'null set/phase -> default loop');
});

test('native sleep poses draw for all six species, distinct per phase and set', () => {
  const ctx = loadCtx(['05-pixel-mascot.js']);
  const kinds = ['glm', 'clawd', 'cat', 'dragon', 'whale', 'cowboy', 'shades', 'wizard', 'minicrab'];
  const isMini = (k) => ['cowboy', 'shades', 'wizard', 'minicrab'].indexOf(k) >= 0;
  const signature = (kind, pose, tick) => {
    const layers = ctx.zuMascotBuildLayers(kind, pose, tick, {});
    return layers.map((l) => l.ox + ':' + l.oy + ':' + l.rows.join('/')).join('|');
  };
  for (const kind of kinds) {
    const poses = ['sleepCrouchStart', 'sleepCrouch', 'sleepCrouchEnd', 'sleepProneStart', 'sleepProne', 'sleepProneEnd'];
    for (const pose of poses) {
      const layers = ctx.zuMascotBuildLayers(kind, pose, 0, {});
      assert.ok(layers.length > 0, kind + ' ' + pose + ' has layers');
      const drawCalls = [];
      ctx.zuMascotDraw({ fillRect: (x, y, w, h) => drawCalls.push({ x, y, w, h }) }, kind, pose, 0, {});
      assert.ok(drawCalls.length > 0, kind + ' ' + pose + ' draws pixels');
      const maxW = isMini(kind) ? 40 : 72;
      const maxH = isMini(kind) ? 36 : 56;
      for (const p of drawCalls) {
        assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= maxW && p.y + p.h <= maxH, kind + ' ' + pose + ' inside canvas');
      }
    }
    // 三段可区分：start/loop/end 三签名互不相同
    for (const set of ['Crouch', 'Prone']) {
      const s0 = signature(kind, 'sleep' + set + 'Start', 0);
      const s1 = signature(kind, 'sleep' + set, 0);
      const s2 = signature(kind, 'sleep' + set + 'End', 0);
      assert.notEqual(s0, s1, kind + ' ' + set + ' start != loop');
      assert.notEqual(s1, s2, kind + ' ' + set + ' loop != end');
      assert.notEqual(s0, s2, kind + ' ' + set + ' start != end');
    }
    // crouch != prone；loop 与既有 sleeping 也可区分
    assert.notEqual(signature(kind, 'sleepCrouch', 0), signature(kind, 'sleepProne', 0), kind + ' crouch != prone');
    if (kind === 'glm' || kind === 'cat' || kind === 'dragon' || kind === 'whale') {
      assert.notEqual(signature(kind, 'sleepCrouch', 0), signature(kind, 'sleeping', 0), kind + ' crouch != sleeping');
      assert.notEqual(signature(kind, 'sleepProne', 0), signature(kind, 'sleeping', 0), kind + ' prone != sleeping');
    }
  }
});

test('sleep loop phase carries the Zzz symbol like sleeping does', () => {
  const ctx = loadCtx(['05-pixel-mascot.js']);
  for (const kind of ['glm', 'clawd', 'cowboy']) {
    for (const pose of ['sleepCrouch', 'sleepProne']) {
      const layers = ctx.zuMascotBuildLayers(kind, pose, 0, {});
      const zzz = layers.some((l) => l.rows.join('/').indexOf('k') >= 0 && (l.ox > 0));
      const sleepingLayers = ctx.zuMascotBuildLayers(kind, 'sleeping', 0, {});
      const sleepingZzz = sleepingLayers.some((l) => l.rows.join('/').indexOf('k') >= 0 && (l.ox > 0));
      assert.equal(zzz, sleepingZzz, kind + ' ' + pose + ' zzz presence matches sleeping');
      assert.equal(zzz, true, kind + ' ' + pose + ' has Zzz at tick 0');
    }
    for (const pose of ['sleepCrouchStart', 'sleepCrouchEnd', 'sleepProneStart', 'sleepProneEnd']) {
      const layers = ctx.zuMascotBuildLayers(kind, pose, 0, {});
      assert.equal(layers.some((l) => l.rows.join('/').indexOf('k') >= 0 && l.ox > 0), false, kind + ' ' + pose + ' no Zzz off-loop');
    }
  }
});
