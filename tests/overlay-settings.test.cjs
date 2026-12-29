const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { SRC_DIR, readOverlayPart, sliceOverlay, getNamedSlice, unwrapTokens } = require('./helpers/overlay-extract.cjs');
// 直接验证分片，避免并行开发时生成 overlay.js 覆盖其它操作；所有切片仍走公共助手。
const parts = fs.readdirSync(SRC_DIR).filter(name => /^\d\d-.*\.js$/.test(name)).sort();
const source = parts.map(readOverlayPart).join('');
function extract(start, end) {
  const part = parts.find(name => readOverlayPart(name).includes(start));
  assert.ok(part, `未找到源码分片: ${start}`);
  return sliceOverlay(start, end, { file: 'src/overlay/' + part });
}
const scrollSource = extract('    function syncSettingsScroll() {', '    var settingsOwnerId =');
const viewportSource = extract('    function clearSettingsLegacyInline() {', '    var previousPanelFocus = null;');

function scroll(height, client, top, offsetWidth = 920, initialMore = false) {
  const body = { scrollHeight: height, clientHeight: client, scrollTop: top };
  const classes = { 'zu-settings-more': initialMore };
  const panel = {
    offsetWidth,
    querySelector: selector => selector === '.zu-settings-body' ? body : null,
    classList: {
      contains: name => !!classes[name],
      toggle: (name, on) => { classes[name] = !!on; },
    },
  };
  vm.runInNewContext(scrollSource + '\nsyncSettingsScroll();', { panel });
  return { body, classes };
}

test('overflow fade cue (.zu-settings-more) activates only while real content remains below', () => {
  const r = scroll(900, 400, 0, 920, false);
  assert.equal(r.classes['zu-settings-more'], true);
});
test('bottom removes the overflow fade cue accurately', () => {
  for (const top of [500, 499, 510]) {
    const r = scroll(900, 400, top, 920, true);
    assert.equal(r.classes['zu-settings-more'], false);
  }
});
test('no overflow does not show the fade cue', () => {
  const r = scroll(400, 400, 0, 920, true);
  assert.equal(r.classes['zu-settings-more'], false);
});
test('syncSettingsScroll invokes sysmonWantRecalc even without .zu-settings-body (merged panel scroll listener)', () => {
  let recalcCalls = 0;
  const panelWithBody = {
    offsetWidth: 920,
    querySelector: (s) => (s === '.zu-settings-body' ? { scrollHeight: 800, clientHeight: 400, scrollTop: 10 } : null),
    classList: { contains: () => false, toggle: () => {} },
  };
  vm.runInNewContext(scrollSource + '\nsyncSettingsScroll();', { panel: panelWithBody, sysmonWantRecalc: () => { recalcCalls++; } });
  assert.equal(recalcCalls, 1, '有滚动容器时触发一次 sysmonWantRecalc');
  const panelEmpty = { offsetWidth: 920, querySelector: () => null, classList: { contains: () => false, toggle: () => {} } };
  vm.runInNewContext(scrollSource + '\nsyncSettingsScroll();', { panel: panelEmpty, sysmonWantRecalc: () => { recalcCalls++; } });
  assert.equal(recalcCalls, 2, '缺失 .zu-settings-body 早退前仍触发 sysmonWantRecalc（与原独立 panel scroll 监听语义一致）');
});
test('v563 removes the persistent footer scroll-text button DOM and click handler', () => {
  assert.equal(source.includes('class="zu-settings-scroll"'), false, '不再渲染常驻滚动文案按钮');
  assert.equal(source.includes('e.target.closest(".zu-settings-scroll")'), false, '不再绑定滚动按钮点击处理');
});
test('v563 viewport sync never reads bar/card rects, clears legacy inline anchors, and updates titlebar safe area only when open', () => {
  const values = { '--zu-settings-height': '400px' };
  let syncs = 0, barReads = 0, titlebar = 48;
  const panel = {
    offsetWidth: 920,
    classList: { contains: () => true },
    style: {
      height: '400px', width: '500px', left: '12px', top: '8px',
      getPropertyValue: k => values[k] || '',
      setProperty: (k, v) => { values[k] = v; },
      removeProperty: k => { delete values[k]; },
    },
  };
  const context = {
    panel,
    bar: { getBoundingClientRect: () => { barReads++; return { left: 250, top: 600, width: 800 }; } },
    zuSettingsCoord: { detectTitlebarSafe: () => titlebar },
    syncSettingsScroll: () => { syncs++; },
  };
  vm.runInNewContext(viewportSource + '\nsyncSettingsViewport();', context);
  assert.equal(barReads, 0, '绝不读取 bar 矩形');
  assert.equal(panel.style.height, '', '清除旧内联 height');
  assert.equal(panel.style.width, '', '清除旧内联 width');
  assert.equal(panel.style.left, '', '清除旧内联 left');
  assert.equal(panel.style.top, '', '清除旧内联 top');
  assert.equal(values['--zu-settings-height'], undefined, '清除旧 --zu-settings-height');
  assert.equal(values['--zu-set-titlebar'], '48px', '写入顶部标题栏安全区高度');
  assert.equal(syncs, 1);
  titlebar = 0;
  vm.runInNewContext('syncSettingsViewport();', context);
  assert.equal(values['--zu-set-titlebar'], undefined, '无标题栏或极矮视口移除内联 --zu-set-titlebar 避免压制媒体查询');
  assert.equal(syncs, 2);
  panel.classList.contains = () => false;
  vm.runInNewContext('syncSettingsViewport();', context);
  assert.equal(syncs, 2, '关闭态不执行');
});
test('buildPanel initializes and rebuilds controls without losing state or scroll position', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  let oldBody = null, syncs = 0;
  const body = { scrollTop: 0 };
  const radios = [{ value: 'zh' }, { value: 'en' }];
  const checkboxes = ['turn', 'win', 'tools', 'today', 'sub'].map(k => ({ dataset: { k } }));
  const input = { value: '' };
  const context = {
    slot: 0,
    panel: {
      innerHTML: '',
      querySelector: selector => selector === '.zu-settings-body' ? oldBody : selector === '.zu-ctxov' ? input : null,
      querySelectorAll: selector => selector === 'input[name=zu-lang]' ? radios : checkboxes,
    },
    state: { lang: 'zh', show: { turn: 0, win: 1, tools: 1, today: 0, sub: 1 }, ctxOv: '200000' },
    VERSION: 'v67', L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => { oldBody = body; }, syncSettingsScroll: () => { syncs++; },
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  assert.equal(body.scrollTop, 0);
  assert.equal(input.value, '200000');
  assert.deepEqual(radios.map(r => r.checked), [true, false]);
  assert.deepEqual(checkboxes.map(cb => cb.checked), [false, true, true, false, true]);
  assert.match(context.panel.innerHTML, /状态条设置选项/);
  body.scrollTop = 250;
  context.state.lang = 'en';
  vm.runInNewContext('buildPanel();', context);
  assert.equal(body.scrollTop, 250);
  assert.equal(input.value, '200000');
  assert.deepEqual(radios.map(r => r.checked), [false, true]);
  assert.deepEqual(checkboxes.map(cb => cb.checked), [false, true, true, false, true]);
  assert.match(context.panel.innerHTML, /Status bar settings options/);
  assert.equal(syncs, 2);
});
test('v494: ⚙ settings panel renders no extension quick buttons in either language', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  for (const lang of ['zh', 'en']) {
    const body = { scrollTop: 0 }, input = { value: '' };
    const radios = [{ value: 'zh' }, { value: 'en' }];
    const checkboxes = ['turn', 'win', 'tools', 'today', 'sub'].map(k => ({ dataset: { k } }));
    const context = {
      slot: 0,
      panel: {
        innerHTML: '',
        querySelector: selector => selector === '.zu-settings-body' ? body : selector === '.zu-ctxov' ? input : null,
        querySelectorAll: selector => selector === 'input[name=zu-lang]' ? radios : checkboxes,
      },
      state: { lang, show: { turn: 0, win: 1, tools: 1, today: 0, sub: 1 }, ctxOv: '200000' },
      VERSION: 'v67', L: (zh, en) => lang === 'en' ? en : zh,
      syncUpdate: () => {}, syncSettingsScroll: () => {},
    };
    vm.runInNewContext(buildSource + '\nbuildPanel();', context);
    const html = context.panel.innerHTML;
    assert.doesNotMatch(html, /zu-ext-quick|zu-ext-qbtn|当前会话明细|全部会话洞察|Current Session|All Sessions/,
      `设置面板不放扩展入口按钮（${lang}）`);
    assert.match(html, /class="zu-settings-body"[^>]*><section class="zu-settings-section" data-sec="display"/,
      `正文首节仍是「状态条显示」（${lang}）`);
  }
});

test('context-window changes persist through the actual delegated handler', () => {
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let handler, saved = 0, renders = 0;
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    state: { ctxOv: '', show: {} },
    persist: () => { saved++; }, renderAll: () => { renders++; },
  };
  vm.runInNewContext(changeSource, context);
  handler({ target: { type: 'text', value: ' 200000 ', classList: { contains: name => name === 'zu-ctxov' } } });
  assert.equal(context.state.ctxOv, '200000');
  assert.equal(saved, 1);
  assert.equal(renders, 1);
  handler({ target: { type: 'text', value: '', classList: { contains: name => name === 'zu-ctxov' } } });
  assert.equal(context.state.ctxOv, '');
  assert.equal(saved, 2);
});

test('settings title uses the same current plugin version as the update section', () => {
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const version = {}, status = {};
  const controls = {};
  const relaunch = { disabled: false, classList: { toggle: () => {} } };
  const context = {
    state: { pluginUpdate: { supported: true, auto: true, phase: 'available', currentVersion: '1.2.3', latestVersion: '1.4.0' }, rateLine: true },
    panel: { querySelector: selector => selector === '.zu-settings-version' ? version : selector === '.zu-update-status' ? status : selector === '[data-update=relaunch]' ? relaunch : (controls[selector] ||= { style: {} }) },
    gear: { querySelector: () => null },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null, setItem: () => {} },
    L: (zh, en) => zh,
  };
  vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
  assert.equal(version.textContent, '1.2.3');
  assert.equal(version.hidden, false);
  assert.match(status.textContent, /当前版本：1\.2\.3/);
  context.state.pluginUpdate.currentVersion = '1.4.1';
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(version.textContent, '1.4.1');
  assert.match(status.textContent, /当前版本：1\.4\.1/);
  context.state.pluginUpdate = null;
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(version.textContent, '');
  assert.equal(version.hidden, true);
  assert.doesNotMatch(status.textContent, /当前版本：/);
});

test('persisted lastError shows outside the error phase and hides during it (issue #247)', () => {
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const status = {};
  const controls = {};
  const relaunch = { disabled: false, classList: { toggle: () => {} } };
  const context = {
    state: { pluginUpdate: { supported: true, auto: true, phase: 'available', currentVersion: '1.2.3', latestVersion: '1.4.0',
      lastError: { message: '市场清单刷新连续 3 次失败: x', at: 1762348800000 } }, rateLine: true },
    panel: { querySelector: selector => selector === '.zu-update-status' ? status : selector === '[data-update=relaunch]' ? relaunch : (controls[selector] ||= { style: {}, hidden: true }) },
    gear: { querySelector: () => null },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null, setItem: () => {} },
    L: (zh, en) => zh,
  };
  vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
  assert.match(status.textContent, /上次更新失败：市场清单刷新连续 3 次失败: x（/);   // 消息 + 时间括注
  context.state.pluginUpdate.phase = 'error';
  context.state.pluginUpdate.error = '当次错误';
  vm.runInNewContext('syncUpdate();', context);
  assert.match(status.textContent, /更新失败：当次错误/);   // error 相位展示当次原因
  assert.doesNotMatch(status.textContent, /上次更新失败：/);   // 历史行不重复
  context.state.pluginUpdate = { supported: true, phase: 'current', currentVersion: '1.2.3' };
  vm.runInNewContext('syncUpdate();', context);
  assert.doesNotMatch(status.textContent, /上次更新失败：/);   // 无 lastError 不显示
});

function closedUpdatesContext(platformSupported) {
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const status = { textContent: 'untouched' }, controls = {}, relaunch = { disabled: false, hidden: false, classList: { toggle: () => {} } };
  const autoUpd = { checked: true, disabled: false }, restartNotice = { checked: true, disabled: false };
  const check = { disabled: false }, update = { disabled: false }, banner = { hidden: false };
  const rateLine = {}, quotaEnable = {}, rstEnable = {}, mobileBox = {};
  const qdBox = { checked: false, disabled: true, getAttribute: k => k === 'data-pref' ? 'tool' : '' };
  const context = {
    state: { pluginUpdate: { supported: true, auto: true, phase: 'current', relaunchSupported: true }, rateLine: false,
      quotaEnabled: true, resetBadge: false, restartNotice: true, mobileRelayEnabled: true, mobileRelaySupported: true, mobileRelayPending: null,
      quotaDetail: { supported: true, tool: true } },
    supportsFeature: () => platformSupported,
    zuFeatureEnabled: id => id !== 'pluginUpdates',   // 只关更新；其余功能本端都支持
    panel: { querySelector: selector => {
      if (selector === '.zu-update-status') return status;
      if (selector === '[data-update=relaunch]') return relaunch;
      if (selector === '.zu-auto-update') return autoUpd;
      if (selector === '.zu-restart-notice') return restartNotice;
      if (selector === '[data-update=check]') return check;
      if (selector === '[data-update=update]') return update;
      if (selector === '.zu-upd-banner') return banner;
      if (selector === '.zu-rate-line') return rateLine;
      if (selector === '.zu-quota-enable') return quotaEnable;
      if (selector === '.zu-rst-enable') return rstEnable;
      if (selector === '.zu-mobile-relay') return mobileBox;
      return (controls[selector] ||= { textContent: '', hidden: true, disabled: false, style: {}, classList: { toggle: () => {} } });
    }, querySelectorAll: selector => selector === '[data-update=relaunch]' ? [relaunch]
      : selector === '.zu-qd-pref' ? [qdBox] : [] },
    gear: { querySelector: () => null },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null, setItem: () => {} },
    L: (zh, en) => zh,
  };
  vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
  return { context, status, relaunch, autoUpd, restartNotice, check, update, banner, rateLine, quotaEnable, rstEnable, mobileBox, qdBox };
}

test('closing only the plugin-updates feature keeps the unrelated setting rows in sync (no early return)', () => {
  /* v544/v545 审查修复：syncUpdate 同时承担额度/推送/回答统计/上下文洞察/阈值/多源列表等八块回填。
   * 曾在函数开头 `if (!updatesEnabled) return`，只关 pluginUpdates 就让这些控件全部停止跟随真值。 */
  const r = closedUpdatesContext(true);
  /* 更新区块整体关门：状态行不写、进度条清空、不抛 TypeError（下方不再解引用 u.phase） */
  assert.equal(r.status.textContent, 'untouched', 'the update status line is not written while the feature is closed');
  assert.equal(r.relaunch.disabled, true, 'the relaunch button stays disabled while updates are closed');
  assert.equal(r.check.disabled, true); assert.equal(r.update.disabled, true);
  /* 其余八块同步照常执行——这才是本用例要锁住的行为（含从更新分支移出的推送开关与额度消耗明细） */
  assert.equal(r.qdBox.checked, true, 'quota-detail prefs stay in sync while updates are closed');
  assert.equal(r.qdBox.disabled, false);
  assert.equal(r.rateLine.checked, false, 'reply stats checkbox follows the real value');
  assert.equal(r.quotaEnable.checked, true, 'quota checkbox follows the real value');
  assert.equal(r.rstEnable.checked, false, 'reset badge checkbox follows the real value');
  assert.equal(r.mobileBox.checked, true, 'the relay switch keeps following the real value while updates are closed');
  assert.equal(r.mobileBox.disabled, false);
});

test('a platform that does not support plugin updates greys the update switches; a restored platform leaves them clickable', () => {
  /* v545：平台不支持 → 主开关置灰；平台已恢复支持但专属键未清 → 主开关渲染关闭态且可点（用户点开即解锁）。 */
  const off = closedUpdatesContext(false);
  assert.equal(off.autoUpd.disabled, true, 'unsupported platform greys the auto-update switch');
  assert.equal(off.autoUpd.checked, false);
  assert.equal(off.restartNotice.disabled, true, 'unsupported platform greys the restart-notice switch');
  const restored = closedUpdatesContext(true);
  assert.equal(restored.autoUpd.disabled, false, 'restored platform keeps the auto-update switch clickable');
  assert.equal(restored.autoUpd.checked, false, 'the read-back closed state renders unchecked');
  assert.equal(restored.restartNotice.disabled, false, 'restored platform keeps the restart-notice switch clickable');
});

test('re-enabling plugin updates after a closed spell restores the restart-notice switch (no stuck disabled state)', () => {
  /* v545：关闭分支把 .zu-restart-notice 置 disabled 后，启用分支必须对称写回 disabled=false。 */
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const restartNotice = { checked: true, disabled: true }, autoUpd = { checked: false, disabled: true };
  const context = {
    state: { pluginUpdate: { supported: true, auto: true, phase: 'current', relaunchSupported: true }, rateLine: false, restartNotice: true },
    supportsFeature: () => true, zuFeatureEnabled: () => true,
    panel: { querySelector: selector => {
      if (selector === '.zu-restart-notice') return restartNotice;
      if (selector === '.zu-auto-update') return autoUpd;
      return (context.__controls ||= {})[selector] ||= { textContent: '', hidden: true, disabled: false, style: {}, classList: { toggle: () => {} } };
    }, querySelectorAll: () => [] },
    gear: { querySelector: () => null }, LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null, setItem: () => {} }, L: (zh, en) => zh,
  };
  vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
  assert.equal(restartNotice.disabled, false, 'the enabled branch writes disabled=false back');
  assert.equal(restartNotice.checked, true, 'the real value is shown');
  assert.equal(autoUpd.disabled, false);
});

test('all six marker-based primary switches clear their hidden marker and enqueue requests when enabled on a restored platform', () => {
  /* v545 审查修复：通过真实 00（归一化/清标记/pluginRequest）+ 09（change 委托）验证全部 6 项
   * 专属键开关在恢复支持后都能点击打开、先清专属键再成功发请求，且重新归一化不会再打回关闭态。 */
  const bootSource = extract('  var disposed = false, coordinatorTimer = 0, bootTimer = 0;', '  /* v268：粘性升级 window 级跨代际') +
    '\nvar instances = [];\n' + sliceOverlay('  var pluginRequestSeq = 0', '\n  };\n', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true });
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  const cases = [
    { id: 'planQuota', cls: 'zu-quota-enable', action: 'quota', section: 'quota' },
    { id: 'pluginUpdates', cls: 'zu-auto-update', action: 'auto', section: 'update' },
    { id: 'pluginUpdates', cls: 'zu-restart-notice', action: 'restart-notice', section: 'update' },
    { id: 'promptEnhance', cls: 'zu-enhance-toggle', action: 'enhance', section: 'enhance-provider' },
    { id: 'autoCompactThreshold', cls: 'zu-ac-enable', action: 'autocompact-patch', section: 'general' },
    { id: 'manageRelayPush', cls: 'zu-mobile-relay', action: 'mobile-relay', section: 'mobile' },
    { id: 'turnStatsLine', cls: 'zu-rate-line', action: 'rate-line', section: 'stats' },
  ];
  for (const c of cases) {
    const store = new Map([['zusage3.featureEnabled.' + c.id, '0']]);
    let changeHandler = null;
    const context = {
      window: { __zusageMobileMode: true, __zusagePluginState: { mobileRelaySupported: true, mobileRelayEnabled: false }, __zusagePluginRequests: [] },
      document: { currentScript: { __zusagePlatformApi: { apiVersion: 1, functions: {
        supportsFeature: id => id === 'mobileScriptLink' || id === c.id,
        prepareFrame: d => d, selectView: () => null, publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {},
      } } } },
      MY_GEN: 1, FATAL: {},
      localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
      stale: () => false, inactive: () => false,
      panel: { addEventListener: (_, fn) => { changeHandler = fn; }, querySelector: () => null, querySelectorAll: () => [] },
      syncUpdate() {}, syncPanel() {}, syncEnhanceControls() {}, syncAutoCompactInputs() {},
      showSettingsFeedback() {}, renderAll() {}, scanRateLines() {}, scanDeterministicLines() {},
      setTimeout: () => 1, clearTimeout() {},
    };
    vm.createContext(context);
    vm.runInContext(bootSource + '\n' + changeSource, context);
    context.state.mobileRelaySupported = true;
    context.state.enginePatch = { enabled: false, state: 'off' };
    assert.equal(context.zuFeatureEnabled(c.id), false, c.id + ': starts locked from stored off marker');
    const target = {
      type: 'checkbox', checked: true, dataset: {},
      classList: { contains: name => name === c.cls },
      closest: sel => sel === '[data-sec="' + c.section + '"]' ? {} : null,
    };
    changeHandler({ target });
    assert.equal(store.has('zusage3.featureEnabled.' + c.id), false, c.id + ': checking the primary switch clears the hidden marker');
    assert.equal(context.zuFeatureEnabled(c.id), true, c.id + ': feature gate opens immediately');
    assert.equal(context.window.__zusagePluginRequests.some(r => r.action === c.action), true, c.id + ': main-process request "' + c.action + '" is enqueued');
    /* 模拟刷新重读：不再把开关打回关闭态 */
    context.zuNormalizeHiddenFeatures(false);
    assert.equal(context.zuFeatureEnabled(c.id), true, c.id + ': stays unlocked across reload normalization');
  }
});

test('unlocking pluginUpdates via auto-update does not snap back on a stripped frame and restart-notice refreshes once supported', () => {
  /* v545 审查修复（MAJOR-1）：解锁 .zu-auto-update 时 state.pluginUpdate 仍是剥离后的残帧（无 supported），
   * 不得同步调 syncUpdate() 把刚勾选的复选框打回 unchecked+disabled；等完整广播到位再刷新。
   * .zu-restart-notice 解锁回执 ok 时若完整帧已在位则立即刷新更新区。 */
  const bootSource = extract('  var disposed = false, coordinatorTimer = 0, bootTimer = 0;', '  /* v268：粘性升级 window 级跨代际') +
    '\nvar instances = [];\n' + sliceOverlay('  var pluginRequestSeq = 0', '\n  };\n', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true });
  const bridgeSource = extract('  window.__zusagePluginUpdate = function (s) {', '  /* 工作区身份来自当前会话节点');
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  function setup() {
    const store = new Map([['zusage3.featureEnabled.pluginUpdates', '0']]);
    const autoUpd = { checked: false, disabled: false }, rn = { checked: false, disabled: false };
    const check = { disabled: true }, update = { disabled: true };
    const controls = {};
    let changeHandler = null;
    const context = {
      window: { __zusageMobileMode: true, __zusagePluginState: { supported: true, auto: true, phase: 'current', relaunchSupported: true }, __zusagePluginRequests: [] },
      document: { currentScript: { __zusagePlatformApi: { apiVersion: 1, functions: {
        supportsFeature: id => id === 'mobileScriptLink' || id === 'pluginUpdates',
        prepareFrame: d => d, selectView: () => null, publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {},
      } } } },
      MY_GEN: 1, FATAL: {},
      localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
      stale: () => false, inactive: () => false,
      panel: {
        addEventListener: (ev, fn) => { if (ev === 'change') changeHandler = fn; },
        querySelector: sel => sel === '.zu-auto-update' ? autoUpd : sel === '.zu-restart-notice' ? rn
          : sel === '[data-update=check]' ? check : sel === '[data-update=update]' ? update
          : (controls[sel] ||= { textContent: '', hidden: true, disabled: false, style: {}, classList: { toggle: () => {} } }),
        querySelectorAll: () => [],
      },
      gear: { querySelector: () => null }, L: zh => zh,
      scanRateLines() {}, syncPanel() {}, syncQuotaDetailPrefs() {}, renderAll() {},
      setTimeout: () => 1, clearTimeout() {},
    };
    vm.createContext(context);
    vm.runInContext(bootSource + '\n' + bridgeSource + '\n' + syncSource + '\n' + changeSource, context);
    context.instances.push({ syncUpdate: context.syncUpdate });
    context.syncUpdate();
    return { context, store, autoUpd, rn, check, changeHandler };
  }
  const a = setup();
  assert.equal(a.autoUpd.disabled, false, 'restored auto-update switch starts clickable');
  a.autoUpd.checked = true;
  a.changeHandler({ target: Object.assign(a.autoUpd, { classList: { contains: n => n === 'zu-auto-update' }, closest: () => null }) });
  assert.equal(a.store.has('zusage3.featureEnabled.pluginUpdates'), false, 'hidden marker is cleared');
  assert.equal(a.autoUpd.checked, true, 'auto-update checkbox does not snap back to unchecked before broadcast');
  assert.equal(a.autoUpd.disabled, false, 'auto-update checkbox does not disable itself on stripped frame');
  assert.equal(a.context.window.__zusagePluginRequests.some(r => r.action === 'auto' && r.enabled === true), true);
  a.context.window.__zusagePluginUpdate({ supported: true, auto: true, phase: 'current', relaunchSupported: true });
  assert.equal(a.autoUpd.checked, true);
  assert.equal(a.autoUpd.disabled, false);
  assert.equal(a.check.disabled, false, 'update controls unlock once full broadcast arrives');

  const b = setup();
  b.rn.checked = true;
  b.changeHandler({ target: Object.assign(b.rn, { classList: { contains: n => n === 'zu-restart-notice' }, closest: () => null }) });
  assert.equal(b.store.has('zusage3.featureEnabled.pluginUpdates'), false);
  const req = b.context.window.__zusagePluginRequests.find(r => r.action === 'restart-notice');
  assert.ok(req && req.requestId, 'restart-notice request is enqueued with requestId');
  b.context.state.pluginUpdate = { supported: true, auto: true, phase: 'current', relaunchSupported: true };
  b.context.window.__zusagePluginResult({ id: req.requestId, ok: true });
  assert.equal(b.autoUpd.checked, true, 'restart-notice unlock ack refreshes the update section when full state is present');
  assert.equal(b.check.disabled, false);
});

test('promptEnhance keeps secondary controls disabled and blocks draft input while locked, then unlocks cleanly even with mobileMode', () => {
  /* v545 审查修复（MAJOR-2）：待解锁态仅主开关 .zu-enhance-toggle 可点；.zu-suggest-enable 与 .zu-ec-toggle 禁用，
   * input 委托拦截表单草稿，suggest change 被拒；勾选主开关解锁后即解除限制（不再硬编码 mobileMode）。 */
  const bootSource = extract('  var disposed = false, coordinatorTimer = 0, bootTimer = 0;', '  /* v268：粘性升级 window 级跨代际') +
    '\nvar instances = [];\n' + sliceOverlay('  var pluginRequestSeq = 0', '\n  };\n', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true });
  const enhanceSource = extract('    function canStartEnhanceTest() {', '    function syncUpdate() {');
  const listenersSource = extract('    panel.addEventListener("input",', '    listenGlobal(document, "mousedown",');
  const store = new Map([['zusage3.featureEnabled.promptEnhance', '0']]);
  const mainToggle = { checked: true, disabled: true };
  const suggestToggle = { checked: true, disabled: false };
  const ecToggle = { checked: true, disabled: false };
  const runBtn = { disabled: false };
  const handlers = {};
  const epTest = { draft: 'orig', id: '', result: null, status: '' };
  const context = {
    window: { __zusageMobileMode: true, __zusagePluginState: { enhanceEnabled: true, suggestEnabled: true, enhanceContext: { capability: 1, readable: true, enabled: true } }, __zusagePluginRequests: [] },
    document: { currentScript: { __zusagePlatformApi: { apiVersion: 1, functions: {
      supportsFeature: id => id === 'mobileScriptLink' || id === 'promptEnhance',
      prepareFrame: d => d, selectView: () => null, publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {},
    } } } },
    MY_GEN: 1, FATAL: {}, epTest,
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    stale: () => false, inactive: () => false, L: zh => zh,
    panel: {
      addEventListener: (ev, fn) => { handlers[ev] = fn; },
      querySelector: sel => sel === '.zu-enhance-toggle' ? mainToggle : sel === '.zu-suggest-enable' ? suggestToggle
        : sel === '.zu-ec-toggle' ? ecToggle : sel === '.zu-ep-test-run' ? runBtn : null,
      querySelectorAll: () => [],
    },
    showSettingsFeedback() {}, syncUpdate() {}, setTimeout: () => 1, clearTimeout() {},
  };
  vm.createContext(context);
  vm.runInContext(bootSource + '\n' + enhanceSource + '\n' + listenersSource, context);
  assert.equal(context.window.__zusagePluginState.enhanceContext, undefined, 'enhanceContext is stripped while locked');
  context.syncEnhanceControls();
  assert.equal(mainToggle.checked, false);
  assert.equal(mainToggle.disabled, false, 'primary enhance toggle stays clickable to unlock');
  assert.equal(suggestToggle.checked, false);
  assert.equal(suggestToggle.disabled, true, 'secondary suggest toggle stays disabled while locked');
  assert.equal(ecToggle.disabled, true, 'context toggle stays disabled while locked');
  assert.equal(runBtn.disabled, true);
  /* 待解锁态 input 与 suggest change 均被拦截 */
  handlers.input({ target: { value: 'mutated', classList: { contains: n => n === 'zu-ep-test-draft' }, closest: sel => sel === '[data-sec="enhance-provider"]' ? {} : null } });
  assert.equal(epTest.draft, 'orig', 'draft input is blocked while promptEnhance is locked');
  handlers.change({ target: { checked: true, classList: { contains: n => n === 'zu-suggest-enable' }, closest: sel => sel === '[data-sec="enhance-provider"]' ? {} : null } });
  assert.equal(context.window.__zusagePluginRequests.length, 0, 'suggest toggle cannot enqueue while locked');
  /* 勾选主开关解锁：清标记并允许后续建议开关与草稿输入，即使 mobileMode 为 true */
  handlers.change({ target: { checked: true, classList: { contains: n => n === 'zu-enhance-toggle' }, closest: sel => sel === '[data-sec="enhance-provider"]' ? {} : null } });
  assert.equal(store.has('zusage3.featureEnabled.promptEnhance'), false);
  assert.equal(context.window.__zusagePluginRequests.some(r => r.action === 'enhance'), true);
  context.state.enhancePending = null;
  context.syncEnhanceControls();
  assert.equal(suggestToggle.disabled, false, 'unlocked suggest toggle is enabled without mobileMode hardcoding');
  handlers.input({ target: { value: 'after-unlock', classList: { contains: n => n === 'zu-ep-test-draft' }, closest: sel => sel === '[data-sec="enhance-provider"]' ? {} : null } });
  assert.equal(epTest.draft, 'after-unlock', 'draft input works after unlock');
});

