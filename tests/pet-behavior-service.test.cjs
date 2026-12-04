'use strict';
/* pet-behavior-service.test.cjs（G）——行为 sidecar 存储 + 行为服务 + 扩展分发器回归
 * （specs/smart-pet-config.md §3–§6；G09/R07/R14）：v1 旧 config.json 不受影响、sidecar 首建/读回、
 * CAS 两窗冲突、独立字段快速操作不丢、同字段新值胜出、全员休息 barrier 不复活、移除/重载、
 * 损坏备份不覆盖、未知 schemaVersion 不写不降级、断电三态、bhv 帧广播、睡眠 epoch 迟到拒绝、
 * 旧 loader caps 降级、扩展键集精确校验、pet-lib-bhv-* 在旧 PET_LIB_REQ_KEYS 之外路由、
 * onDbEvent 转发/缺席 no-op/dispose 后 no-op。零联网、零真实 ~/.zcode。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');

const pet = loadPetLibrary();

const settle = () => new Promise((r) => setTimeout(r, 25));

function makeBus() {
  const bus = { pushes: [], frames: [], replies: [] };
  bus.push = (wc, msg) => { bus.pushes.push({ wc, msg }); return Promise.resolve(true); };
  bus.broadcast = (msg) => { bus.frames.push(msg); return Promise.resolve(true); };
  bus.deliver = (wc, requestId, result) => { bus.replies.push({ requestId, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); };
  bus.replyOf = (id) => { const m = bus.replies.filter((r) => r.requestId === id).pop(); return m ? m.result : undefined; };
  return bus;
}

function makeLib(opts) {
  opts = opts || {};
  const tmp = opts.root || fs.mkdtempSync(path.join(os.tmpdir(), 'pet-bhv-svc-'));
  const bus = opts.bus || makeBus();
  const lib = pet.createPetLibraryDefault({
    root: tmp,
    builtinSeed: false,
    push: bus.push,
    deliver: bus.deliver,
    broadcast: opts.noBroadcast ? undefined : bus.broadcast,
    log: function () { },
    deps: opts.deps,
  });
  const wcA = { id: 7 };
  const wcB = { id: 8 };
  let seq = 0;
  function ask(action, payload, wc) {
    const id = 'r-' + (++seq);
    const req = Object.assign({ action, requestId: id }, payload || {});
    lib.handle(req, wc || wcA);
    return id;
  }
  async function call(action, payload, wc) {
    const id = ask(action, payload, wc);
    await settle();
    return bus.replyOf(id);
  }
  return { tmp, bus, lib, wcA, wcB, ask, call, file: path.join(tmp, 'behavior-config.json'), cfgFile: path.join(tmp, 'config.json'), cleanup: () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } } };
}

function bhvFrames(bus) { return bus.frames.filter((f) => f.kind === 'bhv'); }

test('bhv: v1 旧 config.json 不受影响；sidecar 首建/读回、两事务域互不干扰', async () => {
  const h = makeLib();
  try {
    fs.writeFileSync(h.cfgFile, JSON.stringify({ schemaVersion: 1, revision: 2, enabledCustomIds: ['local-pika'], placement: 'free', lookEnabled: false, hoverEnabled: true, radius: 300, scalePercent: 120, freePositions: { 'local-pika': { nx: 0.5, ny: 0.5 } } }), 'utf8');
    const legacy = await h.call('pet-config-get', {});
    assert.equal(legacy.ok, true);
    assert.equal(legacy.revision, 2);
    assert.equal(legacy.config.radius, 300, '旧链读侧不受新分片影响');

    const first = await h.call('pet-lib-bhv-get', {});
    assert.equal(first.ok, true);
    assert.equal(first.protocol, 1);
    assert.equal(first.revision, 0);
    assert.equal(first.doc.primaryPetKey, null);
    assert.equal(first.doc.work.bubble, true);
    assert.ok(first.caps && first.caps.protocol === 1, '回执带 caps');
    assert.ok(fs.existsSync(h.file), '首次 bhv-get 落盘 sidecar');
    const bytes = fs.readFileSync(h.file, 'utf8');
    await h.call('pet-lib-bhv-get', {});
    assert.equal(fs.readFileSync(h.file, 'utf8'), bytes, '重复读不改写');

    const legacyBytes = fs.readFileSync(h.cfgFile, 'utf8');
    const set = await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { 'work.bubble': false } }, h.wcA);
    assert.equal(set.ok, true);
    assert.equal(set.revision, 1);
    const onDisk = JSON.parse(fs.readFileSync(h.file, 'utf8'));
    assert.equal(onDisk.schemaVersion, 1);
    assert.equal(onDisk.revision, 1);
    assert.equal(onDisk.work.bubble, false);
    assert.equal(fs.readFileSync(h.cfgFile, 'utf8'), legacyBytes, '旧 config.json 字节不动');
  } finally { h.cleanup(); }
});

test('bhv: CAS 两窗冲突（一成一 conflict 附当前 doc）；独立字段快速操作不丢；同字段新值胜出', async () => {
  const h = makeLib();
  try {
    const w1 = await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { 'work.bubble': false } }, h.wcA);
    assert.equal(w1.ok, true);
    assert.equal(w1.revision, 1);
    const w2 = await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { 'physics.preset': 'steady' } }, h.wcB);
    assert.deepEqual([w2.ok, w2.error], [false, 'conflict']);
    assert.equal(w2.revision, 1, 'conflict 附当前权威 revision');
    assert.equal(w2.doc.work.bubble, false, 'conflict 附当前权威 doc');
    const w3 = await h.call('pet-lib-bhv-set', { expectedRevision: 1, patch: { 'physics.preset': 'steady' } }, h.wcB);
    assert.equal(w3.ok, true);
    assert.equal(w3.revision, 2);
    const got = await h.call('pet-lib-bhv-get', {});
    assert.equal(got.doc.work.bubble, false, 'A 的独立字段没有被 B 覆盖丢失');
    assert.equal(got.doc.physics.preset, 'steady');
    const w4 = await h.call('pet-lib-bhv-set', { expectedRevision: 2, patch: { 'work.bubble': true } }, h.wcA);
    assert.equal(w4.ok, true);
    const got2 = await h.call('pet-lib-bhv-get', {});
    assert.equal(got2.doc.work.bubble, true, '同字段后写胜出');
    assert.equal(got2.doc.physics.preset, 'steady');
    const bad = await h.call('pet-lib-bhv-set', { expectedRevision: 3, patch: { 'chat.mode': 'nope' } }, h.wcA);
    assert.deepEqual([bad.ok, bad.error], [false, 'invalid']);
    assert.deepEqual(bad.invalidKeys, ['chat.mode']);
    const after = await h.call('pet-lib-bhv-get', {});
    assert.equal(after.revision, 3, 'invalid patch 不落盘不推进 revision');
  } finally { h.cleanup(); }
});

test('bhv: 全员休息（清空 enabledCustomIds）是旧配置域 barrier——睡眠权威不重置、偏好不擅改', async () => {
  const h = makeLib();
  try {
    await h.call('pet-config-get', {});
    const rest1 = await h.call('pet-config-set', { expectedRevision: 0, patch: { enabledCustomIds: [] } });
    assert.equal(rest1.ok, true);
    const bhvBefore = bhvFrames(h.bus).length;
    assert.equal(bhvBefore, 0, '旧配置域操作不发 bhv 帧');
    const s1 = await h.call('pet-lib-sleep-set', { petKey: 'native:g', state: 'asleep', epoch: 1 });
    assert.equal(s1.ok, true);
    const prim = await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { primaryPetKey: 'native:g' } });
    assert.equal(prim.ok, true);
    const rest2 = await h.call('pet-config-set', { expectedRevision: 1, patch: { enabledCustomIds: [] } });
    assert.equal(rest2.ok, true);
    const doc = await h.call('pet-lib-bhv-get', {});
    assert.equal(doc.doc.primaryPetKey, 'native:g', '全员休息不擅自清偏好');
    const stale = await h.call('pet-lib-sleep-set', { petKey: 'native:g', state: 'awake', epoch: 0 });
    assert.deepEqual([stale.ok, stale.error], [false, 'stale_epoch'], '休息后旧 epoch 不能复活唤醒状态');
    assert.ok(stale.sleep && stale.sleep['native:g'].state === 'asleep', '回执附当前睡眠权威');
    assert.equal(bhvFrames(h.bus).filter((f) => f.bhvRevision > 0 && f.sleep['native:g']).length >= 1, true, '睡眠变化仍以 bhv 帧广播');
  } finally { h.cleanup(); }
});

test('bhv: 移除/重载——dispose 后扩展动作 unsupported；重装配读回 sidecar、睡眠表回到全醒', async () => {
  const h = makeLib();
  try {
    const w = await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { 'balance.lowThreshold': 30, primaryPetKey: 'acp-gone' } });
    assert.equal(w.ok, true);
    const s = await h.call('pet-lib-sleep-set', { petKey: 'acp-gone', state: 'asleep', epoch: 5 });
    assert.equal(s.ok, true);
    h.lib.disposeAll();
    const after = await h.call('pet-lib-sleep-set', { petKey: 'native:g', state: 'awake', epoch: 9 });
    assert.deepEqual([after.ok, after.kind, after.error], [false, 'unsupported', 'unsupported'], 'disposeAll 后扩展动作安全 unsupported');
    assert.doesNotThrow(() => h.lib.onDbEvent({ type: 'x' }), 'dispose 后 onDbEvent no-op');
    const h2 = makeLib({ root: h.tmp, bus: h.bus });
    h2.file = h.file; h2.cleanup = h.cleanup;   // 复用同一库根，只清一次
    const got = await h2.call('pet-lib-bhv-get', {});
    assert.equal(got.revision, 1, '重装配读回持久化 sidecar');
    assert.equal(got.doc.balance.lowThreshold, 30);
    assert.equal(got.doc.primaryPetKey, 'acp-gone', '悬空偏好保留（失效回退不擅自改，渲染端决定展示）');
    const fresh = await h2.call('pet-lib-sleep-set', { petKey: 'acp-gone', state: 'awake', epoch: 1 });
    assert.equal(fresh.ok, true, '新服务睡眠表为空（重启全醒），epoch 1 接受');
    assert.equal(fresh.primarySpeaker, 'acp-gone', '偏好醒着（悬空键视为 awake）→ 回偏好');
  } finally { h.cleanup(); }
});

test('bhv: 损坏文件 fail-closed——安全备份、原字节保留、不当默认覆盖', async () => {
  const h = makeLib();
  try {
    const corrupt = 'not json{';
    fs.writeFileSync(h.file, corrupt, 'utf8');
    const got = await h.call('pet-lib-bhv-get', {});
    assert.deepEqual([got.ok, got.error], [false, 'corrupt']);
    assert.equal(fs.readFileSync(h.file, 'utf8'), corrupt, '原字节保留');
    const backups = fs.readdirSync(h.tmp).filter((n) => n.indexOf('behavior-config.json.corrupt-') === 0);
    assert.equal(backups.length, 1, '安全备份恰好一份（同内容不重复备）');
    assert.equal(fs.readFileSync(path.join(h.tmp, backups[0]), 'utf8'), corrupt, '备份内容 = 原字节');
    const set = await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { 'work.bubble': false } });
    assert.deepEqual([set.ok, set.error], [false, 'corrupt'], '损坏态 set 拒绝');
    assert.equal(fs.readFileSync(h.file, 'utf8'), corrupt, 'set 也不覆盖');
    const got2 = await h.call('pet-lib-bhv-get', {});
    assert.equal(got2.error, 'corrupt', '持续 fail-closed，不静默自愈');
  } finally { h.cleanup(); }
});

test('bhv: 未知 schemaVersion 不写不降级（显式报错 + 备份）；缺 schemaVersion 计 corrupt', async () => {
  const h = makeLib();
  try {
    const future = JSON.stringify({ schemaVersion: 2, revision: 0, primaryPetKey: null, work: { enabled: true, bubble: true, showTaskDetails: false }, balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 }, notification: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true }, whisper: { mode: 'normal', customMin: 8, autoAI: false, dailyMax: 20, aiDream: false }, weather: { mode: 'manual', city: null, lookupConsent: false, ipConsent: false, chatContextConsent: false }, physics: { preset: 'bouncy', enabled: true, slingshot: true, collide: true, freeThrow: false, freeGravity: false }, sleep: { dreamEnabled: true, dreamMin: 15, dreamMax: 30, poseSet: 'random' }, chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512 }, pets: {} });
    fs.writeFileSync(h.file, future, 'utf8');
    const got = await h.call('pet-lib-bhv-get', {});
    assert.deepEqual([got.ok, got.error], [false, 'unsupported_schema']);
    const set = await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { 'work.bubble': false } });
    assert.deepEqual([set.ok, set.error], [false, 'unsupported_schema'], '未知 schema 拒写');
    assert.equal(fs.readFileSync(h.file, 'utf8'), future, '文件原样（不降级写 v1）');
    assert.equal(fs.readdirSync(h.tmp).filter((n) => n.indexOf('.corrupt-') > 0).length, 1, '备份一份');
    fs.writeFileSync(h.file, JSON.stringify({ revision: 0 }), 'utf8');
    const got2 = await h.call('pet-lib-bhv-get', {});
    assert.deepEqual([got2.ok, got2.error], [false, 'corrupt'], '缺 schemaVersion = corrupt');
  } finally { h.cleanup(); }
});

test('bhv: 断电模拟三态（空文件/半写/截断）全部识别为 corrupt，绝不按默认覆盖', async () => {
  const states = ['', '{"schemaVersion":1,"revision":0,"primary', '{"schemaVersion":1,"revision":0,"work":{"enabled":true'];
  for (const content of states) {
    const h = makeLib();
    try {
      fs.writeFileSync(h.file, content, 'utf8');
      const got = await h.call('pet-lib-bhv-get', {});
      assert.deepEqual([got.ok, got.error], [false, 'corrupt'], '断电态识别: ' + JSON.stringify(content));
      assert.equal(fs.readFileSync(h.file, 'utf8'), content, '原样保留');
      assert.equal(fs.readdirSync(h.tmp).filter((n) => n.indexOf('.corrupt-') > 0).length, 1, '备份在');
    } finally { h.cleanup(); }
  }
});

test('bhv: bhv 帧广播（broadcast 全窗；缺 broadcast 只推发起窗）与 primarySpeaker 判定', async () => {
  const h = makeLib();
  try {
    await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { 'work.bubble': false } });
    let fr = bhvFrames(h.bus).pop();
    assert.equal(fr.protocol, 1);
    assert.equal(fr.kind, 'bhv');
    assert.equal(fr.bhvRevision, 1);
    assert.deepEqual(fr.sleep, {});
    assert.equal(fr.primarySpeaker, null);
    await h.call('pet-lib-bhv-set', { expectedRevision: 1, patch: { primaryPetKey: 'native:g' } });
    fr = bhvFrames(h.bus).pop();
    assert.equal(fr.primarySpeaker, 'native:g', '偏好醒着 → 偏好键（主进程只按偏好判定）');
    await h.call('pet-lib-sleep-set', { petKey: 'native:g', state: 'asleep', epoch: 1 });
    fr = bhvFrames(h.bus).pop();
    assert.deepEqual(fr.sleep, { 'native:g': { state: 'asleep', epoch: 1, at: fr.sleep['native:g'].at } });
    assert.equal(fr.primarySpeaker, null, '偏好睡着 → null');
    await h.call('pet-lib-sleep-set', { petKey: 'native:g', state: 'awake', epoch: 2 });
    fr = bhvFrames(h.bus).pop();
    assert.equal(fr.primarySpeaker, 'native:g', '唤醒后偏好恢复');
    assert.equal(h.bus.pushes.filter((p) => p.msg && p.msg.kind === 'bhv').length, 0, '有 broadcast 时 bhv 帧不退化单窗');
  } finally { h.cleanup(); }
  const h2 = makeLib({ noBroadcast: true });
  try {
    const id = h2.ask('pet-lib-sleep-set', { petKey: 'native:w', state: 'asleep', epoch: 1 });
    await settle();
    const frames = h2.bus.pushes.filter((p) => p.msg && p.msg.kind === 'bhv');
    assert.equal(frames.length, 1, '缺 broadcast 退化为只推发起窗');
    assert.equal(frames[0].wc.id, 7);
    assert.equal(h2.bus.replyOf(id).ok, true);
  } finally { h2.cleanup(); }
});

test('bhv: 睡眠 epoch 迟到拒绝；同 epoch 后到者赢', async () => {
  const h = makeLib();
  try {
    const s5 = await h.call('pet-lib-sleep-set', { petKey: 'native:k', state: 'asleep', epoch: 5 });
    assert.equal(s5.ok, true);
    const late = await h.call('pet-lib-sleep-set', { petKey: 'native:k', state: 'awake', epoch: 3 });
    assert.deepEqual([late.ok, late.error], [false, 'stale_epoch']);
    assert.ok(late.sleep && late.sleep['native:k'].epoch === 5, '回执附权威表');
    assert.equal(typeof late.revision, 'number');
    const same = await h.call('pet-lib-sleep-set', { petKey: 'native:k', state: 'awake', epoch: 5 });
    assert.equal(same.ok, true, '同 epoch 后到者赢');
    assert.equal(same.sleep['native:k'].state, 'awake');
    const stale = await h.call('pet-lib-sleep-set', { petKey: 'native:k', state: 'asleep', epoch: 4 });
    assert.equal(stale.ok, false);
  } finally { h.cleanup(); }
});

test('bhv: 旧 loader（缺 deps）caps 降级 restart-required；有 deps 全量', async () => {
  const h = makeLib();
  try {
    const caps = (await h.call('pet-lib-bhv-get', {})).caps;
    assert.equal(caps.protocol, 1);
    assert.deepEqual(caps.notify, { supported: false, reason: 'restart-required' });
    assert.deepEqual(caps.chat, { supported: false, reason: 'restart-required' });
    assert.equal(caps.chatModels, false);
    assert.equal(caps.sleepSync, true);
    assert.deepEqual(caps.env, { supported: true });
    assert.equal(caps.extensions, typeof pet.petAnimList === 'function', 'extensions 跟随 H 分片在场性');
    assert.equal(caps.eventSource, 'none');
  } finally { h.cleanup(); }
  const full = makeLib({ deps: { windowActivity: () => 'hidden', Notification: function N() { }, notificationPermission: () => 'granted', chatComplete: async () => ({}), chatModels: () => [], dbFile: () => '/tmp/x.sqlite' } });
  try {
    const caps = (await full.call('pet-lib-bhv-get', {})).caps;
    assert.deepEqual(caps.notify, { supported: true });
    assert.deepEqual(caps.chat, { supported: true });
    assert.equal(caps.chatModels, true);
    assert.equal(caps.eventSource, 'db-observer');
  } finally { full.cleanup(); }
  const partial = makeLib({ deps: { windowActivity: () => 'focused' } });
  try {
    const caps = (await partial.call('pet-lib-bhv-get', {})).caps;
    assert.deepEqual(caps.notify, { supported: false, reason: 'restart-required' }, '依赖不全仍降级');
  } finally { partial.cleanup(); }
});

test('bhv: 扩展动作键集精确校验；anim-list 兜底；旧 PET_LIB_REQ_KEYS 之外可路由', async () => {
  const h = makeLib();
  try {
    assert.equal(pet.PET_LIB_REQ_KEYS['pet-lib-bhv-get'], undefined, '扩展动作确在旧 9 action 表之外');
    assert.ok(pet.PET_BHV_REQ_KEYS['pet-lib-bhv-get'], '扩展键表含 bhv-get');
    const extra = await h.call('pet-lib-bhv-get', { extra: 1 });
    assert.deepEqual([extra.ok, extra.error], [false, 'invalid'], '多余键 invalid');
    const missEpoch = await h.call('pet-lib-sleep-set', { petKey: 'native:g', state: 'awake' });
    assert.deepEqual([missEpoch.ok, missEpoch.error], [false, 'invalid'], '缺键 invalid');
    const badAnim = await h.call('pet-lib-anim-list', { x: 1 });
    assert.deepEqual([badAnim.ok, badAnim.error], [false, 'invalid']);
    const anim = await h.call('pet-lib-anim-list', {});
    assert.equal(anim.ok, true);
    if (typeof pet.petAnimList === 'function') {
      /* 集成构建（H 分片在场）：经分发器返回 H 的真实能力表 */
      assert.equal(anim.caps.supported, true, 'H 在场：caps.supported=true');
      assert.ok(Array.isArray(anim.extensions) && anim.extensions.length >= 1, 'H 在场：扩展列表非空');
    } else {
      assert.deepEqual(anim.extensions, [], '缺 H 分片时兜底空列表');
      assert.deepEqual(anim.caps, { supported: false });
    }
    const unknown = await h.call('pet-lib-bhz-get', {});
    assert.deepEqual([unknown.ok, unknown.kind, unknown.error], [false, 'unsupported', 'unsupported']);
    const notify = await h.call('pet-lib-notify-status', {});
    if (notify && notify.ok === true) assert.equal(typeof notify.supported, 'boolean', 'E 分片在场（集成构建）→ 回真实能力状态');
    else assert.deepEqual([notify.ok, notify.error], [false, 'unsupported'], 'E 分片缺席 → 该动作 unsupported');
    const badPatch = await h.call('pet-lib-bhv-set', { expectedRevision: 0, patch: { 'a.b.c': 1 } });
    assert.deepEqual([badPatch.ok, badPatch.error], [false, 'invalid']);
    assert.deepEqual(badPatch.invalidKeys, ['a.b.c']);
  } finally { h.cleanup(); }
});

