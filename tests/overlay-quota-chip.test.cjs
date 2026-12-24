const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { unwrapTokens } = require('./helpers/overlay-extract.cjs');   // Token 包装规范化
const source = unwrapTokens(fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8'));   // Token 包装规范化：串断言仍按迁移前原文匹配
const { harness, Element } = require('./helpers/quota-chip-harness.cjs');

/* 面板关闭态不在文档：经齿轮公开打开路径拿到面板引用，
 * 再摘回关闭态基线（与本文件既有用例「创建即在文档」时代的状态等价：已挂载、无 .open）。 */
function panelViaGear(h) {
  const bars = [];
  (function walk(e) { (e.children || []).forEach(c => { if (/zusage-root/.test(c.className || '')) bars.push(c); walk(c); }); })(h.body);
  const gear = bars.length ? bars[0].queries.get('.zu-gear') : null;
  for (const fn of (gear && gear.listeners.get('click')) || []) fn({ stopPropagation() {} });
  const panel = h.body.children.find(e => e.classes.has('zu-settings'));
  panel.classList.remove('open');
  return panel;
}


const NOW = Date.now();
const QUOTA_OK = {
  status: 'ok', providerId: 'account:bigmodel-individual-coding-plan', fetchedAt: NOW, stale: false, error: '', level: 'max',
  windows: { fiveHour: { percent: 26, resetsAt: NOW + 3600e3, details: [] }, weekly: { percent: 12, resetsAt: NOW + 3 * 86400e3, details: [] } },
  tools: { used: 48, total: 4000, resetsAt: NOW + 7 * 86400e3 }, models: ['GLM-5.3-Flash', 'GLM-4.6'],
  plan: { version: 'V1', productName: 'GLM Coding Max', validStart: '2026-02-28', validEnd: '2027-02-28' },
};
const withPct = (p, extra) => Object.assign({}, QUOTA_OK, { windows: { fiveHour: { percent: p, resetsAt: null, details: [] }, weekly: null } }, extra || {});

test('chip is inserted directly left of the context button with per-window segments and band colors', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'chip mounted');
  assert.equal(ui.wrap.children.indexOf(chip), ui.wrap.children.indexOf(ui.btn) - 1);
  assert.equal(chip.className, 'zu-quota');
  assert.equal(chip.innerHTML,
    '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">5时</span> 26%</span><span class="zu-qsep">|</span><span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">7天</span> 12%</span>');
  assert.equal(chip.getAttribute('aria-label'), '套餐已用 5时 26%，7天 12%');
  const live = h.liveOf(h.body.children.find(e => e.className === 'zusage-root'));
  assert.ok(live, 'a visually hidden live region is mounted inside this pane bar');
  assert.equal(live.getAttribute('aria-live'), 'polite');
  assert.equal(live.getAttribute('role'), 'status');
  assert.equal(live.getAttribute('aria-atomic'), 'true');
  assert.equal(live.parentElement.className, 'zusage-root', 'live region is scoped to its owning pane');
  assert.equal(chip.parentElement, ui.wrap, 'button chip stays beside the native context control');
  assert.equal(live.textContent, '套餐已用 5时 26%，7天 12%');
  assert.equal(chip.getAttribute('role'), 'button');
  assert.ok(chip.listeners.get('click') && chip.listeners.get('mouseenter'));
});

test('display gates: toggle off, unknown provider (new session), custom provider, old main process without quota field', () => {
  const off = harness({ quotaOn: false }), u0 = off.buildComposer('workspace-main', 'sid_main');
  off.inject(); off.boot(); off.tick();
  off.window.__zusageUpdate(off.payload({ quota: QUOTA_OK }));
  assert.equal(off.chipOf(u0.wrap), undefined, 'main-process truth off (explicit false) hides chip');

  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ provider: '', quota: QUOTA_OK }));   // 会话首个 main_turn 未完成
  assert.equal(h.chipOf(ui.wrap), undefined, 'no provider yet → hidden');
  h.window.__zusageUpdate(h.payload({ provider: 'new-provider', quota: QUOTA_OK }));   // 自定义 provider：不属套餐池
  assert.equal(h.chipOf(ui.wrap), undefined, 'custom provider → hidden');
  h.window.__zusageUpdate(h.payload());   // 旧主进程：payload 无 quota 字段
  assert.equal(h.chipOf(ui.wrap), undefined, 'no quota field → hidden, no throw');
  h.window.__zusageUpdate(h.payload({ quota: { status: 'not_configured', fetchedAt: 0, stale: false, error: '' } }));
  const ncChip = h.chipOf(ui.wrap);
  assert.ok(ncChip, 'not_configured → neutral info chip (v111 no longer hidden)');
  assert.match(ncChip.innerHTML, /额度 未配置/);
  assert.equal(ncChip.getAttribute('aria-label'), '额度 未配置');
  ncChip.listeners.get('mouseenter')[0].call(ncChip);   // info 分支 tooltip 引导去 ⚙ 配置
  assert.match(h.tipEl().innerHTML, /额度源/);
  h.window.__zusageUpdate(h.payload({ quota: { status: 'unsupported', reason: 'provider', fetchedAt: 0, stale: false, error: '' } }));
  const usChip = h.chipOf(ui.wrap);
  assert.ok(usChip, 'unsupported → neutral info chip (v111 no longer hidden)');
  assert.match(usChip.innerHTML, /额度 暂不支持/);
  h.window.__zusageUpdate(h.payload({ quota: { status: 'disabled', fetchedAt: 0, stale: false, error: '' } }));
  assert.equal(h.chipOf(ui.wrap), undefined, 'disabled (source explicitly off in ⚙) → hidden');
});

test('v616: hovering the quota chip pokes with reason hover (viewing pulls fresh quota data)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  const pokes = () => h.window.__zusagePluginRequests.filter((r) => r.action === 'quota-poke');
  assert.equal(pokes().length, 0);
  chip.listeners.get('mouseenter')[0].call(chip);
  assert.equal(pokes().length, 1, 'viewing the tooltip pulls fresh quota data');
  assert.equal(pokes()[0].reason, 'hover', '主进程按 reason 分流 pokeHover（60s 事件防抖；旧主进程忽略 reason 降级 reset poke）');
});

test('v616: stale generation does not poke from the chip tooltip (poke sits after the stale guard)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  const pokes = () => h.window.__zusagePluginRequests.filter((r) => r.action === 'quota-poke');
  h.window.__zusageGen += 1000;   // 模拟热重载：旧实例 stale 但尚未 dispose（变异 M13 在此转红）
  chip.listeners.get('mouseenter')[0].call(chip);
  assert.equal(pokes().length, 0, 'poke 在 stale()/连接性守卫之后：旧代悬停不发');
});

test('issue #261: info-mode tooltip still lists other ok sources; composite source id falls back to vendor label', () => {
  const h = harness({ prefs: { 'zusage3.quotaRemain': '1' } }), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'volcano', label: '火山方舟', kind: 'plan', enabled: true, unverified: true,
      credentialFields: ['accessKeyId', 'secretAccessKey'], keyConfigured: true, status: 'ok' },
  ] });
  /* 主显 custom 源 unsupported（Ark Agent Plan 端点不在 sub2api/legacy 协议内），
   * 后台 volcano 复合源已查询成功：info tooltip 不得吞掉它 */
  const quota = { active: 'custom:volcengine-agent-plan', byProvider: { 'volcengine-agent-plan': 'custom:volcengine-agent-plan' },
    sources: {
      'custom:volcengine-agent-plan': { status: 'unsupported', reason: 'provider', fetchedAt: 0, stale: false, error: '' },
      'volcano:volcengine-agent-plan': { status: 'ok', label: '火山方舟', kind: 'plan', fetchedAt: NOW, stale: false,
        windows: { fiveHour: { percent: 12, resetsAt: null }, weekly: { percent: 25, resetsAt: null }, monthly: { percent: 10, resetsAt: null } } },
      'account:deepseek': { status: 'auth_failed', fetchedAt: NOW, stale: false, error: 'bad key' },
    } };
  h.window.__zusageUpdate(h.payload({ provider: 'volcengine-agent-plan', quota }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'unsupported primary → info chip');
  assert.match(chip.innerHTML, /额度 暂不支持/);
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.match(html, /该数据源的额度\/余额形状暂不支持查询/);
  assert.match(html, /其他源<\/b><span>火山方舟 88% 75% 90%<\/span>/,
    'info 分支列出后台 ok 源；剩余口径（quotaRemain）传导到 info 分支的 helper（rem 声明曾位于 info 分支之后的变异在此转红）；srcLabels 只有裸厂商键，复合源 id 回退裸厂商名');
  assert.doesNotMatch(html, /account:deepseek/, '非 ok 源不进「其他源」（失败源标 ✓ 曾误导）');
});

test('v888 magpie split sources in the other-sources row: an extra source shows its own card name; an empty card shows — instead of ✓', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'magpie', label: 'Magpie', kind: 'plan', enabled: false, tier: 'verified', credentialFields: ['apiKey'], keyConfigured: true, status: 'ok' },
  ] });
  const quota = { active: 'magpie:magpie', byProvider: { magpie: 'magpie:magpie' },
    byProviderModel: { 'magpie\x1fr4coder/a': 'magpie:magpie', 'magpie\x1fcodexapis/b': 'magpie:magpie@k2' }, modelSplitProviders: ['magpie'],
    sources: {
      'magpie:magpie': { status: 'ok', label: 'R4 Coder', kind: 'plan', fetchedAt: NOW, stale: false, error: '', windows: { monthly: { percent: 60.9, resetsAt: null } } },
      'magpie:magpie@k2': { status: 'ok', label: 'CodexApis', kind: 'balance', fetchedAt: NOW, stale: false, error: '', balance: { amount: 0.08, currency: 'USD' } },
    } };
  const hover = () => { const chip = h.chipOf(ui.wrap); assert.ok(chip, '有 chip'); chip.listeners.get('mouseenter')[0].call(chip); return h.tipEl().innerHTML; };
  h.window.__zusageUpdate(h.payload({ provider: 'magpie', model: 'r4coder/a', quota }));
  const html = hover();
  assert.match(html, /其他源<\/b><span>CodexApis \$0\.08<\/span>/, '附属源显示卡自己的名字（同一供应商下几张卡都叫厂商名，分不清是哪家上游）');
  assert.doesNotMatch(html, /magpie:magpie@/, '内部源 id 不进 tooltip');
  /* 空卡：没有可展示的读数（窗口都在等重读）→「—」，不显示成有额度的 ✓ */
  quota.sources['magpie:magpie@k2'] = { status: 'ok', label: 'CodexApis', kind: 'plan', noReading: true, fetchedAt: NOW, stale: false, error: '' };
  h.window.__zusageUpdate(h.payload({ provider: 'magpie', model: 'r4coder/a', quota }));
  assert.match(hover(), /其他源<\/b><span>CodexApis —<\/span>/, '空卡不算有额度');
});

