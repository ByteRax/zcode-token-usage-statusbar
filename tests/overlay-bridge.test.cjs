const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(process.env.ZUSAGE_TEST_OVERLAY_SOURCE || path.join(__dirname, '..', 'overlay.js'), 'utf8');
const turnStatsSource = fs.readFileSync(path.join(__dirname, '..', 'turn-stats.js'), 'utf8');

/* 与真实 DOM 语义对齐的最小选择器匹配：覆盖本测试构造的节点形态。 */
function datasetKey(attribute) {   // data-turn-id → dataset.turnId（真实 dataset 键不含前缀）
  return camel(attribute.replace(/^data-/, ''));
}
function camel(attribute) {
  return attribute.replace(/-(.)/g, (_, c) => c.toUpperCase());
}
function selectorMatches(el, selector) {
  for (const raw of String(selector).split(',')) {
    const sel = raw.trim();
    if (!sel) continue;
    let hit = false;
    if (sel === 'blockquote p') {
      hit = el.tagName === 'P' && el.parentElement && el.parentElement.tagName === 'BLOCKQUOTE';
    } else if (/^[a-z]+$/.test(sel)) {
      hit = el.tagName === sel.toUpperCase();
    } else if (/^\.[\w-]+$/.test(sel)) {
      hit = String(el.className || '').split(/\s+/).includes(sel.slice(1));
    } else if (/^([a-z]+)?((\[[\w-]+\])+)$/.test(sel)) {
      const tag = (sel.match(/^([a-z]+)?/) || [])[1];
      const attrs = [...sel.matchAll(/\[([\w-]+)\]/g)].map(m => datasetKey(m[1]));
      hit = attrs.every(a => a in el.dataset) && (!tag || el.tagName === tag.toUpperCase());
    }
    if (hit) return true;
  }
  return false;
}

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.parentElement = null;
    this.dataset = {}; this.style = {}; this.className = ''; this.textContent = '';
    this.innerHTML = '';
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.style.getPropertyValue = k => this.style[k] || '';
    this.listeners = new Map(); this._lazy = new Map();
    const classes = new Set();
    this.classList = {
      contains: k => classes.has(k),
      add: k => { classes.add(k); this.className = [...classes].join(' '); },
      remove: k => { classes.delete(k); this.className = [...classes].join(' '); },
      toggle: (k, on) => { if (on) classes.add(k); else classes.delete(k); this.className = [...classes].join(' '); },
    };
  }
  addEventListener(type, fn) { const a = this.listeners.get(type) || []; a.push(fn); this.listeners.set(type, a); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(f => f !== fn)); }
  appendChild(el) { if (el.parentElement) el.remove(); this.children.push(el); el.parentElement = this; return el; }
  insertBefore(el, ref) {   // v79 统计行落点依赖；ref 不属于本节点时按真实 DOM 语义退化为 append
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    const idx = this.children.indexOf(ref);
    if (el.parentElement) el.remove();
    this.children.splice(idx, 0, el);
    el.parentElement = this;
    return el;
  }
  get nextSibling() {
    const p = this.parentElement;
    if (!p) return null;
    return p.children[p.children.indexOf(this) + 1] || null;
  }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this);
    this.parentElement = null;
  }
  contains(el) { return this === el || this.children.some(child => child.contains(el)); }
  collect(selector, out) {
    for (const child of this.children) {
      if (selectorMatches(child, selector)) out.push(child);
      child.collect(selector, out);
    }
    return out;
  }
  querySelectorAll(selector) { return this.collect(selector, []); }
  querySelector(selector) {
    // 实时段节点不在 children 树（render 走 innerHTML 字符串）：按字符串特征合成稳定引用，
    // 且每次查询都从 innerHTML 回放 class/text——整条重渲染（换图标/换文案）后替身
    // 也要反映新状态，否则只有原地改字路径可见（v77 相位切换引入了更多整条重渲染）。
    if (selector === '.zu-live') {
      /* .zu-live 内是「标签 + 数值 + 单位」三个无嵌套 span（speed-chip-stable-slot.md（git 历史）；
       * v326 起是数字+dim 两 item），textContent = 全部后代文本拼接。包装层收尾后紧跟格收尾，
       * 懒匹配到连续三个 </span> 即包装层内容结束。 */
      const m = this.innerHTML.match(/class="(zu-live[^"]*)"[^>]*>([\s\S]*?)<\/span><\/span><\/span>/);
      if (m) {
        if (!this.__liveEl) {
          this.__liveEl = new Element('span');
          /* v326：updateLive 原地更新写 liveEl.innerHTML（两 item 结构）。真实 DOM 里这会
           * 改变节点文本；合成替身需把 innerHTML 赋值同步到 textContent（去标签），否则
           * 原地路径的文本推进对断言不可见。get 返回最近一次赋值原串，保持 updateLive 的
           * innerHTML 幂等比较语义。 */
          let liveHtml = '';
          Object.defineProperty(this.__liveEl, 'innerHTML', {
            set: (v) => { liveHtml = String(v); this.__liveEl.textContent = liveHtml.replace(/<[^>]*>/g, ''); },
            get: () => liveHtml,
          });
        }
        this.__liveEl.className = m[1];
        this.__liveEl.textContent = m[2].replace(/<[^>]*>/g, '');
        return this.__liveEl;
      }
      return null;
    }
    const hit = this.querySelectorAll(selector)[0] || null;
    if (hit) return hit;
    // 无值属性选择器按真实 DOM 语义返回 null（确定性历史行扫描依赖 miss 判定）
    if (/^\[[\w-]+\]$/.test(selector.trim())) return null;
    // 面板内部控件等未建树查询：惰性创建保持实例装配可运行（与 lifecycle 夹具一致）
    if (!this._lazy.has(selector)) this._lazy.set(selector, new Element('div'));
    return this._lazy.get(selector);
  }
  setAttribute(name, value) { this.dataset[camel(name.replace(/^data-/, ''))] = String(value); }
  getAttribute(name) {
    if (!name.startsWith('data-')) return null;
    const key = camel(name.replace(/^data-/, ''));
    return key in this.dataset ? this.dataset[key] : null;
  }
  hasAttribute(name) {
    if (name === 'data-pane-id') return 'paneId' in this.dataset;
    if (name === 'data-session-id') return 'sessionId' in this.dataset;
    return name.startsWith('data-') && camel(name.replace(/^data-/, '')) in this.dataset;
  }
  closest() { return null; }
  get isConnected() {   // v174：沿父链判定（readPaneScope/attach 的存活校验依赖）；根由 harness 标记
    let p = this;
    while (p && p.parentElement) p = p.parentElement;
    return !!(p && p.__zuConnectedRoot);
  }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
}

function makeStore(snapshot) {
  const subs = new Set();
  return {
    state: snapshot, offs: 0,
    getState() { return this.state === null ? null : { snapshot: this.state, status: 'live' }; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    subscribers() { return subs.size; },
    notify() { for (const fn of [...subs]) fn(); },
    off() { this.offs += 1; },
    set(snapshot) { this.state = snapshot; this.notify(); },
  };
}

function snap(seq, rows, sessionId = 'sid_a', logEpoch = 'e1') {
  return { sessionId, logEpoch, seq, rows: { window: rows } };
}
function header(state, extra = {}) {
  return { rowId: 1, turnId: 't1', productTurnId: 'pt1', kind: 'turnHeader', state, ...extra };
}
function text(value) { return { rowId: 2, turnId: 't1', productTurnId: 'pt1', kind: 'assistantText', text: value }; }

/* harness(withBridge)：完整跑 turn-stats.js + overlay.js（VM 同上下文，注入序与线上一致）。 */
function harness(withBridge = true, bootLs = {}, keepDisp = false, observeLiveUpdates = false, rafAvailable = true) {
  const window = new Element('window');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  const body = new Element('body'), root = new Element('html');
  body.__zuConnectedRoot = true;   // isConnected 父链判定的根标记
  const document = new Element('document');
  Object.assign(document, {
    body, documentElement: root,
    createElement: tag => new Element(tag),
    getElementById: () => null,
  });
  document.querySelectorAll = selector => selector.startsWith('textarea,')
    ? panes : body.collect(selector, []);

  let panes = [];
  const diagSessions = [];
  let bindCalls = 0;
  if (withBridge) {
    window.__zusageConversationDiagnostics = () => ({ keys: diagSessions.map(s => s.key), sessions: diagSessions });
    window.__zusageGetExistingConversationStore = scope => {
      // v174：与真实桥同语义——按 (remote, workspace) key 解析，同 sid 多 workspace 时
      // 不返回错误条目（key = "<remoteSessionId||__base__> <workspaceIdentity||workspacePath>"）
      if (!scope || typeof scope.sessionId !== 'string') return null;
      const ws = (typeof scope.workspaceIdentity === 'string' && scope.workspaceIdentity.trim()) || scope.workspacePath;
      if (!ws) return null;
      bindCalls += 1;
      const remote = scope.remoteSessionId || '__base__';
      const entry = diagSessions.find(s => s.topic === 'conversation/' + scope.sessionId && s.key === remote + ' ' + ws);
      return entry && entry.store || null;
    };
  }

  const clock = { now: 0 };
  /* Date.now 可平移（issue #309）：快照记录的新鲜度按 Date.now 计，测试用 advanceDate 越过探活窗口，
   * 不真等 2 秒。skew 默认 0，等同真实时间，其余用例不受影响。 */
  const dateSkew = { ms: 0 };
  class FixtureDate extends Date { static now() { return Date.now() + dateSkew.ms; } }
  const timers = new Map(), frames = new Map();
  let id = 0;
  const sandbox = vm.createContext({
    window, document, console, innerHeight: 800, innerWidth: 1000,
    Date: FixtureDate,
    location: { href: 'file:///fixture' },
    /* evSpeed v754 起缺省开（opt-out）：本文件全部用例的既有语义基于「wire 关闭态」
     * 构造（bridge 消费走 legacy 直读），这里给 zusage3 默认显式 false 维持该基线；
     * 需要开启态的用例经 bootLs 显式写 zusage3。 */
    localStorage: { getItem: k => (k in bootLs ? bootLs[k] : (k === 'zusage3' ? JSON.stringify({ evSpeed: false }) : null)), setItem() {} },
    performance: { now: () => clock.now },
    getComputedStyle: () => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: '1', display: 'block', visibility: 'visible', pointerEvents: 'auto' }),
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    requestAnimationFrame: rafAvailable ? (fn => { frames.set(++id, fn); return id; }) : undefined,
    cancelAnimationFrame: rafAvailable ? (n => frames.delete(n)) : undefined,
    MutationObserver: class { constructor(fn) { this.fn = fn; } observe() {} disconnect() {} },
  });
  vm.runInContext(turnStatsSource, sandbox);   // 统计内核先注入（与 inject-main.cjs 页面注入序一致）
  /* 展示协调器阈值（ZU_SPEED_DISP_MS）缺省置 0：既有用例在通知后立即断言格面，保持「立即展示」
   * 语义；防抖/最短显示/数值节流的行为锁在 overlay-speed-slot.test.cjs（keepDisp=true 用例走真实阈值）。 */
  const dispTune = keepDisp ? '' : 'ZU_SPEED_DISP_MS.debounce = 0; ZU_SPEED_DISP_MS.minShow = 0; ZU_SPEED_DISP_MS.num = 0; ZU_SPEED_DISP_MS.color = 0; ZU_SPEED_DISP_MS.time = 0; ';
  let observedSource = source;
  if (observeLiveUpdates) {
    const anchor = '    function updateLive() {';
    assert.equal(observedSource.split(anchor).length - 1, 1, 'updateLive instrumentation anchor is unique');
    observedSource = observedSource.replace(anchor,
      '    function updateLive() { window.__zuTestLiveUpdates = (window.__zuTestLiveUpdates || 0) + 1; (window.__zuTestLiveProjections || (window.__zuTestLiveProjections = [])).push({ pid: pid, rate: subRate.sum.rate });');
  }
  const executable = observedSource.replace(/\}\)\(\);\s*$/,
    dispTune + 'window.bridgeTest = { instances: function() { return instances; } };})();');
  function inject() { window.__zusageOverlay = false; vm.runInContext(executable, sandbox); }
  /* F-01 规则 25：桥心跳由 100ms setInterval 改为 setTimeout 链（非 interval）。runTimers(100) 同时取走并执行
   * 在途的 100ms 心跳拍（浏览器语义：已触发的 timeout 即出队，链在拍内自行重武装）；其余非 interval 定时器
   * 仍只在 boot() 里跑 0ms 档，既有用例的 runTimers(500) 与 runTimers(600) 语义不变。 */
  const runTimers = ms => { for (const [n, t] of [...timers.entries()]) if (t.interval ? t.ms === ms : (ms === 100 && t.ms === 100)) { if (!t.interval) timers.delete(n); t.fn(); } };
  /* 桥静默满 3s 后心跳退避为 1000ms 一拍（规则 25）：runHeartbeat 取走并执行在途的那一拍，不论档位。 */
  const runHeartbeat = () => { for (const [n, t] of [...timers]) if (!t.interval && (t.ms === 100 || t.ms === 1000)) { timers.delete(n); t.fn(); } };
  function boot() { for (const [, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(t); t.fn(); } }
  function setPanes(keys) {
    panes = keys.map(k => {
      const card = body.appendChild(new Element('div'));
      const pane = card.appendChild(new Element('div')); pane.dataset.paneId = k; pane.dataset.sessionId = 'sid_' + k;
      return pane.appendChild(new Element('textarea'));
    });
  }
  return {
    window, body, timers, frames, inject, boot, runTimers, runHeartbeat, setPanes, clock, sandbox,
    flushFrame() {
      const batch = [...frames.entries()];
      for (const [frameId] of batch) frames.delete(frameId);
      for (const [, callback] of batch) callback(clock.now);
      return batch.length;
    },
    liveUpdates: () => window.__zuTestLiveUpdates || 0,
    liveProjections: () => window.__zuTestLiveProjections || [],
    runTimeouts(ms) {
      const due = [...timers].filter(([, timer]) => !timer.interval && timer.ms === ms);
      for (const [timerId, timer] of due) { timers.delete(timerId); timer.fn(); }
      return due.length;
    },
    setHidden(hidden) {
      document.hidden = !!hidden;
      for (const callback of [...(document.listeners.get('visibilitychange') || [])]) callback();
    },
    setRafAvailable(value) {
      sandbox.requestAnimationFrame = value ? (fn => { frames.set(++id, fn); return id; }) : undefined;
      sandbox.cancelAnimationFrame = value ? (n => frames.delete(n)) : undefined;
    },
    advanceDate: ms => { dateSkew.ms += ms; },
    pane: () => panes[0].parentElement,
    diagSessions, bindCalls: () => bindCalls,
    panesPush: el => { panes.push(el); },   // v174：辅助对话 composer 进入协调器扫描
    deterministic: () => body.collect('[data-zusage-deterministic]', [])
      .filter(el => el.tagName === 'BLOCKQUOTE'),   // 行容器（内部 p 同带标记，随父计数）
  };
}

function instanceOf(h) { return h.window.bridgeTest.instances()[0]; }

/* v75：完成态历史行先插桥接简化文案占位，同时把 {action:'turn-text'} 请求入队给
 * inject-main.cjs（它按 turn 身份一次性查库，用 --turn --session --turn-id 拿模型时代
 * 那行富文本，再经 window.__zusageDeliverTurnText 回推）。请求/交付用 tracker 的轮次
 * key（productTurnId 优先），缓存/限流用扫描循环的 DOM tid；两者经反查表对应。 */
function turnRequests(h) {
  return (h.window.__zusagePluginRequests || []).filter(r => r && r.action === 'turn-text');
}
/* ⚙ 面板关闭态不在文档：change 委托挂在面板上，先经统一打开入口把面板挂回 body 再派发。
 * 本夹具的 querySelector 对未建树的子节点惰性返回合成节点（_lazy），状态条的宿主与齿轮都在这类合成节点下、不在
 * children 树里——沿 children 与 _lazy 两条边递归找齿轮，再调它挂的 __zuOpenSettings（齿轮 click 处理器转调的同一函数；
 * toggle:false 恒为「打开」）。面板在本夹具里不带 class 名，按它的 change 委托认领；已打开则直接复用（幂等）。
 * v642（#720）起提示框也挂了 change 委托（图表「更多指标」下拉）且排在 body 子节点更前：按「change 委托里含
 * 设置项分支」认领，否则 KMB / 万亿开关的 change 会被派发到提示框、开关根本没切换（每日巡检 WDA-112）。 */
function openSettingsViaGear(h) {
  const opened = () => h.body.children.find(el => el.listeners && el.listeners.has('change') &&
    el.listeners.get('change').some(fn => String(fn).includes('zu-force-kmb')));
  if (opened()) return opened();
  const seen = new Set();
  let gear = null;
  function walk(el) {
    if (!el || gear || typeof el !== 'object' || seen.has(el)) return;
    seen.add(el);
    if (el._lazy && el._lazy.has('.zu-gear')) { gear = el._lazy.get('.zu-gear'); return; }
    (el.children || []).forEach(walk);
    if (el._lazy) el._lazy.forEach(walk);
  }
  [h.body, h.pane(), h.document && h.document.documentElement].forEach(walk);
  assert.ok(gear && typeof gear.__zuOpenSettings === 'function', 'settings gear exposes the unified open entry');
  assert.equal(gear.__zuOpenSettings({ toggle: false, focusOrigin: null }), true, 'unified open entry opens the settings center');
  const panel = opened();
  assert.ok(panel, 'opened settings panel is attached to body');
  return panel;
}
function toggleForceKmb(h, checked) {
  const panel = openSettingsViaGear(h);
  const target = new Element('input');
  target.classList.add('zu-force-kmb');
  target.checked = checked;
  assert.ok(panel.listeners.get('change').length, 'settings change listener is mounted');
  for (const fn of panel.listeners.get('change')) fn({ target });
}
/* 完成一轮 + 挂上 turn 容器 + 跑一次 0.5s 扫描：返回该容器的统计行 <p> */
function completeTurn(h, store, tid = 'pt1', outputTokens = 1000) {
  h.clock.now = 1600;
  store.set(snap(3, [header('completedSuccess', { outputTokens, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = tid;
  h.runTimers(500);
  return { section, line: () => h.deterministic()[0].querySelector('p') };
}
const RICH = '⚡ 82.6 token/s(本轮) · 首字 1.4s · 输出 8,300(含 2,100 思考) token / 生成 100.5s · 7 段 / 峰 112 token/s · 累计 16.4万 token · ⏱ 20:31:22';

test('⑫ completed turn shows the bridge placeholder and enqueues one DB rich-text request by session', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  const { line } = completeTurn(h, store);
  // 占位：桥接能算出的简化文案（注意不是模型那行富文本）
  assert.equal(line().textContent, '⚡ 250.0 token/s(本轮) · 输出 1,000 token · 耗时 5.0s');
  const reqs = turnRequests(h);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].action, 'turn-text');
  assert.equal(reqs[0].sid, 'sid_a');      // 查询按 session 走 --current 推断，不带显式 turn-id
  assert.equal(reqs[0].turnId, undefined); // 数据库 turn_id 和渲染器 turnId 不是同一套标识，不能传
  assert.equal(reqs[0].cn, 1);             // 万/亿开关随请求转达给 token_rate.py
  assert.equal(reqs[0].forceKmb, false);
});

test('force K/M/B formats the placeholder and sends an independent boolean request field', () => {
  for (const [stored, outputTokens, expected, cn, forceKmb, label] of [
    [{}, 58250, '5.83万', 1, false, '输出'],
    [{ 'zusage3.forceKmb': '1' }, 999, '999', 1, true, '输出'],
    [{ 'zusage3.forceKmb': '1' }, 58250, '58.3K', 1, true, '输出'],
    [{ 'zusage3.forceKmb': '1' }, 1250000, '1.25M', 1, true, '输出'],
    [{ 'zusage3.forceKmb': '1' }, 1250000000, '1.25B', 1, true, '输出'],
    [{ 'zusage3.cnNum': '0' }, 58250, '58,250', 0, false, '输出'],
    [{ 'zusage3.lang': 'en' }, 58250, '58,250', 0, false, 'Output'],
    [{ 'zusage3.cnNum': '0', 'zusage3.forceKmb': '1' }, 58250, '58.3K', 0, true, '输出'],
    [{ 'zusage3.lang': 'en', 'zusage3.forceKmb': '1' }, 58250, '58.3K', 0, true, 'Output'],
  ]) {
    const h = harness(true, stored);
    const store = driveLocalStreaming(h);
    const { line } = completeTurn(h, store, 'pt1', outputTokens);
    assert.ok(line().textContent.includes(`${label} ${expected} token`), line().textContent);   // issue #607：英文模式占位行标签取英文，数字仍由 cn / forceKmb 决定
    const reqs = turnRequests(h);
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].cn, cn);
    assert.equal(reqs[0].forceKmb, forceKmb);
  }
});

