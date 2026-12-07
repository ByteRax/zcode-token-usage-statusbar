#!/usr/bin/env node
/* RaxBox Performance · 浮层打开延迟与空闲开销基准（手动工具，不进 node --test 发现集）。
 *
 * 同一条真实数据链：合成库（tests/helpers/perf_fixture.py）→ 真实 zusage.py json 快照 → 隔离 Chromium 里的
 * 真实 overlay.js。量的是经典速度卡（--mode v3）与性能 HUD（--mode hud，P1 起）在同一份夹具上的打开延迟、
 * DOM 规模、监听与堆、空闲定时器回调，给性能预算（specs/raxbox-performance.md §14）提供同机 A/B 基线。
 * 不连正在运行的宿主、不读个人数据、页面屏蔽全部网络请求。
 *
 * 口径：
 * - 悬停门槛与渲染分开记：--hover-delay 是浮层自己的悬停门槛（zusage3.tipHoverMs），不进渲染延迟；
 *   渲染延迟 = 指针事件之前在页面内打的时刻戳到浮层首次可见（MutationObserver 同步回调）的差，
 *   另记其后首帧（requestAnimationFrame）。
 * - 先预热 5 次（不计样本），再量 --runs 次；分位用最近秩 ceil(p·n)。
 * - 50 次开合前后各取一次（先强制 GC）window / document / body 的事件监听数与堆；
 *   空闲段统计定时器回调次数与脚本、布局耗时增量。
 *
 * 量不到的东西（别拿它下结论）：
 * - 「渲染延迟」含调试协议往返与事件调度，不含光栅化与合成；为避开浮层对指针移动的 150ms 节流，
 *   每次归位后等一拍再移入，所以快速划过场景还要再加最多一个节流窗。
 * - 监听数只数 window / document / body 三个目标的本层监听，元素级与子树监听不可见。
 * - 定时器计数只覆盖插桩之后新建的定时器，开机期常驻定时器与 0 延时的一次性定时器不计；
 *   脚本耗时含本工具自己的逐帧循环，是单线程脚本时间，不是进程 CPU 百分点。
 * - 这里是隔离浏览器里的浮层页面：没有宿主、主进程域与常驻 Python，量不到进程 RSS 与真实 CPU。
 *
 * 用法：node tests/perf-hud-bench.cjs [--mode v3|hud] [--runs 60] [--idle-ms 10000] [--hover-delay 0]
 *                                   [--smoke] [--json <路径>] [--chrome <可执行文件>]
 *   --smoke  只量 1 次打开，跳过 50 次开合与空闲段（发现集里的冒烟用例用）。
 * 退出码：0 量到样本；2 起不来或没有样本（不代表被测通过或预算达标）。 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt; };
const MODE = opt('mode', 'v3');
const SMOKE = args.includes('--smoke');
const WARMUP = 5;
const RUNS = SMOKE ? 1 : Math.max(1, Number(opt('runs', 60)) | 0);
const IDLE_MS = Math.max(0, Number(opt('idle-ms', 10000)) | 0);
const HOVER_DELAY = Math.max(0, Number(opt('hover-delay', 0)) | 0);
if (MODE !== 'v3' && MODE !== 'hud') { console.error('--mode 只认 v3 或 hud'); process.exit(2); }
if (opt('chrome', '') !== '') process.env.ZUSAGE_TEST_CHROME = opt('chrome', '');

const REPO = path.join(__dirname, '..');
const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const SEL = MODE === 'hud' ? '.zu-perf-hud' : '.zu-sv3-root';
const SPEED_CELL = '#pane-a .zusage-root .it.zu-speed';
const VISIBLE_FN = `(() => { for (const el of document.querySelectorAll(${JSON.stringify(SEL)})) {
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  if (r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0') return true; }
  return false; })`;
const VISIBLE = VISIBLE_FN + '()';
const CELL_MOUNTED = `(() => { const c = document.querySelector(${JSON.stringify(SPEED_CELL)}); return !!c && c.getBoundingClientRect().width > 0; })()`;

const sorted = list => [...list].sort((a, b) => a - b);
const percentile = (list, p) => list.length ? list[Math.max(0, Math.min(list.length - 1, Math.ceil(list.length * p) - 1))] : null;
const round = (v, d = 2) => v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d;
function stats(list) {
  const s = sorted(list);
  const mean = s.length ? s.reduce((a, b) => a + b, 0) / s.length : null;
  return { n: s.length, p50: round(percentile(s, 0.5)), p95: round(percentile(s, 0.95)),
           max: s.length ? round(s[s.length - 1]) : null, mean: round(mean) };
}

(async () => {
  /* HUD 拒跑先于「有没有浏览器」：它只看 overlay.js 的源码，不需要起浏览器，所以没有 Chromium 的机器上也给出同一句原因 */
  if (MODE === 'hud' && fs.readFileSync(path.join(REPO, 'overlay.js'), 'utf8').indexOf('zu-perf-hud') < 0) {
    console.error('跳过：当前 overlay.js 里没有性能 HUD（zu-perf-hud），HUD 模式要等它实现后才有意义');
    process.exit(2);
  }
  const fx = require('./helpers/pill-theme-fixture.cjs');
  if (fx.skipReason) { console.error('跳过：' + fx.skipReason); process.exit(2); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-perf-bench-'));
  process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }); } catch {} });

  /* 1. 合成库 + 真实快照。会话 id 改名成夹具窗格的 sid_a，浮层按本窗格会话绑定。 */
  const db = path.join(tmp, 'db.sqlite');
  execFileSync(PY, ['-B', path.join(REPO, 'tests', 'helpers', 'perf_fixture.py'), tmp, 'full'], { stdio: 'pipe' });
  const env = { PATH: process.env.PATH, HOME: tmp, USERPROFILE: tmp, ZCODE_SESSION_DB_PATH: db };
  const raw = JSON.parse(execFileSync(PY, ['-B', path.join(REPO, 'zusage.py'), 'json', 'sess_main_a'],
    { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }).replace(/sess_main_a/g, 'sid_a'));
  /* 主进程 pushOnce 推给渲染端之前补的三个字段照抄（inject-main.cjs pushOnce）：没有 remote_evidence === false
   * 时浮层按「可能有远端」fail-closed 显示零值，不是浮层的问题。 */
  const snap = Object.assign({}, raw, { mine: 'sid_a', scope_bindings: {}, remote_evidence: false });

  /* 2. 隔离浏览器 + 真实浮层 */
  const after = [];
  const b = await fx.startBrowser({ after: fn => after.push(fn) });
  const ls = {};
  ls['zusage3.tipHoverMs'] = String(HOVER_DELAY);   // 0 = 划过即显：不写这个键就吃 500ms 缺省门槛
  const overlaySrc = fs.readFileSync(path.join(REPO, 'overlay.js'), 'utf8');
  if (MODE === 'hud') ls['zusage3.hudMode'] = JSON.stringify('v4');
  await fx.reset(b, { ls, withKernel: true });   // 线上注入序：先 turn-stats.js 再 overlay.js
  await b.call('Performance.enable');   // Performance.getMetrics 要先启用
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(snap)})`);
  await b.waitFor(CELL_MOUNTED, 'speed cell did not mount', 400);
  await b.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);

  /* 3. 页面内计时：__arm 置真后，浮层首次可见时记 DOM 时刻与其后首帧；定时器回调只计数不改变行为 */
  await b.evaluate(`(() => {
    const visible = ${VISIBLE_FN};
    window.__bench = { armed: false, t0: 0, tMut: 0, tFrame: 0, timeouts: 0, intervals: 0, count: false };
    window.__benchVisible = visible;
    new MutationObserver(() => { const s = window.__bench; if (s.armed && visible()) { s.armed = false; s.tMut = performance.now(); } })
      .observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    (function loop() { requestAnimationFrame(() => { const s = window.__bench; if (s.tMut && !s.tFrame) s.tFrame = performance.now(); loop(); }); })();
    const si = window.setInterval, st = window.setTimeout;
    const wrap = fn => function (cb, ms, ...rest) {
      return fn.call(this, function (...a) { if (window.__bench.count && ms > 0) window.__bench[fn === si ? 'intervals' : 'timeouts']++; return cb.apply(this, a); }, ms, ...rest);
    };
    window.setInterval = wrap(si); window.setTimeout = wrap(st);
  })()`);
  const cell = await b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(SPEED_CELL)});
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y);
    return { x, y, w: r.width, h: r.height, hit: !!hit && (hit === el || el.contains(hit)) }; })()`);
  if (!cell.hit) throw new Error('速度格中心点被别的元素盖住，悬停打不到：' + JSON.stringify(cell));
  const mouse = pt => b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(pt.x), y: Math.round(pt.y) });
  const PARK = { x: 2, y: 2 };
  const waitState = async (want, budget = 240) => {
    for (let i = 0; i < budget; i++) { if ((await b.evaluate('window.__benchVisible()')) === want) return; await fx.delay(25); }
    throw new Error('浮层未' + (want ? '出现' : '收起'));
  };
  /* 渲染端把真实指针移动节流到 150ms：归位后等一拍再移到目标，否则第二次移动被节流吞掉 */
  const park = async () => { await mouse(PARK); await fx.delay(230); };
  const open = async () => {
    await park(); await waitState(false);
    await b.evaluate(`(() => { const s = window.__bench; s.tMut = 0; s.tFrame = 0; s.armed = true; s.t0 = performance.now(); })()`);
    await mouse(cell);
    await waitState(true);
    return b.evaluate(`(() => { const s = window.__bench; return { mut: s.tMut - s.t0, frame: (s.tFrame || s.tMut) - s.t0, seen: !!s.tFrame }; })()`);
  };
  const close = async () => { await park(); await waitState(false); };
  const listeners = async () => {
    const out = {};
    for (const expr of ['window', 'document', 'document.body']) {
      const o = await b.call('Runtime.evaluate', { expression: expr });
      out[expr] = (await b.call('DOMDebugger.getEventListeners', { objectId: o.result.objectId, depth: 0 })).listeners.length;
    }
    return out;
  };
  const heap = async () => { await b.call('HeapProfiler.collectGarbage'); return round((await b.call('Runtime.getHeapUsage')).usedSize / 1048576); };
  const perfDelta = async ms => {
    const get = async () => Object.fromEntries((await b.call('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    const a = await get(); await fx.delay(ms); const c = await get();
    const d = (k) => (a[k] !== undefined && c[k] !== undefined) ? round((c[k] - a[k]) * 1000, 1) : null;
    return { script_ms: d('ScriptDuration'), task_ms: d('TaskDuration'), layout_ms: d('LayoutDuration') };
  };

  /* 4. 预热 WARMUP 次（不计样本），再量 --runs 次 */
  for (let i = 0; i < WARMUP; i++) { await open(); await close(); }
  const first = await open();
  const mut = [first.mut], frame = [first.frame];
  for (let i = 1; i < RUNS; i++) { const r = await open(); mut.push(r.mut); frame.push(r.frame); await fx.delay(30); }
  await close();
  if (mut.some(v => !Number.isFinite(v) || v < 0)) throw new Error('计时无效：' + JSON.stringify(mut));

  /* 5. DOM 规模与堆（开 / 关两态） */
  const domClosed = await b.evaluate(`document.getElementsByTagName('*').length`);
  await open(); await fx.delay(150);
  const domOpen = await b.evaluate(`(() => ({ all: document.getElementsByTagName('*').length,
    panel: Array.from(document.querySelectorAll(${JSON.stringify(SEL)})).reduce((n, el) => n + el.getElementsByTagName('*').length, 0) }))()`);
  const heapOpen = await heap();
  await close(); await fx.delay(200);
  const heapClosed = await heap();

  /* 6. 50 次开合前后：监听数与堆（--smoke 跳过） */
  let before = null, afterCycles = null;
  if (!SMOKE) {
    before = { listeners: await listeners(), heap: await heap() };
    for (let i = 0; i < 50; i++) { await open(); await close(); }
    await fx.delay(500);
    afterCycles = { listeners: await listeners(), heap: await heap() };
  }

  /* 7. 空闲：无输入、浮层关闭 */
  let idlePerf = { script_ms: null, task_ms: null, layout_ms: null }, idle = { timeouts: null, intervals: null };
  if (!SMOKE && IDLE_MS > 0) {
    await b.evaluate(`(() => { const s = window.__bench; s.timeouts = 0; s.intervals = 0; s.count = true; })()`);
    idlePerf = await perfDelta(IDLE_MS);
    idle = await b.evaluate(`(() => { const s = window.__bench; s.count = false; return { timeouts: s.timeouts, intervals: s.intervals }; })()`);
  }
  const browser = await b.evaluate(`({ ua: navigator.userAgent, vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio })`);
  const pluginVersion = (overlaySrc.match(/^\s*var VERSION = "(v\d+)";/m) || [])[1] || null;
  const out = {
    schema: 2, mode: MODE, hover_delay_ms: HOVER_DELAY, runs: RUNS, idle_ms: SMOKE ? 0 : IDLE_MS, warmup: WARMUP, smoke: SMOKE,
    environment: {
      node: process.version, platform: process.platform, os_release: os.release(), arch: process.arch,
      cpu: os.cpus()[0].model.trim(), cores: os.cpus().length, load: os.loadavg().map(v => round(v)), browser,
      host: "isolated-chromium（无宿主：不含主进程域与常驻 Python）", plugin_version: pluginVersion,
      turn_stats: true, fixture: "tests/helpers/perf_fixture.py full · 会话 sess_main_a · 快照经真实 zusage.py json",
      warm_cold: "暖（预热 " + WARMUP + " 次后取样）；首开单列 first_open_ms",
      overlay_bytes: fs.statSync(path.join(REPO, 'overlay.js')).size, frame_bytes: Buffer.byteLength(JSON.stringify(snap)) },
    render_ms: { dom_visible: stats(mut), first_frame: stats(frame) }, first_open_ms: round(first.mut),
    cell: { w: round(cell.w, 1), h: round(cell.h, 1) },
    dom: { total_closed: domClosed, total_open: domOpen.all, panel_subtree: domOpen.panel }, heap_mb: { open: heapOpen, closed: heapClosed },
    cycles_50: { before, after: afterCycles },
    idle: { timer_callbacks: idle.timeouts, interval_callbacks: idle.intervals, ...idlePerf },
  };
  if (opt('json', '') !== '') {
    const file = path.resolve(opt('json', ''));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(out, null, 1));
  }
  console.log(`[${MODE}] 悬停门槛 ${HOVER_DELAY}ms · ${RUNS} 次打开 · 速度格 ${out.cell.w}×${out.cell.h}px`);
  console.log(`  渲染延迟（DOM 可见） P50 ${out.render_ms.dom_visible.p50}ms · P95 ${out.render_ms.dom_visible.p95}ms · 最大 ${out.render_ms.dom_visible.max}ms`);
  console.log(`  渲染延迟（其后首帧） P50 ${out.render_ms.first_frame.p50}ms · P95 ${out.render_ms.first_frame.p95}ms`);
  console.log(`  DOM 节点：关闭 ${out.dom.total_closed} · 打开 ${out.dom.total_open}（浮层子树 ${out.dom.panel_subtree}；浮层常驻 DOM 靠显隐）`);
  console.log(`  堆 MB：打开 ${out.heap_mb.open} · 关闭 ${out.heap_mb.closed}`);
  if (!SMOKE) {
    console.log(`  50 次开合：监听 ${JSON.stringify(before.listeners)} → ${JSON.stringify(afterCycles.listeners)} · 堆 ${before.heap} → ${afterCycles.heap} MB`);
    console.log(`  空闲 ${IDLE_MS}ms：定时器回调 ${out.idle.timer_callbacks}（interval ${out.idle.interval_callbacks}）· 脚本 ${out.idle.script_ms}ms · 布局 ${out.idle.layout_ms}ms`);
  }
  console.log(`  环境：${browser.ua} · ${browser.vw}×${browser.vh} @${browser.dpr} · ${out.environment.platform} ${out.environment.os_release} ${out.environment.arch} · ${out.environment.cpu} ${out.environment.cores} 核 · load ${out.environment.load.join('/')} · 插件 ${pluginVersion} · overlay ${out.environment.overlay_bytes} 字节 · 帧 ${out.environment.frame_bytes} 字节`);
  for (const fn of after.reverse()) { try { await fn(); } catch {} }
})().catch(err => { console.error(err && err.stack || err); process.exit(2); });
