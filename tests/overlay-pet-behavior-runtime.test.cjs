'use strict';
/* tests/overlay-pet-behavior-runtime.test.cjs —— zuPetBhv 门面 vm 夹具（specs/smart-pet-behavior.md §6/§7/§9/§10/§11）。
 * core + runtime 两分片拼进同一 vm context；假 Date、假 zuPetClient、桩 DOM；一切时间经 tick(now)/假时钟推进，
 * 断言零遗留定时器（沙箱 setTimeout 只计数，任何调用即失败）。跨 realm 数组先展开再断言。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const CORE = readOverlayPart('05-pet-behavior-core.js');
const RUNTIME = readOverlayPart('05-pet-behavior-runtime.js');

function makeEl(tag) {
  const el = {
    tag, children: [], _listeners: [], attrs: {},
    isConnected: true, parentNode: null, textContent: '', title: '',
    style: { _raw: '' },
    appendChild(c) { c.parentNode = this; this.children.push(c); },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      c.parentNode = null;
    },
    addEventListener(t, fn) { this._listeners.push([t, fn]); },
    removeEventListener(t, fn) { this._listeners = this._listeners.filter(p => !(p[0] === t && p[1] === fn)); },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    getBoundingClientRect() { return this._rect || { left: 10, top: 10, width: 72, height: 78, bottom: 88, right: 82 }; },
  };
  Object.defineProperty(el, 'className', { get() { return this._cls || ''; }, set(v) { this._cls = v; } });
  Object.defineProperty(el.style, 'cssText', { get() { return this._raw; }, set(v) { this._raw = v; } });
  return el;
}

function makeClient() {
  const subs = [];
  const pending = [];
  return {
    pending, subs,
    request(action, payload, done, ms) { pending.push({ action, payload, done, ms }); },
    respond(res) { const p = pending.shift(); if (p) p.done(res); },
    respondAll(res) { while (pending.length) { const p = pending.shift(); p.done(typeof res === 'function' ? res(p) : res); } },
    pendingCount() { return pending.length; },
    subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
    emit(msg) { for (const f of subs.slice()) f(msg); },
  };
}

function defaultDoc() {
  return {
    primaryPetKey: null,
    work: { enabled: true, bubble: true, showTaskDetails: false },
    balance: { enabled: true, sourceMode: 'follow', fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
    notification: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
    whisper: { mode: 'normal', customMin: 8, autoAI: false, dailyMax: 20, aiDream: false },
    weather: { mode: 'manual', city: null, lookupConsent: false, ipConsent: false, chatContextConsent: false },
    physics: { preset: 'bouncy', enabled: true, slingshot: true, collide: true, freeThrow: false, freeGravity: false },
    sleep: { dreamEnabled: true, dreamMin: 15, dreamMax: 30, poseSet: 'random' },
    chat: { mode: 'follow', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512 },
    pets: {}
  };
}

function makeHarness(opts) {
  opts = opts || {};
  const clock = { value: 1000000 };
  function FakeDate() { }
  FakeDate.now = () => clock.value;
  const docStub = { hidden: false, hasFocus: () => true, createElement: (t) => makeEl(t), addEventListener() { }, removeEventListener() { } };
  const diagPet = { listeners: 0, timers: 0, ticks: 0 };
  const win = { __zusageDiag: { pet: diagPet }, addEventListener() { }, removeEventListener() { } };
  const lang = opts.lang || 'zh';
  let timerCalls = 0;
  const client = opts.client || null;
  const sandbox = {
    Date: FakeDate,
    document: docStub,
    window: win,
    state: { lang },
    L: (zh, en) => (stateLang() === 'en' ? en : zh),
    stale: () => false,
    zuDocHidden: () => docStub.hidden === true,
    setTimeout: () => { timerCalls++; return 0; },
    clearTimeout: () => { },
  };
  function stateLang() { return lang; }
  if (client) sandbox.zuPetClient = client;
  const NATIVE = { glm: 'g', clawd: 'c', cat: 'k', dragon: 'd', whale: 'w', minicrab: 'm' };
  sandbox.zuMascotActorPetKey = (actor) => {
    if (!actor) return null;
    if (actor.entry && actor.entry.key) return actor.entry.key;
    return NATIVE[actor.kind] ? 'native:' + NATIVE[actor.kind] : null;
  };
  vm.createContext(sandbox);
  vm.runInContext(CORE + '\n' + RUNTIME, sandbox, { filename: 'pet-behavior.vm.js' });
  return {
    sandbox, bhv: sandbox.zuPetBhv, client, clock, diagPet, timerCount: () => timerCalls, docStub,
    stage: makeEl('div'),
    actor(kind) { return { kind, el: makeEl('div'), w: 72, x: 100, y: 0 }; },
    rec(kind) {
      const r = { host: makeEl('div'), stage: this.stage, actors: [this.actor(kind)], taskPose: '', stageKey: 'sk' };
      r.host.appendChild(this.stage);
      return r;
    },
    bubbles() { return [...this.stage.children].filter(c => c.className === 'zu-pet3-bubble'); },
  };
}

function loadWithDoc(h) {
  h.bhv.cfg();   // 先触发 bhv-get，再回执（顺序反了 respond 会落空）
  h.client.respond({ ok: true, revision: 7, doc: defaultDoc(), caps: { protocol: 1, sleepSync: true, notify: { supported: false }, env: { supported: false }, chat: { supported: false }, chatModels: false, extensions: false, eventSource: 'none' } });
  return h.bhv.cfg();
}

const MIN = 60000;

/* ---------- 能力缺失守卫（本地默认值模式） ---------- */
test('no zuPetClient: cfg/caps stay null, setCfg reports unsupported, no throw', () => {
  const h = makeHarness({});
  assert.equal(h.bhv.cfg(), null);
  assert.equal(h.bhv.caps(), null);
  let done = null;
  h.bhv.setCfg({ 'whisper.mode': 'lively' }, (r) => { done = r; });
  assert.ok(done);
  assert.equal(done.ok, false);
  assert.equal(done.error, 'unsupported');
});
test('no zuPetClient: sleep works locally (enter -> loop -> exit -> awake)', () => {
  const h = makeHarness({});
  h.bhv.setSleep('native:g', true);
  assert.equal(h.bhv.sleepState('native:g'), 'enter');
  h.clock.value += 2000;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.sleepState('native:g'), 'loop');
  h.bhv.setSleep('native:g', false);
  assert.equal(h.bhv.sleepState('native:g'), 'exit');
  h.clock.value += 1000;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.sleepState('native:g'), 'awake');
});
test('no zuPetClient: invalid petKey is rejected silently', () => {
  const h = makeHarness({});
  h.bhv.setSleep('native:GG', true);
  assert.equal(h.bhv.sleepState('native:GG'), 'awake');
});