test('issue #261: value-mode tooltip keeps the other-sources row intact after helper extraction', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'volcano', label: '火山方舟', kind: 'plan', enabled: true, unverified: true,
      credentialFields: ['accessKeyId', 'secretAccessKey'], keyConfigured: true, status: 'ok' },
  ] });
  const quota = { active: 'custom:gw', byProvider: { gw: 'custom:gw' }, sources: {
    'custom:gw': { status: 'ok', label: 'sub2api', kind: 'plan', fetchedAt: NOW, stale: false,
      windows: { fiveHour: { percent: 33, resetsAt: null } } },
    'volcano:volcengine-agent-plan': { status: 'ok', label: '火山方舟', kind: 'plan', fetchedAt: NOW, stale: false,
      windows: { fiveHour: { percent: 12, resetsAt: null }, monthly: { percent: 10, resetsAt: null } } } } };
  h.window.__zusageUpdate(h.payload({ provider: 'gw', quota }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.match(html, /其他源<\/b><span>火山方舟 12% 10%<\/span>/);
  assert.doesNotMatch(html, /custom:gw/, '本 pane 自己的源不进「其他源」');
});

test('v111 default-on: chip shows when the initial plugin state lacks quotaEnabled', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.window.__zusagePluginState = {};   // 初始无该字段（主进程首推未到/字段缺省）：缺省开方向
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  assert.ok(h.chipOf(ui.wrap), 'quota data arrives → chip shown without explicit quotaEnabled:true');
  assert.match(h.chipOf(ui.wrap).innerHTML, /zu-qpct|zu-qseg/);   // 显示的是数据段，不是占位
});

test('team plan shows an explicit unsupported glyph instead of numbers', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ provider: 'account:bigmodel-team-coding-plan', quota: { status: 'unsupported', reason: 'team', fetchedAt: 0, stale: false, error: '' } }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip);
  assert.match(chip.innerHTML, /⊘/);
  assert.doesNotMatch(chip.innerHTML, /zu-qpct/);
  assert.equal(chip.getAttribute('aria-label'), '团队套餐额度暂不支持');
  chip.listeners.get('mouseenter')[0].call(chip);
  assert.match(h.tipEl().innerHTML, /团队套餐/);
});

test('segments use user bands 30/50/80/90 (inclusive lower bound); mixed windows keep their own bands', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: withPct(29.6) }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /zu-qseg zu-qb-calm"><span class="zu-qlabel">5时<\/span> 30%<\/span>/);   // 档位按原始值判（29.6 < 30 为 calm），显示四舍五入
  h.window.__zusageUpdate(h.payload({ quota: withPct(30) }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /zu-qseg zu-qb-norm"><span class="zu-qlabel">5时<\/span> 30%<\/span>/);
  h.window.__zusageUpdate(h.payload({ quota: withPct(50) }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /zu-qseg zu-qb-mid"><span class="zu-qlabel">5时<\/span> 50%<\/span>/);
  h.window.__zusageUpdate(h.payload({ quota: withPct(80) }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /zu-qseg zu-qb-high"><span class="zu-qlabel">5时<\/span> 80%<\/span>/);
  h.window.__zusageUpdate(h.payload({ quota: withPct(90) }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /zu-qseg zu-qb-crit"><span class="zu-qlabel">5时<\/span> 90%<\/span>/);
  h.window.__zusageUpdate(h.payload({ quota: withPct(100) }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /zu-qseg zu-qb-exc"><span class="zu-qlabel">5时<\/span> 100%<\/span>/);   // ≥100 满档呼吸闪烁（用户规格保留）
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { windows: { fiveHour: { percent: 96, resetsAt: null, details: [] }, weekly: { percent: 10, resetsAt: null, details: [] } } }) }));
  assert.equal(h.chipOf(ui.wrap).innerHTML,
    '<span class="zu-qseg zu-qb-crit"><span class="zu-qlabel">5时</span> 96%</span><span class="zu-qsep">|</span><span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">7天</span> 10%</span>');
  assert.equal(h.liveOf(h.body.children.find(e => e.className === 'zusage-root')).textContent, '套餐已用 5时 96%，7天 10%', 'live region announces changed values');
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { windows: { fiveHour: { percent: 96, resetsAt: null, details: [] }, weekly: { percent: 10, resetsAt: null, details: [] } } }) }));
  assert.equal(h.liveOf(h.body.children.find(e => e.className === 'zusage-root')).textContent, '套餐已用 5时 96%，7天 10%', 'unchanged values do not rewrite the live region');
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { busy: true, windows: { fiveHour: { percent: 96, resetsAt: null, details: [] }, weekly: { percent: 10, resetsAt: null, details: [] } } }) }));
  assert.equal(h.liveOf(h.body.children.find(e => e.className === 'zusage-root')).textContent, '套餐额度查询中', 'busy state is announced');
  h.window.quotaTest.instances()[0].dispose();
  assert.equal(h.liveOf(ui.card.parentElement), undefined, 'pane disposal removes its live region with the bar');
});

test('failures keep the last good value with a warning mark; no value shows the mark alone; stale dims', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { status: 'network_error', error: 'HTTP 502' }) }));
  let chip = h.chipOf(ui.wrap);
  assert.match(chip.innerHTML, /7天<\/span> 12%<\/span><span class="zu-qwarn">⚠<\/span>/);   // 旧值保留 + 警示标
  h.window.__zusageUpdate(h.payload({ quota: { status: 'auth_failed', fetchedAt: 0, stale: false, error: 'HTTP 401' } }));
  chip = h.chipOf(ui.wrap);
  assert.equal(chip.innerHTML, '<span class="zu-qwarn">⚠</span>');
  assert.equal(chip.getAttribute('aria-label'), '认证失效：重新登录 ZCode 后自动恢复');
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { stale: true }) }));
  chip = h.chipOf(ui.wrap);
  assert.equal(chip.className, 'zu-quota zu-qstale');
  // ok 态但接口回空窗口：没有可显示的数字 → 不渲染空 chip
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { windows: { fiveHour: null, weekly: null } }) }));
  assert.ok(!h.chipOf(ui.wrap));
});

test('react commit that displaces the chip is healed back to the button\'s left within one heavy tick', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  ui.wrap.children.splice(ui.wrap.children.indexOf(chip), 1);   // 模拟 React 提交把手动节点挤到按钮之后
  ui.wrap.children.push(chip);
  assert.equal(ui.wrap.children[ui.wrap.children.length - 1], chip);
  h.tick();
  assert.equal(ui.wrap.children.indexOf(chip), ui.wrap.children.indexOf(ui.btn) - 1);
  assert.equal(ui.wrap.children.filter(e => e.classList.contains('zu-quota')).length, 1);
});

test('reapply is idempotent: same node, single chip, innerHTML untouched when nothing changed', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const first = h.chipOf(ui.wrap);
  first.innerHTML = first.innerHTML + '<!--hover-state-->';   // 若重建会抹掉这段标记
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  h.tick(); h.tick();
  const again = h.chipOf(ui.wrap);
  assert.equal(again, first);
  assert.match(again.innerHTML, /hover-state/);
  assert.equal(ui.wrap.children.filter(e => e.classList.contains('zu-quota')).length, 1);
});

test('click requests a manual refresh through the plugin request queue', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  let prevented = 0;
  chip.listeners.get('click')[0].call(chip, { preventDefault: () => { prevented++; }, stopPropagation: () => { prevented++; } });
  assert.equal(prevented, 2);
  assert.deepEqual(h.window.__zusagePluginRequests.filter(r => r.action === 'quota-refresh').length, 1);
  assert.equal(chip.classList.contains('zu-qbusy'), false, 'sending a request is not evidence of query start');
});

test('hover tooltip lists windows, built-in tools, highlights the current model and shows status/update time', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { status: 'rate_limited', error: 'HTTP 429' }) }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const tip = h.tipEl();
  assert.equal(tip.style.display, 'block');
  const html = tip.innerHTML;
  assert.match(html, /套餐额度 · GLM Coding Max · V1 · 有效期至 2027-02-28/);   // 订阅元数据拼进标题（有 plan 时替代 family+档位）
  assert.doesNotMatch(html, /BigModel Max/);
  assert.doesNotMatch(html, /套餐<\/b>/);   // 独立套餐行已去掉
  assert.match(html, /5小时窗口<\/b><span>已用 26%/);
  assert.match(html, /本周窗口<\/b><span>已用 12%/);
  assert.match(html, /内置工具<\/b><span>48 \/ 4000 次/);
  assert.match(html, /<span class="qt-cur">GLM-5\.3-Flash<\/span>, GLM-4\.6/);
  assert.match(html, /更新于 \d{4}-\d\d-\d\d \d\d:\d\d/);   // 统一 yyyy-MM-dd HH:mm
  assert.match(html, /重置 \d{4}-\d\d-\d\d \d\d:\d\d/);
  assert.match(html, /⚠ 接口限流/);
  assert.match(html, /账号级：同账号所有模型共用，不是单个模型独享/);   // 共享范围说明：只以否定句出现，不把池标成某模型独享
  assert.doesNotMatch(html, /模型额度|独享额度/);
  chip.listeners.get('mouseleave')[0].call(chip);
  assert.equal(tip.style.display, 'none');
});

test('v371: 超长无空格套餐名标题可断行（qt-h overflow-wrap:anywhere），不撑破 520px 浮层', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const longName = 'X'.repeat(200);   // 无空格长 token：normal 断行规则下不可折，须 anywhere
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, {
    plan: { version: 'V1', productName: longName, validStart: '2026-02-28', validEnd: '2027-02-28' } }) }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.ok(html.includes(longName), '长套餐名原样渲染（不预截断）');
  const at = html.indexOf('.zusage-quota-tip .qt-h{');
  assert.ok(at >= 0, 'qt-h 规则随内容');
  assert.ok(html.slice(at, html.indexOf('}', at)).includes('overflow-wrap:anywhere'), 'qt-h 断行防护');
});

test('tooltip survives scroll bursts: chip is fixed in the composer toolbar, streaming auto-scroll must not dismiss it (v106)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const tip = h.tipEl();
  assert.equal(tip.style.display, 'block');
  const scrollers = h.window.listeners.get('scroll') || [];
  assert.ok(scrollers.length >= 1, 'a scroll listener is registered on window');   // 夹具不记录 capture 标志；生产代码 window 级 scroll 仅此一处注册
  for (let i = 0; i < 5; i++) scrollers.forEach(fn => fn.call(h.window, { type: 'scroll' }));   // 思考中流式输出：聊天容器连续自动滚动
  assert.equal(tip.style.display, 'block', 'quota tooltip stays open across scroll bursts');
  chip.listeners.get('mouseleave')[0].call(chip);
  assert.equal(tip.style.display, 'none', 'mouseleave still dismisses it');
  /* 速率行浮层的宿主在消息流内，滚动即收的既有契约保持；只有额度 chip 被豁免
   * （浮层没开时回调不写隐藏样式——零覆写用例见 tests/overlay-dom-sync-writes.test.cjs） */
  assert.match(source, /function hideTipsOnScroll\(\) \{ if \(rateTipFor\) hideRateTip\(\); \}/);
});

test('tooltip is swept by the 500ms scan when its chip is detached (React rebuild sends no mouseleave), not left dangling (v106)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const tip = h.tipEl();
  assert.equal(tip.style.display, 'block');
  chip.remove();   // 模拟宿主重建：旧 chip 随旧 wrap 丢弃
  (h.window.listeners.get('scroll') || []).forEach(fn => fn.call(h.window, { type: 'scroll' }));
  assert.equal(tip.style.display, 'block', 'scroll alone still never dismisses the quota tooltip (exemption holds after detach)');
  h.tick();        // 下一个 500ms 扫描 tick（enhance 重建新 chip 后 tooltip 也不再指向旧宿主）
  assert.equal(tip.style.display, 'none', 'dangling tooltip swept once host chip is detached');
});

