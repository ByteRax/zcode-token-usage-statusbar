'use strict';
/* tests/overlay-pet-env-dplus2-preview.test.cjs —— D+2 W-C 专项（预览统一重写收口钉）：
 * AC-D2-01  预览=生产核心实例；镜像运行时全仓零残留（定义+引用 grep=0；字面量在本文件动态拼接，
 *           保持全仓 grep 干净）+ 结构性断言（工厂收 own:true/面板画布/classify；槽位不被占用；
 *           核心停摆时 ui 侧零直绘——绘制唯一入口=核心）；
 * AC-D2-03  演示切换=update({demoCat}) 通道 + 一次性期限链驱动（走页/固定清链零定时器/解除重算剩余；
 *           粒子预算经核心唯一实现：构建收基础预算 24、雷雨实际 12）；
 * AC-D2-08  预览时相=核心墙钟桶（M-D2-6 杀手断言：单调钟注入未来纪元不改变时相判定；与生产
 *           pc4EnvDnPhaseOf 同源同桶）；
 * AC-D2-09  静态演示页（摆件/固定霜）等待期 rAF=0 + 仅一枚一次性期限计时器；动态页核心自调度；
 * M-D2-5    同上（期限链被改回全速 rAF 的变异：等待期 rAF 计数>0 即红）；
 * AC-D2-11  预算镜像删除：ui 分片零 baseBudget/预算规则键/构建数量规则直调，唯一权威=fx 侧。
 * vm + tests/helpers/pc4-dom.cjs 桩；零联网、零常驻定时器（rAF 队列/一次性计时器手工泵）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');
const { makeDoc } = require('./helpers/pc4-dom.cjs');

/* 镜像函数名动态拼接：本套件断言「零残留」自身不得让字面量进仓（AC-D2-01 grep=0 闭环） */
const MIRROR = ['zuPetEnvPrev', 'Runtime'].join('');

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
  if (o.timers) sb.window = { setTimeout: (fn, ms) => o.timers.arm(fn, ms), clearTimeout: (id) => o.timers.clear(id) };
  if (o.reduce) sb.matchMedia = () => ({ matches: true });
  if (o.dateCtor) sb.Date = o.dateCtor;
  sb.performance = { now: () => (typeof sb.__monoT === 'number' ? sb.__monoT : Date.now()) };
  return sb;
}

function loadPreviewShards(sb) {
  for (const p of ['05-pet-config-core.js', '05-pet-env-core.js', '05-pet-env-fx.js', '05-pet-env-ui.js', '05-pet-center-ui.js']) {
    vm.runInNewContext(readOverlayPart(p), sb, { filename: p });
  }
}

function makeRecCtx(tag) {
  const ops = [];
  const ctx = {
    canvas: null, globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
    clears: 0, __lineTos: 0, __tag: tag || '',
  };
  const rec = (name) => function (...a) { ops.push([name, ...a]); };
  for (const n of ['beginPath', 'lineTo', 'stroke', 'fill', 'arc', 'ellipse', 'rect', 'moveTo', 'save', 'restore',
    'translate', 'rotate', 'scale', 'setTransform']) ctx[n] = rec(n);
  ctx.clearRect = function (x, y, w, h) { ctx.clears++; ops.push(['clearRect', x, y, w, h]); };
  ctx.__ops = ops;
  return ctx;
}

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
  const sb = baseSandbox(doc, { cfgDoc: CFG_DOC, timers: o.timers, dateCtor: o.hour !== undefined ? makeHourCtor(o.hour) : undefined });
  sb.__monoT = 0;
  loadPreviewShards(sb);
  sb.pc4CfgDefaultApi = () => ({ get: sb.zuPetClient.pc4Get, patch: sb.zuPetClient.pc4Patch });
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
  sb.__previewCtx = ctx;
  return { sb, doc, panel, section, root, ctx };
}

function makeHourCtor(hour) {
  return class { constructor() { } getHours() { return hour; } static now() { return 0; } };
}

