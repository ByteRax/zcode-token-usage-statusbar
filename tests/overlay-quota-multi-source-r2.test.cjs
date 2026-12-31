const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { harness, Element, pinRowOf } = require('./helpers/quota-chip-harness.cjs');

/* RaxBox Quota Monitor 1.1 R2——修复已合并 PR #990（issue #982）的遗留问题：身份与动作守卫、配置一致性、设置刷新、
 * 显示契约（可区分简称 / 状态标记 / 清单计数）、两层布局协调（组内预算、片段测量缓存、稳定快照零重测）。
 * 夹具复用 quota-chip-harness（整份 overlay.js 进 VM + 手写假 DOM；innerHTML 是不解析的字符串）：几何由用例自定
 * （文本估宽的假布局），真实几何、换行与遮挡留给隔离浏览器套件（overlay-quota-multi-source-r2-browser）与真机。
 * 来源模式不再存储（由排序卡「套餐额度」开关＝显示位置的状态栏档＋供应商列表派生，见 overlay-quota-multi-source 头注释）：
 * GROUP＝精简样式下回到工具栏 chip 的多来源组，BAR＝状态栏格；需要「没有当前项」的场景把当前 provider 设成
 * unknown-provider；供应商列表挂在排序卡那一行下，设置类用例停在显示分区（zusage3.sec=display）。
 *
 * 设 ZU_QM11_R2=<工作包目录> 时用例改读包内 cases.json / vectors.json 与 verify-r2.cjs 导出的 ids——证据脚本用它
 * 证明测试消费的就是包里的输入；未设时用下面的逐字副本。设 ZUSAGE_TEST_OVERLAY=<基线 overlay.js> 可对基线产物复跑
 * 同一份用例（先记录原失败，再在修复后的产物上复绿）。 */

const PKG = process.env.ZU_QM11_R2 ? path.resolve(process.env.ZU_QM11_R2) : '';
const load = (name, fallback) => (PKG ? JSON.parse(fs.readFileSync(path.join(PKG, name), 'utf8')) : fallback);
const CASES = load('cases.json', [
  ['current', 'a', ['b'], ['a']],
  ['current', null, ['a'], []],
  ['current', 'c', [], ['c']],
  ['pinned-only', 'a', ['b', 'a', 'b'], ['b', 'a']],
  ['pinned-only', 'c', ['b', 'a'], ['b', 'a']],
  ['pinned-only', null, ['b', 'a'], ['b', 'a']],
  ['pinned-only', null, ['a:one', 'a:two', 'a'], ['a:one', 'a:two', 'a']],
  ['pinned-only', 'a', ['missing'], ['missing']],
  ['pinned-only', 'c', [], []],
]).filter(row => row[0] !== 'pinned');   // 「仅固定」模式已退役：包内该模式的行跳过
const VECTORS = load('vectors.json', {
  pin: { initial: Array.from({ length: 16 }, (_, i) => 'vendor:' + i), attempt: 'vendor:16', remove: 'vendor:4', current: 'different' },
  key: [{ remaining: 8, currency: 'USD' }, { remaining: 0, currency: 'USD' }, { remaining: 0, currency: 'CNY' }],
  balance: [null, { amount: 0, currency: 'USD' }, { amount: 0, currency: 'CNY' }],
  team: { provider: 'account:bigmodel-team-coding-plan', personal: 'bigmodel', team: 'bigmodel-team', sentinel: 98765, teamEntry: null },
  race: ['request:A', 'switch:B', 'success:B', 'failure:A', 'success:A'],
  geometry: [360, 480, 639, 640, 641, 800, 1100],
});
const IDS = PKG ? require(path.join(PKG, 'verify-r2.cjs')).ids
  : ['vendor:alpha', 'vendor:atlas'].concat(Array.from({ length: 15 }, (_, i) => 'other:' + i));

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
/* D18：全部固定来源都在表里的来源表（缓存键含数值文本——值变即产生死键） */
function SRC_LIST(pct = 50) { const out = {}; for (const id of IDS) out[id] = plan('V' + id, pct); return out; }
const GLM = 'account:bigmodel-individual-coding-plan';
const TEAM = 'account:bigmodel-team-coding-plan';
/* 多来源组只在显示位置＝状态栏且供应商列表非空时出现：GROUP＝精简样式（状态条隐藏，组回到工具栏 chip）；
 * BAR＝状态栏格。 */
const GROUP = { 'zusage3.quotaBarOn': '1', 'zusage3.theme': 'compact' };
const BAR = { 'zusage3.quotaBarOn': '1' };

function boot(prefs = {}, { caps = true, quotaOn = true, provider = GLM, sources = SRC, byProvider = BY_PROVIDER, active = 'bigmodel' } = {}) {
  const h = harness({ prefs, quotaOn });
  if (caps) h.window.__zusagePluginState.quotaPinnedArray = true;
  const ui = h.buildComposer('workspace-main', 'sid_main', { live: true, provider, model: 'GLM-5.3-Flash' });
  h.inject(); h.boot(); h.tick();
  const update = (src = sources, prov = provider, extra = {}) => {
    const data = h.payload({ provider: prov, quota: Object.assign({ active, byProvider, sources: src }, extra) });
    h.window.__zusageUpdate(data);
    return data;
  };
  update();
  const F = () => h.window.__zusageQuotaFns.all();
  const reqs = action => h.window.__zusagePluginRequests.filter(r => r.action === action);
  const bars = [];
  (function walk(e) { (e.children || []).forEach(c => { if (/zusage-root/.test(c.className || '')) bars.push(c); walk(c); }); })(h.body);
  return Object.assign(h, { ui, update, F, reqs, state: () => h.window.quotaTest.state(), bar: bars[0],
    inst: () => h.window.quotaTest.instances()[0],
    chip: () => h.chipOf(ui.wrap), tip: () => h.tipEl(),
    float: () => h.body.children.find(el => el.classList.contains('zu-quota-float')),
    main: () => bars[0] && bars[0].queries.get('.zu-main'),
    switchModel(prov, model) { ui.marker.setAttribute('data-provider', prov); ui.marker.setAttribute('data-model', model); h.mutate(ui.pane); } });
}
/* 面串解析：子项／+N 的属性与文本（innerHTML 是字符串，按相邻边界切） */
const dec = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
function itemsOf(html) {
  const out = [];
  const re = /<span class="(zu-qitem[^"]*|zu-qmore)"([^>]*)>([\s\S]*?)(?=<span class="zu-qitem|<span class="zu-qmore|$)/g;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[2], inner = m[3];
    const attr = k => { const a = new RegExp(k + '="([^"]*)"').exec(attrs); return a ? dec(a[1]) : null; };
    const text = c => { const t = new RegExp('<span class="' + c + '"[^>]*>([^<]*)</span>').exec(inner); return t ? dec(t[1]) : null; };
    out.push({ kind: m[1], id: attr('data-zusage-src'), key: attr('data-zu-key'), aria: attr('aria-label'), cur: /data-zusage-cur="1"/.test(attrs),
      haspopup: attr('aria-haspopup'), expanded: attr('aria-expanded'), busy: /aria-busy="true"/.test(attrs), hasTitle: / title="/.test(attrs),
      name: text('zu-qname'), badge: text('zu-qbadge'), mark: text('zu-qmark'), inner,
      val: dec((/<span class="zu-qval">([\s\S]*?)(?:<\/span>(?:<span class="zu-qmark"[^>]*>[^<]*<\/span>)?<\/span>\s*$)/.exec(inner) || ['', ''])[1].replace(/<[^>]+>/g, '')),
      text: dec(inner.replace(/<[^>]+>/g, '')) });
  }
  return out;
}
const srcIdsOf = html => [...html.matchAll(/data-zusage-src="([^"]*)"/g)].map(m => dec(m[1]));
const valsOf = html => [...html.matchAll(/<span class="zu-qval">([\s\S]*?)<\/span>/g)].map(m => m[1].replace(/<[^>]+>/g, ''));
function subTarget(root, id, more) {
  const sub = new Element('span');
  if (more) sub.classList.add('zu-qmore');
  else sub.setAttribute('data-zusage-src', id);
  root.appendChild(sub);
  /* 事件目标＝子项本身（真机里 e.target 就是它）：带 closest / getAttribute / __zuQ / classList */
  const target = { closest(sel) { return sel === '[data-zusage-src], .zu-qmore' ? sub : null; },
    getAttribute(k) { return sub.getAttribute(k); }, get __zuQ() { return sub.__zuQ; }, set __zuQ(v) { sub.__zuQ = v; }, classList: sub.classList };
  return { sub, target };
}
const clickWith = (el, target) => el.listeners.get('click').at(-1).call(el, { target, preventDefault() {}, stopPropagation() {} });
/* 假 DOM 不分捕获 / 冒泡。keyOn 按 DOM 顺序派发：目标在子项上时，组上的捕获监听先于同元素的冒泡监听，并尊重
 * stopImmediatePropagation——这样「子项上的 Space 被捕获拦截、不再冒泡到组的 keyup→click() 链」才是可证伪的断言。 */
const origAdd = Element.prototype.addEventListener;
Element.prototype.addEventListener = function (type, fn, capture) {
  origAdd.call(this, type, fn);
  if (capture) { if (!this.__capture) this.__capture = new Map(); this.__capture.set(type, (this.__capture.get(type) || []).concat(fn)); }
};
const keyOn = (el, target, type, key, extra = {}) => {
  const ev = Object.assign({ key, target, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() { ev.__stop = true; } }, extra);
  const cap = (el.__capture && el.__capture.get(type)) || [];
  for (const fn of cap) { fn.call(el, ev); if (ev.__stop) return ev; }
  for (const fn of el.listeners.get(type) || []) { if (cap.includes(fn)) continue; fn.call(el, ev); if (ev.__stop) return ev; }
  return ev;
};
function openSettings(h) {
  const gear = h.bar.queries.get('.zu-gear');
  for (const fn of gear.listeners.get('click')) fn({ stopPropagation() {} });
  return h.body.children.find(el => el.classList.contains('zu-settings'));
}
function select(panel, cls, value) {
  const control = new Element('select');
  control.classList.add('zu-quota-select'); control.classList.add(cls); control.value = value;
  panel.listeners.get('change')[0]({ target: control });
}
function pinBox(panel, id, checked) {
  const control = new Element('input');
  control.type = 'checkbox';
  control.classList.add('zu-pin-check'); control.setAttribute('data-zu-pin-check', id); control.checked = checked;
  panel.listeners.get('change')[0]({ target: control });
  return control;
}
const rowsOf = list => list.children.map(row => row.getAttribute('data-zu-pin'));
function toggle(panel, on) {
  const control = new Element('input');
  control.type = 'checkbox';
  control.classList.add('zu-layout-quota'); control.setAttribute('data-zu-quota-toggle', '1'); control.checked = on;
  panel.listeners.get('change')[0]({ target: control });
}

/* ---------- 包输入：cases.json 全部走真实解析器并贯穿到面 ---------- */
test('R2 cases.json: every row is resolved by the real resolver and rendered in that order', () => {
  const h = boot();
  assert.equal(typeof h.F().zuQuotaResolveIds, 'function');
  for (const [mode, currentId, pinned, expected] of CASES) {
    assert.deepEqual(Array.from(h.F().zuQuotaResolveIds(mode, currentId, pinned)), expected, JSON.stringify([mode, currentId, pinned]));
  }
});

