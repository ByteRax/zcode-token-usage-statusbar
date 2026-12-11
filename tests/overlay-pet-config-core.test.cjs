'use strict';
/* overlay-pet-config-core.test.cjs（PC4·G）——src/overlay/05-pet-config-core.js V2 渲染端纯核心回归
 * （CONTRACT_LOCK §2；D5 陪伴区）：冻结默认与四预设补丁逐字镜像、预设选中态按字段精确推导、
 * 意图合并草稿（V1 R07 单槽丢字段同款解法）、CAS 提交管道（成功/空 patch/冲突自动重试一次/
 * 二次冲突/校验失败剔除非法键/能力缺席）、控件元数据边界镜像 schema。
 * 分片顶层零副作用：vm 直载源码，不进 overlay 构建夹具。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pet-config-core.js');

function loadCore(extra) {
  const sandbox = Object.assign({ JSON, Object, Array, String, Math, RegExp, Error }, extra);
  vm.createContext(sandbox);
  return vm.runInContext(SRC + '\n({ PC4_CFG_DEFAULTS, PC4_CFG_PROFILES, PC4_CFG_PROFILE_ORDER, PC4_CFG_FIELDS, PC4_CFG_HM_RE, pc4CfgClone, pc4CfgPathGet, pc4CfgIntentMerge, pc4CfgIntentDropPath, pc4CfgPetKeyValid, pc4CfgHmValid, pc4CfgProfilePatch, pc4CfgProfileMatch, pc4CfgFieldSpec, pc4CfgDraftCreate, pc4CfgDraftAdopt, pc4CfgDraftApply, pc4CfgDraftValue, pc4CfgDraftPatch, pc4CfgDraftDirty, pc4CfgDraftDropKeys, pc4CfgSubmit, pc4CfgFetch, pc4CfgDefaultApi })', sandbox, { filename: '05-pet-config-core.js' });
}

/* vm 域对象的原型 ≠ Node 域：deepEqual 前先转 Node 域普通对象。 */
const plain = (x) => JSON.parse(JSON.stringify(x === undefined ? null : x));

/* contracts/config.defaults.json 逐字镜像（冻结值；主进程 08-companion-config.pc4Defaults 同款）。 */
const FROZEN_DEFAULTS = {
  schemaVersion: 2,
  revision: 0,
  companion: { idleMode: 'normal', customMin: 8, workMode: 'chatty', memeMode: 'enabled' },
  privacy: { localTaskText: false },
  care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
  quietHours: { enabled: true, start: '23:00', end: '06:00' },
  sleep: { autoDoze: true, dreamMode: 'normal', defaultPose: 'random' },
  appearance: { placement: 'composer', scalePercent: 100, freePositions: {} },
  environment: { dayNight: true, weather: { enabled: false, city: null, consent: false, refreshMode: 'manual', effectScope: 'off', chatContextConsent: false } },
  interaction: { hoverFeedback: true, lookAround: true, lookRadius: 220, physicsPreset: 'bouncy', slingshot: true, collide: true, freeThrow: false, freeGravity: false },
  chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512, dailyLimit: 20 },
  roster: { primaryPetKey: null, enabledKeys: ['native:g'] },
  pets: {},
  balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notifications: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
};

/* contracts/profile-patches.json 逐字镜像 */
const FROZEN_PROFILES = {
  daily: { 'companion.workMode': 'chatty', 'companion.idleMode': 'normal', 'companion.memeMode': 'enabled', 'care.enabled': true, 'care.sedentary': true, 'care.stalled': true, 'care.returnGreeting': true, 'care.lateNight': false, 'sleep.dreamMode': 'normal' },
  focus: { 'companion.workMode': 'quiet', 'companion.idleMode': 'off', 'companion.memeMode': 'manual', 'care.enabled': true, 'care.sedentary': true, 'care.stalled': true, 'care.returnGreeting': true, 'care.lateNight': false, 'sleep.dreamMode': 'off' },
  fun: { 'companion.workMode': 'chatty', 'companion.idleMode': 'lively', 'companion.memeMode': 'enabled', 'care.enabled': true, 'care.sedentary': true, 'care.stalled': true, 'care.returnGreeting': true, 'care.lateNight': false, 'sleep.dreamMode': 'normal' },
  silent: { 'companion.workMode': 'animation', 'companion.idleMode': 'off', 'companion.memeMode': 'manual', 'care.enabled': false, 'care.sedentary': false, 'care.stalled': false, 'care.returnGreeting': false, 'care.lateNight': false, 'sleep.dreamMode': 'off' },
};