for (const initial of [false, true]) {
  test(`force KMB toggle ${initial ? 'off' : 'on'} rejects in-flight and legacy responses`, () => {
    const h = harness(true, initial ? { 'zusage3.forceKmb': '1' } : {});
    const { line } = completeTurn(h, driveLocalStreaming(h), 'pt1', 58250);
    const old = turnRequests(h)[0];
    toggleForceKmb(h, !initial);
    h.window.__zusageDeliverTurnText('sid_a', 'stale', old.unitEpoch);
    h.window.__zusageDeliverTurnText('sid_a', 'legacy stale');
    assert.notEqual(line().textContent, 'stale');
    assert.notEqual(line().textContent, 'legacy stale');
    h.runTimers(500);
    const current = turnRequests(h).at(-1);
    assert.equal(current.forceKmb, !initial);
    assert.notEqual(current.unitEpoch, old.unitEpoch);
    h.window.__zusageDeliverTurnText('sid_a', 'fresh', current.unitEpoch);
    assert.equal(line().textContent, 'fresh');
    h.window.__zusageDeliverTurnText('sid_a', 'late old', old.unitEpoch);
    h.window.__zusageDeliverTurnText('sid_a', 'late same', current.unitEpoch);
    assert.equal(line().textContent, 'fresh');
    toggleForceKmb(h, initial);
    h.runTimers(500);
    assert.equal(line().textContent, 'fresh');
  });
}

/* issue #607（turn-text-cost-and-format.md（git 历史） 语言节）：⚙ 语言 = 英文时，逐问统计行的占位形态、
   「(this turn)」标记与 turn-text 请求的语言分量都跟随 state.lang；中文缺省逐字不变。 */
const RICH_EN = '⚡ GLM-5.3-FlashX 256.9 token/s(this turn) · TTFT 3.9s · Output 129,200 token / Gen 7m 44.8s · 2 segs / Peak 300 token/s · Session total 129k token · ⏱ Oct 23, 2026 11:20:28';

test('issue #607: English mode renders the placeholder, the turn marker and the request language; zh default is unchanged', () => {
  const en = harness(true, { 'zusage3.lang': 'en' });
  const { line } = completeTurn(en, driveLocalStreaming(en));
  assert.equal(line().textContent, '⚡ 250.0 token/s(this turn) · Output 1,000 token · 5.0s');
  const req = turnRequests(en)[0];
  assert.equal(req.lang, 'en');   // 随请求转达给主桥（inject-main.cjs → token_rate.py --lang en）
  assert.equal(req.cn, 0);        // 英文模式 cnUnits() 恒假：数字走千分位
  en.window.__zusageDeliverTurnText('sid_a', RICH_EN, req.unitEpoch);
  assert.equal(line().textContent, RICH_EN);
  // 中文缺省：请求带 lang "zh"（主桥只在 "en" 时加 --lang），占位行逐字不变
  const zh = harness();
  completeTurn(zh, driveLocalStreaming(zh));
  assert.equal(turnRequests(zh)[0].lang, 'zh');
  assert.equal(zh.deterministic()[0].querySelector('p').textContent, '⚡ 250.0 token/s(本轮) · 输出 1,000 token · 耗时 5.0s');
});

test('issue #607: English unavailable line carries the English marker; a model line with the English marker suppresses a duplicate', () => {
  const en = harness(true, { 'zusage3.lang': 'en' });
  const store = driveStreaming(en);
  store.set(snap(3, [header('completedSuccess', { outputTokens: 0, modelDurationMs: 1000, activeMs: 939000 })]));
  const section = en.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  en.runTimers(500);
  assert.equal(en.deterministic().length, 1);
  assert.equal(en.deterministic()[0].querySelector('p').textContent, '⚡ turn stats unavailable(this turn)');
  // 模型自己贴进历史的英文统计行在位：同样被识别，不叠双行（isRateLine 双语认标记）
  const h = harness();
  const s2 = driveStreaming(h);
  s2.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const section2 = h.pane().appendChild(new Element('section'));
  section2.dataset.turnId = 'pt1';
  const p = section2.appendChild(new Element('blockquote')).appendChild(new Element('p'));
  p.textContent = '⚡ 153.8 token/s(this turn) · TTFT 3.0s · Output 2,000 tok';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0);
});

test('issue #607: rate-missing placeholder takes the no-token/s fallback and still ends with the English marker', () => {
  // zuFinalText 的降级分支（文本里没有 token/s 时标记追加在整串末尾，与中文同形）：英文与中文各锁一条
  const drive = (h) => {
    const store = driveLocalStreaming(h);
    h.clock.now = 1600;
    store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 0, activeMs: 5000 }), text('abcdef')]));
    const section = h.pane().appendChild(new Element('section'));
    section.dataset.turnId = 'pt1';
    h.runTimers(500);
    return h.deterministic()[0].querySelector('p').textContent;
  };
  assert.equal(drive(harness(true, { 'zusage3.lang': 'en' })), '⚡ Generation time missing, rate hidden · Output 1,000 token · 5.0s(this turn)');
  assert.equal(drive(harness()), '⚡ 生成时长缺失，暂不显示速率 · 输出 1,000 token · 耗时 5.0s(本轮)');
});

test('turn line rates direct tool-call turns via the active − tool fallback estimate', () => {
  // 2026-12-18：宿主对直出工具调用的请求不记首字（m=0），toolDurationMs 在场时
  // 确定性行按活跃 − 工具估窗出速率，不再整轮「生成时长缺失」。
  const drive = (h) => {
    const store = driveLocalStreaming(h);
    h.clock.now = 1600;
    store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 0, activeMs: 5000, toolDurationMs: 3000 }), text('abcdef')]));
    const section = h.pane().appendChild(new Element('section'));
    section.dataset.turnId = 'pt1';
    h.runTimers(500);
    return h.deterministic()[0].querySelector('p').textContent;
  };
  assert.equal(drive(harness()), '⚡ 500.0 token/s(本轮) · 输出 1,000 token · 耗时 5.0s');
});

test('tagged response from a previous overlay generation is rejected after reinjection', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  completeTurn(h, store);
  const old = turnRequests(h)[0];
  h.inject(); h.boot(); h.runTimers(600); h.runTimers(100);
  h.window.__zusageUpdate({ remote_evidence: false, scope_bindings: {}, recent: [] });
  h.runTimers(500);
  const current = turnRequests(h).at(-1);
  assert.notEqual(current.unitEpoch, old.unitEpoch);
  h.window.__zusageDeliverTurnText('sid_a', 'stale generation', old.unitEpoch);
  assert.notEqual(h.deterministic()[0].querySelector('p').textContent, 'stale generation');
});

test('⑬ delivered DB rich text replaces the placeholder line immediately, without waiting for the next tick', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  const { line } = completeTurn(h, store);
  assert.equal(turnRequests(h)[0].sid, 'sid_a');
  h.window.__zusageDeliverTurnText('sid_a', RICH);   // 交付按 sid 关联，不是 turnId
  assert.equal(line().textContent, RICH);   // 立即重扫生效（未跑任何定时器）
  assert.doesNotMatch(line().textContent, /耗时 5\.0s/);   // 桥接简化文案已被覆盖
  h.runTimers(500);                        // 后续 tick 不再重建回简化文案
  assert.equal(line().textContent, RICH);
  assert.equal(turnRequests(h).length, 1);  // 已有富文本：不再入队
});

/* v343（issue #321）：turn-text 回推诊断计数——「生成时长缺失」占位行每轮常驻时此前零可观测，
 * 现在失败层进 FATAL.det.rt（window.__zusageDiag.det.rt）落 diag-*.json：ok=非空入缓存；
 * empty=旧主进程无标签的空交付；spawn/timeout/pyerr=新主进程标注的原因；stale=未匹配在途
 * 请求的设计内淘汰回执；miss=请求 20s 内无回执（略大于主进程 15s 超时）。 */
test('issue #321: turn-text diag counters classify ok, empty, reason buckets, stale and miss', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  completeTurn(h, store, 'pt1');   // 内部已 runTimers(500)：首个请求已入队
  const epoch = () => turnRequests(h).at(-1).unitEpoch;
  h.window.__zusageDeliverTurnText('sid_a', '', epoch());   // 旧主进程：空交付无标签
  assert.match(h.deterministic()[0].querySelector('p').textContent, /250\.0/);   // 占位仍在
  h.runTimers(500);                                         // 下一 tick 重试（同 epoch，重挂在途）
  h.window.__zusageDeliverTurnText('sid_a', '', epoch(), 'pyerr');     // Python 非零退出
  h.runTimers(500);
  h.window.__zusageDeliverTurnText('sid_a', '', epoch(), 'timeout');   // 15s 超时
  h.runTimers(500);
  h.window.__zusageDeliverTurnText('sid_a', '', epoch(), 'spawn');     // 解释器拉不起
  h.window.__zusageDeliverTurnText('sid_a', '', epoch(), 'spawn');     // 同 epoch 重复空回执：只计首个（锁变异 e2：重复原因桶不双计）
  h.runTimers(500);
  h.window.__zusageDeliverTurnText('sid_a', RICH, epoch());            // 恢复：非空入缓存
  assert.equal(h.deterministic()[0].querySelector('p').textContent, RICH);
  h.window.__zusageDeliverTurnText('sid_a', RICH + ' dup', epoch());   // 同 epoch 重复非空交付：缓存命中，ok 不双计（锁变异 e）
  assert.equal(h.deterministic()[0].querySelector('p').textContent, RICH);
  h.window.__zusageDeliverTurnText('sid_a', 'late', 'bogus');          // 未匹配在途 → stale
  h.clock.now = 3200;                    // 第二轮：新 seq（tracker 才会收录）、新 key、新请求，一直不交付
  store.set(snap(4, [
    header('completedSuccess', { outputTokens: 2000, modelDurationMs: 4000, activeMs: 5000, turnId: 't2', productTurnId: 'pt2' }),
    { rowId: 3, turnId: 't2', productTurnId: 'pt2', kind: 'assistantText', text: 'xy' },
  ]));
  const section2 = h.pane().appendChild(new Element('section'));
  section2.dataset.turnId = 'pt2';
  h.runTimers(500);                      // pt2 请求入队
  h.advanceDate(21000);
  h.runTimers(500);                      // 扫描 tick 内 sweep：pt2 请求超窗 → miss；同拍写 det
  const rt = h.window.__zusageDiag.det.rt;
  assert.ok(rt, 'det.rt written with the diag write');
  assert.equal(rt.ok, 1);
  assert.equal(rt.empty, 1);
  assert.equal(rt.pyerr, 1);
  assert.equal(rt.timeout, 1);
  assert.equal(rt.spawn, 1);
  assert.equal(rt.stale, 1);
  assert.equal(rt.miss, 1);
  assert.ok(rt.sent >= 6, 'sent counts every enqueued request, retries included');
});

test('⑬b delayed DB rich text still replaces the placeholder after its tracker record slides out', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  const { line } = completeTurn(h, store);
  assert.equal(turnRequests(h).length, 1);
  assert.equal(turnRequests(h)[0].sid, 'sid_a');
  store.set(snap(4, [{ rowId: 9, turnId: 't2', productTurnId: 'pt2', kind: 'turnHeader', state: 'running' }]));
  h.runTimers(500);
  assert.equal(instanceOf(h).statsFor('pt1'), null);
  assert.equal(turnRequests(h).length, 1);
  h.window.__zusageDeliverTurnText('sid_a', RICH);
  assert.equal(line().textContent, RICH);
  for (let i = 0; i < 10; i++) h.runTimers(500);
  assert.equal(line().textContent, RICH);
  assert.equal(turnRequests(h).length, 1);
});

/* v360（issue #321 后续）：报告者实证 rt 全 0 而占位每轮常驻——v343 的桶全在「入队之后」，
 * 收集/flush 门控的静默拒绝此前零痕迹。现在 noKey 等桶按轮键计一次落 det.rt，且
 * bridgeInfo 带 scopeAttrs（静态桥属性在场标志）——占位常驻 + sent=0 + noKey>0 +
 * scopeAttrs=0 即「桥补装 pending（Windows asar 占用）→ scope 缺席 → 无桥回退被远端
 * 证据 fail-closed 拒」的签名。 */
test('issue #321 follow-up: zero-enqueue rejections land in det.rt gate buckets with per-turn dedupe', () => {
  const h = harness();
  const store = driveStreaming(h);   // 有意不声明 remote_evidence:false：无桥回退被拒 → noKey
  completeTurn(h, store);            // 占位插入，请求零入队
  assert.equal(turnRequests(h).length, 0);
  h.advanceDate(10500); h.runTimers(500);   // 越过 det 10s 节流并触发一次写入
  let rt = h.window.__zusageDiag.det.rt;
  assert.equal(rt.sent, 0);
  assert.equal(rt.noKey, 1);
  assert.equal(rt.noSid, 0);
  assert.equal(rt.notCur, 0);
  assert.equal(rt.noInst, 0);
  assert.equal(h.window.__zusageDiag.det.bridge[0].scopeAttrs, 0, 'fixture pane has no static bridge attrs');
  h.runTimers(500); h.runTimers(500);       // 逐拍重扫同一轮：不翻倍
  h.advanceDate(10500); h.runTimers(500);
  assert.equal(h.window.__zusageDiag.det.rt.noKey, 1);
});

test('issue #321 follow-up: flushed-but-no-longer-current turn counts notCur once, sent unchanged', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  completeTurn(h, store, 'pt1');   // pt1 完成时即活跃轮：sent=1
  assert.equal(turnRequests(h).length, 1);
  h.clock.now = 2600;
  store.set(snap(4, [
    header('completedSuccess', { outputTokens: 1000, activeMs: 5000 }),
    text('abcdef'),
    header('running', { turnId: 't2', productTurnId: 'pt2' }),
    { rowId: 4, turnId: 't2', productTurnId: 'pt2', kind: 'assistantText', text: 'x' },
  ]));
  const section2 = h.pane().appendChild(new Element('section'));
  section2.dataset.turnId = 'pt2';   // 新活跃轮在位：pt1 沦为历史轮
  h.advanceDate(10500); h.runTimers(500);
  const rt = h.window.__zusageDiag.det.rt;
  assert.equal(rt.notCur, 1, 'pt1 collected each tick but flush skips non-current turns');
  assert.equal(rt.sent, 1, 'no new request for the historical turn');
});

/* v360（review 补强）：静态桥属性在场时 scopeAttrs=1，且 scope 路径直接放行——
 * 不依赖「无远端证据」的本地回退，请求照常入队（kills 常量 0 变异）。 */
test('issue #321 follow-up: static bridge attrs present — scopeAttrs=1 and scope path queues directly', () => {
  const h = harness();
  h.setPanes(['a']);
  h.pane().setAttribute('data-zusage-scope-version', '1');
  h.pane().setAttribute('data-zusage-pane-id', 'a');   // 夹具实例 pid（setPanes 的 paneId）
  h.pane().setAttribute('data-zusage-workspace-path', '/fixture/ws');
  h.pane().setAttribute('data-zusage-workspace-identity', '');
  h.pane().setAttribute('data-zusage-remote-session-id', '');
  h.inject(); h.boot(); h.runTimers(600);
  const store = makeStore(snap(1, [header('running'), text('abc')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  h.clock.now = 1600;
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, activeMs: 5000 }), text('abcdef')]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(turnRequests(h).length, 1, 'scope path queues without the no-bridge fallback');
  h.window.__zusageDeliverTurnText('sid_a', RICH);   // 交付入缓存：其后 det 写入拍的扫描不再重试
  h.advanceDate(10500); h.runTimers(500);
  const det = h.window.__zusageDiag.det;
  assert.equal(det.bridge[0].scopeAttrs, 1, 'static bridge attrs detected');
  assert.equal(det.rt.sent, 1);
  assert.equal(det.rt.noKey, 0);
});

test('⑬c delayed DB rich text replaces the placeholder after epoch hydration restores zero output', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  const { line } = completeTurn(h, store);
  store.set(snap(4, [header('completedSuccess', { outputTokens: 0, modelDurationMs: 0,
    startedAt: 1000, endedAt: 6000 }), text('abcdef')], 'sid_a', 'e2'));
  h.runTimers(500);
  assert.equal(instanceOf(h).statsFor('pt1').observedLive, false);
  assert.equal(instanceOf(h).statsFor('pt1').outputTokens, 0);
  assert.equal(turnRequests(h).length, 1);
  h.window.__zusageDeliverTurnText('sid_a', RICH);
  assert.equal(line().textContent, RICH);
  h.runTimers(500);
  assert.equal(line().textContent, RICH);
  assert.equal(turnRequests(h).length, 1);
});

