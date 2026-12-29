'use strict';
/* T015（specs/community.md §2#2/#3、§3.1）：⚙ 设置底栏「反馈问题」右侧追加纯文字按钮「社区讨论 / Community」。
 * 本文件锁 HTML 结构、顺序、样式选择器组与反馈按钮行为源码不变；事件接线（T017）在文件尾段。
 * T016（2026-12-27）：文件尾追加底栏布局锁定段（foot 换行、共享组防压缩、无定宽、双语单行文本节点）。
 * T017（2026-12-27）：文件尾追加点击接线与 done 结构化处理段（openCommunity 顺序、unsupported 提示、
 *   假时钟清理、静态守卫）；手法照 tests/overlay-settings.test.cjs：VM 切片＋桩记录调用序。
 * Source 层直接读分片（不经 overlay.js 产物，测试不依赖本地构建新鲜度；buildPanel 切片含既有守卫）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const { SRC_DIR, ROOT, readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');
const parts = fs.readdirSync(SRC_DIR).filter(name => /^\d\d-.*\.js$/.test(name)).sort();
const source = parts.map(readOverlayPart).join('');
const shard06 = readOverlayPart('06-instance-dom-and-styles.js');
const shard09 = readOverlayPart('09-instance-settings-and-notes.js');
function extract(start, end) {
  const part = parts.find(name => readOverlayPart(name).includes(start));
  assert.ok(part, `未找到源码分片: ${start}`);
  return sliceOverlay(start, end, { file: 'src/overlay/' + part });
}

const FB = 'class="zu-settings-feedback"';
const CM = 'class="zu-settings-community"';
const CM_EL = '<button type="button" class="zu-settings-community">';

function renderPanel(lang) {
  const buildSource = extract('  var ZU_BAR_KEYS =', '  var state = {') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const context = {
    slot: 0,
    panel: { innerHTML: '', querySelector: () => body, querySelectorAll: () => [] },
    state: { lang, show: {}, ctxOv: '' },
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => {}, syncSettingsScroll: () => {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  return context.panel.innerHTML;
}

test('zh footer renders the community button right of feedback with plain copy', () => {
  const html = renderPanel('zh');
  assert.ok(html.includes('class="zu-settings-feedback">反馈问题</button>'), '反馈按钮原文不变（zh）');
  assert.ok(html.includes(CM_EL + '社区讨论</button>'),
    '底栏含 class="zu-settings-community">社区讨论</button>，实际: ' + html.slice(html.indexOf(CM) - 40, html.indexOf(CM) + 40));
});

test('en footer renders the community button with localized copy', () => {
  const html = renderPanel('en');
  assert.ok(html.includes('class="zu-settings-feedback">Report an issue</button>'), '反馈按钮原文不变（en）');
  assert.ok(html.includes(CM_EL + 'Community</button>'), '底栏含 Community 按钮（en）');
});

test('community sits immediately after feedback (adjacent, no button between) and after the foot spacer', () => {
  for (const lang of ['zh', 'en']) {
    const html = renderPanel(lang);
    const iFb = html.indexOf(FB);
    const iCm = html.indexOf(CM);
    assert.ok(iFb >= 0 && iCm > iFb, 'community 在 feedback 之后');
    const iSpacer = html.indexOf('zu-settings-foot-spacer');
    assert.ok(iCm > iSpacer, 'community 在 foot-spacer 之后');
    const fbEnd = html.indexOf('</button>', iFb) + '</button>'.length;
    const cmStart = html.indexOf(CM_EL);
    assert.ok(cmStart >= fbEnd, 'community 元素不早于 feedback 闭合处');
    assert.ok(html.slice(fbEnd, cmStart) === '',
      'community 与 feedback 之间零间隔零其它按钮，实际间隙: ' + JSON.stringify(html.slice(fbEnd, cmStart)));
  }
});

test('footer order stays contact < supporters < feedback < community', () => {
  const html = renderPanel('zh');
  const iContact = html.indexOf('class="zu-settings-contact"');
  const iSup = html.indexOf('zu-settings-supporters');
  const iFb = html.indexOf(FB);
  const iCm = html.indexOf(CM);
  assert.ok(iContact >= 0 && iSup >= 0 && iFb >= 0 && iCm >= 0, '四按钮齐全');
  assert.ok(iContact < iSup, 'contact < supporters');
  assert.ok(iSup < iFb, 'supporters < feedback');
  assert.ok(iFb < iCm, 'feedback < community');
});

test('community button is type=button plain text: no icon, no NEW badge, no data-* attribute', () => {
  const html = renderPanel('zh');
  const a = html.indexOf(CM_EL);
  const b = html.indexOf('</button>', a) + '</button>'.length;
  const el = html.slice(a, b);
  assert.ok(el === CM_EL + '社区讨论</button>', '按钮整体即纯文字元素，实际: ' + JSON.stringify(el));
  assert.ok(!el.includes('<svg'), '按钮内无图标');
  assert.ok(!el.includes('NEW'), '按钮内无 NEW 徽标');
  assert.ok(!el.includes('data-'), '按钮无 data-* 属性');
});

test('exactly one community button across the whole panel and the whole overlay source', () => {
  const html = renderPanel('zh');
  assert.ok((html.match(new RegExp(CM, 'g')) || []).length === 1, '整面板 class="zu-settings-community" 恰 1 次');
  assert.ok((source.match(new RegExp(CM, 'g')) || []).length === 1, '全部分片拼接源里恰 1 次（产物＝分片拼接，守卫等价）');
});

test('community joins the shared footer-button selector group with feedback (same rule, tokens untouched)', () => {
  const i = shard06.indexOf('.zu-settings .zu-settings-feedback,');
  assert.ok(i >= 0, '共享选择器组锚点存在');
  const selGroup = shard06.slice(i, shard06.indexOf('{', i));
  assert.ok(selGroup.includes('.zu-settings .zu-settings-community'), 'community 并入与 feedback 同一选择器组');
  assert.ok(selGroup.includes('.zu-settings .zu-settings-contact'), 'contact 仍在组内');
  assert.ok(selGroup.includes('.zu-settings .zu-settings-relaunch'), 'relaunch 仍在组内');
  assert.ok(selGroup.includes('.zu-settings .zu-settings-supporters'), 'supporters 仍在组内');
  assert.ok((shard06.match(/\.zu-settings-community/g) || []).length === 1, '06 分片里 .zu-settings-community 仅此一处');
  assert.ok(!shard06.includes('.zu-settings-community:hover'), '不新增独立 :hover');
  const head06 = execFileSync('git', ['show', 'HEAD:src/overlay/06-instance-dom-and-styles.js'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  function footRule(src) {
    const start = '.zu-settings .zu-settings-foot{';
    const a = src.indexOf(start);
    assert.ok(a >= 0, 'foot 布局规则锚点');
    const b = src.indexOf('}', a);
    assert.ok(b > a);
    return src.slice(a, b + 1);
  }
  assert.ok(footRule(shard06) === footRule(head06), 'foot 布局规则（flex-wrap/gap）与 HEAD 逐字相同（T016 范围未触碰）');
});

test('feedback click branch in shard 09 is byte-identical to HEAD (openHelpUrl(issuesUrl) untouched)', () => {
  const head09 = execFileSync('git', ['show', 'HEAD:src/overlay/09-instance-settings-and-notes.js'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  function feedbackBranch(src) {
    const start = 'if (e.target.closest && e.target.closest(".zu-settings-feedback")) {';
    const end = 'openHelpUrl(issuesUrl);';
    const a = src.indexOf(start);
    assert.ok(a >= 0, 'feedback 分支起始锚点');
    const b = src.indexOf(end, a);
    assert.ok(b > a, 'feedback 分支 openHelpUrl(issuesUrl) 存在');
    return src.slice(a, b + end.length);
  }
  const cur = feedbackBranch(shard09);
  const head = feedbackBranch(head09);
  assert.ok(cur === head, '反馈分支与 HEAD 逐字相同');
  assert.ok(cur.includes('openHelpUrl(issuesUrl)'), '仍走 openHelpUrl(issuesUrl)，无 requestHostAction');
});

/* ---- T016 追加（specs/community.md §3.1）：底栏布局锁定 ----
 * 现状（T015 落点核对）：foot 容器 06:1689 已有 flex-wrap:wrap;gap:8px 10px；五按钮共享规则
 * 以 flex:0 0 auto 起始（flex 基准＝max-content＋shrink 0 → 窄面板整颗按钮随组换行、文字不内折）；
 * contact 另有独立 white-space:nowrap。以下用例锁住这些防重叠前提，不锁具体像素。 */
