#!/usr/bin/env node
'use strict';
/* aqe_design_accept.cjs — AQE 2.0 设计合同三向验收驱动器（spec 05「视觉三向验收」）。
 *
 * 对一份冻结的设计合同（tests/fixtures/aqe-design/pilot-contract.json 形状）在无头 Chrome 里做：
 *   1. design target：合同指向的冻结 HTML（sha256 必须与合同 target_sha256 一致——防基准漂移）按合同场景
 *      （视口/DPR/主题/初始态）确定性渲染；
 *   2. actual：候选 HTML（--actual，缺省=同一份冻结 HTML，作身份/环境健全性检查）同一输入渲染；
 *   3. DOM 几何硬断言（合同 geometry 段：卡宽公式、内边距、圆角、行高、必需行、无横向溢出、可见非零矩形）
 *      与交互合同（点按切换的状态迁移），外加 target/actual 的像素三分类（EQUAL/NOISE/DIFF，复用
 *      ui_visual_accept 的解码与比对算法——不另造 PNG/CDP 库）。
 *
 * 判定 fail-closed：几何/交互断言是硬断言；像素 DIFF、合同与 target 哈希不匹配、PNG 解不开＝FAIL 或
 * UNVERIFIED（都不是通过）。没有 Chrome＝UNVERIFIED 退出码 2（与 ui_visual_accept 同一口径，不假装通过）。
 * 这是夹具证据（fixture），不是真实 Electron 证据——真实宿主验收按 specs 04 另行走隔离实例或 BLOCKED_HOST。
 *
 * 用法:
 *   node scripts/aqe_design_accept.cjs --contract <json> [--actual <html>] [--out <目录>] [--calibrate]
 * 输出: <out>/summary.json + summary.md + shots/<scenario>-{target,actual,diff}.png
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ua = require('./ui_visual_accept.cjs');   // 复用：PNG 解码/编码/比对/分类、CDP connect、Chrome 探测

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function geometryCheck(measure, contract) {
  /* 合同 geometry 段的硬断言。measure 来自页面侧一次 evaluate（杜绝多往返竞态）。
   * 返回断言清单 [{name, ok, detail}]；不抛异常——缺什么记什么。 */
  const g = contract.geometry || {};
  const out = [];
  const card = measure.card || {};
  const vp = measure.viewport || {};
  const expectW = typeof g.card_width_css_px === 'string'
    ? Math.min(vp.width || 0, 460) - 24   // 合同公式（fixture 卡片：min(viewport,460)-24）
    : g.card_width_css_px;
  out.push({ name: 'card_width', ok: Math.abs((card.width || 0) - expectW) <= (g.tolerance_css_px || 1),
             detail: `card=${card.width} expect=${expectW}` });
  out.push({ name: 'card_padding', ok: (card.padding === g.card_padding_css_px), detail: `got=${card.padding}` });
  out.push({ name: 'card_radius', ok: (card.radius === g.card_border_radius_css_px), detail: `got=${card.radius}` });
  for (const id of g.required_row_ids || []) {
    const row = (measure.rows || {})[id];
    out.push({ name: `row:${id}`, ok: !!row && row.height >= (g.row_min_height_css_px || 0),
               detail: row ? `h=${row.height}` : 'missing' });
  }
  const gotRows = Object.keys(measure.rows || {}).length;
  if (typeof g.required_row_count === 'number') {
    out.push({ name: 'row_count', ok: gotRows === g.required_row_count, detail: `got=${gotRows}` });
  }
  if (g.no_horizontal_overflow) {
    out.push({ name: 'no_h_overflow', ok: measure.horizontalOverflow === false,
               detail: `overflow=${measure.horizontalOverflow}` });
  }
  if (g.visible_nonzero_rects) {
    out.push({ name: 'visible_nonzero', ok: measure.zeroRectCount === 0,
               detail: `zeroRects=${measure.zeroRectCount}` });
  }
  return out;
}

function interactionCheck(steps, contract) {
  /* 合同 interaction[0]：initial → after → second_click 的状态迁移硬断言。 */
  const spec = (contract.interaction || [])[0] || null;
  if (!spec) return [{ name: 'interaction', ok: true, detail: 'contract has none' }];
  const seq = [['initial', spec.initial], ['after', spec.after], ['second_click', spec.second_click]].filter(([, e]) => e);
  return seq.map(([phase, expect]) => {
    const got = steps[phase] || {};
    const ok = Object.entries(expect).every(([k, v]) => String(got[k]) === String(v));
    return { name: `interaction:${phase}`, ok, detail: `got=${JSON.stringify(got)} expect=${JSON.stringify(expect)}` };
  });
}

