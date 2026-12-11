'use strict';
/* pet-companion-config.test.cjs（PC4 V2 · A02'）——src/pet/08-companion-config.cjs 纯逻辑回归。
 * 对应工作包 tests/matrix.csv：T004（V2 默认配置）、T011（恶意配置：__proto__/未知字段/Infinity）、
 * T016（固定模型校验）、T017（非法身份）；契约 D01/D02/D17（contracts/config.schema.json +
 * config.defaults.json 逐字采纳，CONTRACT_LOCK §2）。
 * 覆盖：pc4Defaults 与冻结默认逐字段深度相等（工作包 contracts 在盘时直接 require 对拍 +
 * 内嵌副本恒对拍，保证无外部路径也可复现）；pc4ValidateDoc（合法 defaults 过、顶层/分区多余键
 * 拒、跨字段 fixed 身份/DND 起止拒、危险键拒、pets≤512）；pc4NormalizePatch（扁平/嵌套混合、
 * 重复目标拒、__proto__ 拒、未知路径拒、pets 裸路径 null 删/对象容器归一、K1 父子混写两序
 * 一致拒 conflicting-pets-path）；pc4ApplyPatch
 * （三层 environment.weather.*、pets 叶子补默认条目、纯度）；pc4SanitizeForRenderer（坐标剥除）；
 * pc4Caps / pc4PetKeyValid 冻结正则。零磁盘、零网络、零定时器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');

const pet = loadPetLibrary({ slices: ['00-parse.cjs', '08-companion-config.cjs'] });

/* 工作包冻结默认内嵌副本（contracts/config.defaults.json 逐字录入；在盘时再 require 对拍）。 */
const FROZEN_DEFAULTS = {
  schemaVersion: 2,
  revision: 0,
  companion: { idleMode: 'normal', customMin: 8, workMode: 'chatty', memeMode: 'enabled' },
  privacy: { localTaskText: false },
  care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
  quietHours: { enabled: true, start: '23:00', end: '06:00' },
  sleep: { autoDoze: true, dreamMode: 'normal', defaultPose: 'random' },
  appearance: { placement: 'composer', scalePercent: 100, freePositions: {} },
  environment: {
    dayNight: true,
    weather: { enabled: false, city: null, consent: false, refreshMode: 'manual', effectScope: 'off', chatContextConsent: false },
  },
  interaction: {
    hoverFeedback: true, lookAround: true, lookRadius: 220, physicsPreset: 'bouncy',
    slingshot: true, collide: true, freeThrow: false, freeGravity: false,
  },
  chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512, dailyLimit: 20 },
  roster: { primaryPetKey: null, enabledKeys: ['native:g'] },
  pets: {},
  balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notifications: {
    enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true,
  },
};

const CONTRACT_DEFAULTS_PATH = '/Users/hmey/Downloads/pixel-companion-4.0-beta-rebuild/contracts/config.defaults.json';

function docWith(over) {
  const d = JSON.parse(JSON.stringify(FROZEN_DEFAULTS));
  if (over && over.$mergeTop) { const m = over.$mergeTop; delete over.$mergeTop; Object.assign(d, m); }
  return over ? Object.assign(d, over) : d;
}

test('pc4 cfg: 默认值与冻结契约逐字段深度相等（工作包 JSON 在盘时直接 require 对拍）', () => {
  assert.deepEqual(pet.pc4Defaults(), FROZEN_DEFAULTS, '内嵌冻结副本逐字段相等');
  if (fs.existsSync(CONTRACT_DEFAULTS_PATH)) {
    assert.deepEqual(pet.pc4Defaults(), JSON.parse(fs.readFileSync(CONTRACT_DEFAULTS_PATH, 'utf8')), '工作包 contracts JSON 逐字段相等');
  }
  assert.notEqual(pet.pc4Defaults(), pet.pc4Defaults(), '每次返回新对象');
  assert.equal(pet.pc4ValidateDoc(pet.pc4Defaults()).ok, true, '默认值过严格文档校验');
  assert.equal(pet.PC4_SCHEMA_VERSION, 2);
});