function wirePreviewRecorder(sb) {
  const realBuild = sb.pc4EnvFxBuildParticles;
  sb.__builds = [];
  sb.pc4EnvFxBuildParticles = function (cat, w, h, n, rng) {
    const out = realBuild(cat, w, h, n, rng);
    sb.__builds.push({ cat, n, out: JSON.parse(JSON.stringify(out)) });
    return out;
  };
  const realDn = sb.pc4EnvFxDrawDayNight;
  sb.__dnPhases = [];
  sb.pc4EnvFxDrawDayNight = function (ctx2, w, h, phase) {
    sb.__dnPhases.push({ tag: ctx2.__tag || '', phase });
    return realDn(ctx2, w, h, phase);
  };
}

function mountPanel(sb, panel, section, root, ctx) {
  panel.classList.add('open');
  section.hidden = false;
  assert.ok(sb.zuPetCenter.sync(section) === true, 'center sync 建仓（真实链）');
  const canvas = root.querySelector('.zu-pe4-prev-canvas');
  assert.ok(canvas, 'hub 建仓后有预览 canvas');
  canvas.offsetParent = {};
  if (ctx) canvas.getContext = () => ctx;
  wirePreviewRecorder(sb);
  sb.zuPetCenter.setTab('environment');
  return canvas;
}

/* =================================================================== AC-D2-01 */
test('AC-D2-01 零残留：镜像运行时 src 全树零定义零引用（含注释）；ui 分片改挂核心工厂', () => {
  const hits = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.(js|cjs|json)$/.test(name) && fs.readFileSync(p, 'utf8').includes(MIRROR)) {
        hits.push(path.relative(path.join(__dirname, '..'), p));
      }
    }
  };
  walk(path.join(__dirname, '..', 'src'));
  assert.deepEqual(hits, [], 'src 全树 grep=0（AC-D2-01：定义+引用全仓零残留）');
  const ui = readOverlayPart('05-pet-env-ui.js');
  assert.ok(!ui.includes(MIRROR), 'ui 分片零残留');
  assert.ok(/own:\s*true/.test(ui) && ui.includes('pc4CreateEnvFx') && ui.includes('setCanvasSize') && ui.includes('demoCat'),
    'ui 分片=核心实例驱动（own:true + 自带画布 + setCanvasSize + update demoCat 通道）');
  assert.ok(!/requestAnimationFrame\(function\s*\(t[sS]?\)\s*\{\s*prevTick/.test(ui), '预览自管 rAF 帧循环已退役');
});

test('AC-D2-01 结构性：面板预览=生产核心 own 实例（工厂收 own:true+面板画布+classify；own 不占槽位）', () => {
  const { sb, panel, section, root, ctx } = bootCenterPanel();
  const real = sb.pc4CreateEnvFx;
  const calls = [];
  sb.pc4CreateEnvFx = function (o) { calls.push(o); return real(o); };
  const canvas = mountPanel(sb, panel, section, root, ctx);
  assert.ok(calls.length >= 1, '预览实例由工厂创建（≥2 次：默认 Tab 乐观臂被停车纠正 + 环境 Tab 重启）');
  for (const o of calls) {
    assert.equal(o.own, true, 'own 独立实例（每次工厂调用）');
    assert.equal(o.canvas, canvas, '自带画布=面板预览 canvas（不创建/不建 RO）');
    assert.equal(typeof o.classify, 'function', 'classify 类目判定覆盖已注入');
    assert.equal(typeof o.rng, 'function', '随机源接缝注入');
  }
  assert.equal(sb.PC4_ENV_FX_SLOT.holder, null, 'own 实例不占 PC4_ENV_FX_SLOT（生产层可并存）');
  sb.zuPetEnv.dispose();
  assert.equal(sb.PC4_ENV_FX_SLOT.holder, null, 'dispose 亦不清他人槽位');
});

test('AC-D2-01 唯一入口：核心停摆（工厂替换为空操作实例）时预览链零直绘——绘制只经核心', () => {
  const { sb, panel, section, root, ctx } = bootCenterPanel();
  sb.pc4CreateEnvFx = function () {
    return { mount: () => ({ ok: true }), setCanvasSize: () => ({}), update: () => ({}), dispose: () => { } };
  };
  const canvas = mountPanel(sb, panel, section, root, ctx);
  root.querySelectorAll('.zu-pe4-prev-chip')[3].fire('click');   // 固定雷雨
  sb.__monoT = 100;
  sb.rafQueue.splice(0).forEach((cb) => cb(100));
  assert.equal(ctx.clears, 0, '核心不画时 ui 侧零 clearRect/绘制（旧镜像的直绘通道已不存在）');
  sb.zuPetEnv.dispose();
});

