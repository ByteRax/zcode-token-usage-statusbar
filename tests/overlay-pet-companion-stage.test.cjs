'use strict';
// PC4 Beta 表现层舞台测试（A07）：vm + 全注入桩（doc/mascotApi/dialogue/corpus/semantics/rng/now），
// dialogue 用真分片（05-pet-dialogue.js）加查询捕获包装，语料用受控夹具（含 HTML 注入串）。
// 断言面：semanticId→category 映射逐项、dropped/displayed 的 recentRing 记账、单舞台租约顶替、
// clearBubble 两种模式、textContent 无 HTML 注入、playAnim 去重与降级链、cancel 两 scope、
// TTL/撤泡全程 pump 驱动（源码断言零 setTimeout/setInterval/rAF）、事实标签表、锚点几何。
// 结算语义提醒：showBubble 的 Promise 在「下一次 pump 观察到租约仍活着」时才结算 displayed——
// 测试里凡是 await displayed，都必须先 pump 一次（被顶替/取消/无语料等 dropped 是同步结算）。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pet-companion-stage.js');
const DIALOGUE = readOverlayPart('05-pet-dialogue.js');

function makeEl(tag, opts = {}) {
  const attrs = Object.assign({}, opts.attrs || {});
  const el = {
    nodeType: 1,
    tagName: String(tag || 'DIV').toUpperCase(),
    className: opts.className || '',
    style: {},
    children: [],
    childNodes: [],
    textContent: '',
    title: '',
    offsetWidth: opts.offsetWidth || 0,
    offsetHeight: opts.offsetHeight || 0,
    isConnected: true,
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      Object.defineProperty(child, 'parentNode', { value: this, writable: true, configurable: true, enumerable: false });
      this.children.push(child);
      this.childNodes.push(child);
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      const j = this.childNodes.indexOf(child);
      if (j >= 0) this.childNodes.splice(j, 1);
      if (child.parentNode === this) child.parentNode = null;
      return child;
    },
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      this.isConnected = false;
    },
    getBoundingClientRect: typeof opts.rect === 'function' ? opts.rect
      : opts.rect ? (() => opts.rect)
      : (() => ({ left: 0, top: 0, right: 400, bottom: 56, width: 400, height: 56 })),
  };
  return el;
}

// 语料夹具（短小受控；personas 全六人格，topics general——pick 的宽松链可全库兜底）
function entry(id, category, subtype, zh, en) {
  return { id, category, subtype, zh, en, topics: ['general'], personas: ['default', 'worker', 'tech', 'gentle', 'playful', 'calm'], tone: 'neutral', weight: 3 };
}
const FX = [
  entry('w.t.1', 'work', 'thinking', '想一件事', 'thinking one'),
  entry('w.t.2', 'work', 'thinking', '再想一件事', 'thinking two'),
  entry('w.ty.1', 'work', 'typing', '敲字符 <img src=x onerror="alert(1)">', 'typing <b>bold</b>'),
  entry('w.s.1', 'work', 'success', '做完了', 'done deal'),
  entry('w.e.1', 'work', 'error', '出岔子了', 'it broke'),
  entry('d.i.1', 'daily', 'idle', '发会儿呆', 'zone out'),
  entry('g.1', 'greeting', '', '嗨', 'hi there'),
  entry('dr.1', 'dream', 'clouds', '梦见云', 'dream of clouds'),
  entry('c.s.1', 'care', 'sedentary', '起身走走', 'stand up walk'),
  entry('c.l.1', 'care', 'latenight', '夜深了', 'late night now'),
  entry('m.k.1', 'meme', 'kyun', '心动了 <svg onload=x>', 'kyun <svg>'),
];

function makeMascotApi(stageEl, actorEl) {
  const api = {
    anchor: { element: actorEl, stage: stageEl, x: 100, y: 60, bottomY: 100, headTop: 16, placed: true },
    animCalls: [],
    animOk: { happy: true, thinking: true },
    getStageAnchor() { return this.anchor; },
    playAnim(pk, req, id) { this.animCalls.push([pk, req, id]); return !!this.animOk[id]; },
  };
  return api;
}

