'use strict';
/* 设计 Token 分片（00-ui-a-tokens-and-icons.js）与两个代表消费者迁移的行为锁（specs/ui-design-system.md Phase 1）。
 * 直接读分片源码并把分片单独载入 vm；不依赖 overlay.js 产物（Phase 1 收口前产物尚未拼入新分片）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readOverlayPart, SRC_DIR } = require('./helpers/overlay-extract.cjs');

const TOKENS_SHARD = '00-ui-a-tokens-and-icons.js';
const REGISTRY_SHARD = '05-resmon-registry.js';
const TOPBAR_SHARD = '05-resmon-topbar.js';
const ROTATOR_SHARD = '05-status-rotator-runtime.js';
const FAMILIES = ['color', 'fs', 'sp', 'r', 'sh', 'dur', 'z'];
const EXPECTED_GLOBALS = ['ZU_TOKENS', 'ZU_UI_ROOTS', 'ZU_ICONS', 'zuUiDecl', 'zuUiTokensCss', 'zuUiStyleClass',
  'zuUiEnsureStyle', 'zuUiRemoveStyle', 'zuIconBody', 'zuIcon', 'zuZ',
  // 全面热更新 3.0 就地更新（只换注册表数据与样式表，不重注入）：全是函数声明，顶层仍零副作用
  'zuUiApplyLocal', 'zuUiEnsureLocalEntry', 'zuUiLocalDeclCount', 'zuUiLocalIconOk', 'zuUiLocalPlain', 'zuUiLocalShape',
  'zuUiLocalValueOk', 'zuUiReplaceData'].sort();
/* 迁移前 05-resmon-registry.js 的图标字典键集合（写死锁定，别名视图不得增减）。 */
const RC_ICON_KEYS = ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes',
  'uptime', 'performance', 'activity', 'monitor', 'app', 'puzzle', 'settings', 'down', 'up', 'left', 'right',
  'warning', 'pin', 'download', 'copy', 'refresh', 'info', 'x', 'check', 'grip', 'layout', 'wrench', 'zap', 'list',
  'eye', 'clock', 'panel', 'search'];
const GUARDED_ENV_KEYS = ['document', 'window', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'clearTimeout', 'fetch'];

function shardPath(name) { return path.join(SRC_DIR, name); }
function loadTokensShard() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(shardPath(TOKENS_SHARD), 'utf8'), sandbox, { filename: TOKENS_SHARD });
  return sandbox;
}
const S = loadTokensShard();

test('分片零副作用：无 DOM 桩的 vm 里整份求值不抛错、不碰环境、不挂额外全局', () => {
  const sandbox = {};
  const touched = [];
  for (const name of GUARDED_ENV_KEYS) {
    Object.defineProperty(sandbox, name, {
      configurable: true,
      get() { touched.push(name); throw new Error('shard touched ' + name); }
    });
  }
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(shardPath(TOKENS_SHARD), 'utf8'), sandbox, { filename: TOKENS_SHARD });
  assert.deepEqual(touched, []);
  const added = Object.keys(sandbox).filter((k) => GUARDED_ENV_KEYS.indexOf(k) < 0).sort();
  assert.deepEqual(added, EXPECTED_GLOBALS);
});

