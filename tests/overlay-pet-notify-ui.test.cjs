'use strict';
/* 通知设置数据门面回归（smart-pet-quota-notify.md（git 历史） §3，interfaces §2/§5）：
 * status/refresh/test/report 全走 zuPetClient.request（用户显式动作 refresh/test 用 30s 看门；被动首查与上报
 * ms=0 无看门，集成期补锁），客户端缺席/非函数
 * 静默降级；notify 帧经 subscribe 消费；顶层零副作用。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pet-notify-ui.js');

const STATUS_OK = {
  ok: true, protocol: 1, supported: true, permission: 'granted',
  source: { turn: false, goal: true, waiting: true }, eventSource: 'db-observer', store: true,
};

function makeHarness(opts) {
  opts = opts || {};
  const st = { requests: [], pushes: [] };
  const sandbox = {
    JSON, Object, Array, Number, String, Boolean, Date, Math, RegExp, Error, Promise,
  };
  if (opts.withClient) {
    sandbox.zuPetClient = {
      request: (action, payload, done, ms) => {
        st.requests.push({ action, payload, done, ms });
        if (opts.handler) setTimeout(() => opts.handler(st.requests[st.requests.length - 1]), 0);
        return 'r' + st.requests.length;
      },
      subscribe: (fn) => { st.sub = fn; return function () { st.sub = null; }; },
    };
  }
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: '05-pet-notify-ui.js' });
  st.n = sandbox.zuPetNotify;
  st.sandbox = sandbox;
  return st;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('notify-ui: zuPetClient 缺席 → 全部静默降级不报错', async () => {
  const st = makeHarness({});
  assert.equal(st.n.status(), null);
  await new Promise((r) => st.n.refresh(r));
  await new Promise((r) => st.n.test('goal', r));
  st.n.report('s1', 'msg_1', 'open');
  assert.equal(st.n.status(), null);
});

test('notify-ui: status 首查触发单飞 refresh；缓存回读', async () => {
  const st = makeHarness({ withClient: true, handler: (r) => r.done(STATUS_OK) });
  const first = st.n.status();
  assert.equal(first, null);
  await sleep(10);
  assert.equal(st.requests.length, 1);
  assert.equal(st.requests[0].action, 'pet-lib-notify-status');
  const cached = st.n.status();
  assert.equal(cached.supported, true);
  assert.equal(cached.eventSource, 'db-observer');
  assert.equal(st.requests.length, 1, '缓存命中不再发');
  await new Promise((r) => st.n.refresh(r));
  assert.equal(st.requests.length, 2, 'refresh 显式重发');
});

test('notify-ui: test 透传类别；report fire-and-forget；失败回执透传', async () => {
  const st = makeHarness({
    withClient: true,
    handler: (r) => {
      if (r.action === 'pet-lib-notify-test') r.done({ ok: true, protocol: 1, shown: true, supported: true });
      else if (r.action === 'pet-lib-notify-report') r.done({ ok: true, protocol: 1 });
      else r.done({ ok: false, error: 'unsupported' });
    },
  });
  const res = await new Promise((r) => st.n.test('goal', r));
  assert.equal(res.shown, true);
  assert.equal(st.requests[0].payload.category, 'goal');
  st.n.report('sess_x', 'msg_y', 'open');
  await sleep(5);
  assert.equal(st.requests[1].action, 'pet-lib-notify-report');
  const rp = st.requests[1].payload;
  assert.equal(rp.sessionId, 'sess_x');
  assert.equal(rp.turnId, 'msg_y');
  assert.equal(rp.state, 'open');
  const bad = await new Promise((r) => st.n.refresh(r));
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'unsupported');
});

test('notify-ui: kind:"notify" 推送经 subscribe 消费为 lastEvent；坏形状忽略', () => {
  const st = makeHarness({ withClient: true });
  assert.equal(st.n.status(), null, '无帧无缓存');
  st.sub({ protocol: 1, kind: 'notify', event: { type: 'shown', category: 'goal' }, at: 123 });
  let cached = st.n.status();
  assert.equal(cached.lastEvent.type, 'shown');
  assert.equal(cached.lastEvent.category, 'goal');
  st.sub({ protocol: 1, kind: 'bhv', sleep: {} });   // 未知 kind 透传不炸
  st.sub({ protocol: 1, kind: 'notify' });           // 缺 event 忽略
  st.sub({});                                        // 缺 protocol 忽略
  cached = st.n.status();
  assert.equal(cached.lastEvent.type, 'shown', '坏形状不改 lastEvent');
});

test('notify-ui: 顶层零副作用（源码无顶层 window/document/定时器字样）', () => {
  assert.ok(!/\bset(Timeout|Interval)\(/.test(SRC.split('function ')[0]), '顶层段无定时器');
  assert.ok(!/^\s*window\./m.test(SRC), '顶层不触 window');
});

/* 集成期补锁（主 Agent）：被动首查与上报无看门（ms=0，v554 生命周期先例——启动期请求不留定时器，lifecycle
 * 计时器棘轮不变）；用户显式动作 refresh/test 保留 30s 看门；无看门首查的回执丢失按时钟放行单飞。 */
test('notify-ui: 被动首查/上报 ms=0 无看门；refresh/test 保留看门；在途丢失 15s 后放行重发', async () => {
  const st = makeHarness({ withClient: true });   // 无 handler：回执永不到达
  assert.equal(st.n.status(), null);
  assert.deepEqual([st.requests.length, st.requests[0].action, st.requests[0].ms], [1, 'pet-lib-notify-status', 0], '首查无看门');
  assert.equal(st.n.status(), null);
  assert.equal(st.requests.length, 1, '在途不重发');
  st.n.report('s1', 'msg_1', 'open');
  assert.deepEqual([st.requests[1].action, st.requests[1].ms], ['pet-lib-notify-report', 0], '上报无看门');
  const realNow = Date.now;
  Date.now = () => realNow() + 16000;
  try { st.n.status(); } finally { Date.now = realNow; }
  assert.deepEqual([st.requests.length, st.requests[2].action, st.requests[2].ms], [3, 'pet-lib-notify-status', 0], '回执丢失超时 → 重发首查');
  const refreshed = await new Promise((r) => { st.n.refresh(r); st.requests[3].done(STATUS_OK); });
  assert.deepEqual([refreshed.ok, st.requests[3].ms], [true, undefined], '用户显式刷新保留看门');
  const tested = await new Promise((r) => { st.n.test('goal', r); st.requests[4].done({ ok: true, protocol: 1, shown: true, supported: true }); });
  assert.deepEqual([tested.shown, st.requests[4].ms], [true, undefined], '测试通知保留看门');
});
