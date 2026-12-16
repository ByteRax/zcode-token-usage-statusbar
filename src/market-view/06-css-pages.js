    /* ===== 工作区三栏（布局按视图内容宽度：ResizeObserver 写 data-layout，不用窗口媒体查询） ===== */
    .shell { display: grid; grid-template-columns: minmax(290px, 34%) minmax(0, 1fr); flex: 1 1 auto; min-height: 0; }
    html[data-layout="wide"] .shell { grid-template-columns: 350px minmax(0, 1fr) 276px; }
    html[data-layout="wide"] .right-rail { display: block; }
    html[data-layout="narrow"] .shell { display: block; overflow-y: auto; }
    html[data-layout="narrow"] .list-pane { border-right: 0; }
    html[data-layout="narrow"] .shell .detail { display: none; }
    html[data-layout="narrow"] .shell.show-detail .detail { display: block; }
    html[data-layout="narrow"] .shell.show-detail .list-pane { display: none; }
    html[data-layout="narrow"] .shell.show-detail { overflow-y: hidden; }
    html[data-layout="narrow"] .shell.show-detail .detail { overflow-y: auto; }
    html[data-layout="narrow"] .back { display: inline-flex; }
    .list-pane { border-right: 1px solid var(--mkt-border); min-width: 0; overflow-y: auto; min-height: 0; }
    .pane-head { padding: 12px 14px 8px; display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .pane-head .curve-row { flex: 0 0 100%; }
    .pane-title { font-weight: 600; }
    /* 计数与图标按钮成组靠右：装不下时整组换到标题下面一行，右缘仍贴齐，不会有谁落单 */
    .pane-tools { margin-left: auto; display: flex; align-items: center; gap: 7px; }
    .chips { display: flex; gap: 4px; padding: 0 12px 9px; overflow-x: auto; scrollbar-width: none; }
    .chips button { font-size: calc(var(--ui-font-size) - 2px); color: var(--mkt-muted); padding: 4px 9px; }
    .chips button.sel { color: var(--mkt-fg); }
    .table-head, .asset-row {
      display: grid; grid-template-columns: minmax(0, 1fr) 65px minmax(74px, auto);
      gap: 9px; align-items: center; padding: 0 14px;
    }
    /* 列头：缺省 30px 高（设计基线），内容更高时随内容长（宿主字号放大、列头折成两行时不能压到第一行资产上）。
       样式块里不要写 // 行注释：浏览器不当它是注释，会把它连同下一条声明一起当坏声明丢掉 */
    .table-head { min-height: 30px;
      border-top: 1px solid var(--mkt-border); border-bottom: 1px solid var(--mkt-border);
      color: var(--mkt-muted); font-size: calc(var(--ui-font-size) - 3px);
    }
    .asset-row {
      width: 100%; text-align: left; padding-top: 5px; padding-bottom: 5px; min-height: 43px;
      border-bottom: 1px solid var(--mkt-border); border-radius: 0; position: relative;
    }
    .asset-row.selected { background: var(--mkt-selected); }
    .asset-row.selected::before {
      content: ""; position: absolute; width: 2px; height: 100%; background: var(--mkt-accent); left: 0; top: 0;
    }
    .asset-name { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .symbol { font-size: calc(var(--ui-font-size) - 3px); color: var(--mkt-muted); }
    .spark { width: 100%; height: 22px; display: block; }
    .asset-row .quote { font-weight: 550; white-space: nowrap; }
    .asset-row .move { font-size: calc(var(--ui-font-size) - 2px); }
    .row-manage { display: inline-flex; gap: 2px; }
    .row-manage button { padding: 2px 5px; font-size: calc(var(--ui-font-size) - 3px); }
    .pane-head .manage-row { flex: 0 0 100%; }
    .manage-row .row-manage { display: flex; flex-wrap: wrap; }
    .footer-note { padding: 10px 14px; color: var(--mkt-muted); font-size: calc(var(--ui-font-size) - 3px); }
    /* ===== 详情区 ===== */
    .detail { padding: 15px 20px; min-width: 0; overflow-y: auto; min-height: 0; }
    html[data-layout="wide"] .detail { padding: 18px 24px; }
    .back { display: none; }
    .asset-title { font-size: calc(var(--ui-font-size) + 3px); font-weight: 650; }
    .price { font-size: calc(var(--ui-font-size) + 18px); font-weight: 650; line-height: 1.15; letter-spacing: -0.04em; margin: 11px 0 3px; }
    .quote-info {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin: 15px 0;
      padding: 12px 0; border-top: 1px solid var(--mkt-border); border-bottom: 1px solid var(--mkt-border);
    }
    .quote-info strong { font-weight: 550; display: block; margin-top: 3px; }
    .chart-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin: 8px 0; }
    .chart-toolbar button { font-size: calc(var(--ui-font-size) - 2px); padding: 4px 9px; }
    .chartbox { position: relative; min-width: 0; }
    .chart { width: 100%; height: clamp(225px, 34vh, 380px); display: block; touch-action: none; }
    .chart-legend { display: flex; gap: 13px; color: var(--mkt-muted); font-size: calc(var(--ui-font-size) - 2px); flex-wrap: wrap; }
    .mkt-xhair { position: absolute; top: 0; bottom: 22px; width: 1px; background: var(--mkt-border); display: none; pointer-events: none; }
    .mkt-xlabel {
      position: absolute; top: 2px; padding: 1px 6px; border-radius: 5px; background: var(--mkt-panel);
      border: 1px solid var(--mkt-border); font-size: calc(var(--ui-font-size) - 3px); display: none;
      pointer-events: none; white-space: nowrap; font-variant-numeric: tabular-nums;
    }
    .subnav { display: flex; gap: 16px; border-bottom: 1px solid var(--mkt-border); margin-top: 12px; overflow-x: auto; scrollbar-width: none; }
    .subnav button { color: var(--mkt-muted); padding: 8px 0; border-radius: 0; font-weight: 600; }
    .subnav button.sub-active { color: var(--mkt-fg); border-bottom: 2px solid var(--mkt-accent); }
    .fact-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; padding: 12px 0; }
    .fact-grid strong { display: block; font-weight: 550; margin-top: 3px; }
    .src-line { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    /* ===== 右栏「市场脉搏」（仅 wide 布局显示） ===== */
    .right-rail { display: none; padding: 14px 16px; border-left: 1px solid var(--mkt-border); min-width: 0; overflow-y: auto; min-height: 0; }
    .section-title { font-weight: 600; margin: 5px 0 10px; }
    .rail-item { padding: 11px 0; border-bottom: 1px solid var(--mkt-border); }
    .rail-item b { display: block; font-weight: 550; margin: 4px 0; }
    .rail-number { font-size: calc(var(--ui-font-size) + 8px); font-weight: 600; margin: 8px 0; }
    /* ===== 次级页（设置/诊断/日历/资讯/预警：单栏 .page） ===== */
    .page { max-width: 1120px; margin: 0 auto; padding: 15px 20px 24px; width: 100%; overflow-y: auto; }
    .page h2 { font-size: calc(var(--ui-font-size) + 6px); font-weight: 650; margin: 0 0 15px; }
    .page h3 { font-size: var(--ui-font-size); font-weight: 600; margin: 15px 0 8px; }
    .form-row {
      display: flex; align-items: center; gap: 12px; min-height: 48px;
      border-bottom: 1px solid var(--mkt-border); padding: 9px 0; flex-wrap: wrap;
    }
    .form-row .grow { min-width: 130px; }
    .cred-hint { flex-basis: 100%; color: var(--mkt-warn); }
    .primary { background: var(--mkt-accent); color: var(--mkt-on-accent); font-weight: 600; }
    .primary:hover { opacity: 0.88; background: var(--mkt-accent); }
    .outline { border: 1px solid var(--mkt-border); }
    .switch { width: 32px; height: 18px; border-radius: 12px; background: var(--mkt-border); padding: 2px; display: inline-flex; align-items: center; flex-shrink: 0; }
    .switch::before { content: ""; height: 14px; width: 14px; background: var(--mkt-muted); border-radius: 50%; }
    .switch.on { background: var(--mkt-accent); justify-content: flex-end; }
    .switch.on::before { background: var(--mkt-on-accent); }
    .badge {
      display: inline-block; font-size: calc(var(--ui-font-size) - 3px); padding: 2px 6px;
      background: var(--mkt-hover); border-radius: 4px; white-space: nowrap;
    }
    .badge-ok { color: var(--mkt-fall); }
    .badge-err { color: var(--mkt-warn); }
    .empty { padding: 28px 14px; text-align: center; color: var(--mkt-muted); }
    /* ===== 第二批：日历 / 资讯 / 预警 / 曲线 / 副图 / 拖拽（几何照冻结目标 HTML） ===== */
    .week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; margin: 12px 0 4px; }
    .week button {
      display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 8px 4px;
      border: 1px solid transparent; border-radius: var(--mkt-radius);
    }
    .week button.sel { border-color: var(--mkt-border); background: var(--mkt-hover); }
    .cal-top { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 0; border-bottom: 1px solid var(--mkt-border); }
    /* 日历按本地日期分组（组头：今天／明天专门标注＋当日条数）、今日／明日快捷档；资讯行上的重要性星级 */
    .cal-presets { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 8px 0 0; }
    .cal-day-head {
      display: flex; align-items: baseline; gap: 8px; margin: 14px 0 2px; padding-bottom: 5px;
      border-bottom: 1px solid var(--mkt-border);
    }
    .cal-day-head b { font-size: var(--ui-font-size); font-weight: 600; }
    .week button.today { border-color: var(--mkt-border); }
    .news-imp { flex-shrink: 0; letter-spacing: 1px; }
    .topline { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .event {
      display: grid; grid-template-columns: 55px minmax(0, 1fr) minmax(190px, 36%) 32px;
      align-items: center; gap: 12px; padding: 15px 0; border-bottom: 1px solid var(--mkt-border);
    }
    .event-data { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .news-item { padding: 13px 0; border-bottom: 1px solid var(--mkt-border); display: flex; align-items: flex-start; gap: 10px; }
    .news-item h3 { margin: 4px 0; font-weight: 550; font-size: var(--ui-font-size); }
    .news-item p { margin: 6px 0; color: var(--mkt-muted); }
    .timeline { width: 7px; height: 7px; margin-top: 7px; background: var(--mkt-muted); border-radius: 50%; flex-shrink: 0; }
    .timeline.new { background: var(--mkt-warn); }
    .chart-sub { width: 100%; height: 110px; display: block; margin-top: 6px; }
    .sub-legend {
      display: flex; gap: 13px; color: var(--mkt-muted); font-size: calc(var(--ui-font-size) - 2px);
      flex-wrap: wrap; margin-top: 8px; align-items: center;
    }
    .asset-row[draggable="true"] { cursor: grab; }
    .drop-mark { box-shadow: inset 0 2px 0 var(--mkt-blue); }
    .heat.t1 { opacity: 0.62; }
    .heat.t2 { opacity: 0.82; }
    .heat.neutral { color: var(--mkt-fg); background: var(--mkt-hover); }
    .legend-swatch { display: inline-block; width: 14px; height: 3px; border-radius: 2px; vertical-align: middle; margin-right: 5px; }
    .curve-points { width: 100%; border-collapse: collapse; }
    .curve-points th, .curve-points td { text-align: right; padding: 4px 8px; border-bottom: 1px solid var(--mkt-border); font-weight: 500; }
    .curve-points th:first-child, .curve-points td:first-child { text-align: left; }
    /* A6b-R3-P2-1：数据中心宽表（龙虎榜 16 列）在容器内横向滚动——列不被挤压成一字一行，
     * 右端列可达；小表仍占满容器宽。 */
    [data-dc-table] { overflow-x: auto; }
    [data-dc-table] .curve-points { width: max-content; min-width: 100%; }
    html[data-layout="narrow"] .heatmap { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    html[data-layout="narrow"] .event { grid-template-columns: 44px minmax(0, 1fr) 28px; }
    html[data-layout="narrow"] .event-data { grid-column: 2; grid-row: 2; }
    html[data-layout="narrow"] .event .event-bell { grid-column: 3; grid-row: 1; }
    html[data-layout="narrow"] .quote-info, html[data-layout="narrow"] .fact-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    html[data-layout="narrow"] .chart { height: 250px; }
    /* ===== 热力图 ===== */
    .heatmap { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; padding: 12px; }
    .heat {
      display: flex; flex-direction: column; justify-content: center; align-items: center; min-height: 75px;
      white-space: normal; overflow-wrap: anywhere; border-radius: 3px; color: var(--mkt-on-accent);
    }
    .heat.up { background: var(--mkt-heat-up); }
    .heat.down { background: var(--mkt-heat-down); }
    .heat:hover { filter: brightness(1.15); }
    /* ===== 弹层 / 菜单 / toast ===== */
    .modal {
      position: fixed; left: 0; right: 0; top: 0; bottom: 0; background: var(--mkt-scrim);
      display: flex; align-items: flex-start; justify-content: center; padding: 64px 12px 12px; z-index: 10;
    }
    .dialog {
      background: var(--mkt-panel); width: min(480px, 100%); border: 1px solid var(--mkt-border);
      border-radius: 10px; box-shadow: 0 14px 40px var(--mkt-shadow); padding: 14px;
      max-height: calc(100vh - 76px); overflow: auto;
    }
    .dialog h2 { font-size: calc(var(--ui-font-size) + 3px); margin: 0; }
    .dialog .results { max-height: 360px; overflow: auto; }
    .dialog textarea { width: 100%; min-height: 120px; }
    .menu {
      position: fixed; z-index: 12; padding: 5px; background: var(--mkt-panel);
      border: 1px solid var(--mkt-border); border-radius: 8px; box-shadow: 0 10px 30px var(--mkt-shadow); min-width: 150px;
    }
    .menu button { display: block; width: 100%; text-align: left; }
    .toast {
      position: fixed; bottom: 16px; right: 16px; background: var(--mkt-panel); border: 1px solid var(--mkt-border);
      padding: 9px 12px; border-radius: 7px; z-index: 20; max-width: calc(100vw - 32px);
    }
    .hidden { display: none !important; }
    /* 只给读屏的原因说明（禁用控件的 aria-describedby 锚点） */
    .sr-only {
      position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
      clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
    }
    /* ===== 窄栏几何（冻结目标：<380 的列宽与字号档） ===== */
    .table-head.pad-narrow, .asset-row.pad-narrow {
      grid-template-columns: minmax(0, 1fr) 44px minmax(72px, auto); gap: 5px; padding-left: 10px; padding-right: 10px;
    }
    .pane-head.pad-narrow { padding-left: 10px; padding-right: 10px; }
    .statusbar.pad-narrow { padding-left: 10px; padding-right: 10px; gap: 8px; }
    .breadth.breadth-narrow { width: 45px; }
    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; animation: none !important; }
    }
  </style>
</head>
