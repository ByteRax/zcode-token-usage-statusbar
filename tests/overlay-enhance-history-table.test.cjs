const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/overlay/01-git-and-doc-tooltips.js'), 'utf8');
const start = source.indexOf('/* 查看全部历史：套餐源 id → 显示名');
const end = source.indexOf('/* ---------- v202 预估费用说明小气泡');
assert.ok(start > 0 && end > start, 'slice anchors');
const slice = source.slice(start, end);

function elStub(env) {
  return {
    style: {}, className: '', _html: '',
    set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; },
    get clientWidth() { return env.width; },
    appendChild() {}, addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; }
  };
}
function harness(records, opts = {}) {
  const env = { width: opts.width || 1200 };
  const requests = [];
  const winListeners = { add: [], remove: [] };
  const docListeners = { add: [], remove: [] };
  let confirms = opts.confirm !== false;
  const confirmCalls = [];
  const clip = { texts: [] };
  const enhanceTip = elStub(env);
  const ctx = {
    L: zh => zh,
    EH_ICON: { history: '<i>h</i>', close: '<i>x</i>', search: '<i>s</i>', trash: '<i>t</i>', copy: '<i>c</i>', check: '<i>ok</i>', doc: '<i>d</i>', spark: '<i>p</i>', empty: '<i>e</i>', gear: '<i>g</i>' },
    state: {},
    enhanceTip,
    /* v417 起：panel/gear/activateSettingsSec 是 spawnInstance 闭包私有，切片内不再有裸引用——
     * 曾在 ctx 注入同名桩掩盖真实页面 ReferenceError（设置按钮静默失效），桩已撤。 */
    /* 悬停面板状态在切片起点之前声明（01 分片更靠前处），切片外补桩供 hideEnhanceTip/ehRender 引用 */
    ehHideTimer: 0, ehCache: null, ehError: false, ehLoading: false, ehCacheAt: 0, enhanceTipFor: null,
    document: {
      createElement: () => elStub(env),
      body: { appendChild() {} },
      addEventListener: (t, fn) => docListeners.add.push(t),
      removeEventListener: (t, fn) => docListeners.remove.push(t),
      documentElement: { classList: { contains: () => true } }
    },
    window: {
      innerWidth: 1400,
      addEventListener: (t, fn) => winListeners.add.push(t),
      removeEventListener: (t, fn) => winListeners.remove.push(t)
    },
    navigator: { clipboard: { writeText: t => { clip.texts.push(t); return Promise.resolve(); } } },
    setTimeout: () => 0, clearTimeout() {},
    pluginRequest: (name, opts2, done) => { requests.push({ name, opts: opts2, done }); if (done && name === 'enhance-history-list' && opts.autoReply !== false) done({ ok: true, records, total: records.length }); }
  };
  vm.runInNewContext(slice + '\nfunction openFull() { openEnhanceHistoryFull(); }\nfunction closeFull() { closeEnhanceHistoryFull(); }', ctx);
  /* 切片内 function zuConfirm 声明会覆盖运行前赋的桩（声明提升），必须在 run 后覆写 */
  ctx.zuConfirm = (t, d, okText, onOk) => { confirmCalls.push({ t, d, okText, onOk }); if (confirms) onOk(); };
  ctx.openFull();
  return { ctx, requests, winListeners, docListeners, clip, confirmCalls, enhanceTip, setConfirm: v => { confirms = v; } };
}
const rec = (id, over = {}) => Object.assign({
  id, source: 'chat', providerName: 'account:bigmodel-start-plan', modelId: 'glm-5.3-flashx',
  originalText: 'orig-' + id, enhancedText: 'enh-' + id,
  usage: { totalTokens: 291 }, createdAt: '2026-11-15T12:00:00.000Z', durationMs: 3100
}, over);

test('single record renders compactly: no pagination footer, header shows total', () => {
  const h = harness([rec('r1')]);
  const html = h.ctx.ehFull._html;
  assert.ok(!html.includes('zu-eh-pagination'), 'single page must not render pagination footer');
  assert.ok(!html.includes('zu-eh-pg-btn'), 'single page must not render page buttons');
  assert.ok(html.includes('共 1 条'));
  assert.ok(html.includes('zu-eh-head-r'), 'actions grouped on the right');
  assert.ok(html.includes('data-close'), 'close button present');
  assert.ok(html.includes('清空记录'));
});

test('21 records render pagination with page count and size selector', () => {
  const recs = Array.from({ length: 21 }, (_, i) => rec('k' + i));
  const h = harness(recs);
  const html = h.ctx.ehFull._html;
  assert.ok(html.includes('zu-eh-pagination'));
  assert.ok(html.includes('第1/2 页'));
  assert.ok(html.includes('data-f="pagesize"'));
});

test('wide panel: colgroup columns match header and data row cells', () => {
  const h = harness([rec('r1')]);
  const html = h.ctx.ehFull._html;
  const colgroup = html.match(/<colgroup>[\s\S]*?<\/colgroup>/);
  assert.ok(colgroup, 'colgroup present');
  assert.equal((colgroup[0].match(/<col /g) || []).length, 10);
  const headRow = html.match(/<tr class="zu-eh-tr-head">[\s\S]*?<\/tr>/)[0];
  assert.equal((headRow.match(/<th /g) || []).length, 10);
  const dataRow = html.match(/<tr class="zu-eh-row"[^]*?<\/tr>/)[0];
  assert.equal((dataRow.match(/<td /g) || []).length, 10);
  assert.ok(dataRow.includes('BigModel Start Plan'), 'friendly plan label in cell');
  assert.ok(dataRow.includes('title="account:bigmodel-start-plan"'), 'raw id kept in title');
});

