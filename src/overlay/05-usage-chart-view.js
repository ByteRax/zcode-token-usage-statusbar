  function zuChartTimeLabel(ms, bucket, detailed) {
    var d = new Date(ms), date = (detailed ? d.getFullYear() + "/" : "") + (d.getMonth() + 1) + "/" + d.getDate();
    if (bucket !== "hour") return date;
    /* v664：时区后缀（UTC+08:00 等）默认去除（用户 12-07）——轴/取数/范围/悬停只显本地日期时间。 */
    return date + (bucket === "hour" ? " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") : "");
  }

  /* v715：Y 轴最小宽 60→34（动态轴宽=实测刻度文本+6px 安全间距，P1）；紧凑布局下
   * 不再给轴预留固定大边距。 */
  function zuChartGeometry(bins, width, axisWidth) {
    var left = Math.min(width - 70, Math.max(34, (axisWidth || 0) + 6));
    var right = width - 8, start = left + 16, end = right - 16;
    var first = bins[0].startMs, last = bins[bins.length - 1].startMs;
    function xpos(i) { return first === last ? (start + end) / 2 : start + (bins[i].startMs - first) / (last - first) * (end - start); }
    var step = (end - start) / Math.max(1, bins.length);
    for (var i = 1; i < bins.length; i++) step = Math.min(step, xpos(i) - xpos(i - 1));
    return { left: left, right: right, xpos: xpos, barWidth: Math.max(1, Math.min(28, step * .7)) };
  }

  function zuChartHitTest(items, options, width, x, grouped, geometry) {
    grouped = grouped || zuChartGroup(items, options.split || "model", options.metric || "tokens");
    if (!grouped || !grouped.bins.length || !(width > 80) || !isFinite(x)) return null;
    var bins = grouped.bins, layout = geometry || zuChartGeometry(bins, width, 0), nearest = 0;
    for (var i = 1; i < bins.length; i++) {
      if (Math.abs(x - layout.xpos(i)) < Math.abs(x - layout.xpos(nearest))) nearest = i;
    }
    var reach = options.mode === "line" ? 8 : layout.barWidth / 2 + 5;
    return Math.abs(x - layout.xpos(nearest)) <= reach ? bins[nearest] : null;
  }

  /* 3.2（Issue #862）：代理归属拆分的显示名与专属色类（分片顶层，tooltip/工具栏共用）。
   * split!=="agentUa" 返回 null = 走既有模型/供应商路径。 */
  function zuChartUaGroupName(split, g, label) {
    if (split !== "agentUa") return null;
    var k = g && g.parts && g.parts[0];
    return k === "main" ? label("主代理", "Main agent") : k === "sub" ? label("子代理", "Subagents")
      : k === "mixed" ? label("主 + 子混合", "Main + sub mixed") : label("未知归属", "Unknown attribution");
  }
  function zuChartUaColorCls(split, g) {
    if (split !== "agentUa") return null;
    var k = g && g.parts && g.parts[0];
    return k === "main" ? "zu-ua-color-main" : k === "sub" ? "zu-ua-color-child" : "zu-ua-color-mixed";
  }

  /* 与图上可见序列一致：可加指标的第七组起合并为“其他”。 */
  function zuChartTooltip(grouped, bin, options, tr, format) {
    if (!grouped || !bin) return "";
    options = options || {};
    function text(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
    function label(zh, en) { return typeof tr === "function" ? tr(zh, en) : zh; }
    var metric = options.metric || "tokens", split = options.split || "model";
    if (metric === "cost" && !options.cost) return "";
    function value(v) {
      if (v == null || !isFinite(v)) return "—";
      return (typeof format === "function" ? format(v, metric) : String(Math.round(v * 100) / 100)) + (metric === "speed" ? " t/s" : "");
    }
    var top = grouped.groups.slice(0, 6);
    var highlighted = grouped.groups.filter(function (g) { return g.key === options.highlight; })[0];
    if (highlighted && top.indexOf(highlighted) < 0) { top = top.slice(0, 5); top.push(highlighted); }
    var rest = grouped.groups.filter(function (g) { return top.indexOf(g) < 0; });
    function line(name, val, color) {
      return '<div class="zu-chart-tooltip-row"><span><i class="zu-chart-swatch ' + color + '"></i>' + text(name) + '</span><b>' + text(value(val)) + '</b></div>';
    }
    /* v717 标题行：日期左、指标名右（低视觉权重）；字号分级见 statGroupCore .zu-chart-tooltip-title */
    var metricName = metric === "cost" ? label("费用", "Cost") : metric === "calls" ? label("请求", "Requests") :
      metric === "speed" ? label("速度", "Speed") : metric === "ttft" ? label("首字耗时", "TTFT") :
      metric === "traffic" ? label("流量", "Traffic") : label("Token", "Tokens");
    var html = '<div class="zu-chart-tooltip-title"><b>' + text(zuChartTimeLabel(bin.startMs, options.bucket, true)) + '</b>' +
      '<span>' + text(metricName) + '</span></div>';
    if (bin.clipped) html += '<div class="zu-chart-meta">' + text(label("时段起点受时间范围限制", "Bucket start is limited by the time range")) + '</div>';
    top.forEach(function (g) {
      if (!bin.parts[g.key]) return;
      var name = zuChartUaGroupName(split, g, label) !== null ? zuChartUaGroupName(split, g, label)
        : g.parts.map(function (p) { return p || label("未知", "Unknown"); }).join(" · ");
      html += line(name, bin.values[g.key], zuChartUaColorCls(split, g) || ("zu-chart-color-" + zuChartColor(split, g.colorKey)));
    });
    if (rest.length && grouped.additive) {
      var other = 0, seen = false, known = true;
      rest.forEach(function (g) {
        if (!bin.parts[g.key]) return;
        seen = true;
        if (bin.values[g.key] == null) known = false; else other += bin.values[g.key];
      });
      if (metric === "cost" && seen && known) other = zuChartCostSum(bin.parts, rest.map(function (g) { return g.key; }));
      if (seen) html += line(label("其他", "Other"), known ? other : null, "zu-chart-other");
    }
    if (grouped.additive) {
      var total = 0, totalKnown = true;
      Object.keys(bin.parts).forEach(function (key) {
        if (bin.values[key] == null) totalKnown = false;
        else total += bin.values[key];
      });
      if (metric === "cost" && totalKnown) total = zuChartCostSum(bin.parts, Object.keys(bin.parts));
      html += '<div class="zu-chart-tooltip-row zu-chart-tooltip-total"><span>' + text(label("合计", "Total")) + '</span><b>' + text(value(totalKnown ? total : null)) + '</b></div>';
    }
    return html;
  }

  /* v717 悬停气泡智能定位（纯函数，零布局读取）：鼠标右侧 gap 优先、装不下翻左侧；
   * prefer 保持同桶内已选方向（防左右反复跳动）；垂直先「鼠标上方」、顶部放不下翻
   * 下方、再放不下钳回边界内。结果恒在 [0, bounds-size] 内——气泡绝对定位于
   * .zu-chart-plot-wrap，钳制保证不扩展任何滚动祖先的滚动范围。 */
  function zuChartTooltipPlacement(p) {
    p = p || {};
    var gap = typeof p.gap === "number" && isFinite(p.gap) && p.gap >= 0 ? p.gap : 12;
    var bw = Math.max(0, p.bubbleWidth || 0), bh = Math.max(0, p.bubbleHeight || 0);
    var vw = Math.max(0, p.boundsWidth || 0), vh = Math.max(0, p.boundsHeight || 0);
    function finiteOr(v) { return typeof v === "number" && isFinite(v) ? v : 0; }
    var px = Math.max(0, Math.min(finiteOr(p.pointerX), vw)), py = Math.max(0, Math.min(finiteOr(p.pointerY), vh));
    function clampX(left) { return Math.max(0, Math.min(left, Math.max(0, vw - bw))); }
    function clampY(top) { return Math.max(0, Math.min(top, Math.max(0, vh - bh))); }
    var right = px + gap, flipped = px - gap - bw, placement, left;
    if (p.prefer === "left" && flipped >= 0) { placement = "left"; left = flipped; }
    else if (right + bw <= vw) { placement = "right"; left = right; }
    else if (flipped >= 0) { placement = "left"; left = flipped; }
    else { placement = "right"; left = clampX(right); }
    var above = py - gap - bh, below = py + gap, top;
    if (above >= 0) top = above;
    else if (below + bh <= vh) top = below;
    else top = clampY(above);
    return { left: Math.round(left), top: Math.round(top), placement: placement };
  }

  /* 图表纯渲染：仅输出静态标记，事件及数据生命周期由调用方负责。 */
  function zuChartMarkup(items, options, tr, format) {
    options = options || {};
    var metric = options.metric || "tokens", split = options.split || "model", mode = options.mode || "bars";
    var costAvailable = !!options.cost && zuChartCostsUsable(items);
    if (metric === "cost" && !costAvailable) metric = "tokens";
    var grouped = zuChartGroup(items, split, metric);
    if (!grouped) return "";
    function text(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
    function label(zh, en) { return typeof tr === "function" ? tr(zh, en) : zh; }
    function value(v, kind) { return v == null || !isFinite(v) ? "—" : (typeof format === "function" ? format(v, kind || metric) : String(Math.round(v * 100) / 100)); }
    function keyName(g) {
      /* 3.2（Issue #862）：代理归属拆分显示名（主/子/混合/未知），其余维度 parts 直拼 */
      var ua = zuChartUaGroupName(split, g, label);
      if (ua !== null) return ua;
      return g.parts.map(function (p) { return p || label("未知", "Unknown"); }).join(" · ");
    }
    function color(key) { return zuChartColor(split, key); }
    function choices(group, entries, current) {
      var groupLabel = group === "metric" ? label("图表指标", "Chart metric") : group === "mode" ? label("图表类型", "Chart type") : label("拆分维度", "Split by");
      return '<div class="zu-chart-choices" role="group" aria-label="' + text(groupLabel) + '">' + entries.map(function (entry) {
        var on = entry[0] === current;
        var name = label(entry[1], entry[2]);
        var icon = group === "mode" && typeof zuIcon === "function" ? zuIcon(entry[0] === "bars" ? "chartBars" : "chartLine", 16) : "";
        return '<button type="button" data-zu-chart-' + group + '="' + entry[0] + '" aria-pressed="' + (on ? "true" : "false") + '"' +
          (icon ? ' aria-label="' + text(name) + '" title="' + text(name) + '"' : "") +
          (entry[3] ? ' disabled title="' + text(label("当前数据不可用", "Unavailable for this data")) + '"' : "") + '>' + (icon || text(name)) + '</button>';
      }).join("") + '</div>';
    }
    /* v715 紧凑工具栏：A 指标组 + B 拆分组靠左、C 类型组（图标）靠右，单行优先、
     * 装不下按组换行（.zu-chart-spring 吃掉行尾剩余空间）。「更多指标」下拉
     * （v642 的 7 个扩展指标入口）随紧凑化退役，组 aria-label 保留键盘/读屏能力。 */
    var buttons = choices("metric", [["tokens", "Token", "Tokens"], ["cost", "费用", "Cost", !costAvailable],
      ["calls", "请求", "Requests"], ["speed", "速度", "Speed"], ["ttft", "首字耗时", "TTFT"],
      ["traffic", "流量", "Traffic", !options.trafficAvailable]], metric) +
      choices("split", [["model", "模型", "Model"], ["modelAt", "模型·供应商", "Model · provider"],
        ["provider", "供应商", "Provider"], ["agent", "Agent", "Agent", !options.agentAvailable],
        ["source", "请求来源", "Source", !options.sourceAvailable],
        ["agentUa", "代理归属", "Agent attribution", !options.agentUaAvailable]], split) +
      '<span class="zu-chart-spring"></span>' +
      choices("mode", [["bars", "柱状", "Bars"], ["line", "折线", "Line"]], mode);
    /* v716 State D：查询成功但无分组 → 统一中性空态终态（图标+文案，无虚构零值、
     * 不保留大高度）；「流量数据不可用」是指标可用性提示，不走空态。 */
    if (!grouped.groups.length) return '<div class="zu-chart-controls">' + buttons + '</div>' + zuChartEmptyMarkup(label);
    if (metric === "traffic") return '<div class="zu-chart-controls">' + buttons + '</div><div class="zu-chart-empty">' + text(label("流量数据不可用", "Traffic unavailable")) + '</div>';
    /* v641 选中态：点击图表先选桶、点击排行先选组，
     * 选中 chips + 显式「查看请求」才下钻；重复点击同组/同桶取消。多选对比≠下钻过滤，
     * 「其他」不可选为身份。 */
    var picked = options.picked || {};
    var pickedGroup = picked.groupKey ? grouped.groups.filter(function (g) { return g.key === picked.groupKey; })[0] : null;
    var selChips = "";
    if (picked.bucketStartMs != null || pickedGroup) {
      selChips = '<div class="zu-chart-sel" role="status" aria-label="' + text(label("图表选中", "Chart selection")) + '">';
      if (picked.bucketStartMs != null) {
        selChips += '<span class="zu-chart-sel-chip">' + text(label("时段 ", "Bucket ") + zuChartTimeLabel(picked.bucketStartMs, options.bucket, true)) +
          '<button type="button" data-zu-chart-unpick="bucket" aria-label="' + text(label("清除时段选择", "Clear bucket selection")) + '">×</button></span>';
      }
      if (pickedGroup) {
        selChips += '<span class="zu-chart-sel-chip">' + text(keyName(pickedGroup)) +
          '<button type="button" data-zu-chart-unpick="group" aria-label="' + text(label("清除分组选择", "Clear group selection")) + '">×</button></span>';
      }
      var drillablePick = (!pickedGroup || (pickedGroup.noDrill !== true && zuChartPartsFilterable(pickedGroup.parts))) &&
        (picked.bucketStartMs == null || zuChartBucketDrillable({ startMs: picked.bucketStartMs, endMs: picked.bucketEndMs }));
      selChips += '<button type="button" data-zu-chart-drill' + (drillablePick && options.rankDrillable !== false ? '' : ' disabled') + '>' + text(label("查看请求", "View requests")) + '</button>' +
        '<button type="button" data-zu-chart-unpick="all">' + text(label("清除选择", "Clear")) + '</button></div>';
    }
    /* v718：「图中其余分组已合并/显示前六组」说明行按用户指令退役；边界提示两条保留 */
    var limitNotice = '';
    if (grouped.bins.some(function (b) { return !zuChartBucketDrillable(b); })) limitNotice += '<div class="zu-chart-meta">' + text(label("部分时段受时间边界限制，无法查看请求", "Some time buckets cannot be filtered precisely")) + '</div>';
    if (options.rankDrillable === false) limitNotice += '<div class="zu-chart-meta">' + text(label("请求时间精度超出筛选范围，排行无法查看请求", "Request time precision prevents ranking filters")) + '</div>';
    var plot = '<canvas class="zu-chart-svg" width="400" height="236" role="img" aria-label="' + text(label("时间趋势", "Trend over time")) + '"></canvas>' + limitNotice;
    var rank = grouped.groups.map(function (g) {
      var name = keyName(g), share = g.share == null ? "" : ' · ' + Math.round(g.share * 100) + '%';
      var more = label("请求 ", "Requests ") + g.requests;
      if (g.cacheKnown && g.input > 0) more += ' · ' + label("缓存命中 ", "Cache hit ") + Math.round(g.cacheRead / g.input * 100) + '%';
      /* v719：t/s 数值改「均速」同款档位色（tpsBand 十档，形态对齐统计卡均速 KPI：
       * <b class="档位类">数值</b> <small>t/s</small>）。meta 行整体经 text() 转义，
       * 染色片段单独拼 HTML（数值先转义再入），tpsBand 缺席退纯文本。 */
      var tpsHtml = "";
      if (metric !== "speed" && g.ratedGenMs > 0) {
        var tpsVal = g.ratedOutput * 1000 / g.ratedGenMs, tpsTxt = value(tpsVal, "speed");
        tpsHtml = typeof tpsBand === "function" && tpsBand(tpsVal)
          ? '<b class="' + tpsBand(tpsVal).cls + '">' + text(tpsTxt) + '</b>' + text(' t/s')
          : text(tpsTxt + ' t/s');
      }
      if (costAvailable && metric !== "cost" && g.costKnown) more += ' · ' + (typeof format === "function" ? format(g.cost, "cost") : g.cost);
      var canFilter = options.rankDrillable !== false && g.noDrill !== true && zuChartPartsFilterable(g.parts);
      var primary = value(g.value) + (metric === "speed" && g.value != null ? " t/s" : "");
      var rankCls = zuChartUaColorCls(split, g) || ("zu-chart-color-" + color(g.colorKey));
      return '<button type="button" class="zu-chart-rank" data-zu-chart-pick="' + text(g.key) + '" title="' + text(name) + '"' + (canFilter ? '' : ' disabled') +
        (pickedGroup && pickedGroup.key === g.key ? ' aria-pressed="true"' : ' aria-pressed="false"') + '>' +
        '<span class="zu-chart-rank-head"><i class="zu-chart-swatch ' + rankCls + '"></i><b>' + text(name) + '</b><strong>' + text(primary) + '</strong></span>' +
        '<span class="zu-chart-track"><i class="' + rankCls + '" style="width:' + (g.bar == null ? 0 : Math.round(g.bar * 1000) / 10) + '%"></i></span>' +
        '<span class="zu-chart-meta">' + text(more) + (tpsHtml ? text(' · ') + tpsHtml : "") + text(share) + '</span></button>';
    }).join("");
    /* v717：气泡定位层与 Canvas 滚动层分离——plot 保留 overflow-x:auto（窄屏滚动），
     * tooltip 挂 .zu-chart-plot-wrap（position:relative）直下，不再被 plot 裁切、
     * 不参与布局尺寸计算；静态说明（meta 行）留在 plot 内随内容滚动。 */
    return '<div class="zu-chart-controls">' + buttons + '</div>' + selChips + '<div class="zu-chart-body"><div class="zu-chart-plot-wrap"><div class="zu-chart-plot">' + plot + '</div><div class="zu-chart-tooltip" aria-hidden="true" hidden></div></div><div class="zu-chart-ranks">' + rank + '</div></div>';
  }

  /* ----- v716 Skeleton 加载体验：统一加载/终态标记（statAnalysisShell、
   * statChartMount、statChartRender 三入口共用，禁止任何入口回退独立文本）。
   * 骨架结构复用成功态类名与盒模型（freshness/controls/body/plot/ranks 同款），
   * 占位块零文本零数据（无虚构时间戳/费用/统计值）；唯一读屏节点是 role=status
   * 的加载文案，全部占位容器 aria-hidden。宽度近似真实控件（含 16px 图标位），
   * 高度由 CSS 钉 236px 绘图区与成功态等高。 */
  function zuChartSklEsc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function zuChartLoadingMarkup(tr, rankCount) {
    function label(zh, en) { return typeof tr === "function" ? tr(zh, en) : zh; }
    function pill(w) { return '<i class="zu-chart-skl" style="width:' + w + 'px"></i>'; }
    function group(widths) { return '<span class="zu-chart-choices">' + widths.map(pill).join("") + '</span>'; }
    /* 有限适配：只接受 2/3（调用方钳制），缺省 3；不因模型多生成大量节点 */
    var n = rankCount === 2 ? 2 : 3;
    var grid = "", ranks = "", r = 0;
    for (var i = 0; i < 5; i++) grid += '<i class="zu-chart-skl-line"></i>';
    for (r = 0; r < n; r++) {
      ranks += '<span class="zu-chart-skl-rank">' +
        '<span class="zu-chart-rank-head">' + pill(8) + pill(r === 0 ? 84 : r === 1 ? 62 : 70) + pill(40) + '</span>' +
        '<span class="zu-chart-track"><i></i></span>' +
        '<span class="zu-chart-meta">' + pill(96) + '</span></span>';
    }
    var icons = typeof zuIcon === "function";
    return '<div class="zu-chart-loading">' +
      '<div class="zu-chart-freshness" aria-hidden="true">' +
        '<span class="zu-chart-fresh-info">' + pill(96) + pill(120) + '</span></div>' +
      '<div class="zu-chart-controls" aria-hidden="true">' +
        group([34, 28, 28, 28, 56, 28]) + group([28, 76, 42, 40, 56]) +
        '<span class="zu-chart-spring"></span>' + group([18, 18]) + '</div>' +
      '<div class="zu-chart-body" aria-hidden="true">' +
        '<div class="zu-chart-plot"><div class="zu-chart-skl-plot">' + grid +
          '<span class="zu-chart-skl-center">' + (icons ? zuIcon("chartBars", 18) : "") +
            '<span>' + zuChartSklEsc(label("正在准备图表", "Preparing chart")) + '</span></span>' +
          '<span class="zu-chart-skl-axis">' + pill(30) + pill(30) + pill(30) + '</span>' +
        '</div></div>' +
        '<div class="zu-chart-ranks">' + ranks + '</div></div>' +
      '<span class="zu-chart-live zu-chart-skl-status" role="status">' +
        (icons ? zuIcon("loaderCircle", 12) : "") +
        zuChartSklEsc(label("正在加载趋势数据", "Loading trend data")) + '</span>' +
      '</div>';
  }
  /* 终态（错误/空）：居中图标 + 主文案 + 副文案 + 可选重试。重试按钮沿用
   * data-zu-chart-refresh 委托与限频（statChartSchedule force），不新增重试通道。 */
  function zuChartErrorMarkup(tr, message, retry) {
    function label(zh, en) { return typeof tr === "function" ? tr(zh, en) : zh; }
    var icons = typeof zuIcon === "function";
    return '<div class="zu-chart-terminal" role="status">' +
      (icons ? zuIcon("warning", 20) : "") +
      '<b>' + zuChartSklEsc(message || label("图表暂不可用", "Chart unavailable")) + '</b>' +
      '<span>' + zuChartSklEsc(label("请重新加载趋势数据", "Reload the trend data to try again")) + '</span>' +
      (retry ? '<button type="button" class="zu-chart-refresh" data-zu-chart-refresh>' +
        (icons ? zuIcon("refresh", 12) : "") + zuChartSklEsc(label("重新加载", "Reload")) + '</button>' : "") +
      '</div>';
  }
  function zuChartEmptyMarkup(tr) {
    function label(zh, en) { return typeof tr === "function" ? tr(zh, en) : zh; }
    return '<div class="zu-chart-terminal" role="status">' +
      (typeof zuIcon === "function" ? zuIcon("chartBars", 20) : "") +
      '<b>' + zuChartSklEsc(label("当前范围暂无趋势数据", "No trend data in this range")) + '</b>' +
      '</div>';
  }

  /* 使用画布绘制时间序列，不在 HTML 模板中内联 SVG。 */
  /* v640 DPR 与宿主字体：backing store = CSS rect ×
   * devicePixelRatio（上限 2），ctx.setTransform 后全部绘制走 CSS 逻辑像素（命中测试
   * 同坐标系）；轴线/刻度字体取宿主计算样式（canvas 的 font-size 由 CSS 挂
   * calc(var(--ui-font-size,14px) - 3px)，字族继承宿主 --font-mono/UI 字体栈），
   * 不再固定 11px sans-serif。 */
  function zuChartSetupCanvas(canvas) {
    var rect = typeof canvas.getBoundingClientRect === "function" ? canvas.getBoundingClientRect() : null;
    /* CSS 尺寸取实测 rect；取不到（夹具/隐藏态桩）按现有 backing store 尺寸当作 CSS 尺寸（dpr=1 同语义） */
    var cssW = rect && rect.width > 40 ? Math.round(rect.width) : (canvas.width || 400);
    var cssH = rect && rect.height > 40 ? Math.round(rect.height) : (canvas.height || 236);
    var dpr = Math.min(2, Math.max(1, deviceRatioSafe()));
    var pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    return { w: cssW, h: cssH, dpr: dpr };
  }
  function deviceRatioSafe() {
    try { return typeof devicePixelRatio === "number" ? devicePixelRatio : 1; } catch (e) { return 1; }
  }
  function zuChartFont(style) {
    var px = 11, family = "sans-serif";
    try {
      if (style && typeof style.getPropertyValue === "function") {
        var fs = parseFloat(style.fontSize);
        if (isFinite(fs) && fs >= 9) px = Math.round(fs);
        var ff = style.fontFamily;
        if (ff) family = ff;
      }
    } catch (e) { }
    return px + "px " + family;
  }
  function zuChartPaint(canvas, items, options, groupedHint) {
    if (!canvas || typeof canvas.getContext !== "function") return false;
    /* v642.1（review F-R2-08）：调用方已有 grouped 缓存时复用，高亮/主题重绘不重算聚合 */
    var grouped = groupedHint || zuChartGroup(items, options.split || "model", options.metric || "tokens");
    var ctx = canvas.getContext("2d");
    if (!grouped || !ctx) return false;
    var setup = typeof zuChartSetupCanvas === "function" ? zuChartSetupCanvas(canvas) : { w: canvas.width, h: canvas.height, dpr: 1 };
    var w = setup.w, h = Math.max(1, setup.h - 22);
    if (typeof ctx.setTransform === "function") ctx.setTransform(setup.dpr, 0, 0, setup.dpr, 0, 0);
    var bins = grouped.bins, top = grouped.groups.slice(0, 6);
    var highlighted = grouped.groups.filter(function (g) { return g.key === options.highlight; })[0];
    if (highlighted && top.indexOf(highlighted) < 0) { top = top.slice(0, 5); top.push(highlighted); }
    var rest = grouped.groups.filter(function (g) { return top.indexOf(g) < 0; });
    var colors = [], style = typeof getComputedStyle === "function" ? getComputedStyle(canvas) : null;
    var tokenColors = typeof ZU_TOKENS !== "undefined" && ZU_TOKENS.color || {};
    for (var i = 1; i <= 6; i++) {
      var token = tokenColors["c-chart-" + i] || {};
      colors.push(style && token.host && style.getPropertyValue(token.host).trim() || token.fallback || "gray");
    }
    var textToken = tokenColors["c-tooltip-tag-text"] || {};
    var otherColor = style && textToken.host && style.getPropertyValue(textToken.host).trim() || textToken.fallback || "gray";
    /* 3.2（Issue #862）：代理归属拆分的画布系列色——主/子用归属专属色（归属不是
     * 模型身份，不得从模型色反推）；混合/未知用中性次级色。 */
    var uaSplit = options.split === "agentUa";
    var uaLight = false;
    try { uaLight = !!(canvas.closest && canvas.closest(".zu-light")); } catch (_) { }
    function uaSeriesColor(j) {
      if (!uaSplit || j >= top.length) return null;
      var k = top[j].parts && top[j].parts[0];
      var ag = typeof ZU_TOKENS !== "undefined" && ZU_TOKENS && ZU_TOKENS.agent || {};
      var pick = k === "sub" ? ag.child : k === "main" ? ag.main : null;
      if (!pick) return null;
      return (uaLight ? pick.light : pick.dark) || null;
    }
    /* v640.1（review F-R2-01）：此处残留的旧 `var w=canvas.width` 重复声明会以物理像素
     * 胜出（dpr>1 时布局双倍缩放、右半柱裁切、命中错位）——w/h 只用 setup 的 CSS 尺寸 */
    var data = bins.map(function (b) {
      var values = top.map(function (g) {
        if (!b.parts[g.key]) return grouped.additive ? 0 : null;
        return b.values[g.key] == null ? null : b.values[g.key];
      });
      if (rest.length && grouped.additive) {
        var v = 0, known = true;
        rest.forEach(function (g) { if (!b.parts[g.key]) return; if (b.values[g.key] == null) known = false; else v += b.values[g.key]; });
        if (known && options.metric === "cost") v = zuChartCostSum(b.parts, rest.map(function (g) { return g.key; }));
        values.push(known ? v : null);
      }
      if (grouped.additive && grouped.groups.some(function (g) { return b.parts[g.key] && b.values[g.key] == null; })) {
        return values.map(function () { return null; });
      }
      return values;
    });
    var peak = 0;
    data.forEach(function (values, ix) {
      if (grouped.additive && options.metric === "cost") {
        var costSum = zuChartCostSum(bins[ix].parts, Object.keys(bins[ix].parts));
        if (costSum !== null) peak = Math.max(peak, costSum);
      } else if (grouped.additive) peak = Math.max(peak, values.reduce(function (a, v) { return a + (v == null ? 0 : v); }, 0));
      else values.forEach(function (v) { if (v != null) peak = Math.max(peak, v); });
    });
    ctx.font = "11px sans-serif";
    ctx.font = zuChartFont(style);
    /* v715 Nice Scale：刻度/网格/柱/折共用同一 0..max 坐标（5 目标刻度 → 4–6 个），
     * 轴宽按实际刻度文本实测（zuChartGeometry 内 +6px 间距、最小 34px）。 */
    var scale = zuChartNiceScale(peak, options.metric, 5);
    var axisWidth = 0;
    for (var a = 0; a < scale.ticks.length; a++) {
      var axisText = typeof options.formatAxis === "function" ? options.formatAxis(scale.ticks[a], options.metric) : String(scale.ticks[a]);
      axisWidth = Math.max(axisWidth, typeof ctx.measureText === "function" ? ctx.measureText(String(axisText)).width : 0);
    }
    if (!bins.length) { ctx.clearRect(0, 0, w, setup.h); canvas.__zuChartGeometry = null; return true; }
    var layout = zuChartGeometry(bins, w, axisWidth), left = layout.left, right = layout.right;
    var xpos = layout.xpos, barWidth = layout.barWidth;
    canvas.__zuChartGeometry = layout;
    ctx.clearRect(0, 0, w, setup.h);
    if (typeof ctx.fillText === "function" && peak > 0) {
      ctx.font = zuChartFont(style);
      ctx.fillStyle = style && textToken.host && style.getPropertyValue(textToken.host).trim() || textToken.fallback || "gray";
      ctx.textAlign = "right";
      for (var tick = 0; tick < scale.ticks.length; tick++) {
        var tickValue = scale.ticks[tick], yy = h - tickValue / scale.max * h;
        var formatted = typeof options.formatAxis === "function" ? options.formatAxis(tickValue, options.metric) : String(tickValue);
        ctx.fillText(formatted, left - 5, Math.max(10, yy));
        if (typeof ctx.setLineDash === "function") {
          ctx.beginPath(); ctx.setLineDash([2, 4]); ctx.globalAlpha = .25;
          ctx.strokeStyle = ctx.fillStyle; ctx.moveTo(left, yy); ctx.lineTo(right, yy); ctx.stroke();
          ctx.globalAlpha = 1; ctx.setLineDash([]);
        }
      }
      var labels = bins.map(function (bin, ix) {
        var text = zuChartTimeLabel(bin.startMs, options.bucket);
        var width = typeof ctx.measureText === "function" ? ctx.measureText(text).width : text.length * 7;
        var center = Math.max(width / 2, Math.min(w - width / 2, xpos(ix)));
        return { text: text, center: center, width: width };
      });
      ctx.textAlign = "center";
      var previous = -Infinity, lastLabel = labels[labels.length - 1];
      labels.forEach(function (item, ix) {
        var start = item.center - item.width / 2, end = item.center + item.width / 2;
        var gap = 8;
        if (start < previous + gap) return;
        if (ix > 0 && ix < labels.length - 1 && end + gap > lastLabel.center - lastLabel.width / 2) return;
        ctx.fillText(item.text, item.center, setup.h - 2);
        previous = end;
      });
    }
    if (!peak) return true;
    if ((options.mode || "bars") === "bars") {
      data.forEach(function (values, ix) {
        var y = h;
        values.forEach(function (v, j) {
          if (v == null) return;
          var ht = Math.max(0, v / scale.max * h), x = grouped.additive ? xpos(ix) - barWidth / 2 : xpos(ix) - barWidth / 2 + barWidth * j / values.length;
          var width = grouped.additive ? barWidth : barWidth / values.length * .8;
          y = grouped.additive ? y - ht : h - ht;
          ctx.globalAlpha = options.highlight && (j >= top.length || top[j].key !== options.highlight) ? .2 : 1;
          ctx.fillStyle = j < top.length ? (uaSeriesColor(j) || colors[zuChartColor(options.split || "model", top[j].colorKey)]) : otherColor;
          ctx.fillRect(x, y, width, ht);
        });
      });
    } else {
      var series = top.length + (rest.length && grouped.additive ? 1 : 0);
      for (var j = 0; j < series; j++) {
        ctx.beginPath(); var drawing = false;
        data.forEach(function (values, ix) {
          var v = values[j]; if (v == null) { drawing = false; return; }
          var x = xpos(ix), y = h - v / scale.max * h;
          if (!drawing) { ctx.moveTo(x, y); drawing = true; } else ctx.lineTo(x, y);
        });
        ctx.globalAlpha = options.highlight && (j >= top.length || top[j].key !== options.highlight) ? .2 : 1;
        ctx.strokeStyle = j < top.length ? (uaSeriesColor(j) || colors[zuChartColor(options.split || "model", top[j].colorKey)]) : otherColor;
        ctx.stroke();
        if (typeof ctx.arc === "function" && typeof ctx.fill === "function") {
          ctx.fillStyle = ctx.strokeStyle;
          data.forEach(function (values, ix) {
            var v = values[j]; if (v == null) return;
            ctx.beginPath(); ctx.arc(xpos(ix), h - v / scale.max * h, 2.5, 0, Math.PI * 2); ctx.fill();
          });
        }
      }
    }
    ctx.globalAlpha = 1;
    return true;
  }
