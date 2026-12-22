'use strict';
/* v757「已挂载内容不换节点」在真实 DOM 上的端到端（隔离的无头 Chrome，整份浮层；没有 Chrome 的机器整文件跳过）。
 * 沙箱用例（tests/overlay-html-sync.test.cjs、tests/overlay-dom-sync-writes.test.cjs）用的是迷你 DOM，钉不住这些只有
 * 真实 DOM 才有的语义：
 *   ① 条面树同步后每个格 / 分隔符 / 图标 / 文字节点还是原来那个（推一帧数据不换节点）；折叠标注同步后仍在；
 *      格从数据里消失时被摘除，其余格不动；
 *   ② 速度格跨相位（思考脑 → 估算 → 扳手 → 闪电）格 / 图标 svg / 面 span 不换节点；同一个面里数值连续存在时文字节点
 *      也不换，正在跑的 CSS 动画（思考图标动效、估算脉冲）是同一批 Animation 对象——没有被心跳或数值跳变重启；
 *   ③ 01 分片的同步原语在真实 DOM 上与整写逐节点同形（含 SVG 命名空间、自闭合标签、实体、布尔属性）；
 *   ④ 窄宽探针挂在常驻容器里：容器随实例创建、测量后不留节点；量出的宽度与旧的「挂条父级」一致，档位判定相同；
 *      条面祖先上的字距（继承得到的排版）被探针抄过去，档位才判得对；
 *   ⑤ 探针确实被插进常驻容器（不再插回条的父级、也不直接插 body），测完即摘；dispose 摘掉容器。
 * 夹具与 tests/overlay-pill-theme*.test.cjs 同源（tests/helpers/pill-theme-fixture.cjs）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { skipReason, reset, payload, delay } = require('./helpers/pill-theme-fixture.cjs');
const { createBarChain } = require('./helpers/pill-theme-bar-chain.cjs');
const { createBrowserPool } = require('./helpers/quota-browser-pool.cjs');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');
const { ser } = require('./helpers/mini-dom.cjs');

const CONCURRENCY = Math.max(1, Math.min(4, os.availableParallelism ? os.availableParallelism() : 2));
const pool = createBrowserPool({ virtualClock: false });
const startBrowser = t => pool.acquire(t);
test.after(() => pool.closeAll());

const HELPERS = sliceOverlay('  function zuHtmlSame(el, s) {', '  function subTipDocOver(e) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });
const clone = obj => JSON.parse(JSON.stringify(obj));

/* 给条面里每个节点（含文字节点）挂一个序号标记 */
const MARK = `(() => {
  const main = document.querySelector('.zusage-root .zu-main');
  let n = 0;
  const walk = node => { node.__syncMark = ++n; if (node.nodeType === 1) node.childNodes.forEach(walk); };
  main.childNodes.forEach(walk);
  return { top: main.childNodes.length, chips: main.querySelectorAll(':scope > .it').length, marks: n };
})()`;
/* 核对：条面里现在还有没有不带标记的节点（= 新换进来 / 新插入的） */
const VERIFY = `(() => {
  const main = document.querySelector('.zusage-root .zu-main');
  let kept = 0, fresh = 0;
  const walk = node => { if (node.__syncMark) kept++; else fresh++; if (node.nodeType === 1) node.childNodes.forEach(walk); };
  main.childNodes.forEach(walk);
  return { kept, fresh, top: main.childNodes.length, chips: main.querySelectorAll(':scope > .it').length, text: main.textContent };
})()`;

