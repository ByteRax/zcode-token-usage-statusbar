const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlaySource, getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

// v176 子代理行内速率 chip：把 v97 逐槽位估算与泵快照 sub.list 的 tps_avg 投到宿主 v4
// Agent 工具行（testid 前缀 v4-subagent-open-side-pane- + childSessionId，与槽位键同源）。
// 夹具：源码切片 + 专用 DOM 桩（前缀选择器/子树类查询/父子链），渲染函数无状态对账的
// 两态/幂等/串号/摘除/pane 隔离/浅色结构，以及 tooltip 构建器与源码契约。

const NOW = 1730000000000;

class El {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = []; this._cls = ''; this.classes = new Set();
    this.attrs = {}; this.textContent = ''; this.innerHTML = '';
    this.parentElement = null; this.isConnected = true;
  }
  get className() { return this._cls; }
  set className(v) { this._cls = String(v); this.classes = new Set(this._cls.split(/\s+/).filter(Boolean)); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  appendChild(c) { c.parentElement = this; this.children.push(c); c.isConnected = true; return c; }
  insertBefore(c, ref) {
    if (!ref || ref.parentElement !== this) return this.appendChild(c);
    const i = this.children.indexOf(ref);
    this.children.splice(i, 0, c); c.parentElement = this; c.isConnected = true; return c;
  }
  remove() {
    if (this.parentElement) {
      const a = this.parentElement.children, i = a.indexOf(this);
      if (i >= 0) a.splice(i, 1);
    }
    this.parentElement = null; this.isConnected = false;
  }
  contains(el) { return el === this || this.children.some(c => c.contains(el)); }
  get nextSibling() {
    if (!this.parentElement) return null;
    const a = this.parentElement.children, i = a.indexOf(this);
    return a[i + 1] || null;
  }
  get classList() { const s = this.classes; return { contains: c => s.has(c) }; }   // v334 起 renderSubAgentRows 关门分支读 subTipFor.classList
  get parentNode() { return this.parentElement; }
  querySelectorAll(sel) {
    const m = /^\[data-testid\^="(.+)"\]$/.exec(sel);
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const out = [];
    const walk = n => {
      for (const c of n.children) {
        const t = c.attrs['data-testid'];
        if (m ? (typeof t === 'string' && t.startsWith(m[1]))
          : (cls && c.classes.has(cls))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { const r = this.querySelectorAll(sel); return r[0] || null; }
}

const source = readOverlaySource();

/* 真实 TPS_BANDS + tpsBand（与条面同源切片），档位类断言不做本地复制 */
function extractTpsBand() {
  return vm.runInNewContext('(function(){' + getNamedSlice('tpsBandOnly') + '\nreturn tpsBand;})();', {});
}

/* 渲染切片：SUBROW_TID_PREFIX 起（subRowPaneRoot/subRowDurText/subRowTipHTML/renderSubAgentRows）。
 * 闭包自由变量全部经沙箱全局注入，测试直接改 context 字段驱动两态。 */
function extractRender(lang) {
  const ctx = vm.createContext({
    L: (zh, en) => (lang === 'en' ? en : zh),
    tpsBand: extractTpsBand(),
    ttEsc: x => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    ttRow: (k, v) => '<div class="rt-row"><b>' + k + '</b><span>' + v + '</span></div>',
    fmt: n => String(Math.round(n)),
    sec: ms => (ms ? (ms / 1000).toFixed(1) + 's' : '–'),
    fmtStart: () => '2026-10-31 10:00',
    fmtStartS: () => '2026-10-31 10:00:05',
    zuActiveTurnId: snap => (snap && snap.activeTid) || '',
    DEFAULT_CHARS_PER_TOKEN: 2,
    bridge: { handle: { charsPerToken: 4 } },
    Date: { now: () => NOW },
    document: {
      documentElement: { classList: { contains: () => true } },   // 深色主题（浅色结构另有源码契约）
      createElement: tag => new El(tag),
    },
    inactive: () => false,
    composer: null, wantedEl: null,
    subRate: { slots: {} },
    lastSub: null,
    subTipFor: null,
    showSubTip: () => {}, hideSubTip: () => {},
    state: { show: { subRate: 1 } },   // v178 ⚙ 开关（测试直接改 ctx.state.show.subRate 驱动）
    console,
  });
  const fn = vm.runInContext(
    // subRowTipHTML 的 CSS 段经 zuRtCss 引用 00-ui-b 原语：
    // 预拼进同一求值体（同 overlay-resmon-registry.test.cjs 预拼 00-ui-a 的做法）。
    '(function(){' + readOverlayPart('00-ui-b-primitives.js') + getNamedSlice('subAgentRows') +
    '\nreturn { render: renderSubAgentRows, tip: subRowTipHTML, dur: subRowDurText, root: subRowPaneRoot };})();', ctx);
  return { ctx, fn };
}

/* 行夹具：v4 Agent 行 = trigger(testid+title) > [icon, kind, type, .tool-summary-content] */
function makeRow(csid, title) {
  const row = new El('div');
  row.setAttribute('data-testid', 'v4-subagent-open-side-pane-' + csid);
  if (title !== undefined) row.setAttribute('title', title);
  const content = new El('div');
  content.className = 'tool-summary-content min-w-0 flex';
  const desc = new El('span');
  content.appendChild(desc);
  row.appendChild(new El('span'));       // icon
  row.appendChild(new El('span'));       // kind label
  row.appendChild(new El('span'));       // type
  row.appendChild(content);
  return row;
}
function makePane(csid) {
  const root = new El();
  root.setAttribute('data-session-id', 'sid_main');
  const composer = new El('textarea');
  root.appendChild(composer);
  const row = makeRow(csid, 'Review 精简模式线');
  root.appendChild(row);
  return { root, composer, row, content: row.querySelector('.tool-summary-content') };
}
const chipOf = row => row.querySelector('.zu-subrate');

for (const lang of ['zh', 'en']) {
  const est = lang === 'en' ? 'est ' : '估 ';

  test(`${lang}: running slot renders estimate chip after .tool-summary-content`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    fn.render();
    const chip = chipOf(p.row);
    assert.ok(chip, 'chip mounted');
    assert.equal(p.row.children.indexOf(chip), p.row.children.indexOf(p.content) + 1, '紧跟摘要行之后');
    assert.equal(chip.className, 'zu-subrate', '深色主题 chip 本体无 zu-light');
    assert.match(chip.innerHTML, /class="warm"/);
    assert.ok(chip.innerHTML.includes('>' + est + '45.2 t/s<'), '估字头+数值+单位');
    assert.equal(chip.getAttribute('data-zusage-csid'), 'sess_subagent_a');
    assert.equal(chip.__zuT.mode, 'est');
    assert.equal(chip.__zuT.rate, '45.2');
    assert.equal(chip.__zuT.title, 'Review 精简模式线');
    assert.equal(typeof chip.__zuT.buildTip, 'function');
  });

  test(`${lang}: render is idempotent and reuses the same chip node across passes`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: 152, at: NOW - 100 };
    fn.render();
    const chip = chipOf(p.row);
    fn.render(); fn.render();
    assert.equal(chipOf(p.row), chip, '同节点复用');
    assert.equal(p.row.querySelectorAll('.zu-subrate').length, 1);
    assert.match(chip.innerHTML, /class="zu-teal"/);
    // 速率更新 → 原地改字（同节点、同内层结构）
    ctx.subRate.slots['sess_subagent_a'].rate = 620;
    fn.render();
    assert.equal(chipOf(p.row), chip);
    assert.match(chip.innerHTML, /class="zu-violet"/);   // 500–800 档
    assert.ok(chip.innerHTML.includes('>' + est + '620.0 t/s<'));
  });

  test(`${lang}: thinking phase (null rate) and stale slot (3s gate) show nothing`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: null, at: NOW - 100 };
    fn.render();
    assert.equal(chipOf(p.row), null, '思考期隐藏');
    ctx.subRate.slots['sess_subagent_a'].rate = 90;
    ctx.subRate.slots['sess_subagent_a'].at = NOW - 4000;
    fn.render();
    assert.equal(chipOf(p.row), null, '>3s 过期不显示');
  });

  test(`${lang}: completed sub switches to real tps_avg on the same node; removal when data gone`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    fn.render();
    const chip = chipOf(p.row);
    ctx.subRate.slots = {};                                  // 槽位收敛
    ctx.lastSub = { list: [{ sid: 'sess_subagent_a', tps_avg: 88.44, task: 'Review 精简模式线', agent: 'general-purpose', output: 4350, requests: 6, last: NOW }] };
    fn.render();
    assert.equal(chipOf(p.row), chip, '同节点切换真实值');
    assert.equal(chip.__zuT.mode, 'real');
    assert.ok(chip.innerHTML.includes('>88.4 t/s<'), '真实值无估字头');
    assert.match(chip.innerHTML, /class="ok"/);
    ctx.lastSub = null;                                      // 数据消失 → 摘除
    fn.render();
    assert.equal(chipOf(p.row), null, '无数据摘除');
  });

  test(`${lang}: pump gap between slot detach and sub.list push leaves chip absent (no frozen estimate)`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    fn.render();
    ctx.subRate.slots = {};
    fn.render();
    assert.equal(chipOf(p.row), null, '间隙期不保留冻结估算');
  });

  test(`${lang}: row testid reassigned to another subagent rewrites chip identity (串号)`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_b'] = { rate: 210, at: NOW - 100 };
    fn.render();
    assert.equal(chipOf(p.row), null, '旧 csid 无数据不挂');
    p.row.setAttribute('data-testid', 'v4-subagent-open-side-pane-sess_subagent_b');
    fn.render();
    const chip = chipOf(p.row);
    assert.ok(chip);
    assert.equal(chip.getAttribute('data-zusage-csid'), 'sess_subagent_b');
    assert.equal(chip.__zuT.csid, 'sess_subagent_b');
  });

  test(`${lang}: chip wiped by host rerender is recreated on next pass`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    fn.render();
    chipOf(p.row).remove();                                  // 模拟 React 重挂连带丢弃
    fn.render();
    assert.ok(chipOf(p.row), '下一拍重建');
  });

  test(`${lang}: row without .tool-summary-content falls back to row end`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    p.content.remove();                                      // 空摘要行（宿主 hasSummaryContent=false 分支）
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    fn.render();
    const chip = chipOf(p.row);
    assert.ok(chip);
    assert.equal(chip.parentElement, p.row, '退回行末尾');
    assert.equal(p.row.children[p.row.children.length - 1], chip);
  });

  test(`${lang}: scan is scoped to this pane's session shell (split-view same session isolation)`, () => {
    const { ctx, fn } = extractRender(lang);
    const a = makePane('sess_subagent_a'), b = makePane('sess_subagent_a');
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    ctx.composer = a.composer;
    fn.render();
    assert.ok(chipOf(a.row), '本 pane 行有 chip');
    assert.equal(chipOf(b.row), null, '另一 pane 同会话行不受染指');
    ctx.composer = b.composer;
    fn.render();
    assert.ok(chipOf(b.row));
    assert.equal(b.row.querySelector('.zu-subrate').getAttribute('data-zusage-csid'), 'sess_subagent_a');
  });

  test(`${lang}: no [data-session-id] ancestor → render is a no-op (fail-closed root)`, () => {
    const { ctx, fn } = extractRender(lang);
    const root = new El();                                   // 无 data-session-id（桥未打/结构未知）
    const composer = new El('textarea');
    root.appendChild(composer);
    const row = makeRow('sess_subagent_a');
    root.appendChild(row);
    ctx.composer = composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    fn.render();
    assert.equal(chipOf(row), null, '定位不到 pane 壳不写任何 DOM');
  });

  test(`${lang}: closing subRate gate does not kill hover tips of other chip kinds`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    const wf = new El('span');           // 悬停中：另一类 chip（工作流卡 .zu-wfrun）
    wf.classes.add('zu-wfrun');
    p.row.appendChild(wf);
    ctx.subTipFor = wf;
    ctx.state.show.subRate = 0;
    let hidden = 0;
    ctx.hideSubTip = () => { hidden++; };
    fn.render();                         // 关门摘 .zu-subrate，但不得收其它类的悬停浮层
    assert.equal(chipOf(p.row), null);
    assert.equal(hidden, 0, '关门只收本类 chip 的浮层（v334 收窄回归锁，宽条件即红）');
    const own = new El('span');          // 反向：关门态悬停本类（.zu-subrate）chip 仍被收起
    own.classes.add('zu-subrate');
    p.row.appendChild(own);
    ctx.subTipFor = own;
    fn.render();
    assert.ok(hidden >= 1, '关门收起本类悬停浮层（类名收窄的非对称性回归锁）');
  });

  test(`${lang}: ⚙ switch off removes chips and suppresses hover tip; on rebuilds`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    fn.render();
    assert.ok(chipOf(p.row), '开启（默认）时挂载');
    let hidden = 0;
    ctx.hideSubTip = () => { hidden++; };
    ctx.subTipFor = chipOf(p.row);            // 模拟悬停中
    ctx.state.show.subRate = 0;               // ⚙ 关闭（data-k 通用 handler 写 state.show 后心跳对账）
    fn.render();
    assert.equal(chipOf(p.row), null, '关闭即摘除已有 chip');
    assert.ok(hidden >= 1, '收起本 pane 悬停浮层');
    fn.render();                              // 关闭态重复渲染不复活
    assert.equal(chipOf(p.row), null);
    ctx.state.show.subRate = 1;               // ⚙ 重开：心跳自然重建
    fn.render();
    assert.ok(chipOf(p.row), '重开重建');
  });

  test(`${lang}: switch off in one pane never hides another pane's open tooltip`, () => {
    const { ctx, fn } = extractRender(lang);
    const a = makePane('sess_subagent_a'), b = makePane('sess_subagent_a');
    ctx.subRate.slots['sess_subagent_a'] = { rate: 45.16, at: NOW - 500 };
    // 先在 b pane 渲染出 chip 并模拟悬停
    ctx.composer = b.composer;
    fn.render();
    const rowB = b.composer.parentElement.querySelectorAll('[data-testid^="v4-subagent-open-side-pane-"]')[0];
    const chipB = rowB.querySelector('.zu-subrate');
    assert.ok(chipB, 'b pane chip 已挂载');
    ctx.composer = a.composer;
    fn.render();
    let hidden = 0;
    ctx.hideSubTip = () => { hidden++; };
    ctx.subTipFor = chipB;
    ctx.state.show.subRate = 0;               // a pane 关闭
    fn.render();
    assert.ok(chipB.isConnected, 'b pane 的 chip 不受染指');
    assert.equal(hidden, 0, '别的 pane 的悬停浮层不被收起');
  });

  test(`${lang}: subRowDurText zh/en segment rules (紧邻中文 / 英文数字留空格)`, () => {
    const { fn } = extractRender(lang);
    assert.equal(fn.dur(95000), lang === 'en' ? '1m 35s' : '1分35秒');
    assert.equal(fn.dur(5000), lang === 'en' ? '5s' : '5秒');
    assert.equal(fn.dur(60000), lang === 'en' ? '1m' : '1分');
    assert.equal(fn.dur(400), '0.4s');                       // <1s 走 sec()
  });

  test(`${lang}: estimate tooltip — elapsed time, calibrated output, escaping`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a');
    ctx.composer = p.composer;
    ctx.subRate.slots['sess_subagent_a'] = {
      rate: 45.16, at: NOW - 500, calib: 4,
      store: { getState: () => ({ snapshot: { activeTid: 't1' } }) },
      tracker: { get: id => (id === 't1' ? { startedAt: NOW - 95000, totalCharacters: 8800, complete: false } : null) },
    };
    fn.render();
    const html = fn.tip(chipOf(p.row).__zuT);
    assert.match(html, /zusage-subrate-tip \.rt-row/);       // 作用域样式随内容走
    assert.match(html, /Review 精简模式线/);                  // 行 title 兜底名
    assert.match(html, new RegExp('<b>' + (lang === 'en' ? 'Estimate' : '估速') + '</b><span>45.2 t/s'));
    assert.match(html, new RegExp((lang === 'en' ? 'Running for' : '已运行') + '</b><span>' + (lang === 'en' ? '1m 35s' : '1分35秒')));
    assert.match(html, /≈2200 token/);                       // 8800 字符 ÷ 子代理自身 calib 4
    assert.match(html, lang === 'en' ? /Text-delta estimate/ : /字符增量估算/);
    // v540：子代理无自身校准时不无条件继承父会话 bridge.handle.charsPerToken(4)，退回默认 2（防跨模型污染）
    ctx.subRate.slots['sess_subagent_a'].calib = null;
    fn.render();
    assert.match(fn.tip(chipOf(p.row).__zuT), /≈4400 token/);
  });

  test(`${lang}: real tooltip — task name, agent, output/requests/last; hostile task escaped`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a', '');
    ctx.composer = p.composer;
    ctx.lastSub = { list: [{ sid: 'sess_subagent_a', tps_avg: 88.44, task: 'Review <script>alert(1)</script>', agent: 'general-purpose', input: 12000, output: 4350, requests: 6, started: NOW - 480000, last: NOW }] };
    fn.render();
    const html = fn.tip(chipOf(p.row).__zuT);
    assert.match(html, /Review &lt;script&gt;/, '动态名转义');
    assert.ok(!html.includes('<script>'));
    assert.match(html, /general-purpose/);
    assert.match(html, new RegExp('<b>' + (lang === 'en' ? 'Average rate' : '平均速率') + '</b><span>88.4 t/s'));
    assert.match(html, new RegExp('<b>' + (lang === 'en' ? 'Input' : '输入') + '</b><span>12000 token'), '输入行在输出行之上');
    const inputAt = html.indexOf((lang === 'en' ? 'Input' : '输入') + '</b>');
    const outputAt = html.indexOf((lang === 'en' ? 'Output' : '输出') + '</b>');
    assert.ok(inputAt > -1 && inputAt < outputAt, '输入行先于输出行');
    assert.match(html, /4350 token/);
    assert.match(html, new RegExp((lang === 'en' ? 'Requests' : '请求数') + '</b><span>6'));
    assert.match(html, new RegExp('<b>' + (lang === 'en' ? 'Time span' : '起始时间') + '</b><span>2026-10-31 10:00:05 - 2026-10-31 10:00:05'), '起始-结束范围行（到秒）');
    assert.ok(!html.includes('最后活动') && !html.includes('Last active'), '最后活动行已移除');
  });

  test(`${lang}: real tooltip without started (old snapshot) renders em-dash start side`, () => {
    const { ctx, fn } = extractRender(lang);
    const p = makePane('sess_subagent_a', '');
    ctx.composer = p.composer;
    ctx.lastSub = { list: [{ sid: 'sess_subagent_a', tps_avg: 88.44, task: 'T', agent: 'general-purpose', output: 4350, requests: 6, last: NOW }] };
    fn.render();
    const html = fn.tip(chipOf(p.row).__zuT);
    assert.match(html, new RegExp('<b>' + (lang === 'en' ? 'Time span' : '起始时间') + '</b><span>— - 2026-10-31 10:00:05'), '缺 started 只缺省起始侧');
    assert.ok(!html.includes('Input</b>') && !html.includes('输入</b>'), '缺 input 不渲染输入行');
  });
}

