'use strict';
/* tests/community-view-identity.test.cjs —— 身份接线（主控 lead；src/community-view/69-identity.js
 * + 40-api.js 并入钩子 + 59-detail.js 身份重画分支）的离线回归。夹具：
 * tests/helpers/community-view-harness.cjs（内存拼接分片＋assets-view-dom 桩＋假时钟＋可编程
 * callTool），零真实网络。
 * 覆盖：挂载恰 1 次 community_status（零 gh）并按白名单并入身份、桥缺席零调用零报错、
 * zcIdentityKeyOf 白名单矩阵（形状不明返回 null＝不改）、community_login 回包在调用方 .then
 * 之前已并入（composer 连接流程草稿身份键零手动写入即切换）、disconnect 回包归 guest、
 * comment_verify switched:true 恰补 1 次快照（单飞）、失败回包保留旧身份零通知、等值回包零重画、
 * 卸载复位零通知且迟到回包不复活、重挂重读、59-detail 身份变化就地重画本人管理入口（零工具
 * 调用、分页滚动内容不丢）、69 分片静态守卫、50 次打开↔关闭资源配平。
 * 断言写法遵守仓库约定：DOM 存在性用 assert.ok(x === null)／节点同一性用 assert.ok(a === b)
 * （SNode 图 inspect 楔死防护，见夹具头注）。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, hangTool, callsOf, SRC_DIR } = H;

const EMPTY_LIST = { ok: true, items: [] };
const IDENTITY_SRC = path.join(SRC_DIR, '69-identity.js');

/* 扩展侧 authSnapshot 同款快照（extension-community.cjs authSnapshot：auth/identityKey/identity） */
const snap = (login) => login === null
  ? { auth: 'guest', identityKey: 'guest', identity: null }
  : { auth: 'connected', identityKey: 'user:' + login, identity: { login: login, id: 1, avatarUrl: null } };
const TOOLS_GUEST = { community_list: EMPTY_LIST, community_ready: { ok: true }, community_status: Object.assign({ ok: true, inFlight: null, inFlightType: null }, snap(null)) };
const TOOLS_ALICE = { community_list: EMPTY_LIST, community_ready: { ok: true }, community_status: Object.assign({ ok: true, inFlight: null, inFlightType: null }, snap('alice')) };
const boot = (tools, opts) => H.boot(Object.assign({}, TOOLS_GUEST, tools || {}), opts);

const moduleEntry = (view, name) => {
  const entry = view.zc.modules.find((m) => m.name === name);
  assert.ok(entry !== undefined, '前置：' + name + ' 模块在册');
  return entry;
};
const docListenerCount = (view) => Object.values(view.doc.listeners).reduce((n, list) => n + list.length, 0);

/* ======================================================================
 * ① keyOf 白名单矩阵（纯函数；null＝形状不明「不改」）
 * ====================================================================== */
