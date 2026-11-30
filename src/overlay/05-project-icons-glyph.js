  /* ---------- issue #549 项目自定义图标 · surface 适配与对账（specs/project-custom-icons.md §5.2/§7） ----------
   * 只增强已证实的三个槽位：侧栏项目行（virtual-project-row）、原生设置项目管理行
   * （project-management-row，身份属性是 data-project-id + data-host-id）、Composer 项目
   * 菜单项（composer-project-menu 内带 data-project-id 的项）。手法=相邻插入自有节点 +
   * 原生图标容器可逆隐藏（记录原 display），不 replaceChild、不改 React 属性；签名
   * host|id|value|代际 相同不重写，行身份变化先还原再重判；缺身份/远程/非法值一律还原原生。
   * 驱动：配置广播/开关即时对账 + portal 发现（菜单与编辑弹层）+ createVisibleInterval
   * 轻对账拍（仅「支持且开启且有配置」时运行，未配置零周期任务；标签页隐藏时停跑，
   * 切回可见经 onVisibilityResume 补拍）。 */
  var ZU_PICO_ROW_SELS = ['[data-testid="virtual-project-row"]', '[data-testid="project-management-row"]'];
  function zuPicoFails(fn) {
    try { var f = FATAL.picoErr || (FATAL.picoErr = { n: 0 }); f.n++; } catch (e) { }
  }
  function zuPicoHostOf(el) {
    try {
      var n = el && el.closest ? el.closest("[data-project-host],[data-host-id]") : null;
      return n ? String(n.getAttribute("data-project-host") || n.getAttribute("data-host-id") || "") : "";
    } catch (e) { return ""; }
  }
  function zuPicoIdOf(el) {
    try {
      var n = el && el.closest ? el.closest("[data-project-id]") : null;
      return n ? String(n.getAttribute("data-project-id") || "") : "";
    } catch (e) { return ""; }
  }
  /* 原生图标容器：行内第一个非自有 svg 的父元素；父元素含非空白文本（标签行/多列行）视为
   * 形态不符 fail-closed。宿主改版取不到时返回 null → 还原原生。 */
  function zuPicoNativeContainer(el) {
    try {
      var svgs = el.querySelectorAll("svg");
      for (var i = 0; i < svgs.length; i++) {
        var s = svgs[i];
        if (s.closest("[data-zusage-pico-glyph]")) continue;
        var p = s.parentElement;
        if (!p || p === el) continue;
        var text = String(p.textContent || "").replace(/\s+/g, "");
        if (text) continue;
        return p;
      }
    } catch (e) { }
    return null;
  }
  function zuPicoRestoreRow(row) {
    try {
      if (!row || !row.__zuPicoSig) return;
      var nat = row.querySelector("[data-zusage-pico-native]");
      if (nat) {
        nat.style.display = nat.__zuPicoPrevDisplay || "";
        try { delete nat.__zuPicoPrevDisplay; } catch (e) { }
        nat.removeAttribute("data-zusage-pico-native");
      }
      var g = row.querySelector("[data-zusage-pico-glyph]");
      if (g && g.parentElement) g.parentElement.removeChild(g);
      try { delete row.__zuPicoSig; } catch (e) { row.__zuPicoSig = undefined; }
    } catch (e) { zuPicoFails(); }
  }
  function zuPicoApplyRow(row) {
    try {
      if (!row || stale()) return;
      var host = zuPicoHostOf(row), id = zuPicoIdOf(row);
      var value = (host === "local" && id) ? zuPicoStore.iconOf(host, id) : "";
      if (!value || !zuPicoValidateValue(value)) { zuPicoRestoreRow(row); return; }
      var sig = host + "|" + id + "|" + value + "|" + MY_GEN;
      if (row.__zuPicoSig === sig) return;   // 同签名零 DOM 写
      zuPicoRestoreRow(row);
      var nat = zuPicoNativeContainer(row);
      if (!nat) return;   // 槽位不符：保持原生（fail-closed，不硬猜）
      var glyph = zuPicoGlyphEl(value);
      if (!glyph) return;
      glyph.setAttribute("data-zusage-pico-glyph", "1");
      glyph.__zuPicoFor = sig;
      nat.__zuPicoPrevDisplay = nat.style.display || "";
      nat.setAttribute("data-zusage-pico-native", "1");
      nat.style.display = "none";
      if (nat.nextSibling) nat.parentNode.insertBefore(glyph, nat.nextSibling);
      else nat.parentNode.appendChild(glyph);
      row.__zuPicoSig = sig;
    } catch (e) { zuPicoFails(); }
  }
  function zuPicoQueryRows() {
    var rows = [];
    try {
      for (var i = 0; i < ZU_PICO_ROW_SELS.length; i++) {
        var found = document.querySelectorAll(ZU_PICO_ROW_SELS[i]);
        for (var j = 0; j < found.length; j++) rows.push(found[j]);
      }
      var menus = document.querySelectorAll('[data-testid="composer-project-menu"]');
      for (var m = 0; m < menus.length; m++) {
        var items = menus[m].querySelectorAll("[data-project-id]");
        for (var k = 0; k < items.length; k++) rows.push(items[k]);
      }
    } catch (e) { }
    return rows;
  }
  function zuPicoReconcileAll() {
    if (stale()) return;
    var rows = zuPicoQueryRows();
    for (var i = 0; i < rows.length; i++) {
      try { zuPicoApplyRow(rows[i]); } catch (e) { zuPicoFails(); }
    }
  }
  function zuPicoRestoreAll() {
    var rows = zuPicoQueryRows();
    for (var i = 0; i < rows.length; i++) zuPicoRestoreRow(rows[i]);
  }
  /* —— 驱动 —— */
  var zuPicoRaf = 0, zuPicoPortalObs = null, zuPicoTickId = 0, zuPicoUnsub = null;
  /* 本分片只留声明：顶层副作用（观察器/订阅/探测）按分片字典序集中在 05-project-icons-ui.js
   * 末尾执行——glyph（g）先于 registry/store（r/s）加载，var 只提升声明不提升初始值，
   * 在这里执行会读到 undefined（issue #55 同款陷阱）。 */
  function zuPicoReconcileSoon() {
    if (zuPicoRaf || typeof requestAnimationFrame !== "function") { if (!zuPicoRaf) zuPicoReconcileAll(); return; }
    zuPicoRaf = requestAnimationFrame(function () {
      zuPicoRaf = 0;
      try { zuPicoReconcileAll(); } catch (e) { zuPicoFails(); }
    });
  }
  function zuPicoPortalScan() {
    if (stale()) return;
    zuPicoReconcileSoon();
    try { if (typeof zuPicoUiScan === "function") zuPicoUiScan(); } catch (e) { zuPicoFails(); }
  }
  /* 轻对账拍（2500ms，可见门控）：捕获容器级 React 重渲染与新行（body 直属观察器看不到深层）。
   * 仅在「支持+开启+有配置」时运行；关闭/未配置/不支持即停，零周期任务。 */
  /* 补拍回调必须是模块级稳定引用——onVisibilityResume 按 fn 身份去重，每次传新闭包会在
   * 同代 visResume 里无界累积（R1 Reviewer C-MAJOR3，开关 10 次循环硬门禁）。 */
  function zuPicoVisibleReconcile() {
    if (!stale() && zuPicoStore.surfacesActive()) zuPicoReconcileAll();
  }
  function zuPicoTickStart() {
    if (zuPicoTickId || typeof createVisibleInterval !== "function") return;
    zuPicoTickId = createVisibleInterval(function () {
      if (stale() || !zuPicoStore.surfacesActive()) { zuPicoTickStop(); return; }
      zuPicoReconcileAll();
    }, 2500);
    onVisibilityResume(zuPicoVisibleReconcile, 150);
  }
  function zuPicoTickStop() {
    if (zuPicoTickId) { try { clearInterval(zuPicoTickId); } catch (e) { } zuPicoTickId = 0; }
  }
  function zuPicoDispose() {
    try { if (typeof zuPicoUnsub === "function") zuPicoUnsub(); } catch (e) { }
    try { if (typeof zuPicoUiDispose === "function") zuPicoUiDispose(); } catch (e) { }
    zuPicoTickStop();
    try { if (zuPicoPortalObs) zuPicoPortalObs.disconnect(); } catch (e) { }
    zuPicoPortalObs = null;
    try { if (zuPicoRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(zuPicoRaf); } catch (e) { }
    zuPicoRaf = 0;
    zuPicoRestoreAll();
    try { var s = document.getElementById("zu-pico-style"); if (s && s.parentElement) s.parentElement.removeChild(s); } catch (e) { }
  }
