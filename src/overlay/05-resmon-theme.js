/* src/overlay/05-resmon-theme.js —— 资源中心「主题」页签的数据面（v852）。动态主题包跑在隔离世界（world 1010）里，
 * 它自带的只读诊断钩子（__raxThemeDiag／__raxSceneStats）主世界读不到：本分片在「主题」页签打开期间，搭 Tooltip 既有
 * 的 1 秒心跳向主进程发 theme-diag（domain-theme.cjs 只读读一次现成钩子），派生帧率／场景耗时／积雪上传速率并给 Tooltip
 * 出视图模型。页签不在前台、浮层关闭、原生主题、会话已失败、文档隐藏时零请求；自身不带周期定时器（只有单次请求的超时
 * 看门狗）。不翻 __raxSnowDebug：帧时明细只在调试模式暴露，监控不改被测对象。 */
  var ZU_RC_THEME_POLL_MS = 1000;      /* 采样节拍（主进程取件本身 1 秒一拍，实际约 0.5–1Hz） */
  var ZU_RC_THEME_FAIL_MS = 5000;      /* 连续失败两次后的重试节拍：主进程还没热换到认 theme-diag 的那代时不每秒空打 */
  var ZU_RC_THEME_TIMEOUT_MS = 8000;   /* 单次请求超时：超时按失败计，不让页签一直停在「读取中」 */
  var ZU_RC_THEME_MIN_GAP_MS = 250;    /* 相邻两拍的最小间隔：定时器被节流后连发时两拍只隔几毫秒，差分出的帧率／速率是假象（内置浏览器后台标签页实测 70fps／280 次/s）——这种拍只留原始样本 */
  var ZU_RC_THEME_S = null;            /* 采样会话（null＝没在采样：页签不在前台或浮层已关） */
  var ZU_RC_THEME_MAX_GAP_MS = 3000;   /* 两拍差分的最大间隔：超过它（失败退避恢复、长暂停后首拍）的差分是无意义旧数据——只重建基线，派生量显示「—」 */
  function zuRcThemeEnter() {
    if (ZU_RC_THEME_S) return;
    ZU_RC_THEME_S = { inflight: false, seq: 0, dog: 0, fails: 0, lastAt: 0, diag: null, err: null, fps: null, cost: null, upRate: null, upBytes: null };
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
    if (!s || !zuRcTipDocHidden()) return;
    if (s.dog) clearTimeout(s.dog);
    s.seq++;
    s.inflight = false;
    s.dog = s.lastAt = 0;
    zuRcThemeResetSample(s);
  }
  function zuRcThemeResetSample(s) {
    s.diag = s.fps = s.cost = s.upRate = s.upBytes = s.err = null;
    s.fails = 0;
  }
  function zuRcThemeIds(snap) {
    if (typeof zuThemeActiveIds === "function") return zuThemeActiveIds(snap);
    return snap && Array.isArray(snap.activeThemeIds) ? snap.activeThemeIds : [];
  }
  function zuRcThemeLock(snap, id) {
    if (typeof zuThemeLockOf === "function") return zuThemeLockOf(snap, id);
    return snap && snap.locks && Object.prototype.hasOwnProperty.call(snap.locks, id) ? snap.locks[id] : null;
  }
  function zuRcThemeIdentity(snap, sess) {
    var ids = zuRcThemeIds(snap).slice().sort();
    var locks = ids.map(function (id) { var l = zuRcThemeLock(snap, id); return [id, l && l.digest]; });
    return JSON.stringify([ids, locks, zuRcThemeLiveId(sess)]);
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
    var s = ZU_RC_THEME_S, snap = null, sess = null, seq;
    if (!s || s.inflight) return;
    if (typeof zuThemeClient === "undefined" || !zuThemeClient || (typeof stale === "function" && stale())) return;
    /* 规则 21：文档隐藏时不发。心跳本就只在可见时调，这里再挡一道——经 API 在隐藏期进页签时首拍也不发（切回可见后由心跳续上） */
    if (typeof zuRcTipDocHidden === "function" && zuRcTipDocHidden()) return;
    if (s.lastAt && Date.now() - s.lastAt < (s.fails >= 2 ? ZU_RC_THEME_FAIL_MS : ZU_RC_THEME_POLL_MS)) return;
    try { snap = zuThemeClient.snapshot(); sess = zuRcThemeSessionStatus(); } catch (e) { return; }
    /* 原生主题与已失败的会话：隔离世界里没有在跑的包，不发请求（原生用户全程零读取） */
    if (!snap || !zuRcThemeIds(snap).length || (sess && sess.state === "failed")) { s.lastAt = Date.now(); return; }
    s.lastAt = Date.now();
    var identity = zuRcThemeIdentity(snap, sess);
    if (identity !== s.identity || (s.diag && s.diag.instance && !zuRcThemeSampleInstance(sess, s.diag, snap))) zuRcThemeResetSample(s);
    s.identity = identity;
    s.inflight = true;
    seq = ++s.seq;
    s.dog = setTimeout(function () {
      if (ZU_RC_THEME_S !== s || !s.inflight || s.seq !== seq) return;
      s.inflight = false;
      s.dog = 0;
      zuRcThemeFail(s, "timeout");
    }, ZU_RC_THEME_TIMEOUT_MS);
    try {
      zuThemeClient.request("theme-diag", {}, function (result) {
        if (ZU_RC_THEME_S !== s || !s.inflight || s.seq !== seq) return;   /* 已离开页签，或超时之后才到的迟到回执：丢弃 */
        s.inflight = false;
        if (s.dog) { try { clearTimeout(s.dog); } catch (e) { } s.dog = 0; }
        var currentSnap, currentSess;
        try { currentSnap = zuThemeClient.snapshot(); currentSess = zuRcThemeSessionStatus(); } catch (e) { return; }
        if (zuRcThemeIdentity(currentSnap, currentSess) !== identity || (currentSess && currentSess.state === "failed")) return;
        if (!result || !result.ok || !result.diag) { zuRcThemeFail(s, (result && result.error) || "unavailable"); return; }
        var d = result.diag;
        if ((d.theme || d.scene) && !zuRcThemeSampleInstance(currentSess, d, currentSnap)) return;
        zuRcThemeAccept(s, d);
      });
    } catch (e) { s.inflight = false; if (s.dog) { try { clearTimeout(s.dog); } catch (e2) { } s.dog = 0; } zuRcThemeFail(s, "unavailable"); }
  }
  function zuRcThemeRate(prev, next, sec) {
    return typeof prev === "number" && typeof next === "number" && next >= prev ? (next - prev) / sec : null;
  }
  /* 样本落地：帧率／速率只在「同一实例的钩子、帧计数前进」的相邻两拍之间算（换实例、计数回绕、时钟不动都按未知）；
   * 场景耗时是包外露的最近一帧抽样（分位只在调试模式暴露），滑动平均压抖动，只在有新帧的拍上更新。失败不清上一样本：
   * 页签继续显示它并挂一条失败提示（见 zuRcThemeView）。 */
  function zuRcThemeAccept(s, d) {
    var p = s.diag, sc = d.scene || null, ps = p && p.scene || null, sec, derived = false;
    s.fails = 0;
    s.err = null;
    if (sc && ps && d.instance === p.instance && typeof sc.frames === "number" && typeof ps.frames === "number" &&
        typeof d.t === "number" && typeof p.t === "number") {
      sec = (d.t - p.t) / 1000;
      if (sec > 0 && sec < ZU_RC_THEME_MIN_GAP_MS / 1000) { s.diag = d; zuRcThemeNotify(); return; }   /* 两拍贴得太近：差分是假象，派生量沿用上一拍 */
      if (sec > 0 && sec <= ZU_RC_THEME_MAX_GAP_MS / 1000 && sc.frames >= ps.frames) {
        s.fps = Math.max(0, Math.min(240, (sc.frames - ps.frames) / sec));
        s.upRate = zuRcThemeRate(ps.pileUploads, sc.pileUploads, sec);
        s.upBytes = zuRcThemeRate(ps.pileUploadBytes, sc.pileUploadBytes, sec);
        if (sc.frames > ps.frames && typeof sc.costMs === "number") s.cost = s.cost === null ? sc.costMs : s.cost + (sc.costMs - s.cost) * 0.35;
        else if (sc.frames === ps.frames) s.cost = null;   /* 没画新帧（暂停／被盖住）：上一次的耗时不再代表现状 */
        derived = true;
      }
    }
    if (!derived) { s.fps = null; s.cost = null; s.upRate = null; s.upBytes = null; }   /* 换实例、计数回绕、时钟不动：按未知 */
    s.diag = d;
    zuRcThemeNotify();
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
  /* 视图模型（Tooltip 渲染只读这里）。kind：unavailable＝主题域没起（宿主或主进程不支持动态主题）；loading＝配置未就绪，
   * 或还没有样本；native＝原生主题（零请求）；failed＝会话出错（包已不在跑）；error＝一次都没读到；idle＝配置说有主题、
   * 隔离世界里却没有包钩子；ok＝有样本（err 非空时是「上一样本＋失败提示」）。 */
  function zuRcThemeView() {
    var out = { kind: "unavailable", snap: null, sess: null, s: null, live: null };
    if (typeof zuThemeClient === "undefined" || !zuThemeClient) return out;
    try { out.snap = zuThemeClient.snapshot(); } catch (e) { out.snap = null; }
    if (typeof zuThemeSession !== "undefined" && zuThemeSession) { try { out.sess = zuThemeSession.status(); } catch (e) { } }
    if (!out.snap) { out.kind = "loading"; return out; }
    if (!zuRcThemeIds(out.snap).length) { out.kind = "native"; return out; }
    if (out.sess && out.sess.state === "failed") { out.kind = "failed"; return out; }
    if (!ZU_RC_THEME_S || ZU_RC_THEME_S.identity !== zuRcThemeIdentity(out.snap, out.sess)) { out.kind = "loading"; return out; }
    out.s = ZU_RC_THEME_S;
    if (!out.s.diag) { out.kind = out.s.err ? "error" : "loading"; return out; }
    if (!out.s.diag.theme && !out.s.diag.scene) { out.kind = "idle"; return out; }
    out.instance = zuRcThemeSampleInstance(out.sess, out.s.diag, out.snap);
    if (!out.instance) { out.kind = "loading"; return out; }
    out.kind = "ok";
    out.live = zuRcThemeLiveId(out.sess);
    return out;
  }