test('zcIdentityKeyOf 白名单矩阵：identityKey 直取、auth+login 回退、断开归 guest、形状不明 null', async () => {
  const view = await boot();
  const keyOf = view.zc.identity.keyOf;
  /* identityKey 命中白名单：原样 */
  assert.equal(keyOf({ identityKey: 'guest' }), 'guest');
  assert.equal(keyOf({ identityKey: 'user:alice' }), 'user:alice');
  assert.equal(keyOf({ identityKey: 'user:A-b9' }), 'user:A-b9');
  /* identityKey 越界：不带 auth（形状不明）→ null；带 auth+login → 回退 user:<login> */
  assert.equal(keyOf({ identityKey: 'user:bad$x' }), null);
  assert.equal(keyOf({ identityKey: 'user:' + 'a'.repeat(40) }), null);
  assert.equal(keyOf({ identityKey: 'nonsense' }), null);
  assert.equal(keyOf({ identityKey: 'user:bad$x', auth: 'connected', identity: snap('alice').identity }), 'user:alice');
  assert.equal(keyOf({ identityKey: 7, auth: 'connected', identity: { login: 'bob', id: 2, avatarUrl: null } }), 'user:bob');
  /* auth==="connected" + 合法 identity.login：拼 user:<login> */
  assert.equal(keyOf({ auth: 'connected', identity: { login: 'alice', id: 1, avatarUrl: null } }), 'user:alice');
  /* auth 在而 identityKey 缺（已断开等）：guest——connected 但 login 非法同样按规则序落 guest */
  assert.equal(keyOf({ auth: 'guest', identity: null }), 'guest');
  assert.equal(keyOf({ auth: 'disconnected' }), 'guest');
  assert.equal(keyOf({ auth: 'connected', identity: null }), 'guest');
  assert.equal(keyOf({ auth: 'connected', identity: { login: 'bad$x' } }), 'guest');
  assert.equal(keyOf({ auth: 'connected' }), 'guest');
  /* 形状不明（auth 与 identityKey 都没有）→ null＝不改：宁可保留旧身份 */
  assert.equal(keyOf({}), null);
  assert.equal(keyOf({ identity: { login: 'alice' } }), null);
  assert.equal(keyOf(null), null);
  assert.equal(keyOf(undefined), null);
  assert.equal(keyOf('user:alice'), null);
  assert.equal(keyOf(42), null);
});

/* ======================================================================
 * ② 挂载恰 1 次 community_status 并入；等值回包零重画
 * ====================================================================== */
test('挂载恰 1 次 community_status（键 {}，零 gh）且并入 user:alice；composer/身份键同步；等值回包零重画', async () => {
  const view = await boot(TOOLS_ALICE);
  await flush();
  const statuses = callsOf(view, 'community_status');
  assert.equal(statuses.length, 1, '页面打开恰 1 次连接态快照');
  assert.deepEqual(statuses[0].input, {}, '空输入（扩展侧零 gh 快照）');
  assert.equal(view.state().communityIdentity, 'user:alice', '身份已并入状态');
  assert.equal(view.zc.identity.current(), 'user:alice', '接口面 current');
  assert.equal(view.zc.composer.identityKey(), 'user:alice', 'composer 草稿身份键同源（零手动写状态）');
  const quickBefore = view.el('zc-quick-title');
  const statusAgain = Object.assign({ ok: true }, snap('alice'));
  view.tool('community_status', statusAgain);
  view.zc.identity.refresh();
  await flush();
  assert.equal(callsOf(view, 'community_status').length, 2, 'refresh 恰再发一次');
  assert.equal(view.state().communityIdentity, 'user:alice', '等值并入不改状态');
  assert.ok(view.el('zc-quick-title') === quickBefore, '等值回包零 zcSetState 通知（快捷条节点未重建）');
});

test('启动并入 guest：undefined→guest 恰一次写入，58 的 seenIdentity 基线不受扰动（零多余重画）', async () => {
  const view = await boot();
  await flush();
  assert.equal(view.state().communityIdentity, 'guest', 'guest 快照并入');
  assert.equal(view.zc.identity.current(), 'guest');
  const quickBefore = view.el('zc-quick-title');
  view.tool('community_status', Object.assign({ ok: true }, snap(null)));
  view.zc.identity.refresh();
  await flush();
  assert.ok(view.el('zc-quick-title') === quickBefore, 'guest→guest 等值：快捷条不重画');
});

/* ======================================================================
 * ③ 桥缺席：零调用零报错
 * ====================================================================== */
test('桥缺席：mount 静默零调用零报错，身份按 guest 缺省', async () => {
  const view = await H.boot({}, { bridge: false });
  await flush();
  assert.equal(view.calls.length, 0, '缺桥一次工具调用都不发');
  assert.equal(view.phase(), 'error', '骨架照旧落 unsupported 错误态（既有语义）');
  assert.equal(view.state().lastError, 'unsupported');
  assert.equal(view.zc.identity.current(), 'guest', '身份缺省 guest');
});

/* ======================================================================
 * ④ community_login 回包在调用方 .then 之前已并入
 * ====================================================================== */