test('tooltip without usage details falls back to "all models in the plan" with the current model named', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { models: [] }) }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  assert.match(h.tipEl().innerHTML, /套餐内全部模型（当前 <span class="qt-cur">GLM-5\.3-Flash<\/span>）/);
});

test('turning the toggle off and disposing both remove the chip without orphans', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  assert.ok(h.chipOf(ui.wrap));
  const chip = h.chipOf(ui.wrap), tip = h.tipEl();
  chip.listeners.get('mouseenter')[0].call(chip);   // 悬停中关开关：chip 与 tooltip 一起收
  assert.equal(tip.style.display, 'block');
  h.window.__zusagePluginUpdate({ quotaEnabled: false });   // 主进程回推：config quota_enabled 已关
  h.tick();
  assert.equal(h.chipOf(ui.wrap), undefined, 'main-process truth off → chip removed at heavy tick');
  assert.equal(tip.style.display, 'none', 'tooltip dismissed with the chip');
  h.window.__zusagePluginUpdate({ quotaEnabled: true });
  h.tick();
  assert.ok(h.chipOf(ui.wrap), 'truth on again → chip back (lastQuota retained)');
  h.window.quotaTest.instances()[0].dispose();
  assert.ok(!h.chipOf(ui.wrap));
  assert.equal(ui.wrap.children.length, 1);
  assert.equal(ui.wrap.children[0], ui.btn);
});

test('settings checkbox is config-backed: change emits a "quota" plugin request and updates optimistically', () => {
  const h = harness({ quotaOn: false }), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  assert.ok(!h.chipOf(ui.wrap));
  const inst = h.window.quotaTest.instances()[0];
  const panel = panelViaGear(h);
  assert.ok(panel, 'settings panel mounted on body');
  const box = new Element('input');
  box.classList.add('zu-quota-enable'); box.checked = true; box.type = 'checkbox';
  panel.listeners.get('change')[0]({ target: box });
  const reqs = h.window.__zusagePluginRequests.filter(r => r.action === 'quota');
  assert.equal(reqs.length, 1);   // 跨 vm context 的对象不做 deepEqual（原型不同），按字段断言
  assert.equal(reqs[0].action, 'quota');
  assert.equal(reqs[0].enabled, true);
  assert.match(reqs[0].requestId, /^zusage-\d+-\d+$/);
  h.tick();
  assert.ok(h.chipOf(ui.wrap), 'optimistic update shows the chip before the main process confirms');
  void inst;
});

