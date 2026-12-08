#!/usr/bin/env node
'use strict';
/* aqe_blackbox_seq.cjs — AQE 2.0 种子序列黑盒 runner（spec 05「Black-box First / 固定 seed 状态序列」）。
 *
 * 对一个 URL（隔离夹具/复刻页）按固定 seed 生成可复现的交互序列（真实指针/键盘事件，绝不直改内部状态），
 * 每步之后检查不变量（console 错误数、必需元素仍在、aria 状态一致性）。失败时输出 seed、完整动作序列与
 * 最短复现（截至失败步），有界执行（--steps 上限 + --seconds 超时），零残留（Chrome 用完即杀、profile 即删）。
 *
 * 动作池（可按目标扩展，须是用户可达的操作）：
 *   click <selector> · dblclick <selector>（快速双击/连续开关） · key <k> · reload · resize <w> <h>
 *   focus_blur（隔离实例内的 window blur/focus 往返，事件级，不触碰真实宿主）
 *   narrow_wide（视口 320↔460 快速切换，QA-02 窄屏组合）
 * 生命周期探针（--lifecycle，QA-02/QA-03）：计划池自动追加 dblclick/focus_blur/narrow_wide，序列结束后跑
 *   checkLifecycleInvariants：aria-expanded/aria-controls 一致、console 错误与未捕获异常为 0、无重复 ID /
 *   无泄漏的孤儿 overlay 根、快速开关 toggle 两次后 aria-expanded 与 preview 可见性精确复原（无监听器累积）。
 *   夹具形状：#toggle[aria-expanded][aria-controls]（受控区默认 #preview），overlay 根标记 [data-aqe-overlay]。
 *
 * 等待策略（QA-02）：动作后用 waitForStable（两帧 rAF + MutationObserver 沉降）替代固定 sleep；
 *   有界 maxMs（默认 400ms），页面正在导航/持续动画时到点即返，绝不悬挂。
 *
 * 序列最小化（QA-05）：失败后若时间预算还有余量（--minimize 默认开，--no-minimize 关闭），用有界 ddmin
 *   （minimizeSequence：分块移除 + 单步剪枝，≤ --minimize-trials 次重放）把失败前缀缩成最短复现，
 *   连同 minimized_repro 一起写入 seq-failure.json（与 seed/plan/failedAt/failure 并列）。
 *
 * 不变量（每步之后检查）：
 *   errors:0                 console 错误/未捕获异常数不再增长
 *   --expect <selector>      元素必须始终存在且可见（可多次给出；对抗审查 2026-12-08 补——
 *                            只查 console+aria 会漏「点了没反应」类缺陷）
 *   aria-consistency         [aria-expanded] 与受控区可见性一致（fixture 形状）
 * 截断如实报：预算内没跑完计划＝UNVERIFIED 退出码 2（不是 PASS；对抗审查发现截断曾被当通过）
 *
 * 用法:
 *   node scripts/aqe_blackbox_seq.cjs --url <file-or-http-url> --seed 20261208 --steps 40 \
 *       [--click .setting-row] [--click #toggle] [--dblclick #toggle] [--focus-blur] [--narrow-wide] \
 *       [--lifecycle] [--expect <sel>]… [--seconds 120] [--no-minimize] [--minimize-trials 25] [--out <目录>]
 * 退出码：0 序列通过；1 不变量失败（明细+复现序列写入 <out>/seq-failure.json）；2 无法启动（NO_CHROME 等）。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ua = require('./ui_visual_accept.cjs');

const LIFECYCLE_DEFAULTS = { toggle: '#toggle', overlaySelector: '[data-aqe-overlay]' };

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildPlan(seed, steps, actions) {
  /* 由 seed 确定性生成动作序列：同一 seed 恒得同一序列（可复现、可缩短）。 */
  const rnd = mulberry32(seed);
  const plan = [];
  for (let i = 0; i < steps; i++) {
    const pick = actions[Math.floor(rnd() * actions.length) % actions.length];
    if (pick.kind === 'resize') {
      plan.push({ kind: 'resize', w: 320 + Math.floor(rnd() * 260), h: 340 });
    } else if (pick.kind === 'reload') {
      plan.push({ kind: 'reload' });
    } else if (pick.kind === 'key') {
      plan.push({ kind: 'key', key: pick.key });
    } else if (pick.kind === 'dblclick') {
      plan.push({ kind: 'dblclick', selector: pick.selector });   // 快速双击/连续开关
    } else if (pick.kind === 'focus_blur') {
      plan.push({ kind: 'focus_blur' });                          // 失焦/恢复往返
    } else if (pick.kind === 'narrow_wide') {
      plan.push({ kind: 'narrow_wide', w1: 320, w2: 460, h: 340 }); // 窄↔宽视口切换
    } else {
      plan.push({ kind: 'click', selector: pick.selector });
    }
  }
  return plan;
}

