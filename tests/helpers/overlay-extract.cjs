'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const OVERLAY_PATH = path.join(ROOT, 'overlay.js');
const INJECT_PATH = path.join(ROOT, 'inject-main.cjs');
const SRC_DIR = path.join(ROOT, 'src', 'overlay');

const _sourceCache = new Map();

/* overlay.js 是去注释的构建产物（scripts/js_strip_comments.py，行号与分片逐行对应）。测试里的「源码」
 * 一律指带注释的 src/overlay 分片拼接——切片起止锚点与「源码契约」断言大量以注释行为锚，读产物会全部
 * 失配。要核对产物字节本身（体积、去注释结果）用 readOverlayProduct()。 */
const PART_RE = /^[0-9]{2}-[A-Za-z0-9_-]+\.js$/;
/* VERSION 台账折叠：与 scripts/build_overlay.py 的 _LEDGER_BLOCK_RE / _fold_version_ledger 同一形状
 * （多行台账注释收敛成 var VERSION 同行的单行注释）。 */
const LEDGER_BLOCK_RE = /[ \t]*\/\* VERSION 台账[^\n]*\r?\n((?:[ \t]*\* [^\n]*\r?\n)+)[ \t]*\*\/\r?\n([ \t]*var VERSION = "[^"]+";)/;

function readOverlayProduct() {
  return fs.readFileSync(OVERLAY_PATH, 'utf8');
}

function buildAnnotatedOverlay() {
  const parts = fs.readdirSync(SRC_DIR).filter((name) => PART_RE.test(name)).sort();
  assert.ok(parts.length > 0, `未找到任何 overlay 分片: ${SRC_DIR}`);
  const annotated = parts.map((name) => fs.readFileSync(path.join(SRC_DIR, name), 'utf8')).join('').replace(
    LEDGER_BLOCK_RE,
    (m, body, decl) => `${decl}   //${body.split(/\r?\n/).filter(Boolean).map((line) => line.replace(/^[ \t]*\* /, '')).join(' ')}`,
  );
  /* 去注释只删注释、不动任何换行：分片与产物行数不等，说明产物过期（改了分片没重建）——单跑一个测试
   * 文件不经 sync_plugin --check，在这里直接点名。
   * 例外：build_overlay.py 在产物**尾部**追加的第三方许可注释块（MIT 要求随实质性副本分发）。
   * 尾块位于最后一个分片行之后，不影响任何「分片行号 ↔ 产物行号」对齐；尾块行数按标记实测计入对账。 */
  const product = readOverlayProduct();
  const licenseMarker = '\n/* Third-party license';
  const licenseIdx = product.indexOf(licenseMarker);
  let expectedLines = annotated.split('\n').length;
  if (licenseIdx >= 0) expectedLines += product.slice(licenseIdx).split('\n').length - 1;
  assert.equal(expectedLines, product.split('\n').length,
    'overlay.js 与 src/overlay 分片行数不一致：产物可能过期，先运行 python3 -B sync_plugin.py');
  return annotated;
}

function readOverlaySource(relFile = 'overlay.js') {
  if (!_sourceCache.has(relFile)) {
    const fullPath = relFile === 'overlay.js' ? OVERLAY_PATH
      : relFile === 'inject-main.cjs' ? INJECT_PATH
      : path.join(ROOT, relFile);
    _sourceCache.set(relFile, relFile === 'overlay.js' ? buildAnnotatedOverlay() : fs.readFileSync(fullPath, 'utf8'));
  }
  return _sourceCache.get(relFile);
}

function readInjectSource() {
  return readOverlaySource('inject-main.cjs');
}

function readOverlayPart(partName) {
  return fs.readFileSync(path.join(SRC_DIR, partName), 'utf8');
}

/**
 * 按起止锚点提取源码片段（统一断言与错误信息，避免各测试手写脆弱的 indexOf 算术）。
 * @param {string} startAnchor 起始锚点子串（包含在返回结果内）
 * @param {string} endAnchor   结束锚点子串（默认不包含在返回结果内）
 * @param {object} [opts]
 * @param {string} [opts.file='overlay.js'] 目标文件相对根路径
 * @param {boolean} [opts.includeEnd=false] 是否把 endAnchor 一并包含进返回片段
 */
