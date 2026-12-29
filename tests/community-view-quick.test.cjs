'use strict';
/* tests/community-view-quick.test.cjs —— T056 快捷弹幕（src/community-view/58-ticker-controls.js
 * 下半 quick 模块＋18-css-ticker-controls 的 .zc-qk 样式＋20-i18n quick.* 词条＋60-composer
 * 的 render 钩子）离线回归。夹具：tests/helpers/community-view-harness.cjs（内存拼接分片＋
 * assets-view-dom 桩＋假时钟＋可编程假 window.zcode.callTool）；community_quick_issue 工具按
 * 主控契约形状打桩（get／set 成功与 not-an-issue／locked／not_found 失败），全部 Mock、零真实
 * GitHub 写入。零真实 sleep：异步回包一律 await flush() 或假时钟 advance。
 * 覆盖（卡面举证）：未配置禁用零写调用、锁定禁用（detail 复核与发送回包两来路）、未连接禁用、
 * 首次公开发送确认（无确认零写、Enter 不提交、取消零调用输入保留、确认后恰一次）、IME 组合
 * Enter 不发送、在途闸连点单发、成功按 ID 去重（活动池 duplicates 与弹幕单份）、点击定位目标、
 * 失败保留输入、unknown_outcome 先查再重试、unmount 零残留、常量目标（ZC_QK_HALL_ISSUE，参考
 * ISSUE_NUMBER=161 同款：无绑定 UI，发送恒发综合讨论厅）、窄屏行为、词条对齐、静态守卫；
 * 第 2 稿回归（A06 §5）保留 F2／F4／B08／F5；F1／B06／F3 系绑定制用例随 2026-12-28 参考对齐撤销。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const H = require('./helpers/community-view-harness.cjs');
/* 跨路停补（不碰 tests/helpers）：48-filters（IMP-F1 在改）的暂停钮图标互换用了
 * parentNode.replaceChild，而 assets-view-dom 的 SNode 暂无该方法（helpers 归主控所有）——
 * 本文件作用域给原型补 market-view-harness 同款语义；主控把方法落进 assets-view-dom.cjs
 * 之后此补丁为无害冗余。 */
const { SNode } = require('./helpers/assets-view-dom.cjs');
if (typeof SNode.prototype.replaceChild !== 'function') {
  SNode.prototype.replaceChild = function (next, prev) {
    const i = this.children.indexOf(prev);
    if (i < 0) return this.appendChild(next);
    if (next.parentNode) next.parentNode.removeChild(next);
    this.children.splice(i, 1, next);
    next.parentNode = this;
    prev.parentNode = null;
    return prev;
  };
}

const { test, flush, plain, callsOf, assemble, extractScript } = H;

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src', 'community-view');
const SOURCE = fs.readFileSync(path.join(SRC_DIR, '58-ticker-controls.js'), 'utf8');
const CSS_SOURCE = fs.readFileSync(path.join(SRC_DIR, '18-css-ticker-controls.js'), 'utf8');
const I18N_SOURCE = fs.readFileSync(path.join(SRC_DIR, '20-i18n.js'), 'utf8');

/* 弹幕目标＝分片常量 ZC_QK_HALL_ISSUE（参考 ISSUE_NUMBER=161 同款）；从源码读出保证单一事实源 */
const ISSUE = Number(SOURCE.match(/ZC_QK_HALL_ISSUE = (\d+)/)[1]);
const TOPIC_TITLE = '综合讨论帖';
const PR_NUMBER = 900;        // set → invalid_input + detail:"not-an-issue"
const LOCKED_NUMBER = 901;    // set → locked
const MISSING_NUMBER = 404404; // set → not_found
const REPO_SLUG = 'ByteRax/zcode-token-usage-statusbar';
const at = (hours) => new Date(Date.parse('2026-12-01T00:00:00Z') + hours * 3600000).toISOString();

const fill = (view, sel, text) => {
  const node = typeof sel === 'string' ? view.q(sel) : sel;
  node.value = text;
  node.fire('input', {});
  return node;
};
const quickState = (view) => plain(view.zc.quick.state());
const dialogText = (view) => view.el('zc-dialog').textContent;

/* ---------- 工具桩 ---------- */
function makeQuick(opts = {}) {
  const bundle = { calls: [], store: { issue: opts.issue === undefined ? null : opts.issue }, failGet: !!opts.failGet };
  bundle.handler = (input) => {
    bundle.calls.push(plain(input));
    if (!input || input.action === 'get') {
      if (bundle.failGet) return { ok: false, error: 'read_failed' };
      return { ok: true, quickIssue: bundle.store.issue };
    }
    if (input.action === 'set') {
      if (input.confirmed !== true) return { ok: false, error: 'invalid_input' };
      if (input.issue === null) { bundle.store.issue = null; return { ok: true, quickIssue: null }; }
      const n = input.issue;
      if (!Number.isInteger(n) || n < 1) return { ok: false, error: 'invalid_input' };
      if (n === PR_NUMBER) return { ok: false, error: 'invalid_input', detail: 'not-an-issue' };
      if (n === LOCKED_NUMBER) return { ok: false, error: 'locked' };
      if (n === MISSING_NUMBER) return { ok: false, error: 'not_found' };
      bundle.store.issue = n;
      return { ok: true, quickIssue: n, topic: { number: n, title: TOPIC_TITLE, locked: false } };
    }
    return { ok: false, error: 'invalid_input' };
  };
  return bundle;
}
function makeDetail(opts = {}) {
  const bundle = { calls: [] };
  bundle.handler = (input) => {
    bundle.calls.push(plain(input));
    const n = input && input.issue;
    if (n === ISSUE || n === LOCKED_NUMBER) {
      const locked = n === LOCKED_NUMBER || opts.locked === true;
      return { ok: true, topic: { number: n, title: TOPIC_TITLE, state: 'open', locked } };
    }
    return { ok: false, error: 'not_found' };
  };
  return bundle;
}
function makeComment(opts = {}) {
  const bundle = { calls: [], hang: !!opts.hang, release: null, fail: opts.fail || '' };
  bundle.handler = (input) => {
    bundle.calls.push(plain(input));
    if (bundle.fail) return { ok: false, error: bundle.fail };
    const payload = { ok: true, id: (opts.startId || 9000) + bundle.calls.length, number: input.issue, html_url: opts.htmlUrl === undefined ? null : opts.htmlUrl, body: input.body };
    if (bundle.hang) {
      return new Promise((resolve) => { bundle.release = () => resolve(payload); });
    }
    return payload;
  };
  return bundle;
}
function makeVerify(opts = {}) {
  const bundle = { calls: [], result: opts.result || null };
  bundle.handler = (input) => {
    bundle.calls.push(plain(input));
    return bundle.result;
  };
  return bundle;
}