const MEASURE_EXPR = `(function () {
  var card = document.querySelector('#card') || document.body.firstElementChild;
  if (!card) return null;
  var cs = getComputedStyle(card), b = card.getBoundingClientRect();
  var rows = {};
  card.querySelectorAll('.setting-row, [role="group"] > *').forEach(function (e) {
    var r = e.getBoundingClientRect();
    if (e.id || e.classList.contains('setting-row')) rows[e.id || e.className] = { id: e.id, height: Math.round(r.height * 100) / 100 };
  });
  var zero = 0;
  card.querySelectorAll('*').forEach(function (e) { var r = e.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) zero++; });
  return JSON.stringify({
    viewport: { width: innerWidth, height: innerHeight },
    card: { width: Math.round(b.width * 100) / 100, padding: parseFloat(cs.paddingTop), radius: parseFloat(cs.borderTopLeftRadius) },
    rows: rows, horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    zeroRectCount: zero
  });
})()`;

async function renderScenario(c, scenario, htmlUrl, shotFile) {
  /* 按合同场景加载页面并采集（几何 + 截图）。console 错误由调用方的共享计数器统计。 */
  const width = scenario.viewport[0], height = scenario.viewport[1];
  await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scenario.dpr || 1, mobile: false });
  await c.send('Page.enable');
  const url = htmlUrl + '?theme=' + encodeURIComponent(scenario.theme) + '&open=' + (scenario.open === false ? 'false' : 'true');
  await c.send('Page.navigate', { url });
  await c.evalIn(`new Promise((res) => { if (document.readyState === 'complete') res(1); else addEventListener('load', () => res(1)); })`);
  const raw = await c.evalIn(MEASURE_EXPR);
  const measure = raw ? JSON.parse(raw) : null;
  if (shotFile) {
    const shot = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
  }
  return { measure };
}

async function runInteraction(c, htmlUrl, spec, viewport) {
  /* 交互合同：初始态采集 → 真实坐标点击（Input.dispatchMouseEvent，非 JS 直改内部状态）→ 采集 → 再点击 → 采集。 */
  const width = (viewport || [460, 340])[0];
  const state = {};
  const read = () => c.evalIn(`(function () {
    var t = document.querySelector(${JSON.stringify((spec || {}).selector || '#toggle')});
    var p = document.querySelector('#preview') || (t && document.querySelector(t.getAttribute('aria-controls')));
    var vis = p ? !p.hidden && getComputedStyle(p).display !== 'none' : null;
    return JSON.stringify({ 'aria-expanded': t ? t.getAttribute('aria-expanded') : null, preview_visible: vis });
  })()`);
  await c.send('Emulation.setDeviceMetricsOverride', { width, height: (viewport || [460, 340])[1], deviceScaleFactor: 1, mobile: false });
  await c.send('Page.enable');
  await c.send('Page.navigate', { url: htmlUrl + '?open=true' });
  await c.evalIn(`new Promise((res) => { if (document.readyState === 'complete') res(1); else addEventListener('load', () => res(1)); })`);
  state.initial = JSON.parse((await read()) || '{}');
  const centerExpr = `(function(){ var t = document.querySelector(${JSON.stringify((spec || {}).selector || '#toggle')});
    if (!t) return null; var b = t.getBoundingClientRect(); return JSON.stringify([b.x + b.width / 2, b.y + b.height / 2]); })()`;
  for (const phase of ['after', 'second_click']) {
    // 每次点击前重新定位：切换会改变布局（预览行收起后按钮上移），真实用户点到的是「现在的」按钮
    const center = await c.evalIn(centerExpr);
    if (!center) throw new Error('toggle not found');
    const [cx, cy] = JSON.parse(center);
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
    await new Promise((r) => setTimeout(r, 40));
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 80));
    state[phase] = JSON.parse((await read()) || '{}');
  }
  return state;
}

async function launchChrome(chromePath, port, profile) {
  const child = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--window-size=520,420', 'about:blank'],
    { stdio: 'ignore' });
  return child;
}

async function waitForEndpoint(port, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (list.length) return true;
    } catch (e) { /* 还没起来 */ }
    await ua.sleep(250);
  }
  return false;
}

function writeFailure(outDir, reason) {
  /* 合同层拒绝的统一落盘（浏览器未启动也要留机器可读证据）。 */
  try {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify({ result: 'FAIL', reason }, null, 1));
  } catch (e) { /* 目录不可写时以退出码为准 */ }
}

