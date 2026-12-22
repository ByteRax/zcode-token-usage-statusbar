const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'wb-overlay.cjs'), 'utf8');

/* 切出 PAGE_VERSION..push 段（注入器侧注入/探针/推送逻辑），挂到沙箱里做行为级验证。
   main() 的定时器与 python 子进程不在切片范围，tick 装配用源码级断言锁一行换装点。 */
const sliceStart = source.indexOf("const PAGE_VERSION = '");
const sliceEnd = source.indexOf('/* ---------- 主循环 ---------- */');
assert.ok(sliceStart > 0 && sliceEnd > sliceStart, 'wb-overlay.cjs 切片锚点失配');
const slice = source.slice(sliceStart, sliceEnd)
  + '\n__out = { PAGE_VERSION, PAGE_SCRIPT, inject, probeExpression, probeMounted, ensureInjected, push };';

function load() {
  const ctx = { __out: null, console };
  vm.createContext(ctx);
  vm.runInContext(slice, ctx, { filename: 'wb-overlay-injector-slice.cjs' });
  return ctx.__out;
}

const mod = load();
const PAGE_SCRIPT_BYTES = Buffer.byteLength(mod.PAGE_SCRIPT, 'utf8');

function stubCdp(behavior) {
  const calls = [];
  return {
    calls,
    call(method, params) {
      const expression = String((params && params.expression) || '');
      calls.push({ method, expression, bytes: Buffer.byteLength(expression, 'utf8') });
      return Promise.resolve(behavior(expression));
    },
  };
}

function stablePage(expr) {
  // 探针命中：返回 true；整份 PAGE_SCRIPT：返回 'injected'；推送：空对象
  if (expr.startsWith('!!(')) return { result: { value: true } };
  if (expr === mod.PAGE_SCRIPT) return { result: { value: 'injected' } };
  return {};
}

function pageEnv({ version, hasUpdate, bar } = {}) {
  const w = { __zusageWB_version: version === undefined ? mod.PAGE_VERSION : version };
  if (hasUpdate !== null) w.__zusageWB_update = function () {};   // null = 缺失
  return {
    window: w,
    document: {
      getElementById(id) {
        return id === 'zusage-wb-bar' ? (bar === undefined ? { isConnected: true } : bar) : null;
      },
    },
  };
}

function evalProbe(env) {
  const ctx = Object.assign({}, env);
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return vm.runInContext(mod.probeExpression(), ctx);
}

test('probe expression: 挂载且版本一致才判真（语义与 PAGE_SCRIPT 复用守卫一致）', () => {
  assert.equal(evalProbe(pageEnv({})), true);
  assert.equal(evalProbe(pageEnv({ version: 'wb-old' })), false);       // 版本不一致 → 全量注入
  assert.equal(evalProbe(pageEnv({ hasUpdate: null })), false);         // update 缺失 → 全量注入
  assert.equal(evalProbe(pageEnv({ bar: { isConnected: false } })), false);  // 节点被摘 → 全量注入
  assert.equal(evalProbe(pageEnv({ bar: null })), false);
});

test('probe expression: 极轻量（整份脚本的 1% 以下）', () => {
  const bytes = Buffer.byteLength(mod.probeExpression(), 'utf8');
  assert.ok(bytes < 300, 'probe 应在 300 字节内，实测 ' + bytes);
  assert.ok(bytes < PAGE_SCRIPT_BYTES / 100,
    'probe ' + bytes + 'B 应小于 PAGE_SCRIPT ' + PAGE_SCRIPT_BYTES + 'B 的 1%');
});

test('稳定态每拍：只发探针，不传整份 PAGE_SCRIPT', async () => {
  const cdp = stubCdp(stablePage);
  const injected = await mod.ensureInjected(cdp);
  assert.equal(injected, 'exists');
  assert.equal(cdp.calls.length, 1);
  assert.ok(cdp.calls[0].bytes < 300);
  // 一拍的完整形状（探针 + 数据推送）：2 次 evaluate，字节远小于旧行为
  await mod.push(cdp, { pct: 12.3 });
  assert.equal(cdp.calls.length, 2);
  const tickBytes = cdp.calls[0].bytes + cdp.calls[1].bytes;
  const oldTickBytes = PAGE_SCRIPT_BYTES + cdp.calls[1].bytes;
  assert.ok(tickBytes < oldTickBytes / 100,
    '稳定拍 ' + tickBytes + 'B 应小于旧每拍 ' + oldTickBytes + 'B 的 1%');
});

