'use strict';
/* v728／v757 HTML 同步原语（01 分片 zuHtmlSame / zuHtmlRemember / zuHtmlSet / zuHtmlSync / zuDomMorph / zuTextSet）：
 * 对比基准是上次写入后的序列化结果（不是拿自闭合源串直接比 innerHTML）；zuHtmlSync 做树同步——配对上的节点原地改
 * 文字 / 属性并递归，只有真正新增 / 消失的节点才插入 / 摘除，节点身份尽量不变；同步后的树与「整写」只差节点身份。
 * 没有 document、节点面不全或同步中途抛错时退回直接赋值，结果与整写一致。
 * 夹具是带真实语义的迷你 DOM（tests/helpers/mini-dom.cjs）。节点身份断言一律 assert.ok（差分炸弹，见夹具头注）。
 * 真实 DOM 上的同一组契约（SVG、焦点、动画、与整写等价）见 tests/overlay-dom-sync-browser.test.cjs；
 * 各写入点的接线锁与条面 render 的行为在 tests/overlay-dom-sync-writes.test.cjs。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');
const { TEl, text, load, ser, serializeChildren } = require('./helpers/mini-dom.cjs');

const HELPERS = sliceOverlay('  function zuHtmlSame(el, s) {', '  function subTipDocOver(e) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });

const sameList = (a, b) => a.length === b.length && [...a].every((n, i) => n === b[i]);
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
/* 条面的一格（源串同 07 分片 it() 的形状：data-zu-key + 可选分隔符） */
const chip = (key, value, cls) => '<span tabindex="0" class="it' + (cls ? ' ' + cls : '') + '" data-zu-key="' + key + '">' +
  '<svg class="ico" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="v">' + value + '</span></span>';
const SEP = '<span class="sep"></span>';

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

test('zuHtmlSync：纯数值变化走文字节点，节点身份全部保留、不整写、不增删', () => {
  const { ctx: api, doc } = makeContext(true);
  const el = new TEl('span');
  load(el, FACE('12%'));
  const top = [...el.childNodes], seg = el.childNodes[1], val = seg.childNodes[1], valText = val.childNodes[0], labelText = seg.childNodes[0].childNodes[0];
  assert.equal(api.zuHtmlSync(el, FACE('13%')), true, '有变化：报告写过');
  assert.equal(el.innerHTMLSets, 0, '没有整写');
  assert.equal(el.inserts + el.removes, 0, '没有增删');
  assert.equal(doc.created, 1, '解析了一次脱离文档的副本');
  assert.ok(sameList(el.childNodes, top), '顶层节点身份不变');
  assert.ok(el.childNodes[1] === seg, '段节点身份不变');
  assert.ok(seg.childNodes[1] === val, '值元素身份不变');
  assert.ok(val.childNodes[0] === valText, '文字节点身份不变');
  assert.equal(valText.data, '13%', '文字节点内容原地改');
  assert.equal(labelText.data, 'CPU', '没变的文字不碰');
  assert.equal(el.innerHTML, ser(FACE('13%')), '结果与整写一致');
});

test('zuHtmlSync：同串零成本——不解析、不写', () => {
  const { ctx: api, doc } = makeContext(true);
  const el = new TEl('span');
  api.zuHtmlSync(el, FACE('12%'));
  const created = doc.created, sets = el.innerHTMLSets, moves = el.inserts + el.removes;
  assert.equal(api.zuHtmlSync(el, FACE('12%')), false, '同串：报告没写');
  assert.equal(doc.created, created, '没有解析副本');
  assert.equal(el.innerHTMLSets, sets, '没有整写');
  assert.equal(el.attrSets, 0, '没有属性写入');
  assert.equal(el.inserts + el.removes, moves, '没有增删');
});

test('zuHtmlSync：属性增删原地同步（预警色 / hidden / 图标类）', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  load(el, '<svg class="ico zu-sys-ico"><rect x="3"/></svg><span class="zu-sys-k">CPU</span><span class="v zu-sys-v">12%</span>');
  const svg = el.childNodes[0], lab = el.childNodes[1], val = el.childNodes[2];
  api.zuHtmlSync(el, '<svg class="ico zu-sys-ico zu-sys-warn"><rect x="3"/></svg><span class="zu-sys-k" hidden>MEM</span><span class="v zu-sys-v zu-sys-crit">40%</span>');
  assert.equal(el.innerHTMLSets, 0, '属性变化也走原地');
  assert.ok(el.childNodes[0] === svg, 'svg 节点身份不变');
  assert.ok(el.childNodes[1] === lab, '标签节点身份不变');
  assert.ok(el.childNodes[2] === val, '值节点身份不变');
  assert.equal(svg.getAttribute('class'), 'ico zu-sys-ico zu-sys-warn', 'class 原地改');
  assert.equal(lab.getAttribute('hidden'), '', '新增的 hidden 属性');
  assert.equal(lab.childNodes[0].data, 'MEM');
  assert.equal(val.getAttribute('class'), 'v zu-sys-v zu-sys-crit');
  assert.equal(el.innerHTML, ser('<svg class="ico zu-sys-ico zu-sys-warn"><rect x="3"/></svg><span class="zu-sys-k" hidden>MEM</span><span class="v zu-sys-v zu-sys-crit">40%</span>'));
  api.zuHtmlSync(el, '<svg class="ico zu-sys-ico"><rect x="3"/></svg><span class="zu-sys-k">MEM</span><span class="v zu-sys-v">40%</span>');
  assert.equal(lab.hasAttribute('hidden'), false, '多余的属性被摘掉');
  assert.equal(svg.getAttribute('class'), 'ico zu-sys-ico');
});