test('medium panel merges provider/model into one column', () => {
  const h = harness([rec('r1')], { width: 800 });
  const html = h.ctx.ehFull._html;
  assert.ok(html.includes('供应商 / 模型'));
  const colgroup = html.match(/<colgroup>[\s\S]*?<\/colgroup>/)[0];
  assert.equal((colgroup.match(/<col /g) || []).length, 9);
  assert.ok(html.includes('zu-eh-prov-sep'), 'merged cell separates provider and model');
});

test('narrow panel hides summary columns', () => {
  const h = harness([rec('r1')], { width: 600 });
  h.ctx.ehFull.onclick({ target: { closest: sel => (sel === '.zu-eh-row' ? { getAttribute: a => (a === 'data-id' ? 'r1' : null) } : null), stopPropagation() {} } });
  const html = h.ctx.ehFull._html;
  assert.ok(!html.includes('原文摘要'), 'summary headers hidden');
  const colgroup = html.match(/<colgroup>[\s\S]*?<\/colgroup>/)[0];
  assert.equal((colgroup.match(/<col /g) || []).length, 7);
  assert.ok(html.includes('原始提示词'), 'detail keeps full original text');
});

test('non-plan provider id is shown as-is without fabrication', () => {
  const h = harness([rec('r1', { providerName: 'my-relay-box' })]);
  assert.ok(h.ctx.ehFull._html.includes('>my-relay-box<'));
});

test('row click expands exactly one detail row bound to the record id', () => {
  const h = harness([rec('r1'), rec('r2')]);
  const rowStub = { getAttribute: a => (a === 'data-id' ? 'r2' : null) };
  h.ctx.ehFull.onclick({ target: { closest: sel => (sel === '.zu-eh-row' ? rowStub : null) }, stopPropagation() {} });
  const html = h.ctx.ehFull._html;
  assert.equal((html.match(/zu-eh-detail-row/g) || []).length, 1);
  assert.ok(html.includes('orig-r2'), 'detail belongs to clicked id');
  assert.match(html, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/, 'detail shows full time');
});

test('detail copy resolves text by record id, not row position', () => {
  const h = harness([rec('a'), rec('b', { originalText: 'orig-b-full' })]);
  const rowStub = { getAttribute: a => (a === 'data-id' ? 'b' : null) };
  const btn = {
    hasAttribute: a => a === 'data-copy-orig',
    classList: { contains: c => c === 'zu-eh-row-copy' },
    closest: sel => (sel === '.zu-eh-row' ? null : sel === '.zu-eh-detail-row' ? { previousElementSibling: rowStub } : null),
    innerHTML: '<svg/>'
  };
  h.ctx.ehFull.onclick({ target: { closest: s => (s === 'button' ? btn : null) }, stopPropagation() {} });
  assert.deepEqual(h.clip.texts, ['orig-b-full']);
});

test('delete asks for confirmation and sends the record id', () => {
  const h = harness([rec('r1'), rec('r2')]);
  const rowStub = { getAttribute: a => (a === 'data-id' ? 'r2' : null) };
  const btn = {
    hasAttribute: a => a === 'data-del',
    classList: { contains: () => true },
    closest: sel => (sel === '.zu-eh-row' ? rowStub : null),
    innerHTML: ''
  };
  h.setConfirm(false);
  h.ctx.ehFull.onclick({ target: { closest: s => (s === 'button' ? btn : null) }, stopPropagation() {} });
  assert.equal(h.requests.filter(r => r.name === 'enhance-history-delete').length, 0, 'cancel sends nothing');
  assert.equal(h.confirmCalls.length, 1, 'custom confirm dialog opened');
  assert.equal(h.confirmCalls[0].okText, '删除');
  h.setConfirm(true);
  h.ctx.ehFull.onclick({ target: { closest: s => (s === 'button' ? btn : null) }, stopPropagation() {} });
  const del = h.requests.find(r => r.name === 'enhance-history-delete');
  assert.ok(del, 'confirmed delete sends request');
  assert.equal(del.opts.id, 'r2');
  del.done({ ok: true });
  const html = h.ctx.ehFull._html;
  assert.ok(!html.includes('orig-r2'), 'deleted record leaves the table');
  assert.ok(html.includes('orig-r1'), 'remaining record stays without a refetch');
  assert.ok(html.includes('>1<') || html.includes('共 1 条'), 'header count drops to 1');
});
test('failed delete keeps the table intact', () => {
  const h = harness([rec('r1'), rec('r2')]);
  const rowStub = { getAttribute: a => (a === 'data-id' ? 'r2' : null) };
  const btn = {
    hasAttribute: a => a === 'data-del',
    classList: { contains: () => true },
    closest: sel => (sel === '.zu-eh-row' ? rowStub : null),
    innerHTML: ''
  };
  h.ctx.ehFull.onclick({ target: { closest: s => (s === 'button' ? btn : null) }, stopPropagation() {} });
  h.requests.find(r => r.name === 'enhance-history-delete').done({ ok: false });
  assert.ok(h.ctx.ehFull._html.includes('orig-r2'), 'failed delete must not clear the table');
});

test('deleting the last record shows the empty state without pagination', () => {
  const h = harness([rec('only')]);
  const rowStub = { getAttribute: a => (a === 'data-id' ? 'only' : null) };
  const btn = {
    hasAttribute: a => a === 'data-del',
    classList: { contains: () => true },
    closest: sel => (sel === '.zu-eh-row' ? rowStub : null),
    innerHTML: ''
  };
  h.ctx.ehFull.onclick({ target: { closest: s => (s === 'button' ? btn : null) }, stopPropagation() {} });
  h.requests[1].done({ ok: true });
  const html = h.ctx.ehFull._html;
  assert.ok(html.includes('暂无增强历史'));
  assert.ok(!html.includes('zu-eh-pagination'));
});

test('filtering to no matches keeps the compact panel', () => {
  const h = harness([rec('r1')]);
  h.ctx.ehFull.onchange({ target: { hasAttribute: a => a === 'data-f', getAttribute: () => 'source', value: 'test' } });
  const html = h.ctx.ehFull._html;
  assert.ok(html.includes('没有匹配的记录'));
  assert.ok(!html.includes('zu-eh-pagination'));
});

