// ===== lifecycle/90-exports.cjs · 引擎对外导出（总纲 §4.1b，最后一片） =====
// 挂载模块与命令行只用这一层；加载期零副作用（上面所有分片只声明，不监听、不定时、不联网）。
// PROVIDER_ADMISSION 是准入登记表的只读快照（数组形状，与 providers 层的登记表一致）：
// 挂载层在模块关闭（不启动引擎）时也要能读准入状态给设置页显示；数组和每一项都冻结。
// V4.0：core 是纯函数与常量的只读面（指标库 / 交易时钟 / 预警状态机 / 资产目录）——挂载层做逐资产投影、
// 图表指标、预警判定与本地检索时与引擎用同一份实现，不在挂载层另抄一套。

var VERSION = "4.0.0";

function mktFreezeAdmissionSnapshot(src) {
  var list = Array.isArray(src) ? src
    : (src && typeof src === "object" && Array.isArray(src.providers) ? src.providers : []);
  return Object.freeze(list.map(function (rec) {
    return Object.freeze(Object.assign({}, rec));
  }));
}

/* 可选导出：符号不在当前拼接作用域（gateway/lifecycle 桩作用域单测没有 core/providers 层）时回落，
 * 不让加载期抛 ReferenceError——生产整包里这些符号都在，回落分支不会走到。 */
function mktExportOpt(fn, fallback) {
  try { return fn(); } catch (e) { return fallback; }
}

var PROVIDER_ADMISSION = mktFreezeAdmissionSnapshot(MARKET_PROVIDER_ADMISSION);

/* V4：登记表描述（挂载层「目录可用 ≠ 报价可用」「周期可达性」的唯一口径来源）。
 * 按调用方给的门（启用表 / 凭据在场表 / 同意记录 / 同意过滤后的准入表）临时装配一份登记表，回报
 * { routes, providers:[{id, capabilities:[…], priority, attribution}], coverage: { <instrumentId>: { <capability>: [providerId…] } } }。
 * 适配器构造零 I/O（memo / 表都在实例内，真正取数才发请求）；coverage 只列内置＋自定义目录里的资产。
 * gates.consents 给了对象就按第三道门过滤准入表（与 facade 的 consentAllows 同规则：有记录时 admission 必须等于
 * 该源当前登记状态，缺记录的 APPROVED 源放行、BLOCKED 照挡）；给了 gates.admission 就以它为准、不再过滤。
 * 与运行中的 owner 登记表是否一致取决于调用方给的门是否与引擎配置同刻——挂载层在配置/凭据变更时重取。 */
function mktDescribeRegistry(gates) {
  var g = gates && typeof gates === "object" ? gates : {};
  var instruments = mktAllInstruments();
  var admission = Array.isArray(g.admission) ? g.admission : MARKET_PROVIDER_ADMISSION;
  if (!Array.isArray(g.admission) && g.consents && typeof g.consents === "object" && !Array.isArray(g.consents)) {
    var kept = [];
    for (var ci = 0; ci < admission.length; ci++) {
      var crec = admission[ci];
      if (!crec) continue;
      var cown = Object.prototype.hasOwnProperty.call(g.consents, crec.id);
      var allowed = !cown || !g.consents[crec.id] || typeof g.consents[crec.id] !== "object"
        ? crec.admission === "APPROVED" : g.consents[crec.id].admission === crec.admission;
      if (allowed) kept.push(crec);
    }
    admission = kept;
  }
  var reg = mktBuildRegistry({
    config: { providers: g.providers && typeof g.providers === "object" ? g.providers : {}, routes: {} },
    admission: admission,
    credentialGet: function (pid) { return !!(g.credentials && g.credentials[pid] === true); },
    instruments: instruments,
  });
  var providers = [];
  for (var i = 0; i < reg.providers.length; i++) {
    var p = reg.providers[i];
    var caps = [];
    var listed = (p.manifest && Array.isArray(p.manifest.capabilities)) ? p.manifest.capabilities : [];
    for (var j = 0; j < listed.length; j++) if (caps.indexOf(listed[j].capability) < 0) caps.push(listed[j].capability);
    providers.push({
      id: p.id, capabilities: caps, priority: p.priority,
      attribution: p.manifest && p.manifest.attribution != null ? String(p.manifest.attribution) : null,
    });
  }
  var coverage = Object.create(null);
  for (var k = 0; k < instruments.length; k++) {
    var ins = instruments[k];
    var row = Object.create(null);
    for (var m = 0; m < reg.providers.length; m++) {
      var ad = reg.providers[m];
      var declared = ad.manifest && Array.isArray(ad.manifest.capabilities) ? ad.manifest.capabilities : [];
      for (var n = 0; n < declared.length; n++) {
        var capName = declared[n].capability;
        try { if (!ad.declares(capName, ins.id)) continue; } catch (e) { continue; }
        (row[capName] || (row[capName] = [])).push(ad.id);
      }
    }
    coverage[ins.id] = row;
  }
  var routes = {};
  var rk = Object.keys(reg.routes || {});
  for (var r = 0; r < rk.length; r++) routes[rk[r]] = (reg.routes[rk[r]] || []).slice();
  return { routes: routes, providers: providers, coverage: coverage };
}

