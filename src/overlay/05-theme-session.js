/* 05-theme-session.js —— 渲染端主题会话（§9.1–§9.3）。隔离世界桥（信封全等校验，未知类型
 * 丢弃并计数）、会话状态机（loading→ready→suspended；failed/degraded）、试用转正、统计准入
 * （只收活动实例）、负载/槽位让位与诊断。宿主几何不在 Core：网关内联进包，包自管重读。
 * SnowFX 4.1：env 附带 ai 快照（仅对协商出 caps.ai 的实例，速度 ≤4Hz 合并、3s 过期回归中性、
 * 风险只传枚举）与离散事件 type "event"（kind 白名单＋按类冷却＋单调 seq，只投 caps.events 的 live 实例）；
 * 数据源由 08 分片 updateLive 喂入（aiUpdate／themeEvent）。
 * Theme 2.1（IF-v1 §2）：ready 能力协商——精确字段验证＋ZU_THEME_CAPS 逐键授权（caps 缺失的旧包仅
 * snowtale ≥1.3.0 保持旧 {ai,events}）；重复 ready 幂等；首次协商成功回放一次 env；status().instances[]
 * 带 caps（布尔六键，ZU_THEME_CAPS 全键）与 version。
 * Theme 2.1 W2（IF-v1.1 §A／§B／§C）：能力表追加 link／policy（加法）；linkReport 整帧校验（trial 丢弃、
 * seq 按来源单调、≤4Hz 只冻 rinkPhase——transfer 握手豁免、键集精确、drops.linkDrops）与
 * rinkPhase／buddyTransfer 仲裁（frostrink 是冰面唯一状态源、只在边沿广播、每步超时 2000ms、
 * Core→包 transfer 帧带 source、abort 先接收方后源方、一次性 token、偏好关即撤）。IF-v2 §I：能力表
 * 追加 weather:1——SnowTale 是 weatherSummary 唯一源（2Hz 独立门、三元元器件去重、晚加入回放快照、
 * 来源离场／挂起／降级发 clear 撤偏移）。policy
 * 静态分配（隐藏／失焦／忙＋低电量＋五档，只在变化时发，zuThemePolicyPref 接入点＋storage 多窗口同步；
 * 压力自适应无可靠全局耗时来源不启用）。
 * Theme 2.1 R2（IF-R2.0 §4b／§5，A05）：文档隐藏硬停——首次进入隐藏第一句原子标记 paused＋换代际令牌
 * （pauseEpoch），先于任何缓存/gate 工作与异步初始化；撤销可撤销定时器（aiTimer/envTimer/slotRetry/
 * xferTimer/统计去抖与统计在途看门狗），保留恢复/销毁必需的监听与帧（hello/mount/suspend/resume/promote/dispose）。
 * Theme 2.1 R2 W3（FIXCORE）：恢复链末尾对「面板仍开＋活动实例已有 firstFrame＋槽位仍在文档」恰补一帧 ui
 * （R2-C：包侧表单可能已被隐藏期处理清掉；勘误 #31 同类，恢复必需帧单列账）。
 * 隐藏期装饰帧（env/event/link/policy/settings/ui/statsView）不投递、只更新缓存；AI TTL 改「到期时间」
 * 记录（aiExpireAt）不续排定时器，恢复按到期时间一次回中性；在途 buddyTransfer 隐藏即 abort（wire
 * disabled）并闩住；retrySlot 隐藏期不排；电池/用户档/忙闲的 policy 变化缓存、恢复合并一次（每实例
 * 至多一次 env＋一次 policy）。status() 新增 wakes{scheduled,fired,draw,layout,workerTicks,audio,ipc}
 * 与 paused（§4b）。 */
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
 /* Theme 2.1（IF §2.1–§2.2）：Core 已知能力版本表——包在 ready 里可选声明 caps:{ai?,events?,diag?,link?,policy?,weather?}，
  * 值＝该能力的协议版本，等于登记版本才授予。IF-v1.1 §A：追加 link:1、policy:1（加法，不改既有键）；
  * IF-v2 §I：追加 weather:1（SnowTale 为源、FrostRink／Obsidian 为消费者）。 */
 var ZU_THEME_CAPS = { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 };
 /* Theme 2.1 W2（IF-v1.1 §B，含 v1.1.1 勘误）：link 联动常量——linkReport 速率 ≤4Hz（250ms 最小间隔）
  * 只冻 rinkPhase 边沿（IF §B.1「最多 4Hz」字面 scope）；buddyTransfer 的 report kind 是 token 门控的
  * 握手步骤（同一时刻至多一笔在途＋每步 2000ms 超时，天然有界）全部豁免限速。
  * buddyTransfer 每步超时 2000ms、phase 枚举、kind→来源 themeId（rinkPhase／transferReady／transferClosed／
  * transferPrepared 只出自 frostrink；transferAccepted／transferRejected／transferHidden 只出自 snowtale；
  * transferAbort 双方都可上报——v1.1.1 任一方主动中止；W2 只对接 penguins 场景）、token 32 位十六进制、
  * 拒绝／主动中止 reason 枚举、policy reason 平级优先序（hidden>battery>focus>user>busy，X20）。 */
 var ZU_LINK_GAP_MS = 250, ZU_XFER_STEP_MS = 2000, ZU_LINK_TOKEN_RE = /^[0-9a-f]{32}$/;
 var ZU_LINK_PHASES = { waiting: 1, freezing: 1, frozen: 1, thawing: 1 };
 var ZU_XFER_REJECT_REASONS = { no_idle: 1, dragging: 1, disabled: 1 };
 var ZU_XFER_ABORT_REASONS = { dragging: 1, scene_changed: 1, disabled: 1, no_buddy: 1, unsafe: 1 };
 /* Core 内部中止因由 → v1.1.1 勘误枚举：真包对 Core→包 abort 的 reason 同样按枚举严校（snowtale
  * ZU_LINK_FRAMES.transferAbort.check），内部名（timeout／dispose／suspend／scene／thawing／waiting／
  * link_off）不在枚举内会被整帧丢弃、双包都不做本地清理。映射只作线上值（包侧只用 token 驱动清理，
  * reason 仅诊断）：切场与解冻边沿＝冰面状态变化→scene_changed；偏好关／挂起／销毁＝一侧不可用→disabled；
  * 步进超时＝无法安全继续→unsafe。包→Core 主动中止报告的 reason 本已过枚举校验，原样转发不映射。 */
 var ZU_XFER_ABORT_WIRE = { scene: "scene_changed", thawing: "scene_changed", waiting: "scene_changed", link_off: "disabled", suspend: "disabled", dispose: "disabled", timeout: "unsafe" };
 var ZU_POLICY_MODES = { auto: 1, quality: 1, eco: 1, focus: 1, static: 1 };
 /* X20：battery 高于 focus——同为 2 档时低电量是更该让用户知道的原因（hidden 仍最严）。 */
 var ZU_POLICY_REASON_PREC = { hidden: 4, battery: 3, focus: 2, user: 1, busy: 0 };
 var ZU_LINK_BASE_KEYS = { __raxTheme: 1, dir: 1, instance: 1, type: 1, version: 1, generation: 1, seq: 1, kind: 1 };
 var ZU_LINK_KIND_KEYS = { rinkPhase: { phase: 1 }, transferReady: { scene: 1 }, transferClosed: { scene: 1 }, transferAccepted: { token: 1, species: 1 }, transferRejected: { token: 1, reason: 1 }, transferPrepared: { token: 1 }, transferHidden: { token: 1 }, transferAbort: { token: 1, reason: 1 }, weatherSummary: { scene: 1, wind: 1, light: 1 } };
 var ZU_LINK_KIND_SRC = { rinkPhase: ["frostrink"], transferReady: ["frostrink"], transferClosed: ["frostrink"], transferPrepared: ["frostrink"], transferAccepted: ["snowtale"], transferRejected: ["snowtale"], transferHidden: ["snowtale"], transferAbort: ["frostrink", "snowtale"], weatherSummary: ["snowtale"] };
 /* IF-v2 §I weatherSummary（SnowTale 为唯一源）：scene／light 枚举、wind ∈ −1..1 有限数、
  * 转发节流 2Hz（500ms 最小间隔，独立于 rinkPhase 的 4Hz 桶；buddyTransfer 仍全部豁免）。 */
 var ZU_WEATHER_SCENES = { first: 1, light: 1, heavy: 1, storm: 1, clear: 1, aurora: 1, holiday: 1 };
 var ZU_WEATHER_LIGHTS = { warm: 1, cool: 1, neutral: 1, aurora: 1, holiday: 1 };
 var ZU_WEATHER_GAP_MS = 500;
 /* 授权规则：caps 缺失（旧包）仅当 snowtale ≥1.3.0 授予 {ai,events}（兼容现网已审查的旧 SnowTale），其余旧包
  * 零能力（diag 走旧单入口回退）；caps 存在逐键判定——未知键／版本不符忽略并计 drops.unknownCap。
  * 返回 {ai,events,diag} 布尔表；drops 可省（直接单测授权矩阵时传入计数器）。 */
 function zuThemeNegotiateCaps(themeId, frame, drops) {
   var out = { ai: false, events: false, diag: false, link: false, policy: false, weather: false }, k;
   if (!frame || typeof frame !== "object") return out;
   if (zuThemePlainObject(frame.caps)) {
     for (k in frame.caps) {
       if (!Object.prototype.hasOwnProperty.call(frame.caps, k)) continue;
       if (ZU_THEME_CAPS[k] === frame.caps[k]) out[k] = true;
       else if (drops) drops.unknownCap++;
     }
   } else if (themeId === "snowtale" && zuThemeVerGe(frame.version, ZU_THEME_AI_VER)) { out.ai = out.events = true; }
   return out;
 }
 function zuThemeVerGe(v, min) { if (typeof v !== "string") return false; var a = v.split("."), b = String(min).split("."); if (a.length !== 3 || b.length !== 3) return false; for (var i = 0; i < 3; i++) { var x = /^\d+$/.test(a[i]) ? +a[i] : -1, y = +b[i]; if (x !== y) return x > y; } return true; }
 function zuThemeAiRisk(pct) { return typeof pct === "number" && isFinite(pct) && pct >= 0 ? (pct >= 90 ? "critical" : pct >= 80 ? "warn" : "normal") : "unknown"; } function zuThemeCreateSession(opts) { var client = opts.client, doc = opts.document, win = opts.window, generation = opts.generation; var on = typeof win.setTimeout === "function" ? function (fn, ms) { return win.setTimeout(fn, ms); } : opts.setTimeout || null; var off = typeof win.clearTimeout === "function" ? function (id) { win.clearTimeout(id); } : opts.clearTimeout || null; var dead = false, map = new Map(), liveIds = new Map(), lease = null, slotRetry = null, slotTries = 0, loading = new Map();   /* v3 多主题并存：liveIds/loading 按 themeId 建索引 */ var lastFaults = new Map(), done = new Set(), edit = null, editVer = 0, /* editVer＝草稿上下文版本：草稿被作废（还原／关面板／换主题／转正／主题锁不在时丢稿）与每次提交都推进；在途提交的失败回执据此判断该不该把草稿放回会话 */ watcher = null, drops = { badEnvelope: 0, unknownType: 0, badPayload: 0, postFailed: 0, unknownCap: 0, linkDrops: 0 }; var panelOpen = false, slotEl = null, settingsThemeId = null, envBusy = false, envTimer = null, unsubs = [], lastStats = null;
 /* SnowFX 4.1：ai 快照状态（速度样本带 3s 过期；相位提示与风险档是粘性的——没数据的 pane 不清别的 pane 的已知档）
  * 与离散事件账（seq 单调、按类冷却）。nowMs 经 opts.now 可注入（测试拨钟）。 */
 var aiTps = null, aiHint = null, aiCtx = "unknown", aiQuota = "unknown", aiJson = "";
 var aiTimer = null, aiExpire = null, aiSentAt = -ZU_THEME_AI_GAP_MS, evSeq = 0, evLast = {};
 var AI_TTL = typeof opts.aiTtlMs === "number" && isFinite(opts.aiTtlMs) && opts.aiTtlMs >= 1 ? opts.aiTtlMs : ZU_THEME_AI_TTL_MS;   /* 测试可拨快的过期常量 */
 /* Theme 2.1 W2（IF-v1.1 §B／§C）：link 仲裁与 policy 分配的会话内状态——rinkPhase 缓存（frostrink 唯一
  * 状态源，null＝无缓存）、Core→包 link／policy 帧按目标实例各自单调的 seq 表、linkReport 按来源的
  * seq／时限记账、在途 buddyTransfer（同一时刻至多一笔）与接收方就绪闩、policy 三元组（polDirty＝
  * 出现过变化才记 status().policy，变化前不污染旧契约 status 形状）。 */
 var rinkPhase = null, outSeq = new Map(), repSeq = new Map(), repAt = new Map(), xfer = null, xferTimer = null, recvArmed = false, recvId = null, recvScene = "penguins";
 /* IF-v2 §I：weatherSummary 缓存（SnowTale 唯一源；null＝无缓存）与每来源 2Hz 节流记账。 */
 var wxScene = null, wxWind = 0, wxLight = "neutral", wxAts = new Map();
 var polMode = "auto", polLevel = 0, polReason = "user", polDirty = false, linkPrev = null;
 /* Theme 2.1 R2（IF-R2.0 §4b／§5）：隐藏硬停状态——paused＝会话级硬停门；pauseEpoch＝换代际令牌
  * （隐藏/恢复沿各推进一次，标识当前生命周期代）；wakes＝Core 自发工作累计（scheduled/fired＝定时器
  * 登记/执行——含统计去抖与安全看门狗，ipc＝自发 postMessage 帧；draw/layout/workerTicks/audio 恒 0，
  * 缺键即契约破坏）；polSent＝已实际投递的 policy（隐藏期缓存变化，恢复合并一次）；envDirty＝隐藏期
  * env 状态变过（恢复合并一次）；aiExpireAt＝AI TTL 到期时间记录（隐藏期不续排定时器）。 */
 var paused = false, pauseEpoch = 0, envDirty = false, aiExpireAt = 0;
 var wakes = { scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: 0 };
 var polSent = { mode: null, level: -1, reason: null };
 function nowMs() { try { return typeof opts.now === "function" ? opts.now() : Date.now(); } catch (e) { return Date.now(); } }
 /* 定时器统一入口（IF-R2.0 §4b）：scheduled＝登记、fired＝执行，全经此处记账（统计去抖与安全看门狗
  * 同账——「去抖定时器与 TTL 续期计 scheduled/fired」）。调用点已各自保证 on 可用。 */
 function arm(fn, ms) { wakes.scheduled++; var id = on(function () { wakes.fired++; fn(); }, ms); return id === undefined ? null : id; } function current() { if (dead) return false; try { if (typeof MY_GEN === "number" && generation !== MY_GEN) return false; if (typeof stale === "function" && stale()) return false; if (typeof mobileMode !== "undefined" && mobileMode) return false; } catch (e) { return false; } return true; } var copy = zuThemeClone, isObj = zuThemePlainObject; function settingsFor(id, snap) { var v = snap && snap.settings ? snap.settings[id] : null; return copy(isObj(v) ? v : {}); } function runtimeFor(snap) { return copy(snap && isObj(snap.runtime) ? snap.runtime : { quality: "adaptive" }); } function envState() { return { busy: envBusy, mobile: typeof mobileMode !== "undefined" && mobileMode === true, panelOpen: panelOpen }; }
 /* SnowFX 4.1：ai 快照只在「该实例协商出 caps.ai」时附带（Theme 2.1：caps 声明或 legacy 规则 snowtale ≥1.3.0；
  * mount 载荷保持旧契约——mount 先于 ready，能力还不可知，包侧 ai 缺失即中性）。 */
 function envStateFor(r) { var e = envState(); if (r && r.aiOk) e.ai = { version: 1, phase: !envBusy ? "idle" : aiHint || (aiTps !== null && aiTps > 0 ? "generating" : "unknown"), speedTps: aiTps, contextRisk: aiCtx, quotaRisk: aiQuota }; return e; }
 function aiCompose() { return JSON.stringify([!envBusy ? "idle" : aiHint || (aiTps !== null && aiTps > 0 ? "generating" : "unknown"), aiTps, aiCtx, aiQuota]); }
 /* 速度样本 ≤4Hz 合并广播：距上次 ≥250ms 立即发，否则排一个尾随定时器（同一时刻至多一个；busy/panel 变化
  * 仍走 workChanged/openSettings 自己的既有去抖，不经过这里）。样本没带来任何变化就不发。 */
 function aiPace() { if (dead || paused) return;   /* 隐藏期 cache-only：不消耗 aiJson（恢复按缓存变化合并一次） */ var next = aiCompose(); if (next === aiJson) return; aiJson = next; if (!on) { broadcastEnv(); return; } if (aiTimer !== null) return; var wait = aiSentAt + ZU_THEME_AI_GAP_MS - nowMs(); if (wait <= 0) { aiSentAt = nowMs(); broadcastEnv(); return; } aiTimer = arm(function () { aiTimer = null; if (dead) return; aiSentAt = nowMs(); broadcastEnv(); }, wait); }
 /* 08 分片 updateLive 的喂入口：{ tps, phase, contextPct, quotaPct }。tps 有限数才收（钳到 0..2000，仅视觉钳制），
  * 3s 无新样本回归 null（过期定时器随样本重臂）；phase ∈ thinking/generating/tool 粘性更新（null 不清）；
  * 两个 pct 由 zuThemeAiRisk 归一为枚举，解析不出（null）保持原档不回退未知。不收任何文本/ID/数值明细。 */
 function aiUpdate(sample) {
   if (dead || !isObj(sample)) return;
   var t = sample.tps;
   /* 隐藏期：样本只进缓存，TTL 改「到期时间」记账、不续排定时器（IF-R2.0 §5）；恢复按到期时间裁决 */
   if (typeof t === "number" && isFinite(t)) { aiTps = Math.max(0, Math.min(ZU_THEME_AI_TPS_MAX, t)); if (paused) { aiExpireAt = nowMs() + AI_TTL; } else { if (aiExpire !== null && off) { try { off(aiExpire); } catch (e) {} } if (on) aiExpire = arm(function () { aiExpire = null; if (!dead && aiTps !== null) { aiTps = null; aiPace(); } }, AI_TTL); aiExpireAt = nowMs() + AI_TTL; } }
   var h = sample.phase;
   if (h === "thinking" || h === "generating" || h === "tool") aiHint = h;
   var rc = zuThemeAiRisk(sample.contextPct); if (rc !== "unknown") aiCtx = rc;
   var rq = zuThemeAiRisk(sample.quotaPct); if (rq !== "unknown") aiQuota = rq;
   aiPace();
 }
 /* 离散场景事件（→包 type "event"）：kind 白名单、按类冷却（success 30s／error 10s／inputPulse 5Hz）、
  * seq 全会话单调安全整数；只投给 caps.events 且 mode==="live" 的实例（Theme 2.1 IF §2.4 收紧：
  * trial 不收正式事件；旧包经 legacy 规则拿到 events 的照旧投递）。输入脉冲与限流横幅 Core 本轮不产源
  * （观察者要新增宿主 DOM 扫描，裁决不允许），kind 先行进入协议由包侧校验。 */
 function themeEvent(kind) {
   if (dead || ZU_THEME_EVENT_KINDS.indexOf(kind) < 0) return false;
   var t = nowMs(), cd = ZU_THEME_EVENT_COOLDOWN[kind] || 0;
   if (t - (evLast[kind] !== undefined ? evLast[kind] : -Infinity) < cd) return false;
   evLast[kind] = t;   /* 冷却记账照常（缓存） */
   if (paused) return false;   /* 隐藏不投装饰帧（IF-R2.0 §5）：seq 不消耗、事件不补投 */
   if (evSeq >= ZU_THEME_SEQ_MAX) return false;
   evSeq++;
   map.forEach(function (r) { if (r.caps && r.caps.events && r.mode === "live") post(r, "event", { version: 1, generation: generation, seq: evSeq, kind: kind }); });
   return true;
 }
 /* 隐藏硬停投递门（IF-R2.0 §5）：env/event/link/policy/settings/ui/statsView 是装饰帧，paused 一律不投
  * （转发口只更新缓存，恢复时合并）；hello/mount/suspend/resume/promote/dispose 属挂载与恢复/销毁必需帧
  * 仍投（revoke 回调的 eachLive post suspend 单列账计入 ipc，03 §1）。postForce 仅限一次性状态清理帧
  * （在途 transferAbort：投了包才清本地交接态，属恢复必需）。wakes.ipc＝自发 postMessage 帧累计。 */
 var ZU_PAUSED_DROP = { env: 1, event: 1, link: 1, policy: 1, settings: 1, ui: 1, statsView: 1 }, postForce = false;
 function post(r, type, payload) { if (dead || !r) return; if (paused && !postForce && ZU_PAUSED_DROP[type]) return; wakes.ipc++; try { win.postMessage(Object.assign({ __raxTheme: r.nonce, dir: "host", instance: r.id, type: type }, payload || {}), "*"); } catch (e) { drops.postFailed++; } }
 /* ===== Theme 2.1 W2（IF-v1.1 §B／§C）：link 联动仲裁与 policy 策略分配（A02 Core） =====
  * 偏好接入点：zuThemePolicyPref() 是顶层函数（A08 会定义；缺席按 { mode:"auto", link:true }）。
  * A08 在改配置后调 zuThemeSession.policyChanged()；window storage（zusage3.themePolicy／
  * zusage3.themeLink）同样触发重算（多窗口同步）。Core→包 link／policy 帧共用按目标实例单调的 seq。 */
 function zuThemePolicyRead() { try { if (typeof zuThemePolicyPref === "function") { var p = zuThemePolicyPref(); if (isObj(p)) return { mode: ZU_POLICY_MODES[p.mode] ? p.mode : "auto", link: p.link !== false }; } } catch (e) { } return { mode: "auto", link: true }; }
 function linkOn() { return zuThemePolicyRead().link !== false; }
 /* Core→包编号帧：seq 按目标实例各自单调（link／policy 共用一表，两型子序列仍单调），旧代防线同 generation。 */
 function numberedPost(r, type, extra) { if (dead || !r || !map.has(r.id)) return; var n = (outSeq.get(r.id) || 0) + 1; if (n > ZU_THEME_SEQ_MAX) return; outSeq.set(r.id, n); post(r, type, Object.assign({ version: 1, generation: generation, seq: n }, extra || {})); }
 function eachLinkConsumer(exceptId, fn) { map.forEach(function (o) { if (o.mode === "live" && o.caps && o.caps.link && o.id !== exceptId) fn(o); }); }
 function liveLinkOf(themeId) { var found = null; map.forEach(function (o) { if (!found && o.themeId === themeId && o.mode === "live" && o.caps && o.caps.link) found = o; }); return found; }
 /* rinkPhase（§B.1）：frostrink 是冰面唯一状态源；只在边沿广播给除来源外的 caps.link live（seq 重编号）。 */
 function rinkBroadcast(phase, exceptId) { eachLinkConsumer(exceptId, function (o) { numberedPost(o, "link", { source: "frostrink", kind: "rinkPhase", phase: phase }); }); }
 /* 撤相：仅在有缓存时向消费者发一次 waiting（waiting 是默认态，禁心跳）、清缓存、中止在途交接。 */
 function rinkReset(reason) { var had = rinkPhase !== null; rinkPhase = null; if (had) eachLinkConsumer(null, function (o) { numberedPost(o, "link", { source: "frostrink", kind: "rinkPhase", phase: "waiting" }); }); if (xfer) xferAbort(reason); }
 /* weatherSummary（IF-v2 §I）：SnowTale 唯一源、三元器件缓存；只在变化时向 caps.weather 的 live
  * 消费者（除来源）转发。撤销＝发一次中性元组（clear／0／neutral）并清缓存。 */
 function wxBroadcast(exceptId) { eachLinkConsumer(exceptId, function (o) { if (o.caps && o.caps.weather) numberedPost(o, "link", { source: "snowtale", kind: "weatherSummary", scene: wxScene, wind: wxWind, light: wxLight }); }); }
 function wxReset() { var had = wxScene !== null; wxScene = null; wxWind = 0; wxLight = "neutral"; if (had) eachLinkConsumer(null, function (o) { if (o.caps && o.caps.weather) numberedPost(o, "link", { source: "snowtale", kind: "weatherSummary", scene: "clear", wind: 0, light: "neutral" }); }); }
 /* 晚加入／恢复：caps.link 的 live 实例拿当前缓存相（≠waiting 才回放一次）；caps.weather 再回放
  * 当前天气快照一次（IF-v2 §I）。 */
 function linkLateJoin(r) { if (dead || !r || !r.caps || !r.caps.link || r.mode !== "live" || !linkOn()) return; if (rinkPhase !== null && rinkPhase !== "waiting") numberedPost(r, "link", { source: "frostrink", kind: "rinkPhase", phase: rinkPhase }); if (r.caps.weather && wxScene !== null) numberedPost(r, "link", { source: "snowtale", kind: "weatherSummary", scene: wxScene, wind: wxWind, light: wxLight }); }
 /* 交接方挂起／降级（status suspended／degraded）：其在途交接中止；frostrink 挂起或降级即按 IF §B.1
  * 撤销清单（销毁／降级／fault／热更／切会话）撤相 → 消费者收 waiting 并清缓存；snowtale（天气源）
  * 挂起或降级按 IF-v2 §I 撤天气偏移。 */
 function linkSuspend(r) { if (!r) return; if (xfer && (xfer.recvId === r.id || xfer.srcId === r.id)) xferAbort("suspend"); if (r.themeId === "frostrink" && r.mode === "live") rinkReset("suspend"); if (r.themeId === "snowtale" && r.mode === "live") wxReset(); }
 /* 实例离场（destroy 覆盖 fault／devBounce／换代）：清记账、在途 abort（在场对端收）、frostrink live 撤相、snowtale live 撤天气。 */
 function linkInstanceGone(r) { outSeq.delete(r.id); repSeq.delete(r.id); repAt.delete(r.id); wxAts.delete(r.id); if (xfer && (xfer.recvId === r.id || xfer.srcId === r.id)) xferAbort("dispose"); if (r.themeId === "frostrink" && r.mode === "live") rinkReset("dispose"); if (r.themeId === "snowtale" && r.mode === "live") wxReset(); }
 /* buddyTransfer（§B.2）：token 一次性（32 位十六进制）；每步 2000ms 超时；abort 先接收方（释放替身）
  * 后源方（企鹅回平台）；rejected／abort／终态都闩住——直到下一个 transferReady 才再发 offer（不重试风暴）；
  * 同一 token 的 commit／abort 幂等（xfer 清空后迟到帧全部无害）。 */
 function xferToken() { var b = new Uint8Array(16), i, c = null; try { c = opts.crypto || win.crypto; } catch (e) { } if (!c || typeof c.getRandomValues !== "function") c = null; if (c) { try { c.getRandomValues(b); } catch (e) { c = null; } } if (!c) for (i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256); var s = ""; for (i = 0; i < 16; i++) s += (b[i] | 0x100).toString(16).slice(1); return s; }
 function xferDisarm() { if (xferTimer !== null && off) { try { off(xferTimer); } catch (e) { } } xferTimer = null; }
 function xferArm() { xferDisarm(); if (!on) return; xferTimer = arm(function () { xferTimer = null; if (xfer) xferAbort("timeout"); }, ZU_XFER_STEP_MS); }
 function xferAbort(reason) { if (!xfer) return; var token = xfer.token, rcv = map.get(xfer.recvId), src = map.get(xfer.srcId), wire = ZU_XFER_ABORT_WIRE[reason] || "unsafe"; xferDisarm(); xfer = null; recvArmed = false; /* abort 带对端 source 与枚举内 reason（包侧精确键集与枚举双严校）：接收方（frostrink）收到的 source 是 snowtale，源方（snowtale）收到的 source 是 frostrink。abort 是一次性状态清理帧：隐藏期仍投（postForce），包侧据此清本地交接态 */ postForce = true; try { if (rcv) numberedPost(rcv, "link", { source: "snowtale", kind: "transferAbort", token: token, reason: wire }); if (src) numberedPost(src, "link", { source: "frostrink", kind: "transferAbort", token: token, reason: wire }); } finally { postForce = false; } }
 function xferOffer() { if (paused || xfer || !recvArmed || !linkOn()) return;   /* 隐藏期只闗 recvArmed，恢复后等下一个 transferReady（IF-R2.0 §5） */ var src = liveLinkOf("snowtale"), rcv = liveLinkOf("frostrink"); if (!src || !rcv || rcv.id !== recvId) return; xfer = { token: xferToken(), recvId: rcv.id, srcId: src.id, step: "offer" }; numberedPost(src, "link", { source: "frostrink", kind: "transferOffer", token: xfer.token, scene: recvScene }); xferArm(); }
 /* 校验通过后的仲裁分派：rinkPhase 边沿去重；weatherSummary 三元器件去重（变化才转发）；
  * transfer 按 token／step／身份推进（W2 只对接 penguins）。 */
 function linkDispatch(r, kind, frame) {
   if (kind === "rinkPhase") { var edge = rinkPhase !== frame.phase; rinkPhase = frame.phase; if (edge) rinkBroadcast(frame.phase, r.id); if (xfer && (frame.phase === "thawing" || frame.phase === "waiting")) xferAbort(frame.phase); return; }
   if (kind === "weatherSummary") { if (frame.scene === wxScene && frame.wind === wxWind && frame.light === wxLight) return; wxScene = frame.scene; wxWind = frame.wind; wxLight = frame.light; wxBroadcast(r.id); return; }
   if (kind === "transferReady") { recvArmed = true; recvId = r.id; recvScene = frame.scene; if (!xfer) xferOffer(); return; }
   if (kind === "transferClosed") { recvArmed = false; if (xfer && xfer.recvId === r.id) xferAbort("scene"); return; }
   if (kind === "transferAbort") {   /* v1.1.1 任一方主动中止：向另一方转发 abort 并结束该 token（幂等；已结束的 token 忽略）；转发帧带对端为 source */
     if (!xfer || xfer.token !== frame.token || (r.id !== xfer.recvId && r.id !== xfer.srcId)) return;
     var other = map.get(r.id === xfer.recvId ? xfer.srcId : xfer.recvId), otherSrc = r.id === xfer.recvId ? "frostrink" : "snowtale";
     xferDisarm(); xfer = null; recvArmed = false;
     if (other) numberedPost(other, "link", { source: otherSrc, kind: "transferAbort", token: frame.token, reason: frame.reason });
     return;
   }
   if (kind === "transferAccepted") { if (!xfer || xfer.step !== "offer" || xfer.token !== frame.token || r.id !== xfer.srcId) return; var rcv = map.get(xfer.recvId); if (!rcv) { xferAbort("dispose"); return; } xfer.step = "prepare"; numberedPost(rcv, "link", { source: "snowtale", kind: "transferPrepare", token: xfer.token }); xferArm(); return; }
   if (kind === "transferRejected") { if (!xfer || xfer.step !== "offer" || xfer.token !== frame.token || r.id !== xfer.srcId) return; xferDisarm(); xfer = null; recvArmed = false; return; }
   if (kind === "transferPrepared") { if (!xfer || xfer.step !== "prepare" || xfer.token !== frame.token || r.id !== xfer.recvId) return; var src = map.get(xfer.srcId); if (!src) { xferAbort("dispose"); return; } xfer.step = "hide"; numberedPost(src, "link", { source: "frostrink", kind: "transferHide", token: xfer.token }); xferArm(); return; }
   if (kind === "transferHidden") { if (!xfer || xfer.step !== "hide" || xfer.token !== frame.token || r.id !== xfer.srcId) return; var rcv2 = map.get(xfer.recvId), src2 = map.get(xfer.srcId); xferDisarm(); xfer = null; recvArmed = false; /* commit/done 带 source（发 SnowTale→"frostrink"，发 FrostRink→"snowtale"；两包精确键集必查） */ if (rcv2) numberedPost(rcv2, "link", { source: "snowtale", kind: "transferCommit", token: frame.token }); if (src2) numberedPost(src2, "link", { source: "frostrink", kind: "transferDone", token: frame.token }); return; }
 }
 /* linkReport（包→Core）整帧校验：live＋caps.link（trial 一律丢弃计数）、偏好关即弃、kind 白名单且来源
  * themeId 匹配、键集精确（信封 4＋公共 4＋该 kind 载荷键，多余键整帧丢弃）、version===1、
  * generation===会话代、seq 按来源严格递增（重复／倒退丢弃）、rinkPhase 每来源 ≤4Hz 与
  * weatherSummary 每来源 ≤2Hz（两桶独立；buddyTransfer 握手 kind 全部豁免）、载荷值在枚举内；
  * 全部拒绝共用 drops.linkDrops；被拒帧不消费 seq／时限记账。 */
 function onLinkReport(r, frame) {
   if (r.mode !== "live" || !r.caps || !r.caps.link || !linkOn()) { drops.linkDrops++; return; }
   var kind = frame.kind, keys = ZU_LINK_KIND_KEYS[kind], srcs = ZU_LINK_KIND_SRC[kind];
   if (!keys || !srcs || srcs.indexOf(r.themeId) < 0) { drops.linkDrops++; return; }
   var ek = Object.keys(frame), i, need = 8, p;
   for (p in keys) if (Object.prototype.hasOwnProperty.call(keys, p)) need++;
   if (ek.length !== need) { drops.linkDrops++; return; }
   for (i = 0; i < ek.length; i++) { if (!ZU_LINK_BASE_KEYS[ek[i]] && !keys[ek[i]]) { drops.linkDrops++; return; } }
   if (frame.version !== 1 || frame.generation !== generation || !Number.isSafeInteger(frame.seq)) { drops.linkDrops++; return; }
   var last = repSeq.get(r.id);
   if (last !== undefined && frame.seq <= last) { drops.linkDrops++; return; }
   var t = nowMs();
   if (kind === "rinkPhase") {   /* ≤4Hz 门只冻 rinkPhase（限速桶与 transfer 握手互不可见，accepted→prepared 零间隔合法） */
     var at = repAt.get(r.id);
     if (at !== undefined && t - at < ZU_LINK_GAP_MS) { drops.linkDrops++; return; }
   } else if (kind === "weatherSummary") {   /* 独立 2Hz 门（IF-v2 §I）：距该来源上次接受 ≥500ms；与 rinkPhase 桶互不共享 */
     var wat = wxAts.get(r.id);
     if (wat !== undefined && t - wat < ZU_WEATHER_GAP_MS) { drops.linkDrops++; return; }
   }
   if (kind === "rinkPhase") { if (!ZU_LINK_PHASES[frame.phase]) { drops.linkDrops++; return; } }
   else if (kind === "weatherSummary") { if (!ZU_WEATHER_SCENES[frame.scene] || !ZU_WEATHER_LIGHTS[frame.light] || typeof frame.wind !== "number" || !isFinite(frame.wind) || frame.wind < -1 || frame.wind > 1) { drops.linkDrops++; return; } }
   else if (kind === "transferReady" || kind === "transferClosed") { if (frame.scene !== "penguins") { drops.linkDrops++; return; } }
   else if (kind === "transferAccepted") { if (!ZU_LINK_TOKEN_RE.test(frame.token) || frame.species !== "penguin") { drops.linkDrops++; return; } }
   else if (kind === "transferRejected") { if (!ZU_LINK_TOKEN_RE.test(frame.token) || !ZU_XFER_REJECT_REASONS[frame.reason]) { drops.linkDrops++; return; } }
   else if (kind === "transferAbort") { if (!ZU_LINK_TOKEN_RE.test(frame.token) || !ZU_XFER_ABORT_REASONS[frame.reason]) { drops.linkDrops++; return; } }
   else if (!ZU_LINK_TOKEN_RE.test(frame.token)) { drops.linkDrops++; return; }
   repSeq.set(r.id, frame.seq); if (kind === "rinkPhase") repAt.set(r.id, t); if (kind === "weatherSummary") wxAts.set(r.id, t);
   linkDispatch(r, kind, frame);
 }
 /* policy（§C）静态分配：level＝各约束 floor 取最大——mode 基线（quality 0／eco 2／focus 2／static 3／
  * auto 闲 0）＋envBusy 至少 +1（busy）；文档隐藏 →3（hidden）；可见失焦 →至少 2（focus）；低电量
  * （X20：navigator.getBattery() 惰性探测一次的读数，未充电且 level≤0.2）→ 至少 2（battery，候选恒
  * level 2——用户档 2（eco/focus）同级时按平级序显示 battery，用户档 3（static）更严、纯靠 level 让
  * user 胜出）；reason 取最严格项（平级 hidden>battery>focus>user>busy）。压力自适应 W2 不启用：无可靠
  * 全局耗时来源，合同禁止为自适应常开诊断 IPC——只做可见性×忙闲×档位×低电量静态分配。 */
 /* X20 低电量输入：惰性探测一次 navigator.getBattery()（缺席／抛错／拒绝／形状不对一律静默无影响），
  * 拿到 BatteryManager 后缓存 { level, charging } 并挂 levelchange／chargingchange——仅状态实际变化才
  * 触发一次 policyRecompute（同态事件零帧）；监听随 unsubs 在 dispose 拆除（M28：不留监听、不开定时器）。 */
 var bat = null, batProbed = false, batLevel = null, batCharging = null;
 function batteryLow() { return batCharging === false && typeof batLevel === "number" && isFinite(batLevel) && batLevel <= 0.2; }
 function onBatEvent() {
   if (dead || !bat) return;
   var lv = typeof bat.level === "number" && isFinite(bat.level) ? bat.level : null;
   var ch = bat.charging === true ? true : bat.charging === false ? false : null;
   if (lv === batLevel && ch === batCharging) return;   /* 同态事件：不重算、零帧 */
   batLevel = lv; batCharging = ch;
   policyRecompute();
 }
 function batteryProbe() {
   if (batProbed || dead) return; batProbed = true;
   var nav = null;
   try { nav = typeof navigator !== "undefined" ? navigator : win.navigator; } catch (e) { nav = null; }
   if (!nav || typeof nav.getBattery !== "function") return;
   var p;
   try { p = nav.getBattery(); } catch (e) { return; }
   if (!p || typeof p.then !== "function") return;
   p.then(function (b) {
     if (dead || !b || (typeof b !== "object" && typeof b !== "function") || typeof b.addEventListener !== "function") return;
     bat = b;
     batLevel = typeof b.level === "number" && isFinite(b.level) ? b.level : null;
     batCharging = b.charging === true ? true : b.charging === false ? false : null;
     try { b.addEventListener("levelchange", onBatEvent); b.addEventListener("chargingchange", onBatEvent); } catch (e) { bat = null; return; }
     policyRecompute();   /* 初始读数即低电量也要生效 */
   }, function () { /* Promise 拒绝：静默 */ });
 }
 function policyCompute() {
   batteryProbe();
   var pref = zuThemePolicyRead(), hidden = false, focused = true;
   try { hidden = doc.hidden === true || doc.visibilityState === "hidden"; } catch (e) { hidden = false; }
   try { focused = typeof doc.hasFocus === "function" ? doc.hasFocus() !== false : true; } catch (e) { focused = true; }
   var base = pref.mode === "quality" ? 0 : pref.mode === "eco" || pref.mode === "focus" ? 2 : pref.mode === "static" ? 3 : 0;
   var cands = [{ reason: "user", level: base }];
   if (envBusy) cands.push({ reason: "busy", level: Math.min(3, base + 1) });
   if (batteryLow()) cands.push({ reason: "battery", level: 2 });
   if (hidden) cands.push({ reason: "hidden", level: 3 });
   else if (!focused) cands.push({ reason: "focus", level: 2 });
   var best = cands[0];
   for (var i = 1; i < cands.length; i++) { var c = cands[i]; if (c.level > best.level || (c.level === best.level && ZU_POLICY_REASON_PREC[c.reason] > ZU_POLICY_REASON_PREC[best.reason])) best = c; }
   return { mode: pref.mode, level: best.level, reason: best.reason };
 }
 /* 只在变化时发（用户切换立即发）；polDirty 进 status()（「每次改变记」，变化前不污染旧 status 形状）。
  * R2（IF-R2.0 §5）：隐藏期 policy 变化（hidden 档沿、电池/用户档/忙闲）只进缓存不投递；polSent 记
  * 「已实际投递」值，恢复时 policyFlush 与缓存比对补投一次。 */
 function postPolicy() { map.forEach(function (o) { if (o.caps && o.caps.policy) numberedPost(o, "policy", { mode: polMode, level: polLevel, reason: polReason }); }); polSent = { mode: polMode, level: polLevel, reason: polReason }; }
 function policyRecompute() { if (dead) return; var p = policyCompute(); if (p.mode === polMode && p.level === polLevel && p.reason === polReason) return; polMode = p.mode; polLevel = p.level; polReason = p.reason; polDirty = true; if (paused) return;   /* 隐藏期缓存不投 */ postPolicy(); }
 function policyFlush() { if (dead || paused) return; if (polSent.mode === polMode && polSent.level === polLevel && polSent.reason === polReason) return; postPolicy(); }
 /* link 偏好沿：开→关 → 一次 waiting＋撤天气偏移＋中止在途＋停转发（转发口现读 linkOn）；关→开不重放（缓存已清，等下个边沿）。 */
 function linkPrefEdge() { if (dead) return; var onNow = linkOn(); if (linkPrev !== null && linkPrev && !onNow) { rinkReset("link_off"); wxReset(); } linkPrev = onNow; }
 /* A08 配置变化入口：policy 重算＋link 偏好沿（一个入口管 zusage3.themePolicy／zusage3.themeLink）。 */
 function policyChanged() { policyRecompute(); linkPrefEdge(); }
 function onStorage(e) { try { if (!e || (e.key !== "zusage3.themePolicy" && e.key !== "zusage3.themeLink")) return; } catch (err) { return; } policyChanged(); }
 /* ===== R2 W1-A05：隐藏硬停／恢复（IF-R2.0 §5；03-ZERO-WAKE §1 第 1/2 条） =====
  * 宿主事件登记：硬停信号＝document 的 visibilitychange（doc.hidden／visibilityState==="hidden"）——
  * Electron 的遮挡/最小化在宿主里先落到 Blink visibilityState，以 visibilitychange 为最小公共信号；
  * blur/focus（失焦仍可见）不硬停，只参与 policy 的 focus 档（03 §口径：失焦允许低频）。
  * 首次进入隐藏第一句原子标记 paused＋换代际令牌（pauseEpoch），先于任何缓存/gate 工作与异步初始化；
   * 撤销可撤销定时器（aiTimer/envTimer/slotRetry/xferTimer/统计去抖与统计在途看门狗——W3-R3 归因：
   * 05-theme-stats 的 60s 在途回执看门狗隐藏期停摆取件下会在稳态窗触发一次，已并入队列 pause() 撤销清单），
   * 保留恢复/销毁必需的监听
   * （message/storage/visibilitychange/blur/focus/battery）。恢复：重验当前配置与可见性后，至多一次
   * env＋一次 policy（缓存合并），TTL 按到期时间一次回中性，无租约时排一次槽位重试；弹框仍开着且活动
   * 实例已有首帧则恰补一帧 ui（R2-C，勘误 #31 同类）。 */
 function pauseCore() {
   if (paused || dead) return;
   policyRecompute();   /* hidden 档边沿帧允许且只一次（IF-R2.0 §5 口径，theme-policy 钉住）：同一同步段内先投后停，其后 paused */
   paused = true; pauseEpoch++;
   if (aiTimer !== null || envTimer !== null) envDirty = true;   /* 已决策未投递的 env 合并到恢复一次 */
   if (aiTimer !== null && off) { try { off(aiTimer); } catch (e) { } aiTimer = null; }
   if (envTimer !== null && off) { try { off(envTimer); } catch (e) { } envTimer = null; }
   if (slotRetry !== null && off) { try { off(slotRetry); } catch (e) { } slotRetry = null; }
   if (aiExpire !== null && off) { try { off(aiExpire); } catch (e) { } aiExpire = null; }
   aiExpireAt = aiTps !== null ? nowMs() + AI_TTL : 0;   /* TTL 改到期时间记录（隐藏期不续排） */
   xferAbort("suspend");   /* 在途交接隐藏即 abort（wire disabled）并闗住；恢复后等下一个 transferReady */
   if (statistics && typeof statistics.pause === "function") { try { statistics.pause(); } catch (e) { } }
 }
 function resumeCore() {
   if (!paused || dead) return;
   paused = false; pauseEpoch++;
   policyRecompute(); policyFlush();   /* 恢复后至多一次 policy（隐藏期缓存变化合并一次） */
   if (aiTps !== null && aiExpireAt && nowMs() >= aiExpireAt) aiTps = null;   /* 隐藏期已过期：回中性一次 */
   if (envDirty || aiCompose() !== aiJson) { broadcastEnv(); aiJson = aiCompose(); }   /* 每实例至多一次 env */
   envDirty = false;
   if (aiTps !== null && on && aiExpire === null && aiExpireAt) { aiExpire = arm(function () { aiExpire = null; if (!dead && aiTps !== null) { aiTps = null; aiPace(); } }, Math.max(1, aiExpireAt - nowMs())); }   /* 未到期续剩余 TTL */
   if (!lease && map.size) retrySlot();   /* 恢复后仍无租约则排一次 */
   if (statistics && typeof statistics.resume === "function") { try { statistics.resume(); } catch (e) { } }
   /* R2-C（W3，勘误 #31 同类）：隐藏期 Core 吞 ui 装饰帧是对的，但恢复后弹框若仍开着，包侧表单可能已被
    * 隐藏期处理清掉（真机 SnowTale 弹框 slot 多次隐藏恢复后空白）——恢复链末尾对仍在文档里的槽位恰补
    * 一帧 ui（恢复必需帧，计 wakes.ipc 单列账；wakes.py 稳态窗不含恢复沿，不受影响）。判定与 openSettings
    * 同口径：panelOpen＋settingsThemeId（缺席取活动实例）且该实例已有 firstFrame（首帧未到的由 onFirstFrame
    * 的 #31 路径补）；slotEl 已被移出文档（isConnected===false）则不补发。 */
   if (panelOpen && slotEl && slotEl.isConnected !== false) { var act = settingsThemeId ? live(settingsThemeId) : live(); if (act && act.firstFrame) sendUi(act); }
 }
 function onVisChange() {
   var isHidden = false;
   try { isHidden = doc.hidden === true || doc.visibilityState === "hidden"; } catch (e) { isHidden = false; }
   if (isHidden) { pauseCore(); return; }
   resumeCore();
   policyRecompute();   /* 失焦/回焦沿（可见期）：focus 档照常重算；可见沿经过 resumeCore 后这里是幂等空转 */
 }
 /* ===== W2 块结束 ===== */  /* 跨世界取元素（勘误 2026-12-17）：DOM 节点过不了 postMessage 的结构化克隆——浏览器抛 DataCloneError，mount 根本到不了
    * 隔离世界（真机一点「应用」就 8 s init_failed）。两个世界共享同一份 DOM：Core 把实例 id 写在图层元素的
    * data-zu-theme-instance 上，mount 只传实例 id，包按信封里的 instance 查回同一个元素。设置槽（ui 消息）同理。 */
 function createLayer(mode, themeId, id) { var layer = doc.createElement("div"); layer.className = "zu-theme-layer"; layer.setAttribute("data-zu-theme-layer", String(generation)); layer.setAttribute("data-zu-theme-instance", id); layer.setAttribute("data-theme-mode", mode); layer.setAttribute("data-theme-id", themeId); layer.setAttribute("hidden", ""); layer.style.cssText = "position:fixed;inset:0;z-index:30;pointer-events:none";
 (doc.body || doc.documentElement).appendChild(layer); return layer; } function destroy(r, reason, notify) { if (!r || !map.has(r.id)) return; map.delete(r.id); if (r.operationId) done.delete(r.operationId); if (notify !== false) post(r, "dispose", { reason: reason }); if (r.layer && r.layer.remove) { try { r.layer.setAttribute("data-zu-theme-released", ""); r.layer.remove(); } catch (e) { } } r.layer = null; if (liveIds.get(r.themeId) === r.id) liveIds.delete(r.themeId); linkInstanceGone(r); } function live(themeId) { if (themeId !== undefined && themeId !== null) { var lid = liveIds.get(themeId); return lid ? (map.get(lid) || null) : null; } var first = liveIds.values().next(); return first && !first.done ? (map.get(first.value) || null) : null; } /* 故障标记的起落要通知主题中心重绘：中心只在快照／进度事件时同步，回滚后的重新载入晚于快照广播，
    * 不通知的话错误行会一直挂着（2026-12-17 隔离宿主 #18）。 */
 function ping() { if (watcher) { try { watcher(); } catch (e) { } } } function bad() { drops.badPayload++; }
 function collect(mode, operationId) { var out = []; map.forEach(function (r) { if (r.mode === mode && (operationId === undefined || r.operationId === operationId)) out.push(r); }); return out; }
 function eachLive(fn) { collect("live").forEach(fn); } function eachTrial(fn, operationId) { collect("trial", operationId).forEach(fn); }
 function all() { var out = []; map.forEach(function (r) { out.push(r); }); return out; } function releaseSlot() { slotTries = 0; if (slotRetry !== null && off) { try { off(slotRetry); } catch (e) { } slotRetry = null; } if (lease && typeof zuThemeEnvRelease === "function") { try { zuThemeEnvRelease(lease); } catch (e) { } } lease = null; } function ensureSlot() { if (lease || typeof zuThemeEnvAcquire !== "function") return !!lease; var revoke = function (reason) { if (!lease) return; lease = null; eachLive(function (r) { post(r, "suspend", { reason: reason }); r.state = "suspended"; }); rinkReset("suspend"); retrySlot(); }; try { lease = zuThemeEnvAcquire("theme", generation, revoke); } catch (e) { lease = null; } if (lease && lease.ok) { lease = lease.token; slotTries = 0; return true; } lease = null;   /* 未借到的回执不留在变量里 */ retrySlot(); return false; } function retrySlot() {
 /* 前景槽位暂被占用时的有界重试：快速档 12 次后转 5 秒慢档。隐藏期不排（IF-R2.0 §5）：恢复时
  * resumeCore 对仍无租约的会话恰排一次。 */
 if (slotRetry !== null || dead || paused || !map.size || !on) return; slotTries++; slotRetry = arm(function () { slotRetry = null; if (dead || lease || !map.size) return; if (ensureSlot()) eachLive(function (r) { if (r.state === "suspended") { r.state = "ready"; post(r, "resume", {}); linkLateJoin(r); } }); }, slotTries > 12 ? 5000 : 250); } function reveal(r) { if (r.layer && r.layer.hasAttribute && r.layer.hasAttribute("hidden")) { try { r.layer.removeAttribute("hidden"); } catch (e) { } } ensureSlot(); } function startInstance(spec) { if (!zuThemeHexId(spec.id) || !zuThemeHexId(spec.nonce)) { fail(spec.themeId, "init_failed"); return; } if (map.has(spec.id)) return; var snap = client.snapshot(), baseLock = snap ? zuThemeLockOf(snap, spec.themeId) : null; var r = { id: spec.id, nonce: spec.nonce, themeId: spec.themeId, lockDigest: spec.lockDigest || null, wantDigest: spec.wantDigest || spec.lockDigest || null, version: spec.version || null, mode: spec.mode, state: "loading", layer: null, firstFrame: false, operationId: spec.operationId || null, token: spec.token || null, base: baseLock ? baseLock.digest : null, sentSettings: "", sentRuntime: "" }; map.set(r.id, r); lastFaults.delete(r.themeId); ping(); if (r.mode === "live") liveIds.set(r.themeId, r.id); var settings = r.mode === "trial" && isObj(spec.settings) ? copy(spec.settings) : settingsFor(r.themeId, snap); var runtime = r.mode === "trial" && isObj(spec.runtime) ? copy(spec.runtime) : runtimeFor(snap); r.sentSettings = JSON.stringify(settings); r.sentRuntime = JSON.stringify(runtime); r.layer = createLayer(r.mode, r.themeId, r.id); post(r, "hello", {});
 post(r, "mount", { mode: r.mode, layer: r.id, settings: settings, runtime: runtime, env: envState(), generation: generation }); } function fail(themeId, code) { lastFaults.set(themeId, { themeId: themeId, code: String(code || "unknown") }); ping(); eachLive(function (r) { if (r.themeId === themeId) destroy(r, "failed"); }); eachTrial(function (r) { if (r.themeId === themeId) destroy(r, "failed"); }); if (!map.size) releaseSlot(); } function syncInstance(r, snap) { var settings = settingsFor(r.themeId, snap), runtime = runtimeFor(snap); if (JSON.stringify(settings) !== r.sentSettings || JSON.stringify(runtime) !== r.sentRuntime) { r.sentSettings = JSON.stringify(settings); r.sentRuntime = JSON.stringify(runtime); post(r, "settings", { settings: settings, runtime: runtime }); } } function promote(r, snap) { if (!edit || edit.themeId === r.themeId) editVer++; /* 草稿已被提交吃掉时也推进：转正后在途提交的失败回执不复活旧草稿 */ if (edit && edit.themeId === r.themeId) edit = null; r.mode = "live"; if (r.layer) r.layer.setAttribute("data-theme-mode", "live"); liveIds.set(r.themeId, r.id); lastFaults.delete(r.themeId); var activeSet = new Set(zuThemeActiveIds(snap || client.snapshot())); eachLive(function (other) { if (other !== r && (other.themeId === r.themeId || !activeSet.has(other.themeId))) destroy(other, "superseded"); }); eachTrial(function (other) { if (other !== r) destroy(other, "superseded"); }, r.operationId); pruneDone(); post(r, "promote", {}); reveal(r); linkLateJoin(r); if (panelOpen && settingsThemeId === r.themeId) sendUi(r); }
 function pruneDone() { var victims = []; map.forEach(function (r) { if (r.mode === "trial" && r.operationId && done.has(r.operationId)) victims.push(r); }); victims.forEach(function (r) { destroy(r, "not_promoted"); if (r.operationId) done.delete(r.operationId); }); } function loadOne(id, want) {
 loading.set(id, want);
 client.request("theme-load", { themeId: id, lang: client.lang(), tokens: client.tokens() }, function (result) {
 if (loading.get(id) === want) loading.delete(id);
 if (dead || !current()) return;
 var now = client.snapshot(), nowLock = now ? zuThemeLockOf(now, id) : null, stale = !now || !nowLock || nowLock.digest !== want;
 if (!result || !result.ok || !result.instance || !result.nonce) {
  if (result && zuThemeHexId(result.instance) && zuThemeHexId(result.nonce)) post({ id: result.instance, nonce: result.nonce }, "dispose", { reason: "stale_load" });
  if (!stale) fail(id, result && result.error || "init_failed");
  return;
 }
 if (stale || live(id)) { post({ id: result.instance, nonce: result.nonce }, "dispose", { reason: "stale_load" }); return; }
 startInstance({ id: result.instance, nonce: result.nonce, themeId: id, lockDigest: result.lockDigest, wantDigest: want, version: result.version, mode: "live" });
 });
 } function applySnapshot() { if (dead || !current()) return; var snap = client.snapshot(); if (!zuThemeValidDoc(snap)) { stopAll("config_unavailable"); return; } var ids = zuThemeActiveIds(snap), idSet = new Set(ids);
 var trials = []; map.forEach(function (r) { if (r.mode === "trial" && idSet.has(r.themeId)) { var tl = zuThemeLockOf(snap, r.themeId); if (tl && r.lockDigest === tl.digest && (r.lockDigest !== r.base || done.has(r.operationId))) trials.push(r); } });
 trials.forEach(function (tr) { promote(tr, snap); syncInstance(tr, snap); });
 eachLive(function (r) { if (!idSet.has(r.themeId)) { lastFaults.delete(r.themeId); destroy(r, ids.length ? "superseded" : "native"); } });
 for (var i = 0; i < ids.length; i++) {
  var id = ids[i], lock = zuThemeLockOf(snap, id);
  if (!lock || lock.themeId !== id) { fail(id, "integrity_failed"); continue; }
  var active = live(id), curDigest = active ? (active.wantDigest || active.lockDigest) : null;
  if (active && curDigest === lock.digest) { syncInstance(active, snap); continue; }
  if (active && curDigest !== lock.digest) destroy(active, "superseded");
  if (loading.get(id) === lock.digest) continue;
  loadOne(id, lock.digest);
 }
 pruneDone();
 if (!ids.length) { lastFaults.clear(); if (!map.size) releaseSlot(); }
 } function onFirstFrame(r) { if (r.firstFrame) return; r.firstFrame = true; r.state = "ready";
   if (r.mode !== "trial") { reveal(r); if (panelOpen && settingsThemeId === r.themeId) sendUi(r); } if (r.mode === "trial" && r.operationId) client.request("theme-ready", { operationId: r.operationId, token: r.token }, function () { }); } function onFault(r, frame) { var code = typeof frame.code === "string" && frame.code ? frame.code : "unknown"; lastFaults.set(r.themeId, { themeId: r.themeId, code: code }); ping(); destroy(r, "fault"); if (!map.size) releaseSlot(); } function onStats(r, frame) { if (r.mode !== "live" || liveIds.get(r.themeId) !== r.id || !statistics) return; var delta = frame.delta; if (!isObj(delta)) { return bad(); } var keys = Object.keys(delta), i; if (keys.length < 1 || keys.length > 16) { return bad(); } for (i = 0; i < keys.length; i++) { if (!/^[a-z][A-Za-z0-9]{0,31}$/.test(keys[i]) || !Number.isSafeInteger(delta[keys[i]]) || delta[keys[i]] < 0) { return bad(); } } for (i = 0; i < keys.length; i++) { try { statistics.record(keys[i], delta[keys[i]]); } catch (e) { return bad(); } } } function onEdit(r, frame) { if (!isObj(frame.settings)) { return bad(); } var runtime = isObj(frame.runtime) && ["adaptive", "balanced", "eco"].indexOf(frame.runtime.quality) >= 0 ? { quality: frame.runtime.quality } : null;   /* runtime.quality 随草稿上送，Core 合并持久化 */
 edit = { themeId: r.themeId, settings: copy(frame.settings), runtime: runtime, valid: frame.valid === true }; }
 /* 包设置界面请求清空统计：经统计队列（先冲刷待存批次再清空，避免清空后旧批回灌），
   * 完成后回发一次 ui 回填新统计（§9.2 勘误）。 */
 function onStatsClear(r) { var done = function () { lastStats = null; sendUi(r); }; if (statistics && typeof statistics.query === "function") { try { statistics.query(true, function () { done(); }); return; } catch (e) { } } client.request("theme-stats-clear", { protocol: 1, confirmed: true }, done); }
 /* Theme 2.1（IF §2）：ready 精确字段验证＋能力协商。hostApi 必须 ===1、version 必须 x.y.z 形式字符串、
  * caps（若带）必须纯对象且所有值均为正安全整数——任一不符整帧按坏载荷丢弃（不协商、不置 aiOk）。
  * 重复 ready 幂等：已协商实例的（合法）ready 不改结果、不重复回放、不重复解析 caps。首次协商成功
  * 立即回放一次当前 env（现有 broadcastEnv 路径，含 ai 快照；无 caps.ai 的实例 env 仍是旧契约三键），
  * event 不重放。旧 Core 只读 frame.version、无视多余 caps 键——双向混装安全（IF §2.2）。 */
 function zuThemeVerShape(v) { return typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v); }
 function onReady(r, frame) {
   if (frame.hostApi !== 1 || !zuThemeVerShape(frame.version)) return bad();
   if (frame.caps !== undefined) {
     if (!isObj(frame.caps)) return bad();
     var keys = Object.keys(frame.caps), i, v;
     for (i = 0; i < keys.length; i++) { v = frame.caps[keys[i]]; if (!Number.isSafeInteger(v) || v < 1) return bad(); }
   }
   if (r.negotiated) return;
   r.negotiated = true;
   r.caps = zuThemeNegotiateCaps(r.themeId, frame, drops);
   r.aiOk = !!r.caps.ai;
   r.version = frame.version;
   /* 零能力（旧包未获授权）不补发：新 Core＋旧包＝旧契约零新增帧（主代理集成勘误 v1.0.3） */
   if (r.caps.ai || r.caps.events || r.caps.diag) broadcastEnv();
   /* W2（IF-v1.1 §B／§C）：协商出 caps.policy 立即发一次当前值；caps.link 晚加入回放缓存相（≠waiting）。 */
   if (r.caps.policy) numberedPost(r, "policy", { mode: polMode, level: polLevel, reason: polReason });
   if (r.caps.link) linkLateJoin(r);
 }
 function onMessage(event) { if (dead || !current()) return;
 /* 信封校验（§9.2）：source 必须是本窗口，__raxTheme／dir／instance 全等；未知类型丢弃并计数。 */
 if (!event || event.source !== win) { drops.badEnvelope++; return; } var data = event.data; if (!isObj(data)) { drops.badEnvelope++; return; } var frame = Object.assign({}, data); if (frame.dir === "host") return; // 本窗口的 postMessage 也会派发回本世界：自己发出的 host 帧是回声，不计数
 var r = zuThemeHexId(frame.instance) ? map.get(frame.instance) : null; if (!r || frame.__raxTheme !== r.nonce || frame.dir !== "pkg") { drops.badEnvelope++; return; } switch (frame.type) { case "ready": onReady(r, frame); break; case "status": if (frame.phase === "suspended") { r.state = "suspended"; linkSuspend(r); } else if (frame.phase === "degraded") { r.state = "degraded"; linkSuspend(r); } else if (frame.phase === "running" && r.state === "suspended") { r.state = "ready"; linkLateJoin(r); } break; case "firstFrame": onFirstFrame(r); break; case "fault": onFault(r, frame); break; case "stats": onStats(r, frame); break; case "linkReport": onLinkReport(r, frame); break; case "edit": onEdit(r, frame); break; case "statsClear": onStatsClear(r); break; default: drops.unknownType++; break; } } function onEvent(evt) { if (dead || !current()) return; if (evt.type === "trial") { pruneDone(); if (!zuThemeHexId(evt.instance) || !zuThemeHexId(evt.nonce)) { return bad(); } startInstance({ id: evt.instance, nonce: evt.nonce, themeId: evt.themeId, lockDigest: evt.lockDigest, mode: "trial", operationId: evt.operationId, token: evt.token, settings: evt.settings, runtime: evt.runtime }); return; }
 /* progress：终态 failed|cancelled 立即销毁对应试用实例；done 等快照仲裁转正（进度展示在面板，这里不留账）。 */
 if (evt.stage === "done" && typeof evt.operationId === "string" && evt.operationId) { if (collect("trial", evt.operationId).length) done.add(evt.operationId);   /* 只给有试用实例的操作记账（预取／已是最新也推 done） */
   /* 同摘要重下（重新下载在用主题、内容未变）：提交不改文档，没有新快照可仲裁——操作 done 即提交成功，当场转正。
    * 试用期间同摘要的快照广播不构成转正依据（见 applySnapshot），否则试用一变成 live 就不再发 theme-ready（2026-12-17 隔离宿主 #22）。 */
   var snap = client.snapshot(); map.forEach(function (r) { if (r.mode === "trial" && r.operationId === evt.operationId && r.lockDigest === r.base && snap) { var tl = zuThemeLockOf(snap, r.themeId); if (tl && tl.digest === r.lockDigest) { promote(r, snap); syncInstance(r, snap); } } }); } if (evt.stage === "failed" || evt.stage === "cancelled") eachTrial(function (r) { destroy(r, "operation_" + evt.stage); }, evt.operationId); } function stopAll(reason) { all().forEach(function (r) { destroy(r, reason); }); releaseSlot(); } function broadcastEnv() { if (paused) { envDirty = true; return; }   /* 隐藏期合并到恢复一次（IF-R2.0 §5） */ map.forEach(function (r) { post(r, "env", envStateFor(r)); }); } function workChanged(value) { if (dead) return; var next = typeof value === "boolean" ? value : zuThemeWorkActive(typeof instances === "undefined" ? null : instances); if (next === envBusy) return; envBusy = next; policyRecompute(); if (paused) { envDirty = true; return; }   /* 隐藏期 env 进缓存、不排去抖定时器 */ if (envTimer !== null || !on) return; envTimer = arm(function () { envTimer = null; broadcastEnv(); }, 150); } function sendUi(r) { var snap = client.snapshot(); if (slotEl && typeof slotEl.setAttribute === "function") slotEl.setAttribute("data-zu-theme-slot", r.id);
 /* 表单必须立刻可见：统计往返主进程要一个取件节拍（聚焦 1 s／失焦 5 s）——让 ui 等它，开面板后槽位要空 1–5 s
     * （2026-12-17 隔离宿主截图 #25）。先带缓存统计发 ui，查到后发 statsView 只回填数字（包不重建表单、不冲掉在拖的草稿）。 */
 var payload = { slot: r.id, settings: settingsFor(r.themeId, snap), runtime: runtimeFor(snap), open: panelOpen, stats: lastStats || { today: {}, total: {} } }; post(r, "ui", payload);
 if (panelOpen && statistics && typeof statistics.query === "function") { try { statistics.query(false, function (view) { if (!view || !view.ok || !panelOpen) return; lastStats = { today: view.today || {}, total: view.total || {} }; post(r, "statsView", { stats: lastStats }); }); } catch (e) { } } } function openSettings(slot, themeId) { if (dead) return; slotEl = slot || null; panelOpen = slotEl !== null; var nextTheme = panelOpen ? (themeId || (live() && live().themeId) || null) : null;
 /* 面板关闭或换主题：在途 edit 草稿当场作废（「取消」／换页后 applySettingsEdit 不再提交陈旧草稿；同主题重开保留）。
  * 作废同时推进 editVer——草稿此刻已被提交吃掉（edit 为空）时也一样，在途提交的失败回执据此不把草稿放回来。 */
 if (!panelOpen || nextTheme !== settingsThemeId) editVer++;
 if (edit && (!panelOpen || edit.themeId !== settingsThemeId)) edit = null; settingsThemeId = nextTheme; broadcastEnv(); var active = settingsThemeId ? live(settingsThemeId) : live(); if (active && active.firstFrame) sendUi(active); }
 function applySettingsEdit(done) { if (!edit || !edit.valid || dead) return false; var snap = client.snapshot(); if (!snap || !zuThemeLockOf(snap, edit.themeId)) { edit = null; editVer++; return false; }   /* 主题锁不在：草稿作废（同样推进版本） */ var settings = Object.assign({}, snap.settings); settings[edit.themeId] = edit.settings; var runtime = edit.runtime ? Object.assign({}, snap.runtime, edit.runtime) : snap.runtime;
 /* 提交当场吃掉草稿并推进 editVer；失败回执把草稿放回会话供「应用」重试——仅当提交后草稿上下文没变（editVer 未推进：没被还原／
  * 关面板／换主题作废、没有更晚的提交，且期间没有更新的草稿）。被作废的草稿不复活：否则此后点 ✕ 会把已丢弃的改动落盘（2027-01-01 复审）。 */
 var themeId = edit.themeId, draft = edit.settings, runtimeEdit = edit.runtime, ver = ++editVer, sent = edit; edit = null;
 try { client.request("theme-apply", { protocol: 1, expectedRevision: snap.revision, candidate: { activeThemeIds: zuThemeActiveIds(snap), runtime: runtime, settings: settings } }, function (result) {
 if ((!result || !result.ok) && ver === editVer && !edit) edit = { themeId: themeId, settings: draft, runtime: runtimeEdit, valid: true };
 if (done) done(result || UNAVAIL); }); } catch (e) { edit = sent; throw e; } return true; } function status() { var active = live(), snap = null, faults = {}, firstFault = null; try { snap = client.snapshot(); } catch (e) { }
 lastFaults.forEach(function (v, k) { var f = { themeId: v.themeId, code: v.code }; faults[k] = f; if (!firstFault) firstFault = f; });
 var activeIds = zuThemeActiveIds(snap);
 var out = { themeId: active ? active.themeId : (activeIds[0] || "builtin.native"), themeIds: Array.from(liveIds.keys()).sort(), lockDigest: active ? active.lockDigest : null,
  state: !active ? (firstFault ? "failed" : "idle") : active.state, instances: map.size ? all().map(function (r) { return { id: r.id, themeId: r.themeId, mode: r.mode, state: r.state,
    caps: { ai: !!(r.caps && r.caps.ai), events: !!(r.caps && r.caps.events), diag: !!(r.caps && r.caps.diag), link: !!(r.caps && r.caps.link), policy: !!(r.caps && r.caps.policy), weather: !!(r.caps && r.caps.weather) }, version: r.version || null }; }) : [],
  lastFault: firstFault, lastFaults: faults };
 /* R2（IF-R2.0 §4b）：主世界 Core 自发工作累计——scheduled/fired＝定时器登记/执行（含统计去抖与安全
  * 看门狗）、ipc＝自发 postMessage 帧（env/event/link/policy/settings/ui/statsView/promote/suspend/
  * resume/dispose/hello/mount）；draw/layout/workerTicks/audio 恒 0 但不得缺键（Core 不绘制/无 Worker）。
  * paused＝隐藏硬停标记。其余键形状不变（旧契约测试不红）。 */
 out.wakes = { scheduled: wakes.scheduled, fired: wakes.fired, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: wakes.ipc };
 out.paused = paused;
 if (polDirty) out.policy = { mode: polMode, level: polLevel, reason: polReason };   /* W2 §C：出现过变化才记（旧契约 status 形状不变） */
 return out; } function dispose() { if (dead) return; /* 热重载（T08）：先向实例世界逐个发 dispose（沿用 destroy 的 reason 口径；包侧收到后自行拆监听、停循环、销毁 Worker），再置 dead——主进程 theme-load 每次新建 instance／nonce，同窗新代并不接管旧实例，不发帧它们就永远无人认领（真机 P1：上一代 FrostRink／Obsidian 幽灵逐次累积）。置 dead 后 post 的 dead 守卫不放宽，旧代不再发任何帧。 */ all().forEach(function (r) { destroy(r, "dispose"); }); dead = true; if (xferTimer !== null && off) { try { off(xferTimer); } catch (e) { } xferTimer = null; } if (envTimer !== null && off) { try { off(envTimer); } catch (e) { } envTimer = null; } if (aiTimer !== null && off) { try { off(aiTimer); } catch (e) { } aiTimer = null; } if (aiExpire !== null && off) { try { off(aiExpire); } catch (e) { } aiExpire = null; } unsubs.forEach(function (u) { try { u(); } catch (e) { } }); unsubs = [];
 /* 解绑桥监听、释放槽位（图层已随上方 destroy 逐个拆除）；未落盘的统计增量先冲刷。 */
 if (statistics && typeof statistics.flush === "function") { try { statistics.flush(); } catch (e) { } }
 if (win.__zusageThemeDevBounce === devBounce) delete win.__zusageThemeDevBounce;
 if (typeof win.removeEventListener === "function") { try { win.removeEventListener("message", onMessage); } catch (e) { } } releaseSlot(); } function devBounce(themeId) { if (dead || !current()) return; eachLive(function (r) { if (!themeId || r.themeId === themeId) destroy(r, "superseded"); }); try { applySnapshot(); } catch (e) { } } try { win.__zusageThemeDevBounce = devBounce; } catch (e) { } try { win.addEventListener("message", onMessage); } catch (e) { /* 切片沙箱无 window 事件面时桥不可用 */ } unsubs.push(client.subscribe(function () { applySnapshot(); })); unsubs.push(client.onEvent(function (evt) { onEvent(evt); }));
 /* W2（IF-v1.1 §C）：可见性／焦点／storage 监听驱动 policy 静态分配重算与 link 偏好沿；全部随 dispose 拆除。
  * window 上只挂任务要求的 storage（多窗口同步）；visibilitychange／blur／focus 挂 document——真实宿主
  * document 同样派发 focus／blur（窗口焦点），且不扩旧契约「窗口监听面」。 */
 try { if (typeof win.addEventListener === "function") { win.addEventListener("storage", onStorage); unsubs.push(function () { try { win.removeEventListener("storage", onStorage); } catch (e) { } }); } } catch (e) { }
 try { if (doc && typeof doc.addEventListener === "function") { doc.addEventListener("visibilitychange", onVisChange); doc.addEventListener("blur", onVisChange); doc.addEventListener("focus", onVisChange); unsubs.push(function () { try { doc.removeEventListener("visibilitychange", onVisChange); doc.removeEventListener("blur", onVisChange); doc.removeEventListener("focus", onVisChange); } catch (e) { } }); } } catch (e) { }
 /* X20：电池监听拆除（Promise 异步 resolve，bat 在回调运行时读最新值——未 resolve 即 dispose 则
  * batteryProbe 的 dead 短路保证根本没挂过监听）。 */
 unsubs.push(function () { if (!bat) return; try { bat.removeEventListener("levelchange", onBatEvent); } catch (e) { } try { bat.removeEventListener("chargingchange", onBatEvent); } catch (e) { } });
 try { policyRecompute(); } catch (e) { } linkPrev = linkOn();
 try { applySnapshot(); } catch (e) { /* initial snapshot failure waits for the next broadcast */ } var statistics = opts.statistics; if (!statistics && typeof zuThemeStatsQueue === "function") { try { statistics = zuThemeStatsQueue(client, opts.crypto || win.crypto, null, { setTimeout: on ? function (fn, ms) { return arm(fn, ms); } : function (fn) { fn(); }, clearTimeout: off || function () { } }); } catch (e) { statistics = null; } }
 function retry(themeId) { if (dead || !current()) return false; if (themeId ? live(themeId) : live()) return false; try { applySnapshot(); } catch (e) { return false; } return true; }
 return { status: status, drops: function () { return Object.assign({}, drops); }, statistics: statistics, workChanged: workChanged, aiUpdate: aiUpdate, themeEvent: themeEvent, openSettings: openSettings, closeSettings: function () { openSettings(null); }, applySettingsEdit: applySettingsEdit, discardEdit: function (themeId) { if (dead) return; var all = themeId === undefined || themeId === null; if (!edit || all || edit.themeId === themeId) editVer++; /* 草稿已被提交吃掉时也要推进：在途提交的失败回执据此不复活已还原的草稿 */ if (edit && (all || edit.themeId === themeId)) edit = null; }, watch: function (fn) { watcher = fn || null; }, retry: retry, policyChanged: policyChanged, dispose: dispose }; }