for (const delivery of ['before remount', 'after remount']) {
  test(`⑬d cached DB rich text rebuilds a hydrated historical turn (${delivery})`, () => {
    const h = harness();
    const store = driveLocalStreaming(h);
    const { section } = completeTurn(h, store);
    store.set(snap(4, [header('completedSuccess', { outputTokens: 0, modelDurationMs: 0 }), text('abcdef')], 'sid_a', 'e2'));
    h.runTimers(500);
    if (delivery === 'before remount') h.window.__zusageDeliverTurnText('sid_a', RICH);
    section.remove();
    const remounted = h.pane().appendChild(new Element('section'));
    remounted.dataset.turnId = 'pt1';
    h.runTimers(500);
    if (delivery === 'after remount') {
      /* v467：重挂的非亲历零输出轮仍是活跃轮时补发请求（原 v86 静默不重发已废，spec
       * det-backfill-line.md）——交付前不插行，交付后由缓存穿越重建 */
      assert.equal(h.deterministic().length, 0);
      assert.equal(turnRequests(h).length, 2, 'v467 补捞轮按 --current 通道重发请求');
      h.window.__zusageDeliverTurnText('sid_a', RICH);
    }
    assert.equal(h.deterministic().length, 1);
    assert.equal(h.deterministic()[0].querySelector('p').textContent, RICH);
    h.runTimers(500);
    assert.equal(h.deterministic()[0].querySelector('p').textContent, RICH);
    assert.equal(turnRequests(h).length, delivery === 'after remount' ? 2 : 1);
  });
}

test('⑭ empty delivery (DB not caught up yet) keeps the placeholder and retries on the next tick', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  const { line } = completeTurn(h, store);
  const before = turnRequests(h).length;
  h.window.__zusageDeliverTurnText('sid_a', '');      // 主进程回推空串 = 库里还没这一轮/还没有有效提问时刻
  assert.equal(line().textContent, '⚡ 250.0 token/s(本轮) · 输出 1,000 token · 耗时 5.0s');
  assert.equal(turnRequests(h).length, before);     // 交付回调本身不重复入队（重试只由扫描驱动）
  h.runTimers(500);                                // 下一次扫描 tick：补发一次同 session 的重试
  const reqs = turnRequests(h);
  assert.ok(reqs.length > before);
  assert.equal(reqs[reqs.length - 1].sid, 'sid_a');
  h.window.__zusageDeliverTurnText('sid_a', RICH);    // 重试命中后即止
  assert.equal(line().textContent, RICH);
  h.runTimers(500);
  assert.equal(turnRequests(h).length, reqs.length);
});

test('⑮ bar "generation speed" chip is untouched by the rich-text overlay path', () => {
  const h = harness();
  const store = driveLocalStreaming(h);
  assert.equal(instanceOf(h).liveEl().textContent, '1.5t/s');   // 生成中：估算态（v452 格面不带 ≈）
  const { line } = completeTurn(h, store);
  // 完成态 chip：紧凑 tok/s + 档位色（v73 格式，与对话内长句无关）——富文本请求/交付全程不变
  assert.equal(instanceOf(h).liveEl().textContent, '250.0t/s');
  assert.equal(instanceOf(h).liveEl().className, 'zu-live zu-sky');   // 250 t/s ∈ 200–300 快速档（v127 十档）
  h.window.__zusageDeliverTurnText('sid_a', RICH);
  assert.equal(line().textContent, RICH);
  assert.equal(instanceOf(h).liveEl().textContent, '250.0t/s');
  assert.equal(instanceOf(h).liveEl().className, 'zu-live zu-sky');   // 250 t/s ∈ 200–300 快速档（v127 十档）
  h.runTimers(500);
  assert.equal(instanceOf(h).liveEl().textContent, '250.0t/s');
});

function driveLocalStreaming(h) {
  const store = driveStreaming(h);
  h.window.__zusageUpdate({ remote_evidence: false, scope_bindings: {}, recent: [] });
  return store;
}

/* 绑定并驱动到"生成中"的公共序列：pane a → 桥命中 → 流式快照推进。 */
function driveStreaming(h) {
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.runTimers(600);           // coordinator：spawn 实例 + attach（instSid = sid_a）
  const store = makeStore(snap(1, [header('running'), text('abc')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);          // bridgeTick（v89 0.1s 心跳）：能力检测 → 绑定 → 订阅首个快照（生成中）
  h.clock.now = 1000;
  store.set(snap(2, [header('running'), text('abcdef')]));
  return store;
}

test('main chat without remote evidence does not request or accept rich text', () => {
  const h = harness();
  const store = driveStreaming(h);
  completeTurn(h, store);
  assert.equal(h.deterministic().length, 1, 'renderer placeholder remains available');
  assert.equal(turnRequests(h).length, 0);
  h.window.__zusageDeliverTurnText('sid_a', RICH);
  h.window.__zusageUpdate({ scope_bindings: {}, recent: [] });
  h.runTimers(500);
  assert.equal(turnRequests(h).length, 0);
  h.window.__zusageDeliverTurnText('sid_a', RICH);
  assert.notEqual(h.deterministic()[0].querySelector('p').textContent, RICH);
});

test('① bridge API absent degrades to DB path: no binding, no live segment, no deterministic line', () => {
  const h = harness(false);
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600); h.runTimers(500); h.runTimers(500);
  assert.equal(h.bindCalls(), 0);
  assert.equal(instanceOf(h).statsFor('pt1'), null);
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0);
});

test('② matched session binds store and live segment shows c2t-estimated tok/s before calibration', () => {
  const h = harness();
  const store = driveStreaming(h);
  assert.ok(h.bindCalls() >= 1);
  assert.equal(store.subscribers(), 1);   // subscribeStore 订阅在位
  const inst = instanceOf(h);
  const stats = inst.statsFor('pt1');
  assert.equal(stats.complete, false);
  assert.equal(stats.characterRate, 3);
  const live = inst.liveEl();
  assert.ok(live, 'live segment node mounted');
  // 本会话尚无已完成轮次校准过比例：退回默认每 token 2 字符 → 3/2 = 1.5
  assert.equal(live.textContent, '1.5t/s');
  assert.equal(live.className, 'zu-live hot zu-est');   // 估算 1.5 t/s 套低速档（v127 分档）+ v540 零占宽估算态标记 .zu-est
  // 无桥时不渲染实时段（降级现状）：见用例①，liveEl 为 null
});

test('③ completed turn swaps live text to final summary and inserts deterministic history line', () => {
  const h = harness();
  const store = driveStreaming(h);
  h.clock.now = 1600;
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const inst = instanceOf(h);
  const stats = inst.statsFor('pt1');
  assert.equal(stats.complete, true);
  assert.equal(stats.tokenRate, 250);
  // 悬浮条 chip 完成态：紧凑真实 tok/s + 档位色（与对话内长句 zuFinalText 分开，互不影响）
  assert.equal(inst.liveEl().textContent, '250.0t/s');
  assert.equal(inst.liveEl().className, 'zu-live zu-sky');   // 250 t/s ∈ 200–300 快速档（v127 十档）
  // 原始 turnId 形态（DOM data-turn-id）经 alias 映射同样命中
  assert.equal(inst.statsFor('t1').tokenRate, 250);
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 't1';
  h.runTimers(500);
  const lines = h.deterministic();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].tagName, 'BLOCKQUOTE');
  assert.ok(lines[0].parentElement === section);   // 插在 turn 容器末尾
  assert.match(lines[0].querySelector('p').textContent, /250\.0 token\/s\(本轮\)/);
  assert.match(lines[0].querySelector('p').textContent, /耗时 5\.0s/);
  assert.ok(lines[0].querySelector('p').dataset.zusageDeterministic === '1');
});

test('③ existing model rate line in the same turn container suppresses duplicate insertion', () => {
  const h = harness();
  const store = driveStreaming(h);
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  const quote = section.appendChild(new Element('blockquote'));
  const p = quote.appendChild(new Element('p'));
  p.textContent = '⚡ 153.8 tok/s(本轮) · 首字 3.0s · 输出 2,000 tok';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0);   // 模型历史统计行在位：不叠双行
  p.remove();
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);   // 行被移除（重挂场景）且无模型行 → 插入
});

test('④ virtual-list remount rebuilds from tracker; cleared records keep their line and never refabricate', () => {
  const h = harness();
  const store = driveStreaming(h);
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  h.deterministic().forEach(el => el.remove());   // 模拟虚拟列表回收节点
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);      // tracker 仍有记录 → 重挂重建
  assert.match(h.deterministic()[0].querySelector('p').textContent, /token\/s\(本轮\)/);
  // 换代清空 tracker 记录：保留已有文本——已完成轮的数字不会过时，而"不可用"在 tracker 不认识
  // 这轮时没有信息量（v86；v74 原设计"明示不可用"在重启后首条消息/热更新场景整页误报）
  store.set(snap(4, [], 'sid_a', 'e2'));
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  assert.match(h.deterministic()[0].querySelector('p').textContent, /token\/s\(本轮\)/);
  h.deterministic()[0].remove();                  // 回收后：tracker 无记录的旧消息不补造
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0);
});

test('⑤ store generation change detaches and the next probe rebinds the replacement store', () => {
  const h = harness();
  const old = driveStreaming(h);
  assert.equal(old.subscribers(), 1);
  old.set(snap(5, [header('running')], 'sid_other'));   // 快照 sessionId 变：换代
  assert.equal(old.subscribers(), 0);                    // 订阅即撤
  assert.ok(old.offs >= 1);                              // store.off 已调
  assert.equal(instanceOf(h).statsFor('pt1'), null);     // tracker 已 dispose
  const fresh = makeStore(snap(1, [header('running'), text('x')]));
  h.diagSessions.length = 0;
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store: fresh });
  h.runTimers(100);                                     // 下轮能力检测重绑（0.1s 心跳）
  assert.equal(fresh.subscribers(), 1);
  h.clock.now = 2000;
  fresh.set(snap(2, [header('running'), text('xyz')]));
  assert.equal(instanceOf(h).statsFor('pt1').characterRate, 2);
});

/* WDA-192：真实桥（turn-stats.js zuWrapStore）每次 __zusageGetExistingConversationStore 都返回一个新的租约句柄，
 * 本夹具的替身却每次返回同一个 store 对象——按对象判重的 wire 在夹具里恒幂等，线上却每重绑一次多一条
 * （冷启动后宿主上报的活动任务来回变：95 秒内重绑 25 次，事件归约 wire 也 25 条）。这里让替身按真实形状
 * 发新句柄，走 ⑤ 同款的换代重绑，断言桥解除句柄时把旧句柄上的 wire 与投影登记一并放掉。 */
test('WDA-192: every bridge rebind gets a fresh lease; wires bound to the released lease are let go', () => {
  const h = harness(true, { zusage3: JSON.stringify({ evSpeed: true }) });   // 归约 wire 开启态（v754 缺省开）
  const realGet = h.window.__zusageGetExistingConversationStore;
  const leases = [];
  h.window.__zusageGetExistingConversationStore = scope => {
    const store = realGet(scope);
    if (!store) return null;
    const mine = new Set();
    const lease = {
      liveSubs: () => mine.size,
      getState: () => store.getState(),
      subscribe(fn) { const off = store.subscribe(fn); mine.add(off); return () => { mine.delete(off); off(); }; },
      off() { for (const off of [...mine]) off(); mine.clear(); },   // 真实包装：off 后不再转发
    };
    leases.push(lease);
    return lease;
  };
  const reducerWires = () => vm.runInContext('ZUsageEventReducerWire.stats().length', h.sandbox);
  const projectionBound = () => vm.runInContext('ZUsagePerfProjectionWire.stats().bound', h.sandbox);
  let store = driveStreaming(h);
  assert.equal(leases.length, 1, '前提：首绑发了句柄');
  assert.equal(reducerWires(), 1, '前提：首绑后事件归约 wire 1 条');
  assert.equal(projectionBound(), 1, '前提：投影登记 1 条');
  for (let i = 0; i < 5; i++) {
    store.set(snap(5, [header('running')], 'sid_other'));   // 换代（⑤ 同款）
    const fresh = makeStore(snap(1, [header('running'), text('x')]));
    h.diagSessions.length = 0;
    h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store: fresh });
    h.runTimers(100);                                       // 下一拍重绑
    store = fresh;
  }
  assert.equal(leases.length, 6, '前提：每次绑定都是一个新句柄（与真实桥同形状）');
  assert.equal(store.subscribers(), 2, '前提：重绑确实生效——当前 store 上是统计订阅 + 归约 wire 订阅');
  assert.equal(reducerWires(), 1, '重绑 5 次后事件归约 wire 仍只有当前句柄那一条');
  assert.equal(projectionBound(), 1, '投影登记同样只有 1 条');
  assert.deepEqual(leases.map(l => l.liveSubs()), [0, 0, 0, 0, 0, 2],
    '已解除的句柄上不留订阅；当前句柄上是统计订阅 + 归约 wire 订阅两条');
  h.clock.now = 2000;
  store.set(snap(2, [header('running'), text('xyz')]));
  assert.equal(instanceOf(h).statsFor('pt1').characterRate, 2, '重绑后实时统计照常（与 ⑤ 同值）');
});

test('issue #483: c2t calibration survives a rebind to the same session instead of falling back to the default ratio', () => {
  const h = harness();
  const store = driveStreaming(h);   // pt1 生成中，尚无校准样本
  h.clock.now = 2000;
  // pt1 完成（v540 门控 ≥40 token 且 ≥40 字符）：150 字符 ÷ 50 tokens = 3 字符/token（区别于默认值 2）
  store.set(snap(3, [header('completedSuccess', { outputTokens: 50, modelDurationMs: 1000, activeMs: 1000 }), text('a'.repeat(150))]));
  // 切走再切回：store 换代触发重绑（⑤ 同款）。新 handle 须沿用 3，不回默认 2（live-rate-estimate-robustness.md（git 历史） 规则 4）
  store.set(snap(5, [header('running')], 'sid_other'));
  const next = [
    { rowId: 3, turnId: 't2', productTurnId: 'pt2', kind: 'turnHeader', state: 'running' },
    { rowId: 4, turnId: 't2', productTurnId: 'pt2', kind: 'assistantText', text: 'x' },
  ];
  const fresh = makeStore(snap(1, next));
  h.diagSessions.length = 0;
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store: fresh });
  h.runTimers(100);   // 心跳：重绑到新 store
  h.clock.now = 3000;
  fresh.set(snap(2, [next[0], { ...next[1], text: 'xxxxxxxxxx' }]));
  assert.equal(instanceOf(h).statsFor('pt2').characterRate, 9);
  assert.equal(instanceOf(h).liveEl().textContent, '3.0t/s');   // 9 ÷ 沿用的 3；回默认 2 会读 4.5
});

test('issue #483: a later calibration updates the remembered ratio via bounded EMA', () => {
  const h = harness();
  const store = driveStreaming(h);
  const rebind = (turnId, len) => {
    // 切走再切回：store 换代触发重绑（上一条同款）
    const rows = [
      { rowId: 3, turnId: turnId, productTurnId: turnId, kind: 'turnHeader', state: 'running' },
      { rowId: 4, turnId: turnId, productTurnId: turnId, kind: 'assistantText', text: 'x'.repeat(len) },
    ];
    const fresh = makeStore(snap(1, rows));
    h.diagSessions.length = 0;
    h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store: fresh });
    h.runTimers(100);   // 心跳：重绑到新 store
    return { fresh, rows };
  };
  const done = () => header('completedSuccess', { outputTokens: 50, modelDurationMs: 1000, activeMs: 1000 });
  h.clock.now = 2000;
  store.set(snap(3, [done(), text('a'.repeat(150))]));                  // 比例 3（150/50）
  store.set(snap(5, [header('running')], 'sid_other'));
  const second = rebind('pt2', 1);
  h.clock.now = 3000;
  second.fresh.set(snap(2, [second.rows[0], { ...second.rows[1], text: 'x'.repeat(200) }]));
  second.fresh.set(snap(3, [
    { rowId: 3, turnId: 'pt2', productTurnId: 'pt2', kind: 'turnHeader', state: 'completedSuccess', outputTokens: 50, modelDurationMs: 1000, activeMs: 1000 },
    { rowId: 4, turnId: 'pt2', productTurnId: 'pt2', kind: 'assistantText', text: 'x'.repeat(200) },
  ]));         // 200 ÷ 50 = 4 → v540 EMA: 0.35*4 + 0.65*3 = 3.35
  second.fresh.set(snap(5, [header('running')], 'sid_other'));
  const third = rebind('pt3', 1);
  h.clock.now = 4000;
  third.fresh.set(snap(2, [third.rows[0], { ...third.rows[1], text: 'x'.repeat(68) }]));   // 67 字符/s
  assert.equal(instanceOf(h).statsFor('pt3').characterRate, 67);
  assert.equal(instanceOf(h).liveEl().textContent, '20.0t/s');    // 67 ÷ 3.35 = 20.0；停在旧值 3 会读 22.3
});

test('⑥ dispose releases store subscriptions, removes deterministic nodes and clears timers', () => {
  const h = harness();
  const store = driveStreaming(h);
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  h.window.__zusageDispose();
  assert.equal(store.subscribers(), 0);
  assert.ok(store.offs >= 1);
  assert.equal(h.deterministic().length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.frames.size, 0);
});

test('⑦ rate-line toggle off detaches the bridge and withdraws live segment and deterministic lines', () => {
  const h = harness();
  const store = driveStreaming(h);
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  const live = instanceOf(h).liveEl();
  assert.equal(live.textContent, '250.0t/s');
  h.window.__zusagePluginUpdate({ rateLine: false, suggestEnabled: false });   // ⚙ 面板关闭逐问速率行（建议功能同关：本用例验「桥撤下后零订阅」）
  h.runTimers(100);                                    // 下一轮检测（0.1s 心跳）：detach
  h.runTimers(500);                                    // 扫描撤下自插历史行
  assert.equal(store.subscribers(), 0);
  assert.equal(instanceOf(h).statsFor('pt1'), null);
  // v72：桥撤下且本测试无 DB 兜底数据（last.tps 恒为 0）时，合并后的 chip 整条移除，不留空壳
  assert.equal(instanceOf(h).liveEl(), null);
  assert.equal(h.deterministic().length, 0);            // 自插的历史行撤下（模型历史行不在此测）
});

test('⑦b 建议功能开启时，关闭速率行后建议模块自绑一条订阅，桥仍然撤下', () => {
  const h = harness();
  const store = driveStreaming(h);
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  h.runTimers(500);
  h.window.__zusagePluginUpdate({ rateLine: false });   // 只关速率行，建议功能保持开启
  h.runTimers(100);
  h.runTimers(500);
  assert.equal(instanceOf(h).statsFor('pt1'), null, '速度桥仍然撤下');
  assert.equal(store.subscribers(), 1, '剩下的一条是建议模块的独立生命周期订阅');
  h.window.__zusagePluginUpdate({ suggestEnabled: false });   // 关掉建议功能 → 订阅归零
  h.runTimers(100);
  assert.equal(store.subscribers(), 0, '关闭态零订阅');
});

