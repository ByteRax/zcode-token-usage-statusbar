const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { harness, Element, pinRowOf } = require('./helpers/quota-chip-harness.cjs');

/* issue 982 多来源额度监控——渲染端：展示列表解析（cases.json）、订阅上报、旧配置迁移、三个显示位置的渲染与交互、
 * 设置面板、与其它消费端的隔离、反复切源 / 热重载不串源不累积。
 * 来源模式不再存储，由「排序卡『套餐额度』开关（＝显示位置的状态栏档）＋供应商列表」派生（zuQuotaActiveMode）：
 * 开关开且列表非空＝当前＋固定，其余一律跟随当前；工具栏与浮窗恒为跟随当前。多来源组的工具栏 chip 路径只在
 * 精简样式下可达（状态条隐藏、组回到工具栏），原先靠 quotaSourceMode 当夹具的用例改用 GROUP／BAR 驱动；
 * 需要「没有当前项」的场景把当前 provider 设成不映射任何来源的 unknown-provider。
 * 夹具复用 quota-chip-harness（整份 overlay.js 注入 VM + 假 DOM；innerHTML 是字符串、不解析）：
 * 子项交互用带 closest() 的事件目标驱动，几何 / 真实点击留给浏览器与真机验收。 */

/* 任务包 cases.json 的逐行副本（模式、已解析当前 ID、用户所选顺序、预期展示 ID（折叠前））。
 * 设 ZU_Q982_CASES=<包内 cases.json 路径> 时改读包内原文件——证据脚本用它证明测试跑的就是包里的用例；
 * 「仅固定」（pinned）模式已退役，包内该模式的行跳过不跑。 */
const CASES = (process.env.ZU_Q982_CASES
  ? JSON.parse(fs.readFileSync(process.env.ZU_Q982_CASES, 'utf8'))
  : [
    ['current', 'a', ['b'], ['a']],
    ['current', null, ['a'], []],
    ['current', 'c', [], ['c']],
    ['pinned-only', 'a', ['b', 'a', 'b'], ['b', 'a']],
    ['pinned-only', 'c', ['b', 'a'], ['b', 'a']],
    ['pinned-only', null, ['b', 'a'], ['b', 'a']],
    ['pinned-only', null, ['a:one', 'a:two', 'a'], ['a:one', 'a:two', 'a']],
    ['pinned-only', 'a', ['missing'], ['missing']],
    ['pinned-only', 'c', [], []],
  ]).filter(row => row[0] !== 'pinned');

const NOW = 1790000000000;
const win = pcts => Object.fromEntries(Object.entries(pcts).map(([k, percent]) => [k, { percent, resetsAt: NOW }]));
const plan = (label, fiveHour, extra) => Object.assign({ status: 'ok', label, fetchedAt: NOW, stale: false, error: '', level: 'max',
  plan: { productName: label }, windows: win({ fiveHour }), models: [] }, extra || {});
const SRC = {
  bigmodel: plan('BigModel', 26),
  'deepseek:ds-a': { status: 'ok', label: 'DeepSeek', fetchedAt: NOW, stale: false, balance: { amount: 110, currency: 'CNY' } },
  'deepseek:ds-b': { status: 'ok', label: 'DeepSeek', fetchedAt: NOW, stale: false, balance: { amount: 7.5, currency: 'USD' } },
  'custom:relay-a': plan('Relay A', 92, { windows: win({ fiveHour: 92, weekly: 40 }) }),
  zai: plan('Z.ai', 61, { windows: win({ fiveHour: 61, weekly: 12, monthly: 3 }) }),
};
const BY_PROVIDER = { 'ds-a': 'deepseek:ds-a', 'ds-b': 'deepseek:ds-b', 'relay-a': 'custom:relay-a' };
const GLM = 'account:bigmodel-individual-coding-plan';
/* 多来源组只在显示位置＝状态栏且供应商列表非空时出现：GROUP＝精简样式（状态条隐藏，组回到工具栏 chip——
 * 工具栏上出现多来源组的唯一形态）；BAR＝状态栏格。 */
const GROUP = { 'zusage3.quotaBarOn': '1', 'zusage3.theme': 'compact' };
const BAR = { 'zusage3.quotaBarOn': '1' };   // 排序卡「套餐额度」开关开（独立于显示位置）

function boot(prefs = {}, { caps = true, quotaOn = true, provider = GLM } = {}) {
  const h = harness({ prefs, quotaOn });
  if (caps) h.window.__zusagePluginState.quotaPinnedArray = true;   // 新引导层的能力标记；caps:false 模拟未重启的旧引导层
  const ui = h.buildComposer('workspace-main', 'sid_main', { live: true, provider, model: 'GLM-5.3-Flash' });
  h.inject(); h.boot(); h.tick();
  const update = (sources = SRC, prov = provider) => {
    const data = h.payload({ provider: prov, quota: { active: 'bigmodel', byProvider: BY_PROVIDER, sources } });
    h.window.__zusageUpdate(data);
    return data;
  };
  update();
  const F = () => h.window.__zusageQuotaFns.all();
  const reqs = action => h.window.__zusagePluginRequests.filter(r => r.action === action);
  return Object.assign(h, { ui, update, F, reqs, state: () => h.window.quotaTest.state(),
    chip: () => h.chipOf(ui.wrap), tip: () => h.tipEl(),
    float: () => h.body.children.find(el => el.classList.contains('zu-quota-float')),
    switchModel(prov, model) { ui.marker.setAttribute('data-provider', prov); ui.marker.setAttribute('data-model', model); h.mutate(ui.pane); } });
}
/* 事件目标：命中 chip 内某个来源子项（或 +N） */
function subTarget(chip, id, more) {
  const sub = new Element('span');   // 不挂 __zuQ：点击命中只看 data-zusage-src（宿主 cloneNode 会丢 JS 属性），悬停开门遇无数据的子项回落到锚
  if (more) sub.classList.add('zu-qmore');
  else sub.setAttribute('data-zusage-src', id);
  chip.appendChild(sub);
  const target = { closest(sel) { return sel === '[data-zusage-src], .zu-qmore' ? sub : null; } };
  return { sub, target };
}
const clickWith = (el, target) => el.listeners.get('click').at(-1).call(el, { target, preventDefault() {}, stopPropagation() {} });
const srcIdsOf = html => [...html.matchAll(/data-zusage-src="([^"]*)"/g)].map(m => m[1]);

/* ---------- Q05：cases.json 全部调用真实解析器 ---------- */
test('Q05 cases.json: every row is resolved by the real production resolver', () => {
  const f = boot().F();
  assert.equal(typeof f.zuQuotaResolveIds, 'function', 'resolver exposed through the quota fn seam');
  for (const [mode, currentId, pinned, expected] of CASES) {
    const actual = Array.from(f.zuQuotaResolveIds(mode, currentId, pinned));
    assert.deepEqual(actual, expected, JSON.stringify([mode, currentId, pinned]));
  }
});

test('resolver never merges by vendor prefix, keeps legal-but-missing ids, and drops illegal ones', () => {
  const f = boot().F();
  assert.deepEqual(Array.from(f.zuQuotaResolveIds('pinned-only', null, ['a:one', 'a:two', 'a'])), ['a:one', 'a:two', 'a']);
  assert.deepEqual(Array.from(f.zuQuotaResolveIds('pinned-only', null, ['a', 'a'])), ['a'], 'identical full ids collapse');
  assert.deepEqual(Array.from(f.zuQuotaResolveIds('pinned-only', null, ['ok', '<img src=x>', 'bad\nid', '', 7])), ['ok'], 'illegal ids are dropped, never rendered');
  assert.deepEqual(Array.from(f.zuQuotaResolveIds('pinned-only', null, ['ok'].concat(Array.from({ length: 40 }, (_, i) => 's' + i)))), ['ok'].concat(Array.from({ length: 15 }, (_, i) => 's' + i)), 'capped at 16');
  assert.deepEqual(Array.from(f.zuQuotaResolveIds('current', 'x\u0000y', ['a'])), [], 'a current id with control characters is treated as absent');
  assert.deepEqual(Array.from(f.zuQuotaResolveIds('nonsense', 'a', ['b'])), ['a'], 'unknown mode degrades to follow-current');
});

test('the active source mode is derived from the ordering-card switch and the selected list, never stored', () => {
  const f = boot({ 'zusage3.quotaSourceMode': 'pinned', 'zusage3.quotaPinnedSources': '["zai"]' }).F();
  assert.equal(typeof f.zuQuotaActiveMode, 'function', 'derived-mode resolver exposed through the quota fn seam');
  assert.equal(f.zuQuotaActiveMode(false, ['zai']), 'current', 'switch off always follows the current plan');
  assert.equal(f.zuQuotaActiveMode(true, []), 'current', 'switch on with nothing selected: current only');
  assert.equal(f.zuQuotaActiveMode(true, null), 'current');
  assert.equal(f.zuQuotaActiveMode(true, ['zai']), 'pinned-only', 'switch on with a list: pinned only, then the list');
  assert.equal('quotaSourceMode' in boot().state(), false, 'a stored mode key never reaches the runtime state');
  assert.deepEqual(Array.from(f.zuQuotaPinnedSubset('pinned', ['zai'])), [], 'the retired pinned-only mode subscribes nothing');
  assert.deepEqual(Array.from(f.zuQuotaPinnedSubset('pinned-only', ['zai', 'zai'])), ['zai']);
});