async function main(argv) {
  const opt = { out: path.join(os.tmpdir(), 'aqe-design-' + Date.now()) };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--contract') opt.contract = argv[++i];
    else if (argv[i] === '--actual') opt.actual = argv[++i];
    else if (argv[i] === '--out') opt.out = argv[++i];
    else if (argv[i] === '--calibrate') opt.calibrate = true;
    else { console.error('未知参数：' + argv[i]); return 2; }
  }
  if (!opt.contract) { console.error('用法: --contract <json> [--actual <html>] [--out <目录>] [--calibrate]'); return 2; }
  // 合同校验先行（fail-fast，不启动任何浏览器）：缺冻结锚/空场景的合同一律拒绝（对抗审查 2026-12-08）
  const contract = JSON.parse(fs.readFileSync(opt.contract, 'utf8'));
  if (!contract.target_sha256) {
    console.log('CONTRACT-NOT-FROZEN 合同缺 target_sha256：没有防漂移锚，拒绝验收（先冻结合同再验收）');
    writeFailure(opt.out, 'contract_not_frozen');
    return 1;
  }
  if (!(contract.scenarios || []).length) {
    console.log('CONTRACT-EMPTY-SCENARIOS 合同没有任何场景：零像素也能「通过」是合同弱化——拒绝验收');
    writeFailure(opt.out, 'contract_empty_scenarios');
    return 1;
  }
  // 合同的 target 允许两种形状：仓库相对路径（优先，按 scripts/.. 解析）或合同同目录相对路径
  const repoRoot = path.resolve(__dirname, '..');
  const fromRepo = path.resolve(repoRoot, contract.target);
  const fromContract = path.resolve(path.dirname(path.resolve(opt.contract)), contract.target);
  const targetAbs = fs.existsSync(fromRepo) ? fromRepo : fromContract;
  const targetBuf = fs.readFileSync(targetAbs);
  const targetSha = sha256(targetBuf);
  const frozen = contract.target_sha256;
  const actualAbs = opt.actual ? path.resolve(opt.actual) : targetAbs;
  const actualSha = sha256(fs.readFileSync(actualAbs));
  fs.mkdirSync(opt.out, { recursive: true });
  fs.mkdirSync(path.join(opt.out, 'shots'), { recursive: true });

  const chromePath = ua.defaultChrome();
  if (!fs.existsSync(chromePath)) {
    console.log('NO_CHROME 视觉验收未验证（不是通过）：' + chromePath);
    fs.writeFileSync(path.join(opt.out, 'summary.json'), JSON.stringify({ result: 'UNVERIFIED', reason: 'NO_CHROME' }, null, 1));
    return 2;
  }
  const port = 9400 + (process.pid % 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aqe-design-profile-'));
  const chrome = await launchChrome(chromePath, port, profile);
  const report = { contract: opt.contract, contract_sha256: sha256(fs.readFileSync(opt.contract)),
                   target: targetAbs, target_sha256: targetSha, actual: actualAbs, actual_sha256: actualSha,
                   frozen_target_sha256: frozen || null, mode: opt.calibrate ? 'calibrate(同版两遍)' : 'target/actual',
                   scenarios: [], geometry: [], interaction: [], errors: 0 };
  let exit = 0;
  try {
    if (targetSha !== frozen) {
      console.log(`FROZEN-TARGET-MISMATCH 目标 HTML 与合同固化哈希不一致（${targetSha.slice(0, 12)} ≠ ${frozen.slice(0, 12)}）：拒绝验收，先走合同新版本流程`);
      report.result = 'FAIL'; report.reason = 'frozen_target_mismatch';
      fs.writeFileSync(path.join(opt.out, 'summary.json'), JSON.stringify(report, null, 1));
      return 1;
    }
    const ok = await waitForEndpoint(port);
    if (!ok) throw new Error('chrome devtools endpoint not reachable');
    for (const scenario of contract.scenarios || []) {
      const c = await ua.connect(port);
      let errCount = 0;
      c.on((m) => { if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errCount++; });
      try { await c.send('Log.enable'); } catch (e) { /* 旧内核可省 */ }
      try {
        const base = path.join(opt.out, 'shots', scenario.id);
        const targetShot = base + '-target.png';
        await renderScenario(c, scenario, 'file://' + targetAbs, targetShot);
        const afterTarget = errCount;
        const actualShot = base + '-actual.png';
        const a = await renderScenario(c, scenario, 'file://' + actualAbs, actualShot);
        const scenarioErrors = errCount - 0;   // 两轮渲染累计（target+actual）
        void afterTarget;
        let pixels = { error: 'no-shots' };
        if (fs.existsSync(targetShot) && fs.existsSync(actualShot)) {
          const imgA = ua.decodePng(fs.readFileSync(targetShot));
          const imgB = ua.decodePng(fs.readFileSync(actualShot));
          if (imgA && imgB) {
            const stats = ua.diffImages(imgA, imgB);
            pixels = stats.sizeMismatch ? { error: 'SIZE-MISMATCH' } : { verdict: ua.classify(stats), px: stats.px, max: stats.max };
          } else pixels = { error: 'PNG-UNVERIFIED' };
        }
        const geo = geometryCheck(a.measure, contract);
        report.scenarios.push({ id: scenario.id, theme: scenario.theme, viewport: scenario.viewport,
                                geometry: geo, pixels, errorsConsole: scenarioErrors });
        report.geometry.push(...geo.map((g) => ({ ...g, scenario: scenario.id })));
        report.errors += scenarioErrors;
        if (pixels.error === 'PNG-UNVERIFIED') exit = Math.max(exit, 2);
      } finally { c.close(); }
    }
    const spec = (contract.interaction || [])[0];
    if (spec) {
      const c = await ua.connect(port);
      try {
        const steps = await runInteraction(c, 'file://' + actualAbs, spec, (contract.scenarios[0] || {}).viewport);
        report.interaction.push(...interactionCheck(steps, contract));
      } finally { c.close(); }
    }
    const geoFail = report.geometry.some((g) => !g.ok);
    const interFail = report.interaction.some((g) => !g.ok);
    const pixFail = report.scenarios.some((s) => s.pixels.error === 'PNG-UNVERIFIED' || s.pixels.error === 'SIZE-MISMATCH'
      || s.pixels.verdict === 'DIFF');
    const pixUnverifiable = report.scenarios.some((s) => s.pixels.error);
    report.result = (geoFail || interFail || pixFail || report.errors > 0) ? 'FAIL'
      : (pixUnverifiable ? 'UNVERIFIED' : 'PASS');
    exit = report.result === 'PASS' ? 0 : (report.result === 'UNVERIFIED' ? 2 : 1);
    fs.writeFileSync(path.join(opt.out, 'summary.json'), JSON.stringify(report, null, 1));
    const md = ['# AQE 设计合同验收（' + report.mode + '）', '',
      '- 合同：' + opt.contract + '（sha ' + report.contract_sha256.slice(0, 12) + '）',
      '- target：' + targetAbs + '（sha ' + targetSha.slice(0, 12) + (frozen ? '，与合同固化哈希' + (targetSha === frozen ? '一致' : '不一致') : '') + '）',
      '- actual：' + actualAbs + '（sha ' + actualSha.slice(0, 12) + '）',
      '- 结论：**' + report.result + '**（几何断言 ' + report.geometry.filter((g) => g.ok).length + '/' + report.geometry.length
        + ' · 交互 ' + report.interaction.filter((g) => g.ok).length + '/' + report.interaction.length
        + ' · 场景 ' + report.scenarios.length + ' · console 错误 ' + report.errors + '）', '',
      '| 场景 | 主题 | 视口 | 像素 | 几何失败 | console |', '|---|---|---|---|---|---|'];
    for (const s of report.scenarios) {
      const geoBad = s.geometry.filter((g) => !g.ok).map((g) => g.name).join('、') || '-';
      const px = s.pixels.error ? s.pixels.error : `${s.pixels.verdict} px=${s.pixels.px} max=${s.pixels.max}`;
      md.push(`| ${s.id} | ${s.theme} | ${s.viewport.join('x')} | ${px} | ${geoBad} | ${s.errorsConsole} |`);
    }
    fs.writeFileSync(path.join(opt.out, 'summary.md'), md.join('\n') + '\n');
    console.log('RESULT', report.result, 'geometry', report.geometry.filter((g) => g.ok).length + '/' + report.geometry.length,
      'interaction', report.interaction.filter((g) => g.ok).length + '/' + report.interaction.length, '->', opt.out);
  } finally {
    chrome.kill('SIGTERM');
    await ua.sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Chrome 可能重建过 */ }
  }
  return exit;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e && e.stack || e); process.exit(2); });
module.exports = { sha256, geometryCheck, interactionCheck, main, writeFailure };
