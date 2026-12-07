'use strict';
/* tests/helpers/pc4-dom.cjs —— PC4 四区 UI 测试共用的极小 DOM 桩 + HTML 解析器。
 * 四区 hub 的骨架由分片经 root.innerHTML 生成，桩必须能从 HTML 字符串长出可查询的树，
 * 否则只能手工镜像上百行结构（脆弱）。解析器只覆盖分片实际产出的形态：
 * <tag attr="v">…</tag> / void 标签（input/br/img/hr，不闭合）、纯文本节点（记进 textContent）；
 * 不处理注释/实体/自闭合斜杠之外的花活。选择器引擎只支持分片实际用到的单层复合选择器
 * （tag.class、.class、tag、[attr]、[attr="value"] 及其空格后代组合）。
 * 与 vm 产物跨 realm 的坑：测试侧 deepEqual 前先 JSON 落回本 realm（各测试自管）。 */

const VOID_TAGS = new Set(['input', 'br', 'img', 'hr']);

class PEl {
  constructor(tag, doc) {
    this.tag = String(tag).toLowerCase();
    this.doc = doc || null;
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.placeholder = '';
    this.maxLength = undefined;
    this.type = '';
    this.selected = false;
    this.scrollTop = 0;
    this.focusCount = 0;
    this._text = '';
    this._opts = [];   // select 的选项缓存（children 之外的便捷读取）
    const self = this;
    this.style = { setProperty(k, v) { this['$' + k] = v; } };
    this.classList = {
      contains(c) { return (' ' + (self.attrs.class || '') + ' ').indexOf(' ' + c + ' ') >= 0; },
      add(c) { if (!self.classList.contains(c)) self.attrs.class = (self.attrs.class ? self.attrs.class + ' ' : '') + c; },
      remove(c) { self.attrs.class = ((' ' + (self.attrs.class || '') + ' ').replace(' ' + c + ' ', ' ')).trim(); },
      toggle(c, on) { if (on === undefined) on = !self.classList.contains(c); if (on) self.classList.add(c); else self.classList.remove(c); },
    };
  }
  /* 分片代码按真实 DOM 习惯比较 el.tagName === "INPUT"（大写）：从 tag 派生大写视图 */
  get tagName() {
    if (this.tag.charAt(0) === '#') return this.tag.toUpperCase();
    return this.tag.toUpperCase();
  }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = String(v); }
  get parentElement() { return this.parentNode; }
  get textContent() { return this._text + this.children.map((c) => (c.textContent != null ? c.textContent : '')).join(''); }
  set textContent(v) {
    this._text = String(v == null ? '' : v);
    // 真实 DOM 语义：textContent 赋值清掉子节点（v590 清框语义）
    for (const c of this.children.splice(0)) c.parentNode = null;
  }
  get innerHTML() { return this.attrs.__html || ''; }
  set innerHTML(v) {
    this.attrs.__html = String(v);
    for (const c of this.children.splice(0)) c.parentNode = null;
    if (this.doc && typeof this.doc.__parse === 'function' && String(v).indexOf('<') >= 0) {
      const kids = this.doc.__parse(String(v));
      for (const k of kids) this.appendChild(k);
    }
  }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get firstChild() { return this.children[0] || null; }
  get isConnected() {
    let n = this;
    while (n && n.parentNode) n = n.parentNode;
    return !!(n && n.__isRoot);
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  appendChild(c) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    this.children.push(c);
    if (c.tag === 'option' && this.tag === 'select') this._opts.push(c);
    return c;
  }
  insertBefore(c, ref) {
    if (!ref) return this.appendChild(c);
    const i = this.children.indexOf(ref);
    if (i < 0) return this.appendChild(c);
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(n) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  /* canvas 2d 桩（v671 预览轮播）：只有 canvas 标签提供，其余元素保持无此方法（向后兼容） */
  getContext(kind) {
    if (this.tag !== 'canvas') return null;
    this.__ctx = this.__ctx || { canvas: this, clearRatio: 0, clears: 0, clearRect(w, h) { this.clears++; this.clearRatio = w && h ? w / h : 0; }, setTransform() {} };
    return kind === '2d' ? this.__ctx : null;
  }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  removeEventListener(t, f) {
    const a = this.listeners[t] || [];
    const i = a.indexOf(f);
    if (i >= 0) a.splice(i, 1);
  }
  fire(type, ev) {
    ev = ev || {};
    ev.type = type;
    ev.target = ev.target || this;
    ev.preventDefault = ev.preventDefault || (() => {});
    ev.stopPropagation = ev.stopPropagation || (() => {});
    let n = this;   // 真实 DOM 语义：从目标沿 parentNode 链冒泡（委托监听在 pane 根上）
    while (n) {
      (n.listeners[type] || []).slice().forEach((fn) => fn(ev));
      n = n.parentNode;
    }
  }
  focus() { this.focusCount++; if (this.doc) this.doc.activeElement = this; }
  getBoundingClientRect() {
    const r = this._rect || {};
    return { left: r.left || 0, top: r.top || 0, width: r.width || 120, height: r.height || 32, right: (r.left || 0) + (r.width || 120), bottom: (r.top || 0) + (r.height || 32) };
  }
  closest(sel) {
    let n = this;
    const test = compileSelector(sel);
    while (n) { if (n.tag && test(n)) return n; n = n.parentNode; }
    return null;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const parts = String(sel).trim().split(/\s+/).map(compileSelector);
    // 对每个后代独立回溯整链（规模小，O(n²) 无所谓）：node 自身须匹配最后一环，祖先逐环向上
    const all = [];
    const collect = (n) => { for (const c of n.children) { all.push(c); collect(c); } };
    collect(this);
    for (const node of all) {
      let ok = true;
      let cur = node;
      for (let i = parts.length - 1; i >= 0 && ok; i--) {
        if (cur && parts[i](cur)) cur = cur.parentNode;
        else ok = false;
      }
      if (ok) out.push(node);
    }
    return out;
  }
}

