  // ---------- Pet 4.0 陪伴行为纯核心（PC4 Beta · D2 行为状态机；contracts/state-machine.json 冻结常量全盘采纳） ----------
  // 职责（PC4 CONTRACT_LOCK §9 A04）：task/presence/sleep/policy 正交状态归约、工作/闲聊/关怀/梗/梦话
  // 候选排期与门禁、优先级仲裁、冷却与丢 ack 保守锁、DND（本地墙钟静默窗）、grant 租约簿记与上限。
  // 纯度铁律：不触 document/window/Date.now/Math.random、无定时器、无 IPC——一切时间经注入
  // now()（单调毫秒，持续时长一律用它）/ wall()（Date 毫秒，只用于本地墙钟 DND/夜段），一切随机经注入 rng()∈[0,1)。
  // 事件词表（engine.onEvent）：
  //   task.snapshot{sid,turnId,goalId?,phase,subagentCount?,seq,progressMarker?,progressSupported?}
  //   task.progress{sid,turnId,progressMarker,progressSupported} / task.terminal{sid,turnId,kind,verified,isWholeGoal}
  //   goal.state{goalId,status} / user.activity{kind:input|focus|composing|modal, at?} / window.focus{focused,visible}
  //   roster.changed{keys,primaryKey,stageGeneration} / sleep.intent{petKey,intent:manual|auto,on} / sleep.phase{petKey,phase}
  //   submitted.meta{topicId?,memeId?,messageId} / grant.granted{grantId,kind,candidateId,expiresAt} /
  //   grant.denied{kind,reason} / grant.ack.result{grantId,result:displayed|dropped} / config.changed / pause{on} /
  //   lifecycle{kind:boot|resume|suspend|navigation}
  // 效果词表（返回 {effects}，运行时消费者执行）：
  //   {effect:"speak-request", kind, actorKey, semanticId, meta{requestId,...}}   发 grant 用
  //   {effect:"bubble", op:"show"|"clear", actorKey, lines, semanticId?, ttlMs?, priority, requestId?}
  //     show 的 lines 留空：文本由运行时按 semanticId 经语料选择器填充（核心不持语料）；
  //     clear 携带 lines{flavor:1} 只清附加短句，缺 lines 清整颗气泡。
  //   {effect:"status", actorKey, phase}   真实标签投影（事实通道，独立于装饰冷却）
  //   {effect:"anim", actorKey, reqId, animId} / {effect:"cancel", scope:"candidate:<id>"|"grant:<requestId>"}
  // 注入接口：ZU_PC4_CORE.createEngine({now, wall, rng, cfg, lang})；cfg() 返回 V2 行为配置视图
  //   （companion/care/quietHours/sleep 字段，contracts/config.schema.json）。
  // A04' 测试期修复登记（不改公开 API/事件词表/效果词表/冻结常量值）：
  //   FIX-A workChannelFree 增补全局门禁（paused/DND/composing/modal/前台可见）——修复 verified wholeGoal
  //     终态在 pause/DND/输入弹窗/失焦下仍发庆祝发言（违反 D2 §2「终态 flavor 同窗口（非 DND/pause）」、
  //     §3「全局 pause/DND 照常拦截」与 §4「深夜只允许显式 lateNight」）；事实投影（status/clear）不受影响。
  //   FIX-B meme 候选泵发要求存在清醒且非手动睡眠目标（pickActor(true,true) 非空）——修复全员手动睡时
  //     仍发 null actor 梗请求（D2 §2 meme 门禁含 manual sleep）。
  //   FIX-C meme 泵发把 attach 决定写回候选 meta（c.meta.attach）——修复 grant 时的头顶道具动画永不触发
  //     （onGrantGranted 读 cand.meta.attach，而泵发只把 attach 放进 speak-request meta、从未落回候选）。
  // 语义裁决（对 D2 的实现解释，均由测试锁定）：
  //   1) 深夜窗 = 冻结常量 23:00–06:00（本地墙钟），与 quietHours 配置窗（DND 拦截）解耦，默认两者重合。
  //   2) verified=false 的终态只发 status 展示投影：不清 flavor、不庆祝、不记事实去重以外的副作用。
  //   3) 后台 Goal 活跃除抑制 idle 外保守抑制 dream（同属自动装饰性发言）。
  //   4) pendingCandidates=8 上限覆盖 care/meme 候选池；work/idle/dream 走窗口与 deadline 直发 + grant 租约。
  //   5) grant denied 与丢 ack 同按「grantTtl + 该类最短冷却」保守锁；候选保留至自身 TTL，不立即重发。
  //   6) resume 全清未决候选（过期失效）并重钳各窗；navigation 清任务投影。
  //   7) workMode 五档：chatty/quiet 有台词窗，status 只真实标签，animation 加相位动画，off 全关。
  var ZU_PC4_CONSTANTS = {
    workChattyMs: [15000, 40000],
    workQuietMs: [90000, 240000],
    idleNormalMs: [300000, 480000],
    idleLivelyMs: [180000, 420000],
    idleCustomMinFloor: 2,
    idleCustomMinCeil: 120,
    dozeAfterMs: 120000,
    returnAfterMs: 180000,
    sedentaryMs: 1500000,
    stallMs: 480000,
    nightActiveMs: 600000,
    careCooldownMs: 900000,
    memeCooldownMs: 30000,
    globalAutoGapMs: 8000,
    dreamNormalMs: [900000, 1800000],
    dreamLowMs: [1800000, 3600000],
    grantTtlMs: 2000,
    careTtlMs: { sedentary: 120000, lateNight: 120000, stalled: 60000, return: 60000, attach: 6000 },
    memeTtlMs: 3000,
    nightStart: "23:00",
    nightEnd: "06:00",
    maxima: { autoGrantPerApp: 1, bubblePerStage: 1, fxLayerPerWindow: 1, pendingCandidates: 8, bubbleQueue: 6, animationQueue: 8, recentDialogueIds: 20 },
    lru: { activeTasks: 256, terminalDedup: 1024 },
    priorityRank: { fact: 0, manual: 1, terminal: 2, care: 3, work: 4, meme: 5, idle: 6, greeting: 6, weather: 6, dream: 7 }
  };
  // 活跃/忙碌/可判卡相位（V2 词表：success/error/cancelled 只经 task.terminal 事件表达）。
  var ZU_PC4_ACTIVE_PHASES = ["thinking", "typing", "tool", "subagent", "compacting"];
  var ZU_PC4_BUSY_PHASES = ["thinking", "typing", "tool", "subagent", "compacting", "waiting"];
  var ZU_PC4_CARE_KINDS = ["sedentary", "stalled", "return", "lateNight"];
  var ZU_PC4_SLEEP_PHASES = ["awake", "doze", "enter", "loop", "exit"];
  // 相位 → 一次性动画（仅 workMode=animation 档随状态变化发出）。
  var ZU_PC4_PHASE_ANIM = { thinking: "think", typing: "type", tool: "tool", subagent: "subagent", compacting: "compact", waiting: "wait" };

  // 确定性 RNG：mulberry32（32 位种子，输出 [0,1)）；hashSeed：FNV-1a 32 位字符串种子。
  function zuPc4Mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function zuPc4HashSeed(str) {
    var h = 0x811c9dc5;
    var s = String(str == null ? "" : str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  // 本地墙钟静默窗（半开 [start,end)，跨午夜）：quietHours={enabled,start:"HH:MM",end:"HH:MM"}。
  // 只用注入的 wallMs 构造 Date；起止相同视为空窗（配置校验同款拒绝语义），解析失败一律 false。
  function zuPc4DndActive(wallMs, quietHours) {
    if (!quietHours || quietHours.enabled !== true) return false;
    if (typeof wallMs !== "number" || !isFinite(wallMs)) return false;
    var startM = zuPc4ParseHm(quietHours.start), endM = zuPc4ParseHm(quietHours.end);
    if (startM === null || endM === null || startM === endM) return false;
    var d = new Date(wallMs);
    var m = d.getHours() * 60 + d.getMinutes();
    if (startM < endM) return m >= startM && m < endM;
    return m >= startM || m < endM;   // 跨午夜：[23:00,06:00)
  }
  function zuPc4ParseHm(v) {
    if (typeof v !== "string") return null;
    var m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(v);
    return m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) : null;
  }

  // 窗口表（返回副本；off/未知档一律 null = 不排，fail-closed）。
  function zuPc4WorkWindow(mode) {
    var C = ZU_PC4_CONSTANTS;
    if (mode === "chatty") return C.workChattyMs.slice();
    if (mode === "quiet") return C.workQuietMs.slice();
    return null;   // status/animation/off：无台词窗
  }
  function zuPc4IdleWindow(mode, customMin) {
    var C = ZU_PC4_CONSTANTS, MIN = 60000;
    if (mode === "normal") return C.idleNormalMs.slice();
    if (mode === "lively") return C.idleLivelyMs.slice();
    if (mode === "custom") {
      var n = typeof customMin === "number" && isFinite(customMin) ? Math.floor(customMin) : 8;
      if (n < C.idleCustomMinFloor) n = C.idleCustomMinFloor;
      if (n > C.idleCustomMinCeil) n = C.idleCustomMinCeil;
      return [n * MIN, (n + 3) * MIN];
    }
    return null;
  }
  function zuPc4DreamWindow(mode) {
    var C = ZU_PC4_CONSTANTS;
    if (mode === "normal") return C.dreamNormalMs.slice();
    if (mode === "low") return C.dreamLowMs.slice();
    return null;
  }
  // 该类发言的最短冷却（丢 ack / denied 保守锁用：grantTtl + 最短冷却）。
  function zuPc4MinCooldownMs(kind) {
    var C = ZU_PC4_CONSTANTS;
    if (kind === "work" || kind === "terminal") return C.workChattyMs[0];
    if (kind === "idle" || kind === "greeting") return C.idleLivelyMs[0];
    if (kind === "meme") return C.memeCooldownMs;
    if (kind === "dream") return C.dreamNormalMs[0];
    if (ZU_PC4_CARE_KINDS.indexOf(kind) >= 0) return C.careCooldownMs;
    return 0;
  }

  var ZU_PC4_CORE = (function () {
    var C = ZU_PC4_CONSTANTS;

    // 有界 LRU（键数组 + seen 表，满则逐最旧）：任务投影 / 终态去重 / meme messageId / 动画去重共用。
    function newLru(max) { return { keys: [], seen: {}, max: max }; }
    function lruHas(l, k) { return l.seen[k] === 1; }
    function lruAdd(l, k) {
      var at = l.keys.indexOf(k);
      if (at >= 0) l.keys.splice(at, 1);
      l.keys.push(k);
      l.seen[k] = 1;
      while (l.keys.length > l.max) { var old = l.keys.shift(); delete l.seen[old]; }
    }

    function createEngine(opts) {
      var o = opts || {};
      var nowF = typeof o.now === "function" ? o.now : function () { return 0; };
      var wallF = typeof o.wall === "function" ? o.wall : function () { return 0; };
      var rngF = typeof o.rng === "function" ? o.rng : zuPc4Mulberry32(1);
      var cfgF = typeof o.cfg === "function" ? o.cfg : function () { return {}; };

      // ---- 引擎状态（全部单调毫秒；无任何宿主环境引用） ----
      var s = {
        seq: 0,               // 引擎内请求序号：requestId/reqId 生成
        lang: o.lang === "en" ? "en" : "zh",
        paused: false,
        primarySid: null,
        tasks: {}, taskKeys: [],
        goals: {}, goalActive: false,
        presence: { hadSignal: false, focused: false, visible: false, lastActivityAt: 0, composing: false, modal: false, awaySince: null },
        work: { lastAckAt: null, nextAt: null, awaiting: null },
        idle: { deadline: null, kind: null, awaiting: null },
        bootGreetPending: true,
        sedentaryStartAt: null, sedentaryFired: false,
        night: { startAt: null, currentKey: null, firedKey: null },
        candidates: [],        // care/meme 候选池（≤ maxima.pendingCandidates）
        leases: {},            // requestId → {kind, candidate, expiresAt, done}
        locks: {},             // kind → 保守锁到期（单调 ms）
        careUntil: null, memeUntil: null, lastAutoDisplayAt: null,
        memeSeen: newLru(C.lru.terminalDedup),
        termSeen: newLru(C.lru.terminalDedup),
        animSeen: newLru(C.maxima.animationQueue),
        sleepPets: {}, roster: { keys: [], primaryKey: null, generation: null },
        speakerCursor: 0,
        taskSpeaker: null,    // 未设 primaryKey 时的任务当值 { sid, turnId, actorKey }（按轮点名，见 taskActor）
        dream: { deadline: null, fired: false, awaiting: null }
      };

      // ---- 基础视图 ----
      function cfgView() {
        var c = cfgF() || {};
        return { companion: c.companion || {}, care: c.care || {}, quiet: c.quietHours || {}, sleep: c.sleep || {} };
      }
      function isDndNow(cv) { return zuPc4DndActive(wallF(), cv.quiet); }
      function inNightNow() {
        return zuPc4DndActive(wallF(), { enabled: true, start: C.nightStart, end: C.nightEnd });
      }
      function nightKeyNow() {
        var d = new Date(wallF());
        var h = d.getHours();
        if (h >= 23) return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
        if (h < 6) {
          var midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - 86400000;
          var pd = new Date(midnight);
          return pd.getFullYear() + "-" + pd.getMonth() + "-" + pd.getDate();
        }
        return null;   // 夜段 key = 23:00 所在日期
      }
      function sampleInt(lo, hi) {
        if (!(hi >= lo)) return lo;
        return lo + Math.floor(rngF() * (hi - lo + 1));
      }
      function presenceState(t) {
        var p = s.presence;
        if (!p.hadSignal) return "unknown";
        if (!p.focused || !p.visible) return "away";
        return (t - p.lastActivityAt) <= C.dozeAfterMs ? "active" : "idle";
      }
      function busyCount() {
        var n = 0;
        for (var i = 0; i < s.taskKeys.length; i++) {
          var rec = s.tasks[s.taskKeys[i]];
          if (rec && ZU_PC4_BUSY_PHASES.indexOf(rec.phase) >= 0) n++;
        }
        return n;
      }
      function hasUnknownTask() {
        for (var i = 0; i < s.taskKeys.length; i++) {
          var rec = s.tasks[s.taskKeys[i]];
          if (rec && rec.phase === "unknown") return true;
        }
        return false;
      }
      function hasWaitingTask() {
        for (var i = 0; i < s.taskKeys.length; i++) {
          var rec = s.tasks[s.taskKeys[i]];
          if (rec && rec.phase === "waiting") return true;
        }
        return false;
      }
      function primaryTask() { return s.primarySid ? (s.tasks[s.primarySid] || null) : null; }
      function isManualAsleep(rec) {
        return !!(rec && rec.intent === "manual" && (rec.phase === "enter" || rec.phase === "loop" || rec.phase === "exit"));
      }
      function petKeysAll() {
        var keys = s.roster.keys.slice();
        if (!keys.length) {
          for (var k in s.sleepPets) if (Object.prototype.hasOwnProperty.call(s.sleepPets, k)) keys.push(k);
        }
        return keys;
      }
      // 发言目标选择：显式设置了 primaryKey 且在场则优先它（睡着/不可用自动兜底）；
      // 未设 primaryKey（或不在场）时在所有在场清醒伙伴间 round-robin 轮流发言/做动作。
      function actorBlocked(key, awakeOnly, excludeManual) {
        var rec = s.sleepPets[key];
        if (excludeManual && isManualAsleep(rec)) return true;
        return !!(awakeOnly && rec && rec.phase !== "awake");
      }
      function pickActor(awakeOnly, excludeManual) {
        var keys = petKeysAll();
        if (!keys.length) return null;
        var pref = s.roster.primaryKey;
        var hasPref = !!(pref && keys.indexOf(pref) >= 0);
        if (hasPref) {
          var ordered = [pref];
          for (var i = 0; i < keys.length; i++) if (keys[i] !== pref) ordered.push(keys[i]);
          for (var j = 0; j < ordered.length; j++) {
            if (actorBlocked(ordered[j], awakeOnly, excludeManual)) continue;
            return ordered[j];
          }
          return null;
        }
        var n = keys.length;
        var start = ((s.speakerCursor || 0) % n + n) % n;
        for (var step = 0; step < n; step++) {
          var idx = (start + step) % n;
          var key = keys[idx];
          if (actorBlocked(key, awakeOnly, excludeManual)) continue;
          s.speakerCursor = (idx + 1) % n;
          return key;
        }
        return null;
      }
      // 任务当值（未设 primaryKey 时按轮点名）：同一轮任务（sid + turnId）的状态标签、工作台词与
      // 终态标签都落在同一只伙伴身上——标签与台词连贯，观感同基线的单演员；下一轮才换下一只，
      // 非首位伙伴（如第三方宠物）不再永远沉默。一次性气泡（闲聊/关怀/表情包）仍由 pickActor 逐次轮换。
      // 当值被手动哄睡或离场时换人；换人时给上一只发空相位，收掉它的常驻标签。
      function taskActor(rec, fx) {
        if (!rec) return pickActor(false, true);
        var keys = petKeysAll();
        var pref = s.roster.primaryKey;
        var cur = s.taskSpeaker;
        if (pref && keys.indexOf(pref) >= 0) {
          // 显式主伙伴在场：它就是本轮当值。轮值伙伴身上的常驻标签要收掉，否则主伙伴解除后会残留
          var pinned = pickActor(false, true);
          if (cur && typeof cur.actorKey === "string" && cur.actorKey !== pinned) fx.push({ effect: "status", actorKey: cur.actorKey, phase: "" });
          s.speakerCursor = (keys.indexOf(pinned) + 1) % keys.length;   // 解除主伙伴后，下一轮从主伙伴之后的那只接续
          s.taskSpeaker = { sid: rec.sid, turnId: rec.turnId, actorKey: pinned };
          return pinned;
        }
        // 轮次号还没到（快照暂不带 turnId）时定下的当值，等轮次号到了不算换轮
        if (cur && cur.sid === rec.sid && (cur.turnId === rec.turnId || cur.turnId === null) && typeof cur.actorKey === "string" &&
            keys.indexOf(cur.actorKey) >= 0 && !actorBlocked(cur.actorKey, false, true)) {
          cur.turnId = rec.turnId;
          return cur.actorKey;
        }
        var next = pickActor(false, true);
        if (cur && typeof cur.actorKey === "string" && cur.actorKey !== next) fx.push({ effect: "status", actorKey: cur.actorKey, phase: "" });
        s.taskSpeaker = { sid: rec.sid, turnId: rec.turnId, actorKey: next };
        return next;
      }
      // 无副作用的可用演员存在性判定（供 idleEligible / snapshot 只读查询用，不推进 speakerCursor）
      function hasActor(awakeOnly, excludeManual) {
        var keys = petKeysAll();
        for (var i = 0; i < keys.length; i++) {
          if (actorBlocked(keys[i], awakeOnly, excludeManual)) continue;
          return true;
        }
        return false;
      }
      function pickSleepActor() {
        var loop = [];
        var keys = petKeysAll();
        for (var i = 0; i < keys.length; i++) {
          var rec = s.sleepPets[keys[i]];
          if (rec && rec.phase === "loop") loop.push(keys[i]);
        }
        var pref = s.roster.primaryKey;
        if (pref && loop.indexOf(pref) >= 0) return pref;
        return loop.length ? loop[0] : null;
      }
      function autoGapOk(t) { return s.lastAutoDisplayAt === null || (t - s.lastAutoDisplayAt) >= C.globalAutoGapMs; }
      function lockOk(kind, t) { return !(s.locks[kind] && t < s.locks[kind]); }

      // ---- 效果与租约 ----
      function newReq() { return "r" + (++s.seq); }
      function pushAnim(fx, actorKey, animId, dedupeKey) {
        if (!animId || !actorKey) return;
        if (dedupeKey) {
          if (lruHas(s.animSeen, dedupeKey)) return;
          lruAdd(s.animSeen, dedupeKey);
        }
        fx.push({ effect: "anim", actorKey: actorKey, reqId: "a" + (++s.seq), animId: animId });
      }
      function speakReq(kind, actorKey, semanticId, meta) {
        var m = { requestId: newReq() };
        for (var k in meta) if (Object.prototype.hasOwnProperty.call(meta, k)) m[k] = meta[k];
        return { effect: "speak-request", kind: kind, actorKey: actorKey || null, semanticId: semanticId || kind, meta: m };
      }
      function issueLease(rid, kind, candidate, t, actorKey) {
        s.leases[rid] = { kind: kind, candidate: candidate || null, actorKey: actorKey || null, expiresAt: t + C.grantTtlMs, done: false };
        if (candidate) candidate.lease = rid;
      }
      function clearAwaiting(rid) {
        if (s.work.awaiting === rid) s.work.awaiting = null;
        if (s.idle.awaiting === rid) s.idle.awaiting = null;
        if (s.dream.awaiting === rid) s.dream.awaiting = null;
      }
      // 丢 ack / denied 保守锁：grantTtl + 该类最短冷却（自租约到期/拒绝时刻起）。
      function applyConservativeLock(kind, fromT) {
        var until = fromT + C.grantTtlMs + zuPc4MinCooldownMs(kind);
        if (!s.locks[kind] || s.locks[kind] < until) s.locks[kind] = until;
        return until;
      }
      function ttlOfKind(kind) {
        if (kind === "meme") return C.memeTtlMs;
        if (kind === "dream") return C.careTtlMs.attach;
        if (ZU_PC4_CARE_KINDS.indexOf(kind) >= 0) return C.careTtlMs.attach;
        if (kind === "terminal") return 10000;   // 实现选择（V1 终态气泡同款），下一终态/状态切换提前清
        return null;                             // work/idle/greeting：常驻至清理或替换
      }

      // ---- 候选池（care/meme；每类仅最新 1 个，全局 ≤8，满时逐低保高） ----
      function candidateById(id) {
        for (var i = 0; i < s.candidates.length; i++) if (s.candidates[i].id === id) return s.candidates[i];
        return null;
      }
      function removeCandidate(c, fx) {
        var at = s.candidates.indexOf(c);
        if (at < 0) return;
        s.candidates.splice(at, 1);
        if (fx) fx.push({ effect: "cancel", scope: "candidate:" + c.id });
        if (c.lease && s.leases[c.lease] && !s.leases[c.lease].done) {
          if (fx) fx.push({ effect: "cancel", scope: "grant:" + c.lease });
        }
        for (var i = 0; i < s.taskKeys.length; i++) {
          var rec = s.tasks[s.taskKeys[i]];
          if (rec && rec.stallCandidateId === c.id) rec.stallCandidateId = null;
        }
      }
      function createCandidate(kind, ttl, meta, t) {
        var rank = C.priorityRank[kind] != null ? C.priorityRank[kind] : 9;
        if (s.candidates.length >= C.maxima.pendingCandidates) {
          var worst = null;
          for (var i = 0; i < s.candidates.length; i++) {
            var c0 = s.candidates[i];
            var r0 = C.priorityRank[c0.kind] != null ? C.priorityRank[c0.kind] : 9;
            if (!worst || r0 > (C.priorityRank[worst.kind] != null ? C.priorityRank[worst.kind] : 9)) worst = c0;
          }
          if (worst && rank < (C.priorityRank[worst.kind] != null ? C.priorityRank[worst.kind] : 9)) removeCandidate(worst, null);
          else return null;   // 满且新候选优先级不更高：丢弃新候选
        }
        for (var j = s.candidates.length - 1; j >= 0; j--) {
          if (s.candidates[j].kind === kind) removeCandidate(s.candidates[j], null);   // 每类候选仅最新 1 个
        }
        var c = { id: "c" + (++s.seq), kind: kind, createdAt: t, expiresAt: t + ttl, meta: meta || {}, lease: null, noRetryUntil: 0 };
        s.candidates.push(c);
        return c;
      }

      // ---- 睡眠 ----
      function petRec(key) {
        if (!s.sleepPets[key]) s.sleepPets[key] = { intent: "auto", phase: "awake" };
        return s.sleepPets[key];
      }
      function wakeDozePets() {
        for (var k in s.sleepPets) {
          if (!Object.prototype.hasOwnProperty.call(s.sleepPets, k)) continue;
          var rec = s.sleepPets[k];
          if (rec.intent === "auto" && rec.phase === "doze") rec.phase = "awake";   // auto doze 被活动/新任务唤醒
        }
      }

      // ---- 事件归约 ----
      // 记下刚离开的轮次号（最近 8 轮）：迟到的旧轮进度、旧轮终态据此识别
      function rememberTurn(rec, oldTurnId) {
        if (typeof oldTurnId !== "string" || !oldTurnId) return;
        if (!rec.turnHist) rec.turnHist = [];
        rec.turnHist.push(oldTurnId);
        if (rec.turnHist.length > 8) rec.turnHist.shift();
      }
      function isStaleTurn(rec, turnId) {
        return !!(rec && typeof turnId === "string" && turnId && rec.turnId !== turnId && rec.turnHist && rec.turnHist.indexOf(turnId) >= 0);
      }

      function onTaskSnapshot(evt, t, cv, fx) {
        var sid = typeof evt.sid === "string" ? evt.sid : "";
        if (!sid) return;
        var rec = s.tasks[sid];
        var hasSeq = typeof evt.seq === "number" && isFinite(evt.seq);
        if (rec && hasSeq && rec.seq !== null && evt.seq <= rec.seq) return;   // 迟到/重复快照不改状态
        var busyBefore = busyCount() > 0;
        if (!rec) {
          rec = { sid: sid, turnId: null, goalId: null, phase: "unknown", subagentCount: 0,
            progressSupported: false, progressMarker: undefined, stallSince: null, stallFired: false, stallCandidateId: null, seq: null, turnHist: [] };
          s.tasks[sid] = rec;
          s.taskKeys.push(sid);
          while (s.taskKeys.length > C.lru.activeTasks) {
            var old = s.taskKeys.shift();
            if (old !== sid) delete s.tasks[old];
          }
        }
        s.primarySid = sid;
        if (hasSeq) rec.seq = evt.seq;
        var turnChanged = typeof evt.turnId === "string" && !!evt.turnId && rec.turnId !== null && rec.turnId !== evt.turnId;
        if (turnChanged) rememberTurn(rec, rec.turnId);
        if (typeof evt.turnId === "string" && evt.turnId) rec.turnId = evt.turnId;
        if (typeof evt.goalId === "string" && evt.goalId) rec.goalId = evt.goalId;
        var prevPhase = rec.phase;
        rec.phase = typeof evt.phase === "string" ? evt.phase : "unknown";
        if (typeof evt.subagentCount === "number" && isFinite(evt.subagentCount)) rec.subagentCount = evt.subagentCount;
        if (evt.progressSupported === true) rec.progressSupported = true;
        if (evt.progressMarker !== undefined && evt.progressMarker !== rec.progressMarker) {
          rec.progressMarker = evt.progressMarker;
          rec.stallSince = t;
          rec.stallFired = false;
          cancelStallCandidate(rec, fx);
        }
        if (turnChanged) {
          rec.stallSince = t;
          rec.stallFired = false;
          cancelStallCandidate(rec, fx);
        }
        // 真实标签投影：off 档关掉整个工作气泡；status/animation/chatty/quiet 都投影且不受装饰冷却限制
        var mode = cv.companion.workMode;
        if (mode !== "off" && rec.phase !== prevPhase) {
          var tActor = taskActor(rec, fx);
          fx.push({ effect: "status", actorKey: tActor, phase: rec.phase });
          if (mode === "animation") pushAnim(fx, tActor, ZU_PC4_PHASE_ANIM[rec.phase], sid + ":" + rec.turnId + ":" + rec.phase);
        }
        // 离开可判相位（waiting/终态间/空闲）即取消该任务的卡住 episode
        if (ZU_PC4_ACTIVE_PHASES.indexOf(rec.phase) < 0) {
          cancelStallCandidate(rec, fx);
          rec.stallSince = null;
          rec.stallFired = false;
        }
        var busyAfter = busyCount() > 0;
        if (busyAfter && !busyBefore) {
          wakeDozePets();
          s.idle.deadline = null;
          s.dream.deadline = null;
        }
        if (!busyAfter && busyBefore) {
          for (var i = 0; i < s.taskKeys.length; i++) {
            var r2 = s.tasks[s.taskKeys[i]];
            if (r2) { cancelStallCandidate(r2, fx); r2.stallSince = null; r2.stallFired = false; }
          }
          s.night.startAt = null;
        }
        // 首个合格工作状态排一次窗；其后由 displayed ack 重采样（D2 §2 Work flavor）
        var w = zuPc4WorkWindow(cv.companion.workMode);
        if (busyAfter && s.work.nextAt === null && s.work.awaiting === null && w) {
          s.work.nextAt = t + sampleInt(w[0], w[1]);
        }
      }

      function cancelStallCandidate(rec, fx) {
        if (!rec.stallCandidateId) return;
        var c = candidateById(rec.stallCandidateId);
        if (c) removeCandidate(c, fx);
        rec.stallCandidateId = null;
      }

      function onTaskProgress(evt, t, cv, fx) {
        var rec = typeof evt.sid === "string" ? s.tasks[evt.sid] : null;
        if (!rec || evt.sid !== s.primarySid) return;   // 卡住只判前台当前任务
        // 旧轮的进度迟到：整条忽略——不改轮次号（否则当前轮的终态会被误判成旧终态），也不动卡住计时
        if (isStaleTurn(rec, evt.turnId)) return;
        if (typeof evt.turnId === "string" && evt.turnId && rec.turnId && evt.turnId !== rec.turnId) {
          rememberTurn(rec, rec.turnId);
          rec.turnId = evt.turnId;
          rec.stallSince = t;
          rec.stallFired = false;
          cancelStallCandidate(rec, fx);
        }
        rec.progressSupported = evt.progressSupported === true;
        if (evt.progressMarker !== undefined && evt.progressMarker !== rec.progressMarker) {
          rec.progressMarker = evt.progressMarker;
          rec.stallSince = t;          // 进展恢复：时钟重置 + 立即取消候选
          rec.stallFired = false;
          cancelStallCandidate(rec, fx);
        } else if (rec.stallSince === null && ZU_PC4_ACTIVE_PHASES.indexOf(rec.phase) >= 0) {
          rec.stallSince = t;
        }
      }

      function onTaskTerminal(evt, t, cv, fx) {
        var kind = evt.kind;
        if (kind !== "success" && kind !== "error" && kind !== "cancelled") return;
        var sid = typeof evt.sid === "string" ? evt.sid : "";
        var turnId = typeof evt.turnId === "string" ? evt.turnId : "";
        if (!sid || !turnId) return;
        var dkey = sid + ":" + turnId + ":" + kind;
        if (lruHas(s.termSeen, dkey)) return;   // 同终态一次（LRU 有界）
        lruAdd(s.termSeen, dkey);
        var verified = evt.verified === true;
        /* C2：后台会话终态不投影不装饰（D2——其他会话只聚合计数，不冒充当前任务标签）；
         * 事实去重已记账，前台标签纠偏由下一次 task.snapshot 完成。 */
        if (sid !== s.primarySid) return;
        var mode = cv.companion.workMode;
        var rec = s.tasks[sid];
        // 上一轮的终态晚于下一轮快照到达：不把终态标签盖到下一轮当值头上，也不为此重新挑演员；
        // 没见过的轮次的终态照常投影
        var staleTurn = isStaleTurn(rec, turnId);
        var actor = null;
        if (!staleTurn) actor = taskActor(rec, fx);
        if (mode !== "off" && !staleTurn) {
          // 展示投影（含未验证终态）：真实标签通道，独立于装饰冷却
          fx.push({ effect: "status", actorKey: actor, phase: kind });
          if (verified && (kind === "success" || kind === "error")) {
            pushAnim(fx, actor, kind === "success" ? "cheer" : "error", dkey + ":anim");
          }
        }
        if (!verified) return;   // 裁决 2：未验证终态只投影，不作事实
        // 事实：清不兼容旧 flavor（成功后不残留庆祝句/工作碎碎念）
        if (!staleTurn) fx.push({ effect: "bubble", op: "clear", actorKey: actor, lines: { flavor: 1 } });
        if (rec && rec.turnId === turnId) {
          rec.phase = "idle";    // 该轮结束，等下一快照修正；busy 判定随之回落
          rec.stallSince = null;
          rec.stallFired = false;
          cancelStallCandidate(rec, fx);
        }
        // verified terminal 表现（优先级 2）：仅 wholeGoal 且工作通道空闲；人格仍受 work 冷却（D2 §2）
        if (evt.isWholeGoal === true && (kind === "success" || kind === "error") && workChannelFree(t, cv)) {
          if (actor === null) actor = taskActor(rec, fx);   // 旧一轮的 wholeGoal 终态：只有台词需要演员
          var req = speakReq("terminal", actor, "terminal:" + kind, { terminalKind: kind, sid: sid, turnId: turnId });
          fx.push(req);
          issueLease(req.meta.requestId, "terminal", null, t, req.actorKey);
          s.work.awaiting = req.meta.requestId;
          s.work.nextAt = null;
        }
      }

      function workChannelFree(t, cv) {
        // FIX-A：终态庆祝同受 work flavor 全局门禁（D2 §2/§3/§4，见文件头登记）
        if (s.paused || isDndNow(cv) || s.presence.composing || s.presence.modal) return false;
        if (!s.presence.focused || !s.presence.visible) return false;
        var w = zuPc4WorkWindow(cv.companion.workMode);
        if (!w || s.work.awaiting) return false;
        if (s.work.nextAt !== null && t < s.work.nextAt) return false;   // 冷却窗未到（含 sampled 窗口）
        if (s.work.lastAckAt !== null && t < s.work.lastAckAt + w[0]) return false;
        if (!autoGapOk(t)) return false;      // C1：应用级 8s 间隔对终态句同锁（R2-C1 补全）
        if (inNightNow()) return false;       // C1：深夜只允许显式 lateNight（D2 §4，装饰性终态句不豁免）
        return lockOk("work", t);
      }

      function onGoalState(evt) {
        var gid = typeof evt.goalId === "string" ? evt.goalId : "";
        if (!gid) return;
        s.goals[gid] = evt.status;
        var active = false;
        for (var k in s.goals) {
          if (Object.prototype.hasOwnProperty.call(s.goals, k) && s.goals[k] === "active") { active = true; break; }
        }
        s.goalActive = active;   // 后台 Goal 活跃 → 保守抑制 idle/dream（裁决 3）
      }

      function onActivity(evt, t, cv, fx) {
        var at = typeof evt.at === "number" && isFinite(evt.at) ? evt.at : t;
        s.presence.hadSignal = true;
        if (evt.kind === "composing") s.presence.composing = true;
        else if (evt.kind === "input") { s.presence.composing = false; s.presence.modal = false; }
        else if (evt.kind === "modal") s.presence.modal = true;
        wakeDozePets();   // 任何受信活动唤醒 auto doze（手动睡眠不受影响）
        if (at - s.presence.lastActivityAt > C.dozeAfterMs) s.sedentaryStartAt = null;   // 真实休息重置久坐段
        if (at >= s.presence.lastActivityAt) s.presence.lastActivityAt = at;
      }

      function onFocus(evt, t, cv, fx) {
        s.presence.hadSignal = true;
        var wasPresent = s.presence.focused && s.presence.visible;
        s.presence.focused = evt.focused === true;
        s.presence.visible = evt.visible !== false;
        var present = s.presence.focused && s.presence.visible;
        if (wasPresent && !present) {
          s.presence.awaySince = t;          // 离开 epoch 开始
          s.idle.deadline = null;
          s.dream.deadline = null;
        } else if (!wasPresent && present) {
          var awayDur = s.presence.awaySince === null ? 0 : t - s.presence.awaySince;
          s.presence.awaySince = null;       // 每 epoch 只评估一次
          s.presence.lastActivityAt = t;     // 焦点回归计入受信焦点活动
          s.sedentaryStartAt = null;         // 离开重置久坐段
          wakeDozePets();
          if (awayDur > C.returnAfterMs) {   // 严格 > 180s（S05 边界）
            var care = cv.care;
            if (care.enabled === true && care.returnGreeting === true && !s.paused && !isDndNow(cv)) {
              createCandidate("return", C.careTtlMs.return, { awayMs: awayDur }, t);
            }
          }
        }
      }

      function onSleepIntent(evt, t, cv, fx) {
        var key = typeof evt.petKey === "string" ? evt.petKey : "";
        if (!key) return;
        var rec = petRec(key);
        var manual = evt.intent === "manual";
        var on = evt.on === true;
        if (manual) {
          rec.intent = "manual";
          if (on) {
            if (rec.phase === "awake" || rec.phase === "doze") {
              rec.phase = "enter";
              pushAnim(fx, key, "sleep-enter", null);
            }
          } else if (rec.phase === "enter" || rec.phase === "loop" || rec.phase === "exit") {
            rec.phase = "exit";            // 显式唤醒（manual 只认显式 wake/下场）
            pushAnim(fx, key, "sleep-exit", null);
          }
        } else {
          rec.intent = "auto";
          if (!on && rec.phase === "doze") rec.phase = "awake";
        }
      }

      function onSleepPhase(evt) {
        var key = typeof evt.petKey === "string" ? evt.petKey : "";
        if (!key) return;
        var phase = evt.phase;
        if (ZU_PC4_SLEEP_PHASES.indexOf(phase) < 0) return;
        petRec(key).phase = phase;   // 运行时上报动画里程碑（enter→loop / exit→awake）
      }

      function onSubmittedMeta(evt, t, cv, fx) {
        var memeId = typeof evt.memeId === "string" ? evt.memeId : "";
        if (!memeId || cv.companion.memeMode !== "enabled") return;   // manual/off：自动梗不出
        var dkey = "msg:" + (typeof evt.messageId === "string" && evt.messageId ? evt.messageId : memeId);
        if (lruHas(s.memeSeen, dkey)) return;   // 同 messageId 一次
        lruAdd(s.memeSeen, dkey);
        if (s.paused || isDndNow(cv) || s.presence.composing || s.presence.modal || hasWaitingTask()) return;
        createCandidate("meme", C.memeTtlMs, { memeId: memeId, topicId: typeof evt.topicId === "string" ? evt.topicId : null }, t);
      }

      function onGrantGranted(evt, t, cv, fx) {
        var rid = typeof evt.candidateId === "string" ? evt.candidateId : evt.grantId;
        var lease = (typeof rid === "string" && s.leases[rid]) || null;
        if (!lease || lease.done) return;   // 未知/过期租约：stale，一律忽略（S09 stale ack 同款）
        var kind = lease.kind;
        if (grantedQueue.length >= C.maxima.bubbleQueue) {
          // 展示队列有界（≤6）：溢出按拒收处理 + 保守锁，不静默排队
          lease.done = true;
          delete s.leases[rid];   // R2-03
          if (lease.candidate) { lease.candidate.lease = null; lease.candidate.noRetryUntil = applyConservativeLock(kind, t); }
          clearAwaiting(rid);
          fx.push({ effect: "cancel", scope: "grant:" + rid });
          return;
        }
        grantedQueue.push({ grantId: evt.grantId, kind: kind, requestId: rid });
        var actor = lease.actorKey || (lease.candidate && lease.candidate.actorKey) || null;
        // 点名之后到授予之间被手动哄睡或已离场：梦话之外的类型换一只清醒可用的，不让手动睡着的伙伴表演
        if (kind !== "dream" && (typeof actor !== "string" || petKeysAll().indexOf(actor) < 0 || actorBlocked(actor, false, true))) {
          var named = actor;   // 点名的那一只
          actor = pickActor(true, true);
          // 工作台词或终态台词改派后，本轮余下的状态标签也跟着落到新对象上（旧当值睡下了，它的标签一并收掉）。
          // 当值已经换到别的轮次（下一轮快照先到）时不动它
          if ((kind === "work" || kind === "terminal") && s.taskSpeaker && s.taskSpeaker.actorKey === named) {
            fx.push({ effect: "status", actorKey: named, phase: "" });
            s.taskSpeaker.actorKey = actor;
          }
        }
        if (kind === "dream") actor = pickSleepActor() || actor;
        var cand = lease.candidate;
        var semanticId = cand && cand.semanticId ? cand.semanticId : kind;
        fx.push({
          effect: "bubble", op: "show", actorKey: actor,
          lines: {}, semanticId: semanticId,
          ttlMs: ttlOfKind(kind), priority: C.priorityRank[kind] != null ? C.priorityRank[kind] : 9,
          requestId: rid
        });
        if (kind === "meme" && cand && cand.meta && cand.meta.attach) {
          pushAnim(fx, actor, "meme-prop", "meme:" + cand.meta.memeId);   // 工作中只头顶附加道具，不抢姿态
        }
      }

      var grantedQueue = [];   // granted 未 ack 的展示队列（≤ maxima.bubbleQueue）

      function onAckResult(evt, t, cv, fx) {
        var gid = evt.grantId;
        var at = -1;
        for (var i = 0; i < grantedQueue.length; i++) if (grantedQueue[i].grantId === gid) { at = i; break; }
        if (at < 0) return;   // 未知/重复/迟到 ack：幂等忽略，不重放
        var entry = grantedQueue.splice(at, 1)[0];
        var kind = entry.kind;
        var rid = entry.requestId;
        var lease = s.leases[rid];
        if (lease) { lease.done = true; delete s.leases[rid]; }   // R2-03：结论闭环即删（防尸体无界增长）
        var cand = lease && lease.candidate;
        if (evt.result === "displayed") {
          s.lastAutoDisplayAt = t;   // 应用级 8s 自动间隔从实际展示起算（所有自动类共享）
          if (kind === "work" || kind === "terminal") {
            s.work.lastAckAt = t;
            s.work.awaiting = null;
            s.work.nextAt = resampleWork(t, cv.companion.workMode);
          } else if (kind === "idle" || kind === "greeting") {
            s.idle.awaiting = null;
            s.idle.deadline = null;   // 资格仍成立时由 tick 重排下一条（恢复重排、不补播）
          } else if (ZU_PC4_CARE_KINDS.indexOf(kind) >= 0) {
            s.careUntil = t + C.careCooldownMs;   // 四类关怀共享 15min，从实际展示起算
            if (kind === "sedentary") { s.sedentaryStartAt = t; s.sedentaryFired = false; }   // ack 后本段重计
          } else if (kind === "meme") {
            s.memeUntil = t + C.memeCooldownMs;   // ≥30s，从实际展示起算
          } else if (kind === "dream") {
            s.dream.fired = true;      // 本睡眠段所有睡宠共一次
            s.dream.awaiting = null;
            s.dream.deadline = null;
          }
        } else {
          // dropped：无冷却记账；保守锁防紧循环重试；候选保留至自身 TTL
          var until = applyConservativeLock(kind, t);
          if (cand) { cand.lease = null; cand.noRetryUntil = until; }
          clearAwaiting(rid);
        }
        if (cand) removeCandidate(cand, null);   // 已有结论的候选出池（cancel 无 fx：结论已闭环）
      }

      function resampleWork(t, mode) {
        var w = zuPc4WorkWindow(mode);
        if (!w) return null;
        var base = s.work.lastAckAt === null ? t : s.work.lastAckAt;
        return Math.max(t, base + sampleInt(w[0], w[1]));   // 用上次 ack 重采样，最早不早于当前（禁止立即连发）
      }

      function onConfigChanged(t, cv, fx) {
        if (!s.work.awaiting && s.work.nextAt !== null) {
          s.work.nextAt = resampleWork(t, cv.companion.workMode);   // mode 切换重采样（裁决 7 的 off 系 → null）
        }
        s.idle.deadline = null;    // idle/dream 模式可能变化：下个 tick 依资格重排
        s.dream.deadline = null;
        var care = cv.care;
        for (var i = s.candidates.length - 1; i >= 0; i--) {
          var c = s.candidates[i];
          if (c.kind === "return" && !(care.enabled === true && care.returnGreeting === true)) removeCandidate(c, fx);
          if (c.kind === "sedentary" && !(care.enabled === true && care.sedentary === true)) removeCandidate(c, fx);
          if (c.kind === "stalled" && !(care.enabled === true && care.stalled === true)) removeCandidate(c, fx);
          if (c.kind === "lateNight" && !(care.enabled === true && care.lateNight === true)) removeCandidate(c, fx);
        }
      }

      function onLifecycle(evt, t, cv, fx) {
        var kind = evt.kind;
        if (kind === "suspend") return;   // 挂起本身不动作；resume 统一收口
        if (kind === "resume") {
          for (var i = s.candidates.length - 1; i >= 0; i--) removeCandidate(s.candidates[i], fx);   // resume 使候选失效
          if (!s.work.awaiting) s.work.nextAt = resampleWork(t, cv.companion.workMode);
          s.idle.deadline = null;
          s.dream.deadline = null;
          s.sedentaryStartAt = null;   // 挂起不累计持续活动
          s.night.startAt = null;
          return;
        }
        if (kind === "navigation") {
          s.tasks = {}; s.taskKeys = []; s.primarySid = null; s.goals = {}; s.goalActive = false;
          for (var j = s.candidates.length - 1; j >= 0; j--) removeCandidate(s.candidates[j], fx);
          if (!s.work.awaiting) s.work.nextAt = resampleWork(t, cv.companion.workMode);
          s.idle.deadline = null;
          return;
        }
        // boot：开机问候位由 createEngine 初始化，无额外动作
      }

      // ---- tick 评估（顺序固定：清理 → 阈值 → 排期 → 泵发 → 直发） ----
      function sweepLeases(t, fx) {
        for (var rid in s.leases) {
          if (!Object.prototype.hasOwnProperty.call(s.leases, rid)) continue;
          var lease = s.leases[rid];
          if (lease.done) { delete s.leases[rid]; continue; }   // R2-03：已结论条目兜底清扫
          if (t < lease.expiresAt) continue;
          lease.done = true;
          applyConservativeLock(lease.kind, lease.expiresAt);   // 丢 ack 保守锁（S12）
          if (lease.candidate) { lease.candidate.lease = null; lease.candidate.noRetryUntil = s.locks[lease.kind]; }
          clearAwaiting(rid);
          /* C7：排空 grantedQueue 残项（≤6 有界，连续丢 ack 不得永久占满哑火）。 */
          for (var q = grantedQueue.length - 1; q >= 0; q--) {
            if (grantedQueue[q].requestId === rid) grantedQueue.splice(q, 1);
          }
          delete s.leases[rid];
        }
      }
      function sweepCandidates(t, fx) {
        for (var i = s.candidates.length - 1; i >= 0; i--) {
          var c = s.candidates[i];
          if (t >= c.expiresAt) removeCandidate(c, fx);   // 过期候选清理（无机会就丢弃，不补播）
        }
      }
      function evalStall(t, cv, fx) {
        var rec = primaryTask();
        if (!rec) return;
        if (ZU_PC4_ACTIVE_PHASES.indexOf(rec.phase) < 0 || rec.progressSupported !== true) return;
        if (rec.stallSince === null) { rec.stallSince = t; return; }
        var care = cv.care;
        if (care.enabled !== true || care.stalled !== true) return;
        if (s.paused || isDndNow(cv) || s.presence.composing || s.presence.modal || hasWaitingTask()) return;
        if (rec.stallFired || rec.stallCandidateId) return;
        if (t - rec.stallSince >= C.stallMs) {
          var c = createCandidate("stalled", C.careTtlMs.stalled, { sid: rec.sid, turnId: rec.turnId }, t);
          if (c) { rec.stallFired = true; rec.stallCandidateId = c.id; }
        }
      }
      function evalSedentary(t, cv, fx) {
        var p = presenceState(t);
        if (p !== "active") { s.sedentaryStartAt = null; return; }   // 离开/空闲>120s=真实休息，重置
        if (s.sedentaryStartAt === null) { s.sedentaryStartAt = s.presence.lastActivityAt; return; }
        var care = cv.care;
        if (care.enabled !== true || care.sedentary !== true) return;
        if (s.sedentaryFired) return;
        if (s.presence.composing || s.presence.modal || hasWaitingTask()) return;   // 输入/审批/重要终态期不打扰
        if (s.paused || isDndNow(cv)) return;
        if (t - s.sedentaryStartAt >= C.sedentaryMs) {
          var c = createCandidate("sedentary", C.careTtlMs.sedentary, {}, t);
          if (c) s.sedentaryFired = true;
        }
      }
      function evalLateNight(t, cv, fx) {
        var inNight = inNightNow();
        var key = nightKeyNow();
        if (!inNight || key === null) { s.night.startAt = null; s.night.currentKey = null; return; }
        var rec = primaryTask();
        var busyActive = !!(rec && ZU_PC4_ACTIVE_PHASES.indexOf(rec.phase) >= 0);
        if (s.night.currentKey !== key) { s.night.currentKey = key; s.night.startAt = busyActive ? t : null; }
        else if (!busyActive) s.night.startAt = null;
        else if (s.night.startAt === null) s.night.startAt = t;
        if (!busyActive || s.night.startAt === null) return;
        var care = cv.care;
        if (care.enabled !== true || care.lateNight !== true) return;   // 显式开启才例外
        if (s.paused) return;   // pause 优先于例外
        if (s.night.firedKey === key) return;   // 每夜段一次
        if (t - s.night.startAt >= C.nightActiveMs) {
          var c = createCandidate("lateNight", C.careTtlMs.lateNight, { nightKey: key }, t);
          if (c) s.night.firedKey = key;
        }
      }
      function evalDoze(t, cv, fx) {
        if (cv.sleep.autoDoze !== true) return;
        if (busyCount() > 0 || hasUnknownTask()) return;   // autoDoze 仅 idle+任务空闲
        if (presenceState(t) !== "idle") return;           // 用户无活动 ≥120s 且仍聚焦
        for (var k in s.sleepPets) {
          if (!Object.prototype.hasOwnProperty.call(s.sleepPets, k)) continue;
          var rec = s.sleepPets[k];
          if (rec.intent === "auto" && rec.phase === "awake") rec.phase = "doze";
        }
      }
      function dreamSafe(t, cv) {
        var p = presenceState(t);
        if (p !== "active" && p !== "idle") return false;   // 用户在场（非 away/unknown）
        if (busyCount() > 0 || hasUnknownTask() || s.goalActive) return false;
        if (s.presence.composing || s.presence.modal) return false;
        if (s.paused || isDndNow(cv) || inNightNow()) return false;   // R1-3：冻结夜窗
        return true;
      }
      function evalDream(t, cv, fx) {
        var hasLoop = pickSleepActor() !== null;
        if (!hasLoop) { s.dream.deadline = null; s.dream.fired = false; s.dream.awaiting = null; return; }   // 新睡眠段
        if (cv.sleep.dreamMode === "off" || s.dream.fired) return;
        if (!dreamSafe(t, cv)) { s.dream.deadline = null; return; }   // 失焦/隐藏/忙：取消；恢复重排
        var w = zuPc4DreamWindow(cv.sleep.dreamMode);
        if (!w) return;
        if (s.dream.deadline === null && !s.dream.awaiting) { s.dream.deadline = t + sampleInt(w[0], w[1]); return; }
        if (s.dream.deadline !== null && t >= s.dream.deadline) {
          if (s.candidates.length > 0 || grantedQueue.length > 0 || s.work.awaiting || s.idle.awaiting) return;   // 无更高优先级表现才发言
          if (!autoGapOk(t) || !lockOk("dream", t)) return;   // C6：8s 全局间隔与丢 ack 保守锁对梦话同锁
          var actor = pickSleepActor();
          var req = speakReq("dream", actor, "dream", {});
          fx.push(req);
          issueLease(req.meta.requestId, "dream", null, t, req.actorKey);
          s.dream.awaiting = req.meta.requestId;
          s.dream.deadline = null;
        }
      }
      // care/meme 候选泵发：合格 gap（关怀冷却 + 应用级 8s + 保守锁）才发 grant；不重排、过期即清
      function pumpCandidates(t, cv, fx) {
        var care = cv.care;
        var dnd = isDndNow(cv);
        var inNight = inNightNow();
        for (var i = 0; i < s.candidates.length; i++) {
          var c = s.candidates[i];
          if (c.lease) continue;                                   // 已在租约中，等结论
          if (t < (c.noRetryUntil || 0)) continue;                 // 保守锁内不重试
          if (s.paused || !s.presence.focused || !s.presence.visible) continue;
          var isCare = ZU_PC4_CARE_KINDS.indexOf(c.kind) >= 0;
          if (isCare) {
            if (c.kind === "lateNight") {
              if (!inNight || (c.meta.nightKey && c.meta.nightKey !== nightKeyNow())) continue;   // 夜段已过不补播
            } else if (dnd || inNightNow()) continue;   // R1-3：夜段只允许显式 lateNight 例外
            if (s.presence.composing || s.presence.modal || hasWaitingTask()) continue;   // 输入/审批期不打扰（D2 关怀行）
            if (t < (s.careUntil || 0)) continue;                  // 关怀共享冷却 15min
            var flag = c.kind === "sedentary" ? care.sedentary : c.kind === "stalled" ? care.stalled :
              c.kind === "return" ? care.returnGreeting : care.lateNight;
            if (care.enabled !== true || flag !== true) continue;
            if (!autoGapOk(t) || !lockOk(c.kind, t)) continue;
            var busyActive = primaryTask() && ZU_PC4_ACTIVE_PHASES.indexOf(primaryTask().phase) >= 0;
            var req = speakReq(c.kind, pickActor(false, true), "care:" + c.kind,
              { attach: !!busyActive, attachTtlMs: C.careTtlMs.attach, sid: c.meta.sid || null, turnId: c.meta.turnId || null });
            fx.push(req);
            issueLease(req.meta.requestId, c.kind, c, t, req.actorKey);
          } else if (c.kind === "meme") {
            if (dnd || inNightNow()) continue;   // R1-3：冻结夜窗
            if (cv.companion.memeMode !== "enabled") continue;     // config.changed 后关闭：候选到期即清
            if (t < (s.memeUntil || 0)) continue;
            if (hasWaitingTask() || s.presence.composing || s.presence.modal) continue;
            if (!autoGapOk(t) || !lockOk("meme", t)) continue;
            var memeActor = pickActor(true, true);
            if (!memeActor) continue;   // FIX-B：D2 meme 门禁含 manual sleep——无清醒且非手动睡目标不发（见文件头登记）
            var busy2 = primaryTask() && ZU_PC4_ACTIVE_PHASES.indexOf(primaryTask().phase) >= 0;
            c.meta.attach = !!busy2;   // FIX-C：attach 决定落回候选，供 grant 侧道具动画判定（见文件头登记）
            var req2 = speakReq("meme", memeActor, "meme:" + c.meta.memeId,
              { memeId: c.meta.memeId, topicId: c.meta.topicId || null, attach: !!busy2 });
            fx.push(req2);
            issueLease(req2.meta.requestId, "meme", c, t, req2.actorKey);
          }
        }
      }
      function evalWorkWindow(t, cv, fx) {
        var dbg = function (why) { };   // 诊断埋点已摘除（PC4 收口批）：生产分片不留逐拍拼串
        if (s.work.awaiting || s.work.nextAt === null || t < s.work.nextAt) { dbg("wait"); return; }
        var mode = cv.companion.workMode;
        if (mode !== "chatty" && mode !== "quiet") { s.work.nextAt = null; dbg("mode"); return; }
        if (s.paused || isDndNow(cv) || inNightNow() || s.presence.composing || s.presence.modal) { s.work.nextAt = null; dbg("gate1"); return; }   // R1-3：冻结夜窗
        if (!s.presence.focused || !s.presence.visible) { s.work.nextAt = null; dbg("gate2"); return; }
        var rec = primaryTask();
        if (!rec || ZU_PC4_ACTIVE_PHASES.indexOf(rec.phase) < 0) { s.work.nextAt = null; dbg("phase"); return; }   // 门禁不过丢弃（不补播）
        var actor = taskActor(rec, fx);
        if (!actor) { s.work.nextAt = null; dbg("actor"); return; }
        if (!autoGapOk(t) || !lockOk("work", t)) return;   // 等 gap/锁过（deadline 保留，延后不重采样）
        var req = speakReq("work", actor, "work:" + rec.phase, { phase: rec.phase, workMode: mode });
        fx.push(req);
        issueLease(req.meta.requestId, "work", null, t, req.actorKey);
        s.work.awaiting = req.meta.requestId;
        s.work.nextAt = null;
      }
      function idleEligible(t, cv) {
        if (presenceState(t) !== "active") return false;
        if (busyCount() > 0 || hasUnknownTask() || s.goalActive) return false;
        if (s.presence.composing || s.presence.modal) return false;
        if (s.paused || isDndNow(cv) || inNightNow()) return false;   // R1-3：冻结夜窗（idle/greeting 不入夜）
        if (!zuPc4IdleWindow(cv.companion.idleMode, cv.companion.customMin)) return false;   // off 不排
        if (!hasActor(true, true)) return false;   // 无副作用判定：需要一只清醒且非手动睡眠的目标
        return true;
      }
      function evalIdle(t, cv, fx) {
        if (!idleEligible(t, cv)) { s.idle.deadline = null; return; }   // 条件中断取消，恢复重排
        if (s.idle.awaiting) return;
        var w = zuPc4IdleWindow(cv.companion.idleMode, cv.companion.customMin);
        if (!w) return;
        if (s.idle.deadline === null) {
          s.idle.kind = s.bootGreetPending ? "greeting" : "idle";   // 开机问候借首次合格机会，不独立定时
          s.idle.deadline = t + sampleInt(w[0], w[1]);
          return;
        }
        if (t >= s.idle.deadline) {
          if (!autoGapOk(t) || !lockOk(s.idle.kind, t)) return;     // gap/锁内延后一格 tick，不重采样
          var kind = s.idle.kind;
          var req = speakReq(kind, pickActor(true, true), kind === "greeting" ? "greeting" : "idle", { idleMode: cv.companion.idleMode });
          fx.push(req);
          if (kind === "greeting") s.bootGreetPending = false;      // 同 engine 生命周期一次
          issueLease(req.meta.requestId, kind, null, t, req.actorKey);
          s.idle.awaiting = req.meta.requestId;
          s.idle.deadline = null;
        }
      }
      function tick() {
        var t = nowF();
        var cv = cfgView();
        var fx = [];
        sweepLeases(t, fx);
        sweepCandidates(t, fx);
        evalStall(t, cv, fx);
        evalSedentary(t, cv, fx);
        evalLateNight(t, cv, fx);
        evalDoze(t, cv, fx);
        evalDream(t, cv, fx);
        pumpCandidates(t, cv, fx);
        evalWorkWindow(t, cv, fx);
        evalIdle(t, cv, fx);
        return { effects: fx };
      }

      // ---- 事件分发 ----
      function onEvent(evt) {
        var fx = [];
        if (!evt || typeof evt !== "object" || typeof evt.type !== "string") return { effects: fx };
        var t = nowF();
        var cv = cfgView();
        switch (evt.type) {
          case "task.snapshot": onTaskSnapshot(evt, t, cv, fx); break;
          case "task.progress": onTaskProgress(evt, t, cv, fx); break;
          case "task.terminal": onTaskTerminal(evt, t, cv, fx); break;
          case "goal.state": onGoalState(evt); break;
          case "user.activity": onActivity(evt, t, cv, fx); break;
          case "window.focus": onFocus(evt, t, cv, fx); break;
          case "roster.changed":
            s.roster = {
              keys: Array.isArray(evt.keys) ? evt.keys.filter(function (k) { return typeof k === "string"; }) : [],
              primaryKey: typeof evt.primaryKey === "string" ? evt.primaryKey : null,
              generation: evt.stageGeneration === undefined ? null : evt.stageGeneration
            };
            break;
          case "sleep.intent": onSleepIntent(evt, t, cv, fx); break;
          case "sleep.phase": onSleepPhase(evt); break;
          case "submitted.meta": onSubmittedMeta(evt, t, cv, fx); break;
          case "grant.granted": onGrantGranted(evt, t, cv, fx); break;
          case "grant.denied": {
            var kind = evt.kind;
            if (typeof kind === "string") {
              // 拒收：候选保留至 TTL（noRetryUntil 保守锁），无冷却记账
              for (var i = 0; i < s.candidates.length; i++) {
                var c = s.candidates[i];
                if (c.lease && s.leases[c.lease] && s.leases[c.lease].kind === kind) {
                  c.noRetryUntil = applyConservativeLock(kind, t);
                  s.leases[c.lease].done = true;
                  c.lease = null;
                }
              }
              for (var rid in s.leases) {
                if (Object.prototype.hasOwnProperty.call(s.leases, rid) && s.leases[rid].kind === kind && !s.leases[rid].done) {
                  s.leases[rid].done = true;
                  applyConservativeLock(kind, t);
                  clearAwaiting(rid);
                }
              }
            }
            break;
          }
          case "grant.ack.result": onAckResult(evt, t, cv, fx); break;
          case "config.changed": onConfigChanged(t, cv, fx); break;
          case "pause":
            s.paused = evt.on === true;
            if (s.paused) { s.idle.deadline = null; s.dream.deadline = null; }
            break;
          case "lifecycle": onLifecycle(evt, t, cv, fx); break;
          default: break;
        }
        return { effects: fx };
      }

      // ---- 调试快照（无任何用户文本；仅 id/相对毫秒/布尔） ----
      function snapshot() {
        var t = nowF();
        var cv = cfgView();
        var tasks = [];
        for (var i = 0; i < s.taskKeys.length; i++) {
          var rec = s.tasks[s.taskKeys[i]];
          if (!rec) continue;
          tasks.push({
            sid: rec.sid, turnId: rec.turnId, phase: rec.phase, subagentCount: rec.subagentCount,
            progressSupported: rec.progressSupported,
            stallForMs: rec.stallSince === null ? null : Math.max(0, t - rec.stallSince),
            stallFired: rec.stallFired
          });
        }
        var sleep = {};
        for (var k in s.sleepPets) {
          if (Object.prototype.hasOwnProperty.call(s.sleepPets, k)) {
            sleep[k] = { intent: s.sleepPets[k].intent, phase: s.sleepPets[k].phase };
          }
        }
        var locks = {};
        for (var lk in s.locks) if (Object.prototype.hasOwnProperty.call(s.locks, lk)) locks[lk] = Math.max(0, s.locks[lk] - t);
        var cands = [];
        for (var j = 0; j < s.candidates.length; j++) {
          cands.push({ id: s.candidates[j].id, kind: s.candidates[j].kind, expiresInMs: Math.max(0, s.candidates[j].expiresAt - t), leased: !!s.candidates[j].lease });
        }
        return {
          lang: s.lang, paused: s.paused,
          dnd: isDndNow(cv), inNight: inNightNow(), nightKey: nightKeyNow(),
          primarySid: s.primarySid, tasks: tasks, goals: JSON.parse(JSON.stringify(s.goals)), goalActive: s.goalActive,
          presence: {
            state: presenceState(t),
            lastActivityAgoMs: s.presence.hadSignal ? Math.max(0, t - s.presence.lastActivityAt) : null,
            composing: s.presence.composing, modal: s.presence.modal,
            awayForMs: s.presence.awaySince === null ? null : Math.max(0, t - s.presence.awaySince)
          },
          work: {
            mode: cv.companion.workMode || null,
            nextInMs: s.work.nextAt === null ? null : Math.max(0, s.work.nextAt - t),
            lastAckAgoMs: s.work.lastAckAt === null ? null : Math.max(0, t - s.work.lastAckAt),
            awaiting: !!s.work.awaiting
          },
          idle: {
            mode: cv.companion.idleMode || null, eligible: idleEligible(t, cv),
            kind: s.idle.kind, deadlineInMs: s.idle.deadline === null ? null : Math.max(0, s.idle.deadline - t),
            bootGreetPending: s.bootGreetPending
          },
          sedentary: { forMs: s.sedentaryStartAt === null ? null : Math.max(0, t - s.sedentaryStartAt), fired: s.sedentaryFired },
          night: { activeForMs: s.night.startAt === null ? null : Math.max(0, t - s.night.startAt), fired: s.night.firedKey !== null && s.night.firedKey === s.night.currentKey },
          sleep: sleep,
          dream: {
            mode: cv.sleep.dreamMode || null, deadlineInMs: s.dream.deadline === null ? null : Math.max(0, s.dream.deadline - t),
            fired: s.dream.fired, awaiting: !!s.dream.awaiting
          },
          candidates: cands, queue: grantedQueue.length,
          leasesPending: (function () { var n = 0; for (var r in s.leases) if (Object.prototype.hasOwnProperty.call(s.leases, r) && !s.leases[r].done) n++; return n; })(),
          cooldowns: {
            careInMs: s.careUntil === null ? 0 : Math.max(0, s.careUntil - t),
            memeInMs: s.memeUntil === null ? 0 : Math.max(0, s.memeUntil - t),
            autoGapInMs: s.lastAutoDisplayAt === null ? 0 : Math.max(0, C.globalAutoGapMs - (t - s.lastAutoDisplayAt)),
            locks: locks
          }
        };
      }

      return { onEvent: onEvent, tick: tick, snapshot: snapshot };
    }

    return {
      createEngine: createEngine,
      constants: ZU_PC4_CONSTANTS,
      dndActive: zuPc4DndActive,
      mulberry32: zuPc4Mulberry32,
      hashSeed: zuPc4HashSeed
    };
  })();
