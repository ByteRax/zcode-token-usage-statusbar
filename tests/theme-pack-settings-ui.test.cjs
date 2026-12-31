'use strict';
/* 包内设置界面（规格 §9.2 ui／§9.3）：字段与分区随 schema 派生、草稿变化发 edit { settings, runtime, valid }、
 * 依赖提示、铲车样式预览、统计卡（ui.stats）与清空确认流、恢复默认草稿、关闭清理。
 * 槽位用 mini-dom TEl（innerHTML 可解析、选择器只认 tag/.class/[attr] 的已知约束内工作）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');
const { TEl } = require('./helpers/mini-dom.cjs');

function makeUiHarness() {
  const ctx = pack.loadFragments(['01-config', '10-snow-physics', '18-mpm-patches', '28-cornice', '29-avalanche', '30-plow-dynamics', '22-mpm-history', '23-patch-finalize', '48-render-report', '24-mpm-auto-mode', '17-mpm-solver', '16-wind-field', '11-render', '21-settings-ui', '39-snow-display', '43-decor-layout'], { ZU_TOKENS: pack.PACK_TOKENS });
  const slot = new TEl('div');
  const sent = [];
  const plowPaints = [];
  TEl.prototype.getContext = function () {
    const calls = { sets: 0 };
    return {
      setTransform(...args) { if (args[0] === 2) calls.sets++; },
      save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {},
      fillRect() {}, stroke() {}, clearRect() {}, translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {}, roundRect() {}, ellipse() {},
      createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} })
    };
  };
  const paintPlow = ctx.zuThemePaintPlow;
  ctx.zuThemePaintPlow = function (...args) { plowPaints.push(args[1]); return paintPlow.apply(this, args); };
  const ui = ctx.zuThemeCreateSettingsUi({
    /* post 桩与桥端点同型 (type, payload)：按 20-scene-host 的 send 组帧（单参桩曾把 emitEdit 的旧签名编码成绿灯） */
    slot, post: (type, payload) => sent.push(Object.assign({ type }, payload)), contract: ctx.zuSnowSettingsContract(),
    statsClear: () => sent.push({ type: 'statsClear' }), status: () => null
  });
  function dispatch(type, target, extra = {}) {
    const handler = slot.listeners.find(([t]) => t === type);
    assert.ok(handler, type + ' listener bound');
    handler[1]({ target, ...extra });
  }
  function fieldInputs(key) {
    return slot.querySelectorAll('[data-theme-field="' + key + '"]');
  }
  return { ctx, slot, sent, plowPaints, ui, dispatch, fieldInputs };
}

test('打开渲染 36 个设置键的控件、七个分区标题、四档铲车预览与高级区的 scope/quality（W4 新增 weatherScene/buddyAutonomy/snowDetail）', () => {
  const h = makeUiHarness();
  h.ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  const spec = h.ctx.zuSnowSettingsSpec();
  const keys = Object.keys(spec.fields);
  assert.equal(keys.length, 36);
  for (const key of keys) {
    const inputs = h.fieldInputs(key);
    /* 枚举键两种合法形态：按枚举值的 radio 组（plowStyle 4／weatherScene 9／buddyAutonomy 4／
     * snowDetail 3…）或单个 select（高级区 scope）；非枚举键恰一个控件。 */
    if (spec.fields[key].type === 'enum') assert.ok(inputs.length === 1 || inputs.length === spec.fields[key].values.length, key + ' 是 select 或按枚举值的 radio 组（' + inputs.length + '）');
    else assert.equal(inputs.length, 1, key + ' 控件在场');
  }
  assert.ok(h.fieldInputs('scope').length === 1 && h.fieldInputs('quality').length === 1, 'scope 与 quality 在高级区');
  const sections = h.slot.querySelectorAll('.zu-theme-section');
  /* W4 增三个分区：天气情景／伙伴／雪面互动（21-settings-ui 的 weatherSection/buddySection/detailSection）。 */
  assert.equal(sections.length, 10, '天气情景/天气/积雪/清扫/圣诞/雪橇/伙伴/伙伴数量/雪面互动/高级');
  assert.equal(JSON.stringify(h.sent), '[]', '打开不发 edit（草稿变化才发）');
  assert.ok(h.plowPaints.join(',').includes('classic') && h.plowPaints.join(',').includes('ice'), '铲车样式预览已绘制');
  /* 初始值与草稿一致：density 滑杆存数值，输出框给同值。 */
  assert.equal(h.fieldInputs('density')[0].value, '950');
  /* 滑杆的输出框沿用基线语义：显示 aria-valuetext（档位措辞），不是裸数值。 */
  assert.equal(h.slot.querySelector('[data-theme-value="density"]').textContent, '暴雪');
});

