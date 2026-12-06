/* ---------------------------------------------------------------------------
 * 05-pet-lab-ui.js（PC4 四区·实验室）——沙盒实验室（D5 实验室行；T129/T130 隔离铁律）。
 * 隔离实现：引擎是本分片自建的 ZU_PC4_CORE.createEngine（假 now/wall/mulberry32 固定种子；
 * cfg 只读 PC4_CFG_DEFAULTS 的本分片私有拷贝 + 场景覆盖——绝不读/写真实配置）；天气用固定
 * fixtures（绝不信天气服务）；通知只画卡片不调系统 API；睡眠只动沙盒引擎不写真实宠物状态；
 * 零网络、零模型调用、不接任何客户端接缝引用。无任何定时器：时间快进/序列回放全是按钮驱动的
 * 同步循环，离开实验室即 stop+dispose（引擎/画布/监听器归零）。表现层优先注入 A07 的
 * ZU_PC4_STAGE.create 工厂（接缝）；stage 分片未就绪时用本文件内置的极简预览渲染（标签 +
 * 台词卡，同样只吃引擎 effects），A07 分片落地后自动切换。可见「模拟」标识常驻。
 * 顶层零副作用：只 var/function；跨分片引用调用时解析 + typeof 守卫。
 * ------------------------------------------------------------------------- */

