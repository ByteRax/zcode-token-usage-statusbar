'use strict';
/* tests/extension-view-assets.test.cjs —— 会话资源中心视图页的离线回归（核心部分）。
 * 被测对象：plugins/zcode-token-usage-statusbar/extension-view-assets.js 的 <script> 段（由 src/assets-view/ 拼接而来）。
 * 夹具：tests/helpers/assets-view-harness.cjs（vm + DOM 桩 + 假时钟 + 假的 window.zcode）。
 * 覆盖：静态守卫（禁用接口、顶层只有声明、文案表中英对齐）、骨架与启动、宿主上下文、遮罩与授权、
 * 状态机与数据流（取消、代际、通知合并、扫描、分页、失败与超时）、筛选映射、换绑零残留、关闭清理。
 * 条目区三布局、缩略图、详情与预览的细则在 tests/extension-view-assets-items.test.cjs 与
 * tests/extension-view-assets-preview.test.cjs。合成数据、限时用例与取数小工具都在夹具里共享。
 * 断言写法遵守仓库约定：不对 DOM 查询结果做 deepEqual、不固定 sleep 后断言。 */

const assert = require('node:assert/strict');
const vm = require('node:vm');

const H = require('./helpers/assets-view-harness.cjs');
const { test, flush, plain, pageSource, extractScript, STATE_URI, T0, PNG_1X1, snap, asset, assets, page, NO_SESSIONS, readyTools, boot, callsOf, lastCall, overlayActions, setViewport } = H;

const SCRIPT = extractScript(pageSource());
function denyAll() {
  const denied = () => ({ error: { code: 'denied' } });
  return { assets_snapshot: denied, assets_list: denied, assets_sessions: denied, assets_targets: denied };
}
function cardOf(view, id) {
  return view.doc.querySelectorAll('[data-sa-id="' + id + '"]')[0] || null;
}
/* 剥掉注释（保留换行），供静态守卫用；字符串与正则字面量原样保留 */
function stripComments(src) {
  const out = [];
  let i = 0;
  let prev = '';   // 上一个有意义的字符：区分正则字面量的起点与除号
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
    } else if (c === '/' && d === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out.push('\n');
        i += 1;
      }
      i += 2;
      out.push(' ');
    } else if (c === '\'' || c === '"' || c === '`') {
      const quote = c;
      out.push(c);
      i += 1;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') { out.push(src[i], src[i + 1]); i += 2; continue; }
        out.push(src[i]);
        i += 1;
      }
      out.push(quote);
      i += 1;
      prev = quote;
    } else if (c === '/' && '=([{,;:!?&|~^%<>*-+'.includes(prev)) {
      out.push(c);
      i += 1;
      let inClass = false;
      while (i < src.length && (inClass || src[i] !== '/')) {
        if (src[i] === '\\') { out.push(src[i], src[i + 1]); i += 2; continue; }
        if (src[i] === '[') inClass = true;
        if (src[i] === ']') inClass = false;
        out.push(src[i]);
        i += 1;
      }
      out.push('/');
      i += 1;
      prev = 'x';
    } else {
      out.push(c);
      i += 1;
      if (!/\s/.test(c)) prev = c;
    }
  }
  return out.join('');
}
const CODE = stripComments(SCRIPT);

/* ======================================================================
 * 静态守卫
 * ====================================================================== */
test('脚本段可解析、只有一个启动入口，启动调用是最后一条语句', () => {
  assert.doesNotThrow(() => new vm.Script(SCRIPT, { filename: 'extension-view-assets.js' }));
  const starts = CODE.split('saBoot.start();').length - 1;
  assert.ok(starts === 1, 'saBoot.start() 恰好一处，实际 ' + starts);
  const tail = CODE.slice(CODE.indexOf('saBoot.start();'));
  assert.ok(/^saBoot\.start\(\);\n\s*\}\)\(\);\n$/.test(tail), '启动调用之后只剩 IIFE 收尾');
});