test('resize listener is added on open and removed on close', () => {
  const h = harness([rec('r1')]);
  assert.ok(h.winListeners.add.includes('resize'));
  assert.ok(h.docListeners.add.includes('keydown'));
  h.ctx.closeFull();
  assert.ok(h.winListeners.remove.includes('resize'));
  assert.ok(h.docListeners.remove.includes('keydown'));
});

test('sort header click toggles order and updates aria-sort (th is not a button)', () => {
  const recs = [rec('lo', { usage: { totalTokens: 100 } }), rec('hi', { usage: { totalTokens: 900 } })];
  const h = harness(recs);
  const thStub = {
    hasAttribute: a => a === 'data-sort',
    getAttribute: a => (a === 'data-sort' ? 'totalTokens' : null),
    closest: () => thStub
  };
  h.ctx.ehFull.onclick({ target: { closest: s => (s === '[data-sort]' ? thStub : null) }, stopPropagation() {} });
  let html = h.ctx.ehFull._html;
  assert.match(html, /aria-sort="descending"/, 'first click on a new field sorts descending');
  let first = html.match(/zu-eh-td-num">([^<]+)</);
  assert.equal(first[1], '900', 'descending puts the larger token count first');
  h.ctx.ehFull.onclick({ target: { closest: s => (s === '[data-sort]' ? thStub : null) }, stopPropagation() {} });
  html = h.ctx.ehFull._html;
  assert.match(html, /aria-sort="ascending"/, 'second click toggles to ascending');
  first = html.match(/zu-eh-td-num">([^<]+)</);
  assert.equal(first[1], '100', 'ascending puts the smaller token count first');
});

test('full panel header settings button dispatches via the entry hook recorded at open time', () => {
  const h = harness([rec('r1')]);
  assert.ok(h.ctx.ehFull._html.includes('zu-eh-cfg'), 'settings button present in header');
  assert.ok(h.ctx.ehFull._html.includes('data-ehset'));
  let calls = 0;
  const entry = { isConnected: true, __zuOpenEnhSettings: () => { calls++; } };
  h.ctx.enhanceTipFor = entry;
  h.ctx.openFull();   // 从 tip 打开全量面板：此刻记录入口钩子
  assert.equal(h.ctx.ehFull.__zuOpenEnhSettings, entry.__zuOpenEnhSettings, 'hook recorded at open time');
  assert.equal(h.ctx.enhanceTipFor, null, 'v762 交接：打开全量历史前先关掉最近记录浮层');
  assert.equal(h.enhanceTip.style.display, 'none', 'v762 交接：最近记录浮层已收起');
  h.ctx.enhanceTipFor = null;   // mouseleave 后 tip 已收的真实时序
  const btn = {
    hasAttribute: a => a === 'data-ehset',
    classList: { contains: () => false },
    closest: () => null,
    innerHTML: ''
  };
  h.ctx.ehFull.onclick({ target: { closest: s => (s === 'button' ? btn : null) }, stopPropagation() {} });
  assert.equal(calls, 1, 'entry hook invoked exactly once');
  assert.equal(h.ctx.ehFull.style.display, 'none', 'full panel closes when settings open');
});

test('hover tip settings entry dispatches via the entry hook and hides the tip', () => {
  const h = harness([rec('r1')]);
  let calls = 0;
  h.ctx.enhanceTipFor = { isConnected: true, __zuOpenEnhSettings: () => { calls++; } };
  h.ctx.openEnhanceSettings();
  assert.equal(calls, 1, 'owner instance hook invoked');
  assert.equal(h.enhanceTip.style.display, 'none', 'hover tip hides');
  assert.equal(h.ctx.enhanceTipFor, null, 'tip association cleared');
});

test('v417 回归锁：壳层 openEnhanceSettings 不得直接引用实例闭包私有的 panel/gear/activateSettingsSec', () => {
  /* 真实页面 ReferenceError 被事件分发吞掉而切片 ctx 桩全绿的盲区（v350 起按钮静默失效）——
   * 源码级断言禁止再引入裸引用，分发必须经入口按钮 __zuOpenEnhSettings 钩子。 */
  const fn = source.slice(source.indexOf('function openEnhanceSettings'), source.indexOf('/* ---------- 查看全部历史浮层'));
  assert.ok(fn.includes('__zuOpenEnhSettings'), 'dispatches through the entry hook');
  assert.doesNotMatch(fn, /gear\.click/);
  assert.doesNotMatch(fn, /panel\.classList/);
  assert.doesNotMatch(fn, /activateSettingsSec\(/);
});

test('hover tip footer renders a settings entry', () => {
  const h = harness([rec('r1')]);
  h.ctx.ehRender();
  assert.ok(h.enhanceTip._html.includes('data-ehset'), 'settings entry present in footer');
  assert.ok(h.enhanceTip._html.includes('设置'), 'settings label localized');
});

/* v762（issue #879）：关闭钮与稳定壳层。头/尾/关闭钮带 data-zu-key（zuHtmlSync 按键配对，
 * 内容变化时原地更新而不整面板重建——避免 mousedown 与 click 之间把按钮拆掉）。 */
test('v762: recent tip renders a close button with bilingual title/aria-label and keyed stable shell', () => {
  const h = harness([rec('r1')]);
  h.ctx.ehRender();
  const html = h.enhanceTip._html;
  assert.ok(html.includes('data-ehx'), 'close button present');
  assert.ok(html.includes('class="zu-eh-x"'), 'close button class');
  assert.ok(html.includes('title="关闭"'), 'Chinese title');
  assert.ok(html.includes('aria-label="关闭最近增强记录"'), 'Chinese aria-label');
  assert.ok(html.includes('data-zu-key="x"'), 'close button keyed for in-place sync');
  for (const key of ['head', 'head-row', 'title', 'phase', 'total', 'body', 'arrow', 'footer']) {
    assert.ok(html.includes('data-zu-key="' + key + '"'), 'stable shell node: ' + key);
  }
  /* 相位/总数/常驻提示三处恒渲染（空串由 CSS :empty 收起）——头行形状恒定，关闭钮不被挤位重建 */
  assert.ok(html.includes('<span class="zu-eh-phase" data-zu-key="phase"></span>'), 'phase span always rendered');
  assert.ok(html.includes('<span class="zu-eh-total" data-zu-key="total"></span>'), 'total span always rendered');
  assert.ok(html.includes('<div class="zu-eh-keep" data-zu-key="keep"></div>'), 'keep hint always rendered');
});

test('v762: developer keep mode renders a low-weight status hint in the header', () => {
  const h = harness([rec('r1')]);
  h.ctx.state = { devKeepTip: 1 };
  h.ctx.ehRender();
  assert.ok(h.enhanceTip._html.includes('常驻模式'), 'keep hint shown when devKeepTip is on');
  h.ctx.state = { devKeepTip: 0 };
  h.ctx.ehRender();
  assert.ok(!h.enhanceTip._html.includes('常驻模式'), 'keep hint gone when devKeepTip is off');
});

test('v371: 相位警示长错误文案原样进 zu-eh-phase（CSS 收缩+省略号，不预截断不撑破头部）', () => {
  const h = harness([rec('r1')]);
  const longErr = 'upstream rejected: https://example.invalid/v1/' + 'x'.repeat(160);
  h.ctx.enhanceTipFor = { isConnected: true, __zuEnhTip: longErr, getBoundingClientRect: () => ({ left: 400, top: 440, width: 40, height: 20 }) };
  h.enhanceTip.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };   // placeEnhanceTip 需要
  h.ctx.ehCache = { records: [rec('r1')], total: 1 };   // 有数据才有总数兄弟项
  h.ctx.ehRender();
  const html = h.enhanceTip._html;
  assert.ok(html.includes('<span class="zu-eh-phase" data-zu-key="phase">' + longErr + '</span>'), '长错误文案全文渲染（截断交给 CSS ellipsis）');
  assert.ok(html.includes('zu-eh-total'), '总数兄弟项仍在（不被相位挤出）');
  assert.ok(html.includes('data-ehx'), '关闭钮仍在（长相位文案不挤压关闭钮）');
});

test('new history records invalidate the full-panel cache', () => {
  const env = { width: 1200 };
  const ctx = { L: zh => zh, pluginRequest: () => {}, window: {}, document: { createElement: () => elStub(env) } };
  const head = source.slice(source.indexOf('function enhanceHistoryAdd'), source.indexOf('function ehEsc'));
  vm.runInNewContext(head + '\nvar ehFullCache = { records: [1] };\nfunction add(r) { enhanceHistoryAdd(r); }', ctx);
  ctx.add({ id: 'n1' });
  assert.equal(ctx.ehFullCache, null);
});

/* ---------- v355 视口钳位：placeEnhanceTip 三档放置 ---------- */
test('v355 placeEnhanceTip: fits above keeps bottom anchor; tall panel flips below; neither side caps height; unlock unlocks measurement', () => {
  /* offsetHeight 桩尊重 style.maxHeight（真实 DOM 里钳高会压低测量值），用于见证测量解锁行 */
  function makeTip(naturalH, presetMaxH) {
    const cls = new Set();
    const tip = { style: presetMaxH ? { maxHeight: presetMaxH } : {}, isConnected: true,
      classList: { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c) }, _cls: cls };
    Object.defineProperty(tip, 'offsetHeight', { get() {
      const m = parseInt(this.style.maxHeight, 10);
      return Number.isFinite(m) ? Math.min(naturalH, m) : naturalH;
    } });
    return tip;
  }
  const rect = (top, bottom) => ({ top, bottom, left: 100, right: 140, width: 40, height: bottom - top });
  const h = harness([]);
  h.ctx.window.innerHeight = 800;
  // 上方够（自然高 300 ≤ above 380）：bottom 锚定原行为，恢复 boot 契约 650px 帽、无翻转
  {
    const tip = makeTip(300);
    h.ctx.enhanceTip = tip; h.enhanceTip = tip;
    h.ctx.enhanceTipFor = { isConnected: true, getBoundingClientRect: () => rect(400, 440) };
    h.ctx.placeEnhanceTip();
    assert.equal(h.enhanceTip.style.top, 'auto');
    assert.equal(h.enhanceTip.style.bottom, '412px');
    assert.equal(h.enhanceTip.style.maxHeight, 'min(650px,72vh)');
    assert.ok(!h.enhanceTip.classList.contains('zu-eh-flip'), 'no flip class above');
  }
  // 上方不够、下方够（above 280 < 541，below 440 ≥ 320）：翻到按钮下方 + flip 箭头
  {
    const tip = makeTip(541);
    h.ctx.enhanceTip = tip; h.enhanceTip = tip;
    h.ctx.enhanceTipFor = { isConnected: true, getBoundingClientRect: () => rect(300, 340) };
    h.ctx.placeEnhanceTip();
    assert.equal(h.enhanceTip.style.top, '352px');
    assert.equal(h.enhanceTip.style.bottom, 'auto');
    assert.equal(h.enhanceTip.style.maxHeight, '440px');   // 翻转分支钳下方可用高（vh 800 - bottom 340 - 20）
    assert.ok(h.enhanceTip.classList.contains('zu-eh-flip'), 'flip class below');
  }
  // 两侧都不够（above 60 < 541，below 280 < 320）：上方贴边 + maxHeight 钳为可用高
  {
    const tip = makeTip(541);
    h.ctx.enhanceTip = tip; h.enhanceTip = tip;
    h.ctx.enhanceTipFor = { isConnected: true, getBoundingClientRect: () => rect(80, 500) };
    h.ctx.placeEnhanceTip();
    assert.equal(h.enhanceTip.style.top, 'auto');
    assert.equal(h.enhanceTip.style.bottom, '732px');
    assert.equal(h.enhanceTip.style.maxHeight, '60px');
    assert.ok(!h.enhanceTip.classList.contains('zu-eh-flip'), 'no flip when capping');
  }
  // 第 4 档（测量解锁见证）：上一拍遗留钳高 60px，自然高 541——解锁后须量到 541 走翻转，
  // 未解锁实现会量到 60 误判「上方够」走 bottom 锚定（top=auto），复发顶缘裁剪
  {
    const tip = makeTip(541, '60px');
    h.ctx.enhanceTip = tip; h.enhanceTip = tip;
    h.ctx.enhanceTipFor = { isConnected: true, getBoundingClientRect: () => rect(300, 340) };
    h.ctx.placeEnhanceTip();
    assert.equal(h.enhanceTip.style.top, '352px', 'measurement must see natural height, not the stale clamp');
    assert.equal(h.enhanceTip.style.maxHeight, '440px');
    assert.ok(h.enhanceTip.classList.contains('zu-eh-flip'));
  }
});
test('search keeps IME composition and restores focus across debounced rebuilds', () => {
  /* v357：200ms debounce 整面板 innerHTML 重建会销毁聚焦中的搜索框——中文输入停顿即
   * 强制取消拼音组合、焦点打回 body；组合期间挂起重建、compositionend 后刷新、
   * 重建后恢复焦点与光标（委托挂面板，搜索框随每次 build 重建） */
  for (const token of ['e.isComposing || ehFullSearchHold', 'oncompositionstart', 'oncompositionend',
    'var searchFocus = document.activeElement', 'searchEl.setSelectionRange(searchCaret, searchCaret)'])
    assert.ok(slice.includes(token), token);
});

/* ================= v762（issue #879）：增强历史浮层生命周期契约 =================
 * 同一切片区间自带全部生命周期函数（ehLife / ehOpen / ehClose / scheduleEnhHide / ehRefresh /
 * ehKeepOnBlur / ehDevKeepChanged / ehGlobalKeydown / ehOutsideDown / ehWinBlur），这里用可控桩
 * 直接驱动它们——比整份 overlay 夹具更精确地钉住「代际、入口归属、指针、按压、定时器、关闭原因」。 */
function lifeHarness(opts = {}) {
  const timers = []; let tid = 0;
  const docL = [], winL = [], disarmCalls = [], requests = [];
  const classes = new Set();
  const tip = {
    style: { display: 'none' }, _html: '', listeners: {}, __hover: false, offsetHeight: 0,
    set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; },
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
      toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); } },
    contains: t => !!t && t.__inTip === true,
    matches: sel => sel === ':hover' && tip.__hover === true,
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    removeEventListener() {}
  };
  /* 入口桩：contains 必须自指（比的是「这个实例自己」而不是工厂函数）——
   * 早先写成 `t => t === entry`（工厂）恒为假，「所属入口不是外点」那条断言一直是假绿。 */
  const entry = (over = {}) => {
    const el = Object.assign({
      isConnected: true, __zuEnhTip: '', __zuOpenEnhSettings: () => {},
      getBoundingClientRect: () => ({ left: 100, top: 400, bottom: 440, width: 40, height: 40 }),
      closest: () => null   // 缺它会让 ehOutsideDown 在 `!t.closest` 早退
    }, over);
    el.contains = t => t === el;
    return el;
  };
  const ctx = {
    L: (zh, en) => (opts.lang === 'en' ? en : zh),
    EH_ICON: { history: '<i>h</i>', close: '<i>x</i>', list: '<i>l</i>', trash: '<i>t</i>', gear: '<i>g</i>',
      empty: '<i>e</i>', server: '<i>s</i>', chip: '<i>c</i>', doc: '<i>d</i>', spark: '<i>p</i>',
      db: '<i>b</i>', cal: '<i>a</i>', timer: '<i>m</i>', layers: '<i>y</i>' },
    state: Object.assign({}, opts.state),
    enhanceTip: tip,
    EH_HIDE_DELAY_MS: 220,   // 声明在切片起点之前（01 分片更靠前处），切片外补桩
    ehHideTimer: 0, ehCache: null, ehError: false, ehLoading: false, ehCacheAt: 0, enhanceTipFor: null,
    zuChipHoverDisarm: el => { disarmCalls.push(el); },
    document: {
      createElement: () => ({ style: {}, className: '', innerHTML: '', appendChild() {}, addEventListener() {} }),
      body: { appendChild() {} },
      addEventListener: (t, fn, cap) => docL.push({ t, fn, cap: !!cap }),
      removeEventListener() {},
      documentElement: { classList: { contains: () => true } }
    },
    window: { innerWidth: 1400, innerHeight: 900, addEventListener: (t, fn) => winL.push({ t, fn }), removeEventListener() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    setTimeout: (fn, ms) => { timers.push({ id: ++tid, fn, ms }); return tid; },
    clearTimeout: id => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    pluginRequest: (name, o, done) => { requests.push({ name, opts: o, done }); }
  };
  vm.runInNewContext(slice, ctx);
  ctx.zuConfirm = () => {};
  const fire = ms => { const due = timers.filter(t => t.ms === ms); for (const t of due) { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); t.fn(); } };
  const takeTimer = ms => { const i = timers.findIndex(t => t.ms === ms); if (i < 0) return null; return timers.splice(i, 1)[0]; };
  const pending = ms => timers.filter(t => t.ms === ms).length;
  const clickButton = attr => {
    const btn = { hasAttribute: a => a === attr, classList: { contains: () => false }, closest: sel => (sel === 'button' ? btn : null), innerHTML: '' };
    tip.listeners.click[0]({ target: btn });
  };
  const fireTip = type => (tip.listeners[type] || []).forEach(fn => fn({}));
  return {
    ctx, tip, entry, disarmCalls, requests, fire, takeTimer, pending, clickButton, fireTip,
    keydown: e => docL.filter(l => l.t === 'keydown' && !l.cap).forEach(l => l.fn(e)),
    mousedown: e => docL.filter(l => l.t === 'mousedown').forEach(l => l.fn(e)),
    winBlur: () => winL.filter(l => l.t === 'blur').forEach(l => l.fn({})),
    open: el => ctx.showEnhanceTip(el)
  };
}

