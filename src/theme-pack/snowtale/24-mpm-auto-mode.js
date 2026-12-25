/* SnowFX 5.2 R2 · 24-mpm-auto-mode — AUTO 后端决策（P1-04：18 的旧 autoMode 的替换件）。
 *
 * 旧实现的缺陷（同一批旧样本反复累计慢速次数；两次判断复用同一个 patch 的历史样本；GPU 模式没有新 CPU
 * 样本时继续累计 CPU 慢速次数；一次 CPU 探测被当成永久切换；探测没有滞回）：根因都是「决策直接读一个跨
 * patch 的样本环」。这里把账分开：
 *   样本   noteCpuSample／noteGpuSample 只进当前 patchId 的记录（迟到／陈旧样本按 stale 拒收）与按规模
 *          （点数档 × 子步档 × 质量档）分桶的固定容量窗口；
 *   结论   notePatchEnd 用「它自己这个 patch 的样本」结一次账（cpu-slow／cpu-fast／cpu-mixed／gpu-good／
 *          gpu-soft-bad／gpu-costly／gpu-hard-bad／gpu-mixed／none），滞回计（streak）只随结论走；
 *   决策   decide 只在 patch 激活（生命周期边界）调一次，读结论累计与门槛，绝不在 patch 中途生效。
 *
 * 判据（阈值表见各 ZU_MPM_AM_* 常量）：
 *   交棒   同桶 CPU p90 ≥ 4ms 连续 2 个 patch 结论，且不在失败冷却／最小驻留内、宿主负载不高，且 GPU 划算
 *          （没有 GPU 历史时先按 CPU 慢交棒试运行）。「划算」分两件事（整合修订）：
 *            ① 主线程成本按同口径比：GPU 提交 p95 不高于 CPU 求解 p90（提交才是 GPU 路径占主线程的部分）；
 *            ② 异步结果的端到端延迟（提交＋回读往返 p95）不是成本、是新鲜度约束：超过 E2E_MAX（2 个物理步）的
 *               GPU 结果进不了画面（18 的 fresh() 判陈旧），这种 GPU 没有收益，不交棒。
 *          旧口径「CPU p90 > e2e p95 × 1.5」把 16ms 的回读往返当成 CPU 要省下的时间，等于 CPU 单步要慢到 25ms
 *          才交棒——慢机器 CPU 单步 8ms（每秒吃掉一半主线程）也白放着 GPU 不用。
 *          真机基准（Apple M4 Pro／Chromium 159／Metal）：CPU 64–1024 点 p95 ≤1.6ms——交棒线 4ms 够不着，
 *          AUTO 正确落 cpu-only（15 个 patch 的 GPU dispatch 为 0 是对的，不为「用上 GPU」而改）。
 *   交回   检查点／新鲜占比连续 2 个 patch 不过线（回 CPU＋失败冷却），或单次 takeover／device-lost／
 *          diverged（立即回＋冷却），或 GPU 连续 2 个 patch 不划算（回读太旧／提交比求解慢；回，不冷却），或一个快探测 patch
 *          （探测是几十个 CPU 样本的 p90，一票即回；交回后仍要连续 2 个慢结论才会再交棒）。
 *   探测   GPU 连续 4 个 patch 后安排至多一个 CPU 探测 patch（探测结论落 2–4ms 滞回带则保持原决定；
 *          两次探测至少隔 5 个 patch）；探测只用调用方给的 gpuReady，绝不碰 navigator.gpu。
 *
 * 有界性与确定性：全部状态是固定容量环（每桶每指标 16 样本、单 patch 32 样本、48 桶、理由 8 条）与
 * 小整数计数的复用对象；note*／decide 热路径零分配（分位数用预置 scratch 排序）；不读 DOM、不消耗
 * 随机数、不读墙钟（时钟经 { now } 注入）。 */

