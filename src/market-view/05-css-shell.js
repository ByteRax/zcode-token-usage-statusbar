  <style>
    /* ===== 语义层（唯一取色口径，契约 §9）：颜色字面量只出现在 var() 回退位，回退值＝S1 实采宿主值。
       字号只引用 --ui-font-size；字族以 var(--font-sans/--font-mono) 开头；z-index 全部 <1000。 ===== */
    :root {
      color-scheme: light dark;
      --mkt-bg: var(--color-background-primary, #f8f8f8);
      --mkt-panel: var(--color-card, #ffffff);
      --mkt-hover: var(--color-background-ghost, #0d0d0d0d);
      --mkt-selected: var(--color-selected, #f0f0f0);
      --mkt-fg: var(--color-text-primary, #171717);
      --mkt-muted: var(--color-text-secondary, #171717b3);
      --mkt-border: var(--color-border-primary, #0d0d0d1a);
      --mkt-accent: var(--color-background-inverse, #000000);
      --mkt-on-accent: var(--color-text-inverse, #ffffff);
      --mkt-warn: var(--color-text-warning, #e07b00);
      --mkt-blue: var(--color-usage-chart-1, #0b7fff);
      --mkt-rise: var(--color-market-rise, #c74f52);
      --mkt-fall: var(--color-market-fall, #178463);
      --mkt-gold: var(--color-market-gold, #b18b38);
      --mkt-grid: var(--color-market-grid, #0d0d0d14);
      --mkt-heat-up: var(--color-market-heat-up, #c06066);
      --mkt-heat-down: var(--color-market-heat-down, #46856a);
      --mkt-scrim: var(--color-market-scrim, #0007);
      --mkt-shadow: var(--color-market-shadow, #0003);
      --mkt-radius: 7px;
    }
    html[data-theme="dark"] {
      --mkt-bg: var(--color-background-primary, #161616);
      --mkt-panel: var(--color-card, #2b2b2b);
      --mkt-hover: var(--color-background-ghost, #ffffff0d);
      --mkt-selected: var(--color-selected, #ffffff1a);
      --mkt-fg: var(--color-text-primary, #f5f5f5);
      --mkt-muted: var(--color-text-secondary, #d4d4d499);
      --mkt-border: var(--color-border-primary, #ffffff1a);
      --mkt-accent: var(--color-background-inverse, #ffffff);
      --mkt-on-accent: var(--color-text-inverse, #000000);
      --mkt-warn: var(--color-text-warning, #ff8a30);
      --mkt-blue: var(--color-usage-chart-1, #4099ff);
      --mkt-rise: var(--color-market-rise, #e67c7e);
      --mkt-fall: var(--color-market-fall, #64bc99);
      --mkt-gold: var(--color-market-gold, #c7a25f);
      --mkt-grid: var(--color-market-grid, #ffffff14);
      --mkt-heat-up: var(--color-market-heat-up, #9e474d);
      --mkt-heat-down: var(--color-market-heat-down, #397761);
    }
    /* 涨跌色只交换 rise/fall（cn 红涨绿跌 / intl 绿涨红跌）；warn/blue 等健康色永不交换。 */
    html[data-colormode="intl"] {
      --mkt-rise: var(--color-market-fall, #64bc99);
      --mkt-fall: var(--color-market-rise, #e67c7e);
    }
    /* 浅色主题的 intl 覆盖（每日巡检 2026-12-17 WDA-302）：上一块的回退是深色盘的字面量；宿主不提供
       --color-market-rise/fall 时，浅色页切到国际配色会把深色粉彩画到浅色底上（2.15:1 / 2.62:1）。
       特异度 (0,2,1) 高于上一块与 :root：浅色取回浅色盘的一对（绿涨 #178463 / 红跌 #c74f52）。 */
    html[data-theme="light"][data-colormode="intl"] {
      --mkt-rise: var(--color-market-fall, #178463);
      --mkt-fall: var(--color-market-rise, #c74f52);
    }
    /* 中性色（LF-103）：涨跌不着色——rise/fall 落到前景，涨跌只靠 +/- 符号与文字状态区分；
       热力图换中性梯度（heat-up/down 同落弱化前景，深浅仍由 .t1/.t2 透明度分档，不再分方向）。
       data-colormode 只是属性切换，语义变量原位换值：主题即时生效、无重排闪白。 */
    html[data-colormode="neutral"] {
      --mkt-rise: var(--mkt-fg, #f5f5f5);
      --mkt-fall: var(--mkt-fg, #f5f5f5);
      --mkt-heat-up: var(--mkt-muted, #d4d4d499);
      --mkt-heat-down: var(--mkt-muted, #d4d4d499);
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0; background: var(--mkt-bg); color: var(--mkt-fg); overflow: hidden;
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      font-size: var(--ui-font-size, 14px); line-height: 1.45;
      display: flex; flex-direction: column;
    }
    button, input, select { font-family: inherit; font-size: inherit; color: inherit; }
    button {
      border: 0; background: transparent; cursor: pointer; border-radius: var(--mkt-radius);
      padding: 5px 9px; white-space: nowrap;
    }
    button:hover { background: var(--mkt-hover); }
    button.sel, button[aria-pressed="true"] { background: var(--mkt-selected); }
    button.nav-active { font-weight: 600; }
    button:disabled { opacity: 0.42; cursor: not-allowed; }
    button:focus-visible, input:focus-visible, select:focus-visible, [tabindex]:focus-visible {
      outline: 2px solid var(--mkt-blue); outline-offset: 2px;
    }
    input, select {
      min-width: 0; border: 1px solid var(--mkt-border); background: var(--mkt-bg);
      border-radius: var(--mkt-radius); padding: 6px 9px;
    }
    select { max-width: 100%; }
    .icon {
      display: inline-flex; width: 28px; height: 28px; padding: 5px;
      align-items: center; justify-content: center; flex-shrink: 0;
    }
    .icon svg { width: 16px; height: 16px; flex-shrink: 0; }
    .muted { color: var(--mkt-muted); }
    .small { font-size: calc(var(--ui-font-size) - 2px); }
    .tiny { font-size: calc(var(--ui-font-size) - 3px); }
    .num { font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
    .mono { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }
    .up { color: var(--mkt-rise); }
    .down { color: var(--mkt-fall); }
    .warn { color: var(--mkt-warn); }
    .flex { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .grow { flex: 1 1 auto; min-width: 0; }
    .right { text-align: right; }
    .wrap { flex-wrap: wrap; }
    .ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* ===== 头部 / 导航 / 状态条 / 横幅（几何照冻结目标 HTML） ===== */
    .head {
      min-height: 48px; display: flex; align-items: center; gap: 7px;
      padding: 8px 14px; border-bottom: 1px solid var(--mkt-border); flex-shrink: 0;
    }
    .brand { font-weight: 650; letter-spacing: -0.025em; white-space: nowrap; }
    .brand-mark { width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; }
    .brand-mark svg { width: 18px; height: 18px; }
    .toolbar { display: flex; gap: 4px; align-items: center; }
    .nav {
      display: flex; align-items: center; padding: 0 12px; gap: 18px;
      border-bottom: 1px solid var(--mkt-border); overflow-x: auto; scrollbar-width: none; flex-shrink: 0;
    }
    .nav button { position: relative; padding: 10px 3px 11px; border-radius: 0; color: var(--mkt-muted); font-weight: 600; }
    .nav button.nav-active { color: var(--mkt-fg); }
    .nav button.nav-active::after {
      content: ""; position: absolute; bottom: 0; height: 2px; left: 0; right: 0; background: var(--mkt-accent);
    }
    .statusbar {
      padding: 8px 14px; display: flex; gap: 12px; align-items: center; border-bottom: 1px solid var(--mkt-border);
      flex-wrap: wrap; font-size: calc(var(--ui-font-size) - 2px); color: var(--mkt-muted); flex-shrink: 0;
    }
    .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--mkt-fall); margin-right: 5px; }
    .dot.off { background: var(--mkt-warn); }
    .breadth { display: flex; width: 76px; height: 4px; border-radius: 3px; overflow: hidden; flex-shrink: 0; }
    .breadth span { display: block; height: 100%; }
    .banner {
      padding: 8px 14px; border-bottom: 1px solid var(--mkt-border);
      color: var(--mkt-warn); font-size: calc(var(--ui-font-size) - 2px); flex-shrink: 0;
    }