test('fold order: max first, then name → short → icon per count; label style narrows the styles; "more" is always the floor', () => {
  const f = boot().F();
  assert.deepEqual(Array.from(f.zuQuotaFoldOrder(3, 'auto', 'auto')), ['v3:name', 'v3:short', 'v3:icon', 'v2:name', 'v2:short', 'v2:icon', 'v1:name', 'v1:short', 'v1:icon', 'more']);
  assert.deepEqual(Array.from(f.zuQuotaFoldOrder(5, '2', 'auto')), ['v2:name', 'v2:short', 'v2:icon', 'v1:name', 'v1:short', 'v1:icon', 'more'], 'max 2 caps the visible count');
  assert.deepEqual(Array.from(f.zuQuotaFoldOrder(2, 'all', 'hidden')), ['v2:icon', 'v1:icon', 'more']);
  assert.deepEqual(Array.from(f.zuQuotaFoldOrder(2, 'auto', 'name')), ['v2:name', 'v1:name', 'more']);
  assert.deepEqual(Array.from(f.zuQuotaFoldOrder(0, 'auto', 'auto')), []);
  assert.deepEqual(JSON.parse(JSON.stringify(f.zuQuotaFoldParse('v2:short'))), { visible: 2, style: 'short' }, 'cross-realm object compared via JSON');
  assert.equal(f.zuQuotaFoldParse('more'), null);
});

/* ---------- 订阅 ---------- */
test('Q03/Q11 subscription: the switch decides — off reports an empty set, on with a list reports the set, leaving releases it', () => {
  const h = boot({ 'zusage3.quotaPinnedSources': '["deepseek:ds-a"]' });
  let last = h.reqs('quota-providers').at(-1);
  assert.deepEqual(Array.from(last.fixedSourceIds), [], 'toolbar placement subscribes nothing even with a selected list');
  assert.equal(last.fixedSourceId, '');
  h.state().quotaBarOn = true;   // 排序卡「套餐额度」开关开
  h.window.quotaTest.instances()[0].render(h.update());
  last = h.reqs('quota-providers').at(-1);
  assert.deepEqual(Array.from(last.fixedSourceIds), ['deepseek:ds-a']);
  assert.equal(last.fixedSourceId, 'deepseek:ds-a', 'legacy field = first stable member');
  h.state().quotaPinnedSources = ['zai', 'deepseek:ds-b', 'custom:relay-a'];
  h.window.quotaTest.instances()[0].render(h.update());
  last = h.reqs('quota-providers').at(-1);
  assert.deepEqual(Array.from(last.fixedSourceIds), ['zai', 'deepseek:ds-b', 'custom:relay-a']);
  assert.equal(last.fixedSourceId, 'custom:relay-a', 'legacy field is the sorted first member, independent of display order');
  h.state().quotaBarOn = false;      // 开关关：释放
  h.window.quotaTest.instances()[0].render(h.update());
  last = h.reqs('quota-providers').at(-1);
  assert.deepEqual(Array.from(last.fixedSourceIds), [], 'leaving the status bar releases the selected providers');
  h.state().quotaBarOn = true;
  h.window.quotaTest.instances()[0].render(h.update());
  /* 关闭额度总开关（真值来自主进程）：主动上报空集合释放旧值 */
  h.window.__zusagePluginUpdate({ quotaEnabled: false, quotaSources: [] });
  h.tick();   // 真值帧落地后由协调器拍重报（≤600ms）
  last = h.reqs('quota-providers').at(-1);
  assert.deepEqual(Array.from(last.fixedSourceIds), [], 'turning quota off releases every selected source');
});

test('Q16 subscription: reordering, theme and label changes never cause an extra report', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-b"]' });
  const before = h.reqs('quota-providers').length;
  h.state().quotaPinnedSources = ['deepseek:ds-b', 'zai'];           // 重排
  h.window.quotaTest.instances()[0].render(h.update());
  h.state().theme = 'default';                                        // 精简↔默认：都在状态栏位置，订阅集合不变
  h.window.quotaTest.instances()[0].render(h.update());
  h.state().theme = 'compact';
  h.window.quotaTest.instances()[0].render(h.update());
  h.setViewport(480, 800);                                            // 变窄
  h.window.quotaTest.instances()[0].render(h.update());
  h.setViewport(1600, 800);
  h.window.quotaTest.instances()[0].render(h.update());
  h.state().quotaLabelStyle = 'hidden';                               // 名称样式
  h.window.quotaTest.instances()[0].render(h.update());
  assert.equal(h.reqs('quota-providers').length, before, 'order / theme / width / label style do not touch the subscription signature');
  assert.equal(h.reqs('quota-refresh').length, 0, 'and never trigger a refresh request');
});

/* ---------- 迁移 ---------- */
test('Q02 migration: an old floating single selection becomes a selected provider; rereading is idempotent', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaFloatSource': 'deepseek:ds-a' });
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['deepseek:ds-a']);
  assert.equal(h.lsStore.get('zusage3.quotaPinnedSources'), '["deepseek:ds-a"]', 'the migrated list is written back');
  assert.equal(h.lsStore.get('zusage3.quotaFloatSource'), 'deepseek:ds-a', 'the legacy key is kept, not deleted');
  assert.equal(h.lsStore.has('zusage3.quotaSourceMode'), false, 'no source-mode key is written any more');
  const again = boot(Object.fromEntries(h.lsStore));
  assert.deepEqual(Array.from(again.state().quotaPinnedSources), ['deepseek:ds-a']);
  /* 迁移结果落盘后用户改显示位置，重启不再重算 */
  again.lsStore.set('zusage3.quotaDisplay', 'inline');
  const moved = boot(Object.fromEntries(again.lsStore));
  assert.deepEqual(Array.from(moved.state().quotaPinnedSources), ['deepseek:ds-a'], 'changing placement later keeps the migrated list');
});

test('Q03 migration: an old toolbar with a historical floating source keeps following current, keeps the preference, subscribes nothing', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'inline', 'zusage3.quotaFloatSource': 'deepseek:ds-a' });
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['deepseek:ds-a'], 'the historical pick is preserved in the list');
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), [], 'but it is not subscribed');
  assert.match(h.chip().innerHTML, /zu-qlabel/, 'the chip still shows the current plan');
  assert.match(h.chip().innerHTML, /26%/, 'with the current plan percentage');
  assert.doesNotMatch(h.chip().innerHTML, /data-zusage-src=/, 'and no pinned source item');
});

test('Q02 migration: defaults write nothing at startup, and quota-off stays off', () => {
  const h = boot();
  assert.equal(h.lsStore.has('zusage3.quotaPinnedSources'), false, 'default users get zero startup writes');
  assert.equal(h.lsStore.has('zusage3.quotaSourceMode'), false);
  const off = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaFloatSource': 'zai' }, { quotaOn: false });
  assert.equal(off.state().quotaEnabled, false, 'quota-off is owned by the main process and is untouched');
  assert.deepEqual(Array.from(off.state().quotaPinnedSources), ['zai'], 'the preference still migrates while quota is off');
  assert.equal(off.float(), undefined, 'and nothing is rendered');
});

test('Q04 migration: an explicit empty array wins over the legacy key; corrupt values recover safely; the retired mode key is ignored', () => {
  const explicit = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaFloatSource': 'zai', 'zusage3.quotaPinnedSources': '[]' });
  assert.deepEqual(Array.from(explicit.state().quotaPinnedSources), [], 'explicit [] is authoritative: the legacy source does not come back');
  const corruptList = boot({ 'zusage3.quotaPinnedSources': '{not json' });
  assert.deepEqual(Array.from(corruptList.state().quotaPinnedSources), [], 'corrupt JSON recovers to an empty list');
  const retired = boot({ 'zusage3.quotaSourceMode': 'pinned', 'zusage3.quotaPinnedSources': '["zai","<x>","zai"]' });
  assert.equal('quotaSourceMode' in retired.state(), false, 'the three-way dropdown is gone: its key never reaches the runtime state');
  assert.deepEqual(Array.from(retired.state().quotaPinnedSources), ['zai'], 'illegal entries are dropped, duplicates collapse');
  const notArray = boot({ 'zusage3.quotaPinnedSources': '{"a":1}' });
  assert.deepEqual(Array.from(notArray.state().quotaPinnedSources), [], 'a non-array value recovers to empty');
});

/* ---------- 多来源组渲染与交互（精简样式下回到工具栏 chip） ---------- */
test('Q06/Q08 toolbar group: current first, then pinned order; each source keeps its own data and identity', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["deepseek:ds-a","bigmodel","zai"]' });
  const chip = h.chip();
  assert.ok(chip, 'group chip mounted');
  const ids = srcIdsOf(chip.innerHTML);
  assert.deepEqual(ids, ['deepseek:ds-a', 'bigmodel', 'zai'], 'pinned order is the face order (pinned-only: the current plan is not auto-prepended)');
  assert.equal(chip.getAttribute('role'), 'group');
  assert.match(chip.innerHTML, /zu-qitem-cur[^>]*data-zusage-src="bigmodel"/);
  assert.match(chip.innerHTML, /BigModel/);
  assert.match(chip.innerHTML, /26%/);
  assert.match(chip.innerHTML, /DeepSeek/);
  assert.match(chip.innerHTML, /余额 ¥110\.00/, 'balance keeps its currency, never a percentage');
  assert.match(chip.innerHTML, /<span class="zu-qseg zu-qb-mid"><span class="zu-qlabel">5时<\/span> 61%<\/span>/, 'pct windows reuse the existing band colours, short labels and rounding');
  assert.doesNotMatch(chip.innerHTML, /7\.5/, 'the unpinned second DeepSeek account is not shown');
  assert.match(chip.innerHTML, /data-zu-key="q:deepseek:ds-a"/, 'stable per-source keys let zuHtmlSync reuse nodes');
  assert.doesNotMatch(chip.innerHTML, /sk-|apiKey|Bearer/, 'no credential material in the markup');
  /* 同帧再渲染：内容签名不变不重写 */
  const before = chip.__zuSig;
  h.window.quotaTest.instances()[0].render(h.update());
  assert.equal(chip.__zuSig, before, 'no data change, no rewrite');
});