test('v762: X 关闭钮立即收起、清空入口归属并记录关闭原因', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  assert.equal(h.tip.style.display, 'flex');
  h.clickButton('data-ehx');
  assert.equal(h.tip.style.display, 'none', 'X 立即关闭');
  assert.equal(h.ctx.enhanceTipFor, null, '入口归属清空');
  assert.equal(h.ctx.ehLife.reason, 'x', '关闭原因记录');
});

test('v762: 主动关闭撤销所属入口的待执行打开任务（关闭后不被悬停门槛重新弹出）', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.clickButton('data-ehx');
  assert.deepEqual(h.disarmCalls, [e], '撤的是这一个入口的排程，不是别人的');
});

/* 被动关闭不撤待打开任务：定时器到期时指针可能刚回到按钮上，那次悬停是用户的新意图——
 * 撤掉等于吞掉它（真机快速重入实测：撤了会「移出后回不到面板」）。 */
test('v762: 被动关闭（定时器到期 / 窗口失焦 / 入口摘除）不撤销待执行打开任务', () => {
  for (const [name, drive] of [
    ['timeout', h => { h.fireTip('mouseleave'); h.fire(220); }],
    ['win-blur', h => { h.winBlur(); }],
    ['entry-detached', h => { h.fireTip('mouseleave'); h.ctx.enhanceTipFor.isConnected = false; h.fire(220); }]
  ]) {
    const h = lifeHarness();
    const e = h.entry();
    h.open(e);
    drive(h);
    assert.equal(h.tip.style.display, 'none', name + ' 已关闭');
    assert.deepEqual(h.disarmCalls, [], name + ' 不得撤用户的待执行悬停');
  }
});

