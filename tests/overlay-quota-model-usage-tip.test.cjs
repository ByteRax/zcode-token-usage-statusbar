const test = require('node:test');
const assert = require('node:assert/strict');
process.env.TZ = 'Asia/Shanghai';   // 逐字节基线与时间文案按权威时区钉死（node --test 每文件独立进程）
const { harness } = require('./helpers/quota-chip-harness.cjs');

/* v756 套餐消费周期联动布局（协议冻结 v1 §5）：VM 全链路用例。
 * 帧＝payload.quota.sources.<id>.modelUsage 直接带周期 descriptor（生产链由 entryView 透出，形状同 §2.1）；
 * 回执＝经 window.__zusagePluginResult 按 requestId 派发合成快照（§4.1）。
 * 断言口径：结构标记走 innerHTML 串（构建期产物），数值/选中态走 __zuMuTest.cur().fields/attrs——
 * 夹具 Element 的 innerHTML 不解析成子树，原地补丁只能经视图模型校验（真浏览器用例补 DOM 级断言）。 */

const NOW = 1765413130000;   // 2025-12-11 08:32 CST（冻结时钟：文案确定性）

/* ---------- legacy 输出逐字节基线（v755 行为；chip 套件全绿证明 v756 未触碰 legacy 路径，此串即改动前输出） ---------- */
const LEGACY_BASELINE = "<style>.zusage-quota-tip .qt-h{font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));margin:0 0 7px;overflow-wrap:anywhere}.zusage-quota-tip .rt-row{display:flex;gap:12px;margin:4px 0;align-items:flex-start}.zusage-quota-tip .rt-row b{flex:0 0 86px;min-width:0;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:500}.zusage-quota-tip .rt-row span{min-width:0;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:anywhere}.zusage-quota-tip .qt-cur{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-weight:600}.zusage-quota-tip .qt-warn{color:#f5b944}.zusage-quota-tip .qt-note{margin-top:8px;padding-top:7px;border-top:1px solid var(--color-popover-border,var(--color-border,transparent));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));overflow-wrap:anywhere}</style><div class=\"qt-h\">套餐额度 · GLM Coding Max · V1 · 有效期至 2027-02-28</div><div class=\"rt-row\"><b>5小时窗口</b><span>已用 73% · $4.20 / $12.00 · 剩余 $7.80 · 重置 2025-12-11 11:32</span></div><div class=\"rt-row\"><b>本周窗口</b><span>已用 42% · 重置 2025-12-14 08:32</span></div><div class=\"rt-row\"><b>月度窗口</b><span>已用 10% · 重置 2025-12-31 08:32</span></div><div class=\"rt-row\"><b>内置工具</b><span>102 / 4000 次 · 重置 2025-12-28 08:32</span></div><div class=\"rt-row\"><b>覆盖范围</b><span><span class=\"qt-cur\">GLM-5.3-Flash</span></span></div><div class=\"qt-note\">更新于 2025-12-11 08:32<br>套餐池为账号级：同账号所有模型共用，不是单个模型独享。点击 chip 立即刷新。悬停即拉新（1 分钟一次）。</div>";

function period(id, extra) {
  return Object.assign({
    id, instanceId: id + ':100-200', kind: 'rollingWindow', quotaWindowKey: id === 'weekly' ? 'weekly' : id === 'subscription' ? null : 'fiveHour',
    link: id === 'subscription' ? null : 'confirmed',
    startAtMs: NOW - 2 * 3600e3, endAtMs: NOW + 3 * 3600e3, resetAtMs: NOW + 3 * 3600e3,
    exactness: 'confirmed', available: true, evidence: { method: 'fixture', authority: 'fixture', observedAtMs: NOW }
  }, extra || {});
}
function threePeriods() { return [period('fiveHour'), period('weekly'), period('subscription', { kind: 'subscription' })]; }
function muOf(periods, extra) {
  return Object.assign({ v: 1, asOfMs: NOW, generation: 'g1', statsAvailable: true, statsUnavailableReason: null, defaultId: 'fiveHour', periods }, extra || {});
}
const QUOTA_OK = {
  status: 'ok', providerId: 'account:bigmodel-individual-coding-plan', fetchedAt: NOW, stale: false, error: '', level: 'max',
  windows: { fiveHour: { percent: 73, resetsAt: NOW + 3 * 3600e3, used: 4.2, total: 12, remaining: 7.8, currency: 'USD', details: [] }, weekly: { percent: 42, resetsAt: NOW + 3 * 86400e3, details: [] }, monthly: { percent: 10, resetsAt: NOW + 20 * 86400e3, details: [] } },
  tools: { used: 102, total: 4000, resetsAt: NOW + 17 * 86400e3 }, models: ['GLM-5.3-Flash'],
  plan: { version: 'V1', productName: 'GLM Coding Max', validStart: '2026-02-28', validEnd: '2027-02-28' },
};
function quotaPayload(mu) {
  const src = Object.assign({}, QUOTA_OK, mu ? { modelUsage: mu } : {});
  return { active: 'bigmodel', byProvider: { 'account:bigmodel-individual-coding-plan': 'bigmodel' }, sources: { bigmodel: src } };
}
function metrics(m) {
  return Object.assign({
    requestCount: 128, totalTokens: 28600000, inputTokens: 27800000, outputTokens: 800000,
    cacheReadTokens: 24800000, cacheWriteTokens: 0, cacheHitRate: 0.892, avgOutputTps: 186.5, ratedRequests: 128, unratedRequests: 0,
    equivalentApiCost: { amount: 2.66, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null }
  }, m || {});
}
function snapshot(over) {
  return Object.assign({
    ok: true, v: 1, sourceId: 'bigmodel', providerId: 'account:bigmodel-individual-coding-plan', generation: 'g1',
    scope: 'provider-local', asOfMs: NOW, computedAtMs: NOW, cached: false,
    periods: {
      fiveHour: { instanceId: 'fiveHour:100-200', status: 'ok', metrics: metrics(), observedFromMs: NOW - 2 * 3600e3, observedToMs: NOW + 3 * 3600e3, warnings: [] },
      weekly: { instanceId: 'weekly:100-200', status: 'ok', metrics: metrics({ totalTokens: 386000000, requestCount: 1568, avgOutputTps: 192.8, equivalentApiCost: { amount: 30.4, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), observedFromMs: NOW - 3 * 86400e3, observedToMs: NOW + 4 * 86400e3, warnings: [] },
      subscription: { instanceId: 'subscription:100-200', status: 'ok', metrics: metrics({ totalTokens: 480000000, requestCount: 2856, avgOutputTps: 178.2, equivalentApiCost: { amount: 37.6, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), observedFromMs: NOW - 13 * 86400e3, observedToMs: NOW, warnings: [] },
    }
  }, over || {});
}
function tipOf(h) { return h.body.children.find(e => e.classList.contains('zusage-quota-tip')); }
function openTip(h, chip) { chip.listeners.get('mouseenter')[0].call(chip); return tipOf(h); }
function muReqs(h) { return h.window.__zusagePluginRequests.filter(r => r.action === 'quota-detail-usage'); }
function respond(h, over) {
  const reqs = muReqs(h);
  h.window.__zusagePluginResult(Object.assign({ id: reqs[reqs.length - 1].requestId }, snapshot(over)));
}
function freshChip(h, ui, mu) {
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(mu) }));
  return h.chipOf(ui.wrap);
}

test('legacy 逐字节不变：同一帧不带 modelUsage 时输出与改动前一致，且无 zu-mu 壳', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, null);
  const tip = openTip(h, chip);
  assert.equal(tip.innerHTML, LEGACY_BASELINE);
  assert.equal(tip.classList.contains('zu-mu'), false);
  assert.equal(tip.style.maxWidth || '', '', 'legacy 内联 max-width 不被改动（cssText 520px 帽保持）');
});

test('quota-detail-usage 只在本 pane 的模型命中分源映射时带 modelId：其余请求与升版前逐字相同（主进程未分源时新渲染端配旧明细域也不受影响）', () => {
  const B = 'account:bigmodel-individual-coding-plan', BM = 'GLM-5.3-Flash';   // 夹具默认 pane：内置套餐供应商（见 quota-chip-harness 的 payload）
  const P = 'magpie', M = 'r4coder/a', PRIMARY = 'magpie:magpie', EXTRA = 'magpie:magpie@k2';   // 分源只发生在自定义供应商（如 Magpie 网关）上
  const srcOf = (providerId) => Object.assign({}, QUOTA_OK, { providerId, modelUsage: muOf(threePeriods()) });
  const run = (prefs, payload) => {
    const h = harness(prefs ? { prefs } : undefined), ui = h.buildComposer('workspace-main', 'sid_main');
    h.inject(); h.boot(); h.tick();
    h.window.__zusageUpdate(h.payload(payload));
    return { h, ui };
  };
  /* 分了源的供应商：映射表把某个模型指到 target（主源或附属源） */
  const splitQuota = (target, mappedModel = M) => ({ active: PRIMARY, byProvider: { [P]: PRIMARY }, modelSplitProviders: [P],
    byProviderModel: { [P + '\x1f' + mappedModel]: target }, sources: { [PRIMARY]: srcOf(P), [EXTRA]: srcOf(P) } });
  const openInline = (c) => { openTip(c.h, c.h.chipOf(c.ui.wrap)); return muReqs(c.h); };
  const openFloat = (c) => { const fl = c.h.body.children.find(e => e.classList.contains('zu-quota-float')); assert.ok(fl && fl.__zuQ, '浮动卡挂出并带数据视图'); fl.listeners.get('mouseenter')[0].call(fl); return muReqs(c.h); };
  /* 没分源（内置套餐供应商、夹具默认形态）：请求与升版前逐字相同 */
  let reqs = openInline(run(null, { quota: quotaPayload(muOf(threePeriods())) }));
  assert.equal(reqs.length, 1);
  assert.ok(!('modelId' in reqs[0]), '没分源：不带 modelId');
  /* 命中分源映射（映射到主源） */
  reqs = openInline(run(null, { provider: P, model: M, quota: splitQuota(PRIMARY) }));
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].modelId, M, '命中分源映射：带上本 pane 的模型 id，主进程据此让明细跟着各自的源走');
  /* 供应商分了源但本 pane 的模型不在映射里：fail-closed，连 chip 都不出，自然也没有明细请求 */
  const miss = run(null, { provider: P, model: 'codexapis/b', quota: splitQuota(PRIMARY) });
  assert.equal(miss.h.chipOf(miss.ui.wrap), undefined, '已分源的供应商查不到映射：不出 chip');
  assert.equal(muReqs(miss.h).length, 0, '也就没有明细请求');
  /* 有映射表但本 pane 的模型不在表里、供应商也没分源（适配器不认模型时映射都指主源）：照旧按供应商取源，不带 modelId */
  reqs = openInline(run(null, { provider: P, model: M, quota: { active: PRIMARY, byProvider: { [P]: PRIMARY },
    byProviderModel: { [P + '\x1f' + 'codexapis/b']: PRIMARY }, sources: { [PRIMARY]: srcOf(P) } } }));
  assert.equal(reqs.length, 1);
  assert.ok(!('modelId' in reqs[0]), '本 pane 的模型不在映射里：不带');
  /* 映射到附属源（真实分源形状）：chip 取附属源的条目，请求照带模型 id，回执的 sourceId 是附属源，守卫放行并出数 */
  const split = run(null, { provider: P, model: M, quota: splitQuota(EXTRA) });
  reqs = openInline(split);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].modelId, M, '映射到附属源时同样带上模型 id');
  respond(split.h, { sourceId: EXTRA, providerId: P });
  assert.equal(split.h.window.__zuMuTest.cur().fields.total, '2860万', '回执按附属源 id 落到视图');
  /* 浮动卡（quotaDisplay: floating）走同一处判定：命中映射时带，没分源时不带 */
  const FLOAT = { 'zusage3.quotaDisplay': 'floating' };
  reqs = openFloat(run(FLOAT, { provider: P, model: M, quota: splitQuota(EXTRA) }));
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].modelId, M, '浮动卡的明细请求带模型 id');
  reqs = openFloat(run(FLOAT, { provider: P, model: M, quota: { active: PRIMARY, byProvider: { [P]: PRIMARY }, sources: { [PRIMARY]: srcOf(P) } } }));
  assert.equal(reqs.length, 1);
  assert.ok(!('modelId' in reqs[0]), '没分源：浮动卡的请求与升版前逐字相同');
});

