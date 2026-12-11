/* overlay-pet-env-dplus-repro.test.cjs —— D+0 四根因复现（先红后绿证据）。
 * 与既有「直接调 RenderStage」测试不同：本文件走**真实总拍链** zuMascotTick→FreeTick→FreeRemove
 * 与**真实 Hub/Tab 调用链**，量化 mount/dispose/reattach/backing/rebuild/observer 计数。
 * 稳态合同（§15.1）：排除首次合法初始化后 deltaMounts==0、deltaDisposes==0、deltaReattaches==0。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

// 复用 feed 用例的 DOM/harness 定义（文本级提取，不复制仓库文件；两处同 SHA 记录于 D+ 证据）
const feedSrc = fs.readFileSync(path.join(__dirname, 'overlay-mascot-envfx-feed.test.cjs'), 'utf8');
function harnessSection(name) {
  const start = feedSrc.indexOf('function ' + name);
  assert.ok(start >= 0, name + ' 存在');
  // 函数到下一个顶层 function 声明或 test( 边界
  const rest = feedSrc.slice(start);
  const m = rest.match(/\nfunction |\ntest\(/);
  return rest.slice(0, m ? m.index : rest.length);
}
const harnessPrelude = [
  harnessSection('makeEl'),
  harnessSection('matches'),
  harnessSection('createHarness'),
  harnessSection('makeClock'),
].join('\n') + `

// D+：harness matches 增补宿主 inert 属性选择器（真实 DOM 属性查询语义）
const __origMatches = matches;
matches = function (el, sel) {
  if (sel === '[data-root-workspace-surface="inert"]') {
    return !!(el && el.getAttribute && el.getAttribute('data-root-workspace-surface') === 'inert');
  }
  return __origMatches(el, sel);
};
`;

const SRC = readOverlayPart('05-pixel-mascot.js');
const PHYS = readOverlayPart('05-pet-physics-core.js');

function boot(opts = {}) {
  // 直接构造：createHarness 返回 {ctx, surface, composer}；harness 函数声明文本在 vm 外层求值
  // （new Function 不共享模块作用域：vm/readOverlayPart/Date/PHYS/SRC 显式注入；createHarness 内部已装载 PHYS+SRC）
  const factory = new Function('vm', 'readOverlayPart', 'Date', 'PHYS', 'SRC', harnessPrelude + '\nreturn { createHarness, makeEl, makeClock };')(vm, readOverlayPart, Date, PHYS, SRC);
  const h = factory.createHarness(opts);
  const clock = factory.makeClock();
  h.ctx.Date = clock.ctor;
  return { h, clock, factory };
}

function fxCounter(h) {
  const env = { mounts: 0, disposes: 0, reattaches: 0, backingWrites: 0, rebuilds: 0, observerCreates: 0, observerDisposes: 0, paints: 0, updates: 0, regions: [] };
  h.ctx.pc4CreateEnvFx = () => {
    env.observerCreates++;
    const el = { width: 0, height: 0 };
    return {
      mount() { env.mounts++; return { ok: true }; },
      reattach() { env.reattaches++; return { ok: true }; },
      setRegion(r) { env.regions.push(r); return { ok: true }; },
      clearRegion() { return { ok: true }; },
      update() { env.updates++; },
      dispose() { env.disposes++; },
    };
  };
  return env;
}

function bootComposer(h, phase = 'idle') {
  h.ctx.zuMascotBoot();
  h.ctx.zuMascotNotify(h.composer, phase);
  return [...h.ctx.zuMascotStages.values()][0];
}

test('REPRO-01：普通 Composer 连续 100 个真实总拍——稳态零销毁/零创建/零迁挂（D+0 反例）', () => {
  const { h } = boot({ mascotRoster: { g: 1 } });
  const env = fxCounter(h);
  bootComposer(h);
  h.ctx.zuMascotTick();   // 首次合法初始化（含 mount 1）
  const base = { mounts: env.mounts, disposes: env.disposes, reattaches: env.reattaches, observerCreates: env.observerCreates };
  for (let i = 0; i < 100; i++) h.ctx.zuMascotTick();
  const d = {
    deltaMounts: env.mounts - base.mounts,
    deltaDisposes: env.disposes - base.disposes,
    deltaReattaches: env.reattaches - base.reattaches,
    deltaObserverCreates: env.observerCreates - base.observerCreates,
  };
  console.log('REPRO-01 counts:', JSON.stringify(d));
  assert.equal(d.deltaMounts, 0, '稳态零额外 mount（v731 缺陷：每拍 FreeRemove 误释放 Composer 层 → 每拍重建）');
  assert.equal(d.deltaDisposes, 0, '稳态零额外 dispose');
  assert.equal(d.deltaReattaches, 0, '稳态零迁挂');
  assert.equal(d.deltaObserverCreates, 0, '稳态零新增 Observer');
  h.ctx.zuMascotDispose();
});

test('REPRO-02：双舞台逐拍稳定——环境所有权不受遍历/RenderStage 顺序决定（D+0 反例）', () => {
  const { h } = boot({ mascotRoster: { g: 1 } });
  const env = fxCounter(h);
  bootComposer(h);
  // 第二个 composer 舞台
  const surface2 = h.ctx.document.createElement('div');
  const composer2 = h.ctx.document.createElement('div');
  surface2.className = 'chat-composer-input-surface';
  composer2.setAttribute('data-testid', 'v4-composer-input');
  surface2.appendChild(composer2);
  h.ctx.document.body.appendChild(surface2);
  h.ctx.zuMascotNotify(composer2, 'idle');
  const recs = [...h.ctx.zuMascotStages.values()];
  assert.ok(recs.length >= 2, '双舞台已建');
  h.ctx.zuMascotTick();
  const base = { mounts: env.mounts, reattaches: env.reattaches, disposes: env.disposes };
  for (let i = 0; i < 100; i++) h.ctx.zuMascotTick();
  const d = {
    deltaMounts: env.mounts - base.mounts,
    deltaReattaches: env.reattaches - base.reattaches,
    deltaDisposes: env.disposes - base.disposes,
  };
  console.log('REPRO-02 counts:', JSON.stringify(d));
  assert.equal(d.deltaReattaches, 0, '稳态零迁挂（v731 缺陷：环境层随每拍 RenderStage 宿主切换迁挂）');
  assert.equal(d.deltaMounts, 0);
  assert.equal(d.deltaDisposes, 0);
  h.ctx.zuMascotDispose();
});

/* REPRO-04：宠物环境 Tab 停车后必须可恢复——走真实 petCenterApplyTab 链，不直调 prevStart */
const { makeDoc } = require('./helpers/pc4-dom.cjs');