test('v762: 全局 Escape 关闭（焦点不在面板内也生效），非 Escape 与 IME 组合不吞', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.keydown({ key: 'Enter' });
  assert.equal(h.tip.style.display, 'flex', '非 Escape 不动作');
  h.keydown({ key: 'Escape', isComposing: true });
  assert.equal(h.tip.style.display, 'flex', 'IME 组合中不吞');
  h.keydown({ key: 'Escape' });
  assert.equal(h.tip.style.display, 'none');
  assert.equal(h.ctx.ehLife.reason, 'escape');
});

test('v762: 外点关闭；面板内部与当前所属入口不算外点', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.mousedown({ target: { closest: () => null, __inTip: true } });
  assert.equal(h.tip.style.display, 'flex', '面板内部不是外点');
  h.mousedown({ target: e });
  assert.equal(h.tip.style.display, 'flex', '所属入口不是外点');
  h.mousedown({ target: { closest: () => null } });
  assert.equal(h.tip.style.display, 'none', '面板外的按下立即收起');
  assert.equal(h.ctx.ehLife.reason, 'outside');
});

test('v762: 窗口失焦在普通模式收起、在开发者常驻模式豁免', () => {
  const normal = lifeHarness();
  normal.open(normal.entry());
  normal.winBlur();
  assert.equal(normal.tip.style.display, 'none', '普通模式失焦收起');

  const keep = lifeHarness({ state: { devKeepTip: 1 } });
  keep.open(keep.entry());
  keep.winBlur();
  assert.equal(keep.tip.style.display, 'flex', '常驻模式豁免被动失焦');
  keep.clickButton('data-ehx');
  assert.equal(keep.tip.style.display, 'none', '常驻模式下 X 仍然有效');
  assert.equal(keep.ctx.state.devKeepTip, 1, '手动关闭不改全局常驻设置');
});

