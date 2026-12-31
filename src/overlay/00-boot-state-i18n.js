/* ZCode token 用量状态条 v58（渲染进程注入，自包含 IIFE）。
 * 形态：输入框视觉卡片正下方的悬浮胶囊条 —— 给卡片加 margin-bottom 上移让位，
 *       条 fixed 悬浮在卡片边框外、窗口底边上的空带里，rAF 每帧跟随，
 *       左右两缘都与卡片对齐（宽=卡片实测宽；内容超宽先藏「本轮/会话累计」
 *       的缓存命中率，仍装不下右缘渐隐）。
 *       （条不能放在输入框中心点所在矩形内：命中检测自遮挡 = 周期性闪烁，v12-v14 实测。）
 * 视觉（v28）：半透明胶囊底 + 组间 │ 分隔 + 上下文微进度条（三档色）+ 子代理呼吸灯；
 *       条面只放主数值，明细进 hover title。
 * 视觉（v54 重写）：玻璃拟态胶囊（blur+内高光+分层投影）、发丝分隔线替代 │ 字符、
 *       条目悬浮底色提示可交互、行内 SVG 线性图标、tabular 数字、exc 呼吸闪烁、
 *       面板/tooltip/气泡统一圆角玻璃系；行为机制（tooltip 生命周期/遮挡豁免/面板互斥）零改动。
 * 主题（v58）：配色全量跟随客户端主题 —— 颜色一律 var(--color-*, 兜底值) 引用客户端语义
 *       变量（<html> 的 .dark 类翻转整套值，zai-light/zai-dark 特殊主题同样适配），
 *       MutationObserver 观察该类同步 .zu-light（仅剩阴影/光晕程度性差异）。
 * 字体（v64 定 mono；v315 起条/chip/tooltip 切 var(--font-sans, 旧硬编码栈兜底)，⚙ 设置
 *       域仍 mono）：字族/字号跟随客户端（macOS sans 解析为 SF Pro+苹方，mono 解析为
 *       SF Mono，均含中文回退）；字号一律
 *       var(--ui-font-size, 14px) 按应用 text-ui 档位加减偏移（设置页「界面字号」
 *       运行时写 <html> 内联 --ui-font-size，改动实时联动），不再硬编码 px。
 * 数据：主进程泵推 window.__zusageUpdate；显示项可在 ⚙ 面板配置（localStorage 持久化）。
 * 分屏（v61.1）：协调器每 600ms 扫描可见输入框，按 pane（data-pane-id）派发实例——
 *       一个 pane 一条，各自显示 composer 祖先链 data-session-id 指向的会话；
 *       各 pane 会话 id 汇总挂 window.__zusageWantSids 交泵强制拉取（旧泵忽略）。
 * 当前会话（v34）：泵按窗口注入 payload.mine（客户端渲染端经 IPC 向主进程上报的焦点会话 id，
 *       可为空串）；overlay 优先显示 mine 对应的池条目，池里还没有（新会话没数据）就显示
 *       零值 —— 绝不回退到"别的会话"的数字（多窗口共享 localStorage 时旧启发式必错，实测）。
 *       mine 缺失（辅助窗口/旧泵）才走 localStorage 键启发式 pickCurrent。
 * 热更新：主进程 mtime 检测 + new Function 语法校验后重注入；代际守卫防旧实例打架。
 * 原生按钮增强（v92）：输入框工具行的原生上下文按钮（chat-context-usage-trigger）
 *       环填充改状态条 cbar 同款（r9/描边3/圆帽/四档色/超限闪烁），百分比数值挂在
 *       trigger 按钮内（环右侧，悬停自动享受原生 hover 效果与「上下文容量」面板）——
 *       档位口径沿用原状态条上下文格的 ctxBandOf（v93 起该格已删，口径唯一承载处）；仅注入
 *       data-* 属性与末尾追加节点（React 不清理），React 数据更新重写 dasharray 由
 *       render/heavy 双 reapply 兜回；cw 缺失还原原生形态。
 * Git 状态 chip（v124）：挂在工具行左侧操作区，电脑操作关闭时仍保留位置；样式移植
 *       cc-pretty-statusline 的 git 段：⎇ 分支 ↑领先 ↓落后 (+插入行 -删除行 ?未跟踪文件)。
 *       数据由主进程旁路 git 查询按工作区路径推送（window.__zusageGitState），渲染端把各 pane
 *       的本地路径写 window.__zusageGitPaths 供主进程取并集；远端 pane / 非仓库 / 无 git 不挂载。
 * 诊断：异常与挂载信息写 window.__zusageDiag，由主进程泵取回写 diag-<n>.json。 */
