/* 速度格实机量宽探针——在 ZCode 渲染进程里执行的表达式，由
   tests/speed-slot-live-probe.py 经 CDP(9229) 送入。对当前页面的第一条状态条：逐档（默认四档 + 药丸三档）
   × 三种界面字号（当前值 / 11px / 20px）× 全部状态面，把速度格的格面换成各种状态文案后量矩形。
   页面里有精简主题的工具栏速率 chip（.zu-tsb）时，另量它的三档（精简主题下状态条隐藏且可能没有速度格，
   此时只量 chip）。
   同一个同步表达式里临时显示条并切换档位类，量完全部还原（中间不让出事件循环，不会画到屏幕上）。
   面分两类记宽（speed-chip-stable-slot.md（git 历史）「占位」）：带状态词的面记 speedW / turnL，
   完成态（无状态词）记 plainW / plainTurnL——v459 起全部格面固定宽，两类都必须等于档位固定宽 × 格字号
   （v746：默认 宽裕/中等 7.6em，默认 紧张与药丸 6.6em；极窄档 2.75em）。精简 chip v469 起按内容定宽、档位 em（12.4/9.7/6.6em）只是上限：宽度随面变，只查越界。
   状态面与 zuSpeedFaceHtml 同构、不经数据链；数据链的行为由 tests/overlay-pill-theme.test.cjs 锁定。 */
