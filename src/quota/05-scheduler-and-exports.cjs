/* ---------- 多源调度器 ---------- */
/* 单源熔断：同一源连续 CIRCUIT_THRESHOLD 次 network_error /
 * parse_error 即熔断，按 CIRCUIT_MS 升档（15 分 → 1 小时 → 6 小时封顶）只暂停该源的自动查询，
 * 不拖慢、不阻塞其它源；限流、鉴权、无订阅与成功都清零计数。状态只在内存，随主进程生灭，不落盘。 */
const CIRCUIT_THRESHOLD = 3;
const CIRCUIT_MS = [15 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000];
const FIXED_PLAN_PROVIDERS = new Map([
  ["bigmodel", "account:bigmodel-individual-coding-plan"], ["zai", "account:zai-individual-coding-plan"],
  ["bigmodel-team", "account:bigmodel-team-coding-plan"], ["zai-team", "account:zai-team-coding-plan"],
  ["zcode-start", "account:bigmodel-start-plan"],
]);
function createQuotaClient(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const now = o.now || (() => Date.now());
  const fetchImpl = o.fetchImpl || (typeof fetch === "function" ? fetch : null);
  /* v135 双门控：quota_enabled 只关额度 chip 的查询链；reset_badge_enabled 独立控制重置卡。
   * 额度关 + 重置开时主进程仍解密凭据（仅查 reset/status 只读端点）——⚙ 面板已披露该联网语义。 */
  const quotaOn = o.quotaEnabled || (() => true);
  /* resetOn 缺省关：reset 链是注入侧显式启用的附加功能（inject-main 传 resetBadgeEnabled），
   * 库内默认关保证旧宿主装配/测试夹具零改动兼容，冷热混部时也只是少徽标不报错 */
  const resetOn = o.resetEnabled || (() => false);
  /* resetListOn 同理缺省关：bigmodel 族并行查网页控制台列表端点补充过期卡历史
   * （status 端点无过期历史）；请求量翻倍且属增强数据，由注入侧显式开启 */
  const resetListOn = typeof o.resetList === "function" ? o.resetList : (o.resetList ? () => true : () => false);
  const { credsPath, customCfgPath, builtinCfgPath, credsDir } = resolveQuotaPaths(o);
  /* v2 凭据（宿主 3.18.0 enc:v2:os）绑定真实路径上下文并预热 keychain 密钥缓存：
   * 异步预热、解密同步读缓存；未热时解密失败走 pending 短重试（见 tickSource）。 */
  setDefaultDecryptCtx({ credsPath, credsDir, resourcesDir: o.resourcesDir, env });
  void ensureDefaultV2Key();
  const secretsPath = o.secretsPath || path.join(path.dirname(credsPath), "quota-secrets.json");
  const readFile = o.readFile || ((p) => JSON.parse(fs.readFileSync(p, "utf8")));
  const log = o.log || (() => {});
  const onUpdate = o.onUpdate || null;

  /* quota-secrets.json：运行目录 0600（首读强制收紧权限）；损坏/缺失按空配置 */
  let secretsMtime = -2, secrets = { sources: {} };
  function readSecrets() {
    let m = -1;
    try { m = fs.statSync(secretsPath).mtimeMs; }
    catch (e) { m = -1; }   // stat 失败不短路：仍尝试读取（测试虚拟路径/权限受限）；-1 不缓存
    if (m !== secretsMtime) {
      try {
        const d = readFile(secretsPath);
        secrets = d && typeof d === "object" && d.sources && typeof d.sources === "object" ? d : { sources: {} };
      } catch (e) { secrets = { sources: {} }; }
      if (m >= 0) secretsMtime = m; else return secrets;
    }
    return secrets;
  }
  const extras = {};   // 快照侧注入的账本数据（scnet 估算等）：noteSnapshotExtras 写入

  /* HTTP 助手：分类错误（401/403 auth_failed、429 rate_limited、5xx/其它 network_error、
   * JSON 解析 parse_error）；maybeGetJson 任何失败返回 null（探测/可选端点用）。 */
  function classifyStatus(status, headers) {
    if (status === 401 || status === 403) return qErr("auth_failed", "HTTP " + status, { httpStatus: status });
    if (status === 429) {
      const ra = headers && typeof headers.get === "function" ? headers.get("retry-after") : null;
      return qErr("rate_limited", "HTTP 429", { retryAfterMs: parseRetryAfterMs(ra) });
    }
    return qErr("network_error", "HTTP " + status, { httpStatus: status });
  }
  async function rawFetch(url, headers, ctl, method, body) {
    /* 资源中心自有请求字节计量：采样器未部署时
     * globalThis.__zusageResmon 为 undefined，守卫直通零开销；只记方向与字节数，不记 URL/头/内容。
     * 钩子自吞异常：额度链路不依赖 relay 实现恒不抛。 */
    const resmon = globalThis.__zusageResmon;
    const resmonTx = resmon && typeof resmon.tx === "function" ? (n) => { try { resmon.tx(n); } catch (e) { } } : null;
    const resmonRx = resmon && typeof resmon.rx === "function" ? (n) => { try { resmon.rx(n); } catch (e) { } } : null;
    if (resmonTx && body != null) {
      /* body 契约为字符串；非字符串（异常调用方）按 JSON 长度近似字节数 */
      resmonTx(typeof body === "string" ? Buffer.byteLength(body, "utf8") : JSON.stringify(body).length);
    }
    const res = await fetchImpl(url, {
      method: method || "GET",
      headers: Object.assign({ accept: "application/json", "accept-encoding": "identity" }, headers),
      signal: ctl ? ctl.signal : undefined, redirect: "manual",
      body: body == null ? undefined : body,
    });
    let text = "";
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = []; let size = 0;
      for (;;) {
        const step = await reader.read();
        if (step.done) break;
        chunks.push(step.value); size += step.value.length;
        if (resmonRx) resmonRx(step.value.length);
        if (size > BODY_LIMIT) { try { ctl.abort(); } catch (e) { } throw qErr("parse_error", "response too large"); }
      }
      const buf = Buffer.alloc(size); let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.length; }
      text = buf.toString("utf8");
    } else {
      text = await res.text();
      if (resmonRx) resmonRx(Buffer.byteLength(text, "utf8"));
      if (text.length > BODY_LIMIT) throw qErr("parse_error", "response too large");
    }
    return { status: res.status, headers: res.headers, text };
  }
  const http = {
    async getJson(url, headers, ctl) {
      const r = await rawFetch(url, headers, ctl);
      if (r.status < 200 || r.status >= 300) throw classifyStatus(r.status, r.headers);
      try { return JSON.parse(r.text); } catch (e) { throw qErr("parse_error", "invalid json"); }
    },
    async maybeGetJson(url, headers, ctl) {
      try { return await http.getJson(url, headers, ctl); } catch (e) { return null; }
    },
    async post(url, headers, ctl, body) {   // body：可选请求体字符串（JSON/form；火山调用不传维持原状）
      const r = await rawFetch(url, headers, ctl, "POST", body);
      let json = null;
      try { json = JSON.parse(r.text); } catch (e) { json = null; }
      const meta = json && json.ResponseMetadata && json.ResponseMetadata.Error;   // 火山信封：HTTP 200 也可能带错
      if (meta && meta.Code) {
        const c = String(meta.Code);
        if (/auth|signature|accessdenied|denied|unauthorized|forbidden|credential|token/i.test(c)) throw qErr("auth_failed", c.slice(0, 60));
        throw qErr("network_error", c.slice(0, 60));
      }
      if (json && json.Error && json.Error.Code) {
        const c = String(json.Error.Code);
        if (/auth|signature|denied|unauthorized|forbidden/i.test(c)) throw qErr("auth_failed", c.slice(0, 60));
        throw qErr("network_error", c.slice(0, 60));
      }
      if (r.status < 200 || r.status >= 300) {
        /* 非 2xx：body 带 JSON 错误信封的已在上面按信封分类（签名错常 400 非 401）；
         * 剩下的（如网关 HTML 错误页）按状态分类——瞬时错误走 network_error 阶梯，
         * 不冒充 parse_error 的 30 分钟长退避（与 getJson 的状态优先同向，2026-10-24 审计修复）。 */
        throw classifyStatus(r.status, r.headers);
      }
      if (!json) throw qErr("parse_error", "invalid json");
      return json;
    },
  };

  /* 团队套餐选择所在的 setting.json：恒在 HOME/.zcode/v2（不随 dataBaseDir 迁移）；测试可注入 */
  const settingPath = o.settingPath || path.join(os.homedir(), ".zcode", "v2", "setting.json");
  /* 宿主 appVersion：团队 PAT 换发体 clientVersion（issue #941 后续，此前写死 3.18.0）。额度模块不依赖
   * electron 等进程/网络模块（结构锁只许 crypto/fs/os/path），版本由装配方（inject-main 的
   * createQuotaClientInstance）经 opts 注入；测试可直接给 o.hostVersion。未注入时模块内回落改动前的固定值。 */
  const hostVersion = String(o.hostVersion || "").trim();
  const j = {
    env, now, fetchImpl, readFile, secrets: { sources: {} }, customCfgPath, log, http, extras,
    credsPath, settingPath, hostVersion,
    customProviderOf: (pid) => resolveCustomProvider(pid, readFile, customCfgPath, builtinCfgPath),
    familyApiKeyOf: (family, pid) => resolveFamilyApiKey(family, pid, readFile, customCfgPath, builtinCfgPath),
    altPreferredFams: new Set(),   // 实例级：宿主旧键判死后改读新式键的家族偏好（03 适配器 failover 写入）
  };

  /* 源状态：id → st（v96 单源状态机的每源实例） */
  const states = new Map();
  const byProvider = {};   // providerId → 源 id（同厂商不同 provider 也隔离）
  const providerModels = Object.create(null);   // providerId → 当前 pane 模型 id（适配器可选第三参；magpie 按前缀选上游卡）
  const providerModelSets = Object.create(null);   // providerId → 同供应商在用的全部模型（去重，首个即 providerModels）；只有一个模型时不建键
  const byProviderModel = Object.create(null);     // "<providerId>\u001f<modelId>" → 源 id（按模型分源的视图映射，渲染端按本 pane 模型取源）
  let extraModelIds = new Set();                   // 当前在用的分模型附属源 id（主源之外、上下文随模型不同的那些）
  let wantedProviders = null;   // null 为旧渲染端单源模式；数组来自全部存活 pane 的实时选择
  let fixedSourceIds = new Set(), fixedSourceSig = "", fixedContextIds = new Set();

  function adapterOf(id) { return ADAPTER_BY_ID.get(String(id).split(":")[0]); }
  let primaryId = "";        // 本 pane 会话模型归属的源（chip 主显）
  let primaryProvider = "";  // 最近一次 noteProvider 的原始 provider 串
  let seq = 0;
  let isolatedSettled = false;   // activeSet 里发生过未通知的隔离结算：tick 循环后补一次通知
  /* 套餐额度消耗明细：控制器在本函数作用域内装配，
     偏好与运行目录由注入侧传入（缺省=功能开、快照记录关、不落盘）。 */
  const qd = createQuotaDetailController({
    j, states, now, quotaOn,
    prefs: () => (typeof o.quotaDetailPrefs === "function" ? o.quotaDetailPrefs() : {}),
    primaryId: () => primaryId,
    runtimeDir: () => o.runtimeDir || "",
    fetchTimeoutMs: FETCH_TIMEOUT_MS,
    tick: () => tick(false),
  });

  function stateOf(id) {
    let st = states.get(id);
    if (!st) {
      st = { id, status: "idle", reason: "", value: null, fetchedAt: 0, nextAt: 0, backoffIdx: 0,
        fingerprint: "", epoch: 0, inFlight: null, ctl: null, lastError: "", ctx: null,
        consecutiveFails: 0, circuitUntil: 0 };
      states.set(id, st);
    }
    return st;
  }
  function setState(st, fields) {
    Object.assign(st, fields);
    if (onUpdate) onUpdate();
  }
  /* ⚙ 注册表键（v831 宿主中转）：custom:<pid> 的 enabled 按完整 id 存，族适配器的 secrets 键仍是 "custom"——
   * 运行链门控（tick 准入／停用／entryView）按完整 id 读，否则 ⚙ 关停一个中转后轮询与展示照旧（复审 B2 路）。 */
  function secretsKeyOf(id, adapterId) {
    return typeof id === "string" && id.indexOf("custom:") === 0 ? id : adapterId;
  }

  /* provider → 源 id 解析（primary 专用；custom 匹配官方域适配器优先于 generic relay）
   * modelId 供按模型选上游额度卡的适配器（magpie）使用；其余适配器忽略第三参。 */
  function resolvePrimary(providerId, modelId) {
    const p = String(providerId || "");
    if (!p) return { id: "" };
    if (p.indexOf("account:") === 0) {
      const teamFam = teamFamilyOf(p);
      if (teamFam) return { id: teamFam + "-team", ctx: { family: teamFam, team: true } };
      if (zcodeStartDetectOf(p)) return { id: "zcode-start", ctx: { family: "zcode-start" } };
      if (p.indexOf("account:bigmodel") === 0) return { id: "bigmodel", ctx: { family: "bigmodel" } };
      if (p.indexOf("account:zai") === 0) return { id: "zai", ctx: { family: "zai" } };
      return { id: "" };
    }
    const keyFam = apiKeyFamilyOf(p);
    if (keyFam) return { id: keyFam, ctx: { family: keyFam, apiKeyProvider: p }, provider: p };
    j.secrets = readSecrets();   // provider→adapter 探测前刷新配置
    for (const a of ADAPTERS) {
      if (a.id === "custom" || a.id === "bigmodel" || a.id === "zai") continue;
      try {
        const ctx = a.detect(j, p, modelId);
        if (ctx) return { id: a.id, ctx, provider: p };
      } catch (e) { /* detect 抛错按不命中 */ }
    }
    const ctx = ADAPTER_BY_ID.get("custom").detect(j, p);
    /* custom 源按 provider 隔离（custom:<pid>）：两个不同中转的窗口各持独立状态/key，
     * 互不覆盖、互不串显；未命中同样建独立空源（unsupported/provider）。 */
    return { id: "custom:" + p, ctx, provider: p };
  }

  /* 熔断判定：连续失败达阈值且仍在熔断期内（到期后的半开探测期间为 false）。 */
  function isCircuitOpen(st, t) {
    return (st.consecutiveFails || 0) >= CIRCUIT_THRESHOLD && t < (st.circuitUntil || 0);
  }
  /* 结算：network_error / parse_error 连续累计，达 CIRCUIT_THRESHOLD 即熔断并按档位置 nextAt；
   * notify=false 仅供 activeSet 的隔离结算（不触发 onUpdate，见 isolateThrow）。 */
  function settleError(st, ep, err, notify) {
    if (ep !== st.epoch) return;   // 代际守卫：源凭据/身份已切换，旧响应丢弃
    const code = err && err.code || "network_error";
    const t = now();
    st.lastError = String(err && err.message || code).slice(0, 120);
    st.status = code;
    if (code === "network_error" || code === "parse_error") st.consecutiveFails = (st.consecutiveFails || 0) + 1;
    else { st.consecutiveFails = 0; st.circuitUntil = 0; }   // 限流/鉴权/无订阅/其它结果清零，各自既有规则不变
    if (code === "auth_failed" || code === "no_plan") st.nextAt = Infinity;
    else if (code === "rate_limited") st.nextAt = t + (err.retryAfterMs || 60 * 1000);
    else if (st.consecutiveFails >= CIRCUIT_THRESHOLD) {   // 本次结算即达阈值：熔断，不再走原退避阶梯
      st.circuitUntil = t + CIRCUIT_MS[Math.min(st.consecutiveFails - CIRCUIT_THRESHOLD, CIRCUIT_MS.length - 1)];
      st.nextAt = st.circuitUntil;
    } else if (code === "parse_error") st.nextAt = t + PARSE_BACKOFF_MS;
    else st.nextAt = t + BACKOFF_MS[Math.min(st.backoffIdx++, BACKOFF_MS.length - 1)];
    log("quota settle:", st.id, code, st.lastError);
    if (onUpdate && notify !== false) onUpdate();
  }
  /* ---------- 官方套餐消耗（v788 additive）：bigmodel.cn 网页控制台用量接口 ----------
   * 凭据 = quota-secrets.json sources.bigmodel.webToken（网页 JWT，非 API Key；实测 org/project 头不必、
   * cookie 不必；HTTP 200 + body.code=401 = 令牌失效）。activity（≤366 天逐日 totalTokens）与
   * usage-detail（≤31 天，分模型 input/output/cached）两用；套餐期 >31 天按 30 天分块（日界对齐，
   * 已完块缓存 24h，当前块每轮刷新）。失败/缺 token 一律静默回退本机，绝不拖累额度主链。 */
  var OFFICIAL_ORIGIN = "https://bigmodel.cn";
  var OFFICIAL_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  var OFFICIAL_MIN_MS = 5 * 60 * 1000, OFFICIAL_AUTH_FAIL_MS = 30 * 60 * 1000;
  var OFFICIAL_CHUNK_MS = 30 * 86400 * 1000, OFFICIAL_DONE_TTL_MS = 24 * 3600 * 1000;
  function officialIso(ms) {
    var d = new Date(ms);
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds());
  }
  function officialDayEnd(ms) {   // ms 所在本地日的最后一毫秒
    var d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
  }
  function officialAggregate(parts, startMs, endMs, fetchedAtMs) {
    var models = {}, order = [], i, j;
    var total = 0, input = 0, output = 0, cached = 0, uncached = 0;
    for (i = 0; i < parts.length; i++) {
      var mu = parts[i] && parts[i].data && parts[i].data.modelUsage;
      var list = (mu && mu.modelDataList) || [];
      for (j = 0; j < list.length; j++) {
        var m = list[j], row = models[m.modelCode];
        if (!row) { row = models[m.modelCode] = { code: m.modelCode, name: m.modelName || m.modelCode, totalTokens: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, uncachedInputTokens: 0 }; order.push(m.modelCode); }
        var add = function (arr, f) { row[f] += arr.reduce(function (x, y) { return x + (y || 0); }, 0); };
        if (m.totalTokensUsage) add(m.totalTokensUsage, "totalTokens");
        if (m.inputTokensUsage) add(m.inputTokensUsage, "inputTokens");
        if (m.outputTokensUsage) add(m.outputTokensUsage, "outputTokens");
        if (m.cachedInputTokensUsage) add(m.cachedInputTokensUsage, "cachedInputTokens");
        if (m.uncachedInputTokensUsage) add(m.uncachedInputTokensUsage, "uncachedInputTokens");
      }
    }
    for (i = 0; i < order.length; i++) { var r = models[order[i]]; total += r.totalTokens; input += r.inputTokens; output += r.outputTokens; cached += r.cachedInputTokens; uncached += r.uncachedInputTokens; }
    return { v: 1, totalTokens: total, inputTokens: input, outputTokens: output, cachedInputTokens: cached,
      uncachedInputTokens: uncached, cacheHitRate: input > 0 ? Math.round((1 - uncached / input) * 1000) / 1000 : null,
      models: order.map(function (c) { return models[c]; }), startMs: startMs, endMs: endMs, fetchedAtMs: fetchedAtMs };
  }
  function refreshOfficialPlan(st) {
    /* v790 凭据候选序：secrets bigmodel.webToken（手工网页 JWT，优先）→ zcode 自带的 bigmodel 登录态
     * （st.cred 即额度拉取同一把宿主令牌，同账号同源接口；零手工配置）。全候选 401 → 30 分钟冷却回退本机。 */
    var cands = [];
    var webToken = ((j.secrets.sources || {}).bigmodel || {}).webToken;
    if (typeof webToken === "string" && webToken) cands.push(webToken);
    if (st.cred && st.cred.source === "host" && typeof st.cred.token === "string" && st.cred.token &&
        cands.indexOf(st.cred.token) < 0) cands.push(st.cred.token);
    if (!cands.length) { st.official = null; return; }
    var t = now();
    st.official = st.official || { chunks: new Map(), nextTry: 0, inFlight: false, data: null };
    if (st.official.inFlight || t < st.official.nextTry) return;
    var planStart = typeof st.value.plan.validStartMs === "number" ? st.value.plan.validStartMs : null;
    if (!planStart || planStart > t) return;
    st.official.inFlight = true;
    (async () => {
      var endMs = t, usedKind = "";
      for (var ci = 0; ci < cands.length; ci++) {
        try {
          var headers = { authorization: cands[ci], accept: "application/json", "user-agent": OFFICIAL_UA };
          var parts = [], refetch = 0;
          var s = planStart;
          while (s <= endMs) {
            var dayEnd = officialDayEnd(s + OFFICIAL_CHUNK_MS);
            var ce = Math.min(dayEnd, endMs);
            var key = officialIso(s).slice(0, 10);
            var cached = st.official.chunks.get(key);
            if (cached && (ce < t - 48 * 3600 * 1000 ? t - cached.at < OFFICIAL_DONE_TTL_MS : t - cached.at < OFFICIAL_MIN_MS)) {
              parts.push(cached.body);
            } else {
              var body = await j.http.getJson(OFFICIAL_ORIGIN + "/api/monitor/token-usage/usage-detail?startTime=" +
                encodeURIComponent(officialIso(s)) + "&endTime=" + encodeURIComponent(officialIso(ce)) +
                "&type=1&usageType=MODEL", headers);
              if (!body || body.success !== true || !body.data) {
                /* 令牌失效：换下一候选；已成功块在缓存里，换候选重试当前块不重复计费 */
                if (body && body.code === 401) throw qErr("auth_failed", "official usage 401");
                throw qErr("network_error", "official usage " + (body && body.msg || "bad body"));
              }
              st.official.chunks.set(key, { at: t, body: body });
              parts.push(body); refetch += 1;
            }
            s = ce + 1;
          }
          usedKind = ci === 0 ? "web" : "host";
          break;
        } catch (e) {
          /* 401 且还有候选：换下一个；非鉴权失败或候选用尽：冷却（保留旧数据）回退本机 */
          if (!(e && e.code === "auth_failed") || ci >= cands.length - 1) {
            st.official.nextTry = t + (e && e.code === "auth_failed" ? OFFICIAL_AUTH_FAIL_MS : OFFICIAL_MIN_MS);
            return;
          }
        }
      }
      var agg = officialAggregate(parts, planStart, endMs, now());
      agg.refetchedChunks = refetch;
      agg.tokenKind = usedKind;   // "web"=手工 webToken；"host"=zcode 自带登录态
      st.official.data = agg;
      st.official.nextTry = t + OFFICIAL_MIN_MS;
      st.muOfficialStamp = agg.fetchedAtMs;   // 让 muView 缓存失效，下一帧带上官方块
      if (onUpdate) onUpdate();
    })().catch(() => { st.official.nextTry = now() + OFFICIAL_MIN_MS; }).finally(() => { st.official.inFlight = false; });
  }
  function settleOk(st, ep, value) {
    if (ep !== st.epoch) return;
    st.value = value;
    st.fetchedAt = now();
    st.status = "ok";
    st.lastError = "";
    st.backoffIdx = 0;
    st.consecutiveFails = 0;
    st.circuitUntil = 0;   // 成功即闭合熔断
    const a = adapterOf(st.id);
    st.nextAt = now() + (a && a.kind === "balance" ? TTL_BALANCE_MS : TTL_MS);
    if (st.id === "bigmodel") {   // 自动核销：评估 + 高水位提频
      autoRestoreFill(value);
      try { refreshOfficialPlan(st); } catch (eOff) { }   // v788：官方套餐消耗（缺 webToken/失败静默，绝不拖累主链）
      const hw = autoHighWaterCall();
      if (hw > 0) st.nextAt = Math.min(st.nextAt, now() + hw);
      maybeAutoReset("quota_settle");
    }
    qd.noteSettle(st);   // 套餐额度消耗明细：仅用户开启快照记录时顺带取官方 MCP 日额度
    if (onUpdate) onUpdate();
  }

  /* 强隔离（单源熔断规格）：某源同步抛错（resolveCred 或调度内部）只记一条日志、按一次 network_error
   * 结算记到该源，循环继续处理其余源。异常原文可能夹带配置片段，不进 view 与日志（固定文案）。
   * isolateTick：tick 循环 / refreshSource 的逐源包装，本次就是一次尝试，无条件结算并通知；
   * isolateThrow：activeSet 重评路径（处在 view 推送内，不通知），只在到期的那次尝试计一次，
   * 防推送节奏累加计数；tick 循环后补一次通知。
   * 熔断期内的同步抛错不算一次请求尝试（见 isolateThrow 内注释）。 */
  function isolateTick(adapter, st, force) {
    try { return tickSource(adapter, st, force); }
    catch (e) { isolateThrow(st, true, force); return false; }
  }
  function isolateThrow(st, notify, force) {
    if (!notify && now() < st.nextAt) return false;
    /* 熔断期内不结算、不升档，按熔断门同款拦回到期探测：credentialsChanged 会把熔断中的源 nextAt 置 0，而下一拍
     * 先到 resolveCred 才到 tickSource 的熔断门（指纹要凭它才算得出），在这里结算会让没发请求的源一路升档到 6 小时。
     * 抛错时无从判定换没换 key，按指纹未变处理；force（手动刷新）与到期后的那次探测照常结算。 */
    if (!force && isCircuitOpen(st, now())) { st.nextAt = st.circuitUntil; return false; }
    settleError(st, st.epoch, qErr("network_error", "internal error"), notify);
    if (!notify) isolatedSettled = true;
    return true;
  }
  function startFetch(adapter, st) {
    st.epoch += 1;
    const ep = st.epoch;
    const ctl = new AbortController();
    st.ctl = ctl;
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, FETCH_TIMEOUT_MS);
    if (kill && typeof kill.unref === "function") kill.unref();
    if (ctl.signal && typeof ctl.signal.addEventListener === "function") {
      ctl.signal.addEventListener("abort", () => clearTimeout(kill), { once: true });
    }
    const p = (async () => {
      const value = await adapter.fetchOne(j, st.ctx, st.cred, ctl);
      if (value && value.noPlan) { const e = qErr("no_plan", "no plan"); e.st = st; throw e; }
      if (value == null) { const e = qErr("unsupported", "gateway"); e.st = st; throw e; }   // custom：识别不了的网关
      settleOk(st, ep, value);
    })()
      .catch((e) => {
        const target = e && e.st || st;
        if (e && e.code === "no_plan") { if (ep === target.epoch) { target.status = "no_plan"; target.consecutiveFails = 0; target.circuitUntil = 0; target.nextAt = Infinity; target.lastError = "no plan"; if (onUpdate) onUpdate(); } return; }
        if (e && e.code === "unsupported") { if (ep === target.epoch) { target.status = "unsupported"; target.reason = e.reason || "gateway"; target.value = null; target.lastError = ""; target.consecutiveFails = 0; target.circuitUntil = 0; target.nextAt = now() + PARSE_BACKOFF_MS; if (onUpdate) onUpdate(); } return; }
        settleError(target, ep, e);
      })
      .finally(() => { clearTimeout(kill); });
    st.inFlight = p;
    const q = p;
    if (onUpdate) onUpdate();
    p.then(() => {
      if (st.inFlight !== q) return;
      st.inFlight = null;
      if (onUpdate) onUpdate();
    });   // fetchOne 包装自身不 reject
  }

  function tickSource(adapter, st, force) {
    j.secrets = readSecrets();
    if (((j.secrets.sources || {})[secretsKeyOf(st.id, adapter.id)] || {}).enabled === false) return false;
    const t = now();
    if (st.inFlight) return false;
    if (force) { st.consecutiveFails = 0; st.circuitUntil = 0; }   // 手动刷新：清零熔断后立即发请求，绕过熔断与一切退避
    if (!force && t < st.nextAt) return false;
    const ctx = st.ctx;
    if (!ctx) {
      if (adapter.id === "custom") {   // 无配置的自定义供应商：unsupported/provider（v96 兼容语义）
        if (st.status !== "unsupported" || st.reason !== "provider") setState(st, { status: "unsupported", reason: "provider", value: null });
      } else if (st.status !== "not_configured") setState(st, { status: "not_configured", reason: "", lastError: "" });
      st.nextAt = t + NOT_CONFIGURED_RETRY_MS;
      return false;
    }
    const cred = adapter.resolveCred(j, ctx);
    if (!cred) {
      if (st.status !== "not_configured") setState(st, { status: "not_configured", reason: "", lastError: "" });
      st.nextAt = t + NOT_CONFIGURED_RETRY_MS;
      return false;
    }
    if (cred.decryptFailed) {
      if (st.status !== "not_configured") setState(st, { status: "not_configured", reason: "decrypt", lastError: "credential decrypt failed" });
      /* v2 密钥缓存未热是瞬态（预热在途）：1 秒短重试；真不可解（keychain 缺失等）维持低频 */
      st.nextAt = t + (v2KeyPending() ? 1000 : NOT_CONFIGURED_RETRY_MS);
      return false;
    }
    if (cred.fingerprint !== st.fingerprint) {
      st.fingerprint = cred.fingerprint;
      st.backoffIdx = 0;
      st.consecutiveFails = 0;   // 换 key 立即解冻熔断
      st.circuitUntil = 0;
      if (st.status === "auth_failed" || st.status === "no_plan" || (st.status === "unsupported" && st.reason === "gateway")) st.status = "idle";
      st.nextAt = 0;
    }
    if (!force && (st.status === "auth_failed" || st.status === "no_plan")) return false;
    if (!force && isCircuitOpen(st, t)) { st.nextAt = st.circuitUntil; return false; }   // 熔断期内非强制拍不发请求（挡住 credentialsChanged 等置 nextAt=0 的唤醒）；到期后放行一次探测，升降由结算定
    /* 凭据刚就绪（钥匙串密钥到位、用户补了 key）：离开「未配置」，无论 token 是否临期——
     * 否则临期早退会把上一拍的 decrypt 失败状态原样留在面板上 */
    if (st.status === "not_configured") { st.status = "idle"; st.reason = ""; st.lastError = ""; }
    if (cred.source === "host" || cred.source === "env") {
      const exp = jwtExpMs(cred.token || "");
      if (exp && exp - t < EXP_SOON_MS) { st.nextAt = t + EXP_RETRY_MS; return false; }
    }
    st.cred = cred;
    startFetch(adapter, st);
    return true;
  }

  /* 配置撤销清展示值并换代；不通知 onUpdate，避免 view/settings 重评递归推送。 */
  function deactivateSource(st, status) {
    if (st.status === status && !st.value && !st.inFlight && !st.fingerprint) return;
    st.epoch += 1;
    if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    Object.assign(st, { status, reason: "", value: null, fetchedAt: 0, nextAt: 0,
      backoffIdx: 0, fingerprint: "", cred: null, ctl: null, inFlight: null, lastError: "", consecutiveFails: 0, circuitUntil: 0 });
  }

  /* 活跃源集合：primary + 全部可解析的零配置适配器 + secrets 显式启用的配置适配器 */
  function activeSet() {
    j.secrets = readSecrets();
    const set = new Map();
    const wanted = wantedProviders === null ? [primaryProvider] : wantedProviders;
    const wantedIds = new Set(wanted.map((providerId) => byProvider[providerId] || ""));
    for (const id of fixedContextIds) wantedIds.add(id);
    for (const id of extraModelIds) wantedIds.add(id);
    const keepAlive = autoKeepAliveBigmodel();   // 自动核销保活
    if (keepAlive) wantedIds.add("bigmodel");
    for (const id of wantedIds) {
      if (id === "team") {
        const st = stateOf(id);
        if (st.status !== "unsupported") setState(st, { status: "unsupported", reason: "team" });
        continue;
      }
      const a = adapterOf(id);
      if (!a) continue;
      const st = stateOf(id);
      const cfg = (j.secrets.sources || {})[secretsKeyOf(id, a.id)] || {};
      if (cfg.enabled === false) continue;
      if (a.id === "anthropic" && cfg.enabled !== true) continue;   // anthropic 仅显式启用（终版契约）
      if (id === "bigmodel" && keepAlive && !st.ctx) st.ctx = { family: "bigmodel" };   // 保活进入：补 personal 上下文
      set.set(id, { a, st });
    }
    for (const a of ADAPTERS) {
      if (a.id === "custom" || set.has(a.id)) continue;   // custom 系只在 primary 分支进入
      /* 账户复合源（vendor:providerId）已入集时跳过裸厂商源：同一凭据两条状态
       * 会重复请求同一端点（secrets 键被两者共用），账户源已覆盖该厂商。 */
      let vendorCovered = false;
      for (const k of set.keys()) if (k.indexOf(a.id + ":") === 0) { vendorCovered = true; break; }
      if (vendorCovered && !fixedSourceIds.has(a.id)) continue;
      const secCfg = (j.secrets.sources || {})[a.id] || {};
      const enabledCfg = secCfg.enabled === true;
      const hasEnv = a.envKeys.some((key) => !!j.env[key]);
      const hasConfigured = !!(secCfg.apiKey || secCfg.cookie || secCfg.token || secCfg.accessKeyId);
      if (secCfg.enabled !== false && (enabledCfg || (a.defaultOn && (hasEnv || hasConfigured)))) {
        const st = stateOf(a.id);
        if (!st.ctx) {
          const auto = hasEnv || secCfg.apiKey || secCfg.cookie || secCfg.token || (a.id === "scnet" && num(secCfg.planCredits) > 0) ||
            (a.id === "anthropic") || (a.id === "volcano" && (j.env.VOLCENGINE_ACCESS_KEY_ID || secCfg.accessKeyId));
          if (auto || a.id === "scnet") st.ctx = { config: true, family: a.id };   // anthropic 已改显式启用：enabled+凭据可得才激活
        }
        if (st.ctx) set.set(a.id, { a, st });
        else if (a.defaultOn) {
          /* 零配置适配器但探测不到 provider：仅当 primary 是它时才标 not_configured，否则静默跳过 */
        }
      }
    }
    for (const [id, st] of states) {
      const a = adapterOf(id);   // 复合源 id（vendor:providerId）也须命中：禁用/撤销/解密检查不得跳过账户源
      if (!a) continue;
      const cfg = (j.secrets.sources || {})[secretsKeyOf(id, a.id)] || {};
      if (cfg.enabled === false) {
        deactivateSource(st, "disabled");
      } else if (a.id !== "custom" && !set.has(id)) {
        /* 复合账户源（id 含 ":"）随 pane 离开只视为不在集合：保留 TTL 内缓存供切回即用；
         * 禁用（enabled=false）与凭据失效（resolveCred 空）的撤销在各自分支执行。 */
        if (id.indexOf(":") < 0) deactivateSource(st, "not_configured");
      } else if (set.has(id) && st.ctx) {
        let cred = null, threw = false;
        try { cred = a.resolveCred(j, st.ctx); }
        catch (e) {
          /* 强隔离：单源 resolveCred 同步抛错只按一次 network_error 记到该源（不外抛、不撤销——凭据
           * 未必失效），循环继续处理其余源；重评路径不通知、只在到期的那次尝试计一次（见 isolateThrow）。 */
          threw = true;
          isolateThrow(st, false);
        }
        if (threw) { /* 已结算，保留在集 */ }
        else if (!cred || cred.decryptFailed) {
          deactivateSource(st, "not_configured");
          if (cred && cred.decryptFailed) {
            st.reason = "decrypt";
            st.lastError = "credential decrypt failed";
          }
        } else if (st.status === "disabled") st.status = "idle";
      }
    }
    return set;
  }

  let primaryCtx = null;

  function tick(force) {
    let started = 0;
    void ensureDefaultV2Key();   // v2 密钥缓存预热：已缓存/在途时为廉价空转（memoize）
    const qOn = quotaOn();
    const set = activeSet();   // 撤销/禁用重评始终执行；额度关时只停联网查询
    const settledInSet = isolatedSettled;   // 本轮 activeSet 的隔离结算未通知：循环后补一次
    isolatedSettled = false;
    if (qOn) for (const { a, st } of set.values()) if (isolateTick(a, st, force)) started++;   // 强隔离：单源同步抛错只记到该源，循环继续
    tickReset(force);
    if (settledInSet && onUpdate) onUpdate();
    return started;
  }

  function resolvedProviderSource(providerId, modelId) {
    const r = resolvePrimary(providerId, modelId);
    if (r.id && providerId.indexOf("account:") !== 0 && r.id.indexOf(":") < 0) {
      r.id += ":" + providerId;
    }
    return r;
  }

  function rememberProvider(providerId, modelId) {
    const p = String(providerId || "");
    let model = modelId;
    if (model === undefined) model = providerModels[p] || "";
    model = String(model || "");
    if (model) providerModels[p] = model; else delete providerModels[p];
    const source = resolvedProviderSource(p, model);
    byProvider[p] = source.id || "";
    return rememberSource(source);
  }

  function rememberFixedSources() {
    fixedContextIds = new Set();
    for (const id of fixedSourceIds) {
      const colon = id.indexOf(":");
      const provider = colon < 0 ? FIXED_PLAN_PROVIDERS.get(id) : id.slice(colon + 1);
      if (!provider) continue;   // 裸配置源仍由 activeSet 的启用与凭据规则决定
      const source = resolvedProviderSource(provider, providerModels[provider] || "");
      if (source.id === id && source.ctx) {
        rememberSource(source);
        fixedContextIds.add(id);
        continue;
      }
      const previous = states.get(id);
      if (previous) {
        deactivateSource(previous, "unsupported");
        previous.ctx = null;
        previous.contextStamp = "";
      }
    }
  }

  function rememberSource(r) {
    if (!r.id || r.id === "team") return r;
    const st = stateOf(r.id);
    const contextStamp = sha16(JSON.stringify(r.ctx || null));
    if (st.contextStamp !== contextStamp) {
      st.epoch += 1;
      if (st.ctl) st.ctl.abort();
      st.inFlight = null;
      st.ctx = r.ctx || null;
      st.contextStamp = contextStamp;
      st.value = null;
      st.fetchedAt = 0;
      st.status = "idle";
      st.reason = "";
      st.lastError = "";
      st.fingerprint = "";
      st.backoffIdx = 0;
      st.consecutiveFails = 0;
      st.circuitUntil = 0;
      st.nextAt = 0;
    }
    return r;
  }

  /* 模型提示归一：字符串＝单个模型；数组＝同供应商被多个 pane 用不同模型选中（去重，至多 8 个，首个为主） */
  function hintModels(v) {
    const out = [];
    for (const m of (Array.isArray(v) ? v : [v])) {
      if (typeof m === "string" && m && m.length <= 160 && !/[\x00-\x1f\x7f]/.test(m) && !out.includes(m) && out.length < 8) out.push(m);
    }
    return out;
  }
  /* 按模型分源：同一供应商被多个 pane 用不同模型选中、且适配器对模型敏感（detect 给出的 ctx 随模型变，如 magpie
   * 按上游前缀选卡）时，除主源（首个模型）外，每个不同的 ctx 另立一个源——各 pane 各看各的额度，不再「先上报的
   * pane 说了算」。ctx 相同（适配器不认模型，或 magpie 同上游换模型）仍归主源，不另立、不多查。附属源 id＝主源 id
   * 加 @ 与「供应商＋模型」的哈希：id 会随 view() 下发渲染端，只用不含凭据的输入来派生。映射 byProviderModel 与
   * 「已分源的供应商」名单随 view() 透传，渲染端对已分源的供应商只认映射、查不到不回退（回退会显示别的 pane 的额度）。
   * 退场的附属源当场作废：换代丢在途响应、中止请求、从状态表删除——不留旧凭据，也不被 ⚙ 行的手动重试连带再查。 */
  let modelSplitProviders = [];   // 当前按模型分了源的供应商 id
  function retireSource(id) {
    const st = states.get(id);
    if (!st) return;
    st.epoch += 1;
    if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    st.inFlight = null;
    states.delete(id);
  }
  function syncModelSources() {
    const next = new Set(), splitList = [];
    for (const key of Object.keys(byProviderModel)) delete byProviderModel[key];
    for (const p of Object.keys(providerModelSets)) {
      const primaryId = byProvider[p] || "";
      const primarySt = primaryId ? states.get(primaryId) : null;
      const primaryStamp = primarySt && primarySt.ctx ? JSON.stringify(primarySt.ctx) : "";
      const list = providerModelSets[p];
      const own = Object.create(null);   // 本供应商的（模型 → 源）；真另立了源才对外发布，否则渲染端走 byProvider 即可
      const seen = new Map();            // 上下文戳 → 附属源 id：上下文相同的模型共用同一个附属源
      let split = false;
      for (const m of list) {
        let id = primaryId;
        if (m !== list[0] && primaryId) {
          let ctx = null;
          try { ctx = (resolvedProviderSource(p, m) || {}).ctx || null; } catch (e) { ctx = null; }
          const stamp = ctx ? JSON.stringify(ctx) : "";
          if (stamp && stamp !== primaryStamp) {
            if (!seen.has(stamp)) seen.set(stamp, primaryId + "@" + sha16(p + "\u001f" + m).slice(0, 12));
            id = seen.get(stamp);
            rememberSource({ id, ctx });
            next.add(id);
            split = true;
          }
        }
        own[m] = id;
      }
      if (split) {
        for (const m of list) byProviderModel[p + "\u001f" + m] = own[m];
        splitList.push(p);
      }
    }
    for (const id of extraModelIds) if (!next.has(id)) retireSource(id);
    extraModelIds = next;
    modelSplitProviders = splitList;
  }
  function clearModelSources() {
    for (const key of Object.keys(providerModelSets)) delete providerModelSets[key];
    for (const key of Object.keys(byProviderModel)) delete byProviderModel[key];
    for (const id of extraModelIds) retireSource(id);
    extraModelIds = new Set();
    modelSplitProviders = [];
  }

  /* ---------- 周期引擎接线（A03 additive · 协议 §4.2/§4.4） ---------- */
  const muGenByStamp = new Map();   // 身份戳 → 进程内递增令牌；令牌不下发身份戳、不含凭据派生值
  let muGenSeq = 0;
  /* 代际令牌：身份戳 = 源 id + "|" + 账号稳定标识（qdAccountKeyOf 同源：JWT 用户声明派生，
   * OAuth 续期不变、换账号才变）缺失时回退凭据指纹。同戳恒返回同令牌。 */
  function modelUsageGeneration(st) {
    const fam = String(st.id).split(":")[0];
    let accountKey = "";
    try { accountKey = st.cred ? qdAccountKeyOf(fam, st.cred) : ""; } catch (e) { accountKey = ""; }
    const stamp = st.id + "|" + (accountKey || st.fingerprint || "");
    let g = muGenByStamp.get(stamp);
    if (!g) { muGenSeq += 1; g = "g" + muGenSeq; muGenByStamp.set(stamp, g); }
    return g;
  }
  /* entryView.modelUsage 组装：按 st.value 身份 + asOf 5 分钟桶缓存；桶未变且值未换直接复用，
   * 每拍 view 推送的热路径不做重活。 */
  function muViewOf(st, v) {
    const t = now();
    const bucket = Math.floor(t / 300000);
    const offStamp = st.official && st.official.data ? st.official.data.fetchedAtMs : 0;
    if (st.muCache && st.muStamp === st.value && st.muBucket === bucket && st.muOfficialStamp === offStamp) return st.muCache;
    const mu = buildModelUsagePeriods({ sourceId: st.id, adapterId: String(st.id).split(":")[0],
      entry: v, now: t, generation: modelUsageGeneration(st) });
    /* v788 additive：官方套餐消耗（bigmodel webToken 在场且拉取成功才有；旧渲染端判空忽略） */
    if (st.official && st.official.data) mu.officialPlan = st.official.data;
    st.muStamp = st.value; st.muBucket = bucket; st.muOfficialStamp = offStamp; st.muCache = mu;
    return mu;
  }
  function entryView(st) {
    const t = now();
    const a = adapterOf(st.id);
    const ttl = a && a.kind === "balance" ? TTL_BALANCE_MS : TTL_MS;
    const cfg = a ? ((j.secrets.sources || {})[secretsKeyOf(st.id, a.id)] || {}) : {};
    /* stale：过了 TTL，或适配器声明这份值是旧读数（如 magpie 卡带 error / readError 时随卡带的缓存窗口） */
    const v = { status: cfg.enabled === false ? "disabled" : st.status, reason: st.reason, fetchedAt: st.fetchedAt,
      stale: !!(st.fetchedAt && t - st.fetchedAt > ttl) || !!(st.value && st.value.staleReading === true), error: st.lastError };
    /* 等级与熔断（additive，旧渲染端判空不渲染）：tier 取适配器等级，复合源经 adapterOf 解析，缺 tier 按 experimental */
    v.tier = (a && a.tier) || "experimental";
    v.consecutiveFails = st.consecutiveFails || 0;
    v.circuitUntil = st.circuitUntil || 0;
    v.circuitOpen = isCircuitOpen(st, t);
    if (cfg.enabled === false) return v;
    v.busy = !!st.inFlight;
    if (st.value) {
      v.level = st.value.level;
      v.plan = st.value.plan || null;
      v.balance = st.value.balance || null;
      v.windows = st.value.windows;
      v.tools = st.value.tools;
      v.models = st.value.models;
      v.ledger = st.value.ledger || null;
      if (st.value.label) v.label = st.value.label;
      if (st.value.noReading === true) v.noReading = true;   // 空卡：没有可展示读数（tooltip「其他源」行不显示成有额度）
      if (st.value.kind) v.kind = st.value.kind;
      if (st.value.subscription) v.subscription = st.value.subscription;
      if (st.value.accessPeriod) v.accessPeriod = st.value.accessPeriod;   // 周期引擎订阅来源（A03 v1.2 additive）
      if (st.value.quotaSummary) v.quotaSummary = st.value.quotaSummary;
      /* 周期引擎（A03 additive）：源有值（ok/idle）时给 modelUsage；旧渲染端判空忽略 */
      if (v.status === "ok" || v.status === "idle") v.modelUsage = muViewOf(st, v);
    }
    return v;
  }

  /* ---------- v135 重置卡轮询器（独立链，账号族级） ----------
   * 端点在 ZCode API 基址 zcode.z.ai（宿主 dn(env, `${bP}/status`) 同款，与 OAuth token
   * 端点同源；实测 bigmodel.cn/api.z.ai 均 404 NOT_FOUND）。两族只差 X-Bigmodel-Authorization
   * 的凭据键（oauth:bigmodel / oauth:zai），各自持 OAuth+zcodejwttoken 才查该族。
   * apiKey-only 用户无此数据（reset 端点是宿主登录态契约）；失败保留最近成功值由 view 标
   * stale（同额度链口径），绝不构造假数据。 */
  const RESET_ORIGIN = "https://zcode.z.ai";
  const RESET_LIST_ORIGIN = "https://bigmodel.cn";
  const RESET_USE_PATH = "/api/v1/coding-plan/reset/use";   // 宿主 useCodingPlanReset 同族核销端点
  const AUTO_QUOTA_ORIGIN = "https://bigmodel.cn";          // 两段复核的实时额度来源（与 bigmodel 适配器同源同头）
  const RESET_FAMILIES = [
    { fam: "bigmodel", credKey: "oauth:bigmodel:access_token", listPath: "/api/biz/customer-package-reset/list?targetType=PERSONAL" },
    { fam: "zai", credKey: "oauth:zai:access_token" },
  ];
  const resetStates = new Map();
  function resetStateOf(fam) {
    let st = resetStates.get(fam);
    if (!st) {
      st = { status: "idle", value: null, fetchedAt: 0, listFetchedAt: 0, nextAt: 0, backoffIdx: 0,
        fingerprint: "", epoch: 0, inFlight: null, ctl: null, lastError: "" };
      resetStates.set(fam, st);
    }
    return st;
  }
  function resolveResetCred(famConf) {
    let raw = null;
    try { raw = j.readFile(j.credsPath); } catch (e) { return null; }
    /* 旧平铺键缺席回退新式登录态键（issue #391）；额度链已把旧键判死时按实例偏好新式键优先——与个人额度链
     * resolveCred 同款（j.altPreferredFams 由 03 适配器 fetchOne failover 写入）。2026-12-13 现场：宿主 4.x 只
     * 刷新新式键，旧键在 bigmodel.cn 被判「登录状态已过期」而 zcode.z.ai 的 reset/status 仍放行——重置卡链
     * 若照旧取旧键，自动核销第一步复核（额度端点）必得业务 401 → A 类冻结、核销请求发不出去，明细列表端点
     * 也静默失败。指纹跟随实际命中的信封：偏好翻转即视为凭据变化，syncResetCredential 作废在途结果并按新键
     * 重查。额度查询关闭时无人替本链判死旧键（照旧旧键优先，明细列表维持降级）。 */
    const altFirst = !!(j.altPreferredFams && j.altPreferredFams.has(famConf.fam));
    const hit = hostCredDecrypt(raw, famConf.fam, famConf.credKey, j.env, undefined, altFirst);
    if (!hit) return null;
    const oauthEnc = hit.enc;
    const oauth = hit.token;
    if (!oauth) return { decryptFailed: true, fingerprint: "host:" + sha16(oauthEnc) };
    if (!oauth.trim()) return null;
    const sel = teamSelectionOf(j, famConf.fam);
    if (sel) {
      /* 团队模式：targetType=TEAM 列表只认业务身份——业务 token + org/project，个人 zcodejwttoken 不参与 */
      return { oauth: oauth.trim(), team: sel,
        fingerprint: sha16(JSON.stringify([famConf.fam, sel.org, sel.project, oauthEnc])) };
    }
    const jwtEnc = raw["zcodejwttoken"];
    if (typeof jwtEnc !== "string" || !jwtEnc) return null;
    const jwt = decryptValue(jwtEnc, deriveCipherKey(j.env));
    if (!jwt || !jwt.trim()) return { decryptFailed: true, fingerprint: "host:" + sha16(oauthEnc + "\n" + jwtEnc) };
    return { oauth: oauth.trim(), jwt: jwt.trim(), fingerprint: sha16(JSON.stringify([oauthEnc, jwtEnc])) };
  }
  /* 关闭门控时清除整个独立链；view/sourcesConfig 不发回调，避免推送时递归。 */
  function resetGateOpen() {
    if (resetOn()) return true;
    for (const st of resetStates.values()) {
      st.epoch += 1;
      if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    }
    resetStates.clear();
    return false;
  }
  /* 在推送前或发请求前复核凭据；身份变化时清除旧账户值并废弃在途结果。 */
  function syncResetCredential(st, cred) {
    const fingerprint = cred && !cred.decryptFailed && cred.oauth && (cred.jwt || cred.team) ? cred.fingerprint : "";
    const error = cred && cred.decryptFailed ? "credential decrypt failed" : "";
    if (fingerprint === st.fingerprint && (fingerprint || (st.status === "not_configured" && st.lastError === error))) return false;
    st.epoch += 1;
    if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    Object.assign(st, { ctl: null, inFlight: null, value: null, fetchedAt: 0, listFetchedAt: 0,
      fingerprint, backoffIdx: 0, nextAt: 0, status: fingerprint ? "idle" : "not_configured", lastError: error });
    return true;
  }
  function tickReset(force) {
    if (!resetGateOpen()) return;
    const t = now();
    for (const famConf of RESET_FAMILIES) {
      if (!resetGateOpen()) return;
      const st = resetStateOf(famConf.fam);
      let cred = resolveResetCred(famConf);
      const changed = syncResetCredential(st, cred);
      if (changed && onUpdate) onUpdate();
      if (!resetGateOpen() || resetStates.get(famConf.fam) !== st) return;
      if (!st.fingerprint || st.inFlight) continue;
      if (changed && onUpdate) {   // 回调可能同步更换或撤销凭据
        cred = resolveResetCred(famConf);
        if (syncResetCredential(st, cred)) { onUpdate(); continue; }
      }
      if (!force && t < st.nextAt) continue;
      if (!force && st.status === "auth_failed") continue;
      if (!cred.team) {
        const exp = jwtExpMs(cred.jwt);
        if (exp && exp - t < EXP_SOON_MS) { st.nextAt = t + EXP_RETRY_MS; continue; }   // JWT 临期不发请求（个人链）
      }
      st.epoch += 1;
      const ep = st.epoch;
      const ctl = new AbortController();
      st.ctl = ctl;
      const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, FETCH_TIMEOUT_MS);
      if (kill && typeof kill.unref === "function") kill.unref();
      if (ctl.signal && typeof ctl.signal.addEventListener === "function") {
        ctl.signal.addEventListener("abort", () => clearTimeout(kill), { once: true });
      }
      let listAttempted = false;   // 个人链列表增强按 RESET_LIST_TTL_MS 计时（尝试即计时；v361 起独立计时，现与 status 同节奏）
      let listFailed = false;      // 本轮尝试了列表但未取到（传输失败/形状变化）：沿用旧 list 防天窗
      const p = (async () => {
        if (cred.team) {
          /* 团队模式：个人 reset/status 不适用，只打 targetType=TEAM 列表（成员可用的卡）。
           * 鉴权与配额链同款=项目 PAT（ensureTeamPat 换取并缓存）；值形与个人链对齐
           * （fiveHour/week 仅存未过期可用卡），供徽标同款消费。 */
          const pat = await ensureTeamPat(j, famConf.fam, cred.team, cred.oauth, ctl);
          const teamList = await j.http.getJson(RESET_LIST_ORIGIN + "/api/biz/customer-package-reset/list?targetType=TEAM", {
            authorization: pat,
            "Bigmodel-Organization": cred.team.org,
            "Bigmodel-Project": cred.team.project,
            "set-language": "zh",
          }, ctl);
          const parsed = normalizeResetList(teamList, now());
          if (!parsed || !parsed.list) throw qErr("parse_error", "invalid team reset list");
          const live = (cards) => (cards || []).filter((c) => c && c.available !== false &&
            typeof c.expireAt === "number" && c.expireAt > now()).map((c) => ({ expireAt: c.expireAt, grantType: c.grantType || "" }));
          return { fiveHour: live(parsed.list.fiveHour), week: live(parsed.list.weekly), list: parsed.list };
        }
        const body = await j.http.getJson(RESET_ORIGIN + RESET_PATH, {
          authorization: /^Bearer\s/i.test(cred.jwt) ? cred.jwt : "Bearer " + cred.jwt,
          "X-Bigmodel-Authorization": cred.oauth,   // 宿主契约：裸 token，不套 Bearer
          "Bigmodel-Target-Type": "PERSONAL",
        }, ctl);
        const value = normalizeResetStatus(body, now());
        if (famConf.listPath && resetListOn() &&
            (force || t - st.listFetchedAt >= RESET_LIST_TTL_MS)) {
          /* 网页控制台列表端点：补充近 7 天过期卡与上次重置时间（status 无过期历史）。
           * 与 subscription 同款可选并行——失败/形状变化静默降级，不影响 status 主链。
           * 列表与 status 同节奏（RESET_LIST_TTL_MS = RESET_TTL_MS）：
           * 徽标张数读 status、tooltip 明细读 list，status 到期重查的同一轮必打列表，两边同轮落库；
           * TTL 内的 poke 轮只刷 status，force 仍必打；团队分支不走这里（团队 list 就是主链）。 */
          listAttempted = true;
          const listBody = await j.http.maybeGetJson(RESET_LIST_ORIGIN + famConf.listPath,
            { authorization: cred.oauth, "set-language": "zh" }, ctl);
          const extra = listBody ? normalizeResetList(listBody, now()) : null;
          if (extra) {
            value.list = extra.list;
            if (extra.lastFiveHour) value.lastFiveHour = extra.lastFiveHour;
            if (extra.lastWeek) value.lastWeek = extra.lastWeek;
          } else {
            listFailed = true;
          }
        }
        return value;
      })().then((value) => {
        if (!resetGateOpen() || resetStates.get(famConf.fam) !== st || ep !== st.epoch) return;
        if (syncResetCredential(st, resolveResetCred(famConf))) { if (onUpdate) onUpdate(); return; }
        /* 列表增强按 RESET_LIST_TTL_MS 刷新：本轮未打列表（TTL 内 poke 轮）或尝试失败（listFailed）
         * 时沿用上一轮的 list/上次重置时间，否则这一轮 status 重查会把深度信息清掉，tooltip 开天窗；
         * 业务如实返回的空列表（extra 非 null）不沿用。仅限个人链——团队分支每轮 list 都是新鲜抓取
         * （listAttempted 恒 false），sticky 会把它冻结在首次抓取，tooltip 与 badge 张数从此不一致。 */
        if (!cred.team && (!listAttempted || listFailed) && st.value) {
          if (st.value.list) value.list = st.value.list;
          if (st.value.lastFiveHour) value.lastFiveHour = st.value.lastFiveHour;
          if (st.value.lastWeek) value.lastWeek = st.value.lastWeek;
        }
        st.value = value;
        /* 三个时刻同源：RESET_LIST_TTL_MS = RESET_TTL_MS 时「status 到期」恒推出「列表到期」；
         * 分两次取时钟会在边界毫秒上让列表隔一轮（tick 恰等于 nextAt 而 listFetchedAt 晚 1ms）。 */
        const doneAt = now();
        st.fetchedAt = doneAt;
        st.status = "ok";
        st.lastError = "";
        st.backoffIdx = 0;
        st.nextAt = doneAt + RESET_TTL_MS;
        if (listAttempted) st.listFetchedAt = doneAt;
        if (famConf.fam === "bigmodel") maybeAutoReset("reset_settle");   // 自动核销评估
      }).catch((e) => {
        if (!resetGateOpen() || resetStates.get(famConf.fam) !== st || ep !== st.epoch) return;
        if (syncResetCredential(st, resolveResetCred(famConf))) { if (onUpdate) onUpdate(); return; }
        const code = e && e.code || "network_error";
        st.lastError = String(e && e.message || code).slice(0, 120);
        st.status = code;
        if (code === "auth_failed") st.nextAt = Infinity;   // 冻结到凭据指纹变化
        else if (code === "parse_error") st.nextAt = now() + RESET_PARSE_BACKOFF_MS;
        else if (code === "rate_limited") st.nextAt = now() + (e.retryAfterMs || 60 * 1000);
        else st.nextAt = now() + BACKOFF_MS[Math.min(st.backoffIdx++, BACKOFF_MS.length - 1)];
        log("quota reset:", famConf.fam, code, st.lastError);
      }).finally(() => {
        clearTimeout(kill);
        if (!resetGateOpen() || resetStates.get(famConf.fam) !== st || st.inFlight !== p) return;
        st.inFlight = null;
        st.ctl = null;
        if (onUpdate) onUpdate();
      });
      st.inFlight = p;
    }
  }
  /* v361 事件触发的软强刷：渲染端在窗口恢复可见时发 quota-poke（v616 起新渲染端悬停走下方 pokeHover，旧端降级仍落入本链）。
   * 与 force（chip 点击 refresh()）不同——只唤醒处于 ok 态且数据已旧于 RESET_POKE_GAP_MS
   * 的族（置 nextAt=0 借 tickReset 既有守卫拉新）：失败态（网络退避/rate retry-after/
   * parse 15min）与 auth 冻结族一律不唤醒，退避与冻结语义完全不被事件越过；未首发族
   * （idle，nextAt 本就是 0）也交给泵 tick，不占 poke 名额。返回实际唤醒的族数（门控关闭=0）。 */
  function pokeReset() {
    if (!resetGateOpen()) return 0;
    const t = now();
    let poked = 0;
    for (const st of resetStates.values()) {
      if (st.status !== "ok") continue;
      if (!st.fingerprint || st.inFlight) continue;   // ok 态下 fingerprint 必非空：纵深防御，防后续守卫组合演化漏保护
      if (t - st.fetchedAt < RESET_POKE_GAP_MS) continue;
      st.nextAt = 0;
      poked += 1;
    }
    if (poked) tickReset(false);
    return poked;
  }
  /* v616 悬停查看即拉新（用户规格：额度 chip 或重置卡徽标的 tooltip 弹出时立即更新一次，1 分钟防抖）。
   * 渲染端两处 tooltip 入口发 quota-poke 带 reason:"hover"，主桥分流到本函数。与 pokeReset 的差异：
   * ①60 秒「事件」节流（HOVER_POKE_GAP_MS，与数据龄无关）——节流先行：门关早退不消耗窗口，
   *   无可唤醒源（门开）消耗窗口；悬停重复触发（tooltip 开着时泵推送反复走到 show 入口）
   *   与两 chip 交替悬停共用同一窗口；
   * ②同时唤醒额度适配器源（activeSet 内 ok 态）与重置卡族，置 nextAt=0 后立即 tick(false) 拉新。
   * 唤醒纪律与 pokeReset 完全一致：失败态（网络退避/rate retry-after/parse）、auth 冻结、在途、
   * disabled 一律不唤醒——事件不越过退避与冻结；点击 chip 的 force 语义不变。
   * lastHoverPokeAt 是 createQuotaClient 闭包级状态：热换重建归零（首个悬停可立即拉新，无害）。返回实际唤醒数（节流内=0）。 */
  let lastHoverPokeAt = 0;
  function pokeHover() {
    const qOn = quotaOn(), rOn = resetGateOpen();
    if (!qOn && !rOn) return 0;
    const t = now();
    if (t - lastHoverPokeAt < HOVER_POKE_GAP_MS) return 0;
    lastHoverPokeAt = t;
    let poked = 0;
    if (qOn) for (const { st } of activeSet().values()) {
      if (st.status !== "ok" || !st.fingerprint || st.inFlight) continue;   // 与 pokeReset 同款纵深防御
      st.nextAt = 0;
      poked += 1;
    }
    if (rOn) for (const st of resetStates.values()) {
      if (st.status !== "ok" || !st.fingerprint || st.inFlight) continue;
      st.nextAt = 0;
      poked += 1;
    }
    if (poked) tick(false);
    return poked;
  }

  /* ---------- 自动使用 5 小时重置卡（auto-reset-card.md（git 历史），显式 opt-in，默认关） ----------
   * 决策纯函数与配置规范化在 05-auto-reset.cjs；本节持状态与执行器。端点为宿主同族
   * POST /api/v1/coding-plan/reset/use（body 只有 idempotency_key + reset_type，服务端
   * 自选卡），鉴权与 reset/status 完全同款（resolveResetCred 产物）。配置自读
   * runtimeDir/config.json 的 auto_reset_card 键（只读 + mtime/size 缓存，损坏 fail-closed）；
   * 两段复核：命中后实时重查额度与 status，
   * 复跑 evaluateAutoReset 仍命中才 POST——绝不拿缓存烧卡。 */
  const autoCfgRead = createAutoResetConfigReader(() => (o.runtimeDir || ""), readFile);   // 直接读 o：j 上无 runtimeDir（切片沙箱/旧装配缺省禁用，fail-closed）
  const autoSt = { inFlight: 0, inFlightSeq: 0, ctl: null, disposed: false, cooldownUntil: 0,
    frozen: false, frozenReason: "", consecFails: 0, nextRetryAt: 0, idemKey: "",
    lastDecision: null, lastResult: null, log: [], pendingOk: null,
    seenResetsAt: 0, seenUsedAt: 0,   // 外部重置同步的观察锚（只前进；热换随实例清零，首见重学）
    cfgEnabled: false, reopenArmed: false };   // v623：开关翻转解冻的边沿状态（cfgEnabled=上一拍是否开启；reopenArmed=关过待解冻）
  const ARC_LOG_CAP = 100;
  /* v613 记录日志（设置弹框排查用）：本地环 100 条，仅事件种类/当时 percent/短说明——无凭据、无幂等键、
   * 无服务端 id（同 view 隐私边界）；v619 降噪：只记使用前后与异常（命中/成功/复核凭据否决/失败/冻结解冻），
   * 三条件未达的节拍跳过不记（每拍都跳会刷屏，用户实拍 30 条全是「已用未达阈值」）。
   * 返回条目引用：核销成功行随后就地补 bf（重置前剩余），首次新鲜结算再补 af（重置后剩余）。
   * 落盘：环存 runtimeDir/arc-log.json（与 config.json 同目录），重启/热换后记录延续——每次记事件同步
   * 整环写回（tmp+rename 原子换、0600；调用点全是小时级事件，同步写免去丢尾与异步测试不确定性），
   * 任何失败静默吞掉：持久化只是排查增强，绝不影响核销主链；装配时读回播种（形状不对的条目剔除、
   * 截尾到上限，fail-open）；无 runtimeDir（切片沙箱/旧装配）退化为纯内存，缺目录只是少历史不碍功能。 */
  const arcLogPath = o.runtimeDir ? o.runtimeDir + "/arc-log.json" : "";
  function arcLogLoadEntry(e) {   // 读回逐条过滤：文件可能被手改/截断，形状越界直接丢弃
    if (!e || typeof e !== "object" || !Number.isFinite(e.at) || typeof e.k !== "string") return null;
    const out = { at: e.at, k: e.k.slice(0, 24), p: Number.isFinite(e.p) ? e.p : null,
      x: typeof e.x === "string" ? e.x.slice(0, 80) : "" };
    let n = 0;
    for (const ek of Object.keys(e)) {   // 附加键（via/ce/w/bf/af…）照写入侧回灌：字符串截 80、数字须有限，其余丢弃
      if (ek in out || n >= 8) continue;
      const v = e[ek];
      if (typeof v === "string") { out[ek] = v.slice(0, 80); n += 1; }
      else if (typeof v === "number" && Number.isFinite(v)) { out[ek] = v; n += 1; }
    }
    return out;
  }
  function arcPersist() {
    if (!arcLogPath) return;
    try {
      const tmp = arcLogPath + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(autoSt.log), { mode: 0o600 });
      fs.renameSync(tmp, arcLogPath);
    } catch (e) { }
  }
  if (arcLogPath) {   // 启动读回：损坏/缺失按空环
    try {
      const raw = JSON.parse(fs.readFileSync(arcLogPath, "utf8"));
      if (Array.isArray(raw)) autoSt.log = raw.map(arcLogLoadEntry).filter(Boolean).slice(-ARC_LOG_CAP);
    } catch (e) { }
  }
  function arcLog(kind, percent, detail, extra) {
    const e = { at: now(), k: String(kind).slice(0, 24), p: typeof percent === "number" && Number.isFinite(percent) ? percent : null,
      x: String(detail || "").slice(0, 80) };
    if (extra && typeof extra === "object") for (const ek of Object.keys(extra)) e[ek] = extra[ek];   // v633：目标卡到期时间 ce / 额度窗口 w
    autoSt.log.push(e);
    if (autoSt.log.length > ARC_LOG_CAP) autoSt.log.splice(0, autoSt.log.length - ARC_LOG_CAP);
    arcPersist();
    return e;
  }
  function autoRestoreFill(value) {   // v619：核销成功后首次新鲜 bigmodel 结算，把重置后剩余百分比补进成功行
    const e = autoSt.pendingOk;
    if (!e) return;
    const pct = value && value.windows && value.windows.fiveHour && typeof value.windows.fiveHour.percent === "number" ? value.windows.fiveHour.percent : null;
    if (pct === null) return;
    e.af = 100 - pct;
    autoSt.pendingOk = null;
    arcPersist();   // af 同为 push 后就地补：补完再落盘，磁盘始终镜像内存环
  }
  function autoRawCfg() {   // v621：配置损坏时的回填用——5 个数值键的原始值白名单（无凭据无关字段）
    const p = o.runtimeDir ? o.runtimeDir + "/config.json" : "";
    if (!p) return null;
    try {
      let obj = readFile(p);
      if (typeof obj === "string") obj = JSON.parse(obj);
      const raw = obj && typeof obj === "object" ? obj.auto_reset_card : null;
      if (!raw || typeof raw !== "object") return null;
      const out = {};
      for (const k of ["min_used_percent", "max_card_expire_min", "expire_gate_mode", "cooldown_min", "high_water_poll_sec"]) {   // min_reset_remain_min 随参数移除
        if (raw[k] !== undefined) out[k] = raw[k];
      }
      return out;
    } catch (e) { return null; }
  }
  function autoQuotaSnapshot(t) {
    const st = states.get("bigmodel");
    if (!st) return null;
    return { status: st.status, stale: !!(st.fetchedAt && t - st.fetchedAt > TTL_MS),
      credSource: st.cred ? st.cred.source : "", isTeam: !!(st.ctx && st.ctx.team),
      fiveHour: st.value && st.value.windows ? st.value.windows.fiveHour || null : null };
  }
  function autoResetSnapshot(t) {
    const famConf = RESET_FAMILIES[0];
    const st = resetStates.get(famConf.fam);
    const cred = resolveResetCred(famConf);
    return {
      status: st ? st.status : "idle",
      stale: !!(st && st.fetchedAt && t - st.fetchedAt > RESET_TTL_MS),
      isTeam: !!(cred && cred.team), hasOauthJwt: !!(cred && !cred.decryptFailed && cred.oauth && cred.jwt),
      cards: st && st.value ? st.value.fiveHour || [] : [],
      lastUsedAt: st && st.value && st.value.lastUsedAt ? st.value.lastUsedAt : 0,
    };
  }
  /* 自动核销保活：auto_reset_card 开启、两开关都开、且本机有
   * BigModel 个人 OAuth + zcodejwttoken 时，即使焦点 pane 已切到别的模型也继续轮询 bigmodel
   * 额度源——否则「卡快到期就烧掉」在换模型时静默失效（2026-12-04 真机实证：切到 MiniMax 后
   * bigmodel 源被 deactivateSource 撤销，判定恒 stale_data）。⚙ 显式禁用（enabled:false）与
   * quota_enabled / reset_badge_enabled 关闭一律不保活；团队模式与无宿主 OAuth 不保活。 */
  function autoKeepAliveBigmodel() {
    if (autoSt.disposed) return false;
    const cfg = autoCfgRead();
    autoCfgEdge(cfg);   // v623：开关翻转的边沿处理（见该函数注释——必须挂这个不依赖结算成功的入口）
    if (cfg.enabled !== true || !quotaOn() || !resetOn()) return false;
    const cred = resolveResetCred(RESET_FAMILIES[0]);
    return !!(cred && !cred.decryptFailed && cred.oauth && cred.jwt && !cred.team);
  }
  function autoThaw() {   // 凭据变化或开关重开时重置止损态（A 类解冻契约，spec §4）
    if (autoSt.frozen || autoSt.consecFails || autoSt.nextRetryAt) arcLog("thaw");
    autoSt.frozen = false; autoSt.frozenReason = ""; autoSt.consecFails = 0;
    autoSt.nextRetryAt = 0; autoSt.idemKey = "";
  }
  /* v623：开关翻转的边沿处理——只做状态维护，不推帧、不触发执行。观察到「开启→关闭」只记一笔（reopenArmed），
   * 下一次观察到「关闭→开启」才解冻：spec §4「开关重开解冻」的无条件版（关闭期间若有在途核销补写了冻结，也一并解掉）。
   * 必须挂在 autoKeepAliveBigmodel：它在 activeSet() 里，tick() 与 view() 每拍必经，不依赖任何源结算成功。
   * 只挂在 maybeAutoReset 上不够：那个函数只在结算成功后被调，开关关闭期间保活失效、bigmodel 源不再轮询时，
   * 「关过」这个状态根本没机会被观察到，重开后边沿丢失，冻结就一直留着（R2 审查 MINOR）。幂等：重复调用无副作用。 */
  function autoCfgEdge(cfg) {
    if (autoSt.disposed) return;
    if (autoSt.cfgEnabled && cfg.enabled !== true) autoSt.reopenArmed = true;   // 记下「关过」
    if (autoSt.reopenArmed && cfg.enabled === true) { autoSt.reopenArmed = false; autoThaw(); }   // 开关重开：解冻（spec §4）
    autoSt.cfgEnabled = cfg.enabled === true;
  }
  /* 外部重置同步（12-07 用户报告「自动使用 5 小时重置卡后两张 chip 不刷新」）：5 小时重置卡不止本引擎会
   * 核销——宿主自己的 autoplay 也会（真机实证：宿主核销后弹「5 小时额度已重置」，本插件额度链靠高水位
   * 快查 25 秒后碰巧自愈、reset 链按 2 分钟 TTL 滞后 150 秒，横幅出现时重置卡 chip 与套餐额度 chip 仍是
   * 旧值）。我们自己核销成功本就有 nextAt=0 强刷两条链，外部核销缺同样的钩子。任一条链先观察到重置证据，
   * 就把另一条按需唤醒：
   *   额度源 resetsAt 前跳超 SLACK（翻窗：被核销或自然滚动）→ 唤醒 reset 链（其数据早于本次结算才唤）；
   *   reset 链 lastUsedAt 出现新值（有人核销了卡）→ 唤醒 bigmodel 额度源（其数据早于核销时刻才唤）。
   * 唤醒纪律对齐 pokeReset：只唤 ok 态（网络退避/rate/parse/auth 冻结的语义不被事件越过）；在途由既有
   * inFlight 守卫拦下；seen 只前进，同一事件至多各唤一次，互唤必收敛（唤起的结算再进来时 seen 已更新、
   * 数据已新鲜）。挂在 maybeAutoReset 顶部：它是两条链结算的唯一交汇点，且早退（configError/退避/冷却）
   * 都不影响 chip 一致性。与是否启用自动核销无关——展示层一致性是通用行为，零稳态新增请求。 */
  function autoSyncExternalReset(q, r) {
    const qs = states.get("bigmodel");
    const rs = resetStates.get(RESET_FAMILIES[0].fam);
    if (q && q.status === "ok" && q.fiveHour && typeof q.fiveHour.resetsAt === "number" &&
        Number.isFinite(q.fiveHour.resetsAt)) {
      if (autoSt.seenResetsAt && q.fiveHour.resetsAt > autoSt.seenResetsAt + AUTO_RESTART_SLACK_MS &&
          rs && rs.status === "ok" && rs.fetchedAt && qs && qs.fetchedAt && rs.fetchedAt < qs.fetchedAt) {
        rs.nextAt = 0;
        tickReset();
      }
      autoSt.seenResetsAt = q.fiveHour.resetsAt;
    }
    if (r && r.status === "ok" && r.lastUsedAt > 0 && r.lastUsedAt > autoSt.seenUsedAt) {
      autoSt.seenUsedAt = r.lastUsedAt;   // 先记账再唤醒：同一 lastUsedAt 值至多唤一次（也挡服务端时钟略超前时的重复唤）
      /* 新鲜度门两端都用本地时钟（与上面 resetsAt 分支对称）：额度数据不早于 reset 链这次观察才视为已新鲜，
       * 服务端钟滞后不会漏唤（lastUsedAt 是服务端时间，跨钟直接比会漏）；代价是额度恰已新鲜时多一次幂等拉取。 */
      if (qs && qs.status === "ok" && qs.fetchedAt && rs && rs.fetchedAt && qs.fetchedAt < rs.fetchedAt) {
        qs.nextAt = 0;
        tick();
      }
    }
  }
  function maybeAutoReset(trigger) {
    if (autoSt.disposed || autoSt.inFlight) return;
    const cfg = autoCfgRead();
    const t = now();
    const q = autoQuotaSnapshot(t), r = autoResetSnapshot(t);   // 上提快照：外部重置同步与判定共用同一份
    autoSyncExternalReset(q, r);
    /* 配置损坏（阈值越界/不可读）也是一次判定：照常落 lastDecision（reason=config_error）并停下——不落的话
     * 视图里「最近决策」会停在上一拍的结果（存量 max=0 真机实证）。v623：排在退避早退之前，B/C 类退避窗
     * （最长 10 分钟）内配置变坏时这段也走得到。帧不在这里另推：两个调用点结算后各有一次常规推帧
     * （settleOk / tickReset 的 finally），视图字段都是现算的。 */
    if (cfg.configError) {
      autoSt.lastDecision = { at: t, trigger: trigger || "", ok: false, reason: "config_error",
        percent: null, resetRemainMs: null, cardRemainMs: null };
      return;
    }
    if (now() < autoSt.nextRetryAt) return;
    const input = { cfg, nowMs: t, quotaOn: quotaOn(), resetOn: resetOn(),
      quota: q, reset: r,
      guard: { cooldownUntil: autoSt.cooldownUntil, frozen: autoSt.frozen, inFlight: !!autoSt.inFlight } };
    const d = evaluateAutoReset(input);
    if (d.ok) arcLog("hit", d.decision.percent, "", { ce: t + (d.decision.cardRemainMs || 0), w: "5h", via: d.decision.via });   // v619 降噪：只记使用前后与异常，节拍跳过（三条件未达）不记；v633：附目标卡到期与窗口；via=命中的那条规则
    autoSt.lastDecision = { at: t, trigger: trigger || "", ok: d.ok === true, reason: d.reason || "",
      percent: d.decision ? d.decision.percent : null,
      resetRemainMs: d.decision ? d.decision.resetRemainMs : null,
      cardRemainMs: d.decision ? d.decision.cardRemainMs : null };
    if (!d.ok) return;
    const cred = resolveResetCred(RESET_FAMILIES[0]);
    if (!cred || cred.decryptFailed || cred.team || !cred.oauth || !cred.jwt) {   // 评估已过，执行前再验一次；缺失可观测（不计数）
      autoSt.lastResult = { ok: false, at: t, veto: "cred_unavailable" };
        arcLog("veto", null, "cred_unavailable");
      if (onUpdate) onUpdate();
      return;
    }
    const exp = jwtExpMs(cred.jwt);
    if (exp && exp - t < EXP_SOON_MS) return;   // JWT 临期不发（同 reset 主链纪律）
    fireAutoReset(d.decision, cfg, cred);
  }
  async function fireAutoReset(decision, cfg, cred) {
    const ep = ++autoSt.inFlightSeq;
    autoSt.inFlight = ep;
    if (!autoSt.idemKey) autoSt.idemKey = crypto.randomUUID();   // C 类不确定失败保留同键重试（宿主 autoplay 同款）
    const idemKey = autoSt.idemKey;
    const ctl = new AbortController();
    autoSt.ctl = ctl;
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, AUTO_USE_TIMEOUT_MS);
    if (kill && typeof kill.unref === "function") kill.unref();
    try {
      const qBody = await j.http.getJson(AUTO_QUOTA_ORIGIN + QUOTA_PATH, { authorization: cred.oauth }, ctl);
      const qv = normalizeQuotaBody(qBody);
      const rBody = await j.http.getJson(RESET_ORIGIN + RESET_PATH, {
        authorization: /^Bearer\s/i.test(cred.jwt) ? cred.jwt : "Bearer " + cred.jwt,
        "X-Bigmodel-Authorization": cred.oauth,   // 宿主契约：裸 token，不套 Bearer
        "Bigmodel-Target-Type": "PERSONAL",
      }, ctl);
      const rv = normalizeResetStatus(rBody, now());
      const cfg2 = autoCfgRead();
      const d2 = evaluateAutoReset({
        cfg: cfg2, nowMs: now(), quotaOn: quotaOn(), resetOn: resetOn(),
        quota: { status: "ok", stale: false, credSource: "host", isTeam: false,
          fiveHour: qv && qv.windows ? qv.windows.fiveHour || null : null },
        reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
          cards: rv.fiveHour || [], lastUsedAt: rv.lastUsedAt || 0 },
        guard: { cooldownUntil: autoSt.cooldownUntil, frozen: autoSt.frozen, inFlight: false },
      });
      if (!d2.ok) {   // 复核否决（数据已不满足）：本地否决不是上游错误，弃键不计失败；数据自愈清失败计数
        autoSt.lastResult = { ok: false, at: now(), veto: d2.reason };
        arcLog("veto", d2.decision ? d2.decision.percent : null, d2.reason);
        autoSt.idemKey = "";
        autoSt.consecFails = 0;
        if (onUpdate) onUpdate();
        return;
      }
      const cred2 = resolveResetCred(RESET_FAMILIES[0]);   // POST 前重解析：凭据已变化按本地否决处理（弃键不计失败，spec §4）
      if (!cred2 || cred2.decryptFailed || cred2.team || !cred2.oauth || !cred2.jwt || cred2.fingerprint !== cred.fingerprint) {
        autoSt.lastResult = { ok: false, at: now(), veto: "cred_changed" };
        arcLog("veto", null, "cred_changed");
        autoSt.idemKey = "";
        if (onUpdate) onUpdate();
        return;
      }
      const useRes = await j.http.post(RESET_ORIGIN + RESET_USE_PATH, {
        authorization: /^Bearer\s/i.test(cred2.jwt) ? cred2.jwt : "Bearer " + cred2.jwt,
        "X-Bigmodel-Authorization": cred2.oauth,   // 用复验后的 cred2：指纹算法未来变化也不会静默带上旧 jwt
        "Bigmodel-Target-Type": "PERSONAL",
        "content-type": "application/json",
      }, ctl, JSON.stringify({ idempotency_key: idemKey, reset_type: "FIVE_HOUR" }));
      if (!useRes || typeof useRes !== "object" || (useRes.code !== 0 && useRes.code !== 200) || useRes.success === false ||
          !useRes.data || typeof useRes.data !== "object" || useRes.data.used !== true) {
        throw qErr("use_rejected", String(useRes && useRes.msg || "invalid use envelope").slice(0, 80), { envelope: useRes || null });
      }
      /* 成功：冷却 + 摘要（无凭据/无服务端 id）+ 立即强刷两条链（冷却已设，随后评估只会 skip） */
      autoSt.cooldownUntil = now() + Math.max(1, cfg2.cooldownMin) * 60000;
      autoSt.consecFails = 0;
      autoSt.nextRetryAt = 0;
      autoSt.idemKey = "";
      autoSt.lastResult = { ok: true, at: now(), resetType: "FIVE_HOUR" };
      const qs = states.get("bigmodel");
      if (qs) qs.nextAt = 0;
      const rs = resetStates.get(RESET_FAMILIES[0].fam);
      if (rs) rs.nextAt = 0;
      tick();
      log("quota auto-reset: 5h reset card used");
        autoSt.pendingOk = arcLog("ok", decision && decision.percent, "", { ce: now() + ((decision && decision.cardRemainMs) || 0), w: "5h", via: decision && decision.via });
        if (autoSt.pendingOk && decision && typeof decision.percent === "number") { autoSt.pendingOk.bf = 100 - decision.percent; arcPersist(); }   // 重置前剩余（push 后就地补，补完再落盘）
    } catch (e) {
      if (autoSt.disposed) return;
      const cls = classifyAutoUseFailure(e);
      const t = now();
      if (cls === "A") {
        autoSt.frozen = true;
        autoSt.frozenReason = String(e && e.message || "auth").slice(0, 80);
        autoSt.idemKey = "";
        autoSt.nextRetryAt = 0;
        autoSt.lastResult = { ok: false, at: t, frozen: true, reason: autoSt.frozenReason };
        arcLog("freeze", null, autoSt.frozenReason);
      } else if (cls === "B") {
        autoSt.idemKey = "";
        autoSt.consecFails = 0;
        autoSt.nextRetryAt = t + AUTO_RETRY_BASE_MS;
        autoSt.lastResult = { ok: false, at: t, reason: "card_unavailable" };
        arcLog("fail", decision && decision.percent, "B:card_unavailable");
        const qs = states.get("bigmodel");
        if (qs) qs.nextAt = 0;
        const rs = resetStates.get(RESET_FAMILIES[0].fam);
        if (rs) rs.nextAt = 0;   // 卡状态已变：立即刷 status 重判
        tick();
      } else {   // C：同幂等键退避重试；连续失败计数 → 10min → 3 次冻结止损
        autoSt.consecFails += 1;
        if (autoSt.consecFails >= AUTO_CONSEC_FAILS_FREEZE) {
          autoSt.frozen = true;
          autoSt.frozenReason = "consecutive failures";
          autoSt.idemKey = "";
          autoSt.nextRetryAt = 0;
        } else {
          autoSt.nextRetryAt = t + (autoSt.consecFails >= 2 ? AUTO_GIVEUP_MS : AUTO_RETRY_BASE_MS);
        }
        autoSt.lastResult = { ok: false, at: t, reason: "network_or_unknown" };
        arcLog("fail", null, "C:" + (e && e.code || "unknown"));
      }
      log("quota auto-reset: use failed", cls, autoSt.lastResult.reason);
    } finally {
      clearTimeout(kill);
      if (autoSt.inFlight === ep) { autoSt.inFlight = 0; autoSt.ctl = null; }
    }
  }
  function autoHighWaterCall() {
    const cfg = autoCfgRead();
    const t = now();
    const q = autoQuotaSnapshot(t);
    const rs = autoResetSnapshot(t);
    const cooldownActive = t < autoSt.cooldownUntil ||
      (rs.lastUsedAt > 0 && t - rs.lastUsedAt < Math.max(1, cfg.cooldownMin) * 60000);
    return autoHighWaterPollMs(cfg, t, q && q.fiveHour ? q.fiveHour.percent : null, rs.cards,
      autoSt.frozen || !!autoSt.inFlight || t < autoSt.nextRetryAt || !rs.hasOauthJwt || rs.isTeam, cooldownActive,
      q && q.fiveHour ? q.fiveHour.resetsAt : null);
  }
  function autoResetView() {
    const cfg = autoCfgRead();
    return { enabled: cfg.enabled === true, frozen: autoSt.frozen,
      frozenReason: autoSt.frozenReason || "", configError: cfg.configError || "",
      cooldownSec: Math.max(0, Math.ceil((autoSt.cooldownUntil - now()) / 1000)),
      /* v613 设置 UI 回填用数值摘要（加法；clamped 归一值，无凭据）。
       * v621：配置损坏时改为下发**原始**配置值（autoRawCfg）——钳位后的值（如存量 max=0 被钳成 1）
       * 会让面板显示一个「看起来合法」的数、掩盖真实配置；原值（那个 0）配 configError 提示，
       * 用户一眼知道错在哪、改成合法值保存即可。 */
      cfg: cfg.configError ? autoRawCfg() : { min_used_percent: cfg.minUsedPercent,
        max_card_expire_min: cfg.maxCardExpireMin, expire_gate_mode: cfg.expireGateMode, cooldown_min: cfg.cooldownMin, high_water_poll_sec: cfg.highWaterPollSec },
      lastDecision: autoSt.lastDecision, lastResult: autoSt.lastResult, log: autoSt.log.slice() };
  }

  const client = {
    tick,
    refresh() {   // 用户显式刷新：越过 v2 密钥冷却/失配限频；官方 MCP 日额度顺带刷新一次：manual 模式越过 TTL，仍受退避 / retry-after / 冻结约束
      v2KeyRetryNow();
      const started = tick(true) > 0;
      try { const p = qd.refreshMcpUsage("manual", false); if (p && typeof p.catch === "function") p.catch(() => { }); } catch (e) { }
      return started;
    },
    /* 套餐额度消耗明细：只读动作统一入口（主桥 quota-detail-* 前缀转发到这里；io 注入 Python 与路径） */
    detailRequest(req, io) { return qd.detailRequest(req, io); },
    detailEpoch() { return qd.epochValue(); },   // 本机查询（主桥起 Python）回包用的账号代际
    /* 周期引擎查询面（A03 · 协议 §4.4，供 quota-detail-usage 域与测试消费） */
    modelUsageView(sourceId) {
      const st = states.get(String(sourceId || ""));
      if (!st) return null;
      return entryView(st).modelUsage || null;
    },
    resolveModelUsageSource(providerId, modelId) {   // 复用 resolvedProviderSource 语义（byProvider 同源），未知/空回 null
      /* 渲染端带上自己的模型 id 时（额度消耗明细面板；同一供应商按模型分了源，各 pane 的明细跟着各自的附属源走）：
       * 该供应商已分源且映射里有这个模型，就用映射到的源。其余情形（旧渲染端、没分源、模型不在映射里）按供应商解析到
       * 主源。渲染端不挑源，只报模型；源由这里的映射定。 */
      if (typeof modelId === "string" && modelId) {
        const mapped = byProviderModel[providerId + "\u001f" + modelId];
        if (mapped) return { sourceId: mapped };
      }
      const r = resolvedProviderSource(providerId, providerModels[providerId] || "");
      return r && r.id ? { sourceId: r.id } : null;
    },
    modelUsageGenerationOf(sourceId) {
      const st = states.get(String(sourceId || ""));
      return st ? modelUsageGeneration(st) : "";
    },
    pokeReset,
    pokeHover,   // v616 悬停 tooltip 查看即拉新（60s 事件防抖；主桥 quota-poke reason:"hover" 分流到这里）
    /* 千问设备码登录（issue #399）：saveSecrets 由注入侧传入（writeQuotaSecrets），
     * 登录完成持久化并触发 credentialsChanged 解冻；未传（旧装配/测试）时 start 报不可用。 */
    qianwenSignInStart: () => Promise.resolve({ ok: false, error: "sign-in unavailable" }),
    qianwenSignInState: () => ({ ok: false, error: "sign-in unavailable" }),
    qianwenSignInCancel: () => { },
    refreshSource(id, exact) {   // 厂商按钮刷新各账户；浮窗与复合源只刷新所选账户
      const a = adapterOf(id);
      if (!a) return false;
      v2KeyRetryNow();
      let started = false;
      if (exact === true || String(id).indexOf(":") >= 0) {
        const st = states.get(id);
        if (st) started = isolateTick(a, st, true);
      } else {
        for (const st of states.values()) if (adapterOf(st.id) === a) started = isolateTick(a, st, true) || started;
      }
      return started;
    },
    noteProvider(providerId, modelId) {
      const p = String(providerId || "");
      const prevModel = providerModels[p] || "";
      const hasModel = modelId !== undefined;
      if (hasModel) {
        const model = String(modelId || "");
        if (model) providerModels[p] = model; else delete providerModels[p];
      }
      if (p === primaryProvider && wantedProviders === null && (!hasModel || String(modelId || "") === prevModel)) return;
      wantedProviders = null;
      clearModelSources();   // 回到旧渲染端单源模式：分模型附属源一并退场
      primaryProvider = p;
      if (!p) { primaryId = ""; primaryCtx = null; return; }
      const r = rememberProvider(p);
      primaryId = r.id;
      primaryCtx = r.ctx || null;
    },
    setProviders(providerIds, pinnedSourceIds, modelHints) {
      const next = Array.from(new Set((Array.isArray(providerIds) ? providerIds : [])
        .filter((p) => typeof p === "string" && p.length > 0 && p.length <= 160 && !/[\x00-\x1f\x7f]/.test(p))));
      /* 当前 pane 模型提示（providerId → modelId，或 modelId[]：同供应商被多个 pane 用不同模型选中时为数组、首个为主）：
       * 主进程从 pane 选择上报透传；缺省保持旧协议行为。新对象为权威快照：未列出的 provider 清掉旧模型，
       * 避免换模型后沿用上一个前缀的额度卡。 */
      if (modelHints && typeof modelHints === "object" && !Array.isArray(modelHints)) {
        for (const p of Object.keys(providerModels)) if (!next.includes(p)) { delete providerModels[p]; delete providerModelSets[p]; }
        for (const p of next) {
          const list = hintModels(modelHints[p]);
          if (list.length) providerModels[p] = list[0]; else delete providerModels[p];
          if (list.length > 1) providerModelSets[p] = list; else delete providerModelSets[p];
        }
      }
      const fixed = new Set((Array.isArray(pinnedSourceIds) ? pinnedSourceIds : [])
        .filter((id) => typeof id === "string" && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id) &&
          /^[a-z0-9-]+(?::[\s\S]{1,160})?$/.test(id) && adapterOf(id)));
      const fixedSig = JSON.stringify(Array.from(fixed).sort());
      if (fixedSourceSig !== fixedSig) {
        fixedSourceSig = fixedSig;
        fixedSourceIds = fixed;
        rememberFixedSources();
      }
      const ids = new Set();
      for (const p of next) ids.add(rememberProvider(p).id);
      for (const p of Object.keys(byProvider)) if (!next.includes(p)) delete byProvider[p];
      if (!next.includes(primaryProvider)) primaryProvider = next[0] || "";
      primaryId = byProvider[primaryProvider] || "";
      primaryCtx = primaryId ? stateOf(primaryId).ctx : null;
      wantedProviders = next;
      syncModelSources();   // 同供应商多模型且适配器对模型敏感：按 ctx 另立附属源（各 pane 各看各的额度）
      for (const id of extraModelIds) ids.add(id);
      for (const [id, st] of states) {
        if (id.indexOf(":") < 0 || ids.has(id) || fixedContextIds.has(id) || !st.inFlight) continue;
        st.epoch += 1;
        if (st.ctl) st.ctl.abort();
        st.inFlight = null;
      }
    },
    credentialsChanged() {   // 凭据文件/配置变更（主桥 fs.watch 等）：v2 密钥也可能换了，允许马上重取
      v2KeyRetryNow();
      /* 同一 provider 的 key/baseURL 也可能被修改；重读实际配置并重判适配器，
       * 不能沿用旧 ctx 或让一次 unsupported 永久锁住后来补全的 MiniMax 规则。 */
      const registered = new Set(Object.keys(byProvider));
      if (primaryProvider) registered.add(primaryProvider);
      /* 经 rememberProvider 重判：复合源后缀（vendor:providerId）与代际失效/状态复位
       * 由它统一处理——直接用 resolvePrimary 裸写 byProvider 会把厂商内复合源坍缩成
       * 裸家族源，丢账户隔离（多账户中转串显，实测）。 */
      for (const provider of registered) rememberProvider(provider);
      rememberFixedSources();
      syncModelSources();   // key / baseUrl 可能被改：附属源上下文重判（变了由 rememberSource 换代）
      if (primaryProvider) {
        primaryId = byProvider[primaryProvider] || "";
        const st = primaryId ? states.get(primaryId) : null;
        primaryCtx = st ? st.ctx : null;
      }
      activeSet();   // 总开关关闭时也撤销旧额度；只重评本地配置，不发请求/回调
      /* 唤醒"值得重评"的源：冻结态（Infinity）重评后仍由 status 短路（指纹未变不复 fetch）；
       * not_configured 唤醒以承接 secrets/供应商配置刚启用；宿主凭据源即时重拉（token 刷新）。
       * ok 态保持 TTL——指纹在其自然到期重查时校验，避免一次 secrets 写入全源冗余刷新。 */
      for (const st of states.values()) {
        if (st.nextAt === Infinity || st.status === "not_configured" || (st.cred && st.cred.source === "host")) st.nextAt = 0;
        if (isCircuitOpen(st, now())) st.nextAt = 0;   // 熔断中：凭据/配置可能已换，交 tickSource 指纹分支判定（指纹未变仍被熔断门拦回）
      }
      qd.credentialsChanged();
      autoThaw();   // 凭据可能已换：自动核销的冻结/退避/幂等键一并重置（A 类解冻契约）
      if (resetGateOpen()) for (const famConf of RESET_FAMILIES) {
        const st = resetStates.get(famConf.fam);
        if (!st) continue;
        if (!syncResetCredential(st, resolveResetCred(famConf)) &&
            (st.nextAt === Infinity || st.status === "not_configured")) st.nextAt = 0;
      }
    },
    noteSnapshotExtras(data) {   // 快照侧注入（scnet 估算等）；ledger 源数据到位即解冻
      const prevScnet = extras.scnet;
      Object.assign(extras, data || {});
      if (data && data.scnet !== undefined && JSON.stringify(data.scnet) !== JSON.stringify(prevScnet)) {
        const st = states.get("scnet");
        if (st && (st.status === "no_plan" || st.status === "network_error")) {
          st.status = "idle";
          st.nextAt = 0;   // 估算就绪：立即重查（首次启用早于首个快照的自我冻结修复）
          st.consecutiveFails = 0;   // 新账本到位等同数据源更换：清零熔断
          st.circuitUntil = 0;
        }
      }
    },
    view() {
      activeSet();   // 配置撤销立即可见，不等待下一轮联网 tick
      const sources = {};
      for (const [id, st] of states) sources[id] = entryView(st);
      const out = { active: primaryId || "", byProvider: Object.assign({}, byProvider), sources };
      if (Object.keys(byProviderModel).length) {   // 按模型分源的映射与名单（additive，旧渲染端忽略）
        out.byProviderModel = Object.assign({}, byProviderModel);
        out.modelSplitProviders = modelSplitProviders.slice();
      }
      const prim = primaryId ? sources[primaryId] : null;   // 兼容镜像（本版保留，浮层迁移完成后移除）
      if (prim) Object.assign(out, {
        status: prim.status, reason: prim.reason, providerId: primaryProvider,
        fetchedAt: prim.fetchedAt, stale: prim.stale, error: prim.error,
        level: prim.level, plan: prim.plan, balance: prim.balance,
        windows: prim.windows, tools: prim.tools, models: prim.models, ledger: prim.ledger,
        label: prim.label, kind: prim.kind, subscription: prim.subscription, quotaSummary: prim.quotaSummary,
        tier: prim.tier, circuitOpen: prim.circuitOpen, circuitUntil: prim.circuitUntil, consecutiveFails: prim.consecutiveFails,
      });
      /* 套餐额度消耗明细：账号额度摘要随快照下发（与 chip 同一次 quota/limit 响应；旧渲染端忽略） */
      if (quotaOn()) { out.toolDetail = qd.toolDetailView(); out.mcpUsage = qd.mcpUsageView(); }
      if (resetGateOpen()) {   // v135：重置卡独立字段（关开关不暴露旧值，fail-closed）
        const t = now(), resets = {};
        for (const famConf of RESET_FAMILIES) {
          const fam = famConf.fam, st = resetStates.get(fam);
          if (!st) continue;
          syncResetCredential(st, resolveResetCred(famConf));
          resets[fam] = Object.assign({
            status: st.status, fetchedAt: st.fetchedAt,
            stale: !!(st.fetchedAt && t - st.fetchedAt > RESET_TTL_MS),
            error: st.lastError, busy: !!st.inFlight,
          }, st.value || {});
        }
        out.resets = resets;
      }
      out.autoReset = autoResetView();   // 自动核销摘要（spec §6：无凭据无 id；旧渲染端判空忽略）
      return out;
    },
    sourcesConfig() {   // ⚙ 面板数据源列表（不回显凭据值）
      resetGateOpen();   // 宿主切换开关时先广播设置，及时中止关闭的 reset 链
      const active = activeSet();
      const list = [];
      for (const a of ADAPTERS) {
        if (a.id === "custom") continue;
        const cfg = (j.secrets.sources || {})[a.id] || {};
        const accounts = Array.from(states.values()).filter((st) => adapterOf(st.id) === a && st.ctx);
        const st = accounts.find((entry) => entry.status === "ok") || accounts[0] || states.get(a.id);
        /* 熔断字段取该适配器下正在熔断的源，不取上面那一个代表状态：复合源（同适配器多账户）里
         * 另一个账户熔断时，面板这一行同样要出提示与「立即重试」（按钮本来就刷新该厂商各账户）；
         * 多个账户同时熔断时取到期最晚的那个——提示写的是「全部恢复」的时间，不会先显示一个较早的再跳变 */
        const circuitSt = accounts.reduce((latest, entry) => (
          isCircuitOpen(entry, now()) && (!latest || entry.circuitUntil > latest.circuitUntil) ? entry : latest), null) || st;
        list.push({
          id: a.id, label: a.label, kind: a.kind, defaultOn: a.defaultOn, unverified: !!a.unverified,
          /* 等级/熔断/在集（additive）：⚙ 面板「实验性」徽标、熔断提示与列表排序（在用置顶）用；旧渲染端判空不渲染 */
          tier: a.tier || "experimental",
          active: Array.from(active.keys()).some((key) => adapterOf(key) === a),
          circuitOpen: !!(circuitSt && isCircuitOpen(circuitSt, now())),
          circuitUntil: (circuitSt && circuitSt.circuitUntil) || 0,
          consecutiveFails: (circuitSt && circuitSt.consecutiveFails) || 0,
          enabled: cfg.enabled !== false && (a.defaultOn || cfg.enabled === true),
          credentialFields: a.id === "mimo" ? ["cookie"] : a.id === "volcano" ? ["accessKeyId", "secretAccessKey"] : a.id === "scnet" ? ["planCredits", "planStart"] : (a.id === "anthropic" || a.id === "qianwen") ? ["token"] : ["apiKey"],
          keyConfigured: !!(cfg.apiKey || cfg.cookie || cfg.token || cfg.accessKeyId ||
            accounts.some((entry) => !!entry.cred) || (a.id === "scnet" && num(cfg.planCredits) > 0)),
          keySource: st && st.cred ? st.cred.source : "",
          /* v104：显式关闭的源统一报 disabled（与 entryView 同口径）——原样透传 st.status 时
           * 从未激活过的关闭源会冒充 idle，面板出现「开关已关却显示待查询」的矛盾 */
          status: cfg.enabled === false ? "disabled" : (st ? st.status : "idle"),
          busy: cfg.enabled !== false && accounts.some((entry) => !!entry.inFlight),
          fetchedAt: st ? st.fetchedAt : 0,
          /* v102：预设模板（静态白名单）+ 当前 baseUrl（域名非凭据，仅用于面板高亮选中模板；
           * apiKey/cookie/token/AK/SK 照旧不回显） */
          presets: (SOURCE_PRESETS[a.id] || {}).presets,
          keyUrl: (SOURCE_PRESETS[a.id] || {}).keyUrl,
          baseUrl: cfg.baseUrl || "",
        });
      }
      /* v837：provider_config 里的官方套餐 Key（bigmodel-api / zai-api，zhipu-coding-plan-api-key）＝对应原生源在
       * 宿主侧已配置——排序卡与 ⚙ 按提示词增强「ZCode 已有供应商」同名单显示（BigModel Coding Plan / BigModel
       * Start Plan，名字与 puller PLAN_SOURCES 对齐）；planLabel 供排序卡行名使用，旧渲染端判空不渲染。 */
      const PLAN_FAM_LABEL = { bigmodel: "BigModel Coding Plan", zai: "BigModel Start Plan" };
      for (const [pid, hp] of loadProviderCfg(readFile, customCfgPath, builtinCfgPath)) {
        const fam = apiKeyFamilyOf(pid);
        if (!fam || !PLAN_FAM_LABEL[fam] || !hp || !hp.apiKey) continue;
        /* 指向第三方中转的「bigmodel-api」不算官方套餐 Key（与 resolveFamilyApiKey 同判）：域名须是官方域 */
        let host = "";
        try { host = new URL(hp.baseUrl).hostname; } catch (eHost) { continue; }
        if (!FAMILY_HOST_RE[fam] || !FAMILY_HOST_RE[fam].test(host)) continue;
        const native = list.find((x) => x.id === fam);
        if (native) { native.keyConfigured = true; native.planLabel = PLAN_FAM_LABEL[fam]; }
      }
      /* v831：宿主已有供应商（provider_config 里的自定义中转）也进注册表——排序卡「要显示的供应商」与 ⚙ 数据源
       * 都列出（label＝provider 名，baseUrl 标注），默认关；启用后按 custom 适配器的余额链查询，识别不了余额
       * 形状的中转会在查询里如实报错而不是静默。凭据沿用宿主 provider_config 的 Key（来源 provider_config）。 */
      try {
        const hostProviders = loadProviderCfg(readFile, customCfgPath, builtinCfgPath);
        for (const [pid, hp] of hostProviders) {
          if (!hp || !hp.baseUrl || !hp.apiKey) continue;
          const planFam = apiKeyFamilyOf(pid);
          if (planFam && PLAN_FAM_LABEL[planFam]) continue;   // 官方套餐族由上面的原生映射代表，不再另立 custom 行（防双行）
          /* 已被专用适配器认领的宿主 provider（magpie / r4 等）由该适配器行代表，不再另立 custom:<pid> 重复行 */
          let claimed = "";
          try { claimed = resolvePrimary(pid).id || ""; } catch (eClaim) { claimed = ""; }
          if (claimed && claimed !== "custom:" + pid) continue;
          const id = "custom:" + pid;
          const cfg = (j.secrets.sources || {})[id] || {};
          const st = states.get(id);
          list.push({
            id: id, label: hp.name || pid, kind: "custom", defaultOn: false,
            active: false, circuitOpen: st ? isCircuitOpen(st, now()) : false, circuitUntil: st ? st.circuitUntil : 0,
            consecutiveFails: st ? (st.consecutiveFails || 0) : 0,
            enabled: cfg.enabled === true,
            credentialFields: ["apiKey"],
            keyConfigured: true, keySource: "provider_config",
            status: st ? st.status : "idle", busy: st ? !!st.inFlight : false, fetchedAt: st ? st.fetchedAt : 0,
            presets: [], keyUrl: "", baseUrl: hp.baseUrl || "",
          });
        }
      } catch (eReg) { }
      return list;
    },
    secretsPath,
    dispose() {
      autoSt.disposed = true;
      if (autoSt.ctl) { try { autoSt.ctl.abort(); } catch (e) { } }
      qd.dispose();
      client.disposeQianwenFlow();   // 千问登录流随实例销毁（在途轮询按 gen 自弃）
      for (const st of states.values()) {
        if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
        st.inFlight = null;
      }
      for (const st of resetStates.values()) {
        st.epoch += 1;
        if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
        st.inFlight = null;
      }
    },
    get _state() { return states.get(primaryId) || states.get("custom") || {}; },   // 测试接缝兼容（v96 单源形状）
    _states: states,
    _adapters: ADAPTERS,
  };
  installQianwenFlow(client, j, o);   // 覆写上面的 no-op 缺省：真登录流绑定本实例的 http 与 saveSecrets
  return client;
}