test('zuHtmlSync：结构变化只增删真正变化的节点，其余节点身份不变、不整写', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  /* 单位消失 / 出现：尾节点摘除 / 搬入 */
  load(el, SPEED('12.3', 'tok/s'));
  const lab = el.childNodes[0], val = el.childNodes[1], valText = val.childNodes[0];
  assert.equal(api.zuHtmlSync(el, SPEED('12.3')), true, '单位消失：报告写过');
  assert.equal(el.innerHTMLSets, 0, '不整写');
  assert.equal(el.childNodes.length, 2, '单位节点被摘除');
  assert.ok(el.childNodes[0] === lab && el.childNodes[1] === val, '标签与数值节点身份不变');
  assert.equal(el.removes, 1, '摘除一次');
  assert.equal(el.inserts, 0, '没有插入');
  assert.equal(api.zuHtmlSync(el, SPEED('14.5', 'tok/s')), true, '单位出现 + 数值变化');
  assert.equal(el.innerHTMLSets, 0);
  assert.ok(el.childNodes[0] === lab && el.childNodes[1] === val, '标签与数值节点还是原来那两个');
  assert.ok(el.childNodes[1].childNodes[0] === valText, '数值文字节点身份不变');
  assert.equal(valText.data, '14.5');
  assert.equal(el.childNodes[2].tagName, 'span');
  assert.equal(el.childNodes[2].childNodes[0].data, 'tok/s', '新单位节点从临时树搬入');
  assert.ok(el.childNodes[2].parentNode === el, '搬入的节点认新父节点');
  assert.equal(el.inserts, 1, '插入一次');
  assert.equal(el.innerHTML, ser(SPEED('14.5', 'tok/s')), '结果与整写一致');
  /* 标签不同：一摘一插 */
  load(el, '<b>x</b>');
  api.zuHtmlSync(el, '<i>x</i>');
  assert.equal(el.innerHTMLSets, 0);
  assert.equal(el.childNodes[0].tagName, 'i', '标签不同：换成新节点');
  assert.equal(el.removes, 1);
  assert.equal(el.inserts, 1);
  /* 文字与元素互换 */
  load(el, '<b>x</b>');
  api.zuHtmlSync(el, 'x');
  assert.equal(el.innerHTMLSets, 0);
  assert.equal(el.childNodes[0].nodeType, 3, '元素换文字');
  load(el, 'x');
  api.zuHtmlSync(el, '<b>x</b>');
  assert.equal(el.innerHTMLSets, 0);
  assert.equal(el.childNodes[0].tagName, 'b', '文字换元素');
  /* 注释等其它节点对不上：摘除；后面的新节点搬入 */
  load(el, '<b>x</b>');
  const kept = el.childNodes[0];
  el.childNodes.push({ nodeType: 8, data: 'c' });   // 注释节点
  api.zuHtmlSync(el, '<b>x</b><u></u>');
  assert.equal(el.innerHTMLSets, 0);
  assert.ok(el.childNodes[0] === kept, '对得上的节点身份不变');
  assert.equal(el.childNodes.length, 2, '注释节点被摘除');
  assert.equal(el.childNodes[1].tagName, 'u');
  /* 图标形状变了（svg 内子节点数不同）：svg 外壳与原有 path 不动，只补新节点 */
  load(el, '<svg><path a="1"/></svg>');
  const svg = el.childNodes[0], path = svg.childNodes[0];
  api.zuHtmlSync(el, '<svg><path a="1"></path><circle r="2"></circle></svg>');
  assert.equal(el.innerHTMLSets, 0, '图标形状变了也不整写');
  assert.ok(el.childNodes[0] === svg, 'svg 外壳身份不变');
  assert.ok(svg.childNodes[0] === path, '原有 path 身份不变');
  assert.equal(svg.childNodes.length, 2);
  assert.equal(svg.childNodes[1].tagName, 'circle');
  assert.equal(svg.inserts, 1, '只插入新增的 circle');
  assert.equal(el.innerHTML, ser('<svg><path a="1"></path><circle r="2"></circle></svg>'));
});

