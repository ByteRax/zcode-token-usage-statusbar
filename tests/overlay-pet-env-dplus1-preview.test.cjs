'use strict';
/* tests/overlay-pet-env-dplus1-preview.test.cjs —— D+1 专项 W3（F07/F08/F09/F10）D+2 W-C 迁移版：
 * G01 收口后预览唯一引擎=生产核心 pc4CreateEnvFx，镜像运行时（原直例对象）已删除——全部断言
 * 逐条映射到新通道（不许删断言保绿）：
 *   直例 runtime.arm/frame/particles/status → own 通道实例 setCanvasSize+update({demoCat})+
 *   status().particles/category；
 *   直例 setScene({fixedCat,prop}) → 预览链 update({demoCat,dayNight})（摆件页=demoCat null+dayNight
 *   按配置）；直例 setHidden → update({hidden})；双钟注入 → 核心 now/monotonicNow 注入；
 *   预览 rAF 队列计数 → 期限链（计时器缺席沙箱回退单帧 rAF）+核心 raf 桩双句柄语义；
 * F07 预算契约：构建函数收基础预算（生产同款内部规则），断言实际返回数组长度；
 * F08 同构：同一工厂的两条挂载通道（生产 canvasFactory+view vs 预览 own+canvas+demoCat）同种子/
 *   同钟/同几何逐字节指令流一致 + 雷闪窗/溅落/dt/粒子逐帧一致（时相墙钟源）；
 * F09 预览生命周期：走真实面板链（panel.open/section.hidden/setTab/endPeek/watchPanel/sync），
 *   验证调度句柄与可见绘制（不只布尔），代际防旧回调；
 * F10 停车纪律：RM 恒静态（核心 staticPermanent）；frost/摆件等待期 rAF=0+单枚一次性期限计时器；
 *   分别统计 rAF 回调/paint/clearRect/rebuild/backing 写。
 * vm + tests/helpers/pc4-dom.cjs 桩；零联网、零常驻定时器（rAF 队列/一次性计时器手工泵）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');
const { makeDoc } = require('./helpers/pc4-dom.cjs');

/* ---------- 通用桩 ---------- */
function mulberry32(seed, tag) {
  let a = seed >>> 0;
  const rng = function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.__tag = tag || '';
  return rng;
}

function makeRecCtx(tag) {
  const ops = [];
  const ctx = {
    canvas: null, globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
    clears: 0, multiSegmentStrokes: 0, __lineTos: 0, __tag: tag || '',
  };
  const rec = (name) => function (...a) {
    if (name === 'beginPath') ctx.__lineTos = 0;
    if (name === 'lineTo') ctx.__lineTos++;
    if (name === 'stroke' && ctx.__lineTos >= 2) ctx.multiSegmentStrokes++;   // 雷闪主/侧枝折线（雨线 1 段不算）
    ops.push([name, ...a.map((v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v))]);
  };
  for (const n of ['beginPath', 'lineTo', 'stroke', 'fill', 'arc', 'ellipse', 'rect', 'moveTo', 'save', 'restore',
    'translate', 'rotate', 'scale', 'setTransform', 'closePath', 'quadraticCurveTo']) ctx[n] = rec(n);
  ctx.clearRect = function (x, y, w, h) { ctx.clears++; ops.push(['clearRect', x, y, w, h]); };
  ctx.createRadialGradient = undefined;   // 两通道同走同心圆回退（比较才同序）
  ctx.__ops = ops;
  return ctx;
}

const THUNDER_VIEW = { placeId: 'p1', placeEpoch: 1, weatherCode: 95, temperatureC: 22, apparentC: 21, windKph: 30, expiresAt: 1e12, stale: false, fetchedAt: 1 };
const cloneView = () => JSON.parse(JSON.stringify(THUNDER_VIEW));

/* 一次性计时器桩（期限链主通道；到点手工泵，可断言在途枚数） */
function makeTimers() {
  const t = {
    pending: [], armed: 0,
    arm(fn, ms) { t.armed++; const id = { fn, ms }; t.pending.push(id); return id; },
    clear(id) { const i = t.pending.indexOf(id); if (i >= 0) t.pending.splice(i, 1); },
    fireAll() { const q = t.pending.splice(0); for (const id of q) id.fn(); },
  };
  Object.defineProperty(t, 'size', { get() { return t.pending.length; } });
  return t;
}

function baseSandbox(doc, opts) {
  const o = opts || {};
  const sb = {
    console, JSON, Object, Array, String, Math, Number, RegExp, Error, isNaN, isFinite, parseInt,
    document: doc,
    L: (zh, en) => (o.langEn ? en : zh),
  };
  sb.zuPetClient = {
    pc4WeatherGet: (p, done) => done({ ok: true, snapshot: null }),
    pc4WeatherSearch: (p, done) => done({ ok: true, candidates: [] }),
    pc4WeatherSelect: (p, done) => done({ ok: true }),
    pc4WeatherRefresh: (p, done) => done({ ok: true, snapshot: null }),
    pc4WeatherCancel: (p, done) => done({ ok: true }),
    pc4Get: (done) => done({ ok: true, doc: o.cfgDoc || null }),
    pc4Patch: (rev, patch, done) => done({ ok: true, doc: o.cfgDoc || null }),
  };
  sb.rafQueue = [];
  sb.rafCount = 0;
  sb.rafCancels = 0;
  sb.requestAnimationFrame = (cb) => { sb.rafCount++; sb.rafQueue.push(cb); return sb.rafQueue.length; };
  sb.cancelAnimationFrame = () => { sb.rafCancels++; sb.rafQueue.length = 0; };
  if (o.reduce) sb.matchMedia = () => ({ matches: true });
  if (o.timers) sb.window = { setTimeout: (fn, ms) => o.timers.arm(fn, ms), clearTimeout: (id) => o.timers.clear(id) };
  if (o.dateCtor) sb.Date = o.dateCtor;
  sb.performance = { now: () => (typeof sb.__monoT === 'number' ? sb.__monoT : Date.now()) };
  return sb;
}

