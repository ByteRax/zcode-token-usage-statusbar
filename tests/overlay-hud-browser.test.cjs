'use strict';
/* RaxBox Performance 2.0 · HUD V4 浏览器用例（specs/raxbox-performance.md §8）。
 * 隔离 Chromium + 真实 overlay.js；数据全部来自真实生产方：
 *  · 统计帧 = 真实 `zusage.py json` 读合成库（tests/helpers/perf_fixture.py）的输出；
 *  · 请求级明细 = 真实链路：页面里真实浮层排进 window.__zusagePluginRequests 的请求 → 真实
 *    domain-performance.cjs 正文（沙箱里只换绑定四件：spawn 用真子进程、ZUSAGE 指向仓库 zusage.py）
 *    → 真实 `zusage.py perf snapshot` → 回执经 window.__zusagePluginResult 喂回页面；
 *  · 实时状态 = 夹具的伪造会话 store（与既有速度格用例同一套链：桥接口 → turn-stats.js → overlay.js）。
 * 交互（悬停、固定、键盘、就地刷新的节点身份）只有在真实浏览器里才验得了；投影逻辑在
 * tests/overlay-hud-core.test.cjs。没有 Chromium 的机器上显式跳过。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');

const fx = require('./helpers/pill-theme-fixture.cjs');
const { createBarChain } = require('./helpers/pill-theme-bar-chain.cjs');
const { createCompactChipChain } = require('./helpers/pill-theme-compact-chain.cjs');
const ROOT = path.join(__dirname, '..');
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === 'win32' ? 'python' : 'python3');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const SID = 'sess_main_a';                       // 合成库里的主会话（也是主进程性能域认得的会话 id 形态）
const LEGACY_SID = 'sid_a';                      // 夹具伪造会话 store 写死的会话 id（实时链用例沿用）
const HUD_LS = { 'zusage3.hudMode': '"v4"', 'zusage3.tipHoverMs': '0' };
const CLASSIC_LS = { 'zusage3.tipHoverMs': '0' };
/* 宿主语义色：只读提取自安装版 ZCode 渲染端样式表（2026-12-08，浅色 theme-zai-light、深色 theme-zai-dark 两套，已解析成字面值）。
 * 夹具页本身没有宿主的 --color-* 变量，浮层只能落到各自的兜底字面量——「浅色」名不副实；注入这一份，深浅色断言与截图才忠实。 */
const HOST_THEME_CSS = '/* 取自安装版 ZCode 渲染端样式表的宿主语义色（浅色 zai-light、深色 zai-dark），供夹具页还原真实主题 */\n:root {\n--color-tooltip: #f0f0f0;\n--color-tooltip-foreground: #0d0d0d;\n--color-tooltip-tag-foreground: #5c5c5c;\n--color-foreground: oklch(20.5% 0 0);\n--color-border: #0d0d0d1a;\n--color-card: #fff;\n--color-popover: #fff;\n--color-popover-border: #0d0d0d1a;\n--color-popover-foreground: oklch(20.5% 0 0);\n--color-hover: #0d0d0d0d;\n--color-menu-hover: #f0f0f0;\n--color-background: #f8f8f8;\n--color-success: #1e8a3e;\n--color-warning: #e07b00;\n--color-destructive: #e03131;\n--color-usage-chart-1: #0b7fff;\n--color-usage-chart-2: #1e8a3e;\n--color-usage-chart-3: #9e77ed;\n--color-brand: #000;\n--color-primary: #000;\n--color-primary-foreground: #fff;\n--color-input: #fff;\n--color-input-border: #0d0d0d1a;\n--color-input-border-focused: #0d0d0d26;\n--color-secondary: #e6e6e6;\n--color-surface: #0d0d0d08;\n}\nhtml.dark {\n--color-tooltip: #2b2b2b;\n--color-tooltip-foreground: #f8f8f8;\n--color-tooltip-tag-foreground: #adadad;\n--color-foreground: oklch(97% 0 0);\n--color-border: #ffffff1a;\n--color-card: #2b2b2b;\n--color-popover: #2b2b2b;\n--color-popover-border: #ffffff1a;\n--color-popover-foreground: oklch(97% 0 0);\n--color-hover: #ffffff0d;\n--color-menu-hover: #363636;\n--color-background: #161616;\n--color-success: #46bf72;\n--color-warning: #ff8a30;\n--color-destructive: #ff5c5c;\n--color-usage-chart-1: #4099ff;\n--color-usage-chart-2: #46bf72;\n--color-usage-chart-3: #7b5ce5;\n--color-brand: #fff;\n--color-primary: #fff;\n--color-primary-foreground: #000;\n--color-input: #2b2b2b;\n--color-input-border: #ffffff1a;\n--color-input-border-focused: #ffffff26;\n--color-secondary: #363636;\n--color-surface: #ffffff0d;\n}';
const CELL = '#pane-a .zusage-root .zu-main > .it.zu-speed';

function pyEnv(dir) { return { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, ZCODE_SESSION_DB_PATH: path.join(dir, 'db.sqlite') }; }
function pyRun(args, env) {
  return JSON.parse(cp.execFileSync(PY, ['-B', path.join(ROOT, 'zusage.py'), ...args], { env, encoding: 'utf8' }));
}

/* 真实性能域正文：绑定四件里 spawn 用真子进程（只多带一个指向合成库的环境），其余照生产。 */
function realDomain(env) {
  const src = fs.readFileSync(path.join(ROOT, 'domain-performance.cjs'), 'utf8');
  const bind = src.split('\n').find(line => line.includes('__zusageBind(module)'));
  assert.ok(bind, 'domain-performance.cjs 的绑定行漂移');
  const deliveries = [];
  const sandbox = {
    Buffer, Map, Set, JSON, Object, String, Promise, Array, setTimeout, clearTimeout,
    spawn: (exe, args, opts) => cp.spawn(exe, args, Object.assign({}, opts, { env })),
    pythonArgv: () => ({ exe: PY, pre: [], source: 'test', epoch: 0 }),
    ZUSAGE: path.join(ROOT, 'zusage.py'),
    REMOTE_IDENTITY_RE: /^remote:(?:ssh|wsl|docker|server):/,
    deliverPluginRequest: (wc, requestId, result) => { deliveries.push({ requestId, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); },
    module: { exports: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(src.replace(bind + '\n', ''), sandbox, { filename: 'domain-performance.cjs' });
  const instance = sandbox.module.exports.create();
  instance.activate();
  return {
    async ask(req) {
      sandbox.handlePerfRequest(req, { id: 1, isDestroyed: () => false });
      for (const until = Date.now() + 20000; !deliveries.length;) {
        if (Date.now() > until) throw new Error('性能域没有回包');
        await delay(20);
      }
      return deliveries.shift();
    },
    forget: () => sandbox.forgetPerfWindow(1),
  };
}

/* 一次用例的全部现场：合成库、真实统计帧与真实 perf 信封、真实性能域、隔离浏览器。
 * 收尾先关浏览器（夹具自己注册在 t.after），再忘掉域的在途、删临时目录。 */
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-hud-browser-'));
  cp.execFileSync(PY, ['-B', path.join(ROOT, 'tests', 'helpers', 'perf_fixture.py'), dir, 'full'], { stdio: 'pipe' });
  const env = pyEnv(dir);
  const frame = Object.assign({}, pyRun(['json', SID], env), { mine: SID, scope_bindings: {}, remote_evidence: false });
  const perf = pyRun(['perf', 'snapshot', JSON.stringify({ session_id: SID })], env);
  const domain = realDomain(env);
  const b = await fx.startBrowser(t);
  t.after(() => { domain.forget(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { b, frame, perf, domain, dir };
}

/* 与夹具的 reset 同款装载，只有三处不同：窗格的会话 id 可以换成合成库里的真会话（性能域只认 sess_ 形态）、
 * 统计帧用真实 zusage.py 的输出而不是夹具的常量、主题直接按参数切。 */
async function load(b, { frame, sid = SID, sidB = 'sid_b', width = 1200, ls = HUD_LS, theme = 'light', narrow = false, dsf = 1, paneStyle = '', hideB = false, hostTheme = false } = {}) {
  await b.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: dsf, mobile: false });
  const token = Math.random().toString(36).slice(2);
  await b.call('Page.navigate', { url: b.url + '?case=' + token });
  await b.waitFor(`document.readyState === "complete" && location.search === '?case=${token}'`, 'fixture page did not load');
  await b.evaluate(`(() => {
    document.body.innerHTML = ${JSON.stringify(fx.fixtureHtml.replace(/sid_a/g, sid).replace(/sid_b/g, sidB))};
    document.documentElement.classList.toggle('dark', ${theme === 'dark'});
    ${hostTheme ? `const st = document.createElement('style'); st.id = 'zusage-host-theme'; st.textContent = ${JSON.stringify(HOST_THEME_CSS)}; document.head.appendChild(st);` : ''}
    localStorage.clear();
    ${Object.entries(ls).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n')}
    ${narrow || hideB ? `document.getElementById('pane-b').remove(); ` : ''}Object.assign(document.getElementById('pane-a').style, ${JSON.stringify({ left: narrow ? '10px' : '50px', width: narrow ? '300px' : '440px' })}, ${JSON.stringify(paneStyle)});
  })()`);
  await b.evaluate(`(${fx.liveProbeBoot.toString()})()`);   // 注入序同线上：桥接口 → turn-stats.js → overlay.js
  await b.evaluate(fx.turnStats);
  await b.evaluate(fx.overlay);
  await b.waitFor(`document.querySelectorAll('.zusage-root').length === ${narrow || hideB ? 1 : 2}`, 'bars did not mount');
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(sid === SID ? frame : JSON.parse(JSON.stringify(frame).replace(/sess_main_a/g, sid)))})`);
  await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await delay(250);
}

/* ---------- 页面侧读取与指针／键盘 ---------- */
const READ_HUD = `(() => {
  const t = document.querySelector('.zusage-tip-root'), h = t && t.querySelector('.zu-perf-hud');
  if (!h || t.style.display !== 'block') return null;
  const f = k => { const e = h.querySelector('[data-zu-hud-f=' + k + ']'); return e ? e.textContent : null; };
  const r = t.getBoundingClientRect();
  return { state: h.getAttribute('data-zu-hud-state'), enrich: h.getAttribute('data-zu-hud-enrich'), pinned: h.getAttribute('data-zu-hud-pinned') === '1',
    hero: f('hero'), unit: f('unit'), cap: f('cap'), cap2: f('cap2'), line2: f('line2'), sideV: f('sideV'), sideL: f('sideL'), title: f('title'), label: f('stateLabel'),
    time: f('time'), view: h.getAttribute('data-zu-hud-view'), axMax: f('axMax'), axMin: f('axMin'), axStart: f('axStart'),
    scope: [...h.querySelectorAll('.zu-hud-scope-btn')].map(e => e.getAttribute('aria-pressed')),
    models: [...h.querySelectorAll('.zu-hud-legend > .zu-hud-lg-i')].map(e => ({ text: e.textContent.replace(/\\s+/g, ' ').trim(), title: e.title, bg: getComputedStyle(e.querySelector('.zu-hud-dot') || e).backgroundColor, shown: e.getBoundingClientRect().width > 0 })),
    more: [...h.querySelectorAll('.zu-hud-legend > .zu-hud-lg-more-wide, .zu-hud-legend > .zu-hud-lg-more-narrow')].map(e => ({ text: e.textContent.trim(), shown: e.getBoundingClientRect().width > 0 })),
    dots: [...h.querySelectorAll('.zu-hud-pt')].map(e => ({ left: e.style.left, top: e.style.top, bg: e.style.backgroundColor, sel: e.classList.contains('zu-hud-pt-sel'), w: Math.round(e.getBoundingClientRect().width) })),
    pinLabel: (h.querySelector('[data-zu-hud-act="pin"]') || {}).getAttribute ? h.querySelector('[data-zu-hud-act="pin"]').getAttribute('aria-label') : null,
    metrics: [...h.querySelectorAll('.zu-hud-mv')].map(e => e.textContent), labels: [...h.querySelectorAll('.zu-hud-ml')].map(e => e.textContent),
    legend: [...h.querySelectorAll('.zu-hud-legend-seg > span')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
    flex: [...h.querySelectorAll('.zu-hud-seg > i')].map(e => e.style.flexGrow), wall: f('wall'), note: f('note'), noteShown: !!f('note'),
    partial: [...h.querySelectorAll('.zu-hud-notice')].some(e => /构成不完整/.test(e.textContent)),
    chartSvg: !!h.querySelector('.zu-hud-chart svg'), chartCap: f('chartCap'),
    body: h.querySelector('[data-zu-hud-f=body]').textContent.replace(/\\s+/g, ' ').slice(0, 160),
    nodes: h.querySelectorAll('*').length, svgs: h.querySelectorAll('svg').length,
    w: Math.round(r.width), h: Math.round(r.height), left: r.left, top: r.top, right: r.right, bottom: r.bottom,
    overflowX: t.scrollWidth > t.clientWidth + 1, inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5,
    vw: innerWidth, classic: !!t.querySelector('.zu-sv3-root'),
    textColor: getComputedStyle(h).color, heroColor: getComputedStyle(h.querySelector('[data-zu-hud-f=hero]')).color, capColor: getComputedStyle(h.querySelector('[data-zu-hud-f=cap]')).color, tipBg: getComputedStyle(t).backgroundColor, titleColor: getComputedStyle(h.querySelector('.zu-hud-ico')).color };
})()`;
const HUD_SHOWN = `(() => { const t = document.querySelector('.zusage-tip-root'); return !!t && t.style.display === 'block' && !!t.querySelector('.zu-perf-hud'); })()`;
const TIP_SHOWN = `(() => { const t = document.querySelector('.zusage-tip-root'); return !!t && t.style.display === 'block'; })()`;
const HUD_STATE = `(() => { const h = document.querySelector('.zusage-tip-root .zu-perf-hud'); return h ? h.getAttribute('data-zu-hud-state') : null; })()`;

async function center(b, sel) {
  return b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
const mouse = (b, type, pt, extra) => b.call('Input.dispatchMouseEvent', Object.assign({ type, x: Math.round(pt.x), y: Math.round(pt.y) }, extra || {}));
async function park(b) { await mouse(b, 'mouseMoved', { x: 2, y: 2 }); await delay(280); }
async function glide(b, from, to) {
  for (let i = 1; i <= 12; i++) { await mouse(b, 'mouseMoved', { x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 }); await delay(35); }
  await delay(120);
}
async function click(b, pt) {
  await mouse(b, 'mousePressed', pt, { button: 'left', clickCount: 1 });
  await mouse(b, 'mouseReleased', pt, { button: 'left', clickCount: 1 });
  await delay(220);
}
const KEY_CODE = { Tab: 9, Escape: 27 };
async function press(b, key, extra) {
  await b.call('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', key, code: key, windowsVirtualKeyCode: KEY_CODE[key], nativeVirtualKeyCode: KEY_CODE[key] }, extra || {}));
  await b.call('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp', key, code: key, windowsVirtualKeyCode: KEY_CODE[key], nativeVirtualKeyCode: KEY_CODE[key] }, extra || {}));
  await delay(180);
}
async function openHud(b) {
  await park(b);
  const pt = await center(b, CELL);
  assert.ok(pt, '速度格已挂载');
  await mouse(b, 'mouseMoved', pt);
  await b.waitFor(HUD_SHOWN, 'HUD 没有在悬停后打开', 200);
  await delay(150);
  return pt;
}
const closeSettings = b => b.evaluate(`(() => { for (const p of document.querySelectorAll('.zu-settings.open')) p.querySelector('.zu-settings-close').click(); return !document.querySelector('.zu-settings'); })()`);
/* 页面里真实浮层排进队列的请求 → 真实性能域 → 回执原样喂回。 */
async function roundTrip(b, domain) {
  const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); const r = q[q.length - 1]; return r ? { requestId: r.requestId, sessionId: r.sessionId, action: r.action } : null; })()`);
  assert.ok(request, 'HUD 没有发出 perf-snapshot 请求');
  const delivery = await domain.ask(request);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify(Object.assign({ id: delivery.requestId }, delivery.result))})`);
  await b.waitFor(`document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-enrich') !== 'loading'`, '回执喂回后 HUD 仍停在读取中', 120);
  await delay(250);
  return { request, reply: delivery.result };
}
const perfRequests = b => b.evaluate(`(window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot').length`);
/* 07 的格面时间格式的对照副本（不足 1 秒一位小数；不足 1 分钟两位补零；其余分:秒）——只用来核对跨层链路的呈现 */
/* V4.1：请求级时长（首字延迟、生成耗时、请求自身耗时构成）一分钟内一位小数，以上同上 */
function durSec(ms) { return ms < 60000 ? (ms / 1000).toFixed(1) + 's' : faceSec(ms); }
/* V4.1：有效输出的千位分隔（十万以上交给统一格式器） */
function tokText(n) { return n < 100000 ? String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : String(n); }
function faceSec(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 1) return (Math.floor(ms / 100) / 10).toFixed(1) + 's';
  if (s < 60) return String(s).padStart(2, '0') + 's';
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