test('pc4 cfg: petKey 冻结正则（native 六宠 + mini 三只精确枚举；V1 旧键 native:gg/native:a 拒）', () => {
  const ok = ['native:g', 'native:c', 'native:k', 'native:d', 'native:w', 'native:m0', 'native:m1', 'native:m2', 'native:m', 'acp-cutepet', 'petdex-a.b_c-d', 'cxp-x1', 'local-pika'];   // native:m=迷你小蟹角（V1 即有的真实身份键，GOAL 最小裁决扩 m[012]?）
  const bad = ['native:G', 'native:a', 'native:m3', 'native:gg', 'native:', 'acp-', 'acp-ABC', 'local-pika!', 'pet-config', 'constructor', '', undefined, null, 42];
  for (const k of ok) assert.equal(pet.pc4PetKeyValid(k), true, '合法: ' + k);
  for (const k of bad) assert.equal(pet.pc4PetKeyValid(k), false, '非法: ' + String(k));
});

test('pc4 cfg: validateDoc 严格性（多余键/缺分区/坏 revision/危险键/值域全拒）', () => {
  assert.equal(pet.pc4ValidateDoc(docWith({ revision: -1 })).ok, false, '负 revision');
  assert.equal(pet.pc4ValidateDoc(docWith({ revision: 1.5 })).ok, false, '非整数 revision');
  assert.equal(pet.pc4ValidateDoc(docWith({ schemaVersion: 3 })).ok, false, '未来 schemaVersion');
  assert.equal(pet.pc4ValidateDoc(docWith({ extraTop: 1 })).ok, false, '顶层多余键');
  const missing = pet.pc4Defaults();
  delete missing.balance;
  assert.equal(pet.pc4ValidateDoc(missing).ok, false, '缺分区');
  const extraSec = pet.pc4Defaults();
  extraSec.care.extra = true;
  assert.equal(pet.pc4ValidateDoc(extraSec).ok, false, '分区多余键');
  const badBool = pet.pc4Defaults();
  badBool.care.enabled = 'true';
  assert.equal(pet.pc4ValidateDoc(badBool).ok, false, '布尔严格');
  const badEnum = docWith();
  badEnum.companion.idleMode = 'quiet';
  assert.equal(pet.pc4ValidateDoc(badEnum).ok, false, 'V2 idleMode 枚举无 quiet（V1 值拒）');
  const nanDoc = pet.pc4Defaults();
  nanDoc.balance.lowThreshold = NaN;
  assert.equal(pet.pc4ValidateDoc(nanDoc).ok, false, 'NaN 拒');
  const infDoc = pet.pc4Defaults();
  infDoc.chat.outputLimit = Infinity;
  assert.equal(pet.pc4ValidateDoc(infDoc).ok, false, 'Infinity 拒');
  const ctorPets = pet.pc4Defaults();
  ctorPets.pets = JSON.parse('{"constructor":{"personaPreset":"default","personaText":"","sleepPose":"inherit"}}');
  assert.equal(pet.pc4ValidateDoc(ctorPets).ok, false, 'pets.constructor 键拒');
  const protoTop = JSON.parse('{"schemaVersion":2,"revision":0,"__proto__":{"x":1},"companion":{},"privacy":{},"care":{},"quietHours":{},"sleep":{},"appearance":{},"environment":{},"interaction":{},"chat":{},"roster":{},"pets":{},"balance":{},"notifications":{}}');
  assert.equal(pet.pc4ValidateDoc(protoTop).ok, false, '顶层 __proto__ 键拒');
  assert.equal(pet.pc4ValidateDoc(null).ok, false);
  assert.equal(pet.pc4ValidateDoc([]).ok, false);
  assert.equal(pet.pc4ValidateDoc('x').ok, false);
});