test('草稿变化发 edit { settings, runtime, valid }；非法草稿 valid=false', () => {
  const h = makeUiHarness();
  h.ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  const density = h.fieldInputs('density')[0];
  density.value = '620';
  h.dispatch('input', density);
  const edits = h.sent.filter((m) => m.type === 'edit');
  assert.equal(edits.length, 1);
  assert.equal(edits[0].settings.density, 620);
  assert.equal(edits[0].runtime.quality, 'adaptive');
  assert.equal(edits[0].valid, true);
  /* 非法值（越界）依旧上送，但 valid=false 让 Core 拒绝持久化。 */
  density.value = '99999';
  h.dispatch('input', density);
  const invalid = h.sent.filter((m) => m.type === 'edit').at(-1);
  assert.equal(invalid.settings.density, 99999);
  assert.equal(invalid.valid, false);
  /* quality 走 runtime 字段。 */
  const quality = h.fieldInputs('quality')[0];
  quality.value = 'eco';
  h.dispatch('change', quality);
  const withQuality = h.sent.filter((m) => m.type === 'edit').at(-1);
  assert.equal(withQuality.runtime.quality, 'eco');
  assert.equal(withQuality.settings.density, 99999, 'settings 不含 runtime 键');
});

test('依赖提示：关积雪后厚度/窗口积雪控件禁用并给原因；radio 选铲车照常上送', () => {
  const h = makeUiHarness();
  h.ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  const accumulation = h.fieldInputs('accumulation')[0];
  accumulation.checked = false;
  h.dispatch('change', accumulation);
  const depth = h.fieldInputs('maxPileDepth')[0];
  assert.equal(depth.disabled, true, '厚度控件随积雪关闭禁用');
  assert.equal(h.slot.querySelector('[data-theme-reason="maxPileDepth"]').textContent.includes('积雪'), true, '原因提示');
  const plow = h.fieldInputs('plowStyle').find((node) => node.getAttribute('value') === 'ice');
  /* 夹具无 value 属性反射：checked/value 手工置位（真实 DOM 的 input.value 反射 attr）。 */
  plow.checked = true;
  plow.value = 'ice';
  h.dispatch('change', plow);
  const edit = h.sent.filter((m) => m.type === 'edit').at(-1);
  assert.equal(edit.settings.plowStyle, 'ice');
  assert.equal(edit.valid, true, '依赖关闭不影响其他键的草稿有效性');
});

test('统计卡按 ui.stats 渲染；清空走二次确认后发 statsClear', () => {
  const h = makeUiHarness();
  h.ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' },
    stats: { today: { landedFlakes: 12, snowmenBuilt: 1, cleansCompleted: 2 }, total: { landedFlakes: 100, snowmenBuilt: 3, cleansCompleted: 5 } } });
  const note = h.slot.querySelector('[data-theme-stats]');
  assert.match(note.textContent, /落雪 12/);
  assert.match(note.textContent, /清扫 5/);
  h.ui.refresh({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' },
    stats: { today: { landedFlakes: 15, snowmenBuilt: 1, cleansCompleted: 2 }, total: { landedFlakes: 103, snowmenBuilt: 3, cleansCompleted: 5 } } });
  assert.match(h.slot.querySelector('[data-theme-stats]').textContent, /落雪 15/);
  /* 无统计数据时显示不可用，不抛错。 */
  h.ui.refresh({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  assert.match(h.slot.querySelector('[data-theme-stats]').textContent, /统计不可用/);
  /* 清空：一次点出确认键，二次点才发 statsClear。 */
  h.dispatch('click', h.slot.querySelector('[data-theme-action="stats-clear"]'));
  assert.deepEqual(h.sent.filter((m) => m.type === 'statsClear'), [], '首次点击只展开确认');
  const confirm = h.slot.querySelector('[data-theme-action="stats-confirm"]');
  assert.equal(confirm.hidden, false, '确认键展开');
  h.dispatch('click', confirm);
  assert.deepEqual(h.sent.filter((m) => m.type === 'statsClear').length, 1, '确认后发 statsClear');
  assert.equal(h.slot.querySelector('[data-theme-action="stats-confirm"]').hidden, true, '确认键回收');
});