test('light theme structure: band class rides inner span, zu-light on chip body (descendant selectors)', () => {
  const slice = getNamedSlice('subAgentRows');
  assert.match(slice, /var cls = "zu-subrate" \+ \(dark \? "" : " zu-light"\)/);
  assert.match(slice, /'<span class="' \+ bandCls \+ '">'/);
  // 浅色加深版是后代选择器，chip 本体携带 zu-light 时档位类必须在子节点上
  assert.match(source, /"\.zu-light \.ok\{color:#0f9d6c\}/);
});

test('source contracts: updateLive hook, scan cleanup, delegation listener, CSS rule, version', () => {
  assert.match(source, /renderSubAgentRows\(\);   \/\/ v176：Agent 行内速率 chip 对账/, 'updateLive 挂渲染通道');
  assert.match(source, /if \(subTipFor && !subTipFor\.isConnected\) hideSubTip\(\);/, 'scanRateLines detach 兜底收起');
  assert.ok(source.includes('e.target.closest(".zu-subrate,.zu-wfrun,.zu-substat")'), 'document 委托悬停（免逐 chip 监听；v332 起含工作流卡 chip、v333 起含状态面板行 chip）');
  assert.match(source, /"\.zu-subrate\{flex:0 0 auto;white-space:nowrap;cursor:help/, 'chip 样式入注入块');
  // v179/v180 review P1：调用侧形状锁——showSubTip 以数据包调 buildTip（v178 回归即红）；
  // 历史版本演进台账见 src/overlay/06-instance-dom-and-styles.js 的 VERSION 台账注释块。
  assert.equal((source.match(/var VERSION = "v[0-9]+";/g) || []).length, 1, "VERSION 恰一处（防重复声明在运行时改写代际）");
assert.match(source, /var VERSION = "v727";/);   // 随批次顺延（v505 批次漏更致套件长期红；#720 合并后曾落回 v636，每日巡检 WDA-109；S05 撞号顺延 v644、#727 S07 占 v650、PC4 台账行占 v650，PC4 接线收口修复批顺延 v650，聊天报错重试 chip 点击语义占 v653，#730 每日巡检批顺延 v654–v655，自动核销三条件规则顺延 v656、重置卡核销后早发顺延 v657，夜间合并批占 v658–v659、右键无授权补指路顺延 v658、资源中心开关顺延 v660、行情芯片浮层自绘顺延 v661，「更多统计」按钮/折叠移除＋瓦片栅格常驻顺延 v662，每日巡检修复批顺延 v663，统计卡表体内滚帽提至窗口档顺延 v664，行情默认源开启＋金十自备 Token 门顺延 v669，渲染性能体检入账＋#768 合并后审查修复批顺延 v670，宠物环境预览轮播与七类观感重做顺延 v671，速度格子代理面取 t/s 档位色顺延 v672，watcher 安全与焦点回归批顺延 v673，行情芯片方向三角＋资产短名单字顺延 v674，模型明细重构为 Magpie 风格排行列表顺延 v675，模型排行去圆角边框顺延 v676，并行子代理个数角标顺延 v684——v677–v679 行情扩展线、v682 左栏直开线在途占用，按占号顺延取空位；鸣谢与支持批顺延 v686；本分支入库：左栏「市场行情」入口 v677、行情视图懒加载 v678、行情页壳内优化 v680、左栏入口直开 v681、行情芯片直开 v682、行情线并入基线记账 v685、速度格并行数角标削顶修复 v696、联系与支持弹窗短视口内滚 v697，限额恢复自动续跑 4.2 适配＋早发豁免空闲门 v700，鸣谢弹窗方案 A+ 紧凑改版 v701，名单新鲜度 TTL 24h→5min v702，增强模型候选列表跟随滚动 v704，宠物 dock 重映射瞬移修复 v705，诊断列表浏览冻结与吸顶控制头 v706，叠塔上限 5→100＋自由停放全权参与叠塔 v707，统计卡 Inspector 七批线归位 v709，资源中心 Tooltip 按下保活 v710，统计卡缓存命中率升格与布局一致性 v711（#838），缓存命中率展示裁决「展示实际」v712（#841），速度格运行状态图标语义化＋并行数量基线排列 v713，v714 会话累计趋势宽档对齐今日合计（#846），v715–v720 趋势分析紧凑化＋骨架加载＋悬停气泡智能定位零位移（#849），v723 删除已废 VERSION 台账注释，增强模型下拉贴底向上展开＋范围说明弹层限宽修正＋宠物飞行调试串清理（每日巡检 WDA-151/152/150）v724，v726 速度格多子代理数量标签改 xN 计数（#851），v727 排行占比 0 值守卫修复（v723b 的 <1% 不再误伤零值））；台账内容合法性由 ReleaseLedgerTests 守护，此处不覆盖
  assert.ok(source.includes('el.__zuT.buildTip(el.__zuT)'), 'tooltip 数据包调用约定');
  assert.ok(source.includes("runningSubagents.length - 1"), '截断从尾部取（最新派发优先）');
  assert.match(source, /__zusageAcquireConversationStore/, '桥 v2 acquire 访问器消费点');
  assert.match(source, /sid\.indexOf\("sess_subagent_"\) !== 0/, 'acquire 限子代理前缀');
  // 委托 mouseout 不得把移入浮层当作离开（提示 180ms 延迟收起与 tpsTip 同款）
  assert.match(source, /subTip\.contains\(to\)/);
});

test('source contracts: ⚙ subRate switch (seed, panel row, render gate)', () => {
  assert.match(source, /subRate: 1, wfChip: 1, sysmon: 0 \},/, 'state.show 种子默认开（v332 起含 wfChip；v356 起 sysmon 默认关）');
  assert.match(source, /wfChip: 1, sysmon: 0 \},/, 'wfChip 工作流卡 chip 种子默认开');
  assert.match(source, /data-k="subRate"/, '⚙ 面板行（data-k 通用 handler 零接线）');
  assert.match(source, /if \(!state\.show\.subRate\) \{/, '渲染门控读开关');
  assert.match(source, /rootEl\.contains\(subTipFor\) \|\| !subTipFor\.isConnected/, '只收本 pane 浮层');
});