function createHarness(opts = {}) {
  const stageEl = makeEl('DIV', { className: 'zu-mascot-stage', rect: opts.stageRect });
  const actorEl = makeEl('DIV', { className: 'zu-mascot-actor' });
  stageEl.appendChild(actorEl);
  const doc = { createElement(tag) { return makeEl(tag); } };
  const ring = Array.isArray(opts.recentRing) ? opts.recentRing : [];
  const captured = [];
  const dsb = {};
  vm.createContext(dsb);
  vm.runInContext(DIALOGUE + '\nthis.ZU_PC4_DIALOGUE = ZU_PC4_DIALOGUE;', dsb);
  const realDialogue = dsb.ZU_PC4_DIALOGUE;
  const dialogue = {
    pick(entries, query, pickOpts) {
      captured.push(JSON.parse(JSON.stringify(query)));
      return realDialogue.pick(entries, query, pickOpts);
    },
  };
  const mascotApi = makeMascotApi(stageEl, actorEl);
  let now = opts.now === undefined ? 1000 : opts.now;
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(SRC + '\nthis.ZU_PC4_STAGE = ZU_PC4_STAGE;', sb);
  const ZU_PC4_STAGE = sb.ZU_PC4_STAGE;
  const inst = ZU_PC4_STAGE.create({
    doc,
    mascotApi,
    dialogue,
    corpus: { entries: opts.entries === undefined ? FX : opts.entries },
    semantics: { MEMES: [{ id: 'kyun' }, { id: 'omg' }] },
    rng: () => 0,
    lang: opts.lang || 'zh',
    personaOf: opts.personaOf || (() => 'default'),
    recentRing: ring,
    now: () => now,
  });
  return {
    stageEl, actorEl, ring, dialogue, mascotApi, inst, captured,
    setNow(v) { now = v; },
    getNow() { return now; },
    showSettled(spec) {   // 展示并在当前时刻结算（displayed 路径的测试助手）
      const p = inst.showBubble(spec);
      inst.pump(now + 100);
      return p;
    },
  };
}

const bubblesIn = (stageEl) => stageEl.children.filter((c) => c.className === 'zu-pc4-bubble');

test('top-level evaluation has zero side effects and factory fails closed on missing injections', () => {
  const sb = { console };
  vm.createContext(sb);
  vm.runInContext(SRC, sb);
  assert.equal(typeof sb.ZU_PC4_STAGE.create, 'function');
  assert.equal(sb.ZU_PC4_STAGE.create({}), null, 'no doc/mascotApi/dialogue → null');
  assert.equal(sb.ZU_PC4_STAGE.create({ doc: { createElement() {} } }), null);
  assert.equal(sb.ZU_PC4_STAGE.create({ doc: { createElement() {} }, mascotApi: { getStageAnchor() {}, playAnim() {} } }), null);
});

test('semanticId → category/subtype 映射逐项（裁决：terminal→work.success/error、care:lateNight→latenight、idle→daily.idle）', async () => {
  const h = createHarness();
  const cases = [
    ['work:thinking', 'work', 'thinking'],
    ['work:typing', 'work', 'typing'],
    ['work:tool', 'work', 'tool'],
    ['work:subagent', 'work', 'subagent'],
    ['work:compacting', 'work', 'compacting'],
    ['terminal:success', 'work', 'success'],
    ['terminal:error', 'work', 'error'],
    ['idle', 'daily', 'idle'],
    ['greeting', 'greeting', undefined],
    ['dream', 'dream', undefined],
    ['care:sedentary', 'care', 'sedentary'],
    ['care:stalled', 'care', 'stalled'],
    ['care:return', 'care', 'return'],
    ['care:lateNight', 'care', 'latenight'],   // 语料 subtype 全小写
    ['meme:kyun', 'meme', 'kyun'],
    ['meme:omg', 'meme', 'omg'],
  ];
  for (const [semanticId, category, subtype] of cases) {
    const ringAtShow = h.ring.slice();   // 快照：excludeRecent 是 capture 时刻的 ring（settle 后 ring 会推进）
    const p = h.inst.showBubble({ actorKey: 'native:g', semanticId, priority: 6 });
    h.inst.pump(h.getNow() + 100);
    assert.equal(await p, 'displayed', semanticId + ' shows');
    assert.equal(h.captured.length, 1, semanticId + ' reaches the dialogue picker');
    const q = h.captured[0];
    assert.equal(q.category, category, semanticId + ' maps category');
    assert.equal(q.subtype, subtype, semanticId + ' maps subtype');
    assert.equal(q.persona, 'default');
    assert.equal(q.lang, 'zh');
    assert.deepEqual(q.excludeRecent, ringAtShow);
    h.captured.length = 0;
  }
  // 未知 semanticId 与未注册梗：直接 dropped，不进选择器
  let out = await h.inst.showBubble({ actorKey: 'native:g', semanticId: 'weather:rain' });
  assert.equal(out, 'dropped');
  out = await h.inst.showBubble({ actorKey: 'native:g', semanticId: 'meme:doge' });   // 夹具 MEMES 只有 kyun/omg
  assert.equal(out, 'dropped', 'unregistered meme id fails closed');
  assert.equal(h.captured.length, 0, 'gate rejects before the picker');
});

