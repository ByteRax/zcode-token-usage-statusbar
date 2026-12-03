  /* ---------- v563 侧栏「归档管理」快捷按钮（specs/sidebar-archive-button.md） ----------
   * 在宿主项目侧栏工具条 [data-testid="sidebar-search-toolbar"] 里、「搜索」按钮
   * （sidebar-search-open）左侧注入一枚同款 ghost 图标按钮（ZU_ICONS archive，宿主「归档管理」
   * 设置分区同款 lucide 图形），点击打开宿主设置页并直达「归档管理」分区（分区 id archives）。
   * 打开链复用宿主官方导航意图（monorepo packages/ui 4.1.2 核对）：
   * ① 设置页已开（[data-testid="settings-page"] 在场）：只在 window 上派发宿主自己的
   *    CustomEvent zcode:settings-section-intent（detail.section="archives"，SettingsPage 的
   *    addPendingSettingsSectionListener 只读 detail）——不落存储，避免陈旧意图让用户下次普通
   *    打开设置时被挂载消费带进归档管理；
   * ② 未开：写宿主意图键 sessionStorage["zcode-settings-section-intent"]="archives"（纯字符串，
   *    非 JSON），再点侧栏底部宿主设置按钮 [data-testid="task-settings-button"]（其 onClick 即
   *    tabStore.openSettingsTab），SettingsPage 挂载时 consumeInitialSettingsSection 消费意图直达；
   * ③ 兜底：宿主设置按钮缺席（宿主改版）时合成宿主官方快捷键 ⌘,/Ctrl+,（useAppKeyboard 挂
   *    window keydown 捕获、无 isTrusted 检查；修饰键按下不会向输入框插字符）。
   * 项目行「…」下拉（含 virtual-project-edit 识别）另注入一枚「归档管理」菜单项：aria-labelledby
   * → 触发按钮 → 项目行 fiber 上溯取 project.id（归档分组 data-project-id 与 tree.projects[].id
   * 同源，archive-view.ts buildArchiveGroups）与行 data-project-host，克隆 virtual-project-worktrees
   * 外观插在置顶前，点击关菜单（Escape）后走同一条打开链并进入分组锚定——15s 待锚窗口内对账拍发现
   * 设置页与 data-project-id 匹配的 archive-group（优先 data-host-id 一致）即收起态先点 toggle 展开
   * （等 380ms 动画）再 scrollIntoView；项目无已归档会话时分组天然不存在，超时静默放弃属常态。
   * id 取不到仍注入菜单项、只开分区不锚定（降级不猜测）。菜单有两形态：「…」下拉（labelledby
   * → 触发按钮 → 行）与右键 contextmenu（无 labelledby，含 context-files 项，来源行靠
   * pointerdown/contextmenu 捕获记录、8s 有效期，v486 同款）。瞬时菜单靠 1200ms 拍会漏：补 body
   * 直属子节点 MutationObserver + rAF 去抖驱动同一条幂等 sync（Radix portal 都在 body 直属层）。
   * 外观整串复用宿主搜索按钮的 Tailwind 类（同一文档内命中宿主编译产物，尺寸/悬停态同款），
   * 不写任何自有颜色/字号；类尾 zu-arch 登记在 ZU_UI_ROOTS。按钮是宿主 React DOM 内的手动节点
   * （React 不清理非自建节点），侧栏重挂载（切设置页/折叠）后由对账拍补插、位置漂移自愈。
   * 对账 setTimeout 自续约（结算清句柄 + unref；不用 setInterval——statusRotator 具名切片对该段
   * 有计数契约），隐藏窗口只续约不干活。顶层零副作用，由 spawnInstance 末尾幂等启动；移动远控
   * 模式无宿主侧栏，启动即退。inject-main、快照协议、Python 零改动。 */
  var ZU_ARCH_ATTR = "data-zusage-sidebar-arch";
  var ZU_ARCH_GEN_ATTR = "data-zusage-arch-gen";
  var ZU_ARCH_BAR_SEL = '[data-testid="sidebar-search-toolbar"]';
  var ZU_ARCH_SEARCH_SEL = '[data-testid="sidebar-search-open"]';
  var ZU_ARCH_PAGE_SEL = '[data-testid="settings-page"]';
  var ZU_ARCH_GEAR_SEL = '[data-testid="task-settings-button"]';
  var ZU_ARCH_INTENT_KEY = "zcode-settings-section-intent";
  var ZU_ARCH_INTENT_EVENT = "zcode:settings-section-intent";
  var ZU_ARCH_INTERVAL_MS = 1200;   // 与 05-task-background-running 同拍长：侧栏重挂载后至迟一个周期补插
  var ZU_ARCH_CLS = "group/button inline-flex items-center justify-center rounded-md border border-transparent bg-clip-padding text-ui-base/relaxed whitespace-nowrap transition-colors outline-none select-none disabled:pointer-events-none disabled:opacity-50 size-6 [&_svg:not([class*='size-'])]:size-3 shrink-0 text-foreground-subtle hover:text-foreground zu-arch";
  var ZU_ARCH_MENU_ATTR = "data-zusage-arch-menu";
  var ZU_ARCH_PROJ_ATTR = "data-zusage-arch-proj";
  var ZU_ARCH_HOST_ATTR = "data-zusage-arch-host";
  var ZU_ARCH_ROW_SEL = '[data-testid="virtual-project-row"]';
  var ZU_ARCH_EDIT_SEL = '[data-testid="virtual-project-edit"]';
  var ZU_ARCH_TMPL_SEL = '[data-testid="virtual-project-worktrees"]';
  var ZU_ARCH_PIN_SEL = '[data-testid="virtual-project-pin"]';
  var ZU_ARCH_GROUP_SEL = '[data-testid="archive-group"]';
  var ZU_ARCH_TOGGLE_SEL = '[data-testid="archive-group-toggle"]';
  var ZU_ARCH_FILES_SEL = '[data-testid^="virtual-project-context-files-"]';
  var ZU_ARCH_CTX_WINDOW_MS = 8000;   // 右键来源行记录有效期（v486 同款窗口）
  var zuArchCtxRow = null, zuArchCtxAt = 0;   // 右键按下/菜单事件捕获的项目行（contextmenu 无 labelledby 只能靠记录）
  var ZU_ARCH_ANCHOR_MS = 15000;   // 待锚窗口：分组不存在（项目无已归档会话）或加载慢时静默放弃
  var ZU_ARCH_GRACE_MS = 8000;     // 首锚命中后的宽限窗：归档数据异步刷新会重挂分组并重置展开态，期间发现再收起就重新展开
  var ZU_ARCH_EXPAND_MS = 380;     // Collapsible 展开动画（300ms）后的滚动等待
  var zuArchPending = null;        // { id, host, at, grace? }：菜单项点击后的分组锚定任务（grace=首锚已命中的宽限阶段）
  var zuArchScrollTimer = 0;
  var zuArchRaf = 0;
  var zuArchObserver = null;
  function zuArchFails() {
    var f = FATAL.archOpenErr || (FATAL.archOpenErr = { n: 0 });
    f.n++;
  }
  function zuArchLabel() {
    return L("归档管理", "Archive management");   // 与宿主 archives.nav 两语言词条同文
  }
  function zuArchBuild() {
    var b;
    try { b = document.createElement("button"); } catch (e) { return null; }
    b.type = "button";
    b.className = ZU_ARCH_CLS;
    b.setAttribute(ZU_ARCH_ATTR, "1");
    b.setAttribute(ZU_ARCH_GEN_ATTR, String(MY_GEN));
    var label = zuArchLabel();
    b.setAttribute("title", label);
    b.setAttribute("aria-label", label);
    try { b.innerHTML = zuIcon("archive", 14, "size-3.5"); } catch (e) { }   // 固定常量串，无用户输入
    b.addEventListener("click", function (ev) {
      try { ev.stopPropagation(); } catch (e) { }
      try { ev.preventDefault(); } catch (e) { }
      zuArchOpen();
    });
    return b;
  }
  function zuArchOpen(projectId, projectHost) {
    if (projectId) zuArchPending = { id: projectId, host: projectHost || null, at: Date.now() + ZU_ARCH_ANCHOR_MS };
    var page = null;
    try { page = document.querySelector(ZU_ARCH_PAGE_SEL); } catch (e) { }
    if (page) {
      try {
        window.dispatchEvent(new CustomEvent(ZU_ARCH_INTENT_EVENT, { detail: { section: "archives" } }));
        return;
      } catch (e) { }   // CustomEvent 不可用（老 webview/沙箱）：落存储走挂载消费
    }
    try { window.sessionStorage.setItem(ZU_ARCH_INTENT_KEY, "archives"); } catch (e) { }
    var gear = null;
    try { gear = document.querySelector(ZU_ARCH_GEAR_SEL); } catch (e) { }
    if (gear && typeof gear.click === "function") { gear.click(); return; }
    try {   // 兜底：宿主官方快捷键 ⌘,/Ctrl+,（useAppKeyboard window keydown 捕获）
      var plat = (typeof navigator !== "undefined" && (navigator.platform || navigator.userAgent)) || "";
      var mac = /mac/i.test(String(plat));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
    } catch (e) { zuArchFails(); }
  }
  function zuArchSync() {
    if (stale()) return;
    try {
      var bars = document.querySelectorAll(ZU_ARCH_BAR_SEL), i, j;
      for (i = 0; i < bars.length; i++) {
        var bar = bars[i];
        var search = bar.querySelector(ZU_ARCH_SEARCH_SEL);
        if (!search) continue;   // 找不到搜索按钮不插（fail-closed：位置语义优先）
        var mine = null, olds = [];
        var marks = bar.querySelectorAll("[" + ZU_ARCH_ATTR + "]");
        for (j = 0; j < marks.length; j++) {
          if (marks[j].getAttribute(ZU_ARCH_GEN_ATTR) === String(MY_GEN)) mine = marks[j];
          else olds.push(marks[j]);   // 上一代残留：热重载清理链未跑到时的自愈
        }
        for (j = 0; j < olds.length; j++) olds[j].remove();
        if (!mine) {
          mine = zuArchBuild();
          if (!mine) continue;
          bar.insertBefore(mine, search);
        } else if (mine.parentNode !== bar || mine.nextElementSibling !== search) {
          bar.insertBefore(mine, search);   // 位置漂移自愈（React 重排/挤压后挪回）
        }
        var label = zuArchLabel();
        if (mine.getAttribute("title") !== label) {   // 语言切换后跟随
          mine.setAttribute("title", label);
          mine.setAttribute("aria-label", label);
        }
      }
      zuArchScanMenus();
    } catch (e) { zuArchFails(); }
  }
  /* 菜单项：行元素 → fiber 上溯（≤48 层，v486 同款）取 memoizedProps.project——project.id 与
   * 归档分组 data-project-id 同源；host 取行外层 section 的 data-project-host。 */
  function zuArchFiberOf(el) {
    try {
      var ks = Object.keys(el);
      for (var i = 0; i < ks.length; i++) {
        if (ks[i].indexOf("__reactFiber$") === 0) return el[ks[i]];
      }
    } catch (e) { }
    return null;
  }
  function zuArchProjectOf(row) {
    try {
      for (var f = zuArchFiberOf(row), i = 0; f && i < 48; i++, f = f.return) {
        var p = f.memoizedProps;
        if (p && typeof p === "object" && p.project && typeof p.project === "object") return p.project;
      }
    } catch (e) { }
    return null;
  }
  function zuArchBuildItem(tmpl, projectId, projectHost) {
    if (!tmpl || typeof tmpl.cloneNode !== "function") return null;
    var item;
    try { item = tmpl.cloneNode(true); } catch (e) { return null; }
    /* 克隆只借外观（类名/结构），宿主身份属性全部剥掉，防宿主选择器/集合误认（v486 同款） */
    var strip = ["data-testid", "data-radix-collection-item", "data-orientation", "id"];
    for (var i = 0; i < strip.length; i++) {
      try { item.removeAttribute(strip[i]); } catch (e) { }
    }
    try {
      item.setAttribute(ZU_ARCH_MENU_ATTR, "1");
      item.setAttribute(ZU_ARCH_GEN_ATTR, String(MY_GEN));   // 与工具栏按钮同纪律：热重载后旧代项可被识别替换
      if (projectId) item.setAttribute(ZU_ARCH_PROJ_ATTR, projectId);
      if (projectHost) item.setAttribute(ZU_ARCH_HOST_ATTR, projectHost);
      item.setAttribute("tabindex", "-1");
    } catch (e) { }
    try {
      while (item.firstChild) item.removeChild(item.firstChild);
      var span = document.createElement("span");
      span.innerHTML = zuIcon("archive", 16, "size-4");   // 固定工厂产物，无用户输入
      if (span.firstChild) item.appendChild(span.firstChild);
      item.appendChild(document.createTextNode(zuArchLabel()));
    } catch (e) { return null; }
    try {
      item.addEventListener("click", function (ev) {
        try { ev.stopPropagation(); } catch (e) { }
        try { ev.preventDefault(); } catch (e) { }
        var pid = item.getAttribute(ZU_ARCH_PROJ_ATTR) || "";
        var host = item.getAttribute(ZU_ARCH_HOST_ATTR) || "";
        zuArchOpen(pid || null, host || null);
        try {
          /* 非 Radix collection 成员，宿主不会因选中收菜单：派发 Escape 走 DismissableLayer 关闭（v486 同款） */
          item.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        } catch (e) { }
      });
    } catch (e) { }
    try {
      item.addEventListener("mouseenter", function () {
        try {
          var menu = item.closest('[data-radix-menu-content]');
          var lit = menu ? menu.querySelectorAll("[data-highlighted]") : [];
          for (var j = 0; j < lit.length; j++) lit[j].removeAttribute("data-highlighted");
        } catch (e) { }
        item.setAttribute("data-highlighted", "");
      });
      item.addEventListener("mouseleave", function () {
        try { item.removeAttribute("data-highlighted"); } catch (e) { }
      });
    } catch (e) { }
    return item;
  }
  /* 项目菜单两形态：「…」下拉（labelledby + virtual-project-edit）与右键 contextmenu
   * （无 labelledby + context-files 项 + 捕获记录行） */
  function zuArchScanMenus() {
    var menus;
    try { menus = document.querySelectorAll('[data-radix-menu-content][role="menu"]'); } catch (e) { return; }
    for (var i = 0; i < menus.length; i++) {
      var menu = menus[i];
      try {
        /* 幂等（WDA-91）：菜单项也记代际——热重载时菜单开着，dispose 不触达菜单，
         * 旧代残留原位摘除后重注入，防点击走旧代闭包把锚定写进已停摆的 zuArchPending */
        var olds = menu.querySelectorAll("[" + ZU_ARCH_MENU_ATTR + "]");
        var mineItem = null;
        for (var j = 0; j < olds.length; j++) {
          if (olds[j].getAttribute(ZU_ARCH_GEN_ATTR) === String(MY_GEN)) mineItem = olds[j];
          else olds[j].remove();
        }
        if (mineItem) continue;
        var labelled = menu.getAttribute("aria-labelledby");
        var row;
        if (labelled) {
          /* 「…」下拉：aria-labelledby → 触发按钮 → 行 */
          if (!menu.querySelector(ZU_ARCH_EDIT_SEL)) continue;
          var trig = document.getElementById(String(labelled).split(/\s+/)[0]);
          row = trig && trig.closest ? trig.closest(ZU_ARCH_ROW_SEL) : null;
        } else {
          /* 右键 contextmenu：无 labelledby，仅认含 context-files 项的项目菜单；来源行取
           * pointerdown/contextmenu 捕获记录（8s 有效期，v486 同款） */
          if (!menu.querySelector(ZU_ARCH_FILES_SEL)) continue;
          row = (Date.now() - zuArchCtxAt < ZU_ARCH_CTX_WINDOW_MS) ? zuArchCtxRow : null;
        }
        if (!row) continue;   // 链断（宿主改版/记录缺失/过期）不注入
        var proj = zuArchProjectOf(row);
        var pid = proj && typeof proj.id === "string" && proj.id ? proj.id : "";
        var hostSec = row.closest ? row.closest("[data-project-host]") : null;
        var host = hostSec ? hostSec.getAttribute("data-project-host") : null;
        var tmpl = menu.querySelector(ZU_ARCH_TMPL_SEL);
        var item = zuArchBuildItem(tmpl, pid, host);
        if (!item) continue;
        var pin = menu.querySelector(ZU_ARCH_PIN_SEL);
        if (pin && pin.parentNode === menu) menu.insertBefore(item, pin);
        else menu.appendChild(item);
      } catch (e) { zuArchFails(); }
    }
  }
  /* 分组锚定：待锚窗口内发现设置页与匹配分组即展开+滚入；分组不存在（项目无已归档会话）超时静默放弃 */
  function zuArchAnchorTick() {
    if (!zuArchPending) return;
    if (Date.now() > zuArchPending.at) {
      /* 兜底链未成行（齿轮点击被吞/宿主键盘 handler 改版）时分支②写入的意图键会滞留：超时且设置页
       * 仍未开就清掉，防用户此后任意路径开设置被陈旧意图带进归档管理；设置页已开（键已被消费）不动。 */
      try {
        var pg = document.querySelector(ZU_ARCH_PAGE_SEL);
        if (!pg && window.sessionStorage.getItem(ZU_ARCH_INTENT_KEY) === "archives") {
          window.sessionStorage.removeItem(ZU_ARCH_INTENT_KEY);
        }
      } catch (e) { }
      zuArchPending = null;
      return;
    }
    var page = null;
    try { page = document.querySelector(ZU_ARCH_PAGE_SEL); } catch (e) { }
    if (!page) { if (zuArchPending.grace) zuArchPending = null; return; }   // 未开：待锚等下一拍/超时；宽限期内设置页被关即停止
    var groups;
    try { groups = document.querySelectorAll(ZU_ARCH_GROUP_SEL); } catch (e) { return; }
    var sec = null, i, g, gh;
    for (i = 0; i < groups.length; i++) {   // 第一遍：data-host-id 与待锚 host 精确一致者优先
      g = groups[i];
      if (g.getAttribute("data-project-id") !== zuArchPending.id) continue;
      if (zuArchPending.host && g.getAttribute("data-host-id") === zuArchPending.host) { sec = g; break; }
    }
    if (!sec) {
      for (i = 0; i < groups.length; i++) {   // 第二遍：宽松匹配（缺 host 属性的分组也让位给精确命中）
        g = groups[i];
        if (g.getAttribute("data-project-id") !== zuArchPending.id) continue;
        gh = g.getAttribute("data-host-id");
        if (zuArchPending.host && gh && gh !== zuArchPending.host) continue;
        sec = g;
        break;
      }
    }
    if (!sec) { if (zuArchPending.grace) zuArchPending = null; return; }   // 宽限期内分组消失（刷新/筛选）：停止
    if (zuArchPending.grace) {
      /* 宽限阶段：只在分组被重挂/重置回收起态时重新展开，已展开不动作（不反复滚动） */
      try {
        if (sec.getAttribute("data-state") !== "open") {
          var tg2 = sec.querySelector(ZU_ARCH_TOGGLE_SEL);
          if (tg2 && typeof tg2.click === "function") { tg2.click(); zuArchScrollAfter(sec, ZU_ARCH_EXPAND_MS); }   // 等足展开动画再滚
        }
      } catch (e) { }
      return;
    }
    var first = sec;
    zuArchPending = { id: zuArchPending.id, host: zuArchPending.host, at: Date.now() + ZU_ARCH_GRACE_MS, grace: 1 };
    var delay = 80;
    try {
      if (first.getAttribute("data-state") !== "open") {
        var tg = first.querySelector(ZU_ARCH_TOGGLE_SEL);
        if (tg && typeof tg.click === "function") { tg.click(); delay = ZU_ARCH_EXPAND_MS; }   // 等展开动画再滚
      }
    } catch (e) { }
    zuArchScrollAfter(first, delay);
  }
  /* 滚动到分组（options 不可用回退布尔形态）；延迟缺省 80ms，等展开动画时 380ms */
  function zuArchScrollAfter(sec, delay) {
    var doScroll = function () {
      zuArchScrollTimer = 0;
      try { sec.scrollIntoView({ block: "start" }); } catch (e) { try { sec.scrollIntoView(true); } catch (e2) { } }
    };
    if (zuArchScrollTimer) { try { clearTimeout(zuArchScrollTimer); } catch (e) { } }
    if (typeof setTimeout === "function") {
      zuArchScrollTimer = setTimeout(doScroll, delay || 80);
      if (zuArchScrollTimer && typeof zuArchScrollTimer.unref === "function") zuArchScrollTimer.unref();
    } else doScroll();
  }
  /* 右键来源行记录（v486 同款两路）：① pointerdown——鼠标右键/触控/笔的按下，任何平台都早于
   * 菜单挂载；② contextmenu——派发时机各平台不同（mac/Linux 按下、Windows 松开），记录后补排
   * 一拍扫描（幂等）。落在已开菜单里的 contextmenu 不动记录。 */
  function zuArchRecordCtx(target) {
    try {
      zuArchCtxRow = target && target.closest ? target.closest(ZU_ARCH_ROW_SEL) : null;
      zuArchCtxAt = zuArchCtxRow ? Date.now() : 0;
    } catch (e) { }
  }
  function zuArchOnPointerDown(e) {
    try { if (e && (e.button === 2 || e.pointerType === "touch" || e.pointerType === "pen")) zuArchRecordCtx(e.target); } catch (e2) { }
  }
  function zuArchOnCtxMenu(e) {
    try {
      var t = e && e.target;
      if (!(t && t.closest && t.closest('[data-radix-menu-content]'))) zuArchRecordCtx(t);
      zuArchSchedule();
    } catch (e2) { }
  }
  /* 瞬时菜单靠 1200ms 拍会漏：菜单 portal 进出 body 直属层时 rAF 去抖补一拍（v486 同款理由） */
  function zuArchSchedule() {
    if (zuArchRaf) return;
    if (typeof requestAnimationFrame !== "function") { zuArchSync(); return; }
    zuArchRaf = requestAnimationFrame(function () {
      zuArchRaf = 0;
      try { zuArchSync(); } catch (e) { zuArchFails(); }
    });
  }
  var zuArchTimer = 0;
  function zuArchTick() {
    zuArchTimer = 0;
    if (stale()) return;
    if (!zuDocHidden()) { zuArchSync(); zuArchAnchorTick(); }
    zuArchArm();
  }
  function zuArchArm() {
    if (zuArchTimer || typeof setTimeout !== "function") return;
    zuArchTimer = setTimeout(zuArchTick, ZU_ARCH_INTERVAL_MS);
    if (zuArchTimer && typeof zuArchTimer.unref === "function") zuArchTimer.unref();
  }
  function zuArchDispose() {
    if (zuArchTimer) { try { clearTimeout(zuArchTimer); } catch (e) { } }
    zuArchTimer = 0;
    try { if (zuArchObserver) { zuArchObserver.disconnect(); } } catch (e) { }
    zuArchObserver = null;
    try { document.removeEventListener("pointerdown", zuArchOnPointerDown, true); } catch (e) { }
    try { document.removeEventListener("contextmenu", zuArchOnCtxMenu, true); } catch (e) { }
    zuArchCtxRow = null; zuArchCtxAt = 0;
    try { if (zuArchRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(zuArchRaf); } catch (e) { }
    zuArchRaf = 0;
    if (zuArchScrollTimer) { try { clearTimeout(zuArchScrollTimer); } catch (e) { } }
    zuArchScrollTimer = 0;
    zuArchPending = null;
    try {
      var ms = document.querySelectorAll("[" + ZU_ARCH_ATTR + "]"), mis = document.querySelectorAll("[" + ZU_ARCH_MENU_ATTR + "]"), i;
      for (i = 0; i < ms.length; i++) {   // 只摘本代按钮（节点上记着代际）
        if (ms[i].getAttribute(ZU_ARCH_GEN_ATTR) === String(MY_GEN)) ms[i].remove();
      }
      for (i = 0; i < mis.length; i++) {   // 本代菜单项一并摘（WDA-91；两次查询避免逗号复合选择器）
        if (mis[i].getAttribute(ZU_ARCH_GEN_ATTR) === String(MY_GEN)) mis[i].remove();
      }
    } catch (e) { }
  }
  /* 启动（spawnInstance 末尾调用，每个实例创建一次，全部步骤幂等） */
  function zuArchBoot() {
    if (mobileMode) return;   // 远控页面没有宿主侧栏
    try {
      if (document.body && !zuArchObserver) {
        zuArchObserver = new MutationObserver(zuArchSchedule);
        zuArchObserver.observe(document.body, { childList: true });   // 仅直属：菜单 portal 进出 body 才触发
      }
    } catch (e) { zuArchObserver = null; }
    try { document.addEventListener("pointerdown", zuArchOnPointerDown, true); } catch (e) { }
    try { document.addEventListener("contextmenu", zuArchOnCtxMenu, true); } catch (e) { }
    zuArchSync();   // 首拍：热重载重注入后立即补一次
    zuArchArm();
  }