test('suggest toggle: the consent hop gets its own 20s budget — a slow first write must not collapse the second one', () => {
  /* 每日巡检 WDA-200（PR #892）：打开「建议下一条提示词」＝先写 suggest、成功后再写 suggest-context-consent，
   * 是两次主进程配置写入（各至多 15s）。原先两跳共用首跳发起时的 20s 定时器：首跳慢（12–15s）时第二跳
   * 只剩几秒预算，先被判「保存失败」，随后授权写成功、广播又把开关翻成磁盘真值——失败提示与最终显示自相矛盾。 */
  const bootSource = extract('  var disposed = false, coordinatorTimer = 0, bootTimer = 0;', '  /* v268：粘性升级 window 级跨代际') +
    '\nvar instances = [];\n' + sliceOverlay('  var pluginRequestSeq = 0', '\n  };\n', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true });
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  /* suggestConsentNow 定义在实例闭包里、位于 bootSource 切片起点之前：单独取出来，否则第二跳的回调抛
     ReferenceError 被 __zusagePluginResult 吞进 FATAL.pluginResultErr，用例会在错的地方红 */
  const consentSource = sliceOverlay('    function suggestConsentNow() {', '\n', { file: 'src/overlay/09-instance-settings-and-notes.js', includeEnd: true });
  let now = 0, seq = 0;
  const timers = new Map();
  const advance = (ms) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      timers.delete(due[0]);
      due[1].fn();
    }
    now = target;
  };
  const feedback = [];
  let changeHandler = null;
  const context = {
    window: { __zusageMobileMode: false, __zusagePluginState: { enhanceEnabled: true, suggestEnabled: false, suggestContext: { autoConsent: false } }, __zusagePluginRequests: [] },
    document: { currentScript: { __zusagePlatformApi: { apiVersion: 1, functions: {
      supportsFeature: id => id === 'promptEnhance', prepareFrame: d => d, selectView: () => null, publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {},
    } } } },
    MY_GEN: 1, FATAL: {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    stale: () => false, inactive: () => false, L: zh => zh,
    panel: { addEventListener: (ev, fn) => { if (ev === 'change') changeHandler = fn; }, querySelector: () => null, querySelectorAll: () => [] },
    gear: { querySelector: () => null }, syncEnhanceControls() {}, syncUpdate() {}, renderAll() {},
    showSettingsFeedback: (bad, busy) => feedback.push([now, bad, busy]),
    setTimeout: (fn, ms) => { const handle = { id: ++seq, unrefCalls: 0, unref() { this.unrefCalls++; } }; timers.set(handle.id, { handle, fn, at: now + ms }); return handle; },
    clearTimeout: id => { if (id && id.id) timers.delete(id.id); else timers.delete(id); },
  };
  vm.createContext(context);
  vm.runInContext(bootSource + '\n' + consentSource + '\n' + changeSource, context);
  context.instances.push({ syncUpdate: context.syncUpdate });
  const target = { type: 'checkbox', checked: true, dataset: {}, classList: { contains: name => name === 'zu-suggest-enable' }, closest: sel => sel === '[data-sec="enhance-provider"]' ? {} : null };
  const actions = () => context.window.__zusagePluginRequests.map(r => r.action);
  changeHandler({ target });
  assert.deepEqual(actions(), ['suggest'], 'first hop: write suggest');
  advance(15000);   /* 首跳用满了单次写入的 15s 上限 */
  assert.equal(context.state.suggestPending && context.state.suggestPending.id, context.window.__zusagePluginRequests[0].requestId, 'first hop still pending at its own ceiling');
  context.window.__zusagePluginResult({ id: context.window.__zusagePluginRequests[0].requestId, ok: true });
  assert.deepEqual(actions(), ['suggest', 'suggest-context-consent'], 'second hop: write the consent');
  assert.equal(timers.size, 1, 'only the second hop’s timer is live (the first hop’s was cleared)');
  assert.equal([...timers.values()][0].at, 15000 + 20000, 'the second hop’s budget starts when it is sent');
  assert.equal([...timers.values()][0].handle.unrefCalls, 1, 'the fallback timer is unref-ed (docs/rules/tests.md §6)');
  advance(19000);   /* t = 34s：共用首跳定时器的旧实现在 t = 20s 就已塌缩 */
  assert.ok(context.state.suggestPending, 'the consent hop is still pending 19s into its own 20s budget');
  assert.equal(feedback.at(-1)[1], false, 'no failure feedback while the second hop is still within budget');
  context.window.__zusagePluginResult({ id: context.window.__zusagePluginRequests[1].requestId, ok: true, suggestContext: { autoConsent: true } });
  assert.equal(context.state.suggestPending, null, 'consent ack settles the save');
  assert.equal(context.state.suggestEnabled, true);
  assert.deepEqual(feedback.at(-1), [34000, false, false], 'settles as success');
  assert.equal(timers.size, 0, 'no timer left behind');
  /* 对照：第二跳真的没有回包时，它自己的 20s 预算到期即收口（不无限等） */
  target.checked = false;
  changeHandler({ target });
  context.window.__zusagePluginResult({ id: context.window.__zusagePluginRequests[2].requestId, ok: true });
  assert.equal(actions().at(-1), 'suggest-context-consent');
  advance(19999);
  assert.ok(context.state.suggestPending, 'still pending one tick before its own budget ends');
  advance(1);
  assert.equal(context.state.suggestPending, null, 'collapses when its own 20s budget is exhausted');
  assert.deepEqual(feedback.at(-1).slice(1), [true, false], 'and reports failure');
  assert.equal(timers.size, 0);
});

test('panel click delegate blocks locked update and enhance actions even when nested inside a label', () => {
  /* v545 审查修复（MAJOR-3 / M9）：真实 panel click 委托在未解锁态拦住整个 update/enhance-provider 分区，
   * 不放宽 ",label" 例外，防止包在 label 内的按钮触发 epTestStart/update 请求。 */
  const clickSource = extract('    panel.addEventListener("click",', '    gear.addEventListener("click",');
  let clickHandler = null, testStarts = 0;
  const requests = [];
  let enabledSet = new Set();
  const context = {
    supportsFeature: () => true,
    zuFeatureEnabled: id => enabledSet.has(id),
    epTestStart: () => { testStarts++; },
    pluginRequest: (a) => { requests.push(a); return 'req'; },
    panel: { addEventListener: (ev, fn) => { if (ev === 'click') clickHandler = fn; }, querySelector: () => null, querySelectorAll: () => [] },
    L: zh => zh, state: {}, stale: () => false,
  };
  vm.runInNewContext(clickSource, context);
  const labelWrappedTestBtn = {
    classList: { contains: n => n === 'zu-ep-test-run' },
    closest: sel => {
      if (sel === '[data-sec="enhance-provider"]' || sel === 'label' || sel === '.zu-ep-test-run,.zu-ep-test-cancel') return labelWrappedTestBtn;
      if (sel.includes('label')) return labelWrappedTestBtn;
      return null;
    },
  };
  const labelWrappedUpdateBtn = {
    dataset: { update: 'check' },
    closest: sel => (sel === '[data-update]' || sel === '.zu-settings-section[data-sec="update"]' || sel.includes('label')) ? labelWrappedUpdateBtn : null,
  };
  clickHandler({ target: labelWrappedTestBtn });
  clickHandler({ target: labelWrappedUpdateBtn });
  assert.equal(testStarts, 0, 'locked enhance test button inside label is blocked');
  assert.equal(requests.length, 0, 'locked update action inside label is blocked');
  enabledSet = new Set(['promptEnhance', 'pluginUpdates']);
  clickHandler({ target: labelWrappedTestBtn });
  assert.equal(testStarts, 1, 'unlocked enhance test button runs');
});

test('systemStatus feature gate blocks non-mobile resmon/sysmon actions and account-hub hides on mobile', () => {
  /* v545 审查修复（M7 / M10 / MINOR-5）：非移动平台但 supportsFeature("systemStatus")=false 时，
   * 05-resmon-settings、05-resmon-zz-boot、05-resmon-tooltip 均不发主进程请求；
   * 09-account-hub-settings 在 mobileMode 下直接返回空串。 */
  const setBlockedSrc = sliceOverlay('function zuRcSetBlocked() {', '\nfunction zuRcSetLogConfig()', { file: 'src/overlay/05-resmon-settings.js' });
  const ctxBlocked = { window: { __zusageMobileMode: false }, supportsFeature: id => id !== 'systemStatus' };
  assert.equal(vm.runInNewContext(setBlockedSrc + '\nzuRcSetBlocked();', ctxBlocked), true, 'zuRcSetBlocked blocks non-mobile unsupported systemStatus');
  ctxBlocked.supportsFeature = () => true;
  assert.equal(vm.runInNewContext(setBlockedSrc + '\nzuRcSetBlocked();', ctxBlocked), false, 'zuRcSetBlocked allows desktop supported systemStatus');

  const scanSrc = sliceOverlay('  function zuRcBootScanRequest() {', '\n  function zuRcBootScanGet()', { file: 'src/overlay/05-resmon-zz-boot.js' });
  let scanCalls = 0;
  const ctxScan = { zuRcMobile: () => false, supportsFeature: () => false, zuRcBootScanPending: false, zuRcBootScanSeq: 0, zuRcBootScanTimer: null,
    pluginRequest: () => { scanCalls++; }, stale: () => false, L: zh => zh, setTimeout: () => 1, clearTimeout() {} };
  vm.runInNewContext(scanSrc + '\nzuRcBootScanRequest();', ctxScan);
  assert.equal(scanCalls, 0, 'zuRcBootScanRequest skips resmon-lagfix-scan when systemStatus is unsupported');

  const tipClickSrc = sliceOverlay('    if (el.hasAttribute("data-zu-rc-retry")) {', '\n    if (el.hasAttribute("data-zu-rc-period")) {', { file: 'src/overlay/05-resmon-tooltip.js' });
  let retryCalls = 0;
  const retryEl = { hasAttribute: a => a === 'data-zu-rc-retry' };
  vm.runInNewContext('(function(){' + tipClickSrc + '})();', { el: retryEl, supportsFeature: () => false, pluginRequest: () => { retryCalls++; } });
  assert.equal(retryCalls, 0, 'resmon tooltip retry skips sysmon-refresh when systemStatus is unsupported');
  vm.runInNewContext('(function(){' + tipClickSrc + '})();', { el: retryEl, supportsFeature: () => true, pluginRequest: () => { retryCalls++; } });
  assert.equal(retryCalls, 1, 'resmon tooltip retry sends sysmon-refresh when systemStatus is supported');

  const ahSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '09-account-hub-settings.js'), 'utf8');
  const ahMobile = vm.runInNewContext(ahSrc + '\nzuAccountHubSectionHtml(false);', { mobileMode: true, L: zh => zh, zuUiIcon: () => '' });
  assert.equal(ahMobile, '', 'account-hub section returns empty string in mobileMode');
  const ahDesktop = vm.runInNewContext(ahSrc + '\nzuAccountHubSectionHtml(false);', { mobileMode: false, L: zh => zh, zuUiIcon: () => '', settingRow: (a, b, c) => '<div>' + a + (c || '') + '</div>' });
  assert.match(ahDesktop, /zu-ah/, 'account-hub section renders normally on desktop');
});

test('restart-notice flows through the real plugin-update bridge into the toggle', () => {
  const bridgeSource = extract('  window.__zusagePluginUpdate = function (s) {', '  /* 工作区身份来自当前会话节点');
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let requested = null, respond = null;
  const rn = { checked: true };
  const feedbackNode = { textContent: '', classList: { toggle: () => {} } };   // showSettingsFeedback 是片段内真实定义，断言其真实文案
  const stub = () => ({ textContent: '', hidden: true, disabled: false, style: {}, classList: { toggle: () => {} } });
  const state = { pluginUpdate: null, rateLine: true, quotaEnabled: true, resetBadge: true, restartNotice: true };
  const context = {
    state,
    panel: {
      querySelector: selector => selector === '.zu-restart-notice' ? rn
        : selector === '.zu-settings-feedback-status' ? feedbackNode : stub(),
      addEventListener: (_, fn) => { context.__changeHandler = fn; },
    },
    gear: { querySelector: () => null },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null, setItem: () => {} },
    L: (zh) => zh, scanRateLines: () => {}, instances: [], stale: () => false, window: {},
    inactive: () => false,
    syncPanel: () => { context.__syncPanelCalls = (context.__syncPanelCalls || 0) + 1; },   // 失败回退靠它重写复选框视觉（三轮 review）
    pluginRequest: (action, enabled, done) => { requested = [action, enabled]; respond = done; },
  };
  // 走真实 __zusagePluginUpdate 拷贝行 → state.restartNotice → syncUpdate 回显；
  // 直接喂 state.restartNotice 的 stub 会锁住不存在的数据路径（第一轮 review 抓过）。
  vm.runInNewContext(bridgeSource + syncSource + changeSource
    + '\nwindow.__zusagePluginUpdate({restartNotice: false, rateLine: true, quotaEnabled: true, resetBadgeEnabled: true, feedbackVersion: 1});'
    + '\nsyncUpdate();', context);
  assert.equal(state.restartNotice, false);   // 主进程推送 restartNotice=false：拷贝进 state
  assert.equal(rn.checked, false);            // 回显关闭
  vm.runInNewContext('window.__zusagePluginUpdate({restartNotice: true, rateLine: true, quotaEnabled: true, resetBadgeEnabled: true, feedbackVersion: 1});'
    + '\nsyncUpdate();', context);
  assert.equal(rn.checked, true);             // 缺省/异常值回显开启（与 Python 端 is not False 同向）
  // change 走 zu-rate-line 同款乐观更新 + 回执回退契约：写失败时还原勾选并提示，不静默撒谎。
  context.__changeHandler({ target: { classList: { contains: name => name === 'zu-restart-notice' }, checked: false } });
  assert.deepEqual(requested, ['restart-notice', false]);
  assert.equal(state.restartNotice, false);   // 乐观更新已落 state
  assert.match(feedbackNode.textContent, /等待确认/);
  respond({ ok: false });
  assert.equal(state.restartNotice, true);    // 失败回退到点击前的真值
  assert.match(feedbackNode.textContent, /保存失败/);
  assert.equal(context.__syncPanelCalls, 1);  // 回退分支调 syncPanel 重写复选框视觉（删之测试即红）
  context.__changeHandler({ target: { classList: { contains: name => name === 'zu-restart-notice' }, checked: false } });
  respond({ ok: true });
  assert.equal(state.restartNotice, false);   // 成功路径保持乐观值
  assert.equal(feedbackNode.textContent, '已保存');
});

test('restart-notice wiring stays three-way bound and the main-process contract holds', () => {
  // 渲染 class、回显查询、change 委托三方共用同一 class 名：改坏任意一处开关即死且
  // 行为测试的按字面量 stub 感知不到（变异审查：仅改渲染 class 时 42 例全绿）。
  assert.ok(source.includes('class="zu-restart-notice"'));            // 渲染
  assert.ok(source.includes('querySelector(".zu-restart-notice")'));  // 回显
  assert.ok(source.includes('contains("zu-restart-notice")'));        // change 委托
  const im = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
  const settings = fs.readFileSync(path.join(__dirname, '..', 'domain-settings.cjs'), 'utf8');   // 开关的写侧实现在 settings 域（主进程业务域）
  assert.match(im, /restartNotice: readCfgCached\(\)\.restart_notice !== false/);   // 推送真值方向（缺省开）
  assert.ok(im.includes('req.action === "restart-notice" && typeof req.enabled === "boolean"'));   // 分发含布尔守卫
  assert.ok(im.includes('domainInvoke("settings", method, args)'), '分发经稳定路由到达 settings 域');
  assert.ok(settings.includes('updateConfig(HERE, { restart_notice: enabled }'));   // 写入键名与 Python 侧一致
  assert.match(settings, /invalidateCfgCache\(\);\s*\n\s*broadcastPluginState\(\);\s*\n\s*deliverPluginRequest\(wc, requestId, \{ ok: true \}\);/);   // 写后失效内核的配置缓存并广播回推
});

test('update badge dots follow fingerprints, the seen marker and the notice switch (v172)', () => {
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const store = {};
  const gearDot = { style: {} };
  const navDot = { style: {} };
  const relaunch = { disabled: false, classes: {} };
  relaunch.classList = { toggle(n, on) { relaunch.classes[n] = on; } };
  const controls = {};
  const state = { restartNotice: true, rateLine: true };
  const context = {
    state,
    gear: { querySelector: sel => sel === '.zu-gear-dot' ? gearDot : null },
    panel: { querySelector: sel => sel === '.zu-navitem[data-sec="update"] .zu-nav-dot' ? navDot
      : sel === '[data-update=relaunch]' ? relaunch : (controls[sel] ||= { style: {} }) },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    L: (zh) => zh,
  };
  vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
  assert.equal(gearDot.style.display, 'none');   // 无待办不亮
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 171.5, phase: 'idle' };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'block');
  assert.equal(navDot.style.display, 'block');
  assert.equal(relaunch.classes['zu-rr-armed'], true);   // 待重启时重启按钮高亮
  // 点进「插件更新」分区（nav click 委托 ackUpdateDots）写入同一指纹后红点消失
  store['zusage3.updSeen'] = '171.5';
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'none');
  // 新 marker（mtime 变化）= 新代际：红点重现，不会被旧已读屏蔽
  state.pluginUpdate = { ...state.pluginUpdate, markerAt: 999 };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'block');
  // v208：红点仅承载待重启——有新版未安装（available）与更新成功无需重启（updated）都不亮
  state.pluginUpdate = { supported: true, restartRequired: false, phase: 'available', latestVersion: '1.6.0' };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'none', 'v208: available must not light the dot');
  assert.equal(navDot.style.display, 'none');
  assert.equal(relaunch.classes['zu-rr-armed'], false);
  state.pluginUpdate = { supported: true, restartRequired: false, phase: 'updated', latestVersion: '1.6.0' };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'none', 'v208: hot-reloaded update must not light the dot');
  assert.equal(navDot.style.display, 'none');
  // 旧主进程缺 markerAt：以 "?" 代际亮一次，已读后不再复亮
  state.pluginUpdate = { supported: true, restartRequired: true, phase: 'idle' };
  store['zusage3.updSeen'] = '?';
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'none');
  // v177 分量级比较保留：旧版写入的「代际|版本」已读串仍能覆盖 v208 的单分量（代际）指纹
  store['zusage3.updSeen'] = '171.5|1.5.8';
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 171.5, phase: 'current' };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'none', 'v177: a covered marker must not re-light');
  // 新 marker 代际才复亮
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 171.6, phase: 'available', latestVersion: '1.5.9' };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'block', 'v208: a fresh marker generation re-lights');
  // v177：ack 幂等早退前先收敛本窗口红点（漏收 storage 事件的窗口靠它自愈），且不冲掉更富的已读指纹
  gearDot.style.display = 'block';
  navDot.style.display = 'block';
  store['zusage3.updSeen'] = '?|9';
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 9, phase: 'current' };
  vm.runInNewContext('ackUpdateDots();', context);
  assert.equal(gearDot.style.display, 'none', 'v177: covered ack still converges the local dot');
  assert.equal(navDot.style.display, 'none', 'v177: covered ack converges the nav dot too');
  assert.equal(store['zusage3.updSeen'], '?|9', 'v177: covered ack keeps the richer seen fingerprint');
  // restartNotice=false：任何待办都不亮（面板开关关闭红点通道）
  state.restartNotice = false;
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 5, phase: 'available', latestVersion: '9' };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(gearDot.style.display, 'none');
  assert.equal(navDot.style.display, 'none');
  // v208 已更新待重启提示条：需重启+主进程支持 → 显示；旧主进程/无需重启 → 隐藏（旧主进程保留文字指引）
  state.restartNotice = true;
  const banner = { hidden: true, textContent: '', style: {} };
  context.panel.querySelector = sel => sel === '.zu-upd-banner' ? banner
    : sel === '.zu-navitem[data-sec="update"] .zu-nav-dot' ? navDot
    : sel === '[data-update=relaunch]' ? relaunch : (controls[sel] ||= { style: {} });
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 5, phase: 'updated', relaunchSupported: true };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(banner.hidden, false, 'v208: banner shows while a restart is pending');
  assert.equal(banner.textContent, '有待生效的改动，点击重启 ZCode', 'v360: 无版本标记（桥补装 pending）走中性文案');
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 5, phase: 'updated', relaunchSupported: true, markerVersion: '1.5.20' };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(banner.textContent, '已更新成功，点击重启 ZCode 即可生效', 'v360: 版本可匹配（更新安装）保持原文案');
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 5, phase: 'updated' };   // relaunchSupported 缺失 = 旧主进程
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(banner.hidden, true, 'v208: banner hidden for legacy main process');
  assert.match(context.panel.querySelector('.zu-update-status').textContent, /需重启 ZCode/);
  state.pluginUpdate = { supported: true, restartRequired: false, phase: 'updated', relaunchSupported: true };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(banner.hidden, true, 'v208: banner hidden without a pending restart');
  // v208 齿轮跳转前置：红点亮时 gear click 走 activateSettingsSec("update")，激活即 ack
  const sections = [
    { getAttribute: () => 'display', hidden: true },
    { getAttribute: () => 'update', hidden: false },
  ];
  const navs = [
    { getAttribute: () => 'display', dataset: {}, setAttribute() {}, removeAttribute() {} },
    { getAttribute: () => 'update', dataset: {}, aria: null, setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { this[k] = null; } },
  ];
  context.panel.querySelectorAll = sel => sel === '.zu-settings-section[data-sec]' ? sections : sel === '.zu-navitem' ? navs : [];
  context.state.settingsSec = 'display';
  context.persist = () => {};
  context.activeSettingsSec = () => context.state.settingsSec;
  context.syncSettingsScroll = () => {};
  state.pluginUpdate = { supported: true, restartRequired: true, markerAt: 77, phase: 'updated', relaunchSupported: true };
  delete store['zusage3.updSeen'];
  vm.runInNewContext('activateSettingsSec("update");', context);
  assert.equal(context.state.settingsSec, 'update');
  assert.equal(store['zusage3.updSeen'], '77', 'v208: activating the update section acks the dot');
  assert.equal(navs[1]['aria-current'], 'page');
  assert.equal(sections[0].hidden, true);
  assert.equal(sections[1].hidden, false);
  // 更新忙时重启按钮禁用；插件状态缺失时仍可点（重启不依赖更新器）。
  // relaunchSupported 必须为 true：否则按钮是被「主进程不支持重启」的降级规则禁用的，两条断言都是假绿。
  state.restartNotice = true;
  state.pluginUpdate = { supported: true, busy: true, phase: 'updating', restartRequired: false, relaunchSupported: true };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(relaunch.disabled, true);
  // issue #548：更新恢复阶段 busy 已清零、但上一个更新器实例留下的安装进程仍存活（installActive）时同样禁用
  relaunch.disabled = false;
  state.pluginUpdate = { supported: true, busy: false, installActive: true, restartRequired: false, relaunchSupported: true };   // v577 review：无 phase——installActive 分量单独承重，防被 phase 门顶住成假绿
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(relaunch.disabled, true, '安装进程仍存活时重启按钮必须禁用');
  // v577：纯检查阶段（慢网可卡数分钟）不再禁用重启按钮——重启打断检查无害
  relaunch.disabled = true;
  state.pluginUpdate = { supported: true, busy: true, phase: 'checking', restartRequired: false, relaunchSupported: true };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(relaunch.disabled, false, 'v577: 检查阶段不禁用重启按钮');
  state.pluginUpdate = { supported: true, busy: true, phase: 'downloading', restartRequired: false, relaunchSupported: true };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(relaunch.disabled, true, 'v577: 下载进行中仍禁用重启按钮');
  state.pluginUpdate = null;
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(relaunch.disabled, false);
});

test('v172 relaunch wiring: badge elements, ack on section click and two-step confirm literals', () => {
  assert.ok(source.includes('<span class="zu-gear-dot" aria-hidden="true"></span>'));   // 齿轮红点元素
  assert.ok(source.includes("(it.id === \"update\" ? '<span class=\"zu-nav-dot\" aria-hidden=\"true\"></span>' : '')"));   // 导航红点
  assert.ok(source.includes('if (state.settingsSec === "update") ackUpdateDots();'));   // 点进分区即已读
  assert.ok(source.includes("localStorage.setItem(LS.updSeen, fp)"));                   // 已读指纹持久化
  assert.ok(source.includes('<div class="zu-upd-banner" hidden></div>'));               // v208 待重启提示条元素
  assert.ok(source.includes('else if (updDotOn()) activateSettingsSec("update");'));    // v208 带红点开面板直接落「插件更新」分区
  assert.ok(source.includes('L("已更新成功，点击重启 ZCode 即可生效", "Update installed — click Restart ZCode to apply")'));   // v208 提示条文案
  assert.match(source, /function updFingerprint\(u\) \{\s*\n\s*if \(!u \|\| !u\.restartRequired\) return "";/);   // v208 指纹仅待重启分量
  assert.match(source, /data-update="relaunch"/);                                       // 重启按钮
  assert.ok(source.includes('b.textContent = L("再次点击确认重启", "Click again to confirm restart")'));   // 二次确认文案（v379 起经 eachRelaunch 同步两枚重启按钮）
  // v379 review：5s 确认定时器在发送/dispose 两路清理（m5/m6），以及迟到回执代际守卫（Round 2 MAJOR）
  assert.ok(source.includes('if (relaunchConfirmTimer) { clearTimeout(relaunchConfirmTimer); relaunchConfirmTimer = 0; }'));
  assert.ok(source.includes('if (relaunchSeq !== mySeq) return;'));
  assert.ok(source.includes('function eachRelaunchSends(active)'));
  const bootSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '12-instance-mount-and-boot.js'), 'utf8');
  assert.ok(bootSource.includes('if (relaunchConfirmTimer) { clearTimeout(relaunchConfirmTimer); relaunchConfirmTimer = 0; }'));
  assert.ok(source.includes('pluginRequest("relaunch", undefined,'));
  const im = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
  assert.ok(im.includes('req.action === "relaunch"'));   // 主进程白名单分支
  assert.match(im, /app\.relaunch\(\);\s*\n?\s*app\.quit\(\);/);   // quit 走 before-quit 清理
  const updater = fs.readFileSync(path.join(__dirname, '..', 'plugin-updater.cjs'), 'utf8');
  assert.match(updater, /markerAt: 0/);                  // 状态初始含红点代际
  assert.match(updater, /state\.markerAt = state\.restartRequired \? markerMtime\(\) : 0;/);   // 与 restartRequired 同步刷新
});

test('panel retains all controls, scroll position and settings-only styling', () => {
  assert.match(source, /panel.className = "panel zu-settings"/);
  /* v350 六格开关迁移进排序卡（barOrderSettingsHtml 运行时生成 data-k）：
   * 契约改「运行时求值生成 HTML 含各键 data-k」+ 模板串静态锁双断言，强度不降。 */
  const layoutSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function barOrderSettingsHtml() {', '    /* 面板文案可随语言重建');
  const layoutCtx = {
    slot: 0,
    L: (zh) => zh,
    ZU_BAR_TITLES: Object.fromEntries(['speed', 'turn', 'win', 'today', 'proj', 'tools', 'sub'].map(k => [k, [k, k]])),
    state: { show: { turn: 1, win: 1, today: 1, sub: 1, tools: 1, proj: 1 }, barOrder: ['speed', 'turn', 'win', 'today', 'proj', 'tools', 'sub'], barPriority: {} },
  };
  vm.runInNewContext(layoutSource + '\nglobalThis.__html = barOrderSettingsHtml();', layoutCtx);
  const layoutHtml = layoutCtx.__html;
  assert.match(source, /data-k="' \+ key \+ '"/);   // 模板串静态锁：生成路径被删时先红
  for (const key of ['turn', 'win', 'proj', 'tools', 'today', 'sub']) {
    assert.ok(layoutHtml.includes('data-k="' + key + '"'), 'layout html data-k=' + key);
  }
  assert.ok(layoutHtml.includes('zu-layout-fixed'), 'speed 行应为「固定（始终显示）」徽标');
  for (const selector of ['zu-rate-line', 'zu-auto-update', 'zu-restart-notice', 'zu-ctxov', 'zu-cn-num', 'zu-ctx-enh', 'zu-ctx-bkd', 'zu-cpt-btn', 'data-update="check"', 'data-update="update"', 'name="zu-lang"', 'zu-settings-feedback']) {
    assert.ok(source.includes(selector));
  }
  assert.match(source, /\.zu-settings-body"\)\.scrollTop = scrollTop/);
  assert.match(source, /t2\.classList\.contains\("zu-ctxov"\)/);
  assert.match(source, /\.zu-settings \.zu-tip-hover-ms\{order:2/);   // 悬停延迟下拉靠右（无 order 规则时停在 DOM 原位=文字左侧）
  assert.match(source, /\.zu-settings \.zu-rst-cdh\{order:2/);   // 倒计时阈值输入框同款
  assert.match(source, /t2\.classList\.contains\("zu-cn-num"\)/);
  assert.match(source, /panel\.addEventListener\("scroll", syncSettingsScroll, true\)/);
  assert.doesNotMatch(source, /positionSettingsPanel\(/, 'v563 已移除逐帧锚定定位调用');
  /* 首次挂载尾段顺序不变：溢出对账 → 定位子面板 → 置 everMounted。溢出对账自规则 19 信号驱动批起经合并对账段
   * trackOverflowPass 调用（内部仍以 syncBarOverflow() 收尾，v779 起随附并入态自帽一行）——调用点与对账段收尾两处一起锁 */
  assert.match(source, /trackOverflowPass\(trackNow\);[\s\S]{0,200}?\n\s*positionSubPop\(\);\s*\n\s*everMounted = true;/);   // 两者之间只隔节流的 else 分支
  assert.match(extract('    function trackOverflowPass(trackNow) {', '    function mountDiagDue(mode) {'),
    /\n\s{6}syncBarOverflow\(\);\s*\n\s{6}if \(typeof csMode !== "undefined" && csMode && typeof csSyncWidth === "function"\) csSyncWidth\(\);[^\n]*\n\s{4}\}/, '合并对账段以 syncBarOverflow()＋并入态自帽收尾（v784 守卫形态）');
});

