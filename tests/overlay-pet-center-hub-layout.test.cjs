'use strict';
/* tests/overlay-pet-center-hub-layout.test.cjs —— 伙伴中心四区（05-pet-center-ui 注入层 ZU_PET_CENTER_HUB_CSS）
 * 的真实浏览器布局守卫。
 *
 * 为什么需要它：宠物套件都跑在 vm + 假 DOM（tests/helpers/pc4-dom.cjs）上，量不了层叠与几何。06 分片的通用行
 * 规则 .zu-pet3-row（0,2,0）与 .zu-pet3-row span{flex:1 1 auto;display:grid}（0,2,1）晚于 hub 样式表生效：
 * 同优先级后者赢、带 span 的更高，早期 .zu-pe4-*（0,2,0）与陪伴区一个无样式的包装 span 因此被整片压掉——
 * 充当控件容器的 span 变成 grid 并与标签平分行宽（城市输入框/搜索/取消各占一行、地点名与清空按钮上下叠、
 * 预览名称与模式小字分两行、免打扰起止两个时间下拉各占一行且套不上统一外观）。v760 修复后凡要盖过行规则的
 * 选择器一律抬到 (0,3,1) 以上，不依赖样式表先后。
 *
 * 怎么测：隔离 Chromium（tests/helpers/pill-theme-fixture.cjs）里经公开路径打开「设置 → 像素伙伴 → 页签」，
 * 读计算样式与几何。不断言具体像素宽（字体因平台而异），只断言布局关系：谁和谁同一行、谁没被拉成整行、
 * 右缘/左缘对齐、层叠结果。夹具有两张卡片、两个设置面板，而环境面板是单例（只挂在最后构建的那个面板里），
 * 所以先找到它。无 Chromium / Node WebSocket 时整文件显式跳过。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  skipReason, startBrowser, reset, openSettingsPanel,
} = require('./helpers/pill-theme-fixture.cjs');

const FRAME = 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))';

/* 重置夹具并打开「像素伙伴」，停在环境页签。夹具有两张卡片、两个设置面板，而环境面板是单例（只挂在最后
 * 构建的那个面板里），所以逐个面板找。 */
async function openHub(b, width) {
  await reset(b, { width, narrow: width < 1200 });
  for (const idx of (width < 1200 ? [0] : [0, 1])) {
    await openSettingsPanel(b, idx);
    await b.evaluate(`document.querySelector('.zu-navitem[data-sec="mascot"]').click()`);
    await b.waitFor(`!!document.querySelector('.zu-pet3-tab[data-pane="environment"]')`, '伙伴中心页签未挂载', 400);
    const mounted = await b.evaluate(`[...document.querySelectorAll('.zu-pe4-host')].some(h => h.children.length === 1)`);
    if (!mounted) continue;
    await pickTab(b, 'environment');
    await b.waitFor(PANEL_SETTLED, '设置面板的打开过渡没有结束', 400);
    await b.evaluate(FRAME);
    return;
  }
  assert.fail('没有一个设置面板挂上了环境面板');
}
async function pickTab(b, tab) {
  await b.evaluate(`document.querySelector('.zu-pet3-tab[data-pane="${tab}"]').click()`);
  await b.waitFor(`(() => { const p = document.querySelector('#zu-pet4-pane-${tab}'); return !!p && p.hidden === false; })()`, `页签 ${tab} 没有切过去`);
  await b.evaluate(FRAME);
}
/* 面板打开有一段从约 99% 放大到 100% 的过渡，中途量到的尺寸都被等比缩小：等到缩放回到 1 再量。 */
const PANEL_SETTLED = `(() => {
  const tf = getComputedStyle(document.querySelector('.zu-settings')).transform;
  if (tf === 'none') return true;
  const m = new DOMMatrixReadOnly(tf);
  return Math.abs(m.a - 1) < 0.001 && Math.abs(m.d - 1) < 0.001;
})()`;
/* 页面侧量测工具：盒（左右上下宽高）与计算样式，经 evaluate 字符串内联。 */
const HELPERS = `
  const cs = (el) => getComputedStyle(el);
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, cy: r.top + r.height / 2 }; };
  const sameRow = (a, z) => !!a && !!z && Math.abs(a.cy - z.cy) <= 3;
`;
const sameRow = (a, z, what) => assert.ok(Math.abs(a.cy - z.cy) <= 3, `${what}应在同一行：${JSON.stringify(a)} 对 ${JSON.stringify(z)}`);
const sameEdge = (a, z, edge, what) => assert.ok(Math.abs(a[edge] - z[edge]) <= 1, `${what}应${edge === 'r' ? '右' : '左'}缘对齐：${a[edge]} 对 ${z[edge]}`);