test('禁用的接口一个都不出现：不解析 HTML、不执行字符串、不联网、不落盘、不嵌页', () => {
  // 节点只经 saUtil.el / saSkeleton 建与挂：三种 insertAdjacent* 都不出现（后两种虽不解析 HTML，但绕开了唯一的建节点入口）；
  // 图片只设 src：srcset 是第二个地址来源，一并禁掉
  const forbidden = [
    [/\binnerHTML\b/, 'innerHTML'], [/\bouterHTML\b/, 'outerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/insertAdjacentElement/, 'insertAdjacentElement'], [/insertAdjacentText/, 'insertAdjacentText'], [/\bsrcset\b/, 'srcset'],
    [/createContextualFragment/, 'createContextualFragment'], [/\bDOMParser\b/, 'DOMParser'], [/document\.write\b/, 'document.write'],
    [/\bsrcdoc\b/, 'srcdoc'], [/\beval\s*\(/, 'eval'], [/new\s+Function\b/, 'new Function'],
    [/set(?:Timeout|Interval|Immediate)\s*\(\s*["'`]/, '字符串形式的定时器'],
    [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'],
    [/createElement(?:NS)?\s*\(\s*(?:SA_SVG_NS\s*,\s*)?["'](iframe|object|embed|base|link|meta|script|style|form|frame|frameset|portal|math)["']/i, '可加载外部内容的元素'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bEventSource\b/, 'EventSource'], [/sendBeacon/, 'sendBeacon'], [/\bimportScripts\b/, 'importScripts'],
    [/\bpostMessage\b/, 'postMessage'], [/\bwindow\.open\b/, 'window.open'], [/\blocation\.(?:href|assign|replace)\b/, 'location'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie|caches)\b/, '浏览器存储'],
    [/javascript:/i, 'javascript: 伪协议'], [/<svg/i, '<svg 文本'],
  ];
  const hits = forbidden.filter(([re]) => re.test(CODE)).map(([, name]) => name);
  assert.deepEqual(hits, [], '出现禁用接口：' + hits.join('、'));
  const urls = CODE.match(/https?:\/\/[^\s"'`)]+/g) || [];
  assert.deepEqual(urls, ['http://www.w3.org/2000/svg'], '唯一允许的网址是 SVG 命名空间常量');
});

test('分片顶层只有声明，初始化表达式只能是字面量', () => {
  // 唯一的例外是启动调用本身（上一条用例钉了它恰好一处、且在最后）
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\);|"use strict";|saBoot\.start\(\);)/;
  const offenders = [];
  CODE.split('\n').forEach((line, index) => {
    if (!/^ {4}\S/.test(line)) return;
    if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
  });
  assert.deepEqual(offenders, []);
  // 字面量里也不许夹带立即执行：初始化阶段不能跑代码（最外层包住全部脚本的 IIFE 收尾不算）
  const body = CODE.replace(/\n {2}\}\)\(\);\s*$/, '\n');
  assert.ok(body.length < CODE.length, '找到最外层 IIFE 的收尾');
  assert.ok(!/\)\s*\(\s*\)\s*[;,}]/.test(body), '分片里不出现立即执行的函数调用');
});

test('文案表：中英键集一致、占位符一致、代码里引用的键都存在', () => {
  const load = (name) => {
    const m = SCRIPT.match(new RegExp('var ' + name + ' = (\\{\\n[\\s\\S]*?\\n    \\});\\n'));
    assert.ok(m, '找到文案表 ' + name);
    return vm.runInNewContext('(' + m[1] + ')');
  };
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  const all = new Set();
  ['SA_I18N_CORE', 'SA_I18N_ITEMS', 'SA_I18N_PREVIEW'].forEach((name) => {
    const table = load(name);
    const zh = Object.keys(table.zh).sort();
    const en = Object.keys(table.en).sort();
    assert.deepEqual(zh, en, name + ' 的中英键集不同');
    zh.forEach((key) => {
      assert.ok(!all.has(key), '键重复：' + key);
      all.add(key);
      assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), name + ' ' + key + ' 的占位符中英不一致');
    });
  });
  const used = new Set();
  const re = /(?:saI18n\.t|\bt)\(\s*"([a-z][a-zA-Z]*(?:\.[A-Za-z]+)+)"\s*[,)]/g;
  let m;
  while ((m = re.exec(CODE))) used.add(m[1]);
  const missing = [...used].filter((key) => !all.has(key)).sort();
  assert.ok(used.size > 100, '实际收集到的键数量合理');
  assert.deepEqual(missing, [], '代码引用了不存在的文案键：' + missing.join('、'));
});

test('行为钩子只有 data-sa-* 一族，图标全部由脚本生成', () => {
  const hooks = new Set();
  const re = /["'](data-[a-z]+-)[a-z-]*(?:["']|$)/g;
  let m;
  while ((m = re.exec(CODE))) hooks.add(m[1]);
  assert.deepEqual([...hooks], ['data-sa-']);
  assert.ok(!/document\.createElement\s*\(\s*["']svg["']/i.test(CODE), 'SVG 元素必须经 createElementNS 生成');
});

/* ======================================================================
 * 骨架、启动与宿主上下文
 * ====================================================================== */
test('启动后骨架齐全、只发一次快照与首页，页面落在就绪态', async () => {
  const view = await boot(readyTools());
  const ids = ['sa-app', 'sa-title', 'sa-sub', 'sa-scope-btn', 'sa-refresh-btn', 'sa-help-btn', 'sa-scope-kind', 'sa-scope-name',
    'sa-scope-hint', 'sa-kpis', 'sa-tabs', 'sa-search', 'sa-filter-toggle', 'sa-filter-count', 'sa-layout-seg', 'sa-filter-row',
    'sa-f-session', 'sa-f-source', 'sa-f-time', 'sa-f-status', 'sa-f-archived', 'sa-f-sort', 'sa-f-agent', 'sa-f-refs',
    'sa-result', 'sa-clear', 'sa-banner', 'sa-banner-text', 'sa-banner-retry', 'sa-main', 'sa-scroll', 'sa-canvas', 'sa-overlay',
    'sa-detail', 'sa-detail-title', 'sa-detail-close', 'sa-detail-body', 'sa-foot-left', 'sa-foot-right', 'sa-mask', 'sa-mask-title',
    'sa-mask-text', 'sa-mask-actions', 'sa-drawer-mask', 'sa-help', 'sa-help-title', 'sa-help-lines', 'sa-help-close', 'sa-picker',
    'sa-picker-back', 'sa-picker-title', 'sa-picker-sub', 'sa-picker-close', 'sa-picker-query', 'sa-picker-list', 'sa-picker-error',
    'sa-picker-grant', 'sa-picker-more', 'sa-lightbox', 'sa-lb-dialog', 'sa-lb-name', 'sa-lb-sub', 'sa-lb-close', 'sa-lb-body',
    'sa-lb-prev', 'sa-lb-next', 'sa-lb-zoom-out', 'sa-lb-zoom', 'sa-lb-zoom-in', 'sa-lb-fit', 'sa-lb-copy', 'sa-toast'];
  ids.forEach((id) => assert.ok(view.el(id), '骨架缺 #' + id));
  ids.forEach((id) => assert.ok(view.doc.querySelectorAll('[id="' + id + '"]').length === 1, '#' + id + ' 只能有一个'));
  const app = view.el('sa-app');
  assert.ok(app.parentNode === view.doc.body, '应用根直接挂在 body 下');
  assert.ok(view.doc.body.children.length === 5, 'body 下只有应用根与帮助、选择器、预览、提示四个浮层');
  assert.deepEqual(callsOf(view, 'assets_snapshot').map((call) => call.input), [{}]);
  assert.ok(callsOf(view, 'assets_list').length === 1, '启动只取一页');
  assert.ok(callsOf(view, 'assets_list')[0].input.generation === 7, '取数请求带当前代际');
  assert.equal(callsOf(view, 'assets_list')[0].input.limit, 60);
  assert.ok(!('filter' in callsOf(view, 'assets_list')[0].input), '没有筛选时不传 filter');
  assert.deepEqual(view.subs.resourceSubs, [STATE_URI], '只订阅状态通知');
  assert.equal(view.state().phase, 'ready');
  assert.equal(view.state().items.length, 3);
  assert.equal(app.getAttribute('data-sa-phase'), 'ready');
  assert.equal(app.getAttribute('data-sa-layout'), 'grid');
  assert.equal(app.getAttribute('data-sa-detail'), 'none');
  assert.equal(app.hasAttribute('data-sa-masked'), false);
  assert.equal(view.el('sa-scope-name').textContent, 'demo-project');
  assert.ok(view.el('sa-result').textContent.indexOf('3 / 3') >= 0, '视图栏给出显示数与总数');
  assert.ok(view.el('sa-foot-left').textContent.indexOf('本地资源索引') === 0);
  assert.equal(view.el('sa-detail').hidden, true);
  assert.equal(view.el('sa-mask').hidden, true);
  assert.ok(view.qa('[data-sa-id]').length === 3, '三条资源各有一个条目');
});

test('没有宿主桥（或桥不能调工具）时按不支持显示，不发起任何调用', async () => {
  const bare = await boot(readyTools(), { bridge: false });
  assert.equal(bare.calls.length, 0);
  assert.equal(bare.state().phase, 'unsupported-version');
  assert.equal(bare.el('sa-app').getAttribute('data-sa-masked'), '1');
  assert.equal(bare.el('sa-mask-title').textContent, '当前宿主版本不支持资源中心');
  assert.ok(bare.clock.pending() === 0, '没有留下定时器');
});

test('宿主下发的主题、语言与样式变量落到根元素；不合形状的变量被忽略', async () => {
  const variables = { '--font-text-sm-size': '13px', '--font-sans': 'Demo Sans', 'bad-key': '1px', '--too-long': 'y'.repeat(1025) };
  const extra = {};
  for (let i = 0; i < 210; i += 1) extra['--gen-' + i] = i + 'px';
  const view = await boot(readyTools(), { theme: 'light', locale: 'en-US', styles: Object.assign({}, variables, extra) });
  const html = view.doc.documentElement;
  assert.equal(html.getAttribute('data-theme'), 'light');
  assert.equal(html.getAttribute('lang'), 'en');
  assert.equal(view.doc.title, 'Session Assets');
  assert.equal(html.style.getPropertyValue('--font-text-sm-size'), '13px');
  assert.equal(html.style.getPropertyValue('--font-sans'), 'Demo Sans');
  assert.equal(html.style.getPropertyValue('--bad-key'), '', '不是 -- 开头的键不写');
  assert.equal(html.style.getPropertyValue('--too-long'), '', '过长的值不写');
  const written = Object.keys(html.style).filter((name) => name.indexOf('$--') === 0);
  assert.ok(written.length <= 200, '至多写 200 个变量，实际 ' + written.length);
  assert.equal(view.state().locale, 'en');
  assert.equal(view.state().theme, 'light');
});

test('宿主上下文变化即时生效：主题、语言、文案全部跟着换', async () => {
  const view = await boot(readyTools());
  assert.equal(view.el('sa-title').textContent, '会话资源中心');
  view.setContext({ theme: 'light', locale: 'en-US' });
  assert.equal(view.doc.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(view.doc.documentElement.getAttribute('lang'), 'en');
  assert.equal(view.doc.title, 'Session Assets');
  assert.equal(view.el('sa-title').textContent, 'Session Assets');
  // 中英键集对齐的真检验：四种遮罩态各走一遍，标题都不能是裸键名
  ['unbound', 'permission-denied', 'unsupported-version', 'remote-unavailable'].forEach((status) => {
    view.tool('assets_snapshot', () => (status === 'unbound'
      ? snap({ status, scope: { kind: '', label: '', sessions: 0, membersComplete: true }, generation: 0 })
      : snap({ status })));
    view.notify();
    view.advance(500);
  });
  await flush();
  assert.equal(view.state().phase, 'remote-unavailable');
  assert.equal(view.el('sa-mask-title').textContent, "Assets of remote sessions aren't supported yet");
  assert.equal(view.el('sa-mask-text').textContent, 'Choose a local project or session instead.');
  assert.ok(view.doc.body.textContent.indexOf('core.') < 0, '界面上没有漏出裸键名');
});

test('宽度分档写在应用根与根元素上：320/450 窄、760 中、1280 宽', async () => {
  const view = await boot(readyTools());
  const expect = [[320, 'narrow'], [450, 'narrow'], [599, 'narrow'], [600, 'mid'], [760, 'mid'], [999, 'mid'], [1000, 'wide'], [1280, 'wide']];
  for (const [width, name] of expect) {
    setViewport(view, width);
    assert.equal(view.el('sa-app').getAttribute('data-sa-width'), name, String(width));
    assert.equal(view.doc.documentElement.getAttribute('data-sa-width'), name, String(width));
  }
});

/* ======================================================================
 * 遮罩与授权
 * ====================================================================== */
test('未绑定：显示遮罩、不取列表；右键入口是否可用决定提不提示', async () => {
  const unbound = (contextMenu) => snap({ status: 'unbound', scope: { kind: '', label: '', sessions: 0, membersComplete: true }, generation: 0, entry: { contextMenu } });
  const withMenu = await boot({ assets_snapshot: () => unbound(true), assets_list: () => page(assets(3)) });
  assert.equal(withMenu.state().phase, 'unbound');
  assert.equal(withMenu.el('sa-app').getAttribute('data-sa-masked'), '1');
  assert.equal(withMenu.el('sa-mask').hidden, false);
  assert.equal(withMenu.el('sa-mask-title').textContent, '选择要查看的范围');
  assert.equal(withMenu.el('sa-mask-text').children.length, 2, '正文 + 右键菜单提示');
  assert.equal(callsOf(withMenu, 'assets_list').length, 0, '未绑定时不去取列表');
  assert.deepEqual(withMenu.state().items, []);
  const without = await boot({ assets_snapshot: () => unbound(false), assets_list: () => page(assets(3)) });
  assert.equal(without.el('sa-mask-text').children.length, 1, '零补丁模式不提示右键菜单');
});

test('无权限 / 不支持 / 远程：标题正确，动作按钮按状态与宿主能力出现', async () => {
  const cases = [
    ['permission-denied', ['grant', 'scope-pick']],
    ['remote-unavailable', ['scope-pick']],
    ['unsupported-version', ['scope-pick']],
  ];
  for (const [status, actions] of cases) {
    const view = await boot({ assets_snapshot: () => snap({ status }), assets_list: () => page(assets(3)) });
    assert.equal(view.state().phase, status, status);
    const buttons = view.el('sa-mask-actions').children.map((node) => node.getAttribute('data-sa-action'));
    assert.deepEqual(buttons, actions, status + ' 的遮罩动作');
    assert.ok(view.el('sa-mask-title').textContent.length > 0);
    assert.equal(callsOf(view, 'assets_list').length, 0, status + ' 不取列表');
    assert.equal(view.el('sa-refresh-btn').hidden, true, status + ' 时刷新没有意义，收起');
  }
  const noManual = await boot({ assets_snapshot: () => snap({ status: 'permission-denied', capabilities: { actions: false, preview: false, manualScope: false } }), assets_list: () => page(assets(3)) });
  assert.deepEqual(noManual.el('sa-mask-actions').children.map((node) => node.getAttribute('data-sa-action')), ['grant'], '宿主不支持手动选择时不给「切换范围」');
});

test('去授权：被拒只提示、不重取；同意后重取并恢复数据', async () => {
  let granted = false;
  const tools = denyAll();
  tools.assets_request_grant = () => ({ granted });
  tools.assets_snapshot = () => (granted ? snap() : snap({ status: 'permission-denied' }));
  tools.assets_list = () => (granted ? page(assets(3)) : { error: { code: 'denied' } });
  const view = await boot(tools);
  assert.equal(view.state().phase, 'permission-denied');
  view.click('#sa-mask-actions [data-sa-action="grant"]');
  await flush();
  assert.equal(view.state().phase, 'permission-denied', '被拒后仍停在遮罩');
  assert.equal(callsOf(view, 'assets_snapshot').length, 1, '被拒不重取');
  assert.equal(view.el('sa-toast').hidden, false);
  assert.ok(view.el('sa-toast').textContent.length > 0);
  granted = true;
  view.click('#sa-mask-actions [data-sa-action="grant"]');
  await flush();
  assert.equal(callsOf(view, 'assets_request_grant').length, 2);
  assert.equal(callsOf(view, 'assets_snapshot').length, 2, '同意后重取');
  assert.equal(view.state().phase, 'ready');
  assert.equal(view.state().items.length, 3);
  assert.equal(view.el('sa-mask').hidden, true);
});

test('授权只由用户的显式点击触发：启动、通知、重试都不申请', async () => {
  const view = await boot(denyAll());
  view.notify();
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(callsOf(view, 'assets_request_grant').length, 0);
});

/* ======================================================================
 * 状态机与数据流
 * ====================================================================== */
test('空范围与筛选无匹配是两种空态，动作不同', async () => {
  const view = await boot(readyTools([]));
  assert.equal(view.state().phase, 'empty');
  assert.equal(view.el('sa-overlay').hidden, false);
  assert.deepEqual(overlayActions(view), ['scope-pick'], '空范围只给切换范围');
  view.click('[data-sa-type="image"]');
  await flush();
  assert.equal(view.state().phase, 'filtered-empty');
  assert.deepEqual(overlayActions(view), ['clear-filters', 'scope-pick'], '筛选无匹配先给清除筛选');
  assert.equal(view.el('sa-clear').hidden, false, '视图栏的清除按钮出现');
  view.click('#sa-overlay [data-sa-action="clear-filters"]');
  await flush();
  assert.equal(view.state().phase, 'empty');
  assert.ok(!('filter' in lastCall(view, 'assets_list').input), '清除后不带 filter');
});

test('扫描中：显示已发现的内容与横幅；完成通知让首页静默重取并保留选中', async () => {
  let done = false;
  const tools = {
    assets_snapshot: () => snap(done ? {} : { progress: { state: 'scanning', doneSessions: 2, totalSessions: 6, discoveredAssets: 3 } }),
    assets_list: () => page(assets(done ? 5 : 3), null, { complete: done }),
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools);
  assert.equal(view.state().phase, 'partial', '有内容但未扫完');
  assert.equal(view.el('sa-banner').hidden, false);
  assert.ok(view.el('sa-banner-text').textContent.indexOf('3') >= 0, '横幅给出已发现数量');
  assert.ok(view.el('sa-foot-left').textContent.indexOf('仍在扫描') >= 0);
  assert.equal(view.qa('[data-sa-kpi="all"] .sa-kpi-num')[0].textContent, '3');
  view.click('[data-sa-id="a1"]');
  await flush();
  assert.equal(view.state().selectedId, 'a1');
  done = true;
  const before = callsOf(view, 'assets_list').length;
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().items.length, 5, '扫描完成后拿到完整首页');
  assert.equal(callsOf(view, 'assets_list').length, before + 1, '只重取一次首页');
  assert.equal(view.state().selectedId, 'a1', '选中项仍在结果里就保留');
  assert.equal(view.state().phase, 'ready');
  assert.equal(view.el('sa-banner').hidden, true);
  assert.equal(view.state().listLoaded, true);
});

test('还在扫描且一页已到头时，页面自己再取一次快照把状态对齐', async () => {
  let snapshots = 0;
  const tools = {
    assets_snapshot: () => {
      snapshots += 1;
      return snap({ progress: snapshots >= 2
        ? { state: 'complete', doneSessions: 6, totalSessions: 6, discoveredAssets: 3 }
        : { state: 'scanning', doneSessions: 1, totalSessions: 6, discoveredAssets: 3 } });
    },
    assets_list: () => page(assets(3)),
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools);
  assert.ok(snapshots >= 2, '列表说完成后页面补取了一次快照');
  assert.equal(view.state().phase, 'ready');
});

test('通知在合并窗口内只触发一次重取；无关地址的通知不触发', async () => {
  const view = await boot(readyTools());
  const before = callsOf(view, 'assets_snapshot').length;
  view.notify('ui://zusage/other/thing');
  view.notify('ui://zusage/other/thing');
  view.advance(600);
  await flush();
  assert.equal(callsOf(view, 'assets_snapshot').length, before, '别的资源地址与页面无关');
  view.notify();
  view.notify(STATE_URI);
  view.notify();
  assert.equal(callsOf(view, 'assets_snapshot').length, before, '合并窗口内先不发');
  view.advance(500);
  await flush();
  assert.equal(callsOf(view, 'assets_snapshot').length, before + 1, '三次通知合并成一次');
  assert.equal(callsOf(view, 'assets_list').length, 1, '代际没变、不是刚扫完：不重取列表');
});

test('别处换了范围（代际前进）：整页清空重来，旧条目与选中不残留', async () => {
  let generation = 7;
  const tools = {
    assets_snapshot: () => snap({ generation, scope: { kind: 'session', label: 'Other Session', sessions: 1, membersComplete: true } }),
    assets_list: () => page(generation === 7 ? assets(3) : [asset(90), asset(91)], null, { generation }),
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools);
  view.click('[data-sa-id="a2"]');
  await flush();
  assert.equal(view.state().selectedId, 'a2');
  generation = 8;
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().generation, 8);
  assert.equal(view.state().scope.kind, 'session');
  assert.deepEqual(view.state().items.map((item) => item.assetId), ['a90', 'a91']);
  assert.equal(view.state().selectedId, '', '旧选中不带到新范围');
  assert.equal(view.qa('[data-sa-id="a2"]').length, 0, '旧条目元素已卸载');
  assert.equal(callsOf(view, 'assets_snapshot').length, 3, '通知对一次快照，发现代际变了再整页重取一次');
  assert.equal(view.el('sa-scope-name').textContent, 'Other Session');
});

test('回包的代际与页面不一致时不渲染，转去对快照', async () => {
  let stale = false;
  const tools = readyTools();
  tools.assets_list = () => page(assets(stale ? 9 : 3), null, { generation: stale ? 6 : 7 });
  const view = await boot(tools);
  assert.equal(view.state().items.length, 3);
  stale = true;
  view.click('[data-sa-type="document"]');
  await flush();
  assert.equal(view.state().items.length, 3, '旧代际的九条没有落地');
  assert.equal(callsOf(view, 'assets_snapshot').length, 2, '转去重新对快照');
});

test('先发后至的首页请求被后来的顶掉：结果不串、在途至多一个', async () => {
  let release = null;
  let calls = 0;
  const tools = readyTools();
  tools.assets_list = () => {
    calls += 1;
    if (calls === 1) return new Promise((resolve) => { release = resolve; });
    return page([asset(50), asset(51)]);
  };
  const view = await boot(tools);
  assert.equal(view.mods.saApi.inflight('assets_list'), 1, '首页还在途');
  view.click('[data-sa-set-layout="list"]');
  view.click('[data-sa-type="document"]');
  await flush();
  assert.ok(view.mods.saApi.inflight('assets_list') <= 1, '同一时刻至多一个首页在途');
  release(page(assets(9)));
  await flush();
  assert.equal(view.state().items.length, 2, '晚到的旧首页被丢弃');
  assert.deepEqual(view.state().items.map((item) => item.assetId), ['a50', 'a51']);
});

test('列表失败：没有数据时是错误态并可重试；已有数据时保留并出横幅', async () => {
  let fail = true;
  const tools = readyTools();
  tools.assets_list = () => (fail ? { error: { code: 'unavailable', reason: 'worker_dead' } } : page(assets(3)));
  const view = await boot(tools);
  assert.equal(view.state().phase, 'error');
  assert.equal(view.state().error, 'unavailable');
  assert.equal(view.el('sa-overlay').hidden, false);
  assert.deepEqual(overlayActions(view), ['retry', 'scope-pick']);
  assert.ok(view.el('sa-foot-left').textContent.indexOf('暂时读不到') >= 0);
  fail = false;
  view.click('#sa-overlay [data-sa-action="retry"]');
  await flush();
  assert.equal(view.state().phase, 'ready');
  assert.equal(view.state().items.length, 3);
  // 有数据后刷新失败：保留旧结果，横幅 + 重试
  view.tool('assets_snapshot', () => ({ error: { code: 'unavailable' } }));
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().stale, true);
  assert.equal(view.state().items.length, 3, '旧结果保留');
  assert.equal(view.el('sa-banner').hidden, false);
  assert.equal(view.el('sa-banner-retry').hidden, false);
  view.tool('assets_snapshot', () => snap());
  view.click('#sa-banner-retry');
  await flush();
  assert.equal(view.state().stale, false);
  assert.equal(view.el('sa-banner').hidden, true);
});

test('超时：工具不回包，到点按超时收口，不留定时器', async () => {
  const view = await boot({ assets_snapshot: () => new Promise(() => {}), assets_list: () => page(assets(3)) });
  assert.equal(view.state().phase, 'loading');
  view.advance(15000);
  await flush();
  assert.equal(view.state().phase, 'error');
  assert.equal(view.state().error, 'timeout');
  assert.equal(view.mods.saApi.inflight('assets_snapshot'), 0);
  assert.equal(view.mods.saApi.stats.timeouts, 1);
  assert.ok(view.clock.pending() === 0);
});

test('异常回包一律归一：宿主 isError、畸形应答、未知错误码都按不可用处理', async () => {
  const shapes = [
    () => ({ __raw: { isError: true, content: [{ type: 'text', text: 'Error: boom' }] } }),
    () => ({ __raw: { content: [{ type: 'text', text: 'not json' }] } }),
    () => 'just a string',
    () => ({ error: { code: 'made_up_code' } }),
  ];
  for (const shape of shapes) {
    const tools = readyTools();
    tools.assets_list = shape;
    const view = await boot(tools);
    assert.equal(view.state().phase, 'error', '畸形应答进入错误态');
    assert.equal(view.state().error, 'unavailable');
  }
});

test('刷新：转圈到通知到达或超时；没有范围时点了不动', async () => {
  const tools = readyTools();
  tools.assets_refresh = () => ({ generation: 7, status: 'ready', scope: { kind: 'project', label: 'demo-project', sessions: 6, membersComplete: true } });
  const view = await boot(tools);
  view.click('#sa-refresh-btn');
  assert.equal(view.state().refreshing, true);
  assert.equal(view.el('sa-refresh-btn').classList.contains('sa-btn-spin'), true);
  assert.deepEqual(lastCall(view, 'assets_refresh').input, { generation: 7 });
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().refreshing, false, '通知到达后停转');
  // 没有通知：至多转 8 秒
  view.click('#sa-refresh-btn');
  assert.equal(view.state().refreshing, true);
  view.advance(8000);
  await flush();
  assert.equal(view.state().refreshing, false);
  assert.equal(view.el('sa-refresh-btn').classList.contains('sa-btn-spin'), false);
  const unbound = await boot({ assets_snapshot: () => snap({ status: 'unbound', generation: 0 }), assets_refresh: () => ({}) });
  const before = unbound.calls.length;
  unbound.click('#sa-refresh-btn');
  await flush();
  assert.equal(unbound.calls.length, before, '没有绑定时刷新不发请求');
});

/* ======================================================================
 * 筛选、搜索、排序与分页
 * ====================================================================== */
test('类型、排序、搜索映射成工具参数；布局切换不取数', async () => {
  const view = await boot(readyTools());
  const listCalls = () => callsOf(view, 'assets_list');
  view.click('[data-sa-set-layout="list"]');
  await flush();
  assert.equal(view.state().layout, 'list');
  assert.equal(listCalls().length, 1, '布局切换不重取');
  assert.equal(view.el('sa-app').getAttribute('data-sa-layout'), 'list');
  view.click('[data-sa-type="image"]');
  await flush();
  assert.equal(listCalls().length, 2);
  assert.equal(listCalls()[1].input.filter.type, 'image');
  assert.equal(listCalls()[1].input.sort, 'recent');
  assert.equal(view.state().filters.type, 'image');
  view.click('[data-sa-type="image"]');
  await flush();
  assert.equal(listCalls().length, 2, '重复点同一个类型不发请求');
  view.change('#sa-f-sort', 'name');
  await flush();
  assert.equal(lastCall(view, 'assets_list').input.sort, 'name');
  const before = listCalls().length;
  view.change('#sa-f-sort', 'bogus');
  await flush();
  assert.equal(listCalls().length, before, '未知排序值被忽略');
  view.input('#sa-search', '  RepORt  ');
  assert.equal(view.state().searchDraft, '  RepORt  ');
  assert.equal(listCalls().length, before, '输入后先等防抖');
  view.advance(250);
  await flush();
  assert.equal(lastCall(view, 'assets_list').input.filter.query, 'RepORt', '搜索词去首尾空白、保留大小写（匹配是否区分大小写由数据层决定）');
  const long = 'x'.repeat(201);
  const again = listCalls().length;
  view.input('#sa-search', long);
  view.advance(250);
  await flush();
  assert.equal(listCalls().length, again, '超过 200 字符不搜索，只提示');
  assert.equal(view.el('sa-toast').hidden, false);
});

test('筛选控件：时间下限、仅 Agent 产出、文件引用、可用性、归档范围', async () => {
  const view = await boot(readyTools());
  const latest = () => lastCall(view, 'assets_list').input;
  const before = Date.now();
  view.click('#sa-filter-toggle');
  await flush();
  assert.equal(view.state().filterRowOpen, true);
  assert.equal(view.el('sa-filter-row').hidden, false);
  assert.equal(view.el('sa-filter-toggle').getAttribute('aria-expanded'), 'true');
  view.change('#sa-f-time', 'week');
  await flush();
  const timeFrom = latest().filter.timeFrom;
  assert.ok(Number.isInteger(timeFrom) && timeFrom <= before - 6.5 * 86400000 && timeFrom >= Date.now() - 7.5 * 86400000, '近一周的时间下限是约 7 天前的整数毫秒：' + timeFrom);
  view.change('#sa-f-time', 'today');
  await flush();
  assert.ok(Number.isInteger(latest().filter.timeFrom) && latest().filter.timeFrom <= before, '今天的时间下限是本地零点');
  view.change('#sa-f-time', '');
  await flush();
  assert.equal((latest().filter || {}).timeFrom, undefined, '时间恢复缺省后不再传');
  view.change('#sa-f-agent', true);
  await flush();
  assert.equal(latest().filter.agent, 'only');
  view.change('#sa-f-refs', true);
  await flush();
  assert.equal(latest().filter.collection, 'references');
  view.change('#sa-f-status', 'unavailable');
  await flush();
  assert.equal(latest().filter.availability, 'unavailable');
  view.change('#sa-f-archived', 'only');
  await flush();
  assert.equal(latest().filter.archived, 'only');
  assert.equal(view.el('sa-filter-count').hidden, false, '有生效筛选时显示数量徽标');
  assert.equal(view.el('sa-filter-count').textContent, '4');
  view.click('#sa-clear');
  await flush();
  const cleared = latest().filter || {};
  assert.ok(!('collection' in cleared) && !('availability' in cleared) && !('agent' in cleared), '清除筛选后缺省值不再传');
  assert.equal(view.state().filters.archived, 'include');
});

test('会话下拉的选项只在项目范围、首次展开筛选行时取', async () => {
  const tools = readyTools();
  tools.assets_sessions = () => ({ items: [{ sessionId: 's1', title: 'Session One', archived: false, assets: 3 }, { sessionId: 's2', title: '', archived: true, assets: 1 }], complete: true, nextCursor: null });
  const view = await boot(tools);
  assert.equal(callsOf(view, 'assets_sessions').length, 0, '启动不取会话清单');
  view.click('#sa-filter-toggle');
  await flush();
  assert.equal(callsOf(view, 'assets_sessions').length, 1);
  assert.equal(view.el('sa-f-session').hidden, false);
  assert.deepEqual(view.el('sa-f-session').children.map((node) => node.textContent), ['全部会话', 'Session One', '未命名会话']);
  view.click('#sa-filter-toggle');
  view.click('#sa-filter-toggle');
  await flush();
  assert.equal(callsOf(view, 'assets_sessions').length, 1, '再次展开不重取');
  view.change('#sa-f-session', 's2');
  await flush();
  assert.equal(lastCall(view, 'assets_list').input.filter.session, 's2');
  const session = await boot({
    assets_snapshot: () => snap({ scope: { kind: 'session', label: 'S', sessions: 1, membersComplete: true } }),
    assets_list: () => page(assets(2)), assets_sessions: () => NO_SESSIONS,
  });
  session.click('#sa-filter-toggle');
  await flush();
  assert.equal(session.el('sa-f-session').hidden, true, '会话范围不出现会话下拉');
  assert.equal(callsOf(session, 'assets_sessions').length, 0);
});

test('翻页：滚到接近末尾带游标取下一页并追加；游标失配回到首页', async () => {
  let failCursor = false;
  const tools = readyTools();
  tools.assets_list = (input) => {
    if (!input.cursor) return page(assets(60), 'c1');
    if (failCursor) return { error: { code: 'unavailable', reason: 'cursor_mismatch' } };
    return page([asset(100), asset(101)], 'c2');
  };
  const view = await boot(tools);
  assert.equal(view.state().items.length, 60);
  assert.equal(view.state().nextCursor, 'c1');
  view.contentHeight(4000);
  view.scrollTo(4000);
  await flush();
  assert.equal(callsOf(view, 'assets_list').length, 2, '滚到底才取下一页');
  assert.equal(lastCall(view, 'assets_list').input.cursor, 'c1');
  assert.equal(view.state().items.length, 62);
  assert.equal(view.state().nextCursor, 'c2');
  assert.ok(view.qa('[data-sa-id]').length <= 70, '虚拟化：只挂载窗口附近的行');
  failCursor = true;
  view.scrollTo(0);
  view.scrollTo(9000);
  await flush();
  const last = lastCall(view, 'assets_list').input;
  assert.ok(!last.cursor, '游标失配后回到首页（不带游标）');
  assert.ok(callsOf(view, 'assets_list').length >= 3);
});

/* ======================================================================
 * 选择、详情、换绑与关闭
 * ====================================================================== */
test('选中条目：宽屏是侧栏，窄屏是抽屉；Esc 与点遮罩关闭，焦点回到条目', async () => {
  const tools = readyTools();
  tools.assets_references = () => ({ generation: 7, items: [], nextCursor: null });
  const view = await boot(tools);
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.state().selectedId, 'a0');
  assert.equal(view.el('sa-app').getAttribute('data-sa-detail'), 'side');
  assert.equal(view.el('sa-detail').hidden, false);
  assert.equal(view.el('sa-drawer-mask').hidden, true);
  assert.equal(view.doc.querySelectorAll('.sa-detail-name')[0].textContent, 'notes-0.md', '详情里显示文件名');
  assert.equal(view.el('sa-detail').getAttribute('aria-label').length > 0, true, '详情栏有可访问名称');
  assert.equal(lastCall(view, 'assets_references').input.assetId, 'a0', '详情只需要补取引用；属性来自列表投影');
  view.click('#sa-detail-close');
  await flush();
  assert.equal(view.state().selectedId, '');
  assert.equal(view.el('sa-detail').hidden, true);

  const narrow = await boot(tools);
  setViewport(narrow, 450);
  const card = cardOf(narrow, 'a1');
  card.focus();
  narrow.click('[data-sa-id="a1"]');
  await flush();
  assert.equal(narrow.el('sa-app').getAttribute('data-sa-detail'), 'drawer');
  assert.equal(narrow.el('sa-drawer-mask').hidden, false);
  assert.equal(narrow.doc.activeElement && narrow.doc.activeElement.id, 'sa-detail-close', '抽屉打开后焦点进入');
  narrow.key('#sa-app', 'Escape');
  await flush();
  assert.equal(narrow.state().selectedId, '', 'Esc 关抽屉');
  assert.ok(narrow.doc.activeElement === card, '关闭后焦点回到触发它的条目');
  narrow.click('[data-sa-id="a2"]');
  await flush();
  assert.equal(narrow.state().selectedId, 'a2');
  narrow.click('#sa-drawer-mask');
  await flush();
  assert.equal(narrow.state().selectedId, '', '点遮罩关抽屉');
});

test('引用列表：取该资源的引用，分页按钮带游标；项目范围里的引用行带着自己那个会话的身份', async () => {
  let generation = 7;
  const tools = {
    assets_snapshot: () => snap(generation === 8 ? { generation, scope: { kind: 'session', label: 'Second', sessions: 1, membersComplete: true } } : { generation }),
    assets_list: () => page(generation === 8 ? [asset(70)] : assets(3), null, { generation }),
    assets_sessions: () => NO_SESSIONS,
    assets_references: (input) => (input.cursor
      ? { generation: 7, items: [{ sessionId: 's3', sessionTitle: 'Third', archived: true, time: T0 }], nextCursor: null }
      : { generation: 7, items: [{ sessionId: 's2', sessionTitle: 'Second', agentRole: 'reviewer', archived: false, time: T0 }], nextCursor: 'rc1' }),
    assets_targets: () => ({ items: [{ token: 'tok-1', kind: 'session', label: 'Second', archived: false }], nextCursor: null }),
    assets_select_scope: () => { generation = 8; return { generation: 8, status: 'ready', scope: { kind: 'session', label: 'Second', sessions: 1, membersComplete: true } }; },
  };
  const view = await boot(tools);
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(lastCall(view, 'assets_references').input.assetId, 'a0');
  assert.equal(view.qa('#sa-detail-reflist .sa-refrow').length, 1, '首页一条引用');
  const firstRef = view.qa('#sa-detail-reflist .sa-refrow')[0];
  assert.ok(firstRef.querySelector('.sa-refname').textContent.indexOf('Second') === 0, '引用行显示会话标题（数据层的 sessionTitle）');
  assert.ok(firstRef.querySelector('.sa-refmeta').textContent.length > 0, '引用行有时间（数据层的 time）');
  assert.ok(firstRef.querySelectorAll('.sa-reftag').length === 1, '子代理来源有一个标记');
  const more = view.qa('#sa-detail-refs [data-sa-action="refs-more"]')[0];
  assert.ok(more && !more.hidden, '还有下一页时出现「更多」');
  more.fire('click', {});
  await flush();
  assert.equal(lastCall(view, 'assets_references').input.cursor, 'rc1');
  assert.equal(view.qa('#sa-detail-reflist .sa-refrow').length, 2);
  view.click('#sa-detail-reflist [data-sa-action="scope-session"]');
  await flush();
  assert.deepEqual(lastCall(view, 'assets_targets').input, { session: 's2' }, '引用行带上它自己那个会话的身份，不用别的');
  assert.deepEqual(lastCall(view, 'assets_select_scope').input, { scopeToken: 'tok-1' });
  assert.equal(view.state().generation, 8);
  assert.equal(view.state().scope.kind, 'session');
  assert.deepEqual(view.state().items.map((item) => item.assetId), ['a70']);
});

test('手动选择范围：需要宿主支持；逐级下钻后选定；令牌失败只提示不换', async () => {
  const noManual = await boot({ assets_snapshot: () => snap({ capabilities: { actions: false, preview: true, manualScope: false } }), assets_list: () => page(assets(3)) });
  noManual.click('#sa-scope-btn');
  await flush();
  assert.equal(noManual.state().picker.open, false, '宿主不支持手动选择时不动');
  assert.equal(callsOf(noManual, 'assets_targets').length, 0);

  const tools = {
    assets_snapshot: () => snap(),
    assets_list: () => page(assets(3)),
    assets_sessions: () => NO_SESSIONS,
    assets_targets: (input) => (input.project
      ? { items: [{ token: 'tok-session', kind: 'session', label: 'Session Two', archived: false }], nextCursor: null }
      : { items: [{ token: 'tok-project', kind: 'project', label: 'demo-project', remote: false }, { token: 'tok-remote', kind: 'project', label: 'far-away', remote: true }], nextCursor: null }),
    assets_select_scope: () => { selected = true; return { generation: 8, status: 'ready', scope: { kind: 'project', label: 'demo-project', sessions: 2, membersComplete: false } }; },
  };
  let selected = false;
  tools.assets_snapshot = () => snap(selected ? { generation: 8, scope: { kind: 'project', label: 'demo-project', sessions: 2, membersComplete: false } } : {});
  tools.assets_list = () => page(assets(3), null, { generation: selected ? 8 : 7 });
  const view = await boot(tools);
  view.click('#sa-scope-btn');
  await flush();
  assert.equal(view.state().picker.open, true);
  assert.equal(view.el('sa-picker').hidden, false);
  assert.deepEqual(lastCall(view, 'assets_targets').input, {}, '项目列表不带任何标识');
  assert.equal(view.qa('#sa-picker-list [data-sa-token]').length, 2);
  assert.ok(view.doc.getElementById('sa-picker-list').textContent.indexOf('远程') >= 0, '远程项目有标注');
  view.click('#sa-picker-list [data-sa-token="tok-project"]');
  await flush();
  assert.deepEqual(lastCall(view, 'assets_targets').input, { project: 'tok-project' }, '下钻只回传不透明令牌');
  view.click('#sa-picker-list [data-sa-token="tok-session"]');
  await flush();
  assert.deepEqual(lastCall(view, 'assets_select_scope').input, { scopeToken: 'tok-session' });
  assert.equal(view.state().picker.open, false);
  assert.equal(view.state().generation, 8);
  assert.equal(view.state().scope.membersComplete, false);
  assert.equal(view.state().items.length, 3);
  assert.ok(view.el('sa-result').textContent.length > 0);
  assert.equal(view.el('sa-scope-name').textContent, 'demo-project');

  selected = false;   // 第二幕从没选过的状态开始
  const failing = await boot(Object.assign({}, tools, { assets_select_scope: () => ({ error: { code: 'expired' } }) }));
  failing.click('#sa-scope-btn');
  await flush();
  failing.click('#sa-picker-list [data-sa-token="tok-project"]');
  await flush();
  failing.click('#sa-picker-list [data-sa-token="tok-session"]');
  await flush();
  assert.equal(failing.state().generation, 7, '令牌失效不换范围');
  assert.equal(failing.state().items.length, 3);
  assert.equal(failing.el('sa-toast').hidden, false, '提示令牌已失效');
});

test('选择器里被拒：出现去授权按钮，点了同意后重取', async () => {
  let granted = false;
  const tools = {
    assets_snapshot: () => snap(),
    assets_list: () => page(assets(3)),
    assets_sessions: () => NO_SESSIONS,
    assets_targets: () => (granted ? { items: [{ token: 'tok-project', kind: 'project', label: 'demo-project', remote: false }], nextCursor: null } : { error: { code: 'denied' } }),
    assets_request_grant: () => ({ granted: true }),
  };
  const view = await boot(tools);
  view.click('#sa-scope-btn');
  await flush();
  assert.equal(view.el('sa-picker-grant').hidden, false, '被拒时出现去授权');
  assert.ok(view.el('sa-picker-error').textContent.length > 0);
  // 请求失败时列表区留空，说明只在底栏（真机取证 2026-12-06：两处各写一句、互相打架）
  const bodyOnDenied = view.el('sa-picker-list').textContent;
  assert.equal(bodyOnDenied.trim(), '', '被拒不是「没有范围」：列表区不写空结果');
  const footOnDenied = view.el('sa-picker-grant').parentNode.hidden;
  assert.equal(footOnDenied, false, '底栏留着：错误说明与去授权');
  granted = true;
  const before = callsOf(view, 'assets_snapshot').length;
  view.click('#sa-picker-grant');
  await flush();
  assert.equal(callsOf(view, 'assets_request_grant').length, 1);
  assert.equal(callsOf(view, 'assets_snapshot').length, before + 1, '同意后整页重取');
  assert.equal(view.el('sa-picker').hidden, true, '已绑定的实例重取后直接恢复，不开选择器');
});

test('未绑定页在选择器里申请授权：同意后重取并重新打开选择器，范围列得出来', async () => {
  let granted = false;
  const unbound = snap({ status: 'unbound', scope: { kind: '', label: '', sessions: 0, membersComplete: true }, generation: 0 });
  const tools = {
    assets_snapshot: () => unbound,
    assets_targets: () => (granted ? { items: [{ token: 'tok-project', kind: 'project', label: 'demo-project', remote: false }], nextCursor: null } : { error: { code: 'denied' } }),
    assets_request_grant: () => ({ granted: true }),
  };
  const view = await boot(tools);
  view.click('#sa-mask [data-sa-action="scope-pick"]');
  await flush();
  assert.equal(view.el('sa-picker-grant').hidden, false, '没授权：列不出范围');
  granted = true;
  view.click('#sa-picker-grant');
  await flush();
  const pickerHidden = view.el('sa-picker').hidden;
  const grantHidden = view.el('sa-picker-grant').hidden;
  const rows = view.qa('#sa-picker-list [data-sa-token]').length;
  const errText = view.el('sa-picker-error').textContent;
  assert.equal(pickerHidden, false, '授权后范围还在等人选：选择器重新打开');
  assert.equal(callsOf(view, 'assets_targets').length, 2, '重新取了一遍范围');
  assert.equal(rows, 1, '范围列得出来');
  assert.equal(grantHidden, true, '去授权按钮收起');
  assert.equal(errText, '', '错误说明清掉');
});

test('选择器取到零条：列表区写「没有可选的范围」、底栏收起；按搜索词筛空才是「没有匹配的项」', async () => {
  const unbound = snap({ status: 'unbound', scope: { kind: '', label: '', sessions: 0, membersComplete: true }, generation: 0 });
  const one = [{ token: 'tok-p1', kind: 'project', label: 'alpha-project', remote: false }];
  const empty = await boot({ assets_snapshot: () => unbound, assets_targets: () => ({ items: [], nextCursor: null }) });
  empty.click('#sa-mask [data-sa-action="scope-pick"]');
  await flush();
  const emptyBody = empty.el('sa-picker-list').textContent;
  const emptyFootHidden = empty.el('sa-picker-grant').parentNode.hidden;
  const emptyErr = empty.el('sa-picker-error').textContent;
  assert.ok(emptyBody.indexOf('没有可选的范围') >= 0, '一条都没有');
  assert.ok(emptyBody.indexOf('没有匹配的项') < 0, '没有搜索词就不说「没有匹配」');
  assert.equal(emptyFootHidden, true, '没有错误、没有更多、没有授权按钮时底栏收起');
  assert.equal(emptyErr, '', '空结果不是错误');
  const view = await boot({ assets_snapshot: () => unbound, assets_targets: () => ({ items: one, nextCursor: null }) });
  view.click('#sa-mask [data-sa-action="scope-pick"]');
  await flush();
  view.input('#sa-picker-query', 'zzz');
  const filteredBody = view.el('sa-picker-list').textContent;
  assert.ok(filteredBody.indexOf('没有匹配的项') >= 0, '筛空了');
  assert.ok(filteredBody.indexOf('没有可选的范围') < 0);
  view.input('#sa-picker-query', '');
  const restored = view.qa('#sa-picker-list [data-sa-token]').length;
  assert.equal(restored, 1);
});

test('下钻到会话层被拒：列表区不留下上一层的空结果文字，底栏是错误说明与去授权', async () => {
  const tools = {
    assets_snapshot: () => snap(),
    assets_list: () => page(assets(3)),
    assets_sessions: () => NO_SESSIONS,
    assets_targets: (input) => (input && input.project ? { error: { code: 'denied' } }
      : { items: [{ token: 'tok-p1', kind: 'project', label: 'alpha-project', remote: false }], nextCursor: null }),
  };
  const view = await boot(tools);
  view.click('#sa-scope-btn');
  await flush();
  view.click('#sa-picker-list [data-sa-token="tok-p1"]');
  await flush();
  const body = view.el('sa-picker-list').textContent;
  const grantHidden = view.el('sa-picker-grant').hidden;
  const errText = view.el('sa-picker-error').textContent;
  assert.equal(body.trim(), '', '失败这一层重新渲染过：没有残留文字');
  assert.equal(grantHidden, false);
  assert.equal(errText, '需要会话读取授权才能列出范围。');
});

test('授权框弹不出来（unavailable）：提示另一条路，不重取、不关选择器', async () => {
  const tools = {
    assets_snapshot: () => snap(),
    assets_list: () => page(assets(3)),
    assets_sessions: () => NO_SESSIONS,
    assets_targets: () => ({ error: { code: 'denied' } }),
    assets_request_grant: () => ({ error: { code: 'unavailable' } }),
  };
  const view = await boot(tools);
  view.click('#sa-scope-btn');
  await flush();
  const before = callsOf(view, 'assets_snapshot').length;
  view.click('#sa-picker-grant');
  await flush();
  const toast = view.el('sa-toast').textContent;
  const pickerHidden = view.el('sa-picker').hidden;
  assert.equal(toast, '无法弹出授权窗口：请到「新标签页 → 扩展」里授权');
  assert.equal(callsOf(view, 'assets_snapshot').length, before, '没拿到授权不重取');
  assert.equal(pickerHidden, false, '选择器不关：说明与去授权还在');
});

test('帮助弹层：按钮开关、点外面关、Esc 关；关闭后焦点回到帮助按钮', async () => {
  const view = await boot(readyTools());
  view.click('#sa-help-btn');
  await flush();
  assert.equal(view.state().helpOpen, true, '点帮助按钮要能打开（同一次点击不能被当成点了外面）');
  assert.equal(view.el('sa-help').hidden, false);
  assert.equal(view.el('sa-help-lines').children.length, 4);
  view.doc.body.fire('click', { target: view.doc.getElementById('sa-title') });
  assert.equal(view.state().helpOpen, false, '点弹层外面关闭');
  view.click('#sa-help-btn');
  await flush();
  assert.equal(view.state().helpOpen, true);
  view.click('#sa-help-btn');
  await flush();
  assert.equal(view.state().helpOpen, false, '再点一次按钮关闭');
  view.click('#sa-help-btn');
  await flush();
  view.doc.getElementById('sa-help-close').focus();
  view.doc.getElementById('sa-help').fire('keydown', { key: 'Escape' });
  assert.equal(view.state().helpOpen, false, 'Esc 关闭');
  assert.ok(view.doc.activeElement === view.el('sa-help-btn'), '焦点回到帮助按钮');
  view.click('#sa-help-btn');
  await flush();
  view.doc.getElementById('sa-help-close').fire('click', {});
  assert.equal(view.state().helpOpen, false, '关闭按钮生效');
});

test('恶意文件名、会话名与引用标题只当文本渲染：没有新元素、没有属性注入', async () => {
  const payload = '<img src=x onerror="globalThis.__pwned=1"><script>globalThis.__pwned=2</script>';
  const tools = {
    assets_snapshot: () => snap({ scope: { kind: 'project', label: payload, sessions: 1, membersComplete: true } }),
    assets_list: () => page([
      asset(0, { name: payload }), asset(1, { name: '"><a href="javascript:alert(1)">x</a>' }),
      asset(2, { name: '<svg onload=alert(1)>' }),
    ]),
    assets_sessions: () => ({ items: [{ sessionId: 's1', title: payload, archived: false }], complete: true, nextCursor: null }),
    assets_detail: (input) => Object.assign({ generation: 7 }, asset(Number(input.assetId.slice(1)))),
    assets_references: () => ({ generation: 7, items: [{ sessionId: 's9', sessionTitle: payload, archived: false, time: T0 }], nextCursor: null }),
  };
  const view = await boot(tools);
  setViewport(view, 1280);
  view.click('#sa-filter-toggle');
  view.click('[data-sa-id="a0"]');
  view.click('[data-sa-set-layout="timeline"]');
  await flush();
  const tags = new Set();
  const badAttrs = [];
  (function walk(node) {
    if (node.tag && !/^#/.test(node.tag)) tags.add(node.tag);
    Object.keys(node.attrs || {}).forEach((name) => {
      if (/^on/i.test(name) || ['href', 'srcdoc', 'formaction', 'action'].indexOf(name) >= 0) badAttrs.push(name);
    });
    (node.children || []).forEach(walk);
  })(view.doc.body);
  // 允许出现的只有骨架、条目、详情与图标（svg 及其三个基本形状）用到的元素
  assert.deepEqual([...tags].sort(), ['aside', 'body', 'button', 'circle', 'dd', 'div', 'dl', 'dt', 'footer', 'header', 'input', 'label', 'main', 'nav', 'option', 'path', 'rect', 'section', 'select', 'small', 'span', 'strong', 'svg'], '渲染恶意数据后没有多出任何元素类型');
  assert.deepEqual(badAttrs, [], '没有事件属性、外链地址或脚本地址');
  assert.ok(view.text().indexOf(payload) >= 0, '恶意内容作为文本原样可见');
  assert.ok(view.text().indexOf('"><a href="javascript:alert(1)">x</a>') >= 0);
  assert.ok(view.qa('#sa-detail-reflist .sa-refname')[0].textContent === payload, '引用标题里的恶意内容也只是文本');
});

test('换范围后零残留：旧条目、选中、预览、缩略图缓存与在途请求全部清掉', async () => {
  let generation = 7;
  const tools = {
    assets_snapshot: () => snap({ generation, counts: { assets: 3, byType: { image: 3 }, byAvailability: { available: 3 } } }),
    assets_list: () => page(generation === 8 ? [asset(90)] : assets(3, { type: 'image', mime: 'image/png' }), null, { generation }),
    assets_sessions: () => NO_SESSIONS,
    assets_thumbnail: () => ({ generation: 7, state: 'ok', mode: 'thumbnail', data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1, height: 1 }),
    assets_preview: () => ({ generation: 7, state: 'ok', mode: 'image', data: PNG_1X1, mime: 'image/png', sizeBytes: 64, width: 1, height: 1 }),
    assets_targets: () => ({ items: [{ token: 'tok', kind: 'project', label: 'next-project', remote: false }], nextCursor: null }),
    assets_select_scope: () => { generation = 8; return { generation: 8, status: 'ready', scope: { kind: 'project', label: 'next-project', sessions: 1, membersComplete: true } }; },
  };
  const view = await boot(tools);
  setViewport(view, 1280);
  view.advance(64);
  await flush();
  view.advance(64);
  await flush();
  assert.ok(callsOf(view, 'assets_thumbnail').length > 0, '图片条目会去取缩略图');
  view.click('[data-sa-id="a0"]');
  await flush();
  view.dblclick('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.state().selectedId, 'a0');
  assert.equal(view.el('sa-lightbox').hidden, false, '预览浮层打开');
  assert.ok(view.urls.live.size > 0, '预览持有对象地址');
  view.click('#sa-scope-btn');
  await flush();
  // 项目行上是「查看整个项目」按钮：点它选定整个项目（点行本身是下钻看会话）
  view.click('#sa-picker-list [data-sa-action="picker-whole"]');
  await flush();
  assert.equal(view.state().generation, 8);
  assert.deepEqual(view.state().items.map((item) => item.assetId), ['a90']);
  assert.equal(view.state().selectedId, '', '选中已清');
  assert.equal(view.el('sa-lightbox').hidden, true, '预览已关');
  assert.equal(view.el('sa-detail').hidden, true, '详情已关');
  assert.equal(view.qa('[data-sa-id="a0"]').length, 0);
  assert.equal(view.urls.live.size, 0, '旧范围的对象地址全部回收');
});

test('关闭页面：在途请求作废、定时器清空、对象地址回收、监听与订阅全部解绑', async () => {
  let release = null;
  const tools = readyTools();
  tools.assets_thumbnail = () => new Promise((resolve) => { release = resolve; });
  tools.assets_list = () => page(assets(3, { type: 'image', mime: 'image/png' }), 'c1');
  tools.assets_snapshot = () => snap({ counts: { assets: 3, byType: { image: 3 }, byAvailability: { available: 3 } } });
  const view = await boot(tools);
  view.advance(32);
  await flush();
  view.click('#sa-help-btn');
  view.click('#sa-scope-btn');
  await flush();
  assert.ok(view.mods.saApi.inflight('assets_thumbnail') > 0, '有缩略图在途');
  const app = view.el('sa-app');
  const scroll = view.el('sa-scroll');
  const count = (node) => Object.values(node.listeners).reduce((sum, list) => sum + list.length, 0);
  assert.ok(count(app) + count(scroll) > 0);
  view.dispose();
  if (release) release({ generation: 7, state: 'ok', mode: 'thumbnail', data: PNG_1X1, mime: 'image/png' });
  await flush();
  assert.equal(view.clock.pending(), 0, '没有留下任何定时器');
  assert.equal(Object.keys(view.mods.saApi.live).filter((name) => view.mods.saApi.live[name].length).length, 0, '没有在途请求');
  assert.equal(view.urls.live.size, 0);
  assert.equal(view.subs.context.length + view.subs.resource.length, 0, '宿主订阅已退订');
  assert.equal(view.observers.filter((observer) => observer.observing).length, 0, '尺寸观察器已断开');
  assert.equal(count(app) + count(scroll), 0, '根节点上的监听全部解绑');
  assert.equal(view.mods.saStore.subs.length, 0, '状态订阅清空');
  assert.equal(view.state(), null, '页面状态已释放');
  assert.equal(view.doc.body.children.length, 0, '骨架已卸载');
});

/* ======================================================================
 * 工具调用封装的并发规则（直接调 saApi）
 * ====================================================================== */
test('同一工具的并发上限：缩略图至多 3 个，第 4 个立即回忙；预览至多 1 个，后来的顶掉先来的', async () => {
  const view = await boot(readyTools());
  const pending = [];
  view.tool('assets_thumbnail', () => new Promise((resolve) => { pending.push(resolve); }));
  view.tool('assets_preview', () => new Promise((resolve) => { pending.push(resolve); }));
  const api = view.mods.saApi;
  const thumbs = [api.thumbnail('a1'), api.thumbnail('a2'), api.thumbnail('a3')];
  const fourth = await api.thumbnail('a4');
  assert.deepEqual(plain(fourth), { ok: false, code: 'busy' });
  assert.equal(api.inflight('assets_thumbnail'), 3);
  const merged = api.thumbnail('a2');
  assert.ok(merged === thumbs[1], '同一资源、同一方式的重复请求合并成一次');
  const first = api.preview('a1', 'image');
  const second = api.preview('a2', 'image');
  assert.deepEqual(plain(await first), { ok: false, code: 'cancelled' }, '上限为 1 的工具：后来的顶掉先来的');
  assert.equal(api.inflight('assets_preview'), 1);
  assert.equal(pending.length, 5, '三张缩略图 + 两次预览各起了一次真实调用');
  pending.forEach((resolve) => resolve({ generation: 7, state: 'ok' }));
  const results = await Promise.all([thumbs[0], thumbs[1], thumbs[2], second]);
  assert.deepEqual(results.map((result) => result.ok), [true, true, true, true]);
  assert.ok(merged === thumbs[1], '合并的那次与原请求是同一个 Promise');
  assert.ok(view.clock.pending() === 0, '结算后超时定时器清掉');
});

/* ======================================================================
 * A06 框架区与数据流补充（状态机收口、筛选收口、选择器细则、KPI / 页脚）
 * ====================================================================== */
test('切范围与右键打开同一条路径：筛选、搜索词、徽标一并回到缺省', async () => {
  let selected = false;
  const tools = {
    assets_snapshot: () => snap(selected ? { generation: 8 } : {}),
    assets_list: (input) => page(assets(3), null, { generation: selected ? 8 : 7 }),
    assets_sessions: () => NO_SESSIONS,
    assets_targets: () => ({ items: [{ token: 'tok-p', kind: 'project', label: 'next-project', remote: false }], nextCursor: null }),
    assets_select_scope: () => { selected = true; return { generation: 8, status: 'ready', scope: { kind: 'project', label: 'next-project', sessions: 2, membersComplete: true } }; },
  };
  const view = await boot(tools);
  view.click('[data-sa-type="image"]');
  await flush();
  assert.equal(view.el('sa-filter-count').hidden, false);
  assert.equal(view.el('sa-filter-count').textContent, '1', '类型筛选计入徽标');
  view.input('#sa-search', 'report');
  view.advance(250);
  await flush();
  assert.equal(view.el('sa-filter-count').textContent, '2', '搜索词计入徽标');
  view.click('#sa-filter-toggle');
  await flush();
  view.change('#sa-f-session', 's1');
  await flush();
  assert.equal(view.el('sa-filter-count').textContent, '3', '会话筛选计入徽标');
  view.click('#sa-scope-btn');
  await flush();
  view.click('#sa-picker-list [data-sa-action="picker-whole"]');
  await flush();
  assert.equal(view.state().generation, 8);
  assert.equal(view.state().filters.type, '', '类型筛选回到缺省');
  assert.equal(view.state().filters.query, '', '搜索词回到缺省');
  assert.equal(view.state().filters.session, '', '旧范围的会话筛选不带到新范围');
  assert.equal(view.state().searchDraft, '');
  assert.equal(view.el('sa-search').value, '', '搜索框清空');
  assert.equal(view.el('sa-filter-count').hidden, true, '徽标随之隐藏');
  assert.ok(!('filter' in lastCall(view, 'assets_list').input), '重取首页不带任何筛选');
});

test('权限失效立即清空：旧条目、选中与详情一律不留（§8）', async () => {
  const view = await boot(readyTools());
  view.click('[data-sa-id="a1"]');
  await flush();
  assert.equal(view.state().selectedId, 'a1');
  view.tool('assets_snapshot', () => snap({ status: 'permission-denied' }));
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().phase, 'permission-denied');
  assert.deepEqual(view.state().items, [], '旧条目清空');
  assert.equal(view.state().selectedId, '', '选中清空');
  assert.equal(view.el('sa-mask').hidden, false);
  assert.equal(view.el('sa-detail').hidden, true, '详情关闭');
  assert.equal(view.qa('[data-sa-id]').length, 0, '旧条目节点卸载');
  assert.equal(view.state().stale, false, '不是 stale：权限态不走横幅');
});

test('会话下拉至多 300 个成员；整页越过上限时截断并按未取全处理', async () => {
  const TOTAL = 340;
  const STEP = 45;
  const tools = readyTools();
  tools.assets_sessions = (input) => {
    const start = input.cursor ? Number(input.cursor) : 0;
    const items = [];
    for (let i = start; i < Math.min(start + STEP, TOTAL); i += 1) items.push({ sessionId: 's' + i, title: 'Session ' + i, archived: false });
    const next = start + STEP < TOTAL ? String(start + STEP) : null;
    return { items, nextCursor: next, complete: next === null };
  };
  const view = await boot(tools);
  view.click('#sa-filter-toggle');
  await flush();
  assert.equal(view.state().sessionOptions.length, 300, '截到 300 个');
  assert.equal(view.state().sessionsComplete, false, '被截断按未取全处理');
  const select = view.el('sa-f-session');
  assert.equal(select.children.length, 302, '全部会话 + 300 成员 + 末项说明');
  assert.equal(select.children[301].disabled, true, '末项不可选');
  assert.equal(select.children[301].textContent, '其余成员未列出');
  view.change('#sa-f-session', 's5');
  await flush();
  assert.equal(lastCall(view, 'assets_list').input.filter.session, 's5');
});

test('输入框变成超长搜索词时撤掉在途防抖：不发请求，只提示', async () => {
  const view = await boot(readyTools());
  const calls = () => callsOf(view, 'assets_list').length;
  assert.equal(calls(), 1);
  view.input('#sa-search', 'abc');
  assert.equal(calls(), 1, '防抖窗口内不发');
  view.input('#sa-search', 'x'.repeat(201));
  view.advance(250);
  await flush();
  assert.equal(calls(), 1, '超长词把此前在途的防抖一并撤掉');
  assert.equal(view.el('sa-toast').hidden, false);
  assert.ok(view.el('sa-toast').textContent.indexOf('200') >= 0, '提示过长');
  view.input('#sa-search', 'ok');
  view.advance(250);
  await flush();
  assert.equal(calls(), 2, '改回合法词后照常搜索');
  assert.equal(lastCall(view, 'assets_list').input.filter.query, 'ok');
});

test('筛选或排序变化：仍在结果里的选中项保留，不在的才取消（§12）', async () => {
  const tools = {
    assets_snapshot: () => snap(),
    assets_list: (input) => page(input.filter && input.filter.type === 'image' ? [asset(50)] : assets(3)),
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools);
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.state().selectedId, 'a0');
  view.change('#sa-f-sort', 'name');
  await flush();
  assert.equal(view.state().selectedId, 'a0', '排序后 a0 仍在结果里：保留选中');
  view.click('[data-sa-type="image"]');
  await flush();
  assert.equal(view.state().selectedId, '', '新结果里没有 a0：取消选中');
  assert.deepEqual(view.state().items.map((item) => item.assetId), ['a50']);
});

test('选择器细则：加载更多、远程行不可点、按标题过滤、Esc 关闭归还焦点、标签不进属性', async () => {
  let targets = 0;
  const tools = {
    assets_snapshot: () => snap(),
    assets_list: () => page(assets(3)),
    assets_sessions: () => NO_SESSIONS,
    assets_targets: (input) => {
      targets += 1;
      if (input.project) return { items: [{ token: 'tok-s1', kind: 'session', label: 'Session A', archived: false }], nextCursor: null };
      if (input.cursor === 'c2') return { items: [{ token: 'tok-remote', kind: 'project', label: 'far-project', remote: true }], nextCursor: null };
      return { items: [{ token: 'tok-p1', kind: 'project', label: 'alpha-project', remote: false }], nextCursor: 'c2' };
    },
  };
  const view = await boot(tools);
  view.click('#sa-scope-btn');
  await flush();
  assert.equal(view.el('sa-picker-more').hidden, false, '还有下一页时出现「加载更多」');
  view.click('#sa-picker-more');
  await flush();
  assert.equal(targets, 2);
  assert.equal(view.qa('#sa-picker-list [data-sa-token]').length, 2);
  const remote = view.q('#sa-picker-list [data-sa-token="tok-remote"]');
  assert.equal(remote.getAttribute('aria-disabled'), 'true', '远程行置灰');
  view.click('#sa-picker-list [data-sa-token="tok-remote"]');
  await flush();
  assert.equal(targets, 2, '远程行点击不发生下钻');
  assert.equal(callsOf(view, 'assets_select_scope').length, 0, '远程行点击不选定');
  view.input('#sa-picker-query', 'alpha');
  assert.equal(view.qa('#sa-picker-list [data-sa-token]').length, 1, '按标题即时过滤（纯前端）');
  view.input('#sa-picker-query', 'zzz');
  assert.equal(view.qa('#sa-picker-list [data-sa-token]').length, 0);
  assert.ok(view.el('sa-picker-list').textContent.indexOf('没有匹配的项') >= 0);
  view.input('#sa-picker-query', '');
  view.click('#sa-picker-list [data-sa-token="tok-p1"]');
  await flush();
  assert.deepEqual(lastCall(view, 'assets_targets').input, { project: 'tok-p1' });
  assert.equal(view.el('sa-picker-sub').textContent, 'alpha-project', '下钻标题只经文本渲染');
  assert.equal(view.qa('[data-sa-label]').length, 0, '范围标签不写进任何属性（§18）');
  view.key('#sa-picker', 'Escape');
  assert.equal(view.state().picker.open, false, 'Esc 关闭选择器');
  assert.ok(view.doc.activeElement === view.el('sa-scope-btn'), '焦点归还给头部切换按钮');
  assert.equal(callsOf(view, 'assets_select_scope').length, 0, '只是关闭，没有误选定');
});

test('选择器里的畸形条目不炸渲染：可辨识的条目照常出现', async () => {
  const tools = {
    assets_snapshot: () => snap(),
    assets_list: () => page(assets(3)),
    assets_sessions: () => NO_SESSIONS,
    assets_targets: () => ({ items: [null, 'junk', { token: 'tok-ok', kind: 'project', label: 'ok-project' }], nextCursor: null }),
  };
  const view = await boot(tools);
  view.click('#sa-scope-btn');
  await flush();
  assert.equal(view.qa('#sa-picker-list [data-sa-token]').length, 1, '只有形状合法的条目成行');
  assert.equal(view.q('#sa-picker-list [data-sa-token="tok-ok"]').getAttribute('data-sa-kind'), 'project');
});

test('切范围时晚到的旧翻页回包按 epoch 丢弃：不渲染、不追加', async () => {
  let release = null;
  let generation = 7;
  const tools = {
    assets_snapshot: () => snap({ generation }),
    assets_list: (input) => {
      if (input.cursor === 'old') return new Promise((resolve) => { release = resolve; });
      if (generation === 8) return page(assets(3), null, { generation });
      return page(assets(60), 'old', { generation });
    },
    assets_sessions: () => NO_SESSIONS,
    assets_targets: () => ({ items: [{ token: 'tok-p', kind: 'project', label: 'next-project', remote: false }], nextCursor: null }),
    assets_select_scope: () => { generation = 8; return { generation: 8, status: 'loading', scope: { kind: 'project', label: 'next-project', sessions: 3, membersComplete: true } }; },
  };
  const view = await boot(tools);
  assert.equal(view.state().items.length, 60);
  view.contentHeight(4000);
  view.scrollTo(4000);
  await flush();
  assert.equal(lastCall(view, 'assets_list').input.cursor, 'old', '翻页在途');
  view.click('#sa-scope-btn');
  await flush();
  view.click('#sa-picker-list [data-sa-action="picker-whole"]');
  await flush();
  assert.equal(view.state().generation, 8);
  assert.equal(view.state().items.length, 3, '新范围的首页已落地');
  release(page([asset(90), asset(91)], null, { generation: 7 }));
  await flush();
  assert.deepEqual(view.state().items.map((item) => item.assetId), ['a0', 'a1', 'a2'], '晚到的旧翻页不追加');
  assert.equal(view.qa('[data-sa-id="a90"]').length, 0);
});

test('KPI 与类型导航取当前集合的全范围计数；未取全时关联会话显示 N+', async () => {
  const full = { assets: 10, byType: { image: 4, document: 6 }, byAvailability: { available: 8, missing: 2 } };
  const tools = {
    assets_snapshot: () => snap({ counts: full, scope: { kind: 'project', label: 'demo-project', sessions: 6, membersComplete: false } }),
    assets_list: (input) => {
      const filtered = input.filter && input.filter.type === 'image';
      return page(filtered ? assets(2, { type: 'image', mime: 'image/png' }) : assets(3), null, {
        counts: filtered ? { assets: 4, byType: { image: 4, document: 0 }, byAvailability: { available: 3, missing: 1 } } : full,
        filteredCount: filtered ? 4 : 10,
      });
    },
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools);
  const kpi = (key) => view.qa('[data-sa-kpi="' + key + '"] .sa-kpi-num')[0].textContent;
  assert.equal(kpi('all'), '10');
  assert.equal(kpi('image'), '4');
  assert.equal(kpi('other'), '6');
  assert.equal(kpi('sessions'), '6+', '成员清单没取全：N+');
  const tabCount = (type) => view.q('[data-sa-type="' + type + '"] .sa-tab-count').textContent;
  assert.equal(tabCount(''), '10');
  assert.equal(tabCount('image'), '4');
  assert.equal(tabCount('document'), '6');
  assert.equal(tabCount('spreadsheet'), '', '没有计数的类型留空');
  assert.ok(view.el('sa-result').textContent.indexOf('10') >= 0);
  assert.ok(view.el('sa-result').textContent.indexOf('2 个不可用') >= 0, '视图栏给出不可用计数');
  assert.ok(view.el('sa-foot-left').textContent.indexOf('部分会话未纳入') >= 0, '页脚左侧：部分会话未纳入');
  view.click('[data-sa-type="image"]');
  await flush();
  assert.equal(kpi('all'), '4', '筛选后取列表应答里的计数');
  assert.equal(kpi('other'), '0');
  assert.equal(kpi('sessions'), '6+');
  assert.equal(tabCount('document'), '0');
  assert.ok(view.el('sa-result').textContent.indexOf('1 个不可用') >= 0);
  const session = await boot({
    assets_snapshot: () => snap({ scope: { kind: 'session', label: 'Solo', sessions: 1, membersComplete: true } }),
    assets_list: () => page(assets(2)),
    assets_sessions: () => NO_SESSIONS,
  });
  assert.equal(session.qa('[data-sa-kpi="sessions"] .sa-kpi-num')[0].textContent, '1', '会话范围的关联会话是 1');
});

test('未知不算不可用：引用核对前的常态不挂警示、不进「不可用」计数', async () => {
  // 真机取证（2026-12-06）：旧口径下勾上「显示文件引用」后，核对前的引用全被计入视图栏的「N 个不可用」——
  // 文件引用核对前恒为 unknown（数据分册 §5.7、§8：核对后没变也回到 unknown）。「不可用」只数已知不可用的四种。
  const items = [
    asset(0),
    asset(1, { availability: 'unknown', source: 'reference', name: 'README.md' }),
    asset(2, { availability: 'missing', name: 'gone.png' }),
    asset(3, { availability: 'denied', name: 'secret.pem' }),
  ];
  const counts = { assets: 4, byType: { document: 4 }, byAvailability: { available: 1, unknown: 1, missing: 1, denied: 1 } };
  const tools = {
    assets_snapshot: () => snap({ counts }),
    assets_list: () => page(items, null, { counts }),
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools);
  const result = view.el('sa-result').textContent;
  assert.ok(result.indexOf('2 个不可用') >= 0, '视图栏只数已知不可用：' + result);
  const tagOf = (id) => { const node = cardOf(view, id).querySelector('.sa-tag'); return node.textContent; };
  assert.equal(tagOf('a0'), '1 次引用');
  assert.equal(tagOf('a1'), '1 次引用', '未知的卡片挂引用数，不挂「不可用」');
  assert.equal(tagOf('a2'), '不可用');
  assert.equal(tagOf('a3'), '不可用');
  assert.ok(cardOf(view, 'a1').querySelector('.sa-warn-text') === null, '未知的卡片没有警示行');
  assert.ok(cardOf(view, 'a2').querySelector('.sa-warn-text') !== null, '缺失的卡片有警示行');
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const statusOf = (id) => { const node = view.doc.querySelectorAll('.sa-listrow[data-sa-id="' + id + '"] .sa-col-status')[0]; return { text: node.textContent, warn: node.classList.contains('sa-warn-text') }; };
  assert.deepEqual(statusOf('a1'), { text: '未知', warn: false }, '未知的状态列照实写「未知」，不用警示色');
  assert.deepEqual(statusOf('a2'), { text: '缺失', warn: true });
  assert.deepEqual(statusOf('a3'), { text: '无权限', warn: true });
  // 缩略图位同理：未知的图是常规占位，不写「原文件不可用」；缺失的图才写
  const images = await boot({
    assets_snapshot: () => snap(),
    assets_list: () => page([asset(4, { type: 'image', mime: 'image/png', availability: 'unknown', hasContent: false, name: 'ref.png' }),
                             asset(5, { type: 'image', mime: 'image/png', availability: 'missing', hasContent: false, name: 'lost.png' })]),
    assets_sessions: () => NO_SESSIONS,
  });
  const thumbNote = (id) => { const media = cardOf(images, id).querySelector('.sa-thumb-media'); const note = media.querySelector('.sa-fileart-note'); return note ? note.textContent : ''; };
  assert.equal(thumbNote('a4'), '', '未知的图不写「原文件不可用」');
  assert.equal(thumbNote('a5'), '原文件不可用');
  // 「不可用」筛选项照旧下发 unavailable：口径由数据层统一成「已知不可用」，页面计数与它一致
  view.click('#sa-filter-toggle');
  await flush();
  view.change('#sa-f-status', 'unavailable');
  await flush();
  assert.equal(lastCall(view, 'assets_list').input.filter.availability, 'unavailable');
});

test('「不可用」是一张白名单：表外的取值不挂警示、不进计数，与数据层筛选同一张表', async () => {
  // 卡片 / 列表行的警示与视图栏计数原先写的是「不是 available 也不是 unknown」，比数据层的
  // _UNAVAILABLE_SET（missing / denied / changed / unsupported）宽：数据层以后多出一种取值（总纲 §8 的 remote）
  // 两边就分叉。现在两处都走 saItems.unavailableKinds。
  const items = [asset(0), asset(1, { availability: 'remote', name: 'far.png' }), asset(2, { availability: 'unsupported', name: 'odd.bin' })];
  const counts = { assets: 3, byType: { document: 3 }, byAvailability: { available: 1, remote: 1, unsupported: 1 } };
  const view = await boot({
    assets_snapshot: () => snap({ counts }),
    assets_list: () => page(items, null, { counts }),
    assets_sessions: () => NO_SESSIONS,
  });
  const result = view.el('sa-result').textContent;
  assert.ok(result.indexOf('1 个不可用') >= 0, '视图栏只数白名单里的：' + result);
  assert.equal(cardOf(view, 'a1').querySelector('.sa-tag').textContent, '1 次引用', '表外取值的卡片挂引用数，不挂「不可用」');
  assert.equal(cardOf(view, 'a2').querySelector('.sa-tag').textContent, '不可用');
  assert.ok(cardOf(view, 'a1').querySelector('.sa-warn-text') === null, '表外取值的卡片没有警示行');
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const statusOf = (id) => { const node = view.doc.querySelectorAll('.sa-listrow[data-sa-id="' + id + '"] .sa-col-status')[0]; return node.classList.contains('sa-warn-text'); };
  assert.equal(statusOf('a1'), false);
  assert.equal(statusOf('a2'), true);
});

test('epoch 机制本身：调用发出后 epoch 变了（换绑 / 清空），回包即使 generation 对得上也按取消结算', async () => {
  // 上一条 epoch 用例里晚到的回包带着旧代际，代际回显那一道也会拦下它——删掉 epoch 检查用例照样绿（对抗审查的等价变异）。
  // 这里直接经 saApi 发一次调用，回包的代际与当前一致：只剩 epoch 这一道防线。
  const tools = {
    assets_snapshot: () => snap(),
    assets_list: () => page(assets(3), null),
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools);
  let release = null;
  view.tool('assets_list', () => new Promise((resolve) => { release = resolve; }));
  const pending = view.mods.saApi.list({ limit: 60 });
  await flush();
  assert.equal(view.mods.saApi.inflight('assets_list'), 1);
  view.mods.saApi.bump();
  release(page(assets(2), null));
  assert.deepEqual(view.plain(await pending), { ok: false, code: 'cancelled' }, '旧 epoch 的回包按取消结算');
  assert.equal(view.mods.saApi.inflight('assets_list'), 0, '在途表摘干净');
  // 同一个 epoch 的回包照常放行（对照组；桥换回正常应答）
  view.tool('assets_list', tools.assets_list);
  const control = await view.mods.saApi.list({ limit: 60 });
  assert.deepEqual(view.plain({ ok: control.ok, n: control.ok ? control.data.items.length : 0 }), { ok: true, n: 3 });
});

test('页脚：加载中只有前半与「—」，失败带状态点，stale 标刷新失败', async () => {
  const pendingView = H.loadView({ tools: { assets_snapshot: () => new Promise(() => {}) } });
  await flush();
  assert.equal(pendingView.el('sa-foot-left').textContent, '本地资源索引', '加载中只有前半');
  assert.equal(pendingView.el('sa-foot-right').textContent, '—', '没有可显示的更新时间');
  pendingView.advance(15000);
  await flush();
  assert.equal(pendingView.el('sa-foot-left').textContent.indexOf('暂时读不到') >= 0, true);
  assert.ok(pendingView.q('.sa-dot-err'), '失败态有状态点');
  pendingView.dispose();

  const view = await boot(readyTools());
  assert.ok(view.el('sa-foot-left').textContent.indexOf('完整') >= 0, '就绪且清单取全：完整');
  assert.ok(view.el('sa-foot-right').textContent.indexOf('更新于') >= 0, '右侧给更新时间');
  assert.ok(view.el('sa-foot-right').textContent.indexOf('只读') >= 0);
  view.tool('assets_snapshot', () => ({ error: { code: 'unavailable' } }));
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().stale, true);
  assert.ok(view.el('sa-foot-left').textContent.indexOf('刷新失败') >= 0, 'stale 时页脚标刷新失败');
  assert.ok(view.q('.sa-dot-err'), 'stale 也有状态点');
});

/* ======================================================================
 * 宿主桥的真机契约（隔离实例 2026-12-06 实证：设置页切主题后页面主题错乱）
 * ====================================================================== */
test('订阅回调不带参数：主题、语言与样式变量从桥上现读；拿不到上下文时主题保持现状', async () => {
  const view = await boot(readyTools(), { theme: 'dark', styles: { '--color-background-primary': '#161616' } });
  const html = view.doc.documentElement;
  assert.ok(html.getAttribute('data-theme') === 'dark');
  assert.ok(html.style.getPropertyValue('--color-background-primary') === '#161616');
  // 宿主切到浅色：桥上的上下文变了，回调被调用但不带入参
  Object.assign(view.hostContext, { theme: 'light', locale: 'en-US',
    styles: { variables: { '--color-background-primary': '#f8f8f8' } } });
  view.subs.context.slice().forEach((fn) => fn());
  await flush();
  assert.ok(html.getAttribute('data-theme') === 'light');
  assert.ok(html.style.getPropertyValue('--color-background-primary') === '#f8f8f8');
  assert.ok(view.el('sa-title').textContent === 'Session Assets');
  // 回调入参一律不采信：入参说是深色中文，桥上仍是浅色英文
  view.subs.context.slice().forEach((fn) => fn({ theme: 'dark', locale: 'zh-CN' }));
  await flush();
  assert.ok(html.getAttribute('data-theme') === 'light');
  assert.ok(view.el('sa-title').textContent === 'Session Assets');
  // 与主题无关的通知走同一个回调：什么都不变
  view.poke();
  await flush();
  assert.ok(html.getAttribute('data-theme') === 'light');
  assert.ok(view.state().phase === 'ready');
  // 桥上暂时没有上下文：保持现状，不回落到浅色
  view.dropContext();
  view.poke();
  await flush();
  assert.ok(html.getAttribute('data-theme') === 'light');
  assert.ok(view.state().theme === 'light');
  // 从头就没有宿主桥：不猜主题（样式缺省就是深色），语言落到中文
  const bare = await boot(readyTools(), { bridge: false });
  assert.ok(bare.doc.documentElement.getAttribute('data-theme') === null);
  assert.ok(bare.state().theme === 'dark');
  assert.ok(bare.doc.documentElement.getAttribute('lang') === 'zh-CN');
});

/* ======================================================================
 * 卡片缩略图的适配方式（产品规格：16:10、contain，非裁切关键图）
 * ====================================================================== */
test('卡片缩略图等比完整显示：产物样式里 .sa-thumb-img 是 contain，没有任何裁切式适配', () => {
  // 样式段取原文（stripComments 是给脚本段用的：它按 JavaScript 的引号规则扫描）
  const css = pageSource().match(/<style>([\s\S]*?)<\/style>/)[1];
  const rule = /\.sa-thumb-img\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule !== null, '产物里有 .sa-thumb-img 规则');
  assert.ok(/object-fit\s*:\s*contain/.test(rule[1]) === true);
  assert.ok(/object-fit\s*:\s*cover/.test(css) === false);
});

