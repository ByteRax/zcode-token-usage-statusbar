/* src/overlay/05-market-settings.js —— ⚙「市场行情」分区。
 * 分区 HTML / 点击·change 委托 / 回填 / market-config-get·set·reset 接线。09 分片的面板级委托按
 * .zu-mkt 根认领后调用（同 05-resmon-settings 模式：zuMktSettingsSync(panel) / zuMktSettingsClick(el) /
 * zuMktSettingsChange(el) / zuMktSecActive(panel)）；配置与状态的事实源是运行目录 market-v4-config.json /
 * market-v4-status.json（契约 B，specs/market-v4-bridge-contract.md §8），渲染端只经主进程桥读写（冷文件
 * inject-main 的 market-* 动作；旧主进程动作不存在 → 「需要重启」提示，写入同样给出该提示，不静默失败）。
 * 本分片无定时器、无监听：数据靠分区激活时的 market-config-get 与主进程文件变化推送 {marketSettings}
 * （00/01 分片消费入 state.marketSettings，zuMktOnPush 跟进回填）两路；热重载后模块状态归零，靠激活/面板
 * 打开重新 get。
 * 数据源表数据驱动：名称表 ZU_MKT_SOURCES 覆盖全部 APPROVED 源（[id, zh, en, needsCredential]，与
 * src/market/providers/01-admission.cjs 同源，一致性由 tests/overlay-market-settings.test.cjs 锁定）；
 * 已退役源（bls/twelvedata，2026-12-17 用户令删除配置）不显示为可切换项。需凭据的源（tickflow/finnhub/jin10/hithink）走「按数据源」凭据行：
 * 选源 → 粘贴 Token → 保存/清除，经主进程 market-credential-write {action, providerId, token} 落请求文件、
 * 挂载执行凭据事务并回执；凭据状态读 status.credentialSet[providerId] 布尔，Token 只写不读、不进日志。
 * 「打开行情工作区」按钮复用 05-market-nav.js 的 zuMktNavOpen（直开优先 + open-ext-view 兜底，跨片 typeof
 * 守卫调用，不新造通道）。顶层只有 var 与 function；远控页（__zusageMobileMode）分区不可见，全部函数早退。 */
/* 全部 APPROVED 数据源（id 与 market-v4-config.json 的 market_providers 键一致；第 4 列=需凭据；
 * 名称与 src/market/providers/01-admission.cjs 的 16 条登记表同源——BLOCKED 两源不进表；
 * 金十 2026-12-12 解禁：需 Token、默认关；同花顺 2026-12-12 接入：需 API Key、默认关）。
 * 表序＝面板里的呈现顺序：金十第一、同花顺第二，其余按登记表顺序。工作区设置页「数据源中心」的顺序
 * 另由 extension-view-market.js 的 SETTINGS_SOURCE_MOVES 调（金十、同花顺排在腾讯财经前面）。 */
var ZU_MKT_SOURCES = [
  ["jin10", "金十数据", "Jin10", true],   /* 2026-12-12 用户指定：排在数据源第一位（行内带「Token 设置／如何设置」） */
  ["hithink", "同花顺金融数据", "Hithink Finance Data", true],   /* 2026-12-13：紧跟金十排第二——原先垫底，用户反馈在设置项里找不到它的配置行 */
  ["sina", "新浪财经", "Sina Finance", false],
  ["tencent", "腾讯财经", "Tencent Quotes", false],
  ["eastmoney", "东方财富", "Eastmoney", false],
  ["coingecko", "CoinGecko", "CoinGecko", false],
  ["coinbase", "Coinbase", "Coinbase", false],
  ["frankfurter", "Frankfurter 汇率", "Frankfurter FX", false],
  ["ustreasury", "美国财政部", "U.S. Treasury", false],
  ["fred", "圣路易斯联储 FRED", "FRED (St. Louis Fed)", false],
  ["fednews", "美联储新闻稿", "Fed Press", false],
  ["builtin-calendar", "内置央行日程", "Builtin central-bank calendar", false],
  ["tickflow", "TickFlow", "TickFlow", true],
  ["finnhub", "Finnhub", "Finnhub", true],
  /* LeekFund 线（2026-12-16）：两新源免 key、默认关（冒烟后转正）。 */
  ["tiantian", "天天基金", "Tiantian Fund", false],
  ["sina-boards", "新浪板块", "Sina Boards", false],   // 登记表序：sina-boards 在 eastmoney-data 前
  ["eastmoney-data", "东财数据中心", "Eastmoney Data", false],
  ["eastmoney-emdatah5", "东财牛熊风向标", "Eastmoney Bull-Bear", false],   /* 2026-12-16 加固轮 P3：涨跌家数/热点主题冒烟 PASS、默认关 */
];
/* 需凭据的源的「如何设置」外链：[官方页, 中文标题, 英文标题]，全写死（不读任何来自状态的地址）。金十＝自助申请页
 * （接入说明；页面无服务条款正文）；同花顺＝API Key 管理页（Financial-API docs/api/README.md「API Key 管理页」）；
 * TickFlow＝控制台的 API Key 管理页（官网首页「管理 API Keys」所指）、Finnhub＝控制台（官方文档写明 API Key 在 Dashboard）
 * ——这两家 2026-12-13 用户指定补上，未登录都会先到登录页。 */
var ZU_MKT_HELP_URLS = {
  jin10: ["https://mcp.jin10.com/app/", "打开金十数据开放平台：申请或管理 Token", "Open the Jin10 open platform to get or manage a token"],
  hithink: ["https://fuyao.aicubes.cn/admin/", "打开同花顺金融数据管理页：申请或管理 API Key", "Open the Hithink Finance Data console to get or manage an API key"],
  tickflow: ["https://tickflow.org/dashboard/keys/", "打开 TickFlow 控制台：申请或管理 API Key", "Open the TickFlow console to get or manage an API key"],
  finnhub: ["https://finnhub.io/dashboard", "打开 Finnhub 控制台：申请或管理 API Key", "Open the Finnhub dashboard to get or manage an API key"],
};
/* Token 长度上限：与行情视图设置页、挂载 credential.set／凭据请求文件、主进程域 market-credential-write 同一上限。
 * 2026-12-13 从 256 放宽到 4096：同花顺 API Key 是约 900 字符的 JWE（真机输入框里 930），旧上限让同花顺这类长 Key 存不进去。 */
var ZU_MKT_CRED_TOKEN_MAX = 4096;
/* Token 字符门（2026-12-13）：首尾空白去掉后只含可见 ASCII（0x21–0x7E，无空格），与其余四处同一口径——凭据要放进
 * HTTP 请求头，中文、全角、空格、换行发不出去；只查长度会把一段中文备注当凭据收下，之后每次请求都报「网络异常」。 */
var ZU_MKT_CRED_TOKEN_RE = /^[\x21-\x7e]+$/;
var ZU_MKT_BOOL_KEYS = ["market_enabled", "market_nav_enabled", "market_chip_enabled", "market_chip_portfolio_summary"];
var ZU_MKT_CHIP_MODES = ["compact", "fixed", "detail", "multi", "rotate", "hidden"];   // v661：detail 档（标准文案＋当日高低，放不下自动回落标准）；V4：rotate 档（轮播已关注资产）；v801：multi 档（容量 3、溢出 +N，LK-12）
/* v801 芯片模板（LF-101）：≤120 字、占位符白名单——白名单外的 {…} 片段保存时整段删除（与挂载归一、
 * 行情视图设置页 38-locate 分片的 chipTplSanitize 同口径）。 */
