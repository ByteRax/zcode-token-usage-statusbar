'use strict';
/* Phase 3 全量 Token 包装的规则锁。
 * 桌面分片里的宿主颜色引用一律经语义 Token 取值：`var(--zu-ui-c-<T>,var(--color-<host>,…原回退…))`——
 * 宿主变量存在时取值与迁移前逐字节相同，Token 层只提供「换语义不翻全仓」的改写位。
 * 本文件锁包装的形态与完整性（host 一致、无双重包装、回退位内不包装、可映射候选清零、内层写法集合），
 * 不锁取值：取值不变由既有断言经 unwrapTokens 规范化后继续成立、以及实机验收保证。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart, SRC_DIR, scanColorRefs } = require('./helpers/overlay-extract.cjs');

const REGISTRY = '00-ui-a-tokens-and-icons.js';
const shards = fs.readdirSync(SRC_DIR).filter((n) => /^\d\d-.*\.js$/.test(n) && n !== REGISTRY).sort();
assert.ok(shards.length >= 30, '桌面分片清单异常：' + shards.length);

/* 注册表单独载入 vm 读取（不依赖 overlay.js 产物）。 */
const registrySandbox = {};
vm.createContext(registrySandbox);
vm.runInContext(fs.readFileSync(path.join(SRC_DIR, REGISTRY), 'utf8'), registrySandbox, { filename: REGISTRY });
const ZU_TOKENS = registrySandbox.ZU_TOKENS;
const colorTokens = Object.keys(ZU_TOKENS.color);
/* 宿主变量名 → Token 名 */
const tokenHosts = new Map(colorTokens.map((k) => [ZU_TOKENS.color[k].host, '--zu-ui-c-' + k]));   // 键是完整宿主变量名（带 --）
const hostOf = new Map(colorTokens.map((k) => ['--zu-ui-' + k, ZU_TOKENS.color[k].host]));

const scan = shards.map((n) => ({ name: n, src: readOverlayPart(n) }));
const result = scan.map((f) => ({ name: f.name, ...scanColorRefs(f.src, tokenHosts) }));
const allWrapped = result.flatMap((r) => r.wrapped.map((w) => ({ ...w, file: r.name })));
const where = (x) => x.file + ':' + x.line;

test('注册表：颜色 Token 名合法、宿主变量以 --color- 开头或显式 null 且不重复（同一宿主变量只对应一个 Token，包装才无歧义）', () => {
  assert.ok(colorTokens.length >= 20);
  for (const k of colorTokens) {
    assert.match(k, /^c-[a-z0-9-]+$/, k);
    /* host 变量要么 --color- 开头、要么显式 null（host:null = 样式表按 fallback 字面量下发，
     * 如 2ada73ae 的 c-env-* 场景色形态；现结构场景色在独立 scene 族，此分支留作该形态的合法性口） */
    const host = ZU_TOKENS.color[k].host;
    assert.ok(host === null || /^--color-[A-Za-z0-9-]+$/.test(host), k + ' host 须为 --color-* 或显式 null：' + host);
  }
  assert.equal(new Set(colorTokens.map((k) => ZU_TOKENS.color[k].host)).size, colorTokens.length);
});

test('颜色 Token 只透传宿主变量、不带注册表回退：读不到宿主变量的文档里包装回落到各处原回退，取值才与迁移前相同', () => {
  /* v516：带注册表回退时，一个 Token 的单一回退会盖掉全仓一百多种各处原有回退写法（移动远控页 1040 处无一相同）。 */
  for (const e of registrySandbox.zuUiDecl().split(';')) {
    const k = e.slice(0, e.indexOf(':'));
    if (!k.startsWith('--zu-ui-c-')) continue;
    const def = ZU_TOKENS.color[k.slice('--zu-ui-'.length)];
    assert.equal(e.slice(e.indexOf(':') + 1), def.host ? 'var(' + def.host + ')' : String(def.fallback), k);
    assert.ok(!(def.host && e.slice(e.indexOf(':') + 1) !== 'var(' + def.host + ')'), k + ' 声明里带了注册表回退');
  }
});