/* 阈值（R2 前缀避免与 18 的旧 autoMode 常量重名；旧常量只为旧夹具兼容路径保留）。 */
var ZU_MPM_AM_CPU_Q = 0.9;              /* CPU 耗时结论取 p90（整合修订，沿用 SnowFX 5.2 第三轮审查的判据）：每个 patch 只有几十到
                                          * 一百多个样本，p95 会被激活布点／GC 的三五个尖峰顶起来，两个这样的 patch 就误判成慢机 */
var ZU_MPM_AM_CPU_SLOW_MS = 4;          /* 交棒线：patch 的 CPU p90 ≥ 它才算「慢」 */
var ZU_MPM_AM_CPU_FAST_MS = 2;          /* 交还线：CPU p90 < 它才算「快」；2–4ms 是滞回带（结论中立） */
var ZU_MPM_AM_SWITCH_VOTES = 2;         /* 滞回：连续 2 个 patch 结论同向才换模式 */
var ZU_MPM_AM_FAST_PROBE_VOTES = 1;     /* 快探测一票即交回（整合修订）：一个探测 patch 是几十个 CPU 样本的 p90，统计上已经很稳；
                                          * 交回后仍要连续 2 个慢结论才会再交棒，所以不是「一次探测永久切换」。机器变快后多跑
                                          * 4–8 个 GPU patch 只换来滞后，没有收益 */
var ZU_MPM_AM_PROBE_EVERY = 4;          /* GPU 连续 4 个 patch 后安排至多一个 CPU 探测 patch */
var ZU_MPM_AM_MIN_DWELL_PATCHES = 4;    /* 最小驻留：换模式后至少 4 个 patch… */
var ZU_MPM_AM_MIN_DWELL_MS = 20000;     /* …或 20s（先到者放开；失败型交回不受驻留限制） */
var ZU_MPM_AM_COOLDOWN_MS = 10000;      /* 失败冷却：冷却期内不再交棒 */
var ZU_MPM_AM_FRESH_MIN = 0.5;          /* GPU 回读新鲜占比下限（不过线＝回读迟到） */
var ZU_MPM_AM_CKPT_MIN = 0.5;           /* GPU 检查点有效占比下限（不过线＝接管频发的前兆） */
var ZU_MPM_AM_E2E_MAX_MS = 33.4;        /* 端到端（提交＋回读往返）p95 上限＝新鲜度窗口（2 个物理步 @60Hz）：超出的 GPU 结果进不了画面 */
var ZU_MPM_AM_MIN_GPU_SAMPLES = 4;      /* GPU e2e 样本不足时只按 CPU 慢交棒试运行（否则永远学不到成本） */
var ZU_MPM_AM_HOST_HIGH = 0.85;         /* 宿主负载高于它不交棒（noteHostLoad 缺省未知＝不设限） */
var ZU_MPM_AM_RING = 16;                /* 每桶每指标样本环容量（有界） */
var ZU_MPM_AM_PATCH_RING = 32;          /* 单 patch 样本环容量（一个 patch 至多 ~132 物理步，封顶 32） */
var ZU_MPM_AM_BUCKETS = 48;             /* 桶＝点数档 4 × 子步档 3 × 质量档 4 */
var ZU_MPM_AM_REASONS = 8;              /* 最近决策理由条数（有界） */