test('恢复默认草稿回 spec.defaults 并发 edit；坏 settings 打开回退默认值', () => {
  const h = makeUiHarness();
  const mutated = { ...pack.packDefaults(), density: 950, plowStyle: 'christmas', scope: 'composer' };
  h.ui.open({ settings: mutated, runtime: { quality: 'balanced' } });
  assert.equal(h.fieldInputs('density')[0].value, '950');
  h.dispatch('click', h.slot.querySelector('[data-theme-action="reset"]'));
  const edits = h.sent.filter((m) => m.type === 'edit');
  assert.equal(edits.length, 1);
  /* 恢复目标＝spec.defaults 逐字（键序也按 spec；edit.settings 来自包 vm 域，原型不同，用 JSON 串比）。 */
  assert.equal(JSON.stringify(edits[0].settings), JSON.stringify(pack.loadFragments(['01-config.js'], {}).zuSnowSettingsSpec().defaults),
    '恢复成默认草稿（spec.defaults：W4 三新键的新用户默认 natural/natural/rich；legacy 哨兵只在主进程迁移表）');
  assert.equal(edits[0].valid, true);
  /* Core 传来的设置损坏（不应发生，主进程已校验）：界面回退默认值而不是渲染坏草稿。 */
  h.ui.open({ settings: { density: 'bogus' }, runtime: { quality: 'adaptive' } });
  assert.equal(h.fieldInputs('density')[0].value, '950');
});

test('密度滑杆的旧档位名映射与 aria-valuetext 保持基线语义', () => {
  const h = makeUiHarness();
  h.ui.open({ settings: { ...pack.packDefaults(), density: 'medium' }, runtime: { quality: 'adaptive' } });
  /* 基线映射 low:40 / medium:170 / high:340——滑杆显示实际落雪档，Apply 不悄悄改值。 */
  assert.equal(h.fieldInputs('density')[0].value, '170');
  assert.equal(h.fieldInputs('density')[0].getAttribute('aria-valuetext'), '中雪');
});

test('close 清空槽位并摘除监听；重复 close 安全', () => {
  const h = makeUiHarness();
  h.ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  assert.ok(h.slot.listeners.length >= 3, 'click/change/input 监听在场');
  h.ui.close();
  assert.equal(h.slot.innerHTML, '', '槽位清空');
  assert.equal(h.slot.listeners.length, 0, '监听全摘');
  h.ui.close();
  assert.equal(h.slot.listeners.length, 0);
});

test('stats(view) 只回填统计卡：空账按 0 显示，不发 edit', () => {
  const h = makeUiHarness();
  h.ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' }, stats: { today: {}, total: {} } });
  assert.match(h.slot.querySelector('[data-theme-stats]').textContent, /落雪 0，雪人 0，清扫 0/, '缺键按 0，不出 undefined（ui 先于统计到达）');
  h.ui.stats({ today: { landedFlakes: 12, snowmenBuilt: 1, cleansCompleted: 2 }, total: { landedFlakes: 100, snowmenBuilt: 3, cleansCompleted: 5 } });
  assert.match(h.slot.querySelector('[data-theme-stats]').textContent, /落雪 12/);
  assert.match(h.slot.querySelector('[data-theme-stats]').textContent, /清扫 5/);
  assert.deepEqual(h.sent.filter((m) => m.type === 'edit'), [], '回填统计不是草稿变化');
});

