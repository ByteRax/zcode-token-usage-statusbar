#!/usr/bin/env node
'use strict';
/* aqe_blackbox_seq.cjs — AQE 2.0 种子序列黑盒 runner（spec 05「Black-box First / 固定 seed 状态序列」）。
 *
 * 对一个 URL（隔离夹具/复刻页）按固定 seed 生成可复现的交互序列（真实指针/键盘事件，绝不直改内部状态），
 * 每步之后检查不变量（console 错误数、必需元素仍在、aria 状态一致性）。失败时输出 seed、完整动作序列与
 * 最短复现（截至失败步），有界执行（--steps 上限 + --seconds 超时），零残留（Chrome 用完即杀、profile 即删）。
 *
 * 动作池（可按目标扩展，须是用户可达的操作）：
 *   click <selector> · key <k> · reload · resize <w> <h>
 * 不变量（每步之后检查）：
 *   errors:0                 console 错误数不再增长
 *   --expect <selector>      元素必须始终存在且可见（可多次给出；对抗审查 2026-12-08 补——
 *                            只查 console+aria 会漏「点了没反应」类缺陷）
 *   aria-consistency         [aria-expanded] 与受控区可见性一致（fixture 形状）
 * 截断如实报：预算内没跑完计划＝UNVERIFIED 退出码 2（不是 PASS；对抗审查发现截断曾被当通过）
 *
 * 用法:
 *   node scripts/aqe_blackbox_seq.cjs --url <file-or-http-url> --seed 20261208 --steps 40 \
 *       [--click .setting-row] [--click #toggle] [--out <目录>]
 * 退出码：0 序列通过；1 不变量失败（明细+复现序列写入 <out>/seq-failure.json）；2 无法启动（NO_CHROME 等）。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ua = require('./ui_visual_accept.cjs');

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
    } else {
      plan.push({ kind: 'click', selector: pick.selector });
    }
  }
  return plan;
}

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

async function main(argv) {
  const opt = { seed: 20261208, steps: 40, out: path.join(os.tmpdir(), 'aqe-seq-' + Date.now()), actions: [], expect: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--url') opt.url = argv[++i];
    else if (argv[i] === '--seed') opt.seed = Number(argv[++i]);
    else if (argv[i] === '--steps') opt.steps = Number(argv[++i]);
    else if (argv[i] === '--seconds') opt.seconds = Number(argv[++i]);
    else if (argv[i] === '--out') opt.out = argv[++i];
    else if (argv[i] === '--click') opt.actions.push({ kind: 'click', selector: argv[++i] });
    else if (argv[i] === '--key') opt.actions.push({ kind: 'key', key: argv[++i] });
    else if (argv[i] === '--expect') opt.expect.push(argv[++i]);
    else { console.error('未知参数：' + argv[i]); return 2; }
  }
  if (!opt.url) { console.error('用法: --url <url> [--seed n] [--steps n] --click <sel>… [--key k]… [--expect <sel>]… [--out <目录>]'); return 2; }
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
    const c = await ua.connect(port);
    try { await c.send('Log.enable'); } catch (e) { /* 可省 */ }
    let errors = 0;
    c.on((m) => { if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors++; });
    // 初始导航：序列从目标页面开始，不是 about:blank
    await c.send('Page.enable');
    await c.send('Page.navigate', { url: opt.url });
    await c.evalIn(`new Promise((res) => { if (document.readyState === 'complete') res(1); else addEventListener('load', () => res(1)); })`);
    const deadline = Date.now() + (opt.seconds ? opt.seconds * 1000 : 120000);
    let truncated = false;
    for (let i = 0; i < plan.length; i++) {
      if (Date.now() > deadline) {
        truncated = true;   // 预算内没跑完＝UNVERIFIED（对抗审查 2026-12-08：截断曾被当 PASS）
        record.results.push({ step: i, note: 'deadline（有界停止，剩余步骤未执行，不算通过）' });
        break;
      }
      const act = plan[i];
      try {
        if (act.kind === 'reload') {
          await c.send('Page.enable');
          await c.send('Page.navigate', { url: opt.url });
          await c.evalIn(`new Promise((res) => { if (document.readyState === 'complete') res(1); else addEventListener('load', () => res(1)); })`);
        } else if (act.kind === 'resize') {
          await c.send('Emulation.setDeviceMetricsOverride', { width: act.w, height: act.h, deviceScaleFactor: 1, mobile: false });
        } else if (act.kind === 'key') {
          const kc = act.key === 'Tab' ? 9 : 0;
          await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: act.key, code: act.key, windowsVirtualKeyCode: kc });
          await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: act.key, code: act.key, windowsVirtualKeyCode: kc });
        } else {
          const center = await c.evalIn(`(function(){ var t = document.querySelector(${JSON.stringify(act.selector)});
            if (!t) return null; var b = t.getBoundingClientRect();
            if (b.width <= 0 || b.height <= 0) return null;
            return JSON.stringify([b.x + b.width / 2, b.y + b.height / 2]); })()`);
          if (!center) throw new Error('not clickable: ' + act.selector);
          const [x, y] = JSON.parse(center);
          await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
          await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
          await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        }
        await ua.sleep(60);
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
        record.ok = false;
        record.failedAt = i;
        record.failure = { error: String(e.message || e) };
        break;
      }
    }
    record.truncated = truncated;
    c.close();
  } catch (e) {
    record.ok = false;
    record.failure = { error: String(e.message || e) };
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
  console.log(`SEQ ${record.ok && !record.truncated ? 'PASS' : record.ok ? 'UNVERIFIED(截断)' : 'FAIL'} seed=${opt.seed} steps=${plan.length} shortest_repro=${shortest} -> ${out}`);
  return exit;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e && e.stack || e); process.exit(2); });
module.exports = { mulberry32, buildPlan };
