    /* ---------- 条目区（界面分册 §13）----------
       三种布局都摊平等高的行，行绝对定位、按 translateY 摆放；行高是脚本常量（同时写进行内联的 height），CSS 不另记一套。 */
    .sa-row { position: absolute; left: 0; right: 0; display: flex; align-items: stretch; }
    .sa-gridrow { gap: 10px; }

    .sa-card { position: relative; display: flex; flex-direction: column; min-width: 0; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg); background: var(--sa-card); overflow: hidden; cursor: pointer; outline: none; }
    .sa-card:hover { border-color: var(--sa-border-strong); }
    .sa-card.sa-selected { border-color: var(--sa-accent); box-shadow: 0 0 0 1px var(--sa-accent); }
    .sa-card:focus-visible { outline: 2px solid var(--sa-accent); outline-offset: 2px; }
    .sa-card.sa-selected:focus-visible { outline-offset: 3px; }
    .sa-thumb { position: relative; flex: 0 0 auto; display: flex; align-items: center; justify-content: center; overflow: hidden; background: var(--sa-thumb); border-bottom: var(--sa-line) solid var(--sa-thumb-line); }
    .sa-thumb-media { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; width: 100%; height: 100%; min-width: 0; }
    /* 等比完整显示、不裁切（产品规格：缩略图 16:10、contain）；比例不是 16:10 的图在缩略图底色上留边 */
    .sa-thumb-img { display: block; width: 100%; height: 100%; object-fit: contain; }
    .sa-fileart { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; min-width: 0; max-width: 100%; padding: 4px; }
    .sa-fileart .sa-icon { color: var(--sa-tone, var(--sa-tone-other)); }
    .sa-fileart-caption { max-width: 100%; color: var(--sa-muted); font-size: .92em; font-weight: 600; letter-spacing: .02em; text-transform: uppercase; }
    .sa-fileart-note { max-width: 100%; color: var(--sa-warning); font-size: .83em; text-transform: none; letter-spacing: 0; }
    .sa-tag { position: absolute; left: 6px; bottom: 6px; max-width: calc(100% - 12px); padding: 1px 5px; border-radius: var(--sa-r-xs); background: var(--sa-tag-bg); color: var(--sa-fg); font-size: .83em; line-height: 1.5; }
    .sa-tag-warn { color: var(--sa-warning); }
    .sa-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 7px 9px 8px; }
    .sa-fname { font-weight: 600; }
    .sa-meta-line { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--sa-muted); font-size: .92em; }
    .sa-meta-line .sa-icon { color: var(--sa-faint); }
    .sa-meta-line > span { min-width: 0; }
    .sa-meta-end { display: flex; justify-content: space-between; gap: 6px; }
    .sa-warn-text { flex: 0 0 auto; color: var(--sa-warning); }

    /* 列表与时间线：行内网格列由布局与断点决定；窄屏隐藏来源 / 会话 / 时间，中屏隐藏会话与状态 */
    .sa-listrow, .sa-listhead { display: grid; align-items: center; gap: 10px; flex: 1 1 auto; min-width: 0; padding: 0 11px; grid-template-columns: minmax(150px, 2.1fr) minmax(86px, 1fr) minmax(90px, 1.1fr) 68px 96px 65px; }
    .sa-app[data-sa-width="mid"] .sa-listrow, .sa-app[data-sa-width="mid"] .sa-listhead { grid-template-columns: minmax(120px, 2fr) minmax(70px, 1fr) 68px 96px; }
    .sa-app[data-sa-width="narrow"] .sa-listrow, .sa-app[data-sa-width="narrow"] .sa-listhead { grid-template-columns: minmax(0, 1fr) 64px 56px; gap: 8px; padding: 0 9px; }
    .sa-app[data-sa-width="mid"] .sa-col-session, .sa-app[data-sa-width="mid"] .sa-col-status { display: none; }
    .sa-app[data-sa-width="narrow"] .sa-col-source, .sa-app[data-sa-width="narrow"] .sa-col-session, .sa-app[data-sa-width="narrow"] .sa-col-date { display: none; }
    .sa-tlrow .sa-listrow { grid-template-columns: minmax(150px, 2fr) minmax(80px, 1fr) 75px 95px 65px; }
    .sa-app[data-sa-width="mid"] .sa-tlrow .sa-listrow { grid-template-columns: minmax(120px, 2fr) minmax(70px, 1fr) 68px 88px; }
    .sa-app[data-sa-width="narrow"] .sa-tlrow .sa-listrow { grid-template-columns: minmax(0, 1fr) 64px; }
    .sa-tlrow .sa-col-session { display: none; }   /* 时间线行不设会话列：会话就是分组头 */
    .sa-app[data-sa-width="mid"] .sa-tlrow .sa-col-status, .sa-app[data-sa-width="narrow"] .sa-tlrow .sa-col-status { display: none; }
    /* 极窄收列（真机取证：窗格拖到最小约 240 像素时，三条轨道把名称列挤到只剩「im…」）。
       按滚动容器的实际内容宽度判断，不看 data-sa-width：内边距、滚动条占位都算在内，经典滚动条的平台上也准。
       容器不足 300 像素时列表再收掉状态列，只留 名称 / 大小（与时间线的窄屏行同形）；选择器带上窄屏前缀是为了
       盖过上面同特异度的窄屏轨道规则（容器查询不加分），必须写在它后面 */
    .sa-scroll { container-type: inline-size; }
    @container (max-width: 299px) {
      .sa-app[data-sa-width="narrow"] .sa-listrow, .sa-app[data-sa-width="narrow"] .sa-listhead { grid-template-columns: minmax(0, 1fr) 64px; }
      .sa-app[data-sa-width="narrow"] .sa-col-status { display: none; }
    }

    .sa-listhead { color: var(--sa-muted); font-size: .92em; }
    .sa-listrow { cursor: pointer; background: var(--sa-card); }
    .sa-listrow:hover, .sa-listrow.sa-selected { background: var(--sa-selected); }
    .sa-listrow[tabindex] { outline: none; }
    .sa-listrow[tabindex]:focus-visible { outline: 2px solid var(--sa-accent); outline-offset: -2px; }
    .sa-col { min-width: 0; }
    .sa-col-size, .sa-col-date { text-align: right; }
    .sa-col-status { text-align: right; }
    .sa-app[data-sa-layout="list"] .sa-row { border-right: var(--sa-line) solid var(--sa-border); border-left: var(--sa-line) solid var(--sa-border); background: var(--sa-card); }
    .sa-app[data-sa-layout="list"] .sa-row.sa-row-head { border-top: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg) var(--sa-r-lg) 0 0; background: var(--sa-soft); }
    .sa-app[data-sa-layout="list"] .sa-row.sa-row-item { border-bottom: var(--sa-line) solid var(--sa-border); }
    .sa-app[data-sa-layout="list"] .sa-row.sa-row-last { border-bottom-left-radius: var(--sa-r-lg); border-bottom-right-radius: var(--sa-r-lg); }

    .sa-listfile { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .sa-typeicon { display: inline-flex; color: var(--sa-tone, var(--sa-tone-other)); }
    .sa-typeicon .sa-icon { width: 1.5em; height: 1.5em; }
    .sa-listfile-text { min-width: 0; }
    .sa-listsub { color: var(--sa-muted); font-size: .92em; }

    /* 时间线：每个分组是一张卡；分组头带上间距，组内各行左右描边，末行收圆角 */
    .sa-tlcell { display: flex; flex: 1 1 auto; min-width: 0; border-right: var(--sa-line) solid var(--sa-border); border-left: var(--sa-line) solid var(--sa-border); background: var(--sa-card); }
    .sa-tlrow.sa-tl-head .sa-tlcell { border-top: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg) var(--sa-r-lg) 0 0; }
    .sa-tlrow.sa-tl-last .sa-tlcell { border-bottom: var(--sa-line) solid var(--sa-border); border-radius: 0 0 var(--sa-r-lg) var(--sa-r-lg); }
    .sa-tlrow.sa-tl-head.sa-tl-last .sa-tlcell { border-radius: var(--sa-r-lg); }
    .sa-tlhead { display: flex; align-items: center; gap: 8px; flex: 1 1 auto; min-width: 0; padding: 0 11px; background: var(--sa-soft); font-weight: 600; cursor: pointer; }
    .sa-tlhead:hover { background: var(--sa-hover); }
    .sa-tlhead .sa-icon { color: var(--sa-muted); }
    .sa-tlhead .sa-chevron { transition: transform .15s ease; }
    .sa-tlrow.sa-collapsed .sa-chevron { transform: rotate(-90deg); }
    .sa-tltitle { min-width: 0; }
    .sa-tlcount { color: var(--sa-muted); font-weight: 400; font-size: .92em; white-space: nowrap; }

    .sa-more { display: flex; align-items: center; justify-content: center; flex: 1 1 auto; color: var(--sa-muted); font-size: .92em; }

    /* 文件类型色调：类型类落在图标或占位图的容器上，图标取 --sa-tone */
    .sa-tone-image { --sa-tone: var(--sa-tone-image); }
    .sa-tone-document { --sa-tone: var(--sa-tone-document); }
    .sa-tone-spreadsheet { --sa-tone: var(--sa-tone-spreadsheet); }
    .sa-tone-archive { --sa-tone: var(--sa-tone-archive); }
    .sa-tone-code { --sa-tone: var(--sa-tone-code); }
    .sa-tone-media { --sa-tone: var(--sa-tone-media); }
    .sa-tone-web { --sa-tone: var(--sa-tone-web); }
    .sa-tone-presentation { --sa-tone: var(--sa-tone-presentation); }
    .sa-tone-other { --sa-tone: var(--sa-tone-other); }
