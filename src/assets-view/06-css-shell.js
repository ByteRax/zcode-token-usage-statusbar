    /* ---------- 应用壳（界面分册 §10、§11）----------
       纵向 flex 占满视口：框架区固定在上，条目区独立滚动，页脚固定在下。断点只认根节点的 data-sa-width。 */
    .sa-app { display: flex; flex-direction: column; height: 100vh; min-width: 0; }
    .sa-app[data-sa-masked] > :not(.sa-header):not(.sa-mask) { display: none; }

    .sa-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px 8px; flex: 0 0 auto; }
    .sa-heading { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .sa-logo { display: inline-flex; color: var(--sa-accent); }
    .sa-logo .sa-icon { width: 1.75em; height: 1.75em; }
    /* 标题不折行：窗格 239 宽时标题块只有 77 像素、六个字差一两像素放不下，折成两行把头部撑高 16 像素 */
    .sa-title { font-size: 1.17em; font-weight: 650; line-height: 1.25; white-space: nowrap; }
    .sa-sub { color: var(--sa-muted); font-size: .83em; line-height: 1.3; }
    .sa-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }

    .sa-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-width: 0; min-height: 28px; padding: 3px 9px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-card); color: var(--sa-fg); white-space: nowrap; }
    .sa-btn:hover:not(:disabled) { background: var(--sa-hover); }
    .sa-btn:active:not(:disabled) { background: var(--sa-active); }
    .sa-btn:disabled { color: var(--sa-disabled); }
    .sa-btn > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .sa-btn-icon { width: 28px; padding: 0; }
    .sa-btn-icon .sa-icon { margin: 0; }
    .sa-btn-ghost { background: transparent; border-color: transparent; }
    .sa-btn-primary { background: var(--sa-accent-soft); border-color: var(--sa-accent); color: var(--sa-accent); font-weight: 600; }
    .sa-btn-spin .sa-icon { animation: sa-spin 1s linear infinite; }
    @keyframes sa-spin { to { transform: rotate(360deg); } }

    /* 范围条本身是尺寸容器：内容宽不足 322 像素（= 窗格不足 360：外边距 10×2、边框 1×2、内边距 8×2）时收起右侧的
       「本地项目 · 含归档」提示，把宽度让给范围名称——范围名称是这一条的主角，提示只是注解。
       实验室量过（2026-12-06）：提示在场时名称在 320 宽只有 101 像素、300 宽只有 81 像素；收起后是 192 像素起 */
    .sa-scopebar { display: flex; align-items: center; gap: 7px; margin: 0 12px 10px; padding: 6px 9px; min-height: 34px; background: var(--sa-card); border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg); container-type: inline-size; }
    .sa-scope-icon { display: inline-flex; color: var(--sa-accent); }
    /* 范围名称只占一行、放不下用省略号（完整名称在 title 里）：折行会让范围条在常见的项目名长度下长高两三行
       （真机取证：zcode-token-usage-statusbar 在 320 宽折成两行、300 宽折成三行） */
    .sa-scope-name { font-weight: 600; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #sa-scope-hint { flex: 0 0 auto; }   /* 提示胶囊的骨架键就是 id；按类名 .sa-scope-hint 选不中它 */
    @container (max-width: 321px) {
      #sa-scope-hint { display: none; }
    }
    .sa-pill { border: 1px solid var(--sa-border); color: var(--sa-muted); border-radius: var(--sa-r-full); padding: 1px 8px; white-space: nowrap; font-size: .92em; line-height: 1.5; }
    .sa-pill-accent { color: var(--sa-accent); border-color: var(--sa-accent); }
    .sa-pill-muted { color: var(--sa-faint); }

    .sa-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0 12px 10px; container-type: inline-size; }
    .sa-kpi { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 8px 12px; background: var(--sa-card); border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg); }
    .sa-kpi-label { display: flex; align-items: center; gap: 5px; color: var(--sa-muted); min-width: 0; }
    .sa-kpi-label .sa-icon { color: var(--sa-faint); }
    .sa-kpi-num { font-size: 1.75em; font-weight: 650; line-height: 1.2; }
    .sa-kpi-sub { color: var(--sa-muted); font-size: .83em; min-width: 0; }

    /* 横向滚动容器的自动最小高度是 0：整列出现负空间时它第一个被压扁（真机取证：资源超过一屏时导航被压到 10 像素）。不许收缩 */
    .sa-tabs { display: flex; align-items: center; gap: 3px; margin: 0 12px 8px; padding: 3px; flex: 0 0 auto; overflow-x: auto; overflow-y: hidden; white-space: nowrap; scrollbar-width: none; }
    .sa-tabs::-webkit-scrollbar { display: none; }
    .sa-tab { display: inline-flex; align-items: center; gap: 5px; min-height: 28px; padding: 3px 9px; border: 1px solid transparent; border-radius: var(--sa-r-md); background: transparent; color: var(--sa-muted); white-space: nowrap; }
    .sa-tab:hover { background: var(--sa-hover); }
    .sa-tab[aria-pressed="true"] { color: var(--sa-accent); background: var(--sa-accent-soft); font-weight: 600; }
    .sa-tab-count { font-size: .83em; opacity: .85; }

    .sa-filterbar { display: flex; align-items: center; gap: 6px; margin: 0 12px 6px; flex-wrap: wrap; }
    .sa-search { display: flex; align-items: center; gap: 6px; flex: 1 1 140px; min-width: 0; min-height: 30px; padding: 0 8px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-card); color: var(--sa-muted); }
    .sa-search:focus-within { outline: 2px solid var(--sa-accent); outline-offset: 1px; }
    .sa-search input { flex: 1 1 auto; min-width: 0; padding: 4px 0; border: 0; background: transparent; color: var(--sa-fg); outline: none; }
    .sa-badge { min-width: 1.5em; padding: 0 5px; border-radius: var(--sa-r-full); background: var(--sa-accent-soft); color: var(--sa-accent); font-size: .83em; line-height: 1.5; text-align: center; }
    .sa-seg { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; padding: 2px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-soft); }
    .sa-seg-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: 28px; min-height: 24px; padding: 2px 8px; border: 0; border-radius: var(--sa-r-sm); background: transparent; color: var(--sa-muted); }
    .sa-seg-btn:hover { color: var(--sa-fg); }
    .sa-seg-btn[aria-pressed="true"] { background: var(--sa-card); color: var(--sa-fg); box-shadow: 0 1px 3px color-mix(in oklab, var(--sa-scrim) 55%, transparent); }
    .sa-filter-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 12px 8px; }
    .sa-select { min-height: 30px; max-width: 100%; padding: 3px 8px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-card); color: var(--sa-fg); text-overflow: ellipsis; }
    .sa-select:hover { background: var(--sa-hover); }
    .sa-check { display: inline-flex; align-items: center; gap: 5px; min-height: 30px; padding: 0 8px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-card); cursor: pointer; }
    .sa-check input { margin: 0; accent-color: var(--sa-accent); }

    .sa-viewbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 12px 6px; min-height: 24px; color: var(--sa-muted); }
    .sa-result { flex: 1 1 auto; min-width: 0; }
    .sa-nowrap { white-space: nowrap; }
    .sa-banner { display: flex; align-items: center; gap: 8px; margin: 0 12px 8px; padding: 5px 10px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-soft); color: var(--sa-muted); }
    .sa-banner-text { flex: 1 1 auto; min-width: 0; }
    .sa-banner-warn { color: var(--sa-warning); }
    .sa-banner-warn .sa-icon { color: var(--sa-warning); }

    /* 基准取 0：主区按内容高度参与分配的话，条目一多整列就是负空间，框架区会被一起压缩；这里只让它吃掉剩余空间 */
    .sa-main { position: relative; flex: 1 1 0; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
    .sa-app[data-sa-detail="side"] .sa-main { grid-template-columns: minmax(0, 1fr) 312px; }
    .sa-scroll { grid-column: 1; grid-row: 1; position: relative; min-width: 0; min-height: 0; padding: 0 12px 12px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--sa-border-strong) transparent; outline: none; }
    .sa-canvas { position: relative; min-height: 100%; }
    .sa-overlay { grid-column: 1; grid-row: 1; z-index: 5; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px 16px; overflow-y: auto; text-align: center; color: var(--sa-muted); }
    .sa-overlay-icon { display: inline-flex; color: var(--sa-faint); }
    .sa-overlay-icon .sa-icon { width: 2.5em; height: 2.5em; stroke-width: 1.25; }
    .sa-overlay-title { color: var(--sa-fg); font-size: 1.08em; font-weight: 600; }
    .sa-overlay-text { max-width: 36em; overflow-wrap: anywhere; }
    .sa-overlay-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 4px; }
    .sa-skel-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; width: 100%; margin-bottom: 8px; }
    .sa-app[data-sa-width="mid"] .sa-skel-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .sa-app[data-sa-width="wide"] .sa-skel-grid { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    .sa-skel { height: 132px; border-radius: var(--sa-r-lg); background: var(--sa-soft); animation: sa-pulse 1.4s ease-in-out infinite; }
    @keyframes sa-pulse { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }

    .sa-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 0 0 auto; padding: 6px 14px; border-top: var(--sa-line) solid var(--sa-border); color: var(--sa-muted); font-size: .92em; }
    .sa-foot { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sa-dot { display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; background: var(--sa-success); vertical-align: 1px; }
    .sa-dot-warn { background: var(--sa-warning); }
    .sa-dot-err { background: var(--sa-danger); }

    /* 未绑定 / 无权限 / 不支持：占满头部以下的整页遮罩 */
    .sa-mask { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; padding: 24px 16px; overflow-y: auto; }
    .sa-mask-card { display: flex; flex-direction: column; align-items: center; gap: 8px; width: 100%; max-width: 440px; padding: 28px 20px; border: var(--sa-line) dashed var(--sa-border-strong); border-radius: var(--sa-r-xl); background: var(--sa-card); text-align: center; color: var(--sa-muted); }
    .sa-mask-icon { display: inline-flex; color: var(--sa-accent); }
    .sa-mask-icon .sa-icon { width: 3em; height: 3em; stroke-width: 1.2; }
    .sa-mask-title { color: var(--sa-fg); font-size: 1.17em; font-weight: 600; }
    .sa-mask-text { max-width: 34em; overflow-wrap: anywhere; }
    .sa-mask-text p + p { margin-top: 4px; }
    .sa-mask-hint { color: var(--sa-faint); font-size: .92em; }   /* 附注（如右键入口提示）比正文弱一档 */
    .sa-mask-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 6px; }

    .sa-help { position: fixed; z-index: 30; top: 52px; right: 12px; width: min(360px, calc(100vw - 24px)); padding: 12px 14px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg); background: var(--sa-card); box-shadow: var(--sa-shadow); }
    .sa-help-title { margin-bottom: 6px; font-weight: 600; }
    .sa-help-line { display: flex; gap: 8px; padding: 4px 0; color: var(--sa-muted); text-align: left; }
    .sa-help-line .sa-icon { flex: 0 0 auto; margin-top: 2px; color: var(--sa-accent); }
    .sa-help-close { position: absolute; top: 6px; right: 6px; }

    .sa-toast { position: fixed; z-index: 50; left: 50%; bottom: 46px; max-width: calc(100vw - 32px); padding: 8px 14px; transform: translateX(-50%); border: var(--sa-line) solid var(--sa-border-strong); border-radius: var(--sa-r-md); background: var(--sa-card); color: var(--sa-fg); box-shadow: var(--sa-shadow); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

    /* 窄屏（真机侧栏）：框架区压到三百三十像素以内 */
    .sa-app[data-sa-width="narrow"] .sa-header { padding: 8px 10px 6px; }
    .sa-app[data-sa-width="narrow"] .sa-title { font-size: 1.08em; }
    .sa-app[data-sa-width="narrow"] .sa-scopebar { margin: 0 10px 8px; padding: 4px 8px; min-height: 30px; }
    .sa-app[data-sa-width="narrow"] .sa-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin: 0 10px 8px; }
    .sa-app[data-sa-width="narrow"] .sa-kpi { flex-direction: row; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 10px; }
    .sa-app[data-sa-width="narrow"] .sa-kpi-num { font-size: 1.25em; }
    .sa-app[data-sa-width="narrow"] .sa-kpi-sub { display: none; }
    /* 窗格拖到最小（约 240 像素）：两列的指标卡一行放不下「图标 + 标签 + 数字」，中文标签折出孤字（真机取证：「全部资 / 源」）。
       指标区自己声明为尺寸容器，内容宽不足 280 像素时标签回到数字上方（同宽屏的上下排，数字再多也不挤） */
    @container (max-width: 279px) {
      .sa-app[data-sa-width="narrow"] .sa-kpi { flex-direction: column; align-items: flex-start; gap: 0; }
    }
    .sa-app[data-sa-width="narrow"] .sa-tabs { margin: 0 10px 6px; }
    .sa-app[data-sa-width="narrow"] .sa-filterbar { margin: 0 10px 6px; flex-wrap: nowrap; }
    .sa-app[data-sa-width="narrow"] .sa-search { flex: 1 1 auto; }
    .sa-app[data-sa-width="narrow"] .sa-seg-label,
    .sa-app[data-sa-width="narrow"] .sa-btn-label { display: none; }
    .sa-app[data-sa-width="narrow"] .sa-seg-btn { padding: 2px 6px; }
    .sa-app[data-sa-width="narrow"] .sa-filter-row { margin: 0 10px 8px; }
    .sa-app[data-sa-width="narrow"] .sa-select { flex: 1 1 calc(50% - 3px); min-width: 0; }
    .sa-app[data-sa-width="narrow"] .sa-viewbar { margin: 0 10px 6px; }
    .sa-app[data-sa-width="narrow"] .sa-banner { margin: 0 10px 8px; }
    .sa-app[data-sa-width="narrow"] .sa-scroll { padding: 0 10px 10px; }
    .sa-app[data-sa-width="narrow"] .sa-footer { padding: 5px 10px; font-size: .83em; }
