/* src/overlay/05-market-settings.js —— ⚙「市场行情」分区。
 * 分区 HTML / 点击·change 委托 / 回填 / market-config-get·set·reset 接线。09 分片的面板级委托按
 * .zu-mkt 根认领后调用（同 05-resmon-settings 模式：zuMktSettingsSync(panel) / zuMktSettingsClick(el) /
 * zuMktSettingsChange(el) / zuMktSecActive(panel)）；配置与状态的事实源是运行目录 market-v4-config.json /
 * market-v4-status.json（契约 B，specs/market-v4-bridge-contract.md §8），渲染端只经主进程桥读写（冷文件
 * inject-main 的 market-* 动作；旧主进程动作不存在 → 「需要重启」提示，写入同样给出该提示，不静默失败）。
 * 本分片无定时器、无监听：数据靠分区激活时的 market-config-get 与主进程文件变化推送 {marketSettings}
 * （00/01 分片消费入 state.marketSettings，zuMktOnPush 跟进回填）两路；热重载后模块状态归零，靠激活/面板
 * 打开重新 get。
 * 数据源表数据驱动：名称表 ZU_MKT_SOURCES 覆盖 12 个 APPROVED 源（[id, zh, en, needsCredential]，与
 * src/market/providers/01-admission.cjs 同源，一致性由 tests/overlay-market-settings.test.cjs 锁定）；
 * BLOCKED 源（bls/twelvedata/jin10）不显示为可切换项。需凭据的源（tickflow/finnhub）走「按数据源」凭据行：
 * 选源 → 粘贴 Token → 保存/清除，经主进程 market-credential-write {action, providerId, token} 落请求文件、
 * 挂载执行凭据事务并回执；凭据状态读 status.credentialSet[providerId] 布尔，Token 只写不读、不进日志。
 * 「打开行情工作区」按钮复用 05-market-nav.js 的 zuMktNavOpen（直开优先 + open-ext-view 兜底，跨片 typeof
 * 守卫调用，不新造通道）。顶层只有 var 与 function；远控页（__zusageMobileMode）分区不可见，全部函数早退。 */
/* 12 个 APPROVED 数据源（id 与 market-v4-config.json 的 market_providers 键一致；第 4 列=需凭据；
 * 名称与 src/market/providers/01-admission.cjs 的 15 条登记表同源——BLOCKED 三源不进表） */
