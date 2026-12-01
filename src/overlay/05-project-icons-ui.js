  /* ---------- issue #549 项目自定义图标 · UI（specs/project-custom-icons.md §5.3–§5.7） ----------
   * 三个入口 + 统一 picker：① 项目右键/「…」菜单「更改项目图标」（克隆宿主 menuitem 只借外观，
   * 剥身份属性；键盘导航不经 Radix 集合为 v486 同款已知取舍，键盘路径=②编辑弹窗按钮）；
   * ② 编辑项目弹窗（portal 含 virtual-project-name）内名称行末小图标按钮——身份经「最近点击
   * 的本地项目行」绑定（所有编辑入口都在行/菜单内，click 捕获统一记录；绑定失败不出现按钮，
   * fail-closed）；③ picker（document 单例 .zu-pico-ov 全屏遮罩+卡片）：草稿模型、双 Tab、
   * 搜索、roving tabindex、Escape 只关本层、焦点回归、失败/冲突文案与重试。
   * 提交语义（Mode B，D005）：「应用图标」对既有项目立即独立提交，明确不改名称/文件夹；
   * 未 Apply 的草稿随关闭丢弃；新建项目无 ID=无身份绑定=无写入口。 */
  var ZU_PICO_UI_WINDOW_MS = 8000;
  var ZU_PICO_MENU_ATTR = "data-zusage-pico-menu";
  var ZU_PICO_RESET_ATTR = "data-zusage-pico-reset";
  /* 调色板图标（lucide palette 几何）：createElementNS 逐属性构建——UI 棘轮 inline-svg
   * 规则禁止模板 <svg 字面量，几何常量与登记库同源白名单（属名 t + 安全属性名）。 */
  var ZU_PICO_ICON_GEO = [
    { t: "path", d: "M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" },
    { t: "circle", cx: "13.5", cy: "6.5", r: ".5", fill: "currentColor" },
    { t: "circle", cx: "17.5", cy: "10.5", r: ".5", fill: "currentColor" },
    { t: "circle", cx: "6.5", cy: "12.5", r: ".5", fill: "currentColor" },
    { t: "circle", cx: "8.5", cy: "7.5", r: ".5", fill: "currentColor" }
  ];
  var ZU_PICO_ICON_ATTR = /^(d|cx|cy|r|fill)$/;
  function zuPicoPaletteIcon() {
    try {
      var svg = document.createElementNS(ZU_PICO_SVG_NS, "svg");
      svg.setAttribute("xmlns", ZU_PICO_SVG_NS);
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.5");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      for (var i = 0; i < ZU_PICO_ICON_GEO.length; i++) {
        var it = ZU_PICO_ICON_GEO[i];
        var node = document.createElementNS(ZU_PICO_SVG_NS, it.t);
        for (var ak in it) {
          if (ak === "t" || !Object.prototype.hasOwnProperty.call(it, ak)) continue;
          if (!ZU_PICO_ICON_ATTR.test(ak)) return null;
          node.setAttribute(ak, it[ak]);
        }
        svg.appendChild(node);
      }
      return svg;
    } catch (e) { return null; }
  }
  var ZU_PICO_STYLE_ID = "zu-pico-style";
  var zuPicoCtx = null, zuPicoCtxAt = 0, zuPicoClick = null, zuPicoClickAt = 0;
  /* 菜单归属身份：UiScan 解析每个项目菜单的行身份时记录（官方 ProjectMenuItems 渲染的
   * 菜单项只有 data-testid、不带 data-project-id/host——R1 审查实证）。「菜单→原生编辑
   * 项目」路径的编辑弹窗绑定靠这份记录；点击行/菜单项的实时记录优先于它。 */
  var zuPicoMenuIdent = null, zuPicoMenuIdentAt = 0;
  function zuPicoIdentOfRow(row) {
    try {
      var host = zuPicoHostOf(row), id = zuPicoIdOf(row);
      return (host === "local" && id) ? { host: host, id: id } : null;
    } catch (e) { return null; }
  }
  function zuPicoFreshRec(rec, at) {
    return !!(rec && (Date.now() - at) < ZU_PICO_UI_WINDOW_MS && zuPicoIdentOfRow(rec));
  }
  /* 来源行记录：右键（菜单路径）与任意点击（编辑弹窗绑定路径）。仅记录本地项目行；
   * 行/管理行/composer 项点击经 closest [data-project-id] 回溯；宿主菜单项不带身份属性
   * （官方 ProjectMenuItems 实证），这类点击清掉旧记录，绑定回落 zuPicoMenuIdent。 */
  function zuPicoOnDown(e) {
    try {
      if (e && (e.button === 2 || e.pointerType === "touch" || e.pointerType === "pen")) {
        var row = e.target && e.target.closest ? e.target.closest('[data-testid="virtual-project-row"]') : null;
        zuPicoCtx = row; zuPicoCtxAt = row ? Date.now() : 0;
      }
    } catch (e2) { }
  }
  function zuPicoOnCtx(e) {
    try {
      var t = e && e.target;
      if (!(t && t.closest && t.closest("[data-radix-menu-content]"))) {
        var row = t && t.closest ? t.closest('[data-testid="virtual-project-row"]') : null;
        zuPicoCtx = row; zuPicoCtxAt = row ? Date.now() : 0;
      }
    } catch (e2) { }
  }
  function zuPicoOnClick(e) {
    try {
      var t = e && e.target;
      var row = t && t.closest ? t.closest("[data-project-id]") : null;
      var ident = zuPicoIdentOfRow(row);
      zuPicoClick = ident ? row : null; zuPicoClickAt = ident ? Date.now() : 0;
    } catch (e2) { }
  }
  try { document.addEventListener("pointerdown", zuPicoOnDown, true); } catch (e) { }
  try { document.addEventListener("contextmenu", zuPicoOnCtx, true); } catch (e) { }
  try { document.addEventListener("click", zuPicoOnClick, true); } catch (e) { }
  /* —— 样式（进程级单份，dispose 摘除；配色全走宿主 --color-* 变量，深浅色自动） —— */
  function zuPicoEnsureStyle() {
    if (document.getElementById(ZU_PICO_STYLE_ID)) return;
    try {
      var st = document.createElement("style");
      st.id = ZU_PICO_STYLE_ID;
      st.textContent =
        ".zu-pico-emoji{display:inline-flex;align-items:center;justify-content:center;font-size:var(--text-ui-base, var(--ui-font-size, 14px));line-height:1;}" +
        ".zu-pico-svg{width:16px;height:16px;display:block;}" +
        ".zu-pico-ov{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:var(--zu-ui-z-modal, 2147483647);display:flex;align-items:center;justify-content:center;-webkit-app-region:no-drag;}" +
        ".zu-pico-card{box-sizing:border-box;width:min(360px,calc(100vw - 24px));max-height:min(460px,calc(100vh - 32px));display:flex;flex-direction:column;background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));color:var(--zu-ui-c-text,var(--color-foreground,#fff));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.35);font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);-webkit-app-region:no-drag;padding:12px;}" +
        ".zu-pico-head{display:flex;align-items:center;gap:8px;margin-bottom:8px;}" +
        ".zu-pico-title{font-weight:600;}" +
        ".zu-pico-pname{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));font-size:calc(var(--ui-font-size, 14px) - 1px);}" +
        ".zu-pico-cur{flex:0 0 auto;}" +
        ".zu-pico-tabs{display:flex;gap:4px;margin-bottom:6px;}" +
        ".zu-pico-tab{flex:0 0 auto;padding:4px 10px;border-radius:8px;border:1px solid transparent;background:none;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));cursor:pointer;font:inherit;}" +
        ".zu-pico-tab[aria-selected=true]{color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:var(--color-accent,rgba(255,255,255,.08));border-color:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));}" +
        ".zu-pico-searchrow{display:flex;align-items:center;gap:6px;margin-bottom:6px;}" +
        ".zu-pico-search{flex:1 1 auto;box-sizing:border-box;padding:6px 8px;border-radius:8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));background:var(--zu-ui-c-bg,var(--color-background,#111));color:inherit;font:inherit;min-width:0;}" +
        ".zu-pico-clear{flex:0 0 auto;border:none;background:none;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));cursor:pointer;font:inherit;padding:4px;}" +
        ".zu-pico-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(38px,1fr));gap:4px;overflow:auto;flex:1 1 auto;min-height:80px;align-content:start;padding:2px;}" +
        ".zu-pico-cell{box-sizing:border-box;width:100%;aspect-ratio:1/1;min-height:34px;display:flex;align-items:center;justify-content:center;border-radius:8px;border:1px solid transparent;background:none;color:inherit;cursor:pointer;padding:0;}" +
        ".zu-pico-cell:hover{background:var(--color-accent,rgba(255,255,255,.08));}" +
        ".zu-pico-cell[aria-pressed=true]{border-color:var(--zu-ui-c-primary,var(--color-primary,#3b82f6));background:var(--color-accent,rgba(255,255,255,.08));}" +
        ".zu-pico-cell:focus-visible{outline:2px solid var(--zu-ui-c-primary,var(--color-primary,#3b82f6));outline-offset:1px;}" +
        ".zu-pico-empty{grid-column:1/-1;text-align:center;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));padding:18px 0;}" +
        ".zu-pico-status{min-height:16px;color:var(--zu-ui-c-danger,var(--color-destructive,#f87171));font-size:var(--text-ui-sm, calc(var(--ui-font-size, 14px) - 2px));margin-bottom:4px;}" +
        ".zu-pico-foot{display:flex;gap:8px;justify-content:flex-end;align-items:center;}" +
        ".zu-pico-btn{padding:6px 12px;border-radius:8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));background:none;color:inherit;cursor:pointer;font:inherit;}" +
        ".zu-pico-btn:hover{background:var(--color-accent,rgba(255,255,255,.08));}" +
        ".zu-pico-btn[disabled]{opacity:.5;cursor:default;}" +
        ".zu-pico-btn-primary{background:var(--zu-ui-c-primary,var(--color-primary,#3b82f6));border-color:var(--zu-ui-c-primary,var(--color-primary,#3b82f6));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#fff));}" +
        ".zu-pico-editbtn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;margin-left:6px;padding:0;border-radius:6px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));background:none;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#9ca3af));cursor:pointer;flex:0 0 auto;vertical-align:middle;}" +
        ".zu-pico-editbtn:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:var(--color-accent,rgba(255,255,255,.08));}" +
        ".zu-pico-menu-ico{width:16px;height:16px;flex:0 0 auto;}";
      document.head.appendChild(st);
    } catch (e) { }
  }
  /* —— picker（document 单例） —— */
  var zuPicoPk = null;   // {ov,card,ident,draft,tab,q,busy,err,closed,trigger,cells,idx}
  function zuPicoPkErrText(code) {
    if (code === "conflict") return L("此项目图标已在其他窗口更改，请重新载入后选择。", "This project's icon was changed in another window. Reload and pick again.");
    if (code === "disabled") return L("项目图标功能当前已关闭。", "Project icons are currently disabled.");
    if (code === "corrupt") return L("项目图标配置文件已损坏，为保护数据已暂停写入。", "The project icon config file is corrupted; writes are paused to protect your data.");
    if (code === "unsupported-schema") return L("项目图标配置由更新版本写入，本版无法修改。", "The project icon config was written by a newer version and cannot be modified here.");
    if (code === "busy") return L("另一个写入仍在进行，请稍后重试。", "Another write is in progress; try again shortly.");
    if (code === "limit") return L("图标映射数量已达上限。", "The icon mapping limit has been reached.");
    if (code === "timeout") return L("写入未在时限内完成，请重试。", "The write did not finish in time; try again.");
    return L("保存失败，请重试。", "Saving failed; try again.");
  }
  function zuPicoPkClose() {
    var pk = zuPicoPk;
    if (!pk) return;
    zuPicoPk = null;
    pk.closed = true;
    try { document.removeEventListener("keydown", zuPicoPkKey, true); } catch (e) { }
    try { if (pk.ov && pk.ov.parentElement) pk.ov.parentElement.removeChild(pk.ov); } catch (e) { }
    try { if (pk.trigger && pk.trigger.isConnected && typeof pk.trigger.focus === "function") pk.trigger.focus(); } catch (e) { }
  }
  function zuPicoPkKey(e) {
    var pk = zuPicoPk;
    if (!pk) return;
    try {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); zuPicoPkClose(); return; }
      /* 搜索框等输入控件的按键原样放行（光标移动/行首尾/IME/Tab 出走），仅 Escape 已在
       * 上方拦截（R1 Reviewer C-MAJOR2：曾全局 preventDefault 劫持输入框方向键）。 */
      var t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (e.key === "Tab" && pk.card) {
        var focusables = pk.card.querySelectorAll("button:not([disabled]),input");
        if (!focusables.length) return;
        var first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && (e.target === first)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (e.target === last)) { e.preventDefault(); first.focus(); }
        return;
      }
      var dir = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      var jump = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!dir && !jump) {
        if (e.key === "Home" && pk.cells.length) { e.preventDefault(); pk.idx = 0; zuPicoPkFocusCell(); }
        if (e.key === "End" && pk.cells.length) { e.preventDefault(); pk.idx = pk.cells.length - 1; zuPicoPkFocusCell(); }
        return;
      }
      if (!pk.cells.length) return;
      e.preventDefault();
      var cols = 8;
      try { cols = Math.max(1, Math.floor((pk.grid.clientWidth || 300) / 42)); } catch (e2) { }
      var next = pk.idx + (jump ? jump * cols : dir);
      if (next < 0) next = 0;
      if (next > pk.cells.length - 1) next = pk.cells.length - 1;
      pk.idx = next;
      zuPicoPkFocusCell();
    } catch (e3) { }
  }
  function zuPicoPkFocusCell() {
    var pk = zuPicoPk;
    if (!pk) return;
    for (var i = 0; i < pk.cells.length; i++) {
      var c = pk.cells[i];
      try { c.tabIndex = i === pk.idx ? 0 : -1; } catch (e) { }
    }
    try { if (pk.cells[pk.idx]) pk.cells[pk.idx].focus(); } catch (e) { }
  }
  function zuPicoPkRender() {
    var pk = zuPicoPk;
    if (!pk) return;
    try {
      var cur = zuPicoStore.entryOf(pk.ident.host, pk.ident.id);
      var curVal = cur ? cur.icon : "";
      /* 草稿预览 */
      var pv = pk.card.querySelector(".zu-pico-cur");
      while (pv.firstChild) pv.removeChild(pv.firstChild);
      var pvVal = pk.draft.kind === "value" ? pk.draft.value : curVal;
      if (pvVal) { var g = zuPicoGlyphEl(pvVal); if (g) pv.appendChild(g); }
      /* Tab */
      var tabs = pk.card.querySelectorAll(".zu-pico-tab");
      for (var t = 0; t < tabs.length; t++) tabs[t].setAttribute("aria-selected", tabs[t].getAttribute("data-tab") === pk.tab ? "true" : "false");
      /* 网格 */
      var grid = pk.grid;
      while (grid.firstChild) grid.removeChild(grid.firstChild);
      pk.cells = [];
      pk.idx = 0;
      var list = zuPicoSearch(pk.tab, pk.q[pk.tab]);
      for (var i = 0; i < list.length; i++) {
        var entry = list[i];
        var val = pk.tab === "emoji" ? entry.v : ZU_PICO_LUCIDE_PREFIX + entry.k;
        var cell = document.createElement("button");
        cell.type = "button";
        cell.className = "zu-pico-cell";
        cell.setAttribute("aria-pressed", pk.draft.kind === "value" && pk.draft.value === val ? "true" : "false");
        var title = pk.tab === "emoji" ? (entry.zh || entry.v) : (entry.zh || entry.k);
        cell.setAttribute("aria-label", title);
        cell.tabIndex = i === 0 ? 0 : -1;
        var glyph = zuPicoGlyphEl(val);
        if (glyph) cell.appendChild(glyph);
          (function (v) {
          cell.addEventListener("click", function () {
            pk.draft = { kind: "value", value: v };
            pk.err = "";
            for (var c = 0; c < pk.cells.length; c++) pk.cells[c].setAttribute("aria-pressed", pk.cells[c] === cell ? "true" : "false");
            zuPicoPkRender();
          });
        })(val);
        grid.appendChild(cell);
        pk.cells.push(cell);
      }
      if (!list.length) {
        var empty = document.createElement("div");
        empty.className = "zu-pico-empty";
        empty.textContent = L("没有找到匹配的图标", "No matching icons found");
        grid.appendChild(empty);
      }
      /* 搜索框回填 */
      var search = pk.card.querySelector(".zu-pico-search");
      if (document.activeElement !== search) search.value = pk.q[pk.tab];
      /* 恢复默认：无当前映射且草稿已是默认 → 禁用 */
      var resetBtn = pk.card.querySelector(".zu-pico-reset");
      if (resetBtn) resetBtn.disabled = !(curVal || pk.draft.kind === "value");
      /* 状态行与 Apply 文案 */
      pk.card.querySelector(".zu-pico-status").textContent = pk.err || "";
      var applyBtn = pk.card.querySelector(".zu-pico-apply");
      if (applyBtn) applyBtn.disabled = !!pk.busy;
    } catch (e) { zuPicoFails(); }
  }
  function zuPicoPkApply() {
    var pk = zuPicoPk;
    if (!pk || pk.busy || pk.closed) return;
    var entry = zuPicoStore.entryOf(pk.ident.host, pk.ident.id);
    var expected = entry ? entry.rev : null;
    pk.busy = true;
    pk.err = "";
    zuPicoPkRender();
    var done = function (res) {
      if (pk.closed) return;   // 迟到回执：picker 已关闭（切项目/Escape），静默丢弃
      pk.busy = false;
      if (res && res.ok === true) { zuPicoPkClose(); return; }   // 广播驱动全 surface 对账
      var code = res && typeof res.error === "string" ? res.error : "io_error";
      if (code === "conflict") zuPicoStore.probe(true);   // 冲突：重读真值，草稿保留
      pk.err = zuPicoPkErrText(code);
      zuPicoPkRender();
    };
    if (pk.draft.kind === "value") zuPicoStore.set(pk.ident.host, pk.ident.id, pk.draft.value, expected, done);
    else zuPicoStore.reset(pk.ident.host, pk.ident.id, expected, done);
  }
  function zuPicoPickerOpen(ident, trigger) {
    try {
      if (!ident || !zuPicoStore.ready()) { zuPicoStore.probe(true); return; }
      zuPicoEnsureStyle();
      zuPicoPkClose();   // 单例：重复打开先收旧的（同一 picker 实例语义）
      var ov = document.createElement("div");
      ov.className = "zu-pico-ov";
      var card = document.createElement("div");
      card.className = "zu-pico-card";
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");
      card.setAttribute("aria-label", L("项目图标", "Project icon"));
      var pname = "";
      try {
        var rowEl = document.querySelector('[data-project-id="' + (ident.id || "").replace(/"/g, "") + '"]');
        var pn = rowEl && rowEl.closest ? rowEl.closest("[data-project-name]") || rowEl.querySelector("[data-project-name]") : null;
        pname = pn ? String(pn.getAttribute("data-project-name") || "") : "";
      } catch (e) { }
      var head = document.createElement("div");
      head.className = "zu-pico-head";
      var title = document.createElement("span");
      title.className = "zu-pico-title";
      title.textContent = L("项目图标", "Project icon");
      var pnameEl = document.createElement("span");
      pnameEl.className = "zu-pico-pname";
      if (pname) { pnameEl.textContent = pname; pnameEl.title = pname; }
      var cur = document.createElement("span");
      cur.className = "zu-pico-cur";
      var tabs = document.createElement("div");
      tabs.className = "zu-pico-tabs";
      tabs.setAttribute("role", "tablist");
      var tabDefs = [["emoji", L("表情", "Emoji")], ["lucide", L("图标", "Icons")]];
      for (var t = 0; t < tabDefs.length; t++) {
        var tb = document.createElement("button");
        tb.type = "button";
        tb.className = "zu-pico-tab";
        tb.setAttribute("role", "tab");
        tb.setAttribute("data-tab", tabDefs[t][0]);
        tb.textContent = tabDefs[t][1];
        (function (kind) {
          tb.addEventListener("click", function () { pk.tab = kind; pk.err = ""; zuPicoPkRender(); try { pk.card.querySelector(".zu-pico-search").focus(); } catch (e) { } });
        })(tabDefs[t][0]);
        tabs.appendChild(tb);
      }
      var srow = document.createElement("div");
      srow.className = "zu-pico-searchrow";
      var search = document.createElement("input");
      search.type = "text";
      search.className = "zu-pico-search";
      search.placeholder = L("搜索图标…", "Search icons…");
      search.setAttribute("aria-label", L("搜索图标", "Search icons"));
      search.addEventListener("input", function () { pk.q[pk.tab] = search.value; zuPicoPkRender(); });
      var clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "zu-pico-clear";
      clearBtn.textContent = L("清空", "Clear");
      clearBtn.addEventListener("click", function () { pk.q[pk.tab] = ""; zuPicoPkRender(); try { search.focus(); } catch (e) { } });
      srow.appendChild(search); srow.appendChild(clearBtn);
      var grid = document.createElement("div");
      grid.className = "zu-pico-grid";
      grid.setAttribute("role", "group");
      grid.setAttribute("aria-label", L("图标列表", "Icon list"));
      var status = document.createElement("div");
      status.className = "zu-pico-status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      var foot = document.createElement("div");
      foot.className = "zu-pico-foot";
      var resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "zu-pico-btn zu-pico-reset";
      resetBtn.textContent = L("恢复默认", "Reset to default");
      resetBtn.addEventListener("click", function () { pk.draft = { kind: "none" }; pk.err = ""; zuPicoPkRender(); });
      var cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "zu-pico-btn";
      cancelBtn.textContent = L("取消", "Cancel");
      cancelBtn.addEventListener("click", function () { zuPicoPkClose(); });
      var applyBtn = document.createElement("button");
      applyBtn.type = "button";
      applyBtn.className = "zu-pico-btn zu-pico-btn-primary zu-pico-apply";
      applyBtn.textContent = L("应用图标", "Apply icon");
      applyBtn.title = L("仅应用图标，不修改名称或文件夹", "Applies the icon only; name and folders are untouched");
      applyBtn.addEventListener("click", function () { zuPicoPkApply(); });
      foot.appendChild(resetBtn); foot.appendChild(cancelBtn); foot.appendChild(applyBtn);
      head.appendChild(title); head.appendChild(pnameEl); head.appendChild(cur);
      card.appendChild(head); card.appendChild(tabs); card.appendChild(srow); card.appendChild(grid); card.appendChild(status); card.appendChild(foot);
      ov.appendChild(card);
      ov.addEventListener("mousedown", function (e) { try { if (e.target === ov) zuPicoPkClose(); } catch (e2) { } });
      var curEntry = zuPicoStore.entryOf(ident.host, ident.id);
      var pk = {
        ov: ov, card: card, grid: grid, cells: [], idx: 0,
        ident: ident, trigger: trigger || null,
        draft: curEntry ? { kind: "value", value: curEntry.icon } : { kind: "none" },
        tab: "emoji", q: { emoji: "", lucide: "" },
        busy: false, err: "", closed: false
      };
      zuPicoPk = pk;
      document.body.appendChild(ov);
      document.addEventListener("keydown", zuPicoPkKey, true);
      zuPicoPkRender();
      try { search.focus(); } catch (e) { }
    } catch (e) { zuPicoFails(); }
  }
  /* —— 菜单项与编辑弹窗注入（portal 扫描；幂等；宿主改版 fail-closed） —— */
  function zuPicoMenuTemplate(menu) {
    return menu.querySelector('[data-testid="virtual-project-worktrees"]') || menu.querySelector("[role='menuitem']");
  }
  function zuPicoBuildMenuItem(tmpl, ident, isReset) {
    if (!tmpl || typeof tmpl.cloneNode !== "function") return null;
    var item;
    try { item = tmpl.cloneNode(true); } catch (e) { return null; }
    var strip = ["data-testid", "data-radix-collection-item", "data-orientation", "id"];
    for (var i = 0; i < strip.length; i++) { try { item.removeAttribute(strip[i]); } catch (e) { } }
    try {
      item.setAttribute(isReset ? ZU_PICO_RESET_ATTR : ZU_PICO_MENU_ATTR, "1");
      item.setAttribute("tabindex", "-1");
      while (item.firstChild) item.removeChild(item.firstChild);
      var mico = zuPicoPaletteIcon();
      if (mico) { mico.setAttribute("class", "zu-pico-menu-ico"); item.appendChild(mico); }
      item.appendChild(document.createTextNode(isReset ? L("恢复默认图标", "Reset project icon") : L("更改项目图标", "Change project icon")));
    } catch (e) { return null; }
    try {
      item.addEventListener("click", function (ev) {
        try { ev.stopPropagation(); ev.preventDefault(); } catch (e) { }
        var id2 = ident;
        try {
          item.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        } catch (e) { }
        if (isReset) {
          /* 显式确认后的单项目复位（禁止误删全部；走同一存储动作） */
          var entry = zuPicoStore.entryOf(id2.host, id2.id);
          if (!entry) return;
          var doReset = function () {
            zuPicoStore.reset(id2.host, id2.id, entry.rev, function (res) {
              if (res && res.ok === true) return;   // 成功由广播统一驱动各窗对账
              if (res && res.error === "conflict") zuPicoStore.probe(true);   // 快照过期：重读真值，下次菜单按新状态渲染
              try { var f = FATAL.picoErr || (FATAL.picoErr = { n: 0 }); f.n++; } catch (e) { }
            });
          };
          if (typeof zuConfirm === "function") {
            zuConfirm(L("恢复默认图标", "Reset project icon"), L("将移除该项目已设置的自定义图标，其余项目不受影响。", "Removes this project's custom icon; other projects are unaffected."), L("恢复默认", "Reset"), doReset);
          } else {
            doReset();
          }
          return;
        }
        setTimeout(function () { if (!stale()) zuPicoPickerOpen(id2, null); }, 0);   // 先收菜单再开 picker，避免两层同收/点击穿透
      });
      item.addEventListener("mouseenter", function () {
        try {
          var menu = item.closest("[data-radix-menu-content]");
          var lit = menu ? menu.querySelectorAll("[data-highlighted]") : [];
          for (var m = 0; m < lit.length; m++) lit[m].removeAttribute("data-highlighted");
        } catch (e) { }
        item.setAttribute("data-highlighted", "");
      });
      item.addEventListener("mouseleave", function () { try { item.removeAttribute("data-highlighted"); } catch (e) { } });
    } catch (e) { return null; }
    return item;
  }
  function zuPicoEditorButtonInject(portal) {
    try {
      var input = portal.querySelector('[data-testid="virtual-project-name"]');
      if (!input) return;
      if (portal.querySelector("[data-zusage-pico-editbtn]")) return;   // 幂等
      var ident = null;
      if (zuPicoFreshRec(zuPicoClick, zuPicoClickAt)) ident = zuPicoIdentOfRow(zuPicoClick);   // 行内点击实时记录优先
      /* zuPicoMenuIdent 是纯 {host,id} 对象（非元素），不能过 zuPicoFreshRec 的元素校验——
       * 只查时效（R1 Reviewer C-MAJOR1：曾误走元素路径致回落链恒 false）。 */
      if (!ident && zuPicoMenuIdent && (Date.now() - zuPicoMenuIdentAt) < ZU_PICO_UI_WINDOW_MS) ident = zuPicoMenuIdent;
      if (!ident || !zuPicoStore.ready()) return;   // 身份绑定失败：不出现按钮（fail-closed）
      var parent = input.parentElement;
      if (!parent) return;
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "zu-pico-editbtn";
      btn.setAttribute("data-zusage-pico-editbtn", "1");
      btn.setAttribute("aria-label", L("更改项目图标", "Change project icon"));
      btn.title = L("仅应用图标，不修改名称或文件夹", "Applies the icon only; name and folders are untouched");
      var curIcon = zuPicoStore.iconOf(ident.host, ident.id);
      var ico = curIcon && zuPicoGlyphEl(curIcon);
      if (ico) {
        ico.style.maxWidth = "16px";
        ico.style.maxHeight = "16px";
        btn.appendChild(ico);
      } else {
        var spico = zuPicoPaletteIcon();
        if (spico) { spico.style.width = "16px"; spico.style.height = "16px"; btn.appendChild(spico); }
      }
      btn.addEventListener("click", function () {
        try { zuPicoPickerOpen(ident, btn); } catch (e) { }
      });
      parent.appendChild(btn);
    } catch (e) { zuPicoFails(); }
  }
  function zuPicoUiScan() {
    if (stale()) return;
    var canWrite = zuPicoStore.ready();
    try {
      var menus = document.querySelectorAll('[data-radix-menu-content][role="menu"]');
      for (var i = 0; i < menus.length; i++) {
        var menu = menus[i];
        var hasProj = false;
        try { hasProj = !!menu.querySelector("[data-testid^='virtual-project-']"); } catch (e) { }
        if (!hasProj) continue;
        var ident = null;
        var isCtx = !!menu.querySelector(ZU_OPF_FILES_SEL);
        if (isCtx) {
          ident = zuPicoFreshRec(zuPicoCtx, zuPicoCtxAt) ? zuPicoIdentOfRow(zuPicoCtx) : null;
        } else {
          var labelled = menu.getAttribute("aria-labelledby");
          var trig = labelled ? document.getElementById(String(labelled).split(/\s+/)[0]) : null;
          ident = zuPicoIdentOfRow(trig);
        }
        if (!ident) continue;
        zuPicoMenuIdent = ident; zuPicoMenuIdentAt = Date.now();   // 记录菜单归属（编辑弹窗绑定回退源）
        var setIcon = zuPicoStore.iconOf(ident.host, ident.id);
        var existing = menu.querySelector("[" + ZU_PICO_MENU_ATTR + "]");
        var existingReset = menu.querySelector("[" + ZU_PICO_RESET_ATTR + "]");
        if (!canWrite) {
          try { if (existing && existing.parentElement) existing.parentElement.removeChild(existing); } catch (e) { }
          try { if (existingReset && existingReset.parentElement) existingReset.parentElement.removeChild(existingReset); } catch (e) { }
          continue;
        }
        if (!existing) {
          var tmpl = zuPicoMenuTemplate(menu);
          var item = zuPicoBuildMenuItem(tmpl, ident, false);
          if (item) {
            var editItem = menu.querySelector('[data-testid="virtual-project-edit"]');
            if (editItem && editItem.parentElement === menu) {
              var after = editItem.nextElementSibling;
              if (after && after.hasAttribute && after.hasAttribute(ZU_PICO_RESET_ATTR)) after = after.nextElementSibling;
              if (after) menu.insertBefore(item, after); else menu.appendChild(item);
            } else if (tmpl && tmpl.parentElement === menu) menu.insertBefore(item, tmpl);
            else menu.appendChild(item);
          }
        }
        if (setIcon) {
          if (!existingReset) {
            var tmpl2 = zuPicoMenuTemplate(menu);
            var item2 = zuPicoBuildMenuItem(tmpl2, ident, true);
            if (item2) {
              var mine = menu.querySelector("[" + ZU_PICO_MENU_ATTR + "]");
              if (mine && mine.parentElement === menu) mine.insertAdjacentElement("afterend", item2);
              else menu.appendChild(item2);
            }
          }
        } else if (existingReset && existingReset.parentElement) {
          existingReset.parentElement.removeChild(existingReset);
        }
      }
      /* 编辑项目弹窗（Radix Dialog portal，body 直属层） */
      var portals = document.querySelectorAll('[data-testid="virtual-project-name"]');
      for (var p = 0; p < portals.length; p++) {
        var host2 = portals[p].closest ? portals[p].closest("body > *") : null;
        if (host2) zuPicoEditorButtonInject(host2);
      }
    } catch (e) { zuPicoFails(); }
  }
  /* —— 设置面板同步（document 级：勾选态/置灰/提示文案读 store 真值） —— */
  function zuPicoUiSyncSettings() {
    try {
      var boxes = document.querySelectorAll(".zu-pico-enable");
      for (var i = 0; i < boxes.length; i++) {
        var b = boxes[i];
        b.checked = zuPicoStore.get().enabled === true;
        b.disabled = zuPicoStore.get().supported !== true;
      }
      var status = document.querySelectorAll(".zu-pico-status-line");
      var st = zuPicoStore.get();
      for (var j = 0; j < status.length; j++) {
        status[j].textContent = st.supported === false
          ? L("需要更新/重启 ZCode 才能使用（主进程冷文件未加载新版）。", "Needs a ZCode update/restart (the new main-process file is not loaded yet).")
          : (st.state === "corrupt"
            ? L("项目图标配置文件已损坏，已暂停写入；可手动检查运行目录 project-icons.json。", "The project icon config file is corrupted; writes are paused. Inspect project-icons.json in the plugin runtime directory.")
            : (st.state === "unsupported-schema"
              ? L("配置由更新版本写入，本版只读。", "Config was written by a newer version; read-only in this version.")
              : ""));
      }
    } catch (e) { }
  }
  function zuPicoUiDispose() {
    try { document.removeEventListener("pointerdown", zuPicoOnDown, true); } catch (e) { }
    try { document.removeEventListener("contextmenu", zuPicoOnCtx, true); } catch (e) { }
    try { document.removeEventListener("click", zuPicoOnClick, true); } catch (e) { }
    try {
      var menus = document.querySelectorAll("[" + ZU_PICO_MENU_ATTR + "],[" + ZU_PICO_RESET_ATTR + "]");
      for (var i = 0; i < menus.length; i++) { if (menus[i].parentElement) menus[i].parentElement.removeChild(menus[i]); }
    } catch (e) { }
    try {
      var btns = document.querySelectorAll("[data-zusage-pico-editbtn]");
      for (var b = 0; b < btns.length; b++) { if (btns[b].parentElement) btns[b].parentElement.removeChild(btns[b]); }
    } catch (e) { }
    zuPicoPkClose();
    zuPicoCtx = null; zuPicoCtxAt = 0; zuPicoClick = null; zuPicoClickAt = 0;
    zuPicoMenuIdent = null; zuPicoMenuIdentAt = 0;
  }
  /* —— 启动副作用（本分片是 05-project-icons-* 字典序最后一片，此前各片只留声明：
   *     glyph（g）先于 registry/store（r/s）加载，顶层执行会读到 var 提升后的 undefined，
   *     issue #55 同款陷阱，曾致整份 overlay 求值即崩——全源夹具实测抓到） ——
   * 移动端远控页（__zusageMobileMode）没有桌面主进程请求通道：探测请求永无回执且会把
   * probing 单飞永久卡住——整功能休眠（resmon 各分片同款早退惯例，R1 Reviewer C）。
   * 包 IIFE：分片被单独切片求值时顶层 return 非法，闭包内 return 处处合法。 */
  (function () {
    if (typeof window !== "undefined" && window.__zusageMobileMode === true) return;
    try {
      if (document.body) {
        zuPicoPortalObs = new MutationObserver(function () {
        if (stale()) return;
        if (zuPicoRaf) return;
        if (typeof requestAnimationFrame !== "function") { zuPicoPortalScan(); return; }
        zuPicoRaf = requestAnimationFrame(function () { zuPicoRaf = 0; zuPicoPortalScan(); });
      });
      zuPicoPortalObs.observe(document.body, { childList: true });   // 仅直属：portal/根级挂载才触发，不进聊天热路径
    }
  } catch (e) { zuPicoPortalObs = null; }
    zuPicoUnsub = zuPicoStore.subscribe(function () {
      if (stale()) return;
      if (zuPicoStore.surfacesActive()) { zuPicoTickStart(); zuPicoReconcileSoon(); }
      else { zuPicoTickStop(); zuPicoRestoreAll(); }
      try { if (typeof zuPicoUiSyncSettings === "function") zuPicoUiSyncSettings(); } catch (e) { }
    });
    /* typeof 守卫：切片沙箱（overlay-status-rotator 等夹具）不含 pluginRequest 桩——
     * 缺它时功能静默休眠（等价旧主进程降级），绝不因探测打断所在切片求值。
     * 变异验证：删除守卫 → rotator 套件 53 例红（ReferenceError，M9 击杀）。 */
    if (typeof pluginRequest === "function") zuPicoStore.probe(false);
  })();