function relaySettingsHarness(initial = {}, lang = 'zh', options = {}) {
  const store = new Map(Object.entries(options.stored || {})), context = {
    window: { __zusagePluginState: initial, __zusagePluginRequests: [] }, MY_GEN: 1, FATAL: {},
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) },
    stale: () => false, inactive: () => false, scanRateLines() {},
  };
  /* v497：移动入口在注入前声明页面模式；平台函数经脚本节点临时属性交付（20 分片
   * loadOverlay 的同一契约），这里用 document.currentScript 桩走真实绑定路径。
   * 合法适配器需满足 00 分片 zuPlat 的必需函数清单。
   * options.platformApi：缺省=合法适配器（仅脚本链接受支持）；'none'=脚本节点缺适配器；
   * 对象=自定义交付（未知契约版本/缺函数等夹具）。 */
  if (options.mobileMode === true) {
    context.window.__zusageMobileMode = true;
    if (options.platformApi !== 'none') {
      const api = options.platformApi && typeof options.platformApi === 'object' ? options.platformApi
        : { apiVersion: 1, functions: {
          supportsFeature: id => id === 'mobileScriptLink',
          prepareFrame: d => d, selectView: () => null,
          publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {},
        } };
      context.document = { currentScript: { __zusagePlatformApi: api } };
    }
  }
  vm.createContext(context);
  vm.runInContext(extract('  var disposed = false, coordinatorTimer = 0, bootTimer = 0;', '  /* v268：粘性升级 window 级跨代际') +
    '\nvar instances = [];\n' + sliceOverlay('  var pluginRequestSeq = 0', '\n  };\n', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true }) +
    extract('  window.__zusagePluginUpdate = function (s) {', '  /* 工作区身份来自当前会话节点'), context);
  context.state.lang = lang;
  function panel() {
    const nodes = new Map();
    const get = selector => {
      if (!nodes.has(selector)) nodes.set(selector, { checked: false, disabled: false, hidden: true, value: '',
        textContent: '', scrollTop: 0, style: {}, dataset: {}, classList: { toggle() {} } });
      return nodes.get(selector);
    };
    const el = { innerHTML: '', querySelector: get, querySelectorAll: () => [],
      addEventListener(type, handler) { if (type === 'change') this.handler = handler; } };
    context.__panel = el;
    const api = vm.runInContext('(function (panel) { var slot = 0, gear = null; function syncSettingsScroll() {}\n' +
      extract('    function settingRow(', '    function syncSettingsScroll() {') +
      extract('    function updFingerprint(u) {', '    function syncPanel() {') +
      extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",') +
      '\nbuildPanel(); return { syncUpdate: syncUpdate, build: buildPanel, change: panel.handler }; })(__panel);', context);
    context.instances.push(api);
    return { api, el, get, toggle(checked) {
      const box = get('.zu-mobile-relay'); box.checked = checked;
      box.classList.contains = name => name === 'zu-mobile-relay';
      api.change({ target: box });
    } };
  }
  return { context, store, panel, broadcast: value => context.window.__zusagePluginUpdate(value),
    receipt(ok) { const req = context.window.__zusagePluginRequests.at(-1);
      context.window.__zusagePluginResult({ id: req.requestId, ok }); } };
}

test('mobile relay boot and broadcasts strictly consume booleans without a localStorage preference', () => {
  for (const value of [undefined, null, false, 'true', 1, [], {}, true]) {
    const h = relaySettingsHarness({ mobileRelayEnabled: value, mobileRelaySupported: value });
    assert.equal(h.context.state.mobileRelayEnabled, value === true);
    assert.equal(h.context.state.mobileRelaySupported, value === true);
    h.broadcast({ mobileRelayEnabled: value, mobileRelaySupported: value, other: 1 });
    assert.equal(h.context.state.mobileRelayEnabled, value === true);
    assert.equal(h.context.state.mobileRelaySupported, value === true);
    vm.runInContext('persist();', h.context);
    assert.equal([...h.store.keys()].some(key => /mobile/i.test(key)), false);
  }
  const h = relaySettingsHarness({ mobileRelayEnabled: true, mobileRelaySupported: true });
  const p = h.panel();
  assert.equal(p.get('.zu-mobile-relay').checked, true);
  h.broadcast({});
  assert.equal(h.context.state.mobileRelayEnabled, false);
  assert.equal(h.context.state.mobileRelaySupported, false);
  assert.equal(p.get('.zu-mobile-relay').checked, false);
  assert.equal(p.get('.zu-mobile-relay').disabled, true);
});

test('mobile relay defaults off and unsupported mobile controls cannot enqueue desktop configuration', () => {
  for (const initial of [{}, { mobileRelayEnabled: false, mobileRelaySupported: false }]) {
    const h = relaySettingsHarness(initial), p = h.panel();
    assert.equal(h.context.state.mobileRelayEnabled, false);
    assert.equal(h.context.state.mobileRelaySupported, false);
    assert.equal(p.get('.zu-mobile-relay').checked, false);
    assert.equal(p.get('.zu-mobile-relay').disabled, true);
    p.toggle(true);
    assert.equal(p.get('.zu-mobile-relay').checked, false);
    assert.equal(h.context.window.__zusagePluginRequests.length, 0);
  }
});

test('mobile relay legacy loaders disable the checkbox and never queue a save in either language', () => {
  for (const lang of ['zh', 'en']) {
    const h = relaySettingsHarness({ mobileRelayEnabled: true }, lang), p = h.panel();
    assert.equal(p.get('.zu-mobile-relay').disabled, true);
    assert.equal(p.get('.zu-mobile-relay').checked, false);
    assert.match(p.get('.zu-mobile-relay-status').textContent, lang === 'zh' ? /完全退出并重启.*升级/ : /quit ZCode completely.*upgrade/);
    p.toggle(true);
    assert.equal(p.get('.zu-mobile-relay').checked, false);
    assert.equal(h.context.window.__zusagePluginRequests.length, 0);
    assert.equal(h.context.state.mobileRelayPending, null);
  }
});

test('mobile relay save locks every pane until receipt, survives rebuild and rolls back failed changes', () => {
  const initial = { mobileRelayEnabled: false, mobileRelaySupported: true, feedbackVersion: 1 };
  const h = relaySettingsHarness(initial), a = h.panel(), b = h.panel();
  a.toggle(true);
  const request = h.context.window.__zusagePluginRequests[0];
  assert.equal(request.action, 'mobile-relay'); assert.equal(request.enabled, true); assert.ok(request.requestId);
  assert.equal(h.context.state.mobileRelayEnabled, false, 'unconfirmed save must not start collection');
  for (const p of [a, b]) {
    assert.equal(p.get('.zu-mobile-relay').checked, true);
    assert.equal(p.get('.zu-mobile-relay').disabled, true);
  }
  assert.match(a.get('.zu-settings-feedback-status').textContent, /等待确认/);
  b.toggle(false);
  assert.equal(h.context.window.__zusagePluginRequests.length, 1, 'a second pane cannot submit during a save');
  h.context.state.lang = 'en'; b.api.build();
  assert.equal(b.get('.zu-mobile-relay').disabled, true);
  assert.match(b.get('.zu-mobile-relay-status').textContent, /awaiting confirmation/);
  h.receipt(false);
  for (const p of [a, b]) { assert.equal(p.get('.zu-mobile-relay').checked, false); assert.equal(p.get('.zu-mobile-relay').disabled, false); }
  assert.equal(h.context.state.mobileRelayPending, null);
  assert.match(a.get('.zu-settings-feedback-status').textContent, /Save failed/);
  a.toggle(true); h.broadcast({ ...initial, mobileRelayEnabled: true });
  assert.equal(b.get('.zu-mobile-relay').disabled, true, 'broadcast must not unlock a save before its receipt');
  h.receipt(true);
  for (const p of [a, b]) { assert.equal(p.get('.zu-mobile-relay').checked, true); assert.equal(p.get('.zu-mobile-relay').disabled, false); }
  assert.equal(a.get('.zu-settings-feedback-status').textContent, 'Saved');
  h.broadcast(initial);
  assert.equal(b.get('.zu-mobile-relay').checked, false, 'later window broadcasts converge the setting');
  a.toggle(true); h.receipt(true);
  assert.equal(h.context.state.mobileRelayEnabled, true, 'successful receipt can arrive before the broadcast');
  h.broadcast(initial);
  assert.equal(a.get('.zu-mobile-relay').checked, false);
  assert.equal([...h.store.keys()].some(key => /mobile/i.test(key)), false);
});

test('mobile relay failure retains the newest broadcast and detached panes release the shared pending state', () => {
  const h = relaySettingsHarness({ mobileRelayEnabled: true, mobileRelaySupported: true, feedbackVersion: 1 });
  const a = h.panel(), b = h.panel();
  a.toggle(false);
  h.broadcast({ mobileRelayEnabled: false, mobileRelaySupported: true });
  h.context.inactive = () => true;
  h.receipt(false);
  assert.equal(h.context.state.mobileRelayPending, null);
  assert.equal(h.context.state.mobileRelayEnabled, false, 'failed write cannot restore an older value over a broadcast');
  assert.equal(b.get('.zu-mobile-relay').disabled, false);
  assert.equal(b.get('.zu-mobile-relay').checked, false);
});

const ISSUES_URL = 'https://github.com/ByteRax/zcode-token-usage-statusbar/issues';
const MOBILE_SCRIPT_URL = 'https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/zusage-mobile.user.js';
test('mobile settings owns the localized script entry and relay disclosure stays in about', () => {
  const buildSource = extract('  var ZU_BAR_KEYS =', '  var state = {') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const mobileBox = {}, statusNode = {};
  const context = {
    slot: 0,
    state: { lang: 'zh', settingsSec: 'mobile', show: {}, ctxOv: '', mobileRelayEnabled: false, mobileRelaySupported: true },
    panel: { innerHTML: '', querySelector: s => s === '.zu-mobile-relay' ? mobileBox : s === '.zu-mobile-relay-status' ? statusNode : body, querySelectorAll: () => [] },
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate() {}, syncSettingsScroll() {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  for (const lang of ['zh', 'en']) {
    context.state.lang = lang;
    vm.runInNewContext('buildPanel();', context);
    const html = context.panel.innerHTML;
    const mobile = html.match(/<section[^>]*data-sec="mobile"[^>]*>([\s\S]*?)<\/section>/)[1];
    const about = html.match(/<section[^>]*data-sec="about"[^>]*>([\s\S]*?)<\/section>/)[1];
    const maintenance = html.match(/role="group" aria-labelledby="zu-navgroup-maint">([\s\S]*?)<\/nav>/)[1];
    assert.match(maintenance, /data-sec="mobile" aria-current="page"/);
    assert.match(mobile, /class="zu-mobile-relay"/);
    const scriptInput = mobile.match(/<input\b[^>]*class="zu-src-field zu-mobile-script"[^>]*>/)[0];
    assert.match(scriptInput, /type="url"/);
    assert.match(scriptInput, /\sreadonly(?:\s|>)/);
    assert.doesNotMatch(scriptInput, /\sdisabled(?:[\s=>])/);
    assert.ok(scriptInput.includes('value="' + MOBILE_SCRIPT_URL + '"'));
    assert.doesNotMatch(mobile, /<button\b|<a\b/);
    assert.doesNotMatch(about, /zu-mobile-script|zu-mobile-relay/);
    if (lang === 'zh') {
      assert.match(mobile, /移动端远程控制/); assert.match(mobile, /推送状态栏数据到远控页/);
      assert.match(scriptInput, /aria-label="正式版脚本链接"/);
      assert.match(mobile, /选择并复制链接.*不会自动安装或打开外链/);
      assert.match(about, /官方中继.*无端到端加密（E2EE）.*服务器可见当前会话 ID.*今日合计、项目聚合.*可能包含其他会话贡献.*不含正文、工作区路径或凭据.*不影响宿主远控/);
    } else {
      assert.match(mobile, /Mobile remote control/); assert.match(mobile, /Push status bar data to Remote Control/);
      assert.match(scriptInput, /aria-label="Regular userscript URL"/);
      assert.match(mobile, /Select and copy the URL.*does not install the script or open an external page/);
      assert.match(about, /official relay without end-to-end encryption.*server can see the current session ID.*today's total and project aggregates.*contributions from other sessions.*no message content, workspace paths or credentials.*does not affect the host's remote control/);
    }
  }
});
/* ---------- 额度分级与单源熔断（⚙ 面板） ----------
 * 这组走整 IIFE 夹具（quota-chip-harness，读构建产物 overlay.js）：验证真实链路——插件状态推送 →
 * syncQuotaSources 重建源列表 innerHTML → 面板点击委托发 quota-src-refresh。 */
const { harness: quotaHarness, Element: QuotaElement } = require('./helpers/quota-chip-harness.cjs');
/* 面板关闭态不在文档：经齿轮公开打开路径拿到面板引用 */
function quotaPanelViaGear(h) {
  const bars = [];
  (function walk(e) { (e.children || []).forEach(c => { if (/zusage-root/.test(c.className || '')) bars.push(c); walk(c); }); })(h.body);
  const gear = bars.length ? bars[0].queries.get('.zu-gear') : null;
  for (const fn of (gear && gear.listeners.get('click')) || []) fn({ stopPropagation() {} });
  return h.body.children.find(e => e.classList.contains('zu-settings'));
}
function renderQuotaSources(sources, lang) {
  const h = quotaHarness({ prefs: lang === 'en' ? { 'zusage3.lang': 'en' } : {} });
  const ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload());
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: sources });
  const panel = quotaPanelViaGear(h);
  void ui;
  return { h, panel, html: panel.queries.get('.zu-src-list').innerHTML || '' };
}
const srcRowOrder = html => Array.from(html.matchAll(/class="zu-src-row" data-src="([^"]+)"/g), m => m[1]);
const srcRowsOf = html => html.split('<div class="zu-src-row"').slice(1);
const srcEntry = (id, extra) => Object.assign(
  { id, label: id.toUpperCase(), kind: 'plan', enabled: true, credentialFields: ['apiKey'], keyConfigured: true, status: 'ok' }, extra);

test('quota source list puts active sources first among enabled rows and keeps the relative order of the rest', () => {
  const active = renderQuotaSources([
    srcEntry('a', { active: false }), srcEntry('b', { active: true }), srcEntry('c', { active: false }), srcEntry('d', { active: true })]);
  assert.deepEqual(srcRowOrder(active.html), ['b', 'd', 'a', 'c']);
  // 旧主进程不带 active 字段：退化为勾选在前；这里全都勾选，所以等于原顺序
  const legacy = renderQuotaSources([srcEntry('a'), srcEntry('b'), srcEntry('c'), srcEntry('d')]);
  assert.deepEqual(srcRowOrder(legacy.html), ['a', 'b', 'c', 'd']);
  const mixed = renderQuotaSources([srcEntry('a', { active: false }), srcEntry('b'), srcEntry('c', { active: true })]);
  assert.deepEqual(srcRowOrder(mixed.html), ['c', 'a', 'b']);
  // 两个字段都不带（更旧的主进程）：全同序 = 原顺序逐字不变
  const bare = id => ({ id, label: id.toUpperCase(), kind: 'plan', credentialFields: ['apiKey'], status: 'ok' });
  const neither = renderQuotaSources([bare('a'), bare('b'), bare('c'), bare('d')]);
  assert.deepEqual(srcRowOrder(neither.html), ['a', 'b', 'c', 'd']);
});

test('quota source list ranks active sources first, then checked-but-unconfigured rows, and never interleaves checked rows with inactive unchecked ones', () => {
  // 按真机实况裁剪的示意：默认开启但未配密钥的源 enabled 却不在活动集合——必须排在关闭的行之前，
  // 活动源（已配凭据）最先
  const real = renderQuotaSources([
    srcEntry('mimo', { enabled: false, active: false }), srcEntry('deepseek', { active: true }), srcEntry('scnet', { enabled: false }),
    srcEntry('opencode', { active: false }), srcEntry('r4', { active: false }), srcEntry('stepfun', { active: false })]);
  assert.deepEqual(srcRowOrder(real.html), ['deepseek', 'opencode', 'r4', 'stepfun', 'mimo', 'scnet']);
  // 在用但未勾选的行（内置 BigModel/Z.ai 靠宿主登录态经账户复合源在用时开关是关的）仍排在勾选但未配密钥的行之前
  const host = renderQuotaSources([srcEntry('on', { enabled: true, active: false }), srcEntry('off', { enabled: false, active: true })]);
  assert.deepEqual(srcRowOrder(host.html), ['off', 'on']);
  // 两个都在用的源：显式勾选且活动的排在仅活动的之前（活动源内部的次序）
  const both = renderQuotaSources([srcEntry('host', { enabled: false, active: true }), srcEntry('keyed', { enabled: true, active: true })]);
  assert.deepEqual(srcRowOrder(both.html), ['keyed', 'host']);
  // 本机实况的子集，按适配器注册表顺序（src/quota 的 ADAPTERS，省略同档重复行）：唯一在用的是开关关着的
  // BigModel 行；六个默认开启无密钥的源；其余关闭
  const machine = renderQuotaSources([
    srcEntry('bigmodel', { enabled: false, active: true }), srcEntry('zai', { enabled: false, active: false }), srcEntry('minimax', { enabled: false, active: false }),
    srcEntry('qianwen', { enabled: false, active: false }), srcEntry('deepseek', { active: false }), srcEntry('openrouter', { active: false }), srcEntry('siliconflow', { active: false }),
    srcEntry('mimo', { enabled: false, active: false }), srcEntry('volcano', { enabled: false, active: false }), srcEntry('scnet', { enabled: false, active: false }),
    srcEntry('opencode', { active: false }), srcEntry('r4', { active: false }), srcEntry('ollama', { enabled: false, active: false }), srcEntry('stepfun', { active: false })]);
  assert.deepEqual(srcRowOrder(machine.html), ['bigmodel', 'deepseek', 'openrouter', 'siliconflow', 'opencode', 'r4', 'stepfun',
    'zai', 'minimax', 'qianwen', 'mimo', 'volcano', 'scnet', 'ollama']);
  // 旧主进程不带 active：退化为勾选的在前，其余原顺序
  const legacy = renderQuotaSources([srcEntry('a', { enabled: false }), srcEntry('b'), srcEntry('c', { enabled: false }), srcEntry('d')]);
  assert.deepEqual(srcRowOrder(legacy.html), ['b', 'd', 'a', 'c']);
});

test('quota source rows keep their positions only while the quota section is displayed; rank flips while it is not displayed re-sort on the next render', () => {
  const h = quotaHarness({});
  h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload());
  const panel = quotaPanelViaGear(h);
  panel.classList.remove('open');   // 摘回关闭态基线；后续 show() 直接拨 classList 模拟展示态（本用例测额度行序冻结，非挂载）
  const html = () => panel.queries.get('.zu-src-list').innerHTML || '';
  const order = () => Array.from(html().matchAll(/class="zu-src-row" data-src="([^"]+)"/g), m => m[1]);
  const rowChecked = id => new RegExp('class="zu-src-enable" data-src="' + id + '" checked').test(html());
  const rowStatus = id => { const m = html().match(new RegExp('zu-src-row" data-src="' + id + '">[\\s\\S]*?zu-src-status"[^>]*>([^<]*)<')); return m ? m[1] : null; };
  const push = sources => h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: sources });
  const host = extra => srcEntry('host', Object.assign({ enabled: false, active: true }, extra));
  const show = (on, sec) => { if (on) panel.classList.add('open'); else panel.classList.remove('open'); h.window.quotaTest.state().settingsSec = sec || 'quota'; };

  /* 面板没打开：每次推送都按当下状态重排，不记序（关闭期间的档位翻转不能被旧序吞掉） */
  push([host(), srcEntry('a', { enabled: false, active: false }), srcEntry('b', { enabled: false, active: false })]);
  assert.deepEqual(order(), ['host', 'a', 'b']);
  push([host(), srcEntry('a', { enabled: true, active: true }), srcEntry('b', { enabled: false, active: false })]);
  assert.deepEqual(order(), ['a', 'host', 'b'], '未展示时的档位翻转必须立即反映到顺序');
  /* 打开面板并停在套餐额度分区：从现在起冻结 */
  show(true);
  push([host(), srcEntry('a', { enabled: true, active: true }), srcEntry('b', { enabled: false, active: false, status: 'idle' })]);
  assert.deepEqual(order(), ['a', 'host', 'b'], '展示时按当下状态排并记下行序');
  /* 展示期间 b 升档：行不挪位，但行内内容照常更新 */
  push([host(), srcEntry('a', { enabled: true, active: true }), srcEntry('b', { enabled: true, active: true })]);
  assert.deepEqual(order(), ['a', 'host', 'b'], '展示期间档位翻转不挪行');
  assert.equal(rowChecked('b'), true, '冻结期间复选框勾选态照常更新');
  assert.equal(rowStatus('b'), '查询成功', '冻结期间状态文案照常更新');
  /* 紧接着的第二次冻结推送：行序照旧，行内内容仍是当下数据（不是记序那一刻的旧行） */
  push([host(), srcEntry('a', { enabled: true, active: true, status: 'idle' }), srcEntry('b', { enabled: true, active: true })]);
  assert.deepEqual(order(), ['a', 'host', 'b'], '连续第二次冻结推送仍不挪行');
  assert.equal(rowStatus('a'), '待查询', '连续冻结推送后行内内容仍是当下数据');
  /* 成员等量替换（b → c，且 c 仅活动）：必须重排，不能沿用旧序 */
  push([host(), srcEntry('a', { enabled: true, active: true }), srcEntry('c', { enabled: false, active: true })]);
  assert.deepEqual(order(), ['a', 'host', 'c'], '成员变化按当下档位重排');
  /* 关闭面板：之后的推送按当下状态重排、不记序 */
  show(false);
  push([host(), srcEntry('a', { enabled: false, active: true }), srcEntry('c', { enabled: false, active: false })]);
  assert.deepEqual(order(), ['host', 'a', 'c'], '面板关闭后不再沿用旧序');
  /* 重新展示：按当下状态重排并重新记序 */
  show(true);
  push([host({ status: 'idle' }), srcEntry('a', { enabled: false, active: true }), srcEntry('c', { enabled: false, active: false })]);
  assert.deepEqual(order(), ['host', 'a', 'c'], '重新展示按当下状态重排');
  /* 面板开着但停在别的分区：同样不冻结 */
  show(true, 'display');
  push([host(), srcEntry('a', { enabled: false, active: true }), srcEntry('c', { enabled: true, active: true })]);
  assert.deepEqual(order(), ['c', 'host', 'a'], '不在套餐额度分区时档位翻转立即重排');
  h.window.__zusageDispose();
});

test('quota row freeze also holds while the theme entry is live: plugin-state pushes must not rebuild the open panel', () => {
  /* 「主题」分区随 theme client 在用与否显隐（06 zuSectionVisible）。上一条用例的沙箱没有 client、分区恒隐藏，
     themeCapabilityChanged 的重建分支根本进不去；这里放上 client，钉住 buildPanel 末尾记下的 zuThemeNavAtBuild——
     少了那次赋值，每次插件状态推送都会整建面板并经 activateSettingsSec 清掉行序冻结。 */
  const h = quotaHarness({});
  h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload());
  /* 整份 overlay.js 在同一闭包里跑，zuThemeClient 是闭包变量：要走真实启动路径让 client 在用——推一帧带能力标记的插件状态 */
  const capability = { themeEngine: { protocol: 2 } };   // 规格 §8.6：按需下载链只认 protocol 2（旧 1 是已删除的 theme-engine.js 交付链，推了也不启动 client）
  h.window.__zusagePluginUpdate(capability);
  assert.equal(typeof h.window.__zusageThemeDiag, 'function', '前置：主题 client 已启动（诊断钩子只随在用的 client 挂上）');
  const panel = quotaPanelViaGear(h);
  panel.classList.remove('open');
  const html = () => panel.queries.get('.zu-src-list').innerHTML || '';
  const order = () => Array.from(html().matchAll(/class="zu-src-row" data-src="([^"]+)"/g), m => m[1]);
  const rowStatus = id => { const m = html().match(new RegExp('zu-src-row" data-src="' + id + '">[\\s\\S]*?zu-src-status"[^>]*>([^<]*)<')); return m ? m[1] : null; };
  const push = sources => h.window.__zusagePluginUpdate(Object.assign({ quotaEnabled: true, quotaSources: sources }, capability));   // 状态帧整帧替换：带上能力标记，client 保持在线
  const host = extra => srcEntry('host', Object.assign({ enabled: false, active: true }, extra));
  panel.classList.add('open'); h.window.quotaTest.state().settingsSec = 'quota';
  push([host(), srcEntry('a', { enabled: true, active: true }), srcEntry('b', { enabled: false, active: false })]);
  assert.deepEqual(order(), ['a', 'host', 'b'], '展示时按当下状态排并记下行序');
  push([host(), srcEntry('a', { enabled: true, active: true }), srcEntry('b', { enabled: true, active: true })]);
  assert.deepEqual(order(), ['a', 'host', 'b'], '主题入口在场时：展示期间插件状态推送不重建面板、档位翻转不挪行');
  push([host(), srcEntry('a', { enabled: true, active: true, status: 'idle' }), srcEntry('b', { enabled: true, active: true })]);
  assert.deepEqual(order(), ['a', 'host', 'b'], '连续第二次冻结推送仍不挪行');
  assert.equal(rowStatus('a'), '待查询', '行内内容照常更新');
  /* 同一枚钉子的另一半：client 在用时建的面板带「主题」入口；打开期间能力消失必须重建面板把入口撤下 */
  const themeNavIn = () => /class="zu-navitem" data-sec="theme"/.test(panel.innerHTML);
  assert.equal(themeNavIn(), true, '前置：client 在用时建的面板带「主题」入口');
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [host(), srcEntry('a', { enabled: true, active: true }), srcEntry('b', { enabled: true, active: true })] });   // 不带能力标记的一帧
  assert.equal(themeNavIn(), false, '打开期间能力消失：重建面板撤下「主题」入口');
  h.window.__zusageDispose();
});

test('the frozen quota row order is dropped by the real handlers: nav section switch, Escape close, gear open and the compact chip open each re-sort the next render', () => {
  /* 上面那条用例直接改 classList 与 settingsSec，绕开了真实处理器；这条经真实注册的监听器走清除点，并且对每个
   * 清除点单独隔离：其余清除点用直接置开/关态绕开，删掉被测的那一处就会沿用旧序。 */
  const h = quotaHarness({ prefs: { 'zusage3.theme': 'compact' } });   // 精简主题：chip 是齿轮之外的第二个打开入口
  h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const withTps = h.payload();
  withTps.recent[0].last.tps = 87.3;
  h.window.__zusageUpdate(withTps);
  const panel = quotaPanelViaGear(h);
  panel.classList.remove('open');   // 摘回关闭态基线；后续各清除点用例自行驱动真实入口重开
  const html = () => panel.queries.get('.zu-src-list').innerHTML || '';
  const order = () => Array.from(html().matchAll(/class="zu-src-row" data-src="([^"]+)"/g), m => m[1]);
  const push = sources => h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: sources });
  /* A. 真实齿轮点击打开面板，真实导航点击委托进入套餐额度分区。每次推送都带新的 fetchedAt：
   * 内容相同的推送会被 __zusagePluginUpdate 去重，不触发重绘。 */
  let seq = 0;
  const host = () => srcEntry('host', { enabled: false, active: true, fetchedAt: ++seq });
  const rank = (id, high) => srcEntry(id, high ? { enabled: true, active: true } : { enabled: false, active: false });
  const rows = (aHigh, bHigh) => [host(), rank('a', aHigh), rank('b', bHigh)];
  const fire = (el, type, ev) => { for (const fn of (el.listeners.get(type) || [])) fn(Object.assign({ stopPropagation() {}, preventDefault() {} }, ev)); };
  const findEl = (root, pred) => {
    if (pred(root)) return root;
    for (const c of root.children) { const hit = c.querySelector ? findEl(c, pred) : null; if (hit) return hit; }
    return null;
  };
  /* spawnInstance 里 gear = bar.querySelector(".zu-gear")：夹具对未知类选择器返回 queries 里的桩，点击处理器就注册在桩上 */
  const gearStub = e => e.queries && e.queries.get('.zu-gear');
  const bar = findEl(h.body, e => !!(gearStub(e) && gearStub(e).listeners.has('click')));
  const gear = bar && gearStub(bar);
  const chip = findEl(h.body, e => typeof e.__zuOpen === 'function');
  assert.ok(gear, '找到注册了点击处理器的齿轮元素');
  assert.ok(chip, '精简主题下挂载了带 __zuOpen 的 chip');
  const navItem = sec => ({ dataset: { sec }, getAttribute: k => (k === 'data-sec' ? sec : null), hasAttribute: () => false });
  const clickNav = sec => fire(panel, 'click', { target: { closest: sel => (sel === '.zu-navitem' ? navItem(sec) : null) } });

  /* A. 真实齿轮点击打开面板，真实导航点击委托进入套餐额度分区 */
  fire(gear, 'click');
  assert.equal(panel.classList.contains('open'), true, '齿轮点击打开面板');
  clickNav('quota');
  push(rows(true, false));
  assert.deepEqual(order(), ['a', 'host', 'b'], '展示时按当下档位排并记序');
  push(rows(false, true));
  assert.deepEqual(order(), ['a', 'host', 'b'], '展示期间档位翻转不挪行');
  /* 切到别的分区再切回（之间没有任何推送、面板不关）：只有 activateSettingsSec 这一个清除点，并且不等下一次
   * 推送、当场按当下档位重排 */
  clickNav('display'); clickNav('quota');
  assert.deepEqual(order(), ['b', 'host', 'a'], '切回套餐额度分区后当场按当下档位重排（没有新推送）');
  push(rows(false, true));
  assert.deepEqual(order(), ['b', 'host', 'a'], '重排后的推送沿用新序');
  /* B. 真实 Escape → closeSettings；之后不经过任何打开入口、直接置回打开态：只有 closeSettings 这一个清除点 */
  push(rows(true, false));
  assert.deepEqual(order(), ['b', 'host', 'a'], '冻结期间不挪行');
  fire(panel, 'keydown', { key: 'Escape' });
  assert.equal(panel.classList.contains('open'), false, 'Escape 关闭面板');
  panel.classList.add('open');
  push(rows(true, false));
  assert.deepEqual(order(), ['a', 'host', 'b'], '关闭面板后旧序已丢弃');
  /* C. 不经 closeSettings、直接置回关闭态（旧序仍在），再经真实齿轮点击重开：只有齿轮分支这一个清除点 */
  push(rows(false, true));
  assert.deepEqual(order(), ['a', 'host', 'b'], '冻结期间不挪行');
  panel.classList.remove('open');
  fire(gear, 'click');
  assert.equal(panel.classList.contains('open'), true, '齿轮点击重开面板');
  assert.deepEqual(order(), ['b', 'host', 'a'], '重开面板后当场按当下档位重排');
  /* D. 同样绕开 closeSettings，改经精简模式 chip 的真实右键入口重开：只有镜像打开路径这一个清除点 */
  push(rows(true, false));
  assert.deepEqual(order(), ['b', 'host', 'a'], '冻结期间不挪行');
  panel.classList.remove('open');
  fire(chip, 'contextmenu');
  assert.equal(panel.classList.contains('open'), true, 'chip 右键重开面板');
  assert.deepEqual(order(), ['a', 'host', 'b'], 'chip 重开面板后当场按当下档位重排');
  h.window.__zusageDispose();
});

