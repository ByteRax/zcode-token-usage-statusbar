  // ---------- PC4 Beta 陪伴运行时（渲染端进程级分片；PC4 CONTRACT_LOCK §5/§7，A04'' 接线） ----------
  // 职责：把真实宿主信号（08 桥钩子与 client 推送喂入）归一成 ZU_PC4_CORE 引擎事件（归一+去抖），把引擎效果
  // 执行掉——grant 全链闭环：speak-request→client.pc4Grant→granted→presentation.showBubble→ack(grantId,result)
  // →client.pc4Ack；denied/队列溢出/丢 ack 一律 presentation 撤下、不重试（保守锁由核心记账）。协议握手（D17）：
  // start 时 client.pc4Handshake()，protocol!==2 或失败 → 停用态（零表现、零 grant、零上报）并触发 opts.onProtocol
  // Mismatch（完整重启提示由 UI 代理渲染）。边界：只依赖 ZU_PC4_CORE 与注入项——不引用语料/语义/对话分片符号
  // （语料选择由表现层做，showBubble 只收 semanticId 由 A07 自取台词）；零新增定时器——tick 经 opts.pump(fn) 挂
  // 表现层总拍（mascot 100ms 拍），无 pump 时桥喂拍走 pumpTick()（内部 100ms 节流，pump 已挂即零操作）；顶层
  // 零副作用（IIFE 产出工厂，全局只加 ZU_PC4_RUNTIME 一个 var）；stop 幂等可恢复。
  var ZU_PC4_RUNTIME = (function () {
    var PROTOCOL = 2;
    var ACTIVITY_GAP_MS = 1000;      // 渲染端活动上报节流下限（≥1s 一报）
    var TICK_FALLBACK_MS = 100;      // 桥喂拍兜底节流（与表现层总拍同级）
    var LEASE_MAX = 64;              // requestId→grantId 记账上界（ack/denied/cancel 即出表）

    function str(v) { return typeof v === "string" ? v : ""; }
    function num(v) { return typeof v === "number" && isFinite(v) ? v : undefined; }
    function isFn(v) { return typeof v === "function"; }
    function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
    function errMark(e) {   // 错误吞咽路径（tryCall/callMethod 调用方按 undefined 作失败回退），恒 undefined
      return undefined;
    }
    function tryCall(fn, args) {   // 自由函数调用（无 this 依赖）
      try { return fn.apply(null, args || []); } catch (e) { return errMark(e); }
    }
    function callMethod(obj, name, args) {   // 方法调用（保住宿主域 this——桩/表现层/客户端门面多依赖 this）
      var fn = obj && obj[name];
      if (!isFn(fn)) return undefined;
      try { return fn.apply(obj, args || []); } catch (e) { return errMark(e); }
    }
    function terminalOf(phase) {
      return (phase === "success" || phase === "error" || phase === "cancelled") ? phase : null;
    }

    var rt = {
      gen: 0, active: false, mismatch: false, reason: null,   // gen=start 代际：握手回执按代核对，旧代回执丢弃
      engine: null, client: null, pres: null, cfgProvider: null, onProtocolMismatch: null,
      /* R1-2：grant 身份（桥在 boot/焦点沿/名册沿注入；grant 载荷与 window.focus/roster.changed
       * 镜像同源——协调器 lastFocus/roster 记账与 req 逐字段对账，两边必须一致）。 */
      identity: { windowKey: null, focusGeneration: 1, stageGeneration: 1 },
      configRevision: null,
      lastSid: null, lastTurnId: null,
      now: function () { return 0; }, lang: "zh",
      pumpOff: null, pumpAttached: false, clientSub: null,
      bootGreetDone: false,   // 主进程开机问候记账（字段未实现时回退引擎生命周期一次）
      lastTermKey: "", leases: {}, leaseKeys: [],
      activityAt: {},         // kind → 上次上报时刻（runtime 时钟；input/composing/modal 分桶）
      focusSig: null,
      lastTickAt: -1e12, startedOnce: false
    };

    function ready() { return rt.active && rt.engine && rt.client; }

    // ---- 配置（cfgProvider 注入优先；client.pc4View 缓存兜底；缺省 fail-closed 全静默） ----
    function fullView() {
      var v = isFn(rt.cfgProvider) ? tryCall(rt.cfgProvider, []) : null;
      if (!v && rt.client) v = callMethod(rt.client, "pc4View");
      return v && typeof v === "object" ? v : null;
    }
    function cfgForEngine() {
      var v = fullView() || {};
      return { companion: v.companion || {}, care: v.care || {}, quietHours: v.quietHours || {}, sleep: v.sleep || {} };
    }
    function consentOn() {
      var v = fullView();
      return !!(v && v.privacy && v.privacy.localTaskText === true);
    }
    // consent 门：未激活或 privacy.localTaskText!==true → false（桥据此连行文本都不读）
    function consent() { return ready() && consentOn(); }

    // ---- grant 记账（requestId → grantId/kind；有界） ----
    function rememberLease(rid, grantId, kind) {
      if (!rid) return;
      if (!rt.leases[rid]) {
        rt.leaseKeys.push(rid);
        while (rt.leaseKeys.length > LEASE_MAX) { var old = rt.leaseKeys.shift(); delete rt.leases[old]; }
      }
      rt.leases[rid] = { grantId: grantId, kind: kind };
    }
    function forgetLease(rid) {
      if (!rid || !rt.leases[rid]) return;
      delete rt.leases[rid];
      var at = rt.leaseKeys.indexOf(rid);
      if (at >= 0) rt.leaseKeys.splice(at, 1);
    }
    function grantedIds() {
      var out = [];
      for (var k in rt.leases) if (hasOwn(rt.leases, k) && rt.leases[k].grantId) out.push(rt.leases[k].grantId);
      return out;
    }
    function presNum(name) {   // 身份回退链（G3）：pres 方法存在优先；缺席回退 rt.identity（08 桥激活沿喂入）——
      var v = callMethod(rt.pres, name);   // 协调器 grant/ack 按 focusGeneration/stageGeneration 逐字段对账，回 null 恒 focus_stale
      if (typeof v === "number" && isFinite(v)) return v;
      var f = rt.identity && rt.identity[name];
      return typeof f === "number" && isFinite(f) ? f : 0;
    }

    // ---- 引擎事件与效果执行 ----
    function engineEvent(evt) {
      if (!ready()) return;
      var out = rt.engine.onEvent(evt);
      runEffects(out && out.effects);
    }
    function runEffects(fx) {
      if (!rt.active || !fx || !fx.length) return;
      for (var i = 0; i < fx.length; i++) execEffect(fx[i]);
    }
    function execEffect(e) {
      if (!e || typeof e.effect !== "string") return;
      if (e.effect === "speak-request") doSpeakRequest(e);
      else if (e.effect === "bubble") {
        if (e.op === "clear") {   // lines.flavor 只清附加短句；缺 lines 清整颗气泡（表现层裁决）
          callMethod(rt.pres, "clearBubble", [e.actorKey || null, e.lines || null]);
        } else if (e.op === "show") doBubbleShow(e);
      } else if (e.effect === "status") {
        callMethod(rt.pres, "applyStatus", [e.actorKey || null, e.phase]);
      } else if (e.effect === "anim") {
        callMethod(rt.pres, "playAnim", [e.actorKey || null, e.reqId, e.animId]);
      } else if (e.effect === "cancel") {
        callMethod(rt.pres, "cancel", [e.scope]);
        if (e.scope && String(e.scope).indexOf("grant:") === 0) forgetLease(String(e.scope).slice(6));
      }
    }
    // speak-request → grant（greeting 已由主进程记账时引擎外直接不 grant：租约由核心 sweep 收口）
    function doSpeakRequest(e) {
      var kind = str(e.kind);
      var rid = e.meta && e.meta.requestId;
      if (!rt.client) return;
      if (kind === "greeting" && rt.bootGreetDone) return;
      var payload = {
        candidateId: rid || null, kind: kind, actorKey: e.actorKey || null,
        semanticId: e.semanticId || kind, meta: e.meta || {}, generation: rt.gen,
        focusGeneration: presNum("focusGeneration"), stageGeneration: presNum("stageGeneration"),
        /* R1-2(b)：协调器 scope 复查字段（PC4_REQ_KEYS 白名单内）——windowKey/configRevision 与
         * 身份镜像同源；sid/turnId 只在任务域 kind 携带（host-events.json grant.request）。 */
        windowKey: rt.identity.windowKey, configRevision: rt.configRevision,
        sid: (kind === "work" || kind === "terminal") ? (rt.lastSid || null) : null,
        turnId: (kind === "work" || kind === "terminal") ? (rt.lastTurnId || null) : null
      };
      callMethod(rt.client, "pc4Grant", [payload, function (res) {
        if (!rt.active) return;   // stop 后迟到回执：丢弃（主进程按无 ack 保守锁自收）
        if (res && res.ok === true && res.grantId) {
          rememberLease(rid, res.grantId, kind);
          engineEvent({ type: "grant.granted", grantId: res.grantId, kind: kind, candidateId: rid, expiresAt: num(res.expiresAt) });
        } else {
          engineEvent({ type: "grant.denied", kind: kind, reason: (res && res.error) || "denied" });
          callMethod(rt.pres, "cancel", ["grant:" + rid]);
        }
      }]);
    }
    // bubble show → presentation.showBubble(spec) → Promise<displayed|dropped> → 引擎记账 + client.pc4Ack
    function doBubbleShow(e) {
      var rid = e.requestId;
      var lease = rid ? rt.leases[rid] : null;
      var grantId = lease ? lease.grantId : null;
      var kind = lease ? lease.kind : "";
      if (!isFn(rt.pres && rt.pres.showBubble)) {
        finishAck(grantId, rid, kind, "dropped");   // 表现层缺席：按 dropped 结案，记账不悬空
        return;
      }
      var spec = {
        actorKey: e.actorKey || null, lines: e.lines || {}, semanticId: e.semanticId || "",
        ttlMs: num(e.ttlMs) !== undefined ? num(e.ttlMs) : null,
        priority: num(e.priority) !== undefined ? num(e.priority) : null,
        requestId: rid, kind: kind, lang: rt.lang
      };
      var out = callMethod(rt.pres, "showBubble", [spec]);
      if (out === undefined) out = "dropped";
      Promise.resolve(out).then(function (result) {
        finishAck(grantId, rid, kind, result === "displayed" ? "displayed" : "dropped");
      }, function () { finishAck(grantId, rid, kind, "dropped"); });
    }
    function finishAck(grantId, rid, kind, result) {
      if (!rt.active) return;
      engineEvent({ type: "grant.ack.result", grantId: grantId, result: result });   // 未知/重复：引擎幂等忽略
      if (grantId && rt.client) {
        callMethod(rt.client, "pc4Ack", [{
          grantId: grantId, result: result,
          focusGeneration: presNum("focusGeneration"), stageGeneration: presNum("stageGeneration")
        }]);
      }
      // 开机问候实际展示后才上报记账（主进程字段未实现时无回执，静默）
      if (result === "displayed" && kind === "greeting" && rt.client) {
        callMethod(rt.client, "pc4Event", [{ type: "boot-greet-done" }]);
      }
      forgetLease(rid);
    }

    // ---- 入站事件源（08 桥钩子喂入；runtime 只做归一+去抖，全部 ready() 短路） ----
    function onBridgeTaskSnapshot(d) {
      if (d && typeof d.sid === "string" && d.sid) { rt.lastSid = d.sid; rt.lastTurnId = str(d.turnId) || rt.lastTurnId; }
      if (!ready()) return;
      d = d && typeof d === "object" ? d : {};
      var sid = str(d.sid);
      if (!sid) return;
      var phase = str(d.phase) || "unknown";
      var turnId = str(d.turnId);
      var evt = { type: "task.snapshot", sid: sid, turnId: turnId, phase: phase, progressSupported: d.progressSupported === true };
      if (str(d.goalId)) evt.goalId = str(d.goalId);
      var n = num(d.seq); if (n !== undefined) evt.seq = n;
      var sc = num(d.subagentCount); if (sc !== undefined) evt.subagentCount = sc;
      if (d.progressMarker !== undefined && d.progressMarker !== null) evt.progressMarker = d.progressMarker;
      engineEvent(evt);   // 迟到/重复快照由引擎按 seq 收敛；相位沿的 status/anim 投影随效果执行
      var term = terminalOf(phase);
      if (term && turnId && rt.lastTermKey !== (sid + ":" + turnId + ":" + term)) {
        rt.lastTermKey = sid + ":" + turnId + ":" + term;
        // 渲染端 wire 终态一律 verified=false（只投影）；真 verified 由主进程复核后经 pc4-evt 下发
        engineEvent({ type: "task.terminal", sid: sid, turnId: turnId, kind: term, verified: false, isWholeGoal: false });
      }
    }
    function onBridgeActivity(d) {
      if (!ready()) return;
      var kind = d && str(d.kind);
      if (kind !== "input" && kind !== "composing" && kind !== "modal") return;
      var t = rt.now();
      var last = rt.activityAt[kind];
      if (typeof last === "number" && t - last < ACTIVITY_GAP_MS) return;   // ≥1s 一报
      rt.activityAt[kind] = t;
      engineEvent({ type: "user.activity", kind: kind });
    }
    function onBridgeFocus(d) {
      if (!ready()) return;
      d = d && typeof d === "object" ? d : {};
      var sig = (d.focused === true ? "f" : "n") + (d.visible !== false ? "v" : "h");
      if (rt.focusSig === sig) return;   // 补充门：变值沿才喂（权威在主进程 focusGeneration）
      rt.focusSig = sig;
      engineEvent({ type: "window.focus", focused: d.focused === true, visible: d.visible !== false });
      /* R1-2(a)：焦点镜像上报主进程（coordinator lastFocus 记账；grant 逐字段对账同源）。
       * 帧很小、已有 ≥1s 沿节流；IPC 失败静默（fail-closed 由 no_focus 兜）。 */
      if (rt.identity.windowKey !== null) {
        callMethod(rt.client, "pc4Event", [{ type: "window.focus", windowKey: rt.identity.windowKey,
          focusGeneration: rt.identity.focusGeneration, focused: d.focused === true, visible: d.visible !== false }]);
      }
    }
    function onBridgeRoster(d) {
      if (!ready()) return;
      d = d && typeof d === "object" ? d : {};
      if (typeof d.stageGeneration === "number" && d.stageGeneration > 0) {
        rt.identity.stageGeneration = d.stageGeneration;   // 桥计数推进（R1-2：grant stage_generation 对账源）
      }
      engineEvent({
        type: "roster.changed",
        keys: Array.isArray(d.keys) ? d.keys : [],
        primaryKey: str(d.primaryKey) || null,
        stageGeneration: rt.identity.stageGeneration
      });
      if (rt.identity.windowKey !== null) {
        callMethod(rt.client, "pc4Event", [{ type: "roster.changed", keys: Array.isArray(d.keys) ? d.keys : [],
          primaryKey: str(d.primaryKey) || null, stageGeneration: rt.identity.stageGeneration }]);
      }
    }
    function onBridgeSleepIntent(d) {
      if (!ready()) return;
      d = d && typeof d === "object" ? d : {};
      var key = str(d.petKey);
      if (key) engineEvent({ type: "sleep.intent", petKey: key, intent: d.intent === "manual" ? "manual" : "auto", on: d.on === true });
    }
    function onBridgeSleepPhase(d) {
      var key = ready() ? str(d && d.petKey) : "";
      if (key) engineEvent({ type: "sleep.phase", petKey: key, phase: str(d.phase) });
    }
    // submitted.meta 白名单收口：只认 {topicId?,memeId?,messageId}，其余字段（含任何原文）一律剥除
    function onBridgeSubmittedMeta(d) {
      if (!ready() || !consentOn()) return;
      d = d && typeof d === "object" ? d : {};
      var evt = { type: "submitted.meta" }, had = false;
      var tid = str(d.topicId); if (tid) { evt.topicId = tid; had = true; }
      var mid = str(d.memeId); if (mid) { evt.memeId = mid; had = true; }
      var msg = str(d.messageId); if (msg) { evt.messageId = msg; had = true; }
      if (had) engineEvent(evt);
    }
    function onBridgeNavigation() { engineEvent({ type: "lifecycle", kind: "navigation" }); }
    function onBridgeLifecycle(kind) {
      if (kind === "suspend" || kind === "resume" || kind === "boot") engineEvent({ type: "lifecycle", kind: kind });
    }

    // ---- 桥接线便捷件（宿主信号归一的桥侧重活收敛到本片，08 钩子保持薄） ----
    // turn-stats 统计 → 引擎 V2 相位词表（success/error/cancelled 只经 task.terminal 表达，由
    // onBridgeTaskSnapshot 在相位沿自动拆出；waiting=审批挂起，subagent=后台代理合成态）。
    function phaseOfStats(stats) {
      if (!stats) return "idle";
      if (stats.complete) {
        if (stats.state === "failed" || stats.phase === "error") return "error";
        if (stats.state === "completedSuccess") return "success";
        if (stats.state === "completedInterrupted") return "cancelled";
        return "idle";
      }
      if (stats.isCompact) return "compacting";
      if (stats.runningTool) {
        if (stats.runningTool.status === "pendingApproval") return "waiting";
        return stats.runningTool.name === "Agent" ? "subagent" : "tool";
      }
      return stats.phase === "writing" ? "typing" : stats.phase === "tool" ? "tool" : "thinking";
    }
    // submitted.meta 记账与分类收口（不引用语义分片符号，classify(text)→{topicId,memeId} 由桥注入）。只认
    // userInput(realUser) 新落窗行；首帧（绑定回放）只记账不喂；consent=false 连行文本都不读；非活跃轮只记账；
    // 记账表有界（>256 重建）。原文只活在闭包内存，出门面只传 id（白名单收口）。
    function scanSubmitted(handle, rows, activeTurnId, classify) {
      if (!ready() || !handle || !Array.isArray(rows) || !rows.length || !isFn(classify)) return;
      var first = !handle.pc4SubSeen;
      if (first) handle.pc4SubSeen = {};
      var seen = handle.pc4SubSeen, n = 0;
      for (var k in seen) if (hasOwn(seen, k) && ++n > 256) { handle.pc4SubSeen = {}; seen = handle.pc4SubSeen; break; }
      var consent = consentOn();
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var mid = r && typeof r.rowId === "string" && r.rowId ? r.rowId : "";
        if (!r || r.kind !== "userInput" || r.origin !== "realUser" || !mid || seen[mid]) continue;
        seen[mid] = true;   // 记账恒做：consent 关闭期间也不积账，防 consent 开启瞬间把历史行当新提交
        if (first || !consent || r.turnId !== activeTurnId) continue;   // consent=false：连 r.text 都不读
        var text = typeof r.text === "string" ? r.text : "";
        if (r.epilogueStart !== undefined) text = text.slice(0, r.epilogueStart);
        if (!String(text).replace(/\s+/g, "")) continue;
        var c = tryCall(classify, [text]);
        if (c && typeof c === "object") onBridgeSubmittedMeta({ messageId: mid, topicId: c.topicId, memeId: c.memeId });
      }
    }
    // 桥接线便捷启动：注入 core/client（可选 now/wall/lang/presentation/pump/cfgProvider）——引擎在片内构建
    // （时间/随机全注入，种子按代采样；cfg 挂 cfgForEngine 视图链）。表现层缺席时 showBubble 按 dropped 结案、
    // grant 记账不悬空（A07 接线后注入）。
    function autoStart(opts) {
      opts = opts && typeof opts === "object" ? opts : {};
      var core = opts.core || (typeof ZU_PC4_CORE !== "undefined" ? ZU_PC4_CORE : null);
      var lang = opts.lang === "en" ? "en" : "zh";
      var nowF = isFn(opts.now) ? opts.now : (typeof perfMs === "function" ? perfMs : function () { return Date.now(); });
      var wallF = isFn(opts.wall) ? opts.wall : function () { return Date.now(); };
      if (core && isFn(core.createEngine)) {
        var seedSrc = isFn(opts.seed) ? String(opts.seed()) : String(Date.now());
        opts.engine = core.createEngine({
          now: nowF, wall: wallF,
          rng: core.mulberry32(core.hashSeed("pc4:" + seedSrc)),
          cfg: function () { return cfgForEngine(); },
          lang: lang
        });
      }
      start({
        engine: opts.engine, client: opts.client, presentation: opts.presentation,
        cfgProvider: opts.cfgProvider, pump: opts.pump, now: nowF, lang: lang,
        onProtocolMismatch: opts.onProtocolMismatch
      });
    }
    // 主进程复核下发的可信事件（pc4-evt 推送；类型白名单）
    function onMainEvent(evt) {
      if (!ready() || !evt || typeof evt !== "object") return;
      var t = evt.type;
      if (t === "task.terminal" || t === "task.progress" || t === "goal.state" || t === "pause") engineEvent(evt);
      else if (t === "config.changed") {
        // 等 client 拉回最新 pc4View 后经 pc4-config 更新 rt.configRevision，避免新 rev 配旧视图
        onConfigChanged();
      }
    }
    function onConfigChanged() { engineEvent({ type: "config.changed" }); }   // pc4-config 推送/patch 成功后刷新：引擎按新窗重排

    // ---- 客户端推送分发（client.subscribe 回调；pc4-config 刷配置、pc4-evt 白名单喂引擎、pc4-sleep 镜像 sleep 意图） ----
    function onClientPush(m) {
      if (!rt.active || !m || typeof m !== "object") return;
      // pc4-config：当前无生产者（协调器 patch 成功改走 pc4-evt config.changed）；保留兼容旧 client 面/未来帧型
      if (m.kind === "pc4-config") { if (typeof m.revision === "number") rt.configRevision = m.revision; onConfigChanged(); return; }
      if (m.kind === "pc4-evt" && m.event && typeof m.event === "object") onMainEvent(m.event);
      if (m.kind === "pc4-sleep" && Array.isArray(m.intents)) {   // 协调器 sleep 广播（全量 sleepList）：归一成引擎 sleep.intent（词表 manual|auto）
        for (var i = 0; i < m.intents.length; i++) {
          var it = m.intents[i], key = it && str(it.petKey);
          if (key) engineEvent({ type: "sleep.intent", petKey: key, intent: it.intent === "manual" ? "manual" : "auto", on: it.on === true });
        }
      }
    }

    // ---- 拍驱动（零新增定时器：pump 挂表现层总拍；无 pump 时桥喂 pumpTick 兜底） ----
    function attachPump(pump) {   // 只认首发：后到注册一律忽略
      rt.pumpOff = null;
      rt.pumpAttached = false;
      if (!isFn(pump)) return;
      var off = null;
      try { off = pump(onPumpBeat); } catch (e) { off = null; }
      if (isFn(off)) { rt.pumpOff = off; rt.pumpAttached = true; }
    }
    function onPumpBeat() {
      if (!rt.active || !rt.engine || !rt.pumpAttached) return;
      var out = rt.engine.tick();
      runEffects(out && out.effects);
    }
    function pumpTick() {   // 桥喂拍兜底（pump 已挂时零操作；内部 100ms 节流）
      if (!rt.active || !rt.engine || rt.pumpAttached) return;
      var t = rt.now();
      if (t - rt.lastTickAt < TICK_FALLBACK_MS) return;
      rt.lastTickAt = t;
      var out = rt.engine.tick();
      runEffects(out && out.effects);
    }
    function detachPump() {
      if (rt.pumpOff) tryCall(rt.pumpOff, []);   // off 由注入方返回（自由函数，无 this 依赖）
      rt.pumpOff = null;
      rt.pumpAttached = false;
    }
    function detachClientSub() {
      if (rt.clientSub) tryCall(rt.clientSub, []);
      rt.clientSub = null;
    }
    function clearLeases() { rt.leases = {}; rt.leaseKeys = []; }


    // ---- 停用态（零表现、零 grant、零上报；可经再次 start 恢复） ----
    function deactivate(reason, detail) {
      rt.active = false;
      rt.mismatch = reason === "protocol_mismatch";
      rt.reason = detail ? String(detail) : (reason || null);
      detachPump();
      detachClientSub();
      clearLeases();   // 在途 grant 不逐个补 ack：主进程按租约过期保守锁自收
      callMethod(rt.pres, "cancel", ["all"]);
      callMethod(rt.pres, "dispose");   // H-1：表现层全量收口（观察器/画布/租约表归零）
      rt.pres = null;
    }

    // ---- 生命周期 ----
    function start(opts) {
      opts = opts && typeof opts === "object" ? opts : {};
      var gen = rt.gen + 1;
      deactivate(opts && opts.reason === "protocol_mismatch" ? "protocol_mismatch" : "restart");
      rt.gen = gen;
      rt.startedOnce = true;
      rt.engine = opts.engine || null;
      rt.client = opts.client && typeof opts.client === "object" ? opts.client : null;
      rt.pres = opts.presentation && typeof opts.presentation === "object" ? opts.presentation : null;
      rt.cfgProvider = isFn(opts.cfgProvider) ? opts.cfgProvider : null;
      rt.onProtocolMismatch = isFn(opts.onProtocolMismatch) ? opts.onProtocolMismatch : null;
      rt.lang = opts.lang === "en" ? "en" : "zh";
      rt.now = isFn(opts.now) ? opts.now : rt.now;
      rt.bootGreetDone = false;
      rt.lastTermKey = ""; rt.activityAt = {}; rt.focusSig = null; rt.lastTickAt = -1e12;
      if (!rt.engine || !rt.client) { rt.reason = "missing-engine-or-client"; return; }
      attachPump(opts.pump);
      callMethod(rt.client, "pc4Handshake", [function (hs) {
        if (rt.gen !== gen) return;   // start 竞态：旧代回执丢弃
        if (!hs || hs.ok !== true || hs.protocol !== PROTOCOL) {
          deactivate("protocol_mismatch", (hs && hs.error) || "protocol_mismatch");   // D17：冷热不一致 → 停用 + 提示完整重启
          if (rt.onProtocolMismatch) tryCall(rt.onProtocolMismatch, [{ error: rt.reason }]);
          return;
        }
        rt.bootGreetDone = hs.bootGreetDone === true;   // 主进程字段未实现 → false：回退引擎生命周期一次
        if (typeof hs.revision === "number") rt.configRevision = hs.revision;   // R1-2(b)：configRevision 对账源
        rt.active = true;
        rt.mismatch = false;
        rt.reason = null;
        rt.clientSub = callMethod(rt.client, "subscribe", [onClientPush]) || null;
        engineEvent({ type: "lifecycle", kind: "boot" });
      }]);
    }
    function stop(reason) {
      if (!rt.startedOnce) return;   // 幂等：从未 start 直接返回
      var pending = grantedIds();
      /* 已 granted 未 ack 的在途表现：先补发 dropped（幂等 ack；主进程按 dropped 不消耗冷却）
       * ——必须在 deactivate 之前取代际（deactivate 会置空 pres）。 */
      if (rt.client && pending.length) {
        var genF = presNum("focusGeneration"), genS = presNum("stageGeneration");
        for (var i = 0; i < pending.length; i++) {
          callMethod(rt.client, "pc4Ack", [{
            grantId: pending[i], result: "dropped",
            focusGeneration: genF, stageGeneration: genS
          }]);
        }
      }
      deactivate(str(reason) || "stop");
      rt.engine = null;   // 引擎弃用；cfgProvider 引用保留供收尾，下次 start 覆盖
    }
    function engineSnapshot() {
      var snap = (rt.active && rt.engine && isFn(rt.engine.snapshot)) ? rt.engine.snapshot() : null;
      return {
        active: rt.active, mismatch: rt.mismatch, reason: rt.reason,
        protocol: rt.active ? PROTOCOL : null,
        bootGreetDone: rt.bootGreetDone, pumpAttached: rt.pumpAttached,
        paused: snap ? snap.paused === true : false,   // D5 菜单「暂停/恢复陪伴」标签用
        engine: snap
      };
    }

    return {
      start: start, autoStart: autoStart, stop: stop, engineSnapshot: engineSnapshot,
      setFocusIdentity: function (part) {   // 桥注入身份（windowKey/focusGeneration/stageGeneration）
        var p = part && typeof part === "object" ? part : {};
        if (typeof p.windowKey === "string" && p.windowKey) rt.identity.windowKey = p.windowKey;
        if (typeof p.focusGeneration === "number" && p.focusGeneration > 0) rt.identity.focusGeneration = p.focusGeneration;
        if (typeof p.stageGeneration === "number" && p.stageGeneration > 0) rt.identity.stageGeneration = p.stageGeneration;
      },
      cfgForEngine: cfgForEngine, consent: consent, pumpTick: pumpTick,
      phaseOfStats: phaseOfStats, scanSubmitted: scanSubmitted,
      onBridgeTaskSnapshot: onBridgeTaskSnapshot,
      onBridgeActivity: onBridgeActivity,
      onBridgeFocus: onBridgeFocus,
      onBridgeRoster: onBridgeRoster,
      onBridgeSleepIntent: onBridgeSleepIntent,
      onBridgeSleepPhase: onBridgeSleepPhase,
      onBridgeSubmittedMeta: onBridgeSubmittedMeta,
      onBridgeNavigation: onBridgeNavigation,
      onBridgeLifecycle: onBridgeLifecycle,
      onMainEvent: onMainEvent,
      onConfigChanged: onConfigChanged
    };
  })();
