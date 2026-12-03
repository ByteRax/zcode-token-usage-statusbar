'use strict';
/* pet-behavior-config.test.cjs（G）——src/pet/08-behavior-config.cjs 纯逻辑回归
 * （specs/smart-pet-config.md §1/§2，冻结接口 §4）：默认值逐键对拍、每条路径的合法/非法值
 * （布尔严格、整数边界、枚举、码点长度、64 宠上限）、危险键（__proto__/constructor/prototype）、
 * NaN/Infinity、URL/路径形态值、pets.<key>:null 删除、ApplyPatch 纯度（不改入参）。
 * 零磁盘、零网络。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');

const pet = loadPetLibrary({ slices: ['00-parse.cjs', '08-behavior-config.cjs'] });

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

function docWith(over) {
  const d = JSON.parse(JSON.stringify(FROZEN_DEFAULTS));
  return Object.assign(d, over || {});
}

test('behavior cfg: 默认值与冻结接口 §4 逐键一字不差', () => {
  assert.deepEqual(pet.petBhvDefaults(), FROZEN_DEFAULTS);
  const d1 = pet.petBhvDefaults();
  const d2 = pet.petBhvDefaults();
  assert.notEqual(d1, d2, '每次返回新对象');
  assert.deepEqual(d1, d2);
  assert.ok(pet.petBhvValidateDoc(pet.petBhvDefaults()), '默认值过严格文档校验');
});

test('behavior cfg: petKey 冻结正则（native 与库前缀、渲染端同款）', () => {
  const ok = ['native:g', 'native:c', 'native:k', 'native:d', 'native:w', 'native:m0', 'native:m1', 'native:m2', 'acp-cutepet', 'petdex-a.b_c-d', 'cxp-x1', 'local-pika'];
  const bad = ['native:G', 'native:m3', 'native:', 'acp-', 'acp-ABC', 'local-pika!', 'pet-config', 'constructor', '', 'native:gg', 'acp-.x', undefined, null, 42];
  for (const k of ok) assert.equal(pet.petBhvPetKeyValid(k), true, '合法: ' + k);
  for (const k of bad) assert.equal(pet.petBhvPetKeyValid(k), false, '非法: ' + String(k));
});

test('behavior cfg: validateDoc 严格性（缺区/多键/坏 revision/坏类型/坏枚举/危险键/跨字段）', () => {
  assert.equal(pet.petBhvValidateDoc(docWith({ revision: -1 })), false, '负 revision');
  assert.equal(pet.petBhvValidateDoc(docWith({ revision: 1.5 })), false, '非整数 revision');
  assert.equal(pet.petBhvValidateDoc(docWith({ extraTop: 1 })), false, '顶层多余键');
  const missing = pet.petBhvDefaults();
  delete missing.whisper;
  assert.equal(pet.petBhvValidateDoc(missing), false, '缺分区');
  const badBool = pet.petBhvDefaults();
  badBool.work.enabled = 'true';
  assert.equal(pet.petBhvValidateDoc(badBool), false, '布尔严格（字符串 "true" 拒）');
  const badInt = pet.petBhvDefaults();
  badInt.balance.lowThreshold = 0;
  assert.equal(pet.petBhvValidateDoc(badInt), false, '整数下界');
  const badEnum = pet.petBhvDefaults();
  badEnum.physics.preset = 'q弹';
  assert.equal(pet.petBhvValidateDoc(badEnum), false, '枚举外值');
  const nanDoc = pet.petBhvDefaults();
  nanDoc.balance.lowThreshold = NaN;
  assert.equal(pet.petBhvValidateDoc(nanDoc), false, 'NaN 拒');
  const infDoc = pet.petBhvDefaults();
  infDoc.chat.outputLimit = Infinity;
  assert.equal(pet.petBhvValidateDoc(infDoc), false, 'Infinity 拒');
  const cross = pet.petBhvDefaults();
  cross.sleep.dreamMax = 15;
  cross.sleep.dreamMin = 20;
  assert.equal(pet.petBhvValidateDoc(cross), false, 'dreamMax <= dreamMin 拒');
  assert.equal(pet.petBhvValidateDoc(JSON.parse('{"schemaVersion":1,"revision":0,"__proto__":{"x":1}}')), false, '顶层 __proto__ 键拒');
  const ctorPets = pet.petBhvDefaults();
  ctorPets.pets = { constructor: { persona: '', sleepSetId: 'default' } };
  assert.equal(pet.petBhvValidateDoc(ctorPets), false, 'pets.constructor 键拒');
  assert.equal(pet.petBhvValidateDoc(null), false);
  assert.equal(pet.petBhvValidateDoc([]), false);
  assert.equal(pet.petBhvValidateDoc('x'), false);
});

test('behavior cfg: 字符串形状（码点长度、控制字符、URL/路径形态）', () => {
  const cityLong = pet.petBhvDefaults();
  cityLong.weather.city = '北'.repeat(81);
  assert.equal(pet.petBhvValidateDoc(cityLong), false, 'city 81 码点拒');
  const cityOk = pet.petBhvDefaults();
  cityOk.weather.city = '北京';
  assert.equal(pet.petBhvValidateDoc(cityOk), true, 'city 2 码点过');
  const personaCtl = pet.petBhvDefaults();
  personaCtl.pets = { 'native:g': { persona: 'a\nb', sleepSetId: 'default' } };
  assert.equal(pet.petBhvValidateDoc(personaCtl), false, 'persona 控制字符拒');
  const personaUrl = pet.petBhvDefaults();
  personaUrl.pets = { 'native:g': { persona: '看 https://example.com', sleepSetId: 'default' } };
  assert.equal(pet.petBhvValidateDoc(personaUrl), false, 'persona URL 形态拒');
  const cityPath = pet.petBhvDefaults();
  cityPath.weather.city = '/etc/passwd';
  assert.equal(pet.petBhvValidateDoc(cityPath), false, '路径形态拒');
  const winPath = pet.petBhvDefaults();
  winPath.chat.modelId = 'C:\\Windows\\x';
  assert.equal(pet.petBhvValidateDoc(winPath), false, '盘符路径拒');
  const dotDot = pet.petBhvDefaults();
  dotDot.chat.providerId = '../escape';
  assert.equal(pet.petBhvValidateDoc(dotDot), false, '../ 形态拒');
});

test('behavior cfg: pets 上限 64 键', () => {
  const d64 = pet.petBhvDefaults();
  for (let i = 0; i < 64; i++) d64.pets['acp-p' + i] = { persona: '', sleepSetId: 'default' };
  assert.equal(pet.petBhvValidateDoc(d64), true, '64 键恰好合法');
  const d65 = pet.petBhvDefaults();
  for (let i = 0; i < 65; i++) d65.pets['acp-p' + i] = { persona: '', sleepSetId: 'default' };
  assert.equal(pet.petBhvValidateDoc(d65), false, '65 键拒');
});

test('behavior cfg: normalizePatch 合法 patch（固定路径 + pets 动态路径 + null 删除）', () => {
  const r = pet.petBhvNormalizePatch({ 'work.bubble': false, 'physics.preset': 'steady', 'balance.lowThreshold': 95, 'pets.native:g.persona': '安静一点', 'pets.acp-old': null, primaryPetKey: 'native:g' });
  assert.equal(r.ok, true);
  assert.equal(r.ops.length, 6);
  const del = r.ops.filter((o) => o.del);
  assert.equal(del.length, 1);
  assert.equal(del[0].petKey, 'acp-old');
  const dotted = pet.petBhvNormalizePatch({ 'pets.acp-a.b.c.persona': 'x' });
  assert.equal(dotted.ok, true, '含点号库键的动态路径');
  assert.equal(dotted.ops[0].petKey, 'acp-a.b.c');
});

test('behavior cfg: whisper.dailyMax 上界 500（v588）——500 通过、501 拒绝', () => {
  const ok = pet.petBhvNormalizePatch({ 'whisper.dailyMax': 500 });
  assert.equal(ok.ok, true);
  assert.equal(ok.ops[0].value, 500);
  assert.equal(pet.petBhvNormalizePatch({ 'whisper.dailyMax': 501 }).ok, false, '上界外');
});

test('behavior cfg: normalizePatch 非法值逐类拒绝（布尔/整数/枚举/长度/危险键/未知路径）', () => {
  const cases = [
    [{ 'work.enabled': 'true' }, '布尔字符串'],
    [{ 'work.enabled': 1 }, '布尔数字'],
    [{ 'balance.lowThreshold': '20' }, '整数字符串'],
    [{ 'balance.lowThreshold': 20.5 }, '非整数'],
    [{ 'balance.lowThreshold': 0 }, '下界外'],
    [{ 'balance.lowThreshold': 96 }, '上界外'],
    [{ 'balance.cooldownMin': 4 }, '冷却下界'],
    [{ 'whisper.dailyMax': -1 }, '负数'],
    [{ 'physics.preset': 'q弹' }, '枚举外'],
    [{ 'sleep.poseSet': 'side' }, '睡姿枚举外'],
    [{ 'chat.outputLimit': 63 }, '输出上限下界'],
    [{ 'chat.historyRounds': 21 }, '历史轮数上界'],
    [{ 'weather.city': '北'.repeat(81) }, 'city 超长'],
    [{ 'pets.native:g.persona': 'x'.repeat(2001) }, 'persona 超长'],
    [{ 'pets.native:g.persona': 'a\nb' }, 'persona 控制字符'],
    [{ 'balance.fixedSourceKey': 'https://evil.example' }, 'URL 形态'],
    [{ 'weather.city': '/abs/path' }, '路径形态'],
    [{ 'chat.providerId': '..\\x' }, '反斜杠爬升'],
    [{ 'primaryPetKey': 'native:zz' }, '坏 petKey'],
    [{ 'pets.bad--key!.persona': 'x' }, '坏 pets 键'],
    [{ 'pets.native:g': 'not-null' }, '裸 pets 键非 null'],
    [{ 'pets.native:g.weight': 3 }, 'pets 未知字段'],
    [{ 'nope.bar': 1 }, '未知路径'],
    [{ revision: 5 }, 'revision 不是 patch 路径'],
    [{ schemaVersion: 2 }, 'schemaVersion 不是 patch 路径'],
    [{ pets: {} }, '裸 pets 分区不可整写'],
    [JSON.parse('{"__proto__":1}'), 'own __proto__ 键'],
    [JSON.parse('{"constructor":1}'), 'own constructor 键'],
    [{ 'work.__proto__': true }, '段内危险名'],
  ];
  for (const [patch, why] of cases) {
    const r = pet.petBhvNormalizePatch(patch);
    assert.equal(r.ok, false, '应拒: ' + why);
    assert.ok(Array.isArray(r.invalidKeys) && r.invalidKeys.length >= 1, 'invalidKeys 非空: ' + why);
  }
  assert.deepEqual(pet.petBhvNormalizePatch('x'), { ok: false, invalidKeys: ['patch'] }, '非对象 patch');
  assert.deepEqual(pet.petBhvNormalizePatch(null), { ok: false, invalidKeys: ['patch'] });
  assert.deepEqual(pet.petBhvNormalizePatch([]), { ok: false, invalidKeys: ['patch'] });
  const multi = pet.petBhvNormalizePatch({ 'work.bubble': false, 'chat.mode': 'bad' });
  assert.deepEqual(multi.invalidKeys, ['chat.mode'], '只报非法键，合法键不连坐');
});

test('behavior cfg: NaN/Infinity 直接进 patch 也拒', () => {
  assert.equal(pet.petBhvNormalizePatch({ 'balance.lowThreshold': NaN }).ok, false);
  assert.equal(pet.petBhvNormalizePatch({ 'balance.lowThreshold': Infinity }).ok, false);
  assert.equal(pet.petBhvNormalizePatch({ 'balance.lowThreshold': -Infinity }).ok, false);
});

test('behavior cfg: ApplyPatch 纯度（不改入参、返回新 doc、删除生效）', () => {
  const base = pet.petBhvDefaults();
  base.pets['acp-old'] = { persona: 'old', sleepSetId: 'crouch' };
  const snapshot = JSON.parse(JSON.stringify(base));
  const out = pet.petBhvApplyPatch(base, { 'work.bubble': false, 'pets.native:g.persona': 'hi', 'pets.acp-old': null, 'sleep.dreamMin': 10 });
  assert.deepEqual(base, snapshot, '入参未被修改');
  assert.notEqual(out, base, '返回新对象');
  assert.equal(out.work.bubble, false);
  assert.equal(out.work.enabled, true, '未动的键保持');
  assert.equal(out.pets['native:g'].persona, 'hi');
  assert.equal(out.pets['native:g'].sleepSetId, 'default', '新宠项补默认字段');
  assert.equal('acp-old' in out.pets, false, 'null 删除整项');
  assert.equal(out.revision, base.revision, 'ApplyPatch 不碰 revision（revision 归存储层）');
  assert.throws(() => pet.petBhvApplyPatch(base, { 'nope.x': 1 }), (e) => e && e.code === 'invalid', '未校验的非法 patch 抛 invalid');
});

test('behavior cfg: petBhvCaps 能力表（缺失依赖 → supported:false + restart-required）', () => {
  const full = pet.petBhvCaps({ notifySupported: true, chatSupported: true, chatModels: true, extensions: true, eventSource: 'db-observer' });
  assert.deepEqual(full, { protocol: 1, notify: { supported: true }, env: { supported: true }, chat: { supported: true }, chatModels: true, sleepSync: true, extensions: true, eventSource: 'db-observer' });
  const none = pet.petBhvCaps({});
  assert.deepEqual(none.notify, { supported: false, reason: 'restart-required' });
  assert.deepEqual(none.chat, { supported: false, reason: 'restart-required' });
  assert.equal(none.chatModels, false);
  assert.equal(none.extensions, false);
  assert.equal(none.eventSource, 'none');
  assert.equal(none.protocol, 1);
  assert.deepEqual(none.env, { supported: true }, 'env 自足，不依赖装配方');
  assert.equal(none.sleepSync, true);
});