/* ======================================================================
 * 负责人集成补充（第二波三份报告里交给负责人的项）
 * ====================================================================== */
test('开着详情换选中项再关闭：焦点回到最后选中的那个条目', async () => {
  const tools = readyTools();
  tools.assets_references = () => ({ generation: 7, items: [], nextCursor: null });
  const view = await boot(tools);
  setViewport(view, 1280);
  const first = cardOf(view, 'a0');
  const second = cardOf(view, 'a1');
  first.focus();
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.state().selectedId, 'a0');
  second.focus();
  view.click('[data-sa-id="a1"]');
  await flush();
  assert.equal(view.state().selectedId, 'a1');
  view.click('#sa-detail-close');
  await flush();
  assert.equal(view.state().selectedId, '');
  assert.ok(view.doc.activeElement === second, '焦点回到最后选中的条目，不是上一个');
});

test('状态层退场时清掉里面的骨架占位', async () => {
  let done = false;
  const tools = {
    assets_snapshot: () => snap(done ? {} : { progress: { state: 'scanning', doneSessions: 1, totalSessions: 6, discoveredAssets: 0 } }),
    assets_list: () => page(done ? assets(3) : [], null, { complete: done }),
    assets_sessions: () => NO_SESSIONS,
  };
  const view = await boot(tools);
  assert.equal(view.state().phase, 'loading');
  assert.ok(view.qa('#sa-overlay .sa-skel').length === 12, '扫描中且没有条目：12 个骨架占位');
  done = true;
  view.notify();
  view.advance(500);
  await flush();
  assert.equal(view.state().phase, 'ready');
  assert.equal(view.el('sa-overlay').hidden, true);
  assert.ok(view.qa('#sa-overlay .sa-skel').length === 0, '状态层隐藏后骨架不留在 DOM 里');
});

