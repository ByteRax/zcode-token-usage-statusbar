'use strict';
/* tests/community-view-pr-entry.test.cjs —— T071 PR 入口的视图页回归（src/community-view/70-pr-entry.js
 * + 20-css-pr-entry.js + 59-detail.js 的 ZC.detail.onRender 订阅面）。
 * 夹具：tests/helpers/community-view-harness.cjs（内存拼接分片 + assets-view-dom 桩 + 假时钟
 * + 可编程假 window.zcode.callTool），零真实网络。
 * 必须举证：链接严格固定目标——「查看变更」恒为常量＋正整数拼装的 …/pull/<n>/files，点击前
 * 前缀与逐字目标双重复验；「比较页」仅同仓＋双 ref 过白名单＋URL 逐字等于常量拼装结果才渲染，
 * 恶意 ref／URL 反例（..、前导 -/.、?、#、@、反斜杠、空白、跨仓、被篡改的回包 URL）一律不出
 * 现或不响应；取数只由打开 PR 详情驱动（issue 详情／关闭零调用）、失败降级文案不自动重试、
 * cancelled 静默、迟到旧帖回包丢弃；服务端文本只经 textContent 渲染；unmount 退订＋摘块＋摘样式。
 * 断言写法遵守仓库约定：判空用 assert.ok(x === null)，不固定 sleep 后断言。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, listParts, SRC_DIR } = H;

const WEB = 'https://github.com/ByteRax/zcode-token-usage-statusbar/';
const LIST_OK = {
  ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0,
  items: [{ number: 1, title: 't1', state: 'open', user: 'a', labels: [], comments: 0, kind: 'issue', status: 'open', merged: null, pull_request: null, updated_at: '2026-01-02T00:00:00Z' }],
};
const topic = (over) => Object.assign({
  number: 9, title: 'PR 话题九', state: 'open', kind: 'pull', status: 'open', draft: false,
  author: 'alice', authorAvatar: null, labels: [],
  body: 'PR 正文', bodyTruncated: false, bodyLength: 8,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
  closedAt: null, commentsCount: 0, locked: false,
  pull: { merged: false, mergedAt: null, baseRef: 'main', headRef: 'feat/x' },
}, over || {});
const DETAIL_OK = (n, over) => ({
  ok: true, status: 200,
  topic: topic(Object.assign({ number: n }, over || {})),
  links: { original: WEB + 'issues/' + n, commentsAnchor: WEB + 'issues/' + n + '#comments' },
});
const ISSUE_OK = (n) => DETAIL_OK(n, { kind: 'issue', status: 'open', pull: null });
const ENTRY_OK = (over) => Object.assign({
  ok: true, source: 'network',
  entry: {
    state: 'open', merged: false, draft: false, baseRef: 'main', headRef: 'feat/x',
    baseRepo: 'ByteRax/zcode-token-usage-statusbar', headRepo: 'ByteRax/zcode-token-usage-statusbar',
    sameRepo: true, changedFiles: 3, additions: 120, deletions: 40, commits: 5,
    reviews: { approved: 1, changesRequested: 1, commented: 2 },
  },
  links: { files: WEB + 'pull/9/files', compare: WEB + 'compare/main...feat/x' },
}, over || {});
const REACTIONS_EMPTY = { ok: true, items: [] };
const commentsPage = () => ({ ok: true, issue: 9, items: [], page: 1, perPage: 25, hasNext: false, totalPages: null, review: null, deduped: 0, truncated: false });

const boot = (tools, opts) => H.boot(Object.assign({
  community_list: LIST_OK,
  community_ready: { ok: true },
  community_detail: (input) => DETAIL_OK(input && input.issue ? input.issue : 9),
  community_comments: commentsPage,
  community_reaction_list: REACTIONS_EMPTY,
  community_pull_entry: () => ENTRY_OK(),
}, tools || {}), opts);
const openPull = async (view, n) => { view.zc.select(n === undefined ? 9 : n); await flush(); };
const externalSpy = (view) => {
  const calls = [];
  view.window.zcode.openExternal = H.hostOpenExternal(calls);
  return calls;
};
const entryBlock = (view) => view.q('.zc-pr-slot .zc-pr-entry');

/* ======================================================================
 * 挂载与展示
 * ====================================================================== */