test('no corpus entry → dropped and the recentRing stays clean; displayed pushes the entry id', async () => {
  const h = createHarness({ entries: FX.filter((e2) => e2.category !== 'work') });
  const dropped = await h.inst.showBubble({ actorKey: 'native:g', semanticId: 'work:thinking', priority: 4 });
  assert.equal(dropped, 'dropped', 'no matching corpus → dropped synchronously');
  assert.equal(h.ring.length, 0, 'dropped never pushes the ring');

  const h2 = createHarness();
  const ok = await h2.showSettled({ actorKey: 'native:g', semanticId: 'work:thinking', priority: 4 });
  assert.equal(ok, 'displayed');
  assert.deepEqual(h2.ring, ['w.t.1'], 'displayed pushes the entry id (rng=0 picks the first)');
  h2.mascotApi.anchor = null;
  const noActor = await h2.inst.showBubble({ actorKey: 'native:x', semanticId: 'idle', priority: 6 });
  assert.equal(noActor, 'dropped', 'no anchor → dropped');
});

test('single stage lease: higher/equal priority preempts (old pending → dropped), lower priority stays silent', async () => {
  // 协议口径（05-pet-companion-core priorityRank）：数字越小越优先（fact:0, manual:1, terminal:2, work:4, idle:6, dream:7）
  const h = createHarness();
  const first = h.inst.showBubble({ actorKey: 'native:g', semanticId: 'work:thinking', priority: 4, requestId: 'r1' });
  const second = h.inst.showBubble({ actorKey: 'native:g', semanticId: 'idle', priority: 1, requestId: 'r2' });
  assert.equal(await first, 'dropped', 'preempted before its display settles → dropped');
  assert.equal(bubblesIn(h.stageEl).length, 1, 'one bubble per stage');
  h.inst.pump(h.getNow() + 100);
  assert.equal(await second, 'displayed');
  assert.deepEqual(h.ring, ['d.i.1'], 'only the surviving bubble records history');

  const low = await h.inst.showBubble({ actorKey: 'native:g', semanticId: 'work:typing', priority: 7 });
  assert.equal(low, 'dropped', 'lower priority (larger rank number) is silent');
  assert.equal(bubblesIn(h.stageEl).length, 1);
  assert.deepEqual(h.ring, ['d.i.1']);
});

test('clearBubble: lines.flavor keeps the status label; no lines clears the whole bubble', async () => {
  const h = createHarness();
  const shown = await h.showSettled({ actorKey: 'native:g', semanticId: 'work:thinking', priority: 4 });
  assert.equal(shown, 'displayed');
  h.inst.applyStatus('native:g', 'thinking');
  let bubble = bubblesIn(h.stageEl)[0];
  assert.equal(bubble.children[1].textContent.length > 0, true);
  assert.equal(bubble.children[0].textContent, '思考中');

  h.inst.clearBubble('native:g', { flavor: 1 });
  bubble = bubblesIn(h.stageEl)[0];
  assert.ok(bubble, 'flavor-only clear keeps the bubble');
  assert.equal(bubble.children[1].textContent, '', 'flavor cleared');
  assert.equal(bubble.children[0].textContent, '思考中', 'label kept');

  h.inst.clearBubble('native:g');
  assert.equal(bubblesIn(h.stageEl).length, 1, 'retirement animates first (pump removes)');
  h.inst.pump(h.getNow() + 200);
  assert.equal(bubblesIn(h.stageEl).length, 0, 'whole bubble gone after the retire window');

  h.inst.applyStatus('native:g', 'tool');
  assert.equal(bubblesIn(h.stageEl).length, 1, 'status-only bubble can be re-created');
  h.inst.clearBubble('native:g');
  h.inst.pump(h.getNow() + 400);
  assert.equal(bubblesIn(h.stageEl).length, 0);
});

