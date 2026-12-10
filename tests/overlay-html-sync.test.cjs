'use strict';
/* v728 HTML 同步原语（01 分片 zuHtmlSame / zuHtmlRemember / zuHtmlSet / zuHtmlSync / zuDomMorph）：
 * 对比基准是上次写入后的序列化结果（不是拿自闭合源串直接比 innerHTML）；zuHtmlSync 优先原地改文字 / 属性，
 * 节点身份不变；结构对不上回退整写；没有 document 或节点面不全时退回直接赋值。
 * 夹具是带真实语义的迷你 DOM：innerHTML 解析 + 浏览器式序列化（自闭合展开成对标签）、文字节点带 data、
 * 属性表、节点身份可追踪。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');

const HELPERS = sliceOverlay('  function zuHtmlSame(el, s) {', '  function subTipDocOver(e) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });

/* ---------- 迷你 DOM ---------- */
class TEl {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toLowerCase();
    this.attrs = [];            // [[name, value]]，保持书写顺序
    this.childNodes = [];
    this.innerHTMLSets = 0;     // innerHTML 赋值次数
    this.attrSets = 0;          // 属性写入 / 摘除次数
  }
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() { return nextOf(this); }
  get attributes() { return this.attrs.map(a => ({ name: a[0], value: a[1] })); }   // NamedNodeMap 形状
  hasAttribute(n) { return this.attrs.some(a => a[0] === n); }
  getAttribute(n) { const a = this.attrs.find(x => x[0] === n); return a ? a[1] : null; }
  setAttribute(n, v) {
    this.attrSets++;
    const a = this.attrs.find(x => x[0] === n);
    if (a) a[1] = String(v); else this.attrs.push([n, String(v)]);
  }
  removeAttribute(n) { this.attrSets++; this.attrs = this.attrs.filter(a => a[0] !== n); }
  get textContent() { return this.childNodes.map(n => n.nodeType === 3 ? n.data : (typeof n.textContent === 'string' ? n.textContent : '')).join(''); }
  set textContent(v) { this.childNodes = v ? [text(String(v))] : []; adopt(this); }   // DOM 语义：换成一个新文字节点
  set innerHTML(v) {
    this.innerHTMLSets++;
    this.childNodes = parseChildren(String(v));
    adopt(this);
  }
  get innerHTML() { return serializeChildren(this.childNodes); }
}
const nextOf = function (self) { const p = self.parentNode; if (!p) return null; const i = p.childNodes.indexOf(self); return i >= 0 ? (p.childNodes[i + 1] || null) : null; };
function text(data) {
  return { nodeType: 3, data, get nodeValue() { return this.data; }, set nodeValue(v) { this.data = String(v); }, get nextSibling() { return nextOf(this); } };
}
function serializeChildren(nodes) {
  return nodes.map(n => n.nodeType === 3 ? n.data :
    '<' + n.tagName + n.attrs.map(a => ' ' + a[0] + '="' + a[1] + '"').join('') + '>' + serializeChildren(n.childNodes) + '</' + n.tagName + '>').join('');
}
/* 解析：开始 / 结束 / 自闭合标签、双引号或无值属性、文本（原样保留）。 */
function parseChildren(html) {
  const root = new TEl('#root'), stack = [root];
  const re = /<([a-zA-Z][\w-]*)((?:"[^"]*"|[^>])*?)(\/?)>|<\/([a-zA-Z][\w-]*)\s*>/g;
  let m, last = 0;
  while ((m = re.exec(html))) {
    if (m.index > last) stack[stack.length - 1].childNodes.push(text(html.slice(last, m.index)));
    if (m[4]) {
      assert.ok(stack.length > 1, '夹具：结束标签多余');
      stack.pop();
    } else {
      const el = new TEl(m[1]);
      const attrRe = /([a-zA-Z-]+)(?:="([^"]*)")?/g;
      let am;
      while ((am = attrRe.exec(m[2]))) el.attrs.push([am[1], am[2] === undefined ? '' : am[2]]);
      stack[stack.length - 1].childNodes.push(el);
      if (!m[3]) stack.push(el);
    }
    last = m.index + m[0].length;
  }
  if (last < html.length) stack[stack.length - 1].childNodes.push(text(html.slice(last)));
  assert.equal(stack.length, 1, '夹具：标签配平');
  return root.childNodes;
}
/* 让子节点指回父节点（nextSibling 靠它算） */
function adopt(el) { for (const n of el.childNodes) n.parentNode = el; return el; }
/* 夹具直接摆放内容（不计入写入次数——那些计数只量被测助手） */
function load(el, html) { el.childNodes = parseChildren(html); adopt(el); el.innerHTMLSets = 0; el.attrSets = 0; }
/* 源串经「解析 + 序列化」后的样子（浏览器 innerHTML 读数） */
function ser(html) { const t = new TEl('span'); t.innerHTML = html; return t.innerHTML; }
function makeContext(withDocument) {
  const doc = { created: 0, createElement(tag) { this.created++; return new TEl(tag); } };
  const ctx = vm.createContext({});
  if (withDocument) ctx.document = doc;
  vm.runInContext(HELPERS, ctx);
  return { ctx, doc };
}
/* 系统状态格面（源串同 00 分片 sysmonFaceHtml 的形状：图标自闭合 + 段 + 分隔） */
const FACE = (cpu, cls) => '<svg class="ico zu-sys-ico" viewBox="0 0 24 24"><rect x="3" y="3" rx="2"/><path d="M12 16v4"/></svg>' +
  '<span class="zu-sys-seg"><span class="dim zu-sys-k">CPU</span><span class="v zu-sys-v' + (cls ? ' ' + cls : '') + '">' + cpu + '</span></span>' +
  '<span class="zu-sys-sep" aria-hidden="true">|</span>';