/* ---------- 视图装配 ---------- */
async function quickView(bundles, opts = {}) {
  const view = await H.boot({
    community_list: { ok: true, items: [] },
    community_ready: { ok: true },
    community_quick_issue: bundles.quick.handler,
    community_detail: bundles.detail.handler,
    community_comment: bundles.comment.handler,
    community_comment_verify: bundles.verify.handler,
  }, opts.harness || {});
  if (opts.connected !== false) {
    /* 与 composer 测试同款约定：identity 由主控接线写 ZC.state；这里直写＋显式 render 模拟
       zcOnState 重画（订阅路径另有用例走真实 sync 触发） */
    view.zc.state.communityIdentity = 'user:alice';
    view.zc.quick.render();
  }
  await flush();
  return view;
}
async function bindIssue(view, bundle, n) {
  fill(view, '#zc-qk-issue', String(n));
  view.click('#zc-qk-bind-set');
  await flush();
}
const qkDialog = (view) => view.el('zc-qk-dialog');
const sendBtn = (view) => view.el('zc-qk-send');

/* ======================================================================
 * A3 敏感串拦截（P0-1）：确认框之前查敏感串——命中保留输入、行内报错、零工具调用；
 * ZC.composer.sensitive 在场时以其判定为准（IMP-E 契约），缺席用同款正则兜底
 * ====================================================================== */
test('A3 敏感串：本地路径与 gh 令牌命中即拦（确认框前），保留输入、行内报错、零写调用', async () => {
  const bundles = { quick: makeQuick(), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '看这个路径 /Users/alice/secret.txt');
  view.click('#zc-qk-send');
  assert.ok(qkDialog(view) === null, '不进确认框（确认之前就拦下）');
  assert.equal(callsOf(view, 'community_comment').length, 0, '零写调用');
  assert.ok(view.el('zc-qk-error').textContent.includes('敏感路径或密钥'), '行内报错（quick.err.sensitive）');
  assert.equal(view.el('zc-qk-input').value, '看这个路径 /Users/alice/secret.txt', '输入保留');
  fill(view, '#zc-qk-input', 'token ghp_ABCDEFGHIJKLMNOPQR');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  assert.equal(callsOf(view, 'community_comment').length, 0, 'Enter 路径同样拦截');
  assert.ok(qkDialog(view) === null);
});

test('A3 敏感串：composer.sensitive 在场以其为准——判否不拦照常进确认框，判是即拦', async () => {
  const bundles = { quick: makeQuick(), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  const seen = [];
  view.zc.composer.sensitive = (text) => { seen.push(String(text)); return false; };
  fill(view, '#zc-qk-input', '完全无害的内容');
  view.click('#zc-qk-send');
  assert.deepEqual(seen, ['完全无害的内容'], '判定经 composer.sensitive');
  assert.ok(qkDialog(view) !== null, '判否不拦：照常进确认框');
  view.click('#zc-qk-confirm-cancel');
  view.zc.composer.sensitive = () => true;
  fill(view, '#zc-qk-input', '随意一句话');
  view.click('#zc-qk-send');
  assert.ok(qkDialog(view) === null, '判是即拦');
  assert.equal(callsOf(view, 'community_comment').length, 0, '零写调用');
  assert.ok(view.el('zc-qk-error').textContent.length > 0, '行内报错在场');
  delete view.zc.composer.sensitive;
});

/* ======================================================================
 * 未配置：禁用发送（卡面举证①，含读取失败按未配置）
 * ====================================================================== */




/* ======================================================================
 * 绑定控件：set 成功／失败三态／解除；发送目标恒为绑定值（卡面举证④）
 * ====================================================================== */






/* ======================================================================
 * 锁定禁用（卡面举证②）：detail 复核来路＋发送回包来路
 * ====================================================================== */


test('锁定禁用（回包来路）：发送回包 locked 立即转禁用、输入保留、错误走既有词条', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment({ fail: 'locked' }), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');   // 首次确认
  await flush();
  assert.ok(view.el('zc-qk-error').textContent.includes('帖子已锁定'), '错误走 composer.error.locked 词条');
  assert.equal(view.el('zc-qk-input').value, '弹幕内容', '失败保留输入');
  assert.equal(callsOf(view, 'community_comment').length, 1, '无自动重发');
  assert.equal(quickState(view).sendDisabled, false, '按钮恢复（锁定由发送回包报错，不再预检禁发）');
  bundles.comment.fail = '';
  view.click('#zc-qk-send');
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 2, '用户手动重试（不再弹确认）');
});

/* ======================================================================
 * 常量目标（2026-12-28 参考对齐）：无绑定 UI，发送恒发综合讨论厅
 * ====================================================================== */
