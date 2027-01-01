/* src/overlay/05-resmon-tooltip.js —— 资源中心七 Tab Tooltip：壳与定位、Tab 状态机、七 Tab 渲染、趋势图与交互保活 */
  /* ---------- 资源中心 Tooltip（进程级窗口单例）。
   * 悬停打开由顶栏模块负责（它调 zuRcTipShow）；本模块负责：进入浮层保活、离开约 260ms 关
   * （pin 时不关）、点击外部/Esc/销毁关闭、键盘可达、数据刷新保留 Tab / 趋势选择 / 筛选 /
   * 排序 / 展开 / 焦点与滚动（签名幂等：内容签名不变不重建；焦点在 tip 内冻结重建）。
   * 顶层只声明 var 与 function；跨模块调用一律发生在函数体内并带 typeof 守卫（并行分片可能缺席）。 */
  var ZU_RC_TIP = null;            /* body 级单例壳（惰性创建；移动远控页永不创建） */
  var ZU_RC_TIP_OPEN = false;
  var ZU_RC_TIP_PIN = false;       /* 固定查看：hover 离开不关、外点仍关 */
  var ZU_RC_TIP_HOVER = false;     /* 本次打开来自悬停（非固定）：zuRcTipHide 走 260ms 宽限 */
  var ZU_RC_TIP_ANCHOR = null;
  var ZU_RC_TIP_TAB = "overview";
  var ZU_RC_TIP_METRIC = "";       /* 焦点指标（总览行高亮） */
  var ZU_RC_TIP_PERIOD = 5;        /* 趋势窗口：1 / 5 / 15 分钟 */
  var ZU_RC_TIP_TREND = "cpu";     /* 趋势指标选择 */
  var ZU_RC_TIP_FILTER = "all";    /* 诊断场景筛选 */
  var ZU_RC_TIP_EVTKEY = "";       /* 展开的事件（k@t 稳定键，刷新不丢） */
  var ZU_RC_TIP_DIAG_SNAP = null;  /* 诊断列表浏览冻结快照（数组；非空时列表固定在该快照上，后台新事件不顶移视图） */
  var ZU_RC_TIP_DIAG_SNAP_TOTAL = 0; /* 冻结时刻的累计事件总数（events.length + dropped），跨 200 条环溢出计数仍准确 */
  var ZU_RC_TIP_DIAG_LAST = null;  /* 最近一次实际渲染进诊断 DOM 的事件列表（仅在 innerHTML 落地后提交，滚动/展开瞬间锁它） */
  var ZU_RC_TIP_DIAG_LAST_TOTAL = 0;
  var ZU_RC_TIP_DIAG_STAGE = null; /* 待提交的诊断快照（render 未中止且写入 DOM 后才提交给 LAST，防 focusField 中止导致 LAST 领先 DOM） */
  var ZU_RC_TIP_DIAG_STAGE_TOTAL = 0;
  var ZU_RC_TIP_DIAG_MANUAL = false; /* 用户手动点击暂停（滚回顶部不自动解冻，须点恢复/查看最新） */
  var ZU_RC_TIP_DIAG_SCROLL_PIN = false; /* 用户已向下滚动诊断列表（scrollTop > ZU_RC_DIAG_SCROLL_PX） */
  var ZU_RC_TIP_DIAG_PRESS_AT = 0; /* 诊断列表体 pointerdown 时间戳（防按压/点击瞬间被 1s 心跳重建吞掉） */
  var ZU_RC_DIAG_SCROLL_PX = 4;    /* 诊断列表偏离顶部的判定阈值（px） */
  var ZU_RC_TIP_GRPKEY = "";       /* v728 展开的合并行键（g:<最老成员事件键>）；非空 = 合并行展开，列表随之冻结 */
  var ZU_RC_TIP_DIAG_ROWS = 40;    /* v728 诊断时间线默认渲染的最近显示单元数（单条或合并行各计 1）；环容量 200 条全渲染时重建成本随条数无界增长 */
  var ZU_RC_TIP_DIAG_MORE = 0;     /* v728「显示更早」已追加的显示单元数（每点一次加一批；恢复实时 / 切筛选 / 重新打开归零） */
  var ZU_RC_TIP_DIAG_BG_AT = 0;    /* v728 诊断页最近一次后台整卡重建的时刻（后台刷新合并的计时基点；打开时归零 = 首次后台刷新立即） */
  var ZU_RC_TIP_DIAG_BG_T = 0;     /* v728 被合并的诊断页后台刷新：尾沿定时器句柄（关闭 / dispose 即清） */
  var ZU_RC_TIP_DIAG_BG_IV = 1000; /* v728 诊断页后台整卡重建的最小间隔 = 既有 1s 年龄心跳周期（用户动作不受限） */
  var ZU_RC_TIP_SORT = "cpu";      /* 进程明细排序：cpu / memory / type */
  var ZU_RC_TIP_CLOSE_T = 0;       /* 关闭排程句柄 */
  var ZU_RC_TIP_WIRED = false;     /* document 级监听与 store 订阅是否已挂 */
  var ZU_RC_TIP_SUB = false;       /* store 订阅在挂（与 ZU_RC_TIP_WIRED 配对，防跨代际重复订阅） */
  var ZU_RC_TIP_AGE_T = 0;         /* 停留期间年龄走动的 1s 心跳（仅打开期间存在；dispose/关闭即清） */
  var ZU_RC_TIP_PRESS = 0;         /* 指针在 tip 内按下的时刻（ms；0＝没在按）：按下到松开之间后台刷新不重建（v502） */
  var ZU_RC_TIP_DEFER = false;     /* 按下期间被压下的后台刷新：松开后的下一拍补上 */
  var ZU_RC_TIP_REL_T = 0;         /* 松开后补刷新的 setTimeout 句柄（关闭 / dispose 即清） */
  var ZU_RC_TIP_STYLE = ".zu-rc-tip{display:none;flex-direction:column;box-sizing:border-box;width:450px;max-width:calc(100vw - 16px);max-height:calc(100vh - 54px);padding:0;overflow:hidden;white-space:normal;line-height:1.5;-webkit-app-region:no-drag}" +
    ".zu-rc-tip .zu-rc-ico{width:14px;height:14px;flex:none}" +   /* 基础尺寸兜底：SVG 只有 viewBox 没有宽高，漏配上下文规则的图标会被撑满整行（v501 插件页实报） */
    ".zu-rc-tip .zu-rc-rowic{display:flex;align-items:center;gap:5px;min-width:0}" +
    ".zu-rc-tip .zu-rc-head{display:flex;align-items:center;gap:7px;padding:12px 13px 9px;border-bottom:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.14)));flex:none}" +
    ".zu-rc-tip .zu-rc-head .zu-rc-ico{width:15px;height:15px;flex:none}" +
    ".zu-rc-title{font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-rc-status{display:inline-flex;align-items:center;gap:4px;font-size:calc(var(--ui-font-size,14px) - 4px);flex:none}" +
    ".zu-rc-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}" +
    ".zu-rc-ib{display:inline-grid;place-items:center;width:26px;height:26px;border:0;background:transparent;border-radius:5px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));cursor:pointer;flex:none;padding:0}" +
    ".zu-rc-ib:hover{background:var(--color-surface-hover,rgba(255,255,255,.08));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
    ".zu-rc-ib .zu-rc-ico{width:14px;height:14px}" +
    ".zu-rc-tabs{display:flex;align-items:center;gap:2px;padding:8px 10px 0;flex:none;flex-wrap:wrap}" +
    ".zu-rc-tab{flex:1;min-width:max-content;white-space:nowrap;border:0;background:transparent;border-radius:5px;padding:5px 7px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 3px);cursor:pointer;font-family:inherit}" +   /* v852：min-width 由 0 改 max-content——七个页签在英文下（Performance／Theme）压字重叠，现在放不下就靠 .zu-rc-tabs 的 flex-wrap 换行 */
    ".zu-rc-tab:hover{background:var(--color-surface-hover,rgba(255,255,255,.08))}" +
    ".zu-rc-tab[aria-selected=\"true\"]{background:var(--color-surface-hover,rgba(255,255,255,.1));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-weight:600}" +
    ".zu-rc-body{padding:12px 13px;overflow-y:auto;overflow-x:hidden;min-height:0;scrollbar-width:thin;scrollbar-color:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14))) transparent;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
    ".zu-rc-foot{border-top:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.14)));padding:8px 13px;display:flex;align-items:center;gap:6px;flex:none;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 4px)}" +
    ".zu-rc-foot button{margin-left:auto;border:0;background:transparent;color:#82aaff;font-size:calc(var(--ui-font-size,14px) - 3px);cursor:pointer;display:inline-flex;align-items:center;gap:3px;padding:2px 4px;font-family:inherit}" +
    ".zu-rc-foot button .zu-rc-ico{width:11px;height:11px}" +
    ".zu-rc-sec{font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:600;margin:13px 0 7px;display:flex;gap:6px;align-items:center;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
    ".zu-rc-body>.zu-rc-sec:first-child{margin-top:0}" +
    ".zu-rc-sec .zu-rc-seg{margin-left:auto}" +
    ".zu-rc-statgrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}" +
    ".zu-rc-stat{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));background:var(--zu-ui-c-surface,var(--color-card,#222));border-radius:7px;padding:9px;min-width:0}" +
    ".zu-rc-stat .k{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 4px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-rc-stat .v{font-size:calc(var(--ui-font-size,14px) + 6px);font-weight:600;line-height:1.3;margin-top:3px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-rc-tip .zu-rc-statwrap .v{white-space:normal;overflow-wrap:anywhere;line-height:1.15}" +   /* v852：值区可换行的卡（主题页签档位卡的英文档位名放不下一行） */
    ".zu-rc-stat .s{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#8b8b8b));font-size:calc(var(--ui-font-size,14px) - 4px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-rc-track{height:2px;background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:2px;overflow:hidden;margin-top:6px;max-width:none}" +
    ".zu-rc-track i{display:block;height:100%;border-radius:2px;background:currentColor}" +
    ".zu-rc-kv{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
    ".zu-rc-kv>b{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));text-align:right;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-rc-tbl{border-collapse:collapse;width:100%;font-size:calc(var(--ui-font-size,14px) - 3px);table-layout:fixed}" +
    ".zu-rc-tbl th{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#8b8b8b));font-weight:400;text-align:left;background:var(--zu-ui-c-surface,var(--color-card,#222));padding:6px 7px;font-size:calc(var(--ui-font-size,14px) - 4px)}" +
    ".zu-rc-tbl td{padding:7px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));overflow-wrap:anywhere;font-variant-numeric:tabular-nums}" +
    ".zu-rc-tbl th:not(:first-child),.zu-rc-tbl td:not(:first-child){text-align:right}" +
    ".zu-rc-tbl tr:last-child td{border-bottom:0}" +
    ".zu-rc-compare{border-collapse:collapse;width:100%;table-layout:fixed;font-size:calc(var(--ui-font-size,14px) - 3px)}" +
    ".zu-rc-compare th{font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#8b8b8b));font-size:calc(var(--ui-font-size,14px) - 4px);text-align:right;padding:5px 3px 7px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)))}" +
    ".zu-rc-compare th:first-child,.zu-rc-compare td:first-child{text-align:left;width:27%}" +
    ".zu-rc-compare td{padding:7px 3px;text-align:right;border-bottom:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.08)));vertical-align:middle;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}" +
    ".zu-rc-compare tr:last-child td{border-bottom:0}" +
    ".zu-rc-compare .zu-rc-rowic{display:flex;align-items:center;gap:5px;min-width:0}" +
    ".zu-rc-compare .zu-rc-rowic .zu-rc-ico{width:12px;height:12px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));flex:none}" +
    ".zu-rc-sub{display:block;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#8b8b8b));font-size:calc(var(--ui-font-size,14px) - 5px);line-height:1.3;font-weight:400}" +
    ".zu-rc-note{font-size:calc(var(--ui-font-size,14px) - 4px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#8b8b8b));margin-top:6px;line-height:1.5}" +
    ".zu-rc-info{background:var(--zu-ui-c-surface,var(--color-card,#222));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));padding:8px 10px;border-radius:6px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));display:flex;align-items:flex-start;gap:7px;line-height:1.55}" +
    ".zu-rc-info .zu-rc-ico{width:13px;height:13px;margin-top:2px;flex:none}" +
    ".zu-rc-info.warn{border-color:rgba(229,185,78,.4);color:#e5b94e}" +
    ".zu-rc-trend{border-top:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.08)));padding-top:10px;margin-top:10px}" +
    ".zu-rc-chart{width:100%;height:auto;display:block;overflow:visible}" +
    ".zu-rc-chart text{fill:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#8b8b8b));font-size:9px;font-family:inherit}" +
    ".zu-rc-chart .zu-rc-gl{stroke:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));stroke-dasharray:3 4}" +
    ".zu-rc-chart .zu-rc-pt:hover{r:4}" +
    ".zu-rc-seg{display:inline-flex;align-items:center;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));padding:2px;border-radius:6px;gap:2px;max-width:100%}" +
    ".zu-rc-seg button{padding:4px 6px;border-radius:4px;border:0;background:transparent;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 4px);white-space:nowrap;cursor:pointer;font-family:inherit}" +
    ".zu-rc-seg button:hover{background:var(--color-surface-hover,rgba(255,255,255,.08))}" +
    ".zu-rc-seg button[aria-pressed=\"true\"]{background:var(--color-surface-hover,rgba(255,255,255,.1));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
    ".zu-rc-sel{background:var(--zu-ui-c-surface,var(--color-card,#222));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:5px;padding:4px 7px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));min-width:0;max-width:100%;font-family:inherit}" +
    ".zu-rc-tag{font-size:calc(var(--ui-font-size,14px) - 4px);padding:2px 5px;border-radius:4px;background:var(--zu-ui-c-surface,var(--color-card,#222));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));white-space:nowrap;flex:none}" +
    ".zu-rc-pill{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:5px;padding:2px 6px;font-size:calc(var(--ui-font-size,14px) - 4px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));white-space:nowrap;flex:none}" +
    ".zu-rc-hl{background:var(--color-surface-hover,rgba(255,255,255,.07))}" +
    ".zu-rc-ev{width:100%;display:flex;align-items:center;gap:8px;padding:8px 5px;border:0;border-bottom:1px solid var(--color-popover-border,var(--color-border,rgba(255,255,255,.08)));background:transparent;color:inherit;text-align:left;cursor:pointer;font-size:inherit;font-family:inherit}" +
    ".zu-rc-ev:hover{background:var(--color-surface-hover,rgba(255,255,255,.06))}" +
    ".zu-rc-ev .zu-rc-ico{width:13px;height:13px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));flex:none}" +
    ".zu-rc-ev .zu-rc-evn{font-size:calc(var(--ui-font-size,14px) - 2px)}" +
    ".zu-rc-ev .zu-rc-emeta{display:block;font-size:calc(var(--ui-font-size,14px) - 4px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#8b8b8b))}" +
    ".zu-rc-ev .zu-rc-evv{margin-left:auto;font-variant-numeric:tabular-nums;white-space:nowrap;font-size:calc(var(--ui-font-size,14px) - 3px)}" +
    ".zu-rc-evd{padding:8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;margin:4px 0 8px;background:var(--zu-ui-c-surface,var(--color-card,#222));font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));line-height:1.55}" +
    ".zu-rc-body.zu-rc-body-diag{padding-top:0}" +
    ".zu-rc-diag-head{position:sticky;top:-1px;z-index:2;margin:0 -13px 6px;padding:13px 13px 7px;background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)))}" +
    ".zu-rc-diag-head .zu-rc-sec{margin:0;flex-wrap:nowrap}" +
    ".zu-rc-diag-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".zu-rc-diag-btn{display:inline-flex;align-items:center;gap:3px;white-space:nowrap;flex:none;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));background:transparent;border-radius:5px;padding:3px 7px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 3px);font-weight:500;cursor:pointer;font-family:inherit}" +
    ".zu-rc-diag-btn:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
    ".zu-rc-diag-btn[aria-pressed=\"true\"]{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.1)));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,rgba(255,255,255,.24)))}" +
    ".zu-rc-diag-bar{display:flex;align-items:center;gap:6px;min-height:calc(var(--ui-font-size,14px) + 10px);margin-top:5px}" +
    ".zu-rc-diag-bar .zu-rc-note{margin:0;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".zu-rc-diag-bar .zu-rc-rb{flex:none;padding:1px 7px}" +
    ".zu-rc-diag-bar .zu-rc-rb[hidden]{display:none}" +
    ".zu-rc-diag-bar .zu-rc-rb .zu-rc-ico{width:11px;height:11px}" +
    ".zu-rc-diag-btn:focus-visible,.zu-rc-diag-bar .zu-rc-rb:focus-visible,.zu-rc-ev:focus-visible{outline:1.5px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:1px}" +
    ".zu-rc-rb{display:inline-flex;align-items:center;gap:3px;white-space:nowrap;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));background:transparent;border-radius:5px;padding:2px 7px;color:#82aaff;font-size:calc(var(--ui-font-size,14px) - 4px);cursor:pointer;font-family:inherit}" +
    ".zu-rc-green{color:#40bd83}.zu-rc-yellow{color:#e5b94e}.zu-rc-red{color:#ed6666}" +
    ".zu-rc-blue{color:#82aaff}.zu-rc-purple{color:#c0a2ed}.zu-rc-dim{color:#8b8b8b}.zu-rc-muted{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#e2e2e2))}" +
    ".zu-rc-tip[data-zusage-light] .zu-rc-green{color:#087a4c}.zu-rc-tip[data-zusage-light] .zu-rc-yellow{color:#916400}" +
    ".zu-rc-tip[data-zusage-light] .zu-rc-red{color:#bd3538}.zu-rc-tip[data-zusage-light] .zu-rc-blue{color:#315fb9}" +
    ".zu-rc-tip[data-zusage-light] .zu-rc-purple{color:#7c4ab1}" +
    ".zu-rc-tip[data-zusage-light] .zu-rc-info.warn{border-color:rgba(145,100,0,.4);color:#916400}" +
    ".zu-rc-tip[data-zusage-light] .zu-rc-foot button,.zu-rc-tip[data-zusage-light] .zu-rc-rb{color:#315fb9}" +
    ".zu-rc-tip .zu-rc-evgm{margin:0 0 3px 14px;border-left:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)))}" +
    ".zu-rc-tip .zu-rc-evm{padding-top:6px;padding-bottom:6px}" +
    ".zu-rc-tip .zu-rc-diag-morebar{justify-content:center;margin:2px 0 6px}" +
    "@media (max-width:479px){" +
    ".zu-rc-tip .zu-rc-compare{display:block}" +
    ".zu-rc-tip .zu-rc-compare thead{display:none}" +
    ".zu-rc-tip .zu-rc-compare tbody{display:grid;gap:6px}" +
    ".zu-rc-tip .zu-rc-compare tr{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;padding:5px}" +
    ".zu-rc-tip .zu-rc-compare td:first-child{grid-column:1/-1;width:auto}" +
    ".zu-rc-tip .zu-rc-compare td{display:block;text-align:left;border-bottom:0}" +
    ".zu-rc-tip .zu-rc-compare td:not(:first-child):before{content:attr(data-label);display:block;font-size:calc(var(--ui-font-size,14px) - 5px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#8b8b8b))}}";

  /* ---------- 守卫与小工具 ---------- */
  function zuRcTipMobile() {
    try { return typeof window !== "undefined" && window.__zusageMobileMode === true; } catch (e) { return false; }
  }
  function zuRcTipMasterOn() { return zuRcMasterOn(); }   /* 资源中心总开关 cfg.enabled；与状态条「系统状态」格的开关无关 */
  function zuRcTipClock(t) {
    var d = new Date(t), p2 = function (n) { return (n < 10 ? "0" : "") + n; };
    return p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds());
  }
  function zuRcTipAge(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec >= 3600) return Math.floor(sec / 3600) + "h " + Math.floor(sec % 3600 / 60) + "m";
    if (sec >= 60) return Math.floor(sec / 60) + "m " + (sec % 60) + "s";
    return sec + "s";
  }
  /* 短原因：总览窄格子行空间有限才压缩（short=true）；详情 Tab kv 行给完整原因 */
  function zuRcTipShortReason(view, short) {
    if (!view || !view.reason) return "";
    if (view.reason === "shared-process") return L("共享进程", "shared process");
    if (view.reason === "disabled" || view.reason === "observe-off" || view.reason === "observation-off") return view.reasonText || "";
    var t = view.reasonText || "";
    if (!short || t.length <= 14) return t;
    return t.slice(0, 13) + "…";
  }
  /* noGate：绕过顶部展示门（cfg.metrics 是顶栏展示开关，Tooltip 是详情面，§D「顶部展示门；详情有需求才采集」）。
   * 仅 performance 帧视图使用：帧 P95 由本地观测发布（采集门是 cfg.observe，store 仍强制），总觞性能区无条件呈现。 */
  function zuRcTipView(id, scope, noGate) {
    try {
      var cfg = zuRcCfg(), k, c2, m;
      if (noGate && cfg && cfg.metrics && !cfg.metrics[id]) {
        c2 = {};
        for (k in cfg) if (Object.prototype.hasOwnProperty.call(cfg, k)) c2[k] = cfg[k];
        m = {};
        for (k in cfg.metrics) if (Object.prototype.hasOwnProperty.call(cfg.metrics, k)) m[k] = cfg.metrics[k];
        m[id] = true;
        c2.metrics = m;
        cfg = c2;
      }
      return zuRcStoreView(id, scope, { cfg: cfg, now: Date.now(), projectPath: zuRcTipProject(), density: "full" });
    } catch (e) {
      return { id: id, scope: scope, state: "unknown", text: "—", full: "—", sub: null, cls: "dim", sev: "normal",
        pct: null, est: false, partial: false, stale: false, ageSec: null, reason: null, reasonText: null, title: "" };
    }
  }
  function zuRcTipProject() {
    try { if (typeof zuRcActiveProjectPath === "function") return zuRcActiveProjectPath() || ""; } catch (e) { }
    return "";
  }
  function zuRcTipScopes() {
    var cfg = zuRcCfg(), out = [], i;
    for (i = 0; i < ZU_RC_SCOPES.length; i++) {
      if (cfg.enabledScopes.indexOf(ZU_RC_SCOPES[i].id) >= 0) out.push(ZU_RC_SCOPES[i]);
    }
    return out.length ? out : [ZU_RC_SCOPES[0]];
  }
  /* 帧指标取值：帧 P95 属当前宿主窗口，Electron 与系统范围同源，只显示一次（应用优先，系统兜底） */
  function zuRcTipFrameView() {
    var sc = zuRcTipScopes(), i;
    for (i = 0; i < sc.length; i++) if (sc[i].id === "electron") return zuRcTipView("performance", "electron", true);
    for (i = 0; i < sc.length; i++) if (sc[i].id === "system") return zuRcTipView("performance", "system", true);
    return null;
  }
  function zuRcTipPerfSnap() {
    try { return typeof zuRcStorePerf === "function" ? zuRcStorePerf() : null; } catch (e) { return null; }
  }
  function zuRcTipPatchStatus() {
    try { return typeof zuPatchStatus === "function" ? zuPatchStatus() || [] : []; } catch (e) { return []; }
  }
  function zuRcTipConflict() {
    try { return typeof zuPatchConflict === "function" ? zuPatchConflict() : null; } catch (e) { return null; }
  }

  /* ---------- 头部状态：采集中 / 数据过期 / 部分可用 / 冲突暂停 / 观测暂停 / 正常（未知） ---------- */
  function zuRcTipStatus() {
    var cfg = zuRcCfg(), conflict = zuRcTipConflict();
    if (conflict) return { w: L("冲突暂停", "Paused (conflict)"), c: "zu-rc-yellow" };
    var sc = zuRcTipScopes(), ids = ["cpu", "memory", "storage", "network"], i, j, v;
    var n = 0, unknown = 0, stale = 0, bad = 0;
    for (i = 0; i < ids.length; i++) {
      if (!cfg.metrics[ids[i]]) continue;
      for (j = 0; j < sc.length; j++) {
        v = zuRcTipView(ids[i], sc[j].id);
        if (v.state === "notApplicable" || v.state === "disabled") continue;
        n++;
        if (v.state === "unknown" || v.state === "loading") unknown++;
        else if (v.state === "stale") stale++;
        else if (v.state === "unavailable" || v.state === "error" || v.partial) bad++;
      }
    }
    if (n && unknown === n) return { w: L("采集中", "Sampling"), c: "zu-rc-dim" };
    if (n && unknown === 0 && bad === n) return { w: L("未知", "Unknown"), c: "zu-rc-dim" };
    if (stale) return { w: L("数据过期", "Data stale"), c: "zu-rc-yellow" };
    if (bad) return { w: L("部分可用", "Partial"), c: "zu-rc-yellow" };
    if (!cfg.observe) return { w: L("观测暂停", "Observation paused"), c: "zu-rc-dim" };
    return { w: L("实时", "Live"), c: "zu-rc-green" };
  }
  /* 底部质量词：实测 / 部分覆盖 / 含估算 / 数据过期（颜色不替代文本，色随词走） */
  function zuRcTipQuality() {
    var sc = zuRcTipScopes(), ids = ["cpu", "memory", "storage", "network", "diskIo", "gpu", "temperature", "battery", "processes", "uptime"], i, j, v;
    var est = false, partial = false, ok = false;
    for (i = 0; i < ids.length; i++) {
      if (!zuRcCfg().metrics[ids[i]]) continue;
      for (j = 0; j < sc.length; j++) {
        v = zuRcTipView(ids[i], sc[j].id);
        if (v.state === "ok") { ok = true; if (v.est) est = true; if (v.partial) partial = true; }
      }
    }
    if (est) return L("含估算值", "has estimates");
    if (partial) return L("部分覆盖", "partial coverage");
    if (ok) return L("实测快照", "measured");
    return L("等待样本", "awaiting samples");
  }
  function zuRcTipLastAge() {
    var g = null, i, j, sc = zuRcTipScopes(), ids = ["cpu", "memory", "storage", "network", "diskIo", "gpu", "temperature", "battery", "processes", "uptime", "performance"], s;
    for (i = 0; i < ids.length; i++) for (j = 0; j < sc.length; j++) {
      s = zuRcStoreSample(ids[i], sc[j].id);
      if (s && typeof s.sampledAt === "number" && (g === null || s.sampledAt > g)) g = s.sampledAt;
    }
    var frame = zuRcStoreV1Frame();
    if (frame && typeof frame.ts === "number" && (g === null || frame.ts > g)) g = frame.ts;
    return g === null ? null : Math.max(0, Math.round((Date.now() - g) / 1000));
  }

  /* ---------- HTML 小件 ---------- */
  function zuRcTipSec(t, extra) { return '<div class="zu-rc-sec">' + t + '<span style="flex:1;min-width:0"></span>' + (extra || "") + "</div>"; }
  function zuRcTipKv(k, v, cls) { return '<div class="zu-rc-kv"><span>' + k + '</span><b class="' + (cls || "") + '">' + v + "</b></div>"; }
  /* cardCls（v852）：加在卡片容器上的类——主题页签的档位卡用它放开换行：英文档位名「no near snow」比卡内宽（约 112px）长，
   * 值区是 nowrap＋省略号，不放开会截成「no near sn…」；其余卡保持单行省略 */
  function zuRcTipStat(k, val, sub, cls, pct, cardCls) {
    return '<div class="zu-rc-stat' + (cardCls ? " " + cardCls : "") + '"><div class="k">' + k + '</div><div class="v ' + (cls || "") + '">' + val + '</div>' +
      (sub ? '<div class="s">' + sub + "</div>" : "") +
      (typeof pct === "number" ? '<div class="zu-rc-track ' + (cls || "") + '"><i style="width:' + Math.min(100, Math.max(0, pct)) + '%"></i></div>' : "") +
      "</div>";
  }
  function zuRcTipInfo(s, warn) {
    return '<div class="zu-rc-info' + (warn ? " warn" : "") + '">' + zuRcIcon(warn ? "warning" : "info") + "<span>" + s + "</span></div>";
  }
  /* 表格小件：调用方传原文（headers 未转义），小件内统一转义（单向约定，防双重转义） */
  function zuRcTipTbl(headers, rows) {
    return '<table class="zu-rc-tbl"><thead><tr>' + headers.map(function (h) { return "<th>" + zuRcEsc(h) + "</th>"; }).join("") + "</tr></thead><tbody>" +
      rows.map(function (r) { return "<tr>" + r.map(function (c, i) { return '<td' + (i ? ' data-label="' + zuRcEsc(headers[i]) + '"' : "") + ">" + c + "</td>"; }).join("") + "</tr>"; }).join("") +
      "</tbody></table>";
  }
  function zuRcTipRetry(reasonText) {
    return ' <button type="button" class="zu-rc-rb" data-zu-rc-retry title="' + zuRcEsc(reasonText || L("重新采样", "Resample")) + '">' +
      zuRcIcon("refresh", "zu-rc-ico") + L(" 重试", " Retry") + "</button>";
  }
  /* 视图值渲染：`—`+原因 / 不适用 / ≈（视图已带）/ partial 标注 / 过期灰显 / 错误短原因+重试 */
  function zuRcTipVal(view, opts) {
    opts = opts || {};
    var main = '<span class="' + (view.cls ? "zu-rc-" + view.cls : "") + '">' + zuRcEsc(view.full || view.text) + "</span>";
    var subs = [];
    if (view.sub) subs.push(zuRcEsc(view.sub));
    if (view.state === "notApplicable") return '<span class="zu-rc-dim">' + zuRcEsc(view.text) + "</span>";
    if (view.state === "unknown" || view.state === "loading") subs.push(zuRcEsc(view.reasonText || L("采集中…", "sampling…")));
    if (view.state === "unavailable" || view.state === "error") {
      subs.push(zuRcEsc(zuRcTipShortReason(view, opts.short) || view.reasonText || ""));
      if (view.state === "error" && !opts.noRetry) return main + '<span class="zu-rc-sub">' + subs.join(" · ") + zuRcTipRetry(view.reasonText) + "</span>";
    }
    if (view.partial && !view.sub && view.state === "ok") subs.push(zuRcEsc(L("部分覆盖", "partial")));
    if (view.stale && typeof view.ageSec === "number") subs.push(zuRcEsc(L("过期 " + zuRcTipAge(view.ageSec) + " 前", "stale " + zuRcTipAge(view.ageSec))));
    var html = main;
    if (subs.length) html += '<span class="zu-rc-sub">' + subs.join(" · ") + "</span>";
    return html;
  }

  /* ---------- 趋势图（SVG，zu-rc 前缀；只有同单位同口径才同轴） ---------- */
  function zuRcTipUnitOf(id, scope) {
    var def = zuRcMetricDef(id);
    if (!def) return { u: "", f: function (n) { return String(n); } };
    var u = def.unit[scope] || "";
    if (u === "percent") return { u: "%", f: function (n) { return String(Math.round(n)); } };
    if (u === "celsius") return { u: "°C", f: function (n) { return String(Math.round(n)); } };
    if (u === "bytes") return { u: "B", f: function (n) { return zuRcFmtBytes(n); } };
    if (u === "bytes/s") return { u: "B/s", f: function (n) { return zuRcFmtRate(n); } };
    if (u === "ms") return { u: "ms", f: function (n) { return String(Math.round(n)); } };
    if (u === "seconds") return { u: "s", f: function (n) { return zuRcFmtSec(n); } };
    if (u === "count") return { u: "", f: function (n) { return zuRcFmtInt(n); } };
    return { u: u, f: function (n) { return String(Math.round(n)); } };
  }
  function zuRcTipSeriesOf(id, scope, winMs) {
    var hist = zuRcStoreHistory(id, scope), now = Date.now(), out = [], i;
    for (i = 0; i < hist.length; i++) if (now - hist[i].t <= winMs) out.push(hist[i]);
    return out;
  }
  /* 断采缺口：相邻样本间隔超过 3×中位间隔（至少 20s）即断线（分段 polyline） */
  function zuRcTipGapMs(arr) {
    if (arr.length < 3) return 20000;
    var ds = [], i;
    for (i = 1; i < arr.length; i++) ds.push(arr[i].t - arr[i - 1].t);
    ds.sort(function (a, b) { return a - b; });
    return Math.max(3 * ds[Math.floor(ds.length / 2)], 20000);
  }
  function zuRcTipLine(seriesArr, unit, fmt, maxV, winMs, label) {
    var W = 430, H = 114, L0 = 29, R = 420, T = 13, B = 96, i, j, n, y;
    var lines = "", graph = "";
    for (i = 0; i <= 4; i++) {
      y = B - (B - T) * i / 4;
      lines += '<line class="zu-rc-gl" x1="' + L0 + '" y1="' + y + '" x2="' + R + '" y2="' + y + '"/>' +
        '<text x="' + (L0 - 5) + '" y="' + (y + 3) + '" text-anchor="end">' + (fmt ? fmt(maxV * i / 4) : String(+(maxV * i / 4).toFixed(2))) + "</text>";
    }
    for (j = 0; j < seriesArr.length; j++) {
      var s = seriesArr[j], pts = s.vals;
      if (!pts.length) continue;
      /* 断口切段：每段带起始下标 offset，x 按全窗口下标归一（缺口两侧各自连线，不跨口直连） */
      var segs = [], cur = { off: 0, vals: [pts[0]] }, gap = zuRcTipGapMs(pts);
      for (i = 1; i < pts.length; i++) {
        if (pts[i].t - pts[i - 1].t > gap) { segs.push(cur); cur = { off: i, vals: [pts[i]] }; }
        else cur.vals.push(pts[i]);
      }
      segs.push(cur);
      var poly = "", dots = "";
      for (i = 0; i < segs.length; i++) {
        n = segs[i].vals.length;
        if (n < 1) continue;
        if (n > 1) {
          var xy = segs[i].vals.map(function (p, k) {
            return (L0 + (R - L0) * (segs[i].off + k) / Math.max(1, pts.length - 1)).toFixed(1) + "," +
              (B - (B - T) * Math.min(1, Math.max(0, p.v / maxV))).toFixed(1);
          }).join(" ");
          poly += '<polyline fill="none" stroke="var(--zu-rc-' + s.color + "," + s.hex + ')" stroke-width="1.8" stroke-linejoin="round" points="' + xy + '"/>';
        }
        dots += segs[i].vals.map(function (p, k) {
          var cx = L0 + (R - L0) * (segs[i].off + k) / Math.max(1, pts.length - 1);
          var cy = B - (B - T) * Math.min(1, Math.max(0, p.v / maxV));
          return '<circle class="zu-rc-pt" cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="1.8" fill="var(--zu-rc-' + s.color + "," + s.hex + ')"><title>' +
            zuRcEsc(s.label + " · " + zuRcTipClock(p.t) + " · " + (fmt ? fmt(p.v) : p.v) + " " + unit + (p.q && p.q !== "measured" ? " · " + p.q : "")) + "</title></circle>";
        }).join("");
      }
      graph += poly + dots;
    }
    var mins = Math.round(winMs / 60000);
    return '<svg class="zu-rc-chart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + zuRcEsc(label || L("历史趋势", "Trend")) + " · " + zuRcEsc(unit) + '">' +
      lines + graph +
      '<text x="' + L0 + '" y="109">' + zuRcEsc(mins + L(" 分钟前", "m ago")) + '</text><text x="' + R + '" y="109" text-anchor="end">' + zuRcEsc(L("现在", "now")) + "</text></svg>";
  }
  /* 单系列趋势块（系统 / Electron / 聚合）：周期段 + 图例 + SVG + 陈旧注。
   * 非 聚合块带趋势指标选择器（demo trendBlock 的 #trendMetric；复用总览的 ZU_RC_TIP_TREND 状态与
   * data-zu-rc-trendmetric change 委托）；聚合（帧 P95 · ms）保持固定指标。 */
  function zuRcTipTrendBlock(id, scope, aggregate) {
    var cfg = zuRcCfg();
    if (!cfg.history) return "";
    var winMs = ZU_RC_TIP_PERIOD * 60000;
    var mt = id;
    if (!aggregate) {
      mt = ZU_RC_TIP_TREND;
      if (!zuRcApplicable(mt, scope) || mt === "performance") mt = "cpu";   /* 与总览共用选择；帧 P95 不并入普通轴 */
    }
    var unit = zuRcTipUnitOf(mt, scope);
    var title = aggregate ? L("帧 P95 聚合趋势 · ms", "Frame P95 trend · ms") : L("历史趋势", "History trend");
    var segs = [1, 5, 15].map(function (n2) {
      return '<button type="button" data-zu-rc-period="' + n2 + '" aria-pressed="' + (ZU_RC_TIP_PERIOD === n2) + '">' + n2 + L("分钟", "m") + "</button>";
    }).join("");
    var sel = "";
    if (!aggregate) {
      var opts = "", i, def;
      for (i = 0; i < ZU_RC_METRICS.length; i++) {
        def = ZU_RC_METRICS[i];
        if (def.id === "performance" || !zuRcApplicable(def.id, scope)) continue;
        opts += '<option value="' + def.id + '"' + (mt === def.id ? " selected" : "") + ">" + zuRcEsc(L(def.zh, def.en)) + "</option>";
      }
      sel = '<select class="zu-rc-sel" data-zu-rc-trendmetric aria-label="' + zuRcEsc(L("趋势指标", "Trend metric")) + '">' + opts + "</select>";
    }
    var vals = zuRcTipSeriesOf(mt, scope, winMs);
    var body;
    if (!vals.length) {
      body = zuRcTipInfo(L("暂无有效样本 · 数据不足时不绘制虚假趋势", "No valid samples yet; no fake trend is drawn"));
    } else {
      var maxV = 1, i;
      for (i = 0; i < vals.length; i++) if (vals[i].v > maxV) maxV = vals[i].v;
      maxV = maxV * 1.15;
      if (unit.u === "%") maxV = 100;
      /* 字节/速率的格式化自带单位后缀（1.2G / 2.4M/s），点 title 不再拼第二份单位 */
      var uLabel = unit.u === "B" || unit.u === "B/s" ? "" : unit.u;
      body = zuRcTipLine([{ vals: vals, color: scope === "electron" ? "blue" : scope === "plugin" ? "purple" : "green",
        hex: scope === "electron" ? "#82aaff" : scope === "plugin" ? "#c0a2ed" : "#40bd83", label: zuRcScopeDef(scope).zh }],
        uLabel, unit.f, maxV, winMs);
    }
    var live = zuRcTipView(mt, scope, true);
    var staleNote = live.stale ? '<div class="zu-rc-note zu-rc-yellow">' + zuRcEsc(L("历史样本已过期，不代表当前状态", "History samples are stale; they do not reflect the current state")) + "</div>" : "";
    return '<div class="zu-rc-trend">' + zuRcTipSec(zuRcEsc(title), '<div class="zu-rc-seg" role="group" aria-label="' + zuRcEsc(L("趋势窗口", "Trend window")) + '">' + segs + "</div>") +
      (sel ? '<div class="zu-rc-kv" style="padding-top:0">' + sel + '<span class="zu-rc-note" style="margin:0"><span class="zu-rc-' + (scope === "electron" ? "blue" : scope === "plugin" ? "purple" : "green") + '">●</span> ' +
        zuRcEsc(zuRcScopeDef(scope).zh) + " · " + zuRcEsc(unit.u) + "</span></div>"
        : '<div class="zu-rc-note"><span class="zu-rc-' + (scope === "electron" ? "blue" : scope === "plugin" ? "purple" : "green") + '">●</span> ' +
          zuRcEsc(zuRcScopeDef(scope).zh) + " · " + zuRcEsc(unit.u) + "</div>") + body + staleNote + "</div>";
  }
  /* 总览趋势：指标选择 + （CPU 时）系统与应用双系列同轴（同为归一化百分比才并列） */
  function zuRcTipTrendOverview() {
    var cfg = zuRcCfg();
    if (!cfg.history) return "";
    var allowed = ["cpu", "memory", "network", "diskIo", "gpu", "temperature"], sc = zuRcTipScopes();
    if (ZU_RC_TIP_TREND === "cpu" || allowed.indexOf(ZU_RC_TIP_TREND) < 0) ZU_RC_TIP_TREND = "cpu";
    var mt = ZU_RC_TIP_TREND, winMs = ZU_RC_TIP_PERIOD * 60000;
    var opts = "", i, j, def;
    for (i = 0; i < allowed.length; i++) {
      def = zuRcMetricDef(allowed[i]);
      var usable = false;
      for (j = 0; j < sc.length; j++) if (zuRcApplicable(allowed[i], sc[j].id) && cfg.metrics[allowed[i]]) usable = true;
      opts += '<option value="' + allowed[i] + '"' + (mt === allowed[i] ? " selected" : "") + (usable ? "" : " disabled") + ">" + zuRcEsc(L(def.zh, def.en)) + "</option>";
    }
    var seriesArr = [], unit = null;
    for (j = 0; j < sc.length; j++) {
      var sid = sc[j].id;
      if (!zuRcApplicable(mt, sid)) continue;
      if (mt === "memory" && sid === "plugin") continue;   /* 系统百分比与应用字节不同口径，不与 % 同轴 */
      var u2 = zuRcTipUnitOf(mt, sid);
      if (unit === null) unit = u2;
      var vals = zuRcTipSeriesOf(mt, sid, winMs);
      if (!vals.length) continue;
      seriesArr.push({ vals: vals, color: sid === "electron" ? "blue" : sid === "plugin" ? "purple" : "green",
        hex: sid === "electron" ? "#82aaff" : sid === "plugin" ? "#c0a2ed" : "#40bd83", label: zuRcScopeDef(sid).zh, scope: sid });
    }
    var chart, legend;
    if (!seriesArr.length) {
      chart = zuRcTipInfo(L("暂无有效样本 · 数据不足时不绘制虚假趋势", "No valid samples yet; no fake trend is drawn"));
      legend = '<span class="zu-rc-dim">' + zuRcEsc(L("当前范围不可用", "scope unavailable")) + "</span>";
    } else {
      var sameUnit = true, u0 = zuRcTipUnitOf(mt, seriesArr[0].scope), maxV = 1, k, p;
      for (k = 0; k < seriesArr.length; k++) {
        if (zuRcTipUnitOf(mt, seriesArr[k].scope).u !== u0.u) sameUnit = false;
        for (p = 0; p < seriesArr[k].vals.length; p++) if (seriesArr[k].vals[p].v > maxV) maxV = seriesArr[k].vals[p].v;
      }
      if (!sameUnit) {   /* 混口径不硬画同轴：只画首系列并注明 */
        seriesArr = [seriesArr[0]];
      }
      maxV = maxV * 1.15;
      if (u0.u === "%") maxV = 100;
      chart = zuRcTipLine(seriesArr, u0.u, u0.f, maxV, winMs);
      if (!sameUnit) {
        chart += '<div class="zu-rc-note">' + zuRcEsc(L("部分范围单位不同，未并入同轴。", "Scopes with different units are not drawn on the same axis.")) + "</div>";
      }
      legend = seriesArr.map(function (s) {
        return '<span class="zu-rc-' + s.color + '">●</span> ' + zuRcEsc(s.label);
      }).join(" · ") + " · " + zuRcEsc(u0.u);
    }
    var segs = [1, 5, 15].map(function (n2) {
      return '<button type="button" data-zu-rc-period="' + n2 + '" aria-pressed="' + (ZU_RC_TIP_PERIOD === n2) + '">' + n2 + L("分钟", "m") + "</button>";
    }).join("");
    var anyStale = false;
    for (j = 0; j < sc.length; j++) if (zuRcTipView(mt, sc[j].id).stale) anyStale = true;
    return '<div class="zu-rc-trend">' + zuRcTipSec(zuRcEsc(L("历史趋势", "History trend")), '<div class="zu-rc-seg" role="group" aria-label="' + zuRcEsc(L("趋势窗口", "Trend window")) + '">' + segs + "</div>") +
      '<div class="zu-rc-kv" style="padding-top:0"><select class="zu-rc-sel" data-zu-rc-trendmetric aria-label="' + zuRcEsc(L("趋势指标", "Trend metric")) + '">' + opts + "</select>" +
      '<span class="zu-rc-note" style="margin:0">' + legend + "</span></div>" + chart +
      (anyStale ? '<div class="zu-rc-note zu-rc-yellow">' + zuRcEsc(L("历史样本已过期，不代表当前状态", "History samples are stale; they do not reflect the current state")) + "</div>" : "") +
      "</div>";
  }
  /* 30 秒真实帧柱状图：逐样本 rect，≥badMs 红 / ≥warnMs 黄 / 否则绿；序列缺席显空状态不伪造 */
  function zuRcTipFrameBars() {
    var arr = null;
    try { if (typeof zuPerfFrameSeries === "function") arr = zuPerfFrameSeries(); } catch (e) { arr = null; }
    if (!arr || !arr.length) {
      return zuRcTipInfo(L("暂无逐帧样本 · 数据不足时不绘制虚假趋势", "No per-frame samples yet; no fake chart is drawn"));
    }
    var cfg = zuRcCfg(), warn = cfg.thresholds.warnMs, bad = cfg.thresholds.badMs;
    var L0 = 30, R = 418, B = 96, T = 13, maxV = bad * 2, i;
    var bars = "";
    for (i = 0; i < arr.length; i++) {
      var v = arr[i].ms, w = (R - L0) / arr.length;
      var h = Math.min(1, Math.max(0.02, v / maxV)) * (B - T);
      var col = v >= bad ? "#ed6666" : v >= warn ? "#e5b94e" : "#40bd83";
      bars += '<rect x="' + (L0 + i * w).toFixed(1) + '" y="' + (B - h).toFixed(1) + '" width="' + Math.max(3, w - 3).toFixed(1) + '" height="' + h.toFixed(1) + '" rx="1.4" fill="' + col + '"><title>' +
        zuRcEsc(L("样本", "sample") + " " + (i + 1) + " · " + zuRcTipClock(arr[i].t) + " · " + Math.round(v) + "ms") + "</title></rect>";
    }
    return '<svg class="zu-rc-chart" viewBox="0 0 430 114" role="img" aria-label="' + zuRcEsc(L("最近 30 秒帧间隔", "Frame intervals, last 30s")) + '"><line class="zu-rc-gl" x1="' + L0 + '" y1="' + B + '" x2="' + R + '" y2="' + B + '"/>' + bars +
      '<text x="' + L0 + '" y="109">' + zuRcEsc(L("30 秒前", "30s ago")) + '</text><text x="' + R + '" y="109" text-anchor="end">' + zuRcEsc(L("现在", "now")) + "</text></svg>";
  }

  /* ---------- 总览 Tab：10 类资源行 × 启用范围列 + 性能独立分区 + 趋势 ---------- */
  function zuRcTipOverview() {
    var cfg = zuRcCfg(), sc = zuRcTipScopes(), i, j;
    var rows = [], order = cfg.metricOrder;
    for (i = 0; i < order.length; i++) {
      var id = order[i];
      if (id === "performance" || !cfg.metrics[id]) continue;
      rows.push(zuRcMetricDef(id));
    }
    var st = zuRcTipStatus();
    var head = '<div class="zu-rc-kv" style="padding-top:0"><span>' + zuRcEsc(L("本机资源 · " + sc.length + " 个范围", "Local resources · " + sc.length + " scope(s)")) + '</span><span class="zu-rc-tag ' + st.c + '">' + zuRcEsc(st.w) + "</span></div>";
    var thead = "<tr><th>" + zuRcEsc(L("资源指标", "Metric")) + "</th>" + sc.map(function (s) { return "<th>" + zuRcEsc(L(s.short, s.shortEn)) + "</th>"; }).join("") + "</tr>";
    var body = "";
    for (i = 0; i < rows.length; i++) {
      var m = rows[i];
      body += '<tr' + (ZU_RC_TIP_METRIC === m.id ? ' class="zu-rc-hl"' : "") + '><td><span class="zu-rc-rowic">' + zuRcIcon(m.icon) + zuRcEsc(L(m.zh, m.en)) + "</span></td>";
      for (j = 0; j < sc.length; j++) {
        var sid = sc[j].id;
        var v = zuRcApplicable(m.id, sid) ? zuRcTipView(m.id, sid) : null;
        var cell;
        if (!v) cell = '<span class="zu-rc-dim">' + zuRcEsc(L("不适用", "N/A")) + "</span>";
        else {
          cell = zuRcTipVal(v, { noRetry: true, short: true });   /* 总览窄格：不重试入口、长原因压缩 */
          if ((m.id === "cpu" || m.id === "memory") && sid === "plugin" && v.state === "unavailable" && v.reason === "shared-process") {
            cell = '<span class="zu-rc-dim">—</span><span class="zu-rc-sub">' + zuRcEsc(L("共享进程", "shared process")) + "</span>";
          }
        }
        body += '<td data-label="' + zuRcEsc(L(sc[j].short, sc[j].shortEn)) + '">' + cell + "</td>";
      }
      body += "</tr>";
    }
    var fv = zuRcTipFrameView();
    var perf = zuRcTipPerfSnap();
    var ltTxt = "—", ltSub = L("本采集周期", "this period");
    /* 观测关 / 暂停：长任务与帧卡同门——显「—」+原因，不显示停更前残留计数 */
    if (!cfg.observe) ltSub = L("观测已暂停", "observation paused");
    else if (perf && perf.longTask && perf.longTask.supported) { ltTxt = zuRcFmtInt(perf.longTask.count) + L(" 次", ""); }
    else {
      var es = zuRcStoreSample("performance", "electron");
      if (es && es.values && typeof es.values.longTasks === "number") ltTxt = zuRcFmtInt(es.values.longTasks) + L(" 次", "");
    }
    var conf = zuRcTipConflict();
    var modeTxt = conf ? L("冲突暂停", "Paused (conflict)") : cfg.protectionMode === "observe" ? L("仅观测", "Observe only") : cfg.protectionMode === "balanced" ? L("均衡", "Balanced") : L("自定义", "Custom");
    var perfSec = zuRcTipSec(zuRcEsc(L("性能 · 当前宿主窗口（不按范围重复）", "Performance · host window (not repeated per scope)"))) +
      '<div class="zu-rc-statgrid">' +
      zuRcTipStat(zuRcEsc(L("帧间隔 P95", "Frame P95")), zuRcEsc(fv ? fv.full || fv.text : "—"), zuRcEsc(L("30 秒窗口", "30s window")), fv && fv.cls ? "zu-rc-" + fv.cls : "", fv && typeof fv.pct === "number" ? fv.pct : null) +
      zuRcTipStat(zuRcEsc(L("长任务", "Long tasks")), zuRcEsc(ltTxt), zuRcEsc(ltSub)) +
      zuRcTipStat(zuRcEsc(L("保护模式", "Protection")), zuRcEsc(modeTxt), zuRcEsc(L("不代表收益", "mode ≠ benefit")), conf ? "zu-rc-yellow" : "") +
      "</div>";
    var plugRow = "";
    for (j = 0; j < sc.length; j++) if (sc[j].id === "plugin") {
      var pv = zuRcTipView("performance", "plugin", true);
      if (pv.state !== "disabled") plugRow = zuRcTipKv(zuRcEsc(L("插件任务 P95（墙钟耗时）", "Plugin task P95 (wall clock)")), zuRcEsc(pv.full || pv.text), pv.cls ? "zu-rc-" + pv.cls : "");
    }
    return head +
      '<table class="zu-rc-compare"><thead>' + thead + "</thead><tbody>" + body + "</tbody></table>" +
      perfSec + plugRow +
      '<div class="zu-rc-note">' + zuRcEsc(L("系统包含应用资源；应用可能包含插件资源。三者不可直接相加。", "System includes the app; the app may include plugin resources. Never sum the three.")) + "</div>" +
      zuRcTipTrendOverview();
  }

  /* ---------- 系统 Tab：三卡 + CPU/内存 + 卷表 + 网络/IO + 设备 + 趋势 ---------- */
  function zuRcTipSystem() {
    var cfg = zuRcCfg();
    var cpu = zuRcTipView("cpu", "system", true), mem = zuRcTipView("memory", "system", true), sto = zuRcTipView("storage", "system", true);
    var cores = "";
    var cs = zuRcStoreSample("cpu", "system");
    if (cs && cs.values && typeof cs.values.cores === "number") cores = cs.values.cores + L(" 逻辑核心", " logical cores");
    var cards = '<div class="zu-rc-statgrid">' +
      zuRcTipStat(zuRcEsc(L("CPU 使用率", "CPU")), zuRcEsc(cpu.full || cpu.text), zuRcEsc(cores || (cpu.reasonText || "")), cpu.cls ? "zu-rc-" + cpu.cls : "", cpu.pct) +
      zuRcTipStat(zuRcEsc(L("内存使用率", "Memory")), zuRcEsc(mem.full || mem.text), zuRcEsc(mem.sub || mem.reasonText || ""), mem.cls ? "zu-rc-" + mem.cls : "", mem.pct) +
      zuRcTipStat(zuRcEsc(L("项目卷占用", "Project volume")), zuRcEsc(sto.full || sto.text), zuRcEsc(sto.sub || sto.reasonText || ""), sto.cls ? "zu-rc-" + sto.cls : "", sto.pct) +
      "</div>";
    /* CPU 与内存 kv：负载与可用/Wired/Swap 取 V1 帧（sysmonProjectFrame 按窗裁剪不影响 cpu/mem 字段） */
    var frame = zuRcStoreV1Frame();
    var loadTxt = "—", availTxt = "—";
    if (frame && frame.cpu && Array.isArray(frame.cpu.load) && frame.cpu.state === "ok") {
      loadTxt = frame.cpu.load.map(function (n) { return typeof n === "number" && isFinite(n) ? n.toFixed(2) : "—"; }).join(" / ");
    }
    if (frame && frame.mem && frame.mem.state === "ok" && typeof frame.mem.total === "number" && typeof frame.mem.used === "number") {
      var parts = [];
      parts.push(zuRcFmtBytesFull(frame.mem.total - frame.mem.used));
      if (typeof frame.mem.wired === "number" && frame.mem.wired > 0) parts.push("Wired " + zuRcFmtBytesFull(frame.mem.wired));
      if (typeof frame.mem.swap_used === "number" && frame.mem.swap_used >= 0) parts.push("Swap " + zuRcFmtBytesFull(frame.mem.swap_used));
      availTxt = parts.join(" · ");
    }
    var cpuMem = zuRcTipSec(zuRcEsc(L("CPU 与内存", "CPU & memory"))) +
      zuRcTipKv(zuRcEsc(L("平均负载 1 / 5 / 15m", "Load avg 1 / 5 / 15m")), zuRcEsc(loadTxt)) +
      zuRcTipKv(zuRcEsc(L("可用内存 · Wired · Swap", "Available · Wired · Swap")), zuRcEsc(availTxt));
    /* 磁盘容量表：沿用 sysmonProjectFrame 按窗裁剪 + APFS 共享容器去重（同容器首行带值、后续行共享说明） */
    var volRows = "", vols = null, diskNote = "";
    if (frame && typeof sysmonProjectFrame === "function") {
      try {
        var scoped = sysmonProjectFrame(cfg, frame, zuRcTipProject());
        if (scoped && scoped.disk) {
          if (scoped.disk.projectPending) diskNote = zuRcEsc(L("项目卷定位中…", "Locating project volume…"));
          else if (scoped.disk.projectUnavailable) diskNote = zuRcEsc(L("项目卷不可用", "Project volume unavailable"));
          else if (Array.isArray(scoped.disk.vols)) vols = scoped.disk.vols;
        }
      } catch (e) { vols = null; }
    } else if (frame && frame.disk && Array.isArray(frame.disk.vols)) vols = frame.disk.vols;
    if (vols) {
      var seenC = {}, rows = "";
      vols.forEach(function (v) {
        if (!v || typeof v !== "object") return;
        var role = v.role === "project" ? L("项目卷", "Project") : v.role === "system" ? L("系统卷", "System") : L("卷", "Volume");
        var name = v.name && v.role !== "system" && v.role !== "project" ? v.name : role + " " + (v.name || "");
        var follower = v.container && seenC[v.container];
        if (v.container && !seenC[v.container]) seenC[v.container] = 1;
        if (follower) {
          rows += '<tr><td data-label="' + zuRcEsc(L("卷", "Volume")) + '">' + zuRcEsc(name) + '<span class="zu-rc-sub">' + zuRcEsc(L("共享容器空间", "shares container")) + "</span></td>" +
            '<td data-label="' + zuRcEsc(L("总量", "Total")) + '" class="zu-rc-dim">' + zuRcEsc(L("共享容器", "shared")) + "</td>" +
            "<td data-label=\"" + zuRcEsc(L("已用", "Used")) + '">—</td><td data-label="' + zuRcEsc(L("可用", "Free")) + '">—</td></tr>';
        } else {
          rows += '<tr><td data-label="' + zuRcEsc(L("卷", "Volume")) + '">' + zuRcEsc(name) +
            (v.container ? '<span class="zu-rc-sub">' + zuRcEsc(L("APFS 共享容器", "APFS shared container")) + "</span>" : "") + "</td>" +
            "<td data-label=\"" + zuRcEsc(L("总量", "Total")) + '">' + (typeof v.total === "number" ? zuRcFmtBytesFull(v.total, true) : "—") + "</td>" +
            "<td data-label=\"" + zuRcEsc(L("已用", "Used")) + '">' + (typeof v.used === "number" ? zuRcFmtBytesFull(v.used, true) : "—") + "</td>" +
            "<td data-label=\"" + zuRcEsc(L("可用", "Free")) + '">' + (typeof v.avail === "number" ? zuRcFmtBytesFull(v.avail, true) : "—") + "</td></tr>";
        }
      });
      volRows = zuRcTipTbl([L("卷", "Volume"), L("总量", "Total"), L("已用", "Used"), L("可用", "Free")], []);
      volRows = volRows.replace("<tbody></tbody>", "<tbody>" + rows + "</tbody>");
    } else {
      volRows = '<div class="zu-rc-note">' + (diskNote || zuRcEsc(L("采集中…", "sampling…"))) + "</div>";
    }
    var diskSec = zuRcTipSec(zuRcEsc(L("磁盘容量 · APFS 共享容器", "Disk capacity · APFS shared containers"))) + volRows;
    /* 网络与磁盘 I/O（含累计） */
    var net = zuRcTipView("network", "system", true), io = zuRcTipView("diskIo", "system", true);
    var ns = zuRcStoreSample("network", "system"), ios = zuRcStoreSample("diskIo", "system");
    var totals = "—";
    if (ns && ns.values && typeof ns.values.rxTotal === "number" && typeof ns.values.txTotal === "number") {
      totals = zuRcEsc(zuRcFmtBytesFull(ns.values.rxTotal) + " / " + zuRcFmtBytesFull(ns.values.txTotal));
    }
    var netIo = zuRcTipSec(zuRcEsc(L("网络与磁盘 I/O", "Network & disk I/O"))) +
      zuRcTipKv(zuRcEsc(L("下载 / 上传", "Down / Up")), zuRcTipVal(net)) +
      zuRcTipKv(zuRcEsc(L("本次累计收 / 发", "Totals rx / tx")), totals) +
      zuRcTipKv(zuRcEsc(L("磁盘读取 / 写入", "Disk read / write")), zuRcTipVal(io));
    /* 设备与系统 */
    var gpu = zuRcTipView("gpu", "system", true), temp = zuRcTipView("temperature", "system", true),
      batt = zuRcTipView("battery", "system", true), proc = zuRcTipView("processes", "system", true), upt = zuRcTipView("uptime", "system", true);
    var gs = zuRcStoreSample("gpu", "system");
    var gpuMem = "";
    if (gs && gs.values && Array.isArray(gs.values.devices) && gs.values.devices.length) {
      var d0 = gs.values.devices[0];
      if (d0 && typeof d0.memUsed === "number" && typeof d0.memTotal === "number" && d0.memTotal > 0) {
        gpuMem = " · " + zuRcFmtBytesFull(d0.memUsed) + " / " + zuRcFmtBytesFull(d0.memTotal);
      }
    }
    var ts = zuRcStoreSample("temperature", "system");
    var tv = ts && ts.values && typeof ts.values === "object" ? ts.values : null;
    var tempLbl = tv && tv.primaryKind === "gpu" ? L("GPU 温度", "GPU temperature")
      : (tv && tv.primaryKind === "cpu") || temp.state === "ok" ? L("CPU 温度", "CPU temperature")
      : L("温度", "Temperature");
    var tempVal = zuRcTipVal(temp);
    var oldLoader = typeof zuRcFfIsRestartRequired === "function" && zuRcFfIsRestartRequired();
    var isRemote = false;
    try { isRemote = typeof zuRcTopStatus === "function" && zuRcTopStatus().why === "remote"; } catch (eRm) { isRemote = false; }
    if (temp.state === "ok" && tv && typeof tv.sensorKind === "string") {
      var noteTxt = tv.sensorKind === "acpi-or-unknown" ? L("Fastfetch 报告值（可能为 ACPI 温区）", "Reported by Fastfetch (may be an ACPI thermal zone)")
        : tv.sensorKind === "smc" ? L("聚合读数，非逐核心", "Aggregate reading, not per-core")
        : tv.sensorKind === "elevated-gpu-only" ? L("管理员权限下仅采集 GPU", "GPU only under administrator rights") : "";
      if (noteTxt) tempVal += '<span class="zu-rc-sub">' + zuRcEsc(noteTxt) + "</span>";
    } else if (temp.state === "unavailable" && temp.reason === "fastfetch-not-installed") {
      if (oldLoader) {
        tempVal = '<span class="zu-rc-dim">—</span><span class="zu-rc-sub">' + zuRcEsc(L("请完全重启 ZCode 启用新组件接口", "Fully restart ZCode to enable the new component interface")) + "</span>";
      } else if (!zuRcTipMobile() && !isRemote) {
        tempVal += ' <button type="button" class="zu-rc-rb" data-zu-rc-ff-setup aria-label="' + zuRcEsc(L("安装传感器组件", "Install sensor component")) + '">' +
          zuRcEsc(L("安装传感器组件", "Install sensor component")) + "</button>";
      }
    } else if (temp.state === "unavailable" && temp.reason === "no-sensor" && ts && ts.source === "fastfetch") {
      tempVal = '<span class="zu-rc-dim">—</span><span class="zu-rc-sub">' + zuRcEsc(L("硬件未提供可读温度传感器（不提权）", "No readable temperature sensor is exposed (no elevation)")) + "</span>";
      if (!zuRcTipMobile() && !oldLoader && !isRemote) {
        tempVal += ' <button type="button" class="zu-rc-rb" data-zu-rc-ff-test aria-label="' + zuRcEsc(L("重新检测传感器", "Re-detect sensors")) + '">' +
          zuRcIcon("refresh", "zu-rc-ico") + zuRcEsc(L(" 重新检测", " Re-detect")) + "</button>";
      }
    }
    var tempRows = "";
    if (temp.state === "ok" && tv && Array.isArray(tv.sensors) && tv.sensors.length) {
      for (var ti = 0; ti < tv.sensors.length && ti < 16; ti++) {
        var sen = tv.sensors[ti];
        if (!sen || typeof sen !== "object" || typeof sen.c !== "number" || !isFinite(sen.c)) continue;
        var sName = sen.name ? String(sen.name) : (sen.kind === "gpu" ? "GPU" : "CPU");
        tempRows += '<div class="zu-rc-kv zu-rc-ff-srow"><span>' + zuRcEsc(sName) + "</span><b>" + zuRcEsc(Math.round(sen.c) + "°C") + "</b></div>";
      }
    }
    var devSys = zuRcTipSec(zuRcEsc(L("设备与系统", "Devices & system"))) +
      zuRcTipKv(zuRcEsc(L("GPU / 显存", "GPU / VRAM")), zuRcTipVal(gpu) + zuRcEsc(gpuMem)) +
      zuRcTipKv(zuRcEsc(tempLbl), tempVal) + tempRows +
      zuRcTipKv(zuRcEsc(L("电池", "Battery")), zuRcTipVal(batt)) +
      zuRcTipKv(zuRcEsc(L("进程 / 开机时长", "Processes / uptime")), zuRcTipVal(proc) + " · " + zuRcTipVal(upt));
    return cards + cpuMem + diskSec + netIo + devSys + zuRcTipTrendBlock("cpu", "system", false);
  }

  /* ---------- 应用 Tab（键名沿用 electron；范围 = ZCode 进程树）：三蓝卡 + 网络/IO/GPU/运行 + 事件循环 + Heap/DOM + 进程表 + 窗口性能 ---------- */
  function zuRcTipElectron() {
    var cpu = zuRcTipView("cpu", "electron", true), mem = zuRcTipView("memory", "electron", true), sto = zuRcTipView("storage", "electron", true);
    var cards = '<div class="zu-rc-statgrid">' +
      zuRcTipStat(zuRcEsc(L("归一化 CPU", "Normalized CPU")), zuRcEsc(cpu.full || cpu.text), zuRcEsc(L("整机逻辑核心容量", "of total logical cores")), "zu-rc-blue", cpu.pct) +
      zuRcTipStat(zuRcEsc(L("ZCode 进程树内存", "Process tree memory")), zuRcEsc(mem.full || mem.text), zuRcEsc(L("Electron 工作集 + 其余进程 RSS，可能重复共享内存", "Electron working sets + other processes' RSS; may double-count shared memory")), "zu-rc-blue") +
      zuRcTipStat(zuRcEsc(L("应用存储", "App storage")), zuRcEsc(sto.full || sto.text), zuRcEsc(L("白名单目录扫描" + (sto.partial ? " · 部分覆盖" : ""), "whitelisted dir scan" + (sto.partial ? " · partial" : ""))), "zu-rc-blue") +
      "</div>";
    var net = zuRcTipView("network", "electron", true), io = zuRcTipView("diskIo", "electron", true),
      upt = zuRcTipView("uptime", "electron", true), proc = zuRcTipView("processes", "electron", true),
      gpu = zuRcTipView("gpu", "electron", true);   // GPU 时间占比：进程树 GPU 时间 ÷ 全部进程 × 设备利用率（macOS）
    /* zuRcTipVal 已渲染 view.sub（↓/↑ 速率），这里只补 partial 标注，避免上行速率重复 */
    var netSub = net.partial ? " · " + zuRcEsc(L("（部分）", " (partial)")) : "";
    var es = zuRcStoreSample("cpu", "electron");
    var evTxt = "—";
    if (es && es.values && typeof es.values.evP95Ms === "number") evTxt = zuRcFmtMs(es.values.evP95Ms);
    var perf = zuRcTipPerfSnap();
    var heap = "—";
    if (perf && perf.dom && (perf.dom.heapMB != null || perf.dom.count != null)) {
      heap = (perf.dom.heapMB != null ? zuRcFmtBytesFull(perf.dom.heapMB * 1024 * 1024) : "—") +
        " · " + (perf.dom.count != null ? zuRcFmtInt(perf.dom.count) + L(" 节点", " nodes") : "—");
    }
    var netIo = zuRcTipSec(zuRcEsc(L("网络 / I/O / 运行状态", "Network / I/O / runtime"))) +
      zuRcTipKv(zuRcEsc(L("下载 / 上传", "Down / Up")), zuRcTipVal(net) + netSub) +
      zuRcTipKv(zuRcEsc(L("进程 I/O", "Process I/O")), zuRcTipVal(io) + (io.partial ? " · " + zuRcEsc(L("（物理读写）", " (physical)")) : "")) +
      zuRcTipKv(zuRcEsc(L("GPU 时间占比", "GPU time share")), zuRcTipVal(gpu)) +
      zuRcTipKv(zuRcEsc(L("运行时长 / 关联进程", "Uptime / processes")), zuRcTipVal(upt) + " · " + zuRcTipVal(proc)) +
      zuRcTipKv(zuRcEsc(L("主进程事件循环 P95", "Main event loop P95")), zuRcEsc(evTxt)) +
      zuRcTipKv(zuRcEsc(L("Renderer JS Heap / DOM", "Renderer JS heap / DOM")), zuRcEsc(heap));
    /* 进程明细表：真实行数（detail ≤40 行）；value 为权威进程总数（接口 A.4），超出明确标注 */
    var ps = zuRcStoreSample("processes", "electron");
    var list = ps && ps.detail && Array.isArray(ps.detail.list) ? ps.detail.list : [];
    var total = ps && typeof ps.value === "number" ? ps.value : list.length;
    var sorted = list.map(function (p) { return p; }).sort(function (a, b) {
      if (ZU_RC_TIP_SORT === "memory") return (b.rss || 0) - (a.rss || 0);
      if (ZU_RC_TIP_SORT === "type") return String(a.type || "").localeCompare(String(b.type || ""));
      return (b.cpu || 0) - (a.cpu || 0);
    });
    var procRows = sorted.map(function (p) {
      /* 进程树的其余进程（Agent / MCP / 任务进程）直接列可执行名基名（主进程已去路径）；Electron 行仍列类型 */
      var pname = p.type === "Process" ? String(p.service || "Process") : String(p.type || "?") + (p.service ? L("（服务）", " (service)") : "");
      return "<tr><td data-label=\"" + zuRcEsc(L("进程", "Process")) + '">' + zuRcEsc(pname) + "</td>" +
        '<td data-label="PID">' + zuRcEsc(zuRcFmtInt(p.pid)) + "</td>" +
        '<td data-label="' + zuRcEsc(L("CPU", "CPU")) + '">' + (typeof p.cpu === "number" ? p.cpu.toFixed(1) + "%" : "—") + "</td>" +
        '<td data-label="' + zuRcEsc(L("工作集", "Working set")) + '">' + (typeof p.rss === "number" ? zuRcFmtBytesFull(p.rss) : "—") + "</td></tr>";
    }).join("");
    var procTbl = procRows ? zuRcTipTbl([L("进程", "Process"), "PID", L("CPU", "CPU"), L("工作集", "WS")], [])
      .replace("<tbody></tbody>", "<tbody>" + procRows + "</tbody>")
      : '<div class="zu-rc-note">' + zuRcEsc(ps && ps.state === "loading" ? L("采集中…", "sampling…") : L("暂无进程明细", "no process detail yet")) + "</div>";
    var sortSel = '<select class="zu-rc-sel" data-zu-rc-sort aria-label="' + zuRcEsc(L("排序方式", "Sort by")) + '">' +
      ["cpu", "memory", "type"].map(function (k) {
        return '<option value="' + k + '"' + (ZU_RC_TIP_SORT === k ? " selected" : "") + ">" +
          zuRcEsc(k === "cpu" ? L("按 CPU", "by CPU") : k === "memory" ? L("按内存", "by memory") : L("按类型", "by type")) + "</option>";
      }).join("") + "</select>";
    var truncNote = total > list.length
      ? zuRcEsc(L("显示 " + list.length + " / " + total + " 个进程（超出省略）", "Showing " + list.length + " of " + total + " processes"))
      : zuRcEsc(L("进程数为真实明细行数", "count equals listed rows"));
    var procSec = zuRcTipSec(zuRcEsc(L("进程明细", "Processes")), sortSel) + procTbl +
      '<div class="zu-rc-note">' + truncNote + zuRcEsc(L("。CPU 同系统归一化；工作集之和并非独占物理内存。", ". CPU is normalized like the system scope; working sets are not exclusive physical memory.")) + "</div>";
    var fv = zuRcTipFrameView();
    var commit = perf && perf.commit && typeof perf.commit.rate === "number" ? " · " + zuRcFmtInt(perf.commit.rate) + L(" 次/s", "/s") : "";
    var winPerf = zuRcTipSec(zuRcEsc(L("窗口性能", "Window performance"))) +
      zuRcTipKv(zuRcEsc(L("帧 P95 / 投影提交", "Frame P95 / commits")), zuRcTipVal(fv) + zuRcEsc(commit)) +
      zuRcTipInfo(zuRcEsc(L("「应用」= ZCode 整棵进程树（主进程、渲染、GPU、Agent、MCP 与它们拉起的任务进程）。网络按进程的累计收发字节定时差分（默认 10 秒一次）；进程 I/O 是物理磁盘读写（命中缓存的读不计）；GPU 时间占比 = 进程树的 GPU 时间 ÷ 全部进程 × 设备利用率。宿主 Renderer 帧观测不代表浏览器 guest 内部性能。",        "'App' is the whole ZCode process tree (main process, renderers, GPU, Agent, MCP and the task processes they spawn). Network is per-process byte counters sampled at a fixed interval (10 s by default); process I/O is physical disk traffic (cache hits don't count); GPU time share = the tree's GPU time ÷ all processes × device utilization. Host Renderer frame observation says nothing about browser guest internals.")));
    return cards + netIo + procSec + winPerf + zuRcTipTrendBlock("cpu", "electron", false);
  }

  /* ---------- 插件 Tab：共享进程头 + 三卡 + 存储明细 + 任务耗时表 + 注记 ---------- */
  function zuRcTipPlugin() {
    var sc = zuRcTipScopes(), has = false, i;
    for (i = 0; i < sc.length; i++) if (sc[i].id === "plugin") has = true;
    if (!has) return zuRcTipInfo(zuRcEsc(L("插件范围未启用。", "Plugin scope is disabled.")));
    var cpu = zuRcTipView("cpu", "plugin", true), mem = zuRcTipView("memory", "plugin", true), sto = zuRcTipView("storage", "plugin", true);
    var shared = cpu.state === "unavailable" && cpu.reason === "shared-process";
    var head = '<div class="zu-rc-kv" style="padding-top:0"><span class="zu-rc-rowic">' + zuRcIcon("puzzle") +
      '<span style="font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Token Usage Statusbar</span></span>' +
      '<span class="zu-rc-pill">' + zuRcEsc(L("共享进程", "shared process")) + "</span></div>";
    var cards = '<div class="zu-rc-statgrid">' +
      zuRcTipStat(zuRcEsc(L("可归属 CPU", "Attributable CPU")), zuRcEsc(shared ? "—" : cpu.full || cpu.text), zuRcEsc(cpu.reasonText || L("可归属独立进程", "own processes only")), shared ? "zu-rc-dim" : cpu.cls ? "zu-rc-" + cpu.cls : "", cpu.pct) +
      zuRcTipStat(zuRcEsc(L("独立内存", "Own memory")), zuRcEsc(shared ? "—" : mem.full || mem.text), zuRcEsc(mem.reasonText || L("可归属独立进程", "own processes only")), shared ? "zu-rc-dim" : mem.cls ? "zu-rc-" + mem.cls : "") +
      zuRcTipStat(zuRcEsc(L("插件存储", "Plugin storage")), zuRcEsc(sto.full || sto.text), zuRcEsc(L("自有目录实测口径", "own directories, measured")), "zu-rc-purple", sto.pct) +
      "</div>";
    var shareInfo = zuRcTipInfo(zuRcEsc(L("插件与宿主共享 Electron 进程。无法准确拆分的 CPU 和内存显示 —，不将整个宿主资源归为插件。", "The plugin shares Electron processes with the host. CPU/memory that cannot be isolated shows —; host resources are never attributed to the plugin.")));
    /* 存储明细：dirs 逐行（label 由主进程给出，含 SQLite/WAL/缓存/日志）；请求层网络与服务进程 */
    var stoRows = "";
    var ss = zuRcStoreSample("storage", "plugin");
    if (ss && ss.detail && Array.isArray(ss.detail.dirs) && ss.detail.dirs.length) {
      stoRows = ss.detail.dirs.map(function (d) {
        if (!d) return "";
        return zuRcTipKv(zuRcEsc(String(d.label || d.id || "?")), (d.shared ? "≈" : "") + zuRcEsc(zuRcFmtBytesFull(d.bytes)));
      }).join("");
    } else if (sto.state === "ok") {
      stoRows = zuRcTipKv(zuRcEsc(L("合计", "Total")), zuRcEsc(sto.full || sto.text));
    } else {
      stoRows = '<div class="zu-rc-note">' + zuRcEsc(sto.reasonText || L("采集中…", "sampling…")) + "</div>";
    }
    var net = zuRcTipView("network", "plugin", true), proc = zuRcTipView("processes", "plugin", true), upt = zuRcTipView("uptime", "plugin", true);
    /* 插件磁盘 I/O：Windows 的 GetProcessIoCounters 含命名管道 / 网络 / 设备 I/O，不等于物理磁盘——
     * coverage 为 process-io-counters 时注明口径（macOS unavailable / Linux 物理口径不标注）。 */
    var pio = zuRcTipView("diskIo", "plugin", true), pioS = zuRcStoreSample("diskIo", "plugin");
    var pioNote = pioS && pioS.coverage === "process-io-counters" && pio.partial ? " · " + zuRcEsc(L("含管道等非磁盘 I/O", "includes pipes and other non-disk I/O")) : "";
    var stoSec = zuRcTipSec(zuRcEsc(L("存储明细", "Storage detail"))) + stoRows +
      zuRcTipKv(zuRcEsc(L("网络下载 / 上传", "Network down / up")), zuRcTipVal(net) + (net.partial ? zuRcEsc(L("（请求层）", " (request layer)")) : "")) +
      zuRcTipKv(zuRcEsc(L("磁盘 I/O", "Disk I/O")), zuRcTipVal(pio) + pioNote) +
      zuRcTipKv(zuRcEsc(L("可识别服务进程 / 运行时长", "Service processes / uptime")), zuRcTipVal(proc) + " · " + zuRcTipVal(upt));
    /* 任务耗时表：performance:plugin 样本 detail.tasks（插桩名单），按 P95 降序前 8 行 */
    var tsk = zuRcStoreSample("performance", "plugin");
    var tasks = tsk && tsk.detail && Array.isArray(tsk.detail.tasks) ? tsk.detail.tasks : null;
    var taskRows = "";
    if (tasks && tasks.length) {
      taskRows = tasks.slice().sort(function (a, b) { return (b.p95 || 0) - (a.p95 || 0); }).slice(0, 8).map(function (t) {
        function ms(v) { return typeof v === "number" && isFinite(v) ? zuRcFmtMs(v) : "—"; }
        return '<tr><td data-label="' + zuRcEsc(L("任务", "Task")) + '">' + zuRcEsc(String(t.name || "?")) + "</td>" +
          '<td data-label="' + zuRcEsc(L("次数", "Count")) + '">' + zuRcEsc(zuRcFmtInt(t.count)) + "</td>" +
          '<td data-label="' + zuRcEsc(L("均值", "Avg")) + '">' + zuRcEsc(ms(t.avg)) + "</td>" +
          '<td data-label="P95">' + zuRcEsc(ms(t.p95)) + "</td>" +
          '<td data-label="' + zuRcEsc(L("最大", "Max")) + '">' + zuRcEsc(ms(t.max)) + "</td></tr>";
      }).join("");
    }
    var taskSec = zuRcTipSec(zuRcEsc(L("插件自身任务耗时 · ms", "Plugin task timings · ms"))) +
      (taskRows ? zuRcTipTbl([L("任务", "Task"), L("次数", "Count"), L("均值", "Avg"), "P95", L("最大", "Max")], []).replace("<tbody></tbody>", "<tbody>" + taskRows + "</tbody>")
        : '<div class="zu-rc-note">' + zuRcEsc(tsk ? L("本周期暂无 ≥8ms 的插桩任务", "no instrumented tasks ≥8ms this period") : L("性能观测未发布任务样本", "no task samples published")) + "</div>");
    var perf = zuRcTipPerfSnap();
    var ipc = "—";
    if (perf && perf.notify && typeof perf.notify.count === "number") {
      ipc = zuRcFmtInt(perf.notify.count) + L(" 次", "") + (perf.notify.lastAgoMs != null ? " · " + L("最近 ", "last ") + zuRcTipAge(Math.round(perf.notify.lastAgoMs / 1000)) + L(" 前", " ago") : "");
    }
    var pv = zuRcTipView("performance", "plugin", true);
    var tail = zuRcTipKv(zuRcEsc(L("IPC 推送 / 任务 P95", "IPC pushes / task P95")), zuRcEsc(ipc) + " · " + zuRcEsc(pv.full || pv.text)) +
      '<div class="zu-rc-note">' + zuRcEsc(L("插桩是任务墙钟耗时，非 CPU 时间；仅展示可归属数据。", "Instrumented values are task wall-clock times, not CPU time; only attributable data is shown.")) + "</div>";
    return head + cards + shareInfo + stoSec + taskSec + tail;
  }

  /* ---------- 性能 Tab：三卡 + 30s 帧柱状图 + 六卡 + 保护状态 + 聚合趋势 ---------- */
  function zuRcTipPerf() {
    var cfg = zuRcCfg(), perf = zuRcTipPerfSnap();
    if (!cfg.observe || !perf || !perf.started) {
      return zuRcTipInfo(L("性能观测已关闭；无数据。开启 ⚙ → 资源与性能中心 → 性能观测后才有实时帧样本。", "Performance observation is off; no data. Enable it under ⚙ → Resources & performance → Observation."), true);
    }
    if (perf.observations && !perf.observations.frame) {
      return zuRcTipInfo(L("帧采集观测项已关闭；无有效实时帧样本。", "The frame observation item is off; no live frame samples."), true);
    }
    var f = perf.frame || {}, lt = perf.longTask || {}, cm = perf.commit || {};
    var p95 = typeof f.p95 === "number" ? zuRcFmtMs(f.p95) : "—";
    var p95Cls = typeof f.p95 === "number" ? (f.p95 >= cfg.thresholds.badMs ? "zu-rc-red" : f.p95 >= cfg.thresholds.warnMs ? "zu-rc-yellow" : "zu-rc-green") : "zu-rc-dim";
    var ltTxt = lt.supported ? zuRcFmtInt(lt.count) + L(" 次", "") : "—";
    var ltCls = lt.supported && lt.count > 0 ? "zu-rc-yellow" : "";
    var cmTxt = typeof cm.rate === "number" ? zuRcFmtInt(cm.rate) + L(" 次/s", "/s") : "—";
    var cards = '<div class="zu-rc-statgrid">' +
      zuRcTipStat(zuRcEsc(L("帧间隔 P95", "Frame P95")), zuRcEsc(p95), zuRcEsc(L("宿主窗口 · 30 秒", "host window · 30s")), p95Cls) +
      zuRcTipStat(zuRcEsc(L("长任务", "Long tasks")), zuRcEsc(ltTxt), zuRcEsc("≥" + cfg.thresholds.warnMs + "ms · " + L("本周期", "this period")), ltCls) +
      zuRcTipStat(zuRcEsc(L("投影提交", "Commits")), zuRcEsc(cmTxt), zuRcEsc(L("负载，不是帧率", "load, not frame rate")), "zu-rc-blue") +
      "</div>";
    var bars = zuRcTipSec(zuRcEsc(L("帧间隔趋势 · ms", "Frame interval trend · ms")), '<span class="zu-rc-note" style="margin:0">' + zuRcEsc(L("最近 30 秒", "last 30s")) + "</span>") + zuRcTipFrameBars();
    function ms(v) { return typeof v === "number" ? zuRcFmtMs(v) : "—"; }
    var six = '<div class="zu-rc-statgrid" style="margin-top:7px">' +
      zuRcTipStat(zuRcEsc(L("帧 P50", "Frame P50")), zuRcEsc(ms(f.p50)), zuRcEsc(L("30 秒窗口", "30s window"))) +
      zuRcTipStat(zuRcEsc(L("最近最长帧", "Longest frame")), zuRcEsc(ms(f.max)), zuRcEsc(L("30 秒窗口", "30s window")), typeof f.max === "number" && f.max >= cfg.thresholds.badMs ? "zu-rc-red" : "") +
      zuRcTipStat(zuRcEsc(L("滚动帧 P95", "Scroll P95")), zuRcEsc(ms(perf.scroll && perf.scroll.p95)), zuRcEsc(L("滚动后 200ms", "200ms after scroll"))) +
      zuRcTipStat(zuRcEsc(L("输入响应代理", "Input latency proxy")), zuRcEsc(ms(perf.input && perf.input.p95)), zuRcEsc(L("按键至下一 rAF", "keypress to next rAF"))) +
      zuRcTipStat(zuRcEsc(L("DOM 节点", "DOM nodes")), zuRcEsc(perf.dom && perf.dom.count != null ? zuRcFmtInt(perf.dom.count) : "—"), zuRcEsc(L("低频采样", "low-frequency"))) +
      zuRcTipStat(zuRcEsc(L("补页耗时", "Backfill cost")), zuRcEsc(function () {
        if (!perf.older || !Array.isArray(perf.older.events) || !perf.older.events.length) return "—";
        var last = perf.older.events[perf.older.events.length - 1];
        return last && typeof last.ms === "number" ? zuRcFmtMs(last.ms) : "—";
      }()), zuRcEsc(L("最近一次", "most recent"))) +
      "</div>";
    /* 性能保护状态：模式 tag + 预算 / 宿主通知合并 / 当前保护 / 外部冲突 */
    var conf = zuRcTipConflict();
    var stList = zuRcTipPatchStatus(), i, applied = 0, thr = null;
    for (i = 0; i < stList.length; i++) {
      if (stList[i].patchId === "throttle") thr = stList[i];
      if (stList[i].appliedState === "applied") applied++;
    }
    var modeTxt = conf ? L("冲突暂停", "Paused (conflict)") : cfg.protectionMode === "observe" ? L("仅观测", "Observe only") : cfg.protectionMode === "balanced" ? L("均衡", "Balanced") : L("自定义", "Custom");
    var thrTxt = conf ? L("冲突暂停", "paused") : thr && thr.appliedState === "applied" ? L("合并生效 · ", "merging · ") + cfg.throttleMs + "ms" : L("未接管", "not intercepting");
    var curTxt = conf ? L("外部 lagfix 冲突", "external lagfix conflict") : cfg.protectionMode === "observe" ? L("只读观测", "read-only observation") : L("已生效 ", "applied ") + applied + L(" 项", "");
    /* 单向转义：先拼原文，出口一次性 zuRcEsc（内层不再转义） */
    var conflictTxt = conf ? zuRcEsc(L("检测到外部 zcode-lagfix 信号（", "external zcode-lagfix signals detected (") +
      (conf.signals || []).map(function (s) { return String(s && s.id || s || "?"); }).join(", ") + ") · " + zuRcTipClock(conf.since || Date.now()))
      : zuRcEsc(L("未检测到", "none detected"));
    var protect = zuRcTipSec(zuRcEsc(L("性能保护状态", "Performance protection")), '<span class="zu-rc-tag ' + (conf ? "zu-rc-yellow" : "") + '">' + zuRcEsc(modeTxt) + "</span>") +
      zuRcTipKv(zuRcEsc(L("插件自身预算", "Plugin own budget")), zuRcEsc(L("保留既有自适应治理", "existing adaptive governance kept"))) +
      zuRcTipKv(zuRcEsc(L("宿主通知合并", "Host notify merge")), zuRcEsc(thrTxt)) +
      zuRcTipKv(zuRcEsc(L("当前保护", "Current protection")), zuRcEsc(curTxt)) +
      zuRcTipKv(zuRcEsc(L("外部冲突", "External conflict")), conflictTxt, conf ? "zu-rc-yellow" : "") +
      zuRcTipInfo(zuRcEsc(L("帧间隔属于当前 Renderer；窗口冻结期间无法实时更新，恢复后才可呈现检测到的停顿。", "Frame intervals belong to this Renderer; a frozen window cannot update live, and detected stalls only appear after it recovers.")));
    var agg = cfg.history ? zuRcTipTrendBlock("performance", "electron", true) : "";
    return cards + bars + six + protect + agg;
  }

  /* ---------- 诊断 Tab：事件时间线（筛选/展开 + 资源快照时间差）+ 边界说明 ---------- */
  /* v728：长帧行名不再固定带「/ 强制布局」——有无强制布局由值列后缀如实给出（旧名让无强制布局的帧也被读成强制布局） */
  var ZU_RC_TIP_EVT_NAMES = {
    frame: ["帧停顿", "Frame stall", "activity"], longtask: ["长任务", "Long task", "activity"],
    laf: ["长帧", "Long frame", "activity"], input: ["滚动 / 输入", "Scroll / input", "performance"],
    pane: ["侧栏开合", "Sidebar toggle", "panel"], switch: ["会话切换", "Session switch", "refresh"],
    refocus: ["回前台", "Refocus", "monitor"], browser: ["浏览器面板", "Browser panel", "app"],
    task: ["插件慢任务", "Plugin slow task", "clock"], timer: ["第三方定时器", "Third-party timer", "clock"],
    older: ["历史补页", "History backfill", "list"], anchor: ["滚动锚点", "Scroll anchor", "search"]
  };
  /* 停顿族：长帧 / 长任务 / 帧停顿是同一次卡顿的不同观测口径——时间上相邻（且同窗口）时合并为一行显示 */
  var ZU_RC_TIP_EVT_STALL = { laf: 1, longtask: 1, frame: 1 };
  function zuRcTipEvtName(k) {
    var n = ZU_RC_TIP_EVT_NAMES[k];
    return n ? L(n[0], n[1]) : k;
  }
  /* 事件值分档（v728）：长帧 / 长任务的浏览器上报门就是 50ms，按预警阈值（warnMs）染黄等于恒真——
   * 行值达到严重阈值（badMs）才染黄；红档起点取「刚卡过」档 300ms 与严重阈值外推一档的较大者，
   * 保证红档恒在黄档之上（warnMs < badMs 由配置归一保证）。未染色 = 仅超过观测门。 */
  function zuRcTipEvtRedStart(th) {
    var warn = th && typeof th.warnMs === "number" ? th.warnMs : 50;
    var bad = th && typeof th.badMs === "number" ? th.badMs : 100;
    if (!(bad > warn)) { warn = 50; bad = 100; }
    return Math.max(300, bad + (bad - warn));
  }
  function zuRcTipEvtTier(ms) {
    if (typeof ms !== "number" || !isFinite(ms)) return "";
    var th = (zuRcCfg() || {}).thresholds;
    var bad = th && typeof th.badMs === "number" ? th.badMs : 100;
    if (ms >= zuRcTipEvtRedStart(th)) return "zu-rc-red";
    if (ms >= bad) return "zu-rc-yellow";
    return "";
  }
  /* 副注归属（v728）：明细级长帧（≥100ms）带最贵脚本名；LoAF 的 scripts 为空 = 该帧没有可归因脚本（纯渲染期开销） */
  function zuRcTipEvtNote(e) {
    if (e.k !== "laf") return "";
    if (e.ctx && typeof e.ctx.fn === "string" && e.ctx.fn) return " · " + e.ctx.fn;
    if (e.v && e.v.scripts === 0) return L(" · 无脚本", " · no script");
    return "";
  }
  function zuRcTipEvtVal(e) {
    var v = e.v || {};
    if (e.k === "older" && e.ctx && e.ctx.mode === "wrapped") return L("补页 ", "load older ") + zuRcFmtMs(v.ms) + (v.ok ? "" : L(" · 失败", " · failed"));
    if (typeof v.ms === "number") {
      if (e.k === "laf" && typeof v.styleMs === "number" && v.styleMs >= 1) return zuRcFmtMs(v.ms) + L(" · 强制布局 ", " · forced layout ") + zuRcFmtMs(v.styleMs);
      if (e.k === "task" && e.ctx && e.ctx.name) return String(e.ctx.name) + " " + zuRcFmtMs(v.ms);
      return zuRcFmtMs(v.ms);
    }
    if (e.k === "pane") return v.open ? L("打开 " + v.w + "px", "open " + v.w + "px") : L("关闭", "closed");
    if (e.k === "switch") return L("切换", "switch");
    if (e.k === "older") return v.prepend ? L("向上补页≈", "prepend ≈") + (typeof v.px === "number" ? v.px : "?") + "px" : L("首行变化", "first row changed");
    if (e.k === "anchor") return (typeof v.d === "number" ? v.d : "?") + "px";
    if (e.k === "browser") {
      var bits = [];
      if (v.focus != null) bits.push(L("焦点 " + v.focus, "focus " + v.focus));
      if (v.webview != null) bits.push(v.webview ? L("guest 选中", "guest selected") : L("guest 未选中", "guest not selected"));
      return bits.join(" · ") || "—";
    }
    if (e.k === "timer") return zuRcFmtMs(v.ms) + (v.iv ? L(" · 周期", " · interval") : "");
    return "—";
  }
  function zuRcTipEvtDetail(e, absorbed) {
    var v = e.v || {}, bits = [];
    if (typeof v.ms === "number") bits.push("ms=" + zuRcFmtMs(v.ms));
    /* v728：落在这一帧内的长任务（见 zuRcTipEvtAbsorb）在详情里列出，行列表不再单列 */
    if (e.k === "laf" && absorbed && absorbed.length) bits.push(L("含长任务 ", "contains long tasks ") + absorbed.map(zuRcFmtMs).join(" / ") + L("（同一帧）", " (same frame)"));
    if (typeof v.styleMs === "number" && v.styleMs >= 0) bits.push(L("强制布局 ", "style ") + zuRcFmtMs(v.styleMs));
    if (e.ctx && typeof e.ctx.src === "string") bits.push("src: " + String(e.ctx.src).slice(0, 40));
    if (e.ctx && typeof e.ctx.lag === "number" && e.ctx.lag >= 0) bits.push(L("交互到长帧 ", "interaction-to-frame ") + zuRcFmtMs(e.ctx.lag));
    if (e.k === "older") {
      if (e.ctx && e.ctx.mode === "wrapped") {
        bits.push(L("行 ", "rows ") + (v.rowsBefore == null ? "?" : v.rowsBefore) + "→" + (v.rowsAfter == null ? "?" : v.rowsAfter) + " · " +
          (e.ctx.trigger === "initial" ? L("首调 / 刚挂载", "initial / just mounted") : e.ctx.trigger === "scroll" ? L("滚动触发", "scroll") : L("触发未知", "trigger unknown")) +
          (v.ok ? L(" · 已返回（行数没变不等于加载成功）", " · returned (unchanged rows is not success)") : L(" · 失败", " · failed")));
      } else if (v.prepend) bits.push(L("更早的行进入上方、锚行下移 ", "older rows appeared above; anchor row moved down ") + (typeof v.px === "number" ? v.px : "?") + "px" + L("；推断，行数不可得", "; inferred, row count unavailable"));
      else bits.push(L("只证首行变化，方向与行数不可得", "first-row change only; direction and row count unavailable"));
    }
    /* 相关资源快照时间差：仅陈述相关性，不自动归责 */
    var refs = [["cpu", "system"], ["memory", "system"], ["performance", "electron"]], i, s;
    for (i = 0; i < refs.length; i++) {
      s = zuRcStoreSample(refs[i][0], refs[i][1]);
      if (s && typeof s.sampledAt === "number") {
        var d = Math.round((e.t - s.sampledAt) / 1000);
        bits.push((refs[i][0] === "performance" ? "frame" : refs[i][0]) + " " +
          (d >= 0 ? L("早于事件 " + d + "s", d + "s before event") : L("晚于事件 " + (-d) + "s", (-d) + "s after event")));
      }
    }
    if (bits.length) bits.push(L("（仅时间相关）", "(time correlation only)"));
    var q = e.q === "estimated" ? L("估算", "estimated") : e.q === "correlation" ? L("相关", "correlation") : L("实测", "measured");
    return (bits.length ? zuRcEsc(bits.join(" · ")) + "<br>" : "") +
      '<span class="zu-rc-note" style="margin:0">' + zuRcEsc(L("证据质量：相关性 / ", "Evidence quality: correlation / ")) + zuRcEsc(q) +
      zuRcEsc(L(" · 不能自动归责", " · cannot attribute blame automatically")) + "</span>";
  }
  /* 诊断列表浏览冻结管理：下滚 / 展开详情 / 手动暂停 / 选字时锁住当前屏幕快照，避免顶部新事件不断下推视图 */
  function zuRcTipDiagLiveTotal(liveAll) {
    var dropped = typeof zuRcStoreEventDropped === "function" ? zuRcStoreEventDropped() : 0;
    return (Array.isArray(liveAll) ? liveAll.length : 0) + (typeof dropped === "number" && dropped > 0 ? dropped : 0);
  }
  function zuRcTipDiagIsHeld() {
    return !!(ZU_RC_TIP_DIAG_SNAP || ZU_RC_TIP_DIAG_SCROLL_PIN || ZU_RC_TIP_DIAG_MANUAL || ZU_RC_TIP_EVTKEY || ZU_RC_TIP_GRPKEY);
  }
  function zuRcTipDiagFreeze() {
    if (ZU_RC_TIP_DIAG_SNAP) return;
    if (Array.isArray(ZU_RC_TIP_DIAG_LAST)) {
      ZU_RC_TIP_DIAG_SNAP = ZU_RC_TIP_DIAG_LAST;
      ZU_RC_TIP_DIAG_SNAP_TOTAL = ZU_RC_TIP_DIAG_LAST_TOTAL;
    } else {
      var liveAll = typeof zuRcStoreEvents === "function" ? zuRcStoreEvents() : [];
      ZU_RC_TIP_DIAG_SNAP = liveAll;
      ZU_RC_TIP_DIAG_SNAP_TOTAL = zuRcTipDiagLiveTotal(liveAll);
    }
  }
  function zuRcTipDiagRelease() {
    ZU_RC_TIP_DIAG_SNAP = null;
    ZU_RC_TIP_DIAG_SNAP_TOTAL = 0;
  }
  function zuRcTipDiagReset() {
    ZU_RC_TIP_DIAG_SNAP = null;
    ZU_RC_TIP_DIAG_SNAP_TOTAL = 0;
    ZU_RC_TIP_DIAG_LAST = null;
    ZU_RC_TIP_DIAG_LAST_TOTAL = 0;
    ZU_RC_TIP_DIAG_STAGE = null;
    ZU_RC_TIP_DIAG_STAGE_TOTAL = 0;
    ZU_RC_TIP_DIAG_MANUAL = false;
    ZU_RC_TIP_DIAG_SCROLL_PIN = false;
    ZU_RC_TIP_DIAG_PRESS_AT = 0;
    ZU_RC_TIP_GRPKEY = "";
    ZU_RC_TIP_DIAG_MORE = 0;
  }
  function zuRcTipDiagPending() {
    if (!ZU_RC_TIP_DIAG_SNAP) return { count: 0, total: 0, overflow: false };
    var liveAll = typeof zuRcStoreEvents === "function" ? zuRcStoreEvents() : [];
    var delta = Math.max(0, zuRcTipDiagLiveTotal(liveAll) - ZU_RC_TIP_DIAG_SNAP_TOTAL);
    if (!delta) return { count: 0, total: 0, overflow: false };
    if (ZU_RC_TIP_FILTER === "all") return { count: delta, total: delta, overflow: false };
    var overflow = delta > liveAll.length;
    var start = overflow ? 0 : liveAll.length - delta;
    var matched = 0, i;
    for (i = start; i < liveAll.length; i++) {
      if (liveAll[i] && liveAll[i].k === ZU_RC_TIP_FILTER) matched++;
    }
    return { count: matched, total: delta, overflow: overflow };
  }
  function zuRcTipDiagBarState() {
    var held = zuRcTipDiagIsHeld();
    var pend = held ? zuRcTipDiagPending() : { count: 0, total: 0, overflow: false };
    var pauseTxt = held ? L("恢复", "Resume") : L("暂停", "Pause");
    var pauseTitle = held ? L("恢复实时刷新并回到顶部", "Resume live updates and jump to top") : L("暂停列表自动刷新", "Pause automatic list updates");
    var infoTxt, infoCls, resumeTxt;
    if (!held) {
      infoTxt = L("本窗口 · 匿名会话 · 本地样本", "this window · anonymized sessions · local samples");
      infoCls = "zu-rc-note";
      resumeTxt = L("回到顶部", "Top");
    } else if (pend.count > 0) {
      var nTxt = pend.overflow ? (pend.count + "+") : String(pend.count);
      infoTxt = L("已暂停刷新 · +" + nTxt + " 条新事件", "Paused · +" + nTxt + " new");
      infoCls = "zu-rc-note zu-rc-blue";
      resumeTxt = L("查看最新", "Latest");
    } else if (ZU_RC_TIP_DIAG_MANUAL) {
      infoTxt = L("已手动暂停刷新", "Updates paused");
      infoCls = "zu-rc-note zu-rc-blue";
      resumeTxt = ZU_RC_TIP_DIAG_SCROLL_PIN ? L("回到顶部", "Top") : L("恢复实时", "Resume");
    } else {
      infoTxt = L("浏览中已暂停刷新", "Paused while browsing");
      infoCls = "zu-rc-note zu-rc-blue";
      resumeTxt = ZU_RC_TIP_DIAG_SCROLL_PIN ? L("回到顶部", "Top") : L("恢复实时", "Resume");
    }
    return {
      held: held,
      pending: pend,
      pauseTxt: pauseTxt,
      pauseTitle: pauseTitle,
      infoTxt: infoTxt,
      infoCls: infoCls,
      resumeTxt: resumeTxt,
      showUpIcon: !!(held && (ZU_RC_TIP_DIAG_SCROLL_PIN || pend.count > 0))
    };
  }
  function zuRcTipDiagSyncBar() {
    if (!ZU_RC_TIP || !ZU_RC_TIP_OPEN || ZU_RC_TIP_TAB !== "diagnostics") return;
    var st = zuRcTipDiagBarState();
    var pBtn = ZU_RC_TIP.querySelector("[data-zu-rc-diag-pause]");
    var infoEl = ZU_RC_TIP.querySelector("[data-zu-rc-diag-info]");
    var rBtn = ZU_RC_TIP.querySelector("[data-zu-rc-diag-resume]");
    var changed = false;
    /* innerHTML 对比依赖 zuRcIcon 确定性序列化（属性顺序固定、无动态属性），减少无变化写入。
     * 恢复按钮（rBtn）带图标，v757 起改走 zuHtmlSet（见下）；暂停按钮与提示行只有文字，源串即序列化结果。
     * （面板是 body 级浮层，不在宿主主区域容器内，这里的写入不触发主区域样式失效。） */
    if (pBtn) {
      var pressed = st.held ? "true" : "false";
      var pHtml = zuRcEsc(st.pauseTxt);
      if (pBtn.getAttribute("aria-pressed") !== pressed) { pBtn.setAttribute("aria-pressed", pressed); changed = true; }
      if (pBtn.getAttribute("title") !== st.pauseTitle) { pBtn.setAttribute("title", st.pauseTitle); changed = true; }
      if (pBtn.innerHTML !== pHtml) { pBtn.innerHTML = pHtml; changed = true; }
    }
    if (infoEl) {
      var iHtml = zuRcEsc(st.infoTxt);
      if (infoEl.className !== st.infoCls) { infoEl.className = st.infoCls; changed = true; }
      if (infoEl.innerHTML !== iHtml) { infoEl.innerHTML = iHtml; changed = true; }
    }
    if (rBtn) {
      var wasHidden = rBtn.hasAttribute("hidden");
      var wantHidden = !st.held;
      var rHtml = (st.showUpIcon ? zuRcIcon("up") : "") + zuRcEsc(st.resumeTxt);
      if (wasHidden !== wantHidden) {
        if (wantHidden) rBtn.setAttribute("hidden", "");
        else rBtn.removeAttribute("hidden");
        changed = true;
      }
      if (rBtn.style) rBtn.style.display = wantHidden ? "none" : "";
      /* v757：改比「上次写入后的序列化结果」（01 分片 zuHtmlSet）——带图标的源串是自闭合 <path/>、序列化成
       * <path></path>，拿源串直接比 innerHTML 恒不等：恢复按钮在上箭头图标态下每拍重写，还顺带把整张卡的
       * 签名清空逼它重绘。切片沙箱无 01 分片时退回直接比较。 */
      if (typeof zuHtmlSet === "function") { if (zuHtmlSet(rBtn, rHtml)) changed = true; }
      else if (rBtn.innerHTML !== rHtml) { rBtn.innerHTML = rHtml; changed = true; }
    }
    if (changed) ZU_RC_TIP.__zuTipSig = "";
  }
  function zuRcTipDiagResumeLive() {
    ZU_RC_TIP_DIAG_MANUAL = false;
    ZU_RC_TIP_DIAG_SCROLL_PIN = false;
    ZU_RC_TIP_DIAG_PRESS_AT = 0;
    ZU_RC_TIP_EVTKEY = "";
    ZU_RC_TIP_GRPKEY = "";          /* v728：回到最新 = 合并行全部收起、「显示更早」归零 */
    ZU_RC_TIP_DIAG_MORE = 0;
    zuRcTipDiagRelease();
    if (ZU_RC_TIP) ZU_RC_TIP.__zuTipSig = "";
    zuRcTipRender(true, true);
  }
  function zuRcTipHasSelection(body) {
    try {
      var sel = typeof window !== "undefined" && window.getSelection ? window.getSelection() : null;
      if (!sel || sel.isCollapsed || !String(sel).length) return false;
      var an = sel.anchorNode, fn = sel.focusNode;
      return !!(body && body.contains && ((an && body.contains(an)) || (fn && body.contains(fn))));
    } catch (e) { return false; }
  }
  function zuRcTipFindEvtBtn(root, key) {
    if (!root || !key) return null;
    var all = root.querySelectorAll("[data-zu-rc-event],[data-zu-rc-evgroup]"), i;
    for (i = 0; i < all.length; i++) {
      if (all[i].getAttribute("data-zu-rc-event") === key || all[i].getAttribute("data-zu-rc-evgroup") === key) return all[i];
    }
    return null;
  }
  /* 长任务并入长帧（v728）：长任务的 [起点, 起点+时长] 落在某条长帧的同一区间内（±1ms）即同一次停顿——
   * 长帧行已覆盖它，行列表不再单列。只认事件自带的起点（v.st）：旧形状事件（无起点）不并入。
   * 返回 { skip: { "longtask@t": 1 被并入（不单列） }, lt: { 长帧键: [并入的长任务时长…] } } */
  function zuRcTipEvtAbsorb(events) {
    var lafs = [], i, e, j, f, out = { skip: {}, lt: {} };
    for (i = 0; i < events.length; i++) {
      e = events[i];
      if (e.k === "laf" && e.v && typeof e.v.st === "number" && typeof e.v.ms === "number") lafs.push(e);
    }
    if (!lafs.length) return out;
    for (i = 0; i < events.length; i++) {
      e = events[i];
      if (e.k !== "longtask" || !e.v || typeof e.v.st !== "number" || typeof e.v.ms !== "number") continue;
      for (j = 0; j < lafs.length; j++) {
        if (lafs[j].w !== e.w) continue;   /* 跨窗口不并 */
        f = lafs[j].v;
        if (e.v.st >= f.st - 1 && e.v.st + e.v.ms <= f.st + f.ms + 1) {
          (out.lt["laf@" + lafs[j].t] || (out.lt["laf@" + lafs[j].t] = [])).push(e.v.ms);
          out.skip["longtask@" + e.t] = 1;
          break;
        }
      }
    }
    return out;
  }
  /* 显示单元（v728）：事件按时间相邻归组——停顿族（长帧 / 长任务 / 帧停顿）且同窗口的相邻事件并入同一单元，
   * 其余事件各自一个单元。单元含 2 条及以上才渲染为合并行。events 为旧→新，返回同序单元数组。 */
  function zuRcTipDiagUnits(events, absorbed) {
    /* 相邻 = 同窗口、下一条距上一条不超过 10 秒（与观测分片的风暴期窗口同值；缺席按 10000）——隔了几分钟的两次
     * 各自独立的卡顿不冒充同一段 */
    var gap = typeof ZU_PERF_STORM_WINDOW_MS === "number" ? ZU_PERF_STORM_WINDOW_MS : 10000;
    var units = [], i, e, key, last, prev;
    for (i = 0; i < events.length; i++) {
      e = events[i];
      key = e.k + "@" + e.t;
      if (absorbed && absorbed.skip[key]) continue;
      last = units[units.length - 1];
      prev = last ? last.items[last.items.length - 1] : null;
      if (ZU_RC_TIP_EVT_STALL[e.k] && last && last.w === e.w && ZU_RC_TIP_EVT_STALL[last.items[0].k] &&
          prev && e.t - prev.t <= gap) last.items.push(e);
      else units.push({ w: e.w, items: [e] });
    }
    return units;
  }
  function zuRcTipGrpGapSec() {
    return Math.round((typeof ZU_PERF_STORM_WINDOW_MS === "number" ? ZU_PERF_STORM_WINDOW_MS : 10000) / 1000);
  }
  function zuRcTipEvtRow(e, memberOf, absorbed) {
    var key = e.k + "@" + e.t;
    var open = ZU_RC_TIP_EVTKEY === key;
    var w = e.w ? String(e.w).slice(0, 6) : "—";
    return '<button type="button" class="zu-rc-ev' + (memberOf ? " zu-rc-evm" : "") + '" data-zu-rc-event="' + zuRcEsc(key) + '"' +
      (memberOf ? ' data-zu-rc-evgrp="' + zuRcEsc(memberOf) + '"' : "") + ' aria-expanded="' + open + '">' +
      zuRcIcon((ZU_RC_TIP_EVT_NAMES[e.k] || [])[2] || "activity") +
      '<span style="flex:1;min-width:0"><span class="zu-rc-evn">' + zuRcEsc(zuRcTipEvtName(e.k)) + '</span><span class="zu-rc-emeta">' +
      zuRcEsc(zuRcTipClock(e.t)) + " · " + zuRcEsc(L("窗口 ", "win ") + w) + zuRcEsc(zuRcTipEvtNote(e)) + "</span></span>" +
      '<span class="zu-rc-evv ' + zuRcTipEvtTier(e.v && e.v.ms) + '">' + zuRcEsc(zuRcTipEvtVal(e)) + "</span>" +
      zuRcIcon(open ? "up" : "down") + "</button>" +
      (open ? '<div class="zu-rc-evd">' + zuRcTipEvtDetail(e, absorbed && absorbed.lt[key]) + "</div>" : "");
  }
  /* 合并行（v728）：名按类计数、副注给成员时间范围、值取成员区间并按最大值分档；展开时成员行各自成行（可再展开详情） */
  function zuRcTipGrpRow(u, absorbed) {
    var items = u.items, first = items[0], last = items[items.length - 1];
    var key = "g:" + first.k + "@" + first.t;
    var open = ZU_RC_TIP_GRPKEY === key;
    var order = [], counts = {}, i, e, ms, lo = null, hi = null;
    for (i = 0; i < items.length; i++) {
      e = items[i];
      if (!counts[e.k]) { counts[e.k] = 0; order.push(e.k); }
      counts[e.k]++;
      ms = e.v && typeof e.v.ms === "number" ? e.v.ms : null;
      if (ms != null) { if (lo == null || ms < lo) lo = ms; if (hi == null || ms > hi) hi = ms; }
    }
    var w = first.w ? String(first.w).slice(0, 6) : "—";
    var val = hi == null ? "—" : (lo === hi ? zuRcFmtMs(hi) : zuRcFmtMs(lo) + "–" + zuRcFmtMs(hi));
    var html = '<button type="button" class="zu-rc-ev zu-rc-evg" data-zu-rc-evgroup="' + zuRcEsc(key) + '" aria-expanded="' + open + '">' +
      zuRcIcon("activity") +
      '<span style="flex:1;min-width:0"><span class="zu-rc-evn">' + zuRcEsc(order.map(function (k) { return zuRcTipEvtName(k) + " ×" + counts[k]; }).join(" · ")) + '</span><span class="zu-rc-emeta">' +
      zuRcEsc(first.t === last.t ? zuRcTipClock(first.t) : zuRcTipClock(first.t) + "–" + zuRcTipClock(last.t)) + " · " + zuRcEsc(L("窗口 ", "win ") + w) + "</span></span>" +
      '<span class="zu-rc-evv ' + zuRcTipEvtTier(hi) + '">' + zuRcEsc(val) + "</span>" +
      zuRcIcon(open ? "up" : "down") + "</button>";
    if (open) html += '<div class="zu-rc-evgm">' + items.slice().reverse().map(function (it) { return zuRcTipEvtRow(it, key, absorbed); }).join("") + "</div>";
    return html;
  }
  /* 展开的合并行是否在本次渲染集（前 limit 个显示单元）里 */
  function zuRcTipDiagGrpShown(rev, limit) {
    for (var n = 0; n < rev.length && n < limit; n++) {
      var it = rev[n].items;
      if (it.length > 1 && "g:" + it[0].k + "@" + it[0].t === ZU_RC_TIP_GRPKEY) return true;
    }
    return false;
  }
  function zuRcTipDiag() {
    var all;
    if (ZU_RC_TIP_DIAG_SNAP) {
      all = ZU_RC_TIP_DIAG_SNAP;
      ZU_RC_TIP_DIAG_STAGE = null;
      ZU_RC_TIP_DIAG_STAGE_TOTAL = 0;
    } else {
      all = typeof zuRcStoreEvents === "function" ? zuRcStoreEvents() : [];
      ZU_RC_TIP_DIAG_STAGE = all;
      ZU_RC_TIP_DIAG_STAGE_TOTAL = zuRcTipDiagLiveTotal(all);
    }
    var events = ZU_RC_TIP_FILTER !== "all" ? all.filter(function (e) { return e.k === ZU_RC_TIP_FILTER; }) : all;
    var kinds = [], i;
    for (i = 0; i < all.length; i++) if (kinds.indexOf(all[i].k) < 0) kinds.push(all[i].k);
    var opts = '<option value="all"' + (ZU_RC_TIP_FILTER === "all" ? " selected" : "") + ">" + zuRcEsc(L("全部场景", "All scenarios")) + "</option>" +
      kinds.map(function (k) { return '<option value="' + zuRcEsc(k) + '"' + (ZU_RC_TIP_FILTER === k ? " selected" : "") + ">" + zuRcEsc(zuRcTipEvtName(k)) + "</option>"; }).join("");
    var rows;
    if (!events.length) {
      rows = '<div class="zu-rc-note">' + zuRcEsc(all.length ? L("当前筛选暂无事件", "no events match this filter") : L("暂无性能事件 · 事件随观测自动记录", "no performance events yet · events are recorded automatically while observing")) + "</div>";
    } else {
      /* v728：并入 → 归组 → 只渲染最近 N 个显示单元（环容量 200 条全渲染时单次重建的样式重算与布局随条数无界增长） */
      var absorbed = zuRcTipEvtAbsorb(events);
      var rev = zuRcTipDiagUnits(events, absorbed).reverse();
      var limit = ZU_RC_TIP_DIAG_ROWS + ZU_RC_TIP_DIAG_MORE, n, hidden = 0;
      /* 展开的合并行不在本次渲染集里（成员被事件环淘汰后快照换基，或落在「显示更早」的窗口之外）：展开键悬空会让列表
       * 停在冻结态而屏幕上没有任何展开内容——就地清掉，没有别的冻结理由时释放快照（审查发现） */
      if (ZU_RC_TIP_GRPKEY && !zuRcTipDiagGrpShown(rev, limit)) {
        ZU_RC_TIP_GRPKEY = "";
        if (!(ZU_RC_TIP_DIAG_MANUAL || ZU_RC_TIP_EVTKEY || ZU_RC_TIP_DIAG_SCROLL_PIN)) zuRcTipDiagRelease();   /* 只因它而冻结：连同本拍刚取的快照一起放掉 */
      }
      for (n = limit; n < rev.length; n++) hidden += rev[n].items.length;
      rows = "";
      for (n = 0; n < rev.length && n < limit; n++) {
        rows += rev[n].items.length > 1 ? zuRcTipGrpRow(rev[n], absorbed) : zuRcTipEvtRow(rev[n].items[0], "", absorbed);
      }
      if (hidden > 0) rows += '<div class="zu-rc-diag-bar zu-rc-diag-morebar"><button type="button" class="zu-rc-rb" data-zu-rc-diagmore>' +
        zuRcEsc(L("显示更早的 " + hidden + " 条事件", "Show " + hidden + " earlier events")) + "</button></div>";
    }
    var bar = zuRcTipDiagBarState();
    var ctrl = '<button type="button" class="zu-rc-diag-btn" data-zu-rc-diag-pause aria-pressed="' + (bar.held ? "true" : "false") + '" title="' + zuRcEsc(bar.pauseTitle) + '">' + zuRcEsc(bar.pauseTxt) + "</button>" +
      '<select class="zu-rc-sel" data-zu-rc-diagfilter aria-label="' + zuRcEsc(L("场景筛选", "Filter scenarios")) + '">' + opts + "</select>";
    var head = '<div class="zu-rc-diag-head" data-zu-rc-diag-head>' +
      zuRcTipSec('<span class="zu-rc-diag-title">' + zuRcEsc(L("性能事件时间线", "Performance event timeline")) + "</span>", ctrl) +
      '<div class="zu-rc-diag-bar">' +
      '<span class="' + bar.infoCls + '" data-zu-rc-diag-info aria-live="polite">' + zuRcEsc(bar.infoTxt) + "</span>" +
      '<button type="button" class="zu-rc-rb" data-zu-rc-diag-resume' + (bar.held ? "" : ' hidden style="display:none"') + ">" +
      (bar.showUpIcon ? zuRcIcon("up") : "") + zuRcEsc(bar.resumeTxt) + "</button></div></div>";
    var th = (zuRcCfg() || {}).thresholds, badMs = th && typeof th.badMs === "number" ? th.badMs : 100, redMs = zuRcTipEvtRedStart(th);
    return head +
      rows +
      zuRcTipSec(zuRcEsc(L("诊断边界", "Diagnosis boundary"))) +
      zuRcTipInfo(zuRcEsc(L("稳定浏览器组排除回前台 3 秒和同窗口切换后 30 秒候选；P95 仍是 30 秒窗口，可能包含更早尖峰。第三方定时器归因默认关闭。展开的时间差仅陈述相关性，不自动归责。", "Stable browser buckets exclude refocus within 3s and same-window switches within 30s; P95 still uses a 30s window and may contain earlier spikes. Third-party timer attribution is off by default. Time deltas describe correlation only, never blame.")) + " " +
        zuRcEsc(L("事件值达到严重阈值（" + badMs + "ms）染黄、" + redMs + "ms 及以上染红，未染色表示只超过观测门；" + zuRcTipGrpGapSec() + " 秒内相邻的长帧、长任务与帧停顿合并显示，落在同一长帧内的长任务并入该帧。",
          "Event values at or above the critical threshold (" + badMs + "ms) turn yellow, " + redMs + "ms and above turn red; uncolored means only past the observation gate. Long frames, long tasks and frame stalls adjacent within " + zuRcTipGrpGapSec() + "s are grouped, and a long task inside the same long frame is folded into it.")));
  }

  /* ---------- 主题 Tab（v852）：动态主题包的运行开销。数据面在 05-resmon-theme（页签打开期间才采样，离开即零请求）；
   * 枚举词按主题包的取值映射（阶梯档位／降档原因／阶段／暂停原因取自 snowtale 44-snow-ladder、03-runtime、07-document 与
   * frostrink 20-scene-host），不认识的值（如 frostrink 的场景名）原样显示。 ---------- */
  var ZU_RC_TIP_THEME_TIERS = ["full", "no-debris", "no-near-snow", "simple-material"];   /* snowtale 质量阶梯四档（只读镜像） */
  var ZU_RC_TIP_THEME_WORDS = {
    adaptive: ["自适应", "adaptive"], balanced: ["平衡", "balanced"], eco: ["节能", "eco"], dark: ["深色", "dark"], light: ["浅色", "light"],
    instanced: ["实例化批绘", "instanced"], sprite: ["精灵", "sprites"],
    full: ["完整", "full"], "no-debris": ["关飞屑", "no debris"], "no-near-snow": ["关近雪", "no near snow"], "simple-material": ["简化材质", "simple material"],
    policy_adaptive: ["自适应起点", "adaptive start"], policy_balanced: ["平衡策略", "balanced policy"],
    budget_over_3s: ["连续 3 秒超预算降档", "over budget → down"], budget_under_15s: ["连续 15 秒低于预算升档", "under budget → up"],
    recovered: ["长帧后恢复", "recovered"], budget_long_frame: ["长帧降档", "long-frame degrade"],
    ready: ["就绪", "ready"], running: ["运行中", "running"], mounting: ["启动中", "starting"], suspended: ["已暂停", "suspended"],
    degraded: ["已降级", "degraded"], failed: ["出错", "failed"], disabled: ["未启用", "disabled"], disposed: ["已销毁", "disposed"], idle: ["空闲", "idle"],
    covered: ["被浮层盖住", "covered"], hidden: ["窗口隐藏", "window hidden"], visibility: ["窗口不可见", "window invisible"], blur: ["窗口失焦", "window blurred"],
    host_unavailable: ["宿主不可用", "host unavailable"], host_changed: ["宿主已变化", "host changed"], resume_refused: ["恢复被拒", "resume refused"],
    frozen: ["已冻结", "frozen"], freezing: ["冻结中", "freezing"], thawing: ["解冻中", "thawing"], waiting: ["等待冻结", "waiting"]
  };
  function zuRcTipThemeWord(key) {
    var w = key != null && Object.prototype.hasOwnProperty.call(ZU_RC_TIP_THEME_WORDS, key) ? ZU_RC_TIP_THEME_WORDS[key] : null;
    return w ? L(w[0], w[1]) : (key === null || key === undefined || key === "" ? "—" : String(key));
  }
  /* 后端取值＝包里的 "pixi-<webgl2|webgl1|unknown>" 再按需接 "-<雪面网格的 GLSL 变体>"（2026-12-21 真机实测 pixi-webgl2-es300） */
  function zuRcTipThemeBackend(b) {
    var m = /^pixi-(webgl2|webgl1|unknown)(?:-([\w.]+))?$/.exec(String(b || ""));
    if (m) return "Pixi · " + (m[1] === "unknown" ? L("未知 GL", "unknown GL") : m[1] === "webgl2" ? "WebGL2" : "WebGL1") + (m[2] ? " · GLSL " + m[2] : "");
    if (b === "canvas2d") return "Canvas2D";
    return b ? String(b) : "—";
  }
  function zuRcTipThemeErrText(err) {
    if (err === "invalid_request") return L("主进程不认识 theme-diag（运行目录的主进程主题域还没更新到这一代）", "the main process does not know theme-diag (its theme domain is not updated yet)");
    if (err === "unsupported_host") return L("当前窗口不是可读取的本地页", "this window is not a readable local page");
    if (err === "timeout") return L("主进程 8 秒内没有回执", "no reply from the main process within 8s");
    if (err === "unavailable" || err === "receipt_timeout") return L("主题域通道不可用", "theme channel unavailable");
    return L("错误码 ", "error ") + String(err || "unknown");
  }
  function zuRcTipTheme() {
    var v = typeof zuRcThemeView === "function" ? zuRcThemeView() : null;
    var fault = v && v.sess && v.sess.lastFault ? String(v.sess.lastFault.code || "unknown") : "unknown";
    if (!v) return zuRcTipInfo(L("主题监控模块未加载（分片缺失）。", "Theme monitoring module is not loaded."), true);
    if (v.kind === "unavailable") return zuRcTipInfo(L("主题域未就绪：当前宿主或主进程不支持动态主题。", "Theme domain is not ready: this host or main process does not support dynamic themes."), true);
    if (v.kind === "native") return zuRcTipInfo(L("当前使用原生主题，没有动态主题开销。", "The native theme is in use; there is no dynamic theme cost."));
    if (v.kind === "failed") return zuRcTipInfo(zuRcEsc(L("主题场景运行出错（", "The theme scene failed (") + fault + L("）。可在 ⚙ → 主题 里重新应用，或切回原生。", "). Re-apply it under ⚙ → Theme, or switch back to native.")), true);
    if (v.kind === "loading") return zuRcTipInfo(L("正在读取主题诊断…", "Reading theme diagnostics…"));
    if (v.kind === "error") return zuRcTipInfo(zuRcEsc(L("读取主题诊断失败：", "Could not read theme diagnostics: ") + zuRcTipThemeErrText(v.s.err)), true);
    if (v.kind === "idle") return zuRcTipInfo(L("主题包还没有在这个窗口里跑起来，暂无可读的诊断。", "The theme pack is not running in this window yet; nothing to read."), true);
    var snap = v.snap, s = v.s, d = s.diag, th = d.theme || {}, sc = d.scene || null, i, c, list, px = 0;
    /* A10 F7 回退：会话状态不可用时数据面按旧单入口放行（kind=ok）但没有实例记录（instance=null）——此前裸读
     * v.instance.mode 抛 TypeError，页签停在「正在读取主题诊断…」。实例对不上：主题取 activeIds[0]、不打试用标、不读画布。
     * 变量名刻意不叫 inst：下方「实例」分节的行循环用 var inst（函数作用域，同名即同一个变量），多实例并存时会把
     * 样本实例记录覆写成末行实例，画布背板像素就按错实例读。 */
    var sInst = v.instance || null;
    var trial = !!(sInst && sInst.mode === "trial");
    var activeIds = typeof zuRcThemeIds === "function" ? zuRcThemeIds(snap) : (snap && Array.isArray(snap.activeThemeIds) ? snap.activeThemeIds : []);
    var themeId = (sInst && sInst.themeId) || activeIds[0] || "builtin.native";
    var lock = !trial && snap && snap.locks && Object.prototype.hasOwnProperty.call(snap.locks, themeId) ? snap.locks[themeId] : null;
    var paused = s.fps !== null ? s.fps < 0.5 : s.paused === true;   /* 已暂停：有效两拍帧数不动（fps 归未知但页签仍显示「已暂停」） */
    /* 头行：主题 · 版本（＋试用实例标记）；上一次读取失败时样本照留，挂一条提示 */
    var h = '<div class="zu-rc-kv"><span>' + zuRcEsc(L("主题", "Theme")) + '</span><b>' + zuRcEsc(themeId + (lock && lock.version ? " · " + lock.version : "")) +
      (trial ? ' <span class="zu-rc-tag">' + zuRcEsc(L("试用实例", "trial instance")) + "</span>" : "") + "</b></div>";
    if (s.err) h += zuRcTipInfo(zuRcEsc(L("最近一次读取失败（", "The last read failed (") + zuRcTipThemeErrText(s.err) + L("）；下面是上一次读到的样本。", "); showing the previous sample.")), true);
    /* IF-v1 §3.3（Theme Engine 2.1）：按实例一行——三包并存时各自的帧率／耗时／读取错误互不串行；只有一个实例时
     * 沿用下方详卡，不重复。实例的版本号取会话状态（按实例 id 对上），试用实例打标。 */
    if (v.rows && v.rows.length > 1) {
      var il = v.sess && v.sess.instances || [], k, rw, inst, name, val;
      h += zuRcTipSec(zuRcEsc(L("实例", "Instances")));
      for (k = 0; k < v.rows.length; k++) {
        rw = v.rows[k]; inst = null;
        for (i = 0; i < il.length; i++) if (il[i] && il[i].id === rw.instance) inst = il[i];
        name = zuRcEsc(rw.themeId + (inst && inst.version ? " · " + inst.version : "")) +
          (rw.mode === "trial" ? ' <span class="zu-rc-tag">' + zuRcEsc(L("试用实例", "trial instance")) + "</span>" : "");
        val = rw.err ? zuRcEsc(zuRcTipThemeErrText(rw.err)) : zuRcEsc((rw.fps === null ? (rw.paused ? L("已暂停", "paused") : "—") : Math.round(rw.fps) + " fps") + (rw.cost === null ? "" : " · " + zuRcFmtMs(rw.cost)));
        h += zuRcTipKv(name, val, rw.err ? "zu-rc-yellow" : "");
      }
    }
    /* 三卡：帧率（包内帧计数在相邻两次采样间的差分）/ 场景耗时（最近一帧的抽样滑动平均；配色预算＝阶梯的目标刷新周期，
     * 黄线取阶梯自己的「场景占一帧四分之一」口径）/ 质量档位（自动降档才染黄，平衡策略的起点不染） */
    var budget = 1000 / 60;
    var fpsTxt = paused ? L("已暂停", "paused") : s.fps === null ? "—" : Math.round(s.fps) + " fps";
    var fpsCls = s.fps === null || paused ? "zu-rc-dim" : s.fps >= 50 ? "zu-rc-green" : s.fps >= 25 ? "zu-rc-yellow" : "zu-rc-red";
    var costCls = s.cost === null ? "zu-rc-dim" : s.cost >= budget ? "zu-rc-red" : s.cost >= budget * 0.25 ? "zu-rc-yellow" : "zu-rc-green";
    var tierKey = sc && typeof sc.qualityTier === "number" ? ZU_RC_TIP_THEME_TIERS[sc.qualityTier] || null : null;
    var tierCls = !tierKey ? "zu-rc-dim" : /^budget_/.test(String(sc.qualityReason || "")) ? "zu-rc-yellow" : "zu-rc-blue";
    /* 卡片副标一行不换行（.s 是 nowrap＋省略号，卡内宽约 118px≈11 个汉字）：文案压到一行放得下（内置浏览器实测：长的被截成「相邻两…」） */
    var cards = '<div class="zu-rc-statgrid">' +
      zuRcTipStat(zuRcEsc(L("帧率", "Frame rate")), zuRcEsc(fpsTxt), zuRcEsc(L("包内帧计数差分", "frame-counter delta")), fpsCls) +
      zuRcTipStat(zuRcEsc(L("场景耗时", "Scene cost")), zuRcEsc(s.cost === null ? "—" : zuRcFmtMs(s.cost)), zuRcEsc(L("预算 ", "budget ") + budget.toFixed(1) + "ms"), costCls) +
      zuRcTipStat(zuRcEsc(L("质量档位", "Quality tier")), zuRcEsc(tierKey ? zuRcTipThemeWord(tierKey) : "—"),
        zuRcEsc(sc && sc.qualityReason != null ? zuRcTipThemeWord(sc.qualityReason) : L("包未提供", "not provided")), tierCls, null, "zu-rc-statwrap") +
      "</div>";
    function num(v2) { return typeof v2 === "number" ? zuRcFmtInt(v2) : "—"; }
    var rows = zuRcTipSec(zuRcEsc(L("渲染", "Rendering"))) +
      zuRcTipKv(zuRcEsc(L("后端", "Backend")), zuRcEsc(sc && sc.backend ? zuRcTipThemeBackend(sc.backend) : "—")) +
      /* 单向转义：档位词与回落原因各自转义，副标的 <span> 是自己拼的标记、不能整段再转义（第 1 轮审查补锁用例抓到的双转义：回落原因会显示成字面标签） */
      zuRcTipKv(zuRcEsc(L("雪花绘制", "Flake path")), sc && sc.flakePath ? zuRcEsc(zuRcTipThemeWord(sc.flakePath)) +
        (sc.flakePathFallback ? ' <span class="zu-rc-sub">' + zuRcEsc(String(sc.flakePathFallback)) + "</span>" : "") : "—") +
      zuRcTipKv(zuRcEsc(L("性能模式", "Performance mode")), zuRcEsc(snap.runtime && snap.runtime.quality ? zuRcTipThemeWord(snap.runtime.quality) : "—")) +
      zuRcTipKv(zuRcEsc(L("外观", "Appearance")), zuRcEsc(th.appearance ? zuRcTipThemeWord(th.appearance) : "—"));
    /* 负载段只有带场景统计的后端才有（snowtale 的 Pixi 后端经 __raxSceneStats；Canvas2D 回落与 frostrink 不提供） */
    if (sc) {
      rows += zuRcTipSec(zuRcEsc(L("负载", "Load"))) +
        zuRcTipKv(zuRcEsc(L("雪花", "Flakes")), zuRcEsc(typeof sc.totalFlakes === "number" ? num(sc.totalFlakes) + (typeof sc.visibleFlakes === "number" ? L(" · 可见 ", " · visible ") + num(sc.visibleFlakes) : "") : "—")) +
        zuRcTipKv(zuRcEsc(L("积雪上传", "Pile uploads")), zuRcEsc(s.upRate === null && s.upBytes === null ? "—" :
          (s.upRate === null ? "—" : num(s.upRate) + L(" 次/s", "/s")) + (s.upBytes === null ? "" : " · " + zuRcFmtRate(s.upBytes)))) +
        zuRcTipKv(zuRcEsc(L("累计帧", "Frames drawn")), zuRcEsc(num(sc.frames)));
    }
    /* 画布背板像素从共享 DOM 现读（两个世界同一份 DOM）：背板像素是显存占用的主项，包的计数器只给个数 */
    if (sInst && /^[0-9a-f]{32}$/.test(sInst.id)) {
      try {
        list = document.querySelectorAll('.zu-theme-layer[data-zu-theme-instance="' + sInst.id + '"] canvas');
        for (i = 0; i < list.length; i++) { c = list[i]; px += (Number(c.width) || 0) * (Number(c.height) || 0); }
      } catch (e) { px = 0; }
    }
    rows += zuRcTipSec(zuRcEsc(L("资源", "Resources"))) +
      zuRcTipKv(zuRcEsc(L("画布", "Canvases")), zuRcEsc(typeof th.canvases === "number" ? num(th.canvases) + (px > 0 ? " · " + (px / 1e6).toFixed(1) + " MP" : "") : "—")) +
      zuRcTipKv(zuRcEsc(L("纹理", "Textures")), zuRcEsc(num(th.textures))) +
      zuRcTipKv(zuRcEsc(L("监听器 / 定时器", "Listeners / timers")), zuRcEsc(typeof th.listeners === "number" && typeof th.tickers === "number" ? num(th.listeners) + " / " + num(th.tickers) : "—")) +
      zuRcTipKv(zuRcEsc(L("音频上下文", "Audio contexts")), zuRcEsc(num(th.audioContexts)));
    rows += zuRcTipSec(zuRcEsc(L("状态", "Status"))) +
      zuRcTipKv(zuRcEsc(L("阶段", "Phase")), zuRcEsc(th.phase ? zuRcTipThemeWord(th.phase) : "—")) +
      zuRcTipKv(zuRcEsc(L("场景", "Scene")), zuRcEsc(th.scene !== null && th.scene !== undefined && th.scene !== "" ? zuRcTipThemeWord(th.scene) +
        (th.sceneReason ? " · " + zuRcTipThemeWord(th.sceneReason) : "") : "—"), th.phase === "degraded" || th.scene === "degraded" || th.scene === "failed" ? "zu-rc-yellow" : "");
    if (th.dropped > 0) rows += zuRcTipKv(zuRcEsc(L("丢弃的未知消息", "Dropped unknown msgs")), zuRcEsc(num(th.dropped)), "zu-rc-yellow");
    return h + cards + rows + '<div class="zu-rc-note">' + zuRcEsc(L("约每秒经主进程只读一次主题包的诊断钩子，不改主题设置；帧耗时分位与掉帧率只在主题调试模式暴露，这里只有最近帧抽样。",
      "Reads the theme pack's read-only diagnostics about once a second via the main process and never touches theme settings; frame-time percentiles and the drop ratio exist only in the theme's debug mode, so this is a sampled last frame.")) + "</div>";
  }

  /* ---------- 渲染（签名幂等 + 保留滚动/焦点/交互态） ---------- */
  function zuRcTipTabs() {
    var all = [["overview", L("总览", "Overview")], ["system", L("系统", "System")], ["electron", L("应用", "App")],
      ["plugin", L("插件", "Plugin")], ["performance", L("性能", "Performance")], ["theme", L("主题", "Theme")], ["diagnostics", L("诊断", "Diagnostics")]];
    var sc = zuRcTipScopes(), out = [], i;
    for (i = 0; i < all.length; i++) {
      if (["system", "electron", "plugin"].indexOf(all[i][0]) >= 0 && sc.map(function (s) { return s.id; }).indexOf(all[i][0]) < 0) continue;
      out.push(all[i]);
    }
    return out;
  }
  /* 默认 Tab：仅 C 皮肤（单范围切换）跟随当前范围；A/B（融合双范围）一律总览（plans/01） */
  function zuRcTipDefaultTab() {
    var cfg = zuRcCfg();
    if (cfg.skin !== "C") return "overview";
    var ids = zuRcTipTabs().map(function (t) { return t[0]; });
    if (ids.indexOf(cfg.activeScope) >= 0) return cfg.activeScope;
    return "overview";
  }
  function zuRcTipBodyHtml() {
    if (typeof zuRcStoreView !== "function" || typeof zuRcMetricDef !== "function") {
      return zuRcTipInfo(L("资源中心模块未加载（分片缺失）。", "Resource center modules are not loaded."), true);
    }
    if (ZU_RC_TIP_TAB === "system") return zuRcTipSystem();
    if (ZU_RC_TIP_TAB === "electron") return zuRcTipElectron();
    if (ZU_RC_TIP_TAB === "plugin") return zuRcTipPlugin();
    if (ZU_RC_TIP_TAB === "performance") return zuRcTipPerf();
    if (ZU_RC_TIP_TAB === "theme") return zuRcTipTheme();
    if (ZU_RC_TIP_TAB === "diagnostics") return zuRcTipDiag();
    return zuRcTipOverview();
  }
  function zuRcTipShellHtml() {
    var st = zuRcTipStatus(), tabs = zuRcTipTabs(), i;
    if (!tabs.some(function (t) { return t[0] === ZU_RC_TIP_TAB; })) ZU_RC_TIP_TAB = "overview";
    var tabsHtml = "";
    for (i = 0; i < tabs.length; i++) {
      tabsHtml += '<button type="button" class="zu-rc-tab" role="tab" data-zu-rc-tab="' + tabs[i][0] + '" aria-selected="' + (ZU_RC_TIP_TAB === tabs[i][0]) + '">' + zuRcEsc(tabs[i][1]) + "</button>";
    }
    var staleNow = st.w === L("数据过期", "Data stale"), age = staleNow ? zuRcTipLastAge() : null;
    var foot = age != null
      ? L("最后样本 ", "last sample ") + zuRcTipAge(age) + L(" 前", " ago")
      : L("本地", "Local") + " · " + Math.round(zuRcCfg().intervalMs / 1000) + "s / " + Math.round(zuRcCfg().diskIntervalMs / 1000) + "s";
    return "<style>" + ZU_RC_TIP_STYLE + "</style>" +
      '<div class="zu-rc-head">' + zuRcIcon("activity") +
      '<span class="zu-rc-title">' + zuRcEsc(L("资源与性能监控", "Resources & performance")) + "</span>" +
      '<span class="zu-rc-status ' + st.c + '"><i class="zu-rc-dot"></i>' + zuRcEsc(st.w) + "</span>" +
      '<button type="button" class="zu-rc-ib" data-zu-rc-pin aria-label="' + zuRcEsc(ZU_RC_TIP_PIN ? L("取消固定", "Unpin") : L("固定查看", "Pin")) + '" title="' + zuRcEsc(ZU_RC_TIP_PIN ? L("取消固定", "Unpin") : L("固定查看", "Pin")) + '"' + (ZU_RC_TIP_PIN ? ' style="color:#82aaff"' : "") + ">" + zuRcIcon("pin") + "</button>" +
      '<button type="button" class="zu-rc-ib" data-zu-rc-settings aria-label="' + zuRcEsc(L("资源与性能中心设置", "Resource center settings")) + '" title="' + zuRcEsc(L("设置", "Settings")) + '">' + zuRcIcon("settings") + "</button>" +
      '<button type="button" class="zu-rc-ib" data-zu-rc-close aria-label="' + zuRcEsc(L("关闭", "Close")) + '" title="' + zuRcEsc(L("关闭", "Close")) + '">' + zuRcIcon("x") + "</button>" +
      "</div>" +
      '<div class="zu-rc-tabs" role="tablist" aria-label="' + zuRcEsc(L("资源详情", "Resource details")) + '">' + tabsHtml + "</div>" +
      '<div class="zu-rc-body' + (ZU_RC_TIP_TAB === "diagnostics" ? " zu-rc-body-diag" : "") + '">' + zuRcTipBodyHtml() + "</div>" +
      '<div class="zu-rc-foot"><span data-zu-rc-foot-meta>' + zuRcEsc(foot) + '</span><span>·</span><span data-zu-rc-foot-qual>' + zuRcEsc(zuRcTipQuality()) + '</span><button type="button" data-zu-rc-report>' + zuRcEsc(L("诊断报告", "Diagnostics report")) + " " + zuRcIcon("right") + "</button></div>";
  }
  function zuRcTipSyncChrome() {
    if (!ZU_RC_TIP || !ZU_RC_TIP_OPEN) return;
    var st = zuRcTipStatus();
    var stEl = ZU_RC_TIP.querySelector(".zu-rc-status");
    var changed = false;
    if (stEl) {
      var stCls = "zu-rc-status " + st.c;
      var stHtml = '<i class="zu-rc-dot"></i>' + zuRcEsc(st.w);
      if (stEl.className !== stCls) { stEl.className = stCls; changed = true; }
      if (stEl.innerHTML !== stHtml) { stEl.innerHTML = stHtml; changed = true; }
    }
    var staleNow = st.w === L("数据过期", "Data stale"), age = staleNow ? zuRcTipLastAge() : null;
    var foot = age != null
      ? L("最后样本 ", "last sample ") + zuRcTipAge(age) + L(" 前", " ago")
      : L("本地", "Local") + " · " + Math.round(zuRcCfg().intervalMs / 1000) + "s / " + Math.round(zuRcCfg().diskIntervalMs / 1000) + "s";
    var fMeta = ZU_RC_TIP.querySelector("[data-zu-rc-foot-meta]");
    if (fMeta) {
      var fmHtml = zuRcEsc(foot);
      if (fMeta.innerHTML !== fmHtml) { fMeta.innerHTML = fmHtml; changed = true; }
    }
    var fQual = ZU_RC_TIP.querySelector("[data-zu-rc-foot-qual]");
    if (fQual) {
      var fqHtml = zuRcEsc(zuRcTipQuality());
      if (fQual.innerHTML !== fqHtml) { fQual.innerHTML = fqHtml; changed = true; }
    }
    if (changed) ZU_RC_TIP.__zuTipSig = "";
  }
  function zuRcTipLight() {
    var lite = false;
    try { lite = !!(ZU_RC_TIP && ZU_RC_TIP.ownerDocument && ZU_RC_TIP.ownerDocument.querySelector(".zusage-root.zu-light")); } catch (e) { lite = false; }
    if (lite && !ZU_RC_TIP.getAttribute("data-zusage-light")) ZU_RC_TIP.setAttribute("data-zusage-light", "1");
    else if (!lite && ZU_RC_TIP.getAttribute("data-zusage-light")) ZU_RC_TIP.removeAttribute("data-zusage-light");
  }
  /* 焦点在 tip 内时哪些重建可以落（规格 resource-center-ui.md「Tooltip 重建与焦点的规则」）：
   * - 用户动作（点页签 / 图钉 / 时段 / 事件行、改下拉框、API 切页签）一律重建。鼠标点按钮会让按钮拿到焦点，
   *   连它自己触发的重建也冻住的话页签永远切不过去（2026-11-29 用户真机手点才发现；验收脚本切页签走 API，
   *   七轮都没测到真实点击）。
   * - 后台刷新（年龄心跳 / store 通知）只在焦点落在表单控件上时冻结，免得冲掉正开着的下拉框或正在输入的内容
   *   （失焦后下一次刷新再落）；焦点在按钮这类控件上时照常重建——否则鼠标点过一次页签，数据就再也不刷新。
   * 重建后把焦点还给同一个控件（按 data-zu-rc-* 键归位），键盘用户不丢焦点。
   * 按下保活（v502，规格 resource-center-ui.md §G「按下期间不重建」）：指针在 tip 内按下到松开之间，后台刷新不重建——
   * 重建会把按下的那个按钮换掉，mouseup 落在新节点上、与 mousedown 的目标没有共同祖先，click 不派发，这一下点击
   * 就被吞掉（2026-11-30 夹具全量 S20 偶发红：应用页的运行时长每秒变一次，等于每秒重建一次，按住 40ms 的窗口里
   * 正好落了一次）。压下的刷新在松开 / 取消后的下一拍补上（setTimeout 排在紧随 mouseup 的 click 之后）；用户动作
   * 触发的重建不受此限。按下超过 10 秒按已松开处理：mouseup 丢失时不至于永久停刷新。 */
  var ZU_RC_TIP_FOCUS_KEYS = ["data-zu-rc-tab", "data-zu-rc-pin", "data-zu-rc-period", "data-zu-rc-event", "data-zu-rc-evgroup", "data-zu-rc-diagmore", "data-zu-rc-retry",
    "data-zu-rc-diag-pause", "data-zu-rc-diag-resume",
    "data-zu-rc-ff-setup", "data-zu-rc-ff-test",
    "data-zu-rc-report", "data-zu-rc-settings", "data-zu-rc-close", "data-zu-rc-trendmetric", "data-zu-rc-diagfilter", "data-zu-rc-sort"];
  function zuRcTipFocusKeyOf(el) {
    if (!el || typeof el.hasAttribute !== "function") return null;
    for (var i = 0; i < ZU_RC_TIP_FOCUS_KEYS.length; i++) {
      if (el.hasAttribute(ZU_RC_TIP_FOCUS_KEYS[i])) return { k: ZU_RC_TIP_FOCUS_KEYS[i], v: el.getAttribute(ZU_RC_TIP_FOCUS_KEYS[i]) };
    }
    return null;
  }
  function zuRcTipFocusEl(el) {
    if (!el || typeof el.focus !== "function") return;
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) { } }
  }
  function zuRcTipFocusRestore(key) {
    if (!key || !ZU_RC_TIP) return;
    /* 键名取自固定白名单，可直接拼选择器；键值逐个比对，不拼进选择器（事件行的键含任意字符） */
    var all = ZU_RC_TIP.querySelectorAll("[" + key.k + "]"), i;
    for (i = 0; i < all.length; i++) {
      if (all[i].getAttribute(key.k) === key.v) {
        if (all[i].hasAttribute && all[i].hasAttribute("hidden")) {
          var fb = ZU_RC_TIP.querySelector("[data-zu-rc-diag-pause]");
          if (fb) zuRcTipFocusEl(fb);
          return;
        }
        zuRcTipFocusEl(all[i]);
        return;
      }
    }
  }
  function zuRcTipRender(reset, user, anchorEvtKey) {
    if (!ZU_RC_TIP || !ZU_RC_TIP_OPEN) return;
    var bodyEl = ZU_RC_TIP.querySelector(".zu-rc-body");
    var scroll = reset ? 0 : (bodyEl ? (bodyEl.scrollTop || 0) : 0);
    var active = null, focusInside = false, focusKey = null, focusField = false;
    try { active = ZU_RC_TIP.ownerDocument.activeElement; } catch (e) { active = null; }
    if (active && ZU_RC_TIP.contains && ZU_RC_TIP.contains(active)) {
      focusInside = true;
      focusKey = zuRcTipFocusKeyOf(active);
      var atag = String(active.tagName || "").toUpperCase();
      focusField = atag === "SELECT" || atag === "INPUT" || atag === "TEXTAREA" || active.isContentEditable === true;
    }
    var isDiag = ZU_RC_TIP_TAB === "diagnostics";
    var sameDiagDom = isDiag && ZU_RC_TIP.__zuTipTab === "diagnostics" && !!bodyEl && !!bodyEl.querySelector("[data-zu-rc-diag-head]");
    if (isDiag) {
      if (reset) {
        ZU_RC_TIP_DIAG_SCROLL_PIN = false;
        if (!ZU_RC_TIP_DIAG_MANUAL && !ZU_RC_TIP_EVTKEY) zuRcTipDiagRelease();
      } else if (sameDiagDom) {
        ZU_RC_TIP_DIAG_SCROLL_PIN = scroll > ZU_RC_DIAG_SCROLL_PX;
        var selecting = !user && zuRcTipHasSelection(bodyEl);
        var pressing = !user && !!(ZU_RC_TIP_DIAG_PRESS_AT && (Date.now() - ZU_RC_TIP_DIAG_PRESS_AT < 1500));
        if (ZU_RC_TIP_DIAG_SCROLL_PIN || ZU_RC_TIP_DIAG_MANUAL || ZU_RC_TIP_EVTKEY || ZU_RC_TIP_GRPKEY || selecting) {
          zuRcTipDiagFreeze();
        } else if (!pressing) {
          zuRcTipDiagRelease();
        }
        /* 浏览冻结或点击按压期间：后台刷新只原地更新状态条与头脚，绝不销毁 .zu-rc-body */
        if (!user && (zuRcTipDiagIsHeld() || selecting || pressing)) {
          var curTabs = zuRcTipTabs();
          var domTabs = ZU_RC_TIP.querySelectorAll('[role="tab"]');
          if (domTabs.length === curTabs.length) {
            zuRcTipDiagSyncBar();
            zuRcTipSyncChrome();
            zuRcTipLight();
            return;
          }
        }
      }
    }
    var anchorOffset = null;
    if (isDiag && !reset && anchorEvtKey && bodyEl) {
      var oldAnchor = zuRcTipFindEvtBtn(bodyEl, anchorEvtKey);
      if (oldAnchor) {
        try { anchorOffset = oldAnchor.getBoundingClientRect().top - bodyEl.getBoundingClientRect().top; } catch (eA1) { anchorOffset = null; }
      }
    }
    ZU_RC_TIP_DIAG_STAGE = null;
    ZU_RC_TIP_DIAG_STAGE_TOTAL = 0;
    var html = zuRcTipShellHtml();
    ZU_RC_TIP.__zuTipSig = ZU_RC_TIP.__zuTipSig || "";
    if (html === ZU_RC_TIP.__zuTipSig) {
      if (isDiag && ZU_RC_TIP_DIAG_STAGE) {
        ZU_RC_TIP_DIAG_LAST = ZU_RC_TIP_DIAG_STAGE;
        ZU_RC_TIP_DIAG_LAST_TOTAL = ZU_RC_TIP_DIAG_STAGE_TOTAL;
      }
      ZU_RC_TIP_DIAG_STAGE = null;
      ZU_RC_TIP_DIAG_STAGE_TOTAL = 0;
      zuRcTipLight();
      return;
    }   /* 内容签名不变不重建 */
    if (focusInside && !user && focusField) {
      /* 中止写入 DOM：丢弃暂存快照，确保 LAST 始终与屏幕上实际 DOM 严格一致（M1） */
      ZU_RC_TIP_DIAG_STAGE = null;
      ZU_RC_TIP_DIAG_STAGE_TOTAL = 0;
      return;
    }   /* 后台刷新不冲表单控件 */
    if (!user && ZU_RC_TIP_PRESS && Date.now() - ZU_RC_TIP_PRESS < 10000) { ZU_RC_TIP_DEFER = true; return; }   /* v710（原 v502）按下期间不换掉按下的节点：重建会把按下的按钮换掉，mouseup 落在新节点上、与 mousedown 目标无共同祖先，click 不派发——这一下点击就被吞掉；压下的刷新在松开/取消后的下一拍补上，按下超 10s 按已松开处理 */
    ZU_RC_TIP.innerHTML = html;
    ZU_RC_TIP.__zuTipSig = html;
    ZU_RC_TIP.__zuTipTab = ZU_RC_TIP_TAB;
    if (isDiag && !user) ZU_RC_TIP_DIAG_BG_AT = Date.now();   /* v728：诊断页后台整卡重建计时（后台刷新合并的基点） */
    if (isDiag && ZU_RC_TIP_DIAG_STAGE) {
      ZU_RC_TIP_DIAG_LAST = ZU_RC_TIP_DIAG_STAGE;
      ZU_RC_TIP_DIAG_LAST_TOTAL = ZU_RC_TIP_DIAG_STAGE_TOTAL;
    }
    ZU_RC_TIP_DIAG_STAGE = null;
    ZU_RC_TIP_DIAG_STAGE_TOTAL = 0;
    var nb = ZU_RC_TIP.querySelector(".zu-rc-body");
    if (nb && scroll) { try { nb.scrollTop = scroll; } catch (e) { } }
    if (nb && anchorOffset !== null && anchorEvtKey) {
      var newAnchor = zuRcTipFindEvtBtn(nb, anchorEvtKey);
      if (newAnchor) {
        try {
          var delta = (newAnchor.getBoundingClientRect().top - nb.getBoundingClientRect().top) - anchorOffset;
          if (delta) nb.scrollTop = Math.max(0, (nb.scrollTop || 0) + delta);
        } catch (eA2) { }
      }
    }
    if (focusKey) zuRcTipFocusRestore(focusKey);
    zuRcTipLight();
    zuRcTipPlace();
  }
  function zuRcTipPlace() {
    if (!ZU_RC_TIP || !ZU_RC_TIP_OPEN || !ZU_RC_TIP_ANCHOR) return;
    try {
      if (!ZU_RC_TIP_ANCHOR.isConnected) return;
      var r = ZU_RC_TIP_ANCHOR.getBoundingClientRect();
      var w = ZU_RC_TIP.offsetWidth, h = ZU_RC_TIP.offsetHeight;
      var vw = window.innerWidth, vh = window.innerHeight;
      var x = Math.max(8, Math.min(vw - w - 8, r.right - w));
      var y = Math.min(vh - 40, r.bottom + 7);   /* 锚点（顶栏）下方 */
      ZU_RC_TIP.style.left = Math.round(x) + "px";
      ZU_RC_TIP.style.top = Math.round(y) + "px";
    } catch (e) { try { FATAL.rcTipErr = String((e && e.message) || e); } catch (e2) { } }
  }

  /* ---------- 打开 / 关闭 / 保活 ---------- */
  function zuRcTipEnsure() {
    if (ZU_RC_TIP && ZU_RC_TIP.isConnected) return ZU_RC_TIP;
    ZU_RC_TIP = document.createElement("div");
    ZU_RC_TIP.className = "tip zu-rc-tip";
    ZU_RC_TIP.setAttribute("role", "dialog");
    ZU_RC_TIP.setAttribute("aria-label", L("资源与性能监控", "Resources & performance"));
    document.body.appendChild(ZU_RC_TIP);
    ZU_RC_TIP.addEventListener("mouseenter", zuRcTipOnEnter);
    ZU_RC_TIP.addEventListener("mouseleave", zuRcTipOnLeave);
    ZU_RC_TIP.addEventListener("click", zuRcTipOnTap);
    ZU_RC_TIP.addEventListener("change", zuRcTipOnChange);
    ZU_RC_TIP.addEventListener("scroll", zuRcTipOnScroll, { capture: true, passive: true });
    ZU_RC_TIP.addEventListener("pointerdown", zuRcTipOnTipDown, true);
    return ZU_RC_TIP;
  }
  function zuRcTipWire() {
    if (ZU_RC_TIP_WIRED) return;
    ZU_RC_TIP_WIRED = true;
    document.addEventListener("pointerdown", zuRcTipOnDown, true);
    document.addEventListener("pointerup", zuRcTipOnUp, true);
    document.addEventListener("pointercancel", zuRcTipOnUp, true);
    document.addEventListener("keydown", zuRcTipOnKey, true);
    if (typeof zuRcStoreSubscribe === "function") {
      zuRcStoreSubscribe(zuRcTipRefresh);
      ZU_RC_TIP_SUB = true;
    }
  }
  function zuRcTipUnwire() {
    if (!ZU_RC_TIP_WIRED) return;
    ZU_RC_TIP_WIRED = false;
    document.removeEventListener("pointerdown", zuRcTipOnDown, true);
    document.removeEventListener("pointerup", zuRcTipOnUp, true);
    document.removeEventListener("pointercancel", zuRcTipOnUp, true);
    document.removeEventListener("keydown", zuRcTipOnKey, true);
    if (ZU_RC_TIP_SUB && typeof zuRcStoreUnsubscribe === "function") { try { zuRcStoreUnsubscribe(zuRcTipRefresh); } catch (e) { } }
    ZU_RC_TIP_SUB = false;
  }
  /* 停留期间年龄走动：仅打开期间存在的 1s 心跳驱动重渲染（签名幂等：foot 年龄与过期子行文案不变时不写 DOM）。
   * 用 setTimeout 自续约而不是 setInterval——不新增 interval（轮播分片的「零新增 interval」源码契约覆盖本区段），
   * 且每拍结算后句柄即清零，关闭 / dispose / stale 时下一拍不再续约。 */
  /* 规则 21 的隐藏判定：整源里走 00 分片的 zuDocHidden，切片沙箱里缺席时就地判（与 05-perf-observe 同款） */
  function zuRcTipDocHidden() {
    try {
      if (typeof zuDocHidden === "function") return zuDocHidden() === true;
      return typeof document !== "undefined" && !!document && document.hidden === true;
    } catch (e) { return false; }
  }
  /* 主题页签的数据面（05-resmon-theme 分片，v852）：进页签即开采样，离页签／关闭／销毁即停；分片缺席（切片沙箱）时静默 */
  function zuRcTipThemeSync() {
    try {
      if (ZU_RC_TIP_OPEN && ZU_RC_TIP_TAB === "theme" && !zuRcTipMobile()) { if (typeof zuRcThemeEnter === "function") zuRcThemeEnter(); }
      else if (typeof zuRcThemeLeave === "function") zuRcThemeLeave();
    } catch (e) { }
  }
  function zuRcTipThemeTick() {
    try { if (typeof zuRcThemeTick === "function") zuRcThemeTick(); } catch (e) { }
  }
  function zuRcTipAgeStart() {
    if (ZU_RC_TIP_AGE_T || typeof setTimeout !== "function") return;
    ZU_RC_TIP_AGE_T = setTimeout(function () {
      ZU_RC_TIP_AGE_T = 0;
      if (!ZU_RC_TIP_OPEN || stale() || zuRcTipMobile()) return;
      /* 规则 21：文档隐藏时不重渲染——「最后样本 Ns 前」每秒都变，签名幂等挡不住，
       * 固定打开的详情卡在窗口隐藏后会一直写 DOM；隐藏期只续约（定时器拓扑不变），切回可见后下一拍照常渲染 */
      if (!zuRcTipDocHidden()) {
        if (ZU_RC_TIP_TAB === "theme") zuRcTipThemeTick();   /* 主题页签搭这拍采样：隐藏期零请求，切回可见自然续上 */
        try { if (zuRcTipBgDue()) zuRcTipRender(false); } catch (e) { return; }
      }
      zuRcTipAgeStart();
    }, 1000);
    if (ZU_RC_TIP_AGE_T && typeof ZU_RC_TIP_AGE_T.unref === "function") ZU_RC_TIP_AGE_T.unref();
  }
  /* 诊断页后台刷新合并（v728）：非用户触发的整卡重建（store 通知 / 年龄心跳）在诊断页至多每
   * ZU_RC_TIP_DIAG_BG_IV 一次——距上次后台重建不足一个间隔的刷新排到尾沿定时器（同时最多一个），到点一次补齐。
   * 打开后首次立即；用户动作（点页签 / 展开 / 筛选 / 恢复 / 显示更早）不经此门。
   * 冻结态（下滚 / 展开 / 手动暂停）的刷新本就只原地更新状态条、不整卡重建，同样不经此门（待查看计数即时）。
   * 新增定时器的隐藏期口径：窗口隐藏时尾沿到点不渲染（与心跳同款），留给切回可见后的下一次心跳。 */
  function zuRcTipBgDue() {
    if (ZU_RC_TIP_TAB !== "diagnostics" || zuRcTipDiagIsHeld()) return true;
    var wait = ZU_RC_TIP_DIAG_BG_IV - (Date.now() - ZU_RC_TIP_DIAG_BG_AT);
    if (wait <= 0) return true;
    if (wait > ZU_RC_TIP_DIAG_BG_IV) wait = ZU_RC_TIP_DIAG_BG_IV;   /* 系统时钟回拨不让合并窗变长 */
    if (!ZU_RC_TIP_DIAG_BG_T) {
      ZU_RC_TIP_DIAG_BG_T = setTimeout(function () {
        ZU_RC_TIP_DIAG_BG_T = 0;
        if (!ZU_RC_TIP_OPEN || stale() || zuRcTipMobile() || zuRcTipDocHidden()) return;
        try { zuRcTipRender(false); } catch (e) { }
      }, wait);
    }
    return false;
  }
  function zuRcTipBgStop() {
    if (ZU_RC_TIP_DIAG_BG_T) { try { clearTimeout(ZU_RC_TIP_DIAG_BG_T); } catch (e) { } ZU_RC_TIP_DIAG_BG_T = 0; }
  }
  function zuRcTipAgeStop() {
    if (ZU_RC_TIP_AGE_T) { try { clearTimeout(ZU_RC_TIP_AGE_T); } catch (e) { } ZU_RC_TIP_AGE_T = 0; }
  }
  function zuRcTipShow(anchor, tab, metricId, pin) {
    if (zuRcTipMobile() || !zuRcTipMasterOn()) return;
    if (typeof window === "undefined" || !document || !document.body) return;
    if (!anchor || !anchor.isConnected) return;
    zuRcTipEnsure();
    zuRcTipWire();
    ZU_RC_TIP_ANCHOR = anchor;
    ZU_RC_TIP_PIN = !!pin;
    ZU_RC_TIP_HOVER = !pin;
    ZU_RC_TIP_METRIC = metricId || "";
    var wasOpen = ZU_RC_TIP_OPEN, prevTab = ZU_RC_TIP_TAB;
    ZU_RC_TIP_TAB = tab || zuRcTipDefaultTab();
    var tabs = zuRcTipTabs();
    if (!tabs.some(function (t) { return t[0] === ZU_RC_TIP_TAB; })) ZU_RC_TIP_TAB = "overview";
    if (!wasOpen || prevTab !== ZU_RC_TIP_TAB) zuRcTipDiagReset();
    clearTimeout(ZU_RC_TIP_CLOSE_T);
    ZU_RC_TIP_CLOSE_T = 0;
    ZU_RC_TIP_OPEN = true;
    /* MAJOR-1：打开即申请放宽采样（details 全指标）——空闲窗口无人搭车也要立即生效；sig 去重幂等。
     * 已开着时换锚点落到不同 Tab：rc 块随 Tab 变了而 cfg 签名没变，须 force 重发（同切 Tab）。 */
    if (wasOpen && prevTab !== ZU_RC_TIP_TAB) { try { if (typeof sysmonWantRecalc === "function") sysmonWantRecalc(true); } catch (eWrF) { } }
    else { try { if (typeof sysmonWantRecalc === "function") sysmonWantRecalc(); } catch (eWr) { } }
    ZU_RC_TIP_DIAG_BG_AT = 0;   /* v728：本次打开后的首次后台刷新立即，不沿用上一轮打开的合并窗 */
    ZU_RC_TIP.__zuTipSig = "";
    zuRcTipRender(true, true);   /* 打开 / API 切页签：用户动作，不受焦点冻结 */
    ZU_RC_TIP.style.display = "flex";
    zuRcTipPlace();
    zuRcTipAgeStart();
    zuRcTipThemeSync();
  }
  /* 关闭请求：hover 打开（非固定）→ 260ms 宽限（移入浮层即取消）；固定 / Esc / 外点 → 立即 */
  function zuRcTipHide() {
    if (!ZU_RC_TIP_OPEN) return;
    if (ZU_RC_TIP_HOVER && !ZU_RC_TIP_PIN) {
      if (ZU_RC_TIP_CLOSE_T) return;
      ZU_RC_TIP_CLOSE_T = setTimeout(function () { ZU_RC_TIP_CLOSE_T = 0; zuRcTipHideNow(); }, 260);
      return;
    }
    zuRcTipHideNow();
  }
  function zuRcTipHideNow() {
    zuRcTipAgeStop();
    zuRcTipBgStop();   /* v728：关闭清被合并的诊断页后台刷新 */
    clearTimeout(ZU_RC_TIP_CLOSE_T);
    ZU_RC_TIP_CLOSE_T = 0;
    ZU_RC_TIP_PRESS = 0;
    ZU_RC_TIP_DEFER = false;
    clearTimeout(ZU_RC_TIP_REL_T);
    ZU_RC_TIP_REL_T = 0;
    ZU_RC_TIP_OPEN = false;
    /* MAJOR-1：关闭即收回放宽（details 回落）——GPU/温度/电池/进程等采集器不用等下一个无关重算 */
    try { if (typeof sysmonWantRecalc === "function") sysmonWantRecalc(); } catch (eWr2) { }
    ZU_RC_TIP_PIN = false;
    ZU_RC_TIP_HOVER = false;
    ZU_RC_TIP_ANCHOR = null;
    ZU_RC_TIP_EVTKEY = "";
    zuRcTipDiagReset();
    zuRcTipThemeSync();   /* 浮层关了：主题页签的采样一并停 */
    if (ZU_RC_TIP) ZU_RC_TIP.style.display = "none";
  }
  function zuRcTipIsOpen() { return !!ZU_RC_TIP_OPEN; }
  /* 当前激活 Tab（注册表 zuRcRcBlock 按 Tab 懒订阅用，总规格 §4.2）：未打开按总览（全范围，旧行为） */
  function zuRcTipActiveTab() { return ZU_RC_TIP_OPEN ? String(ZU_RC_TIP_TAB || "overview") : "overview"; }
  function zuRcTipWants() { return { want: !!ZU_RC_TIP_OPEN, details: !!ZU_RC_TIP_OPEN }; }
  function zuRcTipDispose() {
    zuRcTipUnwire();
    zuRcTipAgeStop();
    zuRcTipBgStop();
    clearTimeout(ZU_RC_TIP_CLOSE_T);
    ZU_RC_TIP_CLOSE_T = 0;
    ZU_RC_TIP_PRESS = 0;
    ZU_RC_TIP_DEFER = false;
    clearTimeout(ZU_RC_TIP_REL_T);
    ZU_RC_TIP_REL_T = 0;
    ZU_RC_TIP_OPEN = false;
    ZU_RC_TIP_PIN = false;
    ZU_RC_TIP_HOVER = false;
    ZU_RC_TIP_ANCHOR = null;
    ZU_RC_TIP_EVTKEY = "";
    zuRcTipDiagReset();
    zuRcTipThemeSync();   /* 销毁：主题页签的采样与看门狗一并停 */
    if (ZU_RC_TIP) {
      ZU_RC_TIP.removeEventListener("mouseenter", zuRcTipOnEnter);
      ZU_RC_TIP.removeEventListener("mouseleave", zuRcTipOnLeave);
      ZU_RC_TIP.removeEventListener("click", zuRcTipOnTap);
      ZU_RC_TIP.removeEventListener("change", zuRcTipOnChange);
      ZU_RC_TIP.removeEventListener("scroll", zuRcTipOnScroll, true);
      ZU_RC_TIP.removeEventListener("pointerdown", zuRcTipOnTipDown, true);
      try { ZU_RC_TIP.remove(); } catch (e) { }
      ZU_RC_TIP = null;
    }
  }
  function zuRcTipOnScroll(e) {
    if (!ZU_RC_TIP_OPEN || stale() || ZU_RC_TIP_TAB !== "diagnostics") return;
    var t = e && e.target;
    if (!t || !t.classList || !t.classList.contains("zu-rc-body")) return;
    var top = t.scrollTop || 0;
    if (top > ZU_RC_DIAG_SCROLL_PX) {
      ZU_RC_TIP_DIAG_SCROLL_PIN = true;
      zuRcTipDiagFreeze();
      zuRcTipDiagSyncBar();
      return;
    }
    var wasPin = ZU_RC_TIP_DIAG_SCROLL_PIN;
    ZU_RC_TIP_DIAG_SCROLL_PIN = false;
    if (wasPin && !ZU_RC_TIP_DIAG_MANUAL && !ZU_RC_TIP_EVTKEY && !ZU_RC_TIP_GRPKEY) {
      var pend = zuRcTipDiagPending();
      zuRcTipDiagRelease();
      var hadMore = ZU_RC_TIP_DIAG_MORE > 0;
      ZU_RC_TIP_DIAG_MORE = 0;   /* v728：回到实时 = 回到最近一批（与一键恢复、切筛选同款）；展开过就更列表 */
      if (pend.total > 0 || hadMore) {
        if (ZU_RC_TIP) ZU_RC_TIP.__zuTipSig = "";
        zuRcTipRender(false, false);
      } else {
        zuRcTipDiagSyncBar();
      }
    } else if (wasPin) {
      zuRcTipDiagSyncBar();
    }
  }
  function zuRcTipOnTipDown(e) {
    if (!ZU_RC_TIP_OPEN || stale() || ZU_RC_TIP_TAB !== "diagnostics") return;
    var t = e && e.target;
    if (t && t.closest && t.closest(".zu-rc-body") && !t.closest("[data-zu-rc-diag-head]")) {
      ZU_RC_TIP_DIAG_PRESS_AT = Date.now();
    }
  }
  function zuRcTipOnEnter() { clearTimeout(ZU_RC_TIP_CLOSE_T); ZU_RC_TIP_CLOSE_T = 0; }   /* 进入浮层保活 */
  function zuRcTipOnLeave() {
    if (!ZU_RC_TIP_OPEN || ZU_RC_TIP_PIN) return;
    clearTimeout(ZU_RC_TIP_CLOSE_T);
    ZU_RC_TIP_CLOSE_T = setTimeout(function () { ZU_RC_TIP_CLOSE_T = 0; zuRcTipHideNow(); }, 260);
  }
  /* 外点关闭（Esc 优先级：设置面板 > 资源中心菜单 > tooltip——有更高层浮层开着时不抢） */
  function zuRcTipOnDown(e) {
    if (!ZU_RC_TIP_OPEN || stale()) return;
    var t = e && e.target;
    if (ZU_RC_TIP.contains && t && ZU_RC_TIP.contains(t)) { ZU_RC_TIP_PRESS = Date.now(); return; }
    if (t && t.closest && t.closest(".zu-rc-root,.zu-rc-menu")) return;   /* 顶栏锚点/菜单上的点击由顶栏协议处理 */
    zuRcTipHideNow();
  }
  /* 松开 / 取消：按下期间压下的后台刷新在下一拍补上——用 setTimeout 而不是就地重建，click 紧随 mouseup 派发 */
  function zuRcTipOnUp() {
    ZU_RC_TIP_PRESS = 0;
    if (!ZU_RC_TIP_DEFER) return;
    ZU_RC_TIP_DEFER = false;
    ZU_RC_TIP_REL_T = setTimeout(function () { ZU_RC_TIP_REL_T = 0; zuRcTipRender(false); }, 0);
  }
  function zuRcTipOnKey(e) {
    if (!ZU_RC_TIP_OPEN || stale()) return;
    if (!e || e.key !== "Escape") return;
    try {
      if (document.querySelector(".zusage-panel.open")) return;   /* 设置面板优先 */
      if (document.querySelector(".zu-rc-menu")) return;          /* 顶栏菜单优先 */
    } catch (e2) { }
    zuRcTipHideNow();
  }
  function zuRcTipRefresh() {
    if (!ZU_RC_TIP_OPEN || stale() || zuRcTipMobile()) return;
    if (!zuRcTipBgDue()) return;   /* v728：诊断页 1 秒内的后续后台刷新合并到尾沿 */
    zuRcTipRender(false);
  }

  /* ---------- 设置入口：v566 统一收编到 openSettings({ section: "resmon" })（不经裸 gear.click 误 ack 待重启红点），
   * 仅无 __zuOpenSettings 的切片桩回退既有 gear.click + nav.click；子页经 05-resmon-settings 的 zuRcSetOpenSub。 */
  function zuRcTipOpenSettings(sub, focusSel) {
    try {
      if (focusSel && typeof zuRcFfFocusRemember === "function") {
        try { zuRcFfFocusRemember(document.activeElement); } catch (eFr) { }
      }
      if (sub) { try { lsSet("zusage3.resTab", sub); } catch (eLS) { } }
      var activeOwner = (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.getActive === "function")
        ? zuSettingsCoord.getActive() : null;
      var openGear = activeOwner && activeOwner.gear && activeOwner.gear.isConnected ? activeOwner.gear : null;
      if (!openGear) {
        var gears = document.querySelectorAll(".zu-gear"), i;
        for (i = 0; i < gears.length; i++) if (gears[i].isConnected) { openGear = gears[i]; break; }
      }
      var openedViaUnified = false;
      if (openGear && typeof openGear.__zuOpenSettings === "function") {
        openGear.__zuOpenSettings({ section: "resmon", focusOrigin: document.activeElement });
        openedViaUnified = true;
      }
      var panel = document.querySelector(".zusage-panel.zu-settings.open");
      if (!panel && !openedViaUnified) {
        if (openGear) openGear.click();
        panel = document.querySelector(".zusage-panel.zu-settings.open");
      }
      if (!panel) return;
      if (!openedViaUnified) {
        var nav = panel.querySelector('.zu-navitem[data-sec="resmon"]');
        if (nav && !nav.hasAttribute("aria-current")) nav.click();   /* 面板委托 → activateSettingsSec("resmon") */
        else if (nav && !focusSel) nav.focus();
      }
      if (sub && typeof zuRcSetOpenSub === "function") zuRcSetOpenSub(sub);
      if (focusSel && typeof panel.querySelector === "function") {
        var target = null;
        try { target = panel.querySelector(focusSel); } catch (eQs) { target = null; }
        if (target) {
          try { if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" }); } catch (eSv) { }
          try { if (typeof target.focus === "function") target.focus(); } catch (eFc) { }
        }
      }
    } catch (e) { try { FATAL.rcTipSettings = String((e && e.message) || e); } catch (e2) { } }
  }

  /* ---------- 交互委托：交互响应同步落地（不用 rAF 合并关键路径） ---------- */
  function zuRcTipOnTap(e) {
    if (stale() || !ZU_RC_TIP_OPEN) return;
    ZU_RC_TIP_DIAG_PRESS_AT = 0;
    var el = e.target && e.target.closest ? e.target.closest("[data-zu-rc-tab],[data-zu-rc-pin],[data-zu-rc-settings],[data-zu-rc-close],[data-zu-rc-report],[data-zu-rc-event],[data-zu-rc-evgroup],[data-zu-rc-diagmore],[data-zu-rc-diag-pause],[data-zu-rc-diag-resume],[data-zu-rc-retry],[data-zu-rc-ff-setup],[data-zu-rc-ff-test],[data-zu-rc-period]") : null;
    if (!el) return;
    var d = el.getAttribute("data-zu-rc-tab");
    if (d) {
      ZU_RC_TIP_TAB = d;
      ZU_RC_TIP_METRIC = "";
      ZU_RC_TIP_EVTKEY = "";
      zuRcTipDiagReset();
      zuRcTipRender(true, true);   /* Tab 切换才重置滚动；用户动作（鼠标点页签时按钮已拿到焦点） */
      zuRcTipThemeSync();   /* 进主题页签即开采样，离开即停 */
      /* 按 Tab 懒订阅（总规格 §4.2）：切 Tab 即重发 rc（force——00 分片的签名不含 rc 块，非 force 会被去重挡掉；
       * 主进程 rcRcSig 未变时 syncExtras 是空操作，重复发送只付一条消息） */
      try { if (typeof sysmonWantRecalc === "function") sysmonWantRecalc(true); } catch (eWr3) { }
      return;
    }
    if (el.hasAttribute("data-zu-rc-pin")) {
      ZU_RC_TIP_PIN = !ZU_RC_TIP_PIN;
      if (ZU_RC_TIP_PIN) ZU_RC_TIP_HOVER = false;
      zuRcTipRender(false, true);
      return;
    }
    if (el.hasAttribute("data-zu-rc-settings")) { zuRcTipOpenSettings(""); return; }
    if (el.hasAttribute("data-zu-rc-close")) { zuRcTipHideNow(); return; }
    if (el.hasAttribute("data-zu-rc-report")) { zuRcTipOpenSettings("maintenance"); return; }
    if (el.hasAttribute("data-zu-rc-ff-setup")) {
      zuRcTipOpenSettings("resources", "[data-zu-rc-ff-card]");
      return;
    }
    if (el.hasAttribute("data-zu-rc-ff-test")) {
      if (typeof zuRcFfTest === "function") { try { zuRcFfTest(); } catch (eFt) { } }
      else if (typeof pluginRequest === "function") { try { pluginRequest("resmon-fastfetch-test", {}); } catch (eFt2) { } }
      return;
    }
    if (el.hasAttribute("data-zu-rc-diag-pause")) {
      if (zuRcTipDiagIsHeld()) {
        zuRcTipDiagResumeLive();
      } else {
        ZU_RC_TIP_DIAG_MANUAL = true;
        zuRcTipDiagFreeze();
        zuRcTipDiagSyncBar();
      }
      return;
    }
    if (el.hasAttribute("data-zu-rc-diag-resume")) {
      zuRcTipDiagResumeLive();
      return;
    }
    if (el.hasAttribute("data-zu-rc-diagmore")) {   /* v728：显示更早的一批（用户动作，整卡重建不受合并窗限制） */
      ZU_RC_TIP_DIAG_MORE += ZU_RC_TIP_DIAG_ROWS;
      if (ZU_RC_TIP) ZU_RC_TIP.__zuTipSig = "";
      zuRcTipRender(false, true);
      return;
    }
    if (el.hasAttribute("data-zu-rc-evgroup")) {   /* v728：合并行开合——与事件详情同款冻结语义 */
      var gkey = el.getAttribute("data-zu-rc-evgroup");
      var openG = ZU_RC_TIP_GRPKEY !== gkey;
      /* 成员行的详情只在所属合并行展开期间存在：换到别的合并行或收起时一并收起——否则会留下指向已不渲染的行
       * 的展开键，列表停在冻结态而屏幕上没有任何展开内容（审查发现：展开 A 的成员 → 切到 B → 收起 B） */
      var openRow = ZU_RC_TIP && ZU_RC_TIP_EVTKEY ? zuRcTipFindEvtBtn(ZU_RC_TIP, ZU_RC_TIP_EVTKEY) : null;
      if (openRow && openRow.getAttribute("data-zu-rc-evgrp") && (!openG || openRow.getAttribute("data-zu-rc-evgrp") !== gkey)) ZU_RC_TIP_EVTKEY = "";
      ZU_RC_TIP_GRPKEY = openG ? gkey : "";
      if (openG) {
        zuRcTipDiagFreeze();
      } else {
        /* 收起合并行：回顶部且未手动暂停 → 恢复实时 */
        var gBody = ZU_RC_TIP ? ZU_RC_TIP.querySelector(".zu-rc-body") : null;
        ZU_RC_TIP_DIAG_SCROLL_PIN = (gBody ? (gBody.scrollTop || 0) : 0) > ZU_RC_DIAG_SCROLL_PX;
        if (!ZU_RC_TIP_DIAG_MANUAL && !ZU_RC_TIP_DIAG_SCROLL_PIN && !ZU_RC_TIP_EVTKEY) zuRcTipDiagRelease();
      }
      if (ZU_RC_TIP) ZU_RC_TIP.__zuTipSig = "";
      zuRcTipRender(false, true, gkey);
      return;
    }
    if (el.hasAttribute("data-zu-rc-event")) {
      var key = el.getAttribute("data-zu-rc-event");
      var nextKey = ZU_RC_TIP_EVTKEY === key ? "" : key;
      ZU_RC_TIP_EVTKEY = nextKey;
      /* v728：成员行的详情随所属合并行展开态一起保持（合并行开合见上） */
      if (nextKey && el.hasAttribute("data-zu-rc-evgrp")) ZU_RC_TIP_GRPKEY = el.getAttribute("data-zu-rc-evgrp");
      if (nextKey) {
        zuRcTipDiagFreeze();
      } else {
        var curBody = ZU_RC_TIP ? ZU_RC_TIP.querySelector(".zu-rc-body") : null;
        var curScroll = curBody ? (curBody.scrollTop || 0) : 0;
        ZU_RC_TIP_DIAG_SCROLL_PIN = curScroll > ZU_RC_DIAG_SCROLL_PX;
        if (!ZU_RC_TIP_DIAG_MANUAL && !ZU_RC_TIP_DIAG_SCROLL_PIN) zuRcTipDiagRelease();
      }
      if (ZU_RC_TIP) ZU_RC_TIP.__zuTipSig = "";
      zuRcTipRender(false, true, key);
      return;
    }
    if (el.hasAttribute("data-zu-rc-retry")) {
      if ((typeof supportsFeature !== "function" || supportsFeature("systemStatus")) && typeof pluginRequest === "function") {
        try { pluginRequest("sysmon-refresh", {}); } catch (ePR) { }
      }
      return;
    }
    if (el.hasAttribute("data-zu-rc-period")) {
      var p = parseInt(el.getAttribute("data-zu-rc-period"), 10);
      if (p === 1 || p === 5 || p === 15) ZU_RC_TIP_PERIOD = p;
      zuRcTipRender(false, true);
    }
  }
  function zuRcTipOnChange(e) {
    if (stale() || !ZU_RC_TIP_OPEN) return;
    var el = e.target;
    if (!el || !el.getAttribute) return;
    if (el.hasAttribute("data-zu-rc-trendmetric")) {
      var v = el.value;
      if (zuRcMetricDef(v)) ZU_RC_TIP_TREND = v;
      zuRcTipRender(false, true);   /* 改下拉框时焦点就在下拉框上 */
      return;
    }
    if (el.hasAttribute("data-zu-rc-diagfilter")) {
      ZU_RC_TIP_FILTER = el.value || "all";
      ZU_RC_TIP_EVTKEY = "";
      ZU_RC_TIP_GRPKEY = "";          /* v728：换场景后归组重算，合并行展开态与「显示更早」不跨筛选沿用 */
      ZU_RC_TIP_DIAG_MORE = 0;
      ZU_RC_TIP_DIAG_SCROLL_PIN = false;
      if (!ZU_RC_TIP_DIAG_MANUAL) zuRcTipDiagRelease();
      if (ZU_RC_TIP) ZU_RC_TIP.__zuTipSig = "";
      zuRcTipRender(true, true);
      return;
    }
    if (el.hasAttribute("data-zu-rc-sort")) {
      var v2 = el.value;
      if (["cpu", "memory", "type"].indexOf(v2) >= 0) ZU_RC_TIP_SORT = v2;
      zuRcTipRender(false, true);
    }
  }
