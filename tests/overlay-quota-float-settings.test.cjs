const assert = require('node:assert/strict');
const test = require('node:test');
const { harness, Element, pinRowOf } = require('./helpers/quota-chip-harness.cjs');

function openQuotaSettings(prefs = {}) {
  const h = harness({ prefs: { 'zusage3.sec': 'quota', ...prefs } });
  h.buildComposer('workspace-main', 'sid_main');
  h.inject();
  h.boot();
  h.tick();
  /* 面板关闭态不在文档：经齿轮公开打开路径拿到面板——真实打开带 .open 且已回填控件，
   * 不再手工给一个关闭态面板加类 */
  const bars = [];
  (function walk(e) { (e.children || []).forEach(c => { if (/zusage-root/.test(c.className || '')) bars.push(c); walk(c); }); })(h.body);
  const gear = bars.length ? bars[0].queries.get('.zu-gear') : null;
  assert.ok(gear && gear.listeners.get('click'), 'settings gear mounted');
  for (const fn of gear.listeners.get('click')) fn({ stopPropagation() {} });
  const panel = h.body.children.find(el => el.classList.contains('zu-settings'));
  assert.ok(panel && panel.classList.contains('open'), 'settings opened via gear');
  const state = h.window.quotaTest.state();
  const change = (selector, value, options) => {
    const control = panel.querySelector(`.${selector}`);
    control.classList.add('zu-quota-select');
    control.classList.add(selector);
    control.value = value;
    if (options) {
      control.options = options;
      control.selectedIndex = options.findIndex(option => option.value === value);
    }
    panel.listeners.get('change')[0]({ target: control });
  };
  /* issue 982：供应商多选列表的勾选 / 取消走 change 委托（原生复选框语义） */
  const pin = (id, checked) => {
    const control = new Element('input');
    control.type = 'checkbox';
    control.classList.add('zu-pin-check');
    control.setAttribute('data-zu-pin-check', id);
    control.checked = checked;
    panel.listeners.get('change')[0]({ target: control });
  };
  /* 排序卡「套餐额度」行的开关（＝显示位置的「状态栏」档）：change 委托里的 .zu-layout-quota 专分支 */
  const toggle = on => {
    const control = new Element('input');
    control.type = 'checkbox';
    control.classList.add('zu-layout-vis');
    control.classList.add('zu-layout-quota');
    control.setAttribute('data-zu-quota-toggle', '1');
    control.checked = on;
    panel.listeners.get('change')[0]({ target: control });
  };
  const pinList = () => panel.querySelector('.zu-quota-pinned-list');
  const pinWrap = () => panel.querySelector('.zu-quota-pinned-wrap');
  const lastProviders = () => h.window.__zusagePluginRequests.filter(request => request.action === 'quota-providers').at(-1);
  return { ...h, state, panel, change, pin, toggle, pinList, pinWrap, lastProviders };
}

