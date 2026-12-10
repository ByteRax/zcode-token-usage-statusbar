#!/usr/bin/env node
'use strict';
/* Usage Inspector 3.2 真实渲染截图装置（QA 宿主复刻页 + 真实 overlay.js + 合成帧）。
 * 用法：node /tmp/ua32-shots.cjs <overlay.js 绝对路径> <输出目录> [--width 390]
 * 场景：会话完整（深/浅）、拆分弹层、本轮完整/部分、legacy 仅主、无子、子代理面板、390 窄屏。
 * 全部走真实 CDP 鼠标事件（hover/click），截图来自实际实现渲染，非原型图。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const overlayPath = process.argv[2];
const outDir = process.argv[3] || '/tmp/ua32-shots';
const narrowArg = process.argv.indexOf('--width');
const narrowW = narrowArg > 0 ? parseInt(process.argv[narrowArg + 1], 10) : null;
if (!overlayPath || !fs.existsSync(overlayPath)) { console.error('overlay.js 不存在'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9423;
const T0 = Date.now() - 3600 * 1000;

async function connect(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page' && !/devtools/.test(t.url || ''));
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  const evalIn = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text).slice(0, 300));
    return r.result.value;
  };
  return { send, evalIn, close: () => ws.close() };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function uaPart(o) {
  return Object.assign({
    requests: 0, input: 0, output: 0, total: 0, reasoning: 0, cache_read: 0, cache_write: 0,
    turns: 0, avg_tps: 0, avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0,
    started: T0, ended: T0 + 600000, _rated_output: 0, _gen_ms: 0,
    _dur_pos_ms: 0, _dur_n: 0, _ttft_pos_ms: 0, _ttft_n: 0,
  }, o);
}
const MODELS_MERGED = [
  { model: 'GLM-5.4', requests: 15, total: 104900, cost_usd: 0.48, avg_tps: 112, providers: 1, rates: { input: 2, output: 8, cache_read: 0.2, cache_write: 2, key: 'zai/glm-5.4', tier: 'exact' } },
  { model: 'GLM-5.4 Flash', requests: 3, total: 19900, cost_usd: 0.06, avg_tps: 100, providers: 1, rates: { input: 1, output: 4, cache_read: 0.1, cache_write: 1, key: 'zai/glm-5.4-flash', tier: 'exact' } },
];
function agentUsage(scenario) {
  const session = {
    status: 'complete', childrenCount: 3,
    main: uaPart({ requests: 10, input: 63000, output: 6900, total: 69900, reasoning: 1400, cache_read: 61740, turns: 6, avg_tps: 120, avg_duration_ms: 7200, avg_ttft_ms: 900, duration_ms: 72000, cost_usd: 0.32, models: [MODELS_MERGED[0], { model: 'GLM-5.4 Flash', requests: 0, total: 0, cost_usd: 0 }].slice(0, 1), _rated_output: 12000, _gen_ms: 100000 }),
    children: uaPart({ requests: 8, input: 49000, output: 5900, total: 54900, reasoning: 800, cache_read: 44100, turns: 7, avg_tps: 100, avg_duration_ms: 9000, avg_ttft_ms: 700, duration_ms: 72000, cost_usd: 0.22, models: [MODELS_MERGED[1]], _rated_output: 5900, _gen_ms: 59000 }),
    combined: uaPart({ requests: 18, input: 112000, output: 12800, total: 124800, reasoning: 2200, cache_read: 105840, turns: 6, avg_tps: 109.9, avg_duration_ms: 8000, avg_ttft_ms: 830, duration_ms: 144000, cost_usd: 0.54, models: MODELS_MERGED, provider_count: 2, started: T0 - 5400000, ended: T0 + 600000 }),
  };
  const turn = {
    status: 'complete', childrenCount: 2,
    anchor: { turnId: 'turn_x1', ended: T0 + 600000 },
    main: uaPart({ requests: 4, input: 20000, output: 4800, total: 24000, reasoning: 800, cache_read: 18600, turns: 1, avg_tps: 111, avg_duration_ms: 7400, avg_ttft_ms: 840, duration_ms: 30000, cost_usd: 0.18, started: T0 + 300000, ended: T0 + 600000, _rated_output: 4800, _gen_ms: 43000 }),
    children: uaPart({ requests: 3, input: 14000, output: 2800, total: 16800, reasoning: 400, cache_read: 13500, turns: 2, avg_tps: 100, avg_duration_ms: 8000, avg_ttft_ms: 700, duration_ms: 22000, cost_usd: 0.13, _rated_output: 2800, _gen_ms: 28000 }),
    combined: uaPart({ requests: 7, input: 34000, output: 7600, total: 40800, reasoning: 1200, cache_read: 32100, turns: 1, avg_tps: 111.6, avg_duration_ms: 7400, avg_ttft_ms: 840, duration_ms: 52000, cost_usd: 0.18, models: MODELS_MERGED, started: T0 + 300000, ended: T0 + 600000 }),
  };
  if (scenario === 'partial') {
    turn.status = 'partial';
    turn.childrenCount = 1;
    turn.unconfirmed = { requests: 2, total: 5400 };
    turn.children = uaPart({ requests: 2, input: 9200, output: 2200, total: 11400, reasoning: 300, cache_read: 8800, turns: 1, avg_tps: 95, avg_duration_ms: 7000, avg_ttft_ms: 700, duration_ms: 14000, cost_usd: 0.09, _rated_output: 1900, _gen_ms: 20000 });
    turn.combined = uaPart({ requests: 6, input: 29200, output: 7000, total: 35400, reasoning: 1100, cache_read: 27400, turns: 1, avg_tps: 113.5, avg_duration_ms: 7300, avg_ttft_ms: 900, duration_ms: 44000, cost_usd: 0.16, models: [MODELS_MERGED[0]], started: T0 + 300000, ended: T0 + 600000 });
  }
  if (scenario === 'legacy' || scenario === 'none') return null;
  return { v: 1, session, turn };
}

function frame(scenario) {
  const au = agentUsage(scenario);
  const subList = scenario === 'none' ? [] : [
    { sid: 'sess_sub_agent_a', agent: 'Explore', title: 'Explore · 源码扫描', task: '源码扫描', requests: 3, total: 24000, input: 20000, output: 4000, cache_read: 18000, reasoning: 300, turns: 3, active: true, tps_avg: 100, avg_duration_ms: 8000, avg_ttft_ms: 700, duration_ms: 24000, models: [{ model: 'GLM-5.4', requests: 3, total: 24000, cost_usd: 0.16, avg_tps: 100 }] },
    { sid: 'sess_subagent_b', agent: 'general-purpose', title: 'Coder · 实现适配', task: '实现适配', requests: 3, total: 19900, input: 16900, output: 1900, cache_read: 15200, reasoning: 300, turns: 2, active: true, tps_avg: 100, avg_duration_ms: 8000, avg_ttft_ms: 700, duration_ms: 24000, models: [{ model: 'GLM-5.4 Flash', requests: 3, total: 19900, cost_usd: 0.06, avg_tps: 100 }] },
    { sid: 'sess_subagent_c', agent: 'review-runner', title: 'Review · 代码审查', task: '代码审查', requests: 2, total: 11000, input: 12100, output: 0, cache_read: 10900, reasoning: 200, turns: 2, active: false, tps_avg: 0, avg_duration_ms: 6000, avg_ttft_ms: 600, duration_ms: 12000, models: [{ model: 'GLM-5.4', requests: 2, total: 11000, cost_usd: 0.09, avg_tps: 90 }] },
  ];
  const legacy = scenario === 'legacy';
  const none = scenario === 'none';
  const fr = {
    session: {
      sid: 'sess_main', title: 'RaxBox · 统一用量验收', turns: 6, requests: (legacy || none) ? 10 : 18,
      input: (legacy || none) ? 63000 : 112000, output: (legacy || none) ? 6900 : 12800,
      total: (legacy || none) ? 69900 : 124800,
      reasoning: (legacy || none) ? 1400 : 2200, cache_read: 61740, cache_write: 0,
      avg_tps: 109.9, cost_usd: (legacy || none) ? 0.32 : 0.54,
      avg_duration_ms: 8000, avg_ttft_ms: 830, duration_ms: 144000,
      started: T0 - 5400000, last_at: T0 + 600000,
      models: (legacy || none) ? [MODELS_MERGED[0]] : MODELS_MERGED, models_total: (legacy || none) ? 1 : 2,
      provider_count: 2,
      tools_source: 'aggr', tool_calls: 21, retries: 0, tool_errors: 0,
      tools: { total: 21, errors: 0, list: [{ name: 'Bash', count: 14, duration_ms: 42000, errors: 0 }, { name: 'Read', count: 7, duration_ms: 30000, errors: 0 }] },
      sub: none
        ? { requests: 0, total: 0, input: 0, output: 0, cache_read: 0, reasoning: 0, cache_write: 0, active: false, rate_avg: 0, turns: 0, avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0, list: [] }
        : { requests: 8, total: 54900, input: 49000, output: 5900, cache_read: 44100, reasoning: 800, cache_write: 0, active: scenario !== 'none', rate_avg: 100, turns: 7, avg_duration_ms: 9000, avg_ttft_ms: 700, duration_ms: 72000, cost_usd: 0.22, models: [MODELS_MERGED[1]], list: subList },
    },
    last_turn: {
      requests: (legacy || none) ? 4 : 7, retries: 0, tool_calls: 8, tool_errors: 0,
      input: (legacy || none) ? 20000 : 34000, output: (legacy || none) ? 4800 : 7600, reasoning: 1200,
      cache_read: (legacy || none) ? 18600 : 32100, cache_write: 0,
      total: (legacy || none) ? 24000 : 40800, duration_ms: 52000, ttft_ms: 840,
      avg_duration_ms: 7400, avg_ttft_ms: 840,
      started: T0 + 300000, ended: T0 + 600000,
      tps: 111.6, rated_output: 7600, unrated_output: 0, gen_ms: 68000,
      turn_id: 'turn_x1', tools_source: 'turn_usage',
      cost_usd: 0.18, models: (legacy || none) ? [MODELS_MERGED[0]] : MODELS_MERGED,
    },
    today: { total: 412600, input: 330000, output: 82600, cache_read: 300000, cache_write: 500, requests: 41, turns: 18, sessions: 3, avg_tps: 118, cost_usd: 1.84, avg_duration_ms: 7600, avg_ttft_ms: 800, duration_ms: 260000, started: T0 - 86400000, last_at: T0 + 600000, models: MODELS_MERGED },
    last: { tps: 0 },
    tools: { total: 21, errors: 0, list: [{ name: 'Bash', count: 14, duration_ms: 42000, errors: 0 }] },
    code: { add: 412, del: 38, files: 9 },
    context_window: 200000,
    // 生产 pushOnce 逐窗注入的三元组（无桥身份 fail-closed 门依赖 remote_evidence）
    mine: 'sess_main', scope_bindings: {}, remote_evidence: false,
  };
  // agentUsage 由调用侧注入（scenario==='none' 无键 = no-children 语义由 agentUsage 缺块+sub 空 共同表达）
  // selectView/sessionFor 只从 recent 池选会话行：当前会话的完整行也进池（生产泵同款）
  fr.recent = [Object.assign({}, fr.session, { workspace_identity: "", agentUsage: fr.agentUsage })];
  return fr;
}

async function main() {
  const tmpUser = fs.mkdtempSync(path.join(os.tmpdir(), 'ua32-chrome-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + tmpUser,
    '--no-first-run', '--disable-gpu', '--window-size=1280,900', 'about:blank',
  ], { stdio: 'ignore' });
  let c = null;
  for (let i = 0; i < 40 && !c; i++) {
    await sleep(250);
    try { c = await connect(PORT); } catch (_) { }
  }
  if (!c) { console.error('NO_CHROME'); chrome.kill('SIGKILL'); process.exit(2); }
  try {
    const repoRoot = path.dirname(overlayPath);
    const page = 'file://' + path.join(repoRoot, 'tests', 'speed-tooltip-host', 'host.html') +
      '?ov=' + encodeURIComponent('file://' + overlayPath);
    await c.send('Page.enable');
    await c.send('Page.navigate', { url: page });
    await sleep(2500);
    await c.evalIn('(function(){ return !!document.querySelector(".zusage-root"); })()').then(v => { if (!v) throw new Error('状态条未挂载'); });
    if (narrowW) {
      await c.send('Emulation.setDeviceMetricsOverride', { width: narrowW, height: 860, deviceScaleFactor: 2, mobile: false });
      await sleep(400);
    }
    async function center(sel) {
      const v = await c.evalIn(`(function(){ var e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; var r = e.getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]); })()`);
      return v ? JSON.parse(v) : null;
    }
    async function hover(sel) {
      const p = await center(sel);
      if (!p) throw new Error('no center for ' + sel);
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1] });
      await sleep(700);
    }
    async function clickAt(sel) {
      const p = await center(sel);
      if (!p) throw new Error('no center for ' + sel);
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1] });
      await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p[0], y: p[1], button: 'left', clickCount: 1 });
      await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p[0], y: p[1], button: 'left', clickCount: 1 });
      await sleep(500);
    }
    async function shot(name, clipSel) {
      // 整页截图（clip 模式在 headless=new 下合成出陈旧表面像素，全页恒正确）
      const shotRes = await c.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(shotRes.data, 'base64'));
      console.log('shot', name);
    }
    async function parkMouse() {
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 6, y: 6 });
      await sleep(600);   // 悬停中不重画（规格不变项）：换场景先离开让旧卡收起
    }
    async function applyScenario(name, theme) {
      const fr = frame(name === 'turn-partial' ? 'partial' : name);
      const au = agentUsage(name === 'turn-partial' ? 'partial' : name);
      if (au) {
        fr.agentUsage = au;
        if (fr.recent && fr.recent[0]) fr.recent[0].agentUsage = au;
      }
      await c.evalIn(`(function(){
        window.__zuSetTheme(${JSON.stringify(theme || 'dark')});
        window.__zuScenario({fixture:'recent16', theme:${JSON.stringify(theme || 'dark')}});
        window.__zuNativeUpdate(${JSON.stringify(fr)});
        var pane = document.getElementById('session-pane');
        if (pane) pane.setAttribute('data-session-id', 'sess_main');
        window.__zuLiveSid = 'sess_main';
        return 'ok';
      })()`);
      await sleep(800);
    }
    async function esc() {
      await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await sleep(400);
    }
    const WINTIP = '.zusage-tip-root';

    // 1. 会话完整（深色）+ 拆分弹层
    await applyScenario('full');
    await hover('.it[data-zu-key="win"]');
    await shot('session-full-dark', WINTIP);
    const splitSel = '[data-zu-ua-toggle="ua:session"]';
    const hasSplit = await c.evalIn(`(function(){ return !!document.querySelector(${JSON.stringify(splitSel)}); })()`);
    if (hasSplit) {
      await clickAt(splitSel);
      await shot('session-full-dark-split', WINTIP);
      await esc();
    } else console.log('NO-SPLIT(session)');
    await c.evalIn('(function(){ var b=document.querySelector(".zusage-tip-root"); if(b) b.style.display="none"; return 1; })()');

    // 2. 本轮完整 + 部分
    await hover('.it[data-zu-key="turn"]');
    await shot('turn-full-dark', WINTIP);
    await parkMouse();
    await applyScenario('turn-partial');
    await hover('.it[data-zu-key="turn"]');
    await shot('turn-partial-dark', WINTIP);
    await c.evalIn('(function(){ var b=document.querySelector(".zusage-tip-root"); if(b) b.style.display="none"; return 1; })()');

    // 3. legacy 仅主 + 无子
    await parkMouse();
    await applyScenario('legacy');
    await hover('.it[data-zu-key="win"]');
    await shot('legacy-dark', WINTIP);
    await parkMouse();
    await applyScenario('none');
    await hover('.it[data-zu-key="win"]');
    await shot('no-children-dark', WINTIP);
    await c.evalIn('(function(){ var b=document.querySelector(".zusage-tip-root"); if(b) b.style.display="none"; return 1; })()');

    // 4. 子代理面板（footer 三态取 complete）＋返回会话
    await parkMouse();
    await applyScenario('full');
    await clickAt('.it.zu-sub');
    await shot('subpanel-dark', '.zu-sub-pop');
    await c.evalIn('(function(){ var b=document.querySelector(".zu-sph-x"); if(b) b.click(); return 1; })()');
    await sleep(300);

    // 5. 浅色主题（会话完整 + 本轮部分）
    await parkMouse();
    await applyScenario('full', 'light');
    await shot('session-full-light', WINTIP);
    await parkMouse();
    await applyScenario('turn-partial', 'light');
    await hover('.it[data-zu-key="turn"]');
    await shot('turn-partial-light', WINTIP);
    await c.evalIn('window.__zuSetTheme(\'dark\'); 1');

    // 6. 390 窄屏（外层参数控制）——会话完整
    if (!narrowW) {
      const r = await c.evalIn('(function(){ return innerWidth; })()');
      console.log('viewport', r);
    }
    // 7. 状态条全景（完整场景，含徽标）
    await parkMouse();
    await applyScenario('full');
    await shot('bar-full-dark');
    console.log('DONE');
  } finally {
    c.close();
    chrome.kill('SIGKILL');
  }
}
main().then(() => process.exit(0)).catch((e) => { console.error('FAIL', e && e.message); process.exit(1); });