test('community_login 回包在调用方 .then 之前已并入身份（直探 api.login）', async () => {
  const view = await boot();
  await flush();
  view.tool('community_login', Object.assign({ ok: true, switched: false }, snap('alice')));
  let atThen = null;
  const pending = view.zc.api.login('connect');
  pending.then(function () { atThen = view.zc.identity.current(); });
  await flush();
  assert.equal(atThen, 'user:alice', '调用方 .then 跑之前状态已是新身份（40-api 钩子语义）');
});

test('composer 连接流程：连接成功草稿身份键已切换（零手动写状态）；授权成功自动提交', async () => {
  let topicCalls = 0;
  const view = await boot({
    community_topic: () => {
      topicCalls += 1;
      return topicCalls === 1 ? { ok: false, error: 'not_connected' } : { ok: true, number: 5, html_url: null };
    },
    community_login: Object.assign({ ok: true, switched: false }, snap('alice')),
  });
  await flush();
  assert.equal(view.zc.composer.identityKey(), 'guest', '前置：连接前按游客');
  view.q('#zc-quick-title').value = '标题';
  view.q('#zc-quick-title').fire('input', {});
  view.click('#zc-quick-start');   /* W1 复刻：直接发送（无确认框），未连接 → 内联授权条 */
  await flush();
  assert.equal(topicCalls, 1, '前置：未连接失败');
  assert.ok(view.q('.zc-auth-bar') !== null && view.q('.zc-auth-bar').textContent.includes('需要免密连接 GitHub'), '内联授权条在场');
  view.click('#zc-comp-connect');
  await flush();
  assert.equal(view.zc.identity.current(), 'user:alice', '连接回包已并入身份（零手动写状态）');
  assert.equal(view.zc.composer.identityKey(), 'user:alice', '草稿身份键已切换');
  assert.equal(topicCalls, 2, '授权成功自动提交（快照重放）');
  assert.ok(view.el('zc-toast').textContent.includes('已创建新话题 #5 并切入讨论串。'), '提交成功收口（W1 新话题文案）');
  view.advance(3200);
});

/* ======================================================================
 * ⑤ disconnect 回包归 guest
 * ====================================================================== */
test('disconnect 回包（auth guest 快照）并入后身份归 guest', async () => {
  const view = await boot(TOOLS_ALICE);
  await flush();
  assert.equal(view.zc.identity.current(), 'user:alice', '前置：已连接');
  view.tool('community_login', Object.assign({ ok: true }, snap(null)));
  const pending = view.zc.api.login('disconnect');
  pending.then(function () {
    assert.equal(view.zc.identity.current(), 'guest', '.then 时已是 guest');
  });
  await flush();
  assert.equal(view.state().communityIdentity, 'guest');
  assert.equal(view.zc.composer.identityKey(), 'guest');
});

/* ======================================================================
 * ⑥ comment_verify switched:true → 恰补 1 次快照（单飞）
 * ====================================================================== */
test('comment_verify switched:true 恰补 1 次 community_status；单飞：在途不重复发', async () => {
  let statusCalls = 0;
  const view = await boot({
    community_status: () => { statusCalls += 1; return Object.assign({ ok: true }, snap('alice')); },
    community_comment_verify: { ok: true, posted: false, switched: true },
  });
  await flush();
  assert.equal(statusCalls, 1, '前置：挂载读 1 次');
  const pending = view.zc.api.commentVerify({ issue: 7, body: '正文', since: '2026-01-01T00:00:00Z' });
  await flush();
  assert.equal(statusCalls, 2, 'switched 回包并入恰补 1 次快照');
  await pending; await flush();
  assert.equal(statusCalls, 2, 'verify 自身不重复触发');
  view.zc.identity.refresh();
  view.zc.identity.refresh();
  await flush();
  assert.equal(statusCalls, 3, '并发单飞：两次同步 refresh 只发一次');
});

/* ======================================================================
 * ⑦ 失败回包保留旧身份且零通知
 * ====================================================================== */