var ZU_MKT_CHIP_TPL_FIELDS = ["name", "code", "symbol", "price", "change", "changePercent"];
var ZU_MKT_CHIP_TPL_MAX = 120;
function zuMktChipTplClean(s) {
  return String(s == null ? "" : s).replace(/\{[^{}]*\}/g, function (frag) {
    return ZU_MKT_CHIP_TPL_FIELDS.indexOf(frag.slice(1, -1)) >= 0 ? frag : "";
  }).slice(0, ZU_MKT_CHIP_TPL_MAX);
}
var zuMktGetAt = 0;        /* 上次 market-config-get 发起时刻（激活与面板打开同帧去重；2s 节流） */
var zuMktNeedRestart = false;  /* market-config-* 回执是「动作不存在」= 旧主进程（冷文件未重启） */
var zuMktAlive = null;     /* get 回执 statusAlive（null=未知；false=状态文件里的 pid 已死） */
var zuMktLastPid = null;    /* 上次见过的状态文件 pid：扩展进程换了就把 zuMktAlive 放回未知，等下一次 get 重新判定 */
var zuMktCorrupt = false;  /* get 回执 corrupt：配置文件存在但 JSON 解析失败 */
var zuMktNote = null;      /* 分区自己的操作反馈 {text, err}；成功 4s 后由下一次同步清掉（无定时器），失败保留到下一次操作 */
var zuMktNoteAt = 0;
var zuMktCredMsg = null;   /* 凭据行自己的行内反馈 {text, err, pid}：落在凭据行状态字里——分区顶部的提示在长面板里常滚出视口，保存/清除的结果与校验不过的原因都要在按钮旁看得见；成功 4s 后由下一次同步清掉（无定时器），失败保留到下一次凭据操作；改这一行的输入框、分区 DOM 重建时一并作废 */
var zuMktCredMsgAt = 0;
function zuMktEsc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function zuMktSourceName(id) {
  for (var i = 0; i < ZU_MKT_SOURCES.length; i++) {
    if (ZU_MKT_SOURCES[i][0] === id) return L(ZU_MKT_SOURCES[i][1], ZU_MKT_SOURCES[i][2]);
  }
  return id;
}
/* 凭据状态（V4 按源）：读状态文件 credentialSet[providerId] 布尔；状态文件缺席或键不在 → null（未知）。 */
function zuMktCredSetOf(pid) {
  var st = (typeof state !== "undefined" && state && state.marketSettings && state.marketSettings.status) || null;
  var cs = st && typeof st === "object" && st.credentialSet && typeof st.credentialSet === "object" && !Array.isArray(st.credentialSet) ? st.credentialSet : null;
  if (!cs || cs[pid] === undefined) return null;
  return cs[pid] === true;
}
function zuMktCfgOf() {
  var c = typeof state !== "undefined" && state && state.marketSettings && state.marketSettings.config;
  return (c && typeof c === "object" && !Array.isArray(c)) ? c : null;
}
/* 准入判定：V4 状态文件的 providers[].admission !== "APPROVED" 即未准入；拿不到状态（挂载未运行）按未知
 * 处理——不禁用、不标（此刻改配置正是面板的用途，写入是否受理由主进程按归一化裁决）。 */