function sliceOverlay(startAnchor, endAnchor, opts = {}) {
  const file = opts.file || 'overlay.js';
  const src = readOverlaySource(file);
  const a = src.indexOf(startAnchor);
  assert.ok(a >= 0, `未找到起始锚点 (${file}): ${startAnchor}`);
  const b = src.indexOf(endAnchor, a + startAnchor.length);
  assert.ok(b > a, `未找到结束锚点 (${file}): ${endAnchor} (after ${startAnchor})`);
  return src.slice(a, opts.includeEnd ? b + endAnchor.length : b);
}

/* 目标文件缺省是 inject-main.cjs；实现迁进主进程业务域（domain-<组>.cjs）的区段，切片改从域文件取，
 * 调用方的装载方式与沙箱不变。具名切片在登记项第三个元素里写 file，自由切片经 opts.file 传。 */
function sliceInject(startAnchor, endAnchor, opts = {}) {
  return sliceOverlay(startAnchor, endAnchor, { ...opts, file: opts.file || 'inject-main.cjs' });
}

/**
 * 按具名逻辑区段提取 overlay.js 源码片段，集中维护常用测试切片边界。
 */
const NAMED_SLICES = {
  visCache: ['    function isOwnOverlay(el) {', '    function findComposer() {'],
  coverCache: ['    function coverOK(el) {', '    /* 隐藏态诊断'],
  tpsBands: ['  function zuHasMeaningfulOutput', '  /* 思考态动效图标'],
  inSettingsView: ['  function inSettingsView(el) {', '  function coordinator() {'],
  coordinatorBlock: ['  function inSettingsView(el) {', '  /* ---------- 实例工厂（v61.1）'],
  findComposer: ['    function findComposer() {', '    function collectDiag(extra) {'],
  deepFind: ['    function deepFind() {', '    /* 输入框是否真的露在屏幕上'],
  anchorCard: ['    /* 从 textarea 向上找视觉卡片容器', '    /* 读原生 UI 的上下文总量'],
  ctxBandOf: ['    var CTX_BANDS', '    function html(d) {'],
  updateLive: ['    function updateLive() {', '    var ZU_HB_FAST_MS ='],
  autoCompactHelpers: ['    /* ---------- v179 自动压缩阈值（⚙ 面板渲染与提交的单一出口） ---------- */', '    function srcStatusText(sv) {'],
  autoCompactInfoText: ['    /* v179 阈值行文案', '    /* v487 上下文容量弹层分项构成增强'],
  paneScopeHelpers: ['  function collectSidWs()', '  /* ---------- 回复末尾速率行'],
  fiberSideIdHelpers: ['  function fiberSideIdOf(', '  function detSeenKey'],
  sidePaneKeyOf: ['    function sidePaneKeyOf(el) {', '    var SEL = '],
  sessionForBlock: ['  function sessionFor(', '  window.__zusagePluginRequests'],
  remoteViewBlock: ['      var myTarget = p.remote_target || "";', '      lastSub = view.sub;'],
  hitItemFor: ['function hitItemFor', '/* 事件挂 document 捕获阶段'],
  tipLeaveAt: ['    function tipLeaveAt(x, y) {', '    listenGlobal(document.documentElement, "mouseleave"'],
  tipOutsideDown: ['    function tipOutsideDown(e) {', '    listenGlobal(document, "mousedown", tipOutsideDown'],
  tipGlobalEsc: ['    function tipGlobalEsc(e) {', '    listenGlobal(document, "keydown", tipGlobalEsc'],
  hideTipFn: ['    function hideTip(force, cause) {', '    function positionTip(el, keepTop) {'],
  zuBarSpeedView: ['  var DEFAULT_CHARS_PER_TOKEN = 2;', '  /* 思考态动效图标'],
  positionSubPop: ['    function positionSubPop() {', '    var subRateTimer = 0;'],
  buildSubPop: ['    function subPopItems(sub) {', '    function positionSubPop() {'],
  /* v481 面板 800ms tick：估速文案刷新（.subrate 与左列 .zu-spnav-live 双选择器契约） */
  subRateTickPanel: ['    function subRateTickPanel() {', '    function subPopFollowPush(view) {'],
  tpsBandsTable: ['  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成'],
  tpsBandOnly: ['  var TPS_BANDS = [', '  /* tooltip 档位行文本'],
  buildLiveTip: ['    function buildLiveTip(speedView) {', '    /* 行内 SVG 线性图标（v54）'],
  statusRotator: ['  /* ==================== Status Rotator & Whale Tail (v268 移植；后按用户规格收敛) ====================', '  /* 设置页（MCP 配置等）内的编辑框不是聊天输入框'],
  subAgentRows: ['    var SUBROW_TID_PREFIX = "v4-subagent-open-side-pane-";', '    function subRateTick('],
  wfRunCards: ['    var WF_CARD_TID = "workflow-card";', '    /* 每次主桥数据到达时 reconcile'],
  subStatItems: ['    /* 心跳读快照（issue #309', '    /* 每次主桥数据到达时 reconcile'],
  /* v350 状态栏排序/优先级共享助手（00 分片）：html() 尾部 zuBarSortItems 的定义区。
   * tip-layout/tooltip-span/speed-chart 家族只切 07 分片进 VM，html() 新引用模块级助手
   * 时必须把这个切片前置拼进 helpers（zuBarSortItems is not defined 断链，62 例回归根因）。 */
  barOrderHelpers: ['  var ZU_BAR_KEYS =', '  var state = {'],
  /* 速度格稳定占位：展示协调器（08，updateLive 尾部到 liveTipBuiltAt
   * 声明之前的全部实例级状态）与折叠段的折叠/回展循环（12，候选计算到 speedMinOn 回写）。
   * 行为测试见 overlay-speed-slot.test.cjs（协调器时间戳显式注入；折叠循环用可控 scrollWidth 桩）。 */
  speedDisp: ['    /* ---------- 展示协调器', '    var liveTipBuiltAt = -Infinity'],
  speedFoldLoop: ['      var candidates = zuBarFoldOrder(rows.map(', '      syncSeparators();\n      var hidden = rows.filter('],
  /* 精简主题速率 chip 的面/档位色/全称取值段（11 分片 syncTpsChip；v476 起首行是会话均兜底面判定 avgFace） */
  tpsChipFace: ['      var avgFace = v.kind !== "live" && !(v.dbTps > 0) && v.sessAvg > 0;', '      var prevT = chip.__zuT;'],
  /* 折叠判据的内容宽：可见子项 rect 宽度和 + gap（scrollWidth 以 clientWidth 为下限，量不出富余） */
  speedContentWidth: ['    function zuBarContentWidth() {', '    function syncBarOverflow() {'],
  /* 折叠重算开头：清空上一轮折叠集与速度格极窄档（每轮从头重算） */
  speedFoldReset: ['      rows.forEach(function (el) { el.dataset.zuFolded = "0"; delete el.dataset.zuEndlead; });', '      function syncSeparators() {'],
  /* 药丸速度格档位升降（12 分片，条宽触顶降档、富余够升档） */
  speedPillTier: ['    var pillSpeedTier = 0, pillSpeedEmAt = 0, pillSpeedEm = 14;', '    function barMorePosition() {'],
  /* 精简速率 chip 的布局档位（11 分片）：纯函数 zuTsbTierNext + 测量/写类名 zuTsbTierSync */
  tsbTier: ['    var ZU_TSB_TIERS = [', '    function syncTpsChip() {'],
};