test('applyStatus uses the fact table only; unknown/empty hides the label and empties the bubble', () => {
  const h = createHarness({ lang: 'zh' });
  h.inst.applyStatus('native:g', 'thinking');
  let bubble = bubblesIn(h.stageEl)[0];
  assert.ok(bubble, 'status-only bubble is created');
  assert.equal(bubble.children[0].textContent, '思考中');
  assert.equal(bubble.children[0].getAttribute('role'), 'status', 'only the fact line enters the live region');
  assert.equal(bubble.children[1].getAttribute('aria-hidden'), 'true', 'flavor line is aria-hidden');
  assert.ok(String(bubble.style.cssText).indexOf('pointer-events:none') >= 0, 'the bubble never blocks input/approval cards');

  h.inst.applyStatus('native:g', 'subagent');
  assert.equal(bubblesIn(h.stageEl)[0].children[0].textContent, '子代理运行中');
  h.inst.applyStatus('native:g', 'unknown');
  assert.equal(bubblesIn(h.stageEl)[0].children[0].style.display, 'none', 'unknown phase hides the label');
  h.inst.pump(h.getNow() + 200);
  assert.equal(bubblesIn(h.stageEl).length, 0, 'label gone with no flavor → bubble removed');

  const he = createHarness({ lang: 'en' });
  he.inst.applyStatus('native:g', 'success');
  assert.equal(bubblesIn(he.stageEl)[0].children[0].textContent, 'Done');
  he.inst.applyStatus('native:g', '');
  assert.equal(bubblesIn(he.stageEl)[0].children[0].style.display, 'none');
});

test('terminal labels retire on their own TTL; a following phase label survives past it', () => {
  const h = createHarness({ lang: 'zh' });
  h.inst.applyStatus('native:g', 'success');
  assert.ok(bubblesIn(h.stageEl)[0], 'terminal label bubble is created');
  h.inst.pump(h.getNow() + 1000);
  assert.equal(bubblesIn(h.stageEl).length, 1, 'still inside the terminal TTL');
  h.inst.pump(h.getNow() + 11000);   // TTL 已过：进退场过渡
  h.inst.pump(h.getNow() + 11500);   // 退场窗口后摘 DOM
  assert.equal(bubblesIn(h.stageEl).length, 0, 'terminal label retires without waiting for the next phase');

  const h2 = createHarness({ lang: 'zh' });
  h2.inst.applyStatus('native:g', 'success');
  h2.inst.applyStatus('native:g', 'thinking');   // 终态后立刻开新一轮
  h2.inst.pump(h2.getNow() + 11000);
  h2.inst.pump(h2.getNow() + 11500);   // 过退场窗：旧 TTL 若未清（非终态保留原值），泡此刻已被摘除
  const b2 = bubblesIn(h2.stageEl)[0];
  assert.ok(b2, 'running label survives past the old terminal TTL');
  assert.equal(b2.children[0].textContent, '思考中');
});

test('terminal label on a flavor bubble keeps the flavor TTL (no overwrite)', async () => {
  const h3 = createHarness({ lang: 'zh' });
  const shown = h3.showSettled({ actorKey: 'native:g', semanticId: 'work:thinking', priority: 4, ttlMs: 6000 });
  h3.inst.pump(h3.getNow() + 100);
  h3.inst.applyStatus('native:g', 'success');   // flavor 泡挂终态标签：TTL 归 flavor 收口，不被终态 TTL 覆盖
  assert.equal(bubblesIn(h3.stageEl)[0].children[0].textContent, '已完成');
  h3.inst.pump(h3.getNow() + 7000);   // flavor TTL（6s）生效即撤；若被终态 TTL（10s）覆盖则仍在
  h3.inst.pump(h3.getNow() + 7500);
  assert.equal(bubblesIn(h3.stageEl).length, 0, 'flavor expiry governs; terminal TTL never overwrites it');
  await shown;
});

test('terminal label on a resident work bubble retires even after the flavor line is cleared', async () => {
  const h4 = createHarness({ lang: 'zh' });
  const p4 = h4.inst.showBubble({ actorKey: 'native:g', semanticId: 'work:thinking', priority: 4 });   // chatty 档常驻台词泡（无 ttlMs → expiresAt=null）
  h4.inst.pump(h4.getNow() + 100);
  assert.equal(await p4, 'displayed');
  h4.inst.applyStatus('native:g', 'success');      // verified 终态投影落在台词泡上（hasFlavor=true）
  h4.inst.clearBubble('native:g', { flavor: 1 });  // 引擎随后清 flavor 行（core terminal 收口）
  const b4 = bubblesIn(h4.stageEl)[0];
  assert.ok(b4, 'bubble stays with the label after the flavor clear');
  assert.equal(b4.children[0].textContent, '已完成');
  assert.equal(b4.children[1].textContent, '', 'flavor line cleared');
  h4.inst.pump(h4.getNow() + 11000);
  h4.inst.pump(h4.getNow() + 11500);
  assert.equal(bubblesIn(h4.stageEl).length, 0, 'resident bubble carrying the terminal label retires too');
});