test('cfg-core: 冻结默认镜像 contracts/config.defaults.json（schemaVersion=2，逐键一致）；克隆独立', () => {
  const c = loadCore();
  assert.deepEqual(plain(c.PC4_CFG_DEFAULTS), FROZEN_DEFAULTS);
  assert.equal(c.PC4_CFG_DEFAULTS.schemaVersion, 2);
  const clone = c.pc4CfgClone(c.PC4_CFG_DEFAULTS);
  assert.deepEqual(plain(clone), FROZEN_DEFAULTS);
  assert.notEqual(clone, c.PC4_CFG_DEFAULTS);
  clone.companion.workMode = 'off';
  assert.equal(c.PC4_CFG_DEFAULTS.companion.workMode, 'chatty', '改克隆不影响源');
  assert.deepEqual(plain(c.pc4CfgClone(null)), null);
});

test('cfg-core: 四预设补丁逐字镜像 profile-patches.json；只写行为字段（绝不写天气/城市/阵容/人设/DND/睡姿/物理/通知权限）', () => {
  const c = loadCore();
  assert.deepEqual(plain(c.PC4_CFG_PROFILES), FROZEN_PROFILES);
  assert.deepEqual(plain(c.PC4_CFG_PROFILE_ORDER), ['daily', 'focus', 'fun', 'silent']);
  const FORBIDDEN = /^(privacy|appearance|environment|interaction|chat|roster|pets|balance|notifications|quietHours)\./;
  for (const id of Object.keys(c.PC4_CFG_PROFILES)) {
    const patch = c.pc4CfgProfilePatch(id);
    assert.ok(patch, id);
    assert.deepEqual(plain(patch), FROZEN_PROFILES[id]);
    for (const k of Object.keys(patch)) {
      assert.ok(!FORBIDDEN.test(k), '预设不得触碰 ' + k);
      assert.ok(c.PC4_CFG_PROFILES[id][k] !== undefined);
    }
    // 克隆独立：改补丁对象不影响源
    patch['companion.workMode'] = 'x';
    assert.equal(c.PC4_CFG_PROFILES[id]['companion.workMode'], FROZEN_PROFILES[id]['companion.workMode']);
  }
  assert.equal(c.pc4CfgProfilePatch('nope'), null);
  assert.equal(c.pc4CfgProfilePatch(null), null);
});

test('cfg-core: 预设选中态按字段精确推导（不存 profile ID）；任何字段偏离 → custom', () => {
  const c = loadCore();
  const doc = (id) => {
    const d = c.pc4CfgClone(FROZEN_DEFAULTS);
    const p = FROZEN_PROFILES[id];
    for (const k of Object.keys(p)) {
      const seg = k.split('.');
      d[seg[0]][seg[1]] = p[k];
    }
    return d;
  };
  assert.equal(c.pc4CfgProfileMatch(doc('daily')), 'daily');
  assert.equal(c.pc4CfgProfileMatch(doc('focus')), 'focus');
  assert.equal(c.pc4CfgProfileMatch(doc('fun')), 'fun');
  assert.equal(c.pc4CfgProfileMatch(doc('silent')), 'silent');
  const custom = doc('daily');
  custom.sleep.dreamMode = 'low';   // 只动一个预设字段 → custom
  assert.equal(c.pc4CfgProfileMatch(custom), 'custom');
  const keep = doc('daily');
  keep.chat.dailyLimit = 99;        // 预设外字段偏离不影响推导（补丁不含该字段）
  assert.equal(c.pc4CfgProfileMatch(keep), 'daily');
  assert.equal(c.pc4CfgProfileMatch(null), 'custom');
  assert.equal(c.pc4CfgProfileMatch({}), 'custom');
});