var zuPetLab = (function () {
  var st = {
    host: null, root: null,
    core: null, engine: null, stage: null,       // stage: ZU_PC4_STAGE.create 的适配器（未就绪为 null）
    cfg: null,                                    // 沙盒配置（PC4_CFG_DEFAULTS 深拷贝 + 场景覆盖）
    t0: 0, t: 0,                                  // 假时钟（单调毫秒；wall = t）
    scene: "", logN: 0, memeEnding: null,         // meme 场景下一次 speak-request 的降级结局
    reduceMotion: false, night: false,
    disposed: true,
  };
  var LOG_MAX = 60;
  var STEP_MS = 1000;                             // 快进步长（引擎 tick 粒度）
  var FF_CAP_STEPS = 7200;                        // 单次快进最多 2h 的步数上限（防失控）

  function t9(zh, en) {
    try { if (typeof L === "function") return L(zh, en); } catch (e) { }
    return zh;
  }
  function escHtml(v) {
    return typeof petLibEsc === "function" ? petLibEsc(v, { gt: true }) : String(v == null ? "" : v);
  }

  /* ---------- HTML ---------- */
  var SCENES = [
    { id: "work-chatty", zh: "工作·话多", en: "Work · chatty" },
    { id: "work-quiet", zh: "工作·安静", en: "Work · quiet" },
    { id: "work-status", zh: "工作·仅状态", en: "Work · status" },
    { id: "work-animation", zh: "工作·仅动画", en: "Work · animation" },
    { id: "work-off", zh: "工作·关", en: "Work · off" },
    { id: "terminal-success", zh: "终态·成功", en: "Terminal · success" },
    { id: "terminal-error", zh: "终态·失败", en: "Terminal · error" },
    { id: "care-sedentary", zh: "关怀·久坐", en: "Care · sedentary" },
    { id: "care-stalled", zh: "关怀·卡住", en: "Care · stalled" },
    { id: "care-return", zh: "关怀·回归", en: "Care · return" },
    { id: "care-latenight", zh: "关怀·深夜", en: "Care · late-night" },
    { id: "sleep-doze", zh: "睡眠·打盹", en: "Sleep · doze" },
    { id: "sleep-dream", zh: "睡眠·梦话", en: "Sleep · dream" },
    { id: "weather", zh: "天气（7 类）", en: "Weather (7)" },
    { id: "meme", zh: "梗与降级", en: "Meme & fallbacks" },
    { id: "manual", zh: "手动动作", en: "Manual actions" },
    { id: "balance", zh: "低余额卡片", en: "Low-balance card" },
    { id: "physics", zh: "物理预设", en: "Physics preset" },
  ];
  var WEATHER_KINDS = ["thunder", "snow", "rain", "frost", "fog", "heat", "wind"];
  var MEME_FALLBACKS = [["displayed", "授予并展示", "Grant & display"], ["denied", "拒收（保守锁）", "Deny (conservative lock)"], ["dropped", "展示被丢（TTL 重试）", "Ack dropped (TTL retry)"]];

  function markupHtml() {
    var scenes = "";
    for (var i = 0; i < SCENES.length; i++) {
      scenes += '<button type="button" class="zu-lab-scene" data-scene="' + SCENES[i].id + '" aria-pressed="false">' +
        escHtml(t9(SCENES[i].zh, SCENES[i].en)) + "</button>";
    }
    var wx = "";
    for (var w = 0; w < WEATHER_KINDS.length; w++) {
      wx += '<button type="button" class="zu-lab-wx" data-wx="' + WEATHER_KINDS[w] + '">' + escHtml(WEATHER_KINDS[w]) + "</button>";
    }
    var fb = "";
    for (var f = 0; f < MEME_FALLBACKS.length; f++) {
      fb += '<button type="button" class="zu-lab-fb" data-fb="' + MEME_FALLBACKS[f][0] + '">' + escHtml(t9(MEME_FALLBACKS[f][1], MEME_FALLBACKS[f][2])) + "</button>";
    }
    return '<div class="zu-lab">' +
      '<div class="zu-lab-head"><span class="zu-lab-badge" role="status">' + escHtml(t9("模拟", "SIMULATION")) +
      '<span class="zu-lab-badge-note">' + escHtml(t9("以下全部是沙盒模拟：不写配置、不联网、不调模型、不发系统通知。", "Everything below is sandboxed: no config writes, no network, no model calls, no system notifications.")) + "</span></span></div>" +
      '<div class="zu-lab-row"><span class="zu-lab-lab">' + escHtml(t9("场景", "Scene")) + '</span><span class="zu-lab-scenes" role="group" aria-label="' + escHtml(t9("模拟场景", "Simulation scenes")) + '">' + scenes + "</span></div>" +
      '<div class="zu-lab-row"><span class="zu-lab-lab">' + escHtml(t9("时间快进", "Fast-forward")) + '</span><span class="zu-lab-ff">' +
      '<button type="button" class="zu-lab-ffbtn" data-ff="60000">+1 ' + escHtml(t9("分钟", "min")) + "</button>" +
      '<button type="button" class="zu-lab-ffbtn" data-ff="600000">+10 ' + escHtml(t9("分钟", "min")) + "</button>" +
      '<button type="button" class="zu-lab-ffbtn" data-ff="3600000">+1 ' + escHtml(t9("小时", "h")) + "</button>" +
      '<span class="zu-lab-clock" role="status"></span>' +
      '<button type="button" class="zu-lab-reset">' + escHtml(t9("重置", "Reset")) + "</button></span></div>" +
      '<div class="zu-lab-row"><span class="zu-lab-lab">' + escHtml(t9("表现", "Presentation")) + '</span><span class="zu-lab-pres">' +
      '<label class="zu-lab-chk"><input type="checkbox" class="zu-lab-motion"> ' + escHtml(t9("减少动态效果", "Reduce motion")) + "</label>" +
      '<label class="zu-lab-chk"><input type="checkbox" class="zu-lab-night"> ' + escHtml(t9("昼夜切换", "Day/night")) + "</label>" +
      '<button type="button" class="zu-lab-replay">' + escHtml(t9("回放事件序列", "Replay event sequence")) + "</button></span></div>" +
      '<div class="zu-lab-stagebox"><div class="zu-lab-stage' + '" aria-label="' + escHtml(t9("模拟舞台", "Simulated stage")) + '"></div>' +
      '<div class="zu-lab-wxrow" hidden>' + wx + "</div>" +
      '<div class="zu-lab-fbrow" hidden>' + fb + "</div>" +
      '<div class="zu-lab-card" hidden role="status"></div></div>' +
      '<div class="zu-lab-loghead">' + escHtml(t9("事件序列（引擎 effects）", "Event log (engine effects)")) + '<span class="zu-lab-count"></span></div>' +
      '<ol class="zu-lab-log" aria-live="off"></ol>' +
      '<div class="zu-lab-note zu-pet3-hint" role="status"></div>' +
      "</div>";
  }

  /* ---------- 引擎装配（全部假时钟/固定种子；cfg 是私有拷贝） ---------- */
  function coreOf() {
    return (typeof ZU_PC4_CORE !== "undefined" && ZU_PC4_CORE && typeof ZU_PC4_CORE.createEngine === "function") ? ZU_PC4_CORE : null;
  }
  function makeCfg() {
    var base = (typeof PC4_CFG_DEFAULTS !== "undefined" && PC4_CFG_DEFAULTS) ? JSON.parse(JSON.stringify(PC4_CFG_DEFAULTS)) : {};
    return base;
  }
  function sandboxView() {
    /* 引擎 cfgView 只读 companion/care/quietHours/sleep 四段；给全 doc 也无妨 */
    return st.cfg || {};
  }
  function bootEngine() {
    stopEngine();
    st.cfg = makeCfg();
    st.t0 = 8 * 3600 * 1000 + 30 * 60000;   // 08:30 本地墙钟起点（毫秒_of_day）
    st.t = st.t0;
    st.logN = 0;
    st.scene = "";
    st.core = coreOf();
    if (!st.core) { st.engine = null; return; }
    var seed = 20261206;
    st.engine = st.core.createEngine({
      now: function () { return st.t; },
      wall: function () { return st.t; },
      rng: st.core.mulberry32(seed),
      cfg: sandboxView,
      lang: t9("zh", "en") === "en" ? "en" : "zh",
    });
    /* 舞台注入接缝（A07）：ZU_PC4_STAGE.create({host, sandbox:true}) → {apply(effect), dispose()}。
     * 未就绪 → 内置极简预览（本文件 renderEffect）。 */
    if (typeof ZU_PC4_STAGE !== "undefined" && ZU_PC4_STAGE && typeof ZU_PC4_STAGE.create === "function") {
      try { st.stage = ZU_PC4_STAGE.create({ host: st.root && st.root.querySelector(".zu-lab-stage"), sandbox: true }); } catch (eS) { st.stage = null; }
    }
  }
  function stopEngine() {
    if (st.stage && typeof st.stage.dispose === "function") { try { st.stage.dispose(); } catch (eD) { } }
    st.stage = null;
    st.engine = null;
    st.core = null;
    st.cfg = null;
  }

  /* ---------- 台词解析（语料固定种子抽样；缺失时显示类别标签） ---------- */
  function sampleLine(kind, subtype) {
    if (typeof ZU_PC4_DIALOGUE !== "undefined" && ZU_PC4_DIALOGUE && typeof ZU_PC4_DIALOGUE.pick === "function" &&
        typeof ZU_PC4_CORPUS !== "undefined" && ZU_PC4_CORPUS && Array.isArray(ZU_PC4_CORPUS.entries)) {
      var cat = kind === "terminal" ? "work" : kind === "greeting" ? "greeting" : kind;
      var q = { category: cat, persona: "default", lang: t9("zh", "en") === "en" ? "en" : "zh" };
      if (subtype) q.subtype = subtype;
      try {
        var r = ZU_PC4_DIALOGUE.pick(ZU_PC4_CORPUS.entries, q, { rng: st.core && st.core.mulberry32 ? st.core.mulberry32(7) : null });
        if (r && r.entry && (q.lang === "en" ? r.entry.en : r.entry.zh)) return r.entry[q.lang === "en" ? "en" : "zh"];
      } catch (eP) { }
    }
    return null;
  }
  function kindLabel(kind, meta) {
    var names = {
      work: t9("工作", "work"), terminal: t9("终态", "terminal"), idle: t9("闲聊", "idle"),
      greeting: t9("开机问候", "boot greeting"), care: t9("关怀", "care"), meme: t9("梗", "meme"),
      dream: t9("梦话", "dream"), weather: t9("天气", "weather"), manual: t9("手动", "manual"),
      "lowQuota": t9("低余额", "low quota"),
    };
    var base = names[kind] || String(kind || "");
    if (kind === "care" && meta && meta.careKind) base += " · " + meta.careKind;
    if (kind === "meme" && meta && meta.memeId) base += " · " + meta.memeId;
    return base;
  }

  /* ---------- 极简预览渲染（A07 stage 缺席时的兜底；注释接缝见 bootEngine） ---------- */
  function renderEffect(fx) {
    if (!fx || typeof fx !== "object") return;
    var kind = fx.effect;
    if (kind === "speak-request") {
      var meta = fx.meta || {};
      var line = sampleLine(fx.kind, meta.memeId || meta.careKind || (fx.kind === "terminal" ? meta.terminalKind : null)) || "";
      log(t9("台词请求 ", "speak-request ") + kindLabel(fx.kind, meta) + (line ? "「" + line + "」" : ""));
      if (fx.kind !== "meme") setBubble(kindLabel(fx.kind, meta), line);
      var ending = "displayed";
      if (fx.kind === "meme" && st.memeEnding) { ending = st.memeEnding; st.memeEnding = null; }
      completeGrant(fx, ending);   /* 实验室代宿主授权；梗场景可选三种降级 */
    } else if (kind === "bubble") {
      if (fx.op === "clear") { log(t9("气泡清除", "bubble clear")); clearBubble(); }
      else log(t9("气泡展示 ", "bubble show ") + kindLabel(fx.semanticId || "", fx));
    } else if (kind === "status") {
      log(t9("状态标签 ", "status ") + String(fx.phase || ""));
      setStatus(String(fx.phase || ""));
    } else if (kind === "anim") {
      log(t9("动画 ", "anim ") + String(fx.animId || ""));
      setStatus(String(fx.animId || ""));
    } else if (kind === "cancel") {
      log(t9("取消 ", "cancel ") + String(fx.scope || ""));
    }
    if (st.stage && typeof st.stage.apply === "function") { try { st.stage.apply(fx); } catch (eA) { } }
  }
  /* 宿主角色：speak-request → grant.granted → ack（different endings for meme scene） */
  function completeGrant(fx, ending) {
    if (!st.engine || !fx || fx.effect !== "speak-request") return;
    var rid = fx.meta && fx.meta.requestId;
    if (typeof rid !== "string" || !rid) return;
    var gid = "lab-g-" + rid;
    if (ending === "denied") {
      run({ type: "grant.denied", kind: fx.kind, requestId: rid });
      log(t9("宿主拒收 → 保守锁", "host denied → conservative lock"));
      setBubble(t9("已拒收（模拟降级）", "denied (simulated fallback)"), "");
      return;
    }
    run({ type: "grant.granted", candidateId: rid, grantId: gid });
    run({ type: "grant.ack.result", grantId: gid, result: ending === "dropped" ? "dropped" : "displayed" });
    if (ending === "dropped") log(t9("展示被丢 → TTL 后重试", "display dropped → retries after TTL"));
  }
  function run(evt) {
    if (!st.engine) return [];
    var out = null;
    try { out = st.engine.onEvent(evt); } catch (eE) { return []; }
    var fx = out && out.effects ? out.effects : [];
    for (var i = 0; i < fx.length; i++) renderEffect(fx[i]);
    return fx;
  }
  function tick() {
    if (!st.engine) return;
    var out = null;
    try { out = st.engine.tick(); } catch (eT) { return; }
    var fx = out && out.effects ? out.effects : [];
    for (var i = 0; i < fx.length; i++) renderEffect(fx[i]);
  }
  function fastForward(ms) {
    if (!st.engine || !isFinite(ms) || ms <= 0) return;
    var left = ms;
    var steps = 0;
    while (left > 0 && steps < FF_CAP_STEPS) {
      var step = Math.min(STEP_MS, left);
      st.t += step;
      left -= step;
      steps++;
      tick();
    }
    renderClock();
  }
  function focusOn(on) {
    run({ type: "window.focus", focused: on !== false, visible: true });
  }
  function activity() {
    run({ type: "user.activity", kind: "input", at: st.t });
  }
  function snapshot(seq, phase, marker) {
    var evt = { type: "task.snapshot", sid: "lab-sid", turnId: "lab-turn", phase: phase || "typing", seq: seq || 1 };
    if (marker !== undefined) { evt.progressSupported = true; evt.progressMarker = marker; }
    run(evt);
  }

  /* ---------- 场景 ---------- */
  function setScene(id) {
    if (!st.engine) { setNote(t9("引擎分片未就绪，场景不可用（需完整构建）。", "Engine shard unavailable; scenes need a full build.")); return; }
    st.scene = id;
    markScenes();
    if (id.indexOf("work-") === 0) {
      st.cfg.companion.workMode = id.slice(5);
      run({ type: "config.changed" });
      activity();
      focusOn(true);
      snapshot(1, "typing");
      log(t9("工作档 ", "work mode ") + st.cfg.companion.workMode + t9(" 已应用，快进等待一次工作窗。", " applied; fast-forward to a work window."));
      fastForward(120000);
    } else if (id === "terminal-success" || id === "terminal-error") {
      var kind = id === "terminal-success" ? "success" : "error";
      st.cfg.companion.workMode = "chatty";
      run({ type: "config.changed" });
      activity();
      focusOn(true);
      snapshot(2, "typing");
      run({ type: "task.terminal", sid: "lab-sid", turnId: "lab-turn", kind: kind, verified: true, isWholeGoal: true });
      tick();
    } else if (id === "care-sedentary") {
      st.cfg.care.enabled = true; st.cfg.care.sedentary = true;
      st.cfg.companion.workMode = "status";
      run({ type: "config.changed" });
      focusOn(true);
      activity();
      log(t9("在场 25 分钟（无活动输入）→ 久坐候选。", "Present 25min without activity → sedentary candidate."));
      fastForward(1500000 + 30000);
    } else if (id === "care-stalled") {
      st.cfg.care.enabled = true; st.cfg.care.stalled = true;
      st.cfg.companion.workMode = "status";
      run({ type: "config.changed" });
      focusOn(true);
      activity();
      snapshot(3, "typing", "m1");
      log(t9("progressMarker 8 分钟无进展 → 卡住候选。", "No progress-marker movement for 8min → stalled candidate."));
      fastForward(480000 + 30000);
    } else if (id === "care-return") {
      st.cfg.care.enabled = true; st.cfg.care.returnGreeting = true;
      run({ type: "config.changed" });
      focusOn(true);
      activity();
      focusOn(false);
      log(t9("离开 3 分钟后回来 → 回归候选（>180s 严格）。", "Away 3min then back → return candidate (strictly >180s)."));
      fastForward(190000);
      focusOn(true);
      tick();
    } else if (id === "care-latenight") {
      st.t = 23 * 3600 * 1000 + 30 * 60000;   /* 23:30 夜段 */
      st.cfg.care.enabled = true; st.cfg.care.lateNight = true;
      st.cfg.companion.workMode = "status";
      st.cfg.quietHours.enabled = false;       /* 深夜例外独立于 DND 演示 */
      run({ type: "config.changed" });
      focusOn(true);
      activity();
      snapshot(4, "typing");
      renderClock();
      log(t9("夜段连续工作 10 分钟 → 深夜例外候选（每夜一次）。", "10min active work inside the night → late-night candidate (once per night)."));
      fastForward(600000 + 30000);
    } else if (id === "sleep-doze") {
      st.cfg.sleep.autoDoze = true;
      run({ type: "config.changed" });
      focusOn(true);
      activity();
      log(t9("两分钟无活动且任务空闲 → 打盹。", "2 idle minutes with no task → doze."));
      fastForward(120000 + 5000);
    } else if (id === "sleep-dream") {
      st.cfg.sleep.dreamMode = "normal";
      run({ type: "config.changed" });
      focusOn(true);
      run({ type: "sleep.intent", petKey: "native:g", intent: "manual", on: true });
      run({ type: "sleep.phase", petKey: "native:g", phase: "loop" });
      log(t9("睡眠中（loop）快进到梦话窗。", "Asleep (loop); fast-forward into the dream window."));
      fastForward(900000 + 60000);
    } else if (id === "weather") {
      var row = st.root && st.root.querySelector(".zu-lab-wxrow");
      if (row) row.hidden = false;
      setNote(t9("天气 fixtures 是固定样例，不走天气服务、不联网。点一个类别试试。", "Weather fixtures are static samples; the weather service is never touched. Pick a kind."));
    } else if (id === "meme") {
      var fbRow = st.root && st.root.querySelector(".zu-lab-fbrow");
      if (fbRow) fbRow.hidden = false;
      st.cfg.companion.memeMode = "enabled";
      run({ type: "config.changed" });
      focusOn(true);
      activity();
      run({ type: "submitted.meta", memeId: "deploy", messageId: "lab-msg-1", topicId: null });
      tick();
      setNote(t9("同一梗的三种降级：点下方按钮分别重放。", "Three fallbacks for the same meme: replay with the buttons below."));
    } else if (id === "manual") {
      log(t9("手动动作（模拟）：优先级高于自动台词，直接展示。", "Manual action (simulated): outranks auto lines, shows directly."));
      setBubble(t9("手动", "manual"), sampleLine("manual", "click") || t9("戳戳——我在的！", "Poke — I'm here!"));
      setStatus("happy");
    } else if (id === "balance") {
      var card = st.root && st.root.querySelector(".zu-lab-card");
      if (card) {
        card.hidden = false;
        card.textContent = t9("〔模拟通知卡〕额度已低于 20%——不会调用系统通知 API。", "[simulated card] Quota below 20% — the system notification API is never called.");
      }
      setBubble(t9("低余额", "low quota"), t9("额度告急啦，省着点用～", "Quota is running low, use it wisely~"));
      log(t9("通知：只画卡片，不调系统 API。", "Notice: card drawn only; the system notification API is never called."));
    } else if (id === "physics") {
      var order = ["off", "steady", "bouncy", "playful"];
      var at = order.indexOf(st.cfg.interaction.physicsPreset);
      var next = order[(at + 1) % order.length];
      st.cfg.interaction.physicsPreset = next;
      var stageEl = st.root && st.root.querySelector(".zu-lab-stage");
      if (stageEl) stageEl.setAttribute("data-physics", next);
      log(t9("物理预设（模拟）→ ", "Physics preset (simulated) → ") + next);
      setStatus(next);
    }
    renderClock();
  }
  function markScenes() {
    if (!st.root) return;
    var btns = st.root.querySelectorAll(".zu-lab-scene");
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute("data-scene") === st.scene;
      btns[i].setAttribute("aria-pressed", on ? "true" : "false");
      btns[i].classList.toggle("zu-lab-on", on);
    }
    var wxRow = st.root.querySelector(".zu-lab-wxrow");
    if (wxRow) wxRow.hidden = st.scene !== "weather";
    var fbRow = st.root.querySelector(".zu-lab-fbrow");
    if (fbRow) fbRow.hidden = st.scene !== "meme";
    var card = st.root.querySelector(".zu-lab-card");
    if (card && st.scene !== "balance") card.hidden = true;
  }

  /* ---------- 极简舞台 DOM ---------- */
  function setBubble(label, line) {
    var stage = st.root && st.root.querySelector(".zu-lab-stage");
    if (!stage) return;
    var b = stage.querySelector(".zu-lab-bubble");
    if (!b) {
      b = document.createElement("div");
      b.className = "zu-lab-bubble";
      stage.appendChild(b);
    }
    b.textContent = (label ? label + t9("：", ": ") : "") + (line || "");
    b.hidden = !b.textContent;
  }
  function clearBubble() {
    var b = st.root && st.root.querySelector(".zu-lab-bubble");
    if (b) { b.hidden = true; b.textContent = ""; }
  }
  function setStatus(phase) {
    var stage = st.root && st.root.querySelector(".zu-lab-stage");
    if (!stage) return;
    var s = stage.querySelector(".zu-lab-status");
    if (!s) {
      s = document.createElement("div");
      s.className = "zu-lab-status";
      stage.appendChild(s);
    }
    s.textContent = phase || "";
    stage.setAttribute("data-status", phase || "");
  }
  function renderClock() {
    var el = st.root && st.root.querySelector(".zu-lab-clock");
    if (!el) return;
    var ms = st.t % (24 * 3600 * 1000);
    var hh = Math.floor(ms / 3600000), mm = Math.floor((ms % 3600000) / 60000);
    el.textContent = (hh < 10 ? "0" + hh : "" + hh) + ":" + (mm < 10 ? "0" + mm : "" + mm) + (st.night ? t9("（夜）", " (night)") : "");
  }

  /* ---------- 日志 ---------- */
  function log(text) {
    st.logN++;
    var box = st.root && st.root.querySelector(".zu-lab-log");
    if (!box) return;
    var li = document.createElement("li");
    li.className = "zu-lab-entry";
    li.textContent = "#" + st.logN + " " + text;
    box.appendChild(li);
    while (box.children.length > LOG_MAX) box.removeChild(box.children[0]);
    var count = st.root.querySelector(".zu-lab-count");
    if (count) count.textContent = " " + st.logN;
  }
  function clearLog() {
    st.logN = 0;
    var box = st.root && st.root.querySelector(".zu-lab-log");
    if (box) { while (box.children.length) box.removeChild(box.children[0]); }
    var count = st.root && st.root.querySelector(".zu-lab-count");
    if (count) count.textContent = "";
  }
  function setNote(text) {
    var el = st.root && st.root.querySelector(".zu-lab-note");
    if (el) { if (el.textContent !== text) el.textContent = text; el.hidden = !text; }
  }

  /* ---------- 序列回放（固定脚本：工作→工作词→终态→入睡，全程沙盒） ---------- */
  function replay() {
    if (!st.engine) { setNote(t9("引擎分片未就绪，无法回放。", "Engine shard unavailable; cannot replay.")); return; }
    resetLab(true);
    st.scene = "work-chatty";
    markScenes();
    focusOn(true);
    activity();
    snapshot(10, "thinking");
    fastForward(60000);
    snapshot(11, "typing");
    fastForward(60000);
    run({ type: "task.terminal", sid: "lab-sid", turnId: "lab-turn", kind: "success", verified: true, isWholeGoal: true });
    tick();
    fastForward(150000);
    log(t9("序列回放完毕（工作→台词→终态→入睡）。", "Sequence replay done (work → line → terminal → doze)."));
  }

  /* ---------- 挂载 / 卸载 ---------- */
  function syncPres() {
    var motion = st.root && st.root.querySelector(".zu-lab-motion");
    if (motion) motion.checked = st.reduceMotion;
    var nightChk = st.root && st.root.querySelector(".zu-lab-night");
    if (nightChk) nightChk.checked = st.night;
    var stage = st.root && st.root.querySelector(".zu-lab-stage");
    if (stage) {
      stage.classList.toggle("zu-lab-still", st.reduceMotion);
      stage.setAttribute("data-night", st.night ? "1" : "0");
    }
  }
  function resetLab(keepScene) {
    var scene = keepScene ? st.scene : "";
    bootEngine();
    clearLog();
    clearBubble();
    setStatus("");
    st.reduceMotion = false;
    st.night = false;
    syncPres();
    markScenes();
    renderClock();
    setNote(t9("已重置：引擎、时钟与事件序列全部归零。", "Reset: engine, clock and event log are all cleared."));
    if (scene) setScene(scene);
  }
  function wire(root) {
    if (!root || root.getAttribute("data-zu-lab-wired") === "1") return;
    root.setAttribute("data-zu-lab-wired", "1");
    root.addEventListener("click", function (ev) {
      var el = ev && ev.target;
      if (!el || !el.classList) return;
      var n = el, btn = null;
      while (n && n !== root) {
        if (n.classList && (n.classList.contains("zu-lab-scene") || n.classList.contains("zu-lab-ffbtn") ||
          n.classList.contains("zu-lab-reset") || n.classList.contains("zu-lab-replay") ||
          n.classList.contains("zu-lab-wx") || n.classList.contains("zu-lab-fb"))) { btn = n; break; }
        n = n.parentNode || (n._parent || null);
      }
      if (!btn) return;
      if (btn.classList.contains("zu-lab-scene")) setScene(btn.getAttribute("data-scene"));
      else if (btn.classList.contains("zu-lab-ffbtn")) { fastForward(parseInt(btn.getAttribute("data-ff"), 10) || 0); log(t9("快进 ", "fast-forward ") + (parseInt(btn.getAttribute("data-ff"), 10) / 60000) + t9(" 分钟。", " min.")); }
      else if (btn.classList.contains("zu-lab-reset")) resetLab(false);
      else if (btn.classList.contains("zu-lab-replay")) replay();
      else if (btn.classList.contains("zu-lab-wx")) weatherFixture(btn.getAttribute("data-wx"));
      else if (btn.classList.contains("zu-lab-fb")) memeFallback(btn.getAttribute("data-fb"));
    });
    root.addEventListener("change", function (ev) {
      var el = ev && ev.target;
      if (!el || !el.classList) return;
      if (el.classList.contains("zu-lab-motion")) { st.reduceMotion = el.checked === true; syncPres(); }
      else if (el.classList.contains("zu-lab-night")) { st.night = el.checked === true; syncPres(); renderClock(); }
    });
  }
  /* 天气 fixture：固定样例 + 语料固定种子台词；绝不调天气服务（本分片没有任何网络路径）。 */
  function weatherFixture(kind) {
    var samples = {
      thunder: { zh: "雷雨（fixtures）", en: "Thunder (fixture)" },
      snow: { zh: "降雪（fixtures）", en: "Snow (fixture)" },
      rain: { zh: "降雨（fixtures）", en: "Rain (fixture)" },
      frost: { zh: "霜冻（fixtures）", en: "Frost (fixture)" },
      fog: { zh: "大雾（fixtures）", en: "Fog (fixture)" },
      heat: { zh: "高温（fixtures）", en: "Heat (fixture)" },
      wind: { zh: "大风（fixtures）", en: "Wind (fixture)" },
    };
    var s = samples[kind] || samples.rain;
    var stage = st.root && st.root.querySelector(".zu-lab-stage");
    if (stage) stage.setAttribute("data-wx", String(kind));
    var label = t9(s.zh, s.en);
    var line = sampleLine("weather", kind) || "";
    setBubble(t9("天气（模拟）", "Weather (simulated)"), line || label);
    log(t9("天气 fixture ", "weather fixture ") + kind + (line ? "「" + line + "」" : "「" + label + "」") + t9("（零联网）", " (no network)"));
  }
  /* 梗降级：重放 submitted.meta，再按所选结局完成宿主授予链。 */
  function memeFallback(ending) {
    if (!st.engine) return;
    st.cfg.companion.memeMode = "enabled";
    run({ type: "config.changed" });
    focusOn(true);
    activity();
    st.memeEnding = ending || "displayed";
    run({ type: "submitted.meta", memeId: "deploy", messageId: "lab-msg-fb-" + st.memeEnding, topicId: null });
    tick();
  }

  function mount(host) {
    if (!host || typeof host.appendChild !== "function") return null;
    unmount();
    st.host = host;
    st.disposed = false;
    var root = document.createElement("div");
    root.innerHTML = markupHtml();
    host.appendChild(root);
    st.root = root;
    wire(root);
    bootEngine();
    syncPres();
    renderClock();
    if (!st.engine) setNote(t9("引擎分片（ZU_PC4_CORE）未就绪：界面可用，场景需完整构建后运行。", "Engine shard (ZU_PC4_CORE) unavailable: the panel renders, scenes need a full build."));
    return root;
  }
  function unmount() {
    stopEngine();   /* 退出实验室 stop+dispose：引擎/舞台适配器归零 */
    if (st.root && st.root.parentNode) { try { st.root.parentNode.removeChild(st.root); } catch (e) { } }
    st.root = null;
    st.host = null;
    clearLog();
    st.disposed = true;
  }
  function active() { return !st.disposed && !!st.root; }
  function sync() {
    /* 语言重建后由 hub 重挂；本分片无外部数据要回填 */
    if (st.root) renderClock();
  }

  return {
    markup: markupHtml,   
    mount: mount,
    unmount: unmount,
    active: active,
    sync: sync,
    /* 测试专用（只读观测，不进生产调用面） */
    _debug: {
      engine: function () { return st.engine; },
      clock: function () { return st.t; },
      cfg: function () { return st.cfg; },
      scene: function () { return st.scene; },
      logCount: function () { return st.logN; },
      setSceneById: setScene,
      fastForward: fastForward,
      run: run,
      tick: tick,
      memeEnding: function () { return st.memeEnding; },
      setMemeEnding: function (v) { st.memeEnding = v; },
    },
  };
})();