test('HUD 默认关闭：老用户悬停速度格仍是经典速度卡、不向主进程发 perf-snapshot；偏好值不是逐字 "v4" 的一律经典', { skip: fx.skipReason, timeout: 120000 }, async t => {
  const { b, frame } = await setup(t);
  for (const [label, raw] of [['缺键', null], ['裸 v4', 'v4'], ['损坏', '{broken'], ['显式经典', '"classic"'], ['大小写不符', '"V4"']]) {
    await load(b, { frame, ls: raw === null ? CLASSIC_LS : Object.assign({ 'zusage3.tipHoverMs': '0' }, { 'zusage3.hudMode': raw }) });
    const pt = await center(b, CELL);
    assert.ok(pt, '速度格已挂载');
    await park(b); await mouse(b, 'mouseMoved', pt);
    await b.waitFor(TIP_SHOWN, `${label}：悬停没有打开提示`, 200);
    await delay(250);
    const seen = await b.evaluate(`(() => { const t = document.querySelector('.zusage-tip-root'); return { hud: !!t.querySelector('.zu-perf-hud'), classic: !!t.querySelector('.zu-sv3-root') }; })()`);
    assert.deepEqual(seen, { hud: false, classic: true }, `${label}：经典速度卡照旧，HUD 不出现`);
    assert.equal(await perfRequests(b), 0, `${label}：不向主进程发请求`);
    assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('.zusage-tip-root [data-zu-hud-act]')].length`), 0, `${label}：提示里没有 HUD 的控件`);
    await park(b); await delay(350);
  }
});

test('HUD 悬停打开走真实链路：页面请求 → 真实性能域 → 真实 zusage.py → 回执；深浅色 × 宽窄屏的宽度、留边与数字', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain, perf } = await setup(t);
  const data = perf.data, req = data.latest_request;
  for (const [theme, width, narrow] of [['light', 1200, false], ['dark', 1200, false], ['light', 320, true], ['dark', 320, true]]) {
    const tag = `${theme}/${width}`;
    await load(b, { frame, width, narrow, theme, hostTheme: true });
    await openHud(b);
    const wantW = Math.min(420, width - 24);
    const before = await b.evaluate(READ_HUD);
    assert.equal(before.enrich, 'loading', `${tag}：主进程还没回包，如实显示读取中`);
    assert.equal(before.w, wantW, `${tag}：HUD 宽度 ${wantW}`);
    assert.equal(before.overflowX, false, `${tag}：没有横向滚动`);
    assert.equal(before.inView, true, `${tag}：整张浮层在视口内`);
    await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').__probeMark = 1; true`);
    const { request, reply } = await roundTrip(b, domain);
    assert.deepEqual(request, { requestId: request.requestId, sessionId: SID, action: 'perf-snapshot' }, `${tag}：页面请求带本窗格的真实会话 id`);
    assert.equal(reply.ok, true); assert.equal(reply.sessionId, SID); assert.equal(reply.requestId, request.requestId);
    assert.equal(reply.perf.v, 1); assert.equal(reply.perf.ok, true); assert.equal(reply.perf.data.session_id, SID);
    const hud = await b.evaluate(READ_HUD);
    assert.equal(hud.enrich, 'ready');
    assert.equal(hud.state, 'idle', tag);
    assert.equal(hud.title, '生成性能'); assert.equal(hud.label, '最近完成');
    assert.equal(hud.hero, req.tps.toFixed(1), `${tag}：主值＝最近一次有效请求的速度`);
    assert.equal(hud.unit, ' t/s');
    assert.equal(hud.cap, '流畅 · 70–150 t/s', `${tag}：档位说明与条面同源`);
    assert.equal(hud.cap2, `会话均速 ${frame.recent.find(r => r.sid === SID).avg_tps.toFixed(1)} t/s`, `${tag}：辅值只有会话均速（轮均速留在经典卡）`);
    assert.deepEqual(hud.metrics, [durSec(req.ttft_ms), durSec(req.gen_ms), tokText(req.output_tokens)], `${tag}：首字延迟／生成耗时／有效输出与主值出自同一条请求`);
    assert.deepEqual(hud.labels, ['首字延迟', '生成耗时', '有效输出']);
    const items = data.requests.items, last = items[items.length - 1];
    /* V4.1：耗时构成跟着所选请求（默认最新那条）的轮走。夹具里最新一条有效请求属于 turn_live——那一轮没有轮表行
     * （进行中），所以如实说没有，不再拿「最近一轮已终态的轮」（turn_mixed）冒充。轮块存在时的整轮构成见 V4.1 用例。 */
    assert.equal(last.turn_id, 'turn_live', '夹具前提：最新有效请求所属的轮没有轮表行');
    assert.equal(data.turn.turn_id, 'turn_mixed', '夹具前提：顶层 turn 是另一轮（最近一条已终态的轮）');
    assert.deepEqual(hud.legend, [], `${tag}：没有所属轮次的耗时构成就不画分段条`);
    assert.deepEqual(hud.flex, [], `${tag}：同上`);
    assert.equal(hud.wall, '', `${tag}：没有总耗时`);
    assert.equal(hud.body, '所属轮次还没有耗时构成（轮未结束或宿主没有记录）', `${tag}：如实说没有，不拿别的轮冒充`);
    assert.equal(hud.partial, false, `${tag}：没有构成就没有「不完整」标记`);
    assert.equal(hud.scope.join(','), 'false,true', `${tag}：默认看「所属轮次」`);
    assert.equal(hud.chartSvg, items.length >= 2, `${tag}：窗口里有几条有效请求就画几条（V4.1 不再按同模型可比样本裁）`);
    assert.equal(hud.dots.length, items.length, `${tag}：数据点与趋势池逐条对应`);
    assert.equal(hud.chartCap, '', `${tag}：趋势图下面没有图注文字`);
    assert.equal(hud.line2, req.model_id, `${tag}：模型行只写模型名`);
    assert.equal(hud.time, hud.time.replace(/^.* · /, '') === `请求 ${items.length}/${items.length}` ? hud.time : null, `${tag}：右上角是「钟点 · 请求 N/M」`);
    assert.equal(new Set(items.map(x => x.model_id)).size, 1, `${tag}：夹具前提：这个会话只有一个模型`);
    assert.equal(hud.models.filter(x => x.shown).length, 0, `${tag}：单模型自动隐藏图例`);
    assert.equal(hud.view, 'state');
    assert.equal(hud.w, wantW, `${tag}：回包后宽度不变`);
    assert.equal(hud.overflowX, false, `${tag}：回包后仍无横向滚动`); assert.equal(hud.inView, true, `${tag}：高度增长后仍在视口内`);
    assert.equal(await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').__probeMark`), 1, `${tag}：回包是就地刷新，根节点没被替换`);
    assert.ok(hud.nodes < 150, `${tag}：HUD 子树节点数有界（${hud.nodes}）`);
    assert.equal(hud.svgs, 3, `${tag}：只有标题图标、图钉图标与一条折线`);
    assert.equal(hud.pinLabel, '固定性能浮层', `${tag}：图钉的文字在 aria-label 里`);
    assert.notEqual(hud.heroColor, hud.textColor, `${tag}：速度数值按档位着色（与正文不同色）`);
    assert.equal(hud.tipBg, theme === 'dark' ? 'rgb(43, 43, 43)' : 'rgb(240, 240, 240)', `${tag}：浮层底色跟随宿主主题`);
    assert.equal(hud.textColor, theme === 'dark' ? 'rgb(248, 248, 248)' : 'rgb(13, 13, 13)', `${tag}：正文颜色跟随宿主主题`);
    assert.equal(hud.titleColor, theme === 'dark' ? 'rgb(70, 191, 114)' : 'rgb(30, 138, 62)', `${tag}：标题图标用宿主的 success 色`);
    const sent = await perfRequests(b);
    await delay(1500);
    assert.equal(await perfRequests(b), sent, `${tag}：缓存期内不重发`);
    await park(b); await delay(350);
  }
});

test('固定与收起：固定按钮、点速度格固定、再点同格收起、外点收起、「经典速度卡」当次切回、Escape 收起', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame });
  const pinSel = '.zusage-tip-root [data-zu-hud-act="pin"]', classicSel = '.zusage-tip-root [data-zu-hud-act="classic"]';
  let pt = await openHud(b);
  await roundTrip(b, domain);
  assert.equal((await b.evaluate(READ_HUD)).w, 420, '未固定时 420');
  // 真实指针滑到「固定」按钮上点一下：固定；指针移开不收；宽度 560
  await glide(b, pt, await center(b, pinSel));
  assert.equal(await b.evaluate(TIP_SHOWN), true, '指针从速度格滑进浮层：浮层不收');
  await click(b, await center(b, pinSel));
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.pinned, true, '「固定」按钮生效');
  assert.equal(hud.w, Math.min(560, hud.vw - 24), '固定态放宽到 560');
  assert.equal(hud.inView, true, '加宽后仍在视口内');
  await park(b); await delay(800);
  assert.equal(await b.evaluate(TIP_SHOWN), true, '固定后指针移开不收');
  // 再点「取消固定」：解除；指针不在浮层上就延迟收起
  await glide(b, { x: 2, y: 2 }, await center(b, pinSel));
  await click(b, await center(b, pinSel));
  assert.equal((await b.evaluate(READ_HUD)).pinned, false, '再点解除固定');
  await delay(1300);   // 既有硬保活：按过浮层里的控件后 1.2 秒内任何收起都拦（v271/v329）
  await park(b);
  await b.waitFor(`!${TIP_SHOWN}`, '解除固定且指针不在浮层上：应当延迟收起', 200);
  // 点速度格＝固定；指针移开不收；已固定时再点同格＝收起
  pt = await openHud(b);
  await click(b, pt);
  assert.equal((await b.evaluate(READ_HUD)).pinned, true, '点速度格即固定');
  await park(b); await delay(700);
  assert.equal(await b.evaluate(TIP_SHOWN), true, '点速度格固定后指针移开不收');
  await delay(400);
  await click(b, await center(b, CELL));
  await b.waitFor(`!${TIP_SHOWN}`, '已固定时再点速度格应当收起', 200);
  // 固定着时点浮层外面：收起
  pt = await openHud(b); await click(b, pt); await park(b); await delay(300);
  assert.equal(await b.evaluate(TIP_SHOWN), true);
  await click(b, { x: 600, y: 860 });
  await b.waitFor(`!${TIP_SHOWN}`, '点浮层外面应当收起（即便固定着）', 200);
  // 「经典速度卡」：当次显示经典卡；Escape 收起；下一次悬停回到 HUD
  pt = await openHud(b);
  await glide(b, pt, await center(b, classicSel));
  await click(b, await center(b, classicSel));
  await b.waitFor(`!!document.querySelector('.zusage-tip-root .zu-sv3-root')`, '「经典速度卡」没有换成经典卡', 200);
  const classic = await b.evaluate(`(() => { const t = document.querySelector('.zusage-tip-root'); return { shown: t.style.display === 'block', hud: !!t.querySelector('.zu-perf-hud') }; })()`);
  assert.deepEqual(classic, { shown: true, hud: false }, '内容换成经典卡、HUD 撤下');
  await delay(1300);   // 同上：等硬保活过去
  await park(b);
  await b.waitFor(`!${TIP_SHOWN}`, '经典卡：指针移开延迟收起', 200);
  pt = await openHud(b);
  assert.equal((await b.evaluate(READ_HUD)).classic, false, '收起后再悬停回到 HUD');
  await press(b, 'Escape');
  await b.waitFor(`!${TIP_SHOWN}`, 'Escape 收起 HUD', 200);
  await delay(400);
  assert.equal(await b.evaluate(TIP_SHOWN), false, '收起后不会自己重开');
});