function zuMktAdmissionOf(id) {
  var st = (typeof state !== "undefined" && state && state.marketSettings && state.marketSettings.status) || null;
  var list = st && Array.isArray(st.providers) ? st.providers : null;
  if (list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i].admission === "APPROVED";
    }
  }
  return null;
}
/* ---------- 分区正文（06 buildPanel 经 typeof 守卫拼进 <section data-sec="market">；<style> 挂根内） ---------- */
/* v800：设置行改「文字左、控件右」（与面板其他行一致）；label 包裹保持点击文字聚焦控件 */
function zuMktSetRow(input, title, note) {
  return '<label class="zu-mkt-setrow"><span class="zu-mkt-settext">' + title + '<em>' + note + '</em></span>' + input + '</label>';
}
function zuMktSettingsHtml() {
  if (typeof window !== "undefined" && window.__zusageMobileMode) return "";
  zuMktCredMsg = null;   // 分区 DOM 重建（切换界面语言、热重载后；关了再开不重建）时 Token 输入框都是空的：行内反馈跟着作废，不对着空输入框留着
  var h = '<div class="zu-mkt" data-zu-mkt-root><style>' +
    '.zu-mkt{min-width:0}' +
    '.zu-mkt .zu-mkt-status{padding:8px 2px 2px;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));line-height:1.5;overflow-wrap:anywhere}' +
    '.zu-mkt .zu-mkt-corrupt{padding:2px 2px 6px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c));line-height:1.5}' +
    '.zu-mkt .zu-mkt-note{padding:4px 2px 6px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));min-height:1em;overflow-wrap:anywhere}' +
    '.zu-mkt .zu-mkt-sel{height:28px;padding:0 6px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);max-width:220px}' +
    '.zu-mkt .zu-mkt-num{width:64px;height:28px;padding:0 7px;box-sizing:border-box;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);font-variant-numeric:tabular-nums;text-align:right}' +
'.zu-mkt .zu-mkt-setrow{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px}' +   /* 左右 14px 与面板通用行同值，勿省 */
    '.zu-mkt .zu-mkt-setrow>span{flex:1;min-width:0}' +
    '.zu-mkt .zu-mkt-setrow>select,.zu-mkt .zu-mkt-setrow>input{flex:none}' +
    '.zu-mkt .zu-mkt-bad[hidden],.zu-mkt .zu-mkt-btn[hidden],.zu-mkt .zu-mkt-cred-note[hidden]{display:none}' +
    '.zu-mkt .zu-mkt-setrow.zu-mkt-setrow-off{opacity:.5}' +   /* 前提不成立的行整体置灰（控件同时禁用） */
    '.zu-mkt .zu-mkt-setrow>.zu-mkt-btn+.zu-mkt-btn{margin-left:-4px}' +
    '.zu-mkt .zu-mkt-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 2px}' +
    '.zu-mkt .zu-mkt-btn{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:7px;padding:5px 10px;color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:transparent;white-space:nowrap;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer}' +
    '.zu-mkt .zu-mkt-btn:hover:not(:disabled){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}' +
    '.zu-mkt .zu-mkt-btn.zu-mkt-btn-danger{color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));border-color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444))}' +
    '.zu-mkt .zu-mkt-bad{display:inline-block;border:1px solid var(--zu-ui-c-warning,var(--color-warning,#d3a84c));border-radius:5px;padding:0 5px;margin-right:6px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c));white-space:nowrap}' +
    '.zu-mkt .zu-mkt-cred{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:0 14px 12px;margin-top:-6px}' +
    '.zu-mkt .zu-mkt-tok{width:210px;height:28px;padding:0 8px;box-sizing:border-box;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px)}' +
    '.zu-mkt .zu-mkt-credstate{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));white-space:normal;overflow-wrap:anywhere;flex:0 0 auto;max-width:100%}' +   /* 状态字里也落保存／清除的结果与校验原因（长句）：放得下整条留在按钮旁，放不下整条换行，窄到一条都放不下才在内部折行——不横向溢出 */
    '.zu-mkt .zu-mkt-credstate.zu-mkt-cred-ok{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}' +
    '.zu-mkt .zu-mkt-credstate.zu-mkt-cred-err{color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444))}' +
    '.zu-mkt .zu-mkt-cred-note{min-width:0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5}' +
    '</style>';
  h += '<div class="zu-mkt-status" role="status" aria-live="polite"></div>' +
    '<div class="zu-mkt-corrupt" role="status" hidden></div>' +
    '<div class="zu-mkt-note" role="status" aria-live="polite"></div>';
  h += '<div class="zu-settings-card">';
  h += zuMktSetRow('<input type="checkbox" class="zu-mkt-b" data-zu-mkt="market_enabled">',
    L("市场行情总开关", "Market quotes master switch"),
    L("开启并启用数据源后才会联网；关闭时行情引擎同步停止，已选品种与偏好保留。", "Network access starts only after this is on and a data source is enabled; turning it off stops the engine and keeps your instruments and preferences."));
  h += zuMktSetRow('<input type="checkbox" class="zu-mkt-b" data-zu-mkt="market_nav_enabled">',
    L("侧栏「市场行情」入口", "Sidebar Market quotes entry"),
    L("开启后，左侧主导航「上下文洞察」下方显示「市场行情」入口（点击在右侧边面板打开行情页）；右侧边面板「+」新标签页的「扩展」分区也有同一入口。", "Shows the Market quotes entry in the left primary nav below Context Insights (clicking opens the market page in the side pane). The same entry also exists in the Extensions section of the side pane's + new-tab page."));
  h += zuMktSetRow('<input type="checkbox" class="zu-mkt-b" data-zu-mkt="market_chip_enabled">',
    L("输入框行情芯片", "Composer market chip"),
    L("在输入框工具行显示行情芯片。", "Shows the market chip on the composer toolbar."));
  h += zuMktSetRow('<select class="zu-mkt-sel zu-mkt-mode" aria-label="' + L("芯片样式", "Market chip style") + '">' +
    '<option value="compact">' + L("极简（只价格）", "Minimal (price only)") + '</option><option value="fixed">' + L("标准（价格＋涨跌幅）", "Standard (price + change)") + '</option><option value="detail">' + L("详情（加高低）", "Detailed (adds high/low)") + '</option><option value="multi">' + L("多芯片（容量 3）", "Multi (up to 3)") + '</option><option value="rotate">' + L("轮播（已关注资产）", "Rotate (watched assets)") + '</option><option value="hidden">' + L("隐藏", "Hidden") + '</option></select>',
    L("芯片样式", "Market chip style"),
    L("极简只显价格；标准＝价格＋涨跌幅；详情再加当日高低，一行放不下自动回落标准；多芯片按模板一次显示最多 3 个已关注资产（放不下收成 +N 进悬停提示）；轮播＝按自选顺序每 10 秒换一个已关注资产（自选为空时只显芯片品种）；隐藏即不占位（等同于关掉上方开关）。", "Minimal shows price only; standard adds the change; detailed adds the day's high/low and falls back to standard when it does not fit; multi shows up to 3 watched assets at once using the template below (overflow collapses into a +N tooltip); rotate cycles through your watchlist every 10 seconds (shows the picked asset when the watchlist is empty); hidden reserves no space (same as the switch above)."));
  /* v801 芯片模板（LF-101）与持仓盈亏摘要开关（LF-104）：控件→patch 见 zuMktSettingsChange 的
   * .zu-mkt-tpl 分支与 ZU_MKT_BOOL_KEYS；模板白名单外的 {…} 片段在写入前整段删除。 */
  h += zuMktSetRow('<input type="text" class="zu-mkt-tpl" maxlength="120" placeholder="{name} {price} {changePercent}" aria-label="' + L("芯片模板", "Chip template") + '" spellcheck="false">',
    L("芯片模板", "Chip template"),
    L("多芯片档的显示模板；占位符只支持 {name} {code} {symbol} {price} {change} {changePercent}，其它 {…} 片段保存时删除，最长 120 字。", "Display template for the multi mode; placeholders are limited to {name} {code} {symbol} {price} {change} {changePercent}; other {…} fragments are dropped on save, 120 chars max."));
  h += zuMktSetRow('<input type="checkbox" class="zu-mkt-b" data-zu-mkt="market_chip_portfolio_summary">',
    L("芯片持仓盈亏摘要", "Chip portfolio P/L summary"),
    L("开启后行情芯片附带组合盈亏摘要；隐私模式开启时不显示金额。", "Adds the portfolio P/L summary to the market chip; amounts are hidden while privacy mode is on."));
  h += zuMktSetRow('<select class="zu-mkt-sel zu-mkt-color" aria-label="' + L("涨跌配色", "Up/down colors") + '">' +
    '<option value="cn">' + L("红涨绿跌（中）", "Red up, green down (CN)") + '</option><option value="intl">' + L("绿涨红跌（国际）", "Green up, red down (intl)") + '</option><option value="neutral">' + L("中性（不着色）", "Neutral (no coloring)") + '</option></select>',
    L("涨跌配色", "Up/down colors"),
    L("中国习惯红涨绿跌，国际习惯绿涨红跌；中性档涨跌不着色，只靠符号与文字区分，热力图也用中性梯度。", "Chinese convention colors gains red; international convention colors them green; neutral colors nothing — signs and words carry the direction and the heatmap turns to a neutral gradient."));
  h += zuMktSetRow('<input type="number" class="zu-mkt-num" min="30" max="120" step="1" inputmode="numeric" aria-label="' + L("芯片刷新间隔（秒）", "Market chip refresh interval (seconds)") + '">',
    L("芯片刷新间隔（秒）", "Market chip refresh interval (seconds)"),
    L("行情芯片的刷新间隔，30–120 秒。", "How often the market chip refreshes, 30–120 seconds."));
  h += zuMktSetRow('<select class="zu-mkt-sel zu-mkt-chipins" aria-label="' + L("行情芯片资产", "Market chip instrument") + '"></select>',
    L("行情芯片资产", "Market chip instrument"),
    L("行情芯片显示的品种，选项来自自选顺序（在行情工作区的自选页调整）；自选为空时只列当前品种。", "The instrument shown in the composer chip; options follow the watchlist order (edit it on the watch page in the market workspace). With an empty watchlist only the current instrument is listed."));
  for (var i = 0; i < ZU_MKT_SOURCES.length; i++) {
    var src = ZU_MKT_SOURCES[i];
    var srcHelp = src[3] === true && Object.prototype.hasOwnProperty.call(ZU_MKT_HELP_URLS, src[0]) ? ZU_MKT_HELP_URLS[src[0]] : null;
    h += zuMktSetRow('<input type="checkbox" class="zu-mkt-src" data-zu-mkt-src="' + src[0] + '">',
      '<span class="zu-mkt-srcname">' + L(src[1], src[2]) + '</span>' + (src[3] === true ? '<span class="zu-mkt-bad zu-mkt-needcred" data-zu-mkt-needcred="' + src[0] + '">' + L("需凭据", "Needs credential") + '</span>' : '') + '<span class="zu-mkt-bad" data-zu-mkt-bad="' + src[0] + '" hidden>' + L("未准入", "Not approved") + '</span>',
      L("启用后该源参与行情查询；开关逐源保存，不会冲掉别处刚改的源。", "When on, this source serves market queries. Each switch is saved per source and never overwrites changes made elsewhere."));
    /* 需凭据的源：Token 行紧跟在该源行下面（2026-12-12 用户两次反馈：输入框原来集中在卡片最底下、
     * 还要先在下拉里选源，看不出输入框属于谁）。按源固定的一行，不带源选择器。
     * 「如何设置」也放在这一行、排在「保存」前面（2026-12-13 用户指定；原先在标题行左侧，离凭据框隔了一行）。
     * 按钮不在标题行（label）里：点标题只切开关，不会误开外链（2026-12-12 曾为此加过 DOM 次序＋CSS order 两道补丁）。 */
    if (src[3] === true) {
      var ownName = L(src[1], src[2]);
      h += '<div class="zu-mkt-cred zu-mkt-cred-own" data-zu-mkt-cred-pid="' + src[0] + '">' +
        '<input type="password" class="zu-mkt-tok" placeholder="' + L("粘贴 Token（8–4096 字符）", "Paste token (8–4096 chars)") + '" aria-label="' + ownName + ' Token" autocomplete="off" spellcheck="false">' +
        (srcHelp ? '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="cred-help" data-zu-mkt-help="' + src[0] + '" title="' + L(srcHelp[1], srcHelp[2]) + '">' + L("如何设置", "How to get one") + '</button>' : "") +
        '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="cred-save">' + L("保存", "Save") + '</button>' +
        '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="cred-clear">' + L("清除", "Clear") + '</button>' +
        '<span class="zu-mkt-credstate" data-zu-mkt-cred hidden></span>' +
        '<span class="zu-mkt-cred-note" data-zu-mkt-crednote="' + src[0] + '">' + L("保存后仍要打开右侧开关才会启用。", "After saving, turn on the switch above to enable it.") + '</span></div>';
    }
  }
  /* V4 按源凭据（契约 §8 market-credential-write）：每个需凭据的源在自己的行下粘贴 Token → 保存/清除。写路径经
   * 主进程 market-credential-write 落请求文件（0600）、挂载执行凭据落盘事务并回执；凭据状态以状态文件
   * credentialSet[providerId] 为唯一事实源（面板与工作区两边一致）；Token 只写不读、不进日志。 */
  h += '</div>';
  h += '<div class="zu-settings-card"><div class="zu-mkt-actions">' +
    '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="open-workspace">' + L("打开行情工作区", "Open market workspace") + '</button>' +
    '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="reset-arm">' + L("恢复默认（行情设置）", "Reset market quotes settings") + '</button>' +
    '<button type="button" class="zu-mkt-btn zu-mkt-btn-danger" data-zu-mkt-act="reset-confirm" hidden>' + L("确认恢复", "Confirm reset") + '</button>' +
    '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="reset-cancel" hidden>' + L("取消", "Cancel") + '</button></div>' +
    '<div class="pnote">' + L("自选分组、预警、诊断在行情工作区内管理。", "Watchlist groups, alerts and diagnostics are managed in the market workspace.") + '</div></div>';
  h += '<div class="pnote">' + L("行情芯片的样式与品种在上方选择（品种选项来自自选顺序）。", "The composer chip style and instrument are picked above (instrument options follow the watchlist order).") + '</div>';
  h += '</div>';
  return h;
}
/* ---------- 主进程桥（动作名与回执形状见 specs/market-v4-bridge-contract.md §8；pluginRequest 即主桥动作通道，
 * requestHostAction 是 open-ext-view 专用的白名单壳，行情动作不经它） ---------- */
