  /* ---------- 左栏「市场行情」入口（渲染端注入） ----------
   * 宿主 nav.primary 每插件限 1 条（4.1.2 asar 插槽目录 maxItemsPerPlugin:1），已被「上下文洞察」
   * 占用；清单侧 market 只声明在 sidePane.launcher（宿主 i18n 口径：该插槽入口在侧边面板）。
   * 本分片在左侧主导航把一枚同外观按钮注到 nav-primary-slot-item（上下文洞察）之后：克隆锚点
   * 按钮只借类名/结构与悬停态，剥宿主身份属性（data-testid / data-extension-* / id，防宿主
   * 选择器/集合误认，v486 同款纪律），图标 zuIcon("activity")（清单声明的 lucide 名，ZU_ICONS
   * 现有条目）、文案 L()、代际属性随节点（热重载旧代残留可识别替换）。
   * 点击 v681 直开优先：fiber 上溯找宿主 onOpenTab 直接递 extension-view 标签描述符（11 分片上下文
   * 明细同款、产线验证过）——文件链（主进程 1s 取队拍→写 ext-open-request→扩展→宿主）固定成本约 2s，
   * 用户实测「点开 2 秒才出现容器」；找不到 onOpenTab 才回退行情芯片同款通道
   * requestHostAction("nativeContext","open-ext-view",{viewId:"market"})，壳缺席记 FATAL 不抛。
   * 门控=state.marketSettings.config 的 market_enabled && market_nav_enabled（与行情扩展
   * applySlotVisibility 同口径）；渲染端尚无配置数据（未收到 get/推送）按清单默认显示。
   * 远控页（mobileMode）无宿主侧栏：boot 早退、sync 摘除本代节点。
   * 节点是宿主 React DOM 内的手动节点（React 不清理非自建节点）：对账拍 1200ms
   * （05-sidebar-archive-button 同拍长：setTimeout 自续约+unref，隐藏窗口只续约不干活）+ body
   * 直属子节点 MutationObserver + rAF 去抖（侧栏折叠/重挂载走 body 层）双路幂等 sync；找不到
   * 锚点不注入并摘本代残留（fail-closed，位置语义优先），位置漂移自愈（重排后挪回锚点后）。
   * 顶层零副作用，zuMktNavBoot 由 spawnInstance 末尾幂等启动（zuArchBoot 同位）；
   * disposeOverlay 摘观察器、对账拍与本代节点。inject-main、快照协议、Python 零改动。 */
  var ZU_MKT_NAV_ATTR = "data-zusage-market-nav";
  var ZU_MKT_NAV_GEN_ATTR = "data-zusage-market-nav-gen";
  var ZU_MKT_NAV_ANCHOR_SEL = '[data-testid="nav-primary-slot-item"]';
  var ZU_MKT_NAV_INTERVAL_MS = 1200;
  var ZU_MKT_NAV_STRIP = ["data-testid", "data-extension-item", "data-extension-target", "data-extension-host-stopped", "data-extension-badge", "id"];
  var zuMktNavTimer = 0;
  var zuMktNavRaf = 0;
  var zuMktNavObserver = null;
  function zuMktNavFails() {
    var f = FATAL.marketNavErr || (FATAL.marketNavErr = { n: 0 });
    f.n++;
  }
  function zuMktNavLabel() {
    return L("市场行情", "Market");
  }
  /* 显示门控：与行情扩展 applySlotVisibility 同口径（总开＋侧栏开关都开才显示）；
   * 渲染端拿不到配置对象按清单默认显示。 */
  function zuMktNavWanted() {
    var c = (typeof state !== "undefined" && state && state.marketSettings && state.marketSettings.config) || null;
    if (!c || typeof c !== "object") return true;
    return c.market_enabled !== false && c.market_nav_enabled !== false;
  }
  /* v681/v682 直开优先：文件链（主进程 1s 取队拍→写 ext-open-request→扩展→宿主）固定成本约 2s＝用户实测
   * 「点开 2 秒才出现容器」。渲染端 fiber 上溯找宿主 onOpenTab（11 分片上下文明细同款、已在产线验证）
   * 直接递标签描述符开视图，毫秒级；找不到才回退 open-ext-view 文件链。视图 id 用清单里的全 viewId
   * （plugId + "/market"，plugId 从锚点 data-extension-item 去掉 "/insights" 尾段取，缺锚点用插件常量）。
   * v682 拆出 zuMktNavOpenDirect 供行情芯片点击共用（11 分片 typeof 守卫跨片调用），成功返回 true。 */
  function zuMktNavOpenDirect() {
    try {
      var anchor = document.querySelector(ZU_MKT_NAV_ANCHOR_SEL);
      var itemAttr = anchor ? String(anchor.getAttribute("data-extension-item") || "") : "";
      var slash = itemAttr.lastIndexOf("/");
      var plugId = slash > 0 ? itemAttr.slice(0, slash) : (itemAttr.length > 9 ? itemAttr.slice(0, -9) : "");
      if (plugId) {
        var startEl = anchor || document.body;
        var ks = Object.keys(startEl), fk = "";
        for (var fi = 0; fi < ks.length; fi++) {
          if (ks[fi].indexOf("__reactFiber$") === 0) { fk = ks[fi]; break; }
        }
        var f = fk ? startEl[fk] : null, depth = 0;
        while (f && depth++ < 220) {
          var mp = f.memoizedProps;
          if (mp && typeof mp === "object" && typeof mp.onOpenTab === "function") {
            var fullViewId = plugId + "/market";
            mp.onOpenTab({
              id: "extension-view:" + fullViewId,
              type: "extension-view",
              viewId: fullViewId,
              title: { "zh-CN": "市场行情", "en-US": "Market" },
              icon: "activity"
            });
            return true;
          }
          f = f.return;
        }
      }
    } catch (eDirect) { }
    return false;
  }
  function zuMktNavOpen() {
    if (zuMktNavOpenDirect()) return;
    if (typeof requestHostAction !== "function") { zuMktNavFails(); return; }
    requestHostAction("nativeContext", "open-ext-view", { viewId: "market" });   // 兜底文件链（11 分片芯片同款）
  }
  function zuMktNavBuild(anchor) {
    if (!anchor || typeof anchor.cloneNode !== "function") return null;
    var b;
    try { b = anchor.cloneNode(true); } catch (e) { return null; }
    if (!b || typeof b.setAttribute !== "function") return null;
    var svg = null;
    try {   // 图标先造好再动克隆体：造不出来整链放弃（半成品不落宿主 DOM）
      var holder = document.createElement("span");
      holder.innerHTML = zuIcon("activity", 16, "size-4");   // 固定工厂产物，无用户输入
      svg = holder.firstChild;
    } catch (e2) { return null; }
    if (!svg) return null;
    for (var i = 0; i < ZU_MKT_NAV_STRIP.length; i++) {
      try { b.removeAttribute(ZU_MKT_NAV_STRIP[i]); } catch (e3) { }
    }
    try {
      b.setAttribute(ZU_MKT_NAV_ATTR, "1");
      b.setAttribute(ZU_MKT_NAV_GEN_ATTR, String(MY_GEN));
    } catch (e4) { return null; }
    try {
      var oldSvg = b.querySelector ? b.querySelector("svg") : null;
      if (oldSvg && oldSvg.parentNode && typeof oldSvg.parentNode.replaceChild === "function") {
        oldSvg.parentNode.replaceChild(svg, oldSvg);
      } else if (typeof b.insertBefore === "function") {
        b.insertBefore(svg, b.firstChild || null);
      }
      var sp = b.querySelector ? b.querySelector("span") : null;
      if (sp) sp.textContent = zuMktNavLabel();
      else b.appendChild(document.createTextNode(zuMktNavLabel()));
    } catch (e5) { return null; }
    try {
      b.addEventListener("click", function (ev) {
        try { ev.stopPropagation(); } catch (e6) { }
        try { ev.preventDefault(); } catch (e7) { }
        zuMktNavOpen();
      });
    } catch (e8) { }
    return b;
  }
  function zuMktNavRemoveMine() {
    try {
      var ms = document.querySelectorAll("[" + ZU_MKT_NAV_ATTR + "]");
      for (var i = 0; i < ms.length; i++) {
        if (ms[i].getAttribute(ZU_MKT_NAV_GEN_ATTR) === String(MY_GEN)) ms[i].remove();
      }
    } catch (e) { }
  }
  function zuMktNavSync() {
    if (stale()) return;
    if (mobileMode) { zuMktNavRemoveMine(); return; }
    try {
      var anchors = document.querySelectorAll(ZU_MKT_NAV_ANCHOR_SEL), i, j;
      var label = zuMktNavLabel();
      var wanted = zuMktNavWanted();
      for (i = 0; i < anchors.length; i++) {
        var bar = anchors[i].parentNode;
        if (!bar) continue;
        var mine = null, olds = [];
        var marks = bar.querySelectorAll("[" + ZU_MKT_NAV_ATTR + "]");
        for (j = 0; j < marks.length; j++) {
          if (marks[j].getAttribute(ZU_MKT_NAV_GEN_ATTR) === String(MY_GEN)) mine = marks[j];
          else olds.push(marks[j]);   // 上一代残留：热重载清理链未跑到时的自愈
        }
        for (j = 0; j < olds.length; j++) olds[j].remove();
        if (!mine) {
          if (!wanted) continue;   // 关着就不注入（与插槽 visible:false 同效）
          mine = zuMktNavBuild(anchors[i]);
          if (!mine) { zuMktNavFails(); continue; }
          try { bar.insertBefore(mine, anchors[i].nextSibling); } catch (eIns) { zuMktNavFails(); continue; }
        } else if (mine.parentNode !== bar || mine.previousElementSibling !== anchors[i]) {
          try { bar.insertBefore(mine, anchors[i].nextSibling); } catch (ePos) { zuMktNavFails(); continue; }   // 位置漂移自愈
        }
        var show = wanted ? "" : "none";
        try { if (!mine.style) mine.style = {}; if (mine.style.display !== show) mine.style.display = show; } catch (eVis) { }
        try {
          if (mine.getAttribute("title") !== label) {   // 语言切换后跟随
            mine.setAttribute("title", label);
            mine.setAttribute("aria-label", label);
            var sp2 = mine.querySelector("span");
            if (sp2) sp2.textContent = label;
          }
        } catch (eLbl) { }
      }
      if (!anchors.length) zuMktNavRemoveMine();   // 锚点缺席（洞察入口被关/宿主改版）：摘本代，锚点回来下一拍再插
    } catch (e) { zuMktNavFails(); }
  }
  function zuMktNavSchedule() {
    if (zuMktNavRaf) return;
    if (typeof requestAnimationFrame !== "function") { zuMktNavSync(); return; }
    zuMktNavRaf = requestAnimationFrame(function () {
      zuMktNavRaf = 0;
      try { zuMktNavSync(); } catch (e) { zuMktNavFails(); }
    });
  }
  function zuMktNavTick() {
    zuMktNavTimer = 0;
    if (stale()) return;
    if (!zuDocHidden()) zuMktNavSync();
    zuMktNavArm();
  }
  function zuMktNavArm() {
    if (zuMktNavTimer || typeof setTimeout !== "function") return;
    zuMktNavTimer = setTimeout(zuMktNavTick, ZU_MKT_NAV_INTERVAL_MS);
    if (zuMktNavTimer && typeof zuMktNavTimer.unref === "function") zuMktNavTimer.unref();
  }
  function zuMktNavDispose() {
    if (zuMktNavTimer) { try { clearTimeout(zuMktNavTimer); } catch (e) { } }
    zuMktNavTimer = 0;
    try { if (zuMktNavObserver) { zuMktNavObserver.disconnect(); } } catch (e2) { }
    zuMktNavObserver = null;
    try { if (zuMktNavRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(zuMktNavRaf); } catch (e3) { }
    zuMktNavRaf = 0;
    zuMktNavRemoveMine();
  }
  /* 启动（spawnInstance 末尾调用，每个实例创建一次，全部步骤幂等） */
  function zuMktNavBoot() {
    if (mobileMode) return;   // 远控页面没有宿主侧栏
    try {
      if (document.body && !zuMktNavObserver) {
        zuMktNavObserver = new MutationObserver(zuMktNavSchedule);
        zuMktNavObserver.observe(document.body, { childList: true });   // 仅直属：侧栏折叠/重挂载在 body 层触发
      }
    } catch (e) { zuMktNavObserver = null; }
    zuMktNavSync();   // 首拍：热重载重注入后立即补一次
    zuMktNavArm();
  }