test('键盘：聚焦速度格出 HUD、Tab 进浮层第一个控件并固定、Shift 走出两端回到速度格、Escape 还焦速度格且不重开', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, domain } = await setup(t);
  await load(b, { frame });
  const onCell = `document.activeElement === document.querySelector(${JSON.stringify(CELL)})`;
  const focusIs = act => `(() => { const a = document.activeElement; return !!a && !!a.closest && !!a.closest('.zu-perf-hud') && ${act === null ? '!a.hasAttribute("data-zu-hud-act")' : `a.getAttribute('data-zu-hud-act') === ${JSON.stringify(act)}`}; })()`;
  await park(b);
  await b.evaluate(`document.querySelector(${JSON.stringify(CELL)}).focus(); true`);
  await b.waitFor(HUD_SHOWN, '聚焦速度格没有打开 HUD', 200);
  await roundTrip(b, domain);
  await press(b, 'Tab');
  assert.equal(await b.evaluate(focusIs('pin')), true, 'Tab 从速度格进浮层的第一个控件（固定按钮）');
  assert.equal((await b.evaluate(READ_HUD)).pinned, true, '键盘进入浮层即固定');
  await press(b, 'Tab');
  const onChart = `(() => { const a = document.activeElement; return !!a && !!a.classList && a.classList.contains('zu-hud-chart'); })()`;
  assert.equal(await b.evaluate(onChart), true, '再 Tab 到请求趋势图（可聚焦：方向键在这里切换请求）');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(focusIs('scope-request')), true, '再到耗时构成的「请求」');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(focusIs('scope-turn')), true, '再到「所属轮次」');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(focusIs('classic')), true, '再到「经典速度卡」');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(focusIs('center')), true, '再到「性能洞察 ›」（设置中心在场的实例才有这个入口）');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(onCell), true, '走出浮层的末端回到速度格');
  assert.equal(await b.evaluate(`(() => { const a = document.activeElement; return !!a && !a.closest('.zusage-tip-root'); })()`), true, '速度格上 Shift+Tab 是宿主顺序往前走，不进浮层');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(focusIs('pin')), true, 'Tab 又进浮层第一个控件');
  await press(b, 'Tab', { modifiers: 8 });
  assert.equal(await b.evaluate(onCell), true, '浮层首端 Shift+Tab 回到速度格');
  // 焦点在浮层按钮上时 Escape：收起并把焦点还回速度格（图钉 → 趋势图 → 请求 → 所属轮次 → 经典速度卡）
  for (let i = 0; i < 5; i++) await press(b, 'Tab');
  assert.equal(await b.evaluate(focusIs('classic')), true);
  await press(b, 'Escape');
  await b.waitFor(`!${TIP_SHOWN}`, '焦点在浮层按钮上时 Escape 照样收起', 200);
  assert.equal(await b.evaluate(onCell), true, '焦点还回速度格');
  await delay(450);
  assert.equal(await b.evaluate(TIP_SHOWN), false, '还焦不会把刚收起的 HUD 又打开');
  // 真正的键盘再聚焦（Tab 走、Shift+Tab 回来）：照常打开
  await press(b, 'Tab');
  assert.equal(await b.evaluate(onCell), false, 'Tab 离开速度格');
  await press(b, 'Tab', { modifiers: 8 });
  await b.waitFor(HUD_SHOWN, '键盘再聚焦速度格没有重新打开 HUD', 200);
  // 键盘激活按钮（click 的 detail 为 0）：固定／解除切换
  await press(b, 'Tab');
  assert.equal(await b.evaluate(focusIs('pin')), true, 'Tab 进浮层第一个控件');
  assert.equal((await b.evaluate(READ_HUD)).pinned, true, '键盘进入浮层即固定');
  await b.evaluate(`document.activeElement.click(); true`); await delay(200);
  assert.equal((await b.evaluate(READ_HUD)).pinned, false, '键盘激活「取消固定」解除固定');
  await b.evaluate(`document.activeElement.click(); true`); await delay(200);
  assert.equal((await b.evaluate(READ_HUD)).pinned, true, '键盘激活「固定」重新固定');
  await press(b, 'Escape');
  assert.equal(await b.evaluate(TIP_SHOWN), false);
  assert.equal(await b.evaluate(onCell), true);
});

test('⚙ 设置两行开关：默认关、打开即存、面板回填；性能域没回包时的降级文案如实', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame } = await setup(t);
  await load(b, { frame, ls: CLASSIC_LS });
  await fx.openSettingsPanel(b, 0);
  const read = () => b.evaluate(`[...document.querySelectorAll('.zu-settings .zu-hud-mode, .zu-settings .zu-hud-live')].map(e => e.checked)`);
  assert.deepEqual(await read(), [false, true], 'HUD 默认关；实时采样默认开');
  assert.equal(await b.evaluate(`localStorage.getItem('zusage3.hudMode')`), null, '没人动过就不写偏好');
  await b.evaluate(`document.querySelector('.zu-settings .zu-hud-mode').click(); true`); await delay(150);
  assert.equal(await b.evaluate(`localStorage.getItem('zusage3.hudMode')`), '"v4"');
  assert.deepEqual(await read(), [true, true], '点一下就勾上');
  await b.evaluate(`document.querySelector('.zu-settings .zu-hud-mode').click(); true`); await delay(150);
  assert.equal(await b.evaluate(`localStorage.getItem('zusage3.hudMode')`), '"classic"');
  await b.evaluate(`document.querySelector('.zu-settings .zu-hud-mode').click(); true`); await delay(150);
  assert.equal(await closeSettings(b), true);
  await openHud(b);
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.classic, false, '面板里打开后，悬停速度格出 HUD');
  // 主进程一直不回包：如实说「读取中」，不编数字；三项指标留「—」
  assert.equal(hud.enrich, 'loading');
  assert.deepEqual(hud.metrics.slice(0, 1), ['—'], '没有请求级数据：首字延迟留「—」');
  assert.equal(hud.hero, frame.recent.find(r => r.sid === SID).last.tps.toFixed(1), '主值退到统计帧的最近有效请求');
  assert.equal(hud.body, '正在读取请求级明细…', '还没回包：说读取中，不说暂不可用');
  await park(b); await delay(400);
  // 再开面板：回填勾选态
  await fx.openSettingsPanel(b, 0);
  assert.deepEqual(await read(), [true, true], '面板回填已保存的偏好');
  await b.evaluate(`document.querySelector('.zu-settings .zu-hud-live').click(); true`); await delay(150);
  assert.equal(await b.evaluate(`localStorage.getItem('zusage3.hudLive')`), 'false');
  await closeSettings(b);
});

test('实时链：等待／生成／思考／工具／子代理／失败／重试／取消，宿主报错横幅按会话认领，采样开关生效', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame, perf } = await setup(t);
  const legacyFrame = JSON.parse(JSON.stringify(frame).replace(/sess_main_a/g, LEGACY_SID));
  for (const liveOn of [true, false]) {
    await load(b, { frame: legacyFrame, sid: LEGACY_SID, ls: Object.assign({ 'zusage3.tipHoverMs': '0', 'zusage3.hudMode': '"v4"' }, liveOn ? {} : { 'zusage3.hudLive': 'false' }) });
    const chain = createBarChain(b);
    const { H, T, TOOL, push } = chain;
    const feed = async () => {   // 实时链用例的窗格会话与合成库不同名：真实 perf 信封按会话 id 直译后喂回
      const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q.length ? q[q.length - 1].requestId : ''; })()`);
      if (!request) return false;
      await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: request, sessionId: LEGACY_SID, perf: JSON.parse(JSON.stringify(perf).replace(/sess_main_a/g, LEGACY_SID)) })})`);
      await delay(350);
      return true;
    };
    await chain.bind(); await delay(500);
    await push(2, [H('running')]); await delay(400);
    await openHud(b); await feed();
    let hud = await b.evaluate(READ_HUD);
    assert.equal(hud.state, 'wait', '轮在跑、没有字符流＝等待');
    assert.match(hud.hero, /^\d+(\.\d)?s$|^\d+:\d{2}$/, '等待态主值是已等待时长');
    assert.doesNotMatch(hud.body, /思考中/, '等待不冒充思考');
    assert.deepEqual(hud.metrics.slice(0, 1), [hud.hero], '「本次等待」与主值同源');
    await push(3, [H('running'), T('abcdef')]); await delay(700);
    for (const [i, text] of ['abcdefghi', 'abcdefghijkl', 'abcdefghijklmno', 'abcdefghijklmnopq'].entries()) { await delay(560); await push(4 + i, [H('running'), T(text)]); }
    await delay(300);
    hud = await b.evaluate(READ_HUD);
    assert.equal(hud.state, 'generate');
    assert.match(hud.hero, /^\d+\.\d$/, '生成中主值是估算速度');
    assert.equal(hud.unit, '估算 t/s');
    assert.equal(hud.title, '实时性能'); assert.equal(hud.label, '生成中');
    assert.equal(hud.chartSvg, liveOn, liveOn ? '实时采样开着：画 30 秒估算曲线' : '实时采样已关：不画曲线');
    assert.equal(hud.chartCap === '实时采样已关闭', !liveOn);
    const points = await b.evaluate(`(() => { const l = document.querySelector('.zusage-tip-root .zu-hud-chart polyline'); return l ? l.getAttribute('points').split(' ').length : 0; })()`);
    assert.equal(points >= 2, liveOn, liveOn ? '折线至少两个点' : '没有折线');
    const R = (id, text) => `{ rowId: ${id}, turnId: 't1', productTurnId: 'pt1', kind: 'reasoning', text: ${JSON.stringify(text)} }`;
    await push(8, [H('running'), R(3, '让我想一想')]); await delay(400);
    hud = await b.evaluate(READ_HUD);
    assert.equal(hud.state, 'think', '宿主有推理行＝思考');
    assert.equal(hud.label, '思考中');
    await push(9, [H('running'), T('abcdefghijklmnopq'), TOOL('running', '{ toolName: "Bash", startedAt: Date.now() - 3000 }')]); await delay(400);
    hud = await b.evaluate(READ_HUD);
    assert.equal(hud.state, 'tool');
    assert.equal(hud.line2, '工具 · 终端 · 仅显示脱敏类别', '工具只显示类别，不显示工具名');
    assert.doesNotMatch(JSON.stringify(hud), /Bash/, '工具名不进 HUD');
    await push(10, [H('running'), T('abcdefghijklmnopq'), TOOL('completed', '{ toolName: "Bash", startedAt: Date.now() - 4000, endedAt: Date.now() }')]); await delay(600);
    await push(11, [H('running'), T('abcdefghijklmnopq'), `{ rowId: 12, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId: 'sess_sub_0123456789abcdef' }`,
      `{ rowId: 13, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId: 'sess_sub_fedcba9876543210' }`]); await delay(400);
    hud = await b.evaluate(READ_HUD);
    assert.equal(hud.state, 'agent', '子代理在跑');
    assert.equal(hud.hero, '2', '运行中的子代理个数');
    assert.match(hud.body, /主代理/, '活动表里有主代理一行');
    await push(13, [H('running'), T('abcdefghijklmnopq')]); await delay(500);
    // 宿主报错横幅：出现＝失败；消失而轮仍在跑＝重试
    await b.evaluate(`(() => { const d = document.createElement('div'); d.setAttribute('data-testid', 'chat-error-banner'); d.setAttribute('data-error-code', '1302'); d.id = 'probe-banner'; d.textContent = 'rate limited'; document.querySelector('#pane-a').appendChild(d); })()`);
    await b.waitFor(`${HUD_STATE} === 'fail'`, '横幅出现后没有进入失败态', 120);
    hud = await b.evaluate(READ_HUD);
    assert.equal(hud.line2, '最近错误 · 限流 (1302)');
    assert.equal(hud.cap, '宿主报错横幅在场');
    assert.equal(hud.cap2, '不推断服务端原因');
    assert.doesNotMatch(JSON.stringify(hud), /rate limited/, '横幅原文不进 HUD');
    await b.evaluate(`document.getElementById('probe-banner').remove()`);
    await b.waitFor(`${HUD_STATE} === 'retry'`, '横幅消失后没有进入重试态', 120);
    assert.equal((await b.evaluate(READ_HUD)).label, '请求重试');
    await push(14, [H('completedInterrupted'), T('abcdefghijklmnopq')]); await delay(400);
    hud = await b.evaluate(READ_HUD);
    assert.equal(hud.state, 'cancel', '用户取消是独立终态');
    assert.equal(hud.cap, '取消不计服务端失败');
    assert.equal(hud.cap2, '已完成的请求留在历史里');
    assert.equal(hud.hero, '—', '取消不伪造速度');
    await push(15, [H('running'), T('zyx')]); await delay(300);
    await push(16, [H('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), T('zyx')]); await delay(400);
    assert.equal(await b.evaluate(HUD_STATE), 'idle', '轮正常结束回到最近完成');
    assert.equal((await b.evaluate(READ_HUD)).title, '生成性能');
    await park(b); await delay(350);
  }
});