test('常量目标：无帖号输入与绑定控件，占位带「同步至 #HALL」，发送载荷恒为常量帖号', async () => {
  const bundles = { quick: makeQuick(), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  assert.equal(quickState(view).issue, ISSUE, '目标＝常量综合讨论厅');
  assert.ok(view.q('#zc-qk-issue') === null, '无帖号输入');
  assert.ok(view.q('#zc-qk-bind-set') === null && view.q('#zc-qk-bind-drop') === null && view.q('#zc-qk-bound') === null, '无绑定控件');
  assert.ok(view.el('zc-qk-input').getAttribute('placeholder').includes('#' + ISSUE), '占位带同步目标帖号');
  assert.equal(callsOf(view, 'community_quick_issue').length, 0, '页面不再调用 quick_issue 工具');
  fill(view, '#zc-qk-input', '弹幕内容');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  const comments = callsOf(view, 'community_comment');
  assert.equal(comments.length, 1);
  assert.equal(comments[0].input.issue, ISSUE, '发送恒发常量综合讨论厅');
});

/* ======================================================================
 * C08 未连接可发起：游客不再禁发——connect 缺席回退直发链（行内报错），
 * connect 在场走授权补发（onDone 恰一次）
 * ====================================================================== */
test('C08 connect 缺席回退：游客点发送照走首次确认，之后直发链行内报错、输入保留', async () => {
  const bundles = { quick: makeQuick(), detail: makeDetail(), comment: makeComment({ fail: 'not_connected' }), verify: makeVerify() };
  const view = await quickView(bundles, { connected: false });
  assert.ok(quickState(view).reason.indexOf('未连接') < 0, '禁发原因不再含未连接（C08）');
  fill(view, '#zc-qk-input', '游客弹幕');
  assert.equal(quickState(view).sendDisabled, false, '游客可点发送');
  const realConnect = view.zc.composer.connect;
  view.zc.composer.connect = null;   // 守卫钉住：connect 缺席（非函数）回退直发链
  view.click('#zc-qk-send');
  assert.ok(qkDialog(view) !== null, '首次公开发送确认照旧');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 1, '回退直发链');
  assert.ok(view.el('zc-qk-error').textContent.includes('连接'), '行内报错（旧行为）');
  assert.equal(view.el('zc-qk-input').value, '游客弹幕', '失败保留输入');
  view.zc.composer.connect = realConnect;
});

test('C08 connect 契约：游客发送经 ZC.composer.connect({kind,issue,body,onDone})，onDone 成功回执清输入＋shot 入池＋C07 toast；零直发调用', async () => {
  const bundles = { quick: makeQuick(), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles, { connected: false });
  view.el('zc-ticker').setGeometry({ clientWidth: 800 });
  const connectCalls = [];
  const toasts = [];
  view.zc.composer.connect = (snapshot) => {
    connectCalls.push(plain(snapshot));   // onDone 是函数：plain 落掉，正好只钉数据形状
    snapshot.onDone({ ok: true, id: 9101, number: ISSUE, body: snapshot.body, html_url: null });
  };
  view.zc.composer.toast = (text, action) => toasts.push({ text: text, action: action || null });
  fill(view, '#zc-qk-input', '游客弹幕');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');   // 首次确认照旧
  await flush();
  assert.deepEqual(connectCalls, [{ kind: 'comment', issue: ISSUE, body: '游客弹幕' }], 'connect 快照形状');
  assert.equal(callsOf(view, 'community_comment').length, 0, '游客路径零直发调用（composer 授权成功自动补发）');
  assert.equal(view.el('zc-qk-input').value, '', 'onDone 成功清输入');
  assert.equal(rowsWithText(view, '游客弹幕').length, 4, 'onDone 按 shot 入池（跑马灯两道×正/克隆）');
  assert.equal(toasts.length, 1, 'onDone 出发送成功 toast');
  assert.ok(toasts[0].text.indexOf('弹幕已上屏并同步至 #' + ISSUE) >= 0, 'C07 文案（帖号＝常量综合讨论厅）');
});

test('C07 动作钮「查看楼层」：回包带 html_url 时动作钮经宿主 openExternal 外跳该楼层', async () => {
  const floorUrl = 'https://github.com/ByteRax/zcode-token-usage-statusbar/issues/' + ISSUE + '#issuecomment-9500';
  const bundles = { quick: makeQuick(), detail: makeDetail(), comment: makeComment({ htmlUrl: floorUrl }), verify: makeVerify() };
  const view = await quickView(bundles);
  const opened = [];
  view.window.zcode.openExternal = (input) => opened.push(input && input.href);
  const toasts = [];
  view.zc.composer.toast = (text, action) => toasts.push({ text: text, action: action || null });
  fill(view, '#zc-qk-input', '带楼层的弹幕');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(toasts.length, 1, '成功 toast 在场');
  assert.ok(toasts[0].action && toasts[0].action.label === '查看楼层', '动作钮＝查看楼层');
  assert.equal(typeof toasts[0].action.fn, 'function');
  toasts[0].action.fn();
  assert.deepEqual(opened, [floorUrl], '动作＝openExternal({href: 回包 html_url})');
});

/* ======================================================================
 * 首次明确公开发送（卡面举证③）
 * ====================================================================== */
test('首次发送：无确认零写调用；确认框明示公开、仓库与目标帖号；取消零调用输入保留', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  assert.equal(callsOf(view, 'community_comment').length, 0, '未确认零写调用');
  const panel = qkDialog(view);
  assert.ok(panel !== null, '首次发送弹确认框');
  assert.equal(panel.getAttribute('role'), 'dialog');
  const text = dialogText(view);
  assert.ok(text.includes('公开发布'), '明示公开发布');
  assert.ok(text.includes(REPO_SLUG), '明示仓库');
  assert.ok(text.includes('#' + ISSUE), '明示目标综合帖号');
  assert.ok(text.includes('弹幕内容'), '展示最终内容');
  view.click('#zc-qk-confirm-cancel');
  assert.equal(view.el('zc-dialog').hidden, true, '取消关闭确认框');
  assert.equal(callsOf(view, 'community_comment').length, 0, '取消＝零工具调用');
  assert.equal(view.el('zc-qk-input').value, '弹幕内容', '取消输入保留');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  view.click('#zc-qk-confirm-send');
  await flush();
  const comments = callsOf(view, 'community_comment');
  assert.equal(comments.length, 1, '确认后恰一次写调用');
  assert.deepEqual(comments[0].input, { issue: ISSUE, body: '弹幕内容', confirmed: true });
  assert.equal(view.el('zc-dialog').hidden, true, '发送后确认框收起');
  assert.equal(view.el('zc-qk-input').value, '', '成功清空输入');
  fill(view, '#zc-qk-input', '第二条');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 2, '同一实例后续发送 Enter 直发（不再确认）');
  assert.ok(qkDialog(view) === null, '直发不弹确认框');
});