test('bhv: onDbEvent 转发一次、服务缺席 no-op、dispose 后 no-op', async () => {
  const h = makeLib();
  try {
    assert.equal(typeof h.lib.onDbEvent, 'function');
    assert.doesNotThrow(() => h.lib.onDbEvent({ type: 'turn' }), 'E 服务缺席 → no-op');
    h.lib.disposeAll();
    assert.doesNotThrow(() => h.lib.onDbEvent({ type: 'turn' }), 'dispose 后 no-op');
  } finally { h.cleanup(); }
  const bus = makeBus();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-bhv-ext-'));
  try {
    const ext = pet.petBhvExtAssemble({ root: tmp, push: bus.push, deliver: bus.deliver, broadcast: bus.broadcast, log: function () { }, deps: {} });
    const seen = [];
    ext.ctx.services.notify = { onDbEvent: (ev) => seen.push(ev) };
    ext.onDbEvent({ type: 'a' });
    await settle();
    assert.deepEqual(seen, [{ type: 'a' }], '转发一次');
    ext.dispose();
    ext.onDbEvent({ type: 'b' });
    await settle();
    assert.equal(seen.length, 1, 'dispose 后不再转发');
    ext.handle('pet-lib-bhv-get', { action: 'pet-lib-bhv-get', requestId: 'z9' }, { id: 1 });
    await settle();
    assert.deepEqual([bus.replyOf('z9').ok, bus.replyOf('z9').error], [false, 'unsupported'], 'dispose 后 handle 安全 unsupported');
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
});

test('bhv: petAnimExtRoutePre——命中扩展哈希走 H 管线、未命中走原流程、缺席不抛错', async (t) => {
  /* pet_load.cjs 的 opts.extra 注入 14-anim-ext 尚未合并时的 petAnimExtRoutePre 替身：
   * 记录每次调用，命中表（key@sha256）内才返回 true。 */
  const pre = [
    'function petAnimExtRoutePre(action, req, wc) {',
    '  petAnimExtRoutePreLog.push({ action: action, key: req && req.key, wcId: wc && wc.id });',
    '  return petAnimExtRoutePreKeys.indexOf((req && req.key) + "@" + (req && req.sha256)) >= 0;',
    '}',
    'const petAnimExtRoutePreLog = [];',
    'const petAnimExtRoutePreKeys = [];',
  ].join('\n');
  const pet2 = loadPetLibrary({ extra: pre });
  const SHA = 'a'.repeat(64);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-bhv-route-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  const bus = makeBus();
  const lib = pet2.createPetLibraryDefault({ root: dir, builtinSeed: false, push: bus.push, deliver: bus.deliver, broadcast: bus.broadcast, log: function () { } });
  const wc = { id: 7 };
  async function getAsset(key, sha) {
    const id = 'ra-' + (++routeSeq);
    lib.handle({ action: 'pet-lib-get-asset', requestId: id, key, sha256: sha }, wc);
    await settle();
    return bus.replyOf(id);
  }
  let routeSeq = 0;
  pet2.petAnimExtRoutePreKeys.push('acp-ext@' + SHA);
  const hit = await getAsset('acp-ext', SHA);
  assert.equal(hit, undefined, '命中扩展哈希：RoutePre 拦截，原 handleGetAsset 不回执（H 管线自行送块）');
  const log = pet2.petAnimExtRoutePreLog;
  assert.equal(log.length, 1);
  assert.deepEqual([log[0].action, log[0].key, log[0].wcId], ['pet-lib-get-asset', 'acp-ext', 7]);
  const miss = await getAsset('local-none', SHA);
  assert.ok(miss, '未命中：落回原流程');
  assert.deepEqual([miss.ok, miss.error], [false, 'not_found'], '原 handleGetAsset 对未知键回 not_found');
  assert.equal(log.length, 2, '未命中也先经过 RoutePre（返回 false 不拦截）');
  const extra = 'ra-x';
  lib.handle({ action: 'pet-lib-get-asset', requestId: extra, key: 'acp-ext', sha256: SHA, junk: 1 }, wc);
  await settle();
  assert.deepEqual([bus.replyOf(extra).ok, bus.replyOf(extra).error], [false, 'invalid'], '多余键在 RoutePre 之前被键集校验拒绝，不能借道');
  lib.disposeAll();
  lib.handle({ action: 'pet-lib-get-asset', requestId: 'ra-y', key: 'acp-ext', sha256: SHA }, wc);
  await settle();
  assert.equal(pet2.petAnimExtRoutePreLog.length >= 3, true, 'dispose 后钩子仍被咨询（返回值由 H 决定），handle 不抛错');
});

test('bhv: H 切片缺席（typeof 守卫）——get-asset 原流程不受影响、不抛错', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-bhv-noroute-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  const bus = makeBus();
  /* 集成构建里 H 分片在场：按「剔除 14/15 分片」的子集加载来复现 H 缺席的旧构建形态 */
  const noH = fs.readdirSync(path.join(__dirname, '..', 'src', 'pet')).filter((n) => /^[0-9]{2}-[A-Za-z0-9_-]+\.cjs$/.test(n) && !/^1[45]-/.test(n)).sort();
  const petNoH = loadPetLibrary({ slices: noH });
  const lib = petNoH.createPetLibraryDefault({ root: dir, builtinSeed: false, push: bus.push, deliver: bus.deliver, broadcast: bus.broadcast, log: function () { } });
  assert.equal(typeof petNoH.petAnimExtRoutePre, 'undefined', '子集加载无 H 分片');
  lib.handle({ action: 'pet-lib-get-asset', requestId: 'rn-1', key: 'local-none', sha256: 'a'.repeat(64) }, { id: 7 });
  await settle();
  const r = bus.replyOf('rn-1');
  assert.ok(r, '无 RoutePre 时直接走原流程');
  assert.deepEqual([r.ok, r.error], [false, 'not_found']);
  lib.disposeAll();
});