test('版本变化：探针失配 → 传输整份 PAGE_SCRIPT 自愈（重建后探针恢复命中）', async () => {
  let mounted = false;                       // 旧版本页面：探针失配
  const cdp = stubCdp((expr) => {
    if (expr.startsWith('!!(')) return { result: { value: mounted } };
    if (expr === mod.PAGE_SCRIPT) { mounted = true; return { result: { value: 'injected' } }; }
    return {};
  });
  assert.equal(await mod.ensureInjected(cdp), 'injected');   // 自愈拍：传整份
  assert.equal(cdp.calls.length, 2);
  assert.equal(cdp.calls[1].expression, mod.PAGE_SCRIPT);
  assert.equal(await mod.ensureInjected(cdp), 'exists');     // 之后恢复稳定拍
  assert.equal(cdp.calls.length, 3);
  assert.ok(cdp.calls[2].bytes < 300);
});

test('导航/上下文销毁（探针抛错）：当拍退回全量注入', async () => {
  const cdp = stubCdp((expr) => {
    if (expr.startsWith('!!(')) throw new Error('Execution context was destroyed');
    if (expr === mod.PAGE_SCRIPT) return { result: { value: 'injected' } };
    return {};
  });
  const injected = await mod.ensureInjected(cdp);
  assert.equal(injected, 'injected');
  assert.equal(cdp.calls.length, 2);
  assert.equal(cdp.calls[0].bytes < 300, true);
  assert.equal(cdp.calls[1].expression, mod.PAGE_SCRIPT);
});

test('节点丢失（bar isConnected=false）：探针失配走全量注入', async () => {
  let disconnected = true;
  const cdp = stubCdp((expr) => {
    if (expr.startsWith('!!(')) return { result: { value: !disconnected } };
    if (expr === mod.PAGE_SCRIPT) { disconnected = false; return { result: { value: 'injected' } }; }
    return {};
  });
  assert.equal(await mod.ensureInjected(cdp), 'injected');
  assert.equal(cdp.calls[1].expression, mod.PAGE_SCRIPT);
});

test('tick 装配：主循环经 ensureInjected（探针→按需全量），不再每拍无条件整份注入', () => {
  const main = source.slice(source.indexOf('async function main()'));
  assert.ok(main.includes('const injected = await ensureInjected(cdp);'),
    'tick 必须走 ensureInjected');
  assert.ok(!main.includes('await inject(cdp)'), 'tick 不得绕过探针直接整份注入');
});

/* ---------- 页面侧挂载逻辑（PAGE_SCRIPT 里的 mount + MutationObserver） ----------
 * 切出 mount() 到 staleTimer 之间的区段，放进带真实语义的迷你 DOM（锚点缓存 mountCard / mountRescan
 * 是区段外的 var，沙箱里预置）：
 * 首个 .cr-input-container 是锚点；条（bar）被宿主摘掉要在下一帧贴回；锚点没了回退 body（fallback 类）、
 * 回来再迁回。全页重查只在锚点缓存失效或候选增删时发生，条内更新与别处的流式改动不排帧、不查页。 */
const MOUNT_START = '  function mount(';
const MOUNT_END = '  var staleTimer = setInterval(function(){';
const mountA = source.indexOf(MOUNT_START), mountB = source.indexOf(MOUNT_END);
assert.ok(mountA > 0 && mountB > mountA, 'wb-overlay.cjs 挂载区段锚点失配');
const MOUNT_BLOCK = source.slice(mountA, mountB);

