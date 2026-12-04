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
/* 天气回路（v594）再加环境门面两片：面板 = 真实 05-pet-env-ui.js */
const RENDERER_ENV_SRC = RENDERER_SRC + '\n' + ['05-pet-env-core.js', '05-pet-env-ui.js'].map((n) => readOverlayPart(n)).join('\n');
const plain = (x) => JSON.parse(JSON.stringify(x));
const settle = (ms) => new Promise((r) => setTimeout(r, ms || 40));
async function until(fn, ms) {
  const t0 = Date.now();
  for (;;) { if (fn()) return true; if (Date.now() - t0 > (ms || 3000)) return false; await settle(20); }
}

function mkEl(tag) {
  const el = { nodeType: 1, tagName: String(tag).toUpperCase(), className: '', style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
    children: [], parentNode: null, attrs: {}, listeners: {},
    value: '', checked: false, disabled: false, placeholder: '', type: '', maxLength: undefined,
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); },
    fire(type, ev) { (this.listeners[type] || []).slice().forEach((fn) => fn(ev || {})); },
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    getBoundingClientRect() { return { left: 10, top: 10, width: 72, height: 78, bottom: 88, right: 82 }; },
    querySelector() { return null; }, querySelectorAll() { return []; }, contains() { return false; },
    textContent: '', isConnected: true };
  Object.defineProperty(el, 'className', { get() { return this._cls || ''; }, set(v) { this._cls = v; } });
  Object.defineProperty(el, 'firstChild', { get() { return this.children[0] || null; } });   // 天气面板靠它清空候选
  return el;
}

/* 按空白拆分的 class 找后代（环境门面不暴露 st.els） */
function byClass(root, cls) {
  const walk = (n) => { for (const c of n.children) { if (String(c.className).split(/\s+/).indexOf(cls) >= 0) return c; const hit = walk(c); if (hit) return hit; } return null; };
  return walk(root);
}

/* 请求/回执账本：bridge.lib 是当前主进程实例，bridge.windows 是全部渲染端窗口（主进程的 push/broadcast
 * 按 id 扇出到各窗的 __zusagePetLib 入口）。 */