test('zuUiDecl 与 zuUiTokensCss 确定性；声明的键集合等于注册表展开；颜色值形状正确', () => {
  const d1 = S.zuUiDecl();
  const d2 = S.zuUiDecl();
  assert.equal(d1, d2);
  assert.ok(!d1.startsWith(' ') && !d1.includes('\n') && !d1.includes('\r'), 'decl 无前导空格与换行');
  const c1 = S.zuUiTokensCss();
  assert.equal(c1, S.zuUiTokensCss());
  assert.ok(c1.endsWith('{' + d1 + '}'));
  assert.equal(c1.slice(0, c1.indexOf('{')), S.ZU_UI_ROOTS.join(','));
  const entries = d1.split(';');
  const declNames = entries.map((e) => e.slice(0, e.indexOf(':')));
  const regNames = [];
  for (const f of FAMILIES) for (const k of Object.keys(S.ZU_TOKENS[f])) regNames.push('--zu-ui-' + k);
  assert.equal(declNames.length, regNames.length);
  assert.deepEqual([...declNames].sort(), [...regNames].sort());
  /* 颜色族按注册表枚举序排最前：逐项核对——有宿主变量的只透传 var(host)、不带注册表回退（v516：无宿主变量的文档里
   * Token 失效，由消费处包装内层的原回退接手，取值才与迁移前逐处相同）；host 为 null 时才取 fallback */
  const colorKeys = Object.keys(S.ZU_TOKENS.color);
  for (let i = 0; i < colorKeys.length; i++) {
    const def = S.ZU_TOKENS.color[colorKeys[i]];
    const want = def.host ? 'var(' + def.host + ')' : String(def.fallback);
    assert.equal(entries[i].slice(entries[i].indexOf(':') + 1), want, colorKeys[i]);
  }
  /* 非 color 族抽样：值即注册表原值 */
  assert.ok(entries.includes('--zu-ui-sp-1:4px'));
  assert.ok(entries.includes('--zu-ui-ease:cubic-bezier(.2,0,0,1)'));
  assert.ok(entries.includes('--zu-ui-fs-base:var(--text-ui-base,calc(var(--ui-font-size,14px) + 0px))'));
});

test('注册表不引用已知不存在的宿主变量', () => {
  const forbidden = ['--color-error', '--color-ring', '--color-muted'];
  for (const k of Object.keys(S.ZU_TOKENS.color)) {
    const host = S.ZU_TOKENS.color[k].host || '';
    for (const f of forbidden) assert.ok(host.indexOf(f) < 0, k + ' 引用了不存在的 ' + f);
    assert.ok(!/^--space/.test(host) && !/^--spacing/.test(host), k + ' 引用了不存在的 spacing 变量');
    assert.ok(!/^--color-usage-chart-(7|8|9|10|11)$/.test(host), k + ' 引用了宿主不存在的图表序列变量');
  }
});

test('Token 样式表选择器：无全局根，覆盖 06 分片 no-drag 联合规则的全部类', () => {
  const css = S.zuUiTokensCss();
  const sel = css.slice(0, css.indexOf('{'));
  const segs = sel.split(',');
  for (const sgm of segs) {
    assert.ok(sgm.startsWith('.') || sgm.startsWith('['), '非插件自有选择器: ' + sgm);
    assert.ok([':root', 'html', 'body'].indexOf(sgm) < 0, '禁止全局根: ' + sgm);
  }
  const src06 = readOverlayPart('06-instance-dom-and-styles.js');
  const m = src06.match(/"\.zusage-panel[^"\n]*\{-webkit-app-region:no-drag\}"/);
  assert.ok(m, '06 分片 no-drag 联合规则解析失败');
  const noDragClasses = m[0].slice(1, m[0].indexOf('{')).split(',');
  for (const cls of noDragClasses) assert.ok(segs.indexOf(cls) >= 0, 'ZU_UI_ROOTS 缺 no-drag 类 ' + cls);
});