(function () {
  if (window.__zusageOverlay) return;
  /* 代际守卫保底；正常热更新先主动释放上一代资源。 */
  if (window.__zusageDispose) window.__zusageDispose();
  /* v445：上一代 dispose 刚把「取消在途增强」推进旧队列；主桥按 tick 取走前，若旧队列被下方的
   * 整表重置换成空数组，取消就丢了（主进程那条在途请求只能等超时）。先留引用，重置后只把 cancel 带回来。 */
  var prevRequests = window.__zusagePluginRequests;
  window.__zusageOverlay = true;
  var disposed = false, coordinatorTimer = 0, bootTimer = 0;
  var instHbTimer = 0, instHbKey = "";   // v750：世界存活心跳（键与续期拍随代际清理，见 disposeOverlay）
  /* 只有远控接收端在注入前显式开启；帧内字段不能改变普通桌面的身份选择。 */
  var mobileMode = window.__zusageMobileMode === true, mobileBinding = "";
  var MY_GEN = (window.__zusageGen = (window.__zusageGen || 0) + 1);
  function stale() { return disposed || MY_GEN !== window.__zusageGen; }
  if (window.__zusageRateCleanup) window.__zusageRateCleanup();

  /* v291：代际号进 diag——重注入取证不再依赖偶发的计数字段归零（FATAL.gen 严格
   * 递增 = 新代际首帧实证，与 window.__zusageGen 同源；单例守卫下每代恰执行一次） */
  var FATAL = (window.__zusageDiag = { gen: MY_GEN });
  /* v750（12-10 内存排查）：世界存活心跳。插件在宿主里按会话/代际各占一个 JS 世界，window 互相
   * 隔离，本代观测不到被遗弃的旧世界；localStorage 跨世界共享，正好当活着账本——每代写一枚
   * 带时间戳的心跳键（60s 续期、10 分钟过期清理），FATAL.instHB.live 报「最近仍在执行的并发
   * 实例数」。live 长期大于 1 = 宿主逐代注册 world 未注销的直接量化（堆快照归因：blink
   * C++ Persistent roots 钉住 V8PerContextData，JS 层不可释放，只能宿主侧注销）。
   * 键名含 MY_GEN+随机盐：多窗口/多世界同 gen 不互踩。续期拍经 createVisibleInterval 门控，
   * 隐藏窗口暂停续期、回显后一分钟内自愈（过期阈值 10 分钟留足裕量）。 */
  try {
    var hbPrefix = "zusage3.instHB.", hbNow = Date.now(), hbLive = 0, hbDead = [];
    for (var hbi = 0; hbi < localStorage.length; hbi++) {
      var hbK = localStorage.key(hbi);
      if (!hbK || hbK.indexOf(hbPrefix) !== 0) continue;
      if (hbNow - (+localStorage.getItem(hbK) || 0) < 600000) hbLive++;
      else hbDead.push(hbK);
    }
    for (var hbd = 0; hbd < hbDead.length; hbd++) { try { localStorage.removeItem(hbDead[hbd]); } catch (eHbD) { } }
    instHbKey = hbPrefix + MY_GEN + "-" + Math.random().toString(36).slice(2, 8);
    localStorage.setItem(instHbKey, String(hbNow));
    FATAL.instHB = { t: hbNow, live: hbLive + 1 };
    instHbTimer = (typeof createVisibleInterval === "function" ? createVisibleInterval : setInterval)(function () {
      try {
        var hbN = Date.now(), hbL = 1, hbDead2 = [];
        localStorage.setItem(instHbKey, String(hbN));
        for (var hbj = 0; hbj < localStorage.length; hbj++) {
          var hbK2 = localStorage.key(hbj);
          if (!hbK2 || hbK2 === instHbKey || hbK2.indexOf(hbPrefix) !== 0) continue;
          if (hbN - (+localStorage.getItem(hbK2) || 0) < 600000) hbL++;
          else hbDead2.push(hbK2);
        }
        for (var hbk = 0; hbk < hbDead2.length; hbk++) { try { localStorage.removeItem(hbDead2[hbk]); } catch (eHbE) { } }
        FATAL.instHB = { t: hbN, live: hbL };
      } catch (eHbF) { }
    }, 60000);
  } catch (eHb) { }
  /* v349（issue #342，规则 18）：单拍成本测量——performance.now 单调且亚毫秒精度，缺位
   * （个别 eval 切片/旧夹具）回退 Date.now。仅规则 18 的回源退避与 tick 降频门使用。 */
  function perfMs() {
    return (typeof performance !== "undefined" && performance && typeof performance.now === "function") ? performance.now() : Date.now();
  }
  /* ---------- F-01 渲染端可见性门控（specs/perf-lag-reduction.md 规则 21、22；issue #518） ----------
   * 隐藏窗口里仍在跑的渲染定时器与 rAF 是后台波峰的一部分，Chromium 的后台节流并不覆盖全部路径
   * （主进程完全不受约束）——这里显式门控，行为不依赖宿主的节流策略。三个工具是跨分片契约，
   * 名字不得改；登记表、监听与补拍定时器全归模块级，随代际清理。
   * createVisibleInterval(fn, ms)：等价 setInterval(wrapped, ms)——wrapped 在 document.hidden === true 时
   *   直接返回、不调 fn，返回原生 id，调用点照旧 clearInterval(id)；无 document 或读 hidden 抛错按可见
   *   处理（切片沙箱兼容）。不持有状态，id 仍归各调用点的实例/模块闭包。
   * onVisibilityResume(fn, staggerMs)：登记 hidden→visible 后的补拍，同一函数重复登记幂等；document 上
   *   只挂一个 visibilitychange 监听（capture），转变时对每个登记项 setTimeout(fn, staggerMs)，执行前
   *   stale() 自卫。每次 visible 只触发一轮，四个时隙各至多一次、多实例/多分栏共享模块级单槽（防惊群）：
   *   0ms = track rAF 重启（12 分片）；50ms = 桥心跳立即一拍（08 分片）；150ms = 有界补扫（01、03 分片）；
   *   300ms = 主进程补拉（12 分片登记，发插件请求 stats-wake）。
   * zuVisibilityCleanup()：摘监听、清未触发的补拍定时器与登记表（disposeOverlay 统一调用）。 */
  function zuDocHidden() {
    try { return typeof document !== "undefined" && !!document && document.hidden === true; } catch (_) { return false; }
  }
  function createVisibleInterval(fn, ms) {
    return setInterval(function () { if (zuDocHidden()) return; fn(); }, ms);
  }
  var visResume = [], visTimers = [], visListener = null, visWasHidden = false;
  function zuVisibilityCleanup() {
    if (visListener) {
      try { document.removeEventListener("visibilitychange", visListener, true); } catch (_) { }
      visListener = null;
    }
    for (var i = 0; i < visTimers.length; i++) { if (typeof clearTimeout === "function") clearTimeout(visTimers[i]); }
    visTimers.length = 0;
    visResume.length = 0;
  }
  function zuVisFire(entry) {
    var tid = setTimeout(function () {
      var at = visTimers.indexOf(tid);
      if (at >= 0) visTimers.splice(at, 1);
      if ((typeof stale === "function" && stale()) || zuDocHidden()) return;   // 执行前自卫：已换代，或补拍未到点又转隐藏
      entry.fn();
    }, entry.ms);
    visTimers.push(tid);
  }
  function onVisibilityResume(fn, staggerMs) {
    if (typeof fn !== "function") return;
    for (var i = 0; i < visResume.length; i++) if (visResume[i].fn === fn) return;
    visResume.push({ fn: fn, ms: staggerMs || 0 });
    if (visListener || typeof document === "undefined" || !document || typeof document.addEventListener !== "function") return;
    visWasHidden = zuDocHidden();
    visListener = function () {
      if (typeof stale === "function" && stale()) { zuVisibilityCleanup(); return; }   // 旧代闭包自卫：下一个事件自摘
      if (zuDocHidden()) { visWasHidden = true; return; }
      if (!visWasHidden) return;   // 只认 hidden→visible 转变：重复的 visible 事件不重复补拍
      visWasHidden = false;
      for (var j = 0; j < visResume.length; j++) zuVisFire(visResume[j]);
    };
    try { document.addEventListener("visibilitychange", visListener, true); } catch (_) { visListener = null; }
  }
  /* F-01（规则 26）诊断落盘门控的渲染端真值：主进程随插件状态推送布尔 diag（pushPluginState），
   * 旧主进程缺失按 false。实时读 window.__zusagePluginState（01 分片 __zusagePluginUpdate 的落地对象，
   * 新代际由 state.pluginUpdate 种子继承），不另存副本以免与推送脱节。 */
  function zuPluginDiagOn() {
    try { return typeof window !== "undefined" && !!window && !!window.__zusagePluginState && window.__zusagePluginState.diag === true; } catch (_) { return false; }
  }
  /* v179 子代理槽位定位诊断（随泵写 diag-*.json）：字段原地更新，对象挂模块级——
   * 多实例（分屏/辅助对话）各自身上都有 subRateTick，实例级声明会互相覆盖且
   * dispose 后残留冻结值（v180 review）；字段在最近一次 reconcile 的槽位分布，
   * acqFn=桥是否已提供 acquire 访问器（0=桥还是 v1，运行期估算必然缺席）。 */
  var SUBRATE_DIAG = FATAL.subRate = { want: 0, bound: 0, rate: 0, think: 0, calib: 0, noStore: 0, acqFn: 0, t: 0 };

  /* ---------- v497 平台适配接线（statusbar-cross-platform-architecture.md（git 历史） A 阶段） ----------
   * 桌面与远控页运行同一份 overlay：平台函数由各端编号分片定义同名实现，启动时绑定一次。
   * 桌面只绑定本地实现；移动 loader（src/mobile/20 分片 loadOverlay）在脚本节点上临时挂
   * {apiVersion, functions}，appendChild 同步执行 overlay 时经 document.currentScript 取走
   * 并保存到本代闭包，loader 在 finally 移除临时属性与节点。移动入口缺适配器、契约版本
   * 不符或缺必需函数时 fail-closed：supportsFeature 一律按不支持处理（隐藏未迁移功能、
   * 关内存、跳过偏好落盘——临时丢失实现不是产品隐藏配置），帧链按既有等待/不可用口径显示。
   * 功能注册表只登记已迁移功能；mobileScriptLink 是脚本链接展示项，两端都支持，
   * 为「全部分区子项隐藏」的空分区回退夹具提供独立开关。planQuota 仅桌面支持，手机整条额度链 fail-closed。 */
  var ZU_FEATURES = ["manageRelayPush", "mobileScriptLink", "gitStatus", "systemStatus", "turnStatsLine", "planQuota", "pluginUpdates", "promptEnhance", "nativeContext", "compactAction", "autoCompactThreshold", "openProjectFolder"];
  function zuDesktopSupportsFeature(id) { return ZU_FEATURES.indexOf(id) >= 0; }
  function zuUnsupportedFeature() { return false; }
  /* v498 C 阶段：必需函数清单扩展到取数与速度四接口（prepareFrame/selectView/
   * publishPaneDemand/startLiveSpeed，20 分片同名实现交付）。缺失任一按同一条款 fail-closed：
   * supportsFeature 全关 + 帧链等待态（selectView 缺席时 render 保留等待，prepareFrame 缺席
   * 时帧原样分发）。桌面模式的槽位恒 null——桌面入口直接选本地函数（__zusageUpdate/render/
   * spawnInstance 闭包内直调），不经本绑定。 */
  var ZU_PLAT_REQUIRED = ["supportsFeature", "prepareFrame", "selectView", "publishPaneDemand", "startLiveSpeed", "onDisplayPrefsChanged"];
  function zuPlatMiss(reason) {
    FATAL.platBind = reason;
    return { valid: false, supportsFeature: zuUnsupportedFeature,
      prepareFrame: null, selectView: null, publishPaneDemand: null, startLiveSpeed: null, onDisplayPrefsChanged: null };
  }
  var zuPlat = (function () {
    if (!(typeof mobileMode !== "undefined" && mobileMode)) {
      return { valid: true, supportsFeature: zuDesktopSupportsFeature,
        prepareFrame: null, selectView: null, publishPaneDemand: null, startLiveSpeed: null, onDisplayPrefsChanged: null };
    }
    var raw = null;
    try { raw = document.currentScript; raw = raw && raw.__zusagePlatformApi; } catch (ePlat) { raw = null; }
    if (!raw || typeof raw !== "object") return zuPlatMiss("no-adapter");
    if (raw.apiVersion !== 1) return zuPlatMiss("api-version:" + raw.apiVersion);
    var fns = raw.functions;
    if (!fns || typeof fns !== "object") return zuPlatMiss("missing:supportsFeature");
    for (var ri = 0; ri < ZU_PLAT_REQUIRED.length; ri++) {
      if (typeof fns[ZU_PLAT_REQUIRED[ri]] !== "function") return zuPlatMiss("missing:" + ZU_PLAT_REQUIRED[ri]);
    }
    return { valid: true, supportsFeature: fns.supportsFeature,
      prepareFrame: fns.prepareFrame, selectView: fns.selectView,
      publishPaneDemand: fns.publishPaneDemand, startLiveSpeed: fns.startLiveSpeed,
      onDisplayPrefsChanged: fns.onDisplayPrefsChanged };
  })();
  /* 唯一调用入口：统一收敛为布尔，平台实现返回非 true（含 undefined）都按不支持处理。 */
  function supportsFeature(id) { return zuPlat.supportsFeature(id) === true; }
  /* 多实例（v61.1）：热更新时泵只按 id 清 0 号条，其余实例的 DOM（条/tip/气泡/面板）
   * 在新代码启动时按类名统一自清；旧实例闭包靠 stale() 罢工。
   * 确定性历史行（[data-zusage-deterministic]，挂在消息流 turn 容器末尾）一并自清。
   * v80：面板（.zusage-panel）挂 body 不随条走，清理选择器单列。 */
  try {
    document.querySelectorAll(".zusage-root,.zusage-tip-root,.zusage-exc,.zusage-rate-tip,.zusage-quota-tip,.zu-quota,.zu-git,.zu-tsb,.zu-compact-btn,.zu-ac-info,.zu-ac-hint,.zu-compact-dlg,.zu-ctx-bkd-tok,.zu-trace-panel,.zu-rot-pk-dlg,.zu-qd-dlg,.zu-ud-dlg,.zu-qd-entry,.zu-qd-entries,.zu-arc-logdlg,#zu-qd-style,#zu-ud-style,#zu-ah-panel,.zu-pet-lib-dlg,.zu-pet3-menu,.zu-pet3-sub,.zu-pet3-dlg,.zu-pet3-chat,style.zu-pet3-chat-style,.zusage-git-tip,.zusage-panel,.zu-mp-host,.zu-mp-ov,[data-zusage-deterministic],[data-zusage-loading-status],.zu-more-panel,.zu-subrate,.zu-wfrun,.zu-substat,.zu-enhance,.zu-sysm,.zusage-sysmon-tip,.zusage-upd-note-tip,.zu-pico-ov,#zu-pico-style,.zu-smooth-caret,style.zu-caret-style,.zu-ghost-overlay,style.zu-suggest-style,.zu-mascot-stage,style.zu-mascot-style,.zu-settings-backdrop").forEach(function (el) { el.remove(); });
  } catch (e) { }
  try { document.querySelectorAll(".zu-theme-cfg").forEach(function (el) { el.remove(); }); } catch (e) { } /* zu-theme-wire：主题「自定义配置」弹框旧代自清（兜底，正常关闭走中心的 cfgClose） */
  /* v500：资源中心旧代顶栏 / Tooltip / 菜单 / 补丁样式自清（另起新语句，不改写上方既有清理行） */
  try { document.querySelectorAll(".zu-rc-root,.zu-rc-tip,.zu-rc-menu,.zu-patch-style,.zu-perf-style").forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); }); } catch (e) { }
  /* v758：性能 HUD 的 Lens Portal 挂在 body 上（05-perf-hud-ui），旧代节点随重注入自清；旧代的实时投影挂载
   * （globalThis 上的 wire，此刻还是上一代的对象）先解除对旧 store 的订阅——本代 05 分片随后才换上新对象。 */
  try { document.querySelectorAll(".zu-hud-lens").forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); }); } catch (e) { }
  try { if (globalThis.ZUsagePerfProjectionWire) globalThis.ZUsagePerfProjectionWire.detachAll(); } catch (e) { }
  /* 事件归约 wire（05-event-reducer-wire）与上面的投影挂载同构：每条 store 一个裸订阅加旁路 tracker，缺省开启，
   * 重注入后同样只剩这里的解除（另一个调用方只有设置页的显式关闭）；不清则旧代每次推送白算一遍、tracker 行对象不释放。 */
  try { if (globalThis.ZUsageEventReducerWire) globalThis.ZUsageEventReducerWire.detachAll(); } catch (e) { }
  /* v536：账号管家旧代节点自清（顶栏胶囊、轻面板、全局样式；外层单例正常热更新先走 zuAhDispose，这里是兜底） */
  try { document.querySelectorAll("#zu-ah-chip,#zu-ah-panel,style[data-zu-ah]").forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); }); } catch (e) { }
  /* v509：设计 Token 样式表旧代自清（specs/ui-design-system.md §3；另起新语句，不改写上方既有清理行） */
  try { document.querySelectorAll(".zu-ui-style").forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); }); } catch (e) { }
  /* v757：窄宽探针的常驻容器旧代自清（随实例 dispose 摘除，这里是兜底；另起新语句，不改写上方既有清理行） */
  try { document.querySelectorAll(".zu-probe-host").forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); }); } catch (e) { }

  try {
    document.querySelectorAll("[data-zu-pad],[data-zu-old-pad]").forEach(function (el) {
      el.style.paddingBottom = el.dataset.zuPad || el.dataset.zuOldPad || "";
      delete el.dataset.zuPad;
      delete el.dataset.zuOldPad;
    });
    document.querySelectorAll("[data-zu-cardpad]").forEach(function (el) {
      el.style.marginBottom = el.dataset.zuCardPad || "";
      delete el.dataset.zuCardPad;
    });
  } catch (e) { }

  /* ---------- 共享状态（多实例一致）：显示项/语言/上下文覆盖/最近一次数据 ---------- */
  var LS = { show: "zusage3.show", devKeepTip: "zusage3.devKeepTip", ctxOv: "zusage3.ctxOv", lang: "zusage3.lang", cnNum: "zusage3.cnNum", sec: "zusage3.sec", rstCdh: "zusage3.rstCdh", projPath: "zusage3.projPath", hudMode: "zusage3.hudMode", hudLive: "zusage3.hudLive", theme: "zusage3.theme", ctxEnh: "zusage3.ctxEnh", ctxBkd: "zusage3.ctxBkd", cmdkW: "zusage3.cmdkW", cmpAnn: "zusage3.cmpAnn", updSeen: "zusage3.updSeen", forceKmb: "zusage3.forceKmb", ctxCpt: "zusage3.ctxCpt", cost: "zusage3.cost", density: "zusage3.density", barJust: "zusage3.barJust", barOrder: "zusage3.barOrder", barPriority: "zusage3.barPriority", autoCompact: "zusage3.autoCompact", tipClick: "zusage3.tipClick", tipHoverMs: "zusage3.tipHoverMs", quotaRemain: "zusage3.quotaRemain", sysmonCfg: "zusage3.sysmonCfg", themePolicy: "zusage3.themePolicy", themeLink: "zusage3.themeLink",
    quotaDisplay: "zusage3.quotaDisplay", quotaFloatStyle: "zusage3.quotaFloatStyle", quotaFloatSource: "zusage3.quotaFloatSource", quotaFloatOffset: "zusage3.quotaFloatOffset", quotaBarOn: "zusage3.quotaBarOn", quotaPinnedSources: "zusage3.quotaPinnedSources", quotaLabelStyle: "zusage3.quotaLabelStyle", quotaMaxVisible: "zusage3.quotaMaxVisible", taskBgBadge: "zusage3.taskBgBadge", projRunSpin: "zusage3.projRunSpin", sessRunSpin: "zusage3.sessRunSpin", smoothCaret: "zusage3.smoothCaret", mascotEnabled: "zusage3.mascotEnabled", mascotMode: "zusage3.mascotMode", mascotRoster: "zusage3.mascotRoster", mascotHabitat: "zusage3.mascotHabitat", mascotHabIdx: "zusage3.mascotHabIdx", mascotHabDrag: "zusage3.mascotHabDrag", qAutorun: "zusage3.qAutorun", featureEnabled: "zusage3.featureEnabled",
    /* v779（issue 903）：输入框药丸布局三键（归一函数在 00-ui-d 分片，读取失败回缺省 auto）。
     * 纯渲染端偏好不进主进程 config.json；与既有 theme/barJust 等键并存，迁移零写入。 */
    csLayout: "zusage3.csLayout", csDivider: "zusage3.csDivider", csPillMode: "zusage3.csPillMode",
    /* v779 胶囊分界（2026-12-13 设计图定案）：csNativeAfter=「ZCode 原生胶囊」行锚——系统胶囊排在
     * 该格之后（__start__/__end__＝最前/最后，缺省 __end__＝插件全左的现状）；csDivs=✂ 分界线锚
     * （数组，渲染在对应格之后，≤4 条）。锚定到格键而非序号：排序卡里拖动格时标记自动跟格。 */
    csNativeAfter: "zusage3.csNativeAfter", csDivs: "zusage3.csDivs",
    /* v779 合并速度状态：行并入形态把「生成速度」与其后一格合成一枚胶囊（内联样式实现，morph 保 style） */
    csMergeSpeed: "zusage3.csMergeSpeed",
    /* v779 原生胶囊显隐：隐藏宿主状态胶囊的类型表（todo/git/activity…，CSS data 属性抑制，opt-in） */
    csNativeHide: "zusage3.csNativeHide" };
  /* 状态条排序与优先级只作用于条面项目，不改变工具行 Git 等宿主按钮。
   * quota（issue 982 多来源额度监控）：仅当排序卡「套餐额度」开关开（quotaBarOn，独立于显示位置）时才
   * 渲染的第九格；老用户已存的 barOrder 经 zuBarOrderNormalize 自动补尾，缺省行为零变化。组内各来源
   * 的顺序由 quotaPinnedSources 独立决定，与本表（整组在状态栏的拖拽排序）互不影响。 */
  var ZU_BAR_KEYS = ["speed", "turn", "win", "today", "proj", "tools", "sub", "sysmon", "quota"];
  /* 缺省优先级按「状态栏显示升级」设计稿：速度/本轮=高、会话/今日/项目=普通、工具/子代理=低。
   * 只影响未持久化用户；已写入 zusage3.barPriority 的存量值经 zuBarPriorityNormalize 原样保留。
   * sysmon（v356，issue #338）缺省低：系统状态默认关闭（state.show.sysmon=0），老用户排序
   * 经 zuBarOrderNormalize 自动补尾，打开后才按用户自己的优先级参与折叠竞争。 */
  var ZU_BAR_PRIORITY_DEFAULT = {
    speed: "high", turn: "high", win: "normal", today: "normal",
    proj: "normal", tools: "low", sub: "low", sysmon: "low", quota: "normal"
  };
  /* 格名双语表：设置页排序卡与「···」折叠菜单共用同一事实源（键序即缺省显示序，v213 契约）。 */
  var ZU_BAR_TITLES = {
    speed: ["生成速度", "Generation speed"], turn: ["本轮", "Current turn"],
    win: ["会话累计", "Session total"], today: ["今日合计", "Today's total"],
    proj: ["项目累计", "Project total"], tools: ["工具调用", "Tool calls"],
    sub: ["子代理", "Sub-agents"], sysmon: ["系统状态", "System status"],
    quota: ["套餐额度", "Plan quota"]
  };
  function zuBarOrderNormalize(raw) {
    var seen = Object.create(null), result = [];
    if (Array.isArray(raw)) raw.forEach(function (key) {
      if (ZU_BAR_KEYS.indexOf(key) >= 0 && !seen[key]) { seen[key] = true; result.push(key); }
    });
    ZU_BAR_KEYS.forEach(function (key) { if (!seen[key]) result.push(key); });
    return result;
  }
  function zuBarPriorityNormalize(raw) {
    var value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    var result = {};
    ZU_BAR_KEYS.forEach(function (key) {
      var v = value[key];
      result[key] = v === "high" || v === "normal" || v === "low" ? v : ZU_BAR_PRIORITY_DEFAULT[key];
    });
    return result;
  }
  /* v779 胶囊分界锚归一：锚键必须在当前 barOrder 里（排序卡共源），非法回缺省；✂ 上限 4 条去重 */
  function zuCsNativeAfterNormalize(raw, order) {
    if (raw === "__start__" || raw === "__end__") return raw;
    return raw && order.indexOf(raw) >= 0 ? raw : "__end__";
  }
  function zuCsDivsNormalize(raw, order) {
    var out = [];
    if (Array.isArray(raw)) raw.forEach(function (k) {
      if (k && order.indexOf(k) >= 0 && out.indexOf(k) < 0 && out.length < 4) out.push(k);
    });
    return out;
  }
  /* v779 原生胶囊隐藏类型归一：任意字符串去重（类型由宿主定义，未知值 CSS 不命中即无害），≤8 */
  function zuCsNativeHideNormalize(raw) {
    var out = [];
    if (Array.isArray(raw)) raw.forEach(function (k) {
      if (k && typeof k === "string" && out.indexOf(k) < 0 && out.length < 8) out.push(k);
    });
    return out;
  }
  function zuBarSortItems(rows, order) {
    var rank = Object.create(null);
    (order || ZU_BAR_KEYS).forEach(function (key, i) { rank[key] = i; });
    return rows.slice().sort(function (a, b) {
      var fixedA = ZU_BAR_KEYS.indexOf(a.key) < 0, fixedB = ZU_BAR_KEYS.indexOf(b.key) < 0;
      if (fixedA !== fixedB) return fixedA ? -1 : 1;
      if (fixedA) return a.index - b.index;
      return (rank[a.key] === undefined ? 999 : rank[a.key]) -
        (rank[b.key] === undefined ? 999 : rank[b.key]);
    });
  }
  /* 折叠顺序（纯函数，供 VM 测试）：低优先先收、同级按显示序靠右先收；system（远端/未归属
   * 徽标）与 speed（设计稿「固定」语义：有有效数据时优先保留，不是伪造 0）rank=-1 排为
   * 最后候选——极端挤压、普通候选收尽仍溢出时照样折叠，并非豁免。 */
  function zuBarFoldOrder(keys, priorities) {
    var ranks = { low: 2, normal: 1, high: 0 }, p = priorities || {};
    return keys.map(function (key, i) {
      var rank = (key === "system" || key === "speed") ? -1 :
        (ranks[p[key]] === undefined ? 1 : ranks[p[key]]);
      return { key: key, i: i, rank: rank };
    }).sort(function (a, b) { return b.rank - a.rank || b.i - a.i; });
  }

  /* ---------- issue 982 多来源额度监控：偏好归一与展示列表解析（纯函数层，无 DOM、不读 state） ----------
   * 来源 id 语义与主进程 quota-client 的 setProviders 同一口径：裸适配器 id（bigmodel / zai / zcode-start …）
   * 或账户复合 id「适配器:providerId」（deepseek:ds-a、custom:relay-a）。一律按**完整字符串**识别，相同完整 id
   * 才合并；绝不按冒号前缀、品牌或模型名合并——同族两个实例是两个来源。合法但当下查不到的 id 保留在表里
   * （展示层标「不可用」，不回退别的账号）。 */
  var ZU_QUOTA_SOURCE_RE = /^[a-z0-9-]+(?::[\s\S]{1,160})?$/;
  var ZU_QUOTA_SOURCE_MAX = 16;   // 固定来源条数上限（渲染端偏好与主进程请求体同一上限）
  function zuQuotaDisplayNormalize(v) { return v === "floating" || v === "none" ? v : "inline"; }   // 「状态栏」档已退役：状态条上的额度格归排序卡开关；none＝「不显示」（issue 1112）：输入框内不出额度
  function zuQuotaLabelStyleNormalize(v) { return v === "name" || v === "hidden" ? v : "auto"; }
  function zuQuotaMaxVisibleNormalize(v) { return v === "1" || v === "2" || v === "3" || v === "all" ? v : "auto"; }
  function zuQuotaSourceIdValid(id) {   // 合法来源 id：非空、≤256、无控制字符、主进程同款格式
    return typeof id === "string" && id.length > 0 && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id) && ZU_QUOTA_SOURCE_RE.test(id);
  }
  /* 有序 id 表归一：非数组返回 null（＝未配置，调用方据此决定是否迁移）；逐项校验、按首个位置去重、封顶 */
  function zuQuotaSourceListNormalize(raw) {
    if (!Array.isArray(raw)) return null;
    var out = [];
    for (var i = 0; i < raw.length && out.length < ZU_QUOTA_SOURCE_MAX; i++) {
      if (zuQuotaSourceIdValid(raw[i]) && out.indexOf(raw[i]) < 0) out.push(raw[i]);
    }
    return out;
  }
  /* 固定表写入规范化（Quota Monitor 1.1 R2 配置一致性）：合法完整 ID、按首个位置去重；超过上限不静默截断——
   * 返回 null，调用方拒绝本次变更并提示到限（保持此前顺序）。读取侧（启动 / 跨窗回读 / 迁移）仍用
   * zuQuotaSourceListNormalize 封顶到前 16 项：存量超限配置按既有兼容约定收敛，主进程对超限数组是整条原子拒绝。 */
  function zuQuotaPinListCommit(raw) {
    if (!Array.isArray(raw)) return null;
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      if (zuQuotaSourceIdValid(raw[i]) && out.indexOf(raw[i]) < 0) out.push(raw[i]);
    }
    return out.length > ZU_QUOTA_SOURCE_MAX ? null : out;
  }
  /* 生效来源模式（不单独存储，由排序卡「套餐额度」开关与固定表派生，v838 用户口径「没勾就不显示」）：
   * 开关开且固定表非空 → "pinned-only"（只显示勾选的，面序＝勾选序，当前套餐不再自动置顶）；
   * 其余一律 "current"（没勾时兜底显示当前套餐）。开关独立于「显示位置」（工具栏 / 浮窗照常按位置显示当前套餐，
   * 两者可并存）；精简样式下状态条隐藏，额度组回退到工具栏。旧版单独存过 zusage3.quotaSourceMode（跟随当前 /
   * 仅固定 / 当前＋固定），该键不再读取。 */
  function zuQuotaActiveMode(barOn, pinned) {
    return barOn && Array.isArray(pinned) && pinned.length ? "pinned-only" : "current";
  }
  /* 展示列表解析（折叠前的有序 id 表）：
   * current＝只当前；pinned-only＝只勾选的（按固定顺序、相同完整 id 去重），当前套餐不自动进面。 */
  function zuQuotaResolveIds(mode, currentId, pinned) {
    var list = zuQuotaSourceListNormalize(pinned) || [];
    var cur = typeof currentId === "string" && currentId.length > 0 && currentId.length <= 256 && !/[\x00-\x1f\x7f]/.test(currentId) ? currentId : "";
    if (mode !== "pinned-only") return cur ? [cur] : [];
    return list.slice(0);
  }
  /* 订阅集合：只有「仅勾选」才向主进程订阅固定来源；跟随当前与关闭一律空集合 */
  function zuQuotaPinnedSubset(mode, pinned) {
    if (mode !== "pinned-only") return [];
    return zuQuotaSourceListNormalize(pinned) || [];
  }
  /* 订阅签名与显示顺序分离：去重排序后取稳定签名——重排固定顺序、切换显示位置、窗口变宽变窄都不重报 */
  function zuQuotaSubSignature(ids) { return JSON.stringify(Array.from(new Set(ids)).sort()); }
  /* 兼容字段：旧主进程只认单值 fixedSourceId，发排序后的首个稳定成员或空串（同样不随显示顺序变） */
  function zuQuotaLegacyFixedId(ids) {
    var sorted = Array.from(new Set(ids)).sort();
    return sorted.length ? sorted[0] : "";
  }
  /* 折叠候选顺序（最完整→最简），键编码「v<直显数>:<样式>」，末项恒为 "more"（仅 +N 紧凑入口）。
   * 先按上限（maxVisible：auto/all 不设上限，1/2/3 封顶），同一可见数内再试 name→short→icon。
   * quotaLabelStyle＝name 只出完整名、hidden 只出图标；auto 三档都出。返回的顺序交给
   * pickQuotaDisplayLevel（与工具栏额度 chip 同一套迟滞选级）。 */
  function zuQuotaFoldOrder(count, maxVisible, labelStyle) {
    var n = Math.max(0, count | 0);
    if (!n) return [];
    var cap = (maxVisible === "1" || maxVisible === "2" || maxVisible === "3") ? parseInt(maxVisible, 10) : n;
    var styles = labelStyle === "name" ? ["name"] : labelStyle === "hidden" ? ["icon"] : ["name", "short", "icon"];
    var out = [];
    for (var visible = Math.min(n, cap); visible >= 1; visible--) {
      for (var s = 0; s < styles.length; s++) out.push("v" + visible + ":" + styles[s]);
    }
    out.push("more");
    return out;
  }
  function zuQuotaFoldParse(key) {   // 候选键还原为 {visible, style}；"more" 返回 null
    var m = /^v(\d+):([a-z]+)$/.exec(String(key || ""));
    return m ? { visible: parseInt(m[1], 10), style: m[2] } : null;
  }
  /* 来源徽章（隐藏名称时的可辨图标）：取来源名的前两个字符作缩写；同族多实例时追加实例后段的首个
   * 字母数字，保证重名实例可辨。只读字符串、不触 DOM；调用方负责转义。 */
  function zuQuotaAliasOf(id, name, dupFamily) {
    var label = String(name || "").replace(/^\s+/, ""), out = "", i, w, n;
    for (i = 0, n = 0; i < label.length && n < 2; i += w) {// 前两个非空白字符按字符计：代理对算一个，同 zuQuotaBadgeBase
      w = zuQuotaIsPair(label, i) ? 2 : 1;
      if (/\S/.test(label[i])) { out += label.slice(i, i + w); n++; }
    }
    if (dupFamily) {
      var tail = String(id || "").slice(String(id || "").indexOf(":") + 1).replace(/[^A-Za-z0-9]/g, "");
      if (tail) out += tail[0].toUpperCase();
    }
    return out || "•";
  }
  /* ---------- Quota Monitor 1.1 R2：展示名与可区分简称（纯函数层，无 DOM、不读 state） ----------
   * 展示名：长名先保留区分后缀（「 · 实例」整段保留——截掉它两个长名实例就分不出），再截断前段；总长 ≤ 48。
   * 只截断展示串：不动来源 id、不带凭据；原始 id 只在来源没有显示名时才作展示名（既有口径）。
   * 字符边界：预算按码元计（48），切点按字符落（zuQuotaIsPair／zuQuotaCut）——增补平面字符（emoji 等）占两个码元，切在中间会留下
   * 孤立代理项（真机渲染成方框／乱码，两张表还因此撞号）；预算不够放下整个字符时少截一个码元，结果只会更短、不会超预算。 */
  var ZU_QUOTA_NAME_MAX = 48;
  function zuQuotaIsPair(s, i) {
    var c = s.charCodeAt(i), d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
    return c >= 0xd800 && c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff;
  }
  function zuQuotaCut(s, end) { return end > 0 && end < s.length && zuQuotaIsPair(s, end - 1) ? end - 1 : end; }
  function zuQuotaDisplayName(raw) {
    var s = String(raw == null ? "" : raw);
    if (s.length <= ZU_QUOTA_NAME_MAX) return s;
    var c = s.lastIndexOf(" · ");
    if (c < 0) return s.slice(0, zuQuotaCut(s, ZU_QUOTA_NAME_MAX - 1)) + "…";
    var tail = s.slice(c + 3), tailMax = ZU_QUOTA_NAME_MAX - 9;
    if (tail.length > tailMax) { var from = tail.length - (tailMax - 1); if (zuQuotaIsPair(tail, from - 1)) from++; tail = "…" + tail.slice(from); }// 实例段过长也留尾（区分字符通常在末尾）
    var headMax = Math.max(6, ZU_QUOTA_NAME_MAX - tail.length - 3);
    return s.slice(0, zuQuotaCut(s, headMax - 1)) + "… · " + tail;
  }
  function zuQuotaShortBase(name) {   // 基础简称：「·」前一段的首个词；无空格的连续中文取前两个字
    var parts = String(name || "").split("·"), s = parts[0].replace(/\s+$/, "");
    if (!s.trim() && parts.length > 1) s = parts.slice(1).join("·").replace(/^\s+/, "");   // 「·」前段全是空白：改取后段（否则简称是空串）
    var sp = s.indexOf(" ");
    if (sp > 0) return s.slice(0, sp);
    if (!/[\u4e00-\u9fff]/.test(s)) return s;
    return s.slice(0, zuQuotaIsPair(s, 1) ? 3 : 2);// 前两个字按字符计：第二个字是增补平面字符时连它的低代理项一起取
  }
  function zuQuotaBadgeBase(name) {   // 基础徽章：简称前两个非空白字符（按字符计，代理对算一个）
    var label = String(name || "").replace(/^\s+/, ""), out = "", i, w, n;
    for (i = 0, n = 0; i < label.length && n < 2; i += w) {
      w = zuQuotaIsPair(label, i) ? 2 : 1;
      if (/\S/.test(label[i])) { out += label.slice(i, i + w); n++; }
    }
    return out || "•";
  }
  /* 整表分配可区分简称与徽章：对整份逻辑列表先分配、再折叠（折叠只决定显示哪几个，不参与命名）。
   * 同一基础简称（不分大小写）出现多次即冲突——同族多实例、不同品牌同前缀同样处理：冲突各方＝基础＋序号，
   * 序号按稳定 id 排序（重排、缩放、折叠都不换号）。徽章层按同样规则独立去重（不同简称截到两个字符后仍可能撞），
   * 末尾再按 id 序终检一次，保证表内简称、徽章各自唯一。 */
  /* 稳定 id 的自然序（同名序号与终检都用它）：数字段按数值比，其余按码元——同一批实例按数字编号时（a:3…a:14）
     序号与实例号一致，清单里读作「Other1 · 3」而不是字典序的「Other6 · 3」；不含数字的 id 与字典序相同。
     数字段不经 Number／parseFloat（超过 2^53 的整数、上百位的序号会算成同值，比较为 0 → 排序退化成输入顺序、编号随正反序翻转）：
     去前导零后先比有效长度（全零段规范化成 "0"），等长按码元（即数值序），仍相等再按原长度（短者在前，0/00、1/01 的既有 tie-break）。 */
  function zuQuotaIdCompare(a, b) {
    a = String(a); b = String(b);
    var i = 0, j = 0, ca, cb, ma, mb, na, nb;
    while (i < a.length && j < b.length) {
      ca = a.charCodeAt(i) >= 48 && a.charCodeAt(i) <= 57;
      cb = b.charCodeAt(j) >= 48 && b.charCodeAt(j) <= 57;
      if (ca && cb) {
        ma = /^\d+/.exec(a.slice(i))[0]; mb = /^\d+/.exec(b.slice(j))[0];
        na = ma.replace(/^0+/, "") || "0"; nb = mb.replace(/^0+/, "") || "0";
        if (na.length !== nb.length) return na.length < nb.length ? -1 : 1;
        if (na !== nb) return na < nb ? -1 : 1;
        if (ma.length !== mb.length) return ma.length < mb.length ? -1 : 1;
        i += ma.length; j += mb.length;
      } else {
        ca = a.charCodeAt(i); cb = b.charCodeAt(j);
        if (ca !== cb) return ca < cb ? -1 : 1;
        i++; j++;
      }
    }
    return (a.length - i) - (b.length - j) || a.length - b.length;
  }
  function zuQuotaAliasTable(ids, names) {
    /* 分组表、已用表、结果表都是无原型对象：键来自来源 id 与远端显示名——显示名首词恰是 constructor／toString 这类
       Object.prototype 成员名时，普通对象会取到继承成员（对函数调 push 抛错，整帧清单渲染中断）；查表里没有的 id 也只会得到 undefined */
    var shortOf = Object.create(null), badgeOf = Object.create(null), sGroups = Object.create(null), bGroups = Object.create(null), i, id, k;
    for (i = 0; i < ids.length; i++) {
      id = ids[i];
      shortOf[id] = zuQuotaShortBase(names[id]);
      badgeOf[id] = zuQuotaBadgeBase(shortOf[id]);
      k = String(shortOf[id]).toLowerCase();
      (sGroups[k] || (sGroups[k] = [])).push(id);
      k = String(badgeOf[id]).toLowerCase();
      (bGroups[k] || (bGroups[k] = [])).push(id);
    }
    function number(groups, out) {
      for (k in groups) if (groups[k].length > 1) {
        groups[k].slice().sort(zuQuotaIdCompare).forEach(function (sid, n) { out[sid] = out[sid] + (n + 1); });
      }
    }
    function dedupe(out) {   // 终检：编号后仍撞（基础名本身以数字结尾撞上别组的编号）——按 id 序补位
      var used = Object.create(null), order = ids.slice().sort(zuQuotaIdCompare), n, low;
      for (i = 0; i < order.length; i++) {
        id = order[i]; low = String(out[id]).toLowerCase();
        if (used[low]) {
          n = 2;
          do { out[id] = String(out[id]).replace(/\d+$/, "") + (n++); low = String(out[id]).toLowerCase(); } while (used[low]);
        }
        used[low] = true;
      }
    }
    number(sGroups, shortOf); number(bGroups, badgeOf);
    dedupe(shortOf); dedupe(badgeOf);
    return { short: shortOf, badge: badgeOf };
  }

  /* ---------- v356 系统状态（issue #338 / statusbar-system-status.md（git 历史））：纯展示层。
   * 数据链=主进程 sysmon-client.cjs 采样 → __zusageSysmon 帧 → sysFrame 共享帧；本段只做
   * 配置归一、阈值判定、格式化与 chip 面/排序注册。阈值边界含等号（CPU/内存 ≥warn、
   * 磁盘可用 ≤warn），与主进程 sysmon-client.normalizeSysmonConfig 语义对齐。 */
  var SYSMON_ICONS = {
    monitor: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M9 21h6m-3-4v4"/>',
    warn: '<path d="M12 3.5 21.5 20h-19z"/><path d="M12 9.8v4.7m0 3h.01"/>',
    /* v369 Tooltip 指标行图标（lucide 同款 path，stroke 1.8 currentColor，容器见 .zu-sys-mico） */
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/>' +
      '<path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2"/>',
    mem: '<path d="M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z"/><path d="M2 15h20"/>' +
      '<path d="M6 18v2m4-2v2m4-2v2m4-2v2"/><path d="M7 11V9m5 2V9m5 2V9"/>',
    db: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>'
  };
  /* 指标行图标 SVG（v369）：统一属性模板，纯装饰。 */
  function sysMicoSvg(icon) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icon + "</svg>";
  }
  var sysFrame = null;   // 最近一帧系统资源数据（__zusageSysmon 写入，格面/tooltip/菜单共享）
  /* 防抖快照（review M2）：sysSeveritySmoothed 的计数按「采样拍」推进而非按「调用」——
   * 帧入口每帧只推一次并落地快照；face/tip 等多次消费只读快照（缺快照回退瞬时判定不推进），
   * 否则每拍 ≥2 次消费会让「连续 2 拍确认」退化成 1 拍即亮。 */
  var sysSevSnapshot = null;
  function normalizeSysmonCfg(raw) {
    var c = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    function bool(v, dflt) { return v === 0 || v === false ? false : v === 1 || v === true ? true : dflt; }
    function clamp(v, lo, hi, dflt) {
      var n = Math.floor(Number(v));
      return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
    }
    var th = c.thresholds && typeof c.thresholds === "object" && !Array.isArray(c.thresholds) ? c.thresholds : {};
    return {
      metrics: {
        cpu: bool(c.metrics && c.metrics.cpu, true),
        mem: bool(c.metrics && c.metrics.mem, true),
        disk: bool(c.metrics && c.metrics.disk, true)
      },
      format: ["auto", "full", "compact", "minimal"].indexOf(c.format) >= 0 ? c.format : "auto",
      intervalMs: clamp(c.intervalMs, 2000, 60000, 5000),
      diskIntervalMs: clamp(c.diskIntervalMs, 30000, 600000, 60000),
      warnColors: bool(c.warnColors, true),
      projectVol: bool(c.projectVol, true),
      systemVol: bool(c.systemVol, true),
      thresholds: {
        cpuWarn: clamp(th.cpuWarn, 1, 100, 80), cpuCrit: clamp(th.cpuCrit, 1, 100, 90),
        memWarn: clamp(th.memWarn, 1, 100, 85), memCrit: clamp(th.memCrit, 1, 100, 90),
        diskFreeWarn: clamp(th.diskFreeWarn, 0, 100, 15), diskFreeCrit: clamp(th.diskFreeCrit, 0, 100, 10)
      }
    };
  }
  function loadSysmonCfg() {
    /* v500：资源中心注册表就绪后经它读取（保留 V2 键）；未就绪（00 顶层首载、切片沙箱）回退 V1 归一化——
     * 函数声明有提升而 05 分片的 var 赋值没有，加载期调用会读到 undefined */
    var nsc = (typeof zuRcRegReady === "function" && zuRcRegReady() && typeof zuRcNormalizeCfg === "function") ? zuRcNormalizeCfg : normalizeSysmonCfg;   // 两个名字成对探测：只装了注册表分片的切片夹具不会 ReferenceError
    try { return nsc(JSON.parse(ls(LS.sysmonCfg, "null"))); } catch (e) { return nsc(null); }
  }
  function persistSysmonCfg() { lsSet(LS.sysmonCfg, JSON.stringify(state.sysmonCfg)); }
  /* 运行期写配置用的归一化（2026-11-29）：注册表就绪后走 V2（保留 enabled / 皮肤 / 范围 / 观测等 V2 键），
   * 未就绪（切片沙箱）退回 V1。状态条「系统状态」设置卡（09 分片）的写路径必须用它：此前直接调 V1 归一化，
   * 返回只含 V1 键的新对象——在卡里改一下阈值就把资源中心总开关写丢、顶栏被拆（两套本应各自独立）。 */
  function normalizeSysmonCfgRuntime(raw) {
    return (typeof zuRcRegReady === "function" && zuRcRegReady() && typeof zuRcNormalizeCfg === "function") ? zuRcNormalizeCfg(raw) : normalizeSysmonCfg(raw);
  }
  /* 主卷挑选：项目卷优先（DISK 值=其可用空间），退系统卷、其余卷、首卷。 */
  function sysVolPick(vols) {
    if (!Array.isArray(vols)) return null;
    var proj = null, sys = null, other = null;
    for (var i = 0; i < vols.length; i++) {
      var v = vols[i];
      if (!v || typeof v !== "object") continue;
      if (v.role === "project" && !proj) proj = v;
      else if (v.role === "system" && !sys) sys = v;
      else if (v.role === "other" && !other) other = v;
    }
    return proj || sys || other || (vols[0] && typeof vols[0] === "object" ? vols[0] : null);
  }
  /* 阈值判定（纯函数，VM 测试锁含等号边界）：error/stale/disabled 不参与综合（不冒充正常也不冒充危险）。 */
  function sysSeverityOf(cfg, frame) {
    var th = cfg.thresholds, out = { cpu: "normal", mem: "normal", disk: "normal" };
    var rank = { normal: 0, warning: 1, critical: 2 };
    if (cfg.metrics.cpu && frame && frame.cpu && frame.cpu.state === "ok" && typeof frame.cpu.pct === "number") {
      out.cpu = frame.cpu.pct >= th.cpuCrit ? "critical" : frame.cpu.pct >= th.cpuWarn ? "warning" : "normal";
    }
    if (cfg.metrics.mem && frame && frame.mem && frame.mem.state === "ok" && typeof frame.mem.pct === "number") {
      out.mem = frame.mem.pct >= th.memCrit ? "critical" : frame.mem.pct >= th.memWarn ? "warning" : "normal";
    }
    if (cfg.metrics.disk && frame && frame.disk && frame.disk.state === "ok" && Array.isArray(frame.disk.vols)) {
      var vol = sysVolPick(frame.disk.vols);
      if (vol && typeof vol.free_pct === "number") {
        out.disk = vol.free_pct <= th.diskFreeCrit ? "critical" : vol.free_pct <= th.diskFreeWarn ? "warning" : "normal";
      }
    }
    out.overall = (rank[out.cpu] >= rank[out.mem] && rank[out.cpu] >= rank[out.disk]) ? out.cpu :
      (rank[out.mem] >= rank[out.disk] ? out.mem : out.disk);
    return out;
  }
  /* 防抖（spec §7.3）：预警需连续 2 拍确认才亮（CPU 短抖不闪黄），危险立即生效不被防抖掩盖，
   * 回落 1 拍即还原。计数器是模块级共享状态（原地更新，多实例同帧同判定）。 */
  var SYS_LEVEL_RANK = { normal: 0, warning: 1, critical: 2 };
  var sysLevelState = {};
  function sysSeveritySmoothed(cfg, frame, scope) {
    var sev = sysSeverityOf(cfg, frame), out = { cpu: "normal", mem: "normal", disk: "normal" };
    ["cpu", "mem", "disk"].forEach(function (k) {
      var stateKey = k === "disk" && scope ? "disk:" + scope : k;
      var s = sysLevelState[stateKey] || (sysLevelState[stateKey] = { level: "normal", hits: 0 });
      var target = sev[k];
      var metric = frame && frame[k];
      var stamp = metric && metric.sampledAt;
      var thresholdSig = JSON.stringify(cfg.thresholds);
      var vol = k === "disk" && metric && sysVolPick(metric.vols);
      var identity = vol && (vol.id || vol.mount) || "";
      if (k === "disk" && s.identity !== identity) { s.level = "normal"; s.hits = 0; s.stamp = null; s.identity = identity; }
      if (!cfg.metrics[k] || !metric || metric.state !== "ok") { s.level = "normal"; s.hits = 0; s.stamp = stamp; out[k] = "normal"; return; }
      if (typeof stamp === "number" && typeof s.stamp === "number" && stamp - s.stamp > Math.max(3 * (k === "disk" ? cfg.diskIntervalMs : cfg.intervalMs), 20000)) { s.level = "normal"; s.hits = 0; }
      if (typeof stamp === "number" && stamp === s.stamp) {
        if (s.thresholdSig !== thresholdSig) {
          s.hits = 0;
          if (target === "critical" || SYS_LEVEL_RANK[target] < SYS_LEVEL_RANK[s.level]) s.level = target;
        }
        s.thresholdSig = thresholdSig;
        out[k] = s.level;
        return;
      }
      s.thresholdSig = thresholdSig;
      s.stamp = stamp;
      if (SYS_LEVEL_RANK[target] > SYS_LEVEL_RANK[s.level]) {
        s.hits++;
        if (target === "critical" || s.hits >= 2) { s.level = target; s.hits = 0; }
      } else if (target !== s.level) { s.level = target; s.hits = 0; }
      else s.hits = 0;
      out[k] = s.level;
    });
    out.overall = (SYS_LEVEL_RANK[out.cpu] >= SYS_LEVEL_RANK[out.mem] && SYS_LEVEL_RANK[out.cpu] >= SYS_LEVEL_RANK[out.disk])
      ? out.cpu : (SYS_LEVEL_RANK[out.mem] >= SYS_LEVEL_RANK[out.disk] ? out.mem : out.disk);
    return out;
  }
  function sysmonProjectFrame(cfg, frame, projectPath) {
    if (!frame || !frame.disk) return frame;
    if (!Array.isArray(frame.disk.projects)) {
      /* legacyProjectPath 前向兼容缝（review 2026-11-28 定论）：主进程当前不写它（ok 帧
       * 恒带 projects），本比较只对「有路径标注但无映射」的假想旧帧成立，保留作 spec
       * 「明确标注同一项目路径可沿用项目卷」的形态位；现实旧帧一律走下方 fail-closed。 */
      if (!cfg.projectVol || !projectPath || frame.disk.legacyProjectPath === projectPath) return frame;
      /* 首帧未起采（state:"loading"）按「定位中」口径显示，不误报项目卷不可用——
       * 不可用回退只覆盖「明确无映射」的旧帧（review 2026-11-28）。 */
      if (frame.disk.state === "loading") {
        var scopedLoading = Object.assign({}, frame, { disk: { state: "loading", vols: [], projectPending: true } });
        scopedLoading.sysSeverity = sysSeveritySmoothed(cfg, scopedLoading, projectPath);
        return scopedLoading;
      }
      var systemVols = (Array.isArray(frame.disk.vols) ? frame.disk.vols : []).filter(function (vol) {
        return vol && (vol.role === "system" || Array.isArray(vol.roles) && vol.roles.indexOf("system") >= 0);
      }).map(function (vol) { return Object.assign({}, vol, { role: "system" }); });
      var fallback = Object.assign({}, frame, { disk: cfg.systemVol && systemVols.length
        ? Object.assign({}, frame.disk, { vols: systemVols })
        : { state: "unavailable", vols: [], projectUnavailable: true } });
      var existing = sysSevSnapshot && frame === sysFrame ? sysSevSnapshot : sysSeverityOf(cfg, frame);
      var fallbackSeverity = sysSeverityOf(cfg, fallback);
      fallback.sysSeverity = { cpu: existing.cpu, mem: existing.mem, disk: fallbackSeverity.disk === "critical" ? "critical" : "normal" };
      fallback.sysSeverity.overall = ["cpu", "mem", "disk"].reduce(function (level, key) { return SYS_LEVEL_RANK[fallback.sysSeverity[key]] > SYS_LEVEL_RANK[level] ? fallback.sysSeverity[key] : level; }, "normal");
      return fallback;
    }
    var mapping = frame.disk.projects.find(function (item) { return item && item.path === projectPath; });
    var disk = Object.assign({}, frame.disk);
    if (cfg.projectVol && projectPath && !mapping) {
      disk = { state: "loading", vols: [], projectPending: true };
    } else {
      var target = cfg.projectVol && mapping && mapping.mount;
      var vols = Array.isArray(disk.vols) ? disk.vols : [];
      if (target && !vols.some(function (vol) { return vol && vol.mount === target; })) target = null;
      disk.vols = vols.map(function (vol) {
        var roles = Array.isArray(vol.roles) ? vol.roles : [vol.role];
        var role = target && vol.mount === target ? "project" : cfg.systemVol && roles.indexOf("system") >= 0 ? "system" : "other";
        return Object.assign({}, vol, { role: role });
      }).sort(function (left, right) {
        function rank(vol) { return vol.role === "project" ? 0 : vol.role === "system" ? 1 : 2; }
        return rank(left) - rank(right);
      }).slice(0, 8);
      if (cfg.projectVol && projectPath && !target && (!cfg.systemVol || !disk.vols.some(function (vol) { return vol.role === "system"; }))) {
        disk = { state: "unavailable", vols: [], projectUnavailable: true, sampledAt: frame.disk.sampledAt };
      }
    }
    var scoped = Object.assign({}, frame, { disk: disk });
    scoped.sysSeverity = sysSeveritySmoothed(cfg, scoped, projectPath || "system");
    return scoped;
  }
  /* 数据过期：want 摘除（采样暂停）后旧帧保留展示但标灰；阈值取两侧间隔的较保守者。 */
  function sysIsStale(frame, cfg, now) {
    if (!frame || typeof frame.ts !== "number") return true;
    var maxAge = Math.max(3 * Math.max(cfg.intervalMs, cfg.diskIntervalMs), 20000);
    return (now || Date.now()) - frame.ts > maxAge;
  }
  function sysMetricStale(frame, cfg, key, now) {
    var metric = frame && frame[key];
    if (!metric || typeof metric.sampledAt !== "number") return sysIsStale(frame, cfg, now);
    return (now === undefined ? Date.now() : now) - metric.sampledAt > Math.max(3 * (key === "disk" ? cfg.diskIntervalMs : cfg.intervalMs), 20000);
  }
  function sysVisibleSeverity(cfg, frame, severity, now) {
    var out = { cpu: severity.cpu, mem: severity.mem, disk: severity.disk };
    ["cpu", "mem", "disk"].forEach(function (key) {
      if (frame && frame[key] && typeof frame[key].sampledAt === "number" && sysMetricStale(frame, cfg, key, now)) out[key] = "normal";
    });
    out.overall = ["cpu", "mem", "disk"].reduce(function (level, key) { return SYS_LEVEL_RANK[out[key]] > SYS_LEVEL_RANK[level] ? out[key] : level; }, "normal");
    return out;
  }
  /* dec=true：十进制（1000 进制，KB/MB/GB/TB 带空格）——磁盘容量专用，对齐 macOS 设置与苹果标称
   * （1024 进制天生差 7.4%，2026-12-04 用户反馈 mac26 对照储存空间对不上）；内存仍走二进制。 */
  function sysFmtBytes(b, dec) {
    if (typeof b !== "number" || !isFinite(b) || b < 0) return "";
    var base = dec ? 1000 : 1024;
    var tb = base * base * base * base, gb = base * base * base, mb = base * base;
    function t1(n) { return n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10); }
    function u(p) { return dec ? " " + p + "B" : p; }
    if (b >= tb) return t1(b / tb) + u("T");
    if (b >= gb) return t1(b / gb) + u("G");
    if (b >= mb) return t1(b / mb) + u("M");
    return Math.max(0, Math.round(b / base)) + u("K");
  }
  /* chip 面（纯函数，html() 与原地刷新共用同一产出）：format 解析由调用方完成
   * （auto→窄宽档位映射在 07/11 接线层），本函数只认 full/compact/minimal。 */
  function sysmonFaceHtml(cfg, frame, format, now, forPreview) {
    format = ["full", "compact", "minimal"].indexOf(format) >= 0 ? format : "full";
    var m = cfg.metrics;
    var nOn = (m.cpu ? 1 : 0) + (m.mem ? 1 : 0) + (m.disk ? 1 : 0);
    if (!nOn) return "";
    var sev = sysVisibleSeverity(cfg, frame, frame && frame.sysSeverity || ((sysSevSnapshot && frame === sysFrame) ? sysSevSnapshot : sysSeverityOf(cfg, frame)), now);
    function sevCls(key) {
      if (!cfg.warnColors || sev[key] === "normal") return "";
      return " zu-sys-" + (sev[key] === "critical" ? "crit" : "warn");
    }
    var iconPath = (cfg.warnColors && (sev.overall === "critical" || sev.overall === "warning")) ? SYSMON_ICONS.warn : SYSMON_ICONS.monitor;
    var html = '<svg class="ico zu-sys-ico' + (cfg.warnColors && sev.overall !== "normal" ? " zu-sys-" + (sev.overall === "critical" ? "crit" : "warn") : "") +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + iconPath + "</svg>";
    var segs = [];
    function seg(label, value, key) {
      var hideLabel = format === "minimal" && nOn > 1;
      /* 值/标签挂 .v/.dim 基础类继承 .it 既有样式；zu-sys-* 只承载结构布局与预警色 */
      return '<span class="zu-sys-seg' + (sysMetricStale(frame, cfg, key, now) ? " zu-sys-stale" : "") + '"><span class="dim zu-sys-k"' + (hideLabel ? ' hidden' : '') + ">" + label +
        '</span><span class="v zu-sys-v' + sevCls(key) + '">' + value + "</span></span>";
    }
    if (m.cpu) {
      var cpu = frame && frame.cpu;
      segs.push(seg("CPU", cpu && cpu.state === "ok" && typeof cpu.pct === "number" ? Math.round(cpu.pct) + "%" : "—", "cpu"));
    }
    if (m.mem) {
      var mem = frame && frame.mem, memV = "—";
      if (mem && mem.state === "ok" && typeof mem.used === "number" && typeof mem.total === "number" && mem.total > 0) {
        memV = format === "full" ? sysFmtBytes(mem.used) + "/" + sysFmtBytes(mem.total) : Math.round(mem.pct) + "%";
      }
      segs.push(seg("MEM", memV, "mem"));
    }
    if (m.disk) {
      var vol = frame && frame.disk && frame.disk.state === "ok" ? sysVolPick(frame.disk.vols) : null;
      segs.push(seg("DISK", vol && typeof vol.avail === "number" && vol.avail >= 0 ? sysFmtBytes(vol.avail, true) : "—", "disk"));
    }
    return html + segs.join('<span class="zu-sys-sep" aria-hidden="true">|</span>');
  }
  /* 设置卡真实预览（v362，06 buildPanel 与 07 sysmonApplyFace 共用同一产出）：
   * 面跟随显示格式（auto 以 full 演示），全关显空状态，无帧显「采集中」尾注——
   * 不用演示数字冒充（spec §设置页）。 */
  function sysmonPreviewHtml(cfg, frame, now) {
    var nOn = (cfg.metrics.cpu ? 1 : 0) + (cfg.metrics.mem ? 1 : 0) + (cfg.metrics.disk ? 1 : 0);
    if (!nOn) return '<span class="zu-sys-dim">' + L("全部指标已关闭", "All metrics off") + "</span>";
    var face = sysmonFaceHtml(cfg, frame, cfg.format === "auto" ? "full" : cfg.format, now, true);
    if (!frame) face += '<span class="zu-sys-dim">' + L(" · 采集中…", " · sampling…") + "</span>";
    return face;
  }
  /* 订阅意愿（渲染端 → 主进程 pluginRequest sysmon-sub）：格可见/格 tooltip/设置页/精简 chip
   * 任一成立即 want；签名（want|cfg|projectPath）不变不重发。api.sysmonInterested 由 12 分片
   * 逐实例上报（含本机 projectPath，供主进程定位项目卷）。 */
  var sysmonSubSent = "";
  var sysmonExpiryTimer = null;
  function sysmonScheduleExpiry() {
    if (sysmonExpiryTimer) clearTimeout(sysmonExpiryTimer);
    sysmonExpiryTimer = null;
    if (!sysFrame || sysmonSubSent.charAt(0) !== "1" || typeof setTimeout !== "function") return;
    var now = Date.now(), next = Infinity;
    ["cpu", "mem", "disk"].forEach(function (key) {
      var metric = sysFrame[key];
      if (!state.sysmonCfg.metrics[key] || !metric || typeof metric.sampledAt !== "number") return;
      var deadline = metric.sampledAt + Math.max(3 * (key === "disk" ? state.sysmonCfg.diskIntervalMs : state.sysmonCfg.intervalMs), 20000) + 1;
      if (deadline > now) next = Math.min(next, deadline);
      else if (sysLevelState[key]) { sysLevelState[key].level = "normal"; sysLevelState[key].hits = 0; }
    });
    if (!isFinite(next)) return;
    sysmonExpiryTimer = setTimeout(function () {
      sysmonExpiryTimer = null;
      if (stale()) return;
      for (var i = 0; i < instances.length; i++) {
        try { if (instances[i].sysmonTick) instances[i].sysmonTick(); } catch (e) { }
      }
      sysmonScheduleExpiry();
    }, Math.max(1, next - now));
  }
  function sysSevCls(key, sev, cfg) {
    if (!cfg.warnColors || !sev || sev[key] === "normal") return "";
    return " zu-sys-" + (sev[key] === "critical" ? "crit" : "warn");
  }
  /* 完整资源 Tooltip（模块级：条面格通用链与精简 chip 的 body 级浮层共用同一产出；
   * 本地 esc 与 07 分片 ttEsc 同式——07 在实例闭包内，模块级不可达，buildLiveTip 内联
   * escHtml 同款先例）。v362 紧凑重构：三区改「标签列 | 主数值 | 右侧辅助」Grid，磁盘区
   * 去重复挂载点行（主卷角色并入区头右侧），APFS 共享容器卷不重复容量（同容器首行带
   * 徽记、后续行显「共享容器空间」），阈值明细从图例行（冗长全文）收进 ⓘ 展开，
   * 刷新说明换时钟图标（纯说明非按钮）。样式随内容内联 <style>（统计卡 statCompactStyle
   * 同款模式），选择器全部 zu-sys-* 前缀不污染共享 .tip/.rt-* 规则。 */
  var SYS_TIP_CSS = "<style>" +
    ".zu-sys-tip{width:440px;max-width:calc(100vw - 24px);box-sizing:border-box;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--ui-font-size, 14px) - 1px);line-height:1.5}" +
    ".zu-sys-head{display:flex;align-items:center;gap:7px}" +
    ".zu-sys-head>svg{width:16px;height:16px;flex:0 0 auto}" +
    ".zu-sys-head b{font-size:calc(var(--ui-font-size, 14px) + 2px)}" +
    ".zu-sys-local{font-style:normal;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:4px;font-size:calc(var(--ui-font-size, 14px) - 4px);line-height:15px;padding:0 5px}" +
    ".zu-sys-refresh{margin-left:auto;display:inline-flex;align-items:center;gap:4px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size, 14px) - 3px);white-space:nowrap;font-variant-numeric:tabular-nums}" +
    ".zu-sys-refresh svg{width:11px;height:11px}" +
    ".zu-sys-sec{padding:8px 0 7px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)))}" +
    /* v369 指标行图标区：[图标容器][标签] 跨主数值/sub 两行居中，主数值列左缘竖分隔线 */
    ".zu-sys-grid{display:grid;grid-template-columns:auto minmax(0,1fr) auto;column-gap:12px;align-items:baseline}" +
    ".zu-sys-lead{grid-row:1/3;align-self:center;display:flex;align-items:center;gap:8px}" +
    ".zu-sys-mico{width:28px;height:28px;border-radius:7px;background:color-mix(in srgb, var(--zu-ui-c-text,var(--color-foreground,#fff)) 6%, transparent);display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
    ".zu-sys-mico svg{width:15px;height:15px}" +
    /* .zu-sys-k 是格面 seg() 共享类（基础 -2px 不动条面），Tooltip 内 13px 走作用域覆写 */
    ".zu-sys-k{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size, 14px) - 2px);white-space:nowrap}" +
    ".zu-sys-tip .zu-sys-k{font-size:calc(var(--ui-font-size, 14px) - 1px)}" +
    ".zu-sys-val{min-width:0;border-left:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));padding-left:12px}" +
    ".zu-sys-big{font-size:calc(var(--ui-font-size, 14px) + 4px);font-weight:600;font-variant-numeric:tabular-nums}" +
    ".zu-sys-dim{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-style:normal}" +
    ".zu-sys-side{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size, 14px) - 1px);font-variant-numeric:tabular-nums;justify-self:end}" +
    ".zu-sys-sub{grid-column:2/-1;border-left:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));padding-left:12px;padding-top:3px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size, 14px) - 2px);font-variant-numeric:tabular-nums}" +
    ".zu-sys-sub b{color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-weight:600}" +
    ".zu-sys-dhead{display:flex;align-items:center;justify-content:space-between;gap:10px}" +
    ".zu-sys-dhead>.zu-sys-dim{flex:1 1 auto}" +   // 非 ok 态说明文字左对齐（space-between 会把「采集中…」推到最右）
    ".zu-sys-dcur{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size, 14px) - 2px)}" +
    ".zu-sys-vols{margin-top:5px;max-height:176px;overflow-y:auto;font-variant-numeric:tabular-nums;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;padding:3px}" +
    ".zu-sys-vr{display:grid;grid-template-columns:minmax(0,1fr) 52px 52px 56px;gap:6px;padding:3px 6px;border-radius:5px;font-size:calc(var(--ui-font-size, 14px) - 2px);align-items:baseline}" +
    ".zu-sys-vr>span:not(:first-child){text-align:right}" +
    ".zu-sys-vh{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));border-radius:0;padding-bottom:4px;margin-bottom:4px}" +
    ".zu-sys-vrowon{background:color-mix(in srgb, var(--zu-ui-c-accent,var(--color-brand,#57c8ff)) 8%, transparent)}" +
    ".zu-sys-vname{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".zu-sys-vmount{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size, 14px) - 3px)}" +
    ".zu-sys-vbadge{display:inline-block;font-style:normal;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:4px;font-size:calc(var(--ui-font-size, 14px) - 4px);line-height:14px;padding:0 4px;margin-left:4px;vertical-align:1px;white-space:nowrap}" +
    ".zu-sys-vshare{grid-column:2/-1;text-align:right;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
    ".zu-sys-legend{display:flex;flex-wrap:wrap;align-items:center;gap:3px 12px;padding-top:8px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));font-size:calc(var(--ui-font-size, 14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
    ".zu-sys-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;background:#3fb950}" +
    ".zu-sys-dot-w{background:#d29922}.zu-sys-dot-c{background:#f85149}" +
    ".zu-sys-legend.nocolor .zu-sys-dot{background:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}" +
    ".zu-sys-lg-on{color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
    ".zu-sys-lg-off{font-size:calc(var(--ui-font-size, 14px) - 3px)}" +
    ".zu-sys-thbtn{margin-left:auto;display:inline-flex;align-items:center;gap:3px;background:none;border:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-family:inherit;font-size:calc(var(--ui-font-size, 14px) - 2px);cursor:pointer;padding:1px 4px;border-radius:4px}" +
    ".zu-sys-thbtn:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)))}" +
    ".zu-sys-thbtn:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:1px}" +
    ".zu-sys-thbtn svg{width:11px;height:11px}" +
    ".zu-sys-thexp{margin-top:7px;padding:7px 10px 8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:7px;font-variant-numeric:tabular-nums}" +
    /* v369 阈值表按行分容器：表头行带底线；右对齐只作用数值列（旧扁平 grid 的
     * :not(:first-child) 会把数据行的指标名也右对齐） */
    ".zu-sys-tht{font-size:calc(var(--ui-font-size, 14px) - 2px)}" +
    ".zu-sys-tht-h,.zu-sys-tht-r{display:grid;grid-template-columns:minmax(0,1fr) 56px 56px;column-gap:12px;align-items:baseline}" +
    ".zu-sys-tht-h{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));padding-bottom:4px}" +
    ".zu-sys-tht-h>span:not(:first-child){text-align:right}" +
    ".zu-sys-tht-r{padding:3px 0}" +
    ".zu-sys-tht-r>span:not(:first-child){text-align:right}" +
    ".zu-sys-thbad{color:#f85149;font-weight:600}" +
    ".zu-sys-thnote{margin-top:5px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size, 14px) - 3px)}" +
    ".zu-sys-tip .zu-sys-big.zu-sys-warn{color:#d29922}" +
    ".zu-sys-tip .zu-sys-big.zu-sys-crit{color:#f85149}" +
    ".zu-sys-note{margin-top:7px;font-size:calc(var(--ui-font-size, 14px) - 2px);color:#d29922}" +
    /* 悬停解释气泡（v364）：纯 CSS :hover，零事件链（不碰全量 tip click/mousedown 委托）；
     * 宿主 .tip 容器 overflow:auto，气泡向下弹留在内容区内、不触发滚动区域；帧重建后 :hover 实时重算，气泡不丢。 */
    ".zu-sys-hint{position:relative;cursor:help;border-bottom:1px dotted var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.3)))}" +
    ".zu-sys-hint:hover{border-bottom-color:transparent}" +
    ".zu-sys-hintpop{display:none;position:absolute;left:0;top:calc(100% + 7px);z-index:2;width:300px;white-space:normal;padding:7px 9px;border:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.12)));border-radius:7px;background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));box-shadow:0 6px 18px rgba(0,0,0,.45);font-size:calc(var(--ui-font-size, 14px) - 3px);line-height:1.5;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#b8b8b8));cursor:default;font-weight:400}" +
    ".zu-sys-hint:hover .zu-sys-hintpop{display:block}" +
    "</style>";
  /* 阈值关系校验（v362，06 设置卡初始提示与 09 change 校验共用同一判定）：
   * CPU/内存 warn<crit、磁盘 warn>crit；返回问题文案数组（空=合法）。 */
  function sysThresholdIssues(cfg) {
    var th = cfg.thresholds, out = [];
    if (th.cpuWarn >= th.cpuCrit) out.push(L("CPU：预警阈值需小于危险阈值", "CPU: warn threshold must be below crit"));
    if (th.memWarn >= th.memCrit) out.push(L("内存：预警阈值需小于危险阈值", "Memory: warn threshold must be below crit"));
    if (th.diskFreeWarn <= th.diskFreeCrit) out.push(L("磁盘可用率：预警阈值需大于危险阈值", "Disk free: warn threshold must be above crit"));
    return out;
  }
  /* 阈值明细表（ⓘ 展开区内容；阈值动态读取 cfg，不写死示例值）。关系非法的阈值
   * 标红提示（CPU/内存 warn<crit、磁盘 warn>crit），不改写配置——展示层反馈。
   * v369 按行分容器：表头行带底线（.zu-sys-tht-h），数据行指标名左对齐、数值列右对齐。 */
  function sysThresholdTableHtml(cfg) {
    var th = cfg.thresholds;
    function row(name, wk, ck, needLt) {
      var bad = needLt ? th[wk] >= th[ck] : th[wk] <= th[ck];
      var op = needLt ? "≥" : "≤";
      return '<div class="zu-sys-tht-r" role="row"><span role="rowheader">' + name + "</span>" +
        '<span role="cell"' + (bad ? ' class="zu-sys-thbad"' : "") + ">" + op + th[wk] + "%</span>" +
        '<span role="cell"' + (bad ? ' class="zu-sys-thbad"' : "") + ">" + op + th[ck] + "%</span></div>";
    }
    return '<div class="zu-sys-tht" role="table">' +
      '<div class="zu-sys-tht-h" role="row">' +
      '<span role="columnheader">' + L("指标", "Metric") + '</span>' +
      '<span role="columnheader">' + L("预警", "Warn") + '</span>' +
      '<span role="columnheader">' + L("危险", "Crit") + "</span></div>" +
      row("CPU", "cpuWarn", "cpuCrit", true) +
      row(L("内存", "Memory"), "memWarn", "memCrit", true) +
      row(L("磁盘可用", "Disk free"), "diskFreeWarn", "diskFreeCrit", false) +
      '</div><div class="zu-sys-thnote">' +
      L("CPU/内存按使用率（达到即触发），磁盘按可用空间占比。", "CPU/memory by usage (at or above), disk by free-space ratio.") +
      (cfg.warnColors ? "" : L("颜色提示已关闭：达到阈值不再变色。", "Color hints are off: no color change at thresholds.")) +
      "</div>";
  }
  function sysmonTipHtml(cfg, frame, now) {
    function sEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
    function sAttr(s) { return sEsc(s).replace(/"/g, "&quot;"); }
    var sev = sysVisibleSeverity(cfg, frame, frame && frame.sysSeverity || ((sysSevSnapshot && frame === sysFrame) ? sysSevSnapshot : sysSeverityOf(cfg, frame)), now);
    var stale = ["cpu", "mem", "disk"].some(function (key) { return cfg.metrics[key] && sysMetricStale(frame, cfg, key, now); });
    var refreshTitle = L("CPU/内存每 ", "CPU/mem every ") + Math.round(cfg.intervalMs / 1000) + "s · " +
      L("磁盘每 ", "disk every ") + Math.round(cfg.diskIntervalMs / 1000) + "s";
    var s = SYS_TIP_CSS + '<div class="zu-sys-tip">' +
      '<div class="zu-sys-head">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + SYSMON_ICONS.monitor + "</svg>" +
      "<b>" + L("系统状态", "System status") + "</b>" +
      '<i class="zu-sys-local">' + L("本机", "Local") + "</i>" +
      '<span class="zu-sys-refresh" title="' + sAttr(refreshTitle) + '">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>' +
      Math.round(cfg.intervalMs / 1000) + "s · " + Math.round(cfg.diskIntervalMs / 1000) + "s</span></div>";
    function secNote(st) {
      if (!st) return L("采集中…", "sampling…");
      if (st.projectPending) return L("项目卷定位中…", "Locating project volume…");
      if (st.projectUnavailable) return L("项目卷不可用", "Project volume unavailable");
      if (st.state === "loading") return L("采集中…", "sampling…");
      if (st.state === "error") return L("采集失败", "sampling failed") + (st.err ? "（" + sEsc(String(st.err).slice(0, 80)) + "）" : "");
      if (st.state === "unavailable") return L("本平台不支持", "unavailable on this platform");
      return "";
    }
    /* Load 恒两位小数（1.90 / 2.09 / 2.34），位数统一避免列宽跳动；无效值显 —。 */
    function f2(n) { return typeof n === "number" && isFinite(n) ? n.toFixed(2) : "—"; }
    if (cfg.metrics.cpu) {
      var cpu = frame && frame.cpu, cpuVal, cpuSide = "", cpuSub = "";
      if (cpu && cpu.state === "ok" && typeof cpu.pct === "number") {
        cpuVal = '<b class="zu-sys-big' + sysSevCls("cpu", sev, cfg) + '">' + Math.round(cpu.pct) + "%</b>";
        cpuSide = (cpu.cores || "—") + L(" 核", " cores");
        if (Array.isArray(cpu.load)) cpuSub = '<span class="zu-sys-hint">Load 1m/5m/15m <b>' + cpu.load.map(f2).join(" / ") + "</b>" +
          '<span class="zu-sys-hintpop">' + L("过去 1/5/15 分钟的平均负载：正在运行加等待 CPU（含不可中断 I/O）的任务数。低于 CPU 核心数为舒适，持续高于核心数说明算力吃紧。", "Running plus waiting-for-CPU tasks (incl. uninterruptible I/O), averaged over 1/5/15 min. Below the core count is comfortable; consistently above it means CPU-starved.") + "</span></span>";
      } else cpuVal = '<span class="zu-sys-dim">' + secNote(cpu) + "</span>";
      s += '<div class="zu-sys-sec zu-sys-grid">' +
        '<span class="zu-sys-lead"><span class="zu-sys-mico">' + sysMicoSvg(SYSMON_ICONS.cpu) + '</span><span class="zu-sys-k">CPU</span></span>' +
        '<span class="zu-sys-val">' + cpuVal + "</span>" +
        (cpuSide ? '<span class="zu-sys-side">' + cpuSide + "</span>" : "") +
        (cpuSub ? '<span class="zu-sys-sub">' + cpuSub + "</span>" : "") + "</div>";
    }
    if (cfg.metrics.mem) {
      var mem = frame && frame.mem, memVal, memSide = "", memSub = "";
      if (mem && mem.state === "ok" && typeof mem.used === "number" && typeof mem.total === "number" && mem.total > 0) {
        memVal = '<b class="zu-sys-big' + sysSevCls("mem", sev, cfg) + '">' + sysFmtBytes(mem.used) + '</b> <span class="zu-sys-dim">/ ' + sysFmtBytes(mem.total) + "</span>";
        memSide = Math.round(mem.pct) + "%";
        var sub = [];
        if (typeof mem.wired === "number" && mem.wired > 0) sub.push('<span class="zu-sys-hint">Wired ' + sysFmtBytes(mem.wired) +
          '<span class="zu-sys-hintpop">' + L("固定驻留在物理内存、不可换出到磁盘的部分（内核与关键数据结构）。", "Memory pinned in physical RAM that can never be swapped out (kernel and critical data).") + "</span></span>");
        if (typeof mem.swap_used === "number" && mem.swap_used >= 0) {
          sub.push('<span class="zu-sys-hint">Swap ' + sysFmtBytes(mem.swap_used) + (typeof mem.swap_total === "number" && mem.swap_total > 0 ? " / " + sysFmtBytes(mem.swap_total) : "") +
            '<span class="zu-sys-hintpop">' + L("物理内存不足时换出到磁盘的部分；0 表示尚未使用。", "Memory spilled to disk when RAM runs short; 0 means none is in use.") + "</span></span>");
        }
        if (sub.length) memSub = sub.join('<span class="zu-sys-dim"> · </span>');
      } else memVal = '<span class="zu-sys-dim">' + secNote(mem) + "</span>";
      s += '<div class="zu-sys-sec zu-sys-grid">' +
        '<span class="zu-sys-lead"><span class="zu-sys-mico">' + sysMicoSvg(SYSMON_ICONS.mem) + '</span><span class="zu-sys-k">' + L("内存", "Memory") + "</span></span>" +
        '<span class="zu-sys-val">' + memVal + "</span>" +
        (memSide ? '<span class="zu-sys-side">' + memSide + "</span>" : "") +
        (memSub ? '<span class="zu-sys-sub">' + memSub + "</span>" : "") + "</div>";
    }
    if (cfg.metrics.disk) {
      var disk = frame && frame.disk;
      s += '<div class="zu-sys-sec"><div class="zu-sys-dhead"><span class="zu-sys-lead"><span class="zu-sys-mico">' +
        sysMicoSvg(SYSMON_ICONS.db) + '</span><span class="zu-sys-k">' + L("磁盘", "Disk") + "</span></span>";
      if (disk && disk.state === "ok" && Array.isArray(disk.vols) && disk.vols.length) {
        var cur = sysVolPick(disk.vols);
        var curRole = cur ? (cur.role === "project" ? L("项目卷", "Project") : cur.role === "system" ? L("系统卷", "System") : L("卷", "Volume")) : "—";
        s += '<span class="zu-sys-dcur">' + L("当前：", "current: ") + sEsc(curRole) + "</span></div>";
        s += '<div class="zu-sys-vols" role="table"><div class="zu-sys-vr zu-sys-vh" role="row">' +
          '<span role="columnheader">' + L("卷", "Volume") + "</span>" +
          '<span role="columnheader">' + L("总量", "Total") + "</span>" +
          '<span role="columnheader">' + L("已用", "Used") + "</span>" +
          '<span role="columnheader">' + L("可用", "Free") + "</span></div>";
        var seenC = {};
        disk.vols.forEach(function (v) {
          if (!v || typeof v !== "object") return;
          var isCur = cur && v === cur;
          var role = v.role === "project" ? L("项目卷", "Project") : v.role === "system" ? L("系统卷", "System") : L("卷", "Volume");
          var nameTxt = v.name ? (v.role === "other" ? v.name : role + " " + v.name) : role;   // v369：other 角色裸卷名（「卷 Data」是噪音，设计稿只显 Data）
          var isFollower = v.container && seenC[v.container];   // 同容器第二行起不重复容量（容器统计同源，两行相同数值会误导「磁盘翻倍」）
          var badge = (v.container && !isFollower) ? '<i class="zu-sys-vbadge">' + L("APFS 共享", "APFS shared") + "</i>" : "";   // 徽记只挂首行（review C2：次行已有「共享容器空间」说明，双徽记冗余）
          if (v.container && !seenC[v.container]) seenC[v.container] = 1;
          s += '<div class="zu-sys-vr' + (isCur ? " zu-sys-vrowon" : "") + '" role="row"' +
            ' title="' + sAttr(nameTxt + (v.mount ? " · " + v.mount : "") + (v.container ? " · APFS " + L("与同容器卷共享空间", "shares container space") : "")) + '">' +
            '<span role="cell"><span class="zu-sys-vname">' + sEsc(nameTxt) + badge + '</span><span class="zu-sys-vmount">' + sEsc(v.mount || "") + "</span></span>";
          if (isFollower) {
            s += '<span class="zu-sys-vshare" role="cell">' + L("共享容器空间", "shares container") + "</span></div>";
          } else {
            s += "<span>" + (typeof v.total === "number" ? sysFmtBytes(v.total, true) : "—") + "</span>" +
              "<span>" + (typeof v.used === "number" ? sysFmtBytes(v.used, true) : "—") + "</span>" +
              "<span>" + (typeof v.avail === "number" ? sysFmtBytes(v.avail, true) : "—") + "</span></div>";
          }
        });
        s += "</div>";
      } else {
        s += '<span class="zu-sys-dim">' + secNote(disk) + "</span></div>";
      }
      s += "</div>";
    }
    /* 图例（v362 精简）：三色点一行 + ⓘ 阈值说明（明细收进展开区，动态读 cfg）。
     * warnColors 关：点转中性灰并注明，避免误以为仍会变色；当前综合档文字提亮。 */
    s += '<div class="zu-sys-legend' + (cfg.warnColors ? "" : " nocolor") + '">' +
      "<span><i class=\"zu-sys-dot\"></i>" + L("正常", "OK") + "</span>" +
      '<span' + (sev.overall === "warning" ? ' class="zu-sys-lg-on"' : "") + '><i class="zu-sys-dot zu-sys-dot-w"></i>' + L("预警", "Warn") + "</span>" +
      '<span' + (sev.overall === "critical" ? ' class="zu-sys-lg-on"' : "") + '><i class="zu-sys-dot zu-sys-dot-c"></i>' + L("危险", "Crit") + "</span>" +
      (cfg.warnColors ? "" : '<span class="zu-sys-lg-off">' + L("颜色提示已关闭", "Color hints off") + "</span>") +
      '<button type="button" class="zu-sys-thbtn" data-zu-sys-th aria-expanded="false" title="' +
      sAttr(L("查看预警/危险阈值", "View warn/crit thresholds")) + '">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2.9-1.2 1.8"/><path d="M12 16.8h.01"/></svg>' +
      L("阈值", "Thresholds") + '</button></div>' +
      '<div class="zu-sys-thexp" data-zu-sys-thexp hidden>' + sysThresholdTableHtml(cfg) + "</div>";
    if (stale && frame) {
      var ageNow = now === undefined ? Date.now() : now;
      var staleItems = ["cpu", "mem", "disk"].filter(function (key) { return cfg.metrics[key] && sysMetricStale(frame, cfg, key, ageNow); }).map(function (key) {
        var stamp = frame[key] && frame[key].sampledAt;
        return key.toUpperCase() + (typeof stamp === "number" ? " " + Math.max(0, Math.floor((ageNow - stamp) / 1000)) + "s" : "");
      });
      s += '<div class="zu-sys-note">' + L("数据已过期：", "Stale data: ") + staleItems.join(" · ") + "</div>";
    }
    return s + "</div>";
  }
  function sysmonWantRecalc(force) {
    if (typeof supportsFeature === "function" && !supportsFeature("systemStatus")) {
      if (window.__zusageSysmonWant === true && typeof pluginRequest === "function" && !stale()) {
        pluginRequest("sysmon-sub", { want: false, cfg: state.sysmonCfg, projectPath: "" });
      }
      window.__zusageSysmonWant = false;
      sysmonSubSent = "unsupported";
      return;
    }
    var want = false, projectPath = "", projectPaths = [], details = false;
    for (var i = 0; i < instances.length; i++) {
      try {
        var r = instances[i] && instances[i].sysmonInterested && instances[i].sysmonInterested();
        if (r && r.want) {
          want = true;
          if (r.details) details = true;
          if (!projectPath && r.projectPath) projectPath = r.projectPath;
          if (r.projectPath && projectPaths.indexOf(r.projectPath) < 0) projectPaths.push(r.projectPath);
        }
      } catch (e) { }
    }
    if (typeof zuRcWantsSamples === "function" && zuRcWantsSamples()) {   // v500：顶栏 / Tooltip 的采样意愿
      want = true;
      if (typeof zuRcWantsDetails === "function" && zuRcWantsDetails()) details = true;
    }
    var cfg = details ? Object.assign({}, state.sysmonCfg, { metrics: { cpu: true, mem: true, disk: true } }) : state.sysmonCfg;
    var sig;
    projectPaths.sort();
    Object.keys(sysLevelState).forEach(function (key) {
      if (key.indexOf("disk:") === 0 && key !== "disk:system" && projectPaths.indexOf(key.slice(5)) < 0) delete sysLevelState[key];
    });
    try { sig = (want ? 1 : 0) + "|" + JSON.stringify(cfg) + "|" + JSON.stringify(projectPaths); } catch (e) { return; }
    if (!force && sig === sysmonSubSent) return;
    sysmonSubSent = sig;
    if (sysFrame) sysSevSnapshot = sysSeveritySmoothed(state.sysmonCfg, sysFrame);
    sysmonScheduleExpiry();
    if (typeof pluginRequest === "function" && !stale()) {
      window.__zusageSysmonWant = want;
      if (typeof zuRcRcBlock === "function" && state.sysmonCfg && state.sysmonCfg.schemaVersion === 2) {
        /* v500：V2 采集需求块挂在 cfg.rc（主进程按 metrics ∩ scopes 决定采集；details 控制是否带明细） */
        try { pluginRequest("sysmon-sub", { want: want, cfg: Object.assign({}, cfg, { rc: zuRcRcBlock(state.sysmonCfg, details) }), projectPath: projectPath, projectPaths: projectPaths.slice(0, 32) }); return; } catch (e) { }
      }
      pluginRequest("sysmon-sub", { want: want, cfg: cfg, projectPath: projectPath, projectPaths: projectPaths.slice(0, 32) });
    }
  }

  var state = {
    show: { win: 1, turn: 1, today: 1, sub: 1, tools: 1, git: 1, proj: 1, subRate: 1, wfChip: 1, sysmon: 0 },   // git：工具行 Git 状态 chip（v96，默认开）；proj：项目累计格（v159，默认开；与 zusage3.projPath 弹窗路径开关无关）；subRate：Agent 行内子代理速率 chip（v178，默认开；只门控行内展示，槽位估算与主 chip 合计不受影响）；wfChip：工作流 run 卡汇总 chip（v332，默认开；workflow-support.md（git 历史））；sysmon：系统状态格（v356，issue #338，默认关——保持状态栏精简，排序卡里打开）
    ctxOv: "", data: null,
    lang: "zh", theme: "default", pluginUpdate: window.__zusagePluginState || null,
    /* T025 社区偏好持久槽（§5.3 最小布尔投影 {sidebarVisible,revision}）：模块级持有、不进
     * __zusagePluginState 的整帧替换流；三路来源与「只认更高 revision」合并规则见文件尾 T025 块
     * （zuCommunityPrefMerge／zuCommunityPrefBootOnce）。
     * T066 未读伴生位（communityUnread）：分帧 community.unread===true 才真（其余一律假）。
     * 只在槽侧维护、不进整帧回填——整帧投影保持 {sidebarVisible,revision} 形状（T025 不变式与
     * 既有帧 diff 不受影响），未读位只随「同 revision 未读刷新」经本模块直达实例通知。 */
    communityPref: null,
    communityUnread: false,
    /* v226 默认样式水平对齐：between|start|end（均分/居左/居右），仅默认档生效；药丸恒 flex-start */
    barJust: "between",
    barOrder: ZU_BAR_KEYS.slice(),
    barPriority: zuBarPriorityNormalize(null),
    /* v535：统计卡密度 compact|standard|detail，
     * 缺省/非法回 standard=现状零差异 */
    density: "standard",
    /* v779（issue 903）输入框药丸布局：csLayout=auto|native|standalone|off（仅默认样式档生效，
     * auto/native 并入原生工具栏、找不到锚点回退独立行，off=隐藏状态条）；csDivider=auto|show|hide|wide
     * （插件簇与原生控件之间的弱分界线）；csPillMode=auto|full|icon（空间不足自动降档/恒图文/恒仅图标）。
     * 仅默认样式档生效，药丸/精简行为不变。 */
    csLayout: "auto", csDivider: "auto", csPillMode: "auto",
    /* 胶囊分界锚（仅行并入形态生效）：csNativeAfter=系统胶囊插入点；csDivs=✂ 分界线锚格 */
    csNativeAfter: "__end__", csDivs: [],
    /* 合并速度状态（仅行并入形态生效）：速度格与其后一格共一枚胶囊 */
    csMergeSpeed: 0,
    /* 原生胶囊显隐（与并入形态无关——宿主胶囊行独立存在）：隐藏类型表 */
    csNativeHide: [],
    /* v356 系统状态配置（刷新/格式/磁盘目标/阈值）：独立可校验模型，定向持久化
     * zusage3.sysmonCfg（不搭全量 persist），storage 跨窗同步见 06 分片监听器。 */
    sysmonCfg: normalizeSysmonCfg(null),   // v500：加载期只能用 V1 归一化——资源中心分片的 var 此时还未赋值；V2 升级由 05-resmon-zz-boot 顶层完成
    /* 万/亿单位开关：缺省开启，仅显式 "0" 关闭；只在中文界面展示并生效（英文始终 K/M/B） */
    cnNum: 1,
    /* v136 编辑项目弹窗完整路径开关：缺省开启，仅显式 "0" 关闭；纯展示偏好存 localStorage */
    projPath: 1,
    /* v156 原生上下文按钮增强开关（环填充/档位色/百分比）：缺省开启，仅显式 "0" 关闭；
       纯渲染端展示偏好存 localStorage，不涉及主进程查询；重置卡徽标不受此开关影响 */
    ctxEnh: 1,
    /* v487 「上下文容量」弹层分项构成增强开关：
       在各构成项右侧补充估算 Token 数（24.3万 · 74.7%），悬停显示大白话说明与减负建议；
       缺省开启，仅显式 "0" 关闭；纯渲染端展示偏好存 localStorage */
    ctxBkd: 1,
    smoothCaret: 1,
    mascotEnabled: 0,
    mascotMode: "off",
    mascotRoster: { c: 0, k: 0, d: 0, w: 0, m: 0, g: 0 },
    mascotHabitat: 1,
    mascotHabIdx: -1,
    /* v200 「上下文容量」弹层内「压缩上下文」按钮开关（issue #174）：缺省开启，仅显式
       "0" 关闭；纯渲染端展示偏好存 localStorage；自动压缩阈值行不受影响（v179 独立开关） */
    ctxCpt: 1,
    /* v202 预估费用行开关：缺省开启，仅显式 "0" 关闭；纯渲染端展示偏好存 localStorage，
       只门控四格 tooltip 与模型明细/紧凑摘要里的费用行（计算与同步在 zusage.py 侧） */
    cost: 1,
    /* v146 宿主命令中心（⌘K 搜索弹框）加宽开关：缺省开启，仅显式 "0" 关闭；纯展示偏好存 localStorage */
    cmdkW: 1,
    /* v421 压缩分隔线统计标注开关（⚙ 回答统计分区）：缺省开启，仅显式 "0" 关闭；纯渲染端
       展示偏好存 localStorage——关闭只摘除时间线分隔线上的标注，不停止 compactions 查询链 */
    cmpAnn: 1,
    /* Theme Engine 2.1（IF-v1.1 §C／§E）：主题策略偏好——五档 auto/quality/eco/focus/static，缺省 auto；
       跨包联动开关缺省开。纯渲染端偏好存 localStorage，不写进主题文档 runtime（旧 Core 严格键集） */
    themePolicy: "auto",
    themeLink: 1,
    /* v173 强制 K/M/B 单位：缺省关闭，仅显式 "1" 开启；开启后 token 数量（条面/tooltip/
       回答末尾统计行）一律 K/M/B，不受界面语言与「中文单位」开关影响；独立持久化 */
    forceKmb: 0,
    /* v249 悬浮窗口激活方式：缺省关=悬停立即显示（v246 原语义），仅显式 "1" 开启「点击
       激活」；纯渲染端展示偏好存 localStorage，不进 config.json、不涉及主进程。常被滑过
       误触的用户可开开关，点击才打开统计卡/子代理面板（issue 用户反馈）。 */
    tipClick: 0,
    /* v440 悬停门槛（issue #445）：条面悬停明细停留该毫秒数才打开，快速划过不再触发；
       0=恢复 v246 划过即显（仅手改 localStorage，v440 起下拉不再提供「立即」档）。
       v440 用户改档：默认 500ms，下拉档位 100/500/1000/1500/2000。纯渲染端展示偏好存
       localStorage；手改允许任意 0–10000 整数（下拉不含的档位行为仍生效、仅回显缺预设）。 */
    tipHoverMs: 500,
    devKeepTip: 0,
    /* v523 任务侧栏「后台运行中」标识显示开关（issue #587）：缺省开启，仅显式 "0" 关闭；
       纯渲染端展示偏好存 localStorage，关闭时插件完全不注入标识、行首恢复宿主原生内容 */
    taskBgBadge: 1,
    /* v578 项目行「运行中」转圈与会话行首转圈显示开关（用户规格，两开关均缺省开启，仅显式 "0" 关闭）：
       项目行关=不注入圈（对账孤儿清理摘存量）；会话行关=样式表追加宿主原生行首转圈的抑制规则 */
    projRunSpin: 1,
    sessRunSpin: 1,
    /* v251 套餐额度显示口径：缺省关=已用%（v96 起原语义），仅显式 "1" 开启「剩余额度」
       （剩余%=100−已用%，同一窗口池补数）；chip 面与 tooltip 窗口行/Key 总额度行/其他源
       摘要行跟随，档位色恒按已用原始值判定（quota.md 契约）；纯渲染端展示偏好存 localStorage */
    quotaRemain: 0,
    quotaDisplay: "inline",
    /* 排序卡「套餐额度」行开关（状态条额度格，独立于显示位置）；真值在 localStorage，启动时读（见 readQuotaFloatPrefs） */
    quotaBarOn: false,
    quotaFloatStyle: "battery",
    quotaFloatOffset: null,
    /* issue 982 多来源额度监控：固定来源有序 id 表、来源名称显示样式、直接显示数量上限。纯渲染端展示偏好，存
     * localStorage；来源模式不存，由显示位置与固定表派生（zuQuotaActiveMode）；旧键 zusage3.quotaFloatSource
     * 只在启动时读一次用于迁移（见 readQuotaFloatPrefs），不进运行时状态、不在渲染路径再读。 */
    quotaPinnedSources: [],
    quotaLabelStyle: "auto",
    quotaMaxVisible: "auto",
    /* v99 设置面板当前分区（非法值在 buildPanel 回退首分区，不在这里校验） */
    settingsSec: "display",
    /* 逐问速率行开关：真值在运行时 config.json 的 answer_rate_line（主进程随插件状态推送
       rateLine 字段），渲染端只做展示与请求转发；缺省开启 */
    rateLine: !(window.__zusagePluginState && window.__zusagePluginState.rateLine === false),
    /* 套餐额度开关：真值在 config.json 的 quota_enabled（主进程据此决定是否解密凭据
       联网查询，并随插件状态推送 quotaEnabled）；缺省开启，仅显式 false 关闭（v111） */
    quotaEnabled: !(window.__zusagePluginState && window.__zusagePluginState.quotaEnabled === false),
    /* v504 侧边栏「上下文洞察」入口开关（issue #541）：真值在 config.json 的 insights_entry_enabled（主进程
       随插件状态推送 insightsEntryEnabled）；缺省开启，仅显式 false 关闭。旧主进程（冷文件未重启）不推这个
       字段——insightsEntrySupported 为假，⚙ 面板把勾选框置灰并提示重启（同移动端推送开关的新旧混载处理） */
    insightsEntryEnabled: !(window.__zusagePluginState && window.__zusagePluginState.insightsEntryEnabled === false),
    /* v660 资源中心开关：真值在 config.json 的 session_assets_enabled（主进程随插件状态推送
       sessionAssets:{enabled,bridge,extension}）；缺省关闭，显式 true 才开启。旧主进程（冷文件未重启）
       不推这个字段——sessionAssets 缺席，⚙ 面板把勾选框置灰并提示重启 */
    sessionAssets: (window.__zusagePluginState && window.__zusagePluginState.sessionAssets
      && typeof window.__zusagePluginState.sessionAssets.enabled === "boolean") ? window.__zusagePluginState.sessionAssets : null,
    insightsEntrySupported: !!(window.__zusagePluginState && typeof window.__zusagePluginState.insightsEntryEnabled === "boolean"),
    /* v684 更新后自动第二跳开关：真值在 config.json 的 heal_second_jump_enabled（主进程随插件状态推送
       healSecondJumpEnabled）；缺省关闭，显式 true 才开启。旧主进程（冷文件未重启）不推这个字段——
       healSecondJumpSupported 为假，⚙ 面板把勾选框置灰并提示重启（同上下文洞察入口开关） */
    healSecondJumpEnabled: !!(window.__zusagePluginState && window.__zusagePluginState.healSecondJumpEnabled === true),
    healSecondJumpSupported: !!(window.__zusagePluginState && typeof window.__zusagePluginState.healSecondJumpEnabled === "boolean"),
    /* v344 增强提示词按钮开关：真值在 config.json 的 enhance_enabled（主进程动作入口
       fail-closed 校验，并随插件状态推送 enhanceEnabled）；缺省开启，仅显式 false 关闭 */
    enhanceEnabled: !(window.__zusagePluginState && window.__zusagePluginState.enhanceEnabled === false),
    suggestEnabled: !(window.__zusagePluginState && window.__zusagePluginState.suggestEnabled === false),
    /* 移动端推送只认主进程配置与能力的显式 true，缺字段的旧 loader 保持关闭；
       pending 仅保存本窗口各 pane 共享的待确认勾选，不进 localStorage。 */
    mobileRelayEnabled: !!(window.__zusagePluginState && window.__zusagePluginState.mobileRelayEnabled === true),
    mobileRelaySupported: !!(window.__zusagePluginState && window.__zusagePluginState.mobileRelaySupported === true),
    mobileRelayPending: null,
    /* v519 套餐额度消耗明细：能力标记随插件状态推送 quotaDetail。浮层热重载后主进程不会立刻再推，而
       __zusagePluginUpdate 对逐字节相同的推送直接短路——开机先认 01 分片落在 window 上的缓存，入口与
       ⚙ 分区才不会在热重载后消失到下一次推送（与上面几个开关同一做法；缺标记 = 旧主进程） */
    quotaDetail: (window.__zusagePluginState && window.__zusagePluginState.quotaDetail && typeof window.__zusagePluginState.quotaDetail === "object" && window.__zusagePluginState.quotaDetail.supported === true) ? window.__zusagePluginState.quotaDetail : { supported: false },
    /* v135 重置卡徽标开关：真值在 config.json 的 reset_badge_enabled（主进程推送
       resetBadgeEnabled）；独立于 quota_enabled（额度关时仍查询 reset/status）。缺省开启 */
    resetBadge: !(window.__zusagePluginState && window.__zusagePluginState.resetBadgeEnabled === false),
    /* v159 重启提醒开关（issue #139）：真值在 config.json 的 restart_notice（主进程推送
       restartNotice）；只静默会话内提醒条，CLI 与故障提示不受控。缺省开启 */
    restartNotice: !(window.__zusagePluginState && window.__zusagePluginState.restartNotice === false),
    /* v179 自动压缩阈值注入：真值由主进程推送 enginePatch（补丁状态+阈值配置）；
       null=主进程补丁模块未加载（旧主进程，需完全重启） */
    enginePatch: (window.__zusagePluginState && window.__zusagePluginState.enginePatch) || null,
    /* 重置卡倒计时阈值（小时）：剩余时间短于该值才在徽标上显示倒计时；纯展示偏好存 localStorage */
    resetCdh: 24,
    /* 阶段 3 多源配置列表（id/label/enabled/keyConfigured/status...，主进程 sourcesConfig 推送） */
    quotaSources: (window.__zusagePluginState && Array.isArray(window.__zusagePluginState.quotaSources)
      ? window.__zusagePluginState.quotaSources : []),
    /* v635 市场行情设置：主进程随 market-config/status.json 变化推送的
       {config,status,statusAt,at}，05-market-settings 分区消费；分区激活时另有 market-config-get 拉取。
       热重载后先认 __zusagePluginState 上的缓存（与 quotaDetail 同做法），缺省 null = 主进程还没推过 */
    marketSettings: (window.__zusagePluginState && window.__zusagePluginState.marketSettings && typeof window.__zusagePluginState.marketSettings === "object") ? window.__zusagePluginState.marketSettings : null,
  };
  /* ---------- i18n（v57）：L(中文, English) 内联双语文案，语言存 localStorage ---------- */
  function L(zh, en) { return state.lang === "en" ? en : zh; }
  /* 万/亿单位是否生效：状态条 fmt()、占位统计行与 turn-text 请求共用同一判定 */
  function cnUnits() { return state.lang !== "en" && !!state.cnNum; }
  function ls(k, d) { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } }
  var displayPrefsNotifyPending = false;
  function lsSet(k, v) {
    try { localStorage.setItem(k, v); } catch (e) { return false; }
    if (typeof zuPlat === "undefined" || !zuPlat || !zuPlat.onDisplayPrefsChanged || displayPrefsNotifyPending) return true;
    if (k !== LS.show && k !== LS.theme && k !== LS.barJust && k !== LS.lang && k !== LS.cnNum && k !== LS.forceKmb) return;
    // 合并同一事件内的显示格与自动切档，loader 只回读最终落盘的显示偏好。
    displayPrefsNotifyPending = true;
    Promise.resolve().then(function () {
      displayPrefsNotifyPending = false;
      if (stale()) return;
      try { zuPlat.onDisplayPrefsChanged(); } catch (e) { FATAL.displayPrefsNotify = String(e); }
    });
    return true;
  }
  function readQuotaFloatPrefs() {
    var disp = ls(LS.quotaDisplay, "inline");
    if (disp === "statusbar") {   // v829「开关＝状态栏档」耦合迁移：独立开关置开；显示位置落「不显示」——旧档本意就是输入框内不出（issue 1112 起，此前回输入框工具栏）
      state.quotaBarOn = true;
      lsSet(LS.quotaBarOn, "1");
      disp = "none";
      lsSet(LS.quotaDisplay, "none");
    }
    state.quotaDisplay = zuQuotaDisplayNormalize(disp);
    var barRaw = ls(LS.quotaBarOn, "");
    if (barRaw === "1") state.quotaBarOn = true;
    else if (barRaw === "0") state.quotaBarOn = false;
    var style = ls(LS.quotaFloatStyle, "");
    state.quotaFloatStyle = style === "bar" || style === "segments" ? style : "battery";
    var source = ls(LS.quotaFloatSource, "");
    var legacySource = zuQuotaSourceIdValid(source) ? source : "";   // 复用与表项同一套完整校验（主段长度 / 控制字符 / 格式）
    state.quotaFloatOffset = null;
    try {
      var offset = JSON.parse(ls(LS.quotaFloatOffset, "null"));
      if (offset && Number.isFinite(offset.x) && Number.isFinite(offset.y)) state.quotaFloatOffset = { x: offset.x, y: offset.y };
    } catch (e) { }
    var prefs = zuQuotaSourcePrefsFromStore(true, legacySource);
    state.quotaPinnedSources = prefs.pinned;
    state.quotaLabelStyle = prefs.labelStyle; state.quotaMaxVisible = prefs.maxVisible;
    /* 迁移结果写回固定表键（旧键 quotaFloatSource 原样保留不删）：下次启动读到固定表键即不再迁移，幂等。 */
    if (prefs.fresh) lsSet(LS.quotaPinnedSources, JSON.stringify(prefs.pinned));
  }
  /* 固定来源表归一读取（启动与跨窗口 storage 回读共用）：
   * - allowMigrate 且固定表键缺席时迁移：旧浮窗单选源合法非空即进固定表。固定表键已在（含用户明确保存的 "[]"）
   *   时以它为准，绝不从旧键复活。
   * - 损坏（非 JSON / 非数组）回空表；表项不合法的逐项丢弃，合法但当下不可用的选择保留。
   * - 总开关 quotaEnabled 的真值在主进程 config.json，这里不动——旧关闭保持关闭。
   * fresh＝调用方应否写回：只有迁移出了非空固定表才写——缺省用户启动期零写入。跨窗口回读传 false，fresh 恒假（不回写防循环）。
   * 旧版另存的来源模式键 zusage3.quotaSourceMode 不再读取（模式已派生，见 zuQuotaActiveMode）。 */
  function zuQuotaSourcePrefsFromStore(allowMigrate, legacySource) {
    var rawPinned = ls(LS.quotaPinnedSources, null);
    var legacy = typeof legacySource === "string" ? legacySource : "";
    /* 环境里没传 legacySource（跨窗回读等）时才退回旧 key 只读——启动调用已把校验后的旧值传进来 */
    if (!legacy && typeof ls === "function") {
      var rawLegacy = ls(LS.quotaFloatSource, "");
      legacy = typeof zuQuotaSourceIdValid === "function" && zuQuotaSourceIdValid(rawLegacy) ? rawLegacy : "";
    }
    var hasPinned = !(rawPinned === null || rawPinned === undefined);
    var pinned = null;
    if (hasPinned) {
      try { pinned = zuQuotaSourceListNormalize(JSON.parse(rawPinned)); } catch (eP) { pinned = null; }
      if (pinned === null) pinned = [];
    }
    if (!hasPinned && allowMigrate) pinned = legacy ? [legacy] : [];
    if (pinned === null) pinned = [];
    return { pinned: pinned, fresh: allowMigrate && !hasPinned && pinned.length > 0,
      labelStyle: zuQuotaLabelStyleNormalize(ls(LS.quotaLabelStyle, "auto")),
      maxVisible: zuQuotaMaxVisibleNormalize(ls(LS.quotaMaxVisible, "auto")) };
  }
  function persistQuotaSourcePrefs() {   // 定向写（不搭全量 persist，跨窗互覆防线同 barOrder）
    lsSet(LS.quotaPinnedSources, JSON.stringify(state.quotaPinnedSources));
  }
  function persistQuotaFloatOffset() { lsSet(LS.quotaFloatOffset, JSON.stringify(state.quotaFloatOffset)); }
  function quotaFloatSourceLabel(id, entry) {
    var colon = id.indexOf(":");
    var family = colon < 0 ? id : id.slice(0, colon);
    var adapter = state.quotaSources.find(function (source) { return source.id === family; });
    var label = (entry && entry.label) || (adapter && adapter.label) || (colon < 0 ? id : id.slice(colon + 1));
    return colon >= 0 && label !== id.slice(colon + 1) ? label + " · " + id.slice(colon + 1) : label;
  }
  /* v136 项目完整路径开关（纯展示）：CSS 规则在条样式表内，由 <html> 的 data-zusage-pp
   * 门控——属性一写全文档即时生效/摘除，多实例共享同一属性天然一致；开关关闭或插件整体
   * 移除后属性没有样式引用即无作用，不需要 dispose 清理。 */
  function applyProjPath() {
    try {
      if (state.projPath) document.documentElement.setAttribute("data-zusage-pp", "1");
      else document.documentElement.removeAttribute("data-zusage-pp");
    } catch (e) { }
  }
  /* v146 命令中心加宽开关（纯展示）：与 v136 同款 <html> 属性门控——CSS 规则在条样式表
   * 内由 data-zusage-cmdk 开关，属性一写全文档即时生效/摘除，多实例共享同一属性天然
   * 一致，无 DOM 注入与 dispose 负担。 */
  function applyCmdkW() {
    try {
      if (state.cmdkW) document.documentElement.setAttribute("data-zusage-cmdk", "1");
      else document.documentElement.removeAttribute("data-zusage-cmdk");
    } catch (e) { }
  }
  /* v137 点击源文件夹行 → 系统文件管理器打开该目录（mac Finder / Windows 资源管理器）：
   * 主通道 window.zcode.openInFileManager（客户端主进程 Windows shell.openPath、macOS
   * open <dir> 带 -a Finder 与 shell.openPath 双回退，raw path 免 URL 编码）；旧主进程
   * 依次降级 openExternalFile、openExternal(file:)（客户端白名单放行 file:，落到同一个
   * shell.openPath）。远程项目的编辑器带「在此设备上寻找已有项目」提示（testid
   * virtual-project-existing 仅 remote 渲染），据此排除——远端路径在本机资源管理器无意义；
   * fixedFolder 行（break-all）本就不在增强选择器内。多个 pane 实例会对同一次点击重复
   * 委托，500ms 同路径去重。 */
  function projFileUrl(p) {
    var norm = String(p).replace(/\\/g, "/");
    if (/^\/\//.test(norm)) return "file:" + norm.split("/").map(encodeURIComponent).join("/");
    return "file:///" + norm.replace(/^\/+/, "").split("/").map(function (s) {
      return /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s);   // 盘符冒号不编码（file:///C:/…）
    }).join("/");
  }
  function openHelpUrl(url) {
    try {
      var parsed = new URL(String(url));
      if (parsed.protocol !== "https:") return false;
      if (mobileMode) { window.open(parsed.href, "_blank", "noopener"); return true; }
      var zc = window.zcode;
      if (zc && typeof zc.openExternal === "function") zc.openExternal(parsed.href);
      else window.open(parsed.href, "_blank", "noopener");
      return true;
    } catch (e) { return false; }
  }
  function openProjFolder(p) {
    if (!zuFeatureEnabled("openProjectFolder")) return;
    try {
      var zc = window.zcode;
      /* openInFileManager/openExternalFile 是 ipcRenderer.invoke：旧主进程无 handler 时
       * 异步 reject 成 unhandled rejection，挂空 catch 静默（openExternal 是 send 无此问题） */
      if (zc && typeof zc.openInFileManager === "function") { var r1 = zc.openInFileManager(p); if (r1 && typeof r1.catch === "function") r1.catch(function () { }); return; }
      if (zc && typeof zc.openExternalFile === "function") { var r2 = zc.openExternalFile(p); if (r2 && typeof r2.catch === "function") r2.catch(function () { }); return; }
      if (zc && typeof zc.openExternal === "function") zc.openExternal(projFileUrl(p));
    } catch (e) { }
  }
  var projOpenAt = 0, projOpenPath = "";
  function onProjRowClick(e) {
    if (!state.projPath || e.button) return;
    var el = e.target && e.target.closest ? e.target.closest('[data-testid=virtual-project-root-name].truncate') : null;
    if (!el || !el.getAttribute) return;
    var p = el.getAttribute("title") || "";
    if (!p) return;
    try {
      if (document.querySelector('[data-testid=virtual-project-existing]')) return;
    } catch (e2) { }
    var now = Date.now();
    if (p === projOpenPath && now - projOpenAt < 500) return;
    projOpenAt = now;
    projOpenPath = p;
    openProjFolder(p);
  }
  try {
    var s0 = JSON.parse(ls(LS.show, "null"));
    if (s0 && typeof s0 === "object") {
      for (var k0 in state.show) if (k0 in s0) state.show[k0] = s0[k0] ? 1 : 0;
    }
    try { state.barOrder = zuBarOrderNormalize(JSON.parse(ls(LS.barOrder, "null"))); } catch (eOrder) { state.barOrder = ZU_BAR_KEYS.slice(); }
    try { state.barPriority = zuBarPriorityNormalize(JSON.parse(ls(LS.barPriority, "null"))); } catch (ePriority) { state.barPriority = zuBarPriorityNormalize(null); }
    state.density = zuDensityNormalize(ls(LS.density, ""));   // v535：读侧归一，缺键/非法=standard
    /* v779（issue 903）：布局三键读侧归一。v784：归一函数是 00-ui-d 分片的顶层声明——真包拼接后提升可见，
     * 但 VM 切片沙箱（settings 等测试抽本分片执行）没有它们，裸调用 ReferenceError 会中止整个 try 块、
     * 连累 cnNum 等后续读取全部跳过——一律 typeof 守卫，缺失时落各键缺省值 */
    state.csLayout = (typeof zuCsLayoutNormalize === "function") ? zuCsLayoutNormalize(ls(LS.csLayout, "")) : "auto";
    state.csDivider = (typeof zuCsDividerNormalize === "function") ? zuCsDividerNormalize(ls(LS.csDivider, "")) : "auto";
    state.csPillMode = (typeof zuCsPillModeNormalize === "function") ? zuCsPillModeNormalize(ls(LS.csPillMode, "")) : "auto";
    var csDivsRaw = null;
    try { csDivsRaw = JSON.parse(ls(LS.csDivs, "[]")); } catch (eCsDivs) { csDivsRaw = []; }
    state.csNativeAfter = (typeof zuCsNativeAfterNormalize === "function") ? zuCsNativeAfterNormalize(ls(LS.csNativeAfter, ""), state.barOrder) : "__end__";   // barOrder 已在上面读好
    state.csDivs = (typeof zuCsDivsNormalize === "function") ? zuCsDivsNormalize(csDivsRaw, state.barOrder) : [];
    if (ls(LS.csMergeSpeed, "") === "1") state.csMergeSpeed = 1;
    var csNhRaw = null;
    try { csNhRaw = JSON.parse(ls(LS.csNativeHide, "[]")); } catch (eCsNh) { csNhRaw = []; }
    state.csNativeHide = (typeof zuCsNativeHideNormalize === "function") ? zuCsNativeHideNormalize(csNhRaw) : [];
    state.sysmonCfg = loadSysmonCfg();   // v356：损坏/缺字段经归一化回缺省，不重建对象引用
    state.ctxOv = ls(LS.ctxOv, "");
    if (ls(LS.lang, "") === "en") state.lang = "en";
    if (ls(LS.cnNum, "") === "0") state.cnNum = 0;
    if (ls(LS.projPath, "") === "0") state.projPath = 0;
    if (ls(LS.ctxEnh, "") === "0") state.ctxEnh = 0;
    if (ls(LS.ctxBkd, "") === "0") state.ctxBkd = 0;
    if (ls(LS.qAutorun, "") === "1") state.qAutorun = 1;   // v582：队列卡住自动执行，缺省关仅显式开
    if (ls(LS.smoothCaret, "") === "0") state.smoothCaret = 0;
    if (ls(LS.mascotEnabled, "") === "1") state.mascotEnabled = 1;
    if (ls(LS.mascotHabitat, "") === "0") state.mascotHabitat = 0;
    var mhi0 = parseInt(ls(LS.mascotHabIdx, ""), 10);
    if (!isNaN(mhi0) && mhi0 >= -1 && mhi0 < 11) state.mascotHabIdx = mhi0;
    var mhd0 = null;
    try { mhd0 = JSON.parse(ls(LS.mascotHabDrag, "") || "null"); } catch (eMhd) { }
    if (mhd0 && typeof mhd0 === "object" && isFinite(mhd0.x) && isFinite(mhd0.y)) {
      state.habDragX = mhd0.x; state.habDragY = mhd0.y;   // v565 摆件拖拽偏移持久化（越界由创建期钳制拉回）
    }
    var mm0 = ls(LS.mascotMode, "");
    if (mm0 === "duo" || mm0 === "quad" || mm0 === "quad_crabs" || mm0 === "five_crabs" || mm0 === "off" || mm0 === "custom") state.mascotMode = mm0;
    var mr0 = ls(LS.mascotRoster, "");
    if (mr0) {
      try {
        var mrP = JSON.parse(mr0);
        if (mrP && typeof mrP === "object") {
          state.mascotRoster = {
            c: mrP.c ? 1 : 0, k: mrP.k ? 1 : 0, d: mrP.d ? 1 : 0, w: mrP.w ? 1 : 0, m: mrP.m ? 1 : 0, g: mrP.g ? 1 : 0
          };
        }
      } catch (e) { }
    } else if (state.mascotMode !== "off" || state.mascotEnabled) {
      if (state.mascotMode === "duo") state.mascotRoster = { c: 1, k: 1, d: 0, w: 0, m: 0 };
      else if (state.mascotMode === "quad") state.mascotRoster = { c: 1, k: 1, d: 1, w: 1, m: 0 };
      else if (state.mascotMode === "five_crabs") state.mascotRoster = { c: 1, k: 1, d: 1, w: 1, m: 1, g: 1 };
      else state.mascotRoster = { c: 1, k: 1, d: 1, w: 1, m: 1 };
    }
    if (!mr0 && !mm0 && ls(LS.mascotEnabled, "") === "") {
      state.mascotRoster.g = 1;
      state.mascotMode = "custom";
    }
    var rAny = state.mascotRoster.c || state.mascotRoster.k || state.mascotRoster.d || state.mascotRoster.w || state.mascotRoster.m || state.mascotRoster.g;
    state.mascotEnabled = rAny ? 1 : 0;
    if (ls(LS.ctxCpt, "") === "0") state.ctxCpt = 0;
    if (ls(LS.cost, "") === "0") state.cost = 0;
    if (ls(LS.cmdkW, "") === "0") state.cmdkW = 0;
    if (ls(LS.cmpAnn, "") === "0") state.cmpAnn = 0;
    var tp0 = ls(LS.themePolicy, "");
    if (["auto", "quality", "eco", "focus", "static"].indexOf(tp0) >= 0) state.themePolicy = tp0;
    if (ls(LS.themeLink, "") === "0") state.themeLink = 0;
    if (ls(LS.forceKmb, "") === "1") state.forceKmb = 1;
    if (ls(LS.tipClick, "") === "1") state.tipClick = 1;
    var thm0 = parseInt(ls(LS.tipHoverMs, ""), 10);
    if (thm0 >= 0 && thm0 <= 10000) state.tipHoverMs = thm0;   // v440：非法/缺省保持默认（v440 起 500）；0=划过即显
    if (ls(LS.devKeepTip, "") === "1") state.devKeepTip = 1;
    if (ls(LS.quotaRemain, "") === "1") state.quotaRemain = 1;
    if (ls(LS.taskBgBadge, "") === "0") state.taskBgBadge = 0;
    if (ls(LS.projRunSpin, "") === "0") state.projRunSpin = 0;
    if (ls(LS.sessRunSpin, "") === "0") state.sessRunSpin = 0;
    var cdh0 = parseInt(ls(LS.rstCdh, ""), 10);
    if (cdh0 >= 1 && cdh0 <= 24 * 7) state.resetCdh = cdh0;
    var s1 = ls(LS.sec, "");
    if (s1) state.settingsSec = s1;
  } catch (e) { }
  readQuotaFloatPrefs();
  var theme0 = ls(LS.theme, "");
  if (theme0 === "pill" || theme0 === "compact") state.theme = theme0;   // v146：精简为第三档（隐藏条、信息上工具行）
  var just0 = ls(LS.barJust, "");
  if (just0 === "start" || just0 === "end") state.barJust = just0;   // v226：非法值回退 between（基线 space-between）
  applyProjPath();   // v136：初载即按开关挂 <html> 属性（样式随首实例出现，属性先行无作用）
  applyCmdkW();   // v146：同款初载挂属性
  function persist() {
    lsSet(LS.show, JSON.stringify(state.show));
    lsSet(LS.ctxOv, state.ctxOv);
    lsSet(LS.lang, state.lang);
    lsSet(LS.cnNum, state.cnNum ? "1" : "0");
    lsSet(LS.projPath, state.projPath ? "1" : "0");
    lsSet(LS.ctxEnh, state.ctxEnh ? "1" : "0");
    lsSet(LS.ctxBkd, state.ctxBkd ? "1" : "0");
    lsSet(LS.qAutorun, state.qAutorun ? "1" : "0");
    lsSet(LS.smoothCaret, state.smoothCaret ? "1" : "0");
    lsSet(LS.mascotEnabled, state.mascotEnabled ? "1" : "0");
    lsSet(LS.mascotMode, state.mascotMode || "off");
    lsSet(LS.mascotRoster, JSON.stringify(state.mascotRoster || { c: 0, k: 0, d: 0, w: 0, m: 0 }));
    lsSet(LS.mascotHabitat, state.mascotHabitat ? "1" : "0");
    lsSet(LS.mascotHabIdx, String(typeof state.mascotHabIdx === "number" ? state.mascotHabIdx : -1));
    lsSet(LS.mascotHabDrag, JSON.stringify({
      x: typeof state.habDragX === "number" && isFinite(state.habDragX) ? state.habDragX : 0,
      y: typeof state.habDragY === "number" && isFinite(state.habDragY) ? state.habDragY : 0
    }));
    lsSet(LS.ctxCpt, state.ctxCpt ? "1" : "0");
    lsSet(LS.cost, state.cost ? "1" : "0");
    lsSet(LS.cmdkW, state.cmdkW ? "1" : "0");
    lsSet(LS.cmpAnn, state.cmpAnn ? "1" : "0");
    lsSet(LS.themePolicy, state.themePolicy);
    lsSet(LS.themeLink, state.themeLink ? "1" : "0");
    lsSet(LS.tipClick, state.tipClick ? "1" : "0");
    lsSet(LS.tipHoverMs, String(parseInt(state.tipHoverMs, 10) || 0));
    lsSet(LS.quotaRemain, state.quotaRemain ? "1" : "0");
    lsSet(LS.taskBgBadge, state.taskBgBadge ? "1" : "0");
    lsSet(LS.projRunSpin, state.projRunSpin ? "1" : "0");
    lsSet(LS.sessRunSpin, state.sessRunSpin ? "1" : "0");
    lsSet(LS.devKeepTip, state.devKeepTip ? "1" : "0");
    lsSet(LS.rstCdh, String(state.resetCdh));
    lsSet(LS.sec, state.settingsSec);
  }
  /* 排序/优先级走定向写、不搭车全量 persist()：窗口 A 改排序、窗口 B 改其它设置时，
   * B 的 persist() 不得用自己陈旧的内存布局覆盖 A 刚写入的值（跨窗口互覆，review P1；
   * 配套：12 分片 storage 监听对两键做归一化回读同步）。 */
  function persistBarOrder() { lsSet(LS.barOrder, JSON.stringify(state.barOrder)); }
  function persistBarPriority() { lsSet(LS.barPriority, JSON.stringify(state.barPriority)); }

  /* ---------- v535 统计卡密度 ----------
   * 唯一枚举 compact|standard|detail；缺键/非法/旧残留值回 standard（=现状零差异）。
   * 定向持久化（不搭全量 persist，跨窗互覆防线同 barOrder/barPriority）；不监听 storage
   * 事件（不新增监听器纪律）——多窗不实时同步，重开浮层后生效。 */
  function zuDensityNormalize(v) {
    return v === "compact" || v === "detail" ? v : "standard";
  }
  function persistDensity() { lsSet(LS.density, state.density); }
  function setDensity(v) {
    state.density = zuDensityNormalize(v);
    persistDensity();
    return state.density;
  }

  /* ---------- 多实例注册表（v61.1）：每个分屏 pane 一个条实例 ---------- */
  var instances = [];   // spawnInstance 返回的 api：{pid, attach, render, ...}
  var nextSlot = 0;     // 实例序号；0 号保留兼容 id（#zusage-bar，泵热更新按它清理）
  /* ---------- v497 功能隐藏归一化（statusbar-cross-platform-architecture.md（git 历史） B 阶段） ----------
   * 启动与重读配置时先处理隐藏项，再初始化功能（实例由 12 分片协调器之后才 spawn）。
   * 原则：先关内存，再按既有格式写本地——已有开关键（state.show.*）的功能在 C/D 阶段
   * 迁移时逐项接入原编码写回；桌面 config.json 才有的开关（如 manageRelayPush）另用本端
   * 专属键保存关闭值，值有变化才写；该键不进 readOverlayPrefs 上报、不被广播覆盖。
   * canPersist=false（适配器临时丢失/版本不符）只关内存跳过落盘，下次启动重新归一化。 */
  function zuFeatureHiddenClose(id, canPersist) {
    if (id === "manageRelayPush") {
      /* 管理开关真值在桌面 config.json（state.mobileRelayEnabled）；本端隐藏或本地关闭值
       * 未被用户清除时内存恒关，共享 pending 一并撤销（隐藏行没有交互路径，防御旧代残留）。 */
      state.mobileRelayEnabled = false;
      state.mobileRelayPending = null;
    }
    if (id === "planQuota") {
      state.quotaEnabled = false;
      state.resetBadge = false;
      state.quotaSources = [];
      state.quotaDetail = { supported: false };
    }
    if (id === "promptEnhance") { state.enhanceEnabled = false; state.suggestEnabled = false; }
    if (id === "pluginUpdates") state.restartNotice = false;
    /* 回答统计行：读回关闭态时同样关内存（隐藏本身由 supportsFeature 拦在扫描/请求入口，
     * 这里补「平台已恢复支持但标记未清」的窗口期——标记在则 state.rateLine 保持关）。 */
    if (id === "turnStatsLine") state.rateLine = false;
    if (id === "nativeContext") {
      state.ctxEnh = 0; state.ctxBkd = 0;
      if (canPersist) { lsSet(LS.ctxEnh, "0"); lsSet(LS.ctxBkd, "0"); }
      return;
    }
    if (id === "compactAction") { state.ctxCpt = 0; if (canPersist) lsSet(LS.ctxCpt, "0"); return; }
    if (id === "autoCompactThreshold") state.enginePatch = null;
    if (id === "gitStatus" || id === "systemStatus") {
      var showKey = id === "gitStatus" ? "git" : "sysmon";
      if (state.show[showKey]) {
        state.show[showKey] = 0;
        if (canPersist) {
          try {
            var saved = JSON.parse(localStorage.getItem(LS.show) || "{}");
            if (!saved || typeof saved !== "object" || Array.isArray(saved)) saved = {};
            saved[showKey] = 0;
            localStorage.setItem(LS.show, JSON.stringify(saved));
          } catch (eShow) { FATAL.featurePersist = id; }
        }
      }
      return;
    }
    /* mobileScriptLink 是展示项：无开关、无关闭值落盘路径。 */
    if (!canPersist || id === "mobileScriptLink") return;
    var key = LS.featureEnabled + "." + id;
    try {
      if (localStorage.getItem(key) !== "0") localStorage.setItem(key, "0");
    } catch (ePersist) { FATAL.featurePersist = id; }   // 存储拒写：内存仍关并留诊断，下次启动重新归一化
  }
  /* 恢复支持时的读回（spec「平台将来恢复支持时先展示关闭态，由用户启用」）：本端专属键
   * 记着隐藏导致的关闭值时，即使功能已重新登记支持，内存开关与广播门也保持关闭，直到用户在
   * 设置面板主动勾选开启并调用 zuFeatureClearHidden(id) 清除专属键（写方只有本端隐藏归一化，
   * 桌面从未写过该键，读回在桌面恒 no-op）。 */
  function zuFeatureHiddenState(id) {
    if (id === "mobileScriptLink" || id === "gitStatus" || id === "systemStatus" || id === "nativeContext" || id === "compactAction") return false;
    try { return localStorage.getItem(LS.featureEnabled + "." + id) === "0"; } catch (eRead) { return false; }
  }
  function zuFeatureClearHidden(id) {
    if (!id || id === "mobileScriptLink" || id === "gitStatus" || id === "systemStatus" || id === "nativeContext" || id === "compactAction") return;
    try {
      if (typeof localStorage.removeItem === "function") localStorage.removeItem(LS.featureEnabled + "." + id);
      else localStorage.setItem(LS.featureEnabled + "." + id, "1");
    } catch (eClear) { }
  }
  function zuFeatureEnabled(id) {
    return typeof supportsFeature !== "function" || (supportsFeature(id) && !zuFeatureHiddenState(id));
  }
  function zuStripQuotaProjection(pluginState) {
    if (zuFeatureEnabled("planQuota") || !pluginState || typeof pluginState !== "object" || Array.isArray(pluginState)) return pluginState;
    var clean = Object.assign({}, pluginState);
    delete clean.quotaEnabled;
    delete clean.resetBadgeEnabled;
    delete clean.quotaSources;
    delete clean.quotaDetail;
    return clean;
  }
  function zuStripHiddenPluginState(pluginState) {
    if (!pluginState || typeof pluginState !== "object" || Array.isArray(pluginState)) return pluginState;
    var clean = zuStripQuotaProjection(pluginState);
    var stripEnhance = !zuFeatureEnabled("promptEnhance");
    var stripAc = !zuFeatureEnabled("autoCompactThreshold");
    var stripRate = !zuFeatureEnabled("turnStatsLine");
    var stripRelay = !zuFeatureEnabled("manageRelayPush");
    var stripUpdates = !zuFeatureEnabled("pluginUpdates");
    if (!stripEnhance && !stripAc && !stripRate && !stripRelay && !stripUpdates) return clean;
    if (clean === pluginState) clean = Object.assign({}, pluginState);
    if (stripEnhance) {
      delete clean.enhanceEnabled;
      delete clean.enhanceProvider;
      delete clean.enhanceContext;
      delete clean.suggestEnabled;
    }
    if (stripAc) delete clean.enginePatch;
    if (stripRate) delete clean.rateLine;
    if (stripRelay) {
      /* 保留 mobileRelayEnabled=false 既有契约（不删键），且与后续解锁收到的 true 形成差异避免去重吞帧；
       * 平台本身不支持时同步置 mobileRelaySupported=false，恢复支持待解锁态保留 supported 以便点击开启。 */
      if (Object.prototype.hasOwnProperty.call(clean, "mobileRelayEnabled")) clean.mobileRelayEnabled = false;
      if (typeof supportsFeature === "function" && !supportsFeature("manageRelayPush") &&
          Object.prototype.hasOwnProperty.call(clean, "mobileRelaySupported")) clean.mobileRelaySupported = false;
    }
    if (stripUpdates) {
      delete clean.restartNotice;
      delete clean.supported;
      delete clean.auto;
      delete clean.phase;
      delete clean.busy;
      delete clean.installActive;
      delete clean.restartRequired;
      delete clean.relaunchSupported;
      delete clean.markerVersion;
      delete clean.markerAt;
      delete clean.currentVersion;
      delete clean.latestVersion;
      delete clean.pendingRelease;
      delete clean.channel;
      delete clean.channelHost;
      delete clean.mirror;
      delete clean.releaseUrl;
      delete clean.checkedAt;
      delete clean.skipped;
      delete clean.progress;
      delete clean.releaseNotes;
      delete clean.notes;
      delete clean.note;
      delete clean.lastError;
      delete clean.error;
    }
    return clean;
  }
  function zuNormalizeHiddenFeatures(canPersist) {
    if (typeof supportsFeature !== "function") return;   // VM 切片夹具只取 00 局部源码时跳过
    for (var fi = 0; fi < ZU_FEATURES.length; fi++) {
      var fid = ZU_FEATURES[fi];
      if (!supportsFeature(fid)) zuFeatureHiddenClose(fid, canPersist);
      else if (zuFeatureHiddenState(fid)) zuFeatureHiddenClose(fid, false);   // 读回关闭态，不重写落盘
    }
  }
  zuNormalizeHiddenFeatures(zuPlat.valid);   // 启动归一化（typeof 守卫兼容切片沙箱，见上）
  if (typeof zuStripHiddenPluginState === "function" && state.pluginUpdate) {
    var strippedInit = zuStripHiddenPluginState(state.pluginUpdate);
    if (strippedInit !== state.pluginUpdate) {
      window.__zusagePluginState = state.pluginUpdate = strippedInit;
    }
  }
  /* v268：粘性升级 window 级跨代际——热重载/重启后新实例直接继承上一代轮表。
   * v255 的代际内粘性在新代际首帧恰逢 serve 空闲回收/重启窗口（帧缺 speed_history）时
   * 为空，速度 Tooltip 闪回旧版整卡（用户实报「现在变成老版本了」；本地 json 链实测
   * 1268 轮/197 会话产出正常，serve pid 数分钟内 8576→11362 证实频繁回收重启）。
   * 轮表是历史统计，分钟级陈旧可接受（v257 同取舍），下一帧成功即覆盖。 */
  var lastSpeedHistory = (typeof window !== "undefined" && window.__zusageSpdSticky) || null;
  if (mobileMode) lastSpeedHistory = null;
  /* F-01（规则 27）推送指纹去重的渲染端一侧：主进程对未变帧只发 { _ref: "unchanged", rev }，命中时复用
   * 本代缓存的同一对象引用（按引用判等的消费端缓存不失效）；缓存缺失时删除该字段、发 need-full-snapshot，
   * 本帧按字段缺失的既有降级路径处理，不伪造数据。all_projects 与轮表同款纪律：window 级粘性跨代际
   * 继承、移动模式不粘、dispose 不清；同一代同一字段至多回发一次，收到全量后复位。 */
  var lastAllProjects = (typeof window !== "undefined" && window.__zusageAllProjSticky) || null;
  if (mobileMode) lastAllProjects = null;
  var snapRefNeed = {};
  function zuSnapRef(d, isMobile) {
    if (!d || typeof d !== "object") return;
    for (var i = 0; i < 3; i++) {
      var field = i === 0 ? "speed_history" : i === 1 ? "all_projects" : "speed_days", v = d[field];
      if (v && typeof v === "object" && typeof v._ref === "string") {
        var cached = field === "speed_history" ? lastSpeedHistory
          : field === "all_projects" ? lastAllProjects : lastSpeedDays;
        if (v._ref === "unchanged" && !isMobile && cached) { d[field] = cached; continue; }
        delete d[field];
        if (!isMobile && !snapRefNeed[field]) {
          snapRefNeed[field] = true;
          FATAL.snapRef = { t: Date.now(), miss: field };
          if (typeof pluginRequest === "function") pluginRequest("need-full-snapshot", { field: field, requestId: "zusage-" + MY_GEN + "-" + (++pluginRequestSeq) });
        }
      } else if (v && typeof v === "object") {   // 全量到达：复位回发标；all_projects 在此捕获（轮表由下方粘性链捕获）
        if (snapRefNeed[field]) delete snapRefNeed[field];
        if (field === "all_projects" && !isMobile) {
          lastAllProjects = v;
          try { window.__zusageAllProjSticky = v; } catch (_) { }
        }
        /* WP6：speed_days 全量在此同款捕获（粘性链只捕获 days 非空帧；主进程对空 days
         * 帧不去重不记录，_ref 只会跟在 days 非空的全量帧之后，两处口径拼起来封闭） */
        if (field === "speed_days" && !isMobile && Array.isArray(v.days) && v.days.length) {
          lastSpeedDays = v;   /* 与粘性链同口径：只捕获 days 非空帧；主进程对空 days 不去重不记录，_ref 永远跟在非空全量帧之后 */
          try { window.__zusageSpdDaysSticky = v; } catch (_) { }
        }
      }
    }
  }
  /* issue 1049 会话重块按修订下发的渲染端一侧（规则 27 同款纪律）：主进程对已向本窗下发过且修订号
   * 未变的 sub / agentUsage 折成 row.heavy_ref={_ref:"unchanged",rev}，这里按 sid 从粘性缓存还原成与
   * 全量帧逐字相同的完整行——同一对象引用，子代理面板按 sub 串签名、按引用判等的缓存都不失效。
   * 缓存缺失时该行本帧按缺块降级（「仅主」/ 子代理列表空），经 need-full-snapshot 要一帧全量，
   * 同一代同一会话至多回发一次、该会话带修订号的全量行到达后复位；不伪造数据。
   * 只认带 heavy_rev 的全量行；粘性缓存 window 级跨代际（热重载继承），移动模式不粘。
   * window.__zusageHeavyRef 是给主进程的能力声明：主进程读 wants 串时带回（h:1）才折 heavy_ref，
   * 旧浮层不声明、整帧照旧。重注入 / 导航后主进程按 wants 代际作废能力，等新代重新声明。 */
  var heavySticky = (typeof window !== "undefined" && window.__zusageHeavySticky) || {};
  if (mobileMode) heavySticky = null;
  var heavyRefMiss = {}, heavyRefPending = false;
  var HEAVY_MISS_TTL_MS = 60000;   /* 缺块记录的寿命：在途的补推迟迟不到（会话滚出池子 / 窗口转隐藏被跳过）就过期，在途标随之复位 */
  if (heavySticky) {
    try { window.__zusageHeavySticky = heavySticky; window.__zusageHeavyRef = 1; } catch (_) { }
  }
  function zuHeavyRef(d) {
    if (!heavySticky || !d || typeof d !== "object") return;
    var rows = [], i, row, ref, sid, cached, fresh = null, heard = null;
    if (d.session && typeof d.session === "object") rows.push(d.session);
    if (d.recent) for (i = 0; i < d.recent.length; i++) if (d.recent[i] && typeof d.recent[i] === "object") rows.push(d.recent[i]);
    for (i = 0; i < rows.length; i++) {
      row = rows[i];
      sid = row.sid;
      if (typeof sid !== "string" || !sid) continue;
      ref = row.heavy_ref;
      if (ref && typeof ref === "object" && typeof ref._ref === "string") {
        delete row.heavy_ref;   /* 标记不外泄给消费端 */
        cached = heavySticky[sid];
        if (ref._ref === "unchanged" && cached && cached.rev === ref.rev) {
          row.sub = cached.sub;
          row.agentUsage = cached.agentUsage;
        } else {
          /* 本帧的缺块先记在一旁：等旧记录过期、在途标复位之后再入表（同一帧里既有过期又有新缺块时，
           * 新缺块不能被还没复位的在途标吞掉） */
          if (!fresh) fresh = [];
          fresh.push(sid);
          FATAL.heavyRef = { t: Date.now(), miss: sid };
        }
      } else if (typeof row.heavy_rev === "string" && row.heavy_rev &&
                 (row.sub !== undefined || row.agentUsage !== undefined)) {
        cached = heavySticky[sid];
        if (!cached || cached.rev !== row.heavy_rev) {
          if (!cached) {
            var n = 0, k;
            for (k in heavySticky) n++;
            /* 有界：清空只影响能否还原（主进程那一帧照发 _ref，这里回发一次 need-full-snapshot 即重建） */
            if (n >= 128) {
              heavySticky = {};
              try { window.__zusageHeavySticky = heavySticky; } catch (_) { }
            }
          }
          cached = heavySticky[sid] = { rev: row.heavy_rev };
        }
        cached.sub = row.sub;
        cached.agentUsage = row.agentUsage;
        if (heavyRefMiss[sid]) delete heavyRefMiss[sid];
        if (!heard) heard = {};
        heard[sid] = true;   /* 本帧已拿到全量的会话不再入缺块表（同一会话在顶层与池内是两份拷贝时可能出现） */
      }
    }
    var pending = false, i2, missNow = Date.now();
    /* 旧记录到期即出表：在那之前在途的补推不会再来了（会话滚出池子 / 窗口转隐藏被跳过 / 补推丢失） */
    for (var key in heavyRefMiss) {
      if (!(missNow - heavyRefMiss[key] < HEAVY_MISS_TTL_MS)) delete heavyRefMiss[key];
    }
    for (key in heavyRefMiss) { pending = true; break; }
    if (!pending) heavyRefPending = false;   /* 表空即在途结束：之后的缺块重新回发 */
    if (fresh) {
      /* 只记首次缺块的时刻：同一个会话持续缺块满一个寿命就会重新回发 */
      for (i2 = 0; i2 < fresh.length; i2++) {
        if ((!heard || !heard[fresh[i2]]) && heavyRefMiss[fresh[i2]] === undefined) heavyRefMiss[fresh[i2]] = missNow;
      }
    }
    pending = false;
    for (key in heavyRefMiss) { pending = true; break; }
    if (!pending) return;
    if (!heavyRefPending) {
      heavyRefPending = true;
      if (typeof pluginRequest === "function") pluginRequest("need-full-snapshot", { field: "heavy", requestId: "zusage-" + MY_GEN + "-" + (++pluginRequestSeq) });
    }
  }
  /* v384：speed_days（全历史日桶）同款粘性——旧 Python/serve 重启窗口缺帧时兜底，
   * 语义与轮表粘性一致（历史统计分钟级陈旧可接受），下一帧成功即覆盖。逐帧独立
   * 捕获/回填（M3/S10：不挂在缺轮表分支，否则正常帧永不更新）。 */
  var lastSpeedDays = (typeof window !== "undefined" && window.__zusageSpdDaysSticky) || null;
  if (mobileMode) lastSpeedDays = null;
  /* 受管 worktree 会话事实：sid → {cwd, root, bucket, name, ref, sha}。
   * 快照桌面链字段，进程生命周期内不可变（cwd 创建后固定、ref/sha 落库后不变），不粘性回填——
   * 缺帧沿用自己的上一份；publishGitPaths/gitChipView 用 cwd 覆写 Git chip 的查询与显示路径。 */
  var lastWorktrees = (typeof window !== "undefined" && window.__zusageWorktrees) || null;
  if (mobileMode) lastWorktrees = null;
  /* v909 会话压缩边界表：{sid:[{op,ref,no,ts,...}]}。桌面快照给出最新及各窗口要求的会话，
   * 整表替换（含 sid:[] 撤销旧记录）；只有整帧缺字段时才沿用上一份。旧代无身份记录不展示。 */
  var lastCompactions = (typeof window !== "undefined" && window.__zusageCmpSticky) || null;
  if (mobileMode) lastCompactions = null;
  function renderAll(rebuildPanels) {
    if (rateTipFor) showRateTip(rateTipFor);
    for (var i = 0; i < instances.length; i++) {
      if (rebuildPanels) instances[i].rebuild();   // 语言切换等文案重建（各实例面板独立 DOM）
      if (state.data) instances[i].render(state.data);
    }
  }
  function setBarTheme(theme) {
    state.theme = theme === "pill" ? "pill" : theme === "compact" ? "compact" : "default";   // v146：+精简档
    lsSet(LS.theme, state.theme);
    for (var i = 0; i < instances.length; i++) instances[i].applyBarTheme();
  }
  /* v226 六格显示开关（本轮/会话累计/项目累计/工具调用/今日合计/子代理）全部关闭时自动转精简：
   * 边缘触发（只在「变得全关」那一拍切档，手动改回默认不立即翻回）；zusage3.autoCompact 记录
   * 来源主题（default|pill），重开任一格即恢复；用户在面板手动改档即清标记解除自动干预 */
  var SHOW_CELLS = ["turn", "win", "proj", "tools", "today", "sub"];
  function cellsAllOff() {
    for (var i = 0; i < SHOW_CELLS.length; i++) if (state.show[SHOW_CELLS[i]]) return false;
    return true;
  }
  function autoCompactOnShow(k, on) {
    if (SHOW_CELLS.indexOf(k) < 0) return;   // git/subRate 不在条面，不参与判定
    var from = ls(LS.autoCompact, "");
    if (!on && cellsAllOff() && (state.theme === "default" || state.theme === "pill")) {
      lsSet(LS.autoCompact, state.theme);
      setBarTheme("compact");
    } else if (on && state.theme === "compact" && (from === "default" || from === "pill")) {
      lsSet(LS.autoCompact, "");
      setBarTheme(from);   // 恢复进入精简前的样式（默认或药丸）
    } else if (on && from && state.theme !== "compact") {
      lsSet(LS.autoCompact, "");   // 残留标记防御清理（主题已被手动改走）
    }
  }
  /* v226 默认样式水平对齐：between 即基线 space-between（不挂类），start/end 挂类改分布 */
  function setBarJust(v) {
    state.barJust = v === "start" || v === "end" ? v : "between";
    lsSet(LS.barJust, state.barJust);
    for (var j = 0; j < instances.length; j++) instances[j].applyBarTheme();
  }
  /* v779（issue 903）输入框药丸布局三键统一入口：归一、定向持久化、全实例重挂。
   * kind：layout|divider|pillMode；⚙ 面板 change 委托与未来其他入口都走这里（唯一写入口）。 */
  function setCsPref(kind, v) {
    if (kind === "layout") {
      state.csLayout = zuCsLayoutNormalize(v);
      lsSet(LS.csLayout, state.csLayout);
    } else if (kind === "divider") {
      state.csDivider = zuCsDividerNormalize(v);
      lsSet(LS.csDivider, state.csDivider);
    } else if (kind === "pillMode") {
      state.csPillMode = zuCsPillModeNormalize(v);
      lsSet(LS.csPillMode, state.csPillMode);
    } else if (kind === "mergeSpeed") {
      state.csMergeSpeed = v === 1 || v === true || v === "1" ? 1 : 0;
      lsSet(LS.csMergeSpeed, state.csMergeSpeed);
    } else return;
    for (var c = 0; c < instances.length; c++) instances[c].applyBarTheme();
  }
  /* v779 胶囊分界锚：persist＋全实例「排序卡重建＋行布局即时重排」。锚变更不换挂载形态，
   * 不走 applyBarTheme（那会整条重挂闪一下）；实例侧 csRelayout 只重算 order/分界线与行折叠。 */
  function persistCsLayoutMarks() {
    lsSet(LS.csNativeAfter, state.csNativeAfter);
    lsSet(LS.csDivs, JSON.stringify(state.csDivs));
  }
  function setCsNativeAfter(v) {
    state.csNativeAfter = zuCsNativeAfterNormalize(v, state.barOrder);
    persistCsLayoutMarks();
    for (var n = 0; n < instances.length; n++) instances[n].csRelayout();
  }
  function setCsDivs(next) {
    state.csDivs = zuCsDivsNormalize(next, state.barOrder);
    persistCsLayoutMarks();
    for (var d = 0; d < instances.length; d++) instances[d].csRelayout();
  }
  /* v779 原生胶囊显隐：persist＋全实例重应用（与并入形态无关，实例侧 csNativeHideApply 无条件生效） */
  function persistCsNativeHide() { lsSet(LS.csNativeHide, JSON.stringify(state.csNativeHide)); }
  function setCsNativeHide(next) {
    state.csNativeHide = zuCsNativeHideNormalize(next);
    persistCsNativeHide();
    for (var h = 0; h < instances.length; h++) instances[h].csRelayout();
  }
  var remoteCache = {};
  var remoteTodayCache = {};
  /* 小容量缓存写入：超限按插入序淘汰最旧键（长会话/多目标防无界增长，2026-10-24 审计） */
  function capPut(map, key, val, cap) {
    map[key] = val;
    var ks = Object.keys(map);
    if (ks.length > cap) delete map[ks[0]];
  }
  /* v84（issue #30）：渲染端当下读到的主叶工作台归属（refreshWants 每轮刷新）。泵推送的
   * scope_bindings 取自上一轮收集，主叶身份刚切换/撤销时旧绑定可能随迟到的远端响应到达；
   * sessionFor 以此做守卫，不让旧代际绑定重新点亮远端视图。 */
  var mainScopeNow = { sid: "", identity: "" };
  /* 移动帧已经由中继按目标裁剪；不经桌面 scope/最近会话启发式再猜一次归属。 */
  function mobileContext(d, sid) {
    var m = d && d.mobile, out = { taskId: "", binding: "", scopeKind: "", state: "waiting", row: null };
    if (!m || typeof m !== "object" || Array.isArray(m)) return out;
    var id = /^[A-Za-z0-9_-]{1,128}$/;
    out.taskId = typeof m.taskId === "string" && id.test(m.taskId) ? m.taskId : "";
    out.binding = typeof m.binding === "string" && id.test(m.binding) ? m.binding : "";
    out.scopeKind = m.scopeKind === "local" || m.scopeKind === "remote" ? m.scopeKind : "";
    out.state = ["ready", "waiting", "unavailable", "upgrade"].indexOf(m.state) >= 0 ? m.state : "unavailable";
    /* 没有目标的旧帧只提供全局升级提示，没有可跨会话显示的数据。 */
    if (sid && sid !== out.taskId && !(out.state === "upgrade" && m.taskId === "")) {
      out.state = "waiting";
      return out;
    }
    if (out.state !== "ready") return out;
    var rows = d.recent, row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (d.error || !out.taskId || !out.binding || !out.scopeKind || d.mine !== out.taskId ||
        !d.session || d.session.sid !== out.taskId || !row || row.sid !== out.taskId ||
        row.workspace_identity !== undefined || row.remote_target !== undefined ||
        (out.scopeKind === "remote" ? row.remote !== true : !!row.remote) || row.remote_error || row.remote_missing) {
      out.state = "unavailable";
      return out;
    }
    out.row = row;
    return out;
  }
  function sessionFor(d, sid, pid) {
    var binding = d.scope_bindings || {};
    // 空 identity 是显式本地绑定；真实 pane 缺绑定时也不能继承同 sid 的远端。
    var identity = Object.prototype.hasOwnProperty.call(binding, pid) ? binding[pid]
      : (pid === "auto" && Object.prototype.hasOwnProperty.call(binding, sid) ? binding[sid] : "");
    var current;
    if (pid !== "auto") {
      current = window.__zusagePaneScopes && window.__zusagePaneScopes[pid];
      var instanceScope;
      for (var n = 0; n < instances.length; n++) {
        if (instances[n].pid !== pid || !instances[n].getScope) continue;
        var scope = instances[n].getScope();
        instanceScope = scope;
        current = scope || { sid: sid };
        break;
      }
      if (String(pid).indexOf("selection-side-chat:") === 0 &&
          (!instanceScope || instanceScope.sid !== sid || instanceScope.identity !== "" || instanceScope.remoteSessionId !== "")) return null;
      if (current) {
        /* issue #40：无桥的客户端 refreshWants 只写 {sid}（拿不到身份），泵对同一
         * pane 只能查本地；但只有本窗完全没有远端证据（remote_evidence === false）
         * 才按本地身份匹配，否则本地会话仍会被误杀或误亮。泵绑定非空（远端）而渲染
         * 端看不到身份时保持 fail-closed，不借同 sid 的本地快照。 */
        var hasIdentity = Object.prototype.hasOwnProperty.call(current, "identity");
        var currentIdentity = hasIdentity ? current.identity : "";
        if (current.sid !== sid || currentIdentity !== identity) return null;
        if (!hasIdentity && d.remote_evidence !== false) return null;
      }
    }
    if (!current && pid === "workspace-main" && typeof mainScopeNow !== "undefined" && mainScopeNow && mainScopeNow.known === false) return null;
    /* v84（issue #30）主叶迟到载荷守卫。typeof 兼容测试夹具按源码片段抽取运行（无模块级声明）：
     * 夹具里 mainScopeNow 由 refreshWants 赋值成为全局；生产环境恒有模块级声明。 */
    if (!current && pid === "workspace-main" && identity &&
        (typeof mainScopeNow === "undefined" || !mainScopeNow ||
         mainScopeNow.sid !== sid || mainScopeNow.identity !== identity)) identity = "";
    var recent = d.recent || [], found = null;
    for (var i = 0; i < recent.length; i++) {
      var r = recent[i];
      if (r.sid === sid && (r.workspace_identity || "") === identity) { found = r; break; }
    }
    if (!identity) return found;
    var target = found && found.remote_target || "";
    var key = JSON.stringify([sid, identity, target]);
    if (found && found.remote && !found.remote_error && !found.remote_missing) {
      if (target) {
        remoteCache[key] = found;   // 上限淘汰最旧键（切片测试纪律：本函数不自引用区间外符号）
        var rks = Object.keys(remoteCache);
        if (rks.length > 64) delete remoteCache[rks[0]];
      }
      return found;
    }
    // 只复用同目标的成功快照；identity 改指其它目标或目标未知时不能继承旧源数据。
    if (target && remoteCache[key]) return Object.assign({}, remoteCache[key], {
      remote_error: (found && found.remote_error) || "remote data unavailable; showing last successful snapshot",
      remote_missing: true, remote_stale: true,
    });
    return found || { sid: sid, workspace_identity: identity, remote: true, remote_missing: true };
  }
  /* v498 C 阶段：桌面帧级预处理——
   * speed_days/speed_history 粘性复用、按远端目标保存今日量、受管 worktree 与压缩边界表
   * 捕获。每次收到快照、分发给各实例之前执行一次（__zusageUpdate 唯一调用点），返回同一
   * 帧对象（原地增强，不复制）。手机实现由 loader 交付（20 分片 zuMobilePrepareFrame），
   * 走 __zusageUpdate 的移动分支。 */
  function zuDesktopPrepareFrame(d) {
    if (typeof zuHeavyRef === "function") zuHeavyRef(d);   // issue 1049：会话行的 heavy_ref 先还原成完整行
    if (typeof zuSnapRef === "function") zuSnapRef(d, false);   // Expand reference frames before updating the sticky data.
    /* v384（M3/S10 修复）：speed_days 粘性逐帧独立执行，不再挂在「缺轮表」分支——
     * 正常帧恒有 speed_history，原位会让捕获/回填在主路径死代码化（speed_days 单独
     * 瞬时失败时既不回填也不更新）。语义：新帧有 days 即捕获+写 window；缺 days
     * （None）回填粘性；days 在场但空/畸形不粘不回填（与轮表空帧不粘同口径）。 */
    if (d.speed_days && d.speed_days.days && d.speed_days.days.length) {
      lastSpeedDays = d.speed_days;
      try { window.__zusageSpdDaysSticky = lastSpeedDays; } catch (_) { }
    } else if (!d.speed_days && typeof lastSpeedDays !== "undefined" && lastSpeedDays) {
      d.speed_days = lastSpeedDays;
    }
    /* v255：粘性统一轮表。常驻 serve 重启/空闲回收时主进程会回退到一次性 json，
     * 那一帧可能缺 speed_history；沿用本代最近一份有界轮表，速度 Tooltip 不再
     * 在 V2 与旧版整卡之间闪回。首帧尚无轮表（旧 Python/查询失败）才回退旧布局。 */
    if (d.speed_history && d.speed_history.turns && d.speed_history.turns.length) {
      lastSpeedHistory = d.speed_history;
      try { window.__zusageSpdSticky = lastSpeedHistory; } catch (_) { }
      /* v257 帧级诊断 + v384 sd 分量：has/sticky/turns=轮表链，sd=本帧（含粘性回填后）
       * speed_days 在场与否——M3/S10 修复前该链无诊断分量，分支错位不可见。 */
      FATAL.spdFrame = { t: Date.now(), has: 1, sticky: 0, turns: d.speed_history.turns.length,
        sd: d.speed_days ? 1 : 0 };
    } else {
      var stickyHit = !d.speed_history && typeof lastSpeedHistory !== "undefined" && lastSpeedHistory;
      if (stickyHit) d.speed_history = lastSpeedHistory;
      /* v257 帧级诊断：缺字段/None 帧记 0，粘性补帧记 1——再出现象时 diag 直接可定位是
       * 数据链缺帧还是粘性未建立，不再靠截图反推。原地更新不替换对象（FATAL 共享引用）。 */
      FATAL.spdFrame = { t: Date.now(), has: 0, sticky: stickyHit ? 1 : 0, turns: 0,
        sd: d.speed_days ? 1 : 0 };
    }
    if (d.remote_today) for (var key in d.remote_today) {
      if (d.remote_today[key] && typeof d.remote_today[key] === "object") {
        remoteTodayCache[key] = d.remote_today[key];
        var tks = Object.keys(remoteTodayCache);
        if (tks.length > 64) delete remoteTodayCache[tks[0]];
      }
    }
    /* 受管 worktree 事实：先于尾部 render 循环捕获，同帧
     * refreshWants → publishGitPaths 即可用新映射覆写 Git chip 查询路径；缺帧沿用上一份。 */
    if (d.worktrees && typeof d.worktrees === "object") {
      lastWorktrees = d.worktrees;
      try { window.__zusageWorktrees = d.worktrees; } catch (_) { }
    }
    /* v421 压缩边界表：同 worktrees 捕获位（尾部 render 循环之前），标注函数直接读
     * lastCompactions，不要求每帧都在场。 */
    if (d.compactions && typeof d.compactions === "object") {
      lastCompactions = d.compactions;
      try { window.__zusageCmpSticky = lastCompactions; } catch (_) { }
    }
    return d;
  }
  window.__zusageUpdate = function (d) {
    var isMobile = typeof mobileMode !== "undefined" && mobileMode;
    if (stale() || !d || (d.error && !isMobile)) return;
    /* v498 C 阶段：帧级预处理收敛到平台 prepareFrame（每次收到快照、分发给各实例之前）。
     * 桌面调本端实现（粘性与今日量缓存）；手机调 loader 交付实现（交付前复检），返回假值
     * =本端判定不可分发，本次终止。平台实现缺席（A 阶段 fail-closed）时帧原样分发，render
     * 保留等待态。 */
    if (isMobile) {
      if (zuPlat && typeof zuPlat.prepareFrame === "function") {
        var pf = zuPlat.prepareFrame(d);
        if (!pf) return;
        d = pf;
      }
      /* 移动帧按 target/binding/scopeKind 隔离：换目标时清远端缓存，不复用上一目标的快照。
       * 轮表在移动启动时已置空且移动路径不会写入（setter 受 !isMobile 守卫），无需逐帧清。 */
      var mc = mobileContext(d, ""), keyMobile = JSON.stringify([mc.taskId, mc.binding, mc.scopeKind]);
      if (keyMobile !== mobileBinding) {
        mobileBinding = keyMobile;
        Object.keys(remoteCache).forEach(function (k) { delete remoteCache[k]; });
        Object.keys(remoteTodayCache).forEach(function (k) { delete remoteTodayCache[k]; });
      }
      FATAL.spdFrame = { t: Date.now(), has: mc.row && d.speed_history ? 1 : 0, sticky: 0, turns: 0 };
    } else {
      d = zuDesktopPrepareFrame(d);
      if (!d) return;
    }
    state.data = d;
    /* v804 限额恢复自动续跑的事件唤醒：额度窗口签名变化即复查早发（05 分片 zuQarFrameWake，缺席安全）。 */
    try { if (typeof zuQarFrameWake === "function") zuQarFrameWake(); } catch (e) { }
    for (var i = 0; i < instances.length; i++) {
      try { instances[i].render(d); } catch (e) { FATAL.updateErr = String((e && e.stack) || e); }
    }
  };
  window.__zusageSysmon = function (frame) {
    /* v356 系统状态帧入口（主进程 sysmon-client 推送，pushOnce 同款信任门）：更新共享帧 +
     * 逐实例原地刷新格面/tooltip（不整条 render，5s 节奏远轻于泵帧）。旧冷主进程不推帧：
     * 格渲染 loading 态（—），无轮询无报错，字段缺失是常态不是错误。 */
    if (stale() || !frame || typeof frame !== "object" || !frame.cpu || !frame.mem || !frame.disk) return;
    sysFrame = frame;
    sysSevSnapshot = sysSeveritySmoothed(state.sysmonCfg, frame);   // 每采样拍推进一次防抖（消费端只读快照）
    if (typeof sysmonScheduleExpiry === "function") sysmonScheduleExpiry();
    var f = FATAL.sysFrame || (FATAL.sysFrame = { t: 0, has: 0, want: 0 });
    f.t = Date.now();
    f.has = 1;
    f.want = (typeof sysmonSubSent === "string" && sysmonSubSent.charAt(0) === "1") ? 1 : 0;   // v356 review：want 分量写实（订阅意愿签名首位）
    for (var i = 0; i < instances.length; i++) {
      try { if (instances[i].sysmonTick) instances[i].sysmonTick(); } catch (e) { FATAL.sysTickErr = String((e && e.stack) || e); }
    }
    if (typeof zuRcOnFrame === "function") zuRcOnFrame(frame);   // v500：资源中心 V2 入库（自带守卫与异常隔离）
  };
  window.__zusagePluginRequests = [];
  for (var ci = 0; Array.isArray(prevRequests) && ci < prevRequests.length; ci++) {
    var prevReq = prevRequests[ci];
    /* 取消类动作必须跨代保留：旧代 dispose 发出的取消若被新代丢弃，主进程在途请求会跑到自然结算 */
    if (prevReq && (prevReq.action === "prompt-enhance-cancel" || prevReq.action === "prompt-suggest-cancel") && typeof prevReq.requestId === "string") {
      window.__zusagePluginRequests.push(prevReq);
    }
  }
  if (window.__zusagePluginRequests.length) setTimeout(zuRequestSignal, 0);   // 跨代带过来的取消请求：新代一启动就请主进程来取
  var pluginRequestSeq = 0, pluginRequestCallbacks = {};
  /* v536：账号管家的回调用独立的代际内回调表——胶囊在外层 IIFE、设置页在实例闭包，
   * 同一序号空间取号所以两边 ID 不会撞；表随代销毁，上一代在途的 account-hub-* 请求不带入新代重发
   * （旧回调引用的是已销毁代的界面，回执到了只会去动已摘掉的节点）。新代自己重新取帧。 */
  var accountHubCallbacks = {};
  window.__zuAhRequest = pluginRequest;
  /* 3.0：请求通道事件驱动——入队即通知主进程立即来取（主进程只认这一条固定的控制台标记），不等它的 1 秒节拍；同一同步段里
   * 入队的多条在微任务里合成一条通知。console.debug 是浏览器控制台默认级别不显示的那一档。Node 里 console.debug 与 console.log
   * 是同一个函数（测试沙箱把 Node 的 console 交给页面）：这种环境不发，免得把标记打进输出；没有 console.debug 或没有微任务的
   * 环境同样静默跳过。主进程的节拍照旧兜底。 */
  var zuRequestSignalPending = false;
  function zuRequestSignal() {
    if (zuRequestSignalPending) return;
    var hasBrowserConsole = false;
    try { hasBrowserConsole = typeof console !== "undefined" && !!console && typeof console.debug === "function" && console.debug !== console.log; } catch (e) { hasBrowserConsole = false; }
    if (!hasBrowserConsole) return;
    zuRequestSignalPending = true;
    var fire = function () {
      zuRequestSignalPending = false;
      try { console.debug("__zusage_req__"); } catch (e) { }
    };
    var micro = null;
    try { micro = typeof Promise === "function" && Promise.resolve ? Promise.resolve() : null; } catch (e) { micro = null; }
    if (micro && typeof micro.then === "function") micro.then(fire); else fire();
  }
  function pluginRequest(action, extra, done) {
    /* fail-closed：未启用（含恢复支持但专属键未清的待解锁态）前禁止入队；用户在设置页勾选开启主开关
     * 时会先调 zuFeatureClearHidden(id) 再调 pluginRequest，此后立即放行（v545 审查修复）。 */
    if (typeof action === "string" && /^quota(?:-|$)/.test(action) && !zuFeatureEnabled("planQuota")) return "";
    if (["auto", "restart-notice", "check", "update", "relaunch", "release-notes", "release-notes-list"].indexOf(action) >= 0 &&
        !zuFeatureEnabled("pluginUpdates")) return "";
    if (typeof action === "string" && /^(?:suggest$|suggest-context-consent$|prompt-suggest$|enhance|prompt-enhance|enhance-history|enhance-provider|model-pull-)/.test(action) &&
        !zuFeatureEnabled("promptEnhance")) return "";
    if (action === "open-ext-view" && !zuFeatureEnabled("nativeContext")) return "";
    if ((action === "autocompact-patch" || action === "autocompact-config") && !zuFeatureEnabled("autoCompactThreshold")) return "";
    if (action === "rate-line" && !zuFeatureEnabled("turnStatsLine")) return "";
    if (action === "mobile-relay" && !zuFeatureEnabled("manageRelayPush")) return "";
    if (typeof action === "string" && (action === "sysmon-refresh" || /^resmon-/.test(action)) && typeof supportsFeature === "function" && !supportsFeature("systemStatus")) return "";
    var o = { action: action };
    if (extra !== undefined) {
      if (extra && typeof extra === "object") Object.assign(o, extra);
      else o.enabled = extra;
    }
    if (typeof done === "function") {
      var callbacks = /^account-hub-/.test(action) ? accountHubCallbacks : pluginRequestCallbacks;
      var pending = Object.keys(callbacks);
      if (pending.length >= 32) delete callbacks[pending[0]];
      o.requestId = "zusage-" + MY_GEN + "-" + (++pluginRequestSeq);
      callbacks[o.requestId] = done;
    }
    window.__zusagePluginRequests.push(o);
    zuRequestSignal();
    return o.requestId || "";
  }
  function requestHostAction(feature, action, args, done) {
    var allowed = !mobileMode && feature === "nativeContext" && action === "open-ext-view";
    if (!allowed || !zuFeatureEnabled(feature)) {
      if (typeof done === "function") done({ ok: false, kind: "unsupported" });
      return "";
    }
    return pluginRequest(action, args, done);
  }
  if (typeof supportsFeature === "function" && !supportsFeature("systemStatus")) sysmonWantRecalc();
  function forgetPluginRequest(id) { if (id) { delete pluginRequestCallbacks[id]; delete accountHubCallbacks[id]; } }
  window.__zusagePluginResult = function (result) {
    if (!result || typeof result.id !== "string") return;
    var done = pluginRequestCallbacks[result.id] || accountHubCallbacks[result.id];
    if (!done) return;
    /* T021（契约 §3.4）：同一 requestId 的 done 可能被多次调用——先 accepted（受理在途，仅文件落地），
     * 后 opened／错误终态。仅「受理在途」保留回调等终态；其余一律删除后调用。不带 phase 的既有动作
     * （单回执即终态）与本表改前的「删除后调用」逐字同行为。 */
    if (!(result.ok === true && result.phase === "accepted")) {
      delete pluginRequestCallbacks[result.id];
      delete accountHubCallbacks[result.id];
    }
    try { done(result); } catch (e) { FATAL.pluginResultErr = "result handler failed"; }
  };
  /* ==================== T025 社区偏好投影（specs/community-bridge-contract.md §5.3/§5.4） ====================
   * 持久槽 state.communityPref（模块级，不进 __zusagePluginState 的整帧替换流）：{sidebarVisible:boolean,
   * revision:非负安全整数}。三路来源统一按「只接受严格更高 revision」合并（低/同 revision＝过期通知，
   * 一律忽略；CAS 冲突由扩展侧裁决，Overlay 只认 revision）：
   * ① 业务域分帧 s.community（01 分片 __zusagePluginUpdate 消费，与 marketSettings 同一推送面）；
   * ② 实例首次就绪时槽空则只读一次 market-config-get（12 分片接线；旧主进程回包无该键 → 保持隐藏，
   *    不重试、不轮询——「晚启动窗口」由分帧与既有节拍跟进）；
   * ③ 热更换代：从上一代留在 window.__zusagePluginState 的投影按形状收敛种子（块尾启动段），导航不闪隐。
   * 整帧（主进程构建，从不带 community 键）是整帧替换语义，任何一次整帧推送都会把
   * window.__zusagePluginState.community 冲掉——01 分片在替换前把槽值回填进替换帧，保证投影恒等于
   * 持久槽（T026 门控 zuCommunityNavEnabled、T027 挂载照常读）。槽真实变化经 01 分片的整帧 diff
   * 触发 instances syncUpdate（T027 在那里挂导航）。零新增定时器、零监听、不读磁盘。 */
  function zuCommunityPrefMerge(pref) {
    if (!pref || typeof pref !== "object" || Array.isArray(pref) || typeof pref.sidebarVisible !== "boolean") return false;
    var rev = pref.revision;
    if (typeof rev !== "number" || !isFinite(rev) || rev !== Math.floor(rev) || rev < 0 || rev > Number.MAX_SAFE_INTEGER) return false;
    /* T066 未读位：帧里 unread===true 才真（缺省／false／非布尔一律假——键省略＝无未读或功能关）。 */
    var unread = pref.unread === true;
    if (state.communityPref) {
      if (rev < state.communityPref.revision) return false;   /* 低 revision：整帧过期，未读位一并忽略 */
      if (rev === state.communityPref.revision) {
        /* 同 revision：偏好布尔不可能变（CAS 保证变更必递增 revision），唯一合法差异是未读位——
         * 未读变化不递增 revision（revision 只属偏好文件），扩展重写 ext-status 后同 revision 再推；
         * 整帧回填两键不变会让帧 diff 判等早退，所以这里直接通知实例（sync 幂等，重复通知无害）。 */
        if (unread === (state.communityUnread === true)) return false;   /* 同 revision 且未读无变化：过期通知 */
        state.communityUnread = unread;
        zuCmtyUnreadNotifyInstances();
        return true;
      }
    }
    state.communityPref = { sidebarVisible: pref.sidebarVisible, revision: rev };
    var unreadChanged = unread !== (state.communityUnread === true);
    state.communityUnread = unread;
    if (unreadChanged) zuCmtyUnreadNotifyInstances();   /* 更高 revision 且未读位翻转：帧 diff 可能判等（回填两键不变），直达通知补一拍 */
    return true;
  }
  /* T066：未读位变化直达实例通知（回填不含未读键，帧 diff 看不见它；sync 幂等）。 */
  function zuCmtyUnreadNotifyInstances() {
    if (typeof instances === "undefined" || !instances) return;
    for (var i = 0; i < instances.length; i++) { try { if (instances[i] && typeof instances[i].syncUpdate === "function") instances[i].syncUpdate(); } catch (eCmtyUnreadSync) { } }
  }
  var zuCmtyPrefBooted = false;
  function zuCommunityPrefBootOnce() {
    /* 每代至多一次：槽已被分帧/种子填充时直接跳过（§5.4「若槽为空」）；发出后无论回包好坏不再重发。 */
    if (zuCmtyPrefBooted || state.communityPref) return;
    zuCmtyPrefBooted = true;
    if (typeof pluginRequest !== "function") return;
    pluginRequest("market-config-get", {}, function (res) {
      if (stale()) return;
      if (!res || res.ok !== true || !res.community || typeof res.community !== "object" || Array.isArray(res.community)) return;
      /* R1（T066 修复轮）：启动只读在途窗口里可能有分帧先并入槽（含同 revision 的未读翻转）。同 revision
       * 下偏好布尔不可能变（CAS 保证变更必递增 revision），回包只是发出时刻的旧快照——槽已同 revision
       * 就跳过合并，不让迟到回包把已并入的未读位打回假（假阴性、下一次未读变化自愈的窗口）；
       * 更高 revision 照常并入（回包可能是更新的偏好写，未读位随帧），低 revision 由合并规则整帧丢弃。 */
      if (state.communityPref && state.communityPref.revision === res.community.revision) return;
      if (!zuCommunityPrefMerge(res.community)) return;
      /* 启动只读不经过帧通道：槽进投影与实例通知都就地补一步，导航立即可见（不变式同回填：投影=槽）。 */
      if (typeof window !== "undefined" && window.__zusagePluginState && typeof window.__zusagePluginState === "object" && !Array.isArray(window.__zusagePluginState)) {
        window.__zusagePluginState.community = { sidebarVisible: state.communityPref.sidebarVisible, revision: state.communityPref.revision };
      }
      if (typeof instances !== "undefined" && instances) {
        for (var i = 0; i < instances.length; i++) { try { if (instances[i] && typeof instances[i].syncUpdate === "function") instances[i].syncUpdate(); } catch (eCmtyBootSync) { } }
      }
    });
  }
  /* 热更换代种子：上一代投影里的 community 按形状严格收敛进槽（同窗同源；低 revision 帧照常被合并规则
   * 淘汰），换代后槽非空则 12 分片的启动只读自然跳过，导航入口不闪隐到回包到达。 */
  if (typeof state !== "undefined" && state.communityPref === null && typeof window !== "undefined" && window.__zusagePluginState &&
      window.__zusagePluginState.community && typeof window.__zusagePluginState.community === "object") {
    try { zuCommunityPrefMerge(window.__zusagePluginState.community); } catch (eCmtySeed) { }
  }   /* T025 块尾（00 分片终） */