test('精简主题：速率 chip 的悬停浮层也是 HUD，点 chip 固定、「经典速度卡」切回、Escape 收起', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, perf } = await setup(t);
  const chain = createCompactChipChain(b);
  await chain.setup(275, { ls: HUD_LS });
  const TIP = `(() => { const t = document.querySelector('.zusage-tps-tip'); return !!t && t.style.display === 'block' && !!t.querySelector('.zu-perf-hud'); })()`;
  const read = `(() => { const t = document.querySelector('.zusage-tps-tip'); const h = t && t.querySelector('.zu-perf-hud'); if (!h || t.style.display !== 'block') return null;
    const f = k => { const e = h.querySelector('[data-zu-hud-f=' + k + ']'); return e ? e.textContent : null; };
    const r = t.getBoundingClientRect();
    return { state: h.getAttribute('data-zu-hud-state'), enrich: h.getAttribute('data-zu-hud-enrich'), pinned: h.getAttribute('data-zu-hud-pinned') === '1', hero: f('hero'), cap: f('cap'), metrics: [...h.querySelectorAll('.zu-hud-mv')].map(e => e.textContent),
      w: Math.round(r.width), overflowX: t.scrollWidth > t.clientWidth + 1, inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5, classic: !!t.querySelector('.zu-sv3-root') }; })()`;
  const shown = `(() => { const t = document.querySelector('.zusage-tps-tip'); return !!t && t.style.display === 'block'; })()`;
  const chip = await center(b, '#pane-a .zu-tsb');
  assert.ok(chip, '速率 chip 已挂载');
  const open = async () => { await park(b); await mouse(b, 'mouseMoved', chip); await mouse(b, 'mouseMoved', { x: chip.x + 1, y: chip.y + 1 }); await b.waitFor(TIP, '悬停速率 chip 没有打开 HUD', 200); await delay(200); };
  await open();
  let hud = await b.evaluate(read);
  assert.equal(hud.state, 'idle'); assert.equal(hud.enrich, 'loading');
  assert.equal(hud.w, 420, '精简 chip 的 HUD 宽度与速度格一致'); assert.equal(hud.overflowX, false); assert.equal(hud.inView, true);
  assert.equal(await b.evaluate(`(window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot' && x.sessionId === 'sid_a').length`), 1, '向主进程发了本会话的请求');
  const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q[q.length - 1].requestId; })()`);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: request, sessionId: 'sid_a', perf: JSON.parse(JSON.stringify(perf).replace(/sess_main_a/g, 'sid_a')) })})`);
  await b.waitFor(`document.querySelector('.zusage-tps-tip .zu-perf-hud').getAttribute('data-zu-hud-enrich') === 'ready'`, '精简 HUD 没有用上回包', 120);
  await delay(250);
  hud = await b.evaluate(read);
  assert.equal(hud.hero, perf.data.latest_request.tps.toFixed(1)); assert.equal(hud.metrics[1], durSec(perf.data.latest_request.gen_ms)); assert.equal(hud.metrics[2], tokText(perf.data.latest_request.output_tokens));
  await click(b, chip);
  assert.equal((await b.evaluate(read)).pinned, true, '点 chip 即固定');
  await park(b); await delay(700);
  assert.equal(await b.evaluate(TIP), true, '固定后指针移开不收');
  await mouse(b, 'mouseMoved', chip); await mouse(b, 'mouseMoved', { x: chip.x + 1, y: chip.y + 1 }); await delay(1300);   // 等硬保活过去（同主浮层）
  await click(b, chip);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-tps-tip'); return !!t && t.style.display === 'none'; })()`, '已固定时再点 chip 应当收起', 200);
  await open();
  await b.evaluate(`document.querySelector('.zusage-tps-tip [data-zu-hud-act="classic"]').click(); true`); await delay(300);
  const classic = await b.evaluate(`(() => { const t = document.querySelector('.zusage-tps-tip'); return { shown: t.style.display === 'block', hud: !!t.querySelector('.zu-perf-hud'), text: t.innerText.replace(/\\s+/g, ' ').trim().slice(0, 60) }; })()`);
  assert.deepEqual([classic.shown, classic.hud], [true, false], '「经典速度卡」把 HUD 换成精简链既有的经典提示');
  assert.ok(classic.text.length > 10, `经典提示有内容：${classic.text}`);
  await press(b, 'Escape');
  await b.waitFor(`!${shown}`, 'Escape 收起精简浮层', 200);
  await delay(450);
  assert.equal(await b.evaluate(shown), false, '焦点还在 chip 上：不会自己重开');
  // 键盘：聚焦 chip 出 HUD、Tab 进浮层第一个控件并固定、Escape 还焦 chip 且不重开
  await park(b);
  await b.evaluate(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); c.blur(); return true; })()`);   // 焦点本来就在 chip 上：先离开再回来才是「聚焦」
  await delay(60);
  await b.evaluate(`document.querySelector('#pane-a .zu-tsb').focus(); true`);
  await b.waitFor(TIP, '聚焦速率 chip 没有打开 HUD', 200);
  await press(b, 'Tab');
  assert.equal(await b.evaluate(`(() => { const a = document.activeElement; return !!a && !!a.closest && !!a.closest('.zusage-tps-tip') && a.getAttribute('data-zu-hud-act') === 'pin'; })()`), true, 'Tab 从 chip 进浮层的第一个控件');
  assert.equal((await b.evaluate(read)).pinned, true, '键盘进入浮层即固定');
  const onChip = `(() => { const a = document.activeElement; return !!a && !!a.classList && a.classList.contains('zu-tsb'); })()`;
  const inTipAct = act => `(() => { const a = document.activeElement; return !!a && !!a.closest && !!a.closest('.zusage-tps-tip') && a.getAttribute('data-zu-hud-act') === ${JSON.stringify(act)}; })()`;
  for (let i = 0; i < 4; i++) await press(b, 'Tab');   // 图钉 → 趋势图 → 请求 → 所属轮次 → 经典速度卡
  assert.equal(await b.evaluate(inTipAct('classic')), true, 'Tab 一路走到「经典速度卡」');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(inTipAct('center')), true, '再到「性能洞察 ›」');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(onChip), true, '走出浮层末端回到 chip');
  assert.equal(await b.evaluate(shown), true, '固定的浮层不收');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(inTipAct('pin')), true, '从 chip 再 Tab 又进浮层第一个控件');
  await press(b, 'Tab', { modifiers: 8 });
  assert.equal(await b.evaluate(onChip), true, 'Shift+Tab 走出浮层首端回到 chip');
  await press(b, 'Tab');
  assert.equal(await b.evaluate(inTipAct('pin')), true);
  await press(b, 'Escape');
  await b.waitFor(`!${shown}`, '焦点在浮层按钮上时 Escape 收起', 200);
  assert.equal(await b.evaluate(`(() => { const a = document.activeElement; return !!a && a.classList && a.classList.contains('zu-tsb'); })()`), true, '焦点还回 chip');
  await delay(450);
  assert.equal(await b.evaluate(shown), false, '还焦不会把刚收起的 HUD 又打开');
});

test('两块窗格各自独立、切会话收起、主题切换不丢固定；旧主进程回执与远端陈旧的降级如实', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame } = await setup(t);
  const A = frame.recent.find(r => r.sid === SID), B = JSON.parse(JSON.stringify(A).replace(/sess_main_a/g, 'sess_main_b'));
  B.last = Object.assign({}, B.last, { tps: 91 });   // 让 B 的会话数据与 A 可区分
  const both = Object.assign({}, frame, { recent: frame.recent.concat([B]) });
  await load(b, { frame: both, sidB: 'sess_main_b', hostTheme: true });
  const CELL_B = '#pane-b .zusage-root .zu-main > .it.zu-speed';
  const tipExpr = sel => `(() => { const c = document.querySelector(${JSON.stringify(sel)}); const t = c && document.getElementById(c.getAttribute('aria-describedby') || ''); return (!c || !t || t.style.display !== 'block' || !t.querySelector('.zu-perf-hud')) ? null : t; })()`;
  const tipOf = sel => b.evaluate(`(() => { const t = ${tipExpr(sel)}; if (!t) return null; const h = t.querySelector('.zu-perf-hud');
    return { state: h.getAttribute('data-zu-hud-state'), enrich: h.getAttribute('data-zu-hud-enrich'), pinned: h.getAttribute('data-zu-hud-pinned') === '1',
      hero: h.querySelector('[data-zu-hud-f=hero]').textContent, metrics: [...h.querySelectorAll('.zu-hud-mv')].map(e => e.textContent), body: h.querySelector('[data-zu-hud-f=body]').textContent, color: getComputedStyle(h).color }; })()`);
  const openAt = async sel => { await park(b); const pt = await center(b, sel); assert.ok(pt, `${sel} 已挂载`); await mouse(b, 'mouseMoved', pt);
    await b.waitFor(`!!${tipExpr(sel)}`, `${sel} 的 HUD 没有打开`, 200); await delay(150); return pt; };
  // 窗格 A：悬停打开并点一下固定
  let pt = await openAt(CELL);
  await click(b, pt);
  assert.equal((await tipOf(CELL)).pinned, true);
  // 窗格 B：悬停它的速度格出它自己的 HUD；A 固定着不收，两块互不串数据
  await openAt(CELL_B);
  const tipB = await tipOf(CELL_B);
  assert.equal(tipB.state, 'idle');
  assert.equal(tipB.hero, '91.0', 'B 的 HUD 显示 B 自己会话的数据');
  assert.deepEqual(tipB.metrics, ['—', '—', '—'], 'B 的请求级明细还没回包：留「—」');
  assert.equal(await b.evaluate(`(window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot').map(x => x.sessionId).join()`), 'sess_main_a,sess_main_b', '两块窗格各发各的请求');
  const tipA = await tipOf(CELL);
  assert.equal(tipA.pinned, true, 'A 固定着：B 打开不影响 A');
  assert.equal(tipA.hero, A.last.tps.toFixed(1));
  await park(b); await delay(500);
  assert.equal((await tipOf(CELL)).pinned, true, '指针移开：A 仍固定');
  // 主题切换：固定着的 HUD 不收，颜色跟着主题走
  const light = (await tipOf(CELL)).color;
  assert.equal(light, 'rgb(13, 13, 13)', '浅色主题：正文用宿主的浅色 tooltip 前景');
  await b.evaluate(`document.documentElement.classList.add('dark'); true`); await delay(250);
  assert.equal((await tipOf(CELL)).pinned, true, '切到深色：固定态还在');
  assert.equal((await tipOf(CELL)).color, 'rgb(248, 248, 248)', '深色主题：正文颜色跟着宿主变量翻转');
  await b.evaluate(`document.documentElement.classList.remove('dark'); true`); await delay(250);
  assert.equal((await tipOf(CELL)).color, light, '切回浅色：颜色还原');
  // 切会话：窗格换成别的会话并推新帧，固定着的 HUD 收起
  await b.evaluate(`document.querySelector('#pane-a').setAttribute('data-session-id', 'sess_main_b'); window.__zusageUpdate(${JSON.stringify(both)}); true`);
  await b.waitFor(`!${tipExpr(CELL)}`, '切会话后固定着的 HUD 没有收起', 200);
  // 旧主进程（不认识 perf-snapshot）：如实写明要重启，三项指标留「—」
  await b.evaluate(`document.querySelector('#pane-a').setAttribute('data-session-id', ${JSON.stringify(SID)}); window.__zusageUpdate(${JSON.stringify(both)}); true`);
  await delay(300);
  await openAt(CELL);
  const lastReq = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q.length ? q[q.length - 1].requestId : ''; })()`);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: lastReq, error: 'unknown action: perf-snapshot' })})`);
  await b.waitFor(`(() => { const t = ${tipExpr(CELL)}; return !!t && t.querySelector('.zu-perf-hud').getAttribute('data-zu-hud-enrich') === 'unavailable'; })()`, '旧主进程回执后没有进入 unavailable', 120);
  await delay(200);
  const oldHost = await tipOf(CELL);
  assert.deepEqual(oldHost.metrics, ['—', '—', '—'], '拿不到请求级数据：不编');
  assert.match(oldHost.body, /完全退出并重启 ZCode/);
  assert.equal(oldHost.hero, A.last.tps.toFixed(1), '主值仍取统计帧的最近有效请求');
  await park(b); await delay(400);
  // 远端会话断线：最后一次成功快照照给并标陈旧，主值不冒充实时
  const gone = JSON.parse(JSON.stringify(both));
  gone.recent = gone.recent.map(r => r.sid === SID ? Object.assign({}, r, { remote: true, remote_stale: true, remote_error: 'boom' }) : r);
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(gone)}); true`);
  await delay(500);
  await openAt(CELL);
  const tipStale = await tipOf(CELL);
  assert.equal(tipStale.state, 'stale');
  assert.equal(tipStale.hero, '—');
  assert.equal(tipStale.metrics[0], `${A.last.tps.toFixed(1)} t/s`, '最后实测只作辅值');
  assert.doesNotMatch(JSON.stringify(tipStale), /boom/, '远端报错原文不进 HUD');
});

test('Windows／Mac 缩放与视口边缘：浮层不出视口、不横滚', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, frame } = await setup(t);
  for (const [dsf, label, paneStyle] of [[1.25, 'Windows 125%', { left: '740px', width: '440px' }], [1.5, 'Windows 150%', { left: '740px', width: '440px' }],
    [2, 'Mac 2x', { left: '740px', width: '440px' }], [2, 'Mac 2x 贴左', { left: '0px', width: '440px' }]]) {
    await load(b, { frame, dsf, paneStyle, hideB: true });   // 只留一块窗格：第二块窗格的条会与贴边的这块重叠
    const geom = await b.evaluate(`(() => { const c = document.querySelector(${JSON.stringify(CELL)}); const r = c && c.getBoundingClientRect(); return { cell: r && [r.left, r.top, r.width, r.height].map(x => Math.round(x)), vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, bars: document.querySelectorAll('.zusage-root').length }; })()`);
    assert.ok(geom.cell && geom.cell[2] > 0, `${label}：速度格已挂载 ${JSON.stringify(geom)}`);
    await openHud(b);
    const hud = await b.evaluate(READ_HUD);
    assert.equal(hud.w, 420, `${label}：宽度按 CSS 像素 420`);
    assert.equal(hud.inView, true, `${label}：整张浮层在视口内（左 ${hud.left}、右 ${hud.right}、视口宽 ${hud.vw}）`);
    assert.equal(hud.overflowX, false, `${label}：无横向滚动`);
    assert.ok(hud.left >= 0 && hud.right <= hud.vw, `${label}：左右都不出视口`);
    await park(b); await delay(350);
  }
});

test('药丸主题：实时帧持续推送时指针离开再回到速度格，HUD 就地刷新、根节点不被重建', { skip: fx.skipReason, timeout: 180000 }, async t => {
  // 只有药丸主题会在指针回到同一格时比较内容签名并重画（08 的 mousemove 命中当前格分支）：
  // updateLive 每拍把签名随内容前移，那次重画才走幂等路径。签名不前移，指针每次回到速度格都 innerHTML 重建
  // （闪烁、按钮焦点丢失）。R2 审查删掉签名前移后当时的用例集全绿：这条就是补那个缺口。
  const { b } = await setup(t);
  const PILL_CELL = '.zusage-root.zu-pill .zu-main > .it.zu-speed';
  await fx.reset(b, { stored: 'pill', withKernel: true, ls: { 'zusage3.tipHoverMs': '0', 'zusage3.hudMode': '"v4"' } });
  const chain = createBarChain(b);
  const { H, T, push } = chain;
  await chain.bind(); await delay(500);
  await push(2, [H('running')]); await delay(400);
  await park(b);
  const cellPt = await center(b, PILL_CELL);
  assert.ok(cellPt, '药丸条的速度格已挂载');
  await mouse(b, 'mouseMoved', cellPt);
  await b.waitFor(HUD_SHOWN, '药丸主题下悬停速度格没有打开 HUD', 200);
  await push(3, [H('running'), T('abcdef')]); await delay(700);
  for (const [i, text] of ['abcdefghi', 'abcdefghijkl', 'abcdefghijklmno'].entries()) { await delay(560); await push(4 + i, [H('running'), T(text)]); }
  await delay(300);
  assert.equal(await b.evaluate(HUD_STATE), 'generate');
  assert.equal(await b.evaluate(`document.querySelector('.zusage-root.zu-pill').contains(document.querySelector('.zusage-tip-root'))`), false, '浮层挂在 body 级');
  const theme = await b.evaluate(`document.querySelector('.zusage-root.zu-pill').getAttribute('data-zusage-theme')`);
  assert.equal(theme, 'pill');
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').__probeMark = 1; true`);
  for (let k = 0; k < 3; k++) {
    await delay(560);
    await push(20 + k, [H('running'), T('abcdefghijklmno' + 'xyz'.repeat(k + 1))]);
    await delay(300);
    assert.equal(await b.evaluate(HUD_STATE), 'generate', `第 ${k + 1} 轮：新帧上屏，生成态`);
    const box = await b.evaluate(READ_HUD);
    const inHud = { x: box.left + 30, y: box.top + 10 };
    await glide(b, cellPt, inHud);
    assert.equal(await b.evaluate(TIP_SHOWN), true, `第 ${k + 1} 轮：指针进了浮层，浮层保持打开`);
    await glide(b, inHud, { x: cellPt.x + 3, y: cellPt.y });
    await delay(200);   // 过指针事件的节流窗
    await mouse(b, 'mouseMoved', cellPt);   // 确定的「回到速度格」一次移动：走 mousemove 命中当前格的分支
    await delay(300);
    assert.equal(await b.evaluate(TIP_SHOWN), true, `第 ${k + 1} 轮：指针回到速度格，浮层仍开着`);
    assert.equal(await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').__probeMark`), 1, `第 ${k + 1} 轮：指针回到速度格后 HUD 根节点没被重建`);
  }
  // 就地刷新的数字确实在跟手：最后一帧的估算读数在指针回到速度格之前已经上屏
  await push(30, [H('running'), T('abcdefghijklmno' + 'xyz'.repeat(6))]);
  await delay(300);
  const hero = await b.evaluate(READ_HUD);
  assert.equal(hero.state, 'generate');
  assert.match(hero.hero, /^\d+\.\d$/, '就地刷新的数字在跟手');
  assert.equal(await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').__probeMark`), 1);
  assert.equal(hero.w, 420, '药丸主题下宽度同样是 420');
  assert.equal(hero.inView, true, '整张浮层在视口内');
});