test('settings panel exposes the config-backed quota toggle (default on, v111) with the credential disclosure', () => {
  assert.match(source, /quotaEnabled: !\(window\.__zusagePluginState && window\.__zusagePluginState\.quotaEnabled === false\)/);   // 缺省开，仅显式 false 关
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'inject-main.cjs'), 'utf8');
  assert.match(mainSrc, /quota_enabled !== false/);   // 主进程真值同向（v111）：缺省开，显式 false 才关
  assert.doesNotMatch(source, /show: \{[^}]*quota/);   // 不是 localStorage 显示项：真值只在 config.json
  assert.match(source, /<input type="checkbox" class="zu-quota-enable">/);
  assert.match(source, /pluginRequest\("quota", requestedQuota, function \(result\)/);
  assert.match(source, /pluginRequest\("quota", requestedQuota, function \(result\)[\s\S]*?state\.quotaEnabled = previousQuota/);
  assert.match(source, /凭据仅在内存使用、不落盘、不进日志与诊断：内置套餐发往 bigmodel\.cn \/ api\.z\.ai 官方域/);   // 阶段 3 分域披露
  assert.match(source, /zu-src-list/);   // ⚙ 源列表容器
  assert.match(source, /pluginRequest\("quota-src-key", \{ id: field\.dataset\.src, field: field\.dataset\.field, value: field\.value \}, function \(result\)/);
  assert.match(source, /\.zu-quota\{display:inline-flex;align-items:center;gap:5px;height:1\.75rem/);
  assert.match(source, /\.zu-quota\{display:inline-flex;align-items:center;gap:5px;height:1\.75rem;padding:0 3px;border-radius:\.5rem;cursor:pointer;user-select:none;flex:0 0 auto;/);   // 布局盒（v209 左右 3px，用户规格 2026-11-02）
  assert.match(source, /"\[data-testid=chat-model-select-trigger\]\{padding-left:4px!important\}"/);   // v209 模型触发按钮左内边距减半（文本态）
  assert.match(source, /"\[data-composer-model-icon=true\] \[data-testid=chat-model-select-trigger\]\{padding-left:3px!important\}"/);   // 图标态 6px→3px
  assert.doesNotMatch(source.slice(source.indexOf('".zu-tsb{'), source.indexOf('".zu-tsb{') + 200), /padding:0 3px/);   // .zu-tsb 不随动（仍 6px）
  assert.match(source.slice(source.indexOf('\".zu-quota{'), source.indexOf('\".zu-quota{') + 600), /font-size:calc\(var\(--text-ui-base,var\(--ui-font-size,14px\)\) - 1px\);font-weight:700;font-variant-numeric:tabular-nums\}/);
  assert.match(source, /\.zu-qsep\{color:var\(--color-foreground-subtle/);
  assert.match(source, /\.zu-qseg\{white-space:nowrap\}/);   // 基色废止：色全由档位类提供
  // 三档视觉映射五档阈值（2026-10-28 用户规格）：calm+norm(<50) 绿 / mid+high(50–89) 黄 / crit(≥90) 红
  assert.match(source, /\.zu-qseg\.zu-qb-calm,\.zu-qseg\.zu-qb-norm\{color:#3ecf8e\}/);
  assert.match(source, /\.zu-qseg\.zu-qb-mid,\.zu-qseg\.zu-qb-high\{color:#f5b944\}/);
  assert.match(source, /\.zu-qseg\.zu-qb-crit\{color:#ff6b57\}/);
  assert.doesNotMatch(source, /s\.wkey/);   // zu-qweekly 按周期着色残留已清
  assert.doesNotMatch(source, /\.zu-qseg\.zu-qweekly\{color:/);   // v131 按窗口类型着色废止（仅按百分比）
  assert.match(source, /\.zu-qseg\.zu-qb-exc\{color:var\(--color-destructive,#ff2d55\);text-shadow:0 0 8px rgba\(255,45,85,\.5\);animation:zuexc/);   // ≥100 满档呼吸闪烁（用户规格）
  assert.match(source, /\.zu-quota\[data-zusage-light\] \.zu-qseg\.zu-qb-exc\{text-shadow:none\}/);
  assert.doesNotMatch(source, /\.zu-qseg \.zu-qlabel\{font-weight/);   // 标签随容器 700（偏细 → 用户规格 2026-10-28）
  assert.match(source, /\.zu-quota\[data-zusage-light\] \.zu-qseg\.zu-qb-calm,\.zu-quota\[data-zusage-light\] \.zu-qseg\.zu-qb-norm\{color:#0f9d6c\}/);
  assert.match(source, /\.zu-quota\[data-zusage-light\] \.zu-qseg\.zu-qb-mid,\.zu-quota\[data-zusage-light\] \.zu-qseg\.zu-qb-high\{color:#b6791a\}/);
  assert.match(source, /\.zu-quota\[data-zusage-light\] \.zu-qseg\.zu-qb-crit\{color:#d8482f\}/);
  assert.match(source, /data-zusage-armed\]\{color:#3ecf8e!important/);   // 上下文 calm 基色=三档绿（限按钮作用域）
  assert.match(source, /\[data-zusage-light\]\[data-zusage-armed\]\[data-zusage-band=calm\],\[data-zusage-light\]\[data-zusage-armed\]\[data-zusage-band=norm\]\{color:#0f9d6c!important\}/);   // 浅色档带 armed 补特异性
  assert.doesNotMatch(source, /\[data-zusage-armed\] \.zu-ctxpct\.ok\{color:#72c9a2\}/);   // v131 pct 与环一律继承按钮 currentColor
  assert.doesNotMatch(source, /zu-qring/);   // v96 起环形已删（分段样式）
  assert.match(source, /\.zusage-quota-tip,\.zu-quota,/);   // 代际清理选择器含 chip 与其 tooltip
});

test('balance-type quota renders a single amount segment (stage-3 adapter contract)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { balance: { amount: 100, currency: 'CNY' } }) }));
  const chip = h.chipOf(ui.wrap);
  assert.equal(chip.innerHTML, '<span class="zu-qseg zu-qb-calm">余额 ¥100.00</span>');
  assert.equal(chip.getAttribute('aria-label'), '余额 ¥100.00');
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { balance: { amount: 12.5, currency: 'USD' } }) }));
  assert.equal(h.chipOf(ui.wrap).innerHTML, '<span class="zu-qseg zu-qb-calm">余额 $12.50</span>');
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { balance: { amount: 3, currency: 'EUR' } }) }));
  assert.equal(h.chipOf(ui.wrap).innerHTML, '<span class="zu-qseg zu-qb-calm">余额 EUR 3.00</span>');
});

test('tooltip omits the subscription row when plan metadata is missing (endpoint failure degrade)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, { plan: null }) }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.doesNotMatch(html, /有效期至/);
  assert.doesNotMatch(html, /GLM Coding Max/);
  assert.match(html, /5小时窗口/);   // 额度行不受订阅缺失影响
  assert.match(html, /套餐额度 · BigModel Max/);   // plan 缺失回退 family+档位标题
});

test('session without any request history falls back to the account-level provider_fallback', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  // 新会话/刚切模型：本会话无完成请求（provider 空），快照顶层带账号级回退
  const out = { remote_evidence: false, today: {}, not_local: [],
    recent: [{ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0, last: {} }],
    provider_fallback: 'account:bigmodel-individual-coding-plan', quota: QUOTA_OK };
  h.window.__zusageUpdate(out);
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'fallback shows the chip before the first request lands');
  assert.match(chip.innerHTML, /5时<\/span> 26%/);
  // 回退指向自定义 provider（理论态）：不显示
  const out2 = Object.assign({}, out, { provider_fallback: 'new-provider-4' });
  h.window.__zusageUpdate(out2);
  assert.ok(!h.chipOf(ui.wrap));
  // 无回退字段（旧主进程）：维持隐藏
  h.window.__zusageUpdate(h.payload({ provider: '' }));
  assert.ok(!h.chipOf(ui.wrap));
  // 会话自己的最新请求是自定义 provider：优先于回退，隐藏
  h.window.__zusageUpdate(h.payload({ provider: 'new-provider-4', quota: QUOTA_OK }));
  assert.equal(h.chipOf(ui.wrap), undefined, 'session-level custom provider wins over fallback');
});

test('stats outage: a shell frame carrying quota still mounts the chip (quota re-push without a stats snapshot)', () => {
  // 统计链一帧未成功时主进程改用空壳帧补推额度。供应商取 pane 里的
  // 宿主模型标记，不依赖 recent[]。空壳只在主进程没有成功快照时出现，所以界面此前同样一帧统计都没有：
  // 条面零值不变，只多出额度。
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main', { live: true, provider: 'account:zai-individual-coding-plan', model: 'GLM-5.4' });
  h.inject(); h.boot(); h.tick();
  const shell = () => ({ recent: [], session: {}, last_turn: {}, today: {}, remote_evidence: false });
  const entry = Object.assign({}, QUOTA_OK, { status: 'ok', tier: 'experimental' });
  const zai = { active: 'zai', byProvider: {}, sources: { zai: entry } };
  assert.ok(h.window.quotaTest.state().data === null, 'no frame yet');
  h.window.__zusageUpdate(shell());
  assert.ok(!h.chipOf(ui.wrap), 'shell without quota keeps the chip hidden (old gate unchanged)');
  h.window.__zusageUpdate(Object.assign(shell(), { quota: zai }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'shell + quota mounts the chip from the pane marker provider');
  assert.match(chip.innerHTML, /5时<\/span> 26%/);
  // 额度刷新（主进程再推一帧空壳 + quota）：chip 原地跟随，不丢
  h.window.__zusageUpdate(Object.assign(shell(), { quota: { active: 'zai', byProvider: {}, sources: { zai: Object.assign({}, entry, { windows: { fiveHour: { percent: 73, resetsAt: null, details: [] }, weekly: null } }) } } }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /5时<\/span> 73%/);
  // 统计失败通告帧同样带额度：失败徽标由渲染端另一处负责，这里只验 chip 不被摘掉
  h.window.__zusageUpdate(Object.assign(shell(), { stats_error: { message: 'boom', at: NOW }, quota: zai }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /5时<\/span> 26%/, 'the failure notice carries quota: the chip stays');
  assert.equal(h.window.quotaTest.state().data.stats_error.message, 'boom');
  // 统计恢复：成功帧整体覆盖，chip 仍在，共享数据换成这一帧
  h.window.__zusageUpdate(h.payload({ provider: 'account:zai-individual-coding-plan', quota: zai }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /5时<\/span> 26%/);
  assert.equal(h.window.quotaTest.state().data.recent.length, 1, 'the recovered stats frame replaces the shell as shared data');
  assert.equal(h.window.quotaTest.state().data.stats_error, undefined, 'the recovered frame carries no failure notice');
});

test('stage-3 protocol {active, sources}: chip reads the active source entry; flat fallback kept', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const entry = Object.assign({}, QUOTA_OK, { status: 'ok' });
  h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [],
    quota: { active: 'bigmodel', sources: { bigmodel: entry, deepseek: { status: 'ok', fetchedAt: NOW, stale: false, error: '', balance: { amount: 110, currency: 'CNY' } } } },
    recent: [{ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0,
      last: { provider_id: 'account:bigmodel-individual-coding-plan', model: 'GLM-5.3-Flash' } }] });
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'new-shape payload mounts chip from sources[active]');
  assert.match(chip.innerHTML, /5时<\/span> 26%/);
  // 平铺旧形状仍兼容
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /5时<\/span> 26%/);
});

test('tooltip shows monthly window, balance parts split and other-source summaries', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'bigmodel', label: 'BigModel', enabled: true },
    { id: 'deepseek', label: 'DeepSeek', enabled: true },
    { id: 'scnet', label: 'SCNet', enabled: true },
  ] });
  h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [],
    quota: {
      active: 'bigmodel',
      sources: {
        bigmodel: Object.assign({}, QUOTA_OK, { windows: { fiveHour: { percent: 26, resetsAt: null }, weekly: { percent: 12, resetsAt: null }, monthly: { percent: 5, resetsAt: NOW + 86400e3 } }, balance: { amount: 110, currency: 'CNY', parts: [{ label: '赠送', amount: 10 }, { label: '充值', amount: 100 }] } }),
        deepseek: { status: 'ok', fetchedAt: NOW, stale: false, error: '', balance: { amount: 110, currency: 'CNY' } },
        scnet: { status: 'ok', fetchedAt: NOW, stale: false, error: '', windows: { monthly: { percent: 44, resetsAt: null } } },
      },
    },
    recent: [{ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0,
      last: { provider_id: 'account:bigmodel-individual-coding-plan', model: 'GLM-5.3-Flash' } }] });
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.match(html, /月度窗口<\/b><span>已用 5%/);
  assert.match(html, /余额<\/b><span>¥110\.00（赠送 10 \/ 充值 100）/);
  assert.match(html, /其他源<\/b><span>DeepSeek ¥110\.00 · SCNet 44%/);
});

test('issue #399: qianwen row renders the device-code sign-in button and starts the flow on click', () => {
  /* 渲染契约：仅 qianwen 行有 .zu-src-signin；点击经面板 click 委托发 quota-qianwen-signin，
   * 反馈先显示等待授权，start 成功经 openExternal 桥打开授权页。轮询链在 quota-client 测试覆盖。 */
  assert.match(source, /sv\.id === "qianwen" \? '<button type="button" class="zu-src-signin"/);
  assert.match(source, /pluginRequest\("quota-qianwen-signin", \{\}, function \(res\)/);
  assert.match(source, /pluginRequest\("quota-qianwen-signin-state", \{\}, function \(res\)/);
  assert.match(source, /zu \. openExternal|zu && typeof zu\.openExternal/);
  assert.match(source, /unknown action\|restart required/, "旧主进程降级提示");
  assert.match(source, /\.zu-src-signin\{background:none;border:0;color:var\(--color-brand/);

  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'qianwen', label: '千问 Token Plan', kind: 'plan', enabled: true, unverified: true, credentialFields: ['token'], keyConfigured: false, status: 'not_configured', keyUrl: 'https://platform.qianwenai.com' },
  ] });
  const panel = panelViaGear(h);
  const btn = new Element('button');
  btn.classList.add('zu-src-signin'); btn.dataset.src = 'qianwen';
  btn.isConnected = true;
  btn.closest = (sel) => (sel === '.zu-src-signin' ? btn : null);
  panel.listeners.get('click')[0]({ target: btn });
  const reqs = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin');
  assert.equal(reqs.length, 1);
  assert.match(reqs[0].requestId, /^zusage-\d+-\d+$/);
  void ui;
});

test('settings source list renders rows and emits quota-src / quota-src-key / quota-src-refresh requests', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'minimax', label: 'MiniMax', kind: 'plan', enabled: true, unverified: true, credentialFields: ['apiKey'], keyConfigured: true, status: 'ok' },
    { id: 'mimo', label: '小米 MiMo', kind: 'plan', enabled: false, unverified: true, credentialFields: ['cookie'], keyConfigured: false, status: 'not_configured' },
  ] });
  const panel = panelViaGear(h);
  const list = panel.queries.get('.zu-src-list') || new Element();
  // 面板构建走 buildPanel 字符串；syncQuotaSources 直接写 .zu-src-list innerHTML——用面板查询接缝拿不到
  // 实例闭包里的真实 DOM，改从源码契约断言 + change/click 委托行为：
  const enable = new Element('input');
  enable.classList.add('zu-src-enable'); enable.dataset.src = 'mimo'; enable.checked = true; enable.type = 'checkbox';
  panel.listeners.get('change')[0]({ target: enable });
  const field = new Element('input');
  field.classList.add('zu-src-field'); field.dataset.src = 'mimo'; field.dataset.field = 'cookie'; field.value = 'userId=1; serviceToken=abc';
  panel.listeners.get('change')[0]({ target: field });
  const btn = new Element('button');
  btn.classList.add('zu-src-refresh'); btn.dataset.src = 'minimax';
  btn.closest = (sel) => (sel === '.zu-src-refresh' ? btn : null);   // 桩类自带 closest 恒 null，必须挂在 target 上
  panel.listeners.get('click')[0]({ target: btn });
  const reqs = h.window.__zusagePluginRequests;
  assert.equal(reqs.filter(r => r.action === 'quota-src').length, 1);
  assert.equal(reqs.filter(r => r.action === 'quota-src')[0].id, 'mimo');
  assert.equal(reqs.filter(r => r.action === 'quota-src')[0].enabled, true);
  const keyReq = reqs.filter(r => r.action === 'quota-src-key')[0];
  assert.equal(keyReq.id, 'mimo'); assert.equal(keyReq.field, 'cookie'); assert.equal(keyReq.value, 'userId=1; serviceToken=abc');
  assert.match(keyReq.requestId, /^zusage-\d+-\d+$/);
  const refreshReq = reqs.filter(r => r.action === 'quota-src-refresh')[0];
  assert.equal(refreshReq.id, 'minimax');

  void list; void ui;
});

test('issue #399: source-row feedback text is HTML-escaped on row rebuild (server-controlled account)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'qianwen', label: '千问 Token Plan', kind: 'plan', enabled: true, unverified: true, credentialFields: ['token'], keyConfigured: false, status: 'not_configured' },
  ] });
  const panel = panelViaGear(h);
  h.window.zcode = { openExternal() { } };   // 授权页打开桥桩：沙箱无 window.open，缺桩会令 start 回调抛错（FATAL 吞掉）
  const btn = new Element('button');
  btn.classList.add('zu-src-signin'); btn.dataset.src = 'qianwen';
  btn.isConnected = true;
  btn.closest = (sel) => (sel === '.zu-src-signin' ? btn : null);
  panel.listeners.get('click')[0]({ target: btn });
  const startReq = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin')[0];
  assert.ok(startReq, '起流请求已发');
  h.window.__zusagePluginResult({ id: startReq.requestId, ok: true, url: 'https://account.qianwenai.com/sso/OIDCAuth?x=1' });
  h.pumpTimers(2000);   // 状态轮询定时器到点
  const stateReq = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin-state')[0];
  assert.ok(stateReq, '轮询请求已发');
  /* account 是服务端可控串：即时反馈走 textContent 安全，行重建走 innerHTML 必须转义 */
  h.window.__zusagePluginResult({ id: stateReq.requestId, ok: true, state: 'done', account: '"><img src=x onerror=alert(1)>' });
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'qianwen', label: '千问 Token Plan', kind: 'plan', enabled: true, unverified: true, credentialFields: ['token'], keyConfigured: true, status: 'ok' },
  ] });   // 签名变化强制 syncQuotaSources 重建 innerHTML（等值推送会被短路，不重建）
  const box = panel.queries.get('.zu-src-list');
  const html = box.innerHTML || '';
  assert.ok(!html.includes('<img src=x'), '重建后的行不得包含未转义的服务端串');
  assert.ok(html.includes('&quot;&gt;&lt;img'), '反馈文本经 aEsc 转义后进 innerHTML');
  void ui;
});