function cssRuleOf(shard, anchor) {
  const a = shard.indexOf(anchor);
  assert.ok(a >= 0, 'CSS 规则锚点存在: ' + anchor);
  const b = shard.indexOf('}', a);
  assert.ok(b > a, 'CSS 规则体有闭合: ' + anchor);
  return shard.slice(a, b + 1);
}
const FOOT_ANCHOR = '.zu-settings .zu-settings-foot{flex:0 0 auto;min-height:48px';   // 主规则（1689 行）；@media 359px 压缩规则在前，不能作锚
const SHARED_GROUP_ANCHOR = '.zu-settings .zu-settings-feedback,';

test('T016: foot container rule keeps flex-wrap wrap so the button group wraps on narrow panels', () => {
  const rule = cssRuleOf(shard06, FOOT_ANCHOR);
  assert.ok(rule.includes('flex-wrap:wrap'), 'foot 主规则含 flex-wrap:wrap，实际: ' + rule);
  assert.ok(rule.includes('gap:8px 10px'), 'foot 换行间距 gap:8px 10px 在场');
});

test('T016: community and feedback are styled by the exact same single rule (one selector group, no separate rule)', () => {
  const rule = cssRuleOf(shard06, SHARED_GROUP_ANCHOR);
  const selectors = rule.slice(0, rule.indexOf('{'));
  assert.ok(selectors.includes('.zu-settings .zu-settings-feedback'), '组选择器含 feedback');
  assert.ok(selectors.includes('.zu-settings .zu-settings-community'), '组选择器含 community（同一规则文本同时服务两者）');
  assert.ok(rule.includes('.zu-settings .zu-settings-community{'),
    'community 是组尾选择器、直接开共享规则体（该「{」属共享规则而非独立规则）');
  assert.ok((shard06.match(/\.zu-settings-community\{/g) || []).length === 1,
    '全分片 .zu-settings-community{ 恰 1 次＝无独立 community 规则');
  assert.ok(!shard06.includes('.zu-settings-feedback{'), 'feedback 无独立规则（组中段选择器后随逗号，只能经共享组取样式）');
});

test('T016: shared footer-button rule pins flex:0 0 auto (no text squashing) and contact keeps white-space nowrap', () => {
  const rule = cssRuleOf(shard06, SHARED_GROUP_ANCHOR);
  assert.ok(rule.includes('{flex:0 0 auto;'), '共享规则体以 flex:0 0 auto 起始（flex-shrink:0 防压缩，窄面板换按钮不挤字），实际: ' + rule);
  const contactRule = cssRuleOf(shard06, '.zu-settings .zu-settings-contact{');
  assert.ok(contactRule.includes('white-space:nowrap'), 'contact 独立规则含 white-space:nowrap（既有防折行声明不动），实际: ' + contactRule);
});

test('T016: no footer button rule sets a fixed width or min-width (narrow-panel overflow guard)', () => {
  const re = /\.zu-settings \.zu-settings-(?:relaunch|contact|supporters|feedback|community)(?![\w-])[^{}]*\{[^}]*\}/g;
  const all = shard06.match(re) || [];
  /* ::after 等伪元素规则是 data-tip 气泡自宽（既有气泡设计，非按钮盒），不在此禁令内 */
  const rules = all.filter(function (r) { return !r.slice(0, r.indexOf('{')).includes('::'); });
  assert.ok(rules.length >= 4, '按钮盒规则（剔伪元素后）有命中，实际: ' + rules.length + '/' + all.length);
  for (const cls of ['relaunch', 'contact', 'supporters', 'feedback', 'community']) {
    const hit = rules.some(function (r) { return r.slice(0, r.indexOf('{')).includes('.zu-settings-' + cls); });
    assert.ok(hit, '类 zu-settings-' + cls + ' 至少被一条按钮盒规则覆盖');
  }
  for (const rule of rules) {
    const body = rule.slice(rule.indexOf('{'));
    assert.ok(!body.includes('width:'), '按钮盒规则体不含 width/min-width/max-width 声明，实际规则: ' + rule);
  }
});