test('新布局结构：3 周期 → tablist/tab/tabpanel/窗口行 aria-pressed/无关联行非 button/六宫格 6 单元', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  assert.equal(chip.__zuQ.sid, 'sid_main', 'inline 链接线 sid');
  assert.equal(chip.__zuQ.sourceId, 'bigmodel', 'inline 链接线 sourceId');
  assert.equal(chip.__zuQ.remote, false, 'inline 链接线 remote');
  const tip = openTip(h, chip);
  assert.equal(tip.classList.contains('zu-mu'), true);
  assert.equal(tip.style.maxWidth, 'min(450px,calc(100vw - 16px))');
  const html = tip.innerHTML;
  assert.match(html, /role="tablist" aria-label="统计周期"/);
  assert.match(html, /id="zu-mu-panel" role="tabpanel" tabindex="0"/);
  assert.match(html, /aria-controls="zu-mu-panel"/);
  assert.match(html, /<button type="button" class="qt-mu-win" data-qi-period="fiveHour" aria-pressed="false" data-selected="false" data-linked="">/, '可联动窗口行是 button');
  assert.match(html, /class="qt-mu-win qt-mu-plain"/, '无关联周期行（monthly）不是 button');
  assert.match(html, /套餐额度 · GLM Coding Max · V1/);
  assert.match(html, /有效期至 2027-02-28/);
  assert.equal((html.match(/class="qt-mu-m"/g) || []).length, 6, '六宫格 6 个单元');
  assert.equal((html.match(/role="tab"/g) || []).length, 3);
  // 请求已发出：守卫字段齐备（协议 §4.1）
  const reqs = muReqs(h);
  assert.equal(reqs.length, 1, '打开一次只发一次 quota-detail-usage');
  assert.equal(reqs[0].providerId, 'account:bigmodel-individual-coding-plan');
  assert.equal(reqs[0].generation, 'g1');
  assert.equal(reqs[0].remote, false);
  assert.equal(reqs[0].sid, 'sid_main');
  assert.ok(!('sourceId' in reqs[0]) && !('ranges' in reqs[0]), '渲染端不传范围/SQL 等额外面');
  assert.ok(!('modelId' in reqs[0]), '这个供应商没按模型分源：请求与升版前逐字相同，不带 modelId');
  // 回执落地：数值进视图（fields），loading → ok
  respond(h);
  const v = h.window.__zuMuTest.cur();
  assert.equal(v.fields.total, '2860万');
  assert.equal(v.fields.input, '2780万');
  assert.equal(v.fields.cache, '2480万');
  assert.equal(v.fields.hit, '命中率 89.2%');
  assert.equal(v.fields.tps, '186.5 t/s');
  assert.equal(v.fields.calls, '128 次');
  assert.equal(v.fields.price, '≈ $2.66');
  assert.equal(v.fields.priceDetail, '历史账号未确认 · API 牌价估算');
  assert.equal(v.fields.scope, '供应商本机记录');
  assert.equal(v.fields.range, '2025-12-11 06:32 至今', 'endAtMs 未来边界 → 至今（12-14 用户令：范围行到分为止）');
  assert.match(v.fields.note, /额度为官方账号池 · 消费来自本机记录/);
  assert.equal(v.tabAttrs.fiveHour.selected, true, 'roving tabindex 选中位');
  assert.equal(v.tabAttrs.weekly.tabindex, '-1');
  assert.equal(v.winByPeriod.fiveHour.pressed, 'true', 'confirmed 行随选中给 aria-pressed');
  assert.equal(v.titles.total, '28,600,000', '完整数值进 title');
  // 再次打开同键：新鲜快照在缓存，零请求
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  openTip(h, chip);
  assert.equal(muReqs(h).length, 1, '重开同键零请求');
});

test('结构/选中：默认选最短 confirmed；选择切换 fields/attrs 跟随；单周期不出 Tab', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  const mu = h.window.__zuMuTest;
  assert.equal(mu.cur().selected, 'fiveHour', '默认选最短 confirmed');
  respond(h);
  assert.equal(mu.cur().winByPeriod.fiveHour.selected, true, 'confirmed 行选中态标记');
  mu.select('weekly');
  const v = mu.cur();
  assert.equal(v.selected, 'weekly');
  assert.equal(v.fields.price, '≈ $30.40', '面板数值跟随选择');
  assert.equal(v.fields.range, '2025-12-11 06:32 至今', 'endAtMs 未来边界 → 至今（12-14 用户令：范围行到分为止）');
  assert.equal(v.tabAttrs.weekly.selected, true);
  assert.equal(v.tabAttrs.fiveHour.selected, false);
  assert.equal(v.winByPeriod.fiveHour.pressed, 'false');
  assert.equal(v.winByPeriod.weekly.pressed, 'true');
  // 单周期：Tab 条无按钮
  const h2 = harness(), ui2 = h2.buildComposer('workspace-main', 'sid_main');
  freshChip(h2, ui2, muOf([period('fiveHour')]));
  const tip2 = openTip(h2, h2.chipOf(ui2.wrap));
  assert.doesNotMatch(tip2.innerHTML, /class="qt-mu-tab"/, '单周期不出 Tab 按钮');
  assert.match(tip2.innerHTML, /id="zu-mu-panel" role="tabpanel"/);
});

test('approximate 关联：中性内描边、无完整选中态；范围行不再追加非官方周期字样（12-14 用户令）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const mu = muOf([
    period('recent5h', { link: 'approximate', exactness: 'approximate', kind: 'localRange', startAtMs: NOW - 5 * 3600e3, endAtMs: NOW, instanceId: 'recent5h:42' }),
    period('recent7d', { id: 'recent7d', link: null, quotaWindowKey: null, kind: 'localRange', startAtMs: NOW - 7 * 86400e3, endAtMs: NOW, instanceId: 'recent7d:42' }),
    period('today', { link: null, quotaWindowKey: null, kind: 'localRange', startAtMs: NOW - 5 * 3600e3, endAtMs: NOW, instanceId: 'today:42' }),
    period('thisMonth', { link: null, quotaWindowKey: null, kind: 'localRange', startAtMs: NOW - 10 * 86400e3, endAtMs: NOW, instanceId: 'thisMonth:42' }),
  ], { defaultId: 'fiveHour' });
  const chip = freshChip(h, ui, mu);
  const tip = openTip(h, chip);
  const muT = h.window.__zuMuTest;
  assert.equal(muT.cur().selected, 'recent5h', '无 confirmed → 最短可用窗');
  respond(h, { periods: {
    recent5h: { instanceId: 'recent5h:42', status: 'ok', metrics: metrics({ requestCount: 58, totalTokens: 8600000, avgOutputTps: 68.5, cacheHitRate: 0.829, equivalentApiCost: { amount: 0.59, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), observedFromMs: NOW - 5 * 3600e3, observedToMs: NOW, warnings: [] },
    recent7d: { instanceId: 'recent7d:42', status: 'ok', metrics: metrics({ requestCount: 586, totalTokens: 86000000, avgOutputTps: 68.5, cacheHitRate: 0.829, equivalentApiCost: { amount: 5.9, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), observedFromMs: NOW - 7 * 86400e3, observedToMs: NOW, warnings: [] },
    today: { instanceId: 'today:42', status: 'ok', metrics: metrics({ requestCount: 58, totalTokens: 8600000, avgOutputTps: 68.5, cacheHitRate: 0.829, equivalentApiCost: { amount: 0.59, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), observedFromMs: NOW - 5 * 3600e3, observedToMs: NOW, warnings: [] },
    thisMonth: { instanceId: 'thisMonth:42', status: 'ok', metrics: metrics({ requestCount: 586, totalTokens: 86000000, avgOutputTps: 68.5, cacheHitRate: 0.829, equivalentApiCost: { amount: 5.9, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), observedFromMs: NOW - 10 * 86400e3, observedToMs: NOW, warnings: [] },
  } });
  muT.select('recent5h');
  const v = muT.cur();
  assert.equal(v.winByPeriod.recent5h.linked, 'approximate', 'approximate 行=中性内描边');
  assert.equal(v.winByPeriod.recent5h.selected, false, '不给完整选中态');
  assert.equal(v.winByPeriod.recent5h.pressed, 'true');
  assert.match(v.fields.note, /近 5 小时不等于官方额度窗口；仅供应商范围/);
  assert.equal(v.fields.scope, '供应商本机记录', '12-14 用户令：范围行右侧不再追加「非官方周期」；approximate 仍走中性描边与说明行文案');
  assert.match(tip.innerHTML, /近 5 小时/, 'Tab 标签带「近」');
  assert.equal(v.fields.range, '2025-12-11 03:32 至 2025-12-11 08:32', 'recent5h 已结束区间照常显「至」');
});

test('statsAvailable=false：不出 Tab/面板，只给原因行；不发请求；mouseleave 立即关', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf([], { statsAvailable: false, statsUnavailableReason: 'stats_disabled' }));
  const tip = openTip(h, chip);
  const html = tip.innerHTML;
  assert.doesNotMatch(html, /<div class="qt-mu-tabs"/, '不出 Tab 条元素');
  assert.doesNotMatch(html, /<section class="qt-mu-panel"/, '不出面板元素');
  assert.match(html, /class="qt-mu-nodata"/, '底部一行原因');
  assert.equal(h.window.__zuMuTest.cur().noData, '本机消费不可用 · 本机统计已关闭');
  assert.equal(tip.classList.contains('zu-mu'), true, '壳仍是 mu（额度顶部完整显示）');
  assert.match(html, /5 小时窗口/, '官方额度行照常显示（mu 新文案）');
  assert.equal(muReqs(h).length, 0, '不可用不发请求');
  chip.listeners.get('mouseleave')[0].call(chip);
  assert.equal(tip.style.display, 'none', '不可交互立即关（既有行为保持）');
});

test('remote 会话与浮动固定源供应商不一致：显示原因、不发请求', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  chip.__zuQ.remote = true;
  openTip(h, chip);
  assert.equal(h.window.__zuMuTest.cur().noData, '本机消费不可用 · 远端会话账本不在本机');
  assert.equal(muReqs(h).length, 0, 'remote=true 不发请求');
  chip.__zuQ.remote = false;
  chip.__zuQ.floating = true;
  chip.__zuQ.provider = '';
  openTip(h, chip);
  assert.match(h.window.__zuMuTest.cur().noData, /额度源与本会话供应商不一致/);
  assert.equal(muReqs(h).length, 0);
});

test('无会话 id（新会话/草稿）：请求照发且不带 sid 键，回执正常出数', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  chip.__zuQ.sid = '';
  openTip(h, chip);
  const reqs = muReqs(h);
  assert.equal(reqs.length, 1);
  assert.ok(!('sid' in reqs[0]), '空 sid 不发该键（发空串会被域判 bad_request）');
  respond(h);
  assert.equal(h.window.__zuMuTest.cur().fields.total, '2860万', '缺 sid 不影响出数');
});

test('请求去重与守卫：600ms 对账重入不重发；旧 generation / 异 sourceId / 消失 instanceId 整包丢弃', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  openTip(h, chip);
  openTip(h, chip);   // 600ms 对账与 showQuotaTip 重入
  assert.equal(muReqs(h).length, 1, '在途防重');
  respond(h);
  assert.equal(h.window.__zuMuTest.cur().fields.hit, '命中率 89.2%');
  respond(h, { generation: 'g0' });   // 旧 generation：丢弃
  respond(h, { sourceId: 'other' });   // 异 sourceId：丢弃
  const stale = snapshot();
  delete stale.periods.subscription;   // 消失的周期：整包丢弃
  h.window.__zusagePluginResult(Object.assign({ id: muReqs(h)[0].requestId }, stale));
  assert.equal(h.window.__zuMuTest.cur().fields.total, '2860万', '屏上数值仍来自合法首包');
});

test('选择记忆：sid|sourceId 记住选择；generation 变化清空；defaultId null 回退第一个周期', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  const mu = h.window.__zuMuTest;
  respond(h);
  mu.select('subscription');
  assert.equal(mu.cur().selected, 'subscription');
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  openTip(h, chip);
  assert.equal(mu.cur().selected, 'subscription', '重开记住选择');
  assert.equal(muReqs(h).length, 1, '缓存同键不再发');
  chip.__zuQ.q.modelUsage.generation = 'g2';
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  openTip(h, chip);
  assert.equal(mu.cur().selected, 'fiveHour', 'generation 变化清记忆回默认');
  assert.equal(muReqs(h).length, 2, '新 generation 是新缓存键');
  // defaultId null（全部周期不可用）：回退第一个周期，范围行给等待刷新文案，不出空面板
  const h3 = harness(), ui3 = h3.buildComposer('workspace-main', 'sid_main');
  const gone = [period('weekly', { available: false, reason: 'awaiting_refresh' })];
  freshChip(h3, ui3, muOf(gone, { defaultId: null }));
  openTip(h3, h3.chipOf(ui3.wrap));
  const v3 = h3.window.__zuMuTest.cur();
  assert.equal(v3.selected, 'weekly', 'defaultId null → 第一个周期（无空面板）');
  assert.match(tipOf(h3).innerHTML, /id="zu-mu-panel" role="tabpanel"/, '面板仍出（非空面板）');
  assert.equal(v3.fields.range, '额度窗口已重置，等待刷新');
  assert.equal(v3.fields.total, '—', '等待刷新数值位 —');
});