test('issue #399: sign-in polling survives source-row rebuilds; a stale start reply is dropped (generation guard)', () => {
  // 复盘 MINOR：轮询曾绑定点击时的按钮节点。源列表按签名整表重建（点击写入的反馈就会翻转
  // 签名），旧节点一断连轮询即静默停摆、起流回执也不再开授权页，反馈卡在「等待浏览器授权…」
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'qianwen', label: '千问 Token Plan', kind: 'plan', enabled: true, unverified: true, credentialFields: ['token'], keyConfigured: false, status: 'not_configured' },
  ] });
  const panel = panelViaGear(h);
  const opened = [];
  h.window.zcode = { openExternal: (url) => opened.push(url) };
  const click = () => {
    const btn = new Element('button');
    btn.classList.add('zu-src-signin'); btn.dataset.src = 'qianwen';
    btn.isConnected = true;
    btn.closest = (sel) => (sel === '.zu-src-signin' ? btn : null);
    panel.listeners.get('click')[0]({ target: btn });
    btn.isConnected = false;   // 真实 DOM 语义：点击后源列表因反馈签名变化而重建，旧按钮断连
  };
  const starts = () => h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin');
  const states = () => h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin-state');
  click();
  assert.equal(starts().length, 1);
  h.window.__zusagePluginResult({ id: starts()[0].requestId, ok: true, url: 'https://account.qianwenai.com/sso/OIDCAuth?x=1' });
  assert.deepEqual([...opened], ['https://account.qianwenai.com/sso/OIDCAuth?x=1'], '按钮已断连仍打开授权页');
  for (let i = 0; i < 3; i++) {   // 连续三拍 pending：每拍都续，不再因节点断连而停
    h.pumpTimers(2000);
    const cur = states();
    assert.equal(cur.length, i + 1, '第 ' + (i + 1) + ' 拍轮询照常发出');
    h.window.__zusagePluginResult({ id: cur[cur.length - 1].requestId, ok: true, state: 'pending' });
  }
  // 第二次点击让旧流作废：旧流的迟到回执不得再开页、不得续拍
  click();
  assert.equal(starts().length, 2);
  h.window.__zusagePluginResult({ id: starts()[0].requestId, ok: true, url: 'https://account.qianwenai.com/sso/stale' });
  assert.equal(opened.length, 1, '旧代起流回执被丢弃');
  const before = states().length;
  h.pumpTimers(2000);
  assert.equal(states().length, before, '旧代不再续拍');
  h.window.__zusagePluginResult({ id: starts()[1].requestId, ok: true, url: 'https://account.qianwenai.com/sso/fresh' });
  assert.equal(opened[1], 'https://account.qianwenai.com/sso/fresh', '新流照常开页');
  h.pumpTimers(2000);
  h.window.__zusagePluginResult({ id: states()[states().length - 1].requestId, ok: true, state: 'done', account: 'a@example.com' });
  const n = states().length;
  h.pumpTimers(6000);
  assert.equal(states().length, n, 'done 后停止轮询');
  void ui;
});

test('issue #399: a late state reply from the previous generation does not add a second polling loop after a re-click', () => {
  // 复盘第 2 轮：代际守卫的另一半。旧代的 state 请求在途时再点一次，且新流的起流回执先到
  // （waiting 已重新置真）——此时旧代的 pending 回包只靠 waiting 挡不住，必须靠代际号作废，
  // 否则会多出一条轮询循环（两条循环各自续拍）。
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'qianwen', label: '千问 Token Plan', kind: 'plan', enabled: true, unverified: true, credentialFields: ['token'], keyConfigured: false, status: 'not_configured' },
  ] });
  const panel = panelViaGear(h);
  const opened = [];
  h.window.zcode = { openExternal: (url) => opened.push(url) };
  const click = () => {
    const btn = new Element('button');
    btn.classList.add('zu-src-signin'); btn.dataset.src = 'qianwen';
    btn.isConnected = true;
    btn.closest = (sel) => (sel === '.zu-src-signin' ? btn : null);
    panel.listeners.get('click')[0]({ target: btn });
    btn.isConnected = false;
  };
  const starts = () => h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin');
  const states = () => h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin-state');
  click();
  h.window.__zusagePluginResult({ id: starts()[0].requestId, ok: true, url: 'https://account.qianwenai.com/sso/OIDCAuth?x=1' });
  h.pumpTimers(2000);
  assert.equal(states().length, 1, '旧代第一拍已发、尚未回包');
  click();                                                // 旧代 state 请求还在途
  assert.equal(starts().length, 2);
  h.window.__zusagePluginResult({ id: starts()[1].requestId, ok: true, url: 'https://account.qianwenai.com/sso/fresh' });
  h.window.__zusagePluginResult({ id: states()[0].requestId, ok: true, state: 'pending' });   // 旧代迟到回包
  h.pumpTimers(2000);
  assert.equal(states().length, 2, '新流续一拍；旧代的迟到 pending 回包不得再开一条循环');
  const n = states().length;
  h.pumpTimers(2000);
  assert.equal(states().length, n, '未应答的在途拍不叠发');
  void ui;
});

test('issue #399: an idle poll reply (flow cancelled by the quota switch or a main-process restart) settles as "Sign-in cancelled"', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'qianwen', label: '千问 Token Plan', kind: 'plan', enabled: true, unverified: true, credentialFields: ['token'], keyConfigured: false, status: 'not_configured' },
  ] });
  const panel = panelViaGear(h);
  const opened = [];
  h.window.zcode = { openExternal: (url) => opened.push(url) };
  const click = () => {
    const btn = new Element('button');
    btn.classList.add('zu-src-signin'); btn.dataset.src = 'qianwen';
    btn.isConnected = true;
    btn.closest = (sel) => (sel === '.zu-src-signin' ? btn : null);
    panel.listeners.get('click')[0]({ target: btn });
    btn.isConnected = false;
  };
  const starts = () => h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin');
  const states = () => h.window.__zusagePluginRequests.filter(r => r.action === 'quota-qianwen-signin-state');
  click();
  h.window.__zusagePluginResult({ id: starts()[0].requestId, ok: true, url: 'https://account.qianwenai.com/sso/OIDCAuth?x=1' });
  h.pumpTimers(2000);
  h.window.__zusagePluginResult({ id: states()[0].requestId, ok: true, state: 'idle' });
  const n = states().length;
  h.pumpTimers(6000);
  assert.equal(states().length, n, 'idle 是终态：停止轮询');
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'qianwen', label: '千问 Token Plan', kind: 'plan', enabled: true, unverified: true, credentialFields: ['token'], keyConfigured: true, status: 'ok' },
  ] });   // 签名变化强制重建源列表（等值推送会被短路）
  const html = panel.queries.get('.zu-src-list').innerHTML || '';
  assert.match(html, /登录已取消|Sign-in cancelled/, '行上给出中性终态，不再停在「等待浏览器授权…」');
  assert.match(html, /<span class="zu-src-feedback" role="status"[^>]*>(?:登录已取消|Sign-in cancelled)/,
    '取消不是失败：反馈不带 zu-feedback-error（不报红）');
  assert.doesNotMatch(html, /等待浏览器授权|Waiting for approval/);
  void ui;
});

test('issue #399: sign-in reply URL outside *.qianwenai.com is rejected by the main-process flow', async () => {
  const Q = require(path.join(__dirname, '..', 'quota-client.cjs'));
  for (const u of ['https://evil.com/sso', 'https://qianwenai.com.evil.com/sso', 'javascript://x']) {
    const calls = [];
    const client = Q.createQuotaClient({
      env: {}, now: () => 1700000000000,
      credsPath: '/virtual/credentials.json', secretsPath: '/virtual/quota-secrets.json',
      readFile: () => { throw new Error('ENOENT'); },
      customCfgPath: '/virtual/provider_config.json',
      fetchImpl: (url) => { const d = { promise: null, resolve: null }; d.promise = new Promise((a) => { d.resolve = a; }); calls.push({ url: String(url), d }); return d.promise; },
      saveSecrets: () => { },
    });
    const started = client.qianwenSignInStart();
    await new Promise((r) => setTimeout(r, 20));
    calls[0].d.resolve({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ Data: { Token: 'devtok', ExpiresIn: 300, VerificationUrl: u, Interval: 0.001 }, Success: true }) });
    const r = await started;
    assert.equal(r.ok, false, u + ' 不得交 openExternal');
    assert.equal(client.qianwenSignInState().state, 'failed');
    client.dispose();
  }
});

test('issue #68: apiKey-mode BigModel/Z.ai provider shows its composite source with the built-in family title', () => {
  for (const [provider, source, title] of [['bigmodel-api-2', 'bigmodel:bigmodel-api-2', 'BigModel'], ['zai-api', 'zai:zai-api', 'Z.ai']]) {
    const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
    h.inject(); h.boot(); h.tick();
    const entry = Object.assign({}, QUOTA_OK, { plan: null, level: '' });
    h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [],
      quota: { active: source, byProvider: { [provider]: source }, sources: { [source]: entry } },
      recent: [{ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0,
        last: { provider_id: provider, model: 'GLM-5.3' } }] });
    const chip = h.chipOf(ui.wrap);
    assert.ok(chip, provider + ' 应显示额度 chip');
    assert.match(chip.innerHTML, /5时<\/span> 26%/);
    chip.listeners.get('mouseenter')[0].call(chip);
    assert.match(h.tipEl().innerHTML, new RegExp('套餐额度 · ' + title.replace('.', '\\.')));
    assert.doesNotMatch(h.tipEl().innerHTML, /自定义供应商/);
  }
});

test('custom-provider session shows ITS source via byProvider mapping (multi-window, no cross-leak)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  // 本 pane 会话在自定义 provider（MiniMax 官方域）；另一源的内置数据不得串显
  h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [],
    quota: {
      active: 'bigmodel', byProvider: { 'new-provider-mm': 'minimax' },
      sources: {
        bigmodel: Object.assign({}, QUOTA_OK),
        minimax: { status: 'ok', fetchedAt: NOW, stale: false, error: '', windows: { fiveHour: { percent: 42, resetsAt: null }, weekly: null } },
      },
    },
    recent: [{ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0,
      last: { provider_id: 'new-provider-mm', model: 'MiniMax-M3' } }] });
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, '自定义会话按 byProvider 映射显示自己的源');
  assert.match(chip.innerHTML, /5时<\/span> 42%/, '是 MiniMax 的 42%，不是 bigmodel 的 26%');
  assert.doesNotMatch(chip.innerHTML, /26%/);
  // 未映射的自定义 provider（主进程没记录）：fail-closed 隐藏
  h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [],
    quota: { active: 'bigmodel', byProvider: {}, sources: { bigmodel: Object.assign({}, QUOTA_OK) } },
    recent: [{ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0,
      last: { provider_id: 'new-provider-unknown', model: 'x' } }] });
  assert.equal(h.chipOf(ui.wrap), undefined, '未映射自定义 provider 不显示（不能证明数据归属）');
});

test('v888 magpie multi-upstream: a pane picks its source by (provider, model); a split provider never falls back to another pane’s card', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const row = (model) => ({ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0,
    last: { provider_id: 'magpie', model } });
  const src = (pct) => ({ status: 'ok', fetchedAt: NOW, stale: false, error: '', windows: { fiveHour: { percent: pct, resetsAt: null }, weekly: null } });
  const sources = { 'magpie:magpie': src(42), 'magpie:magpie@k2': src(77) };
  const byProvider = { magpie: 'magpie:magpie' };
  const byModel = { 'magpie\x1fr4coder/a': 'magpie:magpie', 'magpie\x1fcodexapis/b': 'magpie:magpie@k2' };
  const push = (q, model) => h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [], quota: q, recent: [row(model)] });
  const text = () => { const c = h.chipOf(ui.wrap); return c ? c.innerHTML : ''; };
  const split = { active: 'magpie:magpie', byProvider, byProviderModel: byModel, modelSplitProviders: ['magpie'], sources };   // 主进程：这个供应商已按模型分源
  const legacy = { active: 'magpie:magpie', byProvider, sources };                                                     // 旧主进程：只有供应商级映射
  const mapped = { active: 'magpie:magpie', byProvider, byProviderModel: byModel, sources };                           // 有映射但没分源（适配器不认模型时映射都指主源）
  const P77 = /5时<\/span> 77%/, P42 = /5时<\/span> 42%/;
  /* 每一步之前先把画面拨到与期望不同的值（77% 或不出 chip），这样只弄坏其中一个分支的变异也会红 */
  push(split, 'codexapis/b');
  assert.match(text(), P77, '已分源：本 pane 的模型在映射里，取附属源的卡');
  push(split, 'other/z');
  assert.equal(text(), '', '已分源：本 pane 的模型不在映射里（没上报 / 超出上限）就不出 chip，不回退到主源');
  push(legacy, 'codexapis/b');
  assert.match(text(), P42, '旧主进程（没有 byProviderModel）：按供应商级映射，升版前的行为');
  push(split, 'codexapis/b');
  assert.match(text(), P77, '回到映射命中的状态');
  push(mapped, 'r4coder/a');
  assert.match(text(), P42, '映射命中主源');
  push(split, 'codexapis/b');
  assert.match(text(), P77, '回到映射命中的状态');
  push(mapped, 'other/z');
  assert.match(text(), P42, '没分源的供应商：映射查不到时照旧走供应商级映射');
  push(split, 'codexapis/b');
  assert.match(text(), P77, '回到映射命中的状态');
  push(split, 'r4coder/a');
  assert.match(text(), P42, '已分源：主模型归主源');
});