test('窄屏列表的轨道数等于可见列数：名称 / 大小 / 状态三列', () => {
  const css = pageSource().match(/<style>([\s\S]*?)<\/style>/)[1];
  const narrow = /\.sa-app\[data-sa-width="narrow"\] \.sa-listrow, \.sa-app\[data-sa-width="narrow"\] \.sa-listhead \{([^}]*)\}/.exec(css);
  assert.ok(narrow !== null, '有窄屏列表轨道规则');
  const tracks = /grid-template-columns:\s*([^;]*)/.exec(narrow[1]);
  assert.ok(tracks !== null);
  // 窄屏隐藏来源 / 会话 / 时间，剩 名称 / 大小 / 状态（minmax(...) 里带空格，先折成一个记号再数）
  const list = tracks[1].trim().replace(/minmax\([^)]*\)/g, 'T').split(/\s+/);
  assert.ok(list.length === 3, '窄屏列表三条轨道，实际：' + tracks[1].trim());
});

test('极窄时列表再收一列：滚动容器不足 300 像素只留 名称 / 大小，次要行不折行；范围名称只占一行，极窄时让位给它', async () => {
  // 真机取证（2026-12-06，窗格拖到最小 239 像素）：窄屏的三条轨道把名称列挤到约 50 像素，行里只剩「im…」，
  // 次要行「1 次引用」折成两行压到下一行上。离线夹具没有 CSS 引擎，这里钉规则本身与它的位置；真实几何由真机 239 宽截图把关。
  const css = pageSource().match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.ok(/\.sa-scroll \{[^}]*\bcontainer-type:\s*inline-size;/.test(css), '滚动容器声明为尺寸容器（按它的内容宽度判断）');
  const head = '@container (max-width: 299px) {';
  const start = css.indexOf(head);
  assert.ok(start >= 0, '有极窄收列的容器查询');
  let depth = 0;
  let end = -1;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}' && (depth -= 1) === 0) { end = i; break; }
  }
  assert.ok(end > start, '容器查询的块是闭合的');
  const block = css.slice(start, end);
  const tracks = '.sa-app[data-sa-width="narrow"] .sa-listrow, .sa-app[data-sa-width="narrow"] .sa-listhead { grid-template-columns: minmax(0, 1fr) 64px; }';
  assert.ok(block.indexOf(tracks) >= 0, '极窄的列表轨道是 名称 / 大小两条：' + block);
  assert.ok(block.indexOf('.sa-app[data-sa-width="narrow"] .sa-col-status { display: none; }') >= 0, '极窄时状态列收起（表头与行同一个类名）');
  const narrowRule = css.indexOf('.sa-app[data-sa-width="narrow"] .sa-listrow, .sa-app[data-sa-width="narrow"] .sa-listhead {');
  assert.ok(narrowRule >= 0 && narrowRule < start, '容器查询写在窄屏轨道规则之后：同特异度，靠先后盖过');
  const narrowHide = css.indexOf('.sa-app[data-sa-width="narrow"] .sa-col-source,');
  assert.ok(narrowHide >= 0 && narrowHide < start, '容器查询写在窄屏隐藏列规则之后');
  // 范围条：名称单行省略号（完整名称在 title 里），折行会让范围条在常见的项目名长度下长高两三行；
  // 内容宽不足 322 像素（= 窗格不足 360）时收起右侧提示，名称才有地方放（实验室量过：提示在场时名称在 320 宽只有 101 像素）
  const view = await boot(readyTools());
  const name = /\.sa-scope-name \{([^}]*)\}/.exec(css);
  assert.ok(name !== null && /\bwhite-space:\s*nowrap;/.test(name[1]) && /\boverflow:\s*hidden;/.test(name[1]) && /\btext-overflow:\s*ellipsis;/.test(name[1]),
    '范围名称单行省略号：' + (name ? name[1].trim() : '没有规则'));
  assert.ok(/\.sa-scopebar \{[^}]*\bcontainer-type:\s*inline-size;/.test(css), '范围条声明为尺寸容器');
  const hintHead = '@container (max-width: 321px) {';
  const hintAt = css.indexOf(hintHead);
  assert.ok(hintAt >= 0 && css.slice(hintAt, css.indexOf('}', hintAt)).indexOf('#sa-scope-hint { display: none;') >= 0,
    '极窄时范围条的提示收起（骨架键是 id，按类名选不中）：' + css.slice(hintAt, hintAt + 90));
  assert.ok(/\.sa-title \{[^}]*\bwhite-space:\s*nowrap;/.test(css), '标题不折行：窗格 239 宽时只差一两像素，折行会把头部撑高');
  assert.ok(view.doc.getElementById('sa-scope-hint') !== null && view.doc.querySelectorAll('.sa-scope-hint').length === 0, '提示胶囊带 id、没有同名类：规则必须按 id 写');
  assert.ok(typeof view.doc.querySelector('.sa-scope-name').getAttribute('title') === 'string' && view.doc.querySelector('.sa-scope-name').getAttribute('title') === view.doc.querySelector('.sa-scope-name').textContent, '范围名称带 title（省略后仍能看到完整名称）');
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const sub = view.doc.querySelectorAll('.sa-listrow[data-sa-id] .sa-listsub');
  assert.ok(sub.length > 0, '列表行有次要行');
  assert.ok(Array.from(sub).every((node) => node.classList.contains('sa-ellipsis')), '次要行不折行：' + (sub[0].getAttribute('class') || ''));
});