var ZU_MKT_SOURCES = [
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
];
var ZU_MKT_BOOL_KEYS = ["market_enabled", "market_nav_enabled", "market_chip_enabled"];
var ZU_MKT_CHIP_MODES = ["compact", "fixed", "detail", "rotate", "hidden"];   // v661：detail 档（标准文案＋当日高低，放不下自动回落标准）；V4：rotate 档（轮播已关注资产）
var zuMktGetAt = 0;        /* 上次 market-config-get 发起时刻（激活与面板打开同帧去重；2s 节流） */
var zuMktNeedRestart = false;  /* market-config-* 回执是「动作不存在」= 旧主进程（冷文件未重启） */
var zuMktAlive = null;     /* get 回执 statusAlive（null=未知；false=状态文件里的 pid 已死） */
var zuMktLastPid = null;    /* 上次见过的状态文件 pid：扩展进程换了就把 zuMktAlive 放回未知，等下一次 get 重新判定 */
var zuMktCorrupt = false;  /* get 回执 corrupt：配置文件存在但 JSON 解析失败 */
var zuMktNote = null;      /* 分区自己的操作反馈 {text, err}；成功 4s 后由下一次同步清掉（无定时器），失败保留到下一次操作 */
var zuMktNoteAt = 0;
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
function zuMktSetRow(input, title, note) {
  return '<label>' + input + '<span>' + title + '<em>' + note + '</em></span></label>';
}
function zuMktSettingsHtml() {
  if (typeof window !== "undefined" && window.__zusageMobileMode) return "";
  var h = '<div class="zu-mkt" data-zu-mkt-root><style>' +
    '.zu-mkt{min-width:0}' +
    '.zu-mkt .zu-mkt-status{padding:8px 2px 2px;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));line-height:1.5;overflow-wrap:anywhere}' +
    '.zu-mkt .zu-mkt-corrupt{padding:2px 2px 6px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c));line-height:1.5}' +
    '.zu-mkt .zu-mkt-note{padding:4px 2px 6px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));min-height:1em;overflow-wrap:anywhere}' +
    '.zu-mkt .zu-mkt-sel{height:28px;padding:0 6px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);max-width:220px}' +
    '.zu-mkt .zu-mkt-num{width:64px;height:28px;padding:0 7px;box-sizing:border-box;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);font-variant-numeric:tabular-nums;text-align:right}' +
    '.zu-mkt .zu-mkt-routes{width:100%;min-height:96px;box-sizing:border-box;padding:8px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:var(--font-mono,ui-monospace,monospace);font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;resize:vertical}' +
    '.zu-mkt .zu-mkt-adv{margin:10px 0}' +
    '.zu-mkt .zu-mkt-adv>summary{cursor:pointer;padding:6px 2px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 1px)}' +
    '.zu-mkt .zu-mkt-adv-body{padding:0 2px 6px}' +
    '.zu-mkt .zu-mkt-routes-name{display:block;padding:2px 0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-size:calc(var(--ui-font-size,14px) - 2px)}' +
    '.zu-mkt .zu-mkt-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 2px}' +
    '.zu-mkt .zu-mkt-btn{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:7px;padding:5px 10px;color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:transparent;white-space:nowrap;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer}' +
    '.zu-mkt .zu-mkt-btn:hover:not(:disabled){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}' +
    '.zu-mkt .zu-mkt-btn.zu-mkt-btn-danger{color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));border-color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444))}' +
    '.zu-mkt .zu-mkt-bad{display:inline-block;border:1px solid var(--zu-ui-c-warning,var(--color-warning,#d3a84c));border-radius:5px;padding:0 5px;margin-right:6px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c));white-space:nowrap}' +
    '.zu-mkt .zu-mkt-cred{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:0 2px 8px 26px}' +
    '.zu-mkt .zu-mkt-tok{width:210px;height:28px;padding:0 8px;box-sizing:border-box;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px)}' +
    '.zu-mkt .zu-mkt-credstate{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));white-space:nowrap}' +
    '.zu-mkt .zu-mkt-credstate.zu-mkt-cred-ok{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}' +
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
  h += zuMktSetRow('<select class="zu-mkt-sel zu-mkt-mode" aria-label="' + L("芯片样式", "Chip style") + '">' +
    '<option value="compact">' + L("极简（只价格）", "Minimal (price only)") + '</option><option value="fixed">' + L("标准（价格＋涨跌幅）", "Standard (price + change)") + '</option><option value="detail">' + L("详情（加高低）", "Detailed (adds high/low)") + '</option><option value="rotate">' + L("轮播（已关注资产）", "Rotate (watched assets)") + '</option><option value="hidden">' + L("隐藏", "Hidden") + '</option></select>',
    L("芯片样式", "Chip style"),
    L("极简只显价格；标准＝价格＋涨跌幅；详情再加当日高低，一行放不下自动回落标准；轮播＝按自选顺序每 10 秒换一个已关注资产（自选为空时只显芯片品种）；隐藏即不占位（等同于关掉上方开关）。", "Minimal shows price only; standard adds the change; detailed adds the day's high/low and falls back to standard when it does not fit; rotate cycles through your watchlist every 10 seconds (shows the picked asset when the watchlist is empty); hidden reserves no space (same as the switch above)."));
  h += zuMktSetRow('<select class="zu-mkt-sel zu-mkt-color" aria-label="' + L("涨跌配色", "Up/down colors") + '">' +
    '<option value="cn">' + L("红涨绿跌（中）", "Red up, green down (CN)") + '</option><option value="intl">' + L("绿涨红跌（国际）", "Green up, red down (intl)") + '</option></select>',
    L("涨跌配色", "Up/down colors"),
    L("中国习惯红涨绿跌，国际习惯绿涨红跌。", "Chinese convention colors gains red; international convention colors them green."));
  h += zuMktSetRow('<input type="number" class="zu-mkt-num" min="30" max="120" step="1" inputmode="numeric" aria-label="' + L("芯片刷新间隔（秒）", "Chip refresh interval (seconds)") + '">',
    L("芯片刷新间隔（秒）", "Chip refresh interval (seconds)"),
    L("行情芯片的刷新间隔，30–120 秒。", "How often the market chip refreshes, 30–120 seconds."));
  for (var i = 0; i < ZU_MKT_SOURCES.length; i++) {
    var src = ZU_MKT_SOURCES[i];
    h += zuMktSetRow('<input type="checkbox" class="zu-mkt-src" data-zu-mkt-src="' + src[0] + '">',
      '<span class="zu-mkt-srcname">' + L(src[1], src[2]) + '</span>' + (src[3] === true ? '<span class="zu-mkt-bad">' + L("需凭据", "Needs credential") + '</span>' : '') + '<span class="zu-mkt-bad" data-zu-mkt-bad="' + src[0] + '" hidden>' + L("未准入", "Not approved") + '</span>',
      L("启用后该源参与行情查询；开关逐源保存，不会冲掉别处刚改的源。", "When on, this source serves market queries. Each switch is saved per source and never overwrites changes made elsewhere."));
  }
  /* V4 按源凭据（契约 §8 market-credential-write）：选一个需凭据的源 → 粘贴 Token → 保存/清除。写路径经
   * 主进程 market-credential-write 落请求文件（0600）、挂载执行凭据落盘事务并回执；凭据状态以状态文件
   * credentialSet[providerId] 为唯一事实源（面板与工作区两边一致）；Token 只写不读、不进日志。 */
  h += '<div class="zu-mkt-cred">' +
    '<select class="zu-mkt-sel zu-mkt-cred-src" aria-label="' + L("需凭据的数据源", "Credential-gated source") + '">';
  for (var c = 0; c < ZU_MKT_SOURCES.length; c++) {
    if (ZU_MKT_SOURCES[c][3] === true) {
      h += '<option value="' + ZU_MKT_SOURCES[c][0] + '">' + L(ZU_MKT_SOURCES[c][1], ZU_MKT_SOURCES[c][2]) + '</option>';
    }
  }
  h += '</select>' +
    '<input type="password" class="zu-mkt-tok" placeholder="' + L("粘贴 Token（8–256 字符）", "Paste token (8–256 chars)") + '" aria-label="' + L("数据源 Token", "Source token") + '" autocomplete="off" spellcheck="false">' +
    '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="cred-save">' + L("保存", "Save") + '</button>' +
    '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="cred-clear">' + L("清除", "Clear") + '</button>' +
    '<span class="zu-mkt-credstate" data-zu-mkt-cred hidden></span>' +
    '<span class="zu-mkt-cred-note">' + L("凭据按数据源保存：需凭据的源默认关闭，保存 Token 后仍要在上面的开关里显式启用；行情工作区的设置页改的是同一份。", "Credentials are saved per source: credential-gated sources default to off — save the token, then enable the switch above. The workspace's settings page edits the same credential.") + '</span></div>';
  h += '</div>';
  h += '<details class="zu-mkt-adv"><summary>' + L("高级", "Advanced") + '</summary><div class="zu-mkt-adv-body">' +
    '<span class="zu-mkt-routes-name">' + L("路由顺序（JSON）", "Route order (JSON)") + '</span>' +
    '<textarea class="zu-mkt-routes" rows="5" spellcheck="false" aria-label="' + L("路由顺序（JSON）", "Route order (JSON)") + '"></textarea>' +
    '<div class="pnote">' + L("每个能力的候选数据源顺序，JSON 对象；留空保存即恢复为空表。保存时由 ZCode 校验，只接受已准入且声明了该能力的源。", "Per-capability candidate source order as a JSON object; saving an empty value resets it to an empty table. ZCode validates on save and only accepts approved sources that declare the capability.") + '</div>' +
    '</div></details>';
  h += '<div class="zu-settings-card"><div class="zu-mkt-actions">' +
    '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="open-workspace">' + L("打开行情工作区", "Open market workspace") + '</button>' +
    '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="reset-arm">' + L("恢复默认（行情设置）", "Reset market quotes settings") + '</button>' +
    '<button type="button" class="zu-mkt-btn zu-mkt-btn-danger" data-zu-mkt-act="reset-confirm" hidden>' + L("确认恢复", "Confirm reset") + '</button>' +
    '<button type="button" class="zu-mkt-btn" data-zu-mkt-act="reset-cancel" hidden>' + L("取消", "Cancel") + '</button></div>' +
    '<div class="pnote">' + L("自选分组、预警、诊断在行情工作区内管理。", "Watchlist groups, alerts and diagnostics are managed in the market workspace.") + '</div></div>';
  h += '<div class="pnote">' + L("芯片品种在行情工作区里选择；此处只管开关、外观与数据源。", "The chip instrument is picked in the market workspace; this page manages switches, appearance and data sources only.") + '</div>';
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
function zuMktCredentialSend(action, root) {
  if (zuMktNeedRestart) {
    zuMktNoteShow(L("需要重启 ZCode 后才能在这里改行情设置", "Restart ZCode to edit market quotes settings here"), true);
    return;
  }
  var sel = null, input = null;
  try { sel = root && root.querySelector ? root.querySelector(".zu-mkt-cred-src") : null; } catch (e0) { sel = null; }
  try { input = root && root.querySelector ? root.querySelector(".zu-mkt-tok") : null; } catch (e1) { input = null; }
  var pid = sel && typeof sel.value === "string" ? sel.value : "";
  var known = false;
  for (var i = 0; i < ZU_MKT_SOURCES.length; i++) {
    if (ZU_MKT_SOURCES[i][0] === pid && ZU_MKT_SOURCES[i][3] === true) { known = true; break; }
  }
  if (!known) {
    zuMktNoteShow(L("先选择一个需凭据的数据源", "Pick a credential-gated source first"), true);
    zuMktSyncOpen();
    return;
  }
  var token = input && typeof input.value === "string" ? input.value.replace(/^\s+|\s+$/g, "") : "";   // 粘贴常带首尾空白：trim 后再校验/落盘（工作区设置页同口径）
  if (action === "set" && (token.length < 8 || token.length > 256)) {
    zuMktNoteShow(L("Token 长度需在 8–256 字符", "Token must be 8–256 characters"), true);
    zuMktSyncOpen();   // 早退分支也要落行内提示（成功/失败路径末尾各有一次同步，这里补齐）
    return;
  }
  if (typeof pluginRequest !== "function" || (typeof stale === "function" && stale())) return;
  zuMktNoteShow(action === "set"
    ? L("正在保存 ", "Saving ") + zuMktEsc(zuMktSourceName(pid)) + L(" Token…", " token…")
    : L("正在清除 ", "Clearing ") + zuMktEsc(zuMktSourceName(pid)) + L(" Token…", " token…"), false);
  zuMktSyncOpen();
  pluginRequest("market-credential-write", { credential: action === "set" ? { action: "set", providerId: pid, token: token } : { action: "clear", providerId: pid } }, function (res) {
    if (typeof stale === "function" && stale()) return;
    if (res && res.ok === true) {
      if (action === "set" && input) input.value = "";
      zuMktNoteShow(action === "set"
        ? L("已保存 ", "Saved ") + zuMktEsc(zuMktSourceName(pid)) + L(" Token", " token")
        : L("已清除 ", "Cleared ") + zuMktEsc(zuMktSourceName(pid)) + L(" Token", " token"), false);
    } else if (res && zuMktIsRestartErr(res)) {
      zuMktNeedRestart = true;
      zuMktNoteShow(L("需要重启 ZCode 后才能在这里改行情设置", "Restart ZCode to edit market quotes settings here"), true);
    } else {
      zuMktNoteShow(zuMktFailText(res), true);   // invalid-input（带键名）/busy/原始报错各有专句，与配置写路径同口径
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
  if (k === "cred-save") { zuMktCredentialSend("set", root); return true; }
  if (k === "cred-clear") { zuMktCredentialSend("clear", root); return true; }
  return false;
}
/* ---------- change 委托（09 分片 .zu-mkt 门控后调用；返回是否已处理） ---------- */
function zuMktSettingsChange(el) {
  if (!el || !el.classList || (typeof window !== "undefined" && window.__zusageMobileMode)) return false;
  if (el.closest && !el.closest(".zu-mkt")) return false;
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
    if (el.value === "cn" || el.value === "intl") zuMktSet({ market_color_mode: el.value }, el);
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
  if (el.classList.contains("zu-mkt-cred-src")) {
    zuMktSyncOpen();   /* 换选数据源：凭据状态字随所选源回填（无定时器，同步即得） */
    return true;
  }
  if (el.classList.contains("zu-mkt-routes")) {
    var txt = String(el.value == null ? "" : el.value).trim();
    if (txt === "") {
      zuMktSet({ market_routes: {} }, el);
      return true;
    }
    var obj = null;
    try { obj = JSON.parse(txt); } catch (eJ) { obj = null; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      zuMktNoteShow(L("路由顺序不是合法的 JSON 对象，未保存", "Route order is not a valid JSON object; not saved"), true);
      return true;
    }
    zuMktSet({ market_routes: obj }, el);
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
  var credSpan = null;
  try { credSpan = root.querySelector('[data-zu-mkt-cred]'); } catch (eCr) { credSpan = null; }
  if (credSpan) {
    var selEl = null;
    try { selEl = root.querySelector(".zu-mkt-cred-src"); } catch (eSel) { selEl = null; }
    var selPid = selEl && typeof selEl.value === "string" ? selEl.value : "";
    var credState = selPid ? zuMktCredSetOf(selPid) : null;
    credSpan.hidden = credState === null;
    if (credState !== null) {
      credSpan.textContent = credState === true ? L("已设置 ✓", "Set ✓") : L("未设置", "Not set");
      if (credSpan.classList && typeof credSpan.classList.add === "function") {
        if (credState === true) credSpan.classList.add("zu-mkt-cred-ok");
        else credSpan.classList.remove("zu-mkt-cred-ok");
      }
    }
  }
  var modes = q(".zu-mkt-mode");
  for (i = 0; i < modes.length; i++) {
    if (cfg && typeof cfg.market_chip_mode === "string") { try { modes[i].value = cfg.market_chip_mode; } catch (eV) { } }
  }
  var colors = q(".zu-mkt-color");
  for (i = 0; i < colors.length; i++) {
    if (cfg && (cfg.market_color_mode === "cn" || cfg.market_color_mode === "intl")) { try { colors[i].value = cfg.market_color_mode; } catch (eV2) { } }
  }
  var nums = q(".zu-mkt-num");
  for (i = 0; i < nums.length; i++) {
    if (actEl === nums[i]) continue;   /* 焦点所在控件不回填（输入未提交值不得被覆写，同资源中心 M-3） */
    if (cfg && isFinite(Number(cfg.market_refresh_base_seconds))) { try { nums[i].value = String(cfg.market_refresh_base_seconds); } catch (eV3) { } }
  }
  var routes = q(".zu-mkt-routes");
  for (i = 0; i < routes.length; i++) {
    if (actEl === routes[i]) continue;
    try { routes[i].value = cfg && cfg.market_routes && typeof cfg.market_routes === "object" && !Array.isArray(cfg.market_routes) ? JSON.stringify(cfg.market_routes) : "{}"; } catch (eJ2) { }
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