test('⑧ c2t calibration uses the previous completed turn\'s real ratio for the next live estimate', () => {
  const h = harness();
  const store = driveStreaming(h);   // pt1 生成中，characterRate=3（尚无校准样本，用默认比例 2）
  assert.equal(instanceOf(h).liveEl().textContent, '1.5t/s');
  h.clock.now = 2000;
  // pt1 完成（v540 门控 ≥40 token 且 ≥40 字符）：150 字符 ÷ 50 tokens = 每 token 3 字符
  store.set(snap(3, [header('completedSuccess', { outputTokens: 50, modelDurationMs: 1000, activeMs: 1000 }), text('a'.repeat(150))]));
  assert.equal(instanceOf(h).liveEl().textContent, '50.0t/s');
  // 新一轮 t2/pt2 开始生成（同一 store/session，calibration 不随换轮重置）
  h.clock.now = 2100;
  store.set(snap(4, [
    { rowId: 3, turnId: 't2', productTurnId: 'pt2', kind: 'turnHeader', state: 'running' },
    { rowId: 4, turnId: 't2', productTurnId: 'pt2', kind: 'assistantText', text: 'x' },
  ]));
  h.clock.now = 3100;
  store.set(snap(5, [
    { rowId: 3, turnId: 't2', productTurnId: 'pt2', kind: 'turnHeader', state: 'running' },
    { rowId: 4, turnId: 't2', productTurnId: 'pt2', kind: 'assistantText', text: 'xxxxxxxxxx' },
  ]));
  assert.equal(instanceOf(h).statsFor('pt2').characterRate, 9);
  // 用上一轮校准出的 3 字符/token（而非默认 2）：9 ÷ 3 = 3.0
  assert.equal(instanceOf(h).liveEl().textContent, '3.0t/s');
});

test('⑨ nested [data-v4-turn-unit] wrapping a section with the same turn-id inserts exactly one line', () => {
  const h = harness();
  const store = driveStreaming(h);
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  // 真机 DOM 形态：外层 [data-v4-turn-unit] 包一个同 tid 的内层 section（均能单独命中原选择器）
  const outer = h.pane().appendChild(new Element('div'));
  outer.dataset.v4TurnUnit = 'true';
  outer.dataset.turnId = 'pt1';
  const section = outer.appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);         // 不因两个选择器都命中而插两条
  assert.ok(section.children.some(c => c.tagName === 'BLOCKQUOTE'));   // 插在更具体的 section 里
  assert.equal(outer.children.filter(c => c.tagName === 'BLOCKQUOTE').length, 0);
});

test('⑩ completed turn with zero output shows unavailable instead of a meaningless duration number', () => {
  const h = harness();
  const store = driveStreaming(h);
  // 完成但零输出（如纯控制/后台轮次）：真机曾出现"输出 0 tok · 耗时 939.0s"这类无意义数字
  store.set(snap(3, [header('completedSuccess', { outputTokens: 0, modelDurationMs: 1000, activeMs: 939000 })]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  assert.equal(h.deterministic()[0].querySelector('p').textContent, '⚡ 本轮统计不可用(本轮)');
  // 悬浮条 chip：零输出/缺口径的完成轮不再显示刺眼的"速度不可用"，直接回退 DB
  // 分支（本测试无 DB 兜底数据 last.tps=0）→ 整枚 chip 不渲染
  assert.equal(instanceOf(h).liveEl(), null);
});

test('⑩b compact auxiliary turn (timelineMarker type=compact) never shows the unavailable placeholder', () => {
  const h = harness();
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600);
  // v230 实测真机投影：压缩轮 = turnHeader + timelineMarker(marker.type='compact')，
  // header 无 outputTokens、executionKind 恒 'agent'（不可用作信号）
  const marker = extra => ({ rowId: 3, turnId: 't1', productTurnId: 'pt1', kind: 'timelineMarker',
    marker: { type: 'compact', origin: 'manual', status: 'success' }, ...extra });
  const store = makeStore(snap(1, [header('running')]));   // 压缩轮无正文行
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  // 无压缩标记的零输出完成轮（v74 纯控制轮）：仍明示——行为不变
  h.clock.now = 1600;
  store.set(snap(2, [header('completedSuccess', { outputTokens: 0, activeMs: 56000 })]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  assert.equal(h.deterministic()[0].querySelector('p').textContent, '⚡ 本轮统计不可用(本轮)');
  // 投影出现压缩 marker（v230）：撤下误插的误导行（消耗已计入累计，宿主
  // 「上下文已压缩」提示已承载语义），后续扫描不重插
  h.clock.now = 2000;
  store.set(snap(3, [header('completedSuccess', { outputTokens: 0, activeMs: 56000 }), marker()]));
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0);
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0);
  // 模型切换 marker 不是压缩轮：不撤（撤下只认 marker.type=compact）
  h.clock.now = 2800;
  store.set(snap(4, [header('completedSuccess', { outputTokens: 0, activeMs: 56000 }),
    { rowId: 3, turnId: 't1', productTurnId: 'pt1', kind: 'timelineMarker', marker: { type: 'modelChange' } }]));
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  // 压缩轮带输出数字（未来形态）：照常显示真实统计（不过度抑制）
  h.clock.now = 3200;
  store.set(snap(5, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), marker()]));
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  assert.match(h.deterministic()[0].querySelector('p').textContent, /token\/s\(本轮\)/);
});

test('⑪ heartbeat tick alone (no new store push) still advances the observed-seconds display during a stall', () => {
  const h = harness();
  const store = driveStreaming(h);   // 末尾：characterRate=3，liveEl 显示 '1.5t/s'（v326 两 item 拼接无空格）
  assert.equal(instanceOf(h).liveEl().textContent, '1.5t/s');
  // 模拟工具执行期间宿主不再推送新快照：只推进时钟、只触发 bridgeTick 自身的 0.1s 心跳
  h.clock.now = 3100;   // 距上个样本（t=1000）超过 2000ms 陈旧窗口，characterRate 应变为 null
  h.runTimers(100);
  assert.equal(instanceOf(h).statsFor('pt1').characterRate, null);
  // 没有新快照也要能走字：证明心跳本身驱动了刷新，而不是只等 store 通知
  assert.equal(instanceOf(h).liveEl().textContent, '思考03s');
  /* F-01 规则 25：桥静默满 3s（距上次 store 通知）后心跳退避为 1000ms 一拍——走字改按秒推进，
   * 不再每 100ms 一拍；下面每一项触发在途的那一拍（首拍仍可能在快档，之后是 1000ms 档）。 */
  for (const [now, expected] of [
    [59999, '思考59s'], [60000, '思考1:00'], [70000, '思考1:10'], [3599999, '思考59:59'],
    // v464 长计时面：满 1 小时起状态词不出、只剩时间（进位写法仍逐拍钉住）
    [3600000, '1:00:00'], [3610000, '1:00:10'], [3660000, '1:01:00'], [3670000, '1:01:10'],
  ]) {
    h.clock.now = now;
    h.runHeartbeat();
    assert.equal(instanceOf(h).liveEl().textContent, expected);
  }
  // 无可测字符流=思考态：chip 图标切到动效脑（v77：用户语义"生成中"改"思考中"）
  assert.equal(instanceOf(h).liveIconKind(), 'think');
  assert.equal(store.subscribers(), 1);   // 心跳没有误判成"店铺换代"而重新订阅/脱离
});

/* ---------- issue #309：100ms 心跳不得对桥包装 getState()（specs/perf-lag-reduction.md 规则 10–12） ----------
 * 桥 v2 的 getState() 每次都是整窗深拷贝（本机 374 行 ≈1ms，报告者 6868 行 ≈86ms）。症状路径是
 * 「心跳每拍读 store」，所以这里用读取计数桩复现——读取次数是确定的，不依赖计时。 */
function countReads(store) {
  const real = store.getState, c = { n: 0 };
  store.getState = function () { c.n += 1; return real.call(this); };
  return c;
}

test('issue #309: heartbeat ticks do not read the store while the snapshot record is fresh', () => {
  const h = harness();
  const store = driveStreaming(h);
  const reads = countReads(store);
  for (let i = 0; i < 20; i++) { h.clock.now += 100; h.runTimers(100); }   // 2 秒心跳，没有任何推送
  assert.equal(reads.n, 0, '100ms 心跳不得对桥包装 getState()：v2 桥每次读 = 整窗深拷贝，每拍两次就占满主线程');
  assert.equal(store.subscribers(), 1, '订阅没有因为不读 store 而丢失');
});

test('issue #309: a stale snapshot record is refreshed with exactly one read, which doubles as the liveness probe', () => {
  const h = harness();
  const store = driveStreaming(h);
  const reads = countReads(store);
  h.advanceDate(2500);   // 记录超过 SNAP_FRESH_MS(2s)
  h.runTimers(100);
  assert.equal(reads.n, 1, '陈旧后的首个心跳回源恰好一次（同拍 subRunningList 复用刷新后的记录）');
  for (let i = 0; i < 10; i++) h.runTimers(100);
  assert.equal(reads.n, 1, '刷新后回到零读取');
  // store 在两次通知之间失效（getState → null 且不再通知）：探活窗口内仍视为健康，陈旧后的首个心跳才发现
  h.diagSessions.length = 0;   // 宿主注册表同时撤掉该条目，否则同拍会重绑回同一个夹具对象（见 ⑤）
  store.state = null;
  for (let i = 0; i < 5; i++) h.runTimers(100);
  assert.equal(store.subscribers(), 1, '记录新鲜期内不探活');
  assert.equal(store.offs, 0);
  h.advanceDate(2500);
  h.runTimers(100);
  assert.equal(store.subscribers(), 0, '陈旧后的首个心跳回源读到 null：脱离并释放订阅');
  assert.ok(store.offs >= 1, '同时释放了桥包装的租约');
  assert.equal(instanceOf(h).statsFor('pt1'), null, 'tracker 已 dispose');
});

/* ---------- issue #342（specs/perf-lag-reduction.md 规则 18a）：回源实测 ≥8ms（含界）时新鲜窗退避
 * 2s→4s→8s 封顶。拷贝成本经假 performance 时钟注入（h.clock.now 在 getState 桩内恰 +8ms），
 * 新鲜度窗口仍按 Date.now 偏移（advanceDate）推进，两者独立、判定确定。 ---------- */
test('issue #342: an expensive re-read (>= 8ms) backs the fresh window off, capped at 8s; a cheap one restores 2s', () => {
  const h = harness();
  const store = driveStreaming(h);
  const reads = countReads(store);
  const inner = store.getState;
  store.getState = function () { const v = inner.call(this); h.clock.now += 8; return v; };   // 恰 8ms（≥ 阈值含界）
  h.advanceDate(2500);
  h.runTimers(100);
  assert.equal(reads.n, 1, '陈旧后的首个心跳回源一次');
  assert.equal(h.window.__zusageDiag.snapSrcMs, 8, 'snapSrcMs 落 diag 且恰为阈值（>8 变异在此变红）');
  for (let i = 0; i < 25; i++) { h.advanceDate(100); h.runTimers(100); }   // 再走 2.5s：落在退避后的 4s 窗内
  assert.equal(reads.n, 1, '回源实测 8ms ≥ 8ms：新鲜窗退避到 4s，2.5s 内不再回源（修复前此处 reads=2）');
  h.advanceDate(1600);
  h.runTimers(100);   // 累计 4.1s ≥ 4s：恰好再回源一次，成本仍贵 → 升到 2 档
  assert.equal(reads.n, 2);
  h.advanceDate(8500);
  h.runTimers(100);   // 8s 窗届满：第三次贵回源——档位必须封顶在 2（窗不再翻倍到 16s）
  assert.equal(reads.n, 3, '退避封顶：新鲜窗停在 8s（min(2→3) 变异在此变红）');
  store.getState = inner;   // 恢复零成本读取（<8ms）
  h.advanceDate(8500);
  h.runTimers(100);   // 8s 窗届满：回源且测得廉价 → 档位回 0
  assert.equal(reads.n, 4);
  h.advanceDate(2500);
  h.runTimers(100);   // 2s 窗届满：恢复原 2s 节奏
  assert.equal(reads.n, 5, '廉价回源后档位回落：2s 节奏恢复');
});

test('issue #342: perfMs prefers performance.now and falls back to Date.now when unavailable', () => {
  const m = source.match(/function perfMs\(\) \{[\s\S]*?\n  \}/);
  assert.ok(m, 'perfMs 定义随 00 分片进入构建产物');
  assert.equal(vm.runInNewContext('(' + m[0] + ')', { Date: { now: () => 1234 } })(), 1234, 'performance 缺位回退 Date.now');
  assert.equal(vm.runInNewContext('(' + m[0] + ')', { performance: { now: () => 5.5 }, Date: { now: () => 1234 } })(), 5.5, '优先 performance.now');
  assert.equal(vm.runInNewContext('(' + m[0] + ')', { performance: { now: 'x' }, Date: { now: () => 9 } })(), 9, 'now 非函数同样回退');
});

test('issue #309: one store push costs exactly one read through the whole overlay path', () => {
  const h = harness();
  const store = driveStreaming(h);
  const reads = countReads(store);
  h.clock.now = 1100;
  store.set(snap(3, [header('running'), text('abcdefghi')]));
  assert.equal(reads.n, 1, 'subscribeStore 读一次并把 state 交给回调；回调与同步触发的 updateLive 都不再二读');
  assert.equal(instanceOf(h).statsFor('pt1').totalCharacters, 9, '读到的数据确实被消费');
});

for (const rendererCount of [1, 2, 4, 8]) {
  test(`synthetic ${rendererCount}-renderer Goal concurrency consumes each child snapshot independently`, () => {
    const perPane = 8;
    const baselineMode = process.env.ZUSAGE_TEST_BASELINE === '1';
    const renderers = [];
    const children = [];
    for (let paneIndex = 0; paneIndex < rendererCount; paneIndex++) {
      const h = harness(true, {}, false, true);
      const paneId = `goal_${paneIndex}`;
      h.setPanes([paneId]);
      h.inject(); h.boot(); h.runTimers(600);
      const instances = h.window.bridgeTest.instances();
      assert.equal(instances.length, 1, `${paneId} has one overlay instance in its renderer`);
      const sid = `sid_${paneId}`;
      const childIds = Array.from({ length: perPane }, (_, i) => `sess_subagent_${paneId}_${i}`);
      const mainRows = [header('running'), text('seed'), ...childIds.map((childSessionId, i) => ({
        rowId: 3 + i, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId,
      }))];
      const mainStore = makeStore(snap(1, mainRows, sid));
      h.diagSessions.push({ key: '__base__ /fixture/ws', topic: `conversation/${sid}`, store: mainStore });
      const rendererChildren = [];
      for (const [childIndex, childSid] of childIds.entries()) {
        const expectedCharacters = 10 + paneIndex * 20 + childIndex;
        const store = makeStore(snap(1, [header('running'), text('a')], childSid));
        const child = { paneId, childSid, store, expectedCharacters, h, instance: instances[0] };
        children.push(child);
        rendererChildren.push(child);
        h.diagSessions.push({ key: '__base__ /fixture/ws', topic: `conversation/${childSid}`, store });
      }
      h.runTimers(100);
      for (const child of rendererChildren)
        assert.equal(child.store.subscribers(), 1, `${child.childSid} is independently subscribed`);
      h.frames.clear();
      h.window.__zuTestLiveUpdates = 0;
      h.window.__zuTestLiveProjections = [];
      renderers.push({ h, paneId, instance: instances[0], mainStore, children: rendererChildren });
    }

    for (const { h } of renderers) h.clock.now += 1000;
    for (const child of children)
      child.store.set(snap(2, [header('running'), text('abc')], child.childSid));
    for (const { h } of renderers) h.clock.now += 400;
    for (const child of children) {
      child.store.set(snap(3, [header('running'), text('x'.repeat(child.expectedCharacters))], child.childSid));
      const slot = child.instance.subRateSlots()[child.childSid];
      assert.ok(slot, `${child.paneId} owns its ${child.childSid} slot`);
      assert.equal(slot.tracker.get('pt1').totalCharacters, child.expectedCharacters,
        `${child.paneId}/${child.childSid} consumed its latest snapshot`);
    }

    const totalLiveUpdates = () => renderers.reduce((sum, renderer) => sum + renderer.h.liveUpdates(), 0);
    assert.equal(totalLiveUpdates(), baselineMode ? children.length * 2 : 0,
      'candidate waits for one display frame while baseline projects every notification');
    assert.equal(renderers.reduce((sum, renderer) => sum + renderer.h.frames.size, 0), baselineMode ? 0 : rendererCount,
      'pending display work is bounded to one frame in each renderer pane');
    assert.equal(renderers.reduce((sum, renderer) => sum + renderer.h.flushFrame(), 0), baselineMode ? 0 : rendererCount);
    assert.equal(totalLiveUpdates(), baselineMode ? children.length * 2 : rendererCount,
      'candidate projection count is exactly the number of renderer panes');
    console.log('goal-renderer-bench ' + JSON.stringify({
      rendererContexts: rendererCount, childStores: children.length, notifications: children.length * 2,
      paneDisplayProjections: totalLiveUpdates(), mode: baselineMode ? 'main' : 'candidate',
    }));

    for (const renderer of renderers) {
      const { h, paneId, instance } = renderer;
      const expectedChildren = renderer.children;
      const slots = instance.subRateSlots();
      assert.deepEqual(Object.keys(slots).sort(), expectedChildren.map(child => child.childSid).sort(),
        `${paneId} contains only its own child sessions`);
      for (const child of expectedChildren)
        assert.equal(slots[child.childSid].tracker.get('pt1').totalCharacters, child.expectedCharacters,
          `${paneId} state is not overwritten by another renderer's store`);
      const expectedSum = Object.values(slots).reduce((sum, slot) => sum + (slot.rate == null ? 0 : slot.rate), 0);
      const projections = h.liveProjections().filter(projection => projection.pid === paneId);
      assert.equal(projections.length, baselineMode ? perPane * 2 : 1,
        `${paneId} display work is isolated and bounded`);
      assert.equal(projections[projections.length - 1].rate, expectedSum,
        `${paneId} projection reflects its latest child-slot state only`);
    }

    for (const renderer of renderers) {
      renderer.h.window.__zusageDispose();
      for (const child of renderer.children) assert.equal(child.store.subscribers(), 0, 'dispose releases every child subscription');
      assert.equal(renderer.h.frames.size, 0, 'dispose leaves no pending display frame');
    }
  });
}