test('T016: community and feedback copy render as a single text node in both languages (no internal <br>)', () => {
  for (const lang of ['zh', 'en']) {
    const html = renderPanel(lang);
    for (const pair of [['community', lang === 'en' ? 'Community' : '社区讨论'], ['feedback', lang === 'en' ? 'Report an issue' : '反馈问题']]) {
      const open = '<button type="button" class="zu-settings-' + pair[0] + '">';
      const a = html.indexOf(open);
      assert.ok(a >= 0, lang + ' 渲染含 ' + pair[0] + ' 按钮');
      const close = html.indexOf('</button>', a);
      const el = html.slice(a, close + '</button>'.length);
      assert.ok(el === open + pair[1] + '</button>',
        lang + '/' + pair[0] + ' 按钮是「开标签＋单文本＋闭标签」（无 <br>、无内嵌元素），实际: ' + JSON.stringify(el));
    }
  }
});

/* ---- T017 追加（specs/community.md §3.1、community-bridge-contract.md §3.1/3.4/3.5）：
 * 「社区讨论」点击接线与 done 结构化处理。切片＝09 分片 T017 社区块（communityOpenHint／提示条／
 * zuCommunityOpenResult／openCommunity）＋panel 点击委托段＋openSettings 头部（重开清理钩子）；
 * 桩 closeSettings／requestHostAction／openHelpUrl，共享调用序数组记录先后；定时器用可手拨的
 * 假时钟（无固定 sleep）；done 的多次回执语义（accepted→终态→迟到回执）按契约 §3.4 逐例验证。 ---- */