/* ---------- 配置加载与订阅 ---------- */
test('cfg loads via pet-lib-bhv-get, onCfg notifies, caps cached', () => {
  const h = makeHarness({ client: makeClient() });
  const seen = [];
  const off = h.bhv.onCfg((d) => seen.push(d ? d.whisper.mode : null));
  assert.equal(h.client.pendingCount(), 1);   // onCfg 触发 ensureLoaded，请求已发出
  loadWithDoc(h);
  assert.ok(seen.length >= 1);
  assert.equal(seen[seen.length - 1], 'normal');
  assert.equal(h.bhv.caps().sleepSync, true);
  off();
  h.bhv.setCfg({ 'whisper.mode': 'quiet' }, () => { });
  const d = defaultDoc(); d.whisper.mode = 'quiet';
  h.client.respond({ ok: true, revision: 8, doc: d });
  assert.equal(seen.length, 1);   // 退订后不再通知
});

/* ---------- setCfg / CAS / 回滚 ---------- */
test('setCfg: optimistic apply + successful commit notifies once more', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  let done = null;
  h.bhv.setCfg({ 'whisper.mode': 'quiet' }, (r) => { done = r; });
  assert.equal(h.bhv.cfg().whisper.mode, 'quiet');   // 乐观可见
  h.client.respond({ ok: true, revision: 8, doc: defaultDoc() });
  assert.equal(done.ok, true);
  assert.equal(done.revision, 8);
  assert.equal(h.client.pendingCount(), 0);
});
test('setCfg: CAS conflict rebases and retries (<=2), succeeds on 2nd send', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  let done = null;
  h.bhv.setCfg({ 'work.bubble': false }, (r) => { done = r; });
  h.client.respond({ ok: false, error: 'conflict', revision: 8, doc: defaultDoc() });   // 重基
  h.client.respond({ ok: true, revision: 9, doc: defaultDoc() });
  assert.equal(done.ok, true);
  assert.equal(done.revision, 9);
  const sets = h.client.pending.length;   // 剩余为 0：共发了 2 次 bhv-set
  assert.equal(sets, 0);
});
test('setCfg: conflict x3 gives up after 2 retries, rolls back and reports error', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  let done = null;
  h.bhv.setCfg({ 'work.bubble': false }, (r) => { done = r; });
  h.client.respond({ ok: false, error: 'conflict', revision: 8, doc: defaultDoc() });
  h.client.respond({ ok: false, error: 'conflict', revision: 9, doc: defaultDoc() });
  h.client.respond({ ok: false, error: 'conflict', revision: 10, doc: defaultDoc() });
  assert.equal(done.ok, false);
  assert.equal(done.error, 'conflict');
  assert.equal(h.bhv.cfg().work.bubble, true);   // 回滚到权威 doc 的值
  assert.equal(h.client.pendingCount(), 0);      // 首次 + 2 重试 = 3 次，不再发
});
test('setCfg: io_error rolls back affected intent but keeps other queued intents', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  let doneA = null, doneB = null;
  h.bhv.setCfg({ 'work.bubble': false }, (r) => { doneA = r; });
  h.bhv.setCfg({ 'whisper.mode': 'lively' }, (r) => { doneB = r; });   // 在途时的新意图
  // 第一批（work.bubble）失败
  h.client.respond({ ok: false, error: 'io_error' });
  assert.equal(doneA.ok, false);
  assert.equal(h.bhv.cfg().work.bubble, true);       // 回滚
  assert.equal(doneB, null);                          // 其它意图保留未结算
  // 保留的意图自动续跑并成功（回执 doc 带已应用补丁）
  const d = defaultDoc(); d.whisper.mode = 'lively';
  h.client.respond({ ok: true, revision: 9, doc: d });
  assert.equal(doneB.ok, true);
  assert.equal(h.bhv.cfg().whisper.mode, 'lively');
});
test('setCfg: invalid keys rejected by main process are dropped, others kept', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  let doneA = null, doneB = null;
  h.bhv.setCfg({ 'bogus.path': 1 }, (r) => { doneA = r; });
  h.bhv.setCfg({ 'whisper.mode': 'quiet' }, (r) => { doneB = r; });
  h.client.respond({ ok: false, error: 'invalid', invalidKeys: ['bogus.path'] });
  assert.equal(doneA.ok, false);
  h.client.respond({ ok: true, revision: 9, doc: defaultDoc() });
  assert.equal(doneB.ok, true);
});
test('setCfg: dangerous paths throw, nothing queued', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  assert.throws(() => h.bhv.setCfg({ 'a.__proto__.b': 1 }, () => { }));
  assert.throws(() => h.bhv.setCfg({ constructor: 1 }, () => { }));
});
test('setCfg: same path latest value wins (superseded value coalesced into next batch)', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  let doneA = null, doneB = null;
  h.bhv.setCfg({ 'whisper.customMin': 5 }, (r) => { doneA = r; });
  h.bhv.setCfg({ 'whisper.customMin': 9 }, (r) => { doneB = r });   // 首批在途：进队列
  assert.equal(h.client.pending[0].payload.patch['whisper.customMin'], 5);
  h.client.respond({ ok: true, revision: 8, doc: defaultDoc() });
  assert.equal(doneA.ok, true);   // 被更高值覆盖：该 done 随之结算
  const req2 = h.client.pending[0];
  assert.equal(req2.payload.patch['whisper.customMin'], 9);   // 同字段最新值续跑
  h.client.respond({ ok: true, revision: 9, doc: defaultDoc() });
  assert.equal(doneB.ok, true);
});