test('multi-pane sub-agent notifications ingest every store snapshot while coalescing pane display refreshes per frame', () => {
  const h = harness(true, {}, false, true);
  const paneIds = Array.from({ length: 4 }, (_, i) => String.fromCharCode(97 + i));
  const perPane = 8;
  const baselineMode = process.env.ZUSAGE_TEST_BASELINE === '1';
  h.setPanes(paneIds);
  h.inject(); h.boot(); h.runTimers(600);
  assert.equal(h.window.bridgeTest.instances().length, paneIds.length, 'one overlay instance per pane');

  const mainStores = [];
  const childStores = [];
  for (const paneId of paneIds) {
    const sid = `sid_${paneId}`;
    const childIds = Array.from({ length: perPane }, (_, i) => `sess_subagent_${paneId}_${i}`);
    const mainRows = [header('running'), text('seed'), ...childIds.map((childSessionId, i) => ({
      rowId: 3 + i, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId,
    }))];
    const mainStore = makeStore(snap(1, mainRows, sid));
    mainStores.push(mainStore);
    h.diagSessions.push({ key: '__base__ /fixture/ws', topic: `conversation/${sid}`, store: mainStore });
    for (const [i, childSid] of childIds.entries()) {
      const childStore = makeStore(snap(1, [header('running'), text('a')], childSid));
      childStores.push({ paneId, childSid, tid: 'pt1', store: childStore, expectedCharacters: 8 + i });
      h.diagSessions.push({ key: '__base__ /fixture/ws', topic: `conversation/${childSid}`, store: childStore });
    }
  }
  h.runTimers(100);   // both pane bridges bind; each binds its eight child stores
  const instances = h.window.bridgeTest.instances();
  for (const store of mainStores) assert.equal(store.subscribers(), 1, 'each main pane keeps one subscription');
  for (const child of childStores) assert.equal(child.store.subscribers(), 1, `${child.childSid} stays subscribed`);

  h.frames.clear();   // discard only the fixture's perpetual track frames; count coalescing frames below
  h.window.__zuTestLiveUpdates = 0;
  h.window.__zuTestLiveProjections = [];
  const cpuStart = process.cpuUsage();
  const wallStart = process.hrtime.bigint();
  h.clock.now += 1000;
  for (const child of childStores)
    child.store.set(snap(2, [header('running'), text('abc')], child.childSid));
  h.clock.now += 400;
  for (const child of childStores) {
    child.store.set(snap(3, [header('running'), text('x'.repeat(child.expectedCharacters))], child.childSid));
    const paneInstance = instances.find(instance => instance.pid === child.paneId);
    assert.ok(paneInstance, `pane ${child.paneId} instance exists`);
    assert.equal(paneInstance.subRateSlots()[child.childSid].tracker.get(child.tid).totalCharacters,
      child.expectedCharacters, `pane ${child.paneId}/${child.childSid}: every child snapshot reaches its own tracker`);
  }

  const notificationProjectionCount = baselineMode ? childStores.length * 2 : 0;
  assert.equal(h.liveUpdates(), notificationProjectionCount, baselineMode
    ? 'main baseline projects once per child store notification'
    : 'child notifications have not run the expensive pane display projection before the frame');
  assert.equal(h.frames.size, baselineMode ? 0 : paneIds.length,
    baselineMode ? 'main baseline queues no animation-frame projection' : 'at most one coalescing rAF is queued per affected pane');
  assert.equal(h.flushFrame(), baselineMode ? 0 : paneIds.length,
    baselineMode ? 'main baseline has no coalesced frame to flush' : 'one frame callback is queued per pane');
  assert.equal(h.liveUpdates(), baselineMode ? notificationProjectionCount : paneIds.length,
    baselineMode ? 'all baseline pane projections already ran synchronously' : 'each pane display projection runs once using the latest slot values');
  for (const paneId of paneIds) {
    const pane = instances.find(instance => instance.pid === paneId);
    const expectedSum = Object.values(pane.subRateSlots()).reduce((sum, slot) => sum + (slot.rate == null ? 0 : slot.rate), 0);
    const paneProjections = h.liveProjections().filter(projection => projection.pid === paneId);
    assert.equal(paneProjections.length, baselineMode ? perPane * 2 : 1,
      `pane ${paneId} projected once per notice at baseline, or once in the candidate frame`);
    assert.equal(paneProjections[paneProjections.length - 1].rate, expectedSum,
      `pane ${paneId} display projection uses the latest synchronous child-slot sum`);
  }
  const elapsedNs = Number(process.hrtime.bigint() - wallStart);
  const cpu = process.cpuUsage(cpuStart);
  console.log('subagent-bench ' + JSON.stringify({
    panes: paneIds.length, childStores: childStores.length, notifications: childStores.length * 2,
    paneDisplayProjections: h.liveUpdates(), wallMs: elapsedNs / 1e6, cpuMs: (cpu.user + cpu.system) / 1000,
    mode: baselineMode ? 'main' : 'candidate',
  }));

  if (baselineMode) {
    h.window.__zusageDispose();
    for (const store of mainStores) assert.equal(store.subscribers(), 0, 'baseline dispose releases each main subscription');
    for (const child of childStores) assert.equal(child.store.subscribers(), 0, 'baseline dispose releases every child subscription');
    return;
  }
  for (const store of mainStores) assert.equal(store.subscribers(), 1, 'display flush preserves main subscriptions');
  for (const child of childStores) assert.equal(child.store.subscribers(), 1, 'display flush preserves child subscriptions');

  const childA = childStores.find(child => child.paneId === 'a');
  h.clock.now += 1000;
  childA.store.set(snap(4, [header('running'), text('x'.repeat(childA.expectedCharacters + 2))], childA.childSid));
  assert.equal(h.frames.size, 1, 'a child update schedules a trailing frame after the prior frame has flushed');
  const canceledMainUpdateFrame = [...h.frames.values()][0];
  h.clock.now += 100;
  mainStores[0].set(snap(2, [header('running'), text('seed'), ...Array.from({ length: perPane }, (_, i) => ({
    rowId: 3 + i, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId: `sess_subagent_a_${i}`,
  }))], 'sid_a'));
  assert.equal(h.liveUpdates(), paneIds.length + 1, 'ordinary main-session notification still refreshes synchronously');
  assert.equal(h.frames.size, 0, 'synchronous main-session refresh consumes the queued child projection');
  canceledMainUpdateFrame();
  assert.equal(h.liveUpdates(), paneIds.length + 1, 'a dequeued child frame delivered after synchronous refresh is inert');
  assert.equal(instances[0].subRateSlots()[childA.childSid].tracker.get(childA.tid).totalCharacters,
    childA.expectedCharacters + 2, 'the synchronous refresh sees the latest child tracker state');

  h.clock.now += 1000;
  childA.store.set(snap(5, [header('running'), text('x'.repeat(childA.expectedCharacters + 3))], childA.childSid));
  const childB = childStores.find(child => child.paneId === 'b');
  h.clock.now += 1000;
  childB.store.set(snap(4, [header('running'), text('x'.repeat(childB.expectedCharacters + 2))], childB.childSid));
  assert.equal(h.frames.size, 2, 'pending display frames remain independent across panes');
  const lateCallbacks = [...h.frames.values()];
  const callsBeforeDispose = h.liveUpdates();
  instances[0].dispose();
  assert.equal(h.frames.size, 1, 'disposing pane a cancels only pane a pending display frame');
  lateCallbacks[0]();
  assert.equal(h.liveUpdates(), callsBeforeDispose, 'manually delivering the canceled pane callback is inert');
  assert.equal(mainStores[0].subscribers(), 0, 'disposing pane a releases its main subscription');
  for (const child of childStores.filter(child => child.paneId === 'a'))
    assert.equal(child.store.subscribers(), 0, 'disposing pane a releases its child subscriptions');
  assert.equal(h.flushFrame(), 1, 'pane b still flushes independently');
  assert.equal(h.liveUpdates(), callsBeforeDispose + 1, 'pane b display projection runs once');

  const childC = childStores.find(child => child.paneId === 'c');
  const mainC = instances.find(instance => instance.pid === 'c');
  h.clock.now += 1000;
  childC.store.set(snap(4, [header('running'), text('x'.repeat(childC.expectedCharacters + 2))], childC.childSid));
  assert.equal(h.frames.size, 1, 'pane c has one pending child projection before its main bridge detaches');
  const lateDetachCallback = [...h.frames.values()][0];
  const callsBeforeDetach = h.liveUpdates();
  mainStores[2].set(snap(2, [header('running'), text('seed')], 'sid_c_replaced'));
  assert.equal(mainC.bridgeInfo().bound, false, 'main bridge detaches when its store changes session identity');
  assert.equal(h.frames.size, 0, 'main bridge detach cancels its pending child projection');
  lateDetachCallback();
  assert.equal(h.liveUpdates(), callsBeforeDetach + 1, 'late canceled callback does not run after main bridge detach');
  assert.equal(childC.store.subscribers(), 0, 'main bridge detach releases its child store subscriptions');

  h.window.__zusageDispose();
  for (const store of mainStores) assert.equal(store.subscribers(), 0, 'dispose releases each remaining main subscription');
  for (const child of childStores) assert.equal(child.store.subscribers(), 0, 'dispose releases every child subscription');
  assert.equal(h.frames.size, 0, 'dispose cancels queued animation frames');
});

test('sub-agent display refresh stays synchronous when requestAnimationFrame is unavailable', () => {
  const h = harness(true, {}, false, true);
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600);
  const childSid = 'sess_subagent_a_0';
  const mainStore = makeStore(snap(1, [header('running'), text('seed'), {
    rowId: 3, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId: childSid,
  }], 'sid_a'));
  const childStore = makeStore(snap(1, [header('running'), text('a')], childSid));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store: mainStore });
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: `conversation/${childSid}`, store: childStore });
  h.runTimers(100);
  assert.equal(childStore.subscribers(), 1);
  h.frames.clear();
  h.setRafAvailable(false);
  const before = h.liveUpdates();
  h.clock.now = 1000;
  childStore.set(snap(2, [header('running'), text('abcdef')], childSid));
  assert.equal(h.liveUpdates(), before + 1, 'without rAF the child callback uses the synchronous fallback');
  assert.equal(h.frames.size, 0, 'fallback does not leave a queued frame');
  const fallbackRate = instanceOf(h).subRateSlots()[childSid].rate;
  assert.equal(typeof fallbackRate, 'number', 'the fallback notification produced a measurable slot rate');
  const fallbackProjection = h.liveProjections().filter(projection => projection.pid === 'a').pop();
  assert.ok(fallbackProjection, 'the fallback refresh is attributed to its pane');
  assert.equal(fallbackProjection.rate, fallbackRate, 'fallback refresh projects the already recomputed slot sum');
  h.window.__zusageDispose();
  assert.equal(childStore.subscribers(), 0, 'fallback subscription is still released on dispose');
});

test('a child store that binds inside a synchronous main-session refresh leaves no extra display frame', () => {
  const h = harness(true, {}, false, true);
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600);
  const mainStore = makeStore(snap(1, [header('running'), text('seed')], 'sid_a'));   // 起初没有运行中的子代理
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store: mainStore });
  h.runTimers(100);   // 主桥绑定；此时没有子代理槽位
  const childSid = 'sess_subagent_a_0';
  const childStore = makeStore(snap(1, [header('running'), text('abcdef')], childSid));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: `conversation/${childSid}`, store: childStore });
  h.frames.clear();
  const before = h.liveUpdates();
  h.clock.now += 1000;
  mainStore.set(snap(2, [header('running'), text('seed'), {
    rowId: 3, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId: childSid,
  }], 'sid_a'));   // 主会话推送：updateLive → subRateTick 绑定子代理 store，subscribeStore 的同步首调发生在这次 updateLive 之内
  assert.equal(childStore.subscribers(), 1, 'the child store binds inside the synchronous main-session refresh');
  assert.equal(h.liveUpdates(), before + 1, 'the main-session notification projects exactly once');
  assert.equal(h.frames.size, 0, 'the synchronous first child callback schedules no extra frame');
  assert.ok(childSid in instanceOf(h).subRateSlots(), 'the freshly bound child owns its slot');
  h.window.__zusageDispose();
  assert.equal(childStore.subscribers(), 0, 'the child subscription is released on dispose');
});

test('hidden sub-agent notifications refresh synchronously on the existing visibility-resume bridge wake', () => {
  const h = harness(true, {}, false, true);
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600);
  const childSid = 'sess_subagent_a_0';
  const mainStore = makeStore(snap(1, [header('running'), text('seed'), {
    rowId: 3, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId: childSid,
  }], 'sid_a'));
  const childStore = makeStore(snap(1, [header('running'), text('a')], childSid));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store: mainStore });
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: `conversation/${childSid}`, store: childStore });
  h.runTimers(100);
  h.frames.clear();
  const before = h.liveUpdates();

  h.setHidden(true);
  h.clock.now = 1000;
  childStore.set(snap(2, [header('running'), text('abcdef')], childSid));
  assert.equal(h.liveUpdates(), before, 'hidden rAF does not project display synchronously');
  assert.equal(h.frames.size, 1, 'the hidden-window display update remains bounded to one pending frame');
  assert.equal(instanceOf(h).subRateSlots()[childSid].tracker.get('pt1').totalCharacters, 6,
    'hidden notification still synchronously ingests the latest child snapshot');
  const queuedChildFrame = [...h.frames.values()][0];

  h.setHidden(false);
  assert.ok(h.runTimeouts(0) >= 1, 'the existing visibility-resume track restart fires');
  assert.equal(h.runTimeouts(50), 1, 'the existing visibility-resume bridge wake fires once');
  assert.equal(h.liveUpdates(), before + 1, 'bridge wake immediately projects the latest child state');
  assert.ok(![...h.frames.values()].includes(queuedChildFrame), 'the synchronous resume projection cancels the queued child frame');
  const latestRate = instanceOf(h).subRateSlots()[childSid].rate;
  const projectedRates = h.liveProjections().filter(projection => projection.pid === 'a');
  assert.equal(projectedRates[projectedRates.length - 1].rate, latestRate,
    'resume projection reads the latest child-slot rate');
  h.window.__zusageDispose();
  assert.equal(h.frames.size, 0, 'dispose leaves no pending child display frame');
});

test('issue #309: the synthetic "thinking" branch (no turn stats yet) also reads from the record, not the store', () => {
  const h = harness();
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600);
  const store = makeStore({ ...snap(1, []), control: { phase: 'running' } });   // 空窗 + running：v87/v116 合成「思考中」
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);   // 绑定
  const reads = countReads(store);
  for (let i = 0; i < 10; i++) { h.clock.now += 100; h.runTimers(100); }
  assert.equal(reads.n, 0, '合成分支原来每拍再读一次 store');
  assert.match(instanceOf(h).liveEl().textContent, /^思考\d/, '合成「思考中」仍在走字');
  h.clock.now += 100;
  store.set({ ...snap(2, []), control: { phase: 'running' } });
  assert.equal(reads.n, 1, '一次推送仍只读一次');
});

test('theme busy follows the host control phase: ended sessions are idle; only prewarming/running or active works are busy', () => {
  /* 宿主 control.phase 只有 draft／prewarming／running／completedSuccess／completedInterrupted／error，没有 "idle"（zcode-protocol-v4 snapshot.ts）。
   * 旧判定在没有实时统计时拿 "idle" 比较：已结束的会话（重启后、切会话后、末轮 turnHeader 滑出尾窗）一直算忙，雪景粒子 ÷3。 */
  const h = harness();
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600);
  const pane = instanceOf(h);
  assert.equal(typeof pane.themeBusy, 'function');
  assert.equal(pane.themeBusy(), true, '未绑定会话：不知道，按忙');
  const store = makeStore({ ...snap(1, []), control: { phase: 'completedSuccess', activeWorks: [] } });
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);   // 绑定（空窗：没有 turnHeader，拿不到实时统计）
  const setControl = (seq, phase, activeWorks = []) => { store.set({ ...snap(seq, []), control: { phase, activeWorks } }); };
  assert.equal(pane.themeBusy(), false, '已结束的会话是闲');
  setControl(2, 'completedInterrupted'); assert.equal(pane.themeBusy(), false, '被中断的会话没有在途的工作');
  setControl(3, 'error'); assert.equal(pane.themeBusy(), false, '出错的会话没有在途的工作');
  setControl(4, 'draft'); assert.equal(pane.themeBusy(), false, '草稿是闲');
  setControl(5, 'prewarming'); assert.equal(pane.themeBusy(), true, '预热中是在途');
  setControl(6, 'running'); assert.equal(pane.themeBusy(), true, '生成中是在途');
  setControl(7, 'completedSuccess', [{ kind: 'goalVerifier', startedAt: 1 }]); assert.equal(pane.themeBusy(), true, '阶段已结束但 activeWorks 非空：仍在途');
  setControl(8, 'queued'); assert.equal(pane.themeBusy(), true, '不认识的阶段按忙（宁可少画）');
  setControl(9, 'completedSuccess'); assert.equal(pane.themeBusy(), false, '回到已结束：闲');
  h.window.__zusageDispose();
});

test('theme busy: a draft conversation (data-session-id="draft", no store to bind) is idle instead of "unknown"', () => {
  /* 宿主把还没发过第一条输入的会话标成 data-session-id="draft"：纯内存态、没有可绑定的 store。旧判定把「没绑定会话」一律按忙，
   * 新建任务页一打开雪景就只有 1/3 密度（隔离实例实测：draft 视图 128 片，切到一个已结束的会话后 385 片）。 */
  const h = harness();
  h.setPanes(['x']); h.pane().setAttribute('data-session-id', 'draft');
  h.inject(); h.boot(); h.runTimers(600); h.runTimers(100);   // 协调器 600ms 一拍把 pane 派发给实例，再走一拍 100ms 心跳（attach 之后 instSid 才是 draft）
  const pane = instanceOf(h);
  assert.equal(pane.themeBusy(), false, '草稿会话没有在途的工作');
  /* 现有会话但绑定不上 store（桥缺席／会话不在注册表里）仍然是「不知道，按忙」 */
  h.pane().setAttribute('data-session-id', 'sid_missing'); h.runTimers(600); h.runTimers(100);
  assert.equal(pane.themeBusy(), true, '绑定不上的现有会话：不知道，按忙');
  h.window.__zusageDispose();
});

test('issue #309: switching the pane to another session rebinds in the same tick, not after the probe window', () => {
  const h = harness();
  const a = driveStreaming(h);
  const b = makeStore(snap(1, [header('running'), text('xyz')], 'sid_b'));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_b', store: b });
  h.pane().dataset.sessionId = 'sid_b';
  h.runTimers(600);   // 协调器 tick（pendingSid）+ heavy（instSid）：实例会话切到 sid_b
  h.runTimers(100);   // 心跳：记录仍新鲜，但 handle.sid ≠ 当前会话 → 立即重绑
  assert.equal(a.subscribers(), 0, '旧 store 订阅立即释放');
  assert.equal(b.subscribers(), 1, '新会话的 store 在同一拍绑定，不等探活窗口');
});

/* 昂贵 store：每读一次把夹具的 performance.now 推进 96ms，等价于 6800+ 行整窗拷贝的耗时。 */
function expensiveStore(h, snapshot, costMs = 96) {
  const store = makeStore(snapshot), real = store.getState;
  store.getState = function () { h.clock.now += costMs; return real.call(this); };
  return store;
}
function newTimersSince(h, known) { return [...h.timers].filter(([k]) => !known.has(k)); }

