const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, Element } = require('./helpers/quota-chip-harness.cjs');

/* 规则 32（specs/perf-lag-reduction.md）：额度选择观察器的精确预过滤。
 * 夹具复用 quota-chip-harness（整 IIFE 执行 + instances 接缝），只补三样：
 *   ① 标记选择器的 querySelector 真实递归（原桩对未注册选择器返回新建空元素，永远真）；
 *   ② 对产品发起的 querySelectorAll('[data-testid="v4-model-config"]') 计数——产品里只有 readQuotaSelection
 *      调它，计数即「读选择」次数（夹具自己的递归子调用不计）；
 *   ③ 元素带 nodeType（产品按 nodeType === 1 才当元素看），文本节点用 { nodeType: 3 } 表示。
 * 计数口径：相关记录恰好读 1 次；读出的选择有变化时 render 头部再读 1 次（08 分片，改前改后都如此）；
 * 无关记录 0 次。
 * refRead 是改前读法的独立重写（不预过滤，每次整棵 pane 扫描）：每一步都拿它和产品选择逐值对比，
 * 预过滤若漏掉一条相关记录，产品选择会落后于它。计数断言的消息里带实际值，改前跑同一文件即为「改前」基数。 */
const SEL = '[data-testid="v4-model-config"]';

function arm() {
  const origQsa = Element.prototype.querySelectorAll, origQs = Element.prototype.querySelector;
  const counts = { scans: 0 };
  let depth = 0;
  Element.prototype.querySelector = function (sel) {
    if (sel !== SEL) return origQs.call(this, sel);
    depth++;   // 预过滤的「子树查标记」与夹具的递归子调用都不是整棵 pane 扫描，不计
    try {
      const hits = origQsa.call(this, sel);
      return hits.length ? hits[0] : null;
    } finally { depth--; }
  };
  Element.prototype.querySelectorAll = function (sel) {
    if (sel !== SEL) return origQsa.call(this, sel);
    if (depth === 0) counts.scans++;
    depth++;
    try { return origQsa.call(this, sel); } finally { depth--; }
  };
  Object.defineProperty(Element.prototype, 'nodeType', { value: 1, configurable: true });
  return {
    counts,
    restore() {
      Element.prototype.querySelector = origQs; Element.prototype.querySelectorAll = origQsa;
      delete Element.prototype.nodeType;
    },
  };
}

function live() {
  const h = harness();
  const ui = h.buildComposer('workspace-main', 'sid_main', {
    live: true, provider: 'account:bigmodel-individual-coding-plan', model: 'GLM-5.3',
  });
  const chat = ui.pane.appendChild(new Element('div'));   // 聊天区：卡片之外、pane 之内
  h.inject(); h.boot(); h.tick();
  h.window.__zusageUpdate(h.payload());
  return { h, ui, chat };
}

const quotaObserver = (h, pane) => h.observers.find((o) => o.connected && o.target === pane && o.options &&
  o.options.attributeFilter && o.options.attributeFilter.indexOf('data-model') >= 0);
const text = (data) => ({ nodeType: 3, data });
const rec = {
  attr: (target, attributeName) => ({ type: 'attributes', target, attributeName }),
  add: (target, ...addedNodes) => ({ type: 'childList', target, addedNodes, removedNodes: [] }),
  remove: (target, ...removedNodes) => ({ type: 'childList', target, addedNodes: [], removedNodes }),
};
const selectionOf = (h) => {
  const s = h.window.quotaTest.instances()[0].getQuotaSelection();
  return s ? { sid: s.sid, providerId: s.providerId, modelId: s.modelId } : null;
};
const providerRequests = (h) => h.window.__zusagePluginRequests.filter((r) => r.action === 'quota-providers');
const EMPTY = { sid: 'sid_main', providerId: '', modelId: '' };
const paneOf = (el) => {
  for (let p = el; p; p = p.parentElement) {
    const tid = p.getAttribute && p.getAttribute('data-testid');
    if (tid && tid.indexOf('v4-session-pane-') === 0) return p;
  }
  return null;
};

/* 改前读法：pane 不在（输入框已断连）→ 上次有选择则空选择、否则 null；pane 的 data-session-id 不等于会话 sid
 * → 空选择（不是 null）；相等时标记归本 pane（最近 v4-session-pane-* 祖先是它）——标记从未出现过且现在也没有
 * → null；出现过而现在没有 → 空选择；恰一个 → 读 provider / model。 */