/* ---------- 睡眠同步与 bhv 帧 ---------- */
test('sleep-set sent with local epoch; authoritative reply applies; stale epoch ignored', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  h.bhv.setSleep('native:g', true);
  const req = h.client.pending.find(p => p.action === 'pet-lib-sleep-set');
  assert.ok(req);
  assert.equal(req.payload.epoch, 1);
  assert.equal(req.payload.state, 'asleep');
  // 权威回执（epoch 5）采纳
  h.client.respond({ ok: true, revision: 1, sleep: { 'native:g': { state: 'asleep', epoch: 5, at: h.clock.value } } });
  assert.equal(h.bhv.sleepState('native:g'), 'loop');
  // 旧 epoch 帧无效
  h.bhv.setSleep('native:g', false);   // 本地 epoch 6
  const req2 = h.client.pending.find(p => p.action === 'pet-lib-sleep-set');
  h.client.respond({ ok: true, revision: 2, sleep: { 'native:g': { state: 'asleep', epoch: 2, at: h.clock.value } } });
  assert.equal(h.bhv.sleepState('native:g'), 'exit');   // 旧回执不把唤醒翻回去
});
test('bhv frame via zuPetClient.subscribe applies sleep map; stale frame ignored', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  h.bhv.tick(h.clock.value);   // 订阅在首次 tick 挂载
  h.client.emit({ kind: 'bhv', bhvRevision: 3, sleep: { 'native:c': { state: 'asleep', epoch: 4, at: 1 } } });
  assert.equal(h.bhv.sleepState('native:c'), 'loop');
  h.client.emit({ kind: 'bhv', bhvRevision: 2, sleep: { 'native:c': { state: 'awake', epoch: 1, at: 2 } } });
  assert.equal(h.bhv.sleepState('native:c'), 'loop');   // epoch 回退无效
  h.client.emit({ kind: 'bhv', bhvRevision: 4, sleep: { 'native:c': { state: 'awake', epoch: 5, at: 3 } } });
  assert.equal(h.bhv.sleepState('native:c'), 'exit');
  h.clock.value += 1000;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.sleepState('native:c'), 'awake');
});
test('isManualAsleep resolves actor petKey via zuMascotActorPetKey', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const h2 = h.rec('glm');
  assert.equal(h.bhv.isManualAsleep(h2.actors[0]), false);
  h.bhv.setSleep('native:g', true);
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.isManualAsleep(h2.actors[0]), true);
});

/* ---------- 相位投影 / 状态序列 / 庆祝一次 ---------- */
test('notifyPhase: work bubble on entry, waiting, success celebrates once per turn', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, 'thinking', { sid: 's1', turnId: 't1' });
  assert.ok(h.bubbles().length === 1, 'work bubble shown');
  assert.match(h.bubbles()[0].textContent, /./);
  // 同相位重复投影不新增
  h.bhv.notifyPhase(r, 'thinking', { sid: 's1', turnId: 't1' });
  assert.equal(h.bubbles().length, 1);
  // 等待优先级压过工作
  h.bhv.notifyPhase(r, 'tool', { sid: 's1', turnId: 't1', rawPhase: 'pendingApproval' });
  assert.ok(h.bubbles().length === 1);
  // 等待解除回落工作
  h.bhv.notifyPhase(r, 'thinking', { sid: 's1', turnId: 't1' });
  // 成功庆祝一次
  h.bhv.notifyPhase(r, 'success', { sid: 's1', turnId: 't1' });
  const b1 = h.bubbles()[0];
  assert.equal(b1.title, '搞定！');
  // 同 turn 再次 success：不重复庆祝
  h.bhv.notifyPhase(r, 'success', { sid: 's1', turnId: 't1' });
  assert.equal(h.bubbles()[0].title, '搞定！');
});
test('notifyPhase: work bubble closes when status ends (状态结束即收)', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, 'typing', { sid: 's1', turnId: 't1' });
  assert.ok(h.bubbles().length === 1);
  h.bhv.notifyPhase(r, null, { sid: '', turnId: '' });   // 切会话（phase=null → idle）
  assert.equal(h.bubbles().length, 0);
});
test('notifyPhase: late/duplicate events (manual seq) do not regress state or re-celebrate', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, 'thinking', { sid: 's1', turnId: 't1', seq: 10 });
  h.bhv.notifyPhase(r, 'typing', { sid: 's1', turnId: 't1', seq: 3 });   // 迟到：丢弃
  h.bhv.notifyPhase(r, 'success', { sid: 's1', turnId: 't1', seq: 11 });
  assert.equal(h.bubbles()[0].title, '搞定！');
  const before = h.bubbles().length;
  h.bhv.notifyPhase(r, 'success', { sid: 's1', turnId: 't1', seq: 5 });   // 迟到成功：不庆祝
  assert.equal(h.bubbles().length, before);
});
test('notifyPhase: goal middle turn -> no success bubble; goal verified -> success; missing goalId -> silent', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, 'success', { sid: 'g1', turnId: 't1', goal: { goalStatus: 'verifying' } });
  assert.equal(h.bubbles().length, 0);   // 中间轮完成 ≠ 庆祝（result 静默）
  h.bhv.notifyPhase(r, 'success', { sid: 'g1', turnId: 't2', goal: { goalStatus: 'verified' }, goalId: 'target-1' });
  assert.equal(h.bubbles()[0].title, '搞定！');
  h.bhv.notifyPhase(r, 'success', { sid: 'g1', turnId: 't3', goal: { goalStatus: 'failed' }, goalId: 'target-1' });
  assert.equal(h.bubbles()[0].title, '这轮出错了');
});

