/* ---------------------------------------------------------------------------
 * ZCode Pet 3.0 · 环境门面 zuPetEnv（specs/smart-pet-env-chat.md §5.2，F）
 * 文档级单例（模块级对象，仿 05-pet-client）。默认不发起任何查询；同意写入 sidecar
 * （经 zuPetBhv.setCfg，typeof 守卫）；请求经 zuPetClient.request（主 Agent 公开该方法，
 * 缺失 → 状态「需完全重启后可用」）。设置面板内容经 mountSettings(el) 挂（B 的分区调用）。
 * 署名 "Weather data by Open-Meteo.com"（CC BY 4.0）恒显示。顶层零副作用（只有 var/function
 * 声明与单例赋值）；全部动态文本 textContent；无定时器、无 scroll/resize 监听。
 * ------------------------------------------------------------------------- */

var ZU_PET_ENV_ATTR = "Weather data by Open-Meteo.com (CC BY 4.0)";   // Open-Meteo 署名（CC BY 4.0 要求），面板恒显示
/* 同名地点的点选记忆（v594）：城市归一名 → "纬度,经度"。主进程的重启会丢掉它记的地点，而 sidecar 的键集是严格校验、
   不便加键；这条只是渲染端的查询提示（授权与城市名仍在 sidecar），面板和右键菜单查询时据此带上坐标。≤16 条，超出丢最早。 */
var ZU_PET_ENV_PICK_LS = "zusage3.petEnvPick";
var zuPetEnvPicks = null;

