/* ---------------------------------------------------------------------------
 * 10-companion-coordinator.cjs（PC4 V2 · Beta 重构 P1/A02'）——应用级权威协调器。
 * 契约：CONTRACT_LOCK §1/§5/§7 + contracts/host-events.json、state-machine.json（协议 2）
 * + A02' brief 冻结接口：pc4CreateCoordinator(deps) → {pc4Handle(action, req, wc, reply),
 * dispose, …}；deps 注入 {store, now, log, focusWindow, notifySource, petPush, rng}——
 * 不 require Electron，宿主访问全部经注入（可测试性第一）；rng 只喂 appSessionId/grantId
 * 生成（缺省 Math.random，测试注入固定序列）。
 * V2 action 分发（06-service 按 pet-lib-pc4- 前缀路由到这里）：
 *   get / patch / sleep / grant / ack / event / state + weather-* / chat-*。
 *   weather-* / chat-* 是 fail-closed 桩：typeof 探测后置分片单例 pc4WeatherService /
 *   pc4ChatService（P4 已落 12-env-service、P5 待落），委托时剥掉 pc4- 前缀（P1 冻结接缝：
 *   svc.handle("weather-get"…, req, wc) → Promise<result>；兼容旧回调式 handle 第四参），
 *   缺席 → {ok:false,error:"unavailable",restartRequired:false}；本分片零网络逻辑。
 * 协议握手（D17）：所有回执带 protocol:2；req.protocol !== 2 一律
 *   {ok:false,error:"protocol_mismatch",restartRequired:true}，不半兼容。
 * 单权威 grant（autoGrantPerApp=1）：任一在途租约未结 → 拒新 grant；租约表 ≤8 防御帽；
 *   每类候选仅最新 1；冷却按 kind 固定键（work=chatty 窗下限 15s、idle=lively 下限 180s、
 *   care 四类共享 900s、meme 30s）+ 应用级 globalAutoGap 8s，全部以渲染端 ack/displayed
 *   时间戳记账；DND 夜段 [23:00,06:00)（读权威文档 quietHours，缺/坏回退冻结值；夜段 key =
 *   起点 23:00 所在日期；care.lateNight 显式例外每夜 key 一次、pause 优先）；sender scope
 *   复查（req.windowKey/focusGeneration/stageGeneration/configRevision 与记账一致，fail-closed）；
 *   dropped / 丢 ack（租约过期无人 ack，惰性 sweep）→ 保守锁 grantTtl+该类最短冷却；
 *   ack 幂等（ackedIds 有界 64，重复 ack 不二次记账）。
 * task.terminal(goal) verified 复核：notifySource 注入的 DB 管道回调（P7 接 zusage pet-events
 *   链）按 audit-host-signals 口径映射 session_target.status——complete→verified、
 *   budget_limited→paused（DB CHECK 死分支 status=="verified"/"failed" 口径不继承）；渲染端
 *   声称的 verified 不作为事实，复核确认后才经 pc4-event 回执/petPush 下发 verified。
 *   其余事件（task.snapshot/progress、goal.state、user.activity、window.focus、roster.changed、
 *   submitted.meta、pause、lifecycle）只做镜像记账，不做台词决策（决策在渲染端纯核心）。
 * 簿记有界（租约 ≤8 / acked 64 / 镜像表固定帽）且零定时器：过期清理在下次 grant/ack/event/
 *   state 调用时惰性 sweep。
 * appSessionId：进程内一次性生成（rng 12 字符 + 首次 now base36），挂 globalThis 固定键使
 *   热换（pet-library.cjs 模块重载）保留同一值——取舍：字符串不可弱引用，常驻至进程完全
 *   退出，泄漏面一个字符串，可接受；不用模块级缓存（热换即丢，违背 D17 稳定标识）。
 * 扩展键表（P7 收口记录）：06-service 自带最终键表（素材库 PET_LIB_REQ_KEYS + 通知 + anim 清单，
 *   V1 bhv 键已删；env/weather/chat 走 pc4-* 直路由，键校验在 pc4Handle 内）——A02' 预留的
 *   pc4ExtReqKeys 合并表未被选用，已随 P7 删除。
 * 顶层只声明+工厂，零副作用、零定时器、零文件 I/O、零网络。
 * ------------------------------------------------------------------------- */

const PC4_PROTOCOL = 2;
const PC4_GRANT_TTL_MS = 2000;            // state-machine.json grantTtlMs
const PC4_GLOBAL_AUTO_GAP_MS = 8000;      // globalAutoGapMs（应用级自动发言最小间隔）
const PC4_CARE_COOLDOWN_MS = 900000;      // careCooldownMs（四类关怀共享）
const PC4_MEME_COOLDOWN_MS = 30000;       // memeCooldownMs（从实际展示计）
const PC4_WORK_COOLDOWN_MIN_MS = 15000;   // workChattyMs[0]（work 类最短冷却，brief 冻结口径）
const PC4_IDLE_COOLDOWN_MIN_MS = 180000;  // idleLivelyMs[0]（idle 类最短冷却，brief 冻结口径）
const PC4_LEASES_MAX = 8;                 // maxima.pendingCandidates（防御帽）
const PC4_ACKED_MAX = 64;                 // ack 幂等记账上限（FIFO 驱逐）
const PC4_MIRROR_MAX = 256;               // 逐 sid 镜像表（task/goal 相位）上限
const PC4_RECENT_MAX = 1024;              // 终态/提交去重表上限（CONTRACT_LOCK §1 终态去重 1024）
const PC4_NIGHT_TOMB_MAX = 16;             // 夜话租约墓碑上限（FIFO 驱逐）：只服务迟到的 displayed 回执
/* R1-2(c)：kind 词表对齐引擎细粒度（05-pet-companion-core 效果词表）；冷却按基类共享
 * （care 四子类共享 900s；greeting→idle；terminal→work；dream 独立）。 */