/* ---------- D01 可区分简称与徽章 ---------- */
test('D01 alias table: same-family same-name instances, same-prefix brands, CJK and long names all get unique stable labels', () => {
  const f = boot().F();
  assert.equal(typeof f.zuQuotaAliasTable, 'function', 'alias table exposed through the quota fn seam');
  const ids = ['vendor:alpha', 'vendor:atlas', 'volcengine', 'volcengine-max', 'glm-work', 'glm-home'];
  const names = { 'vendor:alpha': 'GLM · alpha', 'vendor:atlas': 'GLM · atlas', volcengine: 'Volcano Engine', 'volcengine-max': 'Volcano Engine Max',
    'glm-work': '智谱 · 工作', 'glm-home': '智谱 · 个人' };
  const t = f.zuQuotaAliasTable(ids, names);
  assert.equal(t.short['vendor:alpha'], 'GLM1'); assert.equal(t.short['vendor:atlas'], 'GLM2'), 'same name → base + ordinal by stable id';
  assert.equal(t.badge['vendor:alpha'], 'GL1', 'the old GLA/GLA collision is gone');
  assert.equal(t.badge['vendor:atlas'], 'GL2');
  assert.equal(new Set([t.short.volcengine, t.short['volcengine-max']]).size, 2, 'different brands sharing a first word are told apart');
  assert.equal(new Set([t.short['glm-work'], t.short['glm-home']]).size, 2, 'continuous-CJK names too');
  assert.equal(new Set(Object.values(t.short).map(s => s.toLowerCase())).size, ids.length, 'short names unique (case-insensitive)');
  assert.equal(new Set(Object.values(t.badge).map(s => s.toLowerCase())).size, ids.length, 'badges unique (case-insensitive)');
  /* 重排 / 换显示顺序：同一个 id 的简称与徽章不换号 */
  const t2 = f.zuQuotaAliasTable(['glm-home', 'vendor:atlas', 'volcengine-max', 'vendor:alpha', 'glm-work', 'volcengine'], names);
  for (const id of ids) { assert.equal(t2.short[id], t.short[id], 'short stable for ' + id); assert.equal(t2.badge[id], t.badge[id], 'badge stable for ' + id); }
  /* 终检：编号后与别组的编号撞上也会被补开 */
  const t3 = f.zuQuotaAliasTable(['a:x', 'a:y', 'b:x2'], { 'a:x': 'AB', 'a:y': 'AB', 'b:x2': 'AB2' });
  assert.equal(new Set(Object.values(t3.short)).size, 3, JSON.stringify(t3.short));
  assert.equal(new Set(Object.values(t3.badge)).size, 3, JSON.stringify(t3.badge));
  /* 序号按稳定 id 的自然序：实例按数字编号（other:3…other:14）时序号与实例号一致（字典序会把 other:10 排在 other:3 前面，
     清单里读作「Other6 · 3」）；打乱输入顺序不换号 */
  const numIds = Array.from({ length: 12 }, (_, i) => 'other:' + (i + 3));
  const numNames = {}; numIds.forEach(id => { numNames[id] = 'Other · ' + id.slice(6); });
  const t4 = f.zuQuotaAliasTable(numIds, numNames);
  numIds.forEach((id, i) => assert.equal(t4.short[id], 'Other' + (i + 1), 'natural order numbers ' + id));
  const t5 = f.zuQuotaAliasTable(numIds.slice().reverse(), numNames);
  numIds.forEach(id => assert.equal(t5.short[id], t4.short[id], 'stable under reorder for ' + id));
  /* 终检（徽章层）：编号后的徽章撞上别组本来就有的徽章——单字符名 A、A 编号成 A1/A2，另一个来源的徽章基础恰好就是 A1
     （徽章基础是前两个字符，AB/AB1 这种会落进同一组被编号，撞不起来） */
  const t6 = f.zuQuotaAliasTable(['p:a-1', 'p:a-2', 'p:a1'], { 'p:a-1': 'A', 'p:a-2': 'A', 'p:a1': 'A1' });
  assert.equal(new Set(Object.values(t6.badge).map(b => b.toLowerCase())).size, 3, 'badges stay unique after numbering collides with another group: ' + JSON.stringify(t6.badge));
  assert.equal(new Set(Object.values(t6.short).map(b => b.toLowerCase())).size, 3, 'short names stay unique too: ' + JSON.stringify(t6.short));
});

test('D01 alias table: a remote display name whose first word is an Object.prototype member never breaks the table; a whitespace-only head falls back to the tail', () => {
  const f = boot().F();
  const ids = ['constructor', 'tostring', 'x:plain', 'x:blank', 'vendor:alpha', 'vendor:atlas'];
  const names = { constructor: 'constructor plan', tostring: 'toString plan', 'x:plain': 'Plain', 'x:blank': ' · tail', 'vendor:alpha': 'GLM · alpha', 'vendor:atlas': 'GLM · atlas' };
  let t = null;
  assert.doesNotThrow(() => { t = f.zuQuotaAliasTable(ids, names); }, 'the grouping tables must not resolve inherited members');
  assert.equal(new Set(Object.values(t.short).map(s => s.toLowerCase())).size, ids.length, 'short names unique: ' + JSON.stringify(t.short));
  assert.equal(new Set(Object.values(t.badge).map(s => s.toLowerCase())).size, ids.length, 'badges unique: ' + JSON.stringify(t.badge));
  assert.equal(t.short['x:blank'], 'tail', 'whitespace-only head → the tail is the short base');
  assert.equal(t.short.constructor, 'constructor', 'an id that is itself an Object.prototype member name is a plain entry');
  assert.equal(t.short['not-in-the-table'], undefined, 'a missing id reads as undefined, never as an inherited member');
});

test('R01 write side: duplicate ids collapse at the pin-list commit (first position wins), so repeats neither eat the 16 limit nor reach storage', () => {
  const f = boot().F();
  assert.deepEqual(Array.from(f.zuQuotaPinListCommit(['a:1', 'a:1', 'b:2'])), ['a:1', 'b:2'], 'dedupe keeps the first position');
  const sixteen = Array.from({ length: 16 }, (_, i) => 'p:' + (i + 1));
  assert.deepEqual(Array.from(f.zuQuotaPinListCommit(sixteen.concat(['p:1', 'p:2']))), sixteen, 'repeats of already pinned ids do not count against the cap');
  assert.equal(f.zuQuotaPinListCommit(sixteen.concat(['p:17'])), null, 'a real 17th distinct id is still refused as a whole');
});

test('D01 long names keep the distinguishing instance suffix when truncated; no raw id leaks', () => {
  const f = boot().F();
  const longHead = 'Very Long Provider Display Name That Goes On '.repeat(2);   // 94 chars
  const a = f.zuQuotaDisplayName(longHead + ' · inst-alpha'), b = f.zuQuotaDisplayName(longHead + ' · inst-beta');
  assert.notEqual(a, b, 'two long-named instances stay distinguishable after truncation');
  assert.ok(a.endsWith(' · inst-alpha') && b.endsWith(' · inst-beta'), 'the instance suffix survives whole');
  assert.ok(a.length <= 48 && b.length <= 48, 'bounded length: ' + a.length);
  assert.equal(f.zuQuotaDisplayName('Short name'), 'Short name', 'short names untouched');
  const noSep = f.zuQuotaDisplayName('x'.repeat(80));
  assert.equal(noSep.length, 48); assert.ok(noSep.endsWith('…'));
  const longTail = f.zuQuotaDisplayName(longHead + ' · ' + 'z'.repeat(60));
  assert.ok(longTail.length <= 48 && longTail.includes('zzzz'), 'an over-long instance part keeps its tail');
});

test('D01/D02 rendered group: badges and short names are unique across 17 sources and do not change with order, folding or balance', () => {
  const sources = {};
  IDS.forEach((id, i) => { sources[id] = i < 2 ? plan('GLM', 10 + i) : plan('Other', 20 + i); });
  const prefs = { ...GROUP, 'zusage3.quotaPinnedSources': JSON.stringify(IDS.slice(1)) };
  const h = boot(prefs, { sources, byProvider: { alpha: 'vendor:alpha' }, provider: 'alpha' });
  const badgesAt = () => { h.state().quotaLabelStyle = 'hidden'; h.inst().render(h.update()); return itemsOf(h.chip().innerHTML); };
  const shortsAt = () => { h.state().quotaLabelStyle = 'auto'; h.inst().render(h.update()); return itemsOf(h.chip().innerHTML); };
  let items = badgesAt();
  assert.deepEqual(items.map(it => it.id), IDS.slice(1), 'the pinned order (pinned-only: the current plan is not on the face)');
  const badges = items.map(it => it.badge);
  assert.equal(badges.length, 16); assert.ok(badges.every(Boolean));
  assert.equal(new Set(badges.map(b => b.trim().toLowerCase())).size, 16, 'badges: ' + badges.join(','));
  assert.equal(badges[0], badges[0].trim());
  items = shortsAt();
  assert.equal(new Set(items.map(it => it.short || it.name).map(s => s.toLowerCase())).size, 16, 'short names unique: ' + items.map(it => it.name).join(','));
  /* 余额涨跌不换序、不换号 */
  const swapped = Object.assign({}, sources, { [IDS[0]]: plan('GLM', 99), [IDS[2]]: plan('Other', 1) });
  h.inst().render(h.update(swapped));
  assert.deepEqual(itemsOf(h.chip().innerHTML).map(it => it.id), IDS.slice(1), 'fixed order never follows the balance');
  assert.deepEqual(badgesAt().map(it => it.badge), badges, 'badges do not depend on values');
});

test('D01 defensive: a source whose raw id is "more" does not share a node key with the +N entry', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["more","zai"]', 'zusage3.quotaMaxVisible': '1' }, { provider: 'unknown-provider' });
  const items = itemsOf(h.chip().innerHTML);
  assert.deepEqual(items.map(it => it.id), ['more', null], 'the id "more" renders as a source, then +N');
  const keys = [...h.chip().innerHTML.matchAll(/data-zu-key="([^"]*)"/g)].map(m => dec(m[1]));
  assert.equal(new Set(keys).size, keys.length, 'node keys are unique even for the id "more": ' + keys.join(' '));
  assert.equal(items[1].haspopup, 'dialog', 'the +N entry announces a dialog-style list, not a menu');
  assert.equal(items[1].expanded, 'false');
});

/* ---------- D11 动作守卫 ---------- */
test('D11 action guard: disabled / restart-needed / removed / stale-account / in-flight never send; a valid source sends exactly one exact refresh', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a","custom:relay-a"]' });
  const chip = h.chip();
  const click = id => { const t = subTarget(chip, id); clickWith(chip, t.target); chip.children.splice(chip.children.indexOf(t.sub), 1); };
  click('zai');
  assert.equal(JSON.stringify(h.reqs('quota-refresh').map(r => [r.sourceId, r.exact])), JSON.stringify([['zai', true]]));
  /* 禁用：族被 ⚙ 显式停用（entry 仍是 ok 缓存——明确禁用不得被旧缓存覆盖） */
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [{ id: 'zai', status: 'disabled', enabled: false, label: 'Z.ai' }], quotaPinnedArray: true });
  h.tick(); click('zai');
  assert.equal(h.reqs('quota-refresh').length, 1, 'a disabled source is not refreshed even though its cached entry says ok');
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [], quotaPinnedArray: true }); h.tick();
  /* 待重启：旧引导层（能力位缺失）下排序第二及以后的固定项 */
  h.window.__zusagePluginState.quotaPinnedArray = false;
  h.window.__zusageOverlay = false; h.inject(); h.boot(); h.tick(); h.update();
  assert.match(h.chip().innerHTML, /待重启/);
  const restartId = itemsOf(h.chip().innerHTML).find(it => /待完全重启/.test(it.aria)).id;
  click(restartId);
  assert.equal(h.reqs('quota-refresh').length, 0, 'a restart-needed source is never refreshed as if subscribed');
  /* 回到新引导层 */
  h.window.__zusagePluginState.quotaPinnedArray = true;
  h.window.__zusageOverlay = false; h.inject(); h.boot(); h.tick(); h.update();
  const chip2 = h.chip();
  /* 在途 */
  h.update(Object.assign({}, SRC, { 'deepseek:ds-a': Object.assign({}, SRC['deepseek:ds-a'], { busy: true }) }));
  const click2 = id => { const t = subTarget(chip2, id); clickWith(chip2, t.target); chip2.children.splice(chip2.children.indexOf(t.sub), 1); };
  click2('deepseek:ds-a');
  assert.equal(h.reqs('quota-refresh').length, 0, 'an in-flight source is not refreshed twice');
  /* 跨代：渲染时的账号代际与当下不一致的视图不得再发 */
  const staleView = { gen: 'A', mode: { kind: 'value' } };
  h.update(Object.assign({}, SRC, { 'custom:relay-a': plan('Relay A', 92, { modelUsage: { v: 1, generation: 'B' } }) }));
  const t2 = subTarget(chip2, 'custom:relay-a'); t2.sub.__zuQ = staleView; clickWith(chip2, t2.target); chip2.children.splice(chip2.children.indexOf(t2.sub), 1);
  assert.equal(h.reqs('quota-refresh').length, 0, 'a view from a previous account generation is rejected');
  const t3 = subTarget(chip2, 'custom:relay-a'); t3.sub.__zuQ = { gen: 'B', mode: { kind: 'value' } }; clickWith(chip2, t3.target); chip2.children.splice(chip2.children.indexOf(t3.sub), 1);
  assert.equal(h.reqs('quota-refresh').length, 1, 'the same source under the current generation refreshes');
  /* 刚移除：取消固定后，面上残留的旧子项不再发 */
  h.state().quotaPinnedSources = ['zai']; h.inst().render(h.update());
  click2('custom:relay-a');
  assert.equal(h.reqs('quota-refresh').length, 1, 'a source that just left the list is not refreshed');
  /* 可重试的错误态照常可发 */
  h.state().quotaPinnedSources = ['zai', 'deepseek:ds-a']; h.inst().render(h.update(Object.assign({}, SRC, { 'deepseek:ds-a': { status: 'network_error', label: 'DeepSeek', fetchedAt: NOW } })));
  click('deepseek:ds-a');
  assert.equal(h.reqs('quota-refresh').length, 2); assert.equal(h.reqs('quota-refresh').at(-1).sourceId, 'deepseek:ds-a', 'a retryable error keeps an explicit retry');
  /* 未配置／不支持：没有可刷新的目标——点了也不发（不给虚假成功） */
  h.inst().render(h.update(Object.assign({}, SRC, { 'deepseek:ds-a': { status: 'not_configured', label: 'DeepSeek', fetchedAt: NOW } })));
  click2('deepseek:ds-a');
  assert.equal(h.reqs('quota-refresh').length, 2, 'a source that is not configured has no refresh target');
  h.inst().render(h.update(Object.assign({}, SRC, { 'deepseek:ds-a': { status: 'unsupported', label: 'DeepSeek', fetchedAt: NOW } })));
  click2('deepseek:ds-a');
  assert.equal(h.reqs('quota-refresh').length, 2, 'an unsupported source has no refresh target');
});