test('确认框内 Enter 不提交：preventDefault 且零写调用，仍只经确认按钮显式点击发送', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  assert.ok(qkDialog(view) !== null);
  const evPanel = qkDialog(view).fire('keydown', { key: 'Enter' });
  assert.equal(evPanel.defaultPrevented, true, 'Enter 被 preventDefault（真实浏览器中同时挡掉按钮原生激活）');
  assert.equal(callsOf(view, 'community_comment').length, 0, 'Enter 不提交');
  assert.ok(qkDialog(view) !== null, '确认框仍在');
  const evHost = view.el('zc-dialog').fire('keydown', { key: 'Enter' });
  assert.equal(evHost.defaultPrevented, true);
  assert.equal(callsOf(view, 'community_comment').length, 0);
  view.click('#zc-qk-confirm-send');   // 唯一提交路径：显式点击
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 1);
});

test('Escape 取消确认框：零工具调用', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  view.el('zc-dialog').fire('keydown', { key: 'Escape' });
  assert.equal(view.el('zc-dialog').hidden, true);
  assert.equal(callsOf(view, 'community_comment').length, 0);
});

/* ======================================================================
 * 中文输入法（规格 §4 必测）
 * ====================================================================== */
test('IME：合成中的 Enter 不发送不弹确认；合成结束后 Enter 照常', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  const input = view.el('zc-qk-input');
  fill(view, input, '弹幕内容');
  input.fire('compositionstart', {});
  input.fire('keydown', { key: 'Enter' });
  assert.ok(qkDialog(view) === null, '合成中的 Enter 不进确认流程');
  assert.equal(callsOf(view, 'community_comment').length, 0);
  input.fire('keydown', { key: 'Enter', isComposing: true });
  assert.ok(qkDialog(view) === null, 'isComposing 标记同样拦下');
  input.fire('compositionend', {});
  input.fire('keydown', { key: 'Enter' });
  assert.ok(qkDialog(view) !== null, '合成结束后首次发送仍走确认');
});

/* ======================================================================
 * 在途闸：连点／重复 Enter 只发一次（卡面举证⑤）
 * ====================================================================== */
test('连点与重复 Enter 只发一次：在途回包挂起时全部入口被闸住', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment({ hang: true }), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '第一条');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(bundles.comment.calls.length, 1, '首笔发出');
  assert.equal(quickState(view).sending, true, '在途标志');
  assert.equal(sendBtn(view).disabled, true, '在途禁用发送');
  assert.ok(quickState(view).reason.includes('发送中'));
  view.click('#zc-qk-send');
  view.click('#zc-qk-send');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  assert.equal(bundles.comment.calls.length, 1, '连点与重复 Enter 只发一次');
  fill(view, '#zc-qk-input', '第二条');
  view.click('#zc-qk-send');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  assert.equal(bundles.comment.calls.length, 1, '在途期间改文本再触发仍被闸住');
  bundles.comment.release();
  await flush();
  assert.equal(quickState(view).sending, false);
  assert.equal(view.el('zc-qk-input').value, '', '成功清空');
});

/* ======================================================================
 * Mock 成功按 ID 去重＋点击定位（卡面举证⑥⑦，减少动态效果静态列表可断言）
 * ====================================================================== */
/* 弹幕动画照跑（2026-12-28 起忽略 reduce，裁定同款）：自发评论的断言走真实轨道芯片 */
function hallView(bundles) {
  return quickView(bundles, { harness: {} }).then(async (view) => {
    view.el('zc-ticker').setGeometry({ clientWidth: 800 });   // 有宽度才有轨道可挂
    return view;
  });
}
const staticRows = (view) => view.qa('.zc-b-bubble');
const rowsWithText = (view, text) => staticRows(view).filter((row) => row.textContent.indexOf(text) >= 0);

test('Mock 成功按 ID 去重：发送成功即入活动池；刷新带回同一条评论不产生第二份（duplicates+1）', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await hallView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(rowsWithText(view, '弹幕内容').length, 4, '自发评论立即在弹幕出现（跑马灯：两道各一份，正/克隆各一枚）');
  /* 随后任何刷新带回同一条评论（56-activity 归一形状）→ 同键去重 */
  const replay = { ok: true, items: [{ id: 9001, type: 'issue', author: 'alice', authorAvatar: null, body: '弹幕内容', bodyTruncated: false, createdAt: at(2), updatedAt: at(2), htmlUrl: null, review: null }] };
  view.zc.ticker.ingest('comments', replay, { issue: ISSUE });
  await flush();
  assert.equal(rowsWithText(view, '弹幕内容').length, 4, '同 id 刷新后拷贝数不增多（仍是两道×正/克隆）');
  const poolKeys = plain(view.zc.ticker.stats()).activeKeys.filter((k) => k === 'comment:9001');
  assert.equal(poolKeys.length, 1, '活动池仅 comment:<id> 一键（无重复条目）');
  /* 机制举证：56-activity 同键去重把命中计入 stats().duplicates */
  const feed = view.zc.activity.create();
  feed.push('comments', replay, { issue: ISSUE });
  feed.push('comments', replay, { issue: ISSUE });
  const stats = feed.stats();
  assert.equal(stats.total, 1, '同键单份');
  assert.equal(stats.duplicates, 1, '命中计入 duplicates');
});

test('点击自发评论条目：onLocate 订阅收到 {kind:"comment", issue:<绑定帖号>, commentId}', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await hallView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  const seen = [];
  view.zc.ticker.onLocate((payload) => seen.push(plain(payload)));
  const rows = rowsWithText(view, '弹幕内容');
  assert.equal(rows.length, 4, '跑马灯两道各一份（正/克隆）');
  rows[0].fire('click', {});
  assert.deepEqual(seen, [{ key: 'comment:9001', kind: 'comment', issue: ISSUE, commentId: 9001 }], '定位目标准确');
});