test('极窄时指标卡改上下排：指标区是尺寸容器，内容宽不足 280 像素时标签回到数字上方（中文标签不再折出孤字）', () => {
  // 真机取证（2026-12-06，窗格拖到最小 239 像素）：两列的指标卡一行放不下「图标 + 标签 + 数字」，标签折成「全部资 / 源」。
  // 离线夹具没有 CSS 引擎，这里钉规则与它的位置；真实几何由真机 239 宽截图把关。
  const css = pageSource().match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.ok(/\.sa-kpis \{[^}]*\bcontainer-type:\s*inline-size;/.test(css), '指标区声明为尺寸容器（按它的内容宽度判断）');
  const head = '@container (max-width: 279px) {';
  const start = css.indexOf(head);
  assert.ok(start >= 0, '有指标卡的极窄规则');
  const ruleAt = css.indexOf('.sa-app[data-sa-width="narrow"] .sa-kpi {', start);
  const decls = ruleAt < 0 ? '' : css.slice(ruleAt, css.indexOf('}', ruleAt));
  assert.ok(ruleAt > start && ruleAt - start < 120, '容器查询里是窄屏指标卡的规则');
  assert.ok(/\bflex-direction:\s*column;/.test(decls) && /\balign-items:\s*flex-start;/.test(decls), '标签回到数字上方：' + decls.trim());
  const narrowAt = css.indexOf('.sa-app[data-sa-width="narrow"] .sa-kpi { flex-direction: row;');
  assert.ok(narrowAt >= 0 && narrowAt < start, '容器查询写在窄屏的横排规则之后：同特异度，靠先后盖过');
});