test('quota display defaults remain backward-compatible and floating preferences persist', () => {
  const h = openQuotaSettings({
    'zusage3.quotaDisplay': 'obsolete',
    'zusage3.quotaFloatStyle': 'unknown',
    'zusage3.quotaFloatSource': 'invalid\nsource',
    'zusage3.quotaFloatOffset': '{"x":"4","y":8}',
  });
  assert.equal(h.state.quotaDisplay, 'inline');
  assert.equal(h.state.quotaFloatStyle, 'battery');
  assert.equal('quotaFloatSource' in h.state, false, 'the legacy single-source key is no longer runtime state');
  assert.equal(h.state.quotaFloatOffset, null);
  assert.equal(h.panel.querySelector('.zu-quota-float-style').disabled, true);
  /* 「额度来源」三选下拉已退役：来源模式不再存储，由排序卡开关（显示位置）与供应商列表派生；
     开关关着（输入框工具栏 / 浮窗）时列表整块隐藏、恒为跟随当前 */
  assert.equal('quotaSourceMode' in h.state, false, 'the source mode is derived, never stored');
  assert.equal(h.panel.querySelector('.zu-layout-quota').checked, false);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), []);
  assert.equal(h.pinWrap().hidden, true);
  assert.equal(h.panel.querySelector('.zu-quota-remain').disabled, false);

  h.change('zu-quota-display', 'floating');
  h.change('zu-quota-float-style', 'segments');
  assert.equal(h.panel.querySelector('.zu-quota-float-style').disabled, false);
  assert.equal(h.panel.querySelector('.zu-layout-quota').checked, false, 'the floating placement keeps the switch off');
  assert.equal(h.pinWrap().hidden, true);
  assert.equal(h.panel.querySelector('.zu-quota-remain').disabled, true);
  assert.equal(h.lsStore.get('zusage3.quotaDisplay'), 'floating');
  assert.equal(h.lsStore.get('zusage3.quotaFloatStyle'), 'segments');
  assert.equal(h.window.__zusagePluginRequests.some(request => request.action === 'quota'), false);

  const reopened = openQuotaSettings({ ...Object.fromEntries(h.lsStore), 'zusage3.quotaFloatOffset': '{"x":-24,"y":18}' });
  assert.equal(reopened.state.quotaDisplay, 'floating');
  assert.equal(reopened.state.quotaFloatStyle, 'segments');
  assert.deepEqual({ ...reopened.state.quotaFloatOffset }, { x: -24, y: 18 });
});

test('the ordering-card switch is independent of Placement and reveals the provider list under its row', () => {
  const h = openQuotaSettings();
  assert.equal(h.state.quotaBarOn, false);
  assert.equal(h.pinWrap().hidden, true, 'switch off: the provider list stays hidden');

  /* 开：只动自己的偏好；「显示位置」与工具栏 chip 原样（两者并存） */
  h.toggle(true);
  assert.equal(h.state.quotaBarOn, true);
  assert.equal(h.lsStore.get('zusage3.quotaBarOn'), '1');
  assert.equal(h.state.quotaDisplay, 'inline', 'Placement is untouched');
  assert.equal(h.panel.querySelector('.zu-quota-display').value, 'inline');
  assert.equal(h.panel.querySelector('.zu-layout-quota').checked, true);
  assert.equal(h.pinWrap().hidden, false, 'switch on: the provider list opens under the row');

  /* ⚙ 下拉改浮窗再改回：开关与列表原样（两处独立） */
  h.change('zu-quota-display', 'floating');
  assert.equal(h.panel.querySelector('.zu-layout-quota').checked, true);
  assert.equal(h.pinWrap().hidden, false);
  h.change('zu-quota-display', 'inline');

  /* 订阅随开关：选了的供应商只在开关开着时向主进程订阅；关掉即释放，选择本身原样保留 */
  h.toggle(true);
  const id = 'minimax:relay-west';
  h.pin(id, true);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), [id]);
  assert.deepEqual(Array.from(h.lastProviders().fixedSourceIds), [id]);
  h.toggle(false);
  assert.equal(h.state.quotaBarOn, false);
  assert.equal(h.lsStore.get('zusage3.quotaBarOn'), '0');
  assert.equal(h.pinWrap().hidden, true);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), [id], 'turning the switch off keeps the selected providers');
  assert.equal(h.lsStore.get('zusage3.quotaPinnedSources'), JSON.stringify([id]));
  assert.deepEqual(Array.from(h.lastProviders().fixedSourceIds), [], 'switch off releases the subscription');
  assert.equal(h.lastProviders().fixedSourceId, '');
  h.toggle(true);
  assert.deepEqual(Array.from(h.lastProviders().fixedSourceIds), [id], 'switch on subscribes again');
  assert.equal(h.lsStore.has('zusage3.quotaSourceMode'), false, 'no source-mode key is ever written');
});

