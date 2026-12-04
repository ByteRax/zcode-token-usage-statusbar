/* src/overlay/05-resmon-store.js —— 资源中心共享 store：V2 帧校验入库、15 分钟历史 ring、渲染端本地样本、视图模型、事件时间线（specs/resource-center-interfaces.md §B.4） */
  /* ---------- 资源中心共享 store（进程级）：主进程 V2 帧与渲染端本地样本的唯一落点。
   * 顶层只声明 var 与 function；跨模块调用（zuRcCfg / zuRcSevSmoothed / sysVolPick…）都在函数体内。
   * 帧在校验前按不可信输入处理：版本、代际序号、注册键、有限数逐一过门；旧主进程只推 V1 帧时
   * V2 数据保持「未知」并给出「需完全重启」的原因，不拿 V1 字段冒充 V2。 */
  var zuRcSData = null;          // { at, gen, seq, caps, s }：最近一帧 V2 载荷（含合并进来的本地样本）
  var zuRcSLocal = {};           // 渲染端本地样本（观测模块发布），跨主进程帧保留
  var zuRcSHist = {};            // key → [{ t, v }]（按 sampledAt 升序、15 分钟有界）
  var zuRcSHistSig = {};         // temperature:system 趋势签名（source|primaryKind），变化即切段清 ring（§10）
  var zuRcSListeners = [];
  var zuRcSEvents = [];          // 性能事件时间线（有界，旧→新）
  var zuRcSEvDropped = 0;        // 事件环溢出丢弃条数（2026-12-04）：累计只增，dispose 清零；日志状态行「事件环丢弃 N」
  var zuRcSHasV2 = false;
  var zuRcSPerfCache = null, zuRcSPerfAt = 0;
  var zuRcSDiag = { drop: 0, bad: 0, big: 0 };
  var ZU_RC_HIST_MS = 15 * 60 * 1000, ZU_RC_HIST_MAX = 512, ZU_RC_EVENT_MAX = 200;
  var ZU_RC_FRAME_HARD = 262144;
  var ZU_RC_STATES = ["loading", "ok", "error", "unavailable", "notApplicable"];

  /* 单样本校验与清洗：返回净化后的副本，非法返回 null。数值非有限一律 null（有效 0 必须保留）。 */
  function zuRcSCleanNum(v) { return typeof v === "number" && isFinite(v) ? v : null; }
  function zuRcSCleanObj(o, depth) {
    var out = {}, n = 0, k, v;
    for (k in o) {
      if (!Object.prototype.hasOwnProperty.call(o, k) || ++n > 64) continue;
      v = o[k];
      if (v === null || typeof v === "boolean") out[k] = v;
      else if (typeof v === "number") out[k] = zuRcSCleanNum(v);
      else if (typeof v === "string") out[k] = v.slice(0, 128);
      else if (Array.isArray(v)) out[k] = v.slice(0, 64).map(zuRcSCleanLeaf);
      else if (typeof v === "object" && (depth || 0) < 3) out[k] = zuRcSCleanObj(v, (depth || 0) + 1);
    }
    return out;
  }
  function zuRcSCleanLeaf(v) {
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number") return zuRcSCleanNum(v);
    if (typeof v === "string") return v.slice(0, 128);
    if (v && typeof v === "object") return zuRcSCleanObj(v, 3);
    return null;
  }
  function zuRcSValid(key, x) {
    var i = String(key).indexOf(":");
    if (i <= 0 || !zuRcMetricDef(key.slice(0, i))) return null;
    if (["system", "electron", "plugin"].indexOf(key.slice(i + 1)) < 0) return null;
    if (!x || typeof x !== "object" || ZU_RC_STATES.indexOf(x.state) < 0) return null;
    if (typeof x.sampledAt !== "number" || !isFinite(x.sampledAt)) return null;
    var out = { state: x.state, sampledAt: x.sampledAt };
    if (typeof x.sampleIntervalMs === "number" && isFinite(x.sampleIntervalMs) && x.sampleIntervalMs > 0) out.sampleIntervalMs = x.sampleIntervalMs;
    if (typeof x.unit === "string") out.unit = x.unit.slice(0, 24);
    if (x.quality === "partial" || x.quality === "estimated") out.quality = x.quality;
    if (x.value !== undefined) out.value = zuRcSCleanNum(x.value);
    if (x.values && typeof x.values === "object") out.values = zuRcSCleanObj(x.values, 0);
    if (typeof x.reason === "string") out.reason = x.reason.slice(0, 40);
    if (typeof x.coverage === "string") out.coverage = x.coverage.slice(0, 40);
    if (typeof x.source === "string") out.source = x.source.slice(0, 48);
    if (x.detail && typeof x.detail === "object") out.detail = zuRcSCleanObj(x.detail, 0);
    return out;
  }
  function zuRcSTouch(frame) {
    if (typeof FATAL === "undefined" || !FATAL) return;
    var d = FATAL.rcV2 || (FATAL.rcV2 = { t: 0, gen: 0, seq: 0, drop: 0, bad: 0, big: 0 });
    d.t = Date.now();
    d.drop = zuRcSDiag.drop;
    d.bad = zuRcSDiag.bad;
    d.big = zuRcSDiag.big;
    if (frame && frame.v2) { d.gen = frame.v2.gen; d.seq = frame.v2.seq; }
  }
  /* 帧体积硬上限（256KB，specs §4.4）：主进程已按软上限打包，这里是渲染端的最后一道门。
   * 量法（2026-11-30 空载治理）= 轻量结构估算先行（逐帧 JSON.stringify 是纯税）：字符串与键按 6×长度
   * 计入转义上界（键 +8 计引号冒号逗号）、数值按 26、布尔/null/容器按字面上界——估算恒 ≥ 序列化长度。
   * 估算未超软上限（硬限一半）直接放行；估算超软上限、走到深度上限（深层内容未计入，不能放行）、
   * 或估算途中结构畸形（循环引用 / bigint 等让 JSON.stringify 抛错的成员）才走精确路径：超限或
   * 序列化失败一律丢弃。接受 / 丢弃判定与「一次 JSON 序列化长度」逐帧等价。 */
  var ZU_RC_FRAME_SOFT = ZU_RC_FRAME_HARD / 2, ZU_RC_FRAME_DEPTH = 6;
  function zuRcSFrameBig(v2) {
    var est = 0, deep = false;
    function walk(o, depth, stack) {
      for (var k in o) {
        if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
        est += k.length * 6 + 8;
        var v = o[k];
        if (v === null) est += 4;
        else if (typeof v === "number") est += 26;
        else if (typeof v === "boolean") est += 5;
        else if (typeof v === "string") est += v.length * 6 + 3;
        else if (typeof v === "object") {
          est += 2;
          /* 循环引用与 JSON.stringify 同判：祖先在栈上即抛，按「序列化失败」丢弃 */
          if (stack.indexOf(v) >= 0) throw 0;
          if (depth < ZU_RC_FRAME_DEPTH) { stack.push(v); walk(v, depth + 1, stack); stack.pop(); }
          else deep = true;   // 深层内容未计入估算：不能凭不完整的上界放行，转精确复核
        }
        else if (typeof v === "bigint") throw 0;   // bigint 不可 JSON 序列化：与循环引用同判丢弃
        else est += 8;   // function / symbol 等 JSON 跳过的成员照记上界
        if (est > ZU_RC_FRAME_SOFT) return;
      }
    }
    try { walk(v2, 0, [v2]); } catch (e) { return true; }
    if (!deep && est <= ZU_RC_FRAME_SOFT) return false;
    var n = -1;
    try { n = JSON.stringify(v2).length; } catch (e) { return true; }
    return n < 0 || n > ZU_RC_FRAME_HARD;
  }
  /* 帧入口（由门面 zuRcOnFrame 调用）：V1-only 帧不动 V2 数据；同代际 seq 必须递增。
   * gen 回退视为采样器重启（sysmon-client 是热换模块，重载后代际从头数）：整帧接受，并以它为新的 seq 基线；
   * gen / seq 缺失或非有限数按坏帧丢弃（specs §4.4）。 */
  function zuRcStoreOnFrame(frame) {
    var v2 = frame && frame.v2;
    if (!v2 || typeof v2 !== "object") return;
    if (v2.v !== 2 || !v2.s || typeof v2.s !== "object") { zuRcSDiag.bad++; zuRcSTouch(frame); return; }
    if (typeof v2.gen !== "number" || !isFinite(v2.gen) || typeof v2.seq !== "number" || !isFinite(v2.seq)) { zuRcSDiag.bad++; zuRcSTouch(frame); return; }
    if (zuRcSFrameBig(v2)) { zuRcSDiag.big++; zuRcSTouch(frame); return; }
    if (zuRcSData && v2.gen === zuRcSData.gen && !(v2.seq > zuRcSData.seq)) { zuRcSDiag.drop++; zuRcSTouch(frame); return; }
    var s = {}, k, x, n = 0;
    for (k in v2.s) {
      if (!Object.prototype.hasOwnProperty.call(v2.s, k) || ++n > 64) continue;
      x = zuRcSValid(k, v2.s[k]);
      if (x) s[k] = x;
    }
    for (k in zuRcSLocal) if (!s[k]) s[k] = zuRcSLocal[k];
    var now = Date.now();
    zuRcSData = { at: typeof frame.ts === "number" && isFinite(frame.ts) ? frame.ts : now, gen: v2.gen, seq: v2.seq,
      caps: v2.caps && typeof v2.caps === "object" ? v2.caps : {}, s: s };
    zuRcSHasV2 = true;
    zuRcSHistIngest(s, frame, now);
    zuRcSTouch(frame);
    zuRcStoreNotify("frame");
  }
  /* 渲染端本地发布（观测模块）：同一套校验；跨主进程帧保留 */
  function zuRcStorePublish(key, sample) {
    var x = zuRcSValid(key, sample);
    if (!x) return false;
    zuRcSLocal[key] = x;
    if (zuRcSData) zuRcSData.s[key] = x;
    zuRcSHistIngest({}, null, Date.now(), key, x);
    zuRcStoreNotify("local");
    return true;
  }
  /* 历史 ring：只在开启时写；按实际 sampledAt 一点一位、乱序不插、15 分钟与点数双上限；掉样自然成缺口 */
  function zuRcSHistValue(key, sample) {
    var id = key.slice(0, key.indexOf(":")), vals = sample.values || {};
    if (id === "uptime") return null;   // 单调递增，无趋势意义
    if (id === "network") return zuRcSCleanNum(vals.rx);
    if (id === "diskIo") return zuRcSCleanNum(vals.read);
    if (key === "memory:system") return zuRcSCleanNum(vals.pct);
    return zuRcSCleanNum(sample.value);
  }
  function zuRcSHistPush(key, t, v, now) {
    if (typeof t !== "number" || typeof v !== "number") return;
    var arr = zuRcSHist[key] || (zuRcSHist[key] = []);
    var last = arr[arr.length - 1];
    if (last && last.t === t) { last.v = v; return; }
    if (last && t < last.t) return;
    arr.push({ t: t, v: v });
    var minT = now - ZU_RC_HIST_MS;
    while (arr.length && (arr[0].t < minT || arr.length > ZU_RC_HIST_MAX)) arr.shift();
  }
  /* 温度趋势签名：source|primaryKind 变化（或卸载/换源）即清空 ring 再压点，不把不同来源/设备连成一线（§10） */
  function zuRcSHistTempGuard(key, sample) {
    if (key !== "temperature:system") return;
    if (!sample || sample.state !== "ok") {
      if (sample && (sample.source === "none" || sample.reason === "fastfetch-not-installed" || sample.reason === "integrity-failed")) {
        delete zuRcSHist[key];
        delete zuRcSHistSig[key];
      }
      return;
    }
    var vals = sample.values && typeof sample.values === "object" ? sample.values : null;
    var sig = String(sample.source || "") + "|" + String((vals && vals.primaryKind) || "");
    if (zuRcSHistSig[key] !== undefined && zuRcSHistSig[key] !== sig) zuRcSHist[key] = [];
    zuRcSHistSig[key] = sig;
  }
  function zuRcSHistIngest(s, frame, now, onlyKey, onlySample) {
    var cfg = zuRcCfg();
    if (!cfg || !cfg.history) return;
    var k, x;
    if (onlyKey) {
      x = onlySample;
      zuRcSHistTempGuard(onlyKey, x);
      if (x && x.state === "ok") zuRcSHistPush(onlyKey, x.sampledAt, zuRcSHistValue(onlyKey, x), now);
      return;
    }
    for (k in s) {
      if (!Object.prototype.hasOwnProperty.call(s, k)) continue;
      x = s[k];
      if (k === "temperature:system") zuRcSHistTempGuard(k, x);
      if (!x || x.state !== "ok") continue;
      if (k === "storage:system") {
        /* 系统存储的主值来自 V1 frame.disk 的主卷（项目卷优先）；按窗裁剪前先记全局主卷 */
        var disk = frame && frame.disk;
        var vol = disk && disk.state === "ok" && Array.isArray(disk.vols) && typeof sysVolPick === "function" ? sysVolPick(disk.vols) : null;
        if (vol && vol.total > 0) zuRcSHistPush(k, x.sampledAt, Math.min(100, Math.max(0, vol.used / vol.total * 100)), now);
        continue;
      }
      zuRcSHistPush(k, x.sampledAt, zuRcSHistValue(k, x), now);
    }
  }
  function zuRcStoreHistory(id, scope) {
    var arr = zuRcSHist[id + ":" + scope];
    return arr ? arr.slice() : [];
  }
  function zuRcStoreGet() { return zuRcSData; }
  function zuRcStoreSample(id, scope) {
    var key = id + ":" + scope;
    return (zuRcSData && zuRcSData.s[key]) || zuRcSLocal[key] || null;   // 本地样本在首帧主进程数据之前也可读
  }
  function zuRcStoreHasV2() { return zuRcSHasV2; }
  function zuRcStoreV1Frame() { return typeof sysFrame !== "undefined" ? sysFrame : null; }
  /* 性能快照 1 秒缓存：多个消费者（Tooltip / 报告 / 设置）同拍只算一次 */
  function zuRcStorePerf() {
    if (typeof zuPerfSnapshot !== "function") return null;
    var now = Date.now();
    if (!zuRcSPerfCache || now - zuRcSPerfAt > 1000) {
      try { zuRcSPerfCache = zuPerfSnapshot(); } catch (e) { zuRcSPerfCache = null; }
      zuRcSPerfAt = now;
    }
    return zuRcSPerfCache;
  }
  function zuRcStoreEventPush(rec) {
    if (!rec || typeof rec !== "object" || typeof rec.t !== "number" || !isFinite(rec.t) || typeof rec.k !== "string") return;
    zuRcSEvents.push(zuRcSCleanObj(rec, 0));
    while (zuRcSEvents.length > ZU_RC_EVENT_MAX) { zuRcSEvents.shift(); zuRcSEvDropped++; }
  }
  function zuRcStoreEvents() { return zuRcSEvents.slice(); }
  function zuRcStoreEventDropped() { return zuRcSEvDropped; }   // 环溢出丢弃（只读）；与转发失败丢弃、主进程丢弃是三种口径，不混用
  function zuRcStoreSubscribe(fn) {
    if (typeof fn === "function" && zuRcSListeners.indexOf(fn) < 0) zuRcSListeners.push(fn);
  }
  function zuRcStoreUnsubscribe(fn) {
    var i = zuRcSListeners.indexOf(fn);
    if (i >= 0) zuRcSListeners.splice(i, 1);
  }
  function zuRcStoreNotify(kind) {
    var list = zuRcSListeners.slice(), i;
    for (i = 0; i < list.length; i++) {
      try { list[i](kind); } catch (e) { if (typeof FATAL !== "undefined" && FATAL) FATAL.rcListenerErr = String((e && e.message) || e); }
    }
  }
  function zuRcStoreDispose() {
    zuRcSData = null;
    zuRcSLocal = {};
    zuRcSHist = {};
    zuRcSHistSig = {};
    zuRcSListeners = [];
    zuRcSEvents = [];
    zuRcSEvDropped = 0;
    zuRcSPerfCache = null;
    zuRcSHasV2 = false;
    zuRcSevReset();
  }

  /* ---------- 视图模型：皮肤与 Tooltip 只消费它。派生态（stale / disabled / unknown / loading）在这里判定 ---------- */
  function zuRcStoreView(id, scope, ctx) {
    ctx = ctx || {};
    var cfg = ctx.cfg || zuRcCfg(), now = ctx.now || Date.now();
    function t(zh, en) { return typeof L === "function" ? L(zh, en) : zh; }
    var def = zuRcMetricDef(id), sd = zuRcScopeDef(scope);
    var out = { id: id, scope: scope, state: "unknown", text: "—", full: "—", sub: null, cls: "dim", sev: "normal",
      pct: null, est: false, partial: false, stale: false, ageSec: null, reason: null, reasonText: null, title: "" };
    function finish() {
      var name = def ? t(def.zh, def.en) : id;   /* 指标名跟随界面语言（此前恒取中文；2026-11-30 审查） */
      out.title = name + " · " + t(sd.zh, sd.en || sd.zh) + ": " + (out.full || out.text) + (out.sub ? " / " + out.sub : "") +
        (out.partial ? " · " + t("部分覆盖", "partial coverage") : "") +
        (id === "gpu" && scope !== "system" && out.state === "ok" ? " · " + t("GPU 时间占比", "GPU time share") : "") +   // 进程树的 GPU 时间 ÷ 全部进程 × 设备利用率
        (out.state !== "ok" && out.reasonText ? "（" + out.reasonText + "）" : "");
      if (out.est && out.state === "ok") { out.text = "≈" + out.text; out.full = "≈" + out.full; }
      return out;
    }
    function sampleText(sample) {
      var v = sample.value, vals = sample.values || {};
      if (id === "cpu") {
        out.text = out.full = typeof v === "number" ? Math.round(v) + "%" : "—";
        if (typeof vals.cores === "number") out.sub = vals.cores + t(" 核", " cores");
      } else if (id === "memory") {
        if (scope === "system") {
          out.text = out.full = typeof vals.pct === "number" ? Math.round(vals.pct) + "%" : "—";
          if (typeof vals.used === "number" && typeof vals.total === "number") out.sub = zuRcFmtBytes(vals.used) + " / " + zuRcFmtBytes(vals.total);
        } else { out.text = zuRcFmtBytes(v); out.full = zuRcFmtBytesFull(v); }
      } else if (id === "storage") { out.text = zuRcFmtBytes(v); out.full = zuRcFmtBytesFull(v); }
      else if (id === "network") {
        out.text = "↓" + zuRcFmtRate(vals.rx); out.full = "↓" + zuRcFmtRate(vals.rx, true);
        if (typeof vals.tx === "number") out.sub = "↑" + zuRcFmtRate(vals.tx, true);
      } else if (id === "diskIo") {
        out.text = t("读 ", "R ") + zuRcFmtRate(vals.read); out.full = t("读 ", "R ") + zuRcFmtRate(vals.read, true);
        if (typeof vals.write === "number") out.sub = t("写 ", "W ") + zuRcFmtRate(vals.write, true);
      } else if (id === "gpu" || id === "battery") {
        out.text = out.full = typeof v === "number" ? Math.round(v) + "%" : "—";
        if (id === "battery") out.sub = vals.charging === true ? t("充电中", "charging") : vals.external === true ? t("已接电源", "on AC") : null;
      } else if (id === "temperature") { out.text = out.full = typeof v === "number" ? Math.round(v) + "°C" : "—"; }
      else if (id === "processes") { out.text = out.full = zuRcFmtInt(v); }
      else if (id === "uptime") { out.text = out.full = zuRcFmtSec(v); }
      else if (id === "performance") { out.text = out.full = scope === "system" ? (typeof v === "number" ? v.toFixed(2) : "—") : zuRcFmtMs(v); }
    }
    function applySample(sample) {
      var st = sample.state;
      if (st !== "ok") {
        out.state = st;
        out.text = st === "notApplicable" ? t("不适用", "N/A") : "—";
        out.full = out.text;
        out.reason = sample.reason || null;
        out.reasonText = st === "loading" ? t("采集中…", "sampling…")
          : st === "error" ? t("采集失败", "sampling failed")
          : sample.reason ? zuRcReasonText(sample.reason) : (st === "unavailable" ? t("本机不可用", "unavailable") : null);
        return finish();
      }
      sampleText(sample);
      if (zuRcStale(sample, cfg, now)) { out.state = "stale"; out.stale = true; out.ageSec = Math.max(0, Math.round((now - sample.sampledAt) / 1000)); }
      else out.state = "ok";
      out.est = sample.quality === "estimated";
      out.partial = sample.quality === "partial";
      var sev = out.state === "ok" ? zuRcSevSmoothed(id, scope, sample, cfg, now) : "normal";
      out.sev = sev;
      out.cls = zuRcClsOf(id, scope, sev, out, cfg);
      if (def.pct[scope] && out.state === "ok") out.pct = zuRcPctOf(id, scope, sample);
      return finish();
    }
    if (!def || !zuRcApplicable(id, scope)) { out.state = "notApplicable"; out.text = out.full = t("不适用", "N/A"); return finish(); }
    var metricOn = !!(cfg.metrics && cfg.metrics[id]), scopeOn = !!(cfg.enabledScopes && cfg.enabledScopes.indexOf(scope) >= 0);
    if (!metricOn || !scopeOn) { out.state = "disabled"; out.reason = "disabled"; out.reasonText = t("已关闭", "disabled"); return finish(); }
    if (id === "performance") {
      var obsKey = scope === "plugin" ? "internal" : "frame";
      if (!cfg.observe) { out.state = "disabled"; out.reason = "observe-off"; out.reasonText = t("性能观测已关闭", "performance observation is off"); return finish(); }
      if (scope !== "system" && !(cfg.observations && cfg.observations[obsKey])) { out.state = "disabled"; out.reason = "observation-off"; out.reasonText = t("该项观测已关闭", "this observation is off"); return finish(); }
    }
    if (id === "storage" && scope === "system") return zuRcStorageSystemView(out, cfg, now, ctx, t, finish);
    var sample = zuRcStoreSample(id, scope);
    if (!sample && id === "performance") {   // 渲染端本地样本：观测已开但尚未发布 = 采集中（与主进程采样器无关）
      out.state = "loading"; out.reason = "not-sampled"; out.reasonText = t("采集中…", "sampling…");
      return finish();
    }
    if (!sample) {
      if (!zuRcSHasV2) { out.state = "unknown"; out.reason = "no-v2"; out.reasonText = t("采样器未加载：完全重启 ZCode 后可用", "Sampler not loaded; fully restart ZCode to load it"); }
      else { out.state = "loading"; out.reason = "not-sampled"; out.reasonText = t("采集中…", "sampling…"); }
      return finish();
    }
    return applySample(sample);
  }
  /* 阈值型：系统 CPU/内存/存储、窗口帧与任务 P95、电池 → green/yellow/red；其余按范围着色（颜色不替代文本） */
  function zuRcIsThresholded(id, scope) {
    return (id === "cpu" || id === "memory" || id === "storage" || id === "battery") && scope === "system" ||
      id === "performance" && scope !== "system";
  }
  function zuRcClsOf(id, scope, sev, out, cfg) {
    if (out.state === "stale") return "dim";
    if (cfg.warnColors && zuRcIsThresholded(id, scope)) return sev === "critical" ? "red" : sev === "warning" ? "yellow" : "green";
    return scope === "electron" ? "blue" : scope === "plugin" ? "purple" : "muted";
  }
  function zuRcPctOf(id, scope, sample) {
    var vals = sample.values || {};
    if (id === "memory" && scope === "system") return typeof vals.pct === "number" ? vals.pct : null;
    return typeof sample.value === "number" ? sample.value : null;
  }
  /* 系统存储：主值取 V1 frame.disk 的主卷（项目卷优先），沿用既有按窗裁剪（绝不借用其他项目的卷） */
  function zuRcStorageSystemView(out, cfg, now, ctx, t, finish) {
    var frame = zuRcStoreV1Frame();
    var scoped = frame;
    if (frame && typeof sysmonProjectFrame === "function") {
      try { scoped = sysmonProjectFrame(cfg, frame, ctx.projectPath || ""); } catch (e) { scoped = frame; }
    }
    var disk = scoped && scoped.disk;
    var mirror = zuRcStoreSample("storage", "system");   // V2 镜像只提供采样时刻与周期
    var stamp = mirror && typeof mirror.sampledAt === "number" ? mirror.sampledAt : disk && typeof disk.sampledAt === "number" ? disk.sampledAt : frame && typeof frame.ts === "number" ? frame.ts : null;
    if (!disk || stamp === null) {
      out.state = zuRcSHasV2 || frame ? "loading" : "unknown";
      out.reasonText = out.state === "loading" ? t("采集中…", "sampling…") : t("采样器未加载：完全重启 ZCode 后可用", "Sampler not loaded; fully restart ZCode to load it");
      return finish();
    }
    if (disk.state === "loading" || disk.projectPending) { out.state = "loading"; out.reasonText = disk.projectPending ? t("项目卷定位中…", "Locating project volume…") : t("采集中…", "sampling…"); return finish(); }
    if (disk.projectUnavailable) { out.state = "unavailable"; out.reason = "project-volume"; out.reasonText = t("项目卷不可用", "Project volume unavailable"); return finish(); }
    if (disk.state !== "ok") { out.state = disk.state; out.reason = disk.err || null; out.reasonText = disk.state === "error" ? t("采集失败", "sampling failed") : t("本平台不支持", "unavailable on this platform"); return finish(); }
    var vol = typeof sysVolPick === "function" ? sysVolPick(disk.vols) : null;
    if (!vol || !(vol.total > 0)) { out.state = "unavailable"; out.reason = "no-volume"; out.reasonText = t("未定位到可用卷", "No volume located"); return finish(); }
    var usedPct = Math.min(100, Math.max(0, vol.used / vol.total * 100));
    var pseudo = { state: "ok", sampledAt: stamp, sampleIntervalMs: mirror && mirror.sampleIntervalMs || cfg.diskIntervalMs };
    var stale = zuRcStale(pseudo, cfg, now);
    out.state = stale ? "stale" : "ok";
    out.stale = stale;
    if (stale) out.ageSec = Math.max(0, Math.round((now - stamp) / 1000));
    out.text = out.full = Math.round(usedPct) + "%";
    out.sub = zuRcFmtBytes(vol.used, true) + " / " + zuRcFmtBytes(vol.total, true);   // 十进制 GB（对齐 macOS 设置，specs/statusbar-system-status.md 磁盘条）
    out.pct = usedPct;
    var sev = stale ? "normal" : zuRcSevSmoothed("storage", "system", pseudo, cfg, now, { freePct: vol.free_pct, key: ctx.projectPath || "system" });
    out.sev = sev;
    out.cls = stale ? "dim" : zuRcClsOf("storage", "system", sev, out, cfg);
    var res = finish();
    if (vol.role === "project") res.title = t("项目卷", "Project volume") + " · " + res.title;
    return res;
  }