test('折叠时发送：条目照常入池并置顶（fresh），展开后照常滚动', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  view.el('zc-ticker').setGeometry({ clientWidth: 300 });
  view.zc.ticker.setFolded(true);
  fill(view, '#zc-qk-input', '折叠中的弹幕');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  const stats0 = plain(view.zc.ticker.stats());
  assert.equal(stats0.armed, true, '数据照常武装');
  assert.equal(stats0.folded, true);
  assert.equal(stats0.running, false, '折叠期间不播放');
  assert.equal(stats0.activeKeys[0], 'comment:9001', '自发条目置顶进池（fresh）');
  view.zc.ticker.setFolded(false);
  const stats1 = plain(view.zc.ticker.stats());
  assert.equal(stats1.running, true, '展开后从头起滚（跑马灯硬停语义）');
  assert.equal(stats1.activeKeys[0], 'comment:9001', '池内容不因折叠／展开丢失');
});

/* ======================================================================
 * 失败路径：保留输入＋可读错误；unknown_outcome 先查再重试（卡面举证⑧）
 * ====================================================================== */
test('失败保留输入：rate_limited 文案可读、按钮恢复、可重试', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment({ fail: 'rate_limited' }), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.ok(view.el('zc-qk-error').textContent.includes('发布过于频繁'), '错误走 composer.error.rate_limited 词条');
  assert.equal(view.el('zc-qk-input').value, '弹幕内容', '失败保留输入');
  assert.equal(quickState(view).sendDisabled, false, '结算后按钮恢复');
  bundles.comment.fail = '';
  view.click('#zc-qk-send');
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 2, '用户手动重试（不再弹确认）');
  assert.equal(view.el('zc-qk-input').value, '');
});

test('unknown_outcome：只进「先查再重试」，verify posted:true 按核对 id 入池；posted:false 保留输入并重置确认', async () => {
  const bundles = {
    quick: makeQuick({ issue: ISSUE }), detail: makeDetail(),
    comment: makeComment({ fail: 'unknown_outcome' }),
    verify: makeVerify({ result: { ok: true, posted: true, comment: { id: 9777, html_url: null, created_at: at(1) } } }),
  };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '查证弹幕');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(bundles.comment.calls.length, 1, '不盲目重发');
  assert.equal(view.el('zc-qk-input').value, '查证弹幕', '结果未知期间输入保留');
  assert.ok(qkDialog(view) !== null, '未知结果浮层在场');
  view.el('zc-ticker').setGeometry({ clientWidth: 800 });   // 轨道断言需要宽度（动画忽略 reduce）
  view.click('#zc-qk-unknown-check');
  await flush();
  assert.deepEqual(bundles.verify.calls, [{ issue: ISSUE, body: '查证弹幕', since: bundles.verify.calls[0].since }], 'commentVerify 带 issue/body/since');
  assert.ok(qkDialog(view) === null, '查到已发出关闭浮层');
  assert.equal(view.el('zc-qk-input').value, '', '已发出清空输入');
  assert.equal(rowsWithText(view, '查证弹幕').length, 4, '按核对回包 id 入活动池（跑马灯拷贝×4）');
});

test('unknown_outcome：verify posted:false → 输入保留、重发需再次确认（新手势）', async () => {
  const bundles = {
    quick: makeQuick({ issue: ISSUE }), detail: makeDetail(),
    comment: makeComment({ fail: 'timeout' }),
    verify: makeVerify({ result: { ok: true, posted: false, scanned: 5 } }),
  };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '超时弹幕');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(bundles.comment.calls.length, 1, 'timeout 同走先查再重试');
  view.click('#zc-qk-unknown-check');
  await flush();
  assert.ok(qkDialog(view) === null);
  assert.equal(view.el('zc-qk-input').value, '超时弹幕', '未发出：输入保留');
  assert.equal(quickState(view).confirmedOnce, false, '重置首次确认');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  assert.ok(qkDialog(view) !== null, '重发必须再次经过确认框');
  assert.equal(bundles.comment.calls.length, 1, '确认前零写调用');
  bundles.comment.fail = '';
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(bundles.comment.calls.length, 2, '再确认后重发');
});

test('unknown_outcome：verify 读取失败只给「稍后再查」，不自动重发', async () => {
  const bundles = {
    quick: makeQuick({ issue: ISSUE }), detail: makeDetail(),
    comment: makeComment({ fail: 'unknown_outcome' }),
    verify: makeVerify({ result: { ok: false, error: 'bad_json' } }),
  };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '待查弹幕');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  view.click('#zc-qk-unknown-check');
  await flush();
  assert.ok(qkDialog(view) !== null, 'recheck 态浮层在场');
  assert.ok(dialogText(view).includes('稍后再查'));
  assert.equal(bundles.comment.calls.length, 1);
  view.advance(30000);
  assert.equal(bundles.comment.calls.length, 1, '无自动重发');
  assert.equal(bundles.verify.calls.length, 1, '无自动重查（等用户点击）');
});

/* ======================================================================
 * 第 2 稿回归（A06 §5 F1–F5）：确认目标快照纪律／unknown 关闭重置确认／
 * 乱序回包代次作废／设置面板↔quick 残态自愈／200 字建议入词条
 * ====================================================================== */


test('F2 unknown 浮层「知道了」关闭未查证：Enter 不得直发，必须再次过确认框', async () => {
  const bundles = {
    quick: makeQuick({ issue: ISSUE }), detail: makeDetail(),
    comment: makeComment({ fail: 'unknown_outcome' }),
    verify: makeVerify(),   // 不配置查询结果：走关闭路径，不经 verify
  };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '未知结果弹幕');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(bundles.comment.calls.length, 1, '首笔发出（结果未知）');
  assert.ok(qkDialog(view) !== null);
  view.click('#zc-qk-unknown-close');   // 「知道了」：未查证直接关闭
  await flush();
  assert.ok(qkDialog(view) === null, '浮层已关');
  assert.equal(quickState(view).confirmedOnce, false, '关闭即重置首次确认');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  await flush();
  assert.equal(bundles.comment.calls.length, 1, '未查证零新增写调用（不直发第二笔）');
  assert.ok(qkDialog(view) !== null, 'Enter 再次出现确认框');
});