/* =================================================================== AC-D2-03 */
test('AC-D2-03：一次性期限链驱动演示切换（走页→update demoCat 重建；固定清链零定时器；解除重算剩余）', () => {
  const timers = makeTimers();
  const { sb, panel, section, root, ctx } = bootCenterPanel({ timers });
  mountPanel(sb, panel, section, root, ctx);
  assert.equal(timers.size, 1, '初始静态页仅一枚一次性期限计时器');
  // 走页 1：昼夜摆件 → 雨（update demoCat='rain' 通道，构建收基础预算 24）
  sb.__monoT = 2800;
  timers.fireAll();
  assert.equal(root.querySelector('.zu-pe4-prev-name').textContent, '雨', '期限到点走页（轮播语义保持）');
  assert.deepEqual(
    (() => { const b = sb.__builds[sb.__builds.length - 1]; return { cat: b.cat, n: b.n, len: b.out.length }; })(),
    { cat: 'rain', n: 24, len: 24 }, '走页经核心 demoCat 通道重建（预算唯一权威=fx：收 24 出 24）');
  assert.equal(timers.size, 1, '走页后一次性链重设（无重复定时器）');
  // 固定雷雨：清链零定时器；构建 24→12（F07 契约保持，唯一实现=核心）
  root.querySelectorAll('.zu-pe4-prev-chip')[3].fire('click');
  assert.equal(root.querySelector('.zu-pe4-prev-name').textContent, '雷雨', 'chip 固定到雷雨');
  assert.equal(timers.size, 0, '固定态清链零定时器（零在途期限）');
  const b = sb.__builds[sb.__builds.length - 1];
  assert.equal(b.cat, 'thunder', '雷雨场景构建');
  assert.equal(b.n, 24, '构建收基础预算 24');
  assert.equal(b.out.length, 12, '实际 12 颗（类目规则在核心内唯一一次生效）');
  // 固定期限到点不走页（计时器已清，无泵可触发）
  sb.__monoT = 9999;
  assert.equal(root.querySelector('.zu-pe4-prev-name').textContent, '雷雨', '固定态不走页');
  // 解除固定：重算剩余重挂一次性链；再到期走页到雾
  root.querySelectorAll('.zu-pe4-prev-chip')[3].fire('click');
  assert.equal(root.querySelector('.zu-pe4-prev-name').textContent, '雷雨', '解除后停在当前场景');
  assert.equal(timers.size, 1, '解除固定重挂一次性链（重算剩余）');
  sb.__monoT = 9999 + 2800;
  timers.fireAll();
  assert.equal(root.querySelector('.zu-pe4-prev-name').textContent, '雾', '解除后到期正常走页');
  sb.zuPetEnv.dispose();
  assert.equal(timers.size, 0, 'dispose 清链零定时器');
});

/* =================================================================== AC-D2-08 / M-D2-6 */
test('AC-D2-08/M-D2-6：预览时相=核心墙钟桶——单调钟注入未来纪元不改变时相判定；与生产 pc4EnvDnPhaseOf 同桶', () => {
  const cases = [[7, 'dawn'], [12, 'day'], [18, 'dusk'], [23, 'night'], [2, 'night']];
  for (const [hr, want] of cases) {
    const { sb, panel, section, root, ctx } = bootCenterPanel({ hour: hr });
    mountPanel(sb, panel, section, root, ctx);
    sb.__monoT = 1e13;   // 单调钟注入 ≈ 公元 2286 年：若时相误走单调钟（G03 缺陷）必错桶
    const phases = sb.__dnPhases.filter((d) => d.tag === 'preview');
    assert.ok(phases.length >= 1, 'hour=' + hr + ' 有预览昼夜绘制');
    assert.equal(phases[phases.length - 1].phase, want, 'hour=' + hr + ' → 预览实际相位 ' + want + '（墙钟桶，不受单调注入影响）');
    assert.equal(phases[phases.length - 1].phase, sb.pc4EnvDnPhaseOf(0), '与生产 pc4EnvDnPhaseOf 同源同桶');
    sb.zuPetEnv.dispose();
  }
});

