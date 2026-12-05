  // ---------- Pet 3.0 行为状态机 · 渲染端运行时门面 zuPetBhv（smart-pet-behavior.md（git 历史）；interfaces.md §5，v1） ----------
  // 职责：配置缓存与意图队列（pet-lib-bhv-get/set，CAS 重试 ≤2）、睡眠运行时（乐观本地 + pet-lib-sleep-set +
  // zuPetClient bhv 帧订阅）、主伙伴、每舞台单气泡 DOM 仲裁、一次性动画、碎碎念/梦话排期。
  // 边界：无自开定时器/监听——一切周期工作在 tick(now)（挂 zuMascotTick 100ms 拍，第二轮接线）；
  // zuPetClient.request 当前未公开（§11.3 未合并）→ typeof 守卫，缺则本地默认值模式（cfg/caps 为 null）；
  // 顶层零副作用：IIFE 只闭包声明与常量，window.__zusageDiag 只在函数体内原地追加字段。
  var zuPetBhv = (function () {
    var S = {
      disposed: false,
      doc: null, revision: -1, caps: null,
      loaded: false, loading: false, loadingAt: 0, loadNextAt: 0,
      cfgSubs: [],
      intents: {},            // path -> {value, dones:[{gid,fn}], prevmarker}
      groups: {},             // gid -> {fn, paths, settled}
      inflight: null,
      gid: 0,
      store: null,            // zuPetBhvNewStore()
      views: [],              // {rec, queue, active, chatOpen, menuOpen, preview, base, turnKey, seq, ...}
      sleep: {},              // petKey -> {asleep, phase, phaseUntil, epoch, at}
      clientSub: null,
      hidden: false, reduced: false,
      preview: null,
      dream: null,            // {petKey, nextAt}
      lineSeq: 0, dreamSeq: 0, evSeq: 0
    };

    function bhvReset() {
      S.disposed = false;
      S.doc = null; S.revision = -1; S.caps = null;
      S.loaded = false; S.loading = false; S.loadingAt = 0; S.loadNextAt = 0;
      S.cfgSubs = [];
      S.intents = {}; S.groups = {}; S.inflight = null;
      S.store = zuPetBhvNewStore();
      S.views = [];
      S.sleep = {};
      S.dream = null;
      S.hidden = false; S.reduced = false;
      S.preview = null;
    }

    function bhvNow() {
      if (typeof Date === "function" && typeof Date.now === "function") {
        try { return Date.now(); } catch (e) { }
      }
      return 0;
    }

    function bhvStale() {
      try { if (typeof stale === "function" && stale()) return true; } catch (e) { }
      return false;
    }

    function bhvEnsureStore() {
      if (!S.store) S.store = zuPetBhvNewStore();   // 惰性构造：顶层零副作用（IIFE 不在装载期建对象图）
      return S.store;
    }

    function bhvL(zh, en) {
      try { if (typeof L === "function") return L(zh, en); } catch (e) { }
      return zh;
    }

    function bhvDocHidden() {
      try { if (typeof zuDocHidden === "function" && zuDocHidden()) return true; } catch (e) { }
      try {
        if (typeof document !== "undefined" && document && document.hidden === true) return true;
      } catch (e) { }
      return false;
    }

    function bhvFocused() {
      try {
        if (typeof document !== "undefined" && document && typeof document.hasFocus === "function") return document.hasFocus();
      } catch (e) { }
      return true;
    }

    function bhvLines(cat, phase) {
      if (!ZU_PET_BHV_LINES) return null;
      if (cat === "work" && phase && ZU_PET_BHV_LINES.work && ZU_PET_BHV_LINES.work[phase]) {
        var w = ZU_PET_BHV_LINES.work[phase];
        return bhvL(w.zh, w.en);
      }
      var p = ZU_PET_BHV_LINES[cat];
      return p ? bhvL(p.zh, p.en) : null;
    }

    function bhvRand(iv) {
      if (!iv || iv.length < 2) return 60000;
      var lo = iv[0], hi = iv[1];
      if (!(hi > lo)) return lo;
      return lo + Math.random() * (hi - lo);
    }

    function bhvActorKeyOf(actor) {
      try { return zuPetBhvActorPetKeyOf(actor); } catch (e) { return null; }
    }

    function bhvIsAsleep(petKey) {
      var rec = petKey ? S.sleep[petKey] : null;
      return !!(rec && rec.asleep);
    }

    function bhvSleepPhaseOf(petKey) {
      var rec = petKey ? S.sleep[petKey] : null;
      if (!rec) return "awake";
      if (rec.asleep) return rec.phase === "enter" ? "enter" : "loop";
      return rec.phase === "exit" ? "exit" : "awake";
    }

    function bhvPickAnimReq(rec, actor, now) {
      if (S.disposed) bhvReset();
      var view = bhvView(rec, false);
      if (!view) return null;
      if (typeof now !== "number" || !isFinite(now)) now = bhvNow();
      var pk = bhvActorKeyOf(actor);
      var ctx = { turnKey: view.turnKey, hidden: S.hidden, sleeping: pk ? bhvIsAsleep(pk) : false };
      var reqs = [];
      for (var i = 0; i < view.anims.length; i++) {
        var r = view.anims[i];
        if (r.petKey && r.petKey !== pk) continue;
        reqs.push(r);
      }
      return zuPetBhvAnimPickReq(reqs, ctx, now);
    }

    // ---------- 舞台视图 ----------
    function bhvView(rec, create) {
      if (!rec) return null;
      for (var i = 0; i < S.views.length; i++) if (S.views[i].rec === rec) return S.views[i];
      if (!create || !rec.stage) return null;
      var v = {
        rec: rec, stageEl: rec.stage,
        queue: [], active: null, anims: [],
        chatOpen: false, menuOpen: false, preview: rec.isPreview === true,
        base: "idle", waiting: false, lastWorkBase: "", lastWait: false,
        turnKey: null, seq: 0, lineSalt: -1,
        whisperNextAt: 0,
        anchor: null   // {left, top}
      };
      S.views.push(v);
      return v;
    }

    function bhvPruneViews() {
      for (var i = S.views.length - 1; i >= 0; i--) {
        var v = S.views[i];
        var gone = !v.rec || !v.rec.stage;
        if (!gone && typeof v.rec.stage.isConnected !== "undefined") gone = v.rec.stage.isConnected === false;
        if (gone) {
          bhvRemoveActive(v);
          S.views.splice(i, 1);
        }
      }
    }

    function bhvPrimaryActor(view) {
      var actors = view.rec && view.rec.actors;
      if (!actors || !actors.length) return null;
      var roster = [], keys = [];
      for (var i = 0; i < actors.length; i++) {
        var pk = bhvActorKeyOf(actors[i]);
        if (!pk) continue;
        roster.push({ key: pk, enabled: true, sleeping: bhvIsAsleep(pk) });
        keys.push(pk);
      }
      if (!roster.length) return null;
      var preferred = S.doc && typeof S.doc.primaryPetKey === "string" ? S.doc.primaryPetKey : null;
      var chosen = zuPetBhvPrimaryPet(preferred, roster);
      if (!chosen) return null;
      for (var j = 0; j < actors.length; j++) {
        if (keys[j] === chosen) return actors[j];
      }
      return null;
    }

    function bhvActorOfPetKey(petKey) {
      for (var i = 0; i < S.views.length; i++) {
        var actors = S.views[i].rec && S.views[i].rec.actors;
        if (!actors) continue;
        for (var j = 0; j < actors.length; j++) {
          if (bhvActorKeyOf(actors[j]) === petKey) return { view: S.views[i], actor: actors[j] };
        }
      }
      return null;
    }

    // ---------- 诊断（原地追加，绝不替换 __zusageDiag.pet） ----------
    function bhvDiag() {
      try {
        var d = typeof window !== "undefined" && window ? window.__zusageDiag : null;
        if (!d || !d.pet) return;
        var shown = 0;
        for (var i = 0; i < S.views.length; i++) if (S.views[i].active) shown++;
        var asleep = 0;
        for (var k in S.sleep) {
          if (Object.prototype.hasOwnProperty.call(S.sleep, k) && S.sleep[k] && S.sleep[k].asleep) asleep++;
        }
        d.pet.bhvBubbles = shown;
        d.pet.bhvAsleep = asleep;
      } catch (e) { }
    }

    // ---------- 气泡 DOM ----------
    function bhvRemoveActive(view) {
      if (!view.active) return;
      try {
        var el = view.active.el;
        if (el && el.parentNode) el.parentNode.removeChild(el);
      } catch (e) { }
      view.active = null;
    }

    function bhvBubbleCss() {
      // 颜色内层回退复用既有已登记形态（tests/overlay-ui-token-wraps.test.cjs GOLD_FORMS），不新增快照条目
      return "position:absolute;z-index:40;max-width:260px;padding:5px 9px;" +
        "border-radius:var(--zu-ui-r-md,var(--radius-md,.375rem));" +
        "background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#1a1d24));" +
        "color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));" +
        "border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));" +
        "box-shadow:var(--zu-ui-sh-popover);" +
        "font-size:var(--zu-ui-fs-caption,var(--text-ui-caption,calc(var(--ui-font-size,14px) - 1px)));" +
        "line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;" +
        "word-break:break-word;overflow-wrap:anywhere;white-space:normal;pointer-events:auto;cursor:default";
    }

    // 气泡锚点 actor：事件自带的 actor 失活（el 已不在文档里——舞台重填会换一批 actor 对象）时在本舞台找
    // 现役的同键继任者，再退到主伙伴 / 首个 actor；都没有活着的 el 返回 null。只在本舞台找：别的舞台
    //（别的分栏/预览）有同键伙伴，拿它的 rect 会把气泡定位到舞台外
    function bhvAnchorActor(view, ev) {
      var live = function (a) { return !!(a && a.el && a.el.isConnected !== false && a.el.getBoundingClientRect); };
      var a = ev && ev.actor;
      if (live(a)) return a;
      var actors = (view.rec && view.rec.actors) || [];
      if (a && ev.petKey) {
        for (var i = 0; i < actors.length; i++) {
          if (live(actors[i]) && bhvActorKeyOf(actors[i]) === ev.petKey) return actors[i];
        }
      }
      var prim = bhvPrimaryActor(view);
      if (live(prim)) return prim;
      return live(actors[0]) ? actors[0] : null;
    }

    function bhvPlaceBubble(view, ev, el) {
      var stageEl = view.stageEl, actor = bhvAnchorActor(view, ev), anchorEl = actor ? actor.el : null;
      if (!stageEl.getBoundingClientRect || !anchorEl || !anchorEl.getBoundingClientRect) return;
      var sr = stageEl.getBoundingClientRect();
      var ar = anchorEl.getBoundingClientRect();
      if (!sr || !ar) return;
      var bw = el.offsetWidth || 120, bh = el.offsetHeight || 30;
      // 贴可见头顶（v590）：底边停在头顶上方 6px。停靠舞台只有伙伴盒子那么高，气泡要溢出到舞台上方
      //（舞台 overflow:visible），所以上界看视口而不是舞台顶——只有连视口上沿都放不下才下翻到伙伴下方
      var head = typeof zuMascotHeadTop === "function" ? +zuMascotHeadTop(actor) : 0;
      if (!isFinite(head) || head < 0) head = 0;
      var vy = ar.top + head - bh - 6;
      if (vy < 8) vy = ar.bottom + 6;
      var top = vy - sr.top;
      var left = ar.left - sr.left + ar.width / 2 - bw / 2;
      var pad = 4;
      if (left < pad) left = pad;
      if (left + bw > sr.width - pad) left = Math.max(pad, sr.width - bw - pad);
      el.style.left = Math.round(left) + "px";
      el.style.top = Math.round(top) + "px";
      view.anchor = { left: ar.left, top: ar.top };
    }

    function bhvAnchorMoved(view) {
      if (!view.active || !view.active.el) return false;
      var anchor = bhvAnchorActor(view, view.active.ev);
      if (!anchor) return false;
      var ar = anchor.el.getBoundingClientRect();
      var a = view.anchor;
      if (!ar || !a) return true;
      return Math.abs(ar.left - a.left) > 8 || Math.abs(ar.top - a.top) > 8;
    }

    function bhvShowBubble(view, ev) {
      var doc = null;
      try { doc = view.stageEl.ownerDocument || (typeof document !== "undefined" ? document : null); } catch (e) { }
      if (!doc || typeof doc.createElement !== "function") return;
      var el = null;
      try {
        el = doc.createElement("div");
        el.className = "zu-pet3-bubble";
        el.setAttribute("role", "status");
        el.setAttribute("aria-label", ev.text);
        el.title = ev.text;   // 完整文本可访问（视觉按 2 行截断）
        el.textContent = ev.text;
        el.style.cssText = bhvBubbleCss();
        view.stageEl.appendChild(el);
      } catch (e) { return; }
      el.addEventListener("pointerdown", function () { bhvCloseEvent(view, ev); });   // 手动关闭只清当前事件
      view.active = { ev: ev, el: el };
      bhvPlaceBubble(view, ev, el);
    }

    function bhvSyncBubble(view, now) {
      // 过期清理
      var q = view.queue;
      for (var i = q.length - 1; i >= 0; i--) {
        var ev = q[i];
        if (ev.expiresAt !== null && now >= ev.expiresAt) q.splice(i, 1);
      }
      // 睡眠/归属过滤：自动泡归属走主伙伴醒着备用链（01-UI §1）——发言者不存在（全睡/无 actor）时
      // 非 dream/wake 事件一律不出（全部睡眠无自动气泡）；梦话/醒泡自带 petKey，随其主人睡眠相位放行。
      var speaker = bhvPrimaryActor(view);
      var speakerKey = speaker ? bhvActorKeyOf(speaker) : null;
      var stageSleep = "awake";
      var usable = [];
      for (var j = 0; j < q.length; j++) {
        var e2 = q[j];
        if (e2.kind === "dream" || e2.kind === "wake") {
          var ph = e2.petKey ? bhvSleepPhaseOf(e2.petKey) : "awake";
          if (ph !== "awake") stageSleep = ph;   // enter/loop/exit 期间 dream/wake 才可展示
          usable.push(e2);
        } else if (speakerKey) {
          usable.push(e2);
        }
      }
      var pick = zuPetBhvPickBubble({ hidden: S.hidden, disposed: false, chatOpen: view.chatOpen, sleep: stageSleep }, usable, now);
      if (!pick) { bhvRemoveActive(view); return; }
      if (view.active && view.active.ev === pick) {
        var el = view.active.el;
        // 气泡元素被外部摘掉（舞台重填 zuMascotPopulateStage 的 innerHTML="" 会清掉舞台全部子节点）：
        // 下一拍按原事件重建，TTL 不重置；否则同一个事件不会再画出来
        if (el && el.parentNode !== view.stageEl) view.active = null;
        else {
          if (el && pick.text !== el.textContent) {
            el.textContent = pick.text;
            el.title = pick.text;
            el.setAttribute("aria-label", pick.text);
            view.active.textAt = now;
          }
          if (bhvAnchorMoved(view)) bhvPlaceBubble(view, pick, el);
          return;
        }
      }
      bhvRemoveActive(view);
      bhvShowBubble(view, pick);
    }

    function bhvCloseEvent(view, ev) {
      var at = view.queue.indexOf(ev);
      if (at >= 0) view.queue.splice(at, 1);   // 只清当前事件，不影响其它与后续
      if (view.active && view.active.ev === ev) {
        bhvRemoveActive(view);
        bhvSyncBubble(view, bhvNow());
      }
    }

    function bhvDropMerge(view, mergeKey) {
      var q = view.queue;
      for (var i = q.length - 1; i >= 0; i--) {
        if (q[i].mergeKey === mergeKey) {
          var ev = q[i];
          q.splice(i, 1);
          if (view.active && view.active.ev === ev) bhvRemoveActive(view);
        }
      }
    }

    // ---------- say / 仲裁入口 ----------
    function bhvSayInternal(view, actor, kind, text, opts) {
      opts = opts || {};
      var ttl = ZU_PET_BHV_BUBBLE_TTL[kind] !== undefined ? ZU_PET_BHV_BUBBLE_TTL[kind] : null;
      if (typeof opts.ttlMs === "number" && isFinite(opts.ttlMs) && opts.ttlMs >= 0) ttl = opts.ttlMs;
      var now = bhvNow();
      var mergeKey = opts.mergeKey || (kind + ":" + (opts.source || (actor ? (bhvActorKeyOf(actor) || "") : "")));
      var ev = {
        id: ++S.evSeq, kind: kind, text: String(text), mergeKey: mergeKey,
        createdAt: now, expiresAt: ttl === null ? null : now + ttl,
        actor: actor || null, petKey: actor ? bhvActorKeyOf(actor) : (opts.petKey || null)
      };
      var q = view.queue;
      for (var i = 0; i < q.length; i++) {
        if (q[i].mergeKey === mergeKey) {
          var hit = q[i];   // 同类合并：只换文本，不刷新 TTL（不无限续期）；闭包捕获事件引用而非循环变量
          if (hit.text !== ev.text) hit.text = ev.text;
          return { cancel: function () { bhvCloseEvent(view, hit); } };
        }
      }
      q.push(ev);
      while (q.length > 6) q.shift();   // 队列有界
      bhvSyncBubble(view, now);
      return { cancel: function () { bhvCloseEvent(view, ev); } };
    }

    // ---------- 睡眠 ----------
    function bhvSleepAdvance(now) {
      for (var k in S.sleep) {
        if (!Object.prototype.hasOwnProperty.call(S.sleep, k)) continue;
        var rec = S.sleep[k];
        if (rec.phase === "enter" && now >= rec.phaseUntil) rec.phase = "loop";
        else if (rec.phase === "exit" && now >= rec.phaseUntil) { rec.phase = "awake"; rec.phaseUntil = 0; }
      }
    }

    function bhvApplySleep(sleepMap, now) {
      if (!sleepMap || typeof sleepMap !== "object") return;
      for (var pk in sleepMap) {
        if (!Object.prototype.hasOwnProperty.call(sleepMap, pk)) continue;
        if (!zuPetBhvPetKeyValid(pk)) continue;
        var v = sleepMap[pk];
        if (!v || typeof v !== "object") continue;
        var rec = S.sleep[pk];
        if (!rec) rec = S.sleep[pk] = { asleep: false, phase: "awake", phaseUntil: 0, epoch: 0, at: 0 };
        if (typeof v.epoch === "number" && isFinite(v.epoch) && v.epoch < rec.epoch) continue;   // 旧回执/旧帧无效
        var wasAsleep = rec.asleep;
        if (typeof v.epoch === "number" && isFinite(v.epoch)) rec.epoch = v.epoch;
        if (typeof v.at === "number") rec.at = v.at;
        rec.asleep = v.state === "asleep";
        if (rec.asleep) {
          // 权威说睡着 = 已经在睡：本地 enter 过渡直接收口为 loop，不重放入睡动画
          rec.phase = "loop";
          rec.phaseUntil = 0;
        } else if (wasAsleep) {
          rec.phase = "exit";
          rec.phaseUntil = now + ZU_PET_BHV_SLEEP_EXIT_MS;
        } else {
          rec.phase = "awake";
          rec.phaseUntil = 0;
        }
      }
    }

    function bhvSleepSend(petKey, asleep) {
      if (!bhvClientOk()) return;
      var rec = S.sleep[petKey];
      if (!rec) return;
      var epoch = rec.epoch;
      zuPetClient.request("pet-lib-sleep-set", { petKey: petKey, state: asleep ? "asleep" : "awake", epoch: epoch }, function (res) {
        if (S.disposed || bhvStale()) return;
        if (!res || typeof res !== "object") return;
        if (res.ok === true) {
          bhvApplySleep(res.sleep, bhvNow());   // 权威状态（旧 epoch 在 Apply 内丢弃）
        } else if (res.error === "unsupported") {
          if (S.caps && S.caps.sleepSync !== undefined) S.caps.sleepSync = false;
        }
        // invalid / stale_epoch：保留本地乐观态，等权威 bhv 帧对账
      });
    }

    // ---------- 主进程客户端（能力守卫） ----------
    function bhvClientOk() {
      return typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.request === "function";
    }

    function bhvCapsOff() {
      return {
        protocol: 1,
        notify: { supported: false, reason: "restart-required" },
        env: { supported: false }, chat: { supported: false }, chatModels: false,
        sleepSync: false, extensions: false, eventSource: "none"
      };
    }

    function bhvEnsureClient() {
      if (S.clientSub || !bhvClientOk()) return;
      if (typeof zuPetClient.subscribe === "function") {
        S.clientSub = zuPetClient.subscribe(function (msg) {
          if (S.disposed || !msg || typeof msg !== "object") return;
          if (msg.kind === "bhv") {
            if (typeof msg.bhvRevision === "number") S.revision = Math.max(S.revision, msg.bhvRevision);
            bhvApplySleep(msg.sleep, bhvNow());
          }
        });
      }
    }

    /* 首读是无看门被动读（request ms=0，v554 生命周期先例：开机即发的请求不留定时器）：回执丢失时
     * 没有 timeout 回执来复位 loading，靠 tick 的时钟判定重发（正常回执毫秒级，15s 仍未落定即视为丢失）。 */
    var ZU_PET_BHV_LOAD_LOST_MS = 15000;
    function bhvEnsureLoaded() {
      if (S.loaded || S.disposed || !bhvClientOk()) return;
      if (S.loading) {
        if (bhvNow() - S.loadingAt < ZU_PET_BHV_LOAD_LOST_MS) return;
        S.loading = false;   // 迟到回执照常应用（幂等），不丢弃
      }
      if (S.loadNextAt && bhvNow() < S.loadNextAt) return;
      S.loading = true;
      S.loadingAt = bhvNow();
      zuPetClient.request("pet-lib-bhv-get", {}, function (res) {
        S.loading = false;
        if (S.disposed || bhvStale()) return;
        if (res && res.ok === true) {
          S.loaded = true;
          if (typeof res.revision === "number") S.revision = res.revision;
          if (res.doc && typeof res.doc === "object") S.doc = res.doc;
          if (res.caps && typeof res.caps === "object") S.caps = res.caps;
          bhvApplyPendingOptimistic();
          bhvNotifyCfg();
          bhvFlush();
        } else if (!res || res.error === "unsupported" || res.kind === "unavailable") {
          S.loaded = true;
          S.caps = bhvCapsOff();
        } else {
          S.loadNextAt = bhvNow() + 30000;   // io_error/corrupt：退避，由后续 tick/访问重试
        }
      }, 0);
    }

    function bhvNotifyCfg() {
      var subs = S.cfgSubs.slice();
      for (var i = 0; i < subs.length; i++) {
        try { subs[i](S.doc); } catch (e) { }
      }
    }

    // ---------- 配置路径读写（乐观应用/回滚） ----------
    function bhvDocSegs(path) { return String(path).split("."); }

    function bhvDocGet(path) {
      if (!S.doc || typeof S.doc !== "object") return undefined;
      var segs = bhvDocSegs(path), cur = S.doc;
      for (var i = 0; i < segs.length; i++) {
        if (!cur || typeof cur !== "object") return undefined;
        if (!Object.prototype.hasOwnProperty.call(cur, segs[i])) return undefined;
        cur = cur[segs[i]];
      }
      return cur;
    }

    function bhvDocSet(path, value) {
      if (!S.doc || typeof S.doc !== "object") return false;
      var segs = bhvDocSegs(path), cur = S.doc;
      for (var i = 0; i < segs.length - 1; i++) {
        var nxt = cur[segs[i]];
        if (!nxt || typeof nxt !== "object") {
          try { nxt = cur[segs[i]] = {}; } catch (e) { return false; }
        }
        cur = nxt;
      }
      try { cur[segs[segs.length - 1]] = value; } catch (e) { return false; }
      return true;
    }

    function bhvApplyPendingOptimistic() {
      var changed = false;
      for (var p in S.intents) {
        if (!Object.prototype.hasOwnProperty.call(S.intents, p)) continue;
        var entry = S.intents[p];
        if (entry.prevmarker === undefined) entry.prevmarker = { has: bhvDocHas(p), v: bhvDocGet(p) };
        if (bhvDocSet(p, entry.value)) changed = true;
      }
      if (changed) bhvNotifyCfg();
    }

    function bhvDocHas(path) {
      if (!S.doc || typeof S.doc !== "object") return false;
      var segs = bhvDocSegs(path), cur = S.doc;
      for (var i = 0; i < segs.length - 1; i++) {
        if (!cur || typeof cur !== "object" || !Object.prototype.hasOwnProperty.call(cur, segs[i])) return false;
        cur = cur[segs[i]];
      }
      return cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, segs[segs.length - 1]);
    }

    function bhvCheckPath(path) {
      var segs = bhvDocSegs(path);
      for (var i = 0; i < segs.length; i++) {
        if (zuPetBhvBadSeg(segs[i])) throw new Error("bad intent path: " + path);
      }
    }

    function bhvSettleGroup(gid, res) {
      var g = S.groups[gid];
      if (!g || g.settled) return;
      g.settled = true;
      delete S.groups[gid];
      try { g.fn(res); } catch (e) { }
    }

    function bhvFailDones(entry, errRes) {
      var dones = entry.dones || [];
      entry.dones = [];
      for (var i = 0; i < dones.length; i++) bhvSettleGroup(dones[i].gid, errRes);
    }

    function bhvOkDones(entry, res) {
      var dones = entry.dones || [];
      entry.dones = [];
      for (var i = 0; i < dones.length; i++) bhvSettleGroup(dones[i].gid, res);
    }

    function bhvFlush() {
      if (S.inflight || S.disposed) return;
      var paths = [];
      for (var p in S.intents) {
        if (Object.prototype.hasOwnProperty.call(S.intents, p)) paths.push(p);
      }
      if (!paths.length) return;
      if (paths.length > 64) paths = paths.slice(0, 64);
      if (!bhvClientOk()) {
        // 本地默认值模式：意图保留在队（能力就绪后 flush），done 先按 unsupported 结算一次
        for (var i = 0; i < paths.length; i++) bhvFailDones(S.intents[paths[i]], { ok: false, error: "unsupported" });
        return;
      }
      var patch = {}, sent = {};
      for (var j = 0; j < paths.length; j++) {
        var p2 = paths[j], entry = S.intents[p2];
        patch[p2] = entry.value;
        if (entry.prevmarker === undefined) entry.prevmarker = { has: bhvDocHas(p2), v: bhvDocGet(p2) };
        sent[p2] = entry.value;
      }
      S.inflight = { patch: patch, sent: sent, paths: paths, expected: S.revision >= 0 ? S.revision : 0, attempt: 0 };
      bhvSendInflight();
    }

    function bhvSendInflight() {
      var f = S.inflight;
      if (!f) return;
      zuPetClient.request("pet-lib-bhv-set", { expectedRevision: f.expected, patch: f.patch }, function (res) {
        if (S.disposed || bhvStale() || S.inflight !== f) return;
        if (res && res.ok === true) {
          if (typeof res.revision === "number") S.revision = res.revision;
          if (res.doc && typeof res.doc === "object") S.doc = res.doc;
          for (var i = 0; i < f.paths.length; i++) {
            var p = f.paths[i], entry = S.intents[p];
            if (entry && entry.value === f.sent[p]) {
              delete S.intents[p];
              bhvOkDones(entry, { ok: true, revision: S.revision });
            } else if (entry) {
              bhvOkDones(entry, { ok: true, revision: S.revision });   // 期间被更高值覆盖：该 done 随最新值一并结算
            }
          }
          S.inflight = null;
          bhvNotifyCfg();
          bhvFlush();
          return;
        }
        var err = res && typeof res.error === "string" ? res.error : "bad-reply";
        if (err === "conflict" && res.doc && typeof res.doc === "object" && f.attempt < 2) {
          // CAS 重基：权威 doc 落地 → 重放未决意图 → 重发（最多 2 次）
          S.revision = typeof res.revision === "number" ? res.revision : f.expected;
          S.doc = res.doc;
          bhvApplyPendingOptimistic();
          f.attempt++;
          f.expected = S.revision;
          var patch = {}, paths = [];
          for (var p2 in S.intents) {
            if (Object.prototype.hasOwnProperty.call(S.intents, p2)) { paths.push(p2); patch[p2] = S.intents[p2].value; }
          }
          if (!paths.length) { S.inflight = null; return; }
          if (paths.length > 64) paths = paths.slice(0, 64);
          f.paths = paths; f.patch = patch; f.sent = patch;
          bhvSendInflight();
          return;
        }
        if (err === "invalid" && res.invalidKeys && res.invalidKeys.length) {
          for (var k = 0; k < res.invalidKeys.length; k++) {
            var bad = res.invalidKeys[k], e2 = S.intents[bad];
            if (e2) { delete S.intents[bad]; bhvFailDones(e2, { ok: false, error: "invalid" }); }
          }
          S.inflight = null;
          bhvFlush();   // 其余意图继续
          return;
        }
        // 最终失败：回滚受影响项（doc 恢复 + 意图丢弃），其它意图保留
        for (var m = 0; m < f.paths.length; m++) {
          var p3 = f.paths[m], e3 = S.intents[p3];
          if (!e3) continue;
          var prev = e3.prevmarker;
          if (prev && prev.has) bhvDocSet(p3, prev.v);
          else if (prev && !prev.has && bhvDocHas(p3) && bhvDocGet(p3) === f.sent[p3]) bhvDocDelete(p3);
          delete S.intents[p3];
          bhvFailDones(e3, { ok: false, error: err });
        }
        S.inflight = null;
        bhvNotifyCfg();
        bhvFlush();
      });
    }

    function bhvDocDelete(path) {
      if (!S.doc || typeof S.doc !== "object") return;
      var segs = bhvDocSegs(path), cur = S.doc;
      for (var i = 0; i < segs.length - 1; i++) {
        if (!cur || typeof cur !== "object") return;
        cur = cur[segs[i]];
      }
      if (cur && typeof cur === "object") {
        try { delete cur[segs[segs.length - 1]]; } catch (e) { }
      }
    }

    // ---------- 相位投影 ----------
    function bhvPhaseBubble(view, res, sid, turnId, now) {
      var base = res.base;
      var isWork = base === "thinking" || base === "typing" || base === "building" || base === "subagent" || base === "compacting";
      if (isWork) {
        if (view.lastWorkBase !== base) {
          view.lastWorkBase = base;
          view.workSid = sid;
          if (view.lineSalt < 0) view.lineSalt = S.lineSeq++;
          var line = zuPetBhvLinePick(bhvLines("work", base), view.lineSalt);
          if (line) bhvSayInternal(view, null, "work", line, { mergeKey: "work:" + sid, source: sid });
        }
      } else if (view.lastWorkBase) {
        view.lastWorkBase = "";
        bhvDropMerge(view, "work:" + (view.workSid || sid));   // 状态结束即收
      }
      if (base === "waiting") {
        if (!view.lastWait) {
          view.lastWait = true;
          view.waitSid = sid;
          var wline = zuPetBhvLinePick(bhvLines("work", "waiting"), (view.lineSalt < 0 ? (view.lineSalt = S.lineSeq++) : view.lineSalt) + 1);
          if (wline) bhvSayInternal(view, null, "waiting", wline, { mergeKey: "waiting:" + sid, source: sid });
        }
      } else if (view.lastWait) {
        view.lastWait = false;
        bhvDropMerge(view, "waiting:" + (view.waitSid || sid));
      }
      if (res.celebrate && res.policy === "success") {
        bhvSayInternal(view, null, "success", bhvL("搞定！", "Done!"), { mergeKey: "success:" + sid + ":" + (turnId || "") });
      } else if (res.celebrate && res.policy === "error") {
        bhvSayInternal(view, null, "error", bhvL("这轮出错了", "This turn failed"), { mergeKey: "error:" + sid + ":" + (turnId || "") });
      }
    }

    function bhvWhisperTick(view, now) {
      var iv = zuPetBhvWhisperInterval(S.doc && S.doc.whisper ? S.doc.whisper : null);
      if (!iv) { view.whisperNextAt = 0; return; }
      if (S.hidden || view.chatOpen || view.menuOpen || view.preview || bhvDocHidden() || !bhvFocused() ||
        view.base !== "idle") {
        view.whisperNextAt = 0;   // 暂停即失效，恢复后重排不补播
        return;
      }
      if (view.active && view.active.ev.kind !== "whisper" && view.active.ev.kind !== "click") {
        view.whisperNextAt = 0;
        return;
      }
      var prim = bhvPrimaryActor(view);
      if (!prim || bhvIsAsleep(bhvActorKeyOf(prim))) { view.whisperNextAt = 0; return; }
      if (!view.whisperNextAt) { view.whisperNextAt = now + bhvRand(iv); return; }
      if (now >= view.whisperNextAt) {
        if (view.lineSalt < 0) view.lineSalt = S.lineSeq++;
        var line = zuPetBhvLinePick(bhvLines("idle"), view.lineSalt);
        if (line) bhvSayInternal(view, prim, "whisper", line, { mergeKey: "whisper" });
        view.whisperNextAt = now + bhvRand(iv);
      }
    }

    function bhvDreamTick(now) {
      var iv = zuPetBhvDreamInterval(S.doc && S.doc.sleep ? S.doc.sleep : null);
      if (!iv) { S.dream = null; return; }
      var target = null;
      for (var i = 0; i < S.views.length && !target; i++) {
        var view = S.views[i];
        if (view.preview) continue;
        var actors = view.rec && view.rec.actors;
        if (!actors) continue;
        for (var j = 0; j < actors.length; j++) {
          var pk = bhvActorKeyOf(actors[j]);
          if (pk && bhvIsAsleep(pk)) { target = { view: view, actor: actors[j], petKey: pk }; break; }
        }
      }
      if (!target) { S.dream = null; return; }   // 没有睡宠（或全部无锚）：不排期
      if (!S.dream || S.dream.petKey !== target.petKey) {
        S.dream = { petKey: target.petKey, nextAt: now + bhvRand(iv) };
        return;
      }
      if (now >= S.dream.nextAt) {
        var line = zuPetBhvLinePick(bhvLines("dream"), S.dreamSeq++);
        if (line) bhvSayInternal(target.view, target.actor, "dream", line, { mergeKey: "dream:" + target.petKey, petKey: target.petKey });
        S.dream.nextAt = now + bhvRand(iv);
      }
    }

    function bhvStageTick(view, now) {
      bhvSyncBubble(view, now);
      bhvWhisperTick(view, now);
      var arr = view.anims;
      for (var i = arr.length - 1; i >= 0; i--) {
        var r = arr[i];
        if (!zuPetBhvAnimUsable(r, { turnKey: view.turnKey, hidden: S.hidden, sleeping: r.petKey ? bhvIsAsleep(r.petKey) : false }, now)) {
          arr.splice(i, 1);
        }
      }
    }

    // ---------- 公开门面 ----------
    var api = {
      cfg: function () {
        if (S.disposed) bhvReset();
        bhvEnsureLoaded();
        return S.doc;
      },
      onCfg: function (fn) {
        if (S.disposed) bhvReset();
        bhvEnsureLoaded();
        if (typeof fn !== "function") return function () { };
        S.cfgSubs.push(fn);
        return function () {
          var at = S.cfgSubs.indexOf(fn);
          if (at >= 0) S.cfgSubs.splice(at, 1);
        };
      },
      setCfg: function (patch, done) {
        if (S.disposed) bhvReset();
        bhvEnsureLoaded();
        if (!patch || typeof patch !== "object") {
          if (typeof done === "function") { try { done({ ok: false, error: "invalid" }); } catch (e) { } }
          return;
        }
        var gid = ++S.gid;
        if (typeof done === "function") S.groups[gid] = { fn: done, settled: false };
        var keys = [];
        for (var key in patch) {
          if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
          bhvCheckPath(key);
          keys.push(key);
        }
        var applied = false;
        for (var i = 0; i < keys.length; i++) {
          var p = keys[i], v = patch[p];
          var entry = S.intents[p];
          if (!entry) {
            entry = S.intents[p] = { value: v, dones: [], prevmarker: undefined };
            entry.prevmarker = { has: bhvDocHas(p), v: bhvDocGet(p) };
          }
          entry.value = v;
          if (S.groups[gid]) entry.dones.push({ gid: gid, fn: S.groups[gid].fn });
          if (bhvDocSet(p, v)) applied = true;
        }
        if (applied) bhvNotifyCfg();
        bhvFlush();
      },
      caps: function () {
        if (S.disposed) bhvReset();
        bhvEnsureLoaded();
        return S.caps;
      },
      sleepState: function (petKey) {
        if (S.disposed) bhvReset();
        if (S.preview && S.preview.sleepPhase && (!S.preview.petKey || S.preview.petKey === petKey)) return S.preview.sleepPhase;
        return zuPetBhvPetKeyValid(petKey) ? bhvSleepPhaseOf(petKey) : "awake";
      },
      isManualAsleep: function (actor) {
        var pk = bhvActorKeyOf(actor);
        return pk ? bhvIsAsleep(pk) : false;
      },
      setSleep: function (petKey, asleep) {
        if (S.disposed) bhvReset();
        if (!zuPetBhvPetKeyValid(petKey)) return;
        asleep = !!asleep;
        var now = bhvNow();
        var rec = S.sleep[petKey];
        if (!rec) rec = S.sleep[petKey] = { asleep: false, phase: "awake", phaseUntil: 0, epoch: 0, at: 0 };
        if (rec.asleep === asleep) return;
        var wasEnter = rec.asleep && rec.phase === "enter";
        rec.epoch = (rec.epoch || 0) + 1;
        rec.at = now;
        rec.asleep = asleep;
        if (asleep) {
          rec.phase = "enter";
          rec.phaseUntil = now + ZU_PET_BHV_SLEEP_ENTER_MS;
        } else if (wasEnter) {
          rec.phase = "awake"; rec.phaseUntil = 0;   // 入睡被打断：不播醒动画
        } else {
          rec.phase = "exit";
          rec.phaseUntil = now + ZU_PET_BHV_SLEEP_EXIT_MS;
          var hit = bhvActorOfPetKey(petKey);
          if (hit) bhvSayInternal(hit.view, hit.actor, "wake", bhvL("醒了醒了。", "I'm up."), { mergeKey: "wake:" + petKey, petKey: petKey });
        }
        bhvSleepSend(petKey, asleep);
      },
      setPrimary: function (petKey) {
        var patch = { primaryPetKey: petKey === null || petKey === undefined || zuPetBhvPetKeyValid(petKey) ? (petKey || null) : null };
        api.setCfg(patch, function () { });
      },
      primarySpeaker: function (rec) {
        if (S.disposed) bhvReset();
        var view = bhvView(rec, false);
        if (!view) return null;
        var prim = bhvPrimaryActor(view);
        return prim ? bhvActorKeyOf(prim) : null;
      },
      menuOpen: function (rec, open) {
        var view = bhvView(rec, !!open);
        if (!view) return;
        view.menuOpen = !!open;
        if (open) view.whisperNextAt = 0;
      },
      chatOpen: function (rec, open) {
        var view = bhvView(rec, !!open);
        if (!view) return;
        view.chatOpen = !!open;
        if (open) bhvRemoveActive(view);   // 聊天面板打开压制自动泡
      },
      hidden: function (v) {
        if (S.disposed) bhvReset();
        S.hidden = !!v;
        if (S.hidden) {
          for (var i = 0; i < S.views.length; i++) {
            bhvRemoveActive(S.views[i]);
            S.views[i].whisperNextAt = 0;
          }
        }
      },
      reduced: function (v) {
        if (S.disposed) bhvReset();
        S.reduced = !!v;
      },
      notifyPhase: function (rec, phase, meta) {
        if (S.disposed) bhvReset();
        if (!rec || !rec.stage) return;
        meta = meta || {};
        var now = bhvNow();
        var view = bhvView(rec, true);
        if (!view) return;
        // 切会话（phase=null）或无会话身份：基底回 idle，收工作/等待泡（不作为事件投影）
        if (phase === null || !meta.sid) {
          view.base = "idle";
          view.waiting = false;
          if (view.lastWorkBase) {
            view.lastWorkBase = "";
            bhvDropMerge(view, "work:" + (view.workSid || ""));
          }
          if (view.lastWait) {
            view.lastWait = false;
            bhvDropMerge(view, "waiting:" + (view.waitSid || ""));
          }
          return;
        }
        var ev = {
          kind: "phase",
          sessionId: typeof meta.sid === "string" ? meta.sid : "",
          turnId: typeof meta.turnId === "string" ? meta.turnId : "",
          phase: phase,
          rawPhase: typeof meta.rawPhase === "string" ? meta.rawPhase : "",
          goal: meta.goal && typeof meta.goal === "object" ? meta.goal : null,
          goalId: meta.goalId || null,
          seq: typeof meta.seq === "number" && isFinite(meta.seq) ? meta.seq : ++view.seq,   // 桥流到达序（同 pane 单调）
          generation: meta.generation,
          verified: true,
          at: now
        };
        var res = zuPetBhvReduce(bhvEnsureStore(), ev);
        if (!res || res.dropped) return;
        view.base = res.base;
        view.waiting = res.waiting;
        if (res.sid && ev.turnId) view.turnKey = res.sid + ":" + ev.turnId;
        bhvPhaseBubble(view, res, res.sid || "", ev.turnId, now);
      },
      say: function (rec, actor, kind, text, opts) {
        if (S.disposed) bhvReset();
        if (!rec || !rec.stage || !text || typeof text !== "string") return null;
        if (ZU_PET_BHV_BUBBLE_TTL[kind] === undefined) return null;
        var view = bhvView(rec, true);
        if (!view) return null;
        return bhvSayInternal(view, actor, kind, text, opts);
      },
      requestAnim: function (rec, petKey, animId, ttlMs, opts) {
        if (S.disposed) bhvReset();
        var view = bhvView(rec, true);
        if (!view || !animId || typeof animId !== "string") return { cancel: function () { } };
        var now = bhvNow();
        var ttl = typeof ttlMs === "number" && isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 6000;
        var kind = opts && typeof opts.kind === "string" && ZU_PET_BHV_ANIM_RANK[opts.kind] !== undefined ? opts.kind : "manual";
        var req = {
          id: ++S.evSeq, petKey: petKey || null, animId: animId, kind: kind,
          terminal: kind === "success" || kind === "error",
          turnKey: opts && opts.turnKey !== undefined ? opts.turnKey : view.turnKey,
          createdAt: now, expiresAt: now + ttl
        };
        for (var i = view.anims.length - 1; i >= 0; i--) {
          if (view.anims[i].petKey === req.petKey && view.anims[i].animId === animId) view.anims.splice(i, 1);
        }
        view.anims.push(req);
        while (view.anims.length > 8) view.anims.shift();
        return {
          cancel: function () {
            var at = view.anims.indexOf(req);
            if (at >= 0) view.anims.splice(at, 1);
          }
        };
      },
      pickAnim: function (rec, actor, now) {
        var req = bhvPickAnimReq(rec, actor, now);
        return req ? req.animId : null;
      },
      /* 同 pickAnim，但返回请求对象 {id, animId, kind, createdAt, expiresAt}（或 null）：消费方用 req.id 区分
         「仍在播的同一请求」与「同 animId 的新请求」（TTL 内连点同一动作要重播） */
      pickAnimReq: function (rec, actor, now) { return bhvPickAnimReq(rec, actor, now); },
      tick: function (now) {
        if (S.disposed) bhvReset();
        if (typeof now !== "number" || !isFinite(now)) now = bhvNow();
        bhvEnsureClient();
        bhvPruneViews();
        bhvSleepAdvance(now);
        for (var i = 0; i < S.views.length; i++) bhvStageTick(S.views[i], now);
        bhvDreamTick(now);
        if (!S.loaded) bhvEnsureLoaded();   // 在途/退避/回执丢失的判定都在 EnsureLoaded 内（无定时器）
        bhvDiag();
      },
      previewSet: function (o) {
        if (S.disposed) bhvReset();
        S.preview = o && typeof o === "object" ? o : null;
      },
      dispose: function () {
        for (var i = 0; i < S.views.length; i++) bhvRemoveActive(S.views[i]);
        S.views = [];
        if (S.clientSub) {
          try { S.clientSub(); } catch (e) { }
          S.clientSub = null;
        }
        for (var g in S.groups) {
          if (Object.prototype.hasOwnProperty.call(S.groups, g)) bhvSettleGroup(g, { ok: false, error: "disposed" });
        }
        S.intents = {};
        S.inflight = null;
        S.dream = null;
        S.preview = null;
        S.sleep = {};
        S.disposed = true;
      }
    };
    return api;
  })();