(() => {
  const bar = document.querySelector('.zusage-root');
  const tsb = document.querySelector('.zu-tsb');
  if (!bar && !tsb) return { error: '页面上没有状态条（.zusage-root）也没有精简速率 chip（.zu-tsb）' };
  const F = (label, val, unit) => '<span class="zu-sp-label">' + label + '</span><span class="zu-sp-val">' + val + '</span>' +
    (unit ? '<span class="zu-sp-unit dim">' + unit + '</span>' : '');
  const G = (label, val, unit) => '<span class="zu-sp-label zu-sp-glue">' + label + '</span><span class="zu-sp-val">' + val + '</span>' +
    (unit ? '<span class="zu-sp-unit dim zu-sp-unit-glue">' + unit + '</span>' : '');   // v461+v485 子代理面：标签与数值贴紧，放得下带贴紧单位（药丸档由 CSS 隐藏单位）
  const C = (cnt, val, unit) => '<span class="zu-sp-label zu-sp-cnt dim">' + cnt + '</span><span class="zu-sp-val">' + val + '</span>' +
    (unit ? '<span class="zu-sp-unit dim zu-sp-unit-glue">' + unit + '</span>' : '');   // v713/v746 条面并行数量面：与 zuSpeedFaceHtml 对「xN + 数值 (+ 单位)」的产出同构
  /* 文本度量桩化（相对自身度量的终极替代，与 tests/helpers/pill-theme-fixture.cjs 的 ZU_FIT_ADV/zuCanonPx/
     zuFitStubHost 同表同源——两处必须同步改）：探针执行窗口内对量测的盒子（条面速度格 / 精简 chip）子树
     patch Element/Range 的 getBoundingClientRect——文本盒与 chip 宽度按确定性前进距表求和（linux 回退字体
     偏宽、windows DirectWrite 雅黑偏窄、缺中文字体时 CJK 按 tofu 宽，任何「真实度量 ± 补偿」都被测试机字体
     牵着走），四平台读数逐字节一致。 */
  const ZU_FIT_ADV = { '.': 278, ':': 278, ' ': 278, '/': 278, k: 500, s: 500, t: 278, d: 556, h: 556,
    0: 556, 1: 556, 2: 556, 3: 556, 4: 556, 5: 556, 6: 556, 7: 556, 8: 556, 9: 556 };
  const zuCanonPx = (text, fs) => [...String(text)].reduce((w, ch) => {
    const c = ch.codePointAt(0);
    return w + (c >= 0x2e80 ? 1000 : ZU_FIT_ADV[ch] !== undefined ? ZU_FIT_ADV[ch] : 600) * fs / 1000;
  }, 0);
  const zuFitStubHost = () => {
    const nativeRect = Element.prototype.getBoundingClientRect;
    const nativeRange = Range.prototype.getBoundingClientRect;
    const MARK = 'data-zu-fit-stub';
    const visible = el => getComputedStyle(el).display !== 'none';
    const fsOf = el => parseFloat(getComputedStyle(el).fontSize) || 13;
    const gapOf = live => parseFloat(getComputedStyle(live).columnGap || getComputedStyle(live).gap) || 0;
    const spanRect = el => {
      const native = nativeRect.call(el);
      if (!visible(el)) return new DOMRect(0, 0, 0, 0);
      const live = el.parentElement && el.parentElement.classList.contains('zu-live') ? el.parentElement : null;
      if (!live) return new DOMRect(native.left, native.top, zuCanonPx(el.textContent, fsOf(el)), native.height);
      const liveRect = nativeRect.call(live), gap = gapOf(live);
      /* 桩链两遍算：先求每个可见项的自然桩宽，label（flex:0 1 auto）收缩到「其余项 + 全部间隙」让位后的
       * 可用宽，再按收缩后的盒宽排出 left——链自洽，前序兄弟不用自然宽（否则长标签面会把数值推出格、
       * 桩余量误负），与真实 flex 布局同语义 */
      const items = [], widths = [];
      for (const sib of live.children) {
        if (!visible(sib)) continue;
        items.push(sib); widths.push(zuCanonPx(sib.textContent, fsOf(el)));
      }
      const total = widths.reduce((a, w) => a + w, 0) + Math.max(0, items.length - 1) * gap;
      const li = items.findIndex(sib => sib.classList.contains('zu-sp-label'));
      if (li >= 0) widths[li] = Math.min(widths[li], Math.max(liveRect.width - (total - widths[li]), 0));
      let x = liveRect.left;
      let found = new DOMRect(0, 0, 0, 0);
      items.forEach((sib, i) => {
        if (sib === el) found = new DOMRect(x, native.top, widths[i], native.height);
        x += widths[i] + gap;
      });
      return found;
    };
    const chipRect = el => {
      const native = nativeRect.call(el);
      const live = el.querySelector('.zu-live');
      if (!live) return native;
      let chain = 0, n = 0; const gap = gapOf(live);
      for (const sib of live.children) {
        if (!visible(sib)) continue;
        chain += zuCanonPx(sib.textContent, fsOf(el)); n++;
      }
      chain += Math.max(0, n - 1) * gap;
      const cs = getComputedStyle(el);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const capEm = el.classList.contains('zu-speed-tight') ? 6.6 : el.classList.contains('zu-speed-mid') ? 9.7 : 12.4;
      return new DOMRect(native.left, native.top, Math.min(capEm * fsOf(el), chain + padX), native.height);
    };
    const rectFor = el => {
      if (!el || !el.closest || !el.closest('[' + MARK + ']') || !el.classList) return null;
      if (el.classList.contains('zu-sp-label') || el.classList.contains('zu-sp-val') || el.classList.contains('zu-sp-unit')) return spanRect(el);
      if (el.classList.contains('zu-tsb')) return chipRect(el);
      return null;
    };
    return {
      begin() {
        for (const r of arguments) if (r) r.setAttribute(MARK, '1');
        Element.prototype.getBoundingClientRect = function() { const s = rectFor(this); return s || nativeRect.call(this); };
        Range.prototype.getBoundingClientRect = function() {
          const node = this.commonAncestorContainer;
          const el = node && (node.nodeType === 1 ? node : node.parentElement);
          const s = rectFor(el);
          if (s) return s;
          if (el && el.closest && el.closest('[' + MARK + ']')) {   // 子树内非文本盒的 Range（.zu-live 全链）：桩自然宽
            const native = nativeRange.call(this);
            let w;
            if (el.classList.contains('zu-live')) {
              let chain = 0, n = 0; const gap = gapOf(el);
              for (const sib of el.children) { if (!visible(sib)) continue; chain += zuCanonPx(sib.textContent, fsOf(el)); n++; }
              w = chain + Math.max(0, n - 1) * gap;
            } else w = zuCanonPx(el.textContent, fsOf(el));
            return new DOMRect(native.left, native.top, w, native.height);
          }
          return nativeRange.call(this);
        };
      },
      end() {
        for (const r of arguments) if (r) r.removeAttribute(MARK);
        Element.prototype.getBoundingClientRect = nativeRect;
        Range.prototype.getBoundingClientRect = nativeRange;
      },
    };
  };
  const faces = {
    '完成 201': F('', '201', 't/s'), '回退 201.4': F('', '201.4', 't/s'), '完成 9.9': F('', '9.9', 't/s'), '完成 250.0': F('', '250.0', 't/s'),
    '估算 128.6': F('生成', '128.6', 't/s'), '估算 9999.9': F('生成', '9999.9', 't/s'), '估算 12.9k': F('生成', '12.9k', 't/s'),
    '思考 0.5s': F('思考', '0.5s'), '思考 6:33': F('思考', '6:33'), '思考 23:59:59': F('思考', '23:59:59'), '思考 1:05:00': F('思考', '1:05:00'),
    '思考 1天3时': F('思考', '1天3时'), '工具 读取': F('读取', '01s'), '工具组 查阅': F('查阅', '03s'), '技能 长名': F('代码审查与修复', '12s'),
    '子代理 128.6': G('子', '128.6', 't/s'), '子代理 ·28.8': G('子·', '28.8', 't/s'), '子代理 1286.5': G('子', '1286.5'),
    '数量 x2 435.9': C('x2', '435.9', 't/s'), '数量 x12 45.2': C('x12', '45.2', 't/s'), '数量 x12 435.9': C('x12', '435.9'),   // v746：前两条合计 7 字符带单位，第三条 8 字符让单位
    'en Think': F('Think', '23:59:59'), 'en A 128.6': G('A', '128.6', 't/s'), 'en Ag· 28.8': G('Ag·', '28.8', 't/s'), 'en A': G('A', '1286.5'), 'en Gen': F('Gen', '9999.9', 't/s'), 'en skill': F('code-review-and-fix', '12s'),
  };
  const R = e => e.getBoundingClientRect();
  const r2 = x => Math.round(x * 100) / 100;
  /* 量一个盒子：逐状态面换内容后记宽度、邻格 left、两侧余量与越界。setFace 每次对当前在 DOM 里的节点操作 */
  const measure = (box, setFace, neighbour, rowName) => {
    const row = {};
    for (const [key, html] of Object.entries(faces)) {
      setFace(html);
      const cs = getComputedStyle(box), rect = R(box), live = box.querySelector('.zu-live');
      if (!live) continue;
      const items = [...live.children].filter(e => getComputedStyle(e).display !== 'none');
      const label = live.querySelector('.zu-sp-label');
      const plain = !label || !label.textContent;   // 完成态（无状态词）：单独一组记宽
      (plain ? (row.plainW = row.plainW || []) : (row.speedW = row.speedW || [])).push(r2(rect.width));
      if (neighbour) (plain ? (row.plainTurnL = row.plainTurnL || []) : (row.turnL = row.turnL || [])).push(r2(R(neighbour).left));
      if (items.length) {
        /* 越界判数值本体（.zu-sp-val）；文本度量已桩化（见文件头）——余量是确定性读数。unit 允许在长数值面裁尾（dim 辅助） */
        const valEl = live.querySelector('.zu-sp-val');
        const slack = valEl ? (rect.right - parseFloat(cs.paddingRight)) - R(valEl).right : (rect.right - parseFloat(cs.paddingRight)) - R(items[items.length - 1]).right;   // 数值右缘余量（<0 即数字被裁）
        const lead = R(items[0]).left - R(live).left;                                                  // 左侧余量（内容成组靠左后恒为 0，<0 即越界）
        row.minSlack = Math.min(row.minSlack === undefined ? 99 : row.minSlack, r2(slack));
        row.minLead = Math.min(row.minLead === undefined ? 99 : row.minLead, r2(lead));
        if (slack < -0.05 || lead < -0.05) { (row.overflow = row.overflow || []).push(key); row.overflowPx = row.overflowPx || {}; row.overflowPx[key] = r2(Math.min(slack, lead)); }
      }
    }
    if (!row.speedW && !row.plainW) return null;
    row.fs = getComputedStyle(box).fontSize;
    row.speedW = [...new Set(row.speedW || [])];
    row.plainW = [...new Set(row.plainW || [])];
    row.turnL = [...new Set(row.turnL || [])];
    row.plainTurnL = [...new Set(row.plainTurnL || [])];
    row.overflow = row.overflow || [];
    row.overflowPx = row.overflowPx || {};
    return row;
  };
  const res = {};
  const setVar = v => { if (v) document.documentElement.style.setProperty('--ui-font-size', v); else if (save.rootVar) document.documentElement.style.setProperty('--ui-font-size', save.rootVar); else document.documentElement.style.removeProperty('--ui-font-size'); };
  const baseUi = getComputedStyle(document.documentElement).getPropertyValue('--ui-font-size').trim() || '14px';
  const barMain = bar && bar.querySelector('.zu-main');
  const speed = barMain && barMain.querySelector('.it.zu-speed');
  const barOk = !!(speed && speed.querySelector('.zu-live'));
  const origLive = barOk ? speed.querySelector('.zu-live').outerHTML : null;
  const save = { barStyle: bar ? bar.getAttribute('style') : null, barCls: bar ? bar.className : null, rootVar: document.documentElement.style.getPropertyValue('--ui-font-size') };
  const tsbSave = tsb ? { cls: tsb.className, live: tsb.querySelector('.zu-live') ? tsb.querySelector('.zu-live').outerHTML : null, prev: tsb.previousElementSibling } : null;
  const stub = zuFitStubHost();
  try {
    stub.begin(barOk ? speed : null, tsb);   // 文本度量桩化：量测盒子（条面速度格/精简 chip）子树的盒与 Range 读数确定
    if (barOk) {
      bar.style.display = '';
      const lock = Math.round(R(bar.parentElement).width) + 'px';
      const tiers = [
        ['默认 宽裕', [], null, ''], ['默认 中等', ['zu-tight'], null, ''], ['默认 紧张', ['zu-tight', 'zu-narrow'], null, ''], ['默认 极窄', ['zu-tight', 'zu-narrow'], '1', ''],
        ['药丸 宽裕', ['zu-pill'], null, 'pill'], ['药丸 中等', ['zu-pill', 'zu-speed-mid'], null, 'pill'], ['药丸 紧张', ['zu-pill', 'zu-speed-tight'], null, 'pill'],
      ];
      const setFace = html => {
        const cur = speed.querySelector('.zu-live');
        if (cur) cur.outerHTML = '<span class="zu-live zu-sky">' + html + '</span>'; else speed.insertAdjacentHTML('beforeend', '<span class="zu-live zu-sky">' + html + '</span>');
      };
      for (const ui of [null, '11px', '20px']) {
        setVar(ui);
        for (const [name, cls, min, mode] of tiers) {
          bar.className = 'zusage-root' + (mode === 'pill' ? ' zu-pill' : ' zu-in') + cls.map(c => ' ' + c).join('');
          bar.style.minWidth = mode === 'pill' ? '' : lock;
          bar.style.maxWidth = mode === 'pill' ? '' : lock;
          if (min) speed.dataset.zuSpeedMin = min; else delete speed.dataset.zuSpeedMin;
          const turn = barMain.querySelector('.it[data-zu-key="turn"]');
          res[(ui || baseUi) + ' ' + name] = measure(speed, setFace, turn);
        }
      }
    }
    if (tsb) {
      const setFace = html => {
        const cur = tsb.querySelector('.zu-live');
        if (cur) cur.outerHTML = '<span class="zu-live zu-sky">' + html + '</span>'; else tsb.insertAdjacentHTML('beforeend', '<span class="zu-live zu-sky">' + html + '</span>');
      };
      for (const ui of [null, '11px', '20px']) {
        setVar(ui);
        for (const [name, cls] of [['精简 宽裕', ''], ['精简 中等', 'zu-speed-mid'], ['精简 紧张', 'zu-speed-tight']]) {
          tsb.className = 'zu-tsb' + (cls ? ' ' + cls : '');
          res[(ui || baseUi) + ' ' + name] = measure(tsb, setFace, tsbSave.prev);
        }
      }
    }
    const fontSource = barOk ? speed : tsb;
    return { meta: { uiFont: baseUi, dpr: devicePixelRatio, font: getComputedStyle(fontSource).fontFamily.slice(0, 90),
      platform: navigator.platform || '', lang: document.documentElement.lang || '', hidden: document.hidden }, tiers: res };
  } finally {
    stub.end(barOk ? speed : null, tsb);   // 先拆桩再还原 DOM
    setVar(null);
    if (bar) {
      bar.setAttribute('style', save.barStyle || '');
      bar.className = save.barCls;
      if (origLive) {
        const cur = speed.querySelector('.zu-live');
        if (cur) cur.outerHTML = origLive; else speed.insertAdjacentHTML('beforeend', origLive);
      }
      if (speed) delete speed.dataset.zuSpeedMin;
    }
    if (tsb) {
      tsb.className = tsbSave.cls;
      const cur = tsb.querySelector('.zu-live');
      if (tsbSave.live) { if (cur) cur.outerHTML = tsbSave.live; else tsb.insertAdjacentHTML('beforeend', tsbSave.live); }
      else if (cur) cur.remove();
    }
  }
})()