function zuMktIsRestartErr(res) {
  return !!res && res.ok === false && typeof res.error === "string" && res.error.indexOf("unknown action") === 0;
}
/* 失败文案说人话：锁被占（error 是对象 {code:"busy"}）与取值不合法（status:"invalid-input"，keys 指名）各有专句；
 * 其余失败带主进程给的原始报错 */
function zuMktFailText(res) {
  if (res && res.error && typeof res.error === "object" && res.error.code === "busy") {
    return L("行情设置正在被别处写入，请稍后再试", "Market settings are being saved elsewhere; try again shortly");
  }
  if (res && typeof res.error === "string" && res.error === "expired") {
    return L("保存请求已超时失效，请重新保存", "The save request expired; please save again");
  }
  if (res && typeof res.error === "string" && res.error === "credential-store-failed") {
    return L("Token 写入插件私密文件失败（权限或被占用），请重试", "Failed to write the token to the plugin's private file (permissions or file in use); try again");
  }
  if (res && res.status === "invalid-input") {
    var ks = Array.isArray(res.keys) ? res.keys : (Array.isArray(res.invalidKeys) ? res.invalidKeys : []);
    /* 括号与顿号随语言：英文界面用半角括号与「, 」（静态文案经 L() 给英文半角，动态拼接处同口径） */
    return L("保存失败：取值不合法", "Save failed: invalid value") + (ks.length ? L("（", " (") + zuMktEsc(ks.join(L("、", ", "))) + L("）", ")") : "");
  }
  var msg = res && typeof res.error === "string" ? res.error : "";
  return L("保存失败：", "Save failed: ") + (msg || L("无回执", "no response"));
}
function zuMktApplyConfig(cfg) {
  if (typeof state === "undefined" || !state) return;
  if (!state.marketSettings || typeof state.marketSettings !== "object") {
    state.marketSettings = { config: null, status: null, statusAt: null, at: 0 };
  }
  state.marketSettings.config = (cfg && typeof cfg === "object" && !Array.isArray(cfg)) ? cfg : null;
  state.marketSettings.at = Date.now();
  zuMktCorrupt = false;   /* 写入成功 = 主进程已重建好文件 */
}
function zuMktNoteShow(text, err) {
  zuMktNote = { text: text, err: err === true };
  zuMktNoteAt = Date.now();
}
function zuMktSyncOpen() {
  if (typeof document === "undefined" || !document || !document.querySelectorAll) return;
  try {
    var secs = document.querySelectorAll('.zusage-panel.open .zu-settings-section[data-sec="market"]');
    for (var i = 0; i < secs.length; i++) {
      if (secs[i].hidden) continue;
      var panel = secs[i].closest ? secs[i].closest(".zusage-panel") : null;
      if (panel) zuMktSettingsSync(panel);
    }
  } catch (e) { }
}
function zuMktGet() {
  if (typeof pluginRequest !== "function" || (typeof stale === "function" && stale())) return;
  if (typeof window !== "undefined" && window.__zusageMobileMode) return;
  var now = Date.now();
  if (now - zuMktGetAt < 2000) return;   /* 面板打开与分区激活同帧双触发去重；无回执（旧主进程从不回）不重发 */
  zuMktGetAt = now;
  pluginRequest("market-config-get", {}, function (res) {
    if (typeof stale === "function" && stale()) return;
    if (res && res.ok === true) {
      if (typeof state !== "undefined" && state) {
        state.marketSettings = {
          config: (res.config && typeof res.config === "object") ? res.config : null,
          status: (res.status && typeof res.status === "object") ? res.status : null,
          statusAt: (typeof res.statusAt === "number") ? res.statusAt : null,
          /* v661 三态自诊断：挂载失败原因（旧主进程回执无此键 → null，走「未运行」旧文案） */
          mountError: (res.mountError && typeof res.mountError === "object" && res.mountError.message) ? res.mountError : null,
          at: Date.now(),
        };
      }
      zuMktAlive = res.statusAlive === undefined ? null : !!res.statusAlive;
      zuMktCorrupt = res.corrupt === true;
      zuMktNeedRestart = false;
    } else if (zuMktIsRestartErr(res)) {
      zuMktNeedRestart = true;   /* 旧主进程：动作不存在 → 需重启提示，写入同样被拒 */
    }
    /* 其它失败保留旧值（下次激活重试），不覆盖 state.marketSettings */
    zuMktSyncOpen();
  });
}
function zuMktSet(patch, el) {
  if (zuMktNeedRestart) {
    zuMktNoteShow(L("需要重启 ZCode 后才能在这里改行情设置", "Restart ZCode to edit market quotes settings here"), true);
    zuMktSyncOpen();   /* 提示落进打开中的分区（控件值在下次同步时按旧配置回退） */
    return;
  }
  if (typeof pluginRequest !== "function" || (typeof stale === "function" && stale())) return;
  pluginRequest("market-config-set", { patch: patch }, function (res) {
    if (typeof stale === "function" && stale()) return;
    if (res && res.ok === true) {
      zuMktApplyConfig(res.config);
      zuMktNoteShow(L("已保存", "Saved"), false);
    } else {
      if (zuMktIsRestartErr(res)) zuMktNeedRestart = true;
      zuMktNoteShow(zuMktFailText(res), true);
    }
    zuMktSyncOpen();   /* 成功失败都按当前配置回填：失败即视觉回退原值 */
  });
}
function zuMktReset(root) {
  if (zuMktNeedRestart) {
    zuMktNoteShow(L("需要重启 ZCode 后才能在这里改行情设置", "Restart ZCode to edit market quotes settings here"), true);
    zuMktSyncOpen();
    return;
  }
  if (typeof pluginRequest !== "function" || (typeof stale === "function" && stale())) return;
  pluginRequest("market-config-reset", {}, function (res) {
    if (typeof stale === "function" && stale()) return;
    if (res && res.ok === true) {
      zuMktApplyConfig(res.config);
      zuMktNoteShow(L("已恢复行情设置的默认值", "Market quotes settings restored to defaults"), false);
    } else {
      if (zuMktIsRestartErr(res)) zuMktNeedRestart = true;
      zuMktNoteShow(zuMktFailText(res), true);
    }
    zuMktFoldReset(root, false);
    zuMktSyncOpen();
  });
}
/* V4 按源凭据写路径：主进程 market-credential-write {action, providerId, token} → 运行目录请求文件（0600）→
 * 挂载执行凭据落盘事务（与行情工作区设置页同一条内部路径）→ 回执。回执成功才清输入框，失败保留草稿可改了
 * 重试；状态（已设置/未设置）随状态文件推送回填，两边一致。Token 不进配置与日志。 */