function page() {
  function node(tag, classes) {
    const el = { nodeType: 1, tag, classes: new Set(classes || []), children: [], parentElement: null, text: '' };
    el.classList = { contains: (c) => el.classes.has(c), add: (c) => el.classes.add(c), remove: (c) => el.classes.delete(c) };
    Object.defineProperty(el, 'isConnected', {
      get() { for (let p = el; p; p = p.parentElement) if (p.nodeType === 9) return true; return false; },
    });
    el.matches = (sel) => sel === '.cr-input-container' && el.classes.has('cr-input-container');
    el.contains = (n) => { for (let p = n; p; p = p.parentElement) if (p === el) return true; return false; };
    el.querySelector = (sel) => {
      for (const c of el.children) { if (c.matches(sel)) return c; const hit = c.querySelector(sel); if (hit) return hit; }
      return null;
    };
    el.appendChild = (c) => {
      if (c.parentElement) c.parentElement.children.splice(c.parentElement.children.indexOf(c), 1);
      c.parentElement = el; el.children.push(c); return c;
    };
    el.removeChild = (c) => { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parentElement = null; return c; };
    return el;
  }
  const root = node('#document'); root.nodeType = 9;
  const body = node('body'); root.appendChild(body);
  const timeline = node('div', ['chat-timeline']); body.appendChild(timeline);
  const card = node('div', ['cr-input-container']); body.appendChild(card);
  const bar = node('div', ['zusage-wb-bar']);
  const raf = [];
  let moInstance = null;
  const p = {
    body, timeline, card, bar, raf, queries: 0,
    node,
    text: () => ({ nodeType: 3 }),
    fire(records) {   // 真实 MutationRecord 恒带 addedNodes / removedNodes 两个数组
      assert.ok(moInstance && moInstance.observing, '观察器已挂');
      moInstance.cb(records.map((r) => ({ addedNodes: [], removedNodes: [], ...r })));
    },
    flush() { const q = raf.splice(0); for (const fn of q) fn(); return q.length; },
    ctx: null,
  };
  const ctx = {
    bar,
    mountCard: null, mountRescan: true,
    document: {
      body,
      querySelector(sel) {
        assert.equal(sel, '.cr-input-container', '页面侧只按这个选择器查锚点');
        p.queries++;
        return root.querySelector(sel);
      },
    },
    MutationObserver: class { constructor(cb) { this.cb = cb; this.observing = false; moInstance = this; } observe() { this.observing = true; } disconnect() { this.observing = false; } },
    requestAnimationFrame: (fn) => { raf.push(fn); return raf.length; },
    __out: null,
  };
  vm.createContext(ctx);
  vm.runInContext(MOUNT_BLOCK + '\n__out = { mount: mount };', ctx, { filename: 'wb-overlay-mount-slice.js' });
  p.ctx = ctx;
  return p;
}

test('WB mount：首挂进输入卡；条内更新与无关流式改动不排帧不查页；条被摘按缓存锚点贴回', () => {
  const p = page();   // 区段自带的首次 mount() 已执行
  assert.equal(p.bar.parentElement, p.card, '挂进输入卡');
  const q0 = p.queries;
  assert.equal(q0, 1, '首挂查一次页');
  /* 别处的流式文字 + 条内数值更新：与锚点无关 */
  p.fire([{ target: p.timeline, addedNodes: [p.text()] }, { target: p.bar, addedNodes: [p.text()], removedNodes: [p.text()] }]);
  assert.equal(p.raf.length, 0, '无关更新不排帧');
  p.flush();
  assert.equal(p.queries, q0, '无关更新不查页');
  assert.equal(p.bar.parentElement, p.card);
  /* 宿主重渲染摘掉了条：下一帧贴回同一张卡，不重查 */
  p.card.removeChild(p.bar);
  assert.equal(p.bar.isConnected, false);
  p.fire([{ target: p.card, removedNodes: [p.bar] }]);
  assert.equal(p.raf.length, 1, '条被摘排一帧');
  p.flush();
  assert.equal(p.bar.parentElement, p.card, '贴回原卡');
  assert.equal(p.queries, q0, '贴回不查页');
  /* 贴回自己产生的记录不触发新一轮 */
  p.fire([{ target: p.card, addedNodes: [p.bar] }]);
  assert.equal(p.raf.length, 0);
  assert.equal(p.bar.classList.contains('fallback'), false);
});

