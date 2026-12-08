  function zuChartTimeLabel(ms, bucket, detailed) {
    var d = new Date(ms), date = (detailed ? d.getFullYear() + "/" : "") + (d.getMonth() + 1) + "/" + d.getDate();
    if (bucket !== "hour") return date;
    /* v664：时区后缀（UTC+08:00 等）默认去除（用户 12-07）——取数时间/图表范围/悬停标题
     * 只显本地日期时间。唯一例外见 zuChartBucketOptions：夏令时回拨的下拉重复串才追回偏移消歧。 */
    return date + (bucket === "hour" ? " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") : "");
  }

  function zuChartTzSuffix(ms) {
    var d = new Date(ms), offset = -d.getTimezoneOffset(), abs = Math.abs(offset);
    return " UTC" + (offset >= 0 ? "+" : "-") + String(Math.floor(abs / 60)).padStart(2, "0") + ":" + String(abs % 60).padStart(2, "0");
  }
  /* v664：时段下拉选项——本地串重复（夏令时回拨同一小时出现两次）才给重复项追回偏移消歧，
   * 其余时刻一律干净无 UTC。 */
  function zuChartBucketOptions(validBins, options) {
    var labeled = validBins.map(function (b) { return zuChartTimeLabel(b.startMs, options.bucket, true); });
    var seen = {}, dup = {};
    labeled.forEach(function (l) { if (seen[l]) dup[l] = true; seen[l] = true; });
    return validBins.map(function (b, i) {
      return { ms: b.startMs, text: labeled[i] + (dup[labeled[i]] ? zuChartTzSuffix(b.startMs) : "") + (b.clipped ? "（起点受限）" : "") };
    });
  }
  function zuChartGeometry(bins, width, axisWidth) {
    var left = Math.min(width - 70, Math.max(60, (axisWidth || 0) + 10));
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
    var html = '<b>' + text(zuChartTimeLabel(bin.startMs, options.bucket, true)) + '</b>';
    if (bin.clipped) html += '<div class="zu-chart-meta">' + text(label("时段起点受时间范围限制", "Bucket start is limited by the time range")) + '</div>';
    top.forEach(function (g) {
      if (!bin.parts[g.key]) return;
      var name = g.parts.map(function (p) { return p || label("未知", "Unknown"); }).join(" · ");
      html += line(name, bin.values[g.key], "zu-chart-color-" + zuChartColor(split, g.colorKey));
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
      html += '<div class="zu-chart-tooltip-row"><span>' + text(label("合计", "Total")) + '</span><b>' + text(value(totalKnown ? total : null)) + '</b></div>';
    }
    return html;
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
    function keyName(g) { return g.parts.map(function (p) { return p || label("未知", "Unknown"); }).join(" · "); }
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
    /* v642：快捷 5 指标按钮 + 「更多指标」下拉（用量/比率分组，费用指标仍走按钮门控） */
    var EXT_METRICS = [
      ["input", "输入", "Input", "usage"], ["output", "输出", "Output", "usage"],
      ["cache_read", "缓存读取", "Cache read", "usage"], ["cache_write", "缓存写入", "Cache write", "usage"],
      ["reasoning", "已上报思考", "Reported reasoning", "usage"], ["bare_input", "未缓存输入", "Bare input", "usage"],
      ["cache_hit", "缓存命中率", "Cache hit", "ratio"]
    ];
    var extOpts = '<option value="">' + text(label("更多指标", "More metrics")) + '</option>' +
      EXT_METRICS.map(function (m2) {
        return '<option value="' + m2[0] + '"' + (metric === m2[0] ? ' selected' : '') + '>' + text(label(m2[1], m2[2])) + '</option>';
      }).join("");
    var buttons = choices("metric", [["tokens", "Token", "Tokens"], ["cost", "费用", "Cost", !costAvailable],
      ["calls", "请求", "Requests"], ["speed", "速度", "Speed"], ["ttft", "首字耗时", "TTFT"],
      ["traffic", "流量", "Traffic", !options.trafficAvailable]], metric) +
      '<select class="zu-chart-metric-ext" data-zu-chart-metric-select aria-label="' + text(label("更多指标", "More metrics")) + '">' + extOpts + '</select>' +
      choices("mode", [["bars", "柱状", "Bars"], ["line", "折线", "Line"]], mode) +
      '<span class="zu-chart-split"><span class="zu-chart-split-label">' + text(label("拆分维度", "Split by")) + '</span>' +
      choices("split", [["model", "模型", "Model"], ["modelAt", "模型·供应商", "Model · provider"],
        ["provider", "供应商", "Provider"], ["agent", "Agent", "Agent", !options.agentAvailable],
        ["source", "请求来源", "Source", !options.sourceAvailable]], split) + '</span>';
    if (!grouped.groups.length) return '<div class="zu-chart-controls">' + buttons + '</div><div class="zu-chart-empty">' + text(label("暂无数据", "No data")) + '</div>';
    if (metric === "traffic") return '<div class="zu-chart-controls">' + buttons + '</div><div class="zu-chart-empty">' + text(label("流量数据不可用", "Traffic unavailable")) + '</div>';
    var validBins = grouped.bins.filter(function (b) { return typeof b.endMs === "number" && isFinite(b.endMs) && b.endMs > b.startMs; });
    var bucketOpts = validBins.length ? zuChartBucketOptions(validBins, options) : [];
    var bucketControls = validBins.length ? '<div class="zu-chart-bucket"><label>' + text(label("时段", "Time bucket")) + ' <select data-zu-chart-bucket-select>' + bucketOpts.map(function (o) {
      return '<option value="' + o.ms + '">' + text(o.text) + '</option>';
    }).join("") + '</select></label><button type="button" data-zu-chart-bucket' + (zuChartBucketDrillable(validBins[0]) ? '' : ' disabled') + '>' + text(label("查看该时段请求", "View requests")) + '</button></div><div class="zu-chart-bucket-detail" role="status" hidden></div>' : '';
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
      var drillablePick = (!pickedGroup || zuChartPartsFilterable(pickedGroup.parts)) &&
        (picked.bucketStartMs == null || zuChartBucketDrillable({ startMs: picked.bucketStartMs, endMs: picked.bucketEndMs }));
      selChips += '<button type="button" data-zu-chart-drill' + (drillablePick && options.rankDrillable !== false ? '' : ' disabled') + '>' + text(label("查看请求", "View requests")) + '</button>' +
        '<button type="button" data-zu-chart-unpick="all">' + text(label("清除选择", "Clear")) + '</button></div>';
    }
    var limitNotice = grouped.groups.length > 6 ? '<div class="zu-chart-meta">' + text(grouped.additive ? label("图中其余分组已合并", "Remaining groups are combined in the chart") : label("图中显示前六组", "Chart shows the first six groups")) + '</div>' : '';
    if (grouped.bins.some(function (b) { return !zuChartBucketDrillable(b); })) limitNotice += '<div class="zu-chart-meta">' + text(label("部分时段受时间边界限制，无法查看请求", "Some time buckets cannot be filtered precisely")) + '</div>';
    if (options.rankDrillable === false) limitNotice += '<div class="zu-chart-meta">' + text(label("请求时间精度超出筛选范围，排行无法查看请求", "Request time precision prevents ranking filters")) + '</div>';
    var plot = '<canvas class="zu-chart-svg" width="400" height="236" role="img" aria-label="' + text(label("时间趋势", "Trend over time")) + '"></canvas><div class="zu-chart-tooltip" aria-hidden="true" hidden></div>' + limitNotice + bucketControls;
    var rank = grouped.groups.map(function (g) {
      var name = keyName(g), share = g.share == null ? "" : ' · ' + Math.round(g.share * 100) + '%';
      var more = label("请求 ", "Requests ") + g.requests;
      if (g.cacheKnown && g.input > 0) more += ' · ' + label("缓存命中 ", "Cache hit ") + Math.round(g.cacheRead / g.input * 100) + '%';
      if (metric !== "speed" && g.ratedGenMs > 0) more += ' · ' + value(g.ratedOutput * 1000 / g.ratedGenMs, "speed") + ' t/s';
      if (costAvailable && metric !== "cost" && g.costKnown) more += ' · ' + (typeof format === "function" ? format(g.cost, "cost") : g.cost);
      var canFilter = options.rankDrillable !== false && zuChartPartsFilterable(g.parts);
      var primary = value(g.value) + (metric === "speed" && g.value != null ? " t/s" : "");
      return '<button type="button" class="zu-chart-rank" data-zu-chart-pick="' + text(g.key) + '" title="' + text(name) + '"' + (canFilter ? '' : ' disabled') +
        (pickedGroup && pickedGroup.key === g.key ? ' aria-pressed="true"' : ' aria-pressed="false"') + '>' +
        '<span class="zu-chart-rank-head"><i class="zu-chart-swatch zu-chart-color-' + color(g.colorKey) + '"></i><b>' + text(name) + '</b><strong>' + text(primary) + '</strong></span>' +
        '<span class="zu-chart-track"><i class="zu-chart-color-' + color(g.colorKey) + '" style="width:' + (g.bar == null ? 0 : Math.round(g.bar * 1000) / 10) + '%"></i></span>' +
        '<span class="zu-chart-meta">' + text(more + share) + '</span></button>';
    }).join("");
    return '<div class="zu-chart-controls">' + buttons + '</div>' + selChips + '<div class="zu-chart-body"><div class="zu-chart-plot">' + plot + '</div><div class="zu-chart-ranks">' + rank + '</div></div>';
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
    var axisWidth = 0;
    for (var a = 0; a <= 4 && peak > 0; a++) {
      var axisValue = peak * a / 4;
      var axisText = typeof options.formatAxis === "function" ? options.formatAxis(axisValue, options.metric) : String(Math.round(axisValue));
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
      for (var tick = 0; tick <= 4; tick++) {
        var yy = h - tick * h / 4, tickValue = peak * tick / 4;
        var formatted = typeof options.formatAxis === "function" ? options.formatAxis(tickValue, options.metric) : String(Math.round(tickValue));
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
          var ht = Math.max(0, v / peak * h), x = grouped.additive ? xpos(ix) - barWidth / 2 : xpos(ix) - barWidth / 2 + barWidth * j / values.length;
          var width = grouped.additive ? barWidth : barWidth / values.length * .8;
          y = grouped.additive ? y - ht : h - ht;
          ctx.globalAlpha = options.highlight && (j >= top.length || top[j].key !== options.highlight) ? .2 : 1;
          ctx.fillStyle = j < top.length ? colors[zuChartColor(options.split || "model", top[j].colorKey)] : otherColor;
          ctx.fillRect(x, y, width, ht);
        });
      });
    } else {
      var series = top.length + (rest.length && grouped.additive ? 1 : 0);
      for (var j = 0; j < series; j++) {
        ctx.beginPath(); var drawing = false;
        data.forEach(function (values, ix) {
          var v = values[j]; if (v == null) { drawing = false; return; }
          var x = xpos(ix), y = h - v / peak * h;
          if (!drawing) { ctx.moveTo(x, y); drawing = true; } else ctx.lineTo(x, y);
        });
        ctx.globalAlpha = options.highlight && (j >= top.length || top[j].key !== options.highlight) ? .2 : 1;
        ctx.strokeStyle = j < top.length ? colors[zuChartColor(options.split || "model", top[j].colorKey)] : otherColor;
        ctx.stroke();
        if (typeof ctx.arc === "function" && typeof ctx.fill === "function") {
          ctx.fillStyle = ctx.strokeStyle;
          data.forEach(function (values, ix) {
            var v = values[j]; if (v == null) return;
            ctx.beginPath(); ctx.arc(xpos(ix), h - v / peak * h, 2.5, 0, Math.PI * 2); ctx.fill();
          });
        }
      }
    }
    ctx.globalAlpha = 1;
    return true;
  }