var zuPetEnv = (function () {
  var st = {
    view: null, stale: false, fetchedAt: 0, source: null, approximate: false,
    consent: { lookup: false, ip: false, chatContext: false },
    state: "idle", busy: false, candidates: null, city: "", savedCity: "",
    unsubCfg: null, els: null, disposed: false, viewSig: "",
  };

  function client() {
    return typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.request === "function" ? zuPetClient : null;
  }
  function bhv() {
    return typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.setCfg === "function" ? zuPetBhv : null;
  }
  function picksLoad() {
    if (zuPetEnvPicks) return zuPetEnvPicks;
    var o = {};
    try {
      var raw = JSON.parse(localStorage.getItem(ZU_PET_ENV_PICK_LS) || "null");
      if (raw && typeof raw === "object" && !Array.isArray(raw)) o = raw;
    } catch (e) { }
    zuPetEnvPicks = o;
    return o;
  }
  function pickParse(v) {
    var m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(typeof v === "string" ? v : "");
    if (!m) return null;
    var la = Number(m[1]), lo = Number(m[2]);
    return la >= -90 && la <= 90 && lo >= -180 && lo <= 180 ? { latitude: la, longitude: lo } : null;
  }
  function rememberedPick(city) { return pickParse(picksLoad()[zuPetEnvNormCity(city)]); }
  function rememberPick(city, c) {
    var o = picksLoad();
    var k = zuPetEnvNormCity(city);
    delete o[k];
    o[k] = c.latitude + "," + c.longitude;
    var ks = Object.keys(o);
    while (ks.length > 16) { delete o[ks[0]]; ks.shift(); }
    try { localStorage.setItem(ZU_PET_ENV_PICK_LS, JSON.stringify(o)); } catch (e) { }
  }
  function forgetPicks() {
    zuPetEnvPicks = null;
    try { localStorage.removeItem(ZU_PET_ENV_PICK_LS); } catch (e) { }
  }

  function t(zh, en) {
    try { if (typeof L === "function") return L(zh, en); } catch (e) { }
    return zh;
  }
  function lang() { return t("zh", "en") === "en" ? "en" : "zh"; }

  function setState(s) {
    st.state = s;
    if (st.els && st.els.status) {
      st.els.status.textContent = zuPetEnvStatusText(s, lang());
    }
    refreshControls();
    renderView();
  }

  function mapErrToState(err) {
    if (err === "consent_required") return "consent";
    if (err === "no_city") return "no_city";
    if (err === "rate_limited") return "rate_limited";
    if (err === "timeout") return "timeout";
    if (err === "network") return "network";
    if (err === "not_found") return "not_found";
    if (err === "cancelled") return "cancelled";
    return "unavailable";
  }

  function weatherOf(doc) {
    return doc && typeof doc === "object" && !Array.isArray(doc) && doc.weather && typeof doc.weather === "object" && !Array.isArray(doc.weather) ? doc.weather : {};
  }

  function applyCfgDoc(doc) {
    var w = weatherOf(doc);
    st.consent.lookup = w.lookupConsent === true;
    st.consent.ip = w.ipConsent === true;
    st.consent.chatContext = w.chatContextConsent === true;
    st.city = typeof w.city === "string" && w.city ? w.city : "";
    st.savedCity = st.city;
    refreshControls();
    renderView();
  }

  function cfgMode(doc) { return weatherOf(doc).mode === "ip" ? "ip" : "manual"; }

  /* sidecar 行为配置现值（zuPetBhv.cfg 每次现读，不发请求）；门面缺席 / 还没读到 → null */
  function cfgDoc() {
    return typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.cfg === "function" ? (zuPetBhv.cfg() || null) : null;
  }

  function refreshControls() {
    if (!st.els) return;
    var e = st.els;
    if (e.lookupCb) e.lookupCb.checked = st.consent.lookup === true;
    if (e.ipCb) e.ipCb.checked = st.consent.ip === true;
    if (e.cityInput && !e.cityInput.value && st.city) e.cityInput.value = st.city;
    if (e.queryBtn) e.queryBtn.disabled = st.busy || !client() || !st.consent.lookup;
    if (e.cancelBtn) e.cancelBtn.disabled = !st.busy;
  }

  /* 结果卡（v594）：与天气泡同源的 zuPetEnvCardLines 文本；视图 / 语言 / 来源没变就不碰 DOM，没有视图时不占位 */
  function renderView() {
    if (!st.els || !st.els.view) return;
    var sig = JSON.stringify([st.view, lang(), st.source || "city"]);
    if (sig === st.viewSig) return;
    st.viewSig = sig;
    var box = st.els.view;
    while (box.children.length) box.removeChild(box.children[0]);
    if (!st.view) return;
    var lines = typeof zuPetEnvCardLines === "function" ? zuPetEnvCardLines(st.view, lang(), st.source || "city").filter(function (l) { return l !== ZU_PET_ENV_ATTR; }) : [];
    for (var i = 0; i < lines.length; i++) box.appendChild(elOf("div", i === 0 ? "zu-pet3-env-view-title" : "zu-pet3-env-view-line", lines[i]));
  }

  /* 与 sidecar weather.mode 同步单选态（manual|ip）。IP 模式只藏城市输入框，「查询 / 取消」留在面板里——
     这一档同样要能手动查（v594：此前把整行一起隐藏，选了 IP 粗定位后面板里就没有按钮可点，只剩一句「未查询」）。 */
  function syncMode(mode) {
    if (!st.els) return;
    var ip = mode === "ip";
    if (st.els.modeIp) st.els.modeIp.checked = ip;
    if (st.els.modeManual) st.els.modeManual.checked = !ip;
    if (st.els.cityInput) st.els.cityInput.style.display = ip ? "none" : "";
  }

  function envGet(done) {
    var c = client();
    if (!c) return done && done({ ok: false, error: "unavailable" });
    c.request("pet-lib-env-get", {}, function (res) {   // 被动读无看门（设置面板开机即挂载；v554 生命周期先例）
      if (res && res.ok === true) {
        st.consent = res.consent && typeof res.consent === "object" ? {
          lookup: res.consent.lookup === true, ip: res.consent.ip === true, chatContext: res.consent.chatContext === true,
        } : st.consent;
        if (res.view) {
          st.view = typeof zuPetEnvValidateView === "function" ? zuPetEnvValidateView(res.view, Date.now()) : res.view;
          st.stale = res.stale === true;
          st.fetchedAt = typeof res.fetchedAt === "number" ? res.fetchedAt : 0;
          /* 来源随回执恢复（v594）：面板重挂或渲染端热重载后，IP 来源的缓存视图仍要标「按 IP 粗估」 */
          if (res.source === "ip" || res.source === "city") {
            st.source = res.source;
            st.approximate = res.approximate === true;
          }
          if (st.state !== "loading") setState(res.stale ? "stale" : "ok");
        } else if (st.state !== "loading" && st.state !== "ok") {
          setState(st.state === "idle" ? "idle" : st.state);
        }
        if (res.mode != null) syncMode(res.mode);   // 服务端带 mode 时同步单选态（get 现无此字段，防御性）
        refreshControls();
        renderView();
      }
      done && done(res || { ok: false, error: "unavailable" });
    }, 15000);
  }

  function setConsent(patch, done) {
    var b = bhv();
    if (!b) {
      setState("unavailable");
      return done && done({ ok: false, error: "unavailable" });
    }
    b.setCfg(patch, function (res) {
      if (!res || res.ok !== true) done && done(res || { ok: false, error: "unavailable" });
      else done && done(res);
    }, 0);
  }

  /* 面板里填的城市落盘（v594）：右键菜单「查询天气」按 sidecar 的 weather.city 查；与已存值相同不写 */
  function saveCity(city) {
    if (!city || city === st.savedCity) return;
    st.savedCity = city;
    setConsent({ "weather.city": city }, function () {});
  }

  /* ---------- 门面（interfaces §5 冻结形状） ---------- */

  function status() {
    return {
      supported: !!client(),
      ready: st.consent.lookup === true,
      busy: st.busy === true,
      state: st.state,
      view: st.view,
      stale: st.stale,
      source: st.source,
      approximate: st.approximate,
      consent: { lookup: st.consent.lookup, ip: st.consent.ip, chatContext: st.consent.chatContext },
    };
  }

  /* pick（v594，可选）：点选的候选对象（带 latitude/longitude），只在 city 模式透传——只报城市名会让
     同名候选再次判成 ambiguous（候选按钮点了等于没点）。 */
  function query(mode, city, done, pick) {
    if (st.disposed) return done && done({ ok: false, error: "unavailable" });
    var c = client();
    if (!c) { setState("unavailable"); return done && done({ ok: false, error: "unavailable" }); }
    if (st.busy) return done && done({ ok: false, error: "busy" });
    if (!st.consent.lookup) { setState("consent"); return done && done({ ok: false, error: "consent_required" }); }
    if (mode === "ip" && !st.consent.ip) { setState("consent"); return done && done({ ok: false, error: "consent_required" }); }
    var payload = { mode: mode === "ip" ? "ip" : "city" };
    if (payload.mode === "city") {
      payload.city = String(city || "").trim();
      if (!payload.city) { setState("no_city"); return done && done({ ok: false, error: "no_city" }); }   // 空城市不发请求：主进程只会回 invalid
      if (pick && typeof pick.latitude === "number" && typeof pick.longitude === "number") {
        payload.latitude = pick.latitude;
        payload.longitude = pick.longitude;
      }
    }
    st.busy = true;
    setState("loading");
    refreshControls();
    c.request("pet-lib-env-query", payload, function (res) {
      st.busy = false;
      var resOk = res && res.ok === true;
      if (resOk) {
        st.candidates = null;
        st.view = typeof zuPetEnvValidateView === "function" ? zuPetEnvValidateView(res.view, Date.now()) : res.view || null;
        st.stale = res.stale === true;
        st.fetchedAt = typeof res.fetchedAt === "number" ? res.fetchedAt : 0;
        st.source = res.source === "ip" ? "ip" : "city";
        st.approximate = res.approximate === true;
        setState(res.stale === true ? "stale" : "ok");
      } else {
        var err = res && typeof res.error === "string" ? res.error : "unavailable";
        if (err === "ambiguous" && res && Array.isArray(res.candidates)) {
          st.candidates = res.candidates;
          setState("ambiguous");
        } else {
          st.candidates = null;
          setState(mapErrToState(err));
        }
      }
      refreshControls();
      done && done(resOk ? res : (res || { ok: false, error: "unavailable" }));
    }, 30000);
  }

  function cancel(done) {
    var c = client();
    if (!c) return done && done({ ok: false, error: "unavailable" });
    c.request("pet-lib-env-cancel", {}, function (res) {
      if (res && res.ok) { st.busy = false; setState("cancelled"); refreshControls(); }
      done && done(res || { ok: false, error: "unavailable" });
    }, 15000);
  }

  function cached() { return st.view; }

  function showBubble(rec, petKey, view) {
    if (typeof zuPetBhv === "undefined" || !zuPetBhv || typeof zuPetBhv.say !== "function") return null;
    var lines = zuPetEnvCardLines(view, lang(), st.source);
    return zuPetBhv.say(rec, petKey, "weather", lines.join("\n"), { ttlMs: 10000, source: "weather" });
  }

  /* ---------- 设置面板（B 的 mascot 分区调用；测试直接传桩 DOM） ---------- */

  function elOf(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function mountSettings(sectionEl) {
    if (st.disposed || !sectionEl || typeof sectionEl.appendChild !== "function") return null;
    unmountSettings();
    var box = elOf("div", "zu-pet3-env");
    var head = elOf("div", "zu-pet3-env-head", t("天气", "Weather"));
    var note = elOf("div", "zu-pet3-env-note",
      t("查询会按需访问 Open-Meteo（天气/地名）与 ipwho.is（仅选 IP 粗定位时，只收城市级结果，不存 IP）。默认不查询；数据只用于天气显示与（单独授权的）聊天背景。",
        "Queries reach Open-Meteo (weather/geocoding) and, only if you pick IP locate, ipwho.is (city-level result; your IP is not stored). Nothing is queried by default; data is used for the weather card and, with separate consent, chat context."));
    var rowLookup = elOf("label", "zu-pet3-env-row");
    var lookupCb = document.createElement("input");
    lookupCb.type = "checkbox";
    rowLookup.appendChild(lookupCb);
    rowLookup.appendChild(document.createTextNode(t("允许联网查询天气（Open-Meteo）", "Allow weather queries (Open-Meteo)")));
    var rowIp = elOf("label", "zu-pet3-env-row");
    var ipCb = document.createElement("input");
    ipCb.type = "checkbox";
    rowIp.appendChild(ipCb);
    rowIp.appendChild(document.createTextNode(t("允许 IP 粗定位（ipwho.is，按网络估计，VPN 可能不准）", "Allow IP rough locate (ipwho.is; network estimate, VPN may skew)")));
    var rowMode = elOf("div", "zu-pet3-env-row");
    var modeManual = document.createElement("input");
    modeManual.type = "radio"; modeManual.name = "zu-pet3-env-mode";
    var modeIp = document.createElement("input");
    modeIp.type = "radio"; modeIp.name = "zu-pet3-env-mode";
    rowMode.appendChild(modeManual);
    rowMode.appendChild(document.createTextNode(t("手动城市", "Manual city")));
    rowMode.appendChild(modeIp);
    rowMode.appendChild(document.createTextNode(t("IP 粗定位", "IP locate")));
    var cityRow = elOf("div", "zu-pet3-env-row zu-pet3-env-cityrow");
    var cityInput = document.createElement("input");
    cityInput.type = "text";
    cityInput.maxLength = 80;
    cityInput.placeholder = t("城市名，如 北京 / Beijing", "City, e.g. Beijing");
    var queryBtn = elOf("button", "zu-pet3-env-btn", t("查询", "Query"));
    var cancelBtn = elOf("button", "zu-pet3-env-btn zu-pet3-env-btn-ghost", t("取消", "Cancel"));
    cityRow.appendChild(cityInput);
    cityRow.appendChild(queryBtn);
    cityRow.appendChild(cancelBtn);
    var candBox = elOf("div", "zu-pet3-env-cands");
    var statusLine = elOf("div", "zu-pet3-env-status");
    var viewBox = elOf("div", "zu-pet3-env-view");   // v594 结果卡：没有视图时不占位
    var attr = elOf("div", "zu-pet3-env-attr", ZU_PET_ENV_ATTR);
    var revoke = elOf("button", "zu-pet3-env-btn zu-pet3-env-btn-ghost", t("撤销同意并清除缓存", "Revoke consent & clear cache"));
    box.appendChild(head);
    box.appendChild(note);
    box.appendChild(rowLookup);
    box.appendChild(rowIp);
    box.appendChild(rowMode);
    box.appendChild(cityRow);
    box.appendChild(statusLine);
    box.appendChild(candBox);
    box.appendChild(viewBox);
    box.appendChild(attr);
    box.appendChild(revoke);
    sectionEl.appendChild(box);
    st.els = {
      box: box, lookupCb: lookupCb, ipCb: ipCb, modeManual: modeManual, modeIp: modeIp,
      cityRow: cityRow, cityInput: cityInput, queryBtn: queryBtn, cancelBtn: cancelBtn,
      candBox: candBox, status: statusLine, view: viewBox,
    };

    lookupCb.addEventListener("change", function () {
      setConsent({ "weather.lookupConsent": lookupCb.checked === true }, function () { envGet(); });
    });
    ipCb.addEventListener("change", function () {
      setConsent({ "weather.ipConsent": ipCb.checked === true }, function () { envGet(); });
    });
    modeManual.addEventListener("change", function () {
      if (modeManual.checked) setConsent({ "weather.mode": "manual" }, function () { syncMode("manual"); });
    });
    modeIp.addEventListener("change", function () {
      if (modeIp.checked) setConsent({ "weather.mode": "ip" }, function () { syncMode("ip"); });
    });
    queryBtn.addEventListener("click", function () {
      var mode = st.els && st.els.modeIp && st.els.modeIp.checked ? "ip" : "city";
      st.city = String(cityInput.value || "").trim();
      renderCandidates(null);
      saveCity(st.city);   // 落盘：右键菜单「查询天气」读的就是 weather.city
      /* 这个城市名以前点选过候选（含主进程重启之前）：直接带上坐标，不再问一遍 */
      var usePick = mode === "city" ? rememberedPick(st.city) : null;
      query(mode, st.city, function (res) { renderCandidates(res && res.ok === false && res.candidates ? res.candidates : null); }, usePick);
    });
    cancelBtn.addEventListener("click", function () { cancel(); });
    revoke.addEventListener("click", function () {
      setConsent({ "weather.lookupConsent": false, "weather.ipConsent": false, "weather.chatContextConsent": false }, function () {
        st.view = null; st.fetchedAt = 0; st.stale = false;
        forgetPicks();   // 撤销 = 天气相关的记忆全清（含同名地点的点选；选错了也靠它重来）
        setState("idle");
        envGet();
      });
    });

    st.viewSig = "";   // 新挂的结果卡是空节点：重绘签名随挂载复位，按当前视图重画（否则重挂后结果卡空白）
    /* cfg 订阅：同意/模式在别的窗变化时同步本地镜像（缓存清理由主进程 sync 负责）。 */
    if (typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.onCfg === "function") {
      st.unsubCfg = zuPetBhv.onCfg(function (doc) {
        applyCfgDoc(doc);
        syncMode(cfgMode(doc));
      });
    }
    /* 订阅不重放现值：挂载按 sidecar 现值回填一次（v594 修复）。此前这里写死「手动城市」——已是 IP 粗定位的用户
       重开面板看到的是手动城市被选中、城市输入框露出来，点查询按城市模式发；已存城市也没预填进输入框。 */
    var doc0 = cfgDoc();
    if (doc0) applyCfgDoc(doc0);
    syncMode(cfgMode(doc0));
    setState(st.state === "idle" ? "idle" : st.state);
    envGet();
    return box;
  }

  function renderCandidates(cands) {
    if (!st.els) return;
    var box = st.els.candBox;
    while (box.firstChild) box.removeChild(box.firstChild);
    if (!cands || !cands.length) return;
    var title = elOf("div", "zu-pet3-env-cands-title", t("同名地点较多，请选择：", "Multiple matches — pick one:"));
    box.appendChild(title);
    for (var i = 0; i < cands.length && i < 5; i++) {
      (function (c) {
        var label = c.name + (c.admin1 ? " · " + c.admin1 : "") + (c.country ? " · " + c.country : "");
        var b = elOf("button", "zu-pet3-env-cand", label);
        b.addEventListener("click", function () {
          renderCandidates(null);
          st.city = c.name;
          if (st.els && st.els.cityInput) st.els.cityInput.value = c.name;
          saveCity(c.name);
          rememberPick(c.name, c);
          /* 带上这一候选的坐标重查；仍是 ambiguous（如主进程重启后候选缓存丢了）就把候选重新列出来 */
          query("city", c.name, function (res) {
            renderCandidates(res && res.ok === false && res.candidates ? res.candidates : null);
          }, c);
        });
        box.appendChild(b);
      })(cands[i]);
    }
  }

  function unmountSettings() {
    if (st.unsubCfg) { try { st.unsubCfg(); } catch (e) { } st.unsubCfg = null; }
    if (st.els && st.els.box && st.els.box.parentNode) { try { st.els.box.parentNode.removeChild(st.els.box); } catch (e) { } }
    st.els = null;
  }

  function dispose() {
    st.disposed = true;
    st.busy = false;
    unmountSettings();
    st.view = null;
  }

  return {
    status: status,
    query: query,
    cancel: cancel,
    cached: cached,
    pickFor: rememberedPick,
    showBubble: showBubble,
    mountSettings: mountSettings,
    unmountSettings: unmountSettings,
    dispose: dispose,
  };
})();