test('zuUiEnsureStyle 幂等注入；zuUiRemoveStyle 只删自己的节点；无 document 返回 null', () => {
  assert.equal(S.zuUiEnsureStyle(null), null);
  assert.equal(S.zuUiEnsureStyle({}), null);
  const nodes = [];
  const isTarget = (n) => n && n.__tag === 'style' && n.className === 'zu-ui-style';
  const head = {
    appendChild(c) { c.parentNode = head; return c; },
    removeChild(c) { c.parentNode = null; return c; }
  };
  const liveTarget = (n) => isTarget(n) && n.parentNode === head;   // 与真 DOM 一致：querySelector 只看在树内的节点
  const doc = {
    createElement(tag) {
      const el = { __tag: String(tag), className: '', textContent: '' };
      Object.defineProperty(el, 'parentNode', { value: null, writable: true, enumerable: false, configurable: true });
      nodes.push(el);
      return el;
    },
    querySelector(sel) { return sel === 'style.zu-ui-style' ? (nodes.filter(liveTarget)[0] || null) : null; },
    querySelectorAll(sel) { return sel === 'style.zu-ui-style' ? nodes.filter(liveTarget) : []; }
  };
  doc.head = head;
  const st1 = S.zuUiEnsureStyle(doc);
  assert.ok(st1, '首次注入应返回节点');
  assert.equal(st1.className, 'zu-ui-style');
  assert.equal(st1.textContent, S.zuUiTokensCss());
  const st2 = S.zuUiEnsureStyle(doc);
  assert.ok(st1 === st2, '二次注入应复用同一节点');
  assert.equal(nodes.filter(isTarget).length, 1);
  const other = doc.createElement('style');
  other.className = 'other-style';
  head.appendChild(other);
  S.zuUiRemoveStyle(doc);
  assert.ok(!doc.querySelector('style.zu-ui-style'), '移除后不应再有 zu-ui-style 节点');
  assert.equal(nodes.filter(liveTarget).length, 0);
  assert.ok(other.parentNode === head, '无关 style 节点不应被动');
  S.zuUiRemoveStyle(doc);   // 幂等：再删一次不抛错
});

test('zuIcon 工厂：回退 dot、cls 转义、固定属性齐全、尺寸生效', () => {
  assert.equal(S.zuIconBody('nope'), S.ZU_ICONS.dot);
  assert.equal(S.zuIconBody('cpu'), S.ZU_ICONS.cpu);
  const plain = S.zuIcon('dot');
  assert.equal(plain, '<svg class="zu-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + S.ZU_ICONS.dot + '</svg>');
  const quoted = S.zuIcon('cpu', 14, '"x"');
  assert.ok(quoted.indexOf('class="zu-ico &quot;x&quot;"') >= 0, quoted);
  const angled = S.zuIcon('cpu', 14, 'a<b&c');
  assert.ok(angled.indexOf('class="zu-ico a&lt;b&amp;c"') >= 0, angled);
  for (const attr of ['aria-hidden="true"', 'stroke="currentColor"', 'stroke-width="1.7"', 'viewBox="0 0 24 24"', 'focusable="false"']) {
    assert.ok(plain.indexOf(attr) >= 0, attr);
  }
  const big = S.zuIcon('cpu', 20, 'z');
  assert.ok(big.indexOf('width="20" height="20"') >= 0, big);
  assert.ok(big.indexOf('class="zu-ico z"') >= 0, big);
});

test('ZU_RC_ICONS 是 ZU_ICONS 的别名视图：逐键严格相等、键集合与迁移前一致、不带 dot', () => {
  const sandbox = { window: {}, state: { lang: 'zh' }, FATAL: {}, instances: [], L: (zh, en) => en };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(shardPath(TOKENS_SHARD), 'utf8'), sandbox, { filename: TOKENS_SHARD });
  vm.runInContext(fs.readFileSync(shardPath(REGISTRY_SHARD), 'utf8'), sandbox, { filename: REGISTRY_SHARD });
  const keys = Object.keys(sandbox.ZU_RC_ICONS);
  assert.deepEqual([...keys].sort(), [...RC_ICON_KEYS].sort());
  for (const k of RC_ICON_KEYS) assert.ok(sandbox.ZU_RC_ICONS[k] === sandbox.ZU_ICONS[k], '别名值不等: ' + k);
  assert.equal(Object.keys(sandbox.ZU_RC_ICONS).indexOf('dot') >= 0, false);
  assert.ok(sandbox.ZU_ICONS.dot, 'ZU_ICONS 应有 dot 兜底');
});

