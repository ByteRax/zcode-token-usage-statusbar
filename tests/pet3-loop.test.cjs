'use strict';
/* Pet 3.0 渲染端 ↔ 主进程全链回路（集成期补锁，主 Agent）：
 * 真实 05-pet-client.js + 05-pet-config-core.js + 行为核心/门面 + 通知 UI 跑在 VM 沙箱里，经一条假的
 * pluginRequest / 推送通道接到真实 pet-library.cjs（createPetLibraryDefault，临时库根）。各角色自己的测试
 * 都用对方的替身，协议错位只会在这种回路里暴露（集成期已实证：petKey 字母键、reply 单参、被动读看门、
 * 动画 io 装配、stdout 字符串）。零联网、零真实 ~/.zcode。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const RENDERER_SRC = ['05-pet-client.js', '05-pet-config-core.js', '05-pet-behavior-core.js', '05-pet-behavior-runtime.js', '05-pet-notify-ui.js']
  .map((n) => readOverlayPart(n)).join('\n');
const plain = (x) => JSON.parse(JSON.stringify(x));
const settle = (ms) => new Promise((r) => setTimeout(r, ms || 40));

function mkEl(tag) {
  const el = { nodeType: 1, tagName: String(tag).toUpperCase(), className: '', style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
    children: [], parentNode: null, attrs: {},
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    addEventListener() { }, removeEventListener() { },
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    getBoundingClientRect() { return { left: 10, top: 10, width: 72, height: 78, bottom: 88, right: 82 }; },
    querySelector() { return null; }, querySelectorAll() { return []; }, contains() { return false; },
    textContent: '', isConnected: true };
  Object.defineProperty(el, 'className', { get() { return this._cls || ''; }, set(v) { this._cls = v; } });
  return el;
}

/* 请求/回执账本：bridge.lib 是当前主进程实例，bridge.windows 是全部渲染端窗口（主进程的 push/broadcast
 * 按 id 扇出到各窗的 __zusagePetLib 入口）。 */
