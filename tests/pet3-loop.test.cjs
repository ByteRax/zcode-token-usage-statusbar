'use strict';
/* PC4 渲染端 ↔ 主进程全链回路（集成期补锁，主 Agent；P7/X14 重写）：
 * 真实 05-pet-client.js + 05-pet-config-core.js + 通知 UI 跑在 VM 沙箱里，经一条假的
 * pluginRequest / 推送通道接到真实 pet-library.cjs（createPetLibraryDefault，临时库根）。
 * V1 行为回路（bhv-get/bhv-set/sleep-set）已随 V1 行为分片删除（X14），等价回路改走 V2：
 * pc4-get 被动读首建 / pc4-patch 落盘 + config.changed 推送 / pc4-sleep epoch 记忆；通知链经
 * 06 扩展装配读 V2 store notifications 段。各角色自己的测试都用对方的替身，协议错位只会在
 * 这种回路里暴露。零联网、零真实 ~/.zcode。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const RENDERER_SRC = ['05-pet-client.js', '05-pet-config-core.js', '05-pet-notify-ui.js']
  .map((n) => readOverlayPart(n)).join('\n');
/* PC4 runtime×真实 client seam（R2 新发现 1：防桩假绿灯复发）——只加载真 client+runtime+core。 */
const RENDERER_PC4_SRC = ['05-pet-client.js', '05-pet-companion-core.js', '05-pet-companion-runtime.js']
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
    notify: sandbox.zuPetNotify, client: sandbox.zuPetClient,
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
    root, frames, a, file: path.join(root, 'companion-config-v2.json'),
    get lib() { return bridge.lib; },
    addWindow: (src) => { const b = mkWindow(bridge, 2, src); bridge.windows.push(b); return b; },
    /* 模拟主进程重启：同一库根上换一个新实例（内存里的地名/候选全丢，sidecar 还在） */
    restart: () => { try { bridge.lib.disposeAll(); } catch (e) { } bridge.lib = makeLib(); },
    cleanup: () => { try { bridge.lib.disposeAll(); } catch (e) { } try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { } },
  };
}

test('loop: notify-status 首查只窥视（不建 V2 sidecar）；pc4-get 被动读首建 V2 默认文档且无看门', { timeout: 20000 }, async (t) => {
  /* X14 等价回路：V1 bhv-get 被动读首建 behavior-config.json → V2 pc4-get 被动读首建
   * companion-config-v2.json（store.get 首建语义）；通知状态首查只 peek，两者都不建文件。 */
  const h = fixture();
  t.after(h.cleanup);
  assert.equal(h.a.notify.status(), null, '首查未回执前回 null');
  await settle();
  assert.equal(fs.existsSync(h.file), false, '通知状态首查只窥视：不凭空创建 V2 sidecar');
  const st = h.a.notify.status();
  assert.equal(st.supported, false, '无宿主通知能力依赖 → supported:false');
  assert.deepEqual(st.source, { turn: false, goal: true, waiting: true }, '通知类别开关来自 V2 notifications 冻结默认（经 06 扩展装配的只读视图）');
  const g = await ask(a0(h), 'pet-lib-pc4-get', {});
  assert.equal(g.ok, true, 'pc4-get 经 06 前缀直路由协调器: ' + JSON.stringify(g).slice(0, 120));
  assert.equal(g.doc && g.doc.schemaVersion, 2, 'V2 默认文档 schemaVersion=2');
  assert.equal(fs.existsSync(h.file), true, 'pc4-get 首建 V2 sidecar');
  assert.equal(h.a.client.get().waits.length, 0, '被动读无看门：客户端无在途看门');
  const actions = h.a.sent.map((r) => r.action);
  assert.deepEqual(actions, ['pet-lib-notify-status', 'pet-lib-pc4-get']);
});