test('WB mount：锚点被移除回退 body（fallback 类）并重查；卡片回来迁回；fallback 态的无关更新不排帧', () => {
  const p = page();
  const q0 = p.queries;
  p.body.removeChild(p.card);
  p.fire([{ target: p.body, removedNodes: [p.card] }]);
  p.flush();
  assert.equal(p.bar.parentElement, p.body, '回退到 body');
  assert.equal(p.bar.classList.contains('fallback'), true, '带 fallback 定位类');
  assert.equal(p.queries, q0 + 1, '锚点没了重查一次');
  p.fire([{ target: p.timeline, addedNodes: [p.node('span')] }]);
  assert.equal(p.raf.length, 0, 'fallback 态无关更新不排帧');
  const card2 = p.node('div', ['cr-input-container']);
  p.body.appendChild(card2);
  p.fire([{ target: p.body, addedNodes: [card2] }]);
  p.flush();
  assert.equal(p.bar.parentElement, card2, '卡片回来迁回');
  assert.equal(p.bar.classList.contains('fallback'), false, '摘掉 fallback');
  assert.equal(p.queries, q0 + 2);
});

test('WB mount：旧卡仍连着时，前面插入新卡要重选首个、插在后面不动；包装整体替换跟着新卡走', () => {
  const p = page();
  const q0 = p.queries;
  const front = p.node('div', ['cr-input-container']);
  p.body.children.unshift(front); front.parentElement = p.body;   // 插在旧卡前面
  p.fire([{ target: p.body, addedNodes: [front] }]);
  p.flush();
  assert.equal(p.bar.parentElement, front, '首个匹配换成新卡，条跟过去');
  assert.equal(p.queries, q0 + 1);
  const back = p.node('div', ['cr-input-container']);
  p.body.appendChild(back);
  p.fire([{ target: p.body, addedNodes: [back] }]);
  p.flush();
  assert.equal(p.bar.parentElement, front, '插在后面的卡不抢条');
  assert.equal(p.queries, q0 + 2);
  /* 宿主把包着输入卡的包装整体换掉：旧包装（三张旧卡与条一起）摘除、新包装（含新卡）插入 */
  const wrapOld = p.node('section');
  for (const c of [front, p.card, back]) { p.body.removeChild(c); wrapOld.appendChild(c); }
  const wrapNew = p.node('section'); const cardNew = p.node('div', ['cr-input-container']);
  wrapNew.appendChild(cardNew); p.body.appendChild(wrapNew);
  p.fire([{ target: p.body, removedNodes: [wrapOld], addedNodes: [wrapNew] }]);
  p.flush();
  assert.equal(p.bar.parentElement, cardNew, '条挂到新包装里的新卡');
  assert.equal(p.queries, q0 + 3);
});

test('WB mount：数据拍兜底重选——只改 class 出现的候选（观察器看不见）由 mount(true) 接住；update 不再自己查页', () => {
  const p = page();
  const q0 = p.queries;
  const late = p.node('div');
  p.body.children.unshift(late); late.parentElement = p.body;
  late.classes.add('cr-input-container');   // 只改属性：没有 childList 记录
  p.fire([]);
  p.flush();
  assert.equal(p.bar.parentElement, p.card, '没有相关记录时仍挂在旧卡');
  assert.equal(p.queries, q0, '也不查页');
  assert.equal(p.ctx.__out.mount(true), true);
  assert.equal(p.bar.parentElement, late, '数据拍重选到首个匹配');
  assert.equal(p.queries, q0 + 1);
  const upd = source.slice(source.indexOf('  window.__zusageWB_update = function(d){'), source.indexOf('  window.__zusageWB_destroy'));
  assert.ok(upd.length > 100, 'update 区段切出来了');
  assert.equal((upd.match(/document\.querySelector\('\.cr-input-container'\)/g) || []).length, 0, 'update 不再为 fallback 类另查一次页');
  assert.match(upd, /var inCard = mount\(true\);/, 'update 复用 mount 的挂载结果');
  assert.match(upd, /\+ \(inCard \? '' : ' fallback'\)/, 'fallback 类按挂载位置补回');
});