test('zuDomMorph：元素按 data-zu-key / id 配对——格增删、挪位时各归各，速度格不会被当成别的格改写', () => {
  const { ctx: api } = makeContext(true);
  const bar = (keys, values) => keys.map((k, i) => chip(k, values[i])).join(SEP);
  const el = new TEl('div');
  load(el, bar(['speed', 'turn', 'win'], ['12', '34', '56']));
  const speed = el.childNodes[0], sep1 = el.childNodes[1], turn = el.childNodes[2], win = el.childNodes[4];
  speed.__zuSpAria = '生成速度 12';
  /* 中间的格消失：首尾节点身份不变，中间的格与一个分隔符被摘除 */
  assert.equal(api.zuHtmlSync(el, bar(['speed', 'win'], ['13', '57'])), true);
  assert.equal(el.innerHTMLSets, 0);
  assert.ok(sameList(el.childNodes, [speed, sep1, win]), '首尾节点身份不变');
  assert.ok(turn.parentNode === null, '消失的格被摘除');
  assert.equal(el.removes, 2, '摘除两个节点（格 + 它前面的分隔符）');
  assert.equal(el.inserts, 0, '没有插入');
  assert.equal(speed.childNodes[1].childNodes[0].data, '13', '留下的格只改文字');
  assert.equal(speed.__zuSpAria, '生成速度 12', '节点上的 JS 属性留着（缓存条件要对得上真实 DOM，见 08/07 的处理）');
  assert.equal(el.innerHTML, ser(bar(['speed', 'win'], ['13', '57'])));
  /* 新格插到最前：原有的格与分隔符一个不换 */
  assert.equal(api.zuHtmlSync(el, bar(['system', 'speed', 'win'], ['远端', '13', '57'])), true);
  assert.equal(el.innerHTMLSets, 0);
  assert.equal(el.childNodes.length, 5);
  assert.ok(el.childNodes[2] === speed, '速度格还是原来的节点');
  assert.ok(el.childNodes[4] === win, '会话格还是原来的节点');
  assert.ok(el.childNodes[3] === sep1, '速度格前原有的分隔符也留着（新格与它自己的分隔符插在前面）');
  assert.equal(el.childNodes[2].__zuSpAria, '生成速度 12', '配对上的格带着它的 JS 属性');
  assert.equal(el.innerHTML, ser(bar(['system', 'speed', 'win'], ['远端', '13', '57'])));
  /* 顺序整体调换：前缀后缀都对不上，全换；最终形态仍与新串一致 */
  assert.equal(api.zuHtmlSync(el, bar(['win', 'system', 'speed'], ['57', '远端', '13'])), true);
  assert.equal(el.innerHTMLSets, 0);
  assert.equal(el.innerHTML, ser(bar(['win', 'system', 'speed'], ['57', '远端', '13'])));
  assert.ok(el.childNodes[4] !== speed, '对不上前缀后缀的节点不再配对');
  /* 同位置同标签但键不同：不是同一个节点（不会把速度格改写成令牌格） */
  load(el, chip('speed', '1'));
  const sp = el.childNodes[0];
  api.zuHtmlSync(el, chip('turn', '2'));
  assert.ok(el.childNodes[0] !== sp, '键不同即换节点');
  assert.equal(el.innerHTML, ser(chip('turn', '2')));
  /* 任一方带键：不相等 */
  api.zuHtmlSync(el, '<span tabindex="0" class="it"><svg class="ico" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="v">2</span></span>');
  const plain = el.childNodes[0];
  assert.equal(plain.tagName, 'span');
  api.zuHtmlSync(el, chip('turn', '2'));
  assert.ok(el.childNodes[0] !== plain, '无键 → 有键：换节点');
  /* id 同样参与配对 */
  load(el, '<b id="a">1</b>');
  const b1 = el.childNodes[0];
  api.zuHtmlSync(el, '<b id="a">2</b>');
  assert.ok(el.childNodes[0] === b1, '同 id：同一个节点');
  assert.equal(b1.childNodes[0].data, '2');
  api.zuHtmlSync(el, '<b id="c">2</b>');
  assert.ok(el.childNodes[0] !== b1, 'id 不同：换节点');
});

test('zuDomMorph 第三参 keep：指定的属性不被收回；源串里有的照常对齐；不传 keep 与整写一致', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('div');
  load(el, chip('speed', '12'));
  const cell = el.childNodes[0];
  cell.setAttribute('data-zu-folded', '1');
  cell.setAttribute('data-zu-speed-min', '1');
  cell.setAttribute('aria-describedby', 'zu-tip');
  cell.__probe = 1;
  const keep = n => n === 'data-zu-folded' || n === 'data-zu-endlead' || n === 'data-zu-speed-min';
  assert.equal(api.zuDomMorph(el, chip('speed', '13'), keep), true);
  assert.ok(el.childNodes[0] === cell, '节点身份不变');
  assert.equal(cell.getAttribute('data-zu-folded'), '1', 'keep 的属性留着');
  assert.equal(cell.getAttribute('data-zu-speed-min'), '1');
  assert.equal(cell.hasAttribute('aria-describedby'), false, '没被 keep 的外部属性照常收回（与整写一致）');
  assert.equal(cell.childNodes[1].childNodes[0].data, '13', '内容照常同步');
  assert.equal(cell.__probe, 1, 'JS 属性不受影响');
  /* keep 不影响源串里有的属性：以源串为准 */
  load(el, '<span class="it" data-zu-folded="1">x</span>');
  api.zuDomMorph(el, '<span class="it" data-zu-folded="0">x</span>', keep);
  assert.equal(el.childNodes[0].getAttribute('data-zu-folded'), '0', '源串里有：对齐到源串的值');
  /* 深层节点同样适用 */
  load(el, chip('speed', '1'));
  el.childNodes[0].childNodes[0].setAttribute('data-zu-folded', '1');
  api.zuDomMorph(el, chip('speed', '2'), keep);
  assert.equal(el.childNodes[0].childNodes[0].getAttribute('data-zu-folded'), '1', '递归时 keep 一路传下去');
  /* 不传 keep：全部收回 */
  load(el, chip('speed', '1'));
  el.childNodes[0].setAttribute('data-zu-folded', '1');
  api.zuDomMorph(el, chip('speed', '2'));
  assert.equal(el.childNodes[0].hasAttribute('data-zu-folded'), false);
  /* keep 不是函数：当没传 */
  load(el, chip('speed', '1'));
  el.childNodes[0].setAttribute('data-zu-folded', '1');
  api.zuDomMorph(el, chip('speed', '2'), 'data-zu-folded');
  assert.equal(el.childNodes[0].hasAttribute('data-zu-folded'), false);
  /* 被摘除的节点连同它的 keep 属性一起走 */
  load(el, chip('speed', '1') + SEP + chip('win', '2'));
  el.childNodes[2].setAttribute('data-zu-folded', '1');
  api.zuDomMorph(el, chip('speed', '1'), keep);
  assert.equal(el.childNodes.length, 1, '源串里没有的格整体摘除');
});