/* 速度格 live 面（源串同 07 分片 zuSpeedFaceHtml 的形状：标签 + 数值 + 可选单位） */
const SPEED = (v, unit) => '<span class="zu-sp-label">输出</span><span class="zu-sp-val">' + v + '</span>' +
  (unit ? '<span class="zu-sp-unit dim">' + unit + '</span>' : '');

test('zuHtmlSet：源串自闭合、序列化不等——同串第二次不写', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  assert.notEqual(ser(FACE('12%')), FACE('12%'), '前提：序列化结果与自闭合源串不相等');
  assert.equal(api.zuHtmlSet(el, FACE('12%')), true, '首次写入');
  assert.equal(el.innerHTMLSets, 1);
  assert.equal(api.zuHtmlSet(el, FACE('12%')), false, '同串不写');
  assert.equal(api.zuHtmlSet(el, FACE('12%')), false);
  assert.equal(el.innerHTMLSets, 1, '没有多余写入');
  assert.equal(api.zuHtmlSet(el, FACE('13%')), true, '串变了才写');
  assert.equal(el.innerHTMLSets, 2);
  assert.equal(api.zuHtmlSet(null, 'x'), false, '空元素安全');
  /* 缓存属性名：__zuHtml 已被速度悬停 Portal（01 分片）与额度响应式探针（11 分片）用作「字符串」缓存，不能共用 */
  assert.equal(el.__zuHtmlSync && el.__zuHtmlSync.src, FACE('13%'), '缓存在 __zuHtmlSync');
  assert.equal('__zuHtml' in el, false, '不得占用 __zuHtml');
  assert.match(HELPERS, /el\.__zuHtmlSync = \{ src: s, out: el\.innerHTML \}/, '助手写的是 __zuHtmlSync');
});

test('zuHtmlSet：内容被外部改写后，同串也要重写', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  api.zuHtmlSet(el, FACE('12%'));
  el.innerHTML = '<b>外部</b>';                     // 绕过助手改了内容
  assert.equal(api.zuHtmlSet(el, FACE('12%')), true, '缓存对不上当前内容：照常重写');
  assert.equal(el.innerHTML, ser(FACE('12%')));
  assert.equal(api.zuHtmlSet(el, FACE('12%')), false, '重写之后同串不写');
});

test('zuHtmlSync：纯数值变化走文字节点，节点身份全部保留、不整写', () => {
  const { ctx: api, doc } = makeContext(true);
  const el = new TEl('span');
  load(el, FACE('12%'));
  const top = [...el.childNodes], seg = el.childNodes[1], val = seg.childNodes[1], valText = val.childNodes[0], labelText = seg.childNodes[0].childNodes[0];
  assert.equal(api.zuHtmlSync(el, FACE('13%')), true, '有变化：报告写过');
  assert.equal(el.innerHTMLSets, 0, '没有整写');
  assert.equal(doc.created, 1, '解析了一次脱离文档的副本');
  assert.deepEqual([...el.childNodes], top, '顶层节点身份不变');
  assert.equal(el.childNodes[1], seg);
  assert.equal(seg.childNodes[1], val, '值元素身份不变');
  assert.equal(val.childNodes[0], valText, '文字节点身份不变');
  assert.equal(valText.data, '13%', '文字节点内容原地改');
  assert.equal(labelText.data, 'CPU', '没变的文字不碰');
  assert.equal(el.innerHTML, ser(FACE('13%')), '结果与整写一致');
});