/* ---------- 硬超时包装（对抗审查 Q04 M3：--seconds 约束单次 CDP 调用，绝不悬挂） ---------- */
function withTimeout(promise, ms, label) {
  const limit = Math.max(1, ms);
  let timer = null;
  const timeoutP = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(`deadline_timeout:${label || 'cdp'}(${limit}ms)`)), limit);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeoutP]).finally(() => { if (timer) clearTimeout(timer); });
}

function wrapBoundedClient(raw, getRemainingMs) {
  const cap = (floorMs) => Math.max(50, Math.min(floorMs, getRemainingMs()));
  return {
    send: (method, params) => withTimeout(raw.send(method, params), cap(15000), 'send:' + method),
    evalIn: (expr) => withTimeout(raw.evalIn(expr), cap(15000), 'evalIn'),
    on: (l) => raw.on(l),
    close: () => raw.close(),
  };
}

/* ---------- 条件等待（QA-02：测试先等待稳定条件而非固定 sleep） ---------- */
async function waitForStable(c, maxMs = 400) {
  /* 两帧 rAF + MutationObserver 沉降（连续 32ms 无 DOM/aria 变更）；有界 maxMs，绝不悬挂；
   * 页面内也带 maxMs 定时清理，防止超时后在页面里残留 observer / rAF 句柄（对抗审查 Q04 m2）。 */
  const start = Date.now();
  const limit = Math.max(1, maxMs);
  let settled = 0;
  try {
    settled = await Promise.race([
      c.evalIn(`(new Promise(function (res) {
        var done = false; var frames = 0; var last = -1e9; var rafId = 0;
        var obs = new MutationObserver(function () { last = performance.now(); });
        obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
        function finish(val) { if (done) return; done = true; try { obs.disconnect(); } catch (e) {} if (rafId) cancelAnimationFrame(rafId); res(val); }
        var guard = setTimeout(function () { finish(0); }, ${limit});
        (function tick(now) {
          if (done) return;
          if (frames >= 2 && now - last >= 32) { clearTimeout(guard); finish(1); return; }
          frames += 1; rafId = requestAnimationFrame(tick);
        })(performance.now());
      }))`),
      ua.sleep(limit).then(() => 0),
    ]);
  } catch (e) { settled = 0; }   // eval 失败（导航中/页面销毁）也不悬挂
  return !!settled && (Date.now() - start) <= maxMs + 100;
}

/* ---------- 不变量 ---------- */
async function evaluateState(c) {
  return c.evalIn(`(function () {
    var toggles = Array.from(document.querySelectorAll('[aria-expanded][aria-controls]'));
    var inconsistent = toggles.filter(function (t) {
      var p = document.getElementById(t.getAttribute('aria-controls'));
      if (!p) return false;
      var vis = !p.hidden && getComputedStyle(p).display !== 'none';
      return String(vis) !== t.getAttribute('aria-expanded');
    }).map(function (t) { return t.id || t.getAttribute('aria-controls'); });
    return JSON.stringify({ inconsistent: inconsistent });
  })()`);
}