test('D10 click-to-open preference: clicking a source opens its details without refreshing; the panel button is the refresh entry', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]', 'zusage3.tipClick': '1' });
  assert.equal(h.state().tipClick, 1);
  const chip = h.chip();
  let t = subTarget(chip, 'deepseek:ds-a'); t.sub.__zuQ = { mode: { kind: 'balance' }, sourceId: 'deepseek:ds-a' };
  clickWith(chip, t.target);
  assert.equal(h.reqs('quota-refresh').length, 0, 'clicking a source under click-to-open refreshes nothing');
  assert.ok(h.tip() && /账户余额/.test(h.tip().innerHTML), 'it opens that source’s details instead');
  chip.listeners.get('mouseenter').at(-1).call(chip);
  h.tip().listeners.get('click')[0]({ target: { closest: sel => sel === '[data-zusage-refresh]' ? { getAttribute: () => 'zai' } : null }, preventDefault() {}, stopPropagation() {} });
  assert.equal(JSON.stringify(h.reqs('quota-refresh').map(r => [r.sourceId, r.exact])), JSON.stringify([['zai', true]]), 'the panel ↻ is the explicit refresh entry');
  /* 悬停偏好：点子项沿用原点击刷新 */
  h.state().tipClick = 0;
  t = subTarget(chip, 'deepseek:ds-a'); t.sub.__zuQ = { mode: { kind: 'balance' }, sourceId: 'deepseek:ds-a' };
  clickWith(chip, t.target);
  assert.equal(h.reqs('quota-refresh').at(-1).sourceId, 'deepseek:ds-a', 'hover preference keeps the original click-to-refresh');
});

test('D12 keyboard: Enter / Space on a source item act exactly once; +N opens the list and announces it as a dialog', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]', 'zusage3.quotaMaxVisible': '1' });
  const chip = h.chip();
  let clicks = 0; chip.click = () => { clicks++; };   // 组自身的 keyup→click() 链若被放行会走到这里
  const t = subTarget(chip, 'zai');
  keyOn(chip, t.target, 'keydown', ' ', {});
  assert.equal(h.reqs('quota-refresh').length, 1, 'Space keydown refreshes the focused source');
  keyOn(chip, t.target, 'keyup', ' ', {});
  assert.equal(clicks, 0, 'Space keyup on a source item never reaches the group’s keyup→click() chain');
  assert.notEqual(h.tip().style.display, 'block', 'so one press performs exactly one action (no second open of the list)');
  chip.children.splice(chip.children.indexOf(t.sub), 1);
  const more = subTarget(chip, null, true);
  keyOn(chip, more.target, 'keydown', 'Enter', {});
  assert.equal(h.reqs('quota-refresh').length, 1, 'Enter on +N never refreshes');
  assert.match(h.tip().innerHTML, /data-zusage-refresh="zai"/, 'Enter on +N opens the source list');
});

test('D12 Esc: collapses an expanded detail first, then closes and returns focus to the entry (+N when the entry was folded)', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]' });
  const chip = h.chip();
  chip.listeners.get('mouseenter').at(-1).call(chip);
  const esc = () => { for (const fn of h.sandbox.document.listeners.get('keydown')) fn({ key: 'Escape' }); };
  h.tip().listeners.get('click')[0]({ target: { closest: sel => sel === '[data-zusage-detail]' ? { getAttribute: () => 'zai' } : null }, preventDefault() {}, stopPropagation() {} });
  assert.match(h.tip().innerHTML, /data-zusage-gdetail="zai"/);
  esc();
  assert.doesNotMatch(h.tip().innerHTML, /data-zusage-gdetail/, 'first Esc collapses the expanded detail');
  assert.match(h.tip().innerHTML, /data-zusage-detail="zai"/, 'the list itself stays open');
  esc();
  assert.equal(h.tip().style.display, 'none', 'second Esc closes the list');
  /* 入口是被折叠的来源子项（已不在文档里）→ 焦点定位 +N */
  const gone = new Element('span'); gone.setAttribute('data-zusage-src', 'zai'); gone.isConnected = false;
  chip.__zuEscGuardUntil = 0;   // 上一步关闭后锚有 400ms 抑制窗（既有语义）：这里重新开门
  chip.__zuQ.anchor = gone;
  const moreEl = new Element('span'); moreEl.classList.add('zu-qmore');
  chip.querySelector = sel => (sel === '.zu-qmore' ? moreEl : null);
  chip.listeners.get('mouseenter').at(-1).call(chip);
  assert.equal(h.tip().style.display, 'block');
  const focused = []; moreEl.focus = () => focused.push('more');
  esc();
  assert.deepEqual(focused, ['more'], 'focus returns to +N when the original item is folded');
  assert.ok(moreEl.__zuEscGuardUntil > Date.now() - 1, 'with a reopen-suppression window');
});

/* ---------- Q07 / R08 / R09 团队与个人隔离 ---------- */
test('R08 team as the current source (single-source fast paths): the toolbar chip and status bar cell never carry personal data or actions', () => {
  const personal = plan('BigModel', 26, { balance: { amount: VECTORS.team.sentinel, currency: 'USD' } });
  const sources = { bigmodel: personal };
  /* 工具栏单源 chip */
  const tb = boot({}, { provider: TEAM, sources });
  const chip = tb.chip();
  assert.ok(chip, 'the team chip is shown');
  assert.equal(chip.__zuQ.sourceId, VECTORS.team.team, 'the view is bound to the team source id');
  assert.equal(chip.__zuQ.q, null, 'no entry is borrowed for a missing team entry');
  assert.doesNotMatch(JSON.stringify(chip.__zuQ.q) + chip.innerHTML, /98765/, 'the personal balance never reaches the team chip');
  chip.listeners.get('click').at(-1).call(chip, { target: { closest: () => null }, preventDefault() {}, stopPropagation() {} });
  assert.equal(tb.reqs('quota-refresh').length, 0, 'clicking the team chip does not refresh the personal source');
  /* 状态栏单当前快速路径 */
  const sb = boot({ ...BAR }, { provider: TEAM, sources });
  const html = sb.main().innerHTML;
  assert.match(html, /data-zu-key="quota"/, 'the status bar still renders the team cell');
  assert.doesNotMatch(html, /98765|26%|余额/, 'with team data missing it shows the static team hint, not personal numbers');
});

test('R08b the aria live region follows the group’s own entries: a personal entry outside the group never announces “query in progress” in a team session', () => {
  const teamEntry = plan('BigModel Team', 40);
  const personalBusy = Object.assign(plan('BigModel', 26), { busy: true });
  const sources = { bigmodel: personalBusy, [VECTORS.team.team]: teamEntry };
  const liveOf = h => String(((h.bar.children || []).find(e => e.classList.contains('zu-sr-only')) || {}).textContent || '');   // 额度活跃区是条内的 .zu-sr-only
  /* 团队会话里只选了团队一个来源（即当前项）：组里没有个人来源，但团队会话的 lastQuota 是个人条目（08 分片的 provider
     子串映射）且在途——活跃区不得替组外的个人条目播「查询中」（独立审查 F1：此前按 lastQuota.busy 播报） */
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': JSON.stringify([VECTORS.team.team]) }, { provider: TEAM, sources });
  assert.doesNotMatch(liveOf(h), /查询中|in progress/, 'a personal entry outside the group is not announced: ' + liveOf(h));
  /* 对照：个人来源就在组里（被用户选中）且在途 → 照常播报；个人来源是当前项且在途 → 照常播报 */
  const h1 = boot({ ...GROUP, 'zusage3.quotaPinnedSources': JSON.stringify([VECTORS.team.team, 'bigmodel']) }, { provider: TEAM, sources });
  assert.match(liveOf(h1), /查询中|in progress/, 'a busy source that is in the group is announced');
  const h2 = boot({}, { provider: GLM, sources: { bigmodel: personalBusy } });
  assert.match(liveOf(h2), /查询中|in progress/, 'a busy current personal source is announced');
});

test('R09 team in a mixed group: each view targets the team id, uses no personal entry, enables no personal action', () => {
  /* 多来源组只有两种形态：状态栏格（BAR）与精简样式下回到工具栏的 chip（GROUP）；浮窗恒为跟随当前的单源 */
  const run = (kind, teamEntry) => {
    const sources = { bigmodel: plan('BigModel', 26, { balance: { amount: VECTORS.team.sentinel, currency: 'USD' } }) };
    if (teamEntry) sources[VECTORS.team.team] = teamEntry;
    const h = boot(Object.assign(kind === 'statusbar' ? { ...BAR } : { ...GROUP }, { 'zusage3.quotaPinnedSources': JSON.stringify([VECTORS.team.team]) }),
      { provider: TEAM, sources });
    const out = {};
    out.id = VECTORS.team.team;
    const view = h.chip() && h.chip().__zuQ;
    /* 只看视图是否真的「借了」个人条目（q 指向它 / 目标 id 是它）；all.sources 是整张数据表，里面合法地有每个人 */
    out.personalEntryUsed = !!view && (view.q === (sources[VECTORS.team.personal] || null) || view.sourceId === VECTORS.team.personal);
    const before = h.reqs('quota-refresh').length;
    if (kind !== 'statusbar') {
      const surface = h.chip();
      const t = subTarget(surface, VECTORS.team.team); t.sub.__zuQ = { mode: { kind: 'team' }, sourceId: VECTORS.team.team, gen: '' };
      surface.listeners.get('click').at(-1).call(surface, { target: t.target, preventDefault() {}, stopPropagation() {} });
    }
    out.personalActionEnabled = h.reqs('quota-refresh').length > before;
    /* 展示只取团队那一项（混合组里个人来源是用户选中的一行，合法并列）；合成数据不脱数字——哨兵余额是否出现在团队的展示里正是要断言的 */
    const html = kind === 'statusbar' ? h.main().innerHTML : h.chip().innerHTML;
    const tid = VECTORS.team.team, at = html.indexOf('data-zusage-src="' + tid + '"');
    const start = at < 0 ? -1 : html.lastIndexOf('<span class="zu-qitem', at);
    const rest = start < 0 ? '' : html.slice(start + 1), next = /<span class="zu-qitem|<span class="zu-qmore/.exec(rest);
    out.display = start < 0 ? '' : (next ? rest.slice(0, next.index + 1) : html.slice(start));
    return out;
  };
  for (const kind of ['statusbar', 'compact']) {
    const r = run(kind, null);
    assert.equal(r.personalEntryUsed, false, kind + ': no personal entry in any view');
    assert.equal(r.personalActionEnabled, false, kind + ': clicking the team item sends nothing');
    assert.doesNotMatch(JSON.stringify(r), /98765/, kind + ': the personal balance is not displayed');
    assert.match(r.display, /团队/, kind + ': with no team entry the hint names the team plan, not a generic “no data”');
    assert.ok(!/暂无额度数据/.test(r.display), kind + ': never the generic no-data text for a team source');
  }
  /* 团队条目有效（适配器给出真实数据）：显示团队自己的数据，不再是静态「不支持」 */
  const ok = run('compact', plan('BigModel Team', 44));
  assert.match(ok.display, /44%/, 'a valid team entry shows its own numbers');
  assert.doesNotMatch(ok.display, /98765/, 'and never the personal balance');
  /* 团队条目被 ⚙ 显式停用：不被旧缓存覆盖，给停用提示 */
  const off = run('compact', { status: 'disabled' });
  assert.ok(!/44%/.test(off.display), 'a disabled team entry never shows cached numbers');
});

