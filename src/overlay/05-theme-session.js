/* 05-theme-session.js —— 渲染端主题会话（§9.1–§9.3）。隔离世界桥（信封全等校验，未知类型
 * 丢弃并计数）、会话状态机（loading→ready→suspended；failed/degraded）、试用转正、统计准入
 * （只收活动实例）、负载/槽位让位与诊断。宿主几何不在 Core：网关内联进包，包自管重读。
 * SnowFX 4.1：env 附带 ai 快照（仅对 ready 版本 ≥1.3.0 的实例，速度 ≤4Hz 合并、3s 过期回归中性、
 * 风险只传枚举）与离散事件 type "event"（kind 白名单＋按类冷却＋单调 seq，只投 aiOk 实例）；
 * 数据源由 08 分片 updateLive 喂入（aiUpdate／themeEvent）。 */
 /* 没有实时统计可看时，按宿主会话快照的 control 判「在途」：prewarming／running、或 activeWorks 非空是在途；草稿与三种已结束
  * （completedSuccess／completedInterrupted／error——宿主 sessionPhaseSchema 没有 "idle"）是闲；拿不到 control 或不认识的阶段按忙。
  * 调用方与来由见 08 分片的 updateLive。 */
 function zuThemeControlBusy(control) {
   if (!control || typeof control !== "object") return true;
   /* 只有这四个阶段是闲；prewarming／running 与不认识的阶段都不在其中，一律按忙 */
   var quiet = control.phase === "draft" || control.phase === "completedSuccess" || control.phase === "completedInterrupted" || control.phase === "error";
   return !quiet || (Array.isArray(control.activeWorks) && control.activeWorks.length > 0);
 }
 function zuThemeWorkActive(panes) { if (!Array.isArray(panes) || !panes.length) return true; try { return panes.some((pane) => !pane || typeof pane.themeBusy !== "function" || pane.themeBusy() !== false); } catch (error) { return true; } } function zuThemeHexId(v) { return typeof v === "string" && /^[0-9a-f]{32}$/.test(v); } /* §9.2：instance／nonce 均为 32 位小写十六进制（与包 activate 断言、主进程 rid(16) 同宽；原 8 位校验把真机 trial 事件当坏载荷丢弃） */
 /* SnowFX 4.1（工作包裁决）：ai 快照与离散事件常量。速度上限 2000 tps 只是视觉钳制；速度合并广播最小间隔 250ms（≤4Hz）；
  * 3s 无新样本速度回归中性；庆祝（success）冷却 30s、错误 10s、输入脉冲 ≤5Hz。ai 只随「包在 ready 里回报的版本
  * ≥ ZU_THEME_AI_VER」下发（新 Core＋旧包＝旧契约）；风险只传归一化枚举（normal/warn/critical/unknown），
  * 阈值沿用条面五档表（≥90 critical、≥80 warn，07 分片 CTX_BANDS/QUOTA_BANDS 的 crit/high 边界）。 */
 var ZU_THEME_AI_VER = "1.3.0", ZU_THEME_AI_TPS_MAX = 2000, ZU_THEME_AI_GAP_MS = 250, ZU_THEME_AI_TTL_MS = 3000, ZU_THEME_SEQ_MAX = 9007199254740990;
 var ZU_THEME_EVENT_KINDS = ["success", "error", "retry", "inputPulse", "submitPulse"];
 var ZU_THEME_EVENT_COOLDOWN = { success: 30000, error: 10000, inputPulse: 200 };
 function zuThemeVerGe(v, min) { if (typeof v !== "string") return false; var a = v.split("."), b = String(min).split("."); if (a.length !== 3 || b.length !== 3) return false; for (var i = 0; i < 3; i++) { var x = /^\d+$/.test(a[i]) ? +a[i] : -1, y = +b[i]; if (x !== y) return x > y; } return true; }
 function zuThemeAiRisk(pct) { return typeof pct === "number" && isFinite(pct) && pct >= 0 ? (pct >= 90 ? "critical" : pct >= 80 ? "warn" : "normal") : "unknown"; } function zuThemeCreateSession(opts) { var client = opts.client, doc = opts.document, win = opts.window, generation = opts.generation; var on = typeof win.setTimeout === "function" ? function (fn, ms) { return win.setTimeout(fn, ms); } : opts.setTimeout || null; var off = typeof win.clearTimeout === "function" ? function (id) { win.clearTimeout(id); } : opts.clearTimeout || null; var dead = false, map = new Map(), liveId = null, lease = null, slotRetry = null, slotTries = 0, loading = null;   /* loading＝在途的 theme-load { themeId, lockDigest } */ var lastFault = null, done = new Set(), edit = null, watcher = null, drops = { badEnvelope: 0, unknownType: 0, badPayload: 0, postFailed: 0 }; var panelOpen = false, slotEl = null, envBusy = false, envTimer = null, unsubs = [], lastStats = null;
 /* SnowFX 4.1：ai 快照状态（速度样本带 3s 过期；相位提示与风险档是粘性的——没数据的 pane 不清别的 pane 的已知档）
  * 与离散事件账（seq 单调、按类冷却）。nowMs 经 opts.now 可注入（测试拨钟）。 */
 var aiTps = null, aiHint = null, aiCtx = "unknown", aiQuota = "unknown", aiJson = "";
 var aiTimer = null, aiExpire = null, aiSentAt = -ZU_THEME_AI_GAP_MS, evSeq = 0, evLast = {};
 var AI_TTL = typeof opts.aiTtlMs === "number" && isFinite(opts.aiTtlMs) && opts.aiTtlMs >= 1 ? opts.aiTtlMs : ZU_THEME_AI_TTL_MS;   /* 测试可拨快的过期常量 */
 function nowMs() { try { return typeof opts.now === "function" ? opts.now() : Date.now(); } catch (e) { return Date.now(); } } function current() { if (dead) return false; try { if (typeof MY_GEN === "number" && generation !== MY_GEN) return false; if (typeof stale === "function" && stale()) return false; if (typeof mobileMode !== "undefined" && mobileMode) return false; } catch (e) { return false; } return true; } var copy = zuThemeClone, isObj = zuThemePlainObject; function settingsFor(id, snap) { var v = snap && snap.settings ? snap.settings[id] : null; return copy(isObj(v) ? v : {}); } function runtimeFor(snap) { return copy(snap && isObj(snap.runtime) ? snap.runtime : { quality: "adaptive" }); } function envState() { return { busy: envBusy, mobile: typeof mobileMode !== "undefined" && mobileMode === true, panelOpen: panelOpen }; }
 /* SnowFX 4.1：ai 快照只在「该实例 ready 里回报的版本 ≥ 1.3.0」时附带（兼容矩阵：新 Core＋旧包＝旧契约三键；
  * mount 载荷保持旧契约——mount 先于 ready，版本还不可知，包侧 ai 缺失即中性）。 */
 function envStateFor(r) { var e = envState(); if (r && r.aiOk) e.ai = { version: 1, phase: !envBusy ? "idle" : aiHint || (aiTps !== null && aiTps > 0 ? "generating" : "unknown"), speedTps: aiTps, contextRisk: aiCtx, quotaRisk: aiQuota }; return e; }
 function aiCompose() { return JSON.stringify([!envBusy ? "idle" : aiHint || (aiTps !== null && aiTps > 0 ? "generating" : "unknown"), aiTps, aiCtx, aiQuota]); }
 /* 速度样本 ≤4Hz 合并广播：距上次 ≥250ms 立即发，否则排一个尾随定时器（同一时刻至多一个；busy/panel 变化
  * 仍走 workChanged/openSettings 自己的既有去抖，不经过这里）。样本没带来任何变化就不发。 */
 function aiPace() { if (dead) return; var next = aiCompose(); if (next === aiJson) return; aiJson = next; if (!on) { broadcastEnv(); return; } if (aiTimer !== null) return; var wait = aiSentAt + ZU_THEME_AI_GAP_MS - nowMs(); if (wait <= 0) { aiSentAt = nowMs(); broadcastEnv(); return; } aiTimer = on(function () { aiTimer = null; if (dead) return; aiSentAt = nowMs(); broadcastEnv(); }, wait); }
 /* 08 分片 updateLive 的喂入口：{ tps, phase, contextPct, quotaPct }。tps 有限数才收（钳到 0..2000，仅视觉钳制），
  * 3s 无新样本回归 null（过期定时器随样本重臂）；phase ∈ thinking/generating/tool 粘性更新（null 不清）；
  * 两个 pct 由 zuThemeAiRisk 归一为枚举，解析不出（null）保持原档不回退未知。不收任何文本/ID/数值明细。 */
 function aiUpdate(sample) {
   if (dead || !isObj(sample)) return;
   var t = sample.tps;
   if (typeof t === "number" && isFinite(t)) { aiTps = Math.max(0, Math.min(ZU_THEME_AI_TPS_MAX, t)); if (aiExpire !== null && off) { try { off(aiExpire); } catch (e) {} } if (on) aiExpire = on(function () { aiExpire = null; if (!dead && aiTps !== null) { aiTps = null; aiPace(); } }, AI_TTL); }
   var h = sample.phase;
   if (h === "thinking" || h === "generating" || h === "tool") aiHint = h;
   var rc = zuThemeAiRisk(sample.contextPct); if (rc !== "unknown") aiCtx = rc;
   var rq = zuThemeAiRisk(sample.quotaPct); if (rq !== "unknown") aiQuota = rq;
   aiPace();
 }
 /* 离散场景事件（→包 type "event"）：kind 白名单、按类冷却（success 30s／error 10s／inputPulse 5Hz）、
  * seq 全会话单调安全整数；只投给 aiOk 实例（旧包保持旧契约）。输入脉冲与限流横幅 Core 本轮不产源
  * （观察者要新增宿主 DOM 扫描，裁决不允许），kind 先行进入协议由包侧校验。 */
 function themeEvent(kind) {
   if (dead || ZU_THEME_EVENT_KINDS.indexOf(kind) < 0) return false;
   var t = nowMs(), cd = ZU_THEME_EVENT_COOLDOWN[kind] || 0;
   if (t - (evLast[kind] !== undefined ? evLast[kind] : -Infinity) < cd) return false;
   if (evSeq >= ZU_THEME_SEQ_MAX) return false;
   evSeq++;
   evLast[kind] = t;
   map.forEach(function (r) { if (r.aiOk) post(r, "event", { version: 1, generation: generation, seq: evSeq, kind: kind }); });
   return true;
 } function post(r, type, payload) { if (dead || !r) return; try { win.postMessage(Object.assign({ __raxTheme: r.nonce, dir: "host", instance: r.id, type: type }, payload || {}), "*"); } catch (e) { drops.postFailed++; } }  /* 跨世界取元素（勘误 2026-12-17）：DOM 节点过不了 postMessage 的结构化克隆——浏览器抛 DataCloneError，mount 根本到不了
    * 隔离世界（真机一点「应用」就 8 s init_failed）。两个世界共享同一份 DOM：Core 把实例 id 写在图层元素的
    * data-zu-theme-instance 上，mount 只传实例 id，包按信封里的 instance 查回同一个元素。设置槽（ui 消息）同理。 */
 function createLayer(mode, themeId, id) { var layer = doc.createElement("div"); layer.className = "zu-theme-layer"; layer.setAttribute("data-zu-theme-layer", String(generation)); layer.setAttribute("data-zu-theme-instance", id); layer.setAttribute("data-theme-mode", mode); layer.setAttribute("data-theme-id", themeId); layer.setAttribute("hidden", ""); layer.style.cssText = "position:fixed;inset:0;z-index:30;pointer-events:none";
 (doc.body || doc.documentElement).appendChild(layer); return layer; } function destroy(r, reason, notify) { if (!r || !map.has(r.id)) return; map.delete(r.id); if (r.operationId) done.delete(r.operationId); if (notify !== false) post(r, "dispose", { reason: reason }); if (r.layer && r.layer.remove) { try { r.layer.setAttribute("data-zu-theme-released", ""); r.layer.remove(); } catch (e) { } } r.layer = null; if (liveId === r.id) liveId = null; } function live() { return liveId !== null && map.get(liveId) || null; } /* 故障标记的起落要通知主题中心重绘：中心只在快照／进度事件时同步，回滚后的重新载入晚于快照广播，
    * 不通知的话错误行会一直挂着（2026-12-17 隔离宿主 #18）。 */
 function ping() { if (watcher) { try { watcher(); } catch (e) { } } } function bad() { drops.badPayload++; }
 function collect(mode, operationId) { var out = []; map.forEach(function (r) { if (r.mode === mode && (operationId === undefined || r.operationId === operationId)) out.push(r); }); return out; }
 function eachLive(fn) { collect("live").forEach(fn); } function eachTrial(fn, operationId) { collect("trial", operationId).forEach(fn); }
 function all() { var out = []; map.forEach(function (r) { out.push(r); }); return out; } function releaseSlot() { slotTries = 0; if (slotRetry !== null && off) { try { off(slotRetry); } catch (e) { } slotRetry = null; } if (lease && typeof zuThemeEnvRelease === "function") { try { zuThemeEnvRelease(lease); } catch (e) { } } lease = null; } function ensureSlot() { if (lease || typeof zuThemeEnvAcquire !== "function") return !!lease; var revoke = function (reason) { if (!lease) return; lease = null; eachLive(function (r) { post(r, "suspend", { reason: reason }); r.state = "suspended"; }); retrySlot(); }; try { lease = zuThemeEnvAcquire("theme", generation, revoke); } catch (e) { lease = null; } if (lease && lease.ok) { lease = lease.token; slotTries = 0; return true; } lease = null;   /* 未借到的回执不留在变量里 */ retrySlot(); return false; } function retrySlot() {
 /* 前景槽位暂被占用时的有界重试：快速档 12 次后转 5 秒慢档。 */
 if (slotRetry !== null || dead || !map.size || !on) return; slotTries++; slotRetry = on(function () { slotRetry = null; if (dead || lease || !map.size) return; if (ensureSlot()) eachLive(function (r) { if (r.state === "suspended") { r.state = "ready"; post(r, "resume", {}); } }); }, slotTries > 12 ? 5000 : 250); } function reveal(r) { if (r.layer && r.layer.hasAttribute && r.layer.hasAttribute("hidden")) { try { r.layer.removeAttribute("hidden"); } catch (e) { } } ensureSlot(); } function startInstance(spec) { if (!zuThemeHexId(spec.id) || !zuThemeHexId(spec.nonce)) { fail(spec.themeId, "init_failed"); return; } if (map.has(spec.id)) return; var snap = client.snapshot(); var r = { id: spec.id, nonce: spec.nonce, themeId: spec.themeId, lockDigest: spec.lockDigest || null, version: spec.version || null, mode: spec.mode, state: "loading", layer: null, firstFrame: false, operationId: spec.operationId || null, token: spec.token || null, base: snap && snap.lock ? snap.lock.digest : null, sentSettings: "", sentRuntime: "" }; map.set(r.id, r); lastFault = null; ping(); if (r.mode === "live") liveId = r.id;   /* 新实例起跑即清旧故障：回滚后卡片不能再挂着「场景运行出错」（2026-12-17 隔离宿主 #18） */ var settings = r.mode === "trial" && isObj(spec.settings) ? copy(spec.settings) : settingsFor(r.themeId, snap); var runtime = r.mode === "trial" && isObj(spec.runtime) ? copy(spec.runtime) : runtimeFor(snap); r.sentSettings = JSON.stringify(settings); r.sentRuntime = JSON.stringify(runtime); r.layer = createLayer(r.mode, r.themeId, r.id); post(r, "hello", {});   /* 包收到 hello 才回 ready（20-scene-host）；随后再 mount */
 post(r, "mount", { mode: r.mode, layer: r.id, settings: settings, runtime: runtime, env: envState(), generation: generation }); } function fail(themeId, code) { lastFault = { themeId: themeId, code: String(code || "unknown") }; eachLive(function (r) { destroy(r, "failed"); }); eachTrial(function (r) { destroy(r, "failed"); }); releaseSlot(); } function syncInstance(r, snap) { var settings = settingsFor(r.themeId, snap), runtime = runtimeFor(snap); if (JSON.stringify(settings) !== r.sentSettings || JSON.stringify(runtime) !== r.sentRuntime) { r.sentSettings = JSON.stringify(settings); r.sentRuntime = JSON.stringify(runtime); post(r, "settings", { settings: settings, runtime: runtime }); } } function promote(r) { edit = null;   /* 转正＝新设置已提交：面板里的旧草稿不再回流覆盖 */ r.mode = "live"; if (r.layer) r.layer.setAttribute("data-theme-mode", "live"); liveId = r.id; eachLive(function (other) { if (other !== r) destroy(other, "superseded"); }); eachTrial(function (other) { if (other !== r) destroy(other, "superseded"); }, r.operationId); pruneDone(); post(r, "promote", {}); reveal(r); if (panelOpen) sendUi(r); }   /* 面板开着时把设置槽交给新实例：否则更新／重做完成后表单消失，重开面板才回来（2026-12-17 隔离宿主 #23） */ /* 操作已 done 而快照没有切到该主题（未转正）：试用实例收掉。只认 done——下载期的 progress
   * 事件不能把进行中的试用当成已终结，否则试用期间任何一次快照广播都会拆掉它。 */
 function pruneDone() { var victims = []; map.forEach(function (r) { if (r.mode === "trial" && r.operationId && done.has(r.operationId)) victims.push(r); }); victims.forEach(function (r) { destroy(r, "not_promoted"); if (r.operationId) done.delete(r.operationId);   /* 账目随试用实例一起清，不无界增长 */ }); } function applySnapshot() { if (dead || !current()) return; var snap = client.snapshot(); if (!zuThemeValidDoc(snap)) { stopAll("config_unavailable"); return; } var id = snap.activeThemeId; if (id !== "builtin.native" && typeof id !== "string") { stopAll("config_unavailable"); return; }
 /* 试用转正：快照的锁摘要等于试用锁才是提交成功——转正揭示，旧实例销毁（§9.1）。只比主题 id
     * 不行：更新／重下同一主题时，试用期间任何一次快照广播都会把未提交的试用当成已转正。 */
 var trial = null; map.forEach(function (r) { if (r.mode === "trial" && r.themeId === id && snap.lock && r.lockDigest === snap.lock.digest && (r.lockDigest !== r.base || done.has(r.operationId))) trial = r; }); if (trial) { promote(trial); syncInstance(trial, snap); return; } if (id === "builtin.native") { eachLive(function (r) { destroy(r, "native"); }); pruneDone(); lastFault = null;   /* 回到默认＝故障态结束：卡片不再挂「场景运行出错」 */ if (!map.size) releaseSlot(); return; } var active = live(); if (active && active.themeId === id) { syncInstance(active, snap); pruneDone(); return; } /* theme-load 在途去重（Theme Engine 3.1 R10）：同一把锁在载入时再来快照不重复发请求；回执晚到时若快照已换锁、或同主题已有
  * 实载实例（试用刚转正），不再挂第二个 live——主进程每条 theme-load 都新建一个隔离世界实例，两个 live＝两份 Pixi、两个 GL 上下文一直跑。 */
 if (loading && loading.themeId === id && snap.lock && loading.lockDigest === snap.lock.digest) { eachLive(function (r) { if (r.themeId !== id) destroy(r, "superseded"); }); return; }
 eachLive(function (r) { destroy(r, "superseded"); }); pruneDone(); if (!snap.lock || snap.lock.themeId !== id) { stopAll("integrity_failed"); return; }
 const want = snap.lock.digest;
 loading = { themeId: id, lockDigest: want };
 client.request("theme-load", { themeId: id, lang: client.lang(), tokens: client.tokens() }, function (result) {
 if (loading && loading.lockDigest === want && loading.themeId === id) loading = null;
 if (dead || !current()) return;
 var now = client.snapshot(), stale = !now || now.activeThemeId !== id || !now.lock || now.lock.digest !== want;
 /* 晚到的失败回执：快照已换走就不是这个主题的事了——不能把别的主题／默认主题下的实例拆掉、挂上它的错误行 */
 if (!result || !result.ok || !result.instance || !result.nonce) {
 /* 失败回执带了实例 id（主进程说：包已在隔离世界激活，但等待期间主题被卸载）：让那个实例自行销毁，不留孤儿 */
 if (result && zuThemeHexId(result.instance) && zuThemeHexId(result.nonce)) post({ id: result.instance, nonce: result.nonce }, "dispose", { reason: "stale_load" });
 if (!stale) fail(id, result && result.error || "init_failed"); return;
 }
 if (!now || now.activeThemeId !== id || !now.lock || now.lock.digest !== want || live()) { post({ id: result.instance, nonce: result.nonce }, "dispose", { reason: "stale_load" }); return; }   /* 与请求时的锁摘要比（回执里的摘要只是回显） */
 startInstance({ id: result.instance, nonce: result.nonce, themeId: id, lockDigest: result.lockDigest, version: result.version, mode: "live" });
 }); } function onFirstFrame(r) { if (r.firstFrame) return; r.firstFrame = true; r.state = "ready";
 /* 试用实例的首帧画在隐藏图层里：提交成功（快照切到试用主题）转正时才揭示。
     实载实例（回滚／重载后直接按 live 载入）首帧到达时面板可能正开着（回滚就是在面板里点的）：这时给新实例补发 ui，
     否则设置表单要重开面板才回来（2026-12-17 隔离宿主 #31，与转正路径的 #23 同一类）。 */
   if (r.mode !== "trial") { reveal(r); if (panelOpen) sendUi(r); } if (r.mode === "trial" && r.operationId) client.request("theme-ready", { operationId: r.operationId, token: r.token }, function () { }); } function onFault(r, frame) { var code = typeof frame.code === "string" && frame.code ? frame.code : "unknown"; lastFault = { themeId: r.themeId, code: code }; ping(); destroy(r, "fault"); if (!map.size) releaseSlot(); } function onStats(r, frame) { if (r.mode !== "live" || r.id !== liveId || !statistics) return; var delta = frame.delta; if (!isObj(delta)) { return bad(); } var keys = Object.keys(delta), i; if (keys.length < 1 || keys.length > 16) { return bad(); } for (i = 0; i < keys.length; i++) { if (!/^[a-z][A-Za-z0-9]{0,31}$/.test(keys[i]) || !Number.isSafeInteger(delta[keys[i]]) || delta[keys[i]] < 0) { return bad(); } } for (i = 0; i < keys.length; i++) { try { statistics.record(keys[i], delta[keys[i]]); } catch (e) { return bad(); } } } function onEdit(r, frame) { if (!isObj(frame.settings)) { return bad(); } var runtime = isObj(frame.runtime) && ["adaptive", "balanced", "eco"].indexOf(frame.runtime.quality) >= 0 ? { quality: frame.runtime.quality } : null;   /* runtime.quality 随草稿上送，Core 合并持久化 */
 edit = { themeId: r.themeId, settings: copy(frame.settings), runtime: runtime, valid: frame.valid === true }; }
 /* 包设置界面请求清空统计：经统计队列（先冲刷待存批次再清空，避免清空后旧批回灌），
   * 完成后回发一次 ui 回填新统计（§9.2 勘误）。 */
 function onStatsClear(r) { var done = function () { lastStats = null; sendUi(r); }; if (statistics && typeof statistics.query === "function") { try { statistics.query(true, function () { done(); }); return; } catch (e) { } } client.request("theme-stats-clear", { protocol: 1, confirmed: true }, done); } function onMessage(event) { if (dead || !current()) return;
 /* 信封校验（§9.2）：source 必须是本窗口，__raxTheme／dir／instance 全等；未知类型丢弃并计数。 */
 if (!event || event.source !== win) { drops.badEnvelope++; return; } var data = event.data; if (!isObj(data)) { drops.badEnvelope++; return; } var frame = Object.assign({}, data); if (frame.dir === "host") return; // 本窗口的 postMessage 也会派发回本世界：自己发出的 host 帧是回声，不计数
 var r = zuThemeHexId(frame.instance) ? map.get(frame.instance) : null; if (!r || frame.__raxTheme !== r.nonce || frame.dir !== "pkg") { drops.badEnvelope++; return; } switch (frame.type) { case "ready": if (!r.aiOk && zuThemeVerGe(frame.version, ZU_THEME_AI_VER)) { r.aiOk = true; broadcastEnv(); } break; case "status": if (frame.phase === "suspended") r.state = "suspended"; else if (frame.phase === "degraded") r.state = "degraded"; else if (frame.phase === "running" && r.state === "suspended") r.state = "ready"; break; case "firstFrame": onFirstFrame(r); break; case "fault": onFault(r, frame); break; case "stats": onStats(r, frame); break; case "edit": onEdit(r, frame); break; case "statsClear": onStatsClear(r); break; default: drops.unknownType++; break; } } function onEvent(evt) { if (dead || !current()) return; if (evt.type === "trial") { pruneDone(); if (!zuThemeHexId(evt.instance) || !zuThemeHexId(evt.nonce)) { return bad(); } startInstance({ id: evt.instance, nonce: evt.nonce, themeId: evt.themeId, lockDigest: evt.lockDigest, mode: "trial", operationId: evt.operationId, token: evt.token, settings: evt.settings, runtime: evt.runtime }); return; }
 /* progress：终态 failed|cancelled 立即销毁对应试用实例；done 等快照仲裁转正（进度展示在面板，这里不留账）。 */
 if (evt.stage === "done" && typeof evt.operationId === "string" && evt.operationId) { if (collect("trial", evt.operationId).length) done.add(evt.operationId);   /* 只给有试用实例的操作记账（预取／已是最新也推 done） */
   /* 同摘要重下（重新下载在用主题、内容未变）：提交不改文档，没有新快照可仲裁——操作 done 即提交成功，当场转正。
    * 试用期间同摘要的快照广播不构成转正依据（见 applySnapshot），否则试用一变成 live 就不再发 theme-ready（2026-12-17 隔离宿主 #22）。 */
   var snap = client.snapshot(); map.forEach(function (r) { if (r.mode === "trial" && r.operationId === evt.operationId && r.lockDigest === r.base && snap && snap.lock && snap.lock.digest === r.lockDigest) { promote(r); syncInstance(r, snap); } }); } if (evt.stage === "failed" || evt.stage === "cancelled") eachTrial(function (r) { destroy(r, "operation_" + evt.stage); }, evt.operationId); } function stopAll(reason) { all().forEach(function (r) { destroy(r, reason); }); releaseSlot(); } function broadcastEnv() { map.forEach(function (r) { post(r, "env", envStateFor(r)); }); } function workChanged(value) { if (dead) return; var next = typeof value === "boolean" ? value : zuThemeWorkActive(typeof instances === "undefined" ? null : instances); if (next === envBusy) return; envBusy = next; if (envTimer !== null || !on) return; envTimer = on(function () { envTimer = null; broadcastEnv(); }, 150); } function sendUi(r) { var snap = client.snapshot(); if (slotEl && typeof slotEl.setAttribute === "function") slotEl.setAttribute("data-zu-theme-slot", r.id);
 /* 表单必须立刻可见：统计往返主进程要一个取件节拍（聚焦 1 s／失焦 5 s）——让 ui 等它，开面板后槽位要空 1–5 s
     * （2026-12-17 隔离宿主截图 #25）。先带缓存统计发 ui，查到后发 statsView 只回填数字（包不重建表单、不冲掉在拖的草稿）。 */
 var payload = { slot: r.id, settings: settingsFor(r.themeId, snap), runtime: runtimeFor(snap), open: panelOpen, stats: lastStats || { today: {}, total: {} } }; post(r, "ui", payload);
 if (panelOpen && statistics && typeof statistics.query === "function") { try { statistics.query(false, function (view) { if (!view || !view.ok || !panelOpen) return; lastStats = { today: view.today || {}, total: view.total || {} }; post(r, "statsView", { stats: lastStats }); }); } catch (e) { } } } function openSettings(slot) { if (dead) return; slotEl = slot || null; panelOpen = slotEl !== null; broadcastEnv(); var active = live(); if (active && active.firstFrame) sendUi(active); } /* 面板关闭时由主题中心调用（设置表单在包里，草稿经 edit 消息流到这里；此前没有任何调用方——真机上拖了滑块关面板，配置原样不动）。
  * done 回执给中心显示保存失败（草稿仍留在会话里，下次关闭再试）。 */
 function applySettingsEdit(done) { if (!edit || !edit.valid || dead) return false; var snap = client.snapshot(); if (!snap || snap.activeThemeId !== edit.themeId) { edit = null; return false; } var settings = Object.assign({}, snap.settings); settings[edit.themeId] = edit.settings; var runtime = edit.runtime ? Object.assign({}, snap.runtime, edit.runtime) : snap.runtime; var themeId = edit.themeId, runtimeEdit = edit.runtime; client.request("theme-apply", { protocol: 1, expectedRevision: snap.revision, candidate: { activeThemeId: snap.activeThemeId, runtime: runtime, settings: settings } }, function (result) { if (!result || !result.ok) edit = { themeId: themeId, settings: settings[themeId], runtime: runtimeEdit, valid: true };// 失败保留草稿待重试
 if (done) done(result || UNAVAIL); }); edit = null; return true; } function status() { var active = live(), snap = null; try { snap = client.snapshot(); } catch (e) { }
 return { themeId: active ? active.themeId : (snap && snap.activeThemeId || "builtin.native"), lockDigest: active ? active.lockDigest : null,
  state: !active ? (lastFault ? "failed" : "idle") : active.state, instances: map.size ? all().map(function (r) { return { id: r.id, themeId: r.themeId, mode: r.mode, state: r.state }; }) : [],
  lastFault: lastFault && { themeId: lastFault.themeId, code: lastFault.code } }; } function dispose() { if (dead) return; dead = true; if (envTimer !== null && off) { try { off(envTimer); } catch (e) { } envTimer = null; } if (aiTimer !== null && off) { try { off(aiTimer); } catch (e) { } aiTimer = null; } if (aiExpire !== null && off) { try { off(aiExpire); } catch (e) { } aiExpire = null; } unsubs.forEach(function (u) { try { u(); } catch (e) { } }); unsubs = [];
 /* 热重载（T08）：解绑桥监听、拆图层、释放槽位；不向实例世界发消息（同窗新代即将接管）。未落盘的统计增量先冲刷。 */
 if (statistics && typeof statistics.flush === "function") { try { statistics.flush(); } catch (e) { } }
 if (win.__zusageThemeDevBounce === devBounce) delete win.__zusageThemeDevBounce;
 if (typeof win.removeEventListener === "function") { try { win.removeEventListener("message", onMessage); } catch (e) { } } all().forEach(function (r) { destroy(r, "dispose", false); }); releaseSlot(); } function devBounce() { if (dead || !current()) return; eachLive(function (r) { destroy(r, "superseded"); }); try { applySnapshot(); } catch (e) { } } try { win.__zusageThemeDevBounce = devBounce; } catch (e) { } try { win.addEventListener("message", onMessage); } catch (e) { /* 切片沙箱无 window 事件面时桥不可用 */ } unsubs.push(client.subscribe(function () { applySnapshot(); })); unsubs.push(client.onEvent(function (evt) { onEvent(evt); })); try { applySnapshot(); } catch (e) { /* initial snapshot failure waits for the next broadcast */ } var statistics = opts.statistics; if (!statistics && typeof zuThemeStatsQueue === "function") { try { statistics = zuThemeStatsQueue(client, opts.crypto || win.crypto, null, { setTimeout: on || function (fn) { fn(); }, clearTimeout: off || function () { } }); } catch (e) { statistics = null; } } /* 重试载入（Theme Engine 3.1 R2）：实载失败（瞬态：busy／不可用／回执超时）后给面板一个入口。只在「没有实载实例」时重新走一遍快照
  * 仲裁——同一把锁在载入时再来快照不重复发请求（applySnapshot 自带在途去重），有实载实例时什么都不做。 */
 function retry() { if (dead || !current() || live()) return false; try { applySnapshot(); } catch (e) { return false; } return true; }
 return { status: status, drops: function () { return Object.assign({}, drops); }, statistics: statistics, workChanged: workChanged, aiUpdate: aiUpdate, themeEvent: themeEvent, openSettings: openSettings, closeSettings: function () { openSettings(null); }, applySettingsEdit: applySettingsEdit, watch: function (fn) { watcher = fn || null; }, retry: retry, dispose: dispose }; }
