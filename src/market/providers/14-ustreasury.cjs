/* providers/14-ustreasury.cjs —— 美国财政部「国债票面收益率曲线」适配器（免 Key，V4 宏观观察）。
 * 数据：美国财政部官方「Daily Treasury Par Yield Curve Rates」CSV（home.treasury.gov，CloudFront 分发）。
 * 每个自然年度一个文件，按观察日降序给全年全部期限的票面收益率（单位 %）；同一行各期限是同一观察日
 * （Macro Lens「国债收益率曲线：同观察日、期限一致」靠的就是这一行）。美国联邦政府职务作品，依 17 U.S.C. §105
 * 不受美国版权保护（公有领域）。
 * 一个文件覆盖全部期限：quote.batch 一次请求带全批次；quote.latest / chart.ohlc / macro.series 共用同一份
 * 年度文件（适配器内 60 秒已完成结果备忘，只省重复取同一文件，不跨取消链共享在途请求，不落盘）。
 * 跨年补取：本年度有效行不足 limit 条时再取上一年度，最多 2 个年度文件；仍不足按实际条数返回并标
 * observation-limit-capped（不补造）。
 * 与 FRED 的关系：财政部票面收益率与 FRED 的 DGS 恒定期限序列是同一观测量——2025/2026 两个年度文件与
 * FRED 样本在全部重叠观察日逐值相等（DGS10 45/45、DGS2 233/233、DGS30 233/233；10Y−2Y 同行相减与 T10Y2Y
 * 234/234，样本见运行现场 s2/wire-samples/probe/ust-fred-compare.json），所以两者挂在同一资产上互为来源。
 * 利差资产（"10 Yr-2 Yr"）由同一观察日两列相减、四舍五入到 2 位（FRED 口径），标 derived-spread。
 * 观测值不是价格：收益率单位 %，open=high=low=close=观测值、volume null，绝不冒充债券价格；无 vintage /
 * 修订信息（releaseDate null）。时间戳是观察日的 UTC 零点，只表示日期，不是交易时刻。
 * 宏观数据严禁持久化存档（cachePolicy 双 false）。 */
"use strict";

const PROV_UST_BASE = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv";
const PROV_UST_BODY_BYTES = 512 * 1024;
const PROV_UST_MEMO_MS = 60 * 1000;
const PROV_UST_MAX_YEARS = 2;
const PROV_UST_CELL_MAX = 64;
const PROV_UST_COLS_MAX = 64;
const PROV_UST_ROWS_MAX = 400;     // 一个年度文件最多 366 个观察日
const PROV_UST_ATTRIBUTION = "U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates (public domain, 17 U.S.C. \u00a7105)";
/* 已核对的列名：2025、2026 两个年度文件表头逐字核对（s2/wire-samples/probe/treasury-yield-2025.body /
 * treasury-yield-2026.body）。目录里的 providerSymbols.ustreasury 只能是其中一个列名，或 "列A-列B" 的利差。 */
const PROV_UST_COLUMNS = [
  "1 Mo", "1.5 Month", "2 Mo", "3 Mo", "4 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr", "20 Yr", "30 Yr",
];

/* RFC 4180 子集：双引号包裹、"" 转义引号、CRLF/LF 行尾；行数、列数、单元格长度都有上限（畸形输入不放大内存）。 */
function ustParseCsv(text) {
  const s = String(text == null ? "" : text);
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const pushRow = () => {
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    if (rows.length > PROV_UST_ROWS_MAX) throw mktErr("parse", "ustreasury csv: too many rows");
    row = [];
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      if (row.length > PROV_UST_COLS_MAX) throw mktErr("parse", "ustreasury csv: too many columns");
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);                       // 行尾：最后一格入行
      if (row.length > PROV_UST_COLS_MAX) throw mktErr("parse", "ustreasury csv: too many columns");
      pushRow();
      cell = "";
    } else cell += ch;
    if (cell.length > PROV_UST_CELL_MAX) throw mktErr("parse", "ustreasury csv: oversized cell");
  }
  if (cell !== "" || row.length) {          // 末行无换行符（2025 年度文件实测如此）
    row.push(cell);
    pushRow();
  }
  return rows;
}

/* MM/DD/YYYY → UTC 零点 ms；格式不符/假日期（02/30/2026）→ null，绝不滚日。 */
function ustDayTs(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  const ts = Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return new Date(ts).toISOString().slice(0, 10) === m[3] + "-" + m[1] + "-" + m[2] ? ts : null;
}

function ustIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* 收益率单元格：带符号的十进制数（最多 4 位小数）；空、"N/A"、其它文本 → null（不猜）。 */
function ustValue(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!/^-?\d{1,3}(\.\d{1,4})?$/.test(s)) return null;
  return Number(s);
}

/* 年度文件 → { rows: 升序 [{date, timestamp, values:{列名: number|null}}] }。表头须含 Date 列与至少一个已核对
 * 期限列；日期坏行、重复日期、未来观察日一律丢弃。 */
function ustParseYear(text, nowMs) {
  const grid = ustParseCsv(text);
  if (grid.length < 2) throw mktErr("parse", "ustreasury csv: empty payload");
  const head = grid[0].map((c) => c.trim());
  const dateCol = head.indexOf("Date");
  if (dateCol < 0) throw mktErr("parse", "ustreasury csv: unexpected header");
  const cols = [];
  for (let i = 0; i < head.length; i++) {
    if (i !== dateCol && PROV_UST_COLUMNS.indexOf(head[i]) >= 0) cols.push({ name: head[i], idx: i });
  }
  if (!cols.length) throw mktErr("parse", "ustreasury csv: no tenor columns");
  const out = [];
  const seen = Object.create(null);
  for (let r = 1; r < grid.length; r++) {
    const cells = grid[r];
    const ts = ustDayTs(cells[dateCol]);
    if (ts == null || ts > nowMs || seen[ts]) continue;
    seen[ts] = true;
    const values = Object.create(null);
    for (const c of cols) values[c.name] = ustValue(cells[c.idx]);
    out.push({ date: ustIsoDay(ts), timestamp: ts, values });
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  return { rows: out };
}

function mktUstreasuryCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       // instrumentId → { ins, spec }
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.ustreasury) continue;
    const sym = String(ins.providerSymbols.ustreasury);
    const parts = sym.split("-");
    if (parts.length < 1 || parts.length > 2 || parts.length > PROV_UST_COLUMNS.length) continue;
    let ok = true;
    for (const p of parts) if (PROV_UST_COLUMNS.indexOf(p) < 0) ok = false;   // 列名白名单（fail-closed）
    if (!ok) continue;
    byId[ins.id] = { ins, spec: { a: parts[0], b: parts.length === 2 ? parts[1] : null } };
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }
  /* 年度文件已完成结果的短备忘：key = 年份。只用 call.now 判活；适配器实例随登记表重建而重建。 */
  const memo = new Map();

  function entryOf(instrumentId) {
    return mktIsOwn(byId, instrumentId) || null;
  }

  function symbolFor(instrumentId) {
    const e = entryOf(instrumentId);
    return e ? String(e.ins.providerSymbols.ustreasury) : null;
  }

  async function fetchYear(year, call) {
    const nowMs = call.now != null ? call.now : Date.now();
    const key = String(year);
    const hit = memo.get(key);
    if (hit && hit.expiresAt > nowMs) return hit.parsed;
    const url = PROV_UST_BASE + "/" + key + "/all?type=daily_treasury_yield_curve&field_tdr_date_value=" + key + "&page&_format=csv";
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", headers: { Accept: "text/csv,*/*;q=0.8" }, limitBytes: PROV_UST_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, "ustreasury", "macro.series"); }
    const parsed = ustParseYear(provDecodeUtf8(res.bytes), nowMs);
    for (const [k, v] of memo) if (v.expiresAt <= nowMs) memo.delete(k);
    memo.set(key, { expiresAt: nowMs + PROV_UST_MEMO_MS, parsed });
    while (memo.size > PROV_UST_MAX_YEARS + 1) memo.delete(memo.keys().next().value);
    return parsed;
  }

  /* 年度行装载器：按需从当前年度往回取（最多 PROV_UST_MAX_YEARS 个文件），行按观察日升序合并。
   * 当前年度文件取不到（HTTP 错误 / 网络瞬败）且手里一行都没有时退一年再试一次（年初新年度文件尚未
   * 就绪不致整源不可用），并记 skippedYear 供质量警告；上一年度也取不到、或当前年度负载畸形，则如实失败。 */
  function loaderFor(call) {
    const nowMs = call.now != null ? call.now : Date.now();
    const year = new Date(nowMs).getUTCFullYear();
    let rows = [];
    let oldest = year + 1;     // 下一个要取的年度 = oldest − 1
    let skippedYear = null;
    return {
      async ensure(needRows) {
        // 年度预算：[year − MAX_YEARS + 1, year] 共 MAX_YEARS 个文件（MAX_YEARS=2 即今年与去年）
        while (rows.length < needRows && oldest > year - PROV_UST_MAX_YEARS + 1) {
          const y = oldest - 1;
          let file;
          try {
            file = await fetchYear(y, call);
          } catch (e) {
            /* 只有「文件取不到」这一类（HTTP 错误 / 网络瞬败 / 超时）才允许退一年再试；负载畸形（parse）、
             * 取消与其它错误如实抛出——不拿去年的数据掩盖今年的坏响应。 */
            const fetchMiss = e instanceof MarketError && (e.code === "http" || e.code === "network" || e.code === "timeout");
            if (y !== year || skippedYear != null || !fetchMiss) throw e;
            skippedYear = y;
            oldest = y;
            continue;
          }
          /* 合并按观察日去重（已装入的年度在前优先）：不同年度文件正常不重叠，但同一天出现在两个文件里时
           * 观察序列不得出现重复日期（下游 chart.ohlc 会按时间戳去重，macro.series 是原样透传）。 */
          const merged = new Map();
          for (const r of rows) merged.set(r.timestamp, r);
          for (const r of file.rows) if (!merged.has(r.timestamp)) merged.set(r.timestamp, r);
          rows = Array.from(merged.values()).sort((a, b) => a.timestamp - b.timestamp);
          oldest = y;
        }
        return { rows, exhausted: oldest <= year - PROV_UST_MAX_YEARS + 1, skippedYear, year };
      },
    };
  }

  /* 某资产口径的观察值：利差 = 同一观察日两列之差（2 位小数）；任一列缺测 → 该行无值。 */
  function valueOf(row, spec) {
    const a = row.values[spec.a];
    if (spec.b == null) return a == null ? null : a;
    const b = row.values[spec.b];
    if (a == null || b == null) return null;
    return provRound(a - b, 2);
  }

  /* → { obs: 升序且至多 limit 条 [{date, timestamp, value, releaseDate}], capped, skippedYear }
   * 缺测行不占条数：本资产有效观察值不足 limit 时继续往回取年度，取满 2 个年度仍不足 → capped:true。 */
  async function observations(loader, spec, limit) {
    let need = limit;
    for (;;) {
      const st = await loader.ensure(need);
      const obs = [];
      for (const row of st.rows) {
        const v = valueOf(row, spec);
        if (v == null) continue;
        obs.push({ date: row.date, timestamp: row.timestamp, value: v, releaseDate: null });
      }
      /* capped = 年度预算用尽后仍不足 limit（实际条数少于要的条数）；取够了就不算截断 */
      if (obs.length >= limit || st.exhausted) return { obs: obs.slice(-limit), capped: st.exhausted && obs.length < limit, skippedYear: st.skippedYear };
      need = st.rows.length + 1;   // 缺测行占了位：再往回取一个年度
    }
  }

  function baseWarnings(st, spec) {
    const w = ["daily-par-yield"];
    if (spec.b != null) w.push("derived-spread");
    if (st.skippedYear != null) w.push("current-year-unavailable");
    if (st.capped) w.push("observation-limit-capped");
    return w;
  }

  /* 最新两期有效观测：不足两期不成 quote/change。 */
  function latestTwo(obs) {
    if (obs.length < 2) return null;
    return { last: obs[obs.length - 1], prev: obs[obs.length - 2] };
  }

  /* 宏观观察序列：观测值不是价格——price/previousClose 是观测值，change/changePercent 是观测值变化。 */
  function quoteOf(id, e, obs) {
    const two = latestTwo(obs);
    if (!two) return null;
    return provQuote({
      instrumentId: id,
      name: e.ins && e.ins.name ? e.ins.name.zh : null,
      price: two.last.value,
      change: provRound(two.last.value - two.prev.value, 6),
      changePercent: two.prev.value !== 0 ? provRound((two.last.value - two.prev.value) / two.prev.value * 100, 4) : null,
      open: null,
      high: null,
      low: null,
      previousClose: two.prev.value,
      volume: null,
      providerTimestamp: two.last.timestamp,
    });
  }

  async function executeQuote(request, call) {
    const e = entryOf(request.instrumentId);
    if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
    const loader = loaderFor(call);
    const st = await observations(loader, e.spec, 8);   // 只需最新两期有效观测：多取几期防末期为缺测
    const q = quoteOf(request.instrumentId, e, st.obs);
    if (!q) throw mktErr("unavailable", "ustreasury: not enough valid observations", { detail: "empty-series" });
    /* 只拒未来时间；陈旧度按频率由服务层判 */
    const bad = provCheckTimestamp(q.providerTimestamp, call.now, null);
    if (bad) throw bad;
    return { quote: q, providerTimestamp: q.providerTimestamp, warnings: ["macro-series-observation"].concat(baseWarnings({ capped: false, skippedYear: st.skippedYear }, e.spec)) };
  }

  /* 批量：一个年度文件覆盖全部期限；某资产有效观测不足两期只丢该项（服务层标 missing）。 */
  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds.slice() : [];
    if (!ids.length || ids.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "ustreasury: batch size out of range");
    const entries = [];
    for (const id of ids) {
      const e = entryOf(id);
      if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
      entries.push(e);
    }
    const loader = loaderFor(call);
    const quotes = [];
    const warnings = ["macro-series-observation", "daily-par-yield"];
    let latest = null;
    let st = null;
    for (const e of entries) {
      st = await observations(loader, e.spec, 8);
      if (e.spec.b != null && warnings.indexOf("derived-spread") < 0) warnings.push("derived-spread");
      const q = quoteOf(e.ins.id, e, st.obs);
      if (!q) continue;
      quotes.push(q);
      if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
    }
    if (st && st.skippedYear != null && warnings.indexOf("current-year-unavailable") < 0) warnings.push("current-year-unavailable");
    if (!quotes.length) throw mktErr("unavailable", "ustreasury: not enough valid observations", { detail: "empty-series" });
    if (latest != null) {
      const bad = provCheckTimestamp(latest, call.now, null);
      if (bad) throw bad;
    }
    return { quotes, providerTimestamp: latest, warnings };
  }

  /* 宏观历史日线观察序列：open=high=low=close=观测值、volume null（单利率序列，不冒充市场 OHLC）。 */
  async function executeOhlc(request, call) {
    const e = entryOf(request.instrumentId);
    if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const loader = loaderFor(call);
    const st = await observations(loader, e.spec, limit);
    const bars = provBars(st.obs.map((o) => [o.date, o.value, o.value, o.value, o.value, null]), (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "ustreasury: empty series", { detail: "empty-series" });
    /* 只拒未来时间（观察日序列不按 16 日口径卡死） */
    const bad = provCheckTimestamp(bars[bars.length - 1].timestamp, call.now, null);
    if (bad) throw bad;
    return { bars, providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["macro-observation-series"].concat(baseWarnings(st, e.spec)) };
  }

  async function executeSeries(request, call) {
    const e = entryOf(request.instrumentId);
    if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(1000, Math.floor(request.params.limit))) : 120;
    const loader = loaderFor(call);
    const st = await observations(loader, e.spec, limit);
    const two = latestTwo(st.obs);
    if (!two) throw mktErr("unavailable", "ustreasury: not enough valid observations", { detail: "empty-series" });
    const y0 = st.obs[0].date.slice(0, 4);
    const y1 = two.last.date.slice(0, 4);
    return {
      seriesId: String(e.ins.providerSymbols.ustreasury),
      instrumentId: e.ins.id,
      unit: e.ins && e.ins.quoteUnit != null ? e.ins.quoteUnit : null,
      frequency: "daily",
      observations: st.obs,
      latest: two.last.value,
      previous: two.prev.value,
      change: provRound(two.last.value - two.prev.value, 6),
      observationDate: two.last.date,
      yearsCovered: y0 === y1 ? y0 : y0 + "-" + y1,
      warnings: baseWarnings(st, e.spec),
      attribution: PROV_UST_ATTRIBUTION,
      providerTimestamp: two.last.timestamp,
    };
  }

  async function execute(request, call) {
    if (request.capability === "macro.series") return executeSeries(request, call);
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "ustreasury: capability not declared");
  }

  const manifest = {
    id: "ustreasury",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.ustreasury,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: PROV_UST_ATTRIBUTION,
    admission: "APPROVED",                        // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   // 宏观数据严禁持久化存档
    capabilities: [
      { capability: "macro.series", instrumentIds: allIds, quality: "delayed", limits: { maxObservations: 500, maxFiles: PROV_UST_MAX_YEARS, maxBodyBytes: PROV_UST_BODY_BYTES } },
      { capability: "quote.latest", instrumentIds: allIds.slice(), quality: "delayed", limits: { maxBodyBytes: PROV_UST_BODY_BYTES } },
      { capability: "quote.batch", instrumentIds: allIds.slice(), quality: "delayed", limits: { batchMax: 32, maxBodyBytes: PROV_UST_BODY_BYTES } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "delayed", limits: { maxBars: 320, maxBodyBytes: PROV_UST_BODY_BYTES } },
    ],
  };

  return {
    id: "ustreasury",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