async function missingExpect(c, selectors) {
  /* --expect 存在性不变量：点名元素必须始终存在且可见（「点了没反应」类缺陷的兜底探针）。 */
  const gone = [];
  for (const sel of selectors || []) {
    const ok = await c.evalIn(`(function(){ var t = document.querySelector(${JSON.stringify(sel)});
      if (!t) return false; var b = t.getBoundingClientRect(); return b.width > 0 && b.height > 0; })()`);
    if (!ok) gone.push(sel);
  }
  return gone;
}

async function centerOf(c, selector) {
  const center = await c.evalIn(`(function(){ var t = document.querySelector(${JSON.stringify(selector)});
    if (!t) return null; var b = t.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) return null;
    return JSON.stringify([b.x + b.width / 2, b.y + b.height / 2]); })()`);
  if (!center) throw new Error('not clickable: ' + selector);
  return JSON.parse(center);
}

async function clickAt(c, selector) {
  const [x, y] = await centerOf(c, selector);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

/* ---------- 动作执行（主循环与最小化重放共用） ---------- */
async function navigateFresh(c, url) {
  await c.send('Page.enable');
  await c.send('Page.navigate', { url });
  await c.evalIn(`new Promise((res) => { if (document.readyState === 'complete') res(1); else addEventListener('load', () => res(1)); })`);
}

async function performAction(c, act, url) {
  if (act.kind === 'reload') { await navigateFresh(c, url); return; }
  if (act.kind === 'resize') {
    await c.send('Emulation.setDeviceMetricsOverride', { width: act.w, height: act.h, deviceScaleFactor: 1, mobile: false });
    return;
  }
  if (act.kind === 'narrow_wide') {
    await c.send('Emulation.setDeviceMetricsOverride', { width: act.w1, height: act.h, deviceScaleFactor: 1, mobile: false });
    await waitForStable(c);
    await c.send('Emulation.setDeviceMetricsOverride', { width: act.w2, height: act.h, deviceScaleFactor: 1, mobile: false });
    return;
  }
  if (act.kind === 'key') {
    const kc = act.key === 'Tab' ? 9 : 0;
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: act.key, code: act.key, windowsVirtualKeyCode: kc });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: act.key, code: act.key, windowsVirtualKeyCode: kc });
    return;
  }
  if (act.kind === 'focus_blur') {
    /* 隔离 headless 实例内的失焦/恢复往返（事件级；不触碰真实宿主窗口）。 */
    await c.evalIn(`(function(){ window.dispatchEvent(new window.Event('blur')); return 1; })()`);
    await ua.sleep(30);
    await c.evalIn(`(function(){ window.dispatchEvent(new window.Event('focus')); return 1; })()`);
    return;
  }
  /* click / dblclick：真实指针事件（dblclick 用 clickCount 1→2 的快速连击，暴露监听器累积/状态漂移） */
  const [x, y] = await centerOf(c, act.selector);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  if (act.kind === 'dblclick') {
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 2 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 2 });
  }
}

