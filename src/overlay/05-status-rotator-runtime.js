  /* ---------- 默认配置与归一化 ---------- */
  function defaultRotatorConfig() {
    return {
      /* 2026-11-09 用户规格：默认关闭（新用户/未写过设置的用户不自动启用；
       * 显式开/关过的存量配置经 loadRotatorConfig 的布尔覆盖原样保留） */
      enabled: false,
      labelSource: "phrases", // "phrases" | "host"
      /* 2026-11-14 用户规格：轮播接管 label 时在其后
       * 追加宿主同款「工作中 X 分 X 秒」时长文案；默认开启（显式 false 过的存量配置经布尔守卫
       * 原样保留）。悬停 tooltip（data-tip）独立于此开关恒随轮播。 */
      appendWorkDuration: true,
      /* 2026-11-23 用户规格（status-rotator-work-duration.md（git 历史） 实时速度段）：phrases 接管
       * label 时在时长后追加「X t/s」（与 {tps} 占位符同源取值链）；无有效速率整段缺席不伪造 0 */
      appendLiveSpeed: true,
      intervalMs: 3500,
      typeSpeedMs: 28,
      longAfterMs: 30000,
      weightedRandom: true,
      antiRepeat: { recentLimit: 6, persist: false },
      enabledPacks: ZU_ROTATOR_PACK_META.map(function (m) { return m.id; }),
      knownPackIds: ZU_ROTATOR_PACK_META.map(function (m) { return m.id; }),   /* 用户已见过的包集合：META 新增包对存量配置一次性补开，之后显式关包不再被补回 */
      activePreset: "default",
      scheduleEnabled: false,
      schedule: [
        { days: [1, 2, 3, 4, 5], hours: "9-18", preset: "work-focus" },
        { days: [0, 1, 2, 3, 4, 5, 6], hours: "23-5", preset: "late-night" }
      ],
      customPhrases: {
        zh: { thinking: [], running: [], long: [] },
        en: { thinking: [], running: [], long: [] }
      },
      appearance: {
        /* 用户规格默认（2026-11-06 晚二次改定）= 「无」主题（applyAppearanceThemePreset("none") 产物：
         * 无流光渐变/无尾巴炫彩/无辉光/无动效——标签回落宿主原生灰 shimmer、鲸鱼 currentColor；
         * gradient 色板保留经典值仅作启用后的初始色，enabled:false 时不消费） */
        theme: "none", // "none" | "classic" | "neon" | "terminal" | "candy" | "glitch"
        fontSizePx: 0, // 0 = follow host
        fontWeight: "500",
        glow: false,
        glowColor: "rgba(87, 200, 255, 0.4)",
        animation: "none", // "none" | "breathe" | "glitch"
        gradient: {
          enabled: false,
          mode: "auto", // "auto" | "night" | "day"
          direction: "ltr", // "ltr" | "rtl"
          speed: 3.2,
          nightColors: ["#ff6b6b", "#feca57", "#48dbfb", "#ff9ff3", "#54a0ff"],
          dayColors: ["#d63031", "#e17055", "#0984e3", "#6c5ce7", "#00b894"]
        }
      },
      whaleTail: true,
      whaleTailRainbow: false,   /* 「无」主题语义：无炫彩填充（勾选框可开回） */
      whaleTailMotion: {
        enabled: true,
        action: "random", // "wag" | "sway" | "twist" | "official" | "random"
        randomActions: ["wag", "sway", "twist", "official"],
        speedMode: "tps", // "tps" | "fixed"
        fixedSpeedHz: 0.85,
        officialRecommendedSpeed: true,
        toolSwitchEnabled: true,
        toolSwitchChance: 0.65,
        tpsTiers: [
          { minTps: 0, speedHz: 0.45 },
          { minTps: 15, speedHz: 0.85 },
          { minTps: 40, speedHz: 1.25 },
          { minTps: 80, speedHz: 1.75 },
          { minTps: 150, speedHz: 2.35 }
        ]
      },
    };
  }

  function clampNum(v, lo, hi, dflt) {
    var n = Number(v);
    if (!isFinite(n)) return dflt;
    return Math.max(lo, Math.min(hi, n));
  }

  function loadRotatorConfig() {
    var base = defaultRotatorConfig();
    try {
      var raw = JSON.parse(ls(ZU_ROTATOR_LS_KEY, "null"));
      if (!raw || typeof raw !== "object") return base;
      if (typeof raw.enabled === "boolean") base.enabled = raw.enabled;
      if (raw.labelSource === "phrases" || raw.labelSource === "host") base.labelSource = raw.labelSource;
      if (typeof raw.appendWorkDuration === "boolean") base.appendWorkDuration = raw.appendWorkDuration;
      if (typeof raw.appendLiveSpeed === "boolean") base.appendLiveSpeed = raw.appendLiveSpeed;
      base.intervalMs = Math.round(clampNum(raw.intervalMs, 500, 60000, base.intervalMs));
      base.typeSpeedMs = Math.round(clampNum(raw.typeSpeedMs, 0, 200, base.typeSpeedMs));
      base.longAfterMs = Math.round(clampNum(raw.longAfterMs, 5000, 600000, base.longAfterMs));
      if (typeof raw.weightedRandom === "boolean") base.weightedRandom = raw.weightedRandom;
      if (raw.antiRepeat && typeof raw.antiRepeat === "object") {
        base.antiRepeat.recentLimit = Math.round(clampNum(raw.antiRepeat.recentLimit, 0, 50, base.antiRepeat.recentLimit));
        if (typeof raw.antiRepeat.persist === "boolean") base.antiRepeat.persist = raw.antiRepeat.persist;
      }
      if (Array.isArray(raw.enabledPacks)) {
        base.enabledPacks = raw.enabledPacks.filter(function (id) {
          return typeof id === "string" && Object.prototype.hasOwnProperty.call(ZU_ROTATOR_PACK_BY_ID, id);
        });
        /* 规则 30 旧偏好兼容：引用已移除词包的 id 一律丢弃；清洗后为空（确有 id 被丢弃）则回退
         * 默认包。用户显式清空的 []（未丢弃任何 id）保持为空——词池只剩自定义短语与兜底句。
         * 回退只在内存，不落盘、不迁移其它字段。 */
        if (!base.enabledPacks.length && raw.enabledPacks.length) base.enabledPacks = [ZU_ROTATOR_DEFAULT_PACK_ID];
      }
      /* 新增词包对存量配置默认开启（一次性补开；规则 30 瘦身后 META 仅 coding，当前无新增 id）：
       * 无 knownPackIds 的旧配置以默认包作 seen 种子——coding 早于 knownPackIds 字段就已内置，
       * 这类配置必然见过它，不会被补回；带集合的配置只补 META 新增 id——此后用户显式关包保存回
       * knownPackIds，永不被补回。
       * 补开发生即落盘（不能等下次设置保存：从不碰设置的存量用户会每次重载重复合并）。 */
      var metaPackIds = ZU_ROTATOR_PACK_META.map(function (m) { return m.id; });
      var seenPackIds = Array.isArray(raw.knownPackIds)
        ? raw.knownPackIds.filter(function (id) { return typeof id === "string"; })
        : [ZU_ROTATOR_DEFAULT_PACK_ID];
      var merged = false;
      metaPackIds.forEach(function (id) {
        if (seenPackIds.indexOf(id) < 0 && base.enabledPacks.indexOf(id) < 0) {
          base.enabledPacks.push(id);
          merged = true;
        }
      });
      base.knownPackIds = metaPackIds.slice();
      if (typeof raw.activePreset === "string" && raw.activePreset) base.activePreset = raw.activePreset;
      if (typeof raw.scheduleEnabled === "boolean") base.scheduleEnabled = raw.scheduleEnabled;
      if (Array.isArray(raw.schedule)) base.schedule = raw.schedule;
      if (raw.customPhrases && typeof raw.customPhrases === "object") {
        ["zh", "en"].forEach(function (loc) {
          if (raw.customPhrases[loc] && typeof raw.customPhrases[loc] === "object") {
            ["thinking", "running", "long"].forEach(function (ph) {
              if (Array.isArray(raw.customPhrases[loc][ph])) base.customPhrases[loc][ph] = raw.customPhrases[loc][ph];
            });
          }
        });
      }
      if (raw.appearance && typeof raw.appearance === "object") {
        var ap = raw.appearance;
        if (ap.theme && Object.prototype.hasOwnProperty.call(ZU_APPEARANCE_THEMES, ap.theme)) base.appearance.theme = ap.theme;   /* 白名单（hasOwnProperty 防原型链旁路）：手改 LS 脏值回落默认，不进配置 */
        base.appearance.fontSizePx = Math.round(clampNum(ap.fontSizePx, 0, 32, base.appearance.fontSizePx));
        if (typeof ap.fontWeight === "string") base.appearance.fontWeight = ap.fontWeight;
        if (typeof ap.glow === "boolean") base.appearance.glow = ap.glow;
        if (typeof ap.glowColor === "string") base.appearance.glowColor = ap.glowColor;
        if (ap.animation === "none" || ap.animation === "breathe" || ap.animation === "glitch") base.appearance.animation = ap.animation;
        if (ap.gradient && typeof ap.gradient === "object") {
          var gr = ap.gradient;
          if (typeof gr.enabled === "boolean") base.appearance.gradient.enabled = gr.enabled;
          if (gr.mode === "auto" || gr.mode === "night" || gr.mode === "day") base.appearance.gradient.mode = gr.mode;
          if (gr.direction === "ltr" || gr.direction === "rtl") base.appearance.gradient.direction = gr.direction;
          base.appearance.gradient.speed = clampNum(gr.speed, 0.5, 20, base.appearance.gradient.speed);
          if (Array.isArray(gr.nightColors) && gr.nightColors.length >= 2) base.appearance.gradient.nightColors = gr.nightColors;
          if (Array.isArray(gr.dayColors) && gr.dayColors.length >= 2) base.appearance.gradient.dayColors = gr.dayColors;
        }
      }
      if (typeof raw.whaleTail === "boolean") base.whaleTail = raw.whaleTail;
      if (typeof raw.whaleTailRainbow === "boolean") base.whaleTailRainbow = raw.whaleTailRainbow;
      if (raw.whaleTailMotion && typeof raw.whaleTailMotion === "object") {
        var wm = raw.whaleTailMotion;
        if (typeof wm.enabled === "boolean") base.whaleTailMotion.enabled = wm.enabled;
        if (wm.action === "wag" || wm.action === "sway" || wm.action === "twist" || wm.action === "official" || wm.action === "random") {
          base.whaleTailMotion.action = wm.action;
        }
        if (Array.isArray(wm.randomActions) && wm.randomActions.length) {
          var validActs = wm.randomActions.filter(function (a) { return a === "wag" || a === "sway" || a === "twist" || a === "official"; });
          if (validActs.length) base.whaleTailMotion.randomActions = validActs;
        }
        if (wm.speedMode === "tps" || wm.speedMode === "fixed") base.whaleTailMotion.speedMode = wm.speedMode;
        base.whaleTailMotion.fixedSpeedHz = clampNum(wm.fixedSpeedHz, 0.1, 4.0, base.whaleTailMotion.fixedSpeedHz);
        if (typeof wm.officialRecommendedSpeed === "boolean") base.whaleTailMotion.officialRecommendedSpeed = wm.officialRecommendedSpeed;
        if (typeof wm.toolSwitchEnabled === "boolean") base.whaleTailMotion.toolSwitchEnabled = wm.toolSwitchEnabled;
        base.whaleTailMotion.toolSwitchChance = clampNum(wm.toolSwitchChance, 0, 1, base.whaleTailMotion.toolSwitchChance);
        if (Array.isArray(wm.tpsTiers) && wm.tpsTiers.length) base.whaleTailMotion.tpsTiers = wm.tpsTiers;
      }
      /* 补开落盘必须放在全部用户字段合并之后：v1.5.30 起 META 含远程扩展包，存量配置首次见到新包即
       * merged=true，若在合并中途落盘，customPhrases/appearance/whaleTail/schedule/activePreset 仍是
       * 默认值，会被永久写掉（内存返回值当次正常，下次重载才暴露）。放在 try 内末尾还能保证合并中途
       * 抛异常时不落盘。 */
      if (merged) {
        try { lsSet(ZU_ROTATOR_LS_KEY, JSON.stringify(base)); } catch (e) { }
      }
    } catch (e) { }
    return base;
  }

  /* ---------- 扩展词包装载：远程下载（默认）+ ⚙ 导入（v524） ----------
   * 每代求值装载一次：window.__zusageExtraPacksSticky 跨代际复用（热重载不重下、不重登记）；
   * localStorage（zusage3.rotatorExtra）跨会话持久，读取时重新过校验。零定时器：远程 TTL（1 天，2026-12-06 由 7 天调短）
   * 只在注入/导航时惰性检查；全部源失败静默留旧缓存，下次注入重试；import 来源的缓存不被远程
   * 覆盖、也不再自动下载。新到达的包经 loadRotatorConfig 既有 knownPackIds 一次性补开默认启用。 */
  function zuRotReadExtraStore() {
    try {
      var d = JSON.parse(ls(ZU_ROTATOR_EXTRA_LS_KEY, "null"));
      if (!d || typeof d !== "object") return null;
      var packs = zuRotValidExtraPackSet(d.packs);
      if (!packs.length) return null;
      return {
        at: (typeof d.at === "number" && isFinite(d.at) && d.at > 0) ? d.at : 0,
        src: d.src === "import" ? "import" : "remote",
        packs: packs
      };
    } catch (e) { return null; }
  }

  function zuRotWriteExtraStore(src, packs) {
    try {
      lsSet(ZU_ROTATOR_EXTRA_LS_KEY, JSON.stringify({ v: 1, at: Date.now(), src: src, packs: packs }));
      lsSet(ZU_ROTATOR_EXTRA_FAIL_LS_KEY, "");
    } catch (e) { }
  }

  /* 全源失败标记：状态行据此给出失败原因（单条标量消息，非逐包清单）；下次成功装载即清。 */
  function zuRotNoteExtraFetchFailure(msg) {
    try { lsSet(ZU_ROTATOR_EXTRA_FAIL_LS_KEY, JSON.stringify({ v: 1, at: Date.now(), msg: String(msg || "fetch failed").slice(0, 120) })); } catch (e) { }
  }

  /* 远程/导入包到达（登记有新增）时：随 loadRotatorConfig 的既有补开启用，并刷新运行态与面板。 */
  function zuRotApplyExtraPacks(src, packs) {
    var added = zuRotRegisterExtraPacks(packs);
    if (!added.length) return added;
    try { window.__zusageExtraPacksSticky = { src: src, packs: ZU_ROTATOR_EXTRA_PACKS.slice() }; } catch (e) { }
    rotatorCfg = loadRotatorConfig();
    updateRotatorStylesheet();
    rotatorMasterTick();
    renderRotPreview();
    zuRotRefreshPackGrid();
    return added;
  }

  /* 响应体体积帽（与导入链的文件帽同值）：渲染端首条外链，被劫持 / 故障的 CDN 返回数百 MB 时不能整体读进内存再 parse。
   * 三层：Content-Length 头超帽 → 不读体直接拒；带 body 流 → 流式读、累计超帽即 abort；既无头也无流（旧运行时）→ text() 后按字节兜底。 */
  var ZU_ROTATOR_EXTRA_MAX_BYTES = 8 * 1024 * 1024;
  function zuRotReadCapped(r, ctl) {
    var over = new Error("payload too large");
    var declared = null;
    try { declared = r && r.headers && typeof r.headers.get === "function" ? r.headers.get("content-length") : null; } catch (e) { declared = null; }
    if (declared !== null && declared !== "" && isFinite(parseInt(declared, 10)) && parseInt(declared, 10) > ZU_ROTATOR_EXTRA_MAX_BYTES) {
      if (ctl) { try { ctl.abort(); } catch (e) { } }
      return Promise.reject(over);
    }
    var reader = null;
    try { reader = r && r.body && typeof r.body.getReader === "function" ? r.body.getReader() : null; } catch (e) { reader = null; }
    if (!reader) {
      return r.text().then(function (txt) {
        var n = txt.length;
        /* 无 TextEncoder 的 realm（精简 VM 沙箱）按「字符数 × 3」保守估 UTF-8 上界（BMP 内每码元最多 3 字节） */
        if (typeof TextEncoder === "function") { try { n = new TextEncoder().encode(txt).length; } catch (e) { n = txt.length * 3; } }
        else n = txt.length * 3;
        if (n > ZU_ROTATOR_EXTRA_MAX_BYTES) throw over;
        return txt;
      });
    }
    var chunks = [], total = 0;
    var pump = function () {
      return reader.read().then(function (step) {
        if (step && step.done) return;
        var v = step && step.value;
        total += v && typeof v.byteLength === "number" ? v.byteLength : 0;
        if (total > ZU_ROTATOR_EXTRA_MAX_BYTES) {
          if (ctl) { try { ctl.abort(); } catch (e) { } }
          try { if (reader.cancel) return reader.cancel().then(function () { throw over; }, function () { throw over; }); } catch (e) { }
          throw over;
        }
        chunks.push(v);
        return pump();
      });
    };
    return pump().then(function () {
      var out = "";
      if (typeof TextDecoder === "function") {
        try {
          var dec = new TextDecoder("utf-8"), merged = new Uint8Array(total), off = 0;
          for (var i = 0; i < chunks.length; i++) { merged.set(chunks[i], off); off += chunks[i].byteLength; }
          out = dec.decode(merged);
          return out;
        } catch (e) { }
      }
      for (var j = 0; j < chunks.length; j++) out += String.fromCharCode.apply(null, chunks[j]);
      try { return decodeURIComponent(escape(out)); } catch (e2) { return out; }
    });
  }

  /* 下载链：多源串行回退，单源 10s 超时（AbortController，结算即清并 unref，无遗留定时器）。 */
  function zuRotFetchExtraPacks() {
    if (typeof fetch !== "function") return;
    var i = 0, lastErr = "fetch unavailable";
    var tryNext = function () {
      if (i >= ZU_ROTATOR_EXTRA_PACK_URLS.length) { zuRotNoteExtraFetchFailure(lastErr); return; }
      var url = ZU_ROTATOR_EXTRA_PACK_URLS[i++];
      var timer = null, done = false;
      var settle = function () { if (timer) { clearTimeout(timer); timer = null; } done = true; };
      try {
        var ctl = typeof AbortController === "function" ? new AbortController() : null;
        var p = fetch(url, ctl ? { signal: ctl.signal } : undefined);
        timer = setTimeout(function () { try { if (ctl) ctl.abort(); } catch (e) { } }, 10000);
        if (typeof timer.unref === "function") timer.unref();
        p.then(function (r) {
          if (!r || !r.ok) throw new Error("http " + (r && r.status));
          return zuRotReadCapped(r, ctl);
        }).then(function (txt) {
          if (done) return;
          settle();
          var packs = [];
          try { packs = zuRotValidExtraPackSet((JSON.parse(txt) || {}).packs); } catch (e) { packs = []; }
          if (!packs.length) { lastErr = "invalid payload"; tryNext(); return; }      /* 形状不对：当次失败，保留旧缓存 */      /* 形状不对：当次失败，保留旧缓存 */
          zuRotWriteExtraStore("remote", packs);
          zuRotApplyExtraPacks("remote", packs);
        }).catch(function (e) {
          if (done) return;
          settle();
          lastErr = (e && e.message) ? String(e.message).slice(0, 80) : "network error";
          tryNext();
        });
      } catch (e) { settle(); lastErr = (e && e.message) ? String(e.message).slice(0, 80) : "fetch threw"; tryNext(); }
    };
    tryNext();
  }

  function zuRotBootExtraPacks() {
    var sticky = null;
    try { sticky = window.__zusageExtraPacksSticky; } catch (e) { }
    if (sticky && sticky.packs && sticky.packs.length) { zuRotRegisterExtraPacks(sticky.packs); return; }
    var st = zuRotReadExtraStore();
    if (st) {
      zuRotRegisterExtraPacks(st.packs);     /* 静默登记：随下的 loadRotatorConfig() 走既有清洗与补开 */
      try { window.__zusageExtraPacksSticky = { src: st.src, packs: ZU_ROTATOR_EXTRA_PACKS.slice() }; } catch (e) { }
      if (st.src === "import") return;
      if (st.at && Date.now() - st.at < ZU_ROTATOR_EXTRA_TTL_MS) return;
    }
    zuRotFetchExtraPacks();
  }
  zuRotBootExtraPacks();

  var rotatorCfg = loadRotatorConfig();
  function saveRotatorConfig() {
    lsSet(ZU_ROTATOR_LS_KEY, JSON.stringify(rotatorCfg));
  }

  /* ---------- 排程与预设解析 ---------- */
  function matchHourWindow(hourWindow, curHour) {
    if (!hourWindow) return true;
    if (Array.isArray(hourWindow) && hourWindow.length === 2) {
      var s = Number(hourWindow[0]), e = Number(hourWindow[1]);
      if (!isFinite(s) || !isFinite(e)) return true;
      return s <= e ? (curHour >= s && curHour < e) : (curHour >= s || curHour < e);
    }
    var m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(String(hourWindow).trim());
    if (!m) return true;
    var start = parseInt(m[1], 10), end = parseInt(m[2], 10);
    return start <= end ? (curHour >= start && curHour < end) : (curHour >= start || curHour < end);
  }

  function resolveEffectiveRotatorConfig(nowDate) {
    var d = nowDate || new Date();
    var presetId = rotatorCfg.activePreset;
    if (rotatorCfg.scheduleEnabled && Array.isArray(rotatorCfg.schedule)) {
      var day = d.getDay(), hr = d.getHours();
      for (var i = 0; i < rotatorCfg.schedule.length; i++) {
        var rule = rotatorCfg.schedule[i];
        if (!rule || !rule.preset) continue;
        var dayOk = !Array.isArray(rule.days) || !rule.days.length || rule.days.indexOf(day) >= 0;
        var hrOk = matchHourWindow(rule.hours, hr);
        if (dayOk && hrOk) { presetId = rule.preset; break; }
      }
    }
    return { cfg: rotatorCfg, activePresetId: presetId };
  }

  function applyRotatorPreset(presetId) {
    var p = ZU_ROTATOR_BUILTIN_PRESETS[presetId];
    if (!p) return false;
    rotatorCfg.activePreset = presetId;
    if (Array.isArray(p.enabledPacks)) rotatorCfg.enabledPacks = p.enabledPacks.slice();
    if (p.appearance && p.appearance.theme && ZU_APPEARANCE_THEMES[p.appearance.theme]) {
      applyAppearanceThemePreset(p.appearance.theme);
    }
    if (typeof p.whaleTail === "boolean") rotatorCfg.whaleTail = p.whaleTail;
    if (p.whaleTailMotion && typeof p.whaleTailMotion === "object") {
      if (typeof p.whaleTailMotion.enabled === "boolean") rotatorCfg.whaleTailMotion.enabled = p.whaleTailMotion.enabled;
      if (p.whaleTailMotion.action) rotatorCfg.whaleTailMotion.action = p.whaleTailMotion.action;
    }
    saveRotatorConfig();
    return true;
  }

  function applyAppearanceThemePreset(themeId) {
    var th = ZU_APPEARANCE_THEMES[themeId];
    if (!th) return false;
    rotatorCfg.appearance.theme = themeId;
    rotatorCfg.appearance.glow = !!th.glow;
    if (th.glowColor) rotatorCfg.appearance.glowColor = th.glowColor;
    rotatorCfg.appearance.animation = th.animation || "none";
    rotatorCfg.appearance.fontWeight = th.fontWeight || "500";
    if (typeof th.whaleTailRainbow === "boolean") rotatorCfg.whaleTailRainbow = th.whaleTailRainbow;
    if (th.gradient) {
      rotatorCfg.appearance.gradient.enabled = th.gradient.enabled !== false;
      rotatorCfg.appearance.gradient.mode = th.gradient.mode || "auto";
      rotatorCfg.appearance.gradient.speed = th.gradient.speed || 3.2;
      rotatorCfg.appearance.gradient.direction = th.gradient.direction || "ltr";
      if (th.gradient.nightColors) rotatorCfg.appearance.gradient.nightColors = th.gradient.nightColors.slice();
      if (th.gradient.dayColors) rotatorCfg.appearance.gradient.dayColors = th.gradient.dayColors.slice();
    }
    return true;
  }

  /* ---------- 自定义短语行语法解析 (文案 | 权重 | when:... | rarity:...) ---------- */
  function parsePhraseLine(line) {
    var s = String(line || "").trim();
    if (!s || s.charAt(0) === "#") return null;
    var parts = s.split("|").map(function (p) { return p.trim(); });
    var text = parts[0];
    if (!text) return null;
    var item = { text: text, weight: 1 };
    for (var i = 1; i < parts.length; i++) {
      var seg = parts[i];
      if (!seg) continue;
      if (/^\d+(?:\.\d+)?$/.test(seg)) {
        item.weight = clampNum(Number(seg), 0.1, 100, 1);
      } else if (seg.indexOf("rarity:") === 0) {
        item.rarity = clampNum(Number(seg.slice(7)), 0.01, 1, 1);
      } else if (seg.indexOf("when:") === 0) {
        var condStr = seg.slice(5).trim();
        var when = {};
        condStr.split(",").forEach(function (kv) {
          var eq = kv.indexOf("=");
          if (eq < 0) {
            var k0 = kv.trim();
            if (k0 === "tool" || k0 === "retry" || k0 === "pending" || k0 === "firstTurn") when[k0] = true;
          } else {
            var k = kv.slice(0, eq).trim(), v = kv.slice(eq + 1).trim();
            /* 键白名单（与 matchesPhraseWhen 消费集一致）：行语法的未知键直接丢弃——
             * 任意键名会经编辑器提示行拼进 innerHTML，是存储型注入面（review 修复） */
            if (k !== "tool" && k !== "retry" && k !== "pending" && k !== "firstTurn" && k !== "hour" && k !== "phase") return;
            if (v === "true") when[k] = true;
            else if (v === "false") when[k] = false;
            else if (/^\d+$/.test(v) && (k === "retry" || k === "pending")) when[k] = parseInt(v, 10);
            else when[k] = v;
          }
        });
        if (Object.keys(when).length) item.when = when;
      }
    }
    return item;
  }

  function formatPhraseLines(list) {
    if (!Array.isArray(list)) return "";
    return list.map(function (it) {
      if (typeof it === "string") return it;
      if (!it || typeof it.text !== "string") return "";
      var segs = [it.text];
      if (typeof it.weight === "number" && it.weight !== 1) segs.push(String(it.weight));
      if (it.when && typeof it.when === "object") {
        var ws = [];
        for (var k in it.when) {
          if (Object.prototype.hasOwnProperty.call(it.when, k)) ws.push(k + "=" + it.when[k]);
        }
        if (ws.length) segs.push("when:" + ws.join(","));
      }
      if (typeof it.rarity === "number" && it.rarity < 1) segs.push("rarity:" + it.rarity);
      return segs.join(" | ");
    }).filter(Boolean).join("\n");
  }

  /* ---------- 自定义短语可视化编辑器（主视图）+ 文本模式 + 按条定向预览 ----------
   * 存储协议不变：customPhrases 仍是解析后对象数组，可视化控件直接读写对象；
   * rotCpTextMode 切回行语法 textarea（formatPhraseLines 序列化、parsePhraseLine 照旧）。
   * DOM 查询一律类名（VM 测试 FakeElement 只支持类名/标签白名单），data-* 仅作数据载体。 */
  var rotCpTextMode = false;
  var rotCpPreview = null;   /* { ph, i, text } 按条预览锚：i 漂移时按 text 校验失配即清 */
  var rotCpLastTextEl = null;

  function rotCpEsc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  /* 17 个实时占位符说明（键与 formatRotatorPlaceholders 白名单一一对应，改一处必同步另一处） */
  var ZU_CP_PLACEHOLDERS = [
    { k: "elapsed",       zh: "任务已进行时长",     en: "Elapsed time",          ex: "1m 20s" },
    { k: "tps",           zh: "实时生成速度",       en: "Live speed (t/s)",      ex: "42.5" },
    { k: "model",         zh: "当前模型名",         en: "Model name",            ex: "GLM-5.3" },
    { k: "provider",      zh: "模型供应商",         en: "Provider name",         ex: "Z.ai" },
    { k: "running",       zh: "当前正在做的动作",   en: "Current action",        ex: "" },
    { k: "tools",         zh: "本轮已用工具次数",   en: "Tool calls this turn",  ex: "3" },
    { k: "pending",       zh: "排队中的任务数",     en: "Pending tasks",         ex: "0" },
    { k: "retry",         zh: "已重试次数",         en: "Retry count",           ex: "0" },
    { k: "retryMax",      zh: "最大重试次数",       en: "Max retries",           ex: "3" },
    { k: "retryProvider", zh: "正在重试的供应商",   en: "Provider being retried", ex: "API" },
    { k: "retryCode",     zh: "触发重试的错误码",   en: "Retry error code",      ex: "429" },
    { k: "phase",         zh: "阶段标识",           en: "Phase id",              ex: "running" },
    { k: "phaseLabel",    zh: "阶段名称",           en: "Phase label",           ex: "" },
    { k: "detail",        zh: "工具附带的详情",     en: "Tool detail",           ex: "" },
    { k: "locale",        zh: "界面语言",           en: "Locale",                ex: "zh" },
    { k: "date",          zh: "今天日期",           en: "Today's date",          ex: "2026-11-07" },
    { k: "time",          zh: "当前时间",           en: "Current time",          ex: "14:30:00" }
  ];

  function rotCpLoc() {
    return state.lang === "en" ? "en" : "zh";
  }

  function rotCpArr(ph) {
    var locCfg = rotatorCfg.customPhrases && rotatorCfg.customPhrases[rotCpLoc()];
    return locCfg && Array.isArray(locCfg[ph]) ? locCfg[ph] : [];
  }

  function rotCpItemOf(ph, i) {
    var it = rotCpArr(ph)[i];
    if (it && typeof it === "object" && typeof it.text === "string") return it;
    if (typeof it === "string") return { text: it };
    return null;
  }

  /* 纯函数：可视化控件值 → 存储对象。prev 的 when 中可视化表达不了的键（pending/hour/phase）
   * 透传保留；显式 false 的 tool/firstTurn/retry 属手写高级语法（「仅无工具时」「仅非首轮」等），
   * 可视化未勾选不视为清除——原样保留，真要删除请回文本模式（提示行同口径）。 */
  function rotCpBuildItem(prev, ctl) {
    var item = { text: String(ctl.text == null ? "" : ctl.text).trim() };
    var w = parseFloat(ctl.weight);
    if (isFinite(w) && w !== 1) item.weight = clampNum(w, 0.1, 100, 1);
    var r = parseFloat(ctl.rarity);
    if (isFinite(r) && r < 100) item.rarity = clampNum(r, 1, 100, 100) / 100;
    var prevWhen = prev && prev.when && typeof prev.when === "object" ? prev.when : null;
    var when = {};
    if (prevWhen) {
      ["pending", "hour", "phase"].forEach(function (k) {
        if (prevWhen[k] !== undefined) when[k] = prevWhen[k];
      });
    }
    if (ctl.retry) {
      var rn = parseInt(ctl.retryNum, 10);
      when.retry = (isFinite(rn) && rn > 0) ? rn : true;
    } else if (prevWhen && prevWhen.retry === false) {
      when.retry = false;
    }
    if (ctl.tool) {
      var tn = String(ctl.toolName == null ? "" : ctl.toolName).trim();
      when.tool = tn || true;
    } else if (prevWhen && prevWhen.tool === false) {
      when.tool = false;
    }
    if (ctl.first) when.firstTurn = true;
    else if (prevWhen && prevWhen.firstTurn === false) when.firstTurn = false;
    if (Object.keys(when).length) item.when = when;
    return item;
  }

  function rotCpRowHtml(ph, i) {
    var it = rotCpItemOf(ph, i) || {};
    var when = it.when && typeof it.when === "object" ? it.when : {};
    var toolName = typeof when.tool === "string" ? when.tool : "";
    var retryNum = typeof when.retry === "number" ? when.retry : 0;
    var rarityPct = (typeof it.rarity === "number" && it.rarity > 0 && it.rarity < 1) ? Math.round(it.rarity * 100) : 100;
    var hidden = [];
    for (var k in when) {
      if (!Object.prototype.hasOwnProperty.call(when, k)) continue;
      if (k === "tool" || k === "firstTurn" || k === "retry") {
        if (when[k] === false) hidden.push(k + "=false");
      } else {
        hidden.push(k);
      }
    }
    var advOpen = !!(hidden.length || when.tool !== undefined || when.firstTurn !== undefined || when.retry !== undefined || rarityPct < 100);
    var playing = !!(rotCpPreview && rotCpPreview.ph === ph && rotCpPreview.i === i && rotCpPreview.text === it.text);
    return '<div class="zu-rot-cp-row' + (playing ? " zu-rot-cp-playing" : "") + '" data-cp-ph="' + ph + '" data-cp-i="' + i + '">' +
      '<div class="zu-rot-cp-main">' +
        '<input type="text" class="zu-rot-cp-text" value="' + rotCpEsc(it.text) + '" placeholder="' + rotCpEsc(L("短语文案，可含 {elapsed} {tps} 等占位符（见下方说明）", "Phrase text with {elapsed}, {tps}... placeholders")) + '">' +
        '<label class="zu-rot-cp-wlabel zu-rot-tipt" data-tip="' + rotCpEsc(L("权重：数字越大越常出现（默认 1）", "Weight: higher = more frequent (default 1)")) + '">' + L("权重", "Wt") +
          '<input type="number" class="zu-rot-cp-weight" min="0.1" max="100" step="0.5" value="' + (typeof it.weight === "number" ? it.weight : 1) + '"></label>' +
        '<button type="button" class="zu-rot-btn zu-rot-cp-play zu-rot-tipt" data-tip="' + rotCpEsc(playing ? L("停止预览，恢复随机轮播", "Stop preview") : L("预览这条短语（打字机+占位符真实效果）", "Preview this phrase")) + '">' + (playing ? "■" : "▶") + '</button>' +
        '<button type="button" class="zu-rot-btn zu-rot-cp-adv zu-rot-tipt' + (advOpen ? " zu-rot-cp-adv-on" : "") + '" data-tip="' + rotCpEsc(L("高级：出现概率与显示条件", "Advanced: chance & conditions")) + '">⚙</button>' +
        '<button type="button" class="zu-rot-btn zu-rot-cp-del zu-rot-tipt" data-tip="' + rotCpEsc(L("删除这条短语", "Delete phrase")) + '">✕</button>' +
      '</div>' +
      '<div class="zu-rot-cp-advpanel"' + (advOpen ? "" : " hidden") + '>' +
        '<label class="zu-rot-cp-alabel zu-rot-tipt" data-tip="' + rotCpEsc(L("出现概率：低于 100% 时这条短语只会偶尔出现", "Chance: below 100% this phrase appears only occasionally")) + '">' + L("出现概率", "Chance") +
          '<input type="number" class="zu-rot-cp-rarity" min="1" max="100" step="5" value="' + rarityPct + '">%</label>' +
        '<label class="zu-rot-tipt" data-tip="' + rotCpEsc(L("只在模型正在执行工具（跑命令、读文件等）时出现", "Only while a tool is running")) + '"><input type="checkbox" class="zu-rot-cp-cb zu-rot-cp-toolcb"' + (when.tool ? " checked" : "") + '> ' + L("仅工具执行时", "Only while tool runs") + '</label>' +
        '<input type="text" class="zu-rot-cp-toolname" value="' + rotCpEsc(toolName) + '" placeholder="' + rotCpEsc(L("工具名包含，如 Bash（留空=任意工具）", "Tool name contains, e.g. Bash (empty = any)")) + '">' +
        '<label class="zu-rot-tipt" data-tip="' + rotCpEsc(L("只在本会话第一轮对话时出现", "Only on the first turn of this session")) + '"><input type="checkbox" class="zu-rot-cp-cb zu-rot-cp-firstcb"' + (when.firstTurn ? " checked" : "") + '> ' + L("仅第一轮对话", "First turn only") + '</label>' +
        '<label class="zu-rot-tipt" data-tip="' + rotCpEsc(L("只在请求失败重试时出现", "Only while retrying after a failure")) + '"><input type="checkbox" class="zu-rot-cp-cb zu-rot-cp-retrycb"' + (when.retry ? " checked" : "") + (retryNum ? ' data-num="' + retryNum + '"' : "") + '> ' + L("正在重试时", "While retrying") + '</label>' +
        (hidden.length ? '<em class="zu-rot-cp-note">' + rotCpEsc(L("此条还含高级条件（{k}）——可视化不展示，保存会保留，修改请用文本模式", "Extra advanced conditions ({k}) are kept on save; edit them in text mode")).replace("{k}", rotCpEsc(hidden.join("、"))) + '</em>' : "") +
      '</div>' +
    '</div>';
  }

  function rotCpListHtml(ph) {
    var arr = rotCpArr(ph);
    if (!arr.length) {
      return '<div class="zu-rot-cp-empty">' + rotCpEsc(L("还没有自定义短语，点上方「+ 添加」写一条；轮播仍会使用内置词包。", "No custom phrases yet. Click + Add above; built-in packs still rotate.")) + '</div>';
    }
    var rows = "";
    for (var i = 0; i < arr.length; i++) rows += rotCpRowHtml(ph, i);
    return rows;
  }

  function rotCpHelpersHtml() {
    var COMMON = { elapsed: "时长", tps: "速度", model: "模型", running: "动作", tools: "工具数", retry: "重试" };
    var COMMON_EN = { elapsed: "time", tps: "speed", model: "model", running: "action", tools: "tools", retry: "retry" };
    var chips = ZU_CP_PLACEHOLDERS.filter(function (p) { return COMMON[p.k]; }).map(function (p) {
      var tag = state.lang === "en" ? COMMON_EN[p.k] : COMMON[p.k];
      return '<button type="button" class="zu-rot-cp-chip zu-rot-tipt" data-cp-chip="{' + p.k + '}" data-tip="' +
        rotCpEsc(L(p.zh, p.en) + "，例如 " + (p.ex || "—")) + '">{ ' + p.k + ' } <b>' + rotCpEsc(tag) + '</b></button>';
    }).join("");
    var all = ZU_CP_PLACEHOLDERS.map(function (p) {
      return '<div class="zu-rot-cp-phitem"><code>{' + p.k + '}</code><span>' + rotCpEsc(L(p.zh, p.en)) + '</span><small>' + rotCpEsc(p.ex || "—") + '</small></div>';
    }).join("");
    return '<div class="zu-rot-cp-helpers">' +
      '<div class="zu-rot-cp-hrow">' +
        '<span>' + rotCpEsc(L("可用占位符（点击插入正在编辑的文案，完整说明见「全部 17 个」）", "Placeholders (click to insert; see All 17 for details):")) + '</span>' +
        chips +
        '<button type="button" class="zu-rot-btn zu-rot-cp-phbtn">' + L("全部 17 个 ▾", "All 17 ▾") + '</button>' +
      '</div>' +
      '<div class="zu-rot-cp-phall" hidden>' + all + '</div>' +
    '</div>';
  }

  function rotCpCardInner() {
    if (rotCpTextMode) {
      var f = function (ph) { return formatPhraseLines(rotCpArr(ph)); };
      return '<div class="pnote">' + rotCpEsc(L("每行一条：文案 | 权重 | when:tool=Bash | rarity:0.5（点右上「返回可视化编辑」切回表单）", "One per line: text | weight | when:tool=Bash | rarity:0.5")) + '</div>' +
        '<div class="pnote">' + L("思考阶段 (thinking)", "Thinking phase") + '</div>' +
        '<textarea class="zu-rot-textarea zu-rot-custom-thinking" placeholder="' + L("正在思考人生 ({elapsed})… | 2", "Thinking deeply ({elapsed})… | 2") + '">' + rotCpEsc(f("thinking")) + '</textarea>' +
        '<div class="pnote">' + L("运行阶段 (running)", "Running phase") + '</div>' +
        '<textarea class="zu-rot-textarea zu-rot-custom-running" placeholder="' + L("全力输出中 {tps} t/s · {running} | 2", "Streaming at {tps} t/s · {running} | 2") + '">' + rotCpEsc(f("running")) + '</textarea>' +
        '<div class="pnote">' + L("长耗时阶段 (long)", "Long turn phase") + '</div>' +
        '<textarea class="zu-rot-textarea zu-rot-custom-long" placeholder="' + L("已经苦战 {elapsed}，稳住能赢！ | 3", "Still working after {elapsed}, hang tight! | 3") + '">' + rotCpEsc(f("long")) + '</textarea>';
    }
    var phase = function (ph) {
      var label = L("思考阶段 (thinking)", "Thinking phase");
      if (ph === "running") label = L("运行阶段 (running)", "Running phase");
      else if (ph === "long") label = L("长耗时阶段 (long)", "Long turn phase");
      return '<div class="pnote zu-rot-cp-pnote"><span>' + label + '</span>' +
        '<button type="button" class="zu-rot-btn zu-rot-cp-add" data-cp-add="' + ph + '">+ ' + L("添加", "Add") + '</button></div>' +
        '<div class="zu-rot-cp-list" data-cp-ph="' + ph + '">' + rotCpListHtml(ph) + '</div>';
    };
    return phase("thinking") + phase("running") + phase("long") + rotCpHelpersHtml();
  }

  function rotCpModeBtnText() {
    return rotCpTextMode ? L("返回可视化编辑", "Back to visual editor") : L("文本编辑（高级）", "Text editor (advanced)");
  }

  function rotCpRerenderCard(panelEl) {
    if (!panelEl || !panelEl.querySelector) return;
    var card = panelEl.querySelector(".zu-rot-cp-card");
    if (card) card.innerHTML = rotCpCardInner();
    var modeBtn = panelEl.querySelector(".zu-rot-cp-mode");
    if (modeBtn) modeBtn.textContent = rotCpModeBtnText();
    if (!rotCpTextMode) rotCpSyncPlayBtns(panelEl);
  }

  function rotCpRerenderList(panelEl, ph) {
    if (!panelEl || !panelEl.querySelectorAll) return;
    var lists = panelEl.querySelectorAll(".zu-rot-cp-list");
    for (var i = 0; i < lists.length; i++) {
      if (lists[i].getAttribute("data-cp-ph") === ph) lists[i].innerHTML = rotCpListHtml(ph);
    }
    rotCpSyncPlayBtns(panelEl);
  }

  function rotCpSyncPlayBtns(panelEl) {
    if (!panelEl || !panelEl.querySelectorAll) return;
    panelEl.querySelectorAll(".zu-rot-cp-play").forEach(function (b) {
      var row = b.closest ? b.closest(".zu-rot-cp-row") : null;
      var on = !!(row && rotCpPreview &&
        row.getAttribute("data-cp-ph") === rotCpPreview.ph &&
        parseInt(row.getAttribute("data-cp-i"), 10) === rotCpPreview.i);
      b.textContent = on ? "■" : "▶";
      b.setAttribute("data-tip", on ? L("停止预览，恢复随机轮播", "Stop preview") : L("预览这条短语（打字机+占位符真实效果）", "Preview this phrase"));
      if (row && row.classList) row.classList.toggle("zu-rot-cp-playing", on);   /* 播放行高亮边框与按钮符号同步 */
    });
  }

  /* 校验按条预览锚：条目被删/改文案/索引漂移时失配清空（防播错条），有效则返回锚 */
  function rotCpPreviewValid() {
    if (!rotCpPreview) return null;
    var it = rotCpItemOf(rotCpPreview.ph, rotCpPreview.i);
    if (!it || !it.text || it.text !== rotCpPreview.text) { rotCpPreview = null; return null; }
    return rotCpPreview;
  }

  /* 行 DOM → 存储对象（change 保存路径）；成功返回该行 ph/i，失败返回 null */
  function rotCpSaveRow(row) {
    if (!row || !row.getAttribute || !row.querySelector) return null;
    var ph = row.getAttribute("data-cp-ph");
    var i = parseInt(row.getAttribute("data-cp-i"), 10);
    if (!ph || !(i >= 0)) return null;
    var arr = rotCpArr(ph);
    if (i >= arr.length) return null;
    var prev = arr[i] && typeof arr[i] === "object" ? arr[i] : { text: String(arr[i] == null ? "" : arr[i]) };
    var q = function (cls) { return row.querySelector("." + cls); };
    var textEl = q("zu-rot-cp-text");
    var retryCb = q("zu-rot-cp-retrycb");
    var arrLoc = rotatorCfg.customPhrases[rotCpLoc()];
    arrLoc[ph][i] = rotCpBuildItem(prev, {
      text: textEl ? textEl.value : prev.text,
      weight: q("zu-rot-cp-weight") ? q("zu-rot-cp-weight").value : "",
      rarity: q("zu-rot-cp-rarity") ? q("zu-rot-cp-rarity").value : "",
      tool: q("zu-rot-cp-toolcb") ? !!q("zu-rot-cp-toolcb").checked : false,
      toolName: q("zu-rot-cp-toolname") ? q("zu-rot-cp-toolname").value : "",
      first: q("zu-rot-cp-firstcb") ? !!q("zu-rot-cp-firstcb").checked : false,
      retry: retryCb ? !!retryCb.checked : false,
      retryNum: retryCb && retryCb.getAttribute ? (retryCb.getAttribute("data-num") || "") : ""
    });
    return { ph: ph, i: i };
  }

  /* ---------- 词池合并、条件过滤、洗牌袋防重复与 17 个实时占位符 ---------- */
  function getMergedPhrasePool(phase, lang, nowDate) {
    var loc = lang === "en" ? "en" : "zh";
    var ph = (phase === "thinking" || phase === "long") ? phase : "running";
    var pool = [];
    var enabled = rotatorCfg.enabledPacks || [];
    if (rotatorCfg.scheduleEnabled) {
      var eff = resolveEffectiveRotatorConfig(nowDate);
      var effPreset = eff && eff.activePresetId && ZU_ROTATOR_BUILTIN_PRESETS[eff.activePresetId];
      if (effPreset && Array.isArray(effPreset.enabledPacks) && effPreset.enabledPacks.length) enabled = effPreset.enabledPacks;
    }
    for (var i = 0; i < enabled.length; i++) {
      var pack = ZU_ROTATOR_PACK_BY_ID[enabled[i]];
      if (!pack) continue;
      var locPack = pack.phrases && (pack.phrases[loc] || pack.phrases.zh);
      var arr = locPack && Array.isArray(locPack[ph]) ? locPack[ph] : [];
      for (var j = 0; j < arr.length; j++) {
        var entry = arr[j];
        if (typeof entry === "string") pool.push({ text: entry, weight: 1, pack: enabled[i] });
        else if (entry && typeof entry.text === "string") pool.push(Object.assign({ weight: 1, pack: enabled[i] }, entry));
      }
    }
    var customLoc = rotatorCfg.customPhrases && rotatorCfg.customPhrases[loc];
    var customArr = customLoc && Array.isArray(customLoc[ph]) ? customLoc[ph] : [];
    for (var k = 0; k < customArr.length; k++) {
      var c = customArr[k];
      if (typeof c === "string") {
        var parsed = parsePhraseLine(c);
        if (parsed) pool.push(Object.assign({ pack: "custom" }, parsed));
      } else if (c && typeof c.text === "string" && c.text) {   /* 可视化编辑器的空文案草稿行不入池 */
        pool.push(Object.assign({ weight: 1, pack: "custom" }, c));
      }
    }
    if (!pool.length) {
      pool.push({
        text: loc === "en"
          ? (ph === "thinking" ? "Thinking deeply ({elapsed})..." : ph === "long" ? "Still working hard ({elapsed})..." : "Generating response ({tps} t/s)...")
          : (ph === "thinking" ? "深度思考中（{elapsed}）…" : ph === "long" ? "长线攻坚中（{elapsed}）…" : "全力生成中（{tps} t/s）…"),
        weight: 1, pack: "fallback"
      });
    }
    return pool;
  }

  function matchesPhraseWhen(when, ctx) {
    if (!when || typeof when !== "object") return true;
    if (when.phase && when.phase !== ctx.phase) return false;
    if (when.tool !== undefined) {
      if (typeof when.tool === "boolean") {
        if (when.tool !== !!ctx.runningToolName) return false;
      } else if (typeof when.tool === "string") {
        if (!ctx.runningToolName || ctx.runningToolName.toLowerCase().indexOf(when.tool.toLowerCase()) < 0) return false;
      }
    }
    if (when.retry !== undefined) {
      if (typeof when.retry === "boolean" && when.retry !== (ctx.retryCount > 0)) return false;
      if (typeof when.retry === "number" && ctx.retryCount < when.retry) return false;
    }
    if (when.pending !== undefined) {
      if (typeof when.pending === "boolean" && when.pending !== (ctx.pendingCount > 0)) return false;
      if (typeof when.pending === "number" && ctx.pendingCount < when.pending) return false;
    }
    if (when.firstTurn !== undefined && !!when.firstTurn !== !!ctx.firstTurn) return false;
    if (when.hour !== undefined && !matchHourWindow(when.hour, ctx.hour)) return false;
    return true;
  }

  var recentPickedRing = [];
  try {
    if (rotatorCfg.antiRepeat && rotatorCfg.antiRepeat.persist) {
      var savedMem = JSON.parse(ls(ZU_ROTATOR_MEM_KEY, "[]"));
      if (Array.isArray(savedMem)) recentPickedRing = savedMem.slice(-50);
    }
  } catch (e) { }

  function pickRotatorPhrase(phase, ctx) {
    var rawPool = getMergedPhrasePool(phase, state.lang, ctx && ctx.now);
    var eligible = rawPool.filter(function (item) {
      if (!matchesPhraseWhen(item.when, ctx)) return false;
      if (typeof item.rarity === "number" && item.rarity > 0 && item.rarity < 1) {
        if (Math.random() > item.rarity) return false;
      }
      return true;
    });
    if (!eligible.length) eligible = rawPool;
    var limit = Math.min(
      (rotatorCfg.antiRepeat && typeof rotatorCfg.antiRepeat.recentLimit === "number") ? rotatorCfg.antiRepeat.recentLimit : 6,
      Math.max(0, eligible.length - 1)
    );
    var filtered = limit > 0 ? eligible.filter(function (it) {
      return recentPickedRing.slice(-limit).indexOf(it.text) < 0;
    }) : eligible;
    if (!filtered.length) filtered = eligible;

    var chosen = filtered[0];
    if (rotatorCfg.weightedRandom) {
      var totalW = 0;
      for (var i = 0; i < filtered.length; i++) totalW += Math.max(0.05, Number(filtered[i].weight) || 1);
      var r = Math.random() * totalW;
      for (var j = 0; j < filtered.length; j++) {
        r -= Math.max(0.05, Number(filtered[j].weight) || 1);
        if (r <= 0) { chosen = filtered[j]; break; }
      }
    } else {
      chosen = filtered[Math.floor(Math.random() * filtered.length)];
    }
    if (chosen && chosen.text) {
      recentPickedRing.push(chosen.text);
      if (recentPickedRing.length > 50) recentPickedRing.shift();
      if (rotatorCfg.antiRepeat && rotatorCfg.antiRepeat.persist) {
        lsSet(ZU_ROTATOR_MEM_KEY, JSON.stringify(recentPickedRing));
      }
    }
    return chosen ? chosen.text : "";
  }

  function formatRotatorElapsed(ms) {
    var sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (sec < 60) return sec + "s";
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + "m " + s + "s";
  }

  /* 宿主同款「工作中 X 分 X 秒」时长格式：与
   * packages/ui/src/v4/conversationWorkDuration.ts formatConversationWorkDuration 逐句对齐
   * （3.18.2 app.asar 实测同款）——totalSeconds = max(1, round(ms/1000))，天/时/分/秒非零
   * 单位入列、秒为 0 且已有高位单位时不入列、至多取前两段；中文值与单位间插空格，英文不插。
   * 起点 = collectRotatorLiveContext 的 elapsedMs（锚宿主 turnHeader.startedAt），数值逐秒一致。 */
  function formatWorkDuration(lang, ms) {
    var totalSeconds = Math.max(1, Math.round((Number(ms) || 0) / 1000));
    var d = Math.floor(totalSeconds / 86400);
    var h = Math.floor((totalSeconds % 86400) / 3600);
    var m = Math.floor((totalSeconds % 3600) / 60);
    var s = totalSeconds % 60;
    var en = lang === "en";
    var units = [[d, "天", "d"], [h, "时", "h"], [m, "分", "m"], [s, "秒", "s"]];
    var parts = [];
    for (var i = 0; i < units.length; i++) {
      if (units[i][0] > 0 || (i === 3 && !parts.length)) {
        parts.push(en ? units[i][0] + units[i][2] : units[i][0] + " " + units[i][1]);
      }
    }
    return parts.slice(0, 2).join(" ");
  }

  /* 附加时长全文（前缀 + duration）按整型秒 + 语言门控缓存（specs/perf-lag-reduction.md 规则
   * 17 ③）：同一秒内的重复调用（每 tick 每 loading 行一次）不重格式化字符串，仅整型比较；
   * 文案同时供追加 span 与 label data-tip 消费。 */
  function workDurationFullText(elapsedMs) {
    var lang = state.lang === "en" ? "en" : "zh";
    var sec = Math.floor((Number(elapsedMs) || 0) / 1000);
    if (rotatorRuntime.workDurSec === sec && rotatorRuntime.workDurLang === lang && rotatorRuntime.workDurText) {
      return rotatorRuntime.workDurText;
    }
    rotatorRuntime.workDurSec = sec;
    rotatorRuntime.workDurLang = lang;
    rotatorRuntime.workDurText = L("工作中", "Working for") + " " + formatWorkDuration(lang, elapsedMs);
    return rotatorRuntime.workDurText;
  }

  function formatRotatorPlaceholders(template, ctx) {
    if (!template) return "";
    var now = ctx.now || new Date();
    var pad2 = function (n) { return (n < 10 ? "0" : "") + n; };
    var dateStr = now.getFullYear() + "-" + pad2(now.getMonth() + 1) + "-" + pad2(now.getDate());
    var timeStr = pad2(now.getHours()) + ":" + pad2(now.getMinutes()) + ":" + pad2(now.getSeconds());
    var phaseLabels = {
      thinking: L("深度思考", "Thinking"),
      running: L("全力输出", "Generating"),
      long: L("长线攻坚", "Deep work")
    };
    var map = {
      elapsed: formatRotatorElapsed(ctx.elapsedMs),
      phase: ctx.phase || "running",
      phaseLabel: phaseLabels[ctx.phase] || phaseLabels.running,
      model: ctx.model || "AI",
      provider: ctx.provider || "ZCode",
      tps: (typeof ctx.tps === "number" && isFinite(ctx.tps) && ctx.tps > 0) ? ctx.tps.toFixed(1) : "—",
      pending: String(ctx.pendingCount || 0),
      tools: String(ctx.toolsCount || 0),
      running: ctx.runningToolVerb || phaseLabels[ctx.phase] || phaseLabels.running,
      retry: String(ctx.retryCount || 0),
      retryMax: String(ctx.retryMax || 3),
      retryProvider: ctx.retryProvider || ctx.provider || "API",
      retryCode: ctx.retryCode || "429",
      detail: ctx.detail || "",
      locale: state.lang === "en" ? "en" : "zh",
      date: dateStr,
      time: timeStr
    };
    return String(template).replace(/\{(elapsed|phase|phaseLabel|model|provider|tps|pending|tools|running|retry|retryMax|retryProvider|retryCode|detail|locale|date|time)\}/g, function (_, k) {
      return map[k] !== undefined ? map[k] : "";
    });
  }

  /* ---------- 外观样式表（日夜自适应流光渐变、6 套主题预设、小鲸鱼尾巴） ---------- */
  var rotatorStyleEl = document.createElement("style");
  rotatorStyleEl.className = "zu-rotator-style";
  function resolveRotatorGradientColors() {
    var gr = rotatorCfg.appearance && rotatorCfg.appearance.gradient;
    if (!gr) return ["#ff6b6b", "#feca57", "#48dbfb", "#ff9ff3", "#54a0ff"];
    var isDark = true;
    try { isDark = document.documentElement.classList.contains("dark"); } catch (e) { }
    var useNight = gr.mode === "night" ? true : gr.mode === "day" ? false : isDark;
    var list = useNight ? gr.nightColors : gr.dayColors;
    return (Array.isArray(list) && list.length >= 2) ? list : ["#ff6b6b", "#feca57", "#48dbfb", "#ff9ff3", "#54a0ff"];
  }

  function updateRotatorStylesheet() {
    var ap = rotatorCfg.appearance || {};
    var gr = ap.gradient || {};
    var colors = resolveRotatorGradientColors();
    var loopColors = colors.concat([colors[0]]).join(",");
    var speed = clampNum(gr.speed, 0.5, 20, 3.2);
    var dir = gr.direction === "rtl" ? "to left" : "to right";
    var fontRule = ap.fontSizePx > 0 ? "font-size:" + ap.fontSizePx + "px!important;" : "";
    var weightRule = ap.fontWeight ? "font-weight:" + ap.fontWeight + "!important;" : "";
    var glowRule = ap.glow ? "filter:drop-shadow(0 0 6px " + (ap.glowColor || "rgba(87,200,255,.45)") + ");" : "";
    var animRule = ap.animation === "breathe"
      ? "animation:zuRotBreathe 2.4s ease-in-out infinite;"
      : ap.animation === "glitch"
      ? "animation:zuRotGlitch 1.8s steps(2,end) infinite;"
      : "";
    var gradCss = gr.enabled !== false
      ? "background-image:linear-gradient(" + dir + "," + loopColors + ")!important;" +
        "background-size:200% auto!important;-webkit-background-clip:text!important;background-clip:text!important;" +
        "color:transparent!important;-webkit-text-fill-color:transparent!important;" +
        "animation:zuRotFlow " + speed + "s linear infinite" + (ap.animation === "breathe" ? ",zuRotBreathe 2.4s ease-in-out infinite" : ap.animation === "glitch" ? ",zuRotGlitch 1.8s steps(2,end) infinite" : "") + "!important;"
      : animRule;

    rotatorStyleEl.textContent =
      "@keyframes zuRotFlow{0%{background-position:0% 50%}100%{background-position:200% 50%}}" +
      "@keyframes zuRotBreathe{0%,100%{opacity:.98;transform:scale(1)}50%{opacity:.72;transform:scale(.99)}}" +
      "@keyframes zuRotGlitch{0%,92%,100%{transform:translate(0,0);opacity:1}94%{transform:translate(-1px,.5px);opacity:.88}96%{transform:translate(1px,-.5px);opacity:.92}98%{transform:translate(-.5px,0);opacity:.85}}" +
      ".zu-rotator-active-label{display:inline-block;vertical-align:bottom;word-break:break-word;" + fontRule + weightRule + glowRule + gradCss + "transition:opacity .15s ease}" +
      ".zu-whale-tail-wrap{display:inline-flex;align-items:center;justify-content:center;width:18px;height:15px;flex:0 0 18px;vertical-align:middle;cursor:pointer}" +
      ".zu-whale-tail{width:18px;height:15px;display:block;overflow:visible}" +
      (rotatorCfg.whaleTailRainbow
        ? ".zu-whale-tail path{fill:url(#zu-whale-tail-grad)!important}"
        : ".zu-whale-tail path{fill:currentColor!important}") +
      /* 2026-11-14 附加工作时长 span 与轮播行悬停 tooltip（status-rotator-work-duration.md（git 历史）；
       * 性能规则 17：气泡静态无动画、pointer-events:none 防气泡偷 hover 造成闪烁/额外命中测试；
       * 新建 zu-rot-livetip 不复用 zu-rot-tipt，避免 position:relative 与 cap 翻下变体耦合；
       * v349 起类挂行容器 [data-testid="chat-loading"]——脱离宿主 label 的 filter drop-shadow
       * 作用域（filter 不继承但作用整子树，气泡在 label 下会被一起泛红光）） */
      ".zu-rotator-elapsed,.zu-rotator-speed{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px);font-variant-numeric:tabular-nums;white-space:nowrap}" +
      ".zu-rot-livetip{position:relative}" +
      /* 系统同款（v348，宿主原生 TooltipContent 视格 rounded-lg border-border bg-tooltip px-3 py-1.5，
       * 原生即无阴影——用户点名去阴影）：-webkit-text-fill-color 必须显式重置——宿主 gradient
       * label 的 text-fill-color:transparent 是继承属性，会压过本规则 color 让气泡文字隐形
       * （2026-11-14 用户实报「悬停看不到」根因，CDP computed 实证 afterTextFill=transparent）。 */
      ".zu-rot-livetip:hover::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 6px);left:0;z-index:2147483646;max-width:280px;width:max-content;padding:6px 12px;border:1px solid var(--zu-ui-c-border,var(--color-border,transparent));border-radius:8px;background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));-webkit-text-fill-color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;white-space:normal;overflow-wrap:anywhere;text-align:left;pointer-events:none}" +   // v371：防护性断行
      ".zu-settings-section[data-sec='rotator'] .zu-settings-card+.cap{margin-top:16px}" +
      ".zu-rot-pack-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;padding:10px 14px 14px}" +
      ".zu-rot-pack-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;font-size:calc(var(--ui-font-size,14px) - 1px);background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.03)))}" +
      ".zu-rot-pack-item label{display:inline-flex;align-items:center;gap:6px;padding:0;flex:1;min-width:0;cursor:pointer}" +
      ".zu-rot-pack-item input[type=checkbox]{margin:0}" +
      ".zu-rot-pack-item small{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:11px}" +
      ".zu-rot-pack-item .zu-rot-pack-view{flex:none;padding:2px 8px;font-size:11px;line-height:1.4}" +
      ".zu-rot-extra-row{display:flex;align-items:center;gap:8px;padding:10px 14px 0;flex-wrap:wrap}" +
      ".zu-rot-extra-status{flex:1;min-width:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px);overflow-wrap:anywhere}" +
      /* 标题行「原作者」按钮（v 线：rotator 设置标题右缘外链致谢）：cap 切 flex，按钮 margin-left:auto 靠右 */
      ".zu-settings-section[data-sec='rotator'] .cap.zu-rot-cap{display:flex;align-items:center;gap:10px}" +
      ".zu-rot-credit{margin-left:auto;flex:none;font-weight:400;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.4;padding:2px 10px}" +
      ".zu-rot-pk-dlg{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6);-webkit-app-region:no-drag}" +
      ".zu-rot-pk-card{box-sizing:border-box;width:600px;max-width:calc(100vw - 24px);height:80vh;display:flex;flex-direction:column;border-radius:14px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#fff));color:var(--zu-ui-c-text,var(--color-foreground,#0a0a0a));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.1)));box-shadow:0 25px 50px -12px rgba(0,0,0,.45);font-family:inherit;overflow:hidden}" +
      ".zu-rot-pk-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.1)))}" +
      ".zu-rot-pk-title{font-weight:600;font-size:calc(var(--ui-font-size,14px) + 1px);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +   // v371：packId 回退长名不撑破头行
      ".zu-rot-pk-count{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:12px;font-variant-numeric:tabular-nums}" +
      ".zu-rot-pk-close{flex:none;background:none;border:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font:inherit;font-size:18px;line-height:1;cursor:pointer;padding:4px 8px;border-radius:6px}" +
      ".zu-rot-pk-close:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(0,0,0,.06)));color:var(--zu-ui-c-text,var(--color-foreground,#0a0a0a))}" +
      ".zu-rot-pk-list{flex:1;min-height:0;overflow-y:auto;padding:6px 16px 14px;font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.6}" +
      ".zu-rot-pk-item{display:flex;gap:10px;padding:7px 0;border-bottom:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.08)))}.zu-rot-pk-no{flex:none;min-width:38px;text-align:right;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-variant-numeric:tabular-nums;user-select:none}.zu-rot-pk-txt{flex:1;min-width:0;white-space:pre-wrap;word-break:break-word}" +
      ".zu-rot-pk-note{padding:8px 0 2px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:12px}" +
      ".zu-rot-pack-preview{margin:0 14px 12px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-rot-prev-stage{padding:12px 14px 10px;display:flex;align-items:center;gap:10px;min-height:36px}" +
      ".zu-rot-prev-row{display:inline-flex;align-items:center;gap:10px;max-width:100%;overflow:hidden}" +
      /* 用户规格：实时预览钉在设置滚动区底部（.zu-settings-body 是滚动容器，sticky 随滚动
       * 常驻可视底缘、滚到末尾自然落位；比 fixed 免几何换算，自动跟随面板尺寸/热重载）。
       * 底色用面板同款双写（fallback + color-mix --color-card），覆盖住滚过的卡片内容。 */
      ".zu-settings-section[data-sec='rotator'] .zu-rot-prev-fix{position:sticky;bottom:0;z-index:6;margin-top:16px;padding:8px 12px 12px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));border-radius:12px 12px 0 0;background:rgba(19,22,30,.97);background:color-mix(in srgb,var(--zu-ui-c-surface,var(--color-card,#13161e)) 96%,transparent)}" +
      ".zu-rot-textarea{width:calc(100% - 24px);margin:4px 12px 10px;min-height:74px;background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.22)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:8px;color:inherit;padding:6px 10px;font-family:var(--font-mono,monospace);font-size:calc(var(--ui-font-size,14px) - 2px);resize:vertical;box-sizing:border-box}" +
      ".zu-rot-inline-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 14px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)))}" +
      ".zu-settings .zu-rot-inline-row label{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;margin:0;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-settings .zu-rot-inline-row label input[type=checkbox]{order:0;margin:0}" +
      ".zu-rot-select,.zu-rot-num{background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.22)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;color:inherit;padding:3px 8px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      ".zu-rot-num{width:76px;text-align:right}" +
      ".zu-rot-btn{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;color:inherit;padding:4px 10px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer}" +
      ".zu-rot-btn:hover{background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)))}" +
      /* 自定义短语可视化编辑器 */
      ".zu-rot-tipt{position:relative}" +
      ".zu-rot-tipt:hover::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 6px);left:0;z-index:2147483646;max-width:280px;width:max-content;padding:6px 10px;border:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));color:var(--color-popover-foreground,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;white-space:normal;overflow-wrap:anywhere;text-align:left;box-shadow:0 6px 18px rgba(0,0,0,.28);pointer-events:none}" +   // v371：防护性断行（同 mp-tst 气泡）
      ".zu-rot-cp-row .zu-rot-tipt:hover::after{left:auto;right:0}" +
      /* cap 行贴 .zu-settings-body（overflow:auto 滚动容器）顶缘：气泡翻到触发元素下方，向上弹被滚动区裁剪（v315 用户实报「原作者」悬停提示被遮） */
      ".zu-settings .cap .zu-rot-tipt:hover::after{left:auto;right:0;bottom:auto;top:calc(100% + 6px)}" +
      ".zu-settings .cap .zu-rot-cp-mode{float:right;margin-top:-4px}" +
      ".zu-rot-cp-pnote{display:flex;align-items:center;justify-content:space-between;gap:8px}" +
      ".zu-rot-cp-list{display:flex;flex-direction:column;gap:6px;margin:4px 12px 10px}" +
      ".zu-rot-cp-row{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;padding:6px 8px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.03)))}" +
      ".zu-rot-cp-row.zu-rot-cp-playing{border-color:var(--zu-ui-c-accent,var(--color-brand,rgba(87,200,255,.55)))}" +
      ".zu-rot-cp-main{display:flex;align-items:center;gap:6px}" +
      ".zu-rot-cp-text{flex:1;min-width:0;background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.22)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:6px;color:inherit;padding:4px 8px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px)}" +
      /* .zu-settings 前缀不可省：面板基础样式 .zu-settings label{align-items:flex-start;padding:12px 14px}
       * 特异性 (0,1,1) 压过单类覆写，「权重」标签会顶对齐不与数字框居中（用户截图实证） */
      ".zu-settings .zu-rot-cp-wlabel,.zu-settings .zu-rot-cp-advpanel label{display:inline-flex;align-items:center;gap:4px;margin:0;padding:0;border:0;font-weight:400;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));white-space:nowrap}" +
      ".zu-settings .zu-rot-cp-wlabel input,.zu-settings .zu-rot-cp-advpanel label input{margin-top:0}" +
      ".zu-rot-cp-weight,.zu-rot-cp-rarity{width:52px;text-align:right;background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.22)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;color:inherit;padding:3px 6px;font:inherit}" +
      ".zu-rot-cp-advpanel{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-top:6px;padding-top:6px;border-top:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-rot-cp-toolname{flex:1;min-width:120px;background:var(--zu-ui-c-input,var(--color-input,rgba(0,0,0,.22)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:6px;color:inherit;padding:3px 8px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      /* 工具名只在勾选「仅工具执行时」时显示（:has 联动，纯 CSS 零监听） */
      ".zu-rot-cp-row:has(.zu-rot-cp-toolcb:not(:checked)) .zu-rot-cp-toolname{display:none}" +
      ".zu-rot-cp-note{font-style:normal;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));opacity:.9}" +
      ".zu-rot-cp-empty{margin:4px 12px 10px;padding:10px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px);border:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:8px;text-align:center}" +
      ".zu-rot-cp-helpers{padding:2px 12px 12px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}" +
      ".zu-rot-cp-hrow{display:flex;flex-wrap:wrap;align-items:center;gap:4px}" +
      ".zu-rot-cp-chip{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:10px;color:inherit;padding:1px 8px;margin:1px 0;font-family:var(--font-mono,monospace);font-size:calc(var(--ui-font-size,14px) - 2px);cursor:pointer}" +
      ".zu-rot-cp-chip b{font-weight:400;font-family:var(--font-sans,-apple-system,'PingFang SC','Helvetica Neue',sans-serif);opacity:.72;margin-left:3px}" +
      ".zu-rot-cp-chip:hover{background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)))}" +
      ".zu-rot-cp-phall{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:4px 14px;margin-top:8px}" +
      ".zu-rot-cp-phitem{display:flex;align-items:baseline;gap:6px;min-width:0}" +
      ".zu-rot-cp-phitem code{font-family:var(--font-mono,monospace);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));white-space:nowrap}" +
      ".zu-rot-cp-phitem span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-rot-cp-phitem small{opacity:.7;margin-left:auto;white-space:nowrap}";
  }
  function ensureRotatorStyleMounted() {
    try {
      if (!rotatorStyleEl.parentElement && document.body) document.body.appendChild(rotatorStyleEl);
    } catch (e) { }
  }
  updateRotatorStylesheet();

  /* ---------- 运行态驱动：短语轮播、打字机、小鲸鱼尾巴动画与双挂载点同步 ---------- */
  var rotatorRuntime = {
    active: false,
    chatSlotsDirty: false,
    lastPhase: "thinking",
    rawPhrase: "",
    renderedPhrase: "",
    displayedText: "",
    typeChars: [],
    typeIndex: 0,
    lastPickAt: 0,
    lastTypeAt: 0,
    lastToolName: "",
    currentTailAction: "wag",
    tailFrameIndex: 0,
    tailBridgeQueue: [],
    lastTailStepAt: 0,
    /* 附加工作时长秒级缓存（规则 17）：sec=-1 保证首轮必算；不缓存 span 节点引用 */
    workDurSec: -1,
    workDurLang: "",
    workDurText: ""
  };

  function resolveCurrentTailAction() {
    var wm = rotatorCfg.whaleTailMotion || {};
    var act = wm.action || "wag";
    if (act !== "random") {
      rotatorRuntime.currentTailAction = act;
      return act;
    }
    var pool = Array.isArray(wm.randomActions) && wm.randomActions.length ? wm.randomActions : ["wag", "sway", "twist", "official"];
    if (pool.indexOf(rotatorRuntime.currentTailAction) < 0) {
      rotatorRuntime.currentTailAction = pool[Math.floor(Math.random() * pool.length)] || "wag";
    }
    return rotatorRuntime.currentTailAction;
  }

  function switchWhaleTailAction(nextAction) {
    var curAct = rotatorRuntime.currentTailAction || "wag";
    var curPoses = decodeWhaleTailPoses(curAct);
    var fromPath = curPoses[rotatorRuntime.tailFrameIndex % curPoses.length] || curPoses[0];
    rotatorRuntime.currentTailAction = nextAction;
    rotatorRuntime.tailFrameIndex = 0;
    var nextPoses = decodeWhaleTailPoses(nextAction);
    var toPath = nextPoses[0];
    rotatorRuntime.tailBridgeQueue = whaleTailBridgeFrames(fromPath, toPath).slice(1, -1);
  }

  function currentWhaleTailPath(nowMs, currentTps) {
    var wm = rotatorCfg.whaleTailMotion || {};
    var act = resolveCurrentTailAction();
    var poses = decodeWhaleTailPoses(act);
    if (!poses || !poses.length) return "M0 0 Z";
    if (wm.enabled === false) return poses[0];
    var hz = resolveWhaleTailSpeedHz(wm, currentTps, act);
    var frameIntervalMs = Math.max(12, Math.round(1000 / (hz * poses.length)));
    /* 按 elapsed 一次补齐错过的帧数：tick 被节流/后台限流后不丢步（否则高速档看起来仍慢）。 */
    if (!rotatorRuntime.lastTailStepAt) rotatorRuntime.lastTailStepAt = nowMs;
    var steps = Math.floor((nowMs - rotatorRuntime.lastTailStepAt) / frameIntervalMs);
    if (steps >= 1) {
      rotatorRuntime.lastTailStepAt += steps * frameIntervalMs;
      if (rotatorRuntime.tailBridgeQueue && rotatorRuntime.tailBridgeQueue.length) {
        return rotatorRuntime.tailBridgeQueue.shift();
      }
      rotatorRuntime.tailFrameIndex = (rotatorRuntime.tailFrameIndex + steps) % poses.length;
    }
    return poses[rotatorRuntime.tailFrameIndex % poses.length] || poses[0];
  }

  function whaleTailSvgHtml(pathD) {
    var colors = resolveRotatorGradientColors();
    return '<span class="zu-whale-tail-wrap" aria-hidden="true">' +
      '<svg class="zu-whale-tail" viewBox="20 40 300 240" xmlns="http://www.w3.org/2000/svg">' +
      '<defs><linearGradient id="zu-whale-tail-grad" x1="0%" y1="0%" x2="100%" y2="100%">' +
      '<stop offset="0%" stop-color="' + (colors[0] || "#38bdf8") + '"/>' +
      '<stop offset="50%" stop-color="' + (colors[1] || "#a78bfa") + '"/>' +
      '<stop offset="100%" stop-color="' + (colors[2] || colors[0] || "#f472b6") + '"/>' +
      '</linearGradient></defs>' +
      '<path d="' + (pathD || "M0 0 Z") + '"/></svg></span>';
  }

  /* 宿主 3.18.0 起 loading 行内部结构更换（实测 2026-11-11）：label 类由 .zcode-loading-label
   * 换成 .animated-gradient-text（行内唯一文案节点），spinner 图标位由 span.grid 换成带
   * data-chat-loading-icon 属性的 span；.font-mono 耗时格未变。旧客户端结构不变——先试旧
   * 选择器再试新的，两条 querySelector 不能合并成逗号选择器（那会变成文档序而非旧结构优先）。 */
  function chatLoadingLabelOf(row) {
    return row.querySelector(".zcode-loading-label") || row.querySelector("span.animated-gradient-text");
  }
  function chatLoadingPixelGridOf(row) {
    return row.querySelector("span.grid") || row.querySelector("[data-chat-loading-icon]");
  }

  /* v757（specs/perf-lag-reduction.md 规则 35）：loading 行上三个「面」的文字写入点共用。textContent 赋值按 DOM 语义
   * 是「删掉旧文字节点、插一个新节点」，而 loading 行在宿主主区域容器里——子树里每插一个节点（纯文字也算）
   * Blink 就把整棵主区域判为需重算样式（真机 trace：可见期 40 秒，打字机逐拍换字 + 附加时长每秒换字共 260 次
   * 排期，每次重算 300～1400 个元素）。改走 01 分片 zuTextSet：单个文字子节点时原地改 nodeValue，不换节点。
   * 顺带不再拆掉宿主自己建的那个文字节点——此前第一次接管就把它换掉，宿主之后再经这个节点改写文案，改动落在
   * 已脱离的节点上：既看不见，也触发不了下面「宿主中途改写同节点」的重新快照，还原时写回的快照停在第一眼。
   * 切片沙箱无 01 分片时退回 textContent。 */
  function zuRotTextSet(el, s) {
    if (typeof zuTextSet === "function") return zuTextSet(el, s);
    if (!el || el.textContent === s) return false;
    el.textContent = s;
    return true;
  }

  function restoreChatLoadingRow(row) {
    if (!row) return;
    try {
      var label = chatLoadingLabelOf(row);
      if (label && label.hasAttribute("data-zu-host-label")) {
        zuRotTextSet(label, label.getAttribute("data-zu-host-label") || "");
        label.removeAttribute("data-zu-host-label");
        label.classList.remove("zu-rotator-active-label");
      }
      if (label) {
        label.removeAttribute("data-zu-last-text");
        /* 附加时长与悬停提示随还原一并摘除：
         * 前置判断避免关闭态每 tick 的无效 removeAttribute/classList 调用；
         * label 侧为 v348 旧代际残留清理（v349 起气泡挂行） */
        if (label.hasAttribute("data-tip")) label.removeAttribute("data-tip");
        if (label.classList.contains("zu-rot-livetip")) label.classList.remove("zu-rot-livetip");
      }
      /* v349 起气泡挂行容器（脱离 label filter 作用域），随还原摘除 */
      if (row.hasAttribute("data-tip")) row.removeAttribute("data-tip");
      if (row.classList.contains("zu-rot-livetip")) row.classList.remove("zu-rot-livetip");
      var pixelGrid = chatLoadingPixelGridOf(row);
      if (pixelGrid && pixelGrid.style.display === "none") pixelGrid.style.display = "";
      var clockEl = row.querySelector(".font-mono");
      if (clockEl && clockEl.style && clockEl.style.display === "none") clockEl.style.display = "";
      /* .zu-rotator-elapsed 并入同一选择器串摘除（规则 17 ⑦：不新增遍历） */
      row.querySelectorAll(".zu-whale-tail-wrap,.zu-rot-spinner-ring,.zu-rot-spinner-bar,.zu-rotator-elapsed,.zu-rotator-speed").forEach(function (el) { el.remove(); });
      row.removeAttribute("data-zusage-rotator-slot");
    } catch (e) { }
  }

  function restoreAllChatLoadingRows() {
    try {
      document.querySelectorAll('[data-testid="chat-loading"],[data-zusage-rotator-slot]').forEach(restoreChatLoadingRow);
    } catch (e) { }
  }

  /* 附加时长 span（label 后）+ 悬停 tooltip（data-tip 挂行）的每行对账（status-rotator-work-duration.md（git 历史）；
   * 性能预算 specs/perf-lag-reduction.md 规则 17）：span 判位 nextElementSibling O(1)——零文档级
   * 查询、不缓存节点引用（宿主重建行内节点时下一拍自愈，同鲸鱼尾先例）；textContent/data-tip/
   * classList 全部带比较前置判断，同一秒内重复调用零 DOM 写。
   * v349：气泡从 label 改挂行容器——3.18 宿主 gradient label 自带 filter:drop-shadow(255,0,85
   * 辉光)，filter 不继承但作用整棵子树，气泡作为伪元素子盒被一起泛红光（用户实报「红色 shadow」，
   * CDP computed 实证 label.filter ≠ none / row.filter = none）；挂行即脱离 filter 作用域。
   * label 上的 v348 旧代际 tip 属性/类在此一并清退（热重载残留防双气泡）。 */
  function syncWorkDurationSurface(row, label, wantAppend, text) {
    var sib = label.nextElementSibling;
    var span = sib && sib.classList && sib.classList.contains("zu-rotator-elapsed") ? sib : null;
    if (wantAppend) {
      if (!span) {
        span = document.createElement("span");
        span.className = "zu-rotator-elapsed";
        label.insertAdjacentElement("afterend", span);
      }
      if (span.textContent !== text) zuRotTextSet(span, text);   // v757：原地改文字节点（见 zuRotTextSet）
    } else if (span) {
      span.remove();
    }
    if (label.hasAttribute("data-tip")) label.removeAttribute("data-tip");
    if (label.classList.contains("zu-rot-livetip")) label.classList.remove("zu-rot-livetip");
    if (text) {
      if (row.getAttribute("data-tip") !== text) row.setAttribute("data-tip", text);
      if (!row.classList.contains("zu-rot-livetip")) row.classList.add("zu-rot-livetip");
    } else {
      if (row.hasAttribute("data-tip")) row.removeAttribute("data-tip");
      if (row.classList.contains("zu-rot-livetip")) row.classList.remove("zu-rot-livetip");
    }
  }

  /* 实时速度段（status-rotator-work-duration.md（git 历史） 实时速度段）：**逐行绑定窗格会话**——
   * 行祖先 [data-session-id]（子代理窗格=子会话 sid，行身份不随 tick 变化，expando 缓存
   * 一次）；速率取本行会话的 subRate 槽位实时估算（3s 新鲜度，与速度格「估 X t/s」同源），
   * 主会话行回退 activeStats 字符流估算；**没有会话均值回退**（静态 avg 曾让全部行恒显
   * 同值，用户实报），测不到实时速率整段缺席。判位/写纪律同 v347 规则 17：textContent
   * 带比较前置 + 每行至多 1 次写/秒（row expando 记账），零文档级查询。 */
  function rowPaneSid(row) {
    var cached = row.__zuRotSid, anc = row.__zuRotSidEl;
    if (cached !== undefined && anc && typeof anc.contains === "function" && anc.contains(row)) return cached;
    var el = row;
    while (el && !(el.hasAttribute && el.hasAttribute("data-session-id"))) el = el.parentElement;
    cached = el ? (el.getAttribute("data-session-id") || "") : "";
    row.__zuRotSid = cached;
    row.__zuRotSidEl = el || null;   // 祖先复验：宿主节点复用/移挂时 contains 失败即重走，防错归属
    return cached;
  }
  function syncLiveSpeedSurface(row, label, wantAppend, ctx) {
    ctx = ctx || {};   // 未来 4 参调用兜底：TypeError 会被外层 try 吞成整行循环静默中断
    var text = "", cls = "";
    if (wantAppend) {
      var sid = rowPaneSid(row);
      var rate = null;
      if (ctx.subSlots && sid && ctx.subSlots[sid]) {
        var sl = ctx.subSlots[sid];
        if (sl.rate != null && Date.now() - sl.at <= 3000) rate = sl.rate;
      }
      if (rate == null && (!sid || sid === ctx.mainSid)) rate = ctx.liveTps;   // 主会话行用主会话字符流估算
      if (typeof rate === "number" && isFinite(rate) && rate > 0) {
        text = rate.toFixed(1) + L(" t/s", " t/s");
        /* 档位色与速度格/图例同源（TPS_BANDS 唯一事实源）：档位类是 06 实例样式表的全局
         * 规则（tip 内同款直接生效），loading 行零新增 CSS；切片沙箱无 tpsBand 时回退中性色。 */
        var band = typeof tpsBand === "function" ? tpsBand(rate) : null;
        cls = band ? band.cls : "";
      }
    }
    var after = label.nextElementSibling;
    var pos = after && after.classList && after.classList.contains("zu-rotator-elapsed") ? after : label;
    var spd = pos.nextElementSibling;
    spd = spd && spd.classList && spd.classList.contains("zu-rotator-speed") ? spd : null;
    if (text) {
      if (!spd) {
        spd = document.createElement("span");
        spd.className = "zu-rotator-speed";
        pos.insertAdjacentElement("afterend", spd);
        row.__zuRotSpeed = null;
      }
      var light = !document.documentElement.classList.contains("dark");
      if (light) { if (!spd.classList.contains("zu-light")) spd.classList.add("zu-light"); }
      else if (spd.classList.contains("zu-light")) spd.classList.remove("zu-light");
      var inner = spd.firstChild;   // 我们独占该 span 的子节点（创建后仅此一个内层档位 span）
      var nowMs = Date.now();
      if (!inner || inner.textContent !== text || inner.className !== cls) {
        if (!row.__zuRotSpeed || nowMs - row.__zuRotSpeed.at >= 1000) {
          if (!inner) { inner = document.createElement("span"); spd.appendChild(inner); }
          inner.className = cls;
          zuRotTextSet(inner, text);   // v757：原地改文字节点（见 zuRotTextSet）
          row.__zuRotSpeed = { at: nowMs };
        }
      }
    } else if (spd) {
      spd.remove();
      row.__zuRotSpeed = null;
    }
  }

  function syncChatMountSurface(active, displayStr, tailPath, elapsedMs, ctx) {
    var wantChat = rotatorCfg.enabled;
    if (!wantChat || !active) {
      restoreAllChatLoadingRows();
      return;
    }
    try {
      var rows = document.querySelectorAll('[data-testid="chat-loading"]');
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        row.setAttribute("data-zusage-rotator-slot", "1");
        var label = chatLoadingLabelOf(row);
        if (label) {
          var curText = label.textContent || "";
          /* 「我方最后一次写入」基准挂 label 自身属性（v330）：原先用模块级单例做基准，多个
           * loading 行并存时（多分栏并发请求）行间互踩——先处理的行打字推进把基准改写，
           * 后处理的行的打字机文本被误判「宿主改写」而污染 data-zu-host-label 快照。 */
          var lastWritten = label.getAttribute("data-zu-last-text") || "";
          if (!label.hasAttribute("data-zu-host-label")) {
            label.setAttribute("data-zu-host-label", curText);
            label.setAttribute("data-zu-last-text", curText);
          } else if (curText && curText !== lastWritten && curText !== (label.getAttribute("data-zu-host-label") || "")) {
            /* 宿主中途改写同节点文案（≠我方最后写入、≠已存快照）才重拍——打字机逐帧文本以
             * data-zu-last-text 基准排除，不误拍退化快照 */
            label.setAttribute("data-zu-host-label", curText);
            label.setAttribute("data-zu-last-text", curText);
          }
          if (rotatorCfg.labelSource === "phrases" && displayStr) {
            if (label.textContent !== displayStr) { zuRotTextSet(label, displayStr); label.setAttribute("data-zu-last-text", displayStr); }
          } else if (rotatorCfg.labelSource === "host" && label.hasAttribute("data-zu-host-label")) {
            var hostText = label.getAttribute("data-zu-host-label") || "";
            if (hostText && label.textContent !== hostText) { zuRotTextSet(label, hostText); label.setAttribute("data-zu-last-text", hostText); }
          }
          label.classList.add("zu-rotator-active-label");
        }
        /* 用户规格：轮播文案已内嵌耗时（{elapsed}），宿主自带的独立耗时格隐藏避免双计时；
         * labelSource=host（保留原生文案）时耗时格照常显示。label 未命中（宿主再改结构）时
         * 词组写不进去，耗时格必须留着——否则词组与原生计时双双消失（3.18.0 上的实际症状）。 */
        var clockEl = row.querySelector(".font-mono");
        if (clockEl && clockEl.style) clockEl.style.display = (label && rotatorCfg.labelSource === "phrases" && displayStr) ? "none" : "";
        var pixelGrid = chatLoadingPixelGridOf(row);
        var existingTail = row.querySelector(".zu-whale-tail-wrap");
        if (rotatorCfg.whaleTail) {
          if (pixelGrid) pixelGrid.style.display = "none";
          if (!existingTail) {
            var temp = document.createElement("div");
            temp.innerHTML = whaleTailSvgHtml(tailPath);
            existingTail = temp.firstChild;
            row.insertBefore(existingTail, row.firstChild);
          } else {
            var pathEl = existingTail.querySelector("path");
            if (pathEl && pathEl.getAttribute("d") !== tailPath) pathEl.setAttribute("d", tailPath);
          }
        } else {
          if (existingTail) existingTail.remove();
          if (pixelGrid && pixelGrid.style.display === "none") pixelGrid.style.display = "";
        }
        if (label) {
          /* ①附加工作时长（appendWorkDuration，仅 phrases 接管 label——host 模式宿主耗时格已在，
           * 不重复追加）；②悬停 tooltip（data-tip 同款文案，v349 起挂行容器脱离 label 的
           * filter 作用域）独立于开关①恒随轮播；文案经 workDurationFullText 秒级缓存，
           * 同秒内多行/多拍零重算零写入。 */
          syncWorkDurationSurface(row, label, !!(rotatorCfg.appendWorkDuration && rotatorCfg.labelSource === "phrases"), workDurationFullText(elapsedMs));
          syncLiveSpeedSurface(row, label, !!(rotatorCfg.appendLiveSpeed && rotatorCfg.labelSource === "phrases"), ctx);
        }
      }
    } catch (e) { }
  }

  function restoreBarSpeedCell(mainEl) {
    if (!mainEl) return;
    try {
      mainEl.querySelectorAll(".zu-rotator-bar,.zu-whale-tail-wrap,.zu-rot-spinner-ring,.zu-rot-spinner-bar").forEach(function (el) { el.remove(); });
      mainEl.querySelectorAll(".it").forEach(function (itEl) {
        itEl.classList.remove("zu-it-rotator", "zu-flow-num");
        var ico = itEl.querySelector("svg.ico,.ico");
        if (ico && ico.style && ico.style.display === "none") ico.style.display = "";
      });
    } catch (e) { }
  }

  function collectRotatorLiveContext() {
    var nowMs = Date.now();
    var nowDate = new Date(nowMs);
    var activeStats = null, model = "", provider = "ZCode", sess = null;
    var pendingStart = null;   // v800（GitCode #1）：切回运行中的会话、桥重绑前实例交出的该会话本轮起点
    /* v800（GitCode #1）：loading 行查询提到实例循环之前（仍是每拍这一次查询）——切回瞬间 DOM 先于实例
     * 换会话，实例交出的起点要按行所属窗格的会话取，否则这一段会回落到首见起算。 */
    var domChatLoading = null;
    try { domChatLoading = document.querySelector('[data-testid="chat-loading"]'); } catch (e) { }
    var rowSid = "";
    try { rowSid = domChatLoading ? rowPaneSid(domChatLoading) : ""; } catch (e) { }
    var slotTables = [];
    for (var i = 0; i < instances.length; i++) {
      var inst = instances[i];
      var st = inst.rotatorStats && inst.rotatorStats(rowSid);
      if (inst.subRateSlots) {
        try {
          var slTable = inst.subRateSlots();
          if (slTable && slotTables.indexOf(slTable) < 0) slotTables.push(slTable);
        } catch (eSubSlots) { }
      }
      if (!activeStats && st && st.stats && !st.stats.complete) {
        activeStats = st.stats;
        model = st.model || model;
        provider = st.provider || provider;
        sess = st.session || sess;
        pendingStart = st.startedAt || null;   // 只认本实例记下的起点：多分栏下别家窗格的起点不混用
      }
      /* v800（GitCode #1）：刚切回运行中的会话时桥还没重绑，实例交不出 stats、只带着该会话本轮记下的起点——
       * 取首个给出起点的实例，时长不在这一拍从 0 重计；重绑后 stats.startedAt 接管。 */
      if (!activeStats && pendingStart === null && st && st.startedAt) pendingStart = st.startedAt;
      if (!activeStats && st && !model && st.model) {   // 与原 break 版严格等价：首个活跃实例之后不再回看非活跃实例的 model/session
        model = st.model;
        provider = st.provider || provider;
        sess = st.session || sess;
      }
    }
    var subSlots = null;
    if (slotTables.length === 1) subSlots = slotTables[0];
    else if (slotTables.length > 1) {
      /* 多实例（分屏/辅助对话）各持本 pane 槽位表：合并到临时表供逐行查询——绝不回写各
       * 实例自身表（subRateTick 会对不在本 pane 运行清单的键 detach，混入他实例键会被误
       * 解绑）。子会话 sid 全局唯一，浅合并无碰撞；多表并存时每 tick 新建一次。 */
      subSlots = {};
      for (var t = 0; t < slotTables.length; t++) {
        var tab = slotTables[t];
        for (var sk in tab) if (!(sk in subSlots)) subSlots[sk] = tab[sk];
      }
    }
    var isRunning = !!(activeStats && !activeStats.complete) || !!domChatLoading;
    var startedAt = (activeStats && activeStats.startedAt) || pendingStart || (rotatorRuntime.turnStartedAt) || nowMs;
    if (isRunning && !rotatorRuntime.turnStartedAt) {
      rotatorRuntime.turnStartedAt = (activeStats && activeStats.startedAt) || pendingStart || nowMs;
      startedAt = rotatorRuntime.turnStartedAt;
    } else if (!isRunning) {
      rotatorRuntime.turnStartedAt = 0;
    }
    var elapsedMs = isRunning ? Math.max(0, nowMs - startedAt) : 0;
    var phase = "running";
    if (isRunning) {
      if (elapsedMs >= (rotatorCfg.longAfterMs || 30000)) phase = "long";
      else if ((activeStats && activeStats.phase === "thinking" && !activeStats.runningTool && !activeStats.characterRate) || elapsedMs < 15000) phase = "thinking";
    }
    else if ((activeStats && activeStats.phase === "thinking" && !activeStats.runningTool && !activeStats.characterRate) || elapsedMs < 15000) phase = "thinking";

    var tps = 0;
    if (activeStats && typeof activeStats.characterRate === "number" && activeStats.characterRate > 0) {
      tps = activeStats.characterRate / 2;
    } else if (sess && typeof sess.avg_tps === "number" && sess.avg_tps > 0) {
      tps = sess.avg_tps;
    } else if (state.data && Array.isArray(state.data.recent) && state.data.recent[0] && state.data.recent[0].avg_tps > 0) {
      tps = state.data.recent[0].avg_tps;
    }
    var runningToolName = activeStats && activeStats.runningTool && activeStats.runningTool.name ? activeStats.runningTool.name : "";
    var runningToolVerb = runningToolName ? zuToolVerb(runningToolName) : "";

    return {
      now: nowDate,
      nowMs: nowMs,
      active: isRunning,
      phase: phase,
      elapsedMs: elapsedMs,
      model: model || (state.data && state.data.session && state.data.session.model) || "AI",
      provider: provider || "ZCode",
      tps: tps,
      /* 实时速度段专用：仅实时估算（主会话字符流÷2），不含 avg 回退——静态会话均值
       * 曾让所有 loading 行恒显同一数值（用户实报「一直是 76」）；子代理行走 subSlots。 */
      liveTps: (activeStats && typeof activeStats.characterRate === "number" && activeStats.characterRate > 0) ? activeStats.characterRate / 2 : null,
      mainSid: (sess && sess.sid) || "",
      subSlots: subSlots,
      runningToolName: runningToolName,
      runningToolVerb: runningToolVerb,
      toolsCount: (sess && sess.tool_calls) || 0,
      retryCount: (sess && sess.retries) || 0,
      retryMax: 3,
      pendingCount: 0,
      firstTurn: !sess || (sess.turns || 0) <= 1,
      hour: nowDate.getHours(),
      detail: runningToolVerb
    };
  }

  function forceNextRotatorPhrase(ctxOverride) {
    var ctx = ctxOverride || collectRotatorLiveContext();
    var raw = pickRotatorPhrase(ctx.phase, ctx);
    rotatorRuntime.rawPhrase = raw;
    rotatorRuntime.renderedPhrase = formatRotatorPlaceholders(raw, ctx);
    rotatorRuntime.typeChars = Array.from(rotatorRuntime.renderedPhrase);
    if (!rotatorCfg.typeSpeedMs || rotatorCfg.typeSpeedMs <= 0) {
      rotatorRuntime.typeIndex = rotatorRuntime.typeChars.length;
      rotatorRuntime.displayedText = rotatorRuntime.renderedPhrase;
    } else {
      rotatorRuntime.typeIndex = Math.min(1, rotatorRuntime.typeChars.length);
      rotatorRuntime.displayedText = rotatorRuntime.typeChars.slice(0, rotatorRuntime.typeIndex).join("");
    }
    rotatorRuntime.lastPickAt = ctx.nowMs;
    rotatorRuntime.lastTypeAt = ctx.nowMs;
    return rotatorRuntime.renderedPhrase;
  }

  function rotatorMasterTick() {
    if (stale()) return;
    if (!rotatorCfg.enabled) {
      /* 关闭态零挂载（规则 30）：不开定时器、不挂样式、不扫文档——遗留 DOM 还原已由本代启动时的
       * zuRotatorBootSweep 一次性完成。只有本代开启过（定时器仍在）才在这里一次性停机并还原已接管
       * 的 loading 行（设置变更尾部 / setConfig 直调本函数即立即生效，不等下一拍）。 */
      if (rotatorTimer) zuRotatorStopRuntime();
      return;
    }
    try {
      ensureRotatorStyleMounted();
      /* 惰性启动：显式开启后的首次对账同时建 65ms 定时器（规则 21 可见性门控） */
      ensureRotatorTimer();
      var ctx = collectRotatorLiveContext();
      var effectiveActive = !!ctx.active;
      var wasActive = rotatorRuntime.active;
      rotatorRuntime.active = effectiveActive;

      // Check tool switch for whale tail random action
      if (ctx.runningToolName && ctx.runningToolName !== rotatorRuntime.lastToolName) {
        rotatorRuntime.lastToolName = ctx.runningToolName;
        var wm = rotatorCfg.whaleTailMotion || {};
        if (rotatorCfg.whaleTail && wm.enabled && wm.action === "random" && wm.toolSwitchEnabled) {
          if (Math.random() < (typeof wm.toolSwitchChance === "number" ? wm.toolSwitchChance : 0.65)) {
            var pool = Array.isArray(wm.randomActions) && wm.randomActions.length ? wm.randomActions : ["wag", "sway", "twist", "official"];
            var candidates = pool.filter(function (a) { return a !== rotatorRuntime.currentTailAction; });
            var nextAct = (candidates.length ? candidates : pool)[Math.floor(Math.random() * (candidates.length || pool.length))] || "wag";
            switchWhaleTailAction(nextAct);
          }
        }
      } else if (!ctx.runningToolName) {
        rotatorRuntime.lastToolName = "";
      }

      if (effectiveActive) {
        var phaseChanged = ctx.phase !== rotatorRuntime.lastPhase;
        rotatorRuntime.lastPhase = ctx.phase;
        if (!wasActive || phaseChanged || !rotatorRuntime.rawPhrase || (ctx.nowMs - rotatorRuntime.lastPickAt >= rotatorCfg.intervalMs)) {
          forceNextRotatorPhrase(ctx);
        } else {
          // Live update dynamic placeholders ({elapsed}, {tps}) once typing completes
          var reRendered = formatRotatorPlaceholders(rotatorRuntime.rawPhrase, ctx);
          if (rotatorRuntime.typeIndex >= rotatorRuntime.typeChars.length) {
            rotatorRuntime.renderedPhrase = reRendered;
            rotatorRuntime.displayedText = reRendered;
          } else if (rotatorCfg.typeSpeedMs > 0 && ctx.nowMs - rotatorRuntime.lastTypeAt >= rotatorCfg.typeSpeedMs) {
            var steps = Math.max(1, Math.floor((ctx.nowMs - rotatorRuntime.lastTypeAt) / rotatorCfg.typeSpeedMs));
            rotatorRuntime.typeIndex = Math.min(rotatorRuntime.typeChars.length, rotatorRuntime.typeIndex + steps);
            rotatorRuntime.displayedText = rotatorRuntime.typeChars.slice(0, rotatorRuntime.typeIndex).join("");
            rotatorRuntime.lastTypeAt = ctx.nowMs;
          }
        }
      }

      if (effectiveActive || wasActive || rotatorRuntime.chatSlotsDirty) {
        var tailPath = effectiveActive && rotatorCfg.whaleTail ? currentWhaleTailPath(ctx.nowMs, ctx.tps) : "";
        syncChatMountSurface(ctx.active, rotatorRuntime.displayedText, tailPath, ctx.elapsedMs, ctx);
        rotatorRuntime.chatSlotsDirty = effectiveActive;
      }
    } catch (e) {
      FATAL.rotatorErr = String((e && e.stack) || e);
    }
  }

  var lastRotatorFrameAt = 0;
  function rotatorFrameStep() {
    var now = Date.now();
    var minGap = rotatorRuntime.active ? 65 : 250;
    if (now - lastRotatorFrameAt < minGap) return;
    lastRotatorFrameAt = now;
    rotatorMasterTick();
  }
  /* v268 移植时 rotatorFrameStep 未接线：打字机永久停在首字（症状=只显示「长」）、鲸鱼帧只能靠
   * ~1.5s 一次的 render 重建推进（视觉=完全静止，用户误判为压缩损坏）。这里用 65ms 定时器
   * 驱动——不用 rAF（被遮挡窗口 rAF 冻结是本项目实证纪律，v276）；stale 自清 +
   * disposeOverlay→zuRotatorDisposeAll 清除，热重载旧代际定时器下个 tick 自杀。
   * 规则 30（取代原关闭态 1s 节流）：定时器只在显式开启后才惰性建立——关闭（缺省）态不存在任何
   * 轮播定时器；经 createVisibleInterval 挂可见性门控（规则 21），无该函数的切片回退原生定时器。 */
  var rotatorTimer = null;
  function rotatorIntervalTick() {
    if (stale()) { clearInterval(rotatorTimer); rotatorTimer = null; return; }
    rotatorFrameStep();
  }
  function ensureRotatorTimer() {
    if (rotatorTimer) return;
    rotatorTimer = typeof createVisibleInterval === "function" ? createVisibleInterval(rotatorIntervalTick, 65) : setInterval(rotatorIntervalTick, 65);
  }
  /* 关闭时的统一停机：清定时器 + 立即还原已接管的 loading 行（一次性，非周期；dispose 走
   * zuRotatorDisposeAll 的同款清理）。无活跃 loading 行时复位计时起点，防「运行中禁用→新轮→再启用」
   * 沿用旧起点虚高 {elapsed}。 */
  function zuRotatorStopRuntime() {
    if (rotatorTimer) { clearInterval(rotatorTimer); rotatorTimer = null; }
    rotatorRuntime.chatSlotsDirty = false;
    restoreAllChatLoadingRows();
    try { if (!document.querySelector('[data-testid="chat-loading"]')) rotatorRuntime.turnStartedAt = 0; } catch (eReset) { }
  }
  /* 规则 30：遗留 DOM 还原改一次性引导——本代启动时对轮播选择器做一次全文档清理（上一代未及还原
   * 的接管痕迹），之后不再周期扫描。 */
  function zuRotatorBootSweep() {
    try {
      restoreAllChatLoadingRows();
      document.querySelectorAll(".zusage-root .zu-main").forEach(restoreBarSpeedCell);
    } catch (e) { }
  }
  zuRotatorBootSweep();
  if (rotatorCfg.enabled) rotatorMasterTick();

  /* ---------- 底部实时预览引擎（用户规格：预览固定到轮播设置最底部并联动全部设置）----------
   * 独立于真实运行态（rotatorRuntime 不被预览污染）：自带 65ms 定时器、打字机、换条节奏、
   * 鲸鱼帧与 {elapsed} 走表；样式复用全局 .zu-rotator-active-label / .zu-whale-tail CSS，
   * updateRotatorStylesheet 在每次设置变更后重生成 → 主题/渐变/动效/炫彩自动联动。
   * 面板关闭（元素脱离 DOM）下一拍自清定时器；dispose 同步清除。 */
  var rotPreview = {
    timer: null, panelEl: null, secEl: null,
    raw: "", rendered: "", displayed: "",
    chars: [], typeIndex: 0, pickAt: 0, typeAt: 0,
    frameIdx: 0, lastFrameAt: 0, startedAt: 0, labelEl: null, pathEl: null
  };   /* packId 已随定点预览移除 */
  function ensureRotPreviewTimer() {
    if (rotPreview.timer) return;
    rotPreview.timer = typeof createVisibleInterval === "function" ? createVisibleInterval(rotPreviewTick, 65) : setInterval(rotPreviewTick, 65);
  }
  function rotPreviewCtx(now) {
    var d = new Date(now);
    return {
      now: d, nowMs: now, active: true, phase: "running",
      elapsedMs: Math.max(0, now - (rotPreview.startedAt || now)),
      model: (state.data && state.data.session && state.data.session.model) || "DeepSeek-V3",
      provider: "ZCode", tps: 42.5,
      runningToolName: "Bash",
      runningToolVerb: (typeof zuToolVerb === "function" ? zuToolVerb("Bash") : "执行命令"),
      toolsCount: 3, retryCount: 0, retryMax: 3, pendingCount: 0, firstTurn: false,
      hour: d.getHours(), detail: ""
    };
  }
  function rotPreviewPoolPick(ctx) {
    return pickRotatorPhrase(ctx.phase, ctx);   /* 词包定点预览已随「预览」按钮移除，统一走开启词包词池 */
  }
  function renderRotPreview() {
    var el = rotPreview.panelEl;
    if (!el) return;
    var stage = el.querySelector(".zu-rot-prev-stage");
    if (!stage) return;
    var esc3 = function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
    var showWhale = !!rotatorCfg.whaleTail;
    var path = "";
    if (showWhale) {
      var poses = decodeWhaleTailPoses(rotatorRuntime.currentTailAction || "wag");
      path = poses && poses.length ? poses[0] : "M0 0 Z";
    }
    rotPreview.frameIdx = 0;
    rotPreview.lastFrameAt = 0;
    rotPreview.startedAt = rotPreview.startedAt || Date.now();
    rotPreview.raw = "";
    rotPreview.pickAt = 0;   // 重建后下一拍立即按新设置取短语
    stage.innerHTML = '<div class="zu-rot-prev-row">' + (showWhale ? whaleTailSvgHtml(path) : "") +
      '<span class="zcode-loading-label text-ui-base font-medium zu-rotator-active-label">' + esc3(rotPreview.displayed || "…") + "</span></div>";
    rotPreview.labelEl = stage.querySelector(".zu-rotator-active-label");
    rotPreview.pathEl = showWhale ? stage.querySelector(".zu-whale-tail path") : null;
  }
  function rotPreviewTick() {
    try {
      FATAL.rotPrevTick = (FATAL.rotPrevTick || 0) + 1;
      var pv = rotPreview;
      var el = pv.panelEl;
      if (!el || !el.isConnected) {
        if (pv.timer) { clearInterval(pv.timer); pv.timer = null; }
        return;
      }
      /* 可见性判据不能用 offsetParent——fixed 面板（.panel{position:fixed}）的后代在 Chromium
       * 上 offsetParent 恒为 null，会把每一拍都拦掉（实机 diag rotPrevGate 实证）。改用
       * getClientRects 空列表判 display:none；VM 桩无此方法时视为可见。 */
      var hiddenNow = !!(pv.secEl && pv.secEl.hidden);
      if (!hiddenNow && el.classList && !el.classList.contains("open")) hiddenNow = true;   /* closeSettings 摘 .open 且整树脱离文档，关闭判据沿用 .open */
      if (!hiddenNow && el.getClientRects) hiddenNow = el.getClientRects().length === 0;
      FATAL.rotPrevGate = [!!el, el && el.isConnected, hiddenNow].join(",");
      if (hiddenNow) return;   // 面板收起/切走分区时静默跳过
      var now = Date.now();
      pv.startedAt = pv.startedAt || now;
      /* 鲸鱼帧推进先于 host 分支：labelSource=host 时真实 loading 行的鲸鱼照常摆动，预览必须一致。 */
      if (pv.pathEl) {
        var poses = decodeWhaleTailPoses(rotatorRuntime.currentTailAction || "wag");
        if (poses && poses.length) {
          var hz = resolveWhaleTailSpeedHz(rotatorCfg.whaleTailMotion || {}, 0, rotatorRuntime.currentTailAction || "wag");
          var iv = Math.max(12, Math.round(1000 / (hz * poses.length)));
          if (!pv.lastFrameAt) pv.lastFrameAt = now;
          var st2 = Math.floor((now - pv.lastFrameAt) / iv);
          if (st2 >= 1) {
            pv.lastFrameAt += st2 * iv;
            pv.frameIdx = (pv.frameIdx + st2) % poses.length;
            pv.pathEl.setAttribute("d", poses[pv.frameIdx]);
          }
        }
      }
      var ctx = rotPreviewCtx(now);
      if (rotatorCfg.labelSource === "host") {
        pv.displayed = L("工作中...", "Working...");
        if (pv.labelEl && pv.labelEl.textContent !== pv.displayed) pv.labelEl.textContent = pv.displayed;
        return;
      }
      /* 按条定向预览：锚有效且文案源为短语时强制播放该条（驻留直到停止/失配），跳过时钟换条 */
      var cpForced = (typeof rotCpPreviewValid === "function") ? rotCpPreviewValid() : null;
      var forcedPlay = !!(cpForced && rotatorCfg.labelSource !== "host" && cpForced.text);
      if (forcedPlay && pv.raw !== cpForced.text) {
        pv.raw = cpForced.text;
        pv.rendered = formatRotatorPlaceholders(pv.raw, ctx);
        pv.chars = Array.from(pv.rendered);
        pv.typeIndex = (!rotatorCfg.typeSpeedMs || rotatorCfg.typeSpeedMs <= 0) ? pv.chars.length : Math.min(1, pv.chars.length);
        pv.displayed = pv.chars.slice(0, pv.typeIndex).join("");
        pv.pickAt = now;
        pv.typeAt = now;
      }
      if (!forcedPlay && (!pv.raw || now - pv.pickAt >= (rotatorCfg.intervalMs || 3500))) {
        pv.raw = rotPreviewPoolPick(ctx);
        pv.rendered = formatRotatorPlaceholders(pv.raw, ctx);
        pv.chars = Array.from(pv.rendered);
        pv.typeIndex = (!rotatorCfg.typeSpeedMs || rotatorCfg.typeSpeedMs <= 0) ? pv.chars.length : Math.min(1, pv.chars.length);
        pv.displayed = pv.chars.slice(0, pv.typeIndex).join("");
        pv.pickAt = now;
        pv.typeAt = now;
      } else if (pv.typeIndex < pv.chars.length) {
        if (rotatorCfg.typeSpeedMs > 0 && now - pv.typeAt >= rotatorCfg.typeSpeedMs) {
          var steps = Math.max(1, Math.floor((now - pv.typeAt) / rotatorCfg.typeSpeedMs));
          pv.typeIndex = Math.min(pv.chars.length, pv.typeIndex + steps);
          pv.displayed = pv.chars.slice(0, pv.typeIndex).join("");
          pv.typeAt = now;
        }
      } else {
        var re = formatRotatorPlaceholders(pv.raw, ctx);
        if (re !== pv.rendered) { pv.rendered = re; pv.chars = Array.from(re); pv.displayed = re; }
      }
      if (pv.labelEl && pv.labelEl.textContent !== pv.displayed) pv.labelEl.textContent = pv.displayed;
    } catch (e) { FATAL.rotPrevErr = String((e && e.stack) || e); }
  }

  /* ---------- 设置面板「状态轮播」(data-sec="rotator") UI 与事件委托 ---------- */
  /* 词包清单（内置 + 已登记扩展包）：分区 HTML 与包到达后的原地刷新共用同一构建。 */
  /* 词包短语去重文本集（2026-12-06 用户拍板：清单徽标与查看弹框必须同数）——三相合并、同句只算一次；
   * 只列字符串条目（{ text, weight } 加权条目与弹框既有行为一致不列），保证两个数字永远相同 */
  function zuRotPackUniqueTexts(pack, loc) {
    var locPack = pack && pack.phrases && (pack.phrases[loc] || pack.phrases.zh || pack.phrases.en);
    var out = [];
    if (!locPack) return out;
    ["thinking", "running", "long"].forEach(function (ph) {
      var arr = locPack[ph];
      if (!Array.isArray(arr)) return;
      arr.forEach(function (t) {
        if (typeof t === "string" && t && out.indexOf(t) < 0) out.push(t);
      });
    });
    return out;
  }

  function zuRotPackGridHtml() {
    var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
    var loc = state.lang === "en" ? "en" : "zh";
    return ZU_ROTATOR_PACK_META.map(function (pm) {
      var pack = ZU_ROTATOR_PACK_BY_ID[pm.id];
      var cnt = zuRotPackUniqueTexts(pack, loc).length;
      var checked = (rotatorCfg.enabledPacks || []).indexOf(pm.id) >= 0 ? " checked" : "";
      return '<div class="zu-rot-pack-item">' +
        '<label><input type="checkbox" class="zu-rot-pack-cb" data-pack="' + pm.id + '"' + checked + '> ' +
        esc(L(pm.zh, pm.en)) + '</label>' +
        '<button type="button" class="zu-rot-btn zu-rot-pack-view" data-pack="' + pm.id + '">' + L("查看", "View") + '</button>' +
        '<small>' + cnt + '</small></div>';
    }).join("");
  }

  /* 扩展词包状态行文案：载入数与来源（远程/导入），未载入时提示导入入口。 */
  function zuRotExtraStatusText() {
    var n = ZU_ROTATOR_EXTRA_PACKS.length;
    if (!n) {
      var msg = "";
      try {
        var f = JSON.parse(ls(ZU_ROTATOR_EXTRA_FAIL_LS_KEY, "null"));
        if (f && typeof f === "object" && f.msg) msg = String(f.msg).slice(0, 80);
      } catch (e) { }
      return msg
        ? L("扩展词包未载入（自动下载失败：" + msg + "；可用「导入词包 JSON」手动装载）", "Extra packs not loaded (download failed: " + msg + "; use Import packs JSON)")
        : L("扩展词包未载入（自动下载失败时可用「导入词包 JSON」）", "Extra packs not loaded (import a JSON file if auto-download failed)");
    }
    var st = zuRotReadExtraStore();
    return st && st.src === "import"
      ? L("已导入 " + n + " 个扩展词包", "Imported " + n + " extra pack(s)")
      : L("已载入 " + n + " 个扩展词包（远程）", n + " extra pack(s) loaded (remote)");
  }

  /* 包到达/导入时面板若开着：仅原地刷新词包清单与状态行，不整面板重渲染。 */
  function zuRotRefreshPackGrid() {
    var sec = document.querySelector('[data-sec="rotator"]');
    if (!sec || !sec.isConnected) return;
    var grid = sec.querySelector(".zu-rot-pack-grid");
    if (grid) grid.innerHTML = zuRotPackGridHtml();
    var st = sec.querySelector(".zu-rot-extra-status");
    if (st) st.textContent = zuRotExtraStatusText();
    sec.querySelectorAll(".zu-rot-pack-cb").forEach(function (cb) {
      cb.checked = (rotatorCfg.enabledPacks || []).indexOf(cb.getAttribute("data-pack")) >= 0;
    });
  }

  function zuRotatorSectionHtml(isOpen) {
    ensureRotatorStyleMounted();
    var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
    var settingRow = function (input, title, note) { return "<label>" + input + "<span>" + title + "<em>" + note + "</em></span></label>"; };
    var open = isOpen !== undefined ? !!isOpen : (state && state.settingsSec === "rotator");
    return '<section class="zu-settings-section" data-sec="rotator"' + (open ? "" : " hidden") + '>' +
      '<div class="cap zu-rot-cap"><span>' + L("状态轮播与小鲸鱼动画", "Status Rotator & Whale Tail") + '</span>' +
        '<button type="button" class="zu-rot-btn zu-rot-credit zu-rot-tipt" data-tip="' + esc(L("打开上游原作者仓库（dsh-status-rotator）", "Open the original upstream project (dsh-status-rotator)")) + '">' + L("原作者", "Original author") + '</button></div>' +
      '<div class="zu-settings-card">' +
        settingRow('<input type="checkbox" class="zu-rot-enable">', L("启用状态轮播", "Enable status rotator"), L("在模型思考/生成/长耗时期间于消息流 Loading 行轮播趣味状态短语，支持 17 种实时统计占位符（如 {elapsed}、{tps}、{model}）。状态条速度格保持原生外观。", "Rotates witty status phrases in the chat loading row with 17 live placeholders ({elapsed}, {tps}, {model}, etc.). The status bar speed cell keeps its native look.")) +
        settingRow('<input type="checkbox" class="zu-rot-append-duration">', L("追加工作时长", "Append work duration"), L("在轮播文案后追加宿主同款「工作中 X 分 X 秒」实时耗时（与消息流折叠头的原生计时同源同格式，逐秒跳动）；悬停轮播文案也可随时查看。仅「趣味词库轮播」来源生效。", "Appends the native-style working duration (same source and format as the host's turn header timer) after the rotator phrase; also available as a hover tooltip. Applies to the phrase-packs label source.")) +
        settingRow('<input type="checkbox" class="zu-rot-append-speed">', L("追加实时速度", "Append live speed"), L("在轮播文案后追加「X t/s」实时速度（档位配色与状态栏速度格一致）：子代理行显示该子代理的实时估算（与状态栏「估 X t/s」同源），主会话行显示本会话字符流估算；仅在测得实时速率时显示，不显示会话平均或假 0。仅「趣味词库轮播」来源生效。", "Appends a live \"X t/s\" readout after the rotator phrase, colored with the same speed bands as the status bar: sub-agent panes show their own live estimate (same source as the status bar), the main pane shows its streaming estimate; shown only while a live rate is measured, never a session average or a fake 0. Applies to the phrase-packs label source.")) +
        '<div class="zu-rot-inline-row">' +
          '<span>' + L("文案来源", "Label source") + '</span>' +
          '<select class="zu-rot-select zu-rot-source">' +
            '<option value="phrases">' + L("趣味词库轮播", "Phrase packs") + '</option>' +
            '<option value="host">' + L("保留宿主原生文案（仅套用外观与鲸鱼尾巴）", "Host label (appearance & whale tail only)") + '</option>' +
          '</select>' +
          '<span>' + L("轮播间隔(ms)", "Interval (ms)") + '</span>' +
          '<input type="number" class="zu-rot-num zu-rot-interval" min="500" max="60000" step="100">' +
          '<span>' + L("打字机(ms/字)", "Typewriter (ms)") + '</span>' +
          '<input type="number" class="zu-rot-num zu-rot-typespeed" min="0" max="200" step="5">' +
        '</div>' +
      '</div>' +

      '<div class="cap">' + L("DeepSeek 小鲸鱼摇尾巴 SVG 帧动画", "DeepSeek Whale Tail SVG Frame Animation") + '</div>' +
      '<div class="zu-settings-card">' +
        settingRow('<input type="checkbox" class="zu-rot-whaletail">', L("显示小鲸鱼尾巴图标", "Show whale tail SVG icon"), L("在消息流 Loading 行以 DeepSeek 小鲸鱼尾巴 SVG 动画替换原生加载像素点（150 帧流畅循环 + 6 帧轮廓桥接过渡，体积压缩至 ~76KB）。", "Replaces the loading pixels in the chat loading row with the 150-frame DeepSeek whale tail SVG animation (~76KB compressed with 6-frame contour morphing).")) +
        settingRow('<input type="checkbox" class="zu-rot-whalerainbow">', L("尾巴炫彩流光填充", "Rainbow gradient fill on whale tail"), L("开启后小鲸鱼尾巴跟随流光渐变色；关闭后跟随当前文字颜色。", "Fills the whale tail with the active flowing gradient; off uses currentColor.")) +
        '<div class="zu-rot-inline-row">' +
          '<span>' + L("摆尾动作", "Tail motion") + '</span>' +
          '<select class="zu-rot-select zu-rot-tail-action">' +
            '<option value="random">' + L("随机切换（含 6 帧平滑过渡）", "Random (with 6-frame smooth morph)") + '</option>' +
            '<option value="wag">' + L("翻转摆尾 (wag)", "Flip wag (wag)") + '</option>' +
            '<option value="sway">' + L("左右摆尾 (sway)", "Side sway (sway)") + '</option>' +
            '<option value="twist">' + L("扭转摆尾 (twist)", "3D twist (twist)") + '</option>' +
            '<option value="official">' + L("官方原版晃动 (official)", "Official wobble (official)") + '</option>' +
          '</select>' +
          '<span>' + L("摆尾调速", "Speed mode") + '</span>' +
          '<select class="zu-rot-select zu-rot-tail-speedmode">' +
            '<option value="tps">' + L("随实时 TPS 档位加速", "Scale with live TPS") + '</option>' +
            '<option value="fixed">' + L("固定频率 (Hz)", "Fixed frequency (Hz)") + '</option>' +
          '</select>' +
          '<span>' + L("频率(Hz)", "Hz") + '</span>' +
          '<input type="number" class="zu-rot-num zu-rot-fixedhz" min="0.1" max="4" step="0.05">' +
          '<label><input type="checkbox" class="zu-rot-tail-toolswitch"> ' + L("工具调用时随机换动作", "Switch action on tool call") + '</label>' +
        '</div>' +
      '</div>' +

      '<div class="cap">' + L("流光外观与主题预设", "Flowing Gradient & Appearance Themes") + '</div>' +
      '<div class="zu-settings-card">' +
        '<div class="zu-rot-inline-row">' +
          '<span>' + L("外观主题", "Theme preset") + '</span>' +
          '<select class="zu-rot-select zu-rot-theme">' +
            Object.keys(ZU_APPEARANCE_THEMES).map(function (k) {
              var t = ZU_APPEARANCE_THEMES[k];
              return '<option value="' + k + '">' + esc(L(t.zh, t.en)) + '</option>';
            }).join("") +
          '</select>' +
          '<label><input type="checkbox" class="zu-rot-grad-enable"> ' + L("启用日夜自适应流光渐变", "Day/Night adaptive flowing gradient") + '</label>' +
          '<span>' + L("流光方向", "Direction") + '</span>' +
          '<select class="zu-rot-select zu-rot-grad-dir">' +
            '<option value="ltr">' + L("从左到右", "Left to right") + '</option>' +
            '<option value="rtl">' + L("从右到左", "Right to left") + '</option>' +
          '</select>' +
          '<span>' + L("动效", "Animation") + '</span>' +
          '<select class="zu-rot-select zu-rot-anim">' +
            '<option value="none">' + L("无", "None") + '</option>' +
            '<option value="breathe">' + L("呼吸脉冲", "Breathe") + '</option>' +
            '<option value="glitch">' + L("故障抖动", "Glitch") + '</option>' +
          '</select>' +
        '</div>' +
      '</div>' +

      '<div class="cap">' + L("内置词包与排程预设", "Built-in Phrase Packs & Presets") + '</div>' +
      '<div class="zu-settings-card">' +
        '<div class="zu-rot-inline-row">' +
          '<span>' + L("场景预设", "Scene preset") + '</span>' +
          '<select class="zu-rot-select zu-rot-preset">' +
            Object.keys(ZU_ROTATOR_BUILTIN_PRESETS).map(function (k) {
              var pr = ZU_ROTATOR_BUILTIN_PRESETS[k];
              return '<option value="' + k + '">' + esc(L(pr.zh, pr.en)) + '</option>';
            }).join("") +
          '</select>' +
          '<button type="button" class="zu-rot-btn zu-rot-extra-import">' + L("导入词包 JSON", "Import packs JSON") + '</button>' +
          '<input type="file" class="zu-rot-extra-file" accept=".json,application/json" hidden>' +
          '<button type="button" class="zu-rot-btn zu-rot-packs-all">' + L("全选词包", "Select all") + '</button>' +
          '<button type="button" class="zu-rot-btn zu-rot-packs-default">' + L("恢复默认词包", "Default packs") + '</button>' +
          '<label><input type="checkbox" class="zu-rot-schedule-enable"> ' + L("按工作时段/深夜自动切换预设", "Auto-switch preset by schedule") + '</label>' +
        '</div>' +
        '<div class="zu-rot-pack-grid">' + zuRotPackGridHtml() + '</div>' +
        '<div class="zu-rot-extra-row">' +
          '<span class="zu-rot-extra-status">' + esc(zuRotExtraStatusText()) + '</span>' +
        '</div>' +
      '</div>' +

      '<div class="cap">' + L("自定义短语", "Custom Phrases") +
        '<button type="button" class="zu-rot-btn zu-rot-cp-mode zu-rot-tipt" data-tip="' + rotCpEsc(L("在可视化表单与「每行一条」的文本语法之间切换；文本模式适合批量粘贴", "Switch between the visual form and one-line-per-phrase syntax (for bulk paste)")) + '">' + rotCpModeBtnText() + '</button>' +
      '</div>' +
      '<div class="zu-settings-card zu-rot-cp-card">' + rotCpCardInner() + '</div>' +

      '<div class="zu-rot-prev-fix">' +
      '<div class="zu-settings-card">' +
        '<div class="zu-rot-prev-stage"></div>' +
        '<div class="zu-rot-pack-preview" data-zu-rot-preview hidden></div>' +
      '</div>' +
      '</div>' +
    '</section>';
  }

  function zuRotatorSyncPanel(panelEl) {
    if (!panelEl) return;
    ensureRotatorStyleMounted();
    var q = function (sel) { return panelEl.querySelector(sel); };
    var setCb = function (sel, val) { var el = q(sel); if (el) el.checked = !!val; };
    var setVal = function (sel, val) { var el = q(sel); if (el) el.value = String(val); };

    setCb(".zu-rot-enable", rotatorCfg.enabled);
    setCb(".zu-rot-append-duration", rotatorCfg.appendWorkDuration);
    setCb(".zu-rot-append-speed", rotatorCfg.appendLiveSpeed);
    setVal(".zu-rot-source", rotatorCfg.labelSource);
    setVal(".zu-rot-interval", rotatorCfg.intervalMs);
    setVal(".zu-rot-typespeed", rotatorCfg.typeSpeedMs);

    setCb(".zu-rot-whaletail", rotatorCfg.whaleTail);
    setCb(".zu-rot-whalerainbow", rotatorCfg.whaleTailRainbow);
    setVal(".zu-rot-tail-action", rotatorCfg.whaleTailMotion.action);
    setVal(".zu-rot-tail-speedmode", rotatorCfg.whaleTailMotion.speedMode);
    setVal(".zu-rot-fixedhz", rotatorCfg.whaleTailMotion.fixedSpeedHz);
    setCb(".zu-rot-tail-toolswitch", rotatorCfg.whaleTailMotion.toolSwitchEnabled);

    setVal(".zu-rot-theme", rotatorCfg.appearance.theme);
    setCb(".zu-rot-grad-enable", rotatorCfg.appearance.gradient.enabled);
    setVal(".zu-rot-grad-dir", rotatorCfg.appearance.gradient.direction);
    setVal(".zu-rot-anim", rotatorCfg.appearance.animation);

    setVal(".zu-rot-preset", rotatorCfg.activePreset);
    setCb(".zu-rot-schedule-enable", rotatorCfg.scheduleEnabled);

    panelEl.querySelectorAll(".zu-rot-pack-cb").forEach(function (cb) {
      cb.checked = (rotatorCfg.enabledPacks || []).indexOf(cb.getAttribute("data-pack")) >= 0;
    });
    /* 实时预览接线：syncPanel 在早期 buildPanel（boot 预构建，issue #55）与每次设置变更后都会被
     * 调用——定时器只在轮播分区为当前分区时存活（state.settingsSec 是分区可见性事实源：
     * activateSettingsSec 单一出口维护，boot 预构建期默认 display → 不启动），避免常驻空转
     * 定时器（lifecycle 计数契约）。 */
    if (!panelEl.classList || panelEl.classList.contains("open")) {   /* 多实例 renderAll 广播不得把 panelEl 翻到关闭态面板 */
      rotPreview.panelEl = panelEl;
      rotPreview.secEl = panelEl.querySelector('[data-sec="rotator"]');
    }
    if (state.settingsSec === "rotator") {
      ensureRotPreviewTimer();
      renderRotPreview();
    } else if (rotPreview.timer) {
      clearInterval(rotPreview.timer);
      rotPreview.timer = null;
    }
  }

  /* 上游原作者仓库（移植来源致谢，标题行「原作者」按钮外链目标） */
  var ZU_ROTATOR_UPSTREAM_URL = "https://github.com/01Virex/dsh-status-rotator";

  function zuRotatorPanelClick(e, panelEl) {
    var t = e.target;
    if (!t || !t.closest) return false;
    if (t.closest(".zu-rot-credit")) {
      /* 外链走客户端 openExternal 桥（系统默认浏览器），无桥环境 window.open 兜底（同 ⚙ 取 Key 链接）。 */
      openHelpUrl(ZU_ROTATOR_UPSTREAM_URL);
      return true;
    }
    if (t.closest(".zu-rot-packs-all")) {
      rotatorCfg.enabledPacks = ZU_ROTATOR_PACK_META.map(function (m) { return m.id; });
      saveRotatorConfig();
      zuRotatorSyncPanel(panelEl);
      forceNextRotatorPhrase();
      return true;
    }
    if (t.closest(".zu-rot-packs-default")) {
      rotatorCfg.enabledPacks = ZU_ROTATOR_PACK_META.map(function (m) { return m.id; });
      saveRotatorConfig();
      zuRotatorSyncPanel(panelEl);
      forceNextRotatorPhrase();
      return true;
    }
    if (t.closest(".zu-rot-extra-import")) {
      var fin = panelEl.querySelector(".zu-rot-extra-file");
      if (fin && typeof fin.click === "function") fin.click();   // 文件选择回调经 09 分片 change 转发进入 zuRotatorPanelChange
      return true;
    }
    var viewBtn = t.closest(".zu-rot-pack-view");
    if (viewBtn) {
      openRotPackDlg(viewBtn.getAttribute("data-pack"));
      return true;
    }
    /* ---------- 自定义短语可视化编辑器 ---------- */
    var addBtn = t.closest(".zu-rot-cp-add");
    if (addBtn) {
      var addPh = addBtn.getAttribute("data-cp-add");
      if (addPh === "thinking" || addPh === "running" || addPh === "long") {
        var addArr = rotCpArr(addPh);
        var locCfg = rotatorCfg.customPhrases[rotCpLoc()];
        if (locCfg && Array.isArray(locCfg[addPh])) locCfg[addPh].push({ text: "", weight: 1 });
        saveRotatorConfig();
        rotCpRerenderList(panelEl, addPh);
        var lists = panelEl.querySelectorAll(".zu-rot-cp-list");
        for (var li = 0; li < lists.length; li++) {
          if (lists[li].getAttribute("data-cp-ph") !== addPh) continue;
          var texts = lists[li].querySelectorAll(".zu-rot-cp-text");
          var lastText = texts.length ? texts[texts.length - 1] : null;
          if (lastText && lastText.focus) {
            lastText.focus();
            if (lastText.setSelectionRange) { try { lastText.setSelectionRange(0, 0); } catch (eSet) { } }
          }
          rotCpLastTextEl = lastText || rotCpLastTextEl;
        }
      }
      return true;
    }
    var delBtn = t.closest(".zu-rot-cp-del");
    if (delBtn) {
      var delRow = delBtn.closest(".zu-rot-cp-row");
      var delPh = delRow ? delRow.getAttribute("data-cp-ph") : "";
      var delI = delRow ? parseInt(delRow.getAttribute("data-cp-i"), 10) : -1;
      if (delPh && delI >= 0) {
        var delArr = rotCpArr(delPh);
        if (delI < delArr.length) {
          var locDel = rotatorCfg.customPhrases[rotCpLoc()];
          locDel[delPh].splice(delI, 1);
          if (rotCpPreview && rotCpPreview.ph === delPh && rotCpPreview.i === delI) rotCpPreview = null;
          saveRotatorConfig();
          rotCpRerenderList(panelEl, delPh);
          rotatorMasterTick();
          renderRotPreview();
        }
      }
      return true;
    }
    var playBtn = t.closest(".zu-rot-cp-play");
    if (playBtn) {
      var pRow = playBtn.closest(".zu-rot-cp-row");
      var pPh = pRow ? pRow.getAttribute("data-cp-ph") : "";
      var pI = pRow ? parseInt(pRow.getAttribute("data-cp-i"), 10) : -1;
      var pIt = (pPh && pI >= 0) ? rotCpItemOf(pPh, pI) : null;
      if (pIt && pIt.text) {
        /* 未保存的行内编辑先落库再预览（▶ 所见即保存所得） */
        rotCpSaveRow(pRow);
        pIt = rotCpItemOf(pPh, pI) || pIt;
        if (rotCpPreview && rotCpPreview.ph === pPh && rotCpPreview.i === pI) rotCpPreview = null;
        else rotCpPreview = pIt.text ? { ph: pPh, i: pI, text: pIt.text } : null;
        rotPreview.raw = "";
        rotPreview.pickAt = 0;
        rotCpSyncPlayBtns(panelEl);
        renderRotPreview();
      }
      return true;
    }
    var advBtn = t.closest(".zu-rot-cp-adv");
    if (advBtn) {
      var aRow = advBtn.closest(".zu-rot-cp-row");
      var aPanel = aRow ? aRow.querySelector(".zu-rot-cp-advpanel") : null;
      if (aPanel) {
        aPanel.hidden = !aPanel.hidden;
        advBtn.classList.toggle("zu-rot-cp-adv-on", !aPanel.hidden);
      }
      return true;
    }
    if (t.closest(".zu-rot-cp-mode")) {
      rotCpTextMode = !rotCpTextMode;
      rotCpPreview = null;
      rotCpRerenderCard(panelEl);
      return true;
    }
    var chip = t.closest(".zu-rot-cp-chip");
    if (chip) {
      var token = chip.getAttribute("data-cp-chip") || "";
      var target = (rotCpLastTextEl && rotCpLastTextEl.isConnected) ? rotCpLastTextEl : (panelEl.querySelector ? panelEl.querySelector(".zu-rot-cp-text") : null);
      if (target && typeof target.value === "string") {
        var s0 = typeof target.selectionStart === "number" ? target.selectionStart : target.value.length;
        var e0 = typeof target.selectionEnd === "number" ? target.selectionEnd : s0;
        target.value = target.value.slice(0, s0) + token + target.value.slice(e0);
        if (target.setSelectionRange) { try { target.setSelectionRange(s0 + token.length, s0 + token.length); } catch (eSel) { } }
        if (target.focus) target.focus();
      }
      return true;
    }
    var phBtn = t.closest(".zu-rot-cp-phbtn");
    if (phBtn) {
      var allPanel = panelEl.querySelector ? panelEl.querySelector(".zu-rot-cp-phall") : null;
      if (allPanel) {
        allPanel.hidden = !allPanel.hidden;
        phBtn.textContent = allPanel.hidden ? L("全部 17 个 ▾", "All 17 ▾") : L("收起 ▴", "Collapse ▴");
      }
      return true;
    }
    return false;
  }

  function zuRotatorPanelChange(e, panelEl) {
    var t = e.target;
    if (!t || !t.classList) return false;
    var cl = t.classList;
    if (cl.contains("zu-rot-extra-file")) {
      /* 导入词包文件（按钮在 zuRotatorPanelClick 里触发 input.click()，本函数经 09 分片 change 转发到达）：
       * 接受 {packs:[...]} 归档格式或裸数组；单包内任一条目不合法整包拒收，集合层不合法成员静默丢弃。
       * 读取后即清 input.value，同名文件可二次选择；超大文件与读取失败按拒收处理（清单与状态行原样）。 */
      var f = t.files && t.files[0];
      try { t.value = ""; } catch (e2) { }
      if (f && typeof FileReader === "function" && f.size <= 8 * 1024 * 1024) {
        var fr = new FileReader();
        fr.onload = function () {
          var d = null;
          try { d = JSON.parse(String(fr.result)); } catch (e3) { d = null; }
          var packs = zuRotValidExtraPackSet(d && Array.isArray(d) ? d : (d && d.packs));
          if (packs.length) {
            zuRotWriteExtraStore("import", packs);
            zuRotApplyExtraPacks("import", packs);
          } else {
            zuRotRefreshPackGrid();
          }
        };
        fr.onerror = function () { zuRotRefreshPackGrid(); };
        try { fr.readAsText(f); } catch (e4) { }
      }
      return true;
    }
    if (cl.contains("zu-rot-enable")) { rotatorCfg.enabled = !!t.checked; }
    else if (cl.contains("zu-rot-append-duration")) { rotatorCfg.appendWorkDuration = !!t.checked; }
    else if (cl.contains("zu-rot-append-speed")) { rotatorCfg.appendLiveSpeed = !!t.checked; }
    else if (cl.contains("zu-rot-source")) { rotatorCfg.labelSource = t.value; }
    else if (cl.contains("zu-rot-interval")) { rotatorCfg.intervalMs = clampNum(t.value, 500, 60000, 3500); }
    else if (cl.contains("zu-rot-typespeed")) { rotatorCfg.typeSpeedMs = clampNum(t.value, 0, 200, 28); }
    else if (cl.contains("zu-rot-whaletail")) { rotatorCfg.whaleTail = !!t.checked; }
    else if (cl.contains("zu-rot-whalerainbow")) { rotatorCfg.whaleTailRainbow = !!t.checked; }
    else if (cl.contains("zu-rot-tail-action")) {
      rotatorCfg.whaleTailMotion.action = t.value;
      if (t.value !== "random") switchWhaleTailAction(t.value);
    }
    else if (cl.contains("zu-rot-tail-speedmode")) { rotatorCfg.whaleTailMotion.speedMode = t.value; }
    else if (cl.contains("zu-rot-fixedhz")) { rotatorCfg.whaleTailMotion.fixedSpeedHz = clampNum(t.value, 0.1, 4, 0.85); }
    else if (cl.contains("zu-rot-tail-toolswitch")) { rotatorCfg.whaleTailMotion.toolSwitchEnabled = !!t.checked; }
    else if (cl.contains("zu-rot-theme")) {
      applyAppearanceThemePreset(t.value);
      zuRotatorSyncPanel(panelEl);
    }
    else if (cl.contains("zu-rot-grad-enable")) { rotatorCfg.appearance.gradient.enabled = !!t.checked; }
    else if (cl.contains("zu-rot-grad-dir")) { rotatorCfg.appearance.gradient.direction = t.value; }
    else if (cl.contains("zu-rot-anim")) { rotatorCfg.appearance.animation = t.value; }
    else if (cl.contains("zu-rot-preset")) {
      applyRotatorPreset(t.value);
      zuRotatorSyncPanel(panelEl);
    }
    else if (cl.contains("zu-rot-schedule-enable")) { rotatorCfg.scheduleEnabled = !!t.checked; }
    else if (cl.contains("zu-rot-pack-cb")) {
      var pid = t.getAttribute("data-pack");
      var list = (rotatorCfg.enabledPacks || []).slice();
      var idx = list.indexOf(pid);
      if (t.checked && idx < 0) list.push(pid);
      else if (!t.checked && idx >= 0) list.splice(idx, 1);
      rotatorCfg.enabledPacks = list;
    }
    else if (cl.contains("zu-rot-cp-text") || cl.contains("zu-rot-cp-weight") || cl.contains("zu-rot-cp-rarity") ||
             cl.contains("zu-rot-cp-toolname") || cl.contains("zu-rot-cp-cb")) {
      var cpRow = t.closest ? t.closest(".zu-rot-cp-row") : null;
      var saved = cpRow ? rotCpSaveRow(cpRow) : null;
      if (!saved) return false;
      if (cl.contains("zu-rot-cp-text")) rotCpLastTextEl = t;
      if (rotCpPreview && rotCpPreview.ph === saved.ph && rotCpPreview.i === saved.i) {
        var cpIt = rotCpItemOf(saved.ph, saved.i);
        if (cpIt && cpIt.text) {
          rotCpPreview.text = cpIt.text;   /* 编辑中的预览条同步刷新，调试闭环 */
          rotPreview.raw = "";
          rotPreview.pickAt = 0;
        } else {
          rotCpPreview = null;
        }
      }
    }
    else if (cl.contains("zu-rot-custom-thinking") || cl.contains("zu-rot-custom-running") || cl.contains("zu-rot-custom-long")) {
      var loc = state.lang === "en" ? "en" : "zh";
      var ph = cl.contains("zu-rot-custom-thinking") ? "thinking" : cl.contains("zu-rot-custom-long") ? "long" : "running";
      rotatorCfg.customPhrases[loc][ph] = String(t.value || "").split(/\r?\n/).map(parsePhraseLine).filter(Boolean);
    } else {
      return false;
    }
    saveRotatorConfig();
    updateRotatorStylesheet();
    rotatorMasterTick();
    /* 全设置联动：任何变更（开关/下拉/数字/textarea）都即时重渲染底部实时预览。 */
    rotPreview.panelEl = panelEl;
    renderRotPreview();
    return true;
  }

  /* ---------- 内置词包查看弹框（用户规格：网格每包勾选框前「查看」按钮，弹框列全部词语；
   * 宽固定 600px、高 80vh，列表内滚；遮罩/✕/Escape 关闭）---------- */
  var rotPkDlg = null, rotPkKey = null;
  function closeRotPackDlg() {
    if (rotPkKey) {
      try { document.removeEventListener("keydown", rotPkKey, true); } catch (e) { }
      rotPkKey = null;
    }
    if (rotPkDlg) { try { rotPkDlg.remove(); } catch (e) { } rotPkDlg = null; }
  }
  function openRotPackDlg(packId) {
    closeRotPackDlg();
    var pack = ZU_ROTATOR_PACK_BY_ID[packId];
    if (!pack || !pack.phrases) return;
    var meta = null;
    for (var mi = 0; mi < ZU_ROTATOR_PACK_META.length; mi++) {
      if (ZU_ROTATOR_PACK_META[mi].id === packId) { meta = ZU_ROTATOR_PACK_META[mi]; break; }
    }
    /* 界面语言优先取对应相；该语言缺失的包回退另一语言并提示 */
    var wantEn = state.lang === "en";
    var loc = wantEn && pack.phrases.en ? "en" : (pack.phrases.zh ? "zh" : "en");
    var phrases = zuRotPackUniqueTexts(pack, loc);   /* 与清单徽标同口径（去重、仅字符串条目） */
    var dlg = document.createElement("div");
    dlg.className = "zu-rot-pk-dlg";
    var card = document.createElement("div");
    card.className = "zu-rot-pk-card";
    var head = document.createElement("div");
    head.className = "zu-rot-pk-head";
    var title = document.createElement("span");
    title.className = "zu-rot-pk-title";
    title.textContent = meta ? L(meta.zh, meta.en) : packId;
    title.title = title.textContent;   // v371：截断后 title 全名
    var count = document.createElement("span");
    count.className = "zu-rot-pk-count";
    count.textContent = L(phrases.length + " 条", phrases.length + " phrases");
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "zu-rot-pk-close";
    closeBtn.setAttribute("aria-label", L("关闭", "Close"));
    closeBtn.textContent = "\u2715";
    head.appendChild(title);
    head.appendChild(count);
    head.appendChild(closeBtn);
    var list = document.createElement("div");
    list.className = "zu-rot-pk-list";
    if (wantEn && loc === "zh") {
      var note = document.createElement("div");
      note.className = "zu-rot-pk-note";
      note.textContent = L("该词包仅提供中文短语。", "This pack ships Chinese phrases only.");
      list.appendChild(note);
    }
    if (!phrases.length) {
      var empty = document.createElement("div");
      empty.className = "zu-rot-pk-note";
      empty.textContent = L("该词包暂无短语。", "No phrases in this pack.");
      list.appendChild(empty);
    } else {
      phrases.forEach(function (t, pi) {
        var it = document.createElement("div");
        it.className = "zu-rot-pk-item";
        var no = document.createElement("span");
        no.className = "zu-rot-pk-no";
        no.textContent = (pi + 1) + ".";
        var txt = document.createElement("span");
        txt.className = "zu-rot-pk-txt";
        txt.textContent = t;
        it.appendChild(no);
        it.appendChild(txt);
        list.appendChild(it);
      });
    }
    closeBtn.addEventListener("click", closeRotPackDlg);
    dlg.addEventListener("mousedown", function (e) {
      if (e.target === dlg) closeRotPackDlg();   // 点遮罩关闭（卡片内点击不关）
    });
    rotPkKey = function (e) {
      if (!rotPkDlg) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeRotPackDlg(); }
    };
    document.addEventListener("keydown", rotPkKey, true);
    card.appendChild(head);
    card.appendChild(list);
    dlg.appendChild(card);
    document.body.appendChild(dlg);
    rotPkDlg = dlg;
  }

  function zuRotatorDisposeAll() {
    closeRotPackDlg();
    if (rotatorTimer) { clearInterval(rotatorTimer); rotatorTimer = null; }
    if (rotPreview.timer) { clearInterval(rotPreview.timer); rotPreview.timer = null; }
    rotPreview.panelEl = null;
    rotPreview.secEl = null;
    restoreAllChatLoadingRows();
    try {
      document.querySelectorAll(".zusage-root .zu-main").forEach(restoreBarSpeedCell);
    } catch (e) { }
    try { if (rotatorStyleEl && rotatorStyleEl.remove) rotatorStyleEl.remove(); } catch (e) { }
    /* 弹幕引擎已移除；选择器保留用于清理旧版本可能残留的弹幕层/速度格注入节点。 */
    try {
      document.querySelectorAll(".zu-rotator-bar,.zu-whale-tail-wrap,.zu-rotator-danmaku,.zu-rotator-style").forEach(function (el) { el.remove(); });
    } catch (e) { }
    if (window.__zusageRotatorDispose === zuRotatorDisposeAll) delete window.__zusageRotatorDispose;
    if (window.__zusageStatusRotator) delete window.__zusageStatusRotator;
  }
  window.__zusageRotatorDispose = zuRotatorDisposeAll;

  window.__zusageStatusRotator = {
    getConfig: function () { return JSON.parse(JSON.stringify(rotatorCfg)); },
    setConfig: function (patch) {
      if (!patch || typeof patch !== "object") return false;
      Object.assign(rotatorCfg, patch);
      saveRotatorConfig();
      rotatorCfg = loadRotatorConfig();
      updateRotatorStylesheet();
      rotatorMasterTick();
      renderRotPreview();
      return true;
    },
    nextPhrase: function () { return forceNextRotatorPhrase(); },
    /* 扩展词包测试/诊断入口：apply=登记+启用+刷新（导入同路径），
     * fetch=立即走一遍下载链（TTL 已满足时由调用方自行决定），read=读当前缓存存储。 */
    applyExtraPacks: function (src, packs) { return zuRotApplyExtraPacks(src, packs); },
    fetchExtraPacks: function () { zuRotFetchExtraPacks(); },
    readExtraStore: function () { return zuRotReadExtraStore(); },
    decodeWhaleTailPoses: decodeWhaleTailPoses,
    whaleTailBridgeFrames: whaleTailBridgeFrames,
    parsePhraseLine: parsePhraseLine,
    formatPlaceholders: formatRotatorPlaceholders,
    tailDataBytes: function () { return JSON.stringify(ZU_WHALE_TAIL_DATA).length; }
  };

  /* 设置页（MCP 配置等）内的编辑框不是聊天输入框：设置是同窗口覆盖层，激活时
   * 聊天视图保持挂载、仅 opacity-0+inert 视觉遮蔽——v61 幽灵判定管的是聊天壳，
   * 设置层是其兄弟节点、够不着。设置框架内（settings-page 根 testid 或
   * content/panel 双 frame 标记，三层标记并集排除、跨宿主版本覆盖面最大）的
   * JSON/环境变量文本框（MCP 表单展开「环境变量（可选）」后的 rows=4 文本框）
   * 落在视口下半部，会被协调器当聊天输入框派发，条冒在设置页底部（实测 bug）。
   * 带设置框架标记的候选一律不派发；聊天流（composer/权限面板/批准框）不在
   * 设置框架内，行为不受影响。 */
  function inSettingsView(el) {
    try { return !!(el.closest && el.closest('[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame]')); } catch (e) { return false; }
  }
  function coordinator() {
    /* 协调器（v61.1）：扫描主文档里全部下半屏可见输入框，按 pane 键（data-pane-id，
     * 无属性回退 "auto"）分组派发给实例；一个 pane 一条，pane 消失对应条自藏。 */
    function paneKeyOf(el) {
      for (var p = el; p && p !== document.body; p = p.parentElement) {
        if (p.hasAttribute && p.hasAttribute("data-pane-id")) return p.getAttribute("data-pane-id") || "auto";
      }
      return "auto";
    }
    function sessIdOf(el) {
      for (var p = el; p && p !== document.body; p = p.parentElement) {
        if (p.hasAttribute && p.hasAttribute("data-session-id")) return p.getAttribute("data-session-id") || "";
      }
      return "";
    }
    /* v174：辅助对话（划词 side chat）候选识别。它复用主会话 SessionPane 组件：无外层
     * data-pane-id（paneKeyOf 落 "auto"、会被下方 v171 守卫丢弃），但会话根节点 testid
     * 恒为 "v4-session-pane-" + 宿主 tabId（tabId 以 selection-side-chat: 开头，三段
     * encodeURIComponent，3.17.1 asar 实证）；桥部署时同节点另写 data-zusage-pane-id=
     * tabId。返回宿主 tabId（同时作实例键与桥 scope 校验键），非辅助候选返回 ""。
     * 只认宿主自带标记，不从标题/最近邻猜身份。
     * v258：宿主 testid 与桥属性双缺席（表外客户端版本）时按 fiber 兜底——同文副本在
     * fiberSideIdOf（detOwnerOf 侧），两个源码切片测试的 eval 区间不相交，须同步改。 */
    function sidePaneKeyOf(el) {
      for (var p = el; p && p !== document.body; p = p.parentElement) {
        if (!p.hasAttribute) continue;
        if (p.hasAttribute("data-zusage-pane-id")) {
          var zpid = p.getAttribute("data-zusage-pane-id");
          if (zpid && String(zpid).indexOf("selection-side-chat:") === 0 &&
              p.getAttribute("data-zusage-scope-version") === "1") return zpid;
        }
        if (p.hasAttribute("data-testid")) {
          var tid = String(p.getAttribute("data-testid"));
          if (tid.indexOf("v4-session-pane-selection-side-chat:") === 0) return tid.slice("v4-session-pane-".length);
        }
        if (p.getAttribute("data-zusage-scope-version") !== "1" && p.hasAttribute("data-session-id")) {
          var fiberHit = fiberSideIdOfPane(p);
          if (fiberHit) return fiberHit;
        }
      }
      return "";
    }
    /* v258：fiberSideIdOf 的 coordinator 局部同文副本（port-patches 切片 eval 边界）。
     * 与模块级版本唯一的差异是无外部引用，逻辑须与 fiberSideIdOf 逐字同规。 */
    function fiberSideIdOfPane(el) {
      try {
        var keys = Object.keys(el), fk = "";
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].indexOf("__reactFiber$") === 0 || keys[i].indexOf("__reactInternalInstance$") === 0) { fk = keys[i]; break; }
        }
        if (!fk) return "";
        var fiber = el[fk], hit = "", depth = 0;
        while (fiber && depth++ < 24) {
          var node = fiber.stateNode;
          if (node && node !== el && node.getAttribute &&
              (node.hasAttribute("data-session-id") || node.hasAttribute("data-pane-id"))) break;
          var p = fiber.memoizedProps || fiber.pendingProps;
          if (p && typeof p.tabId === "string" && p.tabId.indexOf("selection-side-chat:") === 0) {
            if (hit && hit !== p.tabId) return "";
            hit = p.tabId;
          }
          fiber = fiber.return;
        }
        return hit;
      } catch (e) { return ""; }
    }
    var SEL = 'textarea, [contenteditable="true"], [role="textbox"], .ProseMirror, .ql-editor';
    function candidateVisible(el) {
      for (var p = el; p && p !== document.body; p = p.parentElement) {
        try {
          if (p.inert) return false;
          var cs = getComputedStyle(p);
          if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.1) return false;
        } catch (e) { }   // 异常环境放行：track 的幽灵/遮挡判定仍会兜底
      }
      return true;
    }
    /* v349（issue #342 规则 18b）：单拍同步 ≥16ms（一帧预算）时
     * 跳拍降频（600ms→最长 2.4s），只在宿主主线程已被 guest 长帧/GC 占满时降低对账频率；
     * <16ms 立即回 600ms，健康机器逐字不变。定时器拓扑与 dispose 不变。 */
    var coordLvl = 0, coordRunAt = 0, coordRunPerf = 0;
    function tick() {
      if (stale()) return;
      var nowMs = Date.now();
      /* 时钟回拨后差值为负恒小于跳拍窗：负差视为到期（同 heavy 门，防对账冻结到墙钟追回） */
      if (coordLvl > 0 && nowMs - coordRunAt >= 0 && nowMs - coordRunAt < 600 * coordLvl) {
        /* 墙钟停走（上一拍与这一拍读到同一毫秒：测试夹具把 Date.now 冻结成常量等）：窗口改按单调钟计——同 heavy 门，
         * 否则首个不低于 16ms 的拍之后协调器永久跳拍（不再派发/回收实例）。墙钟在走时行为逐字不变。 */
        if (nowMs !== coordRunAt || perfMs() - coordRunPerf < 600 * coordLvl) return;
      }
      coordRunAt = nowMs;
      coordRunPerf = perfMs();
      var t0 = perfMs();
      try {
        var best = {};
        document.querySelectorAll(SEL).forEach(function (el) {
          if (el.closest && el.closest('[role="dialog"]')) return;   // v62：弹窗内的编辑框不是聊天输入框，不派实例（issue #9）
          if (inSettingsView(el)) return;   // 设置页（MCP 配置等）的编辑框不是聊天输入框，不派实例
          var r = el.getBoundingClientRect();
          if (!(r.width > 40 && r.height > 8 && r.bottom > 0 && r.top < innerHeight)) return;
          if (!candidateVisible(el)) return;
          var nativeComposer = el.getAttribute && el.getAttribute("data-testid") === "v4-composer-input";
          try { nativeComposer = nativeComposer || !!el.closest('[data-testid^="v4-pane-shell-"]'); } catch (e) { }
          var k = sidePaneKeyOf(el) || paneKeyOf(el), attached = false;
          for (var n = 0; n < instances.length; n++) {
            if (instances[n].pid === k && instances[n].ownsComposer && instances[n].ownsComposer(el)) { attached = true; break; }
          }
          if (!nativeComposer && !attached && r.top < innerHeight * 0.45) return;
          if (!best[k] || (k === "auto" && nativeComposer && !best[k].nativeComposer) ||
              (nativeComposer === !!best[k].nativeComposer && r.top > best[k].top))
            best[k] = { el: el, top: r.top, nativeComposer: nativeComposer };
        });
        var keys = Object.keys(best);
        if (!keys.length) { best["auto"] = { el: null, top: 0 }; keys = ["auto"]; }   // shadow/iframe 兜底
        /* issue #147（社区 @Mc-GrowlR 报告并给出方案）：窗口里已有真实 pane 键（工作区分栏
         * 都带 data-pane-id）时，"auto" 键一律丢弃——无 pane 键的候选只可能是同窗子面
         * （3.17.x 划词 side chat，常驻挂载、收起后幽灵 composer 仍在），不是独立分栏；
         * 老宿主无 data-pane-id 时全部候选均为 auto（单键），单实例行为不变。
         * v174：辅助对话已在上方按宿主 tabId（selection-side-chat:…）独立成键，不再落
         * auto；此处丢弃的只剩真正无法识别的候选，防重守卫本身不变。 */
        if (keys.indexOf("auto") >= 0 && keys.length > 1 &&
            (!best.auto.nativeComposer || keys.some(function (k) { return k !== "auto" && k.indexOf("selection-side-chat:") !== 0; }))) {
          delete best["auto"];
          keys = Object.keys(best);
        }
        // 独立选择四主一辅，优先保留仍可见的既有实例，避免 DOM 顺序引发重建。
        var selected = [], mainCount = 0, sideCount = 0;
        instances.map(function (inst) { return inst.pid; }).concat(keys).forEach(function (k) {
          if (keys.indexOf(k) < 0 || selected.indexOf(k) >= 0) return;
          if (k.indexOf("selection-side-chat:") === 0) {
            if (sideCount >= 1) return;
            sideCount++;
          } else {
            if (mainCount >= 4) return;
            mainCount++;
          }
          selected.push(k);
        });
        keys = selected;
        var themePanesChanged = instances.length !== keys.length;
        instances = instances.filter(function (inst) {
          if (keys.indexOf(inst.pid) >= 0) return true;
          themePanesChanged = true;
          inst.dispose();
          return false;
        });
        keys.forEach(function (k) {
          var inst = null;
          for (var i = 0; i < instances.length; i++) if (instances[i].pid === k) { inst = instances[i]; break; }
          if (!inst) inst = spawnInstance(k, nextSlot++);
          if (inst) inst.attach(best[k].el, sessIdOf(best[k].el));
        });
        if (themePanesChanged && typeof zuThemeSession !== "undefined" && zuThemeSession) {
          try { zuThemeSession.workChanged(); } catch (themeError) { }
        }
        /* 观察态的子代理窗格发现搭协调器拍（规则 23，03 分片 zuSubDetDiscover）：只读分栏没有输入框，上面的扫描看不
         * 见它；页面可见且空闲时新开的窗格等不到「新轮完成 / 切回可见」这两个发现触发点。一次属性前缀查询
         * （真机实测约 0.04ms，不到本拍输入框查询的十六分之一），不另起定时器；非观察态在入口早退。 */
        if (typeof zuSubDetDiscover === "function") zuSubDetDiscover();
        publishPaneDemand();
        reportQuotaSelections();
        FATAL.insts = instances.map(function (a) { return a.pid + "=" + (a.getSid() ? a.getSid().slice(-8) : "-"); }).join(" | ");
      } catch (e) { FATAL.coordErr = String((e && e.stack) || e); }
      var cost = perfMs() - t0;   // 异常拍也计成本：异常路径同样占主线程
      FATAL.coordCost = Math.round(cost);
      coordLvl = cost >= 16 ? Math.min(3, coordLvl + 1) : 0;
    }
    if (typeof zuRcMarked === "function") tick = zuRcMarked("coordinator", tick);   // v500：资源中心任务插桩（墙钟耗时，非 CPU；观测关闭时原样返回）
    tick();
    /* 实例生命周期协调器与轮播无关（按分栏派生/回收实例、refreshWants、上报额度分栏选择），任何轮播
     * 开关下都保持运行；只经规则 21 的 createVisibleInterval 挂可见性门控，无该函数的切片回退原生定时器。 */
    coordinatorTimer = typeof createVisibleInterval === "function" ? createVisibleInterval(tick, 600) : setInterval(tick, 600);
  }