test('失败回包保留旧身份且零通知：无身份字段的失败 data 与桥异常都不翻身份', async () => {
  const view = await boot(TOOLS_ALICE);
  await flush();
  const quickBefore = view.el('zc-quick-title');
  view.tool('community_status', { ok: false, error: 'server_error' });
  view.zc.identity.refresh();
  await flush();
  assert.equal(view.state().communityIdentity, 'user:alice', '失败（data 无身份字段→keyOf null）不改');
  view.tool('community_status', () => { throw new Error('bridge refused'); });
  view.zc.identity.refresh();
  await flush();
  assert.equal(view.state().communityIdentity, 'user:alice', '桥拒绝（normalize code 错误态）不改');
  view.tool('community_status', () => { const h = hangTool(); return h; });
  view.zc.identity.refresh();
  view.advance(15000);
  await flush();
  assert.equal(view.state().communityIdentity, 'user:alice', '超时（无 data）不改');
  assert.ok(view.el('zc-quick-title') === quickBefore, '全程零身份通知（快捷条节点未重建）');
});

/* ======================================================================
 * ⑧ 卸载复位零通知、迟到回包不复活、重挂重读
 * ====================================================================== */
test('卸载复位不走通知（状态归 undefined）；迟到回包不复活；重挂恰重读 1 次', async () => {
  const hang = hangTool();
  const view = await boot({ community_status: () => hang });
  await flush();
  assert.equal(callsOf(view, 'community_status').length, 1, '前置：挂载读在途');
  assert.equal(view.state().communityIdentity, undefined, '前置：回包未到，身份未写');
  const quickBefore = view.el('zc-quick-title');
  moduleEntry(view, 'identity').module.unmount();   /* 只卸 identity：壳不 abortAll，让真回包迟到 */
  await flush();
  assert.equal(view.state().communityIdentity, undefined, '复位为缺缺席（不走 zcSetState）');
  assert.ok(view.el('zc-quick-title') === quickBefore, '复位零通知');
  assert.equal(view.zc.identity.current(), 'guest', '缺席按 guest');
  hang.resolve(Object.assign({ ok: true }, snap('alice')));   // 迟到的真回包
  await flush();
  assert.equal(view.state().communityIdentity, undefined, '迟到回包不复活（live 闸＋挂载代次双守卫）');
  assert.ok(view.el('zc-quick-title') === quickBefore, '迟到回包零通知');
  /* 重挂重读：恰 1 次新调用并入 */
  const statusTool = Object.assign({ ok: true }, snap('alice'));
  view.tool('community_status', statusTool);
  moduleEntry(view, 'identity').module.mount();
  await flush();
  const statuses = callsOf(view, 'community_status');
  assert.equal(statuses.length, 2, '重挂恰重读 1 次');
  assert.deepEqual(statuses[1].input, {});
  assert.equal(view.state().communityIdentity, 'user:alice', '重挂重读并入');
  moduleEntry(view, 'identity').module.unmount();
  assert.equal(view.state().communityIdentity, undefined, '再卸载再复位');
});

/* ======================================================================
 * ⑨ 59-detail 身份变化就地重画本人管理入口
 * ====================================================================== */