function refReader() {
  let seen = false, prev = null;
  /* 自己走 children 找标记：不走夹具的 querySelectorAll（它的递归子调用会经过计数桩） */
  const markersOf = (node) => {
    const out = [];
    (function walk(n) {
      for (const c of n.children) {
        if (c.getAttribute('data-testid') === 'v4-model-config') out.push(c);
        walk(c);
      }
    })(node);
    return out;
  };
  return function read(pane) {
    if (!pane) return prev ? { ...EMPTY } : null;
    if (pane.getAttribute('data-session-id') !== 'sid_main') { prev = { ...EMPTY }; return { ...EMPTY }; }
    const own = markersOf(pane).filter((n) => {
      let o = n.parentElement;
      while (o && o !== pane) {
        const ot = o.getAttribute('data-testid');
        if (ot && ot.indexOf('v4-session-pane-') === 0) return false;
        o = o.parentElement;
      }
      return o === pane;
    });
    if (own.length) seen = true;
    if (!own.length && !seen) { prev = null; return null; }
    const out = { ...EMPTY };
    if (own.length === 1) {
      const provider = own[0].getAttribute('data-provider'), model = own[0].getAttribute('data-model');
      if (typeof provider === 'string' && provider.length <= 160 && typeof model === 'string' &&
          model.length <= 160 && !/[\x00-\x1f\x7f]/.test(provider + model)) {
        out.providerId = provider.trim(); out.modelId = model.trim();
      }
    }
    prev = out;
    return out;
  };
}

/* 投递一批记录，返回这一批触发的标记扫描次数。relevant：按规则 32 这批记录是否可能改变读数。
 * 立即断言：选择与全量读法逐值一致（改前改后都必须成立——预过滤漏判会在这里现形）。
 * 计数只记账，由 assertScanLog 汇总断言，改前跑能一次看到全部基数。期望扫描次数 = relevant 时的读取次数：
 * 输入框还连在 pane 上且 pane 的会话等于本会话才扫（1 次），读出的选择有变化时 render 头部再扫 1 次；
 * 读到了但不满足扫描条件（pane 换了会话 / 输入框已断连）是 0 次；无关记录 0 次。 */
function deliver(ctx, records, expected, relevant, label) {
  const before = ctx.arm.counts.scans;
  const changed = JSON.stringify(selectionOf(ctx.h)) !== JSON.stringify(expected);
  const home = paneOf(ctx.ui.editor);   // 输入框当前归属的 pane（断连 / 被搬走时可能为空或不是 ctx.pane）
  const observer = quotaObserver(ctx.h, ctx.pane);
  assert.ok(observer, '额度选择观察器应挂在当前 pane 上');
  observer.fn(Array.isArray(records) ? records : [records]);   // 真实 MutationObserver 回调拿到的永远是记录列表
  const scans = ctx.arm.counts.scans - before;
  assert.deepEqual(selectionOf(ctx.h), expected, label + '：选择应与全量读法一致');
  const inOwnPane = !!home && home.getAttribute('data-session-id') === 'sid_main' &&
    home.getAttribute('data-testid') === 'v4-session-pane-workspace-main';   // 实例 pid 的 pane、且会话相同才读标记
  ctx.log.push({ label, want: relevant && inOwnPane ? 1 + (changed ? 1 : 0) : 0, scans });
  return scans;
}

function assertScanLog(ctx) {
  const bad = ctx.log.filter((row) => row.scans !== row.want)
    .map((row) => `${row.label}：期望 ${row.want} 次，实际 ${row.scans} 次`);
  assert.deepEqual(bad, [], '标记扫描次数与规则 32 不符：\n' + bad.join('\n'));
}

test('streaming records never read the selection: 500 text / element inserts, 0 marker scans', () => {
  const a = arm();
  try {
    const { h, ui, chat } = live(), ref = refReader(), ctx = { h, ui, pane: ui.pane, arm: a, log: [] };
    assert.deepEqual(selectionOf(h), ref(ui.pane), '挂载后的初始选择');
    let scans = 0;
    for (let i = 0; i < 500; i++) {
      if (i % 2) {
        const span = new Element('span'); span.appendChild(new Element('b')); chat.appendChild(span);
        scans += deliver(ctx, rec.add(chat, span), ref(ui.pane), false, '元素插入');
      } else {
        scans += deliver(ctx, rec.add(chat, text('chunk ' + i)), ref(ui.pane), false, '文本插入');
      }
    }
    assert.equal(scans, 0, `500 条流式记录触发的标记扫描次数（改前 500），实际 ${scans}`);
    assert.deepEqual(selectionOf(h), ref(ui.pane));
  } finally { a.restore(); }
});

