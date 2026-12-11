const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { SRC_DIR, readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');
// 套餐额度消耗明细在既有分片里的接线：状态镜像、设置分区回填与写回、
// 实例桥接对象（身份闸 / 请求语义）、白名单与清理链。直接验证分片源码（不依赖生成的 overlay.js）。
const parts = fs.readdirSync(SRC_DIR).filter((name) => /^\d\d-.*\.js$/.test(name)).sort();
const source = parts.map(readOverlayPart).join('');
function extract(start, end) {
  const part = parts.find((name) => readOverlayPart(name).includes(start));
  assert.ok(part, '未找到源码分片: ' + start);
  return sliceOverlay(start, end, { file: 'src/overlay/' + part });
}
const plain = (x) => JSON.parse(JSON.stringify(x));

test('plugin state push mirrors quotaDetail; a missing or unsupported flag degrades to supported:false (U08)', () => {
  const bridgeSource = extract('  window.__zusagePluginUpdate = function (s) {', '  /* 工作区身份来自当前会话节点');
  const state = { pluginUpdate: null, rateLine: true, quotaEnabled: true, resetBadge: true, restartNotice: true, enhanceEnabled: true };
  const ctx = { state, window: {}, JSON, Object, Array, instances: [], stale: () => false, mobileRelayPending: null,
    L: (zh) => zh, scanRateLines: () => {}, scanDeterministicLines: () => {}, inactive: () => false, acknowledgeUpdateDots: () => {}, updDotOn: () => false, syncUpdateDots: () => {},
    localStorage: { getItem: () => null, setItem() {} }, LS: { updSeen: 'x' }, mobileRelayEnabled: false, mobileRelaySupported: false };
  vm.runInNewContext(bridgeSource + '\nwindow.__zusagePluginUpdate({ supported: true, quotaDetail: { v: 1, supported: true, tool: false, mcp: true, local: true, compare: true, snapshot: false, retentionDays: 30 } });', ctx);
  assert.equal(state.quotaDetail.supported, true);
  assert.equal(state.quotaDetail.tool, false);
  assert.equal(state.quotaDetail.retentionDays, 30);
  vm.runInNewContext(bridgeSource + '\nwindow.__zusagePluginUpdate({ supported: true });', ctx);   // 旧主进程：无 quotaDetail
  assert.deepEqual(plain(state.quotaDetail), { supported: false });
  vm.runInNewContext(bridgeSource + '\nwindow.__zusagePluginUpdate({ supported: true, quotaDetail: { v: 1 } });', ctx);   // 标记不完整
  assert.equal(state.quotaDetail.supported, false, "supported 不为 true 一律按旧主进程处理");
});

test('boot restores quotaDetail from the cached plugin state: after a hot reload the main process does not push again, and a byte-equal push short-circuits (U08)', () => {
  const bootExpr = /\n    quotaDetail: (\(window\.__zusagePluginState.*\}),\n/.exec(readOverlayPart('00-boot-state-i18n.js'));
  assert.ok(bootExpr, '00 分片开机初值里有 quotaDetail（与 rateLine / quotaEnabled 同一做法）');
  const cached = { supported: true, quotaDetail: { v: 1, supported: true, tool: true, mcp: true, local: true, compare: true, snapshot: false, retentionDays: 90, cacheMinutes: 10 } };
  const bootValue = (win) => plain(vm.runInNewContext('(' + bootExpr[1] + ')', { window: win }));
  assert.deepEqual(bootValue({ __zusagePluginState: cached }), cached.quotaDetail, '开机认缓存');
  assert.deepEqual(bootValue({ __zusagePluginState: { supported: true } }), { supported: false }, '缓存来自旧主进程：按不支持');
  assert.deepEqual(bootValue({ __zusagePluginState: { quotaDetail: { supported: false, tool: true, local: true } } }), { supported: false }, '缓存标记不是 supported:true：整体按不支持，不漏出半个对象');
  assert.deepEqual(bootValue({}), { supported: false }, '没有缓存：按不支持');
  // 与桥接合在一起：热重载后主进程即使再推一次逐字节相同的状态也会被短路，能力标记必须还在
  const bridgeSource = extract('  window.__zusagePluginUpdate = function (s) {', '  /* 工作区身份来自当前会话节点');
  const state = { pluginUpdate: cached, quotaDetail: bootValue({ __zusagePluginState: cached }), rateLine: true, quotaEnabled: true, resetBadge: true, restartNotice: true, enhanceEnabled: true };
  const ctx = { state, window: {}, JSON, Object, Array, instances: [], stale: () => false, mobileRelayPending: null,
    L: (zh) => zh, scanRateLines: () => {}, scanDeterministicLines: () => {}, inactive: () => false, acknowledgeUpdateDots: () => {}, updDotOn: () => false, syncUpdateDots: () => {},
    localStorage: { getItem: () => null, setItem() {} }, LS: { updSeen: 'x' }, mobileRelayEnabled: false, mobileRelaySupported: false };
  vm.runInNewContext(bridgeSource + '\nwindow.__zusagePluginUpdate(' + JSON.stringify(cached) + ');', ctx);
  assert.equal(state.quotaDetail.supported, true, '逐字节相同的推送短路后，开机恢复的能力标记仍在');
  const changed = Object.assign({}, cached, { quotaDetail: Object.assign({}, cached.quotaDetail, { local: false }) });
  vm.runInNewContext(bridgeSource + '\nwindow.__zusagePluginUpdate(' + JSON.stringify(changed) + ');', ctx);
  assert.equal(state.quotaDetail.local, false, '内容不同的推送照常覆盖');
});

function prefPanel() {
  const boxes = ['tool', 'mcp', 'local', 'compare', 'snapshot'].map((key) => ({ key, checked: false, disabled: false, getAttribute: (n) => (n === 'data-pref' ? key : null) }));
  const keep = { value: '', disabled: false };
  const range = { value: '' };
  const cache = { value: '', disabled: false };
  const status = { textContent: 'x' };
  return { boxes, keep, range, cache, status,
    panel: {
      querySelector: (sel) => (sel === '.zu-qd-retention' ? keep : sel === '.zu-qd-range' ? range : sel === '.zu-qd-cache' ? cache : sel === '.zu-qd-pref-status' ? status : null),
      querySelectorAll: (sel) => (sel === '.zu-qd-pref' ? boxes : []),
    } };
}

test('syncQuotaDetailPrefs backfills the seven controls from the main-process truth (U09)', () => {
  const src = extract('    function qdQdStatus(panel, text) {', '    function syncPanel() {');
  const run = (state, ls) => { const p = prefPanel(); vm.runInNewContext(src + '\nsyncQuotaDetailPrefs(panel);', { state, panel: p.panel, L: (zh) => zh, localStorage: { getItem: () => ls || null } }); return p; };
  const on = run({ quotaDetail: { supported: true, tool: true, mcp: false, local: true, compare: false, snapshot: true, retentionDays: 180, cacheMinutes: 30 } }, '7d');
  assert.deepEqual(on.boxes.map((b) => [b.checked, b.disabled]), [[true, false], [false, false], [true, false], [false, false], [true, false]]);
  assert.equal(on.keep.value, '180');
  assert.equal(on.keep.disabled, false);
  assert.equal(on.cache.value, '30');
  assert.equal(on.cache.disabled, false);
  assert.equal(on.range.value, '7d');
  assert.equal(on.status.textContent, '');
  const off = run({ quotaDetail: { supported: false } }, null);
  assert.ok(off.boxes.every((b) => b.checked === false && b.disabled === true), '旧主进程：全部禁用且不假装开启');
  assert.equal(off.keep.disabled, true);
  assert.equal(off.cache.disabled, true);
  assert.equal(off.cache.value, '10', '缓存时长缺省 10 分钟');
  assert.equal(off.range.value, '30d', '默认历史范围缺省 30 天');
  assert.match(off.status.textContent, /重启/);
  const bad = run({ quotaDetail: { supported: true, retentionDays: 7, cacheMinutes: 7 } }, 'nonsense');   // 非法保留期 / 缓存时长 / 范围回落
  assert.equal(bad.keep.value, '90');
  assert.equal(bad.cache.value, '10');
  assert.equal(bad.range.value, '30d');
});

test('toggle writes only the changed key through quota-detail-prefs and re-syncs on the receipt (U09)', () => {
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  const sent = []; const status = { textContent: '' };
  const state = { quotaDetail: { supported: true, tool: true, mcp: true, local: true, compare: true, snapshot: false, retentionDays: 90 } };
  const ctx = {
    state, stale: () => false, L: (zh) => zh,
    pluginRequest: (action, extra, done) => { sent.push([action, plain(extra)]); ctx.__done = done; },
    panel: { querySelector: (sel) => (sel === '.zu-qd-pref-status' ? status : null), querySelectorAll: () => [],
      addEventListener: (_, fn) => { ctx.__changeHandler = fn; } },
    syncQuotaDetailPrefs: () => { ctx.__resync = (ctx.__resync || 0) + 1; }, qdQdStatus: (p, text) => { status.textContent = text; },
    instances: [], showSettingsFeedback: () => {}, mobileMode: false, setBarTheme: () => {}, setBarJust: () => {},
    localStorage: { getItem: () => null, setItem: (k, v) => { ctx.__ls = [k, v]; } },
  };
  vm.runInNewContext(changeSource, ctx);
  const box = { checked: false, disabled: false, value: '', getAttribute: (n) => (n === 'data-pref' ? 'local' : null), classList: { contains: (name) => name === 'zu-qd-pref' }, closest: () => null };
  ctx.__changeHandler({ target: box });
  assert.deepEqual(sent, [['quota-detail-prefs', { local: false }]], '只发送被改的那一个键');
  assert.equal(box.disabled, true, '等待回执期间禁用，防重复提交');
  ctx.__done({ ok: false });
  assert.equal(box.disabled, false);
  assert.match(status.textContent, /保存失败/);
  assert.equal(ctx.__resync, 1, '失败回执后按真值回填');
  ctx.__changeHandler({ target: { checked: true, disabled: false, value: '', getAttribute: (n) => (n === 'data-pref' ? 'nope' : null), classList: { contains: (name) => name === 'zu-qd-pref' }, closest: () => null } });
  assert.equal(sent.length, 1, '未知偏好键不发请求');
  ctx.__changeHandler({ target: { checked: true, disabled: false, value: '180', getAttribute: () => null, classList: { contains: (name) => name === 'zu-qd-retention' }, closest: () => null } });
  assert.deepEqual(sent[1], ['quota-detail-prefs', { retentionDays: 180 }]);
  ctx.__changeHandler({ target: { checked: true, disabled: false, value: '7d', getAttribute: () => null, classList: { contains: (name) => name === 'zu-qd-range' }, closest: () => null } });
  assert.deepEqual(ctx.__ls, ['zusage3.qdRange', '7d'], '默认历史范围是纯渲染端偏好，不写 config.json');
  assert.equal(sent.length, 2);
  ctx.__changeHandler({ target: { checked: true, disabled: false, value: '5', getAttribute: () => null, classList: { contains: (name) => name === 'zu-qd-cache' }, closest: () => null } });
  assert.deepEqual(sent[2], ['quota-detail-prefs', { cacheMinutes: 5 }], '缓存时长经主进程写 config.json，不在渲染端自判');
  ctx.__done({ ok: true });
  ctx.__changeHandler({ target: { checked: true, disabled: false, value: 'nonsense', getAttribute: () => null, classList: { contains: (name) => name === 'zu-qd-cache' }, closest: () => null } });
  assert.deepEqual(sent[3], ['quota-detail-prefs', { cacheMinutes: 10 }], '非法选项回落 10');
  state.quotaDetail = { supported: false };   // 旧主进程：开关不可用，不发请求
  ctx.__changeHandler({ target: box });
  ctx.__changeHandler({ target: { checked: true, disabled: false, value: '30', getAttribute: () => null, classList: { contains: (name) => name === 'zu-qd-cache' }, closest: () => null } });
  assert.equal(sent.length, 4, '旧主进程下缓存时长也不发请求');
});

test('settings section markup and nav entry exist with all seven controls (U09)', () => {
  assert.match(source, /\{ id: "quotaDetail", group: "data", zh: "套餐额度详情", en: "Quota details"/);
  assert.match(source, /<section class="zu-settings-section" data-sec="quotaDetail"/);
  for (const key of ['tool', 'mcp', 'local', 'compare', 'snapshot']) assert.match(source, new RegExp('class="zu-qd-pref" data-pref="' + key + '"'));
  assert.match(source, /class="zu-qd-selcfg zu-qd-retention"/);
  assert.match(source, /class="zu-qd-selcfg zu-qd-range"/);
  assert.match(source, /class="zu-qd-selcfg zu-qd-cache"/);
  assert.match(source, /class="zu-qd-grant"/);
  /* 授权行嵌在卡片里，须自带 12px 缩进与同卡说明对齐；按钮用文字链接样式而非方框 */
  assert.match(source, /\.zu-settings \.zu-qd-grant-row\{padding:2px 12px 4px/);
  assert.match(source, /\.zu-qd-grant-row \.zu-qd-grant\{border:0;background:none/);
  for (const v of ['5', '10', '30']) assert.match(source, new RegExp('zu-qd-cache"[^]*?<option value="' + v + '">'));
});

test('settings section grant button syncs status and triggers quota-detail-grant while yielding panel visibility', () => {
  const src = extract('    function qdQdStatus(panel, text) {', '    function syncPanel() {');
  const mkBtn = () => ({ disabled: false, textContent: '' });
  const mkNote = () => ({ textContent: '' });
  const runSync = (qd) => {
    const grantBtn = mkBtn(); const grantNote = mkNote();
    const p = prefPanel();
    const origQS = p.panel.querySelector;
    p.panel.querySelector = (sel) => (sel === '.zu-qd-grant' ? grantBtn : sel === '.zu-qd-grant-note' ? grantNote : origQS(sel));
    vm.runInNewContext(src + '\nsyncQuotaDetailPrefs(panel);', { state: { quotaDetail: qd }, panel: p.panel, L: (zh) => zh, localStorage: { getItem: () => null } });
    return { grantBtn, grantNote };
  };
  const gOff = runSync({ supported: true, locate: false, grantSupported: false, sessionsGranted: null });
  assert.equal(gOff.grantBtn.disabled, true);
  const gReady = runSync({ supported: true, locate: true, grantSupported: true, sessionsGranted: false });
  assert.equal(gReady.grantBtn.disabled, false);
  const gDone = runSync({ supported: true, locate: true, grantSupported: true, sessionsGranted: true });
  assert.equal(gDone.grantBtn.disabled, true);
  assert.match(gDone.grantBtn.textContent, /已授权/);

  // 点击触发：临时隐藏面板，回执后恢复并更新状态
  const clickSrc = extract('    panel.addEventListener("click", function (e) {', '      var epCard = e.target.closest');
  const sent = [];
  const grantBtn = { disabled: false, textContent: '', closest: (sel) => (sel === '.zu-qd-grant' ? grantBtn : null) };
  const status = { textContent: '' };
  const panel = { style: { display: '' }, querySelector: (sel) => (sel === '.zu-qd-pref-status' ? status : null), addEventListener: (_, fn) => { ctx.__click = fn; } };
  const state = { quotaDetail: { supported: true, locate: true, grantSupported: true, sessionsGranted: false } };
  const ctx = {
    state, panel, stale: () => false, L: (zh) => zh, qdGrantBusy: false,
    qdQdStatus: (_p, t) => { status.textContent = t; },
    syncQuotaDetailPrefs: () => { ctx.__synced = (ctx.__synced || 0) + 1; },
    pluginRequest: (action, extra, done) => { sent.push([action, plain(extra)]); ctx.__done = done; },
  };
  vm.runInNewContext(clickSrc + '\n});', ctx);
  ctx.__click({ target: grantBtn });
  assert.deepEqual(sent, [['quota-detail-grant', {}]]);
  assert.equal(panel.style.display, 'none', '等待授权弹窗期间让位');
  ctx.__done({ ok: true, granted: true });
  assert.equal(panel.style.display, '', '回执后恢复面板');
  assert.equal(state.quotaDetail.sessionsGranted, true);
  assert.match(status.textContent, /已授予/);
});
// 真机缺陷（v514）：三个下拉曾借用系统状态格式下拉的类名 zu-syscfg-fmt，被 change 处理里按类名认领的通用分支先拦下——
// 保留天数与默认范围存不上，还会把系统状态显示格式重置成 auto。这里用标记里的真实 class 串跑真处理器，不再手写单类名桩。
test('the three quota-detail selects carry their own class, not the sysmon format class; the real change handler saves each one', () => {
  for (const cls of ['zu-qd-retention', 'zu-qd-range', 'zu-qd-cache']) {
    const m = source.match(new RegExp('<select class="([^"]*)"[^>]*>(?:(?!</select>)[^])*?(?:</select>)'));
    const tag = source.match(new RegExp('<select class="([^"]*\\b' + cls + '\\b[^"]*)"'));
    assert.ok(tag, 'markup has ' + cls);
    assert.equal(tag[1].includes('zu-syscfg-fmt'), false, cls + ' 不得借用 zu-syscfg-fmt');
    assert.equal(source.includes('zu-syscfg-fmt ' + cls), false);
  }
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  const sent = []; const ctx = { state: { quotaDetail: { supported: true }, sysmonCfg: null }, stale: () => false, L: (zh) => zh,
    pluginRequest: (action, extra) => sent.push([action, plain(extra)]), panel: { querySelector: () => null, querySelectorAll: () => [], addEventListener: (_, fn) => { ctx.__h = fn; } },
    syncQuotaDetailPrefs: () => {}, qdQdStatus: () => {}, instances: [], showSettingsFeedback: () => {}, mobileMode: false, setBarTheme: () => {}, setBarJust: () => {},
    localStorage: { getItem: () => null, setItem: (k, v) => { ctx.__ls = [k, v]; } },
    normalizeSysmonCfgRuntime: () => { throw new Error("must not touch sysmon cfg"); }, persistSysmonCfg: () => { throw new Error("must not persist sysmon cfg"); } };
  vm.runInNewContext(changeSource, ctx);
  const target = (cls, value) => { const classes = cls.split(' '); return { checked: false, disabled: false, value, getAttribute: () => null, classList: { contains: (n) => classes.includes(n) }, closest: () => null }; };
  const classOf = (cls) => source.match(new RegExp('<select class="([^"]*\\b' + cls + '\\b[^"]*)"'))[1];
  ctx.__h({ target: target(classOf('zu-qd-retention'), '30') });
  ctx.__h({ target: target(classOf('zu-qd-cache'), '30') });
  ctx.__h({ target: target(classOf('zu-qd-range'), 'today') });
  assert.deepEqual(sent, [['quota-detail-prefs', { retentionDays: 30 }], ['quota-detail-prefs', { cacheMinutes: 30 }]], '保留天数与缓存时长都发到了主进程');
  assert.deepEqual(ctx.__ls, ['zusage3.qdRange', 'today'], '默认范围写 localStorage');
});


test('instance bridge object: identity gate, prefs fallback, request promise semantics (U08/S01)', async () => {
  const ioSource = extract('    var zuQdIoObj = null;', '    function syncCompactBtn() {');
  const calls = [];
  const ctx = {
    inactive: () => false, mobileMode: false,
    zuRichIdentity: (owner) => (owner.ok ? '["sess",""]' : ''),
    api: { ok: true }, state: { quotaDetail: { supported: false } }, lastQuota: { toolDetail: { status: 'ready' } },
    pluginRequest: (action, extra, done) => { calls.push([action, extra, done]); },
    Promise, Error, String, setTimeout, clearTimeout, localStorage: { getItem: () => 'today' },
    document: { body: {}, querySelectorAll: () => [] }, MutationObserver: undefined, zuConfirm: () => {},
    instanceDisposed: false, panel: { classList: { contains: () => true } }, activeSettingsSec: () => 'quotaDetail', persist: () => {},
  };
  vm.runInNewContext(ioSource, ctx);
  const io = ctx.zuQdIo();
  assert.equal(io.canUse(), true);
  assert.deepEqual(plain(io.prefs()), { supported: false });
  assert.equal(io.quota().toolDetail.status, 'ready');
  assert.equal(io.rangeDefault(), 'today');
  ctx.mobileMode = true;
  assert.equal(io.canUse(), false, '移动端不挂入口');
  ctx.mobileMode = false; ctx.api.ok = false;
  assert.equal(io.canUse(), false, '身份未验证（远端 / 工作区身份 / 侧聊无 scope）不挂入口');
  // request：正常回包 resolve；旧主进程的 {ok:false,error} reject
  const p1 = io.request('quota-detail-caps', {});
  calls[0][2]({ ok: true, v: 1 });
  assert.deepEqual(plain(await p1), { ok: true, v: 1 });
  const p2 = io.request('quota-detail-caps', {});
  calls[1][2]({ ok: false, error: 'unknown action: quota-detail-caps' });
  await assert.rejects(p2, /unknown action/);
  const p3 = io.request('quota-detail-summary', { kind: 'mcp' });
  calls[2][2]({ ok: false, status: 'unavailable', reason: 'restart_required' });   // 结构化降级不是 reject
  assert.equal((await p3).status, 'unavailable');
});

test('dialog class is registered in every whitelist, the no-drag rule and the hot-reload cleanup chain (U02/U08)', () => {
  /* v535：统计详情弹框根 .zu-ud-dlg 与 .zu-qd-dlg 同组登记（specs/usage-detail-center.md、ui-design-system.md §3），下列各列表同步
   * v554：宠物库「添加宠物」弹窗根 .zu-pet-lib-dlg 同组登记，三处列表尾部同步 */
  /* Pet 3.0：右键菜单根 .zu-pet3-menu 与轻对话框根 .zu-pet3-dlg 同组登记，
   * 紧随 .zu-pet-lib-dlg（启动自清另含挂菜单根内的子菜单 flyout .zu-pet3-sub；聊天浮窗根 .zu-pet3-chat 与其样式表
   * style.zu-pet3-chat-style 同组登记） */
  /* v623：自动核销记录弹框根 .zu-arc-logdlg 同组登记——no-drag 走自有规则
   * （联合规则不动），其余四个列表各加一项。 */
  /* v704 P3：固定任务面板（执行追踪 .zu-trace-panel）同组登记——no-drag 亦走自有规则，
   * 四个列表在 .zu-mp-ov 之后各加一项（与 v623 同款做法）。 */
  assert.match(source, /\.zusage-panel,\.zu-more-panel,\.tip,\.zu-mp-ov,\.zu-compact-dlg,\.zu-rot-pk-dlg,\.zu-pico-ov,\.zu-qd-dlg,\.zu-ud-dlg\{-webkit-app-region:no-drag\}/);
  assert.match(source, /var OWN_LAYER_SEL = "\.zu-arc-logdlg,\.zusage-panel,#zu-ah-panel,\.zu-mp-ov,\.zu-trace-panel,\.zu-rot-pk-dlg,\.zu-compact-dlg,\.zu-pico-ov,\.zu-qd-dlg,\.zu-ud-dlg,\.zu-pet-lib-dlg,\.zu-pet3-menu,\.zu-pet3-dlg,\.zu-pet3-chat,\.zu-settings-backdrop";/);
  assert.match(source, /inModal = !!\(t && t\.closest && t\.closest\("\.zu-arc-logdlg,\.zu-rot-pk-dlg,\.zu-mp-ov,\.zu-trace-panel,\.zu-compact-dlg,\.zu-hud-lens,\.zu-qd-dlg,\.zu-ud-dlg,\.zu-pet-lib-dlg,\.zu-pet3-menu,\.zu-pet3-dlg,\.zu-pet3-chat,\.zu-pico-ov,\.zu-settings-backdrop"\)\)/);
  assert.match(source, /t\.closest\("\.zu-arc-logdlg,\.zu-rot-pk-dlg,\.zu-mp-ov,\.zu-trace-panel,\.zu-compact-dlg,\.zu-qd-dlg,\.zu-ud-dlg,\.zu-sub-pop,\.zu-more-panel,\.zu-pet-lib-dlg,\.zu-pet3-menu,\.zu-pet3-dlg,\.zu-pet3-chat,\.zu-hud-lens,\.zu-pico-ov,\.zu-settings-backdrop"\)/);
  assert.match(source, /\.zu-rot-pk-dlg,\.zu-qd-dlg,\.zu-ud-dlg,\.zu-qd-entry,\.zu-qd-entries,\.zu-arc-logdlg,#zu-qd-style,#zu-ud-style,#zu-ah-panel,\.zu-pet-lib-dlg,\.zu-pet3-menu,\.zu-pet3-sub,\.zu-pet3-dlg,\.zu-pet3-chat,style\.zu-pet3-chat-style,\.zusage-git-tip/);
  assert.match(source, /ZuQuotaDetail\.syncEntries\(anchor, zuQdIo\(\)\)/, '上下文对账点必须调用入口同步');
  assert.match(source, /ZuQuotaDetail\.release\(zuQdIoObj\)/, '实例 dispose 必须撤销弹框绑定');
  assert.equal(extract('    function zuQdCanUse() {', '    function zuQdDownload(').includes('zuRichIdentity(api)'), true, '身份闸与逐问富文本同源');
});