test('v762: 开发者常驻只豁免被动移出——X / Escape / 外点始终有效', () => {
  const h = lifeHarness({ state: { devKeepTip: 1 } });
  const e = h.entry();
  h.open(e);
  h.fireTip('mouseleave');
  h.fire(220);
  assert.equal(h.tip.style.display, 'flex', '常驻模式鼠标移出不收');
  h.keydown({ key: 'Escape' });
  assert.equal(h.tip.style.display, 'none', 'Escape 仍关');
});

test('v762: 同入口重入立即取消隐藏定时器；旧定时器迟到不得关新入口', () => {
  const h = lifeHarness();
  const a = h.entry(), b = h.entry();
  h.open(a);
  h.fireTip('mouseleave');                      // 排一个 220ms 收起
  const stale = h.takeTimer(220);               // 取出但不执行，模拟「取消失败」的迟到回调
  assert.ok(stale, '已排程');
  h.open(b);                                    // 换入口
  assert.equal(h.pending(220), 0, '重入已撤在途收起');
  stale.fn();                                   // 旧定时器迟到执行
  assert.equal(h.tip.style.display, 'flex', '旧定时器不得关新入口');
  assert.equal(h.ctx.enhanceTipFor, b);
});

test('v762: 定时器到期复核——指针回到面板不收，按压保活窗内不收而是重排', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.fireTip('mouseleave');
  h.fireTip('mouseenter');                      // 指针回到面板
  assert.equal(h.pending(220), 0, '进入面板取消在途收起');
  h.fire(220);
  assert.equal(h.tip.style.display, 'flex');

  h.fireTip('mouseleave');                      // 指针离开 → 排程
  h.fireTip('mousedown');                       // 面板内按压（#476 真实顺序：mousedown 先于 blur）
  h.fire(220);
  assert.equal(h.tip.style.display, 'flex', '按压保活窗内不收');
  assert.equal(h.pending(220), 1, '窗后重排，不会永久保活');
});