test('zuHtmlSync：同串零成本——不解析、不写', () => {
  const { ctx: api, doc } = makeContext(true);
  const el = new TEl('span');
  api.zuHtmlSync(el, FACE('12%'));
  const created = doc.created, sets = el.innerHTMLSets;
  assert.equal(api.zuHtmlSync(el, FACE('12%')), false, '同串：报告没写');
  assert.equal(doc.created, created, '没有解析副本');
  assert.equal(el.innerHTMLSets, sets, '没有整写');
  assert.equal(el.attrSets, 0, '没有属性写入');
});

test('zuHtmlSync：属性增删原地同步（预警色 / hidden / 图标类）', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  load(el, '<svg class="ico zu-sys-ico"><rect x="3"/></svg><span class="zu-sys-k">CPU</span><span class="v zu-sys-v">12%</span>');
  const svg = el.childNodes[0], lab = el.childNodes[1], val = el.childNodes[2];
  api.zuHtmlSync(el, '<svg class="ico zu-sys-ico zu-sys-warn"><rect x="3"/></svg><span class="zu-sys-k" hidden>MEM</span><span class="v zu-sys-v zu-sys-crit">40%</span>');
  assert.equal(el.innerHTMLSets, 0, '属性变化也走原地');
  assert.equal(el.childNodes[0], svg, 'svg 节点身份不变');
  assert.equal(el.childNodes[1], lab);
  assert.equal(el.childNodes[2], val);
  assert.equal(svg.getAttribute('class'), 'ico zu-sys-ico zu-sys-warn', 'class 原地改');
  assert.equal(lab.getAttribute('hidden'), '', '新增的 hidden 属性');
  assert.equal(lab.childNodes[0].data, 'MEM');
  assert.equal(val.getAttribute('class'), 'v zu-sys-v zu-sys-crit');
  assert.equal(el.innerHTML, ser('<svg class="ico zu-sys-ico zu-sys-warn"><rect x="3"/></svg><span class="zu-sys-k" hidden>MEM</span><span class="v zu-sys-v zu-sys-crit">40%</span>'));
  api.zuHtmlSync(el, '<svg class="ico zu-sys-ico"><rect x="3"/></svg><span class="zu-sys-k">MEM</span><span class="v zu-sys-v">40%</span>');
  assert.equal(lab.hasAttribute('hidden'), false, '多余的属性被摘掉');
  assert.equal(svg.getAttribute('class'), 'ico zu-sys-ico');
});

test('zuHtmlSync：结构不同回退整写（子节点数 / 标签 / 文字与元素互换 / 注释）', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  load(el, SPEED('12.3', 'tok/s'));
  assert.equal(api.zuHtmlSync(el, SPEED('12.3')), true, '单位消失：子节点数不同');
  assert.equal(el.innerHTMLSets, 1, '回退整写');
  assert.equal(el.childNodes.length, 2);
  assert.equal(el.childNodes[1].childNodes[0].data, '12.3');
  assert.equal(api.zuHtmlSync(el, SPEED('12.3', 'tok/s')), true, '单位出现：整写后结构正确');
  assert.equal(el.childNodes.length, 3);
  load(el, '<b>x</b>');
  api.zuHtmlSync(el, '<i>x</i>');
  assert.equal(el.innerHTMLSets, 1, '标签不同：恰好整写一次');
  assert.equal(el.childNodes[0].tagName, 'i', '标签不同：整写');
  load(el, '<b>x</b>');
  api.zuHtmlSync(el, 'x');
  assert.equal(el.innerHTMLSets, 1, '文字与元素互换：恰好整写一次');
  assert.equal(el.childNodes[0].nodeType, 3, '文字与元素互换：整写');
  load(el, '<b>x</b>');
  el.childNodes.push({ nodeType: 8, data: 'c' });   // 注释节点
  api.zuHtmlSync(el, '<b>x</b><u></u>');
  assert.equal(el.innerHTMLSets, 1, '注释等其它节点：恰好整写一次');
  assert.equal(el.childNodes[1].tagName, 'u', '注释等其它节点：回退整写');
  load(el, '<svg><path a="1"/></svg>');
  api.zuHtmlSync(el, '<svg><path a="1"></path><circle r="2"></circle></svg>');
  assert.equal(el.innerHTMLSets, 1, '图标形状变了：恰好整写一次');
  assert.equal(el.childNodes[0].childNodes.length, 2, '图标形状变了（子节点数不同）：整写');
});

