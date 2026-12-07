'use strict';
/* v635 市场行情设置分区：05-market-settings 分片 VM 行为锁 ——
 * 分区渲染与排序（data 组、资源与性能中心之后）；控件 → patch 映射（逐源 market_providers、枚举与
 * 30–120 范围）；未准入源禁用且不发写入；三种提示（扩展未运行 / 需重启 / 文件损坏）；推送消费与
 * 热重载后重取；文案全过 L()（中英）；金十凭据只写不读（v669 内联粘贴/保存/清除）；远控页不显示；恢复默认行内二次确认。
 * 00/06/09 分片按冻结接口打桩；跨 realm 对象先 JSON 往返再 deepEqual。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { readOverlayPart, readOverlaySource } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-market-settings.js');
const OVERLAY = readOverlaySource();

const j = (x) => JSON.parse(JSON.stringify(x));

/* ---------- 元素桩 ---------- */
function elStub(opts = {}) {
  const classes = new Set(String(opts.cls || '').split(/\s+/).filter(Boolean));
  const attrs = Object.assign({}, opts.attrs);
  const el = {
    value: opts.value !== undefined ? opts.value : '',
    checked: !!opts.checked,
    disabled: !!opts.disabled,
    hidden: !!opts.hidden,
    textContent: '',
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c)
    },
    getAttribute: (n) => (attrs[n] !== undefined ? attrs[n] : null),
    setAttribute: (n, v) => { attrs[n] = v; },
    closest: (sel) => (opts.closestFn ? opts.closestFn(sel) : null),
    querySelector: (sel) => ((opts.qs || {})[sel] !== undefined ? (opts.qs || {})[sel] : null),
    querySelectorAll: () => (opts.qsa || [])
  };
  return el;
}

/* 面板桩：控件 closest 选择器感知（动作按钮对 [data-zu-mkt-act] 返回自身、对 .zu-mkt 返回根）；
 * .zu-mkt 根内挂 status/corrupt/note、准入徽标与恢复默认三按钮。 */