/* 环境页·天气卡片全部量测点。取消按钮按加载中态强制显示（夹具里天气请求没有回执，状态不保证停在加载中）。 */
const ENV = `(() => { ${HELPERS}
  const card = document.querySelector('.zu-pe4-weather');
  const q = (sel) => card.querySelector(sel);
  q('.zu-pe4-cancel').hidden = false;
  const view = q('.zu-pe4-view');
  return {
    overflow: card.scrollWidth - card.clientWidth,
    cityLabel: box(q('.zu-pe4-cityrow > span:first-child')),
    pair: { display: cs(q('.zu-pe4-citypair')).display, ...box(q('.zu-pe4-citypair')) },
    input: box(q('.zu-pe4-city')), search: box(q('.zu-pe4-search')), cancel: box(q('.zu-pe4-cancel')),
    pickedLabel: box(q('.zu-pe4-pickedrow > span:first-child')),
    picked: { display: cs(q('.zu-pe4-picked')).display, ...box(q('.zu-pe4-picked')) },
    place: box(q('.zu-pe4-picked-label')), clear: box(q('.zu-pe4-clearcity')),
    status: box(q('.zu-pe4-status')), refresh: box(q('.zu-pe4-refresh')),
    refreshSel: box(q('[data-cfg="environment.weather.refreshMode"]')), scopeSel: box(q('[data-cfg="environment.weather.effectScope"]')),
    wrapDisplay: cs(q('.zu-pe4-prevwrap')).display, prevName: box(q('.zu-pe4-prev-name')), prevMode: box(q('.zu-pe4-prev-mode')), prevCanvas: box(q('.zu-pe4-prev-canvas')),
    viewStyle: cs(view).flexDirection + '/' + cs(view).flexWrap,
    cursor: [q('.zu-pe4-cityrow'), q('.zu-pe4-pickedrow'), q('.zu-pe4-statusrow')].map(el => cs(el).cursor),
    gridCtl: [...card.querySelectorAll('span[class]')].filter(s => s.querySelector('input,select,button') && cs(s).display === 'grid').map(s => s.className),
  };
})()`;