test('bhv: store 直连——0600 权限、CAS 形状、首建幂等', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-bhv-store-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  const store = pet.petBhvStoreCreate({ root: dir });
  const got = store.get();
  assert.equal(got.revision, 0);
  assert.equal(got.doc.work.bubble, true);
  const file = path.join(dir, 'behavior-config.json');
  assert.ok(fs.existsSync(file));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'sidecar 落盘 0600');
  }
  const r1 = await store.set(0, { 'sleep.dreamMin': 10 });
  assert.equal(r1.ok, true);
  assert.equal(r1.revision, 1);
  const conflict = await store.set(0, { 'sleep.dreamMin': 11 });
  assert.deepEqual([conflict.ok, conflict.error], [false, 'conflict']);
  assert.equal(conflict.revision, 1);
  assert.ok(conflict.doc);
  const cross = await store.set(1, { 'sleep.dreamMin': 50 });
  assert.deepEqual([cross.ok, cross.error], [false, 'invalid']);
  assert.deepEqual(cross.invalidKeys, ['sleep.dreamMax'], '跨字段 dreamMax>dreamMin 破坏时点名 dreamMax');
  const badRev = await store.set(-1, {});
  assert.deepEqual([badRev.ok, badRev.error], [false, 'invalid']);
  assert.doesNotThrow(() => store.dispose());
  const after = store.get();
  assert.equal(after.revision, 1, 'dispose 无资源需释放，读侧照常');
});