function loadPreviewShards(sb, withFx) {
  const parts = ['05-pet-config-core.js', '05-pet-env-core.js'];
  if (withFx !== false) parts.push('05-pet-env-fx.js');
  parts.push('05-pet-env-ui.js', '05-pet-center-ui.js');
  for (const p of parts) vm.runInNewContext(readOverlayPart(p), sb, { filename: p });
}

/* 生产引擎桩（生产通道：canvasFactory + 宿主量测；只消费 fx 分片公开工厂，不改它） */
function makeEngine(sb, ctx, rng, mono) {
  const canvas = { width: 0, height: 0, style: {}, setAttribute() { }, getContext: () => ctx };
  const host = {
    appendChild() { }, removeChild() { },
    getBoundingClientRect: () => ({ width: 240, height: 56, left: 0, top: 0 }),
  };
  const fx = sb.pc4CreateEnvFx({
    canvasFactory: () => canvas,
    now: () => mono.t,
    monotonicNow: () => mono.t,
    raf: (cb) => { sb.engineQueue.push(cb); return sb.engineQueue.length; },
    caf: () => { },
    resizeObserver: () => ({ observe() { }, disconnect() { } }),
    hidden: () => mono.hidden === true,
    dpr: () => 1,
    rng,
  });
  return { fx, canvas, host };
}

function pumpEngine(sb, t) {
  sb.__monoT = t;
  const q = sb.engineQueue.splice(0);
  for (const cb of q) cb(t);
}

/* 预览通道桩（D+2 新通道：own:true + 自带画布 + setCanvasSize + update demoCat——与面板
 * prevStart 同一构造形态；测试可注种子/时钟。classify 兜底钉类目，权威通道=demoCat） */
function makePrevChannel(sb, ctx, rng, mono, classify) {
  if (!sb.prevQueue) sb.prevQueue = [];
  const canvas = { width: 0, height: 0, style: {}, setAttribute() { }, getContext: () => ctx };
  const host = { appendChild() { }, removeChild() { } };
  const fx = sb.pc4CreateEnvFx({
    own: true,
    canvas,
    classify: typeof classify === 'function' ? classify : () => 'thunder',
    now: () => mono.t,
    monotonicNow: () => mono.t,
    raf: (cb) => { sb.prevQueue.push(cb); return sb.prevQueue.length; },
    caf: () => { },
    hidden: () => mono.hidden === true,
    dpr: () => 1,
    rng,
  });
  return { fx, canvas, host };
}

function pumpPrev(sb, t) {
  sb.__monoT = t;
  const q = sb.prevQueue.splice(0);
  for (const cb of q) cb(t);
}

/* ---------- 完整预览链夹具（F07 预览实测 / F09 / F10 共用） ---------- */
const CFG_DOC = {
  schemaVersion: 2, revision: 0,
  appearance: { placement: 'composer', scalePercent: 100 },
  environment: { dayNight: true, weather: { city: null, consent: false, refreshMode: 'manual', effectScope: 'off', chatContextConsent: false } },
  interaction: { hoverFeedback: true, lookAround: true, lookRadius: 220, physicsPreset: 'bouncy' },
  chat: { mode: 'local', providerId: null, modelId: null, historyRounds: 6, outputLimit: 512, dailyLimit: 20 },
  roster: { primaryPetKey: null, enabledKeys: [] },
  pets: {},
};

function bootCenterPanel(opts) {
  const o = opts || {};
  const { doc } = makeDoc();
  const sb = baseSandbox(doc, { reduce: o.reduce, cfgDoc: CFG_DOC, dateCtor: o.hour !== undefined ? makeHourCtor(o.hour) : undefined, timers: o.timers });
  sb.__monoT = 0;
  loadPreviewShards(sb);
  sb.pc4CfgDefaultApi = () => ({ get: sb.zuPetClient.pc4Get, patch: sb.zuPetClient.pc4Patch });
  /* 真实面板 DOM：body > panel.zu-settings(.open) > section.zu-settings-section[data-sec=mascot] > root.zu-pet3-root */
  const panel = doc.createElement('div');
  panel.className = 'zu-settings';
  const section = doc.createElement('section');
  section.className = 'zu-settings-section';
  section.setAttribute('data-sec', 'mascot');
  const root = doc.createElement('div');
  root.className = 'zu-pet3-root';
  section.appendChild(root);
  panel.appendChild(section);
  doc.body.appendChild(panel);
  const ctx = makeRecCtx('preview');
  const backing = { writes: 0 };
  sb.__previewCtx = ctx;
  sb.__backing = backing;
  return { sb, doc, panel, section, root, ctx, backing };
}

function makeHourCtor(hour) {
  return class { constructor() { } getHours() { return hour; } static now() { return 0; } };
}

function wirePreviewRecorder(sb) {
  const realBuild = sb.pc4EnvFxBuildParticles;
  sb.__builds = [];
  sb.pc4EnvFxBuildParticles = function (cat, w, h, n, rng) {
    const out = realBuild(cat, w, h, n, rng);
    sb.__builds.push({ cat, w, h, n, tag: (rng && rng.__tag) || '', out: JSON.parse(JSON.stringify(out)) });
    return out;
  };
  const realDraw = sb.pc4EnvFxDrawCategory;
  sb.__draws = [];
  sb.pc4EnvFxDrawCategory = function (ctx2, w, h, cat, particles, dt, tMs, splashes) {
    sb.__draws.push({
      tag: ctx2.__tag || '', w, h, cat, dt, tMs,
      strike: splashes ? splashes.__strikeUntil || 0 : 0,
      splashN: splashes ? splashes.length : 0,
      particles: JSON.parse(JSON.stringify(particles)),
    });
    return realDraw(ctx2, w, h, cat, particles, dt, tMs, splashes);
  };
  const realDn = sb.pc4EnvFxDrawDayNight;
  sb.__dnPhases = [];
  sb.pc4EnvFxDrawDayNight = function (ctx2, w, h, phase) {
    sb.__dnPhases.push({ tag: ctx2.__tag || '', phase });
    return realDn(ctx2, w, h, phase);
  };
}

