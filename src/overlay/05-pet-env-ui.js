/* ---------------------------------------------------------------------------
 * 05-pet-env-ui.js（PC4 四区·环境）——环境区面板（D5 环境行 + 天气段交互细节；V1 的定位双档/
 * IP 授权开关与同名点选记忆（V1 v594）全部删除）。
 * 内容：停放位置/尺寸/昼夜像素摆件开关（appearance、environment.dayNight，经 hub → config-core CAS 管道；
 * v729 起摆件本体为 05-pixel-mascot 的独立 DOM 道具链，本面板只提供开关）、
 * 天气（默认无城市无授权：授权开关 + 城市输入 + 搜索；同名候选按国家/行政区展示、按唯一 placeId
 * 选择，选择走 pc4WeatherSelect——environment.weather.city 由天气服务独占写、不在 patch 白名单；
 * 选定城市后才能开自动刷新；清空城市=select(null) 真实写 null 并重置视图，授权可保留但空城市
 * 零联网；撤销授权=写 consent:false + cancel 停自动 + 清本地视图；scope off/local/window 可预选、
 * 无有效数据不渲染效果；状态全覆盖：空/加载/取消/成功/失败/过期（历史天气）/授权撤销/失效，每种
 * 有明确操作；聊天附带天气授权只此一处）、自然互动 hover/环视、物理预设与高级参数。
 * 天气/城市动作走冻结接缝 zuPetClient.pc4WeatherGet|Search|Select|Refresh|Cancel（P1 提供包装器；
 * 缺席 → 状态「需完全重启后可用」，零动作）。归属 PC4_WEATHER_ATTRIBUTION 常驻链接。
 * 顶层零副作用：只 var/function；跨分片引用调用时解析 + typeof 守卫。
 * ------------------------------------------------------------------------- */

var ZU_PET_ENV_ATTR = "Weather data by Open-Meteo.com";   // CC BY 4.0 署名（常驻链接文字；无常量时的兜底）

/* 预览轮播（PC4 Beta）：七类天气，与正式层同一套绘制（05-pet-env-fx 共享函数）。
 * v744 与 main D 候选合流：首场景「昼夜摆件」展示 env-fx 四相天空（dayNight 驱动）；
 * 前景十一款道具为 05-pixel-mascot 独立 DOM 链（真实摆件本身即预览）。自管 rAF（零定时器纪律），
 * 不占 PC4_ENV_FX_SLOT；替身环境（无 canvas 上下文）全链守卫空转。 */
var ZU_PE4_PREV_DEMOS = [
  { id: "daynight", zh: "昼夜摆件", en: "Day/night prop" },
  { id: "rain", zh: "雨", en: "Rain" },
  { id: "snow", zh: "雪", en: "Snow" },
  { id: "thunder", zh: "雷雨", en: "Thunderstorm" },
  { id: "fog", zh: "雾", en: "Fog" },
  { id: "frost", zh: "霜雾", en: "Rime" },
  { id: "heat", zh: "高温热浪", en: "Heat" },
  { id: "wind", zh: "大风", en: "Wind" }
];

