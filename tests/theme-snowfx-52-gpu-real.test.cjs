'use strict';
/* SnowFX 5.2 · 真实 WebGPU 冒烟用例（可选用例；没有 Chrome／WebGPU 的机器显式跳过，跳过不算通过）。
 *
 * 为什么需要它（第一轮审查实证）：tests/helpers/snowfx-gpu-fake.cjs 的「GPU」其实是 17 的 CPU 影子求解器——WGSL 在 Node 里
 * 从不执行。把 19 的 WGSL 改坏六处（速度上限 480→999、删偏应变上限、删铲面扫掠碰撞、投回方向翻转、极分解读回转置、
 * F 更新乘法序——后两处正是本轮修掉的真 bug），整套 Node 测试照样全绿。
 *
 * 这里在独立临时 profile 的无头 Chrome 里让生产的 WGSL 真的在适配器上算一遍（本机是 Apple Metal）：
 *   1) 生产自检 probe→selfTest：主段（256 点落地碰撞 240 子步）＋铲斗扫掠段，与 CPU 参考解对照鲁棒统计；
 *   2) 铲斗段逐子步对照：复用 scripts/snowfx52_pages/substep-page.js（与 scripts/snowfx52_real_gpu.mjs 同一份页面脚本）。
 * 阈值在本机（Apple M4 Pro／Metal）实测的基础上留余量（主段位置差 RMS 0.008、铲斗段第 120 子步最大差 0.10、质心差 0.07），
 * 只在 Apple Metal 上校准过——换 GPU 厂商若假红，先对照 evidence/snowfx52/real-gpu 的数字判断是阈值问题还是真回归。
 * 页面里没有 WebGPU、或适配器是软件回退（isFallbackAdapter）时用 t.skip 显式跳过：跳过会被 node:test 记成 SKIP，
 * 不是通过（收口审查第一轮 R2：此前只打一条诊断就 return，被记成 pass——在没 GPU 的机器上一个断言不跑就变绿）。
 * 只起独立进程，不读、不写、不连用户正在运行的 Chrome／ZCode。
 * 完整证据（五档基准、扰动、基线对照）仍由 scripts/snowfx52_real_gpu.mjs 出，不在这里重复。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const pack = require('./helpers/theme-pack-load.cjs');

const chromeCandidates = [process.env.ZUSAGE_TEST_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/chromium', '/usr/bin/google-chrome',
  /* Windows（与 tests/helpers/pill-theme-fixture.cjs 同一份候选）：此前只列 macOS／Linux，Windows 上本用例恒 SKIP，
   * 真实 GPU 路径在该平台从未被自动执行过（每日巡检 2026-12-24）。无 GPU 的机器仍由下面的软件回退适配器判定显式跳过。 */
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
  process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google/Chrome/Application/chrome.exe')].filter(Boolean);
const chrome = chromeCandidates.find((file) => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch (e) { return false; } });
const skipReason = process.env.ZUSAGE_SKIP_GPU_REAL ? 'ZUSAGE_SKIP_GPU_REAL is set' : !chrome ? 'Chromium/Chrome not available' : typeof WebSocket !== 'function' ? 'Node WebSocket not available' : false;