test('zuHtmlSync：空串清空、首次写入整写、空元素安全', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  assert.equal(api.zuHtmlSync(el, ''), true, '没有缓存可比：空元素对空串也写一次（无内容变化）');
  assert.equal(api.zuHtmlSync(el, ''), false, '之后同串不写');
  assert.equal(api.zuHtmlSync(el, FACE('1%')), true);
  assert.equal(el.innerHTMLSets, 2, '首次有内容：整写（没有可同步的节点）');
  assert.equal(api.zuHtmlSync(el, ''), true);
  assert.equal(el.childNodes.length, 0, '清空');
  assert.equal(el.innerHTMLSets, 3);
  assert.equal(api.zuHtmlSync(null, 'x'), false);
  assert.equal(api.zuHtmlSync(undefined, 'x'), false);
});

test('zuHtmlSync：原地同步之后缓存自洽——同串不再写；外部改写仍能被发现', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  api.zuHtmlSync(el, SPEED('1', 'tok/s'));
  api.zuHtmlSync(el, SPEED('2', 'tok/s'));          // 原地改了文字
  assert.equal(el.innerHTMLSets, 1, '只有首次整写');
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), false, '原地同步后同串不写');
  el.innerHTML = SPEED('2', 'tok/s');               // 外部整写（内容与新串相同）
  el.innerHTMLSets = 0;
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), false, '外部整写成相同内容：当前内容与缓存一致，不写');
  el.innerHTML = SPEED('9', 'tok/s');               // 外部整写成别的内容
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), true, '外部改写被识别：报告写过');
  el.innerHTML = SPEED('9', 'tok/s');               // 外部整写成别的内容
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), true);
  assert.equal(el.childNodes[1].childNodes[0].data, '2', '被外部改掉的内容被同步回来');
  api.zuHtmlSync(el, SPEED('3', 'tok/s'));
  assert.equal(el.childNodes[1].childNodes[0].data, '3');
});

test('zuHtmlSync：没有 document（切片沙箱）退回直接赋值，语义同 innerHTML 比较', () => {
  const { ctx: api } = makeContext(false);
  const el = { _h: '', sets: 0, get innerHTML() { return this._h; }, set innerHTML(v) { this.sets++; this._h = v; } };
  assert.equal(api.zuHtmlSync(el, SPEED('1')), true);
  assert.equal(el.sets, 1);
  assert.equal(api.zuHtmlSync(el, SPEED('1')), false, '同串不写');
  assert.equal(api.zuHtmlSync(el, SPEED('2')), true);
  assert.equal(el.sets, 2);
  assert.equal(el.innerHTML, SPEED('2'));
  assert.equal(api.zuHtmlSet(el, SPEED('2')), false);
});

test('zuHtmlSync：元素非空而没有 document（切片沙箱）也退回整写，不走原地同步', () => {
  const { ctx: api } = makeContext(false);
  const el = new TEl('span');                 // 节点面齐全（childNodes / attributes），但上下文里没有 document
  load(el, SPEED('1', 'tok/s'));
  assert.equal(el.firstChild.nodeType, 1, '前提：元素非空');
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), true);
  assert.equal(el.innerHTMLSets, 1, '没有 document → 整写一次');
  assert.equal(el.innerHTML, ser(SPEED('2', 'tok/s')));
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), false, '同串不写');
  assert.equal(api.zuHtmlSet(el, SPEED('3', 'tok/s')), true);
  assert.equal(el.innerHTMLSets, 2);
});

test('zuHtmlSync：节点面不全（桩没有 childNodes）不抛错，结果等于整写', () => {
  const { ctx: api } = makeContext(true);
  const el = { firstChild: {}, tagName: 'span', _h: SPEED('1'), sets: 0, get innerHTML() { return this._h; }, set innerHTML(v) { this.sets++; this._h = v; } };
  assert.equal(api.zuHtmlSync(el, SPEED('2')), true);
  assert.equal(el.sets, 1, '回退整写');
  assert.equal(el.innerHTML, SPEED('2'));
  assert.equal(api.zuHtmlSync(el, SPEED('2')), false);
});