test('选择变化不产生任何 quota-poke / quota-refresh / quota-detail-usage', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  openTip(h, chip);
  respond(h);
  const pokes = () => h.window.__zusagePluginRequests.filter(r => r.action === 'quota-poke').length;
  const refresh = () => h.window.__zusagePluginRequests.filter(r => r.action === 'quota-refresh').length;
  const detail = () => muReqs(h).length;
  const p0 = pokes(), r0 = refresh(), d0 = detail();
  const mu = h.window.__zuMuTest;
  mu.select('weekly');
  mu.select('subscription');
  mu.select('fiveHour');
  assert.equal(pokes(), p0, '选择不 poke');
  assert.equal(refresh(), r0, '选择不刷新');
  assert.equal(detail(), d0, '选择不发新请求');
});

test('保活：可交互 chip mouseleave 延迟 260ms；浮层 mouseenter 取消；到点/浮层离开照旧关', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  respond(h);
  assert.equal(tip.style.display, 'block');
  chip.listeners.get('mouseleave')[0].call(chip);
  assert.equal(tip.style.display, 'block', '可交互：锚点离开不立即关（260ms 排程）');
  tip.listeners.get('mouseenter')[0].call(tip);   // 浮层进入取消排程
  h.pumpTimers(300);
  assert.equal(tip.style.display, 'block', '排程已取消：到点不关');
  chip.listeners.get('mouseleave')[0].call(chip);   // 再排程
  h.pumpTimers(300);
  assert.equal(tip.style.display, 'none', '260ms 到点关闭');
  // 浮层自身离开 120ms 关
  openTip(h, chip);
  tip.listeners.get('mouseleave')[0].call(tip);
  assert.equal(tip.style.display, 'block', '浮层离开也不立即关');
  h.pumpTimers(150);
  assert.equal(tip.style.display, 'none', '浮层离开 120ms 关');
});

test('清理：连开 30 次 document 级监听与浮层监听数不累积，同键只发一次请求', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  respond(h);
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  const count = () => (h.sandbox.document.listeners.get('pointerdown') || []).length;
  const afterFirst = count();
  for (let i = 0; i < 30; i++) { openTip(h, chip); chip.listeners.get('mouseleave')[0].call(chip); h.pumpTimers(300); }
  assert.equal(tip.listeners.get('keydown').length, 1, '浮层本体委托监听单次注册');
  assert.equal(tip.listeners.get('pointerdown').length, 1);
  assert.equal(count(), afterFirst, 'document 级监听数不随开合累积（关闭即摘）');
  assert.equal(muReqs(h).length, 1, '同键 30 次开合只发一次请求');
  // 打开态挂外点监听，关闭即摘
  openTip(h, chip);
  assert.equal(count(), afterFirst + 1, '打开态挂着外点监听');
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  assert.equal(count(), afterFirst, '关闭后外点监听已摘');
});

test('注入：plan/label 里的 HTML 全部被转义', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const evil = muOf(threePeriods());
  const chip = freshChip(h, ui, evil);
  chip.__zuQ.q.plan = { version: '<img src=x onerror=alert(1)>', productName: 'GLM<b>' };
  chip.__zuQ.q.label = '<script>1</script>';
  const tip = openTip(h, chip);
  const html = tip.innerHTML;
  assert.ok(!html.includes('<script>'), 'script 标签被转义');
  assert.ok(!html.includes('<img'), 'img 标签被转义');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'img 标签整体转义');
  assert.match(html, /GLM&lt;b&gt;/);
});

test('整包失败：全周期 error 态不停在加载中；10s 冷却内不重发，推过时钟后重开重发', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  const muT = h.window.__zuMuTest;
  // 域回整包失败（协议 §5.4.11 v1.2）
  const reqs = muReqs(h);
  h.window.__zusagePluginResult(Object.assign({ id: reqs[0].requestId }, { ok: false, v: 1, status: 'unavailable', reason: 'local_disabled' }));
  const v = muT.cur();
  assert.equal(v.fields.total, '—', '数值位 —');
  assert.equal(v.fields.tps, '—');
  assert.equal(v.fields.price, '—');
  assert.equal(v.fields.scope, '本机消费暂不可用');
  assert.match(v.fields.note, /本机消费查询未完成 · 本机调用记录已关闭 · 官方额度不受影响/);
  assert.ok(!/加载中|正在聚合/.test(v.fields.note + v.fields.scope + v.fields.priceDetail), '不停留在加载文案');
  assert.match(tip.innerHTML, /5 小时窗口/, '官方额度行照常（mu 新文案）');
  // 10s 冷却：重开不重发
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  openTip(h, chip);
  assert.equal(muReqs(h).length, 1, '失败冷却期内重开不重发起进程');
  // 推过冷却窗（直接拨缓存条目时间戳模拟时钟推进）：重开重发
  const entry = [...muT.cache().values()][0];
  entry.at = Date.now() - 10001;
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  openTip(h, chip);
  assert.equal(muReqs(h).length, 2, '冷却窗过后重开重发');
});

test('chip blur 关闭链：无焦点在浮层内时立即关（legacy 行为保持），wiring 与 mu 保活挂钩在位', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  respond(h);
  const blurs = chip.listeners.get('blur');
  assert.ok(blurs && blurs.length === 1, 'blur 监听在（单处理器）');
  const muT = h.window.__zuMuTest;
  assert.equal(muT.interactiveOpen(), true, 'mu 可交互态可判定');
  assert.equal(muT.keepsTip(chip), false, '焦点不在浮层内：keepsTip=false（立即关分支）');
  blurs[0].call(chip);
  assert.equal(tip.style.display, 'none', 'blur 立即关（焦点不在浮层内）');
  // legacy 同款立即关
  const h2 = harness(), ui2 = h2.buildComposer('workspace-main', 'sid_main');
  const chip2 = freshChip(h2, ui2, null);
  const tip2 = openTip(h2, chip2);
  chip2.listeners.get('blur')[0].call(chip2);
  assert.equal(tip2.style.display, 'none', 'legacy blur 立即关');
});

test('QUI-C-08：过期回执 → 恰发 1 条 need-full-snapshot（不重发旧键）→ 补推帧 → 新键新请求落屏；二次 stale 中性提示', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  openTip(h, chip);
  const T = h.window.__zuMuTest;
  const nfs = () => h.window.__zusagePluginRequests.filter(r => r.action === 'need-full-snapshot').length;
  assert.equal(muReqs(h).length, 1);
  // 首回执 stale_period：恰发 1 条 need-full-snapshot，不用旧键重发 quota-detail-usage
  respond(h, { ok: false, v: 1, status: 'stale', reason: 'stale_period' });
  assert.equal(nfs(), 1, '恰发 1 条 need-full-snapshot');
  assert.equal(muReqs(h).length, 1, '不用旧视图/旧键重发 quota-detail-usage');
  // 主进程补推全量帧（instanceId 换新桶 + 新 generation）→ 正常 showQuotaTip 路径 → 新键新请求
  const mu2 = muOf([
    period('fiveHour', { instanceId: 'fiveHour:1000-1001' }),
    period('weekly', { instanceId: 'weekly:1000-1001' }),
    period('subscription', { kind: 'subscription', instanceId: 'subscription:1000-1001' }),
  ], { generation: 'g3' });
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(mu2) }));
  assert.equal(muReqs(h).length, 2, '新帧到达 → 新 cacheKey 恰发 1 条新请求');
  assert.notEqual(muReqs(h)[1].generation, 'g1', '新请求带新 generation');
  // 成功回执落屏
  respond(h, { generation: 'g3', periods: {
    fiveHour: { instanceId: 'fiveHour:1000-1001', status: 'ok', metrics: metrics({ totalTokens: 9900000, avgOutputTps: 90, cacheHitRate: 0.5, equivalentApiCost: { amount: 1, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), warnings: [] },
    weekly: { instanceId: 'weekly:1000-1001', status: 'ok', metrics: metrics({ totalTokens: 1000000, avgOutputTps: 91, cacheHitRate: 0.5, equivalentApiCost: { amount: 2, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), warnings: [] },
    subscription: { instanceId: 'subscription:1000-1001', status: 'ok', metrics: metrics({ totalTokens: 1100000, avgOutputTps: 92, cacheHitRate: 0.5, equivalentApiCost: { amount: 3, currency: 'USD', quality: 'exact', pricedTokenCoverage: 1, partial: null } }), warnings: [] },
  } });
  assert.equal(T.cur().fields.total, '990万', '数值落屏');
  // 同一打开周期再来一次 stale（新帧 → 新请求 → stale）：不再发第二条 need-full-snapshot，落失败缓存显中性提示
  const mu3 = muOf([
    period('fiveHour', { instanceId: 'fiveHour:2000-2001' }),
    period('weekly', { instanceId: 'weekly:2000-2001' }),
    period('subscription', { kind: 'subscription', instanceId: 'subscription:2000-2001' }),
  ], { generation: 'g4' });
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(mu3) }));
  assert.equal(muReqs(h).length, 3, 'g4 帧 → 新请求');
  respond(h, { generation: 'g4', ok: false, v: 1, status: 'stale', reason: 'stale_period' });
  assert.equal(nfs(), 1, '有界：不再发第二条 need-full-snapshot');
  assert.match(T.cur().fields.note, /额度周期已更新/, '中性提示');
  assert.equal(T.cur().fields.total, '—', '错误态数值位 —');
});

test('QUI-C-09：浮层关闭后才到的过期回执不写失败缓存——重开同键立即重发并落屏，不显「额度周期已更新」', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  openTip(h, chip);
  const T = h.window.__zuMuTest;
  const nfs = () => h.window.__zusagePluginRequests.filter(r => r.action === 'need-full-snapshot').length;
  assert.equal(muReqs(h).length, 1);
  // 请求在途时用户关掉浮层
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  assert.equal(tipOf(h).style.display, 'none');
  // 过期回执此时才到：浮层没开 → 不发补推，也不写失败缓存
  respond(h, { ok: false, v: 1, status: 'stale', reason: 'stale_period' });
  assert.equal(nfs(), 0, '浮层没开不发补推');
  assert.equal(T.cache().size, 0, 'QUI-C-09：关闭态的过期回执不入失败缓存');
  // 立刻重开同键：照常重发并落屏（不是 10s 冷却 + 中性提示）
  openTip(h, chip);
  assert.equal(muReqs(h).length, 2, '重开同键立即重发');
  respond(h);
  assert.equal(T.cur().fields.total, '2860万', '新回执正常落屏');
  assert.doesNotMatch(T.cur().fields.note, /额度周期已更新/);
});

test('QUI-P-05：关闭浮层复位补推标志——重开后换新代际再收 stale，need-full-snapshot 可再发一条', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  openTip(h, chip);
  const nfs = () => h.window.__zusagePluginRequests.filter(r => r.action === 'need-full-snapshot').length;
  respond(h, { ok: false, v: 1, status: 'stale', reason: 'stale_period' });
  assert.equal(nfs(), 1, '本打开周期补推一条');
  // 用户关掉浮层：补推标志随之复位
  chip.listeners.get('mouseleave')[0].call(chip);
  h.pumpTimers(300);
  assert.equal(tipOf(h).style.display, 'none');
  // 账号切换（generation 变）→ 新帧 → 重开 → 又 stale：新打开周期可再补推一条（不是整个实例只发一次）
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(muOf(threePeriods(), { generation: 'g9' })) }));
  openTip(h, chip);
  const reopened = muReqs(h)[muReqs(h).length - 1];
  assert.equal(reopened.generation, 'g9', '重开发的是新代际的请求（stale 后的同键自动重试不带新代际，取最后一条）');
  respond(h, { ok: false, v: 1, status: 'stale', reason: 'stale_generation' });
  assert.equal(nfs(), 2, 'QUI-P-05：关闭已复位标志，新打开周期再补推一条');
});

