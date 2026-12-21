/* RaxBox Quota Monitor 1.1 R2——工作包 probe.cjs 的生产适配器（测试夹具，不进分发清单）。
 * 来源模式已不存储（改由排序卡「套餐额度」开关＝显示位置的状态栏档＋供应商列表派生）：原来的来源模式键夹具换成
 * GROUP（状态栏＋精简样式：组回到工具栏 chip）或纯状态栏位置；供应商列表挂在排序卡那一行下，设置类场景停在显示分区。
 * 导出 async function (vectors)：用真实生产代码（整份 overlay.js 进 VM 的 quota-chip-harness、真实 quota-client.cjs 配假 fetch）
 * 走一遍 vectors.json 的场景，把「观察到的」结果映射成 probe.cjs 约定的 JSON。只做映射，不复写业务逻辑、不返回预期常量；
 * 模拟的只有网络、凭据、时间（假对象）。隔离适配器不等于验收——真机证据另见证据目录。 */
'use strict';
const path = require('node:path');
const { harness, Element, pinRowOf } = require('./quota-chip-harness.cjs');
const Q = require(path.join(__dirname, '..', '..', 'quota-client.cjs'));

const NOW = 1790000000000;
const K_PIN = 'zusage3.quotaPinnedSources', K_SEC = 'zusage3.sec';
const GROUP = { 'zusage3.quotaBarOn': '1', 'zusage3.theme': 'compact' };
const win = pcts => Object.fromEntries(Object.entries(pcts).map(([k, percent]) => [k, { percent, resetsAt: NOW }]));
const plan = (label, fiveHour, extra) => Object.assign({ status: 'ok', label, fetchedAt: NOW, stale: false, error: '', level: 'max',
  plan: { productName: label }, windows: win({ fiveHour }), models: [] }, extra || {});
const SRC = {
  bigmodel: plan('BigModel', 26),
  'deepseek:ds-a': { status: 'ok', label: 'DeepSeek', fetchedAt: NOW, stale: false, balance: { amount: 110, currency: 'CNY' } },
  zai: plan('Z.ai', 61, { windows: win({ fiveHour: 61, weekly: 12, monthly: 3 }) }),
};
const GLM = 'account:bigmodel-individual-coding-plan';
const TEAM = 'account:bigmodel-team-coding-plan';

function boot(prefs = {}, { caps = true, quotaOn = true, provider = GLM, sources = SRC, byProvider = {}, active = 'bigmodel' } = {}) {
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
  const reqs = action => h.window.__zusagePluginRequests.filter(r => r.action === action);
  const bars = [];
  (function walk(e) { (e.children || []).forEach(c => { if (/zusage-root/.test(c.className || '')) bars.push(c); walk(c); }); })(h.body);
  return Object.assign(h, { ui, update, reqs, state: () => h.window.quotaTest.state(), bar: bars[0], inst: () => h.window.quotaTest.instances()[0],
    chip: () => h.chipOf(ui.wrap), tip: () => h.tipEl(), main: () => bars[0] && bars[0].queries.get('.zu-main'),
    float: () => h.body.children.find(el => el.classList.contains('zu-quota-float')) });
}
function openSettings(h) {
  const gear = h.bar.queries.get('.zu-gear');
  for (const fn of gear.listeners.get('click')) fn({ stopPropagation() {} });
  return h.body.children.find(el => el.classList.contains('zu-settings'));
}
function pinBox(panel, id, checked) {
  const control = new Element('input');
  control.type = 'checkbox';
  control.classList.add('zu-pin-check'); control.setAttribute('data-zu-pin-check', id); control.checked = checked;
  panel.listeners.get('change')[0]({ target: control });
}
function subTarget(root, id) {
  const sub = new Element('span');
  sub.setAttribute('data-zusage-src', id);
  root.appendChild(sub);
  const target = { closest(sel) { return sel === '[data-zusage-src], .zu-qmore' ? sub : null; }, getAttribute(k) { return sub.getAttribute(k); },
    get __zuQ() { return sub.__zuQ; }, set __zuQ(x) { sub.__zuQ = x; }, classList: sub.classList };
  return { sub, target };
}
const idsOf = html => [...html.matchAll(/data-zusage-src="([^"]*)"/g)].map(m => m[1]);
const dec = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/* 面上某个来源的可见金额与币种文本（含可访问文本）；条目不在面上时给出实际可访问的占位文本 */
function faceText(html, id) {
  const at = html.indexOf('data-zusage-src="' + id + '"');
  if (at < 0) return 'absent:' + id;
  const start = html.lastIndexOf('<span class="zu-qitem', at);
  const rest = html.slice(start);
  const end = rest.slice(1).search(/<span class="zu-qitem|<span class="zu-qmore/) ;
  const item = end < 0 ? rest : rest.slice(0, end + 1);
  const aria = (/aria-label="([^"]*)"/.exec(item) || ['', ''])[1];
  const val = dec((/<span class="zu-qval">([\s\S]*?)<\/span>(?:<span class="zu-qmark"[^>]*>[^<]*<\/span>)?<\/span>\s*$/.exec(item) || ['', ''])[1].replace(/<[^>]+>/g, ''));
  return val + ' | ' + dec(aria);
}

