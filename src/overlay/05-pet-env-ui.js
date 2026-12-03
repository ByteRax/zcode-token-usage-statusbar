/* ---------------------------------------------------------------------------
 * ZCode Pet 3.0 · 环境门面 zuPetEnv（specs/smart-pet-env-chat.md §5.2，F）
 * 文档级单例（模块级对象，仿 05-pet-client）。默认不发起任何查询；同意写入 sidecar
 * （经 zuPetBhv.setCfg，typeof 守卫）；请求经 zuPetClient.request（主 Agent 公开该方法，
 * 缺失 → 状态「需完全重启后可用」）。设置面板内容经 mountSettings(el) 挂（B 的分区调用）。
 * 署名 "Weather data by Open-Meteo.com"（CC BY 4.0）恒显示。顶层零副作用（只有 var/function
 * 声明与单例赋值）；全部动态文本 textContent；无定时器、无 scroll/resize 监听。
 * ------------------------------------------------------------------------- */

var zuPetEnv = (function () {
  var st = {
    view: null, stale: false, fetchedAt: 0, source: null, approximate: false,
    consent: { lookup: false, ip: false, chatContext: false },
    state: "idle", busy: false, candidates: null, city: "",
    unsubCfg: null, els: null, disposed: false,
  };

  function client() {
    return typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.request === "function" ? zuPetClient : null;
  }
  function bhv() {
    return typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.setCfg === "function" ? zuPetBhv : null;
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
  }

  function mapErrToState(err) {
    if (err === "consent_required") return "consent";
    if (err === "rate_limited") return "rate_limited";
    if (err === "timeout") return "timeout";
    if (err === "network") return "network";
    if (err === "not_found") return "not_found";
    if (err === "cancelled") return "cancelled";
    return "unavailable";
  }

  function applyCfgDoc(doc) {
    var w = doc && typeof doc === "object" && !Array.isArray(doc) && doc.weather && typeof doc.weather === "object" && !Array.isArray(doc.weather) ? doc.weather : {};
    st.consent.lookup = w.lookupConsent === true;
    st.consent.ip = w.ipConsent === true;
    st.consent.chatContext = w.chatContextConsent === true;
    st.city = typeof w.city === "string" && w.city ? w.city : "";
    refreshControls();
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

  /* 与 sidecar weather.mode 同步单选态（manual|ip）。 */
  function syncMode(mode) {
    if (!st.els) return;
    var ip = mode === "ip";
    if (st.els.modeIp) st.els.modeIp.checked = ip;
    if (st.els.modeManual) st.els.modeManual.checked = !ip;
    if (st.els.cityRow) st.els.cityRow.style.display = ip ? "none" : "";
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
          if (st.state !== "loading") setState(res.stale ? "stale" : "ok");
        } else if (st.state !== "loading" && st.state !== "ok") {
          setState(st.state === "idle" ? "idle" : st.state);
        }
        if (res.mode != null) syncMode(res.mode);   // 服务端带 mode 时同步单选态（get 现无此字段，防御性）
        refreshControls();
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

  function query(mode, city, done) {
    if (st.disposed) return done && done({ ok: false, error: "unavailable" });
    var c = client();
    if (!c) { setState("unavailable"); return done && done({ ok: false, error: "unavailable" }); }
    if (st.busy) return done && done({ ok: false, error: "busy" });
    if (!st.consent.lookup) { setState("consent"); return done && done({ ok: false, error: "consent_required" }); }
    if (mode === "ip" && !st.consent.ip) { setState("consent"); return done && done({ ok: false, error: "consent_required" }); }
    st.busy = true;
    setState("loading");
    refreshControls();
    var payload = { mode: mode === "ip" ? "ip" : "city" };
    if (payload.mode === "city") payload.city = String(city || "");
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
    var attr = elOf("div", "zu-pet3-env-attr", "Weather data by Open-Meteo.com (CC BY 4.0)");
    var revoke = elOf("button", "zu-pet3-env-btn zu-pet3-env-btn-ghost", t("撤销同意并清除缓存", "Revoke consent & clear cache"));
    box.appendChild(head);
    box.appendChild(note);
    box.appendChild(rowLookup);
    box.appendChild(rowIp);
    box.appendChild(rowMode);
    box.appendChild(cityRow);
    box.appendChild(candBox);
    box.appendChild(statusLine);
    box.appendChild(attr);
    box.appendChild(revoke);
    sectionEl.appendChild(box);
    st.els = {
      box: box, lookupCb: lookupCb, ipCb: ipCb, modeManual: modeManual, modeIp: modeIp,
      cityRow: cityRow, cityInput: cityInput, queryBtn: queryBtn, cancelBtn: cancelBtn,
      candBox: candBox, status: statusLine,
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
      query(mode, st.city, function (res) { renderCandidates(res && res.ok === false && res.candidates ? res.candidates : null); });
    });
    cancelBtn.addEventListener("click", function () { cancel(); });
    revoke.addEventListener("click", function () {
      setConsent({ "weather.lookupConsent": false, "weather.ipConsent": false, "weather.chatContextConsent": false }, function () {
        st.view = null; st.fetchedAt = 0; st.stale = false;
        setState("idle");
        envGet();
      });
    });

    /* cfg 订阅：同意/模式在别的窗变化时同步本地镜像（缓存清理由主进程 sync 负责）。 */
    if (typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.onCfg === "function") {
      st.unsubCfg = zuPetBhv.onCfg(function (doc) {
        applyCfgDoc(doc);
        syncMode(doc && doc.weather && doc.weather.mode === "ip" ? "ip" : "manual");
      });
    }
    syncMode("manual");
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
          query("city", c.name, null);   // 严格同名+国家重查（服务端按候选信息消歧）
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
    showBubble: showBubble,
    mountSettings: mountSettings,
    unmountSettings: unmountSettings,
    dispose: dispose,
  };
})();