const SHARD09_FILE = 'src/overlay/09-instance-settings-and-notes.js';
const CM_BLOCK = sliceOverlay('    /* ==================== T017 社区讨论打开入口', '    function cleanupMpModal() {', { file: SHARD09_FILE });
const CM_CLICK = sliceOverlay('    panel.addEventListener("click",', '    gear.addEventListener("click",', { file: SHARD09_FILE });
const CM_OPEN_HEAD = sliceOverlay('    function openSettings(opts) {', '      if (alreadyOpen) {', { file: SHARD09_FILE }) + '\n    }';
const CM_ISSUES = 'https://github.com/ByteRax/zcode-token-usage-statusbar/issues';
const CM_UNSUPPORTED_ZH = '当前宿主或主进程暂不支持在此打开社区，可前往 GitHub 查看。';

function makeT017Clock() {
  const pending = new Map();
  let seq = 0;
  return {
    setTimeout: function (fn) { const h = { id: ++seq }; pending.set(h.id, { fn: fn }); return h; },
    clearTimeout: function (h) { if (h && h.id != null) pending.delete(h.id); },
    fire: function () { const items = Array.from(pending.values()); pending.clear(); for (let i = 0; i < items.length; i++) items[i].fn(); return items.length; },
    size: function () { return pending.size; },
  };
}

