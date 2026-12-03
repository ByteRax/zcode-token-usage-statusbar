  // ---------- Pet 3.0 行为状态机 · 纯逻辑层（specs/smart-pet-behavior.md；interfaces.md §1/§2/§7，v1） ----------
  // 职责：身份校验、相位基底与终态策略、事件归约（LRU 去重）、气泡仲裁、主伙伴选择、
  // 台词库与间隔表、意图合并、一次性动画有效性。终态/气泡/主伙伴/合并语义照工作包
  // contracts/reference-logic.cjs 基线（spec 自带 fixture，非上游拷贝；dsh-pet 规则启发见 interfaces.md §0.9）。
  // 顶层零副作用：只声明 var/function 与纯数据；跨分片名字（zuMascotActorPetKey 等）只在调用时经 typeof 守卫解析。
  var ZU_PET_BHV_PHASES = ["idle", "thinking", "typing", "building", "subagent", "compacting",
    "result", "waiting", "success", "error", "interrupted", "unknown"];
  // 气泡优先级（小者优先；weather 按 02-STATE「主动查询同类」插在 manual 之后，specs/smart-pet-behavior.md §4）。
  // dream/wake 只在睡眠期参与，rank 与 waiting/error 对齐（参考实现的 dream:0、wake:1）。
  var ZU_PET_BHV_BUBBLE_RANK = {
    waiting: 0, error: 1, success: 2, manual: 3, weather: 4, lowQuota: 5, work: 6, whisper: 7, click: 8,
    dream: 0, wake: 1
  };
  // TTL 表（§7 冻结）：work/waiting 常驻（状态结束即收），其余按 kind；单调时钟 Date.now()。
  var ZU_PET_BHV_BUBBLE_TTL = {
    work: null, waiting: null, error: 10000, success: 10000, manual: 10000, weather: 10000,
    lowQuota: 8000, whisper: 5000, click: 3000, dream: 6000, wake: 3000
  };
  // 一次性动画优先级（specs/smart-pet-behavior.md §8；同类取新）。
  var ZU_PET_BHV_ANIM_RANK = { error: 0, success: 1, waiting: 2, manual: 3, click: 4, lowQuota: 5 };
  // LRU 有界（02-STATE §1）：会话 32/窗口、终态键 256/窗口；终态恢复窗 ≤10s。
  var ZU_PET_BHV_SESSION_MAX = 32;
  var ZU_PET_BHV_TERM_MAX = 256;
  var ZU_PET_BHV_TERMINAL_REPLAY_MS = 10000;
  // 睡眠相位时长：enter 1100ms → loop；exit 900ms → awake（tick 内推进，无定时器）。
  var ZU_PET_BHV_SLEEP_ENTER_MS = 1100;
  var ZU_PET_BHV_SLEEP_EXIT_MS = 900;
  // petKey 校验（interfaces.md §1，主进程与渲染端同款）。
  var ZU_PET_BHV_KEY_RE = /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;
  // 原生物种名 → petKey 兜底映射（zuMascotActorPetKey 缺席时的降级；与 05-pixel-mascot.js 的
  // ZU_MASCOT_PETKEY_NATIVE 同款：mini 三只 cowboy/shades/wizard 各计 1，见 interfaces §1）。
  var ZU_PET_BHV_NATIVE_KINDS = {
    glm: "native:g", clawd: "native:c", cat: "native:k",
    dragon: "native:d", whale: "native:w", cowboy: "native:m0", shades: "native:m1", wizard: "native:m2",
    minicrab: "native:m"
  };
  // 意图路径的危险段（02-STATE §4 / G 白名单惯例；合并与 setCfg 共用）。
  // 用字符串比较而非查表对象：对象字面量写 `__proto__: 1` 会被当原型设置而非自有键。
  function zuPetBhvBadSeg(seg) {
    return seg === "__proto__" || seg === "constructor" || seg === "prototype";
  }

  function zuPetBhvPetKeyValid(key) {
    return typeof key === "string" && ZU_PET_BHV_KEY_RE.test(key);
  }

  function zuPetBhvActorInstanceId(gen, stageKey, petKey) {
    return String(gen == null ? "" : gen) + "|" + String(stageKey == null ? "" : stageKey) + "|" + String(petKey == null ? "" : petKey);
  }

  // actor → petKey 兜底：优先 D 的 zuMascotActorPetKey（冻结 §6），否则按原生物种/sprite entry 推导。
  function zuPetBhvActorPetKeyOf(actor) {
    if (!actor) return null;
    if (typeof zuMascotActorPetKey === "function") {
      try {
        var k = zuMascotActorPetKey(actor);
        if (zuPetBhvPetKeyValid(k)) return k;
      } catch (e) { }
    }
    if (actor.entry && typeof actor.entry.key === "string" && zuPetBhvPetKeyValid(actor.entry.key)) return actor.entry.key;
    var native = ZU_PET_BHV_NATIVE_KINDS[actor.kind];
    return native || null;
  }

  // 相位基底（spec §2）：rawPhase 优先（宿主原始相位是等待/取消的唯一可信投影），缺数据退化 idle/unknown。
  function zuPetBhvPhaseBase(phase, rawPhase) {
    if (rawPhase === "pendingApproval") return "waiting";
    if (rawPhase === "completedInterrupted") return "interrupted";
    if (phase === null || phase === undefined) return "idle";
    if (phase === "" ) return "unknown";
    if (phase === "thinking" || phase === "typing" || phase === "building" || phase === "subagent" ||
      phase === "compacting" || phase === "success" || phase === "error" || phase === "waiting" ||
      phase === "result" || phase === "interrupted") return phase;
    return "unknown";
  }

  // 终态策略（contracts/reference-logic.cjs terminalPolicy 的 goal-DTO 版本，spec §2）。
  // ev: {sessionId, turnId, verified, phase, goal:{goalStatus}|null, goalId}
  function zuPetBhvTerminalPolicy(ev) {
    if (!ev || !ev.sessionId || !ev.turnId || ev.verified !== true) return "unknown";
    if (ev.phase === "interrupted") return "interrupted";
    var goal = ev.goal && typeof ev.goal === "object" ? ev.goal : null;
    if (goal) {
      if (!ev.goalId) return "unknown";
      var st = goal.goalStatus;
      if (st === "verified") return "success";
      if (st === "failed" || st === "notSatisfied") return "error";
      if (st === "paused") return "interrupted";
      return ev.phase === "success" ? "result" : ev.phase;   // active/verifying：中间轮完成 ≠ 任务完成
    }
    return ev.phase;
  }

  function zuPetBhvNewStore() {
    var sessions = {}, termSeen = {};
    try { sessions = Object.create(null); termSeen = Object.create(null); } catch (e) { }
    return { sessions: sessions, sessionKeys: [], termKeys: [], termSeen: termSeen };
  }

  function zuPetBhvLruTouch(keys, seen, key, max) {
    var at = keys.indexOf(key);
    if (at >= 0) keys.splice(at, 1);
    keys.push(key);
    seen[key] = 1;
    while (keys.length > max) {
      var oldest = keys.shift();
      delete seen[oldest];
    }
  }

  // 事件归约（spec §3）：seq 单调去重、generation 换代重建不复播终态、缺排序证据只投影快照（verified 强制 false）。
  // ev: {sessionId, turnId?, phase, rawPhase?, goal?, goalId?, seq?, generation?, verified?, at?}
  function zuPetBhvReduce(store, ev) {
    if (!store || !store.sessions || !ev || typeof ev !== "object") return { dropped: true };
    var sid = typeof ev.sessionId === "string" ? ev.sessionId : "";
    if (!sid) return { dropped: true, reason: "no-session" };
    var hasSeq = typeof ev.seq === "number" && isFinite(ev.seq);
    var gen = ev.generation === undefined ? null : ev.generation;
    var hasGen = gen !== null && gen !== undefined && gen !== "";
    var rec = store.sessions[sid];
    if (!rec) {
      rec = { base: "idle", turnId: null, lastSeq: null, generation: hasGen ? gen : null, at: 0 };
      store.sessions[sid] = rec;
      store.sessionKeys.push(sid);
      while (store.sessionKeys.length > ZU_PET_BHV_SESSION_MAX) {
        var oldestSid = store.sessionKeys.shift();
        if (oldestSid !== sid) delete store.sessions[oldestSid];
      }
    } else if (hasGen && rec.generation !== null && rec.generation !== gen) {
      // 换代重建：清活动状态（不复播终态——termSeen 是全局的，重放同键不再庆祝）
      rec.base = "idle";
      rec.lastSeq = null;
      rec.turnId = null;
      rec.generation = gen;
    } else if (hasGen && rec.generation === null) {
      rec.generation = gen;
    }
    if (hasSeq) {
      if (rec.lastSeq !== null && ev.seq <= rec.lastSeq) return { dropped: true, reason: "late-or-dup", sid: sid };
      rec.lastSeq = ev.seq;
    }
    var base = zuPetBhvPhaseBase(ev.phase, ev.rawPhase);
    rec.base = base;
    if (typeof ev.turnId === "string" && ev.turnId) rec.turnId = ev.turnId;
    rec.at = typeof ev.at === "number" ? ev.at : rec.at;
    var ordered = hasSeq || hasGen;
    var policy = zuPetBhvTerminalPolicy({
      sessionId: sid,
      turnId: typeof ev.turnId === "string" ? ev.turnId : "",
      verified: ev.verified === true && ordered,   // 缺排序证据：只投影快照（spec §3）
      phase: base,
      goal: ev.goal || null,
      goalId: ev.goalId || null
    });
    var celebrate = false;
    if (policy === "success" || policy === "error") {
      var tkey = sid + ":" + (rec.turnId || "") + ":" + policy;
      if (store.termSeen[tkey]) {
        celebrate = false;
      } else {
        celebrate = true;
        zuPetBhvLruTouch(store.termKeys, store.termSeen, tkey, ZU_PET_BHV_TERM_MAX);
      }
    }
    return { dropped: false, sid: sid, base: base, policy: policy, celebrate: celebrate, waiting: base === "waiting" };
  }

  // 气泡仲裁（spec §4，照参考实现的 bubble + sleep 门 + weather 档）。state: {hidden, disposed, chatOpen, sleep}
  function zuPetBhvPickBubble(state, candidates, now) {
    if (state && (state.hidden || state.disposed || state.chatOpen)) return null;
    var sleeping = !!(state && state.sleep && state.sleep !== "awake");
    var best = null, bestRank = 0;
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (!c) continue;
      var rank = Object.prototype.hasOwnProperty.call(ZU_PET_BHV_BUBBLE_RANK, c.kind) ? ZU_PET_BHV_BUBBLE_RANK[c.kind] : -1;
      if (rank < 0) continue;
      var exp = c.expiresAt;
      if (exp !== null && exp !== undefined && (!isFinite(exp) || exp <= now)) continue;
      if (sleeping) {
        if (c.kind !== "dream" && c.kind !== "wake") continue;
      } else if (c.kind === "dream" || c.kind === "wake") {
        continue;
      }
      if (best === null || rank < bestRank) { best = c; bestRank = rank; }   // 同分保持候选先后（稳定）
    }
    return best;
  }

  // 主伙伴（contracts/reference-logic.cjs primaryPet 同款）：偏好命中醒着已启用者，否则稳定顺序首个，全睡 → null。
  function zuPetBhvPrimaryPet(preferred, roster) {
    var ready = [];
    for (var i = 0; i < roster.length; i++) {
      var p = roster[i];
      if (p && p.enabled && !p.sleeping) ready.push(p);
    }
    for (var j = 0; j < ready.length; j++) {
      if (preferred != null && ready[j].key === preferred) return ready[j].key;
    }
    return ready.length ? ready[0].key : null;
  }

  // 碎碎念间隔（spec §7）：quiet 关；custom ≥2min（[n, n+3]）；normal 8–15；lively 3–7。返回 [minMs,maxMs]|null。
  function zuPetBhvWhisperInterval(cfg) {
    var mode = cfg && typeof cfg.mode === "string" ? cfg.mode : "normal";
    var MIN = 60000;
    if (mode === "quiet") return null;
    if (mode === "lively") return [3 * MIN, 7 * MIN];
    if (mode === "custom") {
      var n = cfg && typeof cfg.customMin === "number" && isFinite(cfg.customMin) ? Math.floor(cfg.customMin) : 8;
      if (n < 2) n = 2;
      return [n * MIN, (n + 3) * MIN];
    }
    return [8 * MIN, 15 * MIN];
  }

  // 梦话间隔（spec §7）：dreamEnabled 关 → null；[dreamMin, dreamMax] 钳 5..120 / 10..180，max≤min 时 max=min+5。
  function zuPetBhvDreamInterval(cfg) {
    if (!cfg || cfg.dreamEnabled !== true) return null;
    var MIN = 60000;
    var lo = typeof cfg.dreamMin === "number" && isFinite(cfg.dreamMin) ? Math.round(cfg.dreamMin) : 15;
    var hi = typeof cfg.dreamMax === "number" && isFinite(cfg.dreamMax) ? Math.round(cfg.dreamMax) : 30;
    if (lo < 5) lo = 5;
    if (lo > 120) lo = 120;
    if (hi < 10) hi = 10;
    if (hi > 180) hi = 180;
    if (hi <= lo) hi = lo + 5;
    return [lo * MIN, hi * MIN];
  }

  // 意图合并（spec §9）：扁平点路径，不同字段保留、同字段最新值；危险段（__proto__/constructor/prototype）拒绝。
  function zuPetBhvMergeIntent(prev, next) {
    function badPath(p) {
      var segs = String(p).split(".");
      for (var i = 0; i < segs.length; i++) {
        if (zuPetBhvBadSeg(segs[i])) return true;
      }
      return false;
    }
    var out = {};
    var groups = [prev, next];
    for (var g = 0; g < groups.length; g++) {
      var group = groups[g];
      if (!group || typeof group !== "object") continue;
      for (var key in group) {
        if (!Object.prototype.hasOwnProperty.call(group, key)) continue;
        if (badPath(key)) throw new Error("bad intent path: " + key);
        out[key] = group[key];
      }
    }
    return out;
  }

  // 一次性动画有效性（spec §8）：过期/hidden/睡眠丢弃；终态请求须同 turn 且 ≤10s 恢复窗。
  function zuPetBhvAnimUsable(req, ctx, now) {
    if (!req || typeof req !== "object") return false;
    if (typeof req.expiresAt === "number" && isFinite(req.expiresAt) && now > req.expiresAt) return false;
    if (ctx && (ctx.hidden || ctx.sleeping)) return false;
    if (req.terminal) {
      if (req.turnKey != null && ctx && ctx.turnKey != null && req.turnKey !== ctx.turnKey) return false;
      if (typeof req.createdAt === "number" && isFinite(req.createdAt) && now - req.createdAt > ZU_PET_BHV_TERMINAL_REPLAY_MS) return false;
    }
    return true;
  }

  // 选中请求整体返回（带 id/createdAt 请求身份）：消费方按请求 id 记忆「已入场」，同 animId 的新请求仍可重播
  function zuPetBhvAnimPickReq(reqs, ctx, now) {
    var best = null, bestRank = 0;
    for (var i = 0; i < reqs.length; i++) {
      var r = reqs[i];
      if (!zuPetBhvAnimUsable(r, ctx, now)) continue;
      var rank = Object.prototype.hasOwnProperty.call(ZU_PET_BHV_ANIM_RANK, r.kind) ? ZU_PET_BHV_ANIM_RANK[r.kind] : 99;
      // 同优先级取新（动画一次性，后请求覆盖先请求）
      if (best === null || rank < bestRank || (rank === bestRank && r.createdAt > best.createdAt)) {
        best = r; bestRank = rank;
      }
    }
    return best;
  }

  function zuPetBhvAnimPick(reqs, ctx, now) {
    var best = zuPetBhvAnimPickReq(reqs, ctx, now);
    return best ? best.animId : null;
  }

  function zuPetBhvLinePick(pool, salt) {
    if (!pool || !pool.length) return null;
    var s = typeof salt === "number" && isFinite(salt) ? Math.abs(Math.floor(salt)) : 0;
    return pool[s % pool.length];
  }

  // ---------- 原创台词库（specs/smart-pet-behavior.md §7；zh/en 双语同源，无营销/催付费/过度拟人） ----------
  var ZU_PET_BHV_LINES = {
    idle: {
      zh: [
        "这个项目今天很安静，我盯着光标发会儿呆。",
        "听说代码写完都要过一遍 Review，我先把姿势摆好。",
        "存个档：刚才是很棒的一段思考。",
        "键盘的声音就是最好的白噪音。",
        "我在数屏幕上有几只宠物，含我。",
        "要不要喝口水？我顺便也歇会儿。",
        "编译器没说话，应该是在憋大招。",
        "今天也想被夸一下，哪怕一次。"
      ],
      en: [
        "Quiet in here. I'll just watch the cursor blink.",
        "Every good commit deserves a little stretch.",
        "Saving a checkpoint of this very fine daydream.",
        "Keyboard clicks are my favorite white noise.",
        "Counting pets on screen: including me.",
        "Time for some water. I'll stretch too.",
        "The compiler went quiet. Plotting something big, probably.",
        "A little praise would be nice today. Just saying."
      ]
    },
    dream: {
      zh: [
        "zzz……那行报错……被我修好了……",
        "zzz……梦里的 build……全过……",
        "zzz……别关电脑……我看见绿色对勾了……",
        "zzz……（翻了个身）……",
        "zzz……测试全绿……全是绿的……",
        "zzz……有人在喊我吃纸杯蛋糕……"
      ],
      en: [
        "zzz... that error... fixed it in my dream...",
        "zzz... builds in my dream... all passing...",
        "zzz... don't close the laptop... I see green checkmarks...",
        "zzz... (rolls over)...",
        "zzz... tests all green... so green...",
        "zzz... someone's calling me for cupcakes..."
      ]
    },
    click: {
      zh: [
        "哎，我在呢。",
        "戳一次精神一分钟。",
        "有事您说，没事我继续发呆。",
        "轻点，我是像素做的。",
        "这算加班吗？哈哈。",
        "好嘞，就等你这一下。"
      ],
      en: [
        "Hey, I'm here.",
        "One poke, one minute of energy.",
        "Got a task? Otherwise I'll keep spacing out.",
        "Gently please, I'm made of pixels.",
        "Does this count as overtime? Ha.",
        "There you are. Been waiting for that."
      ]
    },
    work: {
      thinking: {
        zh: ["让我想想……", "思路在打包，稍等。"],
        en: ["Let me think...", "Ideas are loading. One sec."]
      },
      typing: {
        zh: ["开工开工，字都排好队了。", "手指热身完毕。"],
        en: ["Getting to work. Words lined up.", "Fingers warmed up."]
      },
      building: {
        zh: ["工具箱打开了。", "正在拼装，这把稳了。"],
        en: ["Toolbox is open.", "Assembling. This will hold."]
      },
      subagent: {
        zh: ["叫了几个小伙伴帮忙。", "分身出动了。"],
        en: ["Called some helpers over.", "Clones deployed."]
      },
      compacting: {
        zh: ["整理一下桌面，马上回来。", "压缩记忆中，勿扰。"],
        en: ["Tidying up. Right back.", "Compressing memories. Do not disturb."]
      },
      waiting: {
        zh: ["等你确认，我不乱动。", "有个问题需要你拍板。"],
        en: ["Your call. I'll hold still.", "Need a decision from you."]
      }
    }
  };
