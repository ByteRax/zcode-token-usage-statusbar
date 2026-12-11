'use strict';
/* 迷你 DOM（带真实语义），给「DOM 写入原语」类用例用：
 * innerHTML 解析 + 浏览器式序列化（自闭合展开成对标签、注释解析成注释节点并原样输出）、文字节点带 data、属性表、
 * insertBefore / removeChild / appendChild（含「先从原父节点摘离」语义）、id 反映属性、
 * querySelector(All) 的最小选择器（标签 / .类 / #id / [attr] / [attr="v"] / `:scope > ` 前缀）、
 * 写入次数（innerHTMLSets / attrSets）与增删次数（inserts / removes）可计数。
 * parentNode / nextSibling 不可枚举：节点身份断言失败时 Node 的全深度差分不会顺着回链膨胀
 * （docs/rules/tests.md §2「差分炸弹」）。节点身份与存在性断言一律写 assert.ok(a === b)。
 * 用它的测试：tests/overlay-html-sync.test.cjs、tests/overlay-dom-sync-writes.test.cjs。 */
const assert = require('node:assert/strict');

class TEl {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toLowerCase();
    this.attrs = [];            // [[name, value]]，保持书写顺序
    this.childNodes = [];
    this.innerHTMLSets = 0;     // innerHTML 赋值次数
    this.attrSets = 0;          // 属性写入 / 摘除次数
    this.inserts = 0;           // 子节点插入次数
    this.removes = 0;           // 子节点摘除次数
    Object.defineProperty(this, 'parentNode', { value: null, writable: true, enumerable: false, configurable: true });
    Object.defineProperty(this, 'dataset', { value: datasetProxy(this), enumerable: false, configurable: true });   // 驼峰 ↔ data-kebab
    /* style / 监听：只记不解释（被测代码写 style.display、挂监听都不该抛；几何量测类用例不走这里）。
     * setProperty 按 CSSOM 的规矩拒收非法属性名：非自定义属性名里出现大写字母（驼峰写法）一律无效、静默忽略——
     * 真实浏览器就是这样，曾有一个「把 fontSize 直接传给 setProperty」的缺陷只有它能暴露。 */
    this.style = { setProperty(k, v) { if (/[A-Z]/.test(k)) return; this[k] = String(v); }, getPropertyValue(k) { return this[k] || ''; }, removeProperty(k) { delete this[k]; } };
    this.listeners = [];
  }
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() { return nextOf(this); }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get nextElementSibling() { for (let n = this.nextSibling; n; n = n.nextSibling) if (n.nodeType === 1) return n; return null; }
  get previousElementSibling() { const p = this.parentNode; if (!p) return null; const c = p.children; const i = c.indexOf(this); return i > 0 ? c[i - 1] : null; }
  get lastElementChild() { const c = this.children; return c[c.length - 1] || null; }
  get children() { return this.childNodes.filter(n => n.nodeType === 1); }
  closest(sel) {   // 自下而上找第一个匹配逗号列表里任一复合选择器的祖先（含自身）
    const sels = String(sel).split(',').map(s => s.trim()).filter(Boolean);
    for (let n = this; n && n.nodeType === 1; n = n.parentNode) { if (sels.some(s => matchesCompound(n, s))) return n; }   // eslint-disable-line no-use-before-define
    return null;
  }
  addEventListener(type, fn) { this.listeners.push([type, fn]); }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter(x => !(x[0] === type && x[1] === fn)); }
  insertAdjacentElement(where, node) {   // afterbegin / beforeend / beforebegin / afterend
    if (where === 'afterbegin') return this.insertBefore(node, this.childNodes[0] || null);
    if (where === 'beforeend') return this.appendChild(node);
    assert.ok(this.parentNode, '夹具：insertAdjacentElement(' + where + ') 需要父节点');
    return this.parentNode.insertBefore(node, where === 'beforebegin' ? this : this.nextSibling);
  }
  get attributes() { return this.attrs.map(a => ({ name: a[0], value: a[1] })); }   // NamedNodeMap 形状
  get id() { return this.getAttribute('id') || ''; }   // 反映属性（源码里的 zuDomKey 读它）
  set id(v) { if (v) this.setAttribute('id', String(v)); else this.removeAttribute('id'); }
  hasAttribute(n) { return this.attrs.some(a => a[0] === n); }
  getAttribute(n) { const a = this.attrs.find(x => x[0] === n); return a ? a[1] : null; }
  setAttribute(n, v) {
    this.attrSets++;
    const a = this.attrs.find(x => x[0] === n);
    if (a) a[1] = String(v); else this.attrs.push([n, String(v)]);
  }
  removeAttribute(n) { this.attrSets++; this.attrs = this.attrs.filter(a => a[0] !== n); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { const s = String(v); if (s) this.setAttribute('class', s); else this.removeAttribute('class'); }
  get textContent() { return this.childNodes.map(n => n.nodeType === 3 ? n.data : (typeof n.textContent === 'string' ? n.textContent : '')).join(''); }
  set textContent(v) { detachAll(this); this.childNodes = v ? [text(String(v))] : []; adopt(this); }   // DOM 语义：旧子节点摘光，换成一个新文字节点
  set innerHTML(v) {
    this.innerHTMLSets++;
    detachAll(this);
    this.childNodes = parseChildren(String(v));
    adopt(this);
  }
  get innerHTML() { return serializeChildren(this.childNodes); }
  appendChild(node) { return this.insertBefore(node, null); }
  insertBefore(node, ref) {
    this.inserts++;
    let at = -1;
    if (ref) { at = this.childNodes.indexOf(ref); assert.ok(at >= 0, '夹具：insertBefore 的参照节点不是本节点的子节点'); }
    if (node.parentNode) node.parentNode.removeChild(node);   // DOM 语义：先从原父节点摘离
    if (ref) this.childNodes.splice(at, 0, node); else this.childNodes.push(node);
    node.parentNode = this;
    return node;
  }
  removeChild(node) {
    this.removes++;
    const i = this.childNodes.indexOf(node);
    assert.ok(i >= 0, '夹具：removeChild 的不是本节点的子节点');
    this.childNodes.splice(i, 1);
    node.parentNode = null;
    return node;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  get isConnected() { for (let p = this; p; p = p.parentNode) if (p.nodeType === 9) return true; return false; }
  contains(node) { for (let p = node; p; p = p.parentNode) if (p === this) return true; return false; }
  querySelectorAll(sel) { return queryAll(this, String(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get classList() {
    const self = this;
    const read = () => (self.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    return {
      contains: c => read().includes(c),
      add(...cs) { const cur = read(); cs.forEach(c => { if (!cur.includes(c)) cur.push(c); }); self.className = cur.join(' '); },
      remove(...cs) { self.className = read().filter(c => !cs.includes(c)).join(' '); },
      toggle(c, on) { const has = read().includes(c); const want = on === undefined ? !has : !!on; if (want && !has) this.add(c); else if (!want && has) this.remove(c); return want; },
    };
  }
}
const nextOf = function (self) { const p = self.parentNode; if (!p) return null; const i = p.childNodes.indexOf(self); return i >= 0 ? (p.childNodes[i + 1] || null) : null; };
/* focus()：真实 DOM 里每个元素都有。夹具默认不设焦点；用例经 setFocusSink 指定「哪个文档的 activeElement」与调用记录。 */
let focusSink = null;
TEl.prototype.focus = function () { if (focusSink) { focusSink.doc.activeElement = this; focusSink.calls.push(this); } };
function setFocusSink(sink) { focusSink = sink || null; }
function text(data) {
  const n = { nodeType: 3, data };
  Object.defineProperty(n, 'nodeValue', { get() { return this.data; }, set(v) { this.data = String(v); }, enumerable: true, configurable: true });
  Object.defineProperty(n, 'nextSibling', { get() { return nextOf(this); }, enumerable: false, configurable: true });
  Object.defineProperty(n, 'parentNode', { value: null, writable: true, enumerable: false, configurable: true });
  return n;
}
/* 注释节点：真实 DOM 把 innerHTML 里的注释解析成 Comment（nodeType 8、带 data），序列化时原样输出 `<!--…-->`、不转义。
   被测的树同步按位置配对文字与注释，夹具若把注释当成文字就验不到这条分支。 */
function comment(data) {
  const n = { nodeType: 8, data };
  Object.defineProperty(n, 'nextSibling', { get() { return nextOf(this); }, enumerable: false, configurable: true });
  Object.defineProperty(n, 'parentNode', { value: null, writable: true, enumerable: false, configurable: true });
  return n;
}
/* 实体：与浏览器一致——文字节点与属性值里的命名 / 数字实体在解析时还原，序列化时文字转义 & < >、属性值再加 "。
   （曾因夹具不还原实体，把「外部文本转义后进串」的实现判成显示了转义串。） */
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
function unescapeHtml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body) => {
    if (body.charAt(0) === '#') {
      const code = body.charAt(1).toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const key = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED, key) ? NAMED[key] : whole;
  });
}
const escapeText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttrValue = s => escapeText(s).replace(/"/g, '&quot;');
function serializeChildren(nodes) {
  return nodes.map(n => n.nodeType === 3 ? escapeText(n.data) : n.nodeType === 8 ? '<!--' + n.data + '-->' :
    '<' + n.tagName + n.attrs.map(a => ' ' + a[0] + '="' + escapeAttrValue(a[1]) + '"').join('') + '>' + serializeChildren(n.childNodes) + '</' + n.tagName + '>').join('');
}
/* 解析：注释、开始 / 结束 / 自闭合标签、双引号或无值属性、文本（实体还原）。
   注释按 HTML 规范收尾：`<!-- … -->` 正常闭合；`--!>` 这种错误闭合也算注释结束；`<!-->` / `<!--->` 是空注释；
   没闭合的 `<!--` 一直吃到串尾。其余写法夹具不按规范处理（现网标记里不出现）：`<!` / `<?` 开头的 bogus comment 与
   被忽略的声明、void 元素（夹具展开成对标签）、不带引号的属性值（夹具读成空值）。 */
function parseChildren(html) {
  const root = new TEl('#root'), stack = [root];
  const re = /<!-->|<!--->|<!--((?:(?!--!?>)[\s\S])*)(?:--!?>|$)|<([a-zA-Z][\w-]*)((?:"[^"]*"|[^>])*?)(\/?)>|<\/([a-zA-Z][\w-]*)\s*>/g;
  let m, last = 0;
  while ((m = re.exec(html))) {
    if (m.index > last) stack[stack.length - 1].childNodes.push(text(unescapeHtml(html.slice(last, m.index))));
    if (m[0].charAt(1) === '!') {
      stack[stack.length - 1].childNodes.push(comment(m[1] || ''));
    } else if (m[5]) {
      assert.ok(stack.length > 1, '夹具：结束标签多余');
      stack.pop();
    } else {
      const el = new TEl(m[2]);
      const attrRe = /([a-zA-Z-]+)(?:="([^"]*)")?/g;
      let am;
      while ((am = attrRe.exec(m[3]))) el.attrs.push([am[1], am[2] === undefined ? '' : unescapeHtml(am[2])]);
      stack[stack.length - 1].childNodes.push(el);
      if (!m[4]) stack.push(el);
    }
    last = m.index + m[0].length;
  }
  if (last < html.length) stack[stack.length - 1].childNodes.push(text(unescapeHtml(html.slice(last))));
  assert.equal(stack.length, 1, '夹具：标签配平');
  return root.childNodes;
}
/* 让整棵子树的节点指回父节点（nextSibling / removeChild / isConnected 靠它）：解析器只把节点堆进 childNodes，回链在这里深抄 */
function adopt(el) {
  for (const n of el.childNodes) {
    n.parentNode = el;
    if (n.nodeType === 1) adopt(n);
  }
  return el;
}
/* 整写前把旧子节点从本节点摘离（真实 DOM 的 innerHTML / textContent 赋值会这么做：旧节点的 parentNode 变 null） */
function detachAll(el) { for (const n of el.childNodes) n.parentNode = null; return el; }
const kebab = camel => 'data-' + String(camel).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
function datasetProxy(el) {
  return new Proxy({}, {
    get: (t, k) => (typeof k === 'string' ? el.getAttribute(kebab(k)) : undefined),
    set: (t, k, v) => { if (typeof k === 'string') el.setAttribute(kebab(k), String(v)); return true; },
    has: (t, k) => typeof k === 'string' && el.hasAttribute(kebab(k)),
    deleteProperty: (t, k) => { if (typeof k === 'string') el.removeAttribute(kebab(k)); return true; },
  });
}
/* 夹具直接摆放内容（不计入写入与增删次数——那些计数只量被测代码） */
function load(el, html) {
  detachAll(el);
  el.childNodes = parseChildren(html);
  adopt(el);
  el.innerHTMLSets = 0; el.attrSets = 0; el.inserts = 0; el.removes = 0;
  return el;
}
/* 源串经「解析 + 序列化」后的样子（浏览器 innerHTML 读数） */
function ser(html) { return load(new TEl('span'), html).innerHTML; }
/* 最小选择器：可选 `:scope > ` 前缀 + 一个复合条件（标签 / .类 / #id / [attr] / [attr="v"]）；逗号列表按文档序去重合并 */
function matchesCompound(el, compound) {
  if (el.nodeType !== 1) return false;
  const re = /^([a-zA-Z][\w-]*)|\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;
  let m, any = false, end = 0;
  while ((m = re.exec(compound))) {
    if (m.index !== end) return false;
    end = re.lastIndex;
    any = true;
    if (m[1] && el.tagName !== m[1].toLowerCase()) return false;
    if (m[2] && !(el.getAttribute('class') || '').split(/\s+/).includes(m[2])) return false;
    if (m[3] && el.id !== m[3]) return false;
    if (m[4]) {
      const has = el.hasAttribute(m[4]);
      if (!has) return false;
      if (m[5] !== undefined && el.getAttribute(m[4]) !== m[5]) return false;
    }
  }
  return any && end === compound.length;
}
/* 最小选择器：可选 `:scope > ` 前缀 + 一个复合条件（标签 / .类 / #id / [attr] / [attr="v"]）；逗号列表按文档序去重合并 */
function queryAll(root, sel) {
  const sels = String(sel).split(',').map(s => s.trim()).filter(Boolean);
  const out = [];
  const seen = new Set();
  const push = n => { if (!seen.has(n)) { seen.add(n); out.push(n); } };
  const one = (selector, bucket) => {
    let direct = false;
    const s = selector.replace(/^\s*:scope\s*>\s*/, () => { direct = true; return ''; });
    const walk = el => { for (const n of el.childNodes) { if (n.nodeType === 1) { if (matchesCompound(n, s)) bucket.push(n); walk(n); } } };
    if (direct) { for (const n of root.childNodes) if (n.nodeType === 1 && matchesCompound(n, s)) bucket.push(n); }
    else walk(root);
  };
  for (const s of sels) one(s, out);
  return out;
}
/* 文档桩：createElement 产出 TEl（innerHTML 可解析）、createTextNode 产出文字节点；activeElement 由 focus() 经 setFocusSink 设置 */
function makeDocument(rootTag) {
  const doc = { created: 0, activeElement: null, body: null };
  const rootEl = new TEl(rootTag || '#document');
  rootEl.nodeType = 9;
  doc.documentElement = rootEl;
  doc.createElement = tag => { doc.created++; return new TEl(tag); };
  doc.createTextNode = data => text(String(data));
  return { doc, rootEl };
}

module.exports = { TEl, text, serializeChildren, parseChildren, adopt, detachAll, load, ser, matchesCompound, makeDocument, setFocusSink,
  unescapeHtml, escapeText };
