'use strict';
/* 模型名缩字号 fitModelNames（02 分片）的读写分轮（DOM 性能批）。
 * 原实现逐节点「读宽 → 清字号 → 读初始字号 → 设 nowrap → 读溢出 → 写下一档 → 读溢出 …」：N 个节点各降 S 档就是
 * N×S 次「写后读」（每次都把布局强制进本回调）。现在先批量读写入面（零宽跳过、清字号、读初始字号、nowrap），
 * 再按轮统一读溢出、只给仍溢出的项写下一档——强制布局次数随轮数走，不随节点数×档数走。
 * 这里用确定性的文本宽度模型做差分：最终字号、nowrap、零宽跳过、10px 地板、分数字号、自然字号放得下时不写字号，
 * 逐节点与原逐节点算法（文内的参考实现）相同；共享弹性宽度（一项缩字号会挤动别的项）的容器整批退回原算法。 */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');

const SRC = sliceOverlay('  /* 模型名按实际宽度缩小至不低于 10px', '  /* 只按筛选栏和左卡量尺寸', { file: 'src/overlay/02-store-bridge-and-speed-v2.js' });

/* 参考实现：原逐节点算法（逐字保留，只把 getComputedStyle 换成夹具注入），差分基准 */
function fitModelNamesRef(ctx) {
  const root = ctx.root, getComputedStyle = ctx.getComputedStyle;
  if (!root || !root.querySelectorAll) return;
  const nodes = root.querySelectorAll('.zu-model-fit');
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (!el.style || !el.clientWidth) continue;
    el.style.removeProperty('font-size');
    const initial = parseFloat(getComputedStyle(el).fontSize) || 14;
    el.style.setProperty('white-space', 'nowrap', 'important');
    for (let size = Math.floor(initial); el.scrollWidth > el.clientWidth + 1 && size > 10;)
      el.style.setProperty('font-size', (--size) + 'px', 'important');
  }
}

/* 确定性宽度模型：CJK 每字 1 个字号宽、拉丁 0.55、空格 0.3；clientWidth 可被「容器」改写（共享弹性宽度） */
function textWidth(text, size) {
  let w = 0;
  for (const ch of text) w += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? size : (ch === ' ' ? 0.3 * size : 0.55 * size);
  return Math.round(w * 100) / 100;
}
function world(opts = {}) {
  const log = { phases: 0, dirty: false, reads: 0, writes: 0 };
  const touch = () => { if (log.dirty) { log.phases++; log.dirty = false; } log.reads++; };
  const nodes = [];
  function make(text, width, base) {
    const el = { text, width, base, style: null };
    el.style = {
      props: {},
      removeProperty(k) { delete this.props[k]; log.dirty = true; log.writes++; },
      setProperty(k, v) { this.props[k] = v; log.dirty = true; log.writes++; },
    };
    Object.defineProperty(el, 'clientWidth', { get() {
      touch();
      let w = el.width;
      if (opts.share) {   // 同一容器里的项平分剩余宽度：别的项当前占得越宽，自己越窄
        for (const o of nodes) if (o !== el) w -= Math.max(0, o.scrollWidthRaw() - 40);
        w = Math.max(40, w);
      }
      return w;
    } });
    el.scrollWidthRaw = () => textWidth(el.text, el.style.props['font-size'] ? parseFloat(el.style.props['font-size']) : el.base);
    Object.defineProperty(el, 'scrollWidth', { get() { touch(); return el.scrollWidthRaw(); } });
    nodes.push(el);
    return el;
  }
  const ctx = {
    log, make,
    getComputedStyle: (el) => ({ fontSize: (el.style.props['font-size'] ? parseFloat(el.style.props['font-size']) : el.base) + 'px' }),
    root: { querySelectorAll: (sel) => (sel === '.zu-model-fit' ? nodes.slice() : []) },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC + '\nthis.fitModelNames = fitModelNames;', ctx, { filename: 'fit-model-names-slice.js' });
  return ctx;
}
const snapshot = (ctx) => ctx.root.querySelectorAll('.zu-model-fit').map((el) => [el.style.props['font-size'], el.style.props['white-space']]);
/* 可复现的伪随机（mulberry32）：同一组种子生成同一批用例 */
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const NAMES = ['glm-4.6', 'GLM-4.7 深度思考', 'claude-sonnet-4-5-20250929', '通义千问 Max', 'qwen3-max-preview', 'deepseek-reasoner', 'o3-mini', 'Gemini 2.5 Pro 预览', 'kimi-k2-thinking', 'MiniMax-M2', 'gpt-5.1-codex-max', '文心一言 4.5 Turbo'];