function selectionQuota() {
  return { active: 'bigmodel', byProvider: { 'new-provider-ds': 'deepseek:new-provider-ds' },
    sources: { bigmodel: QUOTA_OK, 'deepseek:new-provider-ds': {
      status: 'ok', label: 'DeepSeek', fetchedAt: NOW, stale: false, balance: { amount: 110, currency: 'CNY' },
    } } };
}

test('live composer model switch changes chip before any new database request completes', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main', {
    live: true, provider: 'account:bigmodel-individual-coding-plan', model: 'GLM-5.3',
  });
  h.inject(); h.boot(); h.tick();
  const data = h.payload({ quota: selectionQuota() });
  h.window.__zusageUpdate(data);
  assert.match(h.chipOf(ui.wrap).innerHTML, /5时<\/span> 26%/);
  ui.marker.setAttribute('data-provider', 'new-provider-ds');
  ui.marker.setAttribute('data-model', 'deepseek-flash');
  h.mutate(ui.pane);
  assert.equal(h.chipOf(ui.wrap).innerHTML, '<span class="zu-qseg zu-qb-calm">余额 ¥110.00</span>');
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  assert.match(h.tipEl().innerHTML, /账户余额 · DeepSeek/);
  assert.doesNotMatch(h.tipEl().innerHTML, /套餐额度 · BigModel/);
  assert.doesNotMatch(h.tipEl().innerHTML, /其他源.*deepseek:new-provider-ds/, '本 pane 自己的源不进「其他源」');
  assert.match(h.tipEl().innerHTML, /其他源.*bigmodel/, '真正的其他源（BigModel）仍列出');
  chip.listeners.get('click')[0].call(chip, { preventDefault() {}, stopPropagation() {} });
  const refresh = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-refresh').at(-1);
  assert.equal(refresh.sourceId, 'deepseek:new-provider-ds', 'manual refresh targets this pane account only');
  assert.equal(data.recent[0].last.provider_id, 'account:bigmodel-individual-coding-plan', 'DB history has not changed');
  const reqs = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-providers');
  assert.equal(reqs.length, 1, 'rapid changes replace the pending full selection snapshot');
  assert.equal(reqs[0].panes['workspace-main'].providerId, 'new-provider-ds');
  assert.equal(reqs[0].panes['workspace-main'].sid, 'sid_main');
  ui.marker.setAttribute('data-provider', 'account:bigmodel-individual-coding-plan');
  ui.marker.setAttribute('data-model', 'GLM-5.3-Flash');
  h.mutate(ui.pane);
  assert.match(h.chipOf(ui.wrap).innerHTML, /5时<\/span> 26%/, 'switching back reuses the matching cached pool');
});

test('unmapped or empty live selection immediately removes old Coding Plan instead of using fallback', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main', {
    live: true, provider: 'account:bigmodel-individual-coding-plan', model: 'GLM-5.3',
  });
  h.inject(); h.boot(); h.tick();
  const data = h.payload({ quota: selectionQuota() });
  data.provider_fallback = 'account:bigmodel-individual-coding-plan';
  h.window.__zusageUpdate(data);
  ui.marker.setAttribute('data-provider', 'new-provider-unknown');
  h.mutate(ui.pane);
  assert.ok(!h.chipOf(ui.wrap));
  ui.marker.setAttribute('data-provider', '');
  ui.marker.setAttribute('data-model', '');
  h.mutate(ui.pane);
  h.window.__zusageUpdate(data);
  assert.equal(h.chipOf(ui.wrap), undefined, 'explicit empty does not resurrect a global account fallback');
});

test('two pane live selections stay independent and missing markers never read a sibling pane', () => {
  const h = harness();
  const a = h.buildComposer('workspace-main', 'sid_main', {
    live: true, provider: 'account:bigmodel-individual-coding-plan', model: 'GLM-5.3',
  });
  const b = h.buildComposer('split-b', 'sid_b', { live: true, provider: 'new-provider-ds', model: 'deepseek-flash' });
  h.inject(); h.boot(); h.tick();
  const data = h.payload({ quota: selectionQuota() });
  data.recent.push({ sid: 'sid_b', workspace_identity: '', context_window: 200000,
    last: { provider_id: 'account:bigmodel-individual-coding-plan', model: 'GLM-5.3' } });
  h.window.__zusageUpdate(data);
  assert.match(h.chipOf(a.wrap).innerHTML, /5时<\/span> 26%/);
  assert.match(h.chipOf(b.wrap).innerHTML, /余额 ¥110.00/);
  const last = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-providers').at(-1);
  assert.equal(last.panes['workspace-main'].providerId, 'account:bigmodel-individual-coding-plan');
  assert.equal(last.panes['split-b'].providerId, 'new-provider-ds');
  b.marker.remove();
  h.mutate(b.pane);
  assert.equal(h.chipOf(b.wrap), undefined, 'missing marker on B must not borrow A or stale B selection');
  assert.match(h.chipOf(a.wrap).innerHTML, /5时<\/span> 26%/);
});

test('session replacement and disposal invalidate live model selection observers', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main', {
    live: true, provider: 'new-provider-ds', model: 'deepseek-flash',
  });
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: selectionQuota() }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /余额 ¥110.00/);
  ui.pane.sid = 'sid_next';
  h.mutate(ui.pane);
  assert.equal(h.chipOf(ui.wrap), undefined, 'session root changed before coordinator rebinding');
  const obs = h.observers.find(o => o.target === ui.pane);
  assert.ok(obs.connected);
  h.window.__zusageDispose();
  assert.equal(obs.connected, false);
  ui.marker.setAttribute('data-provider', 'account:bigmodel-individual-coding-plan');
  h.mutate(ui.pane);
  assert.ok(!h.chipOf(ui.wrap));
});


test('older host pane that never supplied a model marker keeps the completed-request fallback', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main', { live: true });
  ui.marker.remove();
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /5时<\/span> 26%/);
  const snapshot = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-providers').at(-1);
  assert.equal(snapshot.panes['workspace-main'].providerId, 'account:bigmodel-individual-coding-plan');
});


test('older main-process custom entries without labels never use a BigModel tooltip title', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main', {
    live: true, provider: 'new-provider-ds', model: 'deepseek-flash',
  });
  h.inject(); h.boot(); h.tick();
  const quota = selectionQuota();
  delete quota.sources['deepseek:new-provider-ds'].label;
  h.window.__zusageUpdate(h.payload({ quota }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  assert.match(h.tipEl().innerHTML, /账户余额 · 自定义供应商/);
  assert.doesNotMatch(h.tipEl().innerHTML, /账户余额 · BigModel|套餐额度 · BigModel/);
});


test('legacy pane fallback recovers after the root SID changes ahead of coordinator rebinding', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main', { live: true });
  ui.marker.remove();
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: selectionQuota() }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /5时<\/span> 26%/);
  ui.pane.sid = 'sid_next';
  h.mutate(ui.pane);
  assert.equal(h.chipOf(ui.wrap), undefined, 'SID mismatch hides old session data during the transition');
  ui.editor.sid = 'sid_next';
  h.tick();
  const data = h.payload({ quota: selectionQuota() });
  data.recent.push({ sid: 'sid_next', workspace_identity: '', context_window: 200000,
    last: { provider_id: 'new-provider-ds', model: 'deepseek-flash' } });
  h.window.__zusageUpdate(data);
  h.tick(); h.tick();
  assert.match(h.chipOf(ui.wrap).innerHTML, /余额 ¥110.00/, 'new session recovers DB fallback without a live model marker');
  const request = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-providers').at(-1);
  assert.equal(request.panes['workspace-main'].providerId, 'new-provider-ds');
  assert.equal(request.panes['workspace-main'].sid, 'sid_next');
});


test('sub2api subscription chip and tooltip expose daily/weekly/monthly USD limits, not a wallet balance', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const quota = { active: 'custom:gw', byProvider: { gw: 'custom:gw' }, sources: {
    'custom:gw': { status: 'ok', label: 'sub2api', kind: 'plan', fetchedAt: NOW, stale: false,
      windows: { daily: { percent: 33.1, used: 33.0984, total: 100, remaining: 66.9016, currency: 'USD', resetsAt: null },
        weekly: { percent: 18.4, used: 45.91, total: 250, remaining: 204.09, currency: 'USD', resetsAt: null },
        monthly: { percent: 6.9, used: 69.39, total: 1000, remaining: 930.61, currency: 'USD', resetsAt: null } },
      subscription: { name: 'Fixture plan', expiresAt: '2027-04-25T13:06:06+08:00' } },
  } };
  h.window.__zusageUpdate(h.payload({ provider: 'gw', model: 'gpt-fixture', quota }));
  const chip = h.chipOf(ui.wrap);
  assert.match(chip.innerHTML, /今日<\/span> 33%.*7天<\/span> 18%.*月<\/span> 7%/);
  assert.doesNotMatch(chip.innerHTML, /余额/);
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.match(html, /套餐额度 · sub2api/);
  assert.match(html, /每日窗口.*\$33\.10 \/ \$100\.00.*剩余 \$66\.90/);
  assert.match(html, /本周窗口.*\$45\.91 \/ \$250\.00/);
  assert.match(html, /月度窗口.*\$69\.39 \/ \$1000\.00/);
  assert.match(html, /订阅截止/);
  assert.doesNotMatch(html, /额度明细/, '明细拼在窗口行内，不再有独立同名行');
  assert.match(html, /每日窗口<\/b><span>已用 33\.1% · \$33\.10 \/ \$100\.00 · 剩余 \$66\.90/);
  assert.doesNotMatch(html, /重置 /, 'expiry is not a reset timestamp');
});


test('sub2api key quota without windows is shown as quota, never as wallet balance', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ provider: 'gw', quota: { active: 'custom:gw', byProvider: { gw: 'custom:gw' }, sources: {
    'custom:gw': { status: 'ok', label: 'sub2api', fetchedAt: NOW, stale: false,
      quotaSummary: { limit: 10, used: 3, remaining: 7, currency: 'USD' } },
  } } }));
  const chip = h.chipOf(ui.wrap);
  assert.match(chip.innerHTML, /额度 \$7\.00/);
  assert.doesNotMatch(chip.innerHTML, /余额/);
  chip.listeners.get('mouseenter')[0].call(chip);
  assert.match(h.tipEl().innerHTML, /Key 总额度.*\$3\.00 \/ \$10\.00.*剩余 \$7\.00/);
});