test('精简主题：锚 chip 被摘掉后固定态不残留到重挂的新 chip；重挂后悬停趋势图浮层仍贴新 chip；焦点在 chip 上时点 chip 是固定；⚙ 切开关收 chip 浮层', { skip: fx.skipReason, timeout: 180000 }, async t => {
  const { b, perf } = await setup(t);
  const chain = createCompactChipChain(b);
  await chain.setup(275, { ls: HUD_LS });
  const TIP_EL = `(() => { const t = document.querySelector('.zusage-tps-tip'); return t && t.style.display === 'block' && !!t.querySelector('.zu-perf-hud'); })()`;
  const pinnedAttr = () => b.evaluate(`(() => { const h = document.querySelector('.zusage-tps-tip .zu-perf-hud'); return h ? h.getAttribute('data-zu-hud-pinned') : null; })()`);
  const chipPt = () => b.evaluate(`(() => { const e = document.querySelector('#pane-a .zu-tsb'); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const hover = async pt => { await park(b); await mouse(b, 'mouseMoved', pt); await mouse(b, 'mouseMoved', { x: pt.x + 1, y: pt.y + 1 }); await delay(250); };
  // 悬停出 HUD，点一下固定
  let a = await chipPt();
  await hover(a);
  await b.waitFor(TIP_EL, 'chip HUD 没有打开', 200);
  // 喂一份真实的 perf 信封（会话 id 直译）：趋势图要画出来，后面才谈得上在图里联动
  const feedPerf = async () => {
    const req = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q.length ? q[q.length - 1].requestId : ''; })()`);
    await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: req, sessionId: 'sid_a', perf: JSON.parse(JSON.stringify(perf).replace(/sess_main_a/g, 'sid_a')) })})`);
    await b.waitFor(`document.querySelector('.zusage-tps-tip .zu-perf-hud').getAttribute('data-zu-hud-enrich') === 'ready'`, 'perf 信封没被接受', 150);
    await delay(200);
  };
  await feedPerf();
  await click(b, a);
  assert.equal(await pinnedAttr(), '1', '点 chip 即固定');
  await park(b); await delay(700);
  assert.equal(await b.evaluate(TIP_EL), true, '固定后指针移开不收');
  // 浮层是 body 级共享元素、固定态记在它上面。chip 被摘掉时既有的「锚断连兜底收起」会先收浮层，
  // 重挂的新 chip 打开必须是未固定的 HUD——旧锚的固定不残留。（R2 审查 F-2 指的是多窗格：另一块窗格的
  // chip 在旧锚仍连着时接管浮层，那一段「换锚先收起」的修复走不到重挂这条路径；精简链夹具只支持单窗格，
  // 多窗格未做运行时复现。）
  await b.evaluate(`document.querySelector('#pane-a .zu-tsb').remove(); true`);
  await b.waitFor(`(() => { const c = document.querySelector('#pane-a .zu-tsb'); return !!c && !!c.__zuT && !!c.__zuWired; })()`, 'chip 没有重挂', 400);
  await delay(500);
  // 锚 chip 被摘掉：固定着的浮层随之收起——不留一个锚在脱离 DOM 节点上的浮层（之后联动重定位会按它的全零矩形算到视口角落）
  assert.equal(await b.evaluate(TIP_EL), false, '摘 chip 后固定着的浮层已收起');
  a = await chipPt();
  await hover(a);
  await b.waitFor(`(() => { const t = document.querySelector('.zusage-tps-tip'); const h = t && t.querySelector('.zu-perf-hud'); return !!h && t.style.display === 'block' && h.getAttribute('data-zu-hud-pinned') === '0'; })()`,
    '重挂的 chip 没有打开 HUD（或带着旧的固定态）', 200);
  // 重挂的 chip 上悬停趋势图（V4.1 联动）：浮层的重定位必须贴新 chip——重定位钩子在收起时撤掉、装模型时指向当前锚
  // （主浮层→速度格，chip 浮层→当前 chip），不会沿用旧 chip 的闭包
  await feedPerf();
  {
    const geo = await b.evaluate(`(() => { const p = document.querySelector('.zusage-tps-tip .zu-hud-plot').getBoundingClientRect(), c = document.querySelector('#pane-a .zu-tsb').getBoundingClientRect();
      return { px: p.left + p.width / 2, py: p.top + p.height / 2, w: p.width }; })()`);
    assert.ok(geo.w > 50, `趋势图已画出来（绘图区宽 ${geo.w}）`);
    await glide(b, a, { x: Math.round(geo.px), y: Math.round(geo.py) }); await delay(250);
    assert.equal(await b.evaluate(TIP_EL), true, '悬停趋势图时浮层仍在');
    const after = await b.evaluate(`(() => { const t = document.querySelector('.zusage-tps-tip').getBoundingClientRect(), c = document.querySelector('#pane-a .zu-tsb').getBoundingClientRect(); return { l: t.left, t: t.top, b: t.bottom, r: t.right, cl: c.left, ct: c.top, cb: c.bottom, vw: innerWidth }; })()`);
    const below = after.t >= after.cb - 1, gap = below ? after.t - after.cb : after.ct - after.b;
    assert.equal(Math.round(gap), 8, `浮层贴着新 chip（${below ? '下方' : '上方'} 8px；与 zuHudPlaceTps 同一公式）：${JSON.stringify(after)}`);
    assert.equal(Math.round(after.l), Math.round(Math.max(8, Math.min(after.cl, after.vw - (after.r - after.l) - 8))), `浮层左缘对齐新 chip 的左缘（视口放不下才右移）：${JSON.stringify(after)}`);
  }
  await park(b);
  await b.waitFor(`!${TIP_EL}`, '重挂 chip 的 HUD 没固定：指针移开应当收起', 200);
  // ⚙ 里关掉性能洞察开关：固定着的 chip 浮层同样收起，不带旧内容留挂（R2 审查 F-6）
  a = await chipPt();
  await hover(a);
  await b.waitFor(TIP_EL, 'chip HUD 没有重新打开', 200);
  await click(b, a);
  assert.equal(await pinnedAttr(), '1');
  await fx.openSettingsPanel(b, 0);
  await b.evaluate(`document.querySelector('.zu-settings .zu-hud-mode').click(); true`); await delay(200);
  assert.equal(await b.evaluate(`localStorage.getItem('zusage3.hudMode')`), '"classic"');
  assert.equal(await b.evaluate(`(() => { const t = document.querySelector('.zusage-tps-tip'); return !!t && t.style.display === 'block' && !!t.querySelector('.zu-perf-hud'); })()`), false, '关掉开关后固定着的 chip HUD 被收起');
  assert.equal(await b.evaluate(`document.querySelector('.zusage-tps-tip').__zuHudPinned`), false, '固定态一并解除');
  await closeSettings(b);
  // chip 已有焦点时（键盘用户；或刚按过 Escape 还焦）点 chip：固定，不是收起
  // （「点浮层外面即收」的监听曾把锚 chip 也当成外面：没焦点时靠随后的聚焦把浮层重新打开掩盖了问题）
  await b.evaluate(`localStorage.setItem('zusage3.hudMode', '"v4"'); true`);
  await chain.setup(0, { ls: HUD_LS });   // 重新装载（偏好是开机读的）
  await b.evaluate(`document.querySelector('#pane-a .zu-tsb').focus(); true`);
  await b.waitFor(TIP_EL, '聚焦 chip 没有打开 HUD', 200);
  await delay(300);
  a = await chipPt();
  await mouse(b, 'mouseMoved', a);
  await click(b, a);
  assert.equal(await b.evaluate(TIP_EL), true, '焦点已在 chip 上时点 chip：浮层不收');
  assert.equal(await pinnedAttr(), '1', '而是固定');
  assert.equal(await b.evaluate(`document.activeElement.classList.contains('zu-tsb')`), true, '焦点仍在 chip 上');
  // 固定着收起（Escape）后马上再打开：浮层必须是未固定外观（按钮「固定」），不带旧的「取消固定」
  await b.evaluate(`document.querySelector('#pane-a .zu-tsb').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await delay(120);
  assert.equal(await b.evaluate(TIP_EL), false, 'chip 上的 Escape 收起');
  await park(b); await delay(80);
  a = await chipPt();
  await hover(a);
  await b.waitFor(TIP_EL, 'Escape 后马上再悬停重新打开', 200);
  await delay(150);
  assert.equal(await pinnedAttr(), '0', '固定着收起后马上重开：未固定外观');
  assert.equal(await b.evaluate(`document.querySelector('.zusage-tps-tip [data-zu-hud-act="pin"]').getAttribute('aria-label')`), '固定性能浮层', '图钉是图标按钮，文字在 aria-label 里');
  assert.equal(await b.evaluate(`document.querySelector('.zusage-tps-tip').__zuHudPinned`), false, '实际状态也是未固定');
});

/* ==================== V4.1（Interactive Request Timeline）====================
 * 夹具 sess_mix（tests/helpers/perf_fixture.py 的 mixed 变体）：14 条有效请求 mx1…mx14，tps = 100 + 2.5k，
 * 模型 A（≤5）→ B（6–9）→ A（≥10），轮 t1（1–4）t2（5–7）t3（8–11）t4（12–14）。查询层的窗口只给最近 10 条 mx5…mx14。
 * 下面的期望值都是从夹具定义手算的，不从回包里抄。 */
const MIX_SID = 'sess_mix';
const MIX = {
  ids: ['mx5', 'mx6', 'mx7', 'mx8', 'mx9', 'mx10', 'mx11', 'mx12', 'mx13', 'mx14'],
  tps: [112.5, 115, 117.5, 120, 122.5, 125, 127.5, 130, 132.5, 135],
  model: ['Mix-A', 'Mix-B', 'Mix-B', 'Mix-B', 'Mix-B', 'Mix-A', 'Mix-A', 'Mix-A', 'Mix-A', 'Mix-A'],
  turn: ['turn_mx2', 'turn_mx2', 'turn_mx2', 'turn_mx3', 'turn_mx3', 'turn_mx3', 'turn_mx3', 'turn_mx4', 'turn_mx4', 'turn_mx4'],
  out: [450, 460, 470, 480, 490, 500, 510, 520, 530, 540],
  left: [3, 13.44, 23.89, 34.33, 44.78, 55.22, 65.67, 76.11, 86.56, 97],   // 绘图区里的横向位置（%）：两端各留 3%
  avg: '118.8',
};
/* 整轮的互斥分桶：每条请求生成 4s、首字等待 1s，其余是请求之间的空档（其他与未知） */
const MIX_TURN = { turn_mx2: { wall: '2:05', legend: ['生成 12.0s', '等待 3.0s', '其他与未知 1:50'] }, turn_mx3: { wall: '3:05', legend: ['生成 16.0s', '等待 4.0s', '其他与未知 2:45'] },
  turn_mx4: { wall: '2:05', legend: ['生成 12.0s', '等待 3.0s', '其他与未知 1:50'] } };   // 一分钟内一位小数，以上分:秒