test('每处包装：内层以该 Token 登记的宿主变量开头，且内层不再套 Token（无双重包装）', () => {
  assert.ok(allWrapped.length >= 900, '包装总数异常：' + allWrapped.length);
  for (const w of allWrapped) {
    const host = hostOf.get(w.token);
    assert.ok(host, '包装用了未登记的颜色 Token：' + where(w) + ' ' + w.token);
    assert.ok(w.inner.startsWith('var(' + host + ',') || w.inner.startsWith('var(' + host + ')'), '内层不是该 Token 登记的宿主变量：' + where(w));
    assert.equal(w.inner.indexOf('--zu-ui-'), -1, '内层重复包装：' + where(w));
  }
});

test('候选清零：不存在「宿主变量名能映射到 Token、却还没包装」的 var(--color-…)', () => {
  const bare = result.flatMap((r) => r.bare.map((b) => r.name + ':' + b.line + ' ' + b.expr.slice(0, 60)));
  assert.deepEqual(bare, [], '以下宿主颜色引用未经语义 Token：\n' + bare.join('\n'));
});

test('不可映射的宿主变量（如 --color-popover-border）回退位里不单独包装', () => {
  const hits = result.flatMap((r) => r.inHostFallback.map((x) => r.name + ':' + x.line + ' ' + x.host + ' ← ' + x.token));
  assert.deepEqual(hits, []);
});

test('每处包装都能被机械工具识别（同行括号配对、配对前无字符串边界）', () => {
  const bad = result.flatMap((r) => r.bad.map((b) => r.name + ':' + b.line + ' ' + b.why + ' ' + b.text));
  assert.deepEqual(bad, []);
});

test('非注册表分片里 --zu-ui-c- 只以「带宿主回退的包装」出现：没有裸读 Token，也不出现在注释里', () => {
  for (let i = 0; i < scan.length; i++) {
    let mentioned = 0;
    for (const line of scan[i].src.split('\n')) {
      const st = line.trimStart();
      if (st.startsWith('//')) continue;
      let text = line;
      if (st.startsWith('*') || st.startsWith('/*')) {
        const k = line.indexOf('*/');
        if (k < 0) continue;
        text = line.slice(k + 2);
      }
      mentioned += (text.match(/--zu-ui-c-/g) || []).length;
    }
    assert.equal(mentioned, result[i].wrapped.length, scan[i].name + ' 的 --zu-ui-c- 出现次数与包装数不等');
  }
});

/* ↓ 自动生成（v516 批量包装后的形态快照）：颜色 Token → 内层原文写法集合（不含计数）。
 * 同一 Token 的多种回退字面量是迁移前既有写法的原样保留（浅色主题覆盖行、不同面板各自的兜底色），
 * 统一回退是 specs/ui-design-system.md §11.3 登记的后续债务；新增写法须在此登记并说明取舍。 */