test('plan period label distinguishes auto-renew charge date from fixed expiry', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, {
    plan: { version: 'V1', productName: 'GLM Coding Max', validStart: '2026-03-14', validEnd: '', renewAt: '2027-03-14' },
  }) }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  assert.match(h.tipEl().innerHTML, /下次续费 2027-03-14/);
  assert.doesNotMatch(h.tipEl().innerHTML, /有效期至/);
  // 周期无法确认（未来 valid 被拒后全空）：只显示套餐名，不猜日期
  h.window.__zusageUpdate(h.payload({ quota: Object.assign({}, QUOTA_OK, {
    plan: { version: 'V1', productName: 'GLM Coding Max', validStart: '', validEnd: '' },
  }) }));
  const chip2 = h.chipOf(ui.wrap);
  chip2.listeners.get('mouseenter')[0].call(chip2);
  assert.match(h.tipEl().innerHTML, /套餐额度 · GLM Coding Max · V1/);
  assert.doesNotMatch(h.tipEl().innerHTML, /有效期至|下次续费/);
});

test('issue #68 (mutation review): family title strictly follows provider id shape', () => {
  for (const [provider, source, title] of [['zai-api-3', 'zai:zai-api-3', 'Z\\.ai'], ['bigmodel-api', 'bigmodel:bigmodel-api', 'BigModel'],
    ['zai-api-x', 'custom:zai-api-x', '自定义供应商'], ['bigmodel-apix', 'custom:bigmodel-apix', '自定义供应商']]) {
    const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
    h.inject(); h.boot(); h.tick();
    const entry = Object.assign({}, QUOTA_OK, { plan: null, level: '' });
    h.window.__zusageUpdate({ remote_evidence: false, today: {}, not_local: [],
      quota: { active: source, byProvider: { [provider]: source }, sources: { [source]: entry } },
      recent: [{ sid: 'sid_main', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0,
        last: { provider_id: provider, model: 'GLM-5.3' } }] });
    const chip = h.chipOf(ui.wrap);
    assert.ok(chip, provider);
    chip.listeners.get('mouseenter')[0].call(chip);
    assert.match(h.tipEl().innerHTML, new RegExp((title === '自定义供应商' ? '' : '套餐额度 · ') + title), provider);
    if (title !== '自定义供应商') assert.doesNotMatch(h.tipEl().innerHTML, /自定义供应商/, provider);
  }
});
/* ---------- v102 预设模板：chips 渲染契约 + baseUrl 写入 + openExternal 桥 ---------- */
test("source rows carry preset chips, the console key link and highlight the active baseUrl", () => {
  assert.match(source, /class="zu-src-preset/);
  assert.match(source, /zu-src-preset[^>]*\.on/, "active preset gets the on class");
  assert.match(source, /zu-src-keyurl/);
  assert.match(source, /获取 Key/);
  assert.match(source, /data-base=/);
});

test("preset chip click writes secrets baseUrl via the whitelist channel; key link opens the bridge", () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  void ui;
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'minimax', label: 'MiniMax', kind: 'plan', enabled: true, credentialFields: ['apiKey'], keyConfigured: true, status: 'ok' },
  ] });
  const panel = panelViaGear(h);
  const preset = new Element('button');
  preset.classList.add('zu-src-preset'); preset.dataset.src = 'minimax'; preset.dataset.base = 'https://api.minimaxi.com';
  preset.closest = (sel) => (sel === '.zu-src-preset' ? preset : null);
  panel.listeners.get('click')[0]({ target: preset });
  const preq = h.window.__zusagePluginRequests.filter(r => r.action === 'quota-src-key').pop();
  assert.equal(preq.id, 'minimax');
  assert.equal(preq.field, 'baseUrl');
  assert.equal(preq.value, 'https://api.minimaxi.com');
  h.window.zcode = { openExternal: (u) => { h.window.__opened = u; } };
  const keyBtn = new Element('button');
  keyBtn.classList.add('zu-src-keyurl'); keyBtn.dataset.url = 'https://platform.minimaxi.com';
  keyBtn.getAttribute = (k) => (k === 'data-url' ? 'https://platform.minimaxi.com' : null);   // 桩的 dataset 按裸键查，覆写对齐真实 DOM
  keyBtn.closest = (sel) => (sel === '.zu-src-keyurl' ? keyBtn : null);
  panel.listeners.get('click')[0]({ target: keyBtn });
  assert.equal(h.window.__opened, 'https://platform.minimaxi.com');
});

test("refresh and key buttons expose native titles; switched-off sources disable refresh", () => {
  assert.ok(source.includes('跳过缓存，立即重新查询该源'), "refresh button title");
  assert.ok(source.includes('" title="\' + L("打开控制台获取 API Key"'), "key link title reuses the aria label");
  /* 开关关着的源禁用刷新按钮；熔断态例外（单源熔断规格 §3：开关关着但在用的行也要能点「立即重试」）。
   * 行为由 overlay-settings 的两条用例锁定，这里只锁表达式形状。 */
  assert.ok(/sv\.enabled \|\| circuitRetry\) && !sv\.busy \? "" : " disabled"/.test(source), "off sources render a disabled refresh (circuit-open rows excepted)");
  assert.ok(source.includes('.zu-src-refresh:disabled{opacity:.4;cursor:default}'), "disabled refresh styling");
  assert.ok(source.includes('disabled: L("已关闭", "off")'), "disabled status maps to a localized label");
});

test('zcode-start pool: chip shows a plan-pool segment; source routing prefers zcode-start over family', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const NOW2 = Date.now();
  h.window.__zusageUpdate(h.payload({
    provider: 'account:bigmodel-start-plan', model: 'GLM-5.3-Flash',
    quota: {
      status: 'ok', providerId: 'account:bigmodel-start-plan', fetchedAt: NOW2, stale: false, error: '', level: 'Start',
      windows: { plan: { percent: 9.3, resetsAt: NOW2 + 2 * 86400e3, expires: true } },
      models: ['GLM-5.3-Flash', 'GLM-5.3'],
      plan: { productName: 'ZCode 1024 Dev Day', validStart: '2026-10-23 20:09', validEnd: '2026-10-26 09:00' },
    },
  }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'chip mounted for start-plan provider');
  assert.equal(chip.innerHTML, '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">套餐</span> 9%</span>');
  assert.equal(chip.getAttribute('aria-label'), '套餐已用 套餐 9%');
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.match(html, /套餐额度 · ZCode 1024 Dev Day · 有效期至 2026-10-26 09:00/);
  assert.match(html, /套餐池<\/b><span>已用 9\.3% · 到期 \d{4}-\d\d-\d\d \d\d:\d\d/);   // one_time 池用「到期」不用「重置」
  assert.match(html, /<span class="qt-cur">GLM-5\.3-Flash<\/span>, GLM-5\.3/);
  assert.match(html, /账号级：同账号所有模型共用/);
  chip.listeners.get('mouseleave')[0].call(chip);
  assert.equal(h.tipEl().style.display, 'none');
});

test('zcode-start routing: start-plan pane never displays the coding-plan family source', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const NOW2 = Date.now();
  h.window.__zusageUpdate(h.payload({
    provider: 'account:bigmodel-start-plan', model: 'GLM-5.3-Flash',
    quota: {
      active: 'bigmodel', byProvider: { 'account:bigmodel-start-plan': 'zcode-start' },
      sources: {
        bigmodel: { status: 'ok', providerId: 'account:bigmodel-individual-coding-plan', fetchedAt: NOW2, stale: false, error: '', level: 'max',
          windows: { fiveHour: { percent: 3, resetsAt: NOW2 + 3600e3, details: [] }, weekly: null }, models: [],
          plan: { productName: 'GLM Coding Max', version: 'V1', validStart: '2026-02-28', validEnd: '2027-02-28' } },
        'zcode-start': { status: 'ok', providerId: 'account:bigmodel-start-plan', fetchedAt: NOW2, stale: false, error: '', level: 'Start',
          windows: { plan: { percent: 9.3, resetsAt: NOW2 + 2 * 86400e3, expires: true } }, models: ['GLM-5.3-Flash', 'GLM-5.3'],
          plan: { productName: 'ZCode 1024 Dev Day', validStart: '2026-10-23 20:09', validEnd: '2026-10-26 09:00' } },
      },
    },
  }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'chip mounted');
  assert.equal(chip.innerHTML, '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">套餐</span> 9%</span>', 'shows the zcode-start pool, not bigmodel 5h');
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.match(html, /ZCode 1024 Dev Day/);
  assert.doesNotMatch(html, /GLM Coding Max/);
  assert.match(html, /其他源<\/b><span>bigmodel 3%/);   // 其他启用源摘要列出 bigmodel 家族（窗口百分比）
});

/* ---------- 2026-10-24 夜间扫描回归：转义 / 签名幂等 / busy 类保留 ---------- */

test('remote currency strings are escaped in chip and tooltip (no injection sinks)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const evil = '<img src=x onerror=alert(1)>';
  h.window.__zusageUpdate(h.payload({
    quota: {
      status: 'ok', fetchedAt: Date.now(), stale: false, error: '', level: 'lite',
      balance: { amount: 12.34, currency: evil },
      models: ['GLM-5.3-Flash'],
    },
  }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'balance chip mounted');
  assert.ok(chip.innerHTML.indexOf('&lt;img src=x onerror=alert(1)&gt; 12.34') >= 0,
    'currency escaped in chip: ' + chip.innerHTML);
  assert.ok(chip.innerHTML.indexOf('<img') < 0, 'no raw tag in chip');
  assert.ok(chip.getAttribute('aria-label').indexOf('<img src=x') >= 0,
    'aria-label keeps plain text (no entities)');
  chip.listeners.get('mouseenter')[0].call(chip);
  const tip = h.tipEl().innerHTML;
  assert.ok(tip.indexOf('<img') < 0, 'no raw tag in tooltip');
  assert.ok(tip.indexOf('&lt;img src=x') >= 0, 'currency escaped in tooltip balance row');
});

test('sub2api window amounts and quotaSummary escape their currency; parts labels not double-escaped', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const NOW2 = Date.now();
  h.window.__zusageUpdate(h.payload({
    quota: {
      status: 'ok', fetchedAt: NOW2, stale: false, error: '', level: 'lite',
      windows: { daily: { percent: 40, used: 0.4, total: 1, remaining: 0.6, currency: '"inj"' } },
      quotaSummary: { used: 1, limit: 10, remaining: 9, currency: 'US&L' },
      balance: { amount: 5, currency: 'USD', parts: [{ label: 'A&B', amount: '3' }, { label: '<i>x</i>', amount: 2 }] },
      models: [],
    },
  }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const tip = h.tipEl().innerHTML;
  assert.ok(tip.indexOf('&quot;inj&quot;') >= 0, 'window currency escaped: ' + tip.slice(0, 400));
  assert.ok(tip.indexOf('US&amp;L') >= 0, 'summary currency escaped');
  assert.ok(tip.indexOf('A&amp;B') >= 0 && tip.indexOf('A&amp;amp;B') < 0,
    'parts label escaped exactly once (was double-escaped)');
  assert.ok(tip.indexOf('&lt;i&gt;x&lt;/i&gt;') >= 0, 'parts label tag escaped');
  assert.ok(tip.indexOf('<i>') < 0, 'no raw tag from parts');
});

test('quotaTip rebuilds only when content changes (selection/scroll survive periodic reconciles)', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const tip = h.tipEl();
  let sets = 0, cur = tip.innerHTML;
  Object.defineProperty(tip, 'innerHTML', {
    get: () => cur, set: v => { sets++; cur = v; }, configurable: true,
  });
  chip.listeners.get('mouseenter')[0].call(chip);   // 同数据再进：签名命中，不重写
  assert.equal(sets, 0, 'same data → no innerHTML rewrite');
  h.window.__zusageUpdate(h.payload({ quota: withPct(45) }));
  chip.listeners.get('mouseenter')[0].call(chip);   // 数据真变：重写一次
  assert.equal(sets, 1, 'changed data → single rewrite');
});