module.exports = async function r2ProbeAdapter(v) {
  const out = {};
  const { initial, attempt, remove, current } = v.pin;
  const pinSources = {};
  initial.concat([attempt]).forEach((id, i) => { pinSources[id] = plan('V' + i, 5 + i); });
  pinSources[current] = plan('Cur', 7);

  /* ---- rejected：第 17 次勾选后的五处实际 ID ---- */
  const a = boot({ 'zusage3.quotaBarOn': '1', [K_PIN]: JSON.stringify(initial.slice(0, 15)), [K_SEC]: 'display' }, { sources: pinSources });
  const panelA = openSettings(a);
  pinBox(panelA, initial[15], true);   // 第 16 个：接受
  const other = boot(Object.fromEntries(a.lsStore), { sources: pinSources });   // 他窗：在本次尝试之前启动，之后收不到 storage 事件（被拒的变更不落盘）
  pinBox(panelA, attempt, true);       // 第 17 个：拒绝
  const lastProviders = a.reqs('quota-providers').at(-1);
  out.rejected = {
    checked: Array.from(a.state().quotaPinnedSources),
    persisted: JSON.parse(a.lsStore.get(K_PIN)),
    subscribed: Array.from(lastProviders.fixedSourceIds),
    otherWindow: Array.from(other.state().quotaPinnedSources),
  };
  out.rejected.reloaded = Array.from(boot(Object.fromEntries(a.lsStore), { sources: pinSources }).state().quotaPinnedSources);
  /* ---- mixed：16 固定＋不同的当前 ---- */
  const mixed = boot({ ...GROUP, [K_PIN]: JSON.stringify(initial) }, { sources: pinSources, provider: 'different', byProvider: { different: current } });
  out.mixed = idsOf(mixed.chip().innerHTML);
  /* ---- afterReplace：移除一个后新增，追加到末尾 ---- */
  pinBox(panelA, remove, false);
  pinBox(panelA, attempt, true);
  out.afterReplace = Array.from(a.state().quotaPinnedSources);

  /* ---- key / balance：连续三帧，busy / status 不变 ---- */
  const h = boot({ ...GROUP, [K_PIN]: '["k","b"]', [K_SEC]: 'display' });
  const panel = openSettings(h);
  const list = panel.querySelector('.zu-quota-pinned-list');
  const keyEntry = k => ({ status: 'ok', label: 'Key', fetchedAt: NOW, quotaSummary: { remaining: k.remaining, used: 1, limit: 9, currency: k.currency } });
  const balEntry = b => (b ? { status: 'ok', label: 'Bal', fetchedAt: NOW, balance: { amount: b.amount, currency: b.currency } } : { status: 'ok', label: 'Bal', fetchedAt: NOW });
  let sameCheckboxNode = true;
  let checkNode = null;
  out.keyText = v.key.map(k => {
    h.update({ k: keyEntry(k), b: balEntry(null) }); h.tick();
    const row = pinRowOf(list, 'k'); if (!checkNode) checkNode = row && row.check; else if (!row || row.check !== checkNode) sameCheckboxNode = false;
    return faceText(h.chip().innerHTML, 'k');
  });
  out.balanceText = v.balance.map(b => {
    h.update({ k: keyEntry(v.key[0]), b: balEntry(b) }); h.tick();
    const row = pinRowOf(list, 'k'); if (!row || row.check !== checkNode) sameCheckboxNode = false;
    return faceText(h.chip().innerHTML, 'b');
  });
  out.sameCheckboxNode = sameCheckboxNode;
  /* ---- reorderExtraRequests：仅重排 ---- */
  const before = h.reqs('quota-refresh').length, reports = h.reqs('quota-providers').length;
  const btn = new Element('button'); btn.setAttribute('data-zu-pin-move', 'b'); btn.setAttribute('data-dir', '-1');
  const handlers = panel.listeners.get('click');
  handlers[handlers.length - 1]({ target: { closest: sel => (sel === '[data-zu-pin-move]' ? btn : null) }, preventDefault() {} });
  out.reorderExtraRequests = h.reqs('quota-refresh').length - before + Math.max(0, h.reqs('quota-providers').length - reports);

  /* ---- team：四处视图 ---- */
  const sentinel = v.team.sentinel;
  const teamSources = v.team.teamEntry === null ? { [v.team.personal]: plan('BigModel', 26, { balance: { amount: sentinel, currency: 'USD' } }) }
    : (v.team.teamEntry && typeof v.team.teamEntry === 'object' ? Object.assign({ [v.team.personal]: plan('BigModel', 26, { balance: { amount: sentinel, currency: 'USD' } }) }, { [v.team.team]: v.team.teamEntry }) : { [v.team.personal]: plan('BigModel', 26) });
  const hasSentinel = s => String(s).includes(String(sentinel));
  const usesPersonal = (view, sources) => !!view && !!view.q && view.q === (sources[v.team.personal] || null);
  /* 真实点击委托：工具栏 chip / 浮窗 / 状态栏格用各自节点上最后一个 click 监听，清单面板用模块级 quotaTip 的第 0 个 */
  const clickAndCount = (h2, el, id, idx) => {
    const t = subTarget(el, id), list = el.listeners.get('click'), fn = list[idx == null ? list.length - 1 : idx];
    const b4 = h2.reqs('quota-refresh').length;
    fn.call(el, { target: t.target, preventDefault() {}, stopPropagation() {} });
    return h2.reqs('quota-refresh').length > b4;
  };
  const textOf = html => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  // toolbar：跟随当前＝团队档的单源 chip
  const tb = boot({}, { provider: v.team.provider, sources: teamSources });
  out.team = { toolbar: { id: tb.chip().__zuQ.sourceId, personalEntryUsed: usesPersonal(tb.chip().__zuQ, teamSources) || hasSentinel(tb.chip().innerHTML), personalActionEnabled: clickAndCount(tb, tb.chip(), v.team.team), display: textOf(tb.chip().innerHTML) } };
  // group：团队＋个人并列的组面板
  const gp = boot({ ...GROUP, [K_PIN]: JSON.stringify([v.team.team]) }, { provider: v.team.provider, sources: teamSources });   // v838 pinned-only：组观察对象＝勾选的团队行（当前项不自动上面）
  const chip = gp.chip(); chip.listeners.get('mouseenter').at(-1).call(chip);
  const group = chip.__zuQ && chip.__zuQ.group, teamRow = (group || []).find(g => g.id === v.team.team);
  /* 观察对象是团队那一行：混合组里个人来源是用户固定的一行，合法并列——「是否带入团队」只看团队行自己的视图、↻ 与文案 */
  const tipClick = id => { const b4 = gp.reqs('quota-refresh').length;
    gp.tip().listeners.get('click')[0]({ target: { closest: sel => (sel === '[data-zusage-refresh]' ? { getAttribute: () => id } : null) }, preventDefault() {}, stopPropagation() {} });
    return gp.reqs('quota-refresh').length > b4; };
  out.team.group = { id: teamRow ? teamRow.id : null, personalEntryUsed: usesPersonal(teamRow && teamRow.view, teamSources) || hasSentinel((teamRow && teamRow.name) + ' ' + (teamRow && teamRow.summary)),
    personalActionEnabled: teamRow ? tipClick(v.team.team) : false, display: teamRow ? textOf(teamRow.name + ' ' + teamRow.summary) : '' };
  // bar：跟随当前的单项快速路径；格节点由夹具提供，quotaBarSync 绑定后与真机同一套事件委托
  const sb = boot({ 'zusage3.quotaBarOn': '1' }, { provider: v.team.provider, sources: teamSources });
  const cell = new Element('div'); cell.setAttribute('data-zu-key', 'quota');
  cell.getBoundingClientRect = () => ({ width: 100, height: 20, left: 0, right: 100, top: 0, bottom: 20 });
  const main = sb.main(); const origAll = main.querySelectorAll.bind(main);
  main.querySelectorAll = sel => (sel === '.it' ? [cell] : origAll(sel));
  main.clientWidth = 5000;   // 布局宽度是夹具给的（VM 没有排版，同 review A9 的宽裕条）：真机上格挂好就有有效尺寸；不给的话生产按「未知宽度」延迟选级、只留 +N（R2 约定：未知≠无限）
  sb.inst().render(sb.update(teamSources, v.team.provider));
  out.team.bar = { id: (idsOf(cell.innerHTML)[0] || null), personalEntryUsed: hasSentinel(cell.innerHTML) || usesPersonal(cell.__zuQ, teamSources), personalActionEnabled: idsOf(cell.innerHTML)[0] ? clickAndCount(sb, cell, v.team.team) : false, display: textOf(cell.innerHTML) };
  // float：单源浮窗
  const fl = boot({ 'zusage3.quotaDisplay': 'floating' }, { provider: v.team.provider, sources: teamSources });
  const float = fl.float();
  /* 单源浮窗没有分块属性：目标＝浮窗视图的 sourceId */
  out.team.float = { id: (float.__zuQ && float.__zuQ.sourceId) || idsOf(float.__zuFloat.contents.innerHTML)[0] || null, personalEntryUsed: usesPersonal(float.__zuQ, teamSources) || hasSentinel(float.__zuFloat.contents.innerHTML), personalActionEnabled: idsOf(float.__zuFloat.contents.innerHTML)[0] ? clickAndCount(fl, float, v.team.team) : false, display: textOf(float.__zuFloat.contents.innerHTML) };

  /* ---- race：真实 quota-client.cjs ＋ 假 fetch（request:A → switch:B → success:B → failure:A → success:A） ---- */
  const flush = () => new Promise(r => setTimeout(r, 5));
  const dsBalance = amount => JSON.stringify({ balance_infos: [{ currency: 'CNY', total_balance: String(amount), granted_balance: '0', topped_up_balance: String(amount) }] });
  const ACC = { A: 1, B: 99 };
  /* 期间错误写入的观察口径：success:B 落地之后、本轮判定结束之前，任何一次 onUpdate 把 ds-a 带离「B 的成功态」
     （status ok 且余额是 B 的）都算一次——晚到的 failure:A 会把 status 改成 network_error（余额对象可能还留着），
     只盯余额数值会漏掉这一种（变异 M9a 实测存活后修正）。 */
  let staleWrites = 0, switched = false, bApplied = false;
  const isBSuccess = () => { const src = client.view().sources['deepseek:ds-a']; return !!(src && src.status === 'ok' && src.balance && src.balance.amount === ACC.B); };
  const cfg = [['ds-a', 'https://api.deepseek.com/v1', 'sk-old']];
  const calls = [];
  const client = Q.createQuotaClient({
    env: { ZCODE_CREDENTIAL_SECRET: 'test-secret' }, now: () => NOW, credsPath: '/virtual/credentials.json', secretsPath: '/virtual/quota-secrets.json',
    readFile: p => { if (p.endsWith('credentials.json')) throw new Error('ENOENT'); if (p.endsWith('quota-secrets.json')) return { sources: {} }; return { config: { providerConfigRules: { providerRules: cfg.map(([id, baseUrl, apiKey]) => ({ providerId: id, providerName: id, config: { api: { type: 'openai-chat-completions', baseUrl }, access: { type: 'api-key', apiKey } } })) } } }; },
    customCfgPath: '/virtual/provider_config.json',
    fetchImpl: (url, opts) => { let resolve; const promise = new Promise(r => { resolve = r; }); calls.push({ resolve, auth: opts && opts.headers && (opts.headers.authorization || opts.headers.Authorization) }); return promise; },
    onUpdate: () => { if (switched && bApplied && !isBSuccess()) staleWrites++; },
  });
  const accountOf = () => { const src = client.view().sources['deepseek:ds-a']; return src && src.balance ? (src.balance.amount === ACC.B ? 'B' : src.balance.amount === ACC.A ? 'A' : '?') : (src && src.status === 'network_error' ? 'A(err)' : 'none'); };
  client.setProviders([], ['deepseek:ds-a']); client.tick();
  for (const round of ['failure:A', 'success:A']) {   // 向量后两步各是一份晚到的旧账号回包：同一请求只能结算一次，分两轮各送一份
    client.refreshSource('deepseek:ds-a', true);                                // request:A（强制重查：拿到账号 A 的在途请求）
    const oldCall = calls[calls.length - 1];
    cfg[0][2] = 'sk-new'; client.credentialsChanged(); client.tick();          // switch:B
    switched = true;
    calls[calls.length - 1].resolve({ status: 200, headers: { get: () => null }, text: async () => dsBalance(ACC.B) }); await flush();   // success:B
    bApplied = true; out.afterSuccessB = accountOf();
    if (round === 'failure:A') oldCall.resolve({ status: 500, headers: { get: () => null }, text: async () => 'boom' });               // failure:A
    else oldCall.resolve({ status: 200, headers: { get: () => null }, text: async () => dsBalance(ACC.A) });                            // success:A
    await flush();
    out.finalAccount = accountOf();
    if (round === 'failure:A') out.afterFailure = out.finalAccount;
    switched = false; bApplied = false;                                        // 本轮判定结束：下面只是复位到账号 A 的凭据供下一轮用
    cfg[0][2] = 'sk-old'; client.credentialsChanged(); client.tick();
    calls[calls.length - 1].resolve({ status: 200, headers: { get: () => null }, text: async () => dsBalance(ACC.A) }); await flush();
  }
  try { client.dispose(); } catch (e) { }
  out.staleWrites = staleWrites;
  return out;
};
