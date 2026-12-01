  /* ---------- 套餐额度消耗明细 · 纯逻辑分片（specs/quota-usage-details.md §2–§5、§10） ----------
   * 三个账本互相独立：工具额度 / ZCode 官方 MCP 额度（服务端，次数）+ 本机调用记录（设备）。
   * 本分片只放无 DOM 的纯计算：范围窗口、summary 归一化（null 传播与超额标记）、对照行、
   * CSV 防公式注入、回包信封校验、分类色与文案映射、快照热力月历。DOM 门面见
   * 05-quota-detail-dialog.js。不变量：缺失一律 null 不补 0（0 只在数据源明确给出时显示）；
   * 颜色只表分类，不代表计费状态；本机 billing 恒 unverified。 */
  var ZuQuotaDetailCore = (function () {
    function isNum(v) { return typeof v === "number" && isFinite(v); }
    function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
    function pad2(n) { return (n < 10 ? "0" : "") + n; }

    /* 分类注册表（§5.4 精确名单的展示面）：zh/en 文案、分类色、可信级别。
     * 分类色与下面的种类强调色是业务色：设计系统不变量规定分类色不并入语义 Token（specs/ui-design-system.md），
     * 静态棘轮按 scripts/ui_consistency_baseline.json 的 exceptions 逐色精确豁免；新增分类色要同步登记。 */
    var CATS = {
      "search-prime": { zh: "联网搜索", en: "Web search", color: "#a78bfa", cls: "official" },
      "web-reader": { zh: "网页读取", en: "Web reader", color: "#60a5fa", cls: "official" },
      "zread": { zh: "开源仓库", en: "Repo reader", color: "#2dd4bf", cls: "candidate" },
      "candidate": { zh: "待确认候选", en: "Unverified", color: "#9ca3af", cls: "candidate" },
      "other": { zh: "其他 MCP", en: "Other MCP", color: "#9ca3af", cls: "other" },
      "image-generation": { zh: "AI 生图", en: "AI image", color: "#c084fc", cls: "official" },
      "video-generation": { zh: "AI 生视频", en: "AI video", color: "#38bdf8", cls: "official" },
      "happyhorse-video": { zh: "HappyHorse 视频", en: "HappyHorse video", color: "#fb923c", cls: "official" },
      "image-search": { zh: "官方搜图", en: "Image search", color: "#34d399", cls: "official" },
      "zcode-site": { zh: "站点部署", en: "Site deploy", color: "#94a3b8", cls: "official" }
    };
    var KIND_ACCENT = { tool: "#8964e7", mcp: "#ff913c" };
    var CSV_TITLE_MAX = 120;

    function catMeta(id) {
      var c = id != null && CATS[id] ? CATS[id] : null;
      var key = id == null || id === "" ? "" : String(id);
      if (c) return { id: key, zh: c.zh, en: c.en, color: c.color, cls: c.cls };
      return { id: key, zh: key || "未知分类", en: key || "Unknown", color: "#9ca3af", cls: "other" };
    }
    function accent(kind) { return KIND_ACCENT[kind] || "#8964e7"; }

    /* ---------- 范围窗口（本机时区自然日；首尾两天都含，toMs 为排他界） ---------- */
    function startOfDay(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
    var RANGE_MAX_DAYS = 30;
    function rangeWindow(range, nowMs, custom) {
      var now = isNum(nowMs) ? nowMs : Date.now();
      if (range === "all") return { key: "all", fromMs: 0, toMs: now };
      if (range === "today") { var f = startOfDay(now); return { key: "today", fromMs: f, toMs: f + 86400000 }; }
      if (range === "custom") {
        var c = isObj(custom) ? customWindow(custom.fromMs, custom.toMs) : null;
        if (c) return c;                                     /* 非法自定义退回近 30 天：请求按 30d 发，不带残缺边界 */
      }
      var days = range === "7d" ? 7 : 30;
      var lastStart = startOfDay(now);
      var firstStart = startOfDay(lastStart - (days - 1) * 86400000);
      return { key: days === 7 ? "7d" : "30d", fromMs: firstStart, toMs: lastStart + 86400000 };
    }
    /* 自定义范围（§4）：按本机自然日对齐，首尾两天都算，toMs 是末日次日零点（排他）；
       超过 30 天保留最近 30 天并标 clamped。一律用年月日构造，夏令时日不偏一小时。 */
    function dayNumber(d) { return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); }
    function customWindow(fromMs, toMs) {
      if (!isNum(fromMs) || !isNum(toMs) || !(toMs > fromMs)) return null;
      var f = new Date(fromMs), l = new Date(toMs - 1);
      if (isNaN(f.getTime()) || isNaN(l.getTime())) return null;
      var ly = l.getFullYear(), lm = l.getMonth(), ld = l.getDate();
      var from = new Date(f.getFullYear(), f.getMonth(), f.getDate()).getTime();
      var to = new Date(ly, lm, ld + 1).getTime(), clamped = false;
      if (dayNumber(l) - dayNumber(f) + 1 > RANGE_MAX_DAYS) { from = new Date(ly, lm, ld + 1 - RANGE_MAX_DAYS).getTime(); clamped = true; }
      return { key: "custom", fromMs: from, toMs: to, clamped: clamped };
    }
    /* <input type=date> 的值是 "YYYY-MM-DD"（不带时区），按本机时区解释成当天零点；不存在的日期（2 月 30 日）返回 NaN */
    function dateInputValue(ms) { var d = new Date(ms); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
    function parseDateInput(v) {
      var m = typeof v === "string" ? v.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
      if (!m) return NaN;
      var d = new Date(+m[1], +m[2] - 1, +m[3]);
      return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d.getTime() : NaN;
    }
    /* 两个日期输入 → 自定义窗口；界面侧超过 30 天不替用户改日期，按 too_long 交回原因 */
    function customFromInputs(fromValue, toValue) {
      var f = parseDateInput(fromValue), t = parseDateInput(toValue);
      if (!isNum(f) || !isNum(t)) return { error: "empty" };
      if (t < f) return { error: "order" };
      var te = new Date(t);
      var win = customWindow(f, new Date(te.getFullYear(), te.getMonth(), te.getDate() + 1).getTime());
      if (!win) return { error: "empty" };
      return win.clamped ? { error: "too_long" } : { win: win };
    }

    /* ---------- summary 归一化：任一字段非有限数即 null，不从百分比反推总量 ---------- */
    function normSummary(raw) {
      if (!isObj(raw)) return null;
      var used = isNum(raw.used) ? raw.used : null;
      var limit = isNum(raw.limit) ? raw.limit : null;
      var remaining = isNum(raw.remaining) ? raw.remaining : null;
      var pct = isNum(raw.usedPct) ? raw.usedPct : null;
      var over = raw.over === true || (used !== null && limit !== null && limit > 0 && used > limit);
      var resetAtMs = isNum(raw.resetAtMs) ? (raw.resetAtMs < 1e12 ? raw.resetAtMs * 1000 : raw.resetAtMs) : null;
      return {
        used: used, limit: limit, remaining: remaining, usedPct: pct,
        remainPct: pct === null ? null : 100 - pct, over: over, resetAtMs: resetAtMs,
        unit: typeof raw.unit === "string" ? raw.unit : "calls",
        period: typeof raw.period === "string" ? raw.period : ""
      };
    }
    function clampPct(p) { return isNum(p) ? Math.max(0, Math.min(100, p)) : null; }

    /* ---------- 回包信封 ---------- */
    function validReply(r) { return isObj(r) && r.ok === true; }
    function errText(r) { return isObj(r) && typeof r.error === "string" && r.error ? r.error : null; }
    /* 本机查询的 Python 信封：ok:true 之外还有内层 status（ready/empty/partial/unavailable/disabled）。 */
    /* 失败原因：生产链路（Python 信封 / 主桥枚举结果）把原因放在 reason；error 只作兜底。 */
    function replyReason(r) { return isObj(r) && typeof r.reason === "string" && r.reason ? r.reason : errText(r); }
    /* 分类计数行统一成 [{id, calls}]：Python 的 byCategory 是 {id: 次数} 字典（zusage.py tool-usage 实测），
       渲染端此前只认数组——两端各自测试都绿、拼起来本机分类恒空（独立审查发现）。两种形状都收。 */
    function byCategoryRows(v) {
      var out = [];
      if (Array.isArray(v)) {
        v.forEach(function (c) { if (isObj(c) && c.id != null && isNum(c.calls)) out.push({ id: String(c.id), calls: c.calls }); });
      } else if (isObj(v)) {
        Object.keys(v).forEach(function (k) { if (isNum(v[k])) out.push({ id: k, calls: v[k] }); });
      }
      out.sort(function (x, y) { return y.calls - x.calls || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0); });
      return out;
    }
    function localEnvelope(reply) {
      if (!validReply(reply)) return { ok: false, status: "unavailable", reason: replyReason(reply) || "bad_output", categories: [], data: null, coverage: null };
      if (reply.status === "disabled") return { ok: true, disabled: true, status: "disabled", reason: replyReason(reply) || "local_disabled", categories: [], data: null, coverage: null };
      var data = isObj(reply.data) ? reply.data : null;
      if (data && data.byCategory !== undefined && !Array.isArray(data.byCategory)) data = Object.assign({}, data, { byCategory: byCategoryRows(data.byCategory) });
      return {
        ok: true, disabled: false,
        status: typeof reply.status === "string" ? reply.status : "unavailable",
        reason: replyReason(reply),
        categories: Array.isArray(reply.categories) ? reply.categories : [],
        coverage: isObj(reply.coverage) ? reply.coverage : null,
        data: data
      };
    }

    /* ---------- 历史序列归一化（§4：缺项/null/长度不齐一律 null，不补 0） ---------- */
    function normalizeHistory(reply) {
      if (!validReply(reply)) return null;
      var xTime = Array.isArray(reply.xTime) ? reply.xTime.map(function (x) { return x === null || x === undefined ? null : String(x); }) : null;
      var series = Array.isArray(reply.series) ? reply.series.map(function (s) {
        if (!isObj(s)) return null;
        var vals = Array.isArray(s.values) ? s.values.map(function (v) { return isNum(v) ? v : null; }) : [];
        return { id: typeof s.id === "string" ? s.id : "", zh: s.zh || null, en: s.en || null, unit: s.unit || "calls", values: vals };
      }) : null;
      if (!xTime || series === null || series.some(function (s) { return s === null; })) return null;
      var n = xTime.length;
      var xStart = Array.isArray(reply.xStartMs) ? reply.xStartMs.map(function (x) { return isNum(x) ? x : null; }) : [];
      series.forEach(function (s) { while (s.values.length < n) s.values.push(null); s.values.length = n; });
      while (xStart.length < n) xStart.push(null);
      xStart.length = n;
      return {
        xTime: xTime, xStartMs: xStart, series: series,
        granularity: reply.granularity === "hour" || reply.granularity === "day" ? reply.granularity : null,
        coverage: isObj(reply.coverage) ? reply.coverage : null,
        stale: reply.stale === true,
        fetchedAtMs: isNum(reply.fetchedAtMs) ? reply.fetchedAtMs : null
      };
    }
    /* 序列合计：全 null（缺序列）返回 null，不返回 0。 */
    function sumSeries(values) {
      if (!Array.isArray(values)) return null;
      var s = 0, any = false;
      for (var i = 0; i < values.length; i++) if (isNum(values[i])) { s += values[i]; any = true; }
      return any ? s : null;
    }

    /* ---------- 数据对照（§10）：差值恒不计算，任一侧缺失为 null ---------- */
    function compareRows(serverByCat, localByCat) {
      var s = isObj(serverByCat) ? serverByCat : {};
      var l = isObj(localByCat) ? localByCat : {};
      var ids = [], seen = {};
      Object.keys(s).forEach(function (k) { if (!seen[k]) { seen[k] = 1; ids.push(k); } });
      Object.keys(l).forEach(function (k) { if (!seen[k]) { seen[k] = 1; ids.push(k); } });
      return ids.map(function (id) {
        var sv = Object.prototype.hasOwnProperty.call(s, id) ? s[id] : null;
        var lv = Object.prototype.hasOwnProperty.call(l, id) ? l[id] : null;
        return {
          id: id,
          server: isNum(sv) ? sv : null,
          local: isNum(lv) ? lv : null,
          delta: null   // 两端账号关联未验证：不计算差值
        };
      });
    }

    /* 按日对照（§10）：服务端取历史序列的桶（小时粒度的「今日」合并成一行），本机取趋势的日桶。
       任一侧缺失保持 null（界面显 —），永不算差值；本机 missing 的日子合计为 null，partial 只留状态供界面标注。 */
    function compareDays(hist, trendEnv, nowMs) {
      var days = [], byKey = {};
      var todayKey = dayKeyOf(isNum(nowMs) ? nowMs : Date.now());   /* 「今日」只算一次：同一帧跨过零点也不拆成两天 */
      function dayOf(key, ms) {
        if (!byKey[key]) { byKey[key] = { key: key, dayMs: isNum(ms) ? ms : null, server: null, local: null, serverBy: {}, localBy: {}, localState: null }; days.push(byKey[key]); }
        return byKey[key];
      }
      if (hist && Array.isArray(hist.xTime)) {
        for (var i = 0; i < hist.xTime.length; i++) {
          var start = hist.xStartMs && hist.xStartMs[i];
          var key = hist.granularity === "hour" ? todayKey : (isNum(start) ? dayKeyOf(start) : dayKeyOf(hist.xTime[i]));
          if (!key) continue;
          var o = dayOf(key, start), any = false, tot = 0;
          (hist.series || []).forEach(function (s) {
            var v = s && Array.isArray(s.values) ? s.values[i] : null;
            if (isNum(v)) { o.serverBy[s.id] = (o.serverBy[s.id] || 0) + v; tot += v; any = true; }
          });
          if (any) o.server = (o.server || 0) + tot;
        }
      }
      var pts = trendEnv && trendEnv.ok && trendEnv.data && Array.isArray(trendEnv.data.points) ? trendEnv.data.points : [];
      pts.forEach(function (p) {
        if (!isObj(p) || !isNum(p.startMs)) return;
        var key = dayKeyOf(p.startMs);
        if (!key) return;
        var o = dayOf(key, p.startMs);
        o.localState = typeof p.state === "string" ? p.state : null;
        if (p.state === "missing") return;
        var sum = 0, any = false;
        byCategoryRows(p.byCategory).forEach(function (c) { if (isNum(c.calls)) { o.localBy[c.id] = (o.localBy[c.id] || 0) + c.calls; sum += c.calls; any = true; } });
        var v = isNum(p.total) ? p.total : (any ? sum : null);
        if (v != null) o.local = (o.local || 0) + v;
      });
      days.sort(function (a, b) { return (a.dayMs || 0) - (b.dayMs || 0); });
      return days;
    }
    /* 按日行的日期文案：今天写「今日」，同年省略年份 */
    function dayLabel(key, dayMs, nowMs) {
      if (!key) return "";
      if (key === dayKeyOf(isNum(nowMs) ? nowMs : Date.now())) return "今日";
      var m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) { var y = new Date(isNum(nowMs) ? nowMs : Date.now()).getFullYear(); return +m[1] === y ? m[2] + "-" + m[3] : key; }
      return fmtDTShort(dayMs, nowMs) || key;
    }
    /* ---------- CSV 防公式注入（§9）：= + - @ 与前导空白/控制字符前置单引号 ---------- */
    function csvCell(v) {
      var s = v === null || v === undefined ? "" : String(v);
      var c = s.charAt(0);
      if (c === "=" || c === "+" || c === "-" || c === "@" || (s.length && s.charCodeAt(0) <= 32)) s = "'" + s;
      if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
      return s;
    }
    function csvDoc(headers, rows) {
      var lines = [];
      var hs = Array.isArray(headers) ? headers : [];
      lines.push(hs.map(csvCell).join(","));
      (Array.isArray(rows) ? rows : []).forEach(function (r) {
        lines.push((Array.isArray(r) ? r : []).map(csvCell).join(","));
      });
      return "\ufeff" + lines.join("\r\n");
    }
    function trunc(s, n) {
      var v = s === null || s === undefined ? "" : String(s);
      var cap = isNum(n) && n > 0 ? n : CSV_TITLE_MAX;
      return v.length > cap ? v.slice(0, cap) + "…" : v;
    }
    /* 记录导出行（§9：只含必要元数据；不含路径、提示词/结果正文、错误原文）。 */
    function recordsCsvRows(rows) {
      return (Array.isArray(rows) ? rows : []).map(function (r) {
        r = isObj(r) ? r : {};
        return [
          fmtDT(r.timestampMs),
          trunc(r.rawToolName, 80),
          typeof r.categoryId === "string" ? r.categoryId : "",
          trunc(r.sessionTitle, CSV_TITLE_MAX),
          trunc(r.sessionId, 48),
          isNum(r.turnNumber) ? String(r.turnNumber) : "",
          typeof r.status === "string" ? r.status : "",
          typeof r.agentKind === "string" && r.agentKind ? r.agentKind : "",
          fmtDur(r.durationMs),
          "unverified"
        ];
      });
    }

    /* ---------- 时间与数字（本机时区；缺失返回空串，由消费端补 —） ---------- */
    function fmtInt(n) { return isNum(n) ? String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") : ""; }
    function fmtDT(ms) {
      if (!isNum(ms) || ms <= 0) return "";
      var d = new Date(ms);
      return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    }
    /* 记录表时间列：今年省略年份（88px 窄列里 "2026-11-30 12:50" 会折成三行；v514 真机实证） */
    function fmtDTShort(ms, nowMs) {
      if (!isNum(ms) || ms <= 0) return "";
      var d = new Date(ms), now = new Date(isNum(nowMs) ? nowMs : Date.now());
      var y = d.getFullYear() === now.getFullYear() ? "" : d.getFullYear() + "-";
      return y + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    }
    function fmtDate(ms) {
      if (!isNum(ms) || ms <= 0) return "";
      var d = new Date(ms);
      return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    }
    function fmtDur(ms) {
      if (!isNum(ms) || ms <= 0) return "";
      if (ms < 60000) return (Math.round(ms / 100) / 10) + "s";
      var m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000);
      if (m < 60) return m + "m" + (s ? s + "s" : "");
      return Math.floor(m / 60) + "h" + (m % 60) + "m";
    }

    /* ---------- 状态与原因文案（§6 状态枚举的展示面） ---------- */
    var STATUS_TEXT = {
      ready: ["正常", "Up to date"],
      stale: ["数据已过期", "Stale"],
      unavailable: ["暂不可用", "Unavailable"],
      disabled: ["已停用", "Disabled"],
      error: ["获取失败", "Fetch failed"],
      auth_failed: ["登录状态失效", "Sign-in expired"],
      no_plan: ["无套餐", "No plan"],
      not_configured: ["未配置凭据", "No credentials"],
      no_quota: ["无额度数据", "No quota"],
      idle: ["暂无数据", "No data yet"],
      empty: ["暂无记录", "No records"],
      partial: ["部分数据", "Partial data"],
      completed: ["完成", "Completed"],
      cancelled: ["已取消", "Cancelled"],
      running: ["进行中", "Running"]
    };
    /* 记录行的 error 是调用失败；数据源的 error 是获取失败。原先两个键同名、后者覆盖前者。 */
    var RECORD_STATUS_TEXT = Object.assign({}, STATUS_TEXT, { error: ["失败", "Failed"] });
    function statusText(status, scope) {
      var table = scope === "source" ? STATUS_TEXT : RECORD_STATUS_TEXT;   /* 数据源徽标按源语义；记录行（缺省）按调用语义 */
      var t = status && table[status] ? table[status] : null;
      return {
        zh: t ? t[0] : (status ? String(status) : "未知状态"),
        en: t ? t[1] : (status ? String(status) : "Unknown")
      };
    }
    var REASON_TEXT = {
      local_disabled: ["本机统计已停用", "Local stats are disabled"],
      db_missing: ["本机用量库不存在", "Local usage DB is missing"],
      db_locked: ["用量库被占用", "Local usage DB is locked"],
      no_table: ["用量表尚未建立", "Usage tables not created yet"],
      schema_changed: ["库结构已变化", "DB schema changed"],
      timeout: ["查询超时", "Query timed out"],
      busy: ["查询太多，请稍后重试", "Too many queries, try again shortly"],
      spawn_failed: ["查询进程启动失败", "Query process failed to start"],
      bad_output: ["查询输出异常", "Query output invalid"],
      too_large: ["结果过大", "Result too large"],
      bad_request: ["参数不合法", "Invalid request"],
      internal: ["内部错误", "Internal error"],
      unsupported_host: ["当前数据宿主不支持本机用量查询", "Local usage lookup is not supported for this host"],
      quota_disabled: ["套餐额度查询已停用", "Quota queries are disabled"],
      no_verified_navigation: ["当前宿主没有已验证的会话跳转通道", "No verified session navigation channel in this host"],
      extension_unavailable: ["需要启用 ZCode 扩展插件后可用", "Enable the ZCode plugin extension to locate sessions"],
      session_deleted: ["原会话已删除或不存在", "Original session was deleted or does not exist"],
      invalid_session_id: ["会话 ID 格式不支持跳转", "Session ID format is not supported for navigation"],
      open_failed: ["无法在 ZCode 中打开该会话", "Failed to open this session in ZCode"],
      "not-granted": ["未授予会话跳转权限，请在 ZCode 插件权限中允许「打开会话」", "Session navigation permission not granted; allow it in ZCode extension permissions"],
      "not-declared": ["插件清单未声明会话跳转权限", "Session navigation permission is not declared in plugin manifest"],
      grant_unsupported: ["当前 ZCode 版本不支持插件拉起授权弹窗，请前往设置 → 插件 → 权限手动开启", "This ZCode version does not support requesting permissions from plugins; grant it in Settings → Plugins"],
      grant_failed: ["未能弹出 ZCode 授权窗口", "Could not open the ZCode permission dialog"]
    };
    function reasonText(reason) {
      var t = reason && REASON_TEXT[reason] ? REASON_TEXT[reason] : null;
      return { zh: t ? t[0] : (reason ? String(reason) : ""), en: t ? t[1] : (reason ? String(reason) : "") };
    }

    /* ---------- MCP 快照 → 热力日历（§7：空白=无观测，0=观测为零，角标=部分观测） ---------- */
    /* periodKey 的线上形状是日历日 "YYYY-MM-DD"（生产端已把周期终点折算成日）；数字只当「落在该日的时间戳」认，数字串不认——
       生产端若漏折算，数字串就是周期终点（次日零点），直接取日期会把今天的用量画到明天，宁可留空。 */
    function dayKeyOf(v) {
      if (isNum(v) && v > 0) {
        var ms = v < 1e12 ? v * 1000 : v;
        var d = new Date(ms);
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
      }
      if (typeof v === "string") {
        var m = v.match(/^(?:day:)?(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (m) return m[1] + "-" + pad2(+m[2]) + "-" + pad2(+m[3]);
      }
      return null;
    }
    function dayStartMs(key) {
      var p = typeof key === "string" ? key.split("-") : null;
      if (!p || p.length !== 3) return null;
      return new Date(+p[0], +p[1] - 1, +p[2]).getTime();
    }
    function heatDays(days, nowMs) {
      var now = isNum(nowMs) ? nowMs : Date.now();
      var today = dayKeyOf(now);
      var byDay = {};
      (Array.isArray(days) ? days : []).forEach(function (d) {
        if (!isObj(d)) return;
        var k = dayKeyOf(d.periodKey);
        if (!k) return;
        var prev = byDay[k];
        /* 同日多条时取最后成功观测（fetchedAtMs 最大） */
        if (!prev || (isNum(d.fetchedAtMs) && (!isNum(prev.fetchedAtMs) || d.fetchedAtMs >= prev.fetchedAtMs))) byDay[k] = d;
      });
      return Object.keys(byDay).map(function (k) {
        var d = byDay[k];
        var used = isNum(d.used) ? d.used : null;
        var limit = isNum(d.limit) ? d.limit : null;
        return {
          key: k, dayMs: dayStartMs(k), used: used, limit: limit, obs: normalizeObs(d),
          remaining: isNum(d.remaining) ? d.remaining : null,
          pct: used !== null && limit !== null && limit > 0 ? (used / limit) * 100 : null,
          samples: isNum(d.samples) ? d.samples : 0,
          anomaly: d.anomaly === true,
          partial: isNum(d.samples) && d.samples > 0 && k === today,
          state: used === null ? "missing" : (used === 0 ? "zero" : "value")
        };
      }).sort(function (a, b) { return (a.dayMs || 0) - (b.dayMs || 0); });
    }
    /* 周一起始的月网格：null 为占位空格，日期格为当日零点的毫秒值。 */
    function monthGrid(year, monthIdx) {
      var first = new Date(year, monthIdx, 1);
      var lead = (first.getDay() + 6) % 7;
      var dim = new Date(year, monthIdx + 1, 0).getDate();
      var cells = [];
      for (var i = 0; i < lead; i++) cells.push(null);
      for (var dnum = 1; dnum <= dim; dnum++) cells.push(new Date(year, monthIdx, dnum).getTime());
      while (cells.length % 7) cells.push(null);
      var weeks = [];
      for (var w = 0; w < cells.length / 7; w++) weeks.push(cells.slice(w * 7, w * 7 + 7));
      return weeks;
    }

    /* ---------- 快照 list 回包归一化 ---------- */
    /* 日内观测点（§7）：[{t, used}]，脏点丢弃、旧行没有 obs 按空数组 */
    function normalizeObs(row) {
      return isObj(row) && Array.isArray(row.obs) ? row.obs.filter(function (p) { return isObj(p) && isNum(p.t) && isNum(p.used); }).map(function (p) { return { t: p.t, used: p.used }; }) : [];
    }
    /* 今天这一周期的观测点（多行时取最后观测的那行），超过 40 点等距抽稀（保留首尾） */
    var TODAY_OBS_MAX = 40;
    function todayObs(days, nowMs) {
      var today = dayKeyOf(isNum(nowMs) ? nowMs : Date.now()), best = null;
      (Array.isArray(days) ? days : []).forEach(function (d) {
        if (!isObj(d) || dayKeyOf(d.periodKey) !== today) return;
        if (!best || (isNum(d.fetchedAtMs) && (!isNum(best.fetchedAtMs) || d.fetchedAtMs >= best.fetchedAtMs))) best = d;
      });
      var obs = best ? normalizeObs(best) : [];
      if (obs.length > TODAY_OBS_MAX) {
        var thinned = [];
        for (var i = 0; i < TODAY_OBS_MAX; i++) thinned.push(obs[Math.round(i * (obs.length - 1) / (TODAY_OBS_MAX - 1))]);
        obs = thinned;
      }
      return obs;
    }
    function fmtClock(ms) {
      if (!isNum(ms) || ms <= 0) return "";
      var d = new Date(ms);
      return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    }
    function normalizeSnapshots(reply) {
      if (!validReply(reply)) return null;
      return {
        days: (Array.isArray(reply.days) ? reply.days : []).map(function (d) { return isObj(d) ? Object.assign({}, d, { obs: normalizeObs(d) }) : d; }),

        recording: reply.recording === true,
        retentionDays: isNum(reply.retentionDays) ? reply.retentionDays : null,
        persistent: reply.persistent === true,
        scopeKnown: reply.scopeKnown !== false
      };
    }

    return {
      isNum: isNum, isObj: isObj,
      CATS: CATS, KIND_ACCENT: KIND_ACCENT, CSV_TITLE_MAX: CSV_TITLE_MAX,
      byCategoryRows: byCategoryRows,
      catMeta: catMeta, accent: accent,
      rangeWindow: rangeWindow, startOfDay: startOfDay, customWindow: customWindow, customFromInputs: customFromInputs,
      dateInputValue: dateInputValue, parseDateInput: parseDateInput, RANGE_MAX_DAYS: RANGE_MAX_DAYS,
      normSummary: normSummary, clampPct: clampPct,
      validReply: validReply, errText: errText, localEnvelope: localEnvelope,
      normalizeHistory: normalizeHistory, sumSeries: sumSeries, compareRows: compareRows,
      csvCell: csvCell, csvDoc: csvDoc, trunc: trunc, recordsCsvRows: recordsCsvRows,
      fmtInt: fmtInt, fmtDT: fmtDT, fmtDTShort: fmtDTShort, fmtDate: fmtDate, fmtDur: fmtDur, pad2: pad2,
      statusText: statusText, reasonText: reasonText,
      dayKeyOf: dayKeyOf, dayStartMs: dayStartMs, heatDays: heatDays, monthGrid: monthGrid,
      normalizeSnapshots: normalizeSnapshots, normalizeObs: normalizeObs, todayObs: todayObs, fmtClock: fmtClock, compareDays: compareDays, dayLabel: dayLabel,
    };
  })();