test('issue #309: an expensive session coalesces a push burst into one trailing run on the latest state', () => {
  const h = harness();
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600);
  const store = expensiveStore(h, snap(1, [header('running'), text('abc')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);   // 绑定：初次处理实测 96ms → 预算间隔 864ms
  assert.equal(instanceOf(h).statsFor('pt1').totalCharacters, 3);
  const known = new Set(h.timers.keys());
  store.set(snap(2, [header('running'), text('abcdef')]));
  store.set(snap(3, [header('running'), text('abcdefghi')]));
  assert.equal(instanceOf(h).statsFor('pt1').totalCharacters, 3, '间隔内的推送被合并：tracker 仍是上一次处理的数据');
  const trailing = newTimersSince(h, known);
  assert.equal(trailing.length, 1, '整段突发只排一个尾部定时器');
  assert.ok(trailing[0][1].ms > 0 && trailing[0][1].ms <= 864, '定时器在预算间隔届满时触发');
  h.clock.now += 900;
  h.timers.delete(trailing[0][0]); trailing[0][1].fn();
  assert.equal(instanceOf(h).statsFor('pt1').totalCharacters, 9, '尾部处理读到的是最新状态，中间帧不丢最终结果');
});

test('issue #309: disposing with a pending trailing run leaves no timer and never touches the store again', () => {
  const h = harness();
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600);
  const store = expensiveStore(h, snap(1, [header('running'), text('abc')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  const known = new Set(h.timers.keys());
  store.set(snap(2, [header('running'), text('abcdef')]));   // 合并中：尾部定时器待触发
  assert.equal(newTimersSince(h, known).length, 1);
  const stale = newTimersSince(h, known)[0][1];
  h.window.__zusageDispose();
  assert.equal(h.timers.size, 0, 'dispose 同时清掉订阅持有的尾部定时器');
  assert.equal(store.subscribers(), 0);
  const reads = countReads(store);
  stale.fn();   // 即使迟到的回调仍被调到
  assert.equal(reads.n, 0, '已关闭的订阅不再读 store');
});

test('⑫ bar chip mirrors the running toolCall state (verb + elapsed) instead of a stale 生成中', () => {
  const h = harness();
  const store = driveStreaming(h);   // 正文流式中：'1.5t/s'
  assert.equal(instanceOf(h).liveEl().textContent, '1.5t/s');
  // 工具开始执行（本轮最后一个活动行变为 running 的 toolCall）：悬浮条切到宿主同款动词
  store.set(snap(3, [header('running'), text('abcdef'),
    { rowId: 5, turnId: 't1', productTurnId: 'pt1', kind: 'toolCall', toolName: 'Edit', inputText: '{}', status: 'running', startedAt: Date.now() - 4200 }]));
  assert.match(instanceOf(h).liveEl().textContent, /^编辑04s$/);   // v151 计时去中点 + v154 动词「X中」体例（用户规格）
  // 工具完成、回到正文流式：恢复估算速度（与 toolCall 行状态再次对应）
  h.clock.now = 4000;
  store.set(snap(4, [header('running'), text('abcdefghij'),
    { rowId: 5, turnId: 't1', productTurnId: 'pt1', kind: 'toolCall', toolName: 'Edit', inputText: '{}', status: 'success' }]));
  assert.match(instanceOf(h).liveEl().textContent, /^\d/);
});

test('⑬ running phases keep distinct generating, thinking and tool icons after updates', () => {
  const h = harness();
  const store = driveStreaming(h);   // 正文流式：运行期=动效脑
  const inst = instanceOf(h);
  assert.equal(inst.liveIconKind(), 'bolt', 'v713：图标值域与 zuSpeedIconKind 同源（正文流估算=闪电）');
  // 思考开始：本轮最后一个活动行变为 reasoning（思考文本流式输出，正文行仍在窗口内）
  h.clock.now = 2000;
  store.set(snap(3, [header('running'), text('abcdef'),
    { rowId: 5, turnId: 't1', productTurnId: 'pt1', kind: 'reasoning', text: '想一想' }]));
  assert.equal(inst.statsFor('pt1').phase, 'thinking');
  assert.equal(inst.liveIconKind(), 'think');   // 相位切换触发整条重渲染：动效脑保持
  assert.match(inst.liveEl().textContent, /^\d+(\.\d+)?t\/s$/);   // 思考文本也在流式：估算速度照常（v326 两 item 拼接无空格）
  // 工具执行期：普通工具=扳手（v713 值域随 zuSpeedIconKind）
  store.set(snap(4, [header('running'), text('abcdef'),
    { rowId: 6, turnId: 't1', productTurnId: 'pt1', kind: 'toolCall', toolName: 'Read', inputText: '', status: 'running', startedAt: Date.now() }]));
  assert.equal(inst.liveIconKind(), 'wrench');
  assert.match(inst.liveEl().textContent, /^读取\d/);   // v151 计时去中点 + v152 读取中（用户规格）
  // 思考结束回正文流式（reasoning 移出窗口，正文行继续增长）：仍为动效脑
  h.clock.now = 3000;
  store.set(snap(5, [header('running'), text('abcdefghij')]));
  assert.equal(inst.statsFor('pt1').phase, 'writing');
  assert.equal(inst.liveIconKind(), 'bolt');
  // 轮次完成：无相位，图标回落到 bolt（真实 tok/s 档位视图）
  store.set(snap(6, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdefghij')]));
  assert.equal(inst.liveIconKind(), 'bolt');
  assert.equal(inst.liveEl().textContent, '250.0t/s');
});

test('⑯ switching to a session whose latest turn finished before this binding does not show a misleading "rate unavailable"', () => {
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.runTimers(600);
  // 直接绑定一个"早已完成"的轮次——没有经历过 running 阶段的实时观测，模拟切换到一个
  // 老会话，桥接首次订阅就看到这一轮早就跑完了（不是我们亲历的完成过程）。
  const store = makeStore(snap(1, [header('completedSuccess',
    { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  const stats = instanceOf(h).statsFor('pt1');
  assert.equal(stats.complete, true);
  assert.equal(stats.observedLive, false);   // 从未见过它处于未完成状态
  // 悬浮条：不该展示"速度不可用"（会被误读成这个会话突然坏了）——
  // 视为没有可用的桥接视图，回退 DB（本测试无 DB 兜底数据）即整条不渲染
  assert.equal(instanceOf(h).liveEl(), null);
  // 对话内历史行不受这个限制：只要完成且有输出，仍然正常展示统计——
  // 用户滚回这条老消息时，期望看到的是数据，不是因为"桥是不是亲历的"而消失
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  assert.equal(h.deterministic()[0].querySelector('p').textContent,
    '⚡ 250.0 token/s(本轮) · 输出 1,000 token · 耗时 5.0s');
});

/* v86：重启/切会话后桥接一步到位捞到的历史存量轮（observedLive=false）可能缺 outputTokens 等
 * 详细字段（宿主恢复的 turnHeader 不带实时完成事件的数据）。这类轮不能被判成"本轮统计不可用"
 * ——那是 v74 为"亲历过的真实零输出轮"准备的文案；缺字段 ≠ 零输出。真机：完全重启后历史轮
 * 曾整页显示"本轮统计不可用(本轮)"。 */
test('⑯b a historical turn caught at binding without output fields is skipped, not marked "unavailable"', () => {
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.runTimers(600);
  const store = makeStore(snap(1, [header('completedSuccess'), text('abcdef')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  const stats = instanceOf(h).statsFor('pt1');
  assert.equal(stats.complete, true);
  assert.equal(stats.observedLive, false);
  assert.equal(stats.outputTokens, null);
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0);   // 不插行：既不编造数字，也不误报"不可用"
  assert.equal(turnRequests(h).length, 0);     // 也不白跑一次数据库旁路查询
});

test('⑯c after a store epoch change re-projects a turn without output fields, its existing line is kept', () => {
  const h = harness();
  const store = driveStreaming(h);
  const { line } = completeTurn(h, store);   // 亲历完成：占位行
  assert.match(line().textContent, /250\.0 token\/s\(本轮\)/);
  store.set(snap(4, [header('completedSuccess'), text('abcdef')], 'sid_a', 'e2'));   // 宿主 store 换代重投影：历史轮不再带 outputTokens
  h.runTimers(500);
  assert.equal(h.deterministic().length, 1);
  assert.match(line().textContent, /250\.0 token\/s\(本轮\)/);   // 保留已有文本，不翻成"不可用"
});

test('⑯e a turn that slid out of the snapshot window keeps its line (window slide ≠ record loss)', () => {
  const h = harness();
  const store = driveStreaming(h);
  const { line } = completeTurn(h, store);
  assert.match(line().textContent, /250\.0 token\/s\(本轮\)/);
  // 新一轮把旧轮挤出 ≤60 行快照窗口：同 session/epoch，窗口里不再有 t1 的任何行 → tracker 删除其记录
  store.set(snap(4, [{ rowId: 9, turnId: 't2', productTurnId: 'pt2', kind: 'turnHeader', state: 'running' }], 'sid_a', 'e1'));
  h.runTimers(500);
  assert.equal(instanceOf(h).statsFor('pt1'), null);
  assert.equal(h.deterministic().length, 1);
  assert.match(line().textContent, /250\.0 token\/s\(本轮\)/);   // 保留：已完成轮的数字不会过时
});

test('⑯d an "unavailable" line left on a historical turn without output fields is removed', () => {
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.runTimers(600);
  const store = makeStore(snap(1, [header('completedSuccess'), text('abcdef')]));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(500);
  // 修复前版本已经插进去的误报行（热更新后仍在 DOM 里）
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  const stale = section.appendChild(new Element('blockquote'));
  stale.dataset.zusageDeterministic = '1';
  const p = stale.appendChild(new Element('p'));
  p.dataset.zusageDeterministic = '1';
  p.textContent = '⚡ 本轮统计不可用(本轮)';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0);   // 撤下误报行，而不是保留或重插
});

test('⑰ a turn observed from "running" still shows its real rate normally (observedLive guard does not over-suppress)', () => {
  const h = harness();
  const store = driveStreaming(h);
  const { line } = completeTurn(h, store);
  // 从 running 一路追踪到 complete：observedLive 应为 true，悬浮条正常显示真实速度，
  // 不会被这次新增的"历史存量"过滤误伤。
  assert.equal(instanceOf(h).statsFor('pt1').observedLive, true);
  assert.equal(instanceOf(h).liveEl().textContent, '250.0t/s');
  assert.equal(instanceOf(h).liveEl().className, 'zu-live zu-sky');   // 250 t/s ∈ 200–300 快速档（v127 十档）
  assert.equal(line().textContent, '⚡ 250.0 token/s(本轮) · 输出 1,000 token · 耗时 5.0s');
});

/* ---------- v78：消息流 loading 插槽状态词已删（[data-zusage-loading-status]） ---------- */
function toolRow(status, extra = {}) {
  return { rowId: 5, turnId: 't1', productTurnId: 'pt1', kind: 'toolCall',
           toolName: 'Read', inputText: '{}', status, ...extra };
}

test('⑱ tool running in the message flow never inserts a status word (v78 removed the feature)', () => {
  const h = harness();
  const store = driveStreaming(h);
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  const slot = section.appendChild(new Element('div'));
  slot.setAttribute('data-zcode-chat-loading-slot', 'true');
  slot.appendChild(new Element('div')).setAttribute('data-zcode-chat-loading-animate', 'true');
  store.set(snap(3, [header('running'), text('abc'), toolRow('running', { startedAt: Date.now() })]));
  h.runTimers(500);
  assert.equal(h.body.collect('[data-zusage-loading-status]', []).length, 0);
});

test('⑲ stale status words from an older generation are removed on dispose', () => {
  const h = harness();
  driveStreaming(h);   // 先驱动 overlay 装配（__zusageDispose 在此挂上）
  // 模拟旧版本残留：直接往 body 塞一个带属性的 span（v76 时代的真实节点形态）
  const stale = h.body.appendChild(new Element('span'));
  stale.setAttribute('data-zusage-loading-status', '1');
  stale.textContent = '正在读取 · 1.0s';
  h.window.__zusageDispose();
  assert.equal(h.body.collect('[data-zusage-loading-status]', []).length, 0);
});

test('⑳ deterministic history line renders at the reduced inline font size (v78)', () => {
  const h = harness();
  const store = driveStreaming(h);
  const { line } = completeTurn(h, store);
  assert.equal(line().style.fontSize, '0.8125rem');   // 内联样式，宿主正文号不再适用
  assert.equal(line().textContent, '⚡ 250.0 token/s(本轮) · 输出 1,000 token · 耗时 5.0s');
});

test('㉑ deterministic line lands before the hover action row and after the closed popover (v79)', () => {
  const h = harness();
  const store = driveStreaming(h);
  h.clock.now = 1600;
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  section.appendChild(new Element('div'));                                   // 正文内容
  const popover = section.appendChild(new Element('div'));
  popover.setAttribute('data-state', 'closed');                              // 弹出层（已关闭）
  const actions = section.appendChild(new Element('div'));                   // hover 工具条
  actions.className = 'flex items-center gap-1 opacity-0 transition-opacity ' +
    'group-hover/assistant-turn:opacity-100 focus-within:opacity-100 ' +
    'has-[[data-bot-group-delivery]]:opacity-100';
  h.runTimers(500);
  const quote = h.deterministic()[0];
  const kids = section.children;
  const at = kids.indexOf(quote);
  assert.ok(at > 0, 'blockquote 已插入容器');
  assert.equal(kids[at - 1], popover, '统计行在 data-state=closed 弹出层之后');
  assert.equal(kids[at + 1], actions, '统计行在 hover 工具条之前');
  // React 重排兜底：工具条被移到统计行之后时，下一个 tick 应摆回来
  section.insertBefore(quote, null);   // 挪到末尾（模拟宿主重排后统计行落在工具条后）
  h.runTimers(500);
  assert.equal(section.children.indexOf(quote) + 1, section.children.indexOf(actions), '重排后被摆回工具条之前');
});

test('㉒ new-session layout: line lands inside the nested content column, above the nested action row (v82)', () => {
  /* 新开会话的真实结构：turn 容器直接子层没有工具条，它嵌在
   * group/assistant-turn flex w-full flex-col gap-5 → flex flex-col gap-5 内容列末尾。
   * v82 深度锚点：insertBefore 落在锚的父容器（内容列）内、工具条之上。 */
  const h = harness();
  const store = driveStreaming(h);
  h.clock.now = 1600;
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  const section = h.pane().appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  const turnRow = section.appendChild(new Element('div'));
  turnRow.className = 'group/assistant-turn flex w-full flex-col gap-5';
  const col = turnRow.appendChild(new Element('div'));
  col.className = 'flex flex-col gap-5';                                      // 内容列
  col.appendChild(new Element('div'));                                        // 正文内容
  const actions = col.appendChild(new Element('div'));                        // 工具条嵌在内容列末尾
  actions.className = 'flex items-center gap-1 opacity-0 transition-opacity ' +
    'group-hover/assistant-turn:opacity-100 focus-within:opacity-100 ' +
    'has-[[data-bot-group-delivery]]:opacity-100';
  h.runTimers(500);
  const quote = h.deterministic()[0];
  assert.equal(quote.parentElement, col, '统计行挂进内容列（flex flex-col gap-5）');
  assert.equal(col.children[col.children.length - 2], quote, '内容列内倒数第二位');
  assert.equal(col.children[col.children.length - 1], actions, 'hover 工具条仍在统计行之后');
  // React 重排兜底：被挪到 section 末尾后，下一 tick 摆回内容列内工具条之前
  section.insertBefore(quote, null);
  h.runTimers(500);
  assert.equal(quote.parentElement, col, '重排后回到内容列');
  assert.equal(col.children.indexOf(quote) + 1, col.children.indexOf(actions), '仍贴在工具条之前');
});

test('㉓ v87 synthetic thinking fires only for phase=running, never for draft (v381: draft empty window = never had input, not a bootstrap transient) nor sessions with rows but no header in the tail window (v116)', () => {
  /* 宿主源码证实：wire 快照 rows.window 恒为全序尾 60 行，末轮行数超窗口的闲置
   * 会话整窗没有 turnHeader；旧条件「行非空」让这类会话永久合成"思考中"
   * （用户停了任务还亮着、切走切回每次重绑重新计时）。v116 收紧为
   * 显式 phase=running（verifier/长轮 header 滑出，轮真的活着）；
   * control 缺失或 phase 未知的旧形状一律不合成。子场景按判别因子正交展开，防
   * 「删掉某析取项」的等价变异存活。
   * v381 再撤 v116 的「draft 且窗口为空」析取项：宿主 product-projection.ts onTurnStarted
   * 证实 userInput/turnHeader 行与 phase:"running" 同批次原子生效，draft 空窗 ⇔ 会话从未有过
   * 任何输入——辅助对话新建后宿主已建好 store（draft+空窗），pane 一开就绑上，v87/v116
   * 的合成立即让什么都没干的辅助对话永久假「思考中」并按绑定时长走字（用户实报）。 */
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.runTimers(600);
  const idleRows = [text('abcdef'),
    { rowId: 3, turnId: 't1', productTurnId: 'pt1', kind: 'toolCall', toolName: 'Bash', inputText: '', status: 'success' }];
  const withControl = (seq, rows, phase) =>
    Object.assign(snap(seq, rows), phase === undefined ? {} : { control: { phase } });
  const store = makeStore(withControl(1, idleRows, 'completedInterrupted'));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  assert.equal(instanceOf(h).liveEl(), null, '① 闲置：行非空 + 无 header + phase 终态 → 不合成');
  // 行非空 + draft → 不合成：合成只认 running，行非空本身不是活性证据
  store.set(withControl(2, idleRows, 'draft'));
  h.runTimers(100);
  assert.equal(instanceOf(h).liveEl(), null, '② 行非空 + draft → 不合成（杀「running||非终态」等价变异）');
  // control 整体缺失（旧宿主形状）：不合成
  store.set(withControl(3, idleRows, undefined));
  h.runTimers(100);
  assert.equal(instanceOf(h).liveEl(), null, '③ control 缺失 → 不合成（字段缺失是常态不是错误）');
  // goal verifier 启动：只加 timelineMarker 不加 turnHeader（product-projection.ts:5136），phase=running
  store.set(withControl(4, idleRows.concat([{ rowId: 4, kind: 'timelineMarker', lane: 'turnTailBoundary' }]), 'running'));
  h.runTimers(100);
  assert.match(instanceOf(h).liveEl().textContent, /^思考\d/, '④ phase=running（无 header）仍合成思考中');
  // v381：draft 空窗 = 从未有过输入（辅助对话开面板即绑上的常态）→ 不合成，防永久假思考中
  store.set(withControl(5, [], 'draft'));
  h.runTimers(100);
  assert.equal(instanceOf(h).liveEl(), null, '⑤ draft 空窗（从未有过输入）→ 不合成（用户实报：辅助对话永久思考中）');
  // 空窗但 phase 已终态（rewind 清空等）：三种终态都不合成
  store.set(withControl(6, [], 'completedSuccess'));
  h.runTimers(100);
  assert.equal(instanceOf(h).liveEl(), null, '⑥a 空窗 + completedSuccess → 不合成');
  store.set(withControl(7, [], 'completedInterrupted'));
  h.runTimers(100);
  assert.equal(instanceOf(h).liveEl(), null, '⑥b 空窗 + completedInterrupted → 不合成');
  store.set(withControl(8, [], 'error'));
  h.runTimers(100);
  assert.equal(instanceOf(h).liveEl(), null, '⑥c 空窗 + error → 不合成');
});

test('㉓b thinking elapsed anchors to turnHeader.startedAt (host writes it at header creation), not first observation (v116)', () => {
  const h = harness();
  const store = driveStreaming(h);   // t=1000，'1.5t/s'
  store.set(snap(3, [header('running', { startedAt: Date.now() - 4200 }), text('abcdef')]));
  h.clock.now = 3100;   // 字符流停滞 >2s：characterRate 失效进入思考态
  h.runTimers(100);     // 仅心跳驱动（无新快照），同 ⑪
  // observedMs（首观测 t=0 起算）会显示 3 秒；锚定 startedAt（4.2s 前创建）应显示 4 秒——
  // 切走再切回重绑后计时不再从 0 重计。墙钟余量 ~800ms（构造到断言需超时 4.2s→5s 才假红）
  assert.equal(instanceOf(h).liveEl().textContent, '思考04s');
});

/* ---------- GitCode #1：长轮 turnHeader 滑出快照尾窗后，切走再切回「工作中 X 秒」从 0 重计 ----------
 * 宿主 product-projection.ts onTurnStarted：turnHeader.startedAt 与 control.activeWorks[].startedAt 同批写入、同为
 * this.ms(event)，轮结束才清空 activeWorks。wire/hydrate 快照 rows.window 只留全序尾 60 行
 * （PROTOCOL_V4_LIMITS.snapshotTailWindowRows），渲染端 reducer 之后的增量不截——在场的长轮 header 一直在窗内；
 * 切走再切回（宿主重建 store、hydrate 尾窗）就整窗没有 turnHeader，tracker.get() 恒 null，只能走 v87 合成分支。 */
function longTurnRotatorFixture(rotCfg) {
  const h = harness(true, { 'zusage3.rotator2': rotCfg });
  h.setPanes(['a']);
  h.inject(); h.boot();
  /* 本夹具的选择器不认 [attr="value"]：轮播只经 document 的两个入口找 loading 行，把当前行接到这两个入口上 */
  const doc = h.sandbox.document;
  const origQSA = doc.querySelectorAll, protoQS = Element.prototype.querySelector;
  let loadingRow = null;
  const isRowSel = s => String(s).includes('chat-loading');
  doc.querySelectorAll = s => isRowSel(s) ? (loadingRow ? [loadingRow] : []) : origQSA(s);
  doc.querySelector = s => isRowSel(s) ? (loadingRow || null) : protoQS.call(doc, s);
  return {
    h,
    mountRow() {
      const row = new Element('div'); row.setAttribute('data-testid', 'chat-loading');
      const grid = new Element('span'); grid.classList.add('grid');
      const label = new Element('span'); label.classList.add('zcode-loading-label'); label.textContent = '工作中';
      const clock = new Element('span'); clock.classList.add('font-mono'); clock.classList.add('tabular-nums');
      row.appendChild(grid); row.appendChild(label); row.appendChild(clock);
      /* 夹具 Element 没有 nextElementSibling／insertAdjacentElement：附加时长 span 靠这两样判位与挂载 */
      Object.defineProperty(label, 'nextElementSibling', {
        get() { const p = this.parentElement; return p ? (p.children[p.children.indexOf(this) + 1] || null) : null; },
      });
      label.insertAdjacentElement = (_where, el) => row.insertBefore(el, label.nextSibling);
      h.pane().appendChild(row);
      loadingRow = row;
    },
    dropRow() { if (loadingRow) loadingRow.remove(); loadingRow = null; },
    tick() { h.advanceDate(70); h.runTimers(65); },   // 过 65ms 帧节流，跑一拍轮播定时器（65ms interval）
    durText() { return loadingRow ? loadingRow.getAttribute('data-tip') : null; },   // 附加时长全文：span 与 data-tip 同源同文案
  };
}

test('㉓c GitCode #1: a long turn whose turnHeader slid out of the tail window keeps "工作中 X 秒" continuous across switching away and back', () => {
  const rotCfg = JSON.stringify({ enabled: true, labelSource: 'phrases', appendWorkDuration: true, appendLiveSpeed: false,
    typeSpeedMs: 0, intervalMs: 60000, whaleTail: false });
  const run = (makeB, bRunning = false) => {
    const f = longTurnRotatorFixture(rotCfg);
    const h = f.h;
    const startedAt = vm.runInContext('Date.now()', h.sandbox) - 300000;   // 本轮 5 分钟前开始
    const running = () => ({ phase: 'running', activeWorks: [{ kind: 'primaryTurn', startedAt }] });
    const key = '__base__ /fixture/ws';
    // ① 在场：整窗还在（增量不截），turnHeader 在窗内
    const a1 = makeStore(Object.assign(snap(1, [header('running', { startedAt }), text('x')]), { control: running() }));
    h.diagSessions.push({ key, topic: 'conversation/sid_a', store: a1 });
    h.runTimers(600); h.runHeartbeat();
    f.mountRow();
    f.tick();
    assert.match(f.durText(), /^工作中 5 分(?: \d+ 秒)?$/, '在场：时长锚 turnHeader.startedAt');
    // ② 切到会话 B（没有 loading 行）：轮播进入非运行态
    h.diagSessions.push({ key, topic: 'conversation/sid_b', store: makeB(startedAt) });
    f.dropRow();
    h.pane().dataset.sessionId = 'sid_b';
    h.runTimers(600); h.runHeartbeat();
    f.tick();
    // ③ 停留几秒后切回：宿主重建 store，hydrate 只给全序尾 60 行——长轮的 turnHeader 不在窗内
    h.advanceDate(7000);
    const tail = Array.from({ length: 60 }, (_, i) => ({ rowId: i + 1, turnId: 'pt1', productTurnId: 'pt1', kind: 'toolCall',
      toolName: 'Read', inputText: '', status: 'success' }));
    const a2 = makeStore(Object.assign(snap(1, tail), { control: running() }));
    h.diagSessions.length = 0;
    h.diagSessions.push({ key, topic: 'conversation/sid_a', store: a2 });
    h.pane().dataset.sessionId = 'sid_a';
    f.mountRow();              // 宿主先重绘出 A 的 loading 行；实例要到下一拍协调器（600ms）才换会话
    f.tick();
    if (bRunning) {
      // 已知残留（本批不动）：上一会话也在跑时，实例换会话前的这一段仍按上一会话的 stats 走字（至多一个协调器周期）。
      // 让 stats 按 loading 行所属会话匹配会牵动多分栏语义（首个行可能是主窗格内嵌的子代理行），不在本次范围。
      assert.match(f.durText(), /^工作中 /, 'B 也在跑：行已回到 A、实例还在 B（残留窗口，见上）');
    } else {
      assert.match(f.durText(), /^工作中 5 分 (7|8|9) 秒$/, '行已回到 A、实例还在 B：按行所属会话取记下的起点，不从 0 重计');
    }
    h.runTimers(600);          // 实例切到 sid_a：这一拍的渲染里摘掉旧句柄；桥要到下一拍心跳才重绑
    assert.ok(f.durText() === null || /^工作中 5 分 (7|8|9) 秒$/.test(f.durText()),
      `实例换会话那一拍的内嵌轮播不得读到上一会话的 stats：${f.durText()}`);
    f.tick();
    assert.match(f.durText(), /^工作中 5 分 (7|8|9) 秒$/, '重绑前：沿用本会话本轮的锚点，也不串 B 的起点');
    h.runHeartbeat();          // 重绑到 hydrate 尾窗（无 turnHeader）
    f.tick();
    const stats = instanceOf(h).rotatorStats().stats;
    assert.equal(stats.complete, false, '长轮仍在跑：合成运行态');
    assert.equal(stats.startedAt, startedAt, '合成分支从 control.activeWorks 带出本轮起点（header 出窗也有权威锚点）');
    assert.match(f.durText(), /^工作中 5 分 (7|8|9) 秒$/, '重绑后：时长与切走前连续（5 分 ＋ 在 B 停留的 7 秒）');
    assert.match(instanceOf(h).liveEl().textContent, /^思考5:(0[7-9]|10)$/, '速度格「思考」计时同源：同样连续（过 1 分钟走 m:ss）');
    if (bRunning) return;      // B 也在跑的形态只验到切回续计为止
    const secs = () => {
      const m = /^工作中 (?:(\d+) 分 )?(?:(\d+) 秒)?$/.exec(f.durText() || '');   // 整分时秒段不入列（宿主同款）
      return m ? Number(m[1] || 0) * 60 + Number(m[2] || 0) : NaN;
    };
    const before = secs();
    h.advanceDate(2000);
    f.tick();
    assert.ok(secs() >= before + 2, `继续累计不回退：${before} → ${secs()}`);
    // ⑤ 逐问速率行关掉（没有桥）：不交出记下的起点；重开后重绑，再次记下
    assert.equal(instanceOf(h).rotatorStats().startedAt, startedAt, '速率行开着：实例带着本会话本轮的起点');
    h.window.__zusagePluginUpdate({ rateLine: false });
    h.runHeartbeat();
    assert.equal(instanceOf(h).rotatorStats().startedAt, null, '速率行关着：没有桥，不交出记下的起点');
    h.window.__zusagePluginUpdate({ rateLine: true });
    h.runHeartbeat();
    assert.equal(instanceOf(h).rotatorStats().startedAt, startedAt, '重新打开：重绑后再次记下');
    // ⑥ 本轮结束（长轮 header 出窗：结束时 stats 为 null，不是完成态）→ 记下的起点清掉，下一轮不沿用
    a2.set(Object.assign(snap(2, tail), { control: { phase: 'completedSuccess', activeWorks: [] } }));
    assert.equal(instanceOf(h).rotatorStats().startedAt, null, '本轮结束：起点已清');
    f.dropRow();
    h.diagSessions.push({ key, topic: 'conversation/sid_b', store: makeB(startedAt) });
    h.pane().dataset.sessionId = 'sid_b';
    h.runTimers(600); h.runHeartbeat();
    f.tick();                   // 在 B：轮播非运行态，模块级锚点复位
    h.advanceDate(30000);
    const nextStart = vm.runInContext('Date.now()', h.sandbox) - 10000;   // 不在场的这段时间里 A 起了新一轮，已跑 10 秒
    const a3 = makeStore(Object.assign(snap(1, tail), { control: { phase: 'running', activeWorks: [{ kind: 'primaryTurn', startedAt: nextStart }] } }));
    h.diagSessions.length = 0;
    h.diagSessions.push({ key, topic: 'conversation/sid_a', store: a3 });
    h.pane().dataset.sessionId = 'sid_a';
    f.mountRow();
    f.tick();
    assert.match(f.durText(), /^工作中 [1-3] 秒$/, '新一轮切回瞬间（实例还在 B）：不沿用上一轮的起点（首见起算）');
    h.runTimers(600);
    f.tick();
    assert.match(f.durText(), /^工作中 [1-3] 秒$/, '重绑前：同样不沿用上一轮的起点');
    h.runHeartbeat();
    f.tick();
    assert.match(f.durText(), /^工作中 (9|10|11) 秒$/, '重绑后：取新一轮自己的 control.activeWorks 起点');
  };
  run(() => makeStore(Object.assign(snap(1, []), { control: { phase: 'draft', activeWorks: [] } })));
  run(startedAt => makeStore(Object.assign(snap(1, [header('completedSuccess', { startedAt: startedAt - 3600000 })]),
    { control: { phase: 'completedSuccess', activeWorks: [] } })));
  // B 自己也在跑：实例换会话那一拍，上一会话运行中的 stats 必须已经作废（否则内嵌的那一拍轮播按 B 的起点走字）
  run(startedAt => makeStore(Object.assign(snap(1, [header('running', { startedAt: startedAt - 60000 }), text('x')]),
    { control: { phase: 'running', activeWorks: [{ kind: 'primaryTurn', startedAt: startedAt - 60000 }] } })), true);
});

test('㉓d GitCode #1: synthetic running stats take their start from the primary turn work, else the earliest active work, else carry no start', () => {
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.runTimers(600);
  const withControl = (seq, control) => Object.assign(snap(seq, [text('abcdef')]), { control });   // 窗内无 turnHeader
  const store = makeStore(withControl(1, { phase: 'running', activeWorks: [{ kind: 'goalVerifier', startedAt: 1000 }, { kind: 'primaryTurn', startedAt: 9000 }] }));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  assert.equal(instanceOf(h).rotatorStats().stats.startedAt, 9000, '主轮（primaryTurn）优先：排在前面、更早的 goalVerifier 不抢');
  store.set(withControl(2, { phase: 'running', activeWorks: [{ kind: 'goalVerifier', startedAt: 3000 }, { kind: 'goalContinuation', startedAt: 7000 }] }));
  assert.equal(instanceOf(h).rotatorStats().stats.startedAt, 7000, 'Goal 续跑轮（goalContinuation）同属主轮：同样优先');
  store.set(withControl(3, { phase: 'running', activeWorks: [{ kind: 'goalVerifier', startedAt: 5000 }, { kind: 'turnSteer', startedAt: 4000 }] }));
  assert.equal(instanceOf(h).rotatorStats().stats.startedAt, 4000, '没有主轮条目：取最早的可用起点');
  store.set(withControl(4, { phase: 'running', activeWorks: [{ kind: 'primaryTurn' }, { kind: 'compact', startedAt: 'x' }, null] }));
  assert.equal(instanceOf(h).rotatorStats().stats.startedAt, null, '条目都在但拿不出有限正数：不编造起点（回退首观测起算）');
  store.set(withControl(5, { phase: 'running' }));
  assert.equal(instanceOf(h).rotatorStats().stats.startedAt, null, '旧宿主形状（control 无 activeWorks）：照旧不带起点');
  store.set(withControl(6, { phase: 'completedSuccess', activeWorks: [] }));
  assert.equal(instanceOf(h).liveEl(), null, '轮已结束（phase 终态）：不合成');
});

test('㉓e GitCode #1: a turn that ends while its turnHeader is still in the window (complete stats) clears the remembered start too', () => {
  /* ㉓c ⑥ 只走了「长轮 header 出窗、结束时 stats 为 null」这一条；短轮结束走的是 stats.complete 这一条，同样要清。 */
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.runTimers(600);
  const startedAt = vm.runInContext('Date.now()', h.sandbox) - 60000;   // 本轮 1 分钟前开始
  const rows = (state, extra) => [header(state, Object.assign({ startedAt }, extra)), text('x')];
  const store = makeStore(Object.assign(snap(1, rows('running', {})),
    { control: { phase: 'running', activeWorks: [{ kind: 'primaryTurn', startedAt }] } }));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  assert.equal(instanceOf(h).rotatorStats().stats.startedAt, startedAt, '前提：header 在窗内的运行轮，stats 自带本轮起点');
  assert.equal(instanceOf(h).rotatorStats().startedAt, startedAt, '前提：实例据此记下本轮起点');
  store.set(snap(2, rows('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 })));
  assert.equal(instanceOf(h).rotatorStats().stats.complete, true, '前提：header 仍在窗内，结束时 stats 是完成态而不是 null');
  assert.equal(instanceOf(h).rotatorStats().startedAt, null, '完成态结束：起点已清，下一轮不沿用');
});

test('㉓f GitCode #1: an inactive instance (older generation, not disposed yet) lends the rotator neither running stats nor a remembered start', () => {
  const h = harness();
  h.setPanes(['a']);
  h.inject(); h.boot();
  h.runTimers(600);
  const startedAt = vm.runInContext('Date.now()', h.sandbox) - 60000;
  const store = makeStore(Object.assign(snap(1, [header('running', { startedAt }), text('x')]),
    { control: { phase: 'running', activeWorks: [{ kind: 'primaryTurn', startedAt }] } }));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
  h.runTimers(100);
  assert.equal(instanceOf(h).rotatorStats().startedAt, startedAt, '前提：活跃实例带着运行中的 stats 与本轮起点');
  h.window.__zusageGen += 1;   // 重注入后旧代实例在销毁前仍可能被轮播问到
  assert.equal(instanceOf(h).rotatorStats(), null, '失活实例：不外借陈旧 stats 与起点');
});

/* ---------- v174：辅助对话实例——桥 scope 精确绑定 / 确定性行归属 / 富文本门控 ---------- */
function sidePaneFixture(h, { tabId, sid, ws = '/p' }) {
  const rootEl = h.body.appendChild(new Element('div'));
  rootEl.setAttribute('data-testid', 'v4-session-pane-' + tabId);
  rootEl.setAttribute('data-zusage-scope-version', '1');
  rootEl.setAttribute('data-zusage-pane-id', tabId);
  rootEl.setAttribute('data-zusage-workspace-path', ws);
  rootEl.setAttribute('data-zusage-workspace-identity', '');
  rootEl.setAttribute('data-zusage-remote-session-id', '');
  rootEl.setAttribute('data-session-id', sid);
  const ta = rootEl.appendChild(new Element('textarea'));
  ta.setAttribute('data-testid', 'v4-composer-input');
  h.panesPush(ta);
  return { rootEl, ta };
}

test('v174 side chat binds the registry entry whose key matches its verified scope, not the first same-sid entry', () => {
  const h = harness(true);
  h.setPanes(['main']); h.inject(); h.boot(); h.runTimers(600);
  const TAB = 'selection-side-chat:%2Fp:p:c';
  const { rootEl } = sidePaneFixture(h, { tabId: TAB, sid: 'sess_side' });
  const storeB = makeStore(snap(1, [header('running'), text('xyz')], 'sess_side'));
  const storeDecoy = makeStore(snap(9, [header('running'), text('decoy')], 'sess_side'));
  // decoy 在前：同 sid 的另一 workspace 条目不能被“首个命中”选中
  h.diagSessions.push({ key: '__base__ /other', topic: 'conversation/sess_side', store: storeDecoy });
  h.diagSessions.push({ key: '__base__ /p', topic: 'conversation/sess_side', store: storeB });
  h.runTimers(600);   // coordinator：spawn + attach
  h.runTimers(100);   // bridgeTick：scope 匹配绑定
  const inst = h.window.bridgeTest.instances().find(i => i.pid === TAB);
  assert.ok(inst, 'side chat instance spawned');
  assert.ok(inst.bridgeInfo().bound, 'bound via the scope-matched entry');
  h.clock.now = 1600;
  storeB.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')], 'sess_side'));
  const section = rootEl.appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500);
  const lines = rootEl.collect('[data-zusage-deterministic]', []).filter(el => el.tagName === 'BLOCKQUOTE');
  assert.equal(lines.length, 1, 'placeholder line inserted inside the side chat root');
  assert.equal(lines[0].querySelector('p').textContent, '⚡ 250.0 token/s(本轮) · 输出 1,000 token · 耗时 5.0s');
  // v175：本地侧聊与主分栏同规则——活跃轮请求 DB 富文本（身份/代际防护照旧）。
  const reqs = (h.window.__zusagePluginRequests || []).filter(r => r && r.action === 'turn-text' && r.sid === 'sess_side');
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].turnId, undefined);
  assert.equal(reqs[0].cn, 1);
  assert.equal(reqs[0].forceKmb, false);
});

test('v174 side chat without a scope-matching registry entry stays unbound (DB fallback)', () => {
  const h = harness(true);
  h.setPanes(['main']); h.inject(); h.boot(); h.runTimers(600);
  const TAB = 'selection-side-chat:%2Fq:q:c';
  const { rootEl } = sidePaneFixture(h, { tabId: TAB, sid: 'sess_iso', ws: '/q' });
  // registry 只有别的 workspace 的同 sid 条目：不匹配 → 不绑定
  h.diagSessions.push({ key: '__base__ /other', topic: 'conversation/sess_iso', store: makeStore(snap(1, [header('running')], 'sess_iso')) });
  h.runTimers(600); h.runTimers(100);
  const inst = h.window.bridgeTest.instances().find(i => i.pid === TAB);
  assert.ok(inst, 'side chat instance spawned');
  assert.equal(inst.bridgeInfo().bound, false, 'no cross-workspace binding');
  h.clock.now = 1600;
  const section = rootEl.appendChild(new Element('section'));
  section.dataset.turnId = 'pt_iso';
  h.runTimers(500);
  assert.equal(h.deterministic().length, 0, 'no tracker stats → no deterministic line (DB path only)');
});

test('side chat rejects remote, missing and ambiguous scope', () => {
  for (const mode of ['identity', 'remote', 'missing', 'duplicate']) {
    const h = harness(true);
    h.setPanes(['main']); h.inject(); h.boot(); h.runTimers(600);
    const TAB = 'selection-side-chat:test:' + mode;
    const { rootEl } = sidePaneFixture(h, { tabId: TAB, sid: 'sess_side' });
    if (mode === 'identity') rootEl.setAttribute('data-zusage-workspace-identity', 'remote:ssh:host');
    if (mode === 'remote') {
      rootEl.setAttribute('data-zusage-workspace-identity', 'remote:ssh:host');
      rootEl.setAttribute('data-zusage-remote-session-id', 'remote-id');
    }
    if (mode === 'missing') delete rootEl.dataset.zusageWorkspaceIdentity;
    const store = makeStore(snap(1, [header('running')], 'sess_side'));
    h.diagSessions.push({ key: '__base__ /p', topic: 'conversation/sess_side', store });
    if (mode === 'duplicate') h.diagSessions.push({ key: '__base__ /p', topic: 'conversation/sess_side', store });
    h.runTimers(600); h.runTimers(100);
    const inst = h.window.bridgeTest.instances().find(i => i.pid === TAB);
    assert.ok(inst, mode);
    assert.equal(inst.bridgeInfo().bound, false, mode);
    assert.equal(store.subscribers(), 0, mode);
  }
});

test('side chat same sid scope change invalidates old callback and rebinds only the new local workspace', () => {
  const h = harness(true);
  h.setPanes(['main']); h.inject(); h.boot(); h.runTimers(600);
  const TAB = 'selection-side-chat:scope-change';
  const { rootEl } = sidePaneFixture(h, { tabId: TAB, sid: 'sess_side' });
  const oldStore = makeStore(snap(1, [header('running')], 'sess_side'));
  const newStore = makeStore(snap(1, [header('running')], 'sess_side'));
  let late;
  const subscribe = oldStore.subscribe;
  oldStore.subscribe = function (fn) { late = fn; return subscribe.call(this, fn); };
  h.diagSessions.push({ key: '__base__ /p', topic: 'conversation/sess_side', store: oldStore });
  h.diagSessions.push({ key: '__base__ /new', topic: 'conversation/sess_side', store: newStore });
  h.runTimers(600); h.runTimers(100);
  const inst = h.window.bridgeTest.instances().find(i => i.pid === TAB);
  assert.equal(oldStore.subscribers(), 1);
  rootEl.setAttribute('data-zusage-workspace-path', '/new');
  oldStore.state = snap(2, [header('running'), text('late')], 'sess_side');
  late(); // scope changed before next heartbeat
  assert.equal(oldStore.subscribers(), 0, 'late notification detaches before heartbeat');
  h.runTimers(100);
  assert.equal(oldStore.subscribers(), 0);
  assert.equal(newStore.subscribers(), 1);
  assert.equal(inst.bridgeInfo().bound, true);
  late(); // already detached notification must not disturb the new binding
  assert.equal(newStore.subscribers(), 1);
  rootEl.setAttribute('data-zusage-workspace-identity', 'remote:ssh:host');
  h.runTimers(100);
  assert.equal(newStore.subscribers(), 0);
  assert.equal(inst.bridgeInfo().bound, false);
});

test('side chat scope change blocks stale tracker during scan before heartbeat', () => {
  const h = harness(true);
  h.setPanes(['main']); h.inject(); h.boot(); h.runTimers(600);
  const TAB = 'selection-side-chat:scan-race';
  const { rootEl } = sidePaneFixture(h, { tabId: TAB, sid: 'sess_side' });
  const store = makeStore(snap(1, [header('running'), text('a')], 'sess_side'));
  h.diagSessions.push({ key: '__base__ /p', topic: 'conversation/sess_side', store });
  h.runTimers(600); h.runTimers(100);
  const inst = h.window.bridgeTest.instances().find(i => i.pid === TAB);
  store.set(snap(2, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abc')], 'sess_side'));
  assert.ok(inst.statsFor('pt1'));
  rootEl.setAttribute('data-zusage-workspace-path', '/new');
  const section = rootEl.appendChild(new Element('section'));
  section.dataset.turnId = 'pt1';
  h.runTimers(500); // scan only, no bridge heartbeat or store callback
  assert.equal(rootEl.collect('[data-zusage-deterministic]', []).length, 0);
  assert.equal(inst.statsFor('pt1'), null);
  assert.equal(store.subscribers(), 0);
});

test('side chat scope change during synchronous subscription does not leak a binding', () => {
  const h = harness(true);
  h.setPanes(['main']); h.inject(); h.boot(); h.runTimers(600);
  const TAB = 'selection-side-chat:subscribe-race';
  const { rootEl } = sidePaneFixture(h, { tabId: TAB, sid: 'sess_side' });
  const store = makeStore(snap(1, [header('running')], 'sess_side'));
  const subscribe = store.subscribe;
  store.subscribe = function (fn) {
    const off = subscribe.call(this, fn);
    rootEl.setAttribute('data-zusage-workspace-identity', 'remote:ssh:host');
    return off;
  };
  h.diagSessions.push({ key: '__base__ /p', topic: 'conversation/sess_side', store });
  h.runTimers(600); h.runTimers(100);
  const inst = h.window.bridgeTest.instances().find(i => i.pid === TAB);
  assert.equal(store.subscribers(), 0);
  assert.equal(inst.bridgeInfo().bound, false);
});

test('v174 deterministic lines scope by owner: same turn id in main and side chat does not cross', () => {
  const h = harness(true);
  h.setPanes(['main']);
  const mainPane = h.body.children[0].children[0];   // setPanes：card > pane wrapper(dataset.sessionId) > textarea
  h.inject(); h.boot(); h.runTimers(600);
  const TAB = 'selection-side-chat:%2Fp:p:c2';
  const { rootEl } = sidePaneFixture(h, { tabId: TAB, sid: 'sess_side' });
  const storeMain = makeStore(snap(1, [header('running'), text('a')], 'sid_main'));
  const storeSide = makeStore(snap(1, [header('running'), text('b')], 'sess_side'));
  h.diagSessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_main', store: storeMain });
  h.diagSessions.push({ key: '__base__ /p', topic: 'conversation/sess_side', store: storeSide });
  h.runTimers(600); h.runTimers(100);
  h.clock.now = 1600;
  storeMain.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')], 'sid_main'));
  storeSide.set(snap(3, [header('completedSuccess', { outputTokens: 5000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')], 'sess_side'));
  const mainSection = mainPane.appendChild(new Element('section'));
  mainSection.dataset.turnId = 'pt1';   // 两个会话同名 turn id
  const sideSection = rootEl.appendChild(new Element('section'));
  sideSection.dataset.turnId = 'pt1';
  h.runTimers(500);
  const mainLine = mainPane.collect('[data-zusage-deterministic]', []).filter(el => el.tagName === 'BLOCKQUOTE');
  const sideLine = rootEl.collect('[data-zusage-deterministic]', []).filter(el => el.tagName === 'BLOCKQUOTE');
  assert.equal(mainLine.length, 1, 'main view has its line');
  assert.equal(sideLine.length, 1, 'side chat view has its own line (owner+tid dedupe)');
  assert.ok(mainLine[0].querySelector('p').textContent.includes('输出 1,000 token'), mainLine[0].querySelector('p').textContent);
  assert.ok(sideLine[0].querySelector('p').textContent.includes('输出 5,000 token'), sideLine[0].querySelector('p').textContent);
});

/* ---------- 速度格展示协调器的防抖边界（speed-chip-stable-slot.md（git 历史）；目标 §7.3） ----------
 * 以下用例走生产阈值（harness 第三参 keepDisp=true：防抖 180 / 最短显示 400 / 数值 600 / 颜色 400 /
 * 计时 1000），完整跑 turn-stats.js + overlay.js。协调器按 Date.now() 裁决，用 advanceDate 推进；
 * 统计内核的样本陈旧窗口按 performance 时钟（h.clock.now），两者独立。 */
function liveText(h) { const el = instanceOf(h).liveEl(); return el ? el.textContent : ''; }
/* 真实阈值下首个视图（思考态）立即上屏，之后的估算态要等思考态最短显示 400ms + 防抖 180ms：
 * driveStreaming 已把流式快照推到位，这里只推进时钟并跑一拍心跳。 */
function showEstimate(h) { h.advanceDate(600); h.runTimers(100); assert.equal(liveText(h), '1.5t/s', '估算态在屏'); }
/* 数据库快照里的会话行：字段齐全才会渲染速度格（缺字段的行按无数据处理） */
const dbRow = (extra) => Object.assign({ sid: 'sid_a', workspace_identity: '', ctx: 63400, context_window: 200000, last_at: 1, ctx_exc: 0,
  last_turn: { total: 5200, requests: 2 }, last: { provider_id: 'account:x', model: 'M', tps: 87.3 } }, extra);

test('§7.3 桥断开（会话存储关闭）：速度格在当拍离开生成中估算值，不残留', () => {
  const h = harness(true, {}, true);
  const store = driveStreaming(h);
  showEstimate(h);
  store.state = null;              // store 关闭：getState() 读到 null
  h.advanceDate(2500);             // 快照记录超过新鲜窗（2s）→ 心跳回源探活
  h.runTimers(100);
  assert.ok(!/≈/.test(liveText(h)) && !/生成/.test(liveText(h)), '估算值不得残留：' + JSON.stringify(liveText(h)));
  assert.equal(instanceOf(h).liveEl(), null, '无数据库数据：整格不渲染（不伪造数值）');
});

test('§7.3 桥静默（存储不再推送）：估算值随内核既有 2s 陈旧规则失效，最迟 180ms 防抖后离开估算态', () => {
  const h = harness(true, {}, true);
  driveStreaming(h);
  showEstimate(h);
  h.clock.now += 3100;             // 存储静默 3.1s：两个时钟一起走。距上个样本 >2s → characterRate 过期
  h.advanceDate(3100);             // （内核既有窗口；协调器不加第二个 2 秒判定）
  h.advanceDate(100); h.runTimers(100);
  assert.equal(liveText(h), '1.5t/s', '真实态刚变：防抖窗内仍是旧态');
  /* F-01 规则 25：存储静默满 3s，上一拍已把心跳退避到 1000ms 档——不再有 100ms 拍可触发，
   * 180ms 防抖在下一拍（≤1s）兑现：离开估算态最迟 1s，而非此前的 300ms。 */
  h.advanceDate(100); h.runTimers(100);
  assert.equal(liveText(h), '1.5t/s', '100ms：仍不足防抖');
  h.advanceDate(800);
  h.runHeartbeat();
  const after = liveText(h);
  assert.ok(/^思考/.test(after), '1000ms 拍：已离开估算值、进入思考态：' + after);
});

test('§7.3 工具报错（或结束）：工具一出错就不算运行中，速度格只受 180ms 防抖约束，不被计时节流/最短显示/颜色稳定挽留', () => {
  for (const status of ['failed', 'error', 'completed']) {
    const h = harness(true, {}, true);
    const store = driveStreaming(h);
    store.set(snap(3, [header('running'), text('abc'), toolRow('running', { startedAt: Date.now() })]));
    for (let i = 0; i < 6; i++) { h.advanceDate(100); h.runTimers(100); }   // 估算态最短显示 400 + 颜色稳定 + 防抖 → 工具态上屏
    assert.ok(/^读取/.test(liveText(h)), status + '：工具态在屏 ' + liveText(h));
    store.set(snap(4, [header('running'), text('abc'), toolRow(status, { startedAt: Date.now() })]));
    h.advanceDate(100); h.runTimers(100);
    const t1 = liveText(h);
    h.advanceDate(100); h.runTimers(100);
    const t2 = liveText(h);
    assert.ok(/^读取/.test(t1) && !/^读取/.test(t2), status + '：200ms 内离开「读取」 ' + JSON.stringify([t1, t2]));
  }
});

test('§7.3 整轮成功：最终速度当拍上屏，不受估算态最短显示约束（硬边界）', () => {
  const h = harness(true, {}, true);
  const store = driveStreaming(h);
  showEstimate(h);
  h.clock.now = 1600;
  store.set(snap(3, [header('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  assert.equal(liveText(h), '250.0t/s', '订阅回调内同步更新：立即最终速度');
});

/* v919 起亲历的失败轮不再回退成速度值而是亮「出错」（02 分片 zuBarSpeedView：state=failed 且 observedLive →
 * kind=error）；出错态不是硬边界（硬边界只有 avg/real 进出），照运行态规则过 180ms 防抖上屏。 */
test('§7.3 整轮失败（turnHeader.state=failed）：亲历的失败轮不当拍换成最终速度——过防抖后亮「出错」', () => {
  const h = harness(true, {}, true);
  const store = driveStreaming(h);
  showEstimate(h);
  h.clock.now = 1600;
  store.set(snap(3, [header('failed', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), text('abcdef')]));
  assert.equal(liveText(h), '1.5t/s', '订阅回调当拍：出错态过防抖，估算态仍在屏');
  h.advanceDate(100); h.runTimers(100);
  assert.equal(liveText(h), '1.5t/s', '100ms：不足防抖');
  h.advanceDate(400); h.runTimers(100);
  assert.equal(liveText(h), '出错', '满防抖：出错上屏 ' + liveText(h));
  h.advanceDate(2000); h.runHeartbeat();
  assert.equal(liveText(h), '出错', '出错保持到下一轮开始，不回退成更早一段的速度');
});

test('§7.3 数据库回退不被当成实时生成数据：面与完成态同款（无状态词）、无流光、全称写明「最近一段」', () => {
  const h = harness(false);                      // 无桥：只有数据库路径
  h.setPanes(['a']); h.inject(); h.boot(); h.runTimers(600); h.runTimers(500);
  h.window.__zusageUpdate({ remote_evidence: false, scope_bindings: {}, recent: [dbRow()] });
  h.runTimers(100);
  const live = instanceOf(h).liveEl();
  assert.equal(live.textContent, '87.3t/s');
  assert.ok(!/zu-shimmer/.test(live.className) && !/zu-est/.test(live.className) && !/≈/.test(live.textContent), 'DB 回退无流光、无估算态标记、无估算前缀');
});

test('v540: calibration gates reject historical, failed, compact, truncated, short, and hidden-reasoning outlier turns', () => {
  const h = harness();
  const store = driveStreaming(h);
  // 1. 先跑一轮合法完成轮：150 字符 / 50 token = 3.0
  h.clock.now = 2000;
  store.set(snap(3, [header('completedSuccess', { outputTokens: 50, modelDurationMs: 1000, activeMs: 1000 }), text('a'.repeat(150))]));
  // 2. 隐藏思考离群轮（100 字符 / 500 token = 0.2 < 0.6）：必须拒收，保留 3.0
  h.clock.now = 2100;
  store.set(snap(4, [
    { rowId: 3, turnId: 't2', productTurnId: 'pt2', kind: 'turnHeader', state: 'running' },
    { rowId: 4, turnId: 't2', productTurnId: 'pt2', kind: 'assistantText', text: 'b'.repeat(50) },
  ]));
  h.clock.now = 3100;
  store.set(snap(5, [
    { rowId: 3, turnId: 't2', productTurnId: 'pt2', kind: 'turnHeader', state: 'completedSuccess', outputTokens: 500, modelDurationMs: 1000, activeMs: 1000 },
    { rowId: 4, turnId: 't2', productTurnId: 'pt2', kind: 'assistantText', text: 'b'.repeat(100) },
  ]));
  // 3. 失败轮（200 字符 / 50 token = 4.0）与极短轮（30 字符 / 10 token = 3.0→4.0）均必须拒收
  h.clock.now = 3200;
  store.set(snap(6, [
    { rowId: 5, turnId: 't3', productTurnId: 'pt3', kind: 'turnHeader', state: 'running' },
    { rowId: 6, turnId: 't3', productTurnId: 'pt3', kind: 'assistantText', text: 'c'.repeat(10) },
  ]));
  h.clock.now = 4200;
  store.set(snap(7, [
    { rowId: 5, turnId: 't3', productTurnId: 'pt3', kind: 'turnHeader', state: 'failed', outputTokens: 50, modelDurationMs: 1000, activeMs: 1000 },
    { rowId: 6, turnId: 't3', productTurnId: 'pt3', kind: 'assistantText', text: 'c'.repeat(200) },
  ]));
  // 4. 发生非 header 行未回填驱逐（windowTruncated=true）的轮次必须拒收
  h.clock.now = 4300;
  store.set(snap(8, [
    { rowId: 7, turnId: 't4', productTurnId: 'pt4', kind: 'turnHeader', state: 'running' },
    { rowId: 8, turnId: 't4', productTurnId: 'pt4', kind: 'assistantText', text: 'd'.repeat(100) },
    { rowId: 9, turnId: 't4', productTurnId: 'pt4', kind: 'assistantText', text: 'e'.repeat(100) },
  ]));
  h.clock.now = 5300;
  store.set(snap(9, [
    { rowId: 7, turnId: 't4', productTurnId: 'pt4', kind: 'turnHeader', state: 'completedSuccess', outputTokens: 50, modelDurationMs: 1000, activeMs: 1000 },
    { rowId: 9, turnId: 't4', productTurnId: 'pt4', kind: 'assistantText', text: 'e'.repeat(200) },
  ]));
  // 5. 新一轮验证：此前 3.0 校准完全未被毒化，9 chars/s ÷ 3.0 = 3.0 t/s
  h.clock.now = 5400;
  store.set(snap(10, [
    { rowId: 10, turnId: 't5', productTurnId: 'pt5', kind: 'turnHeader', state: 'running' },
    { rowId: 11, turnId: 't5', productTurnId: 'pt5', kind: 'assistantText', text: 'x' },
  ]));
  h.clock.now = 6400;
  store.set(snap(11, [
    { rowId: 10, turnId: 't5', productTurnId: 'pt5', kind: 'turnHeader', state: 'running' },
    { rowId: 11, turnId: 't5', productTurnId: 'pt5', kind: 'assistantText', text: 'xxxxxxxxxx' },
  ]));
  assert.equal(instanceOf(h).liveEl().textContent, '3.0t/s', '离群/失败/驱逐轮均不得污染已校准的 3.0');
  assert.ok(/zu-est/.test(instanceOf(h).liveEl().className), '估算态带 .zu-est');
});
/* 工具错误徽标与速度格全称（aria-label / data-zu-full）要在真实元素树上断言，
   见 tests/overlay-pill-theme.test.cjs 的 updateLive 数据链用例（本夹具的条面不是解析后的元素树）。 */