async function inChrome(expressions, stopAfterFirst) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'snowfx52-gpu-real-'));
  const blank = path.join(temp, 'blank.html');
  fs.writeFileSync(blank, '<!doctype html><meta charset="utf-8"><title>snowfx52</title>');
  const args = ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
    '--disable-extensions', '--disable-sync', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + path.join(temp, 'profile'),
    '--enable-unsafe-webgpu', '--hide-scrollbars', '--mute-audio', pathToFileURL(blank).href];
  if (process.platform === 'linux') args.push('--no-sandbox', '--disable-dev-shm-usage');
  const proc = spawn(chrome, args, { stdio: 'ignore' });
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    let port = null;
    for (let i = 0; i < 200 && !port; i++) { try { port = fs.readFileSync(path.join(temp, 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) { await delay(100); } }
    if (!port) throw new Error('isolated Chrome did not start');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = targets.find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let seq = 0; const pending = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const evaluate = (expression) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timed out')); }, 60000);
      pending.set(id, (m) => {
        clearTimeout(timer);
        if (m.result && m.result.exceptionDetails) reject(new Error('page exception: ' + JSON.stringify(m.result.exceptionDetails.exception || m.result.exceptionDetails.text).slice(0, 400)));
        else resolve(m.result.result.value);
      });
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    const out = [];
    for (let i = 0; i < expressions.length; i++) {
      /* 首个表达式是环境判定：它说「本机没有真实 GPU」（页面无 WebGPU／适配器被拒／软件回退）时，后面依赖 GPU 的页面脚本
       * 不再求值——它们拿不到适配器时会在 requestDevice 处抛 TypeError，让本该显式跳过的机器变红（每日巡检 2026-12-24）。 */
      if (i > 0 && stopAfterFirst && stopAfterFirst(out[0])) break;
      out.push(await evaluate(expressions[i]));
    }
    return out;
  } finally {
    /* 不在系统临时目录留 profile（收口审查第二轮 R2）。Chrome 被杀后它的子进程可能还在写 profile——紧跟 kill 就删，
     * 撞上了会 ENOTEMPTY 被 catch 吞掉、profile 静默留下；所以有界等它退出再删、删不动重试几次（第三轮）。
     * 仍删不掉也不让用例变红。 */
    const running = proc.exitCode === null && !proc.signalCode;
    if (running) proc.kill('SIGKILL');
    if (running) await new Promise((resolve) => { const timer = setTimeout(resolve, 3000); proc.once('exit', () => { clearTimeout(timer); resolve(); }); });   // 输给 exit 的定时器要清掉，否则把测试进程多拖 3 秒
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(temp, { recursive: true, force: true }); break; } catch (e) { await delay(200); }
    }
  }
}

/* SnowFX 5.2 R2：18 的硬依赖分片（历史重放／统一收尾／AUTO／渲染回报契约）一并注入——拿回归测试去跑修复前的旧树时这些文件不存在，按存在与否过滤。 */
const fs0 = require('node:fs'), path0 = require('node:path');
const production = ['17-mpm-solver.js', '18-mpm-patches.js', '19-gpu-mpm.js', '22-mpm-history.js', '23-patch-finalize.js', '24-mpm-auto-mode.js', '48-render-report.js']
  .filter((f) => fs0.existsSync(path0.join(pack.PACK_DIR, f))).map((f) => pack.fragmentSource(f.replace('.js', ''))).join('\n');
/* 自检页：生产源码原样注入；管理器 probe→selfTest，onState 回调带回鲁棒统计。 */
const selfTestExpression = `(async () => {
  const m = new Function(${JSON.stringify(production)} + '\\nreturn { zuGpuMpmCreate, zuMpmCreateSolver };')();
  const out = { reports: [] };
  if (!navigator.gpu) return { unsupported: 'no navigator.gpu in this headless Chrome' };
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return { unsupported: 'no WebGPU adapter' };
  const info = adapter.info || null;
  out.info = info ? { vendor: info.vendor, architecture: info.architecture, isFallbackAdapter: info.isFallbackAdapter } : null;
  if (out.info && out.info.isFallbackAdapter === true) return { fallback: true, info: out.info };
  const manager = m.zuGpuMpmCreate({ onState: (s, d) => out.reports.push({ s, d }) });
  out.probe = await manager.probe();
  out.selfTest = await manager.selfTest((o) => m.zuMpmCreateSolver(o));
  out.lastError = manager.lastError;
  manager.dispose();
  return out;
})()`;

