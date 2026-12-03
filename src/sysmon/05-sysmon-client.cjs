/* src/sysmon/05-sysmon-client.cjs —— 采样器实例：订阅启停、分组调度与帧组装（由 scripts/build_sysmon.py 按字典序拼接为根目录 sysmon-client.cjs；改分片后运行 python3 sync_plugin.py，勿直接改根文件） */
/* ---------- 采样器实例：订阅启停 + 分组调度 + 帧组装。 */
function createSysmonClient(opts) {
  const onFrame = typeof (opts && opts.onFrame) === "function" ? opts.onFrame : null;
  const log = (opts && opts.log) || (() => { });
  /* 采样函数注入缝（单测 mock timers 驱动订阅启停用，生产不传走真实现） */
  const memFn = (opts && typeof opts.memFn === "function") ? opts.memFn : sampleMem;
  const diskFn = (opts && typeof opts.diskFn === "function") ? opts.diskFn : sampleDisk;
  /* V2 采集器注入缝：缺省取 03/04 分片登记的 RC_COLLECTORS（单测传替身，不触真实系统命令） */
  const collectors = (opts && Array.isArray(opts.collectors)) ? opts.collectors : RC_COLLECTORS;
  /* 可选组件 Fastfetch facade（specs/fastfetch-sensor-enhancement.md §10）：由 inject-main 注入
   * （{getRuntime, probe, noteSensor, status?} 对象或返回它的动态 getter）；本模块绝不 require("./fastfetch-manager.cjs") */
  const fastfetchOpt = opts && (typeof opts.fastfetch === "object" || typeof opts.fastfetch === "function") ? opts.fastfetch : null;
  const resolveFastfetch = () => {
    if (!fastfetchOpt) return null;
    if (typeof fastfetchOpt === "function") {
      try { const v = fastfetchOpt(); return v && typeof v === "object" ? v : null; } catch (e) { return null; }
    }
    return fastfetchOpt;
  };
  /* 宿主用量库路径来源：inject-main 传入的是与统计链同源的解析结果（resolveHostDbDir 四层宿主会话库镜像）；
   * 独立运行不传，04 分片回落内置的 env → HOME 镜像（2026-11-30 审查：不再让采样器自己抄第四份解析） */
  RC_EL.hostDbFile = opts && typeof opts.hostDbFile === "function" ? opts.hostDbFile : null;   // 每次建实例都定死：不沿用同模块里上一个实例的来源
  let cfg = normalizeSysmonConfig(null);
  let rc = null;   // V2 采集需求：订阅者协商 proto:2 才有；为 null 时整个服务按 V1 行为运行
  let projectPath = "";
  let projectPaths = null;
  let subscribed = false;
  let disposed = false;
  let cpuTimer = null, diskTimer = null, cpuBusy = false, diskBusy = false;
  let prevCpuTicks = null;
  let lastCpu = null, lastMem = null, lastDisk = null;
  let lastFrame = null;
  let cpuGeneration = 0;
  let diskGeneration = 0;
  /* 规则 29：全部窗口隐藏时 CPU/内存链间隔放宽到 max(intervalMs, HIDDEN_MIN_MS)（由 inject-main 的
   * 窗口状态对账经 setHidden 通知）；子进程派生的内存指标常规采样隔拍计算——memDivisor=2 时每两拍
   * 真采一次、中间沿用 lastMem，os.* 的廉价指标（CPU tick）每拍照旧。首拍、重新启用内存指标、
   * tooltip 按需刷新（refreshNow）不受隔拍约束。缺省档位：生产走真采样时按平台取（darwin=2）；
   * 注入 memFn 替身的测试缺省 1（既有逐拍断言在各平台不变），显式 opts.memTickDivisor 优先。 */
  let hidden = false;
  const memDivisor = clampInt(opts && opts.memTickDivisor, 1, 8,
    opts && typeof opts.memFn === "function" ? 1 : (MEM_SUBPROCESS ? 2 : 1));
  let memTickParity = 0;
  const cpuIntervalMs = () => (hidden ? Math.max(cfg.intervalMs, HIDDEN_MIN_MS) : cfg.intervalMs);
  /* 规则 29 对 V2 采集组同样成立（fork/main 的规则只写了 V1 的 intervalMs，目的是压全部窗口隐藏时的后台负载——
   * 进程表 / netstat / ioreg / Python 助手 / nettop 不跟随的话，合并后等于在这条规则上开倒车）：
   * 隐藏档下每个采集组的实际间隔 = max(组间隔, HIDDEN_MIN_MS)，样本的 intervalMs 如实标注；恢复可见由 setHidden 补采。 */
  const groupIntervalOf = (group) => { const base = rcInterval(rc, group); return hidden ? Math.max(base, HIDDEN_MIN_MS) : base; };
  /* V2 运行态（全部归本实例闭包，dispose 即清；不落盘、不进 config） */
  const samples = {};   // "metric:scope" → 最近样本（V1 结果镜像 + 采集器产出）
  const collectorState = {};   // 采集器私有基线（差分 prev 等），按键隔离
  const runState = {};   // 采集器运行态：连续失败计数与退避截止
  let extraTickSeq = 0;  // 采集组拍号：同拍并发的采集器共享「按拍缓存」的键（GPU 设备利用率一拍只读一次）
  const extraTimers = {}, extraBusy = {}, extraGen = {}, extraSig = {}, extraAcs = {};
  let v2Gen = 0, v2Seq = 0, flushTimer = null, flushPending = false;

  const buildFrame = () => {
    lastFrame = {
      v: 1, ts: Date.now(),
      cpu: lastCpu || { state: "loading", pct: null, cores: null, load: null },
      mem: lastMem || { state: "loading" },
      disk: lastDisk || { state: "loading", vols: [] },
    };
    if (rc) lastFrame.v2 = packV2(lastFrame.ts);   // 仅订阅者协商 V2 时才带 v2 成员（旧渲染端忽略未知键）
    return lastFrame;
  };
  const emit = () => {
    if (!subscribed || disposed || !onFrame) return;
    try { onFrame(buildFrame()); } catch (e) { log("sysmon onFrame failed:", (e && e.message) || e); }
    armFlushWindow();
  };
  /* V2 合并冲刷：首个脏立即发，窗口内的后续脏合并为窗口末一帧（≤ 1 帧 / RC_FLUSH_MS）。
   * V1 的 cpu/disk 两拍仍走 emit 即发，节奏与语义不变。 */
  const markDirty = () => {
    if (!rc || !subscribed || disposed) return;
    if (flushTimer) { flushPending = true; return; }
    emit();
  };
  const armFlushWindow = () => {
    if (!rc || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (flushPending) { flushPending = false; if (subscribed && !disposed) emit(); }
    }, RC_FLUSH_MS);
    if (flushTimer && typeof flushTimer.unref === "function") flushTimer.unref();
  };
  const schedCpu = () => {
    if (!subscribed || disposed || cpuTimer || (!cfg.metrics.cpu && !cfg.metrics.mem)) return;
    cpuTimer = setTimeout(() => { cpuTimer = null; cpuTick(); }, cpuIntervalMs());
    if (cpuTimer && typeof cpuTimer.unref === "function") cpuTimer.unref();
  };
  const schedDisk = () => {
    if (!subscribed || disposed || diskTimer || !cfg.metrics.disk) return;
    diskTimer = setTimeout(() => { diskTimer = null; diskTick(); }, cfg.diskIntervalMs);
    if (diskTimer && typeof diskTimer.unref === "function") diskTimer.unref();
  };
  const cpuTick = async (needed, force) => {
    if (!subscribed || disposed || cpuBusy || (!cfg.metrics.cpu && !cfg.metrics.mem)) { schedCpu(); return; }
    cpuBusy = true;
    const generation = cpuGeneration;
    try {
      if (cfg.metrics.cpu && (!needed || needed.cpu)) {
        const snap = cpuSnapshot(prevCpuTicks);
        prevCpuTicks = snap.nextTicks;
        lastCpu = { state: snap.state, pct: snap.pct, cores: snap.cores, load: snap.load, sampledAt: Date.now() };
      }
      if (cfg.metrics.mem && (!needed || needed.mem)) {
        memTickParity++;
        const sample = force || (needed && needed.mem) || !lastMem || memDivisor <= 1 || memTickParity % memDivisor === 1;
        if (sample) {
          try {
            const memory = await memFn(force ? { forceSwap: true } : undefined);
            if (generation === cpuGeneration) lastMem = Object.assign({}, memory, { sampledAt: Date.now() });
          } catch (e) {
            if (generation === cpuGeneration) lastMem = { state: "error", err: String((e && e.message) || e), sampledAt: Date.now() };
          }
        }
      }
    } catch (e) {
      log("sysmon cpu/mem tick failed:", (e && e.message) || e);
    } finally {
      cpuBusy = false;
    }
    if (generation !== cpuGeneration && subscribed && !disposed) cpuTick();
    else { if (rc) syncV1Samples(); emit(); schedCpu(); }
  };
  const diskTick = async () => {
    if (!subscribed || disposed || diskBusy || !cfg.metrics.disk) { schedDisk(); return; }
    diskBusy = true;
    const generation = diskGeneration;
    try {
      const result = await diskFn(projectPath, cfg, projectPaths);
      if (generation === diskGeneration) lastDisk = Object.assign({}, result, { sampledAt: Date.now() });
    } catch (e) {
      log("sysmon disk tick failed:", (e && e.message) || e);
      if (generation === diskGeneration) lastDisk = { state: "error", err: String((e && e.message) || e), vols: [], sampledAt: Date.now() };
    } finally {
      diskBusy = false;
    }
    if (generation !== diskGeneration && subscribed && !disposed) diskTick();
    else { if (rc) syncV1Samples(); emit(); schedDisk(); }
  };
  const stopTimers = () => {
    if (cpuTimer) { clearTimeout(cpuTimer); cpuTimer = null; }
    if (diskTimer) { clearTimeout(diskTimer); diskTimer = null; }
  };
  /* kick(force)：订阅/配置变化后的立即起采；force 同时让内存真采并绕过 swap 缓存（tooltip 按需刷新）。
   * 旧代 tick 仍在途时退化为「完成即重入」：kick 早退只排下一拍，新一代采样
   * 由 tick 尾部代际失配分支接棒（review 2026-11-28：重订「立即」为尽力语义，旧结果
   * 不会被误用）。 */
  const kick = (force) => { cpuTick(undefined, force); diskTick(); };

  /* ---------- V2：V1 结果镜像、采集组调度与帧组装（specs/resource-performance-center.md §4/§7） ---------- */
  /* memory:system 的 source 按 sampleMem 实际采集路径标注（review m-2）：不同平台/回退路径各写真实
   * 来源；平台经 04 分片 RC_EL.platform 缝可覆盖（单测强制分支），未知平台留空（样本不带 source）。 */
  const rcV1MemSource = () => {
    const p = (typeof RC_EL === "object" && RC_EL && typeof RC_EL.platform === "string" && RC_EL.platform) || process.platform;
    if (p === "darwin") return "vm_stat";
    if (p === "linux") return "procfs";
    if (p === "win32") return "os.totalmem";
    return "";
  };
  /* V1 结果镜像成 V2 样本：V1 采样器与帧语义不变，V2 只是同一份数据的另一种读法。
   * 存储的卷表/项目卷映射留在 V1 的 frame.disk（主桥已按窗裁剪），不在此重复。 */
  const syncV1Samples = () => {
    if (lastCpu) samples["cpu:system"] = mkSample("cpu", "system", { state: lastCpu.state, sampledAt: lastCpu.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "percent", value: lastCpu.pct, values: { cores: lastCpu.cores, load: lastCpu.load }, source: "os.cpus" });
    if (lastMem) samples["memory:system"] = mkSample("memory", "system", { state: lastMem.state, sampledAt: lastMem.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "bytes", reason: lastMem.err, source: rcV1MemSource(),
      value: typeof lastMem.used === "number" ? lastMem.used : null,
      values: { total: lastMem.total, used: lastMem.used, avail: lastMem.avail, pct: lastMem.pct, wired: lastMem.wired, swapTotal: lastMem.swap_total, swapUsed: lastMem.swap_used } });
    if (lastDisk) samples["storage:system"] = mkSample("storage", "system", { state: lastDisk.state, sampledAt: lastDisk.sampledAt, sampleIntervalMs: cfg.diskIntervalMs, unit: "bytes", reason: lastDisk.err, source: "statfs" });
    /* 性能的系统范围 = 整机平均负载（与窗口帧分属两个口径）；win32 无负载 → unavailable */
    if (lastCpu) samples["performance:system"] = Array.isArray(lastCpu.load)
      ? mkSample("performance", "system", { state: "ok", sampledAt: lastCpu.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "load", value: lastCpu.load[0], values: { load1: lastCpu.load[0], load5: lastCpu.load[1], load15: lastCpu.load[2] }, source: "os.loadavg" })
      : mkSample("performance", "system", { state: "unavailable", sampledAt: lastCpu.sampledAt, unit: "load", reason: "platform-unsupported", source: "os.loadavg" });
  };
  /* 无采集器的键的静态声明（首拍之前先给一个如实结论；2026-11-30 起 network / diskIo / gpu:electron 有了采集器，
   * 这里只在采集器尚未落样时兜底）；温度 / 电池对非
   * 系统范围没有这个概念。sampledAt 取帧时刻（它们是声明不是采样，永不过期）。
   * 插件范围的 CPU / 内存由采集器给出「可归属独立进程」的部分值（quality:partial），不在此声明。 */
  const RC_STATIC = {
    "gpu:electron": ["unavailable", "no-attribution"], "gpu:plugin": ["unavailable", "no-attribution"],
    "network:electron": ["unavailable", "no-process-traffic"], "diskIo:electron": ["unavailable", "no-process-io"],
    "temperature:electron": ["notApplicable", "scope-not-applicable"], "temperature:plugin": ["notApplicable", "scope-not-applicable"],
    "battery:electron": ["notApplicable", "scope-not-applicable"], "battery:plugin": ["notApplicable", "scope-not-applicable"],
  };
  const CAP_OF = { ok: "available", error: "error", unavailable: "unavailable", notApplicable: "notApplicable" };
  /* noSeq：诊断读取（capabilities）不消耗帧序号——seq 只由正式帧推进（review m-3） */
  const packV2 = (ts, noSeq) => {
    const s = {}, caps = {};
    for (const key of Object.keys(samples)) {
      const sample = samples[key];
      const cap = sample.state === "ok" ? (sample.quality === "partial" ? "partial" : "available") : CAP_OF[sample.state];
      if (cap) caps[key] = cap;   // caps 是能力探测沉淀（specs §4.2），不随订阅收窄——设置页「当前能力」要全范围读
      if (!rcNeeds(rc, key)) continue;   // 收窄范围：样本不下发（陈旧样本不入帧），能力照带
      const out = { state: sample.state, sampledAt: sample.sampledAt };
      if (sample.sampleIntervalMs !== undefined) out.sampleIntervalMs = sample.sampleIntervalMs;
      if (sample.unit) out.unit = sample.unit;
      if (sample.quality) out.quality = sample.quality;
      if (sample.value !== undefined) out.value = sample.value;
      if (sample.values) out.values = sample.values;
      if (sample.reason) out.reason = sample.reason;
      if (sample.coverage) out.coverage = sample.coverage;
      if (sample.source) out.source = sample.source;
      if (rc.details && sample.detail) out.detail = sample.detail;
      s[key] = out;
    }
    for (const key of Object.keys(RC_STATIC)) {
      /* 静态声明恒进 caps（能力沉淀，不依赖订阅范围），但只补缺：同一键已有采样沉淀的能力（如
       * network:electron 真跑到 partial）以采样为准——静态「unavailable」不得覆盖（sysmon-electron
       * 契约锁：caps 是能力探测沉淀，先到先得、实测优先）。 */
      if (caps[key] === undefined) caps[key] = CAP_OF[RC_STATIC[key][0]];
      if (s[key] || !rcNeeds(rc, key)) continue;
      s[key] = { state: RC_STATIC[key][0], sampledAt: ts, reason: RC_STATIC[key][1] };
    }
    const v2 = { v: 2, gen: v2Gen, seq: noSeq ? v2Seq : ++v2Seq, ts, caps, s };
    if (rc.details && JSON.stringify(v2).length > RC_FRAME_SOFT) {
      for (const key of Object.keys(v2.s)) delete v2.s[key].detail;   // 体积超软上限：先剥明细
    }
    return v2;
  };
  const neededKey = (key) => rcNeeds(rc, key);
  const collectorsOf = (group) => collectors.filter((c) => c && c.group === group && neededKey(c.key));
  const groupSig = (group) => collectorsOf(group).map((c) => c.key).join(",") + "@" + rcInterval(rc, group);
  const stopGroup = (group) => { if (extraTimers[group]) { clearTimeout(extraTimers[group]); delete extraTimers[group]; } };
  /* 退订 / dispose / 无订阅对账统一走到这里（P17 零残留）：顺手收回常驻磁盘 I/O 助手
   * （04 分片的 rcRusageRelease，关 stdin + SIGTERM；分片缺席的切片夹具 typeof 守卫）。 */
  const stopExtras = () => {
    for (const group of RC_EXTRA_GROUPS) stopGroup(group);
    if (typeof rcRusageRelease === "function") { try { rcRusageRelease(); } catch (e) { } }
  };
  const storeSample = (key, sample) => {
    const prev = samples[key];
    if (prev && typeof prev.sampledAt === "number" && sample.sampledAt < prev.sampledAt) return;   // 乱序丢弃
    samples[key] = sample;
  };
  /* 单采集器：不重入、独立超时（兜底定时器结算即清）、连续失败指数退避、unavailable/notApplicable 按
   * retryMs 延长重探（温度这类「本机没有」的结论不必每拍重跑命令）、旧代结果丢弃。永不 reject。
   * 每次运行带一个代际 AbortController（review m-6）：采集超时或结果因需求变更/销毁被丢弃时 abort，
   * 在途的目录扫描等长工作随 ctx.signal 中止，不留悬挂异步面。 */
  const runOne = async (c, generation, tickId) => {
    const now = rcClock();
    const rs = runState[c.key] || (runState[c.key] = { failures: 0, nextAt: 0 });
    if (now.wallMs < rs.nextAt) return;   // 退避 / 延长重探中：本拍跳过
    const groupInterval = groupIntervalOf(c.group);
    let sample = null, timer = null, ac = null;
    try {
      if (typeof AbortController === "function") { try { ac = new AbortController(); } catch (e) { ac = null; } }
      if (ac) (extraAcs[c.group] || (extraAcs[c.group] = new Set())).add(ac);
      const ctx = {
        key: c.key, group: c.group, intervalMs: groupInterval, log, cfg, rc, projectPath, projectPaths,
        platform: process.platform, now, details: !!(rc && rc.details),
        state: collectorState[c.key] || (collectorState[c.key] = {}),
        signal: ac ? ac.signal : null,
        tick: tickId,   // 同一拍（同组并发启动）的采集器拿到同一个拍号
        fastfetch: resolveFastfetch(),
      };
      sample = await Promise.race([
        Promise.resolve().then(() => c.run(ctx)),
        new Promise((resolve) => {
          timer = setTimeout(() => { if (ac) { try { ac.abort(); } catch (e) { } } resolve(RC_TIMEOUT); }, c.timeoutMs || 4000);
          if (timer && typeof timer.unref === "function") timer.unref();
        }),
      ]).finally(() => {
        if (timer && typeof clearTimeout === "function") clearTimeout(timer);
        if (ac && extraAcs[c.group]) extraAcs[c.group].delete(ac);
      });
    } catch (e) {
      sample = { state: "error", reason: String((e && e.message) || e).slice(0, 40) };
    }
    if (sample === RC_TIMEOUT) sample = { state: "error", reason: "timeout" };
    else if (!sample || typeof sample !== "object") sample = { state: "error", reason: "collector-error" };
    if (disposed || generation !== extraGen[c.group]) {
      if (ac) { try { ac.abort(); } catch (e) { } }   // 旧代在途工作随信号中止
      return;   // 在途期间需求变更 / 已销毁：旧代结果不落地
    }
    const i = c.key.indexOf(":");
    const out = mkSample(c.key.slice(0, i), c.key.slice(i + 1), Object.assign({}, sample, { sampledAt: Date.now(), sampleIntervalMs: groupInterval }));
    if (out.state === "error") {
      rs.failures++;
      rs.nextAt = now.wallMs + Math.min(groupInterval * Math.pow(2, Math.min(rs.failures, 6)), 300000);
    } else {
      rs.failures = 0;
      rs.nextAt = now.wallMs + (out.retryMs || 0);
    }
    storeSample(c.key, out);
  };
  /* 采集组：一组一条定时器，组内采集器并发；不重入（忙则等下一拍）；代际门控下旧代不排下一拍。 */
  const runExtra = async (group) => {
    if (!subscribed || disposed || extraBusy[group]) return;
    const list = collectorsOf(group);
    if (!list.length) return;
    const generation = extraGen[group];
    extraBusy[group] = true;
    try {
      const tickId = ++extraTickSeq;
      await Promise.all(list.map((c) => runOne(c, generation, tickId)));
    } finally {
      extraBusy[group] = false;
    }
    if (disposed) return;
    if (generation !== extraGen[group]) { if (subscribed) runExtra(group); return; }   // 新一代接棒
    if (!subscribed) return;
    markDirty();
    if (extraTimers[group]) return;
    extraTimers[group] = setTimeout(() => { delete extraTimers[group]; runExtra(group); }, groupIntervalOf(group));
    if (extraTimers[group] && typeof extraTimers[group].unref === "function") extraTimers[group].unref();
  };
  /* 需求 / 间隔变化的组清表并立即重采；未变的组定时器不动（纯展示配置变更不触发重采）。
   * 首订阅起采、末订阅停采；退订先于校验摘账。 */
  const syncExtras = () => {
    if (!subscribed || disposed) { stopExtras(); return; }
    for (const group of RC_EXTRA_GROUPS) {
      const sig = groupSig(group);
      if (sig === extraSig[group] && (extraTimers[group] || extraBusy[group])) continue;
      extraSig[group] = sig;
      stopGroup(group);
      if (sig.charAt(0) === "@") continue;   // 该组已无需求：停表
      extraGen[group] = (extraGen[group] || 0) + 1;
      runExtra(group);
    }
  };
  const kickExtras = () => {
    if (!subscribed || disposed) return;
    for (const group of RC_EXTRA_GROUPS) {
      if (!collectorsOf(group).length || extraBusy[group]) continue;
      for (const c of collectorsOf(group)) { if (runState[c.key]) runState[c.key].nextAt = 0; }
      stopGroup(group);
      extraGen[group] = (extraGen[group] || 0) + 1;
      runExtra(group);
    }
  };
  /* 定向失效单个 V2 采集组（specs/fastfetch-sensor-enhancement.md §10 / A10 P1-5）：
   * 仅放行 RC_EXTRA_GROUPS；清 runState（即时绕过 600s retryMs）与 collectorState；按 clearSample
   * 决定是否删 samples（安装/授权/卸载传 true、热换重绑传 false）；停组定时器、递增 extraGen 并
   * 中止在途控制器使旧代结果丢弃；仅在已订阅且该组有需求时立即 runExtra（在途忙则由 runExtra 尾部
   * 代际失配接棒），无订阅/无需求零定时器零进程。其它采集组完全不受牵连。 */
  const abortGroupAcs = (group) => {
    if (!extraAcs[group]) return;
    for (const ac of extraAcs[group]) { try { ac.abort(); } catch (e) { } }
    extraAcs[group].clear();
  };
  const invalidateGroup = (group, invOpts) => {
    if (disposed || typeof group !== "string" || RC_EXTRA_GROUPS.indexOf(group) < 0) return;
    const clearSample = !(invOpts && invOpts.clearSample === false);
    for (const c of collectors) {
      if (!c || c.group !== group) continue;
      runState[c.key] = { failures: 0, nextAt: 0 };
      delete collectorState[c.key];
      if (clearSample) delete samples[c.key];
    }
    stopGroup(group);
    extraGen[group] = (extraGen[group] || 0) + 1;
    abortGroupAcs(group);
    if (subscribed && collectorsOf(group).length > 0) {
      if (!extraBusy[group]) runExtra(group);
    } else if (subscribed && rc && clearSample) {
      markDirty();
    }
  };
  /* 事件循环直方图启停统一由订阅状态驱动（review 01 M-1）：任一订阅需要 cpu:electron 且 sys 组在跑
   * 才 enable（幂等）；全部 V2 组停采（退订 / 需求关 / dispose）必须 disable（幂等）——不能依赖采集
   * 拍惰性停用，退订后没有任何拍会再执行，enabled 直方图的 uv 句柄会把热换后的旧实例持活泄漏。
   * rc 缺席（纯 V1）时恒为 no-op。 */
  const evGateWanted = () => !!(rc && subscribed && !disposed && rcNeeds(rc, "cpu:electron")
    && (extraTimers.sys || extraBusy.sys));
  const syncEvGate = () => {
    if (typeof rcEvEnsure !== "function" || typeof rcEvDisable !== "function") return;
    if (evGateWanted()) rcEvEnsure();
    else rcEvDisable();
  };

  return {
    /* 规则 29：全部窗口隐藏时 CPU/内存链间隔放宽到 max(intervalMs, 30000)——只影响下一次排程；
     * 恢复可见立即补采一拍并回到原间隔。由 inject-main 的窗口状态对账调用（磁盘链 ≥30s 不变）。 */
    setHidden(want) {
      want = !!want;
      const was = hidden;
      hidden = want;
      if (disposed || !subscribed || was === want || !cpuTimer) return;
      clearTimeout(cpuTimer);
      cpuTimer = null;
      if (want) schedCpu();
      else { cpuTick(undefined, true); kickExtras(); }   // 恢复可见：V1 立即真采一拍，V2 采集组同样立即补采
    },
    setSubscribed(want) {
      want = !!want;
      if (disposed || want === subscribed) return;
      subscribed = want;
      if (subscribed) {
        prevCpuTicks = null;   // 重新订阅从新差分窗口起步，避免长窗均值冒充实测
        v2Gen++;   // 新采样会话：渲染端据此重置 seq 基线
        kick(true);            // 规则 29：重新订阅立即真采一拍（不受隔拍约束）
        syncExtras();
        syncEvGate();
      } else {
        cpuGeneration++;
        diskGeneration++;
        stopTimers();   // 最近一帧保留：view() 仍可回读，渲染端按 ts 判过期
        syncExtras();   // 退订：停全部采集组
        syncEvGate();   // 退订即停直方图（review M-1）
      }
    },
    applyConfig(rawCfg, rawProjectPath) {
      let cpuChanged = false, cpuNeeded = null, diskChanged = false, diskIntervalChanged = false;
      /* V2 需求块：cfg.rc 缺席 / 非法 → null（V1 采集）；details 翻转只影响打包，不触发重采 */
      let nextRc = rc;
      if (rawCfg && typeof rawCfg === "object" && !Array.isArray(rawCfg)) {
        const next = normalizeSysmonConfig(rawCfg);
        nextRc = normalizeRc(rawCfg.rc);
        if (cfg.metrics.cpu !== next.metrics.cpu || cfg.metrics.mem !== next.metrics.mem) cpuGeneration++;
        cpuChanged = cfg.intervalMs !== next.intervalMs || (!cfg.metrics.cpu && next.metrics.cpu) || (!cfg.metrics.mem && next.metrics.mem);
        if (cfg.intervalMs === next.intervalMs) cpuNeeded = { cpu: !cfg.metrics.cpu && next.metrics.cpu, mem: !cfg.metrics.mem && next.metrics.mem };
        diskIntervalChanged = cfg.diskIntervalMs !== next.diskIntervalMs;
        if (!cfg.metrics.cpu && next.metrics.cpu) prevCpuTicks = null;
        diskChanged = cfg.projectVol !== next.projectVol || cfg.systemVol !== next.systemVol || cfg.metrics.disk !== next.metrics.disk;
        cfg = next;
      }
      if (typeof rawProjectPath === "string") {
        if (rawProjectPath.length <= 4096 && rawProjectPath !== projectPath) { projectPath = rawProjectPath; diskChanged = true; }
      }
      const rcChanged = rcRcSig(nextRc) !== rcRcSig(rc);
      rc = nextRc;
      if (diskChanged) { diskGeneration++; lastDisk = null; }
      if (rcChanged && subscribed && !disposed) syncExtras();
      syncEvGate();   // 需求/订阅变化后重判直方图启停（review M-1）
      if (subscribed && !disposed) {
        if (cpuChanged || (!cfg.metrics.cpu && !cfg.metrics.mem)) {
          if (cpuTimer) clearTimeout(cpuTimer);
          cpuTimer = null;
          if (cpuChanged) cpuTick(cpuNeeded);
        }
        if (diskChanged || diskIntervalChanged) {
          if (diskTimer) clearTimeout(diskTimer);
          diskTimer = null;
          diskTick();
        }
      }
    },
    setProjectPaths(paths) {
      const next = Array.isArray(paths) ? Array.from(new Set(paths.filter((value) => typeof value === "string" && value && value.length <= 4096))).sort().slice(0, 32) : [];
      if (projectPaths && JSON.stringify(projectPaths) === JSON.stringify(next)) return;
      projectPaths = next;
      diskGeneration++;
      lastDisk = null;
      if (subscribed && !disposed) { if (diskTimer) clearTimeout(diskTimer); diskTimer = null; diskTick(); }
    },
    refreshNow() {
      if (subscribed && !disposed) { kick(true); kickExtras(); }   // 规则 29：tooltip 打开时的按需刷新绕过 swap 缓存与隔拍
    },
    invalidateGroup,
    view() { return lastFrame; },
    /* V2 只读诊断（/resource-monitor status 与单测用）：最近样本浅拷贝与能力表 */
    samples() { return Object.assign({}, samples); },
    capabilities() {
      if (!rc) return {};
      return packV2(Date.now(), true).caps;   // 诊断路径不推进 seq（review m-3）
    },
    dispose() {
      disposed = true;
      subscribed = false;
      stopTimers();
      stopExtras();
      for (const group of RC_EXTRA_GROUPS) abortGroupAcs(group);
      syncEvGate();   // 销毁即停直方图：热换后旧实例不得被 enabled 直方图的 uv 句柄持活（review M-1）
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      flushPending = false;
      lastFrame = null;
    },
  };
}

