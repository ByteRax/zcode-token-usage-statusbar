'use strict';
/* v757「已挂载内容不换节点」的各写入点（specs/perf-lag-reduction.md 规则 35）。
 * 宿主主区域容器里每插入一个节点（纯文字也算），Blink 就把整棵主区域判为需重算样式；这里锁住插件自己在该容器内的
 * 写入点都已改成原地更新（树同步 / 文字节点 nodeValue / 属性），以及三条配套契约：
 *   ① 条面 render 走树同步：聚焦的格还在就不搬焦点（搬焦点那套会先把焦点态 tooltip 的宿主置空）；节点确实被摘除、
 *      或同步不了退回整写时才搬；折叠标注（12 分片溢出对账段管的三个 data-zu-*）不被同步收回。
 *   ② 用 JS 属性缓存 DOM 状态的地方，缓存条件对得上真实 DOM（速度格 aria-label）。
 *   ③ 窄宽探针挂进常驻容器 probeHost，不再挂 bar.parentElement，也不直接挂 body；随实例创建 / 销毁，旧代自清。
 * 行为用例把 01 分片的真实原语与被测函数切片放进同一个沙箱（迷你 DOM），另跑一遍不带原语的上下文锁回退路径
 * （切片沙箱 / 解析不了 HTML 的桩环境）。真实 DOM 上的端到端见 tests/overlay-dom-sync-browser.test.cjs。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { sliceOverlay, readOverlayPart } = require('./helpers/overlay-extract.cjs');
const { TEl, text, load, ser, makeDocument, setFocusSink } = require('./helpers/mini-dom.cjs');

const F = {
  p00: 'src/overlay/00-boot-state-i18n.js',
  p01: 'src/overlay/01-git-and-doc-tooltips.js',
  p05r: 'src/overlay/05-status-rotator-runtime.js',
  p05t: 'src/overlay/05-resmon-tooltip.js',
  p06: 'src/overlay/06-instance-dom-and-styles.js',
  p07: 'src/overlay/07-instance-render-and-tips.js',
  p08: 'src/overlay/08-instance-bridge-and-subrate.js',
  p11: 'src/overlay/11-instance-toolbar-chips.js',
  p12: 'src/overlay/12-instance-mount-and-boot.js',
};
const HELPERS = sliceOverlay('  function zuHtmlSame(el, s) {', '  function subTipDocOver(e) {', { file: F.p01 });
const zh = a => a;   // L(中文, 英文)

/* 带真实原语的沙箱；prims=false 时上下文里没有 01 分片（切片沙箱 / 旧构建的回退路径） */
function sandbox({ prims = true, extra = {} } = {}) {
  const ctx = vm.createContext(Object.assign({}, extra));
  if (prims) vm.runInContext(HELPERS, ctx);
  return ctx;
}
const CHIP = (key, value) => '<span tabindex="0" class="it" data-zu-key="' + key + '">' +
  '<svg class="ico" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="v">' + value + '</span></span>';
const SEP = '<span class="sep"></span>';
const barHtml = pairs => pairs.map(p => CHIP(p[0], p[1])).join(SEP);
const FROM3 = barHtml([['speed', '12'], ['turn', '34'], ['win', '56']]);
const TO3 = barHtml([['speed', '13'], ['turn', '35'], ['win', '57']]);

/* ---------- ① 条面 render 的重建段 ---------- */
const RENDER_BLOCK = sliceOverlay('      var focusedIndex = -1;', '      liveEl = main.querySelector(".zu-live");', { file: F.p08 });
const KEEP_ATTR = sliceOverlay('    function zuBarKeepAttr(n) {', '    function render(d) {', { file: F.p08 });
function renderEnv({ from = FROM3, to = TO3, prims = true, focusKey = null, tipFor = null, noParse = false, breakMorph = false, decorate = null,
  cardMode = true, curDisplay = 'flex' }) {
  const { doc, rootEl } = makeDocument();
  const main = new TEl('span');
  rootEl.appendChild(main);   // 连着文档：isConnected 为真（与真实条面一致）
  load(main, from);
  const nodes = [...main.childNodes];
  const chips = main.querySelectorAll('.it');
  if (decorate) decorate(main);
  const focusCalls = [];
  setFocusSink({ doc, calls: focusCalls });   // 每个节点（含整写后新建的）的 focus() 都记到同一处
  let focused = null;
  if (focusKey) {
    focused = chips.find(c => c.getAttribute('data-zu-key') === focusKey);
    assert.ok(focused, '夹具：要聚焦的格存在');
    doc.activeElement = focused;
    if (tipFor === 'focused') tipFor = focused;   // 焦点打开的 tooltip：tipFor === document.activeElement
  }
  const ctx = sandbox({ prims, extra: { document: doc, main, h: { s: to, tips: [] }, lastHtml: from, tipFor, restoringFocus: false,
    foldDirty: false, trackOvPending: false, trackDirty: false, cardMode, curDisplay, barRebuildSeq: 3 } });
  if (prims) vm.runInContext(KEEP_ATTR, ctx);
  if (noParse) ctx.document.createElement = () => ({ childNodes: [], set innerHTML(v) { /* 不解析 */ } });
  if (breakMorph) ctx.zuDomMorph = () => { throw new Error('stub: morph exploded'); };
  vm.runInContext(RENDER_BLOCK, ctx);
  return { ctx, main, doc, focusCalls, focused, nodes, chips, after: main.querySelectorAll('.it') };
}

test('render：内容变化走树同步——格、分隔符、图标、数值文字节点都还是原来那个，只改文字', () => {
  const e = renderEnv({});
  assert.equal(e.main.innerHTMLSets, 0, '没有整写');
  assert.equal(e.main.childNodes.length, e.nodes.length, '格与分隔符一个不少');
  for (let i = 0; i < e.nodes.length; i++) assert.ok(e.main.childNodes[i] === e.nodes[i], `第 ${i} 个顶层节点身份不变`);
  const turn = e.chips[1], svg = turn.childNodes[0], val = turn.childNodes[1], valText = val.childNodes[0];
  assert.ok(e.after[1] === turn, '令牌格还是原来那个节点');
  assert.ok(turn.childNodes[0] === svg, '图标 svg 身份不变');
  assert.ok(turn.childNodes[1] === val, '数值 span 身份不变');
  assert.ok(val.childNodes[0] === valText, '数值文字节点身份不变');
  assert.equal(valText.data, '35', '数值原地改');
  assert.equal(e.main.innerHTML, ser(TO3), '结果与整写同形');
  assert.equal(e.ctx.lastHtml, TO3, '内容签名已更新');
  assert.equal(e.ctx.foldDirty, true, '折叠对账段置脏');
  assert.equal(e.ctx.barRebuildSeq, 4, '重建序号 +1');
  assert.equal(e.ctx.trackOvPending, true, '内嵌形态记溢出欠账');
  assert.equal(e.after[1].__tip, null, '__tip 照常按本次渲染重挂');
});

test('render：格的增删——新格搬入、消失的格摘除，对得上的格不动', () => {
  /* 末尾新增一格：公共前缀覆盖全部旧节点，一个不换 */
  const tail = renderEnv({ to: TO3 + SEP + CHIP('system', '远端') });
  assert.equal(tail.main.innerHTMLSets, 0);
  assert.equal(tail.main.childNodes.length, tail.nodes.length + 2, '多出一格与一个分隔符');
  for (let i = 0; i < tail.nodes.length; i++) assert.ok(tail.main.childNodes[i] === tail.nodes[i], `原有第 ${i} 个节点身份不变`);
  assert.equal(tail.main.innerHTML, ser(TO3 + SEP + CHIP('system', '远端')));
  /* 中间消失一格：首尾的格与它们之间那个分隔符留着 */
  const mid = renderEnv({ to: barHtml([['speed', '13'], ['win', '57']]) });
  assert.ok(mid.after[0] === mid.chips[0] && mid.after[1] === mid.chips[2], '速度格与会话格还是原来那两个节点');
  assert.ok(mid.chips[1].parentNode === null, '令牌格被摘除');
  assert.equal(mid.main.childNodes.length, 3, '格 + 分隔符 + 格：消失的格连同它前面的分隔符一起摘除');
  assert.ok(mid.main.childNodes[1] === mid.nodes[1], '留下的是原来第一个分隔符');
  assert.equal(mid.main.innerHTML, ser(barHtml([['speed', '13'], ['win', '57']])));
  /* 最前新增一格：公共后缀按 data-zu-key 把原有节点全部配上（含被新格挤到后面的速度格），只在前面搬入两枚新节点 */
  const head = renderEnv({ to: barHtml([['system', '远端'], ['speed', '13'], ['turn', '35'], ['win', '57']]) });
  assert.equal(head.main.innerHTMLSets, 0);
  assert.equal(head.main.childNodes.length, head.nodes.length + 2);
  assert.equal(head.after[0].getAttribute('data-zu-key'), 'system');
  for (let i = 0; i < head.nodes.length; i++) assert.ok(head.main.childNodes[i + 2] === head.nodes[i], `原有第 ${i} 个节点身份不变（整体后移两位）`);
  assert.ok(head.after[1] === head.chips[0] && head.after[2] === head.chips[1] && head.after[3] === head.chips[2], '三枚原有格都留着');
  assert.equal(head.main.innerHTML, ser(barHtml([['system', '远端'], ['speed', '13'], ['turn', '35'], ['win', '57']])));
  /* 两枚新格夹在中间：中段整体换，前缀后缀各留一格 */
  const mid2 = renderEnv({ to: barHtml([['speed', '13'], ['system', '远端'], ['system', '未同步'], ['win', '57']]) });
  assert.ok(mid2.after[0] === mid2.chips[0] && mid2.after[3] === mid2.chips[2], '首尾的格留着');
  assert.ok(mid2.chips[1].parentNode === null, '中间的令牌格被摘除');
  assert.equal(mid2.main.innerHTML, ser(barHtml([['speed', '13'], ['system', '远端'], ['system', '未同步'], ['win', '57']])));
});

test('render：聚焦的格还在——不搬焦点、不动焦点态 tooltip 的宿主', () => {
  const e = renderEnv({ focusKey: 'win', tipFor: 'focused' });
  assert.equal(e.focusCalls.length, 0, '没有对已聚焦的节点再 focus（不派发 focusin，也就不需要重开 tooltip）');
  assert.ok(e.doc.activeElement === e.focused, '焦点还在原来的节点上');
  assert.equal(e.ctx.tipFor, e.focused, '焦点态 tooltip 的宿主没有被置空');
  assert.equal(e.ctx.restoringFocus, false);
});

test('render：聚焦的格被内容变化摘除、tooltip 是焦点打开的——焦点搬到同位的格，宿主先置空等 focusin 重开', () => {
  const e = renderEnv({ focusKey: 'turn', tipFor: 'focused', to: barHtml([['speed', '13'], ['win', '57']]) });
  assert.ok(e.focused.parentNode === null, '聚焦的格已被摘除');
  assert.equal(e.focusCalls.length, 1, '恰好搬一次焦点');
  assert.ok(e.focusCalls[0] === e.after[1], '搬到现在同一位置（下标 1）的格');
  assert.ok(e.doc.activeElement === e.after[1]);
  assert.equal(e.ctx.tipFor, null, '焦点态 tooltip 的宿主已置空（真实环境里 focusin 会重开）');
  assert.equal(e.ctx.restoringFocus, false, '搬焦点期间标志已复位');
});

test('render：聚焦的格被摘除、tooltip 不是焦点打开的——搬焦点，tooltip 宿主原样留着', () => {
  const other = new TEl('span');
  const e = renderEnv({ focusKey: 'turn', tipFor: other, to: barHtml([['speed', '13'], ['win', '57']]) });
  assert.equal(e.focusCalls.length, 1);
  assert.ok(e.focusCalls[0] === e.after[1]);
  assert.equal(e.ctx.tipFor, other, '非焦点态 tooltip 的宿主：搬焦点前后都是它');
  assert.equal(e.ctx.restoringFocus, false);
});

test('render：聚焦的是最后一格且它被摘除——没有同位的格可搬，不抛错', () => {
  const e = renderEnv({ focusKey: 'win', from: barHtml([['speed', '12'], ['win', '56']]), to: barHtml([['speed', '13']]) });
  assert.ok(e.focused.parentNode === null);
  assert.equal(e.focusCalls.length, 0, '下标 1 已无格：不搬（真实环境里浏览器自己让焦点回落）');
  assert.equal(e.ctx.foldDirty, true);
});

test('render：同步不了（桩环境解析不出节点）→ 退回整写，聚焦节点被换掉时照旧搬焦点', () => {
  const e = renderEnv({ focusKey: 'win', noParse: true });
  assert.equal(e.main.innerHTMLSets, 1, '恰好整写一次');
  assert.ok(e.focused.parentNode === null, '整写后旧节点被换掉');
  assert.equal(e.focusCalls.length, 1, '搬一次焦点');
  assert.ok(e.focusCalls[0] === e.after[2], '搬到同位的新节点');
  assert.equal(e.main.innerHTML, ser(TO3));
  assert.equal(e.ctx.foldDirty, true);
});