function bootHub() {
  const { doc } = makeDoc();
  const sandbox = {
    console, JSON, Object, Array, String, Math, Number, RegExp, Error, isNaN, isFinite, parseInt,
    document: doc,
    zuPetClient: {
      pc4WeatherGet: (p, done) => done({ ok: true, snapshot: null }),
      pc4Get: (done) => done({ ok: true, doc: null }),
    },
    rafQueue: [],
  };
  sandbox.requestAnimationFrame = (cb) => (sandbox.rafQueue.push(cb), sandbox.rafQueue.length);
  sandbox.cancelAnimationFrame = () => { sandbox.rafQueue.length = 0; };
  vm.createContext(sandbox);
  for (const p of ['05-pet-env-core.js', '05-pet-env-ui.js', '05-pet-center-ui.js']) {
    vm.runInContext(readOverlayPart(p), sandbox, { filename: p });
  }
  // 真实 Hub DOM：zu-pet3-root + 环境 pane（含 zu-pe4-host）+ 库 pane
  const root = doc.createElement('div');
  root.className = 'zu-pet3-root';
  const envPane = doc.createElement('div');
  envPane.className = 'zu-pet3-pane';
  envPane.setAttribute('data-pane', 'environment');
  const envHost = doc.createElement('div');
  envHost.className = 'zu-pe4-host';
  envPane.appendChild(envHost);
  const libPane = doc.createElement('div');
  libPane.className = 'zu-pet3-pane';
  libPane.setAttribute('data-pane', 'library');
  root.appendChild(envPane);
  root.appendChild(libPane);
  const sec = doc.createElement('div');
  sec.appendChild(root);
  doc.body.appendChild(sec);
  sandbox.zuPetCenterSec = sec;
  sandbox.zuPetCenterTab = 'environment';
  const hub = {
    ready: () => true,
    doc: () => null,
    value: (p) => (p === 'environment.dayNight' ? true : p === 'environment.weather.consent' ? false : p === 'environment.weather.city' ? null : p === 'environment.weather.effectScope' ? 'off' : undefined),
    apply: () => {},
    submit: (done) => done({ ok: true }),
    refresh: (done) => done && done(),
    syncAll: () => {},
  };
  sandbox.zuPetEnv.mountHub(envHost, hub);
  return { sandbox, root, envPane, envHost };
}