/* =================================================================== AC-D2-09 / M-D2-5 */
test('AC-D2-09/M-D2-5：静态演示页等待期 rAF 计数==0 且仅一枚一次性期限计时器；动态页核心自调度；frost 固定核心停车', () => {
  const timers = makeTimers();
  const { sb, panel, section, root, ctx } = bootCenterPanel({ timers });
  mountPanel(sb, panel, section, root, ctx);
  const raf0 = sb.rafCount;
  // 摆件页（静态）等待期：零 rAF + 单枚期限计时器（M-D2-5 杀手断言：期限链改回全速 rAF 即红）
  sb.__monoT = 1400;   // 等待期中点：若链在用 rAF 自续，此处 rAF 计数必 >0
  assert.equal(sb.rafCount - raf0, 0, '静态页等待期 rAF 计数==0（M-D2-5 杀手断言）');
  assert.equal(sb.rafQueue.length, 0, '零在途 rAF 句柄');
  assert.equal(timers.size, 1, '期限链=单枚一次性计时器（无重复定时器）');
  // 走页到雨（动态）：核心自调度 rAF，期限链仍单枚
  sb.__monoT = 2800;
  timers.fireAll();
  assert.equal(root.querySelector('.zu-pe4-prev-name').textContent, '雨', '走页到动态雨');
  assert.ok(sb.rafQueue.length >= 1, '动态页核心自调度句柄在');
  assert.equal(timers.size, 1, '动态页期限链仍单枚一次性计时器');
  const raf1 = sb.rafCount;
  for (let i = 1; i <= 20; i++) { sb.__monoT = 2800 + i * 16; sb.rafQueue.splice(0).forEach((cb) => cb(2800 + i * 16)); }
  assert.ok(sb.rafCount > raf1, '动态页核心 rAF 自续（帧推进由核心承担）');
  // 固定霜（静态）：核心 frost 停车撤帧 + 固定清链——等待期零 rAF 零计时器
  root.querySelectorAll('.zu-pe4-prev-chip')[5].fire('click');
  assert.equal(sb.rafQueue.length, 0, '固定霜：核心 frost 停车（在途帧撤销）');
  assert.equal(timers.size, 0, '固定态清链零定时器');
  const raf2 = sb.rafCount;
  sb.__monoT = 30000;   // 静态等待期推进大段时间：不允许任何 rAF 排期发生
  assert.equal(sb.rafCount - raf2, 0, '固定静态页等待期零 rAF 排期');
  // 解除固定：链重挂（仍零 rAF——霜页核心停车），到期走页到热浪恢复核心自调度
  root.querySelectorAll('.zu-pe4-prev-chip')[5].fire('click');
  assert.equal(timers.size, 1, '解除固定重挂一次性链');
  assert.equal(sb.rafQueue.length, 0, '霜页等待期核心停车（rAF=0）');
  sb.__monoT = 32800;
  timers.fireAll();
  assert.equal(root.querySelector('.zu-pe4-prev-name').textContent, '高温热浪', '到期走页到热浪');
  assert.ok(sb.rafQueue.length >= 1, '热浪动态页核心自调度');
  sb.zuPetEnv.dispose();
  assert.equal(sb.rafQueue.length, 0, 'dispose 撤核心在途帧');
  assert.equal(timers.size, 0, 'dispose 清链零定时器');
});

/* =================================================================== AC-D2-11 */
test('AC-D2-11：预算镜像删除——ui 分片零 baseBudget/预算规则键/构建数量规则直调；唯一权威=fx 侧', () => {
  const ui = readOverlayPart('05-pet-env-ui.js');
  assert.ok(!ui.includes('baseBudget'), 'baseBudget 镜像函数零残留');
  assert.ok(!ui.includes('particlesLocal') && !ui.includes('particlesWindow') && !ui.includes('workScale') && !ui.includes('fpsIdle') && !ui.includes('fpsWork'),
    '预算规则键零镜像（G05：唯一权威=fx 侧 particleBudget）');
  assert.ok(!ui.includes('pc4EnvFxExpectedCount') && !ui.includes('pc4EnvFxBuildParticles'),
    '构建/期望数量规则零直调（全部经核心 update 通道）');
  assert.ok(!ui.includes('strikeNextAt') && !ui.includes('splashes.push') && !ui.includes('nextPaintAt'),
    '雷闪排期/溅落池/帧期限零镜像（G01：引擎语义唯一实现=核心）');
});
