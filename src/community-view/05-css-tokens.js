    /* ---------- Token ---------- */
    /* 颜色字面量只出现在 var() 的回退位：宿主下发了标准变量就用宿主的，没给才落到本机实测值。
       深色是缺省一套（脚本执行前页面不闪白），浅色在 html[data-theme="light"] 下整体覆盖。
       主调走宿主单色（--color-background-inverse／--color-text-inverse，与 Market 视图同源）：
       宿主不下发 --color-primary，旧写法永远落到蓝色回退值，这里是「不像 ZCode」的根因。 */
    :root {
      color-scheme: dark;
      --ui-font-size: .78125rem;   /* 12.5px：参考社区页的整页基准字号 */
      --zc-bg: var(--color-background-primary, #171717);
      --zc-card: var(--color-background-secondary, #171717);
      --zc-soft: var(--color-background-tertiary, #ffffff0d);
      --zc-fg: var(--color-text-primary, #e5e5e5);
      --zc-muted: var(--color-text-secondary, #e5e5e599);
      --zc-faint: var(--color-text-tertiary, #e5e5e54d);
      --zc-disabled: var(--color-text-disabled, #e5e5e54d);
      --zc-border: var(--color-border-primary, #ffffff1a);
      --zc-border-strong: var(--color-border-secondary, #ffffff30);
      --zc-hover: var(--color-background-ghost, #ffffff0d);
      --zc-active: color-mix(in oklab, var(--zc-fg) 16%, transparent);
      --zc-selected: color-mix(in oklab, var(--zc-fg) 11%, transparent);
      --zc-accent: var(--color-background-inverse, #fafafa);
      --zc-on-accent: var(--color-text-inverse, #0a0a0a);
      --zc-accent-soft: color-mix(in oklab, var(--zc-accent) 12%, transparent);
      --zc-focus: var(--color-ring-primary, #38bdf8);
      --zc-info: var(--color-text-info, #38bdf8);
      --zc-danger: var(--color-text-danger, #ef4444);
      --zc-success: var(--color-text-success, #22c55e);
      --zc-warning: var(--color-text-warning, #eab308);
      --zc-popover: color-mix(in oklab, var(--zc-fg) 8%, var(--zc-bg));
      --zc-shadow-md: var(--shadow-md, 0 4px 6px -1px #0000001a);
      --zc-shadow-lg: var(--shadow-lg, 0 10px 15px -3px #0000003d);
      --zc-r-sm: var(--border-radius-sm, 4px);
      --zc-r-md: var(--border-radius-md, 6px);
      --zc-r-lg: var(--border-radius-lg, 8px);
      --zc-r-full: var(--border-radius-full, 9999px);
      --zc-line: var(--border-width-regular, 1px);
      --zc-fs-xs: .83em;
      --zc-fs-sm: .92em;
      --zc-fs-md: 1.08em;
      --zc-fs-lg: 1.17em;
      --zc-fs-xl: 1.33em;
      /* ---------- 参考社区页令牌（--cl-* 同名语义，值挂宿主变量；两套主题只差回退色与混色方向）----------
         背景五阶：page（页面）→ stage（弹幕区，更暗一格）→ card（卡片／气泡）→ elev（按钮／浮 pill）→ input（输入框）；
         文字三级 text／text-sec／text-muted；主按钮黑白反转（primary-bg＝前景色）；六个语义色各有 基色／-fg／-bg／-border。 */
      --zc-cl-bg-page: var(--color-background-primary, #181818);
      --zc-cl-bg-stage: color-mix(in srgb, var(--zc-cl-bg-page) 88%, black);
      --zc-cl-bg-card: color-mix(in srgb, var(--zc-cl-bg-page) 92%, white);
      --zc-cl-bg-elev: color-mix(in srgb, var(--zc-cl-bg-page) 86%, white);
      --zc-cl-bg-input: color-mix(in srgb, var(--zc-cl-bg-page) 94%, black);
      --zc-cl-border: var(--color-border-primary, #ffffff17);
      --zc-cl-border-strong: var(--color-border-secondary, #ffffff38);
      --zc-cl-divider: color-mix(in srgb, var(--zc-cl-text) 8%, transparent);
      --zc-cl-text: var(--color-text-primary, #f4f4f5);
      --zc-cl-text-sec: var(--color-text-secondary, #d4d4d8);
      --zc-cl-text-muted: var(--color-text-tertiary, #a1a1aa);
      --zc-cl-surface: var(--zc-cl-bg-card);
      --zc-cl-surface-2: var(--zc-cl-bg-elev);
      --zc-cl-surface-hover: color-mix(in srgb, var(--zc-cl-bg-page) 80%, white);
      --zc-cl-inset: var(--zc-cl-bg-input);
      --zc-cl-hover: color-mix(in srgb, var(--zc-cl-text) 7%, transparent);
      --zc-cl-fg: var(--zc-cl-text);
      --zc-cl-fg-2: var(--zc-cl-text-sec);
      --zc-cl-fg-muted: var(--zc-cl-text-muted);
      --zc-cl-primary-bg: var(--zc-cl-text);
      --zc-cl-primary-fg: var(--zc-cl-bg-page);
      --zc-cl-primary-hover: color-mix(in srgb, var(--zc-cl-primary-bg) 88%, var(--zc-cl-bg-page));
      --zc-cl-accent-bar: var(--zc-cl-text);
      --zc-cl-blue: var(--color-text-tertiary, #9ca3af);
      --zc-cl-blue-fg: var(--zc-cl-text);
      --zc-cl-blue-bg: color-mix(in srgb, var(--zc-cl-blue) 12%, transparent);
      --zc-cl-blue-border: color-mix(in srgb, var(--zc-cl-blue) 30%, transparent);
      --zc-cl-emerald: var(--color-text-success, #34d399);
      --zc-cl-emerald-fg: var(--color-text-success, #4ade80);
      --zc-cl-emerald-bg: color-mix(in srgb, var(--zc-cl-emerald) 13%, transparent);
      --zc-cl-emerald-border: color-mix(in srgb, var(--zc-cl-emerald) 34%, transparent);
      --zc-cl-amber: var(--color-text-warning, #f59e0b);
      --zc-cl-amber-fg: var(--color-text-warning, #fbbf24);
      --zc-cl-amber-bg: color-mix(in srgb, var(--zc-cl-amber) 14%, transparent);
      --zc-cl-amber-border: color-mix(in srgb, var(--zc-cl-amber) 36%, transparent);
      --zc-cl-rose: var(--color-text-danger, #f43f5e);
      --zc-cl-rose-fg: var(--color-text-danger, #fb7185);
      --zc-cl-rose-bg: color-mix(in srgb, var(--zc-cl-rose) 13%, transparent);
      --zc-cl-rose-border: color-mix(in srgb, var(--zc-cl-rose) 34%, transparent);
      --zc-cl-violet: var(--color-text-info, #38bdf8);
      --zc-cl-violet-fg: var(--color-text-info, #7dd3fc);
      --zc-cl-violet-bg: color-mix(in srgb, var(--zc-cl-violet) 14%, transparent);
      --zc-cl-violet-border: color-mix(in srgb, var(--zc-cl-violet) 34%, transparent);
      --zc-cl-muted-bg: color-mix(in srgb, var(--zc-cl-text-muted) 12%, transparent);
      --zc-cl-muted-border: color-mix(in srgb, var(--zc-cl-text-muted) 28%, transparent);
      --zc-cl-owner: var(--color-text-warning, #facc15);
      --zc-cl-owner-bg: color-mix(in srgb, var(--zc-cl-owner) 15%, transparent);
      --zc-cl-owner-border: color-mix(in srgb, var(--zc-cl-owner) 42%, transparent);
      --zc-cl-owner-fg: var(--zc-cl-owner);
      --zc-cl-seg-bg: var(--zc-cl-bg-input);
      --zc-cl-seg-thumb: var(--zc-cl-surface-hover);
      --zc-cl-seg-thumb-border: color-mix(in srgb, var(--zc-cl-text) 15%, transparent);
      --zc-cl-x-btn-bg: var(--zc-cl-bg-elev);
      --zc-cl-x-btn-fg: var(--zc-cl-text-sec);
      --zc-cl-x-btn-border: var(--zc-cl-border);
      --zc-cl-x-btn-hover-bg: var(--zc-cl-surface-hover);
      --zc-cl-x-btn-hover-fg: var(--zc-cl-text);
      --zc-cl-x-btn-hover-border: var(--zc-cl-border-strong);
      --zc-cl-grid-line: color-mix(in srgb, var(--zc-cl-text) 3%, transparent);
      --zc-cl-selected-bg: color-mix(in srgb, var(--zc-cl-bg-page) 84%, white);
      --zc-cl-link-fg: var(--zc-cl-text-sec);
      --zc-cl-shadow-lg: var(--shadow-lg, 0 18px 44px #00000075, 0 2px 10px #0000004d);
      --zc-cl-shadow-md: var(--shadow-md, 0 10px 26px #00000057);
      --zc-cl-popover-shadow: var(--zc-cl-shadow-lg);
      /* ---------- W2 追加：弹幕芯片头像的六色轮盘（首字母色盘兜底用）----------
         参考项目用六枚实色小圆底按作者名散列取色；这里同样只挂宿主变量＋回退位字面量。 */
      --zc-cl-avatar-1: var(--color-text-info, #60a5fa);
      --zc-cl-avatar-2: var(--color-text-success, #34d399);
      --zc-cl-avatar-3: var(--color-text-warning, #fbbf24);
      --zc-cl-avatar-4: var(--color-text-danger, #f87171);
      --zc-cl-avatar-5: var(--color-ring-primary, #a78bfa);
      --zc-cl-avatar-6: var(--color-text-secondary, #38bdf8);
    }
    html[data-theme="light"] {
      color-scheme: light;
      --zc-bg: var(--color-background-primary, #fafafa);
      --zc-card: var(--color-background-secondary, #f5f5f5);
      --zc-soft: var(--color-background-tertiary, #0d0d0d08);
      --zc-fg: var(--color-text-primary, #404040);
      --zc-muted: var(--color-text-secondary, #404040b3);
      --zc-faint: var(--color-text-tertiary, #40404066);
      --zc-disabled: var(--color-text-disabled, #40404066);
      --zc-border: var(--color-border-primary, #0d0d0d1a);
      --zc-border-strong: var(--color-border-secondary, #0d0d0d33);
      --zc-hover: var(--color-background-ghost, #e5e5e5);
      --zc-accent: var(--color-background-inverse, #0a0a0a);
      --zc-on-accent: var(--color-text-inverse, #fafafa);
      --zc-focus: var(--color-ring-primary, #0ea5e9);
      --zc-info: var(--color-text-info, #0ea5e9);
      --zc-success: var(--color-text-success, #16a34a);
      --zc-danger: var(--color-text-danger, #dc2626);
      --zc-warning: var(--color-text-warning, #ca8a04);
      --zc-popover: var(--color-background-secondary, white);
      --zc-shadow-md: var(--shadow-md, 0 4px 6px -1px #0d0d0d1a);
      --zc-shadow-lg: var(--shadow-lg, 0 10px 15px -3px #0d0d0d2e);
      --zc-cl-bg-page: var(--color-background-primary, #f9fafb);
      --zc-cl-bg-stage: color-mix(in srgb, var(--zc-cl-bg-page) 94%, black);
      --zc-cl-bg-card: var(--color-card, white);
      --zc-cl-bg-elev: color-mix(in srgb, var(--zc-cl-bg-page) 96%, black);
      --zc-cl-bg-input: color-mix(in srgb, var(--zc-cl-bg-page) 93%, black);
      --zc-cl-border: var(--color-border-primary, #0f17221f);
      --zc-cl-border-strong: var(--color-border-secondary, #0f172242);
      --zc-cl-divider: color-mix(in srgb, var(--zc-cl-text) 9%, transparent);
      --zc-cl-text: var(--color-text-primary, #18181b);
      --zc-cl-text-sec: var(--color-text-secondary, #3f3f46);
      --zc-cl-text-muted: var(--color-text-tertiary, #52525b);
      --zc-cl-surface-hover: color-mix(in srgb, var(--zc-cl-bg-page) 90%, black);
      --zc-cl-hover: color-mix(in srgb, var(--zc-cl-text) 6%, transparent);
      --zc-cl-primary-hover: color-mix(in srgb, var(--zc-cl-primary-bg) 86%, var(--zc-cl-bg-page));
      --zc-cl-blue: var(--color-text-tertiary, #52525b);
      --zc-cl-blue-bg: color-mix(in srgb, var(--zc-cl-blue) 8%, transparent);
      --zc-cl-blue-border: color-mix(in srgb, var(--zc-cl-blue) 22%, transparent);
      --zc-cl-emerald: var(--color-text-success, #059669);
      --zc-cl-emerald-fg: var(--color-text-success, #047857);
      --zc-cl-emerald-bg: color-mix(in srgb, var(--zc-cl-emerald) 10%, transparent);
      --zc-cl-emerald-border: color-mix(in srgb, var(--zc-cl-emerald) 30%, transparent);
      --zc-cl-amber: var(--color-text-warning, #d97706);
      --zc-cl-amber-fg: var(--color-text-warning, #b45309);
      --zc-cl-amber-bg: color-mix(in srgb, var(--zc-cl-amber) 11%, transparent);
      --zc-cl-amber-border: color-mix(in srgb, var(--zc-cl-amber) 32%, transparent);
      --zc-cl-rose: var(--color-text-danger, #e11d48);
      --zc-cl-rose-fg: var(--color-text-danger, #be123c);
      --zc-cl-rose-bg: color-mix(in srgb, var(--zc-cl-rose) 10%, transparent);
      --zc-cl-rose-border: color-mix(in srgb, var(--zc-cl-rose) 30%, transparent);
      --zc-cl-violet: var(--color-text-info, #0284c7);
      --zc-cl-violet-fg: var(--color-text-info, #0369a1);
      --zc-cl-violet-bg: color-mix(in srgb, var(--zc-cl-violet) 10%, transparent);
      --zc-cl-violet-border: color-mix(in srgb, var(--zc-cl-violet) 30%, transparent);
      --zc-cl-muted-border: color-mix(in srgb, var(--zc-cl-text-muted) 24%, transparent);
      --zc-cl-owner: var(--color-text-warning, #a16207);
      --zc-cl-owner-bg: color-mix(in srgb, var(--zc-cl-owner) 12%, transparent);
      --zc-cl-owner-border: color-mix(in srgb, var(--zc-cl-owner) 36%, transparent);
      --zc-cl-seg-thumb: var(--zc-cl-bg-card);
      --zc-cl-x-btn-bg: var(--zc-cl-bg-card);
      --zc-cl-selected-bg: color-mix(in srgb, var(--zc-cl-bg-page) 92%, black);
      --zc-cl-link-fg: var(--color-text-primary, #27272a);
      --zc-cl-shadow-lg: var(--shadow-lg, 0 16px 38px #0f172221, 0 2px 8px #0f17220f);
      --zc-cl-shadow-md: var(--shadow-md, 0 8px 22px #0f17221a);
    }
    /* ---------- 基础 ---------- */
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      background: var(--zc-bg);
      color: var(--zc-fg);
      font-family: var(--font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
      font-size: var(--ui-font-size, .875rem);
      line-height: 1.42;
      font-variant-numeric: tabular-nums;   /* 数字等宽全局一条（参考 CL L2511–2513；局部已声明处同值无害） */
      -webkit-font-smoothing: antialiased;
      overflow: hidden;
    }
    h1, h2, h3, p { margin: 0; }
    button { font: inherit; color: inherit; cursor: pointer; }
    button:disabled { cursor: not-allowed; }
    [hidden] { display: none !important; }
    :focus-visible { outline: 2px solid var(--zc-focus); outline-offset: 2px; }
    /* 与 assets 视图同款细滚动条 */
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-thumb { background: var(--zc-border-strong); border-radius: var(--zc-r-full); }
    ::-webkit-scrollbar-track { background: transparent; }
    * { scrollbar-width: thin; scrollbar-color: var(--zc-border-strong) transparent; }
    /* 图标基础类：zcIcon 的 svg 上的表现属性已定描边，这里只管布局尺寸与对齐 */
    .zc-icon { width: 1.15em; height: 1.15em; flex: 0 0 auto; vertical-align: -.2em; }
    .zc-icon-glyph { display: inline-block; min-width: 1.15em; text-align: center; line-height: 1; }
    .zc-icon-state { stroke-width: 1.25; width: 2.5em; height: 2.5em; }
    /* 减少动态效果：不设降档——2026-12-18 站长裁定「所有动画忽略系统减少动态效果」的全插件
       口径（2026-12-28 真机复核维持该裁定；审计更正事实：参考在系统 reduce 下其实会暂停——
       CL L5046–5053，我方仍按裁定忽略。此前的整页 animation/transition 兜底会把弹幕跑马灯
       与各处动效在 reduce 环境钉死，违该口径，撤销）。 */