function makeT017Dom() {
  const created = [];
  const makeEl = function (tag) {
    const el = {
      tagName: tag, className: '', textContent: '', type: '', style: {}, children: [], listeners: {}, parentNode: null,
      appendChild: function (c) { el.children.push(c); c.parentNode = el; return c; },
      removeChild: function (c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parentNode = null; return c; },
      addEventListener: function (type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
      setAttribute: function () {}, getAttribute: function () { return null; },
    };
    created.push(el);
    return el;
  };
  const body = makeEl('body');
  return { doc: { createElement: makeEl, body: body }, body: body, created: created };
}

function t017Fixture(opts) {
  opts = opts || {};
  const calls = [];
  const clock = makeT017Clock();
  const dom = makeT017Dom();
  let handler = null;
  const context = {
    state: { lang: opts.lang || 'zh' },
    document: dom.doc,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    closeSettings: function (rf) { calls.push(['closeSettings', rf]); },
    requestHostAction: function (feature, action, args, done) { calls.push(['requestHostAction', feature, action, args, done]); return 'cm-req-1'; },
    openHelpUrl: function (url) { calls.push(['openHelpUrl', url]); return true; },
    openContactSupportModal: function () { calls.push(['contact']); },
    openSupportersModal: function () { calls.push(['supporters']); },
    syncSettingsScroll: function () {},
    pluginRequest: function () {},
    panel: {
      addEventListener: function (_, fn) { handler = fn; },
      classList: { remove: function () {}, contains: function () { return false; } },
    },
  };
  context.L = function (zh, en) { return context.state.lang === 'en' ? en : zh; };
  if (opts.drop) for (const key of opts.drop) delete context[key];
  if (opts.inactiveFalse) context.inactive = function () { return false; };
  let script = CM_BLOCK;
  if (!opts.noClick) script += '\n' + CM_CLICK;
  if (opts.openHead) script += '\n' + CM_OPEN_HEAD;
  vm.runInNewContext(script, context);
  return {
    context: context, calls: calls, clock: clock, dom: dom, handler: handler,
    doneOf: function () { const r = calls.find(function (c) { return c[0] === 'requestHostAction'; }); return r ? r[4] : null; },
  };
}

function t017Evt(sel, calls) {
  return {
    target: { closest: function (s) { return s === sel ? {} : null; } },
    preventDefault: function () { calls.push(['preventDefault']); },
  };
}

function t017HintOf(dom) {
  const bar = dom.body.children[0];
  return bar && bar.children[0] ? bar.children[0].textContent : '';
}

function t017ButtonOf(dom) {
  const bar = dom.body.children[0];
  return bar && bar.children[1] ? bar.children[1] : null;
}

test('T017: community click runs preventDefault → closeSettings(false) → exactly one nativeContext open-ext-view request carrying the structured done handler', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-community', f.calls));
  assert.deepEqual(f.calls.map(function (c) { return c[0]; }),
    ['preventDefault', 'closeSettings', 'requestHostAction'], '调用顺序恰为 preventDefault → closeSettings → requestHostAction');
  const cs = f.calls[1];
  assert.ok(cs[1] === false, 'closeSettings 实参恰为 false（不还焦点），实际: ' + JSON.stringify(cs[1]));
  const req = f.calls[2];
  assert.ok(req[1] === 'nativeContext' && req[2] === 'open-ext-view', 'feature/action 字面量恰为 nativeContext/open-ext-view');
  const args = req[3];
  assert.ok(args && typeof args === 'object' && args.viewId === 'community', 'args.viewId 恰为 community');
  assert.ok(Object.keys(args).length === 1, 'args 只含 viewId 一个键');
  assert.ok(typeof req[4] === 'function', '第四参是 done 回调');
  assert.ok(req[4] === f.context.zuCommunityOpenResult, 'done 即结构化处理入口 zuCommunityOpenResult（同一函数对象）');
});

test('T017: community click never opens the issues URL by itself (no requestHostAction call → still zero external opens)', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-community', f.calls));
  assert.ok(f.calls.every(function (c) { return c[0] !== 'openHelpUrl'; }), '点击后 openHelpUrl 未被调用');
  f.doneOf()({ ok: true, phase: 'accepted' });
  f.doneOf()({ ok: true, phase: 'opened' });
  assert.ok(f.calls.every(function (c) { return c[0] !== 'openHelpUrl'; }), '回执 accepted/opened 后仍零外跳');
  assert.ok(f.dom.body.children.length === 0, '成功路径不渲染任何提示节点');
});

test('T021: done({ok:true,phase:"accepted"}) is in-flight only: no success hint, exactly the wait-hint plus 18s-cap one-shot timers (cleared on terminal), no external open (contract §3.1/§3.6)', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-community', f.calls));
  f.doneOf()({ ok: true, phase: 'accepted' });
  assert.ok(f.dom.body.children.length === 0, 'accepted 不显示成功提示（也无等待提示：1.5s 未到）');
  assert.ok(f.clock.size() === 2, 'accepted 后只有等待提示＋18s 上限两只一次性定时器，实际: ' + f.clock.size());
  assert.ok(f.calls.every(function (c) { return c[0] !== 'openHelpUrl'; }), 'accepted 不外跳');
  f.doneOf()({ ok: true, phase: 'opened' });
  assert.ok(f.clock.size() === 0, '终态到达即清两只在途定时器（不残留）');
  assert.ok(f.dom.body.children.length === 0, '终态成功静默收起，无任何提示节点');
});