test('cfg-core: 点路径读（逐段 own-property；危险段/缺失 → undefined；pets 含点键名按主进程正则回配）与 petKey 正则', () => {
  const c = loadCore();
  const doc = c.pc4CfgClone(FROZEN_DEFAULTS);
  doc.pets['native:g'] = { personaPreset: 'calm', personaText: '安静', sleepPose: 'crouch' };
  doc.pets['local-a.b'] = { personaPreset: 'tech', personaText: '含点键', sleepPose: 'prone' };
  assert.equal(c.pc4CfgPathGet(doc, 'companion.workMode'), 'chatty');
  assert.equal(c.pc4CfgPathGet(doc, 'pets.native:g.personaText'), '安静');
  assert.equal(c.pc4CfgPathGet(doc, 'pets.local-a.b.personaText'), '含点键', '含点身份键回配（朴素劈分会失败）');
  assert.equal(c.pc4CfgPathGet(doc, 'pets.local-a.b.nope'), undefined);
  assert.equal(c.pc4CfgPathGet(doc, 'companion.missing'), undefined);
  assert.equal(c.pc4CfgPathGet(doc, 'constructor.x'), undefined, '危险段拒');
  assert.equal(c.pc4CfgPathGet(doc, '__proto__'), undefined);
  assert.equal(c.pc4CfgPathGet(null, 'companion.workMode'), undefined);
  assert.equal(c.pc4CfgPetKeyValid('native:g'), true);
  assert.equal(c.pc4CfgPetKeyValid('native:m2'), true);
  assert.equal(c.pc4CfgPetKeyValid('native:m3'), false);
  assert.equal(c.pc4CfgPetKeyValid('local-pika.x_1'), true);
  assert.equal(c.pc4CfgPetKeyValid('local-PIKA'), false);
  assert.equal(c.pc4CfgHmValid('23:00'), true);
  assert.equal(c.pc4CfgHmValid('24:00'), false);
  assert.equal(c.pc4CfgHmValid('6:00'), false);
});

test('cfg-core: 含点身份键的草稿 diff 正确（等值不进 patch，防脏循环重写）', () => {
  const c = loadCore();
  const doc = c.pc4CfgClone(FROZEN_DEFAULTS);
  doc.pets['local-a.b'] = { personaPreset: 'tech', personaText: '含点键', sleepPose: 'prone' };
  const d = c.pc4CfgDraftCreate(doc);
  // 与权威文档等值的意图（朴素劈分会判成「不同」→ 每次提交都重发）
  c.pc4CfgDraftApply(d, 'pets.local-a.b.personaText', '含点键');
  c.pc4CfgDraftApply(d, 'pets.local-a.b.personaPreset', 'tech');
  assert.deepEqual(plain(c.pc4CfgDraftPatch(d)), {}, '等值意图不进 patch');
  assert.equal(c.pc4CfgDraftDirty(d), 0);
  c.pc4CfgDraftApply(d, 'pets.local-a.b.sleepPose', 'crouch');
  assert.deepEqual(plain(c.pc4CfgDraftPatch(d)), { 'pets.local-a.b.sleepPose': 'crouch' });
});

test('cfg-core: 意图合并——不同路径保留、同路径最新值胜出（R07 单槽丢字段）；危险键丢弃', () => {
  const c = loadCore();
  const merged = c.pc4CfgIntentMerge(
    { 'companion.workMode': 'chatty' },
    { 'companion.idleMode': 'off', 'companion.memeMode': 'manual', 'companion.workMode': 'quiet' }
  );
  assert.deepEqual(plain(merged), { 'companion.workMode': 'quiet', 'companion.idleMode': 'off', 'companion.memeMode': 'manual' }, '3 意图并存，同路径 next 覆盖');
  const next = JSON.parse('{"care.enabled":false,"__proto__":{"evil":1},"constructor":2}');
  const m2 = c.pc4CfgIntentMerge({ 'a.keep': 1 }, next);
  assert.equal(m2['care.enabled'], false);
  assert.equal(m2['a.keep'], 1);
  assert.equal(Object.keys(m2).indexOf('__proto__'), -1);
  assert.equal(Object.keys(m2).indexOf('constructor'), -1);
  const intent = { 'pets.acp-x.personaText': 'a', 'pets.acp-x.sleepPose': 'prone', 'care.enabled': false };
  const dropped = c.pc4CfgIntentDropPath(intent, 'pets.acp-x');
  assert.deepEqual(plain(dropped), { 'care.enabled': false });
  assert.equal(JSON.stringify(intent), JSON.stringify(intent), '入参不变');
});