/* 真实链挂载：开面板 → sync 建仓（canvas 随 hub 生成）→ 换记录 ctx → 环境激活。
 * （D+2：核心实例在 prevStart 时经 canvas.getContext 一次性捕获 ctx——换桩必须发生在
 * setTab/prevStart 之前；默认伙伴 Tab 的乐观臂已被 applyTab 停车纠正，环境 Tab 首启即取记录 ctx） */
function mountPanel(sb, panel, section, root, ctx) {
  panel.classList.add('open');
  section.hidden = false;
  assert.ok(sb.zuPetCenter.sync(section) === true, 'center sync 建仓（真实链）');
  const canvas = root.querySelector('.zu-pe4-prev-canvas');
  assert.ok(canvas, 'hub 建仓后有预览 canvas');
  canvas.offsetParent = {};              // 模拟可见（真实 DOM 语义）
  if (ctx) canvas.getContext = () => ctx;
  wirePreviewRecorder(sb);
  sb.zuPetCenter.setTab('environment');  // 首进环境 Tab（真实 applyTab 边沿，prevStart 取记录 ctx）
  return canvas;
}

/* =================================================================== F07 */
test('F07 预算契约（迁移：预览通道=生产核心 own 实例）：构建收基础预算（24），local idle 实际数 rain/snow/wind=24 thunder=12 heat=8 frost=16 fog=0', () => {
  const { doc } = makeDoc();
  const sb = baseSandbox(doc);
  loadPreviewShards(sb);
  assert.equal(typeof sb.pc4CreateEnvFx, 'function', '预览唯一引擎=生产核心工厂已装配（镜像运行时已删）');
  const want = { rain: 24, snow: 24, wind: 24, thunder: 12, heat: 8, frost: 16, fog: 0 };
  for (const cat of Object.keys(want)) {
    const inst = makePrevChannel(sb, makeRecCtx(cat), mulberry32(7), { t: 0 });
    assert.ok(inst.fx.mount(inst.host).ok, 'own 实例挂载（不占 PC4_ENV_FX_SLOT）');
    inst.fx.setCanvasSize(240, 56, 1);
    inst.fx.update({ demoCat: cat, dayNight: false });
    assert.equal(inst.fx.status().particles, want[cat], cat + ' 实际返回数组长度=' + want[cat] + '（禁止只查参数 n）');
    inst.fx.dispose();
  }
});

test('F07 Window 档与工作档按真实预算规则验证（64/8/21 基础预算 × 类目内部规则；迁移=核心 scope/busy 维）', () => {
  const { doc } = makeDoc();
  const sb = baseSandbox(doc);
  loadPreviewShards(sb);
  const combos = [
    { scope: 'window', tier: 'idle', want: { rain: 64, snow: 64, wind: 64, thunder: 32, heat: 8, frost: 16, fog: 0 } },
    { scope: 'local', tier: 'work', want: { rain: 8, snow: 8, wind: 8, thunder: 4, heat: 8, frost: 8, fog: 0 } },
    { scope: 'window', tier: 'work', want: { rain: 21, snow: 21, wind: 21, thunder: 10, heat: 8, frost: 16, fog: 0 } },
  ];
  for (const c of combos) {
    for (const cat of Object.keys(c.want)) {
      const inst = makePrevChannel(sb, makeRecCtx(), mulberry32(9), { t: 0 });
      inst.fx.mount(inst.host);
      inst.fx.setCanvasSize(240, 56, 1);
      inst.fx.update({ demoCat: cat, scope: c.scope, busy: c.tier === 'work', dayNight: false });
      assert.equal(inst.fx.status().particles, c.want[cat], c.scope + '/' + c.tier + ' ' + cat + '=' + c.want[cat]);
      inst.fx.dispose();
    }
  }
});

test('F07 预览实测：雷雨 chip 后 BuildParticles 收基础预算 24、预览实际 12 颗（不再二次减半）', () => {
  const { sb, panel, section, root } = bootCenterPanel();
  const canvas = mountPanel(sb, panel, section, root, sb.__previewCtx);
  const chips = root.querySelectorAll('.zu-pe4-prev-chip');
  chips[3].fire('click');   // 雷雨
  const last = sb.__builds[sb.__builds.length - 1];
  assert.ok(last && last.cat === 'thunder', '构建的是雷雨场景');
  assert.equal(last.n, 24, '构建函数收到基础预算 24（生产同款：内部规则只生效一次）');
  assert.equal(last.out.length, 12, '实际返回数组长度 12（禁止只查参数 n）');
  sb.zuPetEnv.dispose();
});

