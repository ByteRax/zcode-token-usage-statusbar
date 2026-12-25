/* SnowFX 5.2 · 真实 WebGPU 验证（手动工具，不进任何测试门禁）。
 *
 * 在独立临时 profile 的无头 Chrome 里跑生产的 WGSL 与 runner（17/18/19 的源码原样注入），与 CPU 参考解对照：
 *   1) 环境：适配器是否真实设备（isFallbackAdapter）、WebGL2 与 WebGPU 能否同页共存、设备上限；
 *   2) 生产自检：probe → selfTest 的真实结果与统计量；
 *   3) 五档基准：64／128／256／512／1024 点，生产时间步计划（18 的子步上限），CPU 步耗时 vs GPU 提交耗时 vs 回读延迟，以及逐点位置差；
 *   4) 扰动：只改一个材料点的初始位置，验证回读里只有它变化（GPU 输出确实来自上传的数据）；
 *   5) 逐子步对照（可选 --baseline <提交>：先跑该提交自己的生产自检，再换入该提交的 WGSL 做对照组）；
 *   6) 铲斗扫掠段逐子步对照：贴地雪块被斜铲面推 0.5s，每 20 子步报最大位置差、落到铲面后侧的点数、质心（GPU vs CPU）。
 *
 * 层级声明：这是「Chromium 无头＋真实 GPU」的验证，不是 ZCode Electron 隔离世界（world id 1010）里的验证；
 * 本机没有 WebGPU（或适配器是软件回退）时如实报 UNVERIFIED 并以非零码退出，绝不当成功。
 * 只起独立进程，不读、不写、不连用户正在运行的 Chrome 或 ZCode。原生 Node ≥22（全局 WebSocket／fetch），零 npm 依赖。
 *
 * 用法：node scripts/snowfx52_real_gpu.mjs [--chrome <可执行文件>] [--out <目录>] [--baseline <提交>]
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(import.meta.url), '..');
const ROOT = resolve(here, '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const CHROME = arg('--chrome', process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const OUT = resolve(ROOT, arg('--out', 'evidence/snowfx52/real-gpu'));
const BASELINE = arg('--baseline', null);
const HOST = join(ROOT, 'src', 'theme-pack', 'snowtale');
if (!existsSync(CHROME)) { process.stdout.write('UNVERIFIED: 找不到 Chrome（用 --chrome 指定）: ' + CHROME + '\n'); process.exit(2); }
mkdirSync(OUT, { recursive: true });
/* SnowFX 5.2 R2：18 的硬依赖分片（历史重放／统一收尾／AUTO 决策／渲染回报契约）随当前树一并注入；基线对照仍是它自己的三片。 */
const production = ['17-mpm-solver.js', '18-mpm-patches.js', '19-gpu-mpm.js', '22-mpm-history.js', '23-patch-finalize.js', '24-mpm-auto-mode.js', '48-render-report.js']
  .filter((f) => existsSync(join(HOST, f))).map((f) => readFileSync(join(HOST, f), 'utf8')).join('\n');
const fill = (page, extra) => readFileSync(join(here, 'snowfx52_pages', page), 'utf8')
  .split('__SRC__').join(JSON.stringify(production)).split('__WGSL_OVERRIDE__').join(extra && extra.wgsl ? JSON.stringify(extra.wgsl) : 'null')
  .split('__WGSL_TAG__').join(JSON.stringify(extra && extra.tag ? extra.tag : 'snowfx52-current'))   /* join(undefined) 的分隔符是逗号——标签缺省必须给字符串 */

  .split('__BLADE__').join(JSON.stringify(extra && extra.blade ? extra.blade : null));
const gitText = (args) => { try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return null; } };
/* 采集时点写进每个 JSON：被测代码的提交、工作树是否干净、对照组是哪个提交——证据与代码的对应关系靠它，不靠口头（收口审查终审）。
 * 没有 git、或不在仓库里时取不到提交号：如实记「未知」（treeClean 为 null），不冒充干净也不冒充脏。 */
const HEAD_SHA = gitText(['rev-parse', 'HEAD']);
const stamp = { date: new Date().toISOString().slice(0, 19) + 'Z', node: process.version, host: process.platform + ' ' + process.arch,
  head: HEAD_SHA, treeClean: HEAD_SHA === null ? null : gitText(['status', '--porcelain']) === '', baseline: BASELINE };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 临时目录用完即清。Chrome 被杀后它的子进程可能还在往 profile 里写：有界等它退出再删，删不动重试几次；
 * 仍删不掉就如实说一声，不把一次成功的验证变成异常（收口审查第三轮）。 */
async function cleanup(dir, proc) {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    try { proc.kill('SIGKILL'); } catch (e) { }
    await new Promise((r) => { const timer = setTimeout(r, 3000); proc.once('exit', () => { clearTimeout(timer); r(); }); });
  }
  for (let i = 0; i < 3; i++) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch (e) { await sleep(200); }
  }
  process.stdout.write('  临时目录没删掉（可手动删）：' + dir + '\n');
}