test('render：树同步抛错——不外泄，退回整写', () => {
  const e = renderEnv({ breakMorph: true });
  assert.equal(e.main.innerHTMLSets, 1, '整写一次');
  assert.equal(e.main.innerHTML, ser(TO3), '最终内容与新串一致');
  assert.equal(e.ctx.lastHtml, TO3);
});

test('render：切片沙箱没有 01 分片（zuDomMorph 未定义）→ 整写 + 搬焦点，与 v745 行为一致', () => {
  const e = renderEnv({ focusKey: 'turn', prims: false });
  assert.equal(e.main.innerHTMLSets, 1, '整写一次');
  assert.ok(e.focused.parentNode === null);
  assert.equal(e.focusCalls.length, 1);
  assert.ok(e.focusCalls[0] === e.after[1]);
});

test('render：折叠标注跨内容同步保留，别的外部属性收回', () => {
  const e = renderEnv({ decorate: main => {
    const chips = main.querySelectorAll('.it');
    chips[0].setAttribute('data-zu-folded', '1');
    chips[0].setAttribute('data-zu-speed-min', '1');
    chips[0].setAttribute('data-zu-endlead', '1');
    chips[0].setAttribute('aria-describedby', 'zu-tip');
    chips[1].setAttribute('data-zu-folded', '0');
    main.childNodes[1].setAttribute('data-zu-folded', '1');   // 分隔符
    chips[0].childNodes[0].setAttribute('data-zu-folded', '1');            // 深一层：图标 svg
    chips[0].childNodes[0].childNodes[0].setAttribute('data-zu-endlead', '1');   // 再深一层：path
  } });
  const speed = e.after[0];
  assert.ok(speed === e.chips[0], '折叠的格还是原来那个节点');
  assert.equal(speed.getAttribute('data-zu-folded'), '1', '折叠标注留着');
  assert.equal(speed.getAttribute('data-zu-speed-min'), '1');
  assert.equal(speed.getAttribute('data-zu-endlead'), '1');
  assert.equal(speed.hasAttribute('aria-describedby'), false, '不在保留名单里的外部属性收回（与整写一致）');
  assert.equal(e.after[1].getAttribute('data-zu-folded'), '0');
  assert.equal(e.main.childNodes[1].getAttribute('data-zu-folded'), '1', '分隔符上的折叠标注也留着');
  assert.equal(speed.childNodes[0].getAttribute('data-zu-folded'), '1', '深一层（图标 svg）的保留名单一路传下去');
  assert.equal(speed.childNodes[0].childNodes[0].getAttribute('data-zu-endlead'), '1', '再深一层（path）也是');
  assert.equal(e.ctx.foldDirty, true, '对账段照旧置脏重算');
});

test('render：几何置脏——可见的内嵌条只记溢出欠账；条隐藏、或药丸 / 悬浮形态才置脏全量几何段', () => {
  const shown = renderEnv({});
  assert.equal(shown.ctx.trackDirty, false, '可见的内嵌条：纯内容变化不走全量几何段');
  assert.equal(shown.ctx.trackOvPending, true, '只记溢出欠账');
  const hidden = renderEnv({ curDisplay: 'none' });
  assert.equal(hidden.ctx.trackDirty, true, '条隐藏时内容变化保留全量几何段（复显靠它重判显隐）');
  assert.equal(hidden.ctx.trackOvPending, true);
  const floating = renderEnv({ cardMode: false, curDisplay: 'none' });
  assert.equal(floating.ctx.trackDirty, true, '药丸 / 悬浮形态：条随内容定宽，置脏走逐帧几何段');
  assert.equal(floating.ctx.trackOvPending, false, '非内嵌形态不记溢出欠账');
  assert.equal(renderEnv({ cardMode: false }).ctx.trackDirty, true, '药丸 / 悬浮形态可见时同样置脏');
  assert.equal(renderEnv({ from: FROM3, to: FROM3 }).ctx.trackDirty, false, '内容没变：不置脏');
});

/* render 的 tooltip 接管段（重建段之后、增强器之前）：条面内容变化时正在悬停 / 聚焦的格怎么办 */
const TAKEOVER = sliceOverlay('      if (tipFor) {\n        var nu = tipFor === moreButton ? moreButton : null;', '      /* 统计图随快照对账；焦点留在图表时', { file: F.p08 });
function takeoverEnv(tipFor, els, { activeElement = null, point = null, rect = null } = {}) {
  const tip = new TEl('div');
  tip.setAttribute('id', 'zu-tip');
  if (rect) tip.getBoundingClientRect = () => rect;
  const calls = { draw: [], pos: [], hide: [] };
  const ctx = vm.createContext({ tipFor, moreButton: null, main: new TEl('span'), els, tip, document: { activeElement },
    state: { theme: 'default' }, lastPt: { x: point ? point.x : -1, y: point ? point.y : -1 },
    drawTip: (el, ...rest) => calls.draw.push([el, ...rest]), positionTip: (el, ...rest) => calls.pos.push([el, ...rest]),
    hideTip: (force, cause) => calls.hide.push([force, cause]) });
  vm.runInContext(TAKEOVER, ctx);
  return { ctx, calls };
}

test('render 的 tooltip 接管段：条目数没变时接管到的就是原来那个节点；条目数变了不按陈旧下标接管别的格', () => {
  const a = new TEl('span'), b = new TEl('span'), c = new TEl('span'), d = new TEl('span');
  [a, b, c, d].forEach((x, i) => x.setAttribute('data-zu-key', 'k' + i));
  b.__tip = 'tip-b'; b.__idx = 1; b.__n = 3;
  c.__tip = 'tip-c'; c.__idx = 2; c.__n = 3;
  d.__tip = 'tip-d'; d.__idx = 3; d.__n = 3;
  /* 条目数没变：悬停的是 b（下标 1）——接管到 b 自己，只重新定位（不重画，免得数字每拍闪） */
  const same = takeoverEnv(b, [a, b, c]);
  assert.equal(same.calls.draw.length, 0, '鼠标悬停（非焦点）不重画');
  assert.equal(same.calls.pos.length, 1);
  assert.ok(same.calls.pos[0][0] === b, '接管到的是原来那个节点');
  assert.equal(same.calls.hide.length, 0);
  assert.equal(same.ctx.tipFor, b);
  assert.equal(b.getAttribute('aria-describedby'), 'zu-tip', '无障碍关系重新挂上');
  assert.equal(b.__n, 3);
  /* 键盘焦点在格上：内容跟手重画 */
  const focused = takeoverEnv(b, [a, b, c], { activeElement: b });
  assert.equal(focused.calls.draw.length, 1, '焦点在格上：重画');
  assert.ok(focused.calls.draw[0][0] === b);
  /* 条目数变了（b 前面多了一格）：b 还在、下标却变了——校验不过，不按陈旧下标接管下标 1 上的另一格 d */
  const grown = takeoverEnv(b, [a, d, b, c]);
  assert.equal(grown.calls.draw.length, 0, '不重画别的格');
  assert.equal(grown.calls.pos.length, 0, '也不拿别的格去定位');
  assert.deepEqual(grown.calls.hide, [[false, 'render-orphan']], '接管失败：交给 hideTip 的总闸按指针位置决定去留');
  assert.equal(d.hasAttribute('aria-describedby'), false, '没往别的格上挂 aria-describedby');
  assert.equal(grown.ctx.tipFor, b, '接管失败时宿主引用不动');
  /* 条目数变了、但键盘焦点仍在格上、且指针恰停在 tooltip 覆盖区内：保留旧内容原地显示（不重画），指针一动再重判该显示什么 */
  const inside = takeoverEnv(b, [a, d, b, c], { point: { x: 10, y: 10 }, rect: { left: 0, right: 100, top: 0, bottom: 100 } });
  assert.equal(inside.calls.hide.length, 0, '不收');
  assert.equal(inside.calls.draw.length, 0, '不重画');
  assert.equal(inside.calls.pos.length, 1, '只重新定位');
  assert.ok(inside.calls.pos[0][0] === b, '定位的还是原来那个节点');
  /* 指针在覆盖区外：收起 */
  const outside = takeoverEnv(b, [a, d, b, c], { point: { x: 500, y: 500 }, rect: { left: 0, right: 100, top: 0, bottom: 100 } });
  assert.deepEqual(outside.calls.hide, [[false, 'render-orphan']]);
});

test('render：内容没变（同签名）不进重建段', () => {
  const e = renderEnv({ from: FROM3, to: FROM3 });
  assert.equal(e.ctx.foldDirty, false, '没有置脏');
  assert.equal(e.ctx.barRebuildSeq, 3, '重建序号不变');
  assert.equal(e.main.innerHTMLSets, 0);
  assert.equal(e.main.innerHTMLSets + e.main.inserts + e.main.removes, 0, '零写入零增删');
});

test('接线锁：条面 render 与速度格', () => {
  const s08 = readOverlayPart('08-instance-bridge-and-subrate.js');
  const render = sliceOverlay('    function render(d) {', '    /* ---------- 自绘 tooltip', { file: F.p08 });
  assert.match(render, /var barMorphed = false;\s*if \(typeof zuDomMorph === "function"\) \{ try \{ barMorphed = zuDomMorph\(main, h\.s, zuBarKeepAttr\); \} catch \(e\) \{ barMorphed = false; \} \}\s*if \(!barMorphed\) main\.innerHTML = h\.s;\s*foldDirty = true;/,
    '条面内容变化：树同步（带折叠标注保留名单），同步不了才整写；同步抛错不外泄');
  assert.doesNotMatch(render, /\n\s*main\.innerHTML = h\.s;/, '不再无条件整写');
  assert.match(render, /var focusedChip = focusedIndex >= 0 \? main\.querySelectorAll\("\.it"\)\[focusedIndex\] : null;/, '同步前记下聚焦的节点本身');
  assert.match(render, /if \(didRebuild && focusedIndex >= 0\) \{[\s\S]*?var focusNodeKept = !!\(focusedChip && focusedChip\.parentNode === main && focusedChip\.isConnected !== false\);\s*if \(!focusNodeKept\) \{\s*var nextFocus = els\[focusedIndex\];/,
    '节点还在就不搬焦点；被摘除 / 整写换掉才走原来的搬焦点');
  assert.match(render, /if \(!restoreFocusTip && previousTip\) tipFor = previousTip;\s*\}\s*\}/, '搬焦点段的尾部（非焦点态 tooltip 的宿主还原）仍在分支内');
  /* v779/v784（issue 903）：保留名单扩为「三个折叠标注恒保＋style 仅行态保」——行态格上的
   * style.order（胶囊分界侧别）/合并内联不能被 morph 对齐掉；非行态不保 style（防行时代内联泄漏） */
  assert.match(KEEP_ATTR, /if \(n === "data-zu-folded" \|\| n === "data-zu-endlead" \|\| n === "data-zu-speed-min"\) return true;\s*return n === "style" && typeof csMode !== "undefined" && csMode;/, '保留名单＝三个标注恒保＋style 仅行态保（typeof 守卫兼容 VM 切片沙箱）');
  /* updateLive 相位切换：整格重写改树同步 */
  const phase = sliceOverlay('if (phaseSig !== livePhaseCur) {', 'liveEl = liveCell.querySelector(".zu-live");', { file: F.p08 });
  assert.match(phase, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(liveCell, cellHtml\);\s*else liveCell\.innerHTML = cellHtml;/, '相位切换走 zuHtmlSync');
  assert.doesNotMatch(s08, /liveCell\.innerHTML = zuSpeedIconHtml\(view\)/, '不再 innerHTML 拆掉整格重建');
  /* 会话流里的三个小速率 chip */
  const chipWrite = /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(chip, '<span class="' \+ bandCls \+ '">' \+ ttEsc\(txt\) \+ "<\/span>"\);\s*else chip\.innerHTML = '<span class="' \+ bandCls \+ '">' \+ ttEsc\(txt\) \+ "<\/span>";/g;
  assert.equal((s08.match(chipWrite) || []).length, 3, '.zu-subrate / .zu-wfrun / .zu-substat 三处内容刷新都走树同步');
  assert.equal((s08.match(/\n\s*chip\.innerHTML = '<span class="' \+ bandCls/g) || []).length, 1, '独占一行的整写只剩首建 1 处');
  assert.equal((s08.match(/else chip\.innerHTML = '<span class="' \+ bandCls/g) || []).length, 3, '另 3 处是切片沙箱的回退');
});

