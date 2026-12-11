'use strict';
/* tests/helpers/pill-theme-fixture.cjs 的 CDP 传输层回归（每日巡检 WDA-196）。
 * 在途调用必须在 socket 断开、出错或超时时被拒收——否则一次不回包就让等它的 await 永远悬着，
 * node:test 的 timeout 只把用例记失败、不会中止在途 await，整个测试进程挂在「已标红但不退出」。
 * 不起 Chrome：用一个最小的假 socket（EventTarget）驱动真实导出的 createCdpTransport，定时器全部注入。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCdpTransport } = require('./helpers/pill-theme-fixture.cjs');

class FakeSocket extends EventTarget {
  constructor() { super(); this.sent = []; this.open = true; }
  send(data) {
    if (!this.open) throw new Error('sent after the socket closed');
    this.sent.push(JSON.parse(data));
  }
  reply(msg) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) })); }
  emit(type) { this.dispatchEvent(new Event(type)); }
}

function harness(opts) {
  const socket = new FakeSocket();
  const timers = new Map();
  let seq = 0;
  const setTimer = (fn, ms) => {
    const handle = { ms, unrefCalls: 0, unref() { this.unrefCalls++; } };
    timers.set(++seq, { handle, fn });
    return handle;
  };
  const clearTimer = (handle) => { for (const [k, v] of timers) if (v.handle === handle) timers.delete(k); };
  const transport = createCdpTransport(socket, Object.assign({ timeoutMs: 5000, setTimeout: setTimer, clearTimeout: clearTimer }, opts || {}));
  const fireTimers = () => { for (const [k, v] of [...timers]) { timers.delete(k); v.fn(); } };
  return { socket, transport, timers, fireTimers };
}
const settle = (p) => p.then(() => 'resolved', (e) => 'rejected: ' + e.message);
/* 每条用例自带超时：传输层被改坏时，回归用例的是挂死而不是失败（变异批实测）——所以每条都限时，被改坏时报失败而不是挂住进程。 */

test('CDP transport: a matching reply settles the call and clears its timer; unknown ids are ignored; error replies reject', { timeout: 10000 }, async () => {
  const h = harness();
  const a = h.transport.call('Runtime.evaluate', { expression: '1' });
  const b = h.transport.call('Page.enable');
  assert.deepEqual(h.socket.sent.map((m) => [m.id, m.method]), [[1, 'Runtime.evaluate'], [2, 'Page.enable']], '每条调用带递增 id 发出');
  assert.equal(h.transport.pendingSize(), 2);
  assert.equal(h.timers.size, 2, '在途调用各挂一个超时');
  h.socket.reply({ id: 999, result: {} });   // 不在途的 id：丢弃
  assert.equal(h.transport.pendingSize(), 2);
  h.socket.reply({ id: 1, result: { result: { value: 42 } } });
  assert.deepEqual(await a, { result: { value: 42 } });
  h.socket.reply({ id: 2, error: { message: 'boom' } });
  assert.equal(await settle(b), 'rejected: boom');
  assert.equal(h.transport.pendingSize(), 0);
  assert.equal(h.timers.size, 0, '结算后不留定时器');
});

test('CDP transport: the socket closing rejects every in-flight call; nothing is left pending', { timeout: 10000 }, async () => {
  const h = harness();
  const a = settle(h.transport.call('Runtime.evaluate', { expression: 'new Promise(() => {})' }));
  const b = settle(h.transport.call('Page.enable'));
  h.socket.open = false;
  h.socket.emit('close');
  assert.deepEqual(await Promise.all([a, b]), ['rejected: CDP socket closed', 'rejected: CDP socket closed']);
  assert.equal(h.transport.pendingSize(), 0);
  assert.equal(h.timers.size, 0, '拒收时清掉各自的超时');
  h.socket.reply({ id: 1, result: {} });   // 断开后再来的回包不得结算任何东西
  assert.equal(h.transport.pendingSize(), 0);
});

test('CDP transport: a socket error rejects every in-flight call', { timeout: 10000 }, async () => {
  const h = harness();
  const a = settle(h.transport.call('Page.enable'));
  h.socket.emit('error');
  assert.equal(await a, 'rejected: CDP socket error');
  assert.equal(h.timers.size, 0);
});

test('CDP transport: a call that never gets a reply is rejected when its timeout fires; the timer is unref-ed', { timeout: 10000 }, async () => {
  const h = harness();
  const p = settle(h.transport.call('Runtime.evaluate', { expression: 'never' }));
  const entry = [...h.timers.values()][0];
  assert.equal(entry.handle.ms, 5000);
  assert.equal(entry.handle.unrefCalls, 1, '兜底定时器 unref：不让它独自撑住进程');
  h.fireTimers();
  assert.equal(await p, 'rejected: CDP Runtime.evaluate timed out after 5000ms without a reply');
  assert.equal(h.transport.pendingSize(), 0);
  assert.equal(h.timers.size, 0);
});

test('CDP transport: sending on a socket that already closed rejects instead of hanging', { timeout: 10000 }, async () => {
  const h = harness();
  h.socket.open = false;
  assert.equal(await settle(h.transport.call('Page.enable')), 'rejected: sent after the socket closed');
  assert.equal(h.transport.pendingSize(), 0);
  assert.equal(h.timers.size, 0);
});

test('CDP transport: the default per-call ceiling sits far above any page-side wait', { timeout: 10000 }, () => {
  const seen = [];
  const socket = new FakeSocket();
  const transport = createCdpTransport(socket, {
    setTimeout: (fn, ms) => { seen.push(ms); return { unref() {} }; }, clearTimeout: () => {},
  });
  const p = settle(transport.call('Page.enable'));
  assert.equal(seen.length, 1);
  assert.ok(seen[0] >= 60000, `默认单次调用上限 ${seen[0]}ms：必须远高于页面侧最长 20s 的有界等待`);
  socket.reply({ id: 1, result: {} });
  return p.then((r) => assert.equal(r, 'resolved'));
});
