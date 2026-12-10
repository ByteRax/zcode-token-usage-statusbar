const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');

class Target {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, fn, capture = false) {
    const list = this.listeners.get(type) || [];
    if (!list.some(item => item.fn === fn && item.capture === capture)) list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type, fn, capture = false) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item.fn !== fn || item.capture !== capture));
  }
  dispatch(type) {
    for (const { fn } of [...(this.listeners.get(type) || [])]) fn.call(this, { target: this });
  }
  count(type) { return (this.listeners.get(type) || []).length; }
}

class Element extends Target {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {};
    this.style = { cursor: '', display: 'none' }; this.className = ''; this.textContent = '';
    this.innerHTML = ''; this.offsetWidth = 420; this.offsetHeight = 240;
    // v280：模块级 Portal/浮层创建路径会用到 setAttribute / classList（补夹具纪律）
    this.setAttribute = (k, v) => { this.dataset[k] = v; };
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  appendChild(el) { this.children.push(el); el.parentElement = this; return el; }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(el => el !== this);
    this.parentElement = null;
  }
  contains(el) { return this === el || this.children.some(child => child.contains(el)); }
  querySelector(selector) { return selector === 'p' ? this.children.find(el => el.tagName === 'P') || null : null; }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (selector.includes('pre') && ['PRE', 'CODE'].includes(node.tagName)) return node;
      if (selector === 'blockquote' && node.tagName === 'BLOCKQUOTE') return node;
      if (selector === '[class~="group/assistant-row"]' && node.className.split(/\s+/).includes('group/assistant-row')) return node;
      if (selector.includes('[data-v4-user-input-bubble]') && 'v4UserInputBubble' in node.dataset) return node;
      if (selector.includes('[data-markdown-preview]') && 'markdownPreview' in node.dataset) return node;
      if (selector.includes('.zusage-root') && node.className.includes('zusage-root')) return node;
    }
    return null;
  }
  getBoundingClientRect() { return { left: 20, top: 400, bottom: 430, width: 500, height: 30 }; }
}

function harness(lang = 'zh', rateLine = true) {
  const window = new Target();
  Object.assign(window, { innerWidth: 1000, innerHeight: 800, __zusagePluginState: { rateLine } });
  const body = new Element('body'), quote = body.appendChild(new Element('blockquote'));
  const line = quote.appendChild(new Element('p'));
  line.textContent = '⚡ 153.8 tok/s(本轮) · 首字 3.0s · 输出 2,000 tok';
  line.style.cursor = 'text';
  const notices = [];
  const document = {
    body, createElement: tag => new Element(tag),
    addEventListener() {}, removeEventListener() {},   // v176 模块级委托悬停（真实 DOM 有，桩 no-op）
    querySelectorAll(selector) {
      if (selector === 'blockquote strong') return notices;
      if (selector === 'blockquote p, blockquote, p') return [line, quote];
      if (selector.startsWith('.zusage-root')) return body.children.filter(el => /zusage-/.test(el.className));
      return [];
    },
  };
  const intervals = new Map(); let next = 0;
  const sandbox = vm.createContext({ window, document, console,
    localStorage: { getItem: key => key === 'zusage3.lang' ? lang : null, setItem() {} },
    setInterval: (fn, ms) => { const id = ++next; intervals.set(id, { fn, ms });
      if (ms === 65) console.error('NEW65 gen' + window.__zusageGen, String(new Error().stack).split('\n').slice(2, 4).join(' | ').slice(0, 220));
      return id; },
    clearInterval: id => intervals.delete(id), setTimeout: () => ++next, clearTimeout() {},
  });
  // Execute the actual entire IIFE. Only expose its real shared-state/render path;
  // delayed composer discovery is outside the document-level rate tooltip tests.
  const executable = source.replace(/\}\)\(\);\s*$/, 'window.rateTest = { language: function(lang) { state.lang = lang; renderAll(true); }, scan: function () { scanRateLines(); } };})();');
  function inject() { window.__zusageOverlay = false; vm.runInContext(executable, sandbox); }
  inject();
  function addNotice(text = '🔴 zcode-token-usage-statusbar 插件提醒：请退出并重新打开 ZCode。') {
    // Renderer v3t/Xit/_ot: group/assistant-row > selectable div > blockquote > p > strong.
    const row = body.appendChild(new Element('div')); row.className = 'group/assistant-row';
    const content = row.appendChild(new Element('div')); content.dataset.conversationSelectable = 'true';
    const quote = content.appendChild(new Element('blockquote')); quote.dataset.markdownBlockquote = '';
    const paragraph = quote.appendChild(new Element('p'));
    const strong = paragraph.appendChild(new Element('strong')); strong.className = 'font-medium';
    strong.textContent = paragraph.textContent = quote.textContent = text;
    notices.push(strong);
    return { row, content, quote, paragraph, strong };
  }
  return { window, body, line, quote, intervals, inject, addNotice,
    tip: () => body.children.find(el => el.className.includes('zusage-rate-tip')),
    noticeStyle: () => body.children.find(el => el.tagName === 'STYLE' && el.textContent.includes('data-zusage-notice')),
    /* F-01 规则 23：answer_rate_line 关闭时不再有 500ms 周期扫描（开关开启且找不到消息流容器时才保留）。
     * scan() 改为同步跑一次扫描入口（等价开关切换、主进程状态推送与回退态周期拍走的那一拍）。 */
    scan: () => window.rateTest.scan(),
  };
}