function build(ctx, spec) { for (const [text, width, base] of spec) ctx.make(text, width, base); }
function randomSpec(seed, n) {
  const r = rng(seed), spec = [];
  for (let i = 0; i < n; i++) {
    const text = r() < 0.2 ? '' : NAMES[Math.floor(r() * NAMES.length)].repeat(1 + Math.floor(r() * 3));
    const width = r() < 0.12 ? 0 : Math.round(40 + r() * 420);
    const base = r() < 0.3 ? [13.5, 12.25, 14.5, 11.75][Math.floor(r() * 4)] : 12 + Math.floor(r() * 5);
    spec.push([text, width, base]);
  }
  return spec;
}

test('fitModelNames：600 组随机混合中英文长短名 × 分数字号 × 零宽，最终字号与 nowrap 逐节点等于原逐节点算法', () => {
  for (let seed = 1; seed <= 600; seed++) {
    const spec = randomSpec(seed, 1 + Math.floor(rng(seed * 7919)() * 12));
    const a = world(), b = world();
    build(a, spec); build(b, spec);
    a.fitModelNames(a.root);
    fitModelNamesRef(b);
    assert.deepEqual(snapshot(a), snapshot(b), 'seed ' + seed + '：逐节点结果与原算法相同');
  }
});

test('fitModelNames：12 个都要降 5 档的节点，「写后读」次数从 节点数×档数 降到 轮数级；零宽节点不写不读溢出', () => {
  const spec = NAMES.slice(0, 12).map((text) => [text.repeat(4), 150, 14]);   // 10px 也放不下：一路降到底
  const a = world(); build(a, spec);
  a.fitModelNames(a.root);
  const fonts = snapshot(a).map((s) => s[0]);
  assert.ok(fonts.every((f) => f === '9px' || f === '10px' || (f && parseFloat(f) <= 9)), '夹具：12 个都降到底 ' + JSON.stringify(fonts));
  // 原算法同样输入的「写后读」次数
  const b = world(); build(b, spec);
  fitModelNamesRef(b);
  assert.ok(b.log.phases >= 12 * 4, '原算法每节点每档一次写后读（实测 ' + b.log.phases + '）');
  assert.ok(a.log.phases <= 10, '分轮后写后读次数随轮数走（实测 ' + a.log.phases + '）');
  // 零宽节点：跳过，不写 nowrap、不读溢出
  const c = world(); c.make('glm', 0, 14); c.make('x'.repeat(200), 60, 14);
  c.fitModelNames(c.root);
  assert.deepEqual(snapshot(c), [[undefined, undefined], ['10px', 'nowrap']], '零宽节点原样不动');
});

test('fitModelNames：自然字号放得下的节点不写字号；刚好溢出 1px 以内容差不降档', () => {
  const a = world();
  const fit = a.make('abcdef', Math.ceil(textWidth('abcdef', 14)), 14);            // 恰好放得下
  const slack = a.make('ghijkl', textWidth('ghijkl', 14) + 1, 14);                 // 溢出量恰为 1px（容差内，不降档）
  const over = a.make('mnopqr', textWidth('mnopqr', 14) - 2, 14);                  // 溢出 2px：降一档
  a.fitModelNames(a.root);
  assert.equal(fit.style.props['font-size'], undefined, '放得下：不写字号');
  assert.equal(slack.style.props['font-size'], undefined, '+1px 容差内：不降档');
  assert.ok(over.style.props['font-size'] && parseFloat(over.style.props['font-size']) < 14, '溢出 2px：降档');
  assert.equal(fit.style.props['white-space'], 'nowrap', '放得下的节点也设 nowrap（与原算法一致）');
});

test('fitModelNames：共享弹性宽度的容器（一项缩字号会挤动别的项）整批退回原逐节点算法，结果逐节点相同', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const spec = randomSpec(seed + 500, 2 + Math.floor(rng(seed * 104729)() * 6));
    const a = world({ share: true }), b = world({ share: true });
    build(a, spec); build(b, spec);
    a.fitModelNames(a.root);
    fitModelNamesRef(b);
    assert.deepEqual(snapshot(a), snapshot(b), 'seed ' + seed + '：共享弹性宽度下与原算法逐节点相同');
  }
});

test('fitModelNames：没有 .zu-model-fit、缺 style、根上没有 querySelectorAll 时零读写', () => {
  const a = world();
  a.fitModelNames(a.root);
  a.fitModelNames(null); a.fitModelNames({});
  a.make('abc', 100, 14).style = null;
  a.fitModelNames(a.root);
  assert.deepEqual([a.log.reads, a.log.writes], [0, 0]);
});