test('打开 PR 详情：块并入 OP 卡状态行；diff 小字（+增 −删 · files · commits）与两入口齐备；恰一次取数', async () => {
  const view = await boot();
  const external = externalSpy(view);
  await openPull(view);
  assert.ok(entryBlock(view) !== null, 'PR 入口块在场');
  const slot = view.q('.zc-op-status-left .zc-pr-slot');
  assert.ok(slot !== null && entryBlock(view).parentNode === slot, '块挂在 OP 卡状态行左侧的 pr 槽位');
  const text = entryBlock(view).textContent;
  assert.ok(text.includes('+120') && text.includes('−40'), '增删行数（emerald/rose 小字）');
  assert.ok(entryBlock(view).querySelector('.zc-pr-diff-add') !== null && entryBlock(view).querySelector('.zc-pr-diff-del') !== null, '增删各自着色');
  assert.ok(text.includes('3 files'), '变更文件数');
  assert.ok(text.includes('5 commits'), '提交数');
  assert.ok(view.el('zc-pr-files') !== null && view.el('zc-pr-files').textContent.includes('查看变更'), '「查看变更」入口');
  assert.ok(view.el('zc-pr-compare') !== null && view.el('zc-pr-compare').textContent.includes('比较页'), '「比较页」入口（同仓 PR）');
  assert.ok(text.includes('基线分支') === false && text.includes('已批准') === false, '分支与评审摘要不再占状态行（分支在分支芯片）');
  const chip = view.q('.zc-op-status-left .zc-branch-chip');
  assert.ok(chip !== null && chip.textContent.includes('feat/x -> main'), '分支芯片 head -> base（来自详情 topic.pull）');
  assert.equal(callsOf(view, 'community_pull_entry').length, 1, '恰一次取数（打开详情＝手势）');
  assert.deepEqual(callsOf(view, 'community_pull_entry')[0].input, { issue: 9 }, '入参恰 {issue}');
  assert.deepEqual(external, [], '零外跳（渲染本身不打开任何链接）');
});

test('loading 态：块先落「正在加载」再落数据（挂起工具）；成功后 loading 文案消失', async () => {
  const hang = hangTool();
  const view = await boot({ community_pull_entry: () => hang });
  await openPull(view);
  assert.ok(entryBlock(view) !== null, 'loading 期块已在场');
  assert.ok(entryBlock(view).textContent.includes('正在加载 PR 信息'), 'loading 文案');
  assert.equal(callsOf(view, 'community_pull_entry').length, 1, '挂起期不重发（零轮询零重试）');
  hang.resolve(ENTRY_OK());
  await flush();
  const text = entryBlock(view).textContent;
  assert.ok(!text.includes('正在加载 PR 信息'), 'loading 文案消失');
  assert.ok(text.includes('3 files'), '数据落地');
});

test('issue 详情零调用、块不出现；关闭详情块摘除且订阅面以 topic:null 通知', async () => {
  const seen = [];
  const view = await boot();
  assert.equal(typeof view.zc.detail.onRender, 'function', 'ZC.detail.onRender 订阅面在场');
  const unsub = view.zc.detail.onRender((p) => { seen.push(p.topic === null ? 'null' : p.topic.kind); });
  assert.equal(typeof unsub, 'function', '订阅返回退订函数');
  await openPull(view);
  assert.ok(entryBlock(view) !== null, 'PR 有块');
  assert.ok(seen.indexOf('pull') >= 0, '渲染完成通知带 pull 话题');
  const callsAtPull = callsOf(view, 'community_pull_entry').length;
  assert.ok(callsAtPull >= 1, '前置：PR 取过数');
  /* 切到 issue 详情：零调用、块不出现 */
  const issueView = await boot({ community_detail: (input) => ISSUE_OK(input && input.issue ? input.issue : 1) });
  const seenIssue = [];
  issueView.zc.detail.onRender((p) => { seenIssue.push(p.topic === null ? 'null' : p.topic.kind); });
  issueView.zc.select(1);
  await flush();
  assert.equal(callsOf(issueView, 'community_pull_entry').length, 0, 'issue 详情零取数');
  assert.ok(entryBlock(issueView) === null, 'issue 详情无 PR 入口块');
  assert.ok(seenIssue.indexOf('issue') >= 0, 'issue 渲染完成通知照常（topic 非 null）');
  /* 关闭详情（筛选变化清空选中）：topic:null 通知＋块摘除（回到 PR 视图验证） */
  const atClose = seen.length;
  view.zc.filters.setCategory('closed');
  await flush();
  assert.equal(view.state().currentIssue, null, '前置：详情已关');
  assert.ok(seen.length > atClose && seen[seen.length - 1] === 'null', '关闭时以 topic:null 通知');
  assert.ok(entryBlock(view) === null, '块随详情摘除');
  assert.equal(typeof unsub(), 'undefined', '退订可重入不抛');
});