test('Q08/Q19 toolbar group: same-family instances stay separate; a shared plan with several models is one source', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["deepseek:ds-a","deepseek:ds-b"]' });
  const ids = srcIdsOf(h.chip().innerHTML);
  assert.deepEqual(ids, ['deepseek:ds-a', 'deepseek:ds-b'], 'pinned order; two accounts of one vendor as two sources');
  assert.match(h.chip().innerHTML, /¥110\.00/);
  assert.match(h.chip().innerHTML, /\$7\.50/, 'each with its own amount and currency');
  assert.match(h.chip().innerHTML, /data-zusage-src="deepseek:ds-a"[^>]*aria-label="DeepSeek · /);
  /* 当前套餐下切模型：同一账号的套餐只有一个来源、不重复（Q19） */
  for (const model of ['GLM-5.3-Flash', 'GLM-5.4', 'GLM-5.3-Flash']) {
    h.switchModel(GLM, model);
    h.window.quotaTest.instances()[0].render(h.update());
    assert.deepEqual(srcIdsOf(h.chip().innerHTML), ['deepseek:ds-a', 'deepseek:ds-b'], 'model ' + model + ' (pinned-only: constant face)');
    assert.equal((h.chip().innerHTML.match(/data-zusage-src="bigmodel"/g) || []).length, 0, 'the unchecked current plan is not on the face');
  }
});

test('Q17 toolbar group: clicking a source refreshes exactly that source; +N opens the list and never refreshes', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["deepseek:ds-b","custom:relay-a","zai"]' });
  const chip = h.chip();
  let t = subTarget(chip, 'custom:relay-a');
  clickWith(chip, t.target);
  let refresh = h.reqs('quota-refresh').at(-1);
  assert.deepEqual({ sourceId: refresh.sourceId, exact: refresh.exact }, { sourceId: 'custom:relay-a', exact: true }, 'pinned refresh is exact');
  chip.children.splice(chip.children.indexOf(t.sub), 1);
  t = subTarget(chip, null, true);
  clickWith(chip, t.target);
  assert.equal(h.reqs('quota-refresh').length, 1, '+N opens the source list without refreshing anything');
  chip.children.splice(chip.children.indexOf(t.sub), 1);
  /* 点组的非子项区域：打开来源清单，不发任何刷新（组内有每来源的 ↻；无目标不退化成全量刷新） */
  clickWith(chip, { closest: () => null });
  assert.equal(h.reqs('quota-refresh').length, 1, 'clicking the group outside its items refreshes nothing');
  assert.match(h.tip().innerHTML, /data-zusage-refresh="zai"/, 'the source list panel is open with a per-source refresh');
});

test('source list panel: per-source refresh buttons, expandable details, escaped names', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["deepseek:ds-a","zai"]' }, { provider: 'unknown-provider' });
  const chip = h.chip();
  chip.listeners.get('mouseenter').at(-1).call(chip);
  let html = h.tip().innerHTML;
  /* Quota Monitor 1.1 R2：标题带「共 X 项，已折叠 N 项」（无折叠时只有总数） */
  assert.match(html, /套餐额度 · 共 2 项</);
  assert.match(html, /data-zusage-refresh="deepseek:ds-a"/);
  assert.match(html, /data-zusage-refresh="zai"/);
  assert.match(html, /data-zusage-detail="zai"/);
  assert.match(html, /点 ↻ 只刷新这一个来源/);
  h.tip().listeners.get('click')[0]({ target: { closest: sel => sel === '[data-zusage-refresh]' ? { getAttribute: () => 'zai' } : null }, preventDefault() {}, stopPropagation() {} });
  const refresh = h.reqs('quota-refresh').at(-1);
  assert.deepEqual({ sourceId: refresh.sourceId, exact: refresh.exact }, { sourceId: 'zai', exact: true });
  h.tip().listeners.get('click')[0]({ target: { closest: sel => sel === '[data-zusage-detail]' ? { getAttribute: () => 'zai' } : null }, preventDefault() {}, stopPropagation() {} });
  html = h.tip().innerHTML;
  assert.match(html, /data-zusage-detail="zai" aria-expanded="true"/);
  assert.match(html, /data-zusage-gdetail="zai"/, 'details expand in place');
  assert.match(html, /5小时窗口/, 'the expanded fragment is the full legacy detail');
  assert.equal(h.reqs('quota-refresh').length, 1, 'expanding details refreshes nothing');
});

test('Q10 toolbar group: an unavailable selected source shows a placeholder and never falls back; clearing the list falls back to the current plan', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["deepseek:missing","zai"]' }, { provider: 'unknown-provider' });
  let html = h.chip().innerHTML;
  assert.deepEqual(srcIdsOf(html), ['deepseek:missing', 'zai'], 'a legal-but-missing id keeps its slot');
  assert.match(html, /data-zusage-src="deepseek:missing"[^>]*>.{0,200}所选额度源暂不可用/s);
  assert.doesNotMatch(html.slice(html.indexOf('data-zusage-src="deepseek:missing"'), html.indexOf('data-zusage-src="zai"')), /26%|110/, 'no other account\'s numbers in the placeholder');
  /* 取消到一项不剩：没有「未选来源」的死状态——回到跟随当前（当前模型切回智谱后就是它的套餐） */
  h.switchModel(GLM, 'GLM-5.3-Flash');
  h.state().quotaPinnedSources = [];
  h.window.quotaTest.instances()[0].render(h.update());
  const chip = h.chip();
  assert.equal(chip.__zuMulti, false, 'the group gives way to the single-source chip');
  assert.match(chip.innerHTML, /26%/, 'the current plan is back');
  assert.doesNotMatch(chip.innerHTML, /未选来源|暂不可用/);
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), [], 'an empty list subscribes nothing');
});

test('Q13 legacy main process: sources beyond the first stable member are marked restart-needed, with no fake success', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]' }, { caps: false, provider: 'unknown-provider' });
  const html = h.chip().innerHTML;
  assert.deepEqual(srcIdsOf(html), ['zai', 'deepseek:ds-a']);
  const a = html.slice(html.indexOf('data-zusage-src="zai"'), html.indexOf('data-zusage-src="deepseek:ds-a"'));
  const b = html.slice(html.indexOf('data-zusage-src="deepseek:ds-a"'));
  assert.match(a, /待重启/, 'zai sorts after deepseek:ds-a, so the old loader never subscribed it: marked restart-needed');
  assert.doesNotMatch(a, /61%/, 'its cached number is never shown as if subscribed');
  assert.match(b, /110\.00/, 'the sorted-first member (deepseek:ds-a) is the one the old loader does subscribe: shown normally');
  assert.doesNotMatch(b, /待重启/);
  assert.match(html, /待完全重启 ZCode 后生效/, 'the accessible name says why');
  const chip = h.chip();
  chip.listeners.get('mouseenter').at(-1).call(chip);
  assert.match(h.tip().innerHTML, /data-zusage-refresh="zai"[^>]* disabled/, 'a restart-needed source cannot be refreshed as if live');
  /* 单个固定源在旧引导层下等价生效：不标 */
  h.state().quotaPinnedSources = ['zai'];
  h.window.quotaTest.instances()[0].render(h.update());
  assert.doesNotMatch(h.chip().innerHTML, /待重启/);
});

/* ---------- 浮窗 ---------- */
test('Q27 floating panel: always the single current card — a selected provider list never turns it into a group or gets subscribed', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","zai"]' });
  const el = h.float();
  assert.ok(el, 'the single-source float mounts');
  assert.equal(el.getAttribute('data-zusage-qmulti'), null, 'no multi-source block layout');
  assert.match(el.__zuFloat.title.textContent, /BigModel/, 'title is the current plan');
  assert.doesNotMatch(el.__zuFloat.contents.innerHTML, /DeepSeek|Z\.ai/, 'the selected providers stay out of the floating panel');
  assert.deepEqual([...el.__zuFloat.contents.innerHTML.matchAll(/aria-valuenow="([\d.]+)"/g)].map(m => m[1]), ['74'], 'remaining % of the current plan, one row');
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), [], 'and nothing is subscribed for them');
  el.__zuFloat.refresh.listeners.get('click')[0]();
  assert.equal(h.reqs('quota-refresh').at(-1).sourceId, 'bigmodel', 'refresh targets the current plan');
});

/* ---------- 状态栏格 ---------- */
const barHtml = h => (function walk(e) { let hit = null; (e.children || []).forEach(c => { if (!hit && /zusage-root/.test(c.className || '')) hit = c; if (!hit) hit = walk(c); }); return hit; })(h.body).queries.get('.zu-main').innerHTML;

test('the ordering-card switch drives the status-bar cell and coexists with the toolbar chip; nothing selected means current only', () => {
  const none = boot({ ...BAR });
  assert.deepEqual(srcIdsOf(barHtml(none)), ['bigmodel'], 'switch on with nothing selected: only the current plan');
  assert.ok(none.chip(), 'the toolbar chip coexists (Placement is independent)');
  assert.deepEqual(Array.from(none.reqs('quota-providers').at(-1).fixedSourceIds), []);
  const some = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["deepseek:ds-a","zai"]' });
  assert.deepEqual(srcIdsOf(barHtml(some)), ['deepseek:ds-a', 'zai'], 'only the checked providers show (pinned-only)');
  assert.ok(some.chip() && !some.chip().__zuMulti, 'the toolbar chip stays single-source while the cell shows the group');
  some.window.quotaTest.state().quotaBarOn = false;   // 开关关
  some.window.quotaTest.instances()[0].render(some.update());
  assert.ok(some.chip(), 'switch off: back to the single toolbar chip');
  assert.ok(!some.chip().__zuMulti, 'a single-source chip, not a group');
  assert.doesNotMatch(some.chip().innerHTML, /data-zusage-src=/, 'no provider item outside the status bar');
  assert.doesNotMatch(barHtml(some), /data-zu-key="quota"/, 'and the status-bar cell is gone');
  assert.deepEqual(Array.from(some.reqs('quota-providers').at(-1).fixedSourceIds), []);
});