const WEB = 'https://github.com/ByteRax/zcode-token-usage-statusbar/';
const detailTopic = { ok: true, status: 200, topic: { number: 7, title: '详情七', state: 'open', kind: 'issue', status: 'open', draft: false, author: 'alice', authorAvatar: null, labels: [], body: '正文', bodyTruncated: false, bodyLength: 2, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', closedAt: null, commentsCount: 2, locked: false, pull: null }, links: { original: WEB + 'issues/7', commentsAnchor: WEB + 'issues/7#comments' } };
const detailComment = (id, over) => Object.assign({ id, type: 'issue', author: 'bob', authorAvatar: null, body: '评论 ' + id, bodyTruncated: false, createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z', htmlUrl: WEB + 'issues/7#issuecomment-' + id, review: null }, over || {});
const DETAIL_TOOLS = {
  community_detail: detailTopic,
  community_comments: () => ({ ok: true, issue: 7, items: [detailComment(601, { author: 'alice' }), detailComment(602)], page: 1, perPage: 25, hasNext: true, totalPages: null, review: null, deduped: 0, truncated: false }),
  community_reaction_list: { ok: true, items: [] },
};
const manageOf = (view, id) => {
  const node = view.el('zc-comment-' + id);
  if (node === null) return null;
  return { edit: node.querySelector('.zc-comment-edit'), del: node.querySelector('.zc-comment-delete') };
};

test('详情打开中身份并入：本人评论管理入口就地翻面（零工具调用、分页滚动内容不丢）；游客/他人评论无入口', async () => {
  const view = await boot(DETAIL_TOOLS);
  await flush();
  view.zc.select(7);
  await flush();
  assert.ok(view.el('zc-comment-601') !== null, '前置：评论已挂载');
  assert.ok(manageOf(view, 601).edit === null, '游客身份：本人评论暂无编辑入口');
  const container = view.el('zc-detail');
  container.scrollTop = 120;   // 桩上任意锚值：重画不得复位滚动
  const listBefore = view.el('zc-detail').querySelector('#zc-detail-comments');
  const nodeBefore = view.el('zc-comment-601');
  const detailCalls = callsOf(view, 'community_detail').length;
  const commentsCalls = callsOf(view, 'community_comments').length;
  const statusTool = Object.assign({ ok: true }, snap('alice'));
  view.tool('community_status', statusTool);
  view.zc.identity.refresh();   // 身份经真实路径并入（zcSetState 通知 → 59-detail onState）
  await flush();
  const alice = manageOf(view, 601);
  assert.ok(alice.edit !== null && alice.del !== null, '身份并入后本人评论出现编辑/删除入口');
  assert.ok(manageOf(view, 602).edit === null, '他人评论仍无入口');
  assert.equal(callsOf(view, 'community_detail').length, detailCalls, '零重取详情');
  assert.equal(callsOf(view, 'community_comments').length, commentsCalls, '零重取评论（分页保持）');
  assert.equal(container.scrollTop, 120, '滚动位置不复位');
  assert.ok(view.el('zc-comment-601') !== nodeBefore, '评论节点被就地重建（入口随节点重画）');
  /* C05（IMP-D）起评论首页后自动续取、无「加载更多」钮：hasNext 分页语义改由自动续取承担，
     这里只钉评论区容器与计数不被身份重画破坏。 */
  assert.ok(view.el('zc-detail').querySelector('#zc-detail-comments') === listBefore, '评论区容器未整体重建');
  assert.ok(view.el('zc-detail').querySelector('.zc-stream-title').textContent.includes('实时跟帖楼层 (2)'), '评论计数不变');
  /* 改回游客：入口就地消失，仍零工具调用 */
  view.tool('community_status', Object.assign({ ok: true }, snap(null)));
  view.zc.identity.refresh();
  await flush();
  assert.ok(manageOf(view, 601).edit === null, '身份回游客：入口就地摘除');
  assert.equal(callsOf(view, 'community_comments').length, commentsCalls, '仍零重取');
});

test('详情关闭态身份并入：只记账不渲染；重开按新身份画入口；review 行评论恒无入口', async () => {
  const view = await boot({
    community_detail: detailTopic,
    community_comments: () => ({ ok: true, issue: 7, items: [detailComment(603, { author: 'alice', type: 'review', review: { reviewId: 9, path: 'p', line: 1, originalLine: 1, inReplyToId: null } }), detailComment(604, { author: 'alice' })], page: 1, perPage: 25, hasNext: false, totalPages: null, review: null, deduped: 0, truncated: false }),
    community_reaction_list: { ok: true, items: [] },
  });
  await flush();
  const statusTool = Object.assign({ ok: true }, snap('alice'));
  view.tool('community_status', statusTool);
  view.zc.identity.refresh();   // 关闭态并入：无详情可重画
  await flush();
  assert.equal(callsOf(view, 'community_detail').length, 0, '关闭态零详情调用');
  view.zc.select(7);
  await flush();
  assert.ok(manageOf(view, 604).edit !== null, '重开直接按当前身份画入口');
  assert.ok(manageOf(view, 603).edit === null, 'review 行评论一律无入口');
});

/* ======================================================================
 * ⑩ 69 分片静态守卫
 * ====================================================================== */
test('静态守卫：69-identity 顶层只声明＋一行 register；零定时器/观察器/监听/直连/存储', () => {
  const src = fs.readFileSync(IDENTITY_SRC, 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
  const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\()/;
  const offenders = [];
  code.split('\n').forEach((line, index) => {
    if (!/^ {4}\S/.test(line)) return;
    if (!allowed.test(line)) offenders.push((index + 1) + ': ' + line.trim().slice(0, 70));
  });
  assert.deepEqual(offenders, [], '顶层出现声明以外的语句');
  assert.equal((code.match(/ZC\.register\(/g) || []).length, 1, '登记恰一处（缺省追加，不用 at）');
  const forbidden = [
    [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
    [/\binnerHTML\b/, 'innerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
    [/\bEventSource\b/, 'EventSource'], [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'],
    [/\bsetTimeout\b/, 'setTimeout'], [/\bsetInterval\b/, 'setInterval'], [/requestAnimationFrame/, 'requestAnimationFrame'],
    [/MutationObserver/, 'MutationObserver'], [/ResizeObserver/, 'ResizeObserver'], [/IntersectionObserver/, 'IntersectionObserver'],
    [/\baddEventListener\b/, 'DOM 监听'], [/\bdocument\b\s*\./, 'document 访问'],
    [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
    [/javascript:/i, '伪协议字面量'],
  ];
  const hits = forbidden.filter(([re]) => re.test(code)).map(([, name]) => name);
  assert.deepEqual(hits, [], '出现禁用接口: ' + hits.join('、'));
  assert.ok(!/github\.com/i.test(src) && !/https?:\/\//.test(src), '零连续仓库域名字面量与协议串');
});

/* ======================================================================
 * ⑪ 50 次打开↔关闭：每轮恰 1 次 community_status、关闭归零、资源配平
 * ====================================================================== */
test('50 次打开↔关闭：每次打开恰 1 次 community_status（键 {}），关闭后状态复位、零新增监听/定时器', async () => {
  const view = await boot();
  await flush();
  const names = view.zc.modules.map((e) => e.name).join(',');
  const mountAll = () => { for (const e of view.zc.modules) { if (e.module && e.module.mount) e.module.mount(); } };
  const unmountAll = () => { for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) { const m = view.zc.modules[i].module; if (m && m.unmount) m.unmount(); } };
  unmountAll();
  await flush();
  assert.equal(view.state().communityIdentity, undefined, '关闭态身份缺席');
  let perCycle = null;
  for (let i = 1; i <= 50; i += 1) {
    const before = callsOf(view, 'community_status').length;
    mountAll();
    await flush();
    const statuses = callsOf(view, 'community_status');
    assert.equal(statuses.length - before, 1, '第 ' + i + ' 轮打开恰 1 次快照');
    assert.deepEqual(statuses[statuses.length - 1].input, {}, '输入恒为空对象');
    assert.equal(view.state().communityIdentity, 'guest', '第 ' + i + ' 轮并入 guest');
    unmountAll();
    await flush();
    assert.equal(view.state().communityIdentity, undefined, '第 ' + i + ' 轮关闭复位');
    const delta = callsOf(view, 'community_status').length - before;
    if (perCycle === null) perCycle = delta;
    assert.equal(delta, perCycle, '每轮快照增量恒定（无重复挂载多发）');
  }
  assert.equal(callsOf(view, 'community_status').length, 51, '总量＝挂载首读＋50 轮（零隐藏多发）');
  assert.equal(view.zc.modules.map((e) => e.name).join(','), names, '模块登记序稳定（无重复登记）');
  assert.equal(docListenerCount(view), 0, '关闭终态 document 级监听归零');
  assert.equal(view.clock.pending(), 0, '关闭终态挂起定时器归零');
});

/* ======================================================================
 * T061 community_oauth 回包并入（absorb 名单增补）
 * ====================================================================== */
test('community_oauth 回包在调用方 .then 之前已并入身份：authorized → user:<login>；pending 等无身份回包不动', async () => {
  const view = await boot();
  await flush();
  /* authorized 回包（扩展侧工具带 authSnapshot：auth + identityKey + identity）与 login 同款并入 */
  view.tool('community_oauth', (input) => {
    if (input.action !== 'poll') return { ok: true };
    return { ok: true, status: 'authorized', auth: 'connected', identityKey: 'user:octo', identity: { login: 'octo', id: 9, avatarUrl: null } };
  });
  let atThen = null;
  const pending = view.zc.api.oauth('poll');
  pending.then(function () { atThen = view.zc.identity.current(); });
  await flush();
  assert.equal(atThen, 'user:octo', 'authorized 回包并入（调用方 .then 之前生效）');

  /* pending 回包带 gh 游客快照（auth:"guest" + identityKey:"guest"）：并入归 guest，不误翻身份 */
  view.tool('community_oauth', (input) => {
    if (input.action !== 'poll') return { ok: true };
    return { ok: true, status: 'pending', auth: 'guest', identityKey: 'guest', identity: null };
  });
  await view.zc.api.oauth('poll');
  await flush();
  assert.equal(view.zc.identity.current(), 'guest', 'pending 快照并入归 guest');

  /* 失败回包无身份字段：保留旧身份（与 login／status 失败同纪律） */
  view.tool('community_oauth', { ok: false, error: 'denied' });
  await view.zc.api.oauth('poll');
  await flush();
  assert.equal(view.zc.identity.current(), 'guest', '失败回包不改身份');
});

/* ======================================================================
 * ⑫ 读链补问（自动鉴权配套）：扩展侧读入口先自动接入 gh，挂载时那次零 gh 快照可能早于接入
 *    落地而报 guest——首个读工具回包结算后补问恰一次 community_status（零 gh）；user: 不补问。
 * ====================================================================== */
test('读链补问：挂载快照先回 guest、首读回包结算后补问恰一次并吸收 user: 身份；第二个读回包不再补问', async () => {
  const hang = hangTool();
  let statusCalls = 0;
  const view = await boot({
    community_list: () => hang,
    community_status: () => { statusCalls += 1; return Object.assign({ ok: true }, snap(statusCalls >= 2 ? 'alice' : null)); },
  });
  await flush();
  assert.equal(statusCalls, 1, '前置：挂载快照恰 1 次且已结算');
  assert.equal(view.zc.identity.current(), 'guest', '前置：快照早于扩展侧自动接入而报 guest');
  hang.resolve({ ok: true, items: [] });   /* 首个读工具回包结算 */
  await flush();
  assert.equal(statusCalls, 2, '首读回包后恰补问一次 community_status（仍零 gh 快照）');
  assert.equal(view.state().communityIdentity, 'user:alice', '补问快照并入：页面拿到 connected 身份');
  assert.equal(view.zc.composer.identityKey(), 'user:alice', 'composer 身份键同步');
  /* 第二个读回包：补问已消耗（每次挂载至多一次）。 */
  view.tool('community_search', { ok: true, items: [] });
  await view.zc.api.call('community_search', { q: 'x' });
  await flush();
  assert.equal(statusCalls, 2, '第二个读回包不再补问');
});

test('读链补问：身份已是 user:（或挂载快照在途）时不补问——挂载恰 1 次语义保持', async () => {
  const view = await boot(TOOLS_ALICE);
  await flush();
  const before = callsOf(view, 'community_status').length;
  assert.equal(view.zc.identity.current(), 'user:alice', '前置：身份已是 user:');
  view.tool('community_list', EMPTY_LIST);
  await view.zc.api.call('community_list', {});
  await flush();
  assert.equal(callsOf(view, 'community_status').length, before, 'user: 身份：读回包零补问');
  /* 挂载快照在途时读回包先到：不烧掉唯一一次补问（由既有「挂载恰 1 次」用例共同钉住）。 */
});