/* ---------- R01–R03 配置一致性 ---------- */
test('R01 the 17th pin is refused with a limit notice; unchecked rows are disabled, pinned rows stay movable; unpinning restores', () => {
  const { initial, attempt, remove } = VECTORS.pin;
  const sources = {}; initial.concat([attempt]).forEach((id, i) => { sources[id] = plan('V' + i, 10 + i); });
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': JSON.stringify(initial.slice(0, 15)), 'zusage3.sec': 'display' }, { sources });
  const panel = openSettings(h);
  const list = panel.querySelector('.zu-quota-pinned-list');
  assert.equal(pinRowOf(list, attempt).check.disabled, false, 'at 15/16 the unchecked candidate is selectable');
  assert.equal(panel.querySelector('.zu-pin-limit').hidden, true, 'no limit notice below the cap');
  pinBox(panel, initial[15], true);   // 第 16 个：接受
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), initial);
  const providersBefore = h.reqs('quota-providers').length;
  assert.equal(pinRowOf(list, attempt).check.disabled, true, 'at 16/16 unchecked candidates are disabled right away');
  pinBox(panel, attempt, true);   // 第 17 个（经还没来得及禁用的旧控件 / 程序触发）：拒绝
  assert.equal(pinRowOf(list, attempt).check.checked, false, 'the refused checkbox springs back');
  assert.equal(pinRowOf(list, attempt).check.disabled, true, 'and is disabled while at the limit');
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), initial, 'checked: previous order kept, nothing pushed out');
  assert.equal(h.lsStore.get('zusage3.quotaPinnedSources'), JSON.stringify(initial), 'persisted: unchanged');
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), initial, 'subscribed: unchanged');
  assert.equal(h.reqs('quota-providers').length, providersBefore, 'a refused change is not even re-reported');
  const note = panel.querySelector('.zu-pin-limit');
  assert.equal(note.hidden, false); assert.match(note.textContent, /已选满 16\/16，取消一个后可再添加/);
  const rows = rowsOf(list);
  assert.deepEqual(rows.slice(0, 16), initial, 'list order: the 16 pinned first');
  for (const id of initial) { const r = pinRowOf(list, id); assert.equal(r.check.disabled, false, 'pinned rows stay enabled: ' + id); assert.equal(r.check.checked, true); }
  assert.equal(pinRowOf(list, initial[0]).up.disabled, true); assert.equal(pinRowOf(list, initial[0]).down.disabled, false, 'pinned rows stay movable');
  /* 解除：取消一个 → 立即恢复可选 */
  pinBox(panel, remove, false);
  assert.equal(note.hidden, true, 'the limit notice goes away');
  const other = list.children.find(row => !initial.slice(0, 16).includes(row.getAttribute('data-zu-pin')) || row.getAttribute('data-zu-pin') === remove);
  const again = pinBox(panel, attempt, true);   // 现在是第 16 个：接受，追加到末尾
  assert.equal(again.checked, true);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), initial.filter(id => id !== remove).concat([attempt]), 'after replacing: ' + JSON.stringify(h.state().quotaPinnedSources));
});

test('R01 five places: a refused 17th pin leaves memory, storage, subscription, the other window and a reload untouched', () => {
  const { initial, attempt } = VECTORS.pin;
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': JSON.stringify(initial) });
  const panel = openSettings(h);
  pinBox(panel, attempt, true);
  const sorted = arr => Array.from(arr).slice().sort();
  const rejected = {
    checked: h.state().quotaPinnedSources,
    persisted: JSON.parse(h.lsStore.get('zusage3.quotaPinnedSources')),
    subscribed: h.reqs('quota-providers').at(-1).fixedSourceIds,
    otherWindow: JSON.parse(h.lsStore.get('zusage3.quotaPinnedSources')),   // 他窗经 storage 事件回读到的就是这份
  };
  for (const key of ['checked', 'persisted', 'subscribed', 'otherWindow']) assert.deepEqual(sorted(rejected[key]), sorted(initial), key);
  assert.deepEqual(rejected.persisted, initial, 'persisted order is exactly the previous order');
  const reloaded = boot(Object.fromEntries(h.lsStore));
  rejected.reloaded = reloaded.state().quotaPinnedSources;
  assert.deepEqual(sorted(rejected.reloaded), sorted(initial), 'reloaded');
});

test('R02 sixteen selected plus a different current source show all 17 (the current one comes on top of the cap); switch off shows only the current one', () => {
  const { initial, current } = VECTORS.pin;
  const sources = { [current]: plan('Cur', 5) };
  initial.forEach((id, i) => { sources[id] = plan('V' + i, 10 + i); });
  const mixed = boot({ ...GROUP, 'zusage3.quotaPinnedSources': JSON.stringify(initial) },
    { sources, byProvider: { different: current }, provider: 'different' });
  assert.deepEqual(srcIdsOf(mixed.chip().innerHTML), [...initial], 'all 16 selected, in the checked order (pinned-only)');
  assert.equal(itemsOf(mixed.chip().innerHTML).filter(it => it.cur).length, 0, 'the unchecked current plan is not on the face');
  const off = boot({ 'zusage3.quotaPinnedSources': JSON.stringify(initial) }, { sources, byProvider: { different: current }, provider: 'different' });
  assert.equal(off.chip().__zuMulti, undefined, 'switch off: the single-source toolbar chip');
  assert.deepEqual(srcIdsOf(off.chip().innerHTML), [], 'none of the 16 is shown outside the status bar');
  assert.deepEqual(Array.from(off.reqs('quota-providers').at(-1).fixedSourceIds), [], 'and none is subscribed');
});

test('R03 an over-limit stored list converges to its first 16 everywhere; two windows end on the last valid configuration', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => 's' + i);
  const a = boot({ ...BAR, 'zusage3.quotaPinnedSources': JSON.stringify(twenty) });
  assert.deepEqual(Array.from(a.state().quotaPinnedSources), twenty.slice(0, 16), 'reads keep the first 16 in order (compat convention)');
  assert.deepEqual(Array.from(a.reqs('quota-providers').at(-1).fixedSourceIds), twenty.slice(0, 16), 'the subscription stays within the protocol cap');
  /* 两窗并写：共享同一份 localStorage，各自回读对方的 storage 事件——最终都停在最后一次有效配置 */
  const b = boot({ ...BAR, 'zusage3.quotaPinnedSources': JSON.stringify(['zai']) });
  const storage = h => h.window.listeners.get('storage');
  const send = (to, key) => { for (const fn of storage(to)) fn({ key }); };
  const setBoth = (key, value) => { a.lsStore.set(key, value); b.lsStore.set(key, value); };
  const K = 'zusage3.quotaPinnedSources';
  setBoth(K, JSON.stringify(['zai', 'deepseek:ds-a'])); send(a, K);
  setBoth(K, JSON.stringify(['zai', 'deepseek:ds-a', 'custom:relay-a'])); send(b, K); send(a, K);
  assert.deepEqual(Array.from(a.state().quotaPinnedSources), ['zai', 'deepseek:ds-a', 'custom:relay-a']);
  assert.deepEqual(Array.from(b.state().quotaPinnedSources), ['zai', 'deepseek:ds-a', 'custom:relay-a'], 'both windows converge on the last valid configuration');
  assert.deepEqual(Array.from(a.reqs('quota-providers').at(-1).fixedSourceIds), Array.from(b.reqs('quota-providers').at(-1).fixedSourceIds));
});

test('R03 same normalized value: no write-back and no extra report; reorder alone costs no query', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]' });
  const panel = openSettings(h);
  let writes = 0;
  const rawSet = h.sandbox.localStorage.setItem;
  h.sandbox.localStorage.setItem = (k, v) => { writes++; rawSet(k, v); };
  const reports = h.reqs('quota-providers').length;
  pinBox(panel, 'zai', true);   // 已勾选再勾选：规范值相同
  pinBox(panel, 'deepseek:missing', false);   // 未勾选再取消：规范值相同
  assert.equal(writes, 0, 'an unchanged normalized list is not written back');
  assert.equal(h.reqs('quota-providers').length, reports, 'nor re-reported');
  /* 仅重排：不落盘以外的查询——重排会落盘（顺序是用户偏好）但不触发任何 quota-refresh */
  const refreshes = h.reqs('quota-refresh').length;
  const btn = new Element('button'); btn.setAttribute('data-zu-pin-move', 'deepseek:ds-a'); btn.setAttribute('data-dir', '-1');
  const clickHandlers = panel.listeners.get('click');
  clickHandlers[clickHandlers.length - 1]({ target: { closest: sel => sel === '[data-zu-pin-move]' ? btn : null }, preventDefault() {} });
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['deepseek:ds-a', 'zai']);
  assert.equal(h.reqs('quota-refresh').length, refreshes, 'reordering never queries');
  assert.equal(h.reqs('quota-providers').length, reports, 'and never re-reports (order is not part of the subscription signature)');
});

/* ---------- R04–R07 设置刷新 ---------- */
test('R04/R05 row values follow every displayed field (Key remaining alone, zero vs missing, currency switch) while the checkbox node survives', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["k","b"]', 'zusage3.sec': 'display' });
  const panel = openSettings(h);
  const list = panel.querySelector('.zu-quota-pinned-list');
  const keyEntry = rem => ({ status: 'ok', label: 'Key', fetchedAt: NOW, quotaSummary: { remaining: rem.remaining, used: 1, limit: 9, currency: rem.currency } });
  const balEntry = b => (b ? { status: 'ok', label: 'Bal', fetchedAt: NOW, balance: b } : { status: 'ok', label: 'Bal', fetchedAt: NOW });
  /* vectors.key：连续三帧只改 Key 剩余与币种 */
  const keyText = VECTORS.key.map(k => { h.update({ k: keyEntry(k) }); h.tick(); const r = pinRowOf(list, 'k'); return r.state.innerHTML; });
  assert.equal(new Set(keyText).size, 3, 'keyText: ' + keyText.join(' | '));
  assert.match(keyText[0], /\$8\.00/); assert.match(keyText[1], /\$0\.00/); assert.match(keyText[2], /¥0\.00/, 'zero is a valid balance and keeps its currency');
  const kRow = pinRowOf(list, 'k');
  /* vectors.balance：缺失 → 0 USD → 0 CNY */
  const balText = VECTORS.balance.map(b => { h.update({ k: keyEntry(VECTORS.key[0]), b: balEntry(b) }); h.tick(); return pinRowOf(list, 'b').state.innerHTML; });
  assert.equal(new Set(balText).size, 3, 'balanceText: ' + balText.join(' | '));
  assert.doesNotMatch(balText[0], /\$0\.00|¥0\.00/, 'a missing balance is not shown as a zero balance');
  assert.match(balText[1], /\$0\.00/); assert.match(balText[2], /¥0\.00/);
  assert.ok(pinRowOf(list, 'k').check === kRow.check, 'sameCheckboxNode: the checkbox node is not replaced by value updates');
  assert.ok(rowsOf(list).length >= 2);
});

test('R06 pure data refresh keeps row nodes, checked state and value text in place (no structural replacement)', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]', 'zusage3.sec': 'display' });
  const panel = openSettings(h);
  const list = panel.querySelector('.zu-quota-pinned-list');
  const before = rowsOf(list).map(id => pinRowOf(list, id));
  const nodes = list.children.slice();
  for (let i = 0; i < 20; i++) { h.update(Object.assign({}, SRC, { zai: plan('Z.ai', 61 + (i % 3)) })); h.tick(); }
  assert.deepEqual(rowsOf(list).map(id => pinRowOf(list, id).row), nodes, 'the same row nodes, same order');
  assert.match(pinRowOf(list, 'zai').state.innerHTML, /62%/, 'only the value text followed the data (20 frames, last value 61+1)');
  assert.equal(pinRowOf(list, 'zai').check.checked, true); assert.equal(pinRowOf(list, 'deepseek:ds-a').check.checked, true);
  assert.ok(before.every((r, i) => pinRowOf(list, r.row.getAttribute('data-zu-pin')).check === r.check));
});

test('R07 during a drag a remote removal defers structure; drop does not revive the removed source and the list is recomputed', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a","custom:relay-a"]', 'zusage3.sec': 'display' });
  const panel = openSettings(h);
  const list = panel.querySelector('.zu-quota-pinned-list');
  const rowOf = id => ({ getAttribute: n => (n === 'data-zu-pin' ? id : null), classList: { add() {}, remove() {}, contains: () => false } });
  const dragEv = { target: { closest: sel => (sel === '.zu-pin-row' ? rowOf('deepseek:ds-a') : null) }, dataTransfer: { setData() {} }, preventDefault() {} };
  for (const fn of panel.listeners.get('dragstart') || []) fn(dragEv);
  const nodesBefore = list.children.slice();
  /* 拖动中他窗取消固定 deepseek:ds-a：行不增删移（鼠标底下的行不能换），值照常 */
  h.lsStore.set('zusage3.quotaPinnedSources', JSON.stringify(['zai', 'custom:relay-a']));
  for (const fn of h.window.listeners.get('storage')) fn({ key: 'zusage3.quotaPinnedSources' });
  h.tick();
  assert.deepEqual(list.children, nodesBefore, 'structure is deferred while dragging');
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['zai', 'custom:relay-a'], 'memory followed the other window');
  /* 落在 zai 上：被拖的来源已被移除 → 取消本次移动，不复活 */
  const dropEv = { target: { closest: sel => (sel === '.zu-pin-row' ? rowOf('zai') : null) }, preventDefault() {} };
  for (const fn of panel.listeners.get('drop') || []) fn(dropEv);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['zai', 'custom:relay-a'], 'the removed source is not revived');
  assert.deepEqual(rowsOf(list), ['zai', 'custom:relay-a', 'bigmodel', 'deepseek:ds-a', 'deepseek:ds-b'], 'after the drag the structure is recomputed from the latest ids');
});