function mkWindow(bridge, id) {
  const waits = {};
  const sent = [];
  let seq = 0;
  const docStub = { hidden: false, hasFocus: () => true, visibilityState: 'visible', createElement: (t) => mkEl(t), body: mkEl('body'), addEventListener() { }, removeEventListener() { } };
  const win = { __zusageDiag: { pet: {} }, addEventListener() { }, removeEventListener() { }, __zusagePluginState: {} };
  const sandbox = {
    JSON, Object, Array, Number, String, Boolean, Date, Math, Set, Map, RegExp, Error, Promise,
    setTimeout, clearTimeout, setInterval, clearInterval,
    document: docStub, window: win, console,
    state: { lang: 'zh' }, L: (zh) => zh, FATAL: {},
    stale: () => false, zuDocHidden: () => false,
    pluginRequest: (action, extra, done) => {
      const rid = 'w' + id + '-' + (++seq);
      const req = Object.assign({ action }, extra || {}, { requestId: rid });
      sent.push(plain(req));
      if (typeof done === 'function') waits[rid] = done;
      bridge.lib.handle(plain(req), { id });
      return rid;
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(RENDERER_SRC, sandbox, { filename: 'pet3-renderer.js' });
  return {
    id, sandbox, sent, waits,
    bhv: sandbox.zuPetBhv, notify: sandbox.zuPetNotify, client: sandbox.zuPetClient,
    actor: (kind) => ({ kind, el: mkEl('div'), w: 72, x: 100, y: 0 }),
    push: (msg) => sandbox.zuPetClient.onPush(msg),
  };
}

function fixture(opts) {
  opts = opts || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pet3-loop-'));
  const bridge = { lib: null, windows: [] };
  const pet = loadPetLibrary();
  const frames = [];
  const fanout = (msg) => { for (const w of bridge.windows) w.push(plain(msg)); };
  bridge.lib = pet.createPetLibraryDefault({
    root, builtinSeed: false, log: function () { },
    push: (wcId, msg) => { fanout(msg); return Promise.resolve(true); },
    broadcast: (msg) => { frames.push(plain(msg)); fanout(msg); return Promise.resolve(true); },
    deliver: (wc, requestId, result) => {   // 主进程回传的是 webContents 替身 {id}
      const w = bridge.windows.filter((x) => x.id === (wc && wc.id))[0];
      const done = w ? w.waits[requestId] : null;
      if (w) delete w.waits[requestId];
      if (done) setTimeout(() => { try { done(plain(result)); } catch (e) { console.error('deliver threw', e); } }, 0);
      return Promise.resolve(true);
    },
    deps: opts.deps || {},
  });
  const a = mkWindow(bridge, 1);
  bridge.windows.push(a);
  return {
    root, lib: bridge.lib, frames, a, file: path.join(root, 'behavior-config.json'),
    addWindow: () => { const b = mkWindow(bridge, 2); bridge.windows.push(b); return b; },
    cleanup: () => { try { bridge.lib.disposeAll(); } catch (e) { } try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { } },
  };
}

test('loop: bhv-get is passive (no watchdog), creates the sidecar with defaults; notify-status before it peeks without creating the file', { timeout: 20000 }, async (t) => {
  const h = fixture();
  t.after(h.cleanup);
  assert.equal(h.a.notify.status(), null, '首查未回执前回 null');
  await settle();
  assert.equal(fs.existsSync(h.file), false, '通知状态首查只窥视：不凭空创建 sidecar');
  const st = h.a.notify.status();
  assert.equal(st.supported, false, '无宿主通知能力依赖 → supported:false');
  assert.deepEqual(st.source, { turn: false, goal: true, waiting: true }, '通知类别开关来自 sidecar 默认值');
  assert.equal(h.a.bhv.cfg(), null, '首读未回执前回 null');
  await settle();
  const doc = h.a.bhv.cfg();
  assert.equal(doc.work.bubble, true);
  assert.equal(doc.sleep.dreamMin, 15);
  assert.equal(fs.existsSync(h.file), true, 'bhv-get 首建 sidecar');
  assert.equal(h.a.client.get().waits.length, 0, '被动读无看门：客户端无在途看门');
  const actions = h.a.sent.map((r) => r.action);
  assert.deepEqual(actions, ['pet-lib-notify-status', 'pet-lib-bhv-get']);
});

test('loop: setCfg → pet-lib-bhv-set → sidecar + bhv frame; notify-status reflects the new switch; sleep-set is memory-only and syncs via frame', { timeout: 20000 }, async (t) => {
  const h = fixture();
  t.after(h.cleanup);
  const b = h.addWindow();
  const glm = h.a.actor('glm');
  h.a.bhv.cfg(); b.bhv.cfg();
  h.a.bhv.tick(Date.now()); b.bhv.tick(Date.now());   // 生产里由吉祥物 100ms 拍驱动：首拍建立帧订阅
  await settle();
  const done = await new Promise((resolve) => h.a.bhv.setCfg({ 'notification.completion': true, 'sleep.dreamMin': 20 }, resolve));
  assert.deepEqual([done.ok, done.error], [true, undefined], 'setCfg 回执成功');
  const onDisk = JSON.parse(fs.readFileSync(h.file, 'utf8'));
  assert.deepEqual([onDisk.revision, onDisk.notification.completion, onDisk.sleep.dreamMin], [1, true, 20], 'sidecar 落盘');
  await settle();
  const refreshed = await new Promise((resolve) => h.a.notify.refresh(resolve));
  assert.equal(refreshed.source.turn, true, '通知服务经只读视图读到新开关（source.turn = notification.completion）');
  const bhvFrames = h.frames.filter((f) => f.kind === 'bhv');
  assert.equal(bhvFrames.length, 1, 'bhv 帧广播一次');
  assert.equal(bhvFrames[0].bhvRevision, 1);
  h.a.bhv.setSleep('native:g', true);   // 门面无回执参数：权威状态经 bhv 帧回来
  await settle();
  assert.equal(h.a.bhv.isManualAsleep(glm), true, '本窗：手动睡眠生效');
  assert.equal(b.bhv.isManualAsleep(b.actor('glm')), true, '另一窗：经 bhv 帧同步');
  assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).revision, 1, '睡眠是内存权威：不改 sidecar');
  const sf = h.frames.filter((f) => f.kind === 'bhv').pop();
  assert.deepEqual([sf.sleep['native:g'].state, sf.primarySpeaker], ['asleep', null]);
  const cap = h.a.bhv.caps();
  assert.deepEqual([cap.protocol, cap.sleepSync, cap.extensions], [1, true, true], '能力表：H 在场');
  h.a.bhv.setSleep('native:g', false);
  await settle();
  assert.equal(h.a.bhv.isManualAsleep(glm), false, '唤醒');
});