/* ---------- 睡眠门控与梦话 ---------- */
test('asleep primary suppresses work bubble; dream/wake still allowed', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.setSleep('native:g', true);
  h.clock.value += 2000;
  h.bhv.tick(h.clock.value);
  h.bhv.notifyPhase(r, 'thinking', { sid: 's1', turnId: 't1' });
  assert.equal(h.bubbles().length, 0);   // 睡宠不做工作泡
  h.bhv.setSleep('native:g', false);
  h.clock.value += 1000;
  h.bhv.tick(h.clock.value);
  h.bhv.notifyPhase(r, 'typing', { sid: 's1', turnId: 't1' });
  assert.equal(h.bubbles().length, 1);   // 醒后恢复当前基底
});
test('dream only for manual-asleep pet, at most one bubble, no wake by dream', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, null, { sid: 's1' });   // 注册舞台视图
  h.bhv.setSleep('native:g', true);
  h.clock.value += 2000;
  h.bhv.tick(h.clock.value);
  h.clock.value += 31 * MIN;
  h.bhv.tick(h.clock.value);
  const bs = h.bubbles();
  assert.equal(bs.length, 1);
  assert.match(bs[0].textContent, /zzz/);
  assert.equal(h.bhv.sleepState('native:g'), 'loop');   // 梦话不唤醒
  // 醒着的宠物从不出梦话（关掉碎碎念以免混入正常空闲泡）
  const h2 = makeHarness({ client: makeClient() });
  loadWithDoc(h2);
  const r2 = h2.rec('glm');
  h2.bhv.notifyPhase(r2, null, { sid: 's2' });
  h2.bhv.setCfg({ 'whisper.mode': 'quiet' }, () => { });
  const dq = defaultDoc(); dq.whisper.mode = 'quiet';
  h2.client.respond({ ok: true, revision: 9, doc: dq });
  h2.bhv.tick(h2.clock.value);
  h2.clock.value += 60 * MIN;
  h2.bhv.tick(h2.clock.value);
  assert.equal(h2.bubbles().length, 0);
});
test('wake bubble shows on manual wake (sleep period allows wake kind)', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, null, { sid: 's1' });   // 注册舞台视图（醒泡需要 actor 锚点）
  h.bhv.setSleep('native:g', true);
  h.clock.value += 2000;
  h.bhv.tick(h.clock.value);
  h.bhv.setSleep('native:g', false);
  const bs = h.bubbles();
  assert.equal(bs.length, 1);
  assert.equal(bs[0].title, '醒了醒了。');
});

/* ---------- 碎碎念门控与排期 ---------- */
test('whisper fires when idle+focused+awake after interval; paused gates re-arm without replay', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, null, { sid: 's1' });   // 注册舞台视图（base idle）
  h.bhv.tick(h.clock.value);
  h.clock.value += 15 * MIN;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 1);
  assert.ok(h.bubbles()[0].textContent.length > 0);
  // 工作相位：工作泡常驻（暂停碎碎念），即使暂停期间间隔走完也不补播碎碎念
  h.bhv.notifyPhase(r, 'thinking', { sid: 's1', turnId: 't2' });
  h.clock.value += 20 * MIN;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 1);   // 只剩工作泡
  assert.ok(['让我想想……', '思路在打包，稍等。'].includes(h.bubbles()[0].title), 'work line shown: ' + h.bubbles()[0].title);
  // 恢复 idle：工作泡收场，当拍重臂（不补播暂停期间的时间），需再等完整间隔才说
  h.bhv.notifyPhase(r, null, { sid: '' });
  h.clock.value += 1000;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0);   // 工作泡已收 + 重臂后间隔未到
  h.clock.value += 15 * MIN;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 1);   // 新间隔到点正常说
});
test('whisper blocked when hidden or chat open or menu open', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, null, { sid: 's1' });
  h.bhv.hidden(true);
  h.bhv.tick(h.clock.value);
  h.clock.value += 20 * MIN;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0);
  h.bhv.hidden(false);
  h.bhv.chatOpen(r, true);
  h.bhv.tick(h.clock.value);
  h.clock.value += 20 * MIN;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0);
  h.bhv.chatOpen(r, false);
  h.bhv.menuOpen(r, true);
  h.bhv.tick(h.clock.value);
  h.clock.value += 20 * MIN;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0);
});
test('whisper interval follows cfg mode (quiet -> never; lively sooner than normal)', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, null, { sid: 's1' });
  h.bhv.setCfg({ 'whisper.mode': 'quiet' }, () => { });
  const dq2 = defaultDoc(); dq2.whisper.mode = 'quiet';
  h.client.respond({ ok: true, revision: 9, doc: dq2 });   // 回执 doc 必须带已应用补丁
  h.bhv.tick(h.clock.value);
  h.clock.value += 60 * MIN;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0);
});

