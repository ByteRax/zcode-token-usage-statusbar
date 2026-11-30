const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/overlay/01-git-and-doc-tooltips.js'), 'utf8');
/* 与 overlay-enhance-history-table.test.cjs 同一切片区间：查看全部历史注释起点 → v202 气泡终点，
 * 覆盖 EH_PLAN_LABELS/ehCtxOf/ehCtxTag/ehCtxStatHTML/ehCtxDetailHTML/enhanceHistoryAdd/ehCardHTML
 * 与全量历史面板构建函数。 */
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
  let lang = opts.lang || 'zh';
  const requests = [];
  const enhanceTip = elStub(env);
  const ctx = {
    L: (zh, en) => (lang === 'en' ? en : zh),
    EH_ICON: { history: '<i>h</i>', close: '<i>x</i>', search: '<i>s</i>', trash: '<i>t</i>', copy: '<i>c</i>', check: '<i>ok</i>', doc: '<i>d</i>', spark: '<i>p</i>', empty: '<i>e</i>', gear: '<i>g</i>', layers: '<i>l</i>' },
    state: {},
    enhanceTip,
    ehHideTimer: 0, ehCache: null, ehError: false, ehLoading: false, ehCacheAt: 0, enhanceTipFor: null,
    document: {
      createElement: () => elStub(env),
      body: { appendChild() {} },
      addEventListener() {}, removeEventListener() {},
      documentElement: { classList: { contains: () => true } }
    },
    window: { innerWidth: 1400, addEventListener() {}, removeEventListener() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    setTimeout: () => 0, clearTimeout() {},
    pluginRequest: (name, o, done) => { requests.push({ name, opts: o, done }); if (done && name === 'enhance-history-list' && !opts.noAutoReply) done({ ok: true, records, total: records.length }); }
  };
  vm.runInNewContext(slice + '\nfunction openFull() { openEnhanceHistoryFull(); }\nfunction closeFull() { closeEnhanceHistoryFull(); }', ctx);
  ctx.zuConfirm = (t, d, okText, onOk) => { if (opts.confirm !== false) onOk(); };
  ctx.openFull();
  return { ctx, requests, enhanceTip, setLang: v => { lang = v; } };
}
const rec = (id, over = {}) => Object.assign({
  id, source: 'chat', providerName: 'account:bigmodel-start-plan', modelId: 'glm-5.3-flashx',
  originalText: 'orig-' + id, enhancedText: 'enh-' + id,
  usage: { totalTokens: 291 }, createdAt: '2026-11-15T12:00:00.000Z', durationMs: 3100
}, over);
const ctxMeta = over => Object.assign({ mode: 'context', state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 4, contextChars: 1200, truncated: false }, over);
function expandRow(h, id) {
  const rowStub = { getAttribute: a => (a === 'data-id' ? id : null) };
  h.ctx.ehFull.onclick({ target: { closest: sel => (sel === '.zu-eh-row' ? rowStub : null) }, stopPropagation() {} });
  return h.ctx.ehFull._html;
}
function detailOf(html) {
  const m = html.match(/<div class="zu-eh-detail">[\s\S]*?<\/div><\/td><\/tr>/);
  assert.ok(m, 'expanded detail row present');
  return m[0];
}

test('used context: tag shows 使用 N 轮 in card stats and table detail, with count pairs', () => {
  const h = harness([rec('r1', { context: ctxMeta() })]);
  h.ctx.ehCache = { records: [rec('r1', { context: ctxMeta() })], total: 1 };
  h.ctx.ehRender();
  assert.ok(h.enhanceTip._html.includes('上下文：</span>使用 2 轮'), 'recent-tip card meta row carries the context tag');
  const html = expandRow(h, 'r1');
  assert.ok(html.includes('<div class="zu-eh-d-k">上下文</div><div>使用 2 轮</div>'), 'detail meta pair shows the tag');
  assert.ok(html.includes('请求轮数</div><div>3'), 'requested turns');
  assert.ok(html.includes('实际轮数</div><div>2'), 'actual turns');
  assert.ok(html.includes('消息数</div><div>4'), 'message count');
  assert.ok(html.includes('历史字符数</div><div>1,200'), 'context chars localized');
  assert.ok(html.includes('是否裁剪</div><div>否</div>'), 'trimmed flag false');
});