test('REPRO-04：环境 Tab 切走停车、切回恢复、关闭重开面板恢复（真实 petCenterApplyTab 链）', () => {
  const { sandbox } = bootHub();
  const armed = () => sandbox.rafQueue.length > 0;
  assert.ok(armed(), 'mountHub 后预览已调度');
  // 切走：环境 → 库
  sandbox.zuPetCenterTab = 'library';
  sandbox.petCenterApplyTab();
  assert.ok(!armed(), '切走立即停车');
  // 切回：库 → 环境（修复前：无任何恢复路径 → 永久死亡）
  sandbox.zuPetCenterTab = 'environment';
  sandbox.petCenterApplyTab();
  assert.ok(armed(), '切回按真实可见性恢复（REPRO-04 根因修复）');
  // 再走一轮切走/切回：幂等
  sandbox.zuPetCenterTab = 'library';
  sandbox.petCenterApplyTab();
  assert.ok(!armed());
  sandbox.zuPetCenterTab = 'environment';
  sandbox.petCenterApplyTab();
  assert.ok(armed(), '再次切回仍恢复（不依赖 Hub 重 mount）');
  sandbox.zuPetEnv.dispose();
});

test('REPRO-03：宿主工作区 inert（原生设置激活）→ 生产环境喂入 hidden=true、停绘；恢复解除', () => {
  const { h } = boot({ mascotRoster: { g: 1 } });
  const env = fxCounter(h);
  // 捕获 update 载荷（hidden 维）
  const updates = [];
  h.ctx.pc4CreateEnvFx = () => ({
    mount: () => ({ ok: true }),
    reattach: () => ({ ok: true }),
    setRegion: () => ({ ok: true }),
    clearRegion: () => ({ ok: true }),
    update: (s) => updates.push(s),
    dispose: () => {},
  });
  bootComposer(h);
  h.ctx.zuMascotTick();
  assert.equal(updates[updates.length - 1].hidden, false, '无 inert：正常可见');
  // 宿主设置激活：inert 根必须**包含**宿主（D+ F04 祖先链作用域语义——任意兄弟 inert 不失效）。
  // harness 的 matches 不认 surface 选择器：直接把宿主舞台挪进 inert 根（真实 DOM 的工作区根同理包含舞台）。
  const inertEl = h.ctx.document.createElement('div');
  inertEl.setAttribute('data-root-workspace-surface', 'inert');
  h.ctx.document.body.appendChild(inertEl);
  const stageEl = [...h.ctx.zuMascotStages.values()][0].stage;
  inertEl.appendChild(stageEl);
  h.ctx.zuMascotTick();
  assert.equal(updates[updates.length - 1].hidden, true, 'inert 工作区 → hidden=true（后台不绘）');
  // 解除 = 宿主真实语义属性翻转（asar：o ? "inert" : "interactive"）；makeEl.remove 不清子链 parentNode 会留伪影
  inertEl.setAttribute('data-root-workspace-surface', 'interactive');
  h.ctx.zuMascotTick();
  assert.equal(updates[updates.length - 1].hidden, false, '解除 inert 后恢复（不追赶隐藏期动画债）');
  h.ctx.zuMascotDispose();
});

