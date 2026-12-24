const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart, readOverlayProduct, sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* v779（issue #903）并入 Composer 原生工具栏：
 * 1) 纯函数层（00-ui-d 分片）VM 全覆盖——归一、隐藏壳排除、锚点发现与回退、自测宽帽数学、分界线显隐；
 * 2) 集成契约钉——配置键/⚙ 面板/change 接线/track 对账/清理在构建产物里的关键锚点。
 * 挂载行为与几何的端到端验证走真机 CDP（桌面验收通道拍板：真机第一优选）。 */

/* ---------- 1. 纯函数层 ---------- */
const part = readOverlayPart('00-ui-d-composer-status.js');
const sandbox = { console };
vm.createContext(sandbox);
vm.runInContext(part + '\nthis.__api = { zuCsLayoutNormalize, zuCsDividerNormalize, zuCsPillModeNormalize, zuCsHidden, zuCsPick, zuCsFindAnchor, zuCsFindRowAnchor, zuCsFindRowSlot, zuCsRoom, zuCsDividerVisible, zuCsSideOf };', sandbox);
const api = sandbox.__api;

/* 迷你节点：只实现 zuCs* 用到的面（closest 链、querySelectorAll、类名）。 */
function miniEl(tag, attrs, parent) {
  const classes = new Set(String((attrs && attrs.class) || '').split(/\s+/).filter(Boolean));
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    attributes: Object.assign({}, attrs),
    parentElement: parent || null,
    children: [],
    isConnected: true,
    classList: {
      contains: c => classes.has(c),
      toString: () => [...classes].join(' '),
    },
    get firstElementChild() { return el.children[0] || null; },
    closest(sel) {
      const parts = String(sel).split(',');
      for (let p = el; p; p = p.parentElement) {
        for (const s of parts) {
          const m = s.trim().match(/^\[([^=\]]+)(?:="([^"]+)")?\]$/);
          if (m && (m[2] === undefined ? (p.attributes && m[1] in p.attributes) : p.attributes && p.attributes[m[1]] === m[2])) return p;
        }
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      (function walk(e) { (e.children || []).forEach(c => { out.push(c); walk(c); }); })(el);
      const parts = String(sel).split(',');
      return out.filter(n => parts.some(s => {
        s = s.trim();
        if (s[0] === '.') return n.classList.contains(s.slice(1));   // v805：类选择器（宿主 surface 语义类）
        const m = s.match(/^\[([^=\]]+)(?:="([^"]+)")?\]$/);
        if (!m) return false;
        return m[2] === undefined ? (n.attributes && m[1] in n.attributes) : n.attributes && n.attributes[m[1]] === m[2];
      }));
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  };
  if (parent) parent.children.push(el);
  return el;
}

test('布局三键归一：合法值透传、非法/缺省回 auto', () => {
  assert.equal(api.zuCsLayoutNormalize('native'), 'native');
  assert.equal(api.zuCsLayoutNormalize('standalone'), 'standalone');
  assert.equal(api.zuCsLayoutNormalize('off'), 'off');
  assert.equal(api.zuCsLayoutNormalize('auto'), 'auto');
  assert.equal(api.zuCsLayoutNormalize(''), 'auto');
  assert.equal(api.zuCsLayoutNormalize('bogus'), 'auto');
  assert.equal(api.zuCsLayoutNormalize(null), 'auto');
  assert.equal(api.zuCsDividerNormalize('wide'), 'wide');
  assert.equal(api.zuCsDividerNormalize('nope'), 'auto');
  assert.equal(api.zuCsPillModeNormalize('icon'), 'icon');
  assert.equal(api.zuCsPillModeNormalize('full'), 'full');
  assert.equal(api.zuCsPillModeNormalize(undefined), 'auto');
});

test('隐藏壳判定：inert/aria-hidden 祖先内的节点被排除（探针/设置页幽灵壳）', () => {
  const root = miniEl('div');
  const ghost = miniEl('div', { 'aria-hidden': 'true' }, root);
  const probe = miniEl('div', { 'data-testid': 'chat-context-usage-trigger' }, ghost);
  const liveWrap = miniEl('div', { 'data-composer-trailing-actions': 'true' }, root);
  const live = miniEl('div', { 'data-testid': 'chat-context-usage-trigger' }, liveWrap);
  assert.equal(api.zuCsHidden(probe), true);
  assert.equal(api.zuCsHidden(live), false);
  assert.equal(api.zuCsPick(root, '[data-testid="chat-context-usage-trigger"]'), live);
  const empty = miniEl('div');
  assert.equal(api.zuCsPick(empty, '[data-x="1"]'), null);
});

function buildCard(opts) {
  opts = opts || {};
  const card = miniEl('div', { 'data-testid': 'v4-composer' });
  const toolbar = miniEl('div', { class: 'group/toolbar' }, card);
  const leading = miniEl('div', { 'data-composer-leading-actions': 'true' }, toolbar);
  miniEl('div', { 'data-composer-leading-content': 'true' }, leading);
  const trailing = miniEl('div', { 'data-composer-trailing-actions': 'true' }, toolbar);
  const row = miniEl('div', { class: 'flex min-w-0' }, trailing);   // plugRow
  const mkt = miniEl('div', { class: 'zu-mkt-chip' }, row);
  let ref = null;
  if (!opts.noCtx) {
    const ctxWrap = miniEl('span', { class: 'shrink' }, row);
    miniEl('div', { 'data-testid': 'chat-context-usage-trigger' }, ctxWrap);
    ref = ctxWrap;
  }
  if (opts.ghostTrailing) {
    ghostify(trailing);
  }
  return { card, toolbar, trailing, row, mkt, ref };
}
function ghostify(el) {
  el.attributes['aria-hidden'] = 'true';
}

test('锚点发现：升到 trailing 直接子层、插在整个 trailing 侧行最前（真实 DOM 多层 span 不挂错深）', () => {
  const b = buildCard();
  const a = api.zuCsFindAnchor(b.card);
  assert.ok(a, '应找到锚点');
  assert.equal(a.trailing, b.trailing);
  assert.equal(a.parent, b.trailing, '容器是 trailing 直接子节点');
  assert.equal(a.before, b.row, 'before=trailing 直接子层（plugRow 之前=最左）');
});

test('锚点回退①：无上下文环 → 模型选择器升层', () => {
  const b = buildCard({ noCtx: true });
  const model = miniEl('div', { 'data-testid': 'chat-model-select-trigger' }, b.row);
  const wrap = miniEl('span', {}, b.row);
  wrap.children.push(model); model.parentElement = wrap;
  const a = api.zuCsFindAnchor(b.card);
  assert.ok(a);
  assert.equal(a.parent, b.trailing);
  assert.equal(a.before, b.row, '同样升到 trailing 直接子层');
});

test('锚点回退②：环与模型都缺 → trailing 首子节点之前（不挂到 trailing 之外）', () => {
  const b = buildCard({ noCtx: true });
  const a = api.zuCsFindAnchor(b.card);
  assert.ok(a);
  assert.equal(a.parent, b.trailing);
  assert.equal(a.before, b.row, 'trailing 首子=plugRow');
});

test('锚点拒绝：trailing 缺失 / 卡片整体在隐藏壳里 → null（不抛错）', () => {
  const b = buildCard();
  b.trailing.parentElement.children = b.trailing.parentElement.children.filter(c => c !== b.trailing);
  assert.equal(api.zuCsFindAnchor(b.card), null);
  const b2 = buildCard();
  ghostify(b2.card);
  assert.equal(api.zuCsFindAnchor(b2.card), null);
  assert.equal(api.zuCsFindAnchor(null), null);
});

test('行并入锚点：原生 composer-status-row 在卡内即命中、插行首之前；缺失/隐藏壳返回 null', () => {
  const card = miniEl('div', { 'data-testid': 'v4-composer' });
  const region = miniEl('div', { class: 'chat-composer-region' }, card);
  const row = miniEl('div', { 'data-testid': 'composer-status-row' }, region);
  const todo = miniEl('button', { 'data-status-capsule': 'todo' }, row);
  const a = api.zuCsFindRowAnchor(card);
  assert.ok(a, '应命中原生胶囊行');
  assert.equal(a.parent, row);
  assert.equal(a.before, todo, '插在首枚系统胶囊之前（插件簇在左）');
  const a2 = api.zuCsFindRowAnchor(miniEl('div'));
  assert.equal(a2, null, '无行不挂');
  const ghost = miniEl('div', { 'aria-hidden': 'true' });
  const grow = miniEl('div', { 'data-testid': 'composer-status-row' }, ghost);
  assert.equal(api.zuCsFindRowAnchor(ghost), null, '隐藏壳内的行不挂');
});

test('自建行槽位锚（v805）：行缺席时返回输入 surface 供自建同位行；隐藏根/缺 surface 回 null', () => {
  const root = miniEl('div', { 'data-testid': 'v4-composer' });
  const surface = miniEl('div', { class: 'chat-composer-input-surface relative w-full' }, root);
  assert.equal(api.zuCsFindRowSlot(root), surface, '命中宿主 surface 语义类');
  const bare = miniEl('div', { 'data-testid': 'v4-composer' });
  assert.equal(api.zuCsFindRowSlot(bare), null, '无 surface 不建行（维持悬浮兜底）');
  const ghostRoot = miniEl('div', { 'data-testid': 'v4-composer' });
  ghostify(ghostRoot);
  miniEl('div', { class: 'chat-composer-input-surface' }, ghostRoot);
  assert.equal(api.zuCsFindRowSlot(ghostRoot), null, '隐藏根（设置页幽灵壳/失活 Tab）不建行');
  assert.equal(api.zuCsFindRowSlot(null), null);
});

test('自测宽帽数学：负值夹 0、默认 gap/safe、boxW 自身不计入、小数向下取整', () => {
  assert.equal(api.zuCsRoom({ rootW: 800, leadContentW: 120, trailW: 300, boxW: 200 }), Math.floor(800 - 120 - 100 - 12 - 8));
  assert.equal(api.zuCsRoom({ rootW: 100, leadContentW: 120, trailW: 300, boxW: 200 }), 0);
  assert.equal(api.zuCsRoom({ rootW: 800, leadContentW: 120, trailW: 300, boxW: 200, gap: 6, safe: 2 }), 572);
  assert.equal(api.zuCsRoom({ rootW: 800, leadContentW: 120, trailW: 300, boxW: 200, gap: 6, safe: 2.5 }), Math.floor(800 - 120 - 100 - 6 - 2.5));   // 小数 room 取整（去 Math.floor 会残留 .5）
  assert.equal(api.zuCsRoom({ rootW: 100.5, leadContentW: 0, trailW: 0, boxW: 0, gap: 0, safe: 0 }), 100);   // floor(100.5)=100
  assert.equal(api.zuCsRoom({}), 0);
});

test('分界线显隐矩阵：hide 恒隐、show 随组、wide 需完整档、auto 随组', () => {
  assert.equal(api.zuCsDividerVisible('hide', true, true), false);
  assert.equal(api.zuCsDividerVisible('show', true, false), true);
  assert.equal(api.zuCsDividerVisible('show', false, true), false, '组不可见时分界线不出现');
  assert.equal(api.zuCsDividerVisible('wide', true, true), true);
  assert.equal(api.zuCsDividerVisible('wide', true, false), false);
  assert.equal(api.zuCsDividerVisible('auto', true, false), true);
  assert.equal(api.zuCsDividerVisible('auto', false, true), false);
});

test('胶囊分界侧别：锚上方格 -1（系统胶囊左）、下方格 +1；端点与缺席回退', () => {
  const order = ['speed', 'turn', 'win', 'today', 'proj', 'tools', 'sub', 'sysmon'];
  assert.equal(api.zuCsSideOf('speed', 'win', order), -1, '锚上方');
  assert.equal(api.zuCsSideOf('turn', 'win', order), -1, '锚上（含锚格自身）');
  assert.equal(api.zuCsSideOf('win', 'win', order), -1, '锚格自身归左（系统胶囊排它之后）');
  assert.equal(api.zuCsSideOf('today', 'win', order), 1, '锚下方');
  assert.equal(api.zuCsSideOf('sysmon', 'win', order), 1, '锚下方尾格');
  assert.equal(api.zuCsSideOf('speed', '__end__', order), -1, '缺省全左（现状）');
  assert.equal(api.zuCsSideOf('sysmon', '__start__', order), 1, '最前=全右');
  assert.equal(api.zuCsSideOf('speed', 'notakey', order), -1, '锚缺席回左');
});

/* ---------- 2. 集成契约钉（构建产物关键锚点） ---------- */
const { readOverlaySource } = require('./helpers/overlay-extract.cjs');
const overlay = readOverlaySource();   // 带注释的分片拼接：本文件的源码契约断言以行尾注释为锚，产物不带注释

test('配置键与读取链落位（00-boot）', () => {
  assert.ok(overlay.includes('csLayout: "zusage3.csLayout"'), 'LS 键');
  assert.ok(overlay.includes('state.csLayout = (typeof zuCsLayoutNormalize === "function") ? zuCsLayoutNormalize(ls(LS.csLayout, "")) : "auto";'), '读侧归一（v784 typeof 守卫，防 VM 切片沙箱中止整个 try 块）');
  assert.ok(overlay.includes('function setCsPref('), '唯一写入口');
  assert.ok(overlay.includes('instances[c].applyBarTheme()'), '改键即全实例重挂');
});

test('⚙ 面板布局组精简为两档＋合并开关（用户裁剪定案）', () => {
  const panelHtml = sliceOverlay('function zuCsPrefsHtml() {', 'function buildPanel() {');
  for (const v of ['auto', 'standalone']) assert.ok(panelHtml.includes(`"layout", "${v}"`), `布局档 ${v}`);
  for (const gone of ['"layout", "native"', '"layout", "off"', '"divider", "show"', '"divider", "wide"', '"divider", "hide"', '"divider", "auto"', '"pillMode", "full"', '"pillMode", "icon"', '"pillMode", "auto"']) {
    assert.ok(!panelHtml.includes(gone), `已裁选项不出现：${gone}`);
  }
  assert.ok(panelHtml.includes('合并速度状态'), '合并速度开关保留');
  assert.ok(overlay.includes('zuCsPrefsHtml() +'), '面板模板接入');
  assert.ok(overlay.includes('if (t2.classList.contains("zu-cs-choice"))'), 'change 委托分支');
  assert.ok(overlay.includes('if (t2.checked) setCsPref(String(t2.getAttribute("data-cs") || ""), t2.value)'), '委托走 setCsPref');
  assert.equal(overlay.split('panel.querySelectorAll(\'.zu-cs-choice\')').length - 1, 2, '两处回填（buildPanel/syncPanel）');
});

test('挂载链契约（12）：双形态挂载/自帽/极窄隐藏/清理/诊断', () => {
  assert.ok(overlay.includes('data-raxbox-composer-status'), '容器标记');
  assert.ok(overlay.includes('data-raxbox-pill-group'), 'pill 组标记');
  assert.ok(overlay.includes('data-raxbox-composer-divider'), '分界线标记');
  assert.ok(overlay.includes('function zuCsFindRowAnchor('), '行并入锚点发现');
  assert.ok(overlay.includes('var kind = state.csLayout === "native" ? "toolbar" : "row";'), 'auto=行并入、native=工具行');
  assert.ok(overlay.includes('csBox.setAttribute("data-zu-kind", kind)'), 'kind 属性驱动 CSS');
  assert.ok(overlay.includes('bar.classList.toggle("zu-caps", kind === "row")'), '行形态胶囊皮类');
  assert.ok(overlay.includes('bar.classList.toggle("zu-cs-icon", state.csPillMode === "icon")'), '显示模式仅图标类');
  assert.ok(overlay.includes('data-zu-kind") === "row"'), 'csSyncWidth 行形态免宽帽分支');
  assert.ok(overlay.includes('composer-status-row'), '原生胶囊行选择器');
  assert.ok(overlay.includes('function csApplyRowLayout('), '行态 order/分界线应用');
  assert.ok(overlay.includes('function csFoldRow('), '行级折叠');
  assert.ok(overlay.includes('if (csMode) return;'), 'syncBarOverflow 行态跳过');
  assert.ok(overlay.includes('csRelayout: function ()'), '锚变更即时重排入口');
  assert.ok(overlay.includes('function zuCsSideOf('), '侧别纯函数');
  assert.ok(overlay.includes('csNativeAfter: "zusage3.csNativeAfter"') && overlay.includes('csDivs: "zusage3.csDivs"'), '锚持久化键');
  assert.ok(overlay.includes('[data-raxbox-composer-status][data-zu-kind=\'row\'] .zusage-root,'), '行态 bar contents 化');
  assert.ok(overlay.includes('.zu-caps-div'), '✂ 分界线样式');
  assert.ok(overlay.includes('zu-layout-mark'), '排序卡伪行');
  assert.ok(overlay.includes('data-zu-csdiv-add'), '✂ 添加按钮');
  assert.ok(overlay.includes('state.theme === "pill" && (state.csLayout === "auto" || state.csLayout === "native")'), '布局开关绑药丸样式（用户定案）');
  assert.ok(overlay.includes('.zu-cs-block[data-off=\'1\']{opacity:.45;pointer-events:none}'), '非药丸形态布局块置灰禁点');
  assert.ok(overlay.includes('function zuCsBlockSync('), '门控同步函数');
  assert.equal(overlay.split('zuCsBlockSync();').length - 1, 3, '三处调用（buildPanel/syncPanel/切样式）');
  assert.ok(overlay.includes('function csNativeHideApply('), '原生胶囊显隐应用');
  assert.ok(overlay.includes('csNativeHide: "zusage3.csNativeHide"'), '显隐持久化键');
  assert.ok(overlay.includes('data-zu-caps-vis'), '显隐 chips');
  assert.ok(overlay.includes('zu-native-caps-hide'), '抑制样式元素');
  assert.ok(overlay.includes('[data-status-capsule="'), 'data 属性抑制规则');
  assert.ok(overlay.includes('csNativeHideApply();   // v779：启动即应用'), '启动即应用');
  assert.ok(overlay.includes('function csTrackReconcile('), '帧级对账');
  assert.ok(overlay.includes('if (typeof csMode !== "undefined" && csMode && typeof csSyncWidth === "function") csSyncWidth()'), '对账段尾自帽（v784 typeof 守卫）');
  assert.ok(overlay.includes('ZU_CS_MIN_W'), '极窄足迹阈值（toolbar 形态）');
  assert.ok(overlay.includes('csMode ? "composer" : cardMode ? "in-card" : "below-card"'), 'mount 诊断含 composer');
  assert.ok(overlay.includes('var host = csMode ? (csRow || bar) : (cardHost || cardCache)'), 'RO 观察行本体（contents 化后 bar 无盒）');
  assert.ok(!overlay.includes('if (csMode && state.csPillMode === "full") ns = 0;'), '显示模式档位覆盖已删（default 门内死代码，v784 审查移除）');
  assert.ok(overlay.includes('bar.classList.toggle("zu-pill", true)'), '药丸回退还皮（v784 旧宿主防永久降级）');
  assert.ok(overlay.includes('bindPillSurface(); ensureCardPad();'), '药丸回退重绑表面');
  assert.ok(overlay.includes('if (csBox) { try { csBox.remove(); } catch (e) { } }'), 'dispose 摘容器');
  assert.ok(overlay.includes('FATAL.csMountFail'), '锚点缺失限频诊断');
  assert.ok(overlay.includes('function csMascotLift('), '宠物舞台让位（行并入后踩胶囊顶）');
  assert.ok(overlay.includes('csMascotLift();'), '行布局后调用宠物让位');
  assert.ok(overlay.includes('unliftedBottom = ar.bottom + cur'), '让位量按未抬升脚底收敛（防振荡）');
  assert.ok(overlay.includes('if (stgAll[si2].style.marginBottom) stgAll[si2].style.marginBottom = "";'), 'csDetach 还原舞台（v784 同款跳过 fixed 舞台）');
  assert.ok(overlay.includes('window.__zuCsMascotTick = csMascotLift'), '05 物理环钩子注册（不新增定时器）');
  assert.ok(overlay.includes('if (evt && evt.dragging) return;'), '拖拽中豁免（防拖靶漂移）');
  assert.ok(overlay.includes('if (all[si].getAttribute("data-zusage-free") !== "1") { stg = all[si]; break; }'), '自由停放浮窗舞台跳过（按 data-zusage-free 属性认——停靠舞台 v850 升层后同为 position:fixed，计算样式分不出）');
  assert.ok(!overlay.includes('getComputedStyle(all[si]).position !== "fixed"'), '旧的「计算样式不是 fixed＝停靠舞台」判据已退役（升层后会把停靠舞台当自由停放跳过，让位整链空转）');
  assert.ok(overlay.includes('nowT - csLiftAt < 120'), '8Hz 节流（钩子 30Hz）');
  assert.ok(overlay.includes('window.__zuCsMascotTick({ dragging: zuMascotAnyDragging() === true })'), '05 侧搭车点传拖拽标志');
  assert.ok(overlay.includes('Math.max(0, Math.round(unliftedBottom - rr.top + 2)'), '让位负值夹 0（变异 M5 杀伤钉）＋+2 余量（M6）');
  assert.ok(overlay.includes('if (room >= ZU_CS_MIN_W)'), '宽帽阈值含等号（变异 M15 杀伤钉）');
  assert.ok(overlay.includes('function csLooseClean('), '行态遗留物清理（✂/格内联/皮）');
  assert.ok(overlay.includes('csLooseClean();   // v781：回退前摘行态遗留'), '宽限回退前清理');
  assert.ok(overlay.includes('if (state.theme === "pill") {'), '回退按主题分流（药丸退悬浮不进卡）');
  assert.equal(overlay.split('bar.classList.toggle("zu-pill", true)').length - 1, 2, '药丸回退还皮恰两处（对账回退＋applyBarTheme 回退）');
  assert.ok(overlay.includes('(csMode && csBox && csBox.getAttribute("data-zu-kind") === "row") ? "contents" : "flex"'), 'compact 恢复与 track 恢复同款 contents 分流');
  assert.ok(overlay.includes('el2.setAttribute("data-zu-folded", "0");   // 试摊'), '行折叠试摊回展（scrollWidth 量不出富余）');
  assert.ok(overlay.includes('if (rowNow && zuCsHidden(rowNow)) rowNow = null;'), '自愈重指过隐藏壳过滤');
  assert.ok(overlay.includes('speed.__zuCsSide === sib.__zuCsSide'), '合并跨锚侧别不拼');
  assert.ok(overlay.includes("br = (visCell || csRow || bar).getBoundingClientRect();"), '行态超限气泡量可见格（零矩形防御）');
  assert.ok(overlay.includes('window.__zuCsMascotTick === csMascotLift'), 'dispose 钩子身份守卫（多实例不误摘）');
  assert.ok(overlay.includes('e.key === LS.csNativeAfter || e.key === LS.csDivs || e.key === LS.csNativeHide'), 'cs 键跨窗同步监听');
  assert.ok(overlay.includes('if (csTryAt && Date.now() - csTryAt < 250) return;'), '锚缺失冷却罩住 csMount 本体（v782）');
  assert.ok(overlay.includes('if (ov() > 1) { el2.setAttribute("data-zu-folded", "1"); break; }'), '试摊收回与折叠外门同口径 ov()>1（v782 恒真式返工钉）');
  assert.ok(overlay.includes('if (ov() <= 1) {'), '试摊外门在位（D2 变异杀伤钉）');
  assert.ok(overlay.includes('else if (csRowMo) { try { csRowMo.disconnect();'), 'kind 翻转摘行观察器（三轮审查既有缺口钉）');
  assert.ok(overlay.split('? "contents" : "flex"').length - 1 >= 2, 'contents 分流双位点齐全（compact+track，计数钉防单点变异存活）');
  assert.equal(overlay.split('csLooseClean();').length - 1, 5, 'csLooseClean 五调用点（csDetach/对账回退/回退分流/非cs分支/kind翻转）');
  assert.ok(overlay.split('bar.classList.remove("zu-cs", "zu-cs-icon", "zu-caps")').length - 1 >= 3, '形态皮清理在位（csLooseClean＋既有主题链两处；删 csLooseClean 内行会跌破下限）');
  assert.ok(overlay.includes('csLooseClean(); csBox.setAttribute("data-zu-kind", kind)'), 'kind 翻转先剥行态格内联');
});

test('行态 order 补写双核对（v785 ⚙ 甩最左根修）', () => {
  /* 宽限重试窗（csMode=false）里 morph 抹格子 style.order 而 __zuCsSide 记账存活、side 未变——只比记账
   * 永远跳过补写，格子退化 order:0、⚙ 独挂 -1 甩到最左且不自愈。三处盖章（格/尾件/✂线）与同族的
   * 合并速度格 stamp 都必须核对实际内联值。 */
  assert.ok(overlay.includes('cells[i].__zuCsSide !== side || cells[i].style.order !== wantOrd'), '格子：记账＋实际值双核对（抹除路径下一拍自愈）');
  assert.ok(overlay.includes('tailEls[t].style.order !== (tailSide === -1 ? "-1" : "1")'), '⚙/⋯ 尾件同款双核对');
  assert.ok(overlay.includes('el.style.order !== (dSide === -1 ? "-1" : "1")'), '✂ 分界线同款双核对');
  assert.ok(overlay.includes('var wantOrd = side === -1 ? "-1" : "1";'), '补写目标值单一出口');
  assert.ok(overlay.includes('right ? el.style.borderTopRightRadius : el.style.borderTopLeftRadius'), '合并速度格 stamp：哨兵取各自半边贴边直角');
  assert.ok(overlay.includes('el.__zuCsMerge === key && !!sentinel'), '合并速度格 stamp：合并态记账＋有值哨兵双核对（字面零值比较会被引擎序列化架空）');
  assert.ok(overlay.includes('!el.__zuCsMerge && !sentinel'), '合并速度格 stamp：清理态记账＋无值哨兵双核对');
});

test('CSS 契约（06）：无 fixed/absolute，容器在正常 flex 流；行并入走 display:contents', () => {
  const css = sliceOverlay('".zusage-root.zu-cs{', '".zusage-root.zu-cs .zu-main{');
  assert.ok(css.includes('position:static'), '条在 flex 流内非定位');
  assert.ok(!/position:(fixed|absolute)/.test(css), '禁止 fixed/absolute');
  assert.ok(css.includes('width:max-content') && css.includes('max-width:100%'), '自然宽+可收缩');
  const capsCss = sliceOverlay('".zusage-root.zu-caps{', '".zusage-root.zu-caps .zu-more:hover', { includeEnd: true });
  assert.ok(overlay.includes("[data-zu-kind='row'],[data-raxbox-composer-status][data-zu-kind='row']>[data-raxbox-pill-group]{display:contents}"), '行并入容器 contents 化');
  assert.ok(!/position:(fixed|absolute)/.test(capsCss), '胶囊皮禁止 fixed/absolute');
  assert.ok(capsCss.includes('border-radius:9999px') && capsCss.includes('height:32px'), '胶囊解剖对齐宿主原生');
  assert.ok(capsCss.includes('border:0.5px solid') && capsCss.includes('padding:0 10px 0 8px'), '0.5px 边框＋pl8/pr10 不对称内距（活体基准）');
  assert.ok(capsCss.includes('min-width:min-content') && capsCss.includes('max-width:256px'), 'min-w-min/max-w-64');
  assert.ok(!capsCss.includes('backdrop-filter:blur'), '胶囊无 backdrop blur（防合成层排序与宠物 canvas 冲突）');
  assert.ok(capsCss.includes('color:var(--zu-ui-c-text,var(--color-foreground,#fff))'), 'capsule 文字=foreground（非 subtle）');
  assert.ok(overlay.includes('[data-raxbox-composer-status]{display:inline-flex;align-items:center;min-width:0;max-width:100%;flex:0 99 auto'), '容器高收缩权重');
  assert.ok(overlay.includes('[data-raxbox-composer-status][data-zu-off=\'1\']{display:none!important}'), '极窄隐藏压过 contents');
  assert.ok(overlay.includes('[data-raxbox-composer-divider][data-zu-on=\'1\']{display:block}'), '分界线由 data-zu-on 驱动');
  assert.ok(overlay.includes('.zusage-root.zu-caps .zu-gear{padding:0 9px}'), '⚙ 对称内距 9/9（共享胶囊皮 8/10 是给带尾文的格与⋯；纯图标钮不吃，否则墨迹偏左 2px）');
});

test('自建同位行契约（v805）：行缺席自建、升格即撤、离场清理、CSS 在位', () => {
  assert.ok(overlay.includes('function zuCsFindRowSlot('), '00 槽位锚纯函数');
  assert.ok(overlay.includes('".chat-composer-input-surface"'), 'surface 用宿主语义类（非 Tailwind 工具类）');
  assert.ok(overlay.includes('function csSynthAnchor(') && overlay.includes('function csSynthRemove('), '自建行管理函数');
  assert.ok(overlay.includes('if (!a) a = csSynthAnchor(csRoot);'), '行缺席自建（先原生锚后自建）');
  assert.ok(overlay.includes('csRoot.getAttribute("data-testid") !== "v4-composer"'), '只认真 v4-composer 根（cardCache 续命根不建行）');
  assert.ok(overlay.includes('if (!a.synth) csSynthRemove();'), '升格原生行/换工具行形态即撤自建行');
  assert.ok(overlay.includes('{ csRow = rowNow; csSynthRemove(); csRowMoArm(); }'), '观察器行换代升格撤自建行');
  assert.ok(overlay.includes('csSynthRemove();   // v805：离场撤自建同位行'), 'csDetach 离场清理');
  assert.ok(overlay.includes('csSynthRemove();   // v805：dispose 同步撤自建同位行'), 'dispose 同步撤自建行（不走 csDetach 的回收路径不留占位带）');
  assert.ok(overlay.includes('csSynthRemove();   // v805：回退悬浮前撤自建行'), '宽限回退悬浮前撤自建行（surface 换代态不留 16px 空白占位带）');
  assert.ok(overlay.includes('csSynthRemove();   // v805：对账宽限回退同款撤自建行'), '对账宽限回退同款撤自建行（与 applyBarTheme 链对称）');
  assert.ok(overlay.includes('surface.parentElement.insertBefore(csSynth, surface)'), '自建行插 surface 实际父层（容忍宿主包装层，NotFoundError 会静默废掉自建）');
  assert.ok(overlay.includes('if (csRow !== csSynth) {') && overlay.includes('if (csTryAt && Date.now() - csTryAt < 250) return;'), '自建行挂载期不就位早退（250ms 补探原生行升格，防观察器漏触发双行并存）');
  assert.ok(overlay.includes('csHiddenStreak') && overlay.includes('++csHiddenStreak < 2'), '原生行就位补可见性量测：0×0 连续两拍落穿重挂（v882 选视觉模型重挂洞）');
  assert.ok(overlay.includes('data-raxbox-composer-row-synth'), '自建行标记');
  assert.ok(overlay.includes('synth: !!(csSynth && csSynth.isConnected)'), '限频诊断带自建行现场');
  assert.ok(overlay.includes('[data-raxbox-composer-row-synth]{display:flex;align-items:center;justify-content:center;gap:8px;min-width:0;max-width:100%;width:100%;padding:0 12px 16px}'), '自建行 CSS（居中＋px-3/pb-4/gap-2 对齐原生行活体基准）');
});

/* ---------- v809（每日巡检 2026-12-17 WDA-303）：自建行在位的稳态节奏 ----------
 * csTrackReconcile 是实例闭包里的函数：自由变量（csBox/bar/csGroup/csRow/csSynth/csTryAt/csMount）从上下文注入，
 * 只走「csMode 且引用都在、csRow === csSynth」这一支——其余分支的桩一律抛错，走到即红。时钟可控。 */
function synthRowReconcile(mountResult) {
  let now = 1000000;
  const clock = { now: () => now };
  const synth = { isConnected: true }, group = {};
  const ctx = {
    Date: clock, csWanted: () => true, csMode: true, cardCache: null,
    csBox: { isConnected: true, parentElement: synth }, bar: { isConnected: true, parentElement: group },
    csGroup: group, csRow: synth, csSynth: synth, csTryAt: 0, mounts: 0,
    csMount: () => { ctx.mounts++; return mountResult; },
    csDetach() { throw new Error('稳态不得 detach'); },
    releasePads() { throw new Error('稳态不得走到重挂段'); },
    mountBelowCard() { throw new Error('稳态不得回退悬浮'); },
  };
  vm.createContext(ctx);
  vm.runInContext(sliceOverlay('    function csTrackReconcile() {', '    /* ---------- 定位：重活低频') +
    '\nthis.reconcile = csTrackReconcile;', ctx);
  return { ctx, beat(ms) { now += ms; ctx.reconcile(); } };
}

test('自建行在位的稳态按 250ms 冷却补探原生行，不逐帧重挂（v809）', () => {
  // v805 的注释写的是「按同款 250ms 冷却节奏重走 csMount」，实现却在成功后把 csTryAt 清零——下一帧立即再挂：
  // 每帧两次全根 querySelectorAll＋新建 MutationObserver＋十来次样式写；干净会话（正是自建行覆盖的场景）常驻 60Hz
  const r = synthRowReconcile(true);
  r.beat(16);
  assert.equal(r.ctx.mounts, 1, '首拍立即补探一次');
  for (let i = 0; i < 30; i++) r.beat(16);   // 之后 480ms、每帧 16ms
  assert.equal(r.ctx.mounts, 2, '480ms 内只再补探 1 次（v805 实现逐帧重挂＝31 次）');
  r.beat(16); r.beat(16);
  assert.equal(r.ctx.mounts, 3, '跨过下一个 250ms 才再补探');
});

test('自建行补探失败同样进冷却（v809）', () => {
  const r = synthRowReconcile(false);
  r.beat(16);
  for (let i = 0; i < 10; i++) r.beat(16);
  assert.equal(r.ctx.mounts, 1, '补探失败的冷却保持原样（v782 起的行为）');
});

/* ---------- v882（2026-12-24）：原生行隐形（重切换留在隐藏子树）两拍落穿重挂 ---------- */
function nativeRowReconcile() {
  let now = 1000000;
  const clock = { now: () => now };
  const group = {};
  const row = { isConnected: true, getBoundingClientRect: () => ({ width: row.w, height: row.h }) };
  row.w = 400; row.h = 40;
  const ctx = {
    Date: clock, csWanted: () => true, csMode: true, cardCache: null,
    csBox: { isConnected: true, parentElement: row }, bar: { isConnected: true, parentElement: group },
    csGroup: group, csRow: row, csSynth: { isConnected: true }, csTryAt: 0, mounts: 0,
    csMount: () => { ctx.mounts++; ctx.csMode = true; return true; },   // 桩模拟成功重挂（生产 csMount 会置回 csMode 并重指引用）
    csDetach() { throw new Error('稳态不得 detach'); },
    releasePads() { throw new Error('稳态不得走到重挂段'); },
    mountBelowCard() { throw new Error('稳态不得回退悬浮'); },
  };
  vm.createContext(ctx);
  vm.runInContext(sliceOverlay('    function csTrackReconcile() {', '    /* ---------- 定位：重活低频') +
    '\nthis.reconcile = csTrackReconcile;', ctx);
  return { ctx, row, beat(ms) { now += ms; ctx.reconcile(); } };
}

test('原生行被宿主留在隐藏子树（0×0）连续两拍落穿重挂；可见行保持就位（v882 选视觉模型重挂洞）', () => {
  const r = nativeRowReconcile();
  r.beat(16);
  assert.equal(r.ctx.mounts, 0, '可见行：就位，不重挂');
  r.row.w = 0; r.row.h = 0;   // 宿主重切换把行藏了（isConnected 仍在）
  r.beat(16);
  assert.equal(r.ctx.mounts, 0, '首拍隐形只记连拍（迟滞防布局动画抖动）');
  r.beat(16);
  assert.equal(r.ctx.csMode, false, '连续两拍 0×0：离开行态落穿重挂');
  assert.equal(r.ctx.csTryAt, 0, '冷却同时清零：重挂路径立即可走');
  r.row.w = 400; r.row.h = 40;
  r.ctx.cardCache = {}; r.ctx.releasePads = () => {};
  r.beat(16);
  assert.equal(r.ctx.mounts, 1, '下一拍重挂');
  r.beat(16);
  assert.equal(r.ctx.mounts, 1, '重挂后可见行恢复就位，不再重挂');
});

test('量不出矩形（桩环境）维持原就位语义，不触发重挂（v882 兼容桩）', () => {
  let now = 1000000;
  const clock = { now: () => now };
  const group = {};
  const row = { isConnected: true };   // 无 getBoundingClientRect：老桩环境
  const ctx = {
    Date: clock, csWanted: () => true, csMode: true, cardCache: null,
    csBox: { isConnected: true, parentElement: row }, bar: { isConnected: true, parentElement: group },
    csGroup: group, csRow: row, csSynth: { isConnected: true }, csTryAt: 0, mounts: 0,
    csMount: () => { ctx.mounts++; return true; },
    csDetach() { throw new Error('稳态不得 detach'); },
  };
  vm.createContext(ctx);
  vm.runInContext(sliceOverlay('    function csTrackReconcile() {', '    /* ---------- 定位：重活低频') +
    '\nthis.reconcile = csTrackReconcile;', ctx);
  for (let i = 0; i < 5; i++) { now += 16; ctx.reconcile(); }
  assert.equal(ctx.mounts, 0, '量不出矩形：不落穿（原语义）');
});

test('引用失效当拍离开行态、下一拍立即重挂——自建行补探留下的冷却不得拦住重挂（v809）', () => {  const r = synthRowReconcile(true);
  r.beat(16);
  assert.equal(r.ctx.mounts, 1, '首拍补探一次并进入冷却');
  r.ctx.csBox.parentElement = null;   // React 整子树重挂：引用失效
  r.beat(16);
  assert.equal(r.ctx.csMode, false, '引用失效当拍就离开行态（不等冷却）');
  assert.equal(r.ctx.csTryAt, 0, '冷却同时清零：下方的重挂路径看得见');
  r.ctx.csBox.parentElement = r.ctx.csSynth;   // 新子树就位
  r.ctx.cardCache = {}; r.ctx.releasePads = () => {};
  r.beat(16);
  assert.equal(r.ctx.mounts, 2, '下一拍立即重挂（否则条要多缺席至多 250ms）');
});

/* ---------- v815（每日巡检 2026-12-18 WDA-335）：自建行稳态留下的冷却不得拦住换绑/切形态后的首拍重挂 ----------
 * v809 让补探成功也进冷却——自建行稳态下 csTryAt 几乎恒在 250ms 内（每次到期即重探）。setComposer（切会话、宿主重挂
 * 输入区）与 csDetach（切 standalone/off/药丸）都只把 csMode 置回 false、不清 csTryAt：紧接着走重挂段要等冷却过期，
 * 条在新会话/新形态里至多缺席 250ms。两个入口都要把冷却一并清零（引用失效支路 v809 已清）。
 * 三个函数都是实例闭包里的：自由变量从上下文注入，只走本组用例的路径——其余分支的桩一律抛错，走到即红。 */
function rebindHarness(mountOk = true) {
  let now = 1000000;
  const card = {};
  const ctx = {
    Date: { now: () => now }, csWanted: () => true, csMode: true, cardCache: card, cardMode: false, csTryAt: 0, mounts: 0,
    csBox: { isConnected: true, parentElement: null, remove() {} },
    bar: { isConnected: true, parentElement: null, style: {}, classList: { contains: () => false } },
    csGroup: {}, csRow: null, csSynth: { isConnected: true }, csRowMo: null, lastPos: [0, 0], cardHost: null, detRootEl: null,
    composer: { isConnected: true, parentElement: null }, quotaFloatCache: null,
    document: { body: {}, querySelectorAll: () => [] },
    csMount: () => { ctx.mounts++; return mountOk; },
    releasePads() {}, cancelGitRefresh() {}, clearPillSurface() {}, csSynthRemove() {}, csLooseClean() {},
    findDetRoot: () => null, composerCardOf: () => card,
    mountBelowCard() { throw new Error('换绑后的首拍必须走行态重挂，不得回退悬浮'); },
    mountInCard() { throw new Error('不得走卡内形态'); },
  };
  ctx.csBox.parentElement = ctx.csSynth; ctx.csRow = ctx.csSynth; ctx.bar.parentElement = ctx.csGroup;
  vm.createContext(ctx);
  vm.runInContext(sliceOverlay('    function csDetach() {', '    /* v805 自建同位胶囊行') + '\n' +
    sliceOverlay('    function csTrackReconcile() {', '    /* ---------- 定位：重活低频') + '\n' +
    sliceOverlay('    function setComposer(el) {', '    /* ---------- v582 ZCode 增强') +
    '\nthis.reconcile = csTrackReconcile; this.rebind = setComposer;', ctx);
  return { ctx, beat(ms) { now += ms; ctx.reconcile(); } };
}

test('自建行稳态下换绑 composer：冷却一并清零，下一拍立即重挂（v815）', () => {
  const r = rebindHarness();
  r.beat(16);   // 首拍补探一次并进入冷却（稳态：冷却几乎恒热）
  assert.equal(r.ctx.mounts, 1);
  assert.ok(r.ctx.csTryAt > 0, '补探后进入冷却');
  r.ctx.rebind({ isConnected: true, parentElement: null });   // 切会话 / 宿主重挂输入区
  assert.equal(r.ctx.csMode, false);
  r.beat(16);
  assert.equal(r.ctx.mounts, 2, '换绑后的首拍必须重挂（冷却不清＝条在新会话里至多缺席 250ms）');
  assert.equal(r.ctx.csTryAt, 0, '重挂成功即清冷却');
});

test('自建行稳态下切形态再切回：csDetach 清冷却，切回行态的首拍即重挂（v815）', () => {
  const r = rebindHarness();
  r.beat(16);
  assert.equal(r.ctx.mounts, 1);
  let wanted = false;
  r.ctx.csWanted = () => wanted;
  r.beat(16);   // 切 standalone/off/药丸：csDetach
  assert.equal(r.ctx.csMode, false);
  assert.equal(r.ctx.csRow, null);
  wanted = true;   // 切回行态
  r.beat(16);
  assert.equal(r.ctx.mounts, 2, '切回行态的首拍必须重挂');
});

test('换绑后首试立即、失败仍按 250ms 冷却重试（v815 清冷却不等于放开限频）', () => {
  const r = rebindHarness(false);
  r.beat(16);
  assert.equal(r.ctx.mounts, 1);   // 稳态补探（失败同样进冷却）
  r.ctx.rebind({ isConnected: true, parentElement: null });
  r.beat(16);
  assert.equal(r.ctx.mounts, 2, '换绑后首试立即');
  for (let i = 0; i < 10; i++) r.beat(16);   // 160ms
  assert.equal(r.ctx.mounts, 2, '失败后 250ms 内不再重试');
  r.beat(120);
  assert.equal(r.ctx.mounts, 3, '冷却过期才再试');
});

test('VERSION：产物带着 06 分片声明的代际值（不写死代际号）', () => {
  // 这里曾把代际值写死成字面量（v808 → v809 → v813），每次升代际都得手改：#977 升到 v814 时漏改，主线确定性红
  // （每日巡检 2026-12-18 WDA-331）。PR #848 之后测试树只留「恰一处」计数锁、不再钉代际值；这里改为从 06 分片现读
  // 声明值、再核对构建产物 overlay.js——升代际不必再动本文件，分片改了没重建照样红（本文件其余断言读的是分片拼接，
  // 那一份与分片永远自洽，拿它比对等于恒真）。升号本身由 check_overlay_version 把关。取值形态与它的 VERSION_RE 同款
  // （整数或点分热修号），行首锚定防先取到注释里的同形文字。
  const declared = readOverlayPart('06-instance-dom-and-styles.js').match(/^[ \t]*var VERSION = "(v[0-9]+(?:\.[0-9]+)*)"/m);
  assert.ok(declared, '06 分片声明 var VERSION');
  assert.ok(readOverlayProduct().includes('var VERSION = "' + declared[1] + '"'),
    '构建产物带着 06 分片声明的 ' + declared[1] + '（不一致＝分片改了没重建）');
});