test('QUI-C-02：generation 不同的成功回执被丢弃（不进缓存、视图停留加载态）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  openTip(h, chip);
  const T = h.window.__zuMuTest;
  const reqView = T.cur();
  assert.equal(T.cache().size, 0);
  // generation 不同的「成功」回执：必须被守卫丢弃（变异删除该检查时此用例红）
  T.onResult(chip, reqView.cacheKey, reqView, snapshot({ generation: 'gX' }));
  assert.equal(T.cache().size, 0, '异 generation 回执不进缓存');
  assert.equal(T.cur().fields.total, '—', '视图数值仍是加载态');
  // 对照：同 generation 成功回执正常落地
  respond(h);
  assert.equal(T.cache().size, 1);
  assert.equal(T.cur().fields.total, '2860万');
});

test('QUI-P-02：渲染端缓存上限 8——连存 12 个不同键，最旧条目被淘汰', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  freshChip(h, ui, null);
  openTip(h, h.chipOf(ui.wrap));   // 装挂钩
  const T = h.window.__zuMuTest;
  for (let i = 1; i <= 12; i++) T.cacheStore('mu-k' + i, { sourceId: 'mu-src' + i });
  assert.equal(T.cache().size, 8, '上限 8');
  assert.equal(T.cache().has('mu-k1'), false, '最旧被淘汰');
  assert.equal(T.cache().has('mu-k2'), false, '次旧被淘汰');
  assert.equal(T.cache().has('mu-k12'), true, '最新在场');
  assert.equal(T.cache().has('mu-k5'), true, '保留窗口起点');
});

test('QUI-P-03：hideQuotaTip 清除已武装的 260ms 延迟关定时器', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  // 在 inject 前包一层定时器间谍（overlay 用沙箱的 setTimeout/clearTimeout）
  const armed = [];
  const origSet = h.sandbox.setTimeout, origClear = h.sandbox.clearTimeout;
  h.sandbox.setTimeout = function (fn, ms) { const id = origSet(fn, ms); if (ms === 260) armed.push({ id: id, cleared: false }); return id; };
  h.sandbox.clearTimeout = function (id) { const e = armed.find(x => x.id === id); if (e) e.cleared = true; return origClear(id); };
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  respond(h);
  chip.listeners.get('mouseleave')[0].call(chip);   // 武装 260ms 延迟关
  assert.equal(armed.length, 1, '延迟关已武装');
  chip.listeners.get('blur')[0].call(chip);   // 焦点不在浮层内 → hideQuotaTip（关闭即清定时器）
  assert.equal(tip.style.display, 'none');
  assert.equal(armed[0].cleared, true, 'hideQuotaTip 清除延迟关定时器（变异删 zuMuCancelHide 时此用例红）');
});

test('QUI-D-05：mu 钩子在缺 classList 能力的精简桩里不抛错，hide 仍复位状态（overlay-rate 夹具同款桩；变异恢复未判能访问时红）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  respond(h);
  const T = h.window.__zuMuTest;
  assert.ok(T && T.onHide && T.leave && T.syncShell, '测试挂钩暴露 onHide / leave / syncShell');
  /* 精简桩：classList 没有 contains / remove / add（overlay-rate.test.cjs 的夹具就是这样） */
  const saved = { contains: tip.classList.contains, remove: tip.classList.remove, add: tip.classList.add };
  tip.classList.contains = undefined; tip.classList.remove = undefined; tip.classList.add = undefined;
  try {
    assert.doesNotThrow(() => T.leave(chip));
    assert.equal(T.leave(chip), false, '判不了可交互就按不可交互处理（交调用方按既有语义关）');
    assert.doesNotThrow(() => T.syncShell(chip, '<div class="qt-mu"></div>'));
    assert.doesNotThrow(() => T.onHide());
    assert.equal(T.cur(), null, 'onHide 仍复位当前视图');
    assert.equal(tip.__zuMuPending, null, 'onHide 仍清待处理视图');
  } finally {
    Object.assign(tip.classList, saved);
  }
});

test('QUI-U-01：浮层属于锚点 A 时，划过另一实例的 chip（B）不误关；A 自己的离开延迟关', () => {
  const h = harness();
  const uiA = h.buildComposer('ws-a', 'sid_a', { live: true }), uiB = h.buildComposer('ws-b', 'sid_b', { live: true });
  uiA.pane.setAttribute('data-pane-id', 'a');
  uiB.pane.setAttribute('data-pane-id', 'b');
  const PROVIDER = 'account:bigmodel-individual-coding-plan';
  uiA.marker.setAttribute('data-provider', PROVIDER);
  uiB.marker.setAttribute('data-provider', PROVIDER);
  h.inject(); h.boot(); h.tick();
  const mu = muOf(threePeriods());
  const src = Object.assign({}, QUOTA_OK, { modelUsage: mu });
  const quota = { active: 'bigmodel', byProvider: { 'account:bigmodel-individual-coding-plan': 'bigmodel' }, sources: { bigmodel: src } };
  const base = h.payload({ quota });
  base.recent.push(Object.assign({}, base.recent[0], { sid: 'sid_b' }));
  h.window.__zusageUpdate(base);
  const chipA = h.chipOf(uiA.wrap), chipB = h.chipOf(uiB.wrap);
  assert.ok(chipA && chipB, '两个实例的 chip 都挂出');
  const tip = openTip(h, chipA);   // A 的可交互浮层打开
  assert.equal(tip.style.display, 'block');
  chipB.listeners.get('mouseleave')[0].call(chipB);   // 鼠标划过 B 再离开
  assert.equal(tip.style.display, 'block', 'B 的离开不误关 A 的浮层（QUI-U-01 回归）');
  chipA.listeners.get('mouseleave')[0].call(chipA);   // A 自己的离开 → 延迟关
  assert.equal(tip.style.display, 'block', '可交互延迟关未到点');
  h.pumpTimers(300);
  assert.equal(tip.style.display, 'none', '260ms 到点关闭');
});

test('QUI-U-02：余额/内置工具数值变化 → 不重建（struct 不变）但补丁面更新', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const mu = muOf(threePeriods());
  const mk = (amount, used) => {
    const q = quotaPayload(mu);
    q.sources.bigmodel.balance = { amount: amount, currency: 'USD', parts: [{ label: '充值余额', amount: '$40.00' }] };
    q.sources.bigmodel.tools = { used: used, total: 4000, resetsAt: NOW + 17 * 86400e3 };
    return q;
  };
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: mk(42.5, 100) }));
  const chip = h.chipOf(ui.wrap);
  const tip = openTip(h, chip);
  const T = h.window.__zuMuTest;
  T.setNow(NOW);   // v793：冻结倒计时时钟（工具重置时间的同年/跨年形态按夹具时钟判）
  const v1 = T.cur();
  assert.equal(v1.fields['bal-big'], '$42.50');
  // 推一帧：余额/内置工具数值变了（modelUsage 相同 → struct 不变）
  h.window.__zusageUpdate(h.payload({ quota: mk(88.88, 55) }));
  const v2 = T.cur();
  assert.equal(v2.struct, v1.struct, '结构签名不变（不重建交互中的 DOM）');
  assert.equal(v2.fields['bal-big'], '$88.88', '余额大字走补丁面更新');
  assert.equal(v2.fields['bal-s0'], '充值余额', '余额分格标签在场');
  /* v793：内置工具行拆成独立字段（调用次数 / 重置时间），不再走 meta-N 的 innerHTML 补丁 */
  assert.equal(v2.fields.tcalls, '55 / 4000 次', '内置工具调用次数走专用字段');
  assert.match(v2.fields.treset, /^\d{2}-\d{2} \d{2}:\d{2}:\d{2} 重置$/, '工具重置时间=同年短格式（跨年带年份）');
  assert.equal(v2.titles.treset, T.timeTiers(NOW + 17 * 86400e3, NOW, false).full, '工具重置完整时间进 title');
  assert.notEqual(quotaTipSig(tip), undefined);
  function quotaTipSig(t) { return t.__zuTipSig !== undefined ? t.__zuTipSig.length : undefined; }
});

test('QUI-U-03：click 被取消的 pointerSel 残留超 600ms 后不再吞键盘 click；pointerup 即清场', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  openTip(h, chip);
  const T = h.window.__zuMuTest;
  const fakeTab = { closest: function () { return fakeTab; }, tagName: 'BUTTON',
    classList: { contains: function (c) { return c === 'qt-mu-tab'; } },
    getAttribute: function () { return 'weekly'; }, focus: function () { } };
  const tipEl = tipOf(h);
  const pd = tipEl.listeners.get('pointerdown').slice();
  const cl = tipEl.listeners.get('click').slice();
  const ev = () => ({ target: fakeTab, stopPropagation: function () { }, preventDefault: function () { } });
  // 场景一：pointerdown（选择 weekly）→ click 被取消（不发 click）→ 残留 pointerSel
  pd.forEach(f => f.call(tipEl, ev()));
  assert.equal(T.cur().selected, 'weekly');
  T.select('fiveHour');   // 外部把选择翻回 fiveHour（模拟状态变化）
  // 时间推过 600ms：残留 pointerSel 过期 → 键盘 click 生效一次（选择翻回 weekly）
  return new Promise(function (resolve) { setTimeout(resolve, 650); }).then(function () {
    cl.forEach(f => f.call(tipEl, ev()));
    assert.equal(T.cur().selected, 'weekly', '过期残留不再吞键盘 click（QUI-U-03）');
    // 场景二：pointerup 即清场——pointerdown 后 600ms 内发了 pointerup，click 不被去重
    pd.forEach(f => f.call(tipEl, ev()));
    tipEl.listeners.get('pointerup').forEach(f => f.call(tipEl, ev()));
    h.pumpTimers(0);   // 清场定时器（setTimeout 0）
    T.select('fiveHour');
    cl.forEach(f => f.call(tipEl, ev()));
    assert.equal(T.cur().selected, 'weekly', 'pointerup 清场后 click 不被去重');
  });
});

/* ---------- 纯函数直测（window.__zuMuTest 挂钩，经首次打开安装） ---------- */
test('纯函数：范围行文案、选择记忆键、instancesHash、价格/说明/范围语义', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  freshChip(h, ui, null);
  openTip(h, h.chipOf(ui.wrap));   // 先走一次打开链：zuMuEnsureWiring 装 __zuMuTest 挂钩
  const mu = h.window.__zuMuTest;
  assert.ok(mu, '测试挂钩已装');
  const P = (s, e) => ({ available: true, startAtMs: s, endAtMs: e });
  assert.equal(mu.rangeText(P(Date.UTC(2025, 11, 10, 4, 55), Date.UTC(2025, 11, 10, 7, 13)), NOW), '2025-12-10 12:55 至 2025-12-10 15:13', '同日');
  assert.equal(mu.rangeText(P(Date.UTC(2025, 11, 8, 4, 55), Date.UTC(2025, 11, 10, 7, 13)), NOW), '2025-12-08 12:55 至 2025-12-10 15:13', '跨日（已结束）');
  assert.equal(mu.rangeText(P(Date.UTC(2025, 11, 10, 4, 55), null), NOW), '2025-12-10 12:55 至今', '开区间');
  assert.equal(mu.rangeText(P(Date.UTC(2025, 11, 10, 4, 55), NOW + 3 * 3600e3), NOW), '2025-12-10 12:55 至今', 'endAtMs 是未来边界（reset/次日 0 点）→ 至今');
  assert.equal(mu.rangeText(P(Date.UTC(2025, 11, 10, 4, 55), NOW - 3600e3), NOW), '2025-12-10 12:55 至 2025-12-11 07:32', '已结束固定窗（跨日）照常显「至」');
  assert.equal(mu.rangeText(P(null, Date.UTC(2025, 11, 10, 7, 13)), NOW), '本地记录以来', '无起点');
  assert.equal(mu.rangeText({ available: false, reason: 'awaiting_refresh', startAtMs: 1, endAtMs: 2 }, NOW), '额度窗口已重置，等待刷新');
  assert.equal(mu.memKey({ sid: '', sourceId: 'bigmodel' }), '|bigmodel', '空 sid 拼键不炸');
  assert.equal(mu.memKey({ sid: 's1', sourceId: 'bigmodel' }), 's1|bigmodel');
  mu.memSet('s1|bigmodel', 'g1', 'weekly');
  assert.equal(mu.memGet('s1|bigmodel', 'g1'), 'weekly');
  assert.equal(mu.memGet('s1|bigmodel', 'g2'), '', 'generation 变化清该源条目');
  const hash = mu.instancesHash([{ instanceId: 'b' }, { instanceId: 'a' }]);
  assert.equal(hash.length, 16);
  assert.equal(hash, mu.instancesHash([{ instanceId: 'a' }, { instanceId: 'b' }]), '排序稳定');
  const m = (q, warn) => ({ kind: 'ok', r: { metrics: { equivalentApiCost: q }, warnings: warn || [] } });
  assert.equal(mu.priceInfo(m({ amount: null, quality: 'partial', pricedTokenCoverage: 0.68 })).detail, '部分估算 · 已定价 Token 68%');
  assert.equal(mu.priceInfo(m({ amount: 1, quality: 'none' })).price, null);
  assert.equal(mu.priceInfo(m(null, ['multi_currency'])).detail, '多币种未合并');
  assert.equal(mu.priceInfo(null).detail, '正在聚合消费记录', 'loading 明细');
  assert.equal(mu.scopeText(null), '本机 · 加载中');
  assert.equal(mu.scopeText({ kind: 'loading' }), '本机 · 加载中', 'loading 态不落 ok 文案');
  assert.equal(mu.scopeText({ kind: 'awaiting' }), '本机 · 加载中', '等待刷新同加载文案');
  assert.equal(mu.scopeText({ kind: 'partial' }), '本机 · 部分记录');
  assert.equal(mu.scopeText({ kind: 'error' }), '本机消费暂不可用');
  assert.equal(mu.scopeText({ kind: 'ok' }), '供应商本机记录');
  const note = (sts) => mu.noteText({ periods: [{ id: 'a', link: 'confirmed' }, { id: 'b', link: null }] }, sts, 'a');
  assert.match(note({ a: { kind: 'ok', r: {} }, b: { kind: 'partial' } }), /缺失数据显示/);
  assert.match(note({ a: { kind: 'ok', r: {} }, b: { kind: 'empty' } }), /本机该时段无请求记录/);
  assert.match(note({ a: { kind: 'loading' }, b: { kind: 'ok', r: {} } }), /加载中/);
  assert.match(note({ a: { kind: 'ok', r: {} }, b: { kind: 'ok', r: {} } }), /额度为官方账号池/);
});