test('v762: 迟到回包只写缓存，不重开已关闭的面板', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  const req = h.requests.find(r => r.name === 'enhance-history-list');
  assert.ok(req, '打开时发起历史请求');
  h.clickButton('data-ehx');                    // 用户先关掉
  req.done({ ok: true, records: [rec('late')], total: 1 });   // 回包迟到
  assert.equal(h.tip.style.display, 'none', '迟到回包不得重开面板');
  assert.equal(h.ctx.enhanceTipFor, null, '入口归属仍为空');
  assert.equal(h.ctx.ehCache.total, 1, '缓存照常更新（下次打开直接命中）');
});

test('v762: 刷新职责不得重开——相位 tick / 重试 / 删除回包在面板已关时都不显示', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.clickButton('data-ehx');
  h.ctx.ehRefresh();                            // 模拟 11 分片相位 tick
  assert.equal(h.tip.style.display, 'none', '刷新不重开');
  assert.equal(h.ctx.enhanceTipFor, null);
});

test('v762: 失焦守卫三归属——relatedTarget 落面板内 / 指针在面板内 / 面板内刚按压', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  assert.equal(h.ctx.ehKeepOnBlur({ relatedTarget: { __inTip: true } }), true, '焦点要落到面板里');
  assert.equal(h.ctx.ehKeepOnBlur({ relatedTarget: null }), false, '焦点逸出面板');
  h.fireTip('mouseenter');
  assert.equal(h.ctx.ehKeepOnBlur({ relatedTarget: null }), true, '指针在面板内');
  h.fireTip('mouseleave');
  h.fireTip('mousedown');
  assert.equal(h.ctx.ehKeepOnBlur({ relatedTarget: null }), true, '面板内刚按压过');
});

test('v762: 常驻开关切换立即协调浮层与定时器', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.fireTip('mouseleave');                      // 普通模式：已排收起
  assert.equal(h.pending(220), 1);
  h.ctx.state.devKeepTip = 1;
  h.ctx.ehDevKeepChanged();
  assert.equal(h.pending(220), 0, '转常驻：撤在途收起');
  assert.ok(h.tip._html.includes('常驻模式'), '转常驻：补状态提示');
  h.ctx.state.devKeepTip = 0;
  h.ctx.ehDevKeepChanged();
  assert.equal(h.pending(220), 1, '转普通：指针不在面板内即排收起');
});

test('v762: 入口被宿主摘除时定时器到期按 detach 收起（不留孤儿面板）', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.fireTip('mouseleave');
  e.isConnected = false;
  h.fire(220);
  assert.equal(h.tip.style.display, 'none');
  assert.equal(h.ctx.ehLife.reason, 'entry-detached');
});

/* ---------- v762 对抗审查修复的回归锁 ---------- */
test('v762 回归锁（B-1）：读取失败只渲染错误态，不得自旋重发请求', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  const req = h.requests.find(r => r.name === 'enhance-history-list');
  assert.ok(req, '打开时发起一次历史请求');
  req.done({ ok: false });                                   // 失败回包
  assert.equal(h.requests.filter(r => r.name === 'enhance-history-list').length, 1, '失败回包不得触发重发（否则无延迟自旋）');
  assert.ok(h.tip._html.includes('读取历史记录失败'), '错误态可见');
  assert.ok(h.tip._html.includes('zu-eh-retry'), '重试按钮可点');
});

test('v762 回归锁（M-1）：迟到回包到达时面板仍开着 → 画出新数据，不卡加载态', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  const req = h.requests.find(r => r.name === 'enhance-history-list');
  h.clickButton('data-ehx');                                 // 先关掉
  h.open(e);                                                 // 再重开（上一轮请求仍在途）
  assert.ok(h.tip._html.includes('正在读取历史'), '重开时在途请求未回 → 加载态');
  req.done({ ok: true, records: [rec('late')], total: 1 });  // 上一轮的迟到回包
  assert.equal(h.tip.style.display, 'flex');
  assert.ok(h.tip._html.includes('orig-late'), '迟到回包的数据画进开着的面板');
  assert.ok(!h.tip._html.includes('正在读取历史'), '不再卡加载态');
});

test('v762：面板已关时删除回调不发白费请求', () => {
  const h = lifeHarness();
  h.ctx.zuConfirm = (t, d, ok, onOk) => onOk();
  const e = h.entry();
  h.open(e);
  h.clickButton('data-ehx');
  const card = { getAttribute: () => 'r1' };
  const btn = { hasAttribute: a => a === 'data-del', classList: { contains: () => false },
    closest: sel => (sel === 'button' ? btn : sel === '.zu-eh-card' ? card : null), innerHTML: '' };
  h.tip.listeners.click[0]({ target: btn });
  const del = h.requests.find(r => r.name === 'enhance-history-delete');
  assert.ok(del, '删除请求已发');
  const listBefore = h.requests.filter(r => r.name === 'enhance-history-list').length;
  del.done({ ok: true });
  assert.equal(h.requests.filter(r => r.name === 'enhance-history-list').length, listBefore, '面板已关：不补发历史请求');
});

test('v762（D8）：同入口重入不清指针归属（指针仍停在面板里时不得在指针下收走）', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.fireTip('mouseenter');                                   // 指针在面板内
  h.open(e);                                                 // 同入口重入（相位 tick / 焦点回到按钮）
  assert.equal(h.ctx.ehLife.pointerIn, true, '指针归属不被清零');
});

test('v762：面板自身的 Escape 在 IME 组合中不收（与全局契约一致）', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.tip.listeners.keydown[0]({ key: 'Escape', isComposing: true });
  assert.equal(h.tip.style.display, 'flex', 'IME 组合中不收');
  h.tip.listeners.keydown[0]({ key: 'Escape' });
  assert.equal(h.tip.style.display, 'none');
});

