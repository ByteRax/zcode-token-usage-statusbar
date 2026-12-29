'use strict';
/* tests/helpers/assets-view-dom.cjs —— 会话资源中心视图页专用的极小 DOM 桩。
 * 只实现页面脚本声明使用的 DOM 接口（specs/session-assets-ui.md §3「模块入口」末尾的清单）：
 * 页面若用了清单之外的接口，这里会直接 TypeError——那是要先改规格、再补桩的信号，不是放松桩的理由。
 * 语义对齐真实 DOM 的要点：textContent 赋值清空子节点；事件沿 parentNode 链冒泡（页面把监听委托在根上）；
 * hidden / disabled 既是属性也反映到特性；getElementById 按 id 特性在整棵树里找。
 * 选择器只支持页面与测试用到的形态：复合选择器（tag / .class / #id / [attr] / [attr="v"] 的叠加）、后代与子代组合、逗号列表。
 * 与 vm 产物跨 realm 的坑：测试侧 deepEqual 前先 JSON 落回本 realm（harness 的 plain()）。 */

const VOID_TAGS = new Set(['input', 'br', 'img', 'hr', 'meta', 'link', 'source']);
/* 不靠 tabindex 就能聚焦的标签（与浏览器一致；iframe、embed 等页面用不到） */
const FOCUSABLE_TAGS = new Set(['button', 'input', 'select', 'textarea', 'a']);

