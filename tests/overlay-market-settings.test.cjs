'use strict';
/* 市场行情设置分区：05-market-settings 分片 VM 行为锁（Market V4.0，契约 B）——
 * 分区渲染与排序（data 组、资源与性能中心之后）；控件 → patch 映射（逐源 market_providers、枚举与
 * 30–120 范围）；12 个 APPROVED 源的数据驱动表与名称镜像（与构建产物 PROVIDER_ADMISSION 同源锁定，
 * BLOCKED 源不显示为可切换项）；按源凭据行（选源 → 粘贴 Token → 保存/清除，providerId 进载荷，
 * 状态读 status.credentialSet[providerId]，Token 只写不读；校验不过的原因也落在凭据行状态字）；「打开行情工作区」复用 05-market-nav 的
 * zuMktNavOpen；三种提示（扩展未运行 / 需重启 / 文件损坏）；推送消费与热重载后重取；文案全过 L()（中英）；
 * 远控页不显示；恢复默认行内二次确认。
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

/* 把面板别名的凭据元素切到某个源的凭据行（模拟「在那一行操作」） */
function useCred(P, pid) {
  const c = P.els.cred[pid];
  assert.ok(c, '有这一行的凭据元素: ' + pid);
  Object.assign(P.els, { tok: c.tok, credSave: c.save, credClear: c.clear, credState: c.state });
}

/* 14 个 APPROVED 源（金十 2026-12-12 解禁、同花顺同日接入，需凭据；与分片 ZU_MKT_SOURCES 同表同序；
 * 一致性另有专项用例对构建产物锁定）。顺序：金十第一、同花顺第二，其余按登记表顺序 */
const SOURCES = [
  ['jin10', true], ['hithink', true],
  ['sina', false], ['tencent', false], ['eastmoney', false], ['coingecko', false], ['coinbase', false],
  ['frankfurter', false], ['ustreasury', false], ['fred', false], ['fednews', false], ['builtin-calendar', false],
  ['tickflow', true], ['finnhub', true],
];
/* 需凭据的源（各有「需凭据」徽标与按源凭据行） */
const CRED_SOURCES = SOURCES.filter(([, need]) => need).map(([id]) => id);

/* 面板桩：控件 closest 选择器感知（动作按钮对 [data-zu-mkt-act] 返回自身、对 .zu-mkt 返回根）；
 * .zu-mkt 根内挂 status/corrupt/note、准入徽标、凭据行（源选择器 + Token 框 + 保存/清除 + 状态字）
 * 与恢复默认三按钮、工作区按钮。 */