test('pet center hub layout (isolated fixture)', { skip: skipReason, timeout: 180000 }, async t => {
  const b = await startBrowser(t);

  for (const width of [1200, 900]) {
    const view = `视口 ${width}px`;

    await t.test(`${view} 环境页·城市行：标签居左，输入框与搜索/取消同一行贴右，按钮不被拉成整行`, async () => {
      await openHub(b, width);
      const g = await b.evaluate(ENV);
      assert.equal(g.pair.display, 'flex', '城市输入组是横向弹性布局，不是被通用规则压成的 grid');
      assert.ok(g.input.w >= 180, `城市输入框应有可用宽度（实际 ${g.input.w}）`);
      sameRow(g.input, g.search, '输入框与搜索按钮');
      sameRow(g.search, g.cancel, '搜索与取消按钮');
      assert.ok(g.search.w < 120, `搜索按钮按内容定宽，不被拉成整行（实际 ${g.search.w}）`);
      assert.ok(g.cancel.w < 120, `取消按钮按内容定宽（实际 ${g.cancel.w}）`);
      sameEdge(g.pair, g.refreshSel, 'r', '城市输入组与下方下拉框');
      sameEdge(g.cityLabel, g.pickedLabel, 'l', '「城市」与「已选地点」标签');
    });

    await t.test(`${view} 环境页·已选地点与状态行：地点名挨着清空按钮，状态文字与刷新按钮垂直居中`, async () => {
      const g = await b.evaluate(ENV);
      assert.equal(g.picked.display, 'flex', '已选地点组是横向弹性布局');
      sameRow(g.place, g.clear, '地点名与清空按钮');
      assert.ok(g.clear.w < 140, `清空按钮按内容定宽（实际 ${g.clear.w}）`);
      sameEdge(g.picked, g.refreshSel, 'r', '已选地点组与下方下拉框');
      sameRow(g.status, g.refresh, '状态文字与立即刷新');
      sameEdge(g.cityLabel, g.status, 'l', '「城市」标签与状态文字');
    });

    await t.test(`${view} 环境页·预览标注：名称在左、模式小字在右，同一行`, async () => {
      const g = await b.evaluate(ENV);
      assert.equal(g.wrapDisplay, 'block', '预览框是块级容器（grid 容器里的 float 不生效）');
      assert.ok(g.prevName.w > 10 && g.prevMode.w > 10, '标注两侧都有内容');
      sameRow(g.prevName, g.prevMode, '预览名称与模式小字');
      assert.ok(g.prevMode.l >= g.prevName.r, '模式小字在名称右侧');
      sameEdge(g.prevMode, g.prevCanvas, 'r', '模式小字与预览画布');   // 预览框有内边距：贴的是内容盒右缘
      sameEdge(g.prevName, g.prevCanvas, 'l', '预览名称与预览画布');
    });

    await t.test(`${view} 环境页·天气实况：标题独占一行，各项指标横排`, async () => {
      // 夹具里天气请求无回执、实况恒空：按 zuPetEnv.renderView 的类名与顺序补一组节点（层叠只认类名）
      await b.evaluate(`(() => {
        const host = document.querySelector('.zu-pe4-view');
        const add = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; host.appendChild(d); };
        add('zu-pet3-env-view-title', '青岛 · 中国');
        for (const s of ['气温 -0.1°C', '体感 -6°C', '湿度 75%', '风速 22.8 km/h']) add('zu-pet3-env-view-line', s);
      })()`);
      const g = await b.evaluate(`(() => { ${HELPERS}
        const host = document.querySelector('.zu-pe4-view');
        const [title, ...lines] = [...host.children].map(box);
        return { style: cs(host).flexDirection + '/' + cs(host).flexWrap, host: box(host), title, lines };
      })()`);
      assert.equal(g.style, 'row/wrap', '实况容器横排、放不下才换行');
      assert.equal(g.lines.length, 4);
      assert.ok(g.title.w >= g.host.w - 1, `标题独占一行（${g.title.w} 对 ${g.host.w}）`);
      for (const ln of g.lines) sameRow(g.lines[0], ln, '各项指标');
      assert.ok(g.lines[0].t > g.title.b - 1, '指标排在标题下一行');
      // 探针自清：上面补的实况节点用完即删，免得同视口后续子用例（溢出、控件清点）依赖出现顺序
      await b.evaluate(`(() => { const host = document.querySelector('.zu-pe4-view'); while (host.firstChild) host.removeChild(host.firstChild); })()`);
    });

    await t.test(`${view} 环境页·行右侧控件左缘对齐，不可点的行不显示手型，卡片无横向溢出`, async () => {
      const g = await b.evaluate(ENV);
      assert.ok(g.refreshSel.w >= 139 && g.scopeSel.w >= 139, `两个下拉框都达到统一宽度下限（${g.refreshSel.w} / ${g.scopeSel.w}）`);
      sameEdge(g.refreshSel, g.scopeSel, 'l', '刷新方式与效果范围下拉框');
      for (const c of g.cursor) assert.notEqual(c, 'pointer', '没有点击行为的行不该显示手型');
      assert.deepEqual(g.gridCtl, [], '天气卡片里包着控件的 span 没有被压成 grid');
      assert.ok(g.overflow <= 1, `天气卡片不该横向溢出（${g.overflow}）`);
    });
  }

  await t.test('陪伴页·免打扰起止：两个时间下拉与连字符同一行，套上统一外观', async () => {
    await openHub(b, 1200);
    await pickTab(b, 'companion');
    const g = await b.evaluate(`(() => { ${HELPERS}
      const pane = document.querySelector('#zu-pet4-pane-companion');
      const row = pane.querySelector('.zu-pc3-dndrow');
      const [a, sep, z] = [...row.children].slice(1);
      const ref = pane.querySelector('[data-cfg="balance.sourceMode"]');
      const look = (el) => cs(el).borderTopWidth + '/' + cs(el).backgroundColor;
      return { a: box(a), sep: box(sep), z: box(z), ref: box(ref), aLook: look(a), refLook: look(ref), sepGrow: cs(sep).flexGrow, cursor: cs(row).cursor,
        overflow: row.scrollWidth - row.clientWidth };
    })()`);
    sameRow(g.a, g.sep, '起始时间与连字符');
    sameRow(g.sep, g.z, '连字符与结束时间');
    assert.ok(g.a.w < 120 && g.z.w < 120, `时间下拉按内容定宽，不被拉成半行（${g.a.w} / ${g.z.w}）`);
    assert.ok(g.a.r < g.sep.l && g.sep.r <= g.z.l + 0.5, '顺序是 起 – 止');
    sameEdge(g.z, g.ref, 'r', '结束时间与同页其它下拉框');
    assert.equal(g.aLook, g.refLook, '时间下拉的边框与背景和同页其它下拉框一致（不再是浏览器原生外观）');
    assert.equal(g.sepGrow, '0', '连字符不伸长');
    assert.notEqual(g.cursor, 'pointer', '起止行没有点击行为，不该显示手型');
    assert.ok(g.overflow <= 1, `起止行不该横向溢出（${g.overflow}）`);
  });

  await t.test('三个页签·行右侧下拉框统一宽度下限、右缘对齐；带控件的 span 容器都不是 grid', async () => {
    await openHub(b, 1200);
    for (const tab of ['roster', 'companion', 'environment']) {
      await pickTab(b, tab);
      const g = await b.evaluate(`(() => {
        const pane = document.querySelector('#zu-pet4-pane-${tab}');
        const sels = [...pane.querySelectorAll('.zu-pet3-row > select, .zu-pet3-row > input.zu-pet3-text')]
          .filter(el => !el.closest('.zu-pc3-dndrow') && el.getBoundingClientRect().width > 0);   // 夹具里配置未就绪、控件均为禁用态，不影响布局
        return {
          widths: sels.map(el => Math.round(el.getBoundingClientRect().width * 10) / 10),
          rights: sels.map(el => Math.round(el.getBoundingClientRect().right * 10) / 10),
          gridCtl: [...pane.querySelectorAll('span[class]')].filter(s => s.querySelector('input,select,button') && getComputedStyle(s).display === 'grid').map(s => s.className),
          pointerRows: [...pane.querySelectorAll('div.zu-pet3-row')].filter(el => getComputedStyle(el).cursor === 'pointer').map(el => el.className),
        };
      })()`);
      assert.ok(g.widths.length >= 2, `${tab} 页签应至少有两个行内控件可量`);
      for (const w of g.widths) assert.ok(w >= 139, `${tab} 页签行内控件达到宽度下限（实际 ${g.widths}）`);
      assert.ok(Math.max(...g.rights) - Math.min(...g.rights) <= 1, `${tab} 页签行内控件右缘对齐（${g.rights}）`);
      assert.deepEqual(g.gridCtl, [], `${tab} 页签里包着控件的 span 没有被压成 grid`);
      assert.deepEqual(g.pointerRows, [], `${tab} 页签里没有显示手型的不可点行`);
    }
  });
});