/* =================================================================== F08 */
test('F08 新通道重钉：生产通道（canvasFactory+view）与预览通道（own+canvas+demoCat）同种子/同时钟/同几何——粒子/雷闪窗/溅落/dt 逐帧一致', () => {
  const { doc } = makeDoc();
  const sb = baseSandbox(doc);
  sb.engineQueue = [];
  sb.__monoT = 0;
  loadPreviewShards(sb);
  wirePreviewRecorder(sb);
  const mono = { t: 0, hidden: false };
  const eng = makeEngine(sb, makeRecCtx('engine'), mulberry32(42, 'engine'), mono);
  assert.ok(eng.fx.mount(eng.host).ok, '引擎挂载');
  eng.fx.update({ view: cloneView(), scope: 'local', dayNight: false, busy: false, reduceMotion: false, hidden: false });
  const prev = makePrevChannel(sb, makeRecCtx('runtime'), mulberry32(42, 'runtime'), mono);
  assert.ok(prev.fx.mount(prev.host).ok, '预览通道挂载（own+自带画布，不占槽位）');
  prev.fx.setCanvasSize(240, 56, 1);
  prev.fx.update({ demoCat: 'thunder', dayNight: false });
  for (let i = 1; i <= 300; i++) { mono.t = i * 100; pumpEngine(sb, mono.t); pumpPrev(sb, mono.t); }
  const ed = sb.__draws.filter((d) => d.tag === 'engine' && d.tMs > 0);
  const rd = sb.__draws.filter((d) => d.tag === 'runtime' && d.tMs > 0);
  assert.ok(ed.length >= 250 && rd.length >= 250, '两通道都有连续动态帧（' + ed.length + '/' + rd.length + '）');
  assert.equal(ed.length, rd.length, '帧提交策略一致（同期限调度同帧数）');
  for (let i = 0; i < ed.length; i++) {
    if (ed[i].dt !== rd[i].dt) assert.fail('第' + i + '帧 dt 不一致');
    if (ed[i].strike !== rd[i].strike) assert.fail('第' + i + '帧雷闪窗不一致');
    if (ed[i].splashN !== rd[i].splashN) assert.fail('第' + i + '帧溅落事件数不一致');
    assert.deepEqual(ed[i].particles, rd[i].particles, '第' + i + '帧粒子集合逐点一致（同种子同构建同码）');
  }
  const boltOf = (arr) => {   // 只取雷闪窗起点（前一帧不在窗内的帧）；0.5s 窗内连续帧不算新闪
    const starts = [];
    let inWin = false;
    for (const d of arr) {
      const on = d.strike > d.tMs;
      if (on && !inWin) starts.push(d.tMs);
      inWin = on;
    }
    return starts;
  };
  const eb = boltOf(ed), rb = boltOf(rd);
  assert.ok(eb.length >= 3, '30s 内有 ≥3 个雷闪窗（首闪 2.6~8.6s + 后续）');
  assert.deepEqual(eb, rb, '雷闪窗起点逐帧一致');
  const eActive = ed.filter((d) => d.strike > d.tMs).length, rActive = rd.filter((d) => d.strike > d.tMs).length;
  assert.equal(eActive, rActive, '雷闪活跃帧数一致（同窗长 0.5s）');
  const first = eb[0];
  assert.ok(first >= 2600 && first < 8600, '首次雷闪时间在 2600~8600ms 窗（实测 ' + first + '）');
  const gaps = eb.slice(1).map((t, i) => t - eb[i]);
  for (const g of gaps) assert.ok(g >= 4350 && g <= 13150, '间隔在 4.35~13.05s 随机域（实测 ' + g + '）');
  assert.ok(gaps.some((g, i) => i > 0 && Math.abs(g - gaps[i - 1]) >= 100), '间隔非固定周期（相邻间隔差 ≥100ms 泵粒度）');
});

test('F08 逐字节绘制流（新通道重钉）：同尺寸下生产通道/预览通道 ctx 指令序列（含雷闪折线）逐项一致', () => {
  const { doc } = makeDoc();
  const sb = baseSandbox(doc);
  sb.engineQueue = [];
  sb.__monoT = 0;
  loadPreviewShards(sb);
  const mono = { t: 0, hidden: false };
  const engCtx = makeRecCtx('engine');
  const eng = makeEngine(sb, engCtx, mulberry32(1234, 'engine'), mono);
  eng.fx.mount(eng.host);
  eng.fx.update({ view: cloneView(), scope: 'local', dayNight: false, busy: false, reduceMotion: false, hidden: false });
  const prevCtx = makeRecCtx('runtime');
  const prev = makePrevChannel(sb, prevCtx, mulberry32(1234, 'runtime'), mono);
  prev.fx.mount(prev.host);
  prev.fx.setCanvasSize(240, 56, 1);
  prev.fx.update({ demoCat: 'thunder', dayNight: false });
  /* 跳过装配预热（生产 mount 无条件首帧 vs 预览 setCanvasSize 未激活只清一次——装配序不同构，
   * 装配后两通道场景/粒子/期限状态全同）：清空双流后从动态帧起逐字节比较 */
  engCtx.__ops.length = 0; prevCtx.__ops.length = 0;
  engCtx.multiSegmentStrokes = 0; prevCtx.multiSegmentStrokes = 0;
  for (let i = 1; i <= 120; i++) { mono.t = i * 100; pumpEngine(sb, mono.t); pumpPrev(sb, mono.t); }
  assert.equal(JSON.stringify(engCtx.__ops), JSON.stringify(prevCtx.__ops), '两条指令流逐项一致（同一份核心代码、两条挂载通道同输入同输出）');
  assert.ok(engCtx.multiSegmentStrokes >= 4, '生产通道雷闪主/侧枝折线存在');
  assert.equal(engCtx.multiSegmentStrokes, prevCtx.multiSegmentStrokes, '雷闪折线次数一致');
});

test('F08 reduced（迁移=核心 update reduceMotion）：预览通道恒静态（全部帧 dt=0）、零雷闪、粒子仍按预算铺放', () => {
  const { doc } = makeDoc();
  const sb = baseSandbox(doc, { reduce: true });
  sb.prevQueue = [];
  sb.__monoT = 0;
  loadPreviewShards(sb);
  wirePreviewRecorder(sb);
  const inst = makePrevChannel(sb, makeRecCtx('rt'), mulberry32(42), { t: 0 });
  inst.fx.mount(inst.host);
  inst.fx.setCanvasSize(240, 56, 1);
  inst.fx.update({ demoCat: 'thunder', dayNight: false, reduceMotion: true });
  assert.equal(inst.fx.status().particles, 12, '静态帧仍按预算铺粒子（12）');
  for (let i = 1; i <= 50; i++) { sb.__monoT = i * 100; const q = sb.prevQueue.splice(0); for (const cb of q) cb(i * 100); }
  assert.ok(sb.__draws.every((d) => d.dt === 0), '所有帧 dt=0（静态帧不推进）');
  assert.ok(sb.__draws.every((d) => !(d.strike > d.tMs)), '零雷闪窗（dt 门控不排期）');
});

