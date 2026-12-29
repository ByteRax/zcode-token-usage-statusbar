'use strict';
/* tests/community-deep-link.test.cjs —— T073 更新日志关联（specs/community.md §5、specs/community-bridge-contract.md §2/§8）：
 * 更新日志正文的本仓编号解析（裸 #n＝本仓、本仓 issues|pull 链接、跨仓链接保持原外链、非法编号不识别）、
 * 渲染为社区话题入口（.zu-notes-topic，复用 .zu-notes-lnk 样式与键盘可达性）、点击 → openCommunity({issue})
 * 负载恰 {issue:n}、合并窗复用、旧宿主三态（壳门控 unsupported／旧主进程 unknown action／主进程不认 issue
 * 字段＝accepted 无回显）退回该帖原帖外链且明确提示（不自动浏览）、页面侧 51-deep-link（订阅资源读初值、
 * requestId 幂等、无目标零动作、unmount 释放）与静态守卫（零定时器、零新增全局监听、零裸色、外链双校验）。
 * 手法照 tests/community-open-merge.test.cjs（VM 切片＋桩记录调用序＋可手拨假时钟）与
 * tests/helpers/community-view-harness.cjs（页面分片内存拼接）；lead 域／扩展侧（issue 进请求文件、投影、
 * 回显）由 /tmp/t073/apply_lead_*.py 在集成树落地并各自带用例，本文件只覆盖租约树内即可成立的行为。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');
const harness = require('./helpers/community-view-harness.cjs');
const { makeDocument } = require('./helpers/assets-view-dom.cjs');

const SHARD09 = readOverlayPart('09-instance-settings-and-notes.js');
const SHARD_DL = require('node:fs').readFileSync(
  require('node:path').join(__dirname, '..', 'src', 'community-view', '51-deep-link.js'), 'utf8');
/* 更新日志解析区：notesSafeLinkUrl + T073 解析/入口构造 + notesInline */
const NOTES_SRC = sliceOverlay('    function notesSafeLinkUrl(u) {', '    /* 表格行拆格', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const MESC_SRC = sliceOverlay('    function mEsc(s)', '\n', { file: 'src/overlay/09-instance-settings-and-notes.js' });
/* 社区打开链块（T017）：常量、提示条、zuCmtyIssueUrl、终态出口、openCommunity(opts) */
const CM_BLOCK = sliceOverlay('    /* ==================== T017 社区讨论打开入口', '    function cleanupMpModal() {', { file: 'src/overlay/09-instance-settings-and-notes.js' });
/* 面板点击委托窗口：T073 话题入口分支 + 既有 .zu-notes-lnk 分支 */
const DELEG_SRC = sliceOverlay('      var notesTopicBtn = e.target.closest', '      var notesHistBtn = e.target.closest', { file: 'src/overlay/09-instance-settings-and-notes.js' });

/* ==================== Overlay 侧夹具（照 community-open-merge 同款最小桩） ==================== */
function makeClock() {
  const pending = new Map();
  let now = 0;
  let seq = 0;
  function setTimeout(fn, ms) {
    const id = ++seq;
    const entry = { fn, at: now + (typeof ms === 'number' ? ms : 0), unrefCalls: 0 };
    pending.set(id, entry);
    return { id, unref: function () { entry.unrefCalls++; } };
  }
  function clearTimeout(h) { if (h && h.id != null) pending.delete(h.id); }
  function advance(ms) {
    const target = now + ms;
    for (;;) {
      let best = null;
      for (const t of pending.values()) {
        if (t.at <= target && (best === null || t.at < best.at)) best = t;
      }
      if (best === null) break;
      let bestId = null;
      for (const [id, t] of pending.entries()) if (t === best) bestId = id;
      pending.delete(bestId);
      if (best.at > now) now = best.at;
      best.fn();
    }
    now = target;
  }
  function unrefCalls() {
    let n = 0;
    for (const t of pending.values()) n += t.unrefCalls;
    return n;
  }
  return { setTimeout, clearTimeout, advance, now: () => now, size: () => pending.size, unrefCalls };
}

function makeDom() {
  const created = [];
  const makeEl = function (tag) {
    const el = {
      tagName: tag, className: '', textContent: '', type: '', style: {}, children: [], listeners: {}, parentNode: null,
      appendChild: function (c) { el.children.push(c); c.parentNode = el; return c; },
      removeChild: function (c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parentNode = null; return c; },
      addEventListener: function (type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
      setAttribute: function () {}, getAttribute: function () { return null; },
      remove: function () { if (el.parentNode) el.parentNode.removeChild(el); },
    };
    created.push(el);
    return el;
  };
  const body = makeEl('body');
  return { doc: { createElement: makeEl, body: body }, body: body, created: created };
}

function makeNotesContext(lang) {
  const context = {
    state: { lang: lang || 'zh' },
    L: function (zh, en) { return (context.state.lang === 'en') ? en : zh; },
  };
  vm.runInNewContext(MESC_SRC + '\n' + NOTES_SRC, context);
  return context;
}

/* CM 块夹具：requestHostAction 打桩（自增 requestId，可同步 unsupported）；提示条读数助手 */
function cmFixture(opts) {
  opts = opts || {};
  const calls = [];
  const clock = makeClock();
  const dom = makeDom();
  const dones = [];
  let ridSeq = 0;
  const context = {
    state: { lang: opts.lang || 'zh' },
    document: dom.doc,
    Date: { now: function () { return clock.now(); } },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    closeSettings: function (rf) { calls.push(['closeSettings', rf]); },
    requestHostAction: function (feature, action, args, done) {
      calls.push(['requestHostAction', feature, action, args, done]);
      dones.push(done);
      if (opts.syncUnsupported) { done({ ok: false, kind: 'unsupported' }); return ''; }
      return 'cm-req-' + (++ridSeq);
    },
    openHelpUrl: function (u) { calls.push(['openHelpUrl', u]); },
    pluginRequestCallbacks: {},
    forgetPluginRequest: function (id) { if (id) delete context.pluginRequestCallbacks[id]; },
  };
  context.L = function (zh, en) { return context.state.lang === 'en' ? en : zh; };
  vm.runInNewContext(CM_BLOCK, context);
  return {
    context: context, calls: calls, clock: clock, dom: dom, dones: dones,
    reqCount: function () { return calls.filter(function (c) { return c[0] === 'requestHostAction'; }).length; },
    lastReq: function () { const r = calls.filter(function (c) { return c[0] === 'requestHostAction'; }); return r[r.length - 1] || null; },
    doneOf: function () { return dones[dones.length - 1]; },
  };
}
function hintBarOf(dom) { return dom.body.children[0] || null; }
function hintTextOf(dom) { const bar = hintBarOf(dom); return bar && bar.children[0] ? bar.children[0].textContent : ''; }
function btnOf(dom, i) { const bar = hintBarOf(dom); return bar && bar.children[i] ? bar.children[i] : null; }
function firePointerdown(btn) {
  btn.listeners.pointerdown[0]({ stopPropagation: function () {}, preventDefault: function () {} });
}
const ISSUE_URL = (n) => 'https://github.com/ByteRax/zcode-token-usage-statusbar/issues/' + n;

/* ==================== 解析矩阵：本仓编号／跨仓链接／非法编号／边界 ==================== */

test('T073 解析: 裸 #n 与本仓 issues|pull 链接渲染为社区话题入口（data-issue＋退回原帖 data-href）', () => {
  const ctx = makeNotesContext();
  const html = ctx.notesInline('修复登录崩溃 #1234 与 #72，见 https://github.com/ByteRax/zcode-token-usage-statusbar/issues/1234 和 [PR 说明](https://github.com/ByteRax/zcode-token-usage-statusbar/pull/72/)。');
  assert.ok((html.match(/class="zu-notes-lnk zu-notes-topic" data-issue="1234" data-href="https:\/\/github\.com\/ByteRax\/zcode-token-usage-statusbar\/issues\/1234">#1234<\/button>/g) || []).length === 2,
    '裸 #1234 与本仓 issue 链接都成入口，实际: ' + html);
  assert.ok(html.includes('data-issue="72"'), '短号同样成入口');
  assert.ok(html.includes('>#72</button>') || html.includes('>PR 说明</button>'), '入口标签：裸引用 #n／链接保留锚文本，实际: ' + html);
  assert.ok(html.includes('data-href="https://github.com/ByteRax/zcode-token-usage-statusbar/pull/72/"'), 'pull 链接退回目标原样保留');
});

test('T073 解析: 跨仓链接保持原行为（.zu-notes-lnk 外跳按钮，零 zu-notes-topic）；协议大小写敏感不变', () => {
  const ctx = makeNotesContext();
  const html = ctx.notesInline('[别的仓](https://github.com/other/repo/issues/1) 与 https://github.com/ByteRax/zcode-token-usage-statusbar-wiki/issues/2 以及 [大写协议](HTTPS://github.com/ByteRax/zcode-token-usage-statusbar/issues/3)。');
  assert.ok(!html.includes('zu-notes-topic'), '跨仓／前缀相似仓／大写协议一律不是入口，实际: ' + html);
  assert.ok(html.includes('class="zu-notes-lnk" data-href="https://github.com/other/repo/issues/1"'), '跨仓链接原外链按钮');
  assert.ok(html.includes('data-href="https://github.com/ByteRax/zcode-token-usage-statusbar-wiki/issues/2"'), '仓段前缀相似不误判（完整段匹配）');
  assert.ok(html.includes('HTTPS://github.com/ByteRax/zcode-token-usage-statusbar/issues/3'), 'HTTPS:// 按文本呈现（既有口径不变）');
});

test('T073 解析: 非法编号不识别——0、上限外、超长、非数字、代码段内 #n 都保持文本', () => {
  const ctx = makeNotesContext();
  const html = ctx.notesInline('#0 与 #2147483648 与 #99999999999 与 #12ab，代码 `#777` 不动；边界内 #2147483647 成入口。');
  assert.ok(!html.includes('data-issue="0"'), '0 不识别');
  assert.ok(!html.includes('data-issue="2147483648"'), '上限＋1 不识别');
  assert.ok(!html.includes('data-issue="99'), '11 位超长不识别');
  assert.ok(!html.includes('data-issue="12'), '#12ab 无词边界不成入口');
  assert.ok(!html.includes('data-issue="777"'), '行内代码里的 #n 不识别');
  assert.ok(html.includes('data-issue="2147483647"'), '恰好上限（31 位有符号正整数）识别');
  assert.ok(html.includes('<code>#777</code>'), '代码段保持代码');
});

test('T073 解析: 前导零编号不识别——#007／#0000000001 保持原文本，本仓 /issues/007、/pull/007 链接保持原外链（零内容变异）', () => {
  const ctx = makeNotesContext();
  const html = ctx.notesInline('修复 #007 与 #0000000001，见 https://github.com/ByteRax/zcode-token-usage-statusbar/issues/007 和 [旧帖](https://github.com/ByteRax/zcode-token-usage-statusbar/pull/007)。');
  assert.ok(!html.includes('zu-notes-topic'), '前导零一律不成社区话题入口，实际: ' + html);
  assert.ok(!html.includes('data-issue='), '零 data-issue 输出（不重写编号），实际: ' + html);
  assert.ok(html.includes('#007'), '裸 #007 保持原文本');
  assert.ok(html.includes('#0000000001'), '裸 #0000000001 保持原文本');
  assert.ok(html.includes('class="zu-notes-lnk" data-href="https://github.com/ByteRax/zcode-token-usage-statusbar/issues/007"'),
    '本仓 issues/007 链接退回普通外链按钮（data-href 原样），实际: ' + html);
  assert.ok(html.includes('data-href="https://github.com/ByteRax/zcode-token-usage-statusbar/pull/007"') && html.includes('>旧帖</button>'),
    'pull/007 链接同样保持原外链与锚文本');
  const ok = ctx.notesInline('阳性对照：边界 #2147483647 仍识别。');
  assert.ok(ok.includes('data-issue="2147483647"'), '无前导零的正常编号不受影响，实际: ' + ok);
});

test('T073 解析: 标题／表格／列表条目里的本仓编号同样成入口（与既有渲染同一 notesInline 通道）', () => {
  const ctx = makeNotesContext();
  const heading = ctx.notesInline('v2.0 (#2010)');
  const cell = ctx.notesInline('新面板 #2011 与 回归 #9');
  const item = ctx.notesInline('顺带修了 #300');
  assert.ok(heading.includes('data-issue="2010"'), '标题内编号成入口，实际: ' + heading);
  assert.ok(cell.includes('data-issue="2011"') && cell.includes('data-issue="9"'), '表格单元格编号成入口');
  assert.ok(item.includes('data-issue="300"'), '列表条目编号成入口');
});

/* ==================== 点击委托：.zu-notes-topic → openCommunity({issue})；双校验；跨仓原外链 ==================== */

function delegContext() {
  const context = {
    state: { lang: 'zh' },
    ZU_NOTES_ISSUE_MAX: 2147483647,   // 与分片内声明同值（委托窗口单独切片，常量取声明的字面）
    openCommunity: function (opts) { context.__open.push(opts); },
    openHelpUrl: function (u) { context.__help.push(u); },
    __open: [], __help: [],
  };
  context.L = function (zh) { return zh; };
  return context;
}
function runDeleg(ctx, e) {
  vm.runInNewContext('(function () {\nvar e = __e;\n' + DELEG_SRC + '\n})();', Object.assign({}, ctx, { __e: e }));
}
function delegEvent(topicHit, lnkHit) {
  const ev = {
    pd: 0,
    preventDefault: function () { ev.pd += 1; },
    target: { closest: function (sel) { return sel === '.zu-notes-topic' ? (topicHit || null) : (sel === '.zu-notes-lnk' ? (lnkHit || null) : null); } },
  };
  return ev;
}
function topicNode(attrs) {
  return { getAttribute: function (n) { return attrs[n] === undefined ? null : attrs[n]; } };
}

test('T073 委托: 合法入口 → 恰一次 openCommunity({issue:n}) 并 preventDefault；损坏数据零动作零外跳', () => {
  const ctx = delegContext();
  const ev = delegEvent(topicNode({ 'data-issue': '1234', 'data-href': ISSUE_URL(1234) }));
  runDeleg(ctx, ev);
  assert.ok(ctx.__open.length === 1 && ctx.__open[0] && ctx.__open[0].issue === 1234,
    '恰一次 openCommunity({issue:1234})，实际: ' + JSON.stringify(ctx.__open));
  assert.ok(ctx.__help.length === 0, '入口不外跳（openCommunity 内部按回执链处理退回）');
  assert.ok(ev.pd === 1, 'preventDefault 恰一次，实际: ' + ev.pd);

  const ctx2 = delegContext();
  runDeleg(ctx2, delegEvent(topicNode({ 'data-issue': 'abc', 'data-href': ISSUE_URL(5) })));
  assert.ok(ctx2.__open.length === 0 && ctx2.__help.length === 0, '非法 data-issue 零动作');

  const ctx3 = delegContext();
  runDeleg(ctx3, delegEvent(topicNode({ 'data-issue': '5', 'data-href': 'javascript:alert(1)' })));
  assert.ok(ctx3.__open.length === 0 && ctx3.__help.length === 0, '非 https 的 data-href 不携带（双校验）');

  const ctx4 = delegContext();
  runDeleg(ctx4, delegEvent(topicNode({ 'data-issue': '2147483648', 'data-href': ISSUE_URL(2147483648) })));
  assert.ok(ctx4.__open.length === 0, '超上限不携带');
});

test('T073 委托: 非入口的跨仓 .zu-notes-lnk 照旧 openHelpUrl 原外跳（零扰动）', () => {
  const ctx = delegContext();
  const cross = topicNode({ 'data-href': 'https://github.com/other/repo/issues/1' });
  runDeleg(ctx, delegEvent(null, cross));
  assert.ok(ctx.__open.length === 0, '不走 openCommunity');
  assert.ok(ctx.__help.length === 1 && ctx.__help[0] === 'https://github.com/other/repo/issues/1',
    '跨仓链接保持原外跳行为，实际: ' + JSON.stringify(ctx.__help));
});

/* ==================== openCommunity({issue})：负载、合并窗、旧宿主三态退回原帖 ==================== */

function clickIssue(f, n) { f.context.openCommunity(n ? { issue: n } : undefined); }

test('T073 openCommunity({issue}): 负载恰 {viewId:"community",issue:n}；普通调用（event/无参）负载形状逐字不变', () => {
  const f = cmFixture();
  clickIssue(f, 7);
  const req = f.lastReq();
  assert.ok(req[1] === 'nativeContext' && req[2] === 'open-ext-view', 'feature/action 不变');
  assert.ok(JSON.stringify(req[3]) === '{"viewId":"community","issue":7}', 'issue 负载恰两键，实际: ' + JSON.stringify(req[3]));
  f.clock.advance(600);
  const g = cmFixture();
  g.context.openCommunity({ target: { closest: function () { return {}; } }, preventDefault: function () {} });   // 事件对象：无 issue 字段
  assert.ok(JSON.stringify(g.lastReq()[3]) === '{"viewId":"community"}', '事件调用负载不带 issue 键（旧形状），实际: ' + JSON.stringify(g.lastReq()[3]));
  const h = cmFixture();
  h.context.openCommunity();
  assert.ok(JSON.stringify(h.lastReq()[3]) === '{"viewId":"community"}', '无参调用负载不带 issue 键');
});

test('T073 合并窗: 500ms 内连点两个不同帖入口 → 复用在途只发一次（在途语义与 T021 同规）', () => {
  const f = cmFixture();
  clickIssue(f, 7);
  f.clock.advance(300);
  clickIssue(f, 8);
  assert.ok(f.reqCount() === 1, '合并窗内不重发，实际: ' + f.reqCount());
  assert.ok(f.lastReq()[3].issue === 7, '在途保留首击目标');
  f.clock.advance(600);
  clickIssue(f, 8);
  assert.ok(f.reqCount() === 2, '窗外发新请求');
  assert.ok(f.lastReq()[3].issue === 8, '新请求携带新目标');
  f.doneOf()({ id: 'cm-req-2', ok: true, phase: 'accepted', issue: 8 });
  f.doneOf()({ id: 'cm-req-2', ok: true, phase: 'opened' });
  assert.ok(f.dom.body.children.length === 0, '有回显的成功静默');
});

test('T073 旧宿主·壳门控 unsupported: 入口直呈解释＋「访问原帖」退回该帖原帖页（不自动外跳）', () => {
  const f = cmFixture({ syncUnsupported: true });
  clickIssue(f, 9);
  assert.ok(f.context.zuCmtyInFlight === null, '门控拒绝不挂在途（无 requestId）');
  assert.ok(hintTextOf(f.dom).indexOf('暂不支持在此打开社区') >= 0, '明确解释在场');
  const btn = btnOf(f.dom, 1);
  assert.ok(btn && btn.textContent === '访问原帖', '给原帖选项，不自动浏览');
  assert.ok(!f.calls.some(function (c) { return c[0] === 'openHelpUrl'; }), '提示出现本身零外跳（用户点选才跳）');
  firePointerdown(btn);
  assert.ok(f.calls.some(function (c) { return c[0] === 'openHelpUrl' && c[1] === ISSUE_URL(9); }),
    '用户点选才外跳且目标恰为该帖，实际: ' + JSON.stringify(f.calls));
});

test('T073 旧宿主·unknown action: 终态错误映射为解释，原帖退回该帖（协议与目标由渲染侧构造保证）', () => {
  const f = cmFixture();
  clickIssue(f, 12);
  f.doneOf()({ id: 'cm-req-1', ok: false, error: 'unknown action: open-ext-view' });
  assert.ok(hintTextOf(f.dom).indexOf('暂不支持在此打开社区') >= 0, '旧主进程给解释');
  const btn = btnOf(f.dom, 1);
  firePointerdown(btn);
  assert.ok(f.calls.some(function (c) { return c[0] === 'openHelpUrl' && c[1] === ISSUE_URL(12); }),
    '原帖按钮指向该帖（非 issues 列表），实际: ' + JSON.stringify(f.calls));
});

test('T073 旧宿主·主进程不认 issue 字段: accepted 无回显＋opened 成功 → 明示「无法定位」＋该帖原帖选项', () => {
  const f = cmFixture();
  clickIssue(f, 33);
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'accepted' });   // 无 issue 回显
  assert.ok(f.dom.body.children.length === 0, 'accepted 阶段不打扰');
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  assert.ok(f.dom.body.children.length === 1, '成功终态后给出明示提示条');
  assert.ok(hintTextOf(f.dom).indexOf('暂不支持定位到指定帖') >= 0, '文案明示无法定位，实际: ' + hintTextOf(f.dom));
  const btn = btnOf(f.dom, 1);
  firePointerdown(btn);
  assert.ok(f.calls.some(function (c) { return c[0] === 'openHelpUrl' && c[1] === ISSUE_URL(33); }), '原帖选项指向该帖');
  f.clock.advance(6000);
  assert.ok(f.dom.body.children.length === 0 && f.clock.size() === 0, '提示 6s 自动隐藏、无残留定时器');

  const g = cmFixture();
  clickIssue(g, 33);
  g.doneOf()({ id: 'cm-req-1', ok: true, phase: 'accepted', issue: 33 });   // 新主进程回显
  g.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  assert.ok(g.dom.body.children.length === 0, '有回显的全程静默（定位将生效，不提示）');
});

test('T073 迟到与上限: issue 入口的 unconfirmed 提示原帖退回该帖；终态后回执不抢 UI（T021 语义不变）', () => {
  const f = cmFixture();
  clickIssue(f, 44);
  f.clock.advance(18000);
  assert.ok(hintTextOf(f.dom).indexOf('未确认') >= 0, '18s 上限照常提示未确认');
  firePointerdown(btnOf(f.dom, 1));
  assert.ok(f.calls.some(function (c) { return c[0] === 'openHelpUrl' && c[1] === ISSUE_URL(44); }), '原帖退回该帖');
  const textBefore = hintTextOf(f.dom);
  f.doneOf()({ id: 'cm-req-1', ok: true, phase: 'opened' });
  assert.ok(f.context.zuCmtyLateCount === 1, '迟到回执只计数，实际: ' + f.context.zuCmtyLateCount);
  assert.ok(hintTextOf(f.dom) === textBefore, '迟到回执不改动提示');
});

/* ==================== 页面侧 51-deep-link（harness 内存拼接） ==================== */

test('T073 页面·桥缺席订阅面: 桥无 subscribeResource/onResourceUpdated 时零订阅零报错，页面照常打开', async () => {
  const view = await harness.boot({
    community_list: { ok: true, items: [], page: 1, perPage: 50, hasNext: false },
  });
  await harness.flush();
  assert.ok(view.phase() === 'ready' || view.phase() === 'empty' || view.phase() === 'loading', '页面正常打开，实际: ' + view.phase());
  const dl = view.zc.deepLink;
  assert.ok(dl && typeof dl.apply === 'function' && typeof dl.parse === 'function', 'deep-link 模块已登记并有直调接口面');
  assert.ok(dl.state().alive === true && dl.state().subscribed === false && dl.state().watching === false,
    '桥缺订阅面：零订阅，实际: ' + JSON.stringify(dl.state()));
  assert.ok(view.logs.every(function (line) { return line.indexOf('Error') < 0 && line.indexOf('error') < 0; }), '零报错，实际: ' + JSON.stringify(view.logs));
});

test('T073 页面·定位: 初值读消费目标恰一次（currentIssue 命中、折叠态翻详情窗格）', async () => {
  const view = await harness.boot({
    community_list: { ok: true, items: [], page: 1, perPage: 50, hasNext: false },
    community_detail: { ok: true, topic: { number: 5, title: 't', kind: 'issue', state: 'open' }, links: {} },
  });
  await harness.flush();
  const detailCallsBefore = harness.callsOf(view, 'community_detail').length;
  const got = view.zc.deepLink.apply({ issue: 5, requestId: 'ab'.repeat(16) });
  await harness.flush();
  assert.ok(got === 5, '消费返回帖号，实际: ' + got);
  assert.ok(view.state().currentIssue === 5, 'currentIssue 定位到该帖，实际: ' + view.state().currentIssue);
  assert.ok(harness.callsOf(view, 'community_detail').length > detailCallsBefore, '详情打开链被复用（发出 community_detail）');
});

test('T073 页面·P2-9 滚入视口: 定位同时经 ZC.list.revealTo 把目标卡滚入视口（回顶＋scrollIntoView 恰一次）', async () => {
  const items = [1, 2, 3, 4, 5].map((n) => ({ number: n, title: 't' + n, state: 'open', user: 'u', labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, updated_at: '2026-01-02T00:00:00Z' }));
  const view = await harness.boot({
    community_list: { ok: true, page: 1, perPage: 50, hasNext: false, items: items },
    community_detail: { ok: true, topic: { number: 3, title: 't3', kind: 'issue', state: 'open' }, links: {} },
  });
  await harness.flush();
  const container = view.el('zc-list');
  container.scrollTop = 400;
  container.fire('scroll', {});
  const got = view.zc.deepLink.apply({ issue: 3, requestId: 'de'.repeat(16) });
  await harness.flush();
  assert.ok(got === 3, '定位返回帖号');
  assert.equal(container.scrollTop, 0, '定位渲染回顶（P2-9）');
  const card = view.el('zc-card-3');
  assert.ok(card !== null && card.scrolledIntoView >= 1, '目标卡 scrollIntoView 被调（列表侧滚入视口）');
  const stray = view.el('zc-card-1');
  assert.ok(!stray.scrolledIntoView, '非目标卡不滚动');
});

test('T073 页面·幂等: 同 requestId 重复消费零动作；新 requestId 才再次消费；非法目标零动作', async () => {
  const view = await harness.boot({
    community_list: { ok: true, items: [], page: 1, perPage: 50, hasNext: false },
  });
  await harness.flush();
  const dl = view.zc.deepLink;
  assert.ok(dl.apply({ issue: 7, requestId: 'cd'.repeat(16) }) === 7, '首次消费');
  assert.ok(dl.apply({ issue: 7, requestId: 'cd'.repeat(16) }) === 0, '同 requestId 幂等跳过');
  assert.ok(dl.apply({ issue: 8, requestId: 'ef'.repeat(16) }) === 8, '新 requestId 照常消费');
  assert.ok(dl.apply({ issue: 9, requestId: 'not-hex' }) === 0, 'requestId 形状不符不消费');
  assert.ok(view.state().currentIssue === 8, '非法目标不改变定位，实际: ' + view.state().currentIssue);
  assert.ok(dl.parse({ v: 1, issue: 0, requestId: 'ab'.repeat(16) }) === null, 'issue 0 不认');
  assert.ok(dl.parse({ v: 1, issue: 2147483648, requestId: 'ab'.repeat(16) }) === null, '超上限不认');
  assert.ok(dl.parse({ v: 2, issue: 5, requestId: 'ab'.repeat(16) }) === null, '版本不符不认');
  assert.ok(dl.parse(null) === null && dl.parse('junk') === null && dl.parse({}) === null, '坏形状一律 null');
  const wrapped = dl.parse({ structuredContent: { v: 1, issue: 6, requestId: 'ab'.repeat(16) } });
  assert.ok(wrapped && wrapped.issue === 6, 'structuredContent 包裹可解析');
  const texted = dl.parse({ contents: [{ text: JSON.stringify({ v: 1, issue: 6, requestId: 'ab'.repeat(16) }) }] });
  assert.ok(texted && texted.issue === 6, 'contents[0].text 包裹可解析');
});

/* 订阅链路：harness 默认桥无订阅 API，这里按同一装配规则自建带订阅面的桥（分片与启动锚点逐字同 harness）。
 * 桩语义对齐真实宿主桥（packages/desktop aliasRuntime.ts）：subscribeResource(uri) 返回 Promise<void>、
 * 没有退订返回值，退订要另调 unsubscribeResource(uri)；onResourceUpdated(fn) 才返回退订函数。
 * unmount 的断言口径＝「尽力退订」（unsubscribeResource 恰一次、监听摘除）；真实桥上即便页面侧退订缺席，
 * 实例 dispose 时宿主 pluginUiResourceSubscriptions 的 unsubscribeAll 兜底回收，泄漏有界。 */
function loadWithBridge(bridge) {
  const { html } = harness.assemble();
  let script = harness.extractScript(html);
  if (script.split(harness.BOOT_TAIL).length !== 2) throw new Error('boot anchor changed');
  script = script.replace(harness.BOOT_TAIL, '    window.__zc = { ZC: ZC };\n' + harness.BOOT_TAIL);
  const doc = makeDocument();
  const clock = harness.makeClock();
  const listeners = [];
  let subs = 0;
  let unsubs = 0;
  const zcode = Object.assign({
    hostContext: { theme: 'dark', locale: 'zh-CN' },
    callTool(name) {
      const tool = bridge.tools[name];
      const data = typeof tool === 'function' ? tool() : tool;
      return Promise.resolve({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
    },
    readResource() { return Promise.resolve(typeof bridge.resource === 'function' ? bridge.resource() : bridge.resource); },
    subscribeResource() { subs += 1; return Promise.resolve(); },
    unsubscribeResource() { subs -= 1; unsubs += 1; },
    onResourceUpdated(fn) { listeners.push(fn); return function () { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
  }, bridge.over || {});
  const window = { zcode: zcode, listeners: {} };
  const sandbox = {
    window: window, document: doc, navigator: { language: 'zh-CN' },
    console: { log: function () {}, warn: function () {}, error: function () {} },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    Promise, JSON, Error, Object, Array, String,
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'community-view-deeplink-fixture.js' });
  const ZC = window.__zc.ZC;
  return {
    ZC: ZC, listeners: listeners, opts: bridge,
    subs: function () { return subs; },
    unsubs: function () { return unsubs; },
    notify: function (uri) { for (var i = 0; i < listeners.length; i++) listeners[i](uri); },
    state: function () { return JSON.parse(JSON.stringify(ZC.state)); },
    unmountAll: function () {
      var mods = ZC.modules;
      for (var i = mods.length - 1; i >= 0; i -= 1) { var m = mods[i] && mods[i].module; if (m && typeof m.unmount === 'function') m.unmount(); }
    },
  };
}

test('T073 页面·订阅链: 保留投影初值即定位；notify 新目标跟进；同目标幂等；unmount 尽力退订（unsubscribeResource）并停消费', async () => {
  const hex = '11'.repeat(16);
  const page = loadWithBridge({
    tools: { community_list: { ok: true, items: [], page: 1, perPage: 50, hasNext: false } },
    resource: JSON.stringify({ v: 1, issue: 21, requestId: hex, ts: 1 }),
  });
  await harness.flush();
  /* T066 起本 URI 有第二个页面消费者（67-unread 与 51-deep-link 各自订阅与监听，同款纪律）：全页计数为 2。 */
  assert.ok(page.subs() === 2, 'mount 恰订阅两次（deep-link＋unread 各一），实际: ' + page.subs());
  assert.ok(page.listeners.length === 2, '恰登记两个 onResourceUpdated 监听（deep-link＋unread 各一）');
  assert.ok(page.state().currentIssue === 21, '保留投影初值已定位，实际: ' + page.state().currentIssue);
  page.notify('ui://zcode-token-usage-statusbar/community/state');
  await harness.flush();
  assert.ok(page.state().currentIssue === 21, '同 requestId 重读不二次切帖');
  page.opts.resource = JSON.stringify({ v: 1, issue: 22, requestId: '22'.repeat(16), ts: 2 });
  page.notify('other://uri');
  await harness.flush();
  assert.ok(page.state().currentIssue === 21, '无关 uri 通知不触发重读');
  page.notify('ui://zcode-token-usage-statusbar/community/state');
  await harness.flush();
  assert.ok(page.state().currentIssue === 22, '新 requestId 通知后定位新目标');
  page.unmountAll();
  assert.ok(page.ZC.deepLink.state().alive === false && page.subs() === 0 && page.unsubs() === 2 && page.listeners.length === 0,
    'unmount 走 unsubscribeResource 尽力退订（恰一次）并摘监听，实际: ' + JSON.stringify(page.ZC.deepLink.state()) + ' unsubs=' + page.unsubs());
  page.opts.resource = JSON.stringify({ v: 1, issue: 23, requestId: '33'.repeat(16), ts: 3 });
  page.notify('ui://zcode-token-usage-statusbar/community/state');
  await harness.flush();
  assert.ok(page.state().currentIssue === 22, '卸载后的通知与迟到回包不触发切帖');
});

test('T073 页面·无目标与读失败: 投影无 deepLink／读 reject／旧投影形状 → 零动作零报错', async () => {
  const page = loadWithBridge({
    tools: { community_list: { ok: true, items: [], page: 1, perPage: 50, hasNext: false } },
    resource: JSON.stringify({ ts: 1, openViews: 1, community: { sidebarVisible: true, revision: 2 } }),
  });
  await harness.flush();
  assert.ok(page.state().currentIssue === null, '无 deepLink 键（旧扩展投影）零定位，实际: ' + page.state().currentIssue);
  const page2 = loadWithBridge({
    tools: { community_list: { ok: true, items: [], page: 1, perPage: 50, hasNext: false } },
    resource: Promise.reject(new Error('no resource')),
    over: {},
  });
  await harness.flush();
  assert.ok(page2.state().currentIssue === null, '读失败零动作');
  assert.ok(page2.ZC.deepLink.state().alive === true, '读失败不影响存活态');
});

/* ==================== 静态守卫 ==================== */

test('T073 静态守卫: overlay 侧不新增定时器（解析/委托区零定时器，CM 块保持仅既有一次性定时器）、零裸色、外链双校验两处、入口复用宿主 Token 样式类', () => {
  assert.ok(!/setTimeout\(|setInterval\(/.test(NOTES_SRC + DELEG_SRC), '解析与委托区零定时器（T073 新增代码零定时器）');
  assert.ok(!CM_BLOCK.includes('setInterval('), 'CM 块零周期定时器（既有一次性定时器口径不变）');
  assert.ok(!/color\s*:\s*#|background\s*:\s*#/.test(NOTES_SRC + CM_BLOCK + DELEG_SRC), '零裸色（颜色一律走既有类/Token）');
  assert.ok(DELEG_SRC.includes('/^https:\\/\\//.test(topicHref)') && DELEG_SRC.includes('topicHref.length <= 600'),
    '委托分支对 data-href 协议与长度双校验');
  assert.ok(CM_BLOCK.includes('/^https:\\/\\//.test(hint.href)') && CM_BLOCK.includes('hint.href.length <= 600'),
    '提示条原帖按钮对 hint.href 双校验后才外跳');
  assert.ok(NOTES_SRC.includes('class="zu-notes-lnk zu-notes-topic"'), '入口复用 .zu-notes-lnk 既有样式（宿主 Token，零新增 CSS）');
  assert.ok((SHARD09.match(/zu-notes-topic/g) || []).length >= 2, '渲染＋委托接线在位，实际: ' + (SHARD09.match(/zu-notes-topic/g) || []).length);
});

test('T073 静态守卫: 页面分片 51-deep-link 零定时器、零 DOM 事件监听、零裸色；登记恰一处；架构门禁（启动锚点/卸载序/顶层纯度）不受扰动', () => {
  assert.ok(!/setTimeout\(|setInterval\(|addEventListener\(/.test(SHARD_DL), '零定时器零监听，实际命中: ' + (SHARD_DL.match(/setTimeout\(|setInterval\(|addEventListener\(/g) || []));
  assert.ok(!/color\s*:\s*#|background\s*:\s*#/.test(SHARD_DL), '零裸色');
  assert.ok((SHARD_DL.match(/ZC\.register\("deep-link"/g) || []).length === 1, '模块登记恰一处');
  assert.ok(SHARD_DL.includes('ZC.select(target.issue)') && SHARD_DL.includes('cardActivated'), '复用既有详情打开链与折叠窗格钩子');
  assert.ok(SHARD_DL.includes('2147483647'), '帖号域与扩展侧 ISSUE_MAX 同值');
  /* 架构门禁兼容（偏差说明）：页面钉死「启动调用后只剩 IIFE 收尾」（skeleton）与卸载序
   * 「shell → composer → … → layout」（security-regression）——分片号必须 <60（composer 之前登记），
   * 卡面 95 号位与两钉互斥，落位 51（文件头注释有完整论证）。 */
  const parts = harness.listParts();
  assert.ok(parts.includes('51-deep-link.js') && !parts.includes('95-deep-link.js'), '分片落位 51');
  assert.ok(parts.indexOf('51-deep-link.js') < parts.indexOf('60-composer.js') && parts.indexOf('51-deep-link.js') > parts.indexOf('45-modules.js'),
    '登记次序在 composer 之前、模块表之后（卸载序钉住：shell → composer → …）');
  const { html } = harness.assemble();
  assert.ok((html.match(/    zcBoot\(\);\n  \}\)\(\);\n/g) || []).length === 1, '拼接产物里启动锚点仍恰一处');
});