test('视图栏那句分段不折行：有不可用资源时是两段，段内不折、只在「·」处换行（最窄窗格不把「不可用」拆出孤字）', async () => {
  // 真机取证（2026-12-06，窗格拖到最小 239 像素，时间线布局）：整句在任意字间折行，末尾成了「… · 1 个不可」加一个「用」。
  // 离线夹具没有排版引擎，钉结构与样式规则；真实折行由真机 239 宽截图把关。
  const counts = { assets: 3, byType: { image: 3 }, byAvailability: { available: 2, missing: 1 } };
  const tools = { assets_snapshot: () => snap({ counts }), assets_list: () => page(assets(3), null, { counts }), assets_sessions: () => NO_SESSIONS };
  const view = await boot(tools);
  const segsOf = (v) => Array.from(v.el('sa-result').children).filter((node) => node.tag === 'span');
  const segs = segsOf(view);
  assert.equal(segs.length, 2, '有不可用资源时是两段');
  const cls = segs.map((node) => node.className);
  assert.ok(cls.length === 2 && cls[0] === 'sa-nowrap' && cls[1] === 'sa-nowrap', '每段自带不折行：' + cls.join(' | '));
  const first = segs[0].textContent;
  const second = segs[1].textContent;
  assert.ok(first.indexOf('3 / 3') >= 0, '前段是显示数与布局：' + first);
  assert.equal(second, '1 个不可用', '后段只数已知不可用');
  const whole = view.el('sa-result').textContent;
  assert.equal(whole, first + ' · ' + second, '段间是「 · 」，连起来与原先整句一致：' + whole);
  // 文本没变就不重建节点：开关筛选行会重画框架区，这句的字一个没变
  const before = segsOf(view);
  view.click('#sa-filter-toggle');
  await flush();
  assert.equal(view.el('sa-filter-row').hidden, false, '筛选行已展开（框架区确实重画过）');
  const after = segsOf(view);
  assert.ok(after.length === 2 && after[0] === before[0] && after[1] === before[1], '文本没变时保留原来的段节点');
  const plain = await boot({ assets_snapshot: () => snap(), assets_list: () => page(assets(3)), assets_sessions: () => NO_SESSIONS });
  const one = segsOf(plain);
  const oneText = one.length === 1 ? one[0].textContent : '';
  assert.ok(one.length === 1 && oneText.indexOf('3 / 3') >= 0, '没有不可用资源时只有一段：' + plain.el('sa-result').textContent);
  const css = pageSource().match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.ok(/\.sa-nowrap \{[^}]*\bwhite-space:\s*nowrap;/.test(css), '段内不折行的样式规则');
});