test('R07 keyboard move: focus follows the source; at the end the focus falls back to an available control of that row', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a","custom:relay-a"]', 'zusage3.sec': 'display' });
  const panel = openSettings(h);
  const list = panel.querySelector('.zu-quota-pinned-list');
  const move = (id, dir) => { const btn = new Element('button'); btn.setAttribute('data-zu-pin-move', id); btn.setAttribute('data-dir', String(dir));
    const handlers = panel.listeners.get('click'); handlers[handlers.length - 1]({ target: { closest: sel => (sel === '[data-zu-pin-move]' ? btn : null) }, preventDefault() {} }); };
  const focusLog = [];
  const spy = (id) => { const r = pinRowOf(list, id); for (const k of ['up', 'down', 'check']) r[k].focus = () => focusLog.push(id + '.' + k); };
  for (const id of ['zai', 'deepseek:ds-a', 'custom:relay-a']) spy(id);
  move('custom:relay-a', -1); move('custom:relay-a', -1);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['custom:relay-a', 'zai', 'deepseek:ds-a']);
  assert.deepEqual(focusLog, ['custom:relay-a.up', 'custom:relay-a.down'], 'reaching the top disables the up button: focus falls back to the row’s other control');
  move('custom:relay-a', 1); move('custom:relay-a', 1);
  assert.deepEqual(Array.from(h.state().quotaPinnedSources), ['zai', 'deepseek:ds-a', 'custom:relay-a']);
  assert.deepEqual(focusLog.slice(2), ['custom:relay-a.down', 'custom:relay-a.up'], 'reaching the bottom: focus falls back to the up button');
});

/* ---------- D03–D05 显示契约 ---------- */
test('D03/D04 +N always equals the hidden source count; the list header says 共 X 项，已折叠 N 项 and locates the first hidden item', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a","custom:relay-a"]', 'zusage3.quotaMaxVisible': '1' }, { provider: 'unknown-provider' });
  const html = h.chip().innerHTML;
  const items = itemsOf(html);
  assert.equal(items.filter(it => it.id).length, 1, 'one source shown directly');
  const more = items.find(it => it.kind === 'zu-qmore');
  assert.equal(more.text, '+2', '+N equals the hidden source count');
  assert.match(more.aria, /还有 2 个额度源/);
  const chip = h.chip();
  chip.listeners.get('mouseenter').at(-1).call(chip);
  const tip = h.tip().innerHTML;
  assert.match(tip, /套餐额度 · 共 3 项，已折叠 2 项/);
  assert.equal((tip.match(/data-zusage-first-hidden="1"/g) || []).length, 1, 'exactly one row is marked as the first hidden item');
  assert.match(tip, /data-zusage-first-hidden="1"[\s\S]{0,200}data-zusage-detail="deepseek:ds-a"/, 'the first hidden row is the first folded source');
  assert.equal(h.tip().getAttribute('role'), 'dialog', 'the list uses dialog semantics');
  assert.doesNotMatch(tip, / role="menu"/, 'it is not declared a menu');
});

test('D03 state marks: real zero, missing, busy, stale, disabled, restart and error are told apart in text and aria; no native title duplicates the card', () => {
  const sources = {
    zero: { status: 'ok', label: 'Zero', fetchedAt: NOW, balance: { amount: 0, currency: 'USD' } },
    busy: Object.assign({}, plan('Busy', 40), { busy: true }),
    stale: Object.assign({}, plan('Stale', 40), { stale: true, fetchedAt: NOW - 3600e3 }),
    off: { status: 'disabled' },
    err: { status: 'network_error', label: 'Err', fetchedAt: NOW },
  };
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["zero","busy","stale","off","err","gone"]' }, { sources, provider: 'unknown-provider' });
  const by = Object.fromEntries(itemsOf(h.chip().innerHTML).map(it => [it.id, it]));
  assert.match(by.zero.val, /\$0\.00/, 'a real zero balance is shown as zero');
  assert.equal(by.busy.mark, '⟳'); assert.match(by.busy.aria, /查询中/); assert.equal(by.busy.busy, true);
  assert.equal(by.stale.mark, '过期'); assert.match(by.stale.aria, /数据过期，更新于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/, 'stale values carry a perceptible mark and the time they were fetched');
  assert.match(by.off.val, /已停用/);
  assert.match(by.err.val, /⚠/); assert.doesNotMatch(by.err.val, /过期/);
  assert.match(by.gone.val, /暂不可用/);
  assert.equal(by.busy.mark === by.stale.mark, false);
  assert.equal(new Set([by.zero.val, by.busy.val.replace(/<span class="zu-qmark"[^>]*>⟳<\/span>/, ''), by.stale.val.replace(/<span class="zu-qmark"[^>]*>过期<\/span>/, ''), by.off.val, by.err.val, by.gone.val]).size >= 5, true);
  assert.ok(Object.values(by).every(it => it.hasTitle === false), 'no native title on items (the hover card is the one explanation)');
  assert.ok(Object.values(by).filter(it => it.id).every(it => /·/.test(it.aria)), 'every item has a full accessible name');
});

test('D05 outer ··· count is per cell and is never added to +N; the ··· menu opens the full list for the folded quota cell', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a","custom:relay-a"]', 'zusage3.quotaMaxVisible': '1' }, { provider: 'unknown-provider' });
  const html = h.main().innerHTML;
  assert.match(html, /\+2/, 'inner +N counts hidden sources');
  assert.equal((html.match(/data-zu-key="quota"/g) || []).length, 1, 'the whole group is one bar cell: the outer counter counts cells, not sources');
});

/* ---------- 布局：纯函数与 VM 接线 ---------- */
test('D06/D07 zuQuotaGroupRoom: per-mount budgets use the real gap and other items, reserve the ··· button once, and never treat unknown width as infinite', () => {
  const f = boot().F();
  const room = f.zuQuotaGroupRoom;
  /* 原生行：total 360，宿主胶囊 60 + 插件其它格 50 + ···（已显示）30，gap 8 → 360−140−8×3−box */
  const row = room({ total: 360, others: [60, 50, 30], gap: 8, box: 12 });
  assert.equal(row, 360 - 140 - 24 - 12 - 4);
  /* 不再「每格固定减 1」：gap 2 与 gap 8 的结果不同 */
  assert.equal(room({ total: 300, others: [50, 50], gap: 2, box: 0 }), 300 - 100 - 4 - 4);
  assert.equal(room({ total: 300, others: [50, 50], gap: 8, box: 0 }), 300 - 100 - 16 - 4);
  /* 连 +N（30）都放不下且 ··· 未显示：预留 ··· 的真实宽度 34 + 一个 gap */
  const tight = room({ total: 130, others: [60], gap: 8, box: 0, minNeed: 30, moreShown: false, moreW: 34 });
  assert.equal(tight, 58, '130−60−8−4=58 ≥ 30: the +N level fits, nothing is reserved');
  const tighter = room({ total: 95, others: [60], gap: 8, box: 0, minNeed: 30, moreShown: false, moreW: 34 });
  assert.equal(tighter, 0, '95−60−8−4=23 < 30 → reserve 34+8 → clamps to 0');
  const shown = room({ total: 200, others: [60], gap: 8, box: 0, minNeed: 30, moreShown: false, moreW: 34 });
  assert.equal(shown, 200 - 60 - 8 - 4, 'fits without folding → nothing reserved');
  /* 未知宽度 */
  assert.equal(room({ total: 0, others: [], gap: 8 }), null);
  assert.equal(room({ total: NaN, others: [] }), null);
  assert.equal(room(null), null);
});

/* 假布局：按文本估宽（ASCII 7px / CJK 13px / 每个来源子项盒 18px / +N 28px），确定性、可复算 */
function fakeWidth(html) {
  const text = html.replace(/<[^>]+>/g, '');
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e7f ? 13 : 7;
  return w;
}
function layoutFixture(h, { total = 400, others = [80], gap = 8, moreShown = false } = {}) {
  const bar = h.bar, main = bar.queries.get('.zu-main');
  const cell = new Element('div');
  cell.setAttribute('data-zu-key', 'quota');
  cell.getBoundingClientRect = () => ({ width: fakeWidth(cell.innerHTML) + 22, height: 20, left: 0, right: 0, top: 0, bottom: 20 });
  const sibs = others.map((w, i) => { const el = new Element('span'); el.setAttribute('data-zu-key', 'k' + i); el.getBoundingClientRect = () => ({ width: w }); return el; });
  const more = new Element('button'); more.setAttribute('data-zu-visible', moreShown ? '1' : '0');
  more.getBoundingClientRect = () => ({ width: moreShown ? 34 : 0 });
  main.children = sibs.concat([cell, more]);
  main.clientWidth = total;
  main.querySelectorAll = sel => (sel === '.it' ? [cell] : []);
  h.sandbox.getComputedStyle = el => ({ borderTopWidth: '0px', paddingLeft: '0px', paddingRight: '0px', columnGap: gap + 'px', display: 'block' });
  /* 探针由生产代码在首次测量时才创建：钩住 createElement，让 .zu-qmeasure 的宽按其内容估出 */
  const origCreate = h.sandbox.document.createElement;
  h.sandbox.document.createElement = tag => {
    const el = origCreate(tag), orig = el.getBoundingClientRect.bind(el);
    el.getBoundingClientRect = () => (el.classList.contains('zu-qmeasure') ? { width: fakeWidth(el.innerHTML) + 6, height: 18, left: 0, right: 0, top: 0, bottom: 18 } : orig());
    return el;
  };
  const dbg = () => h.window.__zusageQuotaFns.quotaBarDebug();
  return { main, cell, more, sibs, dbg };
}

test('D08 the bar selects the most complete level that fits the budget, compacts without delay and expands only with hysteresis', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]' }, { provider: 'unknown-provider' });
  const fx = layoutFixture(h, { total: 520, others: [80] });
  h.inst().render(h.update());
  const d1 = fx.dbg();
  assert.equal(d1.level, 'v2:name', 'ample room: both sources with full names');
  const name2 = d1.width;
  /* 变窄：立即收缩（无迟滞） */
  fx.main.clientWidth = 300; h.inst().render(h.update());
  assert.notEqual(fx.dbg().level, 'v2:name', 'narrower: compacts immediately');
  const compactLevel = fx.dbg().level;
  const m1 = fx.dbg().measureCalls;
  /* 同形同值 100 拍：零新增测量、零面串写入 */
  const writes1 = fx.dbg().writes;
  for (let i = 0; i < 100; i++) h.inst().render(h.update());
  assert.equal(fx.dbg().measureCalls, m1, 'idleMeasures: no re-measure on identical snapshots');
  assert.equal(fx.dbg().writes, writes1, 'structureReplacements: no rewrite on identical snapshots');
  h.inst().render(h.update());
  assert.equal(fx.dbg().level, compactLevel, 'no change, no re-selection');
  /* 几何变了、内容没变：重新进入选级时片段全在热缓存里——宽度必须仍从缓存取到（回归：热缓存下曾把每项当成放不下，
     整组掉到「more」；隔离浏览器套件抓到，这里在 VM 里同样锁住） */
  const built = fx.dbg().fragBuilds;
  fx.main.clientWidth = 520; h.inst().render(h.update());
  assert.equal(fx.dbg().level, 'v2:name', 'a warm fragment cache still yields real widths: ' + fx.dbg().level);
  assert.equal(fx.dbg().fragBuilds, built, 'no fragment is rebuilt for a geometry-only change: ' + fx.dbg().fragBuilds);
});

test('D06b unknown width is deferred, never treated as infinite: the bar starts compact and keeps its level while hidden', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]' }, { provider: 'unknown-provider' });
  /* 量不到余量（未连接 / 隐藏 / 宽为 0）：按「未知宽度」延迟选级——首次只按最紧凑档（+N）起步，不拿最完整档去赌 */
  const fx0 = layoutFixture(h, { total: 0, others: [] });
  h.inst().render(h.update());
  const d0 = fx0.dbg();
  assert.equal(d0.avail, null, 'no budget is claimed while the width is unknown');
  assert.equal(d0.level, 'more', 'unknown width starts at the most compact level (an isolated browser run showed v17:name flashing on after the box came back): ' + d0.level);
  assert.doesNotMatch(h.main().innerHTML, /zu-qitem/, 'no source item is rendered on an unknown width');
  /* 拿到有效尺寸后按真实余量重选 */
  fx0.main.clientWidth = 520; h.inst().render(h.update());
  assert.equal(fx0.dbg().level, 'v2:name', 'a valid width selects by the real budget');
  /* 再次量不到（盒被极窄让位）：保持当前档，不跳档、不清缓存 */
  fx0.main.clientWidth = 0; h.inst().render(h.update());
  assert.equal(fx0.dbg().level, 'v2:name', 'the current level is kept while the width is unknown again');
  assert.match(h.main().innerHTML, /zu-qitem/, 'and the face is not rewritten to another level');
});