test('loop: pc4-patch → V2 sidecar 落盘 + config.changed 推送；notify-status 反映新开关；pc4-sleep epoch 记忆是内存权威', { timeout: 20000 }, async (t) => {
  /* X14 等价回路：V1 setCfg→bhv-set→sidecar+bhv 帧 → V2 pc4-patch→companion-config-v2.json+
   * config.changed 事件帧；通知开关读 V2 notifications 段（真 coordinator+store 落盘）；V1 sleep-set
   * 内存权威 → V2 pc4-sleep 同样内存权威（不改盘、epoch 防迟到）。 */
  const h = fixture();
  t.after(h.cleanup);
  const patch = await ask(a0(h), 'pet-lib-pc4-patch', { expectedRevision: 0, patch: { 'notifications.completion': true, 'companion.customMin': 20 } });
  assert.deepEqual([patch.ok, patch.error], [true, undefined], 'pc4-patch 回执成功: ' + JSON.stringify(patch).slice(0, 140));
  const onDisk = JSON.parse(fs.readFileSync(h.file, 'utf8'));
  assert.deepEqual([onDisk.revision, onDisk.notifications.completion, onDisk.companion.customMin], [1, true, 20], 'V2 sidecar 落盘');
  await settle();
  const refreshed = await new Promise((resolve) => h.a.notify.refresh(resolve));
  assert.equal(refreshed.source.turn, true, '通知服务经 V2 只读视图读到新开关（source.turn = notifications.completion）');
  const cfgEv = h.frames.filter((f) => f.kind === 'pc4-evt' && f.event && f.event.type === 'config.changed');
  assert.equal(cfgEv.length, 1, 'config.changed 事件帧广播一次');
  assert.deepEqual([cfgEv[0].event.revision, cfgEv[0].event.changedPaths], [1, ['notifications.completion', 'companion.customMin']]);
  // V2 协议门（D17）：缺 protocol 的 pc4 帧 → protocol_mismatch + restartRequired
  const bad = await new Promise((resolve) => h.a.sandbox.zuPetClient.request('pet-lib-pc4-state', { protocol: 1 }, resolve, 8000));
  assert.deepEqual([bad.ok, bad.error, bad.restartRequired], [false, 'protocol_mismatch', true], '协议不一致不半兼容');
  // pc4-sleep：内存权威（epoch 防迟到，不改盘）
  const sl = await ask(a0(h), 'pet-lib-pc4-sleep', { petKey: 'native:g', intent: 'manual', on: true, epoch: 3 });
  assert.equal(sl.ok, true, 'pc4-sleep 受理: ' + JSON.stringify(sl));
  const sf = h.frames.filter((f) => f.kind === 'pc4-sleep').pop();
  assert.ok(sf && Array.isArray(sf.intents) && sf.intents.some((i) => i.petKey === 'native:g' && i.intent === 'manual' && i.on === true), 'sleep 意图帧广播（intent 列表形状）');
  assert.equal(JSON.parse(fs.readFileSync(h.file, 'utf8')).revision, 1, '睡眠意图是内存权威：不改 V2 sidecar');
  const stale = await ask(a0(h), 'pet-lib-pc4-sleep', { petKey: 'native:g', intent: 'manual', on: false, epoch: 2 });
  assert.equal(stale.ok, false, 'epoch 回退拒绝（stale epoch 防迟到）');
  await settle();
});

/* 直接经渲染端客户端发扩展动作（走真实 05-pet-client 的 request → 假通道 → 真实分发器 → 真实子服务）。 */
function ask(w, action, payload) {
  return new Promise((resolve) => w.sandbox.zuPetClient.request(action, payload || {}, resolve, 8000));
}
/* 首窗句柄（fixture.h.a 与 ask 复用；V1 bhv 门面删除后回路统一走渲染端客户端） */
function a0(h) { return h.a; }

/* 直接经渲染端客户端发扩展动作（走真实 05-pet-client 的 request → 假通道 → 真实分发器 → 真实子服务）。 */
function ask(w, action, payload) {
  return new Promise((resolve) => w.sandbox.zuPetClient.request(action, payload || {}, resolve, 8000));
}

test('loop: V1 env 路由随 PC4 重写优雅降级（V2 天气经 coordinator 委托 pc4WeatherService，全链见文末 PC4 天气回路）', { timeout: 20000 }, async (t) => {
  const h = fixture({});
  t.after(h.cleanup);
  const a = h.a;
  await settle();
  /* X02/X10：V1 环境链（pet-lib-env-*、IP 同意、sidecar weather 字段）已随 12 分片重写删除——
   * V1 动作必须优雅降级不可用，绝不触达网络；V2 天气全链回路见文末 PC4 天气用例。 */
  const envGet = await ask(a, "pet-lib-env-get", {});
  assert.equal(envGet.ok, false, "V1 env-get 降级不可用: " + JSON.stringify(envGet));
  const envQuery = await ask(a, "pet-lib-env-query", { mode: "city", city: "北京" });
  assert.equal(envQuery.ok, false, "V1 env-query 同样降级: " + JSON.stringify(envQuery));
});

