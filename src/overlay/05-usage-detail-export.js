  /* ---------- 统计详情中心 · 导出纯逻辑分片（specs/usage-detail-export-density.md §1–§2 + DEC-13） ----------
   * 顶层零副作用：只定义常量与纯函数（资源中心接口规格 §B.1 同款纪律）；入口按钮与页脚在弹框分片（UI 路），
   * 本分片只提供被它调用的列定义 / CSV·JSON 序列化 / 文件名 / 触发下载。
   * 不变量（DEC-13 / 规格 §0）：用户显式触发、纯本地（Blob + <a download>，零新 IPC、零主进程写盘）；
   * 只导统计元数据（列定义只有信封 items 的统计字段，含 session_id / turn_id；rows 里列外字段一律丢弃）；
   * 超 ZU_UD_EXPORT_MAX_ROWS=5000 行只导前 5000 行并标 truncated（注记文案由调用方给，本分片不拼句子）；
   * CSV：UTF-8 BOM + CRLF + RFC 4180 引号转义 + 仅文本列的公式前缀防御（数值列负数原样）；WorkBuddy 不加载桌面 overlay，天然不覆盖。 */
  var ZU_UD_EXPORT_MAX_ROWS = 5000;
  var ZU_UD_EXPORT_MIME_CSV = "text/csv;charset=utf-8";
  var ZU_UD_EXPORT_MIME_JSON = "application/json;charset=utf-8";
  var ZU_UD_EXPORT_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;   // 去 C0/DEL，保留 \t \n \r（\t、\r 开头触发公式防御，\n\r 交给引号包裹）
  function zuUdExportPad2(n) { return (n < 10 ? "0" : "") + n; }
  function zuUdExportPad3(n) { return (n < 100 ? "0" : "") + (n < 10 ? "0" : "") + n; }
  function zuUdExportOffsetStr(d) {   // 本地 UTC 偏移（ getTimezoneOffset 的反号），如 +08:00 / -05:00
    var mins = -d.getTimezoneOffset();
    var abs = mins < 0 ? -mins : mins;
    return (mins < 0 ? "-" : "+") + zuUdExportPad2(Math.floor(abs / 60)) + ":" + zuUdExportPad2(abs % 60);
  }
  function zuUdExportTime(ms) {   // ISO 8601 本地时间含 UTC 偏移（DST/跨午夜可复核）；非有限数值 → ""
    if (typeof ms !== "number" || !isFinite(ms)) return "";
    var d = new Date(ms);
    return d.getFullYear() + "-" + zuUdExportPad2(d.getMonth() + 1) + "-" + zuUdExportPad2(d.getDate()) +
      "T" + zuUdExportPad2(d.getHours()) + ":" + zuUdExportPad2(d.getMinutes()) + ":" + zuUdExportPad2(d.getSeconds()) + "." + zuUdExportPad3(d.getMilliseconds()) +
      zuUdExportOffsetStr(d);
  }
  function zuUdExportTimezone(atMs) {   // 本地时区名 + 偏移（meta.timezone；名取不到时只给偏移）
    var name = "";
    try { name = (typeof Intl !== "undefined" && Intl.DateTimeFormat && typeof Intl.DateTimeFormat().resolvedOptions === "function") ? String(new Intl.DateTimeFormat().resolvedOptions().timeZone || "") : ""; } catch (eTz) { name = ""; }
    var off = zuUdExportOffsetStr(new Date(typeof atMs === "number" && isFinite(atMs) ? atMs : Date.now()));
    return (name ? name + " " : "") + off;
  }
  /* 列定义表（usage-detail-export-density.md §2.2：CSV 表头恒英文 snake_case、稳定列序）。
   * k = 信封 items 的字段名（缺失 → 空串/省略），h = 表头，t = number|text|time|cost；
   * opts.cost===false 时剥掉所有 t==="cost" 列（§2.4：cost_tier 随费用开关一并剥）。
   * overview / turns 不在规格 §1 导出 action 白名单里（percentiles/overview 无文件导出），列集为保守通用形状；
   * trend 列集照 §2.2 表。未列出的视图返回 []（fail-closed，不猜列）。 */
  function zuUdExportC(k, h, t) { return { k: k, h: h, t: t }; }
  var ZU_UD_EXPORT_COLS = {
    requests: [
      zuUdExportC("completedAt", "completed_at_local", "time"), zuUdExportC("completedAt", "completed_at_ms", "number"),
      zuUdExportC("modelId", "model_id", "text"), zuUdExportC("providerId", "provider_id", "text"), zuUdExportC("querySource", "query_source", "text"),
      zuUdExportC("sessionId", "session_id", "text"), zuUdExportC("turnId", "turn_id", "text"),
      zuUdExportC("input", "input_tokens", "number"), zuUdExportC("cacheRead", "cache_read_tokens", "number"), zuUdExportC("cacheWrite", "cache_write_tokens", "number"),
      zuUdExportC("output", "output_tokens", "number"), zuUdExportC("reasoning", "reasoning_tokens", "number"), zuUdExportC("total", "total_tokens", "number"),
      zuUdExportC("durationMs", "duration_ms", "number"), zuUdExportC("ttftMs", "ttft_ms", "number"), zuUdExportC("genMs", "gen_ms", "number"),
      zuUdExportC("rateTps", "rate_tps", "number"), zuUdExportC("rateUnavailableReason", "rate_unavailable_reason", "text"),
      zuUdExportC("costEstUsd", "cost_est_usd", "cost"), zuUdExportC("tier", "cost_tier", "cost")
    ],
    models: [
      zuUdExportC("name", "name", "text"), zuUdExportC("total", "total_tokens", "number"), zuUdExportC("requests", "requests", "number"),
      zuUdExportC("lastAt", "last_at_local", "time"), zuUdExportC("lastAt", "last_at_ms", "number"),
      zuUdExportC("costEstUsd", "cost_est_usd", "cost"), zuUdExportC("tier", "cost_tier", "cost")
    ],
    sessions: [
      zuUdExportC("name", "name", "text"), zuUdExportC("total", "total_tokens", "number"), zuUdExportC("requests", "requests", "number"), zuUdExportC("turns", "turns", "number"),
      zuUdExportC("lastAt", "last_at_local", "time"), zuUdExportC("lastAt", "last_at_ms", "number"),
      zuUdExportC("costEstUsd", "cost_est_usd", "cost"), zuUdExportC("tier", "cost_tier", "cost")
    ],
    projects: [
      zuUdExportC("name", "name", "text"), zuUdExportC("directory", "directory", "text"), zuUdExportC("unattributed", "unattributed", "text"),
      zuUdExportC("total", "total_tokens", "number"), zuUdExportC("requests", "requests", "number"), zuUdExportC("turns", "turns", "number"), zuUdExportC("sessions", "sessions", "number"),
      zuUdExportC("lastAt", "last_at_local", "time"), zuUdExportC("lastAt", "last_at_ms", "number"),
      zuUdExportC("costEstUsd", "cost_est_usd", "cost"), zuUdExportC("tier", "cost_tier", "cost")
    ],
    cost: [
      zuUdExportC("modelId", "model_id", "text"), zuUdExportC("providerId", "provider_id", "text"), zuUdExportC("requests", "requests", "number"),
      zuUdExportC("input", "input_tokens", "number"), zuUdExportC("cacheRead", "cache_read_tokens", "number"), zuUdExportC("cacheWrite", "cache_write_tokens", "number"),
      zuUdExportC("output", "output_tokens", "number"), zuUdExportC("reasoning", "reasoning_tokens", "number"), zuUdExportC("total", "total_tokens", "number"),
      zuUdExportC("costBareUsd", "cost_bare_usd", "cost"), zuUdExportC("costCacheReadUsd", "cost_cache_read_usd", "cost"), zuUdExportC("costCacheWriteUsd", "cost_cache_write_usd", "cost"),
      zuUdExportC("costOutputUsd", "cost_output_usd", "cost"), zuUdExportC("costTotalUsd", "cost_total_usd", "cost"),
      zuUdExportC("priceTier", "price_tier", "text"), zuUdExportC("priceVersion", "price_version", "text")
    ],
    trend: [
      zuUdExportC("bucketStartMs", "bucket_start_ms", "number"), zuUdExportC("bucketEndMs", "bucket_end_ms", "number"),
      zuUdExportC("bucketLabel", "bucket_label", "text"), zuUdExportC("bucketState", "bucket_state", "text"),
      zuUdExportC("requests", "requests", "number"), zuUdExportC("input", "input_tokens", "number"), zuUdExportC("output", "output_tokens", "number"), zuUdExportC("total", "total_tokens", "number")
    ],
    overview: [
      zuUdExportC("key", "metric_key", "text"), zuUdExportC("value", "value", "number"), zuUdExportC("unit", "unit", "text")
    ],
    turns: [
      zuUdExportC("sessionId", "session_id", "text"), zuUdExportC("turnId", "turn_id", "text"), zuUdExportC("userMessageId", "user_message_id", "text"),
      zuUdExportC("completedAt", "completed_at_local", "time"), zuUdExportC("completedAt", "completed_at_ms", "number"),
      zuUdExportC("input", "input_tokens", "number"), zuUdExportC("output", "output_tokens", "number"), zuUdExportC("reasoning", "reasoning_tokens", "number"), zuUdExportC("total", "total_tokens", "number"),
      zuUdExportC("costEstUsd", "cost_est_usd", "cost"), zuUdExportC("tier", "cost_tier", "cost")
    ]
  };
  function zuUdExportColumns(view, opts) {   // → [{key, header, type}]；opts.cost===false 剥 cost 列（列集收窄，不占空列）
    var defs = ZU_UD_EXPORT_COLS[view];
    if (!defs) return [];
    var cols = [];
    for (var i = 0; i < defs.length; i++) {
      if (opts && opts.cost === false && defs[i].t === "cost") continue;
      cols.push({ key: defs[i].k, header: defs[i].h, type: defs[i].t });
    }
    return cols;
  }
  function zuUdExportCleanText(v) {   // 文本列清洗：去 C0/DEL（保留 \t \n \r）；非字符串 null/undefined → ""
    if (v == null) return "";
    return String(v).replace(ZU_UD_EXPORT_CTRL_RE, "");
  }
  function zuUdExportCell(v, type) {   // 按列类型出原始单元格文本（未转义、未加公式防御前缀）
    if (type === "time") return zuUdExportTime(v);
    if (type === "number" || type === "cost") return typeof v === "number" && isFinite(v) ? String(v) : "";   // 原始精度，无千分位/本地化小数点
    return zuUdExportCleanText(v);
  }
  /* CSV 单元格终形（§2.3）：公式前缀防御只施加文本列（首字符 ∈ {=,+,–,@,TAB,CR} → 前置 '；数值列 -123 保持数字）；
   * 含 , " CR LF 的字段双引号包裹 + 内部 " 翻倍（RFC 4180）。 */
  function zuUdExportCsvCell(v, type) {
    var s = zuUdExportCell(v, type);
    if (type === "text" && s && /^[=+@\t\r-]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = "\"" + s.replace(/"/g, "\"\"") + "\"";
    return s;
  }
  function zuUdExportMeta(meta, view) {   // meta 固定字段：补 exportedAtMs / timezone，其余（含 note 文案）调用方给的照传
    var m = meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {};
    var out = {};
    for (var k in m) if (Object.prototype.hasOwnProperty.call(m, k)) out[k] = m[k];
    out.view = typeof out.view === "string" && out.view ? out.view : (typeof view === "string" ? view : "");
    if (typeof out.exportedAtMs !== "number" || !isFinite(out.exportedAtMs)) out.exportedAtMs = Date.now();
    if (typeof out.asOfMs !== "number" || !isFinite(out.asOfMs)) out.asOfMs = out.exportedAtMs;
    if (typeof out.scopeKey !== "string") out.scopeKey = "";
    if (typeof out.timezone !== "string" || !out.timezone) out.timezone = zuUdExportTimezone(out.exportedAtMs);
    if (typeof out.costEstimate !== "boolean") out.costEstimate = true;
    if (typeof out.note !== "string") out.note = "";
    return out;
  }
  /* CSV 文本（§2.3）：UTF-8 BOM 开头、\r\n 行尾、首行表头、行分隔逗号；超帽只导前 5000 行。
   * meta 不进 CSV 正文（歧义注记在 UI 侧页脚，§2.6）；返回 {text, truncated, rowCount}。 */
  function zuUdExportCsv(rows, columns, meta) {
    var cols = Array.isArray(columns) ? columns : [];
    var all = Array.isArray(rows) ? rows : [];
    var truncated = all.length > ZU_UD_EXPORT_MAX_ROWS;
    var picked = truncated ? all.slice(0, ZU_UD_EXPORT_MAX_ROWS) : all;
    var lines = [];
    var head = [];
    for (var i = 0; i < cols.length; i++) head.push(zuUdExportCsvCell(cols[i] ? cols[i].header : "", "text"));
    lines.push(head.join(","));
    for (var r = 0; r < picked.length; r++) {
      var row = picked[r] && typeof picked[r] === "object" ? picked[r] : {};
      var cells = [];
      for (var j = 0; j < cols.length; j++) cells.push(zuUdExportCsvCell(row[cols[j].key], cols[j].type));
      lines.push(cells.join(","));
    }
    return { text: "\uFEFF" + lines.join("\r\n"), truncated: truncated, rowCount: picked.length };
  }
  /* JSON 文本：{meta, columns, rows}；rows = items 的浅投影（列外字段丢弃；缺失键省略，保留「缺失≠0」）；
   * 无公式注入问题，不做前缀防御（§2.5）。 */
  function zuUdExportJson(rows, columns, meta) {
    var cols = Array.isArray(columns) ? columns : [];
    var all = Array.isArray(rows) ? rows : [];
    var truncated = all.length > ZU_UD_EXPORT_MAX_ROWS;
    var picked = truncated ? all.slice(0, ZU_UD_EXPORT_MAX_ROWS) : all;
    var outRows = [];
    for (var r = 0; r < picked.length; r++) {
      var row = picked[r] && typeof picked[r] === "object" ? picked[r] : {};
      var out = {};
      for (var j = 0; j < cols.length; j++) {
        var v = row[cols[j].key];
        if (v !== undefined) out[cols[j].key] = v;
      }
      outRows.push(out);
    }
    var m = zuUdExportMeta(meta, "");
    m.columns = cols;   // meta.columns 与顶层 columns 同源（消费端两读法都成立）
    var text = "";
    try { text = JSON.stringify({ meta: m, columns: cols, rows: outRows }, null, 2); } catch (eJ) { text = ""; }
    return { text: text, truncated: truncated, rowCount: outRows.length };
  }
  /* 文件名（§2.6）：zusage-usage-<view>[-<净化 scopeKey>]-<YYYYMMDD-HHmmss>.<ext>（本地时区）。
   * scopeKey 只保留 [A-Za-z0-9_-]，路径分隔符/控制字符/非 ASCII 一律折成 -（ASCII 主体 + 本地时间戳）。 */
  function zuUdExportSafeToken(v, cap) {
    var s = String(v == null ? "" : v).replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+/, "").replace(/-+$/, "");
    return cap ? s.slice(0, cap).replace(/-+$/, "") : s;
  }
  function zuUdExportFilename(view, scopeKey, asOfMs, ext) {
    var d = new Date(typeof asOfMs === "number" && isFinite(asOfMs) ? asOfMs : Date.now());
    var stamp = String(d.getFullYear()) + zuUdExportPad2(d.getMonth() + 1) + zuUdExportPad2(d.getDate()) + "-" + zuUdExportPad2(d.getHours()) + zuUdExportPad2(d.getMinutes()) + zuUdExportPad2(d.getSeconds());
    var name = "zusage-usage-" + (zuUdExportSafeToken(view) || "view");
    var scope = zuUdExportSafeToken(scopeKey, 60);
    if (scope) name += "-" + scope;
    name += "-" + stamp;
    var e = zuUdExportSafeToken(ext);
    if (e) name += "." + e;
    return name;
  }
  /* 触发下载（§0-1 / DEC-13）：Blob + <a download> + revokeObjectURL，零新 IPC、零主进程写盘；
   * 写法与 11-instance-toolbar-chips.js 的 zuQdDownload 同源。不可用 / 异常返回 false，不抛。 */
  function zuUdTriggerDownload(filename, text, mime) {
    try {
      if (typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL || typeof document === "undefined") return false;
      var url = URL.createObjectURL(new Blob([text], { type: mime || "text/plain;charset=utf-8" }));
      var a = document.createElement("a");
      a.href = url;
      a.download = filename;
      (document.body || document.documentElement).appendChild(a);
      a.click();
      if (a.parentElement && a.parentElement.removeChild) a.parentElement.removeChild(a);
      var t = setTimeout(function () { try { URL.revokeObjectURL(url); } catch (eR) { } if (typeof clearTimeout === "function") clearTimeout(t); }, 4000);
      if (t && typeof t.unref === "function") t.unref();
      return true;
    } catch (eD) {
      return false;
    }
  }