test('textContent safety: corpus text never enters HTML parsing (XSS fixture stays raw text)', async () => {
  const h = createHarness();
  await h.showSettled({ actorKey: 'native:g', semanticId: 'work:typing', priority: 4 });
  const flavor = bubblesIn(h.stageEl)[0].children[1];
  assert.equal(flavor.textContent, '敲字符 <img src=x onerror="alert(1)">', 'raw text assigned verbatim');
  assert.equal(flavor.children.length, 0, 'no child elements were created');
  assert.ok(!SRC.includes('innerHTML'), 'stage shard never touches innerHTML');
});

test('playAnim: mascot mapping first, fallback pose second, none last; requestId dedup (LRU ≤8)', () => {
  const h = createHarness();
  assert.equal(h.inst.playAnim('native:g', 'r1', 'cheer'), true, 'semantic miss → fallback happy hits');
  assert.deepEqual(h.mascotApi.animCalls, [['native:g', 'r1', 'cheer'], ['native:g', 'r1', 'happy']]);
  const n1 = h.mascotApi.animCalls.length;
  assert.equal(h.inst.playAnim('native:g', 'r1', 'cheer'), true, 'duplicate requestId is idempotent-true');
  assert.equal(h.mascotApi.animCalls.length, n1, 'dedup does not replay');

  assert.equal(h.inst.playAnim('native:g', 'r2', 'happy'), true, 'direct mascot hit fires once');
  assert.deepEqual(h.mascotApi.animCalls[n1], ['native:g', 'r2', 'happy']);

  assert.equal(h.inst.playAnim('native:g', 'r3', 'meme-prop'), false, '"" fallback ends the chain (no empty frame)');
  assert.deepEqual(h.mascotApi.animCalls[n1 + 1], ['native:g', 'r3', 'meme-prop']);

  assert.equal(h.inst.playAnim('native:g', 'r4', 'think'), true, 'think → thinking fallback');
  assert.deepEqual(h.mascotApi.animCalls[n1 + 3], ['native:g', 'r4', 'thinking']);

  for (let i = 0; i < 10; i++) h.inst.playAnim('native:g', 'burst' + i, 'meme-prop');
  const beforeEvict = h.mascotApi.animCalls.length;
  assert.equal(h.inst.playAnim('native:g', 'r1', 'cheer'), true, 'r1 evicted from the LRU (≤8) → the chain replays');
  assert.equal(h.mascotApi.animCalls.length, beforeEvict + 2, 'replay re-fires cheer + happy');
});

test('cancel: grant:<requestId> and candidate:<id> both retire the lease; unknown scopes are no-ops', async () => {
  const h = createHarness();
  const a = h.inst.showBubble({ actorKey: 'native:g', semanticId: 'idle', priority: 6, requestId: 'rA', candidateId: 'cA' });
  h.inst.cancel('grant:rA');
  assert.equal(await a, 'dropped');
  h.inst.pump(h.getNow() + 200);
  assert.equal(bubblesIn(h.stageEl).length, 0);

  const b = h.inst.showBubble({ actorKey: 'native:g', semanticId: 'care:sedentary', priority: 3, requestId: 'rB', candidateId: 'cB' });
  h.inst.cancel('candidate:cB');
  assert.equal(await b, 'dropped');
  h.inst.pump(h.getNow() + 400);
  assert.equal(bubblesIn(h.stageEl).length, 0);
  assert.deepEqual(h.ring, [], 'cancelled bubbles never push the ring');

  h.inst.cancel('grant:unknown');
  h.inst.cancel('candidate:never-registered');
  h.inst.cancel('weird-scope');
  h.inst.cancel('');
  assert.equal(bubblesIn(h.stageEl).length, 0, 'unknown scopes do nothing');
});