test('zuZ 层级取值的精确字符串', () => {
  assert.equal(S.zuZ('popover'), 'var(--zu-ui-z-popover,2147483646)');
  assert.equal(S.zuZ('modal'), 'var(--zu-ui-z-modal,2147483647)');
  assert.equal(S.zuZ('dropdown'), 'var(--zu-ui-z-dropdown,2147483000)');
  assert.equal(S.zuZ('base'), 'var(--zu-ui-z-base,1)');
});

test('迁移锁定：topbar 七处、rotator 气泡五处改为带内层回退的 Token 引用，且两文件语法可解析', () => {
  const tb = readOverlayPart(TOPBAR_SHARD);
  const topbarSites = [
    'line-height:1.2;color:var(--zu-ui-c-text,var(--color-foreground,#e2e2e2));',
    'box-sizing:border-box;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));',
    'padding:2px 4px;background:var(--zu-ui-c-bg,var(--color-background,#171717));',
    '.zu-rc-root button:focus-visible{outline:1px solid var(--zu-ui-c-border,var(--color-border,#888));outline-offset:-1px;}',
    '.zu-rc-mico{display:inline-flex;flex:0 0 auto;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a0a0a0));}',
    'border-radius:8px;background:var(--zu-ui-c-bg,var(--color-background,#202020));',
    'line-height:1.3;color:var(--zu-ui-c-text,var(--color-foreground,#e2e2e2));'
  ];
  for (const s of topbarSites) assert.ok(tb.includes(s), 'topbar 缺迁移段: ' + s);
  assert.ok(!tb.includes('color:var(--color-foreground,#e2e2e2)'), 'topbar 残留裸 foreground 声明');
  assert.ok(!tb.includes('background:var(--color-background,#171717)'), 'topbar 残留裸 background 声明');
  const rt = readOverlayPart(ROTATOR_SHARD);
  const rotatorSites = [
    'border:1px solid var(--zu-ui-c-border,var(--color-border,transparent));',
    'background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));',
    'color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));',
    '-webkit-text-fill-color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));',
    'background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));'
  ];
  for (const s of rotatorSites) assert.ok(rt.includes(s), 'rotator 缺迁移段: ' + s);
  assert.ok(!rt.includes('color:var(--color-tooltip-foreground,#fafafa)'), 'rotator 残留裸 tooltip 前景声明');
  assert.ok(!rt.includes('background:var(--color-popover,#20242e)'), 'rotator 残留裸 popover 背景声明');
  new vm.Script(tb, { filename: TOPBAR_SHARD });   // 语法解析即通过，不求值
  new vm.Script(rt, { filename: ROTATOR_SHARD });
});

/* ---------- 主控补锁（Phase 1 独立审查：颜色回退值无黄金、启动链接线无断言、.zu-mp-host 遗漏） ---------- */

