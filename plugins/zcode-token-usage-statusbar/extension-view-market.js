<!--
  扩展视图页面（市场行情中心）。宿主按纯文本读取本文件作为沙箱页面内容（view entry）。
  文件放在插件顶层、用 .js 后缀，是因为在野旧版解包器只放行顶层 .py/.cjs/.js 与
  hooks/*.py、commands/*.md、skills/…，新建子目录或 .html 会让旧版用户无法自动更新。
  本文件不是 JavaScript：不要对它做语法检查，也不要当作脚本加载。

  规格见 specs/market-ui.md。模块默认关闭；数据源能不能用以准入登记表为准（没有已准入的源时不发请求）：
  本页如实呈现该现状——没有已准入数据源时不发请求、不画假图、不放假按钮。
  与现有两视图不同，本页动态数据一律 textContent 建节点，不使用 innerHTML（快讯/日历是不可信文本）。
-->
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Market</title>
  <style>
    /* 语义 Token 映射：颜色字面量只出现在 var() 回退位；
       字号只引用 --ui-font-size 或相对单位；字族以 var(--font-sans/--font-mono) 开头（UI 棘轮零新增指纹）。 */
    :root {
      color-scheme: light dark;
      --mkt-bg: var(--color-background, #ffffff);
      --mkt-card: var(--color-card, #f7f8fa);
      --mkt-card2: var(--color-card-muted, rgba(128, 128, 128, 0.06));
      --mkt-scrim: var(--color-foreground, rgba(0, 0, 0, 0.05));
      --mkt-fg: var(--color-foreground, #171717);
      --mkt-muted: var(--color-foreground-subtle, #737373);
      --mkt-border: var(--color-border, rgba(128, 128, 128, 0.22));
      --mkt-accent: var(--color-primary, #4c6ef5);
      --mkt-on-accent: var(--color-primary-foreground, #ffffff);
      --mkt-ok: var(--color-success, #2f9e63);
      --mkt-warn: var(--color-warning, #b7791f);
      --mkt-err: var(--color-danger, #d0342c);
      --mkt-rise: var(--color-danger, #d0342c);
      --mkt-fall: var(--color-success, #2f9e63);
    }
    html[data-theme="dark"] {
      --mkt-bg: var(--color-background, #141417);
      --mkt-card: var(--color-card, #1d1f23);
      --mkt-card2: var(--color-card-muted, rgba(255, 255, 255, 0.04));
      --mkt-scrim: var(--color-foreground, rgba(255, 255, 255, 0.06));
      --mkt-fg: var(--color-foreground, #ebedf0);
      --mkt-muted: var(--color-foreground-subtle, #a0a9b6);
      --mkt-border: var(--color-border, rgba(255, 255, 255, 0.16));
    }
    /* 涨跌色只交换 rise/fall（cn 红涨绿跌 / intl 绿涨红跌）；ok/warn/err 是健康状态色，永不交换。 */
    html[data-colormode="intl"] {
      --mkt-rise: var(--color-success, #2f9e63);
      --mkt-fall: var(--color-danger, #d0342c);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 12px 14px 26px; background: var(--mkt-bg); color: var(--mkt-fg);
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      font-size: var(--ui-font-size, 12px); line-height: 1.45;
    }
    .mkt-hdr { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
    .mkt-logo { position: relative; width: 18px; height: 18px; border-radius: 4px; background: var(--mkt-accent); display: inline-block; flex: 0 0 18px; }
    .mkt-logo::before, .mkt-logo::after { content: ""; position: absolute; bottom: 4px; width: 3px; border-radius: 1px; background: var(--mkt-on-accent); }
    .mkt-logo::before { left: 4px; height: 7px; }
    .mkt-logo::after { left: 10px; height: 11px; }
    .mkt-title { font-size: 1.25em; font-weight: 600; display: flex; align-items: center; gap: 8px; min-width: 0; }
    .mkt-badge { font-size: 0.92em; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--mkt-border); color: var(--mkt-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 46%; }
    .mkt-badge-ok { color: var(--mkt-ok); border-color: var(--mkt-ok); }
    .mkt-badge-warn { color: var(--mkt-warn); border-color: var(--mkt-warn); }
    .mkt-badge-err { color: var(--mkt-err); border-color: var(--mkt-err); }
    .mkt-spring { flex: 1 1 auto; }
    .mkt-btn {
      padding: 4px 10px; border-radius: 7px; border: 1px solid var(--mkt-border);
      background: transparent; color: var(--mkt-fg); cursor: pointer; font: inherit; font-size: inherit;
    }
    .mkt-btn:hover { border-color: var(--mkt-accent); }
    .mkt-btn.on { background: var(--mkt-accent); color: var(--mkt-on-accent); border-color: var(--mkt-accent); font-weight: 600; }
    .mkt-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    button:focus-visible, input:focus-visible, a:focus-visible { outline: 2px solid var(--mkt-accent); outline-offset: 1px; }
    .mkt-tabswrap { display: flex; min-width: 0; margin-bottom: 10px; }
    .mkt-tabs { display: flex; gap: 6px; flex-wrap: wrap; min-width: 0; }
    .mkt-tab {
      padding: 4px 10px; border-radius: 8px; border: 1px solid var(--mkt-border);
      background: transparent; color: var(--mkt-muted); cursor: pointer; font: inherit; font-size: inherit; white-space: nowrap;
    }
    .mkt-tab.on { color: var(--mkt-fg); background: var(--mkt-card); border-color: var(--mkt-accent); font-weight: 600; }
    .card { background: var(--mkt-card); border: 1px solid var(--mkt-border); border-radius: 10px; padding: 11px; margin-bottom: 10px; min-width: 0; }
    .card-h { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-weight: 600; font-size: 1.05em; margin-bottom: 8px; min-width: 0; }
    .card-h > .mkt-num { overflow: hidden; text-overflow: ellipsis; }
    .mkt-cards { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px; margin-bottom: 10px; }
    .mkt-cols { display: grid; grid-template-columns: minmax(0, 1.75fr) minmax(290px, 1fr); gap: 10px; align-items: start; }
    @media (max-width: 999px) {
      .mkt-cards { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .mkt-cols { grid-template-columns: minmax(0, 1fr); }
    }
    @media (max-width: 639px) {
      .mkt-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .mkt-tabs { flex-wrap: nowrap; overflow-x: auto; }
      .mkt-badge { max-width: 60%; }
    }
    .acard { background: var(--mkt-card2); border: 1px solid var(--mkt-border); border-radius: 8px; padding: 7px 9px; min-width: 0; }
    .acard-n { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acard-s { font-size: 0.9em; color: var(--muted, var(--mkt-muted)); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acard-p { font-size: 1.15em; font-weight: 600; font-variant-numeric: tabular-nums; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acard-c { font-size: 0.95em; font-variant-numeric: tabular-nums; }
    .acard-q { font-size: 0.9em; color: var(--mkt-muted); }
    .mkt-up { color: var(--mkt-rise); }
    .mkt-down { color: var(--mkt-fall); }
    .mkt-num { font-variant-numeric: tabular-nums; color: var(--mkt-muted); white-space: nowrap; }
    .mkt-q-stale { color: var(--mkt-warn); }
    .mkt-q-warn { color: var(--mkt-warn); }
    .mkt-q-err { color: var(--mkt-err); }
    .mkt-q-ok { color: var(--mkt-ok); }
    .mkt-banner { border: 1px solid var(--mkt-warn); border-radius: 10px; padding: 10px 12px; margin-bottom: 10px; background: var(--mkt-card); }
    .mkt-banner-t { font-weight: 600; color: var(--mkt-warn); margin-bottom: 4px; }
    .mkt-note-line { font-size: 0.95em; color: var(--mkt-muted); margin-top: 4px; }
    .mkt-chartbox { position: relative; min-width: 0; }
    .mkt-chartbox canvas { display: block; width: 100%; height: 150px; }
    .mkt-chartbox.mkt-mini canvas { height: 64px; }
    .mkt-xhair { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--mkt-border); display: none; pointer-events: none; }
    .mkt-xlabel { position: absolute; top: 2px; padding: 1px 6px; border-radius: 5px; background: var(--mkt-card2); border: 1px solid var(--mkt-border); font-size: 0.9em; display: none; pointer-events: none; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .mkt-sum { margin-top: 6px; font-size: 0.95em; color: var(--mkt-muted); font-variant-numeric: tabular-nums; }
    .mkt-ranges { display: flex; gap: 4px; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--mkt-border); font-size: 1em; min-width: 0; flex-wrap: wrap; }
    .row:last-child { border-bottom: none; }
    .row-l { display: flex; align-items: center; gap: 7px; min-width: 0; overflow: hidden; flex: 1 1 auto; }
    .row-t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mkt-link { color: var(--mkt-accent); text-decoration: none; }
    .mkt-link:hover { text-decoration: underline; }
    .mkt-link-dead { color: var(--mkt-muted); overflow-wrap: anywhere; }
    .mini-pill { font-size: 0.9em; padding: 1px 6px; border-radius: 5px; border: 1px solid var(--mkt-border); background: var(--mkt-card2); color: var(--mkt-muted); white-space: nowrap; }
    .mini-pill.mkt-up { color: var(--mkt-rise); }
    .mini-pill.mkt-down { color: var(--mkt-fall); }
    .mkt-imminent { background: var(--mkt-card2); border-radius: 6px; padding: 5px 6px; margin: 0 -6px; }
    .mkt-input {
      flex: 1 1 140px; height: 26px; padding: 0 8px; border-radius: 7px; min-width: 0;
      border: 1px solid var(--mkt-border); background: var(--mkt-bg); color: var(--mkt-fg);
      font-family: inherit; font-size: inherit;
    }
    .mkt-input-sm { flex: 0 1 90px; width: 90px; }
    .mkt-check { display: flex; align-items: center; gap: 6px; margin: 6px 0; flex-wrap: wrap; }
    .mkt-set-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--mkt-border); flex-wrap: wrap; min-width: 0; }
    .mkt-set-row:last-child { border-bottom: none; }
    .mkt-set-k { font-weight: 600; min-width: 0; }
    .mkt-set-d { font-size: 0.9em; color: var(--mkt-muted); margin-top: 2px; }
    .mkt-set-ctl { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
    .mkt-table { width: 100%; border-collapse: collapse; font-size: 0.95em; }
    .mkt-table th { text-align: right; color: var(--mkt-muted); font-weight: 500; font-size: 0.9em; padding: 3px 6px; border-bottom: 1px solid var(--mkt-border); white-space: nowrap; }
    .mkt-table th:first-child, .mkt-table td:first-child { text-align: left; }
    .mkt-table td { text-align: right; padding: 4px 6px; border-bottom: 1px solid var(--mkt-border); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .mkt-table tr:last-child td { border-bottom: none; }
    .empty { color: var(--mkt-muted); text-align: center; padding: 18px 12px; }
    .mkt-toast {
      position: fixed; right: 14px; bottom: 14px; padding: 6px 11px; border-radius: 8px; max-width: 70%;
      background: var(--mkt-card); border: 1px solid var(--mkt-accent); color: var(--mkt-fg);
      opacity: 0; pointer-events: none; transition: opacity .15s; z-index: 99;
    }
    .mkt-toast.show { opacity: 1; }
    .mkt-note { position: absolute; left: -9999px; top: 0; }
    details > summary { cursor: pointer; list-style: none; }
    details > summary::-webkit-details-marker { display: none; }
  </style>
</head>
<body>
  <div class="mkt-hdr">
    <div class="mkt-title"><span class="mkt-logo" aria-hidden="true"></span><span id="mktTitle">市场行情</span></div>
    <span class="mkt-badge" id="mktStatus">…</span>
    <span class="mkt-spring"></span>
    <button class="mkt-btn" id="mktRefresh">刷新</button>
    <button class="mkt-btn" id="mktSettings">设置</button>
    <button class="mkt-btn" id="mktDiag">诊断</button>
  </div>
  <div class="mkt-tabswrap">
    <div class="mkt-tabs" id="mktTabs" role="tablist">
      <button class="mkt-tab on" role="tab" data-tab="overview">总览</button>
      <button class="mkt-tab" role="tab" data-tab="watchlist">自选</button>
      <button class="mkt-tab" role="tab" data-tab="quotes">行情</button>
      <button class="mkt-tab" role="tab" data-tab="calendar">日历</button>
      <button class="mkt-tab" role="tab" data-tab="news">快讯</button>
    </div>
  </div>
  <div id="mktContent"><div class="card"><div class="empty">正在连接行情引擎…</div></div></div>
  <div id="mktNotes" aria-live="polite"></div>
  <div id="mktToast" class="mkt-toast" role="status"></div>

  <script>
    (function () {
      var STATE_URI = "ui://market/state";
      // 链接白名单：只放行数据源官方域的 https；其余一律按纯文本渲染。
      var LINK_HOSTS = ["eastmoney.com", "jin10.com", "finance.sina.com.cn", "sina.com.cn", "tencent.com"];
      var SECTIONS = ["overview", "watchlist", "quotes", "calendar", "news"];
      var RANGES = ["1h", "4h", "1d"];
      var CHIP_DEFAULT_INSTRUMENT = "commodity:spot:XAUUSD"; // 与 market_chip_instrument 默认一致；仅作行情页首选，不替代目录
      var SOURCE_NAMES = { sina: "新浪财经", tencent: "腾讯财经", eastmoney: "东方财富", jin10: "金十数据" };

      var S = {
        locale: null, active: "overview", page: "main",   // main | settings | diagnostics
        snaps: {}, module: null, sources: null, colorMode: "cn",
        inflight: false, pendingNotify: false, seq: 0,
        providerToggles: {},   // 数据源开关：已点出去、设置快照还没回来的 {id: 目标 enabled}
        quotesInstrument: CHIP_DEFAULT_INSTRUMENT, quotesRange: "1h", quotesOhlc: false,   // 日K切换（V31-14）：true 时快照带 ohlc:true

        calRange: "today", calImportance: 0, calKeyword: "",
        newsExtra: [], newsCursor: null, newsHasMore: false, newsFilter: "",
        watchSearch: "", confirmReset: false, confirmCacheKeepGood: false, credDraft: "",
        draftCopy: null, draftConfirm: null, draftBusy: false, toastTimer: null, disSeq: 0
      };

      /* ---------- 小工具 ---------- */
      function $(id) { return document.getElementById(id); }
      function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = String(text);
        return e;
      }
      function clear(node) { if (node) while (node.firstChild) node.removeChild(node.firstChild); }
      function isZh(loc) { return !loc || String(loc).toLowerCase().indexOf("zh") === 0; }
      function parseRes(res) {
        var d = res && (res.structuredContent || res);
        if (typeof d === "string") { try { d = JSON.parse(d); } catch (e) { d = null; } }
        return d;
      }
      // 画布取色走宿主变量；沙箱/异常时返回 null，让画布用自己的默认笔（不在 JS 里写颜色字面量，UI 棘轮）
      function cssVar(name) {
        try {
          var v = getComputedStyle(document.documentElement).getPropertyValue(name);
          v = v && String(v).trim();
          return v || null;
        } catch (e) { return null; }
      }

      var L = {
        zh: {
          title: "市场行情", refresh: "刷新", settings: "设置", diag: "诊断", back: "← 返回",
          boot: "正在连接行情引擎…", loading: "正在读取…", ok: "正常", partial: "部分字段缺失",
          stale: "已过期", staleKept: "已过期（显示保底数据）", delayed: "延迟", live: "实时", unknown: "未知",
          modOff: "行情模块未启用", noSource: "无已准入数据源", errPrefix: "",
          tab_overview: "总览", tab_watchlist: "自选", tab_quotes: "行情", tab_calendar: "日历", tab_news: "快讯",
          offTitle: "行情模块未启用",
          offDesc1: "启用后才会联网查询行情。启用即表示允许本插件访问你选择的数据源，并受其条款约束；数据源还需通过准入审核，未经审核不会发任何请求。",
          offDesc2: "目前没有已准入的数据源；你现在启用，也只会看到空态，不会向任何行情接口发请求。",
          enable: "启用行情模块",
          noSrcTitle: "目前没有已准入的数据源，不会向任何行情接口发请求",
          noSrcDesc: "目前没有已准入的数据源：登记表里的数据源都未通过准入审核，本页保持空态，不发任何查询。",
          assets: "总览资产", chart: "分时（1h / 4h / 1d 为当日窗口，不是 K 线）", events: "经济日历", newsT: "快讯",
          watchlist: "自选", quotes: "行情", calendar: "经济日历", news: "7×24 快讯",
          searchPh: "搜索本地资产目录…", add: "添加", added: "已在自选", remove: "删除", pin: "置顶", unpin: "取消置顶",
          up: "上移", first: "已在最前", groupPh: "分组（可选）",
          noWatch: "自选为空。在上方目录里搜索并添加，或等数据源准入后再试。",
          watchLimit: "自选最多 50 条", noCatalog: "本地资产目录不可用",
          intraday: "分时", rangeUnavailable: "当前数据源不支持该周期", rangeWhy: "原因",
          ohlcTab: "日K", noOhlc: "暂无日K数据",
          "reason_no-intraday-source": "该资产没有已启用的分时数据源（等数据源准入并在设置里启用后可用）",
          "reason_no-range-source": "已启用的分时源不覆盖该周期（4h 深度窗仅腾讯的 A 股指数）",
          "reason_ohlc-unsupported": "当前数据源不支持日K（指数日线仅腾讯 / 新浪覆盖，黄金与外汇没有日线源）",
          sumHead: "文字摘要：", sumFirst: "首", sumLast: "末", sumHigh: "最高", sumLow: "最低",
          sumPrev: "昨收", sumChange: "区间涨跌",
          affect_bullish: "利多", affect_bearish: "利空",
          nextBigFmt: "下一重磅 @T（@R）", relMin: "@M 分钟后", relHour: "@H 小时后",
          sumClose: "收", sumVol: "量", barsUnit: "根", kOpen: "开", kHigh: "高", kLow: "低", kClose: "收", kVol: "量",
          reorderConflict: "排序有变化，已刷新，请重试",
          noChart: "暂无分时数据", chartMiniEmpty: "暂无分时数据",
          range: "范围", today: "今天", tomorrow: "明天", week: "本周", importance: "重要性", all: "全部",
          keyword: "关键词", keywordPh: "筛选关键词…", calEmpty: "所选范围内暂无事件（这是数据，不是错误）",
          calLoading: "日历加载中…", newsLoading: "快讯加载中…", cached: "缓存数据",
          actual: "公布", forecast: "预期", previous: "前值", status_scheduled: "待公布", status_awaiting: "等待数据",
          status_released: "已公布", status_revised: "已修订",
          newsEmpty: "暂无快讯（这是数据，不是错误）", newsSearchPh: "在已加载内容里过滤…",
          more: "加载更多", noMore: "没有更多了", remoteSearchOff: "远程搜索未开放，当前只在已加载内容里过滤",
          newsReset: "游标已失效，已回到最新一页",
          draft: "AI 解读", draftCopy: "复制解读文本", copied: "已复制", draftFail: "草稿创建失败，文本已备好可复制",
          draftWarn: "新建草稿会替换输入框里尚未发送的内容", draftGo: "仍然新建草稿", draftDone: "草稿已放入输入框，编辑后再发送",
          srcPrefix: "来源", origLink: "原文", filterBtn: "过滤", rangeHint: "引擎当前返回的是 @R 窗口",
          setEnabled: "总开关（启用即联网）", setEnabledD: "开启后引擎按需求采集；关闭立即停采并保留自选与偏好。",
          setChip: "状态条芯片", chipMode: "模式", chipInstr: "品种", chipFixed: "固定", chipCompact: "紧凑", chipHidden: "隐藏",
          chipEventsNote: "events / rotate 在本阶段按宿主能力降级为固定模式", pickInstr: "先选择品种",
          setColor: "涨跌色", colorCn: "红涨绿跌（中）", colorIntl: "绿涨红跌（国际）", colorD: "健康状态色（正常/警告/错误）不随涨跌模式交换。",
          setRefresh: "芯片刷新间隔（秒）", setRefreshD: "30–120，其余 TTL 按倍数派生。",
          setProviders: "数据源", provBlocked: "未通过准入审核，开关不生效", provNoToken: "未设置 Token：在下方填好并保存后可开启", provOn: "已启用", provOff: "未启用",
          admissionApproved: "已准入", admissionBlocked: "BLOCKED（未准入）",
          setCredential: "金十 Token（存在插件自己的私密文件里）", credPh: "粘贴 Token（8–256 字符）", credSave: "保存", credClear: "清除",
          credSet: "已设置", credUnset: "未设置", credLen: "长度需在 8–256 字符",
          setReset: "恢复默认设置", resetConfirm: "我确认清除行情配置（不含凭据）",
          resetNeedConfirm: "先勾选确认框才会执行",
          setCache: "清除缓存", cacheKeepGood: "同时清除保底数据（last-good）",
          saved: "已保存", saveFail: "保存失败", opFail: "操作失败",
          diag: "诊断", diagEmpty: "暂无诊断数据", diagModule: "模块状态", diagSources: "数据源准入",
          diagCounters: "计数", diagLatency: "延迟", diagProviders: "数据源", diagNotes: "备注",
          p50: "P50", p95: "P95", noSample: "未知（暂无样本）", probeBtn: "测试报价",
          probeBlocked: "数据源未准入", probeOk: "连接正常", probeFail: "测试失败",
          circuit: "熔断", closed: "正常", open: "打开", halfOpen: "半开",
          budget: "预算", used: "已用", day: "今日",
          err_disabled: "行情模块未启用", err_no_owner: "引擎未就绪（多实例竞争或未启动）",
          err_unconfigured: "数据源未配置凭据", err_unsupported: "该能力当前数据源不支持",
          err_engine_load_failed: "行情引擎加载失败（market-engine.cjs 缺失或损坏），其它功能不受影响",
          err_auth: "凭据无效或已过期", err_quota: "数据源额度不足", err_rate_limit: "已限流，稍后自动恢复",
          err_timeout: "请求超时", err_network: "网络异常", err_http: "服务返回错误", err_parse: "响应解析失败",
          errKept: "网络异常，已保留上次数据",
          err_invalid_data: "数据校验未通过", err_stale: "仅有过期数据", err_budget: "本地日预算已用尽",
          err_cancelled: "已取消", err_unavailable: "暂无可用数据", err_invalid_input: "请求参数无效",
          err_confirm_required: "需要先确认：新建草稿会替换输入框里尚未发送的内容",
          refreshDisabled: "行情模块未启用，先在设置里开启", refreshDisabledNoSrc: "没有已准入的数据源，刷新不会发起请求",
          quality: "质量", freshness: "新鲜度", marketUnknown: "A 阶段没有交易时钟：休市不按故障显示",
          gen: "代际", at: "数据时间"
        },
        en: {
          title: "Market", refresh: "Refresh", settings: "Settings", diag: "Diagnostics", back: "← Back",
          boot: "Connecting to market engine…", loading: "Loading…", ok: "OK", partial: "Partial data",
          stale: "Stale", staleKept: "Stale (showing last good data)", delayed: "Delayed", live: "Live", unknown: "Unknown",
          modOff: "Market module is off", noSource: "No approved data source", errPrefix: "",
          tab_overview: "Overview", tab_watchlist: "Watchlist", tab_quotes: "Quotes", tab_calendar: "Calendar", tab_news: "News",
          offTitle: "Market module is off",
          offDesc1: "Nothing is fetched until you enable the module. Enabling means you allow this plugin to query the sources you pick, under their terms; a source also needs maintainer admission before any request goes out.",
          offDesc2: "There is no approved data source yet; even enabled, this page stays empty and sends no requests.",
          enable: "Enable market module",
          noSrcTitle: "No approved data source yet; no requests are sent to any market API",
          noSrcDesc: "No data source is approved in the admission registry yet. This page stays empty and sends no queries.",
          assets: "Overview assets", chart: "Intraday (1h / 4h / 1d are intraday windows, not candles)", events: "Economic calendar", newsT: "News",
          watchlist: "Watchlist", quotes: "Quotes", calendar: "Economic calendar", news: "7×24 News",
          searchPh: "Search local catalog…", add: "Add", added: "Added", remove: "Remove", pin: "Pin", unpin: "Unpin",
          up: "Up", first: "Already first", groupPh: "Group (optional)",
          noWatch: "Watchlist is empty. Search the catalog above and add, or wait until a source is admitted.",
          watchLimit: "Watchlist limit is 50", noCatalog: "Local catalog unavailable",
          intraday: "Intraday", rangeUnavailable: "Not supported by current sources", rangeWhy: "Reason",
          ohlcTab: "Daily K", noOhlc: "No daily-K data",
          "reason_no-intraday-source": "No enabled source provides intraday for this instrument (available once a source is admitted and enabled in Settings)",
          "reason_no-range-source": "Enabled intraday sources do not cover this range (the 4h depth window is Tencent, A-share indices only)",
          "reason_ohlc-unsupported": "Daily K is not available from current sources (index daily bars via Tencent/Sina only; none for metals or FX)",
          sumHead: "Text summary: ", sumFirst: "first", sumLast: "last", sumHigh: "high", sumLow: "low",
          sumPrev: "prev close", sumChange: "window change",
          affect_bullish: "Bullish", affect_bearish: "Bearish",
          nextBigFmt: "Next @T (@R)", relMin: "in @Mm", relHour: "in @Hh",
          sumClose: "close", sumVol: "vol", barsUnit: "bars", kOpen: "O", kHigh: "H", kLow: "L", kClose: "C", kVol: "vol",
          reorderConflict: "The order changed elsewhere; refreshed — please try again",
          noChart: "No intraday data", chartMiniEmpty: "No intraday data",
          range: "Range", today: "Today", tomorrow: "Tomorrow", week: "Week", importance: "Importance", all: "All",
          keyword: "Keyword", keywordPh: "Filter keyword…", calEmpty: "No events in range (this is data, not an error)",
          calLoading: "Loading calendar…", newsLoading: "Loading news…", cached: "Cached data",
          actual: "Actual", forecast: "Forecast", previous: "Previous", status_scheduled: "Scheduled", status_awaiting: "Awaiting",
          status_released: "Released", status_revised: "Revised",
          newsEmpty: "No news yet (this is data, not an error)", newsSearchPh: "Filter loaded items…",
          more: "Load more", noMore: "No more items", remoteSearchOff: "Remote search unavailable; filtering loaded items only",
          newsReset: "Cursor expired; back to the latest page",
          draft: "AI note", draftCopy: "Copy draft text", copied: "Copied", draftFail: "Draft failed; text ready to copy",
          draftWarn: "Creating the draft replaces the unsent text in the composer", draftGo: "Create draft anyway",
          draftDone: "Draft placed in the composer — edit, then send",
          srcPrefix: "Source", origLink: "link", filterBtn: "Filter", rangeHint: "Engine currently returns the @R window",
          setEnabled: "Master switch (enables network)", setEnabledD: "When on, the engine collects on demand; off stops everything and keeps your watchlist and preferences.",
          setChip: "Status chip", chipMode: "Mode", chipInstr: "Instrument", chipFixed: "Fixed", chipCompact: "Compact", chipHidden: "Hidden",
          chipEventsNote: "events / rotate fall back to fixed in this release", pickInstr: "Pick an instrument first",
          setColor: "Rise/fall colors", colorCn: "Red up (CN)", colorIntl: "Green up (Intl)", colorD: "Health colors (ok/warn/error) never swap with the rise/fall mode.",
          setRefresh: "Chip refresh (seconds)", setRefreshD: "30–120; other TTLs derive from it.",
          setProviders: "Data sources", provBlocked: "Not admitted; the switch has no effect", provNoToken: "Token not set: paste and save below to enable", provOn: "Enabled", provOff: "Disabled",
          admissionApproved: "Approved", admissionBlocked: "BLOCKED",
          setCredential: "Jin10 token (kept in the plugin's private file)", credPh: "Paste token (8–256 chars)", credSave: "Save", credClear: "Clear",
          credSet: "Saved", credUnset: "Not set", credLen: "Length must be 8–256",
          setReset: "Reset settings", resetConfirm: "I confirm clearing market settings (credentials kept)",
          resetNeedConfirm: "Tick the confirmation box first",
          setCache: "Clear cache", cacheKeepGood: "Also clear last-good fallback data",
          saved: "Saved", saveFail: "Save failed", opFail: "Operation failed",
          diag: "Diagnostics", diagEmpty: "No diagnostics yet", diagModule: "Module", diagSources: "Admission",
          diagCounters: "Counters", diagLatency: "Latency", diagProviders: "Providers", diagNotes: "Notes",
          p50: "P50", p95: "P95", noSample: "Unknown (no samples yet)", probeBtn: "Test quote",
          probeBlocked: "Provider not admitted", probeOk: "OK", probeFail: "Probe failed",
          circuit: "Circuit", closed: "closed", open: "open", halfOpen: "half-open",
          budget: "Budget", used: "used", day: "today",
          err_disabled: "Market module is off", err_no_owner: "Engine not ready",
          err_unconfigured: "Source credential is not configured", err_unsupported: "Not supported by current sources",
          err_engine_load_failed: "Market engine failed to load (market-engine.cjs missing or damaged); other features are unaffected",
          err_auth: "Credential invalid or expired", err_quota: "Source quota exhausted", err_rate_limit: "Rate limited; will retry later",
          err_timeout: "Timed out", err_network: "Network problem", err_http: "Server error", err_parse: "Parse failed",
          errKept: "Network problem; last good data kept",
          err_invalid_data: "Data validation failed", err_stale: "Only stale data available", err_budget: "Local daily budget used up",
          err_cancelled: "Cancelled", err_unavailable: "No data available", err_invalid_input: "Invalid input",
          err_confirm_required: "Needs confirmation: creating the draft replaces unsent text in the composer",
          refreshDisabled: "Module is off; enable it in Settings", refreshDisabledNoSrc: "No approved source; refresh would send nothing",
          quality: "Quality", freshness: "Freshness", marketUnknown: "No trading clock in Release A: market hours are never an error",
          gen: "Gen", at: "As of"
        }
      };
      function t(key) {
        var loc = isZh(S.locale) ? L.zh : L.en;
        return loc[key] !== undefined ? loc[key] : (L.zh[key] !== undefined ? L.zh[key] : key);
      }

      /* ---------- 格式化 ---------- */
      function fmtNum(v, digits) {
        if (typeof v !== "number" || !isFinite(v)) return "—";
        var d = digits === undefined ? 2 : digits;
        return v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
      }
      function fmtPct(v) {
        if (typeof v !== "number" || !isFinite(v)) return "—";
        return (v > 0 ? "+" : "") + v.toFixed(2) + "%";
      }
      function pad2(n) { return (n < 10 ? "0" : "") + n; }
      function fmtTime(ts) {
        if (typeof ts !== "number" || !isFinite(ts)) return "—";
        var d = new Date(ts);
        return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
      }
      function fmtDateTime(ts) {
        if (typeof ts !== "number" || !isFinite(ts)) return "—";
        var d = new Date(ts);
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
      }
      function dirClass(v) { return v > 0 ? " mkt-up" : v < 0 ? " mkt-down" : ""; }
      /* 「下一重磅」：未来最近一条 ★≥3 且未公布的事件（视图按刷新节奏重渲，不另起定时器） */
      function nextBigEvent(evs) {
        var best = null;
        (Array.isArray(evs) ? evs : []).forEach(function (ev) {
          if (!ev || (ev.status !== "scheduled" && ev.status !== "awaiting")) return;
          if (typeof ev.importance !== "number" || ev.importance < 3) return;
          if (typeof ev.scheduledAt !== "number" || !isFinite(ev.scheduledAt) || ev.scheduledAt <= Date.now()) return;
          if (!best || ev.scheduledAt < best.scheduledAt) best = ev;
        });
        return best;
      }
      function nextBigText(nb) {
        return t("nextBigFmt")
          .replace("@T", fmtTime(nb.scheduledAt))
          .replace("@R", fmtRel(nb.scheduledAt - Date.now()));
      }
      function fmtRel(ms) {
        var m = Math.max(1, Math.round(ms / 60000));
        return m < 60 ? t("relMin").replace("@M", String(m)) : t("relHour").replace("@H", String(Math.round(m / 60)));
      }
      function errText(err) {
        if (!err) return "";
        var code = err.code || "unknown";
        // 冻结表里引擎文件加载失败与「数据源不支持」同为 unsupported，靠 message 区分：前者不是说数据源的问题
        if (code === "unsupported" && err.message === "load_failed") {
          var engineLabel = t("err_engine_load_failed");
          if (engineLabel !== "err_engine_load_failed") return engineLabel;
        }
        var key = "err_" + code;
        var label = t(key);
        if (label !== key) return label;
        return code; // 未知码按原文展示，不美化
      }
      // 投影 reason 码 → 双语文案：挂载层的码（如 no-intraday-source /
      // ohlc-unsupported）走 reason_* 表；透传的引擎错误码（network 等）落错误码文案表；都没有就按原文展示
      function reasonText(code) {
        var key = "reason_" + code;
        var label = t(key);
        if (label !== key) return label;
        return errText({ code: code });
      }

      /* ---------- 禁用控件必须带原因（title + aria-describedby） ---------- */
      function disableWithReason(btn, reason) {
        btn.disabled = true;
        btn.title = reason;
        var notes = $("mktNotes");
        if (notes) {
          var id = "mkt-note-" + (++S.disSeq);
          var n = el("span", "mkt-note", reason);
          n.id = id;
          notes.appendChild(n);
          btn.setAttribute("aria-describedby", id);
        }
        return btn;
      }

      /* ---------- 链接白名单 ---------- */
      function hostAllowed(url) {
        var s = String(url || "");
        var m = /^https:\/\/([^\/\?#]+)/i.exec(s);
        if (!m) return false;
        var h = m[1].toLowerCase().split(":")[0];
        for (var i = 0; i < LINK_HOSTS.length; i++) {
          var d = LINK_HOSTS[i];
          if (h === d || (h.length > d.length && h.slice(h.length - d.length - 1) === "." + d)) return true;
        }
        return false;
      }
      // 标题永远按纯文本；只有 https + 白名单域才生成可点链接，否则 URL 以文字形式附在后面（可复制、不可点）
      function trustedTitle(item, cls) {
        var wrap = el("span", cls || "row-t");
        wrap.appendChild(el("span", null, item.title || ""));
        var url = item.url ? String(item.url) : "";
        if (url && hostAllowed(url)) {
          wrap.appendChild(el("span", null, " "));
          var a = el("a", "mkt-link", t("origLink"));
          a.setAttribute("href", url);
          a.setAttribute("target", "_blank");
          a.setAttribute("rel", "noopener noreferrer");
          wrap.appendChild(a);
        } else if (url) {
          wrap.appendChild(el("span", "mkt-link-dead", " " + url));
        }
        return wrap;
      }

      /* ---------- 图表（canvas，只画真实点；间隔 > 常规间隔 3 倍断线） ---------- */
      function validPoints(points) {
        return (points || []).filter(function (p) {
          return p && typeof p.price === "number" && isFinite(p.price) &&
            typeof p.timestamp === "number" && isFinite(p.timestamp);
        });
      }
      function medianInterval(pts) {
        var ds = [];
        for (var i = 1; i < pts.length; i++) {
          var d = pts[i].timestamp - pts[i - 1].timestamp;
          if (d > 0) ds.push(d);
        }
        if (!ds.length) return 0;
        ds.sort(function (a, b) { return a - b; });
        return ds[Math.floor(ds.length / 2)];
      }
      function drawChart(canvas, rawPoints, opts) {
        opts = opts || {};
        var ctx = canvas && canvas.getContext ? canvas.getContext("2d") : null;
        if (!ctx || !canvas) return;
        var pts = validPoints(rawPoints);
        var w = canvas.clientWidth || opts.width || 320;
        var h = canvas.clientHeight || opts.height || 120;
        var dpr = (typeof devicePixelRatio === "number" && devicePixelRatio > 0) ? devicePixelRatio : 1;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (typeof ctx.clearRect === "function") ctx.clearRect(0, 0, w, h);
        if (!pts.length) return; // 没有数据就什么都不画（空态由调用方渲染文字）
        var prevClose = (typeof opts.prevClose === "number" && isFinite(opts.prevClose)) ? opts.prevClose : null;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) { if (p.price < lo) lo = p.price; if (p.price > hi) hi = p.price; });
        // 昨收参与定标：基准线画得出来，涨跌相对昨收的语义才和摘要一致（昨收离得远时图会被压扁，是诚实缩放）
        if (prevClose != null) { if (prevClose < lo) lo = prevClose; if (prevClose > hi) hi = prevClose; }
        if (hi === lo) { hi += 1; lo -= 1; }
        // 右侧留价签位：字号/字族按正文计算样式折算（0.85em），不写死字面量
        var fs = 10, fontFamily = "sans-serif";
        try {
          var bstyle = getComputedStyle(document.body);
          fs = parseFloat(bstyle.fontSize) * 0.85 || 10;
          fontFamily = bstyle.fontFamily || "sans-serif";
        } catch (e) { /* 沙箱外按 10 绘 */ }
        var padL = 4, padR = 46, padY = 6;
        var t0 = pts[0].timestamp, t1 = pts[pts.length - 1].timestamp;
        var span = (t1 - t0) || 1;
        function X(p) { return padL + ((p.timestamp - t0) / span) * (w - padL - padR); }
        function Y(p) { return padY + (1 - (p.price - lo) / (hi - lo)) * (h - 2 * padY); }
        var med = medianInterval(pts);
        var maxGap = med > 0 ? med * 3 : Infinity; // 断线判据：相邻点间隔明显大于常规间隔
        var col = cssVar("--mkt-accent");
        if (col) ctx.strokeStyle = col;
        if (ctx.beginPath) ctx.beginPath();
        var open = false;
        for (var i = 0; i < pts.length; i++) {
          var gap = false;
          if (open && i > 0) {
            var dt = pts[i].timestamp - pts[i - 1].timestamp;
            gap = !(dt > 0) || dt > maxGap;
          }
          if (!open || gap) {
            if (ctx.moveTo) ctx.moveTo(X(pts[i]), Y(pts[i]));
            open = true;
          } else if (ctx.lineTo) {
            ctx.lineTo(X(pts[i]), Y(pts[i]));
          }
        }
        if (ctx.stroke) ctx.stroke();
        // 昨收基准虚线（相对昨收的涨跌语义锚点；取色走语义变量）
        if (prevClose != null) {
          var muted = cssVar("--mkt-muted");
          if (muted) ctx.strokeStyle = muted;
          if (ctx.setLineDash) ctx.setLineDash([4, 3]);
          if (ctx.beginPath) {
            ctx.beginPath();
            ctx.moveTo(padL, Y(prevClose));
            ctx.lineTo(w - padR, Y(prevClose));
            ctx.stroke();
          }
          if (ctx.setLineDash) ctx.setLineDash([]);
        }
        // 区间最高/最低点标注：小圆点 + 价格（高低各一处，取首次到达点；颜色走涨跌语义变量）
        var hiPt = pts[0], loPt = pts[0];
        for (var k = 1; k < pts.length; k++) {
          if (pts[k].price > hiPt.price) hiPt = pts[k];
          if (pts[k].price < loPt.price) loPt = pts[k];
        }
        var rise = cssVar("--mkt-rise"), fall = cssVar("--mkt-fall");
        function mark(pt, color, above) {
          if (!color) return;
          var x = X(pt), y = Y(pt);
          ctx.fillStyle = color;
          if (ctx.beginPath && ctx.arc) {
            ctx.beginPath();
            ctx.arc(x, y, 2.5, 0, 2 * Math.PI);
            ctx.fill();
          }
          if (typeof ctx.fillText === "function") {
            ctx.fillStyle = color;
            ctx.font = fs + "px " + fontFamily;
            var ty = above ? y - 4 : y + fs + 2;
            if (ty < fs) ty = y + fs + 2;
            if (ty > h - 2) ty = y - 4;
            ctx.fillText(fmtNum(pt.price), Math.min(x, w - padR - 34), ty);
          }
        }
        mark(hiPt, rise, true);
        mark(loPt, fall, false);
        // 最新价签：挂在曲线末端、随最新一点移动（宽价格按实测宽左移钳制）；相对昨收着色（无昨收用主题色）
        var last = pts[pts.length - 1];
        var tagBg = prevClose != null ? (last.price >= prevClose ? rise : fall) : col;
        if (tagBg && typeof ctx.fillText === "function" && typeof ctx.measureText === "function") {
          var label = fmtNum(last.price);
          ctx.font = fs + "px " + fontFamily;
          var tw = ctx.measureText(label).width;
          var tx = w - Math.max(padR, tw + 8), ty = Y(last.price) - fs / 2 - 2;   // 宽价格（5 位指数）按实测宽钳制，不越右缘
          ty = Math.max(2, Math.min(h - fs - 2, ty));
          ctx.fillStyle = tagBg;
          if (typeof ctx.fillRect === "function") ctx.fillRect(tx - 2, ty - 2, tw + 6, fs + 5);
          ctx.fillStyle = cssVar("--mkt-on-accent");
          ctx.fillText(label, tx + 1, ty + fs - 1);
        }
      }
      // 图表卡片：canvas + 十字线（悬停）+ 文字摘要（键盘等价）
      function chartCard(points, opts) {
        opts = opts || {};
        var card = el("div", "card");
        var head = el("div", "card-h");
        head.appendChild(el("span", null, opts.title || t("intraday")));
        if (opts.meta) head.appendChild(el("span", "mkt-num", opts.meta));
        card.appendChild(head);
        var pts = validPoints(points);
        if (!pts.length) {
          card.appendChild(el("div", "empty", t("noChart")));
          return card;
        }
        var box = el("div", "mkt-chartbox" + (opts.mini ? " mkt-mini" : ""));
        var canvas = el("canvas");
        canvas.setAttribute("role", "img");
        box.appendChild(canvas);
        var xhair = el("div", "mkt-xhair");
        var xlabel = el("div", "mkt-xlabel");
        box.appendChild(xhair); box.appendChild(xlabel);
        card.appendChild(box);
        drawChart(canvas, pts, { prevClose: (typeof opts.prevClose === "number" && isFinite(opts.prevClose)) ? opts.prevClose : null, mini: opts.mini, width: opts.width, height: opts.height });
        if (!opts.mini && typeof box.addEventListener === "function") {
          box.addEventListener("mousemove", function (ev) {
            var rect = null;
            try { rect = box.getBoundingClientRect(); } catch (e) { return; }
            if (!rect || !rect.width) return;
            var t0 = pts[0].timestamp, span = (pts[pts.length - 1].timestamp - t0) || 1;
            var x = ((ev.clientX - rect.left) / rect.width) * (pts.length - 1);
            var i = Math.max(0, Math.min(pts.length - 1, Math.round(x)));
            var p = pts[i];
            xhair.style.left = (100 * i / (pts.length - 1)) + "%";
            xhair.style.display = "block";
            xlabel.style.left = (100 * i / (pts.length - 1)) + "%";
            xlabel.style.display = "block";
            clear(xlabel);
            xlabel.appendChild(el("span", null, fmtTime(p.timestamp) + " " + fmtNum(p.price)));
          });
          box.addEventListener("mouseleave", function () {
            xhair.style.display = "none";
            xlabel.style.display = "none";
          });
        }
        // 键盘用户的等价文字摘要：首 / 末 / 最高 / 最低（+ 昨收 / 区间涨跌，与图上基准线同口径）
        var hi = pts[0], lo = pts[0];
        pts.forEach(function (p) { if (p.price > hi.price) hi = p; if (p.price < lo.price) lo = p; });
        var sum = el("div", "mkt-sum", t("sumHead") +
          t("sumFirst") + " " + fmtNum(pts[0].price) +
          " · " + t("sumLast") + " " + fmtNum(pts[pts.length - 1].price) +
          " · " + t("sumHigh") + " " + fmtNum(hi.price) +
          " · " + t("sumLow") + " " + fmtNum(lo.price) +
          (typeof opts.prevClose === "number" && isFinite(opts.prevClose) ? " · " + t("sumPrev") + " " + fmtNum(opts.prevClose) : "") +
          " (" + pts.length + " pts)");
        if (pts.length >= 1 && typeof pts[0].price === "number" && pts[0].price !== 0) {
          var winChg = (pts[pts.length - 1].price / pts[0].price - 1) * 100;
          sum.appendChild(document.createTextNode(" · " + t("sumChange") + " "));
          sum.appendChild(el("span", winChg > 0 ? "mkt-up" : winChg < 0 ? "mkt-down" : "", fmtPct(winChg)));
        }
        card.appendChild(sum);
        return card;
      }

      /* ---------- 日K（V31-14，ADR D29）：OHLC 蜡烛/柱，与分时同一图表策略 ----------
       * 无数据不画假图（bars 空 → 空态文字）；volume 缺失显示 —；hover/键盘读文字摘要
       * （首末根交易日、区间高低收）。坐标/取色走宿主语义变量（UI 棘轮零新增指纹）。 */
      function validBars(bars) {
        return (bars || []).filter(function (b) {
          return b && typeof b.timestamp === "number" && isFinite(b.timestamp) &&
            ["open", "high", "low", "close"].every(function (k) {
              return typeof b[k] === "number" && isFinite(b[k]);
            });
        });
      }
      function barVolume(b) { return typeof b.volume === "number" && isFinite(b.volume) ? b.volume : null; }
      /* 日K交易日按 UTC 取日（V3.1 修订）：真引擎 bars 无 per-bar tradingDate（信封 timing 才有），
       * timestamp 恰是交易日 UTC 零点——本地 getter 会在 UTC 以西时区把日期倒退一天，一律用 UTC getters。 */
      function fmtDate(ts) {
        if (typeof ts !== "number" || !isFinite(ts)) return "—";
        var d = new Date(ts);
        return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
      }
      function barDate(b) {
        return fmtDate(b.timestamp);
      }
      function drawOhlcChart(canvas, bars) {
        var ctx = canvas && canvas.getContext ? canvas.getContext("2d") : null;
        if (!ctx || !canvas || !bars.length) return;
        var w = canvas.clientWidth || 320;
        var h = canvas.clientHeight || 150;
        var dpr = (typeof devicePixelRatio === "number" && devicePixelRatio > 0) ? devicePixelRatio : 1;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (typeof ctx.clearRect === "function") ctx.clearRect(0, 0, w, h);
        var lo = Infinity, hi = -Infinity;
        bars.forEach(function (b) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; });
        if (hi === lo) { hi += 1; lo -= 1; }
        var padX = 4, padY = 6;
        var step = (w - 2 * padX) / bars.length;
        function X(i) { return padX + step * (i + 0.5); }
        function Y(v) { return padY + (1 - (v - lo) / (hi - lo)) * (h - 2 * padY); }
        var rise = cssVar("--mkt-rise"), fall = cssVar("--mkt-fall"), neutral = cssVar("--mkt-accent");
        var bodyW = Math.max(1, Math.min(10, step * 0.6));
        for (var i = 0; i < bars.length; i++) {
          var b = bars[i];
          var col = b.close > b.open ? rise : b.close < b.open ? fall : neutral;
          if (col) ctx.strokeStyle = col;
          var top = Math.min(Y(b.open), Y(b.close)), bot = Math.max(Y(b.open), Y(b.close));
          if (bot - top < 1) bot = top + 1;
          if (ctx.beginPath) ctx.beginPath();
          if (ctx.moveTo) ctx.moveTo(X(i), Y(b.high));          // 影线
          if (ctx.lineTo) ctx.lineTo(X(i), Y(b.low));
          if (ctx.moveTo) ctx.moveTo(X(i) - bodyW / 2, top);    // 实体（矩形描边）
          if (ctx.lineTo) ctx.lineTo(X(i) + bodyW / 2, top);
          if (ctx.lineTo) ctx.lineTo(X(i) + bodyW / 2, bot);
          if (ctx.lineTo) ctx.lineTo(X(i) - bodyW / 2, bot);
          if (ctx.lineTo) ctx.lineTo(X(i) - bodyW / 2, top);
          if (ctx.stroke) ctx.stroke();
        }
      }
      // 日K卡片：结构复用分时卡（mkt-chartbox / 十字线 / 文字摘要），蜡烛只画真实 bar
      function ohlcCard(bars, ohlc) {
        var card = el("div", "card");
        var head = el("div", "card-h");
        head.appendChild(el("span", null, t("ohlcTab") + " · " + (ohlc && ohlc.interval ? ohlc.interval : "1d")));
        if (ohlc && ohlc.source && ohlc.source.providerId) head.appendChild(el("span", "mkt-num", t("srcPrefix") + " " + ohlc.source.providerId));
        card.appendChild(head);
        if (!bars.length) {
          card.appendChild(el("div", "empty", t("noOhlc")));
          return card;
        }
        var box = el("div", "mkt-chartbox");
        var canvas = el("canvas");
        canvas.setAttribute("role", "img");
        box.appendChild(canvas);
        var xhair = el("div", "mkt-xhair");
        var xlabel = el("div", "mkt-xlabel");
        box.appendChild(xhair); box.appendChild(xlabel);
        card.appendChild(box);
        drawOhlcChart(canvas, bars);
        if (typeof box.addEventListener === "function") {
          box.addEventListener("mousemove", function (ev) {
            var rect = null;
            try { rect = box.getBoundingClientRect(); } catch (e) { return; }
            if (!rect || !rect.width) return;
            var x = ((ev.clientX - rect.left) / rect.width) * bars.length;
            var i = Math.max(0, Math.min(bars.length - 1, Math.floor(x)));
            var b = bars[i];
            xhair.style.left = (100 * (i + 0.5) / bars.length) + "%";
            xhair.style.display = "block";
            xlabel.style.left = (100 * (i + 0.5) / bars.length) + "%";
            xlabel.style.display = "block";
            clear(xlabel);
            xlabel.appendChild(el("span", null, barDate(b) + " " +
              t("kOpen") + " " + fmtNum(b.open) + " " + t("kHigh") + " " + fmtNum(b.high) +
              " " + t("kLow") + " " + fmtNum(b.low) + " " + t("kClose") + " " + fmtNum(b.close) +
              " " + t("kVol") + " " + (barVolume(b) === null ? "—" : fmtNum(barVolume(b), 0))));
          });
          box.addEventListener("mouseleave", function () {
            xhair.style.display = "none";
            xlabel.style.display = "none";
          });
        }
        // 键盘用户的等价文字摘要：首末根交易日（收盘）+ 区间高低 + 量（缺失 —）
        var first = bars[0], last = bars[bars.length - 1];
        var hi = bars[0], lo = bars[0];
        bars.forEach(function (b) { if (b.high > hi.high) hi = b; if (b.low < lo.low) lo = b; });
        var sum = el("div", "mkt-sum", t("sumHead") +
          t("sumFirst") + " " + barDate(first) + " " + t("sumClose") + " " + fmtNum(first.close) +
          " · " + t("sumLast") + " " + barDate(last) + " " + t("sumClose") + " " + fmtNum(last.close) +
          " · " + t("sumHigh") + " " + fmtNum(hi.high) +
          " · " + t("sumLow") + " " + fmtNum(lo.low) +
          " · " + t("sumVol") + " " + (barVolume(last) === null ? "—" : fmtNum(barVolume(last), 0)) +
          " (" + bars.length + " " + t("barsUnit") + ")");
        card.appendChild(sum);
        return card;
      }

      /* ---------- 数据访问 ---------- */
      function sectionParams(section) {
        if (section === "quotes") {
          var p = { instrumentId: S.quotesInstrument, range: S.quotesRange };
          if (S.quotesOhlc) p.ohlc = true;   // V31-14：日K视图才带 ohlc:true（投影按需拉 chart.ohlc）
          
          return p;
        }
        if (section === "calendar") {
          var p = { range: S.calRange };
          if (S.calImportance > 0) p.minImportance = S.calImportance;
          if (S.calKeyword) p.keyword = S.calKeyword.slice(0, 32);
          return p;
        }
        return {};
      }
      function currentSection() { return S.page === "main" ? S.active : S.page; }

      function applySnap(section, d) {
        if (d && d.error && !d.section) S.snaps[section] = { __error: d.error };
        else S.snaps[section] = d || null;
        // 模块/来源/偏好是全局状态：带业务错误的投影也照样携带（总纲 §7 表：error 与 data/module 并存）
        if (d) {
          if (d.module) S.module = d.module;
          if (d.sources) S.sources = d.sources;
          if (d.prefs && (d.prefs.colorMode === "cn" || d.prefs.colorMode === "intl")) {
            S.colorMode = d.prefs.colorMode;
            document.documentElement.dataset.colormode = S.colorMode;
          }
        }
        // 数据源开关：快照追上已点的那个开关后就不再叠加（以宿主为准）；没追上的继续留着
        if (section === "settings" && d && d.data && Array.isArray(d.data.providers)) {
          Object.keys(S.providerToggles).forEach(function (id) {
            for (var k = 0; k < d.data.providers.length; k++) {
              var row = d.data.providers[k];
              if (row && row.id === id && !!row.enabled === !!S.providerToggles[id]) { delete S.providerToggles[id]; break; }
            }
          });
        }
        if (d && d.locale) S.locale = d.locale;
        // 快讯翻页在本地累积；整节快照一到就以快照页为准（更早页由 news.more 追加，见 S.newsExtra）
        if (section === "news" && d && d.data) {
          S.newsExtra = [];
          S.newsCursor = d.data.cursor || null;
          S.newsHasMore = !!d.data.hasMore;
        }
        // V31-14：日K能力缺失（ohlcReason 且没有可用 bars）→ 落回分时视图；入口的禁用态承载原因，
        // 不把用户困在 OHLC 空态里。瞬时失败（无 ohlcReason）保持日K视图的空态 + 入口可点。
        if (section === "quotes" && S.quotesOhlc && d && d.data && d.data.ohlcReason &&
            !(d.data.ohlc && Array.isArray(d.data.ohlc.bars) && d.data.ohlc.bars.length)) {
          S.quotesOhlc = false;
        }
        // v680 会话缓存：正常质量的快照落 localStorage（带 error 的降级帧与带 pending 的半帧不落——
        // 半份数据标「缓存」会误导；下次打开先绘缓存秒开，真快照回来原样替换）
        if (d && d.data && !d.error && !(Array.isArray(d.data.pending) && d.data.pending.length)) cacheWrite(section, d);
        render();
      }

      /* ---------- v680 会话缓存：重开/切节先绘上次数据（节首「缓存数据 · HH:MM」小标），秒开不等网 ----------
       * 行情是时敏数据：只缓存 30 分钟内的正常质量快照，过期宁可走 loading 也不误导；总量 128KB 帽，
       * 超帽整体放弃本次写入（下次成功快照通常更小，自然恢复）。localStorage 缺席（沙箱/禁写）整链静默退出。 */
      var CACHE_KEY = "zusage3.mktViewCache";
      var CACHE_MAX_AGE_MS = 30 * 60 * 1000;
      var CACHE_MAX_BYTES = 128 * 1024;
      function cacheStore() {
        try { return window.localStorage || null; } catch (e) { return null; }
      }
      function cacheRead(sec) {
        var store = cacheStore();
        if (!store) return null;
        try {
          var box = JSON.parse(store.getItem(CACHE_KEY) || "{}") || {};
          var hit = box[sec];
          if (!hit || !hit.data || typeof hit.at !== "number") return null;
          if (Date.now() - hit.at > CACHE_MAX_AGE_MS) return null;
          return hit;
        } catch (e2) { return null; }
      }
      function cacheWrite(sec, snap) {
        var store = cacheStore();
        if (!store) return;
        try {
          var box = {};
          try { box = JSON.parse(store.getItem(CACHE_KEY) || "{}") || {}; } catch (e0) { }
          box[sec] = { data: snap.data, at: Date.now() };
          var s = JSON.stringify(box);
          if (s.length > CACHE_MAX_BYTES) return;
          store.setItem(CACHE_KEY, s);
        } catch (e1) { }
      }
      function cacheSeed(sec) {
        if (S.snaps[sec]) return;   // 已有真快照/错误态不覆盖
        var hit = cacheRead(sec);
        if (hit) S.snaps[sec] = { data: hit.data, cachedAt: hit.at };
      }

      // 单飞：同一时刻至多一个在途快照；在途期间的通知合并成读完后的一次
      async function refresh() {
        if (S.inflight) { S.pendingNotify = true; return; }
        S.inflight = true;
        var mySeq = ++S.seq;
        var sec = currentSection();
        try {
          var res = await window.zcode.callTool("market_snapshot", { section: sec, params: sectionParams(sec) });
          if (mySeq !== S.seq) return; // 已被更新的一轮取代
          applySnap(sec, parseRes(res));
        } catch (e) {
          if (mySeq === S.seq) applySnap(sec, { error: { code: "network" } });
        } finally {
          S.inflight = false;
          if (S.pendingNotify) { S.pendingNotify = false; void refresh(); }
        }
      }

      async function doAction(action, args) {
        var input = Object.assign({ action: action }, args || {});
        try {
          var res = await window.zcode.callTool("market_action", input);
          var d = parseRes(res) || { ok: false, error: { code: "unavailable" } };
          if (d.ok) void refresh();
          return d;
        } catch (e) {
          return { ok: false, error: { code: "network" } };
        }
      }

      /* 数据源开关的下一份配置：写全量嵌套 {id:{enabled}}（挂载层只认逐源 enabled；扁平的 {id:true} 会被当成
       * 结构不符的条目被逐条忽略（纯扁平写入等同全关）——12-05 实机：点了不生效）。底数 = 设置快照 providers 的逐源状态，叠加已点出去、
       * 快照还没回来的开关（连点两个源不会把前一个冲掉）。 */
      function providerEnabled(providers, toggles, id) {
        for (var i = 0; i < providers.length; i++) {
          if (providers[i].id === id) {
            return Object.prototype.hasOwnProperty.call(toggles, id) ? !!toggles[id] : !!providers[i].enabled;
          }
        }
        return false;
      }
      function providersValue(providers, toggles) {
        var next = {};
        providers.forEach(function (q) { next[q.id] = { enabled: providerEnabled(providers, toggles, q.id) }; });
        return JSON.stringify(next);
      }

      function showToast(msg) {
        var elx = $("mktToast");
        if (!elx) return;
        elx.textContent = msg;
        elx.classList.add("show");
        if (S.toastTimer) clearTimeout(S.toastTimer);
        S.toastTimer = setTimeout(function () { elx.classList.remove("show"); }, 2200);
      }

      /* ---------- 页面级状态 ---------- */
      function setStatus() {
        var b = $("mktStatus");
        if (!b) return;
        var text, kind = "";
        if (S.module === null) { text = t("boot"); }
        else if (S.module.enabled === false) { text = t("modOff"); kind = "warn"; }
        else if (S.sources && S.sources.approved === 0) { text = t("noSource"); kind = "warn"; }
        else {
          var s = S.snaps[currentSection()];
          var err = snapError(s);
          if (S.inflight && !s) { text = t("loading"); }
          else if (err) { text = errText(err); kind = "err"; }
          else {
            var q = (s && s.data && s.data.quality) || null;
            var fresh = q ? q.freshness : null, st = q ? q.status : null;
            if (fresh === "stale") text = t("stale"), kind = "warn";
            else if (fresh === "delayed") text = t("delayed"), kind = "warn";
            else if (st === "partial") text = t("partial"), kind = "warn";
            else text = t("ok"), kind = "ok";
          }
        }
        clear(b);
        b.appendChild(document.createTextNode(text));
        b.className = "mkt-badge" + (kind ? " mkt-badge-" + kind : "");
      }
      function snapError(s) {
        if (!s) return null;
        if (s.__error) return s.__error;
        if (s.error) return s.error;
        return null;
      }
      function loadingCard() {
        var c = el("div", "card");
        c.appendChild(el("div", "empty", t("loading")));
        return c;
      }
      function qualityBadge(q) {
        if (!q) return null;
        var cls = "mkt-num", label = "";
        if (q.freshness === "stale") { cls = "mkt-q-stale"; label = t("stale"); }
        else if (q.freshness === "delayed") { cls = "mkt-q-warn"; label = t("delayed"); }
        else if (q.status === "partial") { cls = "mkt-q-warn"; label = t("partial"); }
        else if (q.status === "ok") { cls = "mkt-q-ok"; label = t("ok"); }
        else if (q.status === "unavailable") { cls = "mkt-q-err"; label = t("err_unavailable"); }
        return label ? el("span", cls, label) : null;
      }
      function errorCard(err) {
        var c = el("div", "card");
        c.appendChild(el("div", "empty", errText(err)));
        return c;
      }
      /* D18 双态（架构分册 §4.1 投影降级规则）：引擎回包 error 与非空 data 并存（last-good 降级）时，
       * 数据照常渲染、节首加一条降级横幅，不再整节 errorCard 盖掉保底数据。 */
      function sectionHasData(sec, d) {
        if (!d || typeof d !== "object") return false;
        if (sec === "overview") {
          return (Array.isArray(d.assets) && d.assets.some(function (a) { return a && a.quote; }))
            || !!d.chart
            || (Array.isArray(d.events) && d.events.length > 0)
            || (Array.isArray(d.news) && d.news.length > 0);
        }
        if (sec === "watchlist") return Array.isArray(d.items) && d.items.length > 0;
        if (sec === "quotes") {
          return !!d.quote
            || !!(d.intraday && Array.isArray(d.intraday.points) && d.intraday.points.length > 0)
            || !!(d.ohlc && Array.isArray(d.ohlc.bars) && d.ohlc.bars.length > 0);   // V31-14：日K bars 也算分节数据
        }
        if (sec === "calendar") return Array.isArray(d.events) && d.events.length > 0;
        if (sec === "news") return Array.isArray(d.items) && d.items.length > 0;
        return false;
      }
      function degradeBanner(err, s) {
        var b = el("div", "mkt-banner");
        b.setAttribute("role", "note");
        var q = (s && s.quality) || (s && s.data && s.data.quality) || null;
        var netErr = err && (err.code === "network" || err.code === "timeout" || err.code === "http"
          || err.code === "parse" || err.code === "invalid_data");
        b.appendChild(el("div", "mkt-banner-t", netErr ? t("errKept") : errText(err)));
        if (q && q.freshness === "stale") b.appendChild(el("div", "mkt-note-line", t("staleKept")));
        return b;
      }

      function renderDisabled(root) {
        var c = el("div", "card");
        c.appendChild(el("div", "card-h", t("offTitle")));
        c.appendChild(el("div", "mkt-note-line", t("offDesc1")));
        // 「目前没有已准入的数据源」只在 sources.approved === 0 时才成立；有已准入的源时不得这样写
        if (S.sources && S.sources.approved === 0) c.appendChild(el("div", "mkt-note-line", t("offDesc2")));
        var btn = el("button", "mkt-btn on", t("enable"));
        btn.style.marginTop = "8px";
        btn.onclick = async function () {
          btn.disabled = true;
          await doAction("settings.update", { values: { market_enabled: true } });
        };
        c.appendChild(btn);
        root.appendChild(c);
      }
      function noSourceBanner() {
        var b = el("div", "mkt-banner");
        b.setAttribute("role", "note");
        b.appendChild(el("div", "mkt-banner-t", t("noSrcTitle")));
        b.appendChild(el("div", "mkt-note-line", t("noSrcDesc")));
        return b;
      }

      /* ---------- 分节渲染 ---------- */
      function renderSection(root, sec) {
        var s0 = S.snaps[sec];
        // v680：缓存首绘不依赖 module（boot 时真快照未到、module 还是 null），缓存体只吃 data
        if (S.module === null && !(s0 && s0.cachedAt && s0.data)) { root.appendChild(loadingCard()); return; }
        if (S.module && S.module.enabled === false) { renderDisabled(root); return; }
        var s = S.snaps[sec];
        if (s && s.cachedAt) root.appendChild(el("div", "mkt-note-line", t("cached") + " · " + fmtTime(s.cachedAt)));
        var err = snapError(s);
        if (err && err.code === "disabled") { renderDisabled(root); return; }
        if (S.sources && S.sources.approved === 0) root.appendChild(noSourceBanner());
        if (err) {
          // D18：error 与非空 data 并存（last-good 降级）→ 数据 + 降级横幅；data 为空/无数据维持既有 errorCard
          if (!sectionHasData(sec, s && s.data)) { root.appendChild(errorCard(err)); return; }
          root.appendChild(degradeBanner(err, s));
        }
        if (!s || !s.data) { root.appendChild(loadingCard()); return; }
        if (sec === "overview") renderOverview(root, s.data);
        else if (sec === "watchlist") renderWatchlist(root, s.data);
        else if (sec === "quotes") renderQuotes(root, s.data);
        else if (sec === "calendar") renderCalendar(root, s.data);
        else if (sec === "news") renderNews(root, s.data);
      }

      function assetCard(a) {
        var c = el("div", "acard");
        var q = a.quote || {};
        c.appendChild(el("div", "acard-n", a.name || a.symbol || a.instrumentId || "—"));
        c.appendChild(el("div", "acard-s", a.symbol || a.instrumentId || ""));
        var err = a.error;
        if (err) {
          c.appendChild(el("div", "acard-p mkt-q-err", errText(err)));
        } else {
          var pc = el("div", "acard-p", fmtNum(q.price));
          c.appendChild(pc);
          var ch = el("div", "acard-c" + dirClass(q.changePercent), fmtPct(q.changePercent));
          c.appendChild(ch);
        }
        var qb = qualityBadge(a.quality);
        if (qb) c.appendChild(qb);
        return c;
      }

      function renderOverview(root, data) {
        var assets = Array.isArray(data.assets) ? data.assets : [];
        var cols = el("div", "mkt-cols");
        var left = el("div", null);
        var right = el("div", null);
        cols.appendChild(left); cols.appendChild(right);
        if (assets.length) {
          var grid = el("div", "mkt-cards");
          assets.forEach(function (a) { grid.appendChild(assetCard(a)); });
          left.appendChild(grid);
        } else {
          var ec = el("div", "card");
          ec.appendChild(el("div", "empty", t("err_unavailable")));
          left.appendChild(ec);
        }
        // 图：只画拿到的真实点；没有 chart 或没有点 → 空态卡，不画假图。
        // 昨收从总览资产报价里对同 instrumentId 取（引擎 quote 带 previousClose），画基准虚线。
        var chart = data.chart;
        var chartPrev = null;
        if (chart && chart.instrumentId) {
          for (var ci = 0; ci < assets.length; ci++) {
            var aq = assets[ci] && assets[ci].quote;
            if (assets[ci].instrumentId === chart.instrumentId && aq && typeof aq.previousClose === "number" && isFinite(aq.previousClose)) {
              chartPrev = aq.previousClose;
              break;
            }
          }
        }
        left.appendChild(chartCard(chart ? chart.points : [], {
          title: (chart && (chart.name || chart.instrumentId) ? (chart.name || chart.instrumentId) + " · " : "") + t("chart"),
          meta: chart && chart.source && chart.source.providerId ? t("srcPrefix") + " " + chart.source.providerId : "",
          prevClose: chartPrev,
          mini: false
        }));
        // 右栏：事件 + 快讯（只读摘要；完整操作在各自分节）
        var evc = el("div", "card");
        var evs = Array.isArray(data.events) ? data.events : [];
        var evHead = el("div", "card-h");
        evHead.appendChild(el("span", null, t("events")));
        var ovNb = nextBigEvent(evs);
        if (ovNb) evHead.appendChild(el("span", "mkt-num", nextBigText(ovNb)));
        evc.appendChild(evHead);
        // v678 懒加载占位：慢腿（日历/快讯）超预算未回时 data.pending 标记，显「加载中」而非「暂无」
        // ——「暂无」是数据结论，此刻还没有下结论的依据；结算后扩展唤重投，缓存秒回补齐。
        var calPending = Array.isArray(data.pending) && data.pending.indexOf("calendar") >= 0;
        var newsPending = Array.isArray(data.pending) && data.pending.indexOf("news") >= 0;
        if (!evs.length) evc.appendChild(el("div", "empty", calPending ? t("calLoading") : t("calEmpty")));
        evs.slice(0, 6).forEach(function (ev) { evc.appendChild(calRow(ev, true)); });
        right.appendChild(evc);
        var nwc = el("div", "card");
        nwc.appendChild(el("div", "card-h", t("newsT")));
        var nws = Array.isArray(data.news) ? data.news : [];
        if (!nws.length) nwc.appendChild(el("div", "empty", newsPending ? t("newsLoading") : t("newsEmpty")));
        nws.slice(0, 6).forEach(function (n) {
          var r = el("div", "row");
          var l = el("div", "row-l");
          l.appendChild(el("span", "mkt-num", fmtTime(n.publishedAt)));
          l.appendChild(trustedTitle(n));
          r.appendChild(l);
          if (n.providerId) r.appendChild(el("span", "mini-pill", SOURCE_NAMES[n.providerId] || n.providerId));
          nwc.appendChild(r);
        });
        right.appendChild(nwc);
        root.appendChild(cols);
      }

      function renderWatchlist(root, data) {
        var items = Array.isArray(data.items) ? data.items : [];
        var catalog = Array.isArray(data.catalog) ? data.catalog : [];
        var limits = data.limits || { max: 50 };
        var card = el("div", "card");
        card.appendChild(el("div", "card-h", t("watchlist")));
        // 本地目录搜索 + 添加（instrument.search 只查本地，A 不出网）
        var tool = el("div", "row");
        var input = el("input", "mkt-input");
        input.placeholder = t("searchPh");
        input.value = S.watchSearch;
        input.setAttribute("aria-label", t("searchPh"));
        // 过滤条件跟着输入走（在目录里本地过滤，不出网）。缺了这一句搜索框就是个假控件：
        // 条件永远是初始的空串，敲什么列表都不变（真机实证）。重渲染后恢复焦点与光标位置。
        input.oninput = function () {
          var s0 = typeof input.selectionStart === "number" ? input.selectionStart : null;
          var s1 = typeof input.selectionEnd === "number" ? input.selectionEnd : null;
          S.watchSearch = input.value || "";
          render();
          var nw = $("mktContent").querySelector(".card input");
          if (nw) {
            nw.focus();
            if (s0 != null && typeof nw.setSelectionRange === "function") { try { nw.setSelectionRange(s0, s1); } catch (e) { /* 尽力 */ } }
          }
        };
        tool.appendChild(input);
        card.appendChild(tool);
        var q = S.watchSearch.trim().toLowerCase();
        var matches = catalog.filter(function (x) {
          return !q || ((x.name || "") + " " + (x.symbol || "") + " " + (x.instrumentId || "")).toLowerCase().indexOf(q) >= 0;
        }).slice(0, 8);
        if (!catalog.length) {
          card.appendChild(el("div", "empty", t("noCatalog")));
        } else {
          matches.forEach(function (x) {
            var inList = items.some(function (it) { return it.instrumentId === x.instrumentId; });
            var r = el("div", "row");
            var l = el("div", "row-l");
            l.appendChild(el("span", "row-t", (x.name || "") + " "));
            l.appendChild(el("span", "mkt-num", x.symbol || x.instrumentId));
            r.appendChild(l);
            var btn = el("button", "mkt-btn", inList ? t("added") : t("add"));
            if (inList) { disableWithReason(btn, t("added")); }
            else if (items.length >= (limits.max || 50)) { disableWithReason(btn, t("watchLimit")); }
            else btn.onclick = function () { void doAction("watch.add", { instrumentId: x.instrumentId }); };
            r.appendChild(btn);
            card.appendChild(r);
          });
        }
        // 自选列表
        if (!items.length) {
          card.appendChild(el("div", "empty", t("noWatch")));
        } else {
          var tbl = el("table", "mkt-table");
          var thead = el("thead"); var htr = el("tr");
          [t("watchlist"), "", t("quality"), ""].forEach(function (h) { htr.appendChild(el("th", null, h)); });
          thead.appendChild(htr); tbl.appendChild(thead);
          var tbody = el("tbody");
          items.forEach(function (it, idx) {
            var tr = el("tr");
            var q = it.quote || {};
            var nameTd = el("td");
            nameTd.appendChild(el("b", null, (it.pinned ? "★ " : "") + (it.name || it.symbol || it.instrumentId)));
            nameTd.appendChild(el("div", "mkt-num", it.symbol || it.instrumentId));
            if (it.group) nameTd.appendChild(el("span", "mini-pill", it.group));
            tr.appendChild(nameTd);
            var px = el("td");
            px.appendChild(el("span", null, fmtNum(q.price) + " "));
            px.appendChild(el("span", "acard-c" + dirClass(q.changePercent), fmtPct(q.changePercent)));
            tr.appendChild(px);
            var qtd = el("td");
            var qb = qualityBadge(it.quality);
            if (qb) qtd.appendChild(qb); else qtd.appendChild(el("span", "mkt-num", "—"));
            tr.appendChild(qtd);
            var op = el("td");
            var mkOp = function (label, fn, why) {
              var b = el("button", "mkt-btn", label);
              b.style.marginLeft = "4px";
              if (why) disableWithReason(b, why); else b.onclick = fn;
              return b;
            };
            op.appendChild(mkOp(idx === 0 ? "↑" : t("up"), (function (i) { return function () {
              if (i === 0) return;
              var ids = items.map(function (x) { return x.instrumentId; });
              var tmp = ids[i - 1]; ids[i - 1] = ids[i]; ids[i] = tmp;
              // D25/E05 乐观并发控制：回传快照里的 revision（缺失按 0，与挂载层缺省一致）；
              // conflict → 双语 toast + 单飞重拉快照，不自动重发（不自动重试覆盖）
              var rev = S.snaps.watchlist && S.snaps.watchlist.data && S.snaps.watchlist.data.revision;
              void doAction("watch.reorder", { order: ids, expectedRevision: typeof rev === "number" ? rev : 0 })
                .then(function (res) {
                  if (res && !res.ok && res.error && res.error.code === "conflict") {
                    showToast(t("reorderConflict"));
                    void refresh();
                  }
                });
            }; })(idx), idx === 0 ? t("first") : null));
            op.appendChild(mkOp(it.pinned ? "☆" : t("pin"), function () {
              void doAction("watch.pin", { instrumentId: it.instrumentId, pinned: !it.pinned });
            }, null));
            op.appendChild(mkOp(t("remove"), function () {
              void doAction("watch.remove", { instrumentId: it.instrumentId });
            }, null));
            var gInput = el("input", "mkt-input mkt-input-sm");
            gInput.placeholder = t("groupPh");
            gInput.value = it.group || "";
            gInput.setAttribute("maxlength", "32");
            gInput.setAttribute("aria-label", t("groupPh"));
            gInput.onchange = function () {
              void doAction("watch.group", { instrumentId: it.instrumentId, group: String(gInput.value || "").slice(0, 32) });
            };
            op.appendChild(gInput);
            tr.appendChild(op);
            tbody.appendChild(tr);
          });
          tbl.appendChild(tbody);
          card.appendChild(tbl);
        }
        root.appendChild(card);
      }

      function renderQuotes(root, data) {
        var inst = data.instrument || {};
        var card = el("div", "card");
        var head = el("div", "card-h");
        head.appendChild(el("span", null, (inst.name || inst.instrumentId || t("quotes")) + " " + (inst.symbol || "")));
        card.appendChild(head);
        var q = data.quote || {};
        var px = el("div", "acard-p", fmtNum(q.price));
        px.style.fontSize = "1.4em";
        card.appendChild(px);
        card.appendChild(el("div", "acard-c" + dirClass(q.changePercent), fmtPct(q.changePercent)));
        var qb = qualityBadge(data.quality || (data.intraday && data.intraday.quality));
        if (qb) card.appendChild(qb);
        // 周期 Tab：该范围不支持 → 禁用并写原因
        var ranges = Array.isArray(data.ranges) ? data.ranges : RANGES.map(function (r) { return { range: r, supported: true }; });
        var rr = el("div", "mkt-ranges");
        rr.style.marginTop = "8px";
        ranges.forEach(function (r) {
          var b = el("button", "mkt-btn" + (r.range === S.quotesRange && !S.quotesOhlc ? " on" : ""), r.range);
          if (r.supported === false) {
            disableWithReason(b, t("rangeUnavailable") + (r.reason ? " (" + reasonText(r.reason) + ")" : ""));
          } else {
            b.onclick = function () { S.quotesRange = r.range; S.quotesOhlc = false; void refresh(); };
          }
          rr.appendChild(b);
        });
        // 日K切换（V31-14）：紧随周期 Tab 组。ohlcReason（能力缺失/不可路由）→ 禁用并带
        // 「为什么 + 怎样才能可用」的原因（title + aria-describedby，锚点在 #mktNotes）
        var okb = el("button", "mkt-btn" + (S.quotesOhlc ? " on" : ""), t("ohlcTab"));
        if (data.ohlcReason) disableWithReason(okb, reasonText(String(data.ohlcReason)));
        else okb.onclick = function () { S.quotesOhlc = !S.quotesOhlc; void refresh(); };
        rr.appendChild(okb);
        card.appendChild(rr);
        root.appendChild(card);
        if (S.quotesOhlc) {
          // 日K视图：渲染 OHLC（bars 防御式消费，字段缺失按未知/空处理）；无数据空态，不画假图
          var ohlc = data.ohlc && typeof data.ohlc === "object" && !Array.isArray(data.ohlc) ? data.ohlc : null;
          var bars = validBars(ohlc && ohlc.bars);
          root.appendChild(ohlcCard(bars, ohlc));
          return;
        }
        var intr = data.intraday;
        var pts = intr && Array.isArray(intr.points) ? intr.points : [];
        var ch = chartCard(pts, {
          title: t("intraday") + " · " + (intr && intr.range ? intr.range : S.quotesRange),
          meta: intr && intr.source && intr.source.providerId ? t("srcPrefix") + " " + intr.source.providerId : "",
          prevClose: typeof q.previousClose === "number" && isFinite(q.previousClose) ? q.previousClose : null
        });
        // 周期已随 market_snapshot 的 range 参数下发；引擎若回了别的窗口，仍按返回值如实标注，不假装已切换
        if (pts.length && intr.range && intr.range !== S.quotesRange) {
          ch.appendChild(el("div", "mkt-note-line", t("rangeHint").replace("@R", intr.range)));
        }
        root.appendChild(ch);
      }

      function calRow(ev, compact) {
        // 临近公布高亮：未来 30 分钟内待公布的事件（参考实现同语义；刷新节奏重渲，无需定时器）
        var immin = (ev.status === "scheduled" || ev.status === "awaiting") &&
          typeof ev.scheduledAt === "number" && isFinite(ev.scheduledAt) &&
          ev.scheduledAt > Date.now() && ev.scheduledAt - Date.now() <= 30 * 60 * 1000;
        var r = el("div", "row" + (immin ? " mkt-imminent" : ""));
        var l = el("div", "row-l");
        l.appendChild(el("span", "mkt-num", fmtTime(ev.scheduledAt)));
        if (typeof ev.importance === "number" && ev.importance > 0) {
          var stars = "";
          for (var i = 0; i < Math.min(5, ev.importance); i++) stars += "★";
          l.appendChild(el("span", "mkt-q-warn", stars));
        }
        if (ev.affect === "bullish" || ev.affect === "bearish") {
          l.appendChild(el("span", "mini-pill" + (ev.affect === "bullish" ? " mkt-up" : " mkt-down"),
            t(ev.affect === "bullish" ? "affect_bullish" : "affect_bearish")));
        }
        var titleBox = el("div", null);
        titleBox.appendChild(el("div", "row-t", ev.title || ""));
        var detail = [];
        if (ev.actual !== null && ev.actual !== undefined) detail.push(t("actual") + " " + ev.actual);
        if (ev.forecast !== null && ev.forecast !== undefined) detail.push(t("forecast") + " " + ev.forecast);
        if (ev.previous !== null && ev.previous !== undefined) detail.push(t("previous") + " " + ev.previous);
        if (detail.length && !compact) titleBox.appendChild(el("div", "mkt-num", detail.join(" · ")));
        l.appendChild(titleBox);
        r.appendChild(l);
        if (ev.status) {
          var map = { scheduled: t("status_scheduled"), awaiting: t("status_awaiting"), released: t("status_released"), revised: t("status_revised") };
          r.appendChild(el("span", "mini-pill", map[ev.status] || ev.status));
        }
        return r;
      }

      function renderCalendar(root, data) {
        var card = el("div", "card");
        var evs = Array.isArray(data.events) ? data.events : [];
        var head = el("div", "card-h");
        head.appendChild(el("span", null, t("calendar")));
        var nb = nextBigEvent(evs);
        if (nb) head.appendChild(el("span", "mkt-num", nextBigText(nb)));
        card.appendChild(head);
        // 范围
        var rangeRow = el("div", "row");
        rangeRow.appendChild(el("span", "mkt-set-k", t("range")));
        var rct = el("div", "mkt-set-ctl");
        [["today", t("today")], ["tomorrow", t("tomorrow")], ["week", t("week")]].forEach(function (pair) {
          var b = el("button", "mkt-btn" + (S.calRange === pair[0] ? " on" : ""), pair[1]);
          b.onclick = function () { S.calRange = pair[0]; void refresh(); };
          rct.appendChild(b);
        });
        rangeRow.appendChild(rct);
        card.appendChild(rangeRow);
        // 重要性
        var impRow = el("div", "row");
        impRow.appendChild(el("span", "mkt-set-k", t("importance")));
        var ict = el("div", "mkt-set-ctl");
        [0, 2, 3, 4, 5].forEach(function (n) {
          var b = el("button", "mkt-btn" + (S.calImportance === n ? " on" : ""), n === 0 ? t("all") : "≥" + n + "★");
          b.onclick = function () { S.calImportance = n; void refresh(); };
          ict.appendChild(b);
        });
        impRow.appendChild(ict);
        card.appendChild(impRow);
        // 关键词
        var kwRow = el("div", "row");
        kwRow.appendChild(el("span", "mkt-set-k", t("keyword")));
        var kw = el("input", "mkt-input");
        kw.placeholder = t("keywordPh");
        kw.value = S.calKeyword;
        kw.setAttribute("maxlength", "32");
        kw.setAttribute("aria-label", t("keywordPh"));
        kw.onchange = function () { S.calKeyword = String(kw.value || "").slice(0, 32); void refresh(); };
        kwRow.appendChild(kw);
        card.appendChild(kwRow);
        // 事件列表（evs 已在头部取过：下一重磅倒计时与列表同源）
        if (!evs.length) card.appendChild(el("div", "empty", t("calEmpty")));
        evs.forEach(function (ev) { card.appendChild(calRow(ev, false)); });
        root.appendChild(card);
      }

      function renderNews(root, data) {
        var card = el("div", "card");
        card.appendChild(el("div", "card-h", t("news")));
        // 本地过滤（远程搜索未开放：按钮禁用并写原因）
        var tool = el("div", "row");
        var kw = el("input", "mkt-input");
        kw.placeholder = t("newsSearchPh");
        kw.value = S.newsFilter;
        kw.setAttribute("aria-label", t("newsSearchPh"));
        kw.oninput = function () { S.newsFilter = kw.value || ""; render(); var nkw = $("mktContent").querySelector("input"); if (nkw) { nkw.focus(); } };
        tool.appendChild(kw);
        var searchBtn = el("button", "mkt-btn", t("filterBtn"));
        disableWithReason(searchBtn, t("remoteSearchOff"));
        tool.appendChild(searchBtn);
        card.appendChild(tool);
        // 快讯列表 = 当前快照页 + 本地已追加的更早页（整节快照一到即以快照为准）
        var q = S.newsFilter.trim().toLowerCase();
        var all = (Array.isArray(data.items) ? data.items : []).concat(S.newsExtra || []);
        var shown = all.filter(function (n) {
          return !q || ((n.title || "") + " " + (n.summary || "")).toLowerCase().indexOf(q) >= 0;
        });
        if (!shown.length) card.appendChild(el("div", "empty", t("newsEmpty")));
        var draftBtn = null;
        shown.forEach(function (n) {
          var r = el("div", "row");
          var l = el("div", "row-l");
          l.appendChild(el("span", "mkt-num", fmtDateTime(n.publishedAt)));
          l.appendChild(trustedTitle(n));
          r.appendChild(l);
          var side = el("div", "mkt-set-ctl");
          if (n.providerId) side.appendChild(el("span", "mini-pill", SOURCE_NAMES[n.providerId] || n.providerId));
          if (typeof n.importance === "number" && n.importance > 0) {
            var stars = "";
            for (var i = 0; i < Math.min(5, n.importance); i++) stars += "★";
            side.appendChild(el("span", "mini-pill", stars));
          }
          if (n.summary && !q) {
            var d = el("details");
            var s = el("summary", "mini-pill", t("newsT"));
            d.appendChild(s);
            d.appendChild(el("div", "mkt-note-line", n.summary));
            side.appendChild(d);
          }
          var db = el("button", "mkt-btn", t("draft"));
          db.onclick = async function () {
            db.disabled = true;
            // 第一次不带 confirm：宿主的 startDraft 会替换输入框里尚未发送的内容（分册 §3.7），插件读不到输入框，
            // 所以先只拿文本，由下面的提示行让用户在「复制」与「仍然新建」之间选；后者才带 confirm 再提交
            var res = await doAction("draft.create", { kind: "news", id: n.id });
            if (res && !res.ok) {
              if (res.copyText) {
                S.draftCopy = String(res.copyText);
                S.draftConfirm = res.error && res.error.code === "confirm_required" ? { kind: "news", id: n.id } : null;
                if (!S.draftConfirm) showToast(t("draftFail"));
                render();
              } else showToast((res.error && errText(res.error)) || t("opFail"));
            } else if (res && res.ok) {
              S.draftConfirm = null; S.draftCopy = null; render();
            }
          };
          side.appendChild(db);
          r.appendChild(side);
          card.appendChild(r);
        });
        // 待确认的那条快讯被本地过滤掉时提示行一并隐藏（状态保留，清掉过滤词后恢复）；只剩「复制」的降级形态不受过滤影响
        var confirmShown = !S.draftConfirm || shown.some(function (n) { return n && n.id === S.draftConfirm.id; });
        if (S.draftCopy && confirmShown) {
          var cr = el("div", "row");
          var copyDraft = function () {
            var done = function () { showToast(t("copied")); };
            try {
              if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(S.draftCopy).then(done, done);
              } else done();
            } catch (e) { done(); }
          };
          var cb;
          if (S.draftConfirm) {
            // 确认行：提示文案是固定字符串（不拼上游内容），两个出口——复制不动输入框；仍然新建才带 confirm
            cr.appendChild(el("span", "mkt-note-line", t("draftWarn")));
            var go = el("button", "mkt-btn on", t("draftGo"));
            go.disabled = !!S.draftBusy;   // 在途状态记在页面状态里：重渲染之后的新按钮同样置灰
            go.onclick = async function () {
              if (S.draftBusy || !S.draftConfirm) return;   // 双击 / 连点只提交一次
              var target = S.draftConfirm;
              S.draftBusy = true; go.disabled = true;
              var res = await doAction("draft.create", { kind: target.kind, id: target.id, confirm: true });
              S.draftBusy = false;
              var mine = S.draftConfirm === target;   // 在途期间用户可能已为另一条快讯发起了新的确认：回执只清理自己那一条
              if (res && res.ok) {
                if (mine) { S.draftConfirm = null; S.draftCopy = null; }
                showToast(t("draftDone"));
              } else {
                if (mine) S.draftConfirm = null;   // 新建失败：文本留着，行里只剩「复制」
                // 不是自己那一条时，提示行里是另一条的文本：不说「文本已备好」，只报错误
                showToast(res && res.copyText && mine ? t("draftFail") : ((res && res.error && errText(res.error)) || t("opFail")));
              }
              render();
            };
            cr.appendChild(go);
            cb = el("button", "mkt-btn", t("draftCopy"));
            cb.onclick = function () { copyDraft(); S.draftConfirm = null; render(); };
          } else {
            cb = el("button", "mkt-btn on", t("draftCopy"));
            cb.onclick = copyDraft;
          }
          cr.appendChild(cb);
          card.appendChild(cr);
        }
        // 加载更多
        var moreRow = el("div", "row");
        var more = el("button", "mkt-btn", S.newsHasMore ? t("more") : t("noMore"));
        if (!S.newsHasMore || !S.newsCursor) disableWithReason(more, t("noMore"));
        else more.onclick = async function () {
          more.disabled = true;
          var res = await doActionRaw("news.more", { cursor: S.newsCursor });
          if (res && res.ok && res.data && Array.isArray(res.data.items)) {
            if (res.data.reset === true) {
              // D17：游标陌生/过期 → 引擎回新首屏（reset:true）。旧列表（快照页 + 本地追加页）整体替换为这一页，不追加
              var snapData = S.snaps.news && S.snaps.news.data ? S.snaps.news.data : null;
              if (snapData) snapData.items = res.data.items.slice();
              S.newsExtra = [];
              showToast(t("newsReset"));
            } else {
              S.newsExtra = S.newsExtra.concat(res.data.items);
            }
            S.newsCursor = res.data.cursor || null;
            S.newsHasMore = !!res.data.hasMore;
          }
          render();
        };
        moreRow.appendChild(more);
        card.appendChild(moreRow);
        root.appendChild(card);
      }
      // news.more 直接追加列表，不整节重拉（doAction 的 refresh 会重置首页）；其余动作走 doAction
      async function doActionRaw(action, args) {
        try {
          var res = await window.zcode.callTool("market_action", Object.assign({ action: action }, args || {}));
          return parseRes(res) || { ok: false, error: { code: "unavailable" } };
        } catch (e) { return { ok: false, error: { code: "network" } }; }
      }

      /* ---------- 设置页（次级） ---------- */
      function settingsVals() {
        var s = S.snaps.settings;
        var d = s && s.data ? s.data : {};
        return d.values || {};
      }
      function setChipRow(labelText, descText, buildCtl) {
        var row = el("div", "mkt-set-row");
        var k = el("div", null);
        k.appendChild(el("div", "mkt-set-k", labelText));
        if (descText) k.appendChild(el("div", "mkt-set-d", descText));
        row.appendChild(k);
        var ctl = el("div", "mkt-set-ctl");
        buildCtl(ctl);
        row.appendChild(ctl);
        return row;
      }
      function renderSettings(root) {
        var card = el("div", "card");
        card.appendChild(el("div", "card-h", t("settings")));
        var back = el("button", "mkt-btn", t("back"));
        back.onclick = function () { S.page = "main"; render(); void refresh(); };
        card.appendChild(back);
        var s = S.snaps.settings;
        var err = snapError(s);
        if (err && err.code !== "disabled") card.appendChild(errorCard(err));
        if (err && err.code === "disabled") {
          card.appendChild(el("div", "mkt-note-line", t("err_disabled")));
        }
        var vals = settingsVals();
        var cred = (s && s.data && s.data.credential) || { hasKey: false };
        var providers = (s && s.data && s.data.providers) || [];
        // 总开关
        card.appendChild(setChipRow(t("setEnabled"), t("setEnabledD"), function (ctl) {
          var b = el("button", "mkt-btn" + (vals.market_enabled ? " on" : ""), vals.market_enabled ? "ON" : "OFF");
          b.onclick = function () {
            void doAction("settings.update", { values: { market_enabled: !vals.market_enabled } });
          };
          ctl.appendChild(b);
        }));
        // 芯片模式 + 品种
        card.appendChild(setChipRow(t("setChip"), t("chipEventsNote"), function (ctl) {
          var mode = vals.market_chip_mode || "fixed";
          [["fixed", t("chipFixed")], ["compact", t("chipCompact")], ["hidden", t("chipHidden")]].forEach(function (pair) {
            var b = el("button", "mkt-btn" + (mode === pair[0] ? " on" : ""), pair[1]);
            b.onclick = function () {
              void doAction("chip.set", { mode: pair[0], instrumentId: vals.market_chip_instrument || undefined });
            };
            ctl.appendChild(b);
          });
          var instr = el("input", "mkt-input mkt-input-sm");
          instr.value = vals.market_chip_instrument || "";
          instr.setAttribute("aria-label", t("chipInstr"));
          instr.onchange = function () {
            var v = String(instr.value || "").trim().slice(0, 128);
            if (!v) { showToast(t("pickInstr")); return; }
            void doAction("chip.set", { mode: mode, instrumentId: v });
          };
          ctl.appendChild(instr);
        }));
        // 涨跌色
        card.appendChild(setChipRow(t("setColor"), t("colorD"), function (ctl) {
          [["cn", t("colorCn")], ["intl", t("colorIntl")]].forEach(function (pair) {
            var b = el("button", "mkt-btn" + (S.colorMode === pair[0] ? " on" : ""), pair[1]);
            b.onclick = function () {
              void doAction("settings.update", { values: { market_color_mode: pair[0] } });
            };
            ctl.appendChild(b);
          });
        }));
        // 刷新间隔
        card.appendChild(setChipRow(t("setRefresh"), t("setRefreshD"), function (ctl) {
          var num = el("input", "mkt-input mkt-input-sm");
          num.setAttribute("type", "number");
          num.value = String(vals.market_refresh_base_seconds != null ? vals.market_refresh_base_seconds : 30);
          num.setAttribute("aria-label", t("setRefresh"));
          num.onchange = function () {
            var v = Math.max(30, Math.min(120, Math.round(Number(num.value) || 30)));
            void doAction("settings.update", { values: { market_refresh_base_seconds: v } });
          };
          ctl.appendChild(num);
        }));
        // 数据源（准入状态恒显；BLOCKED 的开关禁用并写原因）
        card.appendChild(setChipRow(t("setProviders"), null, function (ctl) {
          // 开关状态只认快照里的 providers（挂载层归一后的逐源 enabled）；设置快照的 values 不带 market_providers
          if (!providers.length) ctl.appendChild(el("span", "mkt-num", "—"));
          providers.forEach(function (p) {
            var wrap = el("span", "mkt-set-ctl");
            var label = SOURCE_NAMES[p.id] || p.id;
            var b = el("button", "mkt-btn" + (p.enabled ? " on" : ""), label + (p.enabled ? " · " + t("provOn") : ""));
            if (p.admission !== "APPROVED") {
              if (p.needsCredential === true) {   // 金十：生效准入随凭据——禁用原因照实说「未设置 Token」，别让人以为被拒绝准入
                disableWithReason(b, t("provNoToken"));
                wrap.appendChild(el("span", "mini-pill mkt-q-err", t("credUnset")));
              } else {
                disableWithReason(b, t("provBlocked"));
                wrap.appendChild(el("span", "mini-pill mkt-q-err", t("admissionBlocked")));
              }
            } else {
              b.onclick = function () {
                S.providerToggles[p.id] = !providerEnabled(providers, S.providerToggles, p.id);
                void doAction("settings.update", { values: { market_providers: providersValue(providers, S.providerToggles) } });
              };
              wrap.appendChild(el("span", "mini-pill mkt-q-ok", t("admissionApproved")));
            }
            wrap.appendChild(b);
            ctl.appendChild(wrap);
          });
        }));
        // 凭据（只写不读；只显示 已设置/未设置）
        card.appendChild(setChipRow(t("setCredential"), t("credSet") + ": " + (cred.hasKey ? "✓" : "—"), function (ctl) {
          var pw = el("input", "mkt-input mkt-input-sm");
          pw.setAttribute("type", "password");
          pw.placeholder = t("credPh");
          pw.value = S.credDraft;
          pw.setAttribute("aria-label", t("setCredential"));
          pw.oninput = function () { S.credDraft = pw.value || ""; syncSave(false); };
          ctl.appendChild(pw);
          var save = el("button", "mkt-btn", t("credSave"));
          // 保存按钮跟着输入走（规格 §4「输入 <8 或 >256 字符禁用」）。只在渲染时按草稿判一次是不够的：
          // 那样按钮永远停在「长度需在 8–256 字符」的初始禁用态，真人敲键盘也点不了（真机实证）。
          // withNote：渲染时给一次带原因的禁用（title + aria-describedby）；随输入只切换 disabled 与 title，
          // 不再追加说明（否则每敲一个字多一条）。
          var syncSave = function (withNote) {
            var n = S.credDraft.length;
            var ok = n >= 8 && n <= 256;
            if (ok) { save.disabled = false; save.title = ""; }
            else if (withNote) disableWithReason(save, t("credLen"));
            else { save.disabled = true; save.title = t("credLen"); }
          };
          syncSave(true);
          save.onclick = async function () {
            var tok = (S.credDraft || "").replace(/^\s+|\s+$/g, "");
            S.credDraft = "";
            await doAction("credential.set", { token: tok });
            pw.value = ""; syncSave(false);
          };
          ctl.appendChild(save);
          var clr = el("button", "mkt-btn", t("credClear"));
          clr.onclick = function () { void doAction("credential.clear", {}); };
          ctl.appendChild(clr);
        }));
        // 恢复默认（需要确认）
        card.appendChild(setChipRow(t("setReset"), null, function (ctl) {
          var chk = el("input");
          chk.setAttribute("type", "checkbox");
          chk.checked = S.confirmReset;
          chk.setAttribute("aria-label", t("resetConfirm"));
          chk.onchange = function () { S.confirmReset = !!chk.checked; render(); };
          var lbl = el("label", "mkt-check");
          lbl.appendChild(chk);
          lbl.appendChild(el("span", null, t("resetConfirm")));
          ctl.appendChild(lbl);
          var btn = el("button", "mkt-btn", t("setReset"));
          if (!S.confirmReset) disableWithReason(btn, t("resetNeedConfirm"));
          else btn.onclick = function () {
            void doAction("settings.reset", { confirm: true }).then(function (r) {
              if (r && r.ok) S.providerToggles = {};   // 重置后别把还没被快照追上的点击意图带回去
            });
          };
          ctl.appendChild(btn);
        }));
        // 清除缓存（勾选才带 confirm：连同保底数据）
        card.appendChild(setChipRow(t("setCache"), null, function (ctl) {
          var chk = el("input");
          chk.setAttribute("type", "checkbox");
          chk.checked = S.confirmCacheKeepGood;
          chk.setAttribute("aria-label", t("cacheKeepGood"));
          chk.onchange = function () { S.confirmCacheKeepGood = !!chk.checked; render(); };
          var lbl = el("label", "mkt-check");
          lbl.appendChild(chk);
          lbl.appendChild(el("span", null, t("cacheKeepGood")));
          ctl.appendChild(lbl);
          var btn = el("button", "mkt-btn", t("setCache"));
          btn.onclick = function () { void doAction("cache.clear", S.confirmCacheKeepGood ? { confirm: true } : {}); };
          ctl.appendChild(btn);
        }));
        root.appendChild(card);
      }

      /* ---------- 诊断页（次级；零样本如实显示未知，不冒充 0） ---------- */
      function renderDiagnostics(root) {
        var card = el("div", "card");
        card.appendChild(el("div", "card-h", t("diag")));
        var back = el("button", "mkt-btn", t("back"));
        back.onclick = function () { S.page = "main"; render(); void refresh(); };
        card.appendChild(back);
        var s = S.snaps.diagnostics;
        var err = snapError(s);
        if (err) card.appendChild(errorCard(err));
        var h = s && s.data && s.data.health ? s.data.health : null;
        if (!h) {
          card.appendChild(el("div", "empty", t("diagEmpty")));
          root.appendChild(card);
          return;
        }
        // 模块状态
        var mod = el("div", "mkt-set-row");
        mod.appendChild(el("span", "mkt-set-k", t("diagModule")));
        mod.appendChild(el("span", "mkt-num", (h.role || S.module && S.module.state || "unknown") + " · " + t("gen") + " " + (h.generation != null ? h.generation : "—")));
        card.appendChild(mod);
        // 数据源准入 + 熔断 + 预算
        var provs = Array.isArray(h.providers) ? h.providers : [];
        if (provs.length) {
          var pc = el("div", "mkt-set-row");
          pc.appendChild(el("span", "mkt-set-k", t("diagProviders")));
          var box = el("div", null);
          provs.forEach(function (p) {
            var r = el("div", "row");
            var l = el("div", "row-l");
            l.appendChild(el("span", "row-t", SOURCE_NAMES[p.id] || p.id));
            var admitted = p.admission === "APPROVED";
            l.appendChild(el("span", "mini-pill " + (admitted ? "mkt-q-ok" : "mkt-q-err"),
              admitted ? t("admissionApproved") : t("admissionBlocked")));
            r.appendChild(l);
            var cinfo = p.circuit || {};
            var binfo = p.budget || {};
            r.appendChild(el("span", "mkt-num",
              t("circuit") + " " + (cinfo.state === "open" ? t("open") : cinfo.state === "half_open" ? t("halfOpen") : t("closed")) +
              " · " + t("budget") + " " + (binfo.used != null ? binfo.used : "—") + "/" + (binfo.limit != null ? binfo.limit : "—")));
            var probe = el("button", "mkt-btn", t("probeBtn"));
            if (!admitted) disableWithReason(probe, t("probeBlocked"));
            else probe.onclick = async function () {
              probe.disabled = true;
              var res = await doAction("probe", { providerId: p.id, capability: "quote.latest" });
              showToast(res && res.ok ? t("probeOk") : ((res && res.error && errText(res.error)) || t("probeFail")));
            };
            r.appendChild(probe);
            box.appendChild(r);
          });
          pc.appendChild(box);
          card.appendChild(pc);
        }
        // 计数
        var cnt = h.counters || {};
        var cRow = el("div", "mkt-set-row");
        cRow.appendChild(el("span", "mkt-set-k", t("diagCounters")));
        cRow.appendChild(el("span", "mkt-num",
          "queries " + (cnt.queries != null ? cnt.queries : "—") +
          " · upstream " + (cnt.upstreamRequests != null ? cnt.upstreamRequests : "—") +
          " · cache " + (cnt.cacheHits != null ? cnt.cacheHits : "—") +
          " · fail " + (cnt.failures != null ? cnt.failures : "—")));
        card.appendChild(cRow);
        // 延迟：零样本 = null → 「未知（暂无样本）」，绝不显示 0（数据契约 §3）
        var lat = h.latency || {};
        var lRow = el("div", "mkt-set-row");
        lRow.appendChild(el("span", "mkt-set-k", t("diagLatency")));
        lRow.appendChild(el("span", "mkt-num",
          t("p50") + " " + (lat.p50Ms == null ? t("noSample") : fmtNum(lat.p50Ms, 0) + "ms") +
          " · " + t("p95") + " " + (lat.p95Ms == null ? t("noSample") : fmtNum(lat.p95Ms, 0) + "ms")));
        card.appendChild(lRow);
        // 备注
        var notes = (s && s.data && s.data.notes) || [];
        notes.forEach(function (n) { card.appendChild(el("div", "mkt-note-line", String(n))); });
        card.appendChild(el("div", "mkt-note-line", t("marketUnknown")));
        root.appendChild(card);
      }

      /* ---------- 主渲染 ---------- */
      function render() {
        cacheSeed(S.page === "main" ? S.active : S.page);   // v680：无真快照先绘会话缓存（有则空操作）
        var notes = $("mktNotes"); clear(notes);
        var content = $("mktContent"); clear(content);
        var zh = isZh(S.locale);
        var title = $("mktTitle");
        clear(title); title.appendChild(document.createTextNode(t("title")));
        var rBtn = $("mktRefresh"), sBtn = $("mktSettings"), dBtn = $("mktDiag");
        rBtn.textContent = ""; rBtn.appendChild(document.createTextNode(t("refresh")));
        sBtn.textContent = ""; sBtn.appendChild(document.createTextNode(t("settings")));
        dBtn.textContent = ""; dBtn.appendChild(document.createTextNode(t("diag")));
        document.querySelectorAll(".mkt-tab").forEach(function (b) {
          var name = b.getAttribute("data-tab");
          var on = S.page === "main" && S.active === name;
          b.classList.toggle("on", on);
          b.setAttribute("aria-selected", on ? "true" : "false");
          b.tabIndex = on ? 0 : -1;
          clear(b); b.appendChild(document.createTextNode(t("tab_" + name)));
        });
        setStatus();
        if (S.page === "settings") renderSettings(content);
        else if (S.page === "diagnostics") renderDiagnostics(content);
        else renderSection(content, S.active);
      }

      /* ---------- 导航（Tab + 键盘） ---------- */
      function activateSection(name) {
        if (SECTIONS.indexOf(name) < 0) return;
        S.page = "main";
        S.active = name;
        render();
        void refresh();
      }
      function bindTabs() {
        var tabs = Array.prototype.slice.call(document.querySelectorAll(".mkt-tab"));
        tabs.forEach(function (b, i) {
          b.addEventListener("click", function () { activateSection(b.getAttribute("data-tab")); });
          b.addEventListener("keydown", function (ev) {
            var k = ev.key;
            var dir = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0;
            var next = null;
            if (dir) next = (i + dir + tabs.length) % tabs.length;
            else if (k === "Home") next = 0;
            else if (k === "End") next = tabs.length - 1;
            if (next === null) return;
            if (ev.preventDefault) ev.preventDefault();
            activateSection(tabs[next].getAttribute("data-tab"));
            tabs[next].focus();
          });
        });
      }

      /* ---------- 页头按钮 ---------- */
      function bindHeader() {
        $("mktRefresh").onclick = async function () {
          if (S.module && S.module.enabled === false) { showToast(t("refreshDisabled")); return; }
          if (S.sources && S.sources.approved === 0) { showToast(t("refreshDisabledNoSrc")); return; }
          await doAction("refresh", { scope: currentSection() === "quotes" ? "quote" : "watchlist", instrumentId: currentSection() === "quotes" ? S.quotesInstrument : undefined });
        };
        $("mktSettings").onclick = function () { S.page = "settings"; render(); void refresh(); };
        $("mktDiag").onclick = function () { S.page = "diagnostics"; render(); void refresh(); };
      }

      /* ---------- 启动 ---------- */
      function applyTheme(ctx) {
        if (ctx && ctx.theme) document.documentElement.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
        if (ctx && ctx.locale && !S.locale) S.locale = ctx.locale;
      }
      bindTabs();
      bindHeader();
      cacheSeed(S.page === "main" ? S.active : S.page);   // v680：桥握手前先绘会话缓存，秒开不等握手
      render();
      window.zcode.ready().then(function () {
        applyTheme(window.zcode.hostContext);
        window.zcode.subscribe(function (ctx) { applyTheme(ctx); render(); });
        window.zcode.onResourceUpdated(function (uri) {
          if (!uri || uri === STATE_URI) void refresh(); // 单飞：在途时合并为一次（refresh 内部处理）
        });
        if (window.zcode.subscribeResource) void window.zcode.subscribeResource(STATE_URI);
        void refresh();
      });
    })();
  </script>
</body>
</html>