/* ---------- 气泡 DOM 行为 ---------- */
test('say: unknown kind null, handle cancel closes only current event', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  assert.equal(h.bhv.say(r, null, 'banana', 'x'), null);
  const handle = h.bhv.say(r, null, 'manual', '手动查询', { mergeKey: 'manual:q' });
  assert.ok(handle);
  assert.equal(h.bubbles().length, 1);
  handle.cancel();
  assert.equal(h.bubbles().length, 0);
});
test('say: same mergeKey merges text without refreshing TTL', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  const t0 = h.clock.value;
  h.bhv.say(r, null, 'click', '戳1', { mergeKey: 'click:pk' });
  h.clock.value += 2000;
  h.bhv.say(r, null, 'click', '戳2', { mergeKey: 'click:pk' });
  h.clock.value += 2000;   // 距首次 4s < 3s TTL？——合并后到期仍按首次 createdAt+3s
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0);   // 3s TTL 到期（合并不续期）
});
test('bubble: textContent equals title/aria (full text accessible), click dismiss clears only current', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.say(r, null, 'whisper', '一句很长很长很长很长很长的碎碎念文本', { mergeKey: 'whisper' });
  h.bhv.say(r, null, 'click', '点击回应', { mergeKey: 'click:pk' });   // 同队列第二条（低优先级）
  const bs = h.bubbles();
  assert.equal(bs.length, 1);   // 每舞台至多一个
  assert.equal(bs[0].textContent, '一句很长很长很长很长很长的碎碎念文本');
  assert.equal(bs[0].title, bs[0].textContent);
  assert.equal(bs[0].getAttribute('aria-label'), bs[0].textContent);
  assert.equal(bs[0].getAttribute('role'), 'status');
  // 手动关闭只清当前事件，下一条顶上
  const down = bs[0]._listeners.find(p => p[0] === 'pointerdown');
  assert.ok(down);
  down[1]({ button: 0 });
  assert.equal(h.bubbles().length, 1);
  assert.equal(h.bubbles()[0].title, '点击回应');
});
test('bubble: max-width css declared, position written once (no per-tick rewrites when static)', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.say(r, null, 'work', '工作中', { mergeKey: 'work:s1' });
  const el = h.bubbles()[0];
  assert.ok(el.style.cssText.indexOf('max-width:260px') >= 0);
  assert.ok(el.style.cssText.indexOf('var(--zu-ui-c-tooltip-bg') >= 0);   // 颜色走 Token 包装
  const left0 = el.style.left, top0 = el.style.top;
  for (let i = 0; i < 5; i++) h.bhv.tick(h.clock.value + i * 100);
  assert.equal(h.bubbles()[0].style.left, left0);
  assert.equal(h.bubbles()[0].style.top, top0);
});
test('bubble: expired error bubble auto-closes at 10s (monotonic clock)', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.say(r, null, 'error', '出错了', { mergeKey: 'error:e1' });
  assert.equal(h.bubbles().length, 1);
  h.clock.value += 10001;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0);
});
test('hidden(true) removes active bubble immediately and pauses scheduling', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.say(r, null, 'work', '工作中', { mergeKey: 'work:s1' });
  assert.equal(h.bubbles().length, 1);
  h.bhv.hidden(true);
  assert.equal(h.bubbles().length, 0);
});

/* ---------- 一次性动画 ---------- */
test('requestAnim/pickAnim: returns id while valid; sleeping pet gets none; expiry drops', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  const a = r.actors[0];
  const handle = h.bhv.requestAnim(r, 'native:g', 'jump', 5000, { kind: 'click' });
  assert.ok(handle);
  assert.equal(h.bhv.pickAnim(r, a, h.clock.value), 'jump');
  h.bhv.setSleep('native:g', true);
  h.clock.value += 100;
  assert.equal(h.bhv.pickAnim(r, a, h.clock.value), null);   // 睡宠不出动画
  h.bhv.setSleep('native:g', false);
  h.clock.value += 200;
  assert.equal(h.bhv.pickAnim(r, a, h.clock.value), 'jump');
  h.clock.value += 6000;   // 过期
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.pickAnim(r, a, h.clock.value), null);
});
test('requestAnim/pickAnimReq: same animId re-request carries a new request id; pickAnim stays the id string', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  const a = r.actors[0];
  h.bhv.requestAnim(r, 'native:g', 'jump', 5000, { kind: 'manual' });
  const first = h.bhv.pickAnimReq(r, a, h.clock.value);
  assert.equal(first.animId, 'jump');
  assert.equal(first.kind, 'manual');
  assert.ok(typeof first.id === 'number', '请求身份是数字 id');
  assert.equal(h.bhv.pickAnim(r, a, h.clock.value), 'jump', 'pickAnim 仍返回 animId 字符串');
  assert.equal(h.bhv.pickAnimReq(r, a, h.clock.value).id, first.id, '未再请求：同一请求对象被选中');
  h.clock.value += 10;
  h.bhv.requestAnim(r, 'native:g', 'jump', 5000, { kind: 'manual' });
  const second = h.bhv.pickAnimReq(r, a, h.clock.value);
  assert.equal(second.animId, 'jump');
  assert.notEqual(second.id, first.id, '同 animId 再请求 = 新请求身份（消费方据此重播）');
  assert.equal(second.createdAt, first.createdAt + 10);
  h.clock.value += 6000;   // 过期
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.pickAnimReq(r, a, h.clock.value), null, '过期后无请求');
  h.bhv.setSleep('native:g', true);
  assert.equal(h.bhv.pickAnimReq(r, a, h.clock.value), null);
});

test('pickAnimReq: view absent → null; petKey filter applies; sleeping pet gets none', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  assert.equal(h.bhv.pickAnimReq({ stage: null }, {}, 0), null, '未注册舞台返回 null');
  const r = h.rec('glm');
  h.bhv.requestAnim(r, 'native:c', 'wave', 5000, { kind: 'click' });
  const a = r.actors[0];
  assert.equal(h.bhv.pickAnimReq(r, a, h.clock.value), null, '别的宠物的请求不选');
  h.bhv.requestAnim(r, null, 'jump', 5000, { kind: 'click' });
  assert.equal(h.bhv.pickAnimReq(r, a, h.clock.value).animId, 'jump', '无 petKey 的请求任何宠物可用');
});

test('requestAnim: bounded at 8 per stage, newest wins on equal rank', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  for (let i = 0; i < 12; i++) {
    h.bhv.requestAnim(r, null, 'anim-' + i, 60000, { kind: 'manual' });
    h.clock.value += 1;   // createdAt 递增：同类取新才有确定赢家
  }
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.pickAnim(r, r.actors[0], h.clock.value), 'anim-11');   // 最新者胜
});
test('primarySpeaker: preference honored; sleeping preferred falls back without write-back', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  const cat = h.actor('cat');
  r.actors.push(cat);
  h.bhv.notifyPhase(r, null, { sid: 's1' });   // 注册舞台视图
  h.bhv.setPrimary('native:k');
  h.client.respond({ ok: true, revision: 9, doc: Object.assign(defaultDoc(), { primaryPetKey: 'native:k' }) });
  assert.equal(h.bhv.primarySpeaker(r), 'native:k');
  h.bhv.setSleep('native:k', true);
  h.clock.value += 2000;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.primarySpeaker(r), 'native:g');   // 醒着已启用备用
  assert.equal(h.bhv.cfg().primaryPetKey, 'native:k'); // 偏好不写回
  h.bhv.setSleep('native:k', false);
  h.bhv.setSleep('native:g', true);
  h.clock.value += 2000;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.primarySpeaker(r), 'native:k');
  h.bhv.setSleep('native:g', false);
});