test('pc4 cfg: validateDoc 跨字段（fixed 身份、DND 起止相同）与 pets≤512 / freePositions≤16', () => {
  const chatBad = pet.pc4Defaults();
  chatBad.chat.mode = 'fixed';
  assert.equal(pet.pc4ValidateDoc(chatBad).ok, false, 'chat fixed 缺 providerId/modelId 拒');
  chatBad.chat.providerId = 'prov';
  assert.equal(pet.pc4ValidateDoc(chatBad).ok, false, 'chat fixed 缺 modelId 仍拒');
  chatBad.chat.modelId = 'mdl';
  assert.equal(pet.pc4ValidateDoc(chatBad).ok, true, '身份齐全过');
  const balBad = pet.pc4Defaults();
  balBad.balance.sourceMode = 'fixed';
  assert.equal(pet.pc4ValidateDoc(balBad).ok, false, 'balance fixed 缺 fixedSourceKey 拒');
  balBad.balance.fixedSourceKey = 'src';
  assert.equal(pet.pc4ValidateDoc(balBad).ok, true);
  const dnd = pet.pc4Defaults();
  dnd.quietHours.end = '23:00';
  assert.equal(pet.pc4ValidateDoc(dnd).ok, false, 'DND 起止相同拒（schema 语义由主进程补）');
  const many = pet.pc4Defaults();
  for (let i = 0; i < 512; i++) many.pets['local-p' + i] = { personaPreset: 'default', personaText: '', sleepPose: 'inherit' };
  assert.equal(pet.pc4ValidateDoc(many).ok, true, '恰 512 宠过');
  many.pets['local-extra'] = { personaPreset: 'default', personaText: '', sleepPose: 'inherit' };
  assert.equal(pet.pc4ValidateDoc(many).ok, false, '513 宠拒');
  const posBad = pet.pc4Defaults();
  posBad.appearance.freePositions = {};
  for (let i = 0; i < 17; i++) posBad.appearance.freePositions['local-p' + i] = { x: 0.1, y: 0.2 };
  assert.equal(pet.pc4ValidateDoc(posBad).ok, false, 'freePositions 17 项拒（≤16）');
  const city = pet.pc4Defaults();
  city.environment.weather.city = { placeId: 'p1', city: '杭州', admin1: '浙江', countryCode: 'CN', latitude: 30.2, longitude: 120.1 };
  assert.equal(pet.pc4ValidateDoc(city).ok, true, '完整城市对象过');
  city.environment.weather.city.latitude = 91;
  assert.equal(pet.pc4ValidateDoc(city).ok, false, '纬度越界拒');
});

test('pc4 cfg: v761 天气总开关 enabled——存量 5 键文档放行（缺席按默认关读）、6 键 boolean 双态过、非布尔与多余键拒、patch 路径可写', () => {
  /* 存量形态：weather 无 enabled（5 键）——lenient 读，缺席语义=默认关（由 store 读路径补显式 false） */
  const legacy = pet.pc4Defaults();
  delete legacy.environment.weather.enabled;
  const okLegacy = pet.pc4ValidateDoc(legacy);
  assert.equal(okLegacy.ok, true, '存量 5 键 weather 文档过严格校验');
  /* 新形态：6 键 boolean 双态都过 */
  const off = pet.pc4Defaults();
  assert.equal(pet.pc4ValidateDoc(off).ok, true, 'enabled=false（默认）过');
  const on = pet.pc4Defaults();
  on.environment.weather.enabled = true;
  assert.equal(pet.pc4ValidateDoc(on).ok, true, 'enabled=true 过');
  /* 非布尔拒 */
  const badType = pet.pc4Defaults();
  badType.environment.weather.enabled = 'yes';
  assert.equal(pet.pc4ValidateDoc(badType).ok, false, 'enabled 非布尔拒');
  /* 键数护栏：5/6 之外都拒（删业务键或加未知键） */
  const missingCity = pet.pc4Defaults();
  delete missingCity.environment.weather.city;
  assert.equal(pet.pc4ValidateDoc(missingCity).ok, false, '6 键但缺 city 拒');
  const extraKey = pet.pc4Defaults();
  extraKey.environment.weather.scope2 = 'window';
  assert.equal(pet.pc4ValidateDoc(extraKey).ok, false, '7 键多余键拒');
  /* patch 白名单路径可写 */
  const norm = pet.pc4NormalizePatch({ 'environment.weather.enabled': false });
  assert.equal(norm.ok, true, 'enabled patch 路径注册');
  assert.deepEqual(norm.patch, { 'environment.weather.enabled': false });
});