test('one relevant record inside a 500-record stream is read exactly once, at its own step', () => {
  const a = arm();
  try {
    const { h, ui, chat } = live(), ref = refReader(), ctx = { h, ui, pane: ui.pane, arm: a, log: [] };
    let scans = 0, atRelevant = 0;
    for (let i = 0; i < 500; i++) {
      if (i === 250) {
        ui.marker.setAttribute('data-model', 'GLM-5.4');
        atRelevant = deliver(ctx, rec.attr(ui.marker, 'data-model'), ref(ui.pane), true, '标记 data-model 变更');
      } else {
        scans += deliver(ctx, rec.add(chat, text('chunk ' + i)), ref(ui.pane), false, '文本插入');
      }
    }
    assert.equal(scans, 0, `无关记录触发的标记扫描次数（改前 499），实际 ${scans}`);
    assert.equal(atRelevant, 2, '标记 data-model 变更：读 1 次 + 选择变化的 render 再读 1 次');
    assert.deepEqual(selectionOf(h), { sid: 'sid_main', providerId: 'account:bigmodel-individual-coding-plan', modelId: 'GLM-5.4' });
  } finally { a.restore(); }
});

test('relevant changes are read synchronously and match the full-scan reference', () => {
  const a = arm();
  try {
    const { h, ui, chat } = live(), ref = refReader(), ctx = { h, ui, pane: ui.pane, arm: a, log: [] };
    assert.deepEqual(selectionOf(h), { sid: 'sid_main', providerId: 'account:bigmodel-individual-coding-plan', modelId: 'GLM-5.3' });
    const R = (pane) => ref(pane || ui.pane);

    ui.marker.setAttribute('data-model', 'deepseek-flash');
    deliver(ctx, rec.attr(ui.marker, 'data-model'), R(), true, '标记 data-model 变更');
    assert.equal(providerRequests(h).at(-1).panes['workspace-main'].modelId, 'deepseek-flash', '选择变化替换待发的 quota-providers 快照');
    ui.marker.setAttribute('data-provider', 'new-provider-ds');
    deliver(ctx, [rec.attr(ui.marker, 'data-provider'), rec.attr(ui.marker, 'data-provider')], R(), true, '同一批两条相关属性记录');

    /* 同名属性落在非标记元素上：读数不可能变 */
    chat.setAttribute('data-model', 'x'); chat.setAttribute('data-session-id', 'y');
    deliver(ctx, [rec.attr(chat, 'data-model'), rec.attr(chat, 'data-session-id')], R(), false, '非标记元素上的同名属性');

    /* 标记重建：旧节点移除 + 新节点插入，同一批 */
    ui.marker.remove();
    const rebuilt = ui.card.appendChild(new Element('span'));
    rebuilt.setAttribute('data-testid', 'v4-model-config');
    rebuilt.setAttribute('data-provider', 'new-provider-ds'); rebuilt.setAttribute('data-model', 'deepseek-v4');
    deliver(ctx, [rec.remove(ui.card, ui.marker), rec.add(ui.card, rebuilt)], R(), true, '标记重建');
    assert.equal(selectionOf(h).modelId, 'deepseek-v4');

    /* 标记移除：出现过标记 → 空选择（不是 null） */
    rebuilt.remove();
    deliver(ctx, rec.remove(ui.card, rebuilt), R(), true, '标记移除');
    assert.deepEqual(selectionOf(h), EMPTY);

    /* 嵌套会话 pane 包住新标记：标记不再归本 pane；插入的是外层包裹节点（子树含标记），选择不变 */
    const inner = ui.card.appendChild(new Element('div'));
    inner.setAttribute('data-testid', 'v4-session-pane-inner');
    const innerMarker = inner.appendChild(new Element('span'));
    innerMarker.setAttribute('data-testid', 'v4-model-config');
    innerMarker.setAttribute('data-provider', 'p-inner'); innerMarker.setAttribute('data-model', 'm-inner');
    deliver(ctx, rec.add(ui.card, inner), R(), true, '子树含标记的包裹节点插入');
    assert.deepEqual(selectionOf(h), EMPTY, '嵌套 pane 里的标记不借给本 pane');

    /* 包裹节点摘除后标记回到本 pane：移除的子树含标记 */
    inner.remove(); ui.card.appendChild(innerMarker);
    deliver(ctx, [rec.remove(ui.card, inner), rec.add(ui.card, innerMarker)], R(), true, '标记回到本 pane');
    assert.deepEqual(selectionOf(h), { sid: 'sid_main', providerId: 'p-inner', modelId: 'm-inner' });

    /* pane 切会话：data-session-id 变更 */
    ui.pane.sid = 'sid_next';
    deliver(ctx, rec.attr(ui.pane, 'data-session-id'), R(), true, 'pane 会话变更');
    assert.deepEqual(selectionOf(h), EMPTY, 'pane 换了会话：空选择（标记还在但不归本会话）');
    ui.pane.sid = 'sid_main';
    deliver(ctx, rec.attr(ui.pane, 'data-session-id'), R(), true, 'pane 会话切回');
    assert.deepEqual(selectionOf(h), { sid: 'sid_main', providerId: 'p-inner', modelId: 'm-inner' });

    /* 无关元素移除（输入框与标记都没动）与文本移除：不读 */
    const scratch = ui.pane.appendChild(new Element('div')); scratch.appendChild(new Element('i'));
    scratch.remove();
    deliver(ctx, rec.remove(ui.pane, scratch), R(), false, '不含标记的元素移除');
    deliver(ctx, rec.remove(chat, text('x')), R(), false, '文本移除');

    /* 空记录列表：无从判定，保守读 1 次；选择未变 → 不替换待发的 quota-providers 快照 */
    const pending = providerRequests(h).at(-1);
    assert.ok(pending, '此前已有待发的 quota-providers 快照');
    assert.equal(deliver(ctx, [], R(), true, '空记录列表'), 1, '空记录列表读 1 次');
    deliver(ctx, [], R(), true, '空记录列表再来一次');
    assert.ok(providerRequests(h).at(-1) === pending, '选择未变不替换待发的 quota-providers 快照');

    /* 输入框随容器被移除（容器里没有标记）：相关 → 读 1 次，但输入框已断连、没有 pane 可扫 → 0 次扫描 */
    deliver(ctx, rec.remove(ui.card, innerMarker), R(), true, '标记摘除');
    const host = ui.pane.appendChild(new Element('div'));
    host.appendChild(ui.editor);
    host.remove();
    assert.equal(deliver(ctx, rec.remove(ui.pane, host), ref(null), true, '输入框随无标记容器被移除'), 0,
      '输入框已断连：读到了但没有 pane 可扫');
    assert.deepEqual(selectionOf(h), EMPTY);

    assertScanLog(ctx);
  } finally { a.restore(); }
});