const PC4_GRANT_KINDS = ["work", "idle", "greeting", "terminal", "care", "sedentary", "stalled",
  "return", "lateNight", "meme", "dream"];
const PC4_CD_BASE = { work: "work", terminal: "work", idle: "idle", greeting: "idle",
  care: "care", sedentary: "care", stalled: "care", return: "care", lateNight: "care",
  meme: "meme", dream: "dream" };
const PC4_DND_DEF_START = "23:00";        // state-machine.json nightStart/End（quietHours 坏值时回退）
const PC4_DND_DEF_END = "06:00";

/* 核心七动作的键集精确白名单（多余键 = invalid；weather-* / chat-* 键契约归 P4/P5 分片，
 * 本层只门 protocol 后整包透传）。 */
const PC4_REQ_KEYS = {
  "pet-lib-pc4-get": ["action", "requestId", "protocol"],
  "pet-lib-pc4-patch": ["action", "requestId", "protocol", "expectedRevision", "patch"],
  "pet-lib-pc4-sleep": ["action", "requestId", "protocol", "petKey", "intent", "on", "epoch"],
  "pet-lib-pc4-grant": ["action", "requestId", "protocol", "candidateId", "kind", "windowKey",
    "focusGeneration", "stageGeneration", "configRevision", "actorKey", "sid", "turnId",
    "semanticId", "generation", "expiresAt", "meta"],   // meta：runtime 生产载荷自带（e.meta||{}）
  "pet-lib-pc4-ack": ["action", "requestId", "protocol", "grantId", "result", "focusGeneration", "stageGeneration"],
  /* pc4-event 键集 = 两种 wire 形状的并集：包裹形只多 event 键；平铺形（runtime :184/:232/:249
   * 生产现状，client 原样透传）多 type + 三载荷全部键（boot-greet-done/window.focus/roster.changed）；
   * 键门后由 handleEvent 归一（fail-closed 不变：类型表仍精确）。 */
  "pet-lib-pc4-event": ["action", "requestId", "protocol", "event", "type", "windowKey",
    "focusGeneration", "focused", "visible", "keys", "primaryKey", "stageGeneration"],
  "pet-lib-pc4-state": ["action", "requestId", "protocol"],
};

/* pc4-event 接受的结构化事件类型（host-events.json 事件表 + pause；未知类型 invalid）。 */
const PC4_EVENT_TYPES = ["task.snapshot", "task.progress", "task.terminal", "goal.state",
  "user.activity", "window.focus", "roster.changed", "submitted.meta", "pause", "lifecycle"];

/* appSessionId 的 globalThis 固定键（热换保留；完全重启自然清零）。 */
const PC4_APP_SESSION_GKEY = "__zuPc4AppSessionId";

/* 回执统一补 protocol（不覆盖子服务已带的 protocol）。 */
function pc4Rep(base) {
  const out = Object.assign({}, base);
  if (out.protocol === undefined) out.protocol = PC4_PROTOCOL;
  return out;
}

/* HH:MM → 当日分钟；非法回 null。 */
function pc4HmMinutes(s) {
  if (typeof s !== "string" || !PC4_HM_RE.test(s)) return null;
  return parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(3, 5), 10);
}