test('pc4 cfg: normalizePatch 扁平/嵌套混合归一、重复目标拒、危险键与未知路径拒、非有限数拒', () => {
  const flat = pet.pc4NormalizePatch({ 'companion.idleMode': 'off', 'companion.customMin': 17 });
  assert.equal(flat.ok, true);
  assert.deepEqual(flat.patch, { 'companion.idleMode': 'off', 'companion.customMin': 17 });
  const nested = pet.pc4NormalizePatch({ companion: { idleMode: 'lively' }, environment: { weather: { consent: true } } });
  assert.equal(nested.ok, true);
  assert.deepEqual(nested.patch, { 'companion.idleMode': 'lively', 'environment.weather.consent': true });
  const dup = pet.pc4NormalizePatch({ 'companion.idleMode': 'off', companion: { idleMode: 'lively' } });
  assert.equal(dup.ok, false, '扁平与嵌套撞同一目标拒');
  assert.equal(dup.error, 'invalid');
  const proto = pet.pc4NormalizePatch(JSON.parse('{"__proto__":{"x":1}}'));
  assert.equal(proto.ok, false, '__proto__ 段拒');
  const ctorPath = pet.pc4NormalizePatch({ 'companion.constructor': 1 });
  assert.equal(ctorPath.ok, false, 'constructor 段拒');
  assert.equal(pet.pc4NormalizePatch({ 'companion.unknown': 1 }).ok, false, '未知路径拒');
  assert.equal(pet.pc4NormalizePatch({ 'weather.consent': true }).ok, false, '错误前缀拒');
  const inf = pet.pc4NormalizePatch({ 'chat.outputLimit': Infinity });
  assert.equal(inf.ok, false, '非有限数拒');
  assert.equal(pet.pc4NormalizePatch({ 'companion.customMin': 17.5 }).ok, false, '非整数拒');
  assert.equal(pet.pc4NormalizePatch({ 'companion.customMin': 200 }).ok, false, '越界拒');
  assert.equal(pet.pc4NormalizePatch({}).ok, false, '空 patch 拒');
  assert.equal(pet.pc4NormalizePatch(null).ok, false);
  assert.equal(pet.pc4NormalizePatch([1]).ok, false);
});