function mkPanel(opts = {}) {
  const self = {};
  const root = elStub({ cls: 'zu-mkt' });
  const status = elStub({});
  const corrupt = elStub({ hidden: true });
  const note = elStub({});
  const badges = {};
  ['sina', 'tencent', 'eastmoney', 'jin10'].forEach((id) => { badges[id] = elStub({ hidden: true }); });
  const resetArm = elStub({ attrs: { 'data-zu-mkt-act': 'reset-arm' } });
  const resetGo = elStub({ attrs: { 'data-zu-mkt-act': 'reset-confirm' }, hidden: true });
  const resetNo = elStub({ attrs: { 'data-zu-mkt-act': 'reset-cancel' }, hidden: true });
  const jin10Tok = elStub({ cls: 'zu-mkt-tok', attrs: { 'data-zu-mkt-tok': '1' } });
  const jin10Save = elStub({ attrs: { 'data-zu-mkt-act': 'jin10-save' } });
  const jin10Clear = elStub({ attrs: { 'data-zu-mkt-act': 'jin10-clear' } });
  const jin10Apply = elStub({ attrs: { 'data-zu-mkt-act': 'jin10-apply' } });
  const credState = elStub({ attrs: { 'data-zu-mkt-cred': '1' }, hidden: true });
  const qs = {
    '.zu-mkt-status': status,
    '.zu-mkt-corrupt': corrupt,
    '.zu-mkt-note': note,
    '.zu-mkt-tok': jin10Tok,
    '[data-zu-mkt-act="reset-arm"]': resetArm,
    '[data-zu-mkt-act="reset-confirm"]': resetGo,
    '[data-zu-mkt-act="reset-cancel"]': resetNo,
    '[data-zu-mkt-act="jin10-save"]': jin10Save,
    '[data-zu-mkt-act="jin10-clear"]': jin10Clear,
    '[data-zu-mkt-act="jin10-apply"]': jin10Apply,
    '[data-zu-mkt-cred]': credState
  };
  root.querySelector = (sel) => {
    const m = /^\[data-zu-mkt-bad="([a-z0-9]+)"\]$/.exec(String(sel));
    if (m) return badges[m[1]];
    return qs[sel] !== undefined ? qs[sel] : null;
  };
  const actClosest = (owner) => (sel) => (sel === '[data-zu-mkt-act]' ? owner : (sel === '.zu-mkt' ? root : null));
  resetArm.closest = actClosest(resetArm);
  resetGo.closest = actClosest(resetGo);
  resetNo.closest = actClosest(resetNo);
  jin10Save.closest = actClosest(jin10Save);
  jin10Clear.closest = actClosest(jin10Clear);
  jin10Apply.closest = actClosest(jin10Apply);
  const boolBoxes = {};
  ['market_enabled', 'market_nav_enabled', 'market_chip_enabled'].forEach((k) => {
    boolBoxes[k] = elStub({ cls: 'zu-mkt-b', attrs: { 'data-zu-mkt': k }, closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  });
  const srcBoxes = {};
  ['sina', 'tencent', 'eastmoney', 'jin10'].forEach((id) => {
    srcBoxes[id] = elStub({ cls: 'zu-mkt-src', attrs: { 'data-zu-mkt-src': id }, closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  });
  const mode = elStub({ cls: 'zu-mkt-sel zu-mkt-mode', value: 'fixed', closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  const color = elStub({ cls: 'zu-mkt-sel zu-mkt-color', value: 'cn', closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  const num = elStub({ cls: 'zu-mkt-num', value: '', closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  const routes = elStub({ cls: 'zu-mkt-routes', value: '', closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  self.els = Object.assign({ root, status, corrupt, note, badges, mode, color, num, routes, resetArm, resetGo, resetNo, jin10Tok, jin10Save, jin10Clear, jin10Apply, credState }, boolBoxes, srcBoxes);
  self.root = root;
  self.panel = elStub({});
  self.panel.querySelector = (sel) => (sel === '.zu-mkt' ? root : null);
  self.panel.querySelectorAll = (sel) => {
    if (sel === '.zu-mkt-b') return ['market_enabled', 'market_nav_enabled', 'market_chip_enabled'].map((k) => boolBoxes[k]);
    if (sel === '.zu-mkt-src') return ['sina', 'tencent', 'eastmoney', 'jin10'].map((id) => srcBoxes[id]);
    if (sel === '.zu-mkt-mode') return [mode];
    if (sel === '.zu-mkt-color') return [color];
    if (sel === '.zu-mkt-num') return [num];
    if (sel === '.zu-mkt-routes') return [routes];
    return [];
  };
  /* 把本面板登记进 document 桩的「打开中的行情分区」：get/set/reset 回执经 zuMktSyncOpen 重渲本面板 */
  const secStub = elStub({ hidden: false });
  secStub.closest = () => self.panel;
  self.secStub = secStub;
  self.docSections = () => [secStub];
  return self;
}

/* ---------- 上下文桩 ---------- */
function mkctx(over = {}) {
  const state = Object.assign({ lang: 'zh', marketSettings: over.marketSettings || null }, over.state || {});
  const calls = { requests: [] };
  let now = over.now || 1733400000000;
  const documentStub = {
    activeElement: null,
    querySelectorAll: (sel) => (over.docSections ? over.docSections(sel) : []),
    querySelector: () => null
  };
  const ctx = {
    window: over.window || {},
    state,
    L: (zh, en) => (state.lang === 'en' ? en : zh),
    stale: () => false,
    pluginRequest: (action, extra, done) => {
      calls.requests.push({ action, extra: extra ? j(extra) : undefined });
      if (typeof over.reply === 'function') { try { done(over.reply(action, extra, calls.requests.length)); } catch (eR) { } }
      else if (over.getReply && action === 'market-config-get') { try { done(over.getReply); } catch (eG) { } }
      return 'req-' + calls.requests.length;
    },
    Date: { now: () => now },
    document: documentStub,
    __timers: [],
    setTimeout: (fn, ms) => { ctx.__timers.push({ fn, ms }); return ctx.__timers.length; },
    clearTimeout: () => { }
  };
  ctx.__setNow = (t) => { now = t; };
  ctx.__calls = calls;
  vm.runInNewContext(SRC, ctx, { filename: '05-market-settings.js' });
  return { ctx, calls, state };
}

function defaultStatus() {
  return {
    version: 1, updatedAt: 1, pid: 1234, generation: 1,
    module: { enabled: true, state: 'active' },
    engine: { state: 'owner/active', reason: null, platform: 'supported' },   // 形状照行情扩展真实写出的状态文件（engineStatusBrief / buildStatusFile）
    providers: [
      { id: 'sina', admission: 'APPROVED', enabled: true },
      { id: 'tencent', admission: 'APPROVED', enabled: false },
      { id: 'eastmoney', admission: 'BLOCKED', enabled: false },
      { id: 'jin10', admission: 'BLOCKED', enabled: false }
    ],
    credentialSet: true
  };
}

function defaultConfig() {
  return {
    version: 1,
    market_enabled: true, market_nav_enabled: true, market_chip_enabled: true,
    market_chip_instrument: 'commodity:spot:XAUUSD', market_chip_mode: 'compact',
    market_color_mode: 'intl', market_refresh_base_seconds: 45,
    market_providers: { sina: { enabled: true }, tencent: { enabled: false }, eastmoney: { enabled: false }, jin10: { enabled: false } },
    market_routes: { chip: ['sina'] }, market_watchlist: { version: 1, items: [], highFreq: [], groups: {} },
  };
}

test('分区登记与排序：data 组、排在资源与性能中心之后（导航与分区正文同序）', () => {
  const navStart = OVERLAY.indexOf('var ZU_SECTIONS = [');
  const navEnd = OVERLAY.indexOf('];', navStart);
  const nav = OVERLAY.slice(navStart, navEnd);
  const iResmon = nav.indexOf('id: "resmon"');
  const iMarket = nav.indexOf('id: "market"');
  const iHub = nav.indexOf('id: "accountHub"');
  assert.ok(iResmon >= 0 && iMarket > iResmon, 'market 应排在 resmon 之后');
  assert.ok(iHub > iMarket, 'accountHub 仍在 market 之后');
  assert.ok(/id: "market", group: "data"/.test(nav), 'market 属 data 组');
  /* 分区正文锚 06 模板的 <section> 开标签（分片里的查询选择器串不算正文） */
  const tpl = '<section class="zu-settings-section" data-sec="';
  const bodyResmon = OVERLOAD_TPL_INDEX('resmon');
  const bodyMarket = OVERLOAD_TPL_INDEX('market');
  const bodyUpdate = OVERLOAD_TPL_INDEX('update');
  function OVERLOAD_TPL_INDEX(id) { return OVERLAY.indexOf(tpl + id + '"'); }
  assert.ok(bodyMarket > bodyResmon && bodyMarket < bodyUpdate, '分区正文在 resmon 与 update 之间');
});

test('分区渲染：状态行/损坏行/反馈行/全部控件/高级折叠/恢复默认三按钮与说明行齐全', () => {
  const { ctx } = mkctx({});
  const h = ctx.zuMktSettingsHtml();
  assert.ok(h.includes('class="zu-mkt"') && h.includes('zu-mkt-status'), '根与状态行');
  assert.ok(h.includes('zu-mkt-corrupt'), '损坏提示行');
  assert.ok(h.includes('zu-mkt-note'), '操作反馈行');
  ['market_enabled', 'market_nav_enabled', 'market_chip_enabled'].forEach((k) => {
    assert.ok(h.includes('data-zu-mkt="' + k + '"'), '开关 ' + k);
  });
  ['sina', 'tencent', 'eastmoney', 'jin10'].forEach((id) => {
    assert.ok(h.includes('data-zu-mkt-src="' + id + '"'), '数据源 ' + id);
    assert.ok(h.includes('data-zu-mkt-bad="' + id + '"'), '准入徽标 ' + id);
  });
  ['compact', 'fixed', 'detail', 'hidden'].forEach((v) => assert.ok(h.includes('value="' + v + '"'), '芯片样式档 ' + v));
  assert.ok(h.includes('value="cn"') && h.includes('value="intl"'), '涨跌配色两档');
  assert.ok(h.includes('zu-mkt-num') && h.includes('min="30"') && h.includes('max="120"'), '刷新间隔范围');
  assert.ok(h.includes('zu-mkt-routes') && h.includes('<textarea'), '路由 JSON 文本框');
  assert.ok(h.includes('data-zu-mkt-act="reset-arm"') && h.includes('data-zu-mkt-act="reset-confirm"') && h.includes('data-zu-mkt-act="reset-cancel"'), '恢复默认行内确认三按钮');
  assert.ok(h.includes('行情视图'), '说明行指回行情视图');
});

test('控件 → patch 映射：布尔/芯片样式/配色/间隔范围/逐源 providers/路由 JSON', () => {
  const { ctx, calls } = mkctx({ marketSettings: { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 } });
  const E = mkPanel().els;
  E.market_enabled.checked = true;
  assert.equal(ctx.zuMktSettingsChange(E.market_enabled), true);
  E.mode.value = 'compact';
  ctx.zuMktSettingsChange(E.mode);
  E.mode.value = 'bogus';
  ctx.zuMktSettingsChange(E.mode);
  E.color.value = 'intl';
  ctx.zuMktSettingsChange(E.color);
  E.num.value = '45';
  ctx.zuMktSettingsChange(E.num);
  E.num.value = '5';    // 低于下限 → 钳到 30
  ctx.zuMktSettingsChange(E.num);
  E.num.value = '200';  // 高于上限 → 钳到 120
  ctx.zuMktSettingsChange(E.num);
  E.num.value = 'abc';  // 非数字 → 不发请求
  ctx.zuMktSettingsChange(E.num);
  E.sina.checked = true;
  ctx.zuMktSettingsChange(E.sina);
  E.routes.value = '{"chip":["sina","tencent"]}';
  ctx.zuMktSettingsChange(E.routes);
  E.routes.value = 'not-json';
  ctx.zuMktSettingsChange(E.routes);
  E.routes.value = '';
  ctx.zuMktSettingsChange(E.routes);

  const patches = calls.requests.filter((r) => r.action === 'market-config-set').map((r) => r.extra.patch);
  assert.deepEqual(j(patches[0]), { market_enabled: true });
  assert.deepEqual(j(patches[1]), { market_chip_mode: 'compact' });
  assert.equal(patches.filter((p) => p && p.market_chip_mode === 'bogus').length, 0, '非法枚举不写入');
  assert.deepEqual(j(patches[2]), { market_color_mode: 'intl' });
  assert.deepEqual(j(patches[3]), { market_refresh_base_seconds: 45 });
  assert.deepEqual(j(patches[4]), { market_refresh_base_seconds: 30 }, '低于下限钳到 30');
  assert.deepEqual(j(patches[5]), { market_refresh_base_seconds: 120 }, '高于上限钳到 120');
  const numWrites = patches.filter((p) => p && p.market_refresh_base_seconds !== undefined).length;
  assert.equal(numWrites, 3, '非数字不写入');
  assert.deepEqual(j(patches[6]), { market_providers: { sina: { enabled: true } } }, '逐源补丁只带被点的源');
  assert.deepEqual(j(patches[7]), { market_routes: { chip: ['sina', 'tencent'] } });
  const routeWrites = patches.filter((p) => p && p.market_routes !== undefined).length;
  assert.equal(routeWrites, 2, '非法 JSON 不写入（合法 1 次 + 留空 1 次）');
  assert.deepEqual(j(patches[8]), { market_routes: {} }, '留空恢复空表');
  // v661 detail 档：四档下拉的合法枚举照写
  E.mode.value = 'detail';
  ctx.zuMktSettingsChange(E.mode);
  const patches2 = calls.requests.filter((r) => r.action === 'market-config-set').map((r) => r.extra.patch);
  assert.deepEqual(j(patches2.filter((p) => p && p.market_chip_mode === 'detail')[0]), { market_chip_mode: 'detail' }, 'detail 档照写');
});

test('未准入的源：禁用、标「未准入」、change 回退且不发写入', () => {
  const P = mkPanel();
  const { ctx, calls } = mkctx({ marketSettings: { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 } });
  ctx.zuMktSettingsSync(P.panel);
  assert.equal(P.els.eastmoney.disabled, true, 'BLOCKED 源禁用');
  assert.equal(P.els.sina.disabled, false, 'APPROVED 源可用');
  assert.equal(P.els.badges.eastmoney.hidden, false, '未准入徽标显示');
  assert.equal(P.els.badges.sina.hidden, true, '已准入不标');
  P.els.eastmoney.checked = true;
  assert.equal(ctx.zuMktSettingsChange(P.els.eastmoney), true);
  assert.equal(P.els.eastmoney.checked, false, '残留学生点击回退');
  assert.equal(calls.requests.filter((r) => r.action === 'market-config-set').length, 0, '未准入源不发写入');
  // 扩展未运行（无状态文件）时准入未知：不禁用、不标（此刻改配置正是面板用途）
  const P2 = mkPanel();
  ctx.state.marketSettings = { config: defaultConfig(), status: null, statusAt: null, at: 1 };
  ctx.zuMktSettingsSync(P2.panel);
  assert.equal(P2.els.eastmoney.disabled, false, '准入未知不禁用');
  assert.equal(P2.els.badges.eastmoney.hidden, true, '准入未知不标');
});

test('三种提示：扩展未运行 / 旧主进程需重启（写入同样被拒）/ 配置文件损坏', () => {
  // ① 状态文件缺失或 statusAlive === false → 行情扩展未运行（get 回执经 zuMktSyncOpen 重渲本面板）
  const A = mkPanel();
  const a = mkctx({
    docSections: A.docSections,
    getReply: { ok: true, config: defaultConfig(), exists: true, corrupt: false, status: null, statusAt: null, statusAlive: null }
  });
  a.ctx.zuMktSettingsSync(A.panel);
  assert.equal(A.els.status.textContent.indexOf('行情扩展未运行'), 0, '状态文件缺失 → 未运行');
  const B = mkPanel();
  const b = mkctx({
    docSections: B.docSections,
    getReply: { ok: true, config: defaultConfig(), exists: true, corrupt: false, status: defaultStatus(), statusAt: 1, statusAlive: false }
  });
  b.ctx.zuMktSettingsSync(B.panel);
  assert.equal(B.els.status.textContent.indexOf('行情扩展未运行'), 0, 'statusAlive=false → 未运行');
  // ①b v661 三态自诊断：挂载失败原因随 get 回执到达 → 文件缺失 / 启动失败分开说；总开关关 → 已停用
  const A2 = mkPanel();
  const a2 = mkctx({
    docSections: A2.docSections,
    getReply: { ok: true, config: defaultConfig(), exists: true, corrupt: false, status: null, statusAt: null, statusAlive: null,
      mountError: { missing: true, message: "Cannot find module './extension-market.cjs'" } }
  });
  a2.ctx.zuMktSettingsSync(A2.panel);
  assert.equal(A2.els.status.textContent.indexOf('行情扩展文件缺失'), 0, '挂载 require 失败 → 文件缺失文案（不与「未运行」混同）');
  const A3 = mkPanel();
  const a3 = mkctx({
    docSections: A3.docSections,
    getReply: { ok: true, config: defaultConfig(), exists: true, corrupt: false, status: null, statusAt: null, statusAlive: null,
      mountError: { missing: false, message: 'engine exploded <b>bad' } }
  });
  a3.ctx.zuMktSettingsSync(A3.panel);
  assert.equal(A3.els.status.textContent.indexOf('行情扩展启动失败：'), 0, '其它异常 → 启动失败文案');
  assert.ok(A3.els.status.textContent.indexOf('engine exploded <b>bad') > 0, '失败原因经 textContent 原样直显（不双重转义）');
  const A4 = mkPanel();
  const offCfg = defaultConfig();
  offCfg.market_enabled = false;
  const a4 = mkctx({
    docSections: A4.docSections,
    getReply: { ok: true, config: offCfg, exists: true, corrupt: false, status: null, statusAt: null, statusAlive: null }
  });
  a4.ctx.zuMktSettingsSync(A4.panel);
  assert.equal(A4.els.status.textContent.indexOf('行情扩展已停用'), 0, '总开关关且无状态文件 → 已停用');
  // ② 旧主进程：动作不存在 → 需重启；写入给出同样提示且不发请求
  const C = mkPanel();
  const c = mkctx({ docSections: C.docSections, getReply: { ok: false, error: 'unknown action: market-config-get' } });
  c.ctx.zuMktSettingsSync(C.panel);
  assert.equal(C.els.status.textContent.indexOf('需要重启 ZCode'), 0, '需重启提示');
  c.calls.requests.length = 0;
  C.els.market_enabled.checked = true;
  c.ctx.zuMktSettingsChange(C.els.market_enabled);
  assert.equal(c.calls.requests.length, 0, '需重启时不发写入');
  assert.equal(C.els.note.textContent.indexOf('需要重启 ZCode'), 0, '写入给出同样提示');
  // ③ corrupt === true → 损坏行可见
  const D = mkPanel();
  const d = mkctx({
    docSections: D.docSections,
    getReply: { ok: true, config: defaultConfig(), exists: true, corrupt: true, status: defaultStatus(), statusAt: 1, statusAlive: true }
  });
  d.ctx.zuMktSettingsSync(D.panel);
  assert.equal(D.els.corrupt.hidden, false, '损坏行显示');
  assert.ok(D.els.corrupt.textContent.indexOf('损坏') >= 0 && D.els.corrupt.textContent.indexOf('自动重建') >= 0, '提示损坏与自动重建');
});

test('market-config-get 回执入库 + 写入回执按 config 回填；成功反馈 4s 后由下一次同步清掉', () => {
  const P = mkPanel();
  const cfg = defaultConfig();
  const { ctx, calls, state } = mkctx({
    docSections: P.docSections,
    getReply: { ok: true, config: j(cfg), exists: true, corrupt: false, status: defaultStatus(), statusAt: 7, statusAlive: true }
  });
  ctx.zuMktSettingsSync(P.panel);
  assert.equal(calls.requests[0].action, 'market-config-get', '面板打开同步即拉一次');
  assert.deepEqual(j(state.marketSettings.config), j(cfg));
  assert.equal(state.marketSettings.statusAt, 7);
  assert.equal(P.els.num.value, '45', 'get 回执后控件回填');
  // 写入成功：回执 config 回填 + note 显示已保存
  P.els.market_enabled.checked = false;
  ctx.pluginRequest = (action, extra, done) => {
    calls.requests.push({ action, extra: extra ? j(extra) : undefined });
    const next = j(state.marketSettings.config);
    next.market_enabled = false;
    done({ ok: true, config: next });
    return 'w1';
  };
  ctx.zuMktSettingsChange(P.els.market_enabled);
  assert.equal(P.els.note.textContent, '已保存');
  assert.equal(state.marketSettings.config.market_enabled, false);
  assert.equal(P.els.market_enabled.checked, false, '开关按回执配置回填');
  ctx.__setNow(ctx.Date.now() + 4001);
  ctx.zuMktSettingsSync(P.panel);
  assert.equal(P.els.note.textContent, '', '成功反馈 4s 后清掉');
});

test('推送消费与热重载后重取：zuMktOnPush 回填打开中的分区；新代沙箱重新 get', () => {
  // 推送：主进程把 {marketSettings} 落进 state 后调 zuMktOnPush → 打开中的分区回填
  const P = mkPanel();
  const pushed = { config: defaultConfig(), status: defaultStatus(), statusAt: 9, at: 9 };
  const { ctx } = mkctx({ docSections: P.docSections });
  ctx.state.marketSettings = pushed;
  ctx.zuMktOnPush();
  assert.equal(P.els.mode.value, 'compact', '推送后芯片样式回填');
  assert.equal(P.els.color.value, 'intl', '推送后配色回填');
  assert.equal(P.els.routes.value, '{"chip":["sina"]}', '推送后路由回填');
  // 热重载：全新沙箱内存为空 → 面板打开（sync）重新 market-config-get
  const fresh = mkctx({});
  const gets = { n: 0 };
  fresh.ctx.pluginRequest = (action) => { if (action === 'market-config-get') gets.n++; return 'r'; };
  fresh.ctx.zuMktSettingsSync(mkPanel().panel);
  assert.equal(gets.n, 1, '热重载后首次同步重新 get');
});

test('文案全过 L()：英文界面输出英文分区与状态文案', () => {
  const { ctx } = mkctx({ state: { lang: 'en' } });
  const h = ctx.zuMktSettingsHtml();
  assert.ok(h.includes('Market quotes master switch'), '英文开关标题');
  assert.ok(!h.includes('市场行情总开关'), '中文标题不出现');
  const P = mkPanel();
  ctx.state.marketSettings = { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 };
  ctx.zuMktSettingsSync(P.panel);
  assert.ok(P.els.status.textContent.includes('Module on') && P.els.status.textContent.includes('Jin10 token: set'), '英文状态行');
  assert.ok(!P.els.status.textContent.includes('模块'), '中文状态词不出现');
});

test('金十凭据只写不读：有密码框但从不回填凭据值（只出已设置/未设置），不读凭据文件', () => {
  const { ctx } = mkctx({});
  const h = ctx.zuMktSettingsHtml();
  assert.ok(h.includes('type="password"'), 'v669：有「粘贴 Token」密码框（样式同行情扩展）');
  assert.ok(!h.includes('credential.json'), '不读凭据文件');
  assert.ok(!h.includes('market-credential-request.json'), '请求文件名不进面板 HTML');
  const P = mkPanel();
  const st = defaultStatus();
  st.credentialSet = false;
  ctx.state.marketSettings = { config: defaultConfig(), status: st, statusAt: 1, at: 1 };
  P.els.jin10Tok.value = 'tok-draft';
  ctx.zuMktSettingsSync(P.panel);
  assert.equal(P.els.jin10Tok.value, 'tok-draft', '同步从不回填/清掉草稿（输入框无回读通道）');
  assert.ok(P.els.status.textContent.includes('未设置'), 'Token 未设置如实显示');
  st.credentialSet = true;
  ctx.zuMktSettingsSync(P.panel);
  assert.ok(P.els.status.textContent.includes('已设置'), 'Token 已设置如实显示');
});

test('远控页不显示：HTML 早退 + 06 分区可见性 mobileMode 下为 false', () => {
  const { ctx } = mkctx({ window: { __zusageMobileMode: true } });
  assert.equal(ctx.zuMktSettingsHtml(), '', '移动端 HTML 为空');
  // 06 分片的 zuSectionVisible / zuSectionMobileOnly 切片求值
  const src06 = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '06-instance-dom-and-styles.js'), 'utf8');
  const s = src06.indexOf('function zuFeatOn');
  const e = src06.indexOf('function activeSettingsSec');
  assert.ok(s >= 0 && e > s, '可见性切片锚点成立');
  const part = src06.slice(s, e);
  const mk06 = (mobileMode) => {
    const c = { mobileMode, supportsFeature: () => true };
    vm.runInNewContext(part, c, { filename: '06-visibility-part.js' });
    return c;
  };
  assert.equal(mk06(true).zuSectionVisible('market'), false, 'mobileMode 下隐藏');
  assert.equal(mk06(false).zuSectionVisible('market'), true, '桌面可见');
});

test('恢复默认：行内二次确认（arm → confirm 发 market-config-reset → 折回；cancel 折回不发）', () => {
  const P = mkPanel();
  const { ctx, calls } = mkctx({
    docSections: P.docSections,
    reply: (action) => ({ ok: true, config: defaultConfig() })
  });
  assert.equal(ctx.zuMktSettingsClick(P.els.resetArm), true);
  assert.equal(P.els.resetArm.hidden, true, '确认 UI 展开');
  assert.equal(P.els.resetGo.hidden, false);
  assert.equal(P.els.resetNo.hidden, false);
  assert.equal(calls.requests.filter((r) => r.action === 'market-config-reset').length, 0, '点「恢复默认」本身不发重置，必须再点确认');
  assert.equal(ctx.zuMktSettingsClick(P.els.resetNo), true);
  assert.equal(P.els.resetGo.hidden, true, '取消折回');
  assert.equal(calls.requests.filter((r) => r.action === 'market-config-reset').length, 0, '取消不发重置');
  ctx.zuMktSettingsClick(P.els.resetArm);
  ctx.zuMktSettingsClick(P.els.resetGo);
  assert.equal(calls.requests.filter((r) => r.action === 'market-config-reset').length, 1, '确认发重置');
  assert.equal(P.els.resetGo.hidden, true, '重置完成后折回');
  assert.equal(P.els.note.textContent, '已恢复行情设置的默认值');
});

test('点击委托不认领分区外元素；change 同样按 .zu-mkt 根门控', () => {
  const { ctx } = mkctx({});
  const outside = elStub({ attrs: { 'data-zu-mkt-act': 'reset-arm' }, closestFn: () => null });
  assert.equal(ctx.zuMktSettingsClick(outside), false);
  const noRoot = elStub({ cls: 'zu-mkt-b', attrs: { 'data-zu-mkt': 'market_enabled' }, closestFn: () => null });
  assert.equal(ctx.zuMktSettingsChange(noRoot), false);
});

test('get 回执为 unknown action 以外的失败：保留旧值、下次激活重试（2s 节流内不重发）', () => {
  const P = mkPanel();
  let mode = 'fail';
  const { ctx, calls } = mkctx({ docSections: P.docSections });
  ctx.pluginRequest = (action, extra, done) => {
    calls.requests.push({ action });
    if (action === 'market-config-get') {
      if (mode === 'fail') done({ ok: false, error: 'io' });
      else done({ ok: true, config: defaultConfig(), exists: true, corrupt: false, status: defaultStatus(), statusAt: 1, statusAlive: true });
    }
    return 'x';
  };
  ctx.zuMktSettingsSync(P.panel);
  assert.equal(P.els.status.textContent.indexOf('正在读取'), 0, '失败后仍是读取中（无旧值可显）');
  const gets = () => calls.requests.filter((r) => r.action === 'market-config-get').length;
  assert.equal(gets(), 1);
  ctx.__setNow(ctx.Date.now() + 1000);
  ctx.zuMktSecActive(P.panel);
  assert.equal(gets(), 1, '2s 节流内不重发');
  ctx.__setNow(ctx.Date.now() + 3000);
  mode = 'ok';
  ctx.zuMktSecActive(P.panel);
  assert.equal(gets(), 2, '激活重试成功后入库');
  assert.equal(P.els.status.textContent.indexOf('模块开'), 0, '状态行恢复');
});

test('写入失败的文案说人话：锁被占、取值不合法各有专句，其余失败带原始报错', { timeout: 5000 }, () => {
  const P = mkPanel();
  const cfg = defaultConfig();
  const { ctx } = mkctx({
    docSections: P.docSections,
    getReply: { ok: true, config: j(cfg), exists: true, corrupt: false, status: defaultStatus(), statusAt: 7, statusAlive: true }
  });
  ctx.zuMktSettingsSync(P.panel);
  const replies = [
    [{ ok: false, error: { code: 'busy' } }, /正在被别处写入/],
    [{ ok: false, status: 'invalid-input', keys: ['market_routes'], error: 'invalid market config keys: market_routes' }, /保存失败：取值不合法（market_routes）/],
    [{ ok: false, status: 'invalid-input', invalidKeys: ['nope'], error: 'unknown market config keys' }, /保存失败：取值不合法（nope）/],
    [{ ok: false, error: 'config_write_failed' }, /保存失败：config_write_failed/],
  ];
  for (const [reply, re] of replies) {
    ctx.pluginRequest = (_action, _extra, done) => { done(j(reply)); return 'req-x'; };
    ctx.zuMktSet({ market_enabled: false }, P.els.market_enabled);
    assert.match(P.els.note.textContent, re, JSON.stringify(reply));
  }
});

test('英文界面的动态拼接文案用半角括号与分隔符：取值不合法的键名清单、引擎原因（每日巡检 D-01）', () => {
  const { ctx } = mkctx({ state: { lang: 'en' } });
  assert.equal(ctx.zuMktFailText({ ok: false, status: 'invalid-input', keys: ['market_routes', 'nope'] }), 'Save failed: invalid value (market_routes, nope)');
  assert.equal(ctx.zuMktFailText({ ok: false, status: 'invalid-input', keys: [] }), 'Save failed: invalid value');
  assert.equal(ctx.zuMktReasonText({ engine: { reason: 'booting' }, module: { reason: 'booting' } }), ' (booting)');
  assert.equal(ctx.zuMktReasonText({ engine: {}, module: {} }), '');
  // 中文界面照旧全角
  ctx.state.lang = 'zh';
  assert.equal(ctx.zuMktFailText({ ok: false, status: 'invalid-input', keys: ['market_routes', 'nope'] }), '保存失败：取值不合法（market_routes、nope）');
  assert.equal(ctx.zuMktReasonText({ engine: { reason: 'booting' } }), '（booting）');
});

test('09 分片的面板级委托确实接在面板的 click / change 处理器里（删掉接线面板就失灵，直接调函数的用例测不出）', () => {
  const src = readOverlayPart('09-instance-settings-and-notes.js');
  const clickAt = src.indexOf('panel.addEventListener("click", function (e) {');
  const changeAt = src.indexOf('panel.addEventListener("change", function (e) {');
  const clickWire = src.indexOf('e.target.closest(".zu-mkt") && zuMktSettingsClick(e.target)) return;');
  const changeWire = src.indexOf('e.target.closest(".zu-mkt") && zuMktSettingsChange(e.target)) return;');
  assert.ok(clickAt >= 0 && changeAt > clickAt, '面板 click / change 处理器都在');
  assert.ok(clickWire > clickAt && clickWire < changeAt, '点击委托落在 click 处理器里');
  assert.ok(changeWire > changeAt, 'change 委托落在 change 处理器里');
  assert.ok(src.indexOf('state.settingsSec === "market" && typeof zuMktSecActive === "function"') >= 0, '分区激活时拉取');
  assert.ok(src.indexOf('zuMktSettingsSync(panel)') >= 0, '面板回填');
});

test('推送带来的状态文件 pid 变了（扩展进程死而复生）：旧的「已死」判定作废，不再显示「行情扩展未运行」', { timeout: 5000 }, () => {
  const P = mkPanel();
  const st = defaultStatus();
  const { ctx } = mkctx({ docSections: P.docSections, marketSettings: { config: defaultConfig(), status: Object.assign({}, st, { pid: 1111 }), statusAt: 1, at: 1 } });
  ctx.zuMktAlive = false;   // 上一次 get：pid 1111 已死
  ctx.zuMktSettingsSync(P.panel);
  assert.match(P.els.status.textContent, /行情扩展未运行/, '前置：旧进程已死时显示未运行');
  // 推送：新进程 pid 2222 写出的状态
  ctx.state.marketSettings = { config: defaultConfig(), status: Object.assign({}, st, { pid: 2222 }), statusAt: 2, at: 2 };
  ctx.zuMktOnPush();
  assert.doesNotMatch(P.els.status.textContent, /行情扩展未运行/, '进程换了：判定回到未知，按状态文件内容显示');
  assert.match(P.els.status.textContent, /模块开 · 引擎 运行中/);
  // 同一进程的后续推送不改动判定
  ctx.zuMktAlive = true;
  ctx.state.marketSettings = { config: defaultConfig(), status: Object.assign({}, st, { pid: 2222, generation: 5 }), statusAt: 3, at: 3 };
  ctx.zuMktOnPush();
  assert.equal(ctx.zuMktAlive, true, 'pid 没变：保留判定');
});
/* ---------- v669 金十行内凭据（粘贴 Token＋保存＋清除，样式同行情扩展）与生效准入徽标 ---------- */

test('金十行内凭据：保存走 market-credential-write（长度校验、成功清空输入、失败保留草稿）、清除走 clear、申请是纯外链；旧主进程给「需重启」', () => {
  const ms = { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 };
  // 长度校验：<8 不发请求，行内报错
  const A = mkPanel();
  const a = mkctx({ docSections: A.docSections, marketSettings: ms });
  A.els.jin10Tok.value = 'short';
  assert.equal(a.ctx.zuMktSettingsClick(A.els.jin10Save), true);
  assert.equal(a.calls.requests.filter((r) => r.action === 'market-credential-write').length, 0, '长度不足不发请求');
  assert.match(A.els.note.textContent, /8–256/, '行内报长度错');
  // 保存：载荷 {action:'set', token}；成功回执清空输入并给行内反馈；凭据原文只进这一个请求
  const B = mkPanel();
  const extUrls = [];
  const b = mkctx({
    docSections: B.docSections, marketSettings: ms,
    window: { zcode: { openExternal: (u) => extUrls.push(u) } },
    reply: (action, extra) => {
      if (action !== 'market-credential-write') return { ok: false, error: 'unexpected' };
      b.lastCred = extra;
      return { ok: true };
    }
  });
  B.els.jin10Tok.value = '  tok-1234567890\n';   // 粘贴常带首尾空白：trim 后再发
  assert.equal(b.ctx.zuMktSettingsClick(B.els.jin10Save), true);
  assert.deepEqual(j(b.lastCred), { credential: { action: 'set', token: 'tok-1234567890' } }, '凭据只经请求载荷，不进配置补丁');
  assert.equal(B.els.jin10Tok.value, '', '成功后清空输入（只写不读）');
  assert.match(B.els.note.textContent, /已保存金十 Token/, '成功反馈内联');
  // 失败：草稿保留可改了重试
  const C = mkPanel();
  const c = mkctx({
    docSections: C.docSections, marketSettings: ms,
    reply: (action) => (action === 'market-credential-write' ? { ok: false, error: 'credential credential-store-failed' } : { ok: false, error: 'unexpected' })
  });
  C.els.jin10Tok.value = 'tok-1234567890';
  c.ctx.zuMktSettingsClick(C.els.jin10Save);
  assert.equal(C.els.jin10Tok.value, 'tok-1234567890', '失败保留草稿');
  assert.match(C.els.note.textContent, /保存失败/, '失败反馈内联');
  // 清除：载荷 {action:'clear'}
  const D = mkPanel();
  const d = mkctx({
    docSections: D.docSections, marketSettings: ms,
    reply: (action, extra) => { d.lastCred = extra; return { ok: true }; }
  });
  assert.equal(d.ctx.zuMktSettingsClick(D.els.jin10Clear), true);
  assert.deepEqual(j(d.lastCred), { credential: { action: 'clear' } });
  assert.match(D.els.note.textContent, /已清除金十 Token/);
  // 旧主进程（动作不存在）：给「需重启」，同样不发写入
  const E = mkPanel();
  const e2 = mkctx({
    docSections: E.docSections, marketSettings: ms,
    reply: () => ({ ok: false, error: 'unknown action: market-credential-write' })
  });
  E.els.jin10Tok.value = 'tok-1234567890';
  e2.ctx.zuMktSettingsClick(E.els.jin10Save);
  assert.match(E.els.note.textContent, /需要重启 ZCode/, '旧主进程给需重启提示');
  assert.equal(e2.ctx.zuMktNeedRestart, true);
  // 申请入口：纯外链
  const F = mkPanel();
  const f = mkctx({ marketSettings: ms, window: { zcode: { openExternal: (u) => extUrls.push(u) } } });
  assert.equal(f.ctx.zuMktSettingsClick(F.els.jin10Apply), true);
  assert.deepEqual(extUrls, ['https://mcp.jin10.com/app/']);
});

test('金十徽标照实说：生效准入 BLOCKED（未设 Token）显「未设置 Token」、其余源仍「未准入」；凭据输入框不被同步回填（只写不读）', () => {
  const ms = { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 };
  const P = mkPanel();
  P.els.jin10Tok.value = 'tok-draft-should-survive-sync';
  const { ctx } = mkctx({ docSections: P.docSections, marketSettings: ms });
  ctx.zuMktSettingsSync(P.panel);
  assert.equal(P.els.jin10Tok.value, 'tok-draft-should-survive-sync', '草稿不被推送回填清掉（只写不读）');
  assert.equal(P.els.badges.jin10.hidden, false);
  assert.equal(P.els.badges.jin10.textContent, '未设置 Token', '金十的未准入=没填 Token，照实说');
  assert.equal(P.els.badges.eastmoney.textContent, '未准入', '其余源维持「未准入」');
  // 凭据状态字（扩展视图同款）：随状态文件 credentialSet 三态
  const msFalse = { config: defaultConfig(), status: Object.assign(defaultStatus(), { credentialSet: false }), statusAt: 1, at: 1 };
  const P2 = mkPanel();
  const c2 = mkctx({ docSections: P2.docSections, marketSettings: msFalse });
  c2.ctx.zuMktSettingsSync(P2.panel);
  assert.equal(P2.els.credState.hidden, false);
  assert.equal(P2.els.credState.textContent, '未设置', '未设置照实说');
  assert.equal(P2.els.credState.classList.contains('zu-mkt-cred-ok'), false, '未设置不着成功色');
  assert.equal(P.els.credState.hidden, false);
  assert.equal(P.els.credState.textContent, '已设置 ✓', '已设置带勾（输入框只写不读，状态在这里可见）');
  assert.equal(P.els.credState.classList.contains('zu-mkt-cred-ok'), true, '已设置着成功色');
  // 状态文件不在（扩展未运行）：状态未知 → 隐藏
  const P3 = mkPanel();
  const c3 = mkctx({ docSections: P3.docSections, marketSettings: { config: defaultConfig(), status: null, statusAt: null, at: 1 } });
  c3.ctx.zuMktSettingsSync(P3.panel);
  assert.equal(P3.els.credState.hidden, true, '状态未知不瞎说');
});