function pc4CreateCoordinator(deps) {
  const d = deps || {};
  const store = d.store || null;
  const now = d.now || Date.now;
  const log = d.log || function () { };
  const focusWindow = typeof d.focusWindow === "function" ? d.focusWindow : null;
  const notifySource = typeof d.notifySource === "function" ? d.notifySource : null;
  const petPush = typeof d.petPush === "function" ? d.petPush : null;
  const rng = typeof d.rng === "function" ? d.rng : Math.random;

  /* ---- 有界簿记（全部零定时器，惰性 sweep） ---- */
  const leases = new Map();        // grantId → 在途租约（≤8；displayed/dropped/过期后移出）
  const acked = new Map();         // grantId → {kind, result, at}（幂等记账，FIFO ≤64）
  const kindCd = {};               // 冷却基类 → {cooldownUntil, lockUntil, lastDisplayAt}（子类共享基类账本）
  let lastGlobalDisplayAt = 0;     // displayed ack 起算的应用级 globalAutoGap 锚点
  let paused = false;              // policy paused（pause 事件；优先于 lateNight 例外）
  const lastFocus = { windowKey: null, focusGeneration: 0, focused: false, visible: false, at: 0 };
  const roster = { keys: [], primaryKey: null, stageGeneration: 0, at: 0 };
  let lastActivity = null;         // user.activity 镜像（最近一次；无独立持久）
  let lastLifecycle = null;        // lifecycle 镜像（最近一次）
  const sleepIntents = new Map();  // petKey → {intent, on, epoch, at}
  const taskPhase = new Map();     // sid → {phase, turnId, at}（渲染端相位镜像，仅排期输入）
  const goalMirror = new Map();    // sid → {status, at}（goal.state 镜像）
  const recentKeys = new Map();    // 终态/提交去重 key → at（FIFO ≤1024）
  let nightUsedKey = null;         // care.lateNight 本夜段 key（每夜一次）
  const nightTomb = new Map();     // grantId → 夜话钥匙：被 sweep 收走的夜话租约，留给迟到的 displayed 回执消费（≤16）
  let disposed = false;

  for (let i = 0; i < PC4_GRANT_KINDS.length; i++) {
    kindCd[PC4_CD_BASE[PC4_GRANT_KINDS[i]]] = { cooldownUntil: 0, lockUntil: 0, lastDisplayAt: 0 };
  }

  /* 最短冷却按 PC4_CD_BASE 基类映射取（terminal→work 档、greeting→idle 档、care 子类→care 档）；
   * meme / dream：契约未冻结 dream 独立最短冷却值，维持既有 30s 档（引擎侧 dream 窗
   * [15,30]min+ 远高于此 floor，数值行为不变）。 */
  function kindMinCooldown(kind) {
    const base = PC4_CD_BASE[kind] || "meme";
    if (base === "work") return PC4_WORK_COOLDOWN_MIN_MS;
    if (base === "idle") return PC4_IDLE_COOLDOWN_MIN_MS;
    if (base === "care") return PC4_CARE_COOLDOWN_MS;
    return PC4_MEME_COOLDOWN_MS;
  }

  function mapTrim(m, max) {
    while (m.size > max) {
      let first = null;
      m.forEach(function (v, k) { if (first === null) first = k; });
      if (first === null) break;
      m.delete(first);
    }
  }

  /* 惰性 sweep：过期未 ack 租约 → 该类保守锁（grantTtl+最短冷却，锁到 sweep 时点起算）并移出；
   * 有界表顺手裁剪。绝无定时器。 */
  function sweep(t) {
    leases.forEach(function (lease, gid) {
      if (lease.expiresAt < t) {
        const cd = kindCd[PC4_CD_BASE[lease.kind]] || null || null;
        if (cd) cd.lockUntil = t + PC4_GRANT_TTL_MS + kindMinCooldown(lease.kind);
        if (lease.nightKey) nightTomb.set(gid, lease.nightKey);   // 钥匙随租约走会丢：留墓碑给迟到的 displayed
        leases.delete(gid);
        if (typeof log === "function") log("pet pc4 lease lost-ack:", lease.kind);
      }
    });
    mapTrim(acked, PC4_ACKED_MAX);
    mapTrim(recentKeys, PC4_RECENT_MAX);
    mapTrim(nightTomb, PC4_NIGHT_TOMB_MAX);
    mapTrim(taskPhase, PC4_MIRROR_MAX);
    mapTrim(goalMirror, PC4_MIRROR_MAX);
    mapTrim(sleepIntents, 64);
  }

  function readDocSafe() {
    if (!store || typeof store.peek !== "function") return null;
    try {
      const snap = store.peek();
      return snap && snap.doc ? snap : null;
    } catch (e) { return null; }   // sidecar 损坏：DND/config 门回退冻结值，不在事件路径抛错
  }

  function pushFrame(frame) {
    if (typeof petPush !== "function") return;
    try { Promise.resolve(petPush(frame)).catch(function () { }); } catch (e) { }
  }

  let idSeq = 0;   // 进程内单调序号：grantId 唯一性不依赖 rng 质量（固定序列桩/弱熵源也不碰撞）

  function newId(prefix) {
    let s = "";
    for (let i = 0; i < 8; i++) s += Math.floor(rng() * 36).toString(36);
    return prefix + "-" + s + "-" + (++idSeq).toString(36);
  }

  function appSessionId() {
    let cached = null;
    try { cached = typeof globalThis !== "undefined" ? globalThis[PC4_APP_SESSION_GKEY] : null; } catch (e) { }
    if (typeof cached === "string" && cached) return cached;
    let s = "";
    for (let i = 0; i < 12; i++) s += Math.floor(rng() * 36).toString(36);
    const id = s + "-" + Math.floor(now()).toString(36);
    try { if (typeof globalThis !== "undefined") globalThis[PC4_APP_SESSION_GKEY] = id; } catch (e) { }
    return id;
  }

  /* DND 夜段（本地墙钟）：读权威文档 quietHours（缺/坏回退冻结 23:00/06:00；enabled=false
   * = 关闭）；夜段 key = 窗口起点所在日期（凌晨半段属前一夜段）。返回 null = 不在夜段。 */
  function nightAt(t) {
    const snap = readDocSafe();
    const qh = snap && snap.doc && pc4IsPlainObject(snap.doc.quietHours) ? snap.doc.quietHours : null;
    if (qh && qh.enabled === false) return null;
    let startMin = qh ? pc4HmMinutes(qh.start) : null;
    let endMin = qh ? pc4HmMinutes(qh.end) : null;
    if (startMin === null) startMin = pc4HmMinutes(PC4_DND_DEF_START);
    if (endMin === null) endMin = pc4HmMinutes(PC4_DND_DEF_END);
    if (startMin === endMin) { startMin = pc4HmMinutes(PC4_DND_DEF_START); endMin = pc4HmMinutes(PC4_DND_DEF_END); }
    const dt = new Date(t);
    const m = dt.getHours() * 60 + dt.getMinutes();
    const inNight = startMin > endMin ? (m >= startMin || m < endMin) : (m >= startMin && m < endMin);
    if (!inNight) return null;
    const anchor = startMin > endMin && m < endMin ? new Date(t - 86400000) : dt;
    return { key: anchor.getFullYear() + "-" + (anchor.getMonth() + 1) + "-" + anchor.getDate() };
  }

  /* R1-3：冻结夜窗（state-machine.json 23:00/06:00，恒生效不随 quietHours.enabled）。
   * 与配置窗取并集由调用方（nightAt(t) || frozenNightAt(t)）完成；夜段 key=23:00 所在日期。 */
  function frozenNightAt(t) {
    const startMin = pc4HmMinutes(PC4_DND_DEF_START);
    const endMin = pc4HmMinutes(PC4_DND_DEF_END);
    const dt = new Date(t);
    const m = dt.getHours() * 60 + dt.getMinutes();
    const inNight = m >= startMin || m < endMin;   // 跨午夜半开 [23:00,06:00)
    if (!inNight) return null;
    const anchor = m < endMin ? new Date(t - 86400000) : dt;
    return { key: anchor.getFullYear() + "-" + (anchor.getMonth() + 1) + "-" + anchor.getDate(), frozen: true };
  }

  function safeStrOk(s, max) {
    if (typeof s !== "string" || !s.length || s.length > max) return false;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x20 || c === 0x7f) return false;
    }
    return true;
  }

  /* ---------- grant / ack ---------- */

  function denyGrant(reply, reason) {
    reply(pc4Rep({ ok: false, reason: reason }));
  }

  function handleGrant(req, wc, reply) {
    const t = now();
    sweep(t);
    const kind = req.kind;
    if (PC4_GRANT_KINDS.indexOf(kind) < 0) return denyGrant(reply, "kind");
    /* 能力门：焦点探测缺席 = grants 能力 false（pc4Caps 同口径），fail-closed。 */
    if (!focusWindow) return denyGrant(reply, "caps");
    if (paused) return denyGrant(reply, "paused");
    if (leases.size >= PC4_LEASES_MAX) return denyGrant(reply, "lease_full");
    /* 单权威：任一在途租约（任何 kind）未结 → 拒新 grant；同类候选另有在途同款拒。 */
    if (leases.size > 0) {
      let sameKind = false;
      leases.forEach(function (l) { if (l.kind === kind) sameKind = true; });
      return denyGrant(reply, sameKind ? "candidate_pending" : "grant_pending");
    }
    /* sender scope 复查（06 层已保证可信窗口；这里对记账）：windowKey/焦点代际/舞台代际/配置代际。 */
    if (lastFocus.windowKey === null) return denyGrant(reply, "no_focus");
    if (req.windowKey !== lastFocus.windowKey || req.focusGeneration !== lastFocus.focusGeneration) return denyGrant(reply, "focus_stale");
    if (!lastFocus.focused) return denyGrant(reply, "not_focused");
    try { if (focusWindow() !== "focused") return denyGrant(reply, "not_focused"); } catch (e) { return denyGrant(reply, "not_focused"); }
    if (!(roster.stageGeneration > 0)) return denyGrant(reply, "no_stage");
    if (req.stageGeneration !== roster.stageGeneration) return denyGrant(reply, "stage_stale");
    const snap = readDocSafe();
    if (!snap || typeof snap.revision !== "number" || req.configRevision !== snap.revision) return denyGrant(reply, "config_stale");
    if (!safeStrOk(req.windowKey, 120) || !safeStrOk(req.actorKey, 120)) return denyGrant(reply, "scope");
    /* DND 夜段（R1-3）：冻结夜窗 23:00-06:00 恒生效（D2 §4「深夜只允许显式 lateNight」，
     * 与用户 quietHours 配置窗取并集）；care.lateNight 显式例外每夜 key 一次（pause 优先已拦截）。 */
    const night = nightAt(t) || frozenNightAt(t);
    let nightKey = null;
    if (night) {
      const lateOk = kind === "lateNight" && snap && snap.doc && pc4IsPlainObject(snap.doc.care) && snap.doc.care.lateNight === true;
      if (!lateOk) return denyGrant(reply, "dnd");
      if (nightUsedKey === night.key) return denyGrant(reply, "night_used");
      nightKey = night.key;   // 仅在有效 displayed ack 后真正消费（防止冷却/取消白烧整晚唯一一次例外）
    }
    /* 冷却（displayed 起算）与保守锁取较大者；再过应用级 globalAutoGap。 */
    const cd = kindCd[PC4_CD_BASE[kind]] || null;
    const blockUntil = Math.max(cd.cooldownUntil, cd.lockUntil);
    if (t < blockUntil) return denyGrant(reply, "cooldown");
    if (lastGlobalDisplayAt > 0 && t - lastGlobalDisplayAt < PC4_GLOBAL_AUTO_GAP_MS) return denyGrant(reply, "gap");
    const grantId = newId("g");
    const lease = {
      grantId: grantId, candidateId: typeof req.candidateId === "string" && req.candidateId ? req.candidateId : req.requestId,
      kind: kind, windowKey: req.windowKey, focusGeneration: req.focusGeneration,
      actorKey: req.actorKey, sid: typeof req.sid === "string" ? req.sid : null,
      turnId: typeof req.turnId === "string" ? req.turnId : null,
      nightKey: nightKey,
      expiresAt: t + PC4_GRANT_TTL_MS,
    };
    leases.set(grantId, lease);
    reply(pc4Rep({ ok: true, grantId: grantId, candidateId: lease.candidateId, kind: kind, expiresAt: lease.expiresAt }));
  }

  function bookDisplay(kind, t) {
    const cd = kindCd[PC4_CD_BASE[kind]] || null;
    cd.cooldownUntil = t + kindMinCooldown(kind);
    cd.lastDisplayAt = t;
    lastGlobalDisplayAt = t;
  }

  function bookConservativeLock(kind, t) {
    const cd = kindCd[PC4_CD_BASE[kind]] || null;
    if (cd) cd.lockUntil = t + PC4_GRANT_TTL_MS + kindMinCooldown(kind);
  }

  function handleAck(req, wc, reply) {
    const t = now();
    const gid = req.grantId;
    if (typeof gid !== "string" || !gid) { reply(pc4Rep({ ok: false, error: "invalid" })); return; }
    if (acked.has(gid)) { sweep(t); reply(pc4Rep({ ok: true, duplicate: true })); return; }   // 幂等：重复 ack 不二次记账
    const lease = leases.get(gid);
    if (!lease) {
      /* 租约已被别的消息先一步 sweep 收走：迟到的 displayed 仍算展示过——消费墓碑里的夜话例外
       *（保守锁 sweep 已记过）；dropped 不消费。 */
      const tomb = nightTomb.get(gid);
      if (tomb) {
        // 只认合法结论：dropped 也到此为止（与租约内口径一致）；其余回执不吃掉墓碑
        if (req.result === "displayed" || req.result === "dropped") nightTomb.delete(gid);
        // 钥匙仍属于当前夜段才消费：跨夜残留的墓碑不得冲掉今夜已用的钥匙
        const night = nightAt(t) || frozenNightAt(t);
        if (req.result === "displayed" && night && night.key === tomb) nightUsedKey = tomb;
      }
      sweep(t);
      reply(pc4Rep({ ok: false, error: "not_found" }));
      return;
    }
    if (lease.expiresAt < t) {
      /* 迟到 ack：先于 sweep 判定，让 expired 分支可达；按丢 ack 同款保守锁后拒绝。 */
      bookConservativeLock(lease.kind, t);
      /* 迟到的 displayed：渲染端确已展示，夜话例外照常消费——「每夜一次」不因回执迟到被绕过。 */
      if (req.result === "displayed" && lease.nightKey) nightUsedKey = lease.nightKey;
      leases.delete(gid);
      sweep(t);
      reply(pc4Rep({ ok: false, error: "expired" }));
      return;
    }
    sweep(t);
    if (req.result === "displayed") {
      /* 焦点代际不符 = 旧窗 ack 无效（T139）：按撤下处理（保守锁），不记 displayed 冷却。 */
      if (req.focusGeneration !== undefined && req.focusGeneration !== lease.focusGeneration) {
        bookConservativeLock(lease.kind, t);
        if (lease.nightKey) nightUsedKey = lease.nightKey;   // 同上：displayed 即消费，冷却不记但例外记
        leases.delete(gid);
        reply(pc4Rep({ ok: false, error: "focus_stale" }));
        return;
      }
      if (lease.nightKey) nightUsedKey = lease.nightKey;
      bookDisplay(lease.kind, t);
    } else if (req.result === "dropped") {
      bookConservativeLock(lease.kind, t);
    } else {
      reply(pc4Rep({ ok: false, error: "invalid" }));
      return;
    }
    leases.delete(gid);
    acked.set(gid, { kind: lease.kind, result: req.result, at: t });
    mapTrim(acked, PC4_ACKED_MAX);
    reply(pc4Rep({ ok: true, duplicate: false, kind: lease.kind, result: req.result }));
  }

  /* ---------- sleep 意图（广播记账，运行态不持久） ---------- */

  function handleSleep(req, wc, reply) {
    const t = now();
    const pk = req.petKey;
    if (!pc4PetKeyValid(pk) || pc4DangerKey(pk)) { reply(pc4Rep({ ok: false, error: "invalid" })); return; }
    if (!safeStrOk(req.intent, 32) || typeof req.on !== "boolean" ||
        typeof req.epoch !== "number" || !Number.isInteger(req.epoch) || req.epoch < 0) {
      reply(pc4Rep({ ok: false, error: "invalid" }));
      return;
    }
    const cur = sleepIntents.get(pk);
    if (cur && req.epoch < cur.epoch) {
      reply(pc4Rep({ ok: false, error: "stale_epoch", sleep: sleepMirror() }));
      return;
    }
    sleepIntents.set(pk, { intent: req.intent, on: req.on, epoch: req.epoch, at: t });
    pushFrame({ protocol: PC4_PROTOCOL, kind: "pc4-sleep", intents: sleepList() });
    reply(pc4Rep({ ok: true, sleep: sleepMirror() }));
  }

  function sleepList() {
    const out = [];
    sleepIntents.forEach(function (v, k) { out.push({ petKey: k, intent: v.intent, on: v.on, epoch: v.epoch }); });
    return out;
  }

  function sleepMirror() {
    const out = {};
    sleepIntents.forEach(function (v, k) { out[k] = { intent: v.intent, on: v.on, epoch: v.epoch, at: v.at }; });
    return out;
  }

  /* ---------- 结构化事件（验证终态复核 + 镜像记账，无台词决策） ---------- */

  /* notifySource 回执 → verified 裁决：complete→verified、budget_limited/paused→paused；
   * 其余（active/未知/缺席/异常）= 未确认（verified:null，绝不信渲染端声称值）。 */
  function verdictOf(src) {
    const status = src && typeof src.status === "string" ? src.status : "";
    if (status === "complete") return { verified: true, goalState: "verified" };
    if (status === "budget_limited" || status === "paused") return { verified: false, goalState: "paused" };
    return { verified: null, goalState: null };
  }

  function handleEvent(req, wc, reply) {
    const t = now();
    sweep(t);
    /* 形状归一：包裹形 {event:{type,…}}（seam/测试与后续接线）与平铺形 {type,…}（runtime
     * :184/:232/:249 生产现状，client pc4Request 原样透传）都收——req 无 event 键但有 type
     * 键时按 {event:req} 处理；两种形状都必须先过上面键集并集白名单，事件类型仍走
     * PC4_EVENT_TYPES 精确表（fail-closed 不变）。 */
    const ev = pc4IsPlainObject(req.event) ? req.event
      : (!Object.prototype.hasOwnProperty.call(req, "event") && typeof req.type === "string" ? req : null);
    if (!pc4IsPlainObject(ev) || PC4_EVENT_TYPES.indexOf(ev.type) < 0) {
      reply(pc4Rep({ ok: false, error: "invalid" }));
      return;
    }
    if (ev.type === "window.focus") {
      if (!safeStrOk(ev.windowKey, 120) || typeof ev.focusGeneration !== "number" || !Number.isInteger(ev.focusGeneration) || ev.focusGeneration < 0) {
        reply(pc4Rep({ ok: false, error: "invalid" }));
        return;
      }
      if (ev.focusGeneration < lastFocus.focusGeneration && ev.windowKey === lastFocus.windowKey) {
        reply(pc4Rep({ ok: true, focusGeneration: lastFocus.focusGeneration, ignored: "stale_generation" }));
        return;
      }
      lastFocus.windowKey = ev.windowKey;
      lastFocus.focusGeneration = ev.focusGeneration;
      lastFocus.focused = ev.focused === true;
      lastFocus.visible = ev.visible === true;
      lastFocus.at = t;
      reply(pc4Rep({ ok: true, focusGeneration: lastFocus.focusGeneration }));
      return;
    }
    if (ev.type === "roster.changed") {
      const keys = Array.isArray(ev.keys) ? ev.keys.filter(function (k) { return pc4PetKeyValid(k) && !pc4DangerKey(k); }) : [];
      if (keys.length > 16) keys.length = 16;
      roster.keys = keys;
      roster.primaryKey = ev.primaryKey === null
        ? null
        : (ev.primaryKey !== undefined && pc4PetKeyValid(ev.primaryKey) ? ev.primaryKey : (keys.length ? keys[0] : null));
      roster.stageGeneration = typeof ev.stageGeneration === "number" && Number.isInteger(ev.stageGeneration) && ev.stageGeneration > 0 ? ev.stageGeneration : roster.stageGeneration + 1;
      roster.at = t;
      reply(pc4Rep({ ok: true, roster: { keys: roster.keys, primaryKey: roster.primaryKey, stageGeneration: roster.stageGeneration } }));
      return;
    }
    if (ev.type === "pause") {
      paused = ev.paused === true;
      reply(pc4Rep({ ok: true, paused: paused }));
      return;
    }
    if (ev.type === "user.activity") {
      lastActivity = { windowKey: typeof ev.windowKey === "string" ? ev.windowKey : null, composing: ev.composing === true, modal: ev.modal === true, activeAt: t };
      reply(pc4Rep({ ok: true }));
      return;
    }
    if (ev.type === "lifecycle") {
      lastLifecycle = { kind: typeof ev.kind === "string" ? ev.kind.slice(0, 32) : "", at: t };
      reply(pc4Rep({ ok: true }));
      return;
    }
    if (ev.type === "task.snapshot" || ev.type === "task.progress" || ev.type === "goal.state") {
      const sid = typeof ev.sid === "string" ? ev.sid.slice(0, 160) : "";
      if (!sid) { reply(pc4Rep({ ok: false, error: "invalid" })); return; }
      if (ev.type === "task.snapshot") taskPhase.set(sid, { phase: typeof ev.phase === "string" ? ev.phase.slice(0, 32) : "", turnId: typeof ev.turnId === "string" ? ev.turnId.slice(0, 160) : "", at: t });
      if (ev.type === "task.progress") taskPhase.set(sid, { phase: typeof ev.progressMarker === "string" ? "progress" : "", turnId: typeof ev.turnId === "string" ? ev.turnId.slice(0, 160) : "", marker: typeof ev.progressMarker === "string" ? ev.progressMarker.slice(0, 160) : "", at: t });
      if (ev.type === "goal.state") goalMirror.set(sid, { status: typeof ev.status === "string" ? ev.status.slice(0, 32) : "", at: t });
      mapTrim(taskPhase, PC4_MIRROR_MAX);
      mapTrim(goalMirror, PC4_MIRROR_MAX);
      reply(pc4Rep({ ok: true }));
      return;
    }
    if (ev.type === "submitted.meta") {
      const key = "sub:" + (typeof ev.sid === "string" ? ev.sid.slice(0, 120) : "") + ":" + (typeof ev.turnId === "string" ? ev.turnId.slice(0, 120) : "") + ":" + (typeof ev.messageId === "string" ? ev.messageId.slice(0, 120) : "");
      if (recentKeys.has(key)) { reply(pc4Rep({ ok: true, dup: true })); return; }
      recentKeys.set(key, t);
      reply(pc4Rep({ ok: true }));
      return;
    }
    /* task.terminal：goal 范围走主进程复核（notifySource DB 管道），turn 范围只记账去重。 */
    const tid = typeof ev.terminalKind === "string" ? ev.terminalKind.slice(0, 32) : "";
    const key = "term:" + (typeof ev.sid === "string" ? ev.sid.slice(0, 120) : "") + ":" + (typeof ev.turnId === "string" ? ev.turnId.slice(0, 120) : "") + ":" + tid + (ev.goalId ? ":" + String(ev.goalId).slice(0, 120) : "");
    if (recentKeys.has(key)) { reply(pc4Rep({ ok: true, dup: true })); return; }
    recentKeys.set(key, t);
    if (ev.isWholeGoal !== true) {
      reply(pc4Rep({ ok: true, event: { type: "task.terminal", sid: ev.sid || null, turnId: ev.turnId || null, terminalKind: tid, verified: null }, confirmed: false }));
      return;
    }
    const goalId = typeof ev.goalId === "string" ? ev.goalId.slice(0, 160) : null;
    const frame = function (v, gs) {
      return { type: "task.terminal", sid: typeof ev.sid === "string" ? ev.sid : null, turnId: typeof ev.turnId === "string" ? ev.turnId : null, goalId: goalId, terminalKind: tid, verified: v, goalState: gs };
    };
    if (!notifySource) {
      reply(pc4Rep({ ok: true, event: frame(null, null), confirmed: false }));
      return;
    }
    let src;
    try { src = notifySource({ sid: typeof ev.sid === "string" ? ev.sid : null, goalId: goalId, turnId: typeof ev.turnId === "string" ? ev.turnId : null }); } catch (e) { src = null; }
    return Promise.resolve(src).then(function (row) {
      const v = verdictOf(row);
      const f = frame(v.verified, v.goalState);
      if (v.verified !== null) pushFrame({ protocol: PC4_PROTOCOL, kind: "pc4-evt", event: f });
      reply(pc4Rep({ ok: true, event: f, confirmed: v.verified !== null }));
    }).catch(function () {
      reply(pc4Rep({ ok: true, event: frame(null, null), confirmed: false }));
    });
  }

  /* ---------- 只读/配置 action ---------- */

  function handleGet(req, wc, reply) {
    try {
      const cur = store.get();
      reply(pc4Rep({
        ok: true, revision: cur.revision, appSessionId: appSessionId(),
        doc: pc4SanitizeForRenderer(cur.doc),   // 复用已读 cur，免二次同步读盘（坐标只留主进程）
        caps: pc4Caps({ focusTracked: !!focusWindow }),
      }));
    } catch (e) {
      /* 损坏/未知 schema：显式错误码回执（corrupt/unsupported_schema），绝不按默认假成功。 */
      reply(pc4Rep({ ok: false, error: e && typeof e.code === "string" ? e.code : "io_error" }));
    }
  }

  function handlePatch(req, wc, reply) {
    const er = req.expectedRevision;
    if (typeof er !== "number" || !Number.isInteger(er) || er < 0) { reply(pc4Rep({ ok: false, error: "invalid", path: "expectedRevision" })); return; }
    if (!pc4IsPlainObject(req.patch)) { reply(pc4Rep({ ok: false, error: "invalid", path: "patch" })); return; }
    return store.set(er, req.patch).then(function (out) {
      if (!out.ok) {
        /* conflict 附权威 doc 同样要裁坐标：渲染端永不见 latitude/longitude。 */
        const safe = Object.assign({}, out);
        if (safe.doc) safe.doc = pc4SanitizeForRenderer(safe.doc);
        reply(pc4Rep(safe));
        return;
      }
      pushFrame({ protocol: PC4_PROTOCOL, kind: "pc4-evt", event: { type: "config.changed", revision: out.revision, changedPaths: Object.keys(req.patch) } });
      /* 回执只带渲染端视图：权威 doc（含坐标）不出主进程。 */
      reply(pc4Rep({ ok: true, revision: out.revision, doc: pc4SanitizeForRenderer(out.doc) }));
    }).catch(function () {
      reply(pc4Rep({ ok: false, error: "io_error" }));
    });
  }

  function handleState(req, wc, reply) {
    const t = now();
    sweep(t);
    let configRevision = -1;
    try {
      const snap = store.peek();
      configRevision = typeof snap.revision === "number" ? snap.revision : -1;
    } catch (e) { configRevision = -1; }
    reply(pc4Rep({
      ok: true, appSessionId: appSessionId(), configRevision: configRevision,
      focusGeneration: lastFocus.focusGeneration,
      roster: { keys: roster.keys, primaryKey: roster.primaryKey, stageGeneration: roster.stageGeneration },
      primary: roster.primaryKey,
      paused: paused,
    }));
  }

  /* ---------- weather / chat fail-closed 桩（P1 冻结接缝） ---------- */

  /* 委托：剥 pc4- 前缀（"pet-lib-pc4-weather-get" → "weather-get"，A06 12-env 冻结接缝）；
   * protocol 是本协调器的传输门（pc4Handle 已校验），转发前剥除——后置服务的键白名单
   * （A06 12-env / A03 13-chat）不含它。兼容两种子服务形态——Promise 式 handle(action, req, wc)
   * （P4 已落）与旧回调式 handle(action, req, wc, reply)；once 守卫保证只回执一次。 */
  function delegateSvc(svc, action, req, wc, reply) {
    if (!svc || typeof svc.handle !== "function") {
      reply(pc4Rep({ ok: false, error: "unavailable", restartRequired: false }));
      return;
    }
    let done = false;
    const once = function (r) {
      if (done) return;
      done = true;
      reply(pc4Rep(r && typeof r === "object" ? r : { ok: false, error: "io_error" }));
    };
    const fwd = {};
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] !== "protocol") fwd[keys[i]] = req[keys[i]];
    }
    let out;
    try { out = svc.handle(action.slice("pet-lib-pc4-".length), fwd, wc, once); } catch (e) {
      if (typeof log === "function") log("pet pc4 delegate failed:", e && e.message);
      once({ ok: false, error: "io_error" });
      return;
    }
    return Promise.resolve(out).then(function (r) {
      if (r && typeof r === "object") once(r);
    }, function () { once({ ok: false, error: "io_error" }); });
  }

  /* ---------- 分发 ---------- */

  function pc4Handle(action, req, wc, reply) {
    if (disposed) { reply(pc4Rep({ ok: false, error: "unavailable", restartRequired: true })); return; }
    if (!req || typeof req !== "object" || Array.isArray(req) || req.protocol !== PC4_PROTOCOL) {
      /* D17：协议不一致不半兼容——停用 4.0 表现，提示完整重启。 */
      reply(pc4Rep({ ok: false, error: "protocol_mismatch", restartRequired: true }));
      return;
    }
    if (typeof action !== "string" || action.indexOf("pet-lib-pc4-") !== 0) {
      reply(pc4Rep({ ok: false, kind: "unsupported", error: "unsupported" }));
      return;
    }
    /* weather-* / chat-*：键契约归后置分片，本层只门 protocol 后透传（缺席 fail-closed 桩）。 */
    if (action.indexOf("pet-lib-pc4-weather-") === 0) {
      delegateSvc(typeof pc4WeatherService === "undefined" ? null : pc4WeatherService, action, req, wc, reply);
      return;
    }
    if (action.indexOf("pet-lib-pc4-chat-") === 0) {
      delegateSvc(typeof pc4ChatService === "undefined" ? null : pc4ChatService, action, req, wc, reply);
      return;
    }
    const allowed = Object.prototype.hasOwnProperty.call(PC4_REQ_KEYS, action) ? PC4_REQ_KEYS[action] : null;
    if (!allowed) { reply(pc4Rep({ ok: false, kind: "unsupported", error: "unsupported" })); return; }
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) { reply(pc4Rep({ ok: false, error: "invalid" })); return; }
    }
    if (action === "pet-lib-pc4-get") return handleGet(req, wc, reply);
    if (action === "pet-lib-pc4-patch") return handlePatch(req, wc, reply);
    if (action === "pet-lib-pc4-sleep") return handleSleep(req, wc, reply);
    if (action === "pet-lib-pc4-grant") return handleGrant(req, wc, reply);
    if (action === "pet-lib-pc4-ack") return handleAck(req, wc, reply);
    if (action === "pet-lib-pc4-event") return handleEvent(req, wc, reply);
    return handleState(req, wc, reply);
  }

  /* dispose：簿记全清（热换/窗口销毁路径）；appSessionId 不清（globalThis 保留跨热换）。 */
  function dispose() {
    disposed = true;
    leases.clear();
    acked.clear();
    sleepIntents.clear();
    taskPhase.clear();
    goalMirror.clear();
    recentKeys.clear();
    nightTomb.clear();
    paused = false;
  }

  return {
    pc4Handle: pc4Handle,
    dispose: dispose,
    /* 测试/集成观察面（只读；非契约）：租约/冷却/镜像簿记。 */
    _internals: {
      leases: leases,
      acked: acked,
      kindCd: kindCd,
      nightTomb: nightTomb,
      state: function () {
        return {
          appSessionId: appSessionId(), paused: paused, lastGlobalDisplayAt: lastGlobalDisplayAt,
          lastFocus: Object.assign({}, lastFocus), roster: Object.assign({}, roster),
          nightUsedKey: nightUsedKey, lastActivity: lastActivity, lastLifecycle: lastLifecycle,
        };
      },
      /* 白盒注入位（租约防御帽测试）：直接登记一条在途租约。 */
      _addLease: function (lease) { leases.set(lease.grantId, lease); },
      _markNightUsed: function (key) { nightUsedKey = key; },
    },
  };
}