test('editor carried to another pane (no marker in the moved subtree) re-targets the observed pane', () => {
  const a = arm();
  try {
    const { h, ui } = live(), ref = refReader(), ctx = { h, ui, pane: ui.pane, arm: a, log: [] };
    assert.deepEqual(selectionOf(h), ref(ui.pane), '搬之前的选择');
    const host = ui.pane.appendChild(new Element('div'));
    host.appendChild(ui.editor);   // 输入框搬进独立容器（容器里没有标记）
    const other = h.body.appendChild(new Element());
    other.setAttribute('data-testid', 'v4-session-pane-split-b'); other.sid = 'sid_main';
    other.appendChild(host);
    deliver(ctx, rec.remove(ui.pane, host), ref(other), true, '输入框离开本 pane');
    assert.ok(quotaObserver(h, other), '观察器改挂到新 pane');
    assert.ok(!quotaObserver(h, ui.pane), '旧 pane 的观察器已断开');
    assert.deepEqual(selectionOf(h), EMPTY, '新 pane 里没有标记，但标记出现过 → 空选择');
    assertScanLog(ctx);
  } finally { a.restore(); }
});

test('records arriving after dispose never read the selection', () => {
  const a = arm();
  try {
    const { h, ui } = live();
    const observer = quotaObserver(h, ui.pane);
    assert.ok(observer);
    h.window.__zusageDispose();
    ui.marker.setAttribute('data-model', 'late');
    const before = a.counts.scans;
    observer.fn([rec.attr(ui.marker, 'data-model'), rec.add(ui.pane, new Element('i'))]);
    observer.fn([]);
    assert.equal(a.counts.scans, before, 'dispose 后迟到的记录不读');
  } finally { a.restore(); }
});