test('quota chip busy tracks query snapshots, not a fixed animation timer', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: { ...QUOTA_OK, busy: true } }));
  assert.ok(h.chipOf(ui.wrap).classList.contains('zu-qbusy'));
  h.window.__zusageUpdate(h.payload({ quota: { ...withPct(33), busy: true } }));
  assert.ok(h.chipOf(ui.wrap).classList.contains('zu-qbusy'));
  h.window.__zusageUpdate(h.payload({ quota: { ...withPct(33), busy: false } }));
  assert.equal(h.chipOf(ui.wrap).classList.contains('zu-qbusy'), false);
  assert.equal(h.chipOf(ui.wrap).getAttribute('aria-busy'), 'false');
});


test('quota configuration failure returns to the previous visible switch state', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const panel = panelViaGear(h);
  const toggle = new Element('input');
  toggle.classList.add('zu-quota-enable'); toggle.checked = false;
  panel.listeners.get('change')[0]({ target: toggle });
  h.tick();
  assert.ok(!h.chipOf(ui.wrap));
  const req = h.window.__zusagePluginRequests.findLast(r => r.action === 'quota');
  h.window.__zusagePluginResult({ id: req.requestId, ok: false, error: 'fixture write denied' });
  h.tick();
  assert.ok(h.chipOf(ui.wrap), 'failed save restores the previous quota setting');
  assert.match(panel.querySelector('.zu-settings-feedback-status').textContent, /保存失败/);
});

test('source save failure restores toggle and keeps credentials write-only', () => {
  const h = harness(); h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const panel = panelViaGear(h);
  const toggle = new Element('input');
  toggle.classList.add('zu-src-enable'); toggle.dataset.src = 'mimo'; toggle.checked = true;
  panel.listeners.get('change')[0]({ target: toggle });
  const req = h.window.__zusagePluginRequests.findLast(r => r.action === 'quota-src');
  h.window.__zusagePluginResult({ id: req.requestId, ok: false });
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, undefined, 'older main processes never leave controls disabled');
  const field = new Element('input'); field.type = 'password'; field.classList.add('zu-src-field');
  Object.assign(field.dataset, { src: 'mimo', field: 'cookie' }); field.value = 'fixture-secret';
  panel.listeners.get('change')[0]({ target: field });
  const keyReq = h.window.__zusagePluginRequests.findLast(r => r.action === 'quota-src-key');
  h.window.__zusagePluginResult({ id: keyReq.requestId, ok: true });
  assert.equal(field.value, '', 'successful writes clear the local password field');
});

test('refresh keyboard activation uses Enter once and Space on keyup without scrolling', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick(); h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap); let clicks = 0, prevented = 0;
  chip.click = () => { clicks++; };
  const event = key => ({ key, preventDefault() { prevented++; } });
  chip.listeners.get('keydown')[0].call(chip, event('Enter'));
  chip.listeners.get('keydown')[0].call(chip, event(' '));
  assert.equal(clicks, 1);
  chip.listeners.get('keyup')[0].call(chip, event(' '));
  assert.equal(clicks, 2); assert.equal(prevented, 3);
});


test('a late successful credential save does not erase newly edited input', () => {
  const h = harness(); h.buildComposer('workspace-main', 'sid_main'); h.inject(); h.boot(); h.tick();
  const panel = panelViaGear(h);
  const field = new Element('input'); field.type = 'password'; field.classList.add('zu-src-field');
  Object.assign(field.dataset, { src: 'mimo', field: 'cookie' }); field.value = 'first-fixture-key';
  panel.listeners.get('change')[0]({ target: field });
  const req = h.window.__zusagePluginRequests.findLast(r => r.action === 'quota-src-key');
  field.value = 'new-fixture-key'; panel.listeners.get('input')[0]({ target: field });
  h.window.__zusagePluginResult({ id: req.requestId, ok: true });
  assert.equal(field.value, 'new-fixture-key');
});

test('v251 remaining caliber: chip numbers show 100−used, band color still judged on used (incl. exc)', () => {
  const h = harness({ prefs: { 'zusage3.quotaRemain': '1' } }), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'chip mounted');
  assert.equal(chip.innerHTML,
    '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">5时</span> 74%</span><span class="zu-qsep">|</span><span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">7天</span> 88%</span>');
  assert.equal(chip.getAttribute('aria-label'), '套餐剩余 5时 74%，7天 88%');
  h.window.__zusageUpdate(h.payload({ quota: withPct(95) }));
  assert.equal(h.chipOf(ui.wrap).innerHTML,
    '<span class="zu-qseg zu-qb-crit"><span class="zu-qlabel">5时</span> 5%</span>',
    'used 95% → crit color stays on the remaining 5% segment');
  h.window.__zusageUpdate(h.payload({ quota: withPct(100) }));
  assert.equal(h.chipOf(ui.wrap).innerHTML,
    '<span class="zu-qseg zu-qb-exc"><span class="zu-qlabel">5时</span> 0%</span>',
    'used 100% → exc band, remaining clamps to 0%');
  h.window.__zusageUpdate(h.payload({ quota: withPct(120) }));
  assert.equal(h.chipOf(ui.wrap).innerHTML,
    '<span class="zu-qseg zu-qb-exc"><span class="zu-qlabel">5时</span> 0%</span>',
    'over-limit used 120% (dirty backend data) → remaining still clamps to 0%, never negative');
  h.window.__zusageUpdate(h.payload({ quota: withPct(-5) }));
  assert.equal(h.chipOf(ui.wrap).innerHTML,
    '<span class="zu-qseg zu-qb-calm"><span class="zu-qlabel">5时</span> 100%</span>',
    'negative used −5% (dirty backend data) → remaining clamps to 100%, never over');
});

test('v251 remaining caliber: tooltip window rows and key-quota row lead with remaining', () => {
  const h = harness({ prefs: { 'zusage3.quotaRemain': '1' } }), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const q = Object.assign({}, QUOTA_OK, { quotaSummary: { used: 12, limit: 100, remaining: 88, currency: 'USD' } });
  h.window.__zusageUpdate(h.payload({ quota: q }));
  const chip = h.chipOf(ui.wrap);
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.match(html, /5小时窗口<\/b><span>剩余 74%/);
  assert.match(html, /本周窗口<\/b><span>剩余 88%/);
  assert.match(html, /Key 总额度<\/b><span>剩余 \$88\.00 \/ \$100\.00 · 已用 \$12\.00/);
});

test('v251 remaining caliber: absolute-value window rows swap used/remaining order, totals unchanged', () => {
  const h = harness({ prefs: { 'zusage3.quotaRemain': '1' } }), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const quota = { active: 'custom:gw', byProvider: { gw: 'custom:gw' }, sources: {
    'custom:gw': { status: 'ok', label: 'sub2api', kind: 'plan', fetchedAt: NOW, stale: false,
      windows: { daily: { percent: 33.1, used: 33.0984, total: 100, remaining: 66.9016, currency: 'USD', resetsAt: null } } },
    'custom:other': { status: 'ok', label: 'other-relay', kind: 'plan', fetchedAt: NOW, stale: false,
      windows: { weekly: { percent: 20, resetsAt: null } } } } };
  h.window.__zusageUpdate(h.payload({ provider: 'gw', model: 'gpt-fixture', quota }));
  const chip = h.chipOf(ui.wrap);
  assert.match(chip.innerHTML, /今日<\/span> 67%/);
  chip.listeners.get('mouseenter')[0].call(chip);
  const html = h.tipEl().innerHTML;
  assert.match(html, /每日窗口<\/b><span>剩余 66\.9% · \$66\.90 \/ \$100\.00 · 已用 \$33\.10/);
  assert.match(html, /其他源<\/b><span>custom:other 80%/, 'non-active source summary follows the remaining caliber too (20% used → 80%)');
  assert.doesNotMatch(html, /已用 33\.1%/);
});

test('v251 quota remaining toggle: panel checkbox persists the pref and re-renders the chip both ways', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  assert.match(h.chipOf(ui.wrap).innerHTML, /26%/);
  assert.match(source, /<input type="checkbox" class="zu-quota-remain">/);
  const panel = panelViaGear(h);
  assert.ok(panel, 'settings panel mounted on body');
  const box = new Element('input');
  box.classList.add('zu-quota-remain'); box.checked = true;
  panel.listeners.get('change')[0]({ target: box });
  assert.equal(h.window.quotaTest.state().quotaRemain, 1, 'optimistic state update');
  assert.equal(h.lsStore.get('zusage3.quotaRemain'), '1', 'persisted to localStorage');
  const chipHtml = h.chipOf(ui.wrap).innerHTML;
  assert.match(chipHtml, /74%/, 'chip re-rendered in remaining caliber');
  assert.doesNotMatch(chipHtml, /\b26%/);
  box.checked = false;
  panel.listeners.get('change')[0]({ target: box });
  assert.equal(h.lsStore.get('zusage3.quotaRemain'), '0');
  assert.match(h.chipOf(ui.wrap).innerHTML, /\b26%/, 'toggling back restores the used caliber');
  /* 两处回填（buildPanel+syncPanel）目前无 DOM 行为断言通道（harness innerHTML 是字符串，
   * 面板 checkbox 不入 stub 查询树），以源码双落点计数锁存在性——删任一处回填此断言即红 */
  assert.equal((source.match(/qrBox\.checked = !!state\.quotaRemain/g) || []).length, 2,
    'both buildPanel and syncPanel restore the checkbox state');
});

test('harness: the heavy-tick skip-beat never sees wall-clock cost, so reconciliation cannot be swallowed', () => {
  /* 沙箱没有 performance 时 perfMs() 回落 Date.now()，heavy() 的 v349 跳拍降频就成了墙钟随机数：冷进程
   * 启动阶段那一拍偶发 ≥16ms → heavyLvl ≥ 1 → 之后 600ms 内的对账拍（含 api.attach 的立即对账，instSid
   * 只在那里赋值）全部早退 → 载荷按「身份未知」渲染，本文件首例的额度 chip 不挂载（全新进程抽样约
   * 1/2000，机器满载更频繁）。确定性复现：让每拍在时钟上耗时 200ms → 300/300 缺失；冻结为 0 → 0/300。 */
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  assert.equal(vm.runInContext('performance.now()', h.sandbox), 0, 'sandbox perf clock is frozen (overlay-lifecycle harness convention)');
  h.window.__zusageUpdate(h.payload({ quota: QUOTA_OK }));
  const chip = h.chipOf(ui.wrap);
  assert.ok(chip, 'chip mounted');
  chip.remove();     // 模拟宿主重建把 chip 挤走
  h.tick();          // 紧接着的下一拍对账必须真的执行，而不是被跳拍门按墙钟吞掉
  assert.ok(h.chipOf(ui.wrap), 'next heavy beat re-mounts the chip');
});