test('v793：窗口行三段结构——第一行只剩名称与百分比、独立重置区（倒计时主显＋绝对时间辅显）、工具时间降级', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);   // 首次打开装测试挂钩
  const T = h.window.__zuMuTest;
  T.setNow(NOW);   // 冻结倒计时的「现在」＝夹具冻结时钟
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(muOf(threePeriods())) }));   // 重画：按冻结时钟算
  const v = T.cur();
  /* 第一行：名称 + 百分比（重置时间已移出右侧容器） */
  assert.equal(v.fields['wlabel-fiveHour'], '5 小时窗口');
  assert.equal(v.fields['wpct-fiveHour'], '已用 73%');
  /* 倒计时主显：5 小时窗口 = NOW+3h → 整小时不显「0分」；周额度 = NOW+3d → 整天不显「0小时」 */
  assert.equal(v.fields['wcdl-fiveHour'], '距重置');
  assert.equal(v.fields['wcd-fiveHour'], '3小时');
  assert.equal(v.fields['wcd-weekly'], '3天');
  /* 绝对时间辅显：三档（full / 同年 short / 同日 today）+ 完整时间进 title */
  assert.equal(v.fields['wrtf-fiveHour'], '2025-12-11 11:32:10');
  assert.equal(v.fields['wrts-fiveHour'], '12-11 11:32:10');
  assert.equal(v.fields['wrtt-fiveHour'], '今日 11:32:10');
  assert.equal(v.titles['wrt-fiveHour'], '2025-12-11 11:32:10');
  /* 结构：重置区独立成行，图标走 ZU_ICONS（不写字面 svg） */
  const html = tip.innerHTML;
  assert.ok(/class="qt-mu-rst"/.test(html), '独立重置区在场');
  assert.ok(/class="qt-mu-cd[^"]*"[^>]*data-qi-f="wcd-fiveHour"/.test(html), '倒计时节点在场');
  assert.equal(v.wins[0].countdownStatus, 'ok', '冻结时钟下 5 小时窗口处于倒计时态');
  assert.ok(/data-qi-ttl="wrt-fiveHour"/.test(html), '绝对时间容器带 title 补丁键');
  assert.ok(!/class="qt-mu-reset"/.test(html), 'v789 的 qt-mu-reset 已退役');
  /* 右侧容器以数值 span 开头（审查 MINOR-3 的回归锁：重置区若被塞回 .qt-mu-right，开头会是 rst span，此断言即红；
   * 旧的宽松写法 /qt-mu-right/ 会匹配到 <style> 里的 CSS 规则，恒真） */
  assert.ok(/class="qt-mu-right"><span class="qt-mu-val/.test(html), '第一行右侧容器仍在，且重置区不在其中');
  /* 结构签名不含实时倒计时值（否则每秒变化会重建整个 Tooltip） */
  assert.ok(v.struct.indexOf('3小时') < 0 && v.struct.indexOf('距重置') < 0, 'struct 不含倒计时文本');
  /* 内置工具：调用次数与重置时间拆成独立字段，重置时间降级为同年短格式，完整时间进 title */
  assert.equal(v.fields.tcalls, '102 / 4000 次');
  assert.equal(v.fields.treset, '12-28 08:32:10 重置');
  assert.equal(v.titles.treset, '2025-12-28 08:32:10');
  assert.ok(/class="qt-mu-tcalls" data-qi-f="tcalls"/.test(html), '工具调用次数独立 span');
  assert.ok(/class="qt-mu-treset" data-qi-f="treset"/.test(html), '工具重置时间独立 span');
  assert.ok(v.fields['meta-0'] == null, '工具行不再占用 meta-N 补丁面');
});
test('v796：长模型名行＝值降 −2px 小字档＋标签列放开到内容宽（覆盖范围行两处类都在）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  const qp = quotaPayload(muOf(threePeriods()));
  qp.sources.bigmodel = Object.assign({}, qp.sources.bigmodel, { models: ['deepseek-v4.1-flash-ultrafast'] });
  h.window.__zusageUpdate(h.payload({ quota: qp }));
  const chip = h.chipOf(ui.wrap);
  openTip(h, chip);
  respond(h);
  const html = tipOf(h).innerHTML;
  assert.ok(html.includes('.qt-mu-mv2.qt-mu-mv-long{font-size:calc(var(--ui-font-size,14px) - 2px)}'), '值小字档 CSS 规则在场');
  assert.ok(html.includes('.qt-mu-ml.qt-mu-ml-long{min-width:0}'), '标签列放开 CSS 规则在场');
  assert.ok(/class="qt-mu-ml qt-mu-ml-long">覆盖范围<\/span><span class="qt-mu-mv2 qt-mu-mv-long" data-qi-f="meta-\d+"/.test(html), '覆盖范围行标签与值都带长名档类');
  /* 非长名行不受影响：内置工具行的标签仍是裸 qt-mu-ml（不放开列宽） */
  assert.ok(/class="qt-mu-ml">内置工具<\/span>/.test(html), '内置工具行标签不带长名档类');
});
test('UI-05：真实 0 显 0、缺失显 —、无样本速度显 —（empty / ok / partial 三态，QUI-D-06）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  openTip(h, chip);
  const T = h.window.__zuMuTest;
  respond(h, { periods: {
    /* empty：区间无 completed 行——Token/次数是可证零（显 0）；速度没有样本（显 —，不显 0 t/s） */
    fiveHour: { instanceId: 'fiveHour:100-200', status: 'empty', observedFromMs: null, observedToMs: null, warnings: [], metrics: metrics({
      requestCount: 0, totalTokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      cacheHitRate: null, avgOutputTps: null, ratedRequests: 0, unratedRequests: 0,
      equivalentApiCost: { amount: null, currency: null, quality: 'none', pricedTokenCoverage: 0, partial: false } }) },
    /* ok：输出/缓存读取是真实 0（显 0 而非 —），其余照常 */
    weekly: { instanceId: 'weekly:100-200', status: 'ok', observedFromMs: NOW - 86400e3, observedToMs: NOW, warnings: [], metrics: metrics({
      outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }) },
    /* partial：字段缺失显 —、已有的照给；无评分样本 → 速度 — */
    subscription: { instanceId: 'subscription:100-200', status: 'partial', observedFromMs: NOW - 13 * 86400e3, observedToMs: NOW, warnings: ['unrated_samples'],
      metrics: { requestCount: 7, ratedRequests: 0, unratedRequests: 7, avgOutputTps: null } },
  } });
  let v = T.cur();
  assert.equal(v.selected, 'fiveHour');
  assert.deepEqual([v.fields.total, v.fields.input, v.fields.output, v.fields.cache], ['0', '0', '0', '0'], 'empty：可证零显 0');
  assert.equal(v.fields.calls, '0 次');
  assert.equal(v.fields.tps, '—', 'QUI-D-06：empty 没有速度样本 → —，不是 0 t/s');
  T.select('weekly');
  v = T.cur();
  assert.equal(v.fields.output, '0', 'ok：真实 0 显 0');
  assert.equal(v.fields.cache, '0');
  assert.equal(v.fields.hit, '命中率 0%');
  assert.equal(v.fields.tps, '186.5 t/s');
  assert.equal(v.fields.calls, '128 次');
  T.select('subscription');
  v = T.cur();
  assert.equal(v.fields.total, '—', 'partial：缺失显 —');
  assert.equal(v.fields.input, '—');
  assert.equal(v.fields.tps, '—', '无评分样本 → 速度 —');
  assert.equal(v.fields.calls, '7 次', 'partial 里已有的指标照给');
  assert.equal(v.fields.scope, '本机 · 部分记录');
});

test('v788：订阅周期命中官方块 → 总/入/出/缓存/命中率换官方值并标「官方统计」；缺席逐字节回退本机', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const official = { v: 1, totalTokens: 71750572369, inputTokens: 70000000000, outputTokens: 1750572369,
    cachedInputTokens: 68000000000, uncachedInputTokens: 2000000000, cacheHitRate: 0.9714,
    models: [{ code: 'glm-5.4', name: 'GLM-5.4', totalTokens: 71750572369, inputTokens: 70000000000, outputTokens: 1750572369, cachedInputTokens: 68000000000, uncachedInputTokens: 2000000000 }],
    startMs: NOW - 200 * 86400e3, endMs: NOW, fetchedAtMs: NOW };
  const chip = freshChip(h, ui, muOf(threePeriods(), { officialPlan: official }));
  openTip(h, chip);
  const T = h.window.__zuMuTest;
  respond(h, { periods: {
    fiveHour: { instanceId: 'fiveHour:100-200', status: 'ok', metrics: metrics(), observedFromMs: NOW - 2 * 3600e3, observedToMs: NOW + 3 * 3600e3, warnings: [] },
    weekly: { instanceId: 'weekly:100-200', status: 'ok', metrics: metrics({ totalTokens: 386000000 }), observedFromMs: NOW - 3 * 86400e3, observedToMs: NOW + 4 * 86400e3, warnings: [] },
    subscription: { instanceId: 'subscription:100-200', status: 'ok', metrics: metrics({ totalTokens: 31553000000, inputTokens: 31410000000, outputTokens: 143000000, cacheReadTokens: 30677000000, cacheHitRate: 0.977 }), observedFromMs: NOW - 200 * 86400e3, observedToMs: NOW, warnings: [] },
  } });
  T.select('subscription');
  let v = T.cur();
  assert.equal(v.selected, 'subscription');
  assert.equal(v.fields.total, '717.51亿', '总 Token=官方（非本机 315.53亿）');
  assert.equal(v.fields.input, '700亿');
  assert.equal(v.fields.output, '17.51亿');
  assert.equal(v.fields.cache, '680亿');
  assert.equal(v.fields.hit, '命中率 97.1%', '命中率=官方');
  assert.ok(v.fields.scope.includes('官方统计'), '范围行标官方统计');
  assert.ok(v.fields.tps.includes('t/s') && v.fields.calls.includes('次'), '速度/调用仍为本机口径');
  // 对照：同一回复、帧不带官方块 → 全部本机值
  const h2 = harness(), ui2 = h2.buildComposer('workspace-main', 'sid_main');
  const chip2 = freshChip(h2, ui2, muOf(threePeriods()));
  openTip(h2, chip2);
  const reqs = h2.window.__zusagePluginRequests.filter(r => r.action === 'quota-detail-usage');
  h2.window.__zusagePluginResult(Object.assign({ id: reqs[reqs.length - 1].requestId }, { ok: true, v: 1, sourceId: 'bigmodel', providerId: 'account:bigmodel-individual-coding-plan', generation: 'g1', scope: 'provider-local', asOfMs: NOW, computedAtMs: NOW, cached: false, periods: {
    subscription: { instanceId: 'subscription:100-200', status: 'ok', metrics: metrics({ totalTokens: 31553000000, inputTokens: 31410000000, outputTokens: 143000000, cacheReadTokens: 30677000000, cacheHitRate: 0.977 }), observedFromMs: NOW - 200 * 86400e3, observedToMs: NOW, warnings: [] },
  } }));
  h2.window.__zuMuTest.select('subscription');
  const v2 = h2.window.__zuMuTest.cur();
  assert.equal(v2.fields.total, '315.53亿', '无官方块 → 本机值');
  assert.equal(v2.fields.scope, '供应商本机记录', '范围行无官方标注');
});