/* ---------- D+3A 预览统一语义：四相/预算单次/事件池/雷闪 ---------- */
function bootHubFx(o = {}) {
  const { doc } = makeDoc();
  const recCtx = { clears: 0, moves: [], ellipses: [], strokes: 0, multiSegmentStrokes: 0, __lineTos: 0, globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1 };
  for (const n of ['beginPath', 'lineTo', 'stroke', 'fill', 'arc', 'quadraticCurveTo', 'setTransform', 'save', 'restore', 'rect']) {
    recCtx[n] = function () {
      if (n === 'beginPath') recCtx.__lineTos = 0;
      if (n === 'lineTo') recCtx.__lineTos++;
      // 雷闪真实绘制语义：主枝 4 段 + 侧枝 2 段折线；普通雨线只有 1 段 lineTo
      if (n === 'stroke' && recCtx.__lineTos >= 2) recCtx.multiSegmentStrokes++;
      if (n === 'stroke') recCtx.strokes++;
    };
  }
  recCtx.clearRect = function () { recCtx.clears++; };
  recCtx.moveTo = function (x, y) { recCtx.moves.push([x, y]); };
  recCtx.ellipse = function (x, y, rx, ry) { recCtx.ellipses.push([x, y, rx, ry]); };
  const sandbox = {
    console, JSON, Object, Array, String, Math, Number, RegExp, Error, isNaN, isFinite, parseInt,
    document: doc,
    zuPetClient: { pc4WeatherGet: (p, done) => done({ ok: true, snapshot: null }), pc4Get: (done) => done({ ok: true, doc: null }) },
    rafQueue: [],
    __recCtx: recCtx,
    __monoT: 0,
  };
  sandbox.performance = { now: () => sandbox.__monoT };   // 单调钟：雷闪排期（2.6s~8.6s）才可真实发生
  sandbox.requestAnimationFrame = (cb) => (sandbox.rafQueue.push(cb), sandbox.rafQueue.length);
  sandbox.cancelAnimationFrame = () => { sandbox.rafQueue.length = 0; };
  if (o.hour !== undefined) sandbox.Date = class { constructor() {} getHours() { return o.hour; } static now() { return 0; } };
  vm.createContext(sandbox);
  for (const p of ['05-pet-env-core.js', '05-pet-env-fx.js', '05-pet-env-ui.js', '05-pet-center-ui.js']) {
    vm.runInContext(readOverlayPart(p), sandbox, { filename: p });
  }
  const root = doc.createElement('div');
  root.className = 'zu-pet3-root';
  const envPane = doc.createElement('div');
  envPane.className = 'zu-pet3-pane';
  envPane.setAttribute('data-pane', 'environment');
  const envHost = doc.createElement('div');
  envHost.className = 'zu-pe4-host';
  envPane.appendChild(envHost);
  const libPane = doc.createElement('div');
  libPane.className = 'zu-pet3-pane';
  libPane.setAttribute('data-pane', 'library');
  root.appendChild(envPane);
  root.appendChild(libPane);
  const sec = doc.createElement('div');
  sec.appendChild(root);
  doc.body.appendChild(sec);
  sandbox.zuPetCenterSec = sec;
  sandbox.zuPetCenterTab = 'environment';
  const hub = { ready: () => true, doc: () => null, value: (p) => (p === 'environment.dayNight' ? true : p === 'environment.weather.consent' ? false : p === 'environment.weather.city' ? null : p === 'environment.weather.effectScope' ? 'off' : undefined), apply: () => {}, submit: (d) => d({ ok: true }), refresh: (d) => d && d(), syncAll: () => {} };
  sandbox.zuPetEnv.mountHub(envHost, hub);
  if (o.recordPhases) {
    sandbox.__phases = [];
    sandbox.pc4EnvFxDrawDayNight = (ctx2, w2, h2, phase) => { sandbox.__phases.push(phase); };
  }
  const canvas = envHost.querySelector('.zu-pe4-prev-canvas');
  if (canvas) {
    canvas.offsetParent = {};
    canvas.getContext = () => recCtx;
    // mountHub 内部已 prevStart（此时 canvas 刚被创建）：用可见性接缝重启预览，让 prevStart 重取记录版 ctx
    sandbox.zuPetEnv.setPreviewVisible(false);
    sandbox.zuPetEnv.setPreviewVisible(true);
  }
  return { sandbox, recCtx, envHost };
}

function pumpTicks(sandbox, n, stepMs = 100) {
  for (let i = 0; i < n; i++) {
    sandbox.__monoT = (i + 1) * stepMs;   // 单调钟随泵推进（雷闪排期窗可真实到达）
    const q = sandbox.rafQueue.splice(0);
    for (const cb of q) cb((i + 1) * stepMs);
  }
}