test.describe('v757 DOM sync in a real browser (isolated fixture)', { skip: skipReason, concurrency: CONCURRENCY }, () => {

  test('① a pushed frame keeps every bar node; fold markers survive the sync; a chip that leaves the data is removed', { timeout: 120000 }, async t => {
    const b = await startBrowser(t);
    for (const [name, opts] of [['default', {}], ['pill', { stored: 'pill' }]]) {
      await reset(b, opts);
      await b.waitFor(`document.querySelector('.zusage-root .zu-main').querySelectorAll(':scope > .it').length >= 4`, `${name}: bar did not populate`, 200);
      const marked = await b.evaluate(MARK);
      assert.ok(marked.chips >= 4, `${name}: fixture bar has several chips (${JSON.stringify(marked)})`);
      const updated = clone(payload);
      for (const row of updated.recent) { row.last_turn.total = 230000; row.last_turn.input = 200000; row.last_turn.cache_read = 50000; row.total = 682500; row.turns = 4; }
      updated.today.total = 682500;
      /* 折叠标注要在同步当拍（同一个脚本任务里）核对：之后再核对会被溢出对账段的正常重算覆盖 */
      const fold = await b.evaluate(`(() => {
        const main = document.querySelector('.zusage-root .zu-main');
        const chips = [...main.querySelectorAll(':scope > .it')];
        const last = chips[chips.length - 1], first = chips[0];
        last.setAttribute('data-zu-folded', '1');
        last.setAttribute('data-zu-endlead', '1');
        first.setAttribute('aria-describedby', 'stale-tip');
        window.__zusageUpdate(${JSON.stringify(updated)});
        const now = [...main.querySelectorAll(':scope > .it')];
        return { rendered: main.textContent.indexOf('23万') >= 0, sameLast: now[now.length - 1] === last, sameFirst: now[0] === first,
          folded: last.hasAttribute('data-zu-folded'), endlead: last.hasAttribute('data-zu-endlead'),
          staleGone: !first.hasAttribute('aria-describedby') };
      })()`);
      assert.equal(fold.rendered, true, `${name}: the frame renders synchronously`);
      assert.equal(fold.sameLast, true, `${name}: the last chip is the same node after the sync`);
      assert.equal(fold.sameFirst, true, `${name}: the first chip is the same node after the sync`);
      assert.equal(fold.folded, true, `${name}: data-zu-folded survives the content sync`);
      assert.equal(fold.endlead, true, `${name}: data-zu-endlead survives the content sync`);
      assert.equal(fold.staleGone, true, `${name}: an attribute that is not on the keep list is dropped (same as a rebuild)`);
      const after = await b.evaluate(VERIFY);
      assert.equal(after.fresh, 0, `${name}: no node was replaced or inserted (${JSON.stringify(after)})`);
      assert.equal(after.kept, marked.marks, `${name}: all marked nodes are still there`);
      assert.match(after.text, /23万/, `${name}: the values did update`);
      /* 速度格从数据里消失：这一格被摘除，其余格还是原来那些节点 */
      const noSpeed = clone(updated);
      for (const row of noSpeed.recent) { row.last.tps = 0; delete row.avg_tps; }
      const removed = await b.evaluate(`(() => {
        const main = document.querySelector('.zusage-root .zu-main');
        const before = [...main.querySelectorAll(':scope > .it')];
        const speed = before.find(c => c.classList.contains('zu-speed'));
        window.__zusageUpdate(${JSON.stringify(noSpeed)});
        const now = [...main.querySelectorAll(':scope > .it')];
        return { had: !!speed, speedGone: !main.querySelector(':scope > .it.zu-speed'), speedDetached: !!speed && !speed.isConnected,
          othersKept: now.every(c => before.includes(c)), before: before.length, after: now.length,
          fresh: [...main.childNodes].filter(n => !n.__syncMark && n.nodeType === 1).length };
      })()`);
      assert.equal(removed.had, true, `${name}: fixture has a speed chip`);
      assert.equal(removed.speedGone, true, `${name}: the speed chip is gone`);
      assert.equal(removed.speedDetached, true, `${name}: it is detached, not left behind`);
      assert.equal(removed.othersKept, true, `${name}: the other chips are the same nodes`);
      assert.equal(removed.after, removed.before - 1, `${name}: exactly one chip fewer`);
      assert.equal(removed.fresh, 0, `${name}: nothing new was inserted while removing it`);
    }
  });

  test('② speed cell keeps its cell / svg / face across phases; running animations are not restarted by ticks', { timeout: 120000 }, async t => {
    const b = await startBrowser(t);
    const { H, T, TOOL, push, face, bind } = createBarChain(b);
    /* 一次快照：格 / 图标 svg / 面 span 与两个文字节点的身份，加上正在跑的动画对象是否还是 __idProbe 记下的那批 */
    const SHOT = `label => {
      const id = window.__idProbe, c = window.__liveProbe.cell();
      const svg = c.querySelector(':scope > svg'), live = c.querySelector(':scope > .zu-live');
      const val = live.querySelector('.zu-sp-val'), lab = live.querySelector('.zu-sp-label');
      const svgAnims = svg.getAnimations({ subtree: true }), liveAnims = live.getAnimations();
      const same = (a, ref) => a.length === ref.length && a.every((x, i) => x === ref[i]);
      return { label, text: c.textContent, svgClass: svg.getAttribute('class'), liveClass: live.getAttribute('class'),
        cell: c === id.cell, svg: svg === id.svg, live: live === id.live, val: !!val && val === id.val,
        valText: !!val && val.firstChild === id.valText, labText: !!lab && lab.firstChild === id.labText,
        svgAnims: svgAnims.length, svgAnimsSame: same(svgAnims, id.svgAnims), liveAnims: liveAnims.length, liveAnimsSame: same(liveAnims, id.liveAnims) };
    }`;
    const snap = label => b.evaluate(`(${SHOT})(${JSON.stringify(label)})`);
    for (const [name, opts] of [['default', { withKernel: true }], ['pill', { withKernel: true, stored: 'pill' }]]) {
      await reset(b, opts);
      await b.waitFor(`!!(window.__liveProbe && window.__liveProbe.cell && window.__liveProbe.cell())`, `${name}: speed cell did not mount`, 200);
      /* 数据链前导与 overlay-pill-theme-speed-slot 同序同节奏（展示协调器：最短展示 400ms、防抖 180ms） */
      await bind();
      /* 「思考」面上屏的那一刻记下节点与动画对象（A），200ms 后再取一次（B）。等待与两次快照都在页面内计时，不夹 CDP 往返：
       * 机器慢时一次往返就几百毫秒，原先「等 250ms 再看还是不是思考图标」会被推出最短展示期——那时图标本来就该换。 */
      const hb = await b.evaluate(`new Promise(resolve => {
        const shot = ${SHOT};
        const t0 = performance.now();
        const wait = () => {
          if (performance.now() - t0 > 10000) { resolve({ error: 'the thinking face did not appear within 10s' }); return; }
          const c = window.__liveProbe.cell && window.__liveProbe.cell();
          const svg = c && c.querySelector(':scope > svg'), live = c && c.querySelector('.zu-live');
          const val = live && live.querySelector('.zu-sp-val'), lab = live && live.querySelector('.zu-sp-label');
          if (!svg || !live || !val || !lab || lab.textContent !== '思考') { setTimeout(wait, 16); return; }
          window.__idProbe = { cell: c, svg, live, val, valText: val.firstChild, labText: lab.firstChild,
            svgAnims: svg.getAnimations({ subtree: true }), liveAnims: [] };
          const a = shot('think');
          setTimeout(() => resolve({ a, b: shot('think after heartbeats') }), 200);
        };
        wait();
      })`);
      /* 元素级身份：格 / 图标 svg / 面 span 跨全部相位不变 */
      const kept = s => {
        assert.ok(s.cell && s.svg && s.live, `${name} [${s.label}]: cell / svg / face kept (${JSON.stringify(s)})`);
        return s;
      };
      /* 文字节点级身份：同一个面里数值连续存在时（估算数值），数值文字节点也是原来那个。标签 / 数值位中途空过的
       * （估算面没有标签、无计时工具面没有数值），空了之后再出现的文字必然是个新节点——那一处不算「换节点」。 */
      const keptValText = s => {
        kept(s);
        assert.ok(s.val && s.valText, `${name} [${s.label}]: value span and its text node kept (${JSON.stringify(s)})`);
        return s;
      };
      assert.ok(!hb.error, `${name}: ${hb.error}`);
      const think = kept(hb.a);
      assert.ok(think.val && think.valText && think.labText, `${name}: thinking face captured (${JSON.stringify(think)})`);
      assert.match(think.svgClass, /zu-think/, `${name}: thinking icon`);
      const think2 = kept(hb.b);   // 两拍 100ms 心跳之后，仍在「思考」的最短展示期内
      assert.match(think2.svgClass, /zu-think/, `${name}: still the thinking icon`);
      assert.ok(think2.valText && think2.labText, `${name}: heartbeat ticks keep the text nodes (${JSON.stringify(think2)})`);
      if (think.svgAnims > 0) {
        assert.equal(think2.svgAnims, think.svgAnims, `${name}: same number of running animations on the thinking icon`);
        assert.equal(think2.svgAnimsSame, true, `${name}: the thinking animations are the same Animation objects across heartbeats`);
      }
      await delay(500);
      await push(2, [H('running'), T('abcdef')]);
      await face('');
      keptValText(await snap('estimate'));   // 估算面在思考相位下沿用思考图标（zuSpeedIconKind 的既有口径）
      const estAnims = await b.evaluate(`(() => { const live = window.__idProbe.live; window.__idProbe.liveAnims = live.getAnimations(); return live.getAnimations().length; })()`);
      for (const [i, txt] of ['abcdefghi', 'abcdefghijkl', 'abcdefghijklmnopq'].entries()) {
        await delay(300);
        await push(3 + i, [H('running'), T(txt)]);
        await delay(130);
        const tick = keptValText(await snap('estimate tick ' + i));
        if (estAnims > 0) {
          assert.equal(tick.liveAnims, estAnims, `${name}: the estimate pulse animation is still there after tick ${i}`);
          assert.equal(tick.liveAnimsSame, true, `${name}: the estimate pulse is the same Animation object across value changes (tick ${i})`);
        }
      }
      await delay(500);
      await push(6, [H('running'), T('abcdefghijklmnopq'), TOOL('inputStreaming', '{}')]);
      await face('正在读取');
      kept(await snap('untimed tool'));
      await delay(300);
      await push(7, [H('running'), T('abcdefghijklmnopq'), TOOL('running', '{ startedAt: Date.now() }')]);
      await face('读取');
      const tool = kept(await snap('tool'));
      assert.doesNotMatch(tool.svgClass, /zu-think/, `${name}: tool uses the wrench icon`);
      assert.ok(tool.val, `${name}: value span kept through the untimed face`);
      await delay(500);
      await push(8, [H('running'), T('abcdefghijklmnopqrstuvwx'), TOOL('completed', '{ startedAt: Date.now() - 1500 }')]);
      await face('');
      const again = kept(await snap('estimate again'));
      assert.ok(again.val, `${name}: value span kept through the untimed face (${JSON.stringify(again)})`);
      assert.match(again.liveClass, /zu-est/, `${name}: back to the estimate face (${again.liveClass})`);
      /* 数值位在无计时工具面空过一次：从这一拍起重新记文字节点，再看完成态换数值时它是否原地改 */
      await b.evaluate(`(() => { window.__idProbe.valText = window.__idProbe.live.querySelector('.zu-sp-val').firstChild; return true; })()`);
      await push(9, [H('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000, activeMs: 5000 }), T('abcdefghijklmnopqrstuvwx')]);
      await face('');
      const fin = keptValText(await snap('final'));
      assert.doesNotMatch(fin.svgClass, /zu-think/, `${name}: final uses the bolt icon`);
      assert.match(fin.text, /t\/s/, `${name}: final face carries the unit (${fin.text})`);
    }
  });

  test('③ sync primitives on a real DOM: same shape as innerHTML, SVG kept, text and comments edited in place', { timeout: 120000 }, async t => {
    const b = await startBrowser(t);
    await reset(b);
    await b.evaluate(HELPERS + '\ntrue');
    const report = await b.evaluate(`(() => {
      const fp = node => node.nodeType === 3 ? '#' + node.data
        : node.tagName + '{' + [...node.attributes].map(a => a.name + '=' + a.value).sort().join(',') + '}' + '[' + [...node.childNodes].map(fp).join('') + ']';
      const tree = el => [...el.childNodes].map(fp).join('|');
      const think = '<svg class="ico zu-think" viewBox="0 0 24 24"><style>.zu-tk-brain{animation:zuTkB 2.4s ease-in-out infinite}@keyframes zuTkB{0%,100%{opacity:.65}50%{opacity:1}}</style><path class="zu-tk-brain" d="M9 4a5 5 0 0 0-5 5"/><circle class="zu-tk-node" cx="12" cy="12" r="2"/></svg>' +
        '<span class="zu-live zu-est"><span class="zu-sp-label">思考</span><span class="zu-sp-val">12s</span></span>';
      const wrench = '<svg class="ico" viewBox="0 0 24 24"><path d="M14.5 2.5a6 6 0 0 0-5.6 8.1"/></svg>' +
        '<span class="zu-live ok"><span class="zu-sp-label">查阅</span><span class="zu-sp-val">1:02</span></span>';
      const bots = '<svg class="ico" viewBox="0 0 24 24"><g transform="translate(6.8,-1.6)" stroke-width="2.44"><rect width="16" height="12" x="4" y="8"/><path d="M12 8V4H8"/></g><g transform="translate(-0.4,6.8)"><rect width="16" height="12" x="4" y="8"/><path d="M15 13v2"/><path d="M9 13v2"/></g></svg>' +
        '<span class="zu-live ok"><span class="zu-sp-label zu-sp-cnt dim">x2</span><span class="zu-sp-val">128.6</span><span class="zu-sp-unit dim">t/s</span></span>';
      const host = document.querySelector('.zusage-root');
      const cell = document.createElement('span');   // 真实文档内、条面之外的一个格子
      cell.className = 'it zu-speed';
      cell.setAttribute('data-zu-key', 'speed');
      cell.innerHTML = think;
      host.parentElement.appendChild(cell);
      const svg = cell.firstChild, live = cell.lastChild;
      const out = { svgKept: [], liveKept: [], shapeOk: [], styleFollowsIcon: [], anims: [] };
      for (const html of [wrench, bots, think]) {
        zuHtmlSync(cell, html);
        out.svgKept.push(cell.querySelector(':scope > svg') === svg);
        out.liveKept.push(cell.querySelector(':scope > .zu-live') === live);
        out.styleFollowsIcon.push(!!svg.querySelector('style') === /zu-think/.test(html));
        out.anims.push(svg.getAnimations({ subtree: true }).length);
        const ref = document.createElement('span');
        ref.innerHTML = html;
        out.shapeOk.push(tree(cell) === tree(ref));
      }
      /* 同形下的纯数值变化：文字节点原地改，动画对象不变 */
      const brain = svg.querySelector('.zu-tk-brain');
      const labText = live.querySelector('.zu-sp-label').firstChild, valText = live.querySelector('.zu-sp-val').firstChild;
      const a1 = svg.getAnimations({ subtree: true });
      zuHtmlSync(cell, think.replace('12s', '13s'));
      const a2 = svg.getAnimations({ subtree: true });
      out.valTextKept = live.querySelector('.zu-sp-val').firstChild === valText;
      out.labTextKept = live.querySelector('.zu-sp-label').firstChild === labText;
      out.brainKept = svg.querySelector('.zu-tk-brain') === brain;
      out.animsSame = a1.length > 0 && a2.length === a1.length && a2.every((a, i) => a === a1[i]);
      out.svgNs = svg.namespaceURI;
      out.valData = valText.data;
      /* 随机树：同步结果与整写逐节点同形（真实解析器：SVG 命名空间与大小写、自闭合、实体、布尔属性） */
      let rng = 20261210;
      const rand = () => { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 4294967296; };
      const pick = a => a[Math.floor(rand() * a.length)];
      const gen = d => {
        if (d <= 0 || rand() < 0.3) return pick(['1', '22', 'x', '', '&amp;', ' a ']);
        const attrs = (rand() < 0.5 ? ' class="c' + Math.floor(rand() * 3) + '"' : '') + (rand() < 0.3 ? ' data-zu-key="k' + Math.floor(rand() * 2) + '"' : '') + (rand() < 0.2 ? ' hidden' : '');
        if (rand() < 0.2) {
          const kids = Array.from({ length: Math.floor(rand() * 3) }, () => (rand() < 0.5 ? '<path d="M' + Math.floor(rand() * 9) + ' 1"/>' : '<circle r="' + Math.floor(rand() * 3) + '"></circle>')).join('');
          return '<svg' + attrs + '>' + kids + '</svg>';
        }
        const tag = pick(['span', 'b', 'i']);
        return '<' + tag + attrs + '>' + Array.from({ length: Math.floor(rand() * 4) }, () => gen(d - 1)).join('') + '</' + tag + '>';
      };
      const holder = document.createElement('div');
      holder.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden';
      document.body.appendChild(holder);
      let mismatches = 0, wrote = 0, firstKept = 0, againWrote = 0;
      for (let i = 0; i < 150; i++) {
        const from = Array.from({ length: Math.floor(rand() * 5) }, () => gen(3)).join('');
        const to = (rand() < 0.6 && from) ? from.replace(/1/g, '9').replace(/class="c0/g, 'class="c1')
          : Array.from({ length: Math.floor(rand() * 5) }, () => gen(3)).join('');
        const el = document.createElement('div');
        el.innerHTML = from;
        holder.appendChild(el);
        const first = el.firstChild;
        if (zuHtmlSync(el, to)) wrote++;
        if (first && el.firstChild === first) firstKept++;
        if (zuHtmlSync(el, to)) againWrote++;
        const ref = document.createElement('div');
        ref.innerHTML = to;
        if (tree(el) !== tree(ref)) mismatches++;
      }
      out.fuzz = { wrote, againWrote, mismatches, firstKept };
      /* 注释节点：两边都有时按位置配对——同一个 Comment 节点、内容原地改、零增删（MutationObserver 计数） */
      const cel = document.createElement('div');
      cel.innerHTML = '<b>a</b><!--n1--><i>c</i>';
      holder.appendChild(cel);
      const cb = cel.firstChild, cc = cel.childNodes[1], ci = cel.lastChild;
      let added = 0, removed = 0;
      const mo = new MutationObserver(ms => { for (const m of ms) { added += m.addedNodes.length; removed += m.removedNodes.length; } });
      mo.observe(cel, { childList: true });
      zuHtmlSync(cel, '<b>a2</b><!--n2--><i>c2</i>');
      out.comment = { kept: cel.childNodes[1] === cc, data: cc.data, type: cc.nodeType, added, removed, same: cb === cel.firstChild && ci === cel.lastChild, html: cel.innerHTML };
      mo.disconnect();
      /* 真实解析器对几种注释写法的读数（与迷你 DOM 夹具对照，见测试文件末尾的断言） */
      out.commentForms = ['a<!-->b', 'a<!--->b', 'a<!--x', 'a<!---->b', 'a<!--x--!>y', '<b>a</b><!--n1--><i>c</i>'].map(h => { const d = document.createElement('div'); d.innerHTML = h; return d.innerHTML; });
      holder.remove();
      cell.remove();
      return out;
    })()`);
    assert.deepEqual(report.svgKept, [true, true, true], 'the icon svg is the same element through wrench → bots → think');
    assert.deepEqual(report.liveKept, [true, true, true], 'the face span is the same element');
    assert.deepEqual(report.shapeOk, [true, true, true], 'after each sync the cell is node-for-node the same shape as innerHTML');
    assert.deepEqual(report.styleFollowsIcon, [true, true, true], 'the embedded <style> leaves with the thinking icon and comes back with it');
    assert.ok(report.anims[0] === 0 && report.anims[1] === 0 && report.anims[2] > 0, `animations run only on the thinking icon (${JSON.stringify(report.anims)})`);
    assert.equal(report.svgNs, 'http://www.w3.org/2000/svg', 'the svg is a real SVG-namespace element');
    assert.equal(report.valTextKept, true, 'value text node edited in place');
    assert.equal(report.labTextKept, true, 'label text node edited in place');
    assert.equal(report.brainKept, true);
    assert.equal(report.valData, '13s');
    assert.equal(report.animsSame, true, 'a value tick does not restart the thinking animations');
    assert.equal(report.fuzz.wrote, 150, 'first sync always reports a write');
    assert.equal(report.fuzz.againWrote, 0, 'same string again: nothing written');
    assert.equal(report.fuzz.mismatches, 0, 'random trees: sync result equals innerHTML node for node');
    assert.ok(report.fuzz.firstKept > 60, `most syncs keep the existing first node rather than replacing it (${JSON.stringify(report.fuzz)})`);
    assert.deepEqual(report.comment, { kept: true, data: 'n2', type: 8, added: 0, removed: 0, same: true, html: '<b>a2</b><!--n2--><i>c2</i>' },
      'a comment present on both sides is the same Comment node, edited in place, with no insertion or removal');
    assert.deepEqual(report.commentForms, ['a<!-->b', 'a<!--->b', 'a<!--x', 'a<!---->b', 'a<!--x--!>y', '<b>a</b><!--n1--><i>c</i>'].map(h => ser(h)),
      'the mini-DOM fixture parses and serializes comments exactly like the real parser');
  });

  test('④ narrow-width probe lives in a persistent holder: same widths and tier as the old parent mount, no leftovers', { timeout: 120000 }, async t => {
    const b = await startBrowser(t);
    /* 页面侧量具：用旧的「挂条父级」挂法量完整 / 紧凑两档自然宽，按状态机的首轮规则给出应有档位 */
    const probeReport = barSel => b.evaluate(`(() => {
      const hosts = [...document.querySelectorAll('.zu-probe-host')];
      const bar = document.querySelector(${JSON.stringify(barSel)});
      const main = bar.querySelector('.zu-main');
      const mainStyle = getComputedStyle(main);
      const REM = ['zu-narrow', 'zu-tight', 'zu-in', 'zu-just-end', 'zu-speed-mid', 'zu-speed-tight', 'zu-sp-roomy'];
      const build = (cls) => {
        const probe = document.createElement('div');
        probe.className = bar.className;
        REM.forEach(c => probe.classList.remove(c));
        if (cls) probe.classList.add(cls);
        probe.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;width:max-content;min-width:0;max-width:none';
        probe.style.fontFamily = mainStyle.fontFamily;
        probe.style.fontSize = mainStyle.fontSize;
        const m = main.cloneNode(true);
        m.querySelectorAll('[data-zu-folded]').forEach(el => el.removeAttribute('data-zu-folded'));
        m.querySelectorAll('[data-zu-speed-min]').forEach(el => el.removeAttribute('data-zu-speed-min'));
        const lab = m.querySelector('.it.zu-speed>.zu-live>.zu-sp-label');
        if (lab && !lab.textContent) lab.textContent = '占位';
        m.classList.remove('zu-clip', 'zu-clip-left');
        m.style.cssText = 'width:max-content;min-width:max-content;flex:none;overflow:visible';
        probe.appendChild(m);
        return probe;
      };
      /* 量具里的探针按被测实现的同款规则补继承：挂载点继承到的字距与条面不同就抄到外壳上（本用例只变字距这一项） */
      const inheritSpacing = getComputedStyle(hosts[0]).letterSpacing !== mainStyle.letterSpacing ? mainStyle.letterSpacing : '';
      const measure = mount => {
        const a = build(''), c = build('zu-tight');
        if (mount === hosts[0] && inheritSpacing) { a.style.letterSpacing = inheritSpacing; c.style.letterSpacing = inheritSpacing; }
        mount.appendChild(a); mount.appendChild(c);
        const out = [a.firstChild.getBoundingClientRect().width, c.firstChild.getBoundingClientRect().width];
        a.remove(); c.remove();
        return out;
      };
      const legacy = measure(bar.parentElement), inHolder = measure(hosts[0]);
      const room = main.clientWidth;
      return { hosts: hosts.length, bars: document.querySelectorAll('.zusage-root').length, pill: bar.classList.contains('zu-pill'),
        legacy, inHolder, room, letterSpacing: mainStyle.letterSpacing,
        tier: bar.classList.contains('zu-narrow') ? 'narrow' : bar.classList.contains('zu-tight') ? 'tight' : 'wide',
        expect: legacy[0] <= room + 1 ? 'wide' : legacy[1] <= room + 1 ? 'tight' : 'narrow',
        leftovers: hosts.reduce((n, h) => n + h.childNodes.length, 0),
        hidden: hosts.every(h => getComputedStyle(h).visibility === 'hidden' && h.getBoundingClientRect().width === 0),
        ariaHidden: hosts.every(h => h.getAttribute('aria-hidden') === 'true') };
    })()`);
    for (const [name, opts] of [['default-wide', {}], ['default-narrow', { narrow: true }], ['pill', { stored: 'pill' }]]) {
      await reset(b, opts);
      await b.waitFor(`document.querySelectorAll('.zu-probe-host').length === document.querySelectorAll('.zusage-root').length`, `${name}: one holder per bar`, 200);
      await delay(350);   // 让窄宽状态机跑过至少一轮（250ms 节流）
      const r = await probeReport('.zusage-root');
      assert.equal(r.hosts, r.bars, `${name}: one holder per bar`);
      assert.equal(r.leftovers, 0, `${name}: the holder is empty between measurements`);
      assert.equal(r.hidden, true, `${name}: the holder is zero-size and invisible`);
      assert.equal(r.ariaHidden, true);
      assert.ok(Math.abs(r.legacy[0] - r.inHolder[0]) < 0.01 && Math.abs(r.legacy[1] - r.inHolder[1]) < 0.01,
        `${name}: widths measured in the holder equal the old parent mount (${JSON.stringify(r)})`);
      if (!r.pill && r.room > 0) assert.equal(r.tier, r.expect, `${name}: the tier follows the widths measured in the holder (${JSON.stringify(r)})`);
    }
    /* 继承抄写：条面的祖先带上条面继承得到的字距。容器在 body 下继承不到，探针必须把它抄过去——否则量的还是没加字距的窄宽度，
     * 档位判错。宿主上同款的风险是「字号令牌 / 字重 / 字距定义在比 body 深的祖先上」。 */
    await reset(b, {});
    await b.evaluate(`document.querySelector('#pane-a').style.width = '700px'`);
    await delay(450);
    const plain = await probeReport('#pane-a .zusage-root');
    assert.equal(plain.tier, 'wide', `precondition: at 700px the bar fits in the wide tier (${JSON.stringify(plain)})`);
    await b.evaluate(`document.querySelector('#card-a').style.letterSpacing = '3px'`);
    await b.waitFor(`document.querySelector('#pane-a .zusage-root').classList.contains('zu-tight')`, 'letter-spaced bar did not drop to the tight tier', 400);
    const spaced = await probeReport('#pane-a .zusage-root');
    assert.equal(spaced.letterSpacing, '3px', 'precondition: the bar inherits the letter spacing');
    assert.ok(spaced.legacy[0] > plain.legacy[0] + 40, `precondition: the letter spacing widens the bar (${plain.legacy[0]} -> ${spaced.legacy[0]})`);
    assert.equal(spaced.expect, 'tight', `precondition: the widened bar no longer fits the wide tier but fits the tight tier (${JSON.stringify(spaced)})`);
    assert.equal(spaced.tier, spaced.expect, 'the probe copied the inherited letter spacing: the tier follows the real (wider) width');
    assert.ok(Math.abs(spaced.legacy[0] - spaced.inHolder[0]) < 0.01, `the holder measures the same width once typography is copied (${JSON.stringify(spaced)})`);
    /* 自定义属性的链式定义：卡片上写 --zu-gap: var(--zu-gap-base)、--zu-gap-base: 30px，格间距走 var(--zu-gap)。容器在 body 下两环都
     * 继承不到。计算样式给出的自定义属性已经是 var() 替换后的值（getPropertyValue('--zu-gap') 读到 "30px"），所以抄过去的就是两个普通值，
     * 探针那边不需要再解析任何东西。量具自己的参照探针不抄令牌，所以档位判定与抄写内容分别断言：档位跟真实宽度走；
     * 抄写记录里两环都有、且没有任何带 var( 的值。 */
    await reset(b, {});
    await b.evaluate(`document.querySelector('#pane-a').style.width = '700px'`);
    await delay(450);
    assert.equal((await probeReport('#pane-a .zusage-root')).tier, 'wide', 'precondition: at 700px the bar fits in the wide tier');
    /* 设令牌与装抄写记录桩放在同一段页面脚本里（先设卡片自己的两个令牌，再装桩，桩只记此后对 --zu-gap* 的写入）：中间没有异步边界，
     * 对账段不可能抢在装桩之前跑一拍、把条提前换档而让记录为空。 */
    const computedGap = await b.evaluate(`(() => { const st = document.createElement('style'); st.textContent = '.zusage-root .it{margin-right:var(--zu-gap,0)}'; document.head.appendChild(st);
      const card = document.querySelector('#card-a'); card.style.setProperty('--zu-gap', 'var(--zu-gap-base)'); card.style.setProperty('--zu-gap-base', '30px');
      window.__zuCopies = []; window.__zuCopiesOrig = CSSStyleDeclaration.prototype.setProperty;
      CSSStyleDeclaration.prototype.setProperty = function (k, v, p) { if (String(k).indexOf('--zu-gap') === 0) window.__zuCopies.push(k + '=' + v); return window.__zuCopiesOrig.call(this, k, v, p); };
      return getComputedStyle(document.querySelector('#pane-a .zusage-root .zu-main')).getPropertyValue('--zu-gap'); })()`);
    assert.equal(computedGap, '30px', 'precondition: the computed custom property on the bar is already the substituted value');
    await b.waitFor(`(() => { const b = document.querySelector('#pane-a .zusage-root'); return b.classList.contains('zu-tight') || b.classList.contains('zu-narrow'); })()`,
      'bar whose chip gap comes from a chained custom property did not leave the wide tier', 400);
    const chained = await probeReport('#pane-a .zusage-root');
    assert.notEqual(chained.expect, 'wide', `precondition: the chained gap widens the bar beyond the wide tier (${JSON.stringify(chained)})`);
    assert.ok(chained.inHolder[0] < chained.legacy[0] - 40, `precondition: without the tokens the holder measures a narrower bar (${JSON.stringify(chained)})`);
    assert.equal(chained.tier, chained.expect, `the probe got the tokens: the tier follows the real width (${JSON.stringify(chained)})`);
    const copies = await b.evaluate('window.__zuCopies');
    await b.evaluate(`(() => { CSSStyleDeclaration.prototype.setProperty = window.__zuCopiesOrig; return true; })()`);   // 记录桩用完即拆，不给后面的段落留下包装层
    assert.ok(copies.includes('--zu-gap=30px') && copies.includes('--zu-gap-base=30px'), `both links are copied to the probe shells (${JSON.stringify(copies)})`);
    assert.equal(copies.some(c => c.includes('var(')), false, `copied values are substituted values, never var() token streams (${JSON.stringify(copies)})`);
  });

  test('⑤ probes are really inserted inside the holder (never in the bar parent or straight under body) and are removed again; dispose removes the holder', { timeout: 120000 }, async t => {
    const b = await startBrowser(t);
    await reset(b, {});
    await b.waitFor(`document.querySelectorAll('.zu-probe-host').length === document.querySelectorAll('.zusage-root').length`, 'one holder per bar', 200);
    /* 探针外壳的特征：条的类名（去掉档位类）+ 左偏 -10000px 的 fixed 盒。MutationObserver 记下每一个被插入的探针的父节点：
     * 挂进常驻容器才算数——挂回条的父级（宿主主区域容器内）或直接挂 body 都会重新引入整片样式重算。 */
    await b.evaluate(`(() => {
      const seen = { holder: 0, barParent: 0, elsewhere: 0, removedFromHolder: 0 };
      const isProbe = n => n.nodeType === 1 && /(^|\\s)zusage-root(\\s|$)/.test(n.className || '') && n.style.position === 'fixed' && n.style.left === '-10000px';
      const ob = new MutationObserver(muts => {
        for (const m of muts) {
          /* 探针在同一拍里插了又摘，回调跑到时节点已经没有父节点：挂载点只能读 m.target（子节点列表变了的那个人） */
          for (const n of m.addedNodes) {
            if (!isProbe(n)) continue;
            const p = m.target;
            if (p.nodeType === 1 && p.classList.contains('zu-probe-host')) seen.holder++;
            else if (p.nodeType === 1 && p.querySelector(':scope > .zusage-root')) seen.barParent++;
            else seen.elsewhere++;
          }
          if (m.target.nodeType === 1 && m.target.classList.contains('zu-probe-host')) seen.removedFromHolder += m.removedNodes.length;
        }
      });
      ob.observe(document.body, { childList: true, subtree: true });
      window.__zuMountWatch = { seen, stop() { ob.disconnect(); return seen; } };
      return true;
    })()`);
    /* 空闲的页面不会再测量（规则 19：没有信号就没有对账段），挂载后的那一轮测量在观察器挂好之前就跑完了。
     * 所以不干等：连推两帧数值变化的数据，每一帧都逼出一次测量（两条各 3 个探针）。原先靠等挂载后的头几拍，机器慢时
     * 几次往返就错过了那一小段，干等 45 秒也等不到（那 45 秒里页面自己照常出了 2700 帧），是基线假红。
     * 两次测量之间要隔满 1s 的低频复核间隔，第二帧才会在推送后立即触发。 */
    for (let k = 1; k <= 2; k++) {
      const frame = clone(payload);
      for (const row of frame.recent) { row.total += 7000 * k; row.last_turn.total += 7000 * k; }
      frame.today.total += 7000 * k;
      await b.evaluate(`window.__zusageUpdate(${JSON.stringify(frame)})`);
      if (k === 1) await delay(1300);
    }
    await b.waitFor(`(() => { const s = window.__zuMountWatch.seen; return s.holder >= 6 || s.barParent > 0 || s.elsewhere > 0; })()`,
      `the pushed frames did not provoke a probe measurement (${JSON.stringify(await b.evaluate('window.__zuMountWatch.seen'))})`, 200);
    const mounts = await b.evaluate('window.__zuMountWatch.stop()');
    assert.ok(mounts.holder >= 6, `probes are inserted into the holder (${JSON.stringify(mounts)})`);
    assert.equal(mounts.barParent, 0, `no probe is inserted into the bar's parent any more (${JSON.stringify(mounts)})`);
    assert.equal(mounts.elsewhere, 0, `no probe is inserted straight under body (${JSON.stringify(mounts)})`);
    assert.equal(mounts.removedFromHolder, mounts.holder, 'every probe is removed again after it was read');
    const holdersBefore = await b.evaluate(`document.querySelectorAll('.zu-probe-host').length`);
    assert.ok(holdersBefore >= 1);
    await b.evaluate(`(() => { window.__zusageDispose(); return true; })()`);
    const after = await b.evaluate(`({ holders: document.querySelectorAll('.zu-probe-host').length, bars: document.querySelectorAll('.zusage-root').length })`);
    assert.equal(after.holders, 0, `dispose removes the holder(s) (${JSON.stringify(after)})`);
    assert.equal(after.bars, 0, 'precondition check: dispose removed the bars too');
  });
});