/* 直接经渲染端客户端发扩展动作（走真实 05-pet-client 的 request → 假通道 → 真实分发器 → 真实子服务）。 */
function ask(w, action, payload) {
  return new Promise((resolve) => w.sandbox.zuPetClient.request(action, payload || {}, resolve, 8000));
}

test('loop: env/chat sub-services read the sidecar through the dispatcher adapter (consent + model config), and a config change syncs them', { timeout: 20000 }, async (t) => {
  const calls = [];
  const h = fixture({ deps: {
    chatComplete: (pid, mid, messages, o) => new Promise((resolve, reject) => { calls.push({ pid, mid, signal: o && o.signal }); if (o && o.signal) o.signal.addEventListener("abort", function () { reject(Object.assign(new Error("cancelled"), { name: "AbortError" })); }); }),
    chatModels: () => [{ providerId: "plan:p1", modelId: "m1" }],
  } });
  t.after(h.cleanup);
  const a = h.a;
  a.bhv.cfg();
  await settle();
  const env0 = await ask(a, "pet-lib-env-get");
  assert.deepEqual([env0.ok, env0.consent], [true, { lookup: false, ip: false, chatContext: false }], "环境服务读到 sidecar 默认值：全部未授权");
  await new Promise((resolve) => a.bhv.setCfg({ "weather.lookupConsent": true, "weather.mode": "manual", "weather.city": "北京" }, resolve));
  const env1 = await ask(a, "pet-lib-env-get");
  assert.deepEqual([env1.ok, env1.consent.lookup], [true, true], "配置写入后环境服务读到同意（经分发器的 cfg() 适配）");
  /* 不在本回路里发 pet-lib-env-query：它会真实访问 Open-Meteo（集成期实证返回了真实地名候选），违反本测试
   * 「零联网」纪律；查询/消歧/退避路径由 tests/pet-env-service.test.cjs 用 fetchJson 桩覆盖。 */

  /* 聊天：固定模型 + 在途请求；配置变更（bhv-set）须中止在途聊天（roles/F-integration.md §3.3） */
  await new Promise((resolve) => a.bhv.setCfg({ "chat.mode": "fixed", "chat.providerId": "plan:p1", "chat.modelId": "m1" }, resolve));
  const send = ask(a, "pet-lib-chat-send", { petKey: "native:g", text: "你好呀", model: { providerId: "plan:p1", modelId: "m1" } });
  await settle(80);
  assert.equal(calls.length, 1, "聊天请求到达注入的 chatComplete（真实分发器 → 真实聊天服务）");
  assert.deepEqual([calls[0].pid, calls[0].mid], ["plan:p1", "m1"]);
  await new Promise((resolve) => a.bhv.setCfg({ "chat.historyRounds": 4 }, resolve));
  const reply = await Promise.race([send, settle(1500).then(() => null)]);
  assert.ok(reply, "配置变更后在途聊天被中止并给出回执");
  assert.equal(reply.ok, false);
  const hist = await ask(a, "pet-lib-chat-history", { petKey: "native:g" });
  assert.equal(hist.ok, true, "聊天历史可读（独立历史落库根 = ctx.root）");
  const cancel = await ask(a, "pet-lib-chat-cancel", {});
  assert.equal(cancel.ok, true);
});