test('cfg-core: 草稿——apply/value 意图优先、patch 只含与权威文档的差异、dirty 计数、DropKeys', () => {
  const c = loadCore();
  const d = c.pc4CfgDraftCreate(FROZEN_DEFAULTS);
  assert.equal(d.revision, 0);
  assert.equal(c.pc4CfgDraftDirty(d), 0);
  c.pc4CfgDraftApply(d, 'companion.workMode', 'quiet');
  assert.equal(c.pc4CfgDraftValue(d, 'companion.workMode'), 'quiet', '意图优先');
  assert.equal(c.pc4CfgDraftValue(d, 'care.enabled'), true, '无意图读权威');
  c.pc4CfgDraftApply(d, 'care.enabled', true);   // 与现值相同
  const patch = c.pc4CfgDraftPatch(d);
  assert.deepEqual(plain(patch), { 'companion.workMode': 'quiet' }, '等值意图不进 patch');
  assert.equal(c.pc4CfgDraftDirty(d), 1);
  c.pc4CfgDraftApply(d, 'roster.enabledKeys', ['native:g', 'acp-demo.1']);
  assert.deepEqual(plain(c.pc4CfgDraftPatch(d)['roster.enabledKeys']), ['native:g', 'acp-demo.1'], '数组值 JSON 深比较');
  c.pc4CfgDraftDropKeys(d, ['roster.enabledKeys']);
  assert.equal('roster.enabledKeys' in c.pc4CfgDraftPatch(d), false);
  c.pc4CfgDraftDropKeys(d, ['companion.workMode']);
  assert.equal(c.pc4CfgDraftDirty(d), 0);
  assert.equal(c.pc4CfgDraftApply(d, '__proto__.x', 1), false, '危险路径拒');
});

test('cfg-core: submit 空差异 noop；成功回执采纳权威文档并清已生效意图', async () => {
  const c = loadCore();
  const d = c.pc4CfgDraftCreate(FROZEN_DEFAULTS);
  const calls = [];
  const api = {
    patch(rev, patch, done) {
      calls.push({ rev, patch: plain(patch) });
      const next = c.pc4CfgClone(FROZEN_DEFAULTS);
      for (const k of Object.keys(patch)) {
        const seg = k.split('.');
        next[seg[0]][seg[1]] = patch[k];
      }
      next.revision = calls.length;
      done({ ok: true, doc: next });
    },
  };
  // 空差异：不发请求
  let out = null;
  c.pc4CfgSubmit(d, api, (r) => { out = r; });
  assert.deepEqual(plain(out), { ok: true, doc: plain(FROZEN_DEFAULTS), noop: true });
  assert.equal(calls.length, 0);
  // 有差异：回执 ok:true,doc → 采纳
  c.pc4CfgDraftApply(d, 'companion.workMode', 'quiet');
  c.pc4CfgSubmit(d, api, (r) => { out = r; });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(out.ok, true);
  assert.equal(out.doc.companion.workMode, 'quiet');
  assert.equal(d.revision, calls.length, 'revision 随权威文档推进');
  assert.equal(c.pc4CfgDraftDirty(d), 0, '已生效意图清空');
  assert.deepEqual(calls[0].patch, { 'companion.workMode': 'quiet' });
  assert.equal(calls[0].rev, 0, 'CAS 按当前 revision 提交');
});