function compileSelector(sel) {
  const m = /^([a-zA-Z][a-zA-Z0-9-]*)?(?:\.([A-Za-z0-9_-]+))?(?:#([A-Za-z0-9_-]+))?(?:\[([A-Za-z0-9_-]+)(?:="([^"]*)")?\])?$/.exec(String(sel).trim());
  if (!m) return () => false;
  const [, tag, cls, id, attr, val] = m;
  return (n) => {
    if (!n || !n.tag) return false;
    if (tag && n.tag !== tag.toLowerCase()) return false;
    if (cls && !n.classList.contains(cls)) return false;
    if (id && n.attrs.id !== id) return false;
    if (attr) {
      if (!Object.prototype.hasOwnProperty.call(n.attrs, attr)) return false;
      if (val !== undefined && n.attrs[attr] !== val) return false;
    }
    return !!(tag || cls || id || attr);
  };
}

/* HTML → PEl[]（只保留元素；文本并入父 textContent） */
function parseHtml(doc, html) {
  const root = new PEl('#frag', doc);
  const stack = [root];
  let i = 0;
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_][a-zA-Z0-9_-]*(?:="[^"]*")?)*)\s*([^>]*)>/g;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { stack[stack.length - 1]._text += html.slice(i); break; }
    if (lt > i) stack[stack.length - 1]._text += html.slice(i, lt);
    tagRe.lastIndex = lt;
    const m = tagRe.exec(html);
    if (!m || m.index !== lt) { stack[stack.length - 1]._text += '<'; i = lt + 1; continue; }
    i = tagRe.lastIndex;
    const closing = html.charAt(lt + 1) === '/';
    const tag = m[1].toLowerCase();
    if (closing) {
      for (let s = stack.length - 1; s > 0; s--) {
        if (stack[s].tag === tag) { stack.length = s; break; }
      }
      continue;
    }
    const el = new PEl(tag, doc);
    const attrRe = /([a-zA-Z_][a-zA-Z0-9_-]*)(?:="([^"]*)")?/g;
    let am;
    while ((am = attrRe.exec(m[2] || ''))) {
      if (am[0] === '') continue;
      el.attrs[am[1]] = am[2] !== undefined ? am[2] : '';
    }
    if (el.attrs.class) el.attrs.class = el.attrs.class.trim();
    /* 常用属性映射为 DOM 属性视图（分片按 el.type/el.value/el.disabled/el.checked 判分支） */
    if (el.attrs.type !== undefined) el.type = el.attrs.type;
    if (el.attrs.value !== undefined) el.value = el.attrs.value;
    if (el.attrs.placeholder !== undefined) el.placeholder = el.attrs.placeholder;
    if (el.attrs.maxlength !== undefined) el.maxLength = parseInt(el.attrs.maxlength, 10) || undefined;
    if (el.attrs.min !== undefined) el.min = el.attrs.min;
    if (el.attrs.max !== undefined) el.max = el.attrs.max;
    if (el.attrs.step !== undefined) el.step = el.attrs.step;
    if (el.attrs.disabled !== undefined) el.disabled = true;
    if (el.attrs.checked !== undefined) el.checked = true;
    if (el.attrs.hidden !== undefined) el.hidden = true;
    stack[stack.length - 1].appendChild(el);
    if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(m[3] || '')) stack.push(el);
  }
  return root.children;
}

function makeDoc(opts) {
  const o = opts || {};
  const doc = new PEl('#document', null);
  doc.__isRoot = true;
  doc.head = new PEl('head', doc);
  doc.body = new PEl('body', doc);
  doc.appendChild(doc.head);
  doc.appendChild(doc.body);
  doc.activeElement = null;
  doc.docListeners = {};
  doc.createElement = (t) => new PEl(t, doc);
  doc.createTextNode = (t) => { const el = new PEl('#text', doc); el._text = String(t); return el; };
  doc.addEventListener = (t, f) => { (doc.docListeners[t] = doc.docListeners[t] || []).push(f); };
  doc.removeEventListener = (t, f) => { const a = doc.docListeners[t] || []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); };
  doc.__parse = (html) => parseHtml(doc, html);
  const win = {
    innerWidth: 1280, innerHeight: 900, listeners: {},
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    removeEventListener(t, f) { const a = this.listeners[t] || []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); },
    setTimeout: (fn) => o.timers ? o.timers.arm(fn) : 0,
    clearTimeout: (id) => { if (o.timers) o.timers.clear(id); },
  };
  return { doc, win };
}

/* vm 装配：把若干分片源码跑进同一 context（跨分片 typeof 守卫按缺席降级） */
function loadShards(sb, parts, readPart) {
  for (const p of parts) {
    // eslint-disable-next-line no-unsanitized/method
    vmRun(sb, readPart(p), p);
  }
}
const vm = require('node:vm');
function vmRun(sb, src, filename) {
  vm.runInNewContext(src, sb, { filename });
}

module.exports = { PEl, parseHtml, makeDoc, compileSelector, loadShards, vmRun };