test('zuHtmlSync：空串清空、空元素首次写入搬入节点、空元素安全', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  assert.equal(api.zuHtmlSync(el, ''), true, '没有缓存可比：空元素对空串也过一遍（无内容变化）');
  assert.equal(api.zuHtmlSync(el, ''), false, '之后同串不写');
  assert.equal(api.zuHtmlSync(el, FACE('1%')), true);
  assert.equal(el.innerHTMLSets, 0, '空元素首次有内容：节点从临时树搬入，不整写');
  assert.equal(el.innerHTML, ser(FACE('1%')));
  assert.equal(api.zuHtmlSync(el, ''), true);
  assert.equal(el.childNodes.length, 0, '清空：逐个摘除');
  assert.equal(el.innerHTMLSets, 0, '清空也不整写');
  assert.equal(api.zuHtmlSync(null, 'x'), false);
  assert.equal(api.zuHtmlSync(undefined, 'x'), false);
});

test('zuHtmlSync：原地同步之后缓存自洽——同串不再写；外部改写仍能被发现', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  assert.equal(api.zuHtmlSync(el, SPEED('1', 'tok/s')), true);
  api.zuHtmlSync(el, SPEED('2', 'tok/s'));          // 原地改了文字
  assert.equal(el.innerHTMLSets, 0, '全程没有整写');
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), false, '原地同步后同串不写');
  el.innerHTML = SPEED('2', 'tok/s');               // 外部整写（内容与新串相同）
  el.innerHTMLSets = 0;
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), false, '外部整写成相同内容：当前内容与缓存一致，不写');
  el.innerHTML = SPEED('9', 'tok/s');               // 外部整写成别的内容
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), true, '外部改写被识别：报告写过');
  el.innerHTML = SPEED('9', 'tok/s');               // 外部整写成别的内容
  el.innerHTMLSets = 0;                             // 计数清零：下面只量助手的写入
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), true);
  assert.equal(el.childNodes[1].childNodes[0].data, '2', '被外部改掉的内容被同步回来');
  assert.equal(el.innerHTMLSets, 0, '外部改写也是同步回去，不整写');
  api.zuHtmlSync(el, SPEED('3', 'tok/s'));
  assert.equal(el.childNodes[1].childNodes[0].data, '3');
});

test('zuHtmlSync：别的同步器改过子树（如条面树同步改了系统状态格内容）——缓存按真实内容判断，不漏写', () => {
  const { ctx: api } = makeContext(true);
  const bar = new TEl('div');
  load(bar, chip('speed', '12') + SEP + chip('sysmon', 'CPU 10%'));
  const cell = bar.childNodes[2];
  api.zuHtmlSync(cell, 'CPU 20% | MEM 30%');           // 格自己的同步器写过一次，缓存 = {src, out}
  assert.equal(cell.__zuHtmlSync.src, 'CPU 20% | MEM 30%');
  api.zuHtmlSync(bar, chip('speed', '13') + SEP + chip('sysmon', 'CPU 15% | MEM 30%'));   // 条面树同步把这一格的内容改回渲染时的面
  assert.equal(cell.textContent, 'CPU 15% | MEM 30%', '前提：格内容已被条面同步改写');
  assert.equal(api.zuHtmlSync(cell, 'CPU 20% | MEM 30%'), true, '同串但真实内容不同：照常同步回去');
  assert.equal(cell.textContent, 'CPU 20% | MEM 30%');
  assert.equal(cell.innerHTMLSets, 0);
});

test('zuDomMorph：空串键也算带键——不会与没有键的同标签节点配对', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('div');
  load(el, '<span class="it" data-zu-key="">a</span>');
  const keyed = el.childNodes[0];
  api.zuHtmlSync(el, '<span class="it">a</span>');   // 有键（空串）→ 无键
  assert.ok(el.childNodes[0] !== keyed, '有键（空串）→ 无键：不算同一个节点');
  assert.equal(el.innerHTML, ser('<span class="it">a</span>'));
  load(el, '<span class="it">a</span>');
  const plain = el.childNodes[0];
  api.zuHtmlSync(el, '<span class="it" data-zu-key="">a</span>');   // 无键 → 有键（空串）
  assert.ok(el.childNodes[0] !== plain, '无键 → 有键（空串）：不算同一个节点');
  load(el, '<span class="it" data-zu-key="">a</span>');
  const keyed2 = el.childNodes[0];
  api.zuHtmlSync(el, '<span class="it" data-zu-key="">b</span>');   // 同为空串键
  assert.ok(el.childNodes[0] === keyed2, '同为空串键：同一个节点');
  assert.equal(el.innerHTML, ser('<span class="it" data-zu-key="">b</span>'));
});

test('zuHtmlSync：含 <template> 的串不做树同步、直接整写（template 的内容不在 childNodes 里，同步与整写不等价）', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('div');
  load(el, '<b>1</b>');
  const b = el.childNodes[0];
  assert.equal(api.zuHtmlSync(el, '<b>1</b><template>x</template>'), true);
  assert.equal(el.innerHTMLSets, 1, '整写');
  assert.ok(el.childNodes[0] !== b, '整写后节点是新的');
  assert.equal(el.innerHTML, ser('<b>1</b><template>x</template>'));
  load(el, '<template><i>a</i></template>');
  api.zuHtmlSync(el, '<template><i>b</i></template>');
  assert.equal(el.innerHTMLSets, 1, '只有 template 里的内容变了：也整写（树同步看不见、改不到里面的内容）');
  assert.equal(el.innerHTML, ser('<template><i>b</i></template>'));
  load(el, 'x');
  api.zuHtmlSync(el, 'x<TEMPLATE class="t">y</TEMPLATE>');
  assert.equal(el.innerHTMLSets, 1, '大小写不敏感');
  load(el, 'x');
  api.zuHtmlSync(el, 'x<i title="a<b">t</i>');   // 前提：别的尖括号写法不被误判
  assert.equal(el.innerHTMLSets, 0);
});