test('chip __zuQ 双链接线：浮动卡恒跟随当前来源，provider 一律用 pane 的（旧「浮窗额度来源」键不再把浮窗钉住）', () => {
  const h = harness({ prefs: { 'zusage3.quotaDisplay': 'floating' } }), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(muOf(threePeriods())) }));
  let floats = h.body.children.filter(e => e.classList.contains('zu-quota-float'));
  assert.ok(floats.length, '浮动 chip 挂出');
  const fq = floats[0].__zuQ;
  assert.equal(fq.sourceId, 'bigmodel', '浮动链已有 sourceId');
  assert.equal(fq.sid, 'sid_main', '浮动链接线 sid');
  assert.equal(fq.remote, false);
  assert.equal(fq.provider, 'account:bigmodel-individual-coding-plan', '未固定源：provider=pane 的');
  // 旧版单选「浮窗额度来源」仍迁进供应商列表，但浮窗不固定到它：仍跟随当前来源，请求照发且 providerId 用 pane 的 provider
  const h2 = harness({ prefs: { 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaFloatSource': 'bigmodel' } }), ui2 = h2.buildComposer('workspace-main', 'sid_main');
  h2.inject(); h2.boot(); h2.tick();
  h2.window.__zusageUpdate(h2.payload({ quota: quotaPayload(muOf(threePeriods())) }));
  floats = h2.body.children.filter(e => e.classList.contains('zu-quota-float'));
  assert.equal(floats[0].__zuQ.provider, 'account:bigmodel-individual-coding-plan', 'provider 用 pane 的');
  floats[0].listeners.get('mouseenter')[0].call(floats[0]);
  assert.equal(muReqs(h2).length, 1, '请求照发');
  assert.equal(muReqs(h2)[0].providerId, 'account:bigmodel-individual-coding-plan');
  // pane 换到别的供应商：浮窗跟着换（旧键里的 bigmodel 不再把浮窗钉住），provider 仍是 pane 的 → 请求照发
  const h3 = harness({ prefs: { 'zusage3.quotaDisplay': 'floating', 'zusage3.quotaFloatSource': 'bigmodel' } }), ui3 = h3.buildComposer('workspace-main', 'sid_main');
  h3.inject(); h3.boot(); h3.tick();
  const volc = Object.assign({}, QUOTA_OK, { providerId: 'volcengine-agent-plan', modelUsage: muOf(threePeriods()) });
  h3.window.__zusageUpdate(h3.payload({ provider: 'volcengine-agent-plan', quota: { active: 'bigmodel', byProvider: { 'volcengine-agent-plan': 'volcengine' }, sources: { bigmodel: QUOTA_OK, volcengine: volc } } }));
  floats = h3.body.children.filter(e => e.classList.contains('zu-quota-float'));
  assert.equal(floats[0].__zuQ.sourceId, 'volcengine', '浮窗跟随 pane 当前的供应商');
  assert.equal(floats[0].__zuQ.provider, 'volcengine-agent-plan', 'provider=pane 的');
  floats[0].listeners.get('mouseenter')[0].call(floats[0]);
  assert.equal(muReqs(h3).length, 1, '请求照发');
  assert.equal(muReqs(h3)[0].providerId, 'volcengine-agent-plan');
});

/* ---------- v792：指针离开后浮层不留悬挂（数据刷新重画不得复活 / 不可交互壳离开也要关） ---------- */
test('v792：指针离开锚点后，额度帧刷新重画不取消待定的离开隐藏（浮层不留悬挂）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  respond(h);
  chip.listeners.get('mouseleave')[0].call(chip);   // 指针离开锚点：武装 260ms 延迟关
  assert.equal(tip.style.display, 'block', '延迟关未到点');
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(muOf(threePeriods())) }));   // 额度帧刷新 → 「悬停中数据刷新」重画
  h.pumpTimers(300);
  assert.equal(tip.style.display, 'none', '刷新重画不得取消离开隐藏（修复前：浮层一直悬挂）');
});

test('v792：指针/焦点真正回到锚点才取消待定的离开隐藏（保活链不退化）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  respond(h);
  chip.listeners.get('mouseleave')[0].call(chip);
  openTip(h, chip);   // 指针回到芯片（mouseenter）
  h.pumpTimers(300);
  assert.equal(tip.style.display, 'block', '真回到锚点：排程取消，浮层保持');
  chip.listeners.get('mouseleave')[0].call(chip);
  chip.listeners.get('focus')[0].call(chip);   // 焦点回到芯片
  h.pumpTimers(300);
  assert.equal(tip.style.display, 'block', '焦点回锚点同样取消排程');
});

test('v792：mu 壳在不可交互帧（本机消费不可用）下，指针离开浮层也要关', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  respond(h);
  chip.listeners.get('mouseleave')[0].call(chip);   // 指针离开锚点
  tip.listeners.get('mouseenter')[0].call(tip);     // 走进浮层：取消排程
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(muOf(threePeriods(), { statsAvailable: false })) }));   // 帧变不可交互
  assert.equal(tip.style.display, 'block');
  assert.equal(h.window.__zuMuTest.interactiveOpen(), false, '帧已不可交互');
  tip.listeners.get('mouseleave')[0].call(tip);     // 指针离开浮层
  h.pumpTimers(150);
  assert.equal(tip.style.display, 'none', '不可交互的 mu 壳离开也要关（修复前：一直悬挂）');
});

/* ---------- v793 倒计时：纯函数档位与边界、过期/expires 语义、多窗口独立、调度器不泄漏 ---------- */
function quotaWithWins(mu, wins, extra) {
  const q = quotaPayload(mu);
  q.sources.bigmodel.windows = wins;
  if (extra) Object.assign(q.sources.bigmodel, extra);
  return q;
}
function win(pct, resetsAt, extra) {
  return Object.assign({ percent: pct, resetsAt: resetsAt, used: 4.2, total: 12, remaining: 7.8, currency: 'USD', details: [] }, extra || {});
}
function openWithQuota(h, ui, quota) {
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota }));
  const chip = h.chipOf(ui.wrap);
  const tip = openTip(h, chip);
  return { chip, tip, T: h.window.__zuMuTest };
}

test('v793 倒计时纯函数：档位格式、整除不显 0、59/60 秒与 1 小时边界、到点/过去/无效', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  openTip(h, freshChip(h, ui, muOf(threePeriods())));
  const cd = h.window.__zuMuTest.countdown;
  const S = 1000, M = 60e3, H = 3600e3, D = 86400e3;
  assert.equal(cd(NOW + 12 * D + 8 * H, NOW).text, '12天8小时', '超过 7 天');
  assert.equal(cd(NOW + 3 * D + 6 * H, NOW).text, '3天6小时', '1～7 天');
  assert.equal(cd(NOW + 3 * D, NOW).text, '3天', '整天不显 0小时');
  assert.equal(cd(NOW + H + 46 * M, NOW).text, '1小时46分', '1～24 小时');
  assert.equal(cd(NOW + H, NOW).text, '1小时', '整小时不显 0分');
  assert.equal(cd(NOW + 23 * H + 59 * M, NOW).text, '23小时59分');
  assert.equal(cd(NOW + 26 * M, NOW).text, '26分', '1～59 分钟');
  assert.equal(cd(NOW + 59 * S, NOW).text, '59秒', '59 秒边界');
  assert.equal(cd(NOW + 60 * S, NOW).text, '1分', '60 秒进位到分（不显 0分）');
  assert.equal(cd(NOW + 1, NOW).text, '1秒', '不足 1 秒按 1 秒（不显 0）');
  assert.equal(cd(NOW + H - 1, NOW).text, '59分', '1 小时边界：差 1ms 仍按分档');
  assert.equal(cd(NOW, NOW).kind, 'due', '倒计时为零');
  assert.equal(cd(NOW - 5000, NOW).kind, 'due', '重置时间已过去');
  assert.equal(cd(null, NOW).kind, 'none', '缺失时间');
  assert.equal(cd(NaN, NOW).kind, 'none', '无效时间');
  assert.equal(cd('2026-01-01', NOW).kind, 'none', '非数字不隐式解析');
  assert.equal(cd(NOW + H + 46 * M, NOW, true).text, '1h 46m', '英文');
  assert.equal(cd(NOW + 12 * D + 8 * H, NOW, true).text, '12d 8h');
  assert.equal(cd(NOW + 42 * S, NOW, true).text, '42s');
  assert.equal(cd(NOW + 26 * M + 30 * S, NOW).nextMs, 30 * S, '分档下一次变化=到下一分钟边界');
  assert.equal(cd(NOW + 42 * S + 500, NOW).nextMs, 500, '秒档下一次变化=到下一秒边界');
});

test('v793 时间解析：数字毫秒原样、字符串直解优先（亚秒不丢）、直解失败才走 qTimeS 归一化兜底', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  openTip(h, freshChip(h, ui, muOf(threePeriods())));
  const P = h.window.__zuMuTest.parseTime;
  assert.equal(P(1765413130000), 1765413130000, '数字毫秒原样');
  assert.equal(P('2026-12-14T18:11:18+08:00'), Date.parse('2026-12-14T18:11:18+08:00'), '带时区字符串');
  assert.equal(P('2026-12-14 18:11:18'), Date.parse('2026-12-14 18:11:18'), '本地字符串');
  /* 亚秒串锁「直解优先」：直解保住 123ms；若走「qTimeS 格式化再反解」会掉到 .000（审查 MINOR-5 的回归锁） */
  assert.equal(P('2025-12-11 11:32:05.123'), 1765423925123, '亚秒串直解保毫秒（不走格式化反解兜底）');
  assert.equal(P('not-a-time'), null);
  assert.equal(P(''), null);
  assert.equal(P(null), null);
  assert.equal(P(NaN), null);
});

test('v793 绝对时间三档：同日「今日」、同年 MM-DD HH:mm:ss、跨年带年份', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  openTip(h, freshChip(h, ui, muOf(threePeriods())));
  const tiers = h.window.__zuMuTest.timeTiers;
  const sameDay = tiers(NOW + 3 * 3600e3, NOW, false);
  assert.equal(sameDay.full, '2025-12-11 11:32:10');
  assert.equal(sameDay.short, '12-11 11:32:10');
  assert.equal(sameDay.today, '今日 11:32:10');
  const otherDay = tiers(NOW + 3 * 86400e3, NOW, false);
  assert.equal(otherDay.today, otherDay.short, '跨日不显「今日」');
  const crossYear = tiers(Date.parse('2027-01-02T08:00:00+08:00'), NOW, false);
  assert.equal(crossYear.short, crossYear.full, '跨年带年份（short 回退 full）');
  assert.equal(tiers(NOW + 3 * 3600e3, NOW, true).today, 'Today 11:32:10');
});

test('v793：过期快照不给精确倒计时（标「上次查询」并保留最后一次官方重置时间）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const q = quotaWithWins(muOf(threePeriods()), { fiveHour: win(73, NOW + 3 * 3600e3) }, { stale: true });
  const { T } = openWithQuota(h, ui, q);
  T.setNow(NOW);
  h.window.__zusageUpdate(h.payload({ quota: q }));
  const v = T.cur();
  assert.equal(v.wins[0].countdownStatus, 'stale');
  assert.equal(v.fields['wcd-fiveHour'], '', '过期不给精确倒计时');
  assert.equal(v.fields['wcdl-fiveHour'], '上次查询', '明确标来源');
  assert.equal(v.fields['wrtf-fiveHour'], '2025-12-11 11:32:10', '保留最后一次官方重置时间');
});

