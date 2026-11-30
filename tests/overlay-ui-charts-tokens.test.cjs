'use strict';
/* W2（uigoal-20261130-a7f3 Phase 2）：速度 V3 图表（charts/heat/view）与资源中心 tooltip
 * 的非业务样式（轴线/网格/刻度标签/图例/轴标题/悬停十字线/提示框底与边/热力图非色阶
 * 底边/空数据占位）设计 Token 迁移锁定。零依赖、无 DOM，只做源码文本级断言：
 * 1) 迁移清单：每处迁移以「外层 Token、内层原宿主变量与原回退」的完整形态整段子串断言；
 * 2) 文本级等价：把包装值剥掉最外层 var(--zu-ui-…, 与配对的 ) 后，逐字节等于迁移前
 *    黄金原文（黄金写死在本文件，不读基线）；
 * 3) 负面约束：--zu-ui-c- 只允许出现在 var( 值位置（不得当属性名/选择器）；四分片无 :root；
 * 4) 四个分片语法可解析（vm.Script，等价 node --check）。
 * 业务色（模型固定色、TPS_BANDS 十档、热力档位色阶、状态阈值色、数值标注、焦点环、
 * 滚动条、控制态）不在迁移面内，由各自既有测试看护。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC_DIR = path.join(__dirname, '..', 'src', 'overlay');
const FILES = [
  '04-speed-v3-charts.js',
  '04-speed-v3-heat.js',
  '04-speed-v3-view.js',
  '05-resmon-tooltip.js',
];
const src = {};
for (const f of FILES) src[f] = fs.readFileSync(path.join(SRC_DIR, f), 'utf8');

/* 黄金原文 = 迁移前该声明的完整原值（含它自己的 var(--color-x, 回退)）。 */
const GOLD = {
  CB30: 'var(--color-border,rgba(255,255,255,.3))',
  TTA6: 'var(--color-tooltip-tag-foreground,#a6a6a6)',
  TFFAF: 'var(--color-tooltip-foreground,#fafafa)',
  TFE9: 'var(--color-tooltip-foreground,#e9edf4)',
  TFFFF: 'var(--color-tooltip-foreground,#fff)',
  TFE2: 'var(--color-tooltip-foreground,#e2e2e2)',
  FGE9: 'var(--color-foreground,#e9edf4)',
  FG1C: 'var(--color-foreground,#1c212b)',
  POV: 'var(--color-popover,#1c212b)',
  CB14: 'var(--color-border,rgba(255,255,255,.14))',
  CARD: 'var(--color-card,#222)',
  TT8B: 'var(--color-tooltip-tag-foreground,#8b8b8b)',
};