/* A06 复核 T056 反例收仓（T057）：B06 与 B08 是 F1／F2 的邻路径变体 */


test('B08 Escape 路径关闭 unknown 浮层：Enter 不得直发，重发必须再过确认框', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment({ fail: 'unknown_outcome' }), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  view.click('#zc-qk-confirm-send');   // 首发回包 unknown_outcome → unknown 浮层
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 1, '前置：unknown_outcome 一笔');
  assert.ok(qkDialog(view) !== null, '前置：unknown 浮层在场');
  view.el('zc-dialog').fire('keydown', { key: 'Escape' });   // Escape 路径关闭（未查证：确认重置）
  assert.equal(view.el('zc-dialog').hidden, true, 'Escape 关闭浮层');
  fill(view, '#zc-qk-input', '重发内容');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  assert.equal(callsOf(view, 'community_comment').length, 1, 'Enter 不直发（confirmedOnce 已重置）');
  assert.ok(qkDialog(view) !== null, '重发必须再次过确认框');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(callsOf(view, 'community_comment').length, 2, '确认后照常发送');
  assert.deepEqual(callsOf(view, 'community_comment')[1].input, { issue: ISSUE, body: '重发内容', confirmed: true });
});







test('F4 设置面板↔quick 浮层残态自愈：quick 面板被清后，设置面板内 Enter 不再被 preventDefault', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '弹幕内容');
  view.el('zc-qk-input').fire('keydown', { key: 'Enter' });
  assert.ok(qkDialog(view) !== null, 'quick 确认框在场');
  view.click('#zc-settings-btn');   // zcChromeOpenSettings 只 zcClear 宿主，不调 ZC.quick.closeDialog
  await flush();
  assert.ok(view.el('zc-chrome-panel') !== null, '设置面板已开');
  assert.ok(view.el('zc-qk-dialog') === null, 'quick 面板节点已被清掉');
  assert.equal(quickState(view).dialog, 'confirm', 'quick dialogState 残留（复现互斥不对称）');
  const ev = view.el('zc-dialog').fire('keydown', { key: 'Enter' });
  assert.ok(!ev.defaultPrevented, '设置面板内 Enter 不被 quick 残态吞掉');
  assert.equal(quickState(view).dialog, null, '残态就地清零（自愈）');
});