test('框架区不参与纵向收缩：类型导航不收缩、主区的 flex 基准是 0（条目超过一屏时导航条不被压扁）', () => {
  // 真机取证（2026-12-06，102 个资源）：.sa-tabs 是横向滚动容器，自动最小高度为 0；主区 flex-basis 取内容高度时，
  // 整列出现负空间，框架区里唯一压得动的导航条被挤到约 10 像素，标签胶囊上下被裁、可点区域只剩一条缝。
  // 离线夹具没有布局引擎，只能把这两条规则钉住；真实几何由实验室页与真机截图把关。
  const css = pageSource().match(/<style>([\s\S]*?)<\/style>/)[1];
  const tabs = /\.sa-tabs \{([^}]*)\}/.exec(css);
  const main = /\.sa-main \{([^}]*)\}/.exec(css);
  assert.ok(tabs !== null && main !== null, '有导航与主区的规则');
  assert.ok(/\bflex:\s*0 0 auto;/.test(tabs[1]), '导航条不收缩：' + tabs[1]);
  assert.ok(/\bflex:\s*1 1 0;/.test(main[1]), '主区基准为 0，只吃剩余空间：' + main[1]);
  assert.ok(/\bmin-height:\s*0;/.test(main[1]), '主区仍可在极矮的窗格里缩到 0（内部自己滚动）');
});

test('列表表头与条目行的列类名一一对应：样式按类名隐藏列，表头要跟着行同进同退', async () => {
  // 真机取证（2026-12-06）：表头的时间列叫 sa-col-time、行里叫 sa-col-date，窄屏隐藏 .sa-col-date 只藏了行——
  // 表头留着「时间」、「状态」被挤进零宽的隐式列。离线夹具没有 CSS，只能靠结构与样式两头对账来锁。
  const view = await boot(readyTools());
  view.click('[data-sa-set-layout="list"]');
  await flush();
  const head = Array.from(view.doc.querySelectorAll('.sa-listhead .sa-col'));
  const row = view.doc.querySelectorAll('.sa-listrow[data-sa-id]')[0];
  const colOf = (node) => ((node.getAttribute('class') || '').split(/\s+/).filter((c) => /^sa-col-/.test(c))[0]) || '';
  const headCols = head.map(colOf);
  const rowCols = Array.from(row.querySelectorAll('.sa-col')).map(colOf);
  assert.ok(headCols.join(',') === 'sa-col-name,sa-col-source,sa-col-session,sa-col-size,sa-col-date,sa-col-status', '表头的列：' + headCols.join(','));
  assert.ok(rowCols.join(',') === 'sa-col-source,sa-col-session,sa-col-size,sa-col-date,sa-col-status', '行的列：' + rowCols.join(','));
  assert.ok(headCols.slice(1).join(',') === rowCols.join(','), '表头除「名称」外与行逐列同名');
  assert.ok(head[4].textContent === '时间' && head[5].textContent === '状态', '表头文案不随类名改变');
  // 样式里按宽度隐藏的每一个列类名，表头与行都得有
  const css = pageSource().match(/<style>([\s\S]*?)<\/style>/)[1];
  // 极窄收列的容器查询复用窄屏前缀（见上一条用例），这里只按宽度档对账，截到它之前
  const base = css.slice(0, css.indexOf('@container (max-width: 299px) {'));
  assert.ok(base.length > 0 && base.length < css.length, '样式里有列表的容器查询，分档规则在它之前');
  const hidden = [];
  const rule = /\.sa-app\[data-sa-width="(?:narrow|mid)"\] \.sa-col-[\w-]+(?:, \.sa-app\[data-sa-width="(?:narrow|mid)"\] \.sa-col-[\w-]+)* \{ display: none; \}/g;
  let m = null;
  while ((m = rule.exec(base))) (m[0].match(/\.sa-col-[\w-]+/g) || []).forEach((sel) => hidden.push(sel.slice(1)));
  assert.ok(hidden.length >= 4, '样式里有按宽度隐藏的列：' + hidden.join(','));
  for (const col of hidden) {
    assert.ok(headCols.indexOf(col) >= 0 && rowCols.indexOf(col) >= 0, col + ' 在表头与行里都有，隐藏才对两边同时生效');
  }
  // 每个宽度档：行里没被隐藏的格子数 = 该档的轨道数（名称格不是 .sa-col，要加上）；表头同理
  const tracksAt = {};
  const trackRule = /\.sa-app\[data-sa-width="(narrow|mid)"\] \.sa-listrow, \.sa-app\[data-sa-width="\1"\] \.sa-listhead \{[^}]*grid-template-columns:\s*([^;]*);/g;
  let t = null;
  while ((t = trackRule.exec(base))) tracksAt[t[1]] = t[2].trim().replace(/minmax\([^)]*\)/g, 'T').split(/\s+/).length;
  tracksAt.wide = /\.sa-listrow, \.sa-listhead \{[^}]*grid-template-columns:\s*([^;]*);/.exec(base)[1].trim().replace(/minmax\([^)]*\)/g, 'T').split(/\s+/).length;
  const hiddenAt = { narrow: [], mid: [], wide: [] };
  const hideRule = /\.sa-app\[data-sa-width="(narrow|mid)"\] \.sa-col-[\w-]+(?:, \.sa-app\[data-sa-width="\1"\] \.sa-col-[\w-]+)* \{ display: none; \}/g;
  let h = null;
  while ((h = hideRule.exec(base))) (h[0].match(/\.sa-col-[\w-]+/g) || []).forEach((sel) => hiddenAt[h[1]].push(sel.slice(1)));
  assert.ok(tracksAt.narrow === 3 && tracksAt.mid === 4 && tracksAt.wide === 6, '各档轨道数：' + JSON.stringify(tracksAt));
  for (const width of ['narrow', 'mid', 'wide']) {
    const rowVisible = rowCols.filter((col) => hiddenAt[width].indexOf(col) < 0).length + 1;
    const headVisible = headCols.filter((col) => hiddenAt[width].indexOf(col) < 0).length;
    assert.ok(rowVisible === tracksAt[width], width + '：行里可见格子 ' + rowVisible + ' 应等于轨道数 ' + tracksAt[width]);
    assert.ok(headVisible === tracksAt[width], width + '：表头可见格子 ' + headVisible + ' 应等于轨道数 ' + tracksAt[width]);
  }
});