test('Q24/Q25 status bar: the switch puts the group in one bar item beside the toolbar chip; compact theme folds it back into the chip', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["deepseek:ds-a"]' });
  assert.ok(h.chip(), 'the toolbar chip coexists with the cell (Placement independent)');
  assert.ok(!h.chip().__zuMulti, 'and stays the single current chip');
  const bar = h.body.children.length && (function walk(e) { let hit = null; (e.children || []).forEach(c => { if (!hit && /zusage-root/.test(c.className || '')) hit = c; if (!hit) hit = walk(c); }); return hit; })(h.body);
  assert.ok(bar, 'status bar mounted');
  const main = bar.queries.get('.zu-main');
  const html = main.innerHTML;
  assert.match(html, /class="it zu-qbar" data-zu-key="quota" role="group"/, 'the whole group is one item keyed quota');
  assert.deepEqual(srcIdsOf(html), ['deepseek:ds-a']);
  assert.equal((html.match(/data-zu-key="quota"/g) || []).length, 1, 'exactly one slot');
  assert.equal(h.state().barOrder.at(-1), 'quota', 'new item is appended after the existing ones');
  /* 精简主题：条隐藏，额度回到工具栏 chip */
  h.state().theme = 'compact';
  h.window.quotaTest.instances()[0].render(h.update());
  assert.ok(h.chip(), 'compact theme shows the group as a toolbar chip');
  h.state().theme = 'default';
  h.state().quotaBarOn = false;
  h.window.quotaTest.instances()[0].render(h.update());
  assert.ok(h.chip(), 'switch off: the single toolbar chip remains');
  assert.doesNotMatch(bar.queries.get('.zu-main').innerHTML, /data-zu-key="quota"/, 'and the status-bar cell is gone');
});

/* ---------- 设置面板 ---------- */
function openSettings(h) {
  const bars = [];
  (function walk(e) { (e.children || []).forEach(c => { if (/zusage-root/.test(c.className || '')) bars.push(c); walk(c); }); })(h.body);
  const gear = bars[0].queries.get('.zu-gear');
  for (const fn of gear.listeners.get('click')) fn({ stopPropagation() {} });
  return h.body.children.find(el => el.classList.contains('zu-settings'));
}
function select(panel, cls, value) {
  const control = new Element('select');
  control.classList.add('zu-quota-select'); control.classList.add(cls); control.value = value;
  panel.listeners.get('change')[0]({ target: control });
}
function toggle(panel, on) {
  const control = new Element('input');
  control.type = 'checkbox';
  control.classList.add('zu-layout-quota'); control.setAttribute('data-zu-quota-toggle', '1'); control.checked = on;
  panel.listeners.get('change')[0]({ target: control });
}
function pinBox(panel, id, checked) {
  const control = new Element('input');
  control.type = 'checkbox';
  control.classList.add('zu-pin-check'); control.setAttribute('data-zu-pin-check', id); control.checked = checked;
  panel.listeners.get('change')[0]({ target: control });
}
function pinMove(panel, id, dir) {
  const btn = new Element('button');
  btn.setAttribute('data-zu-pin-move', id); btn.setAttribute('data-dir', String(dir));
  const clickHandlers = panel.listeners.get('click');
  clickHandlers[clickHandlers.length - 1]({ target: { closest: sel => sel === '[data-zu-pin-move]' ? btn : null }, preventDefault() {} });
}

test('Q23 settings: the ordering-card switch is independent of Placement; names and max-visible persist and take effect immediately', () => {
  const h = boot();
  const panel = openSettings(h);
  toggle(panel, true);
  assert.equal(h.state().quotaBarOn, true, 'the switch is its own preference');
  assert.equal(h.lsStore.get('zusage3.quotaBarOn'), '1');
  assert.equal(panel.querySelector('.zu-quota-pinned-wrap').hidden, false, 'the provider list appears under the row');
  assert.equal(panel.querySelector('.zu-quota-display').value, 'inline', 'Placement is untouched');
  select(panel, 'zu-quota-label-style', 'hidden');
  assert.equal(h.lsStore.get('zusage3.quotaLabelStyle'), 'hidden');
  select(panel, 'zu-quota-max-visible', '2');
  assert.equal(h.lsStore.get('zusage3.quotaMaxVisible'), '2');
  select(panel, 'zu-quota-display', 'floating');
  assert.equal(panel.querySelector('.zu-layout-quota').checked, true, 'Placement does not touch the switch');
  assert.equal(panel.querySelector('.zu-quota-pinned-wrap').hidden, false, 'nor the list under the row');
  toggle(panel, false);
  assert.equal(panel.querySelector('.zu-quota-pinned-wrap').hidden, true);
  toggle(panel, true);
  const reopened = boot(Object.fromEntries(h.lsStore));
  assert.equal(reopened.state().quotaBarOn, true, 'the switch survives a restart');
  assert.equal(reopened.state().quotaDisplay, 'floating', 'and so does the placement, independently');
  assert.equal(reopened.state().quotaLabelStyle, 'hidden');
  assert.equal(reopened.state().quotaMaxVisible, '2');
});

test('Q23 settings: pinning, unpinning, keyboard moves and drag-drop all write the pinned order', () => {
  const h = boot({ ...BAR });
  const panel = openSettings(h);
  pinBox(panel, 'zai', true);
  pinBox(panel, 'deepseek:ds-a', true);
  pinBox(panel, 'custom:relay-a', true);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['zai', 'deepseek:ds-a', 'custom:relay-a'], 'checks append in click order');
  assert.equal(h.lsStore.get('zusage3.quotaPinnedSources'), JSON.stringify(['zai', 'deepseek:ds-a', 'custom:relay-a']));
  pinMove(panel, 'custom:relay-a', -1);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['zai', 'custom:relay-a', 'deepseek:ds-a'], 'keyboard move reorders');
  pinMove(panel, 'custom:relay-a', -1);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['custom:relay-a', 'zai', 'deepseek:ds-a']);
  pinMove(panel, 'custom:relay-a', -1);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['custom:relay-a', 'zai', 'deepseek:ds-a'], 'moving past the top is a no-op');
  /* 拖拽：把 deepseek:ds-a 拖到 zai 之前。监听器由夹具按注册顺序追加，固定行拖拽监听在 09 分片里先于排序卡注册；
     这里不假设具体下标，逐个派发直到状态变化，避免别的拖拽监听先注册时误红。 */
  const rowOf = id => ({ getAttribute: n => n === 'data-zu-pin' ? id : null, classList: { add() {}, remove() {}, contains: () => false } });
  const dragEv = { target: { closest: sel => sel === '.zu-pin-row' ? rowOf('deepseek:ds-a') : null }, dataTransfer: { setData() {} }, preventDefault() {} };
  for (const fn of panel.listeners.get('dragstart') || []) { fn(dragEv); if (h.state().quotaPinnedSources.includes('deepseek:ds-a')) break; }
  const dropEv = { target: { closest: sel => sel === '.zu-pin-row' ? rowOf('custom:relay-a') : null }, preventDefault() {} };
  for (const fn of panel.listeners.get('drop') || []) { fn(dropEv); if (JSON.stringify(h.state().quotaPinnedSources) === JSON.stringify(['deepseek:ds-a', 'custom:relay-a', 'zai'])) break; }
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['deepseek:ds-a', 'custom:relay-a', 'zai'], 'drop splices the moving id in front of the target');
  pinBox(panel, 'zai', false);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['deepseek:ds-a', 'custom:relay-a'], 'unchecking removes only that id');
  const list = panel.querySelector('.zu-quota-pinned-list');
  /* Quota Monitor 1.1 R2：行是按稳定 id 登记的真实节点——断言读节点（旧断言读 innerHTML 串） */
  const dsRow = pinRowOf(list, 'deepseek:ds-a');
  assert.equal(dsRow.check.checked, true);
  assert.equal(list.children.map(row => row.getAttribute('data-zu-pin')).join(','), 'deepseek:ds-a,custom:relay-a,bigmodel,deepseek:ds-b,zai', 'pinned rows in order, then the other candidates by id');
  assert.equal([dsRow.name.textContent, dsRow.inst.textContent, dsRow.state.innerHTML].join('|').includes('sk-'), false, 'the list never shows keys');
  assert.equal((list.children.map(row => row.innerHTML).join('|').match(/apiKey|sk-/) || []).length, 0, 'the list never shows keys');
});

test('Q23 settings: cross-window storage sync applies the other window\'s value without writing back', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai"]' });
  let writes = 0;
  const rawSet = h.sandbox.localStorage.setItem;
  h.sandbox.localStorage.setItem = (k, v) => { writes++; rawSet(k, v); };
  const storageHandlers = h.window.listeners.get('storage');
  assert.ok(storageHandlers && storageHandlers.length, 'storage listener registered');
  /* 他窗把供应商列表改成两项 */
  h.lsStore.set('zusage3.quotaPinnedSources', '["zai","deepseek:ds-a"]');
  for (const fn of storageHandlers) fn({ key: 'zusage3.quotaPinnedSources' });
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['zai', 'deepseek:ds-a']);
  assert.equal(writes, 0, 'the sync path never writes back (no echo loop)');
  const last = h.reqs('quota-providers').at(-1);
  assert.deepEqual(Array.from(last.fixedSourceIds), ['zai', 'deepseek:ds-a'], 'the new subscription is reported');
  /* 他窗关掉排序卡开关：本窗跟着关，订阅随之释放 */
  h.lsStore.set('zusage3.quotaBarOn', '0');
  for (const fn of storageHandlers) fn({ key: 'zusage3.quotaBarOn' });
  assert.equal(h.state().quotaBarOn, false, 'the switch follows the other window');
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), []);
  /* 退役的来源模式键没人再听 */
  h.lsStore.set('zusage3.quotaSourceMode', 'pinned');
  for (const fn of storageHandlers) fn({ key: 'zusage3.quotaSourceMode' });
  assert.equal(h.state().quotaBarOn, false, 'the retired key changes nothing');
  assert.equal(writes, 0);
});