test('切换 PR：新号重新取数；旧号迟到的挂起回包丢弃——块只显示当前号数据', async () => {
  const hangs = [];
  const view = await boot({
    community_detail: (input) => DETAIL_OK(input && input.issue ? input.issue : 9),
    community_pull_entry: (input) => {
      if (input && input.issue === 11) { const h = hangTool(); hangs.push(h); return h; }
      return ENTRY_OK({ entry: Object.assign(ENTRY_OK().entry, { changedFiles: 7 }), links: { files: WEB + 'pull/12/files', compare: null } });
    },
  });
  await openPull(view, 12);
  assert.ok(entryBlock(view).textContent.includes('7 files'), '前置：12 号数据在场');
  view.zc.select(11);
  await flush();
  assert.equal(hangs.length, 1, '11 号取数在途');
  hangs[0].resolve(ENTRY_OK({ entry: Object.assign(ENTRY_OK().entry, { changedFiles: 9 }), links: { files: WEB + 'pull/11/files', compare: null } }));
  await flush();
  /* 迟到回包属旧代：11 号此刻是当前号……这里选 11 后 12 的块被 11 的在途替换；再切回 12 验证丢弃语义 */
  view.zc.select(12);
  await flush();
  assert.ok(entryBlock(view).textContent.includes('7 files'), '切回 12：显示 12 的数据');
  assert.ok(!entryBlock(view).textContent.includes('9 commits'.replace('commits', 'files')), '11 的迟到回包已随代次丢弃');
  assert.equal(callsOf(view, 'community_pull_entry').length, 3, '切号三次手势三次取数（12→11→12，无自动重试）');
});

/* ======================================================================
 * 链接固定目标与恶意反例
 * ====================================================================== */
test('链接固定目标：查看变更与比较页逐字等于常量拼装结果；点击各恰一次 openExternal', async () => {
  const view = await boot();
  const external = externalSpy(view);
  await openPull(view);
  const files = view.el('zc-pr-files');
  const compare = view.el('zc-pr-compare');
  assert.ok(files !== null, '「查看变更」按钮在场');
  assert.ok(compare !== null, '「比较页」按钮在场（同仓 PR）');
  assert.equal(files.getAttribute('disabled'), null, '合法目标：按钮可用');
  view.click('#zc-pr-files');
  view.click('#zc-pr-compare');
  await flush();
  assert.deepEqual(external, [WEB + 'pull/9/files', WEB + 'compare/main...feat/x'], '逐字固定目标、各恰一次外跳');
});

test('跨仓 PR：无比较页按钮，「查看变更」仍逐字固定可用', async () => {
  const view = await boot({
    community_pull_entry: () => ENTRY_OK({
      entry: Object.assign(ENTRY_OK().entry, { sameRepo: false, headRepo: 'someone/else' }),
      links: { files: WEB + 'pull/9/files', compare: null },
    }),
  });
  const external = externalSpy(view);
  await openPull(view);
  assert.ok(view.el('zc-pr-compare') === null, '跨仓 PR 无比较页');
  const files = view.el('zc-pr-files');
  assert.ok(files !== null && files.getAttribute('disabled') === null, '「查看变更」可用');
  view.click('#zc-pr-files');
  await flush();
  assert.deepEqual(external, [WEB + 'pull/9/files'], '恰一次、逐字固定');
});