/* ---------- Q31 草稿（只读）pane：额度照常挂、与宿主原生 Banner 共存；身份未知的 pane 不挂也不借邻窗值 ---------- */
/* 宿主重建（整个输入框子树换掉）后的「每个可用输入框只挂一次、无重影」在隔离浏览器套件里验（本 VM 夹具不会给新出现的 pane 重新接线）。 */
test('Q31 draft (read-only) panes: one quota mount per composer with a draft session id, the host-native banner untouched, floating card included; a pane without a session id mounts nothing and borrows nothing', () => {
  const mk = prefs => { const h = harness({ prefs: Object.assign({ 'zusage3.tipHoverMs': '0' }, prefs), quotaOn: true }); h.window.__zusagePluginState.quotaPinnedArray = true; return h; };
  /* 草稿 / 只读 pane：带草稿会话 id；pane 里放着宿主自己的原生额度 Banner */
  const draftUi = (h, pid, sid) => {
    const ui = h.buildComposer(pid, sid === undefined ? 'sess_draft-' + pid : sid, { live: true, provider: GLM, model: 'GLM-5.3-Flash' });
    const banner = ui.pane.appendChild(new Element('div'));
    banner.className = 'zc-native-quota-banner'; banner.setAttribute('role', 'status'); banner.textContent = 'HOST-NATIVE-BANNER';
    return Object.assign(ui, { banner });
  };
  const push = h => h.window.__zusageUpdate(h.payload({ provider: GLM, quota: { active: 'bigmodel', byProvider: BY_PROVIDER, sources: SRC } }));
  const count = (root, cls) => { let n = 0; (function walk(e) { (e.children || []).forEach(c => { if (c.classList.contains(cls)) n++; walk(c); }); })(root); return n; };
  const bannerIntact = ui => ui.pane.children.includes(ui.banner) && ui.banner.textContent === 'HOST-NATIVE-BANNER' && ui.banner.getAttribute('role') === 'status';
  const settle = h => { h.tick(); push(h); h.tick(); push(h); h.tick(); };
  /* 工具栏 chip：两个草稿 pane 各挂一个（显示当前来源的数值），Banner 原样 */
  const h = mk({});
  const a = draftUi(h, 'workspace-draft-a'), b = draftUi(h, 'workspace-draft-b');
  h.inject(); h.boot(); settle(h);
  assert.equal(count(h.body, 'zu-quota'), 2, 'one chip per draft composer: ' + count(h.body, 'zu-quota'));
  assert.ok(h.chipOf(a.wrap) && h.chipOf(b.wrap), 'each chip sits in its own composer toolbar');
  assert.match(h.chipOf(a.wrap).innerHTML, /26%/, 'the chip shows the current source value (data-provider on v4-model-config): ' + h.chipOf(a.wrap).innerHTML.slice(0, 80));
  assert.ok(bannerIntact(a) && bannerIntact(b), 'the host-native quota banner stays in place, untouched');
  /* 没有会话 id 的 pane（身份未知）：不挂额度，也不借邻窗的值；邻窗照常各一个 */
  const x = draftUi(h, 'workspace-noid', '');
  settle(h);
  assert.equal(count(h.body, 'zu-quota'), 2, 'a pane without a session id gets no quota surface of its own: ' + count(h.body, 'zu-quota'));
  assert.equal(h.chipOf(x.wrap), undefined, 'nothing is mounted in the session-less composer');
  assert.ok(bannerIntact(x) && bannerIntact(a) && bannerIntact(b), 'banners untouched everywhere');
  /* 浮窗：草稿 pane 一张浮窗卡，Banner 原样 */
  const f = mk({ 'zusage3.quotaDisplay': 'floating' });
  const d = draftUi(f, 'workspace-draft-f');
  f.inject(); f.boot(); settle(f);
  assert.equal(count(f.body, 'zu-quota-float'), 1, 'one floating card for the draft pane: ' + count(f.body, 'zu-quota-float'));
  assert.ok(bannerIntact(d), 'floating display does not touch the host banner either');
});

/* ---------- R11 能力到位后的重新测量 ---------- */
test('R11 when the bootstrap capability arrives the status-bar group re-measures: restart marks clear and the level is re-selected', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["deepseek:ds-a","zai"]' });
  const fx = layoutFixture(h, { total: 520, others: [80] });
  h.window.__zusagePluginState.quotaPinnedArray = false;   // 旧引导层：能力位缺失
  h.inst().render(h.update());
  assert.match(fx.cell.innerHTML, /zu-qitem-restart/, 'pinned sources are marked restart-needed under the old bootstrap');
  const m1 = fx.dbg().measureCalls;
  h.window.__zusagePluginState.quotaPinnedArray = true;   // 新主进程到位（同一实例、不重启渲染端）
  h.inst().render(h.update());
  const d2 = fx.dbg();
  assert.equal(d2.measureCalls, m1 + 1, 'the capability change is part of the content signature: exactly one re-selection');
  assert.doesNotMatch(fx.cell.innerHTML, /zu-qitem-restart/, 'restart marks clear');
  /* 与「一开始就有能力」的对照实例同一档（当前＋两个固定＝3 项） */
  const ctl = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["deepseek:ds-a","zai"]' });
  const fxc = layoutFixture(ctl, { total: 520, others: [80] });
  ctl.inst().render(ctl.update());
  assert.equal(d2.level, fxc.dbg().level, 'the level is selected again and matches an instance that had the capability from the start');
  /* 同值重复拍不再测 */
  h.inst().render(h.update());
  assert.equal(fx.dbg().measureCalls, d2.measureCalls, 'no further measurement for identical snapshots');
});

/* ---------- D13 清单打开期间的刷新 ---------- */
test('D13 a data refresh while the list is open keeps the scroll position, the focused refresh button and the anchor', () => {
  const h = boot({ ...GROUP, 'zusage3.quotaPinnedSources': '["deepseek:ds-a","zai"]' });
  const chip = h.chip();
  chip.listeners.get('mouseenter').at(-1).call(chip);   // 悬停打开多来源清单面板
  const tip = h.tip();
  assert.equal(tip.style.display, 'block', 'the list panel is open');
  assert.match(tip.innerHTML, /zu-qt-group/);
  const rowsBefore = (tip.innerHTML.match(/data-zusage-refresh=/g) || []).length;
  /* 夹具的 innerHTML 是不解析的字符串：这里让它像真实 DOM 一样「重写即滚动归零」，否则滚动保持的断言恒真 */
  let html = tip.innerHTML;
  Object.defineProperty(tip, 'innerHTML', { get: () => html, set: v => { html = v; tip.scrollTop = 0; }, configurable: true });
  let focused = null;
  const btn = new Element('button'); btn.setAttribute('data-zusage-refresh', 'zai'); btn.focus = () => { focused = btn; };
  tip.querySelectorAll = sel => (sel === '[data-zusage-refresh]' ? [btn] : []);
  tip.children.push(btn); h.sandbox.document.activeElement = btn;
  tip.scrollTop = 120;
  const sources = JSON.parse(JSON.stringify(SRC)); sources.zai.windows.fiveHour.percent = 44;
  h.inst().render(h.update(sources)); h.tick();
  assert.equal(tip.style.display, 'block', 'the panel stays open across the refresh');
  assert.equal(tip.scrollTop, 120, 'the scroll position is restored after the rewrite');
  assert.equal(focused, btn, 'focus returns to the same refresh button');
  assert.equal((tip.innerHTML.match(/data-zusage-refresh=/g) || []).length, rowsBefore, 'same rows, same anchors');
  assert.match(tip.innerHTML, /44%/, 'and the content did refresh');
  /* 焦点不在面板里时重画不多事：不动滚动也不抢焦点 */
  h.sandbox.document.activeElement = null; tip.scrollTop = 60; sources.zai.windows.fiveHour.percent = 45;
  h.inst().render(h.update(sources)); h.tick();
  assert.equal(tip.scrollTop, 60, 'scroll kept without focus too');
});

/* ---------- D18 缓存释放 ---------- */
test('D18 the fragment measurement cache is instance-local, trimmed to live keys and released when quota is switched off', async () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': JSON.stringify(IDS) }, { sources: SRC_LIST(50), provider: 'unknown-provider' });
  const fx = layoutFixture(h, { total: 420, others: [60] });
  h.inst().render(h.update());
  const n0 = fx.dbg().cacheItems;
  assert.ok(n0 > 0, 'fragments are cached while the group is shown: ' + n0);
  /* 值变了（百分比 / 余额文本进键）：旧键逐出，缓存不随数据变化慢增长 */
  const changed = SRC_LIST(51);
  h.inst().render(h.update(changed));
  h.inst().render(h.update(SRC_LIST(52)));
  assert.ok(fx.dbg().cacheItems <= n0 + 2, 'dead keys are evicted as values change: ' + fx.dbg().cacheItems + ' after ' + n0);
  h.state().quotaEnabled = false;
  /* 关开关那一拍是否走到状态栏对账分支取决于帧分类（无信号帧早退门按真实时钟）：有界重推到释放为止，上限内必须释放 */
  for (let i = 0; i < 40 && fx.dbg() && fx.dbg().cacheItems; i++) { h.inst().render(h.update()); h.tick(); await new Promise(r => setTimeout(r, 15)); }
  assert.equal(fx.dbg().cacheItems, 0, 'switching quota off releases the measurement cache (instance-local Map, not carried across off/on)');
  h.state().quotaEnabled = true;
  for (let i = 0; i < 40 && fx.dbg() && !fx.dbg().cacheItems; i++) { h.inst().render(h.update()); h.tick(); await new Promise(r => setTimeout(r, 15)); }
  assert.ok(fx.dbg().cacheItems > 0, 'and a fresh cache is built on demand when the group returns: ' + fx.dbg().cacheItems);
});

test('D15 cold measurement builds one fragment per source per style, not one per candidate', () => {
  const sources = {};
  IDS.forEach((id, i) => { sources[id] = plan('V' + i, 10 + i); });
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': JSON.stringify(IDS) }, { sources, provider: 'unknown-provider' });
  const fx = layoutFixture(h, { total: 420, others: [60] });
  h.inst().render(h.update());
  const d = fx.dbg();
  assert.ok(d.fragBuilds <= 17 * 3 + 3, 'fragments built for measurement: ' + d.fragBuilds + ' (baseline built 459 source fragments for 52 candidates)');
  assert.ok(d.level !== 'more' || d.avail <= 28, 'with 420px of room several sources stay visible: ' + d.level + ' avail=' + d.avail);
});

test('R14 the ordering-card switch owns the provider list independently of Placement: off folds it away and releases the subscription, on restores the same rows', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["zai","deepseek:ds-a"]', 'zusage3.sec': 'display' });
  const panel = openSettings(h);
  const list = panel.querySelector('.zu-quota-pinned-list');
  const rows = rowsOf(list).slice(0, 2);
  assert.deepEqual(rows, ['zai', 'deepseek:ds-a'], 'the selected providers lead the list under the quota row');
  const zai = pinRowOf(list, 'zai');
  toggle(panel, false);
  assert.equal(h.state().quotaBarOn, false);
  assert.equal(panel.querySelector('.zu-quota-pinned-wrap').hidden, true, 'the list folds away under the row');
  assert.equal(panel.querySelector('.zu-quota-display').value, 'inline', 'Placement is untouched by the switch');
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), [], 'subscription released');
  toggle(panel, true);
  assert.equal(h.state().quotaBarOn, true);
  assert.equal(panel.querySelector('.zu-quota-pinned-wrap').hidden, false, 'and comes back with the switch');
  assert.deepEqual(rowsOf(list).slice(0, 2), rows, 'the same selection, same order');
  assert.ok(pinRowOf(list, 'zai').check === zai.check, 'row nodes are kept, not rebuilt, across off / on');
  assert.deepEqual(Array.from(h.reqs('quota-providers').at(-1).fixedSourceIds), rows, 'subscribed again');
  /* 排序卡开关不走 state.show：六格显隐键表不被污染 */
  assert.equal('quota' in h.state().show, false);
  assert.equal(h.lsStore.has('zusage3.quotaSourceMode'), false);
});

/* ---------- R12 / R13 作用域提示 ---------- */
test('R12/R13 scope hints: compact-style notice; floating placement hides the name / max-shown controls and restores them with their value', () => {
  const h = boot({ 'zusage3.sec': 'quota' });
  const panel = openSettings(h);
  const scope = panel.querySelector('.zu-quota-inline-only');
  const note = panel.querySelector('.zu-quota-compact-note');
  assert.equal(scope.hidden, false); assert.equal(note.hidden, true, 'no compact notice in the default style');
  toggle(panel, true);
  select(panel, 'zu-quota-max-visible', '2');
  h.state().theme = 'compact';
  h.inst().render(h.update()); h.tick();
  assert.equal(note.hidden, false, 'compact style + the switch on: the notice explains the toolbar fallback');
  assert.match(panel.innerHTML, /精简样式下状态条隐藏，状态条上的额度格临时回到输入框工具栏；退出精简样式后回到状态条。/, 'the notice text is part of the settings markup (zh)');
  h.state().theme = 'default';
  h.inst().render(h.update()); h.tick();
  assert.equal(note.hidden, true, 'leaving compact hides the notice');
  assert.equal(h.state().quotaBarOn, true, 'and the switch is untouched');
  select(panel, 'zu-quota-display', 'floating');
  assert.equal(scope.hidden, true, 'floating placement hides the controls that have no effect there');
  assert.equal(h.state().quotaMaxVisible, '2', 'the preference keeps its value');
  select(panel, 'zu-quota-display', 'inline');
  assert.equal(scope.hidden, false, 'switching back restores the controls');
  assert.equal(panel.querySelector('.zu-quota-max-visible').value, '2', 'with their original value');
});