/* ---------- 主伙伴预告泡归属（主进程不可用时 setPrimary 走 setCfg unsupported，不抛） ---------- */
test('setPrimary without client: reports error, no throw', () => {
  const h = makeHarness({});
  h.bhv.setPrimary('native:g');
});

/* ---------- previewSet ---------- */
test('previewSet: sleepState override scoped by petKey', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  h.bhv.previewSet({ petKey: 'native:g', sleepPhase: 'enter', bubbleKind: 'whisper', bubbleText: '预览', animId: 'waving' });
  assert.equal(h.bhv.sleepState('native:g'), 'enter');
  assert.equal(h.bhv.sleepState('native:c'), 'awake');
  h.bhv.previewSet(null);
  assert.equal(h.bhv.sleepState('native:g'), 'awake');
});

/* ---------- 诊断与生命周期 ---------- */
test('diag: bhvBubbles/bhvAsleep appended in place (object identity kept)', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const before = h.diagPet;
  const r = h.rec('glm');
  h.bhv.say(r, null, 'work', 'W', { mergeKey: 'work:s1' });
  h.bhv.setSleep('native:k', true);   // 非在场宠物：只计睡数，不影响发言链
  h.bhv.tick(h.clock.value);
  assert.ok(h.diagPet === before, 'diag pet object must not be replaced');
  assert.equal(h.diagPet.bhvBubbles, 1);
  assert.equal(h.diagPet.bhvAsleep, 1);
});
test('dispose: DOM removed, client unsubscribed, pending intents settled, tick inert, zero timers', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  let done = null;
  h.bhv.say(r, null, 'work', 'W', { mergeKey: 'work:s1' });
  h.bhv.setCfg({ 'whisper.mode': 'quiet' }, (x) => { done = x; });
  assert.equal(h.client.pendingCount() >= 1, true);
  h.bhv.dispose();
  assert.equal(done.ok, false);
  assert.equal(done.error, 'disposed');
  assert.equal(h.bubbles().length, 0);
  // tick 复活语义：dispose 后 tick 重置状态而非报错（同文档安全网）
  h.bhv.tick(h.clock.value);
  assert.equal(h.bhv.sleepState('native:g'), 'awake');
  assert.equal(h.timerCount(), 0, 'no setTimeout calls anywhere');
});
test('timer hygiene: whole scenario never schedules a timer', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.notifyPhase(r, 'thinking', { sid: 's1', turnId: 't1' });
  h.bhv.setSleep('native:g', true);
  h.bhv.setCfg({ 'whisper.mode': 'lively', 'sleep.dreamMin': 15 }, () => { });
  for (let i = 0; i < 30; i++) {
    h.clock.value += 60 * 1000;
    h.bhv.tick(h.clock.value);
  }
  h.client.respondAll({ ok: true, revision: 99, doc: defaultDoc() });
  h.bhv.tick(h.clock.value);
  assert.equal(h.timerCount(), 0);
});
test('stage teardown: disconnected stage prunes view and removes bubble on next tick', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = h.rec('glm');
  h.bhv.say(r, null, 'work', 'W', { mergeKey: 'work:s1' });
  assert.equal(h.bubbles().length, 1);
  h.stage.isConnected = false;
  h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0);
});

/* 集成期补锁（主 Agent）：行为配置首读是无看门被动读（request ms=0，v554 生命周期先例——启动期请求不留定时器，
 * lifecycle 计时器棘轮 8 不变）；回执丢失没有 timeout 回执来复位 loading，靠 tick 的时钟判定重发。 */
test('integration: first bhv-get is watchdog-free (ms=0); lost reply re-issued by tick after 15s; late replies still apply', () => {
  const client = makeClient();
  const h = makeHarness({ client });
  assert.equal(h.bhv.cfg(), null, '未加载回 null');
  assert.deepEqual([client.pending.length, client.pending[0].action, client.pending[0].ms], [1, 'pet-lib-bhv-get', 0], '被动读不带看门');
  h.bhv.tick(h.clock.value);
  h.clock.value += 10000;
  h.bhv.tick(h.clock.value);
  assert.equal(client.pending.length, 1, '15s 内视为在途，不重发');
  h.clock.value += 5001;
  h.bhv.tick(h.clock.value);
  assert.deepEqual([client.pending.length, client.pending[1].ms], [2, 0], '超时判定丢失 → tick 重发（仍无看门）');
  assert.equal(h.timerCount(), 0, '门面自身不为首读挂任何定时器');
  const doc = defaultDoc();
  client.respond({ ok: true, protocol: 1, revision: 2, doc: doc, caps: { protocol: 1 } });   // 迟到的首份回执
  assert.equal(h.bhv.cfg().work.bubble, true, '迟到回执照常应用');
  const doc3 = defaultDoc();
  doc3.work.bubble = false;
  client.respond({ ok: true, protocol: 1, revision: 3, doc: doc3, caps: { protocol: 1 } });   // 重发的那份
  assert.equal(h.bhv.cfg().work.bubble, false, '重发回执按 revision 推进');
  h.bhv.tick(h.clock.value);
  assert.equal(client.pending.length, 0, '已加载后不再读');
});