test('the frozen quota row order is dropped on section switch, panel open (gear and compact chip) and panel close (source locks)', () => {
  const fnSource = head => { const i = source.indexOf(head); assert.ok(i >= 0, '未找到 ' + head); return source.slice(i, source.indexOf('\n    function ', i + 1)); };
  const hook = /if \(typeof srcOrderReset === "function"\) srcOrderReset\(\);/;
  assert.match(fnSource('    function activateSettingsSec(sec) {'), hook);
  assert.match(fnSource('    function closeSettings(restoreFocus) {'), hook);
  const gearOpen = source.indexOf('gear.addEventListener("click", function (e) {');
  assert.ok(gearOpen >= 0, '未找到齿轮点击分支');
  assert.match(source.slice(gearOpen, gearOpen + 160), /openSettings\(/, '齿轮点击走统一 openSettings 入口');
  assert.match(fnSource('    function openSettings(opts) {'), hook, '统一 openSettings 入口调用 srcOrderReset');
  const chipOpen = source.indexOf('chip.__zuOpen = function () {');
  assert.ok(chipOpen >= 0, '未找到精简模式 chip 的打开分支');
  assert.match(source.slice(chipOpen, chipOpen + 420), hook);
  assert.match(fnSource('    function srcOrderReset() {'), /srcOrder = null;/);
});

test('experimental sources carry a neutral localized badge next to the name; verified or tier-less rows render none', () => {
  const sources = [srcEntry('minimax', { tier: 'experimental', unverified: true }), srcEntry('bigmodel', { tier: 'verified' }), srcEntry('r4')];
  const zh = renderQuotaSources(sources);
  const rows = srcRowsOf(zh.html);
  assert.equal(rows.length, 3);
  const badge = zh.html.match(/<span class="zu-src-tier" style="([^"]*)"/);
  assert.ok(badge, 'experimental 源带徽标');
  assert.equal((rows[0].match(/zu-src-tier/g) || []).length, 1);
  assert.match(rows[0], /<\/label><span class="zu-src-tier"[\s\S]*?>实验性<\/span>/, '徽标紧跟名称');
  assert.match(unwrapTokens(badge[1]), /color:var\(--color-foreground-subtle,#a1a1a1\)/, '中性色');   // Token 包装规范化
  assert.doesNotMatch(badge[1], /#f5b944|#ff6b57|#d8482f|warning|error|danger/i, '徽标不着警示色');
  assert.doesNotMatch(rows[0], /zu-feedback-error/, '徽标不复用错误反馈样式');
  assert.match(rows[0], /MINIMAX\*/, '既有 unverified 星号保留');
  assert.doesNotMatch(rows[1], /zu-src-tier|实验性/, 'Tier 1 不显示徽标');
  assert.doesNotMatch(rows[2], /zu-src-tier|实验性/, 'tier 字段缺失（旧主进程）不渲染徽标');
  const en = renderQuotaSources(sources, 'en');
  const enRows = srcRowsOf(en.html);
  assert.match(enRows[0], />Experimental<\/span>/);
  assert.doesNotMatch(en.html, /实验性/);
});

test('a circuit-open source shows the neutral retry hint with the local HH:mm and a retry button that reuses quota-src-refresh', () => {
  const until = new Date(2026, 10, 29, 18, 5).getTime();
  const sources = [srcEntry('minimax', { tier: 'experimental', status: 'network_error', circuitOpen: true, circuitUntil: until, consecutiveFails: 3 })];
  const zh = renderQuotaSources(sources);
  assert.match(zh.html, /<span class="zu-src-status" role="status" aria-live="polite">连续查询失败，已暂停自动查询，将于 18:05 重试<\/span>/);
  const btn = zh.html.match(/<button type="button" class="zu-src-refresh" data-src="minimax"([^>]*)>([\s\S]*?)<\/button>/);
  assert.ok(btn, '重试按钮复用 .zu-src-refresh 与 data-src');
  assert.match(btn[1], /aria-label="立即重试"/);
  assert.match(btn[1], /title="跳过熔断等待，立即重新查询该源"/);
  assert.doesNotMatch(btn[1], /\sdisabled/, '熔断态可点击');
  assert.match(btn[2], /立即重试/);
  assert.doesNotMatch(btn[2], /↻/);
  // 点击：走既有面板点击委托 → quota-src-refresh（与「立即刷新」同一强制刷新动作）
  const retry = new QuotaElement('button');
  retry.classList.add('zu-src-refresh'); retry.dataset.src = 'minimax'; retry.disabled = false;
  retry.closest = sel => (sel === '.zu-src-refresh' ? retry : null);
  zh.panel.listeners.get('click')[0]({ target: retry });
  const reqs = zh.h.window.__zusagePluginRequests.filter(r => r.action === 'quota-src-refresh');
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].id, 'minimax');
  const en = renderQuotaSources(sources, 'en');
  assert.match(en.html, /Repeated query failures; automatic queries are paused until 18:05/);
  assert.match(en.html, /aria-label="Retry now"/);
  // circuitUntil 非法：不带时刻的中性提示，不渲染 "NaN:NaN" 之类
  const bad = renderQuotaSources([srcEntry('minimax', { circuitOpen: true, circuitUntil: 'soon', consecutiveFails: 3 })]);
  assert.match(bad.html, />连续查询失败，已暂停自动查询<\/span>/);
  assert.doesNotMatch(bad.html, /NaN|Invalid/);
});

test('a circuit-open row whose switch is off but which is in use keeps its retry button clickable; off the circuit the old disable rule stands', () => {
  const until = new Date(2026, 10, 29, 18, 5).getTime();
  // 靠宿主登录态在用的内置行：enabled 回显为 false、active 为 true。熔断态也会出现在这类行上——
  // 按钮若沿用「开关没勾就禁用」，唯一在用的源熔断后反而点不了重试（规格对源码核对时发现）。
  const host = renderQuotaSources([srcEntry('bigmodel', { tier: 'verified', enabled: false, active: true, status: 'network_error', circuitOpen: true, circuitUntil: until, consecutiveFails: 3 })]);
  const btn = host.html.match(/<button type="button" class="zu-src-refresh" data-src="bigmodel"([^>]*)>/);
  assert.match(btn[1], /aria-label="立即重试"/);
  assert.doesNotMatch(btn[1], /\sdisabled/, '开关关着但在用的行：熔断态的重试按钮可点');
  // 点下去：走既有点击委托 → quota-src-refresh（主进程一侧不看 enabled 回显）
  const retry = new QuotaElement('button');
  retry.classList.add('zu-src-refresh'); retry.dataset.src = 'bigmodel'; retry.disabled = false;
  retry.closest = sel => (sel === '.zu-src-refresh' ? retry : null);
  host.panel.listeners.get('click')[0]({ target: retry });
  const reqs = host.h.window.__zusagePluginRequests.filter(r => r.action === 'quota-src-refresh');
  assert.equal(reqs.length, 1, '开关关着但在用的行：点重试发出 quota-src-refresh');
  assert.equal(reqs[0].id, 'bigmodel');
  const busy = renderQuotaSources([srcEntry('bigmodel', { enabled: false, active: true, busy: true, circuitOpen: true, circuitUntil: until, consecutiveFails: 3 })]);
  assert.match(busy.html.match(/<button type="button" class="zu-src-refresh" data-src="bigmodel"([^>]*)>/)[1], /\sdisabled/, '查询进行中仍禁用');
  const off = renderQuotaSources([srcEntry('kimi', { tier: 'experimental', enabled: false, status: 'network_error' })]);
  assert.match(off.html.match(/<button type="button" class="zu-src-refresh" data-src="kimi"([^>]*)>/)[1], /\sdisabled/, '非熔断态：开关未勾选仍禁用（既有规则不变）');
});

test('old protocol rows without tier/circuit fields render no badge or hint and keep the refresh button wording', () => {
  const until = new Date(2026, 10, 29, 18, 5).getTime();
  const legacy = renderQuotaSources([
    srcEntry('minimax', { status: 'network_error', circuitUntil: until, consecutiveFails: 3 }),   // 缺 circuitOpen：忽略
    srcEntry('kimi', { status: 'network_error', enabled: false }),
  ]);
  assert.doesNotMatch(legacy.html, /zu-src-tier|实验性|连续查询失败|立即重试/);
  assert.match(legacy.html, /<span class="zu-src-status" role="status" aria-live="polite">查询失败<\/span>/);
  const refresh = legacy.html.match(/<button type="button" class="zu-src-refresh" data-src="minimax"([^>]*)>([\s\S]*?)<\/button>/);
  assert.match(refresh[1], /aria-label="立即刷新"/);
  assert.match(refresh[1], /title="跳过缓存，立即重新查询该源"/);
  assert.equal(refresh[2], '↻');
  const off = legacy.html.match(/<button type="button" class="zu-src-refresh" data-src="kimi"([^>]*)>/);
  assert.match(off[1], /\sdisabled/, '关闭源的刷新按钮仍禁用（既有行为不变）');
});

test('mobile mode keeps desktop relay authorization in navigation and content in both languages', () => {
  const buildSource = extract('  var ZU_BAR_KEYS =', '  var state = {') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  for (const lang of ['zh', 'en']) {
    const body = { scrollTop: 0 };
    const context = {
      slot: 0,
      /* 远控页面平台函数（20 分片 loadOverlay 交付的同一决策）：管理不支持，脚本链接保留。 */
      supportsFeature: id => id === 'mobileScriptLink',
      state: { lang, settingsSec: 'mobile', show: {}, ctxOv: '', mobileRelayEnabled: false, mobileRelaySupported: false },
      panel: { innerHTML: '', querySelector: () => body, querySelectorAll: () => [] },
      L: (zh, en) => lang === 'en' ? en : zh, syncUpdate() {}, syncSettingsScroll() {},
    };
    vm.runInNewContext(buildSource + '\nbuildPanel();', context);
    assert.equal(context.activeSettingsSec(), 'mobile', 'the stored mobile selection stays visible');
    assert.equal(context.ZU_SECTIONS.some(section => section.id === 'mobile'), true);
    const html = context.panel.innerHTML;
    assert.match(html, /data-sec="mobile" aria-current="page"/);
    assert.match(html, /<section[^>]*data-sec="mobile"/);
    assert.doesNotMatch(html, /zu-mobile-relay|zu-mobile-relay-status/, 'relay management row and read-only note are hidden');
    assert.match(html, /zu-mobile-script/, 'the userscript link stays copyable');
    assert.match(html, lang === 'zh' ? /移动端远程控制/ : /Mobile remote control/);
    assert.match(html, lang === 'zh' ? /正式版脚本链接/ : /Regular userscript URL/);
  }
});
test('mobile hides the Git, sysmon and reply-stat controls without changing unrelated settings', () => {
  const buildSource = extract('  var ZU_BAR_KEYS =', '  var state = {') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const context = {
    slot: 0, supportsFeature: id => id === 'mobileScriptLink',
    state: { lang: 'zh', settingsSec: 'stats', show: {}, ctxOv: '', mobileRelayEnabled: false, mobileRelaySupported: false },
    panel: { innerHTML: '', querySelector: () => ({ scrollTop: 0 }), querySelectorAll: () => [] },
    L: zh => zh, syncUpdate() {}, syncSettingsScroll() {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  assert.doesNotMatch(context.panel.innerHTML, /data-k="git"|data-k="sysmon"/);
  assert.doesNotMatch(context.panel.innerHTML, /data-zu-layout-key="sysmon"/);
  assert.doesNotMatch(context.panel.innerHTML, /class="zu-rate-line"/);
  assert.doesNotMatch(context.panel.innerHTML, /class="zu-navitem"[^>]*data-sec="quota"/, 'quota section is absent from mobile navigation');
  /* v544/v545 审查修复：不支持的 quota 分区与 quotaDetail 同款整体不渲染（不留整套额度表单控件在 DOM 里） */
  assert.doesNotMatch(context.panel.innerHTML, /data-sec="quota"/, 'the unsupported quota settings body is not rendered at all');
  assert.doesNotMatch(context.panel.innerHTML, /zu-quota-enable|zu-quota-display|zu-rst-enable/, 'quota controls are absent from the mobile page');
  assert.doesNotMatch(context.panel.innerHTML, /class="zu-navitem"[^>]*data-sec="update"/, 'update section is absent from mobile navigation');
  assert.match(context.panel.innerHTML, /data-sec="update" hidden/, 'update section body is hidden');
  assert.match(context.panel.innerHTML, /class="zu-settings-relaunch" data-update="relaunch" hidden/, 'footer relaunch entry is hidden');
  assert.doesNotMatch(context.panel.innerHTML, /class="zu-navitem"[^>]*data-sec="enhance-provider"/, 'enhancement section is absent from mobile navigation');
  assert.doesNotMatch(context.panel.innerHTML, /zu-ctx-enh|zu-ctx-bkd|zu-cpt-btn|zu-ac-(?:enable|mode|value|status)/,
    'unsupported native context, manual compaction and engine threshold settings are not rendered');
  assert.match(context.panel.innerHTML, /data-sec="enhance-provider" hidden/, 'enhancement settings body is hidden');
  assert.match(context.panel.innerHTML, /data-k="subRate"/, 'unrelated sub-agent statistics remain available');
  /* v544/v545 审查修复：隐藏分区不得拼出重复的 `hidden hidden` 属性 */
  assert.doesNotMatch(context.panel.innerHTML, / hidden hidden/, 'hidden sections carry a single hidden attribute');
});
test('mobile mode hides desktop-only sections and general rows that depend on the desktop host', () => {
  /* v544/v545 审查修复：resmon / accountHub / mascot 依赖桌面主进程或输入卡，远控页按 mobileMode 收缩；
   * 通用页的后台标识 / 平滑光标 / 自定义项目图标与「上下文洞察入口」同款不渲染。 */
  const buildSource = extract('  var ZU_BAR_KEYS =', '  var state = {') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const context = {
    slot: 0, mobileMode: true, supportsFeature: id => id === 'mobileScriptLink',
    state: { lang: 'zh', settingsSec: 'general', show: {}, ctxOv: '', mobileRelayEnabled: false, mobileRelaySupported: false },
    panel: { innerHTML: '', querySelector: () => ({ scrollTop: 0 }), querySelectorAll: () => [] },
    L: zh => zh, syncUpdate() {}, syncSettingsScroll() {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  const html = context.panel.innerHTML;
  /* accountHub 分区正文由 09-account-hub-settings 分片提供（本夹具未含），只断言它不进导航 */
  for (const sec of ['resmon', 'accountHub', 'mascot']) {
    assert.doesNotMatch(html, new RegExp('class="zu-navitem"[^>]*data-sec="' + sec + '"'), sec + ' is absent from mobile navigation');
  }
  for (const sec of ['resmon', 'mascot']) {
    assert.match(html, new RegExp('<section class="zu-settings-section" data-sec="' + sec + '" hidden>'), sec + ' section body is hidden with a single attribute');
  }
  assert.doesNotMatch(html, /class="zu-task-bg-badge"|class="zu-smooth-caret-cfg"|class="zu-pico-enable"|class="zu-insights-entry"|class="zu-heal-second-jump"/,
    'desktop-host-only general rows are not rendered on the mobile page');
  assert.match(html, /data-k="subRate"/, 'unrelated rows stay available');
  assert.equal(context.activeSettingsSec(), 'general', 'a visible remembered section stays active');
  context.state.settingsSec = 'resmon';
  assert.equal(context.activeSettingsSec(), 'display', 'the hidden remembered section falls back to the first visible one');
});
test('desktop keeps the resource center, account hub, mascot section and desktop-only general rows', () => {
  const buildSource = extract('  var ZU_BAR_KEYS =', '  var state = {') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const context = {
    slot: 0, supportsFeature: () => true,
    state: { lang: 'zh', settingsSec: 'general', show: {}, ctxOv: '', mobileRelayEnabled: false, mobileRelaySupported: false },
    panel: { innerHTML: '', querySelector: () => ({ scrollTop: 0 }), querySelectorAll: () => [] },
    L: zh => zh, syncUpdate() {}, syncSettingsScroll() {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  const html = context.panel.innerHTML;
  for (const sec of ['resmon', 'accountHub', 'mascot']) {
    assert.match(html, new RegExp('class="zu-navitem"[^>]*data-sec="' + sec + '"'), sec + ' stays in the desktop navigation');
  }
  assert.match(html, /class="zu-task-bg-badge"/);
  assert.match(html, /class="zu-smooth-caret-cfg"/);
  assert.match(html, /class="zu-pico-enable"/);
  assert.match(html, /<section class="zu-settings-section" data-sec="quota"(?: aria-current="page"| hidden)?>/, 'the quota section is rendered on desktop');
  assert.doesNotMatch(html, / hidden hidden/, 'no duplicated hidden attribute on desktop either');
});
test('mobile platform gate closes the relay switch, persists the local off value and never queues desktop configuration', () => {
  for (const lang of ['zh', 'en']) {
    const h = relaySettingsHarness({ mobileRelayEnabled: true, mobileRelaySupported: true }, lang, { mobileMode: true });
    assert.equal(h.context.state.mobileRelayEnabled, false, 'boot normalization closes the in-memory switch');
    assert.equal(h.context.state.mobileRelayPending, null);
    assert.equal(h.store.get('zusage3.featureEnabled.manageRelayPush'), '0', 'the local off value is persisted');
    assert.deepEqual([...h.store.keys()].filter(k => k.indexOf('zusage3.instHB.') !== 0).sort(), [
      'zusage3.featureEnabled.autoCompactThreshold', 'zusage3.featureEnabled.manageRelayPush', 'zusage3.featureEnabled.openProjectFolder', 'zusage3.featureEnabled.planQuota', 'zusage3.featureEnabled.pluginUpdates', 'zusage3.featureEnabled.promptEnhance', 'zusage3.featureEnabled.turnStatsLine', 'zusage3.ctxBkd', 'zusage3.ctxCpt', 'zusage3.ctxEnh', 'zusage3.show',
    ].sort(), 'only the migrated local feature-off preferences are written (nativeContext/compactAction keep their own keys; v750 世界存活心跳键带随机盐另行登记，不入这份清单)');
    const p = h.panel();
    assert.doesNotMatch(p.el.innerHTML, /zu-mobile-relay/, 'the management row is not rendered');
    p.toggle(true);
    assert.equal(h.context.window.__zusagePluginRequests.length, 0, 'no mobile-relay request from the hidden feature');
    assert.equal(h.context.state.mobileRelayPending, null);
    h.broadcast({ mobileRelayEnabled: true, mobileRelaySupported: true });
    assert.equal(h.context.state.mobileRelayEnabled, false, 'a broadcast cannot override the hidden decision');
    assert.equal(h.store.get('zusage3.featureEnabled.manageRelayPush'), '0');
  }
});
test('mobile entry without a valid platform adapter stays hidden and skips the preference write', () => {
  for (const platformApi of ['none', { apiVersion: 2, functions: { supportsFeature: () => true } }, { apiVersion: 1 }]) {
    const h = relaySettingsHarness({ mobileRelayEnabled: true, mobileRelaySupported: true }, 'zh', { mobileMode: true, platformApi });
    assert.equal(h.context.state.mobileRelayEnabled, false, 'fail-closed hides the feature without a valid adapter');
    assert.equal(h.store.has('zusage3.featureEnabled.manageRelayPush'), false, 'a temporary loss is not a product hide; no off-value write');
    assert.ok(h.context.FATAL.platBind, 'the binding failure is diagnosed');
  }
});
test('a feature restored to support keeps its locally stored off value until the user enables it', () => {
  const h = relaySettingsHarness({ mobileRelayEnabled: true, mobileRelaySupported: true }, 'zh', {
    mobileMode: true,
    platformApi: { apiVersion: 1, functions: { supportsFeature: id => id === 'mobileScriptLink' || id === 'manageRelayPush' } },
    stored: { 'zusage3.featureEnabled.manageRelayPush': '0' },
  });
  assert.equal(h.context.state.mobileRelayEnabled, false, 'the read-back keeps the switch closed on recovery');
  assert.equal(h.context.state.mobileRelayPending, null);
  assert.equal(h.store.get('zusage3.featureEnabled.manageRelayPush'), '0', 'read-back never rewrites the stored value');
  /* 恢复期「由用户启用」的广播收敛语义由把该功能登记进移动清单的阶段一并定义（specs
   * statusbar-cross-platform-architecture.md 实施细节），此处不锁现行广播门的偶然行为。 */
});
test('a section whose every child is hidden leaves the navigation and falls back to the first visible section', () => {
  const buildSource = extract('  var ZU_BAR_KEYS =', '  var state = {') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const context = {
    slot: 0,
    supportsFeature: () => false,   // 全部已登记子项隐藏的夹具（mobile 分区无任何可见行）
    state: { lang: 'zh', settingsSec: 'mobile', show: {}, ctxOv: '', mobileRelayEnabled: false, mobileRelaySupported: false },
    panel: { innerHTML: '', querySelector: () => body, querySelectorAll: () => [] },
    L: (zh) => zh, syncUpdate() {}, syncSettingsScroll() {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  assert.equal(context.activeSettingsSec(), 'display', 'the hidden remembered section falls back to the first visible one');
  const html = context.panel.innerHTML;
  assert.doesNotMatch(html, /zu-navitem" data-sec="mobile"/, 'the empty section leaves the navigation');
  assert.match(html, /<section class="zu-settings-section" data-sec="mobile" hidden>/, 'the section body renders hidden');
  assert.doesNotMatch(html, /zu-mobile-script|zu-mobile-relay/);
  assert.match(html, /data-sec="display" aria-current="page"/);
});

test('readonly userscript URL clicks never open a page, install or enqueue an action', () => {
  const clickSource = extract('    panel.addEventListener("click",', '    gear.addEventListener("click"');
  for (const bridge of [true, false]) {
    let handler;
    const opened = [], bridged = [];
    const context = {
      panel: { addEventListener: (_, fn) => { handler = fn; } },
      window: { open: (...args) => opened.push(args), zcode: bridge ? { openExternal: url => bridged.push(url) } : null },
      pluginRequest() { assert.fail('install entry must not enqueue a main-process action'); },
    };
    vm.runInNewContext(clickSource, context);
    handler({ target: { closest: selector => selector === '.zu-mobile-script' ? {} : null } });
    assert.deepEqual(bridged, []);
    assert.deepEqual(opened, []);
  }
});
test('feedback button sits in the footer with localized copy', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const context = {
    slot: 0,
    panel: {
      innerHTML: '',
      querySelector: () => body, querySelectorAll: () => [],
    },
    state: { lang: 'zh', show: {}, ctxOv: '' },
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => {}, syncSettingsScroll: () => {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  assert.match(context.panel.innerHTML, /class="zu-settings-feedback">反馈问题<\/button>/);
  assert.ok(context.panel.innerHTML.indexOf('zu-settings-feedback') > context.panel.innerHTML.indexOf('zu-settings-foot-spacer'));
  context.state.lang = 'en';
  vm.runInNewContext('buildPanel();', context);
  assert.match(context.panel.innerHTML, /class="zu-settings-feedback">Report an issue<\/button>/);
});
test('v379/v563 footer restart button sits left of the flex spacer with localized copy and the relaunch action', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const context = {
    slot: 0,
    panel: { innerHTML: '', querySelector: () => body, querySelectorAll: () => [] },
    state: { lang: 'zh', show: {}, ctxOv: '' },
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => {}, syncSettingsScroll: () => {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  const html = context.panel.innerHTML;
  assert.match(html, /class="zu-settings-relaunch" data-update="relaunch">重启 ZCode<\/button>/);
  assert.ok(html.indexOf('zu-settings-relaunch') < html.indexOf('zu-settings-foot-spacer'), '重启按钮在弹性占位左侧');
  assert.equal(html.includes('zu-settings-scroll'), false, '底栏不再渲染常驻滚动文案按钮');
  context.state.lang = 'en';
  vm.runInNewContext('buildPanel();', context);
  assert.match(context.panel.innerHTML, /class="zu-settings-relaunch" data-update="relaunch">Restart ZCode<\/button>/);
});
test('mascot settings route only opens the owning pane and keeps an open panel', () => {
  const part = readOverlayPart('12-instance-mount-and-boot.js');
  const start = part.indexOf('      openMascotSettings: function (host) {');
  const end = part.indexOf('      attach: function (el, sid)', start);
  assert.ok(start >= 0 && end > start);
  const method = part.slice(start, end);
  let opened = 0, activated = '', focused = 0, isOpen = false;
  const owner = {};
  const context = {
    inactive: () => false, wantedEl: {}, composer: null,
    zuMascotHostOf: () => owner,
    panel: { classList: { contains: () => isOpen }, querySelector: () => ({ focus: () => focused++ }) },
    gear: { click: () => { opened++; isOpen = true; } },
    activateSettingsSec: sec => { activated = sec; },
  };
  vm.runInNewContext('var api = {' + method + '};', context);
  assert.equal(context.api.openMascotSettings({}), false);
  assert.equal(opened, 0);
  assert.equal(context.api.openMascotSettings(owner), true);
  assert.equal(opened, 1); assert.equal(activated, 'mascot'); assert.equal(focused, 1);
  assert.equal(context.api.openMascotSettings(owner), true);
  assert.equal(opened, 1); assert.equal(focused, 2);
});

test('mascot guide opens the localized README through the host bridge or fallback', () => {
  const clickSource = extract('    panel.addEventListener("click",', '    gear.addEventListener("click"');
  let handler;
  const opened = [], bridged = [];
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    state: { lang: 'zh' },
    window: { zcode: { openExternal: url => bridged.push(url) }, open: (...args) => opened.push(args) },
  };
  vm.runInNewContext(clickSource, context);
  const click = () => handler({ target: { closest: sel => sel === '.zu-mascot-guide' ? {} : null } });
  click();
  assert.equal(bridged[0], 'https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/README.md#怎么和宠物互动');
  context.state.lang = 'en'; context.window.zcode = null; click();
  assert.equal(opened[0][0], 'https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/README.en.md#how-do-i-interact-with-the-pets');
  assert.deepEqual(opened[0].slice(1), ['_blank', 'noopener']);
});

test('v523 credit links open through the zcode bridge and reject non-https URLs', () => {
  const clickSource = extract('    panel.addEventListener("click",', '    gear.addEventListener("click"');
  let handler;
  const opened = [], bridged = [], prevented = [];
  const context = {
    panel: {
      addEventListener: (_, fn) => { handler = fn; },
      classList: { remove: () => {} },
      querySelector: () => ({ scrollTop: 0 }),
    },
    window: { open: (...args) => { opened.push(args); }, zcode: { openExternal: url => { bridged.push(url); } } },
    syncSettingsScroll: () => {},
    pluginRequest: () => {},
  };
  vm.runInNewContext(clickSource, context);
  const link = href => ({ closest: sel => sel === '[data-zu-credit]' ? { getAttribute: () => href } : null });
  const fire = href => handler({ target: link(href), preventDefault: () => prevented.push(true) });
  fire('https://github.com/RMvdesi/obsidian-prism');
  assert.deepEqual(bridged, ['https://github.com/RMvdesi/obsidian-prism']);
  assert.deepEqual(opened, []);
  assert.equal(prevented.length, 1, '阻止裸 a 跳转被内置浏览器接管');
  fire('javascript:alert(1)');   // 双重校验：渲染时与点击时都只认 https
  assert.equal(bridged.length, 1, '非 https 链接不发出');
  assert.equal(opened.length, 0, '非 https 链接也不 fallback');
});
test('footer feedback click prefers the zcode openExternal bridge over window.open', () => {
  const clickSource = extract('    panel.addEventListener("click",', '    gear.addEventListener("click"');
  let handler;
  const opened = [], bridged = [];
  let pluginCalls = 0;
  const context = {
    panel: {
      addEventListener: (_, fn) => { handler = fn; },
      classList: { remove: () => {} },
      querySelector: () => ({ scrollTop: 0 }),
    },
    window: { open: (...args) => { opened.push(args); }, zcode: { openExternal: url => { bridged.push(url); } } },
    openHelpUrl: url => { const z = context.window.zcode; if (z && typeof z.openExternal === 'function') z.openExternal(url); else context.window.open(url, '_blank', 'noopener'); },
    syncSettingsScroll: () => {},
    pluginRequest: () => { pluginCalls++; },
  };
  vm.runInNewContext(clickSource, context);
  handler({ target: { closest: sel => sel === '.zu-settings-feedback' ? {} : null } });
  assert.deepEqual(bridged, [ISSUES_URL]);
  assert.deepEqual(opened, []);
  assert.equal(pluginCalls, 0);
});
test('footer feedback click falls back to window.open when the bridge is absent', () => {
  const clickSource = extract('    panel.addEventListener("click",', '    gear.addEventListener("click"');
  let handler;
  const opened = [];
  let pluginCalls = 0;
  const context = {
    panel: {
      addEventListener: (_, fn) => { handler = fn; },
      classList: { remove: () => {} },
      querySelector: () => ({ scrollTop: 0 }),
    },
    window: { open: (...args) => { opened.push(args); }, zcode: { openExternal: 'broken' } },
    openHelpUrl: url => context.window.open(url, '_blank', 'noopener'),
    syncSettingsScroll: () => {},
    pluginRequest: () => { pluginCalls++; },
  };
  vm.runInNewContext(clickSource, context);
  handler({ target: { closest: sel => sel === '.zu-settings-feedback' ? {} : null } });
  assert.deepEqual(opened, [[ISSUES_URL, '_blank', 'noopener']]);
  assert.equal(pluginCalls, 0);
  handler({ target: { closest: sel => sel === '[data-update]' ? { dataset: { update: 'check' } } : null } });
  assert.equal(pluginCalls, 1);
  assert.equal(opened.length, 1);
});

test('v864 contact button: one button "联系与支持 · 领红包" (red-packet accent span + icon + tip), left of feedback, localized copy', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const context = {
    slot: 0,
    panel: {
      innerHTML: '',
      querySelector: () => body, querySelectorAll: () => [],
    },
    state: { lang: 'zh', show: {}, ctxOv: '' },
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => {}, syncSettingsScroll: () => {},
    zuIcon: (name, size) => '<svg class="zu-ico" data-icon="' + name + '" width="' + size + '"></svg>',
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  const html = context.panel.innerHTML;
  const btn = html.match(/<button type="button" class="zu-settings-contact"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(btn, '入口按钮存在');
  assert.equal((html.match(/class="zu-settings-contact"/g) || []).length, 1, '入口只有一枚按钮，不拆成两个');
  assert.match(btn[0], /data-tip="联系作者、微信打赏或使用支付宝扫码领红包"/, '用途说明走 data-tip 气泡');
  assert.ok(!/\stitle=/.test(btn[0]), '不重复挂原生 title');
  assert.equal(btn[1],
    '<span class="zu-settings-contact-main">联系与支持</span>' +
    '<span class="zu-settings-contact-sep" aria-hidden="true">·</span>' +
    '<span class="zu-settings-contact-rp"><span class="zu-settings-contact-ico" aria-hidden="true"><svg class="zu-ico" data-icon="redpacket" width="14"></svg></span>领红包</span>',
    '结构：联系与支持 · [红包图标] 领红包（原按钮本无前导图标，不新增）');
  assert.ok(html.indexOf('zu-settings-contact') > html.indexOf('zu-settings-foot-spacer'));
  assert.ok(html.indexOf('zu-settings-contact') < html.indexOf('class="zu-settings-feedback"'));
  context.state.lang = 'en';
  vm.runInNewContext('buildPanel();', context);
  const en = context.panel.innerHTML.match(/<button type="button" class="zu-settings-contact"[^>]*>([\s\S]*?)<\/button>/);
  assert.match(en[1], /<span class="zu-settings-contact-main">Contact & Support<\/span>.*<span class="zu-settings-contact-rp">.*<\/span>Rewards<\/span>$/);
  assert.ok(!/[\u3400-\u9fff]/.test(en[0]), '英文入口不泄露中文');
});
test('v652 contact click opens the contact-support modal via the shared shell', () => {
  assert.match(source, /function openContactSupportModal\(\)/);
  assert.ok(!source.includes('qiniu'), '旧维护者图床直链必须清理干净（弹窗已内嵌本地资源）');
  assert.ok(!readOverlayPart('09-instance-settings-and-notes.js').includes('zu-ct-'), '09 分片旧 zu-ct-* 类名必须清理干净（改为 zu-cs-* 体系）');
  assert.ok(!/\.zu-ct-[a-z-]+\{/.test(readOverlayPart('06-instance-dom-and-styles.js')), '06 分片无 .zu-ct-* 样式规则（代际台账历史行除外）');
  assert.ok(!/\/\*\s*v342 联系我弹窗/.test(source), '旧 v342 弹窗实现已整体替换');
  const clickSource = extract('    panel.addEventListener("click",', '    gear.addEventListener("click"');
  let handler;
  let contactOpens = 0, pluginCalls = 0;
  const context = {
    panel: {
      addEventListener: (_, fn) => { handler = fn; },
      classList: { remove: () => {} },
      querySelector: () => ({ scrollTop: 0 }),
    },
    window: { open: () => { throw new Error('unexpected window.open'); } },
    openContactSupportModal: () => { contactOpens++; },
    syncSettingsScroll: () => {},
    pluginRequest: () => { pluginCalls++; },
  };
  vm.runInNewContext(clickSource, context);
  handler({ target: { closest: sel => sel === '.zu-settings-contact' ? {} : null } });
  assert.equal(contactOpens, 1);
  assert.equal(pluginCalls, 0);
});
test('v864 contact-support modal source contract: three cards, in-dialog preview, inline assets, no save/notice', () => {
  const fnSource = extract('    function openContactSupportModal() {', '    /* 模型选择弹窗：勾选');
  assert.match(fnSource, /openMpShell\(OVERVIEW_TITLE, bodyHtml\)/, '壳调用保持二参原样（本轮零壳改动）');
  assert.match(fnSource, /ov\.classList\.add\("zu-cs-ov"\)/, '弹窗专属样式靠此后加类生效（openMpShell 写死 className，变异守卫）');
  assert.match(fnSource, /ZU_CS_QR_ASSETS/, '二维码只来自内嵌资产分片');
  assert.match(fnSource, /themeDark \? \(a\.artDark/, '按宿主主题取深/浅艺术码');
  assert.match(fnSource, /document\.addEventListener\("keydown", tabTrap, true\)/, 'Tab 焦点循环注册在捕获相');
  assert.match(fnSource, /mpWaiters\.push\(csCleanup\)/, '清理走 mpWaiters（关壳统一回调）');
  assert.ok(fnSource.indexOf('http://') < 0 && fnSource.indexOf('https://') < 0, '弹窗实现零网络 URL（内嵌 data URI）');
  assert.ok(fnSource.indexOf('zu-cs-save') < 0 && fnSource.indexOf('zu-cs-style') < 0 && fnSource.indexOf('zu-cs-back') < 0 && fnSource.indexOf('saveStandard') < 0, '保存链/样式切换未随放大态回归（12-06 单视图口径中仅放大预览被 12-22 新口径取代）');
  for (const type of ['contact', 'support', 'redpacket']) assert.ok(fnSource.includes('type: "' + type + '"'), '卡片数据表含 ' + type);
  assert.match(fnSource, /class="zu-cs-preview" hidden/, '放大预览层随弹窗创建、默认隐藏');
  assert.match(fnSource, /document\.removeEventListener\("keydown", shellEsc, true\)[\s\S]*ov\.__zuMpEsc = onEsc/, 'Escape 分层靠接管壳监听而非叠加');
  assert.equal(fnSource.indexOf('开源不易'), -1, '致谢区文案已按用户拍板移除');
  const dom = readOverlayPart('06-instance-dom-and-styles.js');
  assert.match(dom, /"\.zu-cs-img\{display:block;width:100%;height:100%;object-fit:contain\}"/, '二维码正方形 contain 不变形（06 分片样式）');
  assert.ok(dom.includes('.zu-cs-ov .zu-mp-modal{box-sizing:border-box;width:min(880px,calc(100vw - 48px));padding:24px 26px;gap:0;border-radius:16px;max-height:calc(100vh - 48px);max-height:calc(100dvh - 48px);'), '桌面 880px 三栏弹窗 + 24/26px 内边距 + 16px 圆角（壳 border-box，高度帽按视口留边：100dvh−48 含内边距与边框）');
  assert.ok(dom.includes('.zu-cs-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}'), '三栏等宽（minmax(0,1fr)）＋16px 间距');
  assert.ok(dom.includes('@container (max-width:590px){.zu-cs-cards{grid-template-columns:repeat(4,minmax(0,1fr))}'), '两栏降档按容器查询（第三卡居中占中间两轨）');
  assert.ok(dom.includes('@container (max-width:414px){.zu-cs-cards{grid-template-columns:1fr}'), '窄容器单栏');
  assert.ok(dom.includes('@media (max-width:516px){.zu-cs-cards{grid-template-columns:1fr}'), '旧宿主按视口媒体查询近似降为单栏');
  assert.ok(dom.includes('.zu-cs-card-redpacket{--zu-cs-accent:var(--zu-ui-c-danger,var(--color-destructive,#ff8c83))}'), '红包卡强调色走 danger Token（深浅随宿主翻转）');
  assert.ok(dom.includes('.zu-cs-card-contact{--zu-cs-accent:var(--zu-ui-c-success,var(--color-success,#3ccf9a))}') && dom.includes('.zu-cs-card-support{--zu-cs-accent:var(--zu-ui-c-warning,var(--color-warning,#e0ae76))}'), '联系/打赏强调色沿用 success/warning Token');
  assert.ok(dom.includes('.zu-cs-preview[hidden]{display:none}'), '预览层显隐压过 UA（v687 同款教训）');
  assert.equal(dom.indexOf('.zu-cs-enlarged'), -1, '旧放大态样式未复活');
  assert.equal(dom.indexOf('zu-cs-notice'), -1, '致谢区样式已移除');
});
test('v342 mp shell Esc is capture-phase with cleanup removing the same flag', () => {
  const shellSource = extract('    function openMpShell(titleText, bodyHtml) {', '    /* v652 联系与支持弹窗：');
  const cleanupSource = extract('    function cleanupMpModal() {', '    /* 供应商归属');
  const removed = [];
  function makeOvStub() {
    const closeBtn = { addEventListener: () => {} };
    const el = {
      removeCalls: 0, listeners: {}, toggled: null,
      querySelector: sel => sel === '.zu-mp-close' ? closeBtn : null,
      addEventListener: (t, fn) => { el.listeners[t] = fn; },
      remove: () => { el.removeCalls++; },
    };
    el.classList = { toggle: (n, on) => { el.toggled = [n, on]; }, add: () => {} };
    return el;
  }
  const ctx = {
    themeDark: true, mpModal: null, mpModalDispose: null, mpModalThemeSync: null, mpWaiters: [],
    L: (zh, en) => zh, mEsc: s => s,
    document: {
      createElement: () => makeOvStub(),
      body: { appendChild: () => {} },
      keydownCaps: [], keydownBubble: [], removed,
      addEventListener: (t, fn, cap) => { if (t === 'keydown') (cap ? ctx.document.keydownCaps : ctx.document.keydownBubble).push(fn); },
      removeEventListener: (t, fn, cap) => { removed.push([t, fn, !!cap]); },
    },
  };
  ctx.cleanupMpModal = null;   // 占位：VM 脚本内 hoisted 函数声明会覆盖为真实现
  vm.runInNewContext(cleanupSource + '\n' + shellSource + '\nvar ov = openMpShell("联系我", "");', ctx);
  assert.equal(ctx.document.keydownCaps.length, 1, 'Esc 注册在捕获相');
  assert.equal(ctx.document.keydownBubble.length, 0);
  const esc = ctx.document.keydownCaps[0];
  esc({ key: 'a', preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(ctx.ov.removeCalls, 0, '非 Escape 不触发');
  const pd = [], sp = [];
  esc({ key: 'Escape', preventDefault: () => pd.push(1), stopPropagation: () => sp.push(1) });
  assert.equal(ctx.ov.removeCalls, 1, 'Escape 关闭弹窗外壳');
  assert.ok(pd.length && sp.length, 'preventDefault+stopPropagation 截胡面板层 Esc（v342 分层修复）');
  assert.deepEqual(removed, [['keydown', esc, true]], 'cleanup 以同一 capture flag 摘除监听');
  assert.equal(ctx.mpModal, null);
});
/* ---------- v83：万/亿单位开关（默认开、仅中文）+ K/M/B 的 B 档 ---------- */
test('万/亿 preference defaults on, honours only an explicit "0" and round-trips through persist', () => {
  const stateSource = extract('  var LS = {', '  /* ---------- 多实例注册表');
  function boot(stored) {
    const store = Object.assign({}, stored);
    const context = {
      window: {},
      localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    };
    vm.runInNewContext(stateSource, context);
    return { context, store };
  }
  assert.equal(boot({}).context.state.cnNum, 1);
  assert.equal(boot({ 'zusage3.cnNum': '0' }).context.state.cnNum, 0);
  assert.equal(boot({ 'zusage3.cnNum': '1' }).context.state.cnNum, 1);
  assert.equal(boot({ 'zusage3.cnNum': 'false' }).context.state.cnNum, 1);   // 非 "0" 一律视为开启
  const { context, store } = boot({});
  context.state.cnNum = 0;
  vm.runInNewContext('persist();', context);
  assert.equal(store['zusage3.cnNum'], '0');
  context.state.cnNum = 1;
  vm.runInNewContext('persist();', context);
  assert.equal(store['zusage3.cnNum'], '1');
});

test('强制 K/M/B defaults off, honours only an explicit "1" and persists via its own key', () => {
  const stateSource = extract('  var LS = {', '  /* ---------- 多实例注册表');
  function boot(stored) {
    const store = Object.assign({}, stored);
    const context = {
      window: {},
      localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    };
    vm.runInNewContext(stateSource, context);
    return { context, store };
  }
  assert.equal(boot({}).context.state.forceKmb, 0);
  assert.equal(boot({ 'zusage3.forceKmb': '1' }).context.state.forceKmb, 1);
  assert.equal(boot({ 'zusage3.forceKmb': '0' }).context.state.forceKmb, 0);
  assert.equal(boot({ 'zusage3.forceKmb': 'weird' }).context.state.forceKmb, 0);   // 仅显式 "1" 开启
  const { context, store } = boot({});
  context.state.forceKmb = 1;
  vm.runInNewContext('persist();', context);
  assert.equal('zusage3.forceKmb' in store, false);   // 独立持久化：persist 批量写不含该键（同主题键，防多窗口旧快照覆盖）
});

test('fmt renders 万/亿 by default in Chinese and K/M/B when disabled or in English', () => {
  const fmtSource = extract('  function cnUnits() {', '  function ls(') + readOverlayPart('00-ui-c-formatters.js') + extract('    function fmt(n', '    function sec(ms) {');
  const context = { state: { lang: 'zh', cnNum: 1 } };
  const fmt = vm.runInNewContext(fmtSource + '\nfmt;', context);
  const samples = [undefined, 0, 950, 9500, 582500, 1420000, 1e8, 123456789, 999000000, 1e9, 1.5e9];
  assert.deepEqual(samples.map(n => fmt(n)),
    ['0', '0', '950', '9500', '58.25万', '142万', '1亿', '1.23亿', '9.99亿', '10亿', '15亿']);
  const kmb = ['0', '0', '950', '9.5K', '582.5K', '1.42M', '100.00M', '123.46M', '999.00M', '1.00B', '1.50B'];
  context.state.cnNum = 0;
  assert.deepEqual(samples.map(n => fmt(n)), kmb);
  context.state.cnNum = 1;
  context.state.lang = 'en';
  assert.deepEqual(samples.map(n => fmt(n)), kmb);   // 英文界面不展示开关，也不得生效
  context.state.lang = 'zh';
  context.state.forceKmb = 1;
  assert.deepEqual(samples.map(n => fmt(n)), kmb);   // v173：强制 K/M/B 覆盖中文界面与万/亿开关
  delete context.state.forceKmb;
  assert.deepEqual(samples.map(n => fmt(n)), ['0', '0', '950', '9500', '58.25万', '142万', '1亿', '1.23亿', '9.99亿', '10亿', '15亿']);
});

test('force KMB rounds token half boundaries up without changing count or default modes', () => {
  const fmtSource = extract('  function cnUnits() {', '  function ls(') + readOverlayPart('00-ui-c-formatters.js') + extract('    function fmt(n', '    function sec(ms) {');
  const context = { state: { lang: 'zh', cnNum: 1, forceKmb: 1 } };
  const fmt = vm.runInNewContext(fmtSource + '\nfmt;', context);
  const values = [1249, 1250, 1251, 1124999, 1125000, 1125001, 1124999999, 1125000000, 1125000001];
  const expected = ['1.2K', '1.3K', '1.3K', '1.12M', '1.13M', '1.13M', '1.12B', '1.13B', '1.13B'];
  assert.deepEqual(values.map(n => fmt(n)), expected);
  assert.equal(fmt(1250, true), '1250');
  context.state.forceKmb = 0;
  assert.equal(fmt(1250), '1250');
  context.state.cnNum = 0;
  assert.equal(fmt(1250), '1.3K');
  assert.equal(fmt(1125000), '1.13M');
});

test('buildPanel shows the 万/亿 toggle only in Chinese and restores its checked state', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const cnBox = {};
  const context = {
    slot: 0,
    panel: {
      innerHTML: '',
      querySelector: selector => selector === '.zu-settings-body' ? body
        : selector === '.zu-cn-num' ? (context.panel.innerHTML.includes('zu-cn-num') ? cnBox : null)
        : { value: '' },
      querySelectorAll: () => [],
    },
    state: { lang: 'zh', show: {}, ctxOv: '', cnNum: 1 },
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => {}, syncSettingsScroll: () => {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  assert.match(context.panel.innerHTML, /<input type="checkbox" class="zu-cn-num">/);
  assert.match(context.panel.innerHTML, /中文单位（万\/亿）/);
  assert.ok(context.panel.innerHTML.indexOf('zu-cn-num') > context.panel.innerHTML.indexOf('zu-ctxov'));
  assert.ok(context.panel.innerHTML.indexOf('zu-settings-langs') < context.panel.innerHTML.indexOf('状态条样式'));   // 语言选择上移「显示」区顶部、「状态条样式」标题之前
  assert.ok(context.panel.innerHTML.indexOf('zu-settings-langs') < context.panel.innerHTML.indexOf('zu-cn-num'));   // 且先于通用区各行
  assert.equal(cnBox.checked, true);
  context.state.cnNum = 0;
  vm.runInNewContext('buildPanel();', context);
  assert.equal(cnBox.checked, false);
  context.state.lang = 'en';
  vm.runInNewContext('buildPanel();', context);   // 英文：整行不出现，回填守卫不得因控件缺席抛错
  assert.doesNotMatch(context.panel.innerHTML, /zu-cn-num/);
  assert.doesNotMatch(context.panel.innerHTML, /万\/亿/);
});

test('buildPanel generates the force-units toggle in both languages and restores its state', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  for (const lang of ['zh', 'en']) {
    const box = {}, body = { scrollTop: 0 };
    const context = {
      slot: 0,
      panel: {
        innerHTML: '',
        querySelector: selector => selector === '.zu-settings-body' ? body
          : selector === '.zu-force-kmb' ? (context.panel.innerHTML.includes('zu-force-kmb') ? box : null)
          : { value: '' },
        querySelectorAll: () => [],
      },
      state: { lang, show: {}, ctxOv: '', cnNum: 1, forceKmb: 0 },
      L: (zh, en) => lang === 'en' ? en : zh,
      syncUpdate: () => {}, syncSettingsScroll: () => {},
    };
    vm.runInNewContext(buildSource + '\nbuildPanel();', context);
    assert.match(context.panel.innerHTML, /<input type="checkbox" class="zu-force-kmb">/);
    assert.ok(context.panel.innerHTML.includes(lang === 'en' ? 'Force K/M/B units' : '强制 K/M/B 单位'));
    assert.equal(box.checked, false);
    context.state.forceKmb = 1;
    vm.runInNewContext('buildPanel();', context);
    assert.equal(box.checked, true);
  }
});

test('force-units change persists its own key and reloads without changing other preferences', () => {
  const stateSource = extract('  var LS = {', '  /* ---------- 多实例注册表');
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  const store = { 'zusage3.cnNum': '1' };
  let handler, renders = 0;
  const context = {
    window: {}, localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    richTextUnitEpoch: 0, richTextAttempts: {},
    renderAll: () => { renders++; },
  };
  vm.runInNewContext(stateSource + changeSource, context);
  const target = checked => ({ type: 'checkbox', checked, dataset: {}, classList: { contains: name => name === 'zu-force-kmb' } });
  for (const checked of [true, false]) {
    handler({ target: target(checked) });
    assert.equal(store['zusage3.forceKmb'], checked ? '1' : '0');
    assert.equal(context.state.forceKmb, Number(checked));
    assert.equal(context.state.cnNum, 1);
    const reloaded = { window: {}, localStorage: context.localStorage };
    vm.runInNewContext(stateSource, reloaded);
    assert.equal(reloaded.state.forceKmb, Number(checked));
    assert.equal(reloaded.state.cnNum, 1);
  }
  assert.equal(renders, 2);
});

test('force-units affects tokens but not countFmt in either language', () => {
  const fmtSource = extract('  function cnUnits() {', '  function ls(') + readOverlayPart('00-ui-c-formatters.js') + extract('    function fmt(n', '    function sec(ms) {');
  const context = { state: { lang: 'zh', cnNum: 1, forceKmb: 0 } };
  const { fmt, countFmt } = vm.runInNewContext(fmtSource + '\n({ fmt, countFmt });', context);
  for (const lang of ['zh', 'en']) {
    for (const cnNum of [0, 1]) {
      context.state.lang = lang;
      context.state.cnNum = cnNum;
      context.state.forceKmb = 0;
      const baseline = [9500, 582500, 1e9].map(countFmt);
      context.state.forceKmb = 1;
      assert.deepEqual([9500, 582500, 1e9].map(countFmt), baseline);
      assert.deepEqual([9500, 582500, 1e9].map(n => fmt(n)), ['9.5K', '582.5K', '1.00B']);
    }
  }
});

test('syncPanel restores the 万/亿 toggle and tolerates its absence in English', () => {
  const syncSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function syncPanel() {', '    panel.addEventListener("click",');
  const cnBox = {}, kmbBox = {}, ctxov = { value: '' };
  let present = true, updates = 0;
  const context = {
    panel: {
      addEventListener: () => {},   // v350：syncPanel 切片含拖拽监听注册块，桩只需可注册
      querySelectorAll: () => [],
      querySelector: selector => selector === '.zu-cn-num' ? (present ? cnBox : null) : selector === '.zu-force-kmb' ? (present ? kmbBox : null) : selector === '.zu-ctxov' ? ctxov : { value: '' },   // v135：syncPanel 还会回填 .zu-rst-cdh，独立桩避免误写 ctxov
    },
    state: { show: {}, ctxOv: '128000', cnNum: 0, forceKmb: 0 },
    syncUpdate: () => { updates++; },
  };
  vm.runInNewContext(syncSource + '\nsyncPanel();', context);
  assert.equal(cnBox.checked, false);
  assert.equal(kmbBox.checked, false);
  assert.equal(ctxov.value, '128000');
  context.state.cnNum = 1;
  context.state.forceKmb = 1;
  vm.runInNewContext('syncPanel();', context);
  assert.equal(cnBox.checked, true);
  assert.equal(kmbBox.checked, true);
  present = false;
  vm.runInNewContext('syncPanel();', context);
  assert.equal(updates, 3);   // v173：force-kmb 缺席时由 if 守卫跳过，不误写 ctxov
});

test('万/亿 toggle change persists and re-renders without touching display items', () => {
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let handler, saved = 0, renders = 0;
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    state: { ctxOv: '', show: { ctx: 1 }, cnNum: 1 },
    richTextUnitEpoch: 7, richTextAttempts: { t1: 2 },   // v177：epoch 守卫与 forceKmb 同款
    persist: () => { saved++; }, renderAll: () => { renders++; },
  };
  vm.runInNewContext(changeSource, context);
  const target = checked => ({ type: 'checkbox', checked, dataset: {}, classList: { contains: name => name === 'zu-cn-num' } });
  handler({ target: target(false) });
  assert.equal(context.state.cnNum, 0);
  assert.equal(saved, 1);
  assert.equal(renders, 1);
  assert.equal(context.richTextUnitEpoch, 8, 'v177: in-flight old-unit turn-text replies are rejected via epoch bump');
  assert.equal(Object.keys(context.richTextAttempts).length, 0, 'v177: retry budget reset with the epoch');
  assert.deepEqual(context.state.show, { ctx: 1 });   // 必须独立分支：落入 data-k 分支会写 show[undefined]
  handler({ target: target(true) });
  assert.equal(context.state.cnNum, 1);
  assert.equal(saved, 2);
  assert.equal(renders, 2);
  assert.equal(context.richTextUnitEpoch, 9, 'v177: opposite direction bumps again');
  assert.deepEqual(context.state.show, { ctx: 1 });
});

test('cost toggle bumps epoch but keeps cached turn-text (v376)', () => {
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let handler, renders = 0, saved = 0;
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    state: { ctxOv: '', show: { ctx: 1 }, cost: 1 },
    richTextUnitEpoch: 5, richTextAttempts: { t1: 2 },
    richTextCache: { t1: 'RICH_TURN1', t2: 'RICH_TURN2' },
    persist: () => { saved++; }, renderAll: () => { renders++; },
  };
  vm.runInNewContext(changeSource, context);
  const target = checked => ({ type: 'checkbox', checked, dataset: {}, classList: { contains: name => name === 'zu-cost-enable' } });
  handler({ target: target(false) });
  assert.equal(context.state.cost, 0, 'cost toggled off');
  assert.equal(saved, 1);
  assert.equal(renders, 1);
  assert.equal(context.richTextUnitEpoch, 6, 'v376: in-flight old-cost turn-text replies rejected via epoch bump');
  assert.equal(Object.keys(context.richTextAttempts).length, 0, 'retry budget reset with the epoch');
  // v376 回归（复审 MAJOR）：不能清 richTextCache——它覆盖本窗口所有轮，而 turn-text
  // 只能重取当前活跃轮，清缓存会让历史轮永久降级为简化占位（丢 v376 全部格式）。
  assert.deepEqual(context.richTextCache, { t1: 'RICH_TURN1', t2: 'RICH_TURN2' },
    'v376: cached historical turn lines preserved (no regression to simplified placeholder)');
  handler({ target: target(true) });
  assert.equal(context.state.cost, 1);
  assert.equal(context.richTextUnitEpoch, 7, 'opposite direction bumps again');
});

test('language toggle bumps the rich-text unit epoch too (v177: third unit switch)', () => {
  // cnUnits() 依赖 state.lang：zh↔en 翻转 turn-text 的 cn 分量，在途旧单位回复必须被拒
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let handler;
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; }, querySelector: () => ({ focus() {} }) },
    state: { lang: 'zh', ctxOv: '', show: {}, cnNum: 1 },
    richTextUnitEpoch: 3, richTextAttempts: { t9: 1 },
    persist() {}, buildPanel() {}, rebuildExcBubble() {}, renderAll() {},
    gear: { setAttribute() {} },
    L: (zh) => zh,
  };
  vm.runInNewContext(changeSource, context);
  handler({ target: { name: 'zu-lang', value: 'en', type: 'radio', classList: { contains: () => false } } });
  assert.equal(context.state.lang, 'en');
  assert.equal(context.richTextUnitEpoch, 4, 'zh→en flips the cn component of turn-text requests');
  assert.equal(Object.keys(context.richTextAttempts).length, 0);
  handler({ target: { name: 'zu-lang', value: 'en', type: 'radio', classList: { contains: () => false } } });   // 同语言重复触发：不换代号
  assert.equal(context.richTextUnitEpoch, 4);
  handler({ target: { name: 'zu-lang', value: 'zh', type: 'radio', classList: { contains: () => false } } });
  assert.equal(context.richTextUnitEpoch, 5, 'en→zh bumps again');
});

test('the update section goes straight from the buttons to the status line without the retired reinstall prompt', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  for (const lang of ['zh', 'en']) {
    const context = {
      slot: 0,
      panel: {
        innerHTML: '',
        querySelector: selector => selector === '.zu-settings-body' ? body : { value: '' },
        querySelectorAll: () => [],
      },
      state: { lang, show: {}, ctxOv: '', cnNum: 1 },
      L: (zh, en) => lang === 'en' ? en : zh,
      syncUpdate: () => {}, syncSettingsScroll: () => {},
    };
    vm.runInNewContext(buildSource + '\nbuildPanel();', context);
    const html = context.panel.innerHTML;
    /* v95：源码清单的仓库来源改由宿主插件管理器直接更新，v92 的重装口令提示块随之撤下 */
    assert.doesNotMatch(html, /zu-update-fallback|更新zcode 插件|更新装不上/);
    assert.match(html, /zu-update-actions">.*?<\/div><div class="pnote zu-update-status"/s);
  }
});

/* 更新进度条（v89）：用最小 DOM 替身驱动 syncUpdate → syncProgress。 */
function progressHarness(pluginUpdate, lang = 'zh') {
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  /* issue #55 后 PROGRESS_STAGES 的 var 赋值上移到 buildPanel 定义之前（先于 buildPanel()
   * 调用执行），切片区间里只剩函数声明；从新位置补进赋值行，切片其余不变 */
  const stagesSource = extract('    var PROGRESS_STAGES = ', '\n');
  const row = () => {
    const fill = { style: {}, classes: new Set(), classList: { toggle(name, on) { on ? this.owner.add(name) : this.owner.delete(name); } } };
    fill.classList.owner = fill.classes;
    const track = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    const value = { textContent: '' };
    return { fill, track, value, querySelector: s => s === '.zu-progress-fill' ? fill : s === '.zu-progress-track' ? track : value };
  };
  const rows = { download: row(), install: row() };
  const box = { hidden: true, querySelector: s => rows[/data-progress="(\w+)"/.exec(s)[1]] };
  const status = {}, version = {}, controls = {};
  const relaunch = { disabled: false, classList: { toggle: () => {} } };
  const gearDot = { style: {} };
  const context = {
    state: { pluginUpdate, rateLine: true, restartNotice: true },
    panel: { querySelector: s => s === '.zu-update-progress' ? box : s === '.zu-settings-version' ? version
      : s === '.zu-update-status' ? status : s === '[data-update=relaunch]' ? relaunch : (controls[s] ||= { style: {} }) },
    gear: { querySelector: () => gearDot },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null, setItem: () => {} },
    L: (zh, en) => lang === 'en' ? en : zh,
  };
  vm.runInNewContext(stagesSource + '\n' + syncSource + '\nsyncUpdate();', context);
  const read = key => ({ width: rows[key].fill.style.width, active: rows[key].fill.classes.has('active'),
    now: rows[key].track.attrs['aria-valuenow'], text: rows[key].value.textContent });
  return { box, status, context, rows, read, gearDot, relaunch, rerun: () => vm.runInNewContext('syncUpdate();', context) };
}
const base = { supported: true, auto: true, currentVersion: '1.5.0', latestVersion: '1.5.1', channel: 'release' };

test('update source line names the market channel for repository-source catalogs and keeps release/local wording', () => {
  const market = progressHarness({ ...base, phase: 'current', channel: 'market', channelHost: 'github' });
  assert.match(market.status.textContent, /更新来源：GitHub 仓库源码（由插件管理器直接更新）/);
  assert.match(market.status.textContent, / · 市场版本：1\.5\.1/);
  assert.doesNotMatch(market.status.textContent, /Release/);
  const gitcode = progressHarness({ ...base, phase: 'current', channel: 'market', channelHost: 'gitcode' }, 'en');
  assert.match(gitcode.status.textContent, /Update source: GitCode repository source \(updated directly by the plugin manager\)/);
  const release = progressHarness({ ...base, phase: 'current', channelHost: 'github' });
  assert.match(release.status.textContent, /更新来源：GitHub 正式 Release（校验 ZIP 与 SHA256）/);
  const local = progressHarness({ ...base, phase: 'current', channel: 'local' });
  assert.match(local.status.textContent, /更新来源：本地目录市场/);
});

test('checking phase disables both buttons and announces the check in the status line', () => {
  const h = progressHarness({ ...base, phase: 'checking', busy: true });
  assert.match(h.status.textContent, /^正在检查更新…/);
  assert.equal(h.context.panel.querySelector('[data-update=check]').disabled, true);
  assert.equal(h.context.panel.querySelector('[data-update=update]').disabled, true);
  assert.equal(h.box.hidden, true);
});

test('download phase shows byte progress on the download bar and parks the install bar', () => {
  const h = progressHarness({ ...base, phase: 'downloading', busy: true,
    progress: { stage: 'download', loaded: 291040, total: 582080 } });
  assert.match(h.status.textContent, /^正在下载更新…/);
  assert.doesNotMatch(h.status.textContent, /正在检查更新/);
  assert.equal(h.box.hidden, false);
  assert.deepEqual(h.read('download'), { width: '50%', active: true, now: '50', text: '50% · 284 KB / 568 KB' });
  assert.deepEqual(h.read('install'), { width: '0%', active: false, now: '0', text: '等待下载完成' });
  assert.equal(h.context.panel.querySelector('[data-update=update]').disabled, true);   // 下载中不可重复点击
});

test('verify, install and sync stages complete the download bar and advance the install bar', () => {
  const h = progressHarness({ ...base, phase: 'downloading', busy: true, progress: { stage: 'verify' } });
  assert.deepEqual(h.read('download'), { width: '100%', active: false, now: '100', text: '100%' });
  assert.deepEqual(h.read('install'), { width: '15%', active: true, now: '15', text: '校验中' });
  h.context.state.pluginUpdate = { ...base, phase: 'updating', busy: true, progress: { stage: 'install' } };
  h.rerun();
  assert.match(h.status.textContent, /^正在安装更新…/);
  assert.deepEqual(h.read('install'), { width: '55%', active: true, now: '55', text: '安装中' });
  h.context.state.pluginUpdate = { ...base, phase: 'updating', busy: true, progress: { stage: 'sync' } };
  h.rerun();
  assert.deepEqual(h.read('install'), { width: '90%', active: true, now: '90', text: '同步中' });
  assert.equal(h.box.hidden, false);
});

test('progress block hides when the main process sends no progress, after completion, on error and when unsupported', () => {
  for (const update of [
    { ...base, phase: 'updating', busy: true },                       // 旧版主进程：无 progress 字段
    { ...base, phase: 'updated', progress: null },
    { ...base, phase: 'error', error: 'boom', progress: null },
    { ...base, phase: 'available', progress: { stage: 'download', loaded: 1, total: 2 } },   // 非进行中阶段忽略残留
    { ...base, supported: false, phase: 'downloading', progress: { stage: 'download', loaded: 1, total: 2 } },
    null,
  ]) {
    const h = progressHarness(update);
    assert.equal(h.box.hidden, true, JSON.stringify(update));
  }
  const old = progressHarness({ ...base, phase: 'updating', busy: true });
  assert.match(old.status.textContent, /^正在安装更新…/);   // 文案仍正常，只是没有进度条
});

test('progress labels and byte units localize', () => {
  const h = progressHarness({ ...base, phase: 'downloading', busy: true,
    progress: { stage: 'download', loaded: 1572864, total: 2097152 } }, 'en');
  assert.match(h.status.textContent, /^Downloading update…/);
  assert.deepEqual(h.read('download'), { width: '75%', active: true, now: '75', text: '75% · 1.5 MB / 2.0 MB' });
  assert.equal(h.read('install').text, 'Waiting for download');
  const unknown = progressHarness({ ...base, phase: 'downloading', busy: true, progress: { stage: 'download', loaded: 512 } });
  assert.deepEqual(unknown.read('download'), { width: '0%', active: true, now: '0', text: '512 B' });   // 无 total 时只报已下载字节
});

test('update source line names the host: GitHub, GitCode or the local directory', () => {
  const h = progressHarness({ ...base, phase: 'idle' });
  assert.match(h.status.textContent, /更新来源：GitHub 正式 Release/);
  h.context.state.pluginUpdate = { ...base, phase: 'idle', channelHost: 'gitcode' };
  h.rerun();
  assert.match(h.status.textContent, /更新来源：GitCode 正式 Release（校验 ZIP 与 SHA256）/);
  h.context.state.pluginUpdate = { ...base, phase: 'idle', channel: 'local' };
  h.rerun();
  assert.match(h.status.textContent, /更新来源：本地目录市场/);
  const en = progressHarness({ ...base, phase: 'idle', channelHost: 'gitcode' }, 'en');
  assert.match(en.status.textContent, /stable GitCode Release/);
});

/* ---------- v100：设置面板分区导航（ZCode 设置侧栏同款） ---------- */
function buildHarness(state) {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const context = {
    slot: 0,
    panel: { innerHTML: '', querySelector: () => body, querySelectorAll: () => [] },
    state: Object.assign({ lang: 'zh', show: {}, ctxOv: '' }, state),
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => { }, syncSettingsScroll: () => { },
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  return context;
}

test('settings nav groups sections under three captions with the active state inline', () => {
  const html = buildHarness({ settingsSec: 'quota' }).panel.innerHTML;
  assert.match(html, /class="zu-settings-nav" aria-label="设置分区"/);
  for (const cap of ['>基础</div>', '>数据与统计</div>', '>维护</div>']) assert.ok(html.includes(cap), cap);
  assert.match(html, /data-sec="quota" aria-current="page" title="套餐额度"/);
  assert.match(html, /<section class="zu-settings-section" data-sec="quota">/);
  assert.ok(html.includes('<section class="zu-settings-section" data-sec="display" hidden>'));
  assert.ok(html.includes('<section class="zu-settings-section" data-sec="about" hidden>'));
  const en = buildHarness({ settingsSec: 'quota', lang: 'en' }).panel.innerHTML;
  assert.match(en, /aria-label="Settings sections"/);
  assert.match(en, /data-sec="quota" aria-current="page" title="Plan quota"/);
  assert.match(en, /<span class="zu-nav-label">Plan quota<\/span>/);
});

test('an unknown stored section falls back to the first section instead of a blank panel', () => {
  const html = buildHarness({ settingsSec: 'nope' }).panel.innerHTML;
  assert.match(html, /data-sec="display" aria-current="page" title="状态条显示"/);
  assert.ok(html.includes('<section class="zu-settings-section" data-sec="display">'));
  assert.ok(html.includes('<section class="zu-settings-section" data-sec="quota" hidden>'));
});

test('nav clicks switch the visible section through the delegated handler, persist and reset scroll', () => {
  const clickSource = extract('    function updFingerprint(u) {', '    function syncPanel() {')   // v208 含 handler 委托的 activateSettingsSec
    + '\n' + extract('    panel.addEventListener("click",', '    gear.addEventListener("click"');
  let handler;
  const ids = ['display', 'general', 'stats', 'quota', 'update', 'about'];
  const mk = id => ({
    id, hidden: true, cur: false, dataset: { sec: id },
    getAttribute: k => (k === 'data-sec' ? id : null),
    setAttribute(k) { if (k === 'aria-current') this.cur = true; },
    removeAttribute(k) { if (k === 'aria-current') this.cur = false; },
    hasAttribute: function (k) { return k === 'aria-current' && this.cur; },
  });
  const sections = ids.map(id => { const o = mk(id); o.hidden = id !== 'display'; return o; });
  const items = ids.map(id => { const o = mk(id); o.cur = id === 'display'; return o; });
  const body = { scrollTop: 250 };
  const context = {
    panel: {
      addEventListener: (_, fn) => { handler = fn; },
      classList: { remove() { }, toggle() { } },
      querySelectorAll: sel => (sel === '.zu-navitem' ? items : sections),
      querySelector: () => body,
    },
    state: { settingsSec: 'display' },
    persist: () => { context.saved = (context.saved || 0) + 1; },
    syncSettingsScroll: () => { context.synced = (context.synced || 0) + 1; },
    activeSettingsSec: () => context.state.settingsSec,
  };
  vm.runInNewContext(clickSource, context);
  const quota = items[3];
  handler({ target: { closest: sel => (sel === '.zu-navitem' ? quota : null) } });
  assert.equal(context.state.settingsSec, 'quota');
  assert.equal(context.saved, 1);
  assert.deepEqual(sections.map(s => !s.hidden), [false, false, false, true, false, false]);
  assert.deepEqual(items.map(b => b.cur), [false, false, false, true, false, false]);
  assert.equal(body.scrollTop, 0);
  assert.equal(context.synced, 1);
  handler({ target: { closest: sel => (sel === '.zu-navitem' ? quota : null) } });   // 重复点击当前分区：不重置滚动
  assert.equal(body.scrollTop, 0);
  assert.equal(context.synced, 1);
});

test('active section persists through LS and restores on boot', () => {
  const stateSource = extract('  var LS = {', '  /* ---------- 多实例注册表');
  function boot(stored) {
    const store = Object.assign({}, stored);
    const context = {
      window: {},
      localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    };
    vm.runInNewContext(stateSource, context);
    return { context, store };
  }
  assert.equal(boot({}).context.state.settingsSec, 'display');
  assert.equal(boot({ 'zusage3.sec': 'quota' }).context.state.settingsSec, 'quota');
  const { context, store } = boot({ });
  context.state.settingsSec = 'update';
  vm.runInNewContext('persist();', context);
  assert.equal(store['zusage3.sec'], 'update');
});

test('v563 three-tier nav breakpoints switch accurately at 540px and 760px (replacing old 620px threshold)', () => {
  function navState(width) {
    const body = { scrollHeight: 900, clientHeight: 400, scrollTop: 0 };
    const classes = {};
    const panel = {
      offsetWidth: width,
      querySelector: selector => selector === '.zu-settings-body' ? body : null,
      classList: {
        contains: name => !!classes[name],
        toggle: (name, on) => { classes[name] = !!on; },
      },
    };
    vm.runInNewContext(scrollSource + '\nsyncSettingsScroll();', { panel });
    return { icons: !!classes['zu-nav-icons'], compact: !!classes['zu-nav-compact'] };
  }
  assert.deepEqual(navState(539), { icons: true, compact: false }, 'P=539 → 52px icon rail');
  assert.deepEqual(navState(540), { icons: false, compact: true }, 'P=540 → 180px compact nav');
  assert.deepEqual(navState(620), { icons: false, compact: true }, 'P=620 → compact nav (old 620px icon threshold gone)');
  assert.deepEqual(navState(759), { icons: false, compact: true }, 'P=759 → 180px compact nav');
  assert.deepEqual(navState(760), { icons: false, compact: false }, 'P=760 → 208px standard nav');
  assert.deepEqual(navState(920), { icons: false, compact: false }, 'P=920 → 208px standard nav');
  assert.deepEqual(navState(undefined), { icons: false, compact: false }, '未挂载/存根环境：保持展开，不误收');
});

test('settings keyboard handling supports Escape and nav arrow movement', () => {
  const kbSource = extract('    var previousPanelFocus = null;', '    buildPanel();');
  const buttons = [{ focus() { active = this; } }, { focus() { active = this; } }];
  let active = buttons[0], keydown, opened = true, modal = 'true', expanded = 'true';
  let focusTarget = null;
  const panel = {
    classList: { remove() { opened = false; } },
    setAttribute(name, value) { if (name === 'aria-modal') modal = value; },
    querySelector: () => ({ querySelectorAll: () => buttons }),
    addEventListener(type, fn) { if (type === 'keydown') keydown = fn; },
  };
  const gear = { setAttribute(name, value) { if (name === 'aria-expanded') expanded = value; }, focus() { focusTarget = this; } };
  const previousPanelFocus = null;
  const document = { activeElement: active };
  const context = { panel, gear, document, previousPanelFocus, closeSettings: undefined, Array, inactive: () => false,
    syncSettingsScroll() {} };
  vm.runInNewContext(kbSource + '\n', context);
  keydown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} });
  assert.equal(active, buttons[1]);
  keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(opened, false);
  assert.equal(modal, 'false');
  assert.equal(expanded, 'false');
});

test('v563 settings panel never locks inline height when resized from narrow/short back to full viewport', () => {
  const values = {};
  let syncs = 0;
  const panel = {
    offsetWidth: 480,
    classList: { contains: () => true },
    style: {
      height: '332px', width: '480px', left: '10px', top: '40px',
      getPropertyValue: k => values[k] || '',
      setProperty: (k, v) => { values[k] = v; },
      removeProperty: k => { delete values[k]; },
    },
  };
  const context = {
    panel,
    zuSettingsCoord: { detectTitlebarSafe: () => 48 },
    syncSettingsScroll: () => { syncs++; },
  };
  vm.runInNewContext(viewportSource + '\nsyncSettingsViewport();', context);
  assert.equal(panel.style.height, '', '缩小后再扩大不保留旧内联高度锁');
  assert.equal(panel.style.width, '', '不保留旧内联宽度');
  assert.equal(values['--zu-set-titlebar'], '48px');
  assert.equal(syncs, 1);
});

/* ---------- v136 编辑项目弹窗完整路径（项目完整路径开关） ---------- */

test('the full-path rule is stylesheet-gated by data-zusage-pp and reads the row title', () => {
  // 规则挂在条样式表内：attr(title) 取每行各自完整路径，.truncate 限定本地行（fixedFolder 行 break-all 排除防重复）
  // 属性值必须带引号：CSS 属性选择器的未加引号值不能是数字（[pp=1] 会被整条丢弃，Chrome 实测）
  assert.match(source, /'\[data-zusage-pp="1"\] \[data-testid=virtual-project-root-name\]\.truncate::after\{content:attr\(title\);' \+/);
  // 用户规格：长路径自动换行不做省略号——宿主 truncate 的 nowrap 会继承进伪元素，必须显式恢复
  assert.ok(source.includes('"display:block;white-space:normal;word-break:break-all;" +'));
  const ruleText = unwrapTokens(source).match(/'\[data-zusage-pp="1"\][^]*?#8791a3\)\}" \+/)[0];   // Token 包装规范化
  assert.ok(!ruleText.includes('text-overflow'), 'rule must wrap, not ellipsize');
  assert.ok(source.includes('"font-size:var(--text-ui-sm,calc(var(--ui-font-size,14px) - 2px));line-height:1.45;" +'));
  assert.ok(unwrapTokens(source).includes('"color:var(--color-foreground-subtle,#8791a3)}" +'));   // Token 包装规范化
  // testid 出现处 = 样式表字符串 2 处（v136 路径行 + v137 cursor 规则）+ v137 点击委托 closest 选择器 1 处，无 DOM 创建/观察器
  assert.equal(source.split('virtual-project-root-name').length - 1, 3);
});

test('applyProjPath gates the path display on <html> and tolerates hostile documents', () => {
  const ppSource = source.match(/  function applyProjPath\(\) \{[\s\S]*?\n  \}/)[0];
  const attrs = {};
  const document = {
    documentElement: {
      setAttribute: (k, v) => { attrs[k] = v; },
      removeAttribute: k => { delete attrs[k]; },
    },
  };
  const context = { state: { projPath: 1 }, document };
  vm.runInNewContext(ppSource + '\napplyProjPath();', context);
  assert.equal(attrs['data-zusage-pp'], '1');
  context.state.projPath = 0;
  vm.runInNewContext('applyProjPath();', context);
  assert.ok(!('data-zusage-pp' in attrs));
  const broken = { state: { projPath: 1 }, document: null };
  vm.runInNewContext(ppSource + '\napplyProjPath();', broken);   // document 不可用时不抛
});

test('buildPanel shows the full-path toggle in both languages and restores its checked state', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const ppBox = {};
  const context = {
    slot: 0,
    panel: {
      innerHTML: '',
      querySelector: selector => selector === '.zu-settings-body' ? body
        : selector === '.zu-pp-enable' ? (context.panel.innerHTML.includes('zu-pp-enable') ? ppBox : null)
        : { value: '' },
      querySelectorAll: () => [],
    },
    state: { lang: 'zh', show: {}, ctxOv: '', cnNum: 1, projPath: 1 },
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => {}, syncSettingsScroll: () => {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  assert.match(context.panel.innerHTML, /<input type="checkbox" class="zu-pp-enable">/);
  assert.match(context.panel.innerHTML, /项目完整路径/);
  assert.ok(context.panel.innerHTML.indexOf('zu-pp-enable') > context.panel.innerHTML.indexOf('zu-cn-num'));
  assert.ok(context.panel.innerHTML.indexOf('zu-settings-langs') < context.panel.innerHTML.indexOf('zu-pp-enable'));   // 语言选择已上移「显示」区，先于通用区各行
  assert.equal(ppBox.checked, true);
  context.state.projPath = 0;
  vm.runInNewContext('buildPanel();', context);
  assert.equal(ppBox.checked, false);
  context.state.lang = 'en';
  vm.runInNewContext('buildPanel();', context);   // 英文：开关照常出现，不依赖中文单位行
  assert.match(context.panel.innerHTML, /Full project paths/);
  assert.equal(ppBox.checked, false);
});

test('buildPanel places the prompt-enhance toggle once, before its configuration form in both languages', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  for (const lang of ['zh', 'en']) {
    const context = {
      slot: 0,
      panel: { innerHTML: '', querySelector: () => ({ value: '' }), querySelectorAll: () => [] },
      state: { lang, show: {}, ctxOv: '', settingsSec: 'enhance-provider' },
      L: (zh, en) => lang === 'en' ? en : zh,
      syncUpdate: () => {}, syncSettingsScroll: () => {},
    };
    vm.runInNewContext(buildSource + '\nbuildPanel();', context);
    const html = context.panel.innerHTML;
    const enhancement = html.match(/<section[^>]*data-sec="enhance-provider"[^>]*>([\s\S]*?)<\/section>/)?.[1];
    const stats = html.match(/<section[^>]*data-sec="stats"[^>]*>([\s\S]*?)<\/section>/)?.[1];
    assert.equal((html.match(/<input[^>]*class="zu-enhance-toggle"/g) || []).length, 1);
    assert.match(enhancement, /class="cap"[^>]*>[^<]+<\/div>[\s\S]*class="zu-enhance-toggle"[\s\S]*class="zu-ep"/);
    assert.match(enhancement, lang === 'en' ? /Prompt enhance button/ : /增强提示词按钮/);
    assert.doesNotMatch(stats, /zu-enhance-toggle/);
  }
});

test('a main-process push updates the open enhancement controls without replacing the form', () => {
  const updateSource = extract('  window.__zusagePluginUpdate =', '  /* 工作区身份来自当前会话节点');
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const toggle = { checked: true }, run = { disabled: false }, draft = { value: 'unsaved' };
  const controls = { '.zu-enhance-toggle': toggle, '.zu-ep-test-run': run, '.zu-ep-test-draft': draft };
  const context = {
    window: {}, stale: () => false, scanRateLines: () => {},
    state: { pluginUpdate: { enhanceEnabled: true }, enhanceEnabled: true },
    epTest: { id: '' },
    gear: { querySelector: () => null },
    panel: {
      innerHTML: 'existing form',
      querySelector: sel => (controls[sel] ||= { style: {}, classList: { toggle() {} } }),
    },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null },
    L: zh => zh,
  };
  vm.runInNewContext(`${updateSource}\n${syncSource}\nvar instances = [{ syncUpdate }];`, context);
  context.window.__zusagePluginUpdate({ enhanceEnabled: false });
  assert.equal(toggle.checked, false);
  assert.equal(run.disabled, true);
  assert.equal(draft.value, 'unsaved');
  assert.equal(context.panel.innerHTML, 'existing form');
  context.window.__zusagePluginUpdate({ enhanceEnabled: true });
  assert.equal(toggle.checked, true);
  assert.equal(run.disabled, false);
  context.epTest.id = 'in-flight';
  context.window.__zusagePluginUpdate({ enhanceEnabled: true, phase: 'idle' });
  assert.equal(run.disabled, true, 'a push must not re-enable a running test');
});

test('enhancement switch waits for save and keeps the last broadcast value on failure or timeout', () => {
  const controlsSource = extract('    function canStartEnhanceTest() {', '    function syncUpdate() {');
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  const toggle = { type: 'checkbox', checked: false, dataset: {}, classList: { contains: n => n === 'zu-enhance-toggle' } };
  const run = { disabled: false };
  const requests = [], feedback = [], timers = new Map(), forgotten = [];
  let change, peerSyncs = 0, seq = 0;
  const context = {
    state: { enhanceEnabled: true },
    instances: [{ syncUpdate: () => { peerSyncs++; } }],
    panel: {
      addEventListener: (_, fn) => { change = fn; },
      querySelector: sel => sel === '.zu-enhance-toggle' ? toggle : sel === '.zu-ep-test-run' ? run : null,
    },
    inactive: () => false, stale: () => false,
    showSettingsFeedback: (...args) => feedback.push(args),
    pluginRequest(action, enabled, done) {
      assert.equal(action, 'enhance');
      requests.push({ enabled, done });
      return 'save-' + requests.length;
    },
    forgetPluginRequest: id => forgotten.push(id),
    setTimeout(fn) { timers.set(++seq, fn); return seq; },
    clearTimeout: id => timers.delete(id),
  };
  vm.runInNewContext(controlsSource + '\n' + changeSource, context);
  change({ target: toggle });
  assert.equal(requests[0].enabled, false);
  assert.equal(context.state.enhanceEnabled, true, 'the toolbar keeps its confirmed value');
  assert.equal(toggle.disabled, true);
  assert.equal(run.disabled, true);
  toggle.checked = true;
  change({ target: toggle });
  assert.equal(requests.length, 1, 'duplicate writes are rejected while saving');
  assert.equal(toggle.checked, false);
  requests[0].done({ ok: false });
  assert.equal(toggle.checked, true);
  assert.equal(run.disabled, false);
  assert.equal(timers.size, 0);
  assert.equal(peerSyncs, 2);

  toggle.checked = false;
  change({ target: toggle });
  context.state.enhanceEnabled = false;   // confirmed concurrently by the main process
  timers.get(2)();
  assert.deepEqual(forgotten, ['save-1', 'save-2']);
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.checked, false);
  assert.equal(run.disabled, true);

  toggle.checked = true;
  change({ target: toggle });
  requests[1].done({ ok: false });   // a late result must not unlock the new request
  assert.equal(toggle.disabled, true);
  context.state.enhanceEnabled = true;
  requests[2].done({ ok: true });
  assert.deepEqual(feedback.at(-1), [false, false]);
  assert.equal(toggle.checked, true);
  assert.equal(run.disabled, false);
  assert.equal(timers.size, 0);

  context.stale = () => true;   // a stale closure must not settle the save at all
  toggle.checked = false;
  change({ target: toggle });
  const feedbackLenAtStale = feedback.length, forgottenLenAtStale = forgotten.length;
  requests[3].done({ ok: true });
  assert.equal(feedback.length, feedbackLenAtStale, 'a stale closure must not surface feedback');
  assert.equal(timers.size, 1, 'the stale closure must not clear the pending timer');
  assert.equal(toggle.disabled, true);
  assert.equal(forgotten.length, forgottenLenAtStale, 'the stale closure must not forget the in-flight id');
  context.stale = () => false;
  requests[3].done({ ok: true });   // the same receipt settles once the generation check passes
  assert.equal(toggle.disabled, false);
  assert.equal(timers.size, 0);
  assert.deepEqual(forgotten.at(-1), 'save-4');

  context.inactive = () => true;   // an inactive panel settles silently
  toggle.checked = false;
  change({ target: toggle });
  const feedbackLenAtInactive = feedback.length;
  requests[4].done({ ok: false });
  assert.equal(feedback.length, feedbackLenAtInactive, 'an inactive panel suppresses feedback');
  assert.equal(timers.size, 0);
  assert.deepEqual(forgotten.at(-1), 'save-5');
  context.inactive = () => false;

  context.mobileMode = true;
  change({ target: toggle });
  assert.equal(requests.length, 5, 'the mobile page cannot submit this setting');
  assert.equal(toggle.disabled, true);
  assert.equal(run.disabled, true);
});

test('disposeOverlay clears a pending enhancement save timer before the regular teardown', () => {
  const disposeSource = sliceOverlay('  function disposeOverlay() {', '  window.__zusageDispose = disposeOverlay;',
    { file: 'src/overlay/03-deterministic-turns-and-verbs.js' });
  const cleared = [];
  let chipDisarms = 0;
  const context = {
    disposed: false,
    state: { enhancePending: { enabled: false, timer: 7, id: 'save-x' } },
    pluginRequestCallbacks: null,
    bootTimer: 1, coordinatorTimer: 2, quotaSelectionsSig: 'x',
    instances: [],
    clearTimeout: id => cleared.push(['t', id]),
    clearInterval: id => cleared.push(['i', id]),
    pluginRequest() { return ''; },
    cleanupRateTip() {}, cleanupGitTip() {}, closeEnhanceHistoryFull() {}, hideSubTip() {},
    mpModalDispose: null, cleanupDeterministic() {},
    document: { removeEventListener() {} },
    subTipDocOver: () => {}, subTipDocOut: () => {},
    zuChipHoverDisarm: () => { chipDisarms++; },   // v440：chip 悬停门槛单槽撤排程（01 分片模块级，dispose 切片作自由变量桩；v440 起断言确实被调）
    subTip: { parentElement: null },
    window: {},
  };
  vm.runInNewContext(disposeSource + '\ndisposeOverlay();', context);
  assert.deepEqual(cleared.slice(0, 2), [['t', 7], ['t', 1]], 'the pending save timer clears first, then bootTimer');
  assert.equal(chipDisarms, 1, 'dispose 撤 chip 悬停门槛单槽（v440 review 行为级补防）');
  assert.equal(context.state.enhancePending, null);
  assert.equal(context.disposed, true);
  const len = cleared.length;
  vm.runInNewContext('disposeOverlay();', context);
  assert.equal(cleared.length, len, 'a second dispose is a no-op');
});

test('syncPanel restores the full-path toggle and tolerates its absence', () => {
  const syncSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function syncPanel() {', '    panel.addEventListener("click",');
  const ppBox = {}, ctxov = { value: '' };
  let present = true, updates = 0;
  const context = {
    panel: {
      addEventListener: () => {},   // v350：syncPanel 切片含拖拽监听注册块，桩只需可注册
      querySelectorAll: () => [],
      querySelector: selector => selector === '.zu-pp-enable' ? (present ? ppBox : null) : selector === '.zu-ctxov' ? ctxov : { value: '' },
    },
    state: { show: {}, ctxOv: '', cnNum: 1, projPath: 0 },
    syncUpdate: () => { updates++; },
  };
  vm.runInNewContext(syncSource + '\nsyncPanel();', context);
  assert.equal(ppBox.checked, false);
  context.state.projPath = 1;
  vm.runInNewContext('syncPanel();', context);
  assert.equal(ppBox.checked, true);
  present = false;
  vm.runInNewContext('syncPanel();', context);
  assert.equal(updates, 3);
});

test('full-path toggle persists and flips the gate without re-rendering or touching display items', () => {
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let handler, saved = 0, gates = 0, renders = 0;
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    state: { ctxOv: '', show: { ctx: 1 }, projPath: 1 },
    persist: () => { saved++; },
    applyProjPath: () => { gates++; },
    renderAll: () => { renders++; },
  };
  vm.runInNewContext(changeSource, context);
  const target = checked => ({ type: 'checkbox', checked, dataset: {}, classList: { contains: name => name === 'zu-pp-enable' } });
  handler({ target: target(false) });
  assert.equal(context.state.projPath, 0);
  assert.equal(saved, 1);
  assert.equal(gates, 1);
  assert.equal(renders, 0);   // 纯 CSS 门控即时生效，无需 renderAll
  assert.deepEqual(context.state.show, { ctx: 1 });   // 必须独立分支：落入 data-k 分支会写 show[undefined]
  handler({ target: target(true) });
  assert.equal(context.state.projPath, 1);
  assert.equal(saved, 2);
  assert.equal(gates, 2);
});

test('context-button-enhancement toggle persists and re-renders without touching display items', () => {
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let handler, saved = 0, renders = 0;
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    state: { ctxOv: '', show: { ctx: 1 }, projPath: 1, ctxEnh: 1 },
    persist: () => { saved++; },
    applyProjPath: () => {},
    renderAll: () => { renders++; },
  };
  vm.runInNewContext(changeSource, context);
  const target = checked => ({ type: 'checkbox', checked, dataset: {}, classList: { contains: name => name === 'zu-ctx-enh' } });
  handler({ target: target(false) });
  assert.equal(context.state.ctxEnh, 0);
  assert.equal(saved, 1);
  assert.equal(renders, 1);   // 按钮形态切换走 render 对账（增强改写的是 DOM 属性，非纯 CSS 门控）
  assert.deepEqual(context.state.show, { ctx: 1 });   // 独立分支：落入 data-k 分支会写 show[undefined]
  handler({ target: target(true) });
  assert.equal(context.state.ctxEnh, 1);
  assert.equal(saved, 2);
  assert.equal(renders, 2);
});

test('compact-context-button toggle persists and re-syncs the popup, closing a stray dialog', () => {
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let handler, saved = 0, syncs = 0, closed = 0;
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    state: { ctxOv: '', show: { ctx: 1 }, projPath: 1, ctxEnh: 1, ctxCpt: 1 },
    persist: () => { saved++; },
    applyProjPath: () => {},
    renderAll: () => {},
    compactDlg: null,
    closeCompactDlg: () => { closed++; },
    syncCompactBtn: () => { syncs++; },
  };
  vm.runInNewContext(changeSource, context);
  const target = checked => ({ type: 'checkbox', checked, dataset: {}, classList: { contains: name => name === 'zu-cpt-btn' } });
  handler({ target: target(false) });
  assert.equal(context.state.ctxCpt, 0);
  assert.equal(saved, 1);
  assert.equal(syncs, 1, '摘除弹层内按钮走同一 syncCompactBtn 对账');
  assert.equal(closed, 0, '确认框不存在时不触发关闭');
  assert.deepEqual(context.state.show, { ctx: 1 });   // 独立分支：不落入 data-k 写 show[undefined]
  context.compactDlg = {};   // 兜底：确认框开着时关闭开关（实际被遮罩挡住进不到设置）
  handler({ target: target(false) });
  assert.equal(closed, 1, '开着确认框时兜底收起');
  handler({ target: target(true) });
  assert.equal(context.state.ctxCpt, 1);
  assert.equal(saved, 3);
  assert.equal(syncs, 3);
  assert.equal(closed, 1, '开启方向不触发关闭');
});

test('context-breakdown-details toggle persists, hides the tip when turned off, and re-syncs the popup', () => {
  const changeSource = extract('    panel.addEventListener("change",', '    listenGlobal(document, "mousedown",');
  let handler, saved = 0, syncs = 0, hidden = 0;
  const context = {
    panel: { addEventListener: (_, fn) => { handler = fn; } },
    state: { ctxOv: '', show: { ctx: 1 }, projPath: 1, ctxEnh: 1, ctxBkd: 1, ctxCpt: 1 },
    persist: () => { saved++; },
    applyProjPath: () => {},
    renderAll: () => {},
    hideCtxBkdTip: () => { hidden++; },
    syncCompactBtn: () => { syncs++; },
  };
  vm.runInNewContext(changeSource, context);
  const target = checked => ({ type: 'checkbox', checked, dataset: {}, classList: { contains: name => name === 'zu-ctx-bkd' } });
  handler({ target: target(false) });
  assert.equal(context.state.ctxBkd, 0);
  assert.equal(saved, 1);
  assert.equal(hidden, 1, '关闭时收起分项说明气泡');
  assert.equal(syncs, 1, '直调 syncCompactBtn 摘除已注入节点');
  assert.deepEqual(context.state.show, { ctx: 1 });
  handler({ target: target(true) });
  assert.equal(context.state.ctxBkd, 1);
  assert.equal(saved, 2);
  assert.equal(hidden, 1, '开启方向不调 hideCtxBkdTip');
  assert.equal(syncs, 2);
});

/* ---------- v137 点击源文件夹行在文件管理器中打开 ---------- */

function extractProjClickBlock() {
  const m = source.match(/  \/\* v137 点击源文件夹行[\s\S]*?\n  try \{/);
  assert.ok(m, 'v137 block missing');
  return m[0].replace(/\n  try \{$/, '');
}

test('projFileUrl builds file URLs for POSIX, Windows drives and UNC shares', () => {
  const context = { state: { projPath: 1 }, window: {}, document: { querySelector: () => null }, __args: [], __out: null };
  context.__args = ['/Users/a b/c#d?', 'C:\\work\\demo app', '\\\\srv\\share\\x', '/plain/path'];
  vm.runInNewContext(extractProjClickBlock() + '\n__out = __args.map(projFileUrl);', context);
  assert.deepEqual(context.__out, [
    'file:///Users/a%20b/c%23d%3F',
    'file:///C:/work/demo%20app',
    'file://srv/share/x',
    'file:///plain/path',
  ]);
});

test('openProjFolder prefers openInFileManager then falls back over the raw path', () => {
  const block = extractProjClickBlock();
  const calls = (zc) => {
    const context = { state: { projPath: 1 }, window: { zcode: zc }, document: { querySelector: () => null }, zuFeatureEnabled: () => true };
    vm.runInNewContext(block + '\nopenProjFolder("/a b/c");', context);
    return zc;
  };
  calls({ openInFileManager: p => calls.got = ['fm', p] });
  assert.deepEqual(calls.got, ['fm', '/a b/c']);
  calls({ openExternalFile: p => calls.got = ['file', p] });
  assert.deepEqual(calls.got, ['file', '/a b/c']);
  calls({ openExternal: u => calls.got = ['ext', u] });
  assert.deepEqual(calls.got, ['ext', 'file:///a%20b/c']);
  const bare = { state: { projPath: 1 }, window: {}, document: { querySelector: () => null }, zuFeatureEnabled: () => true };
  vm.runInNewContext(block + '\nopenProjFolder("/x");', bare);   // 无桥不抛（静默忽略）
  const broken = { state: { projPath: 1 }, window: { zcode: { openInFileManager: () => { throw new Error('x'); } } }, document: { querySelector: () => null }, zuFeatureEnabled: () => true };
  vm.runInNewContext(block + '\nopenProjFolder("/x");', broken);   // 桥抛错不外冒
});

test('folder-row clicks open the file manager with gates: toggle, button, remote editor and dedup', () => {
  const block = extractProjClickBlock();
  const make = ({ projPath = 1, remote = false } = {}) => {
    const opened = [];
    const ctx = vm.createContext({
      state: { projPath },
      window: { zcode: { openInFileManager: p => opened.push(p) } },
      document: { querySelector: () => (remote ? {} : null) },
      zuFeatureEnabled: () => true,
      Date,
    });
    vm.runInContext(block, ctx);   // 去重状态（projOpenAt/projOpenPath）须在同一 context 内跨点击延续
    const click = (button = 0, path = '/some/dir') => {
      ctx.__b = button;
      ctx.__t = { closest: sel => (sel === '[data-testid=virtual-project-root-name].truncate' ? { getAttribute: () => path } : null) };
      vm.runInContext('onProjRowClick({ button: __b, target: __t });', ctx);
    };
    return { opened, click };
  };
  const t = make();
  t.click();
  assert.deepEqual(t.opened, ['/some/dir']);
  t.click();                        // 500ms 内同路径（多实例重复委托）去重
  assert.equal(t.opened.length, 1);
  t.click(1);                       // 非左键不响应
  assert.equal(t.opened.length, 1);
  t.click(0, '/other/dir');         // 不同路径不受去重限制
  assert.deepEqual(t.opened, ['/some/dir', '/other/dir']);
  const off = make({ projPath: 0 });
  off.click();
  assert.deepEqual(off.opened, []);
  const remote = make({ remote: true });
  remote.click();
  assert.deepEqual(remote.opened, []);   // 远程项目编辑器：路径属于远端机器
});

test('the click delegate is bound per instance with the pointer cursor gated by data-zusage-pp', () => {
  assert.match(source, /listenGlobal\(document, "click", onProjRowClick\);/);
  assert.match(source, /data-zusage-pp=\\"1\\"\] \[data-testid=virtual-project-root-name\]\.truncate\{cursor:pointer\}/);
});

/* ---------- v146：状态条样式第三档 compact（zusage3.theme 读取与归一持久化） ---------- */
test('compact theme: stored value is read on boot, normalized on write, and persisted via setBarTheme', () => {
  const stateSource = extract('  var LS = {', '  /* ---------- 多实例注册表');
  const themeFnSource = extract('  function setBarTheme(', '  var remoteCache = {};');
  function boot(stored) {
    const store = Object.assign({}, stored);
    const context = {
      window: {},
      localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    };
    vm.runInNewContext(stateSource, context);
    return { context, store };
  }
  assert.equal(boot({}).context.state.theme, 'default');
  assert.equal(boot({ 'zusage3.theme': 'compact' }).context.state.theme, 'compact');
  assert.equal(boot({ 'zusage3.theme': 'pill' }).context.state.theme, 'pill');
  assert.equal(boot({ 'zusage3.theme': 'bogus' }).context.state.theme, 'default');   // 非法值回退 default
  const store = {};
  const applied = [];
  const ctx = {
    state: { theme: 'default' }, LS: { theme: 'zusage3.theme' },
    lsSet: (k, v) => { store[k] = v; },
    instances: [{ applyBarTheme: () => applied.push(1) }],
  };
  vm.runInNewContext(themeFnSource + '\nsetBarTheme("compact");', ctx);
  assert.equal(ctx.state.theme, 'compact');
  assert.equal(store['zusage3.theme'], 'compact');
  assert.equal(applied.length, 1, 'every instance reapplies the theme');
  vm.runInNewContext('setBarTheme("weird");', ctx);
  assert.equal(ctx.state.theme, 'default');
  assert.equal(store['zusage3.theme'], 'default');
  vm.runInNewContext('setBarTheme("pill");', ctx);
  assert.equal(ctx.state.theme, 'pill');
});

/* ---------- v225：六格全关自动转精简（边缘触发/来源主题恢复/手动接管解除） ---------- */
test('auto compact: flipping the sixth cell off is the only edge that switches, and the source theme is restored on re-enable', () => {
  const themeFnSource = extract('  function setBarTheme(', '  var remoteCache = {};');
  const store = {};
  const mkCtx = theme => {
    const state = {
      theme, barJust: 'between',
      show: { win: 1, turn: 1, today: 1, sub: 1, tools: 1, git: 1, proj: 1, subRate: 1 },
    };
    const ctx = {
      state,
      LS: { theme: 'zusage3.theme', autoCompact: 'zusage3.autoCompact', barJust: 'zusage3.barJust' },
      ls: k => (k in store ? store[k] : null),
      lsSet: (k, v) => { store[k] = v; },
      instances: [{ applyBarTheme() {} }],
    };
    vm.runInNewContext(themeFnSource, ctx);
    return ctx;
  };
  const flip = (ctx, k, on) => { ctx.state.show[k] = on ? 1 : 0; ctx.autoCompactOnShow(k, on); };

  // default 来源：关到第五格不切，第六格那一拍才切（边缘触发）；标记记录来源主题
  let ctx = mkCtx('default');
  for (const k of ['turn', 'win', 'proj', 'tools', 'today']) flip(ctx, k, false);
  assert.equal(ctx.state.theme, 'default');
  flip(ctx, 'git', false);   // 非六键（工具行 chip）：不参与判定
  assert.equal(ctx.state.theme, 'default');
  assert.ok(!('zusage3.autoCompact' in store), '未切档不写标记');
  flip(ctx, 'sub', false);
  assert.equal(ctx.state.theme, 'compact');
  assert.equal(store['zusage3.autoCompact'], 'default');
  flip(ctx, 'win', true);   // 重开任一格恢复来源主题并清标记
  assert.equal(ctx.state.theme, 'default');
  assert.equal(store['zusage3.autoCompact'], '');

  // pill 来源：切进 compact 后重开格子恢复回 pill
  ctx = mkCtx('pill');
  for (const k of ['turn', 'win', 'proj', 'tools', 'today', 'sub']) flip(ctx, k, false);
  assert.equal(ctx.state.theme, 'compact');
  assert.equal(store['zusage3.autoCompact'], 'pill');
  flip(ctx, 'proj', true);
  assert.equal(ctx.state.theme, 'pill');
  assert.equal(store['zusage3.autoCompact'], '');

  // 手动精简（无标记）：开关格子不发生自动切档
  ctx = mkCtx('compact');
  for (const k of ['turn', 'win', 'proj', 'tools', 'today', 'sub']) flip(ctx, k, false);
  assert.equal(ctx.state.theme, 'compact');
  assert.equal(store['zusage3.autoCompact'] || '', '', '手动精简不写标记');
  flip(ctx, 'turn', true);
  assert.equal(ctx.state.theme, 'compact', '无标记不自动恢复');

  // 残留标记防御清理：主题已被手动改走时，重开格子只清标记不切档
  ctx = mkCtx('default');
  store['zusage3.autoCompact'] = 'pill';
  flip(ctx, 'win', true);
  assert.equal(ctx.state.theme, 'default');
  assert.equal(store['zusage3.autoCompact'], '');
});

/* ---------- v225：默认样式水平对齐（归一持久化 + 全实例重挂 + 面板接线） ---------- */
test('setBarJust normalizes, persists and reapplies; panel wiring ships the three-choice block', () => {
  const themeFnSource = extract('  function setBarTheme(', '  var remoteCache = {};');
  const store = {};
  const applied = [];
  const ctx = {
    state: { theme: 'default', barJust: 'between' },
    LS: { theme: 'zusage3.theme', autoCompact: 'zusage3.autoCompact', barJust: 'zusage3.barJust' },
    ls: k => (k in store ? store[k] : null),
    lsSet: (k, v) => { store[k] = v; },
    instances: [{ applyBarTheme: () => applied.push(1) }],
  };
  vm.runInNewContext(themeFnSource, ctx);
  ctx.setBarJust('end');
  assert.equal(ctx.state.barJust, 'end');
  assert.equal(store['zusage3.barJust'], 'end');
  assert.equal(applied.length, 1, '每次设置都全实例重挂');
  ctx.setBarJust('weird');
  assert.equal(ctx.state.barJust, 'between', '非法值回退均分');
  assert.equal(store['zusage3.barJust'], 'between');
  ctx.setBarJust('start');
  assert.equal(ctx.state.barJust, 'start');

  // 面板接线：三选项 radio + 仅默认档可见的设置块 + change 委托分支 + 自动切档挂点
  assert.equal((source.match(/class="zu-just-choice"/g) || []).length, 3, '三个对齐选项');
  assert.ok(source.includes('zu-just-block'), '对齐设置块容器');
  assert.ok(source.includes(`' style="display:none"'`), '非默认档内联隐藏');
  assert.ok(source.includes('contains("zu-just-choice")'), 'change 委托分支');
  assert.ok(source.includes('autoCompactOnShow(t2.dataset.k, !!t2.checked)'), 'checkbox 分支挂自动切档');
  assert.ok(source.includes('lsSet(LS.autoCompact, "");   // v226：手动改档即解除'), '手动改档清标记（仅标记存在时写）');
  assert.ok(source.includes('".zusage-root.zu-just-start .zu-main{justify-content:flex-start}"'), '居左规则');
  assert.ok(source.includes('".zusage-root.zu-just-end .zu-main > :first-child{margin-left:auto}"'), '居右 auto-margin 规则');
  assert.ok(source.includes('zu-just-start", just === "start"'), 'applyBarTheme 挂类');
  assert.ok(source.includes('justBlock.style.display = state.theme === "default" ? "" : "none"'), 'applyBarTheme 同步设置块显隐');
});

test('relaunch two-step confirm state machine executes for real (v172, v177 ack timeout)', () => {
  const clickSource = extract('    var relaunchAckTimer = 0;', '    gear.addEventListener("click",');
  const button = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } };
  const statusEl = { textContent: "" };
  const requested = [];
  let sendReceipt = null;
  const timers = [];
  const context = {
    state: { pluginUpdate: { restartRequired: true, relaunchSupported: true }, settingsSec: "update" },
    panel: { querySelector: () => statusEl, addEventListener: (_, fn) => { context.__click = fn; } },
    L: (zh) => zh,
    pluginRequest: (action, payload, cb) => { requested.push(action); sendReceipt = cb; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (n) => { timers[n - 1] = null; },
  };
  vm.runInNewContext(clickSource, context);
  assert.equal(typeof context.__click, "function");
  const hit = () => ({ closest: sel => sel === "[data-update]" ? button : null });
  context.__click({ target: hit() });   // 首点：进入确认态，不发请求
  assert.equal(button.dataset.armed, "1");
  assert.equal(button.textContent, "再次点击确认重启");
  assert.deepEqual(requested, []);
  assert.equal(timers.length, 1, "确认态有 5s 超时兜底");
  context.__click({ target: hit() });   // 二点：发送 relaunch 并立即进入「正在重启」态（v244：退出等待可达数十秒，不伪装无反应）
  assert.deepEqual(requested, ["relaunch"]);
  assert.equal(button.dataset.armed, "0");
  assert.equal(button.textContent, "正在重启…");
  assert.equal(button.disabled, true, "发送后禁用防重复点击");
  assert.equal(button.dataset.sent, "1", "syncUpdate 状态推送据此保持禁用与提示");
  assert.equal(timers.length, 2, "v177：发出后挂 4s 回执超时");
  assert.match(statusEl.textContent, /已发出重启请求/, "v244：发送即写预期文案（等待会话/扩展子进程退出）");
  // v177：无回执路径（旧主进程 splice 后静默丢弃）——超时明确提示手动完全退出
  timers[1]();
  assert.equal(button.dataset.sent, "");
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "重启 ZCode");
  assert.match(statusEl.textContent, /旧版|manually/);
  // 正常主进程 300ms 内回 ok：清掉超时（timers[1] 已置 null，再触发不再改写状态）
  timers[1] = null;
  assert.equal(typeof sendReceipt, "function");
  statusEl.textContent = "";
  sendReceipt({ ok: true });
  assert.equal(statusEl.textContent, "", "ok 回执不改写状态区（预期文案发送时已写）");
  assert.equal(timers.length, 2, "v244：4s 超时已还原（sent 清空）后，迟到 ok 不再挂 90s 仍存活兜底");
  sendReceipt({ ok: false, error: "update in progress" });
  assert.match(statusEl.textContent, /重启请求失败/);
  statusEl.textContent = "";
  sendReceipt({ ok: false, error: "unknown action: relaunch" });
  assert.match(statusEl.textContent, /旧版本/, "v180 issue #158：未知动作回执=明确的旧主进程指引");
  statusEl.textContent = "";
  sendReceipt({ ok: false, error: "unknown-protocol mist" });
  assert.match(statusEl.textContent, /重启请求失败/);
  assert.doesNotMatch(statusEl.textContent, /旧版本/, "仅 unknown action: 前缀才映射为旧主进程指引");
  context.__click({ target: hit() });   // 再次进入确认态
  assert.equal(button.dataset.armed, "1");
  assert.equal(timers.length, 3);
  timers[2]();                           // 5s 超时：还原文案与 armed
  assert.equal(button.dataset.armed, "0");
  assert.equal(button.textContent, "重启 ZCode");
});

test('v379 footer and update-section restart buttons share one state machine and stay in sync', () => {
  const clickSource = extract('    var relaunchAckTimer = 0;', '    gear.addEventListener("click",');
  const foot = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } };
  const upd = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } };
  const statusEl = { textContent: "" };
  const requested = [];
  let sendReceipt = null;
  const timers = [];
  const context = {
    state: { pluginUpdate: { restartRequired: true, relaunchSupported: true }, settingsSec: "update" },
    panel: {
      querySelector: () => statusEl,
      querySelectorAll: sel => sel === '[data-update=relaunch]' ? [upd, foot] : [],
      addEventListener: (_, fn) => { context.__click = fn; },
    },
    L: (zh) => zh,
    pluginRequest: (action, payload, cb) => { requested.push(action); sendReceipt = cb; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (n) => { timers[n - 1] = null; },
  };
  vm.runInNewContext(clickSource, context);
  // 点底栏按钮：两枚都进入确认态
  context.__click({ target: { closest: sel => sel === "[data-update]" ? foot : null } });
  for (const b of [foot, upd]) {
    assert.equal(b.dataset.armed, "1");
    assert.equal(b.textContent, "再次点击确认重启");
  }
  assert.deepEqual(requested, []);
  // 点更新区按钮完成确认：两枚都进入「正在重启」态，只发一次 relaunch
  context.__click({ target: { closest: sel => sel === "[data-update]" ? upd : null } });
  assert.deepEqual(requested, ["relaunch"]);
  for (const b of [foot, upd]) {
    assert.equal(b.dataset.sent, "1");
    assert.equal(b.disabled, true);
    assert.equal(b.textContent, "正在重启…");
  }
  // 失败回执：两枚都还原
  sendReceipt({ ok: false, error: "boom" });
  for (const b of [foot, upd]) {
    assert.equal(b.dataset.sent, "");
    assert.equal(b.disabled, false);
    assert.equal(b.textContent, "重启 ZCode");
  }
});

test('v379 all three relaunch timeout branches restore BOTH buttons (dual-button stub)', () => {
  // 变异存活缺口：4s 回执超时 / 90s 仍存活 / 5s 确认还原的 eachRelaunch 若退回单按钮必须红。
  const clickSource = extract('    var relaunchAckTimer = 0;', '    gear.addEventListener("click",');
  function setup() {
    const foot = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
      classList: { add() {}, remove() {} } };
    const upd = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
      classList: { add() {}, remove() {} } };
    const statusEl = { textContent: "" };
    let sendReceipt = null;
    const timers = [];
    const context = {
      state: { pluginUpdate: { restartRequired: true, relaunchSupported: true }, settingsSec: "update" },
      panel: {
        querySelector: () => statusEl,
        querySelectorAll: sel => sel === '[data-update=relaunch]' ? [upd, foot] : [],
        addEventListener: (_, fn) => { context.__click = fn; },
      },
      L: (zh) => zh,
      pluginRequest: (action, payload, cb) => { sendReceipt = cb; },
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      clearTimeout: (n) => { timers[n - 1] = null; },
    };
    vm.runInNewContext(clickSource, context);
    const hit = (b) => ({ target: { closest: sel => sel === "[data-update]" ? b : null } });
    return { context, foot, upd, timers, hit, receipt: () => sendReceipt };
  }
  const restored = (b) => b.dataset.sent === "" && b.disabled === false && b.textContent === "重启 ZCode";

  // 1) 5s 确认还原：首点进入 confirm，5s 定时器触发后两枚都还原
  {
    const s = setup();
    s.context.__click(s.hit(s.foot));
    s.timers[0]();   // 确认态 5s 还原定时器（发送前未 clear）
    for (const b of [s.foot, s.upd]) {
      assert.equal(b.dataset.armed, "0", '5s: armed 还原');
      assert.equal(b.textContent, "重启 ZCode", '5s: 文案还原');
    }
  }

  // 2) 4s 回执超时：二点发送后 4s 无回执，两枚都从「正在重启」还原
  {
    const s = setup();
    s.context.__click(s.hit(s.foot));   // confirm（timers[0]，发送时 clear）
    s.context.__click(s.hit(s.upd));    // send → ack timer 落在 timers[1]
    assert.equal(s.foot.textContent, "正在重启…");
    s.timers[1]();                       // 4s 回执超时
    for (const b of [s.foot, s.upd]) assert.ok(restored(b), '4s: 两枚均还原');
  }

  // 3) 90s 仍存活兜底：ok 回执后挂 90s，触发后两枚都还原
  {
    const s = setup();
    s.context.__click(s.hit(s.foot));
    s.context.__click(s.hit(s.upd));
    s.receipt()({ ok: true });           // 清 ack timer，挂 alive timer 于 timers[2]
    assert.equal(s.upd.dataset.sent, "1", 'ok 回执保持 sent');
    s.timers[2]();                        // 90s 仍存活兜底
    for (const b of [s.foot, s.upd]) assert.ok(restored(b), '90s: 两枚均还原');
  }
});

test('v379 sending clears the 5s confirm timer and an old confirm timeout cannot rewrite a new confirmation', () => {
  // m5/m6 守护：发送必须清掉确认定时器；过期确认回调不得改写重建后的新按钮。
  const clickSource = extract('    var relaunchAckTimer = 0;', '    gear.addEventListener("click",');
  const foot = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } };
  const upd = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } };
  const timers = [];
  const context = {
    state: { pluginUpdate: { restartRequired: true, relaunchSupported: true }, settingsSec: "update" },
    panel: {
      querySelector: () => ({ textContent: "" }),
      querySelectorAll: sel => sel === '[data-update=relaunch]' ? [upd, foot] : [],
      addEventListener: (_, fn) => { context.__click = fn; },
    },
    L: (zh) => zh,
    pluginRequest: () => {},
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (n) => { timers[n - 1] = null; },
  };
  vm.runInNewContext(clickSource, context);
  const hit = (b) => ({ target: { closest: sel => sel === "[data-update]" ? b : null } });
  context.__click(hit(foot));       // 首点进确认：timers[0] = 5s 确认还原
  assert.equal(typeof timers[0], "function");
  context.__click(hit(upd));        // 二点发送：必须清掉确认定时器（timers[0] === null）
  assert.equal(timers[0], null, '发送时必须 clearTimeout 5s 确认还原定时器（m5 变异即红）');
  assert.equal(foot.textContent, "正在重启…");
  // 即便残留确认回调被触发（模拟 m5：未清），守卫 if armed==="1" 也应空转、不把 sent 态还原成普通态
  if (timers[0]) {
    timers[0]();
    assert.equal(foot.textContent, "正在重启…", '过期确认回调不得改写 sent 态');
  }
});