var zuPetEnv = (function () {
  var st = {
    host: null, hub: null, root: null,
    state: "empty",          // empty|loading|cancelled|ok|stale|failed|revoked|unavailable
    busy: false, saveBusy: false,
    view: null, stale: false, fetchedAt: 0,
    candidates: null, cityInput: "",
    lastError: "", disposed: false, viewSig: "",
    prev: null               // 预览轮播状态 {canvas,ctx,raf,idx,since,lastPaint,particles,lastW}
  };

  function t(zh, en) {
    try { if (typeof L === "function") return L(zh, en); } catch (e) { }
    return zh;
  }
  function escHtml(v) {
    return typeof petLibEsc === "function" ? petLibEsc(v, { gt: true }) : String(v == null ? "" : v);
  }

  /* ---------- 客户端包装器（冻结接缝） ---------- */
  function wx() {
    if (typeof zuPetClient === "undefined" || !zuPetClient) return null;
    if (typeof zuPetClient.pc4WeatherGet !== "function") return null;
    return zuPetClient;
  }
  function attribution() {
    return (typeof PC4_WEATHER_ATTRIBUTION !== "undefined" && PC4_WEATHER_ATTRIBUTION &&
      PC4_WEATHER_ATTRIBUTION.text && PC4_WEATHER_ATTRIBUTION.url) ? PC4_WEATHER_ATTRIBUTION
      : { text: ZU_PET_ENV_ATTR, url: "https://open-meteo.com/" };
  }

  /* ---------- 配置视图（经 hub） ---------- */
  function doc() { return st.hub && typeof st.hub.doc === "function" ? st.hub.doc() : null; }
  function cfgVal(path) { return st.hub && typeof st.hub.value === "function" ? st.hub.value(path) : undefined; }
  function cityOf() {
    var c = cfgVal("environment.weather.city");
    return c && typeof c === "object" ? c : null;
  }

  /* ---------- 状态机 ---------- */
  function deriveState() {
    if (!wx()) return "unavailable";
    if (st.busy) return "loading";
    /* 显式「最后一次动作」状态优先显示（取消/失败是动作结果，不受城市/授权前置门影响） */
    if (st.state === "cancelled") return "cancelled";
    if (st.state === "failed") return "failed";
    var consent = cfgVal("environment.weather.consent") === true;
    var city = cityOf();
    if (!consent) return city ? "revoked" : "empty";
    if (!city) return "empty";
    if (st.view) return st.stale ? "stale" : "ok";
    return "empty";
  }
  function stateText(s) {
    if (s === "unavailable") return t("天气能力需完全重启 ZCode 后可用。", "Weather needs a full restart of ZCode to be available.");
    if (s === "empty") return t("还没有城市：开启授权、输入城市并搜索。", "No city yet: turn on consent, enter a city and search.");
    if (s === "loading") return t("正在查询天气…", "Querying weather…");
    if (s === "cancelled") return t("已取消本次查询。", "The query was cancelled.");
    if (s === "failed") return st.lastError || t("天气暂时查不到，请重试。", "Weather unavailable right now; please retry.");
    if (s === "stale") return t("当前是历史天气，已过期。", "This is historical weather and has expired.");
    if (s === "revoked") return t("天气授权已撤销：缓存已清、自动刷新已停。", "Weather consent revoked: cache cleared, auto refresh stopped.");
    if (s === "ok") return t("天气已就绪。", "Weather is up to date.");
    return "";
  }
  function mapErr(err) {
    if (err === "rate_limited") return t("查询太频繁，稍后再试。", "Too many queries; try again later.");
    if (err === "timeout") return t("查询超时，请重试。", "The query timed out; please retry.");
    if (err === "network") return t("网络不可用，请检查连接。", "Network unavailable; check your connection.");
    if (err === "not_found") return t("没有找到这个城市，换个名字试试。", "City not found; try another name.");
    if (err === "cancelled") return t("已取消本次查询。", "The query was cancelled.");
    if (err === "consent_required") return t("需要先开启天气授权。", "Weather consent is required first.");
    return "";
  }

  /* ---------- HTML ---------- */
  function selOpts(cls, path, pairs, title) {
    var h = '<select class="' + cls + '" data-cfg="' + escHtml(path) + '" aria-label="' + escHtml(title) + '">';
    for (var i = 0; i < pairs.length; i++) h += '<option value="' + escHtml(pairs[i][0]) + '">' + escHtml(t(pairs[i][1], pairs[i][2])) + "</option>";
    return h + "</select>";
  }
  function rowChk(path, title, note, extraCls) {
    return '<label class="zu-pet3-row ' + (extraCls || "") + '"><input type="checkbox" class="zu-pet3-chk" data-cfg="' + escHtml(path) +
      '" aria-label="' + escHtml(title) + '"><span>' + escHtml(title) + (note ? "<em>" + escHtml(note) + "</em>" : "") + "</span></label>";
  }
  function rowRange(path, title, note, min, max) {
    return '<label class="zu-pet3-row"><input type="range" class="zu-pet3-range" data-cfg="' + escHtml(path) + '" min="' + min + '" max="' + max +
      '" step="1" aria-label="' + escHtml(title) + '"><span class="zu-pet3-t"><b class="zu-pet3-val"></b>' + escHtml(title) +
      (note ? "<em>" + escHtml(note) + "</em>" : "") + "</span></label>";
  }
  function rowSel(path, pairs, title, note) {
    return '<label class="zu-pet3-row"><span>' + escHtml(title) + (note ? "<em>" + escHtml(note) + "</em>" : "") + "</span>" +
      selOpts("zu-pet3-sel", path, pairs, title) + "</label>";
  }

  function hubHtml() {
    var h = '<div class="zu-pe4">';
    /* 停放与外观 */
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("停放与外观", "Placement & looks")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowSel("appearance.placement", [["composer", "输入框舞台", "Composer stage"], ["free", "窗口内自由停放", "Free roaming in window"]], t("停放位置", "Placement")) +
      rowRange("appearance.scalePercent", t("尺寸（%）", "Scale (%)"), "", 50, 150) +
      rowChk("environment.dayNight", t("昼夜像素摆件", "Day/night prop"), t("按本地时段在伙伴小窝右上角轮换十一款像素小摆件；点击摆件可手动换款，拖拽可挪位。", "Rotates eleven pixel props by local time at the habitat's top-right; click a prop to cycle, drag to move it.")) +
      "</div></div>";
    /* 天气（v729 起两种类型分开：摆件＝上面的开关行；天气＝本卡片＋效果预览轮播） */
    h += '<div class="zu-settings-card zu-pet3-scard zu-pe4-weather"><div class="zu-pet3-sec"><strong>' + escHtml(t("天气", "Weather")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      '<div class="zu-pet3-row zu-pe4-prevrow"><span class="zu-pe4-prevwrap">' +
      '<canvas class="zu-pe4-prev-canvas" aria-hidden="true"></canvas>' +
      '<span class="zu-pe4-prev-name"></span><span class="zu-pe4-prev-mode"></span></span></div>' +
      '<div class="zu-pet3-row zu-pe4-prev-chips" role="group" aria-label="' + escHtml(t("预览场景选择", "Preview scenes")) + '">' +
      (function () {
        var chips = "";
        for (var ci = 0; ci < ZU_PE4_PREV_DEMOS.length; ci++) {
          chips += '<button type="button" class="zu-pe4-prev-chip" data-prev-idx="' + ci + '" aria-pressed="false">' +
            escHtml(t(ZU_PE4_PREV_DEMOS[ci].zh, ZU_PE4_PREV_DEMOS[ci].en)) + "</button>";
        }
        return chips;
      })() +
      "</div>" +
      rowChk("environment.weather.consent", t("允许联网查询天气（Open-Meteo）", "Allow weather queries (Open-Meteo)"),
        t("撤销授权会清除缓存并停止自动刷新；不会提交 IP 或位置以外的任何数据。", "Revoking clears the cache and stops auto refresh; no IP is ever sent.")) +
      '<div class="zu-pet3-row zu-pe4-cityrow"><span>' + escHtml(t("城市", "City")) + "</span>" +
      '<span class="zu-pe4-citypair"><input type="text" class="zu-pet3-text zu-pe4-city" spellcheck="false" maxlength="80" aria-label="' +
      escHtml(t("城市名，如 北京 / Beijing", "City, e.g. Beijing")) + '" placeholder="' + escHtml(t("城市名，如 北京 / Beijing", "City, e.g. Beijing")) + '">' +
      '<button type="button" class="zu-pet3-env-btn zu-pe4-search">' + escHtml(t("搜索", "Search")) + "</button>" +
      '<button type="button" class="zu-pet3-env-btn zu-pe4-cancel" hidden>' + escHtml(t("取消", "Cancel")) + "</button></span></div>" +
      '<div class="zu-pet3-row zu-pe4-pickedrow"><span>' + escHtml(t("已选地点", "Selected place")) + "</span><span class=\"zu-pe4-picked\"><span class=\"zu-pe4-picked-label\" role=\"status\"></span>" +
      '<button type="button" class="zu-pet3-env-btn zu-pe4-clearcity">' + escHtml(t("清空城市", "Clear city")) + "</button></span></div>" +
      '<div class="zu-pet3-env-cands zu-pe4-cands"></div>' +
      '<div class="zu-pet3-row zu-pe4-statusrow"><span class="zu-pet3-env-status zu-pe4-status" role="status"></span>' +
      '<button type="button" class="zu-pet3-env-btn zu-pe4-refresh">' + escHtml(t("立即刷新", "Refresh now")) + "</button>" +
      '<button type="button" class="zu-pet3-env-btn zu-pe4-retry" hidden>' + escHtml(t("重试", "Retry")) + "</button></div>" +
      '<div class="zu-pet3-env-view zu-pe4-view"></div>' +
      rowSel("environment.weather.refreshMode", [["manual", "手动", "Manual"], ["auto", "自动", "Auto"]], t("刷新方式", "Refresh"),
        t("选定城市后才能自动刷新；清空城市后自动刷新停止。", "Auto refresh needs a selected city; clearing the city stops it.")) +
      rowSel("environment.weather.effectScope", [["off", "关闭", "Off"], ["local", "只这只伙伴附近", "Around this pet"], ["window", "整个窗口", "Whole window"]], t("效果范围", "Effect scope"),
        t("可先预选；没有有效天气数据时不会渲染任何效果。", "Preselect freely; no effects render without valid weather data.")) +
      rowChk("environment.weather.chatContextConsent", t("聊天附带天气", "Weather as chat context"),
        t("仅在已查询且未过期时把城市级天气附进聊天上下文；授权只在这里管理。", "Fresh city-level weather is attached to chat context only while unexpired; consent is managed only here.")) +
      '<button type="button" class="zu-pet3-env-btn zu-pe4-revoke">' + escHtml(t("撤销授权并清除缓存", "Revoke consent & clear cache")) + "</button>" +
      '<div class="zu-pet3-env-attr zu-pe4-attr"><a class="zu-pe4-attrlink" href="' + escHtml(attribution().url) + '" rel="noopener noreferrer" target="_blank">' +
      escHtml(attribution().text) + "</a></div>" +
      "</div></div>";
    /* 自然互动 */
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("自然互动", "Natural interactions")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowChk("interaction.hoverFeedback", t("悬停打招呼", "Hover greeting")) +
      rowChk("interaction.lookAround", t("环视", "Look around")) +
      rowRange("interaction.lookRadius", t("环视半径（px）", "Look radius (px)"), "", 100, 500) +
      "</div></div>";
    /* 物理 */
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("物理手感", "Physics feel")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowSel("interaction.physicsPreset", [["off", "关闭", "Off"], ["steady", "稳重", "Steady"], ["bouncy", "Q弹", "Bouncy"], ["playful", "欢乐", "Playful"]], t("物理预设", "Physics preset")) +
      '<details class="zu-pet3-det"><summary>' + escHtml(t("高级参数", "Advanced")) + '</summary><div class="zu-pet3-detbody">' +
      rowChk("interaction.slingshot", t("弹弓甩出", "Slingshot flick"), "", "zu-pe4-dep") +
      rowChk("interaction.collide", t("伙伴间碰撞", "Pet collisions"), "", "zu-pe4-dep") +
      rowChk("interaction.freeThrow", t("自由停放甩抛", "Free-mode throw"), t("默认关。", "Off by default."), "zu-pe4-dep") +
      rowChk("interaction.freeGravity", t("自由停放重力", "Free-mode gravity"), t("默认关。", "Off by default."), "zu-pe4-dep") +
      "</div></details></div></div>";
    h += "</div>";
    return h;
  }

  /* ---------- 渲染 ---------- */
  function setHint(text) {
    if (!st.root) return;
    var el = st.root.querySelector(".zu-pe4-status");
    if (el && el.textContent !== text) el.textContent = text;
  }
  function renderCity() {
    if (!st.root) return;
    var city = cityOf();
    var label = st.root.querySelector(".zu-pe4-picked-label");
    if (label) {
      label.textContent = city
        ? (city.city || "") + (city.admin1 ? " · " + city.admin1 : "") + (city.countryCode ? " · " + city.countryCode : "")
        : t("未选择", "None");
    }
    var clearBtn = st.root.querySelector(".zu-pe4-clearcity");
    if (clearBtn) clearBtn.disabled = st.saveBusy || !city || !wx();
    var input = st.root.querySelector(".zu-pe4-city");
    if (input && document.activeElement !== input && input.value !== st.cityInput) input.value = st.cityInput;
    var refreshMode = st.root.querySelector('[data-cfg="environment.weather.refreshMode"]');
    if (refreshMode) {
      var autoOpt = null;
      var opts = refreshMode.children ? Array.prototype.slice.call(refreshMode.children) : [];
      for (var i = 0; i < opts.length; i++) if (opts[i].value === "auto") autoOpt = opts[i];
      if (autoOpt) autoOpt.disabled = !city;   /* 选定城市后才能开自动 */
    }
  }
  function renderCandidates() {
    if (!st.root) return;
    var box = st.root.querySelector(".zu-pe4-cands");
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    var cands = st.candidates;
    if (!cands || !cands.length) return;
    var title = document.createElement("div");
    title.className = "zu-pet3-env-cands-title";
    title.textContent = t("同名地点较多，请选择：", "Multiple matches — pick one:");
    box.appendChild(title);
    for (var i = 0; i < cands.length && i < 10; i++) {
      (function (c) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "zu-pet3-env-cand";
        b.setAttribute("data-placeid", String(c.placeId == null ? "" : c.placeId));
        b.textContent = (c.city || c.name || "") + (c.admin1 ? " · " + c.admin1 : "") + (c.country ? " · " + c.country : "");
        b.addEventListener("click", function () { selectCandidate(c); });
        box.appendChild(b);
      })(cands[i]);
    }
  }
  function renderView() {
    if (!st.root) return;
    var box = st.root.querySelector(".zu-pe4-view");
    if (!box) return;
    var sig = JSON.stringify([st.view, st.stale, t("zh", "en")]);
    if (sig === st.viewSig) return;
    st.viewSig = sig;
    while (box.children.length) box.removeChild(box.children[0]);
    if (!st.view) return;
    var v = st.view;
    var title = document.createElement("div");
    title.className = "zu-pet3-env-view-title";
    title.textContent = (v.city || "") + (v.country ? " · " + v.country : "") + (st.stale ? t("（历史天气/已过期）", " (historical/expired)") : "");
    box.appendChild(title);
    var lines = [];
    if (typeof v.temperatureC === "number") lines.push(t("气温 ", "Temp ") + v.temperatureC + "°C");
    if (typeof v.apparentC === "number") lines.push(t("体感 ", "Feels ") + v.apparentC + "°C");
    if (typeof v.humidityPercent === "number") lines.push(t("湿度 ", "Humidity ") + v.humidityPercent + "%");
    if (typeof v.windKph === "number") lines.push(t("风速 ", "Wind ") + v.windKph + " km/h");
    for (var i = 0; i < lines.length; i++) {
      var el = document.createElement("div");
      el.className = "zu-pet3-env-view-line";
      el.textContent = lines[i];
      box.appendChild(el);
    }
  }
  function renderButtons(state) {
    if (!st.root) return;
    var q = function (cls) { return st.root.querySelector("." + cls); };
    var search = q("zu-pe4-search"), cancel = q("zu-pe4-cancel"), refresh = q("zu-pe4-refresh"),
      retry = q("zu-pe4-retry"), revoke = q("zu-pe4-revoke");
    var consent = cfgVal("environment.weather.consent") === true;
    var city = cityOf();
    if (search) search.disabled = st.busy || !consent || st.saveBusy || !wx();
    if (cancel) cancel.hidden = state !== "loading";
    if (refresh) refresh.disabled = st.busy || !consent || !city || st.saveBusy || !wx();
    if (retry) {
      retry.hidden = !(state === "failed" || state === "cancelled" || state === "stale");
      retry.disabled = st.busy || !consent || !city || st.saveBusy || !wx();
    }
    if (revoke) revoke.disabled = st.saveBusy || !consent;
  }
  function render() {
    var state = deriveState();
    renderCity();
    renderCandidates();
    renderView();
    renderButtons(state);
    setHint(stateText(state));
  }

  /* ---------- 天气动作（走包装器；零兜底拼接） ---------- */
  function setBusy(on, state) {
    st.busy = on;
    if (on && state) st.state = state;
    render();
  }
  function adoptWeather(res) {
    /* A06 12-env 回执字段是 snapshot（snapshotOut 含 stale/fetchedAt）；ok 无 snapshot = 无视图。 */
    if (res && typeof res === "object") {
      var snap = res.snapshot && typeof res.snapshot === "object" ? res.snapshot : null;
      if (snap) { st.view = snap; st.stale = snap.stale === true; st.fetchedAt = typeof snap.fetchedAt === "number" ? snap.fetchedAt : 0; }
      else if (res.ok === true) { st.view = null; st.stale = false; }
    }
  }
  function getWeather(done) {
    var c = wx();
    if (!c) { st.state = "unavailable"; render(); done && done({ ok: false, error: "unavailable" }); return; }
    setBusy(true, "loading");
    c.pc4WeatherGet({ consent: cfgVal("environment.weather.consent") === true, city: cityOf() }, function (res) {
      setBusy(false);
      if (res && res.ok === true) { adoptWeather(res); st.state = res.snapshot && res.snapshot.stale === true ? "stale" : (st.view ? "ok" : "empty"); }
      else { st.state = "failed"; st.lastError = mapErr(res && res.error) || t("天气暂时查不到，请重试。", "Weather unavailable right now; please retry."); }
      render();
      done && done(res || { ok: false, error: "unavailable" });
    });
  }
  function refreshWeather(done) {
    var c = wx();
    if (!c) { st.state = "unavailable"; render(); done && done({ ok: false, error: "unavailable" }); return; }
    var city = cityOf();
    if (!city) { st.state = "empty"; render(); done && done({ ok: false, error: "no_city" }); return; }
    setBusy(true, "loading");
    c.pc4WeatherRefresh({ consent: cfgVal("environment.weather.consent") === true, mode: "manual" }, function (res) {
      setBusy(false);
      if (res && res.ok === true) { adoptWeather(res); st.state = res.snapshot && res.snapshot.stale === true ? "stale" : "ok"; }
      else { st.state = res && res.error === "cancelled" ? "cancelled" : "failed"; st.lastError = mapErr(res && res.error); }
      render();
      done && done(res || { ok: false, error: "unavailable" });
    });
  }
  function searchCity(name, done) {
    var c = wx();
    if (!c) { st.state = "unavailable"; render(); done && done({ ok: false, error: "unavailable" }); return; }
    var q = String(name || "").trim();
    if (!q) { done && done({ ok: false, error: "no_city" }); return; }
    setBusy(true, "loading");
    c.pc4WeatherSearch({ consent: cfgVal("environment.weather.consent") === true, query: q }, function (res) {
      setBusy(false);
      if (res && res.ok === true && Array.isArray(res.candidates)) {
        st.candidates = res.candidates;
        if (!res.candidates.length) { st.state = "failed"; st.lastError = mapErr("not_found"); }
      } else {
        st.candidates = null;
        st.state = "failed";
        st.lastError = mapErr(res && res.error);
      }
      render();
      done && done(res || { ok: false, error: "unavailable" });
    });
  }
  function selectCandidate(c, done) {
    var c2 = wx();
    if (!c2) { st.state = "unavailable"; render(); done && done({ ok: false, error: "unavailable" }); return; }
    setBusy(true, "loading");
    c2.pc4WeatherSelect({ consent: cfgVal("environment.weather.consent") === true,
      placeId: (c === undefined || c === null) ? null : (c && typeof c.placeId === "string" ? c.placeId : null) }, function (res) {
      setBusy(false);
      if (res && res.ok === true) {
        st.candidates = null;
        if (c === null) { st.view = null; st.stale = false; st.fetchedAt = 0; st.state = "empty"; }   /* 清空=写 null+重置视图；授权保留 */
        hubRefresh(function () {
          if (c !== null) getWeather();
          else render();
        });
      } else {
        st.state = "failed";
        st.lastError = mapErr(res && res.error) || t("没有保存这个地点，请重试。", "Could not save that place; please retry.");
      }
      render();
      done && done(res || { ok: false, error: "unavailable" });
    });
  }
  function cancelWeather(done) {
    var c = wx();
    if (!c) { done && done({ ok: false, error: "unavailable" }); return; }
    c.pc4WeatherCancel({}, function (res) {
      if (res && res.ok === true) { st.busy = false; st.state = "cancelled"; render(); }
      done && done(res || { ok: false, error: "unavailable" });
    });
  }
  function revokeConsent(done) {
    var hub = st.hub;
    if (!hub) { done && done({ ok: false, error: "unavailable" }); return; }
    hub.apply("environment.weather.consent", false);
    hub.submit(function (out) {
      if (out && out.ok === true) {
        st.view = null; st.stale = false; st.fetchedAt = 0; st.candidates = null;
        st.state = "revoked";   /* 撤销授权=清缓存停自动（R2-04：cancel 携 consent:false 让主进程即时撤权） */
        var c = wx();
        if (c && typeof c.pc4WeatherCancel === "function") c.pc4WeatherCancel({ consent: false }, function () { });
      }
      render();
      done && done(out || { ok: false, error: "unavailable" });
    });
  }
  function hubRefresh(done) {
    if (st.hub && typeof st.hub.refresh === "function") st.hub.refresh(function () { if (typeof st.hub.syncAll === "function") st.hub.syncAll(); done && done(); });
    else { done && done(); }
  }

  /* ---------- 配置字段提交（停放/尺寸/授权/scope 等，经 hub CAS 管道） ---------- */
  function submitField(root) {
    var hub = st.hub;
    if (!hub || st.saveBusy) return;
    st.saveBusy = true;
    render();
    hub.submit(function (out) {
      st.saveBusy = false;
      prevCaption();   /* 配置生效后即时刷新预览标注（不等下一次轮播换页） */
      var msg = "";
      if (out && out.ok !== true) {
        if (out.error === "revision_conflict") msg = t("配置刚被其他窗口修改，已回填最新值，请重试。", "The config changed in another window; latest values restored — please retry.");
        else if (out.error === "invalid") msg = t("有字段未通过校验，已还原为可用值。", "Some fields failed validation and were restored.");
        else if (out.restartRequired) msg = t("主进程协议不一致，完全重启 ZCode 后可用。", "Main-process protocol mismatch; fully restart ZCode.");
        else msg = t("保存失败，已回显当前生效值。", "Save failed; current effective values restored.");
      }
      if (typeof st.hub.syncAll === "function") st.hub.syncAll();
      setHint(msg || stateText(deriveState()));
      render();
    });
  }

  /* ---------- 预览轮播（七类天气；与正式层同一套绘制，自管 rAF 不占槽位） ---------- */
  function prevDemoOf(idx) {
    return ZU_PE4_PREV_DEMOS[idx % ZU_PE4_PREV_DEMOS.length] || ZU_PE4_PREV_DEMOS[0];
  }
  function prevReduceMotion() {
    /* v744 合并：环境面板/天气预览属环境层，尊重真实系统偏好（PE-018 暂停轮播）；
     * 「宠物系统忽略」范围只覆盖宠物物理与摆件交互（见 05-pixel-mascot zuMascotReducedMotion 收口注释）。 */
    try {
      if (typeof matchMedia === "function") return matchMedia("(prefers-reduced-motion: reduce)").matches === true;
    } catch (e) { }
    return false;
  }
  /* D+ §8.4：预览与生产共用四时相（06–09 晨 / 09–17 日 / 17–19 暮 / 19–06 夜），删除二元 day/night 语义。
   * 直接委托生产 pc4EnvDnPhaseOf（单一函数）；分片缺席（隔离沙箱）用同边界兜底。 */
  function prevPhase() {
    if (typeof pc4EnvDnPhaseOf === "function") {
      try { return pc4EnvDnPhaseOf(Date.now()); } catch (e0) { }
    }
    try {
      var hr = new Date().getHours();
      if (hr >= 6 && hr < 9) return "dawn";
      if (hr >= 9 && hr < 17) return "day";
      if (hr >= 17 && hr < 19) return "dusk";
      return "night";
    } catch (e) { return "day"; }
  }
  function prevStop() {
    var pv = st.prev;
    st.prev = null;
    prevDisarmVisibility();
    if (pv && pv.raf !== 0 && typeof cancelAnimationFrame === "function") {
      try { cancelAnimationFrame(pv.raf); } catch (e) { }
    }
  }
  function prevCaption() {
    var root = st.root;
    if (!root) return;
    var el = root.querySelector(".zu-pe4-prev-name");
    var pv = st.prev;
    if (el) {
      var demo = prevDemoOf(pv ? pv.idx : 0);
      var name = t(demo.zh, demo.en);
      if (el.textContent !== name) el.textContent = name;
    }
    prevChipSync();
  }
  /* chip 高亮与模式小字：hold>=0 固定态 / 轮播态。 */
  function prevChipSync() {
    var root = st.root;
    if (!root) return;
    var pv = st.prev;
    var cur = pv ? (pv.hold >= 0 ? pv.hold : pv.idx) : -1;
    var holding = !!(pv && pv.hold >= 0);
    var chips = root.querySelectorAll(".zu-pe4-prev-chip");
    for (var i = 0; i < chips.length; i++) {
      var want = holding && i === cur ? "true" : "false";
      if (chips[i].getAttribute("aria-pressed") !== want) chips[i].setAttribute("aria-pressed", want);
    }
    var hint = root.querySelector(".zu-pe4-prev-mode");
    if (hint) {
      var txt = holding ? t("已固定 · 再点一次恢复轮播", "Pinned · click again to resume")
        : (prevReduceMotion() ? t("已按减少动态暂停轮播，点上方场景可固定查看", "Rotation paused for reduced motion — pick a scene above to pin it")
        : t("自动轮播", "Auto rotating"));
      if (hint.textContent !== txt) hint.textContent = txt;
    }
  }
  /* 点 chip 固定/解除；预览未就绪（替身环境）时静默。 */
  function prevHold(idx) {
    var pv = st.prev;
    if (!pv) return;
    pv.hold = pv.hold === idx ? -1 : idx;
    pv.since = 0;
    pv.lastPaint = 0;
    if (pv.hold >= 0) pv.idx = pv.hold;
    prevMeasure(pv, true);
    prevCaption();
    prevPaintFrame(pv, 0, 0);   // 立即出一帧静态底，动态帧随后接管
  }
  function prevMeasure(pv, rebuild) {
    var wrap = pv.canvas.parentNode;
    var w = 0;
    try { w = wrap && typeof wrap.offsetWidth === "number" ? wrap.offsetWidth : 0; } catch (e) { }
    if (w <= 0) w = 240;
    var h = 56;
    var d = 1;
    try {
      if (typeof devicePixelRatio === "number" && isFinite(devicePixelRatio) && devicePixelRatio > 0) d = Math.min(devicePixelRatio, 2);
    } catch (e2) { }
    pv.d = d;
    try { pv.canvas.width = Math.max(1, Math.floor(w * d)); pv.canvas.height = Math.floor(h * d); } catch (e3) { }
    pv.canvas.style.width = "100%";
    pv.canvas.style.height = h + "px";
    pv.w = w; pv.h = h;
    var demo = prevDemoOf(pv.idx);
    var want = (typeof pc4EnvFxExpectedCount === "function" ? pc4EnvFxExpectedCount(demo.id, 24) : 24);   // PE-021+D+§8.2：预算只应用一次（local idle 24→雷雨 12，不再二次减半）
    pv.particles = demo.id === "daynight" ? [] :
      (typeof pc4EnvFxBuildParticles === "function" ? pc4EnvFxBuildParticles(demo.id, w, h, want, Math.random) : []);
    /* D+ §8.3：预览独立事件池（不共享生产可变数组） */
    pv.splashes = [];
    pv.strikeUntil = 0;
    pv.strikeNextAt = (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()) + 2600 + Math.random() * 6000;
  }
  function prevPaintFrame(pv, dt, ts) {
    var ctx = pv.ctx;
    if (!ctx) return;
    var demo = prevDemoOf(pv.idx);
    try {
      if (ctx.setTransform) ctx.setTransform(pv.d || 1, 0, 0, pv.d || 1, 0, 0);
      ctx.clearRect(0, 0, pv.canvas.width, pv.canvas.height);
    } catch (e) { return; }
    if (demo.id === "daynight") {
      if (cfgVal("environment.dayNight") === true && typeof pc4EnvFxDrawDayNight === "function") {
        pc4EnvFxDrawDayNight(ctx, pv.w || 240, pv.h || 56, prevPhase());   // QA-P2b+D+§8.4：预览与生产同一四时相函数
      }
    } else if (typeof pc4EnvFxDrawCategory === "function") {
      /* D+ §8.3：预览雷闪与雨溅与生产同一事件推进逻辑——dt>0 才排期/推进，静态/reduced 不闪不溅 */
      if (dt > 0 && demo.id === "thunder") {
        if (ts >= pv.strikeNextAt) {
          pv.strikeUntil = ts + 500;
          pv.strikeNextAt = ts + 4350 + Math.random() * 8700;   // 非周期（4.35~13.05s）
        }
      }
      if (pv.splashes) pv.splashes.__strikeUntil = pv.strikeUntil || 0;
      pc4EnvFxDrawCategory(ctx, pv.w || 240, pv.h || 56, demo.id, pv.particles || [], dt, ts, pv.splashes);
    }
  }
  function prevTick(ts) {
    var pv = st.prev;
    if (!pv) return;
    pv.raf = 0;
    if (st.disposed || !st.root || st.root.parentNode == null) return;   // 面板已摘：停车
    var gone = false;
    try { gone = pv.canvas.offsetParent == null; } catch (e) { }          // 面板 hidden：保活不画
    if (typeof document !== "undefined" && document.hidden === true) gone = true;
    if (gone) {
      /* P1 预览停车：不可见不再每帧空转 rearm；恢复由 visibilitychange（页隐藏解除）或面板重开
       * （mountHub→prevStart）拉起。面板 display:none 但页面可见的场景不自动续（无事件源），由重开路径负责。 */
      prevArmVisibility();
      return;
    }
    if (!pv.since) pv.since = ts;
    if (pv.hold >= 0) pv.since = ts;   // 固定态不累积轮播计时
    if (pv.hold < 0 && !prevReduceMotion() && ts - pv.since >= 2800) {   // PE-018：reduce 暂停自动轮播（手动点选仍可固定/切换）
      pv.since = ts;
      pv.idx = (pv.idx + 1) % ZU_PE4_PREV_DEMOS.length;
      pv.lastPaint = 0;
      prevCaption();
      prevMeasure(pv, true);
    }
    var throttle = pv.lastPaint > 0 && ts - pv.lastPaint < 33;   // ≤30fps（ZU_PC4_ENV_BUDGET.fpsIdle 同值）
    if (!throttle) {
      var dt = prevReduceMotion() ? 0 : (pv.lastPaint > 0 && ts > pv.lastPaint ? Math.min((ts - pv.lastPaint) / 1000, 0.5) : 0);
      prevPaintFrame(pv, dt, ts);
      pv.lastPaint = ts;
    }
    if (typeof requestAnimationFrame === "function") pv.raf = requestAnimationFrame(prevTick);
  }
  /* 页隐藏解除拉起（P1 预览停车配套）：只在登记过且当前可见时续一帧。 */
  function prevArmVisibility() {
    if (st.prevVisArm || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
    st.prevVisArm = true;
    document.addEventListener("visibilitychange", prevVisResume);
  }
  function prevDisarmVisibility() {
    if (st.prevVisArm && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", prevVisResume);
    }
    st.prevVisArm = false;
  }
  function prevVisResume() {
    if (typeof document !== "undefined" && document.hidden === true) return;
    prevDisarmVisibility();
    var pv = st.prev;
    if (!pv || st.disposed || !st.root || st.root.parentNode == null) return;
    try { if (pv.canvas.offsetParent == null) return; } catch (e) { }
    if (pv.raf === 0 && typeof requestAnimationFrame === "function") pv.raf = requestAnimationFrame(prevTick);
  }
  function prevStart() {
    prevStop();
    var root = st.root;
    if (!root) return;
    var canvas = root.querySelector(".zu-pe4-prev-canvas");
    if (!canvas || typeof canvas.getContext !== "function") return;
    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (!ctx) return;
    if (typeof requestAnimationFrame !== "function") return;
    st.prev = { canvas: canvas, ctx: ctx, raf: 0, idx: 0, since: 0, lastPaint: 0, particles: [], w: 0, h: 56, d: 1, hold: -1, splashes: [], strikeNextAt: 0, strikeUntil: 0 };
    prevMeasure(st.prev, true);
    prevCaption();
    st.prev.raf = requestAnimationFrame(prevTick);
  }

  /* ---------- 面板挂载 ---------- */
  function mountHub(host, hub) {
    if (st.disposed || !host || typeof host.appendChild !== "function") return null;
    unmountHub();
    if (hub) st.hub = hub;
    st.host = host;
    var root = document.createElement("div");
    root.innerHTML = hubHtml();
    host.appendChild(root);
    st.root = root;
    st.viewSig = "";
    wire(root);
    var input = root.querySelector(".zu-pe4-city");
    if (input) input.addEventListener("input", function () { st.cityInput = String(input.value == null ? "" : input.value); });
    render();
    getWeather();   /* 只读：默认不发刷新/搜索请求 */
    prevStart();
    return root;
  }
  function unmountHub() {
    prevStop();
    if (st.root && st.root.parentNode) { try { st.root.parentNode.removeChild(st.root); } catch (e) { } }
    st.root = null;
    st.host = null;
    st.candidates = null;
  }
  function syncHub() {
    if (!st.root) return;
    eachCfg(st.root, function (el, path) {
      var v = cfgVal(path);
      if (el.tagName === "INPUT" && el.type === "checkbox") el.checked = v === true;
      else if (el.tagName === "SELECT") { if (v != null && el.value !== String(v)) el.value = String(v); }
      else if (el.tagName === "INPUT" && el.type === "range") {
        if (typeof v === "number" && isFinite(v) && el.value !== String(v)) el.value = String(v);
        rangeVal(el);
      } else if (el.tagName === "INPUT" && document.activeElement !== el) {
        el.value = v == null ? "" : String(v);
      }
      el.disabled = st.saveBusy || !st.hub || !st.hub.ready || !st.hub.ready();
    });
    render();
  }
  function eachCfg(root, fn) {
    var all = root.querySelectorAll("[data-cfg]");
    for (var i = 0; i < all.length; i++) fn(all[i], all[i].getAttribute("data-cfg"));
  }
  function rangeVal(el) {
    if (!el || !el.parentNode || typeof el.parentNode.querySelector !== "function") return;
    var v = el.parentNode.querySelector(".zu-pet3-val");
    if (v) v.textContent = String(el.value);
  }
  function wire(root) {
    if (!root || root.getAttribute("data-zu-pe4-wired") === "1") return;
    root.setAttribute("data-zu-pe4-wired", "1");
    root.addEventListener("change", function (ev) {
      var el = ev && ev.target;
      if (!el || !el.getAttribute) return;
      var path = el.getAttribute("data-cfg");
      if (!path || !st.hub) return;
      var value;
      if (el.tagName === "INPUT" && el.type === "checkbox") value = el.checked === true;
      else if (el.tagName === "SELECT") value = String(el.value == null ? "" : el.value);
      else if (el.tagName === "INPUT" && el.type === "range") { value = parseInt(el.value, 10); if (!isFinite(value)) return; }
      else value = String(el.value == null ? "" : el.value);
      st.hub.apply(path, value);
      submitField(root);
    });
    root.addEventListener("input", function (ev) {
      var el = ev && ev.target;
      if (el && el.classList && el.classList.contains("zu-pet3-range")) rangeVal(el);
    });
    root.addEventListener("click", function (ev) {
      var el = ev && ev.target;
      if (!el || !el.classList) return;
      var hub = st.hub;
      if (el.classList.contains("zu-pe4-prev-chip")) {
        var idx = parseInt(el.getAttribute("data-prev-idx"), 10);
        if (isFinite(idx) && idx >= 0) prevHold(idx);
        return;
      }
      if (el.classList.contains("zu-pe4-search")) {
        var input = root.querySelector(".zu-pe4-city");
        st.cityInput = String(input && input.value != null ? input.value : "");
        searchCity(st.cityInput);
      } else if (el.classList.contains("zu-pe4-cancel")) {
        cancelWeather();
      } else if (el.classList.contains("zu-pe4-refresh") || el.classList.contains("zu-pe4-retry")) {
        refreshWeather();
      } else if (el.classList.contains("zu-pe4-clearcity")) {
        selectCandidate(null);
      } else if (el.classList.contains("zu-pe4-revoke")) {
        revokeConsent();
      }
    });
  }

  /* D+ 预览可见性接缝（REPRO-04）：Tab 切走/面板关闭停车，切回/重开按真实可见性恢复——
   * 不依赖整个 Hub 重新 mount；恢复时重校宽度/DPR/时相（prevMeasure/prevCaption 已含）。 */
  function setPreviewVisible(visible) {
    if (st.disposed) return;
    if (visible) {
      if (!st.root) return;   // 未挂载不擅自建（mountHub 负责首建）
      if (st.prev && st.prev.raf === 0 && typeof requestAnimationFrame === "function") {
        prevMeasure(st.prev, true);
        prevCaption();
        st.prev.raf = requestAnimationFrame(prevTick);
      } else if (!st.prev) {
        prevStart();
      }
    } else {
      prevStop();
    }
  }

  function dispose() {
    st.disposed = true;
    st.busy = false;
    st.saveBusy = false;
    unmountHub();
    st.view = null;
    st.hub = null;
  }

  return {
    get: getWeather,
    refresh: refreshWeather,
    cancel: cancelWeather,
    search: searchCity,
    select: selectCandidate,
    hubHtml: hubHtml,
    mountHub: mountHub,
    unmountHub: unmountHub,
    syncHub: syncHub,
    setPreviewVisible: setPreviewVisible,
    dispose: dispose,
  };
})();