test('表单样式随包分发：打开时把 <style> 注入槽位（关闭随槽清空）；表单不借用中心的贴底条与状态钩子（P5 视觉复审 2026-12-17）', () => {
  const h = makeUiHarness();
  h.ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  const style = h.slot.querySelector('style');
  assert.ok(style, '表单自带样式表');
  const css = style.textContent;
  for (const needle of [
    '.zu-theme-config-ov{position:fixed;inset:0;z-index:2147483647',     /* 配置弹层壳随包分发（不占常驻预算） */
    '.zu-theme-config-card{display:flex;flex-direction:column',          /* 弹层卡壳 */
    '.zu-theme-config-card .zu-theme-settings{margin:0;padding:12px 16px',   /* 槽位在弹层内铺满 */
    '.zu-theme-form .zu-theme-grid{display:grid',                          /* 栅格 */
    '.zu-theme-form .zu-theme-grid.zu-grid-weather,.zu-theme-form .zu-theme-grid.zu-grid-buddies,.zu-theme-form .zu-theme-grid.zu-grid-advanced{grid-template-columns:repeat(2,minmax(0,1fr))}',
    '.zu-theme-form .zu-theme-grid>label.zu-row-range{grid-column:span 2}',
    '.zu-theme-form .zu-theme-grid.zu-grid-weather>label.zu-row-range,.zu-theme-form .zu-theme-grid.zu-grid-buddies>label.zu-row-range,.zu-theme-form .zu-theme-grid.zu-grid-advanced>label.zu-row-range{grid-column:auto}',
    '.zu-theme-form .zu-theme-plows>label{display:flex;flex-direction:column',  /* 铲车样式伙伴卡 */
    '.zu-theme-form .zu-theme-section{margin:18px 0 4px',                /* 分区标题 */
    '.zu-theme-form .zu-theme-form-foot{display:flex',
    '@container zu-form (max-width:519px)',                               /* 窄槽位退成单列 */
  ]) assert.ok(css.includes(needle), '样式表缺：' + needle);
  assert.doesNotMatch(css, /position:sticky/, '表单自己的底条不吸底（吸底条只有中心那一条，两条会叠在一起）');
  assert.ok(h.slot.querySelector('.zu-theme-form'), '表单包在 .zu-theme-form 里，样式按它限定');
  assert.equal(h.slot.querySelectorAll('[data-theme-status]').length, 0, '不用中心的状态钩子（中心按它全局取第一个，会把同步状态写进表单）');
  assert.equal(h.slot.querySelectorAll('.zu-theme-actions').length, 0, '不用中心的贴底条类名');
  const foot = h.slot.querySelector('[data-theme-form-status]');
  assert.ok(foot, '表单状态行有自己的钩子');
  assert.match(foot.textContent, /未保存/);
  const reset = h.slot.querySelector('[data-theme-action="reset"]');
  assert.equal(reset.tagName, 'button', '「恢复默认草稿」是按钮');
  assert.equal(reset.parentNode.className, 'zu-theme-form-foot', '「恢复默认草稿」在表单自己的底条里（不吸底）');
  h.ui.close();
  assert.ok(h.slot.querySelector('style') === null, '关闭后样式表随槽位清空');
});

test('兼容性诊断标出雪花绘制路径的回退（H04）：实例化用不了时写明原因，正常时不多这一句', () => {
  const h = makeUiHarness();
  const base = { requested: 'snowtale', effective: 'snowtale', reason: null, generation: 1,
    liveBudget: { regions: 2, particles: 340, pixels: 5760000, frames: 120, objects: 5, qualityTier: 0, flakePath: 'sprite', flakePathFallback: 'not-webgl2' } };
  let info = base;
  const ui = h.ctx.zuThemeCreateSettingsUi({ slot: h.slot, post: () => {}, contract: h.ctx.zuSnowSettingsContract(), statsClear: () => {}, status: () => info });
  ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  const budget = h.slot.querySelector('[data-theme-budget]').textContent;
  assert.ok(budget.includes('雪花改用普通绘制（不是 WebGL2）'), '回退原因进诊断：' + budget);
  assert.ok(!budget.includes('画面已精简'), '档位 0 不写「画面已精简」');
  ui.close();
  info = Object.assign({}, base, { liveBudget: Object.assign({}, base.liveBudget, { flakePath: 'instanced', flakePathFallback: null }) });
  ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  assert.ok(!h.slot.querySelector('[data-theme-budget]').textContent.includes('雪花改用'), '正常实例化时不提回退');
  ui.close();
  info = Object.assign({}, base, { liveBudget: Object.assign({}, base.liveBudget, { flakePathFallback: 'glsl:glsl' }) });
  ui.open({ settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  assert.ok(h.slot.querySelector('[data-theme-budget]').textContent.includes('着色器预编译未通过'), 'GLSL 预编译失败的原因也可读');
  ui.close();
});