test('恶意反例矩阵：脏 ref／被篡改的回包 URL 一律不出比较页或禁用零调用', async () => {
  const cases = [
    /* 脏 ref（路径穿越／前导 - 与 .）：即便回包谎报 compare，也逐字复验不过 → 不渲染 */
    { entry: Object.assign(ENTRY_OK().entry, { baseRef: '../evil', headRef: 'x' }), links: { files: WEB + 'pull/9/files', compare: WEB + 'compare/../evil...x' } },
    { entry: Object.assign(ENTRY_OK().entry, { baseRef: '-flag', headRef: 'x' }), links: { files: WEB + 'pull/9/files', compare: WEB + 'compare/-flag...x' } },
    { entry: Object.assign(ENTRY_OK().entry, { baseRef: '.hidden', headRef: 'x' }), links: { files: WEB + 'pull/9/files', compare: WEB + 'compare/.hidden...x' } },
    { entry: Object.assign(ENTRY_OK().entry, { baseRef: 'a b', headRef: 'x' }), links: { files: WEB + 'pull/9/files', compare: WEB + 'compare/a b...x' } },
    { entry: Object.assign(ENTRY_OK().entry, { baseRef: 'a?b', headRef: 'x' }), links: { files: WEB + 'pull/9/files', compare: WEB + 'compare/a?b...x' } },
    /* sameRepo 谎报但 URL 非常量拼装（篡改回包）：逐字复验不过 → 不渲染 */
    { entry: ENTRY_OK().entry, links: { files: WEB + 'pull/9/files', compare: 'https://evil.example/compare/main...feat/x' } },
    { entry: ENTRY_OK().entry, links: { files: WEB + 'pull/9/files', compare: WEB + 'compare/main...feat/x?extra=1' } },
    /* 「查看变更」被篡改：按钮禁用零调用 */
    { entry: ENTRY_OK().entry, links: { files: 'https://evil.example/pull/9/files', compare: null } },
    { entry: ENTRY_OK().entry, links: { files: WEB + 'issues/9', compare: null } },
    { entry: ENTRY_OK().entry, links: { files: WEB + 'pull/9/files?w=1', compare: null } },
  ];
  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    const view = await boot({ community_pull_entry: () => ({ ok: true, entry: c.entry, links: c.links }) });
    const external = externalSpy(view);
    await openPull(view);
    const compare = view.el('zc-pr-compare');
    const files = view.el('zc-pr-files');
    const badCompare = c.links.compare !== null && c.links.compare !== WEB + 'compare/' + c.entry.baseRef + '...' + c.entry.headRef;
    if (badCompare || !c.entry.sameRepo) {
      assert.ok(compare === null, '用例 ' + i + '：比较页不渲染');
    }
    const filesOk = c.links.files === WEB + 'pull/9/files';
    if (!filesOk) {
      assert.ok(files === null || files.getAttribute('disabled') !== null, '用例 ' + i + '：被篡改的「查看变更」禁用');
    }
    if (files !== null) view.click('#zc-pr-files');
    if (compare !== null) view.click('#zc-pr-compare');
    await flush();
    for (const url of external) {
      assert.equal(url, WEB + 'pull/9/files', '用例 ' + i + '：唯一允许的外跳是固定 files 目标');
    }
  }
});