/* ---------- 生命周期不变量（--lifecycle，QA-02/QA-03） ---------- */
async function checkLifecycleInvariants(c, opts = {}) {
  const toggleSel = opts.toggle || LIFECYCLE_DEFAULTS.toggle;
  const overlaySel = opts.overlaySelector || LIFECYCLE_DEFAULTS.overlaySelector;
  const errors = opts.errors || 0;
  const read = `(function () {
    var out = { expanded: null, previewVisible: null };
    var t = document.querySelector(${JSON.stringify(toggleSel)});
    if (t) {
      out.expanded = t.getAttribute('aria-expanded');
      var ctrl = t.getAttribute('aria-controls');
      var p = ctrl ? document.getElementById(ctrl) : null;
      out.previewVisible = p ? (!p.hidden && getComputedStyle(p).display !== 'none') : null;
    }
    var ids = Array.prototype.map.call(document.querySelectorAll('[id]'), function (e) { return e.id; });
    out.duplicateIds = ids.filter(function (v, i) { return ids.indexOf(v) !== i; });
    out.overlayRoots = document.querySelectorAll(${JSON.stringify(overlaySel)}).length;
    return JSON.stringify(out);
  })()`;
  const before = JSON.parse((await c.evalIn(read)) || '{}');
  /* 快速开关两次：状态必须精确复原——多挂一次监听器/状态机漂移在这里现形。 */
  await clickAt(c, toggleSel); await waitForStable(c);
  await clickAt(c, toggleSel); await waitForStable(c);
  const after = JSON.parse((await c.evalIn(read)) || '{}');
  const parity = before.expanded !== null && before.expanded === after.expanded
    && before.previewVisible === after.previewVisible;
  const aria = JSON.parse((await evaluateState(c)) || '{}');
  const inconsistent = aria.inconsistent || [];
  const duplicateIds = after.duplicateIds || [];
  const overlayRoots = after.overlayRoots == null ? 0 : after.overlayRoots;
  return {
    ok: !inconsistent.length && !duplicateIds.length && overlayRoots <= 1 && parity && errors === 0,
    ariaInconsistent: inconsistent,
    duplicateIds,
    overlayRoots,            // 多次 reload/再注入后 >1 ＝ 孤儿 overlay 根泄漏
    toggleParity: parity,
    toggleBefore: { expanded: before.expanded, previewVisible: before.previewVisible },
    toggleAfter: { expanded: after.expanded, previewVisible: after.previewVisible },
    consoleErrors: errors,
  };
}

/* ---------- 序列最小化（QA-05：有界 ddmin） ---------- */
async function minimizeSequence(failingSteps, testFn, maxTrials = 25) {
  /* 给定失败前缀与「该序列是否仍复现失败」的 testFn（同步或异步），用有界 ddmin 找更短的失败序列：
   * 分块移除（从一半粒度开始，失败则收缩粒度重置）+ 单步剪枝；trials 硬上限 maxTrials，绝不无限试。
   * 返回 { originalLength, minimizedLength, steps, trials }；steps 恒仍是失败序列（best 只在复现时替换）。 */
  const originalLength = Array.isArray(failingSteps) ? failingSteps.length : 0;
  let best = Array.isArray(failingSteps) ? failingSteps.slice() : [];
  let trials = 0;
  const fails = async (cand) => {
    if (!cand.length || trials >= maxTrials) return false;
    trials += 1;
    return !!(await testFn(cand));
  };
  let chunkSize = Math.max(1, Math.floor(best.length / 2));
  while (chunkSize >= 1 && trials < maxTrials) {
    let removed = false;
    let i = 0;
    while (i < best.length && trials < maxTrials) {
      const candidate = best.slice(0, i).concat(best.slice(i + chunkSize));
      if (await fails(candidate)) { best = candidate; removed = true; }
      else i += chunkSize;
    }
    if (!removed) chunkSize = Math.floor(chunkSize / 2);
    else if (best.length > 1) chunkSize = Math.max(1, Math.floor(best.length / 2));
  }
  return { originalLength, minimizedLength: best.length, steps: best, trials };
}

