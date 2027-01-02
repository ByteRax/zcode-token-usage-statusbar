    /* ---------- 前台同步＋自动同步（T068＋B-C）----------
       口径（2026-12-29 主控契约 §2.4；照参考 community-lounge 的 AUTO_SYNC_INTERVAL_MS／
       AUTO_SYNC_BACKOFF_STEPS_MS／FOCUS_SYNC_COOLDOWN_MS／ensureAutoSyncLoop 复刻语义）：
       · 自动节拍：页面可见且首屏结算后（90-boot 在 zcBootFirstLoad 的 then 里 start()，成功失败
         都启动；unsupported／取数入口缺席不启动），每 ZC_FG_AUTO_INTERVAL_MS（30s）调
         ZC.filters.sync()（typeof 守卫；缺席回退 zcFiltersLoad({refresh:true}) 共享刷新）。
         setTimeout 单链（禁 setInterval）：任一时刻至多一枚自动拍定时器；hidden／closed／
         #zc-app[data-zc-page-hidden="true"] 时零定时器（暂停即清），visible 边沿续表
         （nextAutoAt 未到续剩余、已过期排 0 立即补拍、无锚排整间隔）。
       · 失败退避：阶梯 [15,30,60,120,300] 秒 ±10% 抖动（base×(0.9+rand×0.2)），连续失败第 n 次
         取第 min(n−1,4) 档；任何一次成功结算（自动或聚焦）即复位 failedStreak；服务端给了
         retryAt（限流／断网回包）则以 retryAt 为准（折算注入钟刻度，坏钟面钳 24h）。
       · 聚焦同步（hidden→visible 边沿）照旧恰一次共享刷新：冷却由 30 秒改 5 秒
         （ZC_FG_MIN_INTERVAL_MS＝REF FOCUS_SYNC_COOLDOWN_MS 语义）；搜索现场（列表取数会整组
         替换搜索结果）、写入在途（ZC.composer 的 sending——导出面函数／布尔双形状鸭子读，
         导出面尚无该读数时视为不在途）不打断；退避窗口（retryAt 学到的 backoffUntil）内静默。
       · 弹幕池刷新：自动拍成功且有变更（结算带 changed 计数按 >0 判，无 changed 字段按
         unchanged!==true 判）→ ZC.api.activity(30) 回包 ZC.ticker.ingest("comments",
         {ok:true,items},{})（与 58-ticker-controls 挂载武装同款），失败静默。聚焦边沿不做这步：
         列表回包本就经 48-filters 的 zcTickerFeedIn 喂池，不再多发 activity。
       · 在途：同一时刻最多一个同步在途（单飞，聚焦与自动共用）；在途时 hidden → abortAll
         （一次性超时兜底定时器即清），迟到结果由 finish 的 runId 归属守卫静默丢弃；自动拍撞上
         在途／复检排队／手动写后优先源让位（顺延一个间隔重排，不叠加）；发前微任务复检页面
         不可见即放弃本次且不重试（之后的边沿是新的一次）。
       · runId 归属（FIX-007）：每次触发自增 ZC_FG.runId，finish／reject 闭包捕获归属轮次；
         只有「runId 相符且 inFlight 仍在」的当前代能清 inFlight、记账、续链——hidden 停止、
         卸载、换代后的迟到结算整包静默丢弃（不清新代标志、不重排下一拍、不记账、不刷弹幕）。
       · 手动／写后优先源（复用在途）：手动同步（52-chrome）与写后联动（60-composer／
         72-pr-submit）经 zcFgPriorityWrap 登记在途窗（extRuns 计数）；自动拍与聚焦边沿遇之让位
         （不发新拍、不使 gen++ 打断优先源），手动与写后优先于自动拍。
       · 纯度：唯一异步链＝这一条 setTimeout 单链＋复检微任务（跳过与退避都用时间判断与重排，
         不排额外定时器）；零 setInterval、零 DOM 写、零 document 监听（仅一条 ZC.visibility
         订阅）。unmount 退订、清链、全复位＝重挂新会话（自动链不随重挂自启——start() 是 boot
         首屏结算后的显式动作，unmount 即失去资格）。时钟：zcFgNow() 缺省 Date.now，
         ZC.fgSync.clock(fn) 注入缝照旧（community-cache 的 options.now 同一先例）。
       接口面：ZC.fgSync = { minIntervalMs(5000＝聚焦冷却), intervalMs(30000), backoffStepsMs,
       start(), stop(), stats(), clock(fn) }；stats() 在既有字段上增 auto（自动拍触发次数）／
       failedStreak／nextAutoAt，counts 增 auto／skippedSending／skippedPriority。 */
    var ZC_FG_MIN_INTERVAL_MS = 5000;               /* 聚焦冷却（REF FOCUS_SYNC_COOLDOWN_MS） */
    var ZC_FG_AUTO_INTERVAL_MS = 30000;             /* 自动同步节拍 */
    var ZC_FG_BACKOFF_STEPS_MS = [15000, 30000, 60000, 120000, 300000];
    var ZC_FG_RETRY_CAP_MS = 24 * 60 * 60 * 1000;   /* 退避余量钳制：坏钟面／超远 retryAt 不吞掉前台同步 */
    var ZC_FG = {
      clock: null, unsub: null, prev: null,
      inFlight: false, pending: false, stalled: false,
      runId: 0, extRuns: 0,   /* FIX-007：每轮归属号（只有当前代能清理／续链）；手动写后优先源在途计数 */
      lastSyncAt: 0, lastAttemptAt: 0, backoffUntil: 0,
      failedStreak: 0,
      auto: { started: false, timer: null, nextAutoAt: 0 },
      counts: {
        edges: 0, fired: 0, auto: 0, succeeded: 0, unchanged: 0, degraded: 0, failed: 0, recovered: 0,
        skippedInterval: 0, skippedBackoff: 0, skippedSearch: 0, skippedSending: 0, skippedPriority: 0,
        abandoned: 0, stopped: 0
      }
    };
    function zcFgNow() {
      if (typeof ZC_FG.clock === "function") return ZC_FG.clock();
      return typeof Date !== "undefined" && typeof Date.now === "function" ? Date.now() : 0;
    }
    /* 回包上的恢复时刻：retryAtMs（毫秒）／retryAt（毫秒或 ISO）三形状鸭子读，缺失为 null。 */
    function zcFgRetryAtMsOf(payload) {
      if (!payload || typeof payload !== "object") return null;
      var v = payload.retryAtMs;
      if (typeof v === "number" && isFinite(v)) return v;
      v = payload.retryAt;
      if (typeof v === "number" && isFinite(v)) return v;
      if (typeof v === "string" && v !== "") {
        var ms = Date.parse(v);
        if (!isNaN(ms)) return ms;
      }
      return null;
    }
    /* retryAtMs（回包 ISO 的真实 epoch 毫秒）→ 注入时钟刻度上的绝对时刻：差值用真实钟算，
       锚点用注入钟存——生产（注入＝真实）与测试（假时钟）同一份代码。 */
    function zcFgBackoffAnchor(retryAtMs) {
      if (typeof retryAtMs !== "number" || !isFinite(retryAtMs)) return 0;
      var remain = retryAtMs - (typeof Date !== "undefined" && typeof Date.now === "function" ? Date.now() : 0);
      if (!(remain > 0)) return 0;
      if (remain > ZC_FG_RETRY_CAP_MS) remain = ZC_FG_RETRY_CAP_MS;
      return zcFgNow() + remain;
    }
    /* 页面可见判据（自动链的排表前提）：三态状态机 visible 且页面隐藏属性未置（C47 属性是
       状态机的影子，双保险对上「hidden／closed／data-zc-page-hidden 时零定时器」口径）。 */
    function zcFgPageVisible() {
      if (!ZC.visibility || typeof ZC.visibility.state !== "function") return false;
      if (ZC.visibility.state() !== "visible") return false;
      var doc = typeof document !== "undefined" ? document : null;
      var app = doc && typeof doc.getElementById === "function" ? doc.getElementById("zc-app") : null;
      if (app && app.getAttribute && app.getAttribute("data-zc-page-hidden") === "true") return false;
      return true;
    }
    /* 写入在途（ZC.composer 的 sending）：导出面函数／布尔双形状鸭子读，缺席视为不在途。 */
    function zcFgComposerSending() {
      var c = ZC.composer;
      if (!c) return false;
      if (typeof c.sending === "function") return c.sending() === true;
      return c.sending === true;
    }
    function zcFgStats() {
      var counts = {};
      Object.keys(ZC_FG.counts).forEach(function (key) { counts[key] = ZC_FG.counts[key]; });
      return {
        state: ZC.visibility && typeof ZC.visibility.state === "function" ? ZC.visibility.state() : null,
        prev: ZC_FG.prev,
        inFlight: ZC_FG.inFlight, pending: ZC_FG.pending, stalled: ZC_FG.stalled,
        lastSyncAt: ZC_FG.lastSyncAt, lastAttemptAt: ZC_FG.lastAttemptAt,
        backoffUntil: ZC_FG.backoffUntil,
        failedStreak: ZC_FG.failedStreak,
        auto: ZC_FG.counts.auto,   /* 自动触发次数（契约 §2.4 顶层读数；counts.auto 同值） */
        nextEligibleAt: Math.max(ZC_FG.backoffUntil, ZC_FG.lastAttemptAt + ZC_FG_MIN_INTERVAL_MS),
        nextAutoAt: ZC_FG.auto.nextAutoAt,
        minIntervalMs: ZC_FG_MIN_INTERVAL_MS,
        intervalMs: ZC_FG_AUTO_INTERVAL_MS,
        counts: counts
      };
    }
    /* ---------- 自动同步链（setTimeout 单链）---------- */
    function zcFgAutoPause() {
      if (ZC_FG.auto.timer != null) { clearTimeout(ZC_FG.auto.timer); ZC_FG.auto.timer = null; }
    }
    function zcFgAutoSchedule(delayMs) {
      zcFgAutoPause();
      ZC_FG.auto.timer = setTimeout(zcFgAutoTick, delayMs);
      ZC_FG.auto.nextAutoAt = zcFgNow() + delayMs;
    }
    /* 结算后的续链：stop()／unmount 后不续；hidden 时零定时器（nextAutoAt 保留目标时刻，
       visible 边沿续表）；visible 才真正排表。 */
    function zcFgAutoAfter(delayMs) {
      if (!ZC_FG.auto.started) return;
      if (!zcFgPageVisible()) return;
      zcFgAutoSchedule(delayMs);
    }
    /* 可见边沿的续表：nextAutoAt 未到续剩余；已过期（隐藏跨过拍点）排 0 补拍；无锚（fresh
       start）排整间隔。已在表不重排（重复边沿不叠加）。 */
    function zcFgAutoArm() {
      if (!ZC_FG.auto.started || ZC_FG.auto.timer != null) return;
      if (!zcFgPageVisible()) return;
      var now = zcFgNow();
      var delay;
      if (ZC_FG.auto.nextAutoAt > now) delay = ZC_FG.auto.nextAutoAt - now;
      else delay = ZC_FG.auto.nextAutoAt > 0 ? 0 : ZC_FG_AUTO_INTERVAL_MS;
      zcFgAutoSchedule(delay);
    }
    function zcFgAutoStart() {
      if (ZC_FG.auto.started) return;
      ZC_FG.auto.started = true;
      zcFgAutoArm();
    }
    function zcFgAutoStop() {
      ZC_FG.auto.started = false;
      zcFgAutoPause();
      ZC_FG.auto.nextAutoAt = 0;
    }
    /* 连续失败第 n 次取第 min(n−1,4) 档，±10% 抖动（base×(0.9+rand×0.2)）。 */
    function zcFgAutoBackoffDelay() {
      var n = ZC_FG.failedStreak;
      if (!(n > 0)) return ZC_FG_AUTO_INTERVAL_MS;
      var idx = n - 1;
      var last = ZC_FG_BACKOFF_STEPS_MS.length - 1;
      if (idx > last) idx = last;
      var rand = Math.random();
      if (!(rand >= 0 && rand <= 1)) rand = 0.5;
      return Math.round(ZC_FG_BACKOFF_STEPS_MS[idx] * (0.9 + rand * 0.2));
    }
    function zcFgAutoTick() {
      ZC_FG.auto.timer = null;
      ZC_FG.auto.nextAutoAt = 0;
      if (!ZC_FG.auto.started) return;
      if (!zcFgPageVisible()) return;   /* 零定时器；visible 边沿续表 */
      if (ZC_FG.inFlight || ZC_FG.pending) { zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS); return; }   /* 让位：不叠拍 */
      if (ZC_FG.extRuns > 0) {
        ZC_FG.counts.skippedPriority += 1;   /* 手动／写后优先源在途：让位复用在途，不使 gen++ 打断 */
        zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        return;
      }
      if (ZC.filters && typeof ZC.filters.mode === "function" && ZC.filters.mode() !== "list") {
        ZC_FG.counts.skippedSearch += 1;   /* 搜索现场不打断：本拍顺延 */
        zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        return;
      }
      if (zcFgComposerSending()) {
        ZC_FG.counts.skippedSending += 1;   /* 写入在途不打断：本拍顺延 */
        zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        return;
      }
      var now = zcFgNow();
      if (now < ZC_FG.backoffUntil) {
        ZC_FG.counts.skippedBackoff += 1;   /* retryAt 学到的窗口未到：顺延到窗口边界 */
        zcFgAutoSchedule(ZC_FG.backoffUntil - now);
        return;
      }
      zcFgAutoFire();
    }
    function zcFgAutoSyncCall() {
      if (ZC.filters && typeof ZC.filters.sync === "function") return ZC.filters.sync();
      return zcFiltersLoad({ refresh: true });   /* 48-filters 唯一取数入口：共享刷新（sync 缺席回退） */
    }
    function zcFgAutoFire() {
      ZC_FG.counts.auto += 1;
      ZC_FG.runId += 1;
      var myRun = ZC_FG.runId;   /* FIX-007：每轮归属号——只有当前代能清理／记账／续链 */
      ZC_FG.inFlight = true;
      ZC_FG.lastAttemptAt = zcFgNow();
      ZC_FG.counts.fired += 1;
      var finish = function (outcome) {
        if (myRun !== ZC_FG.runId || !ZC_FG.inFlight) return;   /* 已换代或已被 hidden 停止：迟到结果整包静默丢弃（不清新代 inFlight、不重排下一拍、不记账） */
        ZC_FG.inFlight = false;
        if (!outcome || typeof outcome.ok !== "boolean") { zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS); return; }   /* 非布尔结算形状（防御回退）：不计账，链照续；取消形状 {ok:false,code:"cancelled"} 走 zcFgSettle 的 cancelled 静默分支（FIX-006 后迟到代次必以此结算） */
        zcFgSettle(outcome, "auto");
      };
      var pending;
      try {
        pending = zcFgAutoSyncCall();
      } catch (e) {
        ZC_FG.inFlight = false;
        ZC_FG.counts.failed += 1;
        ZC_FG.failedStreak += 1;
        zcFgAutoAfter(zcFgAutoBackoffDelay());
        return;
      }
      pending.then(finish, function () {
        if (myRun !== ZC_FG.runId || !ZC_FG.inFlight) return;   /* 同上：拒绝迟到只归属当前代 */
        ZC_FG.inFlight = false;
        ZC_FG.counts.failed += 1;
        ZC_FG.failedStreak += 1;
        zcFgAutoAfter(zcFgAutoBackoffDelay());
      });
    }
    /* 自动拍成功且有变更 → 刷新弹幕池（58-ticker-controls 挂载武装同款），失败静默。 */
    function zcFgTickerRefresh() {
      try {
        if (!(ZC.api && typeof ZC.api.activity === "function")) return;
        ZC.api.activity(30).then(function (res) {
          if (!res || res.ok !== true || !Array.isArray(res.data && res.data.items)) return;
          if (!(ZC && ZC.ticker && typeof ZC.ticker.ingest === "function")) return;
          ZC.ticker.ingest("comments", { ok: true, items: res.data.items }, {});
        }, function () { /* 静默 */ });
      } catch (e) { /* 静默 */ }
    }
    /* hidden／closed：立即停止。在途 → abortAll（全部在途按 cancelled 结算，各模块既有守卫静默
       丢弃，不渲染副作用）；遗留 loading 态标 stalled（切回时一次恢复刷新收敛）；已排的复检
       微任务作废（pending 复位，微任务内二次确认）；自动拍清表（零定时器）；不发起任何新请求。 */
    function zcFgStop() {
      if (ZC_FG.inFlight) {
        ZC_FG.inFlight = false;
        ZC_FG.stalled = ZC_STATE.phase === "loading";
        if (ZC.api && typeof ZC.api.abortAll === "function") {
          try { ZC.api.abortAll(); } catch (e) { /* 停止失败不阻断状态机 */ }
        }
        ZC_FG.counts.stopped += 1;
      }
      ZC_FG.pending = false;
      zcFgAutoPause();
    }
    /* ---------- 手动／写后优先源（FIX-007 复用在途）----------
       手动同步（52-chrome）与写后联动（60-composer／72-pr-submit）的刷新不持本模块 inFlight，
       但自动拍／聚焦边沿必须让位：此时发新拍会 gen++ 打断优先源（手动结果被取消吞掉、写后
       列表不落地）。登记窗口＝优先源 Promise 生存期（FIX-006 契约：必然有限结算，计数必然
       归零）；计数而非布尔（写后可并发多笔），归零钳 0。 */
    function zcFgPriorityWrap(pending) {
      if (!(pending && typeof pending.then === "function")) return pending;
      ZC_FG.extRuns += 1;
      var done = function () { if (ZC_FG.extRuns > 0) ZC_FG.extRuns -= 1; };
      pending.then(done, done);
      return pending;
    }
    /* 聚焦边沿触发：检查全部窗口（退避 → 冷却；恢复路径只豁免冷却），任一不过即静默跳过；
       全过才排一个复检微任务（每边沿至多这一个异步动作）。 */
    function zcFgEdge() {
      ZC_FG.counts.edges += 1;
      if (ZC_FG.inFlight || ZC_FG.pending || ZC_FG.extRuns > 0) return;   /* 同一时刻最多一个前台同步在途（含手动／写后优先源：让位复用在途） */
      if (ZC.filters && typeof ZC.filters.mode === "function" && ZC.filters.mode() !== "list") {
        ZC_FG.counts.skippedSearch += 1;   /* 搜索现场不打断：列表取数会整组替换搜索结果 */
        return;
      }
      if (zcFgComposerSending()) {
        ZC_FG.counts.skippedSending += 1;   /* 写入在途不打断 */
        return;
      }
      var now = zcFgNow();
      if (now < ZC_FG.backoffUntil) {
        ZC_FG.counts.skippedBackoff += 1;   /* 退避窗口内零请求，静默跳过 */
        return;
      }
      var recovery = ZC_FG.stalled && ZC_STATE.phase === "loading";
      if (!recovery) {
        /* 聚焦冷却锚＝上次尝试（失败也算）：mount 恒锚定，故恒可比；时间窗判断不借定时器 */
        var anchor = ZC_FG.lastAttemptAt > ZC_FG.lastSyncAt ? ZC_FG.lastAttemptAt : ZC_FG.lastSyncAt;
        if (now - anchor < ZC_FG_MIN_INTERVAL_MS) {
          ZC_FG.counts.skippedInterval += 1;   /* 聚焦冷却：跳过不补发 */
          return;
        }
      }
      ZC_FG.stalled = false;
      if (recovery) ZC_FG.counts.recovered += 1;
      ZC_FG.pending = true;
      Promise.resolve().then(function () {
        ZC_FG.pending = false;
        if (!ZC.visibility || typeof ZC.visibility.state !== "function") return;
        if (ZC.visibility.state() !== "visible") { ZC_FG.counts.abandoned += 1; return; }   /* 动作时刻确认：放弃且不重试 */
        zcFgFire();
      });
    }
    function zcFgFire() {
      ZC_FG.runId += 1;
      var myRun = ZC_FG.runId;   /* FIX-007：每轮归属号——只有当前代能清理／记账 */
      ZC_FG.inFlight = true;
      ZC_FG.lastAttemptAt = zcFgNow();
      ZC_FG.counts.fired += 1;
      var finish = function (outcome) {
        if (myRun !== ZC_FG.runId || !ZC_FG.inFlight) return;   /* 已换代或已被 hidden 停止：迟到结果整包静默丢弃（不清新代 inFlight、不记账） */
        ZC_FG.inFlight = false;
        if (!outcome || typeof outcome.ok !== "boolean") return;   /* 非布尔结算形状（防御回退）：不计账；取消形状走 zcFgSettle 的 cancelled 静默分支 */
        zcFgSettle(outcome, "edge");
      };
      var pending;
      try {
        pending = zcFiltersLoad({ refresh: true });   /* 48-filters 唯一取数入口：共享刷新 */
      } catch (e) {
        ZC_FG.inFlight = false;
        ZC_FG.counts.failed += 1;
        ZC_FG.failedStreak += 1;
        return;
      }
      pending.then(finish, function () {
        if (myRun !== ZC_FG.runId || !ZC_FG.inFlight) return;   /* 同上：拒绝迟到只归属当前代 */
        ZC_FG.inFlight = false;
        ZC_FG.counts.failed += 1;
        ZC_FG.failedStreak += 1;
      });
    }
    /* 结算记账（聚焦与自动共用）：成功复位连续失败并推进成功锚；失败计连败并学 retryAt 退避；
       自动拍额外负责续链（成功／取消回整间隔，失败回退避档或 retryAt 余量）与弹幕池刷新。 */
    function zcFgSettle(outcome, via) {
      var now = zcFgNow();
      if (outcome.ok === true) {
        ZC_FG.failedStreak = 0;
        ZC_FG.lastSyncAt = now;
        if (outcome.unchanged === true) ZC_FG.counts.unchanged += 1;   /* 304：未变更，数据未被覆盖 */
        else ZC_FG.counts.succeeded += 1;
        if (outcome.degraded) ZC_FG.counts.degraded += 1;   /* 契约 §7：degraded＝降级负载或 null（不再布尔） */
        var degradedAnchor = outcome.degraded ? zcFgBackoffAnchor(zcFgRetryAtMsOf(outcome.degraded)) : 0;
        if (degradedAnchor > ZC_FG.backoffUntil) ZC_FG.backoffUntil = degradedAnchor;
        if (via === "auto") {
          var changed = typeof outcome.changed === "number" ? outcome.changed > 0 : outcome.unchanged !== true;
          if (changed) zcFgTickerRefresh();
          zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        }
        return;
      }
      if (outcome.code === "cancelled") {   /* 被停止／代次取消：静默，不记失败不清退避；自动链照续 */
        if (via === "auto") zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        return;
      }
      ZC_FG.counts.failed += 1;
      ZC_FG.failedStreak += 1;
      var retryMs = zcFgRetryAtMsOf(outcome);   /* 限流／断网：窗口内后续同步零请求 */
      var anchor = zcFgBackoffAnchor(retryMs);
      if (anchor > ZC_FG.backoffUntil) ZC_FG.backoffUntil = anchor;
      if (via === "auto") {
        zcFgAutoAfter(anchor > now ? anchor - now : zcFgAutoBackoffDelay());   /* retryAt 优先于阶梯 */
      }
    }
    function zcFgOnVis(state) {
      if (state === ZC_FG.prev) return;
      var wasHidden = ZC_FG.prev === "hidden";
      ZC_FG.prev = state;
      if (state !== "visible") { zcFgStop(); return; }   /* hidden／closed：立即停止（含自动拍清表） */
      if (wasHidden) {
        zcFgEdge();      /* 聚焦同步：仅 hidden→visible 边沿触发 */
      }
      /* 自动链续表（FIX-016）：任一→visible 边沿都续表——hidden 边沿续剩余／过期补拍；
         closed（pagehide，bfcache 回迁 pageshow 复活）边沿同样必须复活单链，否则回迁后
         30 秒自动同步永久停摆（稳态 0 定时器）。已在表不重排（zcFgAutoArm 幂等）。 */
      zcFgAutoArm();
    }
    function zcFgInit() {
      /* 接口面：stats() 只读快照（测试与调试）；clock(fn) 测试注入口（null 恢复 Date.now）；
         start()／stop() 显式启停（boot 首屏结算后启动）；常量在册。init 零定时器零网络零 DOM。 */
      ZC.fgSync = {
        minIntervalMs: ZC_FG_MIN_INTERVAL_MS,
        intervalMs: ZC_FG_AUTO_INTERVAL_MS,
        backoffStepsMs: ZC_FG_BACKOFF_STEPS_MS.slice(),
        start: zcFgAutoStart,
        stop: zcFgAutoStop,
        stats: zcFgStats,
        clock: function (fn) { ZC_FG.clock = typeof fn === "function" ? fn : null; }
      };
    }
    function zcFgMount() {
      if (ZC_FG.unsub || !(ZC.visibility && typeof ZC.visibility.subscribe === "function")) return;
      ZC_FG.unsub = ZC.visibility.subscribe(zcFgOnVis);
      /* 初判：prev 按当前状态锚定（后台挂载初态 hidden，首显即边沿）；mount 记一次同步锚，
         防刚开屏的首显边沿在聚焦冷却内重复拉取（boot 首屏取数刚完成）。自动链不随 mount 自启
         （start() 属 boot 首屏结算后的显式动作；unmount 已失去资格，重挂等同新会话）。 */
      ZC_FG.prev = ZC.visibility.state();
      ZC_FG.lastSyncAt = zcFgNow();
    }
    function zcFgUnmount() {
      if (ZC_FG.unsub) { ZC_FG.unsub(); ZC_FG.unsub = null; }
      /* clock 注入缝不清（community-cache options.now 同规：注入属构造配置，非会话状态）；
         其余状态全部复位＝重挂等同新会话（自动链清表＋失去资格）。 */
      ZC_FG.prev = null;
      ZC_FG.inFlight = false;
      ZC_FG.pending = false;
      ZC_FG.stalled = false;
      ZC_FG.runId += 1;   /* 会话作废：遗留闭包的迟到结算一律按旧代丢弃 */
      ZC_FG.extRuns = 0;
      ZC_FG.lastSyncAt = 0;
      ZC_FG.lastAttemptAt = 0;
      ZC_FG.backoffUntil = 0;
      ZC_FG.failedStreak = 0;
      zcFgAutoStop();
      ZC_FG.counts = {
        edges: 0, fired: 0, auto: 0, succeeded: 0, unchanged: 0, degraded: 0, failed: 0, recovered: 0,
        skippedInterval: 0, skippedBackoff: 0, skippedSearch: 0, skippedSending: 0, skippedPriority: 0,
        abandoned: 0, stopped: 0
      };
    }
    /* 登记位＝缺省追加（66-favorites 之后、90-boot 的 shell 之前）：逆序卸载时 shell 最先、
       layout 最后的钉住面不破（security-regression 只断言相对次序）；本模块 unmount 退订、
       清自动拍定时器并复位，无节点可清。 */
    ZC.register("fgsync", { init: zcFgInit, mount: zcFgMount, unmount: zcFgUnmount });