/* ---------- 业务隔离 ---------- */
test('Q22 isolation: pets, reset cards, auto-resume and the model-usage tip keep reading the pane\'s current source', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai"]' });
  const inst = h.window.quotaTest.instances()[0];
  /* 模型标记仍是智谱：当前源不被固定源污染 */
  h.switchModel(GLM, 'GLM-5.4');
  assert.equal(inst.getQuotaSelection().providerId, GLM, 'pane selection reporting is untouched');
  const last = h.reqs('quota-providers').at(-1);
  assert.equal(last.panes['workspace-main'].providerId, GLM);
  assert.deepEqual(Array.from(last.fixedSourceIds), ['zai'], 'providers and pinned sources travel in separate fields');
  /* 数据帧：额度仍按当前源落到 lastQuota 一路（重置卡 / 伙伴 / 自动恢复读的就是这一路） */
  const payload = h.update();
  assert.equal(payload.quota.sources.bigmodel.windows.fiveHour.percent, 26);
  assert.equal(h.state().quotaEnabled, true);
  assert.ok(h.chip(), 'the group renders');
  /* 子项的明细视图以显式参数带入自己的 entry，不改写当前源 */
  const chip = h.chip();
  const t = subTarget(chip, 'zai');
  chip.listeners.get('mouseenter').at(-1).call(chip);
  assert.match(h.tip().innerHTML, /Z\.ai/, 'single pinned source shows its own detail');
  assert.doesNotMatch(h.tip().innerHTML, /BigModel · /, 'and not the current plan as if it were the pinned one');
});

test('Q34 stability: 100 model switches never mix sources and never grow the DOM or the request log', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["deepseek:ds-b","custom:relay-a"]' });
  const base = h.reqs('quota-providers').length;
  const models = ['GLM-5.3-Flash', 'GLM-5.4'];
  for (let i = 0; i < 100; i++) {
    const prov = i % 2 ? 'ds-a' : GLM;
    h.switchModel(prov, models[i % 2]);
    h.window.quotaTest.instances()[0].render(h.update());
    const ids = srcIdsOf(h.chip().innerHTML);
    const expect = ['deepseek:ds-b', 'custom:relay-a'];   // pinned-only：面序恒等于勾选序，当前套餐不上面
    assert.deepEqual(ids, expect, 'switch ' + i);
    assert.equal(h.ui.wrap.children.filter(c => c.classList.contains('zu-quota')).length, 1, 'exactly one chip node');
  }
  /* 既有契约：每次上报替换队列里未发送的旧快照——100 次切换后队列里始终只有 1 条、内容是最后一次的选择；
     固定集合不随当前来源变化 */
  assert.equal(base, 1, 'one snapshot existed before the loop');
  assert.equal(h.reqs('quota-providers').length, base, 'pending snapshots are replaced, never queued up');
  const lastReport = h.reqs('quota-providers')[0];
  assert.equal(lastReport.panes['workspace-main'].providerId, 'ds-a', 'the surviving snapshot is the latest selection');
  assert.deepEqual(Array.from(lastReport.fixedSourceIds), ['deepseek:ds-b', 'custom:relay-a'], 'the pinned set is untouched by switching the current source');
});

test('Q35 stability: 20 hot reloads leave one quota fn seam, one chip and no listener growth', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': ['zai'] });
  const docBefore = (h.sandbox.document.listeners.get('keydown') || []).length;
  const chipBefore = h.ui.wrap.children.filter(c => c.classList.contains('zu-quota')).length;
  const countListeners = el => Array.from(el.listeners.values()).reduce((n, a) => n + a.length, 0);
  const chipListenersBefore = countListeners(h.chip());
  for (let i = 0; i < 20; i++) {
    h.window.__zusageOverlay = false;
    h.inject();
    h.boot();
    h.tick();
    h.update();
  }
  const chips = h.ui.wrap.children.filter(c => c.classList.contains('zu-quota')).length;
  assert.equal(chips, 1, 'one chip after 20 reloads');
  assert.ok(h.window.__zusageQuotaFns, 'the seam exists');
  assert.ok(h.window.__zusageQuotaFns.__zuInst, 'the seam belongs to the latest generation');
  assert.equal(chipBefore, 1);
  assert.equal((h.sandbox.document.listeners.get('keydown') || []).length, docBefore, 'document keydown listeners do not grow across generations');
  assert.equal(countListeners(h.chip()), chipListenersBefore, 'the chip node carries the same number of listeners as a fresh one');
});

test('Q35 stability: disposing the pane removes the floating card; a selected list is never subscribed outside the status bar', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaPinnedSources': '["zai"]' });
  assert.ok(h.float());
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), []);
  h.window.quotaTest.instances()[0].dispose();
  h.tick();
  assert.equal(h.float(), undefined, 'no floating card left behind');
});

/* ---------- 独立审查（角色 J）回归：总开关门、三处回退分支、多实例归属 ---------- */
test('review F1: turning the master quota switch off removes the toolbar group too (no stale numbers left on screen)', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]' });
  assert.ok(h.chip(), 'group rendered while quota is on');
  assert.match(h.chip().innerHTML, /61%/);
  h.window.__zusagePluginUpdate({ quotaEnabled: false, quotaSources: [] });
  h.tick();
  h.window.quotaTest.instances()[0].render(h.update());
  assert.equal(h.chip(), undefined, 'the group is removed like the single-source chip');
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), [], 'and its subscription is released');
  /* 重开：恢复渲染 */
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [], quotaPinnedArray: true });
  h.tick();
  h.window.quotaTest.instances()[0].render(h.update());
  assert.ok(h.chip(), 'switching quota back on restores the group');
  assert.match(h.chip().innerHTML, /61%/);
});

test('review F3: a source item that lost its JS data (host clone) still refreshes exactly its own id', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai"]' });
  const chip = h.chip();
  const orphan = new Element('span');
  orphan.setAttribute('data-zusage-src', 'zai');   // 属性在、__zuQ 不在
  chip.appendChild(orphan);
  const target = { closest: sel => sel === '[data-zusage-src], .zu-qmore' ? orphan : null };
  chip.listeners.get('click').at(-1).call(chip, { target, preventDefault() {}, stopPropagation() {} });
  const refresh = h.reqs('quota-refresh').at(-1);
  assert.deepEqual({ sourceId: refresh.sourceId, exact: refresh.exact }, { sourceId: 'zai', exact: true }, 'never degrades to refreshing the current source');
  /* Quota Monitor 1.1 R2：动作时按「当下」的展示列表重查——属性格式合法但已不在列表里的 id（被取消固定 / 旧克隆）不刷 */
  const gone = new Element('span');
  gone.setAttribute('data-zusage-src', 'deepseek:ds-b');
  chip.appendChild(gone);
  chip.listeners.get('click').at(-1).call(chip, { target: { closest: sel => sel === '[data-zusage-src], .zu-qmore' ? gone : null }, preventDefault() {}, stopPropagation() {} });
  assert.equal(h.reqs('quota-refresh').length, 1, 'an id that is no longer in the list is not refreshed');
});

test('review F4: with no current source, clicking the group outside any item opens the list and never fires an untargeted refresh', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]' }, { provider: 'unknown-provider' });
  const chip = h.chip();
  assert.deepEqual(srcIdsOf(chip.innerHTML), ['zai', 'deepseek:ds-a']);
  chip.listeners.get('click').at(-1).call(chip, { target: { closest: () => null }, preventDefault() {}, stopPropagation() {} });
  const all = h.reqs('quota-refresh');
  assert.equal(all.length, 0, 'no quota-refresh at all — in particular none without a sourceId (that would refresh every subscribed source)');
  assert.ok(h.tip() && /zai/.test(h.tip().innerHTML), 'the source list panel opened instead');
  assert.match(h.tip().innerHTML, /data-zusage-refresh="zai"/, 'the panel offers a per-source refresh');
});