test('F5 词条：占位符照参考 danmakuPlaceholder（已绑定带「同步至 #N 综合讨论厅」段），发送钮＝发射弹幕', () => {
  const src = fs.readFileSync(path.join(SRC_DIR, '58-ticker-controls.js'), 'utf8');
  const bound = [...src.matchAll(/"quick\.placeholder\.bound": "([^"]+)"/g)].map((m) => m[1]);
  const free = [...src.matchAll(/"quick\.placeholder\.free": "([^"]+)"/g)].map((m) => m[1]);
  const send = [...src.matchAll(/"quick\.send\.danmaku": "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(bound.length, 2, '占位中英各一条（常量综合讨论厅：只有 bound 形态）');
  assert.equal(free.length, 0, '未绑定占位已随绑定制撤销');
  assert.equal(send.length, 2, '发送钮文案中英各一条');
  assert.ok(bound[0].includes('直接发一条弹幕上屏') && bound[0].includes('同步至 #{number} 综合讨论厅'), 'zh 占位：' + bound[0]);
  assert.ok(bound[1] === 'Send a live danmaku directly (syncs to #{number} general hall)...', 'en 占位照参考 danmakuPlaceholder（带 live）：' + bound[1]);
  assert.ok(send[0] === '发射弹幕' && send[1] === 'Send Danmaku', '发送钮文案照参考 danmakuSubmit');
  assert.ok(/ZC_QK_HALL_ISSUE = \d+/.test(src), '常量目标在场（参考 ISSUE_NUMBER 同款）');
  assert.ok(/maxlength: "240"/.test(src), '输入 maxlength 240（参考同款）');
});

/* ======================================================================
 * 正文闸：空／超长（禁用发送矩阵的剩余两格；上限＝参考 MAX_BODY_LEN 4000）
 * ====================================================================== */
test('正文为空或超 4000：发送禁用且原因可见（ZC_QUICK_BODY_MAX 取参考口径）', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const view = await quickView(bundles);
  assert.equal(quickState(view).reason.includes('请输入内容'), true, '空文本原因');
  fill(view, '#zc-qk-input', 'x'.repeat(4001));
  const s = quickState(view);
  assert.equal(s.sendDisabled, true, '超上限禁发');
  assert.ok(s.reason.length > 0, '超长原因可见（词条文案随 20-i18n，这里不钉数字）');
  view.click('#zc-qk-send');
  assert.equal(callsOf(view, 'community_comment').length, 0, '超长零写调用');
  fill(view, '#zc-qk-input', '合适长度');
  assert.equal(quickState(view).sendDisabled, false, '回到可发送');
});

/* ======================================================================
 * 弹幕草稿持久化（03-P1-8）：get 带 draft 回填输入；输入去抖 300ms 写 ticker.draft；
 * 发送成功清 draft
 * ====================================================================== */
test('弹幕草稿：挂载读 get 回填、输入去抖写 ticker.draft、发送成功清空', async () => {
  const store = { draft: '上次没发完的草稿' };
  const prefsCalls = [];
  const view = await H.boot({
    community_list: { ok: true, items: [{ number: 1, title: '话题一', state: 'open', user: 'alice', labels: [], comments: 0, created_at: at(1), updated_at: at(1), closed_at: null, draft: false, pull_request: null, html_url: null }] },
    community_ready: { ok: true },
    community_ticker_prefs: (input) => {
      prefsCalls.push(plain(input));
      if (!input || input.action === 'get') return { ok: true, ticker: { draft: store.draft } };
      Object.assign(store, input.ticker);
      return { ok: true, ticker: { draft: store.draft } };
    },
    community_detail: makeDetail().handler,
    community_comment: makeComment().handler,
    community_comment_verify: makeVerify().handler,
  });
  view.zc.state.communityIdentity = 'user:alice';
  view.zc.quick.render();
  await flush();
  assert.equal(view.el('zc-qk-input').value, '上次没发完的草稿', '首装读 get：草稿回填输入行');
  fill(view, '#zc-qk-input', '新草稿');
  view.advance(299);
  assert.equal(prefsCalls.filter((c) => c.action === 'set').length, 0, '300ms 内不落盘');
  view.advance(1);
  await flush();
  const sets = prefsCalls.filter((c) => c.action === 'set');
  assert.equal(sets.length, 1, '去抖一次写');
  assert.deepEqual(sets[0].ticker, { draft: '新草稿' }, '写进 ticker.draft');
  store.draft = '新草稿';
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(view.el('zc-qk-input').value, '', '发送成功清输入');
  view.advance(300);
  await flush();
  const sets2 = prefsCalls.filter((c) => c.action === 'set');
  assert.ok(sets2.length >= 2, '成功后有第二次写');
  assert.deepEqual(sets2[sets2.length - 1].ticker, { draft: '' }, '发送成功清 draft');
});

/* ======================================================================
 * unmount：解绑监听、清在途闸与确认层、无残留定时器（卡面举证⑨）
 * ====================================================================== */
test('unmount 零残留：行与确认层摘除、监听与状态清零、迟到回包无 DOM 副作用；重挂恢复', async () => {
  const bundles = { quick: makeQuick({ issue: ISSUE }), detail: makeDetail(), comment: makeComment({ hang: true }), verify: makeVerify() };
  const view = await quickView(bundles);
  fill(view, '#zc-qk-input', '在途弹幕');
  view.click('#zc-qk-send');
  view.click('#zc-qk-confirm-send');
  await flush();
  assert.equal(bundles.comment.calls.length, 1);
  const input = view.el('zc-qk-input');
  const entry = view.zc.modules.find((m) => m.name === 'quick');
  const dlgHost = view.el('zc-dialog');
  const dlgKeydownBefore = (dlgHost.listeners.keydown || []).length;
  entry.module.unmount();
  await flush();
  assert.ok(view.el('zc-qk-row') === null, '弹幕行摘除');
  assert.equal(view.el('zc-dialog').hidden, true, '确认层收起');
  assert.equal(view.el('zc-dialog').children.length, 0, '确认层清空');
  assert.equal((input.listeners.input || []).length, 0, '输入监听移除');
  assert.equal((input.listeners.keydown || []).length, 0);
  assert.equal((dlgHost.listeners.keydown || []).length, dlgKeydownBefore - 1, '浮层 keydown 监听移除（composer 的监听保留）');
  const s = quickState(view);
  assert.equal(s.sending, false, '在途闸已清');
  assert.equal(s.dialog, null);
  assert.equal(s.issue, ISSUE, '目标＝常量（无绑定态可清）');
  assert.equal(s.mounted, false);
  bundles.comment.release();   // 迟到成功回包
  await flush();
  view.advance(300);
  assert.ok(view.el('zc-qk-row') === null, '迟到回包不重建行（无 DOM 残留）；DOM 存在性断言走 assert.ok（字符串 actual—— AssertionError 对 DOM 节点 actual 的 util.inspect 呈 O(N²) 风暴，见 harness 头注）');
  entry.module.mount();
  await flush();
  assert.ok(view.el('zc-qk-row') !== null, '重挂后弹幕行回来');
  assert.equal(quickState(view).issue, ISSUE, '重挂后目标仍是常量综合讨论厅');
  assert.equal(quickState(view).confirmedOnce, false, '重挂后首次公开发送仍需确认');
});

/* ======================================================================
 * 窄屏（<520 收弹幕规则已撤，B3 2026-12-29）：弹幕照常显示，快捷输入行保持可用
 * ====================================================================== */
test('窄屏行为：10-css-shell 不再隐藏 #zc-ticker（收弹幕规则已撤），快捷输入行保持可用', () => {
  const { html } = assemble();
  assert.ok(!html.includes('@container zc-shell (max-width: 519px) {\n      #zc-ticker { display: none; }'), '<520 收弹幕规则已整块撤除（10-css-shell，B3 裁决）');
  assert.ok(!/\.zc-qk[^-][^{]*\{[^}]*display:\s*none/.test(CSS_SOURCE), '.zc-qk 无 display:none（窄屏保持可用）');
  assert.ok(CSS_SOURCE.includes('@container zc-shell (max-width: 519px)'), '快捷行有窄容器适配规则');
});

/* ======================================================================
 * 装配联动与接口面
 * ====================================================================== */
test('装配联动：quick 模块在册、boot 后行在场、mount 不新增顶层挂载点、绑定 get 恰一次', async () => {
  const bundles = { quick: makeQuick(), detail: makeDetail(), comment: makeComment(), verify: makeVerify() };
  const { parts } = assemble();
  assert.ok(parts.includes('58-ticker-controls.js'));
  const view = await quickView(bundles, { connected: false });
  assert.ok(view.zc.modules.some((m) => m.name === 'quick'), 'quick 模块经 boot 在册');
  assert.ok(view.el('zc-qk-row') !== null, '弹幕行随 boot 挂载');
  /* 挂载序只钉本路关心的相对顺序（ticker → quick 槽位所在区块 → hub）：并行路会增删／挪动
     顶层槽位（#zc-quick 由另一路挪进左列 #zc-list、#zc-resilience 韧性条等），全量逐位快照
     对并行协作太脆。#zc-quick 行（#zc-qk-row）随 quick.render 接回即可，槽位父节点不钉。 */
  assert.deepEqual(view.mountOrder().filter((id) => id === 'zc-filters' || id === 'zc-ticker' || id === 'zc-hub'), ['zc-filters', 'zc-ticker', 'zc-hub'], '弹幕区槽位相对顺序不变（不新增本路挂载点）');
  assert.equal(typeof view.zc.quick.render, 'function', 'composer 钩子接口在');
  assert.equal(typeof view.zc.quick.closeDialog, 'function', '浮层互斥接口在');
  /* composer 重建 #zc-quick 后弹幕行被接回（不被 zcClear 清掉） */
  view.zc.state.communityIdentity = 'user:alice';
  view.click('#zc-sync-btn');
  await flush();
  assert.ok(view.el('zc-qk-row') !== null, 'composer 重渲染后弹幕行仍在');
  assert.ok(view.el('zc-quick-title') !== null, '快捷标题条共存于同一区块');
});

/* ======================================================================
 * 词条与静态守卫
 * ====================================================================== */
test('词条：quick.* 中英键集一致、占位符一致、代码引用的键都存在', () => {
  const tableMatch = I18N_SOURCE.match(/var ZC_I18N = (\{[\s\S]*?\n    \});\n/);
  assert.ok(tableMatch, '找到文案表 ZC_I18N');
  const table = vm.runInNewContext('(' + tableMatch[1] + ')');
  /* W2 起 58 分片自带 quick 词条表（基表不动）：并进来再对键集 */
  const ownMatch = SOURCE.match(/var ZC_QUICK_STRINGS = (\{[\s\S]*?\n    \});\n/);
  assert.ok(ownMatch, '找到 58 分片自有的 ZC_QUICK_STRINGS');
  const own = vm.runInNewContext('(' + ownMatch[1] + ')');
  ['zh', 'en'].forEach((lang) => Object.assign(table[lang], own[lang]));
  const pick = (row) => Object.keys(row).filter((k) => k.indexOf('quick.') === 0).sort();
  const zh = pick(table.zh);
  const en = pick(table.en);
  assert.ok(zh.length >= 12, 'quick.* 词条数量合理（绑定制 11 键已撤）：' + zh.length);
  assert.deepEqual(zh, en, '中英键集一致');
  const placeholders = (s) => (String(s).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  zh.forEach((key) => assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key));
  const used = [];
  const re = /zcQtT\("([a-zA-Z0-9.]+)"/g;
  let m;
  while ((m = re.exec(SOURCE))) used.push(m[1]);
  assert.ok(used.length >= 15, '代码引用键收集齐全（绑定制词条已撤）：' + used.length);
  [...new Set(used)].forEach((key) => {
    assert.ok(table.zh['quick.' + key] !== undefined, 'zh 缺 quick.' + key);
    assert.ok(table.en['quick.' + key] !== undefined, 'en 缺 quick.' + key);
  });
});

function stripComments(src) {
  const out = [];
  let i = 0;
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
    } else {
      out.push(c);
      i += 1;
    }
  }
  return out.join('');
}

test('静态守卫：58 分片恰两个 ZC.register、顶层只有声明；禁用接口与敏感字面量零出现', () => {
  for (const [name, src] of [['58-ticker-controls.js', SOURCE], ['18-css-ticker-controls.js', CSS_SOURCE]]) {
    const CODE = stripComments(src);
    const allowed = /^ {4}(?:var [A-Za-z_$][\w$]* = (?:\{|\[|"|'|`|\d|true\b|false\b|null\b)|function [A-Za-z_$][\w$]*\(|\};?|\];?|\)|"use strict";|window\.ZC = ZC;|ZC\.register\()/;
    const offenders = [];
    CODE.split('\n').forEach((line, index) => {
      if (!/^ {4}\S/.test(line)) return;
      if (!allowed.test(line)) offenders.push(name + ' ' + (index + 1) + ': ' + line.trim().slice(0, 70));
    });
    assert.deepEqual(offenders, [], name + ' 顶层出现声明以外的语句');
    const forbidden = [
      [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'],
      [/\binnerHTML\b/, 'innerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
      [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'],
      [/\bimport\s*\(/, '动态 import'], [/\brequire\s*\(/, 'require'],
      [/\bsetInterval\b/, 'setInterval'], [/requestAnimationFrame/, 'requestAnimationFrame'],
      [/MutationObserver/, 'MutationObserver'], [/IntersectionObserver/, 'IntersectionObserver'],
      [/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/, '浏览器存储'],
      [/javascript:/i, '伪协议字面量'], [/window\.parent/, 'window.parent'], [/postMessage/, 'postMessage'],
    ];
    const hits = forbidden.filter(([re]) => re.test(CODE)).map(([, label]) => label);
    assert.deepEqual(hits, [], name + ' 出现禁用接口: ' + hits.join('、'));
    const expectedRegisters = name === '58-ticker-controls.js' ? 2 : 0;   // ticker-controls ＋ quick
    assert.equal((CODE.match(/ZC\.register\(/g) || []).length, expectedRegisters, name + ' 的 ZC.register 数量');
  }
  assert.ok(!/github\.com/i.test(SOURCE) && !/github\.com/i.test(CSS_SOURCE), '分片源码不出现连续仓库域名');
  assert.ok(!/https?:\/\//.test(SOURCE) && !/https?:\/\//.test(CSS_SOURCE), '分片源码不出现协议串');
  assert.ok(!/(?<!\w)161(?!\w)/.test(SOURCE) && !/(?<!\w)161(?!\w)/.test(CSS_SOURCE), '分片源码不出现孤立帖号');
});

test('桩一致性：quick 相关分片不读 .attrs（测试桩专有字段，真实 DOM 恒 undefined）', () => {
  for (const name of ['58-ticker-controls.js', '18-css-ticker-controls.js', '20-i18n.js', '60-composer.js']) {
    const src = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
    assert.ok(!/\.attrs\b/.test(code), name + ' 读 .attrs——属性读取一律走 getAttribute');
  }
});

test('CSS 卫生：快捷行样式只经 --zc-*、无绝对字号、无 font-family、无 z-index', () => {
  const cssSrc = CSS_SOURCE.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), '无 hex 颜色字面量');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), '无 rgb/hsl 颜色函数');
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), '字号不用绝对长度');
  assert.ok(!/font-family/i.test(cssSrc), '不硬编码字族');
  assert.ok(!/z-index/i.test(cssSrc), '不引入 z-index');
});
