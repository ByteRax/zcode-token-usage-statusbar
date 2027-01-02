/* src/overlay/05-resmon-theme.js —— 资源中心「主题」页签的数据面（v852；Theme 2.1 改按实例采样，IF-v1 §3.3）。动态主题包跑在
 * 隔离世界（world 1010）里，它自带的只读诊断钩子（__raxThemeDiag／__raxSceneStats）主世界读不到：本分片在「主题」页签打开期间，
 * 搭 Tooltip 既有
 * 的 1 秒心跳向主进程发 theme-diag { instances: [活跃实例白名单] }（主进程在隔离世界按实例读，旧包回退旧键并标 source），
 * 派生帧率／场景耗时／积雪上传速率并给 Tooltip 出视图模型。三包各一行（rows）；连续样本只在同实例同代求差，首样／缺样／
 * 计数回绕／暂停该行派生量归未知；页签不在前台、浮层关闭、原生主题、会话已失败、文档隐藏时零请求；自身不带周期定时器
 * （只有单次请求的超时看门狗）。不翻 __raxSnowDebug：帧时明细只在调试模式暴露，监控不改被测对象。 */
  var ZU_RC_THEME_POLL_MS = 1000;      /* 采样节拍（主进程取件本身 1 秒一拍，实际约 0.5–1Hz） */
  var ZU_RC_THEME_FAIL_MS = 5000;      /* 连续失败两次后的重试节拍：主进程还没热换到认 theme-diag 的那代时不每秒空打 */
  var ZU_RC_THEME_TIMEOUT_MS = 8000;   /* 单次请求超时：超时按失败计，不让页签一直停在「读取中」 */
  var ZU_RC_THEME_MIN_GAP_MS = 250;    /* 相邻两拍的最小间隔：定时器被节流后连发时两拍只隔几毫秒，差分出的帧率／速率是假象（内置浏览器后台标签页实测 70fps／280 次/s）——这种拍只留原始样本 */
  var ZU_RC_THEME_S = null;            /* 采样会话（null＝没在采样：页签不在前台或浮层已关） */
  var ZU_RC_THEME_MAX_GAP_MS = 3000;   /* 两拍差分的最大间隔：超过它（失败退避恢复、长暂停后首拍）的差分是无意义旧数据——只重建基线，派生量显示「—」 */
  var ZU_RC_THEME_MAX_INSTANCES = 8;   /* 单次请求的实例条目上限（IF §3.2：≤8 项） */
  /* R2 W1-A05（IF-R2.0 §5）：自持文档隐藏门——不依赖兄弟分片的 zuRcTipDocHidden（缺席／旧代同窗也自门）；
   * 多窗口语义＝每个窗口读自己的 document：各自停、各自恢复（最后一个后台实例不承担他窗的周期同步）。 */
  function zuRcThemeDocHidden() {
    try { return typeof document !== "undefined" && !!document && (document.hidden === true || document.visibilityState === "hidden"); } catch (e) { return false; }
  }
  function zuRcThemeEnter() {
    if (ZU_RC_THEME_S) return;
    ZU_RC_THEME_S = { inflight: false, seq: 0, dog: 0, fails: 0, lastAt: 0, diag: null, err: null, fps: null, cost: null, upRate: null, upBytes: null, rows: {}, wl: [] };
    if (typeof document !== "undefined" && document.addEventListener) document.addEventListener("visibilitychange", zuRcThemeVisibility);
    zuRcThemeTick();
  }
  function zuRcThemeLeave() {
    var s = ZU_RC_THEME_S;
    if (!s) return;
    if (typeof document !== "undefined" && document.removeEventListener) document.removeEventListener("visibilitychange", zuRcThemeVisibility);
    ZU_RC_THEME_S = null;   /* 会话对象整体作废：在途回执按身份丢弃（ZU_RC_THEME_S !== s） */
    if (s.dog) { try { clearTimeout(s.dog); } catch (e) { } }
  }
  function zuRcThemeVisibility() {
    var s = ZU_RC_THEME_S;
    if (!s) return;
    /* 隐藏判定自持（IF-R2.0 §5）：兄弟助手缺席时读自身文档；可见沿不动作（心跳恢复续采） */
    var hidden = (typeof zuRcTipDocHidden === "function" && zuRcTipDocHidden()) || zuRcThemeDocHidden();
    if (!hidden) return;
    if (s.dog) clearTimeout(s.dog);
    s.seq++;
    s.inflight = false;
    s.dog = s.lastAt = 0;
    zuRcThemeResetSample(s);
  }
  function zuRcThemeResetSample(s) {
    s.diag = s.fps = s.cost = s.upRate = s.upBytes = s.err = null;
    s.fails = 0;
    s.rows = {};   /* 每实例一行（Theme 2.1）：白名单／代际变了整表重置，首样重建基线 */
  }
  function zuRcThemeIds(snap) {
    if (typeof zuThemeActiveIds === "function") return zuThemeActiveIds(snap);
    return snap && Array.isArray(snap.activeThemeIds) ? snap.activeThemeIds : [];
  }
  function zuRcThemeLock(snap, id) {
    if (typeof zuThemeLockOf === "function") return zuThemeLockOf(snap, id);
    return snap && snap.locks && Object.prototype.hasOwnProperty.call(snap.locks, id) ? snap.locks[id] : null;
  }
  /* 活跃实例白名单（IF §3.3）：session.status().instances 里 mode ∈ live|trial，且 live 的 themeId 在 activeSet 内。
   * themeId 缺席的实例不进白名单（A10 F3）：主进程 theme-diag 批量请求是 { instance, themeId } 精确键集
   * （domain-theme diagInstancesReq 的 xk+tidOk），单键条目或缺 themeId 会被整单 invalid_request——
   * 渲染端保证发出的每个条目两键齐全。每项 { instance, themeId, mode }，至多 8 项。 */
  function zuRcThemeWhitelist(sess, snap) {
    var list = sess && Array.isArray(sess.instances) ? sess.instances : [];
    var activeSet = zuRcThemeIds(snap), out = [], i, r;
    for (i = 0; i < list.length && out.length < ZU_RC_THEME_MAX_INSTANCES; i++) {
      r = list[i];
      if (!r || typeof r.id !== "string" || !r.id || (r.mode !== "live" && r.mode !== "trial")) continue;
      if (typeof r.themeId !== "string" || !r.themeId) continue;
      if (r.mode === "live" && activeSet.indexOf(r.themeId) < 0) continue;
      out.push({ instance: r.id, themeId: r.themeId, mode: r.mode });
    }
    return out;
  }
  function zuRcThemeIdentity(snap, sess) {
    var ids = zuRcThemeIds(snap).slice().sort();
    var locks = ids.map(function (id) { var l = zuRcThemeLock(snap, id); return [id, l && l.digest]; });
    var wl = zuRcThemeWhitelist(sess, snap).map(function (w) { return [w.instance, w.themeId, w.mode]; });
    return JSON.stringify([ids, locks, wl]);
  }
  function zuRcThemeSessionStatus() {
    return typeof zuThemeSession !== "undefined" && zuThemeSession ? zuThemeSession.status() : null;
  }
  function zuRcThemeSampleInstance(sess, diag, snap) {
    var list = sess && sess.instances;
    var activeSet = zuRcThemeIds(snap);
    return list && list.find(function (r) {
      return r && r.id === diag.instance && (r.mode === "trial" ||
        (r.mode === "live" && (!r.themeId || activeSet.indexOf(r.themeId) >= 0)));
    });
  }
  /* 心跳拍（Tooltip 的 1 秒年龄心跳在文档可见时调用）：单飞、按节拍、不满足前提就空过。 */
  function zuRcThemeTick() {
    var s = ZU_RC_THEME_S, snap = null, sess = null, seq, wl;
    if (!s || s.inflight) return;
    if (typeof zuThemeClient === "undefined" || !zuThemeClient || (typeof stale === "function" && stale())) return;
    /* 规则 21：文档隐藏时不发。心跳本就只在可见时调，这里再挡一道——经 API 在隐藏期进页签时首拍也不发（切回可见后由心跳续上）。
     * R2：自持门读本窗口 document（IF-R2.0 §5），兄弟分片助手缺席时同样硬停。 */
    if (typeof zuRcTipDocHidden === "function" && zuRcTipDocHidden()) return;
    if (zuRcThemeDocHidden()) return;
    if (s.lastAt && Date.now() - s.lastAt < (s.fails >= 2 ? ZU_RC_THEME_FAIL_MS : ZU_RC_THEME_POLL_MS)) return;
    try { snap = zuThemeClient.snapshot(); sess = zuRcThemeSessionStatus(); } catch (e) { return; }
    /* 原生主题与已失败的会话：隔离世界里没有在跑的包，不发请求（原生用户全程零读取） */
    if (!snap || !zuRcThemeIds(snap).length || (sess && sess.state === "failed")) { s.lastAt = Date.now(); return; }
    s.lastAt = Date.now();
    wl = zuRcThemeWhitelist(sess, snap);
    /* A10 F7：会话状态不可用（zuThemeSession 缺席／status() 抛错，sess 为 null）时回退旧形状 {} 请求，
     * 走旧单入口回执路径（zuRcThemeAcceptOne）——白名单为空的 instances:[] 会让页签从「单入口数据」退化成 loading。 */
    var legacyReq = !sess;
    var identity = zuRcThemeIdentity(snap, sess);
    if (identity !== s.identity || (sess && s.diag && s.diag.instance && !zuRcThemeSampleInstance(sess, s.diag, snap))) zuRcThemeResetSample(s);
    s.identity = identity;
    s.wl = wl;
    s.inflight = true;
    seq = ++s.seq;
    s.dog = setTimeout(function () {
      if (ZU_RC_THEME_S !== s || !s.inflight || s.seq !== seq) return;
      s.inflight = false;
      s.dog = 0;
      zuRcThemeFail(s, "timeout");
    }, ZU_RC_THEME_TIMEOUT_MS);
    try {
      zuThemeClient.request("theme-diag", legacyReq ? {} : { instances: wl.map(function (w) { return { instance: w.instance, themeId: w.themeId }; }) }, function (result) {
        if (ZU_RC_THEME_S !== s || !s.inflight || s.seq !== seq) return;   /* 已离开页签，或超时之后才到的迟到回执：丢弃 */
        s.inflight = false;
        if (s.dog) { try { clearTimeout(s.dog); } catch (e) { } s.dog = 0; }
        var currentSnap, currentSess;
        try { currentSnap = zuThemeClient.snapshot(); currentSess = zuRcThemeSessionStatus(); } catch (e) { return; }
        if (zuRcThemeIdentity(currentSnap, currentSess) !== identity || (currentSess && currentSess.state === "failed")) return;
        if (!result || !result.ok) { zuRcThemeFail(s, (result && result.error) || "unavailable"); return; }
        if (result.diags && typeof result.diags === "object" && !Array.isArray(result.diags)) { zuRcThemeAcceptBatch(s, result.diags, result.errors); return; }
        var d = result.diag;   /* 旧主进程（只认单入口那代）：样本按 diag.instance 归行 */
        if (!d) { zuRcThemeFail(s, "unavailable"); return; }
        /* 会话状态可用时才做实例准入门；A10 F7 回退路径（currentSess 为 null）没法核对就放行，同旧准入的宽容 */
        if ((d.theme || d.scene) && currentSess && !zuRcThemeSampleInstance(currentSess, d, currentSnap)) return;
        zuRcThemeAcceptOne(s, d);
      });
    } catch (e) { s.inflight = false; if (s.dog) { try { clearTimeout(s.dog); } catch (e2) { } s.dog = 0; } zuRcThemeFail(s, "unavailable"); }
  }
  function zuRcThemeRate(prev, next, sec) {
    return typeof prev === "number" && typeof next === "number" && next >= prev ? (next - prev) / sec : null;
  }
  function zuRcThemeRowFor(s, id) {
    var wl = s.wl || [], i, w, row;
    for (i = 0; i < wl.length; i++) if (wl[i].instance === id) break;
    if (i >= wl.length) return null;
    w = wl[i];
    row = s.rows[id];
    if (!row) row = s.rows[id] = { instance: id, themeId: w.themeId, mode: w.mode, source: null, fps: null, cost: null, upRate: null, upBytes: null, paused: false, err: null, last: null };
    row.themeId = w.themeId;
    row.mode = w.mode;
    return row;
  }
  function zuRcThemeRowReset(row) { row.fps = row.cost = row.upRate = row.upBytes = null; row.paused = false; row.last = null; }
  /* 场景计数取数兼容两代形状：旧单入口嵌套 d.scene{frames,costMs,pileUploads…}；按实例登记行是扁平字段（IF §3.1）。 */
  function zuRcThemeSceneOf(d) {
    return d && typeof d.scene === "object" && d.scene !== null && !Array.isArray(d.scene) ? d.scene : d;
  }
  /* 单行样本落地（每行逻辑同旧单入口）：帧率／速率只在「同一实例、帧计数前进」的相邻两拍间算——首样／缺场景计数／
   * 计数回绕／暂停（帧计数不动）该行派生量一律归未知（IF §3.3 显示「—」）；两拍贴得太近差分是假象，只换原始样本、
   * 派生量沿用上一拍；场景耗时是包外露的最近一帧抽样，滑动平均压抖动，只在有新帧的拍上更新。 */
  function zuRcThemeAcceptRow(row, d) {
    var sc = zuRcThemeSceneOf(d), ps = row.last ? zuRcThemeSceneOf(row.last) : null, sec;
    if (sc && ps && typeof sc.frames === "number" && typeof ps.frames === "number" &&
        typeof d.t === "number" && typeof row.last.t === "number") {
      sec = (d.t - row.last.t) / 1000;
      if (sec > 0 && sec < ZU_RC_THEME_MIN_GAP_MS / 1000) { row.last = d; return; }
      if (sec > 0 && sec <= ZU_RC_THEME_MAX_GAP_MS / 1000 && sc.frames >= ps.frames && sc.frames > ps.frames) {
        row.fps = Math.max(0, Math.min(240, (sc.frames - ps.frames) / sec));
        row.paused = false;
        row.upRate = zuRcThemeRate(ps.pileUploads, sc.pileUploads, sec);
        row.upBytes = zuRcThemeRate(ps.pileUploadBytes, sc.pileUploadBytes, sec);
        if (typeof sc.costMs === "number") row.cost = row.cost === null ? sc.costMs : row.cost + (sc.costMs - row.cost) * 0.35;
      } else {
        /* 两拍都是有效样本而帧计数不动＝已暂停（页签仍显示「已暂停」，派生量按 IF §3.3 归未知）；首样／回绕／超间隔不是暂停 */
        row.paused = sec > 0 && sec <= ZU_RC_THEME_MAX_GAP_MS / 1000 && sc.frames === ps.frames;
        row.fps = row.cost = row.upRate = row.upBytes = null;
      }
    } else { row.paused = false; row.fps = row.cost = row.upRate = row.upBytes = null; }
    row.last = d;
  }
  /* batch 回执（新主进程，IF §3.2）：diags 每实例一行；缺席或 errors 里挂名的实例按缺样处理（该行派生量归未知并
   * 挂 err，下一次样本重建基线），别的行不受牵连。transport 失败（ok:false／超时／抛错）不动任何行。 */
  function zuRcThemeAcceptBatch(s, diags, errors) {
    var wl = s.wl || [], i, w, row, d, e;
    s.fails = 0;
    s.err = null;
    for (i = 0; i < wl.length; i++) {
      w = wl[i];
      row = zuRcThemeRowFor(s, w.instance);
      if (!row) continue;
      d = Object.prototype.hasOwnProperty.call(diags, w.instance) && diags[w.instance] && typeof diags[w.instance] === "object" && !Array.isArray(diags[w.instance]) ? diags[w.instance] : null;
      e = errors && errors[w.instance] !== undefined && errors[w.instance] !== null ? String(errors[w.instance]) : null;
      if (d) {
        row.source = typeof d.source === "string" ? d.source : null;
        row.err = e;
        zuRcThemeAcceptRow(row, d);
      } else {
        row.source = null;
        row.err = e || "unavailable";
        zuRcThemeRowReset(row);
      }
    }
    zuRcThemeFeedLegacyView(s, zuRcThemeDefaultRow(s));
    zuRcThemeNotify();
  }
  /* 旧单入口回执：样本归到 diag.instance 的行（单入口不给实例归属时落主行，保住 idle／零资源快照语义）；
   * legacy 字段跟随这份样本（旧语义：页签主行显示单入口最后激活者）。
   * A10 F7：白名单为空（会话状态不可用的 {} 回退路径）没有主行可落——按样本自带 instance 建临时行，
   * 让帧率差分与 legacy 字段照常工作；样本连 instance 都没有时落哑行保住 idle 语义。 */
  function zuRcThemeAcceptOne(s, d) {
    var row = d && d.instance ? zuRcThemeRowFor(s, d.instance) : null;
    if (!row) row = zuRcThemeDefaultRow(s);
    if (!row) {
      var adhoc = d && typeof d.instance === "string" && d.instance ? d.instance : "legacy";
      row = s.rows[adhoc] || (s.rows[adhoc] = { instance: adhoc, themeId: null, mode: null, source: null, fps: null, cost: null, upRate: null, upBytes: null, err: null, last: null });
    }
    s.fails = 0;
    s.err = null;
    row.source = "legacy";
    row.err = null;
    zuRcThemeAcceptRow(row, d);
    zuRcThemeFeedLegacyView(s, row);
    zuRcThemeNotify();
  }
  /* 主行：白名单里第一个 live 实例的行，没有 live（只剩 trial）取第一行——旧字段的展示口径。 */
  function zuRcThemeDefaultRow(s) {
    var wl = s.wl || [], i = 0, row;
    while (i < wl.length && wl[i].mode !== "live") i++;
    if (i >= wl.length) i = 0;
    return wl.length ? zuRcThemeRowFor(s, wl[i].instance) : null;
  }
  function zuRcThemeFeedLegacyView(s, row) {
    if (!row) return;
    s.diag = row.last;
    s.paused = row.paused;
    s.fps = row.fps;
    s.cost = row.cost;
    s.upRate = row.upRate;
    s.upBytes = row.upBytes;
  }
  function zuRcThemeFail(s, err) {
    s.fails++;
    s.err = String(err || "unavailable");
    zuRcThemeNotify();
  }
  function zuRcThemeNotify() {
    try { if (typeof zuRcTipRefresh === "function") zuRcTipRefresh(); } catch (e) { }
  }
  function zuRcThemeLiveId(sess) {
    var list = sess && sess.instances, i;
    if (!list) return null;
    for (i = 0; i < list.length; i++) if (list[i] && list[i].mode === "live") return list[i].id;
    return null;
  }
  /* 视图模型 rows（Tooltip 渲染只读这里；Theme 2.1 A08 接线）：白名单每实例一行，未采样到的行是全 null 占位——
   * 形状恒为 { instance, themeId, mode, source, fps, cost, upRate, upBytes, err }。 */
  function zuRcThemeRows(s) {
    var wl = s && s.wl || [], out = [], i, w, row;
    for (i = 0; i < wl.length; i++) {
      w = wl[i];
      row = s.rows && s.rows[w.instance];
      out.push(row ? { instance: row.instance, themeId: row.themeId, mode: row.mode, source: row.source, fps: row.fps, cost: row.cost, upRate: row.upRate, upBytes: row.upBytes, paused: row.paused, err: row.err }
        : { instance: w.instance, themeId: w.themeId, mode: w.mode, source: null, fps: null, cost: null, upRate: null, upBytes: null, paused: false, err: null });
    }
    return out;
  }
  /* 视图模型（Tooltip 渲染只读这里）。kind：unavailable＝主题域没起（宿主或主进程不支持动态主题）；loading＝配置未就绪，
   * 或还没有样本；native＝原生主题（零请求）；failed＝会话出错（包已不在跑）；error＝一次都没读到；idle＝配置说有主题、
   * 隔离世界里却没有包钩子；ok＝有样本（err 非空时是「上一样本＋失败提示」）。rows：每实例一行（Theme 2.1）。 */
  function zuRcThemeView() {
    var out = { kind: "unavailable", snap: null, sess: null, s: null, live: null, rows: [] };
    if (typeof zuThemeClient === "undefined" || !zuThemeClient) return out;
    try { out.snap = zuThemeClient.snapshot(); } catch (e) { out.snap = null; }
    if (typeof zuThemeSession !== "undefined" && zuThemeSession) { try { out.sess = zuThemeSession.status(); } catch (e) { } }
    if (!out.snap) { out.kind = "loading"; return out; }
    if (!zuRcThemeIds(out.snap).length) { out.kind = "native"; return out; }
    if (out.sess && out.sess.state === "failed") { out.kind = "failed"; return out; }
    if (!ZU_RC_THEME_S || ZU_RC_THEME_S.identity !== zuRcThemeIdentity(out.snap, out.sess)) { out.kind = "loading"; return out; }
    out.s = ZU_RC_THEME_S;
    out.rows = zuRcThemeRows(ZU_RC_THEME_S);
    if (!out.s.diag) { out.kind = out.s.err ? "error" : "loading"; return out; }
    if (!out.s.diag.theme && !out.s.diag.scene) { out.kind = "idle"; return out; }
    out.instance = zuRcThemeSampleInstance(out.sess, out.s.diag, out.snap);
    /* A10 F7：会话状态不可用（sess 为 null）时没法核对样本实例归属——回退旧口径放行（单入口样本可信），
     * 不让页签从「单入口数据」退化成 loading；会话在而实例核对不上仍按旧规则归 loading。 */
    if (out.sess && !out.instance) { out.kind = "loading"; return out; }
    out.kind = "ok";
    out.live = zuRcThemeLiveId(out.sess);
    return out;
  }