/* ---------- main ---------- */
async function main(argv) {
  const opt = { seed: 20261208, steps: 40, out: path.join(os.tmpdir(), 'aqe-seq-' + Date.now()),
    actions: [], expect: [], lifecycle: false, minimize: true, minimizeTrials: 25 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--url') opt.url = argv[++i];
    else if (argv[i] === '--seed') opt.seed = Number(argv[++i]);
    else if (argv[i] === '--steps') opt.steps = Number(argv[++i]);
    else if (argv[i] === '--seconds') opt.seconds = Number(argv[++i]);
    else if (argv[i] === '--out') opt.out = argv[++i];
    else if (argv[i] === '--click') opt.actions.push({ kind: 'click', selector: argv[++i] });
    else if (argv[i] === '--key') opt.actions.push({ kind: 'key', key: argv[++i] });
    else if (argv[i] === '--dblclick') opt.actions.push({ kind: 'dblclick', selector: argv[++i] });
    else if (argv[i] === '--focus-blur') opt.actions.push({ kind: 'focus_blur' });
    else if (argv[i] === '--narrow-wide') opt.actions.push({ kind: 'narrow_wide' });
    else if (argv[i] === '--expect') opt.expect.push(argv[++i]);
    else if (argv[i] === '--lifecycle') opt.lifecycle = true;
    else if (argv[i] === '--minimize') opt.minimize = true;
    else if (argv[i] === '--no-minimize') opt.minimize = false;
    else if (argv[i] === '--minimize-trials') opt.minimizeTrials = Math.max(1, Number(argv[++i]) || 25);
    else { console.error('未知参数：' + argv[i]); return 2; }
  }
  if (!opt.url) {
    console.error('用法: --url <url> [--seed n] [--steps n] --click <sel>… [--dblclick <sel>] [--focus-blur] '
      + '[--narrow-wide] [--lifecycle] [--expect <sel>]… [--seconds n] [--no-minimize] [--minimize-trials n] [--out <目录>]');
    return 2;
  }
  if (opt.lifecycle) {
    /* 组合与生命周期探针：默认把三类生命周期动作并入动作池（QA-02 快速切换/双击、失焦恢复、窄宽切换）。 */
    opt.actions.push({ kind: 'dblclick', selector: LIFECYCLE_DEFAULTS.toggle }, { kind: 'focus_blur' }, { kind: 'narrow_wide' });
  }
  if (!opt.actions.length) {
    opt.actions = [{ kind: 'click', selector: '#toggle' }, { kind: 'click', selector: '.setting-row' }];
  }
  const chromePath = ua.defaultChrome();
  if (!fs.existsSync(chromePath)) { console.log('NO_CHROME 黑盒序列未验证（不是通过）'); return 2; }
  const port = 9800 + (process.pid % 300);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-seq-profile-'));
  const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--window-size=520,420', 'about:blank'],
    { stdio: 'ignore' });
  fs.mkdirSync(opt.out, { recursive: true });
  const plan = buildPlan(opt.seed, opt.steps, opt.actions);
  const record = { seed: opt.seed, url: opt.url, plan, results: [], ok: true, failedAt: null, failure: null };
  let exit = 0;
  try {
    for (let i = 0; i < 60; i++) {
      try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (l.length) break; }
      catch (e) { /* 起来中 */ }
      await ua.sleep(250);
    }
    const deadline = Date.now() + (opt.seconds ? opt.seconds * 1000 : 120000);
    const rawC = await withTimeout(ua.connect(port), Math.max(500, deadline - Date.now()), 'connect');
    const c = wrapBoundedClient(rawC, () => Math.max(50, deadline - Date.now()));
    try { await c.send('Log.enable'); } catch (e) { /* 可省 */ }
    let errors = 0;
    c.on((m) => {
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors++;
      if (m.method === 'Runtime.exceptionThrown') errors++;   // 未捕获异常与 console 错误同权重（QA-03）
    });
    await c.send('Runtime.enable');
    // 初始导航：序列从目标页面开始，不是 about:blank
    await navigateFresh(c, opt.url);
    let truncated = false;
    for (let i = 0; i < plan.length; i++) {
      if (Date.now() > deadline) {
        truncated = true;   // 预算内没跑完＝UNVERIFIED（对抗审查 2026-12-08：截断曾被当 PASS）
        record.results.push({ step: i, note: 'deadline（有界停止，剩余步骤未执行，不算通过）' });
        break;
      }
      const act = plan[i];
      try {
        await performAction(c, act, opt.url);
        await waitForStable(c);   // 条件等待替代固定 sleep（有界，不悬挂）
        const state = JSON.parse((await evaluateState(c)) || '{}');
        const bad = { errorsGrew: errors > 0, inconsistent: state.inconsistent || [],
                      missing: await missingExpect(c, opt.expect) };
        record.results.push({ step: i, action: act, errors, inconsistent: bad.inconsistent, missing: bad.missing });
        if (bad.errorsGrew || bad.inconsistent.length || bad.missing.length) {
          record.ok = false;
          record.failedAt = i;
          record.failure = bad;
          break;
        }
      } catch (e) {
        if (String(e && e.message || '').startsWith('deadline_timeout:')) {
          truncated = true;
          record.results.push({ step: i, note: String(e.message) });
          break;
        }
        record.ok = false;
        record.failedAt = i;
        record.failure = { error: String(e.message || e) };
        break;
      }
    }
    if (opt.lifecycle) {
      try {
        record.lifecycle = await checkLifecycleInvariants(c, { errors });
        if (!record.lifecycle.ok && record.ok) {
          record.ok = false;
          record.failedAt = record.failedAt == null ? Math.max(0, plan.length - 1) : record.failedAt;
          record.failure = record.failure || { lifecycle: record.lifecycle };
        }
      } catch (e) {
        record.lifecycle = { ok: false, error: String(e.message || e) };
        if (record.ok) { record.ok = false; record.failure = { lifecycleError: String(e.message || e) }; }
      }
    }
    /* 序列最小化（QA-05）：失败且预算有余量时，重放式 ddmin 找最短复现（候选=重新导航+重放前缀）。 */
    if (!record.ok && record.failedAt != null && opt.minimize && Date.now() < deadline - 2000) {
      const prefix = plan.slice(0, record.failedAt + 1);
      const replayFails = async (seqSteps) => {
        if (Date.now() >= deadline) return false;   // 墙钟预算在 testFn 内也兜底
        try {
          await navigateFresh(c, opt.url);
          for (const act of seqSteps) {
            await performAction(c, act, opt.url);
            await waitForStable(c);
          }
          const state = JSON.parse((await evaluateState(c)) || '{}');
          const missing = await missingExpect(c, opt.expect);
          return (state.inconsistent || []).length > 0 || missing.length > 0;
        } catch (e) { return false; }   // 重放不出来≠复现，不冤枉
      };
      record.minimized_repro = await minimizeSequence(prefix, replayFails, opt.minimizeTrials);
    }
    record.truncated = truncated;
    c.close();
  } catch (e) {
    record.ok = false;
    record.failure = record.failure || { error: String(e.message || e) };
    exit = 2;
  } finally {
    chrome.kill('SIGTERM');
    await ua.sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 无妨 */ }
  }
  const out = path.join(opt.out, record.ok && !record.truncated ? 'seq-record.json' : 'seq-failure.json');
  fs.writeFileSync(out, JSON.stringify(record, null, 1));
  if (!record.ok && exit !== 2) exit = 1;
  if (record.ok && record.truncated) exit = 2;   // 截断＝UNVERIFIED（不是 PASS）
  const shortest = record.failedAt == null ? plan.length : record.failedAt + 1;
  const minNote = record.minimized_repro ? ` minimized=${record.minimized_repro.minimizedLength}(trials=${record.minimized_repro.trials})` : '';
  console.log(`SEQ ${record.ok && !record.truncated ? 'PASS' : record.ok ? 'UNVERIFIED(截断)' : 'FAIL'} seed=${opt.seed} steps=${plan.length} shortest_repro=${shortest}${minNote} -> ${out}`);
  return exit;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e && e.stack || e); process.exit(2); });
module.exports = { mulberry32, buildPlan, minimizeSequence, waitForStable, withTimeout, wrapBoundedClient, evaluateState, missingExpect, performAction, checkLifecycleInvariants, LIFECYCLE_DEFAULTS };