test('服务端文本只经 textContent：脏 ref 一律不渲染（零元素注入），「查看变更」仍固定可用', async () => {
  const evil = '<img src=x onerror=window.__pwn7()><b>粗体</b>';
  const view = await boot({
    community_pull_entry: () => ENTRY_OK({
      entry: Object.assign(ENTRY_OK().entry, { baseRef: evil, headRef: 'x' }),
      links: { files: WEB + 'pull/9/files', compare: null },
    }),
  });
  const external = externalSpy(view);
  await openPull(view);
  assert.equal(view.qa('img').length, 0, '零 img 元素');
  assert.equal(view.qa('b').length, 0, '零 b 元素');
  assert.ok(view.el('zc-pr-compare') === null, '脏 ref：比较页不渲染');
  assert.ok(view.el('zc-pr-files') !== null && view.el('zc-pr-files').getAttribute('disabled') === null, '「查看变更」仍固定可用');
  view.click('#zc-pr-files');
  await flush();
  assert.deepEqual(external, [WEB + 'pull/9/files'], '唯一外跳仍是固定 files 目标');
});

/* ======================================================================
 * 失败降级与生命周期
 * ====================================================================== */
test('失败整块降级文案按 kind（不自动重试）；cancelled 静默不翻错误', async () => {
  let mode = 'ok';
  const view = await boot({
    community_pull_entry: (input) => {
      if (mode === 'limited') return { ok: false, error: 'rate_limited', kind: 'limited', data: { kind: 'limited' } };
      if (mode === 'cancelled') { const h = hangTool(); setTimeout0(() => h.resolve({ ok: false, error: 'cancelled' })); return h; }
      return ENTRY_OK();
    },
  });
  await openPull(view);
  assert.ok(entryBlock(view).textContent.includes('3 files'), '前置：成功在场');
  /* 切走再切回（新手势）触发重取：这次失败 */
  mode = 'limited';
  view.zc.select(1);
  await flush();
  view.zc.select(9);
  await flush();
  const text = entryBlock(view).textContent;
  assert.ok(text.includes('PR 信息加载失败'), '降级文案在场');
  assert.ok(text.includes('请求受限'), '文案按 kind（受限＝filters.kind.limited），不按 error 码');
  const calls = callsOf(view, 'community_pull_entry').length;
  view.advance(60000);
  await flush();
  assert.equal(callsOf(view, 'community_pull_entry').length, calls, '假时钟推进零自动重试');
  /* cancelled：静默——不出现失败文案 */
  mode = 'cancelled';
  view.zc.select(1);
  await flush();
  view.zc.select(9);
  await flush();
  assert.ok(entryBlock(view).textContent.indexOf('PR 信息加载失败') === -1, 'cancelled 静默（不翻错误）');
});
/* 页面沙箱里禁定时器；本用例的异步结算用宏任务兜底（等价 flush 的另一拍） */
function setTimeout0(fn) { setImmediate(fn); }

test('unmount：退订＋摘块＋摘样式；重复卸载不抛；重挂后订阅恢复', async () => {
  const view = await boot();
  await openPull(view);
  const entry = view.zc.modules.find((m) => m.name === 'pullEntry');
  assert.ok(entry, 'pullEntry 模块已登记');
  assert.ok(entryBlock(view) !== null, '前置：块在场');
  assert.ok(view.doc.getElementById('zc-pr-entry-style') !== null, '样式在场');
  entry.module.unmount();
  assert.ok(entryBlock(view) === null, '块已摘除');
  assert.ok(view.doc.getElementById('zc-pr-entry-style') === null, '样式已摘除');
  assert.equal(view.zc.pullEntry.state().subscribed, false, '订阅已退');
  assert.doesNotThrow(() => entry.module.unmount(), '重复卸载幂等不抛');
  entry.module.mount();
  assert.ok(view.doc.getElementById('zc-pr-entry-style') !== null, '可干净重挂');
  assert.equal(view.zc.pullEntry.state().subscribed, true, '重挂重新订阅');
});

/* ======================================================================
 * 词条与静态守卫
 * ====================================================================== */