test('loop: V1 聊天路由随 pc4 重写优雅降级 unsupported（V2 聊天经 companion coordinator 委托 pc4ChatService，见 pet-companion-chat-service.test.cjs）', { timeout: 20000 }, async (t) => {
  const h = fixture({ deps: {
    chatComplete: () => { throw new Error("X01：自动链不得再有 chatComplete 可达路径"); },
    chatModels: () => [{ providerId: "plan:p1", modelId: "m1" }],
  } });
  t.after(h.cleanup);
  const a = h.a;
  await settle();
  /* 聊天（X01/X07 重写后）：V1 分发器的 petChatCreate 已随 13 分片重写删除（工厂改名为
   * pc4CreateChatService，由 V2 coordinator 以 typeof 探测委托）——V1 聊天动作必须优雅降级
   * 为 unsupported，绝不触达注入的 chatComplete（自动链零模型可达）。 */
  const reply = await ask(a, "pet-lib-chat-send", { petKey: "native:g", text: "你好呀", model: { providerId: "plan:p1", modelId: "m1" } });
  assert.deepEqual(reply, { ok: false, kind: "unsupported", error: "unsupported" }, "V1 聊天路由降级 unsupported");
  const hist = await ask(a, "pet-lib-chat-history", { petKey: "native:g" });
  assert.deepEqual(hist, { ok: false, kind: "unsupported", error: "unsupported" }, "V1 聊天历史同样降级");
  const cancel = await ask(a, "pet-lib-chat-cancel", {});
  assert.deepEqual(cancel, { ok: false, kind: "unsupported", error: "unsupported" });
});

/* PC4 天气回路（X10 替换 v594 渲染端面板版，面板八态由 tests/overlay-pet-env-ui.test.cjs 锁）：
 * 真实渲染端动作链 → 真实分发器（06 pc4 前缀直路由）→ 真实协调器 → 真实 env 服务（loadPetLibrary
 * extra 把单例换成网桩实例，零联网）。锁四端交接面：同名候选（无坐标）→ select 落盘城市进
 * companion-config-v2.json（含坐标，主进程私有）→ pc4-get 的 rendererView 无坐标 → 主进程重启
 * （同根新 lib + 全新模块单例）后 weather-get 凭 doc 城市认领恢复、天气按认领坐标查。 */
