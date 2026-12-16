/* providers/01-admission.cjs —— 准入登记表（契约分册 §6）与登记门。
 * 原则：代码 MIT 不等于数据权利。状态只允许 APPROVED | BLOCKED，只由受审登记表写入；
 * 配置（market_providers）没有准入字段，用户不能覆盖（总纲 D08）。
 * mktBuildRegistry({config, admission, credentialGet, instruments})：只有 admission === "APPROVED"、配置
 * providers[id].enabled === true、且 required 凭据模式的源已带凭据（credentialGet(profile) 真值）才登记；
 * 传输层白名单再拦一道（host 白名单）。
 *
 * V4.0（2026-12-09，Market V4.0 Native Market Workspace LOCAL_ONLY）：
 * - 技术状态与权利状态分开记：evidence 里 smoke＝主代理当日本机真实取回的样本（路径相对运行现场
 *   raxbox-market-v4-run/s2/wire-samples/），docs＝调研记录（provider-matrix.json，子代理所做、主代理未二次归档原文）。
 * - 准入口径（工作包 DATA_SOURCES.md）：「技术方案可先完整实现并离线回归，取得合法权限/真实数据后经能力门开放」
 *   「严禁为达数量启用未经验证接口」。免 key 且接口实测通过的源默认开启；只有官方规范、没有线上实测的源
 *   （需用户自备 key，本任务不注册账号、不使用用户 Token）→ APPROVED + needsCredential + 默认关闭；
 *   接口无法核实的源 BLOCKED。
 * - 2026-12-12 金十解禁：上游 MCP-only 不再构成退役理由（NO_MCP 约束网关协议；金十由适配器自己讲 MCP）。
 *   用用户提供的 Token 做了真实冒烟并留存样本，登记为「需凭据、默认关闭」。
 * - 2026-12-12 同花顺金融数据：随「参考 Financial-API 查缺补漏功能」接入（A 股个股 / ETF / 指数的检索、报价与
 *   带复权日 K，另带新股日历与 A 股栏目快讯）。官方 REST 契约已核、本机无 Key 未做线上实测 → 与 tickflow /
 *   finnhub 同档：APPROVED + needsCredential + 默认关闭；准入决定待维护者复核（见该条 evidence）。 */
"use strict";

/* 各源默认启用状态：全新安装开总开关后在册的源。凭据门控源恒为 false（设 key 后仍须用户显式开启）。 */
const MKT_PROVIDER_DEFAULTS = {
  sina: true, tencent: true, eastmoney: true,
  coingecko: true, coinbase: true, frankfurter: true, ustreasury: true, fred: true, "fednews": true, "builtin-calendar": true,
  tickflow: false, finnhub: false,
  bls: false, twelvedata: false, jin10: false, hithink: false,
  /* LeekFund 线（LK-06）：2026-12-16 维护者决定——四源冒烟留证通过、准入 APPROVED，默认改为开启
   * （新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭）。原「默认关闭」决策记录在各自行 evidence。 */
  tiantian: true, "eastmoney-data": true,
  "sina-boards": true,
  /* 加固轮 emdatah5 波（2026-12-16）：牛熊风向标（涨跌家数/热点主题），P3 冒烟通过；同日默认改开。 */
  "eastmoney-emdatah5": true,
};

