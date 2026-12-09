  /* ---------- RaxBox Performance 2.0 · HUD V4 / V4.1 浮层内容（specs/raxbox-performance.md §8）----------
   * HUD 是速度格 tooltip 的内容：装进既有 .tip / tpsTip 容器，复用它们的悬停门槛、走廊保活、外点收起、
   * Escape、定位与代际清理——不新建 body 级浮层根，不另起一套交互状态机。固定（pin）只做一件事：
   * 让既有收起链在「指针移开／失焦／窗口失焦」时不收（tip.__zuHudPinned），外点、Escape、再点同格、
   * 切会话、开设置照常收起并在收起时解除固定。
   * V4.1（Interactive Request Timeline）：请求趋势图可交互——指针在绘图区移动即按横坐标取最近的真实请求并
   * 联动整个面板，点击锁定，方向键切换，Esc 清除。监听只挂在绘图区元素上、随浮层 DOM 一起销毁（不累积）；
   * 指针移动合并到 requestAnimationFrame，且只在命中的请求变了时才就地重算（zuHudResync）；数据点、准线、
   * 数值标签是盖在折线上的少量 HTML 元素，悬停只改它们的属性，不重建 SVG、不重建浮层 DOM。
   * 本分片顶层零副作用；DOM 只在显式调用的函数里碰。样式随内容走（容器是 body 级共享元素），
   * 颜色一律语义 Token 包装（模型身份色是 V3 调色板给的值，经 DOM API 写进行内样式）、字号一律 Token 或
   * --ui-font-size 派生，趋势图用 createElementNS 建（源码里不写 svg 起始标签字面量——UI 棘轮按行计数，
   * 图标走 ZU_ICONS 注册表）。动态刷新只改文本与图形，不整体重建节点。 */
  function zuHudEsc(s) { return zuEsc(s == null ? "" : s, { gt: true, quote: true }); }
  function zuHudCss() {
    var dim = "var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))", border = "var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)))";
    var bg = "var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717))", focus = "var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff))";
    return "<style>" +
      ".tip:has(.zu-perf-hud){box-sizing:border-box;width:min(420px,calc(100vw - 24px))!important;max-width:min(420px,calc(100vw - 24px))!important}" +
      ".tip:has(.zu-perf-hud[data-zu-hud-pinned=\"1\"]){width:min(560px,calc(100vw - 24px))!important;max-width:min(560px,calc(100vw - 24px))!important}" +
      ".zu-perf-hud{white-space:normal;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));line-height:1.45;font-size:var(--zu-ui-fs-base);font-variant-numeric:tabular-nums}" +
      ".zu-perf-hud *{box-sizing:border-box}" +
      "/* 隐藏必须说了算：图例、耗时构成标题行都是 flex 容器，作者样式里的 display 会盖掉 UA 的 [hidden]{display:none} */" +
      ".zu-perf-hud [hidden]{display:none!important}" +
      ".zu-perf-hud .zu-hud-top{display:flex;align-items:center;gap:8px;min-width:0}" +
      ".zu-perf-hud .zu-hud-title{display:inline-flex;align-items:center;gap:6px;font-weight:650;min-width:0}" +
      ".zu-perf-hud .zu-hud-title .zu-ico{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-perf-hud .zu-hud-state{display:inline-flex;align-items:center;gap:5px;margin-left:auto;white-space:nowrap;font-size:var(--zu-ui-fs-sm)}" +
      ".zu-perf-hud .zu-hud-dot{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block;flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-c-success{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-perf-hud .zu-hud-c-warning{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
      ".zu-perf-hud .zu-hud-c-danger{color:var(--zu-ui-c-danger,var(--color-destructive,#ff8a73))}" +
      ".zu-perf-hud .zu-hud-c-info{color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))}" +
      ".zu-perf-hud .zu-hud-c-purple{color:var(--zu-ui-c-chart-3,var(--color-usage-chart-3,#7b5ce5))}" +
      ".zu-perf-hud .zu-hud-c-faint{color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-dim{color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-btn{cursor:pointer;background:none;border:1px solid " + border + ";border-radius:6px;padding:2px 8px;font:inherit;font-size:var(--zu-ui-fs-sm);color:inherit;white-space:nowrap}" +
      ".zu-perf-hud .zu-hud-btn:hover,.zu-perf-hud .zu-hud-btn:focus-visible{border-color:" + focus + "}" +
      ".zu-perf-hud .zu-hud-btn:focus-visible{outline:2px solid " + focus + ";outline-offset:1px}" +
      ".zu-perf-hud .zu-hud-btn[aria-pressed=\"true\"]{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      "/* 图钉：图标按钮（文字留在 aria-label 与 title 里），固定后变绿并描边 */" +
      ".zu-perf-hud .zu-hud-pin{display:inline-flex;align-items:center;justify-content:center;width:26px;height:22px;padding:0;border-color:transparent;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-pin[aria-pressed=\"true\"]{background:none;border-color:" + border + ";color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-perf-hud .zu-hud-meta{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin:10px 0 2px;min-width:0}" +
      ".zu-perf-hud .zu-hud-meta>span{min-width:0;overflow-wrap:anywhere}" +
      ".zu-perf-hud .zu-hud-time{white-space:nowrap;flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:8px;flex-wrap:wrap}" +
      ".zu-perf-hud .zu-hud-val{font-size:calc(var(--zu-ui-fs-xl) * 1.75);line-height:1.1;font-weight:700;letter-spacing:-.02em;min-width:0;overflow-wrap:anywhere}" +
      ".zu-perf-hud .zu-hud-val.zu-hud-none{font-size:var(--zu-ui-fs-lg);font-weight:600;letter-spacing:0;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-unit{margin-left:6px;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-side{text-align:right;margin-left:auto;max-width:45%;min-width:0}" +
      ".zu-perf-hud .zu-hud-side b{font-weight:600}" +
      ".zu-perf-hud .zu-hud-side.zu-hud-side-dim b{font-weight:400;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-cap{display:flex;justify-content:space-between;gap:4px 8px;flex-wrap:wrap;margin:6px 0 0;min-width:0}" +
      ".zu-perf-hud .zu-hud-cap>span{min-width:0;overflow-wrap:anywhere}" +
      "/* 顶层提示行（固定节点，空时隐藏不占位）：「锁定的请求滑出窗口」「最近一次请求没有有效速度」这类一句话说明 */" +
      ".zu-perf-hud .zu-hud-note{margin-top:4px;font-size:var(--zu-ui-fs-sm);min-width:0;overflow-wrap:anywhere}" +
      ".zu-perf-hud .zu-hud-cap .zu-hud-band{font-weight:600}" +
      "/* 模型图例：绘图区上方、整体右对齐；超过上限的模型折成「+N」（窄屏由下面的媒体查询换一套上限） */" +
      ".zu-perf-hud .zu-hud-legend{display:flex;justify-content:flex-end;align-items:center;gap:4px 12px;margin:10px 0 0;font-size:var(--zu-ui-fs-sm);min-width:0}" +
      ".zu-perf-hud .zu-hud-legend>span{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:46%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-perf-hud .zu-hud-legend .zu-hud-dot{width:6px;height:6px;flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-legend .zu-hud-lg-more-narrow{display:none}" +
      "/* 绘图区：折线 SVG 铺满 .zu-hud-plot；左侧 22px 是纵轴刻度列（与 ZU_HUD_XPAD 配合：折线铺到刻度右侧）。数据点、准线、数值标签是盖在上面的 HTML 元素（不随 SVG 拉伸变形） */" +
      ".zu-perf-hud .zu-hud-chart{height:88px;margin:6px 0 0;position:relative;min-width:0;padding:0 0 14px 22px;outline:none}" +
      ".zu-perf-hud .zu-hud-plot{position:absolute;left:22px;top:0;width:calc(100% - 22px);height:calc(100% - 14px)}" +
      ".zu-perf-hud .zu-hud-plot svg{position:absolute;left:0;top:0;display:block;width:100%;height:100%;overflow:visible}" +
      ".zu-perf-hud .zu-hud-chart:focus-visible .zu-hud-plot{outline:2px solid " + focus + ";outline-offset:2px;border-radius:4px}" +
      ".zu-perf-hud .zu-hud-pt{position:absolute;width:6px;height:6px;border-radius:50%;transform:translate(-50%,-50%);pointer-events:none}" +
      ".zu-perf-hud .zu-hud-pt.zu-hud-pt-sel{width:10px;height:10px;box-shadow:0 0 0 2px " + bg + "}" +
      ".zu-perf-hud .zu-hud-xh{position:absolute;top:0;bottom:0;width:1px;background:currentColor;opacity:.28;pointer-events:none}" +
      ".zu-perf-hud .zu-hud-vlabel{position:absolute;transform:translate(-50%,-100%);margin-top:-9px;padding:1px 5px;border-radius:4px;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));line-height:1.3;white-space:nowrap;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));background:" + bg + ";pointer-events:none}" +
      ".zu-perf-hud .zu-hud-vlabel.zu-hud-vlabel-below{transform:translate(-50%,0);margin-top:9px}" +
      ".zu-perf-hud .zu-hud-ax{position:absolute;left:0;line-height:1;white-space:nowrap;pointer-events:none;color:" + dim + ";font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-perf-hud .zu-hud-ax-max{top:0}" +
      ".zu-perf-hud .zu-hud-ax-min{bottom:14px}" +
      ".zu-perf-hud .zu-hud-ax-start{left:22px;bottom:0}" +
      ".zu-perf-hud .zu-hud-ax-now{left:auto;right:0;bottom:0}" +
      ".zu-perf-hud .zu-hud-chart-cap{margin-top:2px}" +
      ".zu-perf-hud .zu-hud-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:12px}" +
      ".zu-perf-hud .zu-hud-ml{display:block;font-size:var(--zu-ui-fs-sm);color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-mv{display:block;font-size:var(--zu-ui-fs-lg);font-weight:650;overflow-wrap:anywhere}" +
      ".zu-perf-hud .zu-hud-sep{height:1px;background:" + border + ";margin:12px 0}" +
      ".zu-perf-hud .zu-hud-lead{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}" +
      ".zu-perf-hud .zu-hud-lead-l{display:inline-flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}" +
      ".zu-perf-hud .zu-hud-scope{display:inline-flex;gap:2px}" +
      ".zu-perf-hud .zu-hud-scope-btn{padding:1px 8px;border-color:transparent}" +
      "/* 选中的范围：底色之外再描一圈边——浅色主题下底色几乎看不出来（设计图的胶囊也带边） */" +
      ".zu-perf-hud .zu-hud-scope-btn[aria-pressed=\"true\"]{border-color:" + border + "}" +
      ".zu-perf-hud .zu-hud-wall{margin-left:auto;white-space:nowrap}" +
      ".zu-perf-hud .zu-hud-seg{display:flex;gap:2px;height:8px;border-radius:3px;overflow:hidden;background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.06)));margin:9px 0 0}" +
      ".zu-perf-hud .zu-hud-seg i{display:block;min-width:2px;height:100%;background:currentColor}" +
      ".zu-perf-hud .zu-hud-legend-seg{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:7px;font-size:var(--zu-ui-fs-sm)}" +
      ".zu-perf-hud .zu-hud-activity{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:center;padding:5px 0;min-width:0}" +
      ".zu-perf-hud .zu-hud-activity>span{min-width:0;overflow-wrap:anywhere}" +
      ".zu-perf-hud .zu-hud-notice{border-left:3px solid currentColor;padding:8px 12px;border-radius:4px;background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.06)));color:" + dim + ";margin-top:9px}" +
      ".zu-perf-hud .zu-hud-notice.zu-hud-c-warning{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
      ".zu-perf-hud .zu-hud-actions{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}" +
      ".zu-perf-hud .zu-hud-btn.zu-hud-link{border-color:transparent;padding-right:0}" +
      "@media (max-width:480px){.zu-perf-hud .zu-hud-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.zu-perf-hud .zu-hud-side{max-width:100%;text-align:left;margin-left:0}" +
      ".zu-perf-hud .zu-hud-legend .zu-hud-lg-i:nth-child(n+3){display:none}.zu-perf-hud .zu-hud-legend .zu-hud-lg-more-wide{display:none}.zu-perf-hud .zu-hud-legend .zu-hud-lg-more-narrow{display:inline-flex}}" +
      "@media (prefers-reduced-motion:reduce){.zu-perf-hud *{animation:none!important;transition:none!important}}" +
      "</style>";
  }
  function zuHudHeroClass(m) {
    return "zu-hud-val" + (m.bandCls ? " " + m.bandCls : "") + (m.heroColor ? " zu-hud-c-" + m.heroColor : "") + (m.hero === "—" ? " zu-hud-none" : "");
  }
  function zuHudAxText(v) { return typeof v !== "number" || !isFinite(v) ? "" : v >= 10 ? String(Math.round(v)) : v >= 1 ? v.toFixed(1) : v.toFixed(2); }
  /* 档位说明的类：速度档位类（与主值同一个速度色，另加 zu-hud-band 提一档字重——浅色主题下小号彩色文字靠字重补偿）
   * 优先，其次是状态语气色 */
  function zuHudCapClass(m) { return m.capCls ? m.capCls + " zu-hud-band" : (m.capTone ? "zu-hud-c-" + m.capTone : ""); }
  function zuHudBodyHtml(body) {
    if (!body) return "";
    var out = "", i;
    if (body.kind === "segment") {
      var total = 0;
      for (i = 0; i < body.segments.length; i++) total += body.segments[i].ms;
      if (!total) return '<div class="zu-hud-notice">' + zuHudEsc(L("没有可画的耗时构成", "No time breakdown to show")) + "</div>";
      out = '<div class="zu-hud-seg" role="img" aria-label="' + zuHudEsc(L("耗时构成", "Time breakdown")) + '">';
      for (i = 0; i < body.segments.length; i++) out += '<i class="zu-hud-c-' + body.segments[i].color + '" style="flex:' + Math.round(body.segments[i].ms / total * 1000) + '"></i>';
      out += '</div><div class="zu-hud-legend-seg">';
      for (i = 0; i < body.segments.length; i++) out += '<span class="zu-hud-c-' + body.segments[i].color + '"><i class="zu-hud-dot" aria-hidden="true"></i> ' + zuHudEsc(body.segments[i].label) + " " + zuHudEsc(body.segments[i].text) + "</span>";
      out += "</div>";
      if (body.partial) out += '<div class="zu-hud-notice">' + zuHudEsc(body.note || L("部分请求或工具缺起止时间，构成不完整", "Some requests or tools lack timestamps; the breakdown is incomplete")) + "</div>";   // 请求范围带自己的提示（说的是这一条请求）
      return out;
    }
    if (body.kind === "activities") {
      out = '<div class="zu-hud-lead"><strong>' + zuHudEsc(body.lead) + '</strong><span class="zu-hud-dim">' + zuHudEsc(body.note || "") + "</span></div>";
      for (i = 0; i < body.rows.length; i++) {
        var r = body.rows[i];
        out += '<div class="zu-hud-activity"><span><i class="zu-hud-dot zu-hud-c-' + (r.color || "faint") + '" aria-hidden="true"></i> ' + zuHudEsc(r.label) +
          '</span><span class="zu-hud-dim">' + zuHudEsc(r.status) + '</span><span class="zu-hud-c-' + (r.color || "faint") + '">' + zuHudEsc(r.value) + "</span></div>";
      }
      if (body.more > 0) out += '<div class="zu-hud-dim">' + zuHudEsc(L("还有 " + body.more + " 个活动分支", body.more + " more active branch(es)")) + "</div>";
      return out;
    }
    return '<div class="zu-hud-notice' + (body.tone ? " zu-hud-c-" + body.tone : "") + '">' + zuHudEsc(body.text || "") + "</div>";
  }
  function zuHudPinLabel(pinned) { return pinned ? L("取消固定性能浮层", "Unpin performance panel") : L("固定性能浮层", "Pin performance panel"); }
  function zuHudHtml(m) {
    var color = m.color ? " zu-hud-c-" + m.color : "";
    var trend = m.chart.mode === "trend", pinLabel = zuHudPinLabel(m.pinned);
    var h = '<div class="zu-perf-hud" data-zu-hud-state="' + zuHudEsc(m.state) + '" data-zu-hud-view="' + zuHudEsc(m.view || "state") +
      '" data-zu-hud-enrich="' + zuHudEsc(m.enrich) + '" data-zu-hud-pinned="' + (m.pinned ? "1" : "0") + '" role="group" aria-label="' +
      zuHudEsc(L("生成性能", "Generation performance")) + '">' + zuHudCss();
    h += '<div class="zu-hud-top"><span class="zu-hud-title">' + zuIcon("performance", 16, "zu-hud-ico") + "<span data-zu-hud-f=\"title\">" + zuHudEsc(m.title) + '</span></span>' +
      '<span class="zu-hud-state' + color + '" aria-live="polite"><i class="zu-hud-dot" aria-hidden="true"></i><span data-zu-hud-f="stateLabel">' + zuHudEsc(m.label) + "</span></span>" +
      '<button type="button" class="zu-hud-btn zu-hud-pin" data-zu-hud-act="pin" data-zu-hud-f="pin" aria-pressed="' + (m.pinned ? "true" : "false") +
      '" aria-label="' + zuHudEsc(pinLabel) + '" title="' + zuHudEsc(pinLabel) + '">' + zuIcon("pin", 14) + "</button></div>";
    h += '<div class="zu-hud-meta"><span data-zu-hud-f="line2">' + zuHudEsc(m.line2) + '</span><span class="zu-hud-dim zu-hud-time" data-zu-hud-f="time">' + zuHudEsc(m.time) + "</span></div>";
    h += '<div class="zu-hud-hero"><div><span class="' + zuHudHeroClass(m) + '" data-zu-hud-f="hero">' + zuHudEsc(m.hero) + '</span><span class="zu-hud-unit" data-zu-hud-f="unit">' + zuHudEsc(m.unit) + '</span></div>' +
      '<div class="zu-hud-side" data-zu-hud-f="side"' + (m.sideV ? "" : " hidden") + '><b data-zu-hud-f="sideV">' + zuHudEsc(m.sideV) + '</b><br><span class="zu-hud-dim" data-zu-hud-f="sideL">' + zuHudEsc(m.sideL) + "</span></div></div>";
    h += '<div class="zu-hud-cap"><span' + (zuHudCapClass(m) ? ' class="' + zuHudCapClass(m) + '"' : '') + ' data-zu-hud-f="cap">' + zuHudEsc(m.cap) + '</span><span class="zu-hud-dim" data-zu-hud-f="cap2">' + zuHudEsc(m.cap2) + "</span></div>";
    h += '<div class="zu-hud-note zu-hud-dim" data-zu-hud-f="note"' + (m.note ? "" : " hidden") + ">" + zuHudEsc(m.note) + "</div>";
    h += '<div class="zu-hud-legend" data-zu-hud-f="legend"' + (trend ? "" : " hidden") + "></div>";
    /* 请求趋势图可聚焦（方向键切换请求），role=slider 把「第几个请求」暴露给读屏；实时采样图不可聚焦 */
    h += '<div class="zu-hud-chart' + (m.chart.color ? " zu-hud-c-" + m.chart.color : "") + (trend ? " zu-hud-chart-trend" : " zu-hud-chart-live") + '" data-zu-hud-f="chart"' + (m.chart.mode === "none" ? " hidden" : "") +
      (trend ? ' tabindex="0" role="slider" aria-label="' + zuHudEsc(L("请求趋势", "Request trend")) + '" aria-valuemin="1" aria-valuemax="' + m.chart.n + '" aria-valuenow="' + (m.chart.selIdx + 1) + '"'
        : ' aria-hidden="true"') + '>' +
      '<span class="zu-hud-ax zu-hud-ax-max" data-zu-hud-f="axMax" aria-hidden="true"></span><span class="zu-hud-ax zu-hud-ax-min" data-zu-hud-f="axMin" aria-hidden="true"></span>' +
      '<span class="zu-hud-ax zu-hud-ax-start" data-zu-hud-f="axStart" aria-hidden="true"' + (trend ? "" : " hidden") + '></span>' +
      '<span class="zu-hud-ax zu-hud-ax-now" aria-hidden="true">' + zuHudEsc(L("最近", "latest")) + '</span><div class="zu-hud-plot" data-zu-hud-f="plot"></div></div>' +
      '<div class="zu-hud-chart-cap zu-hud-dim" data-zu-hud-f="chartCap"' + (m.chart.cap && !trend ? "" : " hidden") + ">" + zuHudEsc(m.chart.cap) + "</div>";
    h += '<div class="zu-hud-metrics">';
    for (var i = 0; i < 3; i++) {
      var mt = m.metrics[i] || { label: "", value: "—" };
      h += '<div><span class="zu-hud-ml" data-zu-hud-f="m' + i + 'l">' + zuHudEsc(mt.label) + '</span><span class="zu-hud-mv" data-zu-hud-f="m' + i + 'v">' + zuHudEsc(mt.value) + "</span></div>";
    }
    /* 耗时构成的标题行是固定节点：「请求／所属轮次」两个切换按钮不随内容重画，点下去焦点不丢 */
    h += '</div><div class="zu-hud-sep"></div><div class="zu-hud-lead zu-hud-scope-row" data-zu-hud-f="lead"' + (m.scope ? "" : " hidden") + '><span class="zu-hud-lead-l"><strong>' +
      zuHudEsc(L("耗时构成", "Time breakdown")) + '</strong><span class="zu-hud-scope">' +
      '<button type="button" class="zu-hud-btn zu-hud-scope-btn" data-zu-hud-act="scope-request" data-zu-hud-f="scopeReq" aria-pressed="' + (m.scope === "request" ? "true" : "false") + '">' + zuHudEsc(L("请求", "Request")) + "</button>" +
      '<button type="button" class="zu-hud-btn zu-hud-scope-btn" data-zu-hud-act="scope-turn" data-zu-hud-f="scopeTurn" aria-pressed="' + (m.scope === "turn" ? "true" : "false") + '">' + zuHudEsc(L("所属轮次", "Its turn")) + "</button></span></span>" +
      '<span class="zu-hud-wall" data-zu-hud-f="wall"></span></div><div data-zu-hud-f="body">' + zuHudBodyHtml(m.body) + "</div>";
    h += '<div class="zu-hud-sep"></div><div class="zu-hud-actions"><button type="button" class="zu-hud-btn" data-zu-hud-act="classic">' + zuHudEsc(L("经典速度卡", "Classic speed card")) + "</button>" +
      '<button type="button" class="zu-hud-btn zu-hud-link" data-zu-hud-act="center" data-zu-hud-f="center"' + (m.center ? "" : " hidden") + ">" + zuHudEsc(L("性能洞察 ›", "Insights ›")) + "</button></div></div>";
    return h;
  }
  function zuHudFields(root) {
    var f = root.__zuHudFields;
    if (f && f.__root === root) return f;
    f = { __root: root };
    var els = root.querySelectorAll("[data-zu-hud-f]"), i;
    for (i = 0; i < els.length; i++) f[els[i].getAttribute("data-zu-hud-f")] = els[i];
    root.__zuHudFields = f;
    return f;
  }
  function zuHudText(el, text) {
    var t = String(text == null ? "" : text);
    if (el && el.textContent !== t) el.textContent = t;
  }
  function zuHudHidden(el, hide) {
    if (!el) return;
    if (!!el.hidden !== !!hide) el.hidden = !!hide;
  }
  /* 折线：面积 + 线，全部用 DOM API 建（见分片头注释）。趋势图按纵轴上下界（lo／hi）映射并留内边距；
   * 实时采样图沿用原先的 10% 余量。签名相同就不动 SVG——指针移动、指标联动都不进这里。 */
  function zuHudPtAt(chart, p) {   // 归一坐标 → 绘图区百分比（左右 XPAD%、上下 YPAD%；实时图上下 10%）
    var yp = chart.mode === "trend" ? ZU_HUD_YPAD : 10, v = chart.hi > chart.lo ? (p.y - chart.lo) / (chart.hi - chart.lo) : 0.5;
    var xp = chart.mode === "trend" ? ZU_HUD_XPAD : 0;   // 实时采样图左右不留边（右端就是「现在」），与 V4 原样一致
    return { x: xp + p.x * (100 - 2 * xp), y: yp + (1 - v) * (100 - 2 * yp) };
  }
  function zuHudChartSig(chart) {
    return chart.mode + "#" + chart.n + "#" + chart.min.toFixed(2) + "#" + chart.max.toFixed(2) + "#" + chart.lo.toFixed(2) + "#" + chart.hi.toFixed(2) + "#" +
      chart.pts.map(function (p) { return p.x.toFixed(3) + ":" + p.y.toFixed(2) + ":" + (p.key || ""); }).join(",");
  }
  function zuHudChartOf(chart) {
    if (chart.mode === "trend") {   // 趋势图用核心算好的纵轴上下界；拿不到（外部直接调 zuHudSpark）就按数据现算
      var tl = zuHudIsNum(chart.lo) ? chart.lo : 0, th = zuHudIsNum(chart.hi) ? chart.hi : 0;
      if (!(th > tl)) { var tb = zuHudBounds(chart.min, chart.max); tl = tb.lo; th = tb.hi; }
      return { mode: chart.mode, n: chart.n, pts: chart.pts, min: chart.min, max: chart.max, lo: tl, hi: th };
    }
    var span = chart.max - chart.min, lo = chart.min - span * 0.1, hi = chart.max + span * 0.1;   // 实时图：值域上下各留 10%
    if (!(hi > lo)) { lo = chart.min - 1; hi = chart.max + 1; }
    return { mode: chart.mode, n: chart.n, pts: chart.pts, min: chart.min, max: chart.max, lo: lo, hi: hi };
  }
  function zuHudSpark(container, chart) {
    if (!container) return;
    var c = zuHudChartOf(chart), sig = zuHudChartSig(c);
    if (container.__zuHudSparkSig === sig) return;
    container.__zuHudSparkSig = sig;
    var kids = container.children ? Array.prototype.slice.call(container.children) : [];   // 只换折线：绘图区里还盖着数据点、准线、数值标签（由 zuHudPlotSync 管）
    for (var k = kids.length - 1; k >= 0; k--) if (String(kids[k].tagName).toLowerCase() === "svg") container.removeChild(kids[k]);
    if (chart.mode === "none" || chart.pts.length < 2) return;
    var ns = "http://www.w3.org/2000/svg";
    var pts = chart.pts.map(function (p) { var q = zuHudPtAt(c, p); return [q.x.toFixed(2), q.y.toFixed(2)]; });
    var line = pts.map(function (p) { return p.join(","); }).join(" ");
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    var area = document.createElementNS(ns, "polygon");
    area.setAttribute("points", pts[0][0] + ",100 " + line + " " + pts[pts.length - 1][0] + ",100");
    area.setAttribute("fill", "currentColor"); area.setAttribute("opacity", "0.12");
    var poly = document.createElementNS(ns, "polyline");
    poly.setAttribute("points", line); poly.setAttribute("fill", "none"); poly.setAttribute("stroke", "currentColor");
    poly.setAttribute("stroke-width", "1.6"); poly.setAttribute("stroke-linejoin", "round"); poly.setAttribute("stroke-linecap", "round"); poly.setAttribute("vector-effect", "non-scaling-stroke");
    svg.appendChild(area); svg.appendChild(poly); container.appendChild(svg);
  }
  /* 模型图例（V4.1）：只列窗口里出现过的模型；「+N」两套（宽屏列出前 4 个、窄屏前 2 个），由 CSS 媒体查询决定显示哪套。
   * 简称的 title 给完整模型名与供应商。签名不变就不重画。 */
  function zuHudLegendSync(el, chart, colorOf) {
    if (!el) return;
    var models = chart.mode === "trend" && chart.legend ? chart.legend : [];
    zuHudHidden(el, models.length < 2);
    var sig = models.map(function (l) { return l.key + "=" + l.short + "=" + l.color; }).join("|");
    if (el.__zuHudLgSig === sig) return;
    el.__zuHudLgSig = sig;
    var h = "", i;
    for (i = 0; i < models.length && i < ZU_HUD_LEGEND_MAX; i++) {
      h += '<span class="zu-hud-lg-i" title="' + zuHudEsc((models[i].provider ? models[i].provider + " / " : "") + models[i].name) + '"><i class="zu-hud-dot"' +
        (models[i].color ? ' style="background:' + zuHudEsc(models[i].color) + '"' : "") + ' aria-hidden="true"></i>' + zuHudEsc(models[i].short) + "</span>";
    }
    function more(cls, kept) {
      var rest = models.slice(kept), n = rest.length;
      return n ? '<span class="' + cls + '" title="' + zuHudEsc(rest.map(function (l) { return l.name; }).join(" · ")) + '">+' + n + "</span>" : "";
    }
    el.innerHTML = h + more("zu-hud-lg-more-wide", ZU_HUD_LEGEND_MAX) + more("zu-hud-lg-more-narrow", ZU_HUD_LEGEND_NARROW);
  }
  /* 横坐标（0..1，相对绘图区）→ 最近的真实请求序号；点等距铺开并留 XPAD 内边距，单点恒为 0。纯算术，不触发布局。 */
  function zuHudNearest(chart, x01) {
    if (!chart || !chart.n) return -1;
    if (chart.n === 1) return 0;
    var u = (x01 - ZU_HUD_XPAD / 100) / (1 - 2 * ZU_HUD_XPAD / 100);
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    return Math.round(u * (chart.n - 1));
  }
  function zuHudIndexAt(plot, clientX) {
    var chart = plot.__zuHudChart;
    if (!chart || chart.mode !== "trend") return -1;
    var r = plot.__zuHudRect;
    if (!r) r = plot.__zuHudRect = plot.getBoundingClientRect();
    if (!(r.width > 0)) return -1;
    var x = (clientX - r.left) / r.width;
    return zuHudNearest(chart, x < 0 ? 0 : x > 1 ? 1 : x);
  }
  /* 就地重算：用最近一次装配好的输入、换一个选择再投影一次，只同步变化的节点（不重画浮层、不重查） */
  function zuHudResync(hud, el) {
    if (!hud || !hud.input || typeof zuHudModel !== "function") return false;
    var root = null;
    if (el && el.classList && el.classList.contains("zu-perf-hud")) root = el;                       // 就是 HUD 根
    else if (el && el.querySelector && el.querySelector(".zu-perf-hud")) root = el.querySelector(".zu-perf-hud");   // 包着它的浮层容器（主浮层／精简 chip 的浮层）
    else if (el && el.closest) root = el.closest(".zu-perf-hud");                                         // 它里面的元素（绘图区）
    if (!root) return false;
    var input = hud.input;
    input.now = Date.now(); input.selId = hud.selId; input.selLock = !!hud.selLock; input.lockId = hud.lockId; input.hoverIdx = hud.hoverIdx; input.segMode = hud.segMode; input.evicted = false;
    hud.model = zuHudModel(input);
    var ok = zuHudSync(root, hud.model, hud);
    if (ok && typeof hud.reposition === "function") {   // 内容高度可能变了（精简 chip 的浮层贴着 chip）
      hud.reposition();
      var pf = root.__zuHudFields;   // 浮层挪过位置：绘图区的几何缓存作废，下一次指针移动重量（不在 pointermove 里量）
      if (pf && pf.plot) pf.plot.__zuHudRect = null;
    }
    return ok;
  }
  function zuHudHover(hud, plot, idx) {
    if (!hud || !hud.model || !hud.model.chart) return;
    if (idx < 0) {   // 指针移出绘图区：有锁定就回到锁定的请求，没有就回到最新
      if (hud.hoverIdx < 0) return;
      hud.hoverIdx = -1; hud.selId = hud.lockId;
    } else {
      var items = hud.model.chart.items;
      if (!items || !items[idx] || (hud.hoverIdx === idx && hud.selId === items[idx].id)) return;   // 同一个请求重复命中不重画
      hud.hoverIdx = idx; hud.selId = items[idx].id;   // 锁定着时悬停照常预览别的请求，移出后回到锁定那条
    }
    zuHudResync(hud, plot);
  }
  function zuHudLockAt(hud, plot, idx) {
    var items = hud && hud.model && hud.model.chart ? hud.model.chart.items : null;
    if (!items || idx < 0 || !items[idx]) return;
    hud.lockId = hud.lockId === items[idx].id ? "" : items[idx].id;   // 再点同一条解除；点别的换锁定对象
    hud.selLock = !!hud.lockId; hud.selId = hud.lockId || items[idx].id;
    zuHudResync(hud, plot);
  }
  /* 当前所述请求的序号：指针悬停的那条 → 已选（锁定）的那条 → 最新一条。只读运行态，不触发布局。 */
  function zuHudCurIdx(hud) {
    var items = hud && hud.model && hud.model.chart ? hud.model.chart.items : null;
    if (!items || !items.length) return -1;
    if (hud.hoverIdx >= 0 && items[hud.hoverIdx]) return hud.hoverIdx;
    var i = hud.selId ? zuHudFindIdx(items, String(hud.selId)) : -1;
    return i >= 0 ? i : items.length - 1;
  }
  function zuHudArrow(hud, plot, dir) {
    var chart = hud && hud.model ? hud.model.chart : null;
    if (!chart || chart.mode !== "trend" || !chart.n) return false;
    var cur = zuHudCurIdx(hud);
    var idx = Math.max(0, Math.min(chart.n - 1, (cur < 0 ? chart.n - 1 : cur) + dir));
    hud.hoverIdx = idx; hud.selId = chart.items[idx].id;
    if (hud.lockId) hud.lockId = chart.items[idx].id;   // 锁定着：方向键移动的是锁定
    return zuHudResync(hud, plot);
  }
  /* Esc／失焦清选择：有锁定只解除锁定并回到最新（浮层不收）；没有选择就返回 false，交给既有的收起链 */
  function zuHudClearSel(hud, root) {
    if (!hud || (!hud.selId && !hud.lockId)) return false;
    hud.selId = ""; hud.lockId = ""; hud.selLock = false; hud.hoverIdx = -1;
    return zuHudResync(hud, root);
  }
  function zuHudResetSel(hud) {   // 浮层收起：选择一并清掉，下一次打开回到最新；排队中的那一帧悬停作废
    if (hud) { hud.selId = ""; hud.lockId = ""; hud.selLock = false; hud.hoverIdx = -1; hud.selGen = (hud.selGen | 0) + 1; }   // evictedAt 不在这里清：它只跟会话走（见 zuHudPrepare）
  }
  /* 「请求／所属轮次」切换（主浮层与精简 chip 的浮层共用）。「性能洞察 ›」不在这里开：设置中心在实例闭包里
   * （09 的 openSettings），外层分片词法上看不到它——入口的显示由实例侧告知（input.centerAvail），点击也由
   * 实例侧自己处理（08 zuHudActivate、11 的 act 钩子）。 */
  function zuHudAct(hud, root, act) {
    if ((act === "scope-request" || act === "scope-turn") && hud) { hud.segMode = act === "scope-request" ? "request" : "turn"; return zuHudResync(hud, root); }
    return false;
  }
  /* 绘图区的监听：每个绘图区元素只接一次（随浮层 DOM 一起销毁）。指针移动合并到下一帧，且只在命中序号变化时才重算。 */
  function zuHudWire(plot, hud) {
    if (plot.__zuHudWired) return;
    plot.__zuHudWired = true;
    var frame = 0, pendingX = 0, gen = 0;
    /* 排队期间浮层收起过（zuHudResetSel 让代数前进）就作废这一帧：否则会在已收起的浮层上留下一个选择，
     * 下一次打开时带着「历史请求」的高亮与准线 */
    function apply() { frame = 0; if (gen !== (hud.selGen | 0)) return; zuHudHover(hud, plot, zuHudIndexAt(plot, pendingX)); }
    plot.addEventListener("pointerenter", function () { plot.__zuHudRect = null; });   // 进绘图区时刷新一次几何缓存，移动中不再量
    plot.addEventListener("pointermove", function (e) {
      pendingX = e.clientX; gen = hud.selGen | 0;
      if (!frame) frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(apply) : (apply(), 0);
    });
    plot.addEventListener("pointerleave", function () {
      if (frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      frame = 0; zuHudHover(hud, plot, -1);
    });
    plot.addEventListener("click", function (e) { zuHudLockAt(hud, plot, zuHudIndexAt(plot, e.clientX)); });   // 触屏点选也走这里
    /* 键盘事件从获得焦点的地方往上冒：可聚焦的是绘图区的外层容器（tabindex 在它上面），所以监听挂在它身上 */
    var focusEl = plot.parentNode || plot;
    focusEl.addEventListener("keydown", function (e) {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); zuHudArrow(hud, plot, e.key === "ArrowRight" ? 1 : -1); }
      else if ((e.key === " " || e.key === "Enter") && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); zuHudLockAt(hud, plot, zuHudCurIdx(hud)); }   // 锁的是当前所述那条（没悬停就是最新）
      else if (e.key === "Escape" && zuHudClearSel(hud, plot)) { e.preventDefault(); e.stopPropagation(); }   // 有选择先清选择，不收浮层
    });
    focusEl.addEventListener("focusout", function () {   // 键盘预览（未锁定）随焦点离开而结束
      if (hud.lockId || !hud.selId) return;
      hud.selId = ""; hud.hoverIdx = -1; zuHudResync(hud, plot);
    });
  }
  /* 数据点、准线、数值标签：数据变了才重建数据点（至多窗口大小个）；选择变了只改类名与位置。 */
  function zuHudPlotSync(plot, chart, hud) {
    if (!plot || chart.mode !== "trend") return;
    if (hud) plot.__zuHudHud = hud;
    if (plot.__zuHudHud) zuHudWire(plot, plot.__zuHudHud);
    var sig = zuHudChartSig(chart);
    if (plot.__zuHudDotsSig !== sig) {
      plot.__zuHudDotsSig = sig; plot.__zuHudRect = null;
      for (var old = plot.querySelectorAll(".zu-hud-pt"), i = old.length - 1; i >= 0; i--) plot.removeChild(old[i]);
      var colors = {}, j;
      for (j = 0; j < chart.legend.length; j++) colors[chart.legend[j].key] = chart.legend[j].color;
      for (j = 0; j < chart.pts.length; j++) {
        var q = zuHudPtAt(chart, chart.pts[j]), dot = document.createElement("i");
        dot.className = "zu-hud-pt"; dot.setAttribute("data-zu-hud-i", String(j)); dot.setAttribute("aria-hidden", "true");
        dot.style.left = q.x.toFixed(2) + "%"; dot.style.top = q.y.toFixed(2) + "%";
        if (colors[chart.pts[j].key]) dot.style.background = colors[chart.pts[j].key];
        plot.appendChild(dot);
      }
      if (!plot.__zuHudXh) {
        plot.__zuHudXh = document.createElement("i"); plot.__zuHudXh.className = "zu-hud-xh"; plot.__zuHudXh.setAttribute("aria-hidden", "true"); plot.appendChild(plot.__zuHudXh);
        plot.__zuHudVl = document.createElement("span"); plot.__zuHudVl.className = "zu-hud-vlabel"; plot.__zuHudVl.setAttribute("aria-hidden", "true"); plot.appendChild(plot.__zuHudVl);
      }
    }
    plot.__zuHudChart = chart;
    var dots = plot.querySelectorAll(".zu-hud-pt"), k, sel = chart.hovering ? chart.selIdx : -1;
    for (k = 0; k < dots.length; k++) {   // 当前所述请求的点始终高亮（看得出面板在讲哪一条）
      var on = k === chart.selIdx;
      if (dots[k].classList.contains("zu-hud-pt-sel") !== on) dots[k].classList.toggle("zu-hud-pt-sel", on);
    }
    var xh = plot.__zuHudXh, vl = plot.__zuHudVl, pt = sel >= 0 ? chart.pts[sel] : null;
    if (!xh || !vl) return;
    if (!pt) { zuHudHidden(xh, true); zuHudHidden(vl, true); return; }
    var pos = zuHudPtAt(chart, pt), w = plot.clientWidth, half = vl.offsetWidth / 2 + 2, xPx = pos.x / 100 * w;
    if (w > 0) xPx = xPx < half ? half : xPx > w - half ? w - half : xPx;   // 数值标签不超出绘图区
    xh.style.left = pos.x.toFixed(2) + "%"; zuHudHidden(xh, false);
    zuHudText(vl, pt.y.toFixed(1));   // 与主值同一个格式（一位小数）
    zuHudHidden(vl, false);
    vl.style.left = (w > 0 ? xPx.toFixed(1) + "px" : pos.x.toFixed(2) + "%"); vl.style.top = pos.y.toFixed(2) + "%";
    /* 上下避让：默认放在点的上方；上方放不下（点贴近绘图区顶部）就放到下方，两边都紧时挑宽裕的一边。 */
    var pH = plot.clientHeight || 0, need = vl.offsetHeight + 11, above = pos.y / 100 * pH, below = pH - above;
    var putBelow = above < need && below >= need || (above < need && below > above);
    if (vl.classList.contains("zu-hud-vlabel-below") !== putBelow) vl.classList.toggle("zu-hud-vlabel-below", putBelow);
  }
  /* 精简 chip 的浮层（tpsTip）定位：与 showTpsTip 同一公式（贴 chip 左缘、上方 8px、放不下改下方并钳进视口）。
   * HUD 就地刷新后高度会变，调用方按需重定位。 */
  function zuHudPlaceTps(tipEl, anchor) {
    if (!tipEl || !anchor || !anchor.getBoundingClientRect || anchor.isConnected === false) return;   // 锚已脱离 DOM（矩形全 0）：不动，免得跳到视口角落
    var r = anchor.getBoundingClientRect(), tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = Math.max(8, Math.min(r.left, vw - tw - 8)), top = r.top - th - 8;
    if (top < 8) top = Math.max(8, Math.min(r.bottom + 8, vh - th - 8));
    tipEl.style.left = Math.round(left) + "px";
    tipEl.style.top = Math.round(top) + "px";
  }
  function zuHudSetPressed(el, on) {
    if (el && el.getAttribute("aria-pressed") !== (on ? "true" : "false")) el.setAttribute("aria-pressed", on ? "true" : "false");
  }
  function zuHudAria(el, name, value) {
    if (el && el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
  /* 就地刷新：只改文本、类名、hidden、折线点与数据点的属性，不替换任何节点——焦点、选择、指针命中的按钮都留在原地。
   * hud 可省略（省略时绘图区的交互拿不到运行态，等下一次带 hud 的同步再接上）。 */
  function zuHudSync(container, m, hud) {
    if (!container || !m) return false;
    var root = container.classList && container.classList.contains("zu-perf-hud") ? container
      : (container.querySelector ? container.querySelector(".zu-perf-hud") : null);
    if (!root) return false;
    var f = zuHudFields(root), i;
    if (hud) hud.root = root;
    zuHudAria(root, "data-zu-hud-state", m.state);
    zuHudAria(root, "data-zu-hud-view", m.view || "state");
    zuHudAria(root, "data-zu-hud-enrich", m.enrich);
    var wasPinned = root.getAttribute("data-zu-hud-pinned") === "1";
    zuHudAria(root, "data-zu-hud-pinned", m.pinned ? "1" : "0");
    if (wasPinned !== !!m.pinned && f.plot) f.plot.__zuHudRect = null;   // 固定会把浮层撑宽：绘图区的几何缓存作废，下一次指针移动重量
    var color = m.color ? " zu-hud-c-" + m.color : "";
    if (f.title) zuHudText(f.title, m.title);
    if (f.stateLabel && f.stateLabel.parentNode) {
      var cls = "zu-hud-state" + color;
      if (f.stateLabel.parentNode.className !== cls) f.stateLabel.parentNode.className = cls;
      zuHudText(f.stateLabel, m.label);
    }
    if (f.pin) {
      var pinLabel = zuHudPinLabel(m.pinned);
      zuHudSetPressed(f.pin, m.pinned); zuHudAria(f.pin, "aria-label", pinLabel); zuHudAria(f.pin, "title", pinLabel);
    }
    zuHudText(f.line2, m.line2); zuHudText(f.time, m.time); zuHudAria(f.time, "title", m.timeFull || "");
    if (f.hero) { zuHudText(f.hero, m.hero); var hc = zuHudHeroClass(m); if (f.hero.className !== hc) f.hero.className = hc; }
    if (f.cap) { var capCls = zuHudCapClass(m); if (f.cap.className !== capCls) f.cap.className = capCls; }
    zuHudText(f.unit, m.unit);
    if (f.side) { var sc = "zu-hud-side" + (m.sideTone ? " zu-hud-side-" + m.sideTone : ""); if (f.side.className !== sc) f.side.className = sc; }
    zuHudHidden(f.side, !m.sideV); zuHudText(f.sideV, m.sideV); zuHudText(f.sideL, m.sideL);
    zuHudText(f.cap, m.cap); zuHudText(f.cap2, m.cap2);
    if (f.note) { zuHudHidden(f.note, !m.note); zuHudText(f.note, m.note || ""); }
    var trend = m.chart.mode === "trend";
    zuHudLegendSync(f.legend, m.chart);
    if (f.chart) {
      var cc = "zu-hud-chart" + (m.chart.color ? " zu-hud-c-" + m.chart.color : "") + (trend ? " zu-hud-chart-trend" : " zu-hud-chart-live");
      if (f.chart.className !== cc) f.chart.className = cc;
      zuHudSpark(f.plot, m.chart);
      zuHudPlotSync(f.plot, m.chart, hud);
      /* 趋势图可聚焦（方向键切换请求）、实时采样图不可聚焦。浮层常是先按「读取中」画出来、回包后就地刷新成趋势图，
       * 所以 tabindex／role／aria-hidden 要在每次同步时跟着图种走，不能只在初建时写一次。 */
      if (trend) {
        if (f.chart.getAttribute("tabindex") !== "0") f.chart.setAttribute("tabindex", "0");
        zuHudAria(f.chart, "role", "slider"); zuHudAria(f.chart, "aria-label", L("请求趋势", "Request trend"));
        if (f.chart.getAttribute("aria-hidden") !== null && typeof f.chart.removeAttribute === "function") f.chart.removeAttribute("aria-hidden");
        zuHudAria(f.chart, "aria-valuemin", "1");   // 读屏：一共几条、现在第几条、什么模型、多快
        zuHudAria(f.chart, "aria-valuemax", String(m.chart.n)); zuHudAria(f.chart, "aria-valuenow", String(m.chart.selIdx + 1));
        zuHudAria(f.chart, "aria-valuetext", (m.time || "") + "，" + (m.line2 || "") + "，" + (m.hero === "—" ? "" : m.hero + m.unit));
      } else {
        if (f.chart.getAttribute("tabindex") !== null && typeof f.chart.removeAttribute === "function") f.chart.removeAttribute("tabindex");
        if (f.chart.getAttribute("role") === "slider" && typeof f.chart.removeAttribute === "function") f.chart.removeAttribute("role");
        zuHudAria(f.chart, "aria-hidden", "true");
      }
    }
    var axOn = m.chart.mode !== "none";   // 纵轴刻度：只在真画线（或单点）时显示
    zuHudHidden(f.axMax, !axOn); zuHudHidden(f.axMin, !axOn);
    if (axOn) {
      var c = zuHudChartOf(m.chart);
      zuHudText(f.axMax, zuHudAxText(trend ? c.hi : c.max)); zuHudText(f.axMin, zuHudAxText(trend ? c.lo : c.min));   // 实时图标采样最值；趋势图标取整后的上下界
    }
    zuHudHidden(f.axStart, !trend);
    if (trend) zuHudText(f.axStart, m.chart.xStart || "");
    zuHudHidden(f.chart, m.chart.mode === "none");
    zuHudHidden(f.chartCap, !(m.chart.cap && !trend)); zuHudText(f.chartCap, m.chart.cap);
    for (i = 0; i < 3; i++) {
      var mt = m.metrics[i] || { label: "", value: "—" };
      zuHudText(f["m" + i + "l"], mt.label); zuHudText(f["m" + i + "v"], mt.value);
    }
    zuHudHidden(f.lead, !m.scope);
    if (f.scopeReq && f.scopeTurn) { zuHudSetPressed(f.scopeReq, m.scope === "request"); zuHudSetPressed(f.scopeTurn, m.scope === "turn"); }
    zuHudText(f.wall, m.scope && m.body && m.body.kind === "segment" ? (m.body.wallText || "") : "");
    if (f.body) {
      var html = zuHudBodyHtml(m.body);
      if (root.__zuHudBodySig !== html) { f.body.innerHTML = html; root.__zuHudBodySig = html; }
    }
    zuHudHidden(f.center, !m.center);
    if (f.plot && f.chart && !f.chart.hidden) f.plot.__zuHudRect = null;
    return true;
  }
  function zuHudActName(el) {
    try {
      var hit = el && el.closest ? el.closest("[data-zu-hud-act]") : null;
      return hit ? String(hit.getAttribute("data-zu-hud-act") || "") : "";
    } catch (e) { return ""; }
  }
  function zuHudInTip(container, el) {
    try { return !!(container && el && container.querySelector && container.querySelector(".zu-perf-hud") && container.contains(el)); } catch (e) { return false; }
  }
  function zuHudFocusables(root) {
    var out = [], els = root && root.querySelectorAll ? root.querySelectorAll("button.zu-hud-btn") : [], i;
    for (i = 0; i < els.length; i++) if (!els[i].hidden && !els[i].disabled) out.push(els[i]);
    return out;
  }
  /* 报错横幅：按会话 id 认领（横幅所在窗格的 data-session-id）；有界复询，不做全量持续观察。 */
  function zuHudBanner(hud, sid, now) {
    if (!hud) return null;
    if (!sid || sid === "draft") { hud.banner = null; return null; }
    var interval = (hud.banner || hud.errOn) ? ZU_HUD_BANNER_FAST_MS : ZU_HUD_BANNER_SLOW_MS;
    if (hud.bannerSid === sid && now - hud.bannerAt < interval) return hud.banner || null;
    hud.bannerAt = now; hud.bannerSid = sid;
    var found = null;
    try {
      var list = document.querySelectorAll('[data-testid="chat-error-banner"]'), i;
      for (i = 0; i < list.length; i++) {
        var pane = list[i].closest ? list[i].closest("[data-session-id]") : null;
        if (!pane || pane.getAttribute("data-session-id") !== sid) continue;
        var code = String(list[i].getAttribute("data-error-code") || "");
        found = { code: code, cls: zuHudErrorClass(code) };
        break;
      }
    } catch (e) { found = null; }
    hud.banner = found;
    return found;
  }
  /* 请求级明细：经主进程性能域一次性查询。缓存期内不发请求；过期后后台刷新——刷新期间继续显示上一次的数据
   * （不闪回降级态）；失败退避 30 秒不频繁重试；会话已切换或有更新请求在途的回包丢弃。 */
  function zuHudEnrichView(hud) {
    return { state: hud.enrich, reason: hud.enrichReason, data: hud.enrich === "ready" ? hud.enrichData : null };
  }
  function zuHudEnrich(hud, sid, now, remote) {
    if (!hud) return { state: "none", reason: "", data: null };
    if (hud.enrichSid !== (sid || "")) {
      hud.enrichSid = sid || ""; hud.enrich = "none"; hud.enrichReason = ""; hud.enrichAt = 0; hud.enrichReqAt = 0;
      hud.enrichNextAt = 0; hud.enrichPending = false; hud.enrichData = null;
    }
    if (!sid || sid === "draft") { hud.enrich = "unsupported"; hud.enrichReason = "no_session"; return zuHudEnrichView(hud); }
    if (remote) { hud.enrich = "unavailable"; hud.enrichReason = "remote_scope"; return zuHudEnrichView(hud); }
    if (hud.enrichPending) {
      if (now - hud.enrichReqAt < ZU_HUD_ENRICH_TIMEOUT_MS) return zuHudEnrichView(hud);   // 在途：等回包（已有数据的照常显示）
      hud.enrichPending = false;                               // 超时也是一次失败：退避从此起算，不立刻重发
      hud.enrichNextAt = now + ZU_HUD_ENRICH_TTL_MS * 3;
      if (hud.enrich !== "ready") { hud.enrich = "error"; hud.enrichReason = "timeout"; }
      return zuHudEnrichView(hud);
    }
    if (now < hud.enrichNextAt) return zuHudEnrichView(hud);   // 缓存期／退避期内：不发请求
    var seq = (hud.enrichSeq = (hud.enrichSeq || 0) + 1);
    hud.enrichPending = true; hud.enrichReqAt = now;
    if (hud.enrich !== "ready") hud.enrich = "loading";        // 没有可显示的数据才进「读取中」
    try {
      pluginRequest("perf-snapshot", { sessionId: sid }, function (reply) {
        if (seq !== hud.enrichSeq || hud.enrichSid !== sid) return;   // 会话已切换或有更新的请求：丢弃
        var perf = reply && reply.perf, at = now;                        // 缓存按请求发出那一拍起算（数据至少有这么旧）
        hud.enrichPending = false; hud.enrichAt = at;
        if (reply && reply.ok === true && perf && perf.v === 1 && perf.ok === true && perf.data && perf.data.session_id === sid) {
          hud.enrich = "ready"; hud.enrichData = perf.data; hud.enrichReason = ""; hud.enrichNextAt = at + ZU_HUD_ENRICH_TTL_MS;
        } else {
          hud.enrichData = null; hud.enrichNextAt = at + ZU_HUD_ENRICH_TTL_MS * 3;
          if (reply && reply.ok === false && reply.status === "unavailable") {
            hud.enrich = "unavailable"; hud.enrichReason = String(reply.reason || "restart_required");
          } else if (reply && reply.ok === true && perf && perf.v === 1 && perf.ok === false) {
            hud.enrich = "unsupported"; hud.enrichReason = String(perf.error && perf.error.code || "unsupported");
          } else if (reply && typeof reply.error === "string") {
            hud.enrich = "unavailable"; hud.enrichReason = /unknown action/.test(reply.error) ? "unknown_action" : "error";
          } else {
            hud.enrich = "error"; hud.enrichReason = "bad_reply";
          }
        }
      });
    } catch (e) {
      hud.enrichPending = false; hud.enrich = "error"; hud.enrichReason = "request_failed";
      hud.enrichAt = now; hud.enrichNextAt = now + ZU_HUD_ENRICH_TTL_MS * 3;
    }
    return zuHudEnrichView(hud);
  }
  /* 每拍装配：把实例侧给的真实视图补成核心投影的完整输入（横幅、明细、状态计时、采样序列、请求选择）。
   * 实例侧只管传「它知道的」，这里不做任何新的观测。 */
  function zuHudPrepare(hud, input) {
    if (!hud) return input;
    var st = input.stats || null, sess = input.sess || {}, now = input.now, sv = input.speedView || null;
    input.banner = zuHudBanner(hud, input.sid, now);
    input.runningSubagents = st && Array.isArray(st.runningSubagents) ? st.runningSubagents.length : 0;
    input.hasReasoning = !!(st && Array.isArray(st.kinds) && st.kinds.indexOf("reasoning") >= 0);
    input.enrich = input.enrichWant ? zuHudEnrich(hud, input.sid, now, input.remote) : (hud.enrich === "ready" ? zuHudEnrichView(hud) : { state: "none", reason: "", data: null });
    /* 请求选择（V4.1）：换会话就清；锁定的请求滑出趋势窗口就释放（回到最新）并提示一次。明细没到位（读取中／降级）
     * 时窗口未知，不判淘汰。 */
    if (hud.selSid !== (input.sid || "")) { hud.selSid = input.sid || ""; zuHudResetSel(hud); hud.evictedAt = 0; }
    if ((hud.lockId || hud.selId) && input.enrich.state === "ready") {
      var pool = zuHudPool(input.enrich), keep = hud.lockId || hud.selId;
      if (pool.items.length && zuHudFindIdx(pool.items, keep) < 0) { hud.evicted = !!hud.lockId; if (hud.lockId) hud.evictedAt = now; zuHudResetSel(hud); }
    }
    input.evictedAt = hud.evictedAt || 0;   // 毫秒时间戳：不能写 | 0（会截成 32 位）
    input.selId = hud.selId; input.selLock = !!hud.selLock; input.lockId = hud.lockId; input.hoverIdx = hud.hoverIdx; input.segMode = hud.segMode; input.evicted = hud.evicted;
    hud.evicted = false; hud.input = input;
    var frameTps = sess.last ? zuHudPos(sess.last.tps) : 0;
    /* 「有数据」= 统计帧有速度，或性能域的信封里有最近请求／最近一轮／任何请求与轮次；信封明确说没有的才算空 */
    var ed = input.enrich.state === "ready" && input.enrich.data ? input.enrich.data : null;
    input.hasData = zuHudPos(sess.avg_tps) > 0 || frameTps > 0 || !!(ed && (ed.latest_request || ed.turn ||
      (ed.requests && ed.requests.n > 0) ||
      (ed.session && ((ed.session.requests | 0) > 0 || (ed.session.turns | 0) > 0))));
    if (input.live && st && !st.complete && sv && sv.kind === "estimate") zuHudRingPush(hud, now, sv.speedValue);
    var key = input.turnKey || "";
    if (key !== hud.turnKey) { hud.turnKey = key; hud.state = ""; zuHudRingClear(hud); }
    zuHudErrorTrack(hud, input.banner, key);
    var stateKey = zuHudDecide(input);
    /* 轮刚跑完回到「最近完成」：让请求级明细立刻过期，新完成的请求下一次装配就进趋势（刷新期间照常显示旧数据） */
    if (stateKey === "idle" && hud.state && hud.state !== "idle" && hud.enrich === "ready" && !hud.enrichPending) hud.enrichNextAt = 0;
    if (stateKey !== hud.state) { hud.state = stateKey; hud.since = stateKey === "idle" ? 0 : now; }
    input.since = hud.since; input.errCount = hud.errCount; input.errCls = hud.errCls; input.errCode = hud.errCode;
    input.ring = zuHudRingSeries(hud, now, ZU_HUD_CHART_MS);
    return input;
  }