test('loop: PC4 天气 search→select 城市落盘（doc 含坐标/view 无坐标）→ 重启后 weather-get 凭城市认领恢复', { timeout: 30000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc4-weather-loop-'));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { } globalThis.__pc4LoopFetch = undefined; });
  const mkNet = () => {
    const net = { geo: 0, wx: 0 };
    net.stub = function (url) {
      const bytes = (obj) => ({ bytes: Buffer.from(JSON.stringify(obj), 'utf8') });   // https 桩契约：{bytes}
      if (url.indexOf('https://geocoding-api.open-meteo.com/v1/search') === 0) {
        net.geo++;
        return Promise.resolve(bytes({ results: [
          { id: 1816669, name: '北京', admin1: '北京市', country: '中国', country_code: 'CN', latitude: 39.9042, longitude: 116.4074 },
          { id: 1814906, name: '北京', admin1: '重庆市', country: '中国', country_code: 'CN', latitude: 30.1, longitude: 107.2 },
        ] }));
      }
      if (url.indexOf('https://api.open-meteo.com/v1/forecast') === 0) {
        net.wx++;
        return Promise.resolve(bytes({ timezone: 'Asia/Shanghai', current: { time: '2026-12-03T12:00', temperature_2m: 8.4, apparent_temperature: 6.1, relative_humidity_2m: 41, wind_speed_10m: 12.3, weather_code: 61 } }));
      }
      return Promise.reject(new Error('unexpected url ' + String(url).slice(0, 48)));
    };
    return net;
  };
  const EXTRA = 'pc4WeatherService = pc4CreateWeatherService({ https: function (u) { return globalThis.__pc4LoopFetch(u); }, log: function () { } });\n';
  const mkLib = () => {
    const pend = new Map();
    let seq = 0;
    const lib = loadPetLibrary({ extra: EXTRA }).createPetLibraryDefault({
      root, builtinSeed: false, log: function () { },
      broadcast: function () { return Promise.resolve(true); },
      push: function () { return Promise.resolve(true); },
      deliver: function (wc, requestId, result) {
        const done = pend.get(requestId);
        pend.delete(requestId);
        if (done) setTimeout(function () { done(plain(result)); }, 0);
        return Promise.resolve(true);
      },
      deps: {},
    });
    return {
      ask(action, payload) {
        const rid = 'r' + (++seq);
        return new Promise(function (resolve) {
          pend.set(rid, resolve);
          lib.handle(plain(Object.assign({ action, protocol: 2, requestId: rid }, payload || {})), { id: 'w1' });
        });
      },
    };
  };

  /* 1. 同名候选：geo 候选无坐标；select 前不查天气 */
  const net1 = mkNet();
  globalThis.__pc4LoopFetch = net1.stub;
  const L1 = mkLib();
  const s1 = await L1.ask('pet-lib-pc4-weather-search', { consent: true, query: '北京' });
  assert.equal(s1.ok, true, JSON.stringify(s1));
  assert.equal(Array.isArray(s1.candidates) && s1.candidates.length, 2, '列出 2 个同名候选');
  assert.ok(s1.candidates.every((c) => !('latitude' in c)), '候选不含坐标（坐标只存主进程）');
  const cq = s1.candidates.filter((c) => c.admin1 === '重庆市')[0];
  assert.ok(cq && cq.placeId, '候选带稳定 placeId');

  /* 2. select：落盘城市进 V2 doc（含坐标）；rendererView 无坐标 */
  const sel = await L1.ask('pet-lib-pc4-weather-select', { consent: true, placeId: cq.placeId });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  assert.equal(net1.geo, 1, '候选已在服务注册表：select 不再联网取地名');
  const docOnDisk = JSON.parse(fs.readFileSync(path.join(root, 'companion-config-v2.json'), 'utf8'));
  const diskCity = docOnDisk.environment.weather.city;
  assert.deepEqual([diskCity.placeId, diskCity.city, diskCity.admin1, diskCity.latitude, diskCity.longitude],
    [cq.placeId, '北京', '重庆市', 30.1, 107.2], '城市带坐标落盘（主进程私有）');
  /* 同会话读：渲染端带缓存视图城市（select 后 doc 已有值，无坐标）——city:null 是「清空」语义 */
  const g1 = await L1.ask('pet-lib-pc4-weather-get', { consent: true, city: { placeId: cq.placeId, city: '北京', admin1: '重庆市', countryCode: 'CN' } });
  assert.equal(g1.ok, true, JSON.stringify(g1));
  assert.ok(g1.snapshot && !('latitude' in g1.snapshot), '快照无坐标');
  assert.equal(g1.snapshot.weatherCode, 61, '天气按认领坐标查（WMO 61=rain）');

  /* 3. 重启：同根新 lib + 全新模块单例（注册表为空）→ weather-get 凭 doc 城市精确认领恢复 */
  const net2 = mkNet();
  globalThis.__pc4LoopFetch = net2.stub;
  const L2 = mkLib();
  const viewCity = { placeId: cq.placeId, city: '北京', admin1: '重庆市', countryCode: 'CN' };
  const g2 = await L2.ask('pet-lib-pc4-weather-get', { consent: true, city: viewCity });
  assert.equal(g2.ok, true, JSON.stringify(g2));
  assert.deepEqual([g2.snapshot && g2.snapshot.city, g2.snapshot && g2.snapshot.admin1], ['北京', '重庆市'], '重启后凭 doc 城市认领同一地点');
  assert.equal(net2.geo, 1, '新单例候选注册表为空：认领联网取一次候选');
  assert.equal(net2.wx, 1, '天气按认领坐标查');
});

/* runtime×真实 client seam（N2 防复发锁）：真 05-pet-client + 真 companion-runtime 在 VM 里经
 * 真分发器/协调器完成 pc4-state 握手，断言 rt.active——「桩用旧名、生产用 pc4* 名」的
 * spy 假绿灯在此必红（R2 新发现 1）。零表现层（presentation/pump 缺席按 dropped 语义）。 */
test('loop: runtime×真实 client 握手激活 seam（N2 防复发锁）', { timeout: 20000 }, async (t) => {
  const h = fixture({});
  t.after(h.cleanup);
  const a = h.addWindow(RENDERER_PC4_SRC);
  assert.ok(a.sandbox.zuPetClient && a.sandbox.ZU_PC4_RUNTIME && a.sandbox.ZU_PC4_CORE, '三件套在位');
  a.sandbox.ZU_PC4_RUNTIME.autoStart({
    core: a.sandbox.ZU_PC4_CORE, client: a.sandbox.zuPetClient,
    now: () => Date.now(), wall: () => Date.now(), lang: 'zh',
    cfgProvider: () => (typeof a.sandbox.zuPetClient.pc4View === 'function' ? a.sandbox.zuPetClient.pc4View() : null),
  });
  assert.ok(await until(() => a.sandbox.ZU_PC4_RUNTIME.engineSnapshot().active === true, 5000), '真 client 握手后 runtime 激活');
  const snap = a.sandbox.ZU_PC4_RUNTIME.engineSnapshot();
  assert.equal(snap.mismatch, false, '无协议错位');
  assert.equal(typeof snap.paused, 'boolean', 'paused 字段在（D5 菜单标签源）');
});
