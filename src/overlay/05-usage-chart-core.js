  /* 颜色只由拆分维度和身份决定，不随其它分组出现或消失而变化。 */
  function zuChartColor(split, key) {
    var text = split + ":" + key, hash = 2166136261;
    for (var i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return (hash >>> 0) % 6;
  }

  function zuChartPartsFilterable(parts) {
    return Array.isArray(parts) && parts.length > 0 && parts.every(function (part) {
      return typeof part === "string" && part.length > 0 && part.length <= 120 &&
        part === part.trim() && !/[\u0000-\u001f\u007f]/.test(part);
    });
  }

  /* 与查询库 _UD_MS_MAX 一致：超过 Windows 可处理的时间不能作为筛选边界。 */
  var ZU_CHART_MS_MAX = 32503680000000;
  function zuChartValidMs(value) { return Number.isSafeInteger(value) && value > 0 && value < ZU_CHART_MS_MAX; }

  function zuChartBucketDrillable(bin) {
    return !!bin && bin.drillable !== false && zuChartValidMs(bin.startMs) &&
      zuChartValidMs(bin.endMs) && bin.endMs > bin.startMs;
  }

  /* v715 Nice Scale 纵轴：步长取 1/2/2.5/5×10ⁿ，目标 4–6 个易读刻度（生产调用恒
   * targetTicks=5；n 允许 2..8 供未来调用方伸缩，此时刻度数可越出 4–6），坐标恒从 0 起
   * （柱/折/刻度/网格共用同一 {min,max}，见 zuChartPaint）。metric 现无用（六指标均为
   * 可加量纲），保留在签名里供未来比率类轴单独取整。刻度清洗走相对精度（toPrecision(12)，
   * 2.5 步长浮点尾差与极小峰值都干净）；紧凑刻度文本只用于轴，不进排行/Tooltip/详情
   * （那些走各自的 format 函数）。 */
  function zuChartNiceScale(peak, metric, targetTicks) {
    peak = typeof peak === "number" && isFinite(peak) && peak > 0 ? peak : 0;
    var n = typeof targetTicks === "number" && isFinite(targetTicks) ?
      Math.max(2, Math.min(8, Math.round(targetTicks))) : 5;
    if (!(peak > 0)) return { min: 0, max: 0, step: 1, ticks: [0] };
    var raw = peak / n;
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var norm = raw / mag, step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
    step *= mag;
    var max = Math.ceil(peak / step - 1e-9) * step;
    if (!isFinite(max)) { max = peak; step = peak / n; }   /* R-M2：近 MAX_VALUE 时 ceil*step 溢出，退回峰值本身 */
    /* 容差界取半步（浮点累加可能落在 max 下方一点点）；界本身溢出就钳回 max；
     * 32 长度帽兜底任何病态吸收（R-M2 复核：MAX*(1+1e-9)=Infinity 曾让守卫恒真）。 */
    var bound = max + step / 2;
    if (!isFinite(bound)) bound = max;
    var ticks = [];
    for (var v = 0; v <= bound && ticks.length < 32; v += step) ticks.push(+(v.toPrecision(12)));
    return { min: 0, max: max, step: step, ticks: ticks };
  }

  /* 费用使用后端核验的十进制整数单位；字符串避免 JSON 安全整数上限。 */
  function zuChartCostValue(units) {
    if (typeof units !== "bigint") return null;
    var amount = Number(units.toString() + "e-8");
    return isFinite(amount) ? amount : null;
  }

  function zuChartCostUnits(row) {
    if (typeof BigInt !== "function" || !row || typeof row.costUnits !== "string" ||
        !/^(?:0|[1-9]\d{0,316})$/.test(row.costUnits) ||
        typeof row.costEstUsd !== "number" || !isFinite(row.costEstUsd) || row.costEstUsd < 0) return null;
    var units = BigInt(row.costUnits);
    return zuChartCostValue(units) === row.costEstUsd ? units : null;
  }

  function zuChartCostsUsable(items) {
    if (typeof BigInt !== "function" || !Array.isArray(items)) return false;
    var sum = BigInt("0");
    for (var i = 0; i < items.length; i++) {
      var units = zuChartCostUnits(items[i]);
      if (units === null) return false;
      sum += units;
    }
    return zuChartCostValue(sum) !== null;
  }

  function zuChartCostSum(parts, keys) {
    if (typeof BigInt !== "function") return null;
    var sum = BigInt("0");
    for (var i = 0; i < keys.length; i++) {
      var part = parts[keys[i]];
      if (!part) continue;
      if (!part.costKnown || typeof part.costUnits !== "bigint") return null;
      sum += part.costUnits;
    }
    return zuChartCostValue(sum);
  }

  /* 统计图纯计算：按身份重组同一批时间桶，保留速度和延迟的分子分母。 */
  function zuChartGroup(items, split, metric) {
    /* v642 曾加 source 拆分与 7 个扩展指标；v715 紧凑化收掉「更多指标」入口后
     * 图表只保留 6 个快捷指标，旧偏好里的扩展指标名过不了白名单=安全回退。
     * 3.2（Issue #862）：agentUa=代理归属拆分（统一范围请求 meta.ua=true 才可选），
     * 分组键 row.ua：0=主会话行、1=子会话行、2=混合；无 ua 字段的行归 unknown
     * （诚实未知，不冒充主）。归属不是请求筛选键，该拆分不下钻（noDrill）。 */
    if (!Array.isArray(items) || ["model", "modelAt", "provider", "agent", "source", "agentUa"].indexOf(split) < 0 ||
        ["tokens", "cost", "calls", "speed", "ttft", "traffic"].indexOf(metric) < 0) return null;
    var groups = Object.create(null), bins = Object.create(null), all = [];
    function number(v) { return typeof v === "number" && isFinite(v) ? v : 0; }
    /* input/cacheRead 仍被排行辅助行的缓存命中率消费；v715 起 known 标志只留
     * tokensKnown/cacheKnown/costKnown（扩展指标的独立标志随指标一起退役）。 */
    function accum(a, row, costUnits) {
      a.total += number(row.total); a.requests += number(row.requests);
      a.input += number(row.input); a.cacheRead += number(row.cacheRead);
      if (row.tokensKnown === false) a.tokensKnown = false;
      if (row.cacheKnown === false) a.cacheKnown = false;
      a.ratedOutput += number(row.ratedOutput); a.ratedGenMs += number(row.ratedGenMs);
      a.ttftSumMs += number(row.ttftSumMs); a.ttftSamples += number(row.ttftSamples);
      if (costUnits === null) a.costKnown = false;
      else a.costUnits = a.costUnits === null ? costUnits : a.costUnits + costUnits;
    }
    function blank() { return { total: 0, requests: 0, input: 0, cacheRead: 0,
      ratedOutput: 0, ratedGenMs: 0, ttftSumMs: 0, ttftSamples: 0, cost: 0, costUnits: null,
      costKnown: true, tokensKnown: true, cacheKnown: true }; }
    function val(a) {
      if (metric === "tokens") return a.tokensKnown ? a.total : null;
      if (metric === "calls") return a.requests;
      if (metric === "cost") return a.costKnown ? zuChartCostValue(a.costUnits) : null;
      if (metric === "speed") return a.ratedGenMs > 0 ? a.ratedOutput * 1000 / a.ratedGenMs : null;
      if (metric === "ttft") return a.ttftSamples > 0 ? a.ttftSumMs / a.ttftSamples : null;
      return null;
    }
    items.forEach(function (row) {
      if (!row || typeof row.bucketStartMs !== "number" || !isFinite(row.bucketStartMs)) return;
      var model = typeof row.modelId === "string" ? row.modelId : "";
      var modelKey = typeof row.modelKey === "string" ? row.modelKey : model;
      var provider = typeof row.providerId === "string" ? row.providerId : "";
      var agent = typeof row.agent === "string" ? row.agent : "";
      var sourceKey = typeof row.sourceKey === "string" && row.sourceKey ? row.sourceKey : "unknown";
      var uaKey = row.ua === 1 ? "sub" : row.ua === 2 ? "mixed" : row.ua === 0 ? "main" : "unknown";
      var parts = split === "modelAt" ? [model, provider] :
        split === "source" ? [sourceKey] :
        split === "agentUa" ? [uaKey] :
        [split === "model" ? model : split === "provider" ? provider : agent];
      var colorParts = split === "modelAt" ? [modelKey, provider] : split === "model" ? [modelKey] : parts;
      var key = JSON.stringify(parts), start = row.bucketStartMs, bkey = String(start);
      if (!groups[key]) { groups[key] = blank(); groups[key].key = key; groups[key].parts = parts;
        groups[key].colorKey = JSON.stringify(colorParts);
        if (split === "agentUa") groups[key].noDrill = true;
        all.push(groups[key]); }
      if (!bins[bkey]) bins[bkey] = { startMs: start, endMs: row.bucketEndMs,
        clipped: row.bucketClipped === true, drillable: row.bucketDrillable !== false, values: Object.create(null) };
      else {
        if (bins[bkey].endMs !== row.bucketEndMs) bins[bkey].endMs = null;
        if (row.bucketClipped === true) bins[bkey].clipped = true;
        if (row.bucketDrillable === false) bins[bkey].drillable = false;
      }
      if (!bins[bkey].values[key]) bins[bkey].values[key] = blank();
      var costUnits = zuChartCostUnits(row);
      accum(groups[key], row, costUnits); accum(bins[bkey].values[key], row, costUnits);
    });
    all.forEach(function (a) {
      var amount = a.costKnown ? zuChartCostValue(a.costUnits) : null;
      if (amount === null) a.costKnown = false; else a.cost = amount;
      a.value = val(a);
    });
    all.sort(function (a, b) {
      if (a.value == null) return b.value == null ? a.key.localeCompare(b.key) : 1;
      if (b.value == null) return -1;
      if (metric === "cost") return a.costUnits > b.costUnits ? -1 : a.costUnits < b.costUnits ? 1 : a.key.localeCompare(b.key);
      return b.value - a.value || a.key.localeCompare(b.key);
    });
    var additive = metric === "tokens" || metric === "calls" || metric === "cost";
    var sum = null;
    if (additive && all.every(function (a) { return a.value != null; })) {
      if (metric === "cost" && typeof BigInt === "function") {
        sum = zuChartCostValue(all.reduce(function (n, a) { return n + a.costUnits; }, BigInt("0")));
      } else if (metric !== "cost") sum = all.reduce(function (n, a) { return n + a.value; }, 0);
    }
    var leader = all.length && all[0].value > 0 ? all[0].value : 0;
    all.forEach(function (a) {
      a.share = sum > 0 && a.value != null ? a.value / sum : null;
      a.bar = leader > 0 && a.value != null ? a.value / leader : null;
    });
    var axis = Object.keys(bins).map(function (k) { return bins[k]; }).sort(function (a, b) { return a.startMs - b.startMs; });
    axis.forEach(function (b) {
      b.parts = b.values;
      b.values = Object.create(null);
      Object.keys(b.parts).forEach(function (k) { b.values[k] = val(b.parts[k]); });
    });
    return { groups: all, bins: axis, additive: additive, total: sum };
  }

  /* v716 Skeleton 加载体验：六态视觉状态推导（loading/refreshing/ready/empty/
   * error/refresh-error），只读 record 既有字段（data/error/requestId/waiting/dirty），
   * 不引入第二套状态系统。dirty=指纹变化/手动重试后的限频等待（schedule 置位、
   * start 清零），属在途意图——等待重查期间显示骨架而非伪装空态（规格 §12.1）。
   * empty 是防御态——正常流里无数据时总有在途/等待/错误三者之一；「查询成功但
   * groups 为空」由 zuChartMarkup 的「暂无数据」分支承载。 */
  function zuChartVisualState(record) {
    record = record || {};
    var inFlight = !!record.requestId || !!record.waiting || !!record.dirty;
    if (record.error) return record.data ? "refresh-error" : "error";
    if (record.data) return inFlight ? "refreshing" : "ready";
    return inFlight ? "loading" : "empty";
  }