/* 任何一步抛错（端口没开、页面异常、连接断开）都走 finally：Chrome 被杀、profile 被删。 */
async function runOnce(label, source, outFile) {
  const profile = mkdtempSync(join(tmpdir(), 'snowfx52-profile-'));
  let proc = null;
  try {
    /* 空白页必须是 file:（安全上下文，navigator.gpu 才在）；放进本次的 profile，随它一起删。 */
    const blank = join(profile, 'blank.html');
    writeFileSync(blank, '<!doctype html><meta charset="utf-8"><title>snowfx52</title>\n');
    proc = spawn(CHROME, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
      '--enable-unsafe-webgpu', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
    let port = null;
    for (let i = 0; i < 200 && !port; i++) { try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) { await sleep(100); } }
    if (!port) throw new Error(label + ': Chrome 没有打开调试端口');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = targets.find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let seq = 0; const pending = new Map(); const consoleLines = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      if (m.method === 'Log.entryAdded') consoleLines.push('log.' + m.params.entry.level + ': ' + m.params.entry.text);
    };
    const send = (method, params = {}) => new Promise((r) => { const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
    await send('Page.navigate', { url: 'file://' + blank });
    await sleep(300);
    const started = Date.now();
    const reply = await send('Runtime.evaluate', { expression: source, awaitPromise: true, returnByValue: true });
    const elapsedMs = Date.now() - started;
    ws.close();
    if (reply.result && reply.result.exceptionDetails) {
      writeFileSync(outFile, JSON.stringify({ stamp, layer: 'chromium-headless-real-webgpu', error: 'page exception', exception: reply.result.exceptionDetails, consoleLines, elapsedMs }, null, 2));
      return { error: 'page exception: ' + JSON.stringify(reply.result.exceptionDetails.exception || reply.result.exceptionDetails.text).slice(0, 300) };
    }
    const result = reply.result.result.value;
    writeFileSync(outFile, JSON.stringify({ stamp, layer: 'chromium-headless-real-webgpu', elapsedMs, consoleLines, result }, null, 2));
    return { result };
  } finally { await cleanup(profile, proc); }
}

let failed = false;
const report = (ok, text) => { if (!ok) failed = true; process.stdout.write((ok ? 'VERIFIED  ' : 'UNVERIFIED  ') + text + '\n'); };

const main = await runOnce('main', fill('real-gpu-page.js'), join(OUT, 'selftest-and-tiers.json'));
if (main.error || !main.result) {
  report(false, '页面脚本没有返回结果：' + (main.error || 'no value'));
} else {
  const r = main.result;
  const adapter = r.adapter && r.adapter.vendor !== undefined ? r.adapter : null;
  report(!!adapter && adapter.isFallbackAdapter === false, '真实 GPU 适配器：' + JSON.stringify(r.adapter));
  report(r.selfTest === 'ready', '生产自检：' + r.selfTest + ' ' + JSON.stringify(r.lastError));
  if (Array.isArray(r.tiers) && r.tiers.length) for (const t of r.tiers) {
    process.stdout.write('  基准 n=' + String(t.n).padStart(4) + '  CPU 步 p50/p95 ' + t.cpuStepMs.p50.toFixed(2) + '/' + t.cpuStepMs.p95.toFixed(2) + ' ms  GPU 提交 ' +
      t.gpuSubmitMs.p50.toFixed(2) + '/' + t.gpuSubmitMs.p95.toFixed(2) + ' ms  回读延迟 p50/p95 ' + t.readbackLatencyMs.p50.toFixed(1) + '/' + t.readbackLatencyMs.p95.toFixed(1) +
      ' ms  位置差 max/p95 ' + t.maxPosDiffPx.toFixed(3) + '/' + t.p95PosDiffPx.toFixed(3) + ' px\n');
    report(t.massConserved && t.missingReadbacks === 0, '  n=' + t.n + ' 质量守恒且每步都有回读');
  }
  report(!!(r.perturbation && r.perturbation.responds), '扰动验证：' + JSON.stringify(r.perturbation));
  report(Array.isArray(r.gpuErrors) && r.gpuErrors.length === 0, '零设备校验错误');
}
const sub = await runOnce('substep', fill('substep-page.js'), join(OUT, 'substep-compare.json'));
if (sub.error || !sub.result) report(false, '逐子步对照没有返回：' + (sub.error || 'no value'));
else {
  const s = sub.result, short = s.shortRange || {};
  report(Array.isArray(s.wgslErrors) && s.wgslErrors.length === 0, '生产 WGSL 编译零错误');
  report(!!short['30'] && short['30'].maxPosDiff < 0.1, '落地前（第 30 子步）与 CPU 逐点一致：maxPos ' + (short['30'] ? short['30'].maxPosDiff.toFixed(5) : 'n/a') + ' px');
  process.stdout.write('  240 子步：' + JSON.stringify(s.final) + '\n');
}
/* 铲斗扫掠段（SnowFX 5.2）：生产自检的同一场景，逐子步看 GPU 与 CPU 从哪一步、哪种点上分叉。 */
const bladeSub = await runOnce('blade', fill('substep-page.js', { blade: { x: 10, vx: 90, top: 29, tan: 0.58, groundY: 55 } }), join(OUT, 'substep-blade.json'));
if (bladeSub.error || !bladeSub.result) report(false, '铲斗段逐子步对照没有返回：' + (bladeSub.error || 'no value'));
else {
  const b = bladeSub.result;
  report(Array.isArray(b.wgslErrors) && b.wgslErrors.length === 0, '铲斗段 WGSL 编译零错误');
  report(!!(b.final && b.final.behindAllSubsteps && b.final.behindAllSubsteps.gpu === 0 && b.final.behindAllSubsteps.cpu === 0), '铲斗段全程每一子步都没有材料点落到铲面后侧（' + JSON.stringify(b.final && b.final.behindAllSubsteps) + '）');
  for (const row of b.rows || []) if (row.blade) process.stdout.write('  子步 ' + String(row.s).padStart(3) + '  铲刃 x ' + row.blade.bladeX.toFixed(1) + '  maxPos ' + row.dPos.toFixed(4) + '  铲面后侧点 GPU/CPU ' + row.blade.behindGpu + '/' + row.blade.behindCpu + '  质心 GPU ' + row.blade.centroidGpu.join(',') + '  CPU ' + row.blade.centroidCpu.join(',') + '\n');
  report(!b.errors || b.errors.length === 0, '铲斗段零设备校验错误');
}
if (BASELINE) {
  /* 基线自己的生产自检（基线提交的 17＋19 原样）：基线在真机上过不过自检，是最直接的前后对照。对照组不参与通过判定。 */
  const oldFiles = (name) => execFileSync('git', ['show', BASELINE + ':src/theme-pack/snowtale/' + name], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const oldAll = ['17-mpm-solver.js', '18-mpm-patches.js', '19-gpu-mpm.js'].map(oldFiles).join('\n');
  const baseSelf = await runOnce('baseline-selftest', `(async () => {
    const m = new Function(${JSON.stringify(oldAll)} + '\\nreturn { zuGpuMpmCreate, zuMpmCreateSolver };')();
    const out = { reports: [] };
    if (!navigator.gpu) return { unsupported: 'no navigator.gpu' };
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { unsupported: 'no adapter' };
    out.adapter = adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, isFallbackAdapter: adapter.info.isFallbackAdapter } : null;
    const manager = m.zuGpuMpmCreate({ onState: (s, d) => out.reports.push({ s, d }) });
    out.probe = await manager.probe();
    const t0 = performance.now();
    out.selfTest = await manager.selfTest((o) => m.zuMpmCreateSolver(o));
    out.selfTestMs = performance.now() - t0;
    out.lastError = manager.lastError;
    manager.dispose();
    return out;
  })()`, join(OUT, 'selftest-baseline-' + BASELINE.slice(0, 8) + '.json'));
  if (baseSelf.error || !baseSelf.result) process.stdout.write('  基线自检没有返回：' + (baseSelf.error || 'no value') + '\n');
  else process.stdout.write('  基线 ' + BASELINE.slice(0, 8) + ' 自己的生产自检：' + baseSelf.result.selfTest + ' ' + JSON.stringify(baseSelf.result.lastError) + '\n');
  /* SnowFX 5.2 R2：对照组（不参与通过判定）。基线的 19 在顶层引用 17 的常量（ZU_MPM_PARTICLE_FLOATS 等），求值它的 WGSL
   * 模板要把同一提交的 17 一并放进作用域；取不到 WGSL（更老的提交结构不同）时如实记一句、不让整轮以崩溃收场。 */
  let wgsl = null;
  try {
    wgsl = new Function(oldFiles('17-mpm-solver.js') + '\n' + oldFiles('19-gpu-mpm.js') + '\nreturn ZU_GPU_MPM_WGSL;')();   // 按模板字符串原义求值基线提交的 WGSL
  } catch (e) {
    process.stdout.write('  基线 ' + BASELINE.slice(0, 8) + ' 的 WGSL 取不到（对照组跳过，不参与通过判定）：' + String(e && e.message || e) + '\n');
  }
  if (wgsl) {
    const base = await runOnce('baseline', fill('substep-page.js', { wgsl, tag: 'baseline-' + BASELINE.slice(0, 8) }), join(OUT, 'substep-baseline-' + BASELINE.slice(0, 8) + '.json'));
    if (base.error || !base.result) process.stdout.write('  基线对照没有返回（不参与通过判定）：' + (base.error || 'no value') + '\n');
    else process.stdout.write('  基线 ' + BASELINE.slice(0, 8) + ' 240 子步：' + JSON.stringify(base.result.final) + '\n（对照组不参与通过判定）\n');
  }
}
process.stdout.write('证据写入 ' + OUT + '\n层级：Chromium 无头＋真实 GPU；ZCode Electron 隔离世界未验证。\n');
process.exit(failed ? 1 : 0);