test('颜色+场景注册表黄金：57 项逐项锁定——29 项颜色（宿主变量名+深色回退值）与 PC4 环境场景装饰色 28 项（独立 scene 族纯常量字面量：05-pet-env-fx 画布经 ZU_TOKENS.scene 直读，不经 zuUiDecl 下发、无宿主变量映射；v731 增补 17 个 Pixel Habitat 冻结视觉槽：晨/暮日色、星、云层/冷云、溅环/涟漪、闪芯/闪枝、雪晶/雪粒、霜线/霜纹、雾带、热光/热纹、风流线）（宿主 ZCode 4.0.0 theme-zai-dark 权威值；v516 起颜色回退值只作跨端参考，桌面样式表不下发；scene 值沿 2ada73ae 引入的 c-env-* 原值）', () => {
  const golden = {
    'c-bg': ['--color-background', '#161616'], 'c-surface': ['--color-card', '#2b2b2b'],
    'c-surface-alt': ['--color-popover', '#2b2b2b'], 'c-surface-hover': ['--color-hover', '#ffffff0d'],
    'c-surface-active': ['--color-menu-hover', '#363636'], 'c-text': ['--color-foreground', '#f5f5f5'],
    'c-text-subtle': ['--color-foreground-subtle', '#d4d4d499'], 'c-text-faint': ['--color-foreground-subtlest', '#d4d4d44d'],
    'c-text-inverse': ['--color-foreground-inverse', '#000'], 'c-border': ['--color-border', '#ffffff1a'],
    'c-border-hover': ['--color-border-hover', '#ffffff26'], 'c-input': ['--color-input', '#2b2b2b'],
    'c-input-border': ['--color-input-border', '#ffffff1a'], 'c-focus': ['--color-input-border-focused', '#ffffff26'],
    'c-primary': ['--color-primary', '#fff'], 'c-on-primary': ['--color-primary-foreground', '#000'],
    'c-success': ['--color-success', '#46bf72'], 'c-warning': ['--color-warning', '#ff8a30'],
    'c-danger': ['--color-destructive', '#ff5c5c'], 'c-accent': ['--color-brand', '#fff'],
    'c-tooltip-bg': ['--color-tooltip', '#2b2b2b'], 'c-tooltip-text': ['--color-tooltip-foreground', '#f8f8f8'],
    'c-tooltip-tag-text': ['--color-tooltip-tag-foreground', '#adadad'],
    'c-chart-1': ['--color-usage-chart-1', '#4099ff'], 'c-chart-2': ['--color-usage-chart-2', '#46bf72'],
    'c-chart-3': ['--color-usage-chart-3', '#7b5ce5'], 'c-chart-4': ['--color-usage-chart-4', '#ff5c5c'],
    'c-chart-5': ['--color-usage-chart-5', '#ff8a30'], 'c-chart-6': ['--color-usage-chart-6', '#42c8c8']
  };
  const got = {};
  for (const k of Object.keys(S.ZU_TOKENS.color)) got[k] = [S.ZU_TOKENS.color[k].host, S.ZU_TOKENS.color[k].fallback];
  assert.equal(Object.keys(got).length, Object.keys(golden).length, '颜色项数');
  for (const k of Object.keys(golden)) {
    assert.ok(got[k] && got[k][0] === golden[k][0], k + ' host: ' + (got[k] && got[k][0]));
    assert.ok(got[k] && got[k][1] === golden[k][1], k + ' fallback: ' + (got[k] && got[k][1]));
  }
  /* PC4 环境场景装饰色（specs/pc4-weather.md §3 画布调色板）：scene 族是纯常量表——键即 env-fx
   * 的 pc4EnvSceneCol(name) 查找名，值是画布 fillStyle/strokeStyle 字面量；不在 color 族（color
   * 族不变量 host 必须 --color-*）、不进 zuUiDecl 的 fams（不产 CSS 声明）。逐项锁定防回退删除。 */
  const sceneGolden = {
    'env-sun': '#f6b73c',
    'env-sun-dawn': '#f6d5aa',
    'env-sun-dusk': '#f4b17d',
    'env-moon': '#c8ccd4',
    'env-moon-crater': 'rgba(0,0,0,0.35)',
    'env-star': '#e7e9e4',
    'env-rain': '#7aa7d9',
    'env-cloud': '#8699ad',
    'env-cloud-storm': '#455670',
    'env-splash': '#c0e6f5',
    'env-ripple': '#a8d6e6',
    'env-bolt': '#e8c34a',
    'env-bolt-core': '#d5e8ff',
    'env-bolt-branch': '#b4d4f6',
    'env-snow': '#dfe7ef',
    'env-snow-crystal': '#e9f5f9',
    'env-snow-ground': '#e6eff6',
    'env-frost': '#bcd8e8',
    'env-frost-line': '#d2ebf7',
    'env-frost-edge': '#e6f3ff',
    'env-fog': '#aeb6bf',
    'env-fog-band': '#cbdce7',
    'env-heat': '#e2a23c',
    'env-heat-glow': '#ffc47c',
    'env-heat-wisp': '#f9d3a3',
    'env-wind': '#9db8a2',
    'env-wind-line': '#d1e3ed',
    'env-leaf': '#8fae7e'
  };
  assert.ok(S.ZU_TOKENS.scene && typeof S.ZU_TOKENS.scene === 'object', 'scene 族存在');
  assert.deepEqual({ ...S.ZU_TOKENS.scene }, sceneGolden, 'scene 28 项逐项（键集合与值）');
  assert.equal(Object.keys(golden).length + Object.keys(sceneGolden).length, 57, '黄金合计 57 项');
  /* scene 值必须全部是字符串字面量（纯常量族，不是 var() 引用） */
  for (const k of Object.keys(sceneGolden)) assert.equal(typeof S.ZU_TOKENS.scene[k], 'string', 'scene.' + k);
});