module.exports = {
  createQuotaClient,
  resolveQuotaPaths,
  resolveCustomProvider,
  decryptValue,
  deriveCipherKey,
  hostCredDecrypt,   // issue #393：model-puller 套餐 token 目录同走键名代际回退单一实现
  evaluateAutoReset,       // 自动核销纯函数（auto-reset-card.md（git 历史），测试直接驱动）
  normalizeAutoResetCfg,
  classifyAutoUseFailure,
  autoHighWaterPollMs,
  makeHostDecryptor,
  setDefaultDecryptCtx,
  ensureDefaultV2Key,
  v2KeyPending,
  v2KeyRetryNow,
  jwtExpMs,
  normalizeQuotaBody,
  buildModelUsagePeriods,      // 周期引擎纯函数（A03 P1，测试直接驱动）
  modelUsageCapabilities,      // 能力证据表（23 个 adapter id；函数声明导出，不直接引用顶层常量）
  normalizeMcpUsageBody,       // 套餐额度消耗明细
  normalizeCreditUsageDetail,
  qdSelectToolLimit,
  qdToolSummary,
  createQuotaDetailController,   // 供测试直接装配控制器（结算去重等内部路径）
  QD_RANGES,
  normalizeZcodeStartBalance,
  normalizeResetStatus,
  normalizeResetList,
  normalizeSubscriptionPlan,
  normalizeSub2api,
  normalizeR4,
  normalizeMagpie,
  normalizeOllama,
  normalizeStepfun,
  relayQuotaUrls,
  isNoPlanMessage,
  normalizeMimoCookie,
  parseCurrencyAmount,
  collectWindows,
  resolveWanted(providerId) {   // v96 兼容导出（单测在用）：内置 family 判定
    const p = String(providerId || "");
    if (apiKeyFamilyOf(p)) return { family: apiKeyFamilyOf(p) };
    if (p.indexOf("account:") !== 0) return null;
    const teamFam = teamFamilyOf(p);
    if (teamFam) return { family: teamFam, team: true };
    if (zcodeStartDetectOf(p)) return { family: "zcode-start" };
    if (p.indexOf("account:bigmodel") === 0) return { family: "bigmodel" };
    if (p.indexOf("account:zai") === 0) return { family: "zai" };
    return null;
  },
  TTL_MS,
  TTL_BALANCE_MS,
  CIRCUIT_THRESHOLD,
  CIRCUIT_MS,
  RESET_TTL_MS,
  RESET_LIST_TTL_MS,
  RESET_POKE_GAP_MS,
  HOVER_POKE_GAP_MS,
};