test('T017: done({ok:true,phase:"opened"}) (and legacy ok:true without phase) stays silent; a late error after the terminal receipt is ignored', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-community', f.calls));
  f.doneOf()({ ok: true, phase: 'opened' });
  assert.ok(f.dom.body.children.length === 0, 'opened 无提示（宿主已聚焦社区页，浮层侧无动作）');
  f.doneOf()({ ok: true });   // 旧主进程单回执终态（无 phase）
  assert.ok(f.dom.body.children.length === 0, '无 phase 的 ok:true 按终态处理，无提示');
  f.doneOf()({ ok: false, error: 'timeout' });   // 终态后的迟到错误（§3.4：只记日志，不驱动 UI）
  assert.ok(f.dom.body.children.length === 0, '终态后迟到回执不再驱动 UI（不误报）');
  assert.ok(f.clock.size() === 0, '全程零定时器');
});

test('T017: done({ok:false,kind:"unsupported"}) shows the explanation bar; the View-on-GitHub button opens the exact issues URL only on pointerdown', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-community', f.calls));
  f.doneOf()({ ok: false, kind: 'unsupported' });
  assert.ok(f.dom.body.children.length === 1, '提示条出现在 body 下，实际节点数: ' + f.dom.body.children.length);
  const bar = f.dom.body.children[0];
  assert.ok(bar.className === 'zu-cmty-hint', '提示条 class 为 zu-cmty-hint，实际: ' + bar.className);
  assert.ok(t017HintOf(f.dom).indexOf('暂不支持在此打开社区') >= 0, '含解释文案，实际: ' + t017HintOf(f.dom));
  const btn = t017ButtonOf(f.dom);
  assert.ok(btn && btn.tagName === 'button' && btn.type === 'button', '含 type="button" 的按钮');
  assert.ok(btn.textContent === '访问原帖', '按钮文案为「访问原帖」，实际: ' + btn.textContent);
  assert.ok(f.calls.every(function (c) { return c[0] !== 'openHelpUrl'; }), '提示出现不等于自动外跳');
  btn.listeners.pointerdown[0]({ stopPropagation: function () {}, preventDefault: function () {} });
  const opens = f.calls.filter(function (c) { return c[0] === 'openHelpUrl'; });
  assert.ok(opens.length === 1 && opens[0][1] === CM_ISSUES, '用户点击（pointerdown）才外跳且 URL 恰为 issues 地址，实际: ' + JSON.stringify(opens));
});

test('T017: legacy main-process rejection strings map to the same unsupported copy (unknown action / invalid viewId / market settings action failed)', () => {
  for (const err of ['unknown action: open-ext-view', 'invalid viewId', 'market settings action failed']) {
    const f = t017Fixture();
    f.handler(t017Evt('.zu-settings-community', f.calls));
    f.doneOf()({ ok: false, error: err });
    assert.ok(t017HintOf(f.dom) === CM_UNSUPPORTED_ZH, err + ' → 与 unsupported 同文案，实际: ' + t017HintOf(f.dom));
    assert.ok(t017ButtonOf(f.dom) && t017ButtonOf(f.dom).textContent === '访问原帖', err + ' 同样带「访问原帖」按钮');
  }
});