test('zuHtmlSync：旧串里的注释在新串里没有了——被摘除，其余节点照常原地同步、不整写', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  load(el, '<b>a</b>');
  const b = el.childNodes[0];
  el.childNodes.push({ nodeType: 8, data: 'old' });
  el.childNodes[1].parentNode = el;
  api.zuHtmlSync(el, '<b>a2</b>');
  assert.equal(el.innerHTMLSets, 0, '不整写');
  assert.equal(el.childNodes.length, 1, '注释被摘除');
  assert.ok(el.childNodes[0] === b, '元素留着');
  assert.equal(b.childNodes[0].data, 'a2');
  assert.equal(el.removes, 1);
});

test('zuHtmlSync：两边都有的注释节点按位置配对——还是原来那个节点、内容原地改、零增删；新串里才有的注释搬入', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  assert.equal(ser('<b>a</b><!--n1--><i>c</i>'), '<b>a</b><!--n1--><i>c</i>', '前提：夹具把注释解析成注释节点并原样序列化（与浏览器一致）');
  assert.equal(ser('a<!-->b'), 'a<!---->b', '前提：`<!-->` 是空注释（与浏览器一致）');
  assert.equal(ser('a<!--->b'), 'a<!---->b', '前提：`<!--->` 也是空注释（与浏览器一致）');
  assert.equal(ser('a<!--x'), 'a<!--x-->', '前提：没闭合的注释吃到串尾（与浏览器一致）');
  assert.equal(ser('a<!---->b'), 'a<!---->b', '前提：空注释往返不变');
  assert.equal(ser('a<!--x--!>y'), 'a<!--x-->y', '前提：`--!>` 这种错误闭合也算注释结束（与浏览器一致）');
  load(el, '<b>a</b><!--n1--><i>c</i>');
  const b = el.childNodes[0], cm = el.childNodes[1], i = el.childNodes[2];
  assert.equal(cm.nodeType, 8, '前提：中间那个是注释节点');
  /* 注释若不配对，每次同步都要把它前后整段摘掉重插——正是这套原语要消灭的插入 */
  api.zuHtmlSync(el, '<b>a2</b><!--n2--><i>c2</i>');
  assert.equal(el.innerHTMLSets, 0, '不整写');
  assert.equal(el.inserts, 0, '零插入');
  assert.equal(el.removes, 0, '零摘除');
  assert.ok(el.childNodes[1] === cm, '注释还是原来那个节点');
  assert.equal(cm.data, 'n2', '注释内容原地改');
  assert.ok(el.childNodes[0] === b && el.childNodes[2] === i, '前后的元素也还是原来那两个');
  assert.equal(b.childNodes[0].data, 'a2');
  assert.equal(i.childNodes[0].data, 'c2');
  assert.equal(el.innerHTML, '<b>a2</b><!--n2--><i>c2</i>', '与整写的结果逐字节一致');
  /* 同串不写；只有注释变了也只改注释 */
  assert.equal(api.zuHtmlSync(el, '<b>a2</b><!--n2--><i>c2</i>'), false);
  assert.equal(el.inserts, 0);
  assert.equal(el.removes, 0);
  api.zuHtmlSync(el, '<b>a2</b><!--n3--><i>c2</i>');
  assert.ok(el.childNodes[1] === cm && cm.data === 'n3');
  assert.equal(el.inserts, 0);
  assert.equal(el.removes, 0);
  /* 新串里多出一条注释：只搬入它（一次插入），已有的节点都不动 */
  api.zuHtmlSync(el, '<b>a2</b><!--n3--><!--extra--><i>c2</i>');
  assert.equal(el.inserts, 1);
  assert.equal(el.removes, 0);
  assert.equal(el.childNodes[2].nodeType, 8);
  assert.equal(el.childNodes[2].data, 'extra');
  assert.ok(el.childNodes[0] === b && el.childNodes[1] === cm && el.childNodes[3] === i);
  /* 注释的位置上换成了元素：对不上，照常摘除注释、搬入元素 */
  api.zuHtmlSync(el, '<b>a2</b><u>x</u><i>c2</i>');
  assert.equal(el.innerHTML, '<b>a2</b><u>x</u><i>c2</i>');
  assert.ok(el.childNodes[0] === b && el.childNodes[2] === i, '对得上的元素不动');
  assert.equal(el.childNodes.filter(n => n.nodeType === 8).length, 0, '两条注释都被摘掉');
  assert.equal(el.removes, 2);
  assert.equal(el.inserts, 2);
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

test('zuHtmlSync：桩环境不解析 HTML（createElement 给的空壳解析不出子节点）——交回整写，不把内容清空', () => {
  const { ctx: api, ctx } = makeContext(true);
  const el = { tagName: 'span', childNodes: [], _h: '', sets: 0, get innerHTML() { return this._h; }, set innerHTML(v) { this.sets++; this._h = v; } };
  ctx.document.createElement = () => ({ childNodes: [], set innerHTML(v) { /* 不解析 */ } });
  assert.equal(api.zuHtmlSync(el, SPEED('2', 'tok/s')), true);
  assert.equal(el.sets, 1, '整写');
  assert.equal(el.innerHTML, SPEED('2', 'tok/s'), '内容没有被「同步成空」');
});

test('zuHtmlSync：根元素不在 HTML 命名空间（SVG 根）不做树同步，退回整写；HTML 命名空间照常同步', () => {
  const { ctx: api } = makeContext(true);
  /* 用节点面齐全的夹具元素：桩要是缺 insertBefore，去掉守卫后会因抛错回退整写、结果碰巧相同，杀不死「守卫被去掉」的变异 */
  const svgRoot = new TEl('svg');
  svgRoot.namespaceURI = 'http://www.w3.org/2000/svg';
  load(svgRoot, SPEED('1'));
  assert.equal(api.zuHtmlSync(svgRoot, SPEED('2')), true);
  assert.equal(svgRoot.innerHTMLSets, 1, 'SVG 根：整写（SVG 里标签大小写与解析上下文都不同，不同步）');
  assert.equal(svgRoot.innerHTML, ser(SPEED('2')));
  assert.equal(api.zuHtmlSync(svgRoot, SPEED('2')), false);
  const keepCalls = [];
  assert.equal(api.zuDomMorph(svgRoot, SPEED('3'), n => { keepCalls.push(n); return false; }), false, 'zuDomMorph 直接调用：同样不同步、返回 false');
  assert.equal(keepCalls.length, 0, '没走到属性同步那一步');
  assert.equal(svgRoot.innerHTML, ser(SPEED('2')), 'zuDomMorph 自己不写');
  const htmlRoot = new TEl('span');
  htmlRoot.namespaceURI = 'http://www.w3.org/1999/xhtml';
  load(htmlRoot, SPEED('1', 'tok/s'));
  assert.equal(api.zuHtmlSync(htmlRoot, SPEED('2', 'tok/s')), true);
  assert.equal(htmlRoot.innerHTMLSets, 0, 'HTML 命名空间：照常树同步');
  assert.equal(htmlRoot.childNodes[1].childNodes[0].data, '2');
});

test('zuHtmlSync：同步过程抛错不外泄，退回整写（插入处抛错 / 摘除处抛错）', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  load(el, SPEED('1'));                                   // 没有单位
  el.insertBefore = function () { throw new Error('stub: insertBefore exploded'); };
  assert.doesNotThrow(() => assert.equal(api.zuHtmlSync(el, SPEED('2', 't/s')), true), '异常不外泄');
  assert.equal(el.innerHTMLSets, 1, '退回整写');
  assert.equal(el.innerHTML, ser(SPEED('2', 't/s')), '最终内容与新串一致');
  assert.equal(api.zuHtmlSync(el, SPEED('2', 't/s')), false, '整写之后缓存自洽');
  const el2 = new TEl('span');
  load(el2, SPEED('2', 't/s'));                           // 有单位
  el2.removeChild = function () { throw new Error('stub: removeChild exploded'); };
  assert.doesNotThrow(() => assert.equal(api.zuHtmlSync(el2, SPEED('3')), true), '异常不外泄');
  assert.equal(el2.innerHTMLSets, 1, '退回整写');
  assert.equal(el2.innerHTML, ser(SPEED('3')));
});