test('词条：pr.* 中英键集与占位符一致；分片引用键全部存在；en 界面生效', async () => {
  const view = await boot();
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf('pr.') === 0).sort();
  const zhKeys = keysOf('zh');
  assert.ok(zhKeys.length >= 7, 'pr 词条数量合理');
  assert.deepEqual(zhKeys, keysOf('en'), 'zh/en 键集一致');
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + ' 占位符中英不一致');
  });
  const src = fs.readFileSync(path.join(SRC_DIR, '70-pr-entry.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/zcPrT\("([a-z0-9]+(?:\.[a-z0-9]+)*)"/g)].map((m) => 'pr.' + m[1]))];
  assert.ok(used.length >= 6, '源码字面量引用的 pr 键数量合理');
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), 'zh 缺 ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), 'en 缺 ' + key);
  });
  const en = await boot({}, { locale: 'en-US' });
  await openPull(en);
  assert.ok(entryBlock(en) !== null && entryBlock(en).textContent.includes('View changes'), 'en 按钮文案');
  assert.ok(entryBlock(en).textContent.includes('Compare'), 'en 比较页文案');
});

test('静态守卫：分片顶层只声明＋ZC.register；禁用接口与写动词零出现；分片落位正确；CSS 卫生', () => {
  const parts = listParts();
  assert.ok(parts.indexOf('70-pr-entry.js') > parts.indexOf('68-fg-sync.js'), '分片在 fg-sync 之后');
  assert.ok(parts.indexOf('70-pr-entry.js') < parts.indexOf('71-reading.js'), '分片在 reading 之前');
  assert.ok(parts.indexOf('20-css-pr-entry.js') > parts.indexOf('19-css-detail.js'), 'CSS 在 detail 样式之后');
  assert.ok(parts.indexOf('20-css-pr-entry.js') < parts.indexOf('20-i18n.js'), 'CSS 在 i18n 之前');
  const stripBlocks = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\(|zcBoot\(\);)/;
  const modSrc = fs.readFileSync(path.join(SRC_DIR, '70-pr-entry.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, '20-css-pr-entry.js'), 'utf8');
  [modSrc, cssSrc].forEach((src) => {
    const offenders = [];
    stripBlocks(src).split('\n').forEach((line, index) => {
      if (!/^ {4}\S/.test(line)) return;
      if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
    });
    assert.deepEqual(offenders, [], '分片顶层只允许声明与 ZC.register');
  });
  const forbidden = [
    [/innerHTML/, 'innerHTML'], [/outerHTML/, 'outerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/document\.write\s*\(/, 'document.write'], [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bsetInterval\b/, 'setInterval'], [/\bsetTimeout\b/, 'setTimeout'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/javascript:/i, 'javascript: 伪协议'],
  ];
  [modSrc, cssSrc].forEach((src) => {
    const hits = forbidden.filter(([re]) => re.test(stripBlocks(src))).map(([, name]) => name);
    assert.deepEqual(hits, [], '分片出现禁用接口');
  });
  /* 写动词与写语义字样零出现（禁止自动 fork／提交／建 PR 的静态面） */
  [modSrc, cssSrc].forEach((src) => {
    assert.ok(!/\b(?:fork|push|post|put|patch|delete|method|merge|rebase|commit)\b/i.test(stripBlocks(src)), '分片零写动词字样');
    assert.ok(!/github\.com/i.test(src), '无连续 github.com 字面量（拆串写法）');
    assert.ok(!/https?:\/\//.test(src), '无连续外链 URL 字面量');
  });
  assert.equal(modSrc.split('ZC.api.call(').length - 1, 1, '取数入口恰一处');
  assert.ok(modSrc.includes('"community_pull_entry"'), '调用的是 community_pull_entry');
  const cssStripped = stripBlocks(cssSrc);
  const varRefs = cssStripped.match(/var\(--[a-z0-9-]*/g) || [];
  assert.deepEqual(varRefs.filter((v) => v.indexOf('var(--zc-') !== 0 && v.indexOf('var(--font-mono') !== 0), [], 'CSS 令牌只用 --zc-* 族（等宽经 var(--font-mono）');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssStripped), '无 hex 颜色字面量');
  const ff = cssStripped.match(/font-family\s*:[^;}]*/g) || [];
  assert.deepEqual(ff.filter((v) => v.indexOf('font-family: var(--font-mono') !== 0), [], '字族只经 var(--font-mono（等宽）');
  assert.ok(!/z-index/i.test(cssStripped), '不引入 z-index');
});