class SNode {
  constructor(tag, doc) {
    this.tag = String(tag).toLowerCase();
    /* 回链字段（doc／children／parentNode）必须不可枚举（2026-11-28 与 2026-12-29 两次事故定案）：
     * 断言失败时 Node 的 inspect／差分会沿回链把整棵树反复展开，原生堆指数膨胀（~15GB/秒）直至系统内存耗尽；
     * 不可枚举后 inspect 只看得到叶子字段。可写（appendChild／removeChild 会改写），可配置（子类可覆盖）。 */
    Object.defineProperties(this, {
      doc: { value: doc || null, writable: true, enumerable: false, configurable: true },
      children: { value: [], writable: true, enumerable: false, configurable: true },
      parentNode: { value: null, writable: true, enumerable: false, configurable: true },
    });
    this.attrs = {};
    this.listeners = {};
    this._text = '';
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.value = '';
    this.checked = false;
    this.focusCount = 0;
    this.captured = null;
    this.geo = {};
    const self = this;
    this.style = {
      setProperty(name, value) { self.style['$' + name] = String(value); },
      getPropertyValue(name) { return self.style['$' + name] || ''; },
      removeProperty(name) { delete self.style['$' + name]; },
    };
    this.classList = {
      contains(c) { return (' ' + (self.attrs.class || '') + ' ').indexOf(' ' + c + ' ') >= 0; },
      add(...names) { names.forEach((c) => { if (!self.classList.contains(c)) self.attrs.class = ((self.attrs.class || '') + ' ' + c).trim(); }); },
      remove(...names) { names.forEach((c) => { self.attrs.class = (' ' + (self.attrs.class || '') + ' ').replace(' ' + c + ' ', ' ').trim(); }); },
      toggle(c, force) {
        const on = force === undefined ? !self.classList.contains(c) : !!force;
        if (on) self.classList.add(c); else self.classList.remove(c);
        return on;
      },
    };
  }
  get tagName() { return this.tag.toUpperCase(); }
  get nodeName() { return this.tagName; }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = String(v); }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) {
    this._text = v == null ? '' : String(v);
    this.children.splice(0).forEach((c) => { if (this.doc) this.doc.loseFocus(c); c.parentNode = null; });
  }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get parentElement() { return this.parentNode && this.parentNode.tag.charAt(0) !== '#' ? this.parentNode : null; }
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return !!(n && n.__isRoot);
  }
  get hidden() { return Object.prototype.hasOwnProperty.call(this.attrs, 'hidden'); }
  set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
  get disabled() { return Object.prototype.hasOwnProperty.call(this.attrs, 'disabled'); }
  set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
  get type() { return this.attrs.type || ''; }
  set type(v) { this.attrs.type = String(v); }
  get title() { return this.attrs.title || ''; }
  set title(v) { this.attrs.title = String(v); }
  get tabIndex() { return this.attrs.tabindex === undefined ? -1 : Number(this.attrs.tabindex); }
  /* 几何：缺省给桌面侧栏量级；测试经 setGeometry 改写 */
  get clientWidth() { return this.geo.clientWidth === undefined ? 415 : this.geo.clientWidth; }
  get clientHeight() { return this.geo.clientHeight === undefined ? 743 : this.geo.clientHeight; }
  get scrollHeight() { return this.geo.scrollHeight === undefined ? this.clientHeight : this.geo.scrollHeight; }
  get offsetHeight() { return this.geo.offsetHeight === undefined ? 32 : this.geo.offsetHeight; }
  get naturalWidth() { return this.geo.naturalWidth || 0; }
  get naturalHeight() { return this.geo.naturalHeight || 0; }
  setGeometry(geo) { Object.assign(this.geo, geo); }
  getBoundingClientRect() {
    const r = this.geo.rect || {};
    const width = r.width === undefined ? 120 : r.width;
    const height = r.height === undefined ? 32 : r.height;
    return { left: r.left || 0, top: r.top || 0, width, height, right: (r.left || 0) + width, bottom: (r.top || 0) + height };
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === 'value' && this.tag !== 'textarea') this.value = String(value);
  }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  removeAttribute(name) { delete this.attrs[name]; }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
  appendChild(child) {
    if (child.tag === '#fragment') { child.children.slice().forEach((c) => this.appendChild(c)); child.children = []; return child; }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    if (this.tag === 'select' && child.tag === 'option' && this.value === '') this.value = child.value !== undefined ? child.value : child.textContent;
    return child;
  }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    const at = this.children.indexOf(ref);
    if (at < 0) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.splice(at, 0, child);
    return child;
  }
  removeChild(child) {
    const at = this.children.indexOf(child);
    if (at >= 0) this.children.splice(at, 1);
    if (this.doc) this.doc.loseFocus(child);
    child.parentNode = null;
    return child;
  }
  replaceChild(next, prev) {
    /* 等价 replaceChild（语义同 market-view-harness）：prev 不在本节点下时退化为 appendChild */
    const at = this.children.indexOf(prev);
    if (at < 0) return this.appendChild(next);
    if (next.parentNode) next.parentNode.removeChild(next);
    this.children.splice(at, 1, next);
    next.parentNode = this;
    prev.parentNode = null;
    if (this.doc) this.doc.loseFocus(prev);   /* 被换下的节点（或其后代）正聚焦：焦点落回 body 并派发 focusout */
    return prev;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(node) { for (let n = node; n; n = n.parentNode) { if (n === this) return true; } return false; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) {
    const list = this.listeners[type] || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  }
  /* 派发并冒泡：ev.target 缺省是自己；返回事件对象 */
  fire(type, ev) {
    const event = ev || {};
    event.type = type;
    event.target = event.target || this;
    event.preventDefault = event.preventDefault || (() => { event.defaultPrevented = true; });
    event.stopPropagation = event.stopPropagation || (() => { event.stopped = true; });
    event.shiftKey = !!event.shiftKey;
    let node = this;
    while (node) {
      (node.listeners[type] || []).slice().forEach((fn) => { fn(event); });
      if (event.stopped) break;
      node = node.parentNode;
    }
    return event;
  }
  /* 真实 DOM 里 focus() 的前提（2026-12-06 真机取证）：自身或任一祖先 hidden、表单控件 disabled、已不在文档里、或标签本身
   * 不可聚焦（没有 tabindex 的 div / span）时，focus() 什么都不做、activeElement 不变。
   * 此前桩里无条件成功：页面在抽屉还是 hidden 时就 focus()，真机焦点没进去，离线用例却全绿。 */
  focusable() {
    if (this.tag === 'body') return true;   // document.body.focus() 在浏览器里成立：焦点落在 body 上（「焦点丢了」就是这里）
    if (this.disabled || !this.isConnected) return false;
    for (let n = this; n; n = n.parentNode) if (n.hidden) return false;
    return FOCUSABLE_TAGS.has(this.tag) || this.hasAttribute('tabindex');
  }
  /* 焦点转移时对失去焦点的元素派发 focusout（冒泡，relatedTarget 是新位置；落到 body 上时为空）。
   * 2026-12-06 引擎实测：派发的时候 document.activeElement 已经是新位置，所以先改 activeElement 再派发 */
  focus() {
    if (!this.focusable()) return false;
    const doc = this.doc;
    const prev = doc ? doc.activeElement : null;
    this.focusCount += 1;
    if (doc) doc.activeElement = this;
    if (prev && prev !== this) prev.fire('focusout', { relatedTarget: this.tag === 'body' ? null : this });
    return true;
  }
  blur() {
    const doc = this.doc;
    if (!doc || doc.activeElement !== this) return;
    doc.activeElement = doc.body;
    this.fire('focusout', { relatedTarget: null });
  }
  select() { this.selected = true; }
  setPointerCapture(id) { this.captured = id; }
  releasePointerCapture() { this.captured = null; }
  scrollIntoView() { this.scrolledIntoView = (this.scrolledIntoView || 0) + 1; }
  matches(selector) { return compile(selector)(this); }
  closest(selector) { for (let n = this; n && n.tag && n.tag.charAt(0) !== '#'; n = n.parentNode) { if (n.matches(selector)) return n; } return null; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    const out = [];
    const test = compile(selector);
    (function walk(node) { node.children.forEach((c) => { if (c.tag && c.tag.charAt(0) !== '#' && test(c)) out.push(c); walk(c); }); })(this);
    return out;
  }
}