/* 退化材料点页：② det F＝0 的点在 p2g 当场重置、g2p 照常推进（与 CPU 同口径）；③ 位置 NaN 的点被重置且不污染网格。 */
function degenerateExpression() {
  const here = path.join(__dirname, '..', 'scripts', 'snowfx52_pages', 'degenerate-page.js');
  return fs.readFileSync(here, 'utf8').split('__SRC__').join(JSON.stringify(production));
}

/* 铲斗段逐子步对照页：与 scripts/snowfx52_real_gpu.mjs 共用同一份页面脚本（占位符同法替换）。 */
function bladeExpression() {
  const here = path.join(__dirname, '..', 'scripts', 'snowfx52_pages', 'substep-page.js');
  return fs.readFileSync(here, 'utf8')
    .split('__SRC__').join(JSON.stringify(production))
    .split('__WGSL_OVERRIDE__').join('null')
    .split('__WGSL_TAG__').join(JSON.stringify('snowfx52-current'))
    .split('__BLADE__').join(JSON.stringify({ x: 10, vx: 90, top: 29, tan: 0.58, groundY: 55 }));
}

test('真实 WebGPU：生产自检 ready，主段与铲斗段和 CPU 参考解一致（WGSL 真的在适配器上执行）',
  { skip: skipReason, timeout: 120000 }, async (t) => {
    const [self, blade, degenerate] = await inChrome([selfTestExpression, bladeExpression(), degenerateExpression()],
      (first) => !!(first && (first.unsupported || first.fallback)));   // 无真实 GPU：后两个页面脚本不求值，直接走下面的显式跳过
    if (self.unsupported) return t.skip('页面里没有 WebGPU：' + self.unsupported);
    if (self.fallback) return t.skip('软件回退适配器，不算真实 GPU：' + JSON.stringify(self.info));
    assert.ok(self.info && self.info.isFallbackAdapter === false, '真实 GPU 适配器：' + JSON.stringify(self.info));
    t.diagnostic('适配器 ' + self.info.vendor + '/' + self.info.architecture);
    assert.equal(self.probe, 'probed', 'probe 通过');
    assert.equal(self.selfTest, 'ready', '生产自检通过：' + JSON.stringify(self.lastError));
    const detail = (self.reports.find((r) => r.s === 'ready') || {}).d;
    assert.ok(detail, '自检带回统计量');
    /* 主段：鲁棒统计。阈值＝本机实测（0.008／0.21／0.006）留 6–10 倍余量。 */
    assert.ok(detail.posDiffRms <= 0.05, '主段位置差 RMS：' + detail.posDiffRms.toFixed(4));
    assert.ok(detail.posDiffMedian <= 0.05, '主段位置差中位数：' + detail.posDiffMedian.toFixed(4));
    assert.ok(detail.velDiffRms <= 1.5, '主段速度差 RMS：' + detail.velDiffRms.toFixed(3));
    assert.ok(detail.centroidDiff <= 0.05, '主段质心差：' + detail.centroidDiff.toFixed(4));
    assert.ok(detail.jpDiff <= 0.001, '主段塑性差：' + detail.jpDiff.toExponential(2));
    assert.ok(detail.kineticRatio >= 0.7 && detail.kineticRatio <= 1.4, '主段动能比：' + detail.kineticRatio.toFixed(3));
    /* 铲斗扫掠段：零穿透（与生产自检同一口径，容差 0.06px；实测 0）、确实推走、与 CPU 质心一致（实测 15.4／0.073）。 */
    assert.ok(detail.bladePenetration >= -0.06, '铲斗段材料点不穿铲面：' + detail.bladePenetration);
    assert.ok(detail.bladePushPx >= 8, '铲斗把雪推走：' + detail.bladePushPx.toFixed(2));
    assert.ok(detail.bladeCentroidDiff <= 0.3, '铲斗段质心差：' + detail.bladeCentroidDiff.toFixed(4));
    assert.ok(detail.bladePosDiffRms <= 0.3, '铲斗段位置差 RMS：' + detail.bladePosDiffRms.toFixed(4));
    /* 逐子步：前 140 子步逐点贴着（实测最大 0.10），全程没有材料点落到铲面后侧。 */
    assert.deepEqual(blade.errors, [], '零设备校验错误');
    assert.deepEqual(blade.wgslErrors, [], 'WGSL 编译零错误');
    assert.deepEqual(blade.final.behindAllSubsteps, { gpu: 0, cpu: 0, substeps: 240 }, '铲斗段全程 240 个子步，每一子步两侧都没有材料点落到铲面后侧');
    const row = (s) => blade.rows.find((r) => r.s === s);
    assert.ok(row(120) && row(120).dPos <= 0.5, '第 120 子步 GPU 与 CPU 最大位置差（实测 0.10）：' + (row(120) && row(120).dPos));
    assert.ok(row(240) && row(240).dPos <= 2.5, '第 240 子步最大位置差（混沌分支偶尔分叉，上限放宽）：' + (row(240) && row(240).dPos));
    for (const r of blade.rows) if (r.blade) assert.equal(r.blade.behindGpu, 0, '第 ' + r.s + ' 子步没有材料点落到铲面后侧');
    const last = blade.rows[blade.rows.length - 1].blade;
    assert.ok(Math.abs(last.centroidGpu[0] - last.centroidCpu[0]) <= 0.3 && Math.abs(last.centroidGpu[1] - last.centroidCpu[1]) <= 0.3, '240 子步后质心一致：' + JSON.stringify(last));
    /* 退化材料点（收口审查第一轮 R2）：WGSL 的安全岛重置与 CPU 同口径。 */
    assert.deepEqual(degenerate.errors, [], '退化材料点页零设备校验错误');
    assert.deepEqual(degenerate.wgslErrors, [], '退化材料点页 WGSL 编译零错误');
    assert.equal(degenerate.cpuImportOk, true, 'CPU 参考解带上了退化形变');
    assert.equal(degenerate.cpuResets, 1, 'CPU 在 p2g 重置了这一个退化点');
    const F = 16, at = (arr, k, f) => arr[k * F + f];
    for (const k of [0, 1]) for (let f = 0; f < 14; f++) assert.equal(at(degenerate.withNaN, k, f), at(degenerate.withoutC, k, f), '③（位置 NaN）不污染网格：①② 在它在场与缺席时逐位相同（点 ' + k + ' 字段 ' + f + '）');
    const c = degenerate.withNaN, kNaN = 2;
    assert.deepEqual([at(c, kNaN, 0), at(c, kNaN, 1)], ['NaN', 'NaN'], '③ 的位置原样保留（NaN）');
    assert.deepEqual([at(c, kNaN, 2), at(c, kNaN, 3), at(c, kNaN, 4), at(c, kNaN, 5), at(c, kNaN, 6), at(c, kNaN, 7), at(c, kNaN, 8), at(c, kNaN, 11), at(c, kNaN, 12)],
      [0, 0, 1, 0, 0, 1, 0, 0, 1], '③ 被安全岛重置：速度 0、形变单位阵、C 0、Jp 1');
    /* ①② 与 CPU 同一个子步的结果一致（单精度容差；实测余量见阈值）。 */
    const tol = [1e-3, 1e-3, 0.05, 0.05, 1e-4, 1e-4, 1e-4, 1e-4, 1e-4, 1e-4, 1e-4, 1e-4, 1e-5, 0];
    for (const k of [0, 1]) for (let f = 0; f < 14; f++) {
      const d = Math.abs(at(degenerate.withoutC, k, f) - at(degenerate.cpu, k, f));
      assert.ok(d <= tol[f], '退化材料点页 点 ' + k + ' 字段 ' + f + '：GPU ' + at(degenerate.withoutC, k, f) + ' vs CPU ' + at(degenerate.cpu, k, f));
    }
  });
