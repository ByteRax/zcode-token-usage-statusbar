  /* ---------- RaxBox Performance 2.0 · P3 固定任务面板（trace）核心投影 ----------
   * 纯逻辑：域回执分类、KPI 六桶条、路径行、跨度树、瀑布几何、span 详情、实时行映射。
   * 不碰 DOM、不发请求、不起定时器——输入由 UI 分片装好（perf-trace 域回执 / ZUsagePerfProjection
   * 分支）。wire 形状按 p3/interface-freeze.md §2 消费：data.kpi／data.path 是 P3 增量键，旧主进程
   * 或降级信封缺键时按各自「没有」的布局如实呈现，不崩、不补 0、不假全量。
   * 口径铁律：瀑布横条一律真实时间尺度（x=(start−窗口起点)/窗口跨度），禁止按事件序号伪造等时距；
   * end 为 null（进行中／未落库）不补墙钟右缘，画开口标记；degraded 路径不造边、不写「阻塞」
   * （slow_branch 只说「最后完成」）。ES5，与 05-event-reducer-core.js 同风格。 */
  var ZU_TRACE_ROW_CAP = 240;   // 面板侧瀑布行数上限（T19 面板侧：可见 DOM 有界，其余提示去扩展视图看）
  var ZU_TRACE_LIVE_MAX = 8;    // 实时活动条最多行数（投影分支的跨度本就有界，这里再收一道）
  /* 类别字典：trace 跨度的 category 与实时投影的 activity 各有一套名字，颜色共用同一张语义色表
   * （色只是第二通道，文字都在）。 */
  var ZU_TRACE_CAT = {
    generation: ["生成", "generation"], waiting: ["等待", "waiting"], tool: ["工具", "tool"],
    agent: ["子代理", "agent"], turn: ["轮", "turn"], thinking: ["思考", "thinking"],
    approval: ["等待审批", "approval"], other: ["其他", "other"], unknown: ["未知", "unknown"],
    overlap: ["重叠", "overlap"],
    /* tool_class 的展示标签（与 HUD 的 ZU_HUD_TOOL_CLASS_LABEL 同一张语义表，类别不露工具名） */
    terminal: ["终端", "terminal"], file: ["文件", "file"], search: ["搜索", "search"], skill: ["技能", "skill"]
  };
  var ZU_TRACE_CAT_COLOR = { generation: "success", waiting: "warning", tool: "purple", agent: "info",
    turn: "info", thinking: "info", approval: "warning", other: "faint", unknown: "faint" };
  var ZU_TRACE_STATUS = { completed: ["完成", "completed"], error: ["失败", "error"],
    cancelled: ["已取消", "cancelled"], running: ["进行中", "running"] };
  var ZU_TRACE_PATH_REASON = { cycle: "路径有环，不推断先后", dangling: "存在悬空边，不推断先后",
    cross_clock: "父子时钟差过大，不判先后", unknown_edge: "存在来源不明的边" };

  function zuTraceIsNum(v) { return typeof v === "number" && isFinite(v); }
  function zuTracePos(v) { return zuTraceIsNum(v) && v > 0 ? v : 0; }
  function zuTraceClock(ms) {
    if (!zuTracePos(ms)) return "";
    var d = new Date(ms), p = function (n) { return (n < 10 ? "0" : "") + n; };
    return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }
  /* 时长：一分钟内一位小数（与 HUD 的 zuHudDur 同一格式），以上交给统一格式器；拿不到就空串。 */
  function zuTraceDur(ms, time) { return zuTracePos(ms) ? (ms < 60000 ? (ms / 1000).toFixed(1) + "s" : (time(ms) || "")) : ""; }
  function zuTraceCatLabel(key) { var c = ZU_TRACE_CAT[key]; return c ? L(c[0], c[1]) : L("未知", "unknown"); }
  function zuTraceCatColor(key) { return ZU_TRACE_CAT_COLOR[key] || "faint"; }

  /* 域回执分类（与 HUD 请求级明细的回包分类同形）：只有 ok===true 且信封 v:1、ok:true 且 data 是
   * 对象才算 ready；其余各降级态都带机器可读 reason，UI 按它给如实文案。迟到/换代的回包由 UI 分片
   * 按代际丢弃后才进这里。 */
  function zuTraceReplyView(reply) {
    if (!reply || typeof reply !== "object") return { state: "error", reason: "bad_reply", data: null, nextCursor: "" };
    var perf = reply.perf;
    if (reply.ok === true && perf && perf.v === 1 && perf.ok === true && perf.data && typeof perf.data === "object") {
      return { state: "ready", reason: "", data: perf.data, nextCursor: typeof perf.next_cursor === "string" ? perf.next_cursor : "" };
    }
    if (reply.ok === true && perf && perf.v === 1 && perf.ok === false) {
      return { state: "unsupported", reason: String((perf.error && perf.error.code) || "unsupported"), data: null, nextCursor: "" };
    }
    if (reply.ok === false && reply.status === "unavailable") {
      return { state: "unavailable", reason: String(reply.reason || "restart_required"), data: null, nextCursor: "" };
    }
    if (typeof reply.error === "string") {
      return { state: "unavailable", reason: /unknown action/.test(reply.error) ? "unknown_action" : "error", data: null, nextCursor: "" };
    }
    return { state: "error", reason: "bad_reply", data: null, nextCursor: "" };
  }
  /* 降级态的如实文案（kpi/path 缺键不是降级：那是形状增量的兼容，由各自模型兜）。 */
  function zuTraceStateText(view) {
    var r = view ? view.reason : "";
    if (!view || view.state === "none" || view.state === "loading") return L("读取执行追踪…", "Loading trace…");
    if (view.state === "unavailable") {
      if (r === "restart_required" || r === "unknown_action") return L("执行追踪要等主进程载入性能域（完全退出并重启 ZCode 后可用）", "Trace needs the performance domain in the main process (fully restart ZCode)");
      if (r === "remote_scope") return L("远端会话不提供执行追踪", "Trace is unavailable for remote sessions");
      return L("执行追踪暂不可用", "Trace is unavailable right now");
    }
    if (view.state === "unsupported") return L("当前宿主不提供执行追踪", "This host does not provide trace");
    if (r === "timeout") return L("回执超时，执行追踪暂不可用", "Trace reply timed out");
    return L("执行追踪回执格式不符", "Trace reply has an unexpected shape");
  }
  /* 查询体（specs/raxbox-performance.md §6）：有轮 id 就查那一轮（最近/进行中轮），没有退回整个
   * 会话的小页；include_kpi 按 P3 冻结进选项（KPI 不分页，每页都带）。 */
  function zuTraceQueryFor(sid, turnId, limit) {
    var q = { schema_version: 1,
      scope: turnId ? { kind: "turn", session_id: String(sid || ""), turn_id: String(turnId) }
                    : { kind: "session", session_id: String(sid || "") },
      limit: zuTracePos(limit) ? Math.floor(limit) : 200,
      include_kpi: true };
    return q;
  }

  /* KPI 六桶条：buckets 六键互斥、覆盖完整时之和＝wall_ms；coverage partial 时可小于（差值＝未
   * 覆盖，如实标注）。缺整个 kpi → null（UI 给「未返回 KPI」的布局）；缺个别键 → 只画有值的桶
   * （和 HUD 的耗时构成同一手法：缺不是 0，是不画）。 */
  function zuTraceKpiModel(kpi, time) {
    if (!kpi || typeof kpi !== "object") return null;
    var defs = [["gen", "gen_ms", "success", "generation"], ["wait", "wait_ms", "warning", "waiting"], ["tool", "tool_ms", "purple", "tool"],
      ["other", "other_ms", "faint", "other"], ["overlap", "overlap_ms", "info", "overlap"], ["unknown", "unknown_ms", "faint", "unknown"]];
    var b = kpi.buckets && typeof kpi.buckets === "object" ? kpi.buckets : kpi;   // 冻结 §2 的形状是 buckets 嵌套；平铺键作旧信封兜底
    var segs = [], total = 0, i;
    for (i = 0; i < defs.length; i++) {
      var ms = zuTracePos(b[defs[i][1]]);
      if (ms > 0) { segs.push({ key: defs[i][0], ms: ms, color: defs[i][2], label: zuTraceCatLabel(defs[i][3]), text: zuTraceDur(ms, time) || "—" }); total += ms; }
    }
    if (!(total > 0)) return null;
    for (i = 0; i < segs.length; i++) segs[i].pct = Math.round(segs[i].ms / total * 10000) / 100;
    var wall = zuTracePos(kpi.wall_ms), working = zuTracePos(kpi.working_ms), active = zuTracePos(kpi.active_ms);
    var partial = kpi.coverage !== "complete" || (wall > 0 && total < wall);
    return { segs: segs, total: total, wall: wall, working: working, active: active,
      peak: zuTracePos(kpi.peak), partial: partial,
      underWall: wall > 0 && total < wall ? wall - total : 0 };
  }
  /* 路径行：proven 才有关键路径与阻塞贡献；degraded 只说原因与「最后完成的轮」，不写「阻塞」。 */
  function zuTracePathModel(path, time) {
    if (!path || typeof path !== "object") return null;
    var nodes = Array.isArray(path.nodes) ? path.nodes : [], i, set = {};
    for (i = 0; i < nodes.length; i++) if (nodes[i] != null) set[String(nodes[i])] = 1;
    if (path.status === "proven") {
      var block = zuTracePos(path.blocking_ms);
      return { degraded: false, text: L("关键路径 ", "Critical path ") + nodes.length + L(" 段", " span(s)") +
        (block ? L(" · 不重叠阻塞贡献 ", " · non-overlap blocking ") + (zuTraceDur(block, time) || "—") : ""),
        nodes: set };
    }
    var text = ZU_TRACE_PATH_REASON[path.reason] || L("路径证据不足，不推断先后", "Path evidence is insufficient; ordering is not inferred");
    if (path.slow_branch_turn_id != null && path.slow_branch_turn_id !== "") {
      text += L(" · 最后完成：", " · finished last: ") + String(path.slow_branch_turn_id);
    }
    return { degraded: true, text: text, nodes: set };
  }
  function zuTraceSpansOf(data) { return data && Array.isArray(data.spans) ? data.spans : []; }
  /* 窗口：优先信封回写的 data.window（首页钉住的口径），缺了退回跨度本身的最早开始～最晚结束；
   * 都拿不到 → null（几何层就不画横条，只给文字）。 */
  function zuTraceWindowOf(data, spans) {
    var w = data && data.window && typeof data.window === "object" ? data.window : null;
    var from = w && zuTracePos(w.since_ms) ? w.since_ms : null, until = w && zuTracePos(w.until_ms) ? w.until_ms : null;
    var i, lo = Infinity, hi = -Infinity;
    for (i = 0; i < spans.length; i++) {
      var s = spans[i], ts = zuTraceTs(s && s.start), te = s ? zuTraceTs(s.end) : null;
      if (ts != null) { if (ts < lo) lo = ts; if (ts > hi) hi = ts; }
      if (te != null && te > hi) hi = te;
    }
    if (from == null && lo !== Infinity) from = lo;
    if (until == null && hi !== -Infinity) until = hi;
    if (from == null || until == null || !(until > from)) return null;
    return { from: from, until: until, span: until - from };
  }
  /* 排序稳定键 (start, id)，start 为 null 的排最后（与查询层一致，树内每层都按它排）。 */
  function zuTraceSpanCompare(a, b) {
    var an = a ? zuTraceTs(a.start) : null, bn = b ? zuTraceTs(b.start) : null;
    if (!an && !bn) return String((a && a.id) || "") < String((b && b.id) || "") ? -1 : String((a && a.id) || "") > String((b && b.id) || "") ? 1 : 0;
    if (!an) return 1;
    if (!bn) return -1;
    if (a.start !== b.start) return a.start - b.start;
    return String(a.id || "") < String(b.id || "") ? -1 : String(a.id || "") > String(b.id || "") ? 1 : 0;
  }
  /* 跨度树：parent_id 挂靠；父缺失/成环的挂到根（孤儿不丢，如实呈现）。返回展开序的行
   * （容器在前、子随后），depth 给缩进。输入不修改。 */
  function zuTraceTree(spans) {
    var list = Array.isArray(spans) ? spans : [], nodes = {}, roots = [], i;
    for (i = 0; i < list.length; i++) {
      var s = list[i];
      if (!s || typeof s !== "object") continue;
      nodes[s.id != null ? String(s.id) : "#idx" + i] = { span: s, children: [] };
    }
    for (i = 0; i < list.length; i++) {
      var s2 = list[i];
      if (!s2 || typeof s2 !== "object") continue;
      var me = nodes[s2.id != null ? String(s2.id) : "#idx" + i];
      var pid = s2.parent_id == null ? "" : String(s2.parent_id);
      var parent = pid && Object.prototype.hasOwnProperty.call(nodes, pid) ? nodes[pid] : null;
      if (parent && parent !== me) parent.children.push(me);
      else roots.push(me);
    }
    var rows = [];
    function walk(node, depth) {
      rows.push({ span: node.span, depth: depth });
      node.children.sort(function (x, y) { return zuTraceSpanCompare(x.span, y.span); });
      for (var j = 0; j < node.children.length; j++) walk(node.children[j], depth + 1);
    }
    roots.sort(function (x, y) { return zuTraceSpanCompare(x.span, y.span); });
    for (i = 0; i < roots.length; i++) walk(roots[i], 0);
    return rows;
  }
  /* 折叠后的可见行：容器折叠时只留容器行、跳过整棵子树（行数有界由 UI 分片在渲染前裁）。 */
  function zuTraceVisibleRows(rows, collapsed) {
    var hideBelow = null, out = [], i;   // null＝不隐藏；0 是合法深度，不能当 falsy 用
    for (i = 0; i < rows.length; i++) {
      var r = rows[i], id = r.span && r.span.id != null ? String(r.span.id) : "";
      if (hideBelow != null && r.depth > hideBelow) continue;
      hideBelow = null;
      out.push(r);
      if (collapsed && id && collapsed[id] && (r.span.kind === "turn" || r.span.kind === "agent")) hideBelow = r.depth;
    }
    return out;
  }
  /* 时间戳判据：非负有限数即可（0 是合法时刻，缺是 null）——与 zuTracePos（用于时长类）分开。 */
  function zuTraceTs(v) { return zuTraceIsNum(v) && v >= 0 ? v : null; }
  /* 瀑布几何：真实时间尺度。start 缺失 → x=null（不画条，行内只给文字）；end 缺失 → 开口标记
   * （不补墙钟右缘）；越窗按窗口裁剪（服务端 clipped 的可视化对应）。 */
  function zuTraceGeom(span, win) {
    if (!win || !(win.span > 0)) return { x: null, w: 0, open: false, clipped: false };
    var s = zuTraceTs(span && span.start);
    var e = span ? zuTraceTs(span.end) : null;
    if (s == null) return { x: null, w: 0, open: e == null, clipped: false };
    var x = (s - win.from) / win.span * 100;
    var w = e == null ? 0 : (Math.min(e, win.until) - Math.max(s, win.from)) / win.span * 100;
    var clipped = !!span.clipped || s < win.from || (e != null && e > win.until);
    if (x < 0) x = 0;
    if (x > 100) x = 100;
    if (!(w > 0)) w = 0;
    if (x + w > 100) w = 100 - x;
    return { x: Math.round(x * 100) / 100, w: Math.round(w * 100) / 100, open: e == null, clipped: clipped };
  }
  /* 单 span 详情（类别/起止/时长/状态/tool_class/accuracy）：缺值一律「—」，不补 0。 */
  function zuTraceSpanDetail(span, time) {
    if (!span || typeof span !== "object") return null;
    var dur = span.start != null && span.end != null && zuTracePos(span.end) && zuTracePos(span.start) ? span.end - span.start : 0;
    var st = ZU_TRACE_STATUS[span.status];
    var req = span.request && typeof span.request === "object" ? span.request : null;
    var rows = [
      [L("类别", "Category"), zuTraceCatLabel(span.category) + (span.kind && span.kind !== span.category ? L("（", " (") + span.kind + L("）", ")") : "")],
      [L("状态", "Status"), st ? L(st[0], st[1]) : "—"],
      [L("开始", "Started"), zuTraceClock(span.start) || "—"],
      [L("结束", "Ended"), zuTraceClock(span.end) || (span.end == null ? L("进行中", "running") : "—")],
      [L("时长", "Duration"), dur > 0 ? (zuTraceDur(dur, time) || "—") : "—"]
    ];
    if (span.tool_class) rows.push([L("工具类别", "Tool class"), zuTraceCatLabel(span.tool_class)]);
    if (req) {
      if (req.accuracy) rows.push([L("口径", "Accuracy"), String(req.accuracy)]);
      if (req.method) rows.push([L("方法", "Method"), String(req.method)]);
      if (zuTracePos(req.tps)) rows.push([L("生成速度", "Speed"), req.tps.toFixed(1) + L(" t/s", " t/s")]);
    }
    if (span.child_session_id) rows.push([L("子会话", "Child session"), "…" + String(span.child_session_id).slice(-6)]);
    return rows;
  }
  /* 实时行（投影分支 → 与瀑布同一套行模型）：activity 映射类别色；end 为 null 的开跨度在行上标
   * 「进行中」；按 start 升序、至多 maxRows 行。窗口＝最早 start ～ max(now, 最晚 end)（真实时间
   * 尺度，与历史瀑布同一几何函数）。 */
  function zuTraceLiveRows(branch, now, maxRows) {
    if (!branch || !Array.isArray(branch.spans) || !branch.spans.length) return null;   // 空态一律 null（调用方以真值判定）
    var cap = zuTracePos(maxRows) || ZU_TRACE_LIVE_MAX, rows = [], i, lo = Infinity, hi = zuTracePos(now) ? now : 0;
    for (i = 0; i < branch.spans.length; i++) {
      var s = branch.spans[i], ts = s ? zuTraceTs(s.start) : null;
      if (ts == null) continue;
      var end = s ? zuTraceTs(s.end) : null;
      if (end != null && end > hi) hi = end;
      if (s.start < lo) lo = s.start;
      rows.push({ id: "live:" + s.activity + ":" + s.start, parent_id: null, kind: s.activity,
        category: s.activity, leaf: true, status: end == null ? "running" : "completed",
        start: s.start, end: end, live: true });
    }
    if (!rows.length || !(hi > lo)) return null;
    rows.sort(function (a, b) { return a.start - b.start; });
    return { win: { from: lo, until: hi, span: hi - lo }, rows: rows.slice(0, cap), total: rows.length };
  }
