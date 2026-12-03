'use strict';
/* overlay-pet-config-core.test.cjs（G）——src/overlay/05-pet-config-core.js 渲染端纯核心回归
 * （specs/smart-pet-config.md §7，R07 意图合并）：默认值镜像、克隆、点路径读、意图合并
 * （不同路径保留、同路径最新值胜出、危险键丢弃）、DropPath 前缀清理、petKey 冻结正则。
 * 分片顶层零副作用：vm 直载源码，不进 overlay 构建夹具。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pet-config-core.js');

function loadCore() {
  const sandbox = { JSON, Object, Array, String, Math, RegExp, Error };
  vm.createContext(sandbox);
  return vm.runInContext(SRC + '\n({ ZU_PET_CFG_DEFAULTS, zuPetCfgClone, zuPetCfgPathGet, zuPetCfgIntentMerge, zuPetCfgIntentDropPath, zuPetCfgPetKeyValid, ZU_PET_CFG_UI })', sandbox, { filename: '05-pet-config-core.js' });
}

/* vm 域对象的原型 ≠ Node 域（tests.md:33 跨 realm 坑）：deepStrictEqual 前先转 Node 域普通对象。 */
const plain = (x) => JSON.parse(JSON.stringify(x === undefined ? null : x));

const FROZEN_DEFAULTS = {
  schemaVersion: 1, revision: 0,
  primaryPetKey: null,
  work: { enabled: true, bubble: true, showTaskDetails: false },
  balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notification: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
  whisper: { mode: 'normal', customMin: 8, autoAI: false, dailyMax: 20, aiDream: false },
  weather: { mode: 'manual', city: null, lookupConsent: false, ipConsent: false, chatContextConsent: false },
  physics: { preset: 'bouncy', enabled: true, slingshot: true, collide: true, freeThrow: false, freeGravity: false },
  sleep: { dreamEnabled: true, dreamMin: 15, dreamMax: 30, poseSet: 'random' },
  chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512 },
  pets: {},
};

test('cfg-core: 默认值镜像与主进程冻结值逐键一致；克隆独立', () => {
  const c = loadCore();
  assert.deepEqual(plain(c.ZU_PET_CFG_DEFAULTS), FROZEN_DEFAULTS);
  const clone = c.zuPetCfgClone(c.ZU_PET_CFG_DEFAULTS);
  assert.deepEqual(plain(clone), FROZEN_DEFAULTS);
  assert.notEqual(clone, c.ZU_PET_CFG_DEFAULTS);
  clone.work.bubble = false;
  clone.pets['acp-x'] = { persona: 'p', sleepSetId: 'default' };
  assert.equal(c.ZU_PET_CFG_DEFAULTS.work.bubble, true, '改克隆不影响源');
  assert.deepEqual(plain(c.ZU_PET_CFG_DEFAULTS.pets), {});
  assert.deepEqual(c.zuPetCfgClone(null), null);
});

test('cfg-core: UI schema 的整数上下界（设置页数值滑块据此设 min/max，v588）——AI 碎碎念日上限 0–500', () => {
  const c = loadCore();
  const want = {
    'balance.lowThreshold': [1, 95], 'balance.cooldownMin': [5, 240], 'whisper.customMin': [2, 120], 'whisper.dailyMax': [0, 500],
    'sleep.dreamMin': [5, 120], 'sleep.dreamMax': [10, 180], 'chat.historyRounds': [0, 20], 'chat.outputLimit': [64, 1024],
  };
  for (const [p, [lo, hi]] of Object.entries(want)) assert.deepEqual([c.ZU_PET_CFG_UI[p].min, c.ZU_PET_CFG_UI[p].max], [lo, hi], p);
});

test('cfg-core: 点路径读（逐段 own-property；危险段/缺失 → undefined）', () => {
  const c = loadCore();
  const doc = c.zuPetCfgClone(FROZEN_DEFAULTS);
  doc.pets['native:g'] = { persona: '安静', sleepSetId: 'crouch' };
  assert.equal(c.zuPetCfgPathGet(doc, 'work.bubble'), true);
  assert.equal(c.zuPetCfgPathGet(doc, 'physics.preset'), 'bouncy');
  assert.deepEqual(plain(c.zuPetCfgPathGet(doc, 'pets')), { 'native:g': { persona: '安静', sleepSetId: 'crouch' } });
  assert.deepEqual(plain(c.zuPetCfgPathGet(doc, 'pets.native:g')), { persona: '安静', sleepSetId: 'crouch' });
  assert.equal(c.zuPetCfgPathGet(doc, 'pets.native:g.persona'), '安静');
  assert.equal(c.zuPetCfgPathGet(doc, 'work.missing'), undefined);
  assert.equal(c.zuPetCfgPathGet(doc, 'work.bubble.deeper'), undefined);
  assert.equal(c.zuPetCfgPathGet(doc, 'constructor.x'), undefined, '危险段拒');
  assert.equal(c.zuPetCfgPathGet(doc, '__proto__'), undefined, '危险段拒（即使 own 键存在）');
  assert.equal(c.zuPetCfgPathGet(null, 'work.bubble'), undefined);
  assert.equal(c.zuPetCfgPathGet(doc, ''), undefined);
  const withOwnProto = JSON.parse('{"schemaVersion":1,"__proto__":{"x":1}}');
  assert.equal(c.zuPetCfgPathGet(withOwnProto, '__proto__.x'), undefined);
});