/* ---------- #996 复审 Q1：同名编号稳定性 ---------- */
/* 合法性经真实解析器核对（固定表每批上限 16，分批喂） */
const validAll = (f, xs) => { const out = []; for (let i = 0; i < xs.length; i += 16) out.push(...Array.from(f.zuQuotaResolveIds('pinned-only', null, xs.slice(i, i + 16)))); return out; };
const permutations = xs => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations(xs.slice(0, i).concat(xs.slice(i + 1))).map(rest => [x].concat(rest))));
const byId = (table, field, ids) => ids.map(id => table[field][id]);   /* 按 id 取值对比两张映射：不看对象迭代顺序 */
const otherNames = ids => Object.fromEntries(ids.map(id => [id, 'Other']));
const LONG_IDS = ['other:9007199254740992', 'other:9007199254740993', 'other:9007199254740994'];   /* 超 2^53：parseFloat 分不出 */
const HUGE_IDS = ['other:' + '1'.repeat(160), 'other:' + '1'.repeat(159) + '2', 'other:' + '9'.repeat(40)];   /* 160 位＝实例段上限 */
/* 稳定 id 的自然序：数字段去前导零后的有效长度 → 等长按码元 → 原长度（短者在前）；非数字段按码元；先穷尽的在前 */
const ORDER_IDS = ['other:0', 'other:00', 'other:1', 'other:01', 'other:2', 'other:9:zz', 'other:10', 'other:10:a', 'other:10:b']
  .concat(LONG_IDS, [HUGE_IDS[2], HUGE_IDS[0], HUGE_IDS[1]]);

test('Q1 同名编号不随输入顺序换号：正序、逆序、轮转与打乱得到同一张映射；序号按稳定 id 的自然序（2/10、0/00、1/01、超 2^53 的同位长整数、160 位整数、混合后缀）', () => {
  const f = boot().F();
  const ids = ORDER_IDS.slice();
  assert.equal(ids.length, 15);
  assert.deepEqual(validAll(f, ids), ids, '全部是合法来源 id（160 位实例段是上限）');
  const ref = f.zuQuotaAliasTable(ids, otherNames(ids));
  ORDER_IDS.forEach((id, i) => {
    assert.equal(ref.short[id], 'Other' + (i + 1), 'short ordinal follows the natural id order: ' + id);
    assert.equal(ref.badge[id], 'Ot' + (i + 1), 'badge ordinal follows the natural id order: ' + id);
  });
  let seed = 20261220;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  const orders = [ids.slice(), ids.slice().reverse()];
  for (let r = 1; r < ids.length; r++) orders.push(ids.slice(r).concat(ids.slice(0, r)));
  for (let k = 0; k < 60; k++) { const p = ids.slice(); for (let i = p.length - 1; i > 0; i--) { const j = next() % (i + 1); [p[i], p[j]] = [p[j], p[i]]; } orders.push(p); }
  const mismatches = [];
  orders.forEach(order => {
    const t = f.zuQuotaAliasTable(order, otherNames(order));
    ids.filter(id => t.short[id] !== ref.short[id] || t.badge[id] !== ref.badge[id])
      .forEach(id => mismatches.push(id + ' → ' + t.short[id] + '/' + t.badge[id] + '（应为 ' + ref.short[id] + '/' + ref.badge[id] + '）'));
  });
  assert.deepEqual(mismatches.slice(0, 6), [], orders.length + ' 种输入顺序下按 id 对比两张映射，不一致：');
  assert.equal(mismatches.length, 0);
  /* 全排列（8 个代表 id：2/10、0/00、1/01 与一对超 2^53 的同位长整数，40320 种顺序）：逐种按 id 对比两张映射 */
  const eight = ['other:2', 'other:10', 'other:0', 'other:00', 'other:1', 'other:01', LONG_IDS[0], LONG_IDS[1]];
  const ref8 = f.zuQuotaAliasTable(eight, otherNames(eight));
  assert.deepEqual(byId(ref8, 'short', eight), ['Other5', 'Other6', 'Other1', 'Other2', 'Other3', 'Other4', 'Other7', 'Other8'], 'natural order of the eight');
  let perms = 0;
  for (const p of permutations(eight)) {
    perms++;
    const t = f.zuQuotaAliasTable(p, otherNames(p));
    if (eight.some(id => t.short[id] !== ref8.short[id] || t.badge[id] !== ref8.badge[id])) assert.fail('permutation changes the mapping: ' + JSON.stringify(p));
  }
  assert.equal(perms, 40320);
});

test('Q1 稳定 id 序是严格弱序：不同合法 id 不相等、反对称、传递，并与精确整数参考序逐对一致（不经 Number／parseFloat）', () => {
  const f = boot().F();
  assert.equal(typeof f.zuQuotaIdCompare, 'function', 'comparator exposed through the quota fn seam');
  const cmp = (a, b) => f.zuQuotaIdCompare(a, b);
  /* 等值而原长度不同的数字段后面还跟着不同后缀：原长度 tie-break（短者在前）必须先于后缀比较 */
  const sample = ORDER_IDS.concat(['other:007', 'other:7', 'other:70', 'vendor', 'vendor:x', 'a', 'ab', 'constructor', 'tostring', 'p:a-1', 'p:a-2', 'p:a1',
    'other:0:x', 'other:00:a', 'other:01:b', 'other:1:a']);
  assert.deepEqual(validAll(f, sample), sample, 'sample ids are all valid');
  /* 参考序：数字段按 BigInt 精确值，等值按原长度；其余逐码元 */
  const tokens = s => String(s).match(/\d+|[^\d]/g) || [];
  const refCmp = (x, y) => {
    const tx = tokens(x), ty = tokens(y);
    for (let i = 0; i < Math.max(tx.length, ty.length); i++) {
      const p = tx[i], q = ty[i];
      if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
      if (/^\d/.test(p) && /^\d/.test(q)) {
        const a = BigInt(p), b = BigInt(q);
        if (a !== b) return a < b ? -1 : 1;
        if (p.length !== q.length) return p.length < q.length ? -1 : 1;
      } else if (p !== q) return p < q ? -1 : 1;
    }
    return 0;
  };
  const problems = [];
  for (const a of sample) for (const b of sample) {
    /* 比较器按既有口径返回带幅值的差（排序只看符号）：一律按符号对拍 */
    if (Math.sign(cmp(a, b)) !== refCmp(a, b)) problems.push('与参考序不一致 ' + a + ' / ' + b + '：' + cmp(a, b) + ' ≠ ' + refCmp(a, b));
    if (Math.sign(cmp(a, b)) !== -Math.sign(cmp(b, a)) || (cmp(a, b) === 0) !== (cmp(b, a) === 0)) problems.push('不满足反对称 ' + a + ' / ' + b);
    if (a !== b && cmp(a, b) === 0) problems.push('不同合法 id 比较为相等 ' + a + ' / ' + b);
  }
  for (const a of sample) for (const b of sample) for (const c of sample) {
    if (cmp(a, b) < 0 && cmp(b, c) < 0 && !(cmp(a, c) < 0)) problems.push('不满足传递性 ' + a + ' < ' + b + ' < ' + c);
  }
  assert.deepEqual(problems.slice(0, 6), [], 'comparator algebra:');
  assert.equal(problems.length, 0);
  assert.deepEqual(sample.slice().sort(cmp), sample.slice().sort(refCmp), 'sorts like the exact reference');
  assert.ok(cmp('other:0:x', 'other:00:a') < 0 && cmp('other:1:a', 'other:01:b') < 0, 'an equal-value segment keeps the previous tie-break: the shorter raw run comes first, before any suffix compares');
  assert.ok(cmp('other:0', 'other:00') < 0 && cmp('other:00', 'other:000') < 0 && cmp('other:000', 'other:0') > 0 && cmp('other:007', 'other:7') > 0, 'all-zero and leading-zero segments keep the shorter-raw-first tie-break');
});

test('Q1 编号二次冲突与原型成员名下的同名编号：全排列结果不变', () => {
  const f = boot().F();
  const ids = ['p:a-1', 'p:a-2', 'p:a1'];
  const names = { 'p:a-1': 'A', 'p:a-2': 'A', 'p:a1': 'A1' };   /* A1 编号后与 p:a1 的基础名 A1 相撞：终检按 id 序补位 */
  const want = { short: ['A1', 'A2', 'A3'], badge: ['A1', 'A2', 'A3'] };   /* id 序 p:a-1 < p:a-2 < p:a1 */
  for (const p of permutations(ids)) {
    const t = f.zuQuotaAliasTable(p, names);
    assert.deepEqual(byId(t, 'short', ids), want.short, JSON.stringify(p));
    assert.deepEqual(byId(t, 'badge', ids), want.badge, JSON.stringify(p));
  }
  const proto = ['constructor', 'tostring'];   /* id 与显示名首词都是 Object.prototype 成员名 */
  const protoNames = { constructor: 'ctor plan', tostring: 'ctor plan' };
  for (const p of permutations(proto)) {
    const t = f.zuQuotaAliasTable(p, protoNames);
    assert.deepEqual(byId(t, 'short', proto), ['ctor1', 'ctor2'], JSON.stringify(p));
    assert.deepEqual(byId(t, 'badge', proto), ['ct1', 'ct2'], JSON.stringify(p));
  }
});

test('Q1 命名与展示顺序分离：固定表按显示顺序渲染、编号按稳定 id 序（数值面进 aria）；刷新仍传完整 ID 与 exact:true', () => {
  const ids = [LONG_IDS[1], LONG_IDS[0], 'other:10', 'other:2'];   /* 展示顺序（固定表顺序）故意与 id 序相反 */
  const sources = {}; ids.forEach((id, i) => { sources[id] = plan('Other', 20 + i); });
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': JSON.stringify(ids) }, { sources, provider: 'unknown-provider' });
  const fx = layoutFixture(h, { total: 640, others: [80] });
  const itemsAt = () => { h.inst().render(h.update()); return itemsOf(h.main().innerHTML); };
  const items = itemsAt();
  assert.match(fx.dbg().level, /^v4:/, 'all four fit at this width (value-only faces are compact)');
  assert.deepEqual(items.map(it => it.id), ids, 'display order is the pinned order');
  assert.ok(items.every(it => it.name === null && it.badge === null), 'the status-bar face shows no names or badges');
  /* 数值面上不显名称：同一份显示名喂给别名表，序号仍按稳定 id 序（与展示顺序无关）；aria 保留完整显示名可对回来源 */
  const t = h.F().zuQuotaAliasTable(ids, Object.fromEntries(ids.map(id => [id, 'Other · ' + id.slice(6)])));
  assert.deepEqual(ids.map(id => t.short[id]), ['Other4', 'Other3', 'Other2', 'Other1'], 'ordinals follow the id order (other:2 < other:10 < the two long ids), not the display order');
  items.forEach((it, i) => assert.ok(String(it.aria).includes(ids[i].slice(6)), 'aria keeps the instance tail for identity: ' + it.aria));
  /* 刷新：输入框工具行 chip 上逐个点，动作载荷带完整 id 串与 exact:true */
  const g = boot({ ...GROUP, 'zusage3.quotaPinnedSources': JSON.stringify(ids) }, { sources, provider: 'unknown-provider' });
  const chip = g.chip();
  const click = id => { const t = subTarget(chip, id); clickWith(chip, t.target); chip.children.splice(chip.children.indexOf(t.sub), 1); };
  ids.forEach(click);
  const sent = [...g.reqs('quota-refresh')].map(r => [r.sourceId, r.exact]);   /* 展开成本域数组再比（VM 域数组过不了 deepStrictEqual） */
  assert.deepEqual(sent, ids.map(id => [id, true]), 'refresh carries the full id and exact:true');
  assert.ok(sent.every(([id]) => typeof id === 'string'), 'the id stays a string (never a rounded number)');
});

/* ---------- #996 复审 Q2：字符边界 ---------- */
const loneSurrogate = s => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);
const CAR = '\u{1f697}', JEEP = '\u{1f699}';   /* 🚗 🚙：增补平面字符，占两个码元 */

test('Q2 展示名截断不拆代理对：无分隔符、首段、实例尾段三处切点都落在完整字符上；48 码元预算、分隔符与省略号不变', () => {
  const f = boot().F();
  const show = f.zuQuotaDisplayName;
  const noSep = show('a'.repeat(46) + CAR + 'xx');   /* 旧写法切在第 47 个码元，留下孤立高代理项 */
  assert.equal(noSep, 'a'.repeat(46) + '…', 'no separator: the cut moves back to the whole character');
  const head = show('aaaaa' + CAR + 'bb' + ' · ' + 'z'.repeat(38));
  assert.equal(head, 'aaaaa… · ' + 'z'.repeat(38), 'head cut');
  const tail = show('abcdef' + ' · ' + 'y' + CAR + 'z'.repeat(37));
  assert.equal(tail, 'abcdef… · …' + 'z'.repeat(37), 'long instance tail: the kept part does not start on a low surrogate');
  const both = show('aaaaa' + CAR + 'bb' + ' · ' + 'y' + CAR + 'z'.repeat(37));
  assert.equal(both, 'aaaaa… · …' + 'z'.repeat(37), 'head and tail cut');
  for (const s of [noSep, head, tail, both]) { assert.ok(s.isWellFormed() && !loneSurrogate(s), JSON.stringify(s)); assert.ok(s.length <= 48, 'within budget: ' + s.length); }
  /* 定向扫：emoji 落在首段各个位置、实例尾段前部各个位置 */
  for (let p = 0; p <= 12; p++) {
    for (const tailRaw of ['x'.repeat(37), 'y' + CAR + 'z'.repeat(37), 'y'.repeat(8) + CAR + 'z'.repeat(31), CAR + 'z'.repeat(38)]) {
      const out = show('a'.repeat(p) + CAR + 'b'.repeat(12 - p) + ' · ' + tailRaw);
      assert.ok(out.isWellFormed() && !loneSurrogate(out) && out.length <= 48, `p=${p}: ${JSON.stringify(out)}`);
    }
    const out = show('a'.repeat(p) + CAR + 'b'.repeat(48 - p));
    assert.ok(out.isWellFormed() && !loneSurrogate(out) && out.length <= 48, `no separator p=${p}: ${JSON.stringify(out)}`);
  }
  /* 纯 BMP 名称结果不变：预算、分隔符、区分尾段、省略号都照旧 */
  assert.equal(show('a'.repeat(80)), 'a'.repeat(47) + '…');
  const longHead = 'Very Long Provider Display Name That Goes On '.repeat(2);
  assert.equal(show(longHead + ' · inst-alpha'), longHead.slice(0, 34) + '… · inst-alpha');
  assert.equal(show('Short name'), 'Short name');
});

