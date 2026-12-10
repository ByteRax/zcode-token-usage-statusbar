  /* ---------- 统计详情中心 · 纯逻辑分片（usage-detail-query.md（git 历史） §1.1/§3/§6/§7、usage-detail-center.md §1.2/§2.3） ----------
   * 顶层零副作用：只定义常量与纯函数，不触 DOM、不挂监听、不调用其它分片（resource-center 接口规格 §B.1 同款纪律）。
   * DOM / 生命周期在 05-usage-detail-dialog.js（UI 路），四卡入口在 07 分片；函数名与签名是 UI 路的固定契约。
   * 不变量：校验不过一律返回 null / bad_output（fail-closed），不修正、不猜测；缺失与真实 0 严格区分交给消费端。 */
  var ZU_UD_VIEWS = ["overview", "requests", "models", "sessions", "projects", "cost", "turns", "trend", "percentiles"];   // P4 同步（A05 §4）：trend / percentiles
  var ZU_UD_SCOPES = ["turn", "session", "today", "project", "all_projects"];
  var ZU_UD_STATUSES = ["ready", "partial", "empty", "unavailable", "error"];
  var ZU_UD_SORTS = { overview: [], requests: ["time_desc", "token_desc"], models: ["token_desc", "requests_desc"], sessions: ["token_desc", "requests_desc", "last_desc"], projects: ["token_desc", "requests_desc"], cost: ["token_desc"], turns: [], trend: ["time_desc"], percentiles: [] };   // trend 仅 time_desc（q/model 接受但忽略）；percentiles 单发视图不得携带 sort——buildRequest 的白名单机制天然拒绝非空 sort
  var ZU_UD_LIMITS = [20, 50, 100];
  var ZU_UD_SID_RE = /^[A-Za-z0-9_-]{1,120}$/;
  var ZU_UD_CTRL_RE = /[\u0000-\u001f\u007f]/g;
  function zuUdIsObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function zuUdIsFiniteNum(v) { return typeof v === "number" && isFinite(v); }
  function zuUdCleanText(v) { return typeof v === "string" ? v.replace(ZU_UD_CTRL_RE, "").trim() : ""; }
  /* UTF-8 字节数（与主进程 Buffer.byteLength(s,"utf8") 同口径，A09-F4）：纯 JS 逐字符计数，
   * 不依赖 TextEncoder / Buffer（core 顶层零副作用，页面与 VM 沙箱通用）。孤立代理按 3 字节计——
   * Node 编码器对无效序列（含孤立代理）写 U+FFFD（3 字节），口径一致；合法代理对 = 1 个 4 字节码点。 */
  function zuUdUtf8Len(s) {
    var n = 0, c, d;
    for (var i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff) {
        d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (d >= 0xdc00 && d <= 0xdfff) { n += 4; i++; } else n += 3;
      } else n += 3;
    }
    return n;
  }
  function zuUdCapability(capFrame) {   // 能力帧带 usageDetail:true → true；缺标记 = 旧主进程（点击不发请求）
    return !!(zuUdIsObj(capFrame) && capFrame.usageDetail === true);
  }
  /* 筛选规范化（页缓存键用）：去 undefined/null 键、数值取整（Math.round）、q 去首尾空白（并去控制字符）；
   * 非法（类型错、≤0、倒置、超长）返回 null。跨度 >366 天不在此拒——主进程/Python 侧 clamp + range_clamped。 */
  function zuUdNormFilters(filters) {
    if (!zuUdIsObj(filters)) return null;
    var parts = [];
    var from = filters.fromMs, to = filters.toMs;
    if (from != null) { if (typeof from !== "number" || !isFinite(from)) return null; from = Math.round(from); if (from <= 0) return null; }
    if (to != null) { if (typeof to !== "number" || !isFinite(to)) return null; to = Math.round(to); if (to <= 0) return null; }
    if (from != null && to != null && from >= to) return null;
    if (from != null) parts.push("from:" + from);
    if (to != null) parts.push("to:" + to);
    if (filters.chartRange != null && typeof filters.chartRange !== "boolean") return null;
    if (filters.chartRange) parts.push("chartRange:true");
    var q = zuUdCleanText(filters.q);
    if (q.length > 120) return null;
    if (q) parts.push("q:" + JSON.stringify(q));
    var model = zuUdCleanText(filters.model);
    if (model.length > 120) return null;
    if (model) parts.push("model:" + JSON.stringify(model));
    /* v642.3（review F-R1-01）：source 进缓存键（"unknown" 是合法筛选值，与 Python
     * _ud_q_frag 的 NULL/空串双匹配同语义） */
    for (var i = 0; i < 3; i++) {
      var key = i === 0 ? "provider" : i === 1 ? "agent" : "source", raw = filters[key];
      if (raw != null && typeof raw !== "string") return null;
      var exact = zuUdCleanText(raw);
      if (exact.length > 120) return null;
      if (exact) parts.push(key + ":" + JSON.stringify(exact));
    }
    if (filters.sort != null && filters.sort !== "") {
      if (typeof filters.sort !== "string") return null;
      parts.push("sort:" + filters.sort);
    }
    return parts.join("&");
  }
  function zuUdNormScope(scope) {   // → 规范 scope 对象或 null（scope 内部键逐键收窄，与主进程同款规则）
    if (!zuUdIsObj(scope)) return null;
    var kind = typeof scope.kind === "string" ? scope.kind : "";
    if (ZU_UD_SCOPES.indexOf(kind) < 0) return null;
    var sid = zuUdCleanText(scope.sessionId);
    if ((kind === "turn" || kind === "session") ? !ZU_UD_SID_RE.test(sid) : sid !== "") return null;
    var exactPath = scope.chartProjectExact === true;
    if (Object.prototype.hasOwnProperty.call(scope, "chartProjectExact") && (!exactPath || kind !== "project")) return null;
    var dir = exactPath ? (typeof scope.directory === "string" && !/[\u0000-\u001f\u007f-\u009f]/.test(scope.directory) ? scope.directory : null) : zuUdCleanText(scope.directory);
    if (dir === null) return null;
    if (dir ? kind !== "project" || zuUdUtf8Len(dir) > 1024 : kind === "project") return null;   // 1024 UTF-8 字节，与主进程/规格 §10 同口径（A09-F4：512 字符帽对 CJK 过松，会主进程 bad_request 而本地放行）
    if (exactPath) { try { encodeURIComponent(dir); } catch (e) { return null; } }
    var pid = zuUdCleanText(scope.projectId);
    if (pid && (kind !== "project" || pid.length > 120)) return null;
    if (exactPath && !ZU_UD_SID_RE.test(pid)) return null;
    var out = { kind: kind };
    if (sid) out.sessionId = sid;
    if (dir) out.directory = dir;
    if (pid) out.projectId = pid;
    if (exactPath) out.chartProjectExact = true;
    if (kind === "turn" && zuUdIsFiniteNum(scope.turnEndedMs) && scope.turnEndedMs > 0) out.turnEndedMs = Math.floor(scope.turnEndedMs);
    if (scope.chartTurnId != null) {
      if (kind !== "turn" || typeof scope.chartTurnId !== "string" || !ZU_UD_SID_RE.test(scope.chartTurnId)) return null;
      out.chartTurnId = scope.chartTurnId;
    }
    return out;
  }
  /* 构造规格请求对象（usage-detail-query.md §1.1）；任一非法 → null。requestId = "zusage-<gen>-<seq>"，
   * 回包以 requestId 尾段 '-'+seq 双匹配拒旧（center 规格 §2.3 会话令牌）。 */
  function zuUdBuildRequest(gen, seq, view, scope, filters, limit, cursor) {
    if (!zuUdIsFiniteNum(gen) || gen <= 0 || !zuUdIsFiniteNum(seq) || seq <= 0) return null;
    if (ZU_UD_VIEWS.indexOf(view) < 0) return null;
    var scopeNorm = zuUdNormScope(scope);
    if (!scopeNorm) return null;
    if (!zuUdIsObj(filters)) filters = {};
    var sort = filters.sort != null && filters.sort !== "" ? filters.sort : "";
    if (sort && (typeof sort !== "string" || ZU_UD_SORTS[view].indexOf(sort) < 0)) return null;
    var filtersNorm = zuUdNormFilters(filters);
    if (filtersNorm === null) return null;
    var filtersOut = {};
    if (filters.fromMs != null) filtersOut.fromMs = Math.round(filters.fromMs);
    if (filters.toMs != null) filtersOut.toMs = Math.round(filters.toMs);
    if (filters.chartRange) {
      if (view !== "requests") return null;
      filtersOut.chartRange = true;
    }
    if (scopeNorm.chartTurnId && (view !== "requests" || !filtersOut.chartRange)) return null;
    if (zuUdCleanText(filters.q)) filtersOut.q = zuUdCleanText(filters.q);
    if (zuUdCleanText(filters.model)) filtersOut.model = zuUdCleanText(filters.model);
    if (zuUdCleanText(filters.provider)) filtersOut.provider = zuUdCleanText(filters.provider);
    if (zuUdCleanText(filters.agent)) filtersOut.agent = zuUdCleanText(filters.agent);
    if (zuUdCleanText(filters.source)) filtersOut.source = zuUdCleanText(filters.source);
    if (view !== "requests" && (filtersOut.provider || filtersOut.agent || filtersOut.source)) return null;
    if (sort) filtersOut.sort = sort;
    if (ZU_UD_LIMITS.indexOf(limit) < 0) return null;
    if (cursor != null && (typeof cursor !== "string" || cursor.length > 256)) return null;
    var out = {
      v: 1,
      action: "usage-detail-" + view,
      requestId: "zusage-" + gen + "-" + seq,
      view: view,   // 规格修订 v2：视图放进请求体，主进程校验 body.view === action 后缀
      scope: scopeNorm,
      filters: filtersOut,
      limit: limit,
      cursor: cursor == null ? null : cursor
    };
    /* 3.2（Issue #862）：session/turn 范围请求带统一口径标记（内部能力标记，不是
     * 用户开关）。旧 CJS 白名单先丢弃 → 旧 Python 收不到=legacy 范围；旧 Python +
     * 新 CJS 组合会收到 bad_request（过渡期重试提示），不静默混口径。 */
    if (scopeNorm.kind === "session" || scopeNorm.kind === "turn") out.ua = true;
    return out;
  }
  /* 回包信封校验（usage-detail-query.md §6/§7 + 修订 v2）：结构不符一律 {ok:false, reason:"bad_output"}；
   * requestId 绑定 seq；gen 在场时升级为 "zusage-<gen>-<seq>" 全等匹配（A09-F5：热重载换代后旧代际
   * 同 seq 的迟到回包也拒），gen 缺席保持尾段匹配（兼容 UI 路既有调用）；view / scopeKey 相符——
   * 不匹配即视为旧回包或异源回包丢弃（center 规格 §2.3）。
   * 主进程合成短回执（{id, ok:false, status, reason}，无 v/requestId/items）原样直通（A04 §6-1）：
   * 返回 {ok:false, reason, status, data:null} 保留 §7 枚举，不压成 bad_output 丢 busy/timeout 等可重试原因；
   * status 不在枚举（含主进程 "bad_request"）或 reason 非字符串仍按 bad_output 拒。 */
  function zuUdValidateEnvelope(obj, seq, view, scopeKey, gen) {
    if (zuUdIsObj(obj) && obj.ok === false && obj.v === undefined && obj.requestId === undefined && obj.items === undefined
        && (obj.status === "bad_request" || ZU_UD_STATUSES.indexOf(obj.status) >= 0) && typeof obj.reason === "string") {
      return { ok: false, reason: obj.reason, status: obj.status, data: null };
    }
    if (!zuUdIsObj(obj) || obj.v !== 1 || typeof obj.ok !== "boolean") return { ok: false, reason: "bad_output", data: null };
    if (ZU_UD_STATUSES.indexOf(obj.status) < 0) return { ok: false, reason: "bad_output", data: null };
    if (typeof obj.requestId !== "string" || !zuUdIsFiniteNum(seq)) return { ok: false, reason: "bad_output", data: null };
    if (((zuUdIsFiniteNum(gen) && gen > 0) ? obj.requestId !== "zusage-" + gen + "-" + seq
                                           : obj.requestId.slice(-("-" + seq).length) !== "-" + seq)) return { ok: false, reason: "bad_output", data: null };
    if (obj.view !== view || obj.scopeKey !== scopeKey) return { ok: false, reason: "bad_output", data: null };
    if (!Array.isArray(obj.items) || !(obj.nextCursor === undefined || obj.nextCursor === null || typeof obj.nextCursor === "string")) return { ok: false, reason: "bad_output", data: null };   // nextCursor 是不透明游标串（Python 侧结构 {tv,key,f,endMs,turnId}），只认字符串；修订 v2 允许 empty 态省略键——缺键视同 null（A04 §6-2）
    if (!zuUdIsFiniteNum(obj.asOfMs)) return { ok: false, reason: "bad_output", data: null };
    if (obj.dataTimeRange != null && !(zuUdIsObj(obj.dataTimeRange) && zuUdIsFiniteNum(obj.dataTimeRange.fromMs) && zuUdIsFiniteNum(obj.dataTimeRange.toMs))) return { ok: false, reason: "bad_output", data: null };
    if (obj.coverage != null && !(zuUdIsObj(obj.coverage) && zuUdIsFiniteNum(obj.coverage.firstMs) && zuUdIsFiniteNum(obj.coverage.lastMs))) return { ok: false, reason: "bad_output", data: null };
    if (obj.totalCount != null && !zuUdIsFiniteNum(obj.totalCount)) return { ok: false, reason: "bad_output", data: null };
    if (obj.warnings != null && (!Array.isArray(obj.warnings) || obj.warnings.some((w) => typeof w !== "string"))) return { ok: false, reason: "bad_output", data: null };   // warnings 全枚举由文案表「认」，未知枚举回通用文案、不整包拒
    return { ok: true, reason: null, data: obj };
  }
  /* 会话令牌（center 规格 §2.3）：打开 / 切页签 / 改 scope / 改筛选 / 关闭各自 next()；
   * reset() 用于切会话失效——同样递增（绝不归零：归零后旧 seq 会被 next() 重新配上，拒旧开洞）。 */
  function zuUdCreateSession() {
    var n = 0;
    return {
      next: function () { n += 1; return n; },
      current: function () { return n; },
      stale: function (seq) { return seq !== n; },
      reset: function () { n += 1; return n; }
    };
  }
  /* 页缓存 LRU（center 规格 §2.3：≤max 页，弹框关闭全清；不接 model_usage 水位体系）。 */
  function zuUdCreatePageCache(max) {
    var cap = zuUdIsFiniteNum(max) && max > 0 ? max : 12;
    var map = new Map();   // 插入序 = 新近序：get 重插提新，put 淘汰最老
    return {
      get: function (key) {
        if (!map.has(key)) return undefined;
        var v = map.get(key);
        map.delete(key);
        map.set(key, v);
        return v;
      },
      put: function (key, value) {
        if (map.has(key)) map.delete(key);
        map.set(key, value);
        while (map.size > cap) {
          var oldest = map.keys().next().value;
          map.delete(oldest);
        }
      },
      clear: function () { map.clear(); },
      get size() { return map.size; }
    };
  }
  /* 页缓存键（usage-detail-query.md §8）：(scopeKey|view|filters 规范串|sort|cursor)，JSON 数组串避免分隔符歧义。
   * cursor 是不透明游标串（Python 侧结构 {tv,key,f,endMs,turnId}，f=hash(view+scope+filters(含 endMs)+sort+limit)，
   * 不含 pricing/fx 版本——规格修订 v2）；缓存键只把它当字符串，不解析。 */
  function zuUdCacheKey(scopeKey, view, filtersNorm, sort, cursor) {
    return JSON.stringify([scopeKey == null ? "" : scopeKey, view == null ? "" : view, filtersNorm == null ? "" : filtersNorm, sort == null ? "" : sort, cursor == null ? "" : cursor]);
  }
  /* reason 枚举 → 文案（usage-detail-query.md §7 + 规格修订 v2 错误枚举修正）；未知枚举回通用文案，
   * 不复述后端任意文本。disabled 已删（无产生者）；restart_required 仅由渲染端在能力帧缺 usageDetail
   * 时本地合成（请求都不发出），主进程与 Python 均不产；bad_request 主进程与 Python 都可能产。 */
  var ZU_UD_REASON_TEXTS = {
    unsupported_host: ["统计详情不支持当前宿主", "Usage details are not supported in this host"],
    remote_scope: ["远程会话不支持本地统计详情", "Remote sessions can't use local usage details"],
    db_missing: ["未找到本地用量数据库", "Local usage database not found"],
    restart_required: ["统计详情需完全重启 ZCode 后可用", "Fully restart ZCode to enable usage details"],
    cursor_stale: ["筛选已变化，游标失效；请回到第一页", "Filters changed and the page cursor expired; go back to page 1"],
    bad_request: ["请求参数不合法", "Invalid request parameters"],
    scope_unknown: ["该会话 / 项目不在本地库中", "The session or project is not in the local database"],
    scope_mismatch: ["数据范围不匹配，已丢弃该回包", "Scope mismatch; the reply was dropped"],
    scope_unsupported: ["该视图不支持此数据范围", "This view doesn't support the selected scope"],   // P4：单轮无时间分布等（A05 §4，turn×trend 由 Python 回）
    timeout: ["查询超时（本地库过大或正忙）", "Query timed out (large or busy local database)"],
    too_large: ["结果过大，已放弃", "Result too large; abandoned"],
    spawn_failed: ["无法启动本地查询进程", "Failed to start the local query process"],
    bad_output: ["查询返回了无法解析的结果", "The query returned an unparsable result"],
    busy: ["已放弃较早的查询（每窗最多 2 条在途）", "Earlier query dropped (max 2 in flight per window)"],   // 修订 v2：无取消通道，不写「已取消」（A04 §6-3）
    sample_capped: ["数据量超出采样上限，请缩小时间范围", "Dataset exceeds the sampling cap; narrow the time range"],   // P4（A05 §4）：trend/percentiles 行数帽 20000，meta.candidateRows 携带候选行数
    internal: ["内部错误", "Internal error"]
  };
  function zuUdReasonText(reason, L) {
    var t = ZU_UD_REASON_TEXTS[reason];
    var zh = t ? t[0] : "暂不可用", en = t ? t[1] : "Temporarily unavailable";
    return typeof L === "function" ? L(zh, en) : zh;
  }
  /* warnings 枚举 → 文案（usage-detail-query.md §6 全枚举）；未知枚举回通用文案。规格修订 v2 的
   * warnings → status 映射由 Python/弹框侧承载：数据完整性类（groups_truncated / unlinked_sessions /
   * partial_sessions / turn_fallback）→ partial，展示质量类（range_clamped / cost_fuzzy /
   * index_unknown_fullscan / dst_misaligned / pricing_default_only / empty_model_group）→ ready + 注记条；
   * partial_sessions 可能被 Python 删除，保留文案无妨。P4 三枚举见 A05 §4。 */
  var ZU_UD_WARNING_TEXTS = {
    range_clamped: ["时间范围超出上限，已截取最近 366 天", "Range capped to the last 366 days"],
    groups_truncated: ["分组过多，已显示前一部分", "Too many groups; showing the first portion only"],
    unlinked_sessions: ["部分会话未关联到项目，已单列未归属", "Some sessions have no project and are listed as unassigned"],
    turn_fallback: ["该轮仍在进行中，按回退口径统计", "The turn is still running; fallback accounting used"],
    cost_fuzzy: ["部分模型按近似牌价估算", "Some models priced with approximate rates"],
    partial_sessions: ["部分数据源缺失，统计不完整", "Some data sources missing; totals are partial"],
    index_unknown_fullscan: ["数据量较大，查询可能较慢", "Large dataset; the query may be slow"],
    dst_misaligned: ["昨日对比遇夏令时切换，小时按钟点对齐可能有偏差", "DST shift misaligns the hour-by-hour comparison with yesterday"],
    pricing_default_only: ["全部模型按默认牌价估算", "All models priced with default rates"],
    empty_model_group: ["部分行缺模型名，已按无名分组计价", "Some rows lack a model name and are priced as an unnamed group"]
  };
  function zuUdWarningText(code, L) {
    var t = ZU_UD_WARNING_TEXTS[code];
    var zh = t ? t[0] : "有需要注意的提示", en = t ? t[1] : "A notice is available";
    return typeof L === "function" ? L(zh, en) : zh;
  }