test('plugin notices are red and bold independently of answer rate toggle', () => {
  const h = harness('zh', false), n = h.addNotice();
  /* F-01 规则 23：关闭态不保留周期扫描（本夹具无消息流容器，也不建观察器）——提醒着色只由同步扫描入口承担 */
  assert.equal([...h.intervals.values()].filter(timer => timer.ms === 500).length, 0, 'no periodic 500ms scan while the switch is off');
  h.scan();
  assert.equal(n.strong.dataset.zusageNotice, String(h.window.__zusageGen));
  assert.match(h.noticeStyle().textContent, /color:#ef4444!important/);
  assert.doesNotMatch(h.noticeStyle().textContent, /var\(--color/);
  assert.match(h.noticeStyle().textContent, /font-weight:700!important/);
  assert.match(h.noticeStyle().textContent, /\] \*/);
  assert.equal(h.line.count('mouseenter'), 0);
});

test('notice styling does not color ordinary quotes, user messages, code or mixed paragraphs', () => {
  const h = harness(), ordinary = h.addNotice('ordinary quote'), user = h.addNotice();
  user.row.className = ''; user.row.dataset.v4UserInputBubble = 'true';
  const preview = h.addNotice(); preview.row.dataset.markdownPreview = 'true';
  const unrelated = h.addNotice(); unrelated.row.className = '';
  const code = h.addNotice(); code.quote.tagName = 'PRE';
  const mixed = h.addNotice(); mixed.paragraph.textContent += ' ordinary explanation';
  h.scan();
  for (const n of [ordinary, user, preview, unrelated, code, mixed]) assert.equal(n.strong.dataset.zusageNotice, undefined);
});

test('notice styling cleans recycled nodes, detached nodes and previous injection generations', () => {
  const h = harness(), n = h.addNotice();
  h.scan(); const previous = h.noticeStyle();
  h.inject();
  assert.equal(previous.parentElement, null);
  assert.equal(n.strong.dataset.zusageNotice, String(h.window.__zusageGen));
  // 三个桌面循环：rate-line scan + deterministic-line scan（回退态，经可见性门控）+ v750 世界存活心跳 60s 续期拍；rotator 关闭态零挂载（规则 30）。
  assert.equal(h.intervals.size, 3);
  assert.equal([...h.intervals.values()].some(timer => timer.ms === 1000), false);
  n.strong.textContent = 'ordinary reply'; h.scan();
  assert.equal(n.strong.dataset.zusageNotice, undefined);
  const detached = h.addNotice(); h.scan(); detached.quote.remove(); h.scan();
  assert.equal(detached.strong.dataset.zusageNotice, undefined);
});

test('notice styling clears when a tracked paragraph leaves its quote or assistant row', () => {
  const h = harness(), moved = h.addNotice(), recycled = h.addNotice();
  h.scan();
  moved.paragraph.remove(); moved.content.appendChild(moved.paragraph);
  recycled.row.className = ''; recycled.row.dataset.v4UserInputBubble = 'true';
  h.scan();
  assert.equal(moved.strong.dataset.zusageNotice, undefined);
  assert.equal(recycled.strong.dataset.zusageNotice, undefined);
});

test('R9: actual bilingual rate tooltip HTML has eight populated rows and correct thinking basis', () => {
  for (const lang of ['zh', 'en']) {
    const h = harness(lang); h.line.dispatch('mouseenter');
    const html = h.tip().innerHTML;
    assert.equal(h.tip().style.display, 'block');
    assert.doesNotMatch(html, /undefined/);
    assert.equal((html.match(/class="rt-row"/g) || []).length, 8);   // v181：帮助表新增「会话均」行
    const texts = [...html.matchAll(/<span>(.*?)<\/span>/g)].map(match => match[1]);
    assert.equal(texts.length, 8); assert.ok(texts.every(Boolean));
    assert.match(html, lang === 'en' ? /Session avg/ : /会话均/);
    assert.match(html, lang === 'en' ? /thinking tokens already included/ : /思考 token 已含其中/);
    assert.match(html, lang === 'en' ? /thinking.*started_at/ : /思考.*started_at/);
  }
});

test('R10: reinjection rebinds existing nodes and removes old listeners, scan interval and scroll handler', () => {
  const h = harness();
  const oldTips = [], oldScans = [];
  for (let generation = 0; generation < 4; generation++) {
    h.line.dispatch('mouseenter');
    assert.equal(h.tip().style.display, 'block');
    assert.equal(h.line.count('mouseenter'), 1); assert.equal(h.line.count('mouseleave'), 1);
    assert.equal(h.quote.count('mouseenter'), 0);
    assert.equal(h.window.count('scroll'), 1); assert.equal(h.intervals.size, 3);   // v750：+心跳 60s 续期拍
    oldTips.push(h.tip()); oldScans.push(...[...h.intervals.values()].filter(t => t.ms !== 60000).map(t => t.fn));   // v750：排除心跳拍，旧代真实扫描回调仍须逐个过 stale 验证
    h.inject();
    assert.equal(oldTips.at(-1).parentElement, null);
    assert.equal(oldTips.at(-1).style.display, 'none');
    for (const scan of oldScans) scan();
    for (const tip of oldTips) assert.equal(tip.style.display, 'none');
  }
  h.line.dispatch('mouseenter'); assert.equal(h.tip().style.display, 'block');
  h.window.dispatch('scroll'); assert.equal(h.tip().style.display, 'none');
  const cleanup = h.window.__zusageDispose;
  cleanup(); cleanup();
  assert.equal(h.intervals.size, 0); assert.equal(h.window.count('scroll'), 0);
  assert.equal(h.line.count('mouseenter'), 0); assert.equal(h.line.count('mouseleave'), 0);
});

test('R10: language refreshes open tooltip and toggle off cleans bindings; re-enable rescans old lines', () => {
  const h = harness(); h.line.dispatch('mouseenter');
  h.window.rateTest.language('en');
  assert.match(h.tip().innerHTML, /Rate line · what each figure means/);
  assert.doesNotMatch(h.tip().innerHTML, /undefined/);
  h.window.__zusagePluginUpdate({ rateLine: false });
  assert.equal(h.tip().style.display, 'none'); assert.equal(h.line.count('mouseenter'), 0);
  assert.equal(h.line.style.cursor, 'text');
  h.scan(); h.line.dispatch('mouseenter'); assert.equal(h.tip().style.display, 'none');
  h.window.__zusagePluginUpdate({ rateLine: true });
  h.line.dispatch('mouseenter'); assert.equal(h.tip().style.display, 'block');
  assert.match(h.tip().innerHTML, /Rate line/);
});

test('R10: disabled startup and virtual-list recycling do not retain hover listeners', () => {
  const disabled = harness('zh', false);
  disabled.line.dispatch('mouseenter'); assert.equal(disabled.tip().style.display, 'none');
  assert.equal(disabled.line.count('mouseenter'), 0);
  const h = harness(); h.line.dispatch('mouseenter');
  h.line.textContent = 'ordinary reply'; h.scan();
  assert.equal(h.tip().style.display, 'none'); assert.equal(h.line.count('mouseenter'), 0);
  h.line.textContent = '⚡ 200 tok/s(本轮)'; h.scan();
  h.line.dispatch('mouseenter'); assert.equal(h.tip().style.display, 'block');
  h.line.remove(); h.scan();
  assert.equal(h.tip().style.display, 'none'); assert.equal(h.line.count('mouseenter'), 0);
  assert.equal(h.line.style.cursor, 'text');
});

/* issue #607（turn-text-cost-and-format.md（git 历史） 规则 11）：英文模式的统计行标记是「token/s(this turn)」，
   isRateLine 必须与中文标记「token/s(本轮)」、v85 前的旧标记「tok/s(…)」同等识别，悬停说明卡才弹得出来。 */
test('issue #607: the English turn marker is recognized as a rate line; legacy markers still are; look-alikes are not', () => {
  const h = harness('en');
  const shows = text => { h.line.textContent = text; h.scan(); h.line.dispatch('mouseenter');
    const shown = h.tip().style.display === 'block'; h.line.dispatch('mouseleave'); return shown; };
  for (const text of ['⚡ 153.8 token/s(this turn) · TTFT 3.0s', '⚡ 200 tok/s(this turn)', '⚡ 200 tok/s(本轮)', '⚡ 200 token/s(本轮)']) {
    assert.equal(shows(text), true, text);
  }
  for (const text of ['this turn is different', '⚡ 200 token/s', '⚡ 200 token/s(this turn', '⚡ 200 token/s(this turnx)',
    '200 token/s(this turn)', '153.8 tok/s(本轮)']) {   // 后两条：标记齐全但没有 ⚡，不认
    assert.equal(shows(text), false, text);
  }
  h.line.textContent = '⚡ 153.8 token/s(this turn) · TTFT 3.0s'; h.scan(); h.line.dispatch('mouseenter');
  assert.match(h.tip().innerHTML, /Rate line · what each figure means/);   // 英文说明卡
  assert.match(h.tip().innerHTML, /Session total/);                       // 与统计行标签同词
});