/**
 * 按具名逻辑区段提取 inject-main.cjs 源码片段。
 */
const INJECT_SLICES = {
  pollPluginRequests: ['async function pollPluginRequests() {', 'setInterval(pollPluginRequests, 1000);'],
  /* v684 app.asar 换名消费器（TCC App Management 根治）：请求/ack 契约行为测试切片 */
  asarSwap: ['function consumeAsarSwapRequest() {', 'function hotTickBody() {'],
  pushPluginState: ['function pushPluginState(wc, state) {', '/* ack 必须先于更新器初始化'],
  deliverPluginRequest: ['function deliverPluginRequest(wc, requestId, result) {', '/* ---------- ⚙ 设置开关：稳定路由'],   /* 切片尾：设置开关迁入 domain-settings.cjs 后，紧随其后的是稳定路由块 */
  /* v458 子代理统计行：主桥逐问富文本查询段（--current 门与 sess_subagent_ 前缀分支）；
     v543（issue #607）签名追加第八参 lang，锚点随签名同步 */
  /* 实现在 domain-turn-text.cjs（主进程业务域）：切片尾是域文件的模块导出 */
  turnTextQuery: ['function queryTurnText(sid, wc, plainUnits, forceKmb, unitEpoch, noCost, turnRef, lang) {', '\nmodule.exports = { id:', { file: 'domain-turn-text.cjs' }],
  cdpSwitchBlock: ['/* CDP 调试口', 'catch (e) { LOG("cdp remote-debugging-port switch failed:", e.message); }', { includeEnd: true }],
  pendingZipBlock: ['/* ---------- v339 pending 更新包清理自愈', '/* ---------- v202 更新日志'],
  /* 实现在 domain-release-notes.cjs（主进程业务域）：切片尾是域文件的模块导出 */
  handleReleaseNotesRequest: ['async function handleReleaseNotesRequest(req, wc) {', '\nmodule.exports = { id:', { file: 'domain-release-notes.cjs' }],
  /* 系统状态采样：内核只剩稳定路由（其后照旧是资源中心脱敏、Fastfetch IPC 与 handleResmonRequest 路由）；实现在
     domain-sysmon.cjs（主进程业务域）。域切片不含绑定行与状态声明——沙箱把状态与服务直接放顶层；两段拼在一起时
     内核段在前、域正文在后（域里的 handleSysmonRequest 覆盖内核的同名路由，内核的 sysmonSync 留给 Fastfetch 段用） */
  sysmonBlock: ['/* ---------- v356 系统状态采样', '\n/* ---------- v202 更新日志'],
  sysmonDomain: ['function pushSysmonTo(wc, frame) {', '\nmodule.exports = { id:', { file: 'domain-sysmon.cjs' }],
  /* 窗口清理两条（兜底清扫 / 窗口销毁）：只要这两个函数，沙箱自己给状态表与同步桩 */
  sysmonCleanup: ['function forgetSysmonWindow(wcId) {', '\nfunction invalidateSysmonGroup(', { file: 'domain-sysmon.cjs' }],
  /* Fastfetch 硬件传感器增强：IPC/推送/对话适配 + 管理器初始化 */
  fastfetchBlock: ['/* ---------- Fastfetch 硬件传感器增强 IPC / 推送 / 原生对话适配', 'async function handleResmonRequest(req, wc) {'],
  fastfetchInitBlock: ['/* ---------- Fastfetch 硬件传感器组件管理器', '/* ---------- v258 主进程子模块热替换'],
  /* 市场行情设置（D07′）：主进程桥的锁/校验/读写/目录监听区块 */
  /* 实现在 domain-market-settings.cjs（主进程业务域） */
  marketSettings: ['/* ---------- market settings (D07′', '/* end market settings */', { includeEnd: true, file: 'domain-market-settings.cjs' }],
};