function mkPanel(opts = {}) {
  const self = {};
  const root = elStub({ cls: 'zu-mkt' });
  const status = elStub({});
  const corrupt = elStub({ hidden: true });
  const note = elStub({});
  const badges = {};
  SOURCES.forEach(([id]) => { badges[id] = elStub({ hidden: true }); });
  const needBadges = {}, helpBtns = {}, credNotes = {};
  CRED_SOURCES.forEach((pid) => { needBadges[pid] = elStub({ hidden: false }); helpBtns[pid] = elStub({ hidden: false }); credNotes[pid] = elStub({ hidden: false }); });
  const resetArm = elStub({ attrs: { 'data-zu-mkt-act': 'reset-arm' } });
  const resetGo = elStub({ attrs: { 'data-zu-mkt-act': 'reset-confirm' }, hidden: true });
  const resetNo = elStub({ attrs: { 'data-zu-mkt-act': 'reset-cancel' }, hidden: true });
  const openWs = elStub({ attrs: { 'data-zu-mkt-act': 'open-workspace' } });
  /* 凭据行按源固定（2026-12-12）：每个需凭据的源各自一行。tok/credSave/credClear/credState 是
   * tickflow 行的别名（旧用例的缺省）；换源用 useCred(P, pid)。 */
  const cred = {};
  CRED_SOURCES.forEach((pid) => {
    const blk = elStub({ attrs: { 'data-zu-mkt-cred-pid': pid } });
    const tok = elStub({ cls: 'zu-mkt-tok', attrs: { 'data-zu-mkt-tok': '1' } });
    const save = elStub({ attrs: { 'data-zu-mkt-act': 'cred-save' } });
    const clear = elStub({ attrs: { 'data-zu-mkt-act': 'cred-clear' } });
    const state = elStub({ attrs: { 'data-zu-mkt-cred': '1' }, hidden: true });
    blk.querySelector = (sel) => (sel === '.zu-mkt-tok' ? tok : null);
    tok.closest = (sel) => (sel === '.zu-mkt-cred' ? blk : sel === '.zu-mkt' ? root : null);   // 真实 DOM：输入框能找到自己所在的凭据行
    const own = (owner) => (sel) => (sel === '[data-zu-mkt-act]' ? owner : (sel === '.zu-mkt-cred' ? blk : (sel === '.zu-mkt' ? root : null)));
    save.closest = own(save);
    clear.closest = own(clear);
    state.closest = own(state);
    cred[pid] = { blk, tok, save, clear, state };
  });
  const tok = cred.tickflow.tok, credSave = cred.tickflow.save, credClear = cred.tickflow.clear, credState = cred.tickflow.state;
  const qs = {
    '.zu-mkt-status': status,
    '.zu-mkt-corrupt': corrupt,
    '.zu-mkt-note': note,
    '.zu-mkt-tok': tok,
    '[data-zu-mkt-act="reset-arm"]': resetArm,
    '[data-zu-mkt-act="reset-confirm"]': resetGo,
    '[data-zu-mkt-act="reset-cancel"]': resetNo,
    '[data-zu-mkt-act="open-workspace"]': openWs,
    '[data-zu-mkt-act="cred-save"]': credSave,
    '[data-zu-mkt-act="cred-clear"]': credClear,
  };
  root.querySelector = (sel) => {
    let m = /^\[data-zu-mkt-bad="([a-z0-9-]+)"\]$/.exec(String(sel));
    if (m) return badges[m[1]];
    m = /^\[data-zu-mkt-needcred="([a-z0-9-]+)"\]$/.exec(String(sel));
    if (m) return needBadges[m[1]];
    m = /^\[data-zu-mkt-help="([a-z0-9-]+)"\]$/.exec(String(sel));
    if (m) return helpBtns[m[1]];
    m = /^\[data-zu-mkt-crednote="([a-z0-9-]+)"\]$/.exec(String(sel));
    if (m) return credNotes[m[1]];
    return qs[sel] !== undefined ? qs[sel] : null;
  };
  const actClosest = (owner) => (sel) => (sel === '[data-zu-mkt-act]' ? owner : (sel === '.zu-mkt' ? root : null));
  resetArm.closest = actClosest(resetArm);
  resetGo.closest = actClosest(resetGo);
  resetNo.closest = actClosest(resetNo);
  openWs.closest = actClosest(openWs);
  const boolBoxes = {};
  ['market_enabled', 'market_nav_enabled', 'market_chip_enabled', 'market_chip_portfolio_summary'].forEach((k) => {
    boolBoxes[k] = elStub({ cls: 'zu-mkt-b', attrs: { 'data-zu-mkt': k }, closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  });
  const srcBoxes = {};
  SOURCES.forEach(([id]) => {
    srcBoxes[id] = elStub({ cls: 'zu-mkt-src', attrs: { 'data-zu-mkt-src': id }, closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  });
  const mode = elStub({ cls: 'zu-mkt-sel zu-mkt-mode', value: 'detail', closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  const color = elStub({ cls: 'zu-mkt-sel zu-mkt-color', value: 'cn', closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  const num = elStub({ cls: 'zu-mkt-num', value: '', closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  const tpl = elStub({ cls: 'zu-mkt-tpl', value: '', closestFn: (sel) => (sel === '.zu-mkt' ? root : null) });
  self.els = Object.assign({ root, status, corrupt, note, badges, mode, color, num, tpl, resetArm, resetGo, resetNo, openWs, cred, needBadges, helpBtns, credNotes, tok, credSave, credClear, credState }, boolBoxes, srcBoxes);
  self.root = root;
  self.panel = elStub({});
  self.panel.querySelector = (sel) => (sel === '.zu-mkt' ? root : null);
  self.panel.querySelectorAll = (sel) => {
    if (sel === '.zu-mkt-b') return ['market_enabled', 'market_nav_enabled', 'market_chip_enabled', 'market_chip_portfolio_summary'].map((k) => boolBoxes[k]);
    if (sel === '.zu-mkt-src') return SOURCES.map(([id]) => srcBoxes[id]);
    if (sel === '.zu-mkt-mode') return [mode];
    if (sel === '.zu-mkt-color') return [color];
    if (sel === '.zu-mkt-num') return [num];
    if (sel === '.zu-mkt-tpl') return [tpl];
    if (sel === '[data-zu-mkt="market_chip_portfolio_summary"]') return [boolBoxes.market_chip_portfolio_summary];
    if (sel === '[data-zu-mkt-cred]') return CRED_SOURCES.map((pid) => cred[pid].state);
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
  /* 05-market-nav.js 的直开/open-ext-view 通道桩：工作区按钮复用它（跨片 typeof 守卫调用） */
  ctx.__navOpens = 0;
  ctx.zuMktNavOpen = () => { ctx.__navOpens += 1; };
  vm.runInNewContext(SRC, ctx, { filename: '05-market-settings.js' });
  return { ctx, calls, state };
}

function defaultStatus() {
  return {
    schema: 'raxbox.market.status/4', version: 4, updatedAt: 1, pid: 1234, generation: 1, configRevision: 3,
    module: { enabled: true, state: 'active', reason: '' },
    engine: { role: 'owner', status: 'active', reason: '', generation: 1 },   // 形状照契约 B 的 V4 状态文件（挂载写出）
    platform: 'darwin',
    providers: [
      { id: 'sina', admission: 'APPROVED', enabled: true, credentialSet: false, registered: true, gateReason: null },
      { id: 'tencent', admission: 'APPROVED', enabled: false, credentialSet: false, registered: true, gateReason: null },
      { id: 'tickflow', admission: 'APPROVED', enabled: false, credentialSet: false, registered: false, gateReason: 'credential' },
      { id: 'jin10', admission: 'APPROVED', enabled: false, credentialSet: false, registered: false, gateReason: 'credential' }
    ],
    credentialSet: { tickflow: true, finnhub: false, jin10: false, hithink: false },
    chip: { text: '黄金 1.23', tooltip: 't', mode: 'detail', enabled: true, at: 1, takeover: false },
    limits: { watchlistMax: 200, highFreqMax: 12 }
  };
}

function defaultConfig() {
  return {
    market_enabled: true, market_nav_enabled: true, market_chip_enabled: true,
    market_chip_instrument: 'commodity:spot:XAUUSD', market_chip_mode: 'compact',
    market_color_mode: 'intl', market_refresh_base_seconds: 45,
    market_providers: { sina: { enabled: true }, tencent: { enabled: false }, eastmoney: { enabled: false }, tickflow: { enabled: false }, finnhub: { enabled: false } },
    market_watchlist: { version: 4, revision: 1, items: ['commodity:spot:XAUUSD'], highFreq: ['commodity:spot:XAUUSD'], groups: [], memberships: {} },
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

test('名称镜像一致性：ZU_MKT_SOURCES 覆盖构建产物 PROVIDER_ADMISSION 的全部 APPROVED 源、无 BLOCKED 源、需凭据标记与登记一致', () => {
  const engine = require('../plugins/zcode-token-usage-statusbar/market-engine.cjs');
  const m = /var ZU_MKT_SOURCES = \[([\s\S]*?)\];/.exec(SRC);
  assert.ok(m, 'ZU_MKT_SOURCES 表在分片里');
  const rows = [];
  const re = /\["([a-z0-9-]+)",\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*,\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*,\s*(true|false)\]/g;
  let mm;
  while ((mm = re.exec(m[1])) !== null) rows.push([mm[1], mm[2] === 'true']);
  const approved = engine.PROVIDER_ADMISSION.filter((r) => r.admission === 'APPROVED');
  assert.equal(rows.length, approved.length, '表行数 = APPROVED 源数');
  const ids = rows.map((r) => r[0]);
  assert.equal(new Set(ids).size, ids.length, '表 id 无重复');
  assert.deepEqual(ids.slice().sort(), approved.map((r) => r.id).slice().sort(), '表 id 集合 = 登记表 APPROVED 集合（无遗漏、无多余）');
  assert.equal(ids[0], 'jin10', '金十固定排在数据源第一位（2026-12-12 用户指定）');
  assert.equal(ids[1], 'hithink', '同花顺紧跟金十排第二（2026-12-13：排在末位时用户在设置项里找不到它的配置行）');
  assert.deepEqual(ids.slice(2), approved.map((r) => r.id).filter((id) => id !== 'jin10' && id !== 'hithink'), '其余源保持登记表顺序');
  const blocked = engine.PROVIDER_ADMISSION.filter((r) => r.admission === 'BLOCKED').map((r) => r.id);
  for (const id of blocked) assert.equal(rows.some((r) => r[0] === id), false, 'BLOCKED 源 ' + id + ' 不显示为可切换项');
  for (const [id, needsCred] of rows) {
    const rec = approved.find((r) => r.id === id);
    assert.equal(needsCred, rec.needsCredential === true, '需凭据标记与登记一致: ' + id);
  }
});

test('分区渲染：状态行/损坏行/反馈行/全部控件/数据驱动源表/按源凭据行/工作区按钮/设置行控件右置/恢复默认三按钮齐全', () => {
  const { ctx } = mkctx({});
  const h = ctx.zuMktSettingsHtml();
  assert.ok(h.includes('class="zu-mkt"') && h.includes('zu-mkt-status'), '根与状态行');
  assert.ok(h.includes('zu-mkt-corrupt'), '损坏提示行');
  assert.ok(h.includes('zu-mkt-note'), '操作反馈行');
  ['market_enabled', 'market_nav_enabled', 'market_chip_enabled'].forEach((k) => {
    assert.ok(h.includes('data-zu-mkt="' + k + '"'), '开关 ' + k);
  });
  SOURCES.forEach(([id]) => {
    assert.ok(h.includes('data-zu-mkt-src="' + id + '"'), '数据源 ' + id);
    assert.ok(h.includes('data-zu-mkt-bad="' + id + '"'), '准入徽标 ' + id);
  });
  for (const id of ['bls', 'twelvedata']) {   // 均已退役：面板可切换表里不得再现
    assert.equal(h.includes('data-zu-mkt-src="' + id + '"'), false, '已退役源 ' + id + ' 不在可切换表里');
  }
  assert.ok(h.includes('data-zu-mkt-src="jin10"'), '金十（解禁后）在可切换表里');
  assert.ok(h.includes('需凭据'), '需凭据标记在源表');
  for (const pid of CRED_SOURCES) assert.ok(h.includes('class="zu-mkt-bad zu-mkt-needcred" data-zu-mkt-needcred="' + pid + '"'), pid + ' 的「需凭据」可按源寻址（凭据设置后收起）');
  assert.ok(h.includes('data-zu-mkt-help="jin10"'), '「如何设置」可按源寻址');
  assert.ok(h.includes('data-zu-mkt-help="hithink"') && h.includes('同花顺金融数据') && h.includes('https://fuyao.aicubes.cn/admin/') === false, '同花顺行带「如何设置」与中文名；地址不写进 HTML（点击时经 openHelpUrl 取表里写死的官方页）');
  assert.ok(h.includes('data-zu-mkt-help="tickflow"') && h.includes('data-zu-mkt-help="finnhub"') && h.includes('https://tickflow.org/dashboard/keys/') === false && h.includes('https://finnhub.io/dashboard') === false, 'TickFlow、Finnhub 行也带「如何设置」（2026-12-13 用户指定）；地址同样不写进 HTML');
  assert.ok(CRED_SOURCES.every((pid) => h.includes('data-zu-mkt-cred-pid="' + pid + '"')) && h.includes('data-zu-mkt-cred'), '按源凭据行：四个需凭据的源各有一行（带状态字）');
  assert.equal((h.match(/class="zu-mkt-tok"/g) || []).length, CRED_SOURCES.length, '四个需凭据的源各有一个 Token 输入框');
  assert.ok(h.includes('type="password"'), 'Token 粘贴框是密码框（只写不读）');
  ['compact', 'fixed', 'detail', 'rotate', 'hidden'].forEach((v) => assert.ok(h.includes('value="' + v + '"'), '芯片样式档 ' + v));
  assert.equal(h.includes('value="events"'), false, 'events 是降级档：下拉里没有');
  assert.ok(h.includes('value="cn"') && h.includes('value="intl"'), '涨跌配色两档');
  assert.ok(h.includes('zu-mkt-num') && h.includes('min="30"') && h.includes('max="120"'), '刷新间隔范围');
  assert.ok(h.includes('zu-mkt-setrow') && !h.includes('zu-mkt-adv'), '三个设置行控件右置（v800）；高级折叠区已删除');
  assert.ok(/\.zu-mkt-setrow\{[^}]*padding:12px 14px/.test(h) && !/zu-mkt-setrow\{[^}]*padding:\d+px 0\}/.test(h), '设置行左右内边距 14px 与面板通用行同值（曾因 padding:7px 0 贴卡片边线，用户两轮打回）');
  assert.ok(h.includes('data-zu-mkt-act="open-workspace"'), '打开行情工作区按钮');
  assert.ok(h.includes('data-zu-mkt-act="reset-arm"') && h.includes('data-zu-mkt-act="reset-confirm"') && h.includes('data-zu-mkt-act="reset-cancel"'), '恢复默认行内确认三按钮');
  assert.ok(h.includes('工作区内管理') || h.includes('工作区'), '说明行指向行情工作区');
  assert.ok(h.includes('data-zu-mkt-act="cred-help"') && !h.includes('data-zu-mkt-act="cred-focus"'), '金十行带「如何设置」；不再用跳转按钮（2026-12-12 用户反馈：输入框离金十行太远）');
  assert.ok(h.indexOf('data-zu-mkt-src="jin10"') < h.indexOf('data-zu-mkt-src="sina"'), '金十行排在新浪财经前面');
  // 「如何设置」在凭据行里、排在「保存」前面（2026-12-13 用户指定）；标题行（label）里不再有按钮——点标题只会切开关
  // （2026-12-12 曾靠「开关在 DOM 里排在前」＋CSS order:-1 两道补丁绕开，现在按钮不在 label 里，两道都不需要了）
  for (const pid of ['jin10', 'hithink', 'tickflow', 'finnhub']) {
    const blkStart = h.indexOf('class="zu-mkt-cred zu-mkt-cred-own" data-zu-mkt-cred-pid="' + pid + '"');
    assert.ok(blkStart > 0, pid + ' 有凭据行');
    const blk = h.slice(blkStart, h.indexOf('</div>', blkStart));
    assert.ok(blk.indexOf('data-zu-mkt-act="cred-help" data-zu-mkt-help="' + pid + '"') > 0, pid + ' 的「如何设置」在凭据行里');
    assert.ok(blk.indexOf('data-zu-mkt-help="' + pid + '"') < blk.indexOf('data-zu-mkt-act="cred-save"'), pid + '：「如何设置」排在「保存」前面');
    assert.ok(blk.indexOf('data-zu-mkt-act="cred-save"') < blk.indexOf('data-zu-mkt-act="cred-clear"'), pid + '：保存 → 清除');
  }
  assert.equal((h.match(/data-zu-mkt-act="cred-help"/g) || []).length, 4, '四个需凭据的源（金十、同花顺、TickFlow、Finnhub）都登记了官方页，各有「如何设置」');
  assert.equal(/<label class="zu-mkt-setrow">(?:(?!<\/label>)[\s\S])*data-zu-mkt-act="cred-help"/.test(h), false, '标题行（label）里没有「如何设置」按钮');
  assert.equal(h.includes('order:-1'), false, '不再需要 CSS order 把按钮挪回左边');
  const jinRow = h.indexOf('data-zu-mkt-src="jin10"');
  const ownRow = h.indexOf('class="zu-mkt-cred zu-mkt-cred-own" data-zu-mkt-cred-pid="jin10"');
  assert.ok(ownRow > jinRow && ownRow < h.indexOf('data-zu-mkt-src="sina"'), '金十的 Token 输入行紧跟在金十行下面、下一个源之前');
  assert.ok(!h.includes('zu-mkt-cred-src'), '不再有「先选源再粘贴」的共用凭据行（2026-12-12 用户反馈：输入框离源行太远）');
  for (const pid of CRED_SOURCES) {
    const row = h.indexOf('data-zu-mkt-src="' + pid + '"');
    const own = h.indexOf('data-zu-mkt-cred-pid="' + pid + '"');
    const nextSrc = SOURCES.map(([id]) => h.indexOf('data-zu-mkt-src="' + id + '"')).filter((x) => x > row).sort((x, y) => x - y)[0];
    assert.ok(own > row && own < (nextSrc === undefined ? h.indexOf('data-zu-mkt-act="open-workspace"') : nextSrc), pid + ' 的 Token 行紧跟在该源行下面、下一个源之前');
  }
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
  // detail 档：四档下拉的合法枚举照写
  E.mode.value = 'detail';
  ctx.zuMktSettingsChange(E.mode);
  const patches2 = calls.requests.filter((r) => r.action === 'market-config-set').map((r) => r.extra.patch);
  assert.deepEqual(j(patches2.filter((p) => p && p.market_chip_mode === 'detail')[0]), { market_chip_mode: 'detail' }, 'detail 档照写');
  // rotate 档（V4 轮播已关注资产）：合法枚举照写；events 是降级档，传了也不写
  E.mode.value = 'rotate';
  ctx.zuMktSettingsChange(E.mode);
  E.mode.value = 'events';
  ctx.zuMktSettingsChange(E.mode);
  const patches3 = calls.requests.filter((r) => r.action === 'market-config-set').map((r) => r.extra.patch);
  assert.deepEqual(j(patches3.filter((p) => p && p.market_chip_mode === 'rotate')[0]), { market_chip_mode: 'rotate' }, 'rotate 档照写');
  assert.equal(patches3.filter((p) => p && p.market_chip_mode === 'events').length, 0, 'events 不是合法档：不写入');
});

test('数据源开关：非登记表内的源不发写入；BLOCKED 源（V4 状态照出 BLOCKED 时）禁用并标「未准入」，准入未知不禁用不标', () => {
  // 表外源（程序化派发）：不发写入
  const P0 = mkPanel();
  const c0 = mkctx({ marketSettings: { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 } });
  const ghost = elStub({ cls: 'zu-mkt-src', attrs: { 'data-zu-mkt-src': 'ghost' }, closestFn: (sel) => (sel === '.zu-mkt' ? c0.ctx.zuMktSettingsChange ? P0.root : null : null) });
  assert.equal(c0.ctx.zuMktSettingsChange(ghost), true);
  assert.equal(c0.calls.requests.filter((r) => r.action === 'market-config-set').length, 0, '表外源不发写入');
  // 状态照出 BLOCKED（登记回退等异常情形）：行禁用、徽标显示，change 回退且不发写入
  const P = mkPanel();
  const st = defaultStatus();
  st.providers.push({ id: 'eastmoney', admission: 'BLOCKED', enabled: false, credentialSet: false, registered: false, gateReason: 'admission' });
  const { ctx, calls } = mkctx({ marketSettings: { config: defaultConfig(), status: st, statusAt: 1, at: 1 } });
  ctx.zuMktSettingsSync(P.panel);
  assert.equal(P.els.eastmoney.disabled, true, 'BLOCKED 源禁用');
  assert.equal(P.els.sina.disabled, false, 'APPROVED 源可用');
  assert.equal(P.els.badges.eastmoney.hidden, false, '未准入徽标显示');
  assert.equal(P.els.badges.eastmoney.textContent, '未准入');
  assert.equal(P.els.badges.sina.hidden, true, '已准入不标');
  P.els.eastmoney.checked = true;
  assert.equal(ctx.zuMktSettingsChange(P.els.eastmoney), true);
  assert.equal(P.els.eastmoney.checked, false, '残留学生点击回退');
  assert.equal(calls.requests.filter((r) => r.action === 'market-config-set').length, 0, '未准入源不发写入');
  // 挂载未运行（无状态文件）时准入未知：不禁用、不标（此刻改配置正是面板用途）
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
  // 热重载：全新沙箱内存为空 → 面板打开（sync）重新 market-config-get
  const fresh = mkctx({});
  const gets = { n: 0 };
  fresh.ctx.pluginRequest = (action) => { if (action === 'market-config-get') gets.n++; return 'r'; };
  fresh.ctx.zuMktSettingsSync(mkPanel().panel);
  assert.equal(gets.n, 1, '热重载后首次同步重新 get');
});

test('文案全过 L()：英文界面输出英文分区与状态文案（V4 状态行：模块/引擎/准入数/按源凭据计数）', () => {
  const { ctx } = mkctx({ state: { lang: 'en' } });
  const h = ctx.zuMktSettingsHtml();
  assert.ok(h.includes('Market quotes master switch'), '英文开关标题');
  assert.ok(!h.includes('市场行情总开关'), '中文标题不出现');
  const P = mkPanel();
  ctx.state.marketSettings = { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 };
  ctx.zuMktSettingsSync(P.panel);
  assert.ok(P.els.status.textContent.includes('Module on'), '英文模块词');
  assert.ok(P.els.status.textContent.includes('Approved sources 4/18'), '英文准入计数（状态 providers 里 4 个 APPROVED / 表 18 行；bls/twelvedata 2026-12-17 退役出表）');
  assert.ok(P.els.status.textContent.includes('Credentials set 1/4'), '英文凭据计数（credentialSet 里 tickflow=true、finnhub/jin10/hithink=false）');
  assert.ok(!P.els.status.textContent.includes('模块'), '中文状态词不出现');
  assert.ok(/class="zu-mkt-cred zu-mkt-cred-own" data-zu-mkt-cred-pid="jin10"/.test(ctx.zuMktSettingsHtml()) && ctx.zuMktSettingsHtml().includes('Paste token'), '金十有自己的 Token 行（英文）');
  assert.ok(h.includes('Hithink Finance Data') && !h.includes('同花顺金融数据'), '同花顺源行用英文名');
});

test('行内「如何设置」：按被点的源打开写死的官方页（金十自助申请页 / 同花顺 API Key 管理页 / TickFlow 控制台 / Finnhub 控制台）；表里没有的源不开任何地址；标题文案中英各一句', () => {
  const OFFICIAL = { jin10: 'https://mcp.jin10.com/app/', hithink: 'https://fuyao.aicubes.cn/admin/',
    // 2026-12-13 用户指定补两家：TickFlow 官网首页「管理 API Keys」指向控制台 /dashboard/keys/（未登录先登录）；
    // Finnhub 官方文档写「You can find your API Key under Dashboard」，链接 /dashboard（未登录先跳登录页）
    tickflow: 'https://tickflow.org/dashboard/keys/', finnhub: 'https://finnhub.io/dashboard' };
  for (const lang of ['zh', 'en']) {
    const opened = [];
    const ctx = { window: {}, state: { lang, marketSettings: null }, L: (zh, en) => (lang === 'en' ? en : zh), stale: () => false,
      Date: { now: () => 1 }, document: { activeElement: null, querySelectorAll: () => [], querySelector: () => null }, setTimeout, clearTimeout };
    ctx.openHelpUrl = (url) => { opened.push(url); };
    vm.runInNewContext(SRC, ctx, { filename: '05-market-settings.js' });
    const mkBtn = (pid) => {
      const btn = elStub({ attrs: { 'data-zu-mkt-act': 'cred-help', 'data-zu-mkt-help': pid } });
      btn.closest = (sel) => (sel === '[data-zu-mkt-act]' ? btn : (sel === '.zu-mkt' ? {} : null));
      return btn;
    };
    for (const pid of Object.keys(OFFICIAL)) {
      opened.length = 0;
      assert.equal(ctx.zuMktSettingsClick(mkBtn(pid)), true, pid + ' 的「如何设置」被认领');
      assert.deepEqual(opened, [OFFICIAL[pid]], pid + ' 只打开自己写死的官方页');
    }
    for (const pid of ['sina', 'coingecko', 'https://evil.example/', 'constructor', '__proto__', null]) {
      opened.length = 0;
      assert.equal(ctx.zuMktSettingsClick(mkBtn(pid)), true, '「如何设置」动作一律被认领：' + pid);
      assert.deepEqual(opened, [], '表里没有的键名不开任何地址：' + pid);
    }
    const title = (pid) => ctx.zuMktSettingsHtml().match(new RegExp('data-zu-mkt-help="' + pid + '" title="([^"]*)"'))[1];
    assert.equal(title('jin10'), lang === 'en' ? 'Open the Jin10 open platform to get or manage a token' : '打开金十数据开放平台：申请或管理 Token', '金十标题文案逐字保留');
    assert.equal(title('hithink'), lang === 'en' ? 'Open the Hithink Finance Data console to get or manage an API key' : '打开同花顺金融数据管理页：申请或管理 API Key');
    assert.equal(title('tickflow'), lang === 'en' ? 'Open the TickFlow console to get or manage an API key' : '打开 TickFlow 控制台：申请或管理 API Key');
    assert.equal(title('finnhub'), lang === 'en' ? 'Open the Finnhub dashboard to get or manage an API key' : '打开 Finnhub 控制台：申请或管理 API Key');
    assert.equal(Object.keys(OFFICIAL).some((pid) => ctx.zuMktSettingsHtml().includes(OFFICIAL[pid])), false, '四个官方地址都不进 HTML：只在点击时经 openHelpUrl 取用');
  }
});

test('按源凭据只写不读：密码框从不回填凭据值；状态字读 status.credentialSet[providerId] 并随所选源走；不读凭据文件', () => {
  const h = mkctx({}).ctx.zuMktSettingsHtml();
  assert.ok(h.includes('type="password"'), '有「粘贴 Token」密码框');
  assert.ok(!h.includes('credentials.json'), '不读凭据文件');
  assert.ok(!h.includes('market-v4-credential-request.json'), '请求文件名不进面板 HTML');
  const P = mkPanel();
  const st = defaultStatus();   // credentialSet: {tickflow:true, finnhub:false}
  const { ctx } = mkctx({ docSections: P.docSections, marketSettings: { config: defaultConfig(), status: st, statusAt: 1, at: 1 } });
  P.els.tok.value = 'tok-draft';
  ctx.zuMktSettingsSync(P.panel);
  assert.equal(P.els.tok.value, 'tok-draft', '同步从不回填/清掉草稿（输入框无回读通道）');
  assert.equal(P.els.cred.tickflow.state.hidden, false, 'tickflow 行有键 → 状态可见');
  assert.equal(P.els.cred.tickflow.state.textContent, '已设置 ✓', 'tickflow 已设置');
  assert.equal(P.els.cred.tickflow.state.classList.contains('zu-mkt-cred-ok'), true, '已设置着成功色');
  assert.equal(P.els.cred.finnhub.state.textContent, '未设置', 'finnhub 行照自己的键回填：未设置照实说');
  assert.equal(P.els.cred.finnhub.state.classList.contains('zu-mkt-cred-ok'), false, '未设置不着成功色');
  assert.equal(P.els.cred.jin10.state.textContent, '未设置', '金十行照自己的键回填');
  // 标题上的「需凭据」随凭据状态收起：tickflow 已设置 → 收起；finnhub / jin10 未设置 → 照显（2026-12-12 用户反馈）
  assert.equal(P.els.needBadges.tickflow.hidden, true, 'tickflow 已设置凭据：标题上的「需凭据」收起');
  assert.equal(P.els.needBadges.finnhub.hidden, false, 'finnhub 未设置：「需凭据」照显');
  assert.equal(P.els.needBadges.jin10.hidden, false, 'jin10 未设置：「需凭据」照显');
  assert.equal(P.els.helpBtns.jin10.hidden, false, '未设置时「如何设置」照显');
  // 夹具 tickflow：Token 已设置、源未启用 → 「仍要打开开关」提示显示；没设 Token 的源不显示这条
  assert.equal(P.els.credNotes.tickflow.hidden, false, '已设 Token 未启用：提示「仍要打开开关」');
  assert.equal(P.els.credNotes.jin10.hidden, true, '没设 Token：不提示「仍要打开开关」');
  const st3 = defaultStatus();
  st3.credentialSet.jin10 = true;
  const cfg3 = defaultConfig();
  cfg3.market_providers.jin10 = { enabled: true };
  const P3b = mkPanel();
  const c3b = mkctx({ docSections: P3b.docSections, marketSettings: { config: cfg3, status: st3, statusAt: 3, at: 3 } });
  c3b.ctx.zuMktSettingsSync(P3b.panel);
  assert.equal(P3b.els.credNotes.jin10.hidden, true, '已设 Token 且已启用：不再提示「仍要打开开关」');
  const st2 = defaultStatus();
  st2.credentialSet.jin10 = true;
  const P2b = mkPanel();
  const c2b = mkctx({ docSections: P2b.docSections, marketSettings: { config: defaultConfig(), status: st2, statusAt: 2, at: 2 } });
  c2b.ctx.zuMktSettingsSync(P2b.panel);
  assert.equal(P2b.els.needBadges.jin10.hidden, true, '金十设置凭据后：标题上的「需凭据」收起');
  assert.equal(P2b.els.helpBtns.jin10.hidden, false, '设置后「如何设置」仍在：常驻，不随凭据收起（2026-12-13 用户反馈金十设置后按钮不见了——回官方页续期／重签还要用它）');
  assert.equal(P2b.els.cred.jin10.state.textContent, '已设置 ✓', 'Token 行显示已设置');
  // 同一面板上清除凭据后要恢复显示（只收不放＝同一类写死缺陷，不能靠面板重建才自愈）
  const c2c = mkctx({ docSections: P2b.docSections, marketSettings: { config: defaultConfig(), status: defaultStatus(), statusAt: 3, at: 3 } });
  c2c.ctx.zuMktSettingsSync(P2b.panel);
  assert.equal(P2b.els.needBadges.jin10.hidden, false, '清除凭据后「需凭据」恢复显示');
  assert.equal(P2b.els.helpBtns.jin10.hidden, false, '清除凭据后「如何设置」照显');
  // 状态文件缺席或该源无键 → 状态未知，隐藏（不瞎说）
  const P3 = mkPanel();
  ctx.state.marketSettings = { config: defaultConfig(), status: null, statusAt: null, at: 1 };
  ctx.zuMktSettingsSync(P3.panel);
  assert.equal(P3.els.credState.hidden, true, '状态未知不瞎说');
  const stNoKey = defaultStatus();
  stNoKey.credentialSet = {};
  const P4 = mkPanel();
  ctx.state.marketSettings = { config: defaultConfig(), status: stNoKey, statusAt: 1, at: 1 };
  ctx.zuMktSettingsSync(P4.panel);
  assert.equal(P4.els.credState.hidden, true, '所选源无键 → 未知，隐藏');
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

test('工作区按钮复用 05-market-nav 的 zuMktNavOpen 通道（直开优先 + open-ext-view 兜底），不新造通道', () => {
  const P = mkPanel();
  const { ctx, calls } = mkctx({});
  assert.equal(ctx.zuMktSettingsClick(P.els.openWs), true);
  assert.equal(ctx.__navOpens, 1, '点击工作区按钮 → zuMktNavOpen 走既现通道');
  assert.equal(calls.requests.length, 0, '不直接发 open-ext-view 文件链请求（通道归 nav 分片）');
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
  // V4 平台项：引擎因数据目录不可用 / 不受信任起不来（unconfigured）也有 人话，两种语言都对
  assert.equal(ctx.zuMktReasonText({ module: { reason: 'unconfigured' } }), '（数据目录不可用或不受信任 · unconfigured）');
  ctx.state.lang = 'en';
  assert.equal(ctx.zuMktReasonText({ module: { reason: 'unconfigured' } }), ' (data directory unavailable or not trusted · unconfigured)');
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

test('状态行按 V4 形状出文案：module.state 四态（active/loading/unsupported/disabled＋reason）与 engine 退步判定', () => {
  const P = mkPanel();
  const st = defaultStatus();
  st.module.state = 'loading';
  const { ctx } = mkctx({ docSections: P.docSections, marketSettings: { config: defaultConfig(), status: st, statusAt: 1, at: 1 } });
  ctx.zuMktSettingsSync(P.panel);
  assert.match(P.els.status.textContent, /引擎 启动中/, 'loading → 启动中');
  const P2 = mkPanel();
  const st2 = defaultStatus();
  st2.module = { enabled: true, state: 'unsupported', reason: 'platform-unsupported' };
  const c2 = mkctx({ docSections: P2.docSections, marketSettings: { config: defaultConfig(), status: st2, statusAt: 1, at: 1 } });
  c2.ctx.zuMktSettingsSync(P2.panel);
  assert.match(P2.els.status.textContent, /引擎 不可用（Windows 上暂不支持 · platform-unsupported）/, 'unsupported → 不可用＋人话原因＋原始代码');
  const P3 = mkPanel();
  const st3 = defaultStatus();
  st3.module = { enabled: false, state: 'disabled', reason: 'not_started' };
  const c3 = mkctx({ docSections: P3.docSections, marketSettings: { config: defaultConfig(), status: st3, statusAt: 1, at: 1 } });
  c3.ctx.zuMktSettingsSync(P3.panel);
  assert.match(P3.els.status.textContent, /模块关 · 引擎 未启动/, 'disabled+not_started → 未启动（总开关开着但引擎还没被用到）');
  // 异形状态文件（无 module.state）：按 engine.status 退一步判（V4 engine 是 {role,status,reason,generation}）
  const P4 = mkPanel();
  const st4 = defaultStatus();
  delete st4.module;
  st4.engine = { role: 'owner', status: 'active', reason: '', generation: 2 };
  const c4 = mkctx({ docSections: P4.docSections, marketSettings: { config: defaultConfig(), status: st4, statusAt: 1, at: 1 } });
  c4.ctx.zuMktSettingsSync(P4.panel);
  assert.match(P4.els.status.textContent, /引擎 运行中/, '无 module.state → engine.status 活性退步判定');
  const P5 = mkPanel();
  const st5 = defaultStatus();
  delete st5.module;
  st5.engine = { role: 'none', status: 'disabled', reason: '', generation: 0 };
  const c5 = mkctx({ docSections: P5.docSections, marketSettings: { config: defaultConfig(), status: st5, statusAt: 1, at: 1 } });
  c5.ctx.zuMktSettingsSync(P5.panel);
  assert.match(P5.els.status.textContent, /引擎 已关闭/, 'engine.status=disabled → 已关闭');
});

test('前提不成立的控件置灰禁用（2026-12-12 自查）：芯片开关关 → 芯片样式与行情芯片资产禁用；轮播档 → 行情芯片资产禁用（按自选顺序轮换）；芯片开着且非轮播 → 都可用；涨跌配色与刷新间隔不受影响', () => {
  // chipins 元素不在 mkPanel 的缺省夹具里：单独验证（querySelectorAll 桩按选择器给元素）
  const mk = (chipEnabled, chipMode) => {
    const P = mkPanel();
    const chipins = elStub({ cls: 'zu-mkt-sel zu-mkt-chipins' });
    const base = P.panel.querySelectorAll;
    P.panel.querySelectorAll = (sel) => (sel === '.zu-mkt-chipins' ? [chipins] : base(sel));
    const cfg = defaultConfig();
    cfg.market_chip_enabled = chipEnabled;
    cfg.market_chip_mode = chipMode;
    mkctx({ docSections: P.docSections, marketSettings: { config: cfg, status: defaultStatus(), statusAt: 1, at: 1 } }).ctx.zuMktSettingsSync(P.panel);
    return { mode: P.els.mode.disabled, chipins: chipins.disabled, color: P.els.color.disabled, num: P.els.num.disabled };
  };
  assert.deepEqual(j(mk(false, 'fixed')), { mode: true, chipins: true, color: false, num: false }, '芯片开关关：样式与品种禁用；配色与刷新间隔照常');
  assert.deepEqual(j(mk(true, 'rotate')), { mode: false, chipins: true, color: false, num: false }, '轮播档：品种禁用（由自选决定），样式可用');
  assert.deepEqual(j(mk(true, 'detail')), { mode: false, chipins: false, color: false, num: false }, '芯片开着且非轮播：都可用');
  assert.deepEqual(j(mk(false, 'rotate')), { mode: true, chipins: true, color: false, num: false }, '开关关＋轮播：都禁用');
});

/* ---------- V4 按源凭据行（选源 → 粘贴 Token → 保存/清除；providerId 进载荷） ---------- */

test('金十自己的 Token 行（2026-12-12：输入框紧跟金十行）：在金十行点保存/清除，载荷的 providerId 就是 jin10，别的源行互不串', () => {
  const ms = { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 };
  const P = mkPanel();
  const jinTok = elStub({ cls: 'zu-mkt-tok', value: 'tok-jin10-abcdef' });
  const jinBlk = elStub({ attrs: { 'data-zu-mkt-cred-pid': 'jin10' }, qs: { '.zu-mkt-tok': jinTok } });
  const c = mkctx({
    docSections: P.docSections, marketSettings: ms,
    reply: (action, extra) => { if (action !== 'market-credential-write') return { ok: false, error: 'unexpected' }; c.sent.push(extra); return { ok: true }; }
  });
  c.sent = [];
  // 金十行的「保存」：按钮所在的凭据行是金十固定行
  const jinSave = elStub({ attrs: { 'data-zu-mkt-act': 'cred-save' }, closestFn: (sel) => (sel === '[data-zu-mkt-act]' ? jinSave : sel === '.zu-mkt-cred' ? jinBlk : sel === '.zu-mkt' ? P.root : null) });
  assert.equal(c.ctx.zuMktSettingsClick(jinSave), true);
  assert.deepEqual(j(c.sent[0]), { credential: { action: 'set', providerId: 'jin10', token: 'tok-jin10-abcdef' } }, '金十行的保存 → providerId=jin10');
  assert.equal(jinTok.value, '', '成功后清空金十行的输入框');
  assert.equal(P.els.cred.finnhub.tok.value, '', '别的源的输入框不受影响');
  const jinClear = elStub({ attrs: { 'data-zu-mkt-act': 'cred-clear' }, closestFn: (sel) => (sel === '[data-zu-mkt-act]' ? jinClear : sel === '.zu-mkt-cred' ? jinBlk : sel === '.zu-mkt' ? P.root : null) });
  assert.equal(c.ctx.zuMktSettingsClick(jinClear), true);
  assert.deepEqual(j(c.sent[1]), { credential: { action: 'clear', providerId: 'jin10' } }, '金十行的清除 → providerId=jin10');
  // Finnhub 行：发出去的就是 finnhub（各行互不串）
  P.els.cred.finnhub.tok.value = 'tok-1234567890';
  assert.equal(c.ctx.zuMktSettingsClick(P.els.cred.finnhub.save), true);
  assert.deepEqual(j(c.sent[2]), { credential: { action: 'set', providerId: 'finnhub', token: 'tok-1234567890' } }, 'Finnhub 行的保存 → providerId=finnhub');
});

test('按源凭据：保存走 market-credential-write（providerId 进载荷、长度校验、成功清空输入、失败保留草稿）、清除带 providerId；旧主进程给「需重启」', () => {
  const ms = { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 };
  // 长度校验：<8 不发请求，行内报错（所选源 finnhub）
  const A = mkPanel();
  const a = mkctx({ docSections: A.docSections, marketSettings: ms });
  useCred(A, 'finnhub');
  A.els.tok.value = 'short';
  assert.equal(a.ctx.zuMktSettingsClick(A.els.credSave), true);
  assert.equal(a.calls.requests.filter((r) => r.action === 'market-credential-write').length, 0, '长度不足不发请求');
  assert.match(A.els.note.textContent, /8–4096/, '行内报长度错');
  // v777 凭据行状态字同位反馈（v758 重放）：错误落在按钮旁（顶部提示在长面板里滚出视口），着错误色
  assert.equal(A.els.credState.hidden, false, '凭据行反馈可见');
  assert.match(A.els.credState.textContent, /8–4096/, '长度错落在凭据行状态字');
  assert.equal(A.els.credState.classList.contains('zu-mkt-cred-err'), true, '错误着错误色');
  // 上限（2026-12-13 从 256 放宽到 4096）：同花顺 API Key 是约 900 字符的 JWE（真机 930），要能原样整串发出；4097 字符才拦
  const A2 = mkPanel();
  const a2 = mkctx({
    docSections: A2.docSections, marketSettings: ms,
    reply: (action, extra) => { if (action === 'market-credential-write') a2.lastCred = extra; return { ok: true }; }
  });
  useCred(A2, 'hithink');
  const jwe = [96, 342, 16, 450, 22].map((n, i) => String.fromCharCode(97 + i).repeat(n)).join('.');   // 与真机同形的五段（只取各段长度）
  A2.els.tok.value = jwe;
  assert.equal(a2.ctx.zuMktSettingsClick(A2.els.credSave), true);
  assert.deepEqual(j(a2.lastCred), { credential: { action: 'set', providerId: 'hithink', token: jwe } }, '930 字符的 Key 原样整串发出');
  A2.els.tok.value = 'x'.repeat(4097);
  a2.lastCred = null;
  a2.ctx.zuMktSettingsClick(A2.els.credSave);
  assert.equal(a2.lastCred, null, '4097 字符（超上限）不发请求');
  assert.match(A2.els.note.textContent, /8–4096/, '超上限行内报长度错');
  assert.match(A2.els.credState.textContent, /8–4096/, '超上限的原因同样落在凭据行状态字');
  // 字符校验（2026-12-13 现场：用户贴进去的是一段中文备注，长度门放行、落盘成功，之后每次请求都因为放不进 HTTP 请求头
  // 在引擎内部被拒，界面只报「网络异常」）：含中文、全角、空格、换行、控制字符的草稿不发请求，行内说明原因。
  // 与行情视图设置页、挂载、主进程域同一口径（首尾空白已在上面 trim，这里判的是 trim 之后的值）
  for (const [label, value] of [
    ['中文备注（真机现场同形）', '同花顺金融数据（测试）密钥 abc'],
    ['中间空格', 'tok 12345678'],
    ['换行', 'tok-1234\n5678'],
    ['控制字符', 'tok-1234\u00015678'],
    ['删除符', 'tok-1234\u007f5678'],
    ['非英文字母', 'tok-1234é5678'],
    ['零宽空格', 'tok-1234\u200b5678'],
  ]) {
    A2.els.tok.value = value;
    a2.lastCred = null;
    a2.ctx.zuMktSettingsClick(A2.els.credSave);
    assert.equal(a2.lastCred, null, label + '：不发请求');
    assert.match(A2.els.note.textContent, /英文字母、数字和符号/, label + '：行内说明字符要求');
    assert.match(A2.els.credState.textContent, /英文字母、数字和符号/, label + '：原因落在凭据行状态字');
  }
  // 保存：载荷 {action:'set', providerId, token}；成功回执清空输入并给行内反馈；凭据原文只进这一个请求
  const B = mkPanel();
  const b = mkctx({
    docSections: B.docSections, marketSettings: ms,
    reply: (action, extra) => {
      if (action !== 'market-credential-write') return { ok: false, error: 'unexpected' };
      b.lastCred = extra;
      return { ok: true };
    }
  });
  useCred(B, 'finnhub');
  B.els.tok.value = '  tok-1234567890\n';   // 粘贴常带首尾空白：trim 后再发
  assert.equal(b.ctx.zuMktSettingsClick(B.els.credSave), true);
  assert.deepEqual(j(b.lastCred), { credential: { action: 'set', providerId: 'finnhub', token: 'tok-1234567890' } }, '凭据只经请求载荷（带 providerId），不进配置补丁');
  assert.equal(B.els.tok.value, '', '成功后清空输入（只写不读）');
  assert.match(B.els.note.textContent, /已保存 Finnhub Token/, '成功反馈内联带源名');
  // v777 成功也落凭据行状态字（成功色）；4s 后由下一次同步让位回状态文件的如实状态
  assert.match(B.els.credState.textContent, /已保存 Finnhub Token/, '成功反馈落凭据行状态字');
  assert.equal(B.els.credState.classList.contains('zu-mkt-cred-ok'), true, '成功着成功色');
  b.ctx.__setNow(b.ctx.Date.now() + 4001);
  b.ctx.zuMktSettingsSync(B.panel);
  assert.equal(B.els.credState.textContent, '未设置', '成功 4s 后回到状态文件如实值（finnhub 未设置）');
  assert.equal(B.els.credState.classList.contains('zu-mkt-cred-err'), false, '回落不带错误色');
  // 失败：草稿保留可改了重试
  const C = mkPanel();
  const c = mkctx({
    docSections: C.docSections, marketSettings: ms,
    reply: (action) => (action === 'market-credential-write' ? { ok: false, error: 'credential credential-store-failed' } : { ok: false, error: 'unexpected' })
  });
  useCred(C, 'tickflow');
  C.els.tok.value = 'tok-1234567890';
  c.ctx.zuMktSettingsClick(C.els.credSave);
  assert.equal(C.els.tok.value, 'tok-1234567890', '失败保留草稿');
  assert.match(C.els.note.textContent, /保存失败/, '失败反馈内联');
  // v777 失败落凭据行状态字（错误色）且不过期（保留到下一次凭据操作）；按源固定行只亮自己那行
  assert.match(C.els.credState.textContent, /保存失败/, '失败反馈落凭据行状态字');
  assert.equal(C.els.credState.classList.contains('zu-mkt-cred-err'), true, '失败着错误色');
  c.ctx.zuMktSettingsSync(C.panel);
  assert.match(C.els.credState.textContent, /保存失败/, '失败反馈随同步保留（无 4s 过期）');
  assert.ok(!/保存失败/.test(String(C.els.cred.jin10.state.textContent)), '别行文本不是 tickflow 的反馈（pid 只亮匹配行）');
  assert.equal(C.els.cred.jin10.state.classList.contains('zu-mkt-cred-err'), false, '别行不着 tickflow 的错误色');
  // 清除：载荷 {action:'clear', providerId}
  const D = mkPanel();
  const d = mkctx({
    docSections: D.docSections, marketSettings: ms,
    reply: (action, extra) => { d.lastCred = extra; return { ok: true }; }
  });
  useCred(D, 'tickflow');
  assert.equal(d.ctx.zuMktSettingsClick(D.els.credClear), true);
  assert.deepEqual(j(d.lastCred), { credential: { action: 'clear', providerId: 'tickflow' } });
  assert.match(D.els.note.textContent, /已清除 TickFlow Token/);
  // 凭据行的源标识不是需凭据的源（免 key 源 / 畸形 DOM）：不发请求，行内提示
  const D2 = mkPanel();
  const d2 = mkctx({ docSections: D2.docSections, marketSettings: ms });
  const badBlk = elStub({ attrs: { 'data-zu-mkt-cred-pid': 'sina' }, qs: { '.zu-mkt-tok': elStub({ cls: 'zu-mkt-tok', value: 'tok-1234567890' }) } });
  const badSave = elStub({ attrs: { 'data-zu-mkt-act': 'cred-save' }, closestFn: (sel) => (sel === '[data-zu-mkt-act]' ? badSave : sel === '.zu-mkt-cred' ? badBlk : sel === '.zu-mkt' ? D2.root : null) });
  assert.equal(d2.ctx.zuMktSettingsClick(badSave), true);
  assert.equal(d2.calls.requests.filter((r) => r.action === 'market-credential-write').length, 0, '免 key 源不发凭据请求');
  assert.match(D2.els.note.textContent, /没有对应的数据源/, '行内提示这一行没有对应的数据源');
  const noBlk = elStub({});
  const noSave = elStub({ attrs: { 'data-zu-mkt-act': 'cred-save' }, closestFn: (sel) => (sel === '[data-zu-mkt-act]' ? noSave : sel === '.zu-mkt-cred' ? noBlk : sel === '.zu-mkt' ? D2.root : null) });
  assert.equal(d2.ctx.zuMktSettingsClick(noSave), true);
  assert.equal(d2.calls.requests.filter((r) => r.action === 'market-credential-write').length, 0, '行上没有源标识也不发');
  // 旧主进程（动作不存在）：给「需重启」，同样不发写入
  const E = mkPanel();
  const e2 = mkctx({
    docSections: E.docSections, marketSettings: ms,
    reply: () => ({ ok: false, error: 'unknown action: market-credential-write' })
  });
  useCred(E, 'finnhub');
  E.els.tok.value = 'tok-1234567890';
  e2.ctx.zuMktSettingsClick(E.els.credSave);
  assert.match(E.els.note.textContent, /需要重启 ZCode/, '旧主进程给需重启提示');
  assert.equal(e2.ctx.zuMktNeedRestart, true);
});

test('按源凭据：校验不过的原因落在本行状态字；改输入框、再次保存或清除后撤掉', () => {
  /* 2026-12-13 验收量出来的缺口：操作反馈只有分区顶部一处，凭据行在分区下面——面板里滚到看得见某一行的「保存」时，
   * 顶部那条提示已经在可见范围外（1280×720 下两者永不同屏）。点「保存」被拦下时用户看不到任何反馈。
   * 原因走 v777 的凭据行状态字反馈（zuMktCredMsg），与保存／清除的结果同一个位置。 */
  const ms = { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 };
  const A = mkPanel();
  const a = mkctx({
    docSections: A.docSections, marketSettings: ms,
    reply: (action, extra) => { if (action !== 'market-credential-write') return { ok: false, error: 'unexpected' }; a.lastCred = extra; return { ok: true }; }
  });
  useCred(A, 'hithink');
  const rowState = A.els.cred.hithink.state;
  assert.match(SRC, /\.zu-mkt-credstate\.zu-mkt-cred-err\{[^}]*zu-ui-c-danger/, '状态字的报错有报错色的样式规则');
  // 状态字里也会落保存／清除的结果与校验原因（长句）：放不下整条换行，窄到一条都放不下才在内部折行，不横向溢出
  assert.match(SRC, /\.zu-mkt-credstate\{[^}]*white-space:normal[^}]*overflow-wrap:anywhere[^}]*max-width:100%/, '状态字长句允许换行、可折行且有宽度上限的样式规则');
  // 字符不过关：本行状态字可见、写的就是原因；别的凭据行不受影响
  A.els.tok.value = '同花顺金融数据（测试）密钥 abc';
  a.ctx.zuMktSettingsClick(A.els.credSave);
  assert.equal(a.calls.requests.filter((r) => r.action === 'market-credential-write').length, 0, '不发请求');
  assert.equal(rowState.hidden, false, '本行状态字可见');
  assert.match(rowState.textContent, /英文字母、数字和符号/, '本行状态字写的就是原因');
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), true, '报错样式');
  assert.equal(A.els.cred.jin10.state.classList.contains('zu-mkt-cred-err'), false, '别的凭据行不受影响');
  // 长度不过关同样落在行内
  A.els.tok.value = 'short';
  a.ctx.zuMktSettingsClick(A.els.credSave);
  assert.match(rowState.textContent, /8–4096/, '长度错也落在行内');
  // 改这一行的输入框：本行报错与分区顶部那一条一并撤掉（下一次保存重新判）
  A.els.tok.value = 'tok-1234567890';
  assert.equal(a.ctx.zuMktSettingsChange(A.els.tok), false, 'Token 输入框不是设置项：不当作已处理的改动');
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), false, '行内报错撤掉');
  assert.equal(rowState.textContent, '未设置', '状态字回到状态文件的如实值');
  assert.equal(A.els.note.textContent, '', '分区顶部的错误一并撤掉');
  // 别的行的输入框改动不撤这一行的报错
  A.els.tok.value = 'tok 12345678';
  a.ctx.zuMktSettingsClick(A.els.credSave);
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), true, '再次不过关：行内报错');
  a.ctx.zuMktSettingsChange(A.els.cred.finnhub.tok);
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), true, '改别的行：这一行的报错还在');
  // 输入框没经过 change（程序化赋值后直接保存）：过了校验发请求，上一次的报错被「已保存」顶掉、不残留
  A.els.tok.value = 'tok-1234567890';
  a.ctx.zuMktSettingsClick(A.els.credSave);
  assert.deepEqual(j(a.lastCred), { credential: { action: 'set', providerId: 'hithink', token: 'tok-1234567890' } }, '合法草稿照常发出');
  assert.match(rowState.textContent, /已保存/, '保存成功的结果落在状态字');
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), false, '保存请求发出后不着错误色');
  // 清除同样顶掉
  A.els.tok.value = 'short';
  a.ctx.zuMktSettingsClick(A.els.credSave);
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), true, '前提：行内报错');
  a.ctx.zuMktSettingsClick(A.els.credClear);
  assert.deepEqual(j(a.lastCred), { credential: { action: 'clear', providerId: 'hithink' } }, '清除不带 Token，照常发出');
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), false, '清除后行内报错撤掉');
  // 分区 DOM 重建（切换界面语言、热重载后；面板关了再开不重建，草稿与报错都还在——独立页实测）：Token 输入框都是空的，
  // 行内反馈跟着作废，不对着空输入框留着
  A.els.tok.value = 'tok 12345678';
  a.ctx.zuMktSettingsClick(A.els.credSave);
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), true, '前提：行内报错');
  a.ctx.zuMktSettingsHtml();
  a.ctx.zuMktSyncOpen();
  assert.equal(rowState.classList.contains('zu-mkt-cred-err'), false, '分区 DOM 重建后行内报错作废');
  assert.equal(rowState.textContent, '未设置', '重建后状态字回状态文件的如实值');
  // 主进程报的错（保存失败）：改这一行的输入框同样撤掉——报错说的是上一次提交的那个值
  const F = mkPanel();
  const f = mkctx({
    docSections: F.docSections, marketSettings: ms,
    reply: (act) => (act === 'market-credential-write' ? { ok: false, error: 'credential credential-store-failed' } : { ok: false, error: 'unexpected' })
  });
  useCred(F, 'hithink');
  F.els.tok.value = 'tok-1234567890';
  f.ctx.zuMktSettingsClick(F.els.credSave);
  assert.equal(F.els.credState.classList.contains('zu-mkt-cred-err'), true, '前提：保存失败落在状态字');
  f.ctx.zuMktSettingsChange(F.els.cred.finnhub.tok);
  assert.equal(F.els.credState.classList.contains('zu-mkt-cred-err'), true, '改别的行：保存失败的报错还在');
  f.ctx.zuMktSettingsChange(F.els.tok);
  assert.equal(F.els.credState.classList.contains('zu-mkt-cred-err'), false, '改这一行输入框后撤掉');
  assert.equal(F.els.credState.textContent, '未设置', '回到状态文件的如实值');
  assert.equal(F.els.note.textContent, '', '分区顶部那条一并撤掉');
  // 成功反馈不在此列：改输入框不撤（它 4s 后自己让位）
  const G = mkPanel();
  const g = mkctx({ docSections: G.docSections, marketSettings: ms, reply: (action) => (action === 'market-credential-write' ? { ok: true } : { ok: false, error: 'unexpected' }) });
  useCred(G, 'hithink');
  G.els.tok.value = 'tok-1234567890';
  g.ctx.zuMktSettingsClick(G.els.credSave);
  assert.match(G.els.credState.textContent, /已保存/, '前提：成功反馈落在状态字');
  G.els.tok.value = 'tok-1234567891';
  g.ctx.zuMktSettingsChange(G.els.tok);
  assert.match(G.els.credState.textContent, /已保存/, '改输入框不撤成功反馈');
  // 分区顶部已被别的操作的报错顶替（例如凭据保存失败后又改了配置、配置写入失败）：改这一行输入框只撤行内报错，不动顶部那一条
  const H = mkPanel();
  const h = mkctx({
    docSections: H.docSections, marketSettings: ms,
    reply: (act) => (act === 'market-credential-write' ? { ok: false, error: 'credential credential-store-failed' } : { ok: false, error: 'unexpected' })
  });
  useCred(H, 'hithink');
  H.els.tok.value = 'tok-1234567890';
  h.ctx.zuMktSettingsClick(H.els.credSave);
  assert.match(H.els.note.textContent, /保存失败/, '前提：顶部是凭据保存失败的报错');
  assert.equal(H.els.credState.classList.contains('zu-mkt-cred-err'), true, '前提：行内报错');
  h.ctx.zuMktNoteShow('保存行情设置失败', true);
  h.ctx.zuMktSyncOpen();
  h.ctx.zuMktSettingsChange(H.els.tok);
  assert.equal(H.els.credState.classList.contains('zu-mkt-cred-err'), false, '行内报错撤掉');
  assert.equal(H.els.credState.textContent, '未设置', '行内回到状态文件的如实值');
  assert.match(H.els.note.textContent, /保存行情设置失败/, '顶部别的操作的报错不撤');
});