function zuMktCredentialSend(action, root, fromEl) {
  if (zuMktNeedRestart) {
    zuMktNoteShow(L("需要重启 ZCode 后才能在这里改行情设置", "Restart ZCode to edit market quotes settings here"), true);
    return;
  }
  var sel = null, input = null;
  /* 凭据行按源固定（data-zu-mkt-cred-pid）：以被点按钮所在的那一行为准（fromEl）。 */
  var input = null;
  var blk = null;
  try { blk = fromEl && fromEl.closest ? fromEl.closest(".zu-mkt-cred") : null; } catch (eB) { blk = null; }
  var pid = blk && blk.getAttribute ? blk.getAttribute("data-zu-mkt-cred-pid") : null;
  pid = typeof pid === "string" ? pid : "";
  try { input = blk && blk.querySelector ? blk.querySelector(".zu-mkt-tok") : null; } catch (e1) { input = null; }
  /* v758 凭据行内反馈：结果除分区顶部提示外，同步落进该行状态字（按钮旁、滚到哪都看得见） */
  function credNote(text, err) {
    zuMktNoteShow(text, err);
    zuMktCredMsg = { text: text, err: err === true, pid: pid };
    zuMktCredMsgAt = Date.now();
  }
  /* 源标识必须是登记内需凭据的源：免 key 源 / 畸形 DOM 的凭据行不发请求（主进程域还有一道同款门） */
  var known = false;
  for (var i = 0; i < ZU_MKT_SOURCES.length; i++) {
    if (ZU_MKT_SOURCES[i][0] === pid && ZU_MKT_SOURCES[i][3] === true) { known = true; break; }
  }
  if (!known) {
    credNote(L("这一行没有对应的数据源", "This credential row has no matching source"), true);
    zuMktSyncOpen();
    return;
  }
  var token = input && typeof input.value === "string" ? input.value.replace(/^\s+|\s+$/g, "") : "";   // 粘贴常带首尾空白：trim 后再校验/落盘（工作区设置页同口径）
  /* 校验不过的原因写两处：分区顶部的反馈，和这一行自己的状态字（面板里滚到凭据行时顶部那条已不在可见范围） */
  var bad = action === "set" && (token.length < 8 || token.length > ZU_MKT_CRED_TOKEN_MAX)
    ? L("Token 长度需在 8–4096 字符", "Token must be 8–4096 characters")
    : action === "set" && !ZU_MKT_CRED_TOKEN_RE.test(token)
      ? L("Token 只能含英文字母、数字和符号（首尾空白会自动去掉）", "Token may contain only letters, digits and symbols (surrounding spaces are trimmed)")
      : "";
  if (bad) {
    credNote(bad, true);
    zuMktSyncOpen();   // 早退分支也要落行内提示（成功/失败路径末尾各有一次同步，这里补齐）
    return;
  }
  if (typeof pluginRequest !== "function" || (typeof stale === "function" && stale())) return;
  credNote(action === "set"
    ? L("正在保存 ", "Saving ") + zuMktEsc(zuMktSourceName(pid)) + L(" Token…", " token…")
    : L("正在清除 ", "Clearing ") + zuMktEsc(zuMktSourceName(pid)) + L(" Token…", " token…"), false);
  zuMktSyncOpen();
  pluginRequest("market-credential-write", { credential: action === "set" ? { action: "set", providerId: pid, token: token } : { action: "clear", providerId: pid } }, function (res) {
    if (typeof stale === "function" && stale()) return;
    if (res && res.ok === true) {
      if (action === "set" && input) input.value = "";
      credNote(action === "set"
        ? L("已保存 ", "Saved ") + zuMktEsc(zuMktSourceName(pid)) + L(" Token", " token")
        : L("已清除 ", "Cleared ") + zuMktEsc(zuMktSourceName(pid)) + L(" Token", " token"), false);
    } else if (res && zuMktIsRestartErr(res)) {
      zuMktNeedRestart = true;
      credNote(L("需要重启 ZCode 后才能在这里改行情设置", "Restart ZCode to edit market quotes settings here"), true);
    } else {
      credNote(zuMktFailText(res), true);   // invalid-input（带键名）/busy/原始报错各有专句，与配置写路径同口径
    }
    zuMktSyncOpen();
  });
}
/* ---------- 状态行文案（模块开/关、引擎状态、准入数、按源凭据；三处专提示按规格 §4 的判定） ---------- */
/* 引擎文案以状态文件的 module.state 为准——那是挂载写出的真实取值（契约 B：active / loading /
 * disabled / unsupported）。V4 engine 形状是 {role,status,reason,generation}，module.state 缺席时
 * 退一步按 engine.status 判。 */
/* 常见原因的人话（原始代码跟在后面，便于定位）。「引擎加载失败 / Windows 上暂不支持」两句 V3 起就有，
 * V4 换状态文件形状时曾退回成只显代码——跨层用例 tests/market-settings-roundtrip.test.cjs 锁定。
 * unconfigured：行情引擎的数据目录不可用或不受信任（不是目录、本人不可写、属主或上级目录权限不符）——
 * V4 平台项补的人话，具体原因码看行情页「诊断」的 engine-dir= 行。 */