const MARKET_PROVIDER_ADMISSION = [
  {
    id: "sina", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#sina_hq", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#sina_quote_intraday", date: "2026-12-04" },
      { kind: "terms-missing", note: "无官方接口条款；强制 Referer 证明存在主动反爬", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：只走新浪 25/25 个品种成功；日 K 上证 10 根、中证500 5 根", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: ["V4：保留既有能力，不扩大抓取面（未新增任何符号或端点）"],
    maintainerNeeds: ["准入后仍待补：新浪官方授权，或改走智研平台授权 API 并留存证据"],
  },
  {
    id: "tencent", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#tencent_qt", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#tencent_minute_mkline", date: "2026-12-04" },
      { kind: "terms-missing", note: "网页自用接口，社区整理字段表，无行情接口开放授权", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：只走腾讯 25/25 个品种成功；日 K 上证 / 恒生科技 / 道琼斯 / 标普成功", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: ["V4：保留既有能力，不扩大抓取面（未新增任何符号或端点）"],
    maintainerNeeds: ["准入后仍待补：腾讯官方书面许可，或改用合规行情产品并留存授权证据；补齐量单位与字段表的官方出处"],
  },
  {
    id: "eastmoney", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#eastmoney_fastnews", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#eastmoney_paging", date: "2026-12-04" },
      { kind: "terms-missing", note: "存在一般条款但均未授权程序化调用内部接口；快讯文本版权归东财", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：快讯 pageSize 5 / 20 / 50 各如数返回", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: ["V4：保留既有能力（快讯），不扩大抓取面"],
    maintainerNeeds: ["准入后仍待补：东财官方授权或改走 Choice 接口并留存证据"],
  },
  /* ================= V4 新增：免 key、接口已实测 ================= */
  {
    id: "coingecko", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/cg-markets.body + cg-markets2.body：/coins/markets HTTP 200，目录 15 个 coin id 逐个核对（另核对 12 个）", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/cg-ohlc30.body：days=30 → 180 根 4 小时 K；cg-ohlc90.body：days=90 → 4 天一根（公开档无日粒度，适配器据此改为 days=30 按日聚合）", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/cg-market-chart.body：days=1 → 288 个 5 分钟点；cg-search.body：/search HTTP 200", date: "2026-12-09" },
      { kind: "docs", ref: "provider-matrix.json#coingecko（调研记录，官方文档 docs.coingecko.com Demo/Public API）", note: "公开/演示档：须署名 Data provided by CoinGecko、不得转售或再分发；条款原文未由主代理二次归档", date: "2026-12-09" },
      { kind: "decision", note: "V4 LOCAL_ONLY 工作包授权主动实现新来源；接口经主代理实测、能力仅内存展示，按「免 key 且实测通过」准入并默认开启", date: "2026-12-09" },
    ],
    conditions: ["署名 Data provided by CoinGecko；仅内存缓存，不持久化、不再分发", "可选 Demo Key 只走 x-cg-demo-api-key 请求头，绝不进 URL", "公开档 OHLC 无日粒度：日线由 4 小时 K 聚合并标 warnings"],
    maintainerNeeds: ["归档 Public/Demo API 条款原文（缓存、速率、署名）并回填 evidence", "按实测速率收紧本地日预算（不采信营销额度）"],
  },
  {
    id: "coinbase", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/cb-products.body：/products HTTP 200（847 个产品），目录 15 个 -USD 现货产品逐个核对在册", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/cb-stats.body、cb-candles-900.body、cb-candles-86400.body：HTTP 200，350 根，字段序 [time, low, high, open, close, volume] 实测一致", date: "2026-12-09" },
      { kind: "docs", ref: "provider-matrix.json#coinbase（调研记录，官方 OpenAPI：公开行情端点 security: []）", note: "Coinbase Exchange 行情数据使用条款适用；条款原文未由主代理二次归档", date: "2026-12-09" },
      { kind: "decision", note: "接口经主代理实测；仅 USD 现货（非 -USD 后缀一律不登记，USD ≠ USDT）；按「免 key 且实测通过」准入并默认开启", date: "2026-12-09" },
    ],
    conditions: ["仅 USD 计价现货；仅内存缓存，不持久化、不再分发", "/products/<id>/stats 是 24 小时滚动统计：无昨收、时间只认响应头 date，并标 warnings"],
    maintainerNeeds: ["归档 Coinbase Market Data Terms of Use 原文并回填 evidence"],
  },
  {
    id: "frankfurter", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/fx-latest.body：/v1/latest?base=EUR HTTP 200，31 币种；fx-range.body：/v1/<start>..<end> HTTP 200，逐日参考价", date: "2026-12-09" },
      { kind: "docs", ref: "provider-matrix.json#frankfurter（调研记录）", note: "承载 ECB 每日参考汇率的社区开放 API（ECB 无官方 API）；接口站点使用条款 2026-12-09 未归档 → 缓存按最严", date: "2026-12-09" },
      { kind: "decision", note: "接口经主代理实测；数据为 T 日 16:00 CET 左右发布的每日参考价（延迟数据，非实时）；按「免 key 且实测通过」准入并默认开启，仅作外汇的回退来源", date: "2026-12-09" },
    ],
    conditions: ["仅内存缓存，不持久化、不再分发", "参考价＝每日一次：报价标 delayed 与 warnings ecb-daily-reference，不冒充实时", "无昨收/今开/高低/成交量：一律 null"],
    maintainerNeeds: ["归档 frankfurter.dev 与 ECB 参考汇率使用条款并回填 evidence"],
  },
  {
    id: "ustreasury", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/probe/treasury-yield-2026.body / treasury-yield-2025.body：年度 CSV HTTP 200（19064 / 20155 字节，text/csv，CloudFront），表头 Date + 14 个期限列逐字核对，按日期降序、末行无换行符、缺期限为空格", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/engine-smoke/*：引擎真实传输 + 缺省 UA（不带地址时亦通，不按 UA 判别）+ 生产 5 秒上限，适配器全能力各跑一次", date: "2026-12-09" },
      { kind: "verify", ref: "s2/wire-samples/docs/treasury-yield-textview.html：官方说明页——「These rates are commonly referred to as \"Constant Maturity Treasury\" rates, or CMTs」「obtained by the Federal Reserve Bank of New York at or near 3:30 PM each trading day」「fixed maturities, currently 1, 1.5, 2, 3, 4 and 6 months and 1, 2, 3, 5, 7, 10, 20, and 30 years」；1.5 个月序列 2025-02-18 起", date: "2026-12-09" },
      { kind: "verify", ref: "s2/wire-samples/probe/ust-fred-compare.json：与 FRED 样本逐观察日对比——DGS10 45/45、DGS2 233/233、DGS30 233/233 逐值相等；10Y−2Y 同行相减与 T10Y2Y 234/234 相等 → 与 FRED 的 DGS 资产是同一观测量，挂在同一资产上互为来源", date: "2026-12-09" },
      { kind: "rights", note: "美国财政部为美国联邦政府机构，其雇员职务作品依 17 U.S.C. §105 不受美国版权保护；该数据页自身无版权声明，站点使用政策页未定位到（候选地址均 404）", date: "2026-12-09" },
      { kind: "decision", note: "接口经主代理以引擎真实传输实测；免 key、官方、公有领域；按「免 key 且实测通过」准入并默认开启", date: "2026-12-09" },
    ],
    conditions: ["署名 U.S. Department of the Treasury；仅内存缓存，不持久化、不再分发", "观测值不是价格：票面收益率单位 %，绝不冒充债券价格", "利差资产由同一观察日两列相减，标 derived-spread；无 vintage / 修订信息（releaseDate null）", "一个年度文件覆盖全部期限：最多取 2 个年度文件，不足按实际条数返回并标 observation-limit-capped"],
    maintainerNeeds: ["定位并归档财政部站点使用政策原文（公有领域声明）并回填 evidence"],
  },
  {
    id: "fred", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/probe/fred-ua-real-url.json：引擎真实传输 + 缺省 UA（带项目地址）+ 生产 5 秒上限，3 轮 × 8 序列（DFF/DGS10/DGS2/DTWEXBGS/UNRATE/CPIAUCSL/PAYEMS/GDPC1）24/24 HTTP 200，表头 observation_date,<序列名>", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/probe/ua-matrix.log：同一端点的 UA 判别——curl 默认 UA、python-requests UA、带项目地址的 RaxBox 标识 → 200；缺省 UA、浏览器 UA、node、不带地址的 RaxBox 标识 → 连接重置（curl exit 92）", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/engine-smoke/*：引擎真实传输 + 缺省 UA + 生产 5 秒上限，适配器全能力各跑一次", date: "2026-12-09" },
      { kind: "decision", note: "端点要求 UA 自报身份并带联系方式：引擎缺省 UA 改为带项目地址的诚实标识后通过，不伪装 curl / python / 浏览器。早先以 curl 默认 UA 取得的 11 个序列样本（s2/wire-samples/fred-<SERIES>.body，当日 5 次里 3 次传输层失败）不作为引擎条件下的通过依据", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/probe/fred-api-nokey.*：api.stlouisfed.org 无 key 返回 HTTP 400 JSON（可达；官方 JSON API 需注册 key，本任务不注册）", date: "2026-12-09" },
      { kind: "docs", ref: "provider-matrix.json#fred（调研记录，官方文档 fred.stlouisfed.org/docs/api/fred/）", note: "DGS/DFF/CPIAUCSL/UNRATE/PAYEMS/DTWEXBGS 为圣路易斯联储公有领域序列；VIXCLS 有版权署名要求未登记；不归档全库、不持久化", date: "2026-12-09" },
      { kind: "terms-missing", note: "公开图表端点不是官方 API、无接口条款归档；FRED API 条款原文亦未归档，带 key 通道未做线上实测", date: "2026-12-09" },
    ],
    conditions: ["观测值不是价格：收益率序列单位 %，绝不冒充债券价格", "仅内存展示，不持久化、不归档、不再分发", "署名：This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis."],
    maintainerNeeds: ["确认公开图表端点的程序化访问政策，或改走带 key 的官方 API，并留存证据", "归档 FRED API 条款与各序列权利说明并回填 evidence", "用合法 key 实测 observations / releases-dates 并留存样本"],
  },
  {
    id: "fednews", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/frb-press-rss.body：https://www.federalreserve.gov/feeds/press_all.xml HTTP 200，RSS 2.0，20 条，5 个类别", date: "2026-12-09" },
      { kind: "rights", note: "美联储理事会为美国联邦政府机构，其雇员职务作品依 17 U.S.C. §105 不受美国版权保护；该 RSS 为官方提供的订阅源", date: "2026-12-09" },
      { kind: "decision", note: "接口经主代理实测；只取标题/摘要/链接（内存），个案审批与处罚类不进资讯流；按「免 key 且实测通过」准入并默认开启", date: "2026-12-09" },
    ],
    conditions: ["署名 Federal Reserve Board；仅内存，不转载正文", "Monetary Policy 类别 importance=5，其余类别不评级"],
    maintainerNeeds: [],
  },
  {
    id: "builtin-calendar", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "verify", ref: "federalreserve.gov/monetarypolicy/fomccalendars.htm（FOMC 2026/2027 会议日）", date: "2026-12-09" },
      { kind: "verify", ref: "ecb.europa.eu/press/calendars/mgcgc/html/index.en.html（ECB 2026/2027 货币政策会议日）", date: "2026-12-09" },
      { kind: "verify", ref: "bankofengland.co.uk/monetary-policy/upcoming-mpc-dates（BoE 2026/2027 公布日）", date: "2026-12-09" },
      { kind: "verify", ref: "boj.or.jp/en/mopo/mpmsche_minu/index.htm（BoJ 2026/2027 议息会议与公布日）", date: "2026-12-09" },
      { kind: "note", note: "三家央行页面均未列出决议时刻：FOMC 14:00 美东、ECB 14:15/14:45 中欧、BoE 12:00 伦敦为各央行一贯安排，事件标 timeVerified:false", date: "2026-12-09" },
    ],
    conditions: ["零网络、零抓取：只收录已核对的官方日程", "没有公布值：到点后 awaiting，不伪造实际值", "覆盖到 2027-12-31，界面明示覆盖范围"],
    maintainerNeeds: ["每年第四季度核对并续写下一年日程（四家央行官方页）"],
  },
  /* ================= V4 新增：凭据门控（官方规范已核、无线上实测） ================= */
  {
    id: "tickflow", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09", needsCredential: true,
    evidence: [
      { kind: "spec", ref: "s2/wire-samples/docs/tickflow-openapi.json：官方 OpenAPI（TickFlow 行情数据 API 1.0.0）取回，适配器按规范重写", date: "2026-12-09" },
      { kind: "smoke", ref: "无 key 单次 GET 返回 HTTP 401（调研记录），证实 x-api-key 请求头门控", date: "2026-12-09" },
      { kind: "smoke-missing", note: "无合法 key，未做真实 smoke；响应形状只有规范依据，离线夹具按规范示例构造", date: "2026-12-09" },
      { kind: "terms-missing", note: "tickflow.org/legal/terms 条款原文未归档；按用户自备 key 的客户端模式登记", date: "2026-12-09" },
      { kind: "decision", note: "维护者决定准入：没有供应方书面许可；只有官方规范、没有线上实测（本任务不注册账号、不使用用户 Token），按「技术方案先实现并离线回归」登记为用户自备 key 的客户端模式，默认关闭，设 key 后仍须显式开启才发请求", date: "2026-12-09" },
    ],
    conditions: ["用户自备 API key（只走请求头，不进 URL、不进日志）", "默认关闭：设 key 后仍须显式开启才发请求", "条款未归档前缓存按最严：不持久化、不再分发", "港股 N.HK 与 A 股 ETF 的代码形态由规范示例推导，线上首次成功即视为校准"],
    maintainerNeeds: ["用合法账号实测 quotes/klines/instruments/metrics 并留存样本", "归档服务条款原文", "校准目录映射与量单位后回填 evidence"],
  },
  {
    id: "finnhub", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09", needsCredential: true,
    evidence: [
      { kind: "spec", ref: "s2/wire-samples/docs/finnhub-swagger-extracted.json：官方文档页内嵌 Swagger 2.0（Finnhub API 1.0.0）取回并逐端点核对", date: "2026-12-09" },
      { kind: "smoke", ref: "无 key 单次 GET 返回 HTTP 401（调研记录），证实 X-Finnhub-Token 门控", date: "2026-12-09" },
      { kind: "smoke-missing", note: "无合法 key，未做真实 smoke；premium-only 的 candles 与经济日历不声明", date: "2026-12-09" },
      { kind: "terms-missing", note: "Finnhub 服务条款原文未归档；按用户自备 key 的客户端模式登记", date: "2026-12-09" },
      { kind: "decision", note: "维护者决定准入：没有供应方书面许可；只有官方规范、没有线上实测（本任务不注册账号、不使用用户 Token），按「技术方案先实现并离线回归」登记为用户自备 key 的客户端模式，默认关闭，设 key 后仍须显式开启才发请求", date: "2026-12-09" },
    ],
    conditions: ["用户自备 API key（只走 X-Finnhub-Token 请求头）", "默认关闭：设 key 后仍须显式开启才发请求", "条款未归档前缓存按最严：不持久化、不再分发"],
    maintainerNeeds: ["用合法账号实测 quote/metric/market-status/news 并留存样本", "归档服务条款原文并回填 evidence"],
  },
  /* ================= V4 BLOCKED ================= */
  {
    id: "bls", admission: "BLOCKED", approvedAt: null, updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/bls-ics.body / bls-ics-curlua.body：bls.ics 对标识型 UA 与 curl 默认 UA 均返回 HTTP 403（Akamai Access Denied）", date: "2026-12-09" },
      { kind: "note", note: "调研记录曾记 smoke PASS，主代理复测推翻；不靠伪装浏览器 UA 绕过上游访问控制", date: "2026-12-09" },
    ],
    conditions: ["适配器保留为候选；解除 BLOCKED 需上游许可程序化访问或提供官方机器可读端点，并留存真实 smoke"],
    maintainerNeeds: ["确认 BLS 对自动化访问的政策；取得可用的官方发布日程接口"],
  },
  {
    id: "twelvedata", admission: "BLOCKED", approvedAt: null, updatedAt: "2026-12-09",
    evidence: [
      { kind: "spec-missing", note: "官方文档页为 JS 渲染、无机器可读规范可取（openapi.json 404）；响应形状无法独立核实", date: "2026-12-09" },
      { kind: "smoke-missing", note: "无合法 key，未做真实 smoke", date: "2026-12-09" },
    ],
    conditions: ["适配器保留为候选实现；严禁为达数量启用未经验证接口——核实响应形状并留存样本后方可改判"],
    maintainerNeeds: ["取得官方规范或合法账号样本，逐端点校准适配器"],
  },
  /* ================= 2026-12-12 解禁：真实冒烟已做 ================= */
  {
    id: "jin10", admission: "APPROVED", approvedAt: "2026-12-12", updatedAt: "2026-12-12", needsCredential: true,
    evidence: [
      { kind: "spec", note: "mcp.jin10.com/app 接入页：标准 MCP（Streamable HTTP）、Bearer Token、覆盖贵金属/外汇/期货/股市/快讯；页面为脚本渲染单页，无服务条款正文", date: "2026-12-12" },
      { kind: "smoke", note: "无 Token 的 initialize / tools/list 一律 HTTP 401「no bearer token」（2026-12-11 两次）：无匿名通路", date: "2026-12-11" },
      { kind: "smoke", note: "用户提供的 Token 真实冒烟（样本留存，Token 不入库）：initialize 回 serverInfo jin10-mcp 1.0.0、协议版本协商接受 2025-03-26；tools/list 共 8 个工具，适配器要求的 get_quote / get_kline / list_calendar / list_flash / search_flash 全部在册且参数名一致", date: "2026-12-12" },
      { kind: "smoke", note: "get_quote 实测 XAUUSD / XAGUSD / EURUSD / USDJPY / COPPER / 000001 / SPX / HSI 均返回 close / open / high / low / ups_price / ups_percent / volume / time（+08:00）；不支持的品种回 status 400 + 说明", date: "2026-12-12" },
      { kind: "smoke", note: "get_kline 实测：time 为截止时点、返回该时点之前最新在前的分钟 K，count 上限 100（101 被钳到 100），只回溯 24 小时——与适配器翻页写法一致；list_flash 游标翻页与 has_more 正常；list_calendar 238 条，star 1–5、affect_txt 取值 利多/利空/影响较小/未公布/空", date: "2026-12-12" },
      { kind: "catalog", note: "金十官方品种表 quote://codes 共 97 项，与内置目录按代码＋名称对上 27 项（贵金属 5、外汇 8、指数 14）写入 providerSymbols；USDCNH 在金十标注「美元/人民币」，在岸离岸不明，不进表", date: "2026-12-12" },
      { kind: "terms-missing", note: "服务条款与数据授权正文未归档（接入页没有，站内未找到）；按用户自备 Token 的客户端模式登记", date: "2026-12-12" },
      { kind: "quota-unknown", note: "真实日额度未查证：本地预算沿用保守自设硬顶（报价 50 / 分时 30 / 搜索 30）", date: "2026-12-12" },
      { kind: "decision", note: "维护者决定准入（2026-12-11 用户发令解禁并提供 Token 做冒烟）：没有供应方书面许可；按用户自备 Token 的客户端模式登记，默认关闭，设 Token 后仍须显式开启才发请求", date: "2026-12-12" },
    ],
    conditions: ["用户自备 Token（只走 Authorization 头，不进 URL、不进日志、错误两层清洗）", "默认关闭：设 Token 后仍须显式开启才发请求", "条款未归档前缓存按最严：不持久化、不再分发", "报价路由排在免费源之后（优先级 9）：免费源失败时才兜底；资讯流上显式启用后会排在东财之前先被调用，受本地日预算封顶"],
    maintainerNeeds: ["归档服务条款原文并回填 evidence", "查证真实日额度后校准 MKT_DAILY_BUDGET.jin10"],
  },
  /* ================= 2026-12-12 接入：官方契约已核、无凭据未做线上实测 ================= */
  {
    id: "hithink", admission: "APPROVED", approvedAt: "2026-12-12", updatedAt: "2026-12-12", needsCredential: true,
    evidence: [
      { kind: "spec", ref: "Hithink-Tech-Org/Financial-API@850d0e7 docs/api/{README,meta/tickers-search,a-share/prices,index/a-share-index,fund/fund-market,a-share/ipo-calendar-list,news/news-flash}.md：官方 REST 契约镜像（接口正文由官方文档源确定性同步）；逐端点核对信封 {code,message,request_id,data}、字段名、参数名（基金快照是单数 thscode）与错误码表", date: "2026-12-12" },
      { kind: "smoke", ref: "s2/wire-samples/probe/hithink-api-nokey-search.body / hithink-api-nokey-snapshot.body（2026-12-12 无 Key 探测：引擎真实传输 + 缺省 UA，不带任何凭据）：GET /api/meta/tickers/search?q=600519&limit=1 与 GET /api/a-share/prices/snapshot?thscodes=600519.SH 均 HTTP 200、application/json，信封 {code:2003, message:\"Missing X-api-key\", data:null, request_id}——端点可达、缺省 UA 未被拦、鉴权走 X-api-key 请求头；业务错误也是 HTTP 200，2003 归 auth；响应头 x-ratelimit-limit: 15（未认证请求的档位，已认证档位未知）", date: "2026-12-12" },
      { kind: "smoke", ref: "s2/wire-samples/probe/hithink-api-rejected-search.body / hithink-api-rejected-smoke-20261212.json（2026-12-12 用户提供的令牌，经适配器与引擎真实传输）：检索 6 次均 HTTP 200、信封 {code:2003, message:\"Invalid or revoked API key\"}，适配器归 auth；令牌未出现在任何 URL 或响应体里。该令牌不是本服务认可的 API Key（头部 kid 为 mcp-api，经查 MCP 入口的握手与工具清单不验凭据，数据调用同样回 2003）——只验证了「带凭据被拒 → auth」这条失败路径，数据路径仍未取到", date: "2026-12-12" },
      { kind: "smoke-missing", note: "带合法 Key 的数据路径未做真实 smoke（本机没有可用 API Key；2026-12-12 用户提供的令牌被数据层拒绝，见上一条）；code=0 的响应形状只有文档依据，离线夹具按文档示例构造（spec-based）", date: "2026-12-12" },
      { kind: "terms-missing", note: "服务条款与数据授权正文未归档（文档只写「实际权限、频率和时间范围以账号授权和接口文档为准」）；按用户自备 Key 的客户端模式登记", date: "2026-12-12" },
      { kind: "quota-unknown", note: "官方未公布额度：本地预算沿用同类凭据源的保守硬顶（每能力 480 / 日，按真实出网 HTTP 计）", date: "2026-12-12" },
      { kind: "decision", note: "2026-12-12 维护者指示「参考 Financial-API 查缺补漏功能」，据此登记为用户自备 Key 的客户端模式：没有供应方书面许可、带 Key 的数据路径没有线上实测（只做过无 Key 探测与一次被拒的带令牌请求）；默认关闭，设 Key 后仍须显式开启才发请求。准入决定待维护者复核", date: "2026-12-12" },
    ],
    conditions: ["用户自备 API Key（只走 X-api-key 请求头，不进 URL、不进日志、错误两层清洗）", "默认关闭：设 Key 后仍须显式开启才发请求", "条款未归档前缓存按最严：不持久化、不再分发", "接入面只有 A 股个股 / ETF / 指数（含同花顺板块指数）的检索、报价、日线，与沪深京新股日历、A 股栏目快讯；LOF 只有快照没有日线、场外基金只有净值（不入目录）；分钟 K、港股美股行情在该服务的公开接入范围之外，不接", "路由排在免费源与 tickflow / finnhub 之后（优先级 9）"],
    maintainerNeeds: ["复核本条准入决定（登记时维护者只给了「查缺补漏」的指示，未单独明示准入）", "归档服务条款与数据授权原文并回填 evidence", "用合法 Key 实测 search / snapshot / historical / ipo / flash 并留存样本，校准字段与量单位（ETF 文档没写成交量单位；指数文档字段表经引用链是「股」、示例量额比隐含「手」，实测前不给）；确认新股日历单次是否全量（文档提分页但没有可传的页参数）、快讯 encoded_url 的主机名与限流阈值（未认证请求响应头 x-ratelimit-limit 15；参考实现按约 5 QPS 自设客户端间隔）", "查证真实额度后校准 MKT_DAILY_BUDGET.perProvider.hithink"],
  },
  /* ================= LeekFund 线（2026-12-16）：条款已审、冒烟待执行 ================= */
  {
    id: "tiantian", admission: "APPROVED", approvedAt: "2026-12-16", updatedAt: "2026-12-16",
    evidence: [
      { kind: "terms-review", ref: "goal-evidence run-001/S1/provider-reviews/tiantian-fund-review.md（2026-12-16）：东财系法律声明有「程序不得干扰/不合理负载＋版权禁转载＋行情再传播需交易所书面同意」三条硬约束但无禁查明文；fund.eastmoney.com / fundf10.eastmoney.com 无 robots 禁抓（F10 族 robots 事实允许）；天天系条款为免责性质（数据仅供参考、无反爬条款）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S1/wire-samples/sp-1-nav-latest-jjjz.txt（jjjz_000001.html 200：HTML 净值表含净值日期/单位净值/累计净值/日增长率）+ sp-3-fundsearch-api.txt（fundsuggest FundSearchAPI.ashx 200：纯 JSON 信封 ErrCode/Datas，CODE/NAME/CATEGORY/JP 直接可取，无回调包装）+ sp-5-profile.txt（档案页 200：18 张表，内嵌 top10 持仓表与管理人/成立日/类型区块）+ smoke-result.json / smoke-report.md（2026-12-16 受控冒烟：6 请求、间隔 ≥5.2s、诚实 UA、零拦截）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S1/wire-samples/sp-2-nav-history-p2.txt + sp-4-holdings-jjcc.txt（2026-12-16）：F10DataApi.aspx 301→404、FundArchivesDatas.aspx 404——F10 系 aspx 文本接口已下线", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S2/wire-samples2/sp-9-*.txt（2026-12-16 P2 探测）：api.fund.eastmoney.com/f10/lsjz 带 Referer fundf10 ErrCode=0——信封 {Data.LSJZList[], TotalCount, PageIndex, PageSize} 经典 offset 分页，14 字段（FSRQ/DWJZ/LJJZ/JZZZL/SGZT/SHZT/FHFC…）；fund.nav.history 替代端点打通（Referer 是技术要求如实记录，非许可）；SP-11 复核：档案页静态 HTML 无内嵌持仓表（与 SP-5 初读矛盾如实记录），jjcc 已死——fund.holdings 维持无端点", date: "2026-12-16" },
      { kind: "spec", ref: "上游 pinned 425bc79 fundHistory.ts（lsjz 分页端点）/fundPosition.ts（FundArchivesDatas jjcc）/fund-info-panel services.ts（档案页）——接口形态证据，不是许可证据", date: "2026-12-16" },
      { kind: "decision", note: "维护者决定（goal 授权执行）：没有供应方书面许可；登记为 APPROVED + 默认关闭；冒烟通过前不路由不发请求。fundgz 估值端点无公开条款且逐码形态违反批量前置（契约 LK-11），BLOCKED 不接", date: "2026-12-16" },
    
      { kind: "decision", note: "2026-12-16 维护者决定：默认改为开启——新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭", date: "2026-12-16" },],
    conditions: ["默认开启（2026-12-16 维护者决定）：设置的数据源中心可逐源关闭", "端点面只有冒烟通过的四族：fund.nav.latest（D-e2e 实证 jjjz 页静态表已下线——换基 api.fund f10/lsjz 首页取最新观察日行，与 history 同端点同门）、fund.search（fundsuggest 纯 JSON）、fund.profile（档案页受限结构提取；D-e2e 实证页面 A/B 变体轮换——parse 失败重试一次，持续命中劣化变体时如实 parse）、fund.nav.history（api.fund f10/lsjz 带 Referer fundf10，JSON 信封分页）", "F10DataApi/FundArchivesDatas aspx 端点已下线不接；fundgz.1234567.com.cn 不接；push2 域不接；fundmobapi（App 身份参数）不接；FundGuZhi/GetFundGZList 匿名 ErrCode=4（SP-10）——fund.estimate 仍无批量端点不登记（契约 LK-11 前置）", "fund.ranking / fund.holdings 无可用端点不声明（SP-11 复核：档案页持仓表为 JS 注入非静态）", "缓存从严：不持久化行情原文；HTML 提取只经审查的受限结构"],
    maintainerNeeds: ["归档东财法律声明原文并回填 evidence", "fund.holdings 档案页内嵌表的报告期语义核验", "历史净值替代形态（jjjz 分页或 api.fund 带 Referer）另审"],
  },
  {
    id: "sina-boards", admission: "APPROVED", approvedAt: "2026-12-16", updatedAt: "2026-12-16",
    evidence: [
      { kind: "terms-review", ref: "goal-evidence run-001/S2/wire-samples2/sp-7-*.txt（2026-12-16 P2 探测）：vip.stock.finance.sina.com.cn robots.txt 404（https/http 双查）——无禁抓规则声明；sina 主源既有「不扩大抓取面」条件以独立源行绕开冲突（板块族端点单独准入）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S2/wire-samples2/sp-7-*.txt（newFLJK.php 行业列表：GBK、S_Finance_bankuai_ 对象、25+ 行业 node id）+ sp-8-*.txt（Market_Center.getHQNodeData 成分：GBK JSON 数组 15 行 × 20 字段 symbol/code/name/trade/changepercent/mktcap/nmc/turnoverratio）；全程零封禁", date: "2026-12-16" },
      { kind: "decision", note: "维护者决定（goal 授权全做）：没有供应方书面许可；独立源行登记（不复用 sina 主源条件面）；默认关闭；端点面只有 sector.list / sector.members（行业族，newFLJK + getHQNodeData）；GBK 解码；概念/地区族未探测不接；sector.flow 不接（push2 域）", date: "2026-12-16" },
    
      { kind: "decision", note: "2026-12-16 维护者决定：默认改为开启——新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭", date: "2026-12-16" },],
    conditions: ["默认开启（2026-12-16 维护者决定）：设置的数据源中心可逐源关闭", "端点面只有行业板块列表与成分（newFLJK.php / Market_Center.getHQNodeData）；概念与地区族未冒烟不接；资金流不接（push2 域禁抓）", "GBK 解码有界；成分分页按 node+page", "缓存从严：开市 TTL，不持久化原文"],
    maintainerNeeds: ["概念/地区族探测后另审", "归档新浪条款原文"],
  },
  {
    id: "eastmoney-data", admission: "APPROVED", approvedAt: "2026-12-16", updatedAt: "2026-12-16",
    evidence: [
      { kind: "terms-review", ref: "goal-evidence run-001/S1/provider-reviews/eastmoney-data-review.md（2026-12-16）：push2.eastmoney.com robots 全站 Disallow（实取）→ sector/flow/breadth/instrument.flow 五能力 BLOCKED 不接；datacenter-web.eastmoney.com 无 robots 禁抓，disclosure 五子列表（lhb/dazong/rzrq/gaoguan/xingu）TERMS-SILENT（法定披露公开属性强、接口无许可）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S1/wire-samples/sp-6-lhb.txt（RPT_DAILYBILLBOARD_DETAILSNEW 200：85 行、TRADE_DATE+38 字段）+ sp-6-dazong.txt（大宗 PASS；不带 filter 返回 68.7 万行全量——生产必须带日期 filter）+ sp-6-rzrq.txt / sp-6-gaoguan.txt / sp-6-xingu.txt（HTTP 200 + success:false code:9501 报表名无效——三个子列表不接）+ smoke-result.json（2026-12-16 受控冒烟：5 请求、零拦截；健康判断必须看 success 字段）", date: "2026-12-16" },
      { kind: "decision", note: "维护者决定（goal 授权执行）：没有供应方书面许可；仅 disclosure.list 一个能力可推进（zengfa/peigu/report 三子列表形态 UNKNOWN，冒烟核实后才可声明）；默认关闭；冒烟若遇验证码/签名 → 立即降级 BLOCKED 并留证", date: "2026-12-16" },
    
      { kind: "decision", note: "2026-12-16 维护者决定：默认改为开启——新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭", date: "2026-12-16" },],
    conditions: ["默认开启（2026-12-16 维护者决定）：设置的数据源中心可逐源关闭", "端点面只有 disclosure.list 且仅 lhb / dazong 两个子列表冒烟通过；rzrq/gaoguan/xingu reportName 无效不接，zengfa/peigu/report 形态未核实不接", "sector.list/members/flow、market.breadth、instrument.flow 一律 BLOCKED（push2 robots 禁抓）", "datacenter API 健康判断必须看 success 字段（HTTP 200 + 业务错是常态形态）；请求必须带日期 filter（不带的端点返回全量）", "缓存从严：按交易日 TTL，不持久化原文"],
    maintainerNeeds: ["rzrq/gaoguan/xingu 正确 reportName 另证", "zengfa/peigu/report 形态核实", "归档东财法律声明原文"],
  },
  /* ================= 加固轮（2026-12-16）：牛熊风向标 emdatah5 波 ================= */
  {
    id: "eastmoney-emdatah5", admission: "APPROVED", approvedAt: "2026-12-16", updatedAt: "2026-12-16",
    evidence: [
      { kind: "terms-review", ref: "goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/emdatah5-robots.txt（2026-12-16 P3 探测）：emdatah5.eastmoney.com/robots.txt 404——无 robots 文件、无禁抓声明（如实记「无 robots（404）」，不是许可）；东财系法律声明硬约束与 eastmoney-data 行同审查结论（程序不干扰/版权禁转载，本源只读数字快照不转载文本）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/emdatah5-updown.txt（2026-12-16）：GET /dc/NXFXB/GetUpDownData 200（112ms、159B、text/html 包 JSON 数组）——真涨跌家数 time/up/down（1416/3698）+ t/tn/b/rn*/rp* 字段语义未解（上游组件快照缺失，run-001/S0/upstream-src/dc-nxfxb-index.tsx 不渲染它们）→ 不冒充涨跌停家数", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/emdatah5-hottheme.txt（2026-12-16）：GET /dc/NXFXB/GetHotTheme 200（96ms）——Data 行 CategoryCode/CategoryName/CZDF/SecurityCode/SecurityName/SZDF 六字段经上游渲染代码 dc-nxfxb-index.tsx 确证；TableName/TotalPage 等信封字段不透传", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/p3-result.json（2026-12-16 受控冒烟：全程零拦截、诚实 UA）", date: "2026-12-16" },
      { kind: "decision", note: "维护者决定（goal 授权执行）：没有供应方书面许可；登记为 APPROVED + 默认关闭；端点面只有冒烟通过的两端点（GetUpDownData / GetHotTheme），不扩抓取面；上游无分页参数证据不猜页参；涨跌停字段语义未解前 LF-066（涨跌停家数）维持 BLOCKED", date: "2026-12-16" },
    
      { kind: "decision", note: "2026-12-16 维护者决定：默认改为开启——新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭", date: "2026-12-16" },],
    conditions: ["默认开启（2026-12-16 维护者决定）：设置的数据源中心可逐源关闭", "端点面只有 GetUpDownData 与 GetHotTheme 两个冒烟通过的端点", "响应体 text/html 包 JSON：按内容解析、Content-Type 不校验；up/down/CZDF 等数值白名单 fail-closed", "flat/limitUp/limitDown/amountTotal 无语义依据恒 null（t/tn/b/rn*/rp* 字段语义未解）；涨跌停家数语义核实前不得冒充", "缓存从严：内存 TTL（广度 60s/热点主题 300s），不持久化原文"],
    maintainerNeeds: ["GetUpDownData t/tn/b/rn*/rp* 字段语义另证（LF-066 解锁前提）", "GetHotTheme 分页参数证据（TotalPage>1 时是否可翻页）", "归档东财法律声明原文"],
  },
];