/* 选择器 → 谓词。支持：单个复合选择器（tag / .class / #id / [attr] / [attr="v"] 的叠加）、后代组合（空白）与
 * 子代组合（>），以及逗号列表（「或」）。其余形态（伪类、属性运算符等）不支持，直接抛错。 */
function compileCompound(one) {
  const test = { tag: null, id: null, classes: [], attrs: [] };
  const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;
  let m;
  let consumed = 0;
  while ((m = re.exec(one))) {
    consumed += m[0].length;
    if (m[1]) test.tag = m[1].toLowerCase();
    else if (m[2]) test.id = m[2];
    else if (m[3]) test.classes.push(m[3]);
    else test.attrs.push([m[4], m[5]]);
  }
  if (consumed !== one.length) throw new Error('assets-view-dom: unsupported selector "' + one + '"');
  return test;
}
function matchCompound(node, t) {
  if (t.tag && node.tag !== t.tag) return false;
  if (t.id !== null && node.attrs.id !== t.id) return false;
  if (!t.classes.every((c) => node.classList.contains(c))) return false;
  return t.attrs.every(([name, value]) => Object.prototype.hasOwnProperty.call(node.attrs, name) && (value === undefined || node.attrs[name] === value));
}
/* 从右往左匹配：sequence = [{ test, child }]，child 为真表示它与右边那个之间是 > */
function matchSequence(node, sequence, index) {
  if (!matchCompound(node, sequence[index].test)) return false;
  if (index === 0) return true;
  const next = sequence[index - 1];
  for (let n = node.parentNode; n && n.tag && n.tag.charAt(0) !== '#'; n = n.parentNode) {
    if (matchSequence(n, sequence, index - 1)) return true;
    if (next.childOf) break;   // >：只看直接父节点
  }
  return false;
}
function compile(selector) {
  const parts = String(selector).split(',').map((s) => s.trim()).filter(Boolean).map((one) => {
    const sequence = [];
    let childNext = false;
    one.split(/\s+/).filter(Boolean).forEach((token) => {
      if (token === '>') { childNext = true; return; }
      sequence.push({ test: compileCompound(token), childOf: childNext });
      childNext = false;
    });
    if (!sequence.length) throw new Error('assets-view-dom: unsupported selector "' + selector + '"');
    return sequence;
  });
  return (node) => parts.some((sequence) => matchSequence(node, sequence, sequence.length - 1));
}

function makeDocument() {
  const doc = new SNode('#document', null);
  doc.__isRoot = true;
  doc.documentElement = new SNode('html', doc);
  doc.head = new SNode('head', doc);
  doc.body = new SNode('body', doc);
  doc.activeElement = null;
  doc.title = '';
  doc.createElement = (tag) => new SNode(tag, doc);
  doc.createElementNS = (ns, tag) => { const node = new SNode(tag, doc); node.namespaceURI = ns; return node; };
  doc.createTextNode = (text) => { const node = new SNode('#text', doc); node._text = String(text); return node; };
  doc.createDocumentFragment = () => new SNode('#fragment', doc);
  doc.getElementById = (id) => (function find(node) {
    for (const c of node.children) { if (c.attrs && c.attrs.id === id) return c; const hit = find(c); if (hit) return hit; }
    return null;
  })(doc);
  doc.querySelector = (sel) => doc.body.querySelector(sel);
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  doc.execCommand = () => { doc.execCommandCalls = (doc.execCommandCalls || 0) + 1; return doc.execCommandResult !== false; };
  doc.focused = true;                      // document.hasFocus()：用例可以把它置假，模拟焦点去了别的文档 / 窗口
  doc.hasFocus = () => doc.focused;
  doc.visibilityState = 'visible';         // 用例改写成 'hidden' / 'visible' 模拟窗口的可见性变化
  /* 被移除的节点（或它的后代）正聚焦：焦点落到 body，并对它派发 focusout（relatedTarget 为空）。
   * 2026-12-06 引擎实测：点「重试」后按钮被移除，focusout 照样派发，派发时 activeElement 已是 BODY */
  doc.loseFocus = (node) => {
    const active = doc.activeElement;
    if (!active || active === doc.body) return;
    for (let n = active; n; n = n.parentNode) {
      if (n === node) { doc.activeElement = doc.body; active.fire('focusout', { relatedTarget: null }); return; }
    }
  };
  doc.appendChild(doc.documentElement);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

module.exports = { SNode, makeDocument, compile };
