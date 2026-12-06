    /* ---------- 筛选模型（界面分册 §12）----------
       筛选状态存在页面状态的 filters 里；这里把它变成 assets_list 的入参：缺省值不传，
       取值不合形状的一律按缺省处理（不让页面发出畸形入参）。 */
    var SA_QUERY_MAX = 200;
    var SA_SOURCE_VALUES = ["upload", "paste", "reference", "unknown"];
    var SA_AVAIL_VALUES = ["available", "unavailable", "missing", "denied", "changed", "unsupported", "unknown"];
    var SA_ARCHIVED_VALUES = ["include", "exclude", "only"];
    var SA_SORTS = ["recent", "name", "size", "type"];
    var SA_FILTER_DEFAULTS = { type: "", query: "", session: "", source: "", time: "", status: "", archived: "include", agent: false, refs: false };
    var saFilters = {
      defaults: function () { return Object.assign({}, SA_FILTER_DEFAULTS); },
      /* 生效的筛选项数：类型、搜索、两个开关都算 */
      count: function (filters) {
        var f = filters || {};
        var n = 0;
        if (f.type) n += 1;
        if (typeof f.query === "string" && f.query.trim()) n += 1;
        if (f.session) n += 1;
        if (f.source) n += 1;
        if (f.time) n += 1;
        if (f.status) n += 1;
        if (f.archived && f.archived !== "include") n += 1;
        if (f.agent) n += 1;
        if (f.refs) n += 1;
        return n;
      },
      isDefault: function (filters) { return saFilters.count(filters) === 0; },
      /* 时间筛选的起点（毫秒时间戳）：今天 = 本地零点；近 7 天 = 当前时刻减七天 */
      timeFrom: function (value, now) {
        var at = typeof now === "number" ? now : Date.now();
        if (value === "today") {
          var d = new Date(at);
          d.setHours(0, 0, 0, 0);
          return d.getTime();
        }
        if (value === "week") return at - 7 * 24 * 60 * 60 * 1000;
        return null;
      },
      toParams: function (filters, sort, now) {
        var f = filters || {};
        var filter = {};
        if (f.refs) filter.collection = "references";
        if (SA_TYPES.indexOf(f.type) >= 0) filter.type = f.type;
        var query = typeof f.query === "string" ? f.query.trim() : "";
        if (query && query.length <= SA_QUERY_MAX) filter.query = query;
        if (typeof f.session === "string" && f.session) filter.session = f.session;
        if (SA_SOURCE_VALUES.indexOf(f.source) >= 0) filter.source = f.source;
        var from = saFilters.timeFrom(f.time, now);
        if (from !== null) filter.timeFrom = Math.max(0, Math.floor(from));
        if (SA_AVAIL_VALUES.indexOf(f.status) >= 0) filter.availability = f.status;
        if (SA_ARCHIVED_VALUES.indexOf(f.archived) >= 0 && f.archived !== "include") filter.archived = f.archived;
        if (f.agent) filter.agent = "only";
        var params = { sort: SA_SORTS.indexOf(sort) >= 0 ? sort : "recent", limit: 60 };
        if (Object.keys(filter).length) params.filter = filter;
        return params;
      }
    };