/* ======================================================================
 * 焦点（2026-12-06 真机取证后补）：抽屉打开时焦点要真的进入、Tab 在内循环
 * 详情分片先于框架区订阅状态：它渲染时抽屉还是 hidden 的，那一刻 focus() 在真浏览器里无效。
 * ====================================================================== */
test('夹具语义自检：隐藏着的、禁用的、不可聚焦的节点 focus() 不生效（与真机一致）', async () => {
  const view = await boot(readyTools());
  const doc = view.doc;
  const box = doc.createElement('div');
  const wrap = doc.createElement('div');
  const hidden = doc.createElement('button');
  const disabled = doc.createElement('button');
  const plain = doc.createElement('div');
  const tabbable = doc.createElement('div');
  tabbable.setAttribute('tabindex', '0');
  wrap.appendChild(hidden);
  disabled.setAttribute('disabled', '');
  box.appendChild(wrap);
  box.appendChild(disabled);
  box.appendChild(plain);
  box.appendChild(tabbable);
  view.el('sa-app').appendChild(box);
  const anchor = view.el('sa-help-btn');
  anchor.focus();
  wrap.hidden = true;
  assert.ok(hidden.focus() === false && doc.activeElement === anchor, 'hidden 祖先下的按钮聚焦不了，焦点原地不动');
  wrap.hidden = false;
  assert.ok(disabled.focus() === false && doc.activeElement === anchor, '禁用的按钮聚焦不了');
  assert.ok(plain.focus() === false && doc.activeElement === anchor, '没有 tabindex 的 div 聚焦不了');
  assert.ok(tabbable.focus() === true && doc.activeElement === tabbable, '有 tabindex 的 div 可以聚焦');
  hidden.focus();
  assert.ok(doc.activeElement === hidden, '祖先显示出来之后同一个按钮就能聚焦了');
});

test('抽屉打开后焦点真的进入关闭按钮：抽屉显示出来之后才移，不是在它还隐藏着的时候', async () => {
  const tools = readyTools();
  tools.assets_references = () => ({ generation: 7, items: [], nextCursor: null });
  const view = await boot(tools);
  setViewport(view, 450);
  const card = cardOf(view, 'a1');
  card.focus();
  view.click('[data-sa-id="a1"]');
  await flush();
  assert.ok(view.el('sa-app').getAttribute('data-sa-detail') === 'drawer', '窄屏是抽屉');
  assert.ok(view.el('sa-detail').hidden === false, '抽屉已显示');
  assert.ok(view.doc.activeElement === view.el('sa-detail-close'), '焦点在抽屉的关闭按钮上（真机上此前停在卡片上）');
  // 抽屉开着换选中项：详情重画，焦点跟着回到抽屉里
  const next = cardOf(view, 'a2');
  next.focus();
  view.click('[data-sa-id="a2"]');
  await flush();
  assert.ok(view.state().selectedId === 'a2', '换选中项');
  assert.ok(view.doc.activeElement === view.el('sa-detail-close'), '换选中项后焦点跟着进入重画后的抽屉');
  view.doc.activeElement.fire('keydown', { key: 'Escape' });
  await flush();
  assert.ok(view.state().selectedId === '', 'Esc 关抽屉');
  assert.ok(view.doc.activeElement === next, '关闭后焦点回到触发它的条目');
});

test('抽屉打开期间 Tab 只在抽屉内循环；宽屏侧栏不拦截 Tab', async () => {
  const tools = readyTools();
  tools.assets_references = () => ({ generation: 7, items: [{ sessionId: 's9', sessionTitle: '引用会话', time: T0 }], nextCursor: null });
  const view = await boot(tools);
  setViewport(view, 450);
  view.click('[data-sa-id="a0"]');
  await flush();
  const close = view.el('sa-detail-close');
  assert.ok(view.doc.activeElement === close, '焦点先进入关闭按钮');
  const expected = view.doc.querySelectorAll('#sa-detail button, #sa-detail [tabindex]').filter((node) => !node.disabled && !node.hidden);
  const actions = expected.map((node) => node.getAttribute('data-sa-action'));
  assert.ok(actions[0] === 'detail-close', '关闭按钮排第一');
  assert.ok(actions.indexOf('copy-name') >= 0 && actions.indexOf('scope-session') >= 0, '动作按钮在循环里：' + actions.join(','));
  assert.ok(expected.some((node) => node.classList.contains('sa-refrow')), '引用行也在循环里');
  const forward = [];
  let ev = null;
  do {
    ev = view.doc.activeElement.fire('keydown', { key: 'Tab' });
    forward.push(view.doc.activeElement);
  } while (view.doc.activeElement !== close && forward.length <= expected.length);
  assert.ok(forward.length === expected.length, 'Tab 走满一圈回到关闭按钮，步数：' + forward.length);
  assert.ok(forward.every((node, i) => node === expected[(i + 1) % expected.length]), '每一步都是抽屉里的下一个可操作元素');
  assert.ok(ev.defaultPrevented === true, 'Tab 的默认行为被拦下（焦点不会跑到遮罩后面）');
  view.doc.activeElement.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.ok(view.doc.activeElement === expected[expected.length - 1], 'Shift+Tab 从关闭按钮反向到最后一项');
  view.doc.activeElement.fire('keydown', { key: 'Tab' });
  assert.ok(view.doc.activeElement === close, '再正向回到关闭按钮');

  // 宽屏：侧栏不是模态的，Tab 交给浏览器
  setViewport(view, 1280);
  const wide = cardOf(view, 'a1');
  wide.focus();
  view.click('[data-sa-id="a1"]');
  await flush();
  assert.ok(view.el('sa-app').getAttribute('data-sa-detail') === 'side', '宽屏是侧栏');
  assert.ok(view.doc.activeElement === wide, '侧栏不抢焦点');
  const passthrough = wide.fire('keydown', { key: 'Tab' });
  assert.ok(passthrough.defaultPrevented !== true, '侧栏打开时 Tab 不被拦截');
  assert.ok(view.doc.activeElement === wide, '焦点没有被页面挪动');
});

/* ======================================================================
 * P4 修复轮（fixpage）：失效实例遮罩链路、引用错误并入 sync、打开来源会话
 * ====================================================================== */
function toastText(view) { return view.el('sa-toast').hidden ? '' : view.el('sa-toast').textContent; }

test('失效实例遮罩链路：列表工具报 scope_unbound（no_scope）→ 下一次操作触发 sync → 快照 unbound → 整页遮罩并清空', async () => {
  const tools = readyTools();
  tools.assets_references = () => ({ generation: 7, items: [], nextCursor: null });
  const view = await boot(tools);
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.el('sa-detail').hidden, false, '前置：详情开着');
  assert.equal(view.state().items.length, 3, '前置：列表有行');
  // 实例失效：worker 侧范围没了。列表的失败形态照工具契约：{error:{code, reason}}
  view.tool('assets_list', () => ({ error: { code: 'scope_unbound', reason: 'no_scope' } }));
  view.tool('assets_snapshot', () => snap({ status: 'unbound', scope: { kind: '', label: '', sessions: 0, membersComplete: true }, generation: 0 }));
  view.change('#sa-f-status', 'unavailable');   // 任一要重取列表的操作：loadFirst 失败 → listFailed → sync
  await flush();
  const app = view.el('sa-app');
  assert.equal(app.getAttribute('data-sa-masked'), '1', '整页转遮罩');
  assert.equal(view.el('sa-mask').hidden, false);
  assert.equal(view.el('sa-mask-title').textContent, '选择要查看的范围');
  assert.equal(view.state().phase, 'unbound');
  assert.deepEqual(view.state().items, [], '条目清空');
  assert.deepEqual(view.state().fileActions, { pending: {}, ask: null }, '在途与提问一并清空');
  assert.equal(view.state().selectedId, '');
  assert.equal(view.el('sa-detail').hidden, true, '详情关闭');
  assert.ok(callsOf(view, 'assets_snapshot').length >= 2, '失败并入了 sync（快照重取过）');
});

test('详情引用工具报实例失效：并入 sync，失效后只点详情也能转遮罩；其余错误仍留在引用区、不触发 sync', async () => {
  // 正例：引用工具回 scope_unbound，快照同步切到 unbound → 只点开详情就走到遮罩
  const tools = readyTools();
  tools.assets_references = () => ({ error: { code: 'scope_unbound', reason: 'no_scope' } });
  const view = await boot(tools);
  setViewport(view, 1280);
  view.tool('assets_snapshot', () => snap({ status: 'unbound', scope: { kind: '', label: '', sessions: 0, membersComplete: true }, generation: 0 }));
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.el('sa-mask').hidden, false, '失效后只点详情也能转遮罩');
  assert.equal(view.state().references.error, '', '错误码不再挂在引用区');
  assert.equal(view.el('sa-detail').hidden, true);
  assert.equal(callsOf(view, 'assets_snapshot').length, 3, '详情的失败并入了 sync；代际从 7 变 0 再触发一次整页重取');

  // 反例：普通失败（unavailable）仍是引用区的错误行，不触发 sync、不遮罩
  const calm = readyTools();
  calm.assets_references = () => ({ error: { code: 'unavailable' } });
  const view2 = await boot(calm);
  setViewport(view2, 1280);
  view2.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(view2.el('sa-mask').hidden, true, '不遮罩');
  assert.equal(view2.state().references.error, 'unavailable', '错误留在引用区状态里');
  assert.ok(view2.text().indexOf('引用记录暂时读不到，请刷新后重试。') >= 0, '引用区给错误说明');
  assert.equal(callsOf(view2, 'assets_snapshot').length, 1, '没有触发 sync');
});

test('引用行的「打开来源会话」：入参只有 refId 与 generation；成功 / 宿主无入口 / 其余错误三种提示；旧格式行不渲染按钮', async () => {
  let reply = { ok: true, generation: 7, sessionId: 's9' };
  const tools = readyTools();
  tools.assets_references = () => ({ generation: 7, items: [
    { refId: 'ref-1', sessionId: 's9', sessionTitle: '来源会话', archived: false, time: T0 },
    { sessionId: 's8', sessionTitle: '旧格式引用', time: T0 },
  ], nextCursor: null });
  tools.assets_open_session = (input) => { tools.lastOpen = input; return reply; };
  const view = await boot(tools);
  setViewport(view, 1280);
  view.click('[data-sa-id="a0"]');
  await flush();
  assert.equal(view.qa('#sa-detail-reflist .sa-refrow').length, 2, '两条引用都在');
  const navs = view.qa('#sa-detail-reflist [data-sa-action="refs-open-session"]');
  assert.equal(navs.length, 1, '只有带 refId 的行有「打开来源会话」');
  assert.equal(navs[0].getAttribute('data-sa-ref'), 'ref-1');
  assert.equal(navs[0].getAttribute('aria-label'), '打开来源会话', '图标按钮有可访问名称');
  // 正例：成功 → 常量提示
  view.click('#sa-detail-reflist [data-sa-action="refs-open-session"]');
  await flush();
  assert.deepEqual(tools.lastOpen, { refId: 'ref-1', generation: 7 }, '入参只有 refId 与 generation（代际回显）');
  assert.equal(toastText(view), '已跳转到来源会话。');
  view.advance(3000);
  // 反例 1：宿主没有会话导航入口 → 专属句
  reply = { error: { code: 'navigation_unsupported' } };
  view.click('#sa-detail-reflist [data-sa-action="refs-open-session"]');
  await flush();
  assert.equal(toastText(view), '当前宿主不支持从资源跳转会话。');
  view.advance(3000);
  // 反例 2：其余错误按失败原因表
  reply = { error: { code: 'denied' } };
  view.click('#sa-detail-reflist [data-sa-action="refs-open-session"]');
  await flush();
  assert.equal(toastText(view), '出于安全，这个位置不能从这里操作。');
  // 行为本色不变：点行本身仍是「查看该会话的资源」
  view.click('#sa-detail-reflist [data-sa-action="scope-session"]');
  await flush();
  assert.deepEqual(lastCall(view, 'assets_targets').input, { session: 's9' }, '引用行的原有行为不被新按钮挤掉');
  // 320 宽：按钮走既有 .sa-btn（尺寸全在样式里），行内省略规则不动
  setViewport(view, 320);
  await flush();
  const nav = view.q('#sa-detail-reflist [data-sa-action="refs-open-session"]');
  assert.ok(nav.classList.contains('sa-btn') && nav.classList.contains('sa-btn-ghost'), '小按钮走统一样式');
  assert.ok(!nav.getAttribute('style'), '没有内联固定宽高');
  assert.ok(/\.sa-refname \{[^}]*display:\s*block;/.test(pageSource().match(/<style>([\s\S]*?)<\/style>/)[1]), '行内省略规则在（.sa-refname 的行内布局不被挤破）');
});