var ZU_MKT_REASON_TEXT = {
  load_failed: ["引擎加载失败", "engine failed to load"],
  "platform-unsupported": ["Windows 上暂不支持", "not supported on Windows yet"],
  "endpoint-too-long": ["套接字路径超长", "socket path too long"],
  activate_failed: ["引擎启动失败", "engine failed to start"],
  unconfigured: ["数据目录不可用或不受信任", "data directory unavailable or not trusted"],
};
function zuMktReasonText(s) {
  var e = (s && typeof s.engine === "object" && s.engine) || {};
  var mod = (s && typeof s.module === "object" && s.module) || {};
  var r = typeof mod.reason === "string" && mod.reason ? mod.reason : (typeof e.reason === "string" ? e.reason : "");
  if (!r) return "";
  var known = ZU_MKT_REASON_TEXT[r];
  /* 括号随语言（英文半角，前面留一个空格接在模块文案之后） */
  return L("（", " (") + (known ? L(known[0], known[1]) + " · " : "") + zuMktEsc(r) + L("）", ")");
}
function zuMktEngineText(s) {
  var mod = (s && typeof s.module === "object" && s.module) || {};
  var e = (s && typeof s.engine === "object" && s.engine) || {};
  var t = typeof mod.state === "string" ? mod.state : "";
  var r = typeof mod.reason === "string" ? mod.reason : "";
  if (t === "active") return L("运行中", "running");
  if (t === "loading") return r === "not_started" ? L("未启动", "not started") : L("启动中", "starting");   /* 已启用但还没有需求（芯片关且自选空）：如实说「未启动」，不说「启动中」 */
  if (t === "unsupported") return L("不可用", "unavailable") + zuMktReasonText(s);
  if (t === "disabled") return r === "not_started" ? L("未启动", "not started") : L("已关闭", "off");
  /* 没有 module.state（异形状态文件）：按引擎自身状态退一步判——role/status 有值且非 disabled 就是活的 */
  var es = typeof e.status === "string" ? e.status : "";
  if ((es && es !== "disabled") || (typeof e.state === "string" && e.state)) return L("运行中", "running") + zuMktReasonText(s);
  return L("已关闭", "off") + zuMktReasonText(s);
}
function zuMktStatusLine() {
  if (zuMktNeedRestart) return L("需要重启 ZCode 后才能在这里改行情设置", "Restart ZCode to edit market quotes settings here");
  var st = (typeof state !== "undefined" && state && state.marketSettings) || null;
  if (!st) return L("正在读取行情设置…", "Loading market quotes settings…");
  var s = st.status;
  if (!s || typeof s !== "object" || zuMktAlive === false) {
    /* v661 三态自诊断：挂载失败原因随帧到达（mountError）——文件缺失 / 启动失败分开说，
     * 别让「部署不完整」和「引擎没起」共用一句「未运行」（用户第一反应会去查开关而不是安装完整性）。 */
    var me = st.mountError;
    if (me && typeof me === "object" && me.message) {
      if (me.missing === true) return L("行情扩展文件缺失（部署不完整）：补齐运行目录文件并完全重启 ZCode",
        "Market extension files missing (incomplete deploy). Restore the files and fully restart ZCode");
      /* 状态行走 textContent ＝安全边界，失败原因原样直显不转义 */
      return L("行情扩展启动失败：", "Market extension failed to start: ") + String(me.message).slice(0, 160);
    }
    var mcfg = st.config;
    if (mcfg && typeof mcfg === "object" && mcfg.market_enabled === false) return L("行情扩展已停用", "Market extension is off");
    return L("行情扩展未运行", "Market extension is not running");
  }
  var mod = (s.module && typeof s.module === "object" && s.module) || {};
  var parts = [];
  parts.push(L("模块", "Module") + (mod.enabled === true ? L("开", " on") : L("关", " off")) + " · " + L("引擎", "engine") + " " + zuMktEngineText(s));
  var n = 0;
  if (Array.isArray(s.providers)) {
    for (var i = 0; i < s.providers.length; i++) {
      if (s.providers[i] && s.providers[i].admission === "APPROVED") n++;
    }
  }
  parts.push(L("已准入数据源", "Approved sources") + " " + n + "/" + ZU_MKT_SOURCES.length);
  var credTotal = 0, credOk = 0;
  for (var c = 0; c < ZU_MKT_SOURCES.length; c++) {
    if (ZU_MKT_SOURCES[c][3] !== true) continue;
    credTotal++;
    if (zuMktCredSetOf(ZU_MKT_SOURCES[c][0]) === true) credOk++;
  }
  parts.push(L("已设凭据", "Credentials set") + " " + credOk + "/" + credTotal);
  return parts.join(L("；", "; "));
}
/* ---------- 行内二次确认（恢复默认；不挂 body 浮层根） ---------- */
function zuMktFoldReset(root, show) {
  if (!root || !root.querySelector) return;
  var arm = root.querySelector('[data-zu-mkt-act="reset-arm"]');
  var go = root.querySelector('[data-zu-mkt-act="reset-confirm"]');
  var no = root.querySelector('[data-zu-mkt-act="reset-cancel"]');
  if (arm) arm.hidden = show === true;
  if (go) go.hidden = show !== true;
  if (no) no.hidden = show !== true;
}
/* ---------- 点击委托（09 分片 .zu-mkt 门控后调用；返回是否已处理） ---------- */
function zuMktSettingsClick(el) {
  if (!el || !el.closest || (typeof window !== "undefined" && window.__zusageMobileMode)) return false;
  var act = el.closest("[data-zu-mkt-act]");
  if (!act) return false;
  var k = act.getAttribute("data-zu-mkt-act");
  var root = act.closest(".zu-mkt");
  if (k === "reset-arm") { zuMktFoldReset(root, true); return true; }
  if (k === "reset-cancel") { zuMktFoldReset(root, false); return true; }
  if (k === "reset-confirm") { zuMktReset(root); return true; }
  if (k === "open-workspace") {
    /* 复用 05-market-nav.js 的现成通道（fiber 直开优先 + open-ext-view 文件链兜底），跨片 typeof 守卫调用 */
    if (typeof zuMktNavOpen === "function") { try { zuMktNavOpen(); } catch (eW) { } }
    return true;
  }
  if (k === "cred-help") {
    /* 行内「如何设置」：只认写死的官方页（ZU_MKT_HELP_URLS，不读任何来自状态的地址）；按被点的源取址 */
    var hid = act.getAttribute("data-zu-mkt-help");
    if (typeof openHelpUrl === "function" && hid != null && Object.prototype.hasOwnProperty.call(ZU_MKT_HELP_URLS, hid)) openHelpUrl(ZU_MKT_HELP_URLS[hid][0]);
    return true;
  }
  if (k === "cred-save") { zuMktCredentialSend("set", root, act); return true; }
  if (k === "cred-clear") { zuMktCredentialSend("clear", root, act); return true; }
  return false;
}
/* ---------- change 委托（09 分片 .zu-mkt 门控后调用；返回是否已处理） ---------- */
function zuMktSettingsChange(el) {
  if (!el || !el.classList || (typeof window !== "undefined" && window.__zusageMobileMode)) return false;
  if (el.closest && !el.closest(".zu-mkt")) return false;
  if (el.classList.contains("zu-mkt-tok")) {
    /* 改过这一行的 Token：本行的报错随之撤掉（报错说的是上一次提交的那个值，下一次保存重新判），分区顶部那一条一并撤掉
     * ——但只在顶部仍是这次凭据报错时；顶部已被别的操作的报错顶替（例如随后改配置、配置写入失败）就不动它。
     * 输入框不是设置项，不写配置 */
    var tokBlk = el.closest ? el.closest(".zu-mkt-cred") : null;
    if (zuMktCredMsg && zuMktCredMsg.err === true && tokBlk && tokBlk.getAttribute && tokBlk.getAttribute("data-zu-mkt-cred-pid") === zuMktCredMsg.pid) {
      if (zuMktNote && zuMktNote.err === true && zuMktNote.text === zuMktCredMsg.text) zuMktNote = null;
      zuMktCredMsg = null;
      zuMktSyncOpen();
    }
    return false;
  }
  var cfg = zuMktCfgOf();
  if (el.classList.contains("zu-mkt-b")) {
    var k = el.getAttribute("data-zu-mkt");
    if (k && ZU_MKT_BOOL_KEYS.indexOf(k) >= 0) {
      var p = {};
      p[k] = !!el.checked;
      zuMktSet(p, el);
    }
    return true;
  }
  if (el.classList.contains("zu-mkt-src")) {
    var sid = el.getAttribute("data-zu-mkt-src");
    if (sid && zuMktAdmissionOf(sid) === false) {
      /* 未准入的源：开关本已禁用，到这里（程序化派发/残留学生点击）一律回退，绝不写准入相关字段 */
      el.checked = false;
      return true;
    }
    var knownSrc = false;
    for (var i = 0; i < ZU_MKT_SOURCES.length; i++) {
      if (ZU_MKT_SOURCES[i][0] === sid) { knownSrc = true; break; }
    }
    if (sid && knownSrc) {
      var prov = {};
      prov[sid] = { enabled: !!el.checked };
      zuMktSet({ market_providers: prov }, el);   /* 补丁只带被点的这一个源（逐源合并，不冲掉别处） */
    }
    return true;
  }
  if (el.classList.contains("zu-mkt-mode")) {
    if (ZU_MKT_CHIP_MODES.indexOf(el.value) >= 0) zuMktSet({ market_chip_mode: el.value }, el);
    return true;
  }
  if (el.classList.contains("zu-mkt-color")) {
    if (el.value === "cn" || el.value === "intl" || el.value === "neutral") zuMktSet({ market_color_mode: el.value }, el);   /* v801：+neutral（LF-103） */
    return true;
  }
  if (el.classList.contains("zu-mkt-num")) {
    var raw = String(el.value == null ? "" : el.value);
    var n = Math.floor(Number(raw));
    if (raw === "" || !isFinite(n)) {
      if (cfg && isFinite(Number(cfg.market_refresh_base_seconds))) el.value = String(cfg.market_refresh_base_seconds);
      zuMktNoteShow(L("刷新间隔需为 30–120 的整数", "Refresh interval must be an integer between 30 and 120"), true);
      return true;
    }
    n = Math.min(120, Math.max(30, n));
    el.value = String(n);
    zuMktSet({ market_refresh_base_seconds: n }, el);
    return true;
  }
  if (el.classList.contains("zu-mkt-tpl")) {
    /* v801 芯片模板：白名单外的 {…} 片段不发请求——值回退当前配置＋提示（与刷新间隔非法值同口径）；
     * 合法（含空串＝回到默认模板）才整串写入，清洗与钳宽已由 zuMktChipTplClean 保证 */
    var rawTpl = String(el.value == null ? "" : el.value);
    var cleanTpl = zuMktChipTplClean(rawTpl);
    if (rawTpl !== cleanTpl) {
      if (cfg && typeof cfg.market_chip_template === "string") el.value = cfg.market_chip_template;
      zuMktNoteShow(L("模板只支持占位符 {name} {code} {symbol} {price} {change} {changePercent}，其它片段已丢弃", "Template placeholders are limited to {name} {code} {symbol} {price} {change} {changePercent}; other fragments were dropped"), true);
      zuMktSyncOpen();
      return true;
    }
    zuMktSet({ market_chip_template: cleanTpl }, el);
    return true;
  }
  if (el.classList.contains("zu-mkt-chipins")) {
    if (el.value) zuMktSet({ market_chip_instrument: el.value }, el);   /* 选项来自状态文件（挂载目录名），形状由挂载/域校验 */
    return true;
  }
  return false;
}
/* ---------- 分区激活（09 activateSettingsSec；进入分区拉一次配置，之后靠推送跟进） ---------- */
function zuMktSecActive(panelEl) {
  if (typeof window !== "undefined" && window.__zusageMobileMode) return;
  zuMktGet();
  if (panelEl) zuMktSettingsSync(panelEl);
}
/* ---------- 推送跟进（00/01 分片把 {marketSettings} 落进 state.marketSettings 后调用；无轮询） ---------- */
function zuMktOnPush() {
  if (typeof stale === "function" && stale()) return;
  var st = (typeof state !== "undefined" && state && state.marketSettings && state.marketSettings.status) || null;
  var pid = st && typeof st.pid === "number" ? st.pid : null;
  if (pid !== zuMktLastPid) { zuMktLastPid = pid; zuMktAlive = null; }   /* 扩展进程死而复生：旧的「已死」判定作废 */
  zuMktSyncOpen();
}
/* ---------- 回填（09 syncPanel → zuMktSettingsSync(panel)；幂等，不夺焦点不重置滚动；
 * 面板打开后的首次 market-config-get 也从这里触发，之后数据只靠推送跟进） ---------- */