test('zuHtmlSync：同步过程抛错不外泄，退回整写（夹具在读取处抛错）', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  el.innerHTML = SPEED('1', 'tok/s');
  el.innerHTMLSets = 0;
  Object.defineProperty(el, 'firstChild', { get() { throw new Error('stub: firstChild exploded'); }, configurable: true });
  assert.doesNotThrow(() => assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), true), '异常不外泄');
  assert.equal(el.innerHTMLSets, 1, '退回整写');
  assert.equal(el.innerHTML, ser(SPEED('2', 'tok/s')));
});

test('zuHtmlSame：有缓存后读不到当前内容（getter 抛错）当「不同」——不外泄、照常写', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  assert.equal(api.zuHtmlSet(el, SPEED('1')), true);
  let throws = false;
  Object.defineProperty(el, 'innerHTML', {
    configurable: true,
    get() { if (throws) throw new Error('stub: getter exploded'); return serializeChildren(this.childNodes); },
    set(v) { this.innerHTMLSets++; this.childNodes = parseChildren(String(v)); },
  });
  throws = true;
  assert.equal(api.zuHtmlSet(el, SPEED('1')), true, '同串但读不了内容：按不同处理');
  assert.equal(api.zuHtmlSet(el, SPEED('1')), true);
  assert.equal(el.innerHTMLSets, 3, '两次都整写');
  throws = false;
  assert.equal(api.zuHtmlSet(el, SPEED('1')), false, '读得回来后同串不写');
  api.zuHtmlSync(el, SPEED('2', 'tok/s'));
  throws = true;
  assert.doesNotThrow(() => assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), true), 'zuHtmlSync 同样不外泄');
  throws = false;
  assert.equal(el.innerHTML, ser(SPEED('2', 'tok/s')));
});

test('zuDomMorph：深层 mismatch 之前已做的局部改动无害——随后的整写覆盖', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  load(el, '<b>a</b><b>b</b>');
  assert.equal(api.zuHtmlSync(el, '<b>a2</b><i>b</i>'), true);
  assert.equal(el.innerHTMLSets, 1, '第二个子节点标签不同 → 整写');
  assert.equal(el.innerHTML, '<b>a2</b><i>b</i>', '最终内容与新串一致');
});

test('接线锁：三处调用点走 zuHtmlSync；顶栏图标改比上次写入后的序列化结果；菜单签名记源串', () => {
  const part = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', name), 'utf8');
  const top = part('05-resmon-topbar.js');
  const topSet = top.slice(top.indexOf('function zuRcTopSetHtml(el, s) {'), top.indexOf('function zuRcTopWriteValues(cfg) {'));
  assert.doesNotMatch(topSet, /el\.innerHTML !== s/, '顶栏：不再拿源串直接比 innerHTML');
  assert.match(topSet, /if \(c && c\.src === s\) \{ try \{ same = el\.innerHTML === c\.out; \} catch \(e\) \{ same = false; \} \}/, '顶栏：对比上次写入后的序列化结果，读不了当「不同」');
  const s07 = part('07-instance-render-and-tips.js');
  const at = s07.indexOf('function sysmonApplyFace() {');
  const face = s07.slice(at, s07.indexOf('function html(d) {', at));
  assert.match(face, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(el, face\);/, '系统状态格面走 zuHtmlSync');
  assert.match(face, /else if \(el\.innerHTML !== face\) el\.innerHTML = face;/, '切片沙箱退回直接比较');
  assert.match(face, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(prev, pvHtml\);/, '设置页系统状态预览走 zuHtmlSync');
  assert.match(face, /else if \(prev\.innerHTML !== pvHtml\) prev\.innerHTML = pvHtml;/, '预览：切片沙箱退回直接比较');
  const s08 = part('08-instance-bridge-and-subrate.js');
  const at8 = s08.indexOf('var faceHtml = zuSpeedFaceHtml(view);');
  const upd = s08.slice(at8, s08.indexOf('if (faceWrote) {', at8));
  assert.match(upd, /faceWrote = zuHtmlSync\(liveEl, faceHtml\)/, '速度格 live 面走 zuHtmlSync');
  assert.doesNotMatch(upd, /if \(liveEl\.innerHTML !== faceHtml\) \{/, '不再只在「整写」一条路上判变化');
  const menuOpen = top.slice(top.indexOf('function zuRcTopOpenMenu(kind, anchorEl) {'), top.indexOf('function zuRcTopCloseMenu() {'));
  assert.match(menuOpen, /zuRcTopMenuSig = menuHtml;/, '菜单打开：签名记源串');
  assert.doesNotMatch(menuOpen, /zuRcTopMenuSig = zuRcTopMenuEl\.innerHTML;/, '菜单签名不再记序列化结果');
  const menuRefresh = top.slice(top.indexOf('function zuRcTopRefreshMenu(cfg) {'), top.indexOf('function zuRcTopMenuClick(e) {'));
  assert.match(menuRefresh, /zuRcTopMenuSig = html;/, '菜单刷新：签名记源串');
  assert.doesNotMatch(menuRefresh, /zuRcTopMenuSig = zuRcTopMenuEl\.innerHTML;/, '菜单刷新不再记序列化结果');
  assert.match(menuRefresh, /if \(html === zuRcTopMenuSig\) \{ zuRcTopPlaceMenu\(zuRcTopMenuAnchor\); return; \}/, '菜单刷新：内容没变只重新定位');
  assert.doesNotMatch(menuRefresh, /if \(html === zuRcTopMenuSig\) return;/, '早退不再连带跳过重新定位');
  const topTxt = top.slice(top.indexOf('function zuRcTopSetTxt(el, s) {'), top.indexOf('function zuRcTopSetCls(el, s) {'));
  assert.match(topTxt, /if \(f && f\.nodeType === 3 && !f\.nextSibling\) f\.nodeValue = s;\n  else el\.textContent = s;/, '顶栏文字：单个文字子节点时原地改 nodeValue');
  assert.doesNotMatch(topTxt, /el\.textContent = s; return true; \} return false;/, '顶栏文字：不再一律用 textContent 赋值');
});