/* updateLive 的相位切换（真 updateLive 切片 + 07 的相位签名助手 + 01 的真实原语 + 迷你 DOM）：图标与面同拍换形态 */
const SPD_HELPERS = sliceOverlay('    /* ---------- 速度格稳定占位：展示模型 ----------', '    function zuSpeedFaceHtml(view, autoWidth) {', { file: F.p07 });
const UPDATE_LIVE = sliceOverlay('    function updateLive() {', '    var ZU_HB_FAST_MS =', { file: F.p08 }) + '\nupdateLive;';
function liveEnv(prims, views, opts) {
  opts = opts || {};
  const { doc, rootEl } = makeDocument();
  const cell = new TEl('span');
  cell.classList.add('it', 'zu-speed');
  cell.setAttribute('data-zu-key', 'speed');
  cell.setAttribute('tabindex', '0');
  cell.setAttribute('aria-label', '生成速度 Agent ×2');
  cell.setAttribute('data-zu-full', 'Agent ×2 · 估 100.0 t/s');
  rootEl.appendChild(cell);
  load(cell, '<svg class="ico"><i data-cnt="1"></i></svg><span class="zu-live dim"><span class="zu-sp-label">Agent</span><span class="zu-sp-val">1</span></span>');
  const liveEl = cell.querySelector('.zu-live');
  liveEl.__zuSpLabel = 'Agent';   // 上一拍留下的标签缓存（管「标签变了才播 120ms 过渡」）
  const st = { vi: 0 };
  const ctx = sandbox({ prims, extra: { document: doc, L: zh, Date: { now: () => 5000 }, state: { rateLine: true, theme: 'default', data: {} }, lastView: null,
    bridge: { turnId: 'turn_x', timer: null, handle: { dead: false, charsPerToken: 2, tracker: { get: () => ({ complete: false }) } } },
    sideHandleValid: () => true, bridgeDetach() {}, subRateTick() {}, subRunningList: () => [], synthesizeBackgroundStats: s => s,
    renderSubAgentRows() {}, renderWorkflowCards() {}, renderRunningSubagentItems() {}, subRate: { sum: null },
    zuBarSpeedView: () => views[Math.min(st.vi, views.length - 1)],
    zuSpeedFaceHtml: opts.face || (v => '<span class="zu-sp-label">Agent</span><span class="zu-sp-val">' + v.activeCount + '</span>'),
    zuSpeedIconHtml: v => '<svg class="ico"><i data-cnt="' + v.activeCount + '"></i></svg>',
    zuSpeedCellSync: () => {}, buildLiveTip: () => 'TIP', drawTip() {}, syncTpsChip() {},
    liveKindCur: 'live', livePhaseCur: 'tool', liveStatsCur: null, liveTextCur: '', liveIconCur: '', liveEl, tipFor: new TEl('span'), render() {} } });
  vm.runInContext(SPD_HELPERS + '\n' + UPDATE_LIVE, ctx);
  return { ctx, cell, liveEl, st };
}

test('updateLive 相位切换：格元素自身的属性不动，图标与面同拍换成新形态，标签过渡缓存复位', () => {
  const views = [
    { cls: 'dim', text: 'Agent ×2 · 估 100.0 t/s', phase: 'tool', kind: 'subagent', activeCount: 2 },
    { cls: 'dim', text: 'Agent ×3 · 估 150.0 t/s', phase: 'tool', kind: 'subagent', activeCount: 3 },
  ];
  const e = liveEnv(true, views);
  const svg = e.cell.childNodes[0], cnt = svg.childNodes[0], live = e.cell.childNodes[1];
  const label = live.childNodes[0], val = live.childNodes[1], valText = val.childNodes[0];
  e.ctx.updateLive();   // 签名 bots#2 ≠ tool：整格换形态
  assert.equal(e.cell.childNodes[0] === svg && e.cell.childNodes[1] === live, true, '图标 svg 外壳与面 span 还是原来那两个节点');
  assert.equal(cnt.getAttribute('data-cnt'), '2', '图标里的角标原地改');
  assert.equal(valText.data, '2', '数值文字节点原地改');
  assert.equal(e.cell.innerHTMLSets, 0, '没有整写');
  assert.equal(e.ctx.livePhaseCur, 'bots#2');
  assert.ok(e.ctx.liveEl === live, 'liveEl 重新查到的还是同一个节点');
  assert.equal(live.__zuSpLabel, null, '相位切换后标签过渡缓存复位：下一次面写入不拿旧标签去比、不播过渡');
  assert.equal(e.cell.getAttribute('tabindex'), '0', '格自身的 tabindex 不动');
  assert.equal(e.cell.getAttribute('aria-label'), '生成速度 Agent ×2', '格自身的 aria-label 不被同步碰掉（由 zuSpeedCellSync 管）');
  assert.equal(e.cell.getAttribute('data-zu-full'), 'Agent ×2 · 估 100.0 t/s');
  assert.equal(e.cell.getAttribute('data-zu-key'), 'speed');
  assert.equal(e.cell.__tip, 'TIP', '__tip 照常重挂');
  live.__zuSpLabel = 'Agent';
  e.st.vi = 1;
  e.ctx.updateLive();   // 同相位个数 2→3：再换一次
  assert.equal(cnt.getAttribute('data-cnt'), '3');
  assert.equal(valText.data, '3');
  assert.equal(live.__zuSpLabel, null);
  assert.equal(e.cell.innerHTMLSets, 0);
  const f = liveEnv(false, views);
  const fcell = f.cell;
  const fLiveOld = f.liveEl;
  f.ctx.updateLive();
  assert.equal(fcell.innerHTMLSets, 1, '切片沙箱没有 01 分片：回退整写一次');
  assert.equal(fcell.querySelector('[data-cnt]').getAttribute('data-cnt'), '2');
  assert.ok(f.ctx.liveEl !== fLiveOld, '回退整写把面节点换掉了：liveEl 必须重新查');
  assert.ok(f.ctx.liveEl === fcell.querySelector('.zu-live'), '回退整写后 liveEl 指向格子里现在的那个面节点——不重新查就会一直往已脱离的旧节点里写');
  assert.equal(f.ctx.liveEl.__zuSpLabel, null, '回退路径同样复位');
});

test('updateLive 同相位：标签文字变了才播 120ms 过渡——数值变不播、相位切换后的第一次面写入不播', () => {
  const face = v => '<span class="zu-sp-label">' + v.label + '</span><span class="zu-sp-val">' + v.val + '</span>';
  const view = (label, val) => ({ cls: 'dim', text: 'Agent ×2 · 估 ' + val + ' t/s', phase: 'tool', kind: 'subagent', activeCount: 2, label, val });
  const list = [view('Agent', '100'), view('运行', '110'), view('运行', '120'), view('思考', '130'), view('思考', '140')];
  const e = liveEnv(true, list, { face });
  const live = e.cell.querySelector('.zu-live');
  const anims = [];
  live.querySelector('.zu-sp-label').animate = (frames, ms) => { anims.push([frames.map(f => f.opacity), ms]); return {}; };
  e.ctx.updateLive();   // 相位切换（签名 bots#2 ≠ tool）：整格走树同步、标签缓存复位；这一拍不经过渡分支
  const lab = live.querySelector('.zu-sp-label');
  assert.ok(lab === live.childNodes[0], '前提：同步后标签 span 还是原来那个节点（animate 桩还在它身上）');
  assert.equal(lab.firstChild.data, 'Agent');
  assert.equal(anims.length, 0);
  assert.equal(live.__zuSpLabel, null);
  e.st.vi = 1; e.ctx.updateLive();   // 同相位，标签 Agent → 运行：上一步刚复位、没有可比的旧标签，不播
  assert.equal(lab.firstChild.data, '运行');
  assert.equal(anims.length, 0, '相位切换后的第一次面写入不播过渡');
  assert.equal(live.__zuSpLabel, '运行', '标签缓存跟上');
  e.st.vi = 2; e.ctx.updateLive();   // 只有数值变：不播
  assert.equal(live.querySelector('.zu-sp-val').firstChild.data, '120');
  assert.equal(lab.firstChild.data, '运行');
  assert.equal(anims.length, 0, '数值走字不播过渡');
  e.st.vi = 3; e.ctx.updateLive();   // 标签 运行 → 思考：播一次
  assert.equal(lab.firstChild.data, '思考');
  assert.equal(anims.length, 1, '只播一次');
  /* 逐项比标量：frames 数组诞生在 VM 沙箱里，原型与测试文件的不同，deepStrictEqual 会判不等 */
  assert.equal(anims[0][0].map(String).join(','), '0.45,1', '关键帧是 0.45 → 1 的透明度');
  assert.equal(anims[0][1], 120, '时长 120ms');
  e.st.vi = 4; e.ctx.updateLive();   // 标签没变：不播
  assert.equal(live.querySelector('.zu-sp-val').firstChild.data, '140');
  assert.equal(anims.length, 1, '同标签的后续写入不播');
  assert.equal(e.cell.innerHTMLSets, 0, '全程没有整写');
  /* 切片沙箱没有 01 分片：回退整写（标签 span 每拍都是新节点，没有 animate 桩），标签缓存照样跟上 */
  const f = liveEnv(false, list, { face });
  f.ctx.updateLive();
  assert.equal(f.ctx.liveEl.__zuSpLabel, null);
  f.st.vi = 1; f.ctx.updateLive();
  assert.equal(f.ctx.liveEl.__zuSpLabel, '运行');
  f.st.vi = 3; f.ctx.updateLive();
  assert.equal(f.ctx.liveEl.__zuSpLabel, '思考');
});

/* ---------- ② 缓存条件对得上真实 DOM ---------- */
const CELL_SYNC = sliceOverlay('    function zuSpeedAria(full) {', '    function ttH(t) {', { file: F.p07 });
const cellSync = () => vm.runInNewContext(CELL_SYNC + '\nzuSpeedCellSync;', { L: zh });

test('zuSpeedCellSync：格节点被保留后 aria-label 可能已被条面同步改写——缓存命中也要对真实属性复核', () => {
  const sync = cellSync();
  const cell = new TEl('span');
  sync(cell, 'Think 12s', 'Think 12s');
  assert.equal(cell.getAttribute('aria-label'), '生成速度 Think 12s');
  assert.equal(cell.getAttribute('data-zu-full'), 'Think 12s');
  cell.setAttribute('aria-label', '生成速度 Tool 5s');   // 条面树同步把属性对齐到渲染时的展示态（格上的缓存仍是上一拍的值）
  sync(cell, 'Think 12s', 'Think 13s');                  // 展示态 A→B→A：缓存说「没变」，真实属性是 B
  assert.equal(cell.getAttribute('aria-label'), '生成速度 Think 12s', '属性被写回 A（只比缓存会漏写，属性停在 B）');
  assert.equal(cell.getAttribute('data-zu-full'), 'Think 13s', 'data-zu-full 每拍照常对齐');
  const attrSets = cell.attrSets;
  sync(cell, 'Think 12s', 'Think 13s');
  assert.equal(cell.attrSets, attrSets, '属性与缓存都一致时零写入');
  assert.match(readOverlayPart('07-instance-render-and-tips.js'),
    /cell\.__zuSpAria !== aria \|\| \(cell\.getAttribute && cell\.getAttribute\("aria-label"\) !== aria\)/, '缓存条件同时对真实属性');
});

/* ---------- 状态词轮播的三个「面」（宿主 loading 行） ---------- */
const ROT_HELPERS = sliceOverlay('  function chatLoadingLabelOf(row) {', '  function restoreChatLoadingRow(row) {', { file: F.p05r });
const ROT_WD = sliceOverlay('  function syncWorkDurationSurface(row, label, wantAppend, text) {', '  /* 实时速度段', { file: F.p05r });
const ROT_SID = sliceOverlay('  function rowPaneSid(row) {', '  function syncChatMountSurface(active, displayStr, tailPath, elapsedMs, ctx) {', { file: F.p05r });
const ROT_CM = sliceOverlay('  function syncChatMountSurface(active, displayStr, tailPath, elapsedMs, ctx) {', '  function restoreBarSpeedCell(mainEl) {', { file: F.p05r });
const ROT_RESTORE = sliceOverlay('  function restoreChatLoadingRow(row) {', '  /* 附加时长 span（label 后）', { file: F.p05r });
function rotEnv(prims) {
  const { doc, rootEl } = makeDocument();
  const html = new TEl('html');
  rootEl.appendChild(html);
  const body = new TEl('body');
  html.appendChild(body);
  doc.documentElement = html;
  doc.querySelectorAll = sel => rootEl.querySelectorAll(sel);
  const row = new TEl('div');
  row.setAttribute('data-testid', 'chat-loading');
  body.appendChild(row);
  const label = new TEl('span');
  label.classList.add('zcode-loading-label');
  const hostText = text('思考中');   // 宿主自己建的文字节点
  label.appendChild(hostText);
  row.appendChild(label);
  const clock = new TEl('span');
  clock.classList.add('font-mono');
  clock.appendChild(text('3s'));
  row.appendChild(clock);
  label.inserts = 0; label.removes = 0;   // 夹具布置阶段的不算
  const cfg = { enabled: true, labelSource: 'phrases', whaleTail: false, appendWorkDuration: true, appendLiveSpeed: true };
  const ctx = sandbox({ prims, extra: { document: doc, rotatorCfg: cfg, L: zh, tpsBand: () => ({ cls: 'ok' }),
    workDurationFullText: ms => '已用 ' + Math.round(ms / 1000) + ' 秒', restoreAllChatLoadingRows() { throw new Error('active 时不该走还原'); } } });
  vm.runInContext(ROT_HELPERS + '\n' + ROT_RESTORE + '\n' + ROT_WD + '\n' + ROT_SID + '\n' + ROT_CM, ctx);
  return { ctx, doc, row, label, clock, cfg, hostText, live: { subSlots: {}, mainSid: 's1', liveTps: 20 } };
}