function zuMktSettingsSync(panelEl) {
  if (!panelEl || !panelEl.querySelectorAll) return;
  if (typeof window !== "undefined" && window.__zusageMobileMode) return;
  var root = null;
  try { root = panelEl.querySelector(".zu-mkt"); } catch (eR) { root = null; }
  if (!root || !root.querySelector) return;
  var cfg = zuMktCfgOf();
  function q(sel) { try { return panelEl.querySelectorAll(sel); } catch (e) { return []; } }
  var i, el;
  var actEl = null;
  try { actEl = (typeof document !== "undefined" && document) ? document.activeElement : null; } catch (eA) { actEl = null; }
  var boxes = q(".zu-mkt-b");
  for (i = 0; i < boxes.length; i++) {
    var bk = boxes[i].getAttribute ? boxes[i].getAttribute("data-zu-mkt") : null;
    if (bk && cfg && typeof cfg[bk] === "boolean") boxes[i].checked = cfg[bk];
  }
  var srcs = q(".zu-mkt-src");
  for (i = 0; i < srcs.length; i++) {
    var sid = srcs[i].getAttribute ? srcs[i].getAttribute("data-zu-mkt-src") : null;
    if (!sid) continue;
    var on = cfg && cfg.market_providers && cfg.market_providers[sid] && cfg.market_providers[sid].enabled === true;
    srcs[i].checked = on === true;
    var approved = zuMktAdmissionOf(sid);
    srcs[i].disabled = approved === false;
    var badge = null;
    try { badge = root.querySelector('[data-zu-mkt-bad="' + sid + '"]'); } catch (eB) { badge = null; }
    if (badge) {
      badge.hidden = approved !== false;
      if (!badge.hidden) badge.textContent = L("未准入", "Not approved");
    }
  }
  /* V4 按源凭据状态字（工作区设置页同款「已设置 ✓」）：输入框只写不读，状态以状态文件
   * credentialSet[providerId] 为准（随上面选中的源走）；状态文件不在或该源无键 → 状态未知，隐藏。 */
  /* 逐凭据行：每行看自己的 data-zu-mkt-cred-pid。 */
  var credSpans = q('[data-zu-mkt-cred]');
  for (var ci = 0; credSpans && ci < credSpans.length; ci++) {
    var credSpan = credSpans[ci];
    var credBlk = null;
    try { credBlk = credSpan.closest ? credSpan.closest(".zu-mkt-cred") : null; } catch (eCb) { credBlk = null; }
    var credPid = credBlk && credBlk.getAttribute ? credBlk.getAttribute("data-zu-mkt-cred-pid") : "";
    var credState = credPid ? zuMktCredSetOf(credPid) : null;
    /* 标题上的「需凭据」只在还没设置时显示（2026-12-12 用户反馈：保存后仍显示「需凭据」，与下一行的「已设置 ✓」自相矛盾）。
     * 「如何设置」常驻、不随凭据收起（2026-12-13 用户反馈：金十设置后按钮不见了——回官方页续期／重签还要用它）。 */
    var needSet = credState === true;   /* 双向赋值：保存后收起，清除后恢复（只收不放是同一类写死缺陷，2026-12-12 审查发现） */
    try {
      var needBad = root.querySelector('[data-zu-mkt-needcred="' + credPid + '"]');
      if (needBad) needBad.hidden = needSet;
    } catch (eNb) { /* 查不到就算了：不阻塞其余回填 */ }
    /* 「保存后仍要打开开关」只在 Token 已设、该源还没启用时显示；已启用或没设 Token 都不显示 */
    try {
      var credNote = root.querySelector('[data-zu-mkt-crednote="' + credPid + '"]');
      if (credNote) credNote.hidden = !(credState === true && !(cfg && cfg.market_providers && cfg.market_providers[credPid] && cfg.market_providers[credPid].enabled === true));
    } catch (eCn) { /* 同上 */ }
    /* v758 重放：行内操作反馈优先于状态字（只落在 pid 匹配的那一行）；保存/清除的结果就落在按钮旁（分区
     * 顶部的全局提示在长面板里常滚出视口）；成功 4s 后由下一次同步清掉（无定时器），失败保留到下一次凭据操作。 */
    if (zuMktCredMsg && zuMktCredMsg.err !== true && Date.now() - zuMktCredMsgAt > 4000) zuMktCredMsg = null;
    var rowMsg = zuMktCredMsg && zuMktCredMsg.pid === credPid ? zuMktCredMsg : null;
    credSpan.hidden = !rowMsg && credState === null;
    if (rowMsg || credState !== null) {
      credSpan.textContent = rowMsg ? rowMsg.text : (credState === true ? L("已设置 ✓", "Set ✓") : L("未设置", "Not set"));
      if (credSpan.classList && typeof credSpan.classList.add === "function") {
        if (rowMsg && rowMsg.err === true) { credSpan.classList.add("zu-mkt-cred-err"); credSpan.classList.remove("zu-mkt-cred-ok"); }
        else if (rowMsg) { credSpan.classList.add("zu-mkt-cred-ok"); credSpan.classList.remove("zu-mkt-cred-err"); }
        else {
          if (credState === true) credSpan.classList.add("zu-mkt-cred-ok");
          else credSpan.classList.remove("zu-mkt-cred-ok");
          credSpan.classList.remove("zu-mkt-cred-err");
        }
      }
    }
  }
  /* 前提不成立的控件置灰＋禁用（2026-12-12 自查：芯片开关关着时样式/品种照样可编辑，改了没有任何效果；
   * 轮播档按自选顺序换品种，「行情芯片资产」在轮播档不起作用）。涨跌配色与刷新间隔另有用途，不在此列。 */
  var chipOn = !!(cfg && cfg.market_chip_enabled === true);
  var setOff = function (ctl, off) {
    if (!ctl) return;
    try { ctl.disabled = !!off; } catch (eD) { }
    var rw = ctl.closest ? ctl.closest(".zu-mkt-setrow") : null;
    if (rw && rw.classList && typeof rw.classList.toggle === "function") rw.classList.toggle("zu-mkt-setrow-off", !!off);
  };
  var modes = q(".zu-mkt-mode");
  for (i = 0; i < modes.length; i++) {
    if (cfg && typeof cfg.market_chip_mode === "string") { try { modes[i].value = cfg.market_chip_mode; } catch (eV) { } }
    setOff(modes[i], !chipOn);
  }
  var rotateMode = !!(cfg && cfg.market_chip_mode === "rotate");
  var multiMode = !!(cfg && cfg.market_chip_mode === "multi");   // v801：multi 档按自选前 3 个出芯片，「行情芯片资产」同样不起作用
  /* v801 芯片模板行：chip 关着时同样置灰；回填豁免焦点（输入未提交的草稿不得被覆写，同刷新间隔 M-3） */
  var tpls = q(".zu-mkt-tpl");
  for (i = 0; i < tpls.length; i++) {
    setOff(tpls[i], !chipOn);
    if (actEl === tpls[i]) continue;
    if (cfg && typeof cfg.market_chip_template === "string") { try { tpls[i].value = cfg.market_chip_template; } catch (eV4) { } }
  }
  /* v801 持仓盈亏摘要开关：checkbox 的勾选态由上面 .zu-mkt-b 循环按配置回填，这里只补「chip 关则禁用」 */
  var pnls = q('[data-zu-mkt="market_chip_portfolio_summary"]');
  for (i = 0; i < pnls.length; i++) setOff(pnls[i], !chipOn);
  var colors = q(".zu-mkt-color");
  for (i = 0; i < colors.length; i++) {
    if (cfg && (cfg.market_color_mode === "cn" || cfg.market_color_mode === "intl" || cfg.market_color_mode === "neutral")) { try { colors[i].value = cfg.market_color_mode; } catch (eV2) { } }
  }
  var nums = q(".zu-mkt-num");
  for (i = 0; i < nums.length; i++) {
    if (actEl === nums[i]) continue;   /* 焦点所在控件不回填（输入未提交值不得被覆写，同资源中心 M-3） */
    if (cfg && isFinite(Number(cfg.market_refresh_base_seconds))) { try { nums[i].value = String(cfg.market_refresh_base_seconds); } catch (eV3) { } }
  }
  var chipins = q(".zu-mkt-chipins");
  for (i = 0; i < chipins.length; i++) {
    var ciEl = chipins[i];
    setOff(ciEl, !chipOn || rotateMode || multiMode);   /* 置灰判定在焦点豁免之前：焦点所在行也要如实禁用 */
    if (actEl === ciEl) continue;   /* 焦点所在控件不回填（同资源中心 M-3） */
    var stCh = (typeof state !== "undefined" && state && state.marketSettings && state.marketSettings.status) || null;
    var choices = (stCh && Array.isArray(stCh.chipChoices)) ? stCh.chipChoices : [];
    var curIns = cfg && typeof cfg.market_chip_instrument === "string" ? cfg.market_chip_instrument : "";
    var seenIds = {}, optsHtml = "";
    for (var cj = 0; cj < choices.length; cj++) {
      var cc = choices[cj];
      if (!cc || typeof cc.id !== "string" || !cc.id || seenIds[cc.id]) continue;
      seenIds[cc.id] = true;
      var nmText = String(cc.name || cc.id).replace(/&/g, "&amp;").replace(/</g, "&lt;");
      optsHtml += '<option value="' + cc.id.replace(/"/g, "&quot;") + '"' + (cc.id === curIns ? " selected" : "") + ">" + nmText + "</option>";
    }
    if (curIns && !seenIds[curIns]) optsHtml = '<option value="' + curIns.replace(/"/g, "&quot;") + '" selected>' + curIns.replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</option>" + optsHtml;
    ciEl.innerHTML = optsHtml;
  }
  var stat = root.querySelector(".zu-mkt-status");
  if (stat) stat.textContent = zuMktStatusLine();
  var corr = root.querySelector(".zu-mkt-corrupt");
  if (corr) {
    corr.hidden = zuMktCorrupt !== true;
    if (zuMktCorrupt) corr.textContent = L("行情配置文件已损坏：下次保存时自动重建。", "The market config file is corrupted; it will be rebuilt on the next save.");
  }
  var note = root.querySelector(".zu-mkt-note");
  if (note) {
    if (zuMktNote && zuMktNote.err !== true && Date.now() - zuMktNoteAt > 4000) zuMktNote = null;   /* 成功反馈 4s 后由下一次同步清掉（无定时器） */
    note.textContent = zuMktNote ? zuMktNote.text : "";
    if (note.classList && typeof note.classList.add === "function") {
      if (zuMktNote && zuMktNote.err === true) note.classList.add("zu-mkt-note-err");
      else note.classList.remove("zu-mkt-note-err");
    }
  }
  if (!zuMktGetAt) zuMktGet();   /* 面板打开后首次拉取；分区激活走 zuMktSecActive（2s 节流去重） */
}