test('T017: runtime failure (timeout) shows the retry copy with the error code plus the GitHub button; communityOpenHint is a pure bilingual mapping', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-community', f.calls));
  f.doneOf()({ ok: false, error: 'timeout' });
  assert.ok(t017HintOf(f.dom) === '打开社区未成功（timeout），可重试。', 'timeout 文案带错误码，实际: ' + t017HintOf(f.dom));
  assert.ok(t017ButtonOf(f.dom) && t017ButtonOf(f.dom).textContent === '访问原帖', '失败文案同样带「访问原帖」按钮');
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'host-unavailable' }).text === '打开社区未成功（host-unavailable），可重试。',
    '其它错误码走可重试文案');
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'host-unavailable' }).gated === false, '非 unsupported 家族 gated=false');
  f.context.state.lang = 'en';
  assert.ok(f.context.communityOpenHint({ ok: false, error: 'timeout' }).text === "Couldn't open the community (timeout); try again.", '英文可重试文案');
  assert.ok(f.context.communityOpenHint({ ok: false, kind: 'unsupported' }).text.indexOf('view it on GitHub') >= 0, '英文 unsupported 文案');
  assert.ok(f.context.communityOpenHint({ ok: true, phase: 'accepted' }) === null, '成功回执不产生提示');
  assert.ok(f.context.communityOpenHint(null) === null, '空回执不产生提示');
});

test('T017: missing requestHostAction bridge degrades to unsupported without throwing (typeof guard)', () => {
  const f = t017Fixture({ drop: ['requestHostAction'] });
  f.handler(t017Evt('.zu-settings-community', f.calls));
  assert.deepEqual(f.calls.map(function (c) { return c[0]; }), ['preventDefault', 'closeSettings'], '桥缺席只关面板、不发请求且不抛');
  assert.ok(t017HintOf(f.dom) === CM_UNSUPPORTED_ZH, '按 unsupported 处理给解释文案');
  assert.ok(t017ButtonOf(f.dom) && t017ButtonOf(f.dom).textContent === '访问原帖', '桥缺席同样给「访问原帖」选项');
});

test('T017: feedback branch is unchanged (issues URL via openHelpUrl only) and community click never touches contact/supporters/feedback paths', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-feedback', f.calls));
  assert.deepEqual(f.calls, [['openHelpUrl', CM_ISSUES]], 'feedback 仍只触发 openHelpUrl(issuesUrl)（既有路径）');
  f.handler(t017Evt('.zu-settings-community', f.calls));
  const kinds = f.calls.map(function (c) { return c[0]; });
  assert.ok(kinds.indexOf('contact') < 0 && kinds.indexOf('supporters') < 0, 'community 点击不触发 contact/supporters');
  assert.ok(f.calls.filter(function (c) { return c[0] === 'openHelpUrl'; }).length === 1, 'community 点击不复用反馈外跳');
  assert.ok(f.calls.filter(function (c) { return c[0] === 'requestHostAction'; }).length === 1, 'community 点击恰好一次统一请求');
});

test('T017: zero-touch on chats: exactly one closeSettings per click, and no composer/draft/sessions references in the branch or the entry', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-community', f.calls));
  assert.ok(f.calls.filter(function (c) { return c[0] === 'closeSettings'; }).length === 1, 'closeSettings 只被调用一次');
  const branchStart = CM_CLICK.indexOf('closest(".zu-settings-community")');
  const branchEnd = CM_CLICK.indexOf('return;', branchStart) + 'return;'.length;
  const branchSrc = CM_CLICK.slice(branchStart, branchEnd);
  assert.ok(branchSrc.indexOf('e.preventDefault()') >= 0 && branchSrc.indexOf('openCommunity(e)') >= 0, '分支内 preventDefault＋openCommunity(e)');
  const forbidden = /composer|draft|sessions|openSession/i;
  assert.ok(!forbidden.test(branchSrc), 'community 分支无 composer/draft/sessions/openSession 引用');
  assert.ok(!forbidden.test(CM_BLOCK), 'openCommunity 社区块无 composer/draft/sessions/openSession 引用');
});

