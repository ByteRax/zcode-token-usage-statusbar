'use strict';
/* 主进程通知服务回归（smart-pet-quota-notify.md（git 历史） §4，interfaces §2/§3/§8，G06/R01/R02）：
 * 前台/失焦/全隐藏、普通回复/Goal 终态/等待/失败/额度耗尽、无 ID/重复（24h 内一次）、
 * 权限与依赖缺失降级、睡眠/全下场抑制、点击只唤窗、聚焦零查询、节流 ≥2s、去重表有界、
 * dispose 零残留、键集精确白名单。分片自包含，经 pet_load 单片加载。零联网、零真实库。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');

const svc = loadPetLibrary({ slices: ['11-notify-service.cjs'] });

const T = 1700000000000;

function turnRow(rowid, sid, turn, status, extra) {
  return Object.assign({
    rowid, session_id: sid, turn_id: turn, user_message_id: 'msg_' + rowid, status,
    started_at: T - 5000, first_token_at: T - 4000, completed_at: T - 1000,
    cancelled_by_user: 0, error_type: null,
  }, extra || {});
}
function goalRow(sid, status, ts) { return { session_id: sid, status, time_updated: ts }; }

function makeCtx(over) {
  over = over || {};
  const st = { toasts: [], shown: 0, queries: [], replies: [], frames: [], focusCalls: 0, click: null };
  function Notification(opts) { this.opts = opts; st.toasts.push(this); }
  Notification.isSupported = () => over.notifSupported !== false;
  Notification.prototype.show = function () {
    if (over.showThrows) throw new Error('show failed');
    st.shown++;
  };
  Notification.prototype.on = function (ev, fn) { if (ev === 'click') st.click = fn; };
  let clock = over.now === undefined ? T : over.now;
  const ctx = {
    deps: {
      windowActivity: over.windowActivity === undefined ? (() => 'hidden') : over.windowActivity,
      Notification: over.noNotification ? undefined : Notification,
      runPython: (args, timeoutMs) => {
        st.queries.push({ args, timeoutMs, at: clock });
        const r = over.queryError ? Promise.reject(new Error('spawn fail'))
          : Promise.resolve(over.queryResult === undefined ? JSON.stringify(over.query || { turns: [], goals: [] }) : over.queryResult);
        return r;
      },
      zusagePy: '/p/zusage.py',
      dbFile: () => '/db/db.sqlite',
      quotaView: over.quotaView === undefined ? (() => null) : over.quotaView,
      focusTrustedWindow: () => { st.focusCalls++; },
      lang: () => over.lang || 'zh',
      now: () => clock,
      enabledPetKeys: over.enabledPetKeys,
    },
    bhvStore: over.bhvStore === null ? undefined : {
      get: () => ({ revision: 1, doc: { notification: over.notif || {} }, sleep: over.sleep || {} }),
    },
    push: (wc, msg) => { st.frames.push(msg); return Promise.resolve(true); },
    log: () => { },
  };
  return {
    ctx, st,
    setNow: (t) => { clock = t; },
    req: (action, extra) => Object.assign({ action, requestId: 'rq1' }, extra || {}),
    call: (instance, action, extra) => new Promise((resolve) => {
      instance.handle(action, Object.assign({ action, requestId: 'rq1' }, extra || {}), { id: 1 }, resolve);
    }),
  };
}

test('svc: 键集精确白名单与未知动作', async () => {
  const h = makeCtx({});
  const inst = svc.petNotifyCreate(h.ctx);
  assert.deepEqual(svc.PET_NOTIFY_REQ_KEYS['pet-lib-notify-status'], ['action', 'requestId']);
  assert.deepEqual(svc.PET_NOTIFY_REQ_KEYS['pet-lib-notify-test'], ['action', 'requestId', 'category']);
  assert.deepEqual(svc.PET_NOTIFY_REQ_KEYS['pet-lib-notify-report'], ['action', 'requestId', 'sessionId', 'turnId', 'state']);
  assert.deepEqual(svc.PET_NOTIFY_ACTIONS.sort(), ['pet-lib-notify-report', 'pet-lib-notify-status', 'pet-lib-notify-test'].sort());
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-test', { category: 'goal', junk: 1 }), { ok: false, error: 'invalid' });
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-unknown'), { ok: false, kind: 'unsupported', error: 'unsupported' });
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-test', { category: 'bogus' }), { ok: false, error: 'invalid' });
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-report', { sessionId: 's', turnId: 't', state: 'weird' }), { ok: false, error: 'invalid' });
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-report', { sessionId: '', turnId: 't', state: 'open' }), { ok: false, error: 'invalid' });
});

test('svc: status 能力与权限（deps 齐 → db-observer；缺 Notification/windowActivity → restart-required）', async () => {
  const h = makeCtx({ notif: { enabled: true } });
  const inst = svc.petNotifyCreate(h.ctx);
  const s = await h.call(inst, 'pet-lib-notify-status');
  assert.equal(s.ok, true);
  assert.equal(s.protocol, 1);
  assert.equal(s.supported, true);
  assert.equal(s.permission, 'granted');
  assert.deepEqual(s.source, { turn: false, goal: true, waiting: true });
  assert.equal(s.eventSource, 'db-observer');
  assert.equal(s.store, true);

  const h2 = makeCtx({ noNotification: true, windowActivity: undefined });
  h2.ctx.deps.windowActivity = undefined;
  const inst2 = svc.petNotifyCreate(h2.ctx);
  const s2 = await h2.call(inst2, 'pet-lib-notify-status');
  assert.equal(s2.supported, false);
  assert.equal(s2.reason, 'restart-required');
  assert.equal(s2.permission, 'unsupported');
  assert.equal(s2.eventSource, 'none');
  assert.deepEqual(inst2.caps(), { supported: false, reason: 'restart-required', permission: 'unsupported', eventSource: 'none', store: true });

  const h3 = makeCtx({ bhvStore: null });   // G store 缺席 → 默认开关 + store:false
  const inst3 = svc.petNotifyCreate(h3.ctx);
  const s3 = await h3.call(inst3, 'pet-lib-notify-status');
  assert.equal(s3.store, false);
  assert.deepEqual(s3.source, { turn: false, goal: true, waiting: true });
});

test('svc: 测试通知显式点击直发；show 抛错如实；不支持 → unsupported', async () => {
  const h = makeCtx({});
  const inst = svc.petNotifyCreate(h.ctx);
  const r = await h.call(inst, 'pet-lib-notify-test', { category: 'goal' });
  assert.deepEqual(r, { ok: true, protocol: 1, shown: true, supported: true });
  assert.equal(h.st.toasts.length, 1);
  assert.equal(h.st.toasts[0].opts.title, 'Goal 已完成');
  assert.equal(h.st.frames.length, 0, '测试通知不广播 notify 帧');
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-test', { category: 'completion' }), { ok: false, error: 'invalid' }, '测试类别白名单不含 completion（interfaces §2）');

  const h2 = makeCtx({ showThrows: true });
  const r2 = await h2.call(svc.petNotifyCreate(h2.ctx), 'pet-lib-notify-test', { category: 'waiting' });
  assert.equal(r2.shown, false);
  assert.equal(r2.reason, 'show-failed');

  const h3 = makeCtx({ noNotification: true });
  const r3 = await h3.call(svc.petNotifyCreate(h3.ctx), 'pet-lib-notify-test', { category: 'goal' });
  assert.deepEqual(r3, { ok: false, error: 'unsupported' });
});

test('svc: 总开关默认 off → onDbEvent 零查询零工作', async () => {
  const h = makeCtx({});   // notif 无 enabled → 默认 false
  const inst = svc.petNotifyCreate(h.ctx);
  inst.onDbEvent();
  assert.deepEqual(h.st.queries, []);
  assert.deepEqual(h.st.frames, []);
});

test('svc: 失焦（hidden/visible）才查询并通知；普通 completion 默认关、开启后通知', async () => {
  const h = makeCtx({
    notif: { enabled: true },
    query: { turns: [turnRow(1, 's1', 't1', 'completed')], goals: [] },
  });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 0, 'completion 默认关');
  assert.equal(h.st.queries.length, 1, '水位照常推进（查询发生）');
  assert.ok(h.st.queries[0].args.join(' ').includes('--since-turn-rowid 0'));

  const h2 = makeCtx({ notif: { enabled: true, completion: true }, query: { turns: [turnRow(2, 's1', 't2', 'completed')], goals: [] } });
  const inst2 = svc.petNotifyCreate(h2.ctx);
  await inst2.onDbEvent();
  assert.equal(h2.st.toasts.length, 1);
  assert.equal(h2.st.toasts[0].opts.title, '回复已完成');
  assert.ok(h2.st.toasts[0].opts.body.length > 0);
  assert.equal(h2.st.frames[0].kind, 'notify');
  assert.equal(h2.st.frames[0].event.type, 'shown');
  assert.equal(h2.st.frames[0].event.category, 'completion');
});

test('svc: error/cancelled 轮；重复事件 24h 内一次；无 ID 不通知', async () => {
  const h = makeCtx({
    notif: { enabled: true, error: true },
    query: {
      turns: [
        turnRow(1, 's1', 't1', 'error', { error_type: 'boom' }),
        turnRow(2, 's2', 't2', 'cancelled', { cancelled_by_user: 1 }),
        turnRow(3, null, 't3', 'error'),
        turnRow(4, 's3', null, 'error'),
      ], goals: [],
    },
  });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1, '只有带身份的 error 轮通知');
  assert.equal(h.st.toasts[0].opts.title, '这一轮出错了');
  assert.ok(!h.st.toasts[0].opts.body.includes('boom'), '文案不含 error 详情');
  // 重复帧（同一轮还在 since 窗口内重放）不重发
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1);
  assert.equal(h.st.frames.filter((f) => f.event.type === 'shown').length, 1);
});

test('svc: R01 goal 中间轮——活跃 goal 会话的 completed 不发 completion', async () => {
  const h = makeCtx({
    notif: { enabled: true, completion: true },
    query: {
      turns: [turnRow(1, 's1', 't1', 'completed'), turnRow(2, 's2', 't2', 'completed')],
      goals: [goalRow('s1', 'active', T - 2000)],
    },
  });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1, 's1 有活跃 goal → 中间轮不发；s2 无 goal → 发');
  assert.equal(h.st.toasts[0].opts.title, '回复已完成');
});

test('svc: goal complete → goal 类别一次（DB 口径）；budget_limited/paused 只记录；未知状态忽略', async () => {
  // DB session_target.status 实际只有 active/paused/budget_limited/complete（audit-host-signals；
  // 旧 verified/failed 断言在 DB CHECK 下永不成立，P7 修正为真实口径——complete 映射 verified 庆祝）
  const h = makeCtx({
    notif: { enabled: true },
    query: { turns: [], goals: [goalRow('g1', 'active', T - 4000), goalRow('g1', 'complete', T - 3000), goalRow('g2', 'budget_limited', T - 2000), goalRow('g3', 'frobnicated', T - 1000)] },
  });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1);
  assert.equal(h.st.toasts[0].opts.title, 'Goal 已完成');
  assert.equal(h.st.frames[0].event.category, 'goal');
  // 同状态重放不重发
  const h2 = makeCtx({ notif: { enabled: true }, query: { turns: [], goals: [goalRow('g1', 'complete', T - 3000)] } });
  await svc.petNotifyCreate(h2.ctx).onDbEvent();
  assert.equal(h2.st.toasts.length, 1);   // 首次进程内首见照发（水位从 0 起是重启语义）
  // budget_limited / paused：只记录不通知（额度暂停不是任务失败）
  const h3 = makeCtx({ notif: { enabled: true }, query: { turns: [], goals: [goalRow('g4', 'budget_limited', T - 100)] } });
  await svc.petNotifyCreate(h3.ctx).onDbEvent();
  assert.equal(h3.st.toasts.length, 0);
  const h4 = makeCtx({ notif: { enabled: true }, query: { turns: [], goals: [goalRow('g5', 'paused', T - 100)] } });
  await svc.petNotifyCreate(h4.ctx).onDbEvent();
  assert.equal(h4.st.toasts.length, 0);
});

test('svc: focused → 零查询只记 focusHint；聚焦期终态在失焦后被时间过滤', async () => {
  let activity = 'focused';
  const h = makeCtx({
    notif: { enabled: true, completion: true }, windowActivity: () => activity,
    query: { turns: [turnRow(1, 's1', 't1', 'completed')], goals: [] },
  });
  const inst = svc.petNotifyCreate(h.ctx);
  h.setNow(T);
  await inst.onDbEvent();
  assert.deepEqual(h.st.queries, [], '聚焦零查询');
  activity = 'hidden';
  h.setNow(T + 60000);   // 失焦后 60s 才有 DB 事件；轮完成于 T-1000（聚焦期）→ 应被丢弃
  await inst.onDbEvent();
  assert.equal(h.st.queries.length, 1);
  assert.equal(h.st.toasts.length, 0, '聚焦期发生的终态不补发');
  // 失焦期新完成的轮照常
  h.setNow(T + 120000);
  h.ctx.deps.runPython = (args) => {
    h.st.queries.push({ args });
    return Promise.resolve(JSON.stringify({ turns: [turnRow(2, 's1', 't2', 'completed', { completed_at: T + 119000 })], goals: [] }));
  };
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1);
});

test('svc: 节流 ≥2s（窗口内第二次 onDbEvent 不查询；水位不丢）', async () => {
  const h = makeCtx({
    notif: { enabled: true, error: true },
    query: { turns: [turnRow(1, 's1', 't1', 'error')], goals: [] },
  });
  const inst = svc.petNotifyCreate(h.ctx);
  h.setNow(T);
  await inst.onDbEvent();
  h.setNow(T + 1000);
  const n = await inst.onDbEvent();
  assert.equal(n, null, '节流窗口内跳过');
  assert.equal(h.st.queries.length, 1);
  h.setNow(T + 2500);
  await inst.onDbEvent();
  assert.equal(h.st.queries.length, 2, '2s 后放行');
});

test('svc: 查询单飞；失败/坏 JSON 静默保留水位；unsupported 停用观察器', async () => {
  const h = makeCtx({ notif: { enabled: true, error: true }, queryError: true });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  const h2 = makeCtx({ notif: { enabled: true }, queryResult: 'not-json{{' });
  await svc.petNotifyCreate(h2.ctx).onDbEvent();
  const h3 = makeCtx({ notif: { enabled: true }, query: { unsupported: 'schema:turn_usage:first_token_at' } });
  const inst3 = svc.petNotifyCreate(h3.ctx);
  await inst3.onDbEvent();
  h3.setNow(T + 10000);
  await inst3.onDbEvent();
  assert.equal(h3.st.queries.length, 1, 'unsupported 后不再查询');
  const s = await h.call(inst, 'pet-lib-notify-status');
  assert.equal(s.eventSource, 'db-observer', '查询失败不改变能力面');
});

test('svc: waiting——renderer report open/resolved；重复 open 不重发；resolved 后可再 open', async () => {
  const h = makeCtx({ notif: { enabled: true, waiting: true } });
  const inst = svc.petNotifyCreate(h.ctx);
  const tick = () => new Promise((r) => setTimeout(r, 5));   // report 的查询是 fire-and-forget
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-report', { sessionId: 's1', turnId: 'm1', state: 'open' }), { ok: true, protocol: 1 });
  await tick();
  assert.equal(h.st.toasts.length, 1, 'open 即评估（hidden 下直接通知）');
  assert.equal(h.st.toasts[0].opts.title, '等待你的确认');
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-report', { sessionId: 's1', turnId: 'm1', state: 'open' }), { ok: true, protocol: 1 });
  await tick();
  assert.equal(h.st.toasts.length, 1, '同轮重复 open 去重');
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-report', { sessionId: 's1', turnId: 'm1', state: 'resolved' }), { ok: true, protocol: 1 });
  h.setNow(T + 60000);   // 过查询节流（report 触发的 onDbEvent 也要过 ≥2s 门）
  assert.deepEqual(await h.call(inst, 'pet-lib-notify-report', { sessionId: 's1', turnId: 'm1', state: 'open' }), { ok: true, protocol: 1 });
  await tick();
  assert.equal(h.st.toasts.length, 2, 'resolved 后新 open 再发');
});

test('svc: waiting 在聚焦时不弹、失焦后的 onDbEvent 补弹', async () => {
  let activity = 'focused';
  const h = makeCtx({ notif: { enabled: true, waiting: true }, windowActivity: () => activity });
  const inst = svc.petNotifyCreate(h.ctx);
  await h.call(inst, 'pet-lib-notify-report', { sessionId: 's1', turnId: 'm1', state: 'open' });
  assert.equal(h.st.toasts.length, 0, '聚焦不弹，保持在途');
  activity = 'hidden';
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1, '失焦补弹等待通知');
});

test('svc: 额度耗尽（quotaView 窗口 ≥100）每窗口纪元一次', async () => {
  const qv = () => ({
    active: 'bigmodel',
    sources: { bigmodel: { windows: { fiveHour: { percent: 100 } }, subscription: { validStart: 777 } } },
  });
  const h = makeCtx({ notif: { enabled: true, exhausted: true }, quotaView: qv });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1);
  assert.equal(h.st.toasts[0].opts.title, '套餐额度已用完');
  // 同纪元重放不重发
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1);
  // 纪元变化（新周期）→ 再发
  const qv2 = () => ({
    active: 'bigmodel',
    sources: { bigmodel: { windows: { fiveHour: { percent: 100 } }, subscription: { validStart: 888 } } },
  });
  h.ctx.deps.quotaView = qv2;
  h.setNow(T + 90000);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 2);
  // 类别关 → 不发
  const h2 = makeCtx({ notif: { enabled: true, exhausted: false }, quotaView: qv });
  await svc.petNotifyCreate(h2.ctx).onDbEvent();
  assert.equal(h2.st.toasts.length, 0);
});

test('svc: 睡眠/全下场抑制（suppressed 帧；醒来后新事件照发）', async () => {
  const h = makeCtx({
    notif: { enabled: true, error: true },
    sleep: { 'native:g': { state: 'asleep' }, 'acp-x': { state: 'asleep' } },
    query: { turns: [turnRow(1, 's1', 't1', 'error')], goals: [] },
  });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 0);
  assert.equal(h.st.frames[0].event.type, 'suppressed');
  assert.equal(h.st.frames[0].event.reason, 'sleeping');
  // 醒来：新轮照发
  h.ctx.bhvStore.get = () => ({ revision: 2, doc: { notification: { enabled: true, error: true } }, sleep: { 'native:g': { state: 'awake' } } });
  h.ctx.deps.runPython = (args) => { h.st.queries.push({ args }); return Promise.resolve(JSON.stringify({ turns: [turnRow(2, 's1', 't2', 'error')], goals: [] })); };
  h.setNow(T + 90000);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1);
  // 全下场：enabledPetKeys 空 → 抑制
  const h2 = makeCtx({ notif: { enabled: true, error: true }, enabledPetKeys: () => [], query: { turns: [turnRow(1, 's1', 't1', 'error')], goals: [] } });
  const inst2 = svc.petNotifyCreate(h2.ctx);
  await inst2.onDbEvent();
  assert.equal(h2.st.frames[0].event.reason, 'empty');
});

test('svc: 点击只唤窗（focusTrustedWindow，无会话导航）', async () => {
  const h = makeCtx({ notif: { enabled: true, error: true }, query: { turns: [turnRow(1, 's1', 't1', 'error')], goals: [] } });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  assert.equal(typeof h.st.click, 'function', '通知创建时挂 click 回调');
  h.st.click();
  assert.equal(h.st.focusCalls, 1, '点击只调 focusTrustedWindow');
  h.st.click();
  assert.equal(h.st.focusCalls, 2);
});

test('svc: 去重键是节流窗外重放的唯一防线——同一轮再次查到只通知一次并发 suppressed/duplicate 帧', async () => {
  const h = makeCtx({
    notif: { enabled: true, error: true },
    query: { turns: [turnRow(1, 's1', 't1', 'error')], goals: [] },
  });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1, '首次通知');
  assert.equal(h.st.queries.length, 1);
  h.setNow(T + 2100);                       // 越过 ≥2s 节流：第二次真的查库、真的走到 emit
  await inst.onDbEvent();
  assert.equal(h.st.queries.length, 2, '第二次查询发生（不是被节流挡住）');
  assert.equal(h.st.toasts.length, 1, '同一轮重放不重发');
  const dup = h.st.frames.filter((f) => f.kind === 'notify' && f.event.type === 'suppressed' && f.event.reason === 'duplicate');
  assert.equal(dup.length, 1, '去重命中发 suppressed/duplicate 帧');
  assert.equal(dup[0].event.category, 'error');
  h.setNow(T + 2100 + 24 * 3600 * 1000 + 1);   // 去重 TTL 24h 过期后再放行
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 2, 'TTL 过期后同一轮可再通知');
});

test('svc: 去重表有界（LRU 2048）与 TTL 24h', () => {
  const d = svc.petNotifyDedupCreate({ max: 4, ttlMs: 1000, now: () => 0 });
  for (let i = 0; i < 10; i++) assert.equal(d.check('k' + i, 0), false);
  assert.equal(d.size(), 4, 'LRU 驱逐到上限');
  assert.equal(d.check('k9', 100), true, '最近插入仍在');
  assert.equal(d.check('k0', 100), false, '最旧被驱逐');
  assert.equal(d.check('k9', 2000), false, 'TTL 过期后放行');
});

test('svc: dispose 零残留（迟到回执丢弃、去重表清空）', async () => {
  const h = makeCtx({ notif: { enabled: true, error: true }, query: { turns: [turnRow(1, 's1', 't1', 'error')], goals: [] } });
  const inst = svc.petNotifyCreate(h.ctx);
  await inst.onDbEvent();
  inst.dispose();
  await h.call(inst, 'pet-lib-notify-test', { category: 'goal' });
  assert.equal(h.st.toasts.length, 1, 'dispose 后动作与查询不再产通知');
  h.ctx.deps.runPython = (args) => {
    h.st.queries.push({ args });
    return Promise.resolve(JSON.stringify({ turns: [turnRow(2, 's1', 't2', 'error')], goals: [] }));
  };
  h.setNow(T + 90000);
  await inst.onDbEvent();
  assert.equal(h.st.toasts.length, 1, 'dispose 后 onDbEvent 零工作');
});