test('v793：expires 窗口写「距到期」不写「距重置」', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const q = quotaWithWins(muOf(threePeriods()), { fiveHour: win(73, NOW + 3 * 3600e3), weekly: win(42, NOW + 3 * 86400e3, { expires: true }) });
  const { T } = openWithQuota(h, ui, q);
  T.setNow(NOW);
  h.window.__zusageUpdate(h.payload({ quota: q }));
  const v = T.cur();
  assert.equal(v.wins[1].resetKind, 'expires');
  assert.equal(v.fields['wcdl-weekly'], '距到期');
  assert.equal(v.fields['wcd-weekly'], '3天');
  assert.equal(v.fields['wcdl-fiveHour'], '距重置', '普通窗口仍是「距重置」');
});

test('v793：多窗口各自用自身 resetsAt（互不串用）；无有效重置时间的窗口不渲染倒计时区', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const q = quotaWithWins(muOf(threePeriods()), {
    fiveHour: win(73, NOW + 90 * 60e3), weekly: win(42, NOW + 5 * 86400e3), monthly: win(28, null)
  });
  const { T, tip } = openWithQuota(h, ui, q);
  T.setNow(NOW);
  h.window.__zusageUpdate(h.payload({ quota: q }));
  const v = T.cur();
  assert.equal(v.fields['wcd-fiveHour'], '1小时30分');
  assert.equal(v.fields['wcd-weekly'], '5天');
  assert.equal(v.wins[2].resetAtMs, null);
  assert.equal(v.wins[2].countdownStatus, 'none');
  assert.equal(v.fields['wcd-monthly'], undefined, '无重置时间不进倒计时补丁面');
  assert.ok(!/data-qi-f="wcd-monthly"/.test(tip.innerHTML), '无重置时间不渲染倒计时节点');
});

test('v793 调度器：单一定时器（重入不叠加）、关闭即停、全部到点即停、回退 legacy 即停、推进零请求且不改结构签名', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const armed = [];
  const origSet = h.sandbox.setTimeout, origClear = h.sandbox.clearTimeout;
  h.sandbox.setTimeout = function (fn, ms) { const id = origSet(fn, ms); armed.push({ id: id, ms: ms, fn: fn, cleared: false }); return id; };
  h.sandbox.clearTimeout = function (id) { const e = armed.find(x => x.id === id); if (e) e.cleared = true; return origClear(id); };
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  const T = h.window.__zuMuTest;
  T.setNow(NOW);
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(muOf(threePeriods())) }));
  const id1 = T.cdTimer();
  assert.ok(id1, '打开即排倒计时定时器');
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(muOf(threePeriods())) }));   // 刷新重画＝重入
  const id2 = T.cdTimer();
  assert.ok(id2 && id2 !== id1, '重画后重新排程');
  assert.equal(armed.find(x => x.id === id1).cleared, true, '旧定时器已清（不叠加）');
  /* 推进（时钟前进/休眠唤醒）：只改文本、不发请求、结构签名不变（不重建 DOM） */
  const structBefore = T.cur().struct;
  const reqsBefore = h.window.__zusagePluginRequests.length;
  T.setNow(NOW + 61 * 1000);
  T.cdArm();
  assert.equal(T.cur().fields['wcd-fiveHour'], '2小时58分', '按真实时间重算');
  assert.equal(T.cur().struct, structBefore, '倒计时变化不改结构签名');
  assert.equal(h.window.__zusagePluginRequests.length, reqsBefore, '倒计时推进零请求');
  /* 真回调链（审查 MINOR-4）：驱动真实 tick 回调——续排下一个、文本推进、零请求 */
  const idT = T.cdTimer();
  const armedT = armed.find(x => x.id === idT);
  assert.ok(armedT && typeof armedT.fn === 'function', '在途定时器带真实回调');
  T.setNow(NOW + 2 * 3600e3 + 5 * 60000);
  armedT.fn();
  const idT2 = T.cdTimer();
  assert.ok(idT2 && idT2 !== idT, 'tick 续排下一个单次定时器（单槽：cdTimer 恒为最新一个）');
  assert.equal(T.cur().fields['wcd-fiveHour'], '55分', 'tick 按当前时钟推进文本');
  assert.equal(h.window.__zusagePluginRequests.length, reqsBefore, 'tick 零请求');
  /* tick 内全部到点 → 停表（weekly NOW+3d、monthly NOW+20d 全部越过） */
  T.setNow(NOW + 21 * 86400e3);
  armed.find(x => x.id === idT2).fn();
  assert.equal(T.cdTimer(), 0, 'tick 内全部到点 → 停表');
  /* 关闭即停 */
  chip.listeners.get('blur')[0].call(chip);
  assert.equal(tip.style.display, 'none');
  assert.equal(T.cdTimer(), 0, '关闭后倒计时定时器已清');
  /* 全部到点 → 不排定时器，文案中性 */
  const h2 = harness(), ui2 = h2.buildComposer('workspace-main', 'sid_main');
  const q2 = quotaWithWins(muOf(threePeriods()), { fiveHour: win(73, NOW - 1000) });
  const r2 = openWithQuota(h2, ui2, q2);
  r2.T.setNow(NOW);
  h2.window.__zusageUpdate(h2.payload({ quota: q2 }));
  assert.equal(r2.T.cdTimer(), 0, '全部到点 → 不排定时器');
  assert.equal(r2.T.cur().fields['wcd-fiveHour'], '等待额度刷新');
  /* 回退 legacy 布局即停 */
  const h3 = harness(), ui3 = h3.buildComposer('workspace-main', 'sid_main');
  const chip3 = freshChip(h3, ui3, muOf(threePeriods()));
  openTip(h3, chip3);
  const T3 = h3.window.__zuMuTest;
  T3.setNow(NOW);   // 夹具重置时刻按冻结时钟才在将来（真实时钟下已到点 → 不排程，属预期）
  h3.window.__zusageUpdate(h3.payload({ quota: quotaPayload(muOf(threePeriods())) }));
  assert.ok(T3.cdTimer(), 'mu 壳在场且有未到点窗口时已排程');
  h3.window.__zusageUpdate(h3.payload({ quota: quotaPayload(null) }));   // 帧无 modelUsage → legacy
  assert.equal(T3.cdTimer(), 0, '回退 legacy 即停');
});

test('v793 调度器：锚点销毁或浮层壳被摘除即停表（不留后台任务）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const chip = freshChip(h, ui, muOf(threePeriods()));
  const tip = openTip(h, chip);
  const T = h.window.__zuMuTest;
  T.setNow(NOW);
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(muOf(threePeriods())) }));
  assert.ok(T.cdTimer(), '已排程');
  const anchor = T.cur().el;
  assert.ok(anchor, '视图带锚点');
  anchor.isConnected = false;   // 锚点从文档摘除（不经过 hide）
  T.cdArm();
  assert.equal(T.cdTimer(), 0, '锚点销毁 → 停表');
  anchor.isConnected = true;
  T.cdArm();
  assert.ok(T.cdTimer(), '锚点恢复 → 重新排程');
  tip.isConnected = false;   // 壳被摘除（实例销毁）
  T.cdArm();
  assert.equal(T.cdTimer(), 0, '浮层壳摘除 → 停表');
});

test('v793 调度器：打开期间跨过重置时刻 → 文案转中性且「距重置」标签同步撤掉', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const q = quotaWithWins(muOf(threePeriods()), { fiveHour: win(73, NOW + 2000) });
  const r = openWithQuota(h, ui, q);
  r.T.setNow(NOW);
  h.window.__zusageUpdate(h.payload({ quota: q }));
  assert.equal(r.T.cur().fields['wcdl-fiveHour'], '距重置', '到点前带标签');
  assert.equal(r.T.cur().fields['wcd-fiveHour'], '2秒', '不足 60 秒按秒显示');
  r.T.setNow(NOW + 3000);   // 打开期间跨过重置时刻
  r.T.cdArm();
  assert.equal(r.T.cur().fields['wcd-fiveHour'], '等待额度刷新', '到点给中性文案');
  assert.equal(r.T.cur().fields['wcdl-fiveHour'], '', '到点撤掉「距重置」标签（不读成「距重置 等待额度刷新」）');
  assert.equal(r.T.cdTimer(), 0, '全部到点 → 不再排程');
  assert.match(r.tip.style.top || '', /-?\d+px$/, '翻转后重摆执行无异常（style.top 仍为合法 px，审查 MINOR-1 接线）');
});

test('v793 调度器：状态变化检测助手＋回执补丁路径的到点翻转（审查 R2-MINOR2）', () => {
  const h = harness(), ui = h.buildComposer('workspace-main', 'sid_main');
  const q = quotaWithWins(muOf(threePeriods()), { fiveHour: win(73, NOW + 60 * 1000) });
  const r = openWithQuota(h, ui, q);
  const T = r.T;
  T.setNow(NOW);
  h.window.__zusageUpdate(h.payload({ quota: q }));
  assert.ok(T.cdTimer(), '已排程');
  assert.equal(T.cur().fields['wcdl-fiveHour'], '距重置');
  const okView = T.cur();
  /* 助手直断：同键窗口状态变化判真；相同或缺旧视图判假 */
  assert.equal(T.statusChanged(okView, { wins: [{ key: 'fiveHour', countdownStatus: 'ok' }] }), false, '状态相同判假');
  assert.equal(T.statusChanged(okView, { wins: [{ key: 'fiveHour', countdownStatus: 'due' }] }), true, 'ok→due 判真');
  assert.equal(T.statusChanged(null, { wins: [] }), false, '缺旧视图判假');
  /* 回执补丁路径全链：回执落地 → fresh 视图按当前时钟构建即 due → 补丁翻文本，重摆经 zuTipPlace 同式执行 */
  T.setNow(NOW + 61 * 1000);
  respond(h);
  assert.equal(T.cur().fields['wcd-fiveHour'], '等待额度刷新', '回执构建的视图按当前时钟已到点');
  assert.equal(T.cur().fields['wcdl-fiveHour'], '', '标签同步撤掉');
  assert.match(r.tip.style.top || '', /-?\d+px$/, '补丁路径重摆执行无异常');
});

/* ---------- issue 1117：周窗配速线（7 段刻度＋「现在」竖线；只用周期描述符的起止边界，不引入分日用量） ---------- */
const W7_START = NOW - 34 * 3600e3;   // 周窗起点＝冻结时钟前 34h：7 天窗已过 34/168＝20.238%，落在第 2 段
const W7_END = W7_START + 7 * 86400e3;
function weekly7(extra) {   // bigmodel 口径：resetAt−7d 的滚动 7 天 confirmed 固定窗
  return period('weekly', Object.assign({ kind: 'fixedWindow', startAtMs: W7_START, endAtMs: W7_END, resetAtMs: W7_END }, extra || {}));
}
const WINS_7 = { fiveHour: win(73, NOW + 3 * 3600e3), weekly: win(42, W7_END) };
const MU_NO_WEEKLY = muOf([period('fiveHour'), period('subscription', { kind: 'subscription' })]);
function open1117(quota, prefs) {   // 先开一次（装挂钩）→ 冻结时钟 → 推目标帧：周窗行从无到有 → 结构签名变 → innerHTML 按冻结时钟重建
  const h = harness(prefs ? { prefs } : undefined), ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload({ quota: quotaPayload(MU_NO_WEEKLY) }));
  const chip = h.chipOf(ui.wrap);
  const tip = openTip(h, chip);
  const T = h.window.__zuMuTest;
  T.setNow(NOW);
  h.window.__zusageUpdate(h.payload({ quota }));
  return { h, chip, tip, T, v: T.cur() };
}

