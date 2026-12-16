'use strict';
/* Theme Engine 2.0：产物本体（去注释后）必须可独立装载并暴露全部工厂。
 * tests/theme-engine-runtime.test.cjs 装载的是 src/ 源文件；这里钉的是分发产物字节——
 * 未来的局部 minification 或构建器改动若破坏了运行期可装载性，先在这里红。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadArtifact() {
  const src = fs.readFileSync(path.join(ROOT, 'theme-engine.js'), 'utf8');
  const mkEl = () => ({ style: {}, setAttribute() {}, addEventListener() {}, removeEventListener() {},
    appendChild() {}, getContext: () => null });
  const ctx = {
    window: {}, navigator: { userAgent: 'node' },
    document: { createElement: mkEl, addEventListener() {}, removeEventListener() {}, body: mkEl() },
    localStorage: { getItem: () => null, setItem() {} }, performance: { now: () => 0 },
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, devicePixelRatio: 1, location: { href: '' },
  };
  ctx.globalThis = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { timeout: 10000 });
  return ctx.window;
}

test('theme-engine.js 产物装载后暴露全部工厂与 Pixi 运行时', () => {
  const win = loadArtifact();
  assert.equal(typeof win.RaxThemeEngine, 'object');
  for (const key of ['createThemeFxRuntime', 'createSnowTaleScene', 'createShaderLayer', 'createSurfaceRegistry']) {
    assert.equal(typeof win.RaxThemeEngine[key], 'function', `window.RaxThemeEngine.${key}`);
  }
  assert.equal(typeof win.RaxPixi, 'object');
  assert.equal(typeof win.RaxPixi.Application, 'function');
});

test('theme-engine.js 产物头部内嵌第三方许可（随实质性副本分发）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'theme-engine.js'), 'utf8');
  assert.ok(src.startsWith('/* RaxBox Theme FX Runtime'));
  assert.ok(src.includes('Copyright (c) 2013-2023 Mathew Groves, Chad Engler'), 'PixiJS MIT');
  assert.ok(src.includes('zeyu-snowtale/SnowTale @ 55524ebb2b6dee7c82551109753477957b56e139'), 'SnowTale 提交钉');
});

test('overlay.js 产物携带 SnowTale 移植许可（05-theme-snow-physics 分片内嵌 /*! @license 块，剥离器保留）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'overlay.js'), 'utf8');
  assert.ok(src.includes('zeyu-snowtale/SnowTale @ 55524ebb2b6dee7c82551109753477957b56e139'), 'SnowTale 提交钉随 overlay 分发');
  assert.ok(src.includes('Copyright (c) 2026 Shi Yike'), 'SnowTale MIT 署名');
  assert.ok(src.includes('@license'), '法律注释标记在产物中（js_strip_comments 保留依据）');
});