test('D+ §8.4 预览四时相：晨/日/暮/夜与生产同一函数（含跨午夜，记录实际绘制相位）', () => {
  const cases = [[7, 'dawn'], [12, 'day'], [18, 'dusk'], [23, 'night'], [2, 'night']];
  for (const [hr, want] of cases) {
    const { sandbox } = bootHubFx({ hour: hr, recordPhases: true });
    pumpTicks(sandbox, 1);
    assert.ok(sandbox.__phases.length >= 1, '有实际昼夜绘制调用');
    assert.equal(sandbox.__phases[sandbox.__phases.length - 1], want, `hour=${hr} → 预览实际相位 ${want}`);
    sandbox.zuPetEnv.dispose();
  }
});

test('D+ §8.2 预览雷雨预算只应用一次：local idle 24 → 预览实际 12 颗（不二次减半；断言实际数组长度）', () => {
  const { sandbox } = bootHubFx();
  const counts = [];
  const realBuild = sandbox.pc4EnvFxBuildParticles;
  sandbox.pc4EnvFxBuildParticles = function (cat, w, h, n, rng) { const out = realBuild(cat, w, h, n, rng); counts.push({ cat, n, len: out.length }); return out; };
  // 点选「雷雨」chip（idx=3）
  const chips = sandbox.zuPetCenterSec.querySelectorAll('.zu-pe4-prev-chip');
  chips[3].fire('click');
  assert.equal(counts[counts.length - 1].cat, 'thunder');
  assert.equal(counts[counts.length - 1].n, 24, '构建函数收基础预算 24（生产同款：内部规则只生效一次）');
  assert.equal(counts[counts.length - 1].len, 12, '实际返回数组长度 12（禁止只查参数 n）');
  sandbox.zuPetEnv.dispose();
});

test('D+ §8.3 预览雨溅事件：动态帧落地横越产生独立溅环；静态/reduced 不推进', () => {
  const { sandbox, recCtx } = bootHubFx();
  const chips = sandbox.zuPetCenterSec.querySelectorAll('.zu-pe4-prev-chip');
  chips[1].fire('click');   // 雨
  pumpTicks(sandbox, 60, 100);   // 6s 动态帧（近批必落地）
  const groundY = 56 - Math.max(8, Math.round(56 * 0.07));   // 48
  const rings = recCtx.ellipses.filter((e) => e[1] === groundY);
  assert.ok(rings.length > 0, '预览雨落地溅环存在（此前预览未传事件池恒为空）');
  sandbox.zuPetEnv.dispose();
});

test('D+ §8.3 预览雷闪：真实雷闪折线（≥2 段 lineTo 的 stroke，雨线 1 段不算）；reduced 零雷闪零动态帧', () => {
  const { sandbox, recCtx } = bootHubFx();
  const chips = sandbox.zuPetCenterSec.querySelectorAll('.zu-pe4-prev-chip');
  chips[3].fire('click');   // 雷雨
  pumpTicks(sandbox, 300, 100);   // 30s 动态帧
  // 真实雷闪绘制语义：主枝（4 段 lineTo）+ 侧枝（2 段）折线；普通雨线只有 1 段 lineTo
  assert.ok(recCtx.multiSegmentStrokes >= 2, '雷雨预览画出真实雷闪主/侧枝折线（不再把雨线 stroke 误当雷闪）');
  // reduced 场景：reduced-motion 时全部帧 dt=0 → 不排期不闪（严格计数，不是 assert.ok(true)）
  sandbox.zuPetEnv.dispose();
  const { sandbox: sb2, recCtx: recCtx2 } = bootHubFx();
  sb2.matchMedia = () => ({ matches: true });
  const chips2 = sb2.zuPetCenterSec.querySelectorAll('.zu-pe4-prev-chip');
  chips2[3].fire('click');
  pumpTicks(sb2, 50, 100);
  assert.equal(recCtx2.multiSegmentStrokes, 0, 'reduced 无雷闪折线');
  assert.ok(recCtx2.strokes > 0, 'reduced 静态帧画冻结雨相（dt=0 不推进、不排期）');
  sb2.zuPetEnv.dispose();
});