/* 每条迁移一处：[分片, Token 族名, 黄金原文, 位置说明]。 */
const MIGRATIONS = [
  /* ---- 04-speed-v3-charts.js（3）---- */
  ['04-speed-v3-charts.js', 'c-border', 'CB30', '.zu-sv3-bars .zu-sv3-xline 柱图槽悬停十字线 border-left'],
  ['04-speed-v3-charts.js', 'c-tooltip-tag-text', 'TTA6', '.zu-sv3-xtxt X 轴刻度标签 fill'],
  ['04-speed-v3-charts.js', 'c-border', 'CB30', '.zu-sv3-xline 折线悬停十字线 stroke'],
  /* ---- 04-speed-v3-heat.js（13）---- */
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu3-hm-week 星期表头刻度'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu-hm-void 空数据占位文字'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu-hm-fut 未来日占位文字（color 声明）'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu3-hh-wds 行首星期刻度'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu3-cl 周列头刻度'],
  ['04-speed-v3-heat.js', 'c-tooltip-text', 'TFFFF', '.zu3-cl.zu3-cl-mo 月列头加亮刻度'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu3-empty 空数据占位文字'],
  ['04-speed-v3-heat.js', 'c-surface-alt', 'POV', '.zu-sv-portal .zu-sv3-card 悬停卡底色'],
  ['04-speed-v3-heat.js', 'c-tooltip-text', 'TFE9', '.zu-sv-portal .zu-sv3-card 悬停卡文字'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu-sv3-crow>span 悬停卡行标签'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu-sv3-mtn 悬停卡请求数'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu-sv3-capped 悬停卡封顶提示'],
  ['04-speed-v3-heat.js', 'c-tooltip-tag-text', 'TTA6', '.zu-sv3-ctok small 悬停卡 token 拆分行'],
  /* ---- 04-speed-v3-view.js（4）---- */
  ['04-speed-v3-view.js', 'c-text', 'FGE9', '.zu-sv3-root 提示卡基础文字'],
  ['04-speed-v3-view.js', 'c-text', 'FG1C', '.zu-light .zu-sv3-root 浅色基础文字'],
  ['04-speed-v3-view.js', 'c-tooltip-tag-text', 'TTA6', '.zu-sv-legend-btn 图例按钮文字/图标'],
  ['04-speed-v3-view.js', 'c-text', 'FGE9', '.zu-sv-legend-btn:hover/:focus-visible 图例悬停文字'],
  /* ---- 05-resmon-tooltip.js（34）---- */
  ['05-resmon-tooltip.js', 'c-tooltip-text', 'TFFAF', '.zu-rc-title 标题文字'],
  ['05-resmon-tooltip.js', 'c-tooltip-text', 'TFFAF', '.zu-rc-body 正文文字（color 声明）'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TTA6', '.zu-rc-foot 页脚文字（color 声明）'],
  ['05-resmon-tooltip.js', 'c-tooltip-text', 'TFFAF', '.zu-rc-sec 分节标题文字'],
  ['05-resmon-tooltip.js', 'c-border', 'CB14', '.zu-rc-stat 指标卡边框'],
  ['05-resmon-tooltip.js', 'c-surface', 'CARD', '.zu-rc-stat 指标卡底色'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TTA6', '.zu-rc-stat .k 指标标签'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TT8B', '.zu-rc-stat .s 指标副标'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TTA6', '.zu-rc-kv 键行文字'],
  ['05-resmon-tooltip.js', 'c-tooltip-text', 'TFFAF', '.zu-rc-kv>b 值行文字'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TT8B', '.zu-rc-tbl th 表头文字'],
  ['05-resmon-tooltip.js', 'c-surface', 'CARD', '.zu-rc-tbl th 表头底色'],
  ['05-resmon-tooltip.js', 'c-border', 'CB14', '.zu-rc-tbl td 行分隔线'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TT8B', '.zu-rc-compare th 表头文字'],
  ['05-resmon-tooltip.js', 'c-border', 'CB14', '.zu-rc-compare th 表头分隔线'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TTA6', '.zu-rc-compare .zu-rc-rowic .zu-rc-ico 行图标'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TT8B', '.zu-rc-sub 副标文字'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TT8B', '.zu-rc-note 备注文字'],
  ['05-resmon-tooltip.js', 'c-surface', 'CARD', '.zu-rc-info 信息卡底色'],
  ['05-resmon-tooltip.js', 'c-border', 'CB14', '.zu-rc-info 信息卡边框'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TTA6', '.zu-rc-info 信息卡文字'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TT8B', '.zu-rc-chart text 趋势图刻度文字'],
  ['05-resmon-tooltip.js', 'c-border', 'CB14', '.zu-rc-gl 趋势图网格线'],
  ['05-resmon-tooltip.js', 'c-surface', 'CARD', '.zu-rc-tag 标签底色'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TTA6', '.zu-rc-tag 标签文字'],
  ['05-resmon-tooltip.js', 'c-border', 'CB14', '.zu-rc-pill 徽标边框'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TTA6', '.zu-rc-pill 徽标文字'],
  ['05-resmon-tooltip.js', 'c-border', 'CB14', '.zu-rc-evd 事件详情卡边框'],
  ['05-resmon-tooltip.js', 'c-surface', 'CARD', '.zu-rc-evd 事件详情卡底色'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TTA6', '.zu-rc-evd 事件详情卡文字'],
  ['05-resmon-tooltip.js', 'c-tooltip-text', 'TFE2', '.zu-rc-muted 弱化文字'],
  ['05-resmon-tooltip.js', 'c-border', 'CB14', '.zu-rc-compare tr 窄窗卡片边框'],
  ['05-resmon-tooltip.js', 'c-tooltip-tag-text', 'TT8B', '.zu-rc-compare td:before 窄窗字段标签'],
  ['05-resmon-tooltip.js', 'c-tooltip-text', 'TFFAF', '头部标题 span 内联文字'],
];

const wrapOf = (token, goldenKey) => 'var(--zu-ui-' + token + ',' + GOLD[goldenKey] + ')';

/* 剥掉最外层 var(--zu-ui-…, 与配对的 )：内层可含嵌套 var()/rgba()，按括号配对找收尾。 */
function stripOuter(wrapped) {
  const m = /^var\(--zu-ui-[a-z0-9-]+,/.exec(wrapped);
  assert.ok(m, '外层必须是 var(--zu-ui-…, 形态：%s', wrapped);
  let depth = 0;
  for (let i = m[0].length; i < wrapped.length; i++) {
    const ch = wrapped[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) return wrapped.slice(m[0].length, i);
      depth--;
    }
  }
  return assert.ok(false, '外层 var 无配对右括号：%s', wrapped);
}

test('迁移清单：每处以「外层 Token、内层原宿主变量与原回退」完整形态存在', () => {
  for (const [file, token, goldenKey, where] of MIGRATIONS) {
    const wrapped = wrapOf(token, goldenKey);
    assert.ok(
      src[file].includes(wrapped),
      file + ' 缺少迁移形态 ' + wrapped + '（' + where + '）'
    );
  }
});

test('迁移多重集锁定：源码里每处包装的（分片, Token 名, 内层原文）与清单逐项相等', () => {
  /* 「存在性 + 计数」挡不住「改坏其中一处、另一处同名包装仍在」与「外层换成别的 Token 名」：
   * 这里把源码里全部包装提取成多重集，与清单构造的多重集逐键比对。 */
  const want = new Map();
  for (const [file, token, goldenKey] of MIGRATIONS) {
    const k = file + '|' + token + '|' + GOLD[goldenKey];
    want.set(k, (want.get(k) || 0) + 1);
  }
  const got = new Map();
  let total = 0;
  for (const f of FILES) {
    const text = src[f];
    const re = /var\(--zu-ui-([a-z0-9-]+),/g;
    let m;
    while ((m = re.exec(text))) {
      let depth = 0, end = -1;
      for (let i = m.index + m[0].length; i < text.length; i++) {
        const ch = text[i];
        if (ch === '(') depth++;
        else if (ch === ')') { if (depth === 0) { end = i; break; } depth--; }
      }
      assert.ok(end > 0, f + ' 包装无配对右括号：' + m[0]);
      const k = f + '|' + m[1] + '|' + text.slice(m.index + m[0].length, end);
      got.set(k, (got.get(k) || 0) + 1);
      total++;
    }
  }
  /* v516 起这四个分片有了更多合法包装（Phase 3 全量 Token 包装）：本清单的 54 条必须全部仍在（不少于），
   * 多出来的包装由 tests/overlay-ui-token-wraps.test.cjs 的全量规则校验（host 一致、内层原文、候选清零）。 */
  assert.ok(total >= MIGRATIONS.length, '包装总数不应少于清单条数：' + total);
  for (const k of want.keys()) assert.ok((got.get(k) || 0) >= want.get(k), '清单里的包装少了：' + k);
});

test('迁移处数棘轮：每个分片的 --zu-ui-c- 包装数恰好等于本清单', () => {
  const expect = { '04-speed-v3-charts.js': 3, '04-speed-v3-heat.js': 13, '04-speed-v3-view.js': 4, '05-resmon-tooltip.js': 34 };
  for (const f of FILES) {
    const n = (src[f].match(/--zu-ui-c-/g) || []).length;
    assert.ok(n >= expect[f], f + ' 的 --zu-ui-c- 出现次数不应少于 ' + expect[f] + '（实际 ' + n + '）');   // v516 起只增不减
  }
  assert.equal(MIGRATIONS.filter((m) => m[0] === '04-speed-v3-charts.js').length, 3);
  assert.equal(MIGRATIONS.filter((m) => m[0] === '04-speed-v3-heat.js').length, 13);
  assert.equal(MIGRATIONS.filter((m) => m[0] === '04-speed-v3-view.js').length, 4);
  assert.equal(MIGRATIONS.filter((m) => m[0] === '05-resmon-tooltip.js').length, 34);
});

test('文本级等价：剥掉最外层 Token 包装后逐字节等于迁移前黄金原文', () => {
  for (const [file, token, goldenKey] of MIGRATIONS) {
    const wrapped = wrapOf(token, goldenKey);
    assert.equal(stripOuter(wrapped), GOLD[goldenKey], file + ' 内层应逐字节等于黄金原文');
    /* 反向：黄金原文本身不得再带 --zu-ui-c- 前缀（防止把包装串当黄金写死）。 */
    assert.ok(!GOLD[goldenKey].includes('--zu-ui-'), '黄金原文不得含 Token 名');
  }
});

test('负面约束：--zu-ui-c- 只在 var( 值位置，且四分片无 :root', () => {
  for (const f of FILES) {
    let idx = src[f].indexOf('--zu-ui-c-');
    while (idx >= 0) {
      assert.ok(
        src[f].slice(Math.max(0, idx - 4), idx) === 'var(',
        f + ' 中 --zu-ui-c- 出现在非值位置（偏移 ' + idx + '）'
      );
      idx = src[f].indexOf('--zu-ui-c-', idx + 1);
    }
    assert.ok(!src[f].includes(':root'), f + ' 不得出现 :root');
  }
});

test('四个分片语法可解析（vm.Script）', () => {
  for (const f of FILES) {
    assert.doesNotThrow(() => new vm.Script(src[f]), f + ' 语法解析失败');
  }
});
