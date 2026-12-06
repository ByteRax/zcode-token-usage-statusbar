    /* ---------- Token（界面分册 §6）---------- */
    /* 颜色字面量只出现在 var() 的回退位：宿主下发标准变量就用宿主的，没给才落到本机实测值。
       深色是缺省一套（脚本执行前页面不闪白），浅色在 html[data-theme="light"] 下整体覆盖。 */
    :root {
      color-scheme: dark;
      --ui-font-size: var(--font-text-sm-size);
      --sa-bg: var(--color-background-primary, #161616);
      --sa-card: var(--color-background-secondary, #202020);
      --sa-soft: var(--color-background-tertiary, #ffffff0d);
      --sa-ghost: var(--color-background-ghost, #ffffff0d);
      --sa-fg: var(--color-text-primary, #f3f3f3);
      --sa-muted: var(--color-text-secondary, #ffffff99);
      --sa-faint: var(--color-text-tertiary, #ffffff66);
      --sa-border: var(--color-border-primary, #ffffff1a);
      --sa-border-strong: var(--color-border-secondary, #ffffff26);
      --sa-danger: var(--color-text-danger, #ff5c5c);
      --sa-success: var(--color-text-success, #46bf72);
      --sa-warning: var(--color-text-warning, #ff8a30);
      --sa-disabled: var(--color-text-disabled, #ffffff4d);
      --sa-thumb: var(--color-thumbnail, #252730);
      --sa-scrim: var(--color-scrim, #08090cc9);
      --sa-accent: var(--color-primary, #80b4ff);
      --sa-accent-soft: var(--color-primary-soft, #263549);
      --sa-tone-image: var(--color-asset-image, #77a9e6);
      --sa-tone-document: var(--color-asset-document, #e58d8d);
      --sa-tone-spreadsheet: var(--color-asset-spreadsheet, #55b98e);
      --sa-tone-archive: var(--color-asset-archive, #e2b85a);
      --sa-tone-code: var(--color-asset-code, #b59ae9);
      --sa-tone-media: var(--color-asset-media, #e194b6);
      --sa-tone-web: var(--color-asset-web, #67b6c8);
      --sa-tone-presentation: var(--color-asset-presentation, #e6a36f);
      --sa-tone-other: var(--color-asset-other, #a4aab6);
      --sa-shadow: var(--shadow-popup, 0 12px 40px #00000066);
      --sa-r-xs: var(--border-radius-xs, .125rem);
      --sa-r-sm: var(--border-radius-sm, .25rem);
      --sa-r-md: var(--border-radius-md, .375rem);
      --sa-r-lg: var(--border-radius-lg, .5rem);
      --sa-r-xl: var(--border-radius-xl, .75rem);
      --sa-r-full: var(--border-radius-full, 9999px);
      --sa-line: var(--border-width-regular, 1px);
      --sa-hover: color-mix(in oklab, var(--sa-fg) 8%, transparent);
      --sa-active: color-mix(in oklab, var(--sa-fg) 14%, transparent);
      --sa-selected: color-mix(in oklab, var(--sa-accent) 18%, transparent);
      --sa-tag-bg: color-mix(in oklab, var(--sa-bg) 84%, transparent);
      --sa-thumb-line: color-mix(in oklab, var(--sa-fg) 10%, transparent);
    }
    html[data-theme="light"] {
      color-scheme: light;
      --sa-bg: var(--color-background-primary, #f8f8f8);
      --sa-card: var(--color-background-secondary, #ffffff);
      --sa-soft: var(--color-background-tertiary, #0d0d0d08);
      --sa-ghost: var(--color-background-ghost, #0d0d0d08);
      --sa-fg: var(--color-text-primary, #2d2d2d);
      --sa-muted: var(--color-text-secondary, #2d2d2db3);
      --sa-faint: var(--color-text-tertiary, #2d2d2d66);
      --sa-border: var(--color-border-primary, #0d0d0d1a);
      --sa-border-strong: var(--color-border-secondary, #0d0d0d26);
      --sa-danger: var(--color-text-danger, #e03131);
      --sa-success: var(--color-text-success, #1e8a3e);
      --sa-warning: var(--color-text-warning, #e07b00);
      --sa-disabled: var(--color-text-disabled, #2d2d2d4d);
      --sa-thumb: var(--color-thumbnail, #eff1f5);
      --sa-scrim: var(--color-scrim, #00000066);
      --sa-accent: var(--color-primary, #377de4);
      --sa-accent-soft: var(--color-primary-soft, #edf4ff);
      --sa-shadow: var(--shadow-popup, 0 12px 40px #15192326);
    }
    /* ---------- 基础 ---------- */
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      background: var(--sa-bg);
      color: var(--sa-fg);
      font-family: var(--font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
      font-size: var(--ui-font-size, 12px);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      overflow: hidden;
    }
    h1, h2, h3, p, dl, dd, dt { margin: 0; }
    button, input, select { font: inherit; color: inherit; }
    button { cursor: pointer; }
    button:disabled { cursor: not-allowed; }
    [hidden] { display: none !important; }
    :focus-visible { outline: 2px solid var(--sa-accent); outline-offset: 2px; }
    .sa-icon { width: 1.25em; height: 1.25em; flex: 0 0 auto; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; vertical-align: -0.2em; }
    .sa-icon-lg { width: 2.75em; height: 2.75em; stroke-width: 1.25; }
    .sa-num { font-variant-numeric: tabular-nums; }
    .sa-ellipsis { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sa-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