const GOLD_FORMS = {
  // 键是去掉 --zu-ui- 前缀的 Token 名
    /* 账号管家（05-account-hub-capsule）新增消费：套餐代际/徽标紫 = chart-3，链接/进度蓝 = chart-1 */
  'c-chart-1': [
    'var(--color-usage-chart-1,#4099ff)',
  ],
  'c-chart-2': [
    'var(--color-usage-chart-2,#46bf72)',
  ],
  'c-chart-3': [
    'var(--color-usage-chart-3,#7b5ce5)',
  ],
  'c-chart-4': [
    'var(--color-usage-chart-4,#ff5c5c)',
  ],
  'c-chart-5': [
    'var(--color-usage-chart-5,#ff8a30)',
  ],
  'c-chart-6': [
    'var(--color-usage-chart-6,#42c8c8)',
  ],
  'c-accent': [
    /* P7/X14：唯一 `var(--color-brand,#fff)` 写法（hab-wrap 光晕 radial-gradient）已随摆件交互件
     * 删除——按「只许有意增删」从快照收敛，无新增。 */
    'var(--color-brand,#3b82f6)',
    'var(--color-brand,#57c7ff)',
    'var(--color-brand,#57c8ff)',
    'var(--color-brand,#5ac8ff)',
    'var(--color-brand,#8171e8)',
    'var(--color-brand,#a3cfff)',
    'var(--color-brand,rgba(87,200,255,.55))',
  ],
  'c-bg': [
    'var(--color-background,#0f1219)',
    'var(--color-background,#111)',
    'var(--color-background,#13161e)',
    'var(--color-background,#171717)',
    'var(--color-background,#1b0e10)',
    'var(--color-background,#202020)',
    'var(--color-background,rgba(0,0,0,.15))',
    'var(--color-background,rgba(0,0,0,.2))',
  ],
  'c-border': [
    'var(--color-border,#555)',
    'var(--color-border,#666)',
    'var(--color-border,#888)',
'var(--color-border,#ffffff1a)',
    'var(--color-border,rgba(0,0,0,.08))',
    'var(--color-border,rgba(0,0,0,.1))',
    'var(--color-border,rgba(0,0,0,.2))',
    'var(--color-border,rgba(127,127,127,.25))',
    'var(--color-border,rgba(127,127,127,.35))',
    'var(--color-border,rgba(128,128,128,.25))',
    'var(--color-border,rgba(128,128,128,.3))',
    'var(--color-border,rgba(128,128,128,.45))',
    'var(--color-border,rgba(255,255,255,.07))',
    'var(--color-border,rgba(255,255,255,.08))',
    'var(--color-border,rgba(255,255,255,.09))',
    'var(--color-border,rgba(255,255,255,.1))',
    'var(--color-border,rgba(255,255,255,.12))',
    'var(--color-border,rgba(255,255,255,.14))',
    'var(--color-border,rgba(255,255,255,.16))',
    'var(--color-border,rgba(255,255,255,.18))',
    'var(--color-border,rgba(255,255,255,.25))',
    'var(--color-border,rgba(255,255,255,.3))',
    'var(--color-border,transparent)',
  ],
  'c-border-hover': [
'var(--color-border-hover,#ffffff26)',
    'var(--color-border-hover,rgba(15,23,42,.24))',
    'var(--color-border-hover,rgba(255,255,255,.22))',
    'var(--color-border-hover,rgba(255,255,255,.24))',
  ],
  'c-danger': [
    'var(--color-destructive,#d8482f)',
    'var(--color-destructive,#ef4444)',
    'var(--color-destructive,#f87171)',
    'var(--color-destructive,#ff2d55)',
    'var(--color-destructive,#ff5c77)',
    'var(--color-destructive,#ff6b57)',
    'var(--color-destructive,#ff8a73)',
  ],
  'c-focus': [
    'var(--color-input-border-focused,#57c8ff)',
    'var(--color-input-border-focused,var(--color-border,#888))',
    'var(--color-input-border-focused,var(--color-brand,#57c7ff))',
    'var(--color-input-border-focused,var(--color-brand,#57c8ff))',
    'var(--color-input-border-focused,var(--color-brand,#888))',
  ],
  'c-input': [
    'var(--color-input,#2b2b2b)',   // 宠物聊天浮窗（05-pet-chat-ui，Pet 3.0）：输入框底色（宿主深色权威值）
    'var(--color-input,rgba(0,0,0,.22))',
    'var(--color-input,rgba(0,0,0,.25))',
    'var(--color-input,rgba(0,0,0,.3))',
    'var(--color-input,rgba(255,255,255,.12))',
    'var(--color-input,transparent)',
    'var(--color-input,var(--color-background,#13161e))',
  ],
  'c-input-border': [
    'var(--color-input-border,#ffffff1a)',   // 宠物聊天浮窗（05-pet-chat-ui，Pet 3.0）：输入框描边（宿主深色权威值）
    'var(--color-input-border,rgba(255,255,255,.08))',
    'var(--color-input-border,rgba(255,255,255,.12))',
    'var(--color-input-border,rgba(255,255,255,.14))',
    'var(--color-input-border,rgba(255,255,255,.16))',
    'var(--color-input-border,var(--color-border,transparent))',
  ],
  'c-on-primary': [
    'var(--color-primary-foreground,#000)',   // 宠物聊天浮窗（05-pet-chat-ui，Pet 3.0）：主按钮前景
    'var(--color-primary-foreground,#111)',
    'var(--color-primary-foreground,#1c212b)',
    'var(--color-primary-foreground,#fff)',
    'var(--color-primary-foreground,#ffffff)',
  ],
  'c-primary': [
    'var(--color-primary,#fff)',
    'var(--color-primary,#0a0a0a)',
    'var(--color-primary,#1c212b)',
    'var(--color-primary,#3B82F6)',
    'var(--color-primary,#3b82f6)',
'var(--color-primary,#669df6)',
    'var(--color-primary,#e9edf4)',
    'var(--color-primary,var(--color-brand,#888))',
  ],
  'c-success': [
    'var(--color-success,#40bd83)',
    // v703：#4ade80 写法随旧 `.zu-ins-hit` 单档 hitLight 退役（Usage Inspector 3.1 四档语义色
    // 登记于 ZU_TOKENS.cache，不再借用 c-success；specs/stat-inspector-3.md §10.2）。
    'var(--color-success,#3ccf9a)',   // 联系与支持弹窗（06 v652）：联系卡图标强调色 = 主题绿（与二维码艺术码同族；浅色随宿主变量翻转，回退为设计稿深色值）
    'var(--color-success,inherit)',
    'var(--color-success,#46bf72)',   // 3.2 活动摘要运行态（Issue #862，06 v729）：会话卡「当前 N 个运行中」= 主题绿（ZU_TOKENS.color['c-success'] 回退值）
  ],
  'c-surface': [
    'var(--color-card,#13161e)',
    'var(--color-card,#1d1d1d)',
    'var(--color-card,#222)',
'var(--color-card,#2b2b2b)',
    'var(--color-card,rgba(255,255,255,.03))',
    'var(--color-card,rgba(255,255,255,.04))',
    'var(--color-card,rgba(255,255,255,.06))',
    'var(--color-card,rgba(255,255,255,.08))',
    'var(--color-card,rgba(255,255,255,.1))',
    'var(--color-card,transparent)',
    'var(--color-card,var(--color-surface,rgba(255,255,255,.04)))',
  ],
  'c-surface-active': [
    'var(--color-menu-hover,#363636)',
    'var(--color-menu-hover,rgba(0,0,0,.06))',
    'var(--color-menu-hover,rgba(0,0,0,.07))',
    'var(--color-menu-hover,rgba(255,255,255,.08))',
  ],
  'c-surface-alt': [
    'var(--color-popover,#2b2b2b)',
    'var(--color-popover,#1c212b)',
    'var(--color-popover,#20242e)',
    'var(--color-popover,#fff)',
    'var(--color-popover,#ffffff)',
    'var(--color-popover,var(--color-card,var(--color-background,#171717)))',
    'var(--color-popover,var(--color-input,transparent))',
    'var(--color-popover,var(--color-menu,#1e2028))',
    'var(--color-popover,var(--color-tooltip,#29282b))',
  ],
  'c-surface-hover': [
    'var(--color-hover,#e5e5e5)',
    'var(--color-hover,rgba(0,0,0,.06))',
    'var(--color-hover,rgba(128,128,128,.12))',
    // .18 写法随 v670 模型表排行段（旧 R 块整行占比条回退）退役——排行条底用 .12 一致写法
    'var(--color-hover,rgba(128,128,128,.2))',
    'var(--color-hover,rgba(255,255,255,.03))',
'var(--color-hover,rgba(255,255,255,.035))',
    'var(--color-hover,rgba(255,255,255,.05))',
    'var(--color-hover,rgba(255,255,255,.06))',
    'var(--color-hover,rgba(255,255,255,.07))',
    'var(--color-hover,rgba(255,255,255,.08))',
    'var(--color-hover,rgba(255,255,255,.09))',
    'var(--color-hover,rgba(255,255,255,.1))',
    'var(--color-hover,rgba(87,199,255,.12))',
  ],
  'c-text': [
    'var(--color-foreground,#0a0a0a)',
    // v703：#f8f8f8 写法随旧 `.zu-ins-hit` 单档 hitLight（缓存命中段浅色覆盖）退役——
    // 命中率四档语义色改走 ZU_TOKENS.cache 双主题常量（specs/stat-inspector-3.md §10.2）。
    'var(--color-foreground,#171717)',
    'var(--color-foreground,#1c212b)',
    'var(--color-foreground,#c6cdd9)',
    'var(--color-foreground,#ccc)',
    'var(--color-foreground,#e2e2e2)',
    'var(--color-foreground,#e6e9ef)',
    'var(--color-foreground,#eaeaea)',   // v662 行情芯片浅色标记（上游 v661 带入，随批登记）
    'var(--color-foreground,#e9edf4)',
    'var(--color-foreground,#eef2f8)',
    'var(--color-foreground,#f1f2f3)',
'var(--color-foreground,#f5f5f5)',
    'var(--color-foreground,#fafafa)',
    'var(--color-foreground,#fff)',
    'var(--color-foreground,inherit)',
  ],
  'c-text-faint': [
    'var(--color-foreground-subtlest,#6b7484)',
    'var(--color-foreground-subtlest,#8791a5)',
'var(--color-foreground-subtlest,#d4d4d44d)',
  ],
  'c-text-subtle': [
    'var(--color-foreground-subtle,#6f7989)',
    'var(--color-foreground-subtle,#7e8899)',
    'var(--color-foreground-subtle,#8791a3)',
    'var(--color-foreground-subtle,#888)',
    'var(--color-foreground-subtle,#8b8b8b)',
    'var(--color-foreground-subtle,#8d95a5)',
    'var(--color-foreground-subtle,#999)',
    'var(--color-foreground-subtle,#9ca3af)',
    'var(--color-foreground-subtle,#a0a0a0)',
    'var(--color-foreground-subtle,#a1a1a1)',
    'var(--color-foreground-subtle,#a8aaae)',
    'var(--color-foreground-subtle,#aaa)',
    'var(--color-foreground-subtle,#b8b8b8)',
    'var(--color-foreground-subtle,#c6cdd9)',
'var(--color-foreground-subtle,#d4d4d499)',
    'var(--color-foreground-subtle,rgba(255,255,255,.28))',
    'var(--color-foreground-subtle,rgba(255,255,255,.5))',
    'var(--color-foreground-subtle,rgba(255,255,255,.55))',
  ],
  'c-tooltip-bg': [
    'var(--color-tooltip,#171717)',
    'var(--color-tooltip,#1a1d24)',
    'var(--color-tooltip,#f7f7f7)',
  ],
  'c-tooltip-tag-text': [
    'var(--color-tooltip-tag-foreground,#adadad)',   // 统计详情弹框（05-usage-detail-dialog，Issue #574 F-4）：次级文字改用宿主 tooltip 标签色（深 #adadad / 浅 #5c5c5c，对比度 ≥5.6），替换 60% alpha 的 foreground-subtle
    'var(--color-tooltip-tag-foreground,#8a8f98)',
    'var(--color-tooltip-tag-foreground,#8b8b8b)',
    'var(--color-tooltip-tag-foreground,#a0a0a0)',
    'var(--color-tooltip-tag-foreground,#a6a6a6)',
    'var(--color-tooltip-tag-foreground,#afafb2)',
    'var(--color-tooltip-tag-foreground,rgba(250,250,250,.55))',
  ],
  'c-tooltip-text': [
    'var(--color-tooltip-foreground,#2e3440)',
    'var(--color-tooltip-foreground,#e2e2e2)',
    'var(--color-tooltip-foreground,#e6e6e6)',
    'var(--color-tooltip-foreground,#e9edf4)',
    'var(--color-tooltip-foreground,#fafafa)',
    'var(--color-tooltip-foreground,#fff)',
  ],
  'c-warning': [
    'var(--color-warning,#ff8a30)',
    'var(--color-warning,#b99445)',
    'var(--color-warning,#d3a84c)',
    'var(--color-warning,#d97706)',
    'var(--color-warning,#e5b94e)',
    'var(--color-warning,#e0ae76)',   // 联系与支持弹窗（06 v652）：打赏卡图标强调色 = 主题暖金（与二维码艺术码同族；浅色随宿主变量翻转，回退为设计稿深色值）
    'var(--color-warning,#a86918)',   // 3.2 状态条归属徽标浅色变体（Issue #862，06 v729）：部分/仅主标签 = 警示色浅色回退（深色用 #d3a84c 已在册）
  ],
};