test('pc4 cfg: normalizePatch pets 裸路径（null 删整项 / 对象容器归一到叶子）与 freePositions 容器', () => {
  const del = pet.pc4NormalizePatch({ 'pets.native:g': null });
  assert.equal(del.ok, true);
  assert.deepEqual(del.patch, { 'pets.native:g': null }, '裸路径 null = 删整项');
  const container = pet.pc4NormalizePatch({ pets: { 'native:g': { personaText: '研究员', sleepPose: 'prone' } } });
  assert.equal(container.ok, true);
  assert.deepEqual(container.patch, { 'pets.native:g.personaText': '研究员', 'pets.native:g.sleepPose': 'prone' }, '对象容器归一到叶子');
  const bare = pet.pc4NormalizePatch({ 'pets.local-x': { personaPreset: 'tech' } });
  assert.equal(bare.ok, true);
  assert.deepEqual(bare.patch, { 'pets.local-x.personaPreset': 'tech' });
  const notNull = pet.pc4NormalizePatch({ 'pets.native:g': 42 });
  assert.equal(notNull.ok, false, '裸路径非 null 非对象拒');
  const pos = pet.pc4NormalizePatch({ appearance: { freePositions: { 'native:g': { x: 0.25, y: 0.75 } } } });
  assert.equal(pos.ok, true);
  assert.deepEqual(pos.patch, { 'appearance.freePositions.native:g': { x: 0.25, y: 0.75 } });
  const posDel = pet.pc4NormalizePatch({ 'appearance.freePositions.native:g': null });
  assert.equal(posDel.ok, true);
  const cityPath = pet.pc4NormalizePatch({ 'environment.weather.city': null });
  assert.equal(cityPath.ok, false, '城市对象天气服务独占写，不在 patch 白名单');
});

test('pc4 cfg: K1 pets 父子互斥——同 patch 裸删+同键叶子写混写两序一致拒（conflicting-pets-path）', () => {
  // 语义=互斥（非后写获胜）：净结果本取决于 apply 键序，两序都必须在 normalize 拒
  const delFirst = pet.pc4NormalizePatch({ 'pets.native:g': null, 'pets.native:g.personaText': '研究员' });
  const writeFirst = pet.pc4NormalizePatch({ 'pets.native:g.personaText': '研究员', 'pets.native:g': null });
  for (const [name, r] of [['裸删在前', delFirst], ['叶子写在前', writeFirst]]) {
    assert.equal(r.ok, false, name + ' 应拒');
    assert.equal(r.error, 'invalid', name);
    assert.equal(r.reason, 'conflicting-pets-path', name);
    assert.equal(r.path, 'pets.native:g.personaText', name);
    assert.deepEqual(r.invalidKeys, ['pets.native:g', 'pets.native:g.personaText'], name + ' 双路径入账');
  }
  // 三叶子字段任一混写同判；扁平/嵌套容器两种写法同判
  for (const [f, v] of [['personaPreset', 'tech'], ['personaText', 'x'], ['sleepPose', 'prone']]) {
    const r = pet.pc4NormalizePatch({ 'pets.native:g': null, ['pets.native:g.' + f]: v });
    assert.equal(r.ok, false, f);
    assert.equal(r.reason, 'conflicting-pets-path', f);
  }
  const nestedWrite = pet.pc4NormalizePatch({ 'pets.native:g': null, pets: { 'native:g': { personaText: 'x' } } });
  const nestedRev = pet.pc4NormalizePatch({ pets: { 'native:g': { personaText: 'x' } }, 'pets.native:g': null });
  for (const [name, r] of [['嵌套混写', nestedWrite], ['嵌套反序', nestedRev]]) {
    assert.equal(r.ok, false, name + ' 应拒');
    assert.equal(r.reason, 'conflicting-pets-path', name);
  }
  // 点号宠物键（PC4_PET_KEY_RE 允许 petdex-a.b 形态）：字符串启发式曾漏判，必须同样互斥
  const dottedDel = pet.pc4NormalizePatch({ 'pets.petdex-a.b': null, 'pets.petdex-a.b.personaText': 'x' });
  const dottedRev = pet.pc4NormalizePatch({ 'pets.petdex-a.b.personaText': 'x', 'pets.petdex-a.b': null });
  for (const [name, r] of [['点号键裸删在前', dottedDel], ['点号键叶子写在前', dottedRev]]) {
    assert.equal(r.ok, false, name + ' 应拒');
    assert.equal(r.reason, 'conflicting-pets-path', name);
    assert.equal(r.path, 'pets.petdex-a.b.personaText', name);
  }
  // 负例：不同宠物键、纯裸删、纯叶子写互不牵连
  assert.equal(pet.pc4NormalizePatch({ 'pets.native:g': null, 'pets.native:c.personaText': 'x' }).ok, true, '不同键不互斥');
  assert.equal(pet.pc4NormalizePatch({ 'pets.petdex-a.b': null, 'pets.native:g.personaText': 'x' }).ok, true, '点号键删别宠不牵连');
  assert.equal(pet.pc4NormalizePatch({ 'pets.native:g': null }).ok, true, '纯裸删照常');
  assert.equal(pet.pc4NormalizePatch({ 'pets.native:g.personaText': 'x' }).ok, true, '纯叶子写照常');
});