/* 请求钟点的对照副本：当天只给时分；跨日补月日；跨年补年（夹具的日期在 2025 年，真实浏览器里会带年份） */
function stampOf(at, now = Date.now()) {
  const d = new Date(at), t = new Date(now), hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  if (d.getFullYear() !== t.getFullYear()) return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  if (d.toDateString() !== t.toDateString()) return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  return hm;
}
const SHOT_DIR = process.env.ZUSAGE_HUD_SHOT_DIR;   // 设了就把每个场景的浮层截下来（交付的截图矩阵），不设不截
async function shot(b, name) {
  if (!SHOT_DIR) return;
  const clip = await b.evaluate(`(() => { const r = document.querySelector('.zusage-tip-root').getBoundingClientRect(); return { x: Math.max(0, r.left - 6), y: Math.max(0, r.top - 6), width: r.width + 12, height: r.height + 12 }; })()`);
  const out = await b.call('Page.captureScreenshot', { format: 'png', clip: Object.assign({ scale: 2, captureBeyondViewport: false }, clip) });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.writeFileSync(path.join(SHOT_DIR, name + '.png'), Buffer.from(out.data, 'base64'));
}
/* 同一份合成库上，多个会话各取真实的统计帧与 perf 信封 */
async function setupAt(t, variant, ...sids) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-hud-v41-'));
  cp.execFileSync(PY, ['-B', path.join(ROOT, 'tests', 'helpers', 'perf_fixture.py'), dir, variant], { stdio: 'pipe' });
  const env = pyEnv(dir);
  const frames = {}, perfs = {};
  for (const sid of sids) {
    frames[sid] = Object.assign({}, pyRun(['json', sid], env), { mine: sid, scope_bindings: {}, remote_evidence: false });
    perfs[sid] = pyRun(['perf', 'snapshot', JSON.stringify({ session_id: sid })], env);
  }
  const domain = realDomain(env);
  const b = await fx.startBrowser(t);
  t.after(() => { domain.forget(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { b, frames, perfs, domain, dir };
}
const PLOT_RECT = `(() => { const r = document.querySelector('.zusage-tip-root .zu-hud-plot').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`;
async function plotPt(b, i, n) {
  const r = await b.evaluate(PLOT_RECT);
  return { x: Math.round(r.left + r.width * (0.03 + (n > 1 ? i / (n - 1) : 1) * 0.94)), y: Math.round(r.top + r.height / 2) };
}
/* 指针进绘图区的第 i 个点的位置。inside=true 表示指针已经在浮层里（直接移过去）；否则从速度格滑进去（走真实的穿行路径） */
async function hoverIndex(b, i, n, inside) {
  const to = await plotPt(b, i, n);
  if (inside) await mouse(b, 'mouseMoved', to); else await glide(b, await center(b, CELL), to);
  await delay(140);
  return to;
}
const HERO = '.zusage-tip-root .zu-hud-hero';
const READ_GEO = `(() => { const h = document.querySelector('.zusage-tip-root .zu-perf-hud'); const R = s => { const e = h.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
  return { legend: R('.zu-hud-legend'), lastItem: R('.zu-hud-legend > span:last-of-type'), chart: R('.zu-hud-chart'), plot: R('.zu-hud-plot'), cap: R('.zu-hud-cap'), hero: R('.zu-hud-hero'), meta: R('.zu-hud-meta'),
    actions: R('.zu-hud-actions'), lead: R('.zu-hud-scope-row'), classic: R('[data-zu-hud-act="classic"]'), center: R('[data-zu-hud-act="center"]'), metrics: R('.zu-hud-metrics'), xh: R('.zu-hud-xh'), vl: R('.zu-hud-vlabel'), top: R('.zu-hud-top') }; })()`;
const FOCUS_ON_CHART = `(() => { const a = document.activeElement; return !!a && !!a.classList && a.classList.contains('zu-hud-chart'); })()`;

test('V4.1 跨模型趋势（真实链路，A → B → A 夹具）：最新模型样本少也照画历史；图例在绘图区上方右对齐、按首次出现排序；数据点按模型取色；「时间 · 请求 N/M」；深浅色与窄屏', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frames, perfs, domain } = await setupAt(t, 'mixed', MIX_SID);
  const items = perfs[MIX_SID].data.requests.items;
  assert.deepEqual(items.map(x => x.id), MIX.ids, '查询层给的就是窗口：mx5 … mx14（旧 → 新）');
  assert.deepEqual(items.map(x => x.tps), MIX.tps, '（夹具前提）tps = 100 + 2.5k');
  for (const [theme, width, narrow, name] of [['dark', 1200, false, 'dark-multi-model'], ['light', 1200, false, 'light-multi-model'], ['dark', 320, true, 'narrow-multi-model'], ['light', 320, true, 'narrow-multi-model-light']]) {
    const tag = `${theme}/${width}`;
    await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme, width, narrow, hostTheme: true });
    await openHud(b);
    await roundTrip(b, domain);
    const hud = await b.evaluate(READ_HUD);
    assert.equal(hud.state, 'idle'); assert.equal(hud.label, '最近完成'); assert.equal(hud.view, 'state');
    assert.equal(hud.hero, '135.0', `${tag}：主值＝最新一条 mx14`);
    assert.equal(hud.capColor, hud.heroColor, `${tag}：档位文字与主值同一个速度色（设计图）`);
    assert.equal(hud.line2, 'Mix-A', `${tag}：模型行只写模型名`);
    assert.equal(hud.time, `${stampOf(items[9].at)} · 请求 10/10`, `${tag}：右上角「钟点 · 请求 N/M」`);
    assert.equal(hud.sideV, '↑20.0%', `${tag}：mx14 的同模型基准（10 个样本、中位 112.5）：(135 − 112.5) / 112.5`);
    assert.equal(hud.sideL, '较同模型中位速度');
    assert.equal(hud.cap2, `会话均速 ${MIX.avg} t/s`, `${tag}：辅值只有会话均速`);
    assert.deepEqual(hud.metrics, ['1.0s', '4.0s', '540']);
    assert.deepEqual(hud.scope, ['false', 'true'], `${tag}：默认看所属轮次`);
    assert.equal(hud.wall, MIX_TURN.turn_mx4.wall, `${tag}：mx14 所属轮次的墙钟`);
    assert.deepEqual(hud.legend, MIX_TURN.turn_mx4.legend, `${tag}：整轮的互斥分桶`);
    assert.equal(hud.dots.length, 10, `${tag}：数据点与趋势池逐条对应`);
    assert.deepEqual(hud.dots.map(d => Math.round(parseFloat(d.left) * 100) / 100), MIX.left, `${tag}：点等距铺开、两端留白`);
    const a = hud.dots[0].bg, bb = hud.dots[1].bg;
    assert.notEqual(a, bb, `${tag}：不同模型不同色`);
    assert.deepEqual(hud.dots.map(d => (d.bg === a ? 'A' : d.bg === bb ? 'B' : '?')), MIX.model.map(m => m.slice(-1)), `${tag}：A → B → A，两段 A 同色`);
    assert.deepEqual(hud.models.filter(x => x.shown).map(x => x.text), ['Mix-A', 'Mix-B'], `${tag}：图例按窗口内首次出现的顺序`);
    assert.equal(hud.models[0].bg, a); assert.equal(hud.models[1].bg, bb, `${tag}：图例颜色与数据点一致`);
    assert.equal(hud.models[0].title, 'acct-synthetic-mix / Mix-A', `${tag}：图例的 title 给完整模型名与供应商`);
    assert.deepEqual(hud.dots.map(d => d.sel), MIX.ids.map((x, i) => i === 9), `${tag}：只有最新那条高亮`);
    assert.equal(hud.dots[9].w, 10, `${tag}：选中的点放大`);
    assert.equal(hud.axMax, '140'); assert.equal(hud.axMin, '110', `${tag}：纵轴按最低 112.5、最高 135 向外取整`);
    assert.equal(hud.axStart, stampOf(items[0].at), `${tag}：横轴左端是窗口内最早一条的钟点`);
    assert.equal(hud.chartSvg, true, `${tag}：一条连续的折线`); assert.equal(hud.chartCap, '', `${tag}：图下面没有图注文字`);
    assert.equal(hud.svgs, 3, `${tag}：标题图标、图钉图标、折线`);
    assert.equal(hud.overflowX, false, `${tag}：没有横向滚动`); assert.equal(hud.inView, true, `${tag}：整张浮层在视口内`);
    const geo = await b.evaluate(READ_GEO);
    assert.ok(geo.legend.b <= geo.chart.t + 1 && geo.legend.t >= geo.cap.b - 1, `${tag}：图例夹在速度说明与绘图区之间`);
    assert.ok(Math.abs(geo.lastItem.r - geo.legend.r) <= 1, `${tag}：图例整体右对齐到内容区右缘`);
    assert.ok(Math.abs(geo.legend.r - geo.cap.r) <= 1 && Math.abs(geo.legend.l - geo.cap.l) <= 1, `${tag}：图例容器与说明行同宽`);
    assert.ok(geo.meta.t >= geo.top.b && geo.hero.t >= geo.meta.b - 1 && geo.cap.t >= geo.hero.b - 1 && geo.chart.t >= geo.cap.b - 1 && geo.metrics.t >= geo.chart.b - 1 && geo.lead.t >= geo.metrics.b && geo.actions.t >= geo.lead.b, `${tag}：自上而下的排列次序`);
    assert.equal(geo.xh.w, 0, `${tag}：没悬停就没有准线`);
    assert.ok(geo.center && geo.center.w > 0 && Math.abs(geo.center.r - geo.cap.r) <= 1, `${tag}：右下角有「性能洞察 ›」，右缘与内容区对齐`);
    assert.ok(Math.abs(geo.classic.l - geo.cap.l) <= 1, `${tag}：左下角「经典速度卡」与内容区左缘对齐`);
    await shot(b, name);
    await park(b); await delay(400);
  }
});

test('V4.1 设计图对照（三模型合成信封）：图例简称、三个模型三种颜色、悬停在各模型的数据点上、锁定、浅色、窄屏——截图矩阵', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frames } = await setupAt(t, 'mixed', MIX_SID);
  /* 照设计图的数据形状造一份信封（合成夹具，经真实的回包通道喂给真实的浮层）：FlashX×3、GLM-5.4×2、Flash×5；
   * 最新一条 Flash 70.5 t/s，同模型样本不足 → 「基准建立中」 */
  const now = Date.now();
  const mk = (i, model, tps, more) => Object.assign({ id: 'd' + i, at: now - (10 - i) * 42000, turn_id: 'dt' + Math.floor(i / 4), provider_id: 'acct-synthetic-plan', model_id: model, window_from: 'first_token',
    tps, ttft_ms: 5900, gen_ms: 46400, output_tokens: 3269, e2e_ms: 52600, first_token_at: now - (10 - i) * 42000 - 46400, baseline: null }, more || {});
  const design = [mk(0, 'GLM-5.3-FlashX', 125), mk(1, 'GLM-5.3-FlashX', 122), mk(2, 'GLM-5.3-FlashX', 128), mk(3, 'GLM-5.4', 96), mk(4, 'GLM-5.4', 104),
    mk(5, 'GLM-5.3-Flash', 126), mk(6, 'GLM-5.3-Flash', 127), mk(7, 'GLM-5.3-Flash', 203), mk(8, 'GLM-5.3-Flash', 188), mk(9, 'GLM-5.3-Flash', 70.5, { baseline: { n: 1, tps_p50: null, ttft_p50: null, ttft_p90: null } })];
  const envelope = { v: 1, ok: true, op: 'snapshot', data: { session_id: MIX_SID, latest_request: Object.assign({}, design[9], { status: 'completed' }), trend: null, baseline: null, tools: null,
    session: { requests: 10, turns: 3 }, requests: { limit: 10, n: 10, truncated: false, items: design },
    turns: [{ turn_id: 'dt2', wall_ms: 52600, composition: { generation: 46400, waiting: 5900, tool: 0, other: 300, overlap: 0, unknown: 0 }, coverage: { partial: false } }] } };
  const feed = async () => {
    const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q[q.length - 1].requestId; })()`);
    await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: request, sessionId: MIX_SID, perf: envelope })})`);
    await b.waitFor(`document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-enrich') === 'ready'`, '合成信封没被接受', 120);
    await delay(250);
  };
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'dark', hostTheme: true });
  await openHud(b);
  await feed();
  let hud = await b.evaluate(READ_HUD);
  assert.deepEqual(hud.models.filter(x => x.shown).map(x => x.text), ['FlashX', 'GLM-5.4', 'Flash'], '图例简称：共享的长前缀去掉，只共享短前缀的保留全名');
  assert.equal(hud.models[0].title, 'acct-synthetic-plan / GLM-5.3-FlashX');
  assert.equal(new Set(hud.models.map(x => x.bg)).size, 3, '三个模型三种颜色（撞色的顺延）');
  assert.deepEqual(hud.models.map(x => x.bg), [hud.dots[0].bg, hud.dots[3].bg, hud.dots[5].bg], '图例颜色 = 对应数据点的颜色');
  assert.equal(hud.hero, '70.5'); assert.equal(hud.sideV, '基准建立中'); assert.equal(hud.sideL, '同模型样本不足');
  assert.deepEqual([hud.axMax, hud.axMin], ['210', '70'], '纵轴：70.5 → 70，205 → 210（与设计图一致）');
  assert.deepEqual(hud.metrics, ['5.9s', '46.4s', '3,269'], '三项指标与设计图同格式');
  assert.equal(hud.wall, '52.6s'); assert.deepEqual(hud.legend, ['生成 46.4s', '等待 5.9s', '其他与未知 0.3s'], '与设计图的耗时构成同一格式');
  await shot(b, 'design-dark-multi-model');
  await hoverIndex(b, 1, 10, false);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.line2, 'GLM-5.3-FlashX'); assert.equal(hud.hero, '122.0'); assert.equal(hud.label, '历史请求');
  await shot(b, 'dark-hover-flashx');
  await hoverIndex(b, 4, 10, true);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.line2, 'GLM-5.4'); assert.equal(hud.hero, '104.0');
  await shot(b, 'dark-hover-glm54');
  await hoverIndex(b, 8, 10, true);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.line2, 'GLM-5.3-Flash'); assert.equal(hud.hero, '188.0');
  await shot(b, 'dark-hover-flash');
  // 切到「请求」范围：与设计图的耗时构成一致（生成 46.4s、等待 5.9s、其他 0.3s = 52.6s）
  await glide(b, await plotPt(b, 8, 10), await center(b, '.zusage-tip-root [data-zu-hud-act="scope-request"]'));
  await click(b, await center(b, '.zusage-tip-root [data-zu-hud-act="scope-request"]'));
  hud = await b.evaluate(READ_HUD);
  assert.deepEqual([hud.wall, hud.legend.join('|')], ['52.6s', '等待 5.9s|生成 46.4s|其他 0.3s']);
  // 浅色 + 锁定：锁在第 9 条（GLM-5.3-Flash 188）
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'light', hostTheme: true });
  await openHud(b); await feed();
  await shot(b, 'light-multi-model');
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'dark', width: 320, narrow: true, hostTheme: true });
  await openHud(b); await feed();
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.models.filter(x => x.shown).length, 2, '窄屏：图例只列 2 个，其余折成「+1」');
  assert.deepEqual(hud.more.filter(x => x.shown).map(x => x.text), ['+1'], '窄屏显示「+1」（宽屏那套 3 个全列、不显示 +N）');
  assert.equal(hud.overflowX, false); assert.equal(hud.inView, true);
  await shot(b, 'narrow-multi-model-three');
  // 顶层提示行（第二轮审查补上——V4 以来这个通道只写不显示）：「最近一次请求经历 2 次重试」要真的出现在面板里
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'dark', hostTheme: true });
  await openHud(b);
  const retried = JSON.parse(JSON.stringify(envelope)); retried.data.latest_request.retry_count = 2;
  const lastReq = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q[q.length - 1].requestId; })()`);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: lastReq, sessionId: MIX_SID, perf: retried })})`);
  await b.waitFor(`document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-enrich') === 'ready'`, '带重试次数的信封没被接受', 120);
  await delay(250);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.noteShown, true, '有话就显示'); assert.equal(hud.note, '最近一次请求经历 2 次重试');
  const noteGeo = await b.evaluate(`(() => { const h = document.querySelector('.zusage-tip-root .zu-perf-hud'); const r = s => { const b = h.querySelector(s).getBoundingClientRect(); return { t: b.top, b: b.bottom, l: b.left }; }; return { cap: r('.zu-hud-cap'), note: r('.zu-hud-note'), chart: r('.zu-hud-chart') }; })()`);
  assert.ok(noteGeo.note.t >= noteGeo.cap.b - 1 && noteGeo.note.b <= noteGeo.chart.t + 1, `提示行夹在速度说明与绘图区之间：${JSON.stringify(noteGeo)}`);
  assert.ok(Math.abs(noteGeo.note.l - noteGeo.cap.l) <= 1, '与内容区左缘对齐');
  assert.equal(hud.inView, true); assert.equal(hud.overflowX, false);
  await shot(b, 'dark-note-retry');
});