/* 默认路由优先级（契约分册 §5）：已核对的官方/公开源与轻量免费源在前，延迟数据与凭据源在后。 */
const PROV_DEFAULT_PRIORITY = {
  "builtin-calendar": 1, sina: 1,
  tencent: 2, ustreasury: 2, coinbase: 3, coingecko: 3, fred: 3,
  fednews: 8, frankfurter: 8, tickflow: 7, finnhub: 8,
  eastmoney: 10, jin10: 9, bls: 11, twelvedata: 9, hithink: 9,
  tiantian: 8, "eastmoney-data": 8,
  "sina-boards": 2,
  "eastmoney-emdatah5": 5,   // 加固轮：A 股轮换族快照源，排免费官方源之后、资讯聚合类之前
};

/* 登记门：admission 表 × 配置（× 凭据）→ { instruments, providers, routes }。
 * admission 参数允许测试注入等效形状的表；没传才用受审登记表。
 * credentialGet(profile) 可选：required 凭据模式的源没有可用凭据就不登记——不进路由链，
 * 查询直接落到其它源；optional 模式（公开档可用）有则带、没有照常登记。
 * instruments 可选（自定义资产并入后的全量目录）；没传用内置目录。 */
function mktBuildRegistry(opts) {
  const o = opts == null ? {} : opts;
  // 传了但不是非空数组（空数组、null、字符串）→ 一个都不登记：畸形入参不得静默换成生产登记表（fail-closed）
  const table = o.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(o.admission) ? o.admission : []);
  const config = o.config == null ? {} : o.config;
  const providersCfg = config.providers == null ? {} : config.providers;
  const routesCfg = config.routes == null ? {} : config.routes;
  const credentialGet = typeof o.credentialGet === "function" ? o.credentialGet : null;
  const instruments = Array.isArray(o.instruments) && o.instruments.length ? o.instruments : MKT_INSTRUMENTS;
  const factories = {
    sina: mktSinaCreate,
    tencent: mktTencentCreate,
    eastmoney: mktEastmoneyCreate,
    coingecko: mktCoingeckoCreate,
    coinbase: mktCoinbaseCreate,
    frankfurter: mktFrankfurterCreate,
    ustreasury: mktUstreasuryCreate,
    fred: mktFredCreate,
    bls: mktBlsCreate,
    tickflow: mktTickflowCreate,
    twelvedata: mktTwelveDataCreate,
    finnhub: mktFinnhubCreate,
    hithink: mktHithinkCreate,
    jin10: mktJin10SourceCreate,
    "builtin-calendar": mktBuiltinCalendarCreate,
    fednews: mktFedNewsCreate,
    /* LeekFund 线（2026-12-16）：A04/A05 交付的两工厂接线（默认关；冒烟端点面见各登记行）。 */
    tiantian: mktTiantianFundCreate,
    "eastmoney-data": mktEastmoneyDataCreate,
    /* A7（2026-12-16）：板块域工厂接线（登记行 P2 已就位、默认关）。 */
    "sina-boards": mktSinaBoardsCreate,
    /* 加固轮（2026-12-16）：牛熊风向标工厂接线（P3 冒烟已过、默认关）。 */
    "eastmoney-emdatah5": mktEmdatah5Create,
  };
  const providers = [];
  for (const rec of table) {
    if (!rec || typeof rec.id !== "string") continue;
    if (rec.admission !== "APPROVED") continue;               // 准入门（双层 fail-closed 的第一层）
    const cfg = mktIsOwn(providersCfg, rec.id);
    if (!cfg || cfg.enabled !== true) continue;               // 配置里显式启用才登记
    const factory = mktIsOwn(factories, rec.id);
    if (typeof factory !== "function") continue;
    let adapter = null;
    /* 工厂第二参交「该源此刻有没有凭据」：个别源的能力面随凭据变化（如 FRED 的经济日历只有带 Key 的
       官方通道——没 Key 就不该声明，否则每次日历合并都白跑一趟并落一个 unconfigured 失败）。 */
    try { adapter = factory(instruments, { hasCredential: (pid) => Boolean(credentialGet && credentialGet(pid)) }); } catch (e) { adapter = null; }
    if (!adapter || adapter.id !== rec.id) continue;
    const mode = mktCredentialMode(rec.id, adapter.manifest);
    if (mode === "required" && (!(credentialGet && credentialGet(rec.id)))) continue;   // 需凭据的源无凭据不登记
    providers.push(adapter);
  }
  providers.sort((a, b) => {
    const pa = a.manifest && a.manifest.priority != null ? a.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, a.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, a.id));
    const pb = b.manifest && b.manifest.priority != null ? b.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, b.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, b.id));
    if (pa !== pb) return pa - pb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;           // 同优先级按 id 稳定排序（登记顺序不影响路由）
  });
  /* 路由：按能力列已登记源；config.routes 只能重排已登记且声明该能力的源（fail-closed 过滤）。
   * 纯本地能力（trading.clock）不建路由。 */
  const routes = Object.create(null);
  for (const cap of MKT_CAPABILITIES_STAGE_A) {
    if (MKT_LOCAL_CAPABILITIES.indexOf(cap) >= 0) continue;
    const declaring = [];
    for (const p of providers) {
      if (provDeclares(p.manifest, cap, null) || provCapabilityHasAny(p.manifest, cap)) declaring.push(p.id);
    }
    if (!declaring.length) continue;
    const ordered = [];
    const override = mktIsOwn(routesCfg, cap);
    if (Array.isArray(override)) {
      for (const pid of override) {
        if (declaring.indexOf(pid) >= 0 && ordered.indexOf(pid) < 0) ordered.push(pid);
      }
    }
    for (const pid of declaring) {
      if (ordered.indexOf(pid) < 0) ordered.push(pid);
    }
    routes[cap] = ordered;
  }
  return { instruments, providers, routes };
}

/* 该 provider 是否为某能力声明了至少一个 instrument。 */
function provCapabilityHasAny(manifest, capability) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (c && c.capability === capability && Array.isArray(c.instrumentIds) && c.instrumentIds.length) return true;
  }
  return false;
}