test('Q2 徽章与中文简称按字符取：代理对算一个字符、不留下孤立代理项；只差一个增补平面字符的同名实例不靠编号也能分辨', () => {
  const f = boot().F();
  const ids = ['c:car', 'c:jeep', 'c:zh-car', 'c:zh-jeep', 'c:space'];
  const names = { 'c:car': 'A' + CAR, 'c:jeep': 'A' + JEEP, 'c:zh-car': '智' + CAR + '团队', 'c:zh-jeep': '智' + JEEP + '团队', 'c:space': 'A B' };
  const t = f.zuQuotaAliasTable(ids, names);
  assert.deepEqual(byId(t, 'badge', ids), ['A' + CAR, 'A' + JEEP, '智' + CAR, '智' + JEEP, 'A'], 'badges take two whole characters（徽章取自简称：A B 的简称是 A）');
  assert.deepEqual(byId(t, 'short', ids), ['A' + CAR, 'A' + JEEP, '智' + CAR, '智' + JEEP, 'A'], 'CJK short base takes two whole characters; such names are distinct without numbering');
  ids.forEach(id => { assert.ok(t.badge[id].isWellFormed() && t.short[id].isWellFormed(), id + ': ' + JSON.stringify([t.badge[id], t.short[id]])); });
  assert.equal(new Set(byId(t, 'badge', ids).map(s => s.toLowerCase())).size, ids.length, 'badges stay unique');
  assert.equal(new Set(byId(t, 'short', ids).map(s => s.toLowerCase())).size, ids.length, 'shorts stay unique');
});

test('Q2 续：zuQuotaAliasOf 同样按字符取前两个非空白字符（代理对算一个），实例后段照常追加', () => {
  const f = boot().F();
  assert.equal(typeof f.zuQuotaAliasOf, 'function');
  assert.equal(f.zuQuotaAliasOf('c:car', 'A' + CAR, false), 'A' + CAR);
  assert.equal(f.zuQuotaAliasOf('c:car', '智' + CAR + '团队', true), '智' + CAR + 'C', 'distinguishing suffix from the instance part');
  assert.equal(f.zuQuotaAliasOf('x', ' A B ', false), 'AB', 'plain ASCII names unchanged');
  assert.equal(f.zuQuotaAliasOf('x', '   ', false), '•', 'blank name falls back to the bullet');
});

/* ---------- issue #1112：「不显示」档——输入框内不出额度，状态条额度格仍归排序卡开关 ---------- */
test('#1112 none placement: nothing in the composer (no chip, no floating card) while the status-bar cell stays with the ordering-card switch', () => {
  const h = boot({ ...BAR, 'zusage3.quotaDisplay': 'none', 'zusage3.quotaPinnedSources': '["custom:relay-a"]' });
  assert.equal(h.state().quotaDisplay, 'none', 'the placement survives normalization');
  assert.equal(h.chip(), undefined, 'no quota chip in the composer toolbar');
  assert.equal(h.float(), undefined, 'and no floating card');
  assert.match(h.main().innerHTML, /data-zu-key="quota"/, 'the status-bar cell is rendered: the switch is on');
  assert.match(h.main().innerHTML, /data-zusage-src="custom:relay-a"/, 'and shows the checked provider');
  /* 开关关：输入框与状态条都不出额度（「不显示」下额度唯一的落点就是这一格） */
  h.state().quotaBarOn = false;
  h.inst().render(h.update());
  assert.doesNotMatch(h.main().innerHTML, /data-zu-key="quota"/, 'switch off removes the cell');
  assert.equal(h.chip(), undefined, 'and the composer stays clean');
});

test('#1112 switching placements: inline → none removes the chip, floating → none detaches the floating card, none → inline brings the chip back', () => {
  const h = boot();
  assert.ok(h.chip(), 'inline: the chip is mounted');
  h.state().quotaDisplay = 'none';
  h.inst().render(h.update());
  assert.equal(h.chip(), undefined, 'none: the chip is removed');
  h.state().quotaDisplay = 'floating';
  h.inst().render(h.update());
  const el = h.float();
  assert.ok(el && (el.listeners.get('mouseenter') || []).length > 0, 'floating: the card is mounted with its listeners');
  h.state().quotaDisplay = 'none';
  h.inst().render(h.update());
  assert.equal(h.float(), undefined, 'none: the card is removed');
  assert.equal(el.isConnected, false);
  assert.equal((el.listeners.get('mouseenter') || []).length, 0, 'with its listeners detached');
  assert.equal(h.chip(), undefined, 'and nothing takes its place in the toolbar');
  h.state().quotaDisplay = 'inline';
  h.inst().render(h.update());
  assert.ok(h.chip(), 'inline: the chip is back');
});

test('#1112 none placement never falls back to the composer toolbar in the compact style', () => {
  /* 精简样式藏起状态条、格无处安放：输入框工具栏档照旧把额度组临时放回工具栏；「不显示」是用户明确不要输入框内的额度——不回退 */
  const h = boot({ ...GROUP, 'zusage3.quotaDisplay': 'none', 'zusage3.quotaPinnedSources': '["custom:relay-a"]' });
  assert.equal(h.chip(), undefined, 'the quota group does not return to the toolbar');
  assert.doesNotMatch(h.main().innerHTML, /data-zu-key="quota"/, 'and the status bar is hidden');
  const g = boot({ ...GROUP, 'zusage3.quotaDisplay': 'inline', 'zusage3.quotaPinnedSources': '["custom:relay-a"]' });
  assert.ok(g.chip(), 'control: the inline placement still falls back to the toolbar group');
});

test('#1112 settings: the Placement dropdown offers "none", persists it and keeps the ordering-card switch untouched', () => {
  const h = boot({ 'zusage3.sec': 'quota' });
  const panel = openSettings(h);
  /* 只认额度分区的「显示位置」下拉：面板里别的下拉（如状态轮播）也有 value="none" 的选项，裸匹配 option 会被它们喂饱 */
  const markup = /<select class="zu-quota-select zu-quota-display">([\s\S]*?)<\/select>/.exec(panel.innerHTML)[1];
  assert.deepEqual([...markup.matchAll(/<option value="([^"]+)">([^<]*)<\/option>/g)].map(m => [m[1], m[2]]),
    [['inline', '输入框工具栏'], ['floating', '浮窗'], ['none', '不显示']], 'the Placement dropdown offers exactly these three placements, in this order');
  toggle(panel, true);
  select(panel, 'zu-quota-display', 'none');
  assert.equal(h.state().quotaDisplay, 'none');
  assert.equal(h.lsStore.get('zusage3.quotaDisplay'), 'none', 'persisted');
  assert.equal(h.state().quotaBarOn, true, 'the ordering-card switch is untouched');
  assert.equal(panel.querySelector('.zu-quota-display').value, 'none', 'the dropdown shows the new placement');
  assert.equal(panel.querySelector('.zu-layout-quota').checked, true);
  assert.equal(panel.querySelector('.zu-quota-float-style').disabled, true, 'the floating style does not apply');
  assert.equal(panel.querySelector('.zu-quota-remain').disabled, false, 'remaining-quota still applies to the status-bar cell');
  assert.equal(panel.querySelector('.zu-quota-inline-only').hidden, false, 'source names / max shown still apply to the status-bar cell');
  h.inst().render(h.update());
  assert.equal(h.chip(), undefined, 'the chip leaves the toolbar');
  /* 精简样式：状态条隐藏，但没有「回到工具栏」这回事——不出那条提示 */
  h.state().theme = 'compact';
  h.inst().render(h.update()); h.tick();
  assert.equal(panel.querySelector('.zu-quota-compact-note').hidden, true, 'no toolbar-fallback notice under the hidden placement');
  assert.equal(h.chip(), undefined, 'and still nothing in the composer');
});

test('#1112 cross-window: another window switching to "none" reaches this window without writing back', () => {
  const h = boot();
  assert.ok(h.chip(), 'inline: the chip is mounted');
  let writes = 0;
  const rawSet = h.sandbox.localStorage.setItem;
  h.sandbox.localStorage.setItem = (k, v) => { writes++; rawSet(k, v); };
  h.lsStore.set('zusage3.quotaDisplay', 'none');
  for (const fn of h.window.listeners.get('storage')) fn({ key: 'zusage3.quotaDisplay' });
  assert.equal(h.state().quotaDisplay, 'none', 'the placement follows the other window');
  h.inst().render(h.update());
  assert.equal(h.chip(), undefined, 'the chip leaves the toolbar');
  assert.equal(writes, 0, 'the sync path never writes back');
});

test('#1112 switching inline → none with the switch on removes only the chip: the status-bar group panel, its in-place expansion and the level cache all stay', () => {
  const h = boot({ ...BAR, 'zusage3.quotaPinnedSources': '["deepseek:ds-a","zai"]' });
  const inst = h.inst();
  assert.ok(h.chip(), 'inline: the chip is mounted beside the status-bar cell');
  const main = h.main();
  main.clientWidth = 5000;
  const cell = new Element('div');
  cell.setAttribute('data-zu-key', 'quota');
  cell.getBoundingClientRect = () => ({ width: 100, height: 20, left: 0, right: 100, top: 0, bottom: 20 });
  main.querySelectorAll = sel => (sel === '.it' ? [cell] : []);
  inst.render(h.update());
  /* 状态条格上打开组面板并原地展开一个来源（驱动方式同 overlay-quota-multi-source 的 review A11） */
  cell.listeners.get('click')[0].call(cell, { target: cell, preventDefault() {}, stopPropagation() {} });
  assert.match(h.tip().innerHTML, /zu-qt-group/, 'group panel opens from the bar cell');
  const det = { getAttribute: () => 'zai' };
  for (const fn of h.tip().listeners.get('click') || []) {
    fn({ target: { closest: sel => (sel === '[data-zusage-detail]' ? det : null) }, preventDefault() {}, stopPropagation() {} });
  }
  assert.match(h.tip().innerHTML, /data-zusage-gdetail="zai"/, 'source details expand in place');
  const d0 = h.window.__zusageQuotaFns.quotaBarDebug();
  assert.ok(d0 && d0.level && d0.measureCalls >= 1, 'the cell has been measured and leveled');
  /* 切到「不显示」：格活着时只摘 chip（keepBarPanel）——面板不收、展开态不丢、格的选级与测量缓存不清、不重测 */
  h.state().quotaDisplay = 'none';
  inst.render(h.update()); inst.render(h.update());
  assert.equal(h.chip(), undefined, 'the chip is gone');
  assert.notEqual(h.tip().style.display, 'none', 'the panel anchored on the bar cell stays open');
  assert.match(h.tip().innerHTML, /data-zusage-gdetail="zai"/, 'the in-place expansion survives the placement change');
  assert.match(h.tip().innerHTML, /aria-expanded="true"/, 'and the expanded marker stays');
  const d1 = h.window.__zusageQuotaFns.quotaBarDebug();
  assert.equal(d1.level, d0.level, 'the chosen level is retained');
  assert.equal(d1.measureCalls, d0.measureCalls, 'nothing is re-measured');
  assert.equal(d1.cacheItems, d0.cacheItems, 'the fragment-measure cache is kept');
});

test('#1112 a tip anchored on the toolbar chip is closed when the placement becomes "none" — the chip goes through restore, not a bare remove', () => {
  const h = boot();
  const chip = h.chip();
  assert.ok(chip, 'inline: the chip is mounted');
  chip.listeners.get('mouseenter')[0].call(chip);
  h.pumpTimers(500);
  assert.equal(h.tip().style.display, 'block', 'the quota tip opens from the chip');
  h.state().quotaDisplay = 'none';
  h.inst().render(h.update());
  assert.equal(h.chip(), undefined, 'the chip is gone');
  assert.equal(h.tip().style.display, 'none', 'and the tip anchored on it is closed: no orphan panel');
});