test('v379 late ok receipt after 4s timeout must not hang a 90s alive timer (dual-button + rebuild)', () => {
  // Round 2 MAJOR：面板重建后闭包 button 已脱离 DOM（sent 陈旧=1），4s 超时把新按钮还原，
  // 迟到 ok 若读闭包 button 会重挂 90s alive，进而误清新一轮重启。
  const clickSource = extract('    var relaunchAckTimer = 0;', '    gear.addEventListener("click",');
  const mk = () => ({ dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } });
  let upd = mk(), foot = mk();          // 旧节点（点击时闭包捕获 upd）
  let rebuilt = false;
  const timers = [];
  let sendReceipt = null;
  const context = {
    state: { pluginUpdate: { restartRequired: true, relaunchSupported: true }, settingsSec: "update" },
    panel: {
      querySelector: () => ({ textContent: "" }),
      querySelectorAll: sel => sel === '[data-update=relaunch]' ? [upd, foot] : [],
      addEventListener: (_, fn) => { context.__click = fn; },
    },
    L: (zh) => zh,
    pluginRequest: (action, payload, cb) => { sendReceipt = cb; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (n) => { timers[n - 1] = null; },
  };
  vm.runInNewContext(clickSource, context);
  const hit = (b) => ({ target: { closest: sel => sel === "[data-update]" ? b : null } });
  context.__click(hit(foot));           // 首点进确认
  const clicked = upd;                   // 闭包捕获的按钮 = upd
  context.__click(hit(upd));            // 二点发送：timers[1]=4s ack
  // 模拟 buildPanel 面板重建：DOM 换成全新节点，旧 clicked 节点脱离 DOM、仍保留 sent=1
  upd = mk(); foot = mk(); rebuilt = true;
  timers[1]();                           // 4s 无回执：还原的是「当前」新按钮
  assert.equal(clicked.dataset.sent, "1", '旧闭包按钮保留陈旧 sent（重建模拟前提）');
  for (const b of [upd, foot]) { assert.equal(b.dataset.sent, ""); assert.equal(b.disabled, false); }
  sendReceipt({ ok: true });             // 迟到 ok：守卫须读当前 DOM（已还原），不得重挂 90s alive
  assert.equal(timers[2], undefined, '迟到 ok 不得挂 90s 存活兜底（Round 2 MAJOR 修复）');
});