test('zuDomMorph 中途返回 false：之前已做的局部改动随后的整写覆盖，最终内容与新串一致', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  load(el, '<b><span class="k">a</span></b><b>b</b>');
  const stub = { nodeType: 1, tagName: 'b', childNodes: [text('b')] };   // 没有属性表的桩节点：配对上了但同步不了
  Object.defineProperty(stub, 'parentNode', { value: el, writable: true, enumerable: false });
  el.childNodes[1] = stub;
  assert.equal(api.zuDomMorph(el, '<b><span class="k">a2</span></b><b>b3</b>'), false, '配对上的节点同步不了 → 返回 false');
  assert.equal(el.innerHTMLSets, 0, 'zuDomMorph 自己不整写（由调用方决定）');
  assert.equal(el.childNodes[0].childNodes[0].childNodes[0].data, 'a2', '返回 false 之前已做的局部改动留着');
  assert.equal(api.zuHtmlSync(el, '<b><span class="k">a2</span></b><b>b3</b>'), true, 'zuHtmlSync：整写覆盖');
  assert.equal(el.innerHTMLSets, 1, '恰好整写一次');
  assert.equal(el.innerHTML, ser('<b><span class="k">a2</span></b><b>b3</b>'), '最终内容与新串一致');
  assert.equal(api.zuHtmlSync(el, '<b><span class="k">a4</span></b><b>b3</b>'), true, '整写后已是真实节点：之后回到原地同步');
  assert.equal(el.innerHTMLSets, 1, '不再整写');
  assert.equal(el.childNodes[0].childNodes[0].childNodes[0].data, 'a4');
});

