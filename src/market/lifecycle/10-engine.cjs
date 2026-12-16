// ===== lifecycle/10-engine.cjs · 引擎装配与生命周期（总纲 §4.1b） =====
// owner 时在内部按跨层符号表装配 transport/service 并挂网关（登记表归服务所有，引擎只交配置与准入表）；peer 时经 connectGateway
// 只读代理（query/health + 需求租约，无推送，架构分册 §7.5）；owner 自证（§5.4：30s 周期 +
// 每次发起新一批上游请求前 + 每次 accept 新连接批）；失去所有权后的同步停止序（§5.4）。
// 本片只引用跨层符号表名字与 00-owner 的内部符号；不读环境变量；日志一律经清洗。

function mktCreateLifecycle(deps) {
  var mktCrypto = require("node:crypto");
  var dataPath = String((deps && deps.dataPath) || "");
  var now = deps && typeof deps.now === "function" ? deps.now : Date.now;
  var log = deps && deps.log && typeof deps.log.info === "function" ? deps.log : { info: function () {}, warn: function () {}, error: function () {} };
  var budgetStore = deps && deps.budgetStore;
  // 测试可注入更短的探测/自证周期；生产用架构分册 §8.3 的冻结值
  var intervals = (deps && deps.intervals) || {};
  var peerProbeMs = Number.isFinite(intervals.peerProbeMs) && intervals.peerProbeMs > 0 ? intervals.peerProbeMs : 5000;
  var ownerVerifyMs = Number.isFinite(intervals.ownerVerifyMs) && intervals.ownerVerifyMs > 0 ? intervals.ownerVerifyMs : 30000;

  var disposed = false;
  // market_watchlist / market_chip_instrument：挂载层经 applyConfig 下发的自选与芯片配置；
  // 引擎在手动刷新转发时解析（D19），服务层不读配置文件
  /* V4（2026-12-09）：market_instruments_custom = 用户经在线检索添加的自定义资产（只含标识符与显示名，不含行情），
     逐条形态校验在 core/04；引擎只负责收数组并透传。v669/ADR D34：MCP 第二道门移除，mcpEnabled 不再存在。 */
  var cfg = { enabled: false, providers: {}, routes: {}, refreshBaseSeconds: 30, market_watchlist: { items: [] }, market_chip_instrument: null, market_instruments_custom: [] };
  var diag = { invalidConfigKeys: 0 };
  var instanceId = mktCrypto.randomUUID();
  var generation = 0;
  var state = { role: "none", enabled: false, generation: 0, status: "disabled", reason: "default_off" };
  var service = null;
  var gateway = null;
  var transport = null;
  var ownerInfo = null; // { endpoint, ino, token }
  var peerInfo = null; // { endpoint, generation, instanceId }
  var activating = null;
  var electionEpoch = 0; // 选举代次：停用 / 关总开关 / dispose 时 +1，让在途选举作废（不落「模块已关却还在当 owner」的僵尸）
  var wanted = false;    // 调用方当前是否仍要引擎运行（activate 置真、deactivate / 关总开关置假）：作废的在途选举收尾后据此决定是否重新参选
  var pendingToken = null;
  // 凭据备忘录：profileId → 最近一次 setCredential 的值。owner 未就位期间暂存，新 service 实例创建时逐档补投。
  // V4 起升格为 Map（原单槽）：需凭据的源已不止一个（tickflow / finnhub 各自一档），单槽下重建补投会丢非最后档。
  var credentialMemo = new Map();
  var peerMisses = 0;
  var eventSubs = new Set();
  var timers = new Map();
  // 端点目录回退用的根目录（00-owner mktResolveMarketDir 第 2 步）：缺省由 00-owner 取系统临时目录；测试可注入，传 null 关闭回退
  var shortRoot = deps && Object.prototype.hasOwnProperty.call(deps, "shortRoot") ? deps.shortRoot : undefined;
  // 本次运行实际使用的 market 目录（startEngine 每次重算；数据目录放不下时是短目录，00-owner mktResolveMarketDir）。
  // 解析成功之前 / 失败之后为 null：marketDir() 那时退回 <dataPath>/market，只读用途拿它没有副作用。
  // dirReason = 最近一次目录没准备好的原因码（not_a_directory / dir_ancestor / dir_owner / dir_mode / errno），仅诊断用。
  var dirResolved = null;
  var dirReason = "";

  function marketDir() {
    return dirResolved ? dirResolved.dir : mktMarketDirOf(dataPath);
  }
  function endpointPath() {
    return mktEndpointForDir(marketDir()).endpoint;
  }

  // ---- 定时器（全部 unref、按名登记，状态退出即清，架构分册 §8.3） ----
  function armTimer(name, ms, fn) {
    clearTimer(name);
    var t = setTimeout(function () {
      timers.delete(name);
      fn();
    }, ms);
    if (typeof t.unref === "function") t.unref();
    timers.set(name, t);
  }
  function clearTimer(name) {
    var t = timers.get(name);
    if (t) {
      clearTimeout(t);
      timers.delete(name);
    }
  }
  function clearAllTimers() {
    var list = Array.from(timers.values());
    for (var i = 0; i < list.length; i++) clearTimeout(list[i]);
    timers.clear();
  }

  function setState(role, status, reason) {
    state = { role: role, enabled: cfg.enabled, generation: generation, status: status, reason: reason || "" };
  }

  // 引擎结果里的错误必须落总纲 §7 的 16 码表；网关协议层错误映射为 unavailable 并以 detail 保留原码
  var MKT_PROTOCOL_ONLY_CODES = { unauthorized: 1, bad_version: 1, busy: 1, stale_generation: 1 };
  function resultFromError(err) {
    var src = err && typeof err === "object" ? err : mktErr("unavailable", String(err));
    if (src.code && mktIsOwn(MKT_PROTOCOL_ONLY_CODES, src.code)) {
      return {
        data: null,
        error: { code: "unavailable", message: mktScrubText(String(src.message || src.code)), detail: src.code },
        quality: { status: "unavailable", freshness: "unknown" },
      };
    }
    var e = mktScrubErr(src);
    return { data: null, error: { code: e.code, message: e.message }, quality: { status: "unavailable", freshness: "unknown" } };
  }

  // ---- 事件出口（总纲 §4.1 硬规则：旧代际丢弃；引擎分册 §2.9）----
  // 服务层有自己的代际计数（enable / applyConfig / 凭据档 fence 时自增），与选举代际不是同一个数：拿
  // evt.generation 和选举代际比较，会把真实服务的事件全部丢掉（真机实证）。是否「旧代」按发出事件的服务实例
  // 判定（fence / 失去所有权后 service 置空或换成新实例）；对外的 generation 一律改写为选举代际，
  // 与 state()、描述符、网关握手是同一个数。
  function deliverEvent(evt) {
    if (!evt || typeof evt !== "object") return;
    var out = Object.assign({}, evt, { generation: generation });
    var subs = Array.from(eventSubs);
    for (var i = 0; i < subs.length; i++) {
      try { subs[i](out); } catch (e) { /* 订阅者异常不外溢 */ }
    }
  }

  function ensureServices() {
    if (service) return;
    transport = mktCreateTransport({});
    // 登记表由服务按当前配置与准入表自己装配、自己重建（MC-LC-29 / MC-SVC-46）：此前引擎先建登记表再注入，
    // 服务拿不到配置、不知道哪些源启用，候选链恒为空；运行期改路由或启用状态也到不了登记表
    var fresh = mktCreateService({ now: now, transport: transport, config: cfg, admission: MARKET_PROVIDER_ADMISSION, budgetStore: budgetStore, log: log,
      // 服务层排程 / 订阅路径发起每一笔上游请求前的自证（§5.4）：还没确认 owner 或已被取代 → 不放行（路由器按
      // cancelled 结算，不计预算与熔断）；已被取代就地排一次同步停止序
      upstreamAllowed: function () {
        if (state.role !== "owner" || !ownerInfo) return false;
        if (verifyOwnershipSync()) return true;
        scheduleOwnershipLoss("endpoint_replaced");
        return false;
      },
      onEvent: function (evt) { if (service === fresh) deliverEvent(evt); } });
    service = fresh;
    try { service.enable(); } catch (e) { /* 服务自身降级 */ }
    credentialMemo.forEach(function (value, id) {   // 新实例逐档补投（setCredential 在 owner 未就位期间落的 memo）
      try { service.setCredential(id, value); } catch (e) { /* 吞错：登记门按缺凭据降级 */ }
    });
  }

  // ---- owner 自证（§5.4）----
  // POSIX：端点 socket 文件的 inode 仍是 listen 时记下的那个。
  // Windows：端点是具名管道、没有 inode；「仍是 owner」= 网关句柄仍在监听。首 listen 者胜（后来者 EADDRINUSE），
  // 管道由内核对象持有、随句柄回收而消失，不存在 POSIX 那种「路径上的文件被别人换掉」的文件系统攻击面，
  // 所以不需要握手自证，保持同步判定（upstreamAllowed 是路由器每笔上游请求前同步调用的）。
  function verifyOwnershipSync() {
    if (!ownerInfo) return false;
    if (mktIsWindows()) return !!(gateway && gateway.listening);
    return mktEndpointIno(ownerInfo.endpoint) === ownerInfo.ino;
  }

  function ownershipLoss(reason) {
    if (disposed || state.role !== "owner") return;
    generation++; // fence：旧代际的迟到结果与事件一律丢弃
    clearAllTimers();
    try { if (service) service.disable(); } catch (e) { /* 同步停止序里的吞错 */ }
    var info = ownerInfo;
    ownerInfo = null;
    peerInfo = null;
    var gw = gateway;
    gateway = null;
    service = null;
    transport = null;
    if (gw) {
      // 被取代：绝不能 close（libuv 会按路径删掉继任者的 socket）→ shutdownGateway 走 abandon
      shutdownGateway(gw, MKT_GW_CLOSE_GRACE_MS).then(function () {
        mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation); // 描述符已是继任者的就不动
      });
    } else if (info) {
      mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation);
    }
    setState("none", "idle", reason);
    startRejoinLoop(); // §5.4：状态回 none，随后按 §5.2.6 转 peer
  }

  // 已绑定网关的退场唯一入口（§5.4 保证链）。gw.__ino 是 listen 成功时记下的 inode：
  //   路径已是别人的 → 绝不 close → abandon；
  //   路径仍是自己的 → mktRetireEndpoint 改名挪位 + 占位目录就位 → close（unlink 落在目录上）→ 立即删占位
  //     （unlink 在 close() 内同步发生，实测）。
  function shutdownGateway(gw, drainMs) {
    if (!gw) return Promise.resolve();
    var verdict = mktRetireEndpoint(gw.__endpoint, gw.__ino);
    if (verdict === "deposed" || verdict === "skipped") {
      try { return gw.abandon(); } catch (e) { return Promise.resolve(); }
    }
    var p;
    try { p = gw.close({ drainMs: drainMs }); } catch (e2) { p = null; }
    if (verdict === "retired") mktPlaceholderRemove(gw.__endpoint);
    return p || Promise.resolve();
  }

  // 失去所有权后的回归（§5.4「随后按 §5.2.6 转 peer」）：每个 peer 探测周期重走一次选举——继任者已写好
  // 描述符就以 peer 身份加入，没人接管就自己重新参选。模块关闭 / deactivate 即清。
  function startRejoinLoop() {
    // 回归链直接调 startEngine()、不经过 activate()，所以必须自己看 wanted：deactivate() 不改 cfg.enabled，
    // 少了这道判断，停用后在途选举作废收尾，控制权回到下面的 .then()，下一拍又排一次回归、重新落账 owner。
    if (disposed || !wanted) return;
    armTimer("rejoin", peerProbeMs, function () {
      if (disposed || !wanted || !cfg.enabled || state.role !== "none") return;
      startEngine().catch(function (e) {
        setState("none", "failed", mktScrubText(String((e && e.code) || "rejoin_failed")));
      }).then(function () {
        if (!disposed && wanted && cfg.enabled && state.role === "none") startRejoinLoop();
      });
    });
  }

  function scheduleOwnershipLoss(reason) {
    // 从网关 accept 钩子里触发：推到下一拍，避免在连接回调内重入关停
    setImmediate(function () { ownershipLoss(reason); });
  }

  function gatewayAcceptGate() {
    // 选举 bind 进行中（state 尚为 starting、ownerInfo 未确立）：没有自证基准，必须放行——
    // 其它实例的探测握手正是这个时候打进来的，若在这里关听会让 winner 拿着一个已关闭的网关。
    if (state.role === "owner" && ownerInfo) {
      if (!verifyOwnershipSync()) {
        scheduleOwnershipLoss("endpoint_replaced");
        return false;
      }
    }
    return true;
  }

  function startOwnerVerifyTimer() {
    armTimer("ownerVerify", ownerVerifyMs, function () {
      if (state.role !== "owner") return;
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return;
      }
      startOwnerVerifyTimer();
    });
  }

  // ---- peer 探测循环（§5.2.6：连续 2 次明确无监听 → 回参选） ----
  function startPeerProbe() {
    armTimer("peerProbe", peerProbeMs, function () {
      if (disposed || state.role !== "peer" || !peerInfo) return;
      // win32：先核对服务端仍是原来那个 owner（核不上不发认证材料，结果按未知错误退避、不计入「无监听」）
      mktProbeOwner(peerInfo.endpoint, Object.assign({ token: mktReadAuthFile(marketDir()), instanceId: instanceId, timeoutMs: 1200 },
        mktIsWindows() ? { verifyOwner: true } : {})).then(function (probe) {
        if (disposed || state.role !== "peer") return;
        if (probe.alive) {
          peerMisses = 0;
          if (probe.reply && typeof probe.reply.generation === "number") {
            peerInfo.generation = probe.reply.generation;
            generation = probe.reply.generation;
            setState("peer", "active", "");
          }
          startPeerProbe();
          return;
        }
        if (mktIsClearNoListenerCode(probe.code)) {
          peerMisses++;
          if (peerMisses >= 2) {
            peerMisses = 0;
            peerInfo = null;
            setState("none", "starting", "owner_lost");
            startEngine().catch(function (e) {
              setState("none", "failed", mktScrubText(String((e && e.code) || "reelection_failed")));
            });
            return;
          }
        }
        startPeerProbe();
      });
    });
  }

  // ---- 选举与装配 ----
  function bindGateway(epoch) {
    // 每次参选 bind 都用新网关实例：失败的 listen（如 EADDRINUSE）会留下不可复用的 server 句柄
    return new Promise(function (resolve) {
      // 选举已作废（在途时被停用 / 关总开关 / dispose）：不装配、不占端口，立即回报，选举主流程据此收尾
      if (epoch !== electionEpoch) { resolve({ ok: false, code: "ELECTION_CANCELLED" }); return; }
      ensureServices();
      var fresh = mktCreateGateway({
        service: service,
        auth: pendingToken,
        endpoint: endpointPath(),
        log: log,
        now: now,
        instanceId: instanceId,
        getGeneration: function () { return generation; },
        onAccept: gatewayAcceptGate,
      });
      fresh.__endpoint = endpointPath();
      fresh.__ino = null;
      fresh.listen().then(
        function () {
          fresh.__ino = mktEndpointIno(fresh.__endpoint);
          if (epoch !== electionEpoch) { // listen 成功的同一拍里选举已被作废：按退场流程收掉刚占的端口
            shutdownGateway(fresh, 0);
            resolve({ ok: false, code: "ELECTION_CANCELLED" });
            return;
          }
          var old = gateway;
          gateway = fresh;
          if (old && old !== fresh) shutdownGateway(old, 0);
          resolve({ ok: true });
        },
        function (err) {
          try { fresh.close({ drainMs: 0 }); } catch (e2) { /* 尽力 */ }
          resolve({ ok: false, code: (err && err.code) || "listen_failed" });
        }
      );
    });
  }

  function releaseGatewayBind() {
    var gw = gateway;
    gateway = null;
    shutdownGateway(gw, 0);
  }

  async function startEngine() {
    // 端点路径预算（架构分册 §3.8）：数据目录放不下先回退短目录（V4），两边都放不下才不启用网关——不建目录、不参选、
    // 不写任何文件。判定在 mktPrepareMarketDir 之前，留不下空的目录；日志不带路径。
    // Windows 的端点是具名管道名（00-owner mktEndpointForDir），没有长度预算，这一步恒放得下。
    var resolved = mktResolveMarketDir(dataPath, shortRoot);
    dirResolved = null;
    dirReason = "";
    if (!resolved.fits) {
      setState("none", "failed", "endpoint-too-long");
      log.warn(mktScrubText("market engine: endpoint path too long (endpoint-too-long), gateway not started"));
      return;
    }
    var dir = resolved.dir;
    var prep = mktPrepareMarketDir(dir);
    if (!prep.ok) {
      // 目录不可用（不是目录 / 本人不可写）或不可信（属主、上级目录权限不符——00-owner 目录可信校验）：fail-closed
      dirReason = String(prep.reason || "unconfigured");
      log.warn(mktScrubText("market engine: market directory not usable (" + dirReason + "), gateway not started"));
      setState("none", "failed", "unconfigured");
      return;
    }
    dirResolved = resolved;
    var epoch = electionEpoch;
    pendingToken = mktGenToken(); // owner 换代即换 token（§5.5）
    var election = await mktElectOwner({
      dir: dir,
      endpoint: endpointPath(),
      instanceId: instanceId,
      token: pendingToken,
      bind: function () { return bindGateway(epoch); },
      release: releaseGatewayBind,
      log: log,
      now: now,
      cancelled: function () { return disposed || epoch !== electionEpoch; }, // 选举主流程每轮开头与探测返回后各问一次
    });
    if (epoch !== electionEpoch) {
      // 选举在途时被停用 / 关总开关 / dispose：统一走 §5.4 的退场流程——没落账时 fence 只是把 bind 入口已经建好的
      // 服务实例停掉；确认流程若已落账（监听 + owner 描述符），顺带收掉监听并把自己的描述符写成 released，不留
      // 僵尸 owner。角色与启停状态保持调用方停用时留下的样子（没落账时 reason 也保持）；调用方此刻仍要引擎
      // 运行（停用后立刻又 activate，复用的正是这次在途启动）则按新代次重新参选
      var landed = election.role === "owner";
      if (landed) {
        ownerInfo = { endpoint: election.endpoint, ino: election.ino, token: election.token };
        generation = election.generation;
        log.info(mktScrubText("market engine: election cancelled after confirm, released"));
      }
      fence(landed ? "election_cancelled" : (state.reason || "election_cancelled"));
      if (disposed || !wanted) return;
      return startEngine();
    }
    if (disposed) return;
    if (election.role === "owner") {
      ownerInfo = { endpoint: election.endpoint, ino: election.ino, token: election.token };
      generation = election.generation;
      setState("owner", "active", "");
      startOwnerVerifyTimer();
      log.info(mktScrubText("market engine: owner at gen " + generation));
    } else if (election.role === "peer") {
      peerInfo = { endpoint: election.endpoint, generation: election.generation, instanceId: election.instanceId };
      generation = election.generation;
      peerMisses = 0;
      setState("peer", "active", "");
      startPeerProbe();
      log.info(mktScrubText("market engine: peer of gen " + generation));
    } else {
      gateway = null;
      setState("none", "failed", mktScrubText(String(election.reason || "election_failed")));
    }
  }

  // ---- 对外 API（总纲 §4.1b） ----
  async function activate() {
    if (disposed) return state;
    if (state.role === "owner" || state.role === "peer") return state;
    wanted = true;
    if (activating) return activating; // 复用在途启动；它在途期间被停用过的话，引擎会在收尾后按新代次重新参选
    activating = (async function () {
      try {
        if (!cfg.enabled) {
          setState("none", "disabled", "disabled_by_config");
          return state;
        }
        setState("none", "starting", "");
        await startEngine();
      } catch (e) {
        setState("none", "failed", mktScrubText(String((e && e.code) || "activate_failed")));
        log.warn(mktScrubText("market activate failed: " + ((e && e.message) || e)));
      } finally {
        activating = null;
      }
      return state;
    })();
    return activating;
  }

  // 同步 fence（§7.3）：≤300ms、幂等、不等待网络回包
  function fence(reason) {
    generation++;
    clearAllTimers();
    try { if (service) service.disable(); } catch (e) { /* 吞错 */ }
    var info = ownerInfo;
    var gw = gateway;
    ownerInfo = null;
    peerInfo = null;
    service = null;
    gateway = null;
    transport = null;
    shutdownGateway(gw, 0); // 监听退场（§5.4 保证链；角色尚未自证失败但实际已被取代时走 abandon）
    if (info) mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation); // ≤50ms 同步原子写；只动自己的描述符
    setState("none", cfg.enabled ? "idle" : "disabled", reason);
  }

  function deactivate() {
    if (disposed) return state;
    wanted = false;
    electionEpoch++; // 作废在途选举
    if (state.role === "none" && !service && !gateway && !ownerInfo && timers.size === 0) {
      setState("none", cfg.enabled ? "idle" : "disabled", "deactivated"); // 幂等
      return state;
    }
    fence("deactivated");
    return state;
  }

  function dispose() {
    if (disposed) return;
    deactivate();
    eventSubs.clear();
    disposed = true;
  }

  function applyConfig(patch) {
    if (disposed || !patch || typeof patch !== "object") return;
    var next = { enabled: cfg.enabled, providers: cfg.providers, routes: cfg.routes, refreshBaseSeconds: cfg.refreshBaseSeconds,
      market_watchlist: cfg.market_watchlist, market_chip_instrument: cfg.market_chip_instrument,
      market_instruments_custom: cfg.market_instruments_custom };
    if (mktGwHasOwn(cfg, "market_provider_consents")) next.market_provider_consents = cfg.market_provider_consents; // 从未下发过 = 键不存在 = 两道门（D27 兼容语义）
    if (mktGwHasOwn(patch, "enabled")) {
      if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
      else { next.enabled = false; diag.invalidConfigKeys++; } // 总开关非法按关闭（总纲 §4.4）
    }
    if (mktGwHasOwn(patch, "providers")) {
      if (patch.providers && typeof patch.providers === "object" && !Array.isArray(patch.providers)) next.providers = patch.providers;
      else { next.providers = {}; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "routes")) {
      if (patch.routes && typeof patch.routes === "object" && !Array.isArray(patch.routes)) next.routes = patch.routes;
      else { next.routes = {}; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "refreshBaseSeconds")) {
      var n = Number(patch.refreshBaseSeconds);
      if (Number.isFinite(n)) next.refreshBaseSeconds = Math.min(120, Math.max(30, n)); // clamp 30..120（§3.6）
      else { next.refreshBaseSeconds = 30; diag.invalidConfigKeys++; }
    }
    // 手动刷新的自选与芯片（D19）：只取 items 里的非空字符串并去重、截到自选上限；非法形态按空表记账。
    // 上限 200 与 core 的 watchlistMax 一致（V4；gateway/lifecycle 桩拼接作用域没有 core 限额表，这里用字面量）
    if (mktGwHasOwn(patch, "market_watchlist")) {
      var wl = patch.market_watchlist;
      var rawItems = wl && typeof wl === "object" && !Array.isArray(wl) && Array.isArray(wl.items) ? wl.items : null;
      if (rawItems) {
        var items = [];
        for (var wi = 0; wi < rawItems.length && items.length < 200; wi++) {
          if (typeof rawItems[wi] === "string" && rawItems[wi] && items.indexOf(rawItems[wi]) < 0) items.push(rawItems[wi]);
        }
        next.market_watchlist = { items: items };
      } else { next.market_watchlist = { items: [] }; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "market_chip_instrument")) {
      if (typeof patch.market_chip_instrument === "string" && patch.market_chip_instrument) next.market_chip_instrument = patch.market_chip_instrument;
      else { next.market_chip_instrument = null; diag.invalidConfigKeys++; }
    }
    // V4 自定义资产：只收数组（逐条形态/撞名/上限校验在 core/04，服务层登记）；非数组按空表记账——
    // 传了非法形态等于「清空自定义资产」，而不是悄悄沿用旧表（调用方明确下了这个键）。
    if (mktGwHasOwn(patch, "market_instruments_custom")) {
      if (Array.isArray(patch.market_instruments_custom)) next.market_instruments_custom = patch.market_instruments_custom.slice();
      else { next.market_instruments_custom = []; diag.invalidConfigKeys++; }
    }
    // 逐源同意记录（D27/E06）：第三道门的输入。对象形态 {源id:{admission,at}}；非法形态整键记账丢弃（保持旧值）。
    if (mktGwHasOwn(patch, "market_provider_consents")) {
      var cs = patch.market_provider_consents;
      if (cs && typeof cs === "object" && !Array.isArray(cs)) {
        var consents = {};
        for (var ck in cs) {
          if (!mktGwHasOwn(cs, ck)) continue;
          var cv = cs[ck];
          if (cv && typeof cv === "object" && !Array.isArray(cv) && typeof cv.admission === "string" && cv.admission) {
            consents[ck] = { admission: cv.admission, at: typeof cv.at === "number" && Number.isFinite(cv.at) ? cv.at : 0 };
          }
        }
        next.market_provider_consents = consents;
      } else { diag.invalidConfigKeys++; } // 非法形态：保持旧值（next 初始化已带 cfg 旧值）
    }
    var wasEnabled = cfg.enabled;
    cfg = next;
    // 服务在（含选举中已装配、尚未自证为 owner）就交配置：服务是配置的唯一消费者，漏交一次它就停在旧配置上
    if (service) {
      try { service.applyConfig(cfg); } catch (e) { /* 服务侧降级 */ }
    }
    if (wasEnabled && !cfg.enabled) {
      wanted = false;
      electionEpoch++; // 作废在途选举
      if (state.role === "owner" || state.role === "peer") {
        fence("config_disabled");
        return;
      }
    }
    if (!cfg.enabled) setState("none", "disabled", "disabled_by_config");
    else if (state.role === "none" && state.status === "disabled") setState("none", "idle", "");
  }

  // ---- peer 代理（架构分册 §7.5）：一次性请求 + 短需求租约，无推送 ----
  function clampLease(ms) {
    var n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(MKT_GW_LEASE_MAX_MS, Math.floor(n));
  }

  async function proxyRequest(body) {
    for (var attempt = 0; attempt < 2; attempt++) {
      var auth = mktReadAuthFile(marketDir());
      if (!auth || !peerInfo) return null;
      var client;
      try {
        // win32：代理请求前先核对服务端身份（connectGateway 的 verifyOwner：核不上以 no_owner 结算，不发认证材料）
        client = connectGateway(peerInfo.endpoint, Object.assign({ auth: auth, role: "peer", instanceId: instanceId, timeoutMs: 5000 },
          mktIsWindows() ? { verifyOwner: true } : {}));
      } catch (e) {
        return { error: resultFromError(e).error };
      }
      try {
        var reply = await client.request(body);
        return reply;
      } catch (e2) {
        if (e2 && e2.code === "stale_generation") continue; // 重读描述符重握手（§7.5）
        return { error: resultFromError(e2).error };
      } finally {
        try { client.close(); } catch (e3) { /* 尽力 */ }
      }
    }
    return { error: { code: "unavailable", message: "owner generation changed" } };
  }

  async function proxyQuery(query, opts) {
    var reply = await proxyRequest({ action: "query", query: query, leaseMs: clampLease(opts && opts.leaseMs) });
    if (!reply) return resultFromError(mktErr("no_owner", "no owner"));
    if (reply.error) return { data: null, error: reply.error, quality: { status: "unavailable", freshness: "unknown" } };
    return reply.result;
  }

  async function proxyHealth() {
    var reply = await proxyRequest({ action: "health" });
    if (!reply || reply.error) return { role: "peer", error: (reply && reply.error) || { code: "no_owner", message: "owner absent" } };
    var snap = reply.result && typeof reply.result === "object" ? reply.result : {};
    return Object.assign({}, snap, { role: "peer" });
  }

  async function query(q, opts) {
    if (disposed) return resultFromError(mktErr("disabled", "engine disposed"));
    if (!cfg.enabled) return resultFromError(mktErr("disabled", "market disabled"));
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return resultFromError(mktErr("no_owner", "ownership lost"));
      }
      try {
        return await service.query(q, { signal: opts && opts.signal, leaseMs: opts && opts.leaseMs });
      } catch (e) {
        return resultFromError(e);
      }
    }
    if (state.role === "peer") return proxyQuery(q, opts);
    return resultFromError(mktErr("no_owner", "no owner"));
  }

  // 手动刷新（D19 完整 spec 透传）：owner 走 service.refresh({scope, instrumentId?, range?, instrumentIds?})——
  // watchlist 的 items 由引擎解析 cfg.market_watchlist 携带（服务层不读配置文件）、chip 由引擎解析
  // cfg.market_chip_instrument；peer 同语义降级为对应能力的代理查询（instrumentIds 一律进 params）。
  // V4 按页按周期：scope 增 calendar / news / macro / quotes；quote 带 period（1d/1w/1M → 日 K + 聚合，不发分时；R08）。
  // quotes ＝ 任意资产集（市场页当前可见行，不是配置自选）：instrumentIds 由调用方给、引擎去重截 200 后按 32 分片，
  // 缺省空表零任务。
  // 只收非空字符串并去重。缺省读配置自选 cfg.market_watchlist；给了 spec.items 就读这份任意资产集（quotes 用）。
  function watchItemsOf(spec) {
    var src = spec && typeof spec === "object" && Array.isArray(spec.items) ? spec.items : null;
    var wl = src || cfg.market_watchlist;
    var items = wl && typeof wl === "object" && !Array.isArray(wl) && Array.isArray(wl.items) ? wl.items : (src || []);
    var out = [];
    for (var i = 0; i < items.length; i++) {
      if (typeof items[i] === "string" && items[i] && out.indexOf(items[i]) < 0) out.push(items[i]);
    }
    return out;
  }
  function chipInstrumentOf() {
    // 缺省芯片优先取 core 的 MKT_DEFAULT_CHIP_INSTRUMENT（真实拼接作用域有 core 层）；
    // gateway/lifecycle 桩拼接作用域没有 core 符号，落回同一字面量（改目录时与 core/04 同步）
    return (typeof cfg.market_chip_instrument === "string" && cfg.market_chip_instrument) ||
      (typeof MKT_DEFAULT_CHIP_INSTRUMENT === "string" && MKT_DEFAULT_CHIP_INSTRUMENT) ||
      "commodity:spot:XAUUSD";
  }

  async function refresh(spec) {
    var s = spec && typeof spec === "object" && !Array.isArray(spec) ? spec : {};
    var scope = typeof s.scope === "string" ? s.scope : "chip";
    if (disposed || !cfg.enabled) return [resultFromError(mktErr("disabled", "market disabled"))];
    if (scope !== "chip" && scope !== "watchlist" && scope !== "quotes" && scope !== "quote" &&
        scope !== "calendar" && scope !== "news" && scope !== "macro" &&
        /* LeekFund（契约 §4，M2 装配）：基金页 / 数据中心手动刷新；A7：板块页手动刷新。 */
        scope !== "funds" && scope !== "dataCenter" && scope !== "sectors") {
      return [resultFromError(mktErr("invalid_data", "unknown refresh scope"))];
    }
    var quoteIds = null;
    if (scope === "quotes") {
      // 任意资产集：只收非空字符串、去重、截到自选上限 200（与 applyConfig 同口径）；空集零任务
      // （不落成「刷新配置自选」——那是 watchlist 的语义）。不改调用方传入的 spec 对象。
      quoteIds = watchItemsOf({ items: Array.isArray(s.instrumentIds) ? s.instrumentIds : [] }).slice(0, 200);
    }
    if (scope === "macro" && !(typeof s.instrumentId === "string" && s.instrumentId)) {
      return [resultFromError(mktErr("invalid_data", "macro refresh needs instrumentId"))];
    }
    if (scope === "dataCenter" && !(typeof s.list === "string" && s.list)) {
      return [resultFromError(mktErr("invalid_data", "dataCenter refresh needs list"))];
    }
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return [resultFromError(mktErr("no_owner", "ownership lost"))];
      }
      var fwd = { scope: scope };
      if (typeof s.instrumentId === "string" && s.instrumentId) fwd.instrumentId = s.instrumentId;
      if (typeof s.range === "string" && s.range) fwd.range = s.range;
      if (scope === "watchlist") fwd.instrumentIds = watchItemsOf();
      if (scope === "quotes") fwd.instrumentIds = quoteIds;   // V4：市场页可见行等任意资产集（≤200，服务层按 32 分片）
      /* LeekFund（契约 §4）：基金行集（挂载已剔非基金形态并去重，这里再 defensively 去重截 200）与
       * 数据中心当前子列表（list 必填已在上面拦）。 */
      if (scope === "funds") {
        fwd.instrumentIds = watchItemsOf({ items: Array.isArray(s.instrumentIds) ? s.instrumentIds : [] }).slice(0, 200);
      }
      if (scope === "dataCenter") {
        fwd.list = s.list;
        if (typeof s.date === "string" && s.date) fwd.date = s.date;
      }
      if (scope === "chip" && !fwd.instrumentId) fwd.instrumentId = chipInstrumentOf();
      if (typeof s.period === "string" && s.period) fwd.period = s.period;
      if (typeof s.fromMs === "number" && Number.isFinite(s.fromMs)) fwd.fromMs = s.fromMs;
      if (typeof s.toMs === "number" && Number.isFinite(s.toMs)) fwd.toMs = s.toMs;
      if (typeof s.source === "string" && s.source) fwd.source = s.source;
      try {
        var out = await service.refresh(fwd);
        return Array.isArray(out) ? out : [out];
      } catch (e) {
        return [resultFromError(e)];
      }
    }
    if (state.role === "peer") {
      if (scope === "watchlist" || scope === "quotes") {
        var items = scope === "quotes" ? quoteIds : watchItemsOf();
        var out = [];
        for (var wi = 0; wi < items.length; wi += 32) {   // 32 项分片（R09）：owner 侧超 32 整批 invalid_data
          out.push(await proxyQuery({ capability: "quote.batch", params: { instrumentIds: items.slice(wi, wi + 32) } }, { leaseMs: 0 }));
        }
        return out;
      }
      if (scope === "quote") {
        if (typeof s.instrumentId !== "string" || !s.instrumentId) {
          return [resultFromError(mktErr("invalid_data", "quote refresh needs instrumentId"))];
        }
        var period = typeof s.period === "string" && s.period ? s.period : null;
        var kline = period === "1d" || period === "1w" || period === "1M";
        var range = period === "1h" || period === "4h" ? period : (typeof s.range === "string" && s.range ? s.range : "1d");
        return [
          await proxyQuery({ capability: "quote.latest", instrumentId: s.instrumentId, params: {} }, { leaseMs: 0 }),
          kline
            ? await proxyQuery({ capability: "chart.ohlc", instrumentId: s.instrumentId, params: { limit: 180, interval: period } }, { leaseMs: 0 })
            : await proxyQuery({ capability: "chart.intraday", instrumentId: s.instrumentId, params: { range: range } }, { leaseMs: 0 }),
        ];
      }
      if (scope === "calendar") {
        var cp = {};
        if (typeof s.fromMs === "number" && typeof s.toMs === "number") { cp.fromMs = Math.floor(s.fromMs); cp.toMs = Math.floor(s.toMs); }
        return [await proxyQuery({ capability: "calendar.economic", params: cp }, { leaseMs: 0 })];
      }
      if (scope === "news") {
        return [await proxyQuery({ capability: "news.feed", params: typeof s.source === "string" && s.source ? { source: s.source, limit: 20 } : { limit: 20 } }, { leaseMs: 0 })];
      }
      if (scope === "macro") {
        return [await proxyQuery({ capability: "macro.series", instrumentId: s.instrumentId, params: { limit: 120 } }, { leaseMs: 0 })];
      }
      if (scope === "funds") {
        /* 基金行集 32 项分片逐片代理（R09 同口径）；空集零任务。 */
        var fundIds = watchItemsOf({ items: Array.isArray(s.instrumentIds) ? s.instrumentIds : [] });
        var fundOut = [];
        for (var fi = 0; fi < fundIds.length; fi += 32) {
          fundOut.push(await proxyQuery({ capability: "fund.nav.latest", params: { instrumentIds: fundIds.slice(fi, fi + 32) } }, { leaseMs: 0 }));
        }
        return fundOut;
      }
      if (scope === "dataCenter") {
        var dcp = { list: s.list };
        if (typeof s.date === "string" && s.date) dcp.date = s.date;
        return [await proxyQuery({ capability: "disclosure.list", params: dcp }, { leaseMs: 0 })];
      }
      var chip = (typeof s.instrumentId === "string" && s.instrumentId) || chipInstrumentOf();
      return [await proxyQuery({ capability: "quote.latest", instrumentId: chip, params: {} }, { leaseMs: 0 })];
    }
    return [resultFromError(mktErr("no_owner", "no owner"))];
  }

  // 诊断页「测试连接」：owner → service.probe（只打指定的源；绕过熔断 OPEN 与 quota 暂停，
  // 是 quota 暂停的第二条恢复路径，见 services/05）。网关协议没有 probe 动作：peer 按普通
  // query 代理到 owner（无绕过，只作连通性诊断）。
  async function probe(providerId, capability) {
    var cap = String(capability || "");
    if (disposed || !cfg.enabled) return resultFromError(mktErr("disabled", "market disabled"));
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return resultFromError(mktErr("no_owner", "ownership lost"));
      }
      try {
        if (typeof service.probe === "function") return await service.probe(String(providerId || ""), cap);
        return await service.query({ capability: cap }, { leaseMs: 0 });
      } catch (e) {
        return resultFromError(e);
      }
    }
    if (state.role === "peer") {
      var q = { capability: cap };
      if (cap === "quote.latest" || cap === "chart.intraday" || cap === "chart.ohlc") {
        q.instrumentId = MKT_DEFAULT_CHIP_INSTRUMENT;
        if (cap === "chart.intraday") q.params = { range: "1d" };
        else if (cap === "chart.ohlc") q.params = { limit: 30, interval: "1d" };
      } else if (cap === "macro.series") {
        q.instrumentId = "macro:US:DGS10";
        q.params = { limit: 12 };
      }
      return proxyQuery(q, { leaseMs: 0 });
    }
    return resultFromError(mktErr("no_owner", "no owner"));
  }

  // owner 的健康快照：与网关应答同一视图（role / owner.instanceId / gateway 诊断块）
  function ownerHealthView(snap) {
    var stats = null;
    try { stats = gateway ? gateway.stats() : null; } catch (e) { stats = null; }
    // 服务层快照里的 generation 是服务自己的计数；对外的健康快照一律报选举代际（与描述符、握手同一个数）
    return mktGwOwnerHealthView(
      Object.assign({}, snap && typeof snap === "object" ? snap : {}, { generation: generation }), instanceId, stats);
  }

  function health() {
    if (state.role === "owner" && service) {
      try {
        var snap = service.health();
        return Promise.resolve(snap).then(ownerHealthView, function (e) { return Object.assign(resultFromError(e), { role: "owner" }); });
      } catch (e) {
        return Promise.resolve(Object.assign(resultFromError(e), { role: "owner" }));
      }
    }
    if (state.role === "peer") return proxyHealth();
    return Promise.resolve({ role: "none", status: state.status, reason: state.reason, generation: generation });
  }

  function subscribe(demand) {
    if (state.role !== "owner" || !service) return null; // peer 无推送（§7.5）
    try { return service.subscribe(demand); } catch (e) { return null; }
  }

  function unsubscribe(subscriberId) {
    if (state.role !== "owner" || !service) return;
    try { service.unsubscribe(subscriberId); } catch (e) { /* 吞错 */ }
  }

  function setCredential(profileId, value) {
    // 凭据备忘录（2026-12-07 修复）：挂载层 boot 是「先 setCredential 再 activate」的顺序，owner 未就位时
    // 直接丢会让 needsCredential 源（金十）整个不在册（日历恒 no approved provider，状态文件 credentialSet
    // 还照写 true 掩盖）。记下最近一次值，owner 侧每个新 service 实例创建时补投——owner 失而复得重建
    // service 的路径同样靠它。凭据不出本进程、不落盘，peer 仍不外发。
    credentialMemo.set(profileId == null ? "" : String(profileId), value == null ? null : value);   // 逐档暂存（V4 多档）
    // 直投门只看 service 在不在（bindGateway 先建 service 后落账 owner 的窗口内来的新值也要进本次实例，
    // 否则挂载侧 pushedCredential 同值短路会把它丢到下次重建才生效）；凭据不出本进程：peer 不外发，
    // bind 后竞选失败的残留实例同样只进本地（上游请求仍被 upstreamAllowed 挡住）。
    if (!service) return;
    try { service.setCredential(profileId, value); } catch (e) { /* 吞错 */ }
  }

  // 清空 L2 缓存与 last-good：同步、幂等；不动本地日预算计数、不动熔断状态、不发任何请求。
  // peer / none / disposed：no-op（网关协议层没有这个动作，只影响本进程 owner 的服务）。
  function clearCache() {
    if (disposed) return;
    if (state.role === "owner" && service && typeof service.clearCache === "function") {
      try { service.clearCache(); } catch (e) { /* 吞错 */ }
    }
  }

  function onEvent(cb) {
    if (typeof cb !== "function" || disposed) return function () {};
    eventSubs.add(cb);
    return function () { eventSubs.delete(cb); };
  }

  return {
    activate: activate,
    deactivate: deactivate,
    dispose: dispose,
    state: function () { return { role: state.role, enabled: state.enabled, generation: generation, status: state.status, reason: state.reason }; },
    applyConfig: applyConfig,
    query: query,
    refresh: refresh,
    probe: probe,
    subscribe: subscribe,
    unsubscribe: unsubscribe,
    health: health,
    setCredential: setCredential,
    clearCache: clearCache,
    onEvent: onEvent,
    // 诊断只读视图（视图 diagnostics 分节用；非 §4.1b 冻结面）。dirKind / dirReason 见文件头 dirResolved 注释
    __diag: function () {
      return { instanceId: instanceId, diag: diag, timers: timers.size, endpoint: dataPath ? endpointPath() : "",
        dirKind: dirResolved ? dirResolved.kind : "", dirReason: dirReason };
    },
  };
}