test('v379 stale 90s alive timer from a previous restart must not clear the current one (seq guard)', () => {
  // Round 3 MINOR：锁住 relaunchSeq 的 ++ 递增与 90s alive 回调的代际守卫。
  // 场景：第一轮 ok 挂上 90s alive → 第二轮发送（quit 被阻塞时用户照提示再点）→ 旧 alive 触发不得误清第二轮。
  const clickSource = extract('    var relaunchAckTimer = 0;', '    gear.addEventListener("click",');
  const mk = () => ({ dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } });
  let upd = mk(), foot = mk();
  const timers = [];
  let sendReceipt = null;
  const context = {
    state: { pluginUpdate: { restartRequired: true, relaunchSupported: true }, settingsSec: "update" },
    panel: {
      querySelector: () => ({ textContent: "" }),
      querySelectorAll: sel => sel === '[data-update=relaunch]' ? [upd, foot] : [],
      addEventListener: (_, fn) => { context.__click = fn; },
    },
    L: (zh) => zh,
    pluginRequest: (action, payload, cb) => { sendReceipt = cb; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (n) => { timers[n - 1] = null; },
  };
  vm.runInNewContext(clickSource, context);
  const hit = (b) => ({ target: { closest: sel => sel === "[data-update]" ? b : null } });
  // 第一轮：confirm → send → ok 挂 90s alive
  context.__click(hit(foot));
  context.__click(hit(upd));
  sendReceipt({ ok: true });
  const oldAlive = timers[2];
  assert.equal(typeof oldAlive, "function", '第一轮 ok 挂上 90s alive');
  // 面板重建 + 第二轮重启：新 DOM 节点、新一轮发送
  upd = mk(); foot = mk();
  context.__click(hit(foot));
  context.__click(hit(upd));
  for (const b of [upd, foot]) assert.equal(b.dataset.sent, "1", '第二轮 sent=1');
  // 旧 alive 回调（属于第一轮）触发：代际守卫必须挡住，不能清掉第二轮
  oldAlive();
  for (const b of [upd, foot]) {
    assert.equal(b.dataset.sent, "1", '过期 alive 不得清第二轮 sent（++ 递增 + seq 守卫）');
    assert.equal(b.disabled, true, '过期 alive 不得重新启用第二轮按钮');
    assert.equal(b.textContent, "正在重启…");
  }
});