test('轮播三个面：打字机换字 / 附加时长 / 实时速度都原地改文字节点，宿主的文字节点不被拆掉', () => {
  const e = rotEnv(true);
  e.ctx.syncChatMountSurface(true, '生成', '', 5000, e.live);
  assert.ok(e.label.childNodes[0] === e.hostText, '宿主的文字节点留着（此前第一次接管就把它换掉）');
  assert.equal(e.hostText.data, '生成');
  assert.equal(e.label.inserts + e.label.removes, 0, 'label 里没有增删节点');
  assert.equal(e.label.getAttribute('data-zu-host-label'), '思考中', '宿主文案快照');
  const elapsed = e.label.nextElementSibling;
  assert.equal(elapsed.getAttribute('class'), 'zu-rotator-elapsed', '附加时长 span 已挂');
  assert.equal(elapsed.textContent, '已用 5 秒');
  const spd = elapsed.nextElementSibling;
  assert.ok(spd.classList.contains('zu-rotator-speed'), '实时速度 span 已挂（浅色下另带 zu-light）');
  const inner = spd.childNodes[0], innerText = inner.childNodes[0];
  assert.equal(innerText.data, '20.0 t/s');
  const elapsedText = elapsed.childNodes[0];
  const spdMoves = spd.inserts + spd.removes;   // 首建时挂过一次内层 span：之后不该再增删
  e.ctx.syncChatMountSurface(true, '生成中', '', 6000, e.live);
  assert.ok(e.label.childNodes[0] === e.hostText, '打字机推进：还是同一个文字节点');
  assert.equal(e.hostText.data, '生成中');
  assert.equal(e.label.getAttribute('data-zu-last-text'), '生成中');
  assert.ok(elapsed.childNodes[0] === elapsedText, '附加时长：还是同一个文字节点');
  assert.equal(elapsedText.data, '已用 6 秒');
  assert.equal(e.label.inserts + e.label.removes, 0, '整个过程 label 里零增删');
  assert.equal(elapsed.inserts + elapsed.removes, 0);
  e.live.liveTps = 33;
  e.row.__zuRotSpeed = null;   // 越过「每行至多 1 次写/秒」的节流
  e.ctx.syncChatMountSurface(true, '生成中', '', 6000, e.live);
  assert.ok(spd.childNodes[0] === inner, '实时速度：内层 span 不换');
  assert.ok(inner.childNodes[0] === innerText, '实时速度：文字节点不换');
  assert.equal(innerText.data, '33.0 t/s');
  assert.equal(spd.inserts + spd.removes, spdMoves, '速率跳变后内层 span 没有再增删');
  assert.equal(spd.innerHTMLSets, 0, '没有整写');
  assert.equal(e.clock.style.display, 'none', 'phrases 模式下宿主自带耗时格照旧隐藏');
});

test('轮播：宿主中途经同一个文字节点改写文案——现在能被识别并重新快照（此前改动落在已脱离的节点上）', () => {
  const e = rotEnv(true);
  e.ctx.syncChatMountSurface(true, '生成', '', 1000, e.live);
  e.hostText.data = '宿主新文案';   // 宿主自己更新了它的文字节点
  e.ctx.syncChatMountSurface(true, '生成中', '', 2000, e.live);
  assert.equal(e.label.getAttribute('data-zu-host-label'), '宿主新文案', '重新快照');
  assert.equal(e.hostText.data, '生成中', '文案随即写回轮播词');
  assert.ok(e.label.childNodes[0] === e.hostText);
});

test('轮播：labelSource=host——只跟踪宿主文案，不跟宿主抢文字节点，也不附加时长 / 速度', () => {
  const e = rotEnv(true);
  e.cfg.labelSource = 'host';
  e.cfg.appendWorkDuration = false;
  e.cfg.appendLiveSpeed = false;
  e.ctx.syncChatMountSurface(true, '轮播词', '', 1000, e.live);
  assert.ok(e.label.childNodes[0] === e.hostText, 'host 模式不写 label');
  assert.equal(e.hostText.data, '思考中');
  e.hostText.data = '宿主第二版';
  e.ctx.syncChatMountSurface(true, '轮播词', '', 2000, e.live);
  assert.equal(e.hostText.data, '宿主第二版', '宿主改写后保持宿主的文案');
  assert.equal(e.label.getAttribute('data-zu-host-label'), '宿主第二版');
  assert.equal(e.row.querySelectorAll('.zu-rotator-elapsed').length, 0, 'host 模式不附加时长');
  assert.equal(e.row.querySelectorAll('.zu-rotator-speed').length, 0);
});

test('轮播：phrases → host 中途切换——把宿主文案写回 label 时不拆宿主的文字节点', () => {
  const e = rotEnv(true);
  e.ctx.syncChatMountSurface(true, '生成中', '', 1000, e.live);
  assert.equal(e.hostText.data, '生成中');
  e.cfg.labelSource = 'host';
  e.cfg.appendWorkDuration = false;
  e.cfg.appendLiveSpeed = false;
  e.ctx.syncChatMountSurface(true, '轮播词已不管', '', 2000, e.live);
  assert.equal(e.hostText.data, '思考中', '切回 host：写回宿主文案快照');
  assert.ok(e.label.childNodes[0] === e.hostText, '写回的还是原来那个文字节点（宿主仍认得它，之后再改写还走得通）');
  assert.equal(e.label.childNodes.length, 1);
  assert.equal(e.label.inserts + e.label.removes, 0, 'label 里零增删');
  assert.equal(e.row.querySelectorAll('.zu-rotator-elapsed, .zu-rotator-speed').length, 0, 'host 模式：附加时长 / 速度随对账摘除');
  e.hostText.data = '宿主第二版';   // 宿主经同一个节点改写
  e.ctx.syncChatMountSurface(true, 'x', '', 3000, e.live);
  assert.equal(e.label.getAttribute('data-zu-host-label'), '宿主第二版', '宿主的改写仍能被识别并重新快照');
  assert.equal(e.hostText.data, '宿主第二版');
});

test('轮播：还原（关闭开关 / 本轮结束）——写回宿主文案时还是原来那个文字节点，附加的 span 一并摘除', () => {
  const e = rotEnv(true);
  e.ctx.syncChatMountSurface(true, '生成中', '', 1000, e.live);
  assert.equal(e.row.querySelectorAll('.zu-rotator-elapsed, .zu-rotator-speed').length, 2, '前提：附加时长与速度已挂');
  assert.equal(e.clock.style.display, 'none', '前提：宿主自带耗时格被隐藏');
  e.ctx.restoreAllChatLoadingRows();
  assert.equal(e.hostText.data, '思考中', '写回宿主文案快照');
  assert.ok(e.label.childNodes[0] === e.hostText, '还原不拆宿主的文字节点');
  assert.equal(e.label.childNodes.length, 1);
  assert.equal(e.label.hasAttribute('data-zu-host-label'), false);
  assert.equal(e.label.hasAttribute('data-zu-last-text'), false);
  assert.equal(e.label.classList.contains('zu-rotator-active-label'), false);
  assert.equal(e.row.querySelectorAll('.zu-rotator-elapsed, .zu-rotator-speed').length, 0, '附加时长 / 速度随还原摘除');
  assert.equal(e.clock.style.display, '', '宿主自带耗时格恢复显示');
  assert.equal(e.row.hasAttribute('data-zusage-rotator-slot'), false);
  assert.equal(e.row.hasAttribute('data-tip'), false);
});

test('轮播：切片沙箱没有 01 分片——回退 textContent，内容正确（节点会换，与此前一致）', () => {
  const e = rotEnv(false);
  e.ctx.syncChatMountSurface(true, '生成', '', 5000, e.live);
  assert.equal(e.label.textContent, '生成');
  assert.equal(e.label.childNodes.length, 1);
  assert.equal(e.label.nextElementSibling.textContent, '已用 5 秒');
  assert.equal(e.label.nextElementSibling.nextElementSibling.textContent, '20.0 t/s');
  assert.ok(e.label.childNodes[0] !== e.hostText, '回退路径：文字节点被换掉（旧行为）');
  e.ctx.syncChatMountSurface(true, '生成中', '', 6000, e.live);
  assert.equal(e.label.textContent, '生成中');
  assert.equal(e.label.nextElementSibling.textContent, '已用 6 秒');
});