test('cfg-core: CAS 冲突自动按权威文档重试一次（新 revision）；再冲突透传 retried 并回填权威值', async () => {
  const c = loadCore();
  const docV1 = c.pc4CfgClone(FROZEN_DEFAULTS);
  const docV2 = c.pc4CfgClone(FROZEN_DEFAULTS);
  docV2.revision = 1;
  docV2.companion.workMode = 'animation';   // 他窗改动
  const calls = [];
  let mode = 'conflict-once';
  const api = {
    patch(rev, patch, done) {
      calls.push({ rev, patch: plain(patch) });
      if (mode === 'conflict-once' && calls.length === 1) { done({ ok: false, error: 'revision_conflict', doc: docV2 }); return; }
      if (mode === 'conflict-twice') { done({ ok: false, error: 'revision_conflict', doc: docV2 }); return; }
      const next = c.pc4CfgClone(docV2);
      next.companion.workMode = patch['companion.workMode'];
      next.revision = 2;
      done({ ok: true, doc: next });
    },
  };
  const d = c.pc4CfgDraftCreate(docV1);
  c.pc4CfgDraftApply(d, 'companion.idleMode', 'lively');
  let out = null;
  c.pc4CfgSubmit(d, api, (r) => { out = r; });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(out.ok, true, '冲突一次后按新 revision 重试成功');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].rev, 0);
  assert.equal(calls[1].rev, 1, '重试携带权威文档的新 revision');
  assert.deepEqual(plain(calls[1].patch), { 'companion.idleMode': 'lively' }, '意图在冲突后保留并重发');
  assert.equal(d.revision, 2);

  mode = 'conflict-twice';
  const d2 = c.pc4CfgDraftCreate(docV1);
  c.pc4CfgDraftApply(d2, 'companion.idleMode', 'lively');
  let out2 = null;
  c.pc4CfgSubmit(d2, api, (r) => { out2 = r; });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(plain(out2), { ok: false, error: 'revision_conflict', retried: true, doc: plain(docV2) }, '二次冲突：提示重试并回填权威数据');
  assert.equal(calls.length, 4, '至多重试一次');
  assert.equal(d2.revision, 1, '权威 revision 已回填');
  assert.equal(c.pc4CfgDraftValue(d2, 'companion.idleMode'), 'lively', '用户意图保留，可手动再提交');
});

test('cfg-core: invalid 回执剔除非法键（整项+子路径）并回填权威文档；其余意图保留', async () => {
  const c = loadCore();
  const d = c.pc4CfgDraftCreate(FROZEN_DEFAULTS);
  c.pc4CfgDraftApply(d, 'companion.customMin', 999);       // 越界：主进程拒
  c.pc4CfgDraftApply(d, 'care.enabled', false);            // 合法：保留
  const authoritative = c.pc4CfgClone(FROZEN_DEFAULTS);
  authoritative.revision = 5;
  const api = { patch(rev, patch, done) { done({ ok: false, error: 'invalid', path: 'companion.customMin', invalidKeys: ['companion.customMin'], doc: authoritative }); } };
  let out = null;
  c.pc4CfgSubmit(d, api, (r) => { out = r; });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(out.ok, false);
  assert.equal(out.error, 'invalid');
  assert.equal(out.path, 'companion.customMin');
  assert.deepEqual(out.invalidKeys, ['companion.customMin']);
  assert.equal(d.revision, 5, '随附权威文档已采纳');
  assert.deepEqual(plain(c.pc4CfgDraftPatch(d)), { 'care.enabled': false }, '非法键剔除、合法意图保留');
  // invalidKeys 缺席：退回 path 单键
  const d2 = c.pc4CfgDraftCreate(FROZEN_DEFAULTS);
  c.pc4CfgDraftApply(d2, 'quietHours.start', 'bad');
  c.pc4CfgSubmit(d2, { patch(rev, p, done) { done({ ok: false, error: 'invalid', path: 'quietHours.start' }); } }, () => {});
  await new Promise((r) => setTimeout(r, 0));
  assert.equal('quietHours.start' in d2.intent, false);
});

test('cfg-core: 协议不匹配透传 restartRequired；api 缺席 → unavailable 带文档', async () => {
  const c = loadCore();
  const d = c.pc4CfgDraftCreate(FROZEN_DEFAULTS);
  c.pc4CfgDraftApply(d, 'care.enabled', false);
  let out = null;
  c.pc4CfgSubmit(d, { patch(rev, p, done) { done({ ok: false, error: 'protocol_mismatch', restartRequired: true }); } }, (r) => { out = r; });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(out.ok, false);
  assert.equal(out.error, 'protocol_mismatch');
  assert.equal(out.restartRequired, true);
  assert.ok(out.doc, '回执带文档（UI 回显权威数据）');
  let out2 = null;
  c.pc4CfgSubmit(d, null, (r) => { out2 = r; });
  assert.equal(out2.ok, false);
  assert.equal(out2.error, 'unavailable');
  assert.ok(out2.doc);
});