test('v244 relaunch ok receipt keeps the restarting state and the 90s still-alive fallback restores it', () => {
  const clickSource = extract('    var relaunchAckTimer = 0;', '    gear.addEventListener("click",');
  const button = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } };
  const statusEl = { textContent: "" };
  let sendReceipt = null;
  const timers = [];
  const context = {
    state: { pluginUpdate: { restartRequired: true, relaunchSupported: true }, settingsSec: "update" },
    panel: { querySelector: () => statusEl, addEventListener: (_, fn) => { context.__click = fn; } },
    L: (zh) => zh,
    pluginRequest: (action, payload, cb) => { sendReceipt = cb; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (n) => { timers[n - 1] = null; },
  };
  vm.runInNewContext(clickSource, context);
  const hit = () => ({ closest: sel => sel === "[data-update]" ? button : null });
  context.__click({ target: hit() });   // 首点确认
  context.__click({ target: hit() });   // 二点发送：进入「正在重启」态
  assert.equal(button.dataset.sent, "1");
  assert.equal(timers.length, 2);
  statusEl.textContent = "";
  sendReceipt({ ok: true });            // 回执在 4s 超时前到达：保持「正在重启」态并挂 90s 仍存活兜底
  assert.equal(button.textContent, "正在重启…", "ok 回执不还原按钮，等待期维持禁用");
  assert.equal(button.disabled, true);
  assert.equal(button.dataset.sent, "1");
  assert.equal(statusEl.textContent, "", "ok 回执不改写状态区");
  assert.equal(timers[1], null, "ok 回执必须撤销 4s 回执超时——否则正常重启路径 4s 后误报旧主进程");
  assert.equal(timers.length, 3, "挂 90s 仍存活兜底");
  timers[2]();                          // 90s 仍存活：quit 被会话/扩展阻止——还原并指引
  assert.equal(button.dataset.sent, "");
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "重启 ZCode");
  assert.match(statusEl.textContent, /仍未退出|has not exited/);
});

test('v244 syncUpdate keeps the restarting state across state pushes (sent flag contract)', () => {
  // 重启等待期任何 broadcastPluginState（quota/更新器/配置回推）都会重跑 syncUpdate：
  // dataset.sent=1 时必须保持禁用并在状态行追加预期文案；还原（sent 清空）后解除
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const relaunch = { disabled: false, dataset: { sent: '1' }, classes: {} };
  relaunch.classList = { toggle(n, on) { relaunch.classes[n] = on; } };
  const controls = {};
  const context = {
    state: { restartNotice: true, rateLine: true, pluginUpdate: { relaunchSupported: true, restartRequired: true, markerAt: 5, phase: 'idle' } },
    gear: { querySelector: sel => sel === '.zu-gear-dot' ? { style: {} } : null },
    panel: { querySelector: sel => sel === '[data-update=relaunch]' ? relaunch : (controls[sel] ||= { style: {} }) },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => '5', setItem: () => {} },
    L: (zh) => zh,
  };
  vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
  assert.equal(relaunch.disabled, true, 'sent=1：状态推送不得重新启用重启按钮（变异 M4：删 relaunchSent || 即红）');
  assert.match(controls['.zu-update-status'].textContent, /已发出重启请求/, 'sent=1：状态行追加预期文案');
  relaunch.dataset.sent = '';
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(relaunch.disabled, false, 'sent 清空：按钮恢复可点');
  assert.doesNotMatch(controls['.zu-update-status'].textContent, /已发出重启请求/, '还原后状态行不再追加预期文案');
});

test('v379 syncUpdate keeps both restart buttons disabled while a restart is in flight (both sent positions)', () => {
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const mk = (sent) => {
    const b = { hidden: false, disabled: false, dataset: { sent }, classes: {} };
    b.classList = { toggle(n, on) { b.classes[n] = on; } };
    return b;
  };
  // 镜像两种 sent 位置：硬编码只读 relaunchBtns[0] 的实现会在 sent 落在索引 1 时漏禁用
  for (const sentAtFoot of [false, true]) {
    const status = {};
    const upd = mk(sentAtFoot ? '' : '1'), foot = mk(sentAtFoot ? '1' : '');
    const controls = {};
    const context = {
      state: { restartNotice: true, rateLine: true, pluginUpdate: { supported: true, phase: 'idle', relaunchSupported: true, restartRequired: true, markerAt: 5 } },
      gear: { querySelector: sel => sel === '.zu-gear-dot' ? { style: {} } : null },
      panel: {
        querySelector: sel => sel === '[data-update=relaunch]' ? upd : sel === '.zu-update-status' ? status : (controls[sel] ||= { style: {} }),
        querySelectorAll: sel => sel === '[data-update=relaunch]' ? [upd, foot] : [],
      },
      LS: { updSeen: 'zusage3.updSeen' },
      localStorage: { getItem: () => '5', setItem: () => {} },
      L: (zh) => zh,
    };
    vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
    assert.equal(upd.disabled, true, `sentAtFoot=${sentAtFoot}: 更新区按钮禁用`);
    assert.equal(foot.disabled, true, `sentAtFoot=${sentAtFoot}: 底栏按钮禁用（sent 在任一枚都应广播）`);
    assert.match(status.textContent, /已发出重启请求/);
    (sentAtFoot ? foot : upd).dataset.sent = '';
    vm.runInNewContext('syncUpdate();', context);
    assert.equal(upd.disabled, false);
    assert.equal(foot.disabled, false, 'sent 清空后两枚按钮恢复');
  }
});

test('relaunch button downgrades to a manual-restart hint while the main process predates the capability marker (v180, issue #158)', () => {
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const status = {};
  const relaunch = { hidden: false, disabled: false, classes: {} };
  relaunch.classList = { toggle() {} };
  const context = {
    state: { pluginUpdate: { supported: true, phase: 'idle', restartRequired: true, markerAt: 42 } },   // 旧主进程：无 relaunchSupported
    panel: { querySelector: selector => selector === '.zu-update-status' ? status : selector === '[data-update=relaunch]' ? relaunch : { style: {} } },
    gear: { querySelector: () => null },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null, setItem: () => {} },
    L: (zh) => zh,
  };
  vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
  assert.equal(relaunch.hidden, true, '旧主进程上按钮必然无效：隐藏');
  assert.equal(relaunch.disabled, true);
  assert.match(status.textContent, /旧版本/);
  context.state.pluginUpdate = { supported: true, phase: 'idle', restartRequired: true, markerAt: 43, relaunchSupported: true };
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(relaunch.hidden, false, '能力标记到位后按钮恢复');
  assert.equal(relaunch.disabled, false);
  assert.doesNotMatch(status.textContent, /旧版本/);
});