test('TTL: display settles at the first pump; expiry retires via the pump (no timers anywhere)', async () => {
  const h = createHarness();
  const p = h.inst.showBubble({ actorKey: 'native:g', semanticId: 'idle', priority: 6, ttlMs: 500 });
  h.inst.pump(1100);
  assert.equal(await p, 'displayed', 'alive at first pump → displayed');
  assert.deepEqual(h.ring, ['d.i.1']);
  h.inst.pump(1400);
  assert.equal(bubblesIn(h.stageEl).length, 1);
  h.inst.pump(1600);   // 1600 ≥ 1000+500 → 退场开始
  assert.equal(bubblesIn(h.stageEl).length, 1, 'retirement animates first');
  h.inst.pump(1800);   // 越过退场窗口 → 摘除
  assert.equal(bubblesIn(h.stageEl).length, 0);

  // TTL 在首个 pump 前已过 → dropped 且不进 ring
  const h2 = createHarness();
  const q = h2.inst.showBubble({ actorKey: 'native:g', semanticId: 'idle', priority: 6, ttlMs: 100 });
  h2.inst.pump(2000);
  assert.equal(await q, 'dropped', 'expired before any pump observed it');
  assert.deepEqual(h2.ring, []);

  // 源码断言：表现分片零定时器（TTL/退场全由调用方 pump 驱动；\s*\( 只认真实调用，注释提及不误报）
  assert.ok(!/\bsetTimeout\s*\(/.test(SRC), 'no setTimeout call in the stage shard');
  assert.ok(!/\bsetInterval\s*\(/.test(SRC), 'no setInterval call in the stage shard');
  assert.ok(!/\brequestAnimationFrame\s*\(/.test(SRC), 'no rAF call in the stage shard');
});

test('placement: head −6px anchor, stage clamping and the viewport flip below the actor', async () => {
  // 正常：贴可见头顶上方 6px、左右夹紧舞台
  const h = createHarness({ stageRect: { left: 0, top: 50, right: 400, bottom: 106, width: 400, height: 56 } });
  await h.showSettled({ actorKey: 'native:g', semanticId: 'idle', priority: 6 });
  const el = bubblesIn(h.stageEl)[0];
  el.offsetWidth = 200; el.offsetHeight = 40;
  h.inst.pump(1150);   // 重定位读真实尺寸
  // vy = 50 + 60 − 40 − 6 = 64 ≥ 8 → top = 60 − 40 − 6 = 14；left = 100 − 100 = 0 → 夹紧到 4
  assert.equal(el.style.top, '14px');
  assert.equal(el.style.left, '4px');
  assert.ok(String(el.style.cssText).indexOf('max-width:260px') >= 0, 'max-width 260px（夹具不解析 cssText，按原文断言）');

  // 视口顶放不下 → 下翻到角色下方 6px；右侧夹紧
  const h2 = createHarness({ stageRect: { left: 0, top: 0, right: 400, bottom: 56, width: 400, height: 56 } });
  h2.mascotApi.anchor = { element: h2.actorEl, stage: h2.stageEl, x: 390, y: 30, bottomY: 100, headTop: 16, placed: true };
  await h2.showSettled({ actorKey: 'native:g', semanticId: 'idle', priority: 6 });
  const el2 = bubblesIn(h2.stageEl)[0];
  el2.offsetWidth = 200; el2.offsetHeight = 40;
  h2.inst.pump(1150);
  // vy = 0 + 30 − 40 − 6 < 8 → top = bottomY + 6 = 106；left = 290 → 290+200 > 396 → 夹到 196
  assert.equal(el2.style.top, '106px');
  assert.equal(el2.style.left, '196px');
});

test('actor loss and dispose: lease retires, DOM leaves the stage', async () => {
  const h = createHarness();
  await h.showSettled({ actorKey: 'native:g', semanticId: 'idle', priority: 6 });
  h.mascotApi.anchor = null;   // 角色下场：getStageAnchor → null
  h.inst.pump(h.getNow() + 200);
  h.inst.pump(h.getNow() + 500);
  assert.equal(bubblesIn(h.stageEl).length, 0, 'bubble follows its actor away');

  const h2 = createHarness();
  h2.inst.showBubble({ actorKey: 'native:g', semanticId: 'idle', priority: 6 });
  h2.inst.applyStatus('native:g', 'typing');
  h2.inst.dispose();
  h2.inst.pump(h2.getNow() + 500);
  assert.equal(bubblesIn(h2.stageEl).length, 0, 'dispose removes everything immediately');
});