test('V4.1 悬停联动（真实指针在绘图区左右移动）：模型、主值、请求 N/M、三项指标、耗时构成同步取自所指请求；移出恢复最新；会话均速不变；不多发请求、不重建浮层', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frames, perfs, domain } = await setupAt(t, 'mixed', MIX_SID);
  const items = perfs[MIX_SID].data.requests.items;
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'dark', hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  await b.evaluate(`(() => { const h = document.querySelector('.zusage-tip-root .zu-perf-hud'); h.__probeMark = 1; h.querySelector('.zu-hud-chart svg').__probeMark = 1; h.querySelectorAll('.zu-hud-pt').forEach(e => { e.__probeMark = 1; }); return true; })()`);
  const sent = await perfRequests(b);
  let inside = false;
  for (const i of [6, 3, 0, 9, 5, 8]) {
    await hoverIndex(b, i, 10, inside);
    inside = true;
    const hud = await b.evaluate(READ_HUD), turn = MIX_TURN[MIX.turn[i]];
    assert.equal(hud.hero, MIX.tps[i].toFixed(1), `第 ${i + 1} 条：主值跟着指针走`);
    assert.equal(hud.line2, MIX.model[i], `第 ${i + 1} 条：模型名同步`);
    assert.equal(hud.time, `${stampOf(items[i].at)} · 请求 ${i + 1}/10`, `第 ${i + 1} 条：请求 N/M 同步`);
    assert.equal(hud.label, i === 9 ? '最近完成' : '历史请求', `第 ${i + 1} 条：状态标签如实`);
    assert.equal(hud.view, 'history');
    assert.deepEqual(hud.metrics, [i === 3 ? '—' : '1.0s', '4.0s', String(MIX.out[i])], `第 ${i + 1} 条：三项指标同取这一条（mx8 没有首字延迟）`);
    assert.equal(hud.cap2, `会话均速 ${MIX.avg} t/s`, `第 ${i + 1} 条：会话均速不变`);
    assert.equal(hud.sideV, i === 9 ? '↑20.0%' : '基准建立中', `第 ${i + 1} 条：基准是这一条自己的（只有 mx14 够门槛）`);
    assert.equal(hud.wall, turn.wall, `第 ${i + 1} 条：耗时构成跟着所属轮次走`);
    assert.deepEqual(hud.legend, turn.legend);
    assert.deepEqual(hud.dots.map(d => d.sel), MIX.ids.map((x, k) => k === i), `第 ${i + 1} 条：所指的点高亮`);
    const geo = await b.evaluate(READ_GEO);
    assert.ok(geo.xh.w > 0, `第 ${i + 1} 条：出现活动准线`);
    assert.ok(Math.abs(geo.xh.l - (geo.plot.l + geo.plot.w * MIX.left[i] / 100)) <= 1.5, `第 ${i + 1} 条：准线落在所指请求的横坐标上`);
    assert.ok(geo.vl.w > 0 && geo.vl.l >= geo.plot.l - 0.5 && geo.vl.r <= geo.plot.r + 0.5 && geo.vl.b <= geo.plot.b + 0.5 && geo.vl.t >= geo.plot.t - 0.5, `第 ${i + 1} 条：速度数值标签不出绘图区`);
    if (i === 3) await shot(b, 'dark-hover-flash');
    if (i === 6) await shot(b, 'dark-hover-history');
  }
  assert.equal(await perfRequests(b), sent, '悬停不触发任何数据库查询');
  assert.equal(await b.evaluate(`document.querySelector('.zusage-tip-root .zu-perf-hud').__probeMark`), 1, '浮层根节点没被替换');
  assert.equal(await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart svg').__probeMark`), 1, '折线没有重建');
  assert.equal(await b.evaluate(`[...document.querySelectorAll('.zusage-tip-root .zu-hud-pt')].filter(e => e.__probeMark === 1).length`), 10, '数据点没有重建');
  // 指针移出绘图区（还在浮层里）：回到最新
  await glide(b, await plotPt(b, 8, 10), await center(b, HERO));
  await delay(150);
  const back = await b.evaluate(READ_HUD);
  assert.equal(back.hero, '135.0'); assert.equal(back.label, '最近完成'); assert.ok(back.time.endsWith(' · 请求 10/10'));
  assert.equal((await b.evaluate(READ_GEO)).xh.w, 0, '准线撤掉');
});

test('V4.1 锁定与键盘（真实点击与按键）：点数据点锁定，移出保持；再点解除；点别的换锁定；方向键切换；Esc 先清选择不收浮层；固定与锁定互相独立', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frames, domain } = await setupAt(t, 'mixed', MIX_SID);
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'dark', hostTheme: true });
  const pinSel = '.zusage-tip-root [data-zu-hud-act="pin"]';
  await openHud(b);
  await roundTrip(b, domain);
  // 先固定（点图钉）：锁定要在指针移开后还看得见，就得固定；点数据点本身不该把面板固定
  await glide(b, await center(b, CELL), await center(b, pinSel)); await click(b, await center(b, pinSel));
  assert.equal((await b.evaluate(READ_HUD)).pinned, true, '图钉固定');
  // 点第 3 条的数据点：锁定
  await glide(b, await center(b, pinSel), await plotPt(b, 2, 10)); await click(b, await plotPt(b, 2, 10));
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '已锁定请求'); assert.equal(hud.hero, '117.5'); assert.equal(hud.line2, 'Mix-B');
  assert.equal(hud.pinned, true, '锁定不动固定态');
  assert.equal(await b.evaluate(FOCUS_ON_CHART), true, '点击后焦点落在绘图区（方向键从这里生效）');
  assert.deepEqual(hud.dots.map(d => d.sel), MIX.ids.map((x, i) => i === 2));
  await shot(b, 'dark-locked-request');
  // 悬停别的再移出：回到锁定的那条
  await hoverIndex(b, 6, 10, true);
  assert.equal((await b.evaluate(READ_HUD)).label, '历史请求', '锁定着悬停别的请求：预览');
  await glide(b, await plotPt(b, 6, 10), await center(b, HERO)); await delay(150);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '已锁定请求'); assert.equal(hud.hero, '117.5', '指针移出绘图区：保持锁定内容');
  // 方向键：锁定着移动的是锁定；到头就停
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  for (let i = 0; i < 3; i++) await press(b, 'ArrowRight');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '已锁定请求'); assert.equal(hud.hero, '125.0', '→ → →：锁定从第 3 条移到第 6 条');
  for (let i = 0; i < 10; i++) await press(b, 'ArrowRight');
  assert.equal((await b.evaluate(READ_HUD)).hero, '135.0', '一路到第 10 条后不再前进');
  for (let i = 0; i < 12; i++) await press(b, 'ArrowLeft');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.hero, '112.5', '← 到头：停在第 1 条'); assert.ok(hud.time.endsWith('请求 1/10')); assert.equal(hud.sideV, '基准建立中');
  await press(b, 'ArrowRight');
  assert.equal((await b.evaluate(READ_HUD)).hero, '115.0', '→ 一步到第 2 条');
  // 再点现在锁定的那条（第 2 条）：解除（指针还在它上面，所以是预览）
  await click(b, await plotPt(b, 1, 10));
  assert.equal((await b.evaluate(READ_HUD)).label, '历史请求', '再点同一条解除锁定');
  await glide(b, await plotPt(b, 1, 10), await center(b, HERO)); await delay(150);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '最近完成'); assert.equal(hud.hero, '135.0', '解除后移出：回到最新');
  assert.equal(hud.pinned, true, '解除锁定不动固定态');
  // 点别的点：换锁定对象
  await glide(b, await center(b, HERO), await plotPt(b, 4, 10)); await click(b, await plotPt(b, 4, 10));
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '已锁定请求'); assert.equal(hud.hero, '122.5');
  // Esc（焦点落在浮层里的其它控件上）：锁定着就先解除锁定，浮层不收
  const reqBtn = '.zusage-tip-root [data-zu-hud-act="scope-request"]';
  await glide(b, await plotPt(b, 4, 10), await center(b, reqBtn)); await click(b, await center(b, reqBtn));
  assert.equal(await b.evaluate(`document.activeElement.getAttribute('data-zu-hud-act')`), 'scope-request', '焦点在「请求」按钮上');
  await press(b, 'Escape');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '最近完成', 'Esc 解除锁定'); assert.equal(hud.hero, '135.0');
  assert.equal(await b.evaluate(TIP_SHOWN), true, '焦点不在绘图区时，锁定着的 Esc 也只解除锁定，不收浮层');
  // 空格／回车锁定的是当前所述那条：没悬停没选择＝最新一条（不是第 1 条）
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, ' ');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '已锁定请求'); assert.ok(hud.time.endsWith('请求 10/10'), '空格锁定最新一条'); assert.equal(hud.hero, '135.0');
  // Esc（焦点在绘图区、锁定着）：先清选择，浮层不收
  await press(b, 'Escape');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '最近完成', 'Esc 恢复默认状态'); assert.equal(hud.hero, '135.0');
  assert.equal(await b.evaluate(TIP_SHOWN), true, '有选择时 Esc 只清选择，不收浮层');
  // 方向键预览后按回车：锁定预览的那条
  await press(b, 'ArrowLeft');
  assert.equal((await b.evaluate(READ_HUD)).hero, '132.5');
  await press(b, 'Enter');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '已锁定请求'); assert.ok(hud.time.endsWith('请求 9/10'), '回车锁定预览的那条');
  await press(b, 'Enter');
  assert.equal((await b.evaluate(READ_HUD)).label, '历史请求', '再按回车解除锁定（指针不在绘图区，留在预览）');
  await glide(b, await plotPt(b, 1, 10), await center(b, HERO)); await delay(150);
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '最近完成'); assert.equal(hud.hero, '135.0', '解除后移出：回到最新');
  assert.equal(hud.pinned, true, '解除锁定不动固定态');
  // Esc（焦点在绘图区、没有选择）：照常收起
  await b.evaluate(`document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`);
  await press(b, 'Escape');
  await b.waitFor(`!${TIP_SHOWN}`, '没有选择时 Esc 照常收起', 200);
});