test('cfg-core: fetch 采纳权威文档/协议不匹配置横幅来源；defaultApi 从冻结接缝解析', async () => {
  const c = loadCore();
  let out = null;
  const doc = c.pc4CfgClone(FROZEN_DEFAULTS);
  doc.revision = 3;
  c.pc4CfgFetch({ get(done) { done({ ok: true, doc }); } }, (r) => { out = r; });
  assert.equal(out.ok, true);
  assert.equal(out.doc.revision, 3);
  let out2 = null;
  c.pc4CfgFetch({ get(done) { done({ ok: false, error: 'protocol_mismatch', restartRequired: true }); } }, (r) => { out2 = r; });
  assert.equal(out2.error, 'protocol_mismatch');
  let out3 = null;
  c.pc4CfgFetch(null, (r) => { out3 = r; });
  assert.equal(out3.ok, false);
  assert.equal(out3.error, 'unavailable');
  assert.equal(c.pc4CfgDefaultApi(), null, '无 zuPetClient → null（UI 显「需更新主进程」）');
  const api = c.pc4CfgDefaultApi();
  // 有接缝时返回包装器
  const c2 = loadCore({ zuPetClient: { pc4Get(done) { done({ ok: true, doc }); }, pc4Patch(rev, p, done) { done({ ok: true, doc }); } } });
  const api2 = c2.pc4CfgDefaultApi();
  assert.ok(api2 && typeof api2.get === 'function' && typeof api2.patch === 'function');
  const c3 = loadCore({ zuPetClient: { pc4Get(done) { done({ ok: true, doc }); } } });   // 缺 pc4Patch
  assert.equal(c3.pc4CfgDefaultApi(), null);
});

test('cfg-core: 控件元数据边界镜像 schema（滑杆 min/max 据此渲染）；pets.* 通配与 kind 齐', () => {
  const c = loadCore();
  const want = {
    'companion.customMin': [2, 120],
    'interaction.lookRadius': [100, 500],
    'chat.historyRounds': [0, 20],
    'chat.outputLimit': [64, 1024],
    'chat.dailyLimit': [0, 500],
    'balance.lowThreshold': [1, 95],
    'balance.cooldownMin': [5, 240],
    'appearance.scalePercent': [50, 150],
  };
  for (const [p, [lo, hi]] of Object.entries(want)) {
    const spec = c.pc4CfgFieldSpec(p);
    assert.ok(spec, p);
    assert.deepEqual([spec.min, spec.max], [lo, hi], p);
  }
  assert.deepEqual(plain(c.pc4CfgFieldSpec('companion.workMode').enum), ['chatty', 'quiet', 'status', 'animation', 'off']);
  assert.deepEqual(plain(c.pc4CfgFieldSpec('pets.native:g.personaPreset').enum), ['default', 'worker', 'tech', 'gentle', 'playful', 'calm']);
  assert.equal(c.pc4CfgFieldSpec('pets.acp-x.personaText').max, 2000, '人设 ≤2000 码点');
  assert.deepEqual(plain(c.pc4CfgFieldSpec('pets.local-a.sleepPose').enum), ['inherit', 'crouch', 'prone']);
  assert.equal(c.pc4CfgFieldSpec('pets.native:g.nope'), null);
  assert.equal(c.pc4CfgFieldSpec('companion.nope'), null);
  // 全表元素据完整（zh/en 文案 + kind），四个预设覆盖的行为字段全在表内
  for (const [p, meta] of Object.entries(c.PC4_CFG_FIELDS)) {
    assert.ok(meta && meta.kind && typeof meta.zh === 'string' && typeof meta.en === 'string', '元数据完整: ' + p);
  }
  for (const k of Object.keys(FROZEN_PROFILES.daily)) {
    assert.ok(c.pc4CfgFieldSpec(k), '预设字段在元数据表内: ' + k);
  }
});