test('zuHtmlSame：有缓存后读不到当前内容（getter 抛错）当「不同」——不外泄、照常写', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  assert.equal(api.zuHtmlSet(el, SPEED('1')), true);
  let throws = false;
  Object.defineProperty(el, 'innerHTML', {
    configurable: true,
    get() { if (throws) throw new Error('stub: getter exploded'); return serializeChildren(this.childNodes); },
    set(v) { const n = this.innerHTMLSets + 1; load(this, String(v)); this.innerHTMLSets = n; },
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

test('zuTextSet：单个文字子节点时原地改 nodeValue、不增删；同串不写；首写与多子节点退回 textContent', () => {
  const { ctx: api } = makeContext(true);
  const el = new TEl('span');
  load(el, '思考 12s');
  const t0 = el.firstChild;
  assert.equal(t0.nodeType, 3, '前提：单个文字子节点');
  assert.equal(api.zuTextSet(el, '思考 12s'), false, '同串不写');
  assert.equal(api.zuTextSet(el, '思考 13s'), true);
  assert.ok(el.firstChild === t0, '文字节点身份不变');
  assert.equal(t0.nodeValue, '思考 13s', 'nodeValue 与 data 是同一个值');
  assert.equal(el.innerHTML, '思考 13s');
  assert.equal(el.innerHTMLSets, 0);
  assert.equal(el.inserts + el.removes, 0, '没有增删——textContent 赋值会摘一个插一个');
  assert.equal(api.zuTextSet(el, '思考 14s'), true);
  assert.ok(el.firstChild === t0, '连续更新仍是同一个节点');
  const empty = new TEl('span');
  assert.equal(api.zuTextSet(empty, ''), false, '空元素对空串：没有变化');
  assert.equal(api.zuTextSet(empty, 'x'), true, '首写：建文字节点');
  assert.equal(empty.firstChild.nodeType, 3);
  assert.equal(empty.innerHTML, 'x');
  el.childNodes = [new TEl('b')];
  el.childNodes[0].parentNode = el;
  assert.equal(api.zuTextSet(el, 'x'), true, '子节点是元素：退回 textContent');
  assert.equal(el.innerHTML, 'x');
  el.childNodes = [text('a'), text('b')];
  el.childNodes.forEach(n => { n.parentNode = el; });
  assert.equal(el.textContent, 'ab');
  assert.equal(api.zuTextSet(el, 'ab'), false, '两个文字节点拼出的同串：没有变化');
  assert.equal(api.zuTextSet(el, 'ac'), true, '两个文字节点：退回 textContent');
  assert.equal(el.childNodes.length, 1);
  assert.equal(el.innerHTML, 'ac');
  assert.equal(api.zuTextSet(null, 'x'), false);
  assert.equal(api.zuTextSet(undefined, 'x'), false);
});

/* ---------- 随机树：同步结果与整写同形（确定性种子） ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const FUZZ_TAGS = ['span', 'b', 'i', 'u'];
function genNode(rnd, depth) {
  if (depth <= 0 || rnd() < 0.28) return ['1', '22', 'x', ''][Math.floor(rnd() * 4)];
  const tag = FUZZ_TAGS[Math.floor(rnd() * FUZZ_TAGS.length)];
  let attrs = '';
  if (rnd() < 0.5) attrs += ' class="c' + Math.floor(rnd() * 3) + (rnd() < 0.3 ? ' k' : '') + '"';
  if (rnd() < 0.4) attrs += ' data-zu-key="k' + Math.floor(rnd() * 3) + '"';
  if (rnd() < 0.15) attrs += ' id="i' + Math.floor(rnd() * 2) + '"';
  if (rnd() < 0.2) attrs += ' hidden';
  const n = Math.floor(rnd() * 4);
  let inner = '';
  for (let i = 0; i < n; i++) inner += genNode(rnd, depth - 1);
  return '<' + tag + attrs + '>' + inner + '</' + tag + '>';
}
function genTree(rnd, base) {
  if (base !== undefined && rnd() < 0.6) return base.replace(/1/g, '9').replace(/class="c0/g, 'class="c1');   // 与 base 同形的近亲
  let s = '';
  const n = Math.floor(rnd() * 5);
  for (let i = 0; i < n; i++) s += genNode(rnd, 3);
  return s;
}
/* 规范形态：标签 + 排序后的属性 + 子节点；文字节点只看内容 */
function fp(node) {
  if (node.nodeType === 3) return '#' + node.data;
  return node.tagName + '{' + node.attrs.slice().sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(a => a[0] + '=' + a[1]).join(',') + '}' +
    '[' + node.childNodes.map(fp).join('') + ']';
}
const treeFp = el => el.childNodes.map(fp).join('|');

test('zuHtmlSync：随机 400 对新旧串——同步后的树与整写逐节点同形、全程不整写、同串不写', () => {
  const { ctx: api } = makeContext(true);
  const rnd = mulberry32(20261210);
  let inserts = 0, removes = 0;
  const countTree = node => { for (const n of node.childNodes) if (n.nodeType === 1) { inserts += n.inserts; removes += n.removes; countTree(n); } };
  for (let i = 0; i < 400; i++) {
    const from = genTree(rnd), to = genTree(rnd, from);
    const el = new TEl('div');
    load(el, from);
    const note = `第 ${i} 对\n  from=${from}\n  to=${to}`;
    assert.equal(api.zuHtmlSync(el, to), true, '首次同步报告写过。' + note);
    assert.equal(el.innerHTMLSets, 0, '不整写。' + note);
    const ref = new TEl('div');
    load(ref, to);
    assert.equal(treeFp(el), treeFp(ref), '同步结果与整写同形。' + note);
    countTree(el);
    const kids = [...el.childNodes];
    assert.equal(api.zuHtmlSync(el, to), false, '同串不写。' + note);
    assert.ok(sameList(el.childNodes, kids), '同串不增删。' + note);
  }
  assert.ok(inserts > 0 && removes > 0, `前提：这批用例真的走到了增删分支（插入 ${inserts} 次、摘除 ${removes} 次）`);
});

test('接线锁：三处调用点走 zuHtmlSync；顶栏图标改比上次写入后的序列化结果；菜单签名记源串', () => {
  const top = sliceOverlay('function zuRcTopSetHtml(el, s) {', 'function zuRcTopWriteValues(cfg) {', { file: 'src/overlay/05-resmon-topbar.js' });
  assert.doesNotMatch(top, /el\.innerHTML !== s/, '顶栏：不再拿源串直接比 innerHTML');
  assert.match(top, /if \(c && c\.src === s\) \{ try \{ same = el\.innerHTML === c\.out; \} catch \(e\) \{ same = false; \} \}/, '顶栏：对比上次写入后的序列化结果，读不了当「不同」');
  const menuOpen = sliceOverlay('function zuRcTopOpenMenu(kind, anchorEl) {', 'function zuRcTopCloseMenu() {', { file: 'src/overlay/05-resmon-topbar.js' });
  assert.match(menuOpen, /zuRcTopMenuSig = menuHtml;/, '菜单打开：签名记源串');
  assert.doesNotMatch(menuOpen, /zuRcTopMenuSig = zuRcTopMenuEl\.innerHTML;/, '菜单签名不再记序列化结果');
  const menuRefresh = sliceOverlay('function zuRcTopRefreshMenu(cfg) {', 'function zuRcTopMenuClick(e) {', { file: 'src/overlay/05-resmon-topbar.js' });
  assert.match(menuRefresh, /zuRcTopMenuSig = html;/, '菜单刷新：签名记源串');
  assert.doesNotMatch(menuRefresh, /zuRcTopMenuSig = zuRcTopMenuEl\.innerHTML;/, '菜单刷新不再记序列化结果');
  assert.match(menuRefresh, /if \(html === zuRcTopMenuSig\) \{ zuRcTopPlaceMenu\(zuRcTopMenuAnchor\); return; \}/, '菜单刷新：内容没变只重新定位');
  assert.doesNotMatch(menuRefresh, /if \(html === zuRcTopMenuSig\) return;/, '早退不再连带跳过重新定位');
  const s07 = sliceOverlay('function sysmonApplyFace() {', 'function html(d) {', { file: 'src/overlay/07-instance-render-and-tips.js' });
  assert.match(s07, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(el, face\);/, '系统状态格面走 zuHtmlSync');
  assert.match(s07, /else if \(el\.innerHTML !== face\) el\.innerHTML = face;/, '切片沙箱退回直接比较');
  assert.match(s07, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(prev, pvHtml\);/, '设置页系统状态预览走 zuHtmlSync');
  assert.match(s07, /else if \(prev\.innerHTML !== pvHtml\) prev\.innerHTML = pvHtml;/, '预览：切片沙箱退回直接比较');
  const upd = sliceOverlay('var faceHtml = zuSpeedFaceHtml(view);', 'if (faceWrote) {', { file: 'src/overlay/08-instance-bridge-and-subrate.js' });
  assert.match(upd, /faceWrote = zuHtmlSync\(liveEl, faceHtml\)/, '速度格 live 面走 zuHtmlSync');
  assert.doesNotMatch(upd, /if \(liveEl\.innerHTML !== faceHtml\) \{/, '不再只在「整写」一条路上判变化');
  const topTxt = sliceOverlay('function zuRcTopSetTxt(el, s) {', 'function zuRcTopSetCls(el, s) {', { file: 'src/overlay/05-resmon-topbar.js' });
  assert.match(topTxt, /if \(f && f\.nodeType === 3 && !f\.nextSibling\) f\.nodeValue = s;\n  else el\.textContent = s;/, '顶栏文字：单个文字子节点时原地改 nodeValue');
  assert.doesNotMatch(topTxt, /el\.textContent = s; return true; \} return false;/, '顶栏文字：不再一律用 textContent 赋值');
  /* v757 原语面：树同步的入口与文字更新都在 01 分片的同一区段里，调用方才引用得到 */
  for (const name of ['zuHtmlSame', 'zuHtmlRemember', 'zuHtmlSet', 'zuHtmlSync', 'zuDomMorph', 'zuDomKey', 'zuDomSame', 'zuDomAttrs', 'zuDomMorphNode', 'zuTextSet']) {
    assert.match(HELPERS, new RegExp('(^|\\n)  function ' + name + '\\('), '01 分片区段里有 ' + name);
  }
  assert.equal((HELPERS.match(/(^|\n)  function /g) || []).length, 10, '区段里只有这十个函数（多出来的会跟着每个切片沙箱走）');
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
  assert.ok(el.firstChild === t0, '文字节点身份不变（textContent 赋值会换成新节点）');
  assert.equal(t0.data, '44%');
  assert.equal(t0.nodeValue, '44%', 'nodeValue 与 data 是同一个值');
  assert.equal(el.innerHTML, '44%');
  assert.equal(el.innerHTMLSets, 0);
  assert.equal(api.zuRcTopSetTxt(el, '45%'), true);
  assert.ok(el.firstChild === t0, '连续更新仍是同一个节点');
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
  el.childNodes = [];
  api.zuRcTopSetTxt(el, '2');
  assert.equal(el.innerHTML, '2');
  el.childNodes = [new TEl('b')];
  el.childNodes[0].parentNode = el;
  assert.equal(api.zuRcTopSetTxt(el, 'x'), true, '子节点是元素：退回 textContent');
  assert.equal(el.innerHTML, 'x');
  el.childNodes = [text('a'), text('b')];
  el.childNodes.forEach(n => { n.parentNode = el; });
  assert.equal(el.textContent, 'ab');
  assert.equal(api.zuRcTopSetTxt(el, 'ab'), false, '两个文字节点拼出的同串：没有变化');
  assert.equal(api.zuRcTopSetTxt(el, 'ac'), true, '两个文字节点：退回 textContent');
  assert.equal(el.childNodes.length, 1);
  assert.equal(el.innerHTML, 'ac');
});