test('used + truncated appends · 已裁剪 and the detail Trimmed pair flips to 是', () => {
  const h = harness([rec('r1', { context: ctxMeta({ truncated: true, actualTurns: 1 }) })]);
  const html = expandRow(h, 'r1');
  assert.ok(html.includes('使用 1 轮 · 已裁剪'));
  assert.ok(html.includes('是否裁剪</div><div>是</div>'));
});

test('partial context shows 部分 N 轮 without the trimmed suffix', () => {
  const h = harness([rec('r1', { context: ctxMeta({ state: 'partial', truncated: true }) })]);
  const html = expandRow(h, 'r1');
  assert.ok(html.includes('<div class="zu-eh-d-k">上下文</div><div>部分 2 轮</div>'), 'partial tag');
  assert.ok(!html.includes('已裁剪'), 'partial tag carries no trimmed suffix per contract');
  assert.ok(html.includes('是否裁剪</div><div>是</div>'), 'detail still reports the raw trimmed flag');
});

test('draft disabled: tag 关闭 and detail shows one status line with no zero counts', () => {
  const h = harness([rec('r1', { context: { mode: 'draft', state: 'disabled', requestedTurns: 3, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false } })]);
  const html = expandRow(h, 'r1');
  assert.ok(html.includes('<div class="zu-eh-d-k">上下文</div><div>关闭</div>'), 'disabled tag');
  assert.ok(html.includes('上下文已关闭，仅增强草稿'), 'status description line');
  assert.ok(!html.includes('请求轮数'), 'no meaningless zero counts in draft mode');
  assert.ok(!html.includes('历史字符数'));
});

test('draft empty/budget_exhausted/fallback all tag 草稿 with their own description lines', () => {
  for (const [state, desc] of [
    ['empty', '无可用会话历史，仅增强草稿'],
    ['budget_exhausted', '历史超出预算，仅增强草稿'],
    ['fallback', '近期上下文不可用已降级，仅增强草稿']
  ]) {
    const h = harness([rec('r1', { context: { mode: 'draft', state, requestedTurns: 3, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false } })]);
    const html = expandRow(h, 'r1');
    assert.ok(html.includes('<div class="zu-eh-d-k">上下文</div><div>草稿</div>'), state + ' tags 草稿');
    assert.ok(html.includes(desc), state + ' description line');
  }
});

test('legacy records without context: chat shows 未知, test shows 草稿, no detail pairs', () => {
  const h = harness([rec('legacy'), rec('t1', { source: 'test' })]);
  const html = expandRow(h, 'legacy');
  assert.ok(html.includes('<div class="zu-eh-d-k">上下文</div><div>未知</div>'), 'legacy chat record is unknown');
  assert.ok(!html.includes('请求轮数'), 'no counts without context');
  const html2 = expandRow(h, 't1');
  assert.ok(html2.includes('<div class="zu-eh-d-k">上下文</div><div>草稿</div>'), 'legacy test record tags draft-only');
});

test('invalid context shapes degrade to 未知 without throwing', () => {
  const shapes = [
    { mode: 'weird', state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 4, contextChars: 10, truncated: false },
    { mode: 'context', state: 'empty', requestedTurns: 3, actualTurns: 2, messageCount: 4, contextChars: 10, truncated: false },
    { mode: 'draft', state: 'used', requestedTurns: 3, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false },
    { mode: 'context', state: 'used', requestedTurns: 3, actualTurns: 'x', messageCount: 4, contextChars: 10, truncated: false },
    { mode: 'context', state: 'used', requestedTurns: NaN, actualTurns: 2, messageCount: 4, contextChars: 10, truncated: false },
    { mode: 'context', state: 'used', requestedTurns: 3, actualTurns: 2, messageCount: 4, truncated: false },
    [1, 2]
  ];
  shapes.forEach((context, i) => {
    const h = harness([rec('bad' + i, { context })]);
    const html = expandRow(h, 'bad' + i);
    assert.ok(html.includes('<div class="zu-eh-d-k">上下文</div><div>未知</div>'), 'shape #' + i + ' degrades to unknown');
    assert.ok(!html.includes('实际轮数'), 'shape #' + i + ' adds no count pairs');
  });
});