module.exports = Object.freeze({
  VERSION: VERSION,
  PROTOCOL_VERSION: MKT_PROTOCOL_VERSION,
  PROVIDER_ADMISSION: PROVIDER_ADMISSION,
  // V4：providerId → 默认是否启用（免 key 且接口实测通过的源默认开；需凭据/未实测的默认关）
  PROVIDER_DEFAULTS: mktExportOpt(function () { return Object.freeze(Object.assign({}, MKT_PROVIDER_DEFAULTS)); }, Object.freeze({})),
  CAPABILITIES: mktExportOpt(function () { return Object.freeze(MKT_CAPABILITIES.slice()); }, Object.freeze([])),
  LOCAL_CAPABILITIES: mktExportOpt(function () { return Object.freeze(MKT_LOCAL_CAPABILITIES.slice()); }, Object.freeze([])),
  LIMITS: mktExportOpt(function () {
    return Object.freeze({
      batchMax: MKT_LIMITS.batchMax,
      chartBarsMax: MKT_LIMITS.chartBarsMax,
      watchlistMax: MKT_LIMITS.watchlistMax,
      watchGroupsMax: MKT_LIMITS.watchGroupsMax,
      customInstrumentsMax: MKT_LIMITS.customInstrumentsMax,
      searchPageMax: MKT_LIMITS.searchPageMax,
      calendarWindowMaxMs: MKT_LIMITS.calendarWindowMaxMs,
      quoteUnitsMax: MKT_LIMITS.l2Max && MKT_LIMITS.l2Max.quote,
      subscriptionsMax: MKT_LIMITS.subscriptionsMax,
    });
  }, Object.freeze({})),
  TTL: mktExportOpt(function () { return Object.freeze(Object.assign({}, MKT_TTL)); }, Object.freeze({})),
  DEFAULT_WATCHLIST: mktExportOpt(function () { return Object.freeze(MKT_DEFAULT_WATCHLIST.slice()); }, Object.freeze([])),
  DEFAULT_CHIP_INSTRUMENT: mktExportOpt(function () { return MKT_DEFAULT_CHIP_INSTRUMENT; }, "commodity:spot:XAUUSD"),
  createMarketLifecycle: mktCreateLifecycle,
  connectGateway: connectGateway,
  // V4：登记表描述（按门装配；挂载层据此算 quotable / 周期可达性，不另抄覆盖镜像表）。
  // 桩作用域没有 core/providers 层（没有 mktAllInstruments / mktBuildRegistry）→ 回落 null，不出一个一调就抛的半成品。
  describeRegistry: mktExportOpt(function () {
    return typeof mktAllInstruments === "function" && typeof mktBuildRegistry === "function" ? mktDescribeRegistry : null;
  }, null),
  // V4 纯函数与常量的只读面（指标库 / 交易时钟 / 预警状态机 / 资产目录）：挂载层做逐资产投影、图表指标、
  // 预警判定与本地检索时与引擎用同一份实现，不在挂载层另抄一套。
  core: mktExportOpt(function () {
    return Object.freeze({
      indicators: Object.freeze({
        aggregateOhlc: mktAggregateOhlc,
        sma: mktCalcSMA,
        ema: mktCalcEMA,
        boll: mktCalcBOLL,
        macd: mktCalcMACD,
        rsi: mktCalcRSI,
        kdj: mktCalcKDJ,
        rangeStats: mktRangeStats,
        compareSeries: mktCompareSeries,
      }),
      clock: Object.freeze({
        get: mktGetTradingClock,
        global: mktGetGlobalClocks,
        crossCheckCalendar: mktCrossCheckTradingCalendar,
        holidaysBetween: mktBuiltinHolidaysBetween,
        dynamicCalendarTtlMs: mktDynamicCalendarTtlMs,
        coverage: Object.freeze(Object.assign({}, MKT_HOLIDAY_COVERAGE)),
      }),
      alerts: Object.freeze({ createEngine: mktCreateAlertEngine }),
      /* LeekFund 账本域（LK-05/LK-09，M2 装配）：本地计算域的只读函数面——账本文件 I/O 在挂载层
         （唯一权威写路径），引擎不读不写 portfolio-v1.json；挂载的归一/回放/估值/导入预览与引擎
         用同一份实现，不在挂载层另抄一套。桩作用域没有 core 层 → 回落 null。 */
      ledger: mktExportOpt(function () {
        return Object.freeze({
          schemaId: LEDGER_SCHEMA_ID,
          schemaVersion: LEDGER_SCHEMA_VERSION,
          portfoliosMax: LEDGER_PORTFOLIOS_MAX,
          positionsMax: LEDGER_POSITIONS_MAX,
          txMaxPerPortfolio: LEDGER_TX_MAX_PER_PORTFOLIO,
          docBytesMax: LEDGER_DOC_BYTES_MAX,
          amountDigits: LEDGER_AMOUNT_DIGITS,
          navDigits: LEDGER_NAV_DIGITS,
          txTypes: Object.freeze(LEDGER_TX_TYPES.slice()),
          instrumentScopes: Object.freeze(LEDGER_INSTRUMENT_SCOPES.slice()),
          parseDecimal: mktLedgerParseDecimal,
          formatDecimal: mktLedgerFormatDecimal,
          add: mktLedgerAdd,
          sub: mktLedgerSub,
          cmp: mktLedgerCmp,
          mul: mktLedgerMul,
          divRound: mktLedgerDivRound,
          validateTx: mktLedgerValidateTx,
          createState: mktLedgerCreateState,
          applyTx: mktLedgerApplyTx,
          replay: mktLedgerReplay,
          positions: mktLedgerPositions,
          totals: mktLedgerTotals,
          valuation: mktLedgerValuation,
          normalizeDoc: mktLedgerNormalizeDoc,
          realizedByTx: mktLedgerRealizedByTx,
          previewImport: mktLedgerPreviewImport,
          importSort: mktLedgerImportSort,
          confirmPending: mktLedgerConfirmPending,
          reversalMirror: mktLedgerReversalMirror,
          effectsOf: mktLedgerEffectsOf,
          parseCsv: mktLedgerParseCsv,
          sanitizeCell: mktExportOpt(function () {
            return function (raw) {   // R2-P1-1：导出侧与导入侧共用 lfCsvCellDangerous 谓词（单格消毒）
              const c = String(raw == null ? "" : raw);
              return lfCsvCellDangerous(c) ? "'" + c : c;
            };
          }, null),
          sanitizeCsvRows: mktLedgerSanitizeCsvRows,
        });
      }, null),
      instruments: Object.freeze({
        all: mktAllInstruments,
        of: mktInstrumentOf,
        search: mktSearchInstruments,
        registerCustom: mktRegisterCustomInstruments,
        custom: mktCustomInstruments,
      }),
    });
  }, null),
});