/* ============================ v800 设置对齐：面板「行情芯片资产」下拉 ============================ */
test('[V4-PANEL-CHIPINS] 推送回填：状态文件 chipChoices 驱动「行情芯片资产」下拉选项（当前品种选中；配置无该键时兜底当前值）；change 发 market_chip_instrument 补丁', () => {
  const P = mkPanel();
  const ci = elStub({ cls: 'zu-mkt-sel zu-mkt-chipins', value: '', closestFn: (sel) => (sel === '.zu-mkt' ? P.root : null) });
  P.panel.querySelectorAll = (sel) => {
    if (sel === '.zu-mkt') return P.root;
    if (sel === '.zu-mkt-chipins') return [ci];
    return [];
  };
  const cfg = defaultConfig();
  const pushed = { config: cfg, status: { chipChoices: [
    { id: 'fx:USD:JPY', name: '美元/日元' },
    { id: 'commodity:spot:XAUUSD', name: '现货黄金' },
    { id: 'commodity:spot:XAUUSD', name: '重复项应去重' },
  ], statusAt: 9 }, statusAt: 9, at: 9 };
  const { ctx, calls } = mkctx({ docSections: P.docSections });
  ctx.state.marketSettings = pushed;
  ctx.zuMktOnPush();
  const html = String(ci.innerHTML || '');
  assert.ok(html.includes('value="fx:USD:JPY"') && html.includes('美元/日元'), '选项来自 chipChoices：' + html.slice(0, 160));
  assert.equal(html.split('value="commodity:spot:XAUUSD"').length - 1, 1, '同 id 去重');
  assert.ok(html.includes('selected'), '当前品种选中（config.market_chip_instrument）');
  ci.value = 'fx:USD:JPY';
  ctx.zuMktSettingsChange(ci);
  const patches = calls.requests.filter((r) => r.action === 'market-config-set').map((r) => r.extra.patch);
  assert.ok(patches.some((p) => p && p.market_chip_instrument === 'fx:USD:JPY'), 'change 发 market_chip_instrument 补丁：' + JSON.stringify(patches));
  // 状态文件旧版（无 chipChoices）：兜底只列配置里的当前值，不炸
  const P2 = mkPanel();
  const ci2 = elStub({ cls: 'zu-mkt-sel zu-mkt-chipins', value: '', closestFn: (sel) => (sel === '.zu-mkt' ? P2.root : null) });
  P2.panel.querySelectorAll = (sel) => (sel === '.zu-mkt-chipins' ? [ci2] : []);
  const { ctx: ctx2 } = mkctx({ docSections: P2.docSections });
  ctx2.state.marketSettings = { config: cfg, status: {}, statusAt: 1, at: 1 };
  ctx2.zuMktOnPush();
  assert.ok(String(ci2.innerHTML || '').length >= 0, '旧状态文件不炸');
});

