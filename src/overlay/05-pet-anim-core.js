  /* ---------- 宠物动画能力核（specs/smart-pet-animations.md；Pet 3.0 · H） ----------
   * 职责：动作 ID 全集与分类、每类宠物（原生六宠 / sprite V1 / V2 / 内置）的动作能力表、
   * resolve 的受信扩展优先与规格 fallback（非专属素材注记）、睡姿三套×三段的姿态名映射。
   * 顶层零副作用：只声明 var/function 与纯数据；跨分片（B 预览 Tab、C2 行为运行时）只在调用时解析。
   * 扩展数据来自主进程 pet-lib-anim-list（经 zuPetClient 推送链传入 caps.extensions），本分片不做 I/O。 */
  var ZU_PET_ANIM_PETKEY_RE = /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;
  var ZU_PET_ANIM_NATIVE_KINDS = { g: "glm", c: "clawd", k: "cat", d: "dragon", w: "whale", m0: "cowboy", m1: "shades", m2: "wizard" };
  var ZU_PET_ANIM_NOTE_FALLBACK = { zh: "使用标准动作回退，非专属素材", en: "Standard action fallback, not exclusive artwork" };
  var ZU_PET_ANIM_CATEGORIES = {
    dailyLife: ["idle", "idle-look", "idle-wave", "idle-laptop", "walk", "music", "conducting", "peek"],
    work: ["thinking", "typing", "building", "compacting", "write", "subagent", "result", "waiting",
      "success", "happy", "review", "error", "failed", "running", "interrupted"],
    balance: ["balance-full", "balance-glow", "balance-ok", "balance-worry", "balance-low", "balance-empty"],
    interact: ["poke-left", "poke-right", "tickle", "angry", "drag", "dangle", "leap", "squash", "chaseDot",
      "notification", "click", "impact", "whisper", "dream", "weather",
      "slashPlan", "slashGoal", "slashLearnBulb", "slashCompact", "slashTeam"],
    sleep: ["sleeping", "waking", "sleepCrouchStart", "sleepCrouch", "sleepCrouchEnd",
      "sleepProneStart", "sleepProne", "sleepProneEnd"],
    exclusive: ["glmCode", "chroma", "dragonFlame"]
  };
  var ZU_PET_ANIM_IDS = (function () {
    var out = [], seen = {}, keys = ["dailyLife", "work", "balance", "interact", "sleep", "exclusive"];
    for (var i = 0; i < keys.length; i++) {
      var arr = ZU_PET_ANIM_CATEGORIES[keys[i]];
      for (var j = 0; j < arr.length; j++) {
        if (!seen[arr[j]]) { seen[arr[j]] = true; out.push(arr[j]); }
      }
    }
    return out;
  })();
  // sprite（V1/V2 标准九行）的规格 fallback：只收「有标准行可播」的目标；表外 id 一律静态 idle 兜底
  var ZU_PET_ANIM_SPRITE_FALLBACK = {
    thinking: "running", typing: "running", building: "running", compacting: "running",
    subagent: "running", result: "running", write: "running", walk: "running",
    waiting: "waiting", success: "review", error: "failed", failed: "failed",
    review: "review", running: "running", idle: "idle", interrupted: "idle",
    "balance-full": "waving", "balance-glow": "jumping", "balance-ok": "idle",
    "balance-worry": "idle", "balance-low": "waiting", "balance-empty": "failed"
  };
  // 原生六宠的工作相位/余额/一次性映射（原生绘制即专属，无降级注记）
  var ZU_PET_ANIM_NATIVE_FALLBACK = {
    subagent: "building", result: "idle", waiting: "idle", success: "happy",
    review: "happy", failed: "error", running: "walk", interrupted: "idle",
    "balance-full": "idle-wave", "balance-glow": "leap", "balance-ok": "idle",
    "balance-worry": "idle", "balance-low": "idle", "balance-empty": "error",
    click: "poke-left", impact: "squash", weather: "idle"
  };
  var ZU_PET_ANIM_SPRITE_PROPS = { whisper: "thought", dream: "zzz", sleeping: "zzz",
    sleepCrouchStart: "zzz", sleepCrouch: "zzz", sleepCrouchEnd: "zzz",
    sleepProneStart: "zzz", sleepProne: "zzz", sleepProneEnd: "zzz" };
  var ZU_PET_ANIM_SLEEP_SET_POSE = {
    default: { start: "sleeping", loop: "sleeping", end: "waking" },
    crouch: { start: "sleepCrouchStart", loop: "sleepCrouch", end: "sleepCrouchEnd" },
    prone: { start: "sleepProneStart", loop: "sleepProne", end: "sleepProneEnd" }
  };

  function zuPetAnimIsNativeKey(petKey) {
    return typeof petKey === "string" && petKey.indexOf("native:") === 0 && !!ZU_PET_ANIM_NATIVE_KINDS[petKey.slice(7)];
  }

  function zuPetAnimKeyKind(petKey, info) {
    if (zuPetAnimIsNativeKey(petKey)) return "native";
    if (typeof petKey === "string" && ZU_PET_ANIM_PETKEY_RE.test(petKey)) return "sprite";
    return "none";
  }

  function zuPetAnimExtOf(caps, petKey) {
    if (!caps || !caps.extensions || !caps.extensions.length) return null;
    for (var i = 0; i < caps.extensions.length; i++) {
      if (caps.extensions[i] && caps.extensions[i].petKey === petKey) return caps.extensions[i];
    }
    return null;
  }

  function zuPetAnimSleepSetOf(poseName) {
    if (poseName === "sleeping") return "default";
    if (poseName.indexOf("sleepCrouch") === 0) return "crouch";
    if (poseName.indexOf("sleepProne") === 0) return "prone";
    return null;
  }

  /* 语义动作 → 扩展动作 id（specs/smart-pet-animations.md §8.2 的 animations 映射，随 pet-lib-anim-list 下发）：
   * raw 扩展 id 直通；events 九相位直查；balance 六档按档序取；click/impact/whisper/weather 池取首个；
   * 睡眠类按 setId + 段取。只回该扩展 actions 表内的 id（坏形状 / 越界引用一律 null → 走规格 fallback）。 */
  var ZU_PET_ANIM_BALANCE_ORDER = ["balance-full", "balance-glow", "balance-ok", "balance-worry", "balance-low", "balance-empty"];
  function zuPetAnimExtActionOf(ext, animId) {
    if (!ext || !ext.actions || !ext.actions.length || typeof animId !== "string" || !animId) return null;
    var has = function (id) { return typeof id === "string" && ext.actions.indexOf(id) >= 0 ? id : null; };
    var direct = has(animId);
    if (direct) return direct;
    var m = ext.animations;
    if (!m || typeof m !== "object" || Array.isArray(m)) return null;
    var out = null;
    var bi = ZU_PET_ANIM_BALANCE_ORDER.indexOf(animId);
    if (bi >= 0) {
      out = Array.isArray(m.balance) && m.balance.length === ZU_PET_ANIM_BALANCE_ORDER.length ? m.balance[bi] : null;
    } else if (animId.indexOf("sleepCrouch") === 0 || animId.indexOf("sleepProne") === 0) {
      var setId = animId.indexOf("sleepCrouch") === 0 ? "crouch" : "prone";
      var rest = animId.slice(setId.length + 5).toLowerCase();   // sleepCrouchStart → start、sleepCrouchEnd → end、sleepCrouch → 空=loop 段
      var phase = rest === "start" || rest === "end" ? rest : "loop";
      var sets = Array.isArray(m.sleep) ? m.sleep : [];
      for (var si = 0; si < sets.length; si++) {
        var set = sets[si];
        if (set && typeof set === "object" && set.id === setId) {
          var seg = set[phase];
          out = Array.isArray(seg) && seg.length ? seg[0] : null;
          break;
        }
      }
    } else if (m.events && typeof m.events === "object" && Object.prototype.hasOwnProperty.call(m.events, animId)) {
      out = m.events[animId];
    }
    if (!out && (animId === "click" || animId === "impact" || animId === "whisper" || animId === "weather")) {
      var pool = m[animId];
      out = Array.isArray(pool) && pool.length ? pool[0] : null;
    }
    return has(out);
  }

  function zuPetAnimResolve(petKind, petKey, animId, caps) {
    var native = petKind === "native" || zuPetAnimIsNativeKey(petKey);
    var kindOk = petKind === "native" || petKind === "sprite-v1" || petKind === "sprite-v2" || petKind === "builtin";
    var known = typeof animId === "string" && ZU_PET_ANIM_IDS.indexOf(animId) >= 0;
    var ext = zuPetAnimExtOf(caps, petKey);
    // 受信扩展优先：语义动作经 animations 映射（或本身是 raw 扩展 id）落在扩展 actions 内（哈希匹配由主进程
    // 保证）→ 扩展图集帧；row 是扩展动作 id，semantic 回带原语义 id 供调用方辨认
    var extId = native ? null : zuPetAnimExtActionOf(ext, animId);
    if (extId) {
      return { type: "sprite", row: extId, ext: true, degraded: false, semantic: animId };
    }
    if (!known || !kindOk) {
      return { type: "static", pose: "idle", degraded: true, note: ZU_PET_ANIM_NOTE_FALLBACK };
    }
    if (native) {
      // 睡姿三套与 waking 是原生姿态；碎碎念/梦话走原生道具（思考泡/Zzz），不换姿态
      if (animId === "whisper") return { type: "prop", pose: "idle", prop: "thought", degraded: false };
      if (animId === "dream") return { type: "prop", pose: "sleeping", prop: "zzz", degraded: false };
      var natPose = ZU_PET_ANIM_NATIVE_FALLBACK[animId] || animId;
      return { type: "native", pose: natPose, degraded: false };
    }
    // sprite / 内置包：先道具兜底（静态 idle + 原生绘制 Zzz/思考泡），再标准九行 fallback，其余静态 idle
    if (ZU_PET_ANIM_SPRITE_PROPS[animId]) {
      return { type: "prop", pose: "idle", prop: ZU_PET_ANIM_SPRITE_PROPS[animId], degraded: true, note: ZU_PET_ANIM_NOTE_FALLBACK };
    }
    var row = ZU_PET_ANIM_SPRITE_FALLBACK[animId];
    if (row) {
      return { type: "sprite", row: row, degraded: true, note: ZU_PET_ANIM_NOTE_FALLBACK };
    }
    return { type: "static", pose: "idle", degraded: true, note: ZU_PET_ANIM_NOTE_FALLBACK };
  }

  function zuPetAnimCapsFor(petKey, info) {
    var kind = zuPetAnimKeyKind(petKey, info);
    if (kind === "none") return { kind: "none", support: {} };
    var ext = zuPetAnimExtOf(info, petKey);
    var support = {};
    for (var i = 0; i < ZU_PET_ANIM_IDS.length; i++) {
      var id = ZU_PET_ANIM_IDS[i];
      var r = zuPetAnimResolve(kind === "native" ? "native" : "sprite-v2", petKey, id, info);
      if (r.type === "native") support[id] = "native";
      else if (r.type === "sprite") support[id] = "sprite";
      else if (r.type === "prop") support[id] = "prop";
      else support[id] = "static";
    }
    if (!zuPetAnimIsNativeKey(petKey)) {
      // 标准九行恒 sprite；未在 resolve 静态化前的标准行兜底校正
      var rows = ["idle", "running", "waving", "jumping", "failed", "waiting", "review", "running-left", "running-right"];
      for (var j = 0; j < rows.length; j++) support[rows[j]] = "sprite";
      if (ext && ext.actions) {
        for (var m = 0; m < ext.actions.length; m++) support[ext.actions[m]] = "sprite";
      }
      if (ext && ext.sleepSets) {
        for (var n = 0; n < ZU_PET_ANIM_IDS.length; n++) {
          var setId = zuPetAnimSleepSetOf(ZU_PET_ANIM_IDS[n]);
          if (setId && ext.sleepSets.indexOf(setId) >= 0) support[ZU_PET_ANIM_IDS[n]] = "sprite";
        }
      }
    }
    return { kind: kind, support: support };
  }

  function zuPetAnimSleepPose(setId, phase) {
    var set = ZU_PET_ANIM_SLEEP_SET_POSE[setId] || ZU_PET_ANIM_SLEEP_SET_POSE.default;
    return set[phase] || set.loop;
  }

  var zuPetAnim = {
    ids: ZU_PET_ANIM_IDS,
    categories: ZU_PET_ANIM_CATEGORIES,
    resolve: zuPetAnimResolve,
    capsFor: zuPetAnimCapsFor,
    sleepPose: zuPetAnimSleepPose,
    /* 语义动作在该宠物受信扩展里对应的扩展动作 id（无扩展/未映射 = null） */
    extActionFor: function (petKey, animId, caps) { return zuPetAnimExtActionOf(zuPetAnimExtOf(caps, petKey), animId); }
  };