/* 以下两条为集成期补锁（主 Agent）：子服务只读视图与 store 读缓存是 E/G 合并时新增的集成面。 */
test('bhv: 集成——peek 缺文件回默认值且不建库根/文件；键未变命中读缓存；外部改写后重读', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-bhv-peek-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  const nested = path.join(dir, 'nested-root');
  const empty = pet.petBhvStoreCreate({ root: nested });
  const d0 = empty.peek();
  assert.deepEqual([d0.revision, d0.doc.work.bubble], [0, true], '缺文件 peek 回默认值');
  assert.equal(fs.existsSync(nested), false, 'peek 不建库根');
  assert.equal(typeof empty.get, 'function');

  const store = pet.petBhvStoreCreate({ root: dir });
  const file = path.join(dir, 'behavior-config.json');
  assert.equal(fs.existsSync(file), false);
  const w1 = await store.set(0, { 'notification.enabled': false });
  assert.equal(w1.ok, true);
  const p1 = store.peek();
  assert.deepEqual([p1.revision, p1.doc.notification.enabled], [1, false]);
  assert.strictEqual(store.peek(), p1, 'stat 键未变 → 命中读缓存（同一对象）');
  assert.strictEqual(store.get(), p1, 'get 与 peek 共用读缓存');

  /* 外部编辑（不经 set）：换一种排版写回，size 必变 → 键失效 → 重读到外部内容 */
  const ext = JSON.parse(fs.readFileSync(file, 'utf8'));
  ext.revision = 7;
  ext.sleep.dreamMin = 5;
  fs.writeFileSync(file, JSON.stringify(ext), { encoding: 'utf8', mode: 0o600 });
  const p2 = store.peek();
  assert.deepEqual([p2.revision, p2.doc.sleep.dreamMin], [7, 5], '外部改写后不吐旧缓存');
  const conflict = await store.set(1, { 'notification.enabled': true });
  assert.deepEqual([conflict.ok, conflict.error, conflict.revision], [false, 'conflict', 7], 'CAS 以重读后的权威 revision 为准');

  /* 损坏文件 peek 同 get 抛错（不缓存损坏态） */
  fs.writeFileSync(file, '{oops', 'utf8');
  assert.throws(() => store.peek(), (e) => e && e.code === 'corrupt');
  const backups = fs.readdirSync(dir).filter((n) => n.indexOf('behavior-config.json.corrupt-') === 0);
  assert.equal(backups.length, 1, '损坏取证备份一份');
});