/* ---------- 顶栏自带的文字写入（05 分片 zuRcTopSetTxt，切片进同一迷你 DOM） ---------- */
const TOP_TXT = sliceOverlay('function zuRcTopSetTxt(el, s) {', 'function zuRcTopSetCls(el, s) {', { file: 'src/overlay/05-resmon-topbar.js' });
function makeTopTxt() {
  const ctx = vm.createContext({});
  vm.runInContext(TOP_TXT, ctx);
  return ctx;
}

test('zuRcTopSetTxt：单个文字子节点时原地改、文字节点身份不变；同串不写', () => {
  const api = makeTopTxt();
  const el = new TEl('span');
  load(el, '23%');
  const t0 = el.firstChild;
  assert.equal(t0.nodeType, 3, '前提：单个文字子节点');
  assert.equal(api.zuRcTopSetTxt(el, '23%'), false, '同串不写');
  assert.equal(api.zuRcTopSetTxt(el, '44%'), true);
  assert.equal(el.firstChild, t0, '文字节点身份不变（textContent 赋值会换成新节点）');
  assert.equal(t0.data, '44%');
  assert.equal(t0.nodeValue, '44%', 'nodeValue 与 data 是同一个值');
  assert.equal(el.innerHTML, '44%');
  assert.equal(el.innerHTMLSets, 0);
  assert.equal(api.zuRcTopSetTxt(el, '45%'), true);
  assert.equal(el.firstChild, t0, '连续更新仍是同一个节点');
  assert.equal(el.innerHTML, '45%');
  assert.equal(api.zuRcTopSetTxt(null, 'x'), false);
  assert.equal(api.zuRcTopSetTxt(undefined, 'x'), false);
});

test('zuRcTopSetTxt：没有子节点、或子节点不是单个文字节点时退回 textContent', () => {
  const api = makeTopTxt();
  const el = new TEl('span');
  assert.equal(api.zuRcTopSetTxt(el, ''), false, '空元素对空串：没有变化');
  assert.equal(api.zuRcTopSetTxt(el, '1'), true);
  assert.equal(el.innerHTML, '1', '首写：建文字节点');
  assert.equal(el.firstChild.nodeType, 3);
  el.childNodes = []; adopt(el);
  api.zuRcTopSetTxt(el, '2');
  assert.equal(el.innerHTML, '2');
  el.childNodes = [new TEl('b')]; adopt(el);
  assert.equal(api.zuRcTopSetTxt(el, 'x'), true, '子节点是元素：退回 textContent');
  assert.equal(el.innerHTML, 'x');
  el.childNodes = [text('a'), text('b')]; adopt(el);
  assert.equal(el.textContent, 'ab');
  assert.equal(api.zuRcTopSetTxt(el, 'ab'), false, '两个文字节点拼出的同串：没有变化');
  assert.equal(api.zuRcTopSetTxt(el, 'ac'), true, '两个文字节点：退回 textContent');
  assert.equal(el.childNodes.length, 1);
  assert.equal(el.innerHTML, 'ac');
});