test('a source mode stored by the old three-way dropdown is ignored: only the switch and the list decide', () => {
  const h = openQuotaSettings({
    'zusage3.quotaSourceMode': 'pinned',
    'zusage3.quotaPinnedSources': JSON.stringify(['deepseek:ds-a']),
  });
  assert.equal(h.state.quotaDisplay, 'inline', 'the stored placement is not touched by the upgrade');
  assert.equal('quotaSourceMode' in h.state, false);
  assert.equal(h.pinWrap().hidden, true);
  assert.equal(h.lsStore.get('zusage3.quotaSourceMode'), 'pinned', 'the retired key is left alone, never rewritten');
  h.toggle(true);
  assert.equal(h.pinWrap().hidden, false, 'the previously selected list is right there once the switch is on');
  assert.equal(pinRowOf(h.pinList(), 'deepseek:ds-a').check.checked, true);
  assert.deepEqual(Array.from(h.lastProviders().fixedSourceIds), ['deepseek:ds-a']);
});

test('a legacy "statusbar" placement migrates to the hidden placement with the ordering-card switch on (#1112)', () => {
  /* 旧「状态栏」档的本意就是「输入框内不出、只在状态条」：开关接管状态条格，显示位置落到「不显示」而不是回输入框工具栏 */
  const h = openQuotaSettings({ 'zusage3.quotaDisplay': 'statusbar' });
  assert.equal(h.state.quotaBarOn, true, 'the switch takes over the status-bar cell');
  assert.equal(h.state.quotaDisplay, 'none', 'nothing is left in the composer, as that placement meant');
  assert.equal(h.lsStore.get('zusage3.quotaDisplay'), 'none');
  assert.equal(h.lsStore.get('zusage3.quotaBarOn'), '1');
  assert.equal(h.panel.querySelector('.zu-quota-display').value, 'none');
});

test('pinned source list keeps exact source identity, escapes names, and reports the set', () => {
  const h = openQuotaSettings({ 'zusage3.quotaDisplay': 'statusbar' });
  const list = h.pinList();
  assert.equal(h.pinWrap().hidden, false);
  const id = 'minimax:relay<&west';
  const entry = { status: 'ok', label: 'MiniMax <West>', windows: { weekly: { percent: 32 } } };
  h.window.__zusageUpdate(h.payload({ quota: { sources: {
    [id]: entry,
    'minimax:relay-east': { ...entry, label: 'MiniMax East' },
    'unconfigured': { status: 'not_configured' },
  } } }));
  /* 候选＝已发现的可用来源；名称与实例后段走 textContent（节点级写入，不经 HTML 串），未出数据的来源不进候选。
   * Quota Monitor 1.1 R2：行是按稳定 id 登记的真实节点——断言读节点，不读 innerHTML 串。 */
  const rowIds = () => h.pinList().children.map(row => row.getAttribute('data-zu-pin'));
  assert.ok(rowIds().includes(id), 'the exact id is a candidate');
  assert.ok(rowIds().includes('minimax:relay-east'));
  assert.ok(!rowIds().includes('unconfigured'), 'a not_configured entry (额度 未配置) is not offered — configured providers only');
  const west = pinRowOf(list, id);
  assert.equal(west.check.getAttribute('data-zu-pin-check'), id);
  assert.equal(west.check.getAttribute('aria-label'), '显示 MiniMax <West> · relay<&west', 'the checkbox is named after what it does: show this provider');
  assert.equal(west.name.textContent, 'MiniMax <West>', 'the name is written as text, never as HTML');
  assert.equal(west.inst.textContent, 'relay<&west', 'the instance tail keeps the exact id characters');
  assert.equal(west.check.checked, false);

  h.pin(id, true);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), [id]);
  assert.equal(h.lsStore.get('zusage3.quotaPinnedSources'), JSON.stringify([id]));
  assert.deepEqual(Array.from(h.lastProviders().fixedSourceIds), [id]);
  assert.equal(h.lastProviders().fixedSourceId, id);
  assert.equal(h.pinList().children[0], west.row, 'the pinned row moves to the front as the same node');

  /* 来源失效：仍在列表里、标「暂不可用」、保持勾选，可取消；绝不回退成别的来源 */
  h.window.__zusageUpdate(h.payload({ quota: { sources: { 'minimax:relay-east': entry } } }));
  assert.equal(pinRowOf(list, id).check, west.check, 'the checkbox node survives the data update');
  assert.equal(west.check.checked, true);
  assert.match(west.state.innerHTML, /暂不可用/);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), [id]);

  h.pin(id, false);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), []);
  assert.equal(h.lsStore.get('zusage3.quotaPinnedSources'), '[]');
  assert.deepEqual(Array.from(h.lastProviders().fixedSourceIds), []);
  assert.equal(h.lastProviders().fixedSourceId, '');
});