test('T017: hint auto-hide timer is fake-clock tracked; re-issuing a request clears the previous timer and node', () => {
  const f = t017Fixture();
  f.handler(t017Evt('.zu-settings-community', f.calls));
  f.doneOf()({ ok: false, kind: 'unsupported' });
  const first = f.dom.body.children[0];
  assert.ok(f.clock.size() === 1, '提示条挂了恰好一个自动隐藏定时器');
  f.clock.fire();
  assert.ok(first.parentNode === null && f.dom.body.children.length === 0, '定时器到点提示条移除');
  assert.ok(f.clock.size() === 0, '到点后无残留定时器');
  f.handler(t017Evt('.zu-settings-community', f.calls));
  f.doneOf()({ ok: false, error: 'timeout' });
  const second = f.dom.body.children[0];
  assert.ok(second && second !== first, '新请求渲染新提示条');
  assert.ok(f.clock.size() === 1, '重发后仍只有一个在途定时器（旧的被清理）');
  f.context.zuCommunityHintDispose();
  assert.ok(second.parentNode === null && f.clock.size() === 0, '手动 dispose 清节点并清定时器');
});

test('T017: reopening the settings panel clears a stale hint (openSettings hook, fake clock)', () => {
  const f = t017Fixture({ openHead: true, inactiveFalse: true });
  f.context.zuCommunityOpenResult({ ok: false, kind: 'unsupported' });
  assert.ok(f.dom.body.children.length === 1 && f.clock.size() === 1, '提示与定时器在场');
  f.context.openSettings({});
  assert.ok(f.dom.body.children.length === 0, '重开面板即收走上一条提示');
  assert.ok(f.clock.size() === 0, '重开面板清掉自动隐藏定时器');
});

test('T017: static guards: openCommunity lives in shard 09 after the feedback branch with preventDefault; exact requestHostAction literals; textContent-only hint', () => {
  /* T073 等强适配：入参 event → opts（{issue:n} 更新日志话题入口与事件/无参调用共用同一函数对象）；
   * requestHostAction 字面升级为 issue 三元负载——不带 issue 的形状 { viewId: "community" } 仍在同一字面里逐字保留。 */
  assert.ok((source.match(/function openCommunity\(opts\)/g) || []).length === 1, 'openCommunity(opts) 全源恰一处（09 分片）');
  assert.ok(shard09.indexOf('function openCommunity(opts)') >= 0, 'openCommunity 定义在 09 分片');
  const iFb = CM_CLICK.indexOf('closest(".zu-settings-feedback")');
  const iCm = CM_CLICK.indexOf('closest(".zu-settings-community")');
  assert.ok(iFb >= 0 && iCm > iFb, 'community 分支插在 feedback 分支之后');
  const fbClose = CM_CLICK.indexOf('openHelpUrl(issuesUrl);');
  assert.ok(fbClose > iFb && iCm > fbClose, 'community 分支紧跟 feedback 分支收尾之后');
  assert.ok(CM_CLICK.slice(fbClose + 'openHelpUrl(issuesUrl);'.length, iCm).indexOf('zu-settings-feedback') < 0,
    'feedback 与 community 之间不夹杂其它 feedback 分支逻辑');
  assert.ok(CM_BLOCK.includes('requestHostAction("nativeContext", "open-ext-view", issue ? { viewId: "community", issue: issue } : { viewId: "community" }, zuCommunityOpenResult)'),
    'requestHostAction 三个字面参数恰为 nativeContext/open-ext-view/community（issue 三元负载，无 issue 形状逐字不变）');
  assert.ok(CM_BLOCK.includes('closeSettings(false);'), '入口先 closeSettings(false)');
  assert.ok(CM_BLOCK.includes('var ZU_CMTY_ISSUES_URL = "' + CM_ISSUES + '";'), '外跳 URL 常量恰为 issues 地址');
  assert.ok(CM_BLOCK.includes('addEventListener("pointerdown"') && CM_BLOCK.includes('addEventListener("keydown"'),
    '提示条按钮 pointerdown 即响应＋键盘等价路径（tests.md §6）');
  assert.ok(!CM_BLOCK.includes('innerHTML'), '提示条构建零 innerHTML（textContent only）');
  assert.ok(CM_BLOCK.includes('unref()'), '自动隐藏定时器 unref');
  const openSettingsSrc = sliceOverlay('    function openSettings(opts) {', '      var alreadyOpen = panel.classList.contains("open");', { file: SHARD09_FILE, includeEnd: true });
  assert.ok(openSettingsSrc.includes('if (typeof zuCommunityHintDispose === "function") zuCommunityHintDispose();'),
    'openSettings 头部有重开清理钩子（typeof 守卫）');
});