test('v762（D10）：ehRender 优先走 zuHtmlSync 稳定节点同步，缺原语才整写', () => {
  const h = lifeHarness();
  const calls = [];
  h.ctx.zuHtmlSync = (el, html) => { calls.push(html); el.innerHTML = html; return true; };
  h.open(h.entry());
  assert.equal(calls.length, 1, '走同步原语而不是直接 innerHTML');
  assert.ok(calls[0].includes('data-zu-key="x"'), '关闭钮带键（按 key 配对才保得住节点）');
  assert.ok(calls[0].includes('data-zu-key="footer"'), 'footer 带键');
});

test('v762：失效入口不得关掉别的入口的面板', () => {
  const h = lifeHarness();
  const a = h.entry(), b = h.entry();
  h.open(a);
  h.ctx.showEnhanceTip(b);
  assert.equal(h.tip.style.display, 'flex', '已切到 B 的入口');
  const gone = h.entry({ isConnected: false });
  h.ctx.showEnhanceTip(gone);                                // 失效入口的迟到回调
  assert.equal(h.tip.style.display, 'flex', '别的入口失效不影响当前面板');
  assert.equal(h.ctx.enhanceTipFor, b);
});

/* ---------- v762 第二/三轮对抗审查补的回归锁 ---------- */
test('v762 回归锁：壳层内容区类名不得与卡片正文 .zu-eh-body 撞车', () => {
  const h = harness([rec('r1')]);
  h.ctx.ehCache = { records: [rec('r1')], total: 1 };   // 有卡片才看得到卡片正文
  h.ctx.ehRender();
  const html = h.enhanceTip._html;
  assert.ok(html.includes('<div class="zu-eh-main" data-zu-key="body">'), '壳层内容区用 .zu-eh-main');
  assert.ok(!html.includes('<div class="zu-eh-body"'), '壳层不得用 .zu-eh-body（那是卡片正文的两行截断类，同名会同特异性覆盖）');
  assert.ok(html.includes('<span class="zu-eh-body">'), '卡片正文仍用 .zu-eh-body');
  const css = fs.readFileSync(path.join(__dirname, '../src/overlay/06-instance-dom-and-styles.js'), 'utf8');
  const cardBody = css.slice(css.indexOf('".zusage-enhance-tip .zu-eh-body{min-width:0'), css.indexOf('}', css.indexOf('".zusage-enhance-tip .zu-eh-body{min-width:0')));
  assert.ok(cardBody.includes('-webkit-line-clamp:2'), '卡片正文两行截断声明仍在');
  assert.ok(!/zusage-enhance-tip \.zu-eh-body\{flex:1 1 auto/.test(css), '不得再用 .zu-eh-body 写壳层 flex 规则');
});

test('v762 回归锁：关掉后同入口重开，旧代定时器迟到不得关新代', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.fireTip('mouseleave');
  const stale = h.takeTimer(220);          // 旧代定时器（取出但先不执行）
  assert.ok(stale, '已排程');
  h.clickButton('data-ehx');               // 关（代际前进）
  h.open(e);                               // 同入口重开
  stale.fn();                              // 旧定时器迟到执行
  assert.equal(h.tip.style.display, 'flex', '旧代定时器不得关新代');
});

test('v762 回归锁：定时器到点复核指针与 :hover 兜底', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.fireTip('mouseleave');
  h.ctx.ehLife.pointerIn = true;           // mouseenter 缺席的降级场景：指针其实回到了面板
  h.fire(220);
  assert.equal(h.tip.style.display, 'flex', 'pointerIn 到点复核不收');
  h.ctx.ehLife.pointerIn = false;
  h.fireTip('mouseleave');
  h.tip.__hover = true;                    // 只剩 :hover 兜底
  h.fire(220);
  assert.equal(h.tip.style.display, 'flex', ':hover 兜底不收');
});

test('v762 回归锁：定时器到点复核常驻开关（排程期间被打开则不收）', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  h.fireTip('mouseleave');                 // 普通模式排收起
  h.ctx.state.devKeepTip = 1;              // 排程期间切到常驻
  h.fire(220);
  assert.equal(h.tip.style.display, 'flex', '到点复核常驻：不收');
});

test('v762 回归锁：失焦守卫的 :hover 兜底分支', () => {
  const h = lifeHarness();
  h.open(h.entry());
  h.tip.__hover = true;
  assert.equal(h.ctx.ehKeepOnBlur({ relatedTarget: null }), true, ':hover 兜底（pointerIn/pressAt 均为假）');
});

test('v762 回归锁：点在确认框 / 全量历史 / 设置面板内部不算外点', () => {
  const h = lifeHarness();
  const e = h.entry();
  const sel = '.zu-compact-dlg,.zusage-enhance-full,.zu-settings-backdrop,.zusage-panel,.zu-settings';
  h.open(e);
  h.mousedown({ target: { closest: s => (s === sel ? {} : null) } });
  assert.equal(h.tip.style.display, 'flex', '弹框内部不是外点');
  h.mousedown({ target: { closest: () => null } });
  assert.equal(h.tip.style.display, 'none', '面板外仍收起');
});

test('v762 回归锁：面板已关时刷新不发请求', () => {
  const h = lifeHarness();
  const e = h.entry();
  h.open(e);
  const n = h.requests.length;
  h.clickButton('data-ehx');
  h.ctx.ehRefresh();
  assert.equal(h.requests.length, n, '闭面板刷新不发请求');
});

test('v762 回归锁：别的实例的按钮不是「所属入口」，点它算外点', () => {
  const h = lifeHarness();
  const a = h.entry(), other = h.entry();
  h.open(a);
  h.mousedown({ target: other });
  assert.equal(h.tip.style.display, 'none', '别的入口算外点');
});