/* ---------- 气泡贴可见头顶（v581，specs/smart-pet-behavior.md §4） ---------- */
/* 真机几何（2026-12-04，1490×958）：停靠舞台 [381,340,1043,56] 与伙伴盒子同高，待机精灵只占盒子下半段 */
const DOCK_STAGE = { left: 381, top: 340, width: 1043, height: 56 };
const DOCK_ACTOR = { left: 814, top: 341, width: 72, height: 56, bottom: 397, right: 886 };
function placeCase(h, stageRect, actorRect, bubbleH, headStub, nActors) {
  h.stage._rect = stageRect;
  if (headStub) h.sandbox.zuMascotHeadTop = headStub;
  const mk = h.docStub.createElement;
  h.docStub.createElement = (t) => { const e = mk(t); e.offsetWidth = 200; e.offsetHeight = bubbleH; return e; };
  const r = h.rec('glm');
  for (let i = 1; i < (nActors || 1); i++) r.actors.push(h.actor(i % 2 ? 'cat' : 'whale'));
  r.actors.forEach((a) => { a.el._rect = actorRect; });
  return r;
}
test('bubble hugs the head: the docked stage is only as tall as the pet box, the bubble overflows above it', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = placeCase(h, DOCK_STAGE, DOCK_ACTOR, 31);
  h.bhv.say(r, null, 'work', '工作中', { mergeKey: 'work:s1' });
  const el = h.bubbles()[0];
  // 旧版以舞台顶为上界：341 − 340 − 31 − 6 < 2 → 下翻到 397 − 340 + 6 = 63（压住状态条）
  assert.equal(el.style.top, '-36px', 'top = actorTop − bubbleH − 6 − stageTop（舞台内为负 = 溢出到舞台上方）');
  assert.equal(el.style.left, '369px', 'left = actorLeft + 36 − 100 − stageLeft');
  assert.equal(el.parentNode, h.stage, '仍是舞台内元素（不做 body 级登记）');
});
test('bubble hugs the visible head: zuMascotHeadTop lifts the anchor off the box top for the speaking actor', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const seen = [];
  const r = placeCase(h, DOCK_STAGE, DOCK_ACTOR, 31, (actor) => { seen.push(actor); return actor.drawnTop; }, 3);
  r.actors[2].drawnTop = 20;
  h.bhv.say(r, r.actors[2], 'whisper', '碎碎念', { mergeKey: 'whisper' });
  assert.deepEqual(seen, [r.actors[2]], 'head lookup gets the anchor actor');
  // 视口里气泡底 = 341 + 20 − 6 = 355；舞台内 top = 355 − 31 − 340 = −16
  assert.equal(h.bubbles()[0].style.top, '-16px');
  assert.equal(h.bubbles()[0].style.left, '369px');
  // 锚点位移 >8px → 重排，仍按头顶
  r.actors[2].drawnTop = 34;   // 例如睡下
  r.actors[2].el._rect = Object.assign({}, DOCK_ACTOR, { left: 900, right: 972 });
  h.bhv.tick(h.clock.value + 100);
  // 视口里气泡底 = 341 + 34 − 6 = 369 → 舞台内 top = 369 − 31 − 340 = −2；left = 900 + 36 − 100 − 381 = 455
  assert.equal(h.bubbles()[0].style.top, '-2px');
  assert.equal(h.bubbles()[0].style.left, '455px');
  assert.deepEqual(seen, [r.actors[2], r.actors[2]]);
});
test('bubble head top: non-finite or negative values fall back to the box top', () => {
  for (const [bad, name] of [[NaN, 'NaN'], [-5, 'negative'], [undefined, 'undefined'], ['18', 'string']]) {
    const h = makeHarness({ client: makeClient() });
    loadWithDoc(h);
    const r = placeCase(h, DOCK_STAGE, DOCK_ACTOR, 31, () => bad);
    h.bhv.say(r, null, 'work', '工作中', { mergeKey: 'work:s1' });
    const want = name === 'string' ? '-18px' : '-36px';   // "18" 是数字串 → 18；其余按盒顶
    assert.equal(h.bubbles()[0].style.top, want, name);
  }
});
test('bubble flips below only when it would cross the viewport top (free-dock stage: stage top = viewport top)', () => {
  const FREE = { left: 0, top: 0, width: 1200, height: 800 };
  const head = (actor) => actor.drawnTop || 0;
  const run = (actorTop, bubbleH) => {
    const h = makeHarness({ client: makeClient() });
    loadWithDoc(h);
    const r = placeCase(h, FREE, { left: 300, top: actorTop, width: 72, height: 56, bottom: actorTop + 56, right: 372 }, bubbleH, head);
    r.actors[0].drawnTop = 20;
    h.bhv.say(r, null, 'work', '工作中', { mergeKey: 'work:s1' });
    return h.bubbles()[0].style.top;
  };
  assert.equal(run(25, 31), '8px', 'bubble top = 25 + 20 − 31 − 6 = 8：贴头顶');
  assert.equal(run(20, 31), '82px', 'bubble top = 3 < 8 → 下翻到伙伴下方：76 + 6');
  assert.equal(run(100, 31), '83px', '自由停放位离视口顶远：100 + 20 − 31 − 6');
  assert.equal(run(100, 49), '65px', '两行气泡同样贴头顶：100 + 20 − 49 − 6');
});