test('v244 syncUpdate keeps the restarting state across state pushes while the request is in flight', () => {
  const syncSource = extract('    function updFingerprint(u) {', '    function syncPanel() {');
  const status = {};
  const relaunch = { hidden: false, disabled: false, dataset: { sent: '1' }, classes: {} };
  relaunch.classList = { toggle() {} };
  const context = {
    state: { pluginUpdate: { supported: true, phase: 'idle', restartRequired: false, markerAt: 42, relaunchSupported: true } },
    panel: { querySelector: selector => selector === '.zu-update-status' ? status : selector === '[data-update=relaunch]' ? relaunch : { style: {} } },
    gear: { querySelector: () => null },
    LS: { updSeen: 'zusage3.updSeen' },
    localStorage: { getItem: () => null, setItem: () => {} },
    L: (zh) => zh,
  };
  vm.runInNewContext(syncSource + '\nsyncUpdate();', context);
  assert.equal(relaunch.disabled, true, '状态推送重建时必须保持「正在重启」禁用态（否则等待期可重复点击）');
  assert.match(status.textContent, /已发出重启请求/, '状态行重建时必须重放预期文案');
  relaunch.dataset.sent = '';
  vm.runInNewContext('syncUpdate();', context);
  assert.equal(relaunch.disabled, false, '还原路径清空 sent 后恢复可点');
  assert.doesNotMatch(status.textContent, /已发出重启请求/, '还原后预期文案不再追加');
});

test('relaunch click refuses to fire and explains while the capability marker is missing (v180, issue #158)', () => {
  const clickSource = extract('    var relaunchAckTimer = 0;', '    gear.addEventListener("click",');
  const button = { dataset: { update: "relaunch", armed: "" }, disabled: false, textContent: "重启 ZCode",
    classList: { add() {}, remove() {} } };
  const statusEl = { textContent: "" };
  const requested = [];
  const timers = [];
  const context = {
    state: { pluginUpdate: { restartRequired: true } },   // 首推前的渲染窗口：缺 relaunchSupported
    panel: { querySelector: () => statusEl, addEventListener: (_, fn) => { context.__click = fn; } },
    L: (zh) => zh,
    pluginRequest: (action) => { requested.push(action); },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (n) => { timers[n - 1] = null; },
  };
  vm.runInNewContext(clickSource, context);
  const hit = () => ({ closest: sel => sel === "[data-update]" ? button : null });
  context.__click({ target: hit() });   // 首点即拦截：不进入确认态、不发请求
  assert.deepEqual(requested, [], '主进程缺能力标记时不得发出 relaunch');
  assert.equal(button.dataset.armed, "0");
  assert.equal(button.textContent, "重启 ZCode");
  assert.match(statusEl.textContent, /旧版本/);
  assert.equal(timers.length, 0, '不挂确认态/回执超时定时器');
});


test('overlay roots opt out of the host titlebar drag region (v259: settings ✕ clicks were swallowed by native drag)', () => {
  // 宿主多视图顶部有 48px [app-region:drag] 拖拽条（app.asar 实证）；面板 top:8px 时头部 ✕
  // 落在条内，Electron 拖拽区穿透未显式 no-drag 的覆盖层 → 点击被窗口拖拽吞掉。
  // v259：.zusage-exc 移出选择器——超限告警气泡挂在条内工具行区，不与标题栏拖拽条叠放。
  assert.ok(
    // issue #549：.zu-pico-ov（项目图标 picker 遮罩）随 v508 并入同一规则；.zu-qd-dlg（套餐额度明细弹框）随 v514 并入；
    // .zu-ud-dlg（统计详情弹框）随 issue #574 P3 并入
    source.includes('.zusage-panel,.zu-more-panel,.tip,.zu-mp-ov,.zu-compact-dlg,.zu-rot-pk-dlg,.zu-pico-ov,.zu-qd-dlg,.zu-ud-dlg{-webkit-app-region:no-drag}'),
    '浮层根必须显式 no-drag，否则宿主标题栏拖拽区穿透面板头部',
  );
  // 规则覆盖面依赖这些类名真实挂在浮层根上：类名改名时此处先红
  assert.ok(source.includes('panel.className = "panel zu-settings zusage-panel"'));
  assert.ok(source.includes('subPanel.className = "panel zu-sub-pop zusage-panel"'));
  assert.ok(source.includes('tip.className = "tip zusage-tip-root"'));
  assert.ok(source.includes('ov.className = "zu-mp-ov"'));
  assert.ok(source.includes('dlg.className = "zu-compact-dlg"'));
  assert.ok(source.includes('morePanel.id = "zu-more-panel-" + slot'));   // v350「···」菜单同契约
});


test('v563 桌面模态外点不误关设置窗；移动非模态模式下子弹窗（含词包/模型选择/压缩确认/项目图标）内按下不联动关设置、点空白才关', () => {
  const mdownSource = extract(
    '    listenGlobal(document, "mousedown", function (e) {',
    '    if (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("openProjectFolder")) {',
  );
  const pkRoot = { pk: true }, mpRoot = { mp: true }, cdRoot = { cd: true }, piRoot = { pi: true };
  const mkTarget = hit => ({
    closest: sel => hit === 'pk' && sel.indexOf('.zu-rot-pk-dlg') >= 0 ? pkRoot
      : hit === 'mp' && sel.indexOf('.zu-mp-ov') >= 0 ? mpRoot
      : hit === 'cd' && sel.indexOf('.zu-compact-dlg') >= 0 ? cdRoot
      : hit === 'pi' && sel.indexOf('.zu-pico-ov') >= 0 ? piRoot : null,
  });
  function runMode(mobileMode) {
    const closed = [];
    let handler = null;
    const ctx = {
      mobileMode,
      document: {},
      panel: { classList: { contains: () => true }, contains: () => false },
      bar: { contains: () => false },
      previousPanelFocus: null,
      qdGrantBusy: false,
      subPopOpen: () => false,
      subPopClose: () => {},
      closeSettings: why => closed.push(why),
      listenGlobal: (_, __, fn) => { handler = fn; },
    };
    vm.runInNewContext(mdownSource, ctx);
    assert.equal(typeof handler, 'function', 'mousedown 处理器可切片求值');
    return { handler, closed };
  }
  // 桌面模态模式：背景点击默认不关闭设置中心（防误丢凭据草稿/测试状态）
  const desktop = runMode(false);
  desktop.handler({ target: mkTarget('pk') });
  desktop.handler({ target: mkTarget('mp') });
  desktop.handler({ target: mkTarget('cd') });
  desktop.handler({ target: mkTarget('pi') });
  desktop.handler({ target: mkTarget(null) });
  desktop.handler({ target: {} });
  assert.deepEqual(desktop.closed, [], '桌面模态下背景 mousedown 不关闭设置窗');
  // 移动非模态模式：子弹窗内不误关，空白处外点关闭保留
  const mobile = runMode(true);
  mobile.handler({ target: mkTarget('pk') });
  mobile.handler({ target: mkTarget('mp') });
  mobile.handler({ target: mkTarget('cd') });
  mobile.handler({ target: mkTarget('pi') });
  assert.deepEqual(mobile.closed, [], '移动非模态下子弹窗内按下不得关闭设置面板');
  mobile.handler({ target: mkTarget(null) });
  assert.deepEqual(mobile.closed, [false], '移动非模态下点空白关闭设置');
  mobile.handler({ target: {} });
  assert.deepEqual(mobile.closed, [false, false], '无 closest 的极端 target 按弹框外处理');
});

/* v504（issue #541）：⚙「通用」→「显示『上下文洞察』入口」开关。真值在 config.json 的 insights_entry_enabled，
   主进程随插件状态推送 insightsEntryEnabled；旧主进程（冷文件未重启）不推该字段 → 置灰 + 提示重启（同移动端推送开关）。 */
function insightsToggle(p, checked) {
  const box = p.get('.zu-insights-entry'); box.checked = checked;
  box.classList.contains = name => name === 'zu-insights-entry';
  p.api.change({ target: box });
}

test('insights entry toggle consumes booleans only: a legacy main process (no boolean field) disables it and never queues a save', () => {
  for (const value of [undefined, null, 'false', 0, [], {}]) {
    const h = relaySettingsHarness({ insightsEntryEnabled: value }), p = h.panel();
    assert.equal(h.context.state.insightsEntryEnabled, true, '非布尔按显示：' + JSON.stringify(value));
    assert.equal(h.context.state.insightsEntrySupported, false, '非布尔视为旧主进程：' + JSON.stringify(value));
    assert.equal(p.get('.zu-insights-entry').checked, true);
    assert.equal(p.get('.zu-insights-entry').disabled, true);
  }
  for (const lang of ['zh', 'en']) {
    const h = relaySettingsHarness({}, lang), p = h.panel();
    assert.match(p.get('.zu-insights-entry-status').textContent, lang === 'zh' ? /完全退出并重启.*升级/ : /quit ZCode completely.*upgrade/);
    insightsToggle(p, false);
    assert.equal(h.context.window.__zusagePluginRequests.length, 0, '旧主进程不认识这个动作：置灰期间点击不入队');
    assert.equal(h.context.state.insightsEntryEnabled, true, '乐观更新也不发生');
  }
  // 广播里没有布尔字段时保持置灰；带上之后立刻可用，勾选态跟随真值
  const h = relaySettingsHarness({}), p = h.panel();
  h.broadcast({ rateLine: true });
  assert.equal(p.get('.zu-insights-entry').disabled, true);
  h.broadcast({ rateLine: true, insightsEntryEnabled: false });
  assert.equal(h.context.state.insightsEntrySupported, true);
  assert.equal(p.get('.zu-insights-entry').disabled, false);
  assert.equal(p.get('.zu-insights-entry').checked, false);
  assert.equal(p.get('.zu-insights-entry-status').textContent, '');
});

test('insights entry toggle saves through insights-entry with an optimistic update, rolls back on failure and follows later broadcasts', () => {
  const h = relaySettingsHarness({ insightsEntryEnabled: true }), p = h.panel();
  const general = p.el.innerHTML.match(/<section[^>]*data-sec="general"[^>]*>([\s\S]*?)<\/section>/)[1];
  assert.ok(general.includes('class="zu-insights-entry"'), '行渲染在「通用」分区');
  assert.equal(p.get('.zu-insights-entry').disabled, false);
  assert.equal(p.get('.zu-insights-entry').checked, true);
  insightsToggle(p, false);
  const req = h.context.window.__zusagePluginRequests.at(-1);
  assert.deepEqual([req.action, req.enabled], ['insights-entry', false]);
  assert.equal(h.context.state.insightsEntryEnabled, false, '乐观更新');
  h.receipt(false);
  assert.equal(h.context.state.insightsEntryEnabled, true, '写失败回退到点击前的真值');
  assert.equal(p.get('.zu-insights-entry').checked, true, '回退后勾选框回显真值');
  insightsToggle(p, false);
  h.receipt(true);
  assert.equal(h.context.state.insightsEntryEnabled, false, '成功保持乐观值');
  // 与上一帧不同的广播（主进程写完回推的全量状态）覆盖本地状态
  h.broadcast({ insightsEntryEnabled: true, rateLine: true });
  assert.equal(h.context.state.insightsEntryEnabled, true, '广播覆盖本地状态');
  assert.equal(p.get('.zu-insights-entry').checked, true);
  // 远控页面（mobileMode）没有桌面主进程：不渲染这一行
  const mobile = relaySettingsHarness({ insightsEntryEnabled: true }, 'zh', { mobileMode: true }).panel();
  assert.doesNotMatch(mobile.el.innerHTML, /zu-insights-entry/);
});

test('session assets toggle: mobile relay page does not render the row (desktop-only right-click feature)', () => {
  const h = relaySettingsHarness({ sessionAssets: { enabled: true, bridge: true, extension: true } }), p = h.panel();
  assert.equal(p.get('.zu-sa-enable').disabled, false);
  const mobile = relaySettingsHarness({ sessionAssets: { enabled: true, bridge: true, extension: true } }, 'zh', { mobileMode: true }).panel();
  assert.doesNotMatch(mobile.el.innerHTML, /zu-sa-enable/);
});

test('insights entry wiring stays three-way bound and the main-process contract holds', () => {
  assert.ok(source.includes('class="zu-insights-entry"'));             // 渲染
  assert.ok(source.includes('querySelector(".zu-insights-entry")'));   // 回显
  assert.ok(source.includes('contains("zu-insights-entry")'));         // change 委托
  const im = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
  assert.match(im, /function insightsEntryEnabled\(\) \{ return readCfgCached\(\)\.insights_entry_enabled !== false; \}/);   // 真值方向（缺省开）
  assert.match(im, /resetBadgeEnabled: resetBadgeEnabled\(\), insightsEntryEnabled: insightsEntryEnabled\(\),/);            // 随插件状态推送
  assert.ok(im.includes('req.action === "insights-entry" && typeof req.enabled === "boolean"'));   // 分发含布尔守卫
  const settings = fs.readFileSync(path.join(__dirname, '..', 'domain-settings.cjs'), 'utf8');   // 开关的写侧实现在 settings 域
  assert.ok(settings.includes('updateConfig(HERE, { insights_entry_enabled: enabled }'));           // 写入键名与扩展进程读取的一致
});

/* v684：⚙「通用」→「更新后自动重启以装载状态栏」开关（默认关，显式 true 才开；旧主进程置灰）。 */
function healSecondJumpToggle(p, checked) {
  const box = p.get('.zu-heal-second-jump'); box.checked = checked;
  box.classList.contains = name => name === 'zu-heal-second-jump';
  p.api.change({ target: box });
}

test('heal second jump toggle defaults off, consumes booleans only, and a legacy main process disables it', () => {
  for (const value of [undefined, null, 'true', 1, [], {}]) {
    const h = relaySettingsHarness({ healSecondJumpEnabled: value }), p = h.panel();
    assert.equal(h.context.state.healSecondJumpEnabled, false, '非布尔按关：' + JSON.stringify(value));
    assert.equal(h.context.state.healSecondJumpSupported, false, '非布尔视为旧主进程：' + JSON.stringify(value));
    assert.equal(p.get('.zu-heal-second-jump').checked, false);
    assert.equal(p.get('.zu-heal-second-jump').disabled, true);
  }
  for (const lang of ['zh', 'en']) {
    const h = relaySettingsHarness({}, lang), p = h.panel();
    assert.match(p.get('.zu-heal-second-jump-status').textContent, lang === 'zh' ? /完全退出并重启.*升级/ : /quit ZCode completely.*upgrade/);
    healSecondJumpToggle(p, true);
    assert.equal(h.context.window.__zusagePluginRequests.length, 0, '旧主进程不认识这个动作：置灰期间点击不入队');
    assert.equal(h.context.state.healSecondJumpEnabled, false, '乐观更新也不发生');
  }
  // 广播里没有布尔字段时保持关；带上显式 true 后立刻可用，勾选态跟随真值
  const h = relaySettingsHarness({}), p = h.panel();
  h.broadcast({ rateLine: true });
  assert.equal(p.get('.zu-heal-second-jump').disabled, true);
  assert.equal(p.get('.zu-heal-second-jump').checked, false);
  h.broadcast({ rateLine: true, healSecondJumpEnabled: true });
  assert.equal(h.context.state.healSecondJumpSupported, true);
  assert.equal(p.get('.zu-heal-second-jump').disabled, false);
  assert.equal(p.get('.zu-heal-second-jump').checked, true);
  assert.equal(p.get('.zu-heal-second-jump-status').textContent, '');
});

test('heal second jump toggle saves through heal-second-jump with an optimistic update, rolls back on failure and stays desktop-only', () => {
  const h = relaySettingsHarness({ healSecondJumpEnabled: true }), p = h.panel();
  assert.equal(p.get('.zu-heal-second-jump').disabled, false);
  assert.equal(p.get('.zu-heal-second-jump').checked, true);
  healSecondJumpToggle(p, false);
  const req = h.context.window.__zusagePluginRequests.at(-1);
  assert.deepEqual([req.action, req.enabled], ['heal-second-jump', false]);
  assert.equal(h.context.state.healSecondJumpEnabled, false, '乐观更新');
  h.receipt(false);
  assert.equal(h.context.state.healSecondJumpEnabled, true, '写失败回退到点击前的真值');
  assert.equal(p.get('.zu-heal-second-jump').checked, true, '回退后勾选框回显真值');
  healSecondJumpToggle(p, false);
  h.receipt(true);
  assert.equal(h.context.state.healSecondJumpEnabled, false, '成功保持乐观值');
  h.broadcast({ healSecondJumpEnabled: true, rateLine: true });
  assert.equal(h.context.state.healSecondJumpEnabled, true, '广播覆盖本地状态');
  // 远控页面（mobileMode）没有桌面主进程：不渲染这一行
  const mobile = relaySettingsHarness({ healSecondJumpEnabled: true }, 'zh', { mobileMode: true }).panel();
  assert.doesNotMatch(mobile.el.innerHTML, /zu-heal-second-jump/);
});

test('heal second jump wiring stays three-way bound and the main-process contract holds', () => {
  assert.ok(source.includes('class="zu-heal-second-jump"'));             // 渲染
  assert.ok(source.includes('querySelector(".zu-heal-second-jump")'));   // 回显
  assert.ok(source.includes('contains("zu-heal-second-jump")'));         // change 委托
  const im = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
  assert.match(im, /function healSecondJumpEnabled\(\) \{ return readCfgCached\(\)\.heal_second_jump_enabled === true; \}/);   // 真值方向（缺省关）
  assert.ok(im.includes('healSecondJumpEnabled: healSecondJumpEnabled(),'));            // 随插件状态推送
  assert.ok(im.includes('req.action === "heal-second-jump" && typeof req.enabled === "boolean"'));   // 分发含布尔守卫
  const settings = fs.readFileSync(path.join(__dirname, '..', 'domain-settings.cjs'), 'utf8');   // 开关的写侧实现在 settings 域
  assert.ok(settings.includes('updateConfig(HERE, { heal_second_jump_enabled: enabled }'));          // 写入键名与 Python 消费方读取的一致
});

test('close button keeps an ::after hit area larger than its own box (reworking the head must not drop it)', () => {
  // 20×24 的原矩形点不出：命中与 hover 反馈靠 ::after 外扩。数值可调，规则本身不能被重排裁掉
  const m = source.match(/\.zu-settings \.zu-settings-close::after\{([^}]*)\}/);
  assert.ok(m, '.zu-settings-close::after 外扩命中区规则缺失');
  assert.match(m[1], /position:absolute/);
  assert.match(m[1], /inset:-\d+(?:\.\d+)?px/);
});

test('v656: the developer keep-tooltip row sits last in the general section (after the K/M/B row)', () => {
  // 12-05 用户要求把它挪到通用分区末位；这批改动曾只存在于运行目录、未入库，位置在这里锁住
  const frag = extract('data-sec="general"', 'zuRotatorSectionHtml(');
  const lastRow = frag.lastIndexOf("settingRow('");
  assert.ok(lastRow > 0 && frag.slice(lastRow).includes('class="zu-dev-keep-tip"'), '通用分区最后一行是「开发者：悬浮窗常驻」');
  const dev = frag.indexOf('class="zu-dev-keep-tip"'), kmb = frag.indexOf('class="zu-force-kmb"');
  assert.ok(kmb > 0 && dev > kmb, '排在「强制 K/M/B 单位」之后');
  assert.equal(frag.indexOf('class="zu-dev-keep-tip"', dev + 1), -1, '只有一行');
});

/* v660：⚙「ZCode 增强」→「资源中心」开关。真值在 config.json 的 session_assets_enabled，
   主进程随插件状态推送 sessionAssets:{enabled,bridge,extension}；旧主进程（冷文件未重启）不推该字段 → 置灰 + 提示重启（同 insights 开关）。 */
function saToggle(p, checked) {
  const box = p.get('.zu-sa-enable'); box.checked = checked;
  box.classList.contains = name => name === 'zu-sa-enable';
  p.api.change({ target: box });
}

test('session assets toggle: a legacy main process (no sessionAssets frame) disables it and never queues a save', () => {
  for (const value of [undefined, null, 'false', 0]) {
    const h = relaySettingsHarness({ sessionAssets: value }), p = h.panel();
    assert.equal(p.get('.zu-sa-enable').disabled, true, JSON.stringify(value));
    assert.equal(p.get('.zu-sa-enable').checked, false, JSON.stringify(value));
    assert.match(p.get('.zu-sa-status-line').textContent, /完全退出并重启/);
  }
  const h = relaySettingsHarness({}, 'en'), p = h.panel();
  assert.match(p.get('.zu-sa-status-line').textContent, /quit ZCode completely/);
  saToggle(p, true);
  assert.equal(h.context.window.__zusagePluginRequests.length, 0, '旧主进程不认识这个动作：置灰期间点击不入队');
});

test('session assets toggle saves through session-assets after the icon row, with an optimistic update, rollback on failure and broadcast follow', () => {
  const h = relaySettingsHarness({ sessionAssets: { enabled: true, bridge: true, extension: false } }), p = h.panel();
  const enhance = p.el.innerHTML.match(/<section[^>]*data-sec="zcode-enhance"[^>]*>([\s\S]*?)<\/section>/)[1];
  assert.ok(enhance.includes('class="zu-sa-enable"'), '行渲染在「ZCode 增强」分区');
  assert.ok(enhance.indexOf('zu-pico-enable') < enhance.indexOf('zu-sa-enable'), '排在「自定义项目图标」之后');
  assert.ok(enhance.includes('class="pnote zu-sa-status-line"'), '状态行随行渲染（R2-MAJOR：settingRow 只有 3 参，状态行须拼进说明串而非第 4 参）');
  assert.equal(p.get('.zu-sa-enable').disabled, false);
  assert.equal(p.get('.zu-sa-enable').checked, true);
  saToggle(p, false);
  const req = h.context.window.__zusagePluginRequests.at(-1);
  assert.deepEqual([req.action, req.enabled], ['session-assets', false]);
  assert.equal(h.context.state.sessionAssets.enabled, false, '乐观更新');
  h.receipt(false);
  assert.equal(h.context.state.sessionAssets.enabled, true, '写失败回退到点击前的真值');
  assert.equal(p.get('.zu-sa-enable').checked, true, '回退后勾选框回显真值');
  saToggle(p, false);
  h.receipt(true);
  assert.equal(h.context.state.sessionAssets.enabled, false, '成功保持乐观值');
  h.broadcast({ sessionAssets: { enabled: true, bridge: true, extension: true } });
  assert.equal(h.context.state.sessionAssets.enabled, true, '广播覆盖本地状态');
  assert.equal(p.get('.zu-sa-enable').checked, true);
});

test('session assets toggle wiring stays three-way bound and the main-process contract holds', () => {
  assert.ok(source.includes('class="zu-sa-enable"'));             // 渲染
  assert.ok(source.includes('querySelector(".zu-sa-enable")'));   // 回显
  assert.ok(source.includes('contains("zu-sa-enable")'));         // change 委托
  const im = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
  assert.match(im, /req\.action === "session-assets" && typeof req\.enabled === "boolean"/);   // 分发
  const settings = fs.readFileSync(path.join(__dirname, '..', 'domain-settings.cjs'), 'utf8');   // 开关的写侧实现在 settings 域
  assert.match(settings, /session_assets_enabled: enabled/);                                      // 写键
});

/* ---------- v685 鸣谢与支持底栏入口（specs/supporters.md）：contact 后、feedback 前，委托只开名单弹窗 ---------- */
test('v685 supporters button sits between contact and feedback with bilingual copy', () => {
  const buildSource = getNamedSlice('barOrderHelpers') + '\n' +
    extract('    function settingRow(', '    function syncSettingsScroll() {');
  const body = { scrollTop: 0 };
  const context = {
    slot: 0,
    panel: {
      innerHTML: '',
      querySelector: () => body, querySelectorAll: () => [],
    },
    state: { lang: 'zh', show: {}, ctxOv: '' },
    L: (zh, en) => context.state.lang === 'en' ? en : zh,
    syncUpdate: () => {}, syncSettingsScroll: () => {},
  };
  vm.runInNewContext(buildSource + '\nbuildPanel();', context);
  const html = context.panel.innerHTML;
  assert.match(html, /class="zu-settings-supporters">[\s\S]*?鸣谢与支持<\/button>/, '底栏按钮双语（zh）');
  assert.ok(html.indexOf('class="zu-settings-contact"') < html.indexOf('zu-settings-supporters'), 'contact 之后');
  assert.ok(html.indexOf('zu-settings-supporters') < html.indexOf('class="zu-settings-feedback"'), 'feedback 之前');
  context.state.lang = 'en';
  vm.runInNewContext('buildPanel();', context);
  assert.match(context.panel.innerHTML, /class="zu-settings-supporters">[\s\S]*?Supporters<\/button>/, '底栏按钮双语（en）');
});
test('v685 supporters click delegate: branch order contact → supporters → feedback, opens only the list modal, zero direct requests', () => {
  const clickSource = extract('    panel.addEventListener("click",', '    gear.addEventListener("click"');
  const iContact = clickSource.indexOf('.zu-settings-contact');
  const iSup = clickSource.indexOf('.zu-settings-supporters');
  const iFeedback = clickSource.indexOf('.zu-settings-feedback');
  assert.ok(iContact >= 0, 'contact 分支存在');
  assert.ok(iSup > iContact, 'supporters 分支插在 contact 之后');
  assert.ok(iFeedback > iSup, 'supporters 分支插在 feedback 之前');
  assert.match(clickSource.slice(iSup, iFeedback), /openSupportersModal\(\)/, '命中即开名单弹窗');
  let handler;
  let supOpens = 0, contactOpens = 0, pluginCalls = 0;
  const context = {
    panel: {
      addEventListener: (_, fn) => { handler = fn; },
      classList: { remove: () => {} },
      querySelector: () => ({ scrollTop: 0 }),
    },
    window: {},   // 能力帧缺省桩：委托层零请求，能力判定在弹窗内部
    openContactSupportModal: () => { contactOpens++; },
    openSupportersModal: () => { supOpens++; },
    syncSettingsScroll: () => {},
    pluginRequest: () => { pluginCalls++; },
  };
  vm.runInNewContext(clickSource, context);
  handler({ target: { closest: sel => sel === '.zu-settings-supporters' ? {} : null } });
  assert.equal(supOpens, 1);
  assert.equal(contactOpens, 0, '一次点击只开名单弹窗');
  assert.equal(pluginCalls, 0, '委托分支零请求');
  handler({ target: { closest: sel => sel === '.zu-settings-contact' ? {} : null } });
  assert.equal(contactOpens, 1, 'contact 分支不受影响');
  assert.equal(supOpens, 1);
});

/* ==================== T066 R1：启动只读在途窗口 vs 分帧推送 ====================
 * 场景（A02 复核记录的假阴性窗口）：启动只读（market-config-get）在途期间，未读翻转的分帧先并入槽；
 * 迟到的启动回包是发出时刻的旧快照（同 revision、无 unread 键）——修复前经 zuCommunityPrefMerge 的
 * 「同 revision 未读位刷新」分支把已并入的未读位打回假（假阴性、下一次未读变化才自愈）。
 * 修复：回包与槽同 revision 时整帧跳过（同 revision 偏好布尔 CAS 恒等，回包无新信息）；
 * 槽空／更高 revision 回包照常走原合并规则。手法与 tests/community-pref-overlay.test.cjs 同族：
 * VM 切片＋桩，零真实 IPC、零定时器。 */
const T025_BLOCK = sliceOverlay('  /* ==================== T025 社区偏好投影', 'catch (eCmtySeed) { }\n  }', { file: 'src/overlay/00-boot-state-i18n.js', includeEnd: true });

function makeT025World(opts) {
  opts = opts || {};
  const syncs = { a: 0, b: 0 };
  const instances = [
    { syncUpdate: function () { syncs.a++; } },
    { syncUpdate: function () { syncs.b++; } },
  ];
  const state = { communityPref: null, pluginUpdate: null };
  const win = {};
  if (opts.initialProject) win.__zusagePluginState = opts.initialProject;
  const bootRequests = [];
  const context = {
    state: state,
    instances: instances,
    window: win,
    stale: function () { return false; },
    zuFeatureEnabled: function () { return true; },
    scanRateLines: function () { },
    pluginRequest: function (action, extra, done) { bootRequests.push({ action: action, done: done }); return 'cfg-' + bootRequests.length; },
  };
  vm.runInNewContext(T025_BLOCK, context);
  return {
    state: state, win: win, syncs: syncs, bootRequests: bootRequests,
    merge: function (pref) { return context.zuCommunityPrefMerge(pref); },
    update: function (s) { context.window.__zusagePluginUpdate(s); },
    bootOnce: function () { context.zuCommunityPrefBootOnce(); },
  };
}

test('T066 R1: 迟到的同 revision 启动回包不回打已并入的未读位；槽空回包照常并入；更高 revision 回包仍接受', () => {
  const w = makeT025World();
  w.bootOnce();
  assert.equal(w.bootRequests.length, 1, '前置：槽空发出一次启动只读');
  assert.equal(w.merge({ sidebarVisible: true, revision: 4, unread: true }), true, '前置：在途窗口里同 revision 未读翻转分帧先入槽');
  assert.ok(w.state.communityUnread === true, '前置：未读位已并入槽');
  w.bootRequests[0].done({ ok: true, config: {}, status: null, community: { sidebarVisible: true, revision: 4 } });
  assert.ok(w.state.communityPref.revision === 4 && w.state.communityPref.sidebarVisible === true, '槽不被迟到回包改写');
  assert.ok(w.state.communityUnread === true, 'R1 修复点：未读位不被迟到的同 revision 回包打回假');
  assert.ok(w.syncs.a === 1 && w.syncs.b === 1, '迟到回包零额外实例通知（帧并入时的通知不重复）');

  const w2 = makeT025World();
  w2.bootOnce();
  w2.bootRequests[0].done({ ok: true, community: { sidebarVisible: true, revision: 2, unread: true } });
  assert.ok(w2.state.communityPref.revision === 2 && w2.state.communityPref.sidebarVisible === true, '槽空回包照常入槽（启动只读本职）');
  assert.ok(w2.state.communityUnread === true, '槽空回包的未读位照常采纳');

  const w3 = makeT025World();
  w3.bootOnce();
  assert.equal(w3.merge({ sidebarVisible: false, revision: 3, unread: true }), true, '前置：分帧先入槽 r3');
  w3.bootRequests[0].done({ ok: true, community: { sidebarVisible: true, revision: 5 } });
  assert.ok(w3.state.communityPref.revision === 5 && w3.state.communityPref.sidebarVisible === true, '更高 revision 迟到回包照常入槽（可能是更新的偏好写）');
  assert.ok(w3.state.communityUnread === false, '更高 revision 回包无未读位＝按无未读采纳（后续帧纠正）');
});
