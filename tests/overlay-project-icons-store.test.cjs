'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* issue #549 渲染端 store（specs/project-custom-icons.md §4/§5.1）：
 * 探测单飞与 unknown-action 降级、推送吸收（revision 单调去重）、订阅通知、动作封装、
 * dispose 清订阅；旧主进程降级后 picker/设置不误写（ready=false）。 */

const SRC = readOverlayPart('05-project-icons-store.js');

function makeHarness() {
  const state = { requests: [], handler: null, pushHandler: undefined };
  const sandbox = {
    window: {
      __zusagePluginRequests: [],
    },
    JSON, Object, Array, Number, String, Boolean, Date, Math, Set, Map, RegExp, Error, Promise,
    pluginRequest: (action, extra, done) => {
      const id = 'req-' + (state.requests.length + 1);
      state.requests.push({ action, extra, done, id });
      if (state.handler) setTimeout(() => state.handler(state.requests[state.requests.length - 1]), 0);
      return id;
    },
    /* store 的 8s 请求超时被钳成小值时，必须与 handler 派发（0ms）保持充分时距：Windows 计时器
     * 粒度约 15.6ms，5ms 超时与 1ms 派发同拍就绪时可能乱序（runner 实测回执被超时抢先，
     * 'conflict' 变 'timeout'）。50ms 档下派发恒先结算，也无用例依赖超时路径。 */
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 50)),
    clearTimeout,
    stale: () => false,
    FATAL: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: '05-project-icons-store.js' });
  state.store = sandbox.zuPicoStore;
  return { sandbox, state };
}
const replyUnknown = (req) => req.done({ ok: false, error: 'unknown action: ' + req.action });

test('store: unknown-action reply -> unsupported, single-flight, ready()=false', async () => {
  const { state } = makeHarness();
  state.handler = replyUnknown;
  state.store.probe(false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(state.store.get().supported, false);
  assert.equal(state.store.ready(), false);
  assert.equal(state.requests.length, 1, '单飞：只发一次探测');
  state.store.probe(false);   // 不 force：不再发
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(state.requests.length, 1);
  state.store.probe(true);    // force：允许重探（覆盖冷文件刚重启）
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(state.requests.length, 2);
});

test('store: read reply absorbs snapshot; push absorb dedupes stale revision', async () => {
  const { state } = makeHarness();
  let notified = 0;
  const unsub = state.store.subscribe(() => { notified++; });
  state.handler = (req) => req.done({
    ok: true, protocol: 1, enabled: true, revision: 5, state: 'ok',
    entries: [{ host: 'local', id: 'a', icon: 'lucide:rocket', rev: 5 }],
  });
  state.store.probe(false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(state.store.get().supported, true);
  assert.equal(state.store.get().revision, 5);
  assert.equal(state.store.iconOf('local', 'a'), 'lucide:rocket');
  assert.equal(state.store.ready(), true);
  assert.equal(state.store.surfacesActive(), true);
  // 旧 revision 推送丢弃
  state.store.onPush({ gen: 4, revision: 4, enabled: true, entries: [] });
  assert.equal(state.store.iconOf('local', 'a'), 'lucide:rocket', '旧快照不得回退');
  // 新 revision 推送吸收
  state.store.onPush({ gen: 6, revision: 6, enabled: true, entries: [{ host: 'local', id: 'a', icon: '🚀', rev: 6 }] });
  assert.equal(state.store.iconOf('local', 'a'), '🚀');
  assert.ok(notified >= 2, '订阅者收到通知');
  // 非法/非对象推送不炸
  state.store.onPush(null);
  state.store.onPush('x');
  unsub();
});

test('store: set/reset/enable wrap actions with expected values; conflict surfaces error', async () => {
  const { state } = makeHarness();
  state.store.get().supported = true;   // 直接置位，绕过探测（单测动作封装形状）
  state.store.get().revision = 3;
  state.store.get().entries['["local","a"]'] = { host: 'local', id: 'a', icon: '🚀', rev: 2 };
  state.handler = (req) => {
    if (req.action === 'project-icon-set') {
      assert.equal(req.extra.expectedRev, 2);
      req.done({ ok: true, revision: 4, entry: { host: 'local', id: 'a', icon: 'lucide:bot', rev: 4 } });
    } else if (req.action === 'project-icon-reset') {
      assert.equal(req.extra.expectedRev, null);
      req.done({ ok: true, revision: 5 });
    } else if (req.action === 'project-icons-enable') {
      assert.equal(req.extra.enabled, false);
      assert.equal(req.extra.expectedRevision, 3);
      req.done({ ok: false, error: 'conflict' });
    }
  };
  const out1 = await new Promise((res) => state.store.set('local', 'a', 'lucide:bot', 2, res));
  assert.equal(out1.ok, true);
  const out2 = await new Promise((res) => state.store.reset('local', 'a', null, res));
  assert.equal(out2.ok, true);
  const out3 = await new Promise((res) => state.store.setEnabled(false, 3, res));
  assert.equal(out3.ok, false);
  assert.equal(out3.error, 'conflict');
});

test('store: corrupt push state marks unavailable without touching entries flag lie', async () => {
  const { state } = makeHarness();
  state.store.get().supported = true;
  state.store.get().state = 'ok';
  state.store.onPush({ gen: 1, state: 'corrupt', revision: 2, enabled: true, entries: [] });
  assert.equal(state.store.get().state, 'corrupt');
  assert.equal(state.store.ready(), false, '损坏态不得放行写入口');
  assert.equal(state.store.surfacesActive(), false);
});

test('store: dispose clears subscribers', async () => {
  const { state } = makeHarness();
  let n = 0;
  state.store.subscribe(() => { n++; });
  state.store.dispose();
  state.store.onPush({ gen: 2, revision: 2, enabled: true, entries: [] });
  assert.equal(n, 0, 'dispose 后不再通知');
});