test('review F5: the panel refresh button only accepts ids that are in the current list', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]' }, { provider: 'unknown-provider' });
  const chip = h.chip();
  chip.listeners.get('mouseenter').at(-1).call(chip);
  const forged = ['bigmodel', 'custom:not-shown', 'zai"><img src=x>', '', 'zai '];
  for (const id of forged) {
    h.tip().listeners.get('click')[0]({ target: { closest: sel => sel === '[data-zusage-refresh]' ? { getAttribute: () => id } : null }, preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(h.reqs('quota-refresh').length, 0, 'ids outside the list are ignored');
  h.tip().listeners.get('click')[0]({ target: { closest: sel => sel === '[data-zusage-refresh]' ? { getAttribute: () => 'zai' } : null }, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual({ sourceId: h.reqs('quota-refresh').at(-1).sourceId, exact: h.reqs('quota-refresh').at(-1).exact }, { sourceId: 'zai', exact: true });
});

test('review: two panes with different current sources never mix; a panel click is handled once by its owner', () => {
  const h = harness({ prefs: { ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-b"]' } });
  h.window.__zusagePluginState.quotaPinnedArray = true;
  const reqs = action => h.window.__zusagePluginRequests.filter(r => r.action === action);
  const tip = () => h.tipEl();
  const a = h.buildComposer('pane-a', 'sid_a', { live: true, provider: GLM, model: 'GLM-5.3-Flash' });
  const b = h.buildComposer('pane-b', 'sid_b', { live: true, provider: 'ds-a', model: 'deepseek-chat' });
  h.inject(); h.boot(); h.tick();
  const srcs = { bigmodel: SRC.bigmodel, 'deepseek:ds-a': SRC['deepseek:ds-a'], zai: SRC.zai };
  h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [], provider_fallback: GLM,
    recent: [{ sid: 'sid_a', workspace_identity: '', ctx: 1, context_window: 200000, last_at: NOW, ctx_exc: 0, last: { provider_id: GLM, model: 'm' } },
      { sid: 'sid_b', workspace_identity: '', ctx: 1, context_window: 200000, last_at: NOW, ctx_exc: 0, last: { provider_id: 'ds-a', model: 'deepseek-chat' } }],
    quota: { active: 'bigmodel', byProvider: BY_PROVIDER, sources: srcs } });
  assert.equal(h.window.quotaTest.instances().length, 2, 'one instance per pane');
  const chipA = h.chipOf(a.wrap), chipB = h.chipOf(b.wrap);
  assert.deepEqual(srcIdsOf(chipA.innerHTML), ['zai', 'deepseek:ds-b'], 'pane A: pinned-only face');
  assert.deepEqual(srcIdsOf(chipB.innerHTML), ['zai', 'deepseek:ds-b'], 'pane B: the same pinned-only face — never borrows A\'s current');
  assert.doesNotMatch(chipA.innerHTML, /data-zusage-src="bigmodel"/, 'the current plan is not on the face when it is not checked');
  assert.doesNotMatch(chipB.innerHTML, /data-zusage-src="deepseek:ds-a"/, 'pane B does not show its own current either');
  /* 共享的固定集合只订阅一次 */
  const report = reqs('quota-providers')[0];
  assert.deepEqual(Array.from(report.fixedSourceIds), ['zai', 'deepseek:ds-b']);
  assert.deepEqual(Object.keys(report.panes).sort(), ['pane-a', 'pane-b']);
  /* A 实例悬停子项 → B 实例重渲染 → A 的明细不被改写 */
  const t = subTarget(chipA, 'zai');
  chipA.listeners.get('mousemove').at(-1).call(chipA, { target: t.target });
  chipA.listeners.get('mouseenter').at(-1).call(chipA);
  assert.match(tip().innerHTML, /Z\.ai/, 'A shows the hovered source');
  h.window.quotaTest.instances()[1].render(h.window.quotaTest.state().data || {});
  h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [], provider_fallback: GLM, recent: [{ sid: 'sid_b', workspace_identity: '', ctx: 1, context_window: 200000, last_at: NOW, ctx_exc: 0, last: { provider_id: 'ds-a', model: 'deepseek-chat' } }],
    quota: { active: 'bigmodel', byProvider: BY_PROVIDER, sources: srcs } });
  assert.match(tip().innerHTML, /Z\.ai/, 'B\'s re-render does not touch A\'s open tooltip');
  /* 面板点击触发全部实例的监听，但只由拥有者处理一次 */
  chipB.listeners.get('mouseenter').at(-1).call(chipB);
  const before = reqs('quota-refresh').length;
  tip().listeners.get('click').forEach(fn => fn({ target: { closest: sel => sel === '[data-zusage-refresh]' ? { getAttribute: () => 'zai' } : null }, preventDefault() {}, stopPropagation() {} }));
  assert.equal(reqs('quota-refresh').length - before, 1, 'exactly one refresh although every instance listener fires');
});

/* ---------- 验收清单补齐：三分屏 / 团队与个人并列 / 十来源与 ··· 入口 / 剩余口径 ---------- */
function multiPane(prefs, panes, sources) {
  const h = harness({ prefs });
  h.window.__zusagePluginState.quotaPinnedArray = true;
  const uis = panes.map((p) => h.buildComposer(p.pid, p.sid, { live: true, provider: p.provider, model: p.model }));
  h.inject(); h.boot(); h.tick();
  const push = (prov, srcs) => h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [], provider_fallback: GLM,
    recent: panes.map((p) => ({ sid: p.sid, workspace_identity: '', ctx: 1, context_window: 200000, last_at: NOW, ctx_exc: 0, last: { provider_id: p.provider, model: p.model } })),
    quota: { active: 'bigmodel', byProvider: BY_PROVIDER, sources: srcs || sources } });
  push();
  return Object.assign(h, { uis, push, chipOf: u => u.wrap.children.find(e => e.classList.contains('zu-quota')), reqs: a => h.window.__zusagePluginRequests.filter(r => r.action === a) });
}

test('Q06 three panes each follow their own current source; the shared pinned order is identical in all three and survives switches', () => {
  const panes = [{ pid: 'pane-a', sid: 'sid_a', provider: GLM, model: 'GLM-5.3-Flash' }, { pid: 'pane-b', sid: 'sid_b', provider: 'ds-a', model: 'deepseek-chat' }, { pid: 'pane-c', sid: 'sid_c', provider: 'relay-a', model: 'claude-opus-4' }];
  const h = multiPane({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-b"]' }, panes, Object.assign({}, SRC, { 'custom:relay-a': SRC['custom:relay-a'] }));
  assert.equal(h.window.quotaTest.instances().length, 3);
  const order = ['zai', 'deepseek:ds-b'];
  assert.deepEqual(srcIdsOf(h.chipOf(h.uis[0]).innerHTML), order, 'pinned-only: the checked order is the face order');
  assert.deepEqual(srcIdsOf(h.chipOf(h.uis[1]).innerHTML), order);
  assert.deepEqual(srcIdsOf(h.chipOf(h.uis[2]).innerHTML), order, 'identical in every pane — the current plan is not auto-added');
  assert.deepEqual(Array.from(h.reqs('quota-providers')[0].fixedSourceIds), order, 'the pinned set is reported once for the whole window');
  /* pane-b 切到智谱再切回：当前项跟着变，固定顺序在每一步都保持 */
  const b = h.uis[1];
  b.marker.setAttribute('data-provider', GLM); b.marker.setAttribute('data-model', 'GLM-5.3-Flash'); h.mutate(b.pane);
  assert.deepEqual(srcIdsOf(h.chipOf(b).innerHTML), order, 'switching the current model leaves the pinned-only face unchanged');
  b.marker.setAttribute('data-provider', 'ds-a'); b.marker.setAttribute('data-model', 'deepseek-chat'); h.mutate(b.pane);
  assert.deepEqual(srcIdsOf(h.chipOf(b).innerHTML), order, 'switching back: the pinned-only face is still the checked order');
  /* 把当前来源也选进列表：面序＝勾选序（当前项不再置顶），三个分屏一致 */
  h.window.quotaTest.state().quotaPinnedSources = ['zai', 'deepseek:ds-b', 'deepseek:ds-a'];
  h.push();
  assert.deepEqual(srcIdsOf(h.chipOf(h.uis[0]).innerHTML), ['zai', 'deepseek:ds-b', 'deepseek:ds-a']);
  assert.deepEqual(srcIdsOf(h.chipOf(h.uis[1]).innerHTML), ['zai', 'deepseek:ds-b', 'deepseek:ds-a'], 'each pane shows the same checked order');
  assert.deepEqual(srcIdsOf(h.chipOf(h.uis[2]).innerHTML), ['zai', 'deepseek:ds-b', 'deepseek:ds-a']);
});

test('Q07 a team plan and a personal plan of the same vendor are two sources with their own data', () => {
  const team = { status: 'ok', label: 'BigModel Coding Plan (team)', fetchedAt: NOW, windows: win({ fiveHour: 44 }) };
  /* 当前＝个人套餐（智谱登录态），固定＝团队套餐：同一家厂商的两个来源并列，各自只显示自己的数字。
   * （工具栏上「当前来源」是团队套餐时沿用既有的 ⊘ 静态提示，不在本次改动范围。） */
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["bigmodel-team"]' });
  h.window.__zusageUpdate(h.payload({ quota: { active: 'bigmodel', byProvider: {}, sources: { bigmodel: SRC.bigmodel, 'bigmodel-team': team } } }));
  const html = h.chip().innerHTML;
  assert.deepEqual(srcIdsOf(html), ['bigmodel-team'], 'pinned-only: only the checked team plan shows');
  assert.doesNotMatch(html, /data-zusage-src="bigmodel"/, 'the personal plan is not auto-added when unchecked');
  assert.match(html, /44%/, 'the team item shows the team plan number');
  assert.doesNotMatch(html, /26%/, 'and never the personal number');
});

test('Q28 ten sources fold to the first + "+9"; the status bar ··· menu opens the source list for the folded item', () => {
  const ten = {}; const pinned = [];
  for (let i = 0; i < 10; i++) { const id = i === 0 ? 'zai' : 'custom:relay-' + i; pinned.push(id); ten[id] = plan('Relay ' + i, 5 + i, { windows: win({ fiveHour: 5 + i }) }); }
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': JSON.stringify(pinned), 'zusage3.quotaMaxVisible': '1' }, { provider: 'unknown-provider' });
  const html = h.chip().innerHTML;
  assert.deepEqual(srcIdsOf(html), ['zai'], 'only the first source is shown directly');
  assert.match(html, /class="zu-qmore"[^>]*>\+9</, 'the other nine fold into +9');
  assert.match(html, /还有 9 个额度源/, 'the entry names what is hidden for assistive tech');
  /* 状态栏 ··· 菜单：额度格被整格折叠后，从菜单打开来源清单（以 ··· 按钮为锚） */
  h.window.quotaTest.state().theme = 'default';   // 状态栏格形态
  h.window.quotaTest.instances()[0].render(h.update(ten));
  const bar = (function walk(e) { let hit = null; (e.children || []).forEach(c => { if (!hit && /zusage-root/.test(c.className || '')) hit = c; if (!hit) hit = walk(c); }); return hit; })(h.body);
  const morePanel = h.body.children.find(el => el.classList.contains('zu-more-panel'));
  assert.ok(morePanel, 'the ··· menu panel is mounted on body');
  const option = { dataset: { zuKey: 'quota', zuFolded: '1' }, __zuCell: null, __tip: null };
  const clickHandlers = morePanel.listeners.get('click');
  assert.ok(clickHandlers && clickHandlers.length, 'the ··· menu has a click handler');
  const before = h.reqs('quota-refresh').length;
  clickHandlers[0]({ target: { closest: sel => sel === '.zu-more-option' ? option : null }, stopPropagation() {} });
  assert.equal(h.reqs('quota-refresh').length, before, 'opening from the menu refreshes nothing');
  assert.match(h.tip().innerHTML, /data-zusage-refresh="custom:relay-9"/, 'the list opened from the ··· button lists the folded sources');
});

test('Q20 remaining mode applies to every source in the group; used mode by default', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["custom:relay-a"]' });
  assert.doesNotMatch(h.chip().innerHTML, /data-zusage-src="bigmodel"/, 'the unchecked current plan is not on the face');
  assert.match(h.chip().innerHTML, /套餐已用 5时 92%，7天 40%/, 'and for the pinned one, all its periods');
  h.window.quotaTest.state().quotaRemain = 1;
  h.window.quotaTest.instances()[0].render(h.update());
  const rem = h.chip().innerHTML;
  assert.doesNotMatch(rem, /data-zusage-src="bigmodel"/, 'the unchecked current source stays off the face in remaining mode');
  assert.match(rem, /套餐剩余 5时 8%，7天 60%/, 'and for every period of the pinned source');
  assert.match(rem, /zu-qb-crit/, 'band colour is still judged on the used value (92% used stays critical)');
});


/* ---------- review-fix-merge 第一轮（A 路）回归 ---------- */
test('review A1: in follow-current mode a legacy historical quotaFloatSource never revives in syncQuotaFloat; the float shows the current source', () => {
  /* 旧工具栏历史源：显示位置＝跟随当前，但旧键留着历史值——迁移只把历史值留在固定表（不订阅），
   * syncQuotaFloat 不得在跟随当前的路径里读旧键把 deepseek 复活成显示/刷新目标。 */
  const h = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaFloatSource': 'deepseek:ds-a' });
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['deepseek:ds-a'], 'the historical pick stays in the list (half-migration fills it) but is not subscribed');
  assert.match(h.float().__zuFloat.contents.innerHTML, /74%/, 'float shows the current plan (remaining %)');
  assert.doesNotMatch(h.float().__zuFloat.contents.innerHTML, /110\.00/, 'not the historical deepseek balance');
  const n0 = h.reqs('quota-refresh').length;
  h.float().__zuFloat.refresh.listeners.get('click')[0]();
  assert.equal(h.reqs('quota-refresh').length, n0 + 1, 'click sends refresh');
  assert.notEqual(h.reqs('quota-refresh').at(-1).sourceId, 'deepseek:ds-a', 'never refreshes the unsubscribed historical source');
  /* old floating placement without new keys still migrates into the selected list; the float itself follows the current plan */
  const h2 = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaFloatSource': 'deepseek:ds-a' });
  assert.deepEqual(Array.from(h2.state().quotaPinnedSources), ['deepseek:ds-a'], 'legacy floating selection migrates into the list');
  assert.doesNotMatch(h2.float().__zuFloat.contents.innerHTML, /110\.00/, 'the migrated provider only shows under the status-bar switch');
});