test('V4.1 耗时构成的范围切换（真实点击）：所属轮次 → 请求；同一轮的请求看到同一份整轮构成；请求模式是自身时间线；切换按钮的焦点不丢', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frames, domain } = await setupAt(t, 'mixed', MIX_SID);
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'light', hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const reqSel = '.zusage-tip-root [data-zu-hud-act="scope-request"]', turnSel = '.zusage-tip-root [data-zu-hud-act="scope-turn"]';
  const at = i => [MIX_TURN[MIX.turn[i]].wall, MIX_TURN[MIX.turn[i]].legend.join('|')];
  // 同一轮（turn_mx3：第 4–7 条）的两条请求：整轮构成一致；换到 turn_mx2 就变
  await hoverIndex(b, 3, 10, false);
  let hud = await b.evaluate(READ_HUD);
  assert.deepEqual([hud.wall, hud.legend.join('|')], at(3), '第 4 条：所属轮次 turn_mx3');
  await hoverIndex(b, 6, 10, true);
  hud = await b.evaluate(READ_HUD);
  assert.deepEqual([hud.wall, hud.legend.join('|')], at(6), '第 7 条：同一轮 → 同一份整轮构成');
  await hoverIndex(b, 1, 10, true);
  hud = await b.evaluate(READ_HUD);
  assert.deepEqual([hud.wall, hud.legend.join('|')], at(1), '第 2 条：换到 turn_mx2');
  // 切到「请求」：所选请求自己的时间线
  await glide(b, await plotPt(b, 1, 10), await center(b, reqSel)); await click(b, await center(b, reqSel));
  hud = await b.evaluate(READ_HUD);
  assert.deepEqual(hud.scope, ['true', 'false'], '「请求」按下');
  assert.equal(hud.wall, '5.0s', '请求端到端 5 秒（与整轮的 2:05 不是一回事）');
  assert.deepEqual(hud.legend, ['等待 1.0s', '生成 4.0s'], '首字等待 + 有效生成 = 端到端');
  assert.equal(await b.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(reqSel)})`), true, '切换按钮的焦点不丢（按钮不在重画的那块里）');
  assert.equal((await b.evaluate(READ_HUD)).pinned, false, '指针点切换按钮不算「键盘进入」，不会把面板固定并撑宽');
  await shot(b, 'light-hover-history');
  // 没有首字延迟的那条（第 4 条 mx8）：不出「等待」段
  await hoverIndex(b, 3, 10, true);
  hud = await b.evaluate(READ_HUD);
  assert.deepEqual(hud.legend, ['等待 1.0s', '生成 4.0s'], 'mx8 没有首字延迟字段，但首字时刻在：等待 = 首字时刻 − 开始时刻（同一份时间线）');
  await glide(b, await plotPt(b, 3, 10), await center(b, turnSel)); await click(b, await center(b, turnSel));
  hud = await b.evaluate(READ_HUD);
  assert.deepEqual(hud.scope, ['false', 'true'], '切回「所属轮次」');
  assert.equal(hud.wall, MIX_TURN.turn_mx4.wall, '指针已离开绘图区去点按钮、又没有锁定：回到最新那条的轮（turn_mx4）');
});

test('V4.1 「性能洞察 ›」（真实点击）：主浮层里点它打开设置中心、直达「资源与性能中心」分区，浮层随之收起', { skip: fx.skipReason, timeout: 240000 }, async t => {
  // 第一轮审查（A10）的阻断项：按钮可见、可聚焦，但点击处理在外层分片里够不到实例闭包内的 openSettings，点了没反应
  const { b, frame } = await setup(t);
  const PANEL_OPEN = `!!document.querySelector('.zu-settings.open')`, RESMON = `(() => { const s = document.querySelector('.zu-settings .zu-settings-section[data-sec="resmon"]'); return !!s && !s.hidden; })()`;
  const centerSel = '.zusage-tip-root [data-zu-hud-act="center"]';
  await load(b, { frame });
  await openHud(b);
  await glide(b, await center(b, CELL), await center(b, HERO)); await delay(150);
  await glide(b, await center(b, HERO), await center(b, centerSel)); await click(b, await center(b, centerSel));
  await b.waitFor(PANEL_OPEN, '点了「性能洞察 ›」设置中心没有打开', 400);
  assert.equal(await b.evaluate(RESMON), true, '直达「资源与性能中心」分区');
  assert.equal(await b.evaluate(TIP_SHOWN), false, '开设置面板后浮层收起');
  await closeSettings(b);
});

test('V4.1 「性能洞察 ›」（真实点击）：精简 chip 的浮层里点它同样打开设置中心并直达「资源与性能中心」分区', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, perf } = await setup(t);
  const chain = createCompactChipChain(b);
  await chain.setup(275, { ls: HUD_LS });
  const PANEL_OPEN = `!!document.querySelector('.zu-settings.open')`, RESMON = `(() => { const s = document.querySelector('.zu-settings .zu-settings-section[data-sec="resmon"]'); return !!s && !s.hidden; })()`;
  const TIP_EL = `(() => { const t = document.querySelector('.zusage-tps-tip'); return t && t.style.display === 'block' && !!t.querySelector('.zu-perf-hud'); })()`;
  const chip = await center(b, '#pane-a .zu-tsb');
  assert.ok(chip, '速率 chip 已挂载');
  await park(b); await mouse(b, 'mouseMoved', chip); await mouse(b, 'mouseMoved', { x: chip.x + 1, y: chip.y + 1 });
  await b.waitFor(TIP_EL, '悬停速率 chip 没有打开 HUD', 200);
  const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q[q.length - 1].requestId; })()`);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: request, sessionId: 'sid_a', perf: JSON.parse(JSON.stringify(perf).replace(/sess_main_a/g, 'sid_a')) })})`);
  await b.waitFor(`document.querySelector('.zusage-tps-tip .zu-perf-hud').getAttribute('data-zu-hud-enrich') === 'ready'`, '精简 HUD 没有用上回包', 120);
  await delay(250);
  assert.equal(await b.evaluate(`!!document.querySelector('.zusage-tps-tip [data-zu-hud-act="center"]') && document.querySelector('.zusage-tps-tip [data-zu-hud-act="center"]').getBoundingClientRect().width > 0`), true, 'chip 浮层里有「性能洞察 ›」');
  await b.evaluate(`document.querySelector('.zusage-tps-tip [data-zu-hud-act="center"]').click(); true`);
  await b.waitFor(PANEL_OPEN, 'chip 浮层：点了「性能洞察 ›」设置中心没有打开', 400);
  assert.equal(await b.evaluate(RESMON), true, 'chip 浮层：直达「资源与性能中心」分区');
  assert.equal(await b.evaluate(TIP_EL), false, 'chip 浮层：开设置面板后浮层收起');
  await closeSettings(b);
});

test('V4.1 热重载等价场景（真实二次注入 overlay.js）：新一代里方向键一步只动一条、点一下只锁定一次、Esc 只清一次——绘图区与浮层的监听不随代际累积，旧浮层不残留', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frames, domain } = await setupAt(t, 'mixed', MIX_SID);
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'dark', hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  assert.equal((await b.evaluate(READ_HUD)).dots.length, 10);
  const gen1 = await b.evaluate('window.__zusageGen');
  // 与线上同序（inject-main.cjs 的热重载清理表达式原文）：先释放上一代、复位单例守卫，再整包重注入
  await b.evaluate(`(function(){if(window.__zusageDispose)window.__zusageDispose();else{document.querySelectorAll(".zusage-root,.zusage-tip-root,.zusage-exc").forEach(function(e){e.remove()});if(window.__zusageRateCleanup)window.__zusageRateCleanup()}window.__zusageOverlay=false;})();`);
  await b.evaluate(fx.overlay);
  await b.waitFor(`window.__zusageGen === ${gen1 + 1} && document.querySelectorAll('.zusage-root').length === 2`, '新一代没有挂载', 400);
  await delay(300);
  await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frames[MIX_SID])})`);   // 线上由主进程泵持续推送；夹具里给新一代喂一帧
  await b.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await delay(250);
  await openHud(b);
  await roundTrip(b, domain);
  let hud = await b.evaluate(READ_HUD);
  assert.equal(hud.dots.length, 10, '新一代照常画 10 个点'); assert.ok(hud.time.endsWith('请求 10/10'));
  assert.equal(await b.evaluate(`document.querySelectorAll('.zusage-tip-root').length + ':' + document.querySelectorAll('.zusage-tip-root .zu-perf-hud').length`),
    (await b.evaluate(`document.querySelectorAll('.zusage-root').length`)) + ':1', '每块窗格一个浮层根（与条面数相同——上一代的在重注入前的清理里已全部移除），HUD 只有一份');
  const chartFocus = `document.querySelector('.zusage-tip-root .zu-hud-chart').focus(); true`;
  await b.evaluate(chartFocus);
  await press(b, 'ArrowLeft');
  hud = await b.evaluate(READ_HUD);
  assert.ok(hud.time.endsWith('请求 9/10'), `方向键一步只动一条（监听若挂了两份会走两步）：${hud.time}`);
  await press(b, 'ArrowLeft');
  assert.ok((await b.evaluate(READ_HUD)).time.endsWith('请求 8/10'));
  await glide(b, await center(b, HERO), await plotPt(b, 2, 10)); await click(b, await plotPt(b, 2, 10));
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '已锁定请求', '点一下只锁定一次（click 若挂了两份会锁了又解）');
  assert.equal((await b.evaluate(READ_HUD)).dots.filter(d => d.sel).length, 1, '只有所述请求的点高亮');
  await b.evaluate(chartFocus);
  await press(b, 'Escape');
  hud = await b.evaluate(READ_HUD);
  assert.equal(hud.label, '最近完成', 'Esc 清选择'); assert.equal(hud.hero, '135.0');
  assert.equal(await b.evaluate(TIP_SHOWN), true, '有选择时 Esc 只清选择、不收浮层（清完即停，不会被第二份监听再收一次）');
});

test('V4.1 空态（真实链路）：只有 1 条有效请求画一个真实的点（请求 1/1、基准建立中、图例隐藏）；趋势池为空写「暂无生成速度记录」', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const ONE = 'sess_hist_null_source';
  const { b, frames, perfs, domain } = await setupAt(t, 'mixed', ONE, MIX_SID);
  await load(b, { frame: frames[ONE], sid: ONE, theme: 'dark', hostTheme: true });
  await openHud(b);
  await roundTrip(b, domain);
  const hud = await b.evaluate(READ_HUD);
  const only = perfs[ONE].data.requests.items;
  assert.equal(only.length, 1, '（夹具前提）这个会话只有 1 条有效请求');
  assert.equal(hud.state, 'idle');
  assert.equal(hud.dots.length, 1, '1 个有效请求：一个真实的点，不造第二个');
  assert.equal(hud.chartSvg, false, '单点没有折线');
  assert.equal(hud.hero, only[0].tps.toFixed(1));
  assert.ok(hud.time.endsWith(' · 请求 1/1'));
  /* 这条请求的同模型 as-of 基准由查询层算（别的会话在此前完成的同模型样本够不够 10 个）；这里只核对显示规则 */
  const b0 = only[0].baseline;
  const pct0 = b0.tps_p50 != null ? (only[0].tps - b0.tps_p50) / b0.tps_p50 * 100 : null;
  assert.equal(hud.sideV, pct0 == null ? '基准建立中' : Math.abs(pct0) < 0.05 ? '持平' : `${pct0 > 0 ? '↑' : '↓'}${Math.abs(pct0).toFixed(1)}%`);
  assert.equal(hud.models.filter(x => x.shown).length, 0, '单模型隐藏图例');
  const x = only[0].tps, step = Math.pow(10, Math.floor(Math.log(x) / Math.LN10) - 1);
  const hi = x % step === 0 ? x + step : Math.ceil(x / step - 1e-9) * step;
  assert.equal(hud.axMax, hi >= 10 ? String(Math.round(hi)) : hi.toFixed(1), '单点：纵轴上界向上取整（正好落在整档时再让一档）');
  await shot(b, 'dark-single-sample');
  assert.equal(hud.overflowX, false); assert.equal(hud.inView, true);
  // 趋势池为空（例如统计帧的最近读数来自比 500 行回看窗口更早的请求）：统计帧的主值照旧，图不画、如实说没有记录
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'dark', hostTheme: true });
  await openHud(b);
  const empty = JSON.parse(JSON.stringify(perfs[MIX_SID]));
  empty.data.requests = { limit: 10, n: 0, truncated: false, items: [] }; empty.data.turns = []; empty.data.latest_request = null; empty.data.turn = null;
  const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q[q.length - 1].requestId; })()`);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: request, sessionId: MIX_SID, perf: empty })})`);
  await b.waitFor(`document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-enrich') === 'ready'`, '空窗口的信封没被接受', 120);
  await delay(250);
  const none = await b.evaluate(READ_HUD);
  assert.equal(none.dots.length, 0); assert.equal(none.chartSvg, false);
  assert.equal(none.chartCap, '暂无生成速度记录', '0 个有效请求');
  assert.equal(none.hero, '135.0', '统计帧的最近读数照旧（这是格面本来就有的数）');
  assert.equal(none.time, '', '没有请求级数据就不写「请求 N/M」');
  assert.equal(none.models.filter(x => x.shown).length, 0);
  assert.equal(none.inView, true); assert.equal(none.overflowX, false);
  await shot(b, 'dark-empty');
});

test('V4.1 截图矩阵补位（真实渲染）：单模型会话图例自动隐藏（深／浅色）；生成中的实时态沿用原布局、不出现请求选择（深色）', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frames, perfs, domain } = await setupAt(t, 'full', SID);
  const items = perfs[SID].data.requests.items;
  assert.equal(items.length, 6, '（夹具前提）主会话窗口里 6 条有效请求');
  assert.equal(new Set(items.map(x => x.model_id)).size, 1, '（夹具前提）只有一个模型');
  for (const [theme, name] of [['dark', 'dark-single-model'], ['light', 'light-single-model']]) {
    await load(b, { frame: frames[SID], sid: SID, theme, hostTheme: true });
    await openHud(b);
    await roundTrip(b, domain);
    const hud = await b.evaluate(READ_HUD);
    assert.equal(hud.state, 'idle', `${theme}：最近完成`); assert.equal(hud.label, '最近完成');
    assert.equal(hud.models.filter(x => x.shown).length, 0, `${theme}：单模型不出图例（容器隐藏，没有可见的图例项）`);
    assert.equal(hud.dots.length, 6, `${theme}：数据点照画`);
    assert.equal(hud.time, `${stampOf(items[5].at)} · 请求 6/6`, `${theme}：顶部只写一次「钟点 · 请求 N/M」`);
    assert.equal(hud.overflowX, false); assert.equal(hud.inView, true);
    await shot(b, name);
    await park(b); await delay(400);
  }
  // 生成中且没查看历史：沿用实时态（实时性能、估算主值、30 秒估算曲线、当前活动），图钉与两个入口都在
  const legacyFrame = JSON.parse(JSON.stringify(frames[SID]).replace(/sess_main_a/g, LEGACY_SID));
  const legacyPerf = JSON.parse(JSON.stringify(perfs[SID]).replace(/sess_main_a/g, LEGACY_SID));
  await load(b, { frame: legacyFrame, sid: LEGACY_SID, theme: 'dark', hostTheme: true, ls: { 'zusage3.tipHoverMs': '0', 'zusage3.hudMode': '"v4"' } });
  const chain = createBarChain(b);
  const { H, T, push } = chain;
  const feed = async () => {
    const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q.length ? q[q.length - 1].requestId : ''; })()`);
    if (!request) return false;
    await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: request, sessionId: LEGACY_SID, perf: legacyPerf })})`);
    await delay(350);
    return true;
  };
  await chain.bind(); await delay(500);
  await push(2, [H('running')]); await delay(400);
  await openHud(b); await feed();
  await push(3, [H('running'), T('abcdef')]); await delay(700);
  for (const [i, text] of ['abcdefghi', 'abcdefghijkl', 'abcdefghijklmno', 'abcdefghijklmnopq'].entries()) { await delay(560); await push(4 + i, [H('running'), T(text)]); }
  await delay(300);
  const live = await b.evaluate(READ_HUD);
  assert.equal(live.state, 'generate'); assert.equal(live.title, '实时性能'); assert.equal(live.label, '生成中');
  assert.equal(live.view, 'state', '没查看历史：仍是实时态'); assert.equal(live.time, '', '实时态不写「请求 N/M」');
  assert.equal(live.chartSvg, true, '画 30 秒估算曲线'); assert.equal(live.dots.length, 0, '实时曲线不叠请求点');
  assert.equal(live.pinLabel, '固定性能浮层');
  assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('.zusage-tip-root .zu-hud-actions [data-zu-hud-act]')].filter(e => e.getBoundingClientRect().width > 0).map(e => e.textContent.trim())`), ['经典速度卡', '性能洞察 ›'], '生成中：底部两个入口都在');
  assert.equal(live.inView, true);
  await shot(b, 'dark-live-generation');
});

test('V4.1 旧信封回退（真实 DOM）：主进程还是旧的查询层、信封里没有 requests／turns 时，趋势退回同组样本、耗时构成退回顶层 turn，不报错', { skip: fx.skipReason, timeout: 240000 }, async t => {
  const { b, frames, perfs } = await setupAt(t, 'mixed', MIX_SID);
  await load(b, { frame: frames[MIX_SID], sid: MIX_SID, theme: 'light', hostTheme: true });
  await openHud(b);
  const legacy = JSON.parse(JSON.stringify(perfs[MIX_SID]));
  delete legacy.data.requests; delete legacy.data.turns;
  const request = await b.evaluate(`(() => { const q = (window.__zusagePluginRequests || []).filter(x => x.action === 'perf-snapshot'); return q[q.length - 1].requestId; })()`);
  await b.evaluate(`window.__zusagePluginResult(${JSON.stringify({ ok: true, id: request, sessionId: MIX_SID, perf: legacy })})`);
  await b.waitFor(`document.querySelector('.zusage-tip-root .zu-perf-hud').getAttribute('data-zu-hud-enrich') === 'ready'`, '旧信封没被接受', 120);
  await delay(250);
  const hud = await b.evaluate(READ_HUD);
  assert.equal(hud.state, 'idle');
  assert.equal(hud.hero, '135.0', '主值仍是最新一条有效请求');
  assert.equal(hud.dots.length, legacy.data.trend.samples.length, '趋势退回同组样本');
  assert.equal(hud.models.filter(x => x.shown).length, 0, '同组样本只有一个模型：图例隐藏');
  assert.deepEqual([hud.wall, hud.legend.join('|')], [MIX_TURN.turn_mx4.wall, MIX_TURN.turn_mx4.legend.join('|')], '耗时构成退回信封顶层的 turn');
  /* 旧信封的顶层基准是「到现在」的 7 天窗口，夹具数据在一年前，所以它如实不够样本；V4.1 的按请求基准用的是请求自己的时刻，照样够 */
  assert.equal(legacy.data.baseline.tps.p50, null, '（夹具前提）顶层基准在真实时钟下不够样本');
  assert.equal(hud.sideV, '基准建立中', '旧信封的顶层基准只配给最新一条；不够门槛就如实说');
  assert.equal(hud.overflowX, false);
});
