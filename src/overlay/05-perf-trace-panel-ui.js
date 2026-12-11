  /* ---------- RaxBox Performance 2.0 · P3 固定任务面板（trace）浮层 ----------
   * 文档级单例（body 级根 .zu-trace-panel）。入口挂在 HUD 既有 pin 语义上：点 pin（click/pin 级）
   * 进入面板；取消固定与既有收起链（Esc、外点、再点同格、切会话、开设置）在「解除固定」处一并
   * 解除面板——不另起一套交互状态机（与 P1 HUD 同一手法，接线见 08/01/11 的 pin 钩子）。
   * 数据：历史/初始帧走 perf-trace 一次性查询（域缓存单飞已备，本侧按代际丢弃迟到回包，回执丢失
   * 有看门狗兜底不悬挂）；实时跟随走 ZUsagePerfProjection wire 分支——开面板 acquire、关面板
   * release（采集与面板解耦）；滚动/展开/点看详情即暂停跟随（只冻结视图，采集不受影响）。
   * 本分片顶层除单例命名空间外零副作用；DOM 只在显式调用的函数里碰。颜色一律语义 Token 包装
   * （--zu-ui-c-* 带宿主回退），字号一律 Token，图标走 ZU_ICONS；数据变化才重建列表（签名幂等）。 */
  var ZU_TRACE_TIMEOUT_MS = 15000;   // 回执看门狗：与 HUD 请求级明细同一上界（主进程通道最慢的正常路径）
  var ZU_TRACE_TTL_MS = 2000;        // 关了马上再开时沿用上一次回执的有效期（与域对 trace 的缓存 TTL 同源）

  /* 面板运行态（文档级单例一份；不落盘）。good＝最近一次 ready 回执的渲染素材（刷新失败时保留旧
   * 内容不闪降级，同 HUD 手法）；seq 是请求代际，迟到/换代后的旧回包按它丢弃。 */
  var ZU_TRACE_PANEL = { on: false, root: null, owner: null, sid: "", turnKey: "", store: null,
    proj: null, offSub: null, subGen: 0, acq: false, follow: true,
    view: null, good: null, seq: 0, watchdog: 0, sentAt: 0, morePending: false,
    collapsed: {}, detailId: "", focusBack: null, sig: "", frame: 0, lastScrollTop: 0 };

  /* 单例对外 API：08/01/11 的 pin 钩子只经它开/关（owner 认领——别的实例的收起链不联动）。 */
  var ZUsagePerfTracePanel = {
    open: function (opts) { return zuTraceOpen(opts); },
    closeFrom: function (owner, reason) { return zuTraceCloseFrom(owner, reason); },
    setFocusReturn: function (el) { ZU_TRACE_PANEL.focusBack = el || null; },   // 收起链换还焦对象（Esc→速度格；外点→不还焦）
    isOpen: function () { return !!(ZU_TRACE_PANEL.on && ZU_TRACE_PANEL.root && ZU_TRACE_PANEL.root.parentNode); },
    stats: function () {   // 诊断与测试用：不暴露内部节点，只给状态
      var st = ZU_TRACE_PANEL;
      return { on: ZUsagePerfTracePanel.isOpen(), sid: st.sid, turnKey: st.turnKey, follow: !!st.follow,
        state: st.view ? st.view.state : "none", spans: st.good && st.good.rows ? st.good.rows.length : 0,
        hasStore: !!st.store, acquired: !!st.acq };
    },
  };
  try { globalThis.ZUsagePerfTracePanel = ZUsagePerfTracePanel; } catch (e) { }

  function zuTraceEsc(s) { return zuEsc(s == null ? "" : s, { gt: true, quote: true }); }
  /* 面板自己的时长格式：一分钟内一位小数（与 HUD 同款），以上分:秒。核心分片的 zuTraceDur 接收
   * 这个格式器，VM 切片里也用它作对照。 */
  function zuTraceFmtDur(ms) {
    if (!zuTracePos(ms)) return "";
    if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
    var s = Math.round(ms / 1000);
    return Math.floor(s / 60) + ":" + ((s % 60 < 10 ? "0" : "") + (s % 60));
  }
  function zuTraceCss() {
    var dim = "var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))";
    var border = "var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)))";
    var surface = "var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.06)))";
    var focus = "var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff))";
    return "<style>" +
      ".zu-trace-panel{position:fixed;right:16px;bottom:16px;z-index:var(--zu-ui-z-modal,2147483647);display:flex;flex-direction:column;" +
      "box-sizing:border-box;width:min(680px,calc(100vw - 24px));max-height:min(72vh,calc(100vh - 32px));padding:0;border:1px solid " + border + ";border-radius:12px;" +
      "background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));" +
      "box-shadow:var(--zu-ui-sh-panel,inset 0 1px 0 rgba(255,255,255,.05),0 4px 14px rgba(0,0,0,.38));" +
      "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--zu-ui-fs-base);line-height:1.45;font-variant-numeric:tabular-nums;-webkit-app-region:no-drag}" +
      ".zu-trace-panel *{box-sizing:border-box}" +
      "/* 隐藏必须说了算：头部与页脚都是 flex 容器，作者样式会盖掉 UA 的 [hidden] */" +
      ".zu-trace-panel [hidden]{display:none!important}" +
      ".zu-trace-head{display:flex;align-items:center;gap:8px;padding:10px 12px 8px;min-width:0}" +
      ".zu-trace-title{display:inline-flex;align-items:center;gap:6px;font-weight:650;min-width:0;white-space:nowrap}" +
      ".zu-trace-title .zu-ico{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-trace-state{margin-left:auto;color:" + dim + ";font-size:var(--zu-ui-fs-sm);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-trace-btn{cursor:pointer;background:none;border:1px solid " + border + ";border-radius:6px;padding:2px 8px;font:inherit;font-size:var(--zu-ui-fs-sm);color:inherit;white-space:nowrap}" +
      ".zu-trace-btn:hover,.zu-trace-btn:focus-visible{border-color:" + focus + "}" +
      ".zu-trace-btn:focus-visible{outline:2px solid " + focus + ";outline-offset:1px}" +
      ".zu-trace-btn[aria-pressed=\"true\"]{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      ".zu-trace-btn[disabled]{opacity:.5;cursor:not-allowed}" +
      ".zu-trace-x{flex:0 0 auto;width:24px;height:22px;padding:0}" +
      ".zu-trace-scroll{overflow:auto;min-height:0;padding:0 12px 8px}" +
      ".zu-trace-notice{border-left:3px solid currentColor;padding:8px 12px;border-radius:4px;background:" + surface + ";color:" + dim + ";margin:8px 0 0}" +
      "/* KPI 六桶条：互斥段之和＝覆盖到的墙钟；partial 时如实标注，不拉伸冒充全量 */" +
      ".zu-trace-kpi{margin-top:10px}" +
      ".zu-trace-seg{display:flex;gap:2px;height:10px;border-radius:3px;overflow:hidden;background:" + surface + "}" +
      ".zu-trace-seg i{display:block;height:100%;background:currentColor}" +
      ".zu-trace-klegend{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:7px;font-size:var(--zu-ui-fs-sm)}" +
      ".zu-trace-klegend span{display:inline-flex;align-items:center;gap:5px}" +
      ".zu-trace-dot{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block;flex:0 0 auto}" +
      ".zu-trace-knums{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:7px;font-size:var(--zu-ui-fs-sm);color:" + dim + "}" +
      ".zu-trace-knums b{font-weight:600;color:inherit}" +
      ".zu-trace-path{margin-top:8px;font-size:var(--zu-ui-fs-sm);color:" + dim + ";overflow-wrap:anywhere}" +
      ".zu-trace-lead{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-top:12px;min-width:0}" +
      ".zu-trace-lead strong{font-weight:650}" +
      "/* 瀑布行：真实时间尺度横条（左偏＝(start−窗口起点)/窗口跨度）；树状缩进写在行内 padding-left 上。" +
      " * 行命中详情、容器箭头命中折叠——两个命中区分开，折叠不带动详情 */" +
      ".zu-trace-row{position:relative;display:flex;align-items:center;gap:8px;padding:3px 0 3px 4px;border-radius:4px;min-width:0;cursor:pointer}" +
      ".zu-trace-row:hover{background:" + surface + "}" +
      ".zu-trace-row.sel{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      ".zu-trace-row:focus-visible{outline:2px solid " + focus + ";outline-offset:-1px}" +
      ".zu-trace-caret{flex:0 0 auto;width:16px;padding:0;border:0;background:none;color:" + dim + ";font:inherit;cursor:pointer;line-height:1}" +
      ".zu-trace-caret-sp{flex:0 0 auto;width:16px}" +
      ".zu-trace-name{min-width:0;overflow-wrap:anywhere}" +
      ".zu-trace-ms{margin-left:auto;flex:0 0 auto;color:" + dim + ";font-size:var(--zu-ui-fs-sm);white-space:nowrap}" +
      ".zu-trace-track{position:relative;flex:0 0 34%;height:8px;border-radius:3px;background:" + surface + ";overflow:hidden}" +
      ".zu-trace-bar{position:absolute;top:0;height:100%;background:currentColor}" +
      ".zu-trace-bar.open{width:3px}" +
      ".zu-trace-detail{margin:8px 0 0;border:1px solid " + border + ";border-radius:8px;background:" + surface + ";padding:8px 12px}" +
      ".zu-trace-detail div{display:flex;gap:12px;padding:2px 0;min-width:0}" +
      ".zu-trace-detail em{flex:0 0 5.5em;font-style:normal;color:" + dim + ";font-size:var(--zu-ui-fs-sm)}" +
      ".zu-trace-detail span{min-width:0;overflow-wrap:anywhere}" +
      ".zu-trace-foot{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid " + border + ";min-width:0}" +
      ".zu-trace-foot-note{color:" + dim + ";font-size:var(--zu-ui-fs-sm);min-width:0;overflow-wrap:anywhere}" +
      ".zu-trace-foot .zu-trace-btn{margin-left:auto;flex:0 0 auto}" +
      ".zu-trace-c-success{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-trace-c-warning{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
      ".zu-trace-c-danger{color:var(--zu-ui-c-danger,var(--color-destructive,#ff8a73))}" +
      ".zu-trace-c-info{color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))}" +
      ".zu-trace-c-purple{color:var(--zu-ui-c-chart-3,var(--color-usage-chart-3,#7b5ce5))}" +
      ".zu-trace-c-faint{color:" + dim + "}" +
      ".zu-trace-dim{color:" + dim + "}" +
      "@media (prefers-reduced-motion:reduce){.zu-trace-panel *{animation:none!important;transition:none!important}}" +
      "</style>";
  }
  /* 面板骨架：头部（标题/跟随钮/状态行/关闭钮）、滚动区（KPI/路径/实时/瀑布/详情）、页脚
   * （覆盖与截断说明＋「在扩展中打开」）。字段节点固定，动态刷新只改文本与 body 的 innerHTML。 */
  function zuTraceHtml() {
    var h = '<div class="zu-trace-panel" data-zu-trace-open="1" role="dialog" aria-label="' + zuTraceEsc(L("执行追踪", "Execution trace")) + '">' + zuTraceCss();
    h += '<div class="zu-trace-head"><span class="zu-trace-title">' + zuIcon("performance", 16, "zu-ico") + "<span>" + zuTraceEsc(L("执行追踪", "Execution trace")) + "</span></span>" +
      '<button type="button" class="zu-trace-btn" data-zu-tr-act="follow" data-zu-trace-f="follow" aria-pressed="true"></button>' +
      '<span class="zu-trace-state" data-zu-trace-f="state" aria-live="polite"></span>' +
      '<button type="button" class="zu-trace-btn zu-trace-x" data-zu-tr-act="close" aria-label="' + zuTraceEsc(L("关闭执行追踪", "Close trace panel")) + '">\u00d7</button></div>';
    h += '<div class="zu-trace-meta" data-zu-trace-f="meta"></div>';
    h += '<div class="zu-trace-scroll" data-zu-trace-f="scroll"><div data-zu-trace-f="body"></div></div>';
    h += '<div class="zu-trace-foot"><span class="zu-trace-foot-note" data-zu-trace-f="note"></span>' +
      '<button type="button" class="zu-trace-btn" data-zu-tr-act="ext" data-zu-trace-f="ext"></button></div></div>';
    return h;
  }
  function zuTraceFollowText(on) { return on ? L("跟随中", "Following") : L("已暂停 · 点按恢复", "Paused · resume"); }
  function zuTraceTail(s, n) {
    var t = String(s == null ? "" : s);
    return t.length > (n || 10) ? "…" + t.slice(-(n || 10)) : t;
  }
  /* 实时分支：优先当前轮（stream_id＝轮键），没有再取投影里最近活跃的分支（快照按 lastAt 降序）。 */
  function zuTraceLiveBranch() {
    var st = ZU_TRACE_PANEL, p = st.proj;
    if (!p || typeof p.branch !== "function") return null;
    var b = st.turnKey ? p.branch(st.turnKey) : null;
    if (b && Array.isArray(b.spans) && b.spans.length) return b;
    if (typeof p.snapshot === "function") {
      var list = p.snapshot().branches;
      if (list && list.length && Array.isArray(list[0].spans) && list[0].spans.length) return list[0];
    }
    return null;
  }
  function zuTraceKpiHtml(kpi) {
    if (!kpi) return '<div class="zu-trace-notice">' + zuTraceEsc(L("性能域没有返回 KPI（主进程未重启或信封较旧）", "No KPI in the trace reply (domain not restarted, or an older envelope)")) + "</div>";
    var h = '<div class="zu-trace-kpi"><div class="zu-trace-seg" role="img" aria-label="' + zuTraceEsc(L("耗时六桶", "Time buckets")) + '">', i;
    for (i = 0; i < kpi.segs.length; i++) h += '<i class="zu-trace-c-' + kpi.segs[i].color + '" style="width:' + kpi.segs[i].pct + '%"></i>';
    h += '</div><div class="zu-trace-klegend">';
    for (i = 0; i < kpi.segs.length; i++) h += '<span class="zu-trace-c-' + kpi.segs[i].color + '"><i class="zu-trace-dot" aria-hidden="true"></i>' + zuTraceEsc(kpi.segs[i].label) + " " + zuTraceEsc(kpi.segs[i].text) + "</span>";
    h += '</div><div class="zu-trace-knums"><span>' + zuTraceEsc(L("墙钟", "wall")) + " <b>" + zuTraceEsc(zuTraceDur(kpi.wall, zuTraceFmtDur) || "—") + "</b></span>" +
      "<span>" + zuTraceEsc(L("工作", "working")) + " <b>" + zuTraceEsc(zuTraceDur(kpi.working, zuTraceFmtDur) || "—") + "</b></span>" +
      "<span>" + zuTraceEsc(L("活跃", "active")) + " <b>" + zuTraceEsc(zuTraceDur(kpi.active, zuTraceFmtDur) || "—") + "</b></span>" +
      "<span>" + zuTraceEsc(L("峰值并行", "peak")) + " <b>" + (kpi.peak ? String(kpi.peak) : "—") + "</b></span></div>";
    if (kpi.partial) h += '<div class="zu-trace-notice">' + zuTraceEsc(kpi.underWall ?
      L("覆盖部分：六桶之和小于墙钟，差值是未覆盖的时间", "Partial coverage: buckets sum to less than the wall clock; the gap is uncovered time") :
      L("覆盖部分：部分跨度缺起止或被排除，构成不完整", "Partial coverage: some spans lack endpoints or were excluded")) + "</div>";
    return h + "</div>";
  }
  /* 瀑布行（rows＝[{span,depth}]，与核心的树/可见行同一形状；view＝{collapsed,detailId,pathNodes}）。 */
  function zuTraceRowsHtml(rows, win, view) {
    if (!rows.length) return "";
    var h = "", i;
    for (i = 0; i < rows.length && i < ZU_TRACE_ROW_CAP; i++) {
      var r = rows[i], s = r.span, g = zuTraceGeom(s, win);
      var id = s.id != null ? String(s.id) : "";
      var container = s.kind === "turn" || s.kind === "agent";
      var collapsed = !!(container && view.collapsed && view.collapsed[id]);
      var name = zuTraceCatLabel(s.category);
      if (s.kind === "agent" && s.child_session_id) name += " " + zuTraceTail(s.child_session_id, 6);
      else if (s.tool_class) name += L(" · ", " · ") + zuTraceCatLabel(s.tool_class);
      var msText = s.end == null ? L("进行中", "running") : (zuTraceDur(zuTracePos(s.end) && zuTracePos(s.start) ? s.end - s.start : 0, zuTraceFmtDur) || "—");
      h += '<div class="zu-trace-row' + (id && view.detailId === id ? " sel" : "") + '" data-zu-tr-act="detail" data-zu-tr-id="' + zuTraceEsc(id) + '" style="padding-left:' + (4 + r.depth * 14) + 'px">' +
        (container ? '<button type="button" class="zu-trace-caret" data-zu-tr-act="toggle" data-zu-tr-id="' + zuTraceEsc(id) + '" aria-label="' + zuTraceEsc(collapsed ? L("展开", "Expand") : L("折叠", "Collapse")) + '">' + (collapsed ? "\u25b8" : "\u25be") + "</button>" : '<i class="zu-trace-caret-sp" aria-hidden="true"></i>') +
        '<span class="zu-trace-name">' + zuTraceEsc(name) + (g.clipped ? L("（越窗已裁）", " (clipped)") : "") + "</span>" +
        '<span class="zu-trace-track zu-trace-c-' + zuTraceCatColor(s.category) + '" aria-hidden="true">' +
        (g.x == null ? "" : '<i class="zu-trace-bar' + (g.open ? " open" : "") + '" style="left:' + g.x + "%" + (g.open ? "" : ";width:" + g.w + "%") + '"></i>') + "</span>" +
        '<span class="zu-trace-ms">' + zuTraceEsc(msText) + "</span></div>";
    }
    return '<div class="zu-trace-list">' + h + "</div>";
  }
  function zuTraceDetailHtml(rows, id) {
    if (!id) return "";
    var span = null, i;
    for (i = 0; i < rows.length; i++) {
      var s = rows[i].span;
      if (s && s.id != null && String(s.id) === id) { span = s; break; }
    }
    if (!span) return "";
    var detail = zuTraceSpanDetail(span, zuTraceFmtDur);
    if (!detail) return "";
    var h = '<div class="zu-trace-detail" role="group" aria-label="' + zuTraceEsc(L("跨度详情", "Span details")) + '">';
    for (i = 0; i < detail.length; i++) h += "<div><em>" + zuTraceEsc(detail[i][0]) + "</em><span>" + zuTraceEsc(detail[i][1]) + "</span></div>";
    return h + "</div>";
  }
  /* 面板正文：历史瀑布（perf-trace 的树）＋实时活动条（投影分支）。数据变化才重建（签名幂等）。 */
  function zuTraceBodyHtml(st) {
    var h = "";
    if (!st.good) return '<div class="zu-trace-notice">' + zuTraceEsc(zuTraceStateText(st.view)) + "</div>";
    var g = st.good, view = { collapsed: st.collapsed, detailId: st.detailId };
    h += zuTraceKpiHtml(g.kpi);
    if (g.path) h += '<div class="zu-trace-path' + (g.path.degraded ? " zu-trace-c-warning" : "") + '">' + (g.path.degraded ? "\u26a0 " : "") + zuTraceEsc(g.path.text) + "</div>";
    var shown = zuTraceVisibleRows(g.rows, st.collapsed);
    h += zuTraceRowsHtml(shown, g.win, view);
    if (g.rows.length > shown.length) h += '<div class="zu-trace-notice">' + zuTraceEsc(L("已折叠的轮容器里有 ", "Collapsed turn containers hold ") + (g.rows.length - shown.length) + L(" 行，展开后显示", " span row(s); expand to show them")) + "</div>";
    if (g.rows.length > ZU_TRACE_ROW_CAP) h += '<div class="zu-trace-notice">' + zuTraceEsc(L("跨度较多：面板只画前 ", "Many spans: the panel draws the first ") + ZU_TRACE_ROW_CAP + L(" 行，其余在扩展视图里看", " rows; see the rest in the extension view")) + "</div>";
    if (st.detailId) h += zuTraceDetailHtml(g.rows, st.detailId);
    if (st.live && st.live.rows) {
      h += '<div class="zu-trace-lead"><strong>' + zuTraceEsc(L("实时活动", "Live activity")) + "</strong>" +
        '<span class="zu-trace-ms">' + zuTraceEsc(st.live.terminal ? L("本轮已结束", "turn finished") : L("进行中", "running")) + "</span></div>";
      h += zuTraceRowsHtml(st.live.rows.map(function (s) { return { span: s, depth: 0 }; }), st.live.win, { collapsed: {}, detailId: "" });
    }
    if (st.nextCursor) h += '<div style="margin-top:8px;text-align:center"><button type="button" class="zu-trace-btn" data-zu-tr-act="more"' + (st.morePending ? " disabled" : "") + ">" +
      zuTraceEsc(st.morePending ? L("读取中…", "Loading…") : L("加载更多跨度", "Load more spans")) + "</button></div>";
    return h;
  }
  function zuTraceFields(root) {
    var f = root.__zuTraceFields;
    if (f && f.__root === root) return f;
    f = { __root: root };
    var els = root.querySelectorAll("[data-zu-trace-f]"), i;
    for (i = 0; i < els.length; i++) f[els[i].getAttribute("data-zu-trace-f")] = els[i];
    root.__zuTraceFields = f;
    return f;
  }
  function zuTraceText(el, text) {
    var t = String(text == null ? "" : text);
    if (el && el.textContent !== t) el.textContent = t;
  }
  function zuTraceHidden(el, hide) {
    if (!el) return;
    if (!!el.hidden !== !!hide) el.hidden = !!hide;
  }
  function zuTraceSetPressed(el, on) {
    if (el && el.getAttribute("aria-pressed") !== (on ? "true" : "false")) el.setAttribute("aria-pressed", on ? "true" : "false");
  }
  function zuTraceAttr(el, name, v) {
    if (!el) return;
    if (v == null) { if (el.getAttribute(name) != null && typeof el.removeAttribute === "function") el.removeAttribute(name); }
    else if (el.getAttribute(name) !== v) el.setAttribute(name, v);
  }
  /* 「在扩展中打开」（冻结 §4 遗留启用项）：A06 的 performance 视图与主桥白名单已就位，走既有壳的
   * open-ext-view（05-market-nav／11 chip 同款）；nativeContext 门关着时保持置灰＋title 说明
   * （壳内 requestHostAction 还有第二道门，这里是渲染层的可用态判定）。 */
  function zuTraceExtReady() {
    return typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("nativeContext");
  }
  function zuTraceExtBtn() {
    var ok = zuTraceExtReady();
    return { disabled: !ok, title: ok ?
      L("在宿主扩展的 performance 视图中打开当前追踪", "Open the current trace in the host extension's performance view") :
      L("主进程 nativeContext 未开启：在设置里开启后可在扩展中打开", "nativeContext is off in the main process; enable it in settings to open in the extension") };
  }
  function zuTraceOpenExt() {
    if (!zuTraceExtReady()) return;
    if (typeof requestHostAction !== "function") return;
    requestHostAction("nativeContext", "open-ext-view", { viewId: "performance" });
  }
  /* 就地刷新：头部字段、跟随钮、页脚说明与 body 的 innerHTML（签名不变就一个字节都不动）。 */
  function zuTraceRender() {
    var st = ZU_TRACE_PANEL, root = st.root;
    if (!st.on || !root || !root.parentNode) return;
    var f = zuTraceFields(root);
    var ready = !!(st.good && st.good.rows);
    var live = st.follow ? zuTraceLiveBranch() : null;   // 暂停时不取投影：视图冻结在暂停那一拍
    var nowMs = Date.now();
    var liveRows = live ? zuTraceLiveRows(live, nowMs, ZU_TRACE_LIVE_MAX) : null;
    /* 实时签名只认画出来的数据：画面上每一行的 id 与终点。win.until 含当前时刻（窗口右端始终跟着 now 走），直接
     * 进签名会让它每拍必变——流式期间每次 store 推送都把 body 整段重建。只在画面上有开口跨度时带一个秒级时间桶
     * （openNow 只数画出来的行）：开口还在时实时区的时间尺度按秒重算；画面上没有开口跨度时不随时间重建、几何
     * 冻结在最后一次重建那一拍，重建只由数据变化触发——开口跨度全在上限之外时同样冻结（条带比例保持到下一次
     * 重建，行集与时长数值不受影响，画内行下一次变化即自愈）。行的总数（liveRows.total，含上限之外没画出来的
     * 行）不进签名：画面没变的重建是白重建。 */
    var liveSig = "off", openNow = 0, sigRows = [], li, lrow;
    if (liveRows) {
      for (li = 0; li < liveRows.rows.length; li++) {
        lrow = liveRows.rows[li];
        if (lrow.end == null) openNow++;
        sigRows.push(lrow.id + ":" + (lrow.end == null ? "" : lrow.end));
      }
      liveSig = sigRows.join(",") + (openNow ? "~" + Math.floor(nowMs / 1000) : "");
    }
    st.live = liveRows;
    var sig = [st.view ? st.view.state : "", st.view ? st.view.reason : "", ready ? st.good.rows.length : -1,
      st.nextCursor ? "1" : "", st.morePending ? "1" : "", st.detailId, liveSig, Object.keys(st.collapsed).length, st.sentAt].join("|");
    zuTraceText(f.state, ready ? L("最近 / 进行中轮", "latest / running turn") : zuTraceStateText(st.view));
    zuTraceText(f.meta, L("会话 ", "session ") + zuTraceTail(st.sid, 14) + (st.turnKey ? L(" · 轮 ", " · turn ") + zuTraceTail(st.turnKey, 14) : ""));
    var liveCapable = !!st.proj;
    zuTraceHidden(f.follow, !liveCapable);
    if (liveCapable) { zuTraceText(f.follow, zuTraceFollowText(st.follow)); zuTraceSetPressed(f.follow, st.follow); }
    var body = zuTraceBodyHtml(st);
    if (f.body && f.body.__zuTraceSig !== sig) {
      f.body.innerHTML = body;
      f.body.__zuTraceSig = sig;
      if (f.scroll) st.lastScrollTop = f.scroll.scrollTop;   // 内容驱动的高度变化不算用户滚动
    }
    var notes = [];
    if (st.good && st.good.kpi && st.good.kpi.partial) notes.push(L("KPI 覆盖部分", "partial KPI coverage"));
    if (st.view && st.view.state !== "ready" && st.good) notes.push(L("刷新失败，显示的是上一次的数据", "refresh failed; showing the previous data"));
    if (st.good && st.good.degradedPath) notes.push(L("路径已降级", "degraded path"));
    zuTraceText(f.note, notes.join(L(" · ", " · ")));
    var extBtn = zuTraceExtBtn();
    zuTraceText(f.ext, L("在扩展中打开", "Open in extension"));
    zuTraceAttr(f.ext, "disabled", extBtn.disabled ? "disabled" : null);
    zuTraceAttr(f.ext, "title", extBtn.title);
  }
  /* 滚动即暂停跟随（CV-03：零 scroll 监听）：只在已有重画帧在途时读一次 scrollTop（避免每帧
   * 强制布局），与上次值不同即判定「用户滚动过 → 暂停跟随」，返回 true 让本帧不消费——
   * 视图冻结在暂停那一拍；渲染写入内容后由调用方同步基线，内容驱动的高度变化不算。 */
  function zuTraceDetectScroll(st) {
    var sc = st.root && st.root.querySelector ? st.root.querySelector('[data-zu-trace-f="scroll"]') : null;
    if (!sc) return false;
    var top = sc.scrollTop;
    if (top === st.lastScrollTop) return false;
    st.lastScrollTop = top;
    zuTracePause(st);
    return true;
  }
  /* 滚动/展开/详情即暂停跟随：只冻结视图（渲染不再取投影），wire 挂载与采集不受影响。 */
  function zuTracePause(st) {
    if (!st.follow) return;
    st.follow = false;
    var root = st.root, f = root && zuTraceFields(root);
    if (f && f.follow) { zuTraceText(f.follow, zuTraceFollowText(false)); zuTraceSetPressed(f.follow, false); }
  }
  function zuTraceOnAct(e) {
    var st = ZU_TRACE_PANEL;
    if (!st.on || !e || !e.target || !e.target.closest) return;
    var hit = e.target.closest("[data-zu-tr-act]");
    if (!hit || !st.root.contains(hit)) return;
    var act = String(hit.getAttribute("data-zu-tr-act") || ""), id = hit.getAttribute("data-zu-tr-id");
    if (act === "close") { zuTraceCloseViaOwner(); e.preventDefault(); e.stopPropagation(); return; }
    if (act === "follow") {
      st.follow = !st.follow;
      zuTraceSetPressed(hit, st.follow);
      zuTraceText(hit, zuTraceFollowText(st.follow));
      if (st.follow) zuTraceLiveSchedule();
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (act === "toggle") {
      var cid = String(id || "");
      if (st.collapsed[cid]) delete st.collapsed[cid]; else st.collapsed[cid] = 1;
      zuTracePause(st);
      zuTraceRender();
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (act === "detail") {
      st.detailId = st.detailId === String(id || "") ? "" : String(id || "");
      zuTracePause(st);
      zuTraceRender();
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (act === "ext") { zuTraceOpenExt(); e.preventDefault(); e.stopPropagation(); return; }
    if (act === "more") { zuTraceLoadMore(); e.preventDefault(); e.stopPropagation(); }
  }
  /* 面板的关闭按钮走 HUD 的 pin 语义（点它＝取消固定）：pin 按钮替点让 08/11 的既有链同时收起
   * HUD 固定态，再由收起链解除本面板——单一事实源，不另起关闭状态。owner 已不在文档时直接关。 */
  function zuTraceCloseViaOwner() {
    var st = ZU_TRACE_PANEL;
    if (!st.on) return;
    var owner = st.owner;
    var pin = owner && owner.querySelector ? owner.querySelector('[data-zu-hud-act="pin"]') : null;
    zuTraceCloseFrom(owner, "close-btn");   // 先关面板（焦点还原），再让 HUD 的既有链解除固定
    if (pin) pin.click();
    else if (owner && owner.__zuHudPinned !== undefined) owner.__zuHudPinned = false;
  }
  /* 挂载：根节点重建（监听随节点走，不累积）；滚动一拍即暂停跟随。局部变量不叫 panel——
   * overlay-settings 的切片助手按「首个含锚点的分片」找 09 的 panel.addEventListener("click",，
   * 同名会抢走锚点（切片找不到结束锚而红）。 */
  function zuTraceMount() {
    var st = ZU_TRACE_PANEL;
    var host = document.createElement("div");
    host.innerHTML = zuTraceHtml();
    var rootEl = host.firstChild;
    document.body.appendChild(rootEl);
    st.root = rootEl;
    rootEl.addEventListener("click", zuTraceOnAct, false);
  }
  /* 回执看门狗：回执丢失（旧主进程没有 perf-trace、通道断）不悬挂——超时如实降级；迟到回包按
   * 代际丢弃。定时器只在在途时存在，回包/关面板即清。 */
  function zuTraceArmWatchdog(seq) {
    var st = ZU_TRACE_PANEL;
    if (st.watchdog) { clearTimeout(st.watchdog); }
    st.watchdog = setTimeout(function () {
      var s2 = ZU_TRACE_PANEL;
      if (!s2.on || s2.seq !== seq) return;
      s2.watchdog = 0;
      s2.morePending = false;
      if (!s2.good) s2.view = { state: "error", reason: "timeout", data: null };
      zuTraceRender();
    }, ZU_TRACE_TIMEOUT_MS);
  }
  function zuTraceDisarm() {
    var st = ZU_TRACE_PANEL;
    if (st.watchdog) { clearTimeout(st.watchdog); st.watchdog = 0; }
  }
  function zuTraceSend(query, appending) {
    var st = ZU_TRACE_PANEL;
    if (!st.on) return;
    var seq = st.seq = (st.seq | 0) + 1;
    st.sentAt = Date.now();
    if (appending) st.morePending = true;
    if (!st.good && st.view && st.view.state === "none") st.view = { state: "loading", reason: "", data: null };
    zuTraceArmWatchdog(seq);
    zuTraceRender();
    try {
      pluginRequest("perf-trace", { sessionId: st.sid, query: query }, function (reply) {
        var s2 = ZU_TRACE_PANEL;
        if (!s2.on || seq !== s2.seq) return;   // 已关闭或有更新的请求在途：迟到回包丢弃
        zuTraceDisarm();
        zuTraceApplyReply(reply, appending);
      });
    } catch (e) {
      zuTraceDisarm();
      st.morePending = false;
      if (!st.good) st.view = { state: "error", reason: "request_failed", data: null };
      zuTraceRender();
    }
  }
  function zuTraceKick() {
    var st = ZU_TRACE_PANEL;
    if (!st.on) return;
    if (st.good && Date.now() - st.sentAt < ZU_TRACE_TTL_MS) { zuTraceRender(); return; }   // 缓存期内不重发
    zuTraceSend(zuTraceQueryFor(st.sid, st.turnKey, 200), false);
  }
  function zuTraceLoadMore() {
    var st = ZU_TRACE_PANEL;
    if (!st.on || !st.nextCursor) return;
    var q = zuTraceQueryFor(st.sid, st.turnKey, 200);
    q.cursor = st.nextCursor;
    zuTraceSend(q, true);
  }
  function zuTraceApplyReply(reply, appending) {
    var st = ZU_TRACE_PANEL, view = zuTraceReplyView(reply);
    st.morePending = false;
    if (view.state === "ready") {
      var spans = zuTraceSpansOf(view.data);
      if (appending && st.good && st.good.raw) {
        var seen = {}, merged = st.good.raw.slice(), i;
        for (i = 0; i < merged.length; i++) if (merged[i] && merged[i].id != null) seen[String(merged[i].id)] = 1;
        for (i = 0; i < spans.length; i++) {
          var s2 = spans[i];
          if (s2 && s2.id != null && !seen[String(s2.id)]) { merged.push(s2); seen[String(s2.id)] = 1; }
        }
        spans = merged;
      }
      var rows = zuTraceTree(spans);
      var kpi = zuTraceKpiModel(view.data.kpi, zuTraceFmtDur);
      var path = zuTracePathModel(view.data.path, zuTraceFmtDur);
      st.good = { raw: spans, rows: rows, kpi: kpi, path: path, win: zuTraceWindowOf(view.data, spans) };
      st.nextCursor = view.nextCursor;
      st.view = view;
    } else if (!st.good) {
      st.view = view;   // 没有可显示的数据才进降级态；有旧数据就保留（同 HUD 刷新不闪回）
    }
    zuTraceRender();
  }
  /* 实时接线：acquire 引用计数 0→1 才真挂载（wire 的按需语义）；订阅回调只在「跟随中」排队重画。 */
  function zuTraceAcquire() {
    var st = ZU_TRACE_PANEL, W = typeof ZUsagePerfProjectionWire !== "undefined" ? ZUsagePerfProjectionWire : null;
    if (!W || !st.store || st.acq) return;
    try { st.proj = W.acquire(st.store) || null; st.acq = true; } catch (e) { st.proj = null; st.acq = true; }
    if (st.proj && typeof st.proj.subscribe === "function") {
      var gen = st.subGen = (st.subGen | 0) + 1;
      st.offSub = st.proj.subscribe(function () {
        var s2 = ZU_TRACE_PANEL;
        if (!s2.on || !s2.follow || gen !== s2.subGen) return;   // 暂停＝冻结视图；采集照常
        zuTraceLiveSchedule();
      });
    }
  }
  function zuTraceRelease() {
    var st = ZU_TRACE_PANEL, W = typeof ZUsagePerfProjectionWire !== "undefined" ? ZUsagePerfProjectionWire : null;
    if (st.offSub) { try { st.offSub(); } catch (e) { } st.offSub = null; }
    st.subGen++;
    if (st.acq && st.store && W) { try { W.release(st.store); } catch (e) { } }
    st.acq = false; st.proj = null;
  }
  /* 投影推送合并到下一帧；帧未跑面板就关了也不会再触发（on 判定在回调里）。
   * 帧拍顺带做滚动检测（零监听，见 zuTraceDetectScroll）：用户滚动过则本帧不消费。 */
  function zuTraceLiveSchedule() {
    var st = ZU_TRACE_PANEL;
    if (st.frame) return;
    st.frame = 1;
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(function () {
        st.frame = 0;
        if (!st.on) return;
        if (zuTraceDetectScroll(st)) return;
        zuTraceRender();
      });
    } else { st.frame = 0; zuTraceRender(); }
  }
  function zuTraceOpen(opts) {
    opts = opts || {};
    if (typeof document === "undefined" || !document.body) return false;
    var st = ZU_TRACE_PANEL, sid = String(opts.sid || "");
    if (!sid || sid === "draft") return false;   // 没有会话目标不开（草稿没有可追踪的轮）
    if (st.on) zuTraceCloseFrom(st.owner, "replace");
    st.on = true;
    st.owner = opts.owner || null;
    st.sid = sid;
    st.turnKey = String(opts.turnKey || "");
    st.store = opts.store || null;
    st.follow = true; st.collapsed = {}; st.detailId = ""; st.lastScrollTop = 0;
    st.view = { state: "none", reason: "", data: null };
    st.good = null; st.nextCursor = ""; st.morePending = false; st.sig = ""; st.frame = 0;
    st.focusBack = opts.focusReturn || null;
    zuTraceMount();
    zuTraceRender();
    zuTraceAcquire();
    zuTraceKick();
    return true;
  }
  function zuTraceCloseFrom(owner, reason) {
    var st = ZU_TRACE_PANEL;
    if (!st.on) return false;
    if (owner != null && st.owner != owner) return false;   // owner 不匹配：别的实例的收起链不联动
    var back = reason === "tip-hide-mouse" ? null : st.focusBack, root = st.root;   // 鼠标驱动的收起不移动焦点
    st.on = false;
    zuTraceDisarm();
    zuTraceRelease();
    if (root && root.parentNode) root.parentNode.removeChild(root);
    st.root = null; st.owner = null; st.sid = ""; st.turnKey = ""; st.store = null;
    st.good = null; st.view = null; st.nextCursor = ""; st.detailId = ""; st.collapsed = {}; st.focusBack = null;
    if (back && back.isConnected !== false && back.offsetParent != null && typeof back.focus === "function") {
      /* tip 已随 Esc 链隐藏时入口不可见，focus 会跌回 body——只还焦到还看得见的入口 */
      try { back.focus(); } catch (e) { }
    }
    return true;
  }