function zuMpmCreateAutoMode(opts) {
  var now = opts && typeof opts.now === "function" ? opts.now : function () {
    return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  };
  /* 模式与结论累计（全部复用变量，无对象增长）。 */
  var preferred = "cpu-only", active = "cpu-only", probeMode = null, lastStable = null, pending = null;
  var slowStreak = 0, fastProbeStreak = 0, softBadStreak = 0, costlyStreak = 0, hardBadStreak = 0;
  var gpuStreak = 0, sinceProbe = ZU_MPM_AM_PROBE_EVERY, patchCount = 0, switchPatchNo = 0, switchAtMs = -1e15, probes = 0;   /* probes＝安排过的 CPU 探测 patch 数（诊断） */
  var cooldownUntil = -1, hostLoad = 0, hostKnown = false;
  var staleSamples = 0, totalCpu = 0, totalGpu = 0, lastKind = "none", lastBucket = 0;
  /* 按规模分桶的样本窗口（点数档 × 子步档 × 质量档；CPU 毫秒与 GPU 提交／回读／端到端各一个固定环）。 */
  var cpuBuf = new Float32Array(ZU_MPM_AM_BUCKETS * ZU_MPM_AM_RING);
  var gpuSubBuf = new Float32Array(ZU_MPM_AM_BUCKETS * ZU_MPM_AM_RING);
  var gpuRbBuf = new Float32Array(ZU_MPM_AM_BUCKETS * ZU_MPM_AM_RING);
  var gpuE2eBuf = new Float32Array(ZU_MPM_AM_BUCKETS * ZU_MPM_AM_RING);
  var cpuHead = new Int16Array(ZU_MPM_AM_BUCKETS), cpuCnt = new Int16Array(ZU_MPM_AM_BUCKETS);
  var gpuSubHead = new Int16Array(ZU_MPM_AM_BUCKETS), gpuSubCnt = new Int16Array(ZU_MPM_AM_BUCKETS);
  var gpuRbHead = new Int16Array(ZU_MPM_AM_BUCKETS), gpuRbCnt = new Int16Array(ZU_MPM_AM_BUCKETS);
  var gpuE2eHead = new Int16Array(ZU_MPM_AM_BUCKETS), gpuE2eCnt = new Int16Array(ZU_MPM_AM_BUCKETS);
  var scratch = new Float32Array(ZU_MPM_AM_PATCH_RING);   /* 分位数工作区（复用，热路径零分配） */
  /* 当前 patch 的样本记录（单份复用；样本只服务它自己 patch 的结论）。 */
  var rec = { id: 0, on: false, mode: "cpu-only", probe: false, bucket: 0,
    cpuBuf: new Float32Array(ZU_MPM_AM_PATCH_RING), cpuI: 0, cpuN: 0,
    subBuf: new Float32Array(ZU_MPM_AM_PATCH_RING), subI: 0, subN: 0,
    rbBuf: new Float32Array(ZU_MPM_AM_PATCH_RING), rbI: 0, rbN: 0,
    e2eBuf: new Float32Array(ZU_MPM_AM_PATCH_RING), e2eI: 0, e2eN: 0,
    freshOk: 0, freshKnown: 0, ckptOk: 0, ckptKnown: 0 };
  var reasons = new Array(ZU_MPM_AM_REASONS), reasonsI = 0, reasonsN = 0;

  function pushReason(why) {
    reasons[reasonsI] = why;
    reasonsI = (reasonsI + 1) % ZU_MPM_AM_REASONS;
    if (reasonsN < ZU_MPM_AM_REASONS) reasonsN++;
  }
  /* 环写入／分位数（最近秩，与 18 的 ringQuantile 同口径）。subarray 是视图、TypedArray.sort 原地数值序。 */
  function ringAdd(buf, head, cnt, b, v) {
    var base = b * ZU_MPM_AM_RING;
    buf[base + head[b]] = v;
    head[b] = (head[b] + 1) % ZU_MPM_AM_RING;
    if (cnt[b] < ZU_MPM_AM_RING) cnt[b]++;
  }
  function ringQuant(buf, cnt, b, q) {
    var n = cnt[b], i;
    if (!n) return 0;
    var base = b * ZU_MPM_AM_RING;
    for (i = 0; i < n; i++) scratch[i] = buf[base + i];
    var a = scratch.subarray(0, n).sort();
    return a[Math.min(n - 1, Math.max(0, Math.ceil(n * q) - 1))];
  }
  function recAdd(field, headField, nField, v) {
    rec[field][rec[headField]] = v;
    rec[headField] = (rec[headField] + 1) % ZU_MPM_AM_PATCH_RING;
    if (rec[nField] < ZU_MPM_AM_PATCH_RING) rec[nField]++;
  }
  function recQuant(field, nField, q) {
    var n = rec[nField], i;
    if (!n) return 0;
    var buf = rec[field];
    for (i = 0; i < n; i++) scratch[i] = buf[i];
    var a = scratch.subarray(0, n).sort();
    return a[Math.min(n - 1, Math.max(0, Math.ceil(n * q) - 1))];
  }
  /* 规模分桶：点数 ≤256／≤512／≤1024／更大，子步 ≤4／≤8／更大，质量档钳到 0–3。 */
  function bucketOf(points, substeps, massTier) {
    var p = points >= 0 ? (points <= 256 ? 0 : points <= 512 ? 1 : points <= 1024 ? 2 : 3) : 0;
    var s = substeps >= 1 ? (substeps <= 4 ? 0 : substeps <= 8 ? 1 : 2) : 0;
    var m = massTier | 0;
    if (m < 0) m = 0; else if (m > 3) m = 3;
    return (p * 3 + s) * 4 + m;
  }
  function startRec(id, mode, probe) {
    rec.id = id === undefined || id === null ? 0 : id;
    rec.on = true; rec.mode = mode; rec.probe = !!probe; rec.bucket = lastBucket;
    rec.cpuI = 0; rec.cpuN = 0; rec.subI = 0; rec.subN = 0; rec.rbI = 0; rec.rbN = 0; rec.e2eI = 0; rec.e2eN = 0;
    rec.freshOk = 0; rec.freshKnown = 0; rec.ckptOk = 0; rec.ckptKnown = 0;
  }
  function dwellOpen() {
    return patchCount - switchPatchNo >= ZU_MPM_AM_MIN_DWELL_PATCHES || now() - switchAtMs >= ZU_MPM_AM_MIN_DWELL_MS;
  }
  function hostOpen() { return !(hostKnown && hostLoad > ZU_MPM_AM_HOST_HIGH); }
  function switchTo(mode, why) {
    lastStable = preferred;
    preferred = mode;
    pending = null;
    slowStreak = 0; fastProbeStreak = 0; softBadStreak = 0; costlyStreak = 0; hardBadStreak = 0;
    gpuStreak = 0;
    switchPatchNo = patchCount; switchAtMs = now();
    pushReason(why);
  }
  function recomputePending() {
    var p = null;
    if (preferred === "cpu-only") {
      if (slowStreak >= 1 && slowStreak < ZU_MPM_AM_SWITCH_VOTES) p = "gpu-primary";
    } else if ((softBadStreak >= 1 && softBadStreak < ZU_MPM_AM_SWITCH_VOTES) ||
        (costlyStreak >= 1 && costlyStreak < ZU_MPM_AM_SWITCH_VOTES)) {
      p = "cpu-only";
    }
    pending = p;
  }

  /* patch 激活时的唯一决策点。gpuReady=false 恒 cpu-only；只读标志，绝不创建设备。 */
  function decide(input) {
    var ready = !!(input && input.gpuReady);
    lastBucket = bucketOf(input && input.pointCount, input && input.substeps, input && input.massTier);
    var id = input ? input.patchId : undefined;
    if (!ready) {
      active = "cpu-only"; probeMode = null;
      startRec(id, "cpu-only", false);
      pushReason("gpu-unavailable");
      return "cpu-only";
    }
    /* 先结上一段：失败／成本／探测驱动的交回（失败型不受最小驻留限制——带着坏 GPU 多跑 patch 才是伤害）。 */
    if (preferred === "gpu-primary") {
      var back = null, hard = false;
      if (hardBadStreak > 0) { back = "to-cpu:gpu-failed"; hard = true; }
      else if (softBadStreak >= ZU_MPM_AM_SWITCH_VOTES) { back = "to-cpu:gpu-quality"; hard = true; }
      else if (costlyStreak >= ZU_MPM_AM_SWITCH_VOTES) back = "to-cpu:gpu-costly";
      else if (fastProbeStreak >= ZU_MPM_AM_FAST_PROBE_VOTES) back = "to-cpu:cpu-fast";
      if (back && (hard || dwellOpen())) {
        switchTo("cpu-only", back);
        if (hard) cooldownUntil = now() + ZU_MPM_AM_COOLDOWN_MS;   /* 失败冷却：期内不再交棒 */
      } else if (back) {
        pushReason("dwell-hold");
      }
    }
    if (now() < cooldownUntil) {
      active = "cpu-only"; probeMode = null;
      startRec(id, "cpu-only", false);
      pushReason("cooldown");
      return "cpu-only";
    }
    if (preferred === "gpu-primary") {
      /* 有限探测：GPU 连跑 ZU_MPM_AM_PROBE_EVERY 个 patch 后，安排至多一个 CPU 探测 patch；两次探测至少隔
       * 同样多的 patch。探测样本用于「CPU 现在快不快」的交回判断。 */
      if (gpuStreak >= ZU_MPM_AM_PROBE_EVERY && sinceProbe >= ZU_MPM_AM_PROBE_EVERY && hostOpen()) {
        gpuStreak = 0; sinceProbe = 0; probes++;
        active = "cpu-only"; probeMode = "cpu-only";
        startRec(id, "cpu-only", true);
        pushReason("probe-scheduled");
        return "cpu-only";
      }
      active = "gpu-primary"; probeMode = null;
      gpuStreak++;
      startRec(id, "gpu-primary", false);
      return "gpu-primary";
    }
    /* 交棒评估：连续慢结论＋驻留/负载放行＋端到端划算。 */
    if (slowStreak >= ZU_MPM_AM_SWITCH_VOTES && dwellOpen() && hostOpen()) {
      var cpuP = ringQuant(cpuBuf, cpuCnt, lastBucket, ZU_MPM_AM_CPU_Q);
      var e2eP = ringQuant(gpuE2eBuf, gpuE2eCnt, lastBucket, 0.95), subP = ringQuant(gpuSubBuf, gpuSubCnt, lastBucket, 0.95);
      if (gpuE2eCnt[lastBucket] < ZU_MPM_AM_MIN_GPU_SAMPLES || (e2eP <= ZU_MPM_AM_E2E_MAX_MS && subP <= cpuP)) {
        switchTo("gpu-primary", "to-gpu:cpu-slow");
        active = "gpu-primary"; probeMode = null;
        gpuStreak++;
        startRec(id, "gpu-primary", false);
        return "gpu-primary";   /* 本 patch 即按新模式跑（切换只在 patch 边界发生一次） */
      }
      pushReason("gpu-not-worthwhile");   /* CPU 仍慢但回读太旧（进不了画面）或提交比求解还慢：保持 CPU，样本更新后再试 */
    }
    active = "cpu-only"; probeMode = null;
    startRec(id, "cpu-only", false);
    return "cpu-only";
  }

  function noteCpuSample(s) {
    if (!s || !rec.on || s.patchId !== rec.id) { staleSamples++; return; }
    var ms = Number(s.ms);
    if (!(ms >= 0) || ms === Infinity) { staleSamples++; return; }
    var b = bucketOf(s.points, s.substeps, s.massTier);
    ringAdd(cpuBuf, cpuHead, cpuCnt, b, ms);
    recAdd("cpuBuf", "cpuI", "cpuN", ms);
    totalCpu++;
  }

  function noteGpuSample(s) {
    if (!s || !rec.on || s.patchId !== rec.id) { staleSamples++; return; }
    var sub = Number(s.submitMs), rb = Number(s.readbackMs);
    if (!(sub >= 0) || sub === Infinity || !(rb >= 0) || rb === Infinity) { staleSamples++; return; }
    var b = bucketOf(s.points, s.substeps, s.massTier), e2e = sub + rb;
    ringAdd(gpuSubBuf, gpuSubHead, gpuSubCnt, b, sub);
    ringAdd(gpuRbBuf, gpuRbHead, gpuRbCnt, b, rb);
    ringAdd(gpuE2eBuf, gpuE2eHead, gpuE2eCnt, b, e2e);
    recAdd("subBuf", "subI", "subN", sub);
    recAdd("rbBuf", "rbI", "rbN", rb);
    recAdd("e2eBuf", "e2eI", "e2eN", e2e);
    if (s.fresh === true || s.fresh === false) { rec.freshKnown++; if (s.fresh) rec.freshOk++; }
    if (s.checkpointOk === true || s.checkpointOk === false) { rec.ckptKnown++; if (s.checkpointOk) rec.ckptOk++; }
    totalGpu++;
  }

  /* patch 结束：用它自己的样本产出一个结论并结一次账（这是样本进决策的唯一通道）。 */
  function notePatchEnd(e) {
    if (!e || !rec.on || e.patchId !== rec.id) { staleSamples++; return; }
    patchCount++;
    var kind;
    if (e.mode === "gpu-primary") {
      if (e.outcome === "takeover" || e.outcome === "device-lost" || e.outcome === "diverged") kind = "gpu-hard-bad";
      else if (rec.rbN === 0) kind = "gpu-soft-bad";   /* GPU 主求解整 patch 没有一份回读＝停摆 */
      else if (rec.freshKnown > 0 && rec.freshOk / rec.freshKnown < ZU_MPM_AM_FRESH_MIN) kind = "gpu-soft-bad";
      else if (rec.ckptKnown > 0 && rec.ckptOk / rec.ckptKnown < ZU_MPM_AM_CKPT_MIN) kind = "gpu-soft-bad";
      else {
        var e2e = recQuant("e2eBuf", "e2eN", 0.95), sub = recQuant("subBuf", "subN", 0.95), cpuP = ringQuant(cpuBuf, cpuCnt, rec.bucket, ZU_MPM_AM_CPU_Q);
        /* 不划算：回读往返超过新鲜度窗口（结果进不了画面），或 GPU 提交比 CPU 求解还慢（GPU 模式没有新 CPU 样本，
         * 对照同桶窗口里的 CPU 历史 p90）。 */
        if (rec.e2eN >= ZU_MPM_AM_MIN_GPU_SAMPLES && (e2e > ZU_MPM_AM_E2E_MAX_MS || (cpuP > 0 && sub > cpuP))) kind = "gpu-costly";
        else kind = e.outcome === "drained" ? "gpu-good" : "gpu-mixed";
      }
    } else if (rec.cpuN === 0) {
      kind = "none";   /* 没跑求解的 CPU patch（例如纯等待）不下结论 */
    } else {
      var p = recQuant("cpuBuf", "cpuN", ZU_MPM_AM_CPU_Q);
      kind = p >= ZU_MPM_AM_CPU_SLOW_MS ? "cpu-slow" : p < ZU_MPM_AM_CPU_FAST_MS ? "cpu-fast" : "cpu-mixed";
    }
    lastKind = kind;
    /* 结论累计（滞回计）。GPU 期间的 CPU 探测结论只动 fastProbeStreak——GPU 模式没有新 CPU 全量求解，
     * 绝不从探测之外的任何来源累计 CPU 慢速次数。 */
    if (kind === "cpu-slow") {
      if (preferred === "cpu-only") slowStreak++; else fastProbeStreak = 0;
    } else if (kind === "cpu-fast") {
      slowStreak = 0;
      if (preferred === "gpu-primary") fastProbeStreak++;
    } else if (kind === "cpu-mixed") {
      slowStreak = 0;   /* 滞回带（2–4ms）：中立，交棒与交回的计都清 */
      if (preferred === "gpu-primary") fastProbeStreak = 0;
    } else if (kind === "gpu-good") {
      softBadStreak = 0; costlyStreak = 0;
    } else if (kind === "gpu-soft-bad") {
      softBadStreak++; costlyStreak = 0;
    } else if (kind === "gpu-costly") {
      costlyStreak++; softBadStreak = 0;
    } else if (kind === "gpu-hard-bad") {
      hardBadStreak = 1;   /* 单次硬失败即决策依据（decide 消费后清） */
    }
    recomputePending();
    rec.on = false;
    probeMode = null;   /* patch 边界：探测态只属于被安排的那一个 patch */
    sinceProbe++;
  }

  /* 宿主负载（可选信号）：未知时不设限；已知且高时不交棒也不安排探测。 */
  function noteHostLoad(load01) {
    var v = Number(load01);
    if (!(v >= 0) || v > 1) return;
    hostLoad = v; hostKnown = true;
  }

  /* 设备丢失：立即交回 CPU＋失败冷却（不等问题 patch 结束）。 */
  function onDeviceLost() {
    if (preferred === "gpu-primary") switchTo("cpu-only", "to-cpu:device-lost");
    cooldownUntil = now() + ZU_MPM_AM_COOLDOWN_MS;
    hardBadStreak = 0;
    pushReason("device-lost");
  }

  function reset() {
    preferred = "cpu-only"; active = "cpu-only"; probeMode = null; lastStable = null; pending = null;
    slowStreak = 0; fastProbeStreak = 0; softBadStreak = 0; costlyStreak = 0; hardBadStreak = 0;
    gpuStreak = 0; sinceProbe = ZU_MPM_AM_PROBE_EVERY; patchCount = 0; switchPatchNo = 0; switchAtMs = -1e15;
    cooldownUntil = -1; hostLoad = 0; hostKnown = false;
    staleSamples = 0; totalCpu = 0; totalGpu = 0; lastKind = "none";
    cpuCnt.fill(0); gpuSubCnt.fill(0); gpuRbCnt.fill(0); gpuE2eCnt.fill(0);
    cpuHead.fill(0); gpuSubHead.fill(0); gpuRbHead.fill(0); gpuE2eHead.fill(0);
    reasonsN = 0; reasonsI = 0;
    startRec(undefined, "cpu-only", false);
  }

  /* 诊断快照（低频；这里才分配）。 */
  function sampleWindow() {
    var out = [], b;
    for (b = 0; b < ZU_MPM_AM_BUCKETS; b++) {
      if (!cpuCnt[b] && !gpuSubCnt[b] && !gpuRbCnt[b] && !gpuE2eCnt[b]) continue;
      out.push({ pointsTier: (b / 12) | 0, substepsTier: ((b / 4) | 0) % 3, massTier: b % 4,
        cpuN: cpuCnt[b], cpuP50: ringQuant(cpuBuf, cpuCnt, b, 0.5), cpuP90: ringQuant(cpuBuf, cpuCnt, b, 0.9), cpuP95: ringQuant(cpuBuf, cpuCnt, b, 0.95),
        gpuSubmitN: gpuSubCnt[b], gpuSubmitP95: ringQuant(gpuSubBuf, gpuSubCnt, b, 0.95),
        gpuReadbackN: gpuRbCnt[b], gpuReadbackP95: ringQuant(gpuRbBuf, gpuRbCnt, b, 0.95),
        gpuE2eN: gpuE2eCnt[b], gpuE2eP95: ringQuant(gpuE2eBuf, gpuE2eCnt, b, 0.95) });
    }
    return { buckets: out, cpuSamples: totalCpu, gpuSamples: totalGpu };
  }
  function status() {
    var rs = [], i;
    for (i = 0; i < reasonsN; i++) rs.push(reasons[(reasonsI - reasonsN + i + ZU_MPM_AM_REASONS * 2) % ZU_MPM_AM_REASONS]);
    return {
      probes: probes, preferredMode: preferred, activeMode: active, probeMode: probeMode, lastStableMode: lastStable,
      pendingMode: pending, cooldownRemainingMs: Math.max(0, cooldownUntil - now()),
      hostLoad: hostKnown ? hostLoad : null, patchCount: patchCount, staleSamples: staleSamples,
      lastConclusion: lastKind, gpuStreak: gpuStreak,
      streaks: { slow: slowStreak, fastProbe: fastProbeStreak, gpuSoftBad: softBadStreak, gpuCostly: costlyStreak, gpuHardBad: hardBadStreak },
      sampleWindow: sampleWindow(), reasons: rs
    };
  }

  return { decide: decide, noteCpuSample: noteCpuSample, noteGpuSample: noteGpuSample, notePatchEnd: notePatchEnd,
    noteHostLoad: noteHostLoad, onDeviceLost: onDeviceLost, reset: reset, status: status };
}