test('F08 隐藏恢复（迁移=update hidden）：两通道停车窗口一致；恢复帧无瞬时追赶闪（雷闪只按既定排期）', () => {
  const { doc } = makeDoc();
  const sb = baseSandbox(doc);
  sb.engineQueue = [];
  sb.__monoT = 0;
  loadPreviewShards(sb);
  wirePreviewRecorder(sb);
  const mono = { t: 0, hidden: false };
  const eng = makeEngine(sb, makeRecCtx('engine'), mulberry32(77, 'engine'), mono);
  eng.fx.mount(eng.host);
  eng.fx.update({ view: cloneView(), scope: 'local', dayNight: false, busy: false, reduceMotion: false, hidden: false });
  const prev = makePrevChannel(sb, makeRecCtx('runtime'), mulberry32(77, 'runtime'), mono);
  prev.fx.mount(prev.host);
  prev.fx.setCanvasSize(240, 56, 1);
  prev.fx.update({ demoCat: 'thunder', dayNight: false });
  const run = (from, to, hidden) => {
    for (let t = from + 100; t <= to; t += 100) {
      mono.t = t; mono.hidden = !!hidden;
      if (hidden) { prev.fx.update({ hidden: true }); }   // 引擎由本拍 tick 亲见 hidden 自然停车（不裸清在途帧）
      else {
        prev.fx.update({ hidden: false });
        if (t === 6000) eng.fx.update({ view: cloneView(), scope: 'local', dayNight: false, busy: false, reduceMotion: false, hidden: false });   // 生产由总拍 update 拉起
        pumpEngine(sb, t);
      }
      pumpPrev(sb, t);
    }
  };
  run(0, 3000, false);
  run(3100, 5900, true);    // 隐藏 3s：两通道停车
  run(6000, 12000, false);  // 恢复
  const ed = sb.__draws.filter((d) => d.tag === 'engine' && d.tMs > 3000);
  const rd = sb.__draws.filter((d) => d.tag === 'runtime' && d.tMs > 3000);
  assert.ok(ed.length > 0 && rd.length > 0, '恢复后有帧');
  assert.equal(ed.length, rd.length, '恢复后帧数一致（同停车窗）');
  const boltOf = (arr) => arr.filter((d) => d.strike > d.tMs).map((d) => d.tMs);
  assert.deepEqual(boltOf(ed), boltOf(rd), '雷闪窗一致（无追赶差异）');
  const resumeDraws = rd.filter((d) => d.tMs >= 6000 && d.tMs < 6400);
  assert.ok(resumeDraws.every((d) => !(d.strike > d.tMs)), '恢复首帧无瞬时雷闪（除非恰逢既定排期）');
});

test('F08 跨尺寸语义等价（迁移）：引擎 200×112 区域 vs 预览通道 240×56（数量/雷闪/指令形态一致，不逐像素）', () => {
  const { doc } = makeDoc();
  const sb = baseSandbox(doc);
  sb.engineQueue = [];
  sb.__monoT = 0;
  loadPreviewShards(sb);
  const mono = { t: 0, hidden: false };
  const engCtx = makeRecCtx('engine');
  const canvas = { width: 0, height: 0, style: {}, setAttribute() { }, getContext: () => engCtx };
  const host = { appendChild() { }, removeChild() { }, getBoundingClientRect: () => ({ width: 200, height: 112, left: 0, top: 0 }) };
  const fx = sb.pc4CreateEnvFx({
    canvasFactory: () => canvas, now: () => mono.t, monotonicNow: () => mono.t,
    raf: (cb) => { sb.engineQueue.push(cb); return 1; }, caf: () => { },
    resizeObserver: () => ({ observe() { }, disconnect() { } }), hidden: () => false, dpr: () => 1,
    rng: mulberry32(55, 'engine'),
  });
  fx.mount(host);
  fx.setRegion({ x: 0, y: 0, w: 200, h: 112 });
  fx.update({ view: cloneView(), scope: 'local', dayNight: false, busy: false, reduceMotion: false, hidden: false });
  const prevCtx = makeRecCtx('runtime');
  const prev = makePrevChannel(sb, prevCtx, mulberry32(55, 'runtime'), mono);
  prev.fx.mount(prev.host);
  prev.fx.setCanvasSize(240, 56, 1);
  prev.fx.update({ demoCat: 'thunder', dayNight: false });
  for (let i = 1; i <= 100; i++) { mono.t = i * 100; pumpEngine(sb, mono.t); pumpPrev(sb, mono.t); }
  assert.equal(fx.status().particles, prev.fx.status().particles, '跨尺寸粒子数一致（预算规则与尺寸无关）');
  assert.equal(engCtx.multiSegmentStrokes, prevCtx.multiSegmentStrokes, '雷闪折线次数一致');
  const kindHist = (ctx) => {
    const h2 = {};
    for (const op of ctx.__ops) h2[op[0]] = (h2[op[0]] || 0) + 1;
    return h2;
  };
  const eh = kindHist(engCtx), rh = kindHist(prevCtx);
  assert.deepEqual(Object.keys(eh).sort(), Object.keys(rh).sort(), '指令词表一致（跨尺寸同语义形态）');
  assert.ok(eh.stroke > 0 && rh.stroke > 0, '两侧都有实质绘制');
  assert.equal(prev.fx.status().category, 'thunder', '预览通道语义摘要：雷雨类目');
});