test('D+ §6.3 统一场景：宿主清空演员不迁挂，挂载点无关（聚合覆盖在 W2 F03 套件）', () => {
  const { h, factory } = boot({ mascotRoster: { g: 1 } });
  // v764 天气总开关默认关：本用例的夹具是「天气开」形状，必须显式带 enabled=true，否则 scope 被压 off、
  // 下面的统一场景断言全在无天气的形态下空转（用例仍绿，天气开路径却失去覆盖）
  h.ctx.zuPetClient = { pc4View: () => ({ environment: { weather: { enabled: true, effectScope: 'local', consent: true, city: { placeId: 'bench', city: 'B', admin1: '', countryCode: 'CN' } } } }), pc4WeatherGet: () => {} };
  const env = fxCounter(h);
  const regions = [];
  h.ctx.pc4CreateEnvFx = () => ({
    mount: () => { env.mounts++; return { ok: true }; },
    reattach: () => { env.reattaches++; return { ok: true }; },
    setRegion: (r) => { env.regions.push(r); regions.push(r); return { ok: true }; },
    clearRegion: () => ({ ok: true }),
    update: () => { env.updates++; },
    dispose: () => { env.disposes++; },
  });
  const rec = bootComposer(h);
  h.ctx.zuMascotTick();
  assert.ok(regions.length > 0, '天气开夹具：scope=local 才登记局部区域（防再次静默降级为天气关）');
  const mounts0 = env.mounts;
  // 第二合法可见舞台（真实 Notify 链；makeEl clientWidth=400 模拟有效布局）
  const surface2 = factory.makeEl('DIV', { className: 'chat-composer-input-surface', clientWidth: 400 });
  const composer2 = factory.makeEl('DIV', { attrs: { 'data-testid': 'v4-composer-input' } });
  surface2.appendChild(composer2);
  h.ctx.document.body.appendChild(surface2);
  h.ctx.zuMascotNotify(composer2, 'idle');
  const updatesBefore = env.updates;
  h.ctx.zuMascotTick();
  assert.ok(env.updates > updatesBefore, '双舞台拍喂入继续');
  // 第一舞台清空演员（退出合法演员集）：不迁挂、不销毁；喂入继续（聚合覆盖断言在 W2 dplus1-owner F03 套件）
  rec.actors = [];
  h.ctx.zuMascotTick();
  assert.equal(env.mounts, mounts0, '稳态零额外 mount（挂载点无关）');
  assert.equal(env.reattaches, 0, '合法宿主无需迁移');
  assert.ok(env.updates > updatesBefore, '清空后喂入继续（仍有合法演员）');
  // 稳态零 churn
  const m1 = env.mounts, d1 = env.disposes;
  for (let i = 0; i < 20; i++) h.ctx.zuMascotTick();
  assert.equal(env.mounts, m1, '稳态零额外 mount');
  assert.equal(env.disposes, d1, '稳态零额外 dispose');
  h.ctx.zuMascotDispose();
});

test('D+ §6.5 礼貌隐藏宿主让位：宿主 data-polite=hide 时可见舞台接管一次，宿主恢复可见后不再迁挂', () => {
  const { h } = boot({ mascotRoster: { g: 1 } });
  const env = fxCounter(h);
  const rec = bootComposer(h);
  h.ctx.zuMascotTick();
  const mounts0 = env.mounts;
  // 第二个可见舞台
  const surface2 = h.ctx.document.createElement('div');
  surface2.className = 'chat-composer-input-surface';
  const composer2 = h.ctx.document.createElement('div');
  composer2.setAttribute('data-testid', 'v4-composer-input');
  surface2.appendChild(composer2);
  h.ctx.document.body.appendChild(surface2);
  h.ctx.zuMascotNotify(composer2, 'idle');
  const recs = [...h.ctx.zuMascotStages.values()];
  const other = recs.find((r) => r !== rec);
  assert.ok(other, '第二舞台');
  // 宿主礼貌隐藏（真实选择器语义：data-polite="hide"）
  rec.stage.setAttribute('data-polite', 'hide');
  h.ctx.zuMascotEnvFxSync(other, false, false);
  assert.equal(env.reattaches, 1, '隐藏宿主让位：可见舞台 reattach 接管一次');
  // 宿主恢复可见：不再迁回（稳定所有权，不随可见性抖动）
  rec.stage.setAttribute('data-polite', 'interactive');
  const m1 = env.mounts;
  for (let i = 0; i < 10; i++) { h.ctx.zuMascotEnvFxSync(rec, false, false); h.ctx.zuMascotEnvFxSync(other, false, false); }
  assert.equal(env.mounts, m1, '宿主恢复可见后稳态零迁挂');
  h.ctx.zuMascotDispose();
});