test('issue 1117：周窗 confirmed 固定窗画配速线——7 段刻度＋「现在」竖线（位置＝已过时间占比）、title 给段位与快慢；5 小时窗不画', () => {
  const r = open1117(quotaWithWins(muOf([period('fiveHour'), weekly7(), period('subscription', { kind: 'subscription' })]), WINS_7));
  const p = r.T.pace(weekly7(), NOW);
  assert.ok(Math.abs(p.pct - 34 / 168 * 100) < 1e-9, '已过占比＝34h/168h');
  assert.equal(p.dayIdx, 1, '落在第 2 段（0 起）');
  assert.equal(r.v.paces.weekly, '20.2%', '线位置＝已过时间占比（0.1% 精度）');
  assert.equal(r.v.titles['pace-weekly'], '竖线＝当前时间位置：第 2/7 天，窗口已过 20% · 已用 42%，比匀速快');
  assert.equal(r.v.paces.fiveHour, undefined, '5 小时窗不画线');
  assert.equal(r.v.winByKey.weekly.pace.dayIdx, 1, '视图行带 pace');
  const html = r.tip.innerHTML;
  assert.equal((html.match(/data-qi-pace="/g) || []).length, 1, '线元素恰 1 个');
  assert.ok(/class="qt-mu-track qt-mu-track-pace" data-qi-ttl="pace-weekly" title="[^"]*比匀速快"><span class="qt-mu-fill" data-qi-fill="weekly" style="width:42%"><\/span><span class="qt-mu-pace" data-qi-pace="weekly" aria-hidden="true" style="left:20\.2%"><\/span><\/span>/.test(html),
    '周条＝刻度槽（title 挂槽）＋填充＋竖线（线在填充之上）');
  assert.ok(/<span class="qt-mu-track"><span class="qt-mu-fill qt-mu-high" data-qi-fill="fiveHour" style="width:73%"><\/span><\/span>/.test(html), '5 小时条逐字节不变');
  assert.ok(/\.qt-mu-track\.qt-mu-track-pace\{position:relative;overflow:visible\}/.test(html), '配速槽放开 overflow（刻度探出槽外）');
  assert.ok(/linear-gradient\(90deg,transparent calc\(14\.2857% - \.5px\)/.test(html) && /calc\(85\.7143% \+ \.5px\)/.test(html), '分隔线画在 k/7（k=1..6）');
});

test('issue 1117：近似周窗（recent7d 回退）、无周期描述符、已到期等刷新、无百分比的周窗都不画线；边界缺失/非法即 null', () => {
  const approx = period('recent7d', { quotaWindowKey: 'weekly', link: 'approximate', kind: 'localRange' });
  let r = open1117(quotaWithWins(muOf([period('fiveHour'), approx]), WINS_7));
  assert.equal(r.v.winByKey.weekly.link.id, 'recent7d', '前提：周行确实关联到近似周期');
  assert.equal(r.v.paces.weekly, undefined, '近似周窗不画线');
  assert.ok(!/data-qi-pace=|class="qt-mu-track qt-mu-track-pace"/.test(r.tip.innerHTML), '无线元素、无刻度槽（CSS 里的规则恒在，只认标记属性与槽类名）');
  assert.ok(/class="qt-mu-track"><span class="qt-mu-fill" data-qi-fill="weekly" style="width:42%"><\/span><\/span>/.test(r.tip.innerHTML), '周条仍是普通一长条');
  r = open1117(quotaWithWins(MU_NO_WEEKLY, WINS_7));
  assert.equal(r.v.paces.weekly, undefined, '无周期描述符的周窗不画线');
  r = open1117(quotaWithWins(muOf([period('fiveHour'), weekly7({ available: false, reason: 'awaiting_refresh' })]), WINS_7));
  assert.equal(r.v.paces.weekly, undefined, '已到期等刷新的窗不画线');
  r = open1117(quotaWithWins(muOf([period('fiveHour'), weekly7()]), { fiveHour: WINS_7.fiveHour, weekly: { resetsAt: W7_END, details: [] } }));
  assert.equal(r.v.paces.weekly, undefined, '无百分比的周窗无条可画，也不画线');
  assert.equal(r.T.pace(null, NOW), null, '无描述符');
  assert.equal(r.T.pace(weekly7({ startAtMs: undefined }), NOW), null, '缺起点');
  assert.equal(r.T.pace(weekly7({ endAtMs: W7_START }), NOW), null, '终点不晚于起点');
  assert.equal(r.T.pace(weekly7({ endAtMs: NaN }), NOW), null, '边界非有限数');
});

test('issue 1117：剩余口径下线＝匀速应有的剩余（100−已过），快慢判定仍按原始已用；时钟推进只补 left 不改签名；越过窗界钳两端', () => {
  const mu = muOf([period('fiveHour'), weekly7(), period('subscription', { kind: 'subscription' })]);
  const quota = quotaWithWins(mu, WINS_7);
  const push = (r) => { r.h.window.__zusageUpdate(r.h.payload({ quota })); return r.T.cur(); };
  let r = open1117(quota, { 'zusage3.quotaRemain': '1' });
  assert.equal(r.v.rem, true, '前提：剩余口径');
  assert.equal(r.v.paces.weekly, '79.8%', '线在「匀速应有的剩余」处');
  assert.equal(r.v.titles['pace-weekly'], '竖线＝当前时间位置：第 2/7 天，窗口已过 20% · 已用 42%，比匀速快', '快慢按原始已用判，不随显示口径变');
  const s1 = r.v.struct;
  r.T.setNow(NOW + 50 * 3600e3);   // 已过 84h＝50%
  let v = push(r);
  assert.equal(v.struct, s1, '线位置不进结构签名（不重建 DOM）');
  assert.equal(v.paces.weekly, '50%', '剩余口径：100−50');
  r.T.setNow(NOW + 30 * 86400e3);   // 早已过重置点而快照未刷新
  assert.equal(push(r).paces.weekly, '0%', '越过终点钳在 0（剩余口径）');
  r.T.setNow(NOW - 30 * 86400e3);   // 早于起点（防御）
  assert.equal(push(r).paces.weekly, '100%', '早于起点钳在 100');
  r = open1117(quota);   // 已用口径
  assert.equal(r.v.paces.weekly, '20.2%');
  r.T.setNow(NOW + 30 * 86400e3);
  assert.equal(push(r).paces.weekly, '100%', '越过终点钳在 100（已用口径）');
  r.T.setNow(NOW - 30 * 86400e3);
  v = push(r);
  assert.equal(v.paces.weekly, '0%', '早于起点钳在 0');
  assert.equal(v.winByKey.weekly.pace.dayIdx, 0, '段位钳在第 1 段');
});

test('issue 1117：快慢判定带 2pp 容差（贴线显「持平」）；英文文案；title 无百分比时只给位置', () => {
  const mk = (pct) => quotaWithWins(muOf([period('fiveHour'), weekly7()]), { fiveHour: WINS_7.fiveHour, weekly: win(pct, W7_END) });
  let r = open1117(mk(21));   // 已过 20.2%：差 0.8pp
  assert.match(r.v.titles['pace-weekly'], /已用 21%，与匀速持平$/, '差在容差内显持平');
  r = open1117(mk(10));
  assert.match(r.v.titles['pace-weekly'], /已用 10%，比匀速慢$/);
  r.h.window.quotaTest.state().lang = 'en';
  r.h.window.__zusageUpdate(r.h.payload({ quota: mk(42) }));
  assert.equal(r.T.cur().titles['pace-weekly'], 'Line = now: day 2/7, 20% of the window elapsed · 42% used, ahead of even pace');
  assert.equal(r.T.paceTitle(r.T.pace(weekly7(), NOW), 15, true), 'Line = now: day 2/7, 20% of the window elapsed · 15% used, behind even pace');
  assert.equal(r.T.paceTitle(r.T.pace(weekly7(), NOW), 21, true), 'Line = now: day 2/7, 20% of the window elapsed · 21% used, on even pace');
  assert.equal(r.T.paceTitle(r.T.pace(weekly7(), NOW), null, false), '竖线＝当前时间位置：第 2/7 天，窗口已过 20%');
});

test('issue 1117：线在不在进结构签名——描述符同实例仅边界失效时线消失且触发重建（位置变化不触发，见上例）', () => {
  let r = open1117(quotaWithWins(muOf([period('fiveHour'), weekly7()]), WINS_7));
  const s0 = r.v.struct;
  assert.ok(/data-qi-pace="weekly"/.test(r.tip.innerHTML), '前提：线在场');
  r.h.window.__zusageUpdate(r.h.payload({ quota: quotaWithWins(muOf([period('fiveHour'), weekly7({ startAtMs: undefined })]), WINS_7) }));
  const v = r.T.cur();
  assert.equal(v.winByKey.weekly.link.instanceId, weekly7().instanceId, '前提：周期 id/实例/链接/窗口键四项都没变');
  assert.notEqual(v.struct, s0, '「有无线」翻转 → 签名变');
  assert.ok(!/data-qi-pace=|class="qt-mu-track qt-mu-track-pace"/.test(r.tip.innerHTML), '线元素随重建消失');
});

test('issue 1117：倒计时 tick 同一拍重算配速线位置与说明（视图模型侧；DOM 侧 left／title 同步由真浏览器用例锁）；已过百分比四舍五入', () => {
  const r = open1117(quotaWithWins(muOf([period('fiveHour'), weekly7(), period('subscription', { kind: 'subscription' })]), WINS_7));
  assert.ok(r.T.cdTimer(), '前提：倒计时已排程');
  assert.equal(r.v.paces.weekly, '20.2%');
  r.T.setNow(NOW + 50 * 3600e3);   // 已过 84h＝50%，落在第 4 段；周窗剩 84h
  r.T.cdArm();
  const v = r.T.cur();
  assert.equal(v.fields['wcd-weekly'], '3天12小时', '前提：倒计时同一拍在走');
  assert.equal(v.paces.weekly, '50%', 'tick 后线位置随时钟推进');
  assert.equal(v.titles['pace-weekly'], '竖线＝当前时间位置：第 4/7 天，窗口已过 50% · 已用 42%，比匀速慢', 'tick 后说明同步');
  assert.equal(v.winByKey.weekly.pace.dayIdx, 3, '视图行的 pace 对象同步刷新');
  assert.equal(v.struct, r.v.struct, '推进不改结构签名');
  assert.equal(r.T.paceTitle({ pct: 67.6, dayIdx: 4 }, 42, false), '竖线＝当前时间位置：第 5/7 天，窗口已过 68% · 已用 42%，比匀速慢', '已过百分比四舍五入：67.6→68');
  assert.equal(r.T.paceTitle({ pct: 67.4, dayIdx: 4 }, 42, false), '竖线＝当前时间位置：第 5/7 天，窗口已过 67% · 已用 42%，比匀速慢', '67.4→67');
  const r2 = open1117(quotaWithWins(muOf([period('fiveHour'), weekly7()]), WINS_7), { 'zusage3.quotaRemain': '1' });   // 剩余口径：tick 同样按 100−已过 推进（已过 64h＝38.1% → 线在 61.9%）
  r2.T.setNow(NOW + 30 * 3600e3);
  r2.T.cdArm();
  assert.equal(r2.T.cur().paces.weekly, '61.9%', '剩余口径下 tick 推进到 100−38.1');
  /* 容差边界：(2,3] 区间必须判快／慢（容差常量被改大即红） */
  assert.equal(r.T.paceTitle({ pct: 65, dayIdx: 0 }, 67.6, false), '竖线＝当前时间位置：第 1/7 天，窗口已过 65% · 已用 68%，比匀速快', '差 2.6pp → 比匀速快');
  assert.equal(r.T.paceTitle({ pct: 65, dayIdx: 0 }, 62.5, false), '竖线＝当前时间位置：第 1/7 天，窗口已过 65% · 已用 63%，比匀速慢', '差 −2.5pp → 比匀速慢');
  /* 倒计时文本不变、只有线位置跨 0.1% 周界的拍：视图模型照样推进（DOM 侧 changed 由配速写回驱动，见真浏览器用例）。
   * 窗口取 [−33h20m, +134h40m]：已过 2000/10080＝19.8%，推进 20 分钟后 2020/10080＝20.0%，剩余 134h20m 仍显「5天14小时」 */
  const w7bEnd = NOW + (134 * 60 + 40) * 60000;
  const r3 = open1117(quotaWithWins(muOf([period('fiveHour'), weekly7({ startAtMs: w7bEnd - 7 * 86400e3, endAtMs: w7bEnd, resetAtMs: w7bEnd })]),
    { fiveHour: WINS_7.fiveHour, weekly: win(42, w7bEnd) }));
  assert.equal(r3.v.paces.weekly, '19.8%', '前提：初始线位');
  assert.equal(r3.v.fields['wcd-weekly'], '5天14小时', '前提：初始倒计时');
  r3.T.setNow(NOW + 20 * 60000);
  r3.T.cdArm();
  assert.equal(r3.T.cur().fields['wcd-weekly'], '5天14小时', '前提：这一拍倒计时文本未变');
  assert.equal(r3.T.cur().paces.weekly, '20%', '文本未变的一拍，线位置仍推进（Math.round(200.4)/10＝20，串作 "20%"）');
});