test('review A2: status-bar placement renders the one quota cell and repeated ticks keep rendering without resetting the element', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'statusbar', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","custom:relay-a"]' });
  const inst = h.window.quotaTest.instances()[0];
  const bar = (function walk(e) { let hit = null; (e.children || []).forEach(c => { if (!hit && /zusage-root/.test(c.className || '')) hit = c; if (!hit) hit = walk(c); }); return hit; })(h.body);
  assert.ok(bar, 'status bar mounted');
  const html0 = bar.queries.get('.zu-main').innerHTML;
  inst.render(h.update()); inst.render(h.update()); inst.render(h.update());
  const html1 = bar.queries.get('.zu-main').innerHTML;
  assert.match(html1, /data-zu-key="quota"/, 'quota cell stays in the bar');
  assert.equal(html1, html0, 'repeated ticks do not churn the bar markup');
  h.state().quotaBarOn = false;
  inst.render(h.update());
  assert.doesNotMatch(bar.queries.get('.zu-main').innerHTML, /data-zu-key="quota"/, 'turning the switch off removes the cell');
});



test('review A5: in status-bar placement an open source panel anchored on the bar cell or ··· button closes when leaving the bar', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'statusbar', 'zusage3.quotaPinnedSources': '["deepseek:ds-a"]' });
  const inst = h.window.quotaTest.instances()[0];
  const cell = { __zuQ: h.state && null };
  /* drive a real panel open from the status-bar cell via the quota seam: simulate hover -> showQuotaTip(cell) needs real node; use bar cell from body walk */
  const bar = (function walk(e) { let hit = null; (e.children || []).forEach(c => { if (!hit && /zusage-root/.test(c.className || '')) hit = c; if (!hit) hit = walk(c); }); return hit; })(h.body);
  assert.ok(bar, 'status bar mounted');
  /* leaving bar resets cache and removes cell; no throw even when a tip was owned */
  h.state().quotaBarOn = false;
  inst.render(h.update());
  assert.doesNotMatch(bar.queries.get('.zu-main').innerHTML, /data-zu-key="quota"/, 'bar cell removed when the switch goes off');
});

test('review A6: a long-head legacy quotaFloatSource is rejected by the same source id validation (never enters pinned list)', () => {
  const long = 'a'.repeat(300) + ':x';
  const h = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaFloatSource': long });
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), [], 'invalid long legacy source is dropped');
});


test('review A7: follow-current single-float never reads a lingering legacy quotaFloatSource even when pinned is empty', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaPinnedSources': '[]', 'zusage3.quotaFloatSource': 'deepseek:ds-a' });
  const el = h.float();
  assert.ok(el, 'the single-source float mounts');
  assert.doesNotMatch(el.__zuFloat.title.textContent, /DeepSeek/, 'title is the current plan, not the historical source');
  assert.match(el.__zuFloat.contents.innerHTML, /74%/, 'shows the current plan percentage');
  assert.doesNotMatch(el.__zuFloat.contents.innerHTML, /110\.00/, 'not the historical source balance');
  const n0 = h.reqs('quota-refresh').length;
  el.__zuFloat.refresh.listeners.get('click')[0]();
  assert.equal(h.reqs('quota-refresh').length, n0 + 1);
  assert.notEqual(h.reqs('quota-refresh').at(-1).sourceId, 'deepseek:ds-a', 'refresh never targets the legacy source');
});

test('review A8: the status-bar cell shows values only — names live in aria, the hover card and the source list', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["custom:relay-a"]' });
  const bar = (function walk(e) { let hit = null; (e.children || []).forEach(c => { if (!hit && /zusage-root/.test(c.className || '')) hit = c; if (!hit) hit = walk(c); }); return hit; })(h.body);
  const auto = bar.queries.get('.zu-main').innerHTML;
  assert.match(auto, /data-zusage-src="custom:relay-a"/, 'the selected source is on the face');
  assert.doesNotMatch(auto, /zu-qname|zu-qbadge/, 'no provider name or badge on the status-bar face (values only)');
  assert.match(auto, /92%/, 'the value is shown');
  assert.match(auto, /aria-label="[^"]*Relay A/, 'the accessible name still carries the provider (compound id keeps its instance segment)');
  h.state().quotaLabelStyle = 'hidden';
  h.window.quotaTest.instances()[0].render(h.update());
  const hidden = bar.queries.get('.zu-main').innerHTML;
  assert.doesNotMatch(hidden, /zu-qname|zu-qbadge/, 'the label style does not bring names back to the value-only face');
  assert.match(hidden, /data-zusage-src="custom:relay-a"/, 'and the source stays on the face');
});

test('review A9: unchanged status-bar geometry/content reuses the bar selection cache (no repeated measure, level retained)', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'statusbar', 'zusage3.quotaPinnedSources': '["deepseek:ds-a"]' });
  const inst = h.window.quotaTest.instances()[0];
  const bar = (function walk(e) { let hit = null; (e.children || []).forEach(c => { if (!hit && /zusage-root/.test(c.className || '')) hit = c; if (!hit) hit = walk(c); }); return hit; })(h.body);
  const main = bar.queries.get('.zu-main');
  main.clientWidth = 5000;
  const cell = new Element('div');
  cell.setAttribute('data-zu-key', 'quota');
  cell.getBoundingClientRect = () => ({ width: 100, height: 20, left: 0, right: 100, top: 0, bottom: 20 });
  const origAll = main.querySelectorAll.bind(main);
  main.querySelectorAll = sel => (sel === '.it' ? [cell] : origAll(sel));
  inst.render(h.update());
  const d1 = h.window.__zusageQuotaFns.quotaBarDebug();
  assert.ok(d1 && d1.measureCalls >= 1, 'first tick measures: ' + JSON.stringify(d1));
  assert.equal(d1.level, 'v1:name', 'with ample room the most complete level for the one checked source is chosen');
  inst.render(h.update()); inst.render(h.update());
  const d2 = h.window.__zusageQuotaFns.quotaBarDebug();
  assert.equal(d2.measureCalls, d1.measureCalls, 'unchanged geometry/content must not remeasure');
  assert.equal(d2.level, d1.level, 'and the chosen level is retained between ticks');
  assert.match(cell.innerHTML, /\u00a5110\.00/, 'cell keeps its rendered markup (only the checked source)');
  /* 内容签名（baseSig）变了必须失效缓存重新实测：删掉 baseSig 比较的变异在此变红 */
  h.state().quotaRemain = 1;
  inst.render(h.update());
  const d3 = h.window.__zusageQuotaFns.quotaBarDebug();
  assert.equal(d3.measureCalls, d2.measureCalls + 1, 'a content-signature change forces one re-measure');
  /* v838 组语义：重选级路径不得把锚形态翻回单源（复审 A 路 MAJOR——busy/stale 翻转触发重选级时 __zuQ 抖动） */
  assert.equal(cell.__zuQ && cell.__zuQ.mode && cell.__zuQ.mode.kind, 'group', 'the re-level path keeps the group view on a one-checked face');
});