test('接线锁：状态词轮播三个面的五处文字写入都经 zuRotTextSet', () => {
  const s05 = readOverlayPart('05-status-rotator-runtime.js');
  const live = sliceOverlay('  function zuRotTextSet(el, s) {', '  function restoreBarSpeedCell(mainEl) {', { file: F.p05r });
  assert.match(live, /function zuRotTextSet\(el, s\) \{\s*if \(typeof zuTextSet === "function"\) return zuTextSet\(el, s\);\s*if \(!el \|\| el\.textContent === s\) return false;\s*el\.textContent = s;\s*return true;\s*\}/,
    '共用入口：有 01 分片走 zuTextSet，没有就退回 textContent');
  assert.equal((live.match(/zuRotTextSet\((?:label|span|inner), /g) || []).length, 5, '还原 + 附加时长 + 实时速度 + 打字机 + host 回写 共五处');
  const surfaces = sliceOverlay('  function syncWorkDurationSurface(row, label, wantAppend, text) {', '  function restoreBarSpeedCell(mainEl) {', { file: F.p05r });
  assert.doesNotMatch(surfaces, /\b(?:label|span|inner)\.textContent = /, '运行期三个面里不再有裸的 textContent 赋值');
  assert.equal((s05.match(/zuRotTextSet\(/g) || []).length, 6, '定义 1 处 + 调用 5 处，没有别的调用点');
});

/* ---------- 工具行重置卡徽标（倒计时逐秒变） ---------- */
const RST = sliceOverlay('    function syncResetBadge(btn) {', '    function syncCtxLite(el, lite) {', { file: F.p11 });
const rstView = (text, countdown) => ({ fams: [], text, countdown, band: 'zu-rst-calm', earliest: 0, total: Number(text) });
function rstEnv(prims) {
  const { doc } = makeDocument();
  const host = new TEl('div'), wrap = new TEl('span'), btn = new TEl('button');
  host.appendChild(wrap);
  wrap.appendChild(btn);
  const st = { view: rstView('2', ' · 1时02分03秒') };
  const shown = [];
  const ctx = sandbox({ prims, extra: { document: doc, resetBadgeView: () => st.view, rstTipFor: null, hideRstTip() {},
    showRstTip(el) { shown.push(el); }, zuChipHoverArm() {}, zuChipHoverDisarm() {}, cancelRstHide() {}, scheduleRstHide() {}, L: zh,
    bar: { classList: { contains: () => false } }, syncCtxLite(el) { el.setAttribute('data-zu-lite-sync', '1'); } } });
  vm.runInContext(RST, ctx);
  return { ctx, doc, host, wrap, btn, shown, setView: v => { st.view = v; } };
}

test('重置卡徽标：倒计时逐秒变化只改末尾文字节点，图标与徽标节点不拆不重建', () => {
  const e = rstEnv(true);
  e.ctx.syncResetBadge(e.btn);
  const rstBadges = () => e.host.children.filter(c => c.classList.contains('zu-ctxrst'));
  assert.equal(rstBadges().length, 1, '工具行里恰好一枚徽标');
  const el = rstBadges()[0];
  assert.ok(el.nextSibling === e.wrap, '位置：紧贴额度组 wrapper 左侧');
  assert.equal(el.getAttribute('class'), 'zu-ctxrst zu-rst-calm zu-rst-cd');
  assert.equal(el.childNodes.length, 2, '图标 + 文字');
  const svg = el.childNodes[0], txt = el.childNodes[1];
  assert.equal(svg.tagName, 'svg');
  assert.equal(txt.data, '2 · 1时02分03秒');
  const created = e.doc.created, inserts = el.inserts, removes = el.removes, sets = el.innerHTMLSets;
  e.setView(rstView('2', ' · 1时02分02秒'));
  e.ctx.syncResetBadge(e.btn);
  assert.ok(e.host.childNodes[0] === el, '徽标还是原来那个节点');
  assert.ok(el.childNodes[0] === svg, '图标节点留着');
  assert.ok(el.childNodes[1] === txt, '文字节点留着');
  assert.equal(txt.data, '2 · 1时02分02秒', '倒计时原地改');
  assert.equal(el.inserts, inserts);
  assert.equal(el.removes, removes);
  assert.equal(el.innerHTMLSets, sets, '没有整写');
  assert.equal(e.doc.created, created + 1, '只解析了一个脱离文档的副本');
  assert.equal(el.getAttribute('aria-label'), '额度重置卡 2 · 1时02分02秒', '无障碍名称跟着变');
  const created2 = e.doc.created;
  e.ctx.syncResetBadge(e.btn);
  assert.equal(e.doc.created, created2, '签名没变：不解析不写');
  e.setView(null);
  e.ctx.syncResetBadge(e.btn);
  assert.equal(rstBadges().length, 0, '没有卡：徽标摘除');
});

test('重置卡徽标：切片沙箱没有 01 分片——回退 innerHTML，内容正确', () => {
  const e = rstEnv(false);
  e.ctx.syncResetBadge(e.btn);
  const el = e.host.children.find(c => c.classList.contains('zu-ctxrst'));
  const sets = el.innerHTMLSets;
  e.setView(rstView('3', ' · 5秒'));
  e.ctx.syncResetBadge(e.btn);
  assert.ok(e.host.childNodes[0] === el, '徽标本体复用');
  assert.equal(el.innerHTMLSets, sets + 1, '回退路径：内容变化整写一次');
  assert.equal(el.childNodes[1].data, '3 · 5秒');
});

test('接线锁：工具行 / 会话流各 chip 的内容刷新都带 zuHtmlSync / zuTextSet 与回退', () => {
  const s11 = readOverlayPart('11-instance-toolbar-chips.js');
  const fn = (start, end) => sliceOverlay(start, end, { file: F.p11 });
  const reset = fn('    function syncResetBadge(btn) {', '    function syncCtxLite(el, lite) {');
  assert.match(reset, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(el, html\);\s*else el\.innerHTML = html;\s*el\.__zuSig = html;/, '重置卡徽标走 zuHtmlSync');
  const quota = fn('    function enhanceQuotaChip() {', '    function restoreQuotaChip() {');
  assert.match(quota, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(chip, shown\.html\);\s*else chip\.innerHTML = shown\.html;/, '额度 chip 走 zuHtmlSync');
  const tps = fn('    function syncTpsChip() {', '    function restoreTpsChip() {');
  assert.match(tps, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(chip, '<span class="' \+ cls \+ '">' \+ face \+ "<\/span>"\);\s*else chip\.innerHTML = '<span class="' \+ cls \+ '">' \+ face \+ "<\/span>";/, '精简速率 chip 走 zuHtmlSync');
  const git = fn('    function enhanceGitChip() {', '    function restoreGitChip() {');
  assert.match(git, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(chip, html\);   \/\/ v757[^\n]*\n\s*else chip\.innerHTML = html;/, 'Git chip 走 zuHtmlSync');
  const sys = fn('    function syncSysmonChip() {', '    function restoreSysmonChip() {');
  assert.match(sys, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(chip, face\);\s*else chip\.innerHTML = face;/, '精简系统状态 chip 走 zuHtmlSync');
  const mkt = fn('    function syncMarketChip() {', '    function restoreMarketChip() {');
  assert.match(mkt, /if \(typeof zuHtmlSync === "function"\) zuHtmlSync\(mktChipEl, ZU_MKT_ICON \+ '<span class="zu-mkt-chip-t">' \+ ttEsc\(mktText\) \+ "<\/span>"\);/,
    '行情芯片：外壳连同转义后的文案一起走 zuHtmlSync（文字节点原地改，外部文本不会被当成标记）');
  assert.match(mkt, /else \{\s*mktChipEl\.innerHTML = ZU_MKT_ICON \+ '<span class="zu-mkt-chip-t"><\/span>';\s*var tEl = mktChipEl\.querySelector\("\.zu-mkt-chip-t"\);\s*if \(pm && pm\.index > 0\) tEl\.appendChild\(document\.createTextNode\(mktText\)\);[^\n]*\n\s*else tEl\.textContent = chip\.text;/,
    '行情回退：整写 + 纯文本直写（createTextNode / textContent）');
  const ctxBtn = fn('    function enhanceCtxButton() {', '    /* ---------- v135 重置卡徽标');
  assert.match(ctxBtn, /if \(pctEl\.textContent !== txt\) \{ if \(typeof zuTextSet === "function"\) zuTextSet\(pctEl, txt\); else pctEl\.textContent = txt; \}/, '上下文百分比走 zuTextSet');
  /* 资源中心恢复按钮：带图标的串改比「上次写入后的序列化结果」 */
  const bar = sliceOverlay('  function zuRcTipDiagSyncBar() {', '  function zuRcTipDiagResumeLive() {', { file: F.p05t });
  assert.match(bar, /if \(typeof zuHtmlSet === "function"\) \{ if \(zuHtmlSet\(rBtn, rHtml\)\) changed = true; \}\s*else if \(rBtn\.innerHTML !== rHtml\) \{ rBtn\.innerHTML = rHtml; changed = true; \}/,
    '恢复按钮走 zuHtmlSet；没有 01 分片时退回直接比较');
});

/* 恢复按钮：图标源串自闭合、与序列化结果恒不等——不再每拍重写并清空整卡签名 */
test('zuRcTipDiagSyncBar：带图标的恢复按钮同串不重写，整卡签名不被清空', () => {
  const bar = sliceOverlay('  function zuRcTipDiagSyncBar() {', '  function zuRcTipDiagResumeLive() {', { file: F.p05t });
  const icon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 12"/></svg>';   // 自闭合 <path/>：序列化成 <path></path>
  const mk = prims => {
    const ZU_RC_TIP = new TEl('div');
    const rBtn = new TEl('button');
    rBtn.setAttribute('data-zu-rc-diag-resume', '');
    ZU_RC_TIP.appendChild(rBtn);
    const ctx = sandbox({ prims, extra: { ZU_RC_TIP, ZU_RC_TIP_OPEN: true, ZU_RC_TIP_TAB: 'diagnostics',
      zuRcTipDiagBarState: () => ({ held: true, showUpIcon: true, resumeTxt: '回到最新' }), zuRcIcon: () => icon,
      zuRcEsc: s => String(s), document: { createElement: () => new TEl('div') } } });
    vm.runInContext(bar, ctx);
    ZU_RC_TIP.__zuTipSig = 'sig-keep';
    return { ctx, ZU_RC_TIP, rBtn };
  };
  const real = mk(true);
  real.ctx.zuRcTipDiagSyncBar();
  assert.equal(real.ZU_RC_TIP.__zuTipSig, '', '首写：内容确实变了，签名清空一次');
  const sets = real.rBtn.innerHTMLSets;
  real.ZU_RC_TIP.__zuTipSig = 'sig-keep';
  real.ctx.zuRcTipDiagSyncBar();
  real.ctx.zuRcTipDiagSyncBar();
  assert.equal(real.rBtn.innerHTMLSets, sets, '同串：不再重写');
  assert.equal(real.ZU_RC_TIP.__zuTipSig, 'sig-keep', '整卡签名不被清空（此前每拍重绘）');
  assert.match(real.rBtn.innerHTML, /^<path d="M3 12"><\/path><\/svg>回到最新$|<svg[^>]*><path d="M3 12"><\/path><\/svg>回到最新$/, '内容是图标 + 文案');
  const fb = mk(false);
  fb.ctx.zuRcTipDiagSyncBar();
  fb.ZU_RC_TIP.__zuTipSig = 'sig-keep';
  fb.ctx.zuRcTipDiagSyncBar();
  assert.ok(fb.rBtn.innerHTMLSets >= 2, '回退路径：源串与 innerHTML 恒不等，照旧每拍重写（与此前一致）');
});

/* ---------- 行情芯片（工具行；文案是扩展给的外部文本） ---------- */
const MKT = sliceOverlay('    function syncMarketChip() {', '    function restoreMarketChip() {', { file: F.p11 });
const MKT_ICON = '<svg class="zu-mkt-i" viewBox="0 0 24 24"><path d="M1 1"/></svg>';
function mktEnv(prims) {
  const { doc, rootEl } = makeDocument();
  doc.querySelector = sel => rootEl.querySelector(sel);
  const bar = new TEl('div');
  rootEl.appendChild(bar);
  const host = new TEl('div');
  const rst = new TEl('span');
  rst.classList.add('zu-ctxrst');
  host.appendChild(rst);
  rootEl.appendChild(host);   // 工具行在文档里（锚点 = 重置卡）
  const st = { text: 'BTC 65000 +2.35%' };
  const restored = [];
  const ctx = sandbox({ prims, extra: { document: doc, window: { __zusageMktTipBootSeq: 1 }, bar, inactive: () => false, stale: () => false,
    mktChipPayload: () => (st.text ? { text: st.text } : null), ZU_MKT_ANCHOR_FALLBACK: '[data-testid="chat-model-select-trigger"]', ZU_MKT_ICON: MKT_ICON,
    hideMktTip() {}, mktTipFor: null, mktChipEl: null, zuChipHoverArm() {}, cancelMktHide() {}, scheduleMktHide() {}, showMktTip() {}, requestHostAction() {},
    syncCtxLite() {}, L: zh, ttEsc: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    restoreMarketChip() { restored.push(1); } } });   // 不在切片里：摘除走桩（断言「走到摘除」即可）
  vm.runInContext(MKT, ctx);
  const chipOf = () => host.children.find(c => c.classList.contains('zu-mkt-chip'));
  return { ctx, doc, host, rst, chipOf, restored, setText: t => { st.text = t; } };
}

test('行情芯片：文案跳变只改文字节点，图标与文字 span 不拆不重建；外部文本里的标记不被当成 HTML', () => {
  const e = mktEnv(true);
  e.ctx.syncMarketChip();
  const chip = e.chipOf();
  assert.ok(chip, 'chip 已挂到工具行');
  assert.ok(chip.nextSibling === e.rst, '位置：重置卡之前');
  const svg = chip.childNodes[0], span = chip.childNodes[1], txt = span.childNodes[0];
  assert.equal(svg.tagName, 'svg');
  assert.equal(txt.data, 'BTC 65000 ▲2.35%', '涨：三角取代正号');
  const inserts = chip.inserts, removes = chip.removes, created = e.doc.created;
  e.setText('BTC 65100 -1.20%');
  e.ctx.syncMarketChip();
  assert.ok(e.chipOf() === chip, 'chip 还是原来那个节点');
  assert.ok(chip.childNodes[0] === svg && chip.childNodes[1] === span, '图标与文字 span 都留着');
  assert.ok(span.childNodes[0] === txt, '文字节点留着');
  assert.equal(txt.data, 'BTC 65100 ▼1.20%', '跌：三角取代负号，原地改');
  assert.equal(chip.inserts, inserts, '首建之后零插入');
  assert.equal(chip.removes, removes, '零摘除');
  assert.equal(chip.innerHTMLSets, 0, '没有整写');
  assert.equal(e.doc.created, created + 1, '每次文案变化只解析一个脱离文档的副本');
  /* 外部文本（扩展给的 chip.text）里的尖括号：转义后进串，解析出来只是一个文字节点 */
  e.setText('<b>注入</b> 0.00%');
  e.ctx.syncMarketChip();
  assert.equal(span.childNodes.length, 1, '文字 span 里只有一个文字节点');
  assert.equal(span.childNodes[0].nodeType, 3);
  assert.equal(span.childNodes[0].data, '<b>注入</b> 0.00%', '原样显示为文本');
  assert.equal(span.querySelectorAll('b').length, 0, '没有生成元素');
  assert.equal(chip.getAttribute('aria-label'), '行情：<b>注入</b> 0.00%');
  e.setText(null);   // 无载荷：交给摘除路径（摘除函数不在切片里，这里只断言交过去了）
  e.ctx.syncMarketChip();
  assert.equal(e.restored.length, 1, '无载荷：走摘除');
});

test('行情芯片：切片沙箱没有 01 分片——回退整写 + 纯文本直写，内容正确', () => {
  const e = mktEnv(false);
  e.ctx.syncMarketChip();
  const chip = e.chipOf();
  assert.equal(chip.childNodes[1].childNodes[0].data, 'BTC 65000 ▲2.35%');
  const sets = chip.innerHTMLSets;
  e.setText('<b>注入</b> 0.00%');
  e.ctx.syncMarketChip();
  assert.equal(chip.innerHTMLSets, sets + 1, '回退路径：整写一次');
  assert.equal(chip.childNodes[1].childNodes[0].data, '<b>注入</b> 0.00%');
  assert.equal(chip.childNodes[1].querySelectorAll('b').length, 0);
});

/* ---------- 会话流里的子代理速率 chip ---------- */
const SUB_ROWS = sliceOverlay('    function renderSubAgentRows() {', '    /* ---------- 工作流 run 卡 chip（v332）', { file: F.p08 });
function subEnv(prims) {
  const { rootEl } = makeDocument();
  const composer = new TEl('div');
  rootEl.appendChild(composer);
  const rowEl = new TEl('div');
  rowEl.setAttribute('data-testid', 'v4-subagent-open-side-pane-c1');
  rowEl.setAttribute('title', '子代理 1');
  composer.appendChild(rowEl);
  composer.querySelectorAll = sel => (/subagent-open-side-pane/.test(sel) ? [rowEl] : []);
  const slots = { c1: { rate: 12.34, at: Date.now() } };
  const ctx = sandbox({ prims, extra: { document: { documentElement: { classList: { contains: () => true } }, createElement: tag => new TEl(tag) },
    inactive: () => false, composer, wantedEl: composer, subRowPaneRoot: () => composer, state: { show: { subRate: true } },
    lastSub: { list: [] }, subRate: { slots }, SUBROW_TID_PREFIX: 'v4-subagent-open-side-pane-', tpsBand: () => ({ cls: 'ok' }),
    ttEsc: s => String(s), L: zh, subTipFor: null, showSubTip() {}, hideSubTip() {}, subRowTipHTML: () => '' } });
  vm.runInContext(SUB_ROWS, ctx);
  return { ctx, rowEl, slots };
}

test('子代理速率 chip：速率跳变只改文字节点，chip 与内层档位 span 不拆不重建', () => {
  const e = subEnv(true);
  e.ctx.renderSubAgentRows();
  const chip = e.rowEl.querySelector('.zu-subrate');
  assert.ok(chip, 'chip 已挂到行内');
  const band = chip.childNodes[0], txt = band.childNodes[0], setsAtBuild = chip.innerHTMLSets;
  assert.equal(txt.data, '估 12.3 t/s');
  e.slots.c1.rate = 45.67;
  e.ctx.renderSubAgentRows();
  assert.ok(e.rowEl.querySelector('.zu-subrate') === chip, 'chip 还是原来那个节点');
  assert.equal(txt.data, '估 45.7 t/s', '速率原地更新');
  assert.ok(chip.childNodes[0] === band, '内层档位 span 留着');
  assert.ok(band.childNodes[0] === txt, '文字节点留着');
  assert.equal(chip.inserts + chip.removes, 0, '零增删');
  assert.equal(chip.innerHTMLSets, setsAtBuild, '首建之后再没有整写');
  assert.equal(chip.__zuT.rate, '45.7', 'tooltip 数据包照常刷新');
  e.slots.c1.at = Date.now() - 4000;   // 槽位过期（>3s）：没有速率 → chip 摘除
  e.ctx.renderSubAgentRows();
  assert.equal(e.rowEl.querySelectorAll('.zu-subrate').length, 0, '槽位过期后 chip 摘除');
});

test('子代理速率 chip：切片沙箱没有 01 分片——回退 innerHTML，内容正确', () => {
  const e = subEnv(false);
  e.ctx.renderSubAgentRows();
  const chip = e.rowEl.querySelector('.zu-subrate');
  const sets = chip.innerHTMLSets;
  e.slots.c1.rate = 45.67;
  e.ctx.renderSubAgentRows();
  assert.ok(e.rowEl.querySelector('.zu-subrate') === chip, 'chip 本体复用');
  assert.equal(chip.innerHTMLSets, sets + 1, '回退路径：整写一次（与此前一致）');
  assert.equal(chip.childNodes[0].childNodes[0].data, '估 45.7 t/s');
});

/* ---------- 工具行其余 chip：内容刷新原地同步的行为用例 ----------
 * 这几处此前只有源码锁能杀「换回 innerHTML」的变异（变异验证 C02～C05、C09）：这里把真实函数切片与 01 分片的真实原语
 * 放进同一个迷你 DOM 沙箱，直接断言「内容变了、节点没换」。 */
const chipEnv = (prims, fnSrc, extra, mount) => {
  const { doc, rootEl } = makeDocument();
  const bar = new TEl('div');
  rootEl.appendChild(bar);
  if (mount) rootEl.appendChild(mount);   // 挂载面要在文档里：chip 的 isConnected / 位置兜回都依赖它
  const ctx = sandbox({ prims, extra: Object.assign({ document: doc, bar, inactive: () => false, syncCtxLite() {}, L: zh }, extra) });
  vm.runInContext(fnSrc, ctx);
  return { ctx, doc, rootEl, bar };
};
/* 断言「内容从 fromHtml 变到 toHtml 时节点不换」：返回被测 chip 的内层节点，第二次调用后逐个核对 */
function expectInPlace(chip, second, afterText) {
  const inner = [...chip.querySelectorAll('*')];
  const texts = [];
  const walk = n => { if (n.nodeType === 3) texts.push(n); else n.childNodes.forEach(walk); };
  walk(chip);
  const inserts = chip.inserts, removes = chip.removes, sets = chip.innerHTMLSets;
  second();
  assert.equal(chip.innerHTMLSets, sets, '没有整写');
  assert.equal(chip.inserts, inserts, '零插入');
  assert.equal(chip.removes, removes, '零摘除');
  for (const el of inner) assert.ok(el.isConnected, '内层元素都还在文档里');
  for (const t of texts) assert.ok(t.parentNode && t.parentNode.isConnected, '文字节点都还在');
  assert.equal(chip.textContent, afterText, '内容已更新');
  return { inner, texts };
}

const QTA = sliceOverlay('    function enhanceQuotaChip() {', '    function restoreQuotaChip() {', { file: F.p11 });
function quotaEnv(prims) {
  const host = new TEl('div'), wrap = new TEl('span'), btn = new TEl('button');
  host.appendChild(wrap);
  wrap.appendChild(btn);
  const st = { shown: { html: '<span class="zu-qseg zu-qb-good">26%</span>', aria: 'Key 剩余额度 26%' } };
  const e = chipEnv(prims, QTA, { state: { quotaDisplay: 'inline', quotaSources: [] }, restoreQuotaChip() {}, restoreInlineQuotaChip() {}, syncQuotaFloat() {},
    quotaFloatCache: null, quotaChipMode: () => ({ kind: 'value', aria: '套餐剩余 26%', stale: false }), ctxBtnCache: btn, cardCache: null,
    ZU_CTX_TRIGGER: 'x', quotaChipCache: null, quotaTipFor: null, hideQuotaTip() {}, zuChipHoverArm() {}, onQuotaEnter() {}, zuChipHoverDisarm() {},
    onRefreshKeydown() {}, onRefreshKeyup() {}, onQuotaClick() {}, lastQuota: null, lastQuotaAll: null, quotaSourceId: '', quotaProvider: '', quotaModel: '',
    ariaLiveState: new TEl('span'), quotaApplyLevel(chip) { chip.__zuQLevel = 'L0'; return st.shown; }, showQuotaTip() {} }, host);
  e.host = host;
  e.st = st;
  return e;
}

test('额度 chip：数值变化只改文字节点，段 span 与图标不拆不重建', () => {
  const e = quotaEnv(true);
  e.ctx.enhanceQuotaChip();
  const chip = e.host.querySelector('.zu-quota');
  assert.ok(chip.nextSibling === e.ctx.ctxBtnCache || chip.nextElementSibling === e.ctx.ctxBtnCache, '位置：上下文按钮左侧');
  assert.equal(chip.textContent, '26%');
  const seg = chip.childNodes[0], txt = seg.childNodes[0];
  e.st.shown = { html: '<span class="zu-qseg zu-qb-warn">17%</span>', aria: 'Key 剩余额度 17%' };
  expectInPlace(chip, () => e.ctx.enhanceQuotaChip(), '17%');
  assert.ok(chip.childNodes[0] === seg && seg.childNodes[0] === txt, '段 span 与文字节点都留着');
  assert.equal(seg.getAttribute('class'), 'zu-qseg zu-qb-warn', '档位类原地改');
  assert.equal(chip.getAttribute('aria-label'), 'Key 剩余额度 17%');
  const fallback = quotaEnv(false);
  fallback.ctx.enhanceQuotaChip();
  const fbChip = fallback.host.querySelector('.zu-quota');
  const sets = fbChip.innerHTMLSets;
  fallback.st.shown = { html: '<span class="zu-qseg zu-qb-warn">17%</span>', aria: 'Key 剩余额度 17%' };
  fallback.ctx.enhanceQuotaChip();
  assert.equal(fbChip.innerHTMLSets, sets + 1, '切片沙箱没有 01 分片：回退整写一次');
  assert.equal(fbChip.textContent, '17%');
});

const TPS = sliceOverlay('    function syncTpsChip() {', '    function restoreTpsChip() {', { file: F.p11 });
function tpsEnv(prims) {
  const host = new TEl('div'), wrap = new TEl('span'), btn = new TEl('button');
  host.appendChild(wrap);
  wrap.appendChild(btn);
  const st = { v: { kind: 'live', sv: { kind: 'estimate', cls: 'ok', word: false, speedValue: 12.3, text: '12.3 t/s' } } };
  const e = chipEnv(prims, TPS, { state: { theme: 'compact', data: {} }, restoreTpsChip() {}, tpsChipView: () => st.v, gitMount: () => null, ctxBtnCache: btn,
    cardCache: null, ZU_CTX_TRIGGER: 'x', tpsChipCache: null, wireTpsChip() {}, tsbTier: 0, tsbTierAt: 0, tpsBand: () => ({ cls: 'ok' }),
    lastView: { session: { sid: 's1' } }, tpsChipTipHTML: () => '', tpsTipFor: null, showTpsTip() {}, zuTsbTierSync() {},
    zuSpeedFaceHtml: fv => '<span class="zu-sp-label"></span><span class="zu-sp-val">' + fv.speedValue + '</span><span class="zu-sp-unit dim">t/s</span>' }, host);
  e.host = host;
  e.st = st;
  return e;
}

test('精简速率 chip：数值与档位色变化只改文字节点与 class，三个 span 不拆不重建', () => {
  const e = tpsEnv(true);
  e.ctx.syncTpsChip();
  const chip = e.host.querySelector('.zu-tsb');
  assert.ok(chip, 'chip 已挂到工具行');
  assert.equal(chip.textContent, '12.3t/s');
  const live = chip.childNodes[0], val = live.querySelector('.zu-sp-val'), txt = val.childNodes[0];
  e.st.v = { kind: 'live', sv: { kind: 'estimate', cls: 'hot', word: true, speedValue: 45.6, text: '45.6 t/s' } };
  expectInPlace(chip, () => e.ctx.syncTpsChip(), '45.6t/s');
  assert.ok(chip.childNodes[0] === live, '内层 zu-live span 留着');
  assert.ok(live.querySelector('.zu-sp-val') === val && val.childNodes[0] === txt, '数值 span 与文字节点都留着');
  assert.match(live.getAttribute('class'), /zu-live hot zu-shimmer/, '档位色与流光类原地改');
  const fallback = tpsEnv(false);
  fallback.ctx.syncTpsChip();
  const fbChip = fallback.host.querySelector('.zu-tsb');
  const sets = fbChip.innerHTMLSets;
  fallback.st.v = { kind: 'live', sv: { kind: 'estimate', cls: 'hot', word: false, speedValue: 45.6, text: '45.6 t/s' } };
  fallback.ctx.syncTpsChip();
  assert.equal(fbChip.innerHTMLSets, sets + 1, '切片沙箱没有 01 分片：回退整写一次');
  assert.equal(fbChip.textContent, '45.6t/s');
});

const GIT = sliceOverlay('    function enhanceGitChip() {', '    function restoreGitChip() {', { file: F.p11 });
function gitEnv(prims) {
  const wrap = new TEl('span'), btn = new TEl('button');
  wrap.appendChild(btn);
  const st = { html: '<svg class="zu-git-i" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="zu-git-b">main</span>' };
  const e = chipEnv(prims, GIT, { state: { devKeepTip: false, lang: 'zh' }, restoreGitChip() {}, readPaneScope: () => null, wantedEl: null, pickedSid: '',
    pid: 'auto', gitChipView: () => ({ st: { kind: 'single' }, stale: false, wt: 'main' }), gitMount: () => ({ btn, wrap, after: null }), gitChipCache: null,
    gitTipFor: null, hideGitTip() {}, zuChipHoverArm() {}, onGitEnter() {}, zuChipHoverDisarm() {}, hideGitTipSoon() {}, onRefreshKeydown() {},
    onRefreshKeyup() {}, onGitClick() {}, tpsChipCache: null, sysmonChipCache: null, gitChipAria: () => 'Git main', ariaLiveState: new TEl('span'),
    gitCandidates: () => ({ L0: st.html }), gitChipCompactLegacy: () => false, GIT_ORDER: ['L0', 'L1'], gitLevel: 'L0', gitMeasureAvail: () => null,
    pickQuotaDisplayLevel: () => 'L0', gitMeasureWidth: () => 0, GIT_HYST: 10, showGitTip() {} }, wrap);
  e.wrap = wrap;
  e.st = st;
  return e;
}

test('Git chip：分支名变化只改文字节点，图标不拆不重建', () => {
  const e = gitEnv(true);
  e.ctx.enhanceGitChip();
  const chip = e.wrap.querySelector('.zu-git');
  assert.ok(chip, 'chip 已挂');
  assert.equal(chip.textContent, 'main');
  const svg = chip.childNodes[0], path = svg.childNodes[0], txt = chip.childNodes[1].childNodes[0];
  e.st.html = '<svg class="zu-git-i" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="zu-git-b">feature/x</span>';
  expectInPlace(chip, () => e.ctx.enhanceGitChip(), 'feature/x');
  assert.ok(chip.childNodes[0] === svg && svg.childNodes[0] === path, '图标 svg 与 path 都留着');
  assert.ok(chip.childNodes[1].childNodes[0] === txt, '分支名文字节点留着');
  const fallback = gitEnv(false);
  fallback.ctx.enhanceGitChip();
  const fbChip = fallback.wrap.querySelector('.zu-git');
  const sets = fbChip.innerHTMLSets;
  fallback.st.html = '<svg class="zu-git-i" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="zu-git-b">feature/x</span>';
  fallback.ctx.enhanceGitChip();
  assert.equal(fbChip.innerHTMLSets, sets + 1, '切片沙箱没有 01 分片：回退整写一次');
  assert.equal(fbChip.textContent, 'feature/x');
});

const SYS = sliceOverlay('    function syncSysmonChip() {', '    function restoreSysmonChip() {', { file: F.p11 });
function sysEnv(prims) {
  const wrap = new TEl('span'), after = new TEl('i'), btn = new TEl('button');
  wrap.appendChild(after);
  wrap.appendChild(btn);
  const st = { face: '<svg class="zu-sys-i" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="zu-sys-v">CPU 10%</span>' };
  const e = chipEnv(prims, SYS, { state: { theme: 'compact', show: { sysmon: true }, sysmonCfg: { metrics: { cpu: true } } }, restoreSysmonChip() {},
    lastView: {}, sysmonInstanceFrame: () => ({}), gitMount: () => ({ wrap, after }), sysmonChipCache: null, sysTipFor: null, hideSysTip() {},
    onSysChipEnter() {}, hideSysTipSoon() {}, onSysChipKey() {}, onSysChipKeyup() {}, onSysChipClick() {}, gitChipCache: null, tpsChipCache: null,
    sysmonFaceHtml: () => st.face, sysmonChipAria: () => '系统状态', showSysTip() {}, sysmonWantRecalc() {} }, wrap);
  e.wrap = wrap;
  e.st = st;
  return e;
}

test('精简系统状态 chip：每拍数值变化只改文字节点，图标不拆不重建', () => {
  const e = sysEnv(true);
  e.ctx.syncSysmonChip();
  const chip = e.wrap.querySelector('.zu-sysm');
  assert.ok(chip, 'chip 已挂');
  assert.equal(chip.textContent, 'CPU 10%');
  const svg = chip.childNodes[0], txt = chip.childNodes[1].childNodes[0];
  e.st.face = '<svg class="zu-sys-i" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="zu-sys-v zu-sys-warn">CPU 97%</span>';
  expectInPlace(chip, () => e.ctx.syncSysmonChip(), 'CPU 97%');
  assert.ok(chip.childNodes[0] === svg, '图标 svg 留着');
  assert.ok(chip.childNodes[1].childNodes[0] === txt, '数值文字节点留着');
  assert.equal(chip.childNodes[1].getAttribute('class'), 'zu-sys-v zu-sys-warn', '预警色原地改');
  const fallback = sysEnv(false);
  fallback.ctx.syncSysmonChip();
  const fbChip = fallback.wrap.querySelector('.zu-sysm');
  const sets = fbChip.innerHTMLSets;
  fallback.st.face = '<svg class="zu-sys-i" viewBox="0 0 24 24"><path d="M1 1"/></svg><span class="zu-sys-v zu-sys-warn">CPU 97%</span>';
  fallback.ctx.syncSysmonChip();
  assert.equal(fbChip.innerHTMLSets, sets + 1, '切片沙箱没有 01 分片：回退整写一次');
  assert.equal(fbChip.textContent, 'CPU 97%');
});

/* 上下文按钮增强：按钮内的百分比文字 */
const CTX = sliceOverlay('    function enhanceCtxButton() {', '    /* ---------- v135 重置卡徽标', { file: F.p11 });
function ctxEnv(prims) {
  const btn = new TEl('button'), svg = new TEl('svg'), c1 = new TEl('circle'), c2 = new TEl('circle');
  svg.appendChild(c1);
  svg.appendChild(c2);
  btn.appendChild(svg);
  btn.classList.add('zu-ctx-btn');
  const card = new TEl('div');
  card.appendChild(btn);
  const e = chipEnv(prims, CTX, { state: { ctxEnh: true }, cardCache: card, ctxBtnCache: null, ZU_CTX_TRIGGER: '.zu-ctx-btn', restoreCtxButton() {},
    parseNativeCtxLabel: () => null, lastBand: { cw: 200000, pct: 42.3, exc: false, cls: 'ok' }, CTX_BANDS: [], bandOf: () => 'ok', syncResetBadge() {} }, card);
  e.btn = btn;
  return e;
}

test('上下文百分比：数值变化只改文字节点，不拆不重建', () => {
  const e = ctxEnv(true);
  e.ctx.enhanceCtxButton();
  const pct = e.btn.children.find(c => c.classList.contains('zu-ctxpct'));
  assert.ok(pct, '百分比节点已挂在按钮内');
  assert.equal(pct.textContent, '42.3%');
  const txt = pct.childNodes[0];
  e.ctx.lastBand = { cw: 200000, pct: 57.8, exc: false, cls: 'ok' };
  e.ctx.enhanceCtxButton();
  assert.ok(e.btn.children.find(c => c.classList.contains('zu-ctxpct')) === pct, '百分比节点还是原来那个');
  assert.ok(pct.childNodes[0] === txt, '文字节点留着');
  assert.equal(txt.data, '57.8%', '原地改');
  assert.equal(pct.inserts + pct.removes, 0, '零增删（textContent 赋值会摘一个插一个）');
  e.ctx.lastBand = { cw: 200000, pct: 57.8, exc: false, cls: 'ok' };
  e.ctx.enhanceCtxButton();
  assert.equal(pct.inserts + pct.removes, 0, '同值不写');
  const f = ctxEnv(false);
  f.ctx.enhanceCtxButton();
  const fpct = f.btn.children.find(c => c.classList.contains('zu-ctxpct'));
  assert.equal(fpct.textContent, '42.3%');
  const t0 = fpct.childNodes[0];
  f.ctx.lastBand = { cw: 200000, pct: 57.8, exc: false, cls: 'ok' };
  f.ctx.enhanceCtxButton();
  assert.equal(fpct.textContent, '57.8%', '切片沙箱没有 01 分片：回退 textContent，内容正确');
  assert.ok(fpct.childNodes[0] !== t0, '回退路径：文字节点被换掉（旧行为）');
});

/* ---------- ③ 窄宽探针的挂载点 ---------- */
test('接线锁：窄宽探针挂常驻容器 probeHost，随实例创建 / 销毁，旧代自清；回退原挂法；既有契约不动', () => {
  const s06 = readOverlayPart('06-instance-dom-and-styles.js');
  const s12 = readOverlayPart('12-instance-mount-and-boot.js');
  const s00 = readOverlayPart('00-boot-state-i18n.js');
  const create = sliceOverlay('    var probeHost = document.createElement("div");', '    var ariaLiveState = document.createElement("span");', { file: F.p06 });
  assert.match(create, /probeHost\.className = "zu-probe-host";/, '常驻容器的类名');
  assert.match(create, /probeHost\.setAttribute\("aria-hidden", "true"\);/, '对读屏隐藏');
  assert.match(create, /probeHost\.style\.cssText = "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none";/, '零尺寸、不可见、不接收事件');
  assert.match(create, /document\.body\.appendChild\(probeHost\);/, '随实例创建一次（与 morePanel 同批挂 body）');
  assert.match(s06, /document\.body\.appendChild\(morePanel\);\s*\/\* v757：[\s\S]*?\*\/\s*var probeHost = document\.createElement\("div"\);/, '创建点紧跟 morePanel（同一批挂载）');
  assert.match(s12, /if \(typeof probeHost !== "undefined" && probeHost\) probeHost\.remove\(\);/, '随实例 dispose 摘除');
  assert.match(s00, /document\.querySelectorAll\("\.zu-probe-host"\)\.forEach\(function \(el\) \{ if \(el\.parentNode\) el\.parentNode\.removeChild\(el\); \}\);/, '旧代自清（兜底）');
  const pass = sliceOverlay('    function trackOverflowPass(trackNow) {', '    function mountDiagDue(mode) {', { file: F.p12 });
  assert.match(pass, /var probeMount = \(probeHostEl && probeHostEl\.isConnected\) \? probeHostEl : bar\.parentElement;/, '挂载点：常驻容器；容器不可用退回原挂法');
  assert.doesNotMatch(pass, /bar\.parentElement\.appendChild\(probe/, '不再直接挂 bar.parentElement');
  assert.match(pass, /if \(probeMount === probeHostEl\) zuProbeInherit\(\[probeFull\.wrap, probeTight\.wrap, probeNarrow\.wrap\]\);\s*try \{\s*var fullWidth = probeFull\.main\.getBoundingClientRect\(\)\.width;/,
    '三个探针挂进容器后、读宽度前补继承（没有差异时不多出一次样式计算）');
  assert.match(pass, /probeMount\.appendChild\(probeFull\.wrap\);\s*probeMount\.appendChild\(probeTight\.wrap\);\s*probeMount\.appendChild\(probeNarrow\.wrap\);/, '三个探针都挂在同一处');
  assert.match(pass, /k\.indexOf\("--"\) !== 0\) continue;/, '自定义属性按计算样式下标枚举');
  /* 既有契约不动：重测门（v755 起到期复核还要内容变过或在加载字体）、剥折叠态、系统状态格固定 full 面、第三档算法 */
  assert.match(pass, /if \(!narrowWidths \|\| fontKey !== narrowFontKey \|\| ovNow0 \|\| trackNow < narrowMeasureAt \|\|\s*\(trackNow - narrowMeasureAt >= ZU_NARROW_REMEASURE_MS && \(contentStale \|\| fontsLoading\)\)\) \{/);
  assert.match(pass, /probeMain\.querySelectorAll\("\[data-zu-folded\]"\)/);
  assert.match(pass, /probeMain\.querySelectorAll\("\[data-zu-speed-min\]"\)/);
  assert.match(pass, /var probeSys = probeMain\.querySelector\('\.it\[data-zu-key="sysmon"\]'\);[\s\S]*?sysmonFaceHtml\(state\.sysmonCfg, sysFrame, "full"\)/);
  assert.match(pass, /speedRoomOthers = probeMain\.getBoundingClientRect\(\)\.width - \(probeSpeedCell \? probeSpeedCell\.getBoundingClientRect\(\)\.width : 0\);/);
});

/* zuProbeInherit：外壳已在容器里时，只补「外壳实际算出的」与条面不同的项 */
const INHERIT = (() => {
  const pass = sliceOverlay('    function trackOverflowPass(trackNow) {', '    function mountDiagDue(mode) {', { file: F.p12 });
  const start = pass.indexOf('          var zuProbeInherit = function (wraps) {');
  const end = pass.indexOf('          var probeFull = zuProbeClone("", "");', start);
  assert.ok(start > 0 && end > start, '找到继承抄写函数');
  return pass.slice(start, end);
})();
/* CSSStyleDeclaration 仿真（只实现被测代码用到的面）：getPropertyValue 对非自定义属性名先整体转小写再查（CSSOM 规定），
   查不到返回空串；length 与下标枚举按给定顺序列出属性名。曾有一个「驼峰名读不到、也写不进，继承抄写整段空转」的缺陷，
   只有照这条规则写的桩和真实浏览器才查得出（什么都收的桩是绿的）。 */
function cssDecl(map, order) {
  const keys = order || Object.keys(map);
  const d = { getPropertyValue(k) { if (typeof k !== 'string') return ''; const name = k.indexOf('--') === 0 ? k : k.toLowerCase(); return map[name] || ''; },
    length: keys.length };
  keys.forEach((k, i) => { d[i] = k; });
  return d;
}
const MAIN_STYLE = cssDecl({ 'font-weight': '500', 'letter-spacing': '0.2px', '--ui-font-size': '13px', '--zu-ui-c-text': '#fff' },
  ['--ui-font-size', '--zu-ui-c-text', '--tw-x', 'color', 'font-weight', 'letter-spacing']);
const WRAP_STYLE_SAME = cssDecl({ 'font-weight': '500', 'letter-spacing': '0.2px', '--ui-font-size': '13px', '--zu-ui-c-text': '#fff' });
const WRAP_STYLE_DIFF = cssDecl({ 'font-weight': '400', 'letter-spacing': 'normal', '--ui-font-size': '14px', '--zu-ui-c-text': '#fff', '--tw-x': '' });
function inheritFn(getComputedStyle, main, mainStyle) {
  return vm.runInNewContext(INHERIT + '\nzuProbeInherit;', { main: main || new TEl('span'), mainStyle: mainStyle || MAIN_STYLE, getComputedStyle });
}
/* 被测函数里写死的那张「影响文字宽度的可继承属性」清单（从切片里原样读出来，不在用例里重抄） */
const INHERIT_LIST = JSON.parse(INHERIT.slice(INHERIT.indexOf('var inherit = ') + 'var inherit = '.length, INHERIT.indexOf('];', INHERIT.indexOf('var inherit = ')) + 1));
const styleProps = el => Object.keys(el.style).filter(k => typeof el.style[k] !== 'function');

test('zuProbeInherit：长属性与自定义属性只抄差值；条根自带的令牌（--zu-*）不抄；空值不抄', () => {
  const holder = new TEl('div');
  const wraps = [new TEl('div'), new TEl('div')];
  wraps.forEach(w => holder.appendChild(w));
  const n = inheritFn(() => WRAP_STYLE_DIFF)(wraps);
  assert.equal(n, 3, '字重 + 字距 + 宿主字号令牌');
  for (const w of wraps) {
    assert.equal(w.style['font-weight'], '500', '字重抄过去（CSSOM 认的连字符属性名）');
    assert.equal(w.style['letter-spacing'], '0.2px');
    assert.equal(w.style['--ui-font-size'], '13px', '宿主令牌定义在比 body 深的祖先上：抄过去，格面字号才不走回退值');
    assert.equal(w.style['--zu-ui-c-text'], undefined, '条根规则自带的令牌：外壳有同样的类名，不用抄');
    assert.equal(w.style['--tw-x'], undefined, '条面上为空的：不抄');
    assert.equal(w.lang, undefined, '条面没有 lang 祖先：不设');
    assert.deepEqual(styleProps(w).sort(), ['--ui-font-size', 'font-weight', 'letter-spacing'], '恰好这三笔，没有别的键');
  }
});

test('zuProbeInherit：自定义属性的链式定义两环都抄——计算样式给出的是 var() 替换后的值，被引用的变量只要容器侧没有也一并抄过去', () => {
  /* 宿主把一对令牌定义在比 body 深的祖先上：--zu-gap: var(--zu-gap-base)、--zu-gap-base: 30px，格间距走 var(--zu-gap)。真实浏览器里
   * 计算样式给出的自定义属性已经是替换后的值（getPropertyValue('--zu-gap') 读到 "30px"，真实浏览器用例里有断言钉着），所以抄过去的
   * 两环都是普通值，探针那边不需要再解析任何东西；桩照这个口径喂值，不喂带 var( 的令牌流。 */
  const chainMain = cssDecl({ 'font-weight': '400', '--zu-gap': '30px', '--zu-gap-base': '30px' }, ['--zu-gap', '--zu-gap-base', 'font-weight']);
  const chainWrap = cssDecl({ 'font-weight': '400' });   // 容器在 body 下：两环都继承不到
  const wraps = [new TEl('div')];
  assert.equal(inheritFn(() => chainWrap, null, chainMain)(wraps), 2, '两环各抄一笔');
  assert.equal(wraps[0].style['--zu-gap'], '30px');
  assert.equal(wraps[0].style['--zu-gap-base'], '30px', '被引用的那一环也抄过去（本机用不到，换一个宿主把它直接用在别处时才不缺）');
  /* 引用到的变量容器侧本来就有（同值）：那一环不抄，只抄差值 */
  const sameBaseWrap = cssDecl({ 'font-weight': '400', '--zu-gap-base': '30px' });
  const w2 = [new TEl('div')];
  assert.equal(inheritFn(() => sameBaseWrap, null, chainMain)(w2), 1);
  assert.equal(w2[0].style['--zu-gap'], '30px');
  assert.equal(w2[0].style['--zu-gap-base'], undefined, '容器侧同值：不重复抄');
});

test('zuProbeInherit：没有差异——一笔不抄（当前宿主的真实情形）', () => {
  const wraps = [new TEl('div')];
  const n = inheritFn(() => WRAP_STYLE_SAME)(wraps);
  assert.equal(n, 0);
  assert.deepEqual(styleProps(wraps[0]), []);
});

test('zuProbeInherit：lang 只在容器继承不到时才抄', () => {
  const near = new TEl('section');   // 比 body 深的祖先上才有 lang：容器继承不到
  const main = new TEl('span');
  near.appendChild(main);
  main.closest = sel => (sel === '[lang]' ? near : null);
  near.setAttribute('lang', 'ja');
  const wraps = [new TEl('div')];
  assert.equal(inheritFn(() => WRAP_STYLE_SAME, main)(wraps), 1);
  assert.equal(wraps[0].lang, 'ja');
  near.contains = () => true;   // lang 祖先在容器之上（如 html）：容器继承得到，不抄
  assert.equal(inheritFn(() => WRAP_STYLE_SAME, main)(wraps), 0);
  main.closest = () => null;
  assert.equal(inheritFn(() => WRAP_STYLE_SAME, main)(wraps), 0, '条面没有 lang 祖先');
});

test('zuProbeInherit：读不了计算样式（样式抛错 / 引擎不枚举自定义属性）——不外泄，抛错时留痕 FATAL.probeInheritErr', () => {
  const wraps = [new TEl('div')];
  assert.equal(inheritFn(() => { throw new Error('no computed style'); })(wraps), -1, '抛错：返回 -1');
  /* 静默退化成「不抄继承」会让继承不一致的宿主档位判错而无从查起：照本仓惯例在 FATAL 上留痕（只加不改） */
  const FATAL = {};
  const traced = vm.runInNewContext(INHERIT + '\nzuProbeInherit;', { main: new TEl('span'), mainStyle: MAIN_STYLE, FATAL,
    getComputedStyle: () => { throw new Error('stub: no computed style'); } });
  assert.equal(traced(wraps), -1);
  assert.match(String(FATAL.probeInheritErr), /stub: no computed style/, '留痕带错误信息');
  assert.equal(wraps[0].style && styleProps(wraps[0]).length, 0, '没抄到任何东西');
  const okFatal = {};
  const okRun = vm.runInNewContext(INHERIT + '\nzuProbeInherit;', { main: new TEl('span'), mainStyle: MAIN_STYLE, FATAL: okFatal, getComputedStyle: () => WRAP_STYLE_SAME });
  assert.equal(okRun(wraps), 0);
  assert.equal(okFatal.probeInheritErr, undefined, '没抛错不留痕');
  /* 切片沙箱里没有 FATAL：留痕这一步自己抛错也不外泄（上面第一句就是没有 FATAL 的上下文） */
  const noIndex = { getPropertyValue: () => '500' };   // 有 getPropertyValue、没有下标枚举的声明
  assert.equal(inheritFn(() => noIndex, null, { getPropertyValue: () => '500' })(wraps), 0, '没有下标枚举：自定义属性循环不执行，按没有差异处理');
  const all = inheritFn(() => ({ getPropertyValue: () => '' }), null, { getPropertyValue: () => 'x' })(wraps);
  assert.equal(all, INHERIT_LIST.length, '长属性清单里每一项都与外壳不同：全部抄过去');
  assert.equal(wraps[0].style['font-weight'], 'x');
  assert.equal(styleProps(wraps[0]).length, INHERIT_LIST.length, '清单里的每一项都以 CSSOM 认的属性名落在 style 上');
});

test('zuProbeInherit：属性名写法——清单里全是小写连字符形式（驼峰名在 CSSOM 里读不到也写不进，抄写会整段空转）', () => {
  assert.ok(INHERIT_LIST.length >= 20, `清单够长 (${INHERIT_LIST.length})`);
  assert.ok(INHERIT_LIST.every(p => /^[a-z]+(?:-[a-z]+)*$/.test(p)), `清单里只有小写连字符形式：${JSON.stringify(INHERIT_LIST.filter(p => !/^[a-z]+(?:-[a-z]+)*$/.test(p)))}`);
  assert.ok(INHERIT_LIST.includes('font-weight') && INHERIT_LIST.includes('letter-spacing') && INHERIT_LIST.includes('font-feature-settings'), '清单覆盖字重 / 字距 / 字体特性');
  assert.ok(['word-break', 'overflow-wrap', 'writing-mode', 'tab-size'].every(p => INHERIT_LIST.includes(p)), '清单覆盖管换行与制表宽的可继承属性（审查补项）');
  assert.ok(!INHERIT_LIST.includes('font-size') && !INHERIT_LIST.includes('font-family'), '字号与字体族不在这里（探针外壳本来就直接写这两个）');
  assert.ok(!['display', 'color', 'width', 'position', 'margin', 'padding'].some(p => INHERIT_LIST.includes(p)), '非继承 / 与文字宽度无关的属性不在清单里（抄过去会改坏外壳自己的盒模型）');
  /* 仿真桩确实按 CSSOM 规则行事：同一个属性，连字符名读得到、驼峰名读不到 */
  const decl = cssDecl(Object.fromEntries(INHERIT_LIST.map(p => [p, 'x'])));
  let hyphenated = 0;
  for (const p of INHERIT_LIST) {
    assert.equal(decl.getPropertyValue(p), 'x', p);
    if (!p.includes('-')) continue;   // 单词属性（如 direction）没有驼峰写法
    hyphenated++;
    const camel = p.replace(/-([a-z])/g, (m, c) => c.toUpperCase());
    assert.equal(decl.getPropertyValue(camel), '', `${camel}：驼峰名被整体转小写后查不到`);
  }
  assert.ok(hyphenated >= 20, `绝大多数属性带连字符 (${hyphenated})`);
  /* 把被测函数里的清单换回驼峰：按上面这条规则那几项就读不到、抄不到——用例必须能变红（否则这个仿真桩等于没写） */
  const camelSrc = INHERIT.replace('"font-weight", "font-style"', '"fontWeight", "fontStyle"');
  assert.notEqual(camelSrc, INHERIT, '前提：替换命中');
  const broken = vm.runInNewContext(camelSrc + '\nzuProbeInherit;', { main: new TEl('span'), mainStyle: decl, getComputedStyle: () => cssDecl({}) });
  const wraps = [new TEl('div')];
  assert.equal(broken(wraps), INHERIT_LIST.length - 2, `驼峰写法的两项（字重、字体样式）抄不到 (${broken(wraps)} 对 ${INHERIT_LIST.length})`);
  assert.equal(wraps[0].style['font-weight'], undefined, '字重那一笔丢了');
  assert.equal(wraps[0].style['font-style'], undefined);
  assert.equal(wraps[0].style['letter-spacing'], 'x', '仍是连字符写法的项照常抄到');
});

/* ---------- 速率行浮层 rateTip：重显不重复覆写、滚动回调无浮层时不写 ----------
 * rateTip 是 document 级独立浮层（01 分片），showRateTip 每次 mouseenter 都写 innerHTML。内容只随语言变，
 * 同内容重显应零覆写（走 01 分片既有的幂等写入 zuHtmlSet：缓存对不上真实内容时照常重写）；
 * 显隐、定位、锚点与健康检查每次照做。滚动回调只在浮层开着时才写隐藏样式。 */
const RATE_TIP_BLOCK = sliceOverlay('  var rateTipFor = null;', '  /* ---------- v96 套餐额度 chip', { file: F.p01 });
const HIDE_ON_SCROLL = sliceOverlay('  function hideTipsOnScroll() {', '  window.addEventListener("scroll", hideTipsOnScroll', { file: F.p01 });
function rateTipEnv(lang) {
  const { doc } = makeDocument();
  doc.body = new TEl('body');
  const rateTip = new TEl('div');
  doc.body.appendChild(rateTip);
  rateTip.offsetWidth = 260; rateTip.offsetHeight = 120;
  const line = (left, top) => {
    const el = new TEl('span');
    el.getBoundingClientRect = () => ({ left, top, right: left + 300, bottom: top + 16 });
    return el;
  };
  const ctx = sandbox({ extra: { L: lang || zh, stale: () => false, state: { rateLine: true }, isRateLine: () => true, rateTip,
    window: { innerWidth: 1200, innerHeight: 800 } } });
  vm.runInContext(RATE_TIP_BLOCK, ctx);
  vm.runInContext(HIDE_ON_SCROLL, ctx);
  return { ctx, rateTip, line };
}

test('rateTip 重显：同内容再次悬停零 innerHTML 覆写，显隐与定位照常；换锚点跟随、语言切换与外部清空后重写', () => {
  const e = rateTipEnv();
  const a = e.line(100, 300), b = e.line(600, 500);
  e.ctx.showRateTip(a);
  assert.equal(e.rateTip.innerHTMLSets, 1, '首次悬停写入一次');
  assert.equal(e.rateTip.style.display, 'block');
  assert.equal(e.ctx.rateTipFor, a, '锚点照常记下');
  assert.ok(e.rateTip.innerHTML.includes('本问速率'), '内容是当前语言的说明');
  e.ctx.hideRateTip();
  assert.equal(e.rateTip.style.display, 'none');
  assert.equal(e.ctx.rateTipFor, null);
  e.ctx.showRateTip(a);
  assert.equal(e.rateTip.innerHTMLSets, 1, '同内容重显：零覆写');
  assert.equal(e.rateTip.style.display, 'block', '显示照常');
  assert.equal(e.ctx.rateTipFor, a, '锚点照常');
  e.ctx.hideRateTip();
  e.ctx.showRateTip(b);
  assert.equal(e.rateTip.innerHTMLSets, 1, '换锚点、同内容：不重写');
  assert.equal(e.rateTip.style.left, '600px', '定位跟随新锚点');
  assert.equal(e.ctx.rateTipFor, b, '锚点换成新的统计行');
  /* 语言切换：renderAll → showRateTip(rateTipFor)，串变即重写 */
  e.ctx.hideRateTip();
  e.ctx.L = (_zh, en) => en;
  e.ctx.showRateTip(b);
  assert.equal(e.rateTip.innerHTMLSets, 2, '语言切换后重写一次');
  assert.ok(e.rateTip.innerHTML.includes('Rate line'), '内容已是另一种语言');
  /* 内容被外部清空后再显：缓存对不上真实内容，照常重写 */
  e.ctx.hideRateTip();
  e.rateTip.innerHTML = '';
  const cleared = e.rateTip.innerHTMLSets;   // 夹具自己的清空也计入
  e.ctx.showRateTip(b);
  assert.equal(e.rateTip.innerHTMLSets, cleared + 1, '外部清空后重写');
  assert.ok(e.rateTip.innerHTML.includes('Rate line'));
});

test('滚动回调：没有速率浮层时不写隐藏样式；浮层开着时滚动即收，收起后再滚动零写', () => {
  const e = rateTipEnv();
  const writes = [];
  Object.defineProperty(e.rateTip.style, 'display', {
    get: () => (writes.length ? writes[writes.length - 1] : ''),
    set: (v) => { writes.push(v); },
    configurable: true, enumerable: true,
  });
  e.ctx.hideTipsOnScroll();
  assert.deepEqual(writes, [], '无浮层：零隐藏写');
  e.ctx.showRateTip(e.line(100, 300));
  assert.deepEqual(writes, ['block'], '显示写一次');
  e.ctx.hideTipsOnScroll();
  assert.deepEqual(writes, ['block', 'none'], '浮层开着：滚动即收');
  assert.equal(e.ctx.rateTipFor, null, '锚点清空');
  e.ctx.hideTipsOnScroll();
  assert.deepEqual(writes, ['block', 'none'], '收起后再滚动：零写');
});