test('cfg-core: 意图合并——不同路径保留、同路径最新值胜出（R07 单槽丢字段）', () => {
  const c = loadCore();
  const prev = { 'radius.scale': 105 };
  const next = { 'radius.hover': false, 'radius.look': false, 'radius.scale': 120 };
  const merged = c.zuPetCfgIntentMerge(prev, next);
  assert.deepEqual(plain(merged), { 'radius.scale': 120, 'radius.hover': false, 'radius.look': false }, 'spec 05 §2 序例：3 意图并存，不是只剩 scale');
  const m2 = c.zuPetCfgIntentMerge({ 'work.bubble': true }, { 'work.bubble': false });
  assert.deepEqual(plain(m2), { 'work.bubble': false }, '同路径 next 覆盖');
  const m3 = c.zuPetCfgIntentMerge(null, { 'sleep.poseSet': 'crouch' });
  assert.deepEqual(plain(m3), { 'sleep.poseSet': 'crouch' });
  const m4 = c.zuPetCfgIntentMerge({ 'a.x': 1 }, null);
  assert.deepEqual(plain(m4), { 'a.x': 1 });
  assert.notEqual(m4, prev, '返回新对象');
});

test('cfg-core: 意图合并拒绝危险键，其余照常', () => {
  const c = loadCore();
  const next = JSON.parse('{"work.bubble":false,"__proto__":{"evil":1},"constructor":2}');
  const merged = c.zuPetCfgIntentMerge({ 'a.keep': 1 }, next);
  assert.equal(merged['work.bubble'], false);
  assert.equal(merged['a.keep'], 1);
  assert.equal(Object.keys(merged).indexOf('__proto__'), -1, '__proto__ 不落意图');
  assert.equal(Object.keys(merged).indexOf('constructor'), -1);
  assert.deepEqual(Object.keys(merged).sort(), ['a.keep', 'work.bubble']);
});

test('cfg-core: DropPath 前缀清理（整项 + 子路径），不动入参', () => {
  const c = loadCore();
  const intent = { 'pets.acp-x.persona': 'a', 'pets.acp-x.sleepSetId': 'prone', 'pets.acp-y.persona': 'b', 'work.bubble': false };
  const snapshot = JSON.stringify(intent);
  const dropped = c.zuPetCfgIntentDropPath(intent, 'pets.acp-x');
  assert.deepEqual(plain(dropped), { 'pets.acp-y.persona': 'b', 'work.bubble': false });
  assert.equal(JSON.stringify(intent), snapshot, '入参不变');
  const whole = c.zuPetCfgIntentDropPath({ 'pets.acp-x': null, 'work.bubble': false }, 'pets.acp-x');
  assert.deepEqual(plain(whole), { 'work.bubble': false });
  const noPrefix = c.zuPetCfgIntentDropPath(intent, '');
  assert.deepEqual(plain(noPrefix), plain(intent), '空前缀不剔除任何条目');
  assert.deepEqual(plain(c.zuPetCfgIntentDropPath(null, 'x')), {});
});

test('cfg-core: petKey 冻结正则与主进程同款；UI 元数据表覆盖全部固定路径', () => {
  const c = loadCore();
  assert.equal(c.zuPetCfgPetKeyValid('native:g'), true);
  assert.equal(c.zuPetCfgPetKeyValid('native:m2'), true);
  assert.equal(c.zuPetCfgPetKeyValid('native:m3'), false);
  assert.equal(c.zuPetCfgPetKeyValid('acp-a.b_c'), true);
  assert.equal(c.zuPetCfgPetKeyValid('local-PIKA'), false);
  assert.equal(c.zuPetCfgPetKeyValid(42), false);
  const paths = Object.keys(c.ZU_PET_CFG_UI);
  assert.ok(paths.indexOf('primaryPetKey') >= 0);
  for (const sec of ['work', 'balance', 'notification', 'whisper', 'weather', 'physics', 'sleep', 'chat']) {
    const leaves = Object.keys(FROZEN_DEFAULTS[sec]).filter((k) => k !== 'revision');
    for (const leaf of leaves) {
      assert.ok(paths.indexOf(sec + '.' + leaf) >= 0, 'UI 表含 ' + sec + '.' + leaf);
    }
  }
  assert.ok(paths.indexOf('pets.*.persona') >= 0 && paths.indexOf('pets.*.sleepSetId') >= 0);
  for (const p of paths) {
    const meta = c.ZU_PET_CFG_UI[p];
    assert.ok(meta && typeof meta.zh === 'string' && typeof meta.en === 'string' && meta.kind, 'UI 元数据完整: ' + p);
  }
});
