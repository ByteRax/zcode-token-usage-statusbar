/* FrostRink bridge endpoint, idle state machine & lifecycle (spec §9.2).
 * Implements the full isolated-world protocol: hello/mount/env/invalidate/promote/
 * settings/suspend/resume/ui/statsView/dispose, plus window.__raxThemeDiag() for
 * zero-leak verification. Instant thaw on pointerdown/focusin/keydown/input,
 * zero CPU/GPU rAF loop while thawed, and first-frame-before-cover (#30) +
 * data-zu-theme-released (#33) compliance. */
function zuFrostRinkResCounter() {
  var counts = { tickers: 0, listeners: 0, textures: 0, canvases: 0, audioContexts: 0 };
  return {
    add: function (k, d) { if (Object.prototype.hasOwnProperty.call(counts, k)) counts[k] = Math.max(0, counts[k] + d); },
    all: function () { return Object.assign({}, counts); }
  };
}

/* 本隔离世界内仍在运行的 FrostRink 实例诊断函数表（IF-v1 §3.1）：创建时登记、销毁时移除，
 * 供单入口 __raxThemeDiag 销毁让渡——同一窗口所有主题包共享 window，全局按实例区分所有权。 */
var ZU_FR_LIVE_DIAGS = Object.create(null);

/* ---- W4 播放列表纯函数（05-RINK 播放列表；IF-v2 §G 槽位标量）----
 * 槽位 0..13：plNNScene＝−1 空槽、0..13＝注册表下标；启用项互异（重复声明只认首个槽位），
 * 失效项（越界下标／未知 id／缺工厂）只在运行中剔除。全部无副作用、无 DOM、无实例状态。 */
var ZU_FR_LEGACY_SCENE_COUNT = 6;  /* legacy 随机池＝原六场（注册表前六项），不因新场扩池 */
var ZU_FR_WX_SCENES = ["first", "light", "heavy", "storm", "clear", "aurora", "holiday"];
var ZU_FR_WX_LIGHTS = ["warm", "cool", "neutral", "aurora", "holiday"];

function zuFrSlotKey(slot) { return (slot < 10 ? "0" : "") + slot; }
function zuFrClampInt(v, lo, hi) {
  var n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}
/* 槽位 → 启用条目（去重、剔失效；registryOk 为可用性过滤器，通常传 sceneFactoryAvailable） */
function zuFrPlaylistEntries(settings, registryOk) {
  var out = [], seen = Object.create(null);
  for (var s = 0; s < 14; s++) {
    var sceneIdx = settings["pl" + zuFrSlotKey(s) + "Scene"];
    if (sceneIdx === -1 || sceneIdx === undefined || sceneIdx === null) continue;
    if (typeof sceneIdx !== "number" || !Number.isFinite(sceneIdx) || Math.floor(sceneIdx) !== sceneIdx) continue;
    if (sceneIdx < 0 || sceneIdx >= ZU_FR_SCENE_DEFS.length) continue;
    if (seen[sceneIdx]) continue;
    var def = ZU_FR_SCENE_DEFS[sceneIdx];
    if (typeof registryOk === "function" && !registryOk(def.id)) continue;
    seen[sceneIdx] = 1;
    var w = settings["pl" + zuFrSlotKey(s) + "W"];
    var d = Number(settings["pl" + zuFrSlotKey(s) + "D"]);  /* 槽位倍率存储为字符串枚举（IF-v2 §G 序列化），运行时归一 */
    out.push({ slot: s, index: sceneIdx, id: def.id, weight: zuFrClampInt(w, 1, 5), mult: d === 0.75 || d === 1.5 || d === 2 ? d : 1 });
  }
  return out;
}
/* 时长倍率＝故事时间等比伸缩（tenure＝catalog 秒 × 倍率；wipe 结算段不伸缩＝保留短暂结算） */
function zuFrEntryTenureSec(entry) {
  var def = ZU_FR_SCENE_DEFS[entry.index];
  return (def ? def.seconds : 28) * (entry.mult || 1);
}
/* 归一化下一场概率：排除当前项后按剩余权重归一；单项（或全被排除）可重复＝p 合一 */
function zuFrPlaylistProbabilities(entries, excludeId) {
  var pool = [], total = 0, i;
  for (i = 0; i < entries.length; i++) {
    if (excludeId != null && entries.length > 1 && entries[i].id === excludeId) continue;
    pool.push(entries[i]);
  }
  if (!pool.length) for (i = 0; i < entries.length; i++) pool.push(entries[i]);
  for (i = 0; i < pool.length; i++) total += Math.max(1, Math.min(5, pool[i].weight | 0 || 1));
  var out = [];
  for (i = 0; i < pool.length; i++) {
    var w = Math.max(1, Math.min(5, pool[i].weight | 0 || 1));
    out.push({ id: pool[i].id, weight: w, p: total > 0 ? w / total : 1 / Math.max(1, pool.length) });
  }
  return out;
}
function zuFrPickWeighted(entries, excludeId, rng) {
  var probs = zuFrPlaylistProbabilities(entries, excludeId);
  if (!probs.length) return null;
  var r = rng(), acc = 0;
  for (var i = 0; i < probs.length; i++) {
    acc += probs[i].p;
    if (r < acc || i === probs.length - 1) return probs[i].id;
  }
  return probs[probs.length - 1].id;
}
/* 洗牌循环（Efraimidis–Spirakis 加权洗牌）：权重只影响出场顺序，一轮每项一次；
 * 跨轮首尾避同由调用方传上一轮末项 avoidId，撞首则与首个异项交换。返回 id 数组。 */
function zuFrShuffleIds(entries, rng, avoidId) {
  var keyed = [], i;
  for (i = 0; i < entries.length; i++) {
    keyed.push({ id: entries[i].id, k: Math.pow(rng() + 1e-12, 1 / Math.max(1, Math.min(5, entries[i].weight | 0 || 1))) });
  }
  keyed.sort(function (a, b) { return b.k - a.k; });
  var ids = keyed.map(function (e) { return e.id; });
  if (avoidId != null && ids.length > 1 && ids[0] === avoidId) {
    for (var j = 1; j < ids.length; j++) {
      if (ids[j] !== avoidId) { ids[0] = ids[j]; ids[j] = avoidId; break; }
    }
  }
  return ids;
}
/* 预生成可复现种子（IF-v1 §8）：seed = hash(sessionSeed, sceneId, round)，纯函数无随机源 */
function zuFrSeedFor(sessionSeed, sceneId, round) {
  var h = 2166136261 >>> 0;
  h = Math.imul(h ^ ((sessionSeed || 0) >>> 0), 16777619) >>> 0;
  var s = String(sceneId);
  for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  h = Math.imul(h ^ ((round || 0) >>> 0), 16777619) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}
function zuFrMakeRng(seed) {
  var b = seed >>> 0;
  return function () {
    b = (b + 1831565813) >>> 0;
    var c = Math.imul(b ^ (b >>> 15), 1 | b);
    c ^= c + Math.imul(c ^ (c >>> 7), 61 | c);
    return ((c ^ (c >>> 14)) >>> 0) / 4294967296;
  };
}
/* 工厂单一分发点（05-RINK 场景合同）：14 场景一一对应注册表 factory 键；A06 并行落地，
 * 函数缺失返回 null＝该项隔离（unknown_scene:<id>），禁止静默回退 hockey。 */
function zuFrFactoryOf(key) {
  switch (key) {
    case "hockey": return typeof zuFrostRinkCreateHockeyScene === "function" ? zuFrostRinkCreateHockeyScene : null;
    case "fishing": return typeof zuFrostRinkCreateFishingScene === "function" ? zuFrostRinkCreateFishingScene : null;
    case "kite": return typeof zuFrostRinkCreateKiteScene === "function" ? zuFrostRinkCreateKiteScene : null;
    case "skating": return typeof zuFrostRinkCreateSkatingScene === "function" ? zuFrostRinkCreateSkatingScene : null;
    case "curling": return typeof zuFrostRinkCreateCurlingScene === "function" ? zuFrostRinkCreateCurlingScene : null;
    case "penguins": return typeof zuFrostRinkCreatePenguinsScene === "function" ? zuFrostRinkCreatePenguinsScene : null;
    case "delivery": return typeof zuFrostRinkCreateDeliveryScene === "function" ? zuFrostRinkCreateDeliveryScene : null;
    case "racing": return typeof zuFrostRinkCreateRacingScene === "function" ? zuFrostRinkCreateRacingScene : null;
    case "snowfight": return typeof zuFrostRinkCreateSnowfightScene === "function" ? zuFrostRinkCreateSnowfightScene : null;
    case "train": return typeof zuFrostRinkCreateTrainScene === "function" ? zuFrostRinkCreateTrainScene : null;
    case "repair": return typeof zuFrostRinkCreateRepairScene === "function" ? zuFrostRinkCreateRepairScene : null;
    case "camp": return typeof zuFrostRinkCreateCampScene === "function" ? zuFrostRinkCreateCampScene : null;
    case "bearfish": return typeof zuFrostRinkCreateBearfishScene === "function" ? zuFrostRinkCreateBearfishScene : null;
    case "blocks": return typeof zuFrostRinkCreateBlocksScene === "function" ? zuFrostRinkCreateBlocksScene : null;
    default: return null;
  }
}