test('pc4 cfg: applyPatch 三层 environment.weather.*、pets 叶子补默认条目、纯度（不改入参）', () => {
  const base = pet.pc4Defaults();
  const snapshot = JSON.parse(JSON.stringify(base));
  const out = pet.pc4ApplyPatch(base, pet.pc4NormalizePatch({
    'environment.dayNight': false,
    environment: { weather: { effectScope: 'window' } },
    'pets.native:g.personaText': '研究员',
  }).patch);
  assert.deepEqual(JSON.parse(JSON.stringify(base)), snapshot, '入参 doc 不被改写');
  assert.equal(out.environment.dayNight, false);
  assert.equal(out.environment.weather.effectScope, 'window', '三层路径生效');
  assert.equal(out.environment.weather.consent, false, '未动键保持默认');
  assert.deepEqual(out.pets['native:g'], { personaPreset: 'default', personaText: '研究员', sleepPose: 'inherit' }, 'pets 叶子补默认条目');
  assert.equal(out.revision, 0, 'revision 归存储层，apply 不动');
  const pos = pet.pc4ApplyPatch(base, { 'appearance.freePositions.native:g': { x: 0.5, y: 0.5 } });
  assert.deepEqual(pos.appearance.freePositions['native:g'], { x: 0.5, y: 0.5 });
  const posDel = pet.pc4ApplyPatch(pos, { 'appearance.freePositions.native:g': null });
  assert.deepEqual(posDel.appearance.freePositions, {});
  const del = pet.pc4ApplyPatch(out, { 'pets.native:g': null });
  assert.deepEqual(del.pets, {}, 'pets 裸路径 null 删整项');
  assert.throws(() => pet.pc4ApplyPatch(base, { 'companion.unknown': 1 }), /invalid/, '未归一非法键抛 invalid');
});

test('pc4 cfg: sanitizeForRenderer 剥天气城市坐标（坐标只存主进程）、深拷贝不改权威文档', () => {
  const doc = pet.pc4Defaults();
  doc.environment.weather.city = { placeId: 'p1', city: '杭州', admin1: '浙江', countryCode: 'CN', latitude: 30.2, longitude: 120.1 };
  const view = pet.pc4SanitizeForRenderer(doc);
  assert.equal('latitude' in view.environment.weather.city, false, 'latitude 剥除');
  assert.equal('longitude' in view.environment.weather.city, false, 'longitude 剥除');
  assert.equal(view.environment.weather.city.placeId, 'p1', '其余字段保留');
  assert.equal(view.environment.weather.city.city, '杭州');
  assert.equal(doc.environment.weather.city.latitude, 30.2, '权威文档坐标不动');
  assert.notEqual(view, doc, '深拷贝');
  const nullCity = pet.pc4SanitizeForRenderer(pet.pc4Defaults());
  assert.equal(nullCity.environment.weather.city, null);
});

test('pc4 cfg: caps 能力表（focus 缺席 grants=false 显式降级）', () => {
  const noFocus = pet.pc4Caps({});
  assert.deepEqual(noFocus, { protocol: 2, schemaVersion: 2, focusTracked: false, grants: false, sleepSync: true, eventIngest: true });
  const withFocus = pet.pc4Caps({ focusTracked: true });
  assert.equal(withFocus.grants, true);
});