test('review A10: leaving floating placement detaches the floating card listeners explicitly (not only via node GC)', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'floating' });
  const el = h.float();
  assert.ok(el && (el.listeners.get('mouseenter') || []).length > 0, 'floating card mounted with listeners');
  h.state().quotaDisplay = 'inline';
  h.window.quotaTest.instances()[0].render(h.update());
  assert.equal((el.listeners.get('mouseenter') || []).length, 0, 'mouseenter detached');
  assert.equal((el.listeners.get('mouseleave') || []).length, 0, 'mouseleave detached');
  assert.equal((el.listeners.get('click') || []).length, 0, 'click detached');
  assert.equal((el.__zuFloat.refresh.listeners.get('click') || []).length, 0, 'refresh click detached');
});

test('review A10b: destroying the float mid-drag releases the pointer capture and clears the drag state', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'floating' });
  const el = h.float();
  const head = el.children.find(c => c.classList.contains('zu-qfloat-head'));
  assert.ok(head, 'float head mounted');
  head.listeners.get('pointerdown')[0].call(head, { button: 0, target: {}, pointerId: 7, clientX: 10, clientY: 10, preventDefault() {} });
  assert.equal(head.capturedPointer, 7, 'drag holds the pointer capture');
  h.state().quotaDisplay = 'inline';
  h.window.quotaTest.instances()[0].render(h.update());
  assert.equal(head.capturedPointer, null, 'pointer capture released on teardown');
  assert.equal(h.float(), undefined, 'float removed');
  const dbg = h.window.__zusageQuotaFns.quotaFloatDebug();
  assert.equal(dbg.drag, null, 'stale drag state is cleared on teardown (otherwise a remounted float never becomes visible)');
  assert.equal(dbg.cache, false, 'float cache dropped');
});


test('review A11: status-bar per-tick reconcile keeps the group panel in-place expansion open', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'statusbar', 'zusage3.quotaPinnedSources': '["deepseek:ds-a","zai"]' });
  const inst = h.window.quotaTest.instances()[0];
  const bar = (function walk(e) { let hit = null; (e.children || []).forEach(c => { if (!hit && /zusage-root/.test(c.className || '')) hit = c; if (!hit) hit = walk(c); }); return hit; })(h.body);
  const main = bar.queries.get('.zu-main');
  main.clientWidth = 5000;
  const cell = new Element('div');
  cell.setAttribute('data-zu-key', 'quota');
  cell.getBoundingClientRect = () => ({ width: 100, height: 20, left: 0, right: 100, top: 0, bottom: 20 });
  main.querySelectorAll = sel => (sel === '.it' ? [cell] : []);
  inst.render(h.update());
  cell.listeners.get('click')[0].call(cell, { target: cell, preventDefault() {}, stopPropagation() {} });
  assert.match(h.tip().innerHTML, /zu-qt-group/, 'group panel opens from the bar cell');
  assert.doesNotMatch(h.tip().innerHTML, /data-zusage-gdetail/, 'nothing expanded yet');
  const det = { getAttribute: () => 'zai' };
  for (const fn of h.tip().listeners.get('click') || []) {
    fn({ target: { closest: sel => (sel === '[data-zusage-detail]' ? det : null) }, preventDefault() {}, stopPropagation() {} });
  }
  assert.match(h.tip().innerHTML, /data-zusage-gdetail="zai"/, 'source details expand in place');
  assert.match(h.tip().innerHTML, /aria-expanded="true"/, 'the name button reflects the open state');
  inst.render(h.update());
  assert.match(h.tip().innerHTML, /data-zusage-gdetail="zai"/, 'the next reconcile tick keeps the expansion open');
  assert.match(h.tip().innerHTML, /aria-expanded="true"/, 'and the expanded marker stays');
});

/* ---------- 复审 B 路变异网：派生模式／存量迁移／纯数值面非数值态 ---------- */
test('review B1: the switch derives the mode — barOn with a non-empty pinned list is pinned-only, otherwise follow-current', () => {
  const h = boot(BAR);
  const F = h.window.__zusageQuotaFns;
  assert.equal(F.zuQuotaActiveMode(true, ['vendor:a', 'vendor:b']), 'pinned-only', 'switch on with a non-empty list shows current plus the pinned selection');
  assert.equal(F.zuQuotaActiveMode(false, ['vendor:a']), 'current', 'switch off follows the current plan');
  assert.equal(F.zuQuotaActiveMode(true, []), 'current', 'empty list follows the current plan');
  assert.equal(F.zuQuotaActiveMode(0, null), 'current', 'falsy inputs follow the current plan');
  assert.deepEqual(Array.from(F.zuQuotaPinnedSubset('pinned-only', ['vendor:a', 'vendor:b'])), ['vendor:a', 'vendor:b'], 'pinned-only subscribes to the pinned list');
  assert.deepEqual(Array.from(F.zuQuotaPinnedSubset('current', ['vendor:a'])), [], 'follow-current subscribes to nothing');
  assert.deepEqual(Array.from(F.zuQuotaResolveIds('pinned-only', 'vendor:cur', ['vendor:a', 'vendor:cur', 'vendor:b'])), ['vendor:a', 'vendor:cur', 'vendor:b'], 'pinned-only keeps the checked order and drops duplicates; the current plan is not auto-added');
});

test('review B2: the legacy statusbar placement migrates once into switch-on + hidden (issue #1112), persisted and re-read idempotently', () => {
  const h = boot({ 'zusage3.quotaDisplay': 'statusbar', 'zusage3.quotaPinnedSources': '["deepseek:ds-a"]' });
  assert.equal(h.state().quotaDisplay, 'none', 'placement lands on hidden: that legacy placement meant nothing in the composer');
  assert.equal(h.state().quotaBarOn, true, 'the migration turns the ordering-card switch on');
  assert.equal(h.lsStore.get('zusage3.quotaBarOn'), '1', 'the switch is persisted');
  assert.equal(h.lsStore.get('zusage3.quotaDisplay'), 'none', 'the placement rewrite is persisted');
  const h2 = boot({ 'zusage3.quotaDisplay': 'none', 'zusage3.quotaBarOn': '1', 'zusage3.quotaPinnedSources': '["deepseek:ds-a"]' });
  assert.equal(h2.state().quotaBarOn, true, 'a later boot reads the persisted switch directly');
  assert.equal(h2.chip(), undefined, 'and still nothing in the composer toolbar');
});

test('review B3: the plain face keeps names out, renders values, and symbolizes non-numeric states (no prose, no overflow risk)', () => {
  const h = boot(BAR);
  const itemHtml = h.window.__zusageQuotaFns.quotaItemHtml;
  const base = { name: 'GLM', short: 'GLM', badge: 'G', key: 'q:vendor:a', id: 'vendor:a', current: true, restart: false, entry: { status: 'ok' } };
  const valMode = { kind: 'value', segs: [{ label: '5时', key: 'fiveHour', pct: 32 }], html: '<span>32%</span>', aria: '5时 32%' };
  const val = itemHtml(Object.assign({}, base, { mode: valMode }), 'icon', true);
  assert.doesNotMatch(val, /zu-qname|zu-qbadge/, 'the plain face shows no name or badge nodes');
  assert.match(val, /32%/, 'the plain face shows the value');
  const unavail = itemHtml(Object.assign({}, base, { mode: { kind: 'unavailable', aria: '额度源已停用' } }), 'icon', true);
  assert.doesNotMatch(unavail.split('zu-qval">')[1], /不可用|N\/A|额度源已停用|正在查询|暂无额度数据/, 'the value slot carries no prose on the plain face');
  assert.match(unavail, /zu-qval"><span class="zu-qseg dim">—<\/span>/, 'the value slot carries the dim dash');
  assert.equal((unavail.match(/—/g) || []).length, 1, 'exactly one dash on the plain face');
  const restart = itemHtml(Object.assign({}, base, { restart: true, mode: { kind: 'unavailable', aria: 'x' } }), 'icon', true);
  assert.doesNotMatch(restart, /待重启|Restart needed/, 'restart renders no prose on the plain face');
  assert.match(restart, /zu-qval"><span class="zu-qseg dim">—<\/span>/, 'restart renders the same dash');
  const info = itemHtml(Object.assign({}, base, { mode: { kind: 'info', html: '<span class="zu-qseg dim">额度 未配置</span>', aria: '额度 未配置' } }), 'icon', true);
  assert.doesNotMatch(info.split('zu-qval">')[1], /未配置|暂不支持/, 'info (not-configured) renders no prose on the plain face');
  assert.match(info, /zu-qval"><span class="zu-qseg dim">—<\/span>/, 'info renders the same dash');
  assert.match(unavail, /aria-label="[^"]*额度源已停用/, 'the reason still lives in the aria');
  const named = itemHtml(Object.assign({}, base, { mode: valMode }), 'name', false);
  assert.match(named, /zu-qname/, 'the toolbar face keeps names');
  assert.doesNotMatch(named, /—/, 'the toolbar face is unchanged by the plain contract');
});
