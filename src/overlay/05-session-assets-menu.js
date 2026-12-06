  /* ---------- 会话资源中心 · 右键入口（specs/session-assets-invoke.md §3） ----------
   * 在宿主项目菜单（右键 contextmenu 与行内「…」下拉）与任务右键菜单各注入一枚入口，点击后经
   * pluginRequest("assets-open", {scope}) 发起绑定握手（主桥落盘、扩展进程权威校验并回执，
   * 浮层按回执做 DOM 实例复核）。菜单识别与注入位置沿用「在 Finder 中打开」先例
   * （05-project-open-folder.js）：document 捕获阶段的 pointerdown / contextmenu 记录来源行，
   * 观察器只挂 body 直属子节点（Radix portal 进出才触发，不进热路径）。
   * 身份模型（总纲 §4 冻结）：项目行取 section[data-project-id][data-project-host="local"] 的
   * data-project-id；任务行取 [data-testid="task-item-<taskId>"] 的后缀与 data-task-item-key
   * （普通行按最后一个冒号切——工作区键是原样的路径或远端身份、自身可含冒号；按分组视图行带
   * data-grouped-task-key 且是百分号编码的
   * encodeURIComponent(workspaceKey + NUL + taskId)）——workspaceKey 只是声明，权威在扩展进程。
   * 任务菜单宿主项没有稳定 testid，锚点是五种语言文案表（appHeader.goToProviderConfig、
   * taskList.viewModelTrajectory、taskList.feedback）加结构签名（无 aria-labelledby、首项
   * task-group-move-menu、文案各恰好命中一枚 role=menuitem 且先后有序）；菜单有两种形态（分组视图
   * 分组内的行没有「查看调用轨迹」），锚点任一不成立即不注入（fail-closed）。
   * 能力门只认插件状态帧的 sessionAssets:{enabled,bridge,extension} 三值严格为 true；状态帧变化
   * 由本分片在启动时对 window.__zusagePluginUpdate 做一次性包装来感知（dispose 按代际还原），
   * 开关运行中切换即挂/摘监听与观察器。进程级分片、顶层零副作用：监听器与观察器由 12 分片
   * spawnInstance 末尾幂等启动（zuSessionAssetsBoot），随代际释放（zuSessionAssetsDispose）；
   * 错误只计数到 FATAL.sessionAssetsErr，不弹错误界面。 */
  var ZU_SA_ATTR = "data-zusage-session-assets";
  var ZU_SA_ROW_SEL = '[data-testid="virtual-project-row"]';
  var ZU_SA_MENU_SEL = "[data-radix-menu-content]";
  var ZU_SA_WT_SEL = '[data-testid="virtual-project-worktrees"]';
  var ZU_SA_EDIT_SEL = '[data-testid="virtual-project-edit"]';
  var ZU_SA_TMPL_SEL = '[data-testid^="virtual-project-"]';
  /* 锚点属性值 = 宿主的 tab.viewId（<插件 id>@<市场>/<viewId>），不带标签 id 的 extension-view: 前缀；
   * 市场名不写死，所以只钉插件 id 前缀与视图 id 后缀（真机 4.1.2 实测，宿主事实分册 §4） */
  var ZU_SA_VIEW_PREFIX = "zcode-token-usage-statusbar@";
  var ZU_SA_VIEW_SUFFIX = "/session-assets";
  var ZU_SA_REC_MS = 8000;      // 来源行记录有效期（与「在 Finder 中打开」同窗口）
  var ZU_SA_RECHECK_MS = 2000;  // DOM 实例复核的有界窗口（收到 bound 起算）
  var ZU_SA_RECHECK_TICK = 50;  // 复核节拍；后台窗口会被节流，故不用 rAF
  var ZU_SA_SCOPE_MAX = 2048;   // scope 序列化上限（主桥同款门，超限即不发）
  /* 任务菜单锚点文案表（宿主五种语言；宿主新增语言时该语言下不注入，需随宿主更新） */
  var ZU_SA_LBL_GO = ["前往配置", "Go to config", "構成へ移動", "구성으로 이동", "К конфигурации"];
  var ZU_SA_LBL_TRAJ = ["查看调用轨迹", "View model trajectory", "モデルの軌跡を表示", "모델 호출 기록 보기", "Траектория модели"];
  var ZU_SA_LBL_FEEDBACK = ["反馈问题", "Report issue", "問題を報告", "문제 신고", "Сообщить о проблеме"];   // 分组视图菜单的末项
  /* 回执原因到中性提示的双语文案表（§3.6；不拼入任何来自 scope 的值） */
  var ZU_SA_HINT_BUSY = ["资源中心正忙，请稍后重试", "The asset center is busy; try again shortly"];
  var ZU_SA_HINT_UNAVAIL = ["资源中心不可用（需要较新的插件与主桥）", "Asset center is unavailable (newer plugin and bridge required)"];
  var ZU_SA_HINT_AMB = ["未能确认打开的范围，请从启动器手动打开", "Could not confirm which scope opened; open it from the launcher"];
  var ZU_SA_HINTS = {
    "denied": ["需要会话读取授权：打开资源中心，在遮罩上点「去授权」", "Session access is required — open the asset center and use Request access on its gate screen"],   // 授权未授予或被拒（总纲 §8 的错误码；permission-denied 是页面状态名）；P3 移交：补指路（去授权入口在资源中心遮罩）
    "scope_mismatch": ["该对象已不在当前归属内，请刷新侧栏后重试", "This item no longer belongs here; refresh the sidebar and retry"],
    "remote_unsupported": ["远程会话的资源暂不支持", "Assets of remote sessions are not supported yet"],
    "ambiguous_instance": ZU_SA_HINT_AMB,
    "binding_unverified": ZU_SA_HINT_AMB,
    "multi_window": ["多窗口下暂不支持从右键打开，请从启动器手动选择", "Right-click open is unavailable with multiple windows; use the launcher"],
    "timeout": ZU_SA_HINT_BUSY,
    "busy": ZU_SA_HINT_BUSY,
    "unavailable": ZU_SA_HINT_UNAVAIL,
    "bad_request": ZU_SA_HINT_UNAVAIL,
    "unsupported-version": ["当前宿主版本不支持资源中心", "This host version does not support the asset center"]
  };
  var zuSaRec = null;            // 来源行捕获记录（用一次即清；落在别处即清）
  var zuSaOn = false;            // 能力门开启时才挂监听与观察器（关闭零足迹）
  var zuSaRaf = 0;
  var zuSaObserver = null;
  var zuSaInflight = null;       // { id }：只认最新一次发起，旧回执忽略
  var zuSaRecheckT = 0;          // DOM 复核自续约定时器（结算即清、dispose 摘除）
  var zuSaToastEl = null, zuSaToastT = 0;
  var zuSaWrapped = null, zuSaOrigPush = null;   // 状态帧包装的还原对
  var zuSaBooted = false;         // 本代已启动过（首次启动才清上一代的残留）
  function zuSaFails() {
    var f = FATAL.sessionAssetsErr || (FATAL.sessionAssetsErr = { n: 0 });
    f.n++;
  }
  /* 能力门（§2.3）：三个值只是「是否值得显示入口」的提示，任一缺失或非 true 即关闭（fail-closed） */
  function zuSaCaps() {
    try {
      if (typeof window === "undefined" || !window || !window.__zusagePluginState) return false;
      var sa = window.__zusagePluginState.sessionAssets;
      return !!(sa && sa.enabled === true && sa.bridge === true && sa.extension === true);
    } catch (e) { return false; }
  }
  /* 字符串门：非空、限长、不含控制字符与代理项（projectId ≤200、workspaceKey ≤4096） */
  function zuSaCleanStr(v, max) {
    if (typeof v !== "string" || v.length < 1 || v.length > max) return null;
    if (/[\u0000-\u001f\u007f]/.test(v) || /[\ud800-\udfff]/.test(v)) return null;
    return v;
  }
  /* UTF-8 字节数（主桥的 2 KiB 门按字节计：按码元数会把中文路径少算三倍，放行的请求到主桥才被拒） */
  function zuSaUtf8Len(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c < 0xdc00) { n += 4; i++; }   // 代理对（行身份的字符串门已拒孤立代理项）
      else n += 3;
    }
    return n;
  }
  function zuSaIsSection(el) {
    try {
      var tag = el.tagName || el.tag || "";
      return typeof tag === "string" && tag.toLowerCase() === "section" &&
        el.getAttribute("data-project-id") !== null && el.getAttribute("data-project-host") !== null;
    } catch (e) { return false; }
  }
  function zuSaClosestSection(el) {
    var p = el;
    while (p) {
      if (zuSaIsSection(p)) return p;
      p = p.parentNode;
    }
    return null;
  }
  function zuSaSafeClosest(el, sel) {
    try { return el && el.closest ? el.closest(sel) : null; } catch (e) { return null; }
  }
  /* 项目行 → section 属性取身份（宿主把 data-project-host 烙在行外层 section；远程项目 fail-closed） */
  function zuSaProjectRecOf(row) {
    var sec = zuSaClosestSection(row);
    if (!sec) return null;
    var hostKind = sec.getAttribute("data-project-host");
    if (hostKind !== "local") return null;
    var pid = zuSaCleanStr(sec.getAttribute("data-project-id"), 200);
    if (!pid) return null;
    return { kind: "project", projectId: pid, host: hostKind, at: Date.now() };
  }
  /* 任务行：taskId 取 testid 后缀并须符合会话 id 形状；workspaceKey 两种键形态（总纲 §4） */
  function zuSaTaskRecOf(row) {
    var m = /^task-item-(.+)$/.exec(String(row.getAttribute("data-testid") || ""));
    if (!m) return null;
    var taskId = m[1];
    if (!/^(?:sess|session)_[A-Za-z0-9._-]{1,120}$/.test(taskId)) return null;
    var key = row.getAttribute("data-task-item-key");
    if (typeof key !== "string" || !key.length) return null;
    var wsKey;
    var grouped = row.getAttribute("data-grouped-task-key");
    if (grouped !== null && grouped !== undefined) {
      if (grouped !== key) return null;   // 两个属性值必须相等
      var dec;
      try { dec = decodeURIComponent(grouped); } catch (e) { return null; }   // 解码失败即拒
      var parts = dec.split("\u0000");
      if (parts.length !== 2 || parts[1] !== taskId) return null;   // 须以 NUL+taskId 结尾且不含第二个 NUL
      wsKey = parts[0];
    } else {
      /* 分隔符是最后一个冒号：宿主把键拼成 `${工作区键}:${taskId}`（TaskListItem.tsx），工作区键是原样的工作
       * 目录或远端身份（resolveWorkspaceStateKey），自身可以含冒号——Windows 盘符 `C:\…`、带冒号的远端身份；
       * 会话 id 的形状里没有冒号，按首个冒号切会把 `C` 当成工作区键。 */
      var at = key.lastIndexOf(":");
      if (at < 0) return null;
      wsKey = key.slice(0, at);
      if (key.slice(at + 1) !== taskId) return null;   // 尾部必须等于 taskId
    }
    if (!zuSaCleanStr(wsKey, 4096)) return null;
    return { kind: "task", taskId: taskId, workspaceKey: wsKey, at: Date.now() };
  }
  /* 一次事件只记一行：项目行优先；任务行在非 local 项目 section 内不记录；
   * 置顶 / 最近更新 / 未读行不在 section 内，可记录为任务行但不推断项目。 */
  function zuSaCaptureOf(target) {
    var row = zuSaSafeClosest(target, ZU_SA_ROW_SEL);
    if (row) {
      var prec = zuSaProjectRecOf(row);
      if (prec) return prec;
    }
    var trow = zuSaSafeClosest(target, "[data-task-item-key]");
    if (trow) {
      var sec = zuSaClosestSection(trow);
      if (sec && sec.getAttribute("data-project-host") !== "local") return null;
      return zuSaTaskRecOf(trow);
    }
    return null;
  }
  function zuSaFreshRec(kind) {
    if (!zuSaRec || zuSaRec.kind !== kind) return null;
    if (Date.now() - zuSaRec.at >= ZU_SA_REC_MS) return null;
    return zuSaRec;
  }
  /* 激活消费的是注入时定格到项上的行身份（用一次即清、同样受 8 秒有效期约束） */
  function zuSaTakeItemRec(item) {
    var rec = null;
    try {
      rec = item && item.__zuSaRec ? item.__zuSaRec : null;
      if (item) item.__zuSaRec = null;
    } catch (e) { rec = null; }
    if (!rec || Date.now() - rec.at >= ZU_SA_REC_MS) return null;
    return rec;
  }
  /* 右键菜单与来源行的唯一关联窗口：菜单挂载前由同一次按下写入（捕获监听先于宿主开菜单）。
   * 记录时机与「在 Finder 中打开」同款：pointerdown（鼠标右键、触控、笔）与 contextmenu（各平台
   * 派发时机不同，记录后补排一次扫描）。落在非目标行上的任何指针按下、以及菜单外不属于两类行的
   * contextmenu 都清空记录；落在菜单里的 contextmenu 不动记录。 */
  function zuSaOnPointerDown(e) {
    if (stale() || !zuSaOn) return;
    try {
      var rec = zuSaCaptureOf(e && e.target);
      if (e && (e.button === 2 || e.pointerType === "touch" || e.pointerType === "pen")) {
        zuSaRec = rec || null;
      } else if (!rec) {
        zuSaRec = null;   // 左键落在非目标行清空；落在目标行不动记录
      }
    } catch (e2) { }
  }
  function zuSaOnCtx(e) {
    if (stale() || !zuSaOn) return;
    var t = e && e.target;
    var inMenu = false;
    try { inMenu = !!(t && t.closest && t.closest(ZU_SA_MENU_SEL)); } catch (e1) { }
    if (!inMenu) {
      var rec = null;
      try { rec = zuSaCaptureOf(t); } catch (e2) { }
      zuSaRec = rec || null;
    }
    zuSaSchedule();
  }
  function zuSaSchedule() {
    if (zuSaRaf) return;
    if (typeof requestAnimationFrame !== "function") { zuSaScan(); return; }
    zuSaRaf = requestAnimationFrame(function () {
      zuSaRaf = 0;
      try { zuSaScan(); } catch (e) { zuSaFails(); }
    });
  }
  /* 同父且 worktrees 在前、edit 在后：Radix 菜单项是 menu content 的直属兄弟，不同父即不识别 */
  function zuSaOrdered(a, b) {
    if (!a || !b || !a.parentNode || a.parentNode !== b.parentNode) return false;
    var ch = a.parentNode.children;
    var ia = -1, ib = -1;
    for (var i = 0; i < ch.length; i++) {
      if (ch[i] === a) ia = i;
      else if (ch[i] === b) ib = i;
    }
    return ia >= 0 && ib > ia;
  }
  function zuSaStripHost(item) {
    /* 克隆只借外观：宿主身份属性与状态属性全部剥掉。禁用态必须剥——宿主任务菜单挂载后的头几十毫秒里
     * 「前往配置」是禁用的（宿主随后才启用），照抄下来的入口会一直禁用：pointer-events:none、字色 30%，
     * 点击落到菜单容器上（真机 4.1.2 实测）。 */
    var strip = ["data-testid", "data-radix-collection-item", "data-orientation", "id",
      "aria-disabled", "data-disabled", "data-highlighted"];
    for (var i = 0; i < strip.length; i++) {
      try { item.removeAttribute(strip[i]); } catch (e) { }
    }
  }
  function zuSaLabelOf(kind) {
    return kind === "project" ? L("查看项目资源", "View project assets") : L("查看会话资源", "View session assets");
  }
  function zuSaWireItem(item) {
    try {
      item.addEventListener("click", function (ev) {
        try { ev.stopPropagation(); } catch (e) { }
        try { ev.preventDefault(); } catch (e) { }
        zuSaActivate(item);   // Escape 由激活路径统一派发（键盘桥的 Enter 走同一条关闭链）
      });
    } catch (e) { }
    try {
      /* 悬停自挂高亮（宿主高亮只发给 collection 成员）；宿主项残留高亮在指针进入时清掉 */
      item.addEventListener("mouseenter", function () {
        try {
          var menu = item.closest(ZU_SA_MENU_SEL);
          var lit = menu ? menu.querySelectorAll("[data-highlighted]") : [];
          for (var i = 0; i < lit.length; i++) lit[i].removeAttribute("data-highlighted");
        } catch (e) { }
        item.setAttribute("data-highlighted", "");
      });
      item.addEventListener("mouseleave", function () {
        try { item.removeAttribute("data-highlighted"); } catch (e) { }
      });
    } catch (e) { }
  }
  /* 项目入口：克隆 worktrees 模板借外观与图标位，文本整体替换；行身份在注入时定格到本项
   * （「…」下拉没有捕获记录，来源行由触发器回指；宿主重建菜单项后由下一次扫描重新定格） */
  function zuSaBuildItem(tmpl, kind, rec) {
    if (!tmpl || typeof tmpl.cloneNode !== "function" || !rec) return null;
    var item;
    try { item = tmpl.cloneNode(true); } catch (e) { return null; }
    try {
      zuSaStripHost(item);
      item.setAttribute(ZU_SA_ATTR, "1");
      item.setAttribute("tabindex", "-1");
      while (item.firstChild) item.removeChild(item.firstChild);
      if (kind === "project") {
        var svg = null;
        try { svg = tmpl.querySelector("svg"); } catch (eSvg) { svg = null; }
        if (svg && typeof svg.cloneNode === "function") {
          var ic = svg.cloneNode(true);
          ic.removeAttribute && ic.removeAttribute("id");
          item.appendChild(ic);   // 沿用模板项的图标位（宿主项目菜单项带图标）
        }
      }   // 任务菜单原生项没有图标，不加强加的图标
      item.appendChild(document.createTextNode(zuSaLabelOf(kind)));
      item.__zuSaRec = { kind: rec.kind, projectId: rec.projectId, host: rec.host, taskId: rec.taskId, workspaceKey: rec.workspaceKey, at: rec.at };
    } catch (e) { return null; }
    zuSaWireItem(item);
    return item;
  }
  function zuSaTriggerRowOf(menu) {
    var labelled = menu.getAttribute("aria-labelledby");
    if (!labelled) return null;
    var trig = null;
    try { trig = document.getElementById(String(labelled).split(/\s+/)[0]); } catch (e) { trig = null; }
    return zuSaSafeClosest(trig, ZU_SA_ROW_SEL);
  }
  function zuSaScanProjectMenu(menu, labelled) {
    var w = null, ed = null;
    try { w = menu.querySelector(ZU_SA_WT_SEL); ed = menu.querySelector(ZU_SA_EDIT_SEL); } catch (e) { return; }
    if (!w || !ed || !zuSaOrdered(w, ed)) return;   // 两个锚点必须都在且有序，否则不注入
    var rec = labelled ? (function () {
      var row = zuSaTriggerRowOf(menu);
      return row ? zuSaProjectRecOf(row) : null;
    })() : zuSaFreshRec("project");   // 右键菜单靠捕获记录；「…」下拉按触发器回指项目行
    if (!rec) return;
    var item = zuSaBuildItem(w, "project", rec);
    if (!item) return;
    menu.insertBefore(item, ed);   // worktrees 之后、edit 之前
  }
  /* from 与 to 是同一菜单的直属兄弟，且两者之间只有非菜单项节点（分隔线等） */
  function zuSaOnlyNonItemsBetween(from, to) {
    try {
      if (!from || !to || !from.parentNode || from.parentNode !== to.parentNode) return false;
      var n;
      for (n = from.nextElementSibling; n && n !== to; n = n.nextElementSibling) {
        if (n.getAttribute && n.getAttribute("role") === "menuitem") return false;
      }
      return n === to;
    } catch (e) { return false; }
  }
  /* 任务右键菜单有两种形态（宿主 4.1.2 实测）：按项目 / 最近更新 / 按未读视图与置顶行是「前往配置」之后
   * 「查看调用轨迹」（形态 A）；按分组视图分组内的行没有「查看调用轨迹」，「前往配置」之后只隔分隔线就是
   * 末项「反馈问题」（形态 B）。两种都要求：无 aria-labelledby、首项是 task-group-move-menu、「前往配置」
   * 恰好命中一枚；形态 A 另要求「查看调用轨迹」恰好一枚且在其后，形态 B 另要求「反馈问题」恰好一枚、是末项、
   * 在其后且中间没有别的菜单项。任一条件不成立即不注入。 */
  function zuSaScanTaskMenu(menu) {
    var items = null;
    try { items = menu.querySelectorAll("[role='menuitem']"); } catch (e) { return; }
    if (!items || !items.length) return;
    var first = items[0];
    var ft = null;
    try { ft = first.getAttribute("data-testid"); } catch (e1) { ft = null; }
    if (ft !== "task-group-move-menu") return;   // 结构签名：首项是移动分组子菜单
    var giEl = null, tiEl = null, fiEl = null, gi = -1, ti = -1, fi = -1, hg = 0, ht = 0, hf = 0;
    for (var k = 0; k < items.length; k++) {
      var t = String(items[k].textContent || "").replace(/^\s+|\s+$/g, "");
      if (ZU_SA_LBL_GO.indexOf(t) >= 0) { hg++; gi = k; giEl = items[k]; }
      else if (ZU_SA_LBL_TRAJ.indexOf(t) >= 0) { ht++; ti = k; tiEl = items[k]; }
      else if (ZU_SA_LBL_FEEDBACK.indexOf(t) >= 0) { hf++; fi = k; fiEl = items[k]; }
    }
    if (hg !== 1) return;
    var before = null;
    if (ht === 1 && ti > gi) {
      before = tiEl;   // 形态 A：「前往配置」之后、「查看调用轨迹」之前
    } else if (ht === 0 && hf === 1 && fi === items.length - 1 && fi > gi && zuSaOnlyNonItemsBetween(giEl, fiEl)) {
      try { before = giEl.nextElementSibling; } catch (eB) { return; }   // 形态 B：紧跟「前往配置」（其后分隔线之前）；没有后继即追加
    } else return;
    var rec = zuSaFreshRec("task");
    if (!rec) return;
    var item = zuSaBuildItem(giEl, "task", rec);
    if (!item) return;
    menu.insertBefore(item, before);   // 「前往配置」之后
  }
  function zuSaScanMenu(menu) {
    try { if (menu.querySelector("[" + ZU_SA_ATTR + "]")) return; } catch (e0) { return; }   // 幂等
    var labelled = null;
    try { labelled = menu.getAttribute("aria-labelledby"); } catch (e1) { labelled = null; }
    var proj = null;
    try { proj = menu.querySelector(ZU_SA_TMPL_SEL); } catch (e2) { proj = null; }
    if (proj) { zuSaScanProjectMenu(menu, !!labelled); return; }
    /* 工作区头部的任务下拉带 aria-labelledby、针对焦点会话没有可信行身份：一律不注入 */
    if (!labelled) zuSaScanTaskMenu(menu);
  }
  function zuSaScan() {
    if (stale() || !zuSaOn || !zuSaCaps()) return;
    var menus;
    try { menus = document.querySelectorAll(ZU_SA_MENU_SEL + '[role="menu"]'); } catch (e) { return; }
    for (var i = 0; i < menus.length; i++) {
      try { zuSaScanMenu(menus[i]); } catch (e2) { zuSaFails(); }
    }
  }
  /* 中性轻提示：复用已登记的 tooltip 根类（.tip 自带配色、字号、层级与 no-drag 联合规则），
   * 3 秒自动消失、无按钮；只收静态文案，不拼 scope 值 */
  function zuSaToastClose() {
    if (zuSaToastT) { try { clearTimeout(zuSaToastT); } catch (e) { } zuSaToastT = 0; }
    if (zuSaToastEl) {
      try { if (zuSaToastEl.parentNode) zuSaToastEl.parentNode.removeChild(zuSaToastEl); } catch (e2) { }
      zuSaToastEl = null;
    }
  }
  function zuSaToast(text) {
    zuSaToastClose();
    if (typeof document === "undefined" || !document || typeof document.createElement !== "function") return;
    var el;
    try { el = document.createElement("div"); } catch (e1) { return; }
    try {
      el.className = "tip zu-sa-tip";
      el.style.cssText = "display:block;left:50%;bottom:72px;transform:translateX(-50%);pointer-events:none";
      el.textContent = text;
      if (document.body) document.body.appendChild(el);
    } catch (e2) { return; }
    zuSaToastEl = el;
    if (typeof setTimeout === "function") {
      zuSaToastT = setTimeout(function () { zuSaToastT = 0; zuSaToastClose(); }, 3000);
      if (zuSaToastT && typeof zuSaToastT.unref === "function") zuSaToastT.unref();
    }
  }
  function zuSaHint(key) {
    var h = ZU_SA_HINTS[key] || ZU_SA_HINT_UNAVAIL;
    zuSaToast(L(h[0], h[1]));
  }
  /* 回执复核（§3.5）：DOM 里本视图恰好一个窗格且实例属性逐字等于回执 instanceId 才算确认；
   * 超时即 binding_unverified（计一次失败），不自行打开视图、不补发请求 */
  function zuSaFindPanes() {
    var out = [], nodes;
    try { nodes = document.querySelectorAll("[data-extension-view-id]"); } catch (e) { return out; }
    for (var i = 0; i < nodes.length; i++) {
      var id = String(nodes[i].getAttribute("data-extension-view-id") || "");
      if (id.indexOf(ZU_SA_VIEW_PREFIX) === 0 && id.indexOf(ZU_SA_VIEW_SUFFIX, id.length - ZU_SA_VIEW_SUFFIX.length) >= 0) out.push(nodes[i]);
    }
    return out;
  }
  function zuSaStopRecheck() {
    if (zuSaRecheckT) { try { clearTimeout(zuSaRecheckT); } catch (e) { } zuSaRecheckT = 0; }
  }
  function zuSaStartRecheck(instanceId) {
    zuSaStopRecheck();
    var deadline = Date.now() + ZU_SA_RECHECK_MS;
    var tick = function () {
      zuSaRecheckT = 0;
      if (stale()) return;
      var panes = zuSaFindPanes();
      if (panes.length === 1) {
        var inst = null;
        try { inst = panes[0].getAttribute("data-extension-view-instance"); } catch (e1) { inst = null; }
        if (inst === instanceId) return;   // 绑定确认：视图已由扩展进程打开，浮层不再做任何事
      }
      if (Date.now() >= deadline) {
        zuSaFails();
        zuSaHint("binding_unverified");
        return;
      }
      if (typeof setTimeout !== "function") return;
      zuSaRecheckT = setTimeout(tick, ZU_SA_RECHECK_TICK);
      if (zuSaRecheckT && typeof zuSaRecheckT.unref === "function") zuSaRecheckT.unref();
    };
    tick();
  }
  function zuSaOnAck(result) {
    try {
      var st = result && typeof result === "object" ? result.status : null;
      if (st === "bound") {
        if (typeof result.instanceId === "string" && result.instanceId) { zuSaStartRecheck(result.instanceId); return; }
        zuSaFails();
        zuSaHint("binding_unverified");
        return;
      }
      if (st === "superseded") return;   // 静默：已被更新的一次发起取代
      if (st === "failed") { zuSaHint(typeof result.reason === "string" ? result.reason : ""); return; }
      if (st === "timeout" || st === "busy" || st === "multi_window" || st === "unavailable" || st === "bad_request") {
        zuSaHint(st);
        return;
      }
      zuSaHint("");   // 未知状态按不可用兜底（不弹错误界面）
    } catch (e) { zuSaFails(); }
  }
  /* 激活（§3.4）：重确认能力门与代际、消费项上的行身份、组装 Scope、发起 assets-open，
   * 最后向菜单派发 Escape（宿主收菜单并把焦点还给触发行；键盘桥的 Enter 走同一条链） */
  function zuSaActivate(item) {
    if (stale() || !zuSaOn || !zuSaCaps()) return;
    var rec = zuSaTakeItemRec(item);
    if (!rec) return;
    var scope = rec.kind === "project"
      ? { kind: "project", host: "zcode", hostId: "local", projectId: rec.projectId }
      : { kind: "session", host: "zcode", hostId: "local", sessionId: rec.taskId, workspaceKey: rec.workspaceKey };
    var s = "";
    try { s = JSON.stringify(scope); } catch (eJ) { zuSaFails(); return; }
    if (!s || zuSaUtf8Len(s) > ZU_SA_SCOPE_MAX) { zuSaFails(); return; }   // 组装后超 2 KiB（UTF-8 字节，与主桥同口径）即不发
    zuSaInflight = null;   // 同窗口只认最新一次发起：更早的在途请求本地作废
    var rid = "";
    try {
      rid = pluginRequest("assets-open", { scope: scope }, function (result) {
        if (!zuSaInflight || zuSaInflight.id !== rid) return;   // 迟到的旧回执一律忽略
        zuSaInflight = null;
        zuSaOnAck(result);
      });
    } catch (eReq) { zuSaFails(); return; }
    if (rid) zuSaInflight = { id: rid };
    try {
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    } catch (eEsc) { }
  }
  function zuSaIndexOf(list, el) {
    for (var i = 0; i < list.length; i++) if (list[i] === el) return i;
    return -1;
  }
  function zuSaBlock(e) {
    try { if (e && typeof e.preventDefault === "function") e.preventDefault(); } catch (e1) { }
    try { if (e && typeof e.stopPropagation === "function") e.stopPropagation(); } catch (e2) { }
  }
  /* 键盘桥（§3.7）：注入项不是 Radix collection 成员，宿主方向键不会走到它——只做接手、交还、
   * 激活三件事，其余按键（含 Escape、Tab）一律不拦 */
  function zuSaOnKeyDown(e) {
    if (stale() || !zuSaOn || !zuSaCaps()) return;
    var k = e && typeof e.key === "string" ? e.key : "";
    if (k !== "ArrowDown" && k !== "ArrowUp" && k !== "Enter" && k !== " ") return;
    var ae = null;
    try { ae = document.activeElement; } catch (eDoc) { ae = null; }
    if (!ae || typeof ae.getAttribute !== "function") return;
    var ours = null;
    try { ours = ae.getAttribute(ZU_SA_ATTR) === "1" ? ae : null; } catch (eAttr) { ours = null; }
    var menu = zuSaSafeClosest(ae, ZU_SA_MENU_SEL);
    if (!ours && !menu) return;
    var items = null;
    try { items = menu ? menu.querySelectorAll("[role='menuitem']") : null; } catch (eQ) { items = null; }
    if (ours) {
      if (k === "Enter" || k === " ") {
        zuSaBlock(e);
        zuSaActivate(ae);
        return;
      }
      zuSaBlock(e);
      var idx = items ? zuSaIndexOf(items, ae) : -1;
      var nxt = idx >= 0 ? (k === "ArrowDown" ? items[idx + 1] : idx > 0 ? items[idx - 1] : null) : null;
      if (nxt) {
        try { ae.removeAttribute("data-highlighted"); } catch (eH1) { }
        try { if (typeof nxt.focus === "function") nxt.focus(); } catch (eH2) { }   // focus 即让宿主重新接管高亮
      }
      return;
    }
    /* 接手：焦点在前一个宿主菜单项（高亮中）、按下 ArrowDown 且它的下一个菜单项是我们 */
    if (k !== "ArrowDown" || !menu) return;
    var mine = null;
    try { mine = menu.querySelector("[" + ZU_SA_ATTR + "]"); } catch (eQ2) { mine = null; }
    if (!mine || !items) return;
    var at = zuSaIndexOf(items, ae);
    if (at < 0 || items[at + 1] !== mine) return;
    var lit = null;
    try { lit = ae.getAttribute("data-highlighted"); } catch (eH3) { lit = null; }
    if (lit === null) return;   // 该项须处于高亮态
    zuSaBlock(e);
    try { ae.removeAttribute("data-highlighted"); } catch (eH4) { }
    try { mine.setAttribute("data-highlighted", ""); } catch (eH5) { }
    try { if (typeof mine.focus === "function") mine.focus(); } catch (eH6) { }
  }
  function zuSaAttach() {
    if (zuSaOn) return;
    zuSaOn = true;
    try {
      if (document.body) {
        zuSaObserver = new MutationObserver(zuSaSchedule);
        zuSaObserver.observe(document.body, { childList: true });   // 仅直属：portal 进出 body 才触发
      }
    } catch (e) { zuSaObserver = null; }
    try { document.addEventListener("contextmenu", zuSaOnCtx, true); } catch (e2) { }
    try { document.addEventListener("pointerdown", zuSaOnPointerDown, true); } catch (e3) { }
    try { document.addEventListener("keydown", zuSaOnKeyDown, true); } catch (e4) { }
    try { zuSaScan(); } catch (e5) { zuSaFails(); }   // 开启与热重载重注入后立即补一次扫描（跨代际存活的已开菜单）
  }
  function zuSaDetach() {
    var wasOn = zuSaOn;
    if (zuSaObserver) { try { zuSaObserver.disconnect(); } catch (e) { } }
    zuSaObserver = null;
    if (zuSaRaf && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(zuSaRaf); } catch (e2) { } }
    zuSaRaf = 0;
    try { document.removeEventListener("contextmenu", zuSaOnCtx, true); } catch (e3) { }
    try { document.removeEventListener("pointerdown", zuSaOnPointerDown, true); } catch (e4) { }
    try { document.removeEventListener("keydown", zuSaOnKeyDown, true); } catch (e5) { }
    zuSaStopRecheck();
    zuSaToastClose();
    zuSaRec = null;
    zuSaInflight = null;
    zuSaOn = false;
    if (wasOn) zuSaRemoveItems();   // 已打开的菜单里不留入口
  }
  /* 能力门变化即挂/摘（状态帧包装回调）；关闭时零足迹：不挂监听与观察器、不扫描、不发请求 */
  function zuSaApply() {
    var want = !stale() && zuSaCaps();
    if (want && !zuSaOn) zuSaAttach();
    else if (!want && zuSaOn) zuSaDetach();
  }
  /* 状态帧感知：对 window.__zusagePluginUpdate 做一次性包装（01 分片每代重写该入口，本代包装
   * 只包当代函数；dispose 按引用还原，绝不误伤新代） */
  function zuSaWrapPush() {
    if (zuSaWrapped) return;
    try {
      if (typeof window === "undefined" || !window) return;
      var orig = window.__zusagePluginUpdate;
      if (typeof orig !== "function" || orig.__zuSa === true) return;
      var wrapped = function (s) {
        try { orig(s); } finally { try { zuSaApply(); } catch (eApply) { } }
      };
      wrapped.__zuSa = true;
      window.__zusagePluginUpdate = wrapped;
      zuSaOrigPush = orig;
      zuSaWrapped = wrapped;
    } catch (e) { }
  }
  /* 清掉文档里本功能的注入项：能力门关闭时不让已打开的菜单留入口（§2.2）；新代首次启动时上一代
   * 留下的项的监听属于旧闭包（点了没反应），先清再补扫（§3.8）。一次性查询，无常驻 */
  function zuSaRemoveItems() {
    try {
      var nodes = document.querySelectorAll("[" + ZU_SA_ATTR + "]");
      for (var i = 0; i < nodes.length; i++) {
        var p = nodes[i].parentNode;
        if (p && typeof p.removeChild === "function") p.removeChild(nodes[i]);
      }
    } catch (e) { }
  }
  /* 上一代异常残留的提示节点兜底清理（一次性查询，无常驻） */
  function zuSaSweepToast() {
    try {
      if (typeof document === "undefined" || !document || typeof document.querySelectorAll !== "function") return;
      var old = document.querySelectorAll(".zu-sa-tip");
      for (var i = 0; i < old.length; i++) {
        var p = old[i].parentNode;
        if (p && typeof p.removeChild === "function") p.removeChild(old[i]);
      }
    } catch (e) { }
  }
  function zuSessionAssetsBoot() {
    if (!zuSaBooted) {
      zuSaBooted = true;
      zuSaSweepToast();
      zuSaRemoveItems();   // 上一代留下的注入项先清，下面的补扫按本代的身份重新注入
    }
    zuSaWrapPush();
    zuSaApply();
  }
  function zuSessionAssetsDispose() {
    zuSaDetach();
    try {
      if (zuSaWrapped && typeof window !== "undefined" && window && window.__zusagePluginUpdate === zuSaWrapped) {
        window.__zusagePluginUpdate = zuSaOrigPush;   // 仅还原本代包装：新代已覆盖时不误伤
      }
    } catch (e) { }
    zuSaWrapped = null;
    zuSaOrigPush = null;
  }