test('bhv: 集成——通知服务在场：notify-status 经分发器路由到真实服务；只读窥视不凭空创建 sidecar', async () => {
  const bus = makeBus();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-bhv-notify-'));
  try {
    const lib = pet.createPetLibraryDefault({ root: tmp, builtinSeed: false, push: bus.push, deliver: bus.deliver, broadcast: bus.broadcast, log: function () { }, deps: {} });
    const file = path.join(tmp, 'behavior-config.json');
    lib.onDbEvent({ type: 'turn' });
    await settle();
    assert.equal(fs.existsSync(file), false, '通知关闭 + 从未打开过宠物设置：一次 DB 事件不凭空长出 sidecar');
    lib.handle({ action: 'pet-lib-notify-status', requestId: 'n1' }, { id: 1 });
    await settle();
    const st = bus.replyOf('n1');
    assert.equal(st && st.ok, true, 'E 分片在场：经 G 分发器 + reply(result) 适配送达发起窗');
    assert.equal(typeof st.supported, 'boolean');
    assert.equal(typeof st.permission, 'string');
    assert.deepEqual([typeof st.source, typeof st.eventSource], ['object', 'string']);
    assert.equal(fs.existsSync(file), false, 'notify-status 同样只窥视不落盘');
    const extra = await (async () => { lib.handle({ action: 'pet-lib-notify-status', requestId: 'n2', bogus: 1 }, { id: 1 }); await settle(); return bus.replyOf('n2'); })();
    assert.deepEqual([extra.ok, extra.error], [false, 'invalid'], '扩展键集精确校验（多余键）在分发器层拒绝');
    const nocap = await (async () => { lib.handle({ action: 'pet-lib-notify-test', requestId: 'n3', category: 'goal' }, { id: 1 }); await settle(); return bus.replyOf('n3'); })();
    assert.deepEqual([nocap.ok, nocap.error], [false, 'unsupported'], '无通知能力的 deps：子服务自己的降级判定经同一回执通道返回');
    lib.disposeAll();
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
});
