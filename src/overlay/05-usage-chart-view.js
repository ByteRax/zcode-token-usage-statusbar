  function zuChartTimeLabel(ms, bucket, detailed) {
    var d = new Date(ms), date = (detailed ? d.getFullYear() + "/" : "") + (d.getMonth() + 1) + "/" + d.getDate();
    if (bucket !== "hour") return date;
    var label = date + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    if (detailed) {
      var offset = -d.getTimezoneOffset(), abs = Math.abs(offset);
      label += " UTC" + (offset >= 0 ? "+" : "-") + String(Math.floor(abs / 60)).padStart(2, "0") + ":" + String(abs % 60).padStart(2, "0");
    }
    return label;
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
    var buttons = choices("metric", [["tokens", "Token", "Tokens"], ["cost", "费用", "Cost", !costAvailable],
      ["calls", "请求", "Requests"], ["speed", "速度", "Speed"], ["ttft", "首字耗时", "TTFT"],
      ["traffic", "流量", "Traffic", !options.trafficAvailable]], metric) +
      choices("mode", [["bars", "柱状", "Bars"], ["line", "折线", "Line"]], mode) +
      '<span class="zu-chart-split"><span class="zu-chart-split-label">' + text(label("拆分维度", "Split by")) + '</span>' +
      choices("split", [["model", "模型", "Model"], ["modelAt", "模型·供应商", "Model · provider"],
        ["provider", "供应商", "Provider"], ["agent", "Agent", "Agent", !options.agentAvailable]], split) + '</span>';
    if (!grouped.groups.length) return '<div class="zu-chart-controls">' + buttons + '</div><div class="zu-chart-empty">' + text(label("暂无数据", "No data")) + '</div>';
    if (metric === "traffic") return '<div class="zu-chart-controls">' + buttons + '</div><div class="zu-chart-empty">' + text(label("流量数据不可用", "Traffic unavailable")) + '</div>';
    var validBins = grouped.bins.filter(function (b) { return typeof b.endMs === "number" && isFinite(b.endMs) && b.endMs > b.startMs; });
    var bucketControls = validBins.length ? '<div class="zu-chart-bucket"><label>' + text(label("时段", "Time bucket")) + ' <select data-zu-chart-bucket-select>' + validBins.map(function (b) {
      return '<option value="' + b.startMs + '">' + text(zuChartTimeLabel(b.startMs, options.bucket, true) +
        (b.clipped ? label("（起点受限）", " (limited start)") : "")) + '</option>';
    }).join("") + '</select></label><button type="button" data-zu-chart-bucket' + (zuChartBucketDrillable(validBins[0]) ? '' : ' disabled') + '>' + text(label("查看该时段请求", "View requests")) + '</button></div><div class="zu-chart-bucket-detail" role="status" hidden></div>' : '';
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
      return '<button type="button" class="zu-chart-rank" data-zu-chart-pick="' + text(g.key) + '" title="' + text(name) + '"' + (canFilter ? '' : ' disabled') + '>' +
        '<span class="zu-chart-rank-head"><i class="zu-chart-swatch zu-chart-color-' + color(g.colorKey) + '"></i><b>' + text(name) + '</b><strong>' + text(primary) + '</strong></span>' +
        '<span class="zu-chart-track"><i class="zu-chart-color-' + color(g.colorKey) + '" style="width:' + (g.bar == null ? 0 : Math.round(g.bar * 1000) / 10) + '%"></i></span>' +
        '<span class="zu-chart-meta">' + text(more + share) + '</span></button>';
    }).join("");
    return '<div class="zu-chart-controls">' + buttons + '</div><div class="zu-chart-body"><div class="zu-chart-plot">' + plot + '</div><div class="zu-chart-ranks">' + rank + '</div></div>';
  }

  /* 使用画布绘制时间序列，不在 HTML 模板中内联 SVG。 */
  function zuChartPaint(canvas, items, options) {
    if (!canvas || typeof canvas.getContext !== "function") return false;
    var grouped = zuChartGroup(items, options.split || "model", options.metric || "tokens");
    var ctx = canvas.getContext("2d");
    if (!grouped || !ctx) return false;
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
    var w = canvas.width, h = Math.max(1, canvas.height - 22);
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
    var axisWidth = 0;
    for (var a = 0; a <= 4 && peak > 0; a++) {
      var axisValue = peak * a / 4;
      var axisText = typeof options.formatAxis === "function" ? options.formatAxis(axisValue, options.metric) : String(Math.round(axisValue));
      axisWidth = Math.max(axisWidth, typeof ctx.measureText === "function" ? ctx.measureText(String(axisText)).width : 0);
    }
    if (!bins.length) { ctx.clearRect(0, 0, canvas.width, canvas.height); canvas.__zuChartGeometry = null; return true; }
    var layout = zuChartGeometry(bins, w, axisWidth), left = layout.left, right = layout.right;
    var xpos = layout.xpos, barWidth = layout.barWidth;
    canvas.__zuChartGeometry = layout;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (typeof ctx.fillText === "function" && peak > 0) {
      ctx.font = "11px sans-serif";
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
      var scale = canvas.getBoundingClientRect ? canvas.getBoundingClientRect().width / w : 1;
      if (!(scale > 0)) scale = 1;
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
        var gap = 8 / scale;
        if (start < previous + gap) return;
        if (ix > 0 && ix < labels.length - 1 && end + gap > lastLabel.center - lastLabel.width / 2) return;
        ctx.fillText(item.text, item.center, canvas.height - 2);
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