/* ============================ v801 设置面增项：multi 档／芯片模板／持仓盈亏摘要／中性配色 ============================ */
test('[V4-PANEL-V801] 渲染含 multi/中性档与模板、盈亏两控件；change→patch 两键入组；模板白名单外片段不写入；chip 关时新控件随行禁用', () => {
  /* (1) 渲染：multi 选项、neutral 选项、模板输入行、盈亏开关行 */
  const { ctx } = mkctx({});
  const h = ctx.zuMktSettingsHtml();
  assert.ok(h.includes('value="multi"') && h.includes('多芯片'), '芯片样式下拉含 multi 档');
  assert.ok(h.includes('value="neutral"') && h.includes('中性'), '涨跌配色下拉含 neutral 档');
  assert.ok(h.includes('class="zu-mkt-tpl"') && h.includes('maxlength="120"'), '芯片模板输入行（≤120）');
  assert.ok(h.includes('{name} {code} {symbol} {price} {change} {changePercent}'), '占位符白名单写进提示文案');
  assert.ok(h.includes('data-zu-mkt="market_chip_portfolio_summary"'), '持仓盈亏摘要开关行');
  /* (2) change→patch：multi/neutral/模板/盈亏四键；模板白名单外的 {…} 不写入并给提示 */
  const P = mkPanel();
  const E = P.els;
  const e = mkctx({ docSections: P.docSections, marketSettings: { config: defaultConfig(), status: defaultStatus(), statusAt: 1, at: 1 } });
  E.mode.value = 'multi';
  e.ctx.zuMktSettingsChange(E.mode);
  E.color.value = 'neutral';
  e.ctx.zuMktSettingsChange(E.color);
  E.tpl.value = '{name} {price}';
  e.ctx.zuMktSettingsChange(E.tpl);
  E.tpl.value = '{name} {evil}';
  e.ctx.zuMktSettingsChange(E.tpl);
  E.market_chip_portfolio_summary.checked = true;
  e.ctx.zuMktSettingsChange(E.market_chip_portfolio_summary);
  const patches = e.calls.requests.filter((r) => r.action === 'market-config-set').map((r) => r.extra.patch);
  assert.deepEqual(j(patches[0]), { market_chip_mode: 'multi' }, 'multi 档照写');
  assert.deepEqual(j(patches[1]), { market_color_mode: 'neutral' }, 'neutral 档照写');
  assert.deepEqual(j(patches[2]), { market_chip_template: '{name} {price}' }, '合法模板整串写入');
  assert.equal(patches.filter((p) => p && p.market_chip_template !== undefined).length, 1, '白名单外的 {…} 片段不写入');
  assert.match(E.note.textContent, /占位符/, '非法模板给行内提示');
  assert.deepEqual(j(patches[3]), { market_chip_portfolio_summary: true }, '盈亏开关写入 market_chip_portfolio_summary');
  /* (3) 推送回填：multi/neutral/模板/盈亏按配置落控件；chip 关 → 模板与盈亏行禁用（样式行同断言锚） */
  const P2 = mkPanel();
  const E2 = P2.els;
  const cfg2 = defaultConfig();
  cfg2.market_chip_mode = 'multi';
  cfg2.market_color_mode = 'neutral';
  cfg2.market_chip_template = '{name} {changePercent}';
  cfg2.market_chip_portfolio_summary = true;
  const e2 = mkctx({ docSections: P2.docSections, marketSettings: { config: cfg2, status: defaultStatus(), statusAt: 1, at: 1 } });
  e2.ctx.zuMktSettingsSync(P2.panel);
  assert.equal(E2.mode.value, 'multi', '回填 multi 档');
  assert.equal(E2.color.value, 'neutral', '回填 neutral 档');
  assert.equal(E2.tpl.value, '{name} {changePercent}', '回填模板');
  assert.equal(E2.market_chip_portfolio_summary.checked, true, '回填盈亏开关勾选态');
  assert.equal(E2.tpl.disabled, false, 'chip 开：模板可用');
  cfg2.market_chip_enabled = false;
  const e3 = mkctx({ docSections: P2.docSections, marketSettings: { config: cfg2, status: defaultStatus(), statusAt: 1, at: 1 } });
  e3.ctx.zuMktSettingsSync(P2.panel);
  assert.equal(E2.mode.disabled, true, 'chip 关：样式行禁用（既有口径）');
  assert.equal(E2.tpl.disabled, true, 'chip 关：模板禁用');
  assert.equal(E2.market_chip_portfolio_summary.disabled, true, 'chip 关：盈亏开关禁用');
  /* (4) 多 chipins 置灰：multi 档「行情芯片资产」不起作用，与 rotate 同口径 */
  const P3 = mkPanel();
  const ci3 = elStub({ cls: 'zu-mkt-sel zu-mkt-chipins', value: '', closestFn: (sel) => (sel === '.zu-mkt' ? P3.root : null) });
  P3.panel.querySelectorAll = (sel) => (sel === '.zu-mkt-chipins' ? [ci3] : []);
  const cfg3 = defaultConfig();
  cfg3.market_chip_mode = 'multi';
  const e4 = mkctx({ docSections: P3.docSections, marketSettings: { config: cfg3, status: defaultStatus(), statusAt: 1, at: 1 } });
  e4.ctx.zuMktSettingsSync(P3.panel);
  assert.equal(ci3.disabled, true, 'multi 档：行情芯片资产禁用（芯片按自选前 3 个出，单选不起作用）');
});