test('ZU_UI_ROOTS：no-drag 联合规则的类全部是 Token 根；关键根在列；清单里的类选择器都在分片源码里真实出现（防拼写与遗漏）', () => {
  const styles = readOverlayPart('06-instance-dom-and-styles.js');
  const m = styles.match(/(\.zusage-panel,[^{]*)\{-webkit-app-region:no-drag\}/);
  assert.ok(m, 'no-drag 联合规则存在');
  const roots = Array.from(S.ZU_UI_ROOTS);
  const noDrag = m[1].split(',');
  for (const c of noDrag) assert.ok(roots.indexOf(c) >= 0, 'no-drag 根不在 ZU_UI_ROOTS：' + c);
  for (const must of ['.zusage-root', '.tip', '.zusage-panel', '.zu-mp-host', '.zu-quota', '.zu-git', '.zu-tsb',
    '.zu-ctxpct', '.zu-rc-root', '.zu-rc-tip', '[data-zusage-deterministic]']) {
    assert.ok(roots.indexOf(must) >= 0, 'ZU_UI_ROOTS 缺少 ' + must);
  }
  const all = fs.readdirSync(SRC_DIR).filter((n) => /^\d\d-.*\.js$/.test(n))
    .map((n) => fs.readFileSync(path.join(SRC_DIR, n), 'utf8')).join('\n');
  const ghosts = roots.filter((sel) => sel.startsWith('.') && all.indexOf(sel) < 0);
  assert.equal(ghosts.length, 0, 'ZU_UI_ROOTS 里有源码中不存在的类：' + ghosts.join(','));
});

test('启动链接线：每个实例创建时幂等注入 Token 样式表（恰一处、位于 instances.push 之后），启动自清另起新语句清旧代（恰一处）', () => {
  const injectLine = 'try { if (typeof zuUiEnsureStyle === "function") zuUiEnsureStyle(document); } catch (e) { }';
  const mount = readOverlayPart('12-instance-mount-and-boot.js');
  assert.equal(mount.split('\n').filter((l) => l.trim() === injectLine).length, 1, 'spawnInstance 末尾恰一处注入调用');
  assert.ok(mount.indexOf('instances.push(api);') < mount.indexOf(injectLine), '注入调用位于 instances.push 之后');
  const cleanLine = 'try { document.querySelectorAll(".zu-ui-style").forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); }); } catch (e) { }';
  const boot = readOverlayPart('00-boot-state-i18n.js');
  assert.equal(boot.split('\n').filter((l) => l.trim() === cleanLine).length, 1, '启动自清恰一处清旧代 Token 样式表');
  const lensCleanLine = 'try { document.querySelectorAll(".zu-hud-lens").forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); }); } catch (e) { }';
  assert.equal(boot.split('\n').filter((l) => l.trim() === lensCleanLine).length, 1, '启动自清恰一处清 HUD 镜头气泡');
  const v500Line = 'try { document.querySelectorAll(".zu-rc-root,.zu-rc-tip,.zu-rc-menu,.zu-patch-style,.zu-perf-style").forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); }); } catch (e) { }';
  const v500 = boot.indexOf(v500Line);
  assert.ok(v500 >= 0, '既有 v500 清理语句原文未改写');
  assert.ok(boot.indexOf(cleanLine) > v500, '自清新语句另起在既有 v500 清理语句之后');
});
