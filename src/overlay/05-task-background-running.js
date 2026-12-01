  /* ---------- v515 任务侧栏「后台运行中」动态标识（specs/task-background-running-badge.md） ----------
   * 宿主任务侧栏里，任务本体已停（会话阶段不是 running / prewarming，行首不转圈）但后台仍有工作
   * 在跑时，在行首状态图标槽里显示一枚绿色呼吸圆点——与宿主自己的运行中转圈同一个槽位（v515 用户
   * 规格：位置要与默认 loading 保持一致；v512 首版挂在标题文字左侧），形态用圆点与宿主的开口圆弧
   * 区分（v521，issue #578：v512–v520 的宿主同款旋转环与宿主加载转圈同槽同尺寸同动画，dev server
   * 等常驻后台命令期间被误读为「会话项一直转圈等待」）。判定直接读宿主
   * 事实：任务对象上的 __zcodeSessionActivity.hasBackgroundWork（引擎侧 = backgroundWorks 里任一条
   * status 为 running，kind 闭集 bash | subagent | workflow），与宿主「活跃中」分组、主进程活跃会话数
   * 同一口径；它是任务 props、覆盖侧栏全部会话，不限当前分栏（桥快照 backgroundWorks 只覆盖当前分栏）。
   * 任务对象经标题元素（[data-task-title-marquee-track] 的父元素）沿 React fiber 上溯取
   * memoizedProps.task（真机 4.0.0 实测 22 层，上限 48 同 05-project-open-folder）。本体运行中 / 预热中、
   * 行首显示错误点或未读点时不叠加（槽里已有宿主自己的指示）。取不到任务对象 / 行首槽 / 宿主改版
   * 一律不显示（fail-closed）。
   * 挂载点：行根 li[data-task-item-key] 的首子元素（图标位容器，宿主给 relative）的首个子元素
   * span[aria-hidden]——宿主的条件单子元素（转圈 svg / 状态点 / 无）。标识挂在该 span 内部末尾并绝对
   * 定位居中于图标位容器：槽的显隐（置顶悬停 hidden、移动端活跃 invisible）随宿主走，React 对其条件
   * 子元素的增删不碰手动节点（children 为单元素时末尾手动节点不进 diff），位置与显隐因此和默认
   * loading 完全同源。标识按「标题 → 标识」归属记录管理；不再属于任何在册标题的标识（宿主重挂载、
   * 被挪走、上一代残留）按孤儿摘除。
   * 对账：启动首拍 + setTimeout 自续约 1200ms（结算即清句柄并 unref，隐藏窗口只续约不干活，切回
   * 可见后最迟一个周期内自然对齐）。不登记 onVisibilityResume 补拍——补拍登记表是四个模块级单槽的
   * 防惊群预算（tests/overlay-visibility-throttle 守护），本对账不需要即时补拍；1200ms 也避开心跳
   * 慢档的 1000ms（心跳用例按毫秒值认领定时器）。周期拍不可省：后台工作结束时侧栏 DOM 可以完全
   * 不变。成本真机实测 0.024ms/拍（4732 节点、11 行）。
   * 本分片顶层零副作用（与 00-ui-a 同纪律）：由 spawnInstance 末尾幂等启动，切片沙箱求值到本段
   * 不产生定时器与 DOM。移动远控模式无宿主侧栏，启动即退。inject-main、快照协议、Python 零改动。 */
  var ZU_TBR_ATTR = "data-zusage-bg-running";
  var ZU_TBR_TRACK = "data-task-title-marquee-track";
  var ZU_TBR_ROW = "[data-task-item-key]";
  var ZU_TBR_INTERVAL_MS = 1200;
  var ZU_TBR_MAX_HOPS = 48;
  /* 行首图标位容器（宿主给 relative，size-4 = 16px）内绝对定位居中一枚 8px 实心圆点、呼吸脉冲。
   * 形态不用宿主「运行中」同款旋转环（v512–v520，issue #578 实证同槽同尺寸同旋转会被误读为加载）。
   * 颜色读设计系统 Token：绿色（--zu-ui-c-success 映射宿主 --color-success，与宿主任务行里「活跃」类
   * 标记同用成功色；2026-11-30 用户指定绿色，取代首版的淡灰；.zu-tbr 登记在 ZU_UI_ROOTS）；
   * Token 样式表缺席时回退宿主变量再回退继承 */
  var ZU_TBR_STYLE =
    ".zu-tbr{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;" +
    "width:16px;height:16px;pointer-events:none;" +
    "color:var(--zu-ui-c-success,var(--color-success,inherit))}" +
    ".zu-tbr .zu-tbr-dot{width:8px;height:8px;border-radius:50%;background:currentColor;" +
    "animation:zuTbrPulse 1.2s ease-in-out infinite}" +
    "@keyframes zuTbrPulse{0%,100%{opacity:1}50%{opacity:.35}}" +
    "@media (prefers-reduced-motion:reduce){.zu-tbr .zu-tbr-dot{animation:none}}";
  var zuTbrTimer = 0, zuTbrStyleEl = null;
  function zuTbrFails() {
    FATAL.tbrErr = (FATAL.tbrErr || 0) + 1;
  }
  function zuTbrFiberOf(el) {
    try {
      var ks = Object.keys(el);
      for (var i = 0; i < ks.length; i++) {
        if (ks[i].indexOf("__reactFiber$") === 0) return el[ks[i]];
      }
    } catch (e) { }
    return null;
  }
  /* v523 显示开关（issue #587）：state.taskBgBadge 未定义（切片沙箱/旧代 state）时按缺省开处理；
   * 仅显式 0 关闭。关闭时 zuTbrSync 不新建标识，仍按孤儿清理摘除存量——不特判返回，让开关翻转
   * 走同一条对账路径（tick 隐藏门、代际归属与样式表注入都不受影响）。 */
  function zuTbrEnabled() {
    try {
      return !(typeof state === "object" && state && state.taskBgBadge === 0);
    } catch (e) { return true; }
  }
  /* 标题元素 → 1=本体已停而后台仍有工作；0=不显示（含取不到任务对象，fail-closed） */
  function zuTbrWantOf(title) {
    try {
      var f = zuTbrFiberOf(title);
      for (var i = 0; f && i < ZU_TBR_MAX_HOPS; i++, f = f.return) {
        var p = f.memoizedProps;
        if (!p || typeof p !== "object") continue;
        var t = p.task;
        if (!t || typeof t !== "object" || typeof t.taskId !== "string") continue;
        var a = t.__zcodeSessionActivity;
        if (!a || a.hasBackgroundWork !== true) return 0;
        /* 本体在跑 / 预热、行首显示错误点或未读点时，槽里已有宿主自己的指示：不叠加（同宿主 umt 的分支次序） */
        if (a.phase === "running" || a.phase === "prewarming" || a.phase === "error") return 0;
        return (typeof t.unreadAt === "number") ? 0 : 1;
      }
    } catch (e) { }
    return 0;
  }
  /* 标题元素 → 行首状态槽（宿主放运行中转圈 / 状态点的 span[aria-hidden]）；结构对不上返回 null */
  function zuTbrSlotOf(title) {
    try {
      var row = title.closest ? title.closest(ZU_TBR_ROW) : null;
      var box = row ? row.firstElementChild : null;
      var slot = box ? box.firstElementChild : null;
      return (slot && slot.getAttribute("aria-hidden") === "true") ? slot : null;
    } catch (e) { return null; }
  }
  function zuTbrBuild() {
    var el = document.createElement("span");
    el.className = "zu-tbr";
    el.setAttribute(ZU_TBR_ATTR, "1");
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", L("后台任务运行中", "Background tasks running"));
    el.setAttribute("data-zusage-tbr-gen", String(MY_GEN));   // 代际归属：晚到的旧代 dispose 不摘本代的标识
    el.innerHTML = '<span class="zu-tbr-dot"></span>';   // 纯 CSS 圆点（字面量，无用户输入）；v521 起 8px 呼吸点
    return el;
  }
  /* 标题元素 → 归属它的标识（WeakMap：标题被宿主丢弃时记录随之回收）。复用与孤儿都以这份归属记录
   * 为准，不按「容器里第一个标题」猜——同一容器出现多个标题时按容器猜会让标识互相错位、每拍多插
   * 一枚（审查路 1 指出，推演属实）。 */
  var zuTbrOwner = (typeof WeakMap === "function") ? new WeakMap() : null;
  function zuTbrSync() {
    if (stale()) return;
    try {
      /* 以标题元素为准（每标题至多一枚） */
      var tracks = document.querySelectorAll("[" + ZU_TBR_TRACK + "]"), live = [], i, title, slot, mark;
      var enabled = zuTbrEnabled();
      for (i = 0; i < tracks.length; i++) {
        title = tracks[i].parentElement;
        if (!title) continue;   // 已脱离文档的标题 closest 不到行根、取不到槽，自然走不显示分支
        slot = zuTbrSlotOf(title);
        mark = zuTbrOwner ? zuTbrOwner.get(title) : null;
        if (mark && mark.parentNode !== slot) mark = null;   // 归属记录失效：宿主重挂载了行，或标识被挪走
        if (!(enabled && slot && zuTbrWantOf(title) === 1)) {
          if (zuTbrOwner) zuTbrOwner.delete(title);
          continue;   // 归属它的标识（若在）交给下方的孤儿清理摘除
        }
        if (!mark) {
          mark = zuTbrBuild();
          slot.appendChild(mark);   // 槽内末尾：宿主自己的 svg 是 React 的条件单子元素，手动节点不进 diff
          if (zuTbrOwner) zuTbrOwner.set(title, mark);
        }
        live.push(mark);
      }
      /* 孤儿：不属于任何在册标题的标识（宿主重挂载、被挪走、上一代残留）；集合是快照 */
      var marks = document.querySelectorAll("[" + ZU_TBR_ATTR + "]");
      for (i = 0; i < marks.length; i++) if (live.indexOf(marks[i]) < 0) marks[i].remove();
    } catch (e) { zuTbrFails(); }
  }
  /* 自续约对账拍：结算即清句柄；stale（换代）则链到此为止；隐藏窗口只续约不干活（规则 21 同款门控）。
   * unref 让测试进程与非浏览器宿主不被这条链挂住。 */
  function zuTbrTick() {
    zuTbrTimer = 0;
    if (stale()) return;
    if (!zuDocHidden()) zuTbrSync();
    zuTbrArm();
  }
  function zuTbrArm() {
    if (zuTbrTimer || typeof setTimeout !== "function") return;
    zuTbrTimer = setTimeout(zuTbrTick, ZU_TBR_INTERVAL_MS);
    if (zuTbrTimer && typeof zuTbrTimer.unref === "function") zuTbrTimer.unref();
  }
  function zuTbrStop() {
    if (zuTbrTimer) { try { clearTimeout(zuTbrTimer); } catch (e) { } }
    zuTbrTimer = 0;
  }
  /* 样式表按代际归属（与 Token 样式表「每 document 每代一份」同纪律）：节点上记 MY_GEN，新代启动遇到
   * 上一代残留就换出自己的；dispose 只摘本代的——热重载时旧代清理若晚于新代启动，不会摘掉新代正在
   * 用的一份（审查路 1 指出的理论序）。Token 缺席期回退宿主变量，样式表本身每代内容相同。 */
  function zuTbrEnsureStyle() {
    var st = document.querySelector("style.zu-tbr-style");
    if (st && st.getAttribute("data-zusage-tbr-gen") !== String(MY_GEN)) { st.remove(); st = null; }
    if (!st) {
      st = document.createElement("style");
      st.className = "zu-tbr-style";
      st.setAttribute("data-zusage-tbr-gen", String(MY_GEN));
      st.textContent = ZU_TBR_STYLE;
      (document.head || document.documentElement).appendChild(st);
    }
    zuTbrStyleEl = st;
  }
  function zuTbrDispose() {
    zuTbrStop();
    try {
      var ms = document.querySelectorAll("[" + ZU_TBR_ATTR + "]"), i;
      for (i = 0; i < ms.length; i++) {   // 只摘本代的标识（节点上同样记着代际）
        if (ms[i].getAttribute("data-zusage-tbr-gen") === String(MY_GEN)) ms[i].remove();
      }
    } catch (e) { }
    try {
      /* zuTbrEnsureStyle 只认本代创建的节点，zuTbrStyleEl 因此只指向本代的样式表，摘除无需再校验代际 */
      if (zuTbrStyleEl && zuTbrStyleEl.parentNode) zuTbrStyleEl.parentNode.removeChild(zuTbrStyleEl);
    } catch (e) { }
    zuTbrStyleEl = null;
  }
  /* 启动（spawnInstance 末尾调用，每个实例创建一次，全部步骤幂等） */
  function zuTbrBoot() {
    if (mobileMode) return;   // 远控页面没有宿主任务侧栏
    try { zuTbrEnsureStyle(); } catch (e) { zuTbrFails(); }
    zuTbrSync();   // 首拍：热重载重注入后立即补一次
    zuTbrArm();
  }