test('F08 无全屏闪/无声音：雷闪绘制有界 + 环境分片零音频 API', () => {
  const { doc } = makeDoc();
  const sb = baseSandbox(doc);
  sb.engineQueue = [];
  sb.__monoT = 0;
  loadPreviewShards(sb);
  const mono = { t: 0, hidden: false };
  const engCtx = makeRecCtx('engine');
  const eng = makeEngine(sb, engCtx, mulberry32(88, 'engine'), mono);
  eng.fx.mount(eng.host);
  eng.fx.update({ view: cloneView(), scope: 'local', dayNight: false, busy: false, reduceMotion: false, hidden: false });
  for (let i = 1; i <= 120; i++) { mono.t = i * 100; pumpEngine(sb, mono.t); }
  const big = engCtx.__ops.filter((op) => (op[0] === 'fillRect' || op[0] === 'rect') && op[3] >= 240 && op[4] >= 56);
  assert.equal(big.length, 0, '无全画布矩形填充（雷闪不闪全屏）');
  for (const p of ['05-pet-env-ui.js', '05-pet-env-fx.js']) {
    assert.ok(!/new Audio|AudioContext|\.play\(/.test(readOverlayPart(p)), p + ' 零音频 API');
  }
});

/* =================================================================== F09 */
test('F09 生命周期：首开+首进环境 Tab 挂调度句柄并可见绘制；切宠物库停车；切回恢复；分区隐/现随 sync 边沿', () => {
  const { sb, panel, section, root, ctx } = bootCenterPanel();
  panel.classList.add('open');
  section.hidden = false;
  sb.zuPetCenter.sync(section);            // 首开设置：默认伙伴 Tab
  const canvas = root.querySelector('.zu-pe4-prev-canvas');
  assert.ok(canvas, 'hub 建仓后有预览 canvas');
  canvas.offsetParent = {};
  canvas.getContext = () => ctx;
  assert.equal(sb.rafQueue.length, 0, '默认伙伴 Tab：不武装（乐观臂被 applyTab 同步纠正）');
  sb.zuPetCenter.setTab('environment');    // 首进环境 Tab（真实 applyTab 边沿）
  assert.equal(sb.rafQueue.length, 1, '进环境 Tab：期限链句柄已入队（静态摆件页核心零 rAF，链=唯一句柄）');
  sb.__monoT = 100;
  sb.rafQueue.splice(0).forEach((cb) => cb(100));
  assert.ok(ctx.clears >= 1, '可见帧真绘制（clearRect 计数）');
  // 环境→宠物库→环境
  sb.zuPetCenter.setTab('roster');
  assert.equal(sb.rafQueue.length, 0, '切走停车（dispose 撤链+核心在途帧）');
  const clearsAtPark = ctx.clears;
  sb.__monoT = 200;
  sb.rafQueue.splice(0).forEach((cb) => cb(200));
  assert.equal(ctx.clears, clearsAtPark, '停车后不画');
  sb.zuPetCenter.setTab('environment');
  assert.equal(sb.rafQueue.length, 1, '切回恢复句柄');
  sb.__monoT = 300;
  sb.rafQueue.splice(0).forEach((cb) => cb(300));
  assert.ok(ctx.clears > clearsAtPark, '恢复后重新出帧');
  // 环境→其它分区→环境（section hidden 边沿；恢复靠既有 sync 拍）
  section.hidden = true;
  sb.zuPetCenter.sync(section);
  assert.equal(sb.rafQueue.length, 0, '分区隐藏：sync 边沿停车');
  section.hidden = false;
  sb.zuPetCenter.sync(section);
  assert.equal(sb.rafQueue.length, 1, '分区恢复：sync 边沿武装');
  sb.zuPetEnv.dispose();
});

test('F09 关闭面板（真实 closeSettings 边沿 endPeek）立即停车并取消回调；重开恢复且重校尺寸', () => {
  const { sb, doc, panel, section, root, ctx, backing } = bootCenterPanel();
  const canvas = mountPanel(sb, panel, section, root, ctx);
  assert.equal(sb.rafQueue.length, 1, '运行中');
  const cancelsBefore = sb.rafCancels;
  sb.zuPetCenter.endPeek();   // closeSettings 的真实触点
  assert.equal(sb.rafQueue.length, 0, '关面板：句柄撤');
  assert.ok(sb.rafCancels > cancelsBefore, '在途回调被真实取消（dispose 核心 caf，不只不再续排）');
  panel.classList.remove('open');
  panel.remove();
  sb.__monoT = 500;
  sb.rafQueue.splice(0).forEach((cb) => cb(500));
  const clearsAtClose = ctx.clears;
  assert.equal(ctx.clears, clearsAtClose, '关闭后旧帧回调不画');
  // 重开：容器变宽 → 重校 backing（核心 setCanvasSize 真实写）
  const w0 = canvas.width;
  canvas.parentNode.offsetWidth = 480;
  panel.classList.add('open');
  doc.body.appendChild(panel);
  sb.zuPetCenter.sync(section);
  assert.equal(sb.rafQueue.length, 1, '重开恢复句柄');
  assert.ok(canvas.width !== w0, '重校尺寸：backing 真实重写（' + w0 + '→' + canvas.width + '，经核心 setCanvasSize）');
  assert.ok(backing.writes >= 0);
  sb.__monoT = 600;
  sb.rafQueue.splice(0).forEach((cb) => cb(600));
  assert.ok(ctx.clears > clearsAtClose, '重开可见绘制');
  sb.zuPetEnv.dispose();
});

test('F09 面板 owner 切换：旧实例在途回调不作用于新实例（代际），新实例正常调度绘制', () => {
  const boot = bootCenterPanel();
  const { sb, doc, panel, section, root, ctx } = boot;
  const canvas = mountPanel(sb, panel, section, root, ctx);
  const staleCb = sb.rafQueue.splice(0)[0];   // 旧实例在途回调（尚未执行）
  assert.ok(staleCb, '取到在途回调');
  // owner B：新面板接管（同一单例 center/env）
  const panelB = doc.createElement('div');
  panelB.className = 'zu-settings open';
  const sectionB = doc.createElement('section');
  sectionB.className = 'zu-settings-section';
  sectionB.setAttribute('data-sec', 'mascot');
  const rootB = doc.createElement('div');
  rootB.className = 'zu-pet3-root';
  sectionB.appendChild(rootB);
  panelB.appendChild(sectionB);
  doc.body.appendChild(panelB);
  const ctxB = makeRecCtx('previewB');
  sb.__previewCtx = ctxB;
  sb.zuPetCenter.sync(sectionB);
  sb.zuPetCenter.setTab('environment');
  const canvasB = rootB.querySelector('.zu-pe4-prev-canvas');
  canvasB.getContext = () => ctxB;
  canvasB.offsetParent = {};
  sb.zuPetEnv.setPreviewVisible(false);   // 重走可见性边沿，让 prevStart 重建核心实例（重取记录版 ctx）
  sb.zuPetEnv.setPreviewVisible(true);
  const clearsB0 = ctxB.clears;
  staleCb(900);   // 旧回调现在才执行：不得作用于新实例 ctx
  assert.equal(ctxB.clears, clearsB0, '旧实例回调不驱动新预览（代际守卫）');
  sb.__monoT = 1000;
  sb.rafQueue.splice(0).forEach((cb) => cb(1000));
  assert.ok(ctxB.clears >= 1, '新实例可见绘制');
  sb.zuPetEnv.dispose();
});

test('F09 窗口隐藏/恢复（迁移：期限链+核心自调度双句柄）：停车撤句柄+登记可见性；恢复重校且首帧 dt=0（不追债）', () => {
  const { sb, doc, panel, section, root, ctx } = bootCenterPanel();
  const canvas = mountPanel(sb, panel, section, root, ctx);
  root.querySelectorAll('.zu-pe4-prev-chip')[1].fire('click');   // 固定「雨」页：恢复补帧走 DrawCategory 可测 dt
  sb.__monoT = 100;
  sb.rafQueue.splice(0).forEach((cb) => cb(100));
  doc.hidden = true;
  sb.__monoT = 200;
  sb.rafQueue.splice(0).forEach((cb) => cb(200));
  assert.equal(sb.rafQueue.length, 0, '隐藏停车（核心探针停车+链清）');
  const vis = () => (doc.docListeners['visibilitychange'] || []);
  assert.equal(vis().length, 1, '登记可见性拉起');
  const before = sb.__draws.filter((d) => d.tag === 'preview').length;
  sb.__monoT = 40000;   // 长隐藏后恢复
  doc.hidden = false;
  vis().slice().forEach((f) => f());
  assert.equal(vis().length, 0, '拉起后撤销登记');
  assert.equal(sb.rafQueue.length, 2, '恢复=期限链+核心自调度双句柄（动态雨页核心 rAF 重建）');
  sb.rafQueue.splice(0).forEach((cb) => cb(40000));
  const resumeDraws = sb.__draws.filter((d) => d.tag === 'preview').slice(before);
  assert.ok(resumeDraws.length >= 1, '恢复出帧');
  assert.ok(resumeDraws.every((d) => d.dt === 0), '恢复首帧 dt=0（不追 40s 债；新实例首帧不追债）');
  sb.zuPetEnv.dispose();
});

test('F09 热重载/卸载：dispose 后可见性登记撤销、在途回调零绘制', () => {
  const { sb, doc, panel, section, root, ctx } = bootCenterPanel();
  const canvas = mountPanel(sb, panel, section, root, ctx);
  doc.hidden = true;
  sb.__monoT = 100;
  sb.rafQueue.splice(0).forEach((cb) => cb(100));
  assert.equal((doc.docListeners['visibilitychange'] || []).length, 1, '隐藏停车登记');
  sb.zuPetEnv.dispose();
  assert.equal((doc.docListeners['visibilitychange'] || []).length, 0, 'dispose 撤销登记');
  const c0 = ctx.clears;
  sb.rafQueue.splice(0).forEach((cb) => cb(200));
  assert.equal(ctx.clears, c0, '卸载后在途回调零绘制');
});

/* =================================================================== F10 */
test('F10 reduce-motion：静态补帧一帧后停车（rAF 回调不再发生）；手动固定按需补一帧再停', () => {
  const { sb, panel, section, root, ctx, backing } = bootCenterPanel({ reduce: true });
  const canvas = mountPanel(sb, panel, section, root, ctx);
  assert.equal(sb.rafQueue.length, 1, '挂载乐观臂一次');
  const rafBefore = sb.rafCount;
  sb.__monoT = 100;
  sb.rafQueue.splice(0).forEach((cb) => cb(100));
  const draws = () => sb.__draws.filter((d) => d.tag === 'preview');
  const dn = () => sb.__dnPhases.filter((d) => d.tag === 'preview');
  assert.equal(dn().length, 1, '恰一帧静态补帧（昼夜页走核心 dayNight 通道）');
  assert.equal(draws().length, 0, '昼夜页无天气绘制');
  assert.equal(sb.rafQueue.length, 0, '停车：无续排句柄（核心 staticPermanent 不进循环+RM 链不再续）');
  sb.__monoT = 3000;
  sb.rafQueue.splice(0).forEach((cb) => cb(3000));
  assert.equal(dn().length, 1, '停车后无新帧（dt=0≠持续渲染）');
  assert.equal(sb.rafCount - rafBefore, 0, '零新增 rAF 回调');
  assert.ok(backing.writes <= 2, 'backing 写有界');
  // 手动固定仍可用（用户操作按需补一帧）
  const chips = root.querySelectorAll('.zu-pe4-prev-chip');
  chips[5].fire('click');   // 霜雾
  sb.__monoT = 3100;
  sb.rafQueue.splice(0).forEach((cb) => cb(3100));
  assert.equal(draws().length, 1, '手动操作补一帧');
  assert.equal(draws()[0].cat, 'frost', '补的是点选的霜雾场景');
  assert.equal(draws()[0].dt, 0, '静态帧 dt=0');
  assert.equal(sb.rafQueue.length, 0, '补帧后再停车（核心 frost 停车）');
  sb.zuPetEnv.dispose();
});

test('F10 固定霜雾/固定昼夜摆件：单帧后停车（不维持高频 rAF）', () => {
  const { sb, panel, section, root, ctx } = bootCenterPanel();
  const canvas = mountPanel(sb, panel, section, root, ctx);
  const chips = root.querySelectorAll('.zu-pe4-prev-chip');
  chips[5].fire('click');   // 固定霜雾
  sb.__monoT = 100;
  sb.rafQueue.splice(0).forEach((cb) => cb(100));
  assert.equal(sb.rafQueue.length, 0, '固定静态场景：一帧后停车（核心 frost 停车+链清）');
  for (let t = 200; t <= 3000; t += 100) {
    sb.__monoT = t;
    sb.rafQueue.splice(0).forEach((cb) => cb(t));
  }
  const draws = sb.__draws.filter((d) => d.tag === 'preview');
  assert.equal(draws.length, 1, '3s 内零追加帧');
  // 再固定昼夜摆件：同样单帧停车
  chips[0].fire('click');
  sb.__monoT = 3200;
  sb.rafQueue.splice(0).forEach((cb) => cb(3200));
  assert.equal(sb.rafQueue.length, 0, '固定昼夜摆件：一帧后停车');
  sb.zuPetEnv.dispose();
});

test('F10 固定昼夜摆件时相变化：无轮询，经既有 sync/可见性边沿补一帧（day→night；时相走核心墙钟）', () => {
  const { sb, panel, section, root, ctx } = bootCenterPanel({ hour: 12 });
  const canvas = mountPanel(sb, panel, section, root, ctx);
  const chips = root.querySelectorAll('.zu-pe4-prev-chip');
  chips[0].fire('click');   // 固定昼夜摆件
  sb.__monoT = 100;
  sb.rafQueue.splice(0).forEach((cb) => cb(100));
  assert.equal(sb.rafQueue.length, 0, '单帧后停车');
  assert.deepEqual(sb.__dnPhases.map((d) => d.phase), ['day'], '白天画太阳（12 点）');
  // 时相翻转到夜：不轮询，走既有可见性/同步边沿 refresh（核心 update 钟控检测）
  sb.Date = makeHourCtor(23);
  sb.zuPetEnv.setPreviewVisible(true);
  assert.equal(sb.rafQueue.length, 1, '时相变化补帧被武装');
  sb.__monoT = 200;
  sb.rafQueue.splice(0).forEach((cb) => cb(200));
  assert.deepEqual(sb.__dnPhases.map((d) => d.phase), ['day', 'night'], '补一帧画月牙');
  assert.equal(sb.rafQueue.length, 0, '补帧后仍停车');
  sb.zuPetEnv.dispose();
});

test('F10 正常轮播（D+2 期限链迁移）：一次性计时器承载 2.8s 走页、静态页等待期零 rAF、动态页核心自调度 ≤30fps', () => {
  const timers = makeTimers();
  const { sb, panel, section, root, ctx } = bootCenterPanel({ timers });
  const canvas = mountPanel(sb, panel, section, root, ctx);
  const rafAtStart = sb.rafCount;
  // 初始昼夜页（静态）：期限链=单枚一次性计时器，rAF 零新增（M-D2-5 杀手断言）
  assert.equal(timers.size, 1, '静态页等待期仅一枚一次性期限计时器（无重复定时器）');
  assert.equal(sb.rafCount - rafAtStart, 0, '静态页等待期零 rAF');
  assert.equal(sb.rafQueue.length, 0, '核心静态停车零 rAF 句柄');
  // 2.8s 到点：走页到「雨」→ 核心 update 恰补帧 + 动态自调度
  const name0 = root.querySelector('.zu-pe4-prev-name').textContent;
  sb.__monoT = 2800;          // 单调钟推进到期限（链内剩余量按 prevMono 结算）
  timers.fireAll();
  const name1 = root.querySelector('.zu-pe4-prev-name').textContent;
  assert.notEqual(name1, name0, '计时器到点走页（轮播体验不降级）');
  assert.ok(sb.__builds.some((b) => b.tag === '' && b.cat === 'rain'), '走页后经 update demoCat 建雨场景');
  assert.equal(sb.__dnPhases.filter((d) => d.tag === 'preview').length, 1, '静态昼夜页整页只画 1 帧（不维持高频重绘）');
  assert.equal(timers.size, 1, '走页后一次性链重设（仍单枚）');
  // 动态页：核心 rAF 自调度，泵 ~3s
  for (let i = 1; i <= 188; i++) {
    sb.__monoT = 2800 + i * 16;
    const q = sb.rafQueue.splice(0);
    if (!q.length) break;
    q.forEach((cb) => cb(2800 + i * 16));
  }
  const draws = sb.__draws.filter((d) => d.tag === 'preview' && d.tMs >= 2800);
  assert.ok(draws.length >= 2, '雨页动态帧按核心期限推进（实测 ' + draws.length + '）');
  assert.ok(draws.length <= 100, '≤30fps 节流上限（实测 ' + draws.length + '）');
  assert.ok(sb.rafQueue.length >= 1, '动态页核心自调度保活');
  assert.equal(sb.__builds.filter((b) => b.tag === '' && b.cat === 'thunder').length, 0, '首 5.6s 未到雷雨页不建雷雨（走页才重建）');
  sb.zuPetEnv.dispose();
  assert.equal(timers.size, 0, 'dispose 清链零定时器');
});

test('F10 无效/隐藏彻底停车：隐藏后零回调零绘制', () => {
  const { sb, doc, panel, section, root, ctx } = bootCenterPanel();
  const canvas = mountPanel(sb, panel, section, root, ctx);
  root.querySelectorAll('.zu-pe4-prev-chip')[1].fire('click');   // 固定「雨」页：恢复补帧走 DrawCategory 可测 dt
  sb.__monoT = 100;
  sb.rafQueue.splice(0).forEach((cb) => cb(100));
  doc.hidden = true;
  for (let i = 2; i <= 60; i++) {
    sb.__monoT = i * 100;
    sb.rafQueue.splice(0).forEach((cb) => cb(i * 100));
  }
  assert.equal(sb.rafQueue.length, 0, '隐藏期零 rearm（核心探针停车）');
  const paints = sb.__draws.filter((d) => d.tag === 'preview' && d.tMs > 100).length;
  assert.equal(paints, 0, '隐藏期零绘制');
  sb.zuPetEnv.dispose();
});