function zuFrostRinkCreateInstance(boot) {
  var instanceId = String(boot.instance), nonce = String(boot.nonce), post = boot.post;
  var version = String(boot.version);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("invalid boot version");
  var contract = zuFrostRinkSettingsContract();
  var res = zuFrostRinkResCounter();
  var disposed = false, phase = "ready", firstFrameSent = false, unknownMessages = 0;
  var generation = 0, mode = null, trial = false, suspended = false;
  var settings = contract.defaults(), runtime = { quality: "adaptive" };
  var env = { busy: false, mobile: false, panelOpen: false };
  var hostLayer = null, frostLayer = null, ui = null, uiSlot = null;
  var activeSceneKey = "hockey", sceneEngine = null;
  /* 3.0 场景状态连续性（U04）：场景引擎每建一次记一笔、场景进度按秒累计，都进诊断——设置变化时「状态可恢复」
     （同场景不重建、进度不归零）靠这两项对账，换场景才重建并从头计时。 */
  var sceneBuilds = 0;
  /* 帧循环：loopAlive 是「动画循环在跑」的存活标志（rAF 句柄与低频唤醒定时器二选一或并存，
   * 都由 stopLoop 统一撤账）；wakeTimer 是低频期（场景 fps < 60）唤醒下一帧的单个可取消定时器。 */
  var rafId = null, wakeTimer = null, loopAlive = false, idleTimer = null, pollTimer = null, lastTs = 0, framesDrawn = 0, sceneElapsed = 0, ambientClock = 0;
  /* 隐藏暂停（IF-R2.0 §5，R2 稳定性专项）：hiddenPaused 是文档隐藏（或 gate 报隐藏）后的硬停
   * 标记——pauseForHidden 第一句原子置位并换代际令牌（hiddenEpoch++），先于几何／工作区 gate／
   * 强制绘制／异步初始化；进入隐藏清 idleTimer／wakeTimer／pollTimer 并断开 RO/MO，而
   * visibilitychange／blur／focus 恢复监听保留（与 5s 轮询分离，不 stopObservers，否则无法恢复）。
   * hiddenEpoch 是换代令牌：scheduleIdleCheck 挂账时记 epochAtArm，回调以 epochAtArm === hiddenEpoch
   * 对账自弃（跨隐藏／恢复周期的陈旧唤醒不做任何场景工作）。
   * resumeSyncEpoch/visibleEpoch 做「恢复只做一次同步」合并：恢复后紧随的 focus 不再重复醒。 */
  var hiddenPaused = false, hiddenEpoch = 0, visibleEpoch = 0, resumeSyncEpoch = -1;
  /* 按实例唤醒实计（IF-R2.0 §4a）：scheduled＝帧唤醒登记（rAF 或低频唤醒定时器）、fired＝帧回调
   * 实际执行、draw＝实际绘制（冰霜层 renderFrame／场景渲染一次一帧）、layout＝强制布局读写
   * （gate＋composer 两轮读取按一次同步计）、ipc＝主题自发 postMessage 出站尝试次数（含失败，
   * 三包统一口径）；workerTicks／audio 恒 0＝本包无 Worker／无音频的可归属零（字段保留给
   * 采集器统一差分，不用默认值冒充）。 */
  var wakes = { scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: 0 };
  var frozen = false, thawing = false, freezeProgress = 0, thawProgress = 0, thawOrigin = null;
  var wipeActive = false, wipeProgress = 0, wipeSwapped = false;
  var currentSeed = 20261221, totalGoals = 0, hoverPt = null, freezeCycles = 0;
  var lastActivityAt = 0, lastReason = null, lastAppearance = "dark";
  var boundDock = null, lastBlurredTarget = null, docVisBound = false, winBlurBound = false;
  var lastCompRect = null, lastBorderRadius = 24, lastCornerExp = 2, ro = null, mo = null;
  var FREEZE_MS = 5500, THAW_MS = 800, WIPE_MS = 700;
  /* 冬日联动（IF-v1.1 §B）：出站 linkReport（rinkPhase／transfer*）共用一条按实例单调递增的
   * seq；入站 link（transferPrepare／Commit／Abort，source=snowtale）按来源记 seq 去重。
   * 替身同一时刻 ≤ 1（standbyToken）；transferReady 每次场景激活或落点出现只发一次。 */
  var linkSeq = 0, linkPhase = "waiting", linkInSeq = Object.create(null);
  var standbyToken = null, standbyScene = null, transferReadySent = false;
  var sceneReason = null, winFocusBound = false;
  /* A06 场景合同联调（r2）：每场宿主轮次计数（freshSeed 时该场 round++，首场 0 起）与最近一次
   * 场景事件（opts.onEvent 转发，仅记录进诊断行，不发桥消息——桥仍归宿主）。 */
  var sceneRounds = Object.create(null), lastSceneEvent = null;
  /* W4 播放列表引擎（05-RINK 播放列表；IF-v2 §G）：sessionSeed 是播放列表模式的种子基座
   * （seed＝hash(sessionSeed, sceneId, round) 可复现）；playlistDraws 是加权/洗牌的抽取序号
   * （每次抽取派生独立 RNG 流）；shuffleQueue/last 是洗牌循环的当前轮与跨轮首尾避同记忆。
   * queuedNext＝wipe 中点后排队的用户「立即下一场」；thaw／dispose／settings 变更一律取消。 */
  var sessionSeed = 0, playlistDraws = 0, shuffleQueue = [], shuffleLast = null, queuedNext = false;
  /* W4 天气消费（IF-v2 §I）：SnowTale 的 weatherSummary 只存目标值，风向本地平滑
   * （weatherWind 向 target.wind 指数逼近）；没有雪包时保持 clear/0/neutral＝沿用本地风。 */
  var weatherTarget = { scene: "clear", wind: 0, light: "neutral" }, weatherWind = 0;

  function freshSeed() { return (Math.floor(Math.random() * 2147483000) + 1) >>> 0; }
  function nightAuroraLevel() {
    try {
      var hr = new Date().getHours();
      if (hr >= 22 || hr < 5) return lastAppearance === "dark" ? 1 : 0.35;
    } catch (e) { }
    return 0;
  }
  /* ---- W4 播放列表引擎（playlistMode ≠ legacy 时接管选场；legacy＝现行固定＋随机）---- */
  function playlistActive() {
    return settings.playlistMode === "order" || settings.playlistMode === "weighted" || settings.playlistMode === "shuffle";
  }
  function playlistEntries() { return zuFrPlaylistEntries(settings, sceneFactoryAvailable); }
  /* 抽取流：每次派生独立可复现 RNG（seed＝hash(sessionSeed,"playlist",drawSeq)） */
  function playlistRng() {
    playlistDraws++;
    return zuFrMakeRng(zuFrSeedFor(sessionSeed, "playlist", playlistDraws));
  }
  /* 当前场次的时长：队列内＝catalog 秒 × 槽位倍率；已被移出队列的当前场按注册表时长跑完再切 */
  function playlistTenureSec(key) {
    var entries = playlistEntries();
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id === key) return zuFrEntryTenureSec(entries[i]);
    }
    var def = zuFrSceneDef(key);
    return def ? def.seconds : 28;
  }
  /* 「立即下一场」（05-RINK）：切换请求合并（wipe 在途即并入，不重复排），中点后的用户触发
   * 排队一次紧随切换；解冻（thaw）与销毁（dispose）取消未执行切换。trial 不响应。 */
  function requestNextScene(user) {
    if (disposed || !frozen || thawing || trial) return false;
    if (wipeActive) {
      if (user && wipeSwapped) queuedNext = true;
      return true;
    }
    startWipe();
    return true;
  }
  function startWipe() {
    if (wipeActive) return;
    if (playlistActive() && !playlistEntries().length) {
      stopPlaylistPlayback();  /* 空选/全部失效：拒绝起播，给恢复出口 */
      return;
    }
    wipeActive = true; wipeProgress = 0; wipeSwapped = false;
  }
  /* 全部失效停播：画面停在最后帧、循环与排队切换全撤；用户修正槽位设置后 settings 消息
   * 走 syncScene 恢复（sceneReason 由 ensureSceneEngine 有效分支清空）。 */
  function stopPlaylistPlayback() {
    sceneReason = "playlist_empty";
    queuedNext = false;
    stopLoop();
  }
  /* 天气本地平滑值（IF-v2 §I 消费侧）：场景经 opts.getWeather 读取；无雪包＝本地风 0 */
  function getWeather() {
    return { scene: weatherTarget.scene, wind: weatherWind, light: weatherTarget.light };
  }

  function nowMs() {
    try { return typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }
  function send(type, payload) {
    if (disposed || typeof post !== "function") return;
    var message = { __raxTheme: nonce, dir: "pkg", instance: instanceId, type: type };
    if (payload) Object.keys(payload).forEach(function (key) { message[key] = payload[key]; });
    /* wakes.ipc 口径（IF-R2.0 §4a，W2 主代理裁定三包统一）：ipc＝主题自发 postMessage 出站尝试
     * 次数（含失败）——post 前计数，桥死一拍不少计（A03 snowtale／A04 obsidian 同口径）。 */
    wakes.ipc++;
    try { post(message); } catch (e) { }
  }
  function sendStatus(next, detail) {
    if (disposed || next === phase) return;
    phase = next;
    var payload = { phase: next };
    if (detail !== undefined) payload.detail = detail;
    send("status", payload);
  }
  function sendFault(code, detail) {
    if (disposed) return;
    phase = "degraded";
    var payload = { code: code };
    if (detail !== undefined) payload.detail = String(detail).slice(0, 200);
    send("fault", payload);
  }
  function recordStat(metric) {
    if (disposed || mode !== "live") return;
    var delta = {}; delta[metric] = 1;
    send("stats", { delta: delta });
  }
  /* ---- 冬日联动出站（IF-v1.1 §B.1/§B.2）：仅 caps.link 已声明的 live 实例发送；trial 不发。
   * seq 按实例单调递增安全整数；rinkPhase 只在状态边沿发（waiting→freezing→frozen→thawing→
   * waiting 四个翻转各一次），禁止每帧进度。 ---- */
  function sendLinkReport(kind, fields) {
    if (disposed || mode !== "live" || trial) return false;
    linkSeq++;
    var payload = { version: 1, generation: generation, seq: linkSeq, kind: kind };
    var keys = fields ? Object.keys(fields) : [];
    for (var i = 0; i < keys.length; i++) payload[keys[i]] = fields[keys[i]];
    send("linkReport", payload);
    return true;
  }
  function setRinkPhase(next) {
    if (next !== "waiting" && next !== "freezing" && next !== "frozen" && next !== "thawing") return;
    if (next === linkPhase) return;
    linkPhase = next;
    sendLinkReport("rinkPhase", { phase: next });
  }
  /* ---- buddyTransfer 接收方（§B.2）：场景对象上的钩子对接（A06 在 penguins 实现）；
   * 没有钩子的场景视为无接收点（不发 transferReady、不备替身）。 ---- */
  function releaseStandIn() {
    if (standbyToken === null) return false;
    var token = standbyToken;
    standbyToken = null;
    if (sceneEngine && typeof sceneEngine.releaseStandIn === "function") {
      try { sceneEngine.releaseStandIn(token); } catch (e) { }
    }
    return true;
  }
  function closeTransfer() {
    var scene = standbyScene, had = transferReadySent || standbyToken !== null;
    releaseStandIn();
    transferReadySent = false;
    standbyScene = null;
    if (had && scene) sendLinkReport("transferClosed", { scene: scene });
  }
  /* 场景激活（ensureSceneEngine 新建引擎）或自愈扫描时查一次落点：有落点且尚未就绪
   * 才发一次 transferReady。IF-v2 §B.2：接收方扩到 delivery——scene 字段只可为
   * "penguins" 或 "delivery"，其余场景一律不发（有钩子也不接单）。 */
  function refreshTransferReady() {
    if (disposed || hiddenPaused || mode !== "live" || trial || !frozen || thawing) return;
    if (activeSceneKey !== "penguins" && activeSceneKey !== "delivery") return;
    if (!sceneEngine || typeof sceneEngine.transferPoint !== "function") return;
    if (transferReadySent && standbyScene === activeSceneKey) return;
    var point = null;
    try { point = sceneEngine.transferPoint(); } catch (e) { point = null; }
    if (point !== null && point !== undefined) {
      transferReadySent = true;
      standbyScene = activeSceneKey;
      sendLinkReport("transferReady", { scene: activeSceneKey });
    }
  }
  function onTransferPrepare(token) {
    if (standbyToken === token) { sendLinkReport("transferPrepared", { token: token }); return; }  /* token 幂等：重复 prepare 只补回执 */
    releaseStandIn();
    var ok = false;
    if (sceneEngine && typeof sceneEngine.prepareStandIn === "function") {
      standbyToken = token;
      try { ok = sceneEngine.prepareStandIn(token) !== false; } catch (e) { ok = false; }
      if (!ok) standbyToken = null;
    }
    if (!ok) {
      /* N2（A10 r2，P2）：钩子拒绝（无落点/占用/已 dispose）或无接收点——绝不假承诺就绪。
       * 主动中止（IF v1.1.1：任一方可发 transferAbort，reason=scene_changed），Core 据此
       * 释放对端并结清 token，防「假 prepared → commit → SnowTale 企鹅隐藏后永久消失」。 */
      sendLinkReport("transferAbort", { token: token, reason: "scene_changed" });
      return;
    }
    sendLinkReport("transferPrepared", { token: token });
  }
  function onTransferCommit(token) {
    if (standbyToken !== token) return;  /* 非 held token：幂等忽略 */
    if (sceneEngine && typeof sceneEngine.showStandIn === "function") {
      try { sceneEngine.showStandIn(token); } catch (e) { }
    }
  }
  function onTransferAbort(token) {
    if (standbyToken !== token) return;  /* 非 held token：幂等忽略 */
    releaseStandIn();
  }
  function byRef(ref, attr) {
    if (!ref) return null;
    if (typeof ref.setAttribute === "function") return ref;
    return /^[0-9a-f]{32}$/.test(String(ref)) ? document.querySelector("[" + attr + '="' + ref + '"]') : null;
  }

  /* 场景枚举与随机池由注册表驱动（17-scene-registry.js）；工厂统一走 zuFrFactoryOf 分发，
   * 未知 key／缺工厂返回 null（由 ensureSceneEngine 隔离），不再静默回退 hockey。 */
  function sceneFactoryAvailable(key) {
    return zuFrFactoryOf(key) !== null;
  }

  /* 选场：playlistMode ≠ legacy 时由播放列表引擎接管，legacy 保持现行固定＋随机（随机池
   * ＝原六场，不因八新场扩池——新场景只能经播放列表槽位上场，IF-v2 §G）。返回 null＝队列
   * 空/全部失效（调用方停播），未知槽位已在 zuFrPlaylistEntries 运行中剔除。 */
  function pickSceneKey(avoid) {
    if (playlistActive()) {
      var entries = playlistEntries();
      if (!entries.length) return null;
      if (settings.playlistMode === "order") {
        /* 顺序：按槽位序推进、绕回；当前场已被移出队列则从头（去重保证异于当前） */
        var pos = -1;
        for (var i = 0; i < entries.length; i++) if (entries[i].id === avoid) { pos = i; break; }
        return entries[(pos + 1) % entries.length].id;
      }
      if (settings.playlistMode === "weighted") {
        /* 加权随机：排除当前项后按剩余权重抽取；单项可重复 */
        return zuFrPickWeighted(entries, avoid, playlistRng());
      }
      /* 洗牌循环：权重只影响出场顺序，一轮每项一次；失效项出队，跨轮首尾避同 */
      while (shuffleQueue.length) {
        var head = shuffleQueue[0], alive = false;
        for (var q = 0; q < entries.length; q++) if (entries[q].id === head) { alive = true; break; }
        if (alive) break;
        shuffleQueue.shift();
      }
      if (!shuffleQueue.length) shuffleQueue = zuFrShuffleIds(entries, playlistRng(), shuffleLast);
      var picked = shuffleQueue.shift();
      shuffleLast = picked;
      return picked;
    }
    if (settings.scene !== "random" && zuFrSceneDef(settings.scene)) return settings.scene;
    var pool = [];
    for (var d = 0; d < ZU_FR_LEGACY_SCENE_COUNT && d < ZU_FR_SCENE_DEFS.length; d++) {
      var def = ZU_FR_SCENE_DEFS[d];
      if (avoid && def.id === avoid) continue;
      if (sceneFactoryAvailable(def.factory)) pool.push(def.id);
    }
    if (!pool.length) return sceneFactoryAvailable("hockey") ? "hockey" : "penguins";
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function sceneRoundOf(key) {
    return Object.prototype.hasOwnProperty.call(sceneRounds, key) ? sceneRounds[key] : 0;
  }
  function bumpSceneRound(key) {
    sceneRounds[key] = sceneRoundOf(key) + 1;
    return sceneRounds[key];
  }
  /* 场景事件只记账（诊断行 lastSceneEvent），不发任何桥消息；字段有界（≤64 字符、数值有限）。 */
  function recordSceneEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    lastSceneEvent = {
      id: String(ev.id || "").slice(0, 64),
      kind: String(ev.kind || "").slice(0, 64),
      t: Number.isFinite(ev.t) ? ev.t : nowMs()
    };
  }
  function createSceneByKey(key) {
    var sOpts = { seed: currentSeed, isNight: nightAuroraLevel() > 0, round: sceneRoundOf(key), onEvent: recordSceneEvent, getWeather: getWeather };
    if (key === "hockey" && typeof zuFrostRinkCreateHockeyScene === "function") {
      return zuFrostRinkCreateHockeyScene({
        seed: currentSeed,
        isNight: nightAuroraLevel() > 0,
        round: sOpts.round,
        onEvent: recordSceneEvent,
        getWeather: getWeather,
        getTotalGoals: function () { return totalGoals; },
        onGoal: function () { totalGoals++; recordStat("goalsScored"); }
      });
    }
    var factory = zuFrFactoryOf(key);
    if (!factory) return null;  /* 注册表之外／工厂缺失：隔离（ensureSceneEngine 给 sceneReason），不回退 hockey */
    return factory(sOpts);
  }
  /* 弃引擎统一走这里：场景对象有 dispose() 就先释放（尾迹/气泡/裂纹/烟粒/替身），再置空（A06 联调项）。 */
  function disposeSceneEngine() {
    if (sceneEngine && typeof sceneEngine.dispose === "function") {
      try { sceneEngine.dispose(); } catch (e) { }
    }
    sceneEngine = null;
  }

  function ensureSceneEngine(w, h) {
    /* 播放列表模式引擎完全由 wipe／下一场管理（want 恒为当前场）——拖动播放列表、改权重/
     * 时长只改后续选场，绝不重建当前局；legacy 固定场行为不变。 */
    var want = playlistActive() || settings.scene === "random" ? activeSceneKey : settings.scene;
    var created = false;
    if (zuFrSceneDef(want) === null || !sceneFactoryAvailable(want)) {
      /* 注册表未知 key：隔离该项、只跑冰霜层，并给降级原因（05-RINK 场景合同） */
      sceneReason = "unknown_scene:" + want;
      activeSceneKey = want;
      if (sceneEngine) closeTransfer();
      disposeSceneEngine();
    } else {
      sceneReason = null;
      if (!sceneEngine || activeSceneKey !== want) {
        if (sceneEngine && activeSceneKey !== want) {
          closeTransfer();      /* 切场：先撤替身并报 transferClosed */
          disposeSceneEngine(); /* 旧场释放（尾迹/替身），不再靠 GC 兜底（A06 联调项） */
        }
        activeSceneKey = want;
        sceneElapsed = 0;
        sceneEngine = createSceneByKey(want);
        sceneBuilds++;
        created = true;
      }
    }
    var dpr = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
    var lw = Math.max(96, Math.round(w)), lh = Math.max(36, Math.round(h));
    var skyH = lh + 56; /* 56px top sky overhang matching Google AI Studio */
    var pw = Math.round(lw * dpr), ph = Math.round(skyH * dpr);
    var sizeChanged = false;
    if (frostLayer && frostLayer.canvas) {
      if (frostLayer.canvas.width !== pw || frostLayer.canvas.height !== ph) {
        frostLayer.canvas.width = pw;
        frostLayer.canvas.height = ph;
        sizeChanged = true;
      }
    }
    if (created) {
      sceneEngine.setup(lw, lh, lastBorderRadius);
      refreshTransferReady();  /* 场景激活：落点就绪即发一次 transferReady（仅 frozen 态生效） */
    } else if (sizeChanged && sceneEngine) {
      /* 画布尺寸变化＝重投影，不是开新局：场景有 resize(w,h,r) 就只重投影、不重置计时；
       * 旧场景对象没有 resize（兼容期）才退回现有 setup 路径。 */
      if (typeof sceneEngine.resize === "function") sceneEngine.resize(lw, lh, lastBorderRadius);
      else sceneEngine.setup(lw, lh, lastBorderRadius);
    }
    return created || sizeChanged;
  }

  function stopLoop() {
    if (!loopAlive) return;
    loopAlive = false;
    if (rafId !== null) {
      try { window.cancelAnimationFrame(rafId); } catch (e) { }
      rafId = null;
    }
    if (wakeTimer !== null) {
      try { window.clearTimeout(wakeTimer); } catch (e) { }
      wakeTimer = null;
    }
    res.add("tickers", -1);
  }

  function clearIdleTimer() {
    if (idleTimer !== null) {
      try { window.clearTimeout(idleTimer); } catch (e) { }
      idleTimer = null;
    }
  }

  /* 当前活跃帧率上限（02-S2）：过渡／wipe／结冰进行中一律 60fps；稳态冻结按注册表 fps
   * 取整为毫秒间隔（fishing 20fps→50ms、kite 24→41、skating/curling/penguins 30→33、
   * hockey 60→16 走 rAF 自然率）。 */
  function currentFrameIntervalMs() {
    if (thawing || wipeActive || (frozen && freezeProgress < 1)) return 16;
    var def = zuFrSceneDef(activeSceneKey);
    var fps = def && def.fps > 0 ? def.fps : 60;
    return Math.max(16, Math.floor(1000 / fps));
  }

  function scheduleFrame() {
    if (!loopAlive) return;
    var interval = currentFrameIntervalMs();
    if (interval <= 17) {
      /* 60fps 档：rAF 自然率，不需要定时器 */
      if (wakeTimer !== null) { try { window.clearTimeout(wakeTimer); } catch (e) { } wakeTimer = null; }
      rafId = window.requestAnimationFrame(tickFrame);
      wakes.scheduled++;
      return;
    }
    /* 低频期：单个可取消定时器精确唤醒下一帧（替换固定 16ms rAF 间隔） */
    if (rafId !== null) { try { window.cancelAnimationFrame(rafId); } catch (e) { } rafId = null; }
    if (wakeTimer !== null) { try { window.clearTimeout(wakeTimer); } catch (e) { } wakeTimer = null; }
    var delay = lastTs + interval - nowMs();
    if (delay < 0) delay = 0;
    wakeTimer = window.setTimeout(function () { wakeTimer = null; tickFrame(nowMs()); }, delay);
    wakes.scheduled++;
  }

  function drawOneFrame(dt) {
    if (!frostLayer) return false;
    var lw = lastCompRect ? lastCompRect.width : 640, lh = lastCompRect ? lastCompRect.height : 104;
    var ox = thawOrigin || { x: lw * 0.5, y: lh * 0.4 };
    var dimmed = !thawing && frostLayer && typeof frostLayer.isDimmed === "function" && frostLayer.isDimmed();
    if (typeof frostLayer.renderFrame === "function") {
      frostLayer.renderFrame(freezeProgress, thawing ? thawProgress : 0, ox, {
        clockSec: ambientClock,
        dt: dt,
        aurora: nightAuroraLevel(),
        wipeP: wipeActive ? wipeProgress : 0,
        hoverPt: dimmed ? hoverPt : null
      });
    }
    var ctx = null;
    try { ctx = frostLayer.canvas.getContext("2d"); } catch (e) { }
    if (!ctx) return false;
    var dpr = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
    if (typeof ctx.setTransform === "function") ctx.setTransform(dpr, 0, 0, dpr, 0, 56 * dpr);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, -56, frostLayer.canvas.width / dpr, frostLayer.canvas.height / dpr);
    wakes.draw++;
    /* Match ZgM5id MJe: actors appear once freezeProgress >= 0.99 (or keep rendering while thawing via LJe) */
    var showActors = (freezeProgress >= 0.99 || thawing) && !!sceneEngine;
    if (!showActors) { framesDrawn++; return true; }
    if (dimmed && !hoverPt) return true;
    if (dt > 0 && !dimmed) sceneEngine.step(dt);
    sceneEngine.render(ctx, lastAppearance === "dark", dpr, {
      borderRadius: lastBorderRadius, cornerExp: lastCornerExp, hH: 56,
      pixelScale: settings.pixelScale === 1 ? 1 : 2,
      thawP: thawing ? thawProgress : 0, thawOrigin: ox
    });
    framesDrawn++;
    return true;
  }

  function startLoop() {
    if (disposed || loopAlive || (!frozen && !thawing)) return;
    loopAlive = true;
    lastTs = nowMs();  /* 恢复不追帧：循环（重）启动即重置基准时刻 */
    res.add("tickers", 1);
    scheduleFrame();
  }

  /* 帧驱动（02-S2 FrostRink 条）：单调时间（performance.now／rAF 时间戳同源），出帧按场景
   * 上限节流；lastTs += interval 保留余数（不再 lastTs=ts 丢余数）；落后过多（后台限流、
   * 断点恢复）重置基准不追帧；dt 截断上限沿用 0.05s。rAF 高频唤醒只做「到点判断」，
   * 低频档由单个可取消定时器直接唤醒出帧。 */
  function tickFrame(ts) {
    if (disposed || hiddenPaused || (!frozen && !thawing)) { stopLoop(); return; }
    wakes.fired++;
    var interval = currentFrameIntervalMs();
    var elapsed = ts - lastTs;
    if (elapsed < interval) { scheduleFrame(); return; }  /* 未到出帧点（rAF 高频唤醒） */
    if (elapsed > interval * 4 + 50) { lastTs = ts; elapsed = interval; }  /* 落后过多：不追帧 */
    else lastTs += interval;  /* 保留余数 */
    var dt = Math.min(0.05, Math.max(0, elapsed / 1000));
    var animMs = Math.min(100, Math.max(0, elapsed));
    ambientClock += dt;
    /* 天气本地平滑（IF-v2 §I）：风向指数逼近目标，无雪包目标恒 0＝本地风 */
    if (weatherWind !== weatherTarget.wind) {
      weatherWind += (weatherTarget.wind - weatherWind) * Math.min(1, dt * 2.5);
      if (Math.abs(weatherTarget.wind - weatherWind) < 0.002) weatherWind = weatherTarget.wind;
    }
    if (thawing) {
      thawProgress = Math.min(1, thawProgress + animMs / THAW_MS);
      if (thawProgress >= 1) {
        thawing = false; thawProgress = 0; thawOrigin = null;
        wipeActive = false; wipeProgress = 0; wipeSwapped = false;
        if (frostLayer) {
          if (typeof frostLayer.renderFrame === "function") { frostLayer.renderFrame(0, 1, null); wakes.draw++; }
          frostLayer.setFrozen(false);
        }
        stopLoop();
        setRinkPhase("waiting");  /* 解冻结束边沿：thawing→waiting */
        closeTransfer();
        if (!idleTimer) {
          var _idleMs = Math.max(1, Number(settings.idleSeconds) || 30) * 1000;
          scheduleIdleCheck(Math.max(50, _idleMs - (nowMs() - lastActivityAt)));
        }
        return;
      }
    } else if (frozen) {
      if (freezeProgress < 1) freezeProgress = Math.min(1, freezeProgress + animMs / FREEZE_MS);
      if (freezeProgress >= 1) setRinkPhase("frozen");  /* 结冰完成边沿：freezing→frozen */
      if (wipeActive) {
        wipeProgress = Math.min(1, wipeProgress + animMs / WIPE_MS);
        if (!wipeSwapped && wipeProgress >= 0.5 && frostLayer) {
          wipeSwapped = true;
          var nextKey = pickSceneKey(activeSceneKey);
          if (!nextKey) {
            /* wipe 在途队列被清空（settings 变更）：取消本次切换并停播给恢复出口 */
            wipeActive = false; wipeProgress = 0; wipeSwapped = false;
            queuedNext = false;
            stopPlaylistPlayback();
          } else {
            if (nextKey !== activeSceneKey) closeTransfer();  /* 切场：撤替身并报 transferClosed */
            bumpSceneRound(nextKey);  /* 每场轮次：换场进场的这一局 round++（首场 0 起） */
            /* 播放列表模式预生成可复现种子 seed＝hash(sessionSeed,sceneId,round)；legacy 保持随机种 */
            currentSeed = settings.playlistMode !== "legacy" ? zuFrSeedFor(sessionSeed, nextKey, sceneRoundOf(nextKey)) : freshSeed();
            activeSceneKey = nextKey;
            disposeSceneEngine();  /* 旧场释放（尾迹/气泡/裂纹/烟粒/替身），不再靠 GC 兜底 */
            ensureSceneEngine(lastCompRect ? lastCompRect.width : 640, lastCompRect ? lastCompRect.height : 104);
          }
        }
        if (wipeProgress >= 1) {
          wipeActive = false; wipeProgress = 0; wipeSwapped = false;
          if (queuedNext) { queuedNext = false; startWipe(); }  /* 中点后的用户「下一场」：紧随一次切换 */
        }
      } else if ((playlistActive() || settings.scene === "random") && freezeProgress >= 1) {
        if (playlistActive() && !playlistEntries().length) {
          stopPlaylistPlayback();  /* 全部失效停播并提供恢复：修好槽位设置后 settings 消息恢复 */
        } else {
          sceneElapsed += dt;
          var rotDef = zuFrSceneDef(activeSceneKey);
          /* 时长：playlist＝catalog 秒×槽位倍率（故事时间等比伸缩，wipe 结算段不伸缩）；
           * legacy 随机读注册表秒（catalog 口径）。固定场景不因截止自动切换（legacy 保持）。 */
          var rotSec = playlistActive() ? playlistTenureSec(activeSceneKey) : (rotDef ? rotDef.seconds : 28);
          if (sceneElapsed >= rotSec && frostLayer) {
            sceneElapsed = 0;
            startWipe();
          }
        }
      }
    }
    drawOneFrame(dt);
    if (loopAlive) scheduleFrame();
  }

  function thaw(reason, origin) {
    lastActivityAt = nowMs();
    wipeActive = false; wipeProgress = 0; wipeSwapped = false; hoverPt = null;
    queuedNext = false;  /* 解冻取消未执行切换（05-RINK 切场事务） */
    var instant = reason === "suspend" || reason === "gate" || reason === "covered";
    if (frozen) {
      frozen = false;
      if (reason === "input") {
        recordStat("thawCount");
        /* 输入首事件当下撤除遮挡（05-RINK 冰霜）：毛玻璃/折射即时退出，融冰动画不再遮内容 */
        if (frostLayer && typeof frostLayer.liftOcclusion === "function") frostLayer.liftOcclusion();
      }
      closeTransfer();  /* 解冻边沿即撤交接（IF-v1.1 §B.2 中止条件：解冻边沿） */
      if (instant || freezeProgress <= 0.05) {
        thawing = false; thawProgress = 0; freezeProgress = 0; thawOrigin = null;
        if (frostLayer) {
          if (typeof frostLayer.renderFrame === "function") { frostLayer.renderFrame(0, 0, null); wakes.draw++; }
          frostLayer.setFrozen(false);
        }
        stopLoop();
        setRinkPhase("waiting");  /* 冻结被即刻打断：走到 waiting */
      } else {
        thawing = true; thawProgress = 0;
        thawOrigin = origin || (lastCompRect ? { x: lastCompRect.width * 0.5, y: lastCompRect.height * 0.4 } : { x: 320, y: 40 });
        if (frostLayer && typeof frostLayer.setDimmed === "function") frostLayer.setDimmed(false);
        setRinkPhase("thawing");  /* frozen→thawing 边沿 */
        drawOneFrame(0);
        startLoop();
      }
    } else if (thawing && instant) {
      thawing = false; thawProgress = 0; freezeProgress = 0; thawOrigin = null;
      if (frostLayer) {
        if (typeof frostLayer.renderFrame === "function") { frostLayer.renderFrame(0, 0, null); wakes.draw++; }
        frostLayer.setFrozen(false);
      }
      stopLoop();
      setRinkPhase("waiting");  /* thawing 中被 gate/suspend 打断：走到 waiting */
    }
    scheduleIdleCheck();
  }

  function onUserActivity(ev) {
    if (disposed) return;
    /* Match Google AI Studio: clicks strictly outside the composer rect must NOT thaw */
    var origin = null;
    if (ev && ev.type === "pointerdown" && lastCompRect && typeof ev.clientX === "number" && typeof ev.clientY === "number") {
      if (ev.clientX < lastCompRect.x || ev.clientX > lastCompRect.x + lastCompRect.width ||
          ev.clientY < lastCompRect.y || ev.clientY > lastCompRect.y + lastCompRect.height) {
        return;
      }
      origin = { x: ev.clientX - lastCompRect.x, y: ev.clientY - lastCompRect.y };
      /* 点击附近产生短裂纹（05-RINK 冰霜）：只在冻结态、只按点击局部；键盘事件不产裂纹
       * （键盘使用安全中心）；裂纹动效不按系统「减少动态效果」降级（全仓规则，见 10-frost-layer） */
      if (frozen && !thawing && frostLayer && typeof frostLayer.pushImpact === "function") {
        frostLayer.pushImpact(origin.x, origin.y);
      }
    }
    /* Ignore focusin fired solely when OS/window returns from background to the already-focused composer */
    if (ev && ev.type === "focusin") {
      var isRestore = ev.relatedTarget == null && lastBlurredTarget && ev.target === lastBlurredTarget;
      lastBlurredTarget = null;
      if (isRestore) return;
    } else {
      lastBlurredTarget = null;
    }
    thaw("input", origin);
  }

  function onWinBlur() {
    if (resumeSyncEpoch === visibleEpoch) resumeSyncEpoch = -1;  /* blur 过后 focus＝真实重聚焦，恢复合并到此为止 */
    if (disposed || !boundDock) { lastBlurredTarget = null; return; }
    try {
      var ae = document.activeElement;
      lastBlurredTarget = ae && typeof boundDock.contains === "function" && boundDock.contains(ae) ? ae : null;
    } catch (e) { lastBlurredTarget = null; }
  }

  function onVisibilityChange() {
    if (disposed) return;
    /* 隐藏/恢复总入口（IF-R2.0 §5）：hidden → pauseForHidden（第一句原子 paused＋换代）；
     * visible → resumeFromHidden（唯一一次同步恢复）。 */
    if (readDocHidden()) pauseForHidden();
    else resumeFromHidden();
  }

  function onWindowFocus() {
    if (disposed) return;
    if (hiddenPaused) { resumeFromHidden(); return; }
    /* 恢复后紧随的 focus：恢复同步已做过一次，合并不重复醒（blur 后的 focus 是真实重聚焦） */
    if (visibleEpoch > 0 && resumeSyncEpoch === visibleEpoch) { resumeSyncEpoch = -1; return; }
    syncScene(false);  /* 重新获得焦点：立即醒一次（等待空闲的精确 deadline 不受影响） */
  }

  function onDockEnter(ev) {
    if (disposed || !frozen || !frostLayer || typeof frostLayer.setDimmed !== "function") return;
    hoverPt = (ev && lastCompRect && typeof ev.clientX === "number" && typeof ev.clientY === "number")
      ? { x: ev.clientX - lastCompRect.x, y: ev.clientY - lastCompRect.y }
      : null;
    frostLayer.setDimmed(true, hoverPt);
  }

  function onDockMove(ev) {
    if (disposed || !frozen || !frostLayer || !lastCompRect || typeof ev.clientX !== "number" || typeof ev.clientY !== "number") return;
    hoverPt = { x: ev.clientX - lastCompRect.x, y: ev.clientY - lastCompRect.y };
    if (typeof frostLayer.pushHoverPoint === "function") frostLayer.pushHoverPoint(hoverPt);
  }

  function onDockLeave() {
    hoverPt = null;
    if (disposed || !frostLayer || typeof frostLayer.setDimmed !== "function") return;
    frostLayer.setDimmed(false);
  }

  function unbindDock() {
    if (!boundDock) return;
    var events = ["pointerdown", "focusin", "keydown", "input"];
    for (var i = 0; i < events.length; i++) {
      try { boundDock.removeEventListener(events[i], onUserActivity, true); res.add("listeners", -1); } catch (e) { }
    }
    try { boundDock.removeEventListener("pointerenter", onDockEnter, false); res.add("listeners", -1); } catch (e) { }
    try { boundDock.removeEventListener("pointermove", onDockMove, false); res.add("listeners", -1); } catch (e) { }
    try { boundDock.removeEventListener("pointerleave", onDockLeave, false); res.add("listeners", -1); } catch (e) { }
    boundDock = null;
  }

  function bindDock(dock) {
    if (boundDock === dock) return;
    unbindDock();
    lastBlurredTarget = null;
    if (!dock || typeof dock.addEventListener !== "function") return;
    boundDock = dock;
    var events = ["pointerdown", "focusin", "keydown", "input"];
    for (var i = 0; i < events.length; i++) {
      try { dock.addEventListener(events[i], onUserActivity, { capture: true, passive: true }); res.add("listeners", 1); } catch (e) { }
    }
    try { dock.addEventListener("pointerenter", onDockEnter, { passive: true }); res.add("listeners", 1); } catch (e) { }
    try { dock.addEventListener("pointermove", onDockMove, { passive: true }); res.add("listeners", 1); } catch (e) { }
    try { dock.addEventListener("pointerleave", onDockLeave, { passive: true }); res.add("listeners", 1); } catch (e) { }
  }

  function emitFirstFrame() {
    if (firstFrameSent || disposed) return;
    firstFrameSent = true;
    if (phase === "mounting") sendStatus("running");
    send("firstFrame", { t: nowMs() });
  }

  function readDocHidden() {
    try { return (document.visibilityState || "visible") !== "visible"; } catch (e) { return false; }
  }

  /* 隐藏暂停（IF-R2.0 §5）：第一句原子标记 paused＋换代际令牌，先于几何／工作区 gate／
   * 强制绘制／异步初始化。撤 rAF（stopLoop 连 wakeTimer）、延迟空闲（idleTimer）与 5s 轮询
   * ＋RO/MO（disarmScanTimers）；visibilitychange／blur／focus 恢复监听保留——轮询与恢复
   * 监听分离，不 stopObservers（那会导致无法恢复）。幂等：重复 hidden 事件不重复换代。 */
  function pauseForHidden() {
    if (hiddenPaused) return;
    hiddenPaused = true;
    hiddenEpoch++;
    lastReason = "hidden";
    stopLoop();
    clearIdleTimer();
    disarmScanTimers();
  }

  /* 恢复（docs/theme-packages.md §8.3）：回前台无论 elapsed 是否满 idleMs，thawing／frozen
   * 都经唯一一次同步 syncScene 立即恢复 startLoop；visibleEpoch/resumeSyncEpoch 合并
   * visibilitychange＋focus 双事件的重复恢复请求。 */
  function resumeFromHidden() {
    if (disposed || !hiddenPaused) return;
    hiddenPaused = false;
    hiddenEpoch++;
    visibleEpoch++;
    armScanTimers();
    syncScene(false);
    resumeSyncEpoch = visibleEpoch;
  }

  function syncScene(forceFrame) {
    if (disposed || !hostLayer || !frostLayer) return;
    if (hostLayer.hasAttribute && hostLayer.hasAttribute("data-zu-theme-released")) { stopLoop(); return; }
    /* hidden 先短路 document.visibilityState 再做任何 DOM 查询（02-S2）：页面隐藏时 gate 与
     * composer 两轮 querySelectorAll／getBoundingClientRect 全部跳过；暂停收敛到
     * pauseForHidden（清轮询与延迟空闲，保冰只停帧）。 */
    if (firstFrameSent) {
      if (readDocHidden()) { pauseForHidden(); return; }
      if (hiddenPaused) { resumeFromHidden(); return; }  /* 陈旧暂停对账：文档已可见，走恢复链 */
    }
    wakes.layout++;  /* 强制布局读写：下面 gate＋composer 两轮 rect/computed 读取按一次同步计 */
    var gate = zuThemeReadWorkspaceGate(document, window, env.mobile === true, env.busy);
    var ignoreCover = !firstFrameSent || trial;
    if (gate.verified && ignoreCover) { gate.covered = false; gate.modal = false; }

    if (!gate.verified) { lastReason = "unverified_view"; thaw("gate"); return; }
    if (gate.hidden && firstFrameSent) {
      /* 宿主事件报隐藏（遮挡/最小化而 visibilityState 未变）：停循环保冰＋撤延迟空闲；
       * 5s 自愈轮询保留（visibilitychange/focus 恢复链对 gate.hidden 不触发）。 */
      lastReason = "hidden";
      stopLoop();
      clearIdleTimer();
      return;
    }
    if (gate.external === "possible_conflict" || gate.external === "unknown") { lastReason = "external_owner"; thaw("gate"); return; }
    lastAppearance = gate.appearance;

    var comp = zuFrostRinkFindComposer(document, window);
    if (!comp) { lastReason = "no_surface"; lastCompRect = null; thaw("gate"); return; }
    lastCompRect = comp.rect;
    bindDock(comp.shell || comp.dock);

    /* Ensure layer stays attached unless Core explicitly released it (#33) */
    if (!hostLayer.isConnected && !hostLayer.hasAttribute("data-zu-theme-released") && comp.root && comp.root.parentElement) {
      try { comp.root.parentElement.appendChild(hostLayer); } catch (e) { }
    }

    var geom = frostLayer.update(comp.rect, comp.radii, settings, lastAppearance);
    if (geom.borderRadius !== undefined) lastBorderRadius = geom.borderRadius;
    if (geom.cornerExp !== undefined) lastCornerExp = geom.cornerExp;
    ensureSceneEngine(geom.width, geom.height);
    /* 稳态冻结期随低频自愈顺带查一次交接落点（每 ≤5s 一次，非每帧） */
    if (frozen && freezeProgress >= 1 && !wipeActive) refreshTransferReady();

    /* Trial or pre-firstFrame: render one frame immediately so 8s trial always passes (#30) */
    if (!firstFrameSent || forceFrame) {
      if (!firstFrameSent || trial) freezeProgress = 1;
      if (drawOneFrame(0.016)) emitFirstFrame();   /* 首帧只认真正画出来的一帧（拿不到 2d 上下文就不报首帧） */
      if (trial) { frostLayer.setFrozen(true); return; }
    }

    if (suspended || gate.covered || gate.modal) {
      lastReason = suspended ? "lease_busy" : "covered";
      thaw("covered");
      return;
    }
    if (settings.onlyWhenEmpty && !zuFrostRinkIsComposerEmpty(comp.dock)) {
      lastReason = "non_empty";
      thaw("non_empty");
      return;
    }

    /* Resume interrupted thaw/freeze loop right after returning from background hidden */
    if (thawing && !loopAlive) {
      startLoop();
      return;
    }
    var idleMs = Math.max(1, Number(settings.idleSeconds) || 30) * 1000;
    var elapsed = nowMs() - lastActivityAt;
    if (elapsed >= idleMs) {
      lastReason = null;
      if (!frozen) {
        if (playlistActive() && !playlistEntries().length) {
          /* 空选/全部失效（含 mount 首次起播）：拒绝起播并给恢复出口——用户修正槽位后
           * settings 消息重入本函数即恢复；诊断 sceneReason=playlist_empty 供面板显示 */
          sceneReason = "playlist_empty";
          stopLoop();
        } else {
          if (freezeCycles > 0) {
            bumpSceneRound(activeSceneKey);  /* 同场新一轮：round++ 换种 */
            currentSeed = playlistActive() ? zuFrSeedFor(sessionSeed, activeSceneKey, sceneRoundOf(activeSceneKey)) : freshSeed();
            if (frostLayer && typeof frostLayer.reseed === "function") frostLayer.reseed(currentSeed);
            releaseStandIn();  /* 新一轮：旧引擎替身随引擎释放（同一场景不报 transferClosed） */
            disposeSceneEngine();  /* 旧局场景对象 dispose（A06 联调项） */
          }
          freezeCycles++;
          if (settings.scene === "random" || playlistActive()) {
            /* random／播放列表重新挑场：ensureSceneEngine 的 want 恒等于 activeSceneKey，
             * 只改标签不会换引擎——这里显式换场（旧引擎 dispose＋标签对齐），首段 tenure 不再错位。 */
            var nextPick = pickSceneKey(playlistActive() ? activeSceneKey : undefined);
            if (nextPick && nextPick !== activeSceneKey) {
              closeTransfer();       /* 换场：撤替身并报 transferClosed */
              disposeSceneEngine();  /* 旧场释放 */
              activeSceneKey = nextPick;
              bumpSceneRound(nextPick);
              currentSeed = playlistActive() ? zuFrSeedFor(sessionSeed, nextPick, sceneRoundOf(nextPick)) : freshSeed();
              sceneElapsed = 0;
            }
          }
          ensureSceneEngine(geom.width, geom.height);
          thawing = false; thawProgress = 0; thawOrigin = null;
          wipeActive = false; wipeProgress = 0; wipeSwapped = false;
          hoverPt = null;
          freezeProgress = 0;
          frozen = true;
          setRinkPhase("freezing");  /* waiting→freezing 边沿（仅 live 实例发送） */
          if (typeof frostLayer.renderFrame === "function") { frostLayer.renderFrame(freezeProgress, 0, null); wakes.draw++; }
          frostLayer.setFrozen(true);
          drawOneFrame(0);
          recordStat("freezeCount");
          startLoop();
        }
      } else if (!loopAlive) {
        /* 停播中（队列全失效）不自愈重启循环；恢复走 settings 修正后的正常起播路径 */
        if (!(playlistActive() && !playlistEntries().length)) startLoop();
      }
    } else {
      if (frozen && !loopAlive && !(playlistActive() && !playlistEntries().length)) startLoop();
      lastReason = frozen ? null : "waiting_idle";
      if (!frozen) scheduleIdleCheck(idleMs - elapsed);  /* 等待空闲：精确 deadline，不轮询 */
    }
  }

  function scheduleIdleCheck(delayMs) {
    clearIdleTimer();
    if (disposed || hiddenPaused || frozen || trial || suspended) return;
    var wait = delayMs !== undefined ? Math.max(50, Math.round(delayMs)) : (Math.max(1, Number(settings.idleSeconds) || 30) * 1000);
    var epochAtArm = hiddenEpoch;   /* 换代令牌（IF-R2.0 §5）：挂账时刻的代际，回调时对账 */
    idleTimer = window.setTimeout(function () {
      idleTimer = null;
      if (hiddenPaused) return;  /* 硬门：隐藏期不得做任何场景工作 */
      if (epochAtArm !== hiddenEpoch) return;  /* 换代令牌对账：跨过隐藏／恢复周期的陈旧唤醒自弃 */
      syncScene(false);
    }, wait);
  }

  /* 恢复监听（visibilitychange／blur／focus）：mount 起常驻到 dispose，隐藏暂停不撤——
   * 这是「5s 轮询与恢复监听分离」的另一半（03 §3）。 */
  function bindRestoreListeners() {
    if (!docVisBound && typeof document.addEventListener === "function") {
      try { document.addEventListener("visibilitychange", onVisibilityChange, false); docVisBound = true; res.add("listeners", 1); } catch (e) { }
    }
    if (!winBlurBound && typeof window.addEventListener === "function") {
      try { window.addEventListener("blur", onWinBlur, false); winBlurBound = true; res.add("listeners", 1); } catch (e) { }
    }
    if (!winFocusBound && typeof window.addEventListener === "function") {
      try { window.addEventListener("focus", onWindowFocus, false); winFocusBound = true; res.add("listeners", 1); } catch (e) { }
    }
  }

  function unbindRestoreListeners() {
    if (docVisBound) { try { document.removeEventListener("visibilitychange", onVisibilityChange, false); } catch (e) { } docVisBound = false; res.add("listeners", -1); }
    if (winBlurBound) { try { window.removeEventListener("blur", onWinBlur, false); } catch (e) { } winBlurBound = false; res.add("listeners", -1); }
    if (winFocusBound) { try { window.removeEventListener("focus", onWindowFocus, false); } catch (e) { } winFocusBound = false; res.add("listeners", -1); }
  }

  /* 前台扫描面（RO/MO＋5s 低频自愈轮询）：隐藏暂停撤账、恢复重挂（armScanTimers 只在
   * 未暂停时挂账）。低频自愈（02-S2）事件唤醒优先，5s 一拍只兜底观察不到的 DOM 漂移。 */
  function armScanTimers() {
    if (hiddenPaused) return;
    if (typeof window.ResizeObserver === "function" && !ro) {
      try {
        ro = new window.ResizeObserver(function () { syncScene(false); });
        if (document.documentElement) ro.observe(document.documentElement);
        res.add("listeners", 1);
      } catch (e) { ro = null; }
    }
    if (typeof window.MutationObserver === "function" && !mo) {
      try {
        mo = new window.MutationObserver(function () { syncScene(false); });
        if (document.documentElement) mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
        res.add("listeners", 1);
      } catch (e) { mo = null; }
    }
    if (pollTimer === null) {
      pollTimer = window.setInterval(function () { if (!disposed && !hiddenPaused) syncScene(false); }, 5000);
      res.add("tickers", 1);
    }
  }

  function disarmScanTimers() {
    if (ro) { try { ro.disconnect(); } catch (e) { } ro = null; res.add("listeners", -1); }
    if (mo) { try { mo.disconnect(); } catch (e) { } mo = null; res.add("listeners", -1); }
    if (pollTimer !== null) { try { window.clearInterval(pollTimer); } catch (e) { } pollTimer = null; res.add("tickers", -1); }
  }

  function startObservers() {
    bindRestoreListeners();
    armScanTimers();
  }

  function stopObservers() {
    disarmScanTimers();
    unbindRestoreListeners();
  }

  function statusInfo() {
    var queueLen = playlistActive() ? playlistEntries().length : -1;
    return {
      requested: "frostrink",
      effective: frozen,
      status: disposed ? "disposed" : (frozen ? "ready" : "idle"),
      reason: lastReason,
      appearance: lastAppearance,
      reduceMotion: false,
      external: typeof zuThemeExternalState === "function" ? zuThemeExternalState(document, window) : "none",
      scene: activeSceneKey,
      playlistMode: settings.playlistMode,
      queue: queueLen,
      generation: generation,
      frames: framesDrawn,
      actors: sceneEngine ? sceneEngine.actorCount() : 0
    };
  }

  function onMount(msg) {
    if (frostLayer) return true;
    var layer = byRef(msg.layer, "data-zu-theme-instance");
    mode = msg.mode;
    if (mode !== "live" && mode !== "trial" && mode !== "ui") { sendFault("init_failed", "invalid mount mode"); return true; }
    trial = mode === "trial";
    if (!contract.validateSettings(msg.settings) || !msg.runtime ||
        ["adaptive", "balanced", "eco"].indexOf(msg.runtime.quality) < 0 || !Number.isSafeInteger(msg.generation)) {
      sendFault("init_failed", "invalid mount payload");
      return true;
    }
    settings = JSON.parse(JSON.stringify(msg.settings));
    runtime = { quality: msg.runtime.quality };
    if (msg.env && typeof msg.env === "object") {
      env.busy = !!msg.env.busy;
      env.mobile = !!msg.env.mobile;
      env.panelOpen = !!msg.env.panelOpen;
    }
    generation = msg.generation;
    hostLayer = layer;
    if (!hostLayer) { sendFault("init_failed", "missing layer"); return true; }
    hostLayer.setAttribute("data-zu-theme-layer", String(generation));
    sendStatus("mounting");
    frostLayer = zuFrostRinkCreateLayer({ document: document, window: window, layer: hostLayer, res: res });
    currentSeed = freshSeed();
    sessionSeed = currentSeed;  /* 播放列表种子基座（会话级；seed＝hash(sessionSeed,sceneId,round)） */
    playlistDraws = 0; shuffleQueue = []; shuffleLast = null; queuedNext = false;
    weatherTarget = { scene: "clear", wind: 0, light: "neutral" }; weatherWind = 0;
    if (typeof frostLayer.reseed === "function") frostLayer.reseed(currentSeed);
    activeSceneKey = pickSceneKey() || activeSceneKey;
    lastActivityAt = nowMs();
    startObservers();
    syncScene(true);
    return true;
  }

  function onUi(msg) {
    if (msg.open === false) {
      if (ui) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
      return true;
    }
    var slot = byRef(msg.slot, "data-zu-theme-slot");
    if (!slot) return true;
    if (ui && uiSlot !== slot) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
    if (!ui) {
      uiSlot = slot;
      ui = zuFrostRinkCreateSettingsUi({
        slot: slot, post: send, contract: contract, L: L,
        statsClear: function () { send("statsClear", {}); },
        status: statusInfo,
        /* 「立即下一场」（IF-v2 §J / 05-RINK）：设置页按钮直达宿主切场事务（用户触发优先）；
         * 若 Core 把 ui 开在非 live 实例上，requestNextScene 按状态自守为 no-op */
        onNextScene: function () { return requestNextScene(true); }
      });
    }
    ui.open({ settings: msg.settings, runtime: msg.runtime, stats: msg.stats });
    return true;
  }

  function handle(data) {
    if (disposed || !data || typeof data !== "object" || Array.isArray(data)) return false;
    if (data.__raxTheme !== nonce || data.dir !== "host" || data.instance !== instanceId) return false;
    data = Object.assign({}, data);
    switch (data.type) {
      case "hello": send("ready", { hostApi: 1, version: version, caps: { diag: 1, link: 1, weather: 1 } }); return true;
      case "mount": return onMount(data);
      case "env":
        if (data.busy !== undefined) env.busy = !!data.busy;
        if (data.mobile !== undefined) env.mobile = !!data.mobile;
        if (data.panelOpen !== undefined) env.panelOpen = !!data.panelOpen;
        syncScene(false);
        return true;
      case "invalidate": syncScene(false); return true;
      case "promote":
        trial = false;
        mode = "live";
        frozen = false; thawing = false; thawProgress = 0; freezeProgress = 0; thawOrigin = null;
        if (frostLayer) {
          if (typeof frostLayer.renderFrame === "function") { frostLayer.renderFrame(0, 0, null); wakes.draw++; }
          frostLayer.setFrozen(false);
        }
        closeTransfer();
        setRinkPhase("waiting");
        lastActivityAt = nowMs();
        sendStatus("running");
        syncScene(false);
        return true;
      case "settings":
        if (contract.validateSettings(data.settings)) {
          settings = JSON.parse(JSON.stringify(data.settings));
          if (data.runtime && ["adaptive", "balanced", "eco"].indexOf(data.runtime.quality) >= 0) runtime = { quality: data.runtime.quality };
          /* 播放列表草稿变更：洗牌轮作废（失效 id 出队由 pick 自愈，这里直接重规划），
           * 未执行的用户「下一场」一并取消——当前局绝不因此重建（ensureSceneEngine want 不变） */
          shuffleQueue = []; shuffleLast = null; queuedNext = false;
          syncScene(frozen);
        }
        return true;
      case "suspend": suspended = true; thaw("suspend"); sendStatus("suspended"); return true;
      case "resume": suspended = false; sendStatus("running"); syncScene(false); return true;
      case "ui": return onUi(data);
      case "statsView":
        if (data.stats && data.stats.total && typeof data.stats.total.goalsScored === "number") totalGoals = data.stats.total.goalsScored;
        if (ui && data.stats && typeof data.stats === "object" && typeof ui.stats === "function") ui.stats(data.stats);
        return true;
      case "dispose": dispose("host"); return true;
      case "link": return onLink(data);
      default: unknownMessages++; return false;
    }
  }

  /* ---- 冬日联动入站（IF-v1.1 §B ＋ IF-v2 §I）：Core→包 link，载荷键集精确校验（信封 4 键
   * ＋载荷键），generation 必须等于 mount generation、seq 按来源单调、trial 不收（丢弃计数）。
   * frostrink 是 rinkPhase 源方不消费该 kind；消费 buddyTransfer 的
   * transferPrepare／transferCommit／transferAbort（source=snowtale）与天气源
   * snowtale 的 weatherSummary（scene/wind/light 枚举校验，只存目标值、本地平滑）。 ---- */
  function onLink(data) {
    /* 载荷键集精确校验（IF-v1.1 §B：信封 4 键＋载荷键，异名/多键/少键整帧丢弃） */
    var kind = data.kind;
    /* 隐藏期交接硬停（03 §3）：不发起（出站全停）也不推进——入站 transfer 帧（buddyTransfer
     * 握手）整帧丢弃并发方按 2000ms 超时自 abort；恢复后 seq 未消费、协议照常。weatherSummary
     * 是纯状态存目标值（零定时器零出站），不属唤醒面，照常消费。丢弃并入 dropped 计数。 */
    if (hiddenPaused && kind !== "weatherSummary") { unknownMessages++; return true; }
    var wantKeys = kind === "transferAbort"
      ? ["__raxTheme", "dir", "instance", "type", "version", "generation", "seq", "source", "kind", "token", "reason"]
      : (kind === "transferPrepare" || kind === "transferCommit")
        ? ["__raxTheme", "dir", "instance", "type", "version", "generation", "seq", "source", "kind", "token"]
        : kind === "weatherSummary"
          ? ["__raxTheme", "dir", "instance", "type", "version", "generation", "seq", "source", "kind", "scene", "wind", "light"]
          : null;
    var shapeOk = wantKeys !== null && Object.keys(data).length === wantKeys.length;
    if (shapeOk) {
      for (var i = 0; i < wantKeys.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(data, wantKeys[i])) { shapeOk = false; break; }
      }
    }
    if (!shapeOk ||
        mode !== "live" || trial || data.generation !== generation ||
        data.version !== 1 || data.source !== "snowtale") {
      unknownMessages++;
      return true;
    }
    var lastSeq = Object.prototype.hasOwnProperty.call(linkInSeq, data.source) ? linkInSeq[data.source] : 0;
    if (!Number.isSafeInteger(data.seq) || data.seq <= lastSeq) { unknownMessages++; return true; }
    if (kind === "weatherSummary") {
      /* 天气枚举/范围校验（IF-v2 §I）；非法值不消费 seq（帧丢弃计数） */
      if (ZU_FR_WX_SCENES.indexOf(data.scene) < 0 || ZU_FR_WX_LIGHTS.indexOf(data.light) < 0 ||
          typeof data.wind !== "number" || !Number.isFinite(data.wind) || data.wind < -1 || data.wind > 1) {
        unknownMessages++;
        return true;
      }
      linkInSeq[data.source] = data.seq;
      weatherTarget = { scene: data.scene, wind: data.wind, light: data.light };
      return true;
    }
    if (typeof data.token !== "string" || !data.token || data.token.length > 64) { unknownMessages++; return true; }
    linkInSeq[data.source] = data.seq;
    if (kind === "transferPrepare") onTransferPrepare(data.token);
    else if (kind === "transferCommit") onTransferCommit(data.token);
    else onTransferAbort(data.token);
    return true;
  }

  function onMessage(event) {
    try {
      if (!event || event.source !== window) return;
      var data = event.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      handle(data);
    } catch (e) { sendStatus("degraded", "handler_error"); }
  }

  function dispose() {
    if (disposed) return;
    closeTransfer();  /* 销毁先撤交接并报 transferClosed（须在 disposed 置位前发出） */
    disposed = true;
    phase = "disposed";
    frozen = false; thawing = false; freezeProgress = 0; thawProgress = 0; thawOrigin = null;
    wipeActive = false; wipeProgress = 0; wipeSwapped = false; hoverPt = null;
    queuedNext = false; shuffleQueue = [];  /* 销毁取消未执行切换（05-RINK 切场事务） */
    stopLoop();
    clearIdleTimer();
    stopObservers();
    unbindDock();
    lastBlurredTarget = null;
    if (ui) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
    if (frostLayer) { try { frostLayer.dispose(); } catch (e) { } frostLayer = null; }
    disposeSceneEngine(); hostLayer = null;   // 场景对象显式 dispose 后置空；体素场景与宿主图层随实例释放
    if (typeof zuFrVoxel === "object" && zuFrVoxel && typeof zuFrVoxel.clearScratch === "function") {
      try { zuFrVoxel.clearScratch(); } catch (e) { }
    }
    releaseDiagSlot();
    try { window.removeEventListener("message", onMessage); res.add("listeners", -1); } catch (e) { }
  }

  try {
    window.addEventListener("message", onMessage);
    res.add("listeners", 1);
  } catch (e) { sendFault("init_failed", "no window"); }

  /* 实例诊断（IF-v1 §3.1 v1.0.1 勘误）：同一隔离世界共享 window，登记表 window.__raxThemeDiags
   * 用 Object.create(null) 建（不存在才建，已有别人的键不动）、按 instance 键区分所有权。
   * 登记值优先是函数（与旧 themeId 键共用同一个 diag）：读取时现算——mode 取实例当前真实模式、
   * t 每次调用都是新的，frames/t 不会陈旧（资源页签相邻两拍可差分）；返回有界纯数据行
   * { instance, themeId, version, mode, t, ...快照字段 }，固定字段集保证数值有限、字符串 ≤ 64、
   * 总键 ≤ 32，不捕获 canvas／DOM／实例。 */
  try {
    var diag = function () {
      var counts = res.all();
      return {
        instance: instanceId,
        themeId: "frostrink",
        version: version,
        mode: mode,
        t: Date.now(),
        instances: disposed ? 0 : 1,
        tickers: counts.tickers || 0,
        listeners: counts.listeners || 0,
        textures: counts.textures || 0,
        canvases: counts.canvases || 0,
        audioContexts: counts.audioContexts || 0,
        phase: phase,
        scene: activeSceneKey,
        sceneBuilds: sceneBuilds,
        sceneElapsed: sceneElapsed,
        sceneReason: sceneReason || lastReason,
        frames: framesDrawn,
        lastSceneEvent: lastSceneEvent,
        appearance: lastAppearance,
        frozen: frozen,
        animPhase: thawing ? "thawing" : (frozen ? (freezeProgress >= 0.99 ? "frozen" : "freezing") : "waiting"),
        playlistMode: settings.playlistMode,
        playlistSlots: playlistActive() ? playlistEntries().length : -1,
        weather: weatherTarget.scene + "|" + weatherWind.toFixed(2) + "|" + weatherTarget.light,
        dropped: unknownMessages,
        generation: generation,
        /* 按实例唤醒实计（IF-R2.0 §4a，自激活起累计；读取时现算快照）：采集器对区间两端取差。
         * workerTicks/audio 恒 0＝本包无 Worker／无音频的可归属零，字段保留供统一差分。 */
        wakes: {
          scheduled: wakes.scheduled,
          fired: wakes.fired,
          draw: wakes.draw,
          layout: wakes.layout,
          workerTicks: wakes.workerTicks,
          audio: wakes.audio,
          ipc: wakes.ipc
        }
      };
    };
    diag.__zuInstance = instanceId;
    var reg = window.__raxThemeDiags;
    if (!reg || typeof reg !== "object") { reg = Object.create(null); window.__raxThemeDiags = reg; }
    window.__raxThemeDiags.frostrink = diag;   /* 旧 themeId 键继续写（旧消费者兼容） */
    window.__raxThemeDiags[instanceId] = diag; /* 新 instance 键：同一函数，按实例 id 现算 */
    window.__raxThemeDiag = diag;
    ZU_FR_LIVE_DIAGS[instanceId] = diag;
  } catch (e) { }
  /* 销毁注销：只删自己的 instance 键与自己的 themeId 键（按 __zuInstance 归属校验）；
   * themeId 键／单入口若仍指向自己的函数，让渡给本包仍在运行的其它实例；没有剩余则
   * themeId 键删除、单入口保留自己的函数——disposed 后返回零资源快照（既有契约保持）。 */
  function releaseDiagSlot() {
    delete ZU_FR_LIVE_DIAGS[instanceId];
    try {
      var heir = null;
      for (var key in ZU_FR_LIVE_DIAGS) {
        if (Object.prototype.hasOwnProperty.call(ZU_FR_LIVE_DIAGS, key)) { heir = ZU_FR_LIVE_DIAGS[key]; break; }
      }
      var reg = window.__raxThemeDiags;
      if (reg && typeof reg === "object") {
        if (reg[instanceId] && typeof reg[instanceId] === "function" && reg[instanceId].__zuInstance === instanceId) delete reg[instanceId];
        if (reg.frostrink && typeof reg.frostrink === "function" && reg.frostrink.__zuInstance === instanceId) {
          if (heir) reg.frostrink = heir;
          else delete reg.frostrink;
        }
      }
      if (heir && typeof window.__raxThemeDiag === "function" && window.__raxThemeDiag.__zuInstance === instanceId) {
        window.__raxThemeDiag = heir;
      }
    } catch (e) { }
  }

  return {
    handle: function (message) {
      try { return handle(message); } catch (e) { sendStatus("degraded", "handler_error"); return false; }
    },
    dispose: function () { dispose("api"); }
  };
}