module.exports = {
  createSysmonClient,
  normalizeSysmonConfig,
  unionRc,   // V2 多窗采集需求并集（inject-main.cjs 的 sysmonSyncSubscribed 用）
  normalizeRc,
  /* 纯函数导出（单测注入文本/计数，不碰真实系统）： */
  _internals: {
    cpuUsageFromTicks, cpuSnapshot, loadavgOr,
    parseMemInfo, parseSwapusage, parseVmStat, readSwap, memFromVmStat,
    parseProcMounts, parseDfLocal, longestMountPrefix, pickProjectMount, volNameOf, pathDriveMount, statfsWithTimeout,
    sampleMem, sampleDisk, pickVolumes, resolveProjectMount, statWithTimeout, darwinVolAllowed, apfsContainerOf, markDarwinContainer,
    /* 资源中心 V2（specs/resource-performance-center.md） */
    mkSample, rcClean, rcDelta, rcClock, rcNeeds, rcInterval, rcRcSig, rcRelay,
    RC_METRICS, RC_SCOPES, RC_GROUPS, RC_EXTRA_GROUPS,
    /* 可选组件 Fastfetch 温度解析与单测注入缝（specs/fastfetch-sensor-enhancement.md §10） */
    rcFastfetchParse, rcFastfetchFacade: undefined,
    /* ZCode 进程树（specs/app-scope-process-tree.md）：解析器与纯函数 */
    rcParsePsCpuSec, rcBaseName, rcTreeFromRows, rcParsePsTree, rcParseProcStatRow, rcTreeCpuBase, rcTreeCpuDelta,
    rcParseNettop, rcParseRusage, rcParseGpuUsage, rcPidCountersDiff, RC_PY_RUSAGE, RC_PY_RUSAGE_WORKER,
    rcPythonCmd, rcRusageRead, rcRusageRelease, rcRusageWorkerAlive,
    LIMITS: { CPU_DEFAULT_MS, DISK_DEFAULT_MS, CPU_MIN_MS, CPU_MAX_MS, DISK_MIN_MS, DISK_MAX_MS, MAX_VOLS, HIDDEN_MIN_MS, SWAP_CACHE_MS },
  },
};