test('the pinned list can select an independently configured plan before its first result', () => {
  const h = openQuotaSettings({ 'zusage3.quotaDisplay': 'statusbar' });
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'zcode-start', label: 'Start Plan', enabled: true, keyConfigured: true, status: 'idle' },
    { id: 'kimi', label: 'Kimi', enabled: true, keyConfigured: true, keySource: 'secrets', status: 'idle' },
    { id: 'minimax', label: 'MiniMax', enabled: true, keyConfigured: true, keySource: 'provider_config', status: 'idle' },
  ] });
  const rowIds = () => h.pinList().children.map(row => row.getAttribute('data-zu-pin'));
  assert.ok(rowIds().includes('zcode-start'), 'a known plan family is selectable before its first result');
  assert.ok(rowIds().includes('kimi'), 'an enabled source with its own key is selectable');
  assert.ok(rowIds().includes('minimax'), 'a provider-config-keyed source is offered too — enabled sources are all listed');
  assert.equal(pinRowOf(h.pinList(), 'zcode-start').name.textContent, 'Start Plan');
});

test('the candidate list only offers configured providers — sources with real data or host relays (custom:<pid>); enabled-but-keyless noise stays out', () => {
  const h = openQuotaSettings({ 'zusage3.quotaDisplay': 'statusbar', 'zusage3.quotaPinnedSources': JSON.stringify(['pinned-off-src']) });
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'on-src', label: 'On', enabled: true, status: 'idle' },
    { id: 'off-src', label: 'Off', enabled: false, status: 'idle' },
    { id: 'custom:relay', label: 'BX-GPT', enabled: false, keySource: 'provider_config', status: 'idle' },
    { id: 'hidden-src', label: 'Hidden', enabled: true, status: 'disabled' },
  ] });
  /* 条目侧：只有真查到过数据的源才「已配置」——⚙ 开关开着但没配 Key 的（无条目或 not_configured）不算 */
  h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [], provider_fallback: 'bigmodel',
    recent: [], quota: { active: 'on-src', byProvider: {}, sources: {
      'on-src': { status: 'ok', label: 'On', fetchedAt: 1790000000000, windows: { fiveHour: { percent: 39 } } },
      'zai-like': { status: 'not_configured', label: 'Z.ai' },
      'err-src': { status: 'auth_failed', label: 'Err', error: '401' },
    } } });
  h.change('quota');
  const rowIds = () => h.pinList().children.map(row => row.getAttribute('data-zu-pin'));
  assert.ok(rowIds().includes('on-src'), 'a source with real queried data is offered');
  assert.ok(rowIds().includes('custom:relay'), 'a host relay is offered without the settings toggle — provider_config means configured');
  const relayRow = pinRowOf(h.pinList(), 'custom:relay');
  assert.equal(relayRow.name.textContent, 'BX-GPT', 'the relay row is named by its own registry label, not the generic family (custom)');
  assert.ok(!rowIds().includes('off-src'), 'an enabled-flagged source without any queried data is not offered');
  assert.ok(!rowIds().includes('hidden-src'), 'a feature-hidden source is still excluded');
  assert.ok(!rowIds().includes('zai-like'), 'a not_configured entry (额度 未配置) is not offered');
  assert.ok(rowIds().includes('err-src'), 'a source with a real query error still counts as configured (it has credentials)');
  assert.ok(rowIds().includes('pinned-off-src'), 'an already-pinned id stays listed even when unconfigured');
});