test('extra keys inside context (raw/messages) are never rendered or leaked', () => {
  const h = harness([rec('r1', { context: Object.assign(ctxMeta(), {
    raw: 'SECRET-RAW-PAYLOAD<script>alert(1)</script>',
    messages: [{ role: 'user', content: 'SECRET-MESSAGE-BODY' }]
  }) })]);
  h.ctx.ehCache = { records: [rec('r1', { context: ctxMeta() })], total: 1 };
  h.ctx.ehRender();
  const html = expandRow(h, 'r1') + h.enhanceTip._html;
  assert.ok(!html.includes('SECRET-RAW-PAYLOAD'), 'raw key content not rendered');
  assert.ok(!html.includes('SECRET-MESSAGE-BODY'), 'messages key content not rendered');
  assert.ok(!html.includes('alert(1)'), 'no script passthrough');
});

test('narrow container (<640px): tag stays visible inside the detail, no new columns added', () => {
  const h = harness([rec('r1', { context: ctxMeta() })], { width: 600 });
  const html = expandRow(h, 'r1');
  assert.ok(html.includes('上下文'), 'tag visible in narrow layout');
  assert.ok(html.includes('使用 2 轮'));
  const colgroup = html.match(/<colgroup>[\s\S]*?<\/colgroup>/)[0];
  assert.equal((colgroup.match(/<col /g) || []).length, 7, 'column count unchanged (context is not a column)');
  const headRow = html.match(/<tr class="zu-eh-tr-head">[\s\S]*?<\/tr>/)[0];
  assert.equal((headRow.match(/<th /g) || []).length, 7, 'header keeps 7 cells, no context column pressure');
  assert.ok(html.includes('<td colspan="7">'), 'detail spans the existing columns');
});

test('english locale renders the English tag and detail labels', () => {
  const h = harness([rec('r1', { context: ctxMeta({ truncated: true }) }), rec('t1', { source: 'test' }), rec('legacy')], { lang: 'en' });
  h.ctx.ehCache = { records: [rec('r1', { context: ctxMeta({ truncated: true }) })], total: 1 };
  h.ctx.ehRender();
  assert.ok(h.enhanceTip._html.includes('Context: </span>Used 2 turns · trimmed'), 'card stat in English');
  const html = expandRow(h, 'r1');
  assert.ok(html.includes('Used 2 turns · trimmed'));
  assert.ok(html.includes('Request</div><div>3'), 'Request label');
  assert.ok(html.includes('Actual</div><div>2'), 'Actual label');
  assert.ok(html.includes('Messages</div><div>4'), 'Messages label');
  assert.ok(html.includes('Context chars</div><div>1,200'), 'Context chars label');
  assert.ok(html.includes('Trimmed</div><div>Yes</div>'), 'Trimmed Yes');
  assert.ok(expandRow(h, 't1').includes('<div>Draft only</div>'), 'legacy test record en tag');
  assert.ok(expandRow(h, 'legacy').includes('<div>Unknown</div>'), 'legacy chat record en tag');
  const off = harness([rec('r1', { context: { mode: 'draft', state: 'disabled', requestedTurns: 3, actualTurns: 0, messageCount: 0, contextChars: 0, truncated: false } })], { lang: 'en' });
  const htmlOff = expandRow(off, 'r1');
  assert.ok(htmlOff.includes('<div>Off</div>') && htmlOff.includes('Context off; draft only'), 'disabled en tag and description');
  const part = harness([rec('r1', { context: ctxMeta({ state: 'partial' }) })], { lang: 'en' });
  assert.ok(expandRow(part, 'r1').includes('<div>Partial 2 turns</div>'), 'partial en tag');
});

test('enhanceHistoryAdd passes the record through untouched: no fields added, context forwarded as-is', () => {
  const env = { width: 1200 };
  const ctx = { L: zh => zh, pluginRequest: (n, o) => { sent = o; }, window: {}, document: { createElement: () => elStub(env) } };
  const head = source.slice(source.indexOf('function enhanceHistoryAdd'), source.indexOf('function ehEsc'));
  vm.runInNewContext(head + '\nvar ehFullCache = { records: [1] };\nfunction add(r) { enhanceHistoryAdd(r); }', ctx);
  let sent = null;
  const record = rec('n1', { context: ctxMeta() });
  record.context.raw = 'SHOULD-NOT-BE-STRIPPED-HERE';
  ctx.add(record);
  assert.ok(sent && sent.record === record, 'same object forwarded, no clone/strip in renderer');
  assert.deepEqual(Object.keys(sent.record), Object.keys(record), 'no fields added or removed');
  assert.equal(sent.record.context.raw, 'SHOULD-NOT-BE-STRIPPED-HERE', 'sanitization stays in the main-process whitelist');
  assert.equal(ctx.ehFullCache, null, 'full-panel cache invalidated');
});