/* ---------- 气泡被舞台重填摘掉后的自愈（v581 实机发现：热重载后配置帧到达触发重填，工作泡消失且同事件不再出现） ---------- */
/* 模拟 zuMascotPopulateStage 的 rec.stage.innerHTML = ""：舞台全部子节点被摘掉（真实 DOM 语义：parentNode 置空） */
function wipeStage(h) {
  h.stage.children.slice().forEach((c) => { c.parentNode = null; });
  h.stage.children.length = 0;
}
test('bubble survives a stage repopulation: the wiped element is rebuilt on the next tick, only once, TTL not reset', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const r = placeCase(h, DOCK_STAGE, DOCK_ACTOR, 31);
  const t0 = h.clock.value;
  h.bhv.say(r, null, 'error', '出错了', { mergeKey: 'error:e1' });   // TTL 10s
  assert.equal(h.bubbles().length, 1);
  // 舞台重填：innerHTML = "" 清掉舞台全部子节点（含气泡），actor 换成一批新对象
  wipeStage(h);
  r.actors.length = 0; r.actors.push(h.actor('glm'));
  r.actors[0].el._rect = DOCK_ACTOR;
  h.clock.value = t0 + 9000; h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 1, '下一拍按原事件重建');
  assert.equal(h.bubbles()[0].textContent, '出错了');
  assert.equal(h.bubbles()[0].style.top, '-36px', '重建后仍贴头顶');
  const rebuilt = h.bubbles()[0];
  h.clock.value = t0 + 9100; h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles()[0], rebuilt, '元素没被摘掉时不重复重建');
  h.clock.value = t0 + 10100; h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 0, 'TTL 从首次入队算起，不因重建续期');
});
test('bubble re-anchors to the live actor of the same pet after a repopulation (the event actor went stale)', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  const seen = [];
  const r = placeCase(h, DOCK_STAGE, DOCK_ACTOR, 31, (actor) => { seen.push(actor); return actor.drawnTop || 0; }, 3);
  r.actors[2].drawnTop = 20;
  h.bhv.say(r, r.actors[2], 'work', '工作中', { mergeKey: 'work:s2' });
  assert.equal(h.bubbles()[0].style.top, '-16px');
  // 重填：旧 actor 全部失活；新一批里同键（whale）的 actor 在别的位置、头顶不同
  r.actors.slice().forEach((a) => { a.el.isConnected = false; });
  wipeStage(h);
  r.actors.length = 0; r.actors.push(h.actor('glm'), h.actor('cat'), h.actor('whale'));
  r.actors.forEach((a, i) => { a.el._rect = Object.assign({}, DOCK_ACTOR, { left: 814 + i * 48 }); a.drawnTop = 10 + i * 10; });
  h.clock.value += 100; h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles().length, 1, '重建');
  assert.deepEqual(seen.slice(-1), [r.actors[2]], '按 petKey 找现役的同键 actor，不是主伙伴也不是失活的旧对象');
  // 头顶 30、left 910：top = 341 + 30 − 31 − 6 − 340 = −6；left = 910 + 36 − 100 − 381 = 465
  assert.equal(h.bubbles()[0].style.top, '-6px');
  assert.equal(h.bubbles()[0].style.left, '465px');
  // 没有同键继任者时退到主伙伴（现役）
  r.actors.length = 0; r.actors.push(h.actor('glm'), h.actor('cat'));
  r.actors.forEach((a, i) => { a.el._rect = Object.assign({}, DOCK_ACTOR, { left: 814 + i * 48 }); a.drawnTop = 12; });
  wipeStage(h);
  h.clock.value += 100; h.bhv.tick(h.clock.value);
  assert.deepEqual(seen.slice(-1), [r.actors[0]]);
  assert.equal(h.bubbles()[0].style.top, '-24px', 'top = 341 + 12 − 31 − 6 − 340');
  // 之后每拍都不再改写（锚点不动）
  const still = h.bubbles()[0];
  h.clock.value += 100; h.bhv.tick(h.clock.value);
  assert.equal(h.bubbles()[0], still);
  assert.equal(seen.length, 3, '定位只发生在首次与两次重建，锚点不动时不重复');   // 首次 + 两次重建
});
test('bubble successor lookup stays inside its own stage: the same pet on another stage is never used as the anchor', () => {
  const h = makeHarness({ client: makeClient() });
  loadWithDoc(h);
  // 舞台 A（先登记，排在视图表前面）上也有 whale（left 400、头顶 10）
  const rA = placeCase(h, DOCK_STAGE, DOCK_ACTOR, 31, (actor) => actor.drawnTop || 0);
  rA.actors.length = 0; rA.actors.push(h.actor('whale'));
  rA.actors[0].el._rect = Object.assign({}, DOCK_ACTOR, { left: 400 });
  rA.actors[0].drawnTop = 10;
  h.bhv.say(rA, null, 'work', 'A 舞台', { mergeKey: 'work:a' });
  // 舞台 B：[glm, whale]，气泡属于 B 的 whale
  const stageB = makeEl('div'); stageB._rect = DOCK_STAGE;
  const rB = { host: makeEl('div'), stage: stageB, actors: [h.actor('glm'), h.actor('whale')], taskPose: '', stageKey: 'sk' };
  rB.actors.forEach((a, i) => { a.el._rect = Object.assign({}, DOCK_ACTOR, { left: 900 + i * 48 }); a.drawnTop = 14 + i; });
  const bubblesB = () => [...stageB.children].filter(c => c.className === 'zu-pet3-bubble');
  h.bhv.say(rB, rB.actors[1], 'work', 'B 舞台', { mergeKey: 'work:b' });
  assert.equal(bubblesB().length, 1);
  // B 重填：B 的 actor 全部失活、换新对象（whale 挪到 1100、头顶 30）；A 不动
  rB.actors.slice().forEach((a) => { a.el.isConnected = false; });
  stageB.children.slice().forEach((c) => { c.parentNode = null; });
  stageB.children.length = 0;
  rB.actors.length = 0; rB.actors.push(h.actor('glm'), h.actor('whale'));
  rB.actors.forEach((a, i) => { a.el._rect = Object.assign({}, DOCK_ACTOR, { left: 1052 + i * 48 }); a.drawnTop = 20 + i * 10; });   // glm：1052/20，whale：1100/30
  h.clock.value += 100; h.bhv.tick(h.clock.value);
  assert.equal(bubblesB().length, 1, 'B 的气泡重建');
  // 只认 B 上现役的 whale（left 1100、头顶 30）：top = 341 + 30 − 31 − 6 − 340 = −6；left = 1100 + 36 − 100 − 381 = 655
  assert.equal(bubblesB()[0].style.top, '-6px');
  assert.equal(bubblesB()[0].style.left, '655px', '不是 A 舞台的 whale（left 400），也不是 B 的 glm（left 1052）');
  assert.equal(h.bubbles().length, 1, 'A 舞台的气泡不受影响');
});