function getNamedSlice(name, opts = {}) {
  const pair = NAMED_SLICES[name];
  assert.ok(pair, `未知 overlay 具名切片: ${name}`);
  return sliceOverlay(pair[0], pair[1], { ...(pair[2] || {}), ...opts });
}

function getInjectSlice(name, opts = {}) {
  const pair = INJECT_SLICES[name];
  assert.ok(pair, `未知 inject-main 具名切片: ${name}`);
  return sliceInject(pair[0], pair[1], { ...(pair[2] || {}), ...opts });
}

/* 设计 Token 包装规范化：把 `var(--zu-ui-<name>,X)` 还原成 X（只剥最外层、括号配对）。
 * 供既有源码串断言继续按「迁移前的原文」匹配：Phase 3 起桌面分片里的宿主颜色引用统一包了一层语义 Token，
 * 取值不变；包装本身的正确性（host 一致、内层原文不变、候选清零）由 tests/overlay-ui-token-wraps.test.cjs 接管。 */
function unwrapTokens(src) {
  const re = /var\(--zu-ui-[a-z0-9-]+,/g;
  let out = '', i = 0, m;
  while ((m = re.exec(src))) {
    if (m.index < i) continue;
    let depth = 0, end = -1;
    for (let k = m.index + m[0].length; k < src.length; k++) {
      const c = src[k];
      if (c === '(') depth++;
      else if (c === ')') { if (depth === 0) { end = k; break; } depth--; }
    }
    if (end < 0) continue;
    out += src.slice(i, m.index) + src.slice(m.index + m[0].length, end);
    i = end + 1;
    re.lastIndex = i;
  }
  return out + src.slice(i);
}

/* 颜色引用扫描（tests/overlay-ui-token-wraps.test.cjs 用）：与 Phase 3 批量包装脚本同一套判定——
 * 逐行、同行括号配对，配对完成前遇到引号即记 bad（工具识别不了的写法，不猜）。
 * 注释文本不扫：以星号开头的行扫到行内首个块注释结束符为止（其后若还有代码照扫），双斜杠开头的行整行跳过。
 * tokenHosts：宿主变量名（--color-X）→ Token 名（--zu-ui-c-…）。返回：
 *   wrapped          [{ line, token, inner, outer }] 每个 `var(--zu-ui-c-<name>,<inner>)`；outer 是包着它的非 Token 变量名（插件自有自定义属性的取值位，如 --zu-pill-bg），没有则 undefined
 *   bare             [{ line, host, expr }]        未包装、宿主变量名能映射到 Token 的 var(--color-X…)
 *   inHostFallback   [{ line, host, token }]       落在不可映射宿主 var(--color-…) 回退位里的 Token 包装
 *   bad              [{ line, why, text }]         括号配对失败、或行尾跨行拼接（var( / var(" +）的引用 */
function scanColorRefs(src, tokenHosts) {
  const out = { wrapped: [], bare: [], inHostFallback: [], bad: [] };
  const OCC = /var\(--zu-ui-c-([a-z0-9-]+),|var\(\s*(--color-[A-Za-z0-9-]+)/g;
  const TOKEN_IN = /var\(--zu-ui-c-([a-z0-9-]+),/g;
  const matchParen = (line, k) => {   // line[k] 必须是 "("；返回配对的右括号下标，遇字符串边界或越界返回 -1
    let depth = 0;
    for (; k < line.length; k++) {
      const c = line[k];
      if (c === "'" || c === '"' || c === '`') return -1;
      if (c === '(') depth++;
      else if (c === ')') { if (depth === 1) return k; depth--; }
    }
    return -1;
  };
  const lines = src.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const st = line.trimStart();
    let i = 0;
    if (st.startsWith('*') || st.startsWith('/*')) {
      const k = line.indexOf('*/');
      if (k < 0) continue;
      i = k + 2;
    } else if (st.startsWith('//')) continue;
    /* 行尾是 var( / var(" + / var(` + 这类跨行拼接：本行看不到完整表达式，直接记 bad（更隐蔽的跨行写法扫描器不识别，见规格 §9.1） */
    if (/var\(\s*["'`]?\s*\+?\s*$/.test(i ? line.slice(i) : line)) out.bad.push({ line: li + 1, why: 'cross-line-var', text: line.slice(-40) });
    for (let m; (OCC.lastIndex = i), (m = OCC.exec(line)); ) {
      const end = matchParen(line, m.index + 3);
      if (m[1] !== undefined) {
        if (end < 0) { out.bad.push({ line: li + 1, why: 'token-wrap-unterminated', text: line.slice(m.index, m.index + 60) }); i = m.index + m[0].length; continue; }
        const inner = line.slice(m.index + m[0].length, end);
        const om = /var\((--[A-Za-z0-9-]+),\s*$/.exec(line.slice(Math.max(0, m.index - 80), m.index));
        out.wrapped.push({ line: li + 1, token: '--zu-ui-c-' + m[1], inner, outer: om ? om[1] : undefined });
        i = end + 1;
        continue;
      }
      const host = m[2];
      if (end < 0) { out.bad.push({ line: li + 1, why: 'unterminated', text: line.slice(m.index, m.index + 60) }); i = m.index + m[0].length; continue; }
      if (tokenHosts.has(host)) { out.bare.push({ line: li + 1, host, expr: line.slice(m.index, end + 1) }); i = m.index + m[0].length; continue; }
      // 不可映射的宿主变量：整段跳过，只登记其回退位里的 Token 包装
      const inner = line.slice(m.index + m[0].length, end);
      for (const t of inner.matchAll(TOKEN_IN)) out.inHostFallback.push({ line: li + 1, host, token: '--zu-ui-c-' + t[1] });
      i = end + 1;
    }
  }
  return out;
}

/* 统计卡 <style> 里的 @keyframes 块：动画名是全局命名定义、没法作用域化，按「zu 命名空间 + 被本卡引用」
 * 单独受检。tip-layout 家族的逐条规则卫生检查按 `}` 切段、取首段当选择器，遇到它会切出
 * `@keyframes zu-x`、`50%`、`to` 三类非选择器片段而误报越域。返回 { css: 去掉 keyframes 块的样式,
 * names: 动画名列表 }。帧体不含嵌套花括号（仓库全部 keyframes 都是这个形态）。 */
function stripKeyframes(style) {
  const names = [];
  const css = style.replace(/@keyframes\s+([\w-]+)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, (block, name) => {
    names.push(name);
    return '';
  });
  return { css, names };
}

module.exports = {
  unwrapTokens,
  scanColorRefs,
  stripKeyframes,
  ROOT,
  OVERLAY_PATH,
  INJECT_PATH,
  SRC_DIR,
  NAMED_SLICES,
  INJECT_SLICES,
  readOverlaySource,
  readOverlayProduct,
  readInjectSource,
  readOverlayPart,
  sliceOverlay,
  sliceInject,
  getNamedSlice,
  getInjectSlice,
};