function mkWindow(bridge, id, src) {
  const waits = {};
  const sent = [];
  let seq = 0;
  const docStub = { hidden: false, hasFocus: () => true, visibilityState: 'visible', createElement: (t) => mkEl(t), body: mkEl('body'), addEventListener() { }, removeEventListener() { } };
  docStub.createTextNode = (t) => { const el = mkEl('#text'); el.textContent = String(t); return el; };
  const lsMap = new Map();   // 天气门面的点选记忆落 localStorage
  const win = { __zusageDiag: { pet: {} }, addEventListener() { }, removeEventListener() { }, __zusagePluginState: {} };
  const sandbox = {
    JSON, Object, Array, Number, String, Boolean, Date, Math, Set, Map, RegExp, Error, Promise,
    setTimeout, clearTimeout, setInterval, clearInterval,
    document: docStub, window: win, console,
    localStorage: { getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null), setItem: (k, v) => { lsMap.set(k, String(v)); }, removeItem: (k) => { lsMap.delete(k); } },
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
  vm.runInContext(src || RENDERER_SRC, sandbox, { filename: 'pet3-renderer.js' });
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
  const makeLib = () => pet.createPetLibraryDefault({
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
  bridge.lib = makeLib();
  const a = mkWindow(bridge, 1);
  bridge.windows.push(a);
  return {
    root, frames, a, file: path.join(root, 'behavior-config.json'),
    get lib() { return bridge.lib; },
    addWindow: (src) => { const b = mkWindow(bridge, 2, src); bridge.windows.push(b); return b; },
    /* 模拟主进程重启：同一库根上换一个新实例（内存里的地名/候选全丢，sidecar 还在） */
    restart: () => { try { bridge.lib.disposeAll(); } catch (e) { } bridge.lib = makeLib(); },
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
  /* 本用例不发 pet-lib-env-query（不注入联网桩时它会真实访问 Open-Meteo）：查询/消歧路径见文末天气回路用例
   * （联网腿经 deps.petEnvFetchJson 桩住）与 tests/pet-env-service.test.cjs。 */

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

/* 天气回路（v594，修「点查询天气没反应」）：真实面板（05-pet-env-ui）→ 真实 05-pet-client 请求 → 真实分发器
 * → 真实环境服务；联网腿经 deps.petEnvFetchJson 桩住（零联网）。锁三端的交接面：面板点选的候选坐标能被
 * 主进程认出（只报城市名会再次判成 ambiguous）、面板填的城市落进 sidecar（右键菜单读的就是它）、主进程重建后
 * 菜单凭渲染端的点选记忆仍能认定地点。 */
test('loop: weather（v594）面板查询 → 同名候选 → 点选坐标 → 认定 + 城市落盘 + 结果卡；主进程重建后只带城市名再次 ambiguous，菜单凭点选记忆认定', { timeout: 20000 }, async (t) => {
  const net = { geo: 0, wx: [] };
  const h = fixture({ deps: { petEnvFetchJson: (url) => {
    if (url.indexOf('https://geocoding-api.open-meteo.com/v1/search') === 0) {
      net.geo++;
      return Promise.resolve({ results: [
        { name: '北京', admin1: '北京市', country: '中国', country_code: 'CN', latitude: 39.9042, longitude: 116.4074 },
        { name: '北京', admin1: '重庆市', country: '中国', country_code: 'CN', latitude: 30.1, longitude: 107.2 },
        { name: '北京', admin1: '四川', country: '中国', country_code: 'CN', latitude: 29.9, longitude: 104.1 },
      ] });
    }
    if (url.indexOf('https://api.open-meteo.com/v1/forecast') === 0) {
      net.wx.push(url);
      return Promise.resolve({ timezone: 'Asia/Shanghai', current: { time: '2026-12-03T12:00', temperature_2m: 8.4, apparent_temperature: 6.1, relative_humidity_2m: 41, wind_speed_10m: 12.3, weather_code: 61 } });
    }
    return Promise.reject(new Error('unexpected url ' + url.slice(0, 40)));
  } } });
  t.after(h.cleanup);
  const a = h.addWindow(RENDERER_ENV_SRC);
  a.bhv.cfg();
  a.bhv.tick(Date.now());   // 首拍建立 bhv 帧订阅（面板经 onCfg 同步同意/模式镜像）
  await settle();
  await new Promise((resolve) => a.bhv.setCfg({ 'weather.lookupConsent': true, 'weather.mode': 'manual' }, resolve));
  const box = a.sandbox.zuPetEnv.mountSettings(a.sandbox.document.createElement('div'));
  assert.ok(box, '面板挂上');
  assert.ok(await until(() => a.sent.filter((r) => r.action === 'pet-lib-env-get').length >= 1, 2000), '面板开机读一次同意/缓存');
  await settle();
  const cityRow = byClass(box, 'zu-pet3-env-cityrow');
  const candBox = byClass(box, 'zu-pet3-env-cands');
  const view = byClass(box, 'zu-pet3-env-view');
  const status = byClass(box, 'zu-pet3-env-status');
  const envQueries = () => a.sent.filter((r) => r.action === 'pet-lib-env-query');
  const onDisk = () => JSON.parse(fs.readFileSync(h.file, 'utf8')).weather;

  /* 1. 填「北京」点查询：三个同名地点 → 候选；这时还不查天气 */
  cityRow.children[0].value = '北京';
  cityRow.children[1].fire('click');
  assert.ok(await until(() => candBox.children.length === 4, 3000), '列出 3 个候选');
  assert.deepEqual(candBox.children.slice(1).map((b) => b.textContent), ['北京 · 北京市 · 中国', '北京 · 重庆市 · 中国', '北京 · 四川 · 中国']);
  assert.deepEqual([envQueries().length, envQueries()[0].mode, envQueries()[0].city, 'latitude' in envQueries()[0]], [1, 'city', '北京', false], '首次查询只带城市名');
  assert.equal(status.textContent, a.sandbox.zuPetEnvStatusText('ambiguous', 'zh'), '状态行：同名地点待选择');
  assert.equal(net.wx.length, 0, '消歧前不查天气');
  assert.ok(await until(() => onDisk().city === '北京', 2000), '面板填的城市落进 sidecar（右键菜单读的就是 weather.city）');
  assert.deepEqual([onDisk().lookupConsent, onDisk().mode], [true, 'manual']);

  /* 2. 点第二个候选（重庆市那个）：请求带上它的坐标 → 真实环境服务认定 → 天气按该坐标查 → 结果卡 */
  candBox.children[2].fire('click');
  assert.ok(await until(() => view.children.length > 0, 3000), '结果卡出现');
  const q2 = envQueries()[1];
  assert.deepEqual([q2.mode, q2.city, q2.latitude, q2.longitude], ['city', '北京', 30.1, 107.2], '点选的请求带候选坐标');
  assert.equal(net.geo, 1, '候选已在主进程缓存：点选不再联网取地名');
  assert.deepEqual([net.wx.length, net.wx[0].indexOf('latitude=30.1&longitude=107.2') > 0], [1, true], '天气按点选候选的坐标查');
  assert.deepEqual(view.children.map((l) => l.textContent), ['🌦 北京 · 重庆市 · 中国 — 小雨', '气温 8°C · 体感 6°C · 湿度 41% · 风速 12km/h', '观测 12:00'], '结果卡三行');
  assert.equal(candBox.children.length, 0, '候选收起');
  assert.equal(byClass(box, 'zu-pet3-env-attr').textContent, 'Weather data by Open-Meteo.com (CC BY 4.0)', '署名行只在面板底部（结果卡不重复）');
  assert.deepEqual(plain(a.sandbox.zuPetEnv.pickFor('北京')), { latitude: 30.1, longitude: 107.2 }, '点选记忆在渲染端');
  const g = await ask(a, 'pet-lib-env-get');
  assert.deepEqual([g.ok, g.source, g.approximate], [true, 'city', false], 'env-get 回执带最新视图的来源（真实环境服务 → 真实分发器 → 渲染端）');

  /* 3a. 主进程重建后直接走菜单路径（城市名 + 点选记忆）：新实例的候选缓存是空的 → 联网取候选、按坐标认出；
   *     认定过一次后主进程自己记住了地点，只带城市名也直接采用 */
  h.restart();
  const menu = await new Promise((resolve) => a.sandbox.zuPetEnv.query('city', '北京', resolve, a.sandbox.zuPetEnv.pickFor('北京')));
  assert.equal(menu.ok, true, JSON.stringify(menu));
  assert.deepEqual([menu.view.city, menu.view.admin1], ['北京', '重庆市'], '右键菜单的查询（城市名 + 点选记忆的坐标）认出之前选的地点');
  assert.deepEqual([net.geo, net.wx.length, net.wx[1].indexOf('latitude=30.1&longitude=107.2') > 0], [2, 2, true], '新实例联网取一次候选；天气按点选坐标查');
  const byMemory = await ask(a, 'pet-lib-env-query', { mode: 'city', city: '北京' });
  assert.deepEqual([byMemory.ok, byMemory.view.admin1, net.geo], [true, '重庆市', 2], '认定过一次后：只带城市名直接采用主进程记住的地点，不再联网取地名');
  /* 3b. 再重建一次、这次只带城市名：主进程不记得选的是哪个 → 又是 ambiguous（点选记忆存在的理由） */
  h.restart();
  const nameOnly = await ask(a, 'pet-lib-env-query', { mode: 'city', city: '北京' });
  assert.deepEqual([nameOnly.ok, nameOnly.error, nameOnly.candidates.length], [false, 'ambiguous', 3], '主进程重建后只报城市名：再次同名歧义');
  assert.equal(net.geo, 3);
});