test('助手 scanColorRefs：不可映射宿主变量的回退位里有包装时登记并正常返回；跨行拼接记为 bad；注释行尾代码照扫、双斜杠行不扫', { timeout: 5000 }, () => {
  /* 审查发现：这条路径此前写成每轮重置 lastIndex 的循环，真有违规时不是变红而是死循环吃内存（独立审查 MAJOR-1）。 */
  const r1 = scanColorRefs('x{border:1px solid var(--color-popover-border,var(--zu-ui-c-border,rgba(255,255,255,.1)))}', tokenHosts);
  assert.deepEqual(r1.inHostFallback.map((x) => x.host + '←' + x.token), ['--color-popover-border←--zu-ui-c-border']);
  assert.equal(r1.wrapped.length, 0);
  const r2 = scanColorRefs('x{color:var(--zu-ui-c-surface-alt,var(--color-popover,var(--color-popover-border,#fff)))}', tokenHosts);
  assert.deepEqual(r2.inHostFallback, [], '已包装表达式内部的宿主链不算回退位违规');
  assert.equal(r2.wrapped.length, 1);
  assert.deepEqual(scanColorRefs('a{color:var(" +\n"--color-foreground,#fff)}', tokenHosts).bad.map((b) => b.why), ['cross-line-var']);
  assert.deepEqual(scanColorRefs('a{color:var(\n  --color-foreground,#fff)}', tokenHosts).bad.map((b) => b.why), ['cross-line-var']);
  const r5 = scanColorRefs(' * 说明文字 */      ".x{color:var(--color-foreground,#fff)}" +\n // var(--color-foreground,#111)\nvar(--color-foreground,#222)', tokenHosts);
  assert.deepEqual(r5.bare.map((b) => b.line), [1, 3], '注释行尾的代码与普通行都扫，双斜杠注释行不扫');
});

test('内层写法集合：每个颜色 Token 用到的 var(--color-…) 原文写法与快照逐项相同（只许有意增删）', () => {
  const got = new Map();
  for (const w of allWrapped) {
    if (!got.has(w.token)) got.set(w.token, new Set());
    got.get(w.token).add(w.inner);
  }
  const want = new Map(Object.keys(GOLD_FORMS).map((k) => ['--zu-ui-' + k, new Set(GOLD_FORMS[k])]));
  const added = [], removed = [];
  for (const t of new Set([...got.keys(), ...want.keys()])) {
    for (const f of got.get(t) || []) if (!(want.get(t) || new Set()).has(f)) added.push(t + '  ' + f);
    for (const f of want.get(t) || []) if (!(got.get(t) || new Set()).has(f)) removed.push(t + '  ' + f);
  }
  assert.deepEqual(added, [], '出现了未登记的内层写法：');
  assert.deepEqual(removed, [], '快照里的内层写法已不存在：');
  const pairs = Array.from(got.values()).reduce((a, s) => a + s.size, 0);
  assert.equal(pairs, Array.from(want.values()).reduce((a, s) => a + s.size, 0));
});
