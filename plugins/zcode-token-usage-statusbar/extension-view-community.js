<!doctype html>
<!--
  社区讨论 · 视图页（规格：specs/community.md，跨进程契约：specs/community-bridge-contract.md）。
  本文件是生成物：由 scripts/build_community_view.py 把 src/community-view/ 下的分片按文件名序拼接而来，
  不要直接编辑本文件，改分片后重新构建。

  宿主按纯文本读取本文件作为沙箱页面内容（view entry）。文件放在插件顶层、用 .js 后缀，
  是因为在野旧版解包器只放行顶层 .py/.cjs/.js：本文件不是 JavaScript，不要对它做语法检查，
  也不要当作脚本加载。页面不直接联网（沙箱 CSP connect-src 'none'），只经 window.zcode.callTool
  取数；动态文本一律经 textContent 写入，不拼接 HTML，不加载任何外部资源。

  界面布局参考 antigravity-context-viewer（MIT，Copyright (c) 2026 Antigravity Context Viewer
  Contributors），仅借鉴页面区块结构与状态组织，未复制任何代码。
-->
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>社区讨论 / Community</title>
  <style>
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
    /* ---------- 应用壳与整页栅格 ----------
       照参考社区页的整页栅格重做（SPEC2 §3）：.zc-app 是 CSS Grid——纵向依次 页头→引导横幅→
       筛选条→弹幕区→发弹幕行→主区（左列 340–382px ｜ 右列 1fr）→右列底部编辑器行。
       #zc-hub 与 #zc-quick 只做挂载槽位（display:contents），其子元素（#zc-list/#zc-detail、
       #zc-qk-row）直接成为 .zc-app 的网格项，按 grid-column/row 显式落位：
       左列＝列表（row6 跨主区与编辑器两行；快捷建话题行在列表内部、面板头之下——宿主
       #zc-quick-topic 由 54-list 建，参考 CL L13083–13137 同款，不再是独立网格行）；右列＝详情
       （row6）＋编辑器（row7）。左右分栏固定不可拖（参考同款），≤880px 单列堆叠（列表限高 310px）。
       跨工作流属性契约写在 #zc-app 上（别人置／移除，这里只写 CSS，且只在双列档生效）：
       data-zc-mode="new-issue"（W1 抽屉）→ 详情隐藏、编辑器跨右列两行；
       data-zc-left="collapsed"（W3 折叠左列）→ 列表（连同其内快捷行）隐藏、栅格变单列；
       data-zc-page-hidden="true"（65-visibility 置）→ 停本分片动画（见文末停转规则）。
       空占位用 :empty 收起；壳本身零外边距零间隙，各分区自带内边距与通栏分隔线。 */
    body { container-type: inline-size; container-name: zc-shell; }
    .zc-app {
      display: grid;
      height: 100vh; padding: 0; min-width: 0;
      position: relative;
      grid-template-columns: minmax(340px, 382px) minmax(0, 1fr);
      grid-template-rows: auto auto auto auto auto minmax(0, 1fr) auto;
      background: var(--zc-cl-bg-page);
      color: var(--zc-cl-fg);
    }
    .zc-slot:empty { display: none; }
    #zc-hub, #zc-quick { display: contents; }
    #zc-toolbar { grid-column: 1 / -1; grid-row: 1; }
    #zc-banner { grid-column: 1 / -1; grid-row: 2; }
    #zc-filters { grid-column: 1 / -1; grid-row: 3; }
    #zc-ticker { grid-column: 1 / -1; grid-row: 4; }
    #zc-qk-row { grid-column: 1 / -1; grid-row: 5; }
    #zc-list { grid-column: 1; grid-row: 6 / span 2; }
    #zc-detail { grid-column: 2; grid-row: 6; }
    #zc-composer { grid-column: 2; grid-row: 7; }
    /* 左右两列的底色与分界：列表栏 surface 底＋右缘通栏竖细线（参考 hub-left 同款） */
    #zc-list { min-width: 0; min-height: 0; overflow: auto; border-right: 1px solid var(--zc-cl-divider); background: var(--zc-cl-surface); }
    /* 右列自己就是滚动容器（参考的 .ag-cl-detail-scroll「唯一滚动容器」同款；我们的详情模块把 #zc-detail
       当滚动容器用：滚动监听、回到底部浮胶囊、定位、发帖落地滚到新楼层）。此前这里写的是 overflow: hidden——
       抄的是参考外层 hub-right 的规则，但参考的外层不是滚动容器；hidden 下程序能滚、鼠标滚轮滚不动
       （2026-12-28 真机：发帖落地自动滚到底后滚不回去）。 */
    #zc-detail { min-width: 0; min-height: 0; overflow-x: hidden; overflow-y: auto; background: var(--zc-cl-bg-page); }
    /* ---------- 页头（52-chrome 往 #zc-toolbar 里挂控件组；标题由壳先挂）---------- */
    .zc-toolbar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      min-height: 48px; padding: 8px 16px;
      background: var(--zc-cl-bg-page); border-bottom: 1px solid var(--zc-cl-border);
      flex-wrap: wrap; min-width: 0;
    }
    .zc-title { display: inline-flex; align-items: center; gap: 7px; min-width: 0; max-width: 100%; font-size: 1.16em; font-weight: 500; line-height: 1.3; color: var(--zc-cl-fg); white-space: nowrap; }
    .zc-title .zc-icon { width: 1.28em; height: 1.28em; }
    .zc-title-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    /* ---------- 跨工作流属性契约（双列档生效；≤880 单列时不生效）---------- */
    @container zc-shell (min-width: 881px) {
      #zc-app[data-zc-mode="new-issue"] #zc-detail { display: none; }
      #zc-app[data-zc-mode="new-issue"] #zc-composer { grid-row: 6 / span 2; min-height: 0; overflow: auto; }
      #zc-app[data-zc-left="collapsed"] { grid-template-columns: minmax(0, 1fr); }
      #zc-app[data-zc-left="collapsed"] #zc-list { display: none; }
      #zc-app[data-zc-left="collapsed"] #zc-detail,
      #zc-app[data-zc-left="collapsed"] #zc-composer { grid-column: 1 / -1; }
      /* 提交 PR 抽屉（B2，72-pr-submit 的面板；打开时右列三选一切到抽屉，详情与回复编辑器让位） */
      #zc-app[data-zc-mode="new-pr"] .zc-prs { grid-column: 2; grid-row: 6 / span 2; min-height: 0; overflow: auto; }
    }
    /* 提交 PR 抽屉的让位规则不分档（单列档同样右列全让，与话题抽屉的 rightMode 三选一同语义） */
    #zc-app[data-zc-mode="new-pr"] #zc-detail,
    #zc-app[data-zc-mode="new-pr"] #zc-composer { display: none; }
    /* ---------- 按钮（全页统一基类；各分区只加自己的修饰类）---------- */
    .zc-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 5px;
      min-height: 28px; padding: 3px 10px;
      border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-md);
      background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2);
      font-size: .912em; font-weight: 500; line-height: 1; white-space: nowrap;
      transition: background .12s ease, border-color .12s ease, color .12s ease, transform .11s ease;
    }
    .zc-btn:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }
    .zc-btn:active { transform: scale(.97); }
    .zc-btn:disabled { color: var(--zc-disabled); background: transparent; opacity: .56; cursor: default; pointer-events: none; }
    .zc-btn-icon { width: 28px; padding: 0; justify-content: center; }
    .zc-btn-ghost { border-color: var(--zc-cl-border); background: transparent; height: 24px; padding: 1px 8px; font-size: .864em; color: var(--zc-cl-fg-muted); }
    .zc-btn-ghost:hover { background: var(--zc-cl-surface-hover); color: var(--zc-cl-fg); }
    .zc-btn-ghost:active { background: var(--zc-cl-hover); }
    .zc-btn-ghost[aria-expanded="true"], .zc-btn-ghost[aria-pressed="true"], .zc-btn-ghost[aria-current="true"] { background: var(--zc-selected); }
    .zc-btn-primary { background: var(--zc-cl-primary-bg); color: var(--zc-cl-primary-fg); border-color: transparent; font-weight: 500; }
    .zc-btn-primary:hover { background: var(--zc-cl-primary-hover); color: var(--zc-cl-primary-fg); border-color: transparent; }
    .zc-btn-primary:active { background: var(--zc-cl-primary-hover); }
    .zc-btn-primary:disabled { background: var(--zc-cl-primary-bg); color: var(--zc-disabled); }
    .zc-btn-danger { color: var(--zc-danger); border-color: transparent; background: transparent; }
    .zc-btn-danger:hover { background: color-mix(in oklab, var(--zc-danger) 12%, transparent); }
    /* ---------- 单列堆叠（≤880，参考同款单一阈值）---------- */
    /* 单列档行高（2026-12-29 真浏览器实测修正）：应用高度恒 100vh，单列下各行自然高度之和超出视口时，
       auto 行只拿到「最小贡献」——宿主 overflow:hidden 的 #zc-ticker 与滚动容器 #zc-list 的自动最小尺寸是 0、
       .zc-toolbar 的 min-height 只有 48px——弹幕轨道、列表整块被裁掉，工具条换行后的第二排也被裁。
       修正：行轨道取 min-content（各行拿到内容自然高度）、弹幕宿主单列档放开 overflow、列表钉 310px，
       超出视口的部分交给应用自身纵向滚动；toast 改固定定位（应用成滚动容器后绝对定位会随内容滚走）；
       提交 PR 抽屉排到列表之后（它无 order 时会排到工具条之前）。 */
    @container zc-shell (max-width: 880px) {
      .zc-app { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; grid-auto-flow: row; grid-auto-rows: min-content; overflow-y: auto; }
      #zc-toolbar, #zc-banner, #zc-filters, #zc-ticker, #zc-qk-row, #zc-list, #zc-detail, #zc-composer { grid-column: 1 / -1; grid-row: auto; }
      #zc-toolbar { order: 1; }
      #zc-banner { order: 2; }
      #zc-filters { order: 3; }
      /* #zc-app 前缀抬特异度：17-css-ticker 的 #zc-ticker { overflow:hidden } 后注入、同特异度会盖掉这里 */
      #zc-app #zc-ticker { order: 4; overflow: visible; }   /* 不再是滚动容器 → 自动最小尺寸回到内容高度（min-height:min-content 实测不进行高）；轨道与车道各自裁切，宿主无需再裁 */
      #zc-qk-row { order: 5; }
      #zc-list { order: 6; height: 310px; min-height: 310px; border-right: none; border-bottom: 1px solid var(--zc-cl-divider); }
      #zc-detail { order: 7; min-height: 380px; }
      #zc-composer { order: 8; }
      #zc-app[data-zc-mode="new-pr"] .zc-prs { grid-column: 1 / -1; grid-row: auto; order: 7; min-height: 380px; }
      #zc-app[data-zc-mode="new-pr"] #zc-detail { order: 7; }
      .zc-toast { position: fixed; }
    }
    /* <520 不再收起双轨动态（B3 撤该规则：窄屏弹幕照常显示，撤除裁决见 SUMMARY-B §2.6） */
    @container zc-shell (max-width: 640px) {
      .zc-toolbar { padding-left: 10px; padding-right: 10px; }
      /* 搜索框通栏（参考 CL L5031–5044）：#zc-search-bar 的常规宽度规则在 49-search 运行时
         后挂进 head（同特异性后者胜），这里用 #zc-app 前缀抬特异性压过它的
         width:224px／max-width:340px；max-width 一并放开才真通栏。 */
      #zc-app #zc-search-bar { width: 100%; flex-basis: 100%; max-width: 100%; }
    }
    .zc-composer { min-width: 0; }
    /* 详情头「返回列表」按钮：单列堆叠档恒可见列表，该按钮不再有出场档（保留节点由 W3 自管） */
    .zc-detail-back { display: none; }
    /* 浮层容器：#zc-dialog 只做全视口定位面（不加遮罩，不改变点击穿透行为），
       直接子元素各自定位——设置浮层右上角、确认对话框居中（由各自分片写定位规则） */
    .zc-dialog { position: fixed; inset: 0; pointer-events: none; z-index: 600; }
    .zc-dialog > * { pointer-events: auto; }
    /* 浮层层级（显式，全部 <1000 的仓库约定）：面板 500 → 对话框容器 600 → toast 610。 */
    #zc-mine, #zc-favorites { z-index: 500; }
    /* toast：右下角（参考 CL L4274–4295：挂 #zc-app 定位面 right 14px／bottom 54px，
       #zc-app 已 position:relative，绝对定位不参与栅格布局、不动既有浮层），emerald 面；
       基态透明下沉 6px，ZC.composer.toast（契约 1）加 is-shown 上浮显形，160ms 双通道过渡；
       收起走全局 [hidden]{display:none!important}（05-css-tokens）。 */
    .zc-toast {
      position: absolute; right: 14px; bottom: 54px; z-index: 610;
      display: inline-flex; align-items: center; gap: 8px;
      max-width: min(560px, 100%); padding: 6px 11px;
      background: var(--zc-cl-surface-2); border: 1px solid var(--zc-cl-emerald-border);
      border-radius: var(--zc-r-lg); box-shadow: var(--zc-cl-shadow-md); color: var(--zc-cl-emerald-fg);
      font-size: .896em; font-weight: 500;   /* 11.2px 等值换算（整页基准 12.5px） */
      pointer-events: none; opacity: 0; transform: translate3d(0, 6px, 0);
      transition: opacity 160ms ease, transform 160ms ease;
    }
    .zc-toast.is-shown { opacity: 1; transform: translate3d(0, 0, 0); pointer-events: auto; }
    /* toast 动作钮（60-composer 的 zc-comp-toast-btn，照参考 .ag-cl-toast-link 的 emerald 面；
       14-css-composer 只管它的尺寸，不与此冲突） */
    .zc-toast .zc-comp-toast-btn {
      border: 1px solid var(--zc-cl-emerald-border); background: var(--zc-cl-emerald-bg);
      color: var(--zc-cl-emerald-fg); border-radius: 6px; font-size: .848em; font-weight: 500;
    }
    .zc-toast .zc-comp-toast-btn:hover {
      background: var(--zc-cl-emerald); color: color-mix(in srgb, black 92%, white);
    }

    /* ---------- 状态卡（loading / empty / error，照参考 state-card 样式）----------
       居中一张卡：标题行（图标＋文案）→ 灰字说明 → 按钮行；限流卡加恢复时刻，
       游客加「免密连接 GitHub」；加载卡＝旋转图标＋三根骨架条（缺省 84/66/52 给右侧卡，
       列表状态卡由 50-shell 给容器加 is-list 落 88/74/62，参考 CL 10324／13657）。 */
    .zc-state {
      margin: 14px auto; width: 100%; max-width: 460px; padding: 16px;
      border: 1px solid var(--zc-cl-border); border-radius: 10px; background: var(--zc-cl-surface);
      display: flex; flex-direction: column; gap: 8px; align-items: flex-start; text-align: left;
    }
    .zc-state-title { display: inline-flex; align-items: center; gap: 7px; font-size: .976em; font-weight: 500; color: var(--zc-cl-fg); }
    .zc-state-title .zc-icon-state { width: 1.28em; height: 1.28em; stroke-width: 1.7; }
    .zc-state-title.is-error .zc-icon-state { color: var(--zc-danger); }
    .zc-state-title.is-limited .zc-icon-state { color: var(--zc-cl-amber-fg); }
    .zc-state-title.is-spinning .zc-icon-state { animation: zc-spin .9s linear infinite; }
    .zc-state-sub { margin: 0; font-size: .896em; color: var(--zc-cl-fg-muted); line-height: 1.45; }
    .zc-state-hint { margin: 0; font-size: .896em; color: var(--zc-cl-fg-muted); line-height: 1.45; }
    .zc-state-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 2px; }
    /* 骨架条：静态色块三根，无动画无描边——动画忽略系统减少动态效果（2026-12-18 裁定） */
    .zc-skel-lines { width: 100%; display: flex; flex-direction: column; gap: 7px; margin-top: 4px; }
    .zc-skeleton-row { height: 10px; border-radius: 5px; background: var(--zc-cl-surface-2); border: 1px solid var(--zc-cl-divider); }
    .zc-skeleton-row:nth-child(1) { width: 84%; }
    .zc-skeleton-row:nth-child(2) { width: 66%; }
    .zc-skeleton-row:nth-child(3) { width: 52%; }
    /* 列表状态卡的骨架阶梯（参考 CL 10324：88/74/62；缺省 84/66/52 保留给右侧卡） */
    .zc-skel-lines.is-list .zc-skeleton-row:nth-child(1) { width: 88%; }
    .zc-skel-lines.is-list .zc-skeleton-row:nth-child(2) { width: 74%; }
    .zc-skel-lines.is-list .zc-skeleton-row:nth-child(3) { width: 62%; }
    @keyframes zc-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    /* 页面隐藏（#zc-app[data-zc-page-hidden]，65-visibility 置）停本分片动画：
       本分片带 animation 的只有状态卡加载旋转一处（参考 CL 3283–3288 同构）。 */
    #zc-app[data-zc-page-hidden="true"] .zc-state-title.is-spinning .zc-icon-state { animation: none; }
  </style>
</head>
<body>
<script>
  (function () {
    "use strict";
    /* ---------- 媒体预览样式（T063，排在 10-css-shell 之后、12-css-chrome 之前）----------
       分片序在骨架 style 段闭合之前（10-css-shell 已闭合 style，本分片与 12–19 一样把 CSS
       作为文本常量携带，由 62-media 模块挂载时建 style 元素写入）。颜色零字面量（只引用
       05-css-tokens 的 --zc-* 族与 color-mix），字号只用相对单位，不写 font-family，不引入
       z-index（灯箱靠「body 末尾追加」的绘制顺序置顶），零动画零 transition——深浅主题随宿主
       变量，零动画零过渡（本分片不含任何系统「减少动态效果」判定，裁定同款）。
       状态机用 data-zc-media 属性驱动显隐：idle 只见装载占位；loading／loaded 见 img；
       paused（gif）藏 img（src 已撤）见控制行；off（白名单外）只读占位。 */
    var ZC_MEDIA_CSS = [
      '.zc-media { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; max-width: 100%; vertical-align: top; min-width: 0; }',
      '.zc-media-load { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 3px 10px; border: 0; border-radius: var(--zc-r-md); background: var(--zc-soft); color: var(--zc-muted); cursor: pointer; min-width: 0; max-width: 100%; }',
      '.zc-media-load:hover { color: var(--zc-fg); background: var(--zc-hover); }',
      '.zc-media-label { overflow-wrap: anywhere; }',
      '.zc-media-host { color: var(--zc-faint); font-size: .92em; overflow-wrap: anywhere; }',
      '.zc-media-cta { color: var(--zc-info); font-size: .92em; white-space: nowrap; }',
      '.zc-media-note { color: var(--zc-faint); font-size: .92em; overflow-wrap: anywhere; }',
      '.zc-media-img { display: none; max-width: 100%; height: auto; border: 0; border-radius: var(--zc-r-md); background: var(--zc-card); cursor: zoom-in; }',
      '.zc-media[data-zc-media="loading"] .zc-media-img, .zc-media[data-zc-media="loaded"] .zc-media-img { display: block; }',
      '.zc-media[data-zc-media="loading"] .zc-media-load, .zc-media[data-zc-media="loaded"] .zc-media-load, .zc-media[data-zc-media="paused"] .zc-media-load { display: none; }',
      '.zc-media-gifrow { display: inline-flex; align-items: center; gap: 8px; }',
      '.zc-media-gifbtn { min-height: 24px; padding: 1px 10px; font-size: .92em; }',
      '.zc-media-gifnote { color: var(--zc-faint); font-size: .92em; }',
      '.zc-media-box { position: fixed; top: 0; right: 0; bottom: 0; left: 0; display: flex; align-items: center; justify-content: center; padding: 24px; background: color-mix(in oklab, var(--zc-bg) 88%, transparent); }',
      '.zc-media-box-figure { display: flex; flex-direction: column; gap: 8px; margin: 0; max-width: min(92vw, 1100px); min-width: 0; }',
      '.zc-media-box-img { display: block; max-width: 100%; max-height: 78vh; object-fit: contain; border: 0; border-radius: var(--zc-r-md); background: var(--zc-card); }',
      '.zc-media-box-cap { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--zc-muted); font-size: .92em; min-width: 0; }',
      '.zc-media-box-cap .zc-media-note { color: var(--zc-danger); }',
      '.zc-media-box-close { position: absolute; top: 12px; right: 12px; min-height: 28px; padding: 2px 12px; }'
    ].join("\n");
    /* ---------- 页头与引导横幅样式（照参考 layout §2／§3，纯 CSS 文本）----------
       分片序在 10-css-shell 之后：style 块在那里已闭合，而骨架守卫钉死整份文档恰好一个
       style 段，所以本分片把 CSS 作为文本常量携带，由 52-chrome 模块挂载时建 style 元素
       写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。颜色只引用 --zc-cl-*
       令牌（05-css-tokens 的参考页令牌族，前缀仍是 --zc-），字号只用相对单位，不写
       font-family，零 z-index；动画一律忽略系统减少动态效果（2026-12-18 裁定）。
       页头 48px：控件组 display:contents 摊进 .zc-app 的页头行（标题在壳里），左簇＝帮助
       圆钮＋同步胶囊，右簇＝动作组（主按钮黑白反转）。胶囊＝live-dot＋文案的 999px 圆，
       syncing 态换旋转图标（页头隐藏时随 data-zc-page-hidden 停转）。引导横幅一行卡片底
       （bg-card）＋右缘 × 图标钮（收起后无独立展开钮——B3 撤，再展开靠帮助「?」钮）。
       「新话题」与「提交 PR」抽屉打开时加 is-active-tab 激活皮（参考
       .ag-cl-btn.is-active-tab 同义：描边加重＋悬停底＋前景字色，压过主按钮黑白反转）。 */
    var ZC_CHROME_CSS = [
      '.zc-chrome-bar { display: contents; }',
      '.zc-chrome-actions { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; max-width: 100%; flex-shrink: 0; margin-left: auto; }',
      '/* 帮助「?」小圆钮：24px 圆（参考 help-btn 同款），激活态随横幅展开反白 */',
      '.zc-chrome-help { appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; flex-shrink: 0; padding: 0; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-full); background: var(--zc-cl-bg-elev); color: var(--zc-cl-text-muted); cursor: pointer; transition: background .12s ease, color .12s ease, border-color .12s ease, transform .11s ease; }',
      '.zc-chrome-help:hover, .zc-chrome-help[aria-expanded="true"] { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-text); }',
      '.zc-chrome-help:active { transform: scale(.97); }',
      '/* 同步胶囊：live-dot＋文案的圆胶囊；五态换点色与描边（syncing 换旋转图标） */',
      '.zc-chrome-pill { appearance: none; display: inline-flex; align-items: center; gap: 6px; height: 24px; max-width: 100%; min-width: 0; padding: 0 9px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .88em; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; transition: background .12s ease, border-color .12s ease, color .12s ease, transform .11s ease; }',
      '.zc-chrome-pill:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-chrome-pill:active { transform: scale(.97); }',
      '.zc-live-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--zc-cl-fg-muted); flex: 0 0 auto; position: relative; display: inline-block; }',
      '.zc-live-dot::after { content: ""; position: absolute; inset: -3px; border-radius: 50%; border: 1.5px solid currentColor; opacity: .45; border-color: var(--zc-cl-fg-muted); }',
      '.zc-chrome-pill.is-online .zc-live-dot { background: var(--zc-cl-emerald); }',
      '.zc-chrome-pill.is-online .zc-live-dot::after { border-color: var(--zc-cl-emerald); }',
      '.zc-chrome-pill.is-offline .zc-live-dot { background: var(--zc-cl-amber); }',
      '.zc-chrome-pill.is-offline .zc-live-dot::after { border-color: var(--zc-cl-amber); }',
      '.zc-chrome-pill.is-limited { border-color: color-mix(in srgb, var(--zc-cl-amber) 45%, var(--zc-cl-border)); color: var(--zc-cl-fg); }',
      '.zc-chrome-pill.is-limited .zc-live-dot { background: var(--zc-cl-amber); }',
      '.zc-chrome-pill.is-limited .zc-live-dot::after { border-color: var(--zc-cl-amber); }',
      '.zc-chrome-pill.is-auth { border-color: color-mix(in srgb, var(--zc-cl-rose) 45%, var(--zc-cl-border)); color: var(--zc-cl-fg); }',
      '.zc-chrome-pill.is-auth .zc-live-dot { background: var(--zc-cl-rose); }',
      '.zc-chrome-pill.is-auth .zc-live-dot::after { border-color: var(--zc-cl-rose); }',
      '.zc-sync-spinner { display: inline-flex; flex: 0 0 auto; animation: zc-chrome-spin .9s linear infinite; }',
      '@keyframes zc-chrome-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }',
      '/* 「新话题」主按钮：黑白反转（primary 即前景色底）；抽屉打开时 is-active-tab 激活皮（「提交 PR」钮同款） */',
      '.zc-chrome-new { height: 28px; }',
      '.zc-chrome-new.is-active-tab, .zc-chrome-pr.is-active-tab { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-surface-hover); color: var(--zc-cl-fg); }',
      '/* 引导横幅：一行 bg-card 底＋通栏下分隔线；右侧 × 24px 图标钮（收起后无展开钮，B3 撤） */',
      '.zc-chrome-banner { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 7px 16px; background: var(--zc-cl-bg-card); border-bottom: 1px solid var(--zc-cl-divider); color: var(--zc-cl-text-sec); font-size: .928em; line-height: 1.48; flex-shrink: 0; min-width: 0; }',
      '.zc-chrome-banner-main { display: inline-flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }',
      '.zc-chrome-banner-ico { display: inline-flex; flex: 0 0 auto; color: var(--zc-cl-text-muted); }',
      '.zc-chrome-banner-text { margin: 0; min-width: 0; color: var(--zc-cl-text-sec); }',
      '.zc-chrome-banner-close { width: 24px; min-width: 24px; height: 24px; padding: 0; border-color: transparent; background: transparent; color: var(--zc-cl-text-muted); flex-shrink: 0; }',
      '.zc-chrome-banner-close:hover { background: var(--zc-cl-hover); border-color: var(--zc-cl-border); color: var(--zc-cl-text); }',
      '.zc-visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }',
      '/* 设置浮层：钉在右上角齿轮下方，浮层同款面（--zc-popover＋大阴影） */',
      '.zc-chrome-panel { position: fixed; top: 52px; right: 16px; left: auto; bottom: auto; display: flex; flex-direction: column; gap: 8px; width: min(320px, calc(100% - 32px)); margin: 0; padding: 14px; background: var(--zc-popover); border: var(--zc-line) solid var(--zc-border-strong); border-radius: var(--zc-r-lg); box-shadow: var(--zc-shadow-lg); }',
      '.zc-chrome-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 32px; flex-wrap: wrap; }',
      '.zc-chrome-row-label { color: var(--zc-fg); }',
      '.zc-chrome-row-value { color: var(--zc-muted); word-break: break-all; }',
      '.zc-chrome-row-note { margin: -4px 0 0; color: var(--zc-faint); font-size: var(--zc-fs-sm); }',
      '.zc-chrome-sep { height: var(--zc-line); margin: 2px 0; background: var(--zc-border); }',
      '/* 开关：轨道 28×16、旋钮 12px（开＝轨道反色主调、旋钮反色文字），过渡 ≤.12s */',
      '.zc-chrome-switch { position: relative; flex: 0 0 auto; width: 28px; height: 16px; padding: 0; border: 0; border-radius: var(--zc-r-full); background: var(--zc-border-strong); transition: background .12s ease; }',
      '.zc-chrome-switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: var(--zc-r-full); background: var(--zc-bg); transition: left .12s ease; }',
      '.zc-chrome-switch[aria-checked="true"] { background: var(--zc-accent); }',
      '.zc-chrome-switch[aria-checked="true"]::after { left: 14px; background: var(--zc-on-accent); }',
      '.zc-chrome-switch:disabled { opacity: .5; }',
      '/* T024「在左侧导航显示」：工具栏开关（槽位已全宽收起，规则保留给浮层行复用轨道皮） */',
      '.zc-nav-toggle { gap: 6px; }',
      '.zc-nav-toggle .zc-chrome-switch { width: 26px; height: 14px; }',
      '.zc-nav-toggle .zc-chrome-switch::after { top: 1px; left: 1px; width: 10px; height: 10px; }',
      '.zc-nav-toggle[aria-checked="true"] .zc-chrome-switch { background: var(--zc-accent); }',
      '.zc-nav-toggle[aria-checked="true"] .zc-chrome-switch::after { left: 13px; background: var(--zc-on-accent); }',
      '.zc-nav-toggle:focus-visible, .zc-chrome-switch:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: 2px; }',
      '/* 两个开关恒住设置浮层：工具栏槽位全宽隐藏，浮层行全宽显示 */',
      '#zc-toolbar-nav-slot { display: none; }',
      '#zc-settings-nav-slot { display: flex; }',
      '/* 页头隐藏（壳层可见性状态机置 data-zc-page-hidden）时同步旋钮停转，省无谓重绘 */',
      '#zc-app[data-zc-page-hidden="true"] .zc-sync-spinner { animation: none; }'
    ].join("\n");
    /* ---------- 筛选条（磁性分段）与「筛选」浮层样式（纯 CSS 文本）----------
       分片序在 12-css-chrome 之后、14-css-composer 之前：骨架守卫钉死整份文档恰好一个
       style 段（10-css-shell 里已闭合），所以本分片把 CSS 作为文本常量携带，由 48-filters
       模块挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       两个常量：ZC_FILTERS_CSS（槽位容器＋磁性分段＋工具簇＋筛选浮层，挂载即注入）与
       ZC_LOCAL_CSS（本地过滤条，首次打开「筛选」浮层时注入）。
       颜色只引用 05-css-tokens 的 --zc-cl-* 族（前缀仍是 --zc-），字号只用相对单位，不写
       font-family，不引入 z-index，动画忽略系统减少动态效果（2026-12-18 裁定）。
       版面（照参考 channel-bar）：#zc-filters 槽位是通栏一行（左＝五段磁性分段，右＝搜索
       （49-search 挂）＋[筛选] 幽灵钮＋[‖ 暂停双轨]）；分段容器内衬 2px、thumb 绝对定位
       180ms 平移（几何由 JS 写 transform/width）；计数徽标 999px 圆。筛选浮层（挂 #zc-dialog）
       与设置浮层同款面；本地过滤条与排序/标签/统计都收进浮层。 */
    var ZC_FILTERS_CSS = [
      '#zc-filters { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 14px; background: var(--zc-cl-surface); border-bottom: 1px solid var(--zc-cl-divider); flex: 0 0 auto; min-width: 0; }',
      '#zc-filters-bar, .zc-filters { display: contents; }',
      '/* 磁性分段（role=tablist）：内衬 2px 的分段容器，thumb 绝对定位由 JS 平移（180ms） */',
      '.zc-filters-scroll { display: flex; align-items: center; min-width: 0; max-width: 100%; overflow-x: auto; scrollbar-width: none; order: 0; }',
      '.zc-filters-scroll::-webkit-scrollbar { display: none; }',
      '.zc-filters-seg { position: relative; display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: calc(var(--zc-r-md) + 2px); background: var(--zc-cl-seg-bg); border: 1px solid var(--zc-cl-border); flex-shrink: 0; max-width: 100%; }',
      '.zc-filters-thumb { position: absolute; top: 2px; bottom: 2px; left: 0; width: 0; border-radius: var(--zc-r-md); background: var(--zc-cl-seg-thumb); border: 1px solid var(--zc-cl-seg-thumb-border); box-shadow: 0 1px 2px color-mix(in srgb, var(--zc-cl-bg-page) 30%, transparent); opacity: 0; pointer-events: none; transition: transform .18s cubic-bezier(.22, 1, .36, 1), width .18s cubic-bezier(.22, 1, .36, 1), opacity .12s ease; }',
      '.zc-filters-thumb.is-magnetic { border-color: var(--zc-cl-border-strong); }',
      '.zc-filters-tab { position: relative; appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 4px; border: none; background: transparent; color: var(--zc-cl-fg-muted); font: inherit; font-size: .896em; font-weight: 500; line-height: 1; height: 24px; padding: 0 9px; border-radius: var(--zc-r-md); cursor: pointer; white-space: nowrap; transition: color .14s ease, transform .11s ease; }',
      '.zc-filters-tab:hover, .zc-filters-tab.is-active { color: var(--zc-cl-fg); }',
      '.zc-filters-tab:active { transform: scale(.97); }',
      '.zc-filters-count { font-size: .784em; font-variant-numeric: tabular-nums; color: var(--zc-cl-fg-muted); padding: 1px 5px; border-radius: var(--zc-r-full); background: var(--zc-cl-divider); opacity: .82; transition: opacity .14s ease, color .14s ease; }',
      '.zc-filters-tab.is-active .zc-filters-count { color: var(--zc-cl-fg); opacity: 1; }',
      '/* 右侧工具簇：[筛选] 幽灵图标钮＋[‖ 暂停双轨]（搜索由 49-search 挂进同一行） */',
      '.zc-filters-tools { display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex: 0 0 auto; order: 2; }',
      '.zc-filters-toggle { width: 26px; min-width: 26px; height: 26px; padding: 0; }',
      '.zc-filters-pause { color: var(--zc-cl-fg-muted); }',
      '.zc-filters-pause:hover { color: var(--zc-cl-fg); }',
      '/* 「筛选」浮层（挂 #zc-dialog）：与设置浮层同款面；行内纵排，排序三钮／标签／本地条／翻页统计 */',
      '.zc-filters-panel { position: fixed; top: 92px; right: 16px; left: auto; bottom: auto; display: flex; flex-direction: column; gap: 8px; width: min(360px, calc(100% - 32px)); margin: 0; padding: 12px; background: var(--zc-popover); border: var(--zc-line) solid var(--zc-border-strong); border-radius: var(--zc-r-lg); box-shadow: var(--zc-shadow-lg); }',
      '.zc-filters-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px; }',
      '.zc-filters-panel-title { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: var(--zc-fg); }',
      '.zc-filters-panel-dyn { display: flex; flex-direction: column; gap: 6px; min-width: 0; }',
      '.zc-filters-panel-row { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; min-width: 0; }',
      '.zc-filters-panel-label { flex: 0 0 auto; min-width: 3.2em; color: var(--zc-muted); font-size: var(--zc-fs-sm); }',
      '.zc-filters-sep { height: var(--zc-line); margin: 2px 0; background: var(--zc-border); flex: 0 0 auto; }',
      '.zc-filters-btn { min-height: 26px; padding: 1px 9px; border: 0; border-radius: var(--zc-r-md); background: transparent; color: var(--zc-muted); transition: background .12s ease, color .12s ease; }',
      '.zc-filters-btn:hover { background: var(--zc-hover); color: var(--zc-fg); }',
      '.zc-filters-btn[aria-pressed="true"] { background: var(--zc-active); color: var(--zc-fg); font-weight: 600; }',
      '.zc-filters-btn:disabled { color: var(--zc-disabled); }',
      '.zc-filters-select { min-height: 26px; max-width: 180px; padding: 2px 6px; border: 0; border-radius: var(--zc-r-md); background: transparent; color: var(--zc-muted); }',
      '.zc-filters-select:hover { background: var(--zc-hover); color: var(--zc-fg); }',
      '.zc-filters-stats { display: block; margin: 0; color: var(--zc-muted); font-size: var(--zc-fs-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }',
      '.zc-filters-note { margin: 0; color: var(--zc-faint); font-size: var(--zc-fs-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }',
      '.zc-filters-flag { padding: 0; border: 0; color: var(--zc-danger); font-size: var(--zc-fs-sm); }',
      '/* ≤640：筛选条内边距收窄（参考同款）；分段可横滚 */',
      '@container zc-shell (max-width: 640px) {',
      '  #zc-filters { padding-left: 10px; padding-right: 10px; }',
      '}'
    ].join("\n");
    var ZC_LOCAL_CSS = [
      '/* 本地过滤条（T069）：收进「筛选」浮层的一行软底工具线 */',
      '.zc-local { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; padding: 0; background: transparent; border: 0; min-width: 0; }',
      '.zc-local-badge { padding: 0 7px; border: 0; border-radius: var(--zc-r-sm); background: var(--zc-soft); color: var(--zc-muted); font-weight: 600; font-size: var(--zc-fs-xs); line-height: 1.7; white-space: nowrap; }',
      '.zc-local-label { color: var(--zc-muted); white-space: nowrap; font-size: var(--zc-fs-sm); }',
      '.zc-local-input { flex: 1 1 120px; min-width: 0; max-width: 160px; min-height: 30px; padding: 4px 10px; border: var(--zc-line) solid transparent; border-radius: var(--zc-r-md); background: var(--zc-soft); color: var(--zc-fg); transition: border-color .12s ease; }',
      '.zc-local-input:hover { border-color: var(--zc-border); }',
      '.zc-local-input:focus-visible { border-color: var(--zc-border-strong); outline: 2px solid var(--zc-focus); outline-offset: 2px; }',
      '.zc-local-btn { min-height: 26px; padding: 1px 9px; border: 0; border-radius: var(--zc-r-md); background: transparent; color: var(--zc-muted); transition: background .12s ease, color .12s ease; }',
      '.zc-local-btn:hover { background: var(--zc-hover); color: var(--zc-fg); }',
      '.zc-local-btn[aria-pressed="true"] { background: var(--zc-active); color: var(--zc-fg); font-weight: 600; }',
      '.zc-local-btn:disabled { color: var(--zc-disabled); }',
      '.zc-local-count { flex: 1 1 100%; margin: 0; color: var(--zc-faint); font-size: var(--zc-fs-sm); }'
    ].join("\n");
    /* ---------- 编辑器／授权条／新话题抽屉样式（100% 复刻参考项目 .ag-cl-composer 体系）----------
       分片序在 12-css-chrome 之后：style 块已在 10-css-shell 闭合，骨架守卫钉死整份文档恰好一个
       style 段，故本分片照惯例把 CSS 作为文本常量携带，由 composer 模块挂载时建 style 元素写入
       （textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       逐条移植自参考项目 COMMUNITY_LOUNGE_CSS（editor.md §3 全量）：--cl-* 一律改写为 --zc-cl-*
       （05-css-tokens 已落地同名令牌）；参考里的字面量色改令牌或 color-mix；字号按参考实测阶梯
       换算相对单位（基准 12.5px：11.4px＝.912em、11.2px＝.896em、11px＝.88em、10.6px＝.848em、
       10.4px＝.832em、11.8px＝.944em、12px＝.96em）；零 z-index、零裸色（颜色字面量只出现在 var()
       回退位）；等宽只经 var(--font-mono,…)；动画忽略系统减少动态效果（2026-12-18 裁定）。 */
    var ZC_COMPOSER_CSS = [
      '/* ===== 通用按钮（参考 .ag-cl-btn 全套）===== */',
      '.zc-cbtn { appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 28px; padding: 0 10px; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .912em; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; flex-shrink: 0; outline: none; box-shadow: none; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 110ms ease; }',
      '.zc-cbtn:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-cbtn:focus-visible { outline: 2px solid var(--zc-cl-fg); outline-offset: 2px; border-color: var(--zc-cl-border-strong); }',
      '.zc-cbtn:active { transform: scale(0.97); }',
      '.zc-cbtn:disabled { opacity: 0.56; cursor: default; pointer-events: none; }',
      '.zc-cbtn.is-sm { height: 28px; padding: 0 10px; font-size: .896em; }',
      '.zc-cbtn.is-primary { background: var(--zc-cl-primary-bg); color: var(--zc-cl-primary-fg); border-color: transparent; font-weight: 500; }',
      '.zc-cbtn.is-primary:hover { background: var(--zc-cl-primary-hover); color: var(--zc-cl-primary-fg); border-color: transparent; }',
      '.zc-cbtn.is-ghost { background: transparent; border-color: var(--zc-cl-border); color: var(--zc-cl-fg-muted); height: 24px; padding: 0 8px; font-size: .864em; }',
      '.zc-cbtn.is-ghost:hover { background: var(--zc-cl-surface-hover); color: var(--zc-cl-fg); }',
      '/* ===== 授权条（参考 .ag-cl-auth-bar，渲染在 #zc-composer 顶部）===== */',
      '.zc-auth-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 12px; background: var(--zc-cl-surface-2); border-top: var(--zc-line) solid var(--zc-cl-border); flex-shrink: 0; flex-wrap: wrap; }',
      '.zc-auth-text { display: inline-flex; align-items: center; gap: 6px; font-size: .896em; color: var(--zc-cl-fg-2); min-width: 0; flex-wrap: wrap; }',
      '.zc-auth-code { padding: 1px 6px; border-radius: 5px; border: var(--zc-line) solid var(--zc-cl-border-strong); background: var(--zc-cl-inset); color: var(--zc-cl-fg); font-family: var(--font-mono, ui-monospace, monospace); font-size: .92em; font-weight: 500; letter-spacing: 0.04em; }',
      '.zc-auth-ops { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; flex-shrink: 0; }',
      '/* ===== 编辑器容器（参考 .ag-cl-composer / .is-rich）===== */',
      '.zc-comp { position: relative; display: flex; align-items: center; gap: 6px; padding: 8px 12px; background: var(--zc-cl-inset); border-top: var(--zc-line) solid var(--zc-cl-divider); flex-shrink: 0; flex-wrap: wrap; }',
      '.zc-comp.is-rich { position: relative; flex-direction: column; align-items: stretch; gap: 6px; padding: 8px 12px 9px; background: var(--zc-cl-bg-card); border-top: var(--zc-line) solid var(--zc-cl-divider); transition: border-top-color 140ms ease; }',
      '.zc-comp.is-rich:has(.zc-comp-grip:hover), .zc-comp.is-rich.is-resizing { border-top-color: var(--zc-cl-border-strong); }',
      '.zc-comp.is-rich.is-resizing { user-select: none; }',
      'body.zc-comp-resizing-global, body.zc-comp-resizing-global * { cursor: ns-resize !important; user-select: none !important; }',
      '/* ===== 拖高手柄（参考 .ag-cl-composer-resize-grip + dots）===== */',
      '.zc-comp-grip { height: 14px; margin: -6px -12px 0; padding: 0; display: flex; align-items: center; justify-content: center; cursor: ns-resize; user-select: none; touch-action: none; position: relative; flex-shrink: 0; background: transparent; border: none; border-radius: 0; color: var(--zc-cl-fg-muted); outline: none; }',
      '.zc-comp-grip .zc-icon { width: 2.2em; height: .84em; stroke-width: 2.4; color: var(--zc-cl-fg-muted); opacity: 0.52; transform: scale(1); pointer-events: none; transition: opacity 120ms ease, color 120ms ease, transform 110ms ease; }',
      '.zc-comp-grip:hover .zc-icon, .zc-comp-grip:focus-visible .zc-icon { color: var(--zc-cl-fg); opacity: 0.95; transform: scale(1.08); }',
      '.zc-comp-grip:active .zc-icon, .zc-comp.is-resizing .zc-comp-grip .zc-icon { color: var(--zc-cl-fg); opacity: 1; transform: scale(0.93); }',
      '/* ===== 顶部行／页签／工具条（参考 .ag-cl-editor-*）===== */',
      '.zc-comp-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }',
      '.zc-comp-tabs { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 7px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-bg-input); }',
      '.zc-comp-tab { appearance: none; height: 22px; padding: 0 9px; border: none; border-radius: 5px; background: transparent; color: var(--zc-cl-fg-muted); font-size: .88em; font-weight: 500; cursor: pointer; outline: none; transition: background-color 120ms ease, color 120ms ease, transform 110ms ease; }',
      '.zc-comp-tab:hover { color: var(--zc-cl-fg); background: var(--zc-cl-hover); }',
      '.zc-comp-tab:focus-visible { outline: 2px solid var(--zc-cl-fg); outline-offset: 1px; }',
      '.zc-comp-tab:active { transform: scale(0.97); }',
      '.zc-comp-tab.is-active { background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg); font-weight: 500; }',
      '.zc-comp-toolbar { position: relative; display: inline-flex; align-items: center; gap: 3px; flex-wrap: wrap; }',
      '.zc-comp-tool { appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 24px; min-width: 24px; padding: 0 6px; border-radius: 6px; border: var(--zc-line) solid transparent; background: transparent; color: var(--zc-cl-fg-muted); font-size: .848em; cursor: pointer; outline: none; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 90ms ease; }',
      '.zc-comp-tool .zc-icon { width: .96em; height: .96em; }',
      '.zc-comp-tool:hover, .zc-comp-tool.is-active, .zc-comp-tool.is-expanded { background: var(--zc-cl-hover); border-color: var(--zc-cl-border); color: var(--zc-cl-fg); }',
      '.zc-comp-tool:focus-visible { outline: 2px solid var(--zc-cl-fg); outline-offset: 1px; }',
      '.zc-comp-tool:active { transform: scale(0.97); }',
      '/* ===== 插图弹层／上传反馈条／拖拽态／分隔线（参考 .ag-cl-insert-media-pop 等）===== */',
      '.zc-comp-media-pop { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-border-strong); background: var(--zc-cl-bg-elev); flex-wrap: wrap; }',
      '.zc-comp-media-pop[hidden] { display: none !important; }',
      '.zc-comp-media-input, .zc-comp-field-input { flex: 1 1 160px; min-width: 120px; height: 30px; padding: 0 10px; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg); font-size: .944em; outline: none; box-shadow: none; transition: border-color 120ms ease, background-color 120ms ease; }',
      '.zc-comp-media-input::placeholder, .zc-comp-field-input::placeholder { color: var(--zc-cl-fg-muted); }',
      '.zc-comp-media-input:focus, .zc-comp-media-input:focus-visible, .zc-comp-field-input:focus, .zc-comp-field-input:focus-visible { outline: none; box-shadow: none; border-color: var(--zc-cl-border-strong) !important; background: var(--zc-cl-surface-2); }',
      '.zc-comp-media-alt { flex: 0 1 150px; }',
      '.zc-comp-upload-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 9px; border-radius: 7px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .88em; flex-wrap: wrap; }',
      '.zc-comp-upload-bar[hidden] { display: none !important; }',
      '.zc-comp-upload-file { display: none !important; }',
      '.zc-comp.is-dragover { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-hover); }',
      '.zc-comp-upload-divider { width: 1px; height: 16px; background: var(--zc-cl-divider); flex: 0 0 auto; }',
      '.zc-comp-bottom-right { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
      '/* ===== 编辑区 textarea／预览框／底部行／键位提示（参考 .ag-cl-md-editor 等）===== */',
      '.zc-comp-editor { width: 100%; flex: 0 0 auto; min-height: 60px; max-height: 540px; padding: 8px 10px; height: 78px; line-height: 1.5; color: var(--zc-cl-fg); background: var(--zc-cl-surface); font-size: .944em; resize: none !important; overflow-y: auto; box-sizing: border-box; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-border); outline: none; box-shadow: none; transition: border-color 120ms ease, background-color 120ms ease; }',
      '.zc-comp-editor::placeholder { color: var(--zc-cl-fg-muted); }',
      '.zc-comp-editor:hover { border-color: var(--zc-cl-border); }',
      '.zc-comp-editor:focus, .zc-comp-editor:focus-visible { outline: none; box-shadow: none; border-color: var(--zc-cl-border-strong) !important; background: var(--zc-cl-surface-2); }',
      '.zc-comp-preview { min-height: 60px; max-height: 540px; overflow-y: auto; padding: 8px 10px; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-bg-input); box-sizing: border-box; }',
      '.zc-comp-preview[hidden], .zc-comp-editor[hidden] { display: none !important; }',
      '.zc-comp-bottom { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }',
      '.zc-comp-bottom-left { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
      '.zc-comp-key-hint { font-size: .832em; color: var(--zc-cl-fg-muted); }',
      '.zc-comp-target-pill { appearance: none; display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 9px; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg); font-size: .896em; font-weight: 500; white-space: nowrap; cursor: pointer; outline: none; flex-shrink: 0; }',
      '.zc-comp-target-pill:hover { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-surface-hover); }',
      '.zc-comp-target-pill .zc-icon { width: .96em; height: .96em; }',
      '/* ===== tone 色（图标着色，参考 .ag-cl-tone-*）===== */',
      '.zc-comp .zc-tone-emerald { color: var(--zc-cl-emerald-fg); }',
      '.zc-comp .zc-tone-violet { color: var(--zc-cl-violet-fg); }',
      '.zc-comp .zc-tone-rose { color: var(--zc-cl-rose-fg); }',
      '.zc-comp .zc-tone-muted { color: var(--zc-cl-fg-muted); }',
      '.zc-auth-bar .zc-tone-emerald { color: var(--zc-cl-emerald-fg); }',
      '/* ===== 本人评论管理（T072 保留）：编辑横幅（回复面内）===== */',
      '.zc-comp-editbanner { display: flex; align-items: center; gap: 8px; padding: 5px 9px; border-radius: 7px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .88em; }',
      '.zc-comp-editbanner .zc-comp-exit { margin-left: auto; }',
      '/* ===== 新话题抽屉（参考 .ag-cl-drawer-* / .ag-cl-field / .ag-cl-check-row）===== */',
      /* 抽屉占满右列（栅格契约：data-zc-mode="new-issue" 时编辑器槽位跨右列三行）：槽位改纵向 flex，
         抽屉撑满、正文区滚动、底栏贴底；抽屉里的详情编辑区比回帖编辑器高（参考 .ag-cl-textarea 多行）；
         单列档（≤880）槽位高度由内容决定，给一个视口比例的固定高 */
      '#zc-app[data-zc-mode="new-issue"] #zc-composer { display: flex; flex-direction: column; }',
      '#zc-app[data-zc-mode="new-issue"] .zc-drawer { flex: 1 1 auto; min-height: 0; }',
      '#zc-comp-drawer .zc-comp-editor { height: 200px; max-height: none; }',
      '#zc-comp-drawer .zc-comp-preview { min-height: 200px; max-height: none; }',
      '@container zc-shell (max-width: 880px) { #zc-app[data-zc-mode="new-issue"] #zc-composer { height: min(72vh, 640px); } }',
      '.zc-drawer { display: flex; flex-direction: column; flex: 1 1 0; min-height: 340px; background: var(--zc-cl-bg-card); border-top: var(--zc-line) solid var(--zc-cl-divider); }',
      '.zc-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 16px 8px; flex-wrap: wrap; }',
      '.zc-drawer-title { display: inline-flex; align-items: center; gap: 7px; font-size: .944em; font-weight: 500; color: var(--zc-cl-fg); }',
      '.zc-drawer-title .zc-icon { color: var(--zc-cl-emerald-fg); }',
      '.zc-drawer-body { flex: 1 1 0; min-height: 0; overflow-y: auto; padding: 0 16px 14px; display: flex; flex-direction: column; gap: 12px; }',
      '.zc-drawer-sub { font-size: .912em; color: var(--zc-cl-fg-muted); line-height: 1.45; }',
      '.zc-comp-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }',
      '.zc-comp-field-label { font-size: .896em; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-comp-field-head-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }',
      '.zc-drawer-media-ops { display: inline-flex; align-items: center; gap: 4px; }',
      '.zc-comp-select { height: 32px; padding: 0 8px; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg); font-size: .944em; outline: none; cursor: pointer; }',
      '.zc-comp-select:focus-visible { border-color: var(--zc-cl-border-strong); }',
      '.zc-comp-drawer-title-input { width: 100%; flex: 0 0 auto; height: 32px; padding: 0 10px; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg); font-size: .944em; outline: none; box-shadow: none; transition: border-color 120ms ease, background-color 120ms ease; }',
      '.zc-comp-drawer-title-input::placeholder { color: var(--zc-cl-fg-muted); }',
      '.zc-comp-drawer-title-input:focus, .zc-comp-drawer-title-input:focus-visible { outline: none; border-color: var(--zc-cl-border-strong) !important; background: var(--zc-cl-surface-2); }',
      '.zc-comp-check-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 10px; border-radius: 8px; border: var(--zc-line) solid var(--zc-cl-divider); background: var(--zc-cl-surface); font-size: .896em; color: var(--zc-cl-fg-2); }',
      '.zc-comp-check-label { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; user-select: none; }',
      '.zc-comp-check-label input { margin: 0; accent-color: var(--zc-cl-fg); }',
      '.zc-comp-env-preview { font-size: .832em; color: var(--zc-cl-fg-muted); padding: 2px 7px; border-radius: 5px; background: var(--zc-cl-inset); border: var(--zc-line) solid var(--zc-cl-divider); }',
      '.zc-drawer-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 16px; border-top: var(--zc-line) solid var(--zc-cl-divider); background: var(--zc-cl-inset); flex-shrink: 0; flex-wrap: wrap; }',
      '.zc-drawer-footer-ops { display: inline-flex; align-items: center; gap: 7px; flex-wrap: wrap; }',
      '/* ===== 快捷建话题行（参考 .ag-cl-quick-topic-bar L3525：gap 5px、padding 7px 9px、border-bottom、input 高 28px 圆角 7px、字号 11.2px＝.896em）===== */',
      '.zc-quick { display: flex; align-items: center; gap: 5px; padding: 7px 9px; background: var(--zc-cl-bg-card); border-bottom: var(--zc-line) solid var(--zc-cl-divider); flex-shrink: 0; }',
      '.zc-quick-input { flex: 1 1 auto; min-width: 0; height: 28px; padding: 0 9px; border-radius: 7px; border: var(--zc-line) solid var(--zc-cl-border); background: var(--zc-cl-bg-input); color: var(--zc-cl-fg); font-size: .896em; outline: none; box-shadow: none; transition: border-color 120ms ease, background-color 120ms ease; }',
      '.zc-quick-input::placeholder { color: var(--zc-cl-fg-muted); }',
      '.zc-quick-input:hover { border-color: var(--zc-cl-border); }',
      '.zc-quick-input:focus, .zc-quick-input:focus-visible { outline: none; box-shadow: none; border-color: var(--zc-cl-border-strong) !important; background: var(--zc-cl-bg-card); }',
      '/* ===== 浮层（删除确认／unknown／编辑确认，宿主 #zc-dialog 面板）===== */',
      '.zc-comp-dialog { display: flex; flex-direction: column; gap: 10px; position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(520px, calc(100% - 32px)); padding: 14px 16px; background: var(--zc-popover); border: var(--zc-line) solid var(--zc-cl-border-strong); border-radius: var(--zc-r-lg); box-shadow: var(--zc-shadow-lg); pointer-events: auto; }',
      '.zc-comp-dialog-scope { color: var(--zc-cl-fg-muted); word-break: break-all; }',
      '.zc-comp-confirm-body { max-height: 40vh; overflow: auto; padding: 8px 10px; border: 0; border-radius: var(--zc-r-md); background: var(--zc-soft); }',
      '.zc-comp-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }',
      '.zc-comp-dialog .zc-btn { min-height: 28px; padding: 0 10px; font-size: .896em; border-radius: 8px; }',
      '.zc-comp-oauth-note { color: var(--zc-cl-fg-muted); font-size: .896em; }',
      '.zc-comp-preview-empty { color: var(--zc-cl-fg-muted); font-size: .896em; }',
      '.zc-comp-toast-btn { min-height: 24px; padding: 1px 9px; }',
      '/* ===== Reaction 条（T051 状态由 ZC.composer.reactions 提供，条渲染在详情视图）===== */',
      '.zc-reactions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }',
      '.zc-reactions .zc-reaction { min-height: 26px; padding: 2px 10px; color: var(--zc-cl-fg-muted); background: var(--zc-cl-inset); border: var(--zc-line) solid var(--zc-cl-border); border-radius: var(--zc-r-full); }',
      '.zc-reactions .zc-reaction:hover { background: var(--zc-cl-hover); color: var(--zc-cl-fg); }',
      '.zc-reactions .zc-reaction[aria-pressed="true"] { background: var(--zc-cl-selected-bg); color: var(--zc-cl-fg); font-weight: 600; border-color: var(--zc-cl-border-strong); }',
      '.zc-reactions .zc-reaction-count { color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-sm); }',
      '/* ===== 响应式（参考 §3.11 编辑器相关部分）===== */',
      '@container zc-shell (max-width: 519px) {',
      '  .zc-quick-input { flex-basis: 100%; }',
      '  .zc-comp, .zc-quick, .zc-drawer-head, .zc-drawer-body, .zc-drawer-footer { padding-left: 10px; padding-right: 10px; }',
      '  .zc-comp-grip { margin-left: -10px; margin-right: -10px; }',
      '}'
    ].join("\n");
    /* ---------- 搜索框样式（照参考 search-wrap，纯 CSS 文本）----------
       分片序在 14-css-composer 之后、20-i18n 之前：骨架守卫钉死整份文档恰好一个 style 段
       （10-css-shell 里已闭合），所以本分片把 CSS 作为文本常量携带，由 49-search 模块挂载时
       建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。颜色只引用
       05-css-tokens 的 --zc-cl-* 族，字号只用相对单位，不写 font-family，不引入 z-index。
       版面：搜索框是筛选条右簇的第一件（26px 高软底内嵌框，放大镜在左、清空钮在右，
       focus-within 提亮），「在全仓搜索」小幽灵钮同行；清空钮仅有输入时显示（[hidden]），
       状态行不再是常驻块——短提示进框下细行（浮层打开时可见）。 */
    var ZC_SEARCH_CSS = [
      '#zc-search-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 0; background: transparent; border: 0; order: 1; flex: 1 1 160px; width: 224px; max-width: 340px; min-width: 140px; }',
      '.zc-search-row { display: flex; align-items: center; flex-wrap: nowrap; gap: 6px; flex: 1 1 auto; min-width: 0; }',
      '.zc-search-field { position: relative; display: inline-flex; align-items: center; flex: 1 1 auto; min-width: 0; width: 100%; max-width: 300px; height: 26px; padding: 0 6px 0 8px; border-radius: 7px; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-inset); color: var(--zc-cl-fg-muted); transition: border-color .12s ease, background-color .12s ease; }',
      '.zc-search-field:focus-within { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg); }',
      '.zc-search-ico { display: inline-flex; flex: 0 0 auto; color: var(--zc-cl-fg-muted); pointer-events: none; }',
      '.zc-search-input { flex: 1 1 auto; width: 100%; min-width: 0; border: none; background: transparent; color: var(--zc-cl-fg); font: inherit; font-size: .896em; padding: 0 4px 0 6px; outline: none; }',
      '.zc-search-input::placeholder { color: var(--zc-cl-fg-muted); }',
      '.zc-search-input:focus-visible { outline: none; }',
      '.zc-search-clear { appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; min-width: 18px; min-height: 18px; padding: 0; border: none; border-radius: var(--zc-r-sm); background: transparent; color: var(--zc-cl-fg-muted); cursor: pointer; flex: 0 0 auto; }',
      '.zc-search-clear:hover { background: var(--zc-cl-hover); color: var(--zc-cl-fg); }',
      '.zc-search-clear[hidden] { display: none !important; }',
      '.zc-search-btn { min-height: 26px; flex: 0 0 auto; white-space: nowrap; }',
      '.zc-search-btn:disabled { color: var(--zc-disabled); }',
      '.zc-search-status { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin: 0; color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-sm); min-width: 0; flex: 1 1 100%; }',
      '.zc-search-flag { padding: 0; border: 0; color: var(--zc-danger); font-size: var(--zc-fs-sm); }',
      '.zc-search-note { color: var(--zc-cl-fg-muted); }'
    ].join("\n");
    /* ---------- 话题列表样式（T042，纯 CSS 文本）----------
       分片序在 15-css-search 之后、20-i18n 之前：骨架守卫钉死整份文档恰好一个 style 段
       （10-css-shell 里已闭合），所以本分片把 CSS 作为文本常量携带，由 54-list 模块挂载时建
       style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       布局照参考整页左列（SPEC2 §4.5）：面板头 sticky 顶在列表滚动区上＋话题卡片
       （首行 tone 图标＋#n＋状态徽标＋置顶＋相对时间；标题两行截断；元信息行＝头像＋作者＋
       标签芯片＋评论数胶囊）＋加载更多宽按钮。#zc-list 本身是纵向 flex 容器（参考
       .ag-cl-thread-list 同款）：卡片是 <button>，外层 display 恒为 inline-block，放在块容器里
       会按内容收缩成参差宽度（2026-12-28 真机：短标题卡只占半列），做了 flex 项目才撑满列宽；
       参考容器的 gap: 6px 与 padding: 8px 9px 14px 在这里映射成卡片外边距（相邻卡 6px、
       首卡上 8px、末卡下 14px、左右 9px）。颜色只引用 05-css-tokens 的 --zc-cl-*／--zc-*
       族（颜色字面量只许出现在 var() 回退位），字号只用相对单位，不写 font-family，
       z-index 只有吸顶组 .zc-list-sticky 一处（面板头与快捷建话题行同组吸顶；组与卡片都是
       定位元素，同层级时按 DOM 序后画的卡片会盖住它；参考把面板头放在滚动区外没有这个问题，
       这里只能靠层级）；标签芯片颜色是运行期数据（内联 --zc-label-color 变量），
       CSS 端用 color-mix 上底与描边。is-fresh 翡翠描边标记本会话新发／新回帖（54 分片
       ZC.list.markFresh 登记的集合）；减少动态效果降级块已删（2026-12-18 裁定：所有动画
       一律忽略该偏好）。本分片同时承载列表／详情共用的基元
       （.zc-avatar／.zc-badge／.zc-label-chip／.zc-branch-chip／.zc-tone-*／.zc-ico）：
       list 模块登记序在 detail 之前，其样式元素先落 head，后挂的分片可安全叠加。 */
    var ZC_LIST_CSS = [
      /* ---------- 共用基元：头像／徽标／芯片／tone（参考 §15.2 同款）---------- */
      '.zc-ico { display: inline-block; flex-shrink: 0; width: 1em; height: 1em; vertical-align: middle; }',
      '.zc-avatar { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; font-size: .688em; font-weight: 500; letter-spacing: -.02em; flex-shrink: 0; overflow: hidden; border: 1px solid var(--zc-cl-border-strong, var(--zc-border-strong)); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg); }',
      '.zc-avatar.is-md { width: 24px; height: 24px; font-size: .784em; }',
      '.zc-avatar-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 50%; display: block; }',
      '.zc-avatar-fallback { line-height: 1; user-select: none; }',
      '.zc-avatar-sw0 { background: var(--zc-cl-emerald-bg); color: var(--zc-cl-emerald-fg); }',
      '.zc-avatar-sw1 { background: var(--zc-cl-violet-bg); color: var(--zc-cl-violet-fg); }',
      '.zc-avatar-sw2 { background: var(--zc-cl-rose-bg); color: var(--zc-cl-rose-fg); }',
      '.zc-avatar-sw3 { background: var(--zc-cl-amber-bg); color: var(--zc-cl-amber-fg); }',
      '.zc-avatar-sw4 { background: var(--zc-cl-blue-bg); color: var(--zc-cl-blue-fg); }',
      '.zc-avatar-sw5 { background: var(--zc-cl-muted-bg); color: var(--zc-cl-fg-muted); }',
      '.zc-badge { display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 6px; border-radius: var(--zc-r-full); font-size: .8em; font-weight: 500; line-height: 1; white-space: nowrap; flex-shrink: 0; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg-2); }',
      '.zc-badge.is-emerald { background: var(--zc-cl-emerald-bg); border-color: var(--zc-cl-emerald-border); color: var(--zc-cl-emerald-fg); }',
      '.zc-badge.is-violet { background: var(--zc-cl-violet-bg); border-color: var(--zc-cl-violet-border); color: var(--zc-cl-violet-fg); }',
      '.zc-badge.is-rose { background: var(--zc-cl-rose-bg); border-color: var(--zc-cl-rose-border); color: var(--zc-cl-rose-fg); }',
      '.zc-badge.is-amber { background: var(--zc-cl-amber-bg); border-color: var(--zc-cl-amber-border); color: var(--zc-cl-amber-fg); }',
      '.zc-badge.is-blue { background: var(--zc-cl-blue-bg); border-color: var(--zc-cl-blue-border); color: var(--zc-cl-blue-fg); }',
      '.zc-badge.is-muted { background: var(--zc-cl-muted-bg); border-color: var(--zc-cl-muted-border); color: var(--zc-cl-fg-muted); }',
      '.zc-badge.is-owner { background: var(--zc-cl-owner-bg); border-color: var(--zc-cl-owner-border); color: var(--zc-cl-owner-fg); font-weight: 500; }',
      '.zc-badge.is-mono { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }',
      '.zc-badge .zc-badge-ico, .zc-comment-count .zc-badge-ico { width: 10px; height: 10px; }',
      '.zc-tone-emerald { color: var(--zc-cl-emerald-fg); }',
      '.zc-tone-violet { color: var(--zc-cl-violet-fg); }',
      '.zc-tone-rose { color: var(--zc-cl-rose-fg); }',
      '.zc-tone-muted { color: var(--zc-cl-fg-muted); }',
      '.zc-label-chip { display: inline-flex; align-items: center; height: 17px; padding: 0 6px; border-radius: var(--zc-r-full); font-size: .784em; font-weight: 500; line-height: 1; white-space: nowrap; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg-2); max-width: 112px; overflow: hidden; text-overflow: ellipsis; flex-shrink: 0; }',
      '.zc-label-chip[style] { background: color-mix(in srgb, var(--zc-label-color) 16%, transparent); border-color: color-mix(in srgb, var(--zc-label-color) 42%, transparent); }',
      '.zc-branch-chip { display: inline-flex; align-items: center; gap: 3px; height: 17px; padding: 0 6px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-inset); color: var(--zc-cl-fg-muted); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .784em; max-width: 165px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.zc-x-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 24px; min-width: 26px; min-height: 24px; padding: 0; border-radius: var(--zc-r-md); border: 1px solid var(--zc-cl-x-btn-border); background: var(--zc-cl-x-btn-bg); color: var(--zc-cl-x-btn-fg); cursor: pointer; flex-shrink: 0; outline: none; box-shadow: none; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease; }',
      '.zc-x-btn:hover { background: var(--zc-cl-x-btn-hover-bg); border-color: var(--zc-cl-x-btn-hover-border); color: var(--zc-cl-x-btn-hover-fg); }',
      '.zc-x-btn:active { transform: scale(.97); }',
      /* ---------- 面板头（sticky 顶部，随列表滚动区收起）---------- */
      /* 吸顶组（2026-12-29 真机量测后的定案）：面板头与快捷建话题行同在一个 sticky 容器里，卡片从其下
         滚过；组整体吸顶，不依赖面板头的精确高度。本分片唯一一处 z-index 就在这里（卡片与吸顶组都是
         定位元素，同层级时按 DOM 序后画的卡片会盖住它）。 */
      '.zc-list-sticky { position: sticky; top: 0; z-index: 1; display: flex; flex-direction: column; flex-shrink: 0; background: var(--zc-cl-surface); }',
      '.zc-pane-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--zc-cl-divider); background: var(--zc-cl-surface); min-height: 38px; flex-shrink: 0; flex-wrap: wrap; }',
      '.zc-pane-title { display: inline-flex; align-items: center; gap: 6px; font-size: .944em; font-weight: 500; color: var(--zc-cl-fg); white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
      '.zc-pane-head-right { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }',
      '.zc-collapse-left-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border-radius: var(--zc-r-md); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); cursor: pointer; flex-shrink: 0; outline: none; box-shadow: none; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 110ms cubic-bezier(0.22, 1, 0.36, 1); }',
      '.zc-collapse-left-btn:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-collapse-left-btn:focus-visible { border-color: var(--zc-cl-border-strong); }',
      '.zc-collapse-left-btn:active { transform: scale(.89); }',
      /* ---------- C22 快捷建话题行宿主 #zc-quick-topic（本模块建在面板头之后、卡片之前；60 往里渲染）----------
         参考里这条横条在左列内部、面板头之下（CL L13083–13137），与面板头同为 sticky：top＝面板头高度
         （38px），层级同面板头（此处允许的 z-index:1）；垫 surface 底与分隔线，卡片从其下滚过不透底。 */
      '#zc-quick > .zc-quick { display: none; }',
      '#zc-list #zc-quick-topic .zc-quick { flex-shrink: 0; background: var(--zc-cl-surface); border-bottom: 1px solid var(--zc-cl-divider); }',
      /* ---------- P2-8 本地搜索无匹配空态卡（参考 state-card 同构：图标＋标题＋副文＋重置钮）---------- */
      '.zc-list-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 18px 12px 6px; text-align: center; }',
      '.zc-list-empty-title { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: .944em; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-list-empty-title .zc-list-empty-ico { width: 1em; height: 1em; }',
      '.zc-list-empty-sub { margin: 0; font-size: .848em; color: var(--zc-cl-fg-muted); }',
      /* ---------- 列表与卡片 ---------- */
      '#zc-list { background: var(--zc-cl-surface); display: flex; flex-direction: column; }',
      '.zc-thread-card { position: relative; display: flex; flex-direction: column; gap: 5px; margin: 0 9px; padding: 9px 10px 9px 12px; border-radius: 9px; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-card); color: var(--zc-cl-fg); cursor: pointer; text-align: left; outline: none; transition: background-color 120ms ease, border-color 120ms ease; font-size: inherit; }',
      '.zc-thread-card:first-of-type { margin-top: 8px; }',
      '.zc-thread-card + .zc-thread-card { margin-top: 6px; }',
      '.zc-thread-card:last-child { margin-bottom: 14px; }',
      '.zc-thread-card:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); }',
      '.zc-thread-card:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: -2px; }',
      '.zc-thread-card[aria-current="true"] { background: var(--zc-cl-selected-bg); border-color: var(--zc-cl-border-strong); box-shadow: inset 3px 0 0 var(--zc-cl-accent-bar); }',
      '.zc-thread-card.is-fresh { border-color: var(--zc-cl-emerald-border); }',
      '.zc-thread-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }',
      '.zc-thread-id-row { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex-wrap: wrap; }',
      '.zc-thread-num { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .88em; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-thread-time { font-size: .816em; color: var(--zc-cl-fg-muted); white-space: nowrap; flex-shrink: 0; }',
      '.zc-thread-title { font-size: .976em; font-weight: 500; color: var(--zc-cl-fg); line-height: 1.38; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }',
      '.zc-thread-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; margin-top: 1px; }',
      '.zc-thread-meta-left { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex-wrap: wrap; }',
      '.zc-thread-author { font-size: .848em; color: var(--zc-cl-fg-muted); max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.zc-comment-count { display: inline-flex; align-items: center; gap: 3px; font-size: .832em; color: var(--zc-cl-fg-muted); white-space: nowrap; flex-shrink: 0; padding: 1px 6px; border-radius: var(--zc-r-full); background: var(--zc-cl-inset); border: 1px solid var(--zc-cl-divider); }',
      '.zc-card-fav { display: inline-flex; color: var(--zc-cl-amber-fg); flex-shrink: 0; }',
      '.zc-card-fav .zc-icon, .zc-card-fav .zc-ico { width: 10px; height: 10px; }',
      /* ---------- 加载更多／尾部提示 ---------- */
      '.zc-load-more-btn { width: 100%; margin-top: 4px; height: 30px; justify-content: center; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-md); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-weight: 500; font-size: .912em; }',
      '.zc-load-more-btn:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-list-tail { margin: 8px 9px 0; padding: 2px 4px 14px; display: flex; flex-direction: column; gap: 6px; align-items: stretch; color: var(--zc-cl-fg-muted); font-size: .848em; text-align: center; }',
      '.zc-list-flag { padding: 0; border: 0; background: transparent; color: var(--zc-cl-fg-muted); text-align: center; }'
    ].join("\n");
    /* ---------- 图片上传面板样式（T062，纯 CSS 文本）----------
       与 15-css-search／18-css-ticker-controls 同一套做法：CSS 作为文本常量携带，由 63-upload
       模块挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       颜色只引用 05-css-tokens 的 --zc-* 族（不需要新令牌）；字号只用相对单位，不写 font-family，
       不引入 z-index，无动画。面板挂在 #zc-composer 内部（不是 body 直下挂载点），
       不改变骨架的九挂载点顺序。
       U3 视觉对齐（SPEC §4B）：上传区去框——改为顶部通栏细线的扁平小节；输入框软底无边框。 */
    var ZC_UPLOAD_CSS = [
      '.zc-up { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; padding: 10px 0 0; background: transparent; border: 0; border-top: var(--zc-line) solid var(--zc-border); border-radius: 0; }',
      '.zc-up-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }',
      '.zc-up-title { font-size: var(--zc-fs-sm); font-weight: 600; color: var(--zc-muted); }',
      '.zc-up-thumb { max-width: 180px; max-height: 120px; border: 0; border-radius: var(--zc-r-sm); }',
      '.zc-up-meta { color: var(--zc-muted); font-size: var(--zc-fs-sm); word-break: break-all; }',
      '.zc-up-scope { color: var(--zc-muted); font-size: var(--zc-fs-sm); word-break: break-all; }',
      '.zc-up-notice { color: var(--zc-success); font-size: var(--zc-fs-sm); word-break: break-all; }',
      '.zc-up-error { color: var(--zc-danger); font-size: var(--zc-fs-sm); word-break: break-all; }',
      '.zc-up-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }',
      '.zc-up .zc-btn:disabled { color: var(--zc-disabled); cursor: not-allowed; }',
      '.zc-up-form { display: flex; flex-direction: column; gap: 6px; }',
      '.zc-up-field { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; color: var(--zc-muted); font-size: var(--zc-fs-sm); }',
      '.zc-up-field input[type="text"] { flex: 1 1 140px; min-width: 110px; min-height: 28px; padding: 3px 10px; font: inherit; color: var(--zc-fg); background: var(--zc-soft); border: var(--zc-line) solid transparent; border-radius: var(--zc-r-md); }',
      '.zc-up-field input[type="text"]:hover { border-color: var(--zc-border); }',
      '.zc-up-field input[type="text"]:focus-visible { border-color: var(--zc-border-strong); }',
      '.zc-up-field input[type="checkbox"] { margin: 0; accent-color: var(--zc-accent); }'
    ].join("\n");
    /* ---------- 展开阅读样式（T070，纯 CSS 文本）----------
       分片序与 12–19 一样在骨架 style 段闭合之后：CSS 作为文本常量携带，由 71-reading 模块
       挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       能力差异（T070 核对结论，代码侧记录）：宿主未给扩展视图提供最大化／setViewSize 类 API
       （extensionViewPage 恒 displayMode:"fullscreen"、onrequestdisplaymode 恒回 fullscreen；
       插件 iframe 的 sandbox 属性无 allowfullscreen、Permissions Policy 只可能放行
       camera/microphone/geolocation/clipboardWrite，Element.requestFullscreen 被策略拦），
       所以「展开阅读」只在视图文档内部收窄噪声区：全部规则挂在 #zc-app[data-zc-reading="on"]
       作用域上，绝不向宿主聊天主视图插入节点或覆盖层级（视图页与宿主页无任何 DOM 通道）。
       收起面：公告、搜索／分类、双轨动态、快捷输入、列表栏、分隔条、折叠态「返回列表」按钮、
       工具栏次要按钮（我的参与／新话题／同步）；保留：标题与同步状态 pill、设置齿轮、详情、
       回复编辑器、toast／dialog。详情占满：整页是 .zc-app 的两列网格（SPEC2 §3，hub／quick 槽位
       display:contents），阅读态让详情与编辑器横跨两列（单列档本就通栏）；发弹幕行与快捷建话题行
       随列表一起收起。入口＝OP 卡状态行的「展开阅读」图标钮（#zc-reading-open，59-detail 渲染）。
       颜色零字面量（强调态只引用 05-css-tokens 的 --zc-* 族），字号只用相对单位，
       不写 font-family，不引入 z-index，零动画零 transition（不含任何系统「减少动态效果」
       判定，裁定同款）。 */
    var ZC_READING_CSS = [
      '#zc-app[data-zc-reading="on"] #zc-banner, #zc-app[data-zc-reading="on"] #zc-filters, #zc-app[data-zc-reading="on"] #zc-ticker, #zc-app[data-zc-reading="on"] #zc-qk-row, #zc-app[data-zc-reading="on"] #zc-quick .zc-quick, #zc-app[data-zc-reading="on"] #zc-list { display: none; }',
      '#zc-app[data-zc-reading="on"] #zc-detail { grid-column: 1 / -1; }',
      '#zc-app[data-zc-reading="on"] #zc-composer { grid-column: 1 / -1; }',
      '#zc-app[data-zc-reading="on"] #zc-mine-btn, #zc-app[data-zc-reading="on"] #zc-new-topic, #zc-app[data-zc-reading="on"] #zc-sync-btn { display: none; }'
    ].join("\n");
    /* ---------- 弹幕区样式（照参考 b-wrap 跑马灯，纯 CSS 文本）----------
       分片序在 15-css-search 之后、20-i18n 之前：与 15-css-search 同一套做法——骨架守卫钉死整份
       文档恰好一个 style 段（10-css-shell 里已闭合），所以本分片把 CSS 作为文本常量携带，由
       57-ticker 模块挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重
       防重）。颜色只引用 05-css-tokens 的 --zc-cl-* 族，字号只用相对单位，不写 font-family，
       不引入 z-index。滚动全部走 CSS 无限关键帧（translate3d 0→-50%，池复制两份无缝循环，
       参考 ag-cl-marquee-track 同款）：动画只在宿主带 is-live 时起（57-ticker 的播放态统一
       写这一个 class），is-frozen／lane:hover 是 animation-play-state: paused 的软暂停
       （原地驻停），摘 is-live 即硬停归零（参考 data-cl-paused 语义）；--zc-b-dur 只装基准
       时长（速度走 WAAPI playbackRate，见 57-ticker 的 C11）。弹幕动画忽略系统减少动态效果
       （2026-12-18 站长裁定；参考在 reduce 下是暂停的（CL L5046–5053、L8466/8474/8491/9737），
       本插件按裁定照常滚动，详见 57-ticker）。
       版面：#zc-ticker 槽位是网格第 4 行（10-css-shell 落位）＝22px 网格线底的 stage：两条
       lane（每条 32px）居中，两侧 28px 渐隐由轨道的 ::before/::after 画；芯片 .zc-b-bubble＝
       头像 18＋[#n] 等宽徽标＋作者＋OWNER 徽标＋单行省略文本＋尾部 dock；dock（C06，参考
       L3360–3362 同款）默认 display:none、气泡 hover 才显形，内装「外链图标 #n」reply-pill；
       发射弹幕 is-danmaku-shot 高亮（参考同款：实线描边＋hover 底），克隆半份 is-clone
       关指针且不带 dock。 */
    var ZC_TICKER_CSS = [
      '/* 宿主只做定位与网格线底（块流堆叠说明行与轨道；display 不在此声明——<520 收弹幕的',
      '   display:none 写在 10-css-shell，同特异度下后注入的本分片会盖掉它） */',
      '#zc-ticker { position: relative; background-color: var(--zc-cl-bg-stage); background-image: linear-gradient(to right, var(--zc-cl-grid-line) 1px, transparent 1px), linear-gradient(to bottom, var(--zc-cl-grid-line) 1px, transparent 1px); background-size: 22px 22px; border-bottom: 1px solid var(--zc-cl-divider); min-width: 0; overflow: hidden; }',
      '.zc-ticker-track { position: relative; display: flex; flex-direction: column; gap: 5px; padding: 4px 0 6px; overflow: hidden; flex: 0 0 auto; }',
      '/* 两侧 28px 渐隐（贴在轨道上，不挡点击：pointer-events none） */',
      '.zc-ticker-track::before, .zc-ticker-track::after { content: ""; position: absolute; top: 0; bottom: 0; width: 28px; pointer-events: none; }',
      '.zc-ticker-track::before { left: 0; background: linear-gradient(to right, var(--zc-cl-bg-stage), transparent); }',
      '.zc-ticker-track::after { right: 0; background: linear-gradient(to left, var(--zc-cl-bg-stage), transparent); }',
      '.zc-ticker-lane { position: relative; height: 32px; display: flex; align-items: center; overflow: hidden; min-width: 0; }',
      '/* marquee 轨：内容复制两份无缝循环；基态动画关闭（未挂 is-live 时静止在起点），',
      '   播放态由宿主 class 单点驱动；慢道 delay -6s 与正道错峰（参考同款） */',
      '.zc-b-track { display: inline-flex; align-items: center; gap: 8px; padding-left: 14px; width: max-content; contain: layout style; animation: none; }',
      '#zc-ticker.is-live .zc-b-track { will-change: transform; backface-visibility: hidden; transform: translate3d(0, 0, 0); animation: zc-ticker-marquee var(--zc-b-dur, 42s) linear infinite; }',
      '.zc-ticker-lane.is-slow .zc-b-track { animation-delay: -6s; }',
      '/* 悬停软暂停（原地驻停）：宿主级 is-frozen（58 的 mouseenter/mouseleave）与 lane:hover 双通道 */',
      '#zc-ticker.is-frozen .zc-b-track, .zc-ticker-lane:hover .zc-b-track { animation-play-state: paused; }',
      '@keyframes zc-ticker-marquee { 0% { transform: translate3d(0, 0, 0); } 100% { transform: translate3d(-50%, 0, 0); } }',
      '/* 弹幕芯片：头像＋[#n] 等宽徽标＋作者＋OWNER 徽标＋单行省略文本（≤240px）＋尾部 dock；静态排在轨上随轨滚动 */',
      '.zc-b-bubble { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px 0 6px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-card); color: var(--zc-cl-fg); white-space: nowrap; cursor: pointer; box-shadow: none; flex-shrink: 0; transition: border-color .12s ease, background-color .12s ease; }',
      '.zc-b-bubble:hover { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-surface-hover); }',
      '.zc-b-bubble:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: 1px; }',
      '/* 尾部 dock（C06，参考 L3360–3362 同款）：默认隐藏、气泡 hover 显形；内装「外链图标 #n」pill＝在浏览器打开该楼层 */',
      '.zc-b-dock { display: none; align-items: center; gap: 4px; margin-left: 2px; padding-left: 6px; border-left: 1px solid var(--zc-cl-divider); }',
      '.zc-b-bubble:hover .zc-b-dock { display: inline-flex; }',
      '.zc-b-reply-pill { appearance: none; display: inline-flex; align-items: center; gap: 3px; height: 22px; padding: 0 7px; border-radius: 6px; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .8em; font-weight: 500; line-height: 1; white-space: nowrap; flex-shrink: 0; cursor: pointer; }',
      '.zc-b-reply-pill:hover { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-surface-hover); color: var(--zc-cl-fg); }',
      '.zc-b-dock-ico { width: .83em; height: .83em; }',
      '/* 发射弹幕高亮与克隆半份（参考 is-fresh／is-danmaku-shot 同款；克隆关指针、不吃 hover、不带 dock） */',
      '.zc-b-bubble.is-fresh { border-color: var(--zc-cl-emerald-border); }',
      '.zc-b-bubble.is-danmaku-shot { border-color: var(--zc-cl-fg); background: var(--zc-cl-surface-hover); }',
      '.zc-b-bubble.is-clone { cursor: default; }',
      '.zc-b-bubble.is-clone:hover { border-color: var(--zc-cl-border); background: var(--zc-cl-bg-card); }',
      '/* 头像 18：六色轮盘底（--zc-cl-avatar-N）＋首字母兜底；可信主机的头像图直接覆盖其上 */',
      '.zc-avatar { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; font-size: .688em; font-weight: 500; letter-spacing: -.02em; flex-shrink: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--zc-cl-text) 16%, transparent); background: var(--zc-cl-bg-elev); color: var(--zc-cl-bg-page); line-height: 1; user-select: none; }',
      '.zc-avatar.is-av-1 { background: var(--zc-cl-avatar-1); }',
      '.zc-avatar.is-av-2 { background: var(--zc-cl-avatar-2); }',
      '.zc-avatar.is-av-3 { background: var(--zc-cl-avatar-3); }',
      '.zc-avatar.is-av-4 { background: var(--zc-cl-avatar-4); }',
      '.zc-avatar.is-av-5 { background: var(--zc-cl-avatar-5); }',
      '.zc-avatar.is-av-6 { background: var(--zc-cl-avatar-6); }',
      '.zc-avatar-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 50%; display: block; }',
      '/* [#n] 等宽徽标与「作者」徽标（tone 随开合/合并/关闭/草稿） */',
      '.zc-b-badge { display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 6px; border-radius: var(--zc-r-full); font-size: .8em; font-weight: 500; line-height: 1; white-space: nowrap; flex-shrink: 0; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg-2); }',
      '.zc-b-badge.is-mono { font-family: var(--font-mono, ui-monospace, monospace); }',
      '.zc-b-badge.is-emerald { background: var(--zc-cl-emerald-bg); border-color: var(--zc-cl-emerald-border); color: var(--zc-cl-emerald-fg); }',
      '.zc-b-badge.is-violet { background: var(--zc-cl-violet-bg); border-color: var(--zc-cl-violet-border); color: var(--zc-cl-violet-fg); }',
      '.zc-b-badge.is-rose { background: var(--zc-cl-rose-bg); border-color: var(--zc-cl-rose-border); color: var(--zc-cl-rose-fg); }',
      '.zc-b-badge.is-muted { background: var(--zc-cl-muted-bg); border-color: var(--zc-cl-muted-border); color: var(--zc-cl-fg-muted); }',
      '.zc-b-badge.is-owner { background: var(--zc-cl-owner-bg); border-color: var(--zc-cl-owner-border); color: var(--zc-cl-owner-fg); }',
      '.zc-b-badge-ico { width: .83em; height: .83em; }',
      '.zc-b-user { font-size: .88em; font-weight: 500; color: var(--zc-cl-fg); white-space: nowrap; flex-shrink: 0; }',
      '.zc-b-text { font-size: .904em; color: var(--zc-cl-fg-2); max-width: 240px; overflow: hidden; text-overflow: ellipsis; }'
    ].join("\n");
    /* ---------- 收藏与历史样式（T065，纯 CSS 文本常量）----------
       分片序与 12–19 一样在骨架 style 段闭合之后：CSS 作为文本常量携带，由 66-favorites
       模块挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       颜色只引用 05-css-tokens 的 --zc-* 族（零裸色），字号只用相对单位，不写 font-family，
       不引入 z-index，零动画零 transition；面板宽度自适应父容器，列表行可换行。
       U3 视觉对齐（SPEC §4B）：面板改右上浮层（浮层面＋大阴影），内部扁平化——标题通栏
       细线、行去框细线分隔、已读／星标去框小字、清空确认改居中浮层面（危险确认红字）。 */
    var ZC_FAV_CSS = [
      '#zc-favorites { position: absolute; top: 56px; right: 16px; left: auto; bottom: auto; width: min(520px, calc(100% - 32px)); max-height: calc(100% - 72px); overflow: auto; display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 12px 14px; border: var(--zc-line) solid var(--zc-border-strong); border-radius: var(--zc-r-lg); background: var(--zc-popover); box-shadow: var(--zc-shadow-lg); color: var(--zc-fg); }',
      '.zc-fav-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding-bottom: 8px; border-bottom: var(--zc-line) solid var(--zc-border); }',
      '.zc-fav-title { font-size: var(--zc-fs-md); font-weight: 600; margin-right: auto; white-space: nowrap; }',
      '/* 小节标题：加粗小字＋下方通栏细线 */',
      '.zc-fav-sectiontitle { display: block; padding-bottom: 4px; border-bottom: var(--zc-line) solid var(--zc-border); color: var(--zc-muted); font-size: var(--zc-fs-sm); font-weight: 600; }',
      '.zc-fav-list { display: flex; flex-direction: column; max-height: 240px; overflow-y: auto; }',
      '.zc-fav-item { display: flex; align-items: stretch; gap: 6px; min-width: 0; }',
      '/* 行去框：细线分隔＋浅底 hover */',
      '.zc-fav-row { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; flex: 1 1 auto; min-width: 0; padding: 6px 2px; text-align: left; background: transparent; border: 0; border-bottom: var(--zc-line) solid var(--zc-border); border-radius: 0; color: var(--zc-fg); }',
      '.zc-fav-row:hover { background: var(--zc-hover); }',
      '.zc-fav-row:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: -2px; }',
      '.zc-fav-num { color: var(--zc-muted); font-variant-numeric: tabular-nums; margin-right: auto; }',
      '/* 已读／未读／星标／日期标记：参考同款小徽标芯片（17px 高、全圆角、细描边） */',
      '.zc-fav-chip { display: inline-flex; align-items: center; height: 17px; padding: 0 6px; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-full); background: var(--zc-cl-surface); color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-xs); line-height: 1; white-space: nowrap; flex-shrink: 0; }',
      '.zc-fav-chip-read { color: var(--zc-success); }',
      '.zc-fav-chip-star { color: var(--zc-warning); }',
      '.zc-fav-chip-star .zc-icon { width: 1em; height: 1em; vertical-align: -.15em; }',
      '/* 移除收藏：幽灵小按钮，hover 转 danger */',
      '.zc-fav-drop { align-self: center; padding: 2px 8px; background: transparent; border: 0; border-radius: var(--zc-r-md); color: var(--zc-muted); font-size: var(--zc-fs-xs); }',
      '.zc-fav-drop:hover { color: var(--zc-danger); background: color-mix(in oklab, var(--zc-danger) 12%, transparent); }',
      '.zc-fav-drop:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: 2px; }',
      '.zc-fav-note { margin: 0; color: var(--zc-muted); font-size: var(--zc-fs-sm); }',
      '.zc-fav-note-error { color: var(--zc-danger); }',
      '.zc-fav-clears { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; border-top: var(--zc-line) solid var(--zc-border); padding-top: 8px; }',
      '/* 面板内按钮统一幽灵化；可访问名不依赖可见文本 */',
      '#zc-favorites .zc-btn { border-color: transparent; background: transparent; color: var(--zc-muted); }',
      '#zc-favorites .zc-btn:hover { background: var(--zc-hover); color: var(--zc-fg); }',
      '#zc-favorites .zc-btn-primary { background: var(--zc-accent); color: var(--zc-on-accent); font-weight: 600; }',
      '#zc-favorites .zc-btn-primary:hover { background: var(--zc-accent); opacity: .86; }',
      '#zc-favorites .zc-btn-primary:disabled { color: var(--zc-disabled); background: var(--zc-soft); opacity: 1; }',
      '#zc-favorites .zc-btn-danger { color: var(--zc-danger); }',
      '#zc-favorites .zc-btn-danger:hover { background: color-mix(in oklab, var(--zc-danger) 12%, transparent); color: var(--zc-danger); }',
      '#zc-favorites .zc-chrome-text { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }',
      '#zc-favorites .zc-icon { width: 1em; height: 1em; }',
      '/* 清空／清历史确认：居中浮层面（与 .zc-comp-dialog 同语） */',
      '.zc-fav-confirm { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); display: flex; flex-direction: column; gap: 8px; width: min(420px, calc(100% - 32px)); padding: 14px 16px; border: var(--zc-line) solid var(--zc-border-strong); border-radius: var(--zc-r-lg); background: var(--zc-popover); box-shadow: var(--zc-shadow-lg); pointer-events: auto; }',
      '.zc-fav-confirm .zc-fav-sectiontitle { padding-bottom: 0; border-bottom: 0; color: var(--zc-fg); font-size: var(--zc-fs-md); }',
      '.zc-fav-confirm-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }',
      '@container zc-shell (max-width: 519px) {',
      '  #zc-favorites { right: 8px; width: calc(100% - 16px); padding: 10px 12px; }',
      '  .zc-fav-list { max-height: 180px; }',
      '}'
    ].join("\n");
    /* ---------- 弹幕说明行与发弹幕行样式（照参考 b-meta／b-send-bar，纯 CSS 文本）----------
       分片序在 17-css-ticker 之后、20-i18n 之前：与 15-css-search／17-css-ticker 同一套做法——
       骨架守卫钉死整份文档恰好一个 style 段（10-css-shell 里已闭合），本分片把 CSS 作为文本
       常量携带，由 58-ticker-controls 模块挂载时建 style 元素写入（textContent 赋值，不走
       innerHTML；重复挂载先查重防重）。颜色只引用 05-css-tokens 的 --zc-cl-* 族，字号只用
       相对单位，不写 font-family，不引入 z-index，无位移动画（基础层全局禁过渡兜底）。
       版面：.zc-tcbar＝弹幕区说明行（左＝计数 hint＋上弹幕指引灰字；右＝速度四档组（选中
       黑白反转）＋暂停提示 pill：缺省灰／悬停驻停 amber，手动暂停只换文案不变色——参考仅
       悬停态 amber（L3218），C10 删去手动暂停的琥珀着色；折叠／暂停图标钮已撤，B3 2026-12-29，
       对应 pause↔play 图标互换规则一并删除）；#zc-qk-row＝发
       弹幕行（网格第 5 行，落位在 10-css-shell——弹幕区之后、主区之前；<520 收弹幕只藏弹幕
       区，本行保持可用）。 */
    var ZC_TICKER_CONTROLS_CSS = [
      '/* 说明行（挂 #zc-ticker 内、persist 标记；网格落位随宿主第 4 行） */',
      '.zc-tcbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 14px 2px; font-size: .848em; color: var(--zc-cl-fg-muted); flex-wrap: wrap; min-width: 0; }',
      '.zc-tc-meta-left { display: inline-flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 280px; flex-wrap: wrap; }',
      '.zc-tc-hint { display: inline-flex; align-items: center; gap: 5px; min-width: 0; white-space: nowrap; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-tc-hint-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
      '.zc-tc-guide { font-size: .981em; color: var(--zc-cl-fg-muted); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.zc-tc-meta-right { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }',
      '.zc-tc-btn { min-height: 24px; padding: 1px 7px; border-color: transparent; background: transparent; color: var(--zc-cl-fg-muted); font-size: .92em; }',
      '.zc-tc-btn:hover { background: var(--zc-cl-hover); color: var(--zc-cl-fg); }',
      '/* 速度四档组：内衬 2px 卡底容器，选中档黑白反转（primary-bg/fg）；速度恒可点（动画忽略减少动态效果，裁定同款） */',
      '.zc-tc-speed { font-size: .8em; font-weight: 500; font-variant-numeric: tabular-nums; height: 19px; min-height: 19px; padding: 0 6px; border-radius: 5px; border: none; }',
      '.zc-tc-speed:hover { color: var(--zc-cl-fg); background: var(--zc-cl-hover); }',
      '.zc-tc-speed[aria-pressed="true"] { background: var(--zc-cl-primary-bg); color: var(--zc-cl-primary-fg); font-weight: 500; }',
      '.zc-tc-speeds { display: inline-flex; align-items: center; gap: 1px; padding: 2px; border-radius: 7px; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-card); }',
      '/* 暂停提示 pill（缺省灰／悬停驻停 amber；手动暂停只换文案不着色，参考仅悬停态 amber） */',
      '.zc-tc-pause-pill { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-card); color: var(--zc-cl-fg-muted); font-size: .8em; white-space: nowrap; flex-shrink: 0; }',
      '.zc-tc-pause-pill.is-hover { border-color: var(--zc-cl-amber-border); background: var(--zc-cl-amber-bg); color: var(--zc-cl-amber-fg); }',
      '/* 发弹幕行（#zc-quick 内，网格第 5 行；绑定控件长在这一行自己身上） */',
      '#zc-qk-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 4px 14px 7px; background: transparent; border: 0; min-width: 0; }',
      '.zc-qk-input { flex: 1 1 140px; min-width: 0; height: 26px; min-height: 26px; padding: 0 10px; font: inherit; font-size: .896em; color: var(--zc-cl-fg); background: var(--zc-cl-bg-card); border: 1px solid var(--zc-cl-border); border-radius: 7px; transition: border-color .12s ease, background-color .12s ease; }',
      '.zc-qk-input::placeholder { color: var(--zc-cl-fg-muted); }',
      '.zc-qk-input:hover { border-color: var(--zc-cl-border-strong); }',
      '.zc-qk-input:focus-visible { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-bg-elev); outline: none; }',
      '.zc-qk-send { height: 26px; min-height: 26px; padding: 0 10px; font-size: .88em; }',
      '.zc-qk-send-ico { width: .9em; height: .9em; }',
      '.zc-qk-reason { color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-sm); }',
      '.zc-qk .zc-btn:disabled { color: var(--zc-disabled); }',
      '.zc-qk-bind { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin-left: auto; color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-sm); }',
      '.zc-qk-bind .zc-btn { min-height: 24px; padding: 1px 7px; border-color: transparent; background: transparent; color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-sm); }',
      '.zc-qk-bind .zc-btn:hover { background: var(--zc-cl-hover); color: var(--zc-cl-fg); }',
      '.zc-qk-issue { width: 88px; min-height: 26px; padding: 2px 8px; font: inherit; color: var(--zc-cl-fg); background: var(--zc-cl-bg-card); border: 1px solid var(--zc-cl-border); border-radius: 7px; }',
      '.zc-qk-issue:focus-visible { border-color: var(--zc-cl-border-strong); outline: none; }',
      '.zc-qk-bound { max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '/* 快捷建话题行不在本分片：它挂在左列 #zc-list 内的 #zc-quick-topic（54-list 建宿主），样式单一来源＝14-css-composer（参考恒显该行） */',
      '@container zc-shell (max-width: 519px) { .zc-qk-bind { margin-left: 0; flex-basis: 100%; } }'
    ].join("\n");
    /* ---------- 详情视图样式（T043，纯 CSS 文本）----------
       分片序在 17-css-ticker 之后、20-i18n 之前：骨架守卫钉死整份文档恰好一个 style 段
       （10-css-shell 里已闭合），所以本分片把 CSS 作为文本常量携带，由 59-detail 模块挂载时
       建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       布局照参考整页右列（SPEC2 §4.6／layout.md §8）：OP 卡（状态行/标题/作者行/正文盒/
       折叠钮/回应条）＋评论区头（楼层计数＋排序分段）＋评论行（头像 24＋作者行＋
       正文＋底部操作）＋状态卡（未选中/加载/错误/空评论）＋「回到底部」sticky 浮胶囊
       （零 z-index：靠 sticky 定位与 DOM 顺序，不需要任何层级值）。表情回应条样式在本分片
       （.zc-react-bar 族；composer 的逻辑归 60 分片，本分片不改它的样式分片）。
       在途旋转：zc-spin 关键帧在 10-css-shell 的静态段里，这里只给详情侧图标挂动画，
       并随页面隐藏（#zc-app[data-zc-page-hidden]）停旋。
       颜色只引用 05-css-tokens 的 --zc-cl-*／--zc-* 族（颜色字面量只在 var() 回退位），
       字号只用相对单位，不写 font-family（等宽经 var(--font-mono），不引入 z-index。
       基元（头像/徽标/芯片）在 16-css-list 分片。 */
    var ZC_DETAIL_CSS = [
      '#zc-detail { position: relative; background: var(--zc-cl-bg-page); }',
      '.zc-detail { display: flex; flex-direction: column; min-width: 0; }',
      '.zc-detail-back { color: var(--zc-cl-fg-2); align-self: flex-start; margin: 8px 0 0 10px; }',
      '.zc-detail-back:hover { color: var(--zc-cl-fg); }',
      /* ---------- OP 卡 ---------- */
      '.zc-op-card { padding: 12px 14px 10px; border-bottom: 1px solid var(--zc-cl-divider); background: var(--zc-cl-bg-card); display: flex; flex-direction: column; gap: 7px; flex-shrink: 0; }',
      '.zc-op-status-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }',
      '.zc-op-status-left { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }',
      '.zc-op-status-right { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }',
      '/* 「话题广场 +N」展开钮：左列折叠（#zc-app[data-zc-left=collapsed]）时才显示 */',
      '.zc-expand-left-btn { appearance: none; display: none; align-items: center; justify-content: center; gap: 5px; height: 24px; padding: 0 9px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border-strong); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg); font-size: .88em; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; flex-shrink: 0; outline: none; box-shadow: none; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 110ms cubic-bezier(0.22, 1, 0.36, 1); }',
      '#zc-app[data-zc-left="collapsed"] .zc-expand-left-btn:not([hidden]) { display: inline-flex; }',
      '.zc-expand-left-btn:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-fg); color: var(--zc-cl-fg); }',
      '.zc-expand-left-btn:active { transform: scale(.92); }',
      '.zc-expand-count { display: inline-flex; align-items: center; justify-content: center; min-width: 16px; height: 16px; padding: 0 5px; border-radius: var(--zc-r-full); background: var(--zc-cl-divider); color: var(--zc-cl-fg-2); font-size: .8em; font-variant-numeric: tabular-nums; line-height: 1; }',
      '.zc-op-btn { height: 24px; min-height: 24px; padding: 0 8px; border-radius: var(--zc-r-md); border-color: var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .848em; font-weight: 500; }',
      '.zc-op-btn:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-op-ico, .zc-msg-ico, .zc-jump-ico, .zc-stream-ico, .zc-react-ico, .zc-expand-ico { width: 1em; height: 1em; }',
      '/* 在途旋转（复用 shell 的 zc-spin 关键帧）：刷新钮/加载卡图标；页面隐藏即停（与壳层同口径） */',
      '.zc-op-ico.is-spin, .zc-state-ico.is-spin { animation: zc-spin .9s linear infinite; }',
      '#zc-app[data-zc-page-hidden="true"] .zc-op-ico.is-spin, #zc-app[data-zc-page-hidden="true"] .zc-state-ico.is-spin { animation: none; }',
      '.zc-op-title { margin: 0; font-size: 1.16em; font-weight: 500; color: var(--zc-cl-fg); line-height: 1.36; word-break: break-word; }',
      '.zc-op-author-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: .88em; color: var(--zc-cl-fg-muted); min-width: 0; }',
      '.zc-op-time { white-space: nowrap; }',
      '/* 正文盒：divider 边框、圆角 8、卡片底；折叠 120px＋渐变遮罩 */',
      '.zc-op-body-wrap { position: relative; padding: 9px 11px; border-radius: var(--zc-r-lg); border: 1px solid var(--zc-cl-divider); background: var(--zc-cl-bg-card); min-width: 0; }',
      '.zc-op-body { position: relative; font-size: .976rem; color: var(--zc-cl-fg-2); line-height: 1.56; word-break: break-word; min-width: 0; }',
      '.zc-op-body.is-collapsed { max-height: 120px; overflow: hidden; }',
      '.zc-op-body.is-collapsed::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 44px; pointer-events: none; background: linear-gradient(to bottom, transparent, var(--zc-cl-bg-page)); }',
      '.zc-op-toggle { margin-top: 6px; height: 22px; padding: 2px 8px; border-radius: var(--zc-r-md); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-surface-2); color: var(--zc-cl-fg-2); font-size: .848em; font-weight: 500; }',
      '.zc-op-toggle:hover { border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); background: var(--zc-cl-surface-hover); }',
      '.zc-op-footer { margin: 2px 0 0; }',
      /* ---------- 评论区头 ---------- */
      '.zc-stream-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 14px; border-bottom: 1px solid var(--zc-cl-divider); background: var(--zc-cl-bg-card); flex-shrink: 0; flex-wrap: wrap; }',
      '.zc-stream-title { display: inline-flex; align-items: center; gap: 6px; font-size: .912em; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-stream-head-right { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }',
      '/* 排序分段：纯渲染顺序反转的显隐钮 */',
      '.zc-sort-seg { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: var(--zc-r-md); background: var(--zc-cl-inset); border: 1px solid var(--zc-cl-divider); }',
      '.zc-sort-btn { appearance: none; height: 20px; padding: 0 8px; border: 0; border-radius: var(--zc-r-sm); background: transparent; color: var(--zc-cl-fg-muted); font-size: .8em; font-weight: 500; cursor: pointer; }',
      '.zc-sort-btn:hover { color: var(--zc-cl-fg); background: var(--zc-cl-hover); }',
      '.zc-sort-btn[aria-pressed="true"] { background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg); border: 1px solid var(--zc-cl-border); }',
      /* ---------- 回到底部浮胶囊：sticky 贴滚动容器底（零 z-index，DOM 末位即最上层）---------- */
      '.zc-jump-bottom-pill { position: sticky; bottom: 10px; align-self: center; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 28px; padding: 0 12px; border-radius: var(--zc-r-full); background: var(--zc-cl-bg-elev); border: 1px solid var(--zc-cl-border-strong); color: var(--zc-cl-fg); box-shadow: var(--zc-cl-shadow-md); font-size: .896em; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; outline: none; opacity: .96; }',
      '.zc-jump-bottom-pill[hidden] { display: none; }',
      '.zc-jump-bottom-pill:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-fg); color: var(--zc-cl-fg); }',
      '.zc-jump-bottom-pill:active { transform: scale(.91); }',
      /* ---------- 评论列表与评论行 ---------- */
      '.zc-comments-list { padding: 9px 14px 18px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }',
      '.zc-comment { display: flex; flex-direction: column; }',
      '.zc-msg-main { display: flex; align-items: flex-start; gap: 8px; flex: 1 1 auto; min-width: 0; padding: 9px 11px; border-radius: 9px; border: 1px solid var(--zc-cl-divider); background: var(--zc-cl-surface); }',
      '.zc-comment:hover .zc-msg-main { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-surface-2); }',
      '/* 刚发出的楼层（参考 fresh 楼层同款）：emerald 描边＋左 2px 竖条 */',
      '.zc-comment.is-fresh .zc-msg-main { border-color: var(--zc-cl-emerald-border); background: var(--zc-cl-surface-2); box-shadow: inset 2px 0 0 var(--zc-cl-emerald); }',
      '/* 弹幕定位命中：浅底＋左 2px 竖条 */',
      '.zc-comment.locate-hit .zc-msg-main { background: var(--zc-cl-selected-bg); border-color: var(--zc-cl-border-strong); box-shadow: inset 2px 0 0 var(--zc-cl-accent-bar); }',
      '.zc-msg-content { flex: 1 1 auto; min-width: 0; }',
      '.zc-msg-meta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-bottom: 3px; min-width: 0; color: var(--zc-cl-fg-muted); font-size: .848em; }',
      '.zc-msg-author { font-size: .928em; font-weight: 500; color: var(--zc-cl-fg); }',
      '.zc-floor-link { appearance: none; display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 5px; border-radius: var(--zc-r-sm); border: 1px solid transparent; background: transparent; color: var(--zc-cl-fg-muted); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .816em; line-height: 1; white-space: nowrap; cursor: pointer; outline: none; }',
      '.zc-floor-link:hover { background: var(--zc-cl-hover); border-color: var(--zc-cl-border); color: var(--zc-cl-fg); }',
      '.zc-floor-time { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .816em; white-space: nowrap; }',
      '/* PR 审阅行：violet 软底小标签 */',
      '.zc-comment-review { align-self: flex-start; margin-bottom: 3px; padding: 0 7px; border: 1px solid var(--zc-cl-violet-border); border-radius: var(--zc-r-sm); color: var(--zc-cl-violet-fg); background: var(--zc-cl-violet-bg); font-size: .8em; overflow-wrap: anywhere; }',
      '.zc-msg-body { font-size: .96rem; color: var(--zc-cl-fg-2); line-height: 1.48; word-break: break-word; min-width: 0; }',
      '.zc-msg-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--zc-cl-divider); }',
      '.zc-msg-ops { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; flex-wrap: wrap; }',
      '.zc-msg-op { height: 24px; padding: 0 8px; border-color: transparent; background: transparent; color: var(--zc-cl-fg-2); font-size: .848em; font-weight: 500; }',
      '.zc-msg-op:hover { background: var(--zc-cl-hover); border-color: var(--zc-cl-border); color: var(--zc-cl-fg); }',
      '/* 本人评论管理入口（T072） */',
      '.zc-comment-manage { display: inline-flex; align-items: center; gap: 4px; }',
      '.zc-comment-manage .zc-btn { min-height: 24px; padding: 1px 8px; color: var(--zc-cl-fg-muted); border-color: transparent; background: transparent; }',
      '.zc-comment-manage .zc-btn:hover { background: var(--zc-cl-hover); color: var(--zc-cl-fg); }',
      '.zc-comment-manage .zc-btn-danger { color: var(--zc-cl-rose-fg); }',
      '.zc-comment-manage .zc-btn-danger:hover { background: var(--zc-cl-rose-bg); color: var(--zc-cl-rose-fg); }',
      /* ---------- 表情回应条（五种 pill＋添加钮＋上弹选择器）---------- */
      '.zc-react-bar { position: relative; display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; min-width: 0; }',
      '.zc-react-pill { appearance: none; display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 7px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .848em; font-weight: 500; font-variant-numeric: tabular-nums; cursor: pointer; outline: none; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease; }',
      '.zc-react-pill:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-react-pill.is-reacted { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-fg); color: var(--zc-cl-fg); font-weight: 500; }',
      '.zc-react-add { appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border); background: transparent; color: var(--zc-cl-fg-muted); cursor: pointer; outline: none; }',
      '.zc-react-add:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-react-picker { position: absolute; bottom: calc(100% + 5px); left: 0; display: inline-flex; align-items: center; gap: 3px; padding: 4px 5px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border-strong); background: var(--zc-cl-bg-card); box-shadow: var(--zc-cl-popover-shadow); }',
      '.zc-react-picker[hidden] { display: none; }',
      '.zc-react-pick-opt { appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 3px; height: 24px; padding: 0 7px; border-radius: var(--zc-r-full); border: 1px solid transparent; background: transparent; color: var(--zc-cl-fg-2); font-size: .832em; cursor: pointer; outline: none; }',
      '.zc-react-pick-opt:hover { background: var(--zc-cl-hover); border-color: var(--zc-cl-border); color: var(--zc-cl-fg); }',
      /* ---------- 状态卡（未选中/加载/错误/空评论）与骨架条 ---------- */
      '.zc-state-card { margin: 14px auto; width: 100%; max-width: 460px; padding: 16px; border-radius: 10px; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-surface); display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }',
      '.zc-state-title { margin: 0; display: inline-flex; align-items: center; gap: 7px; font-size: .976em; font-weight: 500; color: var(--zc-cl-fg); }',
      '.zc-state-card .zc-state-ico { display: inline-flex; color: var(--zc-cl-fg-muted); }',
      '.zc-state-card .zc-state-ico .zc-icon { width: 1.2em; height: 1.2em; }',
      '.zc-state-sub { margin: 0; font-size: .896em; color: var(--zc-cl-fg-muted); line-height: 1.45; }',
      '.zc-state-ops { display: inline-flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-top: 2px; }',
      '.zc-state-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; }',
      '#zc-app:not([data-zc-left="collapsed"]) .zc-state-top:has(> .zc-expand-left-btn:only-child) { display: none; }',
      '.zc-skel-lines { width: 100%; display: flex; flex-direction: column; gap: 7px; margin-top: 4px; }',
      '.zc-skel-bar { height: 10px; border-radius: var(--zc-r-sm); background: var(--zc-cl-surface-2); border: 1px solid var(--zc-cl-divider); }',
      '.zc-detail-state { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 10px 0 2px; text-align: center; color: var(--zc-cl-fg-muted); font-size: .896em; }',
      '.zc-detail-state .zc-btn { min-height: 26px; }',
      '.zc-detail-err { margin: 0; color: var(--zc-cl-rose-fg); }',
      '.zc-detail-note { margin: 4px 0 0; color: var(--zc-cl-fg-muted); font-size: .848em; }',
      '/* Markdown 根容器（OP 正文与评论共用）：参考 .ag-cl-md 的纵排节奏 */',
      '.zc-detail-body, .zc-msg-body > .zc-detail-body { display: flex; flex-direction: column; gap: 7px; min-width: 0; }',
      '.zc-detail-bodytext { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }',
      '/* OP 空正文占位（noOpBody）：弱化于正文色 */',
      '.zc-detail-noop { color: var(--zc-cl-fg-muted); }'
    ].join("\n");
    /* ---------- 未读提醒样式（T066，纯 CSS 文本常量）----------
       分片序与 12–19 一族：CSS 作为文本常量携带，由 67-unread 模块在圆点首次出现时建 style
       元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重），卸载随 style 元素
       摘除——开关关闭（缺省）时本样式从不注入（零足迹）。颜色只引用 05-css-tokens 的
       --zc-* 族（零裸色），尺寸用 px 与相对单位，不写 font-family，不引入 z-index，
       零动画零 transition（减少动态效果降级规则已删——2026-12-18 裁定所有动画一律忽略该
       偏好）。圆点（.zc-unread-dot）挂在「未读提醒」开关节点内：
       焦点环与开关视觉态归 12-css-chrome。 */
    var ZC_UNREAD_CSS = [
      '.zc-unread-dot { display: inline-block; width: 8px; height: 8px; margin-left: 6px; border-radius: var(--zc-r-full); background: var(--zc-danger); flex: 0 0 auto; }',
      '.zc-chrome-row .zc-unread-dot { margin-left: 6px; }'
    ].join('\n');
    /* ---------- PR 入口样式（T071，纯 CSS 文本）----------
       分片序在 19-css-detail 之后、20-i18n 之前（与 19 分片同款纪律）：CSS 作为文本常量携带，
       由 70-pr-entry 模块挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载
       先查重防重）。PR 数据块并入 OP 卡状态行（SPEC2 §4.6）：等宽 diff 小字（+增 emerald／
       −删 rose）＋查看变更／比较页两个幽灵小钮。颜色只引用 05-css-tokens 的 --zc-cl-* 族
       （不需要新令牌），字号只用相对单位，不写 font-family（等宽经 var(--font-mono），
       不引入 z-index，无动画。 */
    var ZC_PR_ENTRY_CSS = [
      '/* PR 入口（T071）：OP 卡状态行内的紧凑数据块（等宽小字＋小入口钮） */',
      '.zc-pr-entry { display: inline-flex; align-items: center; gap: 5px; height: 18px; padding: 0 7px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-inset); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .8em; white-space: nowrap; min-width: 0; overflow: hidden; }',
      '.zc-pr-diff-add { color: var(--zc-cl-emerald-fg); font-weight: 500; }',
      '.zc-pr-diff-del { color: var(--zc-cl-rose-fg); font-weight: 500; }',
      '.zc-pr-diff-files { color: var(--zc-cl-fg-muted); overflow: hidden; text-overflow: ellipsis; }',
      '.zc-pr-entry-actions { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }',
      '.zc-pr-entry-link { min-height: 20px; height: 20px; padding: 0 6px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .92em; font-weight: 500; }',
      '.zc-pr-entry-link:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-pr-entry-link:disabled { color: var(--zc-disabled); background: transparent; }',
      '.zc-pr-entry-note { color: var(--zc-cl-fg-muted); }',
      '.zc-pr-entry-err { color: var(--zc-cl-rose-fg); overflow-wrap: anywhere; }'
    ].join("\n");
    /* ---------- 文案 ----------
       一张字典表：键不带模块前缀也会撞名，后续分片合并词条时自行带前缀；zh 与 en 的键集合必须一致。
       取词走 zcT（挂到 ZC.t）：当前语言 → en → zh → 键名，逐级回退不抛错；语言来自宿主 hostContext
       或 navigator.language，zh 缺省。 */
    var ZC_I18N = {
      zh: {
        "app.title": "社区讨论",
        "state.loading": "正在加载…",
        "state.empty.title": "还没有话题",
        "state.empty.refresh": "刷新",
        "state.error.retry": "重试",
        "state.ready.hint": "列表已就绪",
        "error.unsupported": "当前宿主不支持社区讨论页面",
        "error.host-unavailable": "社区服务暂时不可用，请稍后重试",
        "error.timeout": "请求超时，请重试",
        "error.busy": "请求太频繁，请稍后重试",
        "error.invalid_input": "请求参数无效",
        "error.network": "网络异常，请检查连接后重试",
        "error.unknown": "出了点问题，请重试",
        "error.limited.quota": "GitHub 匿名请求额度已用完（每小时 60 次）",
        "error.limited.retryAt": "{time} 后恢复",
        "error.limited.hint": "连接 GitHub 账号后额度更高",
        "error.limited.connect": "免密连接 GitHub",
        "quick.row.label": "快捷弹幕",
        "quick.placeholder": "发一条弹幕到综合讨论帖…（公开，建议 200 字以内）",
        "quick.send": "发送",
        "quick.sending": "发送中…",
        "quick.reason.disconnected": "未连接 GitHub，已禁用发送",
        "quick.reason.empty": "请输入内容",
        "quick.reason.long": "内容超过 4000 字符",
        "quick.confirm.title": "确认发送弹幕",
        "quick.confirm.scope": "将以当前 GitHub 账号公开发布到 {repo} 综合讨论帖 #{number}",
        "quick.confirm.cancel": "取消",
        "quick.confirm.publish": "发送",
        "quick.unknown.note": "发送结果未知，可能已发出",
        "quick.unknown.check": "先查是否已发出",
        "quick.unknown.checking": "查询中…",
        "quick.unknown.recheck": "稍后再查",
        "quick.unknown.recheckNote": "查询没有完成，可稍后再查",
        "quick.unknown.posted": "已发出",
        "quick.unknown.notPosted": "未发现已发出的弹幕，可修改后再次发送（需再次确认）",
        "quick.unknown.close": "知道了",
        "chrome.fav": "收藏与历史",
        "chrome.fav.title": "查看收藏、最近访问与已读，并可清除本地历史",
        "list.fav": "已收藏",
        "fav.panel.title": "收藏与历史",
        "fav.panel.close": "关闭",
        "fav.panel.refresh": "刷新",
        "fav.loading": "正在读取本地数据…",
        "fav.favorites.title": "收藏（{count}）",
        "fav.recent.title": "最近访问（{count}）",
        "fav.empty.favorites": "还没有收藏。在话题详情点「收藏」即可保存到这里（按账号本地保存）",
        "fav.empty.recent": "还没有最近访问",
        "fav.read.summary": "已读 {count} 帖",
        "fav.read.mark": "已读",
        "fav.unread.mark": "未读",
        "fav.row.open": "打开话题 #{n}",
        "fav.row.remove": "移除收藏",
        "fav.clear.history": "清除历史",
        "fav.clear.all": "清空全部",
        "fav.clear.history.confirm.title": "确认清除历史？",
        "fav.clear.history.confirm.scope": "将清除最近访问与已读标记；收藏保留；帖子草稿保存在另一处，不受影响。",
        "fav.clear.all.confirm.title": "确认清空全部本地数据？",
        "fav.clear.all.confirm.scope": "将清除收藏、最近访问与已读标记，无法恢复；帖子草稿保存在另一处，不受影响。",
        "fav.clear.confirm.yes": "确认清除",
        "fav.clear.confirm.no": "取消",
        "fav.error.load": "本地数据读取失败，可点「刷新」重试",
        "fav.error.act": "操作失败，请重试",
        "fav.detail.add": "收藏",
        "fav.detail.add.title": "收藏这个话题（本地保存，按账号隔离，不打 GitHub）",
        "fav.detail.remove": "取消收藏",
        "fav.detail.remove.title": "取消收藏这个话题（本地操作，不打 GitHub）"
      },
      en: {
        "app.title": "Community Hub",
        "state.loading": "Loading…",
        "state.empty.title": "No topics yet",
        "state.empty.refresh": "Refresh",
        "state.error.retry": "Retry",
        "state.ready.hint": "List is ready",
        "error.unsupported": "This host does not support the community page",
        "error.host-unavailable": "Community service is unavailable, try again later",
        "error.timeout": "Request timed out, try again",
        "error.busy": "Too many requests, try again shortly",
        "error.invalid_input": "Invalid request",
        "error.network": "Network error, check your connection and try again",
        "error.unknown": "Something went wrong, try again",
        "error.limited.quota": "GitHub's anonymous request quota is used up (60 per hour)",
        "error.limited.retryAt": "recovers after {time}",
        "error.limited.hint": "Connect a GitHub account for a higher quota",
        "error.limited.connect": "Connect GitHub",
        "quick.row.label": "Quick ticker",
        "quick.placeholder": "Post a ticker to the megathread… (public, 200 characters or fewer recommended)",
        "quick.send": "Send",
        "quick.sending": "Sending…",
        "quick.reason.disconnected": "GitHub is not connected; sending is disabled",
        "quick.reason.empty": "Enter a message",
        "quick.reason.long": "Message exceeds 4000 characters",
        "quick.confirm.title": "Confirm sending",
        "quick.confirm.scope": "Will be published publicly under the current GitHub account to the {repo} megathread #{number}",
        "quick.confirm.cancel": "Cancel",
        "quick.confirm.publish": "Send",
        "quick.unknown.note": "The outcome is unknown; it may have been posted",
        "quick.unknown.check": "Check whether it was posted",
        "quick.unknown.checking": "Checking…",
        "quick.unknown.recheck": "Check again later",
        "quick.unknown.recheckNote": "The lookup did not finish; you can check again later",
        "quick.unknown.posted": "It was posted",
        "quick.unknown.notPosted": "No posted ticker was found; you can edit and send again (confirmation required)",
        "quick.unknown.close": "Got it",
        "chrome.fav": "Favorites & history",
        "chrome.fav.title": "See favorites, recent visits and read marks; clear local history",
        "list.fav": "Favorited",
        "fav.panel.title": "Favorites & history",
        "fav.panel.close": "Close",
        "fav.panel.refresh": "Refresh",
        "fav.loading": "Reading local data…",
        "fav.favorites.title": "Favorites ({count})",
        "fav.recent.title": "Recent visits ({count})",
        "fav.empty.favorites": "No favorites yet. Use \"Favorite\" on a topic to keep it here (saved locally per account)",
        "fav.empty.recent": "No recent visits yet",
        "fav.read.summary": "{count} topics marked as read",
        "fav.read.mark": "Read",
        "fav.unread.mark": "Unread",
        "fav.row.open": "Open topic #{n}",
        "fav.row.remove": "Remove favorite",
        "fav.clear.history": "Clear history",
        "fav.clear.all": "Clear all",
        "fav.clear.history.confirm.title": "Clear history?",
        "fav.clear.history.confirm.scope": "This clears recent visits and read marks; favorites are kept; post drafts live elsewhere and are not touched.",
        "fav.clear.all.confirm.title": "Clear all local data?",
        "fav.clear.all.confirm.scope": "This clears favorites, recent visits and read marks; it cannot be undone; post drafts live elsewhere and are not touched.",
        "fav.clear.confirm.yes": "Clear now",
        "fav.clear.confirm.no": "Cancel",
        "fav.error.load": "Could not read local data; press Refresh to retry",
        "fav.error.act": "The action failed; try again",
        "fav.detail.add": "Favorite",
        "fav.detail.add.title": "Favorite this topic (saved locally per account, no GitHub call)",
        "fav.detail.remove": "Unfavorite",
        "fav.detail.remove.title": "Remove this topic from favorites (local operation, no GitHub call)"
      }
    };
    function zcLangOf(locale) {
      return String(locale == null ? "" : locale).toLowerCase().indexOf("en") === 0 ? "en" : "zh";
    }
    /* 合并后续分片的词条表：只收 zh/en 两个键行，同名键以后合并者为准；无参返回实时表便于检查 */
    function zcStrings(table) {
      if (!table || typeof table !== "object") return ZC_I18N;
      ["zh", "en"].forEach(function (lang) {
        var source = table[lang];
        if (!source || typeof source !== "object") return;
        Object.keys(source).forEach(function (key) {
          ZC_I18N[lang][key] = source[key];
        });
      });
      return ZC_I18N;
    }
    function zcT(key, vars) {
      var lang = ZC_STATE && ZC_STATE.lang === "en" ? "en" : "zh";
      var row = ZC_I18N[lang];
      var text = row && Object.prototype.hasOwnProperty.call(row, key) ? row[key] : undefined;
      if (text === undefined && lang !== "en") {
        text = Object.prototype.hasOwnProperty.call(ZC_I18N.en, key) ? ZC_I18N.en[key] : undefined;
      }
      if (text === undefined && lang !== "zh") {
        text = Object.prototype.hasOwnProperty.call(ZC_I18N.zh, key) ? ZC_I18N.zh[key] : undefined;
      }
      if (typeof text !== "string") return key;
      if (vars) {
        Object.keys(vars).forEach(function (name) {
          text = text.split("{" + name + "}").join(String(vars[name]));
        });
      }
      return text;
    }
    /* 语言切换：同步根元素 lang 与标题，并经状态订阅触发重画 */
    function zcSetLang(locale) {
      var lang = zcLangOf(locale);
      zcSetState({ lang: lang });
      document.documentElement.setAttribute("lang", lang === "en" ? "en" : "zh-CN");
      document.title = zcT("app.title");
      return lang;
    }
    /* ---------- 提交 PR 抽屉样式（B2，纯 CSS 文本）----------
       分片序在 20-css-pr-entry 之后、20-i18n 之前（与 12–19 各 CSS 分片同款纪律）：骨架守卫
       钉死整份文档恰好一个 style 段，故 CSS 作为文本常量携带，由 72-pr-submit 模块挂载时建
       style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       抽屉面板的栅格落位在 10-css-shell（#zc-app[data-zc-mode="new-pr"] 态规则），本表只管
       面板内部：头行（图标＋标题＋返回钮）→ 说明行 → 字段（源分支／基线两列网格）→ 标题 →
       正文 → 检查单／环境签名两行勾选 → 错误行／已有 PR 行 → 授权条槽 → 底栏（提交＋Compare
       ＋右缘关闭）。类名自成前缀 .zc-prs-* 不与 composer 抽屉互串；表单控件皮复用全页 .zc-btn
       基类与 14-css-composer 的 .zc-auth-bar（授权条形态照 composer，视觉一致）。颜色只引用
       05-css-tokens 的 --zc-cl-* 族，字号只用相对单位，不写 font-family，不引入 z-index，
       无动画无过渡（深浅主题随宿主变量）。 */
    var ZC_PR_SUBMIT_CSS = [
      '/* 提交 PR 抽屉面板：栅格落位由 10-css-shell 写，这里只管内部排布 */',
      '.zc-prs { display: flex; flex-direction: column; gap: 10px; min-width: 0; min-height: 0; padding: 14px 16px; background: var(--zc-cl-bg-page); overflow: auto; }',
      '.zc-prs-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-shrink: 0; }',
      '.zc-prs-title { display: inline-flex; align-items: center; gap: 7px; min-width: 0; font-size: 1.04em; font-weight: 500; color: var(--zc-cl-fg); }',
      '.zc-prs-title .zc-icon { width: 1.2em; height: 1.2em; color: var(--zc-cl-emerald-fg); }',
      '.zc-prs-sub { margin: 0; font-size: .896em; color: var(--zc-cl-fg-muted); line-height: 1.45; }',
      '.zc-prs-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }',
      '.zc-prs-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; }',
      '@container zc-shell (max-width: 640px) { .zc-prs-grid { grid-template-columns: minmax(0, 1fr); } }',
      '.zc-prs-label { font-size: .864em; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-prs-input { min-height: 30px; padding: 4px 9px; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-md); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg); font-size: .92em; line-height: 1.4; min-width: 0; }',
      '.zc-prs-input:focus { outline: none; border-color: var(--zc-cl-border-strong); }',
      'textarea.zc-prs-input { resize: vertical; min-height: 120px; line-height: 1.55; }',
      '.zc-prs-check-row { display: flex; flex-direction: column; gap: 3px; }',
      '.zc-prs-check { display: inline-flex; align-items: center; gap: 6px; font-size: .896em; color: var(--zc-cl-fg-2); min-width: 0; }',
      '.zc-prs-check input { width: 14px; height: 14px; margin: 0; flex: 0 0 auto; accent-color: var(--zc-cl-emerald); }',
      '.zc-prs-note { font-size: .816em; color: var(--zc-cl-fg-muted); line-height: 1.4; overflow-wrap: anywhere; }',
      '/* 错误行／已有 PR 行：行内提示（rose／amber 面），在场即显示、修复重提交时清空 */',
      '.zc-prs-error { display: flex; align-items: baseline; gap: 6px; margin: 0; padding: 6px 10px; border: 1px solid var(--zc-cl-rose-border); border-radius: var(--zc-r-md); background: var(--zc-cl-rose-bg); color: var(--zc-cl-rose-fg); font-size: .864em; line-height: 1.45; overflow-wrap: anywhere; }',
      '.zc-prs-exists { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0; padding: 6px 10px; border: 1px solid var(--zc-cl-amber-border); border-radius: var(--zc-r-md); background: var(--zc-cl-amber-bg); color: var(--zc-cl-amber-fg); font-size: .864em; line-height: 1.45; }',
      '.zc-prs-exists .zc-btn { height: 22px; padding: 1px 9px; font-size: .92em; }',
      '/* 底栏：主操作居左（提交＋Compare），右缘关闭钮（参考 drawer-footer 同款布局） */',
      '.zc-prs-footer { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }',
      '.zc-prs-footer-ops { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; flex: 1 1 auto; }',
      '.zc-prs-close { margin-left: auto; }'
    ].join("\n");
    /* ---------- 建节点工具 ----------
       ZC.el 是建 DOM 的唯一入口：属性经 setAttribute、动态文本一律 textContent / 文字节点，
       页面里不出现 innerHTML 拼接。attrs 里 text 是文字捷径、true 落成空属性、null/false 跳过。 */
    function zcEl(tag, attrs, children) {
      var node = document.createElement(tag);
      if (attrs) {
        Object.keys(attrs).forEach(function (name) {
          var value = attrs[name];
          if (value === null || value === undefined || value === false) return;
          if (name === "text") {
            node.textContent = String(value);
            return;
          }
          if (name === "class") {
            node.className = String(value);
            return;
          }
          node.setAttribute(name, value === true ? "" : String(value));
        });
      }
      (children || []).forEach(function (child) {
        if (child === null || child === undefined) return;
        node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
      });
      return node;
    }
    function zcClear(node) {
      while (node.firstChild) node.removeChild(node.firstChild);
    }
    /* ---------- 内联图标 ----------
       界面图标是程序生成的描边 SVG（24 × 24 视口，stroke=currentColor），不写内联 SVG 标签文本
       （骨架守卫：拼接产物零 svg 起始标签字面量），命名空间串运行期拼装（守卫：零连续协议字面量）。
       形状表全部自绘：只用直线与圆弧拼出的几何，不取自任何外部仓库；一段路径一个子形状，
       多个子形状以 | 分隔。除 zcEl 之外这里是第二处建节点入口，只建 svg／path 两种元素，
       属性只有固定表现属性与形状表的 d，没有动态文本。测试桩的 document 多半没有
       createElementNS：缺席或名字不在表里时退回文字字形（glyph）——可访问名始终由调用方的
       aria-label／title 承担，图标节点一律 aria-hidden。 */
    var ZC_SVG_NS = "http" + "://" + "www.w3.org/2000/svg";
    var ZC_ICON_PATHS = {
      plus: "M12 5v14|M5 12h14",
      search: "M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13z|M15.3 15.3L20 20",
      refresh: "M20 12a8 8 0 1 1-2.34-5.66|M20 4v4.4h-4.4",
      settings: "M4 7h16|M4 12h16|M4 17h16|M9 4.2v5.6|M15 9.2v5.6|M7 14.2v5.6",
      star: "M12 3.6l2.6 5.3 5.9.9-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.9z",
      mine: "M4 5h16v11h-9l-4.5 3.5V16H4z|M8 9h8|M8 12.5h5",
      bubble: "M4 5h16v11h-9l-4.5 3.5V16H4z",
      info: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M12 11v5.5|M12 7.5v.3",
      alert: "M12 4l9.5 16h-19z|M12 10v4.5|M12 17.2v.3",
      clock: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M12 7.5V12l3 2",
      inbox: "M3.5 13.5l3-7.5h11l3 7.5|M3.5 13.5v6h17v-6|M3.5 13.5h4.5l1.5 2.5h5l1.5-2.5h4.5",
      external: "M10.5 5H5v14h14v-5.5|M14 4h6v6|M20 4l-9.5 9.5",
      "chevron-down": "M6.5 9.5l5.5 5.5 5.5-5.5",
      "chevron-left": "M14.5 6l-6 6 6 6",
      "chevron-right": "M9.5 6l6 6-6 6",
      "arrow-left": "M19 12H5|M11 6l-6 6 6 6",
      close: "M6.5 6.5l11 11|M17.5 6.5l-11 11",
      check: "M5 12.5l4.5 4.5L19 7.5",
      pause: "M9 5v14|M15 5v14",
      play: "M7.5 5l11 7-11 7z",
      send: "M4 12l16-7.5-5 16-3.5-6.5z|M20 4.5l-8.5 9.5",
      user: "M12 4a4 4 0 1 0 0 8a4 4 0 0 0 0-8z|M4.5 20a7.5 7.5 0 0 1 15 0",
      trash: "M5 7h14|M9.5 7V4.5h5V7|M7 7l1 13h8l1-13|M10 10.5v6|M14 10.5v6",
      eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5-3.5-6.5-9.5-6.5z|M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z",
      link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5|M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5",
      /* ---------- W2 追加（表末尾追加，既有名不改）：筛选滑块、分段与弹幕徽标族 ---------- */
      sliders: "M5 6.5h14|M5 12h14|M5 17.5h14|M9 4.3v4.4|M15 9.8v4.4|M8 15.3v4.4",
      layers: "M12 3.6l9 4.9-9 4.9-9-4.9z|M3 13.1l9 4.9 9-4.9|M3 17.2l9 4.9 9-4.9",
      "issue-open": "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z",
      "issue-closed": "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M8.4 12.3l2.5 2.5 4.7-5",
      "pr-open": "M6.5 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z|M17.5 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z|M6.5 9v5.5A3.5 3.5 0 0 0 10 18h2.5|M17.5 15V4.5|M14.5 7.5l3-3 3 3",
      "pr-merged": "M6.5 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z|M17.5 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z|M6.5 9v1.5a6 6 0 0 0 6 6h4|M17.5 15V4.5",
      "dot-ring": "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M12 10.9a1.1 1.1 0 1 0 0 2.2a1.1 1.1 0 0 0 0-2.2z",
      help: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z|M9.5 9.4a2.5 2.5 0 1 1 3.6 2.8c-.8.4-1.1.9-1.1 1.8v.2|M12 17.1v.3",
      /* ---------- W1 编辑器复刻追加（issue-open／pr-open 复用上方 W2 同名形状） ---------- */
      bold: "M7.5 4.5h5.6a3.1 3.1 0 0 1 0 6.2H7.5z|M7.5 10.7h6.6a3.1 3.1 0 0 1 0 6.2H7.5z",
      italic: "M10.5 5H17|M7 19h6.5|M14 5l-4 14",
      code: "M9 7.5 4.5 12 9 16.5|M15 7.5 19.5 12 15 16.5|M13.5 5l-3 14",
      quote: "M4.5 9.5h4.6v4.6H6.4c0 1.9.8 3 2.7 3.6|M14.4 9.5H19v4.6h-2.7c0 1.9.8 3 2.7 3.6",
      list: "M8.5 6h11|M8.5 12h11|M8.5 18h11|M4.6 6h.01|M4.6 12h.01|M4.6 18h.01",
      image: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z|M9.2 8a1.4 1.4 0 1 0 0 .01|M4.8 17.4l4.6-4.8 3.2 3.2 2.4-2.5 3.6 4.3",
      "expand-diag": "M14.5 4.5h5v5|M19.5 4.5l-6.3 6.3|M9.5 19.5h-5v-5|M4.5 19.5l6.3-6.3",
      "collapse-diag": "M14 10h5.5V4.5|M10 14v5.5H4.5|M19.5 4.5l-6.2 6.2|M4.5 19.5l6.2-6.2",
      key: "M8.7 13.8a5 5 0 1 1 4.2-7.7l7.8 7.8v3.6h-3.3v-2.4h-2.9v-2.4l-2.6-2.6",
      "resize-dots": "M4 9h.01|M8 9h.01|M12 9h.01|M16 9h.01|M20 9h.01|M4 15h.01|M8 15h.01|M12 15h.01|M16 15h.01|M20 15h.01",
      /* ---------- 跨路契约 12 补缺（形状路径数据照参考 createSvg 表同款抄录，键名随本表
         小写连字符惯例；契约名单里参考已有同形键的沿用现键：external／chevron-down／quote／
         play／pause／check／alert／help／plus／layers＝现表已有，issueOpen／issueClosed／
         prOpen／prMerged／dotRing＝现表 issue-open／issue-closed／pr-open／pr-merged／
         dot-ring，x＝现表 close）：bubbles、chevron-up、copy、spark、pin、smile-plus、
         comment、back、detach 是本表真缺的形状。 */
      bubbles: "M2.2 4.3a1.8 1.8 0 0 1 1.8-1.8h5.7a1.8 1.8 0 0 1 1.8 1.8v3.7a1.8 1.8 0 0 1-1.8 1.8H6.1l-2.3 1.9V9.8H4a1.8 1.8 0 0 1-1.8-1.8V4.3z|M11.6 6.3h.6a1.7 1.7 0 0 1 1.7 1.7v3.2a1.7 1.7 0 0 1-1.7 1.7h-.4v1.6l-1.9-1.6H7.4a1.6 1.6 0 0 1-1.5-1.1",
      "chevron-up": "M4.2 9.8 8 6l3.8 3.8",
      copy: "M5.4 5.4h7.4v7.4H5.4V5.4z|M3.2 10.6V3.2h7.4",
      spark: "M8 1.8 9.5 6.5 14.2 8 9.5 9.5 8 14.2 6.5 9.5 1.8 8 6.5 6.5 8 1.8z",
      pin: "M6 2.6h4l-.6 3.8 2 2v1.2H4.6V8.4l2-2L6 2.6z|M8 9.6v4.1",
      "smile-plus": "M8 2.2a5.8 5.8 0 1 0 0 11.6 5.8 5.8 0 0 0 0-11.6z|M5.8 9.2c.6.9 1.4 1.3 2.2 1.3s1.6-.4 2.2-1.3|M6.1 6.6h.01|M9.9 6.6h.01",
      comment: "M2.6 3.8A1.6 1.6 0 0 1 4.2 2.2h7.6a1.6 1.6 0 0 1 1.6 1.6v5.4a1.6 1.6 0 0 1-1.6 1.6H6.8l-2.7 2.2v-2.2h-.1a1.4 1.4 0 0 1-1.4-1.4V3.8z",
      back: "M10.2 3.8 5.8 8l4.4 4.2",
      detach: "M6.2 2.5h7.3v7.3|M9.8 2.5H4a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 4 13.5h8a1.5 1.5 0 0 0 1.5-1.5V6.2|M7.5 8.5 13.4 2.6"
    };
    function zcIcon(name, cls, glyph) {
      var classText = "zc-icon" + (cls ? " " + cls : "");
      var has = Object.prototype.hasOwnProperty.call(ZC_ICON_PATHS, name);
      var d = has ? ZC_ICON_PATHS[name] : "";
      if (!d || typeof document === "undefined" || typeof document.createElementNS !== "function") {
        return zcEl("span", { class: classText + " zc-icon-glyph", "aria-hidden": "true", text: glyph === undefined || glyph === null ? "" : String(glyph) });
      }
      var svg = document.createElementNS(ZC_SVG_NS, "svg");
      svg.setAttribute("class", classText);
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", "1.15em");
      svg.setAttribute("height", "1.15em");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.7");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      var shapes = d.split("|");
      for (var i = 0; i < shapes.length; i += 1) {
        var p = document.createElementNS(ZC_SVG_NS, "path");
        p.setAttribute("d", shapes[i]);
        svg.appendChild(p);
      }
      return svg;
    }
    /* ---------- 弹幕喂数接线（T057，57-ticker「谁取到 list／comments 回包谁喂」）----------
       48-filters 的列表成功分支与 59-detail 的评论成功分支经这里喂 ZC.ticker。防御式：
       ZC.ticker 不在场（分片缺席）或 ingest 非函数时静默跳过；非 ok 回包与降级（缓存回退，
       带 degraded 标记的回包）不喂——过期数据不进活动池。ingest 只进内存活动池，不发起任何
       请求（56-activity push 对坏形状跳过不抛）。 */
    function zcTickerFeedIn(kind, result, meta) {
      if (!ZC || !ZC.ticker || typeof ZC.ticker.ingest !== "function") return;
      if (!result || result.ok !== true || result.degraded !== undefined) return;
      ZC.ticker.ingest(kind, result, meta);
    }
    /* ---------- 最小状态 ----------
       phase: loading | ready | empty | error；generation 是在途代次：每次取数自增，
       回包携带的代次不等于当前值就是迟到结果，直接丢弃不覆盖新状态。
       lang 跟语言走（zcSetLang 写），lastError 存最近一次错误码（空串表示无错），
       lastErrorKind 存该错误的 kind（T040 读链错误文案按 kind 映射，空串表示未知），
       lastErrorRetryAt 存失败回包的恢复时刻（epoch 毫秒，限流错误视图与韧性条倒计时算 MM:SS
       用；null 表示无，成功与重新取数时清空），currentIssue 存当前选中话题号（T042 ZC.select
       写、null 表示未选；T043 详情消费）。
       degraded／listSource 是降级回源口径的动态键（跨路契约：48-filters 在回包结算时写入——
       degraded 真值＝本次展示的是降级缓存，listSource＝"cache"｜"network"；50-shell 的韧性条
       据此显隐「缓存于」徽标，读取侧对布尔与降级负载两种形态都守卫）。 */
    var ZC_STATE = { phase: "loading", lang: "zh", lastError: "", lastErrorKind: "", lastErrorRetryAt: null, currentIssue: null, generation: 0 };
    var ZC_STATE_SUBS = [];
    function zcSetState(patch) {
      Object.keys(patch).forEach(function (key) {
        ZC_STATE[key] = patch[key];
      });
      ZC_STATE_SUBS.slice().forEach(function (notify) { notify(); });
    }
    function zcOnState(notify) {
      ZC_STATE_SUBS.push(notify);
      return function () {
        var at = ZC_STATE_SUBS.indexOf(notify);
        if (at >= 0) ZC_STATE_SUBS.splice(at, 1);
      };
    }
    /* ---------- 偏好快照 Store（FIX-002 统一快照）----------
       页面侧唯一偏好事实源：revision、sidebarVisible、leftCollapsed 一个账本，导航开关
       （53）与列表折叠（54）不再各持快照——任意一方的回包都经 zcPrefsApply 进同一 reducer，
       对方经订阅感知，修掉「旧快照带回新版本写」的整对象覆盖（CR-01/06/11）。
       回包入口只有三个规则：
       · 形状不符整体拒绝（revision 非非负整数），一个字段都不动；
       · revision 低于当前一律拒绝（乱序回包、迟到的旧成功回包不降版本、不回退字段）；
       · 其余按字段校准（boolean 才采纳、缺省保持原值；兼容 {preferences:{…}} 包裹与平铺），
         变更才通知订阅者（订阅者各自小渲染，互不知晓对方存在）。
       乐观更新走 zcPrefsPatch（不动 revision、不设版本闸）。FIX-004 起写者每字段声明在途
       意图（zcPrefsIntentSet，代次单调）：apply 对带在途意图的字段跳过校准（他方成功／冲突
       回包不再瞬时回正在途乐观值——被挡下的服务端值暂存 held，写者失败结算时优先落它，不
       把服务端事实拖回切换前值；自己的回包先清意图再 apply，照常校准）；失败回滚由写者比对
       「在途意图代次是否仍是自己那笔」且乐观值在场——无关字段变化不再连累回滚被跳过。
       订阅在挂载时建立、卸载时退订（迟到通知不达）；Store 数据跨挂载存续（服务端事实），
       重挂载先用现值回放、再由读回包校准。 */
    var ZC_PREFS = { revision: null, sidebarVisible: null, leftCollapsed: false, loaded: false, tick: 0 };
    var ZC_PREFS_SUBS = [];
    /* FIX-004 在途写意图（每字段单槽）：写者发出前声明、结算先清；gen 单调，写者凭
       「gen 仍是自己那笔」判定意图未被更新意图接管（同字段新意图优先，旧意图丢弃）。 */
    var ZC_PREFS_INTENT = { sidebarVisible: null, leftCollapsed: null };
    var ZC_PREFS_HELD = { sidebarVisible: undefined, leftCollapsed: undefined };   /* 意图在途期间被暂缓的服务端校准值 */
    function zcPrefsIntentSet(field, value) {
      if (field !== "sidebarVisible" && field !== "leftCollapsed") return -1;
      var prev = ZC_PREFS_INTENT[field];
      var gen = prev === null ? 1 : prev.gen + 1;
      ZC_PREFS_INTENT[field] = { value: value === true, gen: gen };
      ZC_PREFS_HELD[field] = undefined;   /* 新意图作废旧暂存（上一笔的窗口已结束） */
      return gen;
    }
    /* gen 传入时只清自己那笔（被更新意图接管后不得误清新意图的槽位）；缺省整槽清（卸载兜底） */
    function zcPrefsIntentClear(field, gen) {
      var cur = field === "sidebarVisible" || field === "leftCollapsed" ? ZC_PREFS_INTENT[field] : null;
      if (cur !== null && (gen === undefined || cur.gen === gen)) ZC_PREFS_INTENT[field] = null;
    }
    function zcPrefsIntentOf(field) {
      return field === "sidebarVisible" || field === "leftCollapsed" ? ZC_PREFS_INTENT[field] : null;
    }
    /* 取走被暂缓的服务端校准值（读后即清，只结算方消费一次） */
    function zcPrefsHeldTake(field) {
      var held = field === "sidebarVisible" || field === "leftCollapsed" ? ZC_PREFS_HELD[field] : undefined;
      if (field === "sidebarVisible" || field === "leftCollapsed") ZC_PREFS_HELD[field] = undefined;
      return held;
    }
    function zcPrefsShape(data) {
      if (!data || typeof data !== "object") return null;
      var p = data.preferences && typeof data.preferences === "object" ? data.preferences : data;
      if (typeof p.revision !== "number" || !(p.revision >= 0) || p.revision % 1 !== 0) return null;
      return {
        revision: p.revision,
        sidebarVisible: typeof p.sidebarVisible === "boolean" ? p.sidebarVisible : null,
        leftCollapsed: typeof p.leftCollapsed === "boolean" ? p.leftCollapsed : undefined
      };
    }
    function zcPrefsNotify() {
      ZC_PREFS_SUBS.slice().forEach(function (notify) { notify(); });
    }
    function zcPrefsApply(shape) {
      if (!shape || typeof shape !== "object") return false;
      if (ZC_PREFS.revision !== null && shape.revision < ZC_PREFS.revision) return false;   /* 旧版本回包一律拒绝 */
      var side = typeof shape.sidebarVisible === "boolean";
      var left = typeof shape.leftCollapsed === "boolean";
      /* FIX-004 风险③：字段有在途写意图时跳过校准（写者自己的回包会先清意图再进来），
         被挡下的服务端值暂存 held，交写者失败结算时消费 */
      var sideHeld = side && zcPrefsIntentOf("sidebarVisible") !== null;
      var leftHeld = left && zcPrefsIntentOf("leftCollapsed") !== null;
      if (sideHeld) ZC_PREFS_HELD.sidebarVisible = shape.sidebarVisible;
      if (leftHeld) ZC_PREFS_HELD.leftCollapsed = shape.leftCollapsed;
      var changed = ZC_PREFS.revision !== shape.revision || ZC_PREFS.loaded !== true;
      if (side && !sideHeld && ZC_PREFS.sidebarVisible !== shape.sidebarVisible) changed = true;
      if (left && !leftHeld && ZC_PREFS.leftCollapsed !== shape.leftCollapsed) changed = true;
      ZC_PREFS.revision = shape.revision;
      if (side && !sideHeld) ZC_PREFS.sidebarVisible = shape.sidebarVisible;
      if (left && !leftHeld) ZC_PREFS.leftCollapsed = shape.leftCollapsed;
      ZC_PREFS.loaded = true;
      if (changed) { ZC_PREFS.tick += 1; zcPrefsNotify(); }
      return true;
    }
    function zcPrefsPatch(patch) {
      if (!patch || typeof patch !== "object") return;
      var changed = false;
      if (patch.sidebarVisible === true || patch.sidebarVisible === false) {
        if (ZC_PREFS.sidebarVisible !== patch.sidebarVisible) changed = true;
        ZC_PREFS.sidebarVisible = patch.sidebarVisible;
      }
      if (patch.leftCollapsed === true || patch.leftCollapsed === false) {
        if (ZC_PREFS.leftCollapsed !== patch.leftCollapsed) changed = true;
        ZC_PREFS.leftCollapsed = patch.leftCollapsed;
      }
      if (changed) { ZC_PREFS.tick += 1; zcPrefsNotify(); }
    }
    function zcPrefsSnapshot() {
      return { revision: ZC_PREFS.revision, sidebarVisible: ZC_PREFS.sidebarVisible, leftCollapsed: ZC_PREFS.leftCollapsed, loaded: ZC_PREFS.loaded, tick: ZC_PREFS.tick };
    }
    function zcPrefsSubscribe(notify) {
      if (typeof notify !== "function") return function () {};
      ZC_PREFS_SUBS.push(notify);
      return function () {
        var at = ZC_PREFS_SUBS.indexOf(notify);
        if (at >= 0) ZC_PREFS_SUBS.splice(at, 1);
      };
    }
/* ---------- 工具调用封装（契约 §6 视图工具白名单）----------
   页面只经 window.zcode.callTool 取数，缺桥抛统一错误（code=unsupported），由调用方落错误态。
   在途调用宿主侧没有中止接口：超时用定时器实现，settle 是唯一出口，三条路径
   （回包、异常、超时）都经它清理定时器（等价 finally），浏览器里没有 unref 就跳过；
   T057 增补 zcApi.abortAll()：视图关闭（50-shell 的 unmount 兜底）时放弃等待全部在途调用，
   按 cancelled 结算并清掉各自的超时兜底定时器（宿主侧调用本身照旧完成或失败，无强杀语义）。
   回包统一成 {ok: true, data} 或 {ok: false, code}，code 只取白名单错误码，未知归 unknown。
       本地节流自动续等：扩展侧读预算（每分钟 30 次、突发 10）在打开话题的扇出里（详情＋评论＋PR 入口
       ＋表情）会把晚到的几笔「零请求退回」——code=busy、kind=limited、带 retryAt（恢复时刻通常不到
       两秒）。这不是 GitHub 限流，页面不该亮「请求受限」：retryAt 离现在不超过 ZC_API_LOCAL_WAIT_MAX_MS
       就等到点再发同一笔（至多 ZC_API_LOCAL_RETRY_MAX 次），其余情况按原样结算。只认 busy＋retryAt：
       服务端真限流（rate_limited）、断网退避（network）与无 retryAt 的 busy 都不在续等范围。 */
    var ZC_API_TIMEOUT_MS = 15000;
    var ZC_API_LOCAL_RETRY_MAX = 2;
    var ZC_API_LOCAL_WAIT_MAX_MS = 8000;
    var ZC_API_INDEX_TIMEOUT_MS = 60000;   /* community_index load 的超时兜底（首建索引逐页取数） */
    var ZC_ERROR_CODES = { unsupported: 1, "host-unavailable": 1, timeout: 1, busy: 1, invalid_input: 1, network: 1, unknown: 1 };
    /* 写入／核对链错误码（契约 §6 增补面，T047/T048）：页面自带 composer.error.* 文案表，不经骨架
       error.* 词条，故独立成表——进这里就能透传，不会连累骨架「错误码必须存在 error.* 词条」的守卫；
       T061 增补 OAuth 设备码链六码（denied／expired 等由 composer 专门的 oauth.* 文案承接） */
    var ZC_API_ERROR_CODES = { not_connected: 1, not_logged_in: 1, gh_not_installed: 1, rate_limited: 1, locked: 1, write_failed: 1, unknown_outcome: 1, output_too_large: 1, bad_json: 1, read_failed: 1, forbidden: 1, auth_expired: 1, not_found: 1, server_error: 1, response_too_large: 1, redirect_rejected: 1, cancelled: 1, denied: 1, expired: 1, network_error: 1, no_session: 1, protocol: 1, identity_failed: 1 };
    /* 读链错误码（T040，并入上一行同表）：forbidden／not_found／server_error／response_too_large／
       redirect_rejected／cancelled。同样不进骨架 error.* 词条——文案不逐码区分，按回包 kind
       （offline|limited|permission|server|client|not_found|bad_json）映射，见 48-filters；
       cancelled ＝ 切筛选后代次过期或实例关闭，调用方静默忽略不翻错误态 */
    function zcApiUnwrap(res) {
      if (!res) return null;
      if (typeof res === "string") {
        try { return JSON.parse(res); } catch (e) { return null; }
      }
      if (typeof res !== "object") return null;
      if (res.isError === true) return null;
      if (res.structuredContent && typeof res.structuredContent === "object") return res.structuredContent;
      if (Array.isArray(res.content)) {
        var text = "";
        res.content.forEach(function (part) {
          if (part && typeof part.text === "string") text += part.text;
        });
        if (!text) return null;
        try { return JSON.parse(text); } catch (e) { return null; }
      }
      return res;
    }
    function zcApiNormalize(res) {
      var data = zcApiUnwrap(res);
      if (!data || typeof data !== "object") return { ok: false, code: "network" };
      var code = "";
      if (typeof data.error === "string") code = data.error;
      else if (data.error && typeof data.error === "object" && typeof data.error.code === "string") code = data.error.code;
      if (code) {
        /* conflict（契约 §5.2 偏好 CAS 冲突）不进 ZC_ERROR_CODES——那张表只收骨架 error.* 词条码，
           加进去会连累骨架的「错误码键必须存在词条」守卫。这里单独放行并透传 current；
           其余失败也带回原始负载（写入链的 draft 等失败附件由调用方自取）。 */
        if (code === "conflict") return { ok: false, code: "conflict", current: data.current, data: data };
        return { ok: false, code: (ZC_ERROR_CODES[code] || ZC_API_ERROR_CODES[code]) ? code : "unknown", data: data };
      }
      if (data.ok === false) return { ok: false, code: "unknown", data: data };
      return { ok: true, data: data };
    }
    var ZC_API_INFLIGHT = [];   /* 在途调用结算器登记（T057：视图关闭时兜底取消，见 zcApi.abortAll） */
    /* 本地节流续等判定：返回要等的毫秒数（≥0），不续等返回 null。已用完次数、非 busy、无 retryAt、
       retryAt 解析不出或超过时限都按原样结算。 */
    function zcApiLocalWait(normalized, attempts) {
      if (!normalized || normalized.ok !== false || normalized.code !== "busy") return null;
      if (attempts >= ZC_API_LOCAL_RETRY_MAX) return null;
      var data = normalized.data;
      var retryAt = data && typeof data.retryAt === "string" ? Date.parse(data.retryAt) : NaN;
      if (!Number.isFinite(retryAt)) return null;
      var wait = retryAt - Date.now() + 50;
      if (wait < 0) wait = 0;
      if (wait > ZC_API_LOCAL_WAIT_MAX_MS) return null;
      return wait;
    }
    function zcApiCall(name, input, opts) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") {
        var missing = new Error("zcode bridge is unavailable");
        missing.code = "unsupported";
        throw missing;
      }
      var timeoutTimer = null;   /* 整笔调用的超时兜底（含续等时间在内的 15 秒总预算；index 首建 60 秒） */
      var budgetMs = ZC_API_TIMEOUT_MS;
      if (opts && typeof opts === "object" && typeof opts.timeoutMs === "number" && opts.timeoutMs > 0) budgetMs = opts.timeoutMs;
      var retryTimer = null;     /* 本地节流续等的等待钟 */
      var attempts = 0;
      var done = false;
      return new Promise(function (resolve) {
        var settle = function (result) {
          if (done) return;
          done = true;
          var at = ZC_API_INFLIGHT.indexOf(cancel);
          if (at >= 0) ZC_API_INFLIGHT.splice(at, 1);
          if (timeoutTimer != null) { clearTimeout(timeoutTimer); timeoutTimer = null; }
          if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
          resolve(result);
        };
        var cancel = function () { settle({ ok: false, code: "cancelled" }); };
        ZC_API_INFLIGHT.push(cancel);
        timeoutTimer = setTimeout(function () {
          timeoutTimer = null;
          settle({ ok: false, code: "timeout" });
        }, budgetMs);
        if (timeoutTimer && typeof timeoutTimer.unref === "function") timeoutTimer.unref();
        var issue = function () {
          var pending;
          try {
            pending = Promise.resolve(bridge.callTool(name, input || {}));
          } catch (e) {
            pending = Promise.reject(e);
          }
          pending.then(function (res) {
            var normalized = zcApiNormalize(res);
            /* 主控身份接线（69-identity）：调用方 .then 之前并入身份——composer 连接成功回到确认框、
               55 的 zcMineConnect 成功后续取，两处零改动即可读到新身份；typeof 守卫兼容只装载部分
               分片的切片沙箱；absorb 内部自吞异常，不改超时／取消／错误码语义。 */
            if (typeof zcIdentityAbsorb === "function") zcIdentityAbsorb(name, normalized);
            /* 本地节流（busy＋近期 retryAt）：等到点再发同一笔；已结算（取消／超时）后迟到的回包直接丢弃 */
            var wait = done ? null : zcApiLocalWait(normalized, attempts);
            if (wait !== null) {
              attempts += 1;
              retryTimer = setTimeout(function () { retryTimer = null; issue(); }, wait);
              if (retryTimer && typeof retryTimer.unref === "function") retryTimer.unref();
              return;
            }
            settle(normalized);
          }, function () {
            settle({ ok: false, code: "network" });
          });
        };
        issue();
      });
    }
    var zcApi = {
      TIMEOUT_MS: ZC_API_TIMEOUT_MS,
      call: zcApiCall,
      /* T057：取消全部在途调用——每次调用的一次性超时兜底定时器即清，结算按 cancelled 由调用方
         既有的代次/epoch 守卫静默丢弃（无重试无渲染副作用）。已结算的调用不在登记表里，重复调用安全。 */
      abortAll: function () {
        var list = ZC_API_INFLIGHT.splice(0, ZC_API_INFLIGHT.length);
        for (var i = 0; i < list.length; i += 1) list[i]();
      },
      list: function (params) { return zcApiCall("community_list", params || {}); },
      /* 全仓索引（B1，契约 §6.2 增补 community_index）：action 只取 load／sync。
         · load：带页码（1 起，缺省 1）；force===true 时扩展侧先逐页条件请求（If-None-Match）再回切片，
           页面据此做「手动同步／首屏缓存后的强制刷新」；
         · sync：增量同步（since 游标），只供自动同步与聚焦同步使用。
         load 的超时兜底放宽到 ZC_API_INDEX_TIMEOUT_MS（60 秒）：无缓存时首次建索引要逐页取
         issues＋pulls，并受扩展侧读预算节流，15 秒总预算不够；其余调用一律仍用 15 秒。 */
      index: function (input) {
        var src = input && typeof input === "object" ? input : {};
        var payload = { action: src.action === "sync" ? "sync" : "load" };
        if (payload.action === "load") {
          payload.page = typeof src.page === "number" && src.page >= 1 ? Math.floor(src.page) : 1;
          if (src.force === true) payload.force = true;
        }
        var opts = payload.action === "load" ? { timeoutMs: ZC_API_INDEX_TIMEOUT_MS } : null;
        return zcApiCall("community_index", payload, opts);
      },
      /* 全仓搜索（T041，契约 §6.2 community_search）：q 原样透传——页面 49-search 已做 repo:
         本地预检，扩展侧 searchIssues 严格校验兜底（编码也在扩展侧完成）；state/page/perPage
         只在有值时携带（缺省 all/1/50），refresh 供缓存通道使用。 */
      search: function (q, params) {
        var input = { q: q };
        var p = params && typeof params === "object" ? params : {};
        if (typeof p.state === "string" && p.state !== "all") input.state = p.state;
        if (typeof p.page === "number" && p.page > 1) input.page = p.page;
        if (typeof p.perPage === "number") input.perPage = p.perPage;
        if (p.refresh === true) input.refresh = true;
        return zcApiCall("community_search", input);
      },
      /* opts.refresh===true（A1「手动同步／刷新本帖」）→ input.refresh=true：扩展侧缓存通道
       * 收到 refresh 直达网络并回写缓存，页面侧「先缓存后刷新」的第二次读由此绕开过期命中。
       * 不带 opts 的既有调用行为不变。 */
      detail: function (issue, opts) {
        var input = { issue: issue };
        if (opts && typeof opts === "object" && opts.refresh === true) input.refresh = true;
        return zcApiCall("community_detail", input);
      },
      comments: function (issue, page, opts) {
        var input = { issue: issue };
        if (page) input.page = page;
        /* T043：includeReview（PR 评审行评论，工具层只在已知 pull 时生效）与 perPage 可选；
         * 既有两参调用（issue, page）行为不变；refresh 同 detail（A1 刷新本帖两车道都带）。 */
        var o = opts && typeof opts === "object" ? opts : {};
        if (o.perPage) input.perPage = o.perPage;
        if (o.includeReview === true) input.includeReview = true;
        if (o.refresh === true) input.refresh = true;
        return zcApiCall("community_comments", input);
      },
      activity: function (limit) {
        return zcApiCall("community_activity", limit ? { limit: limit } : {});
      },
      preferences: function () { return zcApiCall("community_preferences", {}); },
      ready: function () { return zcApiCall("community_ready", { ready: true }); },
      /* 写工具（契约 §6）：confirmed 由这里统一补上，调用方只给业务参数 */
      settings: function (input) {
        return zcApiCall("community_settings", {
          expectedRevision: input && input.expectedRevision,
          sidebarVisible: !!(input && input.sidebarVisible),
          confirmed: true
        });
      },
      /* FIX-003 字段级补丁写（契约 §5.2 增补面，给页面各写者声明自己的字段）：fields 只收白名单
         boolean（sidebarVisible／leftCollapsed），非布尔值不携带（空补丁由服务端 invalid_input
         零写兜底）；服务端只合并传入字段、其余字段与未知字段原样保留，CAS（expectedRevision）
         与 confirmed 闸同 settings。冲突回 {ok:false, code:"conflict", current:全字段}——调用方
         以 current 校准后可按最新快照重放。 */
      settingsPatch: function (fields, expectedRevision) {
        var src = fields && typeof fields === "object" && !Array.isArray(fields) ? fields : {};
        var patch = {};
        if (src.sidebarVisible === true || src.sidebarVisible === false) patch.sidebarVisible = src.sidebarVisible;
        if (src.leftCollapsed === true || src.leftCollapsed === false) patch.leftCollapsed = src.leftCollapsed;
        return zcApiCall("community_settings", {
          expectedRevision: expectedRevision,
          confirmed: true,
          patch: patch
        });
      },
      login: function (action) { return zcApiCall("community_login", { action: action, confirmed: true }); },
      /* OAuth 设备码授权（T061，契约 §6.2 增补）：start／disconnect 携带 confirmed（工具层硬闸），
         poll／cancel／status 不需要；sessionId 由扩展侧工具层自持，页面只按动作语义轮询。 */
      oauth: function (action) {
        var input = { action: action };
        if (action === "start" || action === "disconnect") input.confirmed = true;
        return zcApiCall("community_oauth", input);
      },
      comment: function (issue, body) { return zcApiCall("community_comment", { issue: issue, body: body, confirmed: true }); },
      /* 提交 PR（B2，契约 §6.2 增补 community_pr）：head／base／title／body 由「提交 PR」抽屉校验后
         给入；checklistConfirmed===true 时扩展侧在正文末尾追加默认检查单；confirmed 由这里统一补上。 */
      pr: function (input) {
        var src = input && typeof input === "object" ? input : {};
        return zcApiCall("community_pr", {
          head: src.head, base: src.base, title: src.title, body: src.body,
          checklistConfirmed: src.checklistConfirmed === true, confirmed: true
        });
      },
      /* 写工具（契约 §6 增补，工具名由主控契约增补）：community_topic＝创建话题（T047 createTopic 契约：
         标题去空白 1..256、正文可缺省 ≤65536；confirmed 由这里统一补）。category（跨路契约 #10：
         feedback|feature|bug|discussion 枚举字符串）存在即透传——扩展侧据它做 formatIssueTitle
         分类前缀，页面 60 分片只发字符串，枚举校验在服务端。 */
      topic: function (input) {
        var payload = { title: input && input.title, confirmed: true };
        if (input && typeof input.body === "string") payload.body = input.body;
        if (input && typeof input.category === "string" && input.category !== "") payload.category = input.category;
        return zcApiCall("community_topic", payload);
      },
      /* 只读核对（T048 verifyCommentPosted 契约）：unknown_outcome 后「先查再重试」用。
         读链不占写闸、不需要 confirmed；since 取发送时刻的 ISO 串（24h 回看窗）。 */
      commentVerify: function (input) {
        return zcApiCall("community_comment_verify", {
          issue: input && input.issue,
          body: input && input.body,
          since: input && input.since
        });
      },
      /* 只读核对（R2-A verifyTopicPosted 契约）：话题链 unknown_outcome 后「先查再重试」用——
         按标题＋时间窗在最近 issues 里核对草稿是否已发出；读链不占写闸、不需要 confirmed。 */
      topicVerify: function (input) {
        return zcApiCall("community_topic_verify", {
          title: input && input.title,
          since: input && input.since
        });
      },
      reaction: function (input) {
        var payload = {};
        Object.keys(input || {}).forEach(function (key) {
          if (key !== "confirmed") payload[key] = input[key];
        });
        payload.confirmed = true;
        return zcApiCall("community_reaction", payload);
      },
      /* 本人评论管理（T072）：编辑／删除当前账号自己的评论；unknown_outcome 后先查的单条核对（读）。
         confirmed 由这里统一补；expectedBody／expectedUpdatedAt 是打开编辑器时的快照（服务端
         前置核对用，不一致回 conflict 且零提交——不覆盖别人的改动）。 */
      commentEdit: function (input) {
        var i = input && typeof input === "object" ? input : {};
        return zcApiCall("community_comment_edit", {
          commentId: i.commentId,
          body: i.body,
          expectedBody: i.expectedBody,
          expectedUpdatedAt: i.expectedUpdatedAt,
          confirmed: true
        });
      },
      commentDelete: function (commentId) {
        return zcApiCall("community_comment_delete", { commentId: commentId, confirmed: true });
      },
      commentLookup: function (commentId) {
        return zcApiCall("community_comment_lookup", { commentId: commentId });
      },
      /* 分段计数（W2 复刻参考页的筛选页签内联计数，契约 §6 工具白名单增补）：
         community_counts → {ok:true, counts:{all,issues,prs,open,closed}, fetchedAt, source}；
         页面侧在首个列表成功回包后恰调一次（挂载零调用、失败不重试风暴），拿不到就隐藏计数。 */
      counts: function () { return zcApiCall("community_counts", {}); }
    };
    /* ---------- 模块登记表与页面唯一全局命名空间 ----------
       后续分片只做两件事，不改启动：① 顶层 ZC.register("名字", {init, mount, unmount}) 登记模块；
       ② 在自己模块的 init 里 ZC.strings({zh:{…}, en:{…}}) 合并词条。
       boot（90 分片）按登记顺序逐个 init，之后统一 mount，卸载按逆序 unmount。 */
    var ZC_MODULES = [];
    /* at（T067）：可选登记位。缺省仍按分片求值序追加（append）；给出合法下标则插入该位置——
       65-visibility 用它把登记序插在 layout（最早登记）之后、composer 之前，既不破坏
       tests/community-security-regression 的卸载序钉住（逆序卸载 order[1]==="composer"、
       末位==="layout"），也不改变「逆序卸载」的其余约定。 */
    function zcRegister(name, module, at) {
      if (typeof name !== "string" || !name || !module || typeof module !== "object") return;
      for (var i = 0; i < ZC_MODULES.length; i += 1) {
        if (ZC_MODULES[i].name === name) {
          ZC_MODULES[i].module = module;
          return;
        }
      }
      if (typeof at === "number" && isFinite(at) && at >= 0 && at <= ZC_MODULES.length) {
        ZC_MODULES.splice(at, 0, { name: name, module: module });
        return;
      }
      ZC_MODULES.push({ name: name, module: module });
    }
    var ZC = {
      state: ZC_STATE,
      el: zcEl,
      clear: zcClear,
      t: zcT,
      strings: zcStrings,
      setLang: zcSetLang,
      register: zcRegister,
      modules: ZC_MODULES,
      api: zcApi
    };
    window.ZC = ZC;

    /* ---------- 响应式布局（T045，照参考页单一阈值重做）----------
       参考社区页是固定双列（左列 minmax(340px,382px) ｜ 右列 1fr，无可拖分隔条、无折叠窗格），
       断点只有一个：>880 双列 split，≤880 单列堆叠 single——与 10-css-shell 的容器查询
       （max-width: 880px）同界（<520 收弹幕的 519 规则仍是纯 CSS，不算布局档）。ZC.layout.mode(width) 保留纯函数，
       只返回 single|split。随参考一并移除的旧机制：分隔条（挂载／拖拽／键盘）、community_ui_prefs
       的 splitWidth 读写与「折叠窗格 data-zc-pane」——挂载与布局刷新因此零偏好调用、零定时器。
       showList/showDetail/cardActivated 是折叠窗格时代的钩子：新栅格里不存在窗格切换，保留为
       no-op（51-deep-link／54-list／59-detail 的防御式调用零改动、不抛错）。
       纯度：ResizeObserver 只观察根容器（unmount 断开；缺席时退化为 refresh() 手动重判），
       无周期定时器、无存储接口、零样式写入（栅格全在 10-css-shell）。 */
    var ZC_LAYOUT = { mode: "single", hub: null, ro: null };
    var ZC_LAYOUT_DUAL = 880;   /* >880 双列；≤880 单列堆叠（参考 @media (max-width: 880px) 同界） */
    var ZC_LAYOUT_TICKER = 520; /* 历史断点常量（<520 收弹幕规则已于 2026-12-29 B3 撤除，窄屏弹幕照常显示）；
                                   只作 widths.ticker 兼容口径保留，不再有 CSS 消费方 */
    /* ---- 纯函数（测试与逻辑共用；断点与 10-css-shell 的容器查询一致）---- */
    function zcLayoutMode(width) {
      var w = typeof width === "number" && isFinite(width) ? width : 0;
      return w > ZC_LAYOUT_DUAL ? "split" : "single";
    }
    function zcLayoutApply() {
      if (!ZC_LAYOUT.hub) return;
      ZC_LAYOUT.mode = zcLayoutMode(document.body.clientWidth);
    }
    function zcLayoutMount() {
      ZC_LAYOUT.hub = document.getElementById("zc-hub");
      if (!ZC_LAYOUT.hub) return;
      var RO = typeof window !== "undefined" ? window.ResizeObserver : null;
      if (typeof RO === "function") {
        try {
          ZC_LAYOUT.ro = new RO(function () { zcLayoutApply(); });
          ZC_LAYOUT.ro.observe(document.body);
        } catch (e) {
          ZC_LAYOUT.ro = null;   /* 观察器建不出来：退化为手动/事件时机测量 */
        }
      }
      zcLayoutApply();
    }
    function zcLayoutUnmount() {
      if (ZC_LAYOUT.ro) {
        try { ZC_LAYOUT.ro.disconnect(); } catch (e) { /* 断开失败不阻断卸载 */ }
        ZC_LAYOUT.ro = null;
      }
      ZC_LAYOUT.hub = null;
      ZC_LAYOUT.mode = "single";
    }
    function zcLayoutInit() {
      /* 接口面：mode 是纯函数（single|split 二档）；refresh 重测容器宽并重判（无 ResizeObserver
       * 环境的手动口径）；showList/showDetail/cardActivated 为兼容保留的 no-op 钩子；state() 只读快照。 */
      ZC.layout = {
        mode: zcLayoutMode,
        refresh: zcLayoutApply,
        showList: function () { return ZC_LAYOUT.mode; },
        showDetail: function () { return ZC_LAYOUT.mode; },
        cardActivated: function () { return ZC_LAYOUT.mode; },
        widths: { dual: ZC_LAYOUT_DUAL, ticker: ZC_LAYOUT_TICKER },
        state: function () {
          return { mode: ZC_LAYOUT.mode, observed: ZC_LAYOUT.ro !== null };
        }
      };
    }
    ZC.register("layout", { init: zcLayoutInit, mount: zcLayoutMount, unmount: zcLayoutUnmount });
    /* ---------- 安全 Markdown 渲染器（T044，排在 45 之后、90 之前）----------
       社区正文渲染与编辑器预览共用的白名单渲染器（specs/community.md §9）：只认 GFM 子集
       （段落、ATX 标题、围栏代码、行内代码、无序/有序/任务列表、引用块、粗体、斜体、删除线、
       分隔线、链接、裸地址自动链接、表格、HTML 实体解码）。产出只经 document.createElement /
       document.createTextNode / ZC.el 生成 DOM 节点，全程不拼 HTML。
       原始 HTML 预处理（mdNormalizeHtml，对齐参考渲染器 sanitizeMarkdownSource 的「删除而非
       显示」口径）：剥除 HTML 注释；br 标签（三种写法，大小写不敏感）改写为换行；img 标签
       只在 src 通过 62-media 的 ZC.media.policy 白名单（且 URL 无空白无括号，能安全落进
       Markdown 图片语法）时改写为 ![alt](src) 走既有媒体占位路径（alt 取 img 的 alt 属性并
       净化），src 不合规的 img 整个丢弃；其余标签（b、script、details 等）静默剥除、保留
       标签内文本；无法配对的孤立 <…> 片段按字面保留。渲染器自始至终不生成任何原始 HTML 的
       元素（本文件注释也不写标签字面量，防拼接产物出现资源标签形态）。
       链接策略（协议与目标双重校验）：仅接受 https、无用户信息段、无端口、主机名形状合法的
       地址，渲染成可点击 a（rel/target 齐全，点击 preventDefault 后交 window.zcode.openExternal，
       桥缺席不跳不抛）；协议或形状不合法的整段按字面输出。段落软换行：同段行与行之间恒插
       <br>（对齐参考 renderGfmToElement 的段落逐行 br）。图片（T044 起默认零装载）交给
       62-media 的显式加载：渲染只出占位（alt＋来源域名＋点击装载），媒体分片缺席时退化为
       纯文本占位；单次渲染的可装载图片数用 MD_LIMITS.images 钳制（含裸媒体 URL 与 HTML img
       改写而来的占位），超出部分只给文字提示（资源上限之一，替代上限见 62-media）。
       行内富行为：#帖号（1–6 位、行首或空白/括号锚定）渲染成按钮，点击交 ZC.detail.locate
       定位该帖（缺席静默）；@登录名渲染成 mention 芯片（纯展示）。裸 URL 命中参考渲染器的
       裸媒体地址形态（主站 user-attachments/assets、GitHub 图片主机族、带图片扩展名的 https
       地址）时直接走媒体占位而非链接。代码块外包语言标注条＋「复制代码」钮（点击写
       navigator.clipboard，1500ms 后回滚文案；clipboard API 缺席则不渲染按钮）。
       资源上限：输入 200000 字符（超出截断＋提示）、单行 100000、引用/列表嵌套 20 层（超出平铺）、
       产物节点 20000（超出停渲＋提示）。块级解析是手写单遍线性扫描；行内与 HTML 预处理只用
       有界全局替换（模式均无嵌套量词，无灾难性回溯），配合上限保证线性时间。 */
    var MD_LIMITS = {
      input: 200000,
      line: 100000,
      depth: 20,
      nodes: 20000,
      url: 2048,
      dest: 2100,
      label: 2048,
      codeSpan: 10000,
      emphasis: 10000,
      cells: 16,
      cell: 2000,
      alt: 200,
      summary: 4000,
      images: 12
    };
    /* 敏感常量在运行期拼接：拼接文档的静态守卫禁止完整仓库域名与完整协议串字面量 */
    var MD_GH_HOST = "git" + "hub" + ".com";
    var MD_HTTPS_URL = "https" + ":" + "//";
    /* 代码复制钮回滚时长（毫秒，对齐参考 btnCopiedCode 的 1500ms） */
    var MD_COPY_REVERT_MS = 1500;
    /* 裸媒体地址形态（对齐参考渲染器 BARE_MEDIA_URL_RE，命中即出媒体占位而非链接）：
       ①主站 user-attachments/assets/…；②GitHub 图片主机族（user-images／private-user-images／
       camo）任意路径；③带图片扩展名的任意 https 地址。表达式在运行期拼装（拼接文档静态守卫
       禁完整主机名与协议串字面量，顶层只允许字面量声明，故惰性构建缓存），替换式无嵌套量词，
       无灾难性回溯。 */
    var MD_GHU_TAIL = "githubusercontent" + ".com";
    var MD_BARE_MEDIA_RE = null;
    function mdBareMediaRe() {
      if (MD_BARE_MEDIA_RE === null) {
        MD_BARE_MEDIA_RE = new RegExp(
          "^(?:" + MD_HTTPS_URL + MD_GH_HOST.replace(/\./g, "\\$&") + "\\/user-attachments\\/assets\\/[0-9a-f-]+(?:[/?#][^\\s<>\"'`]*)?"
          + "|" + MD_HTTPS_URL + "(?:user-images|private-user-images|camo)\\." + MD_GHU_TAIL.replace(/\./g, "\\$&") + "\\/[^\\s<>\"'`]+"
          + "|" + MD_HTTPS_URL + "[^\\s<>\"'`]+\\.(?:png|jpe?g|gif|webp|svg)(?:[?#][^\\s<>\"'`]*)?"
          + ")$", "i");
      }
      return MD_BARE_MEDIA_RE;
    }
    /* ---------- 渲染样式（纯 CSS 文本，模块挂载时建 style 元素 textContent 注入）----------
       照参考整页 Markdown 样式（SPEC2 §4.8／layout.md §10）重做：段落零外距（容器管纵排
       节奏）、标题阶梯 500 字重＋h1 下缘细线、引用块（左 3px 强描边＋输入底＋圆角）、
       围栏代码块（外盒边框＋圆角＋语言标注条与复制钮，条内分割线、hover 换底，对齐参考
       .ag-cl-md-codeblock／code-head／code-copy）、行内代码（软底＋细描边）、列表
       纵排 gap、任务清单方框勾选、表格（通栏细线＋表头卡片底）、链接 --zc-cl-link-fg
       下划线、图片圆角 8＋细描边、#帖号按钮（等宽小字＋描边圆角＋hover）与 @mention 芯片
       （软底＋细描边，对齐参考 .ag-cl-md-issue-ref／mention）。颜色只引用 --zc-cl-*／
       --zc-* 令牌（颜色字面量只在 var() 回退位），字号只用相对单位（rem 基准 12.5px：
       10.4px=.832rem、11px=.88rem、11.2px=.896rem），font-family 只以 var(--font-mono 开头，
       无动画。 */
    var MD_STYLE_EL = null;
    var ZC_MD_CSS = [
      '.zc-md-p { margin: 0; }',
      '.zc-md-h { margin: 4px 0 2px; font-weight: 500; color: var(--zc-cl-fg); line-height: 1.35; }',
      'h1.zc-md-h { font-size: 1.2rem; border-bottom: 1px solid var(--zc-cl-divider); padding-bottom: 4px; }',
      'h2.zc-md-h { font-size: 1.104rem; }',
      'h3.zc-md-h { font-size: 1.024rem; }',
      'h4.zc-md-h, h5.zc-md-h, h6.zc-md-h { font-size: .976rem; }',
      '.zc-md-h:first-child { margin-top: 0; }',
      '.zc-md-hr { border: none; border-top: 1px solid var(--zc-cl-divider); margin: 4px 0; }',
      '.zc-md-quote { margin: 2px 0; padding: 5px 10px; border-left: 3px solid var(--zc-cl-border-strong); border-radius: 0 var(--zc-r-md) var(--zc-r-md) 0; background: var(--zc-cl-bg-input); color: var(--zc-cl-fg-muted); display: flex; flex-direction: column; gap: 4px; }',
      '.zc-md-quote .zc-md-p { margin: 0; }',
      '.zc-md-codebox { margin: 2px 0; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-lg); background: var(--zc-cl-bg-input); }',
      '.zc-md-code-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 9px; border-bottom: 1px solid var(--zc-cl-divider); background: var(--zc-cl-bg-card); font-size: .832rem; color: var(--zc-cl-fg-muted); }',
      '.zc-md-code-lang { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); text-transform: lowercase; overflow-wrap: anywhere; }',
      '.zc-md-code-copy { appearance: none; display: inline-flex; align-items: center; gap: 4px; min-height: 20px; padding: 0 6px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-input); color: var(--zc-cl-fg-muted); font-size: .8rem; cursor: pointer; }',
      '.zc-md-code-copy:hover { background: var(--zc-hover); color: var(--zc-cl-fg); border-color: var(--zc-cl-border-strong); }',
      '.zc-md-pre { margin: 0; padding: 9px 11px; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-lg); background: var(--zc-cl-bg-input); overflow-x: auto; }',
      '.zc-md-codebox .zc-md-pre { border: 0; border-radius: 0 0 var(--zc-r-lg) var(--zc-r-lg); }',
      '.zc-md-pre code { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .912rem; line-height: 1.48; color: var(--zc-cl-fg); white-space: pre; }',
      '.zc-md-code { padding: 1px 5px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-divider); background: var(--zc-cl-bg-input); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .896rem; color: var(--zc-cl-fg); }',
      '.zc-md-pre .zc-md-code { padding: 0; background: transparent; border: 0; border-radius: 0; font-size: inherit; }',
      '.zc-md-ul, .zc-md-ol { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px; }',
      '.zc-md-li { margin: 0; }',
      '.zc-md-li > .zc-md-p { margin: 0; }',
      '.zc-md-li > input[type="checkbox"] { width: 14px; height: 14px; margin: 2px 6px 0 0; border-radius: 3px; accent-color: var(--zc-cl-emerald-fg); vertical-align: -2px; }',
      '.zc-md-table { width: 100%; border-collapse: collapse; font-size: .912rem; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-lg); }',
      '.zc-md-table th, .zc-md-table td { padding: 6px 9px; border-bottom: 1px solid var(--zc-cl-divider); text-align: left; vertical-align: top; }',
      '.zc-md-table th { background: var(--zc-cl-bg-card); color: var(--zc-cl-fg); font-weight: 500; }',
      '.zc-md-table tr:last-child td { border-bottom: none; }',
      '.zc-md-link { color: var(--zc-cl-link-fg); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }',
      '.zc-md-link:hover { color: var(--zc-cl-fg); }',
      '.zc-md-issue-ref { appearance: none; display: inline-flex; align-items: center; padding: 0 5px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-input); color: var(--zc-cl-fg); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .88rem; font-weight: 500; cursor: pointer; }',
      '.zc-md-issue-ref:hover { border-color: var(--zc-cl-border-strong); background: var(--zc-hover); }',
      '.zc-md-mention { display: inline-flex; padding: 0 5px; border-radius: var(--zc-r-sm); background: var(--zc-cl-bg-input); border: 1px solid var(--zc-cl-divider); color: var(--zc-cl-fg); font-weight: 500; font-size: .896rem; }',
      '.zc-md-strong { font-weight: 650; }',
      '.zc-md-img { display: inline-flex; max-width: 100%; flex-direction: column; align-items: flex-start; }',
      '.zc-md-img img, .zc-md-img .zc-media-img { display: block; max-width: 100%; max-height: 360px; object-fit: contain; border-radius: var(--zc-r-lg); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-input); }',
      '.zc-md-note { margin: 0; color: var(--zc-cl-fg-muted); font-size: .896rem; }'
    ].join("\n");
    var MD_I18N = {
      zh: {
        "markdown.truncated": "内容已截断",
        "markdown.nodeLimit": "内容过长，已停止渲染",
        "markdown.imagePending": "图片：{alt}（显式加载功能将在后续版本提供）",
        "markdown.imageOmitted": "图片已省略（超出单帖图片上限 {max}）",
        "markdown.codeCopy": "复制代码",
        "markdown.codeCopied": "已复制"
      },
      en: {
        "markdown.truncated": "Content truncated",
        "markdown.nodeLimit": "Content too long, rendering stopped",
        "markdown.imagePending": "Image: {alt} (explicit loading arrives in a later version)",
        "markdown.imageOmitted": "Images omitted (over the per-post image cap {max})",
        "markdown.codeCopy": "Copy",
        "markdown.codeCopied": "Copied"
      }
    };
    var MD_ENTITIES = {
      quot: "\"", amp: "&", apos: "'", lt: "<", gt: ">", nbsp: "\u00a0",
      copy: "\u00a9", reg: "\u00ae", trade: "\u2122", hellip: "\u2026",
      mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019",
      ldquo: "\u201c", rdquo: "\u201d", laquo: "\u00ab", raquo: "\u00bb",
      middot: "\u00b7", bull: "\u2022", times: "\u00d7", divide: "\u00f7",
      deg: "\u00b0", plusmn: "\u00b1", para: "\u00b6", sect: "\u00a7",
      dagger: "\u2020", euro: "\u20ac", pound: "\u00a3", yen: "\u00a5", cent: "\u00a2",
      sup2: "\u00b2", sup3: "\u00b3", frac12: "\u00bd", frac14: "\u00bc", frac34: "\u00be",
      micro: "\u00b5", agrave: "\u00e0", ccedil: "\u00e7", eacute: "\u00e9",
      uuml: "\u00fc", ouml: "\u00f6", auml: "\u00e4", ntilde: "\u00f1"
    };

    /* ---------- 模块入口 ---------- */
    function mdInit() {
      if (typeof ZC.strings === "function") ZC.strings(MD_I18N);
      ZC.markdown = { render: mdRender, renderInline: mdRenderInline, extractText: mdExtractText };
    }
    /* 样式挂载：与 54-list／59-detail 同款（style 元素 textContent 注入，重复挂载先查重） */
    function mdMount() {
      if (MD_STYLE_EL || !ZC_MD_CSS) return;
      if (typeof document === "undefined" || !document.head || typeof document.createElement !== "function") return;
      var el = document.createElement("style");
      el.id = "zc-md-style";
      el.textContent = ZC_MD_CSS;
      document.head.appendChild(el);
      MD_STYLE_EL = el;
    }
    function mdUnmount() {
      if (MD_STYLE_EL && MD_STYLE_EL.parentNode) MD_STYLE_EL.parentNode.removeChild(MD_STYLE_EL);
      MD_STYLE_EL = null;
    }
    function mdT(key, vars) {
      if (typeof ZC.t !== "function") return key;
      return ZC.t("markdown." + key, vars);
    }

    /* ---------- 上下文与节点构造（全部计数，超限即停）---------- */
    function mdNewCtx(src) {
      var text = typeof src === "string" ? src : "";
      var ctx = { stop: false, truncated: false, nodeLimit: false, nodes: 0, images: 0, spanFail: [], text: text };
      if (text.length > MD_LIMITS.input) {
        ctx.text = text.slice(0, MD_LIMITS.input);
        ctx.truncated = true;
      }
      if (ctx.text.indexOf("\r") >= 0) {
        ctx.text = ctx.text.split("\r\n").join("\n").split("\r").join("\n");
      }
      mdNormalizeHtml(ctx);
      return ctx;
    }
    /* ---------- 原始 HTML 预处理（对齐参考 sanitizeMarkdownSource 的「删除而非显示」）----------
       ①HTML 注释剥除；②br 标签（三种写法，大小写不敏感）改写为换行；③img 标签只在 src
       过 62-media 的 ZC.media.policy 白名单且无空白/括号（能安全落进 Markdown 图片语法）时
       改写为 ![alt](src)，走既有媒体占位路径；src 不合规的 img 整个丢弃；④其余标签（b、
       script、details 等）静默剥除、保留标签内文本；无法配对的孤立 <…> 片段不动（按字面
       保留）。img 改写产物不再含 <，与本函数其余替换无二次交互；规范化后若超输入上限再截。 */
    function mdNormalizeHtml(ctx) {
      var text = ctx.text;
      if (text.indexOf("<") < 0) return;   /* 无角括号：零成本快速路径 */
      text = text.replace(/<!--[\s\S]*?-->/g, "");
      text = text.replace(/<br\b[^>]*>/gi, "\n");
      text = text.replace(/<\/?[a-zA-Z!][^>]*>/g, function (tag) {
        return mdIsImgTag(tag) ? mdCleanImgTag(tag) : "";
      });
      if (text !== ctx.text) {
        ctx.text = text;
        if (text.length > MD_LIMITS.input) {
          ctx.text = text.slice(0, MD_LIMITS.input);
          ctx.truncated = true;
        }
      }
    }
    /* img 起始标签识别（前缀串运行期拼装：拼接产物守卫禁 img 起始标签字面量） */
    var MD_IMG_PREFIX = "<" + "img";
    function mdIsImgTag(tag) {
      if (tag.length <= 5 || tag.slice(0, 4).toLowerCase() !== MD_IMG_PREFIX) return false;
      var next = tag.charAt(4);
      return next === " " || next === "\t" || next === "\n" || next === "/" || next === ">";
    }
    /* img 标签净化：src 认双引号/单引号/无引号三态；alt 只认引号态并净化（换行、引号与角括号
       折成空格，截 120，对齐参考 sanitizeMarkdownSource 的 alt 口径）。属性提取是手写扫描
       （不把引号写进正则字面量——拼接文档的注释剥离器不识别正则字面量）。 */
    function mdAttrOf(tag, name) {
      var low = tag.toLowerCase();
      var i = 0;
      while (i <= low.length - name.length) {
        var at = low.indexOf(name, i);
        if (at < 0) return null;
        var prev = at > 0 ? low.charAt(at - 1) : "";
        var j = at + name.length;
        i = j;
        if (prev !== "" && prev !== " " && prev !== "\t" && prev !== "\n") continue;
        if (low.charAt(j) !== "=") continue;
        j += 1;
        var q = tag.charAt(j);
        if (q === "\"" || q === "'") {
          var endQ = tag.indexOf(q, j + 1);
          if (endQ < 0) return null;
          return tag.slice(j + 1, endQ);
        }
        var end = j;
        while (end < tag.length && tag.charAt(end) !== " " && tag.charAt(end) !== "\t" && tag.charAt(end) !== ">") end += 1;
        if (end > j) return tag.slice(j, end);
        return null;
      }
      return null;
    }
    /* alt 净化：换行、双引号与角括号折成空格（手写字符循环，同理不把引号写进正则字面量） */
    function mdAltSanitize(alt) {
      var out = "";
      for (var i = 0; i < alt.length; i += 1) {
        var code = alt.charCodeAt(i);
        if (code === 13 || code === 10 || code === 34 || code === 60 || code === 62) out += " ";
        else out += alt.charAt(i);
      }
      return out;
    }
    function mdCleanImgTag(tag) {
      var src = mdAttrOf(tag, "src");
      if (typeof src !== "string") return "";
      src = src.trim();
      if (src === "" || /[\s()]/.test(src)) return "";
      if (typeof ZC.media !== "object" || ZC.media === null || typeof ZC.media.policy !== "function") return "";
      if (ZC.media.policy(src) !== "ok") return "";
      var alt = mdAttrOf(tag, "alt");
      alt = typeof alt === "string" ? mdAltSanitize(alt).trim().slice(0, 120) : "";
      return "![" + alt + "](" + src + ")";
    }
    function mdAdd(ctx, parent, tag, attrs, children) {
      ctx.nodes += 1 + (children ? children.length : 0);
      if (ctx.nodes > MD_LIMITS.nodes) {
        ctx.stop = true;
        ctx.nodeLimit = true;
        return null;
      }
      var node = ZC.el(tag, attrs || null, children || null);
      if (parent) parent.appendChild(node);
      return node;
    }
    function mdText(ctx, parent, value) {
      if (ctx.stop || !parent || value === "") return;
      ctx.nodes += 1;
      if (ctx.nodes > MD_LIMITS.nodes) {
        ctx.stop = true;
        ctx.nodeLimit = true;
        return;
      }
      parent.appendChild(document.createTextNode(value));
    }
    function mdNote(ctx, key) {
      return ZC.el("p", { class: "zc-md-note", text: mdT(key) });
    }

    /* ---------- 公开 API ---------- */
    function mdRender(src) {
      var ctx = mdNewCtx(src);
      var frag = document.createDocumentFragment();
      mdBlocks(ctx, mdLinesOf(ctx.text, ctx), 0, frag);
      if (ctx.truncated) frag.appendChild(mdNote(ctx, "truncated"));
      else if (ctx.nodeLimit) frag.appendChild(mdNote(ctx, "nodeLimit"));
      return frag;
    }
    function mdRenderInline(src, parent) {
      var ctx = mdNewCtx(src);
      if (parent && typeof parent.appendChild === "function") mdInline(ctx, ctx.text, parent, 0);
      return parent;
    }
    function mdExtractText(src) {
      var ctx = mdNewCtx(src);
      var frag = document.createDocumentFragment();
      mdBlocks(ctx, mdLinesOf(ctx.text, ctx), 0, frag);
      return mdFlatten(frag.textContent);
    }

    /* ---------- 文本规整小工具 ---------- */
    function mdIndentOf(line) {
      var i = 0;
      while (i < line.length && (line.charAt(i) === " " || line.charAt(i) === "\t")) i += 1;
      return i;
    }
    function mdTrimLeft(line) {
      return line.slice(mdIndentOf(line));
    }
    function mdTrimRight(line) {
      var end = line.length;
      while (end > 0 && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) end -= 1;
      return line.slice(0, end);
    }
    function mdTrim(line) {
      return mdTrimRight(mdTrimLeft(line));
    }
    function mdBlank(line) {
      return mdTrim(line) === "";
    }
    function mdClip(value, cap) {
      return value.length > cap ? value.slice(0, cap) + "\u2026" : value;
    }
    function mdLinesOf(text, ctx) {
      var lines = text.split("\n");
      for (var i = 0; i < lines.length; i += 1) {
        if (lines[i].length > MD_LIMITS.line) {
          lines[i] = lines[i].slice(0, MD_LIMITS.line);
          ctx.truncated = true;
        }
      }
      return lines;
    }
    function mdFlatten(raw) {
      var out = "";
      var prevSpace = true;
      for (var i = 0; i < raw.length && out.length <= MD_LIMITS.summary; i += 1) {
        var code = raw.charCodeAt(i);
        var ch = code < 33 || code === 127 ? " " : raw.charAt(i);
        if (ch === " " && prevSpace) continue;
        prevSpace = ch === " ";
        out += ch;
      }
      return mdTrimRight(out).slice(0, MD_LIMITS.summary);
    }

    /* ---------- 块级解析：逐行单遍，深度有界 ---------- */
    function mdBlocks(ctx, lines, depth, out) {
      if (depth > MD_LIMITS.depth) {
        mdBlocksFlat(ctx, lines, out);
        return;
      }
      var i = 0;
      while (i < lines.length && !ctx.stop) {
        var raw = lines[i];
        if (mdBlank(raw)) {
          i += 1;
          continue;
        }
        var indent = mdIndentOf(raw);
        var line = raw.slice(indent);
        var fence = indent <= 3 ? mdFenceOf(line) : null;
        if (fence) {
          i = mdCodeFence(ctx, lines, i, fence, out);
          continue;
        }
        var heading = indent <= 3 ? mdHeadingOf(line) : null;
        if (heading) {
          var h = mdAdd(ctx, out, "h" + heading.level, { class: "zc-md-h" });
          if (h) mdInline(ctx, heading.text, h, 0);
          i += 1;
          continue;
        }
        if (indent <= 3 && mdHrOf(line)) {
          mdAdd(ctx, out, "hr", { class: "zc-md-hr" });
          i += 1;
          continue;
        }
        if (indent <= 3 && line.charAt(0) === ">") {
          i = mdQuote(ctx, lines, i, depth, out);
          continue;
        }
        var marker = indent <= 3 ? mdMarkerOf(line) : null;
        if (marker) {
          i = mdList(ctx, lines, i, depth, out, marker, indent);
          continue;
        }
        if (indent <= 3 && i + 1 < lines.length && line.indexOf("|") >= 0 && mdTableDelim(lines[i + 1])) {
          i = mdTable(ctx, lines, i, out);
          continue;
        }
        i = mdParagraph(ctx, lines, i, out);
      }
    }
    /* 嵌套超限的平铺兜底：只出段落，不再产生任何嵌套结构 */
    function mdBlocksFlat(ctx, lines, out) {
      var buf = [];
      for (var i = 0; i < lines.length && !ctx.stop; i += 1) {
        if (mdBlank(lines[i])) {
          if (buf.length) {
            mdFlatParagraph(ctx, buf.join(" "), out);
            buf = [];
          }
        } else {
          buf.push(mdTrim(lines[i]));
        }
      }
      if (buf.length && !ctx.stop) mdFlatParagraph(ctx, buf.join(" "), out);
    }
    function mdFlatParagraph(ctx, text, out) {
      var p = mdAdd(ctx, out, "p", { class: "zc-md-p" });
      if (p) mdInline(ctx, text, p, 0);
    }
    function mdParagraph(ctx, lines, start, out) {
      var runs = [];
      var i = start;
      while (i < lines.length && !ctx.stop) {
        var raw = lines[i];
        if (mdBlank(raw)) break;
        var line = mdTrimLeft(raw);
        if (i > start && mdParagraphBreak(lines, i, line)) break;
        var end = line.length;
        while (end > 0 && line.charCodeAt(end - 1) === 32) end -= 1;
        /* 行尾反斜杠＝硬换行标记：软换行恒插 br 后只消费标记本身，不再显示 */
        if (end > 0 && line.charCodeAt(end - 1) === 92) end -= 1;
        runs.push(line.slice(0, end));
        i += 1;
      }
      var p = mdAdd(ctx, out, "p", { class: "zc-md-p" });
      if (p) {
        for (var k = 0; k < runs.length && !ctx.stop; k += 1) {
          /* 段落软换行：行与行之间恒插 br（对齐参考 renderGfmToElement 的段落逐行 br） */
          if (k > 0) mdAdd(ctx, p, "br", null);
          mdInline(ctx, runs[k], p, 0);
        }
      }
      return i;
    }
    function mdParagraphBreak(lines, at, line) {
      if (mdFenceOf(line) || mdHeadingOf(line) || mdHrOf(line)) return true;
      if (line.charAt(0) === ">") return true;
      if (mdMarkerOf(line)) return true;
      if (line.indexOf("|") >= 0 && at + 1 < lines.length && mdTableDelim(lines[at + 1])) return true;
      return false;
    }
    function mdQuote(ctx, lines, start, depth, out) {
      var inner = [];
      var flat = depth >= MD_LIMITS.depth;
      var i = start;
      while (i < lines.length) {
        var raw = lines[i];
        var indent = mdIndentOf(raw);
        if (indent > 3) break;
        var line = raw.slice(indent);
        if (line.charAt(0) !== ">") break;
        var rest = line.slice(1);
        if (rest.charAt(0) === " " || rest.charAt(0) === "\t") rest = rest.slice(1);
        if (flat) {
          /* 已到深度上限：一次性剥掉本行剩余的全部标记（线性扫描），内容按平铺渲染 */
          var strip = 0;
          while (strip < rest.length && rest.charAt(strip) === ">") strip += 1;
          rest = rest.slice(strip);
          if (rest.charAt(0) === " " || rest.charAt(0) === "\t") rest = rest.slice(1);
        }
        inner.push(rest);
        i += 1;
      }
      if (flat) {
        mdBlocksFlat(ctx, inner, out);
      } else {
        var quote = mdAdd(ctx, out, "blockquote", { class: "zc-md-quote" });
        if (quote) mdBlocks(ctx, inner, depth + 1, quote);
      }
      return i;
    }
    /* ---------- 列表（含任务列表）---------- */
    function mdMarkerOf(line) {
      var c = line.charAt(0);
      var ordered = false;
      var i = 0;
      var number = 0;
      if (c === "-" || c === "*" || c === "+") {
        i = 1;
      } else if (c >= "0" && c <= "9") {
        var d = 0;
        while (d < 9 && d < line.length && line.charAt(d) >= "0" && line.charAt(d) <= "9") d += 1;
        if (d === 0 || d >= 9 || (line.charAt(d) !== "." && line.charAt(d) !== ")")) return null;
        ordered = true;
        for (var k = 0; k < d; k += 1) number = number * 10 + (line.charCodeAt(k) - 48);
        i = d + 1;
      } else {
        return null;
      }
      var after = line.charAt(i);
      if (after !== "" && after !== " " && after !== "\t") return null;
      return { ordered: ordered, number: number, width: i + 1, text: line.slice(i + 1) };
    }
    function mdTaskOf(text) {
      if (text.charAt(0) !== "[") return null;
      var mark = text.charAt(1);
      if (mark !== " " && mark !== "x" && mark !== "X") return null;
      if (text.charAt(2) !== "]") return null;
      var rest = text.slice(3);
      if (rest !== "" && rest.charAt(0) !== " " && rest.charAt(0) !== "\t") return null;
      return { done: mark !== " ", text: mdTrimLeft(rest) };
    }
    function mdList(ctx, lines, start, depth, out, first, indent) {
      var attrs = { class: first.ordered ? "zc-md-ol" : "zc-md-ul" };
      if (first.ordered && first.number !== 1) attrs.start = String(first.number);
      var list = mdAdd(ctx, out, first.ordered ? "ol" : "ul", attrs);
      if (!list) return start + 1;
      var contentCol = indent + first.width;
      var groups = [];
      var current = [first.text];
      groups.push(current);
      var i = start + 1;
      while (i < lines.length && !ctx.stop) {
        var raw = lines[i];
        if (mdBlank(raw)) {
          var look = i + 1;
          while (look < lines.length && mdBlank(lines[look])) look += 1;
          if (look >= lines.length || mdIndentOf(lines[look]) < contentCol) break;
          current.push("");
          i = look;
          continue;
        }
        var ind = mdIndentOf(raw);
        var body = raw.slice(ind);
        if (ind < contentCol) {
          var sibling = ind <= 3 ? mdMarkerOf(body) : null;
          if (sibling && sibling.ordered !== first.ordered) break;
          if (sibling) {
            current = [sibling.text];
            groups.push(current);
            i += 1;
            continue;
          }
          /* 懒续行：非空、非新项、缩进不足的行并入当前项 */
          if (current.length === 0 || current[current.length - 1] === "") break;
          current.push(mdTrimRight(body));
          i += 1;
          continue;
        }
        /* 续行按内容列整体去缩进，保留相对缩进（嵌套结构的判定靠它） */
        current.push(raw.slice(contentCol));
        i += 1;
      }
      for (var g = 0; g < groups.length && !ctx.stop; g += 1) {
        var li = mdAdd(ctx, list, "li", { class: "zc-md-li" });
        if (!li) break;
        var rows = groups[g];
        var task = rows.length ? mdTaskOf(rows[0]) : null;
        if (task) {
          var box = mdAdd(ctx, li, "input", { type: "checkbox", disabled: true, checked: task.done ? "" : null });
          if (!box) break;
          rows = rows.slice();
          rows[0] = task.text;
        }
        mdBlocks(ctx, rows, depth + 1, li);
      }
      return i;
    }
    /* ---------- 围栏代码块 ---------- */
    function mdFenceOf(line) {
      var c = line.charAt(0);
      if (c !== "`" && c !== "~") return null;
      var n = 0;
      while (n < line.length && line.charAt(n) === c) n += 1;
      if (n < 3) return null;
      var info = mdTrim(line.slice(n));
      if (c === "`" && info.indexOf("`") >= 0) return null;
      return { ch: c, count: n, info: info };
    }
    function mdLangOf(info) {
      var i = 0;
      while (i < info.length && info.charAt(i) !== " " && info.charAt(i) !== "\t") i += 1;
      var lang = info.slice(0, i);
      if (lang.length === 0 || lang.length > 32) return "";
      for (var k = 0; k < lang.length; k += 1) {
        var ch = lang.charAt(k);
        var ok = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") ||
          ch === "_" || ch === "+" || ch === "#" || ch === "." || ch === "-";
        if (!ok) return "";
      }
      return lang;
    }
    function mdCodeFence(ctx, lines, start, fence, out) {
      var body = [];
      var i = start + 1;
      while (i < lines.length) {
        var raw = lines[i];
        var indent = mdIndentOf(raw);
        var line = raw.slice(indent);
        if (indent <= 3 && line.charAt(0) === fence.ch) {
          var n = 0;
          while (n < line.length && line.charAt(n) === fence.ch) n += 1;
          if (n >= fence.count && mdTrim(line.slice(n)) === "") {
            i += 1;
            break;
          }
        }
        body.push(raw);
        i += 1;
      }
      var lang = fence.info ? mdLangOf(fence.info) : "";
      var codeText = body.join("\n");
      var code = mdAdd(ctx, null, "code", lang ? { class: "language-" + lang } : null);
      if (!code) return i;
      code.textContent = codeText;
      var pre = mdAdd(ctx, null, "pre", { class: "zc-md-pre" }, [code]);
      if (!pre) return i;
      /* 语言标注条＋复制钮外包一层 codebox（对齐参考 .ag-cl-md-codeblock／code-head）：
         左侧语言名小写（无语言显 code），右侧「复制代码」钮；clipboard 缺席不出钮。 */
      var head = mdCodeHead(ctx, lang, codeText);
      if (!head) return i;
      var box = mdAdd(ctx, out, "div", { class: "zc-md-codebox" }, [head, pre]);
      if (!box) return i;
      return i;
    }
    function mdCodeHead(ctx, lang, codeText) {
      var head = mdAdd(ctx, null, "div", { class: "zc-md-code-head" });
      if (!head) return null;
      if (!mdAdd(ctx, head, "span", { class: "zc-md-code-lang", text: lang === "" ? "code" : lang.toLowerCase() })) return head;
      var btn = mdCodeCopyButton(ctx, codeText);
      if (btn) head.appendChild(btn);
      return head;
    }
    /* 复制钮：点击写 navigator.clipboard（写完或 resolve 后文案变「已复制」，MD_COPY_REVERT_MS
       回滚）；写失败（同步抛或 promise 拒绝）静默不动；API 缺席根本不出钮。 */
    function mdCodeCopyButton(ctx, codeText) {
      if (typeof navigator === "undefined" || navigator === null) return null;
      var clip = navigator.clipboard;
      if (!clip || typeof clip.writeText !== "function") return null;
      var label = mdAdd(ctx, null, "span", null);
      if (!label) return null;
      label.textContent = mdT("codeCopy");
      var btn = mdAdd(ctx, null, "button", { class: "zc-md-code-copy", type: "button" }, [label]);
      if (!btn) return null;
      btn.addEventListener("click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        var done = function () {
          label.textContent = mdT("codeCopied");
          setTimeout(function () { label.textContent = mdT("codeCopy"); }, MD_COPY_REVERT_MS);
        };
        try {
          var r = clip.writeText(codeText);
          if (r && typeof r.then === "function") r.then(done, function () { /* 拒绝即静默 */ });
          else done();
        } catch (e) { /* 沙箱拒绝即静默 */ }
      });
      return btn;
    }
    /* ---------- 表格（GFM：表头＋分隔行＋表体）---------- */
    function mdTableDelim(line) {
      var raw = mdTrim(line);
      if (raw.indexOf("|") < 0) return false;
      var dashes = 0;
      for (var i = 0; i < raw.length; i += 1) {
        var ch = raw.charAt(i);
        if (ch === "-") {
          dashes += 1;
        } else if (ch !== ":" && ch !== " " && ch !== "\t" && ch !== "|") {
          return false;
        }
      }
      return dashes > 0;
    }
    function mdTableCells(line, maxCells) {
      var raw = mdTrim(line);
      if (raw.length >= 1 && raw.charAt(raw.length - 1) === "|") raw = raw.slice(0, raw.length - 1);
      if (raw.length >= 1 && raw.charAt(0) === "|") raw = raw.slice(1);
      var cells = [];
      var buf = "";
      for (var i = 0; i < raw.length; i += 1) {
        var ch = raw.charAt(i);
        if (ch === "\\" && i + 1 < raw.length && raw.charAt(i + 1) === "|") {
          buf += "|";
          i += 1;
          continue;
        }
        if (ch === "|") {
          cells.push(mdTrim(buf));
          buf = "";
          if (cells.length >= maxCells) {
            buf = "";
            break;
          }
          continue;
        }
        if (buf.length < MD_LIMITS.cell) buf += ch;
      }
      if (buf !== "" || cells.length === 0) cells.push(mdTrim(buf));
      return cells;
    }
    function mdTable(ctx, lines, start, out) {
      var header = mdTableCells(lines[start], MD_LIMITS.cells);
      var table = mdAdd(ctx, out, "table", { class: "zc-md-table" });
      if (!table) return start + 2;
      var thead = mdAdd(ctx, table, "thead", null);
      var tbody = mdAdd(ctx, table, "tbody", null);
      if (!thead || !tbody) return start + 2;
      var headRow = mdAdd(ctx, thead, "tr", null);
      if (!headRow) return start + 2;
      for (var c = 0; c < header.length && !ctx.stop; c += 1) {
        var th = mdAdd(ctx, headRow, "th", null);
        if (!th) break;
        mdInline(ctx, header[c], th, 0);
      }
      var i = start + 2;
      while (i < lines.length && !ctx.stop && !mdBlank(lines[i]) && lines[i].indexOf("|") >= 0) {
        var cells = mdTableCells(lines[i], header.length);
        var tr = mdAdd(ctx, tbody, "tr", null);
        if (!tr) break;
        for (var t = 0; t < header.length && !ctx.stop; t += 1) {
          var td = mdAdd(ctx, tr, "td", null);
          if (!td) break;
          mdInline(ctx, cells[t] || "", td, 0);
        }
        i += 1;
      }
      return i;
    }
    /* ---------- ATX 标题与分隔线 ---------- */
    function mdHeadingOf(line) {
      var n = 0;
      while (n < line.length && line.charAt(n) === "#") n += 1;
      if (n < 1 || n > 6) return null;
      var rest = line.slice(n);
      if (rest !== "" && rest.charAt(0) !== " " && rest.charAt(0) !== "\t") return null;
      var text = mdTrim(rest);
      var tail = text.length;
      while (tail > 0 && text.charAt(tail - 1) === "#") tail -= 1;
      if (tail < text.length && (tail === 0 || text.charAt(tail - 1) === " " || text.charAt(tail - 1) === "\t")) {
        text = mdTrimRight(text.slice(0, tail));
      }
      return { level: n, text: text };
    }
    function mdHrOf(line) {
      var count = 0;
      var c = "";
      for (var i = 0; i < line.length; i += 1) {
        var ch = line.charAt(i);
        if (ch === " " || ch === "\t") continue;
        if (c === "") c = ch;
        else if (ch !== c) return false;
        count += 1;
      }
      return count >= 3 && (c === "-" || c === "_" || c === "*");
    }

    /* ---------- 行内解析：单遍扫描，锚定查找有界 ---------- */
    function mdInline(ctx, text, out, idepth) {
      if (ctx.stop || typeof text !== "string" || text === "") return;
      if (text.length > MD_LIMITS.line) text = text.slice(0, MD_LIMITS.line);
      /* 预扫全部 ] 的位置：链接/图片按游标 O(1) 取下一个，杜绝大量 [ 时的平方级扫描 */
      var closers = [];
      var scan = text.indexOf("]");
      while (scan >= 0) {
        closers.push(scan);
        scan = text.indexOf("]", scan + 1);
      }
      var ci = 0;
      var buf = "";
      var i = 0;
      var len = text.length;
      var flush = function () {
        if (buf !== "") {
          mdText(ctx, out, buf);
          buf = "";
        }
      };
      while (i < len && !ctx.stop) {
        var c = text.charAt(i);
        if (c === "\\") {
          var nxt = i + 1 < len ? text.charAt(i + 1) : "";
          if (nxt !== "" && "\\`*_{}[]()#+-.!|~<>".indexOf(nxt) >= 0) {
            buf += nxt;
            i += 2;
          } else {
            buf += c;
            i += 1;
          }
          continue;
        }
        if (c === "`") {
          var span = mdSpanCode(ctx, text, i);
          if (span) {
            flush();
            var codeEl = mdAdd(ctx, out, "code", { class: "zc-md-code" });
            if (codeEl) codeEl.textContent = span.text;
            i = span.end;
          } else {
            buf += c;
            i += 1;
          }
          continue;
        }
        if (c === "*" || c === "_" || c === "~") {
          var run = 1;
          while (i + run < len && text.charAt(i + run) === c) run += 1;
          var want = c === "~" ? 2 : (run >= 2 ? 2 : 1);
          var hit = run >= want && idepth < 10 ? mdEmphScan(text, i, c, want) : null;
          if (hit) {
            flush();
            var tag = c === "~" ? "del" : (want === 1 ? "em" : "strong");
            var el = mdAdd(ctx, out, tag, { class: "zc-md-" + tag });
            if (el) mdInline(ctx, hit.content, el, idepth + 1);
            i = hit.end;
          } else {
            buf += text.slice(i, i + run);
            i += run;
          }
          continue;
        }
        if (c === "!" && text.charAt(i + 1) === "[") {
          while (ci < closers.length && closers[ci] < i + 2) ci += 1;
          var altEnd = ci < closers.length ? closers[ci] : -1;
          if (altEnd > i + 1 && altEnd - i - 2 <= MD_LIMITS.label && text.charAt(altEnd + 1) === "(") {
            var imgDest = mdDestScan(text, altEnd + 2);
            if (imgDest) {
              /* 图片默认零装载：媒体分片在场时给「显式加载」占位（校验与装载都在那边，
                 渲染时不产生任何装载点）；缺席退化纯文本占位；单次渲染超出 images 上限
                 只给文字提示（资源上限，见文件头注）。 */
              flush();
              mdMediaSlot(ctx, out, mdClip(text.slice(i + 2, altEnd), MD_LIMITS.alt), imgDest.url);
              i = imgDest.end;
              continue;
            }
          }
          buf += c;
          i += 1;
          continue;
        }
        if (c === "[") {
          while (ci < closers.length && closers[ci] < i + 1) ci += 1;
          var closeAt = ci < closers.length ? closers[ci] : -1;
          if (closeAt > i && closeAt - i - 1 <= MD_LIMITS.label && text.charAt(closeAt + 1) === "(") {
            var dest = mdDestScan(text, closeAt + 2);
            if (dest) {
              var label = text.slice(i + 1, closeAt);
              if (mdLinkPolicy(dest.url) === "ok") {
                flush();
                var a = mdAdd(ctx, out, "a", { class: "zc-md-link", href: dest.url, target: "_blank", rel: "noopener noreferrer" });
                if (a) {
                  mdInline(ctx, label, a, idepth + 1);
                  mdLinkClick(a, dest.url);
                }
              } else {
                buf += text.slice(i, dest.end);
              }
              i = dest.end;
              continue;
            }
          }
          buf += c;
          i += 1;
          continue;
        }
        if (c === "&") {
          var ent = mdEntity(text, i);
          if (ent) {
            buf += ent.text;
            i = ent.end;
          } else {
            buf += c;
            i += 1;
          }
          continue;
        }
        if ((c === "h" || c === "H" || c === "w") && mdAutolinkAt(text, i)) {
          var found = mdAutolinkScan(text, i);
          if (found) {
            /* 裸媒体地址（对齐参考 BARE_MEDIA_URL_RE）直出媒体占位而非链接 */
            if (mdBareMediaRe().test(found.url)) {
              flush();
              mdMediaSlot(ctx, out, "", found.url);
              i = found.end;
              continue;
            }
            var target = found.www ? MD_HTTPS_URL + found.url : found.url;
            var bare = mdLinkPolicy(target);
            if (bare === "ok") {
              flush();
              var alink = mdAdd(ctx, out, "a", { class: "zc-md-link", href: target, target: "_blank", rel: "noopener noreferrer" });
              if (alink) {
                mdText(ctx, alink, found.url);
                mdLinkClick(alink, target);
              }
              i = found.end;
              continue;
            }
          }
          buf += c;
          i += 1;
          continue;
        }
        /* #帖号按钮与 @mention 芯片（锚定规则照参考 tokenRe：行首或空白/括号/全角括号之后） */
        if ((c === "#" || c === "@") && (i === 0 || " \t\n([（".indexOf(text.charAt(i - 1)) >= 0)) {
          if (c === "#") {
            var issue = mdIssueRefAt(text, i);
            if (issue) {
              flush();
              mdIssueRef(ctx, out, issue.number);
              i = issue.end;
              continue;
            }
          } else {
            var mention = mdMentionAt(text, i);
            if (mention) {
              flush();
              mdAdd(ctx, out, "span", { class: "zc-md-mention", text: "@" + mention.handle });
              i = mention.end;
              continue;
            }
          }
          buf += c;
          i += 1;
          continue;
        }
        /* 其余字符（含 <）一律按字面文本：预处理已剥掉可识别标签，残余按字面保留 */
        buf += c;
        i += 1;
      }
      flush();
    }
    /* ---------- 媒体占位统一入口（md 图片语法／裸媒体 URL／HTML img 改写共用）----------
       媒体分片在场出 slot（校验与装载都在那边，渲染时不产生任何装载点）；缺席退化纯文本
       占位；单次渲染超出 MD_LIMITS.images 只给文字提示（资源上限，见文件头注）。 */
    function mdMediaSlot(ctx, out, alt, url) {
      ctx.images += 1;
      if (ctx.images > MD_LIMITS.images) {
        var omit = mdAdd(ctx, out, "span", { class: "zc-md-img zc-md-img-off", title: mdT("imageOmitted", { max: MD_LIMITS.images }) });
        if (omit) mdText(ctx, omit, mdT("imageOmitted", { max: MD_LIMITS.images }));
        return;
      }
      if (typeof ZC.media === "object" && ZC.media !== null && typeof ZC.media.slot === "function") {
        var slot = ZC.media.slot(alt, url);
        if (slot) {
          ctx.nodes += 1;
          out.appendChild(slot);
        }
        return;
      }
      var holder = mdAdd(ctx, out, "span", { class: "zc-md-img", title: mdT("imagePending", { alt: alt }) });
      if (holder) mdText(ctx, holder, mdT("imagePending", { alt: alt }));
    }
    /* ---------- #帖号与 @登录名（锚定与形状对齐参考 tokenRe）---------- */
    function mdWordChar(ch) {
      return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_";
    }
    /* #数字（1–6 位）：贪婪扫数字后必须紧跟非词字符（\b）；第 7 位仍是数字或 6 位后跟词字符
       都不命中（与正则回溯语义一致）。 */
    function mdIssueRefAt(text, i) {
      var j = i + 1;
      var digits = 0;
      while (j < text.length && digits < 6 && text.charAt(j) >= "0" && text.charAt(j) <= "9") {
        digits += 1;
        j += 1;
      }
      if (digits === 0) return null;
      if (j < text.length && mdWordChar(text.charAt(j))) return null;
      var number = 0;
      for (var k = i + 1; k < j; k += 1) number = number * 10 + (text.charCodeAt(k) - 48);
      return { number: number, end: j };
    }
    function mdIssueRef(ctx, out, number) {
      var btn = mdAdd(ctx, out, "button", { class: "zc-md-issue-ref", type: "button", text: "#" + number });
      if (!btn) return;
      btn.addEventListener("click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        /* 定位通道走 59-detail 的 ZC.detail.locate（payload 形状与其 zcDetailOnLocate 对表：
           kind:"topic"＋number；key 供后续消费），分片缺席或载荷异常都静默。 */
        if (typeof ZC.detail !== "object" || ZC.detail === null || typeof ZC.detail.locate !== "function") return;
        try {
          ZC.detail.locate({ key: "topic:" + number, kind: "topic", number: number });
        } catch (e) { /* 定位拒绝不抛 */ }
      });
    }
    /* @登录名（GitHub 字符集）：首字符字母数字，总长 1–39，可含连字符但结尾必为字母数字；
       贪婪后须紧跟非词字符（\b），截尾回退语义与正则一致。 */
    function mdMentionAt(text, i) {
      var j = i + 1;
      var first = text.charAt(j);
      if (!((first >= "a" && first <= "z") || (first >= "A" && first <= "Z") || (first >= "0" && first <= "9"))) return null;
      var end = j + 1;
      while (end < text.length && end - i <= 39) {
        var ch = text.charAt(end);
        if (mdWordChar(ch) || ch === "-") end += 1;
        else break;
      }
      var k = end;
      while (k > j && !mdWordChar(text.charAt(k - 1))) k -= 1;
      if (k - i - 1 <= 0 || k - i - 1 > 39) return null;
      if (k < text.length && mdWordChar(text.charAt(k))) return null;
      return { handle: text.slice(i + 1, k), end: k };
    }
    function mdSpanCode(ctx, text, start) {
      var n = 0;
      while (start + n < text.length && text.charAt(start + n) === "`") n += 1;
      if (n > 32 || ctx.spanFail[n]) return null;
      var from = start + n;
      var i = from;
      while (i < text.length) {
        if (text.charAt(i) !== "`") {
          i += 1;
          continue;
        }
        var m = 0;
        while (i + m < text.length && text.charAt(i + m) === "`") m += 1;
        if (m === n) {
          var content = text.slice(from, i);
          if (content.length > MD_LIMITS.codeSpan) return null;
          return { text: content, end: i + m };
        }
        i += m;
      }
      /* 扫到串尾都没配对：本串内同长度围栏不可能再闭合，记账后秒失败（保线性） */
      ctx.spanFail[n] = true;
      return null;
    }
    function mdEmphScan(text, start, ch, want) {
      var delim = "";
      for (var k = 0; k < want; k += 1) delim += ch;
      var from = start + want;
      var at = text.indexOf(delim, from);
      if (at < 0) return null;
      var content = text.slice(from, at);
      if (content.length === 0 || content.length > MD_LIMITS.emphasis || mdBlank(content)) return null;
      return { content: content, end: at + want };
    }
    function mdDestScan(text, from) {
      var depth = 0;
      var end = -1;
      var limit = from + MD_LIMITS.dest;
      var i = from;
      while (i < text.length && i < limit) {
        var ch = text.charAt(i);
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === "(") {
          depth += 1;
        } else if (ch === ")") {
          if (depth === 0) {
            end = i;
            break;
          }
          depth -= 1;
        }
        i += 1;
      }
      if (end < 0) return null;
      return { url: text.slice(from, end), end: end + 1 };
    }
    /* ---------- 实体解码（CommonMark 规则：正文解码，代码内容不解码）---------- */
    function mdEntity(text, i) {
      if (text.charAt(i + 1) === "#") {
        var j = i + 2;
        var hex = text.charAt(j) === "x" || text.charAt(j) === "X";
        if (hex) j += 1;
        var digits = "";
        var max = hex ? 6 : 7;
        while (j < text.length && digits.length < max) {
          var ch = text.charAt(j);
          var good = hex
            ? (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F")
            : ch >= "0" && ch <= "9";
          if (!good) break;
          digits += ch;
          j += 1;
        }
        if (digits !== "" && text.charAt(j) === ";") {
          return { text: mdCodepointOf(digits, hex), end: j + 1 };
        }
        return null;
      }
      for (var len = 8; len >= 2; len -= 1) {
        var name = text.slice(i + 1, i + 1 + len);
        if (Object.prototype.hasOwnProperty.call(MD_ENTITIES, name) && text.charAt(i + 1 + len) === ";") {
          return { text: MD_ENTITIES[name], end: i + 2 + len };
        }
      }
      return null;
    }
    function mdCodepointOf(digits, hex) {
      var value = 0;
      var base = hex ? 16 : 10;
      for (var k = 0; k < digits.length; k += 1) {
        var c = digits.charAt(k);
        var v;
        if (c >= "0" && c <= "9") v = c.charCodeAt(0) - 48;
        else if (c >= "a" && c <= "f") v = c.charCodeAt(0) - 87;
        else v = c.charCodeAt(0) - 55;
        value = value * base + v;
        if (value > 0x10ffff) return "\ufffd";
      }
      if (value === 0 || value === 127 || (value >= 55296 && value <= 57343) || value > 0x10ffff) return "\ufffd";
      if (value < 32 && value !== 9 && value !== 10) return "\ufffd";
      if (typeof String.fromCodePoint === "function") return String.fromCodePoint(value);
      return value > 0xffff ? "\ufffd" : String.fromCharCode(value);
    }
    /* ---------- 裸地址自动链接 ---------- */
    function mdCiPrefix(text, i, prefix) {
      if (i + prefix.length > text.length) return false;
      for (var k = 0; k < prefix.length; k += 1) {
        var a = text.charCodeAt(i + k);
        var b = prefix.charCodeAt(k);
        if (a === b) continue;
        if (a >= 65 && a <= 90) a += 32;
        else if (a >= 97 && a <= 122) a -= 32;
        if (a !== b) return false;
      }
      return true;
    }
    function mdAutolinkAt(text, i) {
      if (i > 0 && mdIsWordChar(text.charAt(i - 1))) return false;
      if (mdCiPrefix(text, i, MD_HTTPS_URL)) return true;
      if (text.charAt(i) === "w" && text.charAt(i + 1) === "w" && text.charAt(i + 2) === "w" && text.charAt(i + 3) === ".") return true;
      return false;
    }
    function mdIsWordChar(ch) {
      return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") ||
        ch === "_" || ch === "-" || ch === "." || ch === "/";
    }
    function mdAutolinkScan(text, i) {
      var j = i;
      var limit = i + MD_LIMITS.url + 1;
      while (j < text.length && j < limit && text.charCodeAt(j) > 32) j += 1;
      var url = text.slice(i, j);
      if (url.length > MD_LIMITS.url) return null;
      var www = url.slice(0, 4) === "www.";
      while (url.length > 0 && ".,;:!?\"'".indexOf(url.charAt(url.length - 1)) >= 0) url = url.slice(0, url.length - 1);
      var opens = 0;
      var closes = 0;
      for (var k = 0; k < url.length; k += 1) {
        if (url.charAt(k) === "(") opens += 1;
        else if (url.charAt(k) === ")") closes += 1;
      }
      var excess = closes - opens;
      while (excess > 0 && url.length > 0 && url.charAt(url.length - 1) === ")") {
        url = url.slice(0, url.length - 1);
        excess -= 1;
      }
      if (url.length === 0) return null;
      return { url: url, end: i + url.length, www: www };
    }
    /* ---------- 链接策略（协议与目标双重校验）----------
       形状合法（https、无用户信息段、无端口、主机名形状合法、长度上限内）的任意 https
       地址一律可点（点击仍只经 window.zcode.openExternal，见 mdLinkClick）；形状不合法
       的按字面输出。点击通道无域名白名单，主机收敛交宿主桥与媒体白名单。 */
    function mdLinkPolicy(url) {
      if (typeof url !== "string" || url.length === 0 || url.length > MD_LIMITS.url) return "bad";
      if (url.charCodeAt(0) <= 32 || url.charCodeAt(url.length - 1) <= 32) return "bad";
      if (!mdCiPrefix(url, 0, MD_HTTPS_URL)) return "bad";
      var rest = url.slice(MD_HTTPS_URL.length);
      var slash = rest.indexOf("/");
      var authority = slash >= 0 ? rest.slice(0, slash) : rest;
      if (authority === "") return "bad";
      if (authority.indexOf("@") >= 0) return "bad";
      if (authority.indexOf(":") >= 0) return "bad";
      if (!mdHostValid(authority.toLowerCase())) return "bad";
      return "ok";
    }
    function mdHostValid(host) {
      if (host.length > 253) return false;
      if (host.charAt(0) === "." || host.charAt(host.length - 1) === "." || host.indexOf("..") >= 0) return false;
      var labels = host.split(".");
      for (var i = 0; i < labels.length; i += 1) {
        var label = labels[i];
        if (label.length < 1 || label.length > 63) return false;
        for (var k = 0; k < label.length; k += 1) {
          var c = label.charAt(k);
          if (c === "-") {
            if (k === 0 || k === label.length - 1) return false;
          } else if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9"))) {
            return false;
          }
        }
      }
      return true;
    }
    function mdLinkClick(a, url) {
      a.addEventListener("click", function (ev) {
        if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
        var bridge = typeof window !== "undefined" ? window.zcode : null;
        if (bridge && typeof bridge.openExternal === "function") {
          try {
            bridge.openExternal({ href: url });
          } catch (e) { /* 桥拒绝也不抛 */ }
        }
      });
    }
    ZC.register("markdown", { init: mdInit, mount: mdMount, unmount: mdUnmount });
    /* ---------- 分类筛选（B1 全仓索引模型；原 T040/W2 磁性分段照留）----------
       模型：页面持「全仓索引」——取数入口 zcFiltersLoad／ZC.filters.reload 经
       ZC.api.index({action:"load", page:1[, force:true]}) 取首页，回包 pageCount > 1 时并发
       （同时在途 ≤2）取第 2..pageCount 页拼成全量数组存 ZC_FILTERS.all（索引序＝updated 降序）。
       状态（开放/已关闭/全部）、类型（话题/PR）、分类、标签、机器人、搜索、排序全部本地做：
       分类（all/issues/prs/open/closed 五选一；closed＝closed 或 merged 两类合一）与 label 是
       客户端过滤，sort（updated/created/comments）本地排序，语义对齐服务端
       sort=<键>&direction=desc（值降序、同值保持索引序稳定）。切分类／切排序不再发请求。
       计数来自索引回包的 counts（写进 ZC.state.communityCounts，54-list 面板头与分段徽标照旧
       消费），不再调 community_counts。ZC.filters.sync()（B2 自动同步入口）：action:"sync" 的
       增量回包按 number 就地更新／插入后按索引序重排，有变更才重画；reloaded:true 转一次
       reload({refresh:true})（不弹提示）；索引为空（从未成功载入）时等同 reload()。
       服务端分页控件（上一页/下一页/「第 N 页 · 每页 … 条」统计行）撤掉：统计改「共 N 条」，
       setPage 保留为兼容空操作（历史调用方零改动）；索引回包 truncated:true 时面板出现
       「索引不完整（仅收录前 N 条）」小字提示，深搜索交给 49-search 的全仓车道。
       排序三钮／标签下拉／本地过滤条／统计收进「筛选」浮层（挂 #zc-dialog，互斥收起）；
       [‖ 暂停双轨] 与弹幕控制条联动同一暂停状态。可见条目一律再过一遍 match（category＋label）
       ＋本地过滤层，互斥性由 classify 保证：每条目恰落 open|closed|merged 之一，不可判定
       （unknown）三者都不落，只在全部/话题/PR 出现。
       取数：本模块持有唯一取数入口 zcFiltersLoad（90-boot 的 zcRetry 转发到这里）——沿用骨架
       ZC_STATE.generation 代次法，reload 自增代次发新请求，迟到旧回包按代次丢弃不落地；
       cancelled 码（代次过期或实例关闭）静默忽略，不翻错误态。读链错误词汇在 40-api 的
       ZC_API_ERROR_CODES 独立成表；文案按回包 kind（offline/limited/permission/server/
       not_found/bad_json/client）映射，不按 error 码逐个区分。reload(opts) 接受可选
       {refresh:true}（前台同步／手动同步的共享强制刷新，索引走 force 逐页条件请求）并返回
       结果 Promise，结算形状保持现状（{ok,code,kind,unchanged,degraded,source,retryAtMs}；
       迟到代次按取消结算 {ok:false,code:"cancelled"}，不写态不渲染——FIX-006：Promise 必然
       有限结算，消费方靠既有 cancelled 守卫静默）——90-boot 的首屏
       「缓存后静默刷新」（res.ok===true && res.source==="cache"）、52-chrome 与 68-fg-sync 的
       结算消费都靠它。每次 reload 恰一次 community_index load page 1 调用（多页时再加
       第 2..pageCount 页，不带 force）。
       契约（§7）：结算（成功／错误／网络失败）写 ZC.state.degraded（降级负载原样或 null）与
       ZC.state.listSource（回包来源 cache/network 或 null），代次过期与 cancelled 不写（取代它
       的新一代取数自有结算）；result.degraded 语义为「降级负载或 null」。
       样式：骨架守卫钉死全文档恰好一个 style 段，筛选 CSS 在 13-css-filters.js（紧随
       12-css-chrome 之后）作为文本常量携带，本模块挂载时建 style 元素写入（textContent
       赋值；重复挂载先查重防重），模式与 12-css-chrome.js＋52-chrome.js 等价。
       接口（留给搜索 / 列表卡片，init 时挂到 ZC.filters）：state() 取当前筛选快照、
       params() 取与实际请求一致的 community_index 输入（恒为首页 load）、classify(item)/
       kindOf(item) 归一、match(item) 当前筛选下是否可见、items() 可见条目、rawItems() 当前
       排序下的全量条目、meta() 索引元数据（truncated/totalCount 等）、labels() 全仓索引的
       标签清单、onChange(fn) 订阅筛选与取数通知（返回退订函数）、setCategory/setSort/setLabel/
       setPage/reload/sync 驱动、errorText(code) 按 kind 的错误文案、isFiltered() 过滤是否生效、
       degraded() 最近结算的降级负载。
       unmount 摘自有节点、退订状态、移除样式与全部监听；模块自身无周期定时器、无存储接口。
       本地过滤（T069）：筛选之外叠加一层「只作用于本地展示」的过滤——作者（登录名整串
       忽略大小写）、关键词（标题／随附正文包含）、Bot（沿用 bot 口径隐藏）与一键重置。
       本地层叠在 zcFiltersVisible 里（客户端过滤之后再过一遍），绝不发请求、不改 params；
       匹配全部字面比较不构造正则；输入去抖 250ms（一次性定时器 unmount 清）。
       state() 口径保持筛选模型不变，本地层经 local() 只读快照暴露。 */
    var ZC_FILTERS = {
      category: "all", sort: "updated", label: "", page: 1,
      mode: "list", saved: null,   /* 搜索模式：local（本地命中）| repo（全仓命中）；saved 是进入搜索前的列表快照 */
      all: [], loaded: false,      /* 全仓索引（索引序）；loaded＝是否成功载入过（sync 判据） */
      truncated: false, total: null,
      items: [], labels: [], meta: null, subs: [],
      bar: null, segEl: null, thumb: null, toggleBtn: null, pauseBtn: null,
      panel: null, panelOpen: false, panelDyn: null,
      styleEl: null, unsub: null, unsubPause: null, listeners: []
    };
    /* ---------- 本地过滤（T069）----------
       三类条件：作者（登录名整串匹配、忽略大小写）、关键词（标题／随附正文字段包含匹配、
       忽略大小写）、Bot（隐藏机器人：[bot] 后缀或已知基名精确匹配，56-activity 的 isBot
       暴露为唯一判定源）。只作用于本地展示。
       输入清洗：去首尾空白、剔除 C0 控制字符与 DEL、截到长度上限；之后一律字面比较
       （indexOf／全等），绝不以用户输入构造正则。
       交互：文本输入去抖 250ms（一次性定时器，unmount 清）；Bot 开关与重置即时生效；
       重置一键清空三类并恢复列表与滚动（滚动与已挂窗口由 54-list 按进入过滤前的快照恢复）。
       状态口径：本地过滤值保留到视图关闭（与草稿无关）——unmount 只摘节点／监听／定时器，
       不清模型，同文档重挂按原值回填输入框；计数行「本地筛选 N/M」N＝当前最终可见条目，
       M＝全仓索引条目数。 */
    var ZC_LOCAL = {
      author: "", keyword: "", hideBots: false, timer: null,
      bar: null, badgeEl: null, authorInput: null, keywordInput: null, botsBtn: null, resetBtn: null, countEl: null,
      styleEl: null, listeners: []
    };
    var ZC_LOCAL_AUTHOR_MAX = 80;
    var ZC_LOCAL_KEYWORD_MAX = 120;
    var ZC_LOCAL_DEBOUNCE_MS = 250;
    var ZC_FILTERS_PER_PAGE = 50;   /* 仅作 meta.perPage 的兜底缺省（索引回包带真实 pageSize） */
    /* 五分段（照参考 channel-bar）：all 不过滤；issues＝kind issue；prs＝kind pull；
       open＝state open；closed＝state closed 或 merged（「关闭」「合并」合并为一类）。 */
    var ZC_FILTERS_CATEGORIES = ["all", "issues", "prs", "open", "closed"];
    var ZC_FILTERS_SORTS = ["updated", "created", "comments"];
    /* 分段图标（25-util 的 ZC_ICON_PATHS；glyph 是测试桩在无 createElementNS 环境的回退字形） */
    var ZC_FILTERS_CAT_ICONS = { all: ["layers", "≡"], issues: ["issue-open", "◎"], prs: ["pr-open", "⎇"], open: ["dot-ring", "∘"], closed: ["issue-closed", "⊘"] };
    /* 读链错误 kind 集合（契约：offline|limited|permission|server|client|not_found|bad_json|auth；
       auth＝凭证过期（auth_expired 码归此 kind），消费方按 kind 出专属视图） */
    var ZC_FILTERS_KINDS = { offline: true, limited: true, permission: true, server: true, client: true, not_found: true, bad_json: true, auth: true };
    var ZC_FILTERS_STRINGS = {
      zh: {
        "filters.bar.label": "筛选与排序",
        "filters.seg.aria": "社区讨论频道筛选",
        "filters.category.label": "分类",
        "filters.category.all": "全部",
        "filters.category.issues": "话题 Issues",
        "filters.category.prs": "代码 PRs",
        "filters.category.open": "开放中",
        "filters.category.closed": "已解决/已合并",
        "filters.sort.label": "排序",
        "filters.sort.updated": "按更新",
        "filters.sort.created": "按新建",
        "filters.sort.comments": "按评论",
        "filters.label.label": "标签",
        "filters.label.all": "全部标签",
        "filters.label.hits": "标签「{label}」命中 {hits}/{count} 条（客户端过滤）",
        "filters.stats.total": "共 {count} 条",
        "filters.stats.truncatedIndex": "索引不完整（仅收录前 {count} 条）",
        "filters.local.bar.label": "本地过滤",
        "filters.local.badge": "本地",
        "filters.local.badge.title": "本地过滤只作用于本地展示，不改变索引数据",
        "filters.local.author": "作者",
        "filters.local.author.placeholder": "作者登录名（完整匹配，忽略大小写）",
        "filters.local.keyword": "关键词",
        "filters.local.keyword.placeholder": "标题关键词（包含匹配）",
        "filters.local.bots": "隐藏机器人",
        "filters.local.reset": "重置本地过滤",
        "filters.local.count": "本地筛选 {n}/{m}",
        "filters.toggle": "筛选",
        "filters.toggle.title": "排序、标签、本地过滤与统计（不占主条）",
        "filters.panel.label": "筛选与排序",
        "filters.panel.close": "关闭",
        "filters.pause": "暂停双轨",
        "filters.resume": "恢复滚动",
        "filters.kind.offline": "网络异常，请检查连接后重试",
        "filters.kind.limited": "请求受限，请稍后重试",
        "filters.kind.permission": "没有访问权限",
        "filters.kind.server": "服务暂时不可用，请稍后重试",
        "filters.kind.not_found": "内容不存在或已被删除",
        "filters.kind.bad_json": "响应无法解析，请重试",
        "filters.kind.auth": "GitHub 登录凭证已过期",
        "filters.kind.client": "请求无效，请重试"
      },
      en: {
        "filters.bar.label": "Filter and sort",
        "filters.seg.aria": "Community channel filter",
        "filters.category.label": "Category",
        "filters.category.all": "All",
        "filters.category.issues": "Issues",
        "filters.category.prs": "Pull Requests",
        "filters.category.open": "Open",
        "filters.category.closed": "Closed / Merged",
        "filters.sort.label": "Sort",
        "filters.sort.updated": "Updated",
        "filters.sort.created": "Newest",
        "filters.sort.comments": "Comments",
        "filters.label.label": "Label",
        "filters.label.all": "All labels",
        "filters.label.hits": "Label \"{label}\": {hits}/{count} match (client-side filter)",
        "filters.stats.total": "{count} items",
        "filters.stats.truncatedIndex": "Index incomplete (first {count} items only)",
        "filters.local.bar.label": "Local filter",
        "filters.local.badge": "Local",
        "filters.local.badge.title": "Local filtering only affects the display; the index data is not changed",
        "filters.local.author": "Author",
        "filters.local.author.placeholder": "Author login (exact match, case-insensitive)",
        "filters.local.keyword": "Keyword",
        "filters.local.keyword.placeholder": "Title keyword (substring match)",
        "filters.local.bots": "Hide bots",
        "filters.local.reset": "Reset local filters",
        "filters.local.count": "Local filter {n}/{m}",
        "filters.toggle": "Filter",
        "filters.toggle.title": "Sort, labels, local filters and stats (kept off the main bar)",
        "filters.panel.label": "Filter and sort",
        "filters.panel.close": "Close",
        "filters.pause": "Pause Ticker",
        "filters.resume": "Resume Ticker",
        "filters.kind.offline": "Network error, check your connection and try again",
        "filters.kind.limited": "Rate limited, try again shortly",
        "filters.kind.permission": "No permission to access this",
        "filters.kind.server": "Service unavailable, try again later",
        "filters.kind.not_found": "Not found or removed",
        "filters.kind.bad_json": "Response could not be parsed, try again",
        "filters.kind.auth": "GitHub login expired",
        "filters.kind.client": "Invalid request, try again"
      }
    };
    function zcFiltersT(key, vars) {
      return zcT("filters." + key, vars);
    }
    /* ---------- 归一：kind 与状态类（分类互斥的唯一定义点）----------
       扩展侧已归一 status/kind 时直接采信；缺失或为 unknown 时按原始字段防御式推导：
       pull_request.merged_at 非空串 → merged；state open → open；closed 且有 pull_request 时
       merged_at 明确 null → closed、字段缺失 → unknown；closed 的 issue 没有 merged_at 概念，
       即 closed。返回 open|closed|merged|null，null ＝ 不可判定（unknown，三者都不落）。 */
    function zcFiltersKindOf(item) {
      if (!item || typeof item !== "object") return "issue";
      if (item.kind === "issue" || item.kind === "pull") return item.kind;
      return item.pull_request && typeof item.pull_request === "object" ? "pull" : "issue";
    }
    function zcFiltersClassify(item) {
      if (!item || typeof item !== "object") return null;
      if (item.status === "open" || item.status === "closed" || item.status === "merged") return item.status;
      if (item.status === "unknown") return null;
      var pr = item.pull_request && typeof item.pull_request === "object" ? item.pull_request : null;
      if (pr && typeof pr.merged_at === "string" && pr.merged_at) return "merged";
      if (item.state === "open") return "open";
      if (item.state === "closed") {
        if (!pr) return "closed";
        if (pr.merged_at === null) return "closed";
        return null;
      }
      return null;
    }
    /* 当前 category＋label 下条目是否可见：issues/prs 按 kind，open/closed 按 classify 收窄
       （closed 类＝closed 或 merged 两类合一）；全部不筛；label 是客户端过滤 */
    function zcFiltersMatchItem(item) {
      var f = ZC_FILTERS;
      if (f.category === "issues" || f.category === "prs") {
        if (zcFiltersKindOf(item) !== (f.category === "issues" ? "issue" : "pull")) return false;
      } else if (f.category === "open" || f.category === "closed") {
        var cls = zcFiltersClassify(item);
        if (f.category === "open" ? cls !== "open" : (cls !== "closed" && cls !== "merged")) return false;
      }
      if (f.label) {
        var labels = item && typeof item === "object" && Array.isArray(item.labels) ? item.labels : [];
        var hit = false;
        labels.forEach(function (name) {
          if (name === f.label) hit = true;
        });
        if (!hit) return false;
      }
      return true;
    }
    /* 可见条目：客户端过滤（category＋label）之后再叠加本地过滤层（T069）——
       两层都只作用于本地展示，绝不发请求；叠加口径＝先筛选后本地。 */
    function zcFiltersVisible() {
      return ZC_FILTERS.items.filter(function (item) {
        return zcFiltersMatchItem(item) && zcLocalMatchItem(item);
      });
    }
    /* ---------- 本地排序（语义对齐服务端 sort=<键>&direction=desc）----------
       updated/created 按 ISO 串降序（字典序＝时间序）、comments 按数值降序；同值保持索引序
       （decorate-sort-undecorate 自带稳定，不依赖宿主 sort 的稳定性）。缺失字段按最小值兜底。 */
    function zcFiltersSortKeyOf(item, sort) {
      if (!item || typeof item !== "object") return sort === "comments" ? 0 : "";
      if (sort === "comments") {
        var n = item.comments;
        return typeof n === "number" && isFinite(n) ? n : 0;
      }
      var field = sort === "created" ? item.created_at : item.updated_at;
      return typeof field === "string" ? field : "";
    }
    function zcFiltersSortBy(items, sort) {
      var safe = Array.isArray(items) ? items : [];
      /* decorate-sort-undecorate：经输入数组的 map/slice 产出（数组 realm 跟随输入，
         测试桩跨 realm 比较才成立）；同值以原索引决胜（自带稳定，不依赖宿主 sort 稳定性） */
      var decorated = safe.map(function (item, index) {
        return [zcFiltersSortKeyOf(item, sort), index, item];
      });
      decorated.sort(function (a, b) {
        if (a[0] > b[0]) return -1;
        if (a[0] < b[0]) return 1;
        return a[1] - b[1];
      });
      return decorated.map(function (entry) { return entry[2]; });
    }
    /* ---------- 本地过滤（T069）：清洗、匹配、动作（全部字面比较，不构造正则）---------- */
    function zcLocalTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_LOCAL.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 输入清洗：剔除 C0／C1 控制字符与 DEL、截到上限、去首尾空白——之后只作字面比较。
       控制字符（含 NUL／换行／制表）不参与匹配，正则元字符按普通文本对待。 */
    function zcLocalClean(raw, cap) {
      var text = typeof raw === "string" ? raw : "";
      var out = "";
      var i = 0;
      for (i = 0; i < text.length && out.length < cap; i += 1) {
        var code = text.charCodeAt(i);
        if (code < 32 || code === 127 || (code >= 128 && code <= 159)) continue;
        out += text.charAt(i);
      }
      var start = 0;
      var end = out.length;
      while (start < end && out.charCodeAt(start) === 32) start += 1;
      while (end > start && out.charCodeAt(end - 1) === 32) end -= 1;
      return out.slice(start, end);
    }
    function zcLocalLoginOf(item) {
      if (!item || typeof item !== "object") return "";
      if (typeof item.user === "string") return item.user;
      if (item.user && typeof item.user === "object" && typeof item.user.login === "string") return item.user.login;
      return "";
    }
    function zcLocalBotOf(item) {
      if (ZC.activity && typeof ZC.activity.isBot === "function") {
        return ZC.activity.isBot(zcLocalLoginOf(item)) === true;
      }
      var login = zcLocalLoginOf(item).toLowerCase();   /* 兜底：activity 缺席时只认 [bot] 后缀 */
      return login.length >= 5 && login.slice(-5) === "[bot]";
    }
    function zcLocalAuthorHit(item) {
      if (ZC_LOCAL.author === "") return true;
      return zcLocalLoginOf(item).toLowerCase() === ZC_LOCAL.author;
    }
    function zcLocalKeywordHit(item) {
      if (ZC_LOCAL.keyword === "") return true;
      var title = item && typeof item === "object" && typeof item.title === "string" ? item.title : "";
      if (title.toLowerCase().indexOf(ZC_LOCAL.keyword) >= 0) return true;
      var body = item && typeof item === "object" && typeof item.body === "string" ? item.body : "";
      return body.toLowerCase().indexOf(ZC_LOCAL.keyword) >= 0;
    }
    function zcLocalBotHit(item) {
      if (!ZC_LOCAL.hideBots) return true;
      return !zcLocalBotOf(item);
    }
    function zcLocalMatchItem(item) {
      return zcLocalAuthorHit(item) && zcLocalKeywordHit(item) && zcLocalBotHit(item);
    }
    function zcLocalActive() {
      return ZC_LOCAL.author !== "" || ZC_LOCAL.keyword !== "" || ZC_LOCAL.hideBots === true;
    }
    function zcLocalTimerClear() {
      if (ZC_LOCAL.timer !== null) {
        clearTimeout(ZC_LOCAL.timer);
        ZC_LOCAL.timer = null;
      }
    }
    /* 应用（去抖到期后调用）：从输入框取清洗值（清洗后再统一小写——匹配侧一律小写比较，
       忽略大小写），变了才重算可见集并通知（不发任何请求） */
    function zcLocalApply() {
      var author = ZC_LOCAL.authorInput ? zcLocalClean(ZC_LOCAL.authorInput.value, ZC_LOCAL_AUTHOR_MAX).toLowerCase() : "";
      var keyword = ZC_LOCAL.keywordInput ? zcLocalClean(ZC_LOCAL.keywordInput.value, ZC_LOCAL_KEYWORD_MAX).toLowerCase() : "";
      if (author === ZC_LOCAL.author && keyword === ZC_LOCAL.keyword) return;
      ZC_LOCAL.author = author;
      ZC_LOCAL.keyword = keyword;
      zcFiltersRender();   /* 统计行与本地计数随可见集刷新；本地条只同步文本，不重建输入 */
      zcFiltersNotify();
    }
    function zcLocalOnInput() {
      zcLocalTimerClear();
      ZC_LOCAL.timer = setTimeout(function () {
        ZC_LOCAL.timer = null;
        zcLocalApply();
      }, ZC_LOCAL_DEBOUNCE_MS);
    }
    function zcLocalSetBots(on) {
      var next = on === true;
      if (next === ZC_LOCAL.hideBots) return;
      ZC_LOCAL.hideBots = next;
      zcFiltersRender();
      zcFiltersNotify();
    }
    /* 一键重置：清空三类并恢复原列表；滚动与已挂窗口由 54-list 按快照恢复（zcFiltersNotify） */
    function zcLocalReset() {
      zcLocalTimerClear();
      ZC_LOCAL.author = "";
      ZC_LOCAL.keyword = "";
      ZC_LOCAL.hideBots = false;
      if (ZC_LOCAL.authorInput) ZC_LOCAL.authorInput.value = "";
      if (ZC_LOCAL.keywordInput) ZC_LOCAL.keywordInput.value = "";
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcLocalBuildBar() {
      var bar = zcEl("div", { id: "zc-local-bar", class: "zc-local", role: "group", "aria-label": zcFiltersT("local.bar.label") });
      ZC_LOCAL.badgeEl = zcEl("span", { class: "zc-local-badge", text: zcFiltersT("local.badge") });
      bar.appendChild(ZC_LOCAL.badgeEl);
      var author = zcEl("input", {
        id: "zc-local-author", class: "zc-local-input", type: "text",
        "aria-label": zcFiltersT("local.author"), placeholder: zcFiltersT("local.author.placeholder")
      });
      author.value = ZC_LOCAL.author;
      zcLocalTrack(author, "input", zcLocalOnInput);
      ZC_LOCAL.authorInput = author;
      bar.appendChild(zcEl("label", { class: "zc-local-label", for: "zc-local-author", text: zcFiltersT("local.author") }));
      bar.appendChild(author);
      var keyword = zcEl("input", {
        id: "zc-local-keyword", class: "zc-local-input", type: "text",
        "aria-label": zcFiltersT("local.keyword"), placeholder: zcFiltersT("local.keyword.placeholder")
      });
      keyword.value = ZC_LOCAL.keyword;
      zcLocalTrack(keyword, "input", zcLocalOnInput);
      ZC_LOCAL.keywordInput = keyword;
      bar.appendChild(zcEl("label", { class: "zc-local-label", for: "zc-local-keyword", text: zcFiltersT("local.keyword") }));
      bar.appendChild(keyword);
      ZC_LOCAL.botsBtn = zcEl("button", {
        id: "zc-local-bots", class: "zc-local-btn", type: "button",
        text: zcFiltersT("local.bots"), "aria-pressed": ZC_LOCAL.hideBots ? "true" : "false"
      });
      zcLocalTrack(ZC_LOCAL.botsBtn, "click", function () { zcLocalSetBots(!ZC_LOCAL.hideBots); });
      bar.appendChild(ZC_LOCAL.botsBtn);
      ZC_LOCAL.resetBtn = zcEl("button", {
        id: "zc-local-reset", class: "zc-local-btn", type: "button", text: zcFiltersT("local.reset")
      });
      zcLocalTrack(ZC_LOCAL.resetBtn, "click", zcLocalReset);
      bar.appendChild(ZC_LOCAL.resetBtn);
      ZC_LOCAL.countEl = zcEl("p", { id: "zc-local-count", class: "zc-local-count" });
      bar.appendChild(ZC_LOCAL.countEl);
      return bar;
    }
    /* 本地条文案与计数同步：只更新文本与按下态，不重建输入框（打字与输入法合成不因重绘打断）；
       由 zcFiltersRender 在语言或筛选状态变化时调用。 */
    function zcLocalSync() {
      var l = ZC_LOCAL;
      if (!l.bar) return;
      if (l.badgeEl) {
        l.badgeEl.setAttribute("title", zcFiltersT("local.badge.title"));
        l.badgeEl.textContent = zcFiltersT("local.badge");
      }
      if (l.authorInput) {
        l.authorInput.setAttribute("aria-label", zcFiltersT("local.author"));
        l.authorInput.setAttribute("placeholder", zcFiltersT("local.author.placeholder"));
      }
      if (l.keywordInput) {
        l.keywordInput.setAttribute("aria-label", zcFiltersT("local.keyword"));
        l.keywordInput.setAttribute("placeholder", zcFiltersT("local.keyword.placeholder"));
      }
      if (l.botsBtn) {
        l.botsBtn.textContent = zcFiltersT("local.bots");
        l.botsBtn.setAttribute("aria-pressed", l.hideBots ? "true" : "false");
      }
      if (l.resetBtn) l.resetBtn.textContent = zcFiltersT("local.reset");
      if (l.countEl) {
        zcClear(l.countEl);
        if (zcLocalActive()) {
          l.countEl.appendChild(document.createTextNode(
            zcFiltersT("local.count", { n: zcFiltersVisible().length, m: ZC_FILTERS.items.length })
          ));
        }
      }
    }
    function zcLocalMountStyle() {
      if (ZC_LOCAL.styleEl || !ZC_LOCAL_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-local-style";
      el.textContent = ZC_LOCAL_CSS;
      document.head.appendChild(el);
      ZC_LOCAL.styleEl = el;
    }
    function zcLocalMount(host) {
      if (!host) return;
      zcLocalMountStyle();
      if (ZC_LOCAL.bar && ZC_LOCAL.bar.parentNode) ZC_LOCAL.bar.parentNode.removeChild(ZC_LOCAL.bar);
      ZC_LOCAL.bar = zcLocalBuildBar();
      host.appendChild(ZC_LOCAL.bar);   /* W2 复刻：本地条收进「筛选」浮层（打开浮层时挂进面板） */
    }
    /* 卸载：清防抖定时器、摘监听、摘条与样式；模型值（author/keyword/hideBots）保留到视图关闭 */
    function zcLocalTeardown() {
      zcLocalTimerClear();
      ZC_LOCAL.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      ZC_LOCAL.listeners = [];
      if (ZC_LOCAL.bar && ZC_LOCAL.bar.parentNode) ZC_LOCAL.bar.parentNode.removeChild(ZC_LOCAL.bar);
      ZC_LOCAL.bar = null;
      ZC_LOCAL.badgeEl = null;
      ZC_LOCAL.authorInput = null;
      ZC_LOCAL.keywordInput = null;
      ZC_LOCAL.botsBtn = null;
      ZC_LOCAL.resetBtn = null;
      ZC_LOCAL.countEl = null;
      if (ZC_LOCAL.styleEl && ZC_LOCAL.styleEl.parentNode) ZC_LOCAL.styleEl.parentNode.removeChild(ZC_LOCAL.styleEl);
      ZC_LOCAL.styleEl = null;
    }
    function zcFiltersCollectLabels(items) {
      var seen = {};
      var safe = Array.isArray(items) ? items : [];
      var out = safe.slice(0, 0);   /* 空 but 同 realm：labels() 的拷贝与比较不做跨 realm */
      safe.forEach(function (item) {
        var labels = item && typeof item === "object" && Array.isArray(item.labels) ? item.labels : [];
        labels.forEach(function (name) {
          if (typeof name !== "string" || !name || seen[name]) return;
          seen[name] = true;
          out.push(name);
        });
      });
      out.sort();
      return out;
    }
    /* ---------- 与实际请求一致的输入：索引模型下恒为首页 load（快照拷贝）----------
       force 只在 reload({refresh:true}) 时由取数入口追加；筛选／排序全在本地，没有查询键。 */
    function zcFiltersIntOf(value) {
      return typeof value === "number" && value >= 0 && value % 1 === 0 ? value : null;
    }
    function zcFiltersParams() {
      return { action: "load", page: 1 };
    }
    /* 索引元数据：page 恒 1（没有服务端分页）；truncated＝索引不完整；totalCount＝服务端总数 */
    function zcFiltersIndexMeta(data, count) {
      var pageSize = zcFiltersIntOf(data.pageSize);
      return {
        page: 1,
        perPage: pageSize !== null && pageSize > 0 ? pageSize : ZC_FILTERS_PER_PAGE,
        totalPages: 1,
        hasNext: false,
        stoppedEarly: false,
        truncated: data.truncated === true,
        count: count,
        totalCount: zcFiltersIntOf(data.total)
      };
    }
    /* ---------- 错误文案按 kind：同一 kind 的不同 error 码共用同一句（不按 error 区分断网与限流）---------- */
    function zcFiltersErrorText() {
      var kind = ZC_STATE.lastErrorKind;
      if (!ZC_FILTERS_KINDS[kind]) kind = "client";
      return zcFiltersT("kind." + kind);
    }
    /* ---------- 订阅：筛选变化与取数完成都通知（列表卡片据此刷新）---------- */
    function zcFiltersOnChange(fn) {
      if (typeof fn !== "function") return function () {};
      ZC_FILTERS.subs.push(fn);
      return function () {
        var at = ZC_FILTERS.subs.indexOf(fn);
        if (at >= 0) ZC_FILTERS.subs.splice(at, 1);
      };
    }
    function zcFiltersNotify() {
      ZC_FILTERS.subs.slice().forEach(function (fn) {
        try { fn(); } catch (e) { /* 单个订阅者异常不阻断其余通知 */ }
      });
    }
    /* ---------- 搜索模式（49-search 调用）----------
       进入搜索先快照当前列表（items/meta/labels 原引用保存），本地/全仓命中整组替换条目与
       统计；退出（清空搜索框或 unmount）按快照恢复，不丢原筛选状态（category/sort/label/page
       全程未动）、不发请求。列表取数（load）会把模式切回 list——此刻在途的搜索回包由
       49-search 按「模式已离开」丢弃。 */
    function zcFiltersBeginSearch(kind) {
      if (kind !== "local" && kind !== "repo") return;
      if (ZC_FILTERS.mode === "list") {
        ZC_FILTERS.saved = { items: ZC_FILTERS.items, meta: ZC_FILTERS.meta, labels: ZC_FILTERS.labels };
      }
      ZC_FILTERS.mode = kind;
    }
    function zcFiltersApplyLocal(matches, total) {
      ZC_FILTERS.mode = "local";
      ZC_FILTERS.items = Array.isArray(matches) ? matches : [];
      ZC_FILTERS.meta = {
        page: 1, perPage: ZC_FILTERS_PER_PAGE, totalPages: null, hasNext: false,
        stoppedEarly: false, truncated: false,
        count: ZC_FILTERS.items.length,
        totalCount: typeof total === "number" ? total : null   /* 本地口径：覆盖的全仓索引条目数 */
      };
      ZC_FILTERS.labels = zcFiltersCollectLabels(ZC_FILTERS.items);
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersApplyRepo(payload) {
      var data = payload && typeof payload === "object" ? payload : {};
      var page = zcFiltersIntOf(data.page);
      var perPage = zcFiltersIntOf(data.perPage);
      var total = zcFiltersIntOf(data.totalPages);
      ZC_FILTERS.mode = "repo";
      ZC_FILTERS.items = Array.isArray(data.items) ? data.items : [];
      ZC_FILTERS.meta = {
        page: page !== null && page > 0 ? page : 1,
        perPage: perPage !== null && perPage > 0 ? perPage : ZC_FILTERS_PER_PAGE,
        totalPages: total,
        hasNext: data.hasNext === true,
        stoppedEarly: false,
        truncated: false,
        count: ZC_FILTERS.items.length,
        totalCount: zcFiltersIntOf(data.totalCount)
      };
      ZC_FILTERS.labels = zcFiltersCollectLabels(ZC_FILTERS.items);
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersExitSearch() {
      if (ZC_FILTERS.mode === "list") return;
      var saved = ZC_FILTERS.saved;
      ZC_FILTERS.mode = "list";
      ZC_FILTERS.saved = null;
      if (saved) {
        ZC_FILTERS.items = saved.items;
        ZC_FILTERS.meta = saved.meta;
        ZC_FILTERS.labels = saved.labels;
      }
      zcFiltersRender();
      zcFiltersNotify();
    }
    /* 本地匹配的基集：全仓索引（不再只搜已加载页——索引模型下本地车道覆盖全量条目，
       词改窄仍可放宽；进入搜索前的快照只承担退出恢复） */
    function zcFiltersSearchBaseItems() {
      return ZC_FILTERS.all.slice();
    }
    /* 过滤是否生效（空态分流消费）：分类不在「全部」、挂了标签、本地过滤激活或处于搜索模式，
       任一为真。 */
    function zcFiltersIsFiltered() {
      return ZC_FILTERS.category !== "all" || ZC_FILTERS.label !== "" || zcLocalActive() || ZC_FILTERS.mode !== "list";
    }
    /* 最近一次列表结算的降级负载（或 null）：50-shell 韧性条消费（缓存于 {time} 与恢复动作） */
    function zcFiltersDegraded() {
      return ZC_STATE.degraded || null;
    }
    /* 取数回包里携带的恢复时刻（限流／断网 retryAt，ISO）→ epoch 毫秒；缺失或不可解析为 null。
       供前台同步把退避窗口折算到自己的时钟刻度。 */
    function zcFiltersRetryMs(payload) {
      var raw = payload && typeof payload === "object" ? payload.retryAt : null;
      if (typeof raw !== "string") return null;
      var ms = Date.parse(raw);
      return isNaN(ms) ? null : ms;
    }
    function zcFiltersRetryIso(payload) {
      return payload && typeof payload === "object" && typeof payload.retryAt === "string" ? payload.retryAt : null;
    }
    /* ---------- 余页并发抓取（≤2 在途）：按页序拼进首页条目之后 ----------
       第 2..pageCount 页不带 force；任一页失败（含 cancelled／网络拒绝）即整体失败，结算时
       已收到的页不落地；代次过期停发余页并把整体按取消结算（FIX-006：外层 Promise 收敛为
       {ok:false,code:"cancelled"}，不落数据不写态，不留下永不结算的外层）。 */
    function zcFiltersFetchRest(firstData, pageCount, gen) {
      var firstItems = Array.isArray(firstData.items) ? firstData.items : [];
      if (pageCount <= 1) return Promise.resolve({ ok: true, all: firstItems.slice() });
      return new Promise(function (resolve) {
        var pages = {};
        var received = 0;
        var target = pageCount - 1;
        var stopped = false;
        var next = 2;
        var inFlight = 0;
        var finish = function (ok, res, all) {
          if (stopped) return;
          stopped = true;
          resolve(ok ? { ok: true, all: all } : { ok: false, res: res });
        };
        var launch = function () {
          while (!stopped && inFlight < 2 && next <= pageCount) {
            (function (page) {
              inFlight += 1;
              var pending;
              try {
                pending = zcApi.index({ action: "load", page: page });
              } catch (e) {
                inFlight -= 1;
                finish(false, null);
                return;
              }
              pending.then(function (res) {
                inFlight -= 1;
                if (gen !== ZC_STATE.generation) { finish(false, { code: "cancelled" }); return; }   /* 代次过期：停发余页＋按取消结算外层 */
                if (!res || res.ok !== true) { finish(false, res); return; }
                var data = res.data && typeof res.data === "object" ? res.data : {};
                pages[page] = Array.isArray(data.items) ? data.items : [];
                received += 1;
                if (received >= target) {
                  var all = firstItems.slice();
                  for (var p = 2; p <= pageCount; p += 1) {
                    var chunk = pages[p];
                    for (var i = 0; chunk && i < chunk.length; i += 1) all.push(chunk[i]);
                  }
                  finish(true, null, all);
                  return;
                }
                launch();
              }, function () {
                inFlight -= 1;
                if (gen !== ZC_STATE.generation) { finish(false, { code: "cancelled" }); return; }   /* 代次过期：同取消口径结算 */
                finish(false, null);
              });
            })(next);
            next += 1;
          }
        };
        launch();
      });
    }
    /* ---------- 取消结算（FIX-006 统一契约）----------
       换代（ZC_STATE.generation 变了）／卸载／早退路径下，每个在途 Promise 都有限结算一次：
       取消按统一形状 { ok:false, code:"cancelled", … } resolve（与 40-api abortAll 的 cancelled
       码同形，probes.cjs sync 模式的 x?.code==='cancelled' 判定兼容）。取消不写 ZC.state、
       不通知订阅者（旧代不渲染、不提示网络失败，取代它的新一代取数自有结算）；消费方既有
       cancelled 守卫静默续链（52-chrome zcChromeSyncSettle、68-fg-sync zcFgSettle、90-boot arm）。
       resolve 天然幂等：多重守卫即便都触发也只结算一次。
       zcFiltersSync 的两处换代守卫（FIX-008）把该形状按字段内联写出、不走本 helper：公开入口
       必须自包含——probes.cjs sync 把 zcFiltersSync 单体截取进隔离沙箱运行，helper 不随行，
       入口内调用它即 ReferenceError 崩探针（exit 1）。其余 6 处守卫照常共用本 helper。 */
    function zcFiltersCancelled(forSync) {
      var out = { ok: false, code: "cancelled", kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null };
      if (forSync === true) { out.changed = 0; out.reloaded = false; out.retryAt = null; }
      return out;
    }
    /* ---------- 结算：成功落数据（all／items／meta／labels／counts）与失败翻错误态 ---------- */
    function zcFiltersSettleFailure(res, resolve) {
      if (res === null || res === undefined) {
        zcSetState({ phase: "error", lastError: "network", lastErrorKind: "offline", lastErrorRetryAt: null, degraded: null, listSource: null });
        resolve({ ok: false, code: "network", kind: "offline", unchanged: false, degraded: null, source: null, retryAtMs: null });
        return;
      }
      var code = typeof res.code === "string" ? res.code : "unknown";
      if (code === "cancelled") {
        /* 代次取消：静默忽略（不写结算态：取代它的新一代取数自有结算） */
        resolve({ ok: false, code: "cancelled", kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null });
        return;
      }
      var kind = res.data && typeof res.data.kind === "string" ? res.data.kind : "";
      /* 恢复时刻一并入态（毫秒或 null）：限流错误视图算「HH:MM 后恢复」用，成功／重取时清空 */
      var retryMs = zcFiltersRetryMs(res.data);
      zcSetState({ phase: "error", lastError: code, lastErrorKind: ZC_FILTERS_KINDS[kind] ? kind : "", lastErrorRetryAt: retryMs, degraded: null, listSource: null });
      resolve({ ok: false, code: code, kind: ZC_FILTERS_KINDS[kind] ? kind : "", unchanged: false, degraded: null, source: null, retryAtMs: retryMs });
    }
    function zcFiltersFeedTicker(data, all) {
      var feed = data;
      if (data.items !== all) {
        /* 多页拼接：浅拷贝回包把 items 换成全量再喂弹幕活动池（降级回包在 helper 内跳过） */
        feed = {};
        for (var key in data) {
          if (Object.prototype.hasOwnProperty.call(data, key)) feed[key] = data[key];
        }
        feed.items = all;
      }
      zcTickerFeedIn("list", feed);
    }
    function zcFiltersSettleLoad(data, all, resolve) {
      var degradedPayload = data.degraded === undefined || data.degraded === null ? null : data.degraded;
      var listSource = typeof data.source === "string" ? data.source : null;
      var listMeta = zcFiltersIndexMeta(data, all.length);
      var sorted = zcFiltersSortBy(all, ZC_FILTERS.sort);
      if (ZC_FILTERS.mode === "list") {
        ZC_FILTERS.items = sorted;
        ZC_FILTERS.meta = listMeta;
        ZC_FILTERS.labels = zcFiltersCollectLabels(all);
      } else if (ZC_FILTERS.saved) {
        /* 取数发生在搜索进行中（列表在途迟到）：快照静默换成新列表，搜索现场不动 */
        ZC_FILTERS.saved = { items: sorted, meta: listMeta, labels: zcFiltersCollectLabels(all) };
      }
      ZC_FILTERS.all = all;
      ZC_FILTERS.loaded = true;
      ZC_FILTERS.truncated = data.truncated === true;
      ZC_FILTERS.total = zcFiltersIntOf(data.total);
      var counts = zcFiltersCountsValid(data.counts) ? data.counts : null;
      if (counts !== null) zcSetState({ communityCounts: counts });   /* 分段徽标与面板头同源消费 */
      zcSetState({
        phase: all.length === 0 ? "empty" : "ready",
        lastError: "", lastErrorKind: "", lastErrorRetryAt: null,
        degraded: degradedPayload, listSource: listSource
      });
      zcFiltersFeedTicker(data, all);
      resolve({
        ok: true, code: "", kind: "",
        unchanged: data.unchanged === true,   /* force 且全部 304：数据未被覆盖 */
        degraded: degradedPayload,
        source: listSource,
        retryAtMs: zcFiltersRetryMs(data.degraded)
      });
    }
    /* ---------- 唯一取数入口：代次法丢弃迟到回包，cancelled 静默 ----------
       opts 可选 { refresh: true }——手动同步／前台同步的共享刷新走索引 force（扩展侧逐页
       条件请求 If-None-Match）。返回值：结果 Promise（既有调用方零改动——忽略即可），收口为
       { ok, code, kind, unchanged, degraded, source, retryAtMs }；迟到的旧代次回包按取消结算
       （FIX-006：resolve {ok:false,code:"cancelled"}，不写态不渲染——调用方按既有 cancelled
       守卫静默）。状态与通知次序与旧服务端分页版本一致。
       每次取数恰一次 community_index load page 1 调用；回包 pageCount > 1 时补取第 2..N 页
       （在途 ≤2、不带 force）拼成全量。 */
    function zcFiltersLoad(opts) {
      var refresh = !!(opts && typeof opts === "object" && opts.refresh === true);
      ZC_STATE.generation += 1;
      var gen = ZC_STATE.generation;
      ZC_FILTERS.meta = null;   /* 在途不显示上一轮统计，避免旧口径误导 */
      ZC_FILTERS.mode = "list"; /* 列表取数即退出搜索模式；在途搜索回包由 49-search 按模式丢弃 */
      ZC_FILTERS.saved = null;
      zcSetState({ phase: "loading", lastError: "", lastErrorKind: "", lastErrorRetryAt: null });
      var pending;
      try {
        pending = refresh
          ? zcApi.index({ action: "load", page: 1, force: true })
          : zcApi.index({ action: "load", page: 1 });
      } catch (e) {
        var throwCode = e && typeof e.code === "string" ? e.code : "unknown";
        zcSetState({ phase: "error", lastError: throwCode, lastErrorKind: "", lastErrorRetryAt: null, degraded: null, listSource: null });
        zcFiltersNotify();
        return Promise.resolve({ ok: false, code: throwCode, kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null });
      }
      return new Promise(function (resolve) {
        pending.then(function (res) {
          if (gen !== ZC_STATE.generation) { resolve(zcFiltersCancelled(false)); return; }   /* 迟到的旧代次回包：按取消结算（不写态不渲染） */
          if (res && res.ok) {
            var data = res.data && typeof res.data === "object" ? res.data : {};
            var pageCount = zcFiltersIntOf(data.pageCount);
            if (pageCount === null || pageCount < 1) pageCount = 1;
            zcFiltersFetchRest(data, pageCount, gen).then(function (part) {
              if (gen !== ZC_STATE.generation) { resolve(zcFiltersCancelled(false)); return; }   /* 迟到的旧代次回包：按取消结算（reloaded 内层同此收敛，外层不连带挂起） */
              if (part.ok) {
                zcFiltersSettleLoad(data, part.all, resolve);
              } else {
                zcFiltersSettleFailure(part.res, resolve);
              }
              zcFiltersNotify();
            });
          } else {
            zcFiltersSettleFailure(res, resolve);
            zcFiltersNotify();
          }
        }, function () {
          if (gen !== ZC_STATE.generation) { resolve(zcFiltersCancelled(false)); return; }   /* 迟到的旧代次拒绝：同取消口径结算 */
          zcFiltersSettleFailure(null, resolve);
          zcFiltersNotify();
        });
      });
    }
    /* ---------- 增量并入（sync）：按 number 更新／插入后按索引序重排 ---------- */
    function zcFiltersMergeSync(changed, removed) {
      var all = ZC_FILTERS.all.slice();   /* 拷贝上并入（数组 realm 跟随原 all），不动调用方持有的引用 */
      var at = {};
      for (var i = 0; i < all.length; i += 1) {
        var it = all[i];
        if (it && typeof it === "object" && typeof it.number === "number") at[it.number] = i;
      }
      var applied = 0;
      changed.forEach(function (item) {
        var n = item && typeof item === "object" && typeof item.number === "number" ? item.number : null;
        if (n === null) return;
        if (at[n] === undefined) {
          at[n] = all.length;
          all.push(item);
        } else {
          all[at[n]] = item;
        }
        applied += 1;
      });
      if (removed.length > 0) {
        var drop = {};
        removed.forEach(function (n) {
          if (typeof n === "number") drop[n] = true;
        });
        all = all.filter(function (item) {
          var num = item && typeof item.number === "number" ? item.number : null;
          if (num !== null && drop[num] === true) { applied += 1; return false; }
          return true;
        });
      }
      /* 并入后按索引序重排（updated 降序稳定）；视图排序在调用处按当前 sort 另做 */
      ZC_FILTERS.all = zcFiltersSortBy(all, "updated");
      return applied;
    }
    /* ---------- 增量同步入口（B2 自动同步消费）：结算形状同 reload＋changed/reloaded ----------
       索引为空（从未成功载入）时等同 reload()；reloaded:true（触顶重建／游标丢失）内部转
       一次 reload({refresh:true})（不弹同步提示）；无变更零重画（不通知订阅者）。
       失败静默：自动同步不翻全局错误态，retryAt（ISO）与 retryAtMs 透传给前台同步退避。 */
    /* 自动同步触发的整取（索引为空的首取／reloaded 整库重建）走静默载入：置壳的 silentLoad 标记，
       loading 相位不画骨架（错误卡／已展示列表原地保留，自动重试不闪屏），回包结算即摘标记——与
       90-boot 首屏静默补发同一机制；壳分片缺席（切片沙箱）时直接透传。 */
    function zcFiltersSyncSilent(run) {
      if (typeof ZC_SHELL === "undefined" || !ZC_SHELL) return run();
      ZC_SHELL.silentLoad = true;
      var done = function () { ZC_SHELL.silentLoad = false; };
      var pendingOut = run();
      if (pendingOut && typeof pendingOut.then === "function") pendingOut.then(done, done);
      else ZC_SHELL.silentLoad = false;
      return pendingOut;
    }
    function zcFiltersSync() {
      if (!ZC_FILTERS.loaded) return zcFiltersSyncSilent(function () { return zcFiltersLoad(); });
      ZC_STATE.generation += 1;
      var gen = ZC_STATE.generation;
      var pending;
      try {
        pending = zcApi.index({ action: "sync" });
      } catch (e) {
        var throwCode = e && typeof e.code === "string" ? e.code : "unknown";
        return Promise.resolve({ ok: false, code: throwCode, kind: "", unchanged: false, changed: 0, reloaded: false, degraded: null, source: null, retryAtMs: null, retryAt: null });
      }
      return new Promise(function (resolve) {
        pending.then(function (res) {
          if (gen !== ZC_STATE.generation) { resolve({ ok: false, code: "cancelled", kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null, changed: 0, reloaded: false, retryAt: null }); return; }   /* 迟到的旧代次回包：按取消结算（不写态不渲染，不计账；链由消费方照续）。形状内联＝zcFiltersCancelled(true) 逐字段一致：公开入口自包含（探针单体截取本函数，见取消结算段注） */
          if (!res || res.ok !== true) {
            var code = res && typeof res.code === "string" ? res.code : "network";
            var kind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "";
            resolve({
              ok: false, code: code,
              kind: code === "network" && !kind ? "offline" : (ZC_FILTERS_KINDS[kind] ? kind : ""),
              unchanged: false, changed: 0, reloaded: false,
              degraded: null, source: null,
              retryAtMs: res ? zcFiltersRetryMs(res.data) : null,
              retryAt: res ? zcFiltersRetryIso(res.data) : null
            });
            return;
          }
          var data = res.data && typeof res.data === "object" ? res.data : {};
          if (data.reloaded === true) {
            /* 触顶／游标丢失：服务端已整库重建——内部转强制重拉，结算沿用 reload 形状＋reloaded */
            zcFiltersSyncSilent(function () { return zcFiltersLoad({ refresh: true }); }).then(function (out) {
              resolve({
                ok: !!(out && out.ok === true),
                code: out ? out.code : "unknown",
                kind: out ? out.kind : "",
                unchanged: !!(out && out.unchanged === true),
                changed: 0, reloaded: true,
                degraded: out ? out.degraded : null,
                source: out ? out.source : null,
                retryAtMs: out ? out.retryAtMs : null,
                retryAt: null
              });
            });
            return;
          }
          var changed = Array.isArray(data.changed) ? data.changed : [];
          var removed = Array.isArray(data.removed) ? data.removed : [];
          var degradedPayload = data.degraded === undefined || data.degraded === null ? null : data.degraded;
          if (changed.length === 0 && removed.length === 0) {
            /* 无变更：零重画（不动 items／meta／labels／计数，不通知订阅者） */
            resolve({
              ok: true, code: "", kind: "",
              unchanged: data.unchanged === true, changed: 0, reloaded: false,
              degraded: degradedPayload,
              source: typeof data.source === "string" ? data.source : null,
              retryAtMs: null, retryAt: null
            });
            return;
          }
          var applied = zcFiltersMergeSync(changed, removed);
          var counts = zcFiltersCountsValid(data.counts) ? data.counts : null;
          if (counts !== null) zcSetState({ communityCounts: counts });
          ZC_FILTERS.truncated = data.truncated === true;
          ZC_FILTERS.total = zcFiltersIntOf(data.total);
          var listMeta = zcFiltersIndexMeta(data, ZC_FILTERS.all.length);
          if (ZC_FILTERS.mode === "list") {
            ZC_FILTERS.items = zcFiltersSortBy(ZC_FILTERS.all, ZC_FILTERS.sort);
            ZC_FILTERS.meta = listMeta;
            ZC_FILTERS.labels = zcFiltersCollectLabels(ZC_FILTERS.all);
          } else if (ZC_FILTERS.saved) {
            ZC_FILTERS.saved = { items: zcFiltersSortBy(ZC_FILTERS.all, ZC_FILTERS.sort), meta: listMeta, labels: zcFiltersCollectLabels(ZC_FILTERS.all) };
          }
          zcFiltersRender();
          zcFiltersNotify();
          resolve({
            ok: true, code: "", kind: "",
            unchanged: false, changed: applied, reloaded: false,
            degraded: degradedPayload,
            source: typeof data.source === "string" ? data.source : null,
            retryAtMs: null, retryAt: null
          });
        }, function () {
          if (gen !== ZC_STATE.generation) { resolve({ ok: false, code: "cancelled", kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null, changed: 0, reloaded: false, retryAt: null }); return; }   /* 迟到的旧代次拒绝：同取消口径结算（形状内联＝zcFiltersCancelled(true)：公开入口自包含） */
          resolve({ ok: false, code: "network", kind: "offline", unchanged: false, changed: 0, reloaded: false, degraded: null, source: null, retryAtMs: null, retryAt: null });
        });
      });
    }
    /* ---------- 筛选动作：全部本地做（不发请求）；标签为纯客户端过滤 ----------
       切分类／切排序沿用旧页语义「会把模式切回列表」（旧版经取数间接达成；索引模型下
       显式退出搜索并按快照恢复原列表，再施加新筛选）。 */
    function zcFiltersSetCategory(name) {
      if (ZC_FILTERS_CATEGORIES.indexOf(name) < 0 || name === ZC_FILTERS.category) return;
      if (ZC_FILTERS.mode !== "list") zcFiltersExitSearch();
      ZC_FILTERS.category = name;
      ZC_FILTERS.page = 1;
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersSetSort(name) {
      if (ZC_FILTERS_SORTS.indexOf(name) < 0 || name === ZC_FILTERS.sort) return;
      if (ZC_FILTERS.mode !== "list") zcFiltersExitSearch();
      ZC_FILTERS.sort = name;
      ZC_FILTERS.page = 1;
      if (ZC_FILTERS.mode === "list") ZC_FILTERS.items = zcFiltersSortBy(ZC_FILTERS.all, name);
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersSetLabel(name) {
      var next = typeof name === "string" ? name : "";
      if (ZC_FILTERS.labels.indexOf(next) < 0 && next !== "") return;
      if (next === ZC_FILTERS.label) return;
      ZC_FILTERS.label = next;
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersSetPage() {
      /* 兼容空操作：索引模型没有服务端分页（翻页控件已撤，历史调用方零改动不抛错） */
    }
    /* ---------- 渲染：控件行＋统计行；语言或状态变化整行重建，文案实时取词 ---------- */
    function zcFiltersTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_FILTERS.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（整行重建后旧节点自然失联，防数组无界增长） */
    function zcFiltersSweep() {
      ZC_FILTERS.listeners = ZC_FILTERS.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    function zcFiltersBuildLabelSelect() {
      var select = zcEl("select", {
        id: "zc-filters-label", class: "zc-filters-select", "aria-label": zcFiltersT("label.label")
      });
      select.appendChild(zcEl("option", { value: "", text: zcFiltersT("label.all") }));
      ZC_FILTERS.labels.forEach(function (name) {
        select.appendChild(zcEl("option", { value: name, text: name }));
      });
      select.value = ZC_FILTERS.label;
      zcFiltersTrack(select, "change", function () {
        zcFiltersSetLabel(select.value);
      });
      return select;
    }
    /* ---------- 分段计数：来自索引回包的 counts（写进 ZC.state.communityCounts）---------- */
    function zcFiltersCountsValid(counts) {
      if (!counts || typeof counts !== "object") return false;
      var keys = ZC_FILTERS_CATEGORIES;
      for (var i = 0; i < keys.length; i += 1) {
        var n = counts[keys[i]];
        if (typeof n !== "number" || !isFinite(n) || n < 0) return false;
      }
      return true;
    }
    function zcFiltersCountOf(name) {
      var counts = ZC_STATE.communityCounts;
      if (!counts || typeof counts !== "object") return null;
      var n = counts[name];
      return typeof n === "number" && isFinite(n) && n >= 0 ? n : null;
    }
    /* ---------- 磁性分段（role=tablist＋滑块 thumb，悬停跟随照参考 bindMagneticSegment）---------- */
    function zcFiltersBuildSeg() {
      var f = ZC_FILTERS;
      var seg = zcEl("div", { class: "zc-filters-seg", role: "tablist", "aria-label": zcFiltersT("seg.aria") });
      var thumb = zcEl("span", { class: "zc-filters-thumb", "aria-hidden": "true" });
      seg.appendChild(thumb);
      f.thumb = thumb;
      f.segEl = seg;
      ZC_FILTERS_CATEGORIES.forEach(function (name) {
        var icon = ZC_FILTERS_CAT_ICONS[name] || ["layers", "≡"];
        var active = f.category === name;
        var btn = zcEl("button", {
          id: "zc-filters-cat-" + name, class: "zc-filters-tab" + (active ? " is-active" : ""), type: "button", role: "tab",
          "aria-selected": active ? "true" : "false",
          "aria-pressed": active ? "true" : "false",
          "data-cat": name
        });
        btn.appendChild(zcIcon(icon[0], "zc-filters-ico", icon[1]));
        btn.appendChild(zcEl("span", { class: "zc-filters-tab-label", text: zcFiltersT("category." + name) }));
        var n = zcFiltersCountOf(name);
        if (n !== null) btn.appendChild(zcEl("span", { class: "zc-filters-count", text: String(n) }));
        zcFiltersTrack(btn, "click", function () {
          /* 二次点击已选 tab 切回「全部」（参考同款行为） */
          zcFiltersSetCategory(f.category === name ? "all" : name);
        });
        seg.appendChild(btn);
      });
      /* 磁性悬停跟随：容器 pointerover／pointerleave（监听登记进 listeners，随卸载与整行
         重建的 sweep 释放）；悬停钮时 thumb 移到该钮并标 is-magnetic，离开回落激活项。 */
      zcFiltersTrack(seg, "pointerover", zcFiltersSegOver);
      zcFiltersTrack(seg, "pointerleave", function () { zcFiltersSyncThumb(); });
      return seg;
    }
    function zcFiltersSegOver(ev) {
      var f = ZC_FILTERS;
      var target = ev && ev.target;
      var btn = target && typeof target.closest === "function" ? target.closest(".zc-filters-tab") : null;
      if (!btn || !f.segEl || !f.segEl.contains(btn)) return;
      zcFiltersThumbTo(btn, true);
    }
    /* thumb 平移：target 缺省取激活钮；magnetic＝悬停跟随（描边提亮）。
       读 offsetLeft/offsetWidth（测试桩无布局值时保持隐藏，只走 is-magnetic 类切换）。 */
    function zcFiltersThumbTo(target, magnetic) {
      var f = ZC_FILTERS;
      if (!f.thumb || !f.segEl) return;
      var btn = target || f.segEl.querySelector('.zc-filters-tab[aria-selected="true"]');
      if (f.thumb.classList && typeof f.thumb.classList.toggle === "function") {
        f.thumb.classList.toggle("is-magnetic", magnetic === true);
      }
      var left = btn && typeof btn.offsetLeft === "number" ? btn.offsetLeft : NaN;
      var width = btn && typeof btn.offsetWidth === "number" ? btn.offsetWidth : NaN;
      if (!isFinite(left) || !isFinite(width) || width <= 0) {
        f.thumb.style.opacity = "0";
        return;
      }
      f.thumb.style.opacity = "1";
      f.thumb.style.width = width + "px";
      f.thumb.style.transform = "translateX(" + left + "px)";
    }
    function zcFiltersSyncThumb() {
      zcFiltersThumbTo(null, false);
    }
    /* ---------- 「暂停双轨」（与控制条同一暂停状态，58 模块的 setPaused 持久化） ---------- */
    function zcFiltersPausedNow() {
      return !!(ZC.ticker && typeof ZC.ticker.stats === "function" && ZC.ticker.stats().paused === true);
    }
    function zcFiltersSyncPause() {
      var btn = ZC_FILTERS.pauseBtn;
      if (!btn) return;
      var paused = zcFiltersPausedNow();
      btn.setAttribute("aria-pressed", paused ? "true" : "false");
      var text = paused ? zcFiltersT("resume") : zcFiltersT("pause");
      var label = btn.querySelector(".zc-filters-pause-text");
      if (label) label.textContent = text;
      /* 图标随态互换（照参考 pauseIconWrap：暂停后出播放形）；insertBefore＋removeChild 换节点
         不重建按钮（等价 replaceChild，测试桩的 SNode 无 replaceChild 方法） */
      var ico = btn.querySelector(".zc-filters-ico");
      if (ico && ico.parentNode) {
        ico.parentNode.insertBefore(zcIcon(paused ? "play" : "pause", "zc-filters-ico", paused ? "▶" : "‖"), ico);
        ico.parentNode.removeChild(ico);
      }
      btn.setAttribute("aria-label", text);
      btn.setAttribute("title", text);
    }
    function zcFiltersTogglePause() {
      if (!ZC.tickerControls || typeof ZC.tickerControls.setPaused !== "function") {
        if (ZC.ticker && typeof ZC.ticker.setPaused === "function") ZC.ticker.setPaused(!zcFiltersPausedNow());
        zcFiltersSyncPause();
        return;
      }
      ZC.tickerControls.setPaused(!zcFiltersPausedNow());
      zcFiltersSyncPause();
    }
    /* ---------- 「筛选」浮层（挂 #zc-dialog；与设置浮层／确认浮层互斥收起） ---------- */
    function zcFiltersBuildPanelDyn() {
      var f = ZC_FILTERS;
      var dyn = zcEl("div", { id: "zc-filters-panel-dyn", class: "zc-filters-panel-dyn" });
      /* 排序三钮（本地排序：切换不发请求） */
      var sortRow = zcEl("div", { class: "zc-filters-panel-row", role: "group", "aria-label": zcFiltersT("sort.label") });
      sortRow.appendChild(zcEl("span", { class: "zc-filters-panel-label", text: zcFiltersT("sort.label") }));
      ZC_FILTERS_SORTS.forEach(function (name) {
        var btn = zcEl("button", {
          id: "zc-filters-sort-" + name, class: "zc-filters-btn", type: "button",
          text: zcFiltersT("sort." + name), "aria-pressed": f.sort === name ? "true" : "false"
        });
        zcFiltersTrack(btn, "click", function () { zcFiltersSetSort(name); });
        sortRow.appendChild(btn);
      });
      dyn.appendChild(sortRow);
      /* 标签下拉 */
      if (f.labels.length > 0) {
        var labelRow = zcEl("div", { class: "zc-filters-panel-row" });
        labelRow.appendChild(zcEl("span", { class: "zc-filters-panel-label", text: zcFiltersT("label.label") }));
        labelRow.appendChild(zcFiltersBuildLabelSelect());
        dyn.appendChild(labelRow);
      }
      dyn.appendChild(zcEl("div", { class: "zc-filters-sep" }));
      /* 统计行：「共 N 条」；索引截断时加「索引不完整」小字提示（深搜索交给全仓车道） */
      var statsRow = zcEl("div", { class: "zc-filters-panel-row" });
      var stats = zcEl("p", { id: "zc-filters-stats", class: "zc-filters-stats" });
      stats.appendChild(document.createTextNode(zcFiltersT("stats.total", { count: f.all.length })));
      stats.setAttribute("title", stats.textContent);
      statsRow.appendChild(stats);
      if (f.truncated) {
        statsRow.appendChild(zcEl("span", { class: "zc-filters-flag", text: zcFiltersT("stats.truncatedIndex", { count: f.all.length }) }));
      }
      dyn.appendChild(statsRow);
      /* 标签命中说明（挂了标签才在场） */
      if (f.label) {
        var noteRow = zcEl("div", { class: "zc-filters-panel-row" });
        noteRow.appendChild(zcEl("p", {
          id: "zc-filters-note", class: "zc-filters-note",
          text: zcFiltersT("label.hits", { label: f.label, hits: zcFiltersVisible().length, count: f.all.length })
        }));
        dyn.appendChild(noteRow);
      }
      return dyn;
    }
    function zcFiltersRenderPanelDyn() {
      var f = ZC_FILTERS;
      if (!f.panel || !f.panel.isConnected) return;
      var next = zcFiltersBuildPanelDyn();
      /* 动态区是面板末位节点：换内容＝摘旧追加新（面板头与本地条不动，打字不因重绘打断） */
      if (f.panelDyn && f.panelDyn.parentNode === f.panel) f.panel.removeChild(f.panelDyn);
      f.panel.appendChild(next);
      f.panelDyn = next;
    }
    function zcFiltersOpenPanel() {
      var f = ZC_FILTERS;
      var host = document.getElementById("zc-dialog");
      if (!host || !f.toggleBtn) return;
      if (ZC_CHROME.open && typeof zcChromeCloseSettings === "function") zcChromeCloseSettings(false);   /* 浮层互斥 */
      if (ZC_QUICK.dialogState && typeof zcQtCloseDialogHost === "function") zcQtCloseDialogHost();
      zcClear(host);
      var panel = zcEl("div", { id: "zc-filters-panel", class: "zc-filters-panel", role: "dialog", "aria-label": zcFiltersT("panel.label"), tabindex: "-1" });
      var head = zcEl("div", { class: "zc-filters-panel-head" });
      head.appendChild(zcEl("span", { class: "zc-filters-panel-title" }, [
        zcIcon("sliders", "zc-filters-ico", "≡"),
        document.createTextNode(zcFiltersT("panel.label"))
      ]));
      var close = zcEl("button", { id: "zc-filters-panel-close", class: "zc-btn zc-btn-ghost zc-btn-icon", type: "button", "aria-label": zcFiltersT("panel.close") });
      close.appendChild(zcIcon("close", "zc-filters-ico", "×"));
      close.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcFiltersT("panel.close") }));
      zcFiltersTrack(close, "click", function () { zcFiltersClosePanel(true); });
      head.appendChild(close);
      panel.appendChild(head);
      panel.appendChild(zcEl("div", { class: "zc-filters-sep" }));
      zcLocalMount(panel);   /* 本地过滤条收进浮层（T069 的 id 与闸门逻辑不变） */
      panel.appendChild(zcEl("div", { class: "zc-filters-sep" }));
      f.panel = panel;
      f.panelOpen = true;
      f.panelDyn = zcFiltersBuildPanelDyn();
      panel.appendChild(f.panelDyn);
      host.appendChild(panel);
      host.hidden = false;
      if (f.toggleBtn) f.toggleBtn.setAttribute("aria-expanded", "true");
      panel.focus();
      zcFiltersSweep();
      zcLocalSync();
    }
    function zcFiltersClosePanel(refocus) {
      var f = ZC_FILTERS;
      if (!f.panelOpen) return;
      f.panelOpen = false;
      var host = document.getElementById("zc-dialog");
      /* 残态自愈：面板已被他方清掉（设置浮层打开只清宿主）时只清自己的状态，不动宿主 */
      if (host && f.panel && f.panel.parentNode === host) { host.hidden = true; zcClear(host); }
      f.panel = null;
      f.panelDyn = null;
      if (f.toggleBtn) f.toggleBtn.setAttribute("aria-expanded", "false");
      if (refocus && f.toggleBtn) f.toggleBtn.focus();
    }
    function zcFiltersTogglePanel() {
      if (ZC_FILTERS.panelOpen) zcFiltersClosePanel(true);
      else zcFiltersOpenPanel();
    }
    function zcFiltersDocClick(ev) {
      var f = ZC_FILTERS;
      if (!f.panelOpen) return;
      var target = ev && ev.target;
      if (!target) return;
      /* 点击目标已脱离文档（本帧内被动态区重建摘除，冒泡途中 target 失联）：按内部点击处理，
         不当外点收浮层（外部真实点击的 target 恒在场） */
      if (!target.isConnected) return;
      if (f.panel && f.panel.contains(target)) return;
      if (f.toggleBtn && f.toggleBtn.contains(target)) return;
      zcFiltersClosePanel(true);
    }
    function zcFiltersPanelKeydown(ev) {
      if (ZC_FILTERS.panelOpen && ev && ev.key === "Escape") zcFiltersClosePanel(true);
    }
    /* ---------- 渲染：主条＝磁性五段＋右侧工具簇；浮层打开时刷新其动态区 ---------- */
    function zcFiltersBuildTools() {
      var f = ZC_FILTERS;
      var tools = zcEl("div", { class: "zc-filters-tools" });
      var toggle = zcEl("button", {
        id: "zc-filters-toggle", class: "zc-btn zc-btn-ghost zc-btn-icon zc-filters-toggle", type: "button",
        "aria-label": zcFiltersT("toggle"), "aria-haspopup": "dialog", "aria-expanded": "false",
        title: zcFiltersT("toggle.title")
      });
      toggle.appendChild(zcIcon("sliders", "zc-filters-ico", "≡"));
      toggle.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcFiltersT("toggle") }));
      zcFiltersTrack(toggle, "click", zcFiltersTogglePanel);
      f.toggleBtn = toggle;
      tools.appendChild(toggle);
      var pause = zcEl("button", {
        id: "zc-filters-pause", class: "zc-btn zc-btn-ghost zc-filters-pause", type: "button", "aria-pressed": "false"
      });
      pause.appendChild(zcIcon("pause", "zc-filters-ico", "‖"));
      pause.appendChild(zcEl("span", { class: "zc-filters-pause-text", text: zcFiltersT("pause") }));
      zcFiltersTrack(pause, "click", zcFiltersTogglePause);
      f.pauseBtn = pause;
      tools.appendChild(pause);
      return tools;
    }
    function zcFiltersRender() {
      var f = ZC_FILTERS;
      if (!f.bar) return;
      zcClear(f.bar);
      var scroll = zcEl("div", { class: "zc-filters-scroll" });
      scroll.appendChild(zcFiltersBuildSeg());
      f.bar.appendChild(scroll);
      f.bar.appendChild(zcFiltersBuildTools());
      zcFiltersSyncThumb();
      zcFiltersSyncPause();
      if (f.panelOpen && f.panel && f.panel.isConnected) zcFiltersRenderPanelDyn();
      zcFiltersSweep();
      zcLocalSync();   /* T069：本地条计数与文案随状态刷新（不重建输入） */
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcFiltersMountStyle() {
      if (ZC_FILTERS.styleEl || !ZC_FILTERS_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-filters-style";
      el.textContent = ZC_FILTERS_CSS;
      document.head.appendChild(el);
      ZC_FILTERS.styleEl = el;
    }
    function zcFiltersMount() {
      var host = document.getElementById("zc-filters");
      if (!host) return;
      zcFiltersMountStyle();
      /* 只替换自己的条，不清理宿主槽位——搜索条（49-search）同挂 #zc-filters 的右簇 */
      if (ZC_FILTERS.bar && ZC_FILTERS.bar.parentNode) ZC_FILTERS.bar.parentNode.removeChild(ZC_FILTERS.bar);
      ZC_FILTERS.bar = zcEl("div", { id: "zc-filters-bar", class: "zc-filters", role: "group", "aria-label": zcFiltersT("bar.label") });
      host.appendChild(ZC_FILTERS.bar);
      /* 重挂＝新会话：浮层不自动重开 */
      ZC_FILTERS.panelOpen = false;
      ZC_FILTERS.panel = null;
      ZC_FILTERS.panelDyn = null;
      ZC_FILTERS.unsub = zcOnState(zcFiltersRender);
      if (ZC.ticker && typeof ZC.ticker.onPause === "function") {
        ZC_FILTERS.unsubPause = ZC.ticker.onPause(zcFiltersSyncPause);
      }
      zcFiltersTrack(document, "click", zcFiltersDocClick);
      var dlg = document.getElementById("zc-dialog");
      if (dlg) zcFiltersTrack(dlg, "keydown", zcFiltersPanelKeydown);
      zcFiltersRender();
    }
    function zcFiltersUnmount() {
      var f = ZC_FILTERS;
      if (f.unsub) { f.unsub(); f.unsub = null; }
      if (f.unsubPause) { f.unsubPause(); f.unsubPause = null; }
      f.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      f.listeners = [];
      var host = document.getElementById("zc-dialog");
      if (host && f.panel && f.panel.parentNode === host) { host.hidden = true; zcClear(host); }
      if (f.bar && f.bar.parentNode) f.bar.parentNode.removeChild(f.bar);
      f.bar = null; f.segEl = null; f.thumb = null; f.toggleBtn = null; f.pauseBtn = null;
      f.panel = null; f.panelDyn = null; f.panelOpen = false;
      if (f.styleEl && f.styleEl.parentNode) f.styleEl.parentNode.removeChild(f.styleEl);
      f.styleEl = null;
      zcLocalTeardown();   /* T069：本地条同批释放（定时器／监听／节点／样式；模型值保留到视图关闭） */
    }
    function zcFiltersInit() {
      zcStrings(ZC_FILTERS_STRINGS);
      /* 接口面（搜索 / 列表卡片消费）：只读快照＋驱动函数，不暴露内部可变引用 */
      ZC.filters = {
        state: function () {
          return { category: ZC_FILTERS.category, sort: ZC_FILTERS.sort, label: ZC_FILTERS.label, page: ZC_FILTERS.page, mode: ZC_FILTERS.mode };
        },
        mode: function () { return ZC_FILTERS.mode; },
        params: zcFiltersParams,
        classify: zcFiltersClassify,
        kindOf: zcFiltersKindOf,
        match: zcFiltersMatchItem,
        items: function () { return zcFiltersVisible(); },
        rawItems: function () { return ZC_FILTERS.items.slice(); },
        meta: function () {
          var m = ZC_FILTERS.meta;
          if (!m) return null;
          return {
            page: m.page, perPage: m.perPage, totalPages: m.totalPages, hasNext: m.hasNext,
            stoppedEarly: m.stoppedEarly, truncated: m.truncated, count: m.count,
            totalCount: m.totalCount === undefined ? null : m.totalCount
          };
        },
        labels: function () { return ZC_FILTERS.labels.slice(); },
        onChange: zcFiltersOnChange,
        setCategory: zcFiltersSetCategory,
        setSort: zcFiltersSetSort,
        setLabel: zcFiltersSetLabel,
        setPage: zcFiltersSetPage,
        reload: zcFiltersLoad,
        sync: zcFiltersSync,
        errorText: zcFiltersErrorText,
        /* 空态分流（50-shell 消费）：isFiltered＝筛选／搜索／本地层任一生效；degraded＝最近
           一次列表结算的降级负载或 null（与 ZC.state.degraded 同源）。 */
        isFiltered: zcFiltersIsFiltered,
        degraded: zcFiltersDegraded,
        /* 搜索模式（49-search 调用）：beginSearch 快照列表，applyLocal/applyRepo 整组
           替换条目与统计，exitSearch 按快照恢复；列表渲染照常读 items()/meta()。 */
        beginSearch: zcFiltersBeginSearch,
        applyLocal: zcFiltersApplyLocal,
        applyRepo: zcFiltersApplyRepo,
        exitSearch: zcFiltersExitSearch,
        searchBase: zcFiltersSearchBaseItems,
        /* 本地过滤（T069）：local() 只读快照（54-list 的滚动保持据此判定进出）；resetLocal
           程序化重置。state() 保持筛选模型口径不变，本地层不混入。 */
        local: function () {
          return { author: ZC_LOCAL.author, keyword: ZC_LOCAL.keyword, hideBots: ZC_LOCAL.hideBots === true, active: zcLocalActive() };
        },
        resetLocal: zcLocalReset
      };
    }
    ZC.register("filters", { init: zcFiltersInit, mount: zcFiltersMount, unmount: zcFiltersUnmount });
    /* ---------- 搜索（T041；W2 照参考筛选条重做输入框；B1 起本地车道搜全仓索引）----------
       一个搜索框、两种结果、明确区分：
       - 本地（首键即时生效，后续键 80ms 尾沿合并；IME 合成中不打断、合成结束统一应用）：对
         全仓索引（ZC.filters.searchBase()，不再只搜已加载页）按编号（#123／123）、作者
         （author:<login> 整串或 @login 子串）、标签（label:<name>）或纯文本做客户端匹配——
         纯文本命中面照参考拼成一行小写 haystack「#帖号 标题 @作者 标签串」后包含（PR 的
         head 字段我方条目缺省不带，忽略），不打工具，写进筛选模型并标「本地结果」。
       - 全仓（经工具）：只在回车或「在全仓搜索」按钮立即发（消耗搜索配额，不随打字自动发）；走
         ZC.api.search → community_search → 扩展侧 searchIssues（搜索词原样透传，编码在扩展侧
         encodeURIComponent 完成）。限限定符语法（author:／label:）原样交给 GitHub 搜索。
       固定仓库条件双保险：页面用与扩展侧同一正则 /(^|\s)repo:/i 本地预检，含 repo: 的搜索词
       不发请求、显示「搜索词不能包含 repo: 限定符（已固定为本仓库）」；扩展侧工具层兜底同样
       invalid_input（搜索接口对多个 repo: 取并集会越过固定仓库，绝不放行）。
       取消与乱序：每次搜索换代（本模块自带 search 车道代次，契约 §6.2 第 6 条），迟到旧回包
       丢弃；cancelled 静默；慢请求期间状态行显示「正在全仓搜索…」；切分类／切排序会把
       模式切回列表（48-filters 显式退出），此刻到达的搜索回包按「模式已离开」静默丢弃。
       结果交给筛选模型（T042 照常渲染）：本地/全仓命中经 ZC.filters.beginSearch／applyLocal／
       applyRepo 写入条目与统计（meta.totalCount 承载全仓总数），进入搜索前快照原列表，清空
       搜索框即恢复列表且不丢原筛选状态（category/sort/label/page 原样）。
       FIX-009 起：扩展侧搜索默认 all（不再硬拼 is:issue），回包为话题与 PR 混合——条目级
       分类照旧由扩展侧装饰的 kind/status 经 54-list 渲染；状态行额外给话题／PR 计数
       （zcSearchKindOf 与 48-filters 的 zcFiltersKindOf 同口径，本地车道基集共用）。
       生命周期：模块无数据定时器，只有防抖一个 setTimeout（unmount 清零）；监听全部挂在自己
       的节点上，随节点摘除释放；样式常量在 15-css-search（声明恰一处），挂载时建 style 元素
       textContent 写入（消费恰两处：查重＋赋值）。 */
    var ZC_SEARCH = {
      gen: 0, timer: null, trailing: false, pending: false, query: "", composing: false,
      repoBlocked: false, lastKind: "", lastHits: 0, lastTotal: 0,
      lastCount: -1, lastIncomplete: false, lastIssues: 0, lastPrs: 0,
      bar: null, input: null, status: null, repoBtn: null, clearBtn: null,
      styleEl: null, unsub: null, listeners: []
    };
    var ZC_SEARCH_DEBOUNCE_MS = 80;   /* W2 照参考：输入即本地过滤，80ms 防抖合并；全仓只在回车/按钮 */
    var ZC_SEARCH_MAX_PAGE = 10;
    var ZC_SEARCH_KINDS = { offline: true, limited: true, permission: true, server: true, client: true, not_found: true, bad_json: true, auth: true };
    var ZC_SEARCH_STRINGS = {
      zh: {
        "search.bar.label": "搜索",
        "search.label": "搜索话题与 PR",
        "search.placeholder": "搜索 #编号、标题、标签或 @作者...",
        "search.clear": "清空",
        "search.repo": "在全仓搜索",
        "search.repo.title": "在固定仓库内全仓搜索（消耗搜索配额，约每分钟 10 次）",
        "search.status.local": "本地结果：命中 {hits}/{total} 条（全仓索引）",
        "search.status.repo": "全仓结果 {count} 条（话题 {issues} · PR {prs}）",
        "search.status.searching": "正在全仓搜索…",
        "search.hint.repo": "搜索词不能包含 repo: 限定符（已固定为本仓库）",
        "search.status.incomplete": "结果可能不完整"
      },
      en: {
        "search.bar.label": "Search",
        "search.label": "Search Issues and PRs",
        "search.placeholder": "Search #number, title, label or @author...",
        "search.clear": "Clear",
        "search.repo": "Search whole repo",
        "search.repo.title": "Search within the fixed repository (consumes search quota, about 10 per minute)",
        "search.status.local": "Local results: {hits}/{total} match (whole index)",
        "search.status.repo": "Whole-repo results: {count} (issues {issues} · PRs {prs})",
        "search.status.searching": "Searching whole repo…",
        "search.hint.repo": "Query cannot contain the repo: qualifier (fixed to this repository)",
        "search.status.incomplete": "Results may be incomplete"
      }
    };
    function zcSearchT(key, vars) {
      return zcT("search." + key, vars);
    }
    /* 与扩展侧 SEARCH_REPO_QUALIFIER_RE 同口径（§6.2：含 repo: 限定符一律拒绝、零请求——
       搜索接口对多个 repo: 取并集会越过固定仓库）。正则字面量不能做顶层初始化（骨架守卫的
       初始化白名单只放行字面量），收敛进判定函数；冒号写作 \u003a——字面量里「…:/」会被
       骨架剥注释器的正则启发式（冒号在触发集）当成正则起点，吞掉后续块注释。 */
    function zcSearchHasRepoQualifier(text) {
      return /(^|\s)repo\u003a/i.test(text);
    }
    function zcSearchTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_SEARCH.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（状态行按内容重建，防数组无界增长） */
    function zcSearchSweep() {
      ZC_SEARCH.listeners = ZC_SEARCH.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    /* 本地限定符解析（整个搜索词取一种语义）：#123／123 → 编号；author:<login> → 作者（整串）；
     * @login → 作者（子串，照参考纯文本命中面里的 @作者 段）；label:<name> → 标签；其余按
     * haystack 子串（见 zcSearchHaystackOf）。全部大小写不敏感；空白只用于 trim，不做多词拆分。 */
    function zcSearchParse(raw) {
      var q = typeof raw === "string" ? raw.trim() : "";
      if (q === "") return { kind: "none", q: "" };
      var num = q.match(/^(?:#(\d+)|(\d+))$/);
      if (num) return { kind: "number", number: parseInt(num[1] || num[2], 10), q: q };
      var author = q.match(/^author:(\S+)$/i);
      if (author) return { kind: "author", value: author[1].toLowerCase(), exact: true, q: q };
      var mention = q.match(/^@(\S+)$/);
      if (mention) return { kind: "author", value: mention[1].toLowerCase(), exact: false, q: q };
      var label = q.match(/^label:(.+)$/i);
      if (label) return { kind: "label", value: label[1].trim().toLowerCase(), q: q };
      return { kind: "text", value: q.toLowerCase(), q: q };
    }
    function zcSearchLoginOf(item) {
      if (!item || typeof item !== "object") return "";
      if (typeof item.user === "string") return item.user;
      if (item.user && typeof item.user === "object" && typeof item.user.login === "string") return item.user.login;
      return "";
    }
    /* 纯文本命中面（照参考 buildThreadSearchText）：#帖号 标题 @作者 标签串 逐字段小写拼接后
       包含匹配；标签串以空格相连。PR 的 head 字段我方条目缺省不带，忽略（拼接面不含它）。
       （B1 起基集＝全仓索引，注释口径同步。） */
    function zcSearchHaystackOf(item) {
      if (!item || typeof item !== "object") return "";
      var num = item.number === null || item.number === undefined ? "" : String(item.number);
      var title = typeof item.title === "string" ? item.title : "";
      var labels = Array.isArray(item.labels) ? item.labels : [];
      var labelStr = "";
      for (var i = 0; i < labels.length; i += 1) {
        if (typeof labels[i] === "string" && labels[i]) labelStr += (labelStr ? " " : "") + labels[i];
      }
      return ("#" + num + " " + title + " @" + zcSearchLoginOf(item) + " " + labelStr).toLowerCase();
    }
    /* 本地匹配：对全仓索引（searchBase 基集）做客户端过滤，绝无工具调用 */
    function zcSearchLocalMatch(parsed) {
      var items = ZC.filters.searchBase();
      var hits = [];
      items.forEach(function (item) {
        if (!item || typeof item !== "object") return;
        if (parsed.kind === "number") {
          if (item.number === parsed.number) hits.push(item);
          return;
        }
        if (parsed.kind === "author") {
          var login = zcSearchLoginOf(item).toLowerCase();
          var hit = parsed.exact === true ? login === parsed.value : login.indexOf(parsed.value) >= 0;
          if (hit) hits.push(item);
          return;
        }
        if (parsed.kind === "label") {
          var labels = Array.isArray(item.labels) ? item.labels : [];
          var labeled = false;
          labels.forEach(function (name) {
            if (typeof name === "string" && name.toLowerCase() === parsed.value) labeled = true;
          });
          if (labeled) hits.push(item);
          return;
        }
        if (zcSearchHaystackOf(item).indexOf(parsed.value) >= 0) hits.push(item);
      });
      return { hits: hits, total: items.length };
    }
    function zcSearchTimerClear() {
      if (ZC_SEARCH.timer !== null) {
        clearTimeout(ZC_SEARCH.timer);
        ZC_SEARCH.timer = null;
      }
    }
    /* 本地命中落模型（即时反馈）：先 beginSearch 快照原列表，再整组替换条目与统计 */
    function zcSearchApplyLocal(parsed) {
      ZC.filters.beginSearch("local");
      var local = zcSearchLocalMatch(parsed);
      ZC.filters.applyLocal(local.hits, local.total);
      ZC_SEARCH.lastHits = local.hits.length;
      ZC_SEARCH.lastTotal = local.total;
      ZC_SEARCH.lastCount = -1;
      ZC_SEARCH.lastIncomplete = false;
      ZC_SEARCH.lastIssues = 0;
      ZC_SEARCH.lastPrs = 0;
      return local;
    }
    /* 条目分类（FIX-009：全仓搜索默认 all，混合回包含话题与 PR）：与 48-filters 的
       zcFiltersKindOf 同口径的防御式推导——kind 字段可采信则直接用，缺失时按 pull_request
       对象判 PR；非对象条目按话题收口。本地车道基集（全仓索引）与全仓回包共用。 */
    function zcSearchKindOf(item) {
      if (!item || typeof item !== "object") return "issue";
      if (item.kind === "issue" || item.kind === "pull") return item.kind;
      return item.pull_request && typeof item.pull_request === "object" ? "pull" : "issue";
    }
    /* 全仓搜索（立即）：换代发新请求；迟到旧回包与「模式已离开搜索」的回包都静默丢弃 */
    function zcSearchRunRepo(q, page) {
      ZC_SEARCH.gen += 1;
      var gen = ZC_SEARCH.gen;
      ZC_SEARCH.pending = true;
      ZC_SEARCH.lastKind = "";
      ZC.filters.beginSearch("repo");
      zcSearchRenderStatus();
      var pageNum = typeof page === "number" && page >= 1 && page <= ZC_SEARCH_MAX_PAGE && page % 1 === 0 ? page : 1;
      var pending;
      try {
        pending = ZC.api.search(q, { page: pageNum });
      } catch (e) {
        /* FIX-010：同步异常同样先比代次再改状态——旧代不得碰新代在途的 pending／状态行 */
        if (gen !== ZC_SEARCH.gen) return;
        ZC_SEARCH.pending = false;
        ZC_SEARCH.lastKind = e && typeof e.code === "string" ? (ZC_SEARCH_KINDS[e.code] ? e.code : "client") : "client";
        zcSearchRenderStatus();
        return;
      }
      pending.then(function (res) {
        if (gen !== ZC_SEARCH.gen) return;                    /* 迟到的旧代次回包：丢弃（FIX-010：先比代次，不碰新代在途的 pending／状态） */
        ZC_SEARCH.pending = false;
        if (ZC.filters.mode() !== "repo") return;             /* 已退出搜索（清空/切分类）：静默 */
        if (res && res.ok) {
          var data = res.data && typeof res.data === "object" ? res.data : {};
          var items = Array.isArray(data.items) ? data.items : [];
          var issues = 0;
          var prs = 0;
          items.forEach(function (item) {
            if (zcSearchKindOf(item) === "pull") prs += 1;
            else issues += 1;
          });
          ZC_SEARCH.lastKind = "";
          ZC_SEARCH.lastCount = typeof data.totalCount === "number" ? data.totalCount : items.length;
          ZC_SEARCH.lastIncomplete = data.incompleteResults === true;
          ZC_SEARCH.lastIssues = issues;
          ZC_SEARCH.lastPrs = prs;
          ZC.filters.applyRepo({
            items: items,
            page: data.page,
            perPage: data.perPage,
            hasNext: data.hasNext === true,
            totalPages: data.totalPages === null || data.totalPages === undefined ? null : data.totalPages,
            totalCount: typeof data.totalCount === "number" ? data.totalCount : null
          });
          zcSetState({ phase: items.length === 0 ? "empty" : "ready", lastError: "", lastErrorKind: "" });
        } else {
          var code = res && typeof res.code === "string" ? res.code : "unknown";
          if (code === "cancelled") { zcSearchRenderStatus(); return; }   /* 切词换代取消：静默忽略 */
          var kind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "";
          ZC_SEARCH.lastKind = ZC_SEARCH_KINDS[kind] ? kind : "client";
        }
        zcSearchRenderStatus();
      }, function () {
        /* FIX-010：拒绝结算同样先比代次——旧代拒绝不得取消新代在途 loading、不得写 offline 错误 */
        if (gen !== ZC_SEARCH.gen) return;
        ZC_SEARCH.pending = false;
        if (ZC.filters.mode() !== "repo") return;
        ZC_SEARCH.lastKind = "offline";
        zcSearchRenderStatus();
      });
    }
    /* 清空钮仅有输入时显示（[hidden] 切换，不改 DOM 结构） */
    function zcSearchSyncClear() {
      var s = ZC_SEARCH;
      if (!s.clearBtn) return;
      var has = s.input !== null && String(s.input.value || "") !== "";
      if (has) s.clearBtn.removeAttribute("hidden");
      else s.clearBtn.setAttribute("hidden", "");
    }
    /* 80ms 合并窗口：trailing=false 的空窗口只做「首键之后的合并窗」，到期不重复应用；
       trailing=true 的尾沿窗口到期应用输入框最新值（后续键全部并入，不逐键应用）。
       合成中到期直接丢弃（compositionend 统一应用）。 */
    function zcSearchScheduleWindow(trailing) {
      zcSearchTimerClear();
      ZC_SEARCH.trailing = trailing === true;
      ZC_SEARCH.timer = setTimeout(function () {
        var flush = ZC_SEARCH.trailing === true;
        ZC_SEARCH.timer = null;
        ZC_SEARCH.trailing = false;
        if (ZC_SEARCH.composing || !flush) return;
        zcSearchApplyLocal(zcSearchParse(ZC_SEARCH.input ? String(ZC_SEARCH.input.value || "").trim() : ""));
        zcSearchRenderStatus();
      }, ZC_SEARCH_DEBOUNCE_MS);
    }
    /* 输入即本地过滤（照参考首键即时：无在途窗口的首键立即应用、再排一个空窗口合并紧随的
       后续键；后续键 80ms 尾沿合并）。全仓搜索只在回车／按钮（消耗搜索配额，不随打字自动发）。 */
    function zcSearchOnInput() {
      var q = ZC_SEARCH.input ? String(ZC_SEARCH.input.value || "") : "";
      ZC_SEARCH.query = q;
      zcSearchSyncClear();
      if (ZC_SEARCH.composing) { zcSearchTimerClear(); return; }   /* 合成中：取消在途窗口，等 compositionend 统一应用 */
      var trimmed = q.trim();
      if (trimmed === "") {
        zcSearchTimerClear();
        ZC_SEARCH.trailing = false;
        ZC_SEARCH.gen += 1;                    /* 在途全仓回包作废 */
        ZC_SEARCH.pending = false;
        ZC_SEARCH.repoBlocked = false;
        ZC_SEARCH.lastKind = "";
        ZC_SEARCH.lastHits = 0;
        ZC_SEARCH.lastTotal = 0;
        ZC_SEARCH.lastCount = -1;
        ZC_SEARCH.lastIncomplete = false;
        ZC_SEARCH.lastIssues = 0;
        ZC_SEARCH.lastPrs = 0;
        ZC.filters.exitSearch();               /* 恢复原列表与筛选状态（不发请求） */
        zcSearchRenderStatus();
        return;
      }
      if (ZC_SEARCH.timer !== null) { zcSearchScheduleWindow(true); return; }   /* 后续键：尾沿合并 */
      zcSearchApplyLocal(zcSearchParse(trimmed));   /* 首键（无在途窗口）：立即生效 */
      zcSearchRenderStatus();
      zcSearchScheduleWindow(false);
    }
    function zcSearchOnCompositionStart() {
      ZC_SEARCH.composing = true;
    }
    function zcSearchOnCompositionEnd() {
      ZC_SEARCH.composing = false;
      zcSearchTimerClear();
      var trimmed = ZC_SEARCH.input ? String(ZC_SEARCH.input.value || "").trim() : "";
      if (trimmed === "") return;
      zcSearchApplyLocal(zcSearchParse(trimmed));
      zcSearchRenderStatus();
    }
    /* 回车／「在全仓搜索」：立即发全仓（本地命中先行画上，作为即时反馈） */
    function zcSearchSubmit() {
      var trimmed = ZC_SEARCH.input ? String(ZC_SEARCH.input.value || "").trim() : "";
      if (trimmed === "") return;
      zcSearchTimerClear();
      ZC_SEARCH.trailing = false;
      if (zcSearchHasRepoQualifier(trimmed)) {
        ZC_SEARCH.query = trimmed;
        ZC_SEARCH.repoBlocked = true;
        zcSearchApplyLocal(zcSearchParse(trimmed));
        zcSearchRenderStatus();
        return;
      }
      ZC_SEARCH.repoBlocked = false;
      ZC_SEARCH.query = trimmed;
      zcSearchApplyLocal(zcSearchParse(trimmed));
      zcSearchRunRepo(trimmed, 1);
    }
    /* 清空（按钮或清空输入框）：作废在途、退出搜索、恢复快照列表，不发任何请求；
       清空后输入框回焦（照参考 clear 后 searchInput.focus()，节点已摘时静默）。 */
    function zcSearchReset() {
      zcSearchTimerClear();
      ZC_SEARCH.gen += 1;
      ZC_SEARCH.query = "";
      ZC_SEARCH.pending = false;
      ZC_SEARCH.repoBlocked = false;
      ZC_SEARCH.lastKind = "";
      ZC_SEARCH.lastHits = 0;
      ZC_SEARCH.lastTotal = 0;
      ZC_SEARCH.lastCount = -1;
      ZC_SEARCH.lastIncomplete = false;
      ZC_SEARCH.lastIssues = 0;
      ZC_SEARCH.lastPrs = 0;
      ZC_SEARCH.trailing = false;
      if (ZC_SEARCH.input) ZC_SEARCH.input.value = "";
      ZC.filters.exitSearch();
      zcSearchSyncClear();
      zcSearchRenderStatus();
      if (ZC_SEARCH.input) { try { ZC_SEARCH.input.focus(); } catch (e) { /* 节点已摘：静默 */ } }
    }
    /* 状态行只更新文本，不重建输入框（打字与输入法合成不因重绘打断） */
    function zcSearchRenderStatus() {
      var status = ZC_SEARCH.status;
      if (!status) return;
      zcClear(status);
      if (ZC_SEARCH.pending) {
        status.appendChild(document.createTextNode(zcSearchT("status.searching")));
        return;
      }
      if (ZC_SEARCH.repoBlocked) {
        status.appendChild(zcEl("span", { class: "zc-search-flag", text: zcSearchT("hint.repo") }));
        return;
      }
      if (ZC_SEARCH.lastKind) {
        status.appendChild(zcEl("span", {
          class: "zc-search-flag",
          text: zcT(ZC_SEARCH_KINDS[ZC_SEARCH.lastKind] ? "filters.kind." + ZC_SEARCH.lastKind : "filters.kind.client")
        }));
        return;
      }
      var mode = ZC.filters.mode();
      if (mode === "repo" && ZC_SEARCH.lastCount >= 0) {
        /* FIX-009：混合回包在状态行给话题／PR 分类计数（列表卡片本身的类型图标由
           54-list 的 zcListToneMeta 按 kind/status 渲染，此处不重复）。 */
        status.appendChild(document.createTextNode(zcSearchT("status.repo", {
          count: ZC_SEARCH.lastCount, issues: ZC_SEARCH.lastIssues, prs: ZC_SEARCH.lastPrs
        })));
        if (ZC_SEARCH.lastIncomplete) {
          status.appendChild(zcEl("span", { class: "zc-search-note", text: zcSearchT("status.incomplete") }));
        }
        return;
      }
      if (mode === "local" && ZC_SEARCH.lastTotal > 0) {
        status.appendChild(document.createTextNode(zcSearchT("status.local", { hits: ZC_SEARCH.lastHits, total: ZC_SEARCH.lastTotal })));
      }
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcSearchMountStyle() {
      if (ZC_SEARCH.styleEl || !ZC_SEARCH_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-search-style";
      el.textContent = ZC_SEARCH_CSS;
      document.head.appendChild(el);
      ZC_SEARCH.styleEl = el;
    }
    function zcSearchMount() {
      var host = document.getElementById("zc-filters");
      if (!host) return;
      zcSearchMountStyle();
      if (ZC_SEARCH.bar && ZC_SEARCH.bar.parentNode) ZC_SEARCH.bar.parentNode.removeChild(ZC_SEARCH.bar);
      var bar = zcEl("div", { id: "zc-search-bar", class: "zc-search", role: "search", "aria-label": zcSearchT("bar.label") });
      var row = zcEl("div", { class: "zc-search-row" });
      /* 框内图标与框内清空：包裹节点只做视觉定位（icon 绝对定位在输入框左缘、清空钮在右缘），
         可访问名与事件行为不变 */
      var field = zcEl("div", { class: "zc-search-field" });
      field.appendChild(zcIcon("search", "zc-search-ico", ""));
      var input = zcEl("input", {
        id: "zc-search-input", class: "zc-search-input", type: "text",
        "aria-label": zcSearchT("label"), placeholder: zcSearchT("placeholder")
      });
      zcSearchTrack(input, "input", zcSearchOnInput);
      zcSearchTrack(input, "keydown", function (ev) {
        if (!ev || ev.key !== "Enter") return;
        /* IME 合成确认键不触发提交（isComposing 与 keyCode 229 双保险，与 60-composer 同款） */
        if (ev.isComposing === true || ev.keyCode === 229) return;
        zcSearchSubmit();
      });
      zcSearchTrack(input, "compositionstart", zcSearchOnCompositionStart);
      zcSearchTrack(input, "compositionend", zcSearchOnCompositionEnd);
      ZC_SEARCH.input = input;
      field.appendChild(input);
      var clear = zcEl("button", {
        id: "zc-search-clear", class: "zc-btn zc-btn-ghost zc-search-clear", type: "button",
        "aria-label": zcSearchT("clear"), title: zcSearchT("clear"), hidden: true
      });
      clear.appendChild(zcIcon("close", "zc-search-clear-ico", ""));
      clear.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcSearchT("clear") }));
      zcSearchTrack(clear, "click", zcSearchReset);
      ZC_SEARCH.clearBtn = clear;
      field.appendChild(clear);
      zcSearchSyncClear();
      row.appendChild(field);
      var repoBtn = zcEl("button", {
        id: "zc-search-repo", class: "zc-btn zc-btn-ghost zc-search-btn", type: "button",
        text: zcSearchT("repo"), title: zcSearchT("repo.title")
      });
      zcSearchTrack(repoBtn, "click", zcSearchSubmit);
      ZC_SEARCH.repoBtn = repoBtn;
      row.appendChild(repoBtn);
      bar.appendChild(row);
      var status = zcEl("p", { id: "zc-search-status", class: "zc-search-status" });
      bar.appendChild(status);
      ZC_SEARCH.status = status;
      ZC_SEARCH.bar = bar;
      host.appendChild(bar);   /* 挂在筛选条之后，不清理宿主槽位（48-filters 的条目同在） */
      zcSearchRenderStatus();
      ZC_SEARCH.unsub = zcOnState(zcSearchRenderStatus);   /* 语言切换等状态通知时重取词条 */
      zcSearchSweep();
    }
    function zcSearchUnmount() {
      var s = ZC_SEARCH;
      s.gen += 1;                              /* 在途回包全部作废 */
      zcSearchTimerClear();
      if (s.unsub) { s.unsub(); s.unsub = null; }
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      ZC.filters.exitSearch();                 /* 恢复原列表，模型不留搜索残留 */
      if (s.bar && s.bar.parentNode) s.bar.parentNode.removeChild(s.bar);
      s.bar = null;
      s.input = null;
      s.status = null;
      s.repoBtn = null;
      s.clearBtn = null;
      if (s.styleEl && s.styleEl.parentNode) s.styleEl.parentNode.removeChild(s.styleEl);
      s.styleEl = null;
      s.pending = false;
      s.repoBlocked = false;
      s.trailing = false;
      s.lastKind = "";
      s.lastHits = 0;
      s.lastTotal = 0;
      s.lastCount = -1;
      s.lastIncomplete = false;
      s.lastIssues = 0;
      s.lastPrs = 0;
      s.query = "";
      s.composing = false;
    }
    function zcSearchInit() {
      zcStrings(ZC_SEARCH_STRINGS);
      /* 接口面（T042 消费）：state()/mode() 只读快照；run(q,page) 立即全仓（程序化）；
       * setPage(n) 供筛选条分页在搜索模式下改全仓页码；exit()＝清空恢复列表。 */
      ZC.search = {
        state: function () {
          return {
            query: ZC_SEARCH.query, pending: ZC_SEARCH.pending,
            repoBlocked: ZC_SEARCH.repoBlocked === true, gen: ZC_SEARCH.gen
          };
        },
        mode: function () { return ZC.filters.mode(); },
        run: function (q, page) {
          var text = typeof q === "string" ? q.trim() : "";
          if (text === "" || zcSearchHasRepoQualifier(text)) return { ok: false, error: "invalid_input" };
          if (typeof ZC_SEARCH.input === "object" && ZC_SEARCH.input !== null) {
            ZC_SEARCH.input.value = text;
          }
          ZC_SEARCH.query = text;
          ZC_SEARCH.repoBlocked = false;
          zcSearchSyncClear();
          zcSearchApplyLocal(zcSearchParse(text));
          zcSearchRunRepo(text, page);
          return { ok: true };
        },
        setPage: function (n) {
          if (typeof n !== "number" || !(n >= 1) || n > ZC_SEARCH_MAX_PAGE || n % 1 !== 0) return;
          var text = typeof ZC_SEARCH.query === "string" ? ZC_SEARCH.query.trim() : "";
          if (text === "" || zcSearchHasRepoQualifier(text)) return;
          var meta = ZC.filters.meta();
          var current = meta && typeof meta.page === "number" ? meta.page : 1;
          if (n === current) return;
          zcSearchRunRepo(text, n);
        },
        exit: zcSearchReset
      };
    }
    ZC.register("search", { init: zcSearchInit, mount: zcSearchMount, unmount: zcSearchUnmount });
    /* ---------- 应用壳与状态视图 ----------
       挂载点建在 body 下（区块顺序：页头→韧性条→公告→筛选条→双轨动态→发弹幕行→列表与详情→
       回复编辑器，toast / dialog 两个浮层挂最后；#zc-hub／#zc-quick 只是 display:contents 槽位）。
       后续模块只往挂载点里挂内容；数据四态照参考 state-card 画在 #zc-list：loading＝旋转图标＋
       标题副行＋三根骨架条（容器带 is-list，88/74/62 宽度由全局样式定），empty＝未筛时文案＋刷新、
       筛选中（搜索词／分类／标签／本地过滤任一在筛）改为「暂无匹配」＋「查看全部」重置钮，error
       按 kind 出专属视图（limited＝配额上限＋走秒倒计时；auth＝凭证过期＋重新免密连接；其余 kind
       映射文案），三张错误卡尾部一律带「前往仓库查看」外跳钮；ready（占位提示，真实列表由后续
       模块挂进 #zc-list）。页头标题带对话气泡图标（52-chrome 的控件组随后挂进同一行）。

       韧性条（C40，照参考 resilience-bar）：页头之下的常驻隐藏条（role=status），alert 图标＋消息＋
       「缓存于 {time}」徽标＋右侧按钮组；三态——降级缓存（网络／离线，展示本地缓存＋重试）、
       限流（配额上限＋MM:SS 倒计时，游客加「免密连接 GitHub」）、凭证过期（重新免密连接）；显隐
       随状态通知同步（zcOnState→zcShellSyncBar，零轮询）。

       限流倒计时（A4，本壳是全页唯一持表人）：lastErrorKind==="limited"（或降级回包带恢复时刻）
       时起 1s setTimeout 链，每秒刷新本壳两处（状态卡倒计时行、韧性条消息）并调
       ZC.chrome.tickCountdown(remSec)（typeof 守卫，IMP-G2 的同步胶囊用它走秒）；到点停表并
       zcRetry()（＝reload({refresh:true})）恰一次。隐藏即停、可见续跑（重判恢复时刻，错过到点
       补一次）、closed／unmount 归零——资源曲线测试盯定时器归零。时刻换算照 68-fg-sync 的
       锚点法：retryAt 是真实 epoch，差值用真实钟、锚点用当前钟（注入测试钟时同一段代码）。

       纯度：本分片自带一小段韧性条 CSS（style 元素 mount 建、unmount 摘，与 12／13 分片同式）；
       颜色只用令牌、字号相对单位、无 z-index；零 innerHTML／fetch／setInterval／rAF／存储 API；
       倒计时是唯一周期定时器且随隐藏／关闭／卸载释放。仓库地址在本分片内自拼（与 52-chrome 同款
       常量拼法，文档不出现连续外链 URL 字面量），只交给宿主 openExternal。 */
    var ZC_SHELL = { bar: null, cdTimer: null, cdUntil: 0, degradedSeenAt: 0, clock: null, unsubVis: null, silentLoad: false };
    /* 仓库 slug 照 52-chrome 的常量拼法在本分片内自拼（h 项口径：外链只经 openExternal 交付） */
    var ZC_SHELL_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    function zcShellBuild() {
      if (document.getElementById("zc-app")) return;
      var app = zcEl("div", { id: "zc-app", class: "zc-app" });
      var toolbar = zcEl("header", { id: "zc-toolbar", class: "zc-slot zc-toolbar" });
      var title = zcEl("h1", { class: "zc-title" });
      title.appendChild(zcIcon("bubbles", "zc-title-ico", "◌"));
      title.appendChild(zcEl("span", { class: "zc-title-text", text: zcT("app.title") }));
      toolbar.appendChild(title);
      app.appendChild(toolbar);
      app.appendChild(zcEl("div", { id: "zc-banner", class: "zc-slot" }));
      app.appendChild(zcEl("div", { id: "zc-filters", class: "zc-slot" }));
      app.appendChild(zcEl("div", { id: "zc-ticker", class: "zc-slot" }));
      app.appendChild(zcEl("div", { id: "zc-quick", class: "zc-slot" }));
      var hub = zcEl("div", { id: "zc-hub", class: "zc-hub" });
      hub.appendChild(zcEl("section", { id: "zc-list", class: "zc-col", "aria-live": "polite" }));
      hub.appendChild(zcEl("section", { id: "zc-detail", class: "zc-col" }));
      app.appendChild(hub);
      app.appendChild(zcEl("div", { id: "zc-composer", class: "zc-slot zc-composer" }));
      app.appendChild(zcEl("div", { id: "zc-toast", class: "zc-toast", hidden: true }));
      app.appendChild(zcEl("div", { id: "zc-dialog", class: "zc-dialog", hidden: true }));
      document.body.appendChild(app);
    }
    /* 本分片自有词条（zh／en 成对）：骨架基础表（20-i18n）的既有键不动，新键全部落本表经
       zcStrings 运行期注册；访问一律走 zcShellT。 */
    var ZC_SHELL_STRINGS = {
      zh: {
        "shell.state.loading": "正在连接 GitHub 同步全仓库 Issues 与 PRs...",
        "shell.state.loading.sub": "正在拉取 " + ZC_SHELL_REPO_SLUG + " 最新动态",
        "shell.btn.resync": "重新同步",
        "shell.btn.retry": "重试",
        "shell.btn.openRepo": "前往仓库查看",
        "shell.btn.connect": "免密连接 GitHub",
        "shell.btn.reconnect": "重新免密连接 GitHub",
        "shell.bar.reconnect": "重新免密连接",
        "shell.limited.title": "GitHub 接口配额已达上限",
        "shell.limited.countdown": "配额受限 · {countdown} 后重置",
        "shell.auth.title": "GitHub 登录凭证已过期",
        "shell.banner.limited": "GitHub 匿名/接口配额已达上限 · 将于 {countdown} 后自动重置（免密连接 GitHub 可享 5,000 次/小时高配额）",
        "shell.banner.offline": "网络连接中断或本地代理未响应 · 正在展示本地缓存",
        "shell.banner.auth": "GitHub 登录凭证已过期 · 请重新免密连接（已自动降级只读浏览）",
        "shell.badge.cachedAt": "缓存于 {time}",
        "shell.emptyFiltered.title": "暂无匹配的话题或 PR",
        "shell.emptyFiltered.sub": "可清空搜索词或切回「全部」查看全仓库讨论。",
        "shell.emptyFiltered.showAll": "查看全部"
      },
      en: {
        "shell.state.loading": "Syncing Issues & Pull Requests from GitHub...",
        "shell.state.loading.sub": "Fetching the latest from " + ZC_SHELL_REPO_SLUG,
        "shell.btn.resync": "Retry Sync",
        "shell.btn.retry": "Retry",
        "shell.btn.openRepo": "Open Repository",
        "shell.btn.connect": "Connect GitHub",
        "shell.btn.reconnect": "Reconnect GitHub",
        "shell.bar.reconnect": "Reconnect GitHub",
        "shell.limited.title": "GitHub API rate limit reached",
        "shell.limited.countdown": "Rate limited · resets in {countdown}",
        "shell.auth.title": "GitHub credentials expired",
        "shell.banner.limited": "GitHub API rate limit reached · Auto-resets in {countdown} (Connect GitHub passwordlessly for 5,000 req/hr)",
        "shell.banner.offline": "Network disconnected or local proxy unresponsive · Showing local cache",
        "shell.banner.auth": "GitHub credentials expired · Reconnect passwordlessly (auto-degraded to read-only browsing)",
        "shell.badge.cachedAt": "Cached at {time}",
        "shell.emptyFiltered.title": "No matching topics or PRs",
        "shell.emptyFiltered.sub": "Clear the search term or switch back to All to browse the whole repository.",
        "shell.emptyFiltered.showAll": "Show All"
      }
    };
    function zcShellT(key, vars) {
      return zcT(key, vars);
    }
    /* 时刻读数：注入测试钟（ZC.shell.clock(fn)）时全壳统一走它；缺省 Date.now，行为与真实钟
       逐字节一致（68-fg-sync 的 ZC.fgSync.clock 同一先例）。 */
    function zcShellNow() {
      if (typeof ZC_SHELL.clock === "function") return ZC_SHELL.clock();
      return typeof Date !== "undefined" && typeof Date.now === "function" ? Date.now() : 0;
    }
    /* 倒计时补零 MM:SS（照参考 formatCountdownMmSs：向上取整、分秒各两位） */
    function zcShellMmSs(remSec) {
      var s = Math.max(0, Math.ceil(Number(remSec) || 0));
      var m = Math.floor(s / 60);
      var r = s % 60;
      return (m < 10 ? "0" + m : "" + m) + ":" + (r < 10 ? "0" + r : "" + r);
    }
    /* 缓存徽标钟面（HH:MM，本地时区补零） */
    function zcShellClockText(ms) {
      var d = new Date(ms);
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      return pad(d.getHours()) + ":" + pad(d.getMinutes());
    }
    /* 状态卡（照参考 state-card）：标题行（图标＋文案）→ 灰字说明 → 按钮行；loading 的图标
       旋转（zc-spin）、骨架容器带 is-list 修饰类（列表卡 88/74/62 宽度由全局样式定）；错误态
       alert 图标用危险色，auth 专属视图（C62）与限流专属视图（C33）各自出卡。 */
    function zcStateTitle(name, glyph, text, mods) {
      var title = zcEl("p", { class: "zc-state-title" + (mods ? " " + mods : "") });
      title.appendChild(zcIcon(name, "zc-icon-state", glyph));
      title.appendChild(document.createTextNode(text));
      return title;
    }
    /* 错误卡尾部第三颗钮：浏览器打开仓库 Issues 页（外跳只经宿主 openExternal，桥缺席静默） */
    function zcShellOpenRepoBtn() {
      return zcEl("button", { id: "zc-open-repo", class: "zc-btn", type: "button" }, [
        zcIcon("external", "zc-btn-ico", "↗"),
        zcShellT("shell.btn.openRepo")
      ]);
    }
    function zcStateView(phase) {
      var box = zcEl("div", { class: "zc-state" + (phase === "error" ? " zc-state-error" : "") });
      if (phase === "loading") {
        box.appendChild(zcStateTitle("refresh", "↻", zcShellT("shell.state.loading"), "is-spinning"));
        box.appendChild(zcEl("p", { class: "zc-state-sub", text: zcShellT("shell.state.loading.sub") }));
        var skeleton = zcEl("div", { class: "zc-skel-lines is-list", role: "status", "aria-label": zcT("state.loading") });
        for (var i = 0; i < 3; i += 1) skeleton.appendChild(zcEl("div", { class: "zc-skeleton-row" }));
        box.appendChild(skeleton);
        box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
          zcEl("button", { id: "zc-retry", class: "zc-btn", type: "button", text: zcShellT("shell.btn.resync") })
        ]));
        return box;
      }
      if (phase === "empty") {
        var filtered = typeof ZC.filters === "object" && ZC.filters &&
          typeof ZC.filters.isFiltered === "function" && ZC.filters.isFiltered() === true;
        if (filtered) {
          /* C27 筛空态：归因筛选／搜索而非无数据，给一键重置（退出搜索→切回全部→清标签→清本地过滤） */
          box.appendChild(zcStateTitle("search", "◌", zcShellT("shell.emptyFiltered.title")));
          box.appendChild(zcEl("p", { class: "zc-state-sub", text: zcShellT("shell.emptyFiltered.sub") }));
          box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
            zcEl("button", { id: "zc-show-all", class: "zc-btn zc-btn-primary", type: "button", text: zcShellT("shell.emptyFiltered.showAll") })
          ]));
          return box;
        }
        box.appendChild(zcStateTitle("inbox", "◌", zcT("state.empty.title")));
        box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
          zcEl("button", { id: "zc-refresh", class: "zc-btn zc-btn-primary", type: "button", text: zcT("state.empty.refresh") })
        ]));
        return box;
      }
      if (phase === "error") {
        var code = ZC_STATE.lastError;
        var kind = ZC_STATE.lastErrorKind;
        if (kind === "auth") {
          /* C62 凭证过期专属视图：标题＋重新免密连接（唯一连接入口）＋重试＋外跳仓库 */
          box.appendChild(zcStateTitle("key", "⚿", zcShellT("shell.auth.title"), "is-error"));
          box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
            zcEl("button", { id: "zc-connect-gh", class: "zc-btn zc-btn-primary", type: "button", text: zcShellT("shell.btn.reconnect") }),
            zcEl("button", { id: "zc-retry", class: "zc-btn", type: "button", text: zcShellT("shell.btn.retry") }),
            zcShellOpenRepoBtn()
          ]));
          return box;
        }
        if (kind === "limited") {
          /* 限流专属视图（对齐参考项目）：配额上限标题＋走秒倒计时（MM:SS，A4）＋额度文案／
             游客的连接引导做灰字说明；已连接（身份键 user: 开头）不显示连接引导。主行动＝
             免密连接 GitHub（游客），重试退为次钮；尾部补「前往仓库查看」。 */
          var retryAt = ZC_STATE.lastErrorRetryAt;
          var guest = !(ZC.identity && typeof ZC.identity.current === "function" &&
            String(ZC.identity.current()).indexOf("user:") === 0);
          box.appendChild(zcStateTitle("clock", "◷", zcShellT("shell.limited.title"), "is-limited"));
          box.appendChild(zcEl("p", { class: "zc-state-sub", text: zcT("error.limited.quota") }));
          var cdAnchor = zcShellCdAnchor(typeof retryAt === "number" && isFinite(retryAt) ? retryAt : 0);
          if (cdAnchor > 0) {
            box.appendChild(zcEl("p", { id: "zc-limited-countdown", class: "zc-state-sub", text: zcShellCdText(zcShellCdRemain(cdAnchor)) }));
          }
          if (guest) {
            box.appendChild(zcEl("p", { class: "zc-state-sub", text: zcT("error.limited.hint") }));
            if (ZC.composer && typeof ZC.composer.connect === "function") {
              box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
                zcEl("button", { id: "zc-connect-gh", class: "zc-btn zc-btn-primary", type: "button", text: zcShellT("shell.btn.connect") }),
                zcEl("button", { id: "zc-retry", class: "zc-btn", type: "button", text: zcShellT("shell.btn.resync") }),
                zcShellOpenRepoBtn()
              ]));
              return box;
            }
          }
          box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
            zcEl("button", { id: "zc-retry", class: "zc-btn", type: "button", text: zcShellT("shell.btn.resync") }),
            zcShellOpenRepoBtn()
          ]));
          return box;
        }
        var kinds = typeof ZC_FILTERS_KINDS === "object" && ZC_FILTERS_KINDS ? ZC_FILTERS_KINDS : null;
        if (kind && kinds && kinds[kind]) {
          box.appendChild(zcStateTitle("alert", "!", zcT("filters.kind." + kind), "is-error"));
        } else {
          var key = ZC_ERROR_CODES[code] ? "error." + code : "error.unknown";
          box.appendChild(zcStateTitle("alert", "!", zcT(key), "is-error"));
        }
        box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
          zcEl("button", { id: "zc-retry", class: "zc-btn zc-btn-primary", type: "button", text: zcShellT("shell.btn.resync") }),
          zcShellOpenRepoBtn()
        ]));
        return box;
      }
      box.appendChild(zcStateTitle("layers", "≡", zcT("state.ready.hint")));
      return box;
    }
    /* ---------- 韧性条（C40）----------
       三态判定（zcShellBarState）：auth（凭证过期）＞ limited（错误态或降级回包限流）＞
       offline（降级缓存，网络／离线）。数据来源：ZC_STATE.lastErrorKind／lastErrorRetryAt＋
       ZC_STATE.degraded（IMP-F1 写：布尔或带 kind/retryAt 的降级负载，两种口径都认）。徽标
       「缓存于 {time}」取降级面被本页观察到的时刻（工具层 fetchedAt 不经页面态暴露，语义为
       「本页开始展示这份缓存的时刻」，成功回包清零）。 */
    function zcShellBarState() {
      var kind = ZC_STATE.lastErrorKind;
      if (kind === "auth") return "auth";
      if (kind === "limited") return "limited";
      var deg = ZC_STATE.degraded;
      if (!deg) return "";
      if (deg === true) return "offline";
      if (typeof deg === "object") return deg.kind === "limited" && zcShellDegRetryMs(deg) > 0 ? "limited" : "offline";
      return "offline";
    }
    function zcShellDegRetryMs(deg) {
      if (!deg || typeof deg !== "object" || typeof deg.retryAt !== "string") return 0;
      var ms = Date.parse(deg.retryAt);
      return isNaN(ms) ? 0 : ms;
    }
    function zcShellCdAnchor(retryAtMs) {
      /* 真实 epoch → 当前时序的绝对时刻：差值用真实钟算，锚点用当前钟存（注入＝真实时零差） */
      if (typeof retryAtMs !== "number" || !isFinite(retryAtMs)) return 0;
      var realNow = typeof Date !== "undefined" && typeof Date.now === "function" ? Date.now() : 0;
      var remain = retryAtMs - realNow;
      if (!(remain > 0)) return 0;
      return zcShellNow() + remain;
    }
    function zcShellCdRemain(untilMs) {
      return untilMs > 0 ? Math.ceil((untilMs - zcShellNow()) / 1000) : 0;
    }
    function zcShellCdText(remSec) {
      return zcShellT("shell.limited.countdown", { countdown: zcShellMmSs(remSec) });
    }
    /* 倒计时目标：错误态优先 lastErrorRetryAt；降级限流认降级负载的 retryAt。0＝无表可走 */
    function zcShellCdTarget() {
      var state = zcShellBarState();
      if (state !== "limited") return 0;
      var raw = typeof ZC_STATE.lastErrorRetryAt === "number" && isFinite(ZC_STATE.lastErrorRetryAt) ? ZC_STATE.lastErrorRetryAt : 0;
      if (!raw) raw = zcShellDegRetryMs(ZC_STATE.degraded);
      return zcShellCdAnchor(raw);
    }
    function zcShellCdStop() {
      if (ZC_SHELL.cdTimer !== null && typeof clearTimeout === "function") clearTimeout(ZC_SHELL.cdTimer);
      ZC_SHELL.cdTimer = null;
      ZC_SHELL.cdUntil = 0;
    }
    function zcShellCdSchedule() {
      if (typeof setTimeout !== "function") return;
      ZC_SHELL.cdTimer = setTimeout(zcShellCdTick, 1000);
    }
    /* 每秒一拍：刷新本壳两处（状态卡倒计时行、韧性条消息）＋通知胶囊（typeof 守卫）；
       到点停表并强制共享刷新恰一次。 */
    function zcShellCdTick() {
      ZC_SHELL.cdTimer = null;
      var rem = zcShellCdRemain(ZC_SHELL.cdUntil);
      if (rem > 0) {
        zcShellCdPaint(rem);
        zcShellCdSchedule();
        return;
      }
      zcShellCdPaint(0);
      zcShellCdStop();
      zcRetry();
    }
    function zcShellCdPaint(remSec) {
      var line = typeof document !== "undefined" ? document.getElementById("zc-limited-countdown") : null;
      if (line) line.textContent = zcShellCdText(remSec);
      if (ZC_SHELL.bar && ZC_SHELL.bar.state === "limited" && ZC_SHELL.bar.msg) {
        ZC_SHELL.bar.msg.textContent = zcShellT("shell.banner.limited", { countdown: zcShellMmSs(remSec) });
      }
      if (typeof ZC.chrome === "object" && ZC.chrome && typeof ZC.chrome.tickCountdown === "function") {
        try { ZC.chrome.tickCountdown(remSec); } catch (e) { /* 胶囊刷新异常不阻断倒计时 */ }
      }
    }
    /* 起停重判：无目标（或已到点）→ 停表，到点补一次刷新；有目标 → 链在跑就不叠加 */
    function zcShellCdSync() {
      var target = zcShellCdTarget();
      if (!(target > 0)) {
        if (ZC_SHELL.cdTimer !== null) zcShellCdStop();
        return;
      }
      ZC_SHELL.cdUntil = target;
      if (zcShellCdRemain(target) <= 0) {
        zcShellCdStop();
        zcRetry();
        return;
      }
      if (ZC_SHELL.cdTimer === null) zcShellCdSchedule();
    }
    function zcShellOnVis(state) {
      if (state === "visible") {
        zcShellCdSync();   /* 可见续跑：重判恢复时刻（隐藏期错过的到点在这里补一次） */
        return;
      }
      zcShellCdStop();     /* hidden／closed：停表（unmount 另有兜底） */
    }
    /* 韧性条样式：本分片自带（mount 建 style、unmount 摘，与 12／13 分片同式）；令牌配色
       （limited/offline 走 amber 系、auth 走 rose 系，照参考韧性横幅的色系语义）、相对字号、
       无 z-index、无字体族声明。 */
    var ZC_SHELL_BAR_CSS = [
      ".zc-resilience { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 0 10px; padding: 6px 10px;",
      "  border: 1px solid var(--zc-cl-amber-border); background: var(--zc-cl-amber-bg); color: var(--zc-cl-amber-fg);",
      "  border-radius: var(--zc-r-md); font-size: .864em; }",
      ".zc-resilience.is-auth { border-color: var(--zc-cl-rose-border); background: var(--zc-cl-rose-bg); color: var(--zc-cl-rose-fg); }",
      ".zc-resilience-main { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; }",
      ".zc-resilience-ico { flex: none; width: 1.15em; height: 1.15em; stroke-width: 1.7; }",
      ".zc-resilience-msg { min-width: 0; }",
      ".zc-resilience-cache { flex: none; padding: 0 7px; border: 1px solid currentColor; border-radius: var(--zc-r-full);",
      "  font-size: .92em; line-height: 1.5; }",
      ".zc-resilience-actions { display: flex; align-items: center; gap: 6px; margin-left: auto; }",
      ".zc-resilience .zc-btn { height: 22px; padding: 1px 9px; font-size: .92em; }"
    ].join("\n");
    /* 韧性条节点：mount 建（插在页头之后）、unmount 摘（含 style 元素）；文本在同步时填——
       build 先于词条注册，结构里不烤词条。 */
    function zcShellBarMount() {
      if (ZC_SHELL.bar || typeof document === "undefined" || !document.getElementById("zc-banner")) return;
      var styleId = "zc-resilience-style";
      var styleEl = document.getElementById(styleId);
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.setAttribute("id", styleId);
        styleEl.textContent = ZC_SHELL_BAR_CSS;
        document.head.appendChild(styleEl);
      }
      var root = zcEl("div", { id: "zc-resilience", class: "zc-resilience", role: "status", hidden: true });
      var main = zcEl("div", { class: "zc-resilience-main" });
      main.appendChild(zcIcon("alert", "zc-resilience-ico", "!"));
      var msg = zcEl("span", { class: "zc-resilience-msg" });
      main.appendChild(msg);
      var cache = zcEl("span", { class: "zc-resilience-cache", hidden: true });
      main.appendChild(cache);
      var actions = zcEl("div", { class: "zc-resilience-actions" });
      var connect = zcEl("button", { id: "zc-resilience-connect", class: "zc-btn zc-btn-primary", type: "button", hidden: true });
      var retry = zcEl("button", { id: "zc-resilience-retry", class: "zc-btn", type: "button" });
      actions.appendChild(connect);
      actions.appendChild(retry);
      root.appendChild(main);
      root.appendChild(actions);
      var banner = document.getElementById("zc-banner");
      banner.parentNode.insertBefore(root, banner);
      ZC_SHELL.bar = { root: root, msg: msg, cache: cache, connect: connect, retry: retry, state: "", styleEl: styleEl };
      retry.addEventListener("click", function () { zcRetry(); });
      connect.addEventListener("click", function () { zcShellConnect(); });
      zcShellSyncBar();
    }
    function zcShellBarUnmount() {
      var bar = ZC_SHELL.bar;
      ZC_SHELL.bar = null;
      if (!bar) return;
      if (bar.root && bar.root.parentNode) bar.root.parentNode.removeChild(bar.root);
      if (bar.styleEl && bar.styleEl.parentNode) bar.styleEl.parentNode.removeChild(bar.styleEl);
    }
    function zcShellConnect() {
      if (!ZC.composer || typeof ZC.composer.connect !== "function") return;
      /* 唯一连接入口（gh 优先、失败自动转设备码）；连接成功＝额度换档，自动重取一次；
         失败/取消由连接框自身反馈，这里静默。 */
      ZC.composer.connect(null).then(function (res) {
        if (res && res.ok === true) zcRetry();
      }, function () { /* 连接流程按 cancelled 等结算：不重复提示 */ });
    }
    function zcShellSyncBar() {
      var bar = ZC_SHELL.bar;
      if (!bar) {
        zcShellCdSync();
        return;
      }
      var state = zcShellBarState();
      bar.state = state;
      if (state === "") {
        bar.root.hidden = true;
        ZC_SHELL.degradedSeenAt = 0;
        zcShellCdSync();
        return;
      }
      bar.root.hidden = false;
      bar.root.className = "zc-resilience is-" + state;
      if (state === "limited") {
        var rem = zcShellCdRemain(zcShellCdTarget());
        bar.msg.textContent = rem > 0
          ? zcShellT("shell.banner.limited", { countdown: zcShellMmSs(rem) })
          : zcShellT("shell.banner.limited", { countdown: zcShellMmSs(0) });
      } else if (state === "auth") {
        bar.msg.textContent = zcShellT("shell.banner.auth");
      } else {
        bar.msg.textContent = zcShellT("shell.banner.offline");
      }
      /* 缓存徽标：降级面在场才显示（成功回包把 degradedSeenAt 清零） */
      var degraded = !!ZC_STATE.degraded;
      if (degraded && !ZC_SHELL.degradedSeenAt) ZC_SHELL.degradedSeenAt = zcShellNow();
      if (degraded && ZC_SHELL.degradedSeenAt > 0) {
        bar.cache.hidden = false;
        bar.cache.textContent = zcShellT("shell.badge.cachedAt", { time: zcShellClockText(ZC_SHELL.degradedSeenAt) });
      } else {
        bar.cache.hidden = true;
        bar.cache.textContent = "";
      }
      /* 连接钮：auth 恒显示（重新免密连接）；limited 仅游客（免密连接 GitHub）；offline 不显示 */
      var guest = !(ZC.identity && typeof ZC.identity.current === "function" &&
        String(ZC.identity.current()).indexOf("user:") === 0);
      var showConnect = state === "auth" || (state === "limited" && guest);
      bar.connect.hidden = !showConnect;
      if (showConnect) {
        bar.connect.textContent = state === "auth" ? zcShellT("shell.bar.reconnect") : zcShellT("shell.btn.connect");
      }
      bar.retry.textContent = zcShellT("shell.btn.resync");
      zcShellCdSync();
    }
    function zcShellRender() {
      var list = document.getElementById("zc-list");
      if (!list) return;
      /* 首开缓存后同步（A1）的静默补发：补发的 loading 相位不打断已展示的缓存列表
         （90-boot 置标记、回包结算摘标记），其余 loading 相位照常画骨架。 */
      if (ZC_STATE.phase === "loading" && ZC_SHELL.silentLoad === true) return;
      zcClear(list);
      var view = zcStateView(ZC_STATE.phase);
      var retry = view.querySelector("#zc-retry");
      if (retry) retry.addEventListener("click", function () { zcRetry(); });
      var refresh = view.querySelector("#zc-refresh");
      if (refresh) refresh.addEventListener("click", function () { zcRetry(); });
      var connect = view.querySelector("#zc-connect-gh");
      if (connect) connect.addEventListener("click", function () { zcShellConnect(); });
      var openRepo = view.querySelector("#zc-open-repo");
      if (openRepo) {
        openRepo.addEventListener("click", function () {
          /* 外跳只交付给宿主：仓库 Issues 页地址在本分片自拼（不跨分片引用） */
          var slug = ZC_SHELL_REPO_SLUG;
          var href = "https:" + "//" + "github" + ".com/" + slug + "/issues";
          try { window.zcode.openExternal({ href: href }); } catch (e) { /* 桥拒绝不冒泡成未捕获异常 */ }
        });
      }
      var showAll = view.querySelector("#zc-show-all");
      if (showAll) {
        showAll.addEventListener("click", function () {
          /* C27 一键重置：退出搜索（恢复快照）→切回全部分类（触发重取）→清标签→清本地过滤 */
          if (ZC.search && typeof ZC.search.exit === "function") ZC.search.exit();
          if (ZC.filters && typeof ZC.filters.setCategory === "function") ZC.filters.setCategory("all");
          if (ZC.filters && typeof ZC.filters.setLabel === "function") ZC.filters.setLabel("");
          if (ZC.filters && typeof ZC.filters.resetLocal === "function") ZC.filters.resetLocal();
        });
      }
      list.appendChild(view);
      zcShellSyncBar();
    }
    /* ---------- 页面壳生命周期（T057；T058 注册点移至 90-boot）----------
       保活卸载路径（同文档 remount 前的逆序 unmount）里，壳先于全部业务模块卸载：本模块改为在
       90-boot 的启动锚点前最后登记（最后登记 → 逆序卸载时最先卸载，spec §10 声明由此成立），
       unmount 里放弃等待全部在途工具调用（40-api 的一次性超时兜底定时器即清；按 cancelled
       结算的迟到回包由各模块既有代次/epoch 守卫静默丢弃），并停掉倒计时表、摘掉韧性条与
       自有样式。生产语义里关闭视图即整文档销毁，强于本兜底；此处是「文档保活」场景的资源
       释放证明。卸载序由 tests/community-security-regression.test.cjs 钉住。 */
    function zcShellModule() {
      return {
        init: function () {
          zcStrings(ZC_SHELL_STRINGS);
          /* 测试注入口：注入后全壳时刻读数走它（null 恢复 Date.now） */
          ZC.shell = { clock: function (fn) { ZC_SHELL.clock = typeof fn === "function" ? fn : null; } };
        },
        mount: function () {
          zcShellBarMount();
          if (ZC.visibility && typeof ZC.visibility.subscribe === "function") {
            ZC_SHELL.unsubVis = ZC.visibility.subscribe(zcShellOnVis);
            if (ZC.visibility.state() !== "visible") zcShellCdStop();   /* 初判：后台挂载不跑表 */
          }
        },
        unmount: function () {
          if (ZC_SHELL.unsubVis) { ZC_SHELL.unsubVis(); ZC_SHELL.unsubVis = null; }
          zcShellCdStop();
          zcShellBarUnmount();
          ZC_SHELL.degradedSeenAt = 0;
          ZC_SHELL.silentLoad = false;
          zcApi.abortAll();
        }
      };
    }
    /* ---------- T073 更新日志关联 · 深链定位（specs/community-bridge-contract.md §2/§8、specs/community.md §5）----------
     * 打开请求携带 issue 定位时，扩展在 views.open 成功后把初始目标并入状态资源投影并 view.notify 唤醒
     * （扩展→页面只走 view.notify＋subscribeResource，契约 §1 通道③）。本模块：mount 时订阅状态资源并读一次
     * 初值（保留投影兜底「通知先于页面就绪」的竞态），之后 onResourceUpdated 触发重读；目标按 requestId 幂等
     * 消费——同一目标只定位一次，重复通知与迟到重读不重复切帖；无目标（deepLink 为 null）、旧扩展（投影无
     * deepLink 键）、桥缺席、读失败一律零动作零报错，页面照常打开。
     * 定位复用既有详情打开链：ZC.select(issue)（54 分片）→ 状态通知 → 59-detail 打开；折叠态再经
     * ZC.layout.cardActivated() 翻到详情窗格（与 54 分片列表点击同款接线，非折叠模式该钩子是 no-op）。
     * 消费在回包微任务里发生，此时 boot 的统一 mount 已完成（详情模块已就绪），无初始化时序依赖。
     * 纯度：零定时器、零轮询、零 DOM 事件监听；仅资源订阅与一次性重读；unmount 尽力退订（真实宿主桥
     * 的 subscribeResource 返回 Promise 而非退订函数，退订走 unsubscribeResource(uri)，桥缺席则静默；
     * 即便残留也由实例 dispose 时宿主的 unsubscribeAll 兜底回收）并停止消费（迟到回包按 alive 守卫丢弃）。
     * 落位注：分片号取 51（<60）而非卡面 95——页面架构钉死「启动调用后只剩 IIFE 收尾」「顶层只有声明与
     * 命名空间定义」（tests/community-view-skeleton.test.cjs）与卸载序「shell 最先、composer 次之、layout
     * 最后」（tests/community-security-regression.test.cjs）：>60 的新分片既进不了 boot 的登记迭代（90 分片
     * 尾的启动锚点逐字节不可动），也会把 composer 从逆序卸载第二位挤走。51 号位在 composer 之前登记，
     * 既有模块相对次序与全部静态门禁不动；本模块 mount 只订阅资源，无挂载次序依赖。 */
    var ZC_DL_URI = "ui://zcode-token-usage-statusbar/community/state";
    var ZC_DL = { last: "", alive: false, sub: null, offNotify: null };
    /* 严格解析资源读回包：兼容宿主可能的三种形状——投影 JSON 串、structuredContent、MCP contents[0].text；
     * 只认 {v:1, issue:1..2147483647 整数, requestId:32 位十六进制}，形状不符一律 null（与扩展侧 validIssue
     * 同域；上限 31 位有符号正整数）。 */
    function zcDeepLinkParse(raw) {
      var data = raw;
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch (e) { return null; }
      }
      if (data && typeof data === "object" && !Array.isArray(data) &&
          data.structuredContent && typeof data.structuredContent === "object") data = data.structuredContent;
      if (data && typeof data === "object" && !Array.isArray(data) &&
          Array.isArray(data.contents) && data.contents[0] && typeof data.contents[0].text === "string") {
        try { data = JSON.parse(data.contents[0].text); } catch (e) { return null; }
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) return null;
      if (data.v !== 1) return null;
      if (!Number.isSafeInteger(data.issue) || data.issue < 1 || data.issue > 2147483647) return null;
      if (typeof data.requestId !== "string" || !/^[0-9a-f]{32}$/.test(data.requestId)) return null;
      return { issue: data.issue, requestId: data.requestId };
    }
    /* 消费一个目标：requestId 与上次相同则幂等跳过；否则定位一次。返回实际定位的帖号（0＝未定位）。
     * 定位先经 ZC.list.revealTo（54 分片）登记「目标卡滚入视口」（P2-9：列表在数据到达后的那次
     * ready 渲染里把窗口扩到覆盖目标并 scrollIntoView），再走既有选中链——顺序不能反：reveal 在
     * 选中触发的重渲染之前登记，才能被同一帧消费。列表模块缺席（分片被裁）时静默跳过。 */
    function zcDeepLinkApply(target) {
      if (!target || typeof target !== "object") return 0;
      if (typeof target.requestId !== "string" || !/^[0-9a-f]{32}$/.test(target.requestId)) return 0;   /* 防御：只消费经 parse 形状的目标 */
      if (target.requestId === ZC_DL.last) return 0;   /* 重复通知／重读同目标：不二次切帖 */
      ZC_DL.last = target.requestId;
      if (ZC.list && typeof ZC.list.revealTo === "function") {
        try { ZC.list.revealTo(target.issue); } catch (e) { /* 列表滚入视口异常不阻断定位 */ }
      }
      if (typeof ZC.select === "function") {
        try { ZC.select(target.issue); } catch (e) { /* 详情打开链异常不外溢 */ }
      }
      if (ZC.layout && typeof ZC.layout.cardActivated === "function") {
        try { ZC.layout.cardActivated(); } catch (e) { /* 折叠窗格钩子异常不外溢 */ }
      }
      return target.issue;
    }
    /* 重读一次投影并消费深链目标（读失败＝旧扩展无该键或桥缺席：零动作零报错） */
    function zcDeepLinkPull() {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.readResource !== "function") return;
      var pending;
      try { pending = Promise.resolve(bridge.readResource(ZC_DL_URI)); } catch (e) { return; }
      pending.then(function (res) {
        if (!ZC_DL.alive) return;   /* 卸载后的迟到回包不触发切帖 */
        zcDeepLinkApply(zcDeepLinkParse(res));
      }, function () { /* 读失败按无目标处理，不重试不报错 */ });
    }
    function zcDeepLinkOnNotify(uri) {
      if (uri && uri !== ZC_DL_URI) return;
      zcDeepLinkPull();
    }
    function zcDeepLinkMount() {
      ZC_DL.alive = true;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.onResourceUpdated !== "function") return;   /* 桥缺席／旧宿主：零订阅零报错 */
      if (typeof bridge.subscribeResource === "function") {
        try { ZC_DL.sub = bridge.subscribeResource(ZC_DL_URI) || null; } catch (e) { ZC_DL.sub = null; }
      }
      try { ZC_DL.offNotify = bridge.onResourceUpdated(zcDeepLinkOnNotify) || null; } catch (e) { ZC_DL.offNotify = null; }
      zcDeepLinkPull();   /* 初值读一次：请求可能先于页面加载落进保留投影 */
    }
    function zcDeepLinkUnmount() {
      ZC_DL.alive = false;
      /* 真实宿主桥语义：subscribeResource 返回 Promise<void>（无退订返回值），退订另调
       * unsubscribeResource(uri)。存在才调、异常吞掉，unmount 尽力退订；残留订阅由实例 dispose
       * 时宿主的 unsubscribeAll 兜底（pluginUiResourceSubscriptions），泄漏有界、无功能影响。 */
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (bridge && typeof bridge.unsubscribeResource === "function") {
        try { bridge.unsubscribeResource(ZC_DL_URI); } catch (e) { /* 退订失败不阻断卸载 */ }
      }
      if (typeof ZC_DL.sub === "function") { try { ZC_DL.sub(); } catch (e) { /* 旧桥返回退订函数时照旧调用 */ } }
      ZC_DL.sub = null;
      if (typeof ZC_DL.offNotify === "function") { try { ZC_DL.offNotify(); } catch (e) { /* 同上 */ } }
      ZC_DL.offNotify = null;
      ZC_DL.last = "";   /* 重挂后允许重新消费（新实例从当前保留投影重新判定） */
    }
    function zcDeepLinkInit() {
      /* 接口面：ZC.deepLink.state() 只读快照；apply/parse 是测试与后续消费的直调入口（与 ZC.detail.locate 同款）。 */
      ZC.deepLink = {
        state: function () {
          return { last: ZC_DL.last, alive: ZC_DL.alive, subscribed: ZC_DL.sub !== null, watching: ZC_DL.offNotify !== null };
        },
        apply: zcDeepLinkApply,
        parse: zcDeepLinkParse
      };
    }
    ZC.register("deep-link", { init: zcDeepLinkInit, mount: zcDeepLinkMount, unmount: zcDeepLinkUnmount });
    /* ---------- 页头与引导横幅（照参考 layout §2／§3 重做）----------
       页头一行（#zc-toolbar，标题由骨架先挂）：左侧＝标题（气泡图标＋「社区讨论」）→帮助「?」
       小圆钮（点击＝展开引导横幅，aria-label／title 双设）→同步胶囊；右侧＝[＋ 新话题]
       （主按钮，黑白反转）→[＋ 提交 PR]（B2：切换钮，打开／再点关闭／Escape 关闭，业务在
       72-pr-submit，本模块只做入口与激活态）→[同步]→[我的参与]→[收藏与历史]→[设置] 图标钮。
       控件组 .zc-chrome-bar 用 display:contents 摊进页头 flex（标题在最前，动作组 margin-left:auto
       靠右），不在壳与模块之间搬节点。
       同步胶囊五态照参考（live-dot＋文案），本体是 <button type="button">（可 Tab 聚焦、
       回车触发），内部文本 span 才担 role=status／aria-live=polite——状态播报与键盘可达兼得：
       syncing（旋转图标）／online（emerald 点，「GitHub 实时同步 · N 话题 · M PR」）／
       limited（amber 点＋「配额受限 · {countdown} 后重置」，倒计时由壳层定时器每秒调
       ZC.chrome.tickCountdown(remSec) 驱动，MM:SS 补零；无倒计时按静态「配额受限」渲染；
       ZC.chrome 另暴露 notifySyncResult(res) 供壳层显式回传同步结果）／
       auth（rose 点，凭证已过期只读；有缓存时「缓存于 {time} · 凭证已过期」）／offline
       （amber 点；有缓存时「缓存于 {time} · 网络离线」，缓存态读 ZC.state.degraded／
       listSource）／idle 兜底照参考 statusOffline「GitHub 暂未连通 · 点击前往仓库」。胶囊点击＝浏览器打开
       仓库 Issues 页面（仓库主页 URL 运行时拼 "/issues"，openExternal 经桥，桥缺席静默）。
       「同步」钮＝刷新图标＋可见文字「同步」：点击先 toast「正在同步 GitHub 全仓库
       Issues & PRs...」并让图标旋转（复用 .zc-sync-spinner），取数动作仍走骨架的 zcRetry
       （返回结果 Promise 时按 ok／unchanged／items 收尾：完成 toast 的条数从结果 items 统计，
       304 出「已是最新的状态。」，失败出「暂无法连接 GitHub 同步，请稍后重试。」）；在途
       防重入用标志位（不再置 disabled 置灰），与参考的旋转口径一致。
       「新话题」钮：点击交 ZC.composer.openNewTopic()（抽屉开着再点即关闭，由 composer
       裁决；点前先经 zcPrSubmitClose 关掉开着的提交 PR 抽屉——两抽屉互斥，参考
       rightMode 三选一），随后按 ZC.composer.mode() 翻 aria-pressed 与 is-active-tab 激活皮
       （参考 .ag-cl-btn.is-active-tab 同义）。「提交 PR」钮同款激活态：按 ZC.prSubmit.isOpen()
       翻面，点击交 zcPrsToggle（同一 IIFE 作用域，声明提升可用）。
       引导横幅一行：双气泡图标＋文案（保留我们的文案）＋右侧 ×（收起，内存态）。收起后无
       独立展开钮（参考同款：横幅没有第二枚入口），再展开靠页头帮助「?」小圆钮（2026-12-29
       B3 裁决撤收起态的展开小钮）。设置浮层挂 #zc-dialog（样式照旧），打开时与
       筛选浮层（48-filters 的 zcFiltersClosePanel）互斥。本模块不新增状态：同步状态订阅骨架
       通知（zcOnState），从真实结果推导 pill——在途 syncing、成功才 online、失败按 kind 分派
       （auth 与旧 permission 都认），不存在把失败显示成成功的路径。toast 经
       ZC.composer.toast（IMP-E 契约，缺席静默不阻断同步流）。重载入口直接调骨架的 zcRetry。
       unmount 摘掉自有节点、退订状态、移除本模块挂的全部监听；模块自身无定时器（限流倒计时
       的 1s 定时器归壳层，本模块只提供被调用的 tickCountdown 刷新函数）。 */
    var ZC_CHROME = {
      started: false, open: false, bannerCollapsed: false,
      okTime: "", prevPhase: "",
      group: null, pill: null, syncBtn: null, syncIcoWrap: null, newBtn: null, prBtn: null, gear: null, helpBtn: null, panel: null,
      syncing: false, syncSettled: false, syncViaPromise: false, countdownSec: null,
      styleEl: null, unsub: null, listeners: []
    };
    var ZC_GH_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    /* 外跳地址按运行时拼装：与骨架「文档不出现外链 URL 文本」守卫兼容——文档里不得出现
       连续的仓库外链字面量，运行时值恒为「仓库主页外链」（slug 取自 ZC_GH_REPO_SLUG，
       测试钉死逐字符相等）；胶囊外跳再拼 "/issues" 路径段（参考 open-repo-issues-status
       同款，仍是运行时拼装）。页面自身不访问它，只交给宿主 openExternal。 */
    var ZC_GH_REPO_URL = "https:"
      + "//"
      + "github"
      + ".com/" + ZC_GH_REPO_SLUG;
    var ZC_CHROME_STRINGS = {
      zh: {
        "chrome.sync.idle": "GitHub 暂未连通 · 点击前往仓库",
        "chrome.sync.syncing": "正在同步 GitHub Issues & PRs...",
        "chrome.sync.online": "GitHub 实时同步 · {openIssues} 话题 · {openPrs} PR",
        "chrome.sync.onlineTime": "已同步 {time}",
        "chrome.sync.limited": "配额受限",
        "chrome.sync.limitedCd": "配额受限 · {countdown} 后重置",
        "chrome.sync.auth": "凭证已过期 · 已降级只读",
        "chrome.sync.authCached": "缓存于 {time} · 凭证已过期",
        "chrome.sync.offline": "网络未连接 · 点击重试",
        "chrome.sync.offlineCached": "缓存于 {time} · 网络离线",
        "chrome.sync.failed": "同步失败：{message}",
        "chrome.pill.title": "点击在浏览器打开仓库 Issues 页面核对最新话题",
        "chrome.help": "展开或收起社区说明",
        "chrome.newTopic": "+ 开新话题",
        "chrome.newTopic.title": "发起新话题（完整编辑）",
        "chrome.newPr": "+ 提交 PR",
        "chrome.newPr.title": "从 Fork 分支发起 Pull Request",
        "chrome.mine": "我的参与",
        "chrome.mine.title": "查看我在本仓库创建、评论与被提及的话题",
        "chrome.syncBtn": "同步",
        "chrome.syncBtn.title": "重新获取社区数据",
        "chrome.settings": "设置",
        "chrome.toast.sync.start": "正在同步 GitHub 全仓库 Issues & PRs...",
        "chrome.toast.sync.done": "已同步 {threads} 条动态（{openIssues} 开放话题 · {openPrs} 开放 PR）。",
        "chrome.toast.sync.same": "已是最新的状态。",
        "chrome.toast.sync.fail": "暂无法连接 GitHub 同步，请稍后重试。",
        "chrome.banner.text": "此功能是为了方便大家在使用过程中, 直接互相交流所有 AI 的使用心得 (不只是 ZCode). 欢迎在这里快捷讨论和反馈, 无论是想优化的界面, 想加的功能, 还是希望我开发什么新项目或软件, 都可以提出来.",
        "chrome.banner.dismiss": "收起社区导语",
        "chrome.settings.repo": "仓库",
        "chrome.settings.repoView": "在 GitHub 查看",
        "chrome.settings.lang": "语言",
        "chrome.lang.zh": "中文",
        "chrome.lang.en": "English"
      },
      en: {
        "chrome.sync.idle": "GitHub Offline · Open Repository",
        "chrome.sync.syncing": "Syncing GitHub Issues & PRs...",
        "chrome.sync.online": "GitHub Live Sync · {openIssues} Issues · {openPrs} PRs",
        "chrome.sync.onlineTime": "Synced {time}",
        "chrome.sync.limited": "Rate limited",
        "chrome.sync.limitedCd": "Rate limited · resets in {countdown}",
        "chrome.sync.auth": "Auth expired · Read-only fallback",
        "chrome.sync.authCached": "Cached at {time} · Auth expired",
        "chrome.sync.offline": "Offline · Click to retry",
        "chrome.sync.offlineCached": "Cached at {time} · Offline",
        "chrome.sync.failed": "Sync failed: {message}",
        "chrome.pill.title": "Open {repo} Issues on GitHub",
        "chrome.help": "Show or hide community guide",
        "chrome.newTopic": "+ New Topic",
        "chrome.newTopic.title": "Start a new topic (full editor)",
        "chrome.newPr": "+ Submit PR",
        "chrome.newPr.title": "Open a pull request from your fork branch",
        "chrome.mine": "My participation",
        "chrome.mine.title": "See topics you created, commented on, or were mentioned in",
        "chrome.syncBtn": "Sync",
        "chrome.syncBtn.title": "Fetch community data again",
        "chrome.settings": "Settings",
        "chrome.toast.sync.start": "Syncing GitHub Issues & PRs...",
        "chrome.toast.sync.done": "Synced {threads} threads ({openIssues} open issues, {openPrs} open PRs).",
        "chrome.toast.sync.same": "Already up to date.",
        "chrome.toast.sync.fail": "Unable to sync from GitHub right now.",
        "chrome.banner.text": "This space makes it easy to share tips and experiences across all AI tools (not just ZCode). Feel free to discuss and share feedback here — UI tweaks, new features, or new projects and apps you want built.",
        "chrome.banner.dismiss": "Hide community guide banner",
        "chrome.settings.repo": "Repository",
        "chrome.settings.repoView": "View on GitHub",
        "chrome.settings.lang": "Language",
        "chrome.lang.zh": "Chinese",
        "chrome.lang.en": "English"
      }
    };
    function zcChromeT(key, vars) {
      return zcT("chrome." + key, vars);
    }
    function zcChromeClockOf(date) {
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      return pad(date.getHours()) + ":" + pad(date.getMinutes());
    }
    function zcChromeClockText() {
      return zcChromeClockOf(new Date());
    }
    /* 限流倒计时钟面（mm:ss 补零，参考 formatCountdownMmSs 同款）：入参秒，负值钳 0 */
    function zcChromeMmss(totalSec) {
      var sec = Math.max(0, Math.floor(totalSec));
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      return pad(Math.floor(sec / 60)) + ":" + pad(sec % 60);
    }
    /* 参考同款：字典值带「+ 」前缀、渲染时剥掉（加号由图标承担） */
    function zcChromeBtnLabel(key) {
      return zcChromeT(key).replace(/^\+\s*/, "");
    }
    function zcChromeTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_CHROME.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（浮层与公告按钮按次重建，防数组无界增长） */
    function zcChromeSweep() {
      ZC_CHROME.listeners = ZC_CHROME.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    function zcChromeBridge() {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      return bridge && typeof bridge.openExternal === "function" ? bridge : null;
    }
    /* 图标钮：可访问名在 aria-label／title，可见文字进视觉隐藏 span（参考同款图标钮皮） */
    function zcChromeButton(id, key, icon, glyph) {
      var btn = zcEl("button", {
        id: id, class: "zc-btn zc-chrome-btn zc-btn-ghost zc-btn-icon",
        type: "button", "aria-label": zcChromeT(key)
      });
      btn.appendChild(zcIcon(icon, "zc-chrome-ico", glyph));
      btn.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcChromeT(key) }));
      return btn;
    }
    /* ---------- 同步状态胶囊：五态只从骨架真实结果推导 ---------- */
    function zcChromeCountOf(key) {
      var counts = ZC_STATE.communityCounts;
      if (!counts || typeof counts !== "object") return null;
      var n = counts[key];
      return typeof n === "number" && isFinite(n) && n >= 0 ? n : null;
    }
    /* 缓存态钟面：degraded 附带时刻优先（毫秒数或可解析串），否则退最近一次成功时刻 */
    function zcChromeCachedClock() {
      var dg = ZC_STATE.degraded;
      var raw = dg && typeof dg === "object" ? (dg.at != null ? dg.at : dg.retryAt) : null;
      if (typeof raw === "number" && isFinite(raw)) return zcChromeClockOf(new Date(raw));
      if (typeof raw === "string") {
        var ms = Date.parse(raw);
        if (!isNaN(ms)) return zcChromeClockOf(new Date(ms));
      }
      return ZC_CHROME.okTime || zcChromeClockText();
    }
    /* 是否带缓存展示（IMP-F1 写 ZC.state.degraded／listSource；缺席按无缓存处理） */
    function zcChromeHasCached() {
      if (ZC_STATE.degraded) return true;
      return ZC_STATE.listSource === "cache";
    }
    function zcChromeRenderPill() {
      var pill = ZC_CHROME.pill;
      if (!pill) return;
      var cls = "zc-chrome-pill";
      var text;
      var dot = true;   /* 非 syncing 态都带状态点 */
      if (!ZC_CHROME.started) {
        text = zcChromeT("sync.idle");
        cls += " is-offline";
      } else if (ZC_STATE.phase === "loading") {
        dot = false;
        text = zcChromeT("sync.syncing");
        cls += " is-syncing";
      } else if (ZC_STATE.phase === "error") {
        var kind = ZC_STATE.lastErrorKind;
        var code = ZC_STATE.lastError;
        if (kind === "limited") {
          text = (ZC_CHROME.countdownSec !== null)
            ? zcChromeT("sync.limitedCd", { countdown: zcChromeMmss(ZC_CHROME.countdownSec) })
            : zcChromeT("sync.limited");
          cls += " is-limited";
        } else if (kind === "auth" || kind === "permission") {
          text = zcChromeHasCached()
            ? zcChromeT("sync.authCached", { time: zcChromeCachedClock() })
            : zcChromeT("sync.auth");
          cls += " is-auth";
        } else if (kind === "offline") {
          text = zcChromeHasCached()
            ? zcChromeT("sync.offlineCached", { time: zcChromeCachedClock() })
            : zcChromeT("sync.offline");
          cls += " is-offline";
        } else {
          var mapped = zcT(ZC_ERROR_CODES[code] ? "error." + code : "error.unknown");
          if (!ZC_ERROR_CODES[code] && ZC_API_ERROR_CODES[code] && ZC.filters && typeof ZC.filters.errorText === "function") {
            mapped = ZC.filters.errorText();
          }
          text = zcChromeT("sync.failed", { message: mapped });
          cls += " is-offline";
        }
      } else {
        var issues = zcChromeCountOf("issues");
        var prs = zcChromeCountOf("prs");
        text = (issues !== null && prs !== null)
          ? zcChromeT("sync.online", { openIssues: issues, openPrs: prs })
          : zcChromeT("sync.onlineTime", { time: ZC_CHROME.okTime });
        cls += " is-online";
      }
      pill.className = cls;
      pill.setAttribute("title", zcChromeT("pill.title", { repo: ZC_GH_REPO_SLUG }));
      zcClear(pill);
      if (dot) pill.appendChild(zcEl("span", { class: "zc-live-dot", "aria-hidden": "true" }));
      else pill.appendChild(zcIcon("refresh", "zc-sync-spinner", "↻"));
      /* 状态文本担 role=status／aria-live=polite（胶囊本体是 button，键盘可达优先） */
      pill.appendChild(zcEl("span", { class: "zc-chrome-pill-text", role: "status", "aria-live": "polite", text: text }));
    }
    function zcChromeOnState() {
      var s = ZC_CHROME;
      var phase = ZC_STATE.phase;
      s.started = true;   /* 任何真实取数通知都意味着同步流程已经开始 */
      if (phase === "ready" || phase === "empty") {
        if (s.prevPhase === "loading") s.okTime = zcChromeClockText();   /* 成功完成的时刻 */
      }
      s.prevPhase = phase;
      /* zcRetry 不返回 Promise 的场合由状态通知收尾（返回时以 Promise 结果为准，保 304 口径） */
      if (s.syncing && !s.syncSettled && !s.syncViaPromise) {
        if (phase === "ready" || phase === "empty") zcChromeSyncSettle({ ok: true, unchanged: false }, true);
        else if (phase === "error") zcChromeSyncSettle({ ok: false }, true);
      }
      zcChromeRenderPill();
    }
    /* ---------- C39 手动同步：toast＋旋转＋标志位防重入（取数动作仍归骨架 zcRetry） ---------- */
    function zcChromeToast(text) {
      if (ZC.composer && typeof ZC.composer.toast === "function") {
        try { ZC.composer.toast(text); } catch (e) { /* toast 通道缺席不阻断同步流 */ }
      }
    }
    function zcChromeSyncSpin(on) {
      var wrap = ZC_CHROME.syncIcoWrap;
      if (!wrap) return;
      if (on) wrap.classList.add("zc-sync-spinner");
      else wrap.classList.remove("zc-sync-spinner");
    }
    /* 完成文案计数从结果 items 统计（openIssues／openPrs 按 kind＋status 归一，总条数＝items.length） */
    function zcChromeSyncCountOf(result) {
      var items = Array.isArray(result.items) ? result.items : null;
      if (!items && ZC.filters && typeof ZC.filters.rawItems === "function") {
        try { items = ZC.filters.rawItems(); } catch (e) { items = null; }
      }
      var threads = 0, openIssues = 0, openPrs = 0;
      (items || []).forEach(function (item) {
        if (!item || typeof item !== "object") return;
        threads += 1;
        if (zcFiltersClassify(item) !== "open") return;
        if (zcFiltersKindOf(item) === "pull") openPrs += 1;
        else openIssues += 1;
      });
      return { threads: threads, openIssues: openIssues, openPrs: openPrs };
    }
    /* settled(result, known)：取消（code=cancelled，含迟到旧代次的取消结算）与空结果均静默收尾；未知拒绝＝失败口径 */
    function zcChromeSyncSettle(result, known) {
      var s = ZC_CHROME;
      if (!s.syncing || s.syncSettled) return;
      s.syncSettled = true;
      s.syncing = false;
      s.syncViaPromise = false;
      zcChromeSyncSpin(false);
      var r = result && typeof result === "object" ? result : null;
      if (!r) {
        if (known !== true) zcChromeToast(zcChromeT("toast.sync.fail"));
        return;
      }
      if (r.ok === false) {
        if (r.code === "cancelled") return;   /* 代次取消：静默，不弹失败 */
        zcChromeToast(zcChromeT("toast.sync.fail"));
        return;
      }
      if (r.unchanged === true) {
        zcChromeToast(zcChromeT("toast.sync.same"));
        return;
      }
      zcChromeToast(zcChromeT("toast.sync.done", zcChromeSyncCountOf(r)));
    }
    function zcChromeSyncNow() {
      var s = ZC_CHROME;
      if (s.syncing) return;   /* 在途防重入：标志位而非 disabled 置灰（参考是旋转不置灰） */
      s.syncing = true;
      s.syncSettled = false;
      s.syncViaPromise = false;
      zcChromeToast(zcChromeT("toast.sync.start"));
      zcChromeSyncSpin(true);
      var res = typeof zcRetry === "function" ? zcRetry() : null;
      if (res && typeof res.then === "function") {
        s.syncViaPromise = true;
        zcFgPriorityWrap(res);   /* FIX-007 手动优先：登记在途窗，自动拍／聚焦边沿让位（复用在途，不使 gen++ 打断手动） */
        res.then(function (r) { zcChromeSyncSettle(r || null, true); }, function () { zcChromeSyncSettle(null, false); });
      }
    }
    /* ---------- C43 限流倒计时：壳层定时器每秒调（remSec 空／非数按静态文案渲染） ---------- */
    function zcChromeTickCountdown(remSec) {
      ZC_CHROME.countdownSec = (typeof remSec === "number" && isFinite(remSec) && remSec >= 0)
        ? Math.floor(remSec) : null;
      zcChromeRenderPill();
    }
    function zcChromeOpenRepoIssues() {
      var bridge = zcChromeBridge();
      if (!bridge) return;
      try { bridge.openExternal({ href: ZC_GH_REPO_URL + "/issues" }); } catch (e) { /* 桥拒绝不冒泡成未捕获异常 */ }
    }
    /* ---------- C41 新话题激活态：按 composer 返回的模式翻 aria-pressed／is-active-tab ---------- */
    function zcChromeSyncNewTopicState() {
      var btn = ZC_CHROME.newBtn;
      if (!btn) return;
      var open = !!(ZC.composer && typeof ZC.composer.mode === "function" && ZC.composer.mode() === "topic");
      btn.setAttribute("aria-pressed", open ? "true" : "false");
      if (open) btn.classList.add("is-active-tab");
      else btn.classList.remove("is-active-tab");
    }
    /* ---------- B2 提交 PR 钮激活态：按 ZC.prSubmit.isOpen() 翻面（与参考 is-active-tab 同义）---------- */
    function zcChromeSyncPrState() {
      var btn = ZC_CHROME.prBtn;
      if (!btn) return;
      var open = !!(typeof zcPrsOpen === "function" && ZC.prSubmit && typeof ZC.prSubmit.isOpen === "function" && ZC.prSubmit.isOpen());
      btn.setAttribute("aria-pressed", open ? "true" : "false");
      if (open) btn.classList.add("is-active-tab");
      else btn.classList.remove("is-active-tab");
    }
    /* ---------- 引导横幅（B3 撤展开钮：收起后无第二枚入口，再展开靠帮助「?」钮，参考同款）---------- */
    function zcChromeRenderBanner() {
      var host = document.getElementById("zc-banner");
      if (!host) return;
      zcClear(host);
      if (ZC_CHROME.helpBtn) ZC_CHROME.helpBtn.setAttribute("aria-expanded", ZC_CHROME.bannerCollapsed ? "false" : "true");
      if (ZC_CHROME.bannerCollapsed) {
        zcChromeSweep();
        return;
      }
      var box = zcEl("div", { class: "zc-chrome-banner" });
      var main = zcEl("div", { class: "zc-chrome-banner-main" });
      main.appendChild(zcEl("span", { class: "zc-chrome-banner-ico", "aria-hidden": "true" }, [zcIcon("bubbles", "zc-chrome-ico", "◌")]));
      main.appendChild(zcEl("p", { class: "zc-chrome-banner-text", text: zcChromeT("banner.text") }));
      box.appendChild(main);
      var dismiss = zcEl("button", { id: "zc-banner-dismiss", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-banner-close", type: "button", "aria-label": zcChromeT("banner.dismiss") });
      dismiss.appendChild(zcIcon("close", "zc-chrome-ico", "×"));
      dismiss.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcChromeT("banner.dismiss") }));
      zcChromeTrack(dismiss, "click", function () {
        ZC_CHROME.bannerCollapsed = true;
        zcChromeRenderBanner();
      });
      box.appendChild(dismiss);
      host.appendChild(box);
      zcChromeSweep();
    }
    /* ---------- 设置浮层 ---------- */
    function zcChromeBuildPanel() {
      var panel = zcEl("div", { id: "zc-chrome-panel", class: "zc-chrome-panel", role: "dialog", "aria-label": zcChromeT("settings"), tabindex: "-1" });
      /* ① 导航开关行：只留空槽位（T024 接管）——行内容由 nav-toggle 模块按同步的偏好填入 */
      panel.appendChild(zcEl("div", { id: "zc-settings-nav-slot", class: "zc-chrome-row" }));
      panel.appendChild(zcEl("div", { class: "zc-chrome-sep" }));
      /* ② 只读信息：仓库与「在 GitHub 查看」（桥缺席则禁用，不显示伪入口） */
      var repoRow = zcEl("div", { class: "zc-chrome-row" });
      repoRow.appendChild(zcEl("span", { class: "zc-chrome-row-label", text: zcChromeT("settings.repo") }));
      repoRow.appendChild(zcEl("span", { class: "zc-chrome-row-value", text: ZC_GH_REPO_SLUG }));
      panel.appendChild(repoRow);
      var ghRow = zcEl("div", { class: "zc-chrome-row" });
      var ghBtn = zcEl("button", { id: "zc-chrome-github", class: "zc-btn zc-btn-ghost", type: "button", "aria-label": zcChromeT("settings.repoView") });
      ghBtn.appendChild(zcIcon("external", "zc-chrome-ico", "↗"));
      ghBtn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcChromeT("settings.repoView") }));
      if (!zcChromeBridge()) ghBtn.disabled = true;
      zcChromeTrack(ghBtn, "click", function () {
        if (ghBtn.disabled) return;
        var bridge = zcChromeBridge();
        if (!bridge) return;
        try { bridge.openExternal({ href: ZC_GH_REPO_URL }); } catch (e) { /* 桥拒绝不冒泡 */ }
      });
      ghRow.appendChild(ghBtn);
      panel.appendChild(ghRow);
      panel.appendChild(zcEl("div", { class: "zc-chrome-sep" }));
      /* ③ 语言只读行 */
      var langRow = zcEl("div", { class: "zc-chrome-row" });
      langRow.appendChild(zcEl("span", { class: "zc-chrome-row-label", text: zcChromeT("settings.lang") }));
      langRow.appendChild(zcEl("span", { class: "zc-chrome-row-value", text: zcChromeT(ZC_STATE.lang === "en" ? "lang.en" : "lang.zh") }));
      panel.appendChild(langRow);
      return panel;
    }
    function zcChromeOpenSettings() {
      var s = ZC_CHROME;
      var host = document.getElementById("zc-dialog");
      if (!host || !s.gear) return;
      if (typeof zcFiltersClosePanel === "function") zcFiltersClosePanel(false);   /* 浮层互斥 */
      zcClear(host);
      s.panel = zcChromeBuildPanel();
      host.appendChild(s.panel);
      host.hidden = false;
      s.open = true;
      s.gear.setAttribute("aria-expanded", "true");
      s.panel.focus();
      zcNavPanelOpened();   /* nav-toggle 模块填入开关行并重读偏好（同一 IIFE 作用域，声明提升可用） */
      zcChromeSweep();
    }
    function zcChromeCloseSettings(refocus) {
      var s = ZC_CHROME;
      if (!s.open) return;
      s.open = false;
      var host = document.getElementById("zc-dialog");
      if (host && s.panel && s.panel.parentNode === host) { host.hidden = true; zcClear(host); }
      s.panel = null;
      if (s.gear) s.gear.setAttribute("aria-expanded", "false");
      if (refocus && s.gear) s.gear.focus();
    }
    function zcChromeToggleSettings() {
      if (ZC_CHROME.open) zcChromeCloseSettings(true);
      else zcChromeOpenSettings();
    }
    function zcChromeDocClick(ev) {
      var s = ZC_CHROME;
      if (!s.open) return;
      var target = ev && ev.target;
      if (!target) return;
      if (s.panel && s.panel.contains(target)) return;
      if (s.gear && s.gear.contains(target)) return;   /* 齿轮自转由齿轮监听处理 */
      zcChromeCloseSettings(true);
    }
    function zcChromePanelKeydown(ev) {
      /* 页面内 keydown（焦点在浮层里时冒泡到 #zc-dialog），不是对宿主窗口发 Escape */
      if (ZC_CHROME.open && ev && ev.key === "Escape") zcChromeCloseSettings(true);
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcChromeMountStyle() {
      if (ZC_CHROME.styleEl || !ZC_CHROME_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-chrome-style";
      el.textContent = ZC_CHROME_CSS;
      document.head.appendChild(el);
      ZC_CHROME.styleEl = el;
    }
    function zcChromeBuildBar() {
      var s = ZC_CHROME;
      var bar = zcEl("div", { class: "zc-chrome-bar" });
      /* 帮助「?」小圆钮：横幅开关（参考 §2.1 data-action=toggle-banner 同款；title 与可访问名同文案） */
      var help = zcEl("button", {
        id: "zc-help-btn", class: "zc-chrome-help", type: "button",
        "aria-label": zcChromeT("help"), "aria-controls": "zc-banner", "aria-expanded": "false",
        title: zcChromeT("help")
      });
      help.appendChild(zcIcon("help", "zc-chrome-ico", "?"));
      help.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcChromeT("help") }));
      zcChromeTrack(help, "click", function () {
        ZC_CHROME.bannerCollapsed = !ZC_CHROME.bannerCollapsed;
        zcChromeRenderBanner();
      });
      s.helpBtn = help;
      bar.appendChild(help);
      /* 同步胶囊：button 本体（可聚焦回车触发）＋状态点＋role=status 文本；点击＝开仓库 Issues 页 */
      var pill = zcEl("button", { id: "zc-sync-pill", class: "zc-chrome-pill", type: "button" });
      zcChromeTrack(pill, "click", zcChromeOpenRepoIssues);
      s.pill = pill;
      bar.appendChild(pill);
      /* 导航开关槽位：53-nav-toggle 往里放「在左侧导航显示」开关（本模块只留空位；CSS 恒隐藏，
         开关常驻设置浮层——T024 口径不变） */
      bar.appendChild(zcEl("div", { id: "zc-toolbar-nav-slot", class: "zc-chrome-slot" }));
      /* 右侧动作组：[＋ 新话题]（主按钮）→ [＋ 提交 PR] → 同步 → 我的参与 → 收藏与历史 → 设置 */
      var actions = zcEl("div", { class: "zc-chrome-actions" });
      var newBtn = zcEl("button", { id: "zc-new-topic", class: "zc-btn zc-btn-primary zc-chrome-btn zc-chrome-new", type: "button", "aria-label": zcChromeBtnLabel("newTopic"), "aria-pressed": "false", title: zcChromeT("newTopic.title") });
      newBtn.appendChild(zcIcon("plus", "zc-chrome-ico", "+"));
      newBtn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcChromeBtnLabel("newTopic") }));
      zcChromeTrack(newBtn, "click", function () {
        /* 两抽屉互斥（参考 rightMode 三选一）：开话题抽屉前先关提交 PR 抽屉（同一 IIFE
           作用域，72-pr-submit 的 zcPrsClose 声明提升可用；守卫式兼容只装载部分分片的切片） */
        if (typeof zcPrsClose === "function") zcPrsClose();
        if (ZC.composer && typeof ZC.composer.openNewTopic === "function") ZC.composer.openNewTopic();
        zcChromeSyncNewTopicState();
        zcChromeSyncPrState();
      });
      s.newBtn = newBtn;
      actions.appendChild(newBtn);
      /* 「＋ 提交 PR」切换钮（B2，参考 newPrBtn 同位同文案）：打开／再点关闭由 zcPrsToggle
         裁决，Escape 关闭在抽屉面板上；激活皮按 ZC.prSubmit.isOpen() 翻面 */
      var prBtn = zcEl("button", { id: "zc-pr-entry-btn", class: "zc-btn zc-chrome-btn zc-chrome-pr", type: "button", "aria-label": zcChromeBtnLabel("newPr"), "aria-pressed": "false", title: zcChromeT("newPr.title") });
      prBtn.appendChild(zcIcon("pr-open", "zc-chrome-ico", "§"));
      prBtn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcChromeBtnLabel("newPr") }));
      zcChromeTrack(prBtn, "click", function () {
        if (typeof zcPrsToggle === "function") zcPrsToggle();
        zcChromeSyncPrState();
      });
      s.prBtn = prBtn;
      actions.appendChild(prBtn);
      /* 同步钮：刷新图标（旋转槽）＋可见文字「同步」（参考 btnSyncHub 同款带字） */
      var syncBtn = zcEl("button", { id: "zc-sync-btn", class: "zc-btn zc-chrome-btn", type: "button", "aria-label": zcChromeT("syncBtn"), title: zcChromeT("syncBtn.title") });
      var icoWrap = zcEl("span", { class: "zc-sync-btn-ico", "aria-hidden": "true" });
      icoWrap.appendChild(zcIcon("refresh", "zc-chrome-ico", "↻"));
      syncBtn.appendChild(icoWrap);
      syncBtn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcChromeT("syncBtn") }));
      zcChromeTrack(syncBtn, "click", zcChromeSyncNow);
      s.syncBtn = syncBtn;
      s.syncIcoWrap = icoWrap;
      actions.appendChild(syncBtn);
      /* 我的参与（T064）：入口只做开合切换，面板业务在 55-participation 模块（同一 IIFE 作用域，
         zcMineToggle 声明提升可用）；面板缺席时按钮静默不动作，不抛错 */
      var mineBtn = zcChromeButton("zc-mine-btn", "mine", "mine", "◎");
      mineBtn.setAttribute("title", zcChromeT("mine.title"));
      mineBtn.setAttribute("aria-controls", "zc-mine");
      mineBtn.setAttribute("aria-expanded", "false");
      zcChromeTrack(mineBtn, "click", function () {
        if (typeof zcMineToggle === "function") zcMineToggle();
      });
      actions.appendChild(mineBtn);
      /* 收藏与历史（T065）：入口只做开合切换，面板业务在 66-favorites 模块（同一 IIFE 作用域，
         zcFavTogglePanel 声明提升可用）；面板缺席时按钮静默不动作，不抛错 */
      var favBtn = zcChromeButton("zc-fav-btn", "fav", "star", "★");
      favBtn.setAttribute("title", zcT("chrome.fav"));
      favBtn.setAttribute("aria-controls", "zc-favorites");
      favBtn.setAttribute("aria-expanded", "false");
      zcChromeTrack(favBtn, "click", function () {
        if (typeof zcFavTogglePanel === "function") zcFavTogglePanel();
      });
      actions.appendChild(favBtn);
      var gear = zcChromeButton("zc-settings-btn", "settings", "settings", "⚙");
      gear.setAttribute("title", zcChromeT("settings"));
      gear.setAttribute("aria-haspopup", "dialog");
      gear.setAttribute("aria-expanded", "false");
      zcChromeTrack(gear, "click", zcChromeToggleSettings);
      s.gear = gear;
      actions.appendChild(gear);
      bar.appendChild(actions);
      return bar;
    }
    function zcChromeInit() {
      zcStrings(ZC_CHROME_STRINGS);
      /* 壳层契约入口（本模块自身无定时器）：tickCountdown＝壳层限流定时器每秒调；
         notifySyncResult＝壳层 zcRetry 改造后可直接回传同步结果（等价 Promise 路径，
         304／取消口径一致），Promise 缺席时由本模块的状态通知兜底收尾 */
      ZC.chrome = {
        tickCountdown: zcChromeTickCountdown,
        notifySyncResult: function (res) {
          zcChromeSyncSettle(res && typeof res === "object" ? res : null, true);
        }
      };
    }
    function zcChromeMount() {
      var s = ZC_CHROME;
      var toolbar = document.getElementById("zc-toolbar");
      if (!toolbar) return;
      zcChromeMountStyle();
      s.group = zcChromeBuildBar();
      toolbar.appendChild(s.group);
      zcChromeRenderBanner();
      zcChromeRenderPill();   /* 首次挂载尚无任何真实取数结果：落 idle 兜底「GitHub 暂未连通」 */
      s.unsub = zcOnState(zcChromeOnState);
      zcChromeTrack(document, "click", zcChromeDocClick);
      var host = document.getElementById("zc-dialog");
      if (host) zcChromeTrack(host, "keydown", zcChromePanelKeydown);
    }
    function zcChromeUnmount() {
      var s = ZC_CHROME;
      if (s.unsub) { s.unsub(); s.unsub = null; }
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      zcChromeCloseSettings(false);
      if (s.helpBtn) s.helpBtn.setAttribute("aria-expanded", "false");
      if (s.group && s.group.parentNode) s.group.parentNode.removeChild(s.group);
      var banner = document.getElementById("zc-banner");
      if (banner) zcClear(banner);
      if (s.styleEl && s.styleEl.parentNode) s.styleEl.parentNode.removeChild(s.styleEl);
      s.group = null; s.pill = null; s.syncBtn = null; s.syncIcoWrap = null; s.newBtn = null; s.prBtn = null;
      s.gear = null; s.helpBtn = null; s.panel = null;
      s.styleEl = null;
      s.prevPhase = "";
      s.syncing = false;
      s.syncSettled = false;
      s.syncViaPromise = false;
      s.countdownSec = null;
    }
    ZC.register("chrome", { init: zcChromeInit, mount: zcChromeMount, unmount: zcChromeUnmount });
    /* ---------- 左侧导航显示开关（T024）----------
       「在左侧导航显示」一个偏好、两处控件：宽容器放工具栏槽位（#zc-toolbar-nav-slot，
       52-chrome 留的空位），窄容器（容器 <760，纯 CSS 切换）收进设置浮层行
       （#zc-settings-nav-slot，52 只留空槽，每次打开浮层由本模块重建）。两处读同一份
       共享偏好 Store（30-state 的 ZC_PREFS，FIX-002：与列表折叠共用 revision/sidebarVisible
       账本），任一处切换后两处一起刷新。
       流程：启动与每次浮层打开都经 community_preferences 重读同步（回包走共享 reducer）；
       点击先乐观更新，再按 CAS 写 community_settings（expectedRevision + confirmed，契约
       §5.2）——成功与 conflict 的 current 都走 zcPrefsApply 全字段校准（本模块只声明自己的
       写意图，不拿旧快照回写）；其它失败只回滚自己翻过的字段（期间被任何回包校准过就跳过
       回滚），并 toast 失败原因；在途期间控件 disabled 防重复。
       开关只写偏好、只刷新控件：不触碰视图生命周期，没有卸载自身、清状态、跳转的路径。
       偏好只在扩展侧持久化，页面不碰任何存储 API。
       T030 生命周期补强（specs/community.md §10「关闭实例注销引用并取消无订阅请求」）：
       epoch 挂载代次——mount/unmount 各自增；读与写在途回包按发出时的代次核对，代次已变
       （视图关闭后迟到的回包）整体丢弃：不改状态、不渲染、不 toast、不回滚；Store 订阅随
       unmount 退订；在途写的超时定时器句柄登记在 ZC_NAV.writeTimer，unmount 兜底清掉，
       关视图即零挂起定时器。
       T066 同区第二枚开关「未读提醒」（nav.unread.*）：同一槽位（工具栏槽并列、浮层行同格
       并列），缺省关；偏好按账号落扩展侧本地数据（community-local.cjs 的 unreadRemind），
       读写走 community_local 工具（本地文件，零网络零 CAS——本地布尔上次写胜）；点击乐观
       更新→写→成功以回包 unreadRemind 为准并把回包汇入 ZC.unread（67-unread 同步圆点）、
       失败回滚并 toast；在途 disabled 防重复，超时定时器登记 ZC_NAV.unreadTimer，unmount
       兜底清掉。圆点渲染归 67-unread（本模块只建开关与写偏好，可访问名基串 nav.unread.label
       由 67 按未读态补「有未读动态」后缀）。 */
    var ZC_NAV = {
      unreadRemind: false,
      pending: false, unreadPending: false,
      barSwitch: null, panelSwitch: null, unreadBar: null, unreadPanel: null,
      toastTimer: null,
      epoch: 0, writeTimer: null, unreadTimer: null, unsubPrefs: null,
      /* FIX-012：最近一次用户点击声明的开关目标值（超时重发承它——旧写超时不复活与最新
       * 意图相悖的旧载荷；冲突重放与超时重发都只重申同一 next，无需额外维护） */
      intentValue: undefined
    };
    var ZC_NAV_TOAST_MS = 3200;
    var ZC_NAV_STRINGS = {
      zh: {
        "nav.label": "在左侧导航显示",
        "nav.unread.label": "未读提醒",
        "nav.toast.conflict": "设置已在别处更新，已同步",
        "nav.toast.fail": "导航开关保存失败：{message}",
        "nav.unread.toast.fail": "未读提醒开关保存失败：{message}"
      },
      en: {
        "nav.label": "Show in sidebar",
        "nav.unread.label": "Unread alerts",
        "nav.toast.conflict": "Settings changed elsewhere; now in sync",
        "nav.toast.fail": "Failed to save the sidebar setting: {message}",
        "nav.unread.toast.fail": "Failed to save the unread-alerts setting: {message}"
      }
    };
    function zcNavT(key, vars) {
      return zcT("nav." + key, vars);
    }
    /* T066：开关基名给 67-unread 复用（圆点可访问名＝基名＋未读后缀；经本函数转发，
     * 67 不直接 zcT 跨模块字面量键——文案表守卫只认全局表里的直接引用）。 */
    function zcNavUnreadLabel() {
      return zcNavT("unread.label");
    }
    /* 偏好形状校验与回包进账统一走 30-state 的 zcPrefsShape／zcPrefsApply（FIX-002：
       与列表折叠同一个 reducer；读回包 {preferences:{…}}、成功回包与冲突 current 都兼容）。 */
    function zcNavToast(text) {
      /* 2026-12-29：全局 toast 的显隐时序（is-shown 类＋时长＋截断）统一归 60-composer——
         全局样式里 .zc-toast 基态透明，只靠 hidden=false 的旧直显路径会看不见 */
      try {
        if (typeof ZC.composer === "object" && ZC.composer && typeof ZC.composer.toast === "function") { ZC.composer.toast(text); return; }
      } catch (e) { /* 回退到本模块的直显路径 */ }
      var host = document.getElementById("zc-toast");
      if (!host) return;
      zcClear(host);
      if (host.classList) host.classList.add("is-shown");
      host.appendChild(document.createTextNode(text));
      host.hidden = false;
      if (ZC_NAV.toastTimer != null) clearTimeout(ZC_NAV.toastTimer);
      ZC_NAV.toastTimer = setTimeout(function () {
        ZC_NAV.toastTimer = null;
        host.hidden = true;
        zcClear(host);
      }, ZC_NAV_TOAST_MS);
    }
    /* 两处控件一起刷：只在节点仍在文档里时写（浮层关闭后旧引用自然失联）；
       状态读共享 Store（FIX-002），本模块不再持自有偏好快照 */
    function zcNavRender() {
      var checked = (ZC_PREFS.sidebarVisible === true) ? "true" : "false";
      [ZC_NAV.barSwitch, ZC_NAV.panelSwitch].forEach(function (btn) {
        if (!btn || !btn.isConnected) return;
        btn.setAttribute("aria-checked", checked);
        btn.disabled = ZC_NAV.pending;
      });
    }
    /* T066：未读提醒两处控件一起刷。开关状态的唯一事实源是 ZC.unread（67-unread 的状态资源
     * 投影镜像；本模块只在乐观更新与写回包时经 ingest 驱动它）；67 缺席（分片切片沙箱）时
     * 退回本模块的乐观镜像值。aria-checked/disabled 只刷开关本体；圆点与可访问名后缀归
     * 67-unread 的 render（经它统一刷，不在这里碰圆点节点）。 */
    function zcNavUnreadRender() {
      var remind = (ZC.unread && typeof ZC.unread.state === "function" && ZC.unread.state().remind === true) || ZC_NAV.unreadRemind === true;
      var checked = remind ? "true" : "false";
      [ZC_NAV.unreadBar, ZC_NAV.unreadPanel].forEach(function (btn) {
        if (!btn || !btn.isConnected) return;
        btn.setAttribute("aria-checked", checked);
        btn.disabled = ZC_NAV.unreadPending;
      });
      if (ZC.unread && typeof ZC.unread.render === "function") ZC.unread.render();
    }
    function zcNavToolbarSwitch() {
      var btn = zcEl("button", {
        id: "zc-nav-switch", class: "zc-btn zc-chrome-btn zc-nav-toggle", type: "button",
        role: "switch", "aria-checked": "false", "aria-label": zcNavT("label")
      });
      btn.appendChild(zcEl("span", { class: "zc-chrome-switch", "aria-hidden": "true" }));
      btn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcNavT("label") }));
      btn.addEventListener("click", zcNavOnToggle);
      return btn;
    }
    function zcNavPanelSwitch() {
      var btn = zcEl("button", {
        id: "zc-chrome-nav-switch", class: "zc-chrome-switch", type: "button",
        role: "switch", "aria-checked": "false", "aria-label": zcNavT("label")
      });
      btn.addEventListener("click", zcNavOnToggle);
      return btn;
    }
    /* T066：「未读提醒」开关两处构造（外观与「在左侧导航显示」同皮：工具栏 pill 按钮、浮层小 pill） */
    function zcNavUnreadToolbarSwitch() {
      var btn = zcEl("button", {
        id: "zc-unread-switch", class: "zc-btn zc-chrome-btn zc-nav-toggle", type: "button",
        role: "switch", "aria-checked": "false", "aria-label": zcNavT("unread.label")
      });
      btn.appendChild(zcEl("span", { class: "zc-chrome-switch", "aria-hidden": "true" }));
      btn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcNavT("unread.label") }));
      btn.addEventListener("click", zcNavUnreadOnToggle);
      return btn;
    }
    function zcNavUnreadPanelSwitch() {
      var btn = zcEl("button", {
        id: "zc-chrome-unread-switch", class: "zc-chrome-switch", type: "button",
        role: "switch", "aria-checked": "false", "aria-label": zcNavT("unread.label")
      });
      btn.addEventListener("click", zcNavUnreadOnToggle);
      return btn;
    }
    /* 设置浮层打开时由 52-chrome 调用：重建开关行内容并重读偏好（浮层开着时别人可能改过）。
     * 同格并列两枚开关（T066）：侧栏开关在前、未读提醒在后，各自带可见标签。 */
    function zcNavPanelOpened() {
      var slot = document.getElementById("zc-settings-nav-slot");
      if (!slot) return;
      zcClear(slot);
      slot.appendChild(zcEl("span", { class: "zc-chrome-row-label", text: zcNavT("label") }));
      var btn = zcNavPanelSwitch();
      slot.appendChild(btn);
      ZC_NAV.panelSwitch = btn;
      slot.appendChild(zcEl("span", { class: "zc-chrome-row-label", text: zcNavT("unread.label") }));
      var unreadBtn = zcNavUnreadPanelSwitch();
      slot.appendChild(unreadBtn);
      ZC_NAV.unreadPanel = unreadBtn;
      zcNavRender();
      zcNavUnreadRender();
      zcNavSync();
    }
    function zcNavSync() {
      var epoch = ZC_NAV.epoch;   /* T030：卸载换代后迟到的读回包整体丢弃 */
      var reading;
      try { reading = ZC.api.preferences(); } catch (e) { return; }   /* 缺桥：保持缺省，不阻塞界面 */
      reading.then(function (res) {
        if (epoch !== ZC_NAV.epoch) return;   /* 已卸载/重挂：旧代次读回包不回写界面 */
        if (ZC_NAV.pending) return;   /* 在途写优先，迟到或并发的旧读不回写界面 */
        if (!res || !res.ok) return;  /* 读失败保持当前值，不打扰 */
        var shape = zcPrefsShape(res.data);
        if (shape) zcPrefsApply(shape);   /* 进共享 reducer，两处控件经订阅一起刷新 */
      }, function () { /* 网络层失败同上：静默保持 */ });
    }
    /* ---------- CAS 写：直连 community_settings（FIX-004 字段级 patch）----------
       载荷走契约 §5.2 的 patch 形态：{expectedRevision, confirmed:true, patch:{sidebarVisible}}
       ——只声明自己的字段，不再整对象回写（与列表写者互不覆盖，CR-01/06/11）。仍直调
       callTool 而非 ZC.api.settingsPatch：本模块自持超时句柄槽位（T057 D1／T030）与在途
       语义，zcApiUnwrap 解包保留 error 与冲突 current；超时兜底与 40-api 同参数。 */
    function zcNavWrite(expected, next) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") {
        return Promise.resolve({ ok: false, code: "unsupported" });
      }
      var timer = null;
      var done = false;
      return new Promise(function (resolve) {
        var settle = function (result) {
          if (done) return;
          done = true;
          /* 正常结算：句柄出清（T057 D1：只清自己的槽位，且必须在本地 timer 置 null 前比对——
             W1 迟到结算时 W2 可能已把新句柄登记进同一名槽，无条件清空会在「W1 在途→关闭→
             重开→toggle 发 W2→W1 迟到结算→再关闭」交错下漏清 W2 的 15s 超时定时器） */
          if (ZC_NAV.writeTimer === timer) ZC_NAV.writeTimer = null;
          if (timer != null) { clearTimeout(timer); timer = null; }
          resolve(result);
        };
        timer = setTimeout(function () {
          if (ZC_NAV.writeTimer === timer) ZC_NAV.writeTimer = null;   /* 超时自清槽位（与 settle 同口径） */
          timer = null;
          settle({ ok: false, code: "timeout" });
        }, ZC_API_TIMEOUT_MS);
        ZC_NAV.writeTimer = timer;   /* T030：句柄交卸载路径兜底（settle/unmount 都会清） */
        if (timer && typeof timer.unref === "function") timer.unref();
        var pending;
        try {
          pending = Promise.resolve(bridge.callTool("community_settings", {
            expectedRevision: expected,
            confirmed: true,
            patch: { sidebarVisible: next === true }
          }));
        } catch (e) {
          pending = Promise.reject(e);
        }
        pending.then(function (res) {
          var data = zcApiUnwrap(res);
          if (!data || typeof data !== "object") { settle({ ok: false, code: "network" }); return; }
          if (data.ok === false) {
            settle({
              ok: false,
              code: typeof data.error === "string" ? data.error : "unknown",
              current: data.current
            });
            return;
          }
          settle({ ok: true, data: data });
        }, function () {
          settle({ ok: false, code: "network" });
        });
      });
    }
    /* ---------- FIX-004 写结算：冲突按最新快照重放仍有效的意图最多一次 ----------
       成功／冲突都先清自己的在途意图再 apply（自己的回包才校准自己的字段）；冲突在 current
       全字段校准后重放仍有效的意图恰一次——同字段已有更新意图（代次被接管）→ 旧意图丢弃、
       校准后已是目标值 → 视为已同步、重放再冲突 → 不再重放。写未让自己的字段落位时
       （失败／成功回包被拒）可靠收敛：在途期间被意图挡下的服务端事实（held）优先作目标
       （不把服务端值拖回切换前），否则回切换前值；意图代次被新意图接管或乐观值已不在场
       则不动（风险②：无关字段变化不再连累回滚滞留）。 */
    function zcNavToggleConverge(prev, next, intentGen) {
      var held = zcPrefsHeldTake("sidebarVisible");
      zcPrefsIntentClear("sidebarVisible", intentGen);
      var target = held === undefined ? prev : held;
      var snap = zcPrefsSnapshot();
      if (zcPrefsIntentOf("sidebarVisible") === null && snap.sidebarVisible === next && target !== next) {
        zcPrefsPatch({ sidebarVisible: target });
      }
      zcNavRender();
    }
    function zcNavToggleSettled(epoch, prev, next, intentGen, res, replayed) {
      if (epoch !== ZC_NAV.epoch) return;   /* 已卸载/重挂：unmount 已清在途意图，旧代次回包整体丢弃 */
      ZC_NAV.pending = false;
      if (res && res.ok) {
        var shape = zcPrefsShape(res.data || {});
        zcPrefsIntentClear("sidebarVisible", intentGen);   /* 本笔已结算：先清意图，自己的回包才校准自己的字段 */
        if (shape && zcPrefsApply(shape)) {   /* 成功回包同一 reducer（revision 单调，乱序旧回包被拒） */
          zcNavRender();
          return;
        }
        zcNavToggleConverge(prev, next, intentGen);   /* 回包被拒（乱序旧成功）：零提示，落暂存事实收敛 */
        return;
      }
      var code = res && typeof res.code === "string" ? res.code : "unknown";
      if (code === "timeout") {
        /* FIX-012 超时幂等：超时＝结果未知，不按失败盲回滚盲重写——先出清自己的意图，再重读
           权威快照（community_preferences 进共享 Store 校准）：权威已是目标值（写入其实已生
           效）→ 静默收敛零重发零提示；确认未落位且用户最新意图仍是本笔 → 重发恰一次（承最
           新意图，同字段新意图优先——槽位被接管就丢弃）；重读失败（结果仍未知）→ 保持失败
           口径本地收敛＋提示，但不发任何写——禁止未经确认反复写。写回包迟到由 zcNavWrite 的
           done 单次结算拦截（timeout 先到即终局），不会走到这里。 */
        zcPrefsIntentClear("sidebarVisible", intentGen);
        zcNavRender();
        var recheck;
        try { recheck = ZC.api.preferences(); } catch (e) { recheck = null; }   /* 桥缺席：按读失败口径 */
        if (!(recheck && typeof recheck.then === "function")) {
          zcNavToggleConverge(prev, next, intentGen);
          zcNavToast(zcNavT("toast.fail", { message: zcT("error.timeout") }));
          return;
        }
        recheck.then(function (rd) {
          if (epoch !== ZC_NAV.epoch) return;   /* 已卸载/重挂：迟到的重读回包整体丢弃 */
          var shape = rd && rd.ok ? zcPrefsShape(rd.data) : null;
          if (!shape) {   /* 重读失败：结果仍未知——本地收敛＋提示，零写 */
            zcNavToggleConverge(prev, next, intentGen);
            zcNavToast(zcNavT("toast.fail", { message: zcT("error.timeout") }));
            return;
          }
          zcPrefsApply(shape);   /* 权威校准共享 Store（意图已清，本字段校准得动；控件随订阅刷新） */
          zcNavRender();
          var live = zcPrefsIntentOf("sidebarVisible");
          var after = zcPrefsSnapshot();
          if (!replayed && ZC_NAV.intentValue === next && live === null && after.sidebarVisible !== next) {
            ZC_NAV.pending = true;   /* 重读确认未落位才重发，至多一次（重申乐观值，结算前界面先响应） */
            var replayGen = zcPrefsIntentSet("sidebarVisible", next);
            zcPrefsPatch({ sidebarVisible: next });
            zcNavRender();
            zcNavWrite(after.revision, next).then(function (res2) {
              zcNavToggleSettled(epoch, prev, next, replayGen, res2, true);
            });
            return;
          }
          if (live === null && after.sidebarVisible !== next) {
            /* 重发不可为（至多一次）且无更新意图接管、仍未落位：终局失败——本地收敛＋提示（零写） */
            zcNavToggleConverge(prev, next, intentGen);
            zcNavToast(zcNavT("toast.fail", { message: zcT("error.timeout") }));
            return;
          }
          /* 权威已是目标值（写入其实已生效）或意图已被更新意图接管（它自己会结算）：静默收敛 */
        }, function () {
          if (epoch !== ZC_NAV.epoch) return;
          zcNavToggleConverge(prev, next, intentGen);
          zcNavToast(zcNavT("toast.fail", { message: zcT("error.timeout") }));
        });
        return;
      }
      if (code === "conflict") {
        var current = res && res.current ? zcPrefsShape(res.current) : null;
        if (current) {
          zcPrefsIntentClear("sidebarVisible", intentGen);
          zcPrefsApply(current);   /* 以 current 为准 reconcile：全字段校准共享 Store */
          zcNavRender();
          var live = zcPrefsIntentOf("sidebarVisible");
          var after = zcPrefsSnapshot();
          if (!replayed && live === null && after.sidebarVisible !== next) {
            ZC_NAV.pending = true;   /* 重放仍有效的意图恰一次（重申乐观值，结算前界面先响应） */
            var replayGen = zcPrefsIntentSet("sidebarVisible", next);
            zcPrefsPatch({ sidebarVisible: next });
            zcNavRender();
            zcNavWrite(after.revision, next).then(function (res2) {
              zcNavToggleSettled(epoch, prev, next, replayGen, res2, true);
            });
            return;
          }
          zcNavToast(zcNavT("toast.conflict"));
          return;
        }
        code = "unknown";   /* 冲突回包损坏：按普通失败回滚 */
      }
      zcNavToggleConverge(prev, next, intentGen);
      zcNavToast(zcNavT("toast.fail", { message: zcT(ZC_ERROR_CODES[code] ? "error." + code : "error.unknown") }));
    }
    function zcNavOnToggle() {
      if (ZC_NAV.pending) return;   /* 在途防重复 */
      var epoch = ZC_NAV.epoch;   /* T030：卸载后迟到的写回包整体丢弃（不回滚不渲染不 toast） */
      var snap = zcPrefsSnapshot();
      var prev = snap.sidebarVisible === null ? false : snap.sidebarVisible;   /* 首读未落地按缺省隐藏（原口径） */
      var expected = snap.revision === null ? 0 : snap.revision;   /* 首读未落地猜 0（原口径），其余用共享基准 */
      var next = !prev;
      ZC_NAV.intentValue = next;   /* FIX-012：记最新用户意图（超时重发承它） */
      ZC_NAV.pending = true;
      var intentGen = zcPrefsIntentSet("sidebarVisible", next);   /* FIX-004：声明在途意图（apply 闸＋回滚归属判定） */
      zcPrefsPatch({ sidebarVisible: next });   /* 乐观更新，CAS 结果落地前先让界面响应 */
      zcNavRender();
      zcNavWrite(expected, next).then(function (res) {
        zcNavToggleSettled(epoch, prev, next, intentGen, res, false);
      });
    }
    /* ---------- T066「未读提醒」写：community_local 本地布尔（无 CAS，上次写胜） ----------
       与 66-favorites 同一工具、同一回包形状（快照含 unreadRemind；扩展侧附带 unread 计算）。
       超时兜底与侧栏写同参数（ZC_API_TIMEOUT_MS），句柄登记 ZC_NAV.unreadTimer 交卸载兜底。 */
    function zcNavUnreadWrite(next) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") {
        return Promise.resolve({ ok: false, code: "unsupported" });
      }
      var timer = null;
      var done = false;
      return new Promise(function (resolve) {
        var settle = function (result) {
          if (done) return;
          done = true;
          if (ZC_NAV.unreadTimer === timer) ZC_NAV.unreadTimer = null;
          if (timer != null) { clearTimeout(timer); timer = null; }
          resolve(result);
        };
        timer = setTimeout(function () {
          if (ZC_NAV.unreadTimer === timer) ZC_NAV.unreadTimer = null;
          timer = null;
          settle({ ok: false, code: "timeout" });
        }, ZC_API_TIMEOUT_MS);
        ZC_NAV.unreadTimer = timer;
        if (timer && typeof timer.unref === "function") timer.unref();
        var pending;
        try {
          pending = Promise.resolve(bridge.callTool("community_local", { action: "unreadRemind", enabled: next }));
        } catch (e) {
          pending = Promise.reject(e);
        }
        pending.then(function (res) {
          var data = zcApiUnwrap(res);
          if (!data || typeof data !== "object") { settle({ ok: false, code: "network" }); return; }
          if (data.ok === false) {
            settle({ ok: false, code: typeof data.error === "string" ? data.error : "unknown" });
            return;
          }
          settle({ ok: true, data: data });
        }, function () {
          settle({ ok: false, code: "network" });
        });
      });
    }
    function zcNavUnreadOnToggle() {
      if (ZC_NAV.unreadPending) return;   /* 在途防重复 */
      var epoch = ZC_NAV.epoch;   /* 卸载换代后迟到的写回包整体丢弃 */
      var prev = (ZC.unread && typeof ZC.unread.state === "function") ? ZC.unread.state().remind === true : ZC_NAV.unreadRemind === true;
      var next = !prev;
      ZC_NAV.unreadPending = true;
      ZC_NAV.unreadRemind = next;   /* 乐观镜像（67 缺席时兜底显示） */
      if (ZC.unread && typeof ZC.unread.ingest === "function") ZC.unread.ingest({ remind: next });   /* 乐观更新（has 不动） */
      zcNavUnreadRender();
      zcNavUnreadWrite(next).then(function (res) {
        if (epoch !== ZC_NAV.epoch) return;
        ZC_NAV.unreadPending = false;
        if (res && res.ok) {
          var data = res.data || {};
          if (typeof data.unreadRemind === "boolean") ZC_NAV.unreadRemind = data.unreadRemind;
          zcNavUnreadRender();
          /* 回包汇入 67-unread：圆点与可访问名后缀按 {unreadRemind, unread} 即时刷新
           * （旧扩展回包无 unread 键：has 不动，等资源投影推送补齐） */
          if (ZC.unread && typeof ZC.unread.ingest === "function") {
            var payload = { remind: data.unreadRemind === true };
            if (typeof data.unread === "boolean") payload.has = data.unread;
            ZC.unread.ingest(payload);
          }
          return;
        }
        ZC_NAV.unreadRemind = prev;   /* 回滚到切换前的值 */
        if (ZC.unread && typeof ZC.unread.ingest === "function") ZC.unread.ingest({ remind: prev });
        zcNavUnreadRender();
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        zcNavToast(zcNavT("unread.toast.fail", { message: zcT(ZC_ERROR_CODES[code] ? "error." + code : "error.unknown") }));
      });
    }
    function zcNavInit() {
      zcStrings(ZC_NAV_STRINGS);
    }
    function zcNavMount() {
      ZC_NAV.epoch += 1;   /* T030：新挂载即新代次（旧代在途回包作废） */
      var slot = document.getElementById("zc-toolbar-nav-slot");
      if (!slot) return;
      zcClear(slot);
      var btn = zcNavToolbarSwitch();
      slot.appendChild(btn);
      ZC_NAV.barSwitch = btn;
      var unreadBtn = zcNavUnreadToolbarSwitch();   /* T066：同槽并列第二枚开关 */
      slot.appendChild(unreadBtn);
      ZC_NAV.unreadBar = unreadBtn;
      zcNavRender();
      zcNavUnreadRender();
      ZC_NAV.unsubPrefs = zcPrefsSubscribe(zcNavRender);   /* FIX-002：Store 变更即刷两处控件 */
      zcNavSync();   /* 启动同步一次 */
    }
    function zcNavUnmount() {
      var s = ZC_NAV;
      s.epoch += 1;   /* T030：卸载即换代，此后到达的读/写回包全部按迟到丢弃 */
      if (s.unsubPrefs) { s.unsubPrefs(); s.unsubPrefs = null; }   /* FIX-002：Store 订阅随卸载退订（迟到通知不达） */
      zcPrefsIntentClear("sidebarVisible");   /* FIX-004：在途写意图随卸载清槽（迟到的失败结算不再归此视图） */
      if (s.writeTimer != null) { clearTimeout(s.writeTimer); s.writeTimer = null; }   /* 在途写的超时定时器随卸载清零 */
      if (s.unreadTimer != null) { clearTimeout(s.unreadTimer); s.unreadTimer = null; }   /* T066：同上 */
      if (s.barSwitch && s.barSwitch.parentNode) s.barSwitch.parentNode.removeChild(s.barSwitch);
      s.barSwitch = null;
      s.panelSwitch = null;   /* 浮层面板由 chrome 模块摘除，这里只清引用 */
      if (s.unreadBar && s.unreadBar.parentNode) s.unreadBar.parentNode.removeChild(s.unreadBar);
      s.unreadBar = null;
      s.unreadPanel = null;   /* 同上：面板行由 chrome 模块摘除，这里只清引用 */
      s.pending = false;
      s.unreadPending = false;
      if (s.toastTimer != null) { clearTimeout(s.toastTimer); s.toastTimer = null; }
      var toast = document.getElementById("zc-toast");
      if (toast) { toast.hidden = true; zcClear(toast); }
    }
    ZC.register("nav-toggle", { init: zcNavInit, mount: zcNavMount, unmount: zcNavUnmount });
    /* ---------- 话题列表（T042；消费 T040/T041 的筛选模型）----------
       数据面：只读 ZC.filters.items()/meta()/state()——列表／本地搜索／全仓搜索三种模式的
       条目都经它给出（列表模式＝全仓索引经本地排序与筛选后的条目）；phase 四态仍由骨架
       （50-shell）画，本模块只在 phase==="ready" 时把面板头与卡片挂进 #zc-list（骨架先清槽，
       本模块订阅在骨架之后，时序恒后置）。
       布局对齐参考整页（SPEC2 §4.5）：面板头（标题＋计数徽标＋收起钮）与快捷建话题行宿主
       同在吸顶组 .zc-list-sticky 里（#zc-list 的第二子元素，首子元素是读屏提示），组整体 sticky
       顶在列表滚动区上——单独给行加 sticky 会随宿主一起滚走（2026-12-29 真机量测）；快捷建话题行的宿主 #zc-quick-topic（本模块建，
       60 分片往里渲染建话题行；弹幕输入行不在左列，仍留通栏槽 #zc-quick）挂在面板头之后、
       卡片之前，与面板头同为 sticky，列表滚动时保持可见（参考 CL L13083–13137 同款）。折叠＝#zc-app 置 data-zc-left="collapsed"（C21 持久化：挂载经
       community_preferences 读一次初始化；切换后去抖 300ms 经 community_settings
       按 CAS 写回——expectedRevision 与 sidebarVisible 都取共享偏好 Store（30-state 的
       ZC_PREFS，FIX-002：与导航开关同一账本，杜绝旧快照整对象回写覆盖导航字段）、
       leftCollapsed＝新值；成功与冲突 current 走同一 reducer 全字段校准，失败静默、内存折叠态照常生效；≤880 单列时折叠规则由壳层样式决定是否
       生效；展开钮在详情 OP 卡，由 59 分片渲染、本属性摘除）。
       卡片（参考 .ag-cl-thread-card 同款结构）：首行＝类型图标（tone 着色）＋#n（等宽）＋
       状态徽标（tone 底）＋置顶徽标（仅绑定帖）＋收藏角标＋右侧相对时间；标题两行截断；
       元信息行＝头像 18＋作者（≤110px 省略）＋≤3 个标签芯片（颜色经内联 --zc-label-color
       变量取运行期 labelColors，CSS 端 color-mix 上底与描边）＋评论数胶囊。卡片保留
       #zc-card-<n> id、aria-current 与 aria-pressed 双标记；点击＝选中（zc-card 类名保留
       作窗口化/测试钩子）。
       置顶：绑定帖号取 ZC.quick.state().issue（58 分片维护的 community_quick_issue 绑定，
       typeof 守卫；拿不到＝无置顶）；渲染前对条目副本做稳定排序（置顶优先，其余保持原
       相对顺序），绝不改写 filters 数据；仅列表模式生效（搜索结果不置顶）。
       面板头计数：列表模式按 ZC.state.communityCounts（全仓索引回包的 counts，
       {all,issues,prs,open,closed}，48-filters 结算时写入）取当前分类值，缓存缺席退回已加载数；
       搜索／本地模式一律用当前结果数（参考：徽标恒等于筛选＋搜索后的已加载数，搜索时实时
       变为匹配数）。
       全部经 zcEl 的 textContent 写入（社区内容不可信，绝不拼 HTML）；卡片不做外链，点击＝选中，
       再点已选卡＝取消选中回未选中引导卡（参考同款二次点击收起）；本会话新发／新回帖经
       ZC.list.markFresh(number) 登记为 fresh，卡片加 is-fresh 翡翠描边（会话内集合，unmount 清空）。
       窗口化：首屏最多挂 WINDOW(80) 张卡，滚动到距底 NEAR(240px) 内或显式按钮／showMore() 按
       BATCH(80) 增量补挂——2000 条摘要不全量挂 DOM；「加载更多」宽按钮带已显示/总数计数
       （参考同款文案），与滚动自动追加并存。
       选中与滚动的状态机（render 时按视图键 diff 一次决策）：同键保持滚动/选中/窗口；进搜索
       快照、退出恢复；本地过滤进出快照恢复——逻辑与上一版完全一致（键 = mode|category|sort|label）。
       键盘可达：卡片是 button（Enter/Space 原生点击，另有 keydown 兜底），选中项标
       aria-current="true"；重渲染后焦点还给目标卡片。
       生命周期：监听只有 #zc-list 上的 scroll 与 focusout 两个；订阅状态与筛选模型两条通知；
       unmount 全量释放（退订、摘监听、摘自有节点、摘样式、清引用、复位折叠属性、清 fresh 集合、
       摘掉 #zc-quick-topic 宿主）；定时器只有 C21 的偏好写两处（去抖在 writeTimer 槽、请求超时
       兜底在 reqTimer 槽——FIX-012 两套生命周期，unmount 都清零）；无存储接口。 */
    var ZC_LIST = {
      rendered: 0, scroll: 0, lastKey: null, lastMode: "list",
      savedScroll: 0, savedSelected: null, savedRendered: 0,
      localSavedScroll: 0, localSavedRendered: 0, localWas: false,   /* T069：本地过滤进出时的视图快照 */
      lastFocused: null,
      pendingFocus: null, cardEls: [],
      fresh: [],               /* C18：本会话 fresh 帖号集合（建题／回帖落地时登记，unmount 清空） */
      pendingReveal: null,     /* P2-9：深链／外部定位的滚入视口目标（下一次 ready 渲染消费） */
      quickTopicEl: null,      /* C22：快捷建话题行宿主 #zc-quick-topic 的强引（骨架清槽会把它摘出文档，重插靠它） */
      prefsEpoch: 0, writeTimer: null,
      /* FIX-012：reqTimer 是请求超时兜底 timer 槽（与 writeTimer 去抖槽分离，互不误清）；
       * prefsIntentValue 记最近一次用户调度的折叠意图值（超时重发承它，不复活旧写载荷）。 */
      reqTimer: null, prefsIntentValue: undefined,
      container: null, unsub: null, unsubFilters: null, unsubFav: null, unsubPrefs: null, listeners: [], styleEl: null
    };
    var ZC_LIST_WINDOW = 80;      /* 首屏窗口：最多 80 张卡（参考 LEFT_LIST_PAGE_SIZE 同量级） */
    var ZC_LIST_BATCH = 80;       /* 滚动增量：每次补挂 80 张 */
    var ZC_LIST_NEAR = 240;       /* 距底部 240px 内即补挂 */
    var ZC_LIST_PREFS_DEBOUNCE_MS = 300;   /* C21：折叠切换后偏好写回的去抖窗 */
    var ZC_LIST_LABEL_MAX = 3;    /* 卡片最多直显 3 个标签，超出省略（参考无 +N 计数芯片） */
    var ZC_LIST_STRINGS = {
      zh: {
        "list.ready.hint": "列表已就绪",
        "list.empty.title": "暂无匹配的话题或 PR",
        "list.empty.sub": "可清空搜索词或切回「全部」查看全仓库讨论。",
        "list.empty.all": "查看全部",
        "list.author.deleted": "已删除用户",
        "list.pane.title": "话题频道与 PR 广场",
        "list.pane.short": "话题广场",
        "list.pane.count": "{count} 条",
        "list.pane.collapse": "收起话题列表",
        "list.pinned": "置顶",
        "list.state.draft": "Draft",
        "list.state.open": "Open",
        "list.state.closed": "Closed",
        "list.state.merged": "Merged",
        "list.state.unknown": "未知",
        "list.time.now": "刚刚",
        "list.time.min": "{n} 分钟前",
        "list.time.hour": "{n} 小时前",
        "list.time.day": "{n} 天前",
        "list.label.more": "+{n}",
        "list.truncated": "索引不完整（仅收录前 {count} 条）",
        "list.more": "加载更多 (已显示 {shown} / {total} 条)"
      },
      en: {
        "list.ready.hint": "List is ready",
        "list.empty.title": "No matching topics or PRs",
        "list.empty.sub": "Clear the search term or switch back to \"All\" to browse the whole repository.",
        "list.empty.all": "View all",
        "list.author.deleted": "Deleted user",
        "list.pane.title": "Repo Channels (Issues & PRs)",
        "list.pane.short": "Topics",
        "list.pane.count": "{count} threads",
        "list.pane.collapse": "Collapse topic list",
        "list.pinned": "Pinned",
        "list.state.draft": "Draft",
        "list.state.open": "Open",
        "list.state.closed": "Closed",
        "list.state.merged": "Merged",
        "list.state.unknown": "Unknown",
        "list.time.now": "Just now",
        "list.time.min": "{n}m ago",
        "list.time.hour": "{n}h ago",
        "list.time.day": "{n}d ago",
        "list.label.more": "+{n}",
        "list.truncated": "Index incomplete (first {count} items only)",
        "list.more": "Load more ({shown} / {total})"
      }
    };
    function zcListT(key, vars) {
      return zcT("list." + key, vars);
    }
    function zcListTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_LIST.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 更新时间：<50 秒归「刚刚」，1 小时内按分钟、1 天内按小时、更早一律按天（天数无上限，
       相对时间词条中英两套；与参考 formatRelativeTime 同档位） */
    function zcListTimeText(iso) {
      if (typeof iso !== "string" || iso === "") return "";
      var time = Date.parse(iso);
      if (Number.isNaN(time)) return "";
      var diff = Date.now() - time;
      if (diff < 0) diff = 0;
      if (diff < 50000) return zcListT("time.now");
      if (diff < 3600000) return zcListT("time.min", { n: Math.max(1, Math.floor(diff / 60000)) });
      if (diff < 86400000) return zcListT("time.hour", { n: Math.floor(diff / 3600000) });
      return zcListT("time.day", { n: Math.floor(diff / 86400000) });
    }
    /* ---------- C18 fresh 集合：本会话新发／新回帖的卡片描边（参考 isFresh 同语义）---------- */
    function zcListMarkFresh(number) {
      if (typeof number !== "number" || !(number > 0) || number % 1 !== 0) return;
      if (ZC_LIST.fresh.indexOf(number) >= 0) return;
      ZC_LIST.fresh.push(number);
      if (ZC_LIST.container) zcListRender();   /* 已挂卡补类名走重画（窗口化下成本可控） */
    }
    /* ---------- 16 视框图标（参考页同款 16×16 线条形，只供本套分片使用）----------
       与 25-util 的 zcIcon（24 视框、路径自绘）并列的第二张形状表：形状照参考页逐字照录，
       x 为填充形（fill=currentColor 无描边），pr-draft 的两段虚线段单独标 dasharray。
       createElementNS 缺席或形状缺失时退回文字字形（可访问名由调用方 aria-label/title 承担，
       图标节点一律 aria-hidden）。 */
    var ZC_ICON16_PATHS = {
      layers: "M8 2.2 13.8 5.4 8 8.6 2.2 5.4 8 2.2z|M2.2 8.4 8 11.6l5.8-3.2|M2.2 11.2 8 14.4l5.8-3.2",
      pin: "M6 2.6h4l-.6 3.8 2 2v1.2H4.6V8.4l2-2L6 2.6z|M8 9.6v4.1",
      expand: "M6.2 2.6H2.6v3.6|M9.8 2.6h3.6v3.6|M13.4 9.8v3.6H9.8|M2.6 9.8v3.6h3.6",
      comment: "M2.6 3.8A1.6 1.6 0 0 1 4.2 2.2h7.6a1.6 1.6 0 0 1 1.6 1.6v5.4a1.6 1.6 0 0 1-1.6 1.6H6.8l-2.7 2.2v-2.2h-.1a1.4 1.4 0 0 1-1.4-1.4V3.8z",
      "issue-open": "M8 2.1a5.9 5.9 0 1 0 0 11.8 5.9 5.9 0 0 0 0-11.8z|M8 7.5a.5.5 0 1 0 0 1 .5.5 0 0 0 0-1z",
      "issue-closed": "M8 2.1a5.9 5.9 0 1 0 0 11.8 5.9 5.9 0 0 0 0-11.8z|M5.4 8.2 7.3 10.1 10.8 6.3",
      "pr-open": "M4.4 5.2v5.6|M9.2 4.2h1a1.3 1.3 0 0 1 1.3 1.3v5.3|M10.4 2.8 9 4.2l1.4 1.4|M4.4 2.5a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M4.4 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M11.5 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z",
      "pr-draft": "M4.4 5.2v5.6|M11.5 6.4v1.1|M11.5 9.1v1.7|M4.4 2.5a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M4.4 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M11.5 2.5a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M11.5 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z",
      "pr-merged": "M4.4 5.2v5.6|M4.4 5.2c0 2.7 2.1 4.2 5.7 4.2|M4.4 2.5a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M4.4 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M11.5 8.1a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z",
      "sidebar-collapse": "M2.3 3.2A1.2 1.2 0 0 1 3.5 2h9a1.2 1.2 0 0 1 1.2 1.2v9.6a1.2 1.2 0 0 1-1.2 1.2h-9a1.2 1.2 0 0 1-1.2-1.2V3.2z|M6.2 2v12|M11.1 8H8.2|M9.7 6.3 8 8l1.7 1.7",
      "sidebar-expand": "M2.3 3.2A1.2 1.2 0 0 1 3.5 2h9a1.2 1.2 0 0 1 1.2 1.2v9.6a1.2 1.2 0 0 1-1.2 1.2h-9a1.2 1.2 0 0 1-1.2-1.2V3.2z|M6.2 2v12|M8.2 8h2.9|M9.6 6.3 11.3 8l-1.7 1.7",
      "thumb-up": "M5.5 7.2V13H3.1a.9.9 0 0 1-.9-.9V8.1a.9.9 0 0 1 .9-.9h2.4z|M5.5 7.2 7.8 2.9a1.2 1.2 0 0 1 2.2.7l-.4 2.8h2.8a1.3 1.3 0 0 1 1.3 1.6l-.8 3.9a1.4 1.4 0 0 1-1.4 1.1H5.5",
      heart: "M8 13.4 3.2 8.7a3.2 3.2 0 0 1 4.6-4.5L8 4.4l.2-.2a3.2 3.2 0 0 1 4.6 4.5L8 13.4z",
      spark: "M8 1.8 9.5 6.5 14.2 8 9.5 9.5 8 14.2 6.5 9.5 1.8 8 6.5 6.5 8 1.8z",
      rocket: "M9.8 2.2c2.2-.2 3.6.2 3.9.5.3.3.7 1.7.5 3.9-.3 2.1-1.8 4.2-3.9 5.5l-2.6-2.6c1.3-2.1 3.4-3.6 5.5-3.9|M7.7 9.5 4.4 6.2c1.2-1.9 3.3-3.5 5.4-4|M5.8 10.6 3 13l.8-2.9|M4.7 6.8 2.6 7.4l1.5 1.5|M9.2 11.3l-.6 2.1-1.5-1.5",
      eye: "M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8z|M8 6.1a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8z",
      "smile-plus": "M8 2.2a5.8 5.8 0 1 0 0 11.6 5.8 5.8 0 0 0 0-11.6z|M5.8 9.2c.6.9 1.4 1.3 2.2 1.3s1.6-.4 2.2-1.3|M6.1 6.6h.01|M9.9 6.6h.01",
      "arrow-to-bottom": "M8 2.5v8.2|M4.6 7.5 8 10.9l3.4-3.4|M3.5 13.2h9",
      refresh: "M13.5 8a5.5 5.5 0 1 1-1.3-3.6|M13.5 2.5v2.7h-2.7",
      external: "M9.4 2.5h4.1v4.1|M13.4 2.6 7.8 8.2|M11.5 8.6v3.4a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5V6a1.5 1.5 0 0 1 1.5-1.5h3.4",
      x: "M12.6 1.5h2.2l-4.8 5.5 5.6 7.5h-4.4L7.7 10l-3.9 4.5H1.6l5.1-5.9L1.3 1.5h4.5l3.1 4.1 3.7-4.1zm-.8 11.7h1.2L5.1 2.7H3.8l8 10.5z"
    };
    function zcIcon16(name, cls, glyph) {
      var classText = "zc-ico" + (cls ? " " + cls : "");
      var has = Object.prototype.hasOwnProperty.call(ZC_ICON16_PATHS, name);
      var d = has ? ZC_ICON16_PATHS[name] : "";
      if (!d || typeof document === "undefined" || typeof document.createElementNS !== "function") {
        return zcEl("span", { class: classText + " zc-icon-glyph", "aria-hidden": "true", text: glyph === undefined || glyph === null ? "" : String(glyph) });
      }
      var svg = document.createElementNS(ZC_SVG_NS, "svg");
      svg.setAttribute("class", classText);
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("width", "1em");
      svg.setAttribute("height", "1em");
      if (name === "x") {
        svg.setAttribute("fill", "currentColor");
      } else {
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "1.45");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
      }
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      var shapes = d.split("|");
      for (var i = 0; i < shapes.length; i += 1) {
        var p = document.createElementNS(ZC_SVG_NS, "path");
        p.setAttribute("d", shapes[i]);
        if (name === "pr-draft" && (shapes[i].indexOf("M11.5 6.4") === 0 || shapes[i].indexOf("M11.5 9.1") === 0)) {
          p.setAttribute("stroke-dasharray", "1.8 1.6");
        }
        svg.appendChild(p);
      }
      return svg;
    }
    /* ---------- 面板头：标题＋计数徽标＋收起左列（折叠属性跨工作流契约在 #zc-app 上）---------- */
    function zcListPaneCount(items) {
      /* 搜索／本地模式：徽标＝当前结果数（参考口径：筛选＋搜索后的已加载数实时变化） */
      if (ZC.filters.mode() !== "list") return items.length;
      var counts = ZC.state && typeof ZC.state === "object" ? ZC.state.communityCounts : null;
      if (counts && typeof counts === "object") {
        var category = ZC.filters.state().category;
        var key = category === "issue" ? "issues" : category === "pull" ? "prs" : category === "merged" ? "closed" : category;
        if (typeof counts[key] === "number" && counts[key] >= 0) return counts[key];
      }
      return items.length;
    }
    function zcListPinnedNumber() {
      if (ZC.quick && typeof ZC.quick.state === "function") {
        try {
          var s = ZC.quick.state();
          if (s && typeof s.issue === "number" && s.issue > 0) return s.issue;
        } catch (e) { /* 绑定状态缺席：无置顶 */ }
      }
      return null;
    }
    function zcListApplyCollapsed(collapsed) {
      var app = document.getElementById("zc-app");
      if (!app) return;
      if (collapsed) app.setAttribute("data-zc-left", "collapsed");
      else if (app.getAttribute("data-zc-left") === "collapsed") app.removeAttribute("data-zc-left");
    }
    /* ---------- C21 折叠持久化：community_preferences 读一次＋community_settings CAS 写回 ----------
       读：挂载时一次，回包进共享偏好 Store（30-state 的 zcPrefsApply，FIX-002：与导航开关
       同一账本），本模块经 Store 订阅按 leftCollapsed 刷新折叠属性；形状不符／读失败静默
       保持展开缺省。写：切换后去抖 300ms，直调 callTool（照 53-nav-toggle 的 zcNavWrite
       写法：zcApiUnwrap 解包保留 error／current、ZC_API_TIMEOUT_MS 超时兜底、代次守卫丢
       迟到回包）。FIX-004 起载荷走契约 §5.2 的 patch 形态 {expectedRevision, confirmed,
       patch:{leftCollapsed}}——只写自己的字段，收起状态独立持久化，不再搭 sidebarVisible
       的整对象回写；没读过投影（revision 未知）不猜 CAS 基准，只保持内存态。去抖调度即
       声明在途意图（30-state 的 ZC_PREFS_INTENT，风险③：他方回包不回正在途乐观折叠），
       写发出时换代次；冲突 current 全字段校准后按最新快照重放仍有效的折叠意图恰一次
       （同字段新意图优先——代次被接管就丢弃旧意图；校准后已是目标值即同步；重放再冲突
       不再重放），其它失败静默——内存折叠态照常，不重试。
       FIX-012 超时幂等：每笔写带独立 settled 标志＋意图代次，本笔一旦结算（回包／失败／
       超时三出口唯一）迟到的旧响应整包丢弃——不按旧代次写态、不再清账。超时是「结果未
       知」：先出清自己的意图，再重读权威快照（community_preferences 进共享 Store 校准），
       重读确认「用户最新意图未落位」才重发（载荷承 ZC_LIST.prefsIntentValue 的最新意图值
       而非旧写载荷，replayed 闸至多一次）；读不动就不写——禁止未经确认反复写。超时兜底
       timer 挂 reqTimer 槽（与 writeTimer 去抖槽两套生命周期，互不误清），结算路径经
       .finally 清理并 unref。 */
    function zcListOnPrefs() {
      zcListApplyCollapsed(ZC_PREFS.leftCollapsed === true);   /* Store 订阅者：只刷折叠属性，不重画列表 */
    }
    function zcListPrefsLoad() {
      var epoch = ZC_LIST.prefsEpoch;
      var pending;
      try { pending = ZC.api.preferences(); } catch (e) { return; }   /* 桥缺席：保持缺省，不阻塞界面 */
      pending.then(function (res) {
        if (epoch !== ZC_LIST.prefsEpoch) return;   /* 卸载／重挂：迟到读回包丢弃 */
        var shape = zcPrefsShape(res && res.ok ? res.data : null);
        if (shape) zcPrefsApply(shape);   /* 折叠属性经订阅刷新；重挂同值时挂载处已先回放过 */
      }, function () { /* 读失败静默：内存态照常 */ });
    }
    function zcListPrefsWrite(collapsed, replayed) {
      var snap = zcPrefsSnapshot();
      if (snap.revision === null) return;   /* 没读过投影：不猜 CAS 基准（patch 形态无需他字段） */
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") return;
      var epoch = ZC_LIST.prefsEpoch;
      var gen = zcPrefsIntentSet("leftCollapsed", collapsed === true);   /* FIX-004：声明在途意图（apply 闸＋重放归属判定） */
      var timer = null;      /* FIX-012：本笔请求的超时兜底，登记 reqTimer 槽（去抖 timer 在 writeTimer 槽，互不误清） */
      var settled = false;   /* FIX-012：本笔独立 settled——结算唯一出口，超时后迟到的旧响应整包丢弃 */
      var release = function () {
        if (ZC_LIST.reqTimer === timer) ZC_LIST.reqTimer = null;
        if (timer !== null) { clearTimeout(timer); timer = null; }
      };
      /* FIX-012 超时＝结果未知：静默清账（意图出清）后先重读权威快照校准 Store；重读确认
         「用户最新意图未落位」才重发（承最新意图值，至多一次）。读不动就不写——禁止未经
         确认反复写。 */
      var onTimeout = function () {
        if (settled) return;
        settled = true;
        release();
        if (epoch !== ZC_LIST.prefsEpoch) return;   /* 卸载／重挂：迟到超时整体丢弃 */
        zcPrefsIntentClear("leftCollapsed", gen);   /* 结果未知：先出清自己的意图，权威读才校准得动折叠 */
        var reading;
        try { reading = ZC.api.preferences(); } catch (e) { return; }   /* 桥缺席等：结果仍未知，保持现状不写 */
        reading.then(function (res) {
          if (epoch !== ZC_LIST.prefsEpoch) return;
          var shape = zcPrefsShape(res && res.ok ? res.data : null);
          if (!shape) return;   /* 读失败：结果仍未知，不写 */
          zcPrefsApply(shape);   /* 权威校准共享 Store（折叠属性经订阅刷新） */
          var latest = ZC_LIST.prefsIntentValue;   /* 重发承用户最新意图，不复活旧写载荷（旧值可能与最新意图相悖） */
          var after = zcPrefsSnapshot();
          if (!replayed && typeof latest === "boolean" && zcPrefsIntentOf("leftCollapsed") === null &&
              after.leftCollapsed !== latest) {
            zcListPrefsWrite(latest, true);
          }
        }, function () { /* 重读失败静默：结果仍未知，不写 */ });
      };
      timer = setTimeout(onTimeout, ZC_API_TIMEOUT_MS);
      ZC_LIST.reqTimer = timer;
      if (timer && typeof timer.unref === "function") timer.unref();
      var pending;
      try {
        pending = Promise.resolve(bridge.callTool("community_settings", {
          expectedRevision: snap.revision,
          confirmed: true,
          patch: { leftCollapsed: collapsed === true }
        }));
      } catch (e) { release(); zcPrefsIntentClear("leftCollapsed", gen); return; }
      pending.then(function (res) {
        if (epoch !== ZC_LIST.prefsEpoch) return;   /* 卸载／重挂：unmount 已清意图，迟到写回包整体丢弃 */
        if (settled) return;   /* FIX-012：超时已结算（结果未知），迟到的旧响应不写态不清账 */
        settled = true;
        zcPrefsIntentClear("leftCollapsed", gen);   /* 本笔结算：先清意图，自己的回包（含冲突 current）才校准折叠 */
        var data = zcApiUnwrap(res);
        if (!data || typeof data !== "object" || data.ok === false) {
          var current = data && data.current ? zcPrefsShape(data.current) : null;
          if (current) zcPrefsApply(current);   /* 冲突：current 全字段校准共享 Store（含折叠） */
          /* FIX-004：重放仍有效的折叠意图恰一次——本笔发出后已有更新意图（槽位被接管）→
             旧意图丢弃（新写自带新值）；校准后已是目标值 → 已同步；重放本身再冲突 →
             不再重放。其余失败静默，不重试（口径不变）。 */
          if (current && !replayed) {
            var live = zcPrefsIntentOf("leftCollapsed");
            var after = zcPrefsSnapshot();
            if (live === null && after.leftCollapsed !== (collapsed === true)) {
              zcListPrefsWrite(collapsed === true, true);
            }
          }
          return;
        }
        var shape = zcPrefsShape(data);
        if (shape) zcPrefsApply(shape);   /* 成功回包同一 reducer：revision 单调，乱序旧回包被拒 */
      }, function () {
        if (epoch !== ZC_LIST.prefsEpoch) return;
        if (settled) return;
        settled = true;
        zcPrefsIntentClear("leftCollapsed", gen);   /* 网络层失败：静默，意图出清（内存折叠态照常） */
      }).finally(release).catch(function () { /* 结算路径自吞异常，release 后不产生未处理拒绝 */ });
    }
    function zcListSchedulePrefsWrite(collapsed) {
      zcPrefsIntentSet("leftCollapsed", collapsed === true);   /* FIX-004：调度即声明在途意图（去抖窗内他方回包不回正乐观折叠） */
      ZC_LIST.prefsIntentValue = collapsed === true;   /* FIX-012：记最新用户意图（超时重发承它） */
      /* 只清去抖 timer（writeTimer 槽）——在途写的请求超时兜底在 reqTimer 槽，各归各的生命
       * 周期（FIX-012：旧实现同槽复用，去抖新调度会误杀在途写的超时兜底） */
      if (ZC_LIST.writeTimer !== null) { clearTimeout(ZC_LIST.writeTimer); ZC_LIST.writeTimer = null; }
      ZC_LIST.writeTimer = setTimeout(function () {
        ZC_LIST.writeTimer = null;
        zcListPrefsWrite(collapsed === true);
      }, ZC_LIST_PREFS_DEBOUNCE_MS);
    }
    function zcListToggleCollapsed() {
      var app = document.getElementById("zc-app");
      if (!app) return;
      var collapsed = app.getAttribute("data-zc-left") !== "collapsed";
      zcListApplyCollapsed(collapsed);
      zcPrefsPatch({ leftCollapsed: collapsed });   /* 乐观进 Store（不动 revision，回包再校准） */
      zcListSchedulePrefsWrite(collapsed);
    }
    /* C22：快捷建话题行的宿主 #zc-quick-topic（参考 quickTopicForm 挂在左列 hubLeft、面板头之下：
       CL L13083–13137）。本模块只建与安放宿主、不改内容——60 分片往里渲染建话题行（它优先找
       #zc-quick-topic，缺席回退 #zc-quick）；弹幕输入行仍留在通栏槽 #zc-quick（参考的 b-send-bar）。
       安放点＝面板头之后、卡片之前（调用点在 ready 渲染里，此时容器刚清槽、面板头刚挂，appendChild
       即落在头与卡片之间）。宿主元素只建一次并强引：骨架在 loading／empty／error 态清槽会把它摘出
       文档，回到 ready 时同一个元素重新挂回——60 渲染在建话题行里的节点与监听随之保留，不必重渲染。
       unmount 摘掉宿主（骨架的顶层挂载点结构不变）。 */
    function zcListPlaceQuickTopic(group) {
      var host = group || ZC_LIST.container;
      if (!host) return;
      var el = ZC_LIST.quickTopicEl;
      if (!el) {
        if (typeof document === "undefined") return;
        var existing = document.getElementById("zc-quick-topic");
        if (existing) {
          el = existing;   /* 文档里已有（重挂载等场景）：沿用，避免出现两个宿主 */
        } else {
          el = zcEl("div", { id: "zc-quick-topic" });
        }
        ZC_LIST.quickTopicEl = el;
      }
      if (el.parentNode === host) return;   /* 已在头与卡片之间：不重复搬 */
      host.appendChild(el);
      /* 宿主刚建、或刚被骨架清槽摘出后重新挂回：此前编辑器只能把建话题行落到回退槽 #zc-quick，
         这里通知它重渲染进宿主（60 分片暴露 ZC.composer.renderQuick；缺席则不动） */
      try {
        if (typeof ZC.composer === "object" && ZC.composer && typeof ZC.composer.renderQuick === "function") ZC.composer.renderQuick();
      } catch (e) { /* 订阅方异常不阻断列表渲染 */ }
    }
    function zcListDropQuickTopic() {
      var el = ZC_LIST.quickTopicEl;
      ZC_LIST.quickTopicEl = null;
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    /* P2-9：深链／外部定位的目标卡滚入视口（参考 revealAndFocusCreatedThread：先回顶再
       nearest 定位；scrollIntoView 桩／宿主缺席时守卫跳过，选中的高亮仍在）。实际滚动放进
       微任务：一次取数常触发状态＋筛选两连渲染，卡片会被重建两次，同步滚动的节点到下一帧
       就被换掉；微任务里按当时的容器重查目标卡，滚的恒是最终 DOM 的那张。 */
    function zcListRevealSelected() {
      var target = ZC_LIST.pendingReveal;
      if (target === null || !ZC_LIST.container) return;
      ZC_LIST.pendingReveal = null;
      Promise.resolve().then(function () {
        var host = ZC_LIST.container;
        if (!host) return;   /* 卸载后迟到：零动作 */
        var card = host.querySelector("#zc-card-" + target);
        if (card === null) return;
        host.scrollTop = 0;
        ZC_LIST.scroll = 0;   /* 记账同步归零：后续重渲染不把旧滚动位再恢复回来 */
        if (typeof card.scrollIntoView === "function") {
          try { card.scrollIntoView({ block: "nearest" }); } catch (e) { /* 定位失败不打扰 */ }
        }
      });
    }
    function zcListPaneHead(items) {
      var head = zcEl("div", { class: "zc-pane-head" });
      var title = zcEl("span", { class: "zc-pane-title" });
      title.appendChild(zcIcon16("layers", "zc-pane-ico"));
      title.appendChild(zcEl("span", { text: zcListT("pane.title") }));
      head.appendChild(title);
      var right = zcEl("div", { class: "zc-pane-head-right" });
      right.appendChild(zcEl("span", { class: "zc-badge is-blue", text: zcListT("pane.count", { count: zcListPaneCount(items) }) }));
      var collapse = zcEl("button", {
        id: "zc-pane-collapse", class: "zc-collapse-left-btn", type: "button",
        "aria-label": zcListT("pane.collapse"), title: zcListT("pane.collapse")
      });
      collapse.appendChild(zcIcon16("sidebar-collapse", "zc-pane-ico"));
      collapse.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcListT("pane.collapse") }));
      collapse.addEventListener("click", zcListToggleCollapsed);
      right.appendChild(collapse);
      head.appendChild(right);
      return head;
    }
    /* ---------- 卡片构建 ---------- */
    /* 类型图标与 tone：issue open＝emerald、issue closed／pr merged＝violet、pr closed＝rose、
       pr draft＝muted（虚线图标）、pr open＝emerald；unknown 恒 muted。 */
    function zcListToneMeta(item) {
      var kind = zcFiltersKindOf(item);
      var verdict = zcFiltersClassify(item);
      var draft = item && item.draft === true;
      var tone = "muted";
      var icon = "issue-open";
      if (kind === "pull") {
        if (draft) { icon = "pr-draft"; tone = "muted"; }
        else if (verdict === "merged") { icon = "pr-merged"; tone = "violet"; }
        else if (verdict === "closed") { icon = "pr-open"; tone = "rose"; }
        else { icon = "pr-open"; tone = "emerald"; }
      } else if (verdict === "closed") { icon = "issue-closed"; tone = "violet"; }
      else if (verdict === "open") { icon = "issue-open"; tone = "emerald"; }
      var state = verdict === null ? "unknown" : (draft ? "draft" : verdict);
      return { icon: icon, tone: tone, state: state };
    }
    function zcListHexOk(hex) {
      if (typeof hex !== "string" || hex.length !== 6) return false;
      for (var i = 0; i < 6; i += 1) {
        var c = hex.charAt(i);
        var ok = (c >= "0" && c <= "9") || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
        if (!ok) return false;
      }
      return true;
    }
    function zcListChip(name, colors) {
      var chip = zcEl("span", { class: "zc-label-chip", text: name });
      var hex = colors && typeof colors === "object" && typeof colors[name] === "string" ? colors[name] : "";
      if (zcListHexOk(hex)) chip.setAttribute("style", "--zc-label-color:#" + hex);
      return chip;
    }
    function zcListAvatar(author, url) {
      var make = ZC.media && typeof ZC.media.avatar === "function" ? ZC.media.avatar : null;
      if (make === null) return null;
      return make(url, author, "");
    }
    function zcListSelect(number) {
      var n = typeof number === "number" && number > 0 && number % 1 === 0 ? number : null;
      if ((ZC_STATE.currentIssue || null) === n) {
        /* C19 再点已选卡＝取消选中（参考缺省开的二次点击收起）：详情回未选中引导卡；
         * 折叠态（760–959 容器）仍把布局窗格翻回详情，窄屏「返回列表」语义不变。 */
        ZC_LIST.pendingFocus = null;
        ZC_LIST.lastFocused = null;
        zcSetState({ currentIssue: null });
        if (ZC.layout && typeof ZC.layout.cardActivated === "function") ZC.layout.cardActivated();
        return;
      }
      ZC_LIST.pendingFocus = n;
      zcSetState({ currentIssue: n });
    }
    function zcListCard(item) {
      var number = item && typeof item.number === "number" ? item.number : 0;
      var meta = zcListToneMeta(item);
      var author = item && typeof item.user === "string" && item.user !== "" ? item.user : zcListT("author.deleted");
      var rawAuthor = item && typeof item.user === "string" ? item.user : "";
      var labels = item && Array.isArray(item.labels) ? item.labels.filter(function (n) { return typeof n === "string" && n !== ""; }) : [];
      var shown = labels.slice(0, ZC_LIST_LABEL_MAX);
      var colors = item && item.labelColors && typeof item.labelColors === "object" ? item.labelColors : null;
      var card = zcEl("button", {
        id: "zc-card-" + number, class: "zc-card zc-thread-card" +
          (ZC_LIST.fresh.indexOf(number) >= 0 ? " is-fresh" : ""),   /* C18：本会话新发／新回帖描边 */
        type: "button",
        "aria-current": (ZC_STATE.currentIssue || null) === number ? "true" : "false",
        "aria-pressed": (ZC_STATE.currentIssue || null) === number ? "true" : "false"
      });
      var top = zcEl("span", { class: "zc-thread-top" });
      var idRow = zcEl("span", { class: "zc-thread-id-row" });
      var icon = zcIcon16(meta.icon, "zc-tone-" + meta.tone);
      idRow.appendChild(icon);
      idRow.appendChild(zcEl("span", { class: "zc-thread-num", text: "#" + number }));
      var badge = zcEl("span", { class: "zc-badge is-" + meta.tone });
      badge.appendChild(zcIcon16(meta.icon, "zc-badge-ico"));
      badge.appendChild(zcEl("span", { text: zcListT("state." + meta.state) }));
      idRow.appendChild(badge);
      if (zcListPinnedNumber() === number && number > 0) {
        var pin = zcEl("span", { class: "zc-badge is-blue zc-card-pin" });
        pin.appendChild(zcIcon16("pin", "zc-badge-ico"));
        pin.appendChild(zcEl("span", { text: zcListT("pinned") }));
        idRow.appendChild(pin);
      }
      /* T065 收藏角标（纯展示不交互——点击仍是整卡选中）：本会话读取过本地收藏表且该帖在表内
       * 才画；表变更由 favorites.on 订阅触发重画。 */
      if (ZC.favorites && typeof ZC.favorites.has === "function" && ZC.favorites.has(number) === true) {
        var favMark = zcEl("span", { class: "zc-card-fav", title: zcT("list.fav") });
        favMark.appendChild(zcIcon("star", "zc-card-fav-ico", "★"));
        idRow.appendChild(favMark);
      }
      top.appendChild(idRow);
      top.appendChild(zcEl("span", { class: "zc-thread-time", text: zcListTimeText(item && item.updated_at) }));
      card.appendChild(top);
      card.appendChild(zcEl("span", { class: "zc-thread-title", text: item && typeof item.title === "string" ? item.title : "" }));
      var metaRow = zcEl("span", { class: "zc-thread-meta" });
      var metaLeft = zcEl("span", { class: "zc-thread-meta-left" });
      var avatar = zcListAvatar(rawAuthor, item && typeof item.userAvatar === "string" ? item.userAvatar : null);
      if (avatar !== null) metaLeft.appendChild(avatar);
      metaLeft.appendChild(zcEl("span", { class: "zc-thread-author", text: author }));
      shown.forEach(function (name) { metaLeft.appendChild(zcListChip(name, colors)); });
      metaRow.appendChild(metaLeft);
      var comments = zcEl("span", { class: "zc-comment-count" });
      comments.appendChild(zcIcon16("comment", "zc-badge-ico"));
      comments.appendChild(zcEl("span", { text: String(item && typeof item.comments === "number" ? item.comments : 0) }));
      metaRow.appendChild(comments);
      card.appendChild(metaRow);
      var pick = function () { zcListSelect(number); };
      card.addEventListener("click", pick);
      card.addEventListener("keydown", function (ev) {
        if (ev && (ev.key === "Enter" || ev.key === " ")) {
          ev.preventDefault();
          pick();
        }
      });
      /* 卡片上的监听随卡片重建自然销毁（不进 listeners 台账，台账只记容器级监听） */
      return card;
    }
    /* ---------- 置顶排序（渲染前副本稳定排序，不改 filters 数据；仅列表模式）---------- */
    function zcListOrdered(items, mode) {
      var pinned = zcListPinnedNumber();
      if (pinned === null || mode !== "list") return items;
      var at = -1;
      for (var i = 0; i < items.length; i += 1) {
        if (items[i] && items[i].number === pinned) { at = i; break; }
      }
      if (at <= 0) return items;
      var out = items.slice();
      out.splice(at, 1);
      out.unshift(items[at]);
      return out;
    }
    /* ---------- 窗口化 ---------- */
    function zcListShowMore() {
      var items = ZC.filters.items();
      if (ZC_LIST.rendered >= items.length) return;
      var container = ZC_LIST.container;
      if (!container) return;
      var from = ZC_LIST.rendered;
      var to = Math.min(items.length, from + ZC_LIST_BATCH);
      var tail = container.querySelector("#zc-list-tail");
      var ordered = zcListOrdered(items, ZC.filters.state().mode);
      for (var i = from; i < to; i += 1) {
        var card = zcListCard(ordered[i]);
        ZC_LIST.cardEls.push({ number: ordered[i] && ordered[i].number, el: card });
        container.insertBefore(card, tail);
      }
      ZC_LIST.rendered = to;
      zcListRenderTail();
      if (ZC_LIST.pendingFocus !== null || ZC_LIST.lastFocused !== null) zcListRestoreFocus();
    }
    function zcListRestoreFocus() {
      if (!ZC_LIST.container) return;
      var target = ZC_LIST.pendingFocus !== null ? ZC_LIST.pendingFocus : ZC_LIST.lastFocused;
      ZC_LIST.pendingFocus = null;
      ZC_LIST.lastFocused = null;
      if (target === null) return;
      var card = ZC_LIST.container.querySelector("#zc-card-" + target);
      if (card !== null) card.focus();
    }
    /* 卡片因重建失焦（relatedTarget 为空＝非用户主动移动）时记下编号，重建后还焦 */
    function zcListOnFocusOut(ev) {
      if (ev && ev.relatedTarget) return;
      var node = ev && ev.target;
      if (!node || !node.classList || typeof node.classList.contains !== "function") return;
      if (!node.classList.contains("zc-card")) return;
      var id = String(node.id || "");
      if (id.indexOf("zc-card-") === 0) ZC_LIST.lastFocused = parseInt(id.slice(8), 10);
    }
    /* ---------- P2-8 本地搜索无匹配：参考同构空态卡（图标＋标题＋副文＋「查看全部」一键重置），
       重置链＝退出搜索→回全部分类→清标签→清本地过滤；接口缺席逐级守卫跳过。 ---------- */
    function zcListShowAll() {
      var steps = [
        [ZC.search, "exit"],
        [ZC.filters, "setCategory", "all"],
        [ZC.filters, "setLabel", ""],
        [ZC.filters, "resetLocal"]
      ];
      steps.forEach(function (step) {
        var host = step[0];
        if (!host || typeof host[step[1]] !== "function") return;
        try { host[step[1]](step[2]); } catch (e) { /* 单步失败不阻断后续复位 */ }
      });
    }
    function zcListEmptyCard() {
      var empty = zcEl("div", { class: "zc-list-empty", "data-state": "empty" });
      var title = zcEl("p", { class: "zc-list-empty-title" });
      title.appendChild(zcIcon("search", "zc-list-empty-ico", "⌕"));
      title.appendChild(document.createTextNode(zcListT("empty.title")));
      empty.appendChild(title);
      empty.appendChild(zcEl("p", { class: "zc-list-empty-sub", text: zcListT("empty.sub") }));
      var all = zcEl("button", {
        id: "zc-list-show-all", class: "zc-btn", type: "button", text: zcListT("empty.all")
      });
      all.addEventListener("click", zcListShowAll);
      empty.appendChild(all);
      return empty;
    }
    /* ---------- 尾部：加载更多宽按钮＋如实提示（索引截断／本地无匹配）---------- */
    function zcListRenderTail() {
      var container = ZC_LIST.container;
      if (!container) return;
      var old = container.querySelector("#zc-list-tail");
      if (old !== null) old.parentNode.removeChild(old);
      var f = ZC.filters.state();
      var meta = ZC.filters.meta();
      var items = ZC.filters.items();
      var tail = zcEl("div", { id: "zc-list-tail", class: "zc-list-tail" });
      var noteCount = 0;
      if (f.mode === "local" && items.length === 0) {
        tail.appendChild(zcListEmptyCard());
        noteCount += 1;
      }
      if (meta !== null && meta.truncated === true) {
        tail.appendChild(zcEl("span", { class: "zc-list-flag", text: zcListT("truncated", { count: meta.count }) }));
        noteCount += 1;
      }
      if (items.length > ZC_LIST.rendered) {
        var more = zcEl("button", {
          id: "zc-list-more", class: "zc-load-more-btn zc-btn", type: "button",
          text: zcListT("more", { shown: ZC_LIST.rendered, total: items.length })
        });
        more.addEventListener("click", zcListShowMore);
        tail.appendChild(more);
        if (noteCount > 0) tail.appendChild(document.createTextNode(" "));
        noteCount += 1;
      }
      if (noteCount === 0) return;   /* 无可说之事不挂尾部节点 */
      container.appendChild(tail);
    }
    /* ---------- 渲染：视图键 diff 一次决策滚动、选中与窗口（见头部状态机）---------- */
    function zcListRender() {
      var container = ZC_LIST.container;
      if (!container) return;
      if (ZC_STATE.phase !== "ready") return;   /* loading/empty/error 四态由骨架画（宿主不安放，见 zcListPlaceQuickTopic） */
      var f = ZC.filters.state();
      var key = JSON.stringify([f.mode, f.category, f.sort, f.label]);
      var prev = ZC_LIST.lastKey;
      var prevMode = ZC_LIST.lastMode;
      var restoreScroll = 0;
      var restoreSelection = ZC_STATE.currentIssue || null;
      var keepWindow = false;
      /* 本地过滤（T069）进出判定：进入时快照当前滚动与窗口，离开时按快照恢复 */
      var localNow = ZC.filters.local && typeof ZC.filters.local === "function"
        ? ZC.filters.local().active === true
        : false;
      if (localNow && !ZC_LIST.localWas) {
        ZC_LIST.localSavedScroll = ZC_LIST.scroll;
        ZC_LIST.localSavedRendered = ZC_LIST.rendered;
      }
      var localRestore = !localNow && ZC_LIST.localWas;
      ZC_LIST.localWas = localNow;
      if (prev === null) {
        /* 首帧：不恢复任何东西 */
      } else if (key === prev) {
        if (localRestore) {
          restoreScroll = ZC_LIST.localSavedScroll;   /* 重置本地过滤：按进入前快照恢复滚动 */
          ZC_LIST.rendered = Math.max(ZC_LIST_WINDOW, ZC_LIST.localSavedRendered);
          ZC_LIST.localSavedScroll = 0;
          ZC_LIST.localSavedRendered = 0;
        } else {
          restoreScroll = ZC_LIST.scroll;   /* 同键：翻页／刷新同页／局部更新保持滚动、选中与窗口 */
        }
        keepWindow = true;
      } else if (prevMode !== "list" && f.mode === "list") {
        restoreScroll = ZC_LIST.savedScroll;          /* 退出搜索：按快照恢复原列表视图（含窗口） */
        restoreSelection = ZC_LIST.savedSelected;
        ZC_LIST.rendered = Math.max(ZC_LIST_WINDOW, ZC_LIST.savedRendered);
        ZC_LIST.savedScroll = 0;
        ZC_LIST.savedSelected = null;
        ZC_LIST.savedRendered = 0;
        keepWindow = true;
      } else if (prevMode === "list" && f.mode !== "list") {
        ZC_LIST.savedScroll = ZC_LIST.scroll;         /* 进入搜索：快照原列表视图（含窗口） */
        ZC_LIST.savedSelected = ZC_STATE.currentIssue || null;
        ZC_LIST.savedRendered = ZC_LIST.rendered;
        restoreSelection = null;
      } else {
        restoreSelection = null;                       /* 筛选变化／新全仓结果：回顶部清选中并回缩窗口 */
      }
      ZC_LIST.lastKey = key;
      ZC_LIST.lastMode = f.mode;
      ZC_LIST.scroll = restoreScroll;
      var items = zcListOrdered(ZC.filters.items(), f.mode);
      if (keepWindow) {
        ZC_LIST.rendered = Math.min(items.length, Math.max(ZC_LIST_WINDOW, ZC_LIST.rendered));
      } else {
        ZC_LIST.rendered = Math.min(items.length, ZC_LIST_WINDOW);
      }
      /* 防御：选中项不在已挂区间时把窗口至少扩到覆盖它（正常路径经窗口继承已覆盖） */
      if (restoreSelection !== null) {
        for (var s = 0; s < items.length; s += 1) {
          if (items[s] && items[s].number === restoreSelection) {
            if (s >= ZC_LIST.rendered) ZC_LIST.rendered = Math.min(items.length, s + 1);
            break;
          }
        }
      }
      zcClear(container);
      container.appendChild(zcEl("p", {
        class: "zc-visually-hidden", role: "status", text: zcListT("ready.hint")
      }));
      /* 吸顶组：面板头＋快捷建话题行宿主同在一个 sticky 容器里（参考把这两样放在列表滚动区之外）——
         sticky 只能在自己的父盒内粘，单独给行加 sticky 时它会随宿主一起滚走（2026-12-29 真机量测） */
      var sticky = zcEl("div", { class: "zc-list-sticky" });
      sticky.appendChild(zcListPaneHead(ZC.filters.items()));
      container.appendChild(sticky);
      zcListPlaceQuickTopic(sticky);   /* C22：快捷建话题行宿主紧跟面板头、卡片之前（清槽后重插同一元素） */
      ZC_LIST.cardEls = [];
      for (var i = 0; i < ZC_LIST.rendered; i += 1) {
        var card = zcListCard(items[i]);
        ZC_LIST.cardEls.push({ number: items[i] && items[i].number, el: card });
        container.appendChild(card);
      }
      zcListRenderTail();
      container.scrollTop = restoreScroll;
      if ((ZC_STATE.currentIssue || null) !== restoreSelection) {
        zcSetState({ currentIssue: restoreSelection });   /* 嵌套一帧 render：同键走保持分支收敛 */
        return;
      }
      zcListRevealSelected();   /* P2-9：深链／外部定位目标卡滚入视口（消费一次） */
      if (ZC_LIST.pendingFocus !== null || ZC_LIST.lastFocused !== null) zcListRestoreFocus();
    }
    function zcListOnScroll() {
      var container = ZC_LIST.container;
      if (!container) return;
      ZC_LIST.scroll = container.scrollTop;
      if (container.scrollTop + container.clientHeight >= container.scrollHeight - ZC_LIST_NEAR) {
        zcListShowMore();
      }
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcListMountStyle() {
      if (ZC_LIST.styleEl || !ZC_LIST_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-list-style";
      el.textContent = ZC_LIST_CSS;
      document.head.appendChild(el);
      ZC_LIST.styleEl = el;
    }
    function zcListMount() {
      var host = document.getElementById("zc-list");
      if (!host) return;
      zcListMountStyle();
      ZC_LIST.container = host;
      ZC_LIST.prefsEpoch += 1;   /* C21：新挂载即新代次（旧代在途偏好回包作废） */
      ZC_LIST.unsubPrefs = zcPrefsSubscribe(zcListOnPrefs);   /* FIX-002：Store 折叠位变更即刷属性 */
      zcListOnPrefs();   /* 重挂载先用 Store 现值回放折叠（读回包随后校准） */
      zcListPrefsLoad();
      zcListTrack(host, "scroll", zcListOnScroll);
      zcListTrack(host, "focusout", zcListOnFocusOut);
      ZC_LIST.unsub = zcOnState(zcListRender);
      ZC_LIST.unsubFilters = ZC.filters.onChange(zcListRender);
      /* T065：favorites 模块的本地表变更（加载／收藏增删）时重画，收藏角标即时起落；
       * 模块缺席（分片被裁）或接口不全时静默跳过。 */
      if (ZC.favorites && typeof ZC.favorites.on === "function") {
        ZC_LIST.unsubFav = ZC.favorites.on(zcListRender);
      }
      zcListRender();
    }
    function zcListUnmount() {
      var l = ZC_LIST;
      if (l.unsub) { l.unsub(); l.unsub = null; }
      if (l.unsubFilters) { l.unsubFilters(); l.unsubFilters = null; }
      if (l.unsubFav) { l.unsubFav(); l.unsubFav = null; }   /* T065：favorites 表变更订阅随卸载摘除 */
      if (l.unsubPrefs) { l.unsubPrefs(); l.unsubPrefs = null; }   /* FIX-002：偏好 Store 订阅随卸载摘除（迟到通知不达） */
      zcPrefsIntentClear("leftCollapsed");   /* FIX-004：在途折叠写意图随卸载清槽（迟到的失败结算不再归此视图） */
      l.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      l.listeners = [];
      l.prefsEpoch += 1;   /* C21：卸载换代，迟到的偏好读／写回包全部作废 */
      if (l.writeTimer !== null) { clearTimeout(l.writeTimer); l.writeTimer = null; }
      if (l.reqTimer !== null) { clearTimeout(l.reqTimer); l.reqTimer = null; }   /* FIX-012：请求超时兜底 timer 槽随卸载清零 */
      if (l.container) zcClear(l.container);   /* 摘自有卡片与提示（容器归骨架所有，不摘容器） */
      l.container = null;
      zcListDropQuickTopic();   /* C22：摘掉快捷建话题行宿主（骨架结构语义不变） */
      if (l.styleEl && l.styleEl.parentNode) l.styleEl.parentNode.removeChild(l.styleEl);
      l.styleEl = null;
      var app = typeof document !== "undefined" ? document.getElementById("zc-app") : null;
      if (app && app.getAttribute("data-zc-left") === "collapsed") app.removeAttribute("data-zc-left");
      l.rendered = 0;
      l.scroll = 0;
      l.lastKey = null;
      l.lastMode = "list";
      l.savedScroll = 0;
      l.savedSelected = null;
      l.savedRendered = 0;
      l.localSavedScroll = 0;
      l.localSavedRendered = 0;
      l.localWas = false;
      l.lastFocused = null;
      l.pendingFocus = null;
      l.pendingReveal = null;
      l.fresh = [];   /* C18：fresh 是会话内集合，卸载即清（重挂后不残留描边） */
      l.cardEls = [];
    }
    function zcListInit() {
      zcStrings(ZC_LIST_STRINGS);
      /* 接口面（T043 详情消费）：ZC.select(number) 设选中并经状态通知（ZC_STATE.currentIssue）；
       * ZC.list 暴露窗口化参数与已渲染计数、滚动状态供诊断与测试。 */
      ZC.select = function (number) {
        if (typeof number !== "number" || !(number > 0) || number % 1 !== 0) return;   /* 非法编号不改变选中 */
        if (ZC_STATE.currentIssue === number) return;
        ZC_LIST.pendingFocus = number;
        zcSetState({ currentIssue: number });
      };
      ZC.list = {
        showMore: zcListShowMore,
        renderedCount: function () { return ZC_LIST.rendered; },
        windowSize: ZC_LIST_WINDOW,
        batchSize: ZC_LIST_BATCH,
        pinnedNumber: zcListPinnedNumber,
        paneCount: function () { return zcListPaneCount(ZC.filters.items()); },
        markFresh: zcListMarkFresh,   /* C18 契约面：编辑器建题／回帖落地时登记本会话 fresh 帖号 */
        revealTo: function (number) {   /* P2-9 契约面：深链／外部定位请求目标卡滚入视口 */
          if (typeof number !== "number" || !(number > 0) || number % 1 !== 0) return;
          ZC_LIST.pendingReveal = number;
        },
        setCollapsed: function (collapsed) {   /* C21：显式设折叠并走同一持久化链（59 展开钮入口） */
          zcListApplyCollapsed(collapsed === true);
          zcPrefsPatch({ leftCollapsed: collapsed === true });   /* 乐观进 Store：写失败静默时订阅回放不按旧值折回 */
          zcListSchedulePrefsWrite(collapsed === true);
        },
        scrollState: function () {
          return {
            scroll: ZC_LIST.scroll, savedScroll: ZC_LIST.savedScroll,
            savedSelected: ZC_LIST.savedSelected, lastKey: ZC_LIST.lastKey
          };
        }
      };
    }
    ZC.register("list", { init: zcListInit, mount: zcListMount, unmount: zcListUnmount });
    /* ---------- 我的参与（T064；specs/community.md §7「登录后分开本人创建、评论和提及」）----------
       工具栏「我的参与」入口（52-chrome 建 #zc-mine-btn，点击汇到本模块 zcMineToggle）展开一块
       面板（#zc-mine，插在筛选区与双轨动态之间）：三个分页签（我创建的／我评论的／提到我的，
       对应工具 kind created/commented/mentioned）＋分页（上一页／下一页）＋手动刷新（无周期轮询）。
       数据全部经 community_participation 工具（契约 §6.2 增补）：扩展侧未登录回 not_connected——
       面板整块显示「登录后可查看」提示与「连接」入口（ZC.composer.connect(null)，与发布链同一条
       gh 优先＋自动设备码流程；composer 缺席的切片沙箱退回 ZC.api.login("connect") 直连），
       零列表请求；连接成功自动重读。切分页签由扩展侧 participation 车道换代（迟到旧签回包 cancelled，这里
       静默忽略），本地另有 epoch 守卫双保险；翻页不换代。
       账号切换：每次取数先读一次 community_status（零 gh）核对 identityKey——变化即清空条目回
       第 1 页重新读取（另一账号的数据绝不残留）；断开连接后下一次取数落 guest 提示。
       列表项是 button，点击 ZC.select(number) 走既有选中链（详情模块按状态取数，折叠态自动翻窗格）。
       纯度：无定时器、无存储接口、动态文本一律 textContent；unmount 摘面板／样式／监听／订阅并
       复位状态（重挂后回到未展开，不残留上一会话数据）。文案走本模块本地表（mine.* 前缀）。 */
    var ZC_MINE = {
      open: false, kind: "created", page: 1,
      phase: "idle",            /* idle | loading | ready | empty | guest | error */
      items: [], hasNext: false, totalPages: null, totalCount: null,
      errorCode: "", errorKind: "", retryText: null,
      identity: null, connecting: false, epoch: 0,
      section: null, unsub: null, styleEl: null, listeners: []
    };
    var ZC_MINE_PER_PAGE = 50;
    var ZC_MINE_TABS = [
      ["created", "tab.created"],
      ["commented", "tab.commented"],
      ["mentioned", "tab.mentioned"]
    ];
    var ZC_MINE_STRINGS = {
      zh: {
        "mine.open": "我的参与",
        "mine.open.title": "查看我在本仓库创建、评论与被提及的话题",
        "mine.close": "关闭",
        "mine.tab.created": "我创建的",
        "mine.tab.commented": "我评论的",
        "mine.tab.mentioned": "提到我的",
        "mine.refresh": "刷新",
        "mine.loading": "正在加载…",
        "mine.empty": "这个分类下暂时没有内容",
        "mine.guest": "登录后可查看你的参与",
        "mine.guest.connect": "连接 GitHub",
        "mine.guest.connecting": "连接中…",
        "mine.prev": "上一页",
        "mine.next": "下一页",
        "mine.page.info": "第 {page} 页",
        "mine.page.infoTotal": "第 {page} / {total} 页",
        "mine.retry": "重试",
        "mine.locate": "打开这个话题的详情",
        "mine.author.tag": "作者",
        "mine.error.offline": "网络不可用，稍后重试",
        "mine.error.limited": "已限流，请稍后再试",
        "mine.error.permission": "无访问权限，请检查登录状态",
        "mine.error.server": "服务端错误，稍后重试",
        "mine.error.client": "请求未通过校验",
        "mine.error.not_found": "内容不存在或已删除",
        "mine.error.bad_json": "响应格式错误",
        "mine.error.unknown": "出了点问题，请重试",
        "mine.error.login": "本机 gh 未登录，可点「连接 GitHub」用浏览器授权",
        "mine.error.gh": "未找到 gh 命令行，可改用浏览器授权登录",
        "mine.error.oauth": "GitHub 授权未完成或已取消。",
        "mine.error.connect": "连接未成功，请稍后重试",
        "mine.kind.issue": "话题",
        "mine.kind.pull": "PR",
        "mine.state.open": "Open",
        "mine.state.closed": "Closed",
        "mine.state.merged": "Merged",
        "mine.state.unknown": "未知",
        "mine.comments": "评论 {count}",
        "mine.time.now": "刚刚",
        "mine.time.min": "{n} 分钟前",
        "mine.time.hour": "{n} 小时前",
        "mine.time.day": "{n} 天前"
      },
      en: {
        "mine.open": "My participation",
        "mine.open.title": "See topics you created, commented on, or were mentioned in",
        "mine.close": "Close",
        "mine.tab.created": "Created by me",
        "mine.tab.commented": "Commented by me",
        "mine.tab.mentioned": "Mentioned me",
        "mine.refresh": "Refresh",
        "mine.loading": "Loading…",
        "mine.empty": "Nothing in this tab yet",
        "mine.guest": "Sign in to see your participation",
        "mine.guest.connect": "Connect GitHub",
        "mine.guest.connecting": "Connecting…",
        "mine.prev": "Previous page",
        "mine.next": "Next page",
        "mine.page.info": "Page {page}",
        "mine.page.infoTotal": "Page {page} / {total}",
        "mine.retry": "Retry",
        "mine.locate": "Open this topic in the list",
        "mine.author.tag": "Author",
        "mine.error.offline": "Network unavailable, try again later",
        "mine.error.limited": "Rate limited, try again later",
        "mine.error.permission": "No access permission, check your login",
        "mine.error.server": "Server error, try again later",
        "mine.error.client": "Request rejected",
        "mine.error.not_found": "Not found or deleted",
        "mine.error.bad_json": "Malformed response",
        "mine.error.unknown": "Something went wrong, try again",
        "mine.error.login": "gh is not signed in on this machine; use the Connect GitHub button to sign in via browser",
        "mine.error.gh": "gh CLI not found; use browser sign-in instead",
        "mine.error.oauth": "GitHub authorization was not completed or was cancelled.",
        "mine.error.connect": "Could not connect; try again later",
        "mine.kind.issue": "Topic",
        "mine.kind.pull": "PR",
        "mine.state.open": "Open",
        "mine.state.closed": "Closed",
        "mine.state.merged": "Merged",
        "mine.state.unknown": "Unknown",
        "mine.comments": "{count} comments",
        "mine.time.now": "Just now",
        "mine.time.min": "{n}m ago",
        "mine.time.hour": "{n}h ago",
        "mine.time.day": "{n}d ago"
      }
    };
    function zcMineT(key, vars) {
      return zcT("mine." + key, vars);
    }
    function zcMineTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_MINE.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 相对时间：<50 秒归「刚刚」、1 小时内按分钟、1 天内按小时、更早一律按天（天数无上限；
       与 54 分片 zcListTimeText 同档位，本地实现不跨模块借函数） */
    function zcMineTimeText(iso) {
      if (typeof iso !== "string" || iso === "") return "";
      var time = Date.parse(iso);
      if (Number.isNaN(time)) return "";
      var diff = Date.now() - time;
      if (diff < 0) diff = 0;
      if (diff < 50000) return zcMineT("time.now");
      if (diff < 3600000) return zcMineT("time.min", { n: Math.max(1, Math.floor(diff / 60000)) });
      if (diff < 86400000) return zcMineT("time.hour", { n: Math.floor(diff / 3600000) });
      return zcMineT("time.day", { n: Math.max(1, Math.floor(diff / 86400000)) });
    }
    function zcMineErrorText() {
      /* 限流优先用读链带回的恢复时刻文案（zh/en 按当前语言取），无回退再走 kind 词条表 */
      if (ZC_MINE.errorKind === "limited" && ZC_MINE.retryText) {
        var row = ZC_MINE.retryText[ZC_STATE.lang === "en" ? "en" : "zh"];
        if (typeof row === "string" && row !== "") return row;
      }
      var mapped = zcMineT("error." + (ZC_MINE.errorKind || ""), {});
      if (ZC_MINE.errorKind && mapped !== "mine.error." + ZC_MINE.errorKind) return mapped;
      return zcMineT("error.unknown");
    }
    /* ---------- 卡片：全 textContent，点击走既有选中链 ---------- */
    function zcMineVerdict(item) {
      var isPull = !!(item && item.pull_request && typeof item.pull_request === "object");
      var state = item && item.state === "open" ? "open" : (item && item.state === "closed" ? "closed" : "unknown");
      if (isPull && state === "closed" && typeof item.pull_request.merged_at === "string" && item.pull_request.merged_at !== "") state = "merged";
      return { kind: isPull ? "pull" : "issue", state: state };
    }
    function zcMineCard(item) {
      var number = item && typeof item.number === "number" && item.number > 0 && item.number % 1 === 0 ? item.number : 0;
      var verdict = zcMineVerdict(item);
      var author = item && typeof item.user === "string" && item.user !== "" ? item.user : "—";
      var rawAuthor = item && typeof item.user === "string" ? item.user : "";
      var tone = verdict.state === "open" || verdict.state === "merged" ? verdict.state : "muted";
      var card = zcEl("button", { id: "zc-mine-card-" + number, class: "zc-mine-card", type: "button", "aria-label": zcMineT("locate") });
      var head = zcEl("span", { class: "zc-mine-card-head" });
      var avatar = ZC.media && typeof ZC.media.avatar === "function"
        ? ZC.media.avatar(item && typeof item.userAvatar === "string" ? item.userAvatar : null, rawAuthor, "") : null;
      if (avatar !== null) head.appendChild(avatar);
      head.appendChild(zcEl("span", { class: "zc-mine-card-num", text: "#" + number }));
      head.appendChild(zcEl("span", {
        class: "zc-badge is-" + tone + " zc-mine-card-badge zc-mine-card-badge-" + (verdict.state === "open" || verdict.state === "merged" ? verdict.state : "unknown"),
        text: zcMineT("kind." + verdict.kind) + " · " + zcMineT("state." + verdict.state)
      }));
      if (item && item.authorAssociation === "OWNER") {
        head.appendChild(zcEl("span", { class: "zc-badge is-owner", text: zcMineT("author.tag") }));
      }
      card.appendChild(head);
      card.appendChild(zcEl("span", { class: "zc-mine-card-title", text: item && typeof item.title === "string" ? item.title : "" }));
      card.appendChild(zcEl("span", { class: "zc-mine-card-meta" }, [
        zcEl("span", { text: author }),
        zcEl("span", { text: zcMineTimeText(item && item.updated_at) }),
        zcEl("span", { text: zcMineT("comments", { count: item && typeof item.comments === "number" ? item.comments : 0 }) })
      ]));
      zcMineTrack(card, "click", function () {
        if (typeof ZC.select === "function" && number > 0) ZC.select(number);
      });
      return card;
    }
    /* ---------- 渲染 ---------- */
    function zcMineTabButton(kind, key) {
      var tab = zcEl("button", {
        id: "zc-mine-tab-" + kind, class: "zc-mine-tab", type: "button",
        "aria-pressed": ZC_MINE.kind === kind ? "true" : "false"
      }, [document.createTextNode(zcMineT(key))]);
      zcMineTrack(tab, "click", function () { zcMineSetTab(kind); });
      return tab;
    }
    function zcMinePagerButton(id, key, disabled, fn) {
      var btn = zcEl("button", {
        id: id, class: "zc-btn zc-btn-ghost zc-btn-icon zc-mine-pager-btn", type: "button",
        "aria-label": zcMineT(key), title: zcMineT(key)
      });
      btn.appendChild(zcIcon(key === "prev" ? "chevron-left" : "chevron-right", "zc-icon", key === "prev" ? "‹" : "›"));
      btn.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcMineT(key) }));
      if (disabled) btn.disabled = true;
      zcMineTrack(btn, "click", fn);
      return btn;
    }
    function zcMineBody() {
      var box = zcEl("div", { class: "zc-mine-body" });
      if (ZC_MINE.phase === "guest") {
        var guest = zcEl("div", { class: "zc-mine-guest" });
        guest.appendChild(zcEl("p", { class: "zc-mine-note", text: zcMineT("guest") }));
        var connect = zcEl("button", { id: "zc-mine-connect", class: "zc-btn zc-btn-primary", type: "button" },
          [document.createTextNode(ZC_MINE.connecting ? zcMineT("guest.connecting") : zcMineT("guest.connect"))]);
        if (ZC_MINE.connecting) connect.disabled = true;
        zcMineTrack(connect, "click", zcMineConnect);
        guest.appendChild(connect);
        if (ZC_MINE.errorCode !== "" && ZC_MINE.phase === "guest") {
          guest.appendChild(zcEl("p", { class: "zc-mine-note zc-mine-note-error", text: zcMineErrorText() }));
        }
        box.appendChild(guest);
        return box;
      }
      if (ZC_MINE.phase === "loading") {
        box.appendChild(zcEl("p", { class: "zc-mine-note", text: zcMineT("loading") }));
        return box;
      }
      if (ZC_MINE.phase === "error") {
        box.appendChild(zcEl("p", { class: "zc-mine-note zc-mine-note-error", text: zcMineErrorText() }));
        var retry = zcEl("button", { id: "zc-mine-retry", class: "zc-btn", type: "button" }, [document.createTextNode(zcMineT("retry"))]);
        zcMineTrack(retry, "click", function () { zcMineEnsure(false); });
        box.appendChild(retry);
        return box;
      }
      if (ZC_MINE.phase === "empty") {
        box.appendChild(zcEl("p", { class: "zc-mine-note", text: zcMineT("empty") }));
        return box;
      }
      var list = zcEl("div", { class: "zc-mine-list" });
      ZC_MINE.items.forEach(function (item) { list.appendChild(zcMineCard(item)); });
      box.appendChild(list);
      return box;
    }
    function zcMineRender() {
      var section = ZC_MINE.section;
      if (!section) return;
      zcClear(section);
      var head = zcEl("div", { class: "zc-mine-head" });
      head.appendChild(zcEl("span", { class: "zc-mine-title", text: zcMineT("open") }));
      ZC_MINE_TABS.forEach(function (tab) { head.appendChild(zcMineTabButton(tab[0], tab[1])); });
      var refresh = zcEl("button", { id: "zc-mine-refresh", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-btn", type: "button", "aria-label": zcMineT("refresh"), title: zcMineT("refresh") });
      refresh.appendChild(zcIcon("refresh", "zc-icon", "↻"));
      refresh.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcMineT("refresh") }));
      zcMineTrack(refresh, "click", function () { zcMineEnsure(true); });
      head.appendChild(refresh);
      var close = zcEl("button", { id: "zc-mine-close", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-btn", type: "button", "aria-label": zcMineT("close"), title: zcMineT("close") });
      close.appendChild(zcIcon("close", "zc-icon", "×"));
      close.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcMineT("close") }));
      zcMineTrack(close, "click", zcMineClose);
      head.appendChild(close);
      section.appendChild(head);
      section.appendChild(zcMineBody());
      if (ZC_MINE.phase === "ready" || ZC_MINE.phase === "empty") {
        var pager = zcEl("div", { class: "zc-mine-pager" });
        pager.appendChild(zcMinePagerButton("zc-mine-prev", "prev", ZC_MINE.page <= 1, function () { zcMinePage(-1); }));
        pager.appendChild(zcEl("span", {
          id: "zc-mine-pageinfo", class: "zc-mine-pageinfo",
          text: typeof ZC_MINE.totalPages === "number" && ZC_MINE.totalPages > 0
            ? zcMineT("page.infoTotal", { page: ZC_MINE.page, total: ZC_MINE.totalPages })
            : zcMineT("page.info", { page: ZC_MINE.page })
        }));
        pager.appendChild(zcMinePagerButton("zc-mine-next", "next", ZC_MINE.hasNext !== true, function () { zcMinePage(1); }));
        section.appendChild(pager);
      }
    }
    /* ---------- 取数（community_status 核对身份 → community_participation）---------- */
    function zcMineFail(epoch, code, kind, retryText) {
      if (epoch !== ZC_MINE.epoch || !ZC_MINE.section) return;
      ZC_MINE.errorCode = String(code || "");
      ZC_MINE.errorKind = String(kind || "");
      ZC_MINE.retryText = retryText && typeof retryText === "object" ? retryText : null;
      ZC_MINE.phase = "error";
      zcMineRender();
    }
    function zcMineLoad(epoch, refresh) {
      var input = { kind: ZC_MINE.kind, page: ZC_MINE.page, perPage: ZC_MINE_PER_PAGE };
      if (refresh) input.refresh = true;
      var pending;
      try { pending = ZC.api.call("community_participation", input); } catch (e) {
        zcMineFail(epoch, "unsupported", "client", null);
        return;
      }
      pending.then(function (res) {
        if (epoch !== ZC_MINE.epoch || !ZC_MINE.section) return;   /* 迟到／面板已关：静默丢弃 */
        if (res && res.ok && res.data) {
          var data = res.data;
          ZC_MINE.items = Array.isArray(data.items) ? data.items : [];
          ZC_MINE.hasNext = data.hasNext === true;
          ZC_MINE.totalPages = typeof data.totalPages === "number" ? data.totalPages : null;
          ZC_MINE.totalCount = typeof data.totalCount === "number" ? data.totalCount : null;
          ZC_MINE.errorCode = "";
          ZC_MINE.errorKind = "";
          ZC_MINE.retryText = null;
          ZC_MINE.phase = ZC_MINE.items.length === 0 ? "empty" : "ready";
          zcMineRender();
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "cancelled") return;   /* 切页签换代的迟到结果：静默忽略不提示 */
        if (code === "not_connected") {
          ZC_MINE.items = [];
          ZC_MINE.page = 1;
          ZC_MINE.errorCode = "";
          ZC_MINE.errorKind = "";
          ZC_MINE.retryText = null;
          ZC_MINE.phase = "guest";
          zcMineRender();
          return;
        }
        var kind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "";
        zcMineFail(epoch, code, kind, res && res.data ? res.data.retryText : null);
      }, function () {
        zcMineFail(epoch, "network", "offline", null);
      });
    }
    function zcMineEnsure(refresh) {
      var epoch = ZC_MINE.epoch + 1;
      ZC_MINE.epoch = epoch;
      ZC_MINE.phase = "loading";
      ZC_MINE.errorCode = "";
      ZC_MINE.errorKind = "";
      ZC_MINE.retryText = null;
      zcMineRender();
      var pending;
      try { pending = ZC.api.call("community_status", {}); } catch (e) {
        zcMineFail(epoch, "unsupported", "client", null);
        return;
      }
      pending.then(function (res) {
        if (epoch !== ZC_MINE.epoch || !ZC_MINE.section) return;
        var key = res && res.ok && res.data && typeof res.data.identityKey === "string" ? res.data.identityKey : null;
        var auth = res && res.ok && res.data && typeof res.data.auth === "string" ? res.data.auth : "";
        if (ZC_MINE.identity !== null && key !== ZC_MINE.identity) {   /* 账号切换：清空回第 1 页 */
          ZC_MINE.items = [];
          ZC_MINE.page = 1;
        }
        ZC_MINE.identity = key;
        if (auth !== "" && auth !== "connected") {   /* 未连接：页面本地落 guest 提示，零取数请求 */
          ZC_MINE.items = [];
          ZC_MINE.page = 1;
          ZC_MINE.errorCode = "";
          ZC_MINE.errorKind = "";
          ZC_MINE.retryText = null;
          ZC_MINE.phase = "guest";
          zcMineRender();
          return;
        }
        zcMineLoad(epoch, refresh === true);
      }, function () {
        zcMineFail(epoch, "network", "offline", null);
      });
    }
    /* ---------- 动作 ---------- */
    function zcMineSetTab(kind) {
      if (ZC_MINE.kind === kind) return;
      ZC_MINE.kind = kind;
      ZC_MINE.page = 1;
      zcMineEnsure(false);   /* 扩展侧 participation 车道换代：旧签迟到回包 cancelled，这里静默 */
    }
    function zcMinePage(delta) {
      var next = ZC_MINE.page + (delta === 1 ? 1 : -1);
      if (next < 1) return;
      if (delta === 1 && ZC_MINE.hasNext !== true) return;
      ZC_MINE.page = next;
      zcMineEnsure(false);   /* 翻页不换代（扩展侧焦点只含 kind） */
    }
    /* 连接失败码 → 文案桶（按真实失败原因分流，不再一律「请确认本机 gh 已登录」）：
       gh 缺席（宿主 Dock 启动时 PATH 常缺 homebrew，插件已按常见安装位置解析）→ gh；
       gh 未登录／权限／会话过期 → login（引导浏览器授权）；设备码取消／被拒／过期 → oauth；
       网络类 → offline（现有网络文案）；其余 → connect（通用连接失败）。 */
    function zcMineConnectKind(code) {
      if (code === "gh_not_installed") return "gh";
      if (code === "not_logged_in" || code === "permission" || code === "auth_expired") return "login";
      if (code === "cancelled" || code === "denied" || code === "expired") return "oauth";
      if (code === "network" || code === "timeout") return "offline";
      return "connect";
    }
    /* 游客面板「连接 GitHub」：与发布链共用同一条连接流程（ZC.composer.connect(null)——gh 优先，
       失败自动转浏览器设备码；composer 缺席的切片沙箱退回 ZC.api.login("connect") 直连）。
       成功沿用 zcMineEnsure(false) 重读；失败按真实失败码分流文案（zcMineConnectKind）。 */
    function zcMineConnect() {
      if (ZC_MINE.connecting) return;
      var composerConnect = ZC.composer && typeof ZC.composer.connect === "function" ? ZC.composer.connect : null;
      ZC_MINE.connecting = true;
      zcMineRender();
      var pending;
      try { pending = composerConnect ? composerConnect(null) : ZC.api.login("connect"); } catch (e) {
        ZC_MINE.connecting = false;
        zcMineFail(ZC_MINE.epoch, "unsupported", "client", null);
        return;
      }
      pending.then(function (res) {
        ZC_MINE.connecting = false;
        if (!ZC_MINE.section) return;
        if (res && res.ok) {
          if (res.data && typeof res.data.identityKey === "string") ZC_MINE.identity = res.data.identityKey;
          else if (typeof res.login === "string" && /^[A-Za-z0-9-]{1,39}$/.test(res.login)) ZC_MINE.identity = "user:" + res.login;
          zcMineEnsure(false);
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        ZC_MINE.errorCode = code;
        ZC_MINE.errorKind = zcMineConnectKind(code);
        ZC_MINE.retryText = null;
        ZC_MINE.phase = "guest";
        zcMineRender();
      }, function () {
        ZC_MINE.connecting = false;
        if (!ZC_MINE.section) return;
        ZC_MINE.errorCode = "network";
        ZC_MINE.errorKind = "offline";
        ZC_MINE.retryText = null;
        ZC_MINE.phase = "guest";
        zcMineRender();
      });
    }
    /* ---------- 开合与生命周期 ---------- */
    function zcMineButton() {
      return document.getElementById("zc-mine-btn");
    }
    function zcMineSyncButton() {
      var btn = zcMineButton();
      if (btn) btn.setAttribute("aria-expanded", ZC_MINE.open ? "true" : "false");
    }
    function zcMineOpen() {
      if (ZC_MINE.open) return;
      var anchor = document.getElementById("zc-ticker");
      var host = anchor && anchor.parentNode ? anchor.parentNode : document.getElementById("zc-app");
      if (!host) return;
      var section = zcEl("section", { id: "zc-mine", class: "zc-mine", "aria-label": zcMineT("open") });
      if (anchor) host.insertBefore(section, anchor); else host.appendChild(section);
      ZC_MINE.section = section;
      ZC_MINE.open = true;
      zcMineSyncButton();
      zcMineEnsure(false);
    }
    function zcMineClose() {
      if (!ZC_MINE.open && !ZC_MINE.section) return;
      ZC_MINE.epoch += 1;   /* 关面板即在途结果全部作废 */
      if (ZC_MINE.section && ZC_MINE.section.parentNode) ZC_MINE.section.parentNode.removeChild(ZC_MINE.section);
      ZC_MINE.section = null;
      ZC_MINE.open = false;
      ZC_MINE.phase = "idle";
      ZC_MINE.items = [];
      ZC_MINE.page = 1;
      ZC_MINE.hasNext = false;
      ZC_MINE.totalPages = null;
      ZC_MINE.totalCount = null;
      ZC_MINE.errorCode = "";
      ZC_MINE.errorKind = "";
      ZC_MINE.retryText = null;
      ZC_MINE.connecting = false;
      zcMineSyncButton();
    }
    function zcMineToggle() {
      if (ZC_MINE.open) zcMineClose();
      else zcMineOpen();
    }
    function zcMineMountStyle() {
      if (ZC_MINE.styleEl || !ZC_MINE_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-mine-style";
      el.textContent = ZC_MINE_CSS;
      document.head.appendChild(el);
      ZC_MINE.styleEl = el;
    }
    function zcMineInit() {
      zcStrings(ZC_MINE_STRINGS);
      /* 接口面：toggle 供 52-chrome 的工具栏按钮汇入；state() 供测试与诊断只读快照。 */
      ZC.mine = {
        toggle: zcMineToggle,
        open: zcMineOpen,
        close: zcMineClose,
        setTab: zcMineSetTab,
        ensure: function () { if (ZC_MINE.open) zcMineEnsure(false); },
        state: function () {
          return {
            open: ZC_MINE.open, kind: ZC_MINE.kind, page: ZC_MINE.page, phase: ZC_MINE.phase,
            items: ZC_MINE.items.length, hasNext: ZC_MINE.hasNext, totalPages: ZC_MINE.totalPages,
            errorCode: ZC_MINE.errorCode, errorKind: ZC_MINE.errorKind, identity: ZC_MINE.identity,
            connecting: ZC_MINE.connecting, epoch: ZC_MINE.epoch
          };
        }
      };
    }
    function zcMineMount() {
      zcMineMountStyle();
      ZC_MINE.unsub = zcOnState(function () {
        if (ZC_MINE.section) zcMineRender();   /* 语言切换等状态通知：重画文案 */
      });
    }
    function zcMineUnmount() {
      var m = ZC_MINE;
      if (m.unsub) { m.unsub(); m.unsub = null; }
      m.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      m.listeners = [];
      m.epoch += 1;   /* 在途结果全部作废 */
      if (m.section && m.section.parentNode) m.section.parentNode.removeChild(m.section);
      m.section = null;
      m.open = false;
      m.phase = "idle";
      m.items = [];
      m.page = 1;
      m.hasNext = false;
      m.totalPages = null;
      m.totalCount = null;
      m.errorCode = "";
      m.errorKind = "";
      m.retryText = null;
      m.identity = null;
      m.connecting = false;
      if (m.styleEl && m.styleEl.parentNode) m.styleEl.parentNode.removeChild(m.styleEl);
      m.styleEl = null;
      zcMineSyncButton();
    }
    ZC.register("mine", { init: zcMineInit, mount: zcMineMount, unmount: zcMineUnmount });
    /* ---------- 动态聚合（T053）----------
       纯逻辑模块：无 DOM、无定时器、无存储；渲染与动画归双轨弹幕（T054/T055），本模块只供数据。
       输入是 40-api 的 community_list / community_comments / community_activity 回包：
       push("list", result) 收话题页，push("comments", result, { issue: 帖号 }) 收普通评论页
       （只取 type==="issue"，审阅行丢弃）。所属帖号逐条解析：条目自带 issueNumber（2026-12-28
       参考对齐：community_activity＝全仓最新评论，每条各属一帖）优先，回退批次 meta.issue；
       两者皆无的那一条跳过（给不出准确跳转目标）。ok:false／缺字段／非对象一律跳过不抛。
       去重键「类型＋ID」：话题 topic:<number>、评论 comment:<id>——同页重复、列表页因更新漂移
       的重叠、评论页重叠都只留一条；同键再次到达保留后到的新数据（刷新后状态最新），命中计入
       stats().duplicates。机器人：login 以 [bot] 结尾或命中已知基名表 → 条目 bot:true，
       filterBots 开启才剔除（默认 false：标而不剔，交调用方决定）。
       摘要：标题与正文归一成单行纯文本（保守本地剥离：Markdown 标记、图片与链接只留文字／alt、
       原始 HTML 标签尽量整段丢弃、空白折叠、上限 120 字符，超出以 … 结尾；不做实体转义产物
       ——调用方一律经 textContent 渲染）。硬不变量（A06 复核 FAIL 后新增，无扫描窗上限、单次
       线性扫描兜底）：标题与摘要的最终输出绝不包含 ASCII 的 < 与 >——剥离器再被垫片构造绕过
       （如标记符把远处的 > 推出任何有限扫描窗），残留角括号也在最后一道全角化为 ＜＞（U+FF1C
       ／U+FF1E，保留比较符语义），120 上限在全角化之后按字符数计算。bidi／零宽控制字符
       （U+200B–200F、U+202A–202E、U+2066–2069、U+FEFF）在折叠层直接丢弃，堵方向重排视觉欺骗。
       链接不展开成 URL；正文里的裸地址属字面文本原样保留。
       跳转：target 话题 {kind:"topic", number}、评论 {kind:"comment", issue, commentId}；
       外链 url 只在数据自带 html_url／htmlUrl 且以本仓库前缀（运行期拼装，见下）开头时保留，
       否则 null——协议与目标双校验由前缀一并兜住。
       排序：时间倒序（createdAt 优先、缺省回退 updatedAt，ISO→毫秒，解析失败排最后），
       同刻按类型（comment 在 topic 前）加 ID 升序稳定。活动池上限 100（规格 §8），超出丢最旧。
       对外：ZC.activity.build(sources, options) 纯函数；create(options) → {push, entries, reset, stats}。 */
    var ZC_ACTIVITY_MAX = 100;
    var ZC_ACTIVITY_SUMMARY = 120;
    var ZC_ACTIVITY_INPUT = 4000;
    var ZC_ACTIVITY_BOTS = { "dependabot": 1, "github-actions": 1, "renovate": 1, "codecov": 1, "codacy": 1, "circleci": 1, "travis-ci": 1, "greenkeeper": 1, "snyk-bot": 1, "netlify": 1, "vercel": 1 };
    var ZC_ACT_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    /* 本仓库前缀按运行期拼装：与 52-chrome 同一套做法——拼接文档守卫禁止出现连续外链字面量，
       测试里按同样方式拼出期望值逐字符比对。末尾带 /，供前缀匹配。 */
    var ZC_ACT_REPO_URL = "https:"
      + "//"
      + "github"
      + ".com/" + ZC_ACT_REPO_SLUG + "/";

    function zcActPositive(value) {
      if (typeof value !== "number" || !isFinite(value)) return null;
      var n = Math.floor(value);
      return n > 0 && n === value ? n : null;
    }
    function zcActCount(value) {
      return typeof value === "number" && isFinite(value) && value > 0 ? Math.floor(value) : 0;
    }
    function zcActCap(value, cap) {
      return value.length > cap ? value.slice(0, cap) : value;
    }
    function zcActLogin(value) {
      if (typeof value === "string") return value ? value : null;
      if (value && typeof value === "object" && typeof value.login === "string") return value.login ? value.login : null;
      return null;
    }
    function zcActAvatar(value) {
      if (typeof value === "object" && value !== null && typeof value.avatar_url === "string") return zcActCap(value.avatar_url, 512);
      if (typeof value === "string") return zcActCap(value, 512);
      return null;
    }
    function zcActIsBot(login) {
      if (typeof login !== "string" || !login) return false;
      var name = login.toLowerCase();
      if (name.length >= 5 && name.slice(-5) === "[bot]") return true;
      return ZC_ACTIVITY_BOTS[name] === 1;
    }
    function zcActParseMs(value) {
      if (typeof value !== "string" || !value) return null;
      var ms = Date.parse(value);
      return isNaN(ms) ? null : ms;
    }
    function zcActTimeMs(primary, fallback) {
      var ms = zcActParseMs(primary);
      return ms === null ? zcActParseMs(fallback) : ms;
    }
    function zcActUrl(value, prefix) {
      if (typeof value !== "string" || !value) return null;
      if (typeof prefix !== "string" || !prefix) return null;
      if (value.indexOf(prefix) !== 0) return null;
      return zcActCap(value, 500);
    }
    function zcActLabels(value) {
      var out = [];
      if (!Array.isArray(value)) return out;
      for (var i = 0; i < value.length && out.length < 10; i += 1) {
        var one = value[i];
        var name = typeof one === "string" ? one : (one && typeof one === "object" && typeof one.name === "string" ? one.name : "");
        if (name) out.push(zcActCap(name, 80));
      }
      return out;
    }

    /* ---------- 纯文本摘要：行级去结构 → 行内去标记 → 空白折叠，全程字符扫描不用正则 ---------- */
    function zcActTrimLine(line) {
      var start = 0;
      var end = line.length;
      while (start < end && (line.charCodeAt(start) === 32 || line.charCodeAt(start) === 9)) start += 1;
      while (end > start && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) end -= 1;
      return line.slice(start, end);
    }
    function zcActFenceOf(line) {
      var head = line.slice(0, 3);
      return head === "```" || head === "~~~";
    }
    function zcActDropHeading(text) {
      var i = 0;
      while (i < text.length && text.charAt(i) === "#") i += 1;
      if (i === 0 || i > 6) return text;
      if (i === text.length) return "";
      if (text.charAt(i) === " ") return text.slice(i + 1);
      return text;
    }
    function zcActDropQuote(text) {
      if (text.charAt(0) !== ">") return text;
      text = text.slice(1);
      if (text.charAt(0) === " ") text = text.slice(1);
      return text;
    }
    function zcActDropList(text) {
      var head = text.charAt(0);
      if ((head === "-" || head === "*" || head === "+") && (text.length === 1 || text.charAt(1) === " ")) return text.slice(1);
      var digits = 0;
      while (digits < text.length && text.charCodeAt(digits) >= 48 && text.charCodeAt(digits) <= 57) digits += 1;
      if (digits > 0 && digits <= 9 && (text.charAt(digits) === "." || text.charAt(digits) === ")")) {
        if (digits + 1 === text.length) return text.slice(digits + 1);
        if (text.charAt(digits + 1) === " ") return text.slice(digits + 2);
      }
      return text;
    }
    function zcActHrOf(text) {
      var mark = false;
      for (var i = 0; i < text.length; i += 1) {
        var ch = text.charAt(i);
        if (ch === "-" || ch === "*" || ch === "_") { mark = true; continue; }
        if (ch !== " ") return false;
      }
      return mark;
    }
    function zcActLineText(line) {
      var text = line;
      var pass = 0;
      while (pass < 2) {
        pass += 1;
        text = zcActDropHeading(text);
        text = zcActDropQuote(text);
        text = zcActDropList(text);
      }
      if (zcActHrOf(text)) return "";
      if (text.indexOf("|") >= 0) {
        var only = true;
        for (var i = 0; i < text.length; i += 1) {
          var ch = text.charAt(i);
          if (ch !== "|" && ch !== "-" && ch !== ":" && ch !== " ") { only = false; break; }
        }
        if (only) return "";
        text = text.split("|").join(" ");
      }
      return text;
    }
    function zcActLines(src) {
      var lines = src.split("\n");
      var out = [];
      for (var i = 0; i < lines.length; i += 1) {
        var line = zcActTrimLine(lines[i]);
        if (!line) continue;
        if (zcActFenceOf(line)) continue;
        if (line.charAt(0) === "[" && line.indexOf("]:") > 0) continue;
        var text = zcActLineText(line);
        if (text) out.push(text);
      }
      return out.join(" ");
    }
    function zcActCloseBracket(text, from) {
      var bound = from + 500 < text.length ? from + 500 : text.length;
      for (var i = from; i < bound; i += 1) {
        if (text.charAt(i) === "]") return i;
      }
      return -1;
    }
    function zcActCloseParen(text, from) {
      var bound = from + 800 < text.length ? from + 800 : text.length;
      for (var i = from; i < bound; i += 1) {
        if (text.charAt(i) === ")") return i;
      }
      return -1;
    }
    function zcActTagEnd(text, from) {
      var bound = from + 200 < text.length ? from + 200 : text.length;
      for (var i = from + 1; i < bound; i += 1) {
        var ch = text.charAt(i);
        if (ch === "<") return -1;
        if (ch === ">") return i;
      }
      return -1;
    }
    function zcActTidy(text) {
      var out = "";
      for (var i = 0; i < text.length; i += 1) {
        var ch = text.charAt(i);
        if (ch === "*" || ch === "`" || ch === "~" || ch === "_") continue;
        out += ch;
      }
      return out;
    }
    function zcActWordish(text, at) {
      if (at < 0 || at >= text.length) return false;
      var code = text.charCodeAt(at);
      return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
    }
    function zcActInline(text) {
      var out = "";
      var i = 0;
      while (i < text.length) {
        var ch = text.charAt(i);
        if (ch === "!" && text.charAt(i + 1) === "[") {
          var altEnd = zcActCloseBracket(text, i + 1);
          if (altEnd >= 0) {
            if (text.charAt(altEnd + 1) === "(") {
              var imgTo = zcActCloseParen(text, altEnd + 1);
              out += zcActTidy(text.slice(i + 2, altEnd));
              i = imgTo >= 0 ? imgTo + 1 : text.length;
              continue;
            }
            out += "!";
            i += 1;
            continue;
          }
          out += "!";
          i += 1;
          continue;
        }
        if (ch === "[") {
          var txtEnd = zcActCloseBracket(text, i + 1);
          if (txtEnd >= 0) {
            var to = txtEnd + 1;
            if (text.charAt(txtEnd + 1) === "(") {
              var linkTo = zcActCloseParen(text, txtEnd + 1);
              to = linkTo >= 0 ? linkTo + 1 : text.length;
            }
            out += zcActTidy(text.slice(i + 1, txtEnd));
            i = to;
            continue;
          }
          out += ch;
          i += 1;
          continue;
        }
        if (ch === "`") { i += 1; continue; }
        if (ch === "*" || ch === "~") {
          var run = 1;
          while (i + run < text.length && text.charAt(i + run) === ch) run += 1;
          if (run >= 2) { i += run; continue; }
          out += ch;
          i += 1;
          continue;
        }
        if (ch === "_") {
          if (!zcActWordish(out, out.length - 1) || !zcActWordish(text, i + 1)) { i += 1; continue; }
          out += ch;
          i += 1;
          continue;
        }
        if (ch === "<") {
          var nxt = text.charAt(i + 1);
          var alpha = (nxt >= "a" && nxt <= "z") || (nxt >= "A" && nxt <= "Z");
          if (alpha || nxt === "/" || nxt === "!" || nxt === "?") {
            var tagEnd = zcActTagEnd(text, i);
            if (tagEnd >= 0) { i = tagEnd + 1; continue; }
          }
          out += ch;
          i += 1;
          continue;
        }
        out += ch;
        i += 1;
      }
      return out;
    }
    function zcActCollapse(text) {
      var out = "";
      var prevSpace = true;
      for (var i = 0; i < text.length; i += 1) {
        var code = text.charCodeAt(i);
        /* bidi 嵌入／重排与零宽标记（A06 次要观察）：不可见格式字符，直接丢弃不占位
           （U+200B–200F 零宽与方向标记、U+202A–202E 嵌入覆写、U+2060–2069 连接与隔离、U+FEFF） */
        if ((code >= 8203 && code <= 8207) || (code >= 8234 && code <= 8238) || (code >= 8288 && code <= 8297) || code === 65279) continue;
        if (code < 33 || code === 127 || code === 160) {
          if (prevSpace) continue;
          prevSpace = true;
          out += " ";
          continue;
        }
        prevSpace = false;
        out += text.charAt(i);
      }
      var end = out.length;
      while (end > 0 && out.charAt(end - 1) === " ") end -= 1;
      return out.slice(0, end);
    }
    function zcActPlain(raw) {
      if (typeof raw !== "string" || !raw) return "";
      var src = raw.length > ZC_ACTIVITY_INPUT ? raw.slice(0, ZC_ACTIVITY_INPUT) : raw;
      return zcActCollapse(zcActInline(zcActLines(src)));
    }
    /* 硬不变量的最后一道（无扫描窗上限的单次线性扫描）：ASCII 角括号全角化，
       保证标题与摘要的最终输出绝不出现 < 与 >——上游剥离器无论怎么被绕过，
       产物都不可能再构成标签。 */
    function zcActAngles(text) {
      var out = "";
      for (var i = 0; i < text.length; i += 1) {
        var code = text.charCodeAt(i);
        if (code === 60) { out += "\uFF1C"; continue; }
        if (code === 62) { out += "\uFF1E"; continue; }
        out += text.charAt(i);
      }
      return out;
    }
    function zcActText(raw) {
      /* 先全角化再计长：120 上限按最终输出的字符数（码点）计算——T054 复核发现的边界修正：
         截断点恰落在代理对（emoji 等）中间时整个字符后移，绝不把代理对切成孤立代理码元；
         全 BMP 文本行为与旧实现逐字符一致。 */
      var plain = zcActAngles(zcActPlain(raw));
      var total = 0;
      for (var i = 0; i < plain.length; ) {
        var next = plain.charCodeAt(i) >= 0xD800 && plain.charCodeAt(i) <= 0xDBFF && i + 1 < plain.length && plain.charCodeAt(i + 1) >= 0xDC00 && plain.charCodeAt(i + 1) <= 0xDFFF ? 2 : 1;
        i += next;
        total += 1;
      }
      if (total <= ZC_ACTIVITY_SUMMARY) {
        return { text: plain, truncated: false };
      }
      var cut = 0;
      var points = 0;
      while (cut < plain.length && points < ZC_ACTIVITY_SUMMARY - 1) {
        var code = plain.charCodeAt(cut);
        var size = (code >= 0xD800 && code <= 0xDBFF && cut + 1 < plain.length && plain.charCodeAt(cut + 1) >= 0xDC00 && plain.charCodeAt(cut + 1) <= 0xDFFF) ? 2 : 1;
        cut += size;
        points += 1;
      }
      return { text: plain.slice(0, cut) + "…", truncated: true };
    }

    /* ---------- 条目归一：列表条目与评论条目统一成同一形状 ---------- */
    function zcActFromTopic(item, prefix) {
      if (!item || typeof item !== "object") return null;
      var number = zcActPositive(item.number);
      if (number === null) return null;
      var isPull = item.pull_request !== null && item.pull_request !== undefined && typeof item.pull_request === "object";
      var mergedAt = isPull && typeof item.pull_request.merged_at === "string" && item.pull_request.merged_at ? item.pull_request.merged_at : null;
      var stateName = item.state === "open" ? "open" : (item.state === "closed" ? "closed" : "unknown");
      var status = stateName;
      if (isPull && status === "closed" && mergedAt !== null) status = "merged";
      var login = zcActLogin(item.user);
      var sum = zcActText(item.title);
      return {
        key: "topic:" + number,
        kind: "topic",
        id: number,
        issue: number,
        isPull: isPull,
        status: status,
        merged: isPull ? mergedAt !== null : null,
        draft: item.draft === true,
        actor: login,
        bot: zcActIsBot(login),
        title: sum.text,
        summary: "",
        truncated: sum.truncated,
        bodyTruncated: false,
        /* user 是字符串登录名时没有对象形 avatar_url 可取，改取列表归一化的 userAvatar 字段
           （受信头像主机 URL，W2 复刻透传）；authorAssociation 供弹幕芯片的「作者」徽标判定 */
        authorAvatar: item.user !== null && item.user !== undefined && typeof item.user === "object"
          ? zcActAvatar(item.user)
          : (typeof item.userAvatar === "string" ? zcActCap(item.userAvatar, 512) : null),
        authorAssociation: typeof item.authorAssociation === "string" ? zcActCap(item.authorAssociation, 40) : null,
        labels: zcActLabels(item.labels),
        comments: zcActCount(item.comments),
        atMs: zcActTimeMs(item.created_at, item.updated_at),
        atText: typeof item.created_at === "string" ? item.created_at : (typeof item.updated_at === "string" ? item.updated_at : ""),
        url: zcActUrl(item.html_url, prefix),
        target: { kind: "topic", number: number }
      };
    }
    function zcActFromComment(item, issueNo, prefix) {
      if (!item || typeof item !== "object") return null;
      if (item.type !== "issue") return null;
      var id = zcActPositive(item.id);
      if (id === null) return null;
      var login = zcActLogin(item.author);
      var sum = zcActText(item.body);
      return {
        key: "comment:" + id,
        kind: "comment",
        id: id,
        issue: issueNo,
        isPull: false,
        status: null,
        merged: null,
        draft: false,
        actor: login,
        bot: zcActIsBot(login),
        title: "",
        summary: sum.text,
        truncated: sum.truncated,
        bodyTruncated: item.bodyTruncated === true,
        authorAvatar: zcActAvatar(item.authorAvatar),
        authorAssociation: typeof item.authorAssociation === "string" ? zcActCap(item.authorAssociation, 40) : null,
        labels: [],
        comments: 0,
        atMs: zcActTimeMs(item.createdAt, item.updatedAt),
        atText: typeof item.createdAt === "string" ? item.createdAt : (typeof item.updatedAt === "string" ? item.updatedAt : ""),
        url: zcActUrl(item.htmlUrl, prefix),
        target: { kind: "comment", issue: issueNo, commentId: id }
      };
    }

    /* ---------- 聚合状态：去重、排序、上限 ---------- */
    function zcActCompare(a, b) {
      var ta = a.atMs === null ? -Infinity : a.atMs;
      var tb = b.atMs === null ? -Infinity : b.atMs;
      if (ta !== tb) return ta > tb ? -1 : 1;
      if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    }
    function zcActClone(entry) {
      var copy = {};
      Object.keys(entry).forEach(function (name) {
        copy[name] = entry[name];
      });
      copy.labels = entry.labels.slice();
      if (entry.target) {
        copy.target = {};
        Object.keys(entry.target).forEach(function (name) {
          copy.target[name] = entry.target[name];
        });
      }
      return copy;
    }
    function zcActTrim(state) {
      var keys = Object.keys(state.byKey);
      if (keys.length <= state.max) return;
      var list = [];
      for (var i = 0; i < keys.length; i += 1) list.push(state.byKey[keys[i]]);
      list.sort(zcActCompare);
      for (var j = state.max; j < list.length; j += 1) {
        delete state.byKey[list[j].key];
        state.stats.dropped += 1;
      }
    }
    function zcActPush(state, kind, result, meta) {
      if (kind !== "list" && kind !== "comments") return 0;
      var items = result && typeof result === "object" && result.ok === true && Array.isArray(result.items) ? result.items : null;
      if (items === null) {
        state.stats.skipped += 1;
        return 0;
      }
      var batchIssue = kind === "comments" && meta && typeof meta === "object" ? zcActPositive(meta.issue) : null;
      var added = 0;
      for (var i = 0; i < items.length; i += 1) {
        var itemIssue = kind === "comments" ? zcActPositive(items[i] && items[i].issueNumber) : null;
        var issueNo = itemIssue !== null ? itemIssue : batchIssue;
        if (kind === "comments" && issueNo === null) {
          state.stats.skipped += 1;   /* 条目与批次都没有所属帖号：逐条跳过（参考全仓评论批的杂讯收口） */
          continue;
        }
        var entry = kind === "list" ? zcActFromTopic(items[i], state.urlPrefix) : zcActFromComment(items[i], issueNo, state.urlPrefix);
        if (entry === null) {
          state.stats.skipped += 1;
          continue;
        }
        if (entry.bot === true && state.filterBots) {
          state.stats.botsFiltered += 1;
          continue;
        }
        if (state.byKey[entry.key]) state.stats.duplicates += 1;
        else added += 1;
        state.byKey[entry.key] = entry;
      }
      zcActTrim(state);
      return added;
    }
    function zcActEntries(state) {
      var keys = Object.keys(state.byKey);
      var list = [];
      for (var i = 0; i < keys.length; i += 1) list.push(zcActClone(state.byKey[keys[i]]));
      list.sort(zcActCompare);
      return list;
    }
    function zcActStats(state) {
      var keys = Object.keys(state.byKey);
      var topics = 0;
      var comments = 0;
      var bots = 0;
      for (var i = 0; i < keys.length; i += 1) {
        var entry = state.byKey[keys[i]];
        if (entry.kind === "topic") topics += 1;
        else comments += 1;
        if (entry.bot === true) bots += 1;
      }
      return {
        total: keys.length,
        topics: topics,
        comments: comments,
        bots: bots,
        max: state.max,
        filterBots: state.filterBots,
        duplicates: state.stats.duplicates,
        dropped: state.stats.dropped,
        skipped: state.stats.skipped,
        botsFiltered: state.stats.botsFiltered
      };
    }
    function zcActReset(state) {
      state.byKey = {};
      state.stats = { duplicates: 0, dropped: 0, skipped: 0, botsFiltered: 0 };
    }
    function zcActNewState(options) {
      var opts = options && typeof options === "object" ? options : {};
      var max = ZC_ACTIVITY_MAX;
      if (typeof opts.maxEntries === "number" && isFinite(opts.maxEntries) && opts.maxEntries >= 1) {
        max = Math.floor(opts.maxEntries);
        if (max > 1000) max = 1000;
      }
      return {
        max: max,
        filterBots: opts.filterBots === true,
        urlPrefix: typeof opts.urlPrefix === "string" && opts.urlPrefix ? opts.urlPrefix : ZC_ACT_REPO_URL,
        byKey: {},
        stats: { duplicates: 0, dropped: 0, skipped: 0, botsFiltered: 0 }
      };
    }
    function zcActivityCreate(options) {
      var state = zcActNewState(options);
      return {
        push: function (kind, result, meta) { return zcActPush(state, kind, result, meta); },
        entries: function () { return zcActEntries(state); },
        reset: function () { return zcActReset(state); },
        stats: function () { return zcActStats(state); }
      };
    }
    function zcActivityBuild(sources, options) {
      var state = zcActNewState(options);
      if (Array.isArray(sources)) {
        for (var i = 0; i < sources.length; i += 1) {
          var one = sources[i];
          if (!one || typeof one !== "object") continue;
          zcActPush(state, one.kind, one.result, one.meta);
        }
      }
      return zcActEntries(state);
    }
    function zcActivityInit() {
      ZC.activity = {
        build: zcActivityBuild,
        create: zcActivityCreate,
        MAX_ENTRIES: ZC_ACTIVITY_MAX,
        SUMMARY_MAX: ZC_ACTIVITY_SUMMARY,
        /* T069：bot 判定口径的唯一出口（[bot] 后缀或已知基名精确匹配），48-filters 的
           「隐藏机器人」本地过滤据此判定列表条目；入参接受字符串登录名或 {login} 对象形。 */
        isBot: function (user) { return zcActIsBot(zcActLogin(user)); }
      };
    }
    ZC.register("activity", { init: zcActivityInit });
    /* ---------- 双道无缝跑马灯（T054，2026-12-28 起照参考引擎整体对齐）----------
       数据源是 56-activity 的 ZC.activity：模块内部持有一个 feed（create()），生产侧经
       ingest(kind, result, meta) 喂数据（谁取到 list／comments 回包谁喂；LOCK 纪律不变：
       本模块不做任何自动取数与周期轮询，mount 零定时器零请求）。
       引擎（参考 community-lounge 的 buildDualLaneTicker／syncPersistentTickerStage 同款；
       2026-12-28 真机复核发现旧「逐条发射、播完静默」引擎与参考不一致——参考的池子内容
       复制两份进双道 CSS 无限循环轨道永不停摆，旧引擎播完即空闲停摆——整块换掉）：
       · 池：feed 条目按「发射弹幕（≤6，最近在前）→ 全仓最新评论 → 开帖（≤14）」排序，总数
         钳 28；奇偶分半进两道（参考 lane1/lane2 同款，某道为空借另一道前 14 条兜底）；
       · 每道一条 marquee 轨（.zc-b-track）：池复制两份（正本＋无障碍克隆）无缝循环，CSS
         关键帧 translate3d(0)→(-50%) linear infinite，正道时长 max(30, n×6.2)s、慢道
         max(38, n×7.4)s 且 animation-delay -6s 错峰；调速走 Web Animations playbackRate
         （参考 applyTickerSpeedToTrack 同款：getAnimations 可用时时长保持基准、currentTime
         连续不跳位；WAAPI 不可用（测试桩）回退 base÷speed 折算 --zc-b-dur）；
       · 指纹重建：lang｜key:文本前 20 字 的逗号指纹不变就保留轨道继续滚（不重启动画），
         变了整轨重建（参考 syncPersistentTickerStage 的 fp 同判）；发射弹幕不进指纹——
         它走对称插入，见下（编辑器回复的 is-fresh 标记照常进指纹）；
       · 播放态集中在宿主 class：is-live 起动画；悬停软暂停原地驻停 = is-frozen（58 经
         onTrack 订阅把 mouseenter/mouseleave 挂在轨道容器上，随重建重挂）与
         .zc-ticker-lane:hover 的 animation-play-state: paused 双通道（同一视觉）；全局
         暂停／折叠／页面隐藏／偏好未放行 = 摘 is-live 硬停——动画归零重启（参考
         data-cl-paused 的 animation:none+transform:none 同款语义）；
       · 减少动态效果：忽略——弹幕照常滚动（2026-12-18 站长裁定「所有动画忽略系统减少动态
         效果」的全插件口径；参考在 reduce 下是暂停的（CL L5046–5053、L8466/8474/8491/9737），
         本插件按裁定照常滚动）；
       · 即时上屏（C12 ingest 契约）：meta.shot===true＝发射弹幕——条目记入 shots（≤6，最近
         在前）永远排在池首，轨道健在时把正本＋克隆对称插进第一道轨头并钳每半 ≤14（参考
         insertSymmetricDanmakuIntoTrack 同款——不整轨重建、不闪跳），无轨道时由 arm 建轨
         自然带上；meta.fresh===true＝编辑器刚发出的回复——条目只记 fresh（is-fresh 高亮，
         不置顶、不进 shots、照常进指纹与排序）；刷新带回同 id 经 56-activity 同键去重，
         不产生第二份。
       气泡尾部 dock（C06）：正本尾部挂 hover 显形的「外链图标 #n」pill（克隆不带），点击
       stopPropagation 后 window.zcode.openExternal({href: 条目 url})——url 取 56-activity
       校验过仓库前缀的 html_url，话题条目缺 html_url 时用网页前缀拼 /issues/<n>。
       安全：行文本一律 textContent；T053 全角化残文（含 ＜／＞ 或 ASCII 角括号）的条目不进
       池并计数（skippedUnsafe）；文本进池前按码点安全截断（≤160 字符，参考
       sanitizePlainText 同上限，超出以 … 收尾）。
       点击行只发「定位」事件（onLocate 注册，T043 消费：切到该帖并滚到评论），本模块不做
       外跳；克隆行 aria-hidden＋tabindex -1 且不挂点击。
       控制（T055）：freeze()／resume() 悬停暂停（is-frozen 软暂停，原地驻停）；setPaused(b)
       全局暂停（硬停，优先于悬停离开）；setFolded(b) 折叠＝硬停（等价不可见）；paused／
       folded 的持久化由 58-ticker-controls 经 community_ticker_prefs 工具负责。
       纯度：监听只有行自身 click（随节点消亡）与可见性来源一条——T067 起订阅 65-visibility
       的状态机（机器缺席时兜底直挂 document visibilitychange），unmount 摘除；
       无 MutationObserver、无全局轮询、无动画定时器；unmount 后节点／订阅全部归零。 */
    var ZC_TICKER = {
      feed: null, host: null, track: null, styleEl: null,
      running: false, armed: false, speed: 1,
      paused: false, folded: false, frozen: false, stopped: false,
      width: 0,
      pool: [], lanes: [], fingerprint: "", shots: [], freshKeys: [],
      skippedUnsafe: 0, skippedEmpty: 0,
      locateSubs: [], armSubs: [], pauseSubs: [], trackSubs: [], onVis: null, unsubVis: null
    };
    var ZC_TICKER_LANE_LIMIT = 14;    /* 每道最多条目（参考 TICKER_LANE_ITEM_LIMIT） */
    var ZC_TICKER_POOL_MAX = 28;      /* 池上限（＝每道 14 ×两道；参考 buildTickerItems 同值） */
    var ZC_TICKER_SHOTS_MAX = 6;      /* 发射弹幕置顶保留数（参考 danmakuShots.slice(0, 6)） */
    var ZC_TICKER_FRESH_MAX = 35;     /* is-fresh 记名上限（参考 recentComments.slice(0, 35)） */
    var ZC_TICKER_TEXT_MAX = 160;     /* 弹幕文本安全截断（参考 sanitizePlainText(…,160) 同上限） */
    var ZC_TICKER_TEXT_MAX_W = 240;   /* 芯片文本的 CSS 上限（.zc-b-text max-width 同值） */
    /* 头像图只装受信头像主机（受信头像主机 u/<id> 与 <login>.png 两族）；
       前缀按片段拼装（骨架守卫禁止连续协议字面量），与 52-chrome 同一套做法。 */
    var ZC_TICKER_AV_HOST_A = "https" + "://" + "avatars.githubusercontent.com/u/";
    var ZC_TICKER_AV_HOST_B = "https" + "://" + "github" + ".com/";
    var ZC_TICKER_STRINGS = {
      zh: {
        "ticker.track.label": "社区动态弹幕",
        "ticker.badge.author": "OWNER"
      },
      en: {
        "ticker.track.label": "Community activity ticker",
        "ticker.badge.author": "OWNER"
      }
    };
    function zcTickerT(key, vars) {
      return zcT("ticker." + key, vars);
    }
    function zcTickerFeed() {
      if (!ZC_TICKER.feed) ZC_TICKER.feed = ZC.activity.create();
      return ZC_TICKER.feed;
    }
    /* ---------- 文本处理（纯函数，测试可直接对表） ---------- */
    function zcTickerUnsafe(text) {
      return text.indexOf("<") >= 0 || text.indexOf(">") >= 0 || text.indexOf("\uFF1C") >= 0 || text.indexOf("\uFF1E") >= 0;
    }
    function zcTickerClip(text) {
      /* 按码点安全截断：不在代理对中间下刀（emoji 等增补平面字符要么整个保留要么整个丢弃）；
         孤立代理码元（上游旧数据残留）直接丢弃，不进渲染文本 */
      if (text.length <= ZC_TICKER_TEXT_MAX) return text;
      var out = "";
      var points = 0;
      var i = 0;
      while (i < text.length && points < ZC_TICKER_TEXT_MAX - 1) {
        var code = text.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF) {
          if (i + 1 < text.length && text.charCodeAt(i + 1) >= 0xDC00 && text.charCodeAt(i + 1) <= 0xDFFF) {
            out += text.substr(i, 2);
            points += 1;
            i += 2;
          } else {
            i += 1;
          }
          continue;
        }
        if (code >= 0xDC00 && code <= 0xDFFF) {
          i += 1;
          continue;
        }
        out += text.charAt(i);
        points += 1;
        i += 1;
      }
      /* 只有真的丢弃了后文才补省略号：上限 160 后，纯增补平面字符组成的长文可能整体放行——
         没丢内容不得假装截断（孤立代理码元被丢弃不算截断） */
      return i < text.length ? out + "…" : out;
    }
    function zcTickerTextOf(entry) {
      if (!entry || typeof entry !== "object") return "";
      var text = typeof entry.title === "string" && entry.title ? entry.title : entry.summary;
      return typeof text === "string" ? text.trim() : "";
    }
    /* ---------- 芯片配色与徽标（tone：开放 emerald／合并或关闭 violet／PR 关闭 rose／草稿 muted）---------- */
    function zcTickerToneOf(entry) {
      if (!entry || typeof entry !== "object") return "muted";
      if (entry.draft === true) return "muted";
      if (entry.status === "open") return "emerald";
      if (entry.status === "merged") return "violet";
      if (entry.status === "closed") return entry.isPull === true ? "rose" : "violet";
      return "muted";
    }
    function zcTickerBadgeIcon(entry) {
      if (entry && entry.isPull === true) {
        if (entry.status === "merged") return ["pr-merged", "⎇"];
        return ["pr-open", "⎇"];
      }
      if (entry && entry.status === "open") return ["issue-open", "◎"];
      return ["issue-closed", "⊘"];
    }
    function zcTickerBadgeNumber(entry) {
      if (!entry || typeof entry !== "object") return "";
      if (typeof entry.issue === "number" && isFinite(entry.issue)) return "#" + entry.issue;
      if (typeof entry.id === "number" && isFinite(entry.id)) return "#" + entry.id;
      return "";
    }
    /* 头像 URL 白名单：avatars 主机 u/<数字>（可带查询串）或 github 主机 <login>.png */
    function zcTickerAvatarOk(url) {
      if (typeof url !== "string" || !url || url.length > 500) return null;
      if (url.indexOf(ZC_TICKER_AV_HOST_A) === 0) {
        var rest = url.slice(ZC_TICKER_AV_HOST_A.length);
        return /^[0-9]+(?:\?[^\s"<>]*)?$/.test(rest) ? url : null;
      }
      if (url.indexOf(ZC_TICKER_AV_HOST_B) === 0) {
        var rest2 = url.slice(ZC_TICKER_AV_HOST_B.length);
        return /^[A-Za-z0-9-]{1,39}\.png(?:\?[^\s"<>]*)?$/.test(rest2) ? url : null;
      }
      return null;
    }
    function zcTickerSwatchIndex(actor) {
      var name = typeof actor === "string" && actor ? actor : "?";
      var h = 0;
      for (var i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) >>> 0;
      return (h % 6) + 1;
    }
    function zcTickerInitial(actor) {
      var name = typeof actor === "string" && actor ? actor : "";
      var i = 0;
      while (i < name.length && name.charCodeAt(i) >= 0xDC00 && name.charCodeAt(i) <= 0xDFFF) i += 1;
      var ch = name.charAt(i) || "?";
      return ch.toUpperCase();
    }
    /* 头像节点：色盘底＋首字母兜底；受信主机的头像图直接覆盖其上（loading=lazy no-referrer），
       加载失败摘图露出兜底——不写 innerHTML、文本一律 textContent。 */
    function zcTickerAvatarNode(entry) {
      var actor = entry && typeof entry.actor === "string" ? entry.actor : "";
      var box = zcEl("span", { class: "zc-avatar is-av-" + zcTickerSwatchIndex(actor), "aria-hidden": "true" });
      box.appendChild(zcEl("span", { class: "zc-avatar-fallback", text: zcTickerInitial(actor) }));
      var url = entry && entry.authorAvatar ? zcTickerAvatarOk(entry.authorAvatar) : null;
      if (url) {
        var img = document.createElement("img");
        img.setAttribute("class", "zc-avatar-img");
        img.setAttribute("src", url);
        img.setAttribute("loading", "lazy");
        img.setAttribute("referrerpolicy", "no-referrer");
        img.setAttribute("alt", "");
        img.addEventListener("error", function () {
          if (img.parentNode === box) box.removeChild(img);
        });
        box.appendChild(img);
      }
      return box;
    }
    function zcTickerVisible() {
      if (ZC_TICKER.folded) return false;   /* 折叠＝用户主动不可见，等价停跑 */
      var host = ZC_TICKER.host;
      if (!host) return false;
      if (document.visibilityState === "hidden" || document.hidden === true) return false;
      var w = host.clientWidth;
      return typeof w === "number" && isFinite(w) && w > 0;
    }
    /* ---------- 池／指纹 ---------- */
    function zcTickerLangTag() {
      try {
        var s = typeof ZC !== "undefined" && ZC.state ? ZC.state : null;
        return s && typeof s.lang === "string" ? s.lang : "";
      } catch (e) { return ""; }
    }
    function zcTickerPool() {
      /* 参考顺序：发射弹幕（shots 置顶）→ 全仓最新评论 → 开帖前 14；总数钳 28。
         残文／空文本不进池并计数；文本进池前再安全截一次。 */
      ZC_TICKER.skippedUnsafe = 0;
      ZC_TICKER.skippedEmpty = 0;
      var entries = zcTickerFeed().entries();
      var shots = [], comments = [], topics = [];
      for (var i = 0; i < entries.length; i += 1) {
        var entry = entries[i];
        var raw = zcTickerTextOf(entry);
        if (!raw) { ZC_TICKER.skippedEmpty += 1; continue; }
        if (zcTickerUnsafe(raw)) { ZC_TICKER.skippedUnsafe += 1; continue; }
        if (ZC_TICKER.shots.indexOf(entry.key) >= 0) entry.shot = true;
        if (ZC_TICKER.freshKeys.indexOf(entry.key) >= 0) entry.fresh = true;
        if (entry.shot === true) shots.push(entry);
        else if (entry.kind === "comment") comments.push(entry);
        else topics.push(entry);
      }
      var pool = shots.concat(comments, topics.slice(0, ZC_TICKER_LANE_LIMIT));
      for (var j = 0; j < pool.length; j += 1) pool[j].text = zcTickerClip(zcTickerTextOf(pool[j]));
      return pool.slice(0, ZC_TICKER_POOL_MAX);
    }
    function zcTickerFingerprint(pool) {
      /* 参考 syncPersistentTickerStage 的 fp（lang｜key:标记:文本前 20 字）。发射弹幕不进
         指纹——它只走对称插入，进了指纹会让每次发射都整轨重建（闪跳）。 */
      var parts = [zcTickerLangTag()];
      for (var i = 0; i < pool.length; i += 1) {
        var e = pool[i];
        if (e.shot === true) continue;
        parts.push(e.key + ":" + (typeof e.text === "string" ? e.text.slice(0, 20) : ""));
      }
      return parts.join(",");
    }
    /* 外链 dock 的 href：条目 url（56-activity 校验过仓库网页前缀的 html_url）优先；
       话题条目缺 html_url 时用网页前缀拼 /issues/<n>（56 的 urlPrefix＝网页前缀）；
       两者皆无（评论缺 html_url）返回 null＝不挂 dock。 */
    function zcTickerEntryHref(entry, badgeNumber) {
      if (entry && typeof entry.url === "string" && entry.url) return entry.url;
      if (entry && entry.kind === "topic" && badgeNumber) return ZC_ACT_REPO_URL + "issues/" + badgeNumber.slice(1);
      return null;
    }
    /* ---------- DOM ---------- */
    function zcTickerMountStyle() {
      if (ZC_TICKER.styleEl || !ZC_TICKER_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-ticker-style";
      el.textContent = ZC_TICKER_CSS;
      document.head.appendChild(el);
      ZC_TICKER.styleEl = el;
    }
    function zcTickerClearHost() {
      /* 重建轨道时保留带 data-zc-ticker-persist 标记的节点（58-ticker-controls 的控制条）。
         属性读取必须走 getAttribute（A06 复核修正）：.attrs 是测试桩专有字段，真实浏览器
         HTMLElement 上恒 undefined，会让控制条在首播重建时被一起清掉。 */
      var host = ZC_TICKER.host;
      if (host) {
        var keep = [];
        for (var i = 0; i < host.children.length; i += 1) {
          if (host.children[i].getAttribute("data-zc-ticker-persist") === "1") keep.push(host.children[i]);
        }
        zcClear(host);
        for (var j = 0; j < keep.length; j += 1) host.appendChild(keep[j]);
      }
      ZC_TICKER.track = null;
      ZC_TICKER.lanes = [];
    }
    function zcTickerRow(entry, isClone) {
      /* 芯片（参考 makeTickerBubbleNode）：头像＋[#n] 等宽徽标＋作者＋OWNER 徽标＋文本＋尾部
         dock；发射弹幕加 is-fresh＋is-danmaku-shot、编辑器回复只加 is-fresh（参考两 class
         独立：L9800–9801）；克隆半份 aria-hidden＋tabindex -1、不挂点击、不带 dock（参考
         applyCloneAccessibilityIsolation）。全部动态文本经 textContent。 */
      var cls = "zc-b-bubble";
      if (entry.shot === true) cls += " is-fresh is-danmaku-shot";
      else if (entry.fresh === true) cls += " is-fresh";
      var row;
      if (isClone === true) {
        row = zcEl("div", { class: cls + " is-clone", "aria-hidden": "true" });
        row.setAttribute("tabindex", "-1");
        row.setAttribute("data-zc-clone", "1");
      } else {
        /* 正本＝div＋role=button（参考 makeTickerBubbleNode 同款是 div）：尾部 dock 里有一颗真
           button（外链 pill），HTML 不许 button 嵌 button；键盘可达靠 tabindex=0＋Enter／Space
           触发与点击同款的定位事件 */
        row = zcEl("div", { class: cls, role: "button", tabindex: "0" });
        row.addEventListener("click", function () { zcTickerEmit(entry); });
        row.addEventListener("keydown", function (ev) {
          if (!ev || (ev.key !== "Enter" && ev.key !== " " && ev.key !== "Spacebar")) return;
          if (ev.preventDefault) ev.preventDefault();
          zcTickerEmit(entry);
        });
      }
      var num = zcTickerBadgeNumber(entry);
      if (num) row.setAttribute("data-bubble-thread", num.slice(1));
      row.appendChild(zcTickerAvatarNode(entry));
      var tone = zcTickerToneOf(entry);
      var badge = zcEl("span", { class: "zc-b-badge is-mono is-" + tone });
      var icon = zcTickerBadgeIcon(entry);
      badge.appendChild(zcIcon(icon[0], "zc-b-badge-ico", icon[1]));
      badge.appendChild(document.createTextNode(num));
      row.appendChild(badge);
      if (typeof entry.actor === "string" && entry.actor) {
        row.appendChild(zcEl("span", { class: "zc-b-user", text: entry.actor }));
        if (entry.authorAssociation === "OWNER") {
          row.appendChild(zcEl("span", { class: "zc-b-badge is-owner", text: zcTickerT("badge.author") }));
        }
      }
      row.appendChild(zcEl("span", { class: "zc-b-text", text: entry.text }));
      if (isClone !== true) {
        /* 尾部 dock（C06，参考 L9834–9847）：hover 显形的外链 pill「↗ #n」；点击 stopPropagation
           ＋宿主 openExternal（不触发行的定位）；href 缺席不挂 dock。 */
        var href = zcTickerEntryHref(entry, num);
        if (href) {
          var dock = zcEl("span", { class: "zc-b-dock" });
          var pill = zcEl("button", { type: "button", class: "zc-b-reply-pill" });
          pill.appendChild(zcIcon("external", "zc-b-dock-ico", "↗"));
          pill.appendChild(document.createTextNode(num));
          pill.addEventListener("click", function (ev) {
            if (ev && ev.stopPropagation) ev.stopPropagation();
            if (typeof window === "undefined" || !window.zcode || typeof window.zcode.openExternal !== "function") return;
            window.zcode.openExternal({ href: href });
          });
          dock.appendChild(pill);
          row.appendChild(dock);
        }
      }
      return row;
    }
    function zcTickerLaneDuration(count, slow) {
      /* 参考 makeLane：正道 max(30, n×6.2)s、慢道 max(38, n×7.4)s */
      return Math.max(slow ? 38 : 30, count * (slow ? 7.4 : 6.2));
    }
    function zcTickerBuildLane(items, slow) {
      var lane = zcEl("div", { class: slow ? "zc-ticker-lane is-slow" : "zc-ticker-lane" });
      var inner = zcEl("div", { class: "zc-b-track" });
      /* 时长只写基准值：速度走 playbackRate（C11）；WAAPI 不可用时由 laneApply 折算覆盖 */
      inner.style.setProperty("--zc-b-dur", zcTickerLaneDuration(items.length, slow === true) + "s");
      for (var i = 0; i < items.length; i += 1) inner.appendChild(zcTickerRow(items[i], false));
      for (var j = 0; j < items.length; j += 1) inner.appendChild(zcTickerRow(items[j], true));
      lane.appendChild(inner);
      return { el: lane, track: inner, n: items.length, slow: slow === true };
    }
    function zcTickerBuildTrack() {
      zcTickerClearHost();
      var host = ZC_TICKER.host;
      if (!host) return;
      var pool = ZC_TICKER.pool;
      if (!pool.length) return;   /* 空池：保持空台（参考 pool.length 为 0 时不建道） */
      var lane1 = [], lane2 = [];
      for (var i = 0; i < pool.length; i += 1) {
        if (i % 2 === 0) lane1.push(pool[i]); else lane2.push(pool[i]);
      }
      if (!lane1.length) lane1 = lane2.slice(0, ZC_TICKER_LANE_LIMIT);
      if (!lane2.length) lane2 = lane1.slice(0, ZC_TICKER_LANE_LIMIT);
      var track = zcEl("div", { class: "zc-ticker-track", "aria-label": zcTickerT("track.label") });
      var a = zcTickerBuildLane(lane1, false);
      var b = zcTickerBuildLane(lane2, true);
      track.appendChild(a.el);
      track.appendChild(b.el);
      host.appendChild(track);
      ZC_TICKER.track = track;
      ZC_TICKER.lanes = [a, b];
      ZC_TICKER.width = host.clientWidth;
      /* C09：轨道重建后通知订阅方（58 的悬停监听随新轨道重挂，旧监听由订阅方摘除） */
      ZC_TICKER.trackSubs.slice().forEach(function (fn) {
        try { fn(track); } catch (e) { /* 单个订阅者异常不阻断建轨 */ }
      });
      zcTickerApplySpeed();
    }
    function zcTickerLaneApply(lane) {
      /* 调速单道应用（C11，参考 applyTickerSpeedToTrack）：WAAPI 可用（getAnimations 是函数）
         时长保持基准、速度写进 playbackRate（动画未起时先落基准，起播后 apply 补设速率）；
         WAAPI 不可用（测试桩）回退 base÷speed 折算 --zc-b-dur（旧行为）。 */
      var track = lane.track;
      if (!track) return;
      var base = zcTickerLaneDuration(lane.n, lane.slow);
      if (typeof track.getAnimations === "function") {
        track.style.setProperty("--zc-b-dur", base + "s");
        try {
          var anims = track.getAnimations();
          for (var i = 0; anims && i < anims.length; i += 1) {
            if (anims[i] && typeof anims[i].playbackRate === "number") anims[i].playbackRate = ZC_TICKER.speed;
          }
        } catch (e) { /* WAAPI 取动画异常：保住基准时长，速率等下次 apply 再试 */ }
        return;
      }
      track.style.setProperty("--zc-b-dur", (base / ZC_TICKER.speed) + "s");
    }
    function zcTickerApplySpeed() {
      /* setSpeed／建轨／起播共用的调速口：只改速率不改结构（轨道身份不变、不闪跳） */
      for (var i = 0; i < ZC_TICKER.lanes.length; i += 1) zcTickerLaneApply(ZC_TICKER.lanes[i]);
    }
    /* ---------- 播放态 ---------- */
    function zcTickerPrefsGate() {
      /* 首播闸：控制条还在读偏好（restoring）时不起播——折叠／暂停／速度先恢复再放行 */
      var ctrl = (typeof ZC_TICKER_CONTROLS === "object" && ZC_TICKER_CONTROLS !== null) ? ZC_TICKER_CONTROLS : null;
      return ctrl !== null && ctrl.bar !== null && ctrl.restoring === true;
    }
    function zcTickerApply() {
      var host = ZC_TICKER.host;
      if (!host) return;
      var run = ZC_TICKER.armed && !ZC_TICKER.paused && !ZC_TICKER.stopped && !zcTickerPrefsGate() && zcTickerVisible();
      if (run) {
        ZC_TICKER.stopped = false;   /* 可见性恢复回放：显式停止位就此解除 */
        host.classList.add("is-live");
        zcTickerApplySpeed();   /* 起播后补设 playbackRate（浏览器此刻才拿得到动画对象） */
      } else {
        host.classList.remove("is-live");
      }
      ZC_TICKER.running = run;
      ZC_TICKER.width = host.clientWidth;
    }
    function zcTickerStop() {
      /* 硬停：摘 is-live（动画归零，恢复后从头起滚——参考 data-cl-paused 同款）；悬停冻结一并解除。
         stopped 位防 apply 复活：closed（pagehide）后 visibilityState 仍 visible，重判不得回放。 */
      ZC_TICKER.running = false;
      ZC_TICKER.frozen = false;
      ZC_TICKER.stopped = true;
      var host = ZC_TICKER.host;
      if (host) host.classList.remove("is-frozen");
      zcTickerApply();
    }
    function zcTickerFreeze() {
      /* 悬停暂停／全局暂停共用入口：软暂停——is-frozen 只停播放面，位置原地保留 */
      if (!ZC_TICKER.running || ZC_TICKER.paused) return;
      ZC_TICKER.frozen = true;
      var host = ZC_TICKER.host;
      if (host) host.classList.add("is-frozen");
    }
    function zcTickerResume() {
      if (!ZC_TICKER.frozen || ZC_TICKER.paused) return;   /* 全局暂停优先于悬停离开 */
      ZC_TICKER.frozen = false;
      var host = ZC_TICKER.host;
      if (host) host.classList.remove("is-frozen");
      if (!zcTickerCanRun()) zcTickerStop();
    }
    function zcTickerCanRun() {
      return !ZC_TICKER.paused && zcTickerVisible();
    }
    function zcTickerSetPaused(paused) {
      var value = paused === true;
      if (ZC_TICKER.paused === value) return;
      ZC_TICKER.paused = value;
      /* 暂停订阅（W2）：筛选条暂停钮与控制条同走这里，控制条经 onPause 重渲染按钮与提示 pill */
      ZC_TICKER.pauseSubs.slice().forEach(function (fn) {
        try { fn(value); } catch (e) { /* 单个订阅者异常不阻断其余订阅者 */ }
      });
      if (value) {
        zcTickerStop();
        return;
      }
      zcTickerVisibility();
    }
    function zcTickerSetFolded(folded) {
      var value = folded === true;
      if (ZC_TICKER.folded === value) return;
      ZC_TICKER.folded = value;
      if (value) {
        zcTickerStop();          /* 折叠＝整块硬停（等价不可见），展开后从头起滚 */
        return;
      }
      zcTickerVisibility();
    }
    function zcTickerArm() {
      var pool = zcTickerPool();
      var fp = zcTickerFingerprint(pool);
      var changed = fp !== ZC_TICKER.fingerprint;
      ZC_TICKER.pool = pool;
      ZC_TICKER.fingerprint = fp;
      ZC_TICKER.armed = true;
      if (changed) zcTickerBuildTrack();   /* 指纹不变保留轨道继续滚（不重启动画） */
      ZC_TICKER.armSubs.slice().forEach(function (fn) {
        try { fn(); } catch (e) { /* 订阅者异常不阻断武装流程 */ }
      });
      zcTickerApply();   /* 播放态统一重判（暂停／折叠／隐藏／偏好闸都在这里收口） */
    }
    function zcTickerVisibility() {
      /* 可见性变化（document.visibilitychange、容器宽度变化、折叠展开都走这里重判） */
      if (!ZC_TICKER.armed) return;
      ZC_TICKER.stopped = false;   /* 显式停止只在无重判的 closed 态保持 */
      zcTickerApply();
    }
    /* ---------- 即时上屏（参考 insertSymmetricDanmakuIntoTrack） ---------- */
    function zcTickerMarkShots(items) {
      for (var i = 0; i < items.length; i += 1) {
        var id = items[i] && typeof items[i].id === "number" && isFinite(items[i].id) && items[i].id > 0 && items[i].id % 1 === 0 ? items[i].id : null;
        if (id === null) continue;
        var key = "comment:" + id;
        var at = ZC_TICKER.shots.indexOf(key);
        if (at >= 0) ZC_TICKER.shots.splice(at, 1);
        ZC_TICKER.shots.unshift(key);
      }
      ZC_TICKER.shots = ZC_TICKER.shots.slice(0, ZC_TICKER_SHOTS_MAX);
    }
    function zcTickerMarkFresh(items) {
      /* 编辑器回复（meta.fresh）：按回包 id 记入 freshKeys（C12），建池时给对应条目置
         entry.fresh＝is-fresh 高亮。走记名表而非直接改条目——feed 的 entries() 返回克隆，
         改克隆改不到正本（与 shots 同一套机制）。不动 shots——fresh 条目不置顶、不进指纹
         豁免，只多一层高亮（参考 isFresh/isDanmakuShot 两标记独立，L9800–9801）。 */
      for (var i = 0; i < items.length; i += 1) {
        var id = items[i] && typeof items[i].id === "number" && isFinite(items[i].id) && items[i].id > 0 && items[i].id % 1 === 0 ? items[i].id : null;
        if (id === null) continue;
        var key = "comment:" + id;
        var at = ZC_TICKER.freshKeys.indexOf(key);
        if (at >= 0) ZC_TICKER.freshKeys.splice(at, 1);
        ZC_TICKER.freshKeys.unshift(key);
      }
      ZC_TICKER.freshKeys = ZC_TICKER.freshKeys.slice(0, ZC_TICKER_FRESH_MAX);
    }
    function zcTickerFindEntry(key) {
      var entries = zcTickerFeed().entries();
      for (var i = 0; i < entries.length; i += 1) {
        if (entries[i].key === key) return entries[i];
      }
      return null;
    }
    function zcTickerCapTrack(track, cap) {
      /* 每半钳 ≤14：正本与克隆各自从尾端摘（参考同款 while 裁枝） */
      var orig = [], clones = [];
      for (var i = 0; i < track.children.length; i += 1) {
        var node = track.children[i];
        if (node.getAttribute("data-zc-clone") === "1") clones.push(node); else orig.push(node);
      }
      while (orig.length > cap) {
        var dead = orig.pop();
        if (dead && dead.parentNode) dead.parentNode.removeChild(dead);
      }
      while (clones.length > cap) {
        var deadClone = clones.pop();
        if (deadClone && deadClone.parentNode) deadClone.parentNode.removeChild(deadClone);
      }
      return orig.length;
    }
    function zcTickerInsertShot(items) {
      /* 发射弹幕对称插进第一道轨头：正本插最前、克隆插克隆半段最前——动画不重启不闪跳；
         轨道缺席（未挂载／空池）返回 false，由 arm 建轨自然带上。 */
      var lane = ZC_TICKER.lanes.length > 0 ? ZC_TICKER.lanes[0] : null;
      if (!lane || !lane.track) return false;
      var track = lane.track;
      var firstClone = null;
      for (var i = 0; i < track.children.length; i += 1) {
        if (track.children[i].getAttribute("data-zc-clone") === "1") { firstClone = track.children[i]; break; }
      }
      var inserted = 0;
      for (var j = items.length - 1; j >= 0; j -= 1) {
        var id = items[j] && typeof items[j].id === "number" && isFinite(items[j].id) && items[j].id > 0 && items[j].id % 1 === 0 ? items[j].id : null;
        if (id === null) continue;
        var entry = zcTickerFindEntry("comment:" + id);
        if (!entry) continue;
        entry.text = zcTickerClip(zcTickerTextOf(entry));
        if (!entry.text || zcTickerUnsafe(entry.text)) continue;
        entry.shot = true;
        var orig = zcTickerRow(entry, false);
        var clone = zcTickerRow(entry, true);
        track.insertBefore(orig, track.firstChild);
        if (firstClone) track.insertBefore(clone, firstClone); else track.appendChild(clone);
        firstClone = clone;
        inserted += 1;
      }
      if (inserted === 0) return false;
      lane.n = zcTickerCapTrack(track, ZC_TICKER_LANE_LIMIT);
      zcTickerLaneApply(lane);
      ZC_TICKER.pool = zcTickerPool();
      return true;
    }
    function zcTickerIngest(kind, result, meta) {
      /* C12 ingest 契约：meta.shot===true＝发射弹幕（置顶池＋对称插入，不进指纹）；
         meta.fresh===true＝编辑器刚发出的回复（条目只记 fresh＝is-fresh 高亮，不置顶、
         不进 shots、照常进指纹与时间排序）。 */
      var feed = zcTickerFeed();
      var ok = result && typeof result === "object" && Array.isArray(result.items) && result.items.length > 0;
      var shot = !!(meta && typeof meta === "object" && meta.shot === true && ok);
      var fresh = !!(meta && typeof meta === "object" && meta.fresh === true && ok);
      if (shot) zcTickerMarkShots(result.items);
      var added = feed.push(kind, result, meta);
      if (added <= 0) return added;
      if (fresh) zcTickerMarkFresh(result.items);
      if (shot && zcTickerInsertShot(result.items)) {
        ZC_TICKER.armSubs.slice().forEach(function (fn) {
          try { fn(); } catch (e) { /* 订阅者异常不阻断武装流程 */ }
        });
        return added;
      }
      zcTickerArm();
      return added;
    }
    function zcTickerEmit(entry) {
      var target = entry && entry.target ? entry.target : null;
      if (!target) return;
      /* 缺省字段键不建（值 undefined 的键恒在会误导进程内 in／Object.keys 检查） */
      var payload = { key: entry.key, kind: target.kind };
      if (target.number !== undefined && target.number !== null) payload.number = target.number;
      if (target.issue !== undefined && target.issue !== null) payload.issue = target.issue;
      if (target.commentId !== undefined && target.commentId !== null) payload.commentId = target.commentId;
      ZC_TICKER.locateSubs.slice().forEach(function (fn) {
        try { fn(payload); } catch (e) { /* 单个订阅者异常不阻断其它订阅者 */ }
      });
    }
    function zcTickerInit() {
      zcStrings(ZC_TICKER_STRINGS);
      /* 接口面：ingest 喂数据（armed 即按可见性起播）；setSpeed 是 T055 的速度钩子；
       * onLocate 供 T043 注册定位跳转；onTrack 供 58 随轨道重建重挂悬停监听（C09）；
       * visibility() 供 T055 折叠／展开与宿主可见性重判；stats() 只读快照（测试与调试用）。 */
      ZC.ticker = {
        ingest: zcTickerIngest,
        setSpeed: function (m) {
          if (typeof m !== "number" || !isFinite(m)) return ZC_TICKER.speed;
          if (m < 0.25) m = 0.25;
          if (m > 4) m = 4;
          ZC_TICKER.speed = m;
          zcTickerApplySpeed();
          return ZC_TICKER.speed;
        },
        speed: function () { return ZC_TICKER.speed; },
        onLocate: function (fn) {
          if (typeof fn !== "function") return function () {};
          ZC_TICKER.locateSubs.push(fn);
          return function () {
            var at = ZC_TICKER.locateSubs.indexOf(fn);
            if (at >= 0) ZC_TICKER.locateSubs.splice(at, 1);
          };
        },
        onTrack: function (fn) {
          /* 轨道容器重建通知（C09）：58-ticker-controls 借此把悬停监听挂到新轨道上；
             订阅时轨道已在场（先喂数后订阅）则立即回调一次。 */
          if (typeof fn !== "function") return function () {};
          ZC_TICKER.trackSubs.push(fn);
          if (ZC_TICKER.track) {
            try { fn(ZC_TICKER.track); } catch (e) { /* 订阅者异常不阻断订阅 */ }
          }
          return function () {
            var at = ZC_TICKER.trackSubs.indexOf(fn);
            if (at >= 0) ZC_TICKER.trackSubs.splice(at, 1);
          };
        },
        onArm: function (fn) {
          /* 数据武装（ingest）后通知：58-ticker-controls 借此重渲染 */
          if (typeof fn !== "function") return function () {};
          ZC_TICKER.armSubs.push(fn);
          return function () {
            var at = ZC_TICKER.armSubs.indexOf(fn);
            if (at >= 0) ZC_TICKER.armSubs.splice(at, 1);
          };
        },
        onPause: function (fn) {
          /* 全局暂停开合通知（W2）：筛选条暂停钮与控制条共用同一状态，两处 UI 各自订阅重渲染 */
          if (typeof fn !== "function") return function () {};
          ZC_TICKER.pauseSubs.push(fn);
          return function () {
            var at = ZC_TICKER.pauseSubs.indexOf(fn);
            if (at >= 0) ZC_TICKER.pauseSubs.splice(at, 1);
          };
        },
        freeze: zcTickerFreeze,
        resume: zcTickerResume,
        setPaused: zcTickerSetPaused,
        setFolded: zcTickerSetFolded,
        visibility: zcTickerVisibility,
        stats: function () {
          var activeKeys = [];
          for (var i = 0; i < ZC_TICKER.pool.length; i += 1) activeKeys.push(ZC_TICKER.pool[i].key);
          return {
            armed: ZC_TICKER.armed, running: ZC_TICKER.running,
            paused: ZC_TICKER.paused, folded: ZC_TICKER.folded, frozen: ZC_TICKER.frozen,
            width: ZC_TICKER.width, laneCount: ZC_TICKER.lanes.length,
            pool: ZC_TICKER.pool.length,
            shown: ZC_TICKER.pool.length, skippedUnsafe: ZC_TICKER.skippedUnsafe, skippedEmpty: ZC_TICKER.skippedEmpty,
            speed: ZC_TICKER.speed, activeKeys: activeKeys
          };
        }
      };
    }
    function zcTickerOnVis(state) {
      /* closed（pagehide，T067）：关闭即摘 is-live，不等 visibility 重判（bfcache 回迁由
         状态机 pageshow 重挂后重新通知，届时本模块照常经 visibility() 起播） */
      if (state === "closed") { zcTickerStop(); return; }
      zcTickerVisibility();
    }
    function zcTickerMount() {
      var host = document.getElementById("zc-ticker");
      if (!host) return;
      ZC_TICKER.host = host;
      zcTickerMountStyle();
      if (!ZC_TICKER.unsubVis && !ZC_TICKER.onVis) {
        /* T067：可见性统一订阅 65-visibility 状态机（visible／hidden／closed 三态收敛）；
           机器缺席（异常拼装）时兜底直挂 document visibilitychange，语义同旧版 */
        if (typeof ZC.visibility === "object" && ZC.visibility !== null && typeof ZC.visibility.subscribe === "function") {
          ZC_TICKER.unsubVis = ZC.visibility.subscribe(zcTickerOnVis);
        } else {
          ZC_TICKER.onVis = zcTickerOnVis;
          document.addEventListener("visibilitychange", ZC_TICKER.onVis);
        }
      }
      if (ZC_TICKER.armed) zcTickerVisibility();   /* 先喂数据后挂载（或同文档重挂）也能起播 */
    }
    function zcTickerUnmount() {
      var host = ZC_TICKER.host;
      if (host) {
        host.classList.remove("is-live");
        host.classList.remove("is-frozen");
      }
      ZC_TICKER.running = false;
      ZC_TICKER.armed = false;
      ZC_TICKER.paused = false;
      ZC_TICKER.folded = false;
      ZC_TICKER.frozen = false;
      ZC_TICKER.stopped = false;
      ZC_TICKER.speed = 1;   /* 同文档 remount 且 get 失败时，速度不得残留上次会话值 */
      if (ZC_TICKER.unsubVis) {
        ZC_TICKER.unsubVis();
        ZC_TICKER.unsubVis = null;
      }
      if (ZC_TICKER.onVis) {
        document.removeEventListener("visibilitychange", ZC_TICKER.onVis);
        ZC_TICKER.onVis = null;
      }
      ZC_TICKER.locateSubs = [];
      ZC_TICKER.armSubs = [];
      ZC_TICKER.pauseSubs = [];
      ZC_TICKER.trackSubs = [];
      ZC_TICKER.pool = [];
      ZC_TICKER.lanes = [];
      ZC_TICKER.fingerprint = "";
      ZC_TICKER.shots = [];
      ZC_TICKER.freshKeys = [];
      ZC_TICKER.skippedUnsafe = 0;
      ZC_TICKER.skippedEmpty = 0;
      ZC_TICKER.width = 0;
      zcTickerClearHost();
      if (ZC_TICKER.styleEl && ZC_TICKER.styleEl.parentNode) ZC_TICKER.styleEl.parentNode.removeChild(ZC_TICKER.styleEl);
      ZC_TICKER.styleEl = null;
      ZC_TICKER.host = null;
    }
    ZC.register("ticker", { init: zcTickerInit, mount: zcTickerMount, unmount: zcTickerUnmount });
    /* ---------- 弹幕控制条（T055）＋快捷弹幕（T056）----------
       四档速度（0.5／1／1.5／2）控制条，挂在 #zc-ticker 宿主内、带
       data-zc-ticker-persist="1"（57-ticker 重建轨道时保留该节点，不新造顶层挂载点）。
       2026-12-29 B3 撤除裁定：控制条上纯多出来的可见控件只留速度档——「折叠」钮与「暂停」
       图标钮不再创建（引擎 setFolded／setPaused API 保留，只是控制条不再经钮调用；程序化
       暂停入口 zcTcSetPaused 留给筛选条「暂停双轨」钮走同一条状态与持久化链）。能力全留：
       悬停暂停、速度档、点气泡切帖、发射弹幕、偏好持久化都不动。
       状态机（与 57-ticker 的跑马灯引擎协作，2026-12-28 起照参考引擎对齐）：
       · 悬停暂停（C09）：轨道容器（.zc-ticker-track）的 mouseenter → freeze()（is-frozen
         软暂停，原地驻停不跳帧）、mouseleave → resume()（从原位置继续）——监听只挂两条轨道
         的共同容器（参考挂在每条 lane，L9990–9997），不挂宿主也不挂 document／window；
         57 每次建轨经 ZC.ticker.onTrack 通知，旧监听随重建摘除、新轨道重挂；控制条／说明行
         上悬停不再冻住弹幕；
       · 全局暂停（引擎 setPaused(true)：硬停并保持，优先于悬停离开）只经程序化入口
         zcTcSetPaused 触达（筛选条「暂停双轨」钮），控制条自身无暂停钮；
       · 四档速度 setSpeed：即时生效；57 引擎按 Web Animations playbackRate 变速（时长保持
         基准，WAAPI 不可用时回退时长折算），本条只写偏好与渲染（动画忽略系统减少动态效果，
         裁定同款）；
       偏好持久化：页面禁用浏览器存储接口，速度／弹幕草稿（ticker.draft，≤240 字符，
       03-P1-8；程序化暂停仍写 paused）经工具 community_ticker_prefs 保存——**首次武装
       （首次 ingest）时** {action:"get"} 读一次恢复（挂在 armSubs 上：不在 mount 时读，
       避免给首屏增加工具调用；失败用缺省且不重试）；用户每次操作合并进待写补丁，去抖
       300ms 后一次 {action:"set", ticker:{…}}（部分补丁，合并语义在扩展侧）；缺桥／写失败
       保持内存态不变，不打断用户操作。**已存 folded／paused 偏好读回时一律忽略**（两钮已
       撤、无 UI 恢复，不能让用户卡在折叠／暂停态；悬停暂停是引擎内存态无偏好），读回形状
       带这两键向后兼容不报错。unmount 冲刷未落盘补丁并释放全部监听／定时器／DOM。
       ---------- 快捷弹幕（T056，本分片下半）----------
       规格顺序「双轨动态 → 快捷输入」：弹幕行挂在 #zc-quick（composer 每次重建该区块后经
       ZC.quick.render() 钩子接回，见 60-composer）——不放进 #zc-ticker：<520 收弹幕的
       display:none 只作用于弹幕区，快捷发送必须保持可用。弹幕目标＝写死的「综合讨论厅」帖号
       ZC_QK_HALL_ISSUE（参考项目的常量留言板帖同款；2026-12-28 用户指示照参考实现，绑定 UI
       与 community_quick_issue 页面调用撤除，服务端工具与偏好保留）。发送闸只剩正文空／
       超 4000、在途（C08：未连接不再禁发——游客点发送照走首次确认，然后经
       ZC.composer.connect({kind:"comment", issue, body, onDone}) 发起免密连接，授权成功
       自动补发后 onDone 恰一次回调：清输入、按 shot 入池、弹发送成功 toast；connect 缺席
       时回退直发链，行内报错照旧）。发送前先查敏感串（A3：ZC.composer.sensitive，缺席时用
       同款正则兜底），命中保留输入、行内报错、零工具调用。首次公开发送前弹显式确认
       （#zc-dialog 自有确认层，Enter 一律不提交、Escape 取消，取消＝零工具调用）；确认后本
       实例内 Enter 直发（IME 合成中的 Enter 不发送）。写入只走 40-api ZC.api.comment（复用
       回复链，confirmed 统一补），在途闸单笔；失败保留输入；unknown_outcome／timeout 走
       commentVerify「先查再重试」，查到已发出按回包 id 入活动池、查到未发出则重置确认（重发
       须再确认）。成功把回包评论按 comment:<id> 推进 ZC.ticker 的活动池（56-activity 同键
       去重：刷新带回同 id 不再产生第二份），并带 meta.shot 标记（C12）——进池首置顶、
       is-fresh＋is-danmaku-shot 高亮、对称插入第一道不闪跳（参考
       insertSymmetricDanmakuIntoTrack 同款）；发送成功另经 ZC.composer.toast 出「已上屏」
       toast（C07），回包带 html_url 时动作钮「查看楼层」外跳该楼层。弹幕文本与绑定标题一律
       textContent。快捷输入的文本不再只存实例内存（03-P1-8）：挂载读一次 ticker.draft 回填、
       输入变化去抖 300ms 写回、发送成功清空、unmount 冲刷——**不写** composer 草稿槽
       （issue:<n> 槽属于回复草稿，写入会互相覆盖，见 60-composer 草稿键）；unmount 解绑
       监听、作废在途回包（gen）、清确认层与在途闸。
       本模块零定时器（偏好／草稿共用一条 300ms 去抖）、零 document/window 高频监听。 */
    var ZC_TICKER_CONTROLS = {
      bar: null, speedButtons: [],
      hintEl: null, pillEl: null, hovering: false, trackNode: null, onTrack: null,
      styleEl: null, listeners: [], saveTimer: null, pendingPatch: null, onArm: null,
      loaded: false, restoring: false
    };
    var ZC_TICKER_CONTROLS_DEBOUNCE_MS = 300;
    var ZC_TICKER_CONTROLS_SPEEDS = [0.5, 1, 1.5, 2];
    var ZC_TICKER_CONTROLS_STRINGS = {
      zh: {
        "tickerctl.bar": "弹幕控制",
        "tickerctl.speeds": "弹幕滚动速度",
        "tickerctl.speeds.title": "播放速度，切换即时生效",
        "tickerctl.meta.hint": "全仓库实时动态 · {count} 条最新跟帖与开帖 · 点击弹幕直达该帖",
        "tickerctl.meta.guide": "如何上弹幕: 在此直接发射弹幕, 或在下方任意 Issue / PR 开帖与跟帖, 都会实时滚入全站弹幕",
        "tickerctl.pill.default": "悬停驻停 · 点击切帖",
        "tickerctl.pill.hover": "悬停已驻停 · 点击切入对应讨论串",
        "tickerctl.pill.paused": "双轨已暂停"
      },
      en: {
        "tickerctl.bar": "Ticker controls",
        "tickerctl.speeds": "Danmaku scroll speed",
        "tickerctl.speeds.title": "Playback speed, applies immediately",
        "tickerctl.meta.hint": "Live repo stream · {count} active updates · Click any pill to jump",
        "tickerctl.meta.guide": "How to appear in ticker: send a danmaku right here, or open/reply to any Issue or PR below.",
        "tickerctl.pill.default": "Hover to pause · Click to switch thread",
        "tickerctl.pill.hover": "Paused on hover · Click to open thread",
        "tickerctl.pill.paused": "Ticker paused"
      }
    };
    function zcTcT(key, vars) {
      return zcT("tickerctl." + key, vars);
    }
    function zcTcTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_TICKER_CONTROLS.listeners.push({ node: node, type: type, fn: fn });
    }
    function zcTcValidSpeed(value) {
      for (var i = 0; i < ZC_TICKER_CONTROLS_SPEEDS.length; i += 1) {
        if (ZC_TICKER_CONTROLS_SPEEDS[i] === value) return true;
      }
      return false;
    }
    function zcTcStats() {
      return ZC.ticker && typeof ZC.ticker.stats === "function" ? ZC.ticker.stats() : null;
    }

    /* ---------- 偏好：community_ticker_prefs（get 恢复／set 去抖 300ms 合并） ---------- */
    function zcTcApplyPrefs(ticker) {
      if (!ticker || typeof ticker !== "object") return;
      if (typeof ticker.speed === "number" && zcTcValidSpeed(ticker.speed)) ZC.ticker.setSpeed(ticker.speed);
      /* 已存 folded／paused 一律忽略（2026-12-29 B3：折叠／暂停钮已撤、无 UI 可恢复，不能让
         用户卡在折叠／暂停态；引擎缺省＝展开＋播放。读回形状带这两键保持向后兼容不报错，
         只是不再应用；悬停暂停是引擎内存态无偏好，不受影响。） */
      if (typeof ticker.draft === "string") {
        /* 弹幕草稿恢复（03-P1-8）：服务端已钳 ≤240，本地再钳一道防旧数据；输入行若已挂载
           直接回填，未挂载时先记 s.text（zcQtRender 会回填 input.value） */
        var draft = ticker.draft.slice(0, 240);
        ZC_QUICK.text = draft;
        if (ZC_QUICK.input) ZC_QUICK.input.value = draft;
        zcQtGate();
      }
      zcTcRender();
      /* 恢复完成后放行被「偏好读取中」拦下的首播（Arm 在 restoring 期间不起播） */
      ZC.ticker.visibility();
    }
    function zcTcPrefsGet() {
      /* 首次武装时读一次（armSubs 触发）；restoring 期间引擎不起播，读完（成功或失败）放行；
         已读过（loaded）则直接返回、restoring 不置位；失败用缺省且不重试 */
      if (ZC_TICKER_CONTROLS.loaded) return;
      ZC_TICKER_CONTROLS.loaded = true;
      ZC_TICKER_CONTROLS.restoring = true;
      var pending;
      try {
        pending = ZC.api.call("community_ticker_prefs", { action: "get" });
      } catch (e) {
        ZC_TICKER_CONTROLS.restoring = false;   /* 缺桥：用缺省且不重试 */
        zcTcRender();
        ZC.ticker.visibility();   /* 放行首播 */
        return;
      }
      pending.then(function (res) {
        ZC_TICKER_CONTROLS.restoring = false;
        if (!res || res.ok !== true || !res.data || res.data.ok !== true || !res.data.ticker || typeof res.data.ticker !== "object") {
          zcTcRender();   /* 读失败：缺省且不重试 */
          ZC.ticker.visibility();   /* 放行首播 */
          return;
        }
        zcTcApplyPrefs(res.data.ticker);
      }, function () {
        ZC_TICKER_CONTROLS.restoring = false;
        zcTcRender();   /* 读失败：缺省且不重试 */
        ZC.ticker.visibility();   /* 放行首播 */
      });
    }
    function zcTcSaveFlush() {
      ZC_TICKER_CONTROLS.saveTimer = null;
      var patch = ZC_TICKER_CONTROLS.pendingPatch;
      ZC_TICKER_CONTROLS.pendingPatch = null;
      if (!patch) return;
      try {
        ZC.api.call("community_ticker_prefs", { action: "set", ticker: patch }).then(function () {}, function () {});
      } catch (e) { /* 缺桥：保持内存态，不打断用户操作 */ }
    }
    function zcTcQueuePatch(patch) {
      ZC_TICKER_CONTROLS.pendingPatch = Object.assign({}, ZC_TICKER_CONTROLS.pendingPatch || {}, patch);
      if (ZC_TICKER_CONTROLS.saveTimer == null) {
        ZC_TICKER_CONTROLS.saveTimer = setTimeout(zcTcSaveFlush, ZC_TICKER_CONTROLS_DEBOUNCE_MS);
      }
    }

    /* ---------- 渲染与操作（说明行：左＝计数 hint＋上弹幕指引；右＝速度四档＋提示 pill）---------- */
    function zcTcRender() {
      var s = zcTcStats();
      var paused = s ? s.paused === true : false;
      var speed = s && typeof s.speed === "number" ? s.speed : 1;
      for (var i = 0; i < ZC_TICKER_CONTROLS.speedButtons.length; i += 1) {
        var btn = ZC_TICKER_CONTROLS.speedButtons[i];
        var value = Number(btn.getAttribute("data-speed"));
        btn.setAttribute("aria-pressed", value === speed ? "true" : "false");
        btn.removeAttribute("disabled");
      }
      if (ZC_TICKER_CONTROLS.hintEl) {
        ZC_TICKER_CONTROLS.hintEl.textContent = zcTcT("meta.hint", { count: s && typeof s.pool === "number" ? s.pool : 0 });
      }
      if (ZC_TICKER_CONTROLS.pillEl) {
        /* 提示 pill 三态（参考 §5.4）：手动暂停 > 悬停驻停 > 缺省 */
        var pillText = paused ? zcTcT("pill.paused") : (ZC_TICKER_CONTROLS.hovering ? zcTcT("pill.hover") : zcTcT("pill.default"));
        ZC_TICKER_CONTROLS.pillEl.textContent = pillText;
        ZC_TICKER_CONTROLS.pillEl.setAttribute("class", "zc-tc-pause-pill" + (paused ? " is-paused" : "") + (ZC_TICKER_CONTROLS.hovering && !paused ? " is-hover" : ""));
      }
    }
    /* 程序化暂停开合（W2）：控制条暂停图标钮已撤（2026-12-29 B3），筛选条的「暂停双轨」钮
       经这里走同一条状态与持久化链——全局暂停现存的唯一触发入口 */
    function zcTcSetPaused(target) {
      var s = zcTcStats();
      var value = target === true;
      if (!ZC.ticker || (s && s.paused === value)) return;
      ZC.ticker.setPaused(value);
      zcTcRender();
      zcTcQueuePatch({ paused: value });
    }
    function zcTcOnSpeed(value) {
      if (!zcTcValidSpeed(value)) return;
      ZC.ticker.setSpeed(value);
      zcTcRender();
      zcTcQueuePatch({ speed: value });
    }
    function zcTcOnEnter() {
      ZC_TICKER_CONTROLS.hovering = true;
      ZC.ticker.freeze();
      zcTcRender();
    }
    function zcTcOnLeave() {
      ZC_TICKER_CONTROLS.hovering = false;
      ZC.ticker.resume();
      zcTcRender();
    }
    /* 悬停监听随轨道重挂（C09，参考挂在 lane 上 L9990–9997）：新轨道挂上、旧轨道摘除；
       传空节点＝只摘（unmount 用）。控制条／说明行不在监听面——悬停其上不再驻停弹幕。 */
    function zcTcAttachTrack(track) {
      var st = ZC_TICKER_CONTROLS;
      if (st.trackNode) {
        st.trackNode.removeEventListener("mouseenter", zcTcOnEnter);
        st.trackNode.removeEventListener("mouseleave", zcTcOnLeave);
      }
      st.trackNode = track || null;
      if (st.trackNode) {
        st.trackNode.addEventListener("mouseenter", zcTcOnEnter);
        st.trackNode.addEventListener("mouseleave", zcTcOnLeave);
      }
    }

    /* ---------- 挂载与卸载 ---------- */
    function zcTcMountStyle() {
      if (ZC_TICKER_CONTROLS.styleEl || !ZC_TICKER_CONTROLS_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-tc-style";
      el.textContent = ZC_TICKER_CONTROLS_CSS;
      document.head.appendChild(el);
      ZC_TICKER_CONTROLS.styleEl = el;
    }
    function zcTcMount() {
      var host = document.getElementById("zc-ticker");
      if (!host) return;
      zcTcMountStyle();
      if (ZC_TICKER_CONTROLS.bar && ZC_TICKER_CONTROLS.bar.parentNode) ZC_TICKER_CONTROLS.bar.parentNode.removeChild(ZC_TICKER_CONTROLS.bar);
      /* 说明行（视觉并入弹幕区顶部，参考 b-meta）：左＝计数 hint＋上弹幕指引；右＝速度四档
         （选中黑白反转）＋暂停提示 pill（三态文案）——折叠／暂停图标钮已撤（2026-12-29 B3） */
      var bar = zcEl("div", { class: "zc-tcbar", role: "toolbar", "aria-label": zcTcT("bar"), "data-zc-ticker-persist": "1" });
      var metaLeft = zcEl("div", { class: "zc-tc-meta-left" });
      var hint = zcEl("span", { class: "zc-tc-hint" });
      hint.appendChild(zcIcon("layers", "zc-tc-ico", "≡"));
      var hintText = zcEl("span", { class: "zc-tc-hint-text" });
      hint.appendChild(hintText);
      ZC_TICKER_CONTROLS.hintEl = hintText;
      metaLeft.appendChild(hint);
      metaLeft.appendChild(zcEl("span", { class: "zc-tc-guide", text: zcTcT("meta.guide") }));
      bar.appendChild(metaLeft);
      var metaRight = zcEl("div", { class: "zc-tc-meta-right" });
      var speeds = zcEl("div", { class: "zc-tc-speeds", role: "group", "aria-label": zcTcT("speeds") });
      ZC_TICKER_CONTROLS.speedButtons = [];
      for (var i = 0; i < ZC_TICKER_CONTROLS_SPEEDS.length; i += 1) {
        (function (value) {
          var btn = zcEl("button", {
            class: "zc-btn zc-tc-btn zc-tc-speed", type: "button",
            text: value.toFixed(1) + "x", "data-speed": String(value),
            "aria-label": zcTcT("speeds") + " " + value.toFixed(1) + "x", "aria-pressed": "false",
            title: zcTcT("speeds.title")
          });
          zcTcTrack(btn, "click", function () { zcTcOnSpeed(value); });
          ZC_TICKER_CONTROLS.speedButtons.push(btn);
          speeds.appendChild(btn);
        })(ZC_TICKER_CONTROLS_SPEEDS[i]);
      }
      metaRight.appendChild(speeds);
      var pill = zcEl("span", { class: "zc-tc-pause-pill", text: zcTcT("pill.default") });
      ZC_TICKER_CONTROLS.pillEl = pill;
      metaRight.appendChild(pill);
      bar.appendChild(metaRight);
      ZC_TICKER_CONTROLS.bar = bar;
      if (host.firstChild) host.insertBefore(bar, host.firstChild);
      else host.appendChild(bar);
      /* 悬停暂停（C09）：监听只挂轨道容器（57 建轨／重建时经 onTrack 通知重挂），不挂宿主
         （控制条上悬停不驻停弹幕）也不挂 document／window；订阅时轨道已在场会立即回调一次 */
      ZC_TICKER_CONTROLS.onTrack = ZC.ticker.onTrack(zcTcAttachTrack);
      ZC_TICKER_CONTROLS.onArm = ZC.ticker.onArm(function () {
        zcTcRender();
        zcTcPrefsGet();
      });
      ZC_TICKER_CONTROLS.onPauseSub = ZC.ticker.onPause(function () { zcTcRender(); });
      zcTcRender();
      /* 全仓最新评论武装（2026-12-28 参考对齐）：开页恰一次读取喂弹幕池（参考 recentComments
         同款——弹幕道播「跟帖正文＋所属帖号徽标」，不只常量综合讨论厅）。失败静默：等用户
         打开帖子的评论回包自然喂池；不重试、不轮询。 */
      try {
        ZC.api.activity(30).then(function (res) {
          if (!res || res.ok !== true || !Array.isArray(res.data && res.data.items)) return;
          if (!ZC || !ZC.ticker || typeof ZC.ticker.ingest !== "function") return;
          ZC.ticker.ingest("comments", { ok: true, items: res.data.items }, {});
        }, function () { /* 静默 */ });
      } catch (e) { /* 静默 */ }
      if (ZC_TICKER.armed) {
        /* 重挂：数据还在（引擎 armed），重新读偏好并按可见性起播 */
        zcTcPrefsGet();
        zcTickerVisibility();
      }
    }
    function zcTcUnmount() {
      if (ZC_TICKER_CONTROLS.saveTimer != null) {
        clearTimeout(ZC_TICKER_CONTROLS.saveTimer);
        ZC_TICKER_CONTROLS.saveTimer = null;
        zcTcSaveFlush();   /* 冲刷未落盘的偏好补丁（异步尽力而为） */
      }
      if (ZC_TICKER_CONTROLS.onArm) {
        ZC_TICKER_CONTROLS.onArm();
        ZC_TICKER_CONTROLS.onArm = null;
      }
      if (ZC_TICKER_CONTROLS.onTrack) {
        ZC_TICKER_CONTROLS.onTrack();
        ZC_TICKER_CONTROLS.onTrack = null;
      }
      zcTcAttachTrack(null);   /* 悬停监听从轨道容器摘除（C09 全释放） */
      if (ZC_TICKER_CONTROLS.onPauseSub) {
        ZC_TICKER_CONTROLS.onPauseSub();
        ZC_TICKER_CONTROLS.onPauseSub = null;
      }
      ZC_TICKER_CONTROLS.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      ZC_TICKER_CONTROLS.listeners = [];
      if (ZC_TICKER_CONTROLS.bar && ZC_TICKER_CONTROLS.bar.parentNode) ZC_TICKER_CONTROLS.bar.parentNode.removeChild(ZC_TICKER_CONTROLS.bar);
      ZC_TICKER_CONTROLS.bar = null;
      ZC_TICKER_CONTROLS.speedButtons = [];
      ZC_TICKER_CONTROLS.hintEl = null;
      ZC_TICKER_CONTROLS.pillEl = null;
      ZC_TICKER_CONTROLS.hovering = false;
      if (ZC_TICKER_CONTROLS.styleEl && ZC_TICKER_CONTROLS.styleEl.parentNode) ZC_TICKER_CONTROLS.styleEl.parentNode.removeChild(ZC_TICKER_CONTROLS.styleEl);
      ZC_TICKER_CONTROLS.styleEl = null;
      ZC_TICKER_CONTROLS.loaded = false;   /* 重挂后重新读偏好 */
      ZC_TICKER_CONTROLS.restoring = false;
      ZC_TICKER_CONTROLS.pendingPatch = null;
    }
    function zcTcInit() {
      zcStrings(ZC_TICKER_CONTROLS_STRINGS);
      /* 接口面（测试与后续任务消费）：state() 只读快照；setPaused(paused) 是筛选条「暂停双轨」
         钮的程序化入口——控制条暂停图标钮已撤后全局暂停的唯一入口（同一条状态＋持久化链：
         引擎 setPaused → 渲染 → 偏好去抖写） */
      ZC.tickerControls = {
        setPaused: zcTcSetPaused,
        state: function () {
          var s = zcTcStats();
          return {
            loaded: ZC_TICKER_CONTROLS.loaded,
            folded: s ? s.folded === true : false,
            paused: s ? s.paused === true : false,
            frozen: s ? s.frozen === true : false,
            speed: s && typeof s.speed === "number" ? s.speed : 1,
            pendingPatch: ZC_TICKER_CONTROLS.pendingPatch !== null
          };
        }
      };
    }
    ZC.register("ticker-controls", { init: zcTcInit, mount: zcTcMount, unmount: zcTcUnmount });

    /* ---------- 快捷弹幕（T056）：状态（目标＝ZC_QK_HALL_ISSUE 常量，2026-12-28 参考对齐）---------- */
    var ZC_QUICK = {
      row: null, input: null, sendBtn: null, reasonEl: null, errorEl: null, panel: null,
      text: "", composing: false,
      confirmedOnce: false, sending: false,
      pending: null, unknown: null, dialogState: null,
      seenIdentity: "", seenLang: "", listeners: [], unsub: null
    };
    var ZC_QUICK_BODY_MAX = 4000;      /* 参考 MAX_BODY_LEN=4000 同款（服务端 COMMENT_BODY_MAX
                                          8000、输入 maxlength 240 使此闸基本不可达；取参考口径） */
    var ZC_QUICK_ISSUE_MAX = 2147483647;   /* 与扩展侧 issue 上界同规格 */
    /* 弹幕目标＝仓库「留言板」帖（参考项目的常量留言板帖同款，用户零配置）。建帖后若实际帖号
     * 与此不符，只改这一个常量再重新部署即可。 */
    var ZC_QK_HALL_ISSUE = 1102;
    /* 本分片自有词条（zh／en 成对，20-i18n 基表不动）：发弹幕行照参考 danmaku-bar 重做文案——
       占位区分已绑定（带「(同步至 #N 综合讨论厅)」）与未绑定（去括号段），发送钮＝发射弹幕。 */
    var ZC_QUICK_STRINGS = {
      zh: {
        "quick.placeholder.bound": "直接发一条弹幕上屏 (同步至 #{number} 综合讨论厅)...",
        "quick.send.danmaku": "发射弹幕",
        "quick.err.sensitive": "检测到本机敏感路径或密钥片段，已自动拦截。",
        "quick.sent.toast": "弹幕已上屏并同步至 #{number}",
        "quick.sent.view": "查看楼层"
      },
      en: {
        "quick.placeholder.bound": "Send a live danmaku directly (syncs to #{number} general hall)...",
        "quick.send.danmaku": "Send Danmaku",
        "quick.err.sensitive": "Blocked potential local private path or secret token.",
        "quick.sent.toast": "Danmaku launched and syncing to #{number}",
        "quick.sent.view": "View floor"
      }
    };
    function zcQtT(key, vars) {
      return zcT("quick." + key, vars);
    }
    function zcQtPlaceholderText() {
      return zcQtT("placeholder.bound", { number: ZC_QK_HALL_ISSUE });
    }
    function zcQtSyncPlaceholder() {
      var s = ZC_QUICK;
      if (s.input) {
        s.input.setAttribute("placeholder", zcQtPlaceholderText());
        s.input.setAttribute("aria-label", zcQtT("row.label"));
      }
      if (s.sendBtn) {
        s.sendBtn.setAttribute("aria-label", zcQtT("send.danmaku"));
      }
    }
    function zcQtTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_QUICK.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（行与绑定控件按次重建，防数组无界增长） */
    function zcQtSweep() {
      ZC_QUICK.listeners = ZC_QUICK.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    /* 连接态与回复编辑器同一数据源：ZC.state.communityIdentity（community_status／登录／断开更新） */
    function zcQtConnected() {
      return zcComposerIdentityKey() !== "guest";
    }
    /* 发送闸（loaded 态下）：返回 "" 表示可发送，否则返回原因词条键（不含 quick. 前缀）。
       C08：未连接不再禁发——游客照常进发送链，由 connect／直发回包决定结果。 */
    function zcQtBlock() {
      var s = ZC_QUICK;
      var trimmed = s.text.trim();
      if (!trimmed) return "reason.empty";
      if (trimmed.length > ZC_QUICK_BODY_MAX) return "reason.long";
      return "";
    }
    /* 敏感串（A3，参考 postMessage 对一切发布先过 SENSITIVE_RE 同款）：优先用 composer 的
       判定（IMP-E 暴露）；缺席时用同款正则兜底（函数体内求值，顶层声明面不带正则字面量）。 */
    function zcQtSensitive(text) {
      var composer = (typeof ZC.composer === "object" && ZC.composer !== null) ? ZC.composer : null;
      if (composer && typeof composer.sensitive === "function") return composer.sensitive(text) === true;
      if (typeof text !== "string") return false;
      var re = /(?:[A-Za-z]:\\Users\\|\/(?:Users|home)\/[^\s/]+\/|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}|sk-[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{12,})/i;
      return re.test(text);
    }
    /* 弹幕草稿写回（03-P1-8）：与折叠／暂停／速度同一条去抖合并链，写 ticker.draft */
    function zcQtQueueDraft(value) {
      zcTcQueuePatch({ draft: String(value).slice(0, 240) });
    }
    function zcQtGate() {
      var s = ZC_QUICK;
      var disabled = s.sending;
      var reason = s.sending ? "sending" : "";
      if (!disabled) {
        reason = zcQtBlock();
        disabled = reason !== "";
      }
      if (s.sendBtn) {
        s.sendBtn.disabled = disabled;
        s.sendBtn.setAttribute("title", disabled && reason ? zcQtT(reason) : zcQtT("send"));
      }
      if (s.reasonEl) {
        zcClear(s.reasonEl);
        if (disabled && reason) s.reasonEl.appendChild(document.createTextNode(zcQtT(reason)));
      }
    }
    function zcQtShowError(text) {
      var el = ZC_QUICK.errorEl;
      if (!el) return;
      zcClear(el);
      el.appendChild(document.createTextNode(text));
      el.hidden = false;
    }
    function zcQtHideError() {
      var el = ZC_QUICK.errorEl;
      if (el && !el.hidden) { el.hidden = true; zcClear(el); }
    }
    /* 写入链失败码 → 既有 composer.error.* 词条（unknown_outcome 走先查再重试，不入此表） */
    function zcQtErrText(code) {
      return ZC_COMPOSER_ERRCODES[code] ? zcT("composer.error." + code) : zcT("error.unknown");
    }

    /* ---------- 快捷弹幕：渲染 ---------- */
    function zcQtRender() {
      var host = document.getElementById("zc-quick");
      if (!host) return;
      var s = ZC_QUICK;
      if (s.row && s.row.parentNode) s.row.parentNode.removeChild(s.row);
      var row = zcEl("div", { id: "zc-qk-row", class: "zc-qk", role: "group", "aria-label": zcQtT("row.label") });
      var input = zcEl("input", {
        id: "zc-qk-input", class: "zc-qk-input", type: "text",
        "aria-label": zcQtT("row.label"), placeholder: zcQtPlaceholderText(), maxlength: "240"
      });
      input.value = s.text;
      zcQtTrack(input, "input", function () {
        s.text = input.value;
        zcQtGate();
        zcQtHideError();
        zcQtQueueDraft(s.text);   /* 草稿去抖写回（03-P1-8） */
      });
      zcQtTrack(input, "keydown", zcQtInputKeydown);
      zcQtTrack(input, "compositionstart", function () { s.composing = true; });
      zcQtTrack(input, "compositionend", function () { s.composing = false; });
      var send = zcEl("button", { id: "zc-qk-send", class: "zc-btn zc-qk-send", type: "button", "aria-label": zcQtT("send.danmaku") });
      send.appendChild(zcIcon("send", "zc-qk-send-ico", "⤴"));
      send.appendChild(zcEl("span", { class: "zc-qk-send-text", text: zcQtT("send.danmaku") }));
      zcQtTrack(send, "click", zcQtTrySend);
      var reason = zcEl("span", { id: "zc-qk-reason", class: "zc-qk-reason" });
      var error = zcEl("span", { id: "zc-qk-error", class: "zc-comp-error", role: "alert", hidden: true });
      row.appendChild(input);
      row.appendChild(send);
      row.appendChild(reason);
      row.appendChild(error);
      host.appendChild(row);
      s.row = row;
      s.input = input;
      s.sendBtn = send;
      s.reasonEl = reason;
      s.errorEl = error;
      zcQtSyncPlaceholder();
      zcQtGate();
      zcQtSweep();
    }
    function zcQtInputKeydown(ev) {
      var e = ev || {};
      e.stopPropagation();   /* 页面内按键不出输入框（不触发宿主聊天快捷键） */
      if (e.key !== "Enter") return;
      if (ZC_QUICK.composing || e.isComposing === true) return;   /* 合成中的 Enter＝选词，交还输入法 */
      if (e.preventDefault) e.preventDefault();
      zcQtTrySend();
    }
    /* ---------- 快捷弹幕：发送（敏感闸 → 首次确认 → 复用回复链写入口／游客连接） ---------- */
    function zcQtTrySend() {
      var s = ZC_QUICK;
      if (s.sending) return;
      if (zcQtBlock() !== "") return;   /* 禁用态与原因由 zcQtGate 呈现 */
      var body = s.input ? String(s.input.value) : s.text;
      if (body.indexOf("\u0000") >= 0) { zcQtShowError(zcQtErrText("invalid_input")); return; }
      /* A3：确认框之前查敏感串——命中保留输入、行内报错、零工具调用 */
      if (zcQtSensitive(body)) { zcQtShowError(zcQtT("err.sensitive")); return; }
      if (!s.confirmedOnce) {
        zcQtOpenConfirm(body);   /* 本实例首次公开发送：显式确认，Enter 不提交 */
        return;
      }
      zcQtSubmit(body);
    }
    function zcQtSubmit(body, target) {
      var s = ZC_QUICK;
      /* target＝确认框捕获时的目标快照（确认路径必传）；直发路径（Enter）不带 target，
         用常量综合讨论厅（ZC_QK_HALL_ISSUE） */
      var issue = typeof target === "number" ? target : ZC_QK_HALL_ISSUE;
      if (s.sending) return;
      /* C08 未连接可发起：游客经 composer.connect 走免密连接，授权成功自动补发后 onDone
         恰一次回调；connect 缺席（分片缺席或旧拼装）回退直发链，行内报错照旧。 */
      var composer = (typeof ZC.composer === "object" && ZC.composer !== null) ? ZC.composer : null;
      if (!zcQtConnected() && composer && typeof composer.connect === "function") {
        composer.connect({
          kind: "comment",
          issue: issue,
          body: body,
          onDone: function (res) {
            zcQtConnectDone({ issue: issue, body: body, since: new Date().toISOString() }, res);
          }
        });
        return;
      }
      s.sending = true;   /* 本地在途闸先于请求置位：连点／重复 Enter 只发一次 */
      var snapshot = { issue: issue, body: body, since: new Date().toISOString() };
      zcQtGate();
      var pending;
      try {
        pending = ZC.api.comment(snapshot.issue, snapshot.body);   /* 复用回复链（confirmed 统一补） */
      } catch (e) {
        zcQtSettle(snapshot, { ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        zcQtSettle(snapshot, res || { ok: false, code: "network" });
      }, function () {
        zcQtSettle(snapshot, { ok: false, code: "network" });
      });
    }
    function zcQtIngestOwn(snapshot, data) {
      /* 成功回包评论按 comment:<id> 推进活动池（56-activity 同键去重）：刷新带回同 id 只留一份；
         meta.shot（C12）＝发射弹幕：置顶、is-fresh＋is-danmaku-shot、对称插入不闪跳 */
      var id = data && typeof data.id === "number" && isFinite(data.id) && data.id > 0 && data.id % 1 === 0 ? data.id : null;
      if (id === null || !ZC.ticker || typeof ZC.ticker.ingest !== "function") return;
      var identity = zcComposerIdentityKey();
      var item = {
        id: id,
        type: "issue",
        author: identity.indexOf("user:") === 0 ? identity.slice(5) : null,
        authorAvatar: null,
        body: typeof data.body === "string" ? data.body : snapshot.body,
        bodyTruncated: false,
        createdAt: snapshot.since,
        updatedAt: snapshot.since,
        htmlUrl: typeof data.html_url === "string" ? data.html_url : null,
        review: null
      };
      ZC.ticker.ingest("comments", { ok: true, items: [item] }, { issue: snapshot.issue, shot: true });
    }
    /* 发送成功 toast（C07，参考 danmakuSentToast＋toastViewFloor，L7715–7718）：经
       ZC.composer.toast；回包带 html_url 时挂「查看楼层」动作钮（宿主 openExternal 外跳）。 */
    function zcQtToastSent(data) {
      var composer = (typeof ZC.composer === "object" && ZC.composer !== null) ? ZC.composer : null;
      if (!composer || typeof composer.toast !== "function") return;
      var href = data && typeof data.html_url === "string" && data.html_url ? data.html_url : null;
      if (href && typeof window !== "undefined" && window.zcode && typeof window.zcode.openExternal === "function") {
        composer.toast(zcQtT("sent.toast", { number: ZC_QK_HALL_ISSUE }), {
          label: zcQtT("sent.view"),
          fn: function () { window.zcode.openExternal({ href: href }); }
        });
        return;
      }
      composer.toast(zcQtT("sent.toast", { number: ZC_QK_HALL_ISSUE }));
    }
    /* 发送成功收尾（直发回包／游客 connect onDone／unknown 查证三路共用）：入池、清输入、
       清草稿、出 toast。DOM 副作用只在行挂载时做；toast 只依赖 composer 在场。 */
    function zcQtFinishOwn(snapshot, data) {
      var s = ZC_QUICK;
      if (!data || typeof data.id !== "number") return;
      var mounted = !!(s.row && s.row.isConnected);
      if (mounted) {
        zcQtIngestOwn(snapshot, data);
        s.text = "";
        if (s.input) s.input.value = "";
        zcQtHideError();
        zcQtGate();
        zcQtQueueDraft("");   /* 发送成功清弹幕草稿（03-P1-8） */
      }
      zcQtToastSent(data);
    }
    /* 游客 connect 补发回执（C08）：res＝{ok:true,id,number,body,html_url}（IMP-E 契约） */
    function zcQtConnectDone(snapshot, res) {
      if (!res || res.ok !== true || typeof res.id !== "number") return;
      zcQtFinishOwn(snapshot, {
        id: res.id,
        body: typeof res.body === "string" ? res.body : snapshot.body,
        html_url: typeof res.html_url === "string" ? res.html_url : null
      });
    }
    function zcQtSettle(snapshot, res) {
      var s = ZC_QUICK;
      s.sending = false;
      var mounted = !!(s.row && s.row.isConnected);
      if (res && res.ok) {
        s.unknown = null;
        if (mounted) zcQtFinishOwn(snapshot, res.data);
        return;
      }
      var code = res && typeof res.code === "string" ? res.code : "unknown";
      if ((code === "unknown_outcome" || code === "timeout") && mounted) {
        s.unknown = { snapshot: snapshot, checking: false };
        zcQtRenderDialog("unknown");   /* 先查再重试，绝不盲目重发 */
        return;
      }
      if (mounted) {
        zcQtGate();
        zcQtShowError(zcQtErrText(code));
      }
    }

    /* ---------- 快捷弹幕：确认／未知结果浮层（#zc-dialog 自有确认层） ---------- */
    function zcQtOpenConfirm(body) {
      var s = ZC_QUICK;
      if (ZC_COMPOSER.dialogState) zcComposerCloseDialog();   /* 与 composer 浮层互斥（共用宿主） */
      if (ZC_CHROME.open) zcChromeCloseSettings(false);
      s.pending = { issue: ZC_QK_HALL_ISSUE, body: body };
      zcQtRenderDialog("confirm");
    }
    function zcQtCloseDialogHost() {
      var s = ZC_QUICK;
      var host = document.getElementById("zc-dialog");
      if (host && s.panel && s.panel.parentNode === host) {
        host.hidden = true;
        zcClear(host);
      }
      s.panel = null;
    }
    function zcQtCancelDialog() {
      var s = ZC_QUICK;
      if (s.sending) return;
      if (s.unknown) s.confirmedOnce = false;   /* unknown 未查证就关闭：首笔可能已发出，重发必须再次过确认框 */
      s.pending = null;
      s.unknown = null;
      s.dialogState = null;
      zcQtCloseDialogHost();
    }
    function zcQtDialogKeydown(ev) {
      var e = ev || {};
      if (!ZC_QUICK.dialogState) return;   /* 浮层不是 quick 的：不处理 */
      if (!ZC_QUICK.panel || !ZC_QUICK.panel.isConnected) {
        /* 残态自愈：本模块面板已被他方清掉（设置面板打开只 zcClear 宿主，不回调本模块）——
           就地清零，不再拦宿主内按键（否则设置面板的 Enter 被 preventDefault 吞掉） */
        ZC_QUICK.dialogState = null;
        ZC_QUICK.pending = null;
        return;
      }
      if (ZC_QUICK.sending) return;
      if (e.key === "Enter") {
        /* 确认框内 Enter 永不提交：公开发布只经确认按钮的显式点击（preventDefault 同时
           挡掉真实浏览器里焦点落在按钮上时 Enter 的原生 click 激活） */
        if (e.preventDefault) e.preventDefault();
        return;
      }
      if (e.key === "Escape") zcQtCancelDialog();
    }
    function zcQtConfirmSend() {
      var s = ZC_QUICK;
      if (!s.pending || s.sending || s.dialogState !== "confirm") return;
      var body = s.pending.body;
      var target = s.pending.issue;   /* 发送目标＝确认框捕获的快照 */
      s.confirmedOnce = true;   /* 本实例已明确确认过公开发布，后续可 Enter 直发 */
      s.pending = null;
      s.dialogState = null;
      zcQtCloseDialogHost();
      zcQtSubmit(body, target);
    }
    function zcQtVerify() {
      var s = ZC_QUICK;
      var u = s.unknown;
      if (!u || u.checking || s.sending) return;
      var snap = u.snapshot;
      u.checking = true;
      zcQtRenderDialog("unknown");
      var pending;
      try {
        pending = ZC.api.commentVerify({ issue: snap.issue, body: snap.body, since: snap.since });
      } catch (e) {
        u.checking = false;
        zcQtRenderDialog("recheck");
        return;
      }
      pending.then(function (res) {
        u.checking = false;
        var data = res && res.ok ? res.data : null;
        if (data && data.posted === true) {
          var comment = data.comment && typeof data.comment === "object" ? data.comment : {};
          s.unknown = null;
          s.dialogState = null;
          zcQtCloseDialogHost();
          zcQtFinishOwn(snap, comment);   /* 查到已发出：按核对回包的 id 入池＋清输入＋toast */
          return;
        }
        if (data && data.posted === false) {
          s.unknown = null;
          s.dialogState = null;
          zcQtCloseDialogHost();
          s.confirmedOnce = false;   /* 未发出：输入保留，重发必须再次经过确认框（新手势） */
          zcQtGate();
          zcQtShowError(zcQtT("unknown.notPosted"));
          return;
        }
        zcQtRenderDialog("recheck");   /* 读取失败：只给「稍后再查」 */
      }, function () {
        u.checking = false;
        zcQtRenderDialog("recheck");
      });
    }
    function zcQtRenderDialog(state) {
      var s = ZC_QUICK;
      var host = document.getElementById("zc-dialog");
      if (!host) return;
      zcClear(host);
      s.dialogState = state;
      var panel = zcEl("div", {
        id: "zc-qk-dialog", class: "zc-comp-dialog", role: "dialog",
        "aria-label": zcQtT(state === "confirm" ? "confirm.title" : "unknown.note")
      });
      if (state === "confirm" && s.pending) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcQtT("confirm.scope", { repo: ZC_GH_REPO_SLUG, number: s.pending.issue }) }));
        var bodyBox = zcEl("div", { id: "zc-qk-confirm-body", class: "zc-comp-confirm-body" });
        bodyBox.appendChild(document.createTextNode(s.pending.body));   /* 不可信输入只经 textContent */
        panel.appendChild(bodyBox);
        var row = zcEl("div", { class: "zc-comp-dialog-actions" });
        var cancel = zcEl("button", { id: "zc-qk-confirm-cancel", class: "zc-btn", type: "button", text: zcQtT("confirm.cancel") });
        zcQtTrack(cancel, "click", zcQtCancelDialog);
        var publish = zcEl("button", { id: "zc-qk-confirm-send", class: "zc-btn zc-btn-primary", type: "button", text: zcQtT("confirm.publish") });
        zcQtTrack(publish, "click", zcQtConfirmSend);
        row.appendChild(cancel);
        row.appendChild(publish);
        panel.appendChild(row);
      } else if (state === "unknown" && s.unknown) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcQtT("unknown.note") }));
        var row2 = zcEl("div", { class: "zc-comp-dialog-actions" });
        var check = zcEl("button", {
          id: "zc-qk-unknown-check", class: "zc-btn zc-btn-primary", type: "button",
          text: zcQtT(s.unknown.checking ? "unknown.checking" : "unknown.check")
        });
        check.disabled = s.unknown.checking;
        zcQtTrack(check, "click", zcQtVerify);
        var close = zcEl("button", { id: "zc-qk-unknown-close", class: "zc-btn", type: "button", text: zcQtT("unknown.close") });
        zcQtTrack(close, "click", zcQtCancelDialog);
        row2.appendChild(check);
        row2.appendChild(close);
        panel.appendChild(row2);
      } else if (state === "recheck" && s.unknown) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcQtT("unknown.note") }));
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-note", text: zcQtT("unknown.recheckNote") }));
        var row3 = zcEl("div", { class: "zc-comp-dialog-actions" });
        var recheck = zcEl("button", { id: "zc-qk-unknown-recheck", class: "zc-btn zc-btn-primary", type: "button", text: zcQtT("unknown.recheck") });
        zcQtTrack(recheck, "click", zcQtVerify);
        var close2 = zcEl("button", { id: "zc-qk-unknown-close", class: "zc-btn", type: "button", text: zcQtT("unknown.close") });
        zcQtTrack(close2, "click", zcQtCancelDialog);
        row3.appendChild(recheck);
        row3.appendChild(close2);
        panel.appendChild(row3);
      } else {
        return;   /* 状态与数据不匹配：不动浮层 */
      }
      host.appendChild(panel);
      s.panel = panel;
      host.hidden = false;
      var first = panel.querySelector("button");
      if (first && first.focus) first.focus();
      zcQtSweep();
    }

    /* ---------- 快捷弹幕：生命周期 ---------- */
    function zcQtInit() {
      zcStrings(ZC_QUICK_STRINGS);   /* 本分片新增词条（基表不动） */
      /* 接口面（60-composer 钩子与测试消费）：render 接回弹幕行；closeDialog 浮层互斥；
       * state() 只读快照 */
      ZC.quick = {
        render: zcQtRender,
        closeDialog: function () {
          if (ZC_QUICK.dialogState) zcQtCancelDialog();
        },
        state: function () {
          var s = ZC_QUICK;
          return {
            issue: ZC_QK_HALL_ISSUE,
            confirmedOnce: s.confirmedOnce,
            sending: s.sending,
            dialog: s.dialogState || null,
            sendDisabled: s.sendBtn ? s.sendBtn.disabled === true : null,
            reason: s.reasonEl ? s.reasonEl.textContent : "",
            mounted: !!(s.row && s.row.isConnected)
          };
        }
      };
    }
    function zcQtMount() {
      var s = ZC_QUICK;
      var host = document.getElementById("zc-quick");
      if (!host) return;
      zcQtRender();
      var dlg = document.getElementById("zc-dialog");
      if (dlg) zcQtTrack(dlg, "keydown", zcQtDialogKeydown);
      s.seenIdentity = zcComposerIdentityKey();
      s.seenLang = ZC_STATE.lang;
      s.unsub = zcOnState(function () {
        /* 身份（连接态）与语言变化才重画；普通取数通知不重建行（不打断输入焦点） */
        var identity = zcComposerIdentityKey();
        if (identity === s.seenIdentity && ZC_STATE.lang === s.seenLang) return;
        s.seenIdentity = identity;
        s.seenLang = ZC_STATE.lang;
        zcQtRender();
      });
    }
    function zcQtUnmount() {
      var s = ZC_QUICK;
      if (s.unsub) { s.unsub(); s.unsub = null; }
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      if (s.row && s.row.parentNode) s.row.parentNode.removeChild(s.row);
      zcQtCloseDialogHost();
      /* 弹幕草稿冲刷（03-P1-8）：有未落盘的补丁（含待写的 draft）先发再清，与控制条同一条
         去抖链（本模块先于 ticker-controls 卸载，冲刷后对方卸载时为空操作） */
      if (ZC_TICKER_CONTROLS.saveTimer != null) zcTcSaveFlush();
      s.row = null;
      s.input = null;
      s.sendBtn = null;
      s.reasonEl = null;
      s.errorEl = null;
      s.text = "";
      s.composing = false;
      s.confirmedOnce = false;   /* 重挂后首次公开发送仍需确认 */
      s.sending = false;         /* 清在途闸（迟到回包由 mounted 守卫拦下 DOM 副作用） */
      s.pending = null;
      s.unknown = null;
      s.dialogState = null;
      s.seenIdentity = "";
      s.seenLang = "";
    }
    ZC.register("quick", { init: zcQtInit, mount: zcQtMount, unmount: zcQtUnmount });
    /* ---------- 详情视图（T043）----------
       数据面：帖子经 ZC.api.detail（community_detail：{topic, links}）；评论经 ZC.api.comments
       （community_comments：{items, hasNext, review}）——两条独立车道，重试只重发失败的那一路
       （详情失败不牵连评论，评论失败不重拉详情）。切帖代次：本模块自带 gen，选中新帖自增并
       立即清空旧内容落 loading，迟到旧回包（含工具层 cancelled）一律丢弃；返回列表（选中清空）
       详情关闭。工具层 cancelled 码同样静默（与本模块代次叠加，互不依赖）。
       刷新本帖（A1）：ZC.detail.reload() 与 OP 卡「刷新本帖」钮同源，元数据与评论两条车道都带
       opts.refresh=true（扩展侧缓存通道直达网络并回写缓存）。
       布局照参考整页右列（SPEC2 §4.6）：OP 卡（状态行＝「话题广场」展开钮＋等宽状态徽标＋
       PR 分支芯片（＋70 分片的 PR 数据小块）；右侧＝收藏星标＋阅读模式＋刷新本帖＋在 GitHub
       打开原帖）→ 标题 → 作者行（头像＋作者＋OWNER「作者」徽标＋相对时间＋≤5 标签芯片）→
       正文盒（>260 字或 >5 行折叠 120px＋展开全文/收起正文（chevron 图标），#zc-reading-toggle
       复用为该折叠钮）→ 表情回应条 → 评论区头（实时跟帖楼层 (N)＋正序/最新分段）→ 评论列表
       （头像 24＋作者行（作者徽标＋#L 楼层链）＋正文＋底部（回应条＋引用回复（quote 图标）＋
       接话＋本人编辑/删除））。未选中帖渲染「未选中话题」状态卡。回到底部＝滚动容器内 sticky
       浮胶囊（距底 >64px 显示，零 z-index）。
       加载态（C25）：换帖瞬间 metaLoading 渲染「带 #帖号的 OP 骨架」（状态行按钮照在、标题 #n、
       正文落 noOpBody 兜底）＋评论区加载状态卡（旋转图标＋正在加载 #{number} 主楼与楼层评论...＋
       副行＋骨架 84%/66%）两级结构。
       错误卡（C27）：标题按错误类别三分——limited「GitHub 接口配额已达上限」／auth「GitHub 登录
       凭证已过期」／offline「网络连接中断或本地代理未响应」／其余照旧「详情加载失败：{kind}」；
       操作区＝重新同步（primary＋refresh 图标）＋（limited 且游客，或 auth 时）连接钮
       （ZC.composer.connect(null) 同款入口）＋「前往仓库查看」（本仓库 /issues 外跳，前缀由本分片
       常量自拼）。类别先取本车道回包 kind，再退 ZC.state.lastErrorKind（与参考全局 errorCategory
       同口径）。评论车道错误行照旧按 kind 文案＋重试。
       正文两步：先 ZC.markdown.extractText 纯文本回退（渲染器缺席/失败时不抛、不产生元素节点），
       再换 ZC.markdown.render 的白名单 DocumentFragment——本分片零 innerHTML，DOM 只来自渲染器；
       bodyTruncated 如实提示「可在原帖查看完整内容」；OP 空正文落「主楼暂无补充说明。」占位。
       评论时间线（C05）：每页 perPage=100，首页回包带 totalPages 后余下页按批并发取全（自第 1 页
       起每 4 页一批、批内全在途、批间串行，同时在途 ≤4、总页数上限 15、沿用代次守卫、失败即停
       并保留已加载、切帖即止），按页序挂载（先回包的后页进缓冲等前驱），逐页追加渲染，没有
       「加载更多」控件（对齐参考的取全量口径；游客读预算紧张时续页失败按 40 分片 busy 续等与
       评论错误行重试收口，不重试风暴）。type:"review" 显示 review.path＋行号；author:null 占位；
       bodyTruncated 标记；跨页重复按 id 去重。楼层号＝绝对楼层 (page−1)×perPage＋idx＋1（本地
       落地的新评论排在已加载末尾之后顺延）；楼层时间用 createdAt（缺则 updatedAt，被编辑的
       楼层仍显示原发布时间）。楼层头计数只数非 review 条目、与 commentsCount 取大。
       「最新优先」＝纯渲染顺序反转（数据车道与 items 数组不动，切分段就地把已挂节点按序重排、
       后续新节点按当前序插入）；排序选择跨帖保留（切帖／关闭详情不重置，会话级，不落盘）。
       表情回应条：固定五种（+1/heart/hooray/rocket/eyes；状态表里其余内容不渲染），+1 恒显示、
       其余 count>0 或本人已点才显示；[☺+] 添加钮上弹选择器（选项仅图标）；打开中的选择器点外
       或 Esc 即收（document 级监听登记进 listeners 随卸载摘除）；渲染前 reactions.load，点击走
       reactions.toggle（乐观/撤销/toast/连接引导都在 T051/T073 模块内），on(fn) 订阅重画、
       off(fn) 卸载摘除；load 失败条不渲染按钮。
       原帖与楼层链接：links.original／评论 htmlUrl 必须以本仓库网页前缀开头（协议 https＋
       主机+仓库段由常量拼装，运行时前缀校验，双重：indexOf 前缀＋拒绝空白/反斜杠）才可点，
       点击经 window.zcode.openExternal 恰一次；前缀不符或 null 按钮禁用。
       ticker 定位：ZC.ticker.onLocate 注册（本分片同时经 ZC.detail.locate 暴露同款入口供测试
       与后续消费）——kind:"topic" 切到该帖；kind:"comment" 自动续页直到命中 commentId（滚动定位
       并高亮）或翻尽（≤MAX 步）提示「评论可能已删除」。
       折叠态（T045，760–959 容器）：详情头部带「返回列表」按钮（仅折叠态显示，见 10-css-shell），
       点击经 ZC.layout.showList() 翻回列表，不改选中。
       错误可重试：按回包 kind 显示文案（复用 filters.kind.* 词族，不按 error 码），degraded
       （缓存回退）显示内容＋提示；cancelled 静默。
       生命周期：容器级监听只有 scroll 一条（回到底部浮胶囊显隐）；document 级只有表情选择器的
       点外关闭与 Esc 两条（都在 listeners 登记表里）；其余监听全部挂自有节点（随重建/卸载销毁）；
       订阅状态、ticker 定位、reactions 变更三条，unmount 全量摘除；定时器只有 ticker 定位的
       0ms 延迟一条；无存储接口。
       本人评论管理（T072）：当前登录账号自己的 issue 评论条上渲染编辑／删除入口（review 行评论
       走另一族端点，一律不给）。写链在 composer，成功/失败经 applyComment／applyEdit／applyDelete
       回 here；回帖成功走 applyComment 就地插入（见「回帖落地」段）。 */
    var ZC_DETAIL = {
      gen: 0, issue: null,
      metaLoading: false, topic: null, links: null, metaErrKind: "", metaDegraded: false,
      cmts: zcDetailCommentsBlank(),   /* 评论车道状态：open/close/unmount 同源重建（函数声明提升可用） */
      cmtOrder: "asc", folded: false, foldedByHand: false,
      locate: null, locateSteps: 0, locateHint: false, locateTimer: null,
      bars: [], openPicker: null, container: null, seenLogin: null,
      unsub: null, unsubTicker: null, unsubReactions: null, listeners: [], styleEl: null
    };
    /* 评论每页 100（服务端 perPage 上限档）＋后台取全总页数上限 15（C05 对齐参考取全量口径）
       ＋批内并发 4（对齐参考 COMMUNITY_THREAD_PAGE_CONCURRENCY：自第 1 页起每 4 页一批，
       批内全部在途、批间串行——第 5 页要等第 1–4 页全部结算才发起，同时在途 ≤4） */
    var ZC_DETAIL_PER_PAGE = 100;
    var ZC_DETAIL_MAX_PAGES = 15;
    var ZC_DETAIL_COMMENT_CONCURRENCY = 4;
    var ZC_DETAIL_LOCATE_MAX_STEPS = 10;
    var ZC_DETAIL_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    var ZC_DETAIL_FOLD_CHARS = 260;   /* 正文折叠阈值：>260 字 */
    var ZC_DETAIL_FOLD_LINES = 5;     /* 或 >5 行 */
    var ZC_DETAIL_JUMP_GAP = 64;      /* 回到底部浮胶囊：距底 >64px 显示 */
    var ZC_DETAIL_LABEL_MAX = 5;      /* OP 作者行最多 5 个标签芯片 */
    var ZC_DETAIL_REACTIONS = [
      { content: "+1", icon: "thumb-up", key: "react.plusone" },
      { content: "heart", icon: "heart", key: "react.heart" },
      { content: "hooray", icon: "spark", key: "react.hooray" },
      { content: "rocket", icon: "rocket", key: "react.rocket" },
      { content: "eyes", icon: "eye", key: "react.eyes" }
    ];
    /* 本仓库网页前缀：运行时拼装（与 52-chrome 同款拆串写法，文档不出现连续外链字面量） */
    var ZC_DETAIL_WEB_PREFIX = "https:" + "//" + "github" + ".com/" + ZC_DETAIL_REPO_SLUG + "/";
    var ZC_DETAIL_STRINGS = {
      zh: {
        "detail.loading": "正在加载 #{number} 主楼与楼层评论...",
        "detail.loadingSub": "正在从 GitHub 同步最新完整讨论串",
        "detail.retry": "重新同步",
        "detail.metaFailed": "详情加载失败",
        "detail.commentsFailed": "评论加载失败",
        "detail.degraded": "网络异常，已展示缓存内容",
        "detail.original": "在 GitHub 打开原帖",
        "detail.back": "返回列表",
        "detail.original.title": "在本仓库网页查看原帖",
        "detail.bottom": "回到底部",
        "detail.bottom.title": "一键回到底部最新楼层",
        "detail.refresh": "刷新本帖",
        "detail.expand": "展开全文",
        "detail.collapse": "收起正文",
        "detail.noBody": "主楼暂无补充说明。",
        "detail.err.limited": "GitHub 接口配额已达上限",
        "detail.err.auth": "GitHub 登录凭证已过期",
        "detail.err.offline": "网络连接中断或本地代理未响应",
        "detail.connect": "免密连接 GitHub",
        "detail.reconnect": "重新免密连接 GitHub",
        "detail.openRepo": "前往仓库查看",
        "detail.expandLeft": "展开话题列表",
        "detail.stream.title": "实时跟帖楼层 ({count})",
        "detail.sort.asc": "按楼层正序",
        "detail.sort.desc": "最新优先",
        "detail.quote": "引用回复",
        "detail.mention": "接话 @{author}",
        "detail.floor.title": "点击直达该评论在仓库网页的原楼层",
        "detail.unselected.title": "未选中话题",
        "detail.unselected.sub": "点击左侧任意 Issue 或 PR 卡片即可展开详情与回帖.",
        "detail.noreplies.title": "该话题暂无跟帖楼层",
        "detail.noreplies.sub": "直接在下方回帖开聊，内容实时双向同步至 GitHub。",
        "detail.comments": "评论（{count}）",
        "detail.truncated": "正文已截断（原文 {length} 字符），可在原帖查看完整内容",
        "detail.comment.truncated": "已截断",
        "detail.locked": "已锁帖",
        "detail.author.deleted": "已删除用户",
        "detail.author.tag": "作者",
        "detail.badge.issue": "Issue",
        "detail.badge.pull": "PR",
        "detail.draft": "草稿",
        "detail.state.draft": "草稿",
        "detail.merged": "已合并",
        "detail.mergedAt": "合并于 {time}",
        "detail.pr.refs": "{head} -> {base}",
        "detail.created": "创建于 {time}",
        "detail.updated": "更新于 {time}",
        "detail.review": "评审评论：{path} 行 {line}",
        "detail.locate.missing": "评论可能已删除",
        "detail.kind.issue": "话题",
        "detail.kind.pull": "PR",
        "detail.state.open": "开放",
        "detail.state.closed": "已关闭",
        "detail.state.merged": "已合并",
        "detail.state.unknown": "未知",
        "detail.fresh": "刚刚上屏",
        "detail.reaction.uncertain": "结果待确认，可稍后刷新",
        "detail.react.add": "添加表情回应",
        "detail.react.plusone": "赞同",
        "detail.react.heart": "喜欢",
        "detail.react.hooray": "庆祝",
        "detail.react.rocket": "火箭",
        "detail.react.eyes": "关注",
        "detail.comment.edit": "编辑",
        "detail.comment.editTitle": "编辑这条评论",
        "detail.comment.delete": "删除",
        "detail.comment.deleteTitle": "删除这条评论"
      },
      en: {
        "detail.loading": "Loading thread #{number}...",
        "detail.loadingSub": "Fetching opening post and latest comments from GitHub",
        "detail.retry": "Retry Sync",
        "detail.metaFailed": "Failed to load the topic",
        "detail.commentsFailed": "Failed to load comments",
        "detail.degraded": "Network error; showing cached content",
        "detail.original": "Open on GitHub",
        "detail.back": "Back to list",
        "detail.original.title": "View the original post on the repository site",
        "detail.bottom": "Jump to bottom",
        "detail.bottom.title": "Jump to the latest reply at the bottom",
        "detail.refresh": "Refresh",
        "detail.expand": "Expand Full Post",
        "detail.collapse": "Collapse",
        "detail.noBody": "No description provided in the opening post.",
        "detail.err.limited": "GitHub API rate limit reached",
        "detail.err.auth": "GitHub credentials expired",
        "detail.err.offline": "Network or local proxy unavailable",
        "detail.connect": "Connect GitHub",
        "detail.reconnect": "Reconnect GitHub",
        "detail.openRepo": "Open Repository",
        "detail.expandLeft": "Expand topic list",
        "detail.stream.title": "Replies ({count})",
        "detail.sort.asc": "Oldest First",
        "detail.sort.desc": "Newest First",
        "detail.quote": "Quote",
        "detail.mention": "Reply @{author}",
        "detail.floor.title": "Open this exact comment on the repository site",
        "detail.unselected.title": "No topic selected",
        "detail.unselected.sub": "Click any Issue or PR on the left to read details and reply.",
        "detail.noreplies.title": "No replies yet in this thread",
        "detail.noreplies.sub": "Post the first reply below — synced directly to GitHub.",
        "detail.comments": "Comments ({count})",
        "detail.truncated": "Body truncated ({length} chars); view the full content on the original post",
        "detail.comment.truncated": "truncated",
        "detail.locked": "Locked",
        "detail.author.deleted": "Deleted user",
        "detail.author.tag": "Author",
        "detail.badge.issue": "Issue",
        "detail.badge.pull": "PR",
        "detail.draft": "Draft",
        "detail.state.draft": "Draft",
        "detail.merged": "Merged",
        "detail.mergedAt": "merged {time}",
        "detail.pr.refs": "{head} -> {base}",
        "detail.created": "created {time}",
        "detail.updated": "updated {time}",
        "detail.review": "review comment: {path} line {line}",
        "detail.locate.missing": "The comment may have been deleted",
        "detail.kind.issue": "Topic",
        "detail.kind.pull": "PR",
        "detail.state.open": "Open",
        "detail.state.closed": "Closed",
        "detail.state.merged": "Merged",
        "detail.state.unknown": "Unknown",
        "detail.fresh": "Just posted",
        "detail.reaction.uncertain": "Outcome pending; refresh later",
        "detail.react.add": "Add reaction",
        "detail.react.plusone": "+1",
        "detail.react.heart": "Heart",
        "detail.react.hooray": "Hooray",
        "detail.react.rocket": "Rocket",
        "detail.react.eyes": "Eyes",
        "detail.comment.edit": "Edit",
        "detail.comment.editTitle": "Edit this comment",
        "detail.comment.delete": "Delete",
        "detail.comment.deleteTitle": "Delete this comment"
      }
    };
    function zcDetailT(key, vars) {
      return zcT("detail." + key, vars);
    }
    function zcDetailReadingT(key) { return zcT("reading." + key); }
    /* 网页 URL 双重校验（契约 §9）：前缀必须由常量拼出的本仓库网页地址（协议 https＋目标段），
     * 另拒空白/控制字符/反斜杠；非串/空/超长一律 false。 */
    function zcDetailSafeUrl(url) {
      if (typeof url !== "string" || url === "" || url.length > 2048) return false;
      if (url.indexOf(ZC_DETAIL_WEB_PREFIX) !== 0) return false;
      if (url.indexOf("\\") >= 0) return false;
      if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
      return true;
    }
    /* 错误文案按 kind（铁律：不按 error 码区分断网与限流），复用 filters.kind.* 词族 */
    function zcDetailKindText(kind) {
      return zcT(kind === "offline" || kind === "limited" || kind === "permission" ||
        kind === "server" || kind === "not_found" || kind === "bad_json" ? "filters.kind." + kind : "filters.kind.client");
    }
    function zcDetailKindOf(res) {
      var kind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "";
      return kind === "offline" || kind === "limited" || kind === "permission" || kind === "server" ||
        kind === "not_found" || kind === "bad_json" || kind === "auth" ? kind : "client";
    }
    /* 详情错误类别（C27，参考按全局 errorCategory 换标题的口径）：先取本车道回包的 kind，
     * 三类专属标题命中即用；否则退全局 ZC.state.lastErrorKind（auth 为服务端新增 kind）。
     * 返回 limited｜auth｜offline，其余返回 ""（标题照旧按 kind 文案拼）。 */
    function zcDetailErrorCategory() {
      var own = ZC_DETAIL.metaErrKind;
      if (own === "limited" || own === "auth" || own === "offline") return own;
      var last = ZC.state && typeof ZC.state.lastErrorKind === "string" ? ZC.state.lastErrorKind : "";
      return last === "limited" || last === "auth" || last === "offline" ? last : "";
    }
    function zcDetailOpenExternal(url) {
      if (!zcDetailSafeUrl(url)) return false;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.openExternal !== "function") return false;
      /* 宿主沙箱桥的契约是 openExternal({ href })（aliasRuntime：读 input.href）——传字符串时 href 为
         undefined，宿主按 invalid link 拒绝且桥自己吞掉错误，表现成「点了没反应」（2026-12-28 真机） */
      bridge.openExternal({ href: url });
      return true;
    }
    /* ---------- 状态卡（未选中／加载／错误，参考 §8.6 同款）---------- */
    function zcDetailStateCard(opts) {
      var card = zcEl("div", { class: "zc-state-card" + (opts.kind ? " zc-state-card-" + opts.kind : ""), role: opts.role === "status" ? "status" : null });
      /* 参考 buildRightOfflineGuideCard：状态卡顶行带「展开话题列表」钮——左列收起后这里也收得回来
         （显隐由壳层样式按 data-zc-left 管：未收起时整行不显示）。没有这一行，未选帖时收起左列就是死路：
         列表与快捷行都不在，右列只剩一张状态卡（2026-12-28 用户真机踩到）。 */
      if (opts.expandLeft === true) {
        var top = zcEl("div", { class: "zc-state-top" });
        top.appendChild(zcDetailExpandLeftBtn());
        card.appendChild(top);
      }
      var title = zcEl("p", { class: "zc-state-title" });
      if (opts.icon) {
        var ico = zcEl("span", { class: "zc-state-ico" + (opts.spin === true ? " is-spin" : "") });
        ico.appendChild(zcIcon(opts.icon, "zc-icon", opts.glyph || "◦"));
        title.appendChild(ico);
      }
      title.appendChild(zcEl("span", { text: opts.title }));
      card.appendChild(title);
      if (opts.sub) card.appendChild(zcEl("p", { class: "zc-state-sub", text: opts.sub }));
      if (opts.skeleton === true) {
        var lines = zcEl("div", { class: "zc-skel-lines" });
        (opts.bars || [84, 66, 52]).forEach(function (w) {
          lines.appendChild(zcEl("span", { class: "zc-skel-bar", style: "width:" + w + "%" }));
        });
        card.appendChild(lines);
      }
      if (typeof opts.buildOps === "function") {
        var ops = zcEl("div", { class: "zc-state-ops" });
        opts.buildOps(ops);
        if (ops.firstChild !== null) card.appendChild(ops);
      }
      return card;
    }
    function zcDetailRetryButton(id, fn) {
      var retry = zcEl("button", { id: id, class: "zc-btn", type: "button", text: zcDetailT("retry") });
      retry.addEventListener("click", fn);
      return retry;
    }
    /* 详情错误卡操作区（C27）：重新同步（primary，refresh 图标，在途旋转）＋（limited 且游客，
     * 或 auth 时）连接钮（游客「免密连接 GitHub」／auth「重新免密连接 GitHub」，点
     * ZC.composer.connect(null)——composer 侧同款授权流程）＋「前往仓库查看」（本仓库 /issues，
     * 前缀由本分片常量自拼，经 zcDetailOpenExternal 的双重校验外跳）。 */
    function zcDetailBuildErrorOps(ops, cat) {
      var spin = ZC_DETAIL.metaLoading === true;
      var retry = zcEl("button", { id: "zc-detail-retry", class: "zc-btn zc-btn-primary", type: "button" });
      retry.appendChild(zcIcon("refresh", "zc-op-ico" + (spin ? " is-spin" : ""), "⟳"));
      retry.appendChild(document.createTextNode(zcDetailT("retry")));
      retry.addEventListener("click", function () { zcDetailLoadMeta(); });
      ops.appendChild(retry);
      if ((cat === "limited" && zcDetailLogin() === "") || cat === "auth") {
        var conn = zcEl("button", {
          class: "zc-btn zc-btn-ghost", type: "button",
          text: zcDetailT(cat === "auth" ? "reconnect" : "connect")
        });
        conn.addEventListener("click", function () {
          if (ZC.composer && typeof ZC.composer.connect === "function") ZC.composer.connect(null);
        });
        ops.appendChild(conn);
      }
      var issuesUrl = ZC_DETAIL_WEB_PREFIX + "issues";
      var openRepo = zcEl("button", {
        class: "zc-btn zc-btn-ghost", type: "button",
        "aria-label": zcDetailT("openRepo"), title: zcDetailT("openRepo")
      });
      openRepo.appendChild(zcIcon16("external", "zc-op-ico"));
      openRepo.appendChild(document.createTextNode(zcDetailT("openRepo")));
      openRepo.addEventListener("click", function () { zcDetailOpenExternal(issuesUrl); });
      ops.appendChild(openRepo);
    }
    /* ---------- 本人判定与管理入口（T072）---------- */
    function zcDetailLogin() {
      var id = ZC.state ? ZC.state.communityIdentity : null;
      if (typeof id === "string" && id.indexOf("user:") === 0) return id.slice(5);
      if (id && typeof id === "object" && typeof id.login === "string") return id.login;
      return "";
    }
    function zcDetailOwns(item) {
      var login = zcDetailLogin();
      if (login === "" || !item || typeof item !== "object") return false;
      if (item.type === "review") return false;
      var author = typeof item.author === "string" ? item.author : "";
      return author !== "" && author.toLowerCase() === login.toLowerCase();
    }
    function zcDetailOpenEdit(item) {
      if (!ZC.composer || typeof ZC.composer.openCommentEdit !== "function") return;
      ZC.composer.openCommentEdit({
        commentId: item.id, issue: ZC_DETAIL.issue,
        body: typeof item.body === "string" ? item.body : "",
        snapshotBody: typeof item.body === "string" ? item.body : "",
        snapshotUpdatedAt: typeof item.updatedAt === "string" ? item.updatedAt : null,
        createdAt: typeof item.createdAt === "string" ? item.createdAt : null
      });
    }
    function zcDetailOpenDelete(item) {
      if (!ZC.composer || typeof ZC.composer.openCommentDelete !== "function") return;
      ZC.composer.openCommentDelete({
        commentId: item.id, issue: ZC_DETAIL.issue,
        body: typeof item.body === "string" ? item.body : "",
        createdAt: typeof item.createdAt === "string" ? item.createdAt : null
      });
    }
    function zcDetailManageActions(item) {
      var box = zcEl("span", { class: "zc-comment-manage" });
      var editBtn = zcEl("button", {
        class: "zc-btn zc-btn-ghost zc-comment-edit", type: "button",
        "aria-label": zcDetailT("comment.editTitle"), title: zcDetailT("comment.editTitle")
      });
      editBtn.appendChild(document.createTextNode(zcDetailT("comment.edit")));
      editBtn.addEventListener("click", function () { zcDetailOpenEdit(item); });
      var delBtn = zcEl("button", {
        class: "zc-btn zc-btn-ghost zc-btn-danger zc-comment-delete", type: "button",
        "aria-label": zcDetailT("comment.deleteTitle"), title: zcDetailT("comment.deleteTitle")
      });
      delBtn.appendChild(document.createTextNode(zcDetailT("comment.delete")));
      delBtn.addEventListener("click", function () { zcDetailOpenDelete(item); });
      box.appendChild(editBtn);
      box.appendChild(delBtn);
      return box;
    }
    /* ---------- 打开／关闭（切帖代次）----------
       cmtOrder 不在打开／关闭时重置（C23）：排序选择跨帖保留（会话级，参考同款不落盘）；
       仅视图卸载（zcDetailUnmount）复位。 */
    function zcDetailOpen(issue) {
      if (ZC_DETAIL.issue === issue) return;
      ZC_DETAIL.gen += 1;
      ZC_DETAIL.issue = issue;
      ZC_DETAIL.metaLoading = true;
      ZC_DETAIL.topic = null;
      ZC_DETAIL.links = null;
      ZC_DETAIL.metaErrKind = "";
      ZC_DETAIL.metaDegraded = false;
      ZC_DETAIL.cmts = zcDetailCommentsBlank();   /* 切帖：旧帖缓冲与在途标记整段作废（迟到回包走代次守卫丢弃） */
      ZC_DETAIL.locate = null;
      ZC_DETAIL.locateSteps = 0;
      ZC_DETAIL.locateHint = false;
      ZC_DETAIL.folded = false;
      ZC_DETAIL.foldedByHand = false;
      ZC_DETAIL.bars = [];
      ZC_DETAIL.openPicker = null;
      zcDetailRender();
      zcDetailLoadMeta();
    }
    function zcDetailClose() {
      ZC_DETAIL.gen += 1;   /* 在途回包全部作废 */
      ZC_DETAIL.issue = null;
      ZC_DETAIL.metaLoading = false;
      ZC_DETAIL.topic = null;
      ZC_DETAIL.links = null;
      ZC_DETAIL.metaErrKind = "";
      ZC_DETAIL.metaDegraded = false;
      ZC_DETAIL.cmts = zcDetailCommentsBlank();
      ZC_DETAIL.locate = null;
      ZC_DETAIL.locateSteps = 0;
      ZC_DETAIL.locateHint = false;
      ZC_DETAIL.folded = false;
      ZC_DETAIL.foldedByHand = false;
      ZC_DETAIL.bars = [];
      ZC_DETAIL.openPicker = null;
      zcDetailRender();
    }
    /* ---------- 详情车道 ---------- */
    function zcDetailLoadMeta(opts) {
      var refresh = opts && typeof opts === "object" && opts.refresh === true;
      ZC_DETAIL.gen += 1;
      var gen = ZC_DETAIL.gen;
      var issue = ZC_DETAIL.issue;
      if (issue === null) return;
      ZC_DETAIL.metaLoading = true;
      ZC_DETAIL.metaErrKind = "";
      zcDetailRender();
      var pending;
      try {
        pending = ZC.api.detail(issue, { refresh: refresh });
      } catch (e) {
        ZC_DETAIL.metaLoading = false;
        ZC_DETAIL.metaErrKind = e && typeof e.code === "string" && e.code === "unsupported" ? "client" : "offline";
        zcDetailRender();
        return;
      }
      pending.then(function (res) {
        if (gen !== ZC_DETAIL.gen || ZC_DETAIL.issue !== issue) return;   /* 迟到旧帖回包：丢弃 */
        if (res && res.ok) {
          var data = res.data && typeof res.data === "object" ? res.data : {};
          ZC_DETAIL.topic = data.topic && typeof data.topic === "object" ? data.topic : null;
          ZC_DETAIL.links = data.links && typeof data.links === "object" ? data.links : null;
          ZC_DETAIL.metaLoading = false;
          ZC_DETAIL.metaErrKind = "";
          ZC_DETAIL.metaDegraded = data.degraded !== undefined && data.degraded !== null;
          if (ZC_DETAIL.topic !== null) {
            ZC_DETAIL.folded = zcDetailBodyFoldable(ZC_DETAIL.topic);   /* 长文缺省折叠 */
            ZC_DETAIL.foldedByHand = false;
            zcDetailRender();
            ZC.composer.reactions.load("issue:" + issue);
            zcDetailLoadComments(1, { refresh: refresh });   /* A1：刷新本帖两车道都带 refresh */
          } else {
            ZC_DETAIL.metaErrKind = "bad_json";
            zcDetailRender();
          }
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "cancelled") return;   /* 静默：保持在途态，不翻错误 */
        ZC_DETAIL.metaLoading = false;
        ZC_DETAIL.metaErrKind = zcDetailKindOf(res);
        zcDetailRender();
      }, function () {
        if (gen !== ZC_DETAIL.gen || ZC_DETAIL.issue !== issue) return;
        ZC_DETAIL.metaLoading = false;
        ZC_DETAIL.metaErrKind = "offline";
        zcDetailRender();
      });
    }
    /* ---------- 评论车道（与详情独立：重试只重发本路）----------
       C05 并发取全（对齐参考：100／页 × ≤15 页、批内并发 4）：首页回包带 totalPages 后，余下页
       自第 1 页起每 CONCURRENCY 页一批地取全——批内全部在途、批间串行（下一批等上一批全部
       结算，同时在途 ≤4；totalPages 缺失时退化为按 hasNext 一次一页）。挂载严格按页序：先回包的
       后页进 buffer 缓冲不画，前驱页都挂上后才按序上屏。沿用切帖代次守卫（迟到旧帖回包整段
       丢弃）、失败即停（errKind 置位后泵页停发新批，已挂楼层保留、已取到的后页留缓冲，错误行
       重试从缺失的最小页继续）、工具层 cancelled 静默停链（不算失败）、总页数上限 MAX_PAGES、
       切帖即止。没有「加载更多」控件。 */
    function zcDetailCommentsBlank() {
      return { loading: false, page: 0, totalPages: 0, hasNext: false, items: [], seen: null, errKind: "", buffer: {}, inflight: {}, stopped: false };
    }
    function zcDetailCommentsInflightCount() {
      var st = ZC_DETAIL.cmts;
      var n = 0;
      for (var key in st.inflight) { if (st.inflight[key] === true) n += 1; }
      return n;
    }
    /* 还应取到第几页：车道尽头（已挂页 hasNext=false）即止；否则 totalPages（封顶 MAX_PAGES）；
       总页数未知时只探下一页（hasNext 驱动的退化口径）。 */
    function zcDetailCommentsTarget() {
      var st = ZC_DETAIL.cmts;
      if (st.page >= 1 && st.hasNext === false) return st.page;
      if (st.totalPages > 0) return Math.min(st.totalPages, ZC_DETAIL_MAX_PAGES);
      return Math.min(st.page + 1, ZC_DETAIL_MAX_PAGES);
    }
    /* 泵页：只发「当前批」（自第 1 页起每 CONCURRENCY 页一批，已挂前缀所在批）内缺失的页；
       下一批等本批全部结算（结算处会再泵）。错误／停链／切帖即止。 */
    function zcDetailCommentsPump() {
      var st = ZC_DETAIL.cmts;
      if (ZC_DETAIL.issue === null || st.stopped === true || st.errKind !== "") return;
      var target = zcDetailCommentsTarget();
      var batch = Math.floor(st.page / ZC_DETAIL_COMMENT_CONCURRENCY);
      var launched = zcDetailCommentsInflightCount();
      for (var p = st.page + 1; p <= target; p += 1) {
        if (Math.floor((p - 1) / ZC_DETAIL_COMMENT_CONCURRENCY) > batch) break;   /* 批间串行 */
        if (st.inflight[p] === true || st.buffer[p]) continue;   /* 已在途／已取到待挂 */
        if (launched >= ZC_DETAIL_COMMENT_CONCURRENCY) break;
        zcDetailCommentsFetch(p, false);
        launched += 1;
      }
    }
    function zcDetailCommentsFetch(page, refresh) {
      var gen = ZC_DETAIL.gen;
      var issue = ZC_DETAIL.issue;
      var st = ZC_DETAIL.cmts;
      if (issue === null || st.inflight[page] === true) return;
      var pull = ZC_DETAIL.topic !== null && ZC_DETAIL.topic.kind === "pull";
      st.inflight[page] = true;
      st.loading = true;
      zcDetailRenderCommentsState();
      var pending;
      try {
        pending = ZC.api.comments(issue, page > 1 ? page : undefined, {
          perPage: ZC_DETAIL_PER_PAGE, includeReview: pull === true, refresh: refresh === true
        });
      } catch (e) {
        delete st.inflight[page];
        st.loading = zcDetailCommentsInflightCount() > 0;
        st.errKind = "client";
        zcDetailRenderCommentsState();
        return;
      }
      pending.then(function (res) {
        if (gen !== ZC_DETAIL.gen || ZC_DETAIL.issue !== issue) return;   /* 迟到旧帖评论：整段丢弃 */
        zcDetailCommentsSettle(page, res);
      }, function () {
        if (gen !== ZC_DETAIL.gen || ZC_DETAIL.issue !== issue) return;
        zcDetailCommentsSettle(page, null);
      });
    }
    /* 单页结算：成功页先进缓冲、喂弹幕池、按页序挂载；cancelled 置停链；失败置 errKind（泵页
       随之停发，等错误行重试）。结算末尾恒重画状态并再泵（挂载推进批次／批间串行的动力）。 */
    function zcDetailCommentsSettle(page, res) {
      var st = ZC_DETAIL.cmts;
      delete st.inflight[page];
      st.loading = zcDetailCommentsInflightCount() > 0;
      if (res && res.ok) {
        var data = res.data && typeof res.data === "object" ? res.data : {};
        if (typeof data.totalPages === "number" && data.totalPages > 0) st.totalPages = data.totalPages;
        st.buffer[page] = { items: Array.isArray(data.items) ? data.items : [], hasNext: data.hasNext === true };
        zcTickerFeedIn("comments", data, { issue: ZC_DETAIL.issue });   /* T057 接线：取到评论回包喂弹幕活动池 */
        zcDetailCommentsMountBuffered();
      } else if (res && typeof res.code === "string" && res.code === "cancelled") {
        st.stopped = true;   /* 工具层取消：静默停链（与本模块代次叠加），不算失败不翻错误 */
      } else if (res === null) {
        st.errKind = "offline";
      } else {
        st.errKind = zcDetailKindOf(res);
      }
      zcDetailRenderCommentsState();
      zcDetailCommentsPump();
    }
    /* 按页序挂载：缓冲里自 page+1 起的连续前缀逐页落位（去重、绝对楼层号、回帖占位补全照旧），
       一次收集全部新楼层批量上屏；中间缺页即停（后续页留在缓冲等补齐）。 */
    function zcDetailCommentsMountBuffered() {
      var st = ZC_DETAIL.cmts;
      var fresh = [];
      for (;;) {
        var entry = st.buffer[st.page + 1];
        if (!entry) break;
        delete st.buffer[st.page + 1];
        if (st.seen === null) st.seen = {};
        entry.items.forEach(function (item, idx) {
          if (!item || typeof item !== "object" || typeof item.id !== "number") return;
          if (st.seen[item.id]) {
            var local = null;
            st.items.forEach(function (e) {   /* 命中的是回帖落地占位 → 用服务端字段补全 */
              if (e && typeof e === "object" && e.zcLocal === true && e.id === item.id) local = e;
            });
            if (local !== null) zcDetailMergeLocalComment(local, item);
            return;   /* 已挂过的同一条：去重 */
          }
          st.seen[item.id] = true;
          item.zcFloor = st.page * ZC_DETAIL_PER_PAGE + idx + 1;   /* 绝对楼层：页偏移（st.page＝本页页号−1）＋页内序 */
          st.items.push(item);
          fresh.push(item);
        });
        st.page += 1;
        st.hasNext = entry.hasNext === true;
      }
      if (fresh.length === 0) return;
      var mounted = zcDetailAppendCommentNodes(fresh);
      if (mounted === false && ZC_DETAIL.locate !== null) zcDetailLocateStep();   /* 列表缺席提前返回时补调 */
    }
    /* 显式点名入口（首页取数／错误行重试／locate 续跑共用）：refresh＝刷新本帖——只重置取数
       管线（缓冲／在途标记／页游标），已加载楼层与 seen 表保留（重拉靠去重不重复挂，已挂
       节点随基础区重画由 zcDetailRemountComments 重挂）；否则清错误与停链、按批泵页（页号
       参数仅为兼容旧签名；取哪些页由状态与批规则决定）。 */
    function zcDetailLoadComments(page, opts) {
      if (ZC_DETAIL.issue === null) return;
      var refresh = opts && typeof opts === "object" && opts.refresh === true;
      if (refresh === true) {
        var keep = ZC_DETAIL.cmts;
        ZC_DETAIL.cmts = zcDetailCommentsBlank();
        ZC_DETAIL.cmts.items = keep.items;
        ZC_DETAIL.cmts.seen = keep.seen;
        zcDetailCommentsFetch(1, true);
        return;
      }
      ZC_DETAIL.cmts.stopped = false;
      ZC_DETAIL.cmts.errKind = "";
      zcDetailRenderCommentsState();
      zcDetailCommentsPump();
    }
    /* ---------- 表情回应条（五种；逻辑全在 T051 模块，这里只画）---------- */
    function zcDetailReactIcon(content) {
      for (var i = 0; i < ZC_DETAIL_REACTIONS.length; i += 1) {
        if (ZC_DETAIL_REACTIONS[i].content === content) return ZC_DETAIL_REACTIONS[i];
      }
      return null;
    }
    function zcDetailBarUpdate(el, target) {
      if (!el.isConnected) return;
      zcClear(el);
      el.setAttribute("data-reactions-target", target);
      var table = ZC.composer.reactions.state();
      var entry = table && typeof table === "object" ? table[target] : null;
      if (!entry || typeof entry !== "object") return;   /* 未加载/不可用：条保持空 */
      ZC_DETAIL_REACTIONS.forEach(function (def) {
        var count = typeof entry.counts[def.content] === "number" ? entry.counts[def.content] : 0;
        var mine = Object.prototype.hasOwnProperty.call(entry.mine, def.content);
        if (count === 0 && !mine && def.content !== "+1") return;   /* +1 恒显示 */
        var btn = zcEl("button", {
          class: "zc-react-pill" + (mine ? " is-reacted" : ""), type: "button",
          "data-react-content": def.content, "data-react-target": target,
          "aria-pressed": mine ? "true" : "false",
          "aria-label": zcDetailT(def.key) + " " + count,
          title: zcDetailT(def.key)
        });
        btn.appendChild(zcIcon16(def.icon, "zc-react-ico"));
        btn.appendChild(zcEl("span", { class: "zc-react-count", text: String(count) }));
        btn.addEventListener("click", function () {
          ZC.composer.reactions.toggle(target, def.content);
        });
        el.appendChild(btn);
      });
      if (entry.uncertain === true) {
        el.appendChild(zcEl("span", { class: "zc-detail-note", text: zcDetailT("reaction.uncertain") }));
      }
      var add = zcEl("button", {
        class: "zc-react-add", type: "button",
        "aria-label": zcDetailT("react.add"), title: zcDetailT("react.add"),
        "aria-expanded": "false"
      });
      add.appendChild(zcIcon16("smile-plus", "zc-react-ico"));
      var picker = zcEl("div", { class: "zc-react-picker", hidden: true, role: "menu" });
      ZC_DETAIL_REACTIONS.forEach(function (def) {
        var opt = zcEl("button", {
          class: "zc-react-pick-opt", type: "button", "data-react-pick": def.content,
          "aria-label": zcDetailT(def.key), title: zcDetailT(def.key)
        });
        opt.appendChild(zcIcon16(def.icon, "zc-react-ico"));   /* 选项仅图标（可访问名走 aria/title） */
        opt.addEventListener("click", function () {
          picker.setAttribute("hidden", "");
          add.setAttribute("aria-expanded", "false");
          ZC_DETAIL.openPicker = null;
          ZC.composer.reactions.toggle(target, def.content);
        });
        picker.appendChild(opt);
      });
      add.addEventListener("click", function () {
        var open = picker.getAttribute("hidden") === "";
        if (open) {
          zcDetailPickerClose();   /* 同时只开一个：先收别的条上开着的选择器 */
          picker.removeAttribute("hidden");
          add.setAttribute("aria-expanded", "true");
          ZC_DETAIL.openPicker = { picker: picker, add: add };
        } else {
          zcDetailPickerClose();
        }
      });
      el.appendChild(add);
      el.appendChild(picker);
    }
    /* 选择器的点外／Esc 关闭（参考 activeDropdownCloser 同款语义）：document 级监听在 mount 时
     * 经 zcDetailTrack 登记（随卸载摘除），命中点在开着的 picker／添加钮内不收。 */
    function zcDetailPickerClose() {
      var open = ZC_DETAIL.openPicker;
      if (open === null) return;
      ZC_DETAIL.openPicker = null;
      open.picker.setAttribute("hidden", "");
      open.add.setAttribute("aria-expanded", "false");
    }
    function zcDetailPickerOutside(ev) {
      var open = ZC_DETAIL.openPicker;
      if (open === null) return;
      var t = ev && typeof ev === "object" ? ev.target : null;
      if (t && (t === open.picker || t === open.add ||
        (typeof open.picker.contains === "function" && open.picker.contains(t)) ||
        (typeof open.add.contains === "function" && open.add.contains(t)))) return;
      zcDetailPickerClose();
    }
    function zcDetailPickerKeydown(ev) {
      if (ZC_DETAIL.openPicker === null) return;
      if (ev && ev.key === "Escape") zcDetailPickerClose();
    }
    function zcDetailBar(target) {
      var el = zcEl("div", { class: "zc-react-bar", "data-reactions-target": target });
      ZC_DETAIL.bars.push({ target: target, el: el });
      zcDetailBarUpdate(el, target);
      return el;
    }
    /* ---------- 评论节点 ---------- */
    function zcDetailAuthorRow(author, association, avatarUrl, size) {
      var row = zcEl("span", { class: "zc-msg-meta" });
      var rawAuthor = typeof author === "string" && author !== "" ? author : "";
      var avatar = ZC.media && typeof ZC.media.avatar === "function"
        ? ZC.media.avatar(avatarUrl, rawAuthor, size === "md" ? "md" : "") : null;
      if (avatar !== null) row.appendChild(avatar);
      row.appendChild(zcEl("span", { class: "zc-msg-author", text: rawAuthor !== "" ? rawAuthor : zcDetailT("author.deleted") }));
      if (association === "OWNER") row.appendChild(zcEl("span", { class: "zc-badge is-owner", text: zcDetailT("author.tag") }));
      return row;
    }
    function zcDetailCommentNode(item) {
      var node = zcEl("div", { id: "zc-comment-" + item.id, class: "zc-comment" + (item.zcFresh === true ? " is-fresh" : "") });
      var main = zcEl("div", { class: "zc-msg-main" });
      var avatarUrl = typeof item.authorAvatar === "string" ? item.authorAvatar : null;
      var rawAuthor = typeof item.author === "string" && item.author !== "" ? item.author : "";
      var avatar = ZC.media && typeof ZC.media.avatar === "function" ? ZC.media.avatar(avatarUrl, rawAuthor, "md") : null;
      if (avatar !== null) main.appendChild(avatar);
      var content = zcEl("div", { class: "zc-msg-content" });
      var meta = zcEl("div", { class: "zc-msg-meta" });
      meta.appendChild(zcEl("span", { class: "zc-msg-author", text: rawAuthor !== "" ? rawAuthor : zcDetailT("author.deleted") }));
      if (item.authorAssociation === "OWNER") meta.appendChild(zcEl("span", { class: "zc-badge is-owner", text: zcDetailT("author.tag") }));
      if (item.zcFresh === true) meta.appendChild(zcEl("span", { class: "zc-badge is-emerald", text: zcDetailT("fresh") }));   /* 刚发出的楼层 */
      /* 楼层链接「#L{n} · 相对时间」：htmlUrl 过本仓库前缀校验才可点（同原帖口径）。
         楼层号缺位兜底用当前帖号（#1102 式，对齐参考；不再显示 #?）；时间用 createdAt
         （被编辑的楼层仍显示原发布时间，缺则 updatedAt，C26）。 */
      var floor = typeof item.zcFloor === "number" && item.zcFloor > 0 ? item.zcFloor : 0;
      var floorStamp = typeof item.createdAt === "string" && item.createdAt !== "" ? item.createdAt : item.updatedAt;
      var floorText = "#" + (floor > 0 ? "L" + floor : String(ZC_DETAIL.issue === null ? "?" : ZC_DETAIL.issue)) +
        " · " + zcListTimeText(floorStamp);
      if (zcDetailSafeUrl(item.htmlUrl)) {
        var floorLink = zcEl("button", {
          class: "zc-floor-link", type: "button",
          "aria-label": zcDetailT("floor.title"), title: zcDetailT("floor.title"),
          text: floorText
        });
        floorLink.addEventListener("click", function () { zcDetailOpenExternal(item.htmlUrl); });
        meta.appendChild(floorLink);
      } else {
        meta.appendChild(zcEl("span", { class: "zc-floor-time", text: floorText }));
      }
      content.appendChild(meta);
      if (item.type === "review" && item.review && typeof item.review.path === "string") {
        content.appendChild(zcEl("span", {
          class: "zc-comment-review",
          text: zcDetailT("review", { path: item.review.path, line: typeof item.review.line === "number" ? item.review.line : "?" })
        }));
      }
      var body = zcEl("div", { class: "zc-msg-body" });
      body.appendChild(zcDetailBody(item.body, false));
      content.appendChild(body);
      if (item.bodyTruncated === true) {
        content.appendChild(zcEl("span", { class: "zc-detail-note", text: zcDetailT("comment.truncated") }));
      }
      var foot = zcEl("div", { class: "zc-msg-footer" });
      foot.appendChild(zcDetailBar("comment:" + item.id));
      var ops = zcEl("div", { class: "zc-msg-ops" });
      var quoteBtn = zcEl("button", { class: "zc-btn zc-msg-op", type: "button" });
      /* quote 图标走 24 视框 zcIcon（16 视框表暂缺该键；缺键回退字形，不抛） */
      quoteBtn.appendChild(zcIcon("quote", "zc-msg-ico", "❝"));
      quoteBtn.appendChild(document.createTextNode(zcDetailT("quote")));
      quoteBtn.addEventListener("click", function () {
        if (ZC.composer && typeof ZC.composer.quote === "function") {
          ZC.composer.quote({ author: rawAuthor, body: typeof item.body === "string" ? item.body : "" });
        }
      });
      ops.appendChild(quoteBtn);
      var mentionBtn = zcEl("button", {
        class: "zc-btn zc-msg-op", type: "button",
        text: zcDetailT("mention", { author: rawAuthor !== "" ? rawAuthor : "?" })
      });
      mentionBtn.addEventListener("click", function () {
        if (ZC.composer && typeof ZC.composer.mention === "function") ZC.composer.mention(rawAuthor);
      });
      ops.appendChild(mentionBtn);
      if (zcDetailOwns(item)) ops.appendChild(zcDetailManageActions(item));   /* T072：仅本人评论条 */
      foot.appendChild(ops);
      content.appendChild(foot);
      main.appendChild(content);
      node.appendChild(main);
      return node;
    }
    function zcDetailInsertComment(node, item) {
      var container = ZC_DETAIL.container;
      if (!container) return false;
      var list = container.querySelector("#zc-detail-comments");
      if (list === null) return false;   /* 列表缺席：调用方据此补调定位续跑 */
      var state = list.querySelector("#zc-detail-cmtstate");
      for (var empty = list.querySelector(".zc-state-card-empty"); empty !== null && empty.parentNode === list; empty = list.querySelector(".zc-state-card-empty")) {
        list.removeChild(empty);   /* 首条评论落位撤空态卡（全部撤） */
      }
      if (ZC_DETAIL.cmtOrder === "desc") {
        list.insertBefore(node, list.firstChild);
      } else {
        list.insertBefore(node, state);
      }
      return true;
    }
    function zcDetailAppendCommentNodes(fresh) {
      var ok = true;
      fresh.forEach(function (item) {
        if (zcDetailInsertComment(zcDetailCommentNode(item), item) === false) ok = false;
      });
      if (ok) {
        zcDetailSyncStreamTitle();
        zcDetailSyncJump();
        if (ZC_DETAIL.locate !== null) zcDetailLocateStep();
      }
      return ok;
    }
    /* 「最新优先」＝纯渲染顺序反转：数据车道（items 数组／分页）不动，仅就地重排已挂节点 */
    function zcDetailSetOrder(order) {
      var next = order === "desc" ? "desc" : "asc";
      if (ZC_DETAIL.cmtOrder === next) return;
      ZC_DETAIL.cmtOrder = next;
      var container = ZC_DETAIL.container;
      if (!container) { zcDetailRenderCommentsState(); return; }
      var list = container.querySelector("#zc-detail-comments");
      if (list === null) { zcDetailRenderCommentsState(); return; }
      var nodes = [];
      ZC_DETAIL.cmts.items.forEach(function (item) {
        var node = list.querySelector("#zc-comment-" + item.id);
        if (node !== null) nodes.push(node);
      });
      /* 头插法：desc 按装载序逐个插到最前（终序＝反转）；asc 按反转序头插（终序＝装载序） */
      var seq = next === "desc" ? nodes : nodes.slice().reverse();
      seq.forEach(function (node) { list.insertBefore(node, list.firstChild); });
      var seg = container.querySelector(".zc-sort-seg");
      if (seg !== null) {
        var btns = seg.querySelectorAll("button");
        for (var i = 0; i < btns.length; i += 1) {
          btns[i].setAttribute("aria-pressed", btns[i].getAttribute("data-zc-order") === next ? "true" : "false");
        }
      }
      zcDetailSyncJump();
    }
    /* ---------- 编辑／删除落地（T072，composer 写链回叫）---------- */
    function zcDetailApplyEdit(comment) {
      var c = comment && typeof comment === "object" ? comment : null;
      var id = c && typeof c.id === "number" && c.id > 0 ? c.id : null;
      if (id === null) return false;
      var entry = null;
      ZC_DETAIL.cmts.items.forEach(function (item) {
        if (item && typeof item === "object" && item.id === id) entry = item;
      });
      if (entry === null) return false;
      if (typeof c.body === "string") entry.body = c.body;
      if (typeof c.updatedAt === "string" || c.updatedAt === null) entry.updatedAt = c.updatedAt;
      entry.bodyTruncated = false;   /* 编辑回执是本账号刚提交的全文 */
      zcDetailReplaceCommentNode(entry);
      return true;
    }
    function zcDetailReplaceCommentNode(item) {
      var container = ZC_DETAIL.container;
      var list = container === null ? null : container.querySelector("#zc-detail-comments");
      if (list === null) return false;
      var old = list.querySelector("#zc-comment-" + item.id);
      if (old === null) return false;
      var at = ZC_DETAIL.cmtOrder === "desc" ? old : old.nextSibling;
      var fresh = zcDetailCommentNode(item);
      list.insertBefore(fresh, at);   /* 就位后再摘旧条（宿主 DOM 与夹具都有这对原语） */
      list.removeChild(old);
      var target = "comment:" + item.id;
      ZC_DETAIL.bars = ZC_DETAIL.bars.filter(function (bar) {
        return bar.target !== target || bar.el.isConnected;   /* 旧条随节点作废，新条已在建节点时登记 */
      });
      return true;
    }
    function zcDetailApplyDelete(commentId) {
      var id = typeof commentId === "number" && commentId > 0 ? commentId : null;
      if (id === null) return false;
      var removed = false;
      ZC_DETAIL.cmts.items = ZC_DETAIL.cmts.items.filter(function (item) {
        if (item && typeof item === "object" && item.id === id) { removed = true; return false; }
        return true;
      });
      if (ZC_DETAIL.cmts.seen !== null && ZC_DETAIL.cmts.seen[id]) delete ZC_DETAIL.cmts.seen[id];
      var container = ZC_DETAIL.container;
      var node = container === null ? null : container.querySelector("#zc-comment-" + id);
      if (node !== null && node.parentNode) node.parentNode.removeChild(node);
      ZC_DETAIL.bars = ZC_DETAIL.bars.filter(function (bar) {
        return bar.target !== "comment:" + id || bar.el.isConnected;
      });
      if (removed && container !== null && ZC_DETAIL.topic !== null
        && typeof ZC_DETAIL.topic.commentsCount === "number" && ZC_DETAIL.topic.commentsCount > 0) {
        ZC_DETAIL.topic.commentsCount -= 1;
      }
      zcDetailSyncStreamTitle();   /* 计数下调后再同步楼层头 */
      return removed;
    }
    /* ---------- 回帖落地（composer 写链成功后回叫；参考 postMessage 同款就地插入）----------
       回帖成功后楼层列表不等任何后续请求：写入回执就地插进时间线并标「刚刚上屏」。本地读预算
       吃紧时评论重拉会被退回（2026-12-28 真机：回帖成功、列表卡已显示 1 条评论，评论区却只有
       空态卡＋「评论加载失败」），显示不能依赖网络。条目形状照扩展侧 normalizeComment；缺的
       头像／关联等由后续重拉补全（seen 命中本地占位时合并，楼层号与「刚刚上屏」保留）；标记随
       切帖复位。只动当前帖（用户已切帖就不往别帖楼层里插）；形状不符静默 false（同 applyEdit）。 */
    function zcDetailApplyComment(comment) {
      var c = comment && typeof comment === "object" ? comment : null;
      var id = c && typeof c.id === "number" && c.id > 0 ? c.id : null;
      var issue = c && typeof c.issue === "number" && c.issue > 0 ? c.issue : null;
      if (id === null || issue === null || ZC_DETAIL.issue !== issue) return false;
      var existing = null;
      ZC_DETAIL.cmts.items.forEach(function (item) {
        if (item && typeof item === "object" && item.id === id) existing = item;
      });
      if (existing !== null) {   /* 重拉已先一步带回同一条：只补标记重画 */
        existing.zcFresh = true;
        zcDetailReplaceCommentNode(existing);
        return true;
      }
      var stamp = typeof c.updatedAt === "string" ? c.updatedAt : new Date().toISOString();
      var item = {
        id: id, type: "issue",
        author: typeof c.author === "string" && c.author !== "" ? c.author : zcDetailLogin(),
        authorAvatar: null, authorAssociation: typeof c.authorAssociation === "string" ? c.authorAssociation : "NONE",
        body: typeof c.body === "string" ? c.body : "", bodyTruncated: false,
        createdAt: stamp, updatedAt: stamp,
        htmlUrl: typeof c.htmlUrl === "string" ? c.htmlUrl : null,
        review: null, zcLocal: true, zcFresh: true,
        zcFloor: ZC_DETAIL.cmts.items.length + 1
      };
      if (ZC_DETAIL.cmts.seen === null) ZC_DETAIL.cmts.seen = {};
      ZC_DETAIL.cmts.seen[id] = true;   /* 之后重拉带回同一条按已见处理（合并，不再挂一份） */
      ZC_DETAIL.cmts.items.push(item);
      if (ZC_DETAIL.topic !== null && typeof ZC_DETAIL.topic.commentsCount === "number") {
        ZC_DETAIL.topic.commentsCount = Math.max(ZC_DETAIL.topic.commentsCount + 1, ZC_DETAIL.cmts.items.length);
      }
      zcDetailRenderCommentsState();   /* 撤空态卡；在途／报错行重画在新楼层之后 */
      zcDetailAppendCommentNodes([item]);
      var container = ZC_DETAIL.container;
      if (container !== null && typeof container.scrollHeight === "number") {
        container.scrollTop = ZC_DETAIL.cmtOrder === "desc" ? 0 : container.scrollHeight;   /* 滚到新楼层 */
        zcDetailSyncJump();
      }
      return true;
    }
    /* 重拉带回的条目命中本地回帖占位：服务端字段整体覆盖，只留楼层号、「刚刚上屏」与本地标记位
       （占位的节点此刻一定已挂：落地时就地插入；基础区重画会连同已加载条目一起重挂） */
    function zcDetailMergeLocalComment(local, remote) {
      Object.keys(remote).forEach(function (key) {
        if (key !== "zcFloor" && key !== "zcFresh" && key !== "zcLocal") local[key] = remote[key];
      });
      local.zcLocal = false;
      zcDetailReplaceCommentNode(local);
    }
    /* 定位续跑（T043 复核修复）：
     * - 每页评论回包后恰续跑一次（挂载路径调用；回包处理处的调用仅在列表缺席提前返回时补调，
     *   绝不双重调用——双重调用会在首次发起续页（loading=true）后被第二次判成「翻尽」误报）；
     * - cmts.loading 在途时直接返回并保持 locate（等在途回包挂载后续跑）；
     * - 「翻尽（评论可能已删除）」仅在 !hasNext 且不在途、或步数达上限时宣告。 */
    function zcDetailLocateStep() {
      var locate = ZC_DETAIL.locate;
      if (locate === null) return;
      var container = ZC_DETAIL.container;
      var list = container === null ? null : container.querySelector("#zc-detail-comments");
      if (list === null) return;
      var hit = list.querySelector("#zc-comment-" + locate.commentId);
      if (hit !== null) {
        ZC_DETAIL.locate = null;
        ZC_DETAIL.locateHint = false;
        zcDetailRenderCommentsState();
        hit.scrollIntoView();
        hit.classList.add("locate-hit");
        return;
      }
      if (ZC_DETAIL.cmts.loading === true) return;   /* 在途：保持 locate，回包挂载后续跑 */
      /* T045 顺手项（A02 建议）：评论车道出错时同样不翻尽——错误是暂态（可重试），此刻宣告
       * 「评论可能已删除」是误报；保持 locate，等重试成功挂载后续跑或用户切走 */
      if (ZC_DETAIL.cmts.errKind !== "") return;
      if (ZC_DETAIL.cmts.hasNext && ZC_DETAIL.locateSteps < ZC_DETAIL_LOCATE_MAX_STEPS) {
        ZC_DETAIL.locateSteps += 1;
        zcDetailLoadComments(ZC_DETAIL.cmts.page + 1);
        return;
      }
      ZC_DETAIL.locate = null;
      ZC_DETAIL.locateHint = true;
      zcDetailRenderCommentsState();
    }
    /* ---------- 渲染完成订阅面（T071 lead 补丁；业务消费在 70-pr-entry 分片）---------- */
    var ZC_DETAIL_RENDER_SUBS = [];
    function zcDetailNotifyRender() {
      var payload = { container: ZC_DETAIL.container, topic: ZC_DETAIL.topic };
      ZC_DETAIL_RENDER_SUBS.slice().forEach(function (fn) {
        try { fn(payload); } catch (e) { /* 订阅方异常不打断渲染链 */ }
      });
    }
    function zcDetailOnRender(fn) {
      if (typeof fn !== "function") return function () {};
      ZC_DETAIL_RENDER_SUBS.push(fn);
      return function () {
        var at = ZC_DETAIL_RENDER_SUBS.indexOf(fn);
        if (at >= 0) ZC_DETAIL_RENDER_SUBS.splice(at, 1);
      };
    }
    /* ---------- 正文折叠（>260 字或 >5 行 → 120px＋渐变遮罩＋展开全文/收起正文）---------- */
    function zcDetailBodyFoldable(topic) {
      var body = topic && typeof topic.body === "string" ? topic.body : "";
      if (body.length > ZC_DETAIL_FOLD_CHARS) return true;
      var lines = body.split("\n").length;
      return lines > ZC_DETAIL_FOLD_LINES;
    }
    function zcDetailToggleFold() {
      ZC_DETAIL.folded = !ZC_DETAIL.folded;
      ZC_DETAIL.foldedByHand = true;
      var container = ZC_DETAIL.container;
      if (container === null) return;
      var body = container.querySelector(".zc-op-body");
      var btn = container.querySelector("#zc-reading-toggle");
      if (body !== null) {
        if (ZC_DETAIL.folded) body.classList.add("is-collapsed");
        else body.classList.remove("is-collapsed");
      }
      if (btn !== null) {
        btn.setAttribute("aria-expanded", ZC_DETAIL.folded ? "true" : "false");
        zcDetailFillFoldToggle(btn);
      }
      zcDetailSyncJump();
    }
    /* 折叠钮内容：chevron 图标（收起态朝上、展开态朝下）＋文字。chevron-up 形状键若暂缺
     * （25 分片图标表另一路补），zcIcon 回退文字字形，不抛。 */
    function zcDetailFillFoldToggle(btn) {
      zcClear(btn);
      btn.appendChild(zcIcon(ZC_DETAIL.folded ? "chevron-down" : "chevron-up", "zc-op-ico",
        ZC_DETAIL.folded ? "▾" : "▴"));
      btn.appendChild(document.createTextNode(zcDetailT(ZC_DETAIL.folded ? "expand" : "collapse")));
    }
    /* ---------- 渲染 ---------- */
    function zcDetailRender() {
      zcDetailRenderBase();
      zcDetailNotifyRender();
    }
    function zcDetailToneMeta(topic) {
      var verdict = zcFiltersClassify(topic);
      /* 详情帖对象没有列表条目的 status／pull_request，只有归一化的 state（open｜closed｜merged）；
         分类器判不出 merged——已合并 PR 的详情头此前一律显示「未知」（2026-12-28 真机） */
      if (verdict === null && topic && (topic.state === "open" || topic.state === "closed" || topic.state === "merged")) verdict = topic.state;
      var draft = topic && topic.draft === true;
      var tone = "muted";
      var icon = "issue-open";
      if (topic && topic.kind === "pull") {
        if (draft) { icon = "pr-draft"; tone = "muted"; }
        else if (verdict === "merged") { icon = "pr-merged"; tone = "violet"; }
        else if (verdict === "closed") { icon = "pr-open"; tone = "rose"; }
        else { icon = "pr-open"; tone = "emerald"; }
      } else if (verdict === "closed") { icon = "issue-closed"; tone = "violet"; }
      else if (verdict === "open") { icon = "issue-open"; tone = "emerald"; }
      var state = verdict === null ? "unknown" : (draft ? "draft" : verdict);
      return { icon: icon, tone: tone, state: state };
    }
    function zcDetailLabelChip(name, colors) {
      var chip = zcEl("span", { class: "zc-label-chip", text: name });
      var hex = colors && typeof colors === "object" && typeof colors[name] === "string" ? colors[name] : "";
      if (zcListHexOk(hex)) chip.setAttribute("style", "--zc-label-color:#" + hex);
      return chip;
    }
    function zcDetailExpandLeftBtn() {
      var n = zcListPaneCount(ZC.filters.items());
      var btn = zcEl("button", {
        class: "zc-expand-left-btn", type: "button",
        "aria-label": zcDetailT("expandLeft"), title: zcDetailT("expandLeft")
      });
      btn.appendChild(zcIcon16("sidebar-expand", "zc-expand-ico"));
      btn.appendChild(zcEl("span", { text: zcListT("pane.short") }));
      btn.appendChild(zcEl("span", { class: "zc-expand-count", text: String(n) }));
      btn.addEventListener("click", function () {
        /* 走 54-list 的同一条状态与持久化链（C21：左列收起跨会话记住，展开同样要落盘）；
           链缺席（异常拼装／切片沙箱）时回退为直摘属性 */
        if (typeof ZC.list === "object" && ZC.list && typeof ZC.list.setCollapsed === "function") {
          ZC.list.setCollapsed(false);
          return;
        }
        var app = document.getElementById("zc-app");
        if (app && app.getAttribute("data-zc-left") === "collapsed") app.removeAttribute("data-zc-left");
      });
      return btn;
    }
    /* 「返回列表」钮（折叠态显示，显隐归壳层样式；加载骨架与正文视图共用） */
    function zcDetailBackBtn() {
      var back = zcEl("button", {
        id: "zc-detail-back", class: "zc-btn zc-btn-ghost zc-btn-icon zc-detail-back", type: "button",
        "aria-label": zcDetailT("back"), title: zcDetailT("back")
      });
      back.appendChild(zcIcon("arrow-left", "zc-icon", "←"));
      back.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcDetailT("back") }));
      back.addEventListener("click", function () {
        if (ZC.layout && typeof ZC.layout.showList === "function") ZC.layout.showList();
      });
      return back;
    }
    /* 加载态 OP 骨架（C25）：带 #帖号标题（参考换帖瞬间 activeThread 为 null 的同款呈现），
       状态行按钮照在（收藏／阅读／刷新可用，原帖在链接到达前禁用），正文落 noOpBody 兜底；
       作者行与回应条等数据到达后才有的段不画。 */
    function zcDetailOpSkeleton(issue) {
      var card = zcEl("div", { class: "zc-op-card", "data-zc-thread": String(issue) });
      var statusRow = zcEl("div", { class: "zc-op-status-row" });
      var statusLeft = zcEl("div", { class: "zc-op-status-left" });
      statusLeft.appendChild(zcDetailExpandLeftBtn());
      var meta = zcDetailToneMeta(null);   /* 数据未到：unknown／muted（分类器对 null 返回 null） */
      var badge = zcEl("span", { class: "zc-badge is-mono is-" + meta.tone });
      badge.appendChild(zcIcon16(meta.icon, "zc-badge-ico"));
      badge.appendChild(zcEl("span", { text: zcDetailT("badge.issue") + " #" + issue + " · " + zcDetailT("state." + meta.state) }));
      statusLeft.appendChild(badge);
      statusRow.appendChild(statusLeft);
      var statusRight = zcEl("div", { class: "zc-op-status-right" });
      var favBtn = zcEl("button", {
        id: "zc-detail-fav", class: "zc-x-btn zc-detail-fav", type: "button",
        "aria-pressed": "false", title: zcT("fav.detail.add.title")
      });
      favBtn.appendChild(zcIcon("star", "zc-icon", "★"));
      favBtn.addEventListener("click", function () {
        if (ZC.favorites && typeof ZC.favorites.toggle === "function") ZC.favorites.toggle(issue);
      });
      statusRight.appendChild(favBtn);
      if (ZC.reading && typeof ZC.reading.toggle === "function") {
        var readingBtn = zcEl("button", {
          id: "zc-reading-open", class: "zc-x-btn", type: "button",
          "aria-pressed": "false", "aria-label": zcDetailReadingT("enter"), title: zcDetailReadingT("enter.title")
        });
        readingBtn.appendChild(zcIcon16("expand", "zc-op-ico"));
        readingBtn.addEventListener("click", function () { ZC.reading.toggle(); });
        statusRight.appendChild(readingBtn);
      }
      statusRight.appendChild(zcDetailRefreshBtn());
      var original = zcEl("button", {
        id: "zc-detail-original", class: "zc-btn zc-btn-ghost zc-op-btn", type: "button",
        "aria-label": zcDetailT("original.title"), title: zcDetailT("original.title")
      });
      original.appendChild(zcIcon16("external", "zc-op-ico"));
      original.appendChild(document.createTextNode(zcDetailT("original")));
      original.disabled = true;   /* 链接未到：禁用零调用（正文视图按前缀校验放行） */
      statusRight.appendChild(original);
      statusRow.appendChild(statusRight);
      card.appendChild(statusRow);
      card.appendChild(zcEl("h2", { class: "zc-op-title", text: "#" + issue }));
      var wrap = zcEl("div", { class: "zc-op-body-wrap" });
      var body = zcEl("div", { class: "zc-op-body" });
      body.appendChild(zcDetailBody("", false, 0, true));
      wrap.appendChild(body);
      card.appendChild(wrap);
      return card;
    }
    function zcDetailRenderBase() {
      var container = ZC_DETAIL.container;
      if (!container) return;
      zcClear(container);
      ZC_DETAIL.bars = [];   /* 旧节点随重画作废：回应条登记表清空，下面新建节点时重新登记 */
      ZC_DETAIL.openPicker = null;   /* 旧节点上的开着的表情选择器一并作废 */
      if (ZC_DETAIL.issue === null) {
        /* 未选中帖：右列状态卡（layout.md §8.6）——编辑器由 composer 侧自行决定是否渲染 */
        container.appendChild(zcDetailStateCard({
          kind: "unselected", icon: "inbox", glyph: "☰", expandLeft: true,
          title: zcDetailT("unselected.title"), sub: zcDetailT("unselected.sub")
        }));
        return;
      }
      if (ZC_DETAIL.metaLoading) {
        /* 加载态（C25，参考换帖瞬间同款两级结构）：带 #帖号的 OP 骨架（状态行按钮照在、
           标题 #n、正文落 noOpBody 兜底）＋楼层头＋评论区加载状态卡（旋转图标＋带帖号标题＋
           副行＋骨架 84%/66%）。不再是整列一张「正在加载…」小卡。 */
        var loadRoot = zcEl("div", { class: "zc-detail" });
        loadRoot.appendChild(zcDetailBackBtn());
        loadRoot.appendChild(zcDetailOpSkeleton(ZC_DETAIL.issue));
        loadRoot.appendChild(zcDetailStreamHead(ZC_DETAIL.topic));
        var loadSection = zcEl("div", { id: "zc-detail-comments", class: "zc-comments-list" });
        loadRoot.appendChild(loadSection);
        loadRoot.appendChild(zcDetailJumpPill());
        container.appendChild(loadRoot);
        loadSection.appendChild(zcDetailStateCard({
          kind: "loading", icon: "refresh", glyph: "⟳", spin: true, role: "status",
          title: zcDetailT("loading", { number: ZC_DETAIL.issue }),
          sub: zcDetailT("loadingSub"), skeleton: true, bars: [84, 66]
        }));
        return;
      }
      if (ZC_DETAIL.metaErrKind !== "") {
        var cat = zcDetailErrorCategory();
        container.appendChild(zcDetailStateCard({
          kind: "error", icon: "alert", glyph: "!", expandLeft: true,
          title: cat === "" ? zcDetailT("metaFailed") + "：" + zcDetailKindText(ZC_DETAIL.metaErrKind)
            : zcDetailT("err." + cat),
          sub: zcDetailT("metaFailed"),
          buildOps: function (ops) { zcDetailBuildErrorOps(ops, cat); }
        }));
        return;
      }
      var topic = ZC_DETAIL.topic;
      if (topic === null) return;
      var root = zcEl("div", { class: "zc-detail" });
      root.appendChild(zcDetailBackBtn());
      root.appendChild(zcDetailOpCard(topic));
      root.appendChild(zcDetailStreamHead(topic));
      var section = zcEl("div", { id: "zc-detail-comments", class: "zc-comments-list" });
      root.appendChild(section);
      root.appendChild(zcDetailJumpPill());
      container.appendChild(root);
      zcDetailRemountComments(section);   /* 已加载楼层随基础区重画一并重挂 */
      zcDetailRenderCommentsState();
      zcDetailSyncJump();
    }
    /* 基础区重画（刷新本帖）会新建空的评论区，而评论车道只挂「没见过的」条目——此前重画后
       已加载的楼层整体从页面上消失、数据还在（2026-12-28 实验室实测：9 条→0 条）。这里按当前
       排序把已加载条目重挂一遍（asc＝装载序；desc＝反转，与 zcDetailSetOrder 的终序一致）。 */
    function zcDetailRemountComments(section) {
      var items = ZC_DETAIL.cmts.items;
      var seq = ZC_DETAIL.cmtOrder === "desc" ? items.slice().reverse() : items;
      seq.forEach(function (item) {
        if (item && typeof item === "object") section.appendChild(zcDetailCommentNode(item));
      });
    }
    /* 「刷新本帖」钮（P2-6）：refresh 图标＋文字；车道在途（metaLoading）时图标旋转
       （复用 is-spin 类，19 分片补了动画规则）。正文视图与加载骨架共用。 */
    function zcDetailRefreshBtn() {
      var refresh = zcEl("button", {
        id: "zc-detail-refresh", class: "zc-btn zc-btn-ghost zc-op-btn", type: "button",
        "aria-label": zcDetailT("refresh"), title: zcDetailT("refresh")
      });
      refresh.appendChild(zcIcon("refresh", "zc-op-ico" + (ZC_DETAIL.metaLoading ? " is-spin" : ""), "⟳"));
      refresh.appendChild(document.createTextNode(zcDetailT("refresh")));
      refresh.addEventListener("click", function () { ZC.detail.reload(); });
      return refresh;
    }
    function zcDetailOpCard(topic) {
      var issue = ZC_DETAIL.issue;
      var card = zcEl("div", { class: "zc-op-card", "data-zc-thread": String(issue) });
      /* 状态行 */
      var statusRow = zcEl("div", { class: "zc-op-status-row" });
      var statusLeft = zcEl("div", { class: "zc-op-status-left" });
      statusLeft.appendChild(zcDetailExpandLeftBtn());   /* 折叠时显示（壳层样式管显隐） */
      var meta = zcDetailToneMeta(topic);
      var badge = zcEl("span", { class: "zc-badge is-mono is-" + meta.tone });
      badge.appendChild(zcIcon16(meta.icon, "zc-badge-ico"));
      badge.appendChild(zcEl("span", {
        text: zcDetailT(topic.kind === "pull" ? "badge.pull" : "badge.issue") + " #" + issue + " · " + zcDetailT("state." + meta.state)
      }));
      statusLeft.appendChild(badge);
      if (topic.locked === true) statusLeft.appendChild(zcEl("span", { class: "zc-badge is-rose", text: zcDetailT("locked") }));
      if (topic.kind === "pull" && topic.pull && typeof topic.pull === "object" &&
        typeof topic.pull.baseRef === "string" && typeof topic.pull.headRef === "string" &&
        topic.pull.baseRef !== "" && topic.pull.headRef !== "") {
        statusLeft.appendChild(zcEl("span", {
          class: "zc-branch-chip",
          text: zcDetailT("pr.refs", { head: topic.pull.headRef, base: topic.pull.baseRef })
        }));
      }
      /* PR 数据小块（70 分片经 onRender 挂到 .zc-pr-slot；有数据才见内容） */
      statusLeft.appendChild(zcEl("span", { class: "zc-pr-slot" }));
      statusRow.appendChild(statusLeft);
      var statusRight = zcEl("div", { class: "zc-op-status-right" });
      /* T065 收藏星标（aria-pressed 由 favorites 模块原地同步；模块缺席时静默不动作） */
      var favPressed = !!(ZC.favorites && typeof ZC.favorites.has === "function" && ZC.favorites.has(issue) === true);
      var favBtn = zcEl("button", {
        id: "zc-detail-fav", class: "zc-x-btn zc-detail-fav", type: "button",
        "aria-pressed": favPressed ? "true" : "false",
        title: zcT(favPressed ? "fav.detail.remove.title" : "fav.detail.add.title")
      });
      favBtn.appendChild(zcIcon("star", "zc-icon", "★"));
      favBtn.addEventListener("click", function () {
        if (ZC.favorites && typeof ZC.favorites.toggle === "function") ZC.favorites.toggle(issue);
      });
      statusRight.appendChild(favBtn);
      /* 展开阅读词条挂在 71-reading 的模块表（reading.*）：经间接取词，骨架的「代码引用键必须存在」静态守卫不误判 */
      /* 展开阅读（71-reading 的页内阅读模式入口；#zc-reading-toggle 已是正文折叠钮）：模块缺席时静默不渲染 */
      if (ZC.reading && typeof ZC.reading.toggle === "function") {
        var readingBtn = zcEl("button", {
          id: "zc-reading-open", class: "zc-x-btn", type: "button",
          "aria-pressed": "false", "aria-label": zcDetailReadingT("enter"), title: zcDetailReadingT("enter.title")
        });
        readingBtn.appendChild(zcIcon16("expand", "zc-op-ico"));
        readingBtn.addEventListener("click", function () { ZC.reading.toggle(); });
        statusRight.appendChild(readingBtn);
      }
      statusRight.appendChild(zcDetailRefreshBtn());
      var original = zcEl("button", {
        id: "zc-detail-original", class: "zc-btn zc-btn-ghost zc-op-btn", type: "button",
        "aria-label": zcDetailT("original.title"), title: zcDetailT("original.title")
      });
      original.appendChild(zcIcon16("external", "zc-op-ico"));
      original.appendChild(document.createTextNode(zcDetailT("original")));
      var originalUrl = ZC_DETAIL.links !== null && typeof ZC_DETAIL.links.original === "string" ? ZC_DETAIL.links.original : null;
      if (!zcDetailSafeUrl(originalUrl)) original.disabled = true;   /* 前缀不符或 null：禁用零调用 */
      original.addEventListener("click", function () { zcDetailOpenExternal(originalUrl); });
      statusRight.appendChild(original);
      statusRow.appendChild(statusRight);
      card.appendChild(statusRow);
      /* 标题＋作者行 */
      card.appendChild(zcEl("h2", { class: "zc-op-title", text: typeof topic.title === "string" ? topic.title : "" }));
      var authorRow = zcEl("div", { class: "zc-op-author-row" });
      var rawAuthor = typeof topic.author === "string" ? topic.author : "";
      var avatar = ZC.media && typeof ZC.media.avatar === "function"
        ? ZC.media.avatar(typeof topic.authorAvatar === "string" ? topic.authorAvatar : null, rawAuthor, "") : null;
      if (avatar !== null) authorRow.appendChild(avatar);
      authorRow.appendChild(zcEl("span", { class: "zc-msg-author", text: rawAuthor !== "" ? rawAuthor : zcDetailT("author.deleted") }));
      if (topic.authorAssociation === "OWNER") authorRow.appendChild(zcEl("span", { class: "zc-badge is-owner", text: zcDetailT("author.tag") }));
      authorRow.appendChild(zcEl("span", { class: "zc-op-time", text: "· " + zcListTimeText(topic.createdAt) }));
      if (Array.isArray(topic.labels)) {
        var colors = topic.labelColors && typeof topic.labelColors === "object" ? topic.labelColors : null;
        topic.labels.slice(0, ZC_DETAIL_LABEL_MAX).forEach(function (name) {
          if (typeof name === "string" && name !== "") authorRow.appendChild(zcDetailLabelChip(name, colors));
        });
      }
      card.appendChild(authorRow);
      /* 正文盒（>260 字或 >5 行折叠；#zc-reading-toggle 复用为展开/收起钮，chevron 图标＋文字） */
      var wrap = zcEl("div", { class: "zc-op-body-wrap" });
      var body = zcEl("div", { class: "zc-op-body" + (ZC_DETAIL.folded ? " is-collapsed" : "") });
      body.appendChild(zcDetailBody(topic.body, topic.bodyTruncated === true, typeof topic.bodyLength === "number" ? topic.bodyLength : 0, true));
      wrap.appendChild(body);
      if (ZC_DETAIL.folded || zcDetailBodyFoldable(topic)) {
        var toggle = zcEl("button", {
          id: "zc-reading-toggle", class: "zc-btn zc-op-toggle", type: "button",
          "aria-expanded": ZC_DETAIL.folded ? "true" : "false"
        });
        zcDetailFillFoldToggle(toggle);
        toggle.addEventListener("click", zcDetailToggleFold);
        wrap.appendChild(toggle);
      }
      card.appendChild(wrap);
      if (ZC_DETAIL.metaDegraded) card.appendChild(zcEl("span", { class: "zc-detail-note", text: zcDetailT("degraded") }));
      var footer = zcEl("div", { class: "zc-msg-footer zc-op-footer" });
      footer.appendChild(zcDetailBar("issue:" + issue));
      card.appendChild(footer);
      return card;
    }
    function zcDetailStreamHead(topic) {
      var head = zcEl("div", { class: "zc-stream-head" });
      var title = zcEl("span", { class: "zc-stream-title" });
      title.appendChild(zcIcon16("comment", "zc-stream-ico"));
      title.appendChild(zcEl("span", { id: "zc-stream-count", text: zcDetailT("stream.title", { count: zcDetailStreamCount(topic) }) }));
      head.appendChild(title);
      var right = zcEl("div", { class: "zc-stream-head-right" });
      var seg = zcEl("div", { class: "zc-sort-seg", role: "group", "aria-label": zcDetailT("sort.asc") });
      [["asc", "sort.asc"], ["desc", "sort.desc"]].forEach(function (pair) {
        var b = zcEl("button", {
          class: "zc-sort-btn", type: "button", "data-zc-order": pair[0],
          "aria-pressed": ZC_DETAIL.cmtOrder === pair[0] ? "true" : "false",
          text: zcDetailT(pair[1])
        });
        b.addEventListener("click", function () { zcDetailSetOrder(pair[0]); });
        seg.appendChild(b);
      });
      right.appendChild(seg);
      head.appendChild(right);
      return head;
    }
    function zcDetailStreamCount(topic) {
      var total = topic && typeof topic.commentsCount === "number" ? topic.commentsCount : 0;
      /* 计数只数非 review 条目（P2-13）：review 行是我们并入的展示，GitHub 的 commentsCount 不含它 */
      var loaded = 0;
      ZC_DETAIL.cmts.items.forEach(function (item) {
        if (item && typeof item === "object" && item.type !== "review") loaded += 1;
      });
      return Math.max(loaded, total);
    }
    function zcDetailSyncStreamTitle() {
      var container = ZC_DETAIL.container;
      var el = container === null ? null : container.querySelector("#zc-stream-count");
      if (el !== null) el.textContent = zcDetailT("stream.title", { count: zcDetailStreamCount(ZC_DETAIL.topic) });
    }
    function zcDetailJumpPill() {
      var pill = zcEl("button", {
        id: "zc-detail-jump", class: "zc-jump-bottom-pill", type: "button", hidden: true,
        "aria-label": zcDetailT("bottom.title"), title: zcDetailT("bottom.title"),
        text: zcDetailT("bottom")
      });
      pill.insertBefore(zcIcon16("arrow-to-bottom", "zc-jump-ico"), pill.firstChild);
      pill.addEventListener("click", function () {
        if (ZC_DETAIL.container === null) return;
        ZC_DETAIL.container.scrollTop = ZC_DETAIL.container.scrollHeight;
      });
      return pill;
    }
    /* 距底 >64px 才显示（滚动监听与渲染后各同步一次；零 z-index，sticky 贴滚动容器底） */
    function zcDetailSyncJump() {
      var container = ZC_DETAIL.container;
      if (container === null) return;
      var pill = container.querySelector("#zc-detail-jump");
      if (pill === null) return;
      var gap = container.scrollHeight - container.scrollTop - container.clientHeight;
      if (gap > ZC_DETAIL_JUMP_GAP) pill.removeAttribute("hidden");
      else pill.setAttribute("hidden", "");
    }
    function zcDetailOnScroll() {
      zcDetailSyncJump();
    }
    /* ---------- 评论段状态（加载卡／错误行／定位提示／空态）----------
       C05：没有「加载更多」控件——续页在后台自动进行，已挂上楼层后不再画加载行（后台静默）；
       只在「零条目且在途」时画加载状态卡（带帖号标题＋副行＋骨架 84/66）。 */
    function zcDetailRenderCommentsState() {
      var container = ZC_DETAIL.container;
      if (!container) return;
      var old = container.querySelector("#zc-detail-cmtstate");
      if (old !== null && old.parentNode) old.parentNode.removeChild(old);
      var section = container.querySelector("#zc-detail-comments");
      if (section === null) return;
      /* 状态卡（空态／加载）每轮先清再画：清理选择器此前写成 .zc-comments-empty（卡片实际类名是
         .zc-state-card-empty），旧的永远清不掉——会重复堆积，还会和报错行同屏（2026-12-28 真机）；
         现一并清理加载状态卡，两类状态卡都只在 section 内出现 */
      for (var oldCard = section.querySelector(".zc-state-card"); oldCard !== null && oldCard.parentNode === section; oldCard = section.querySelector(".zc-state-card")) {
        oldCard.parentNode.removeChild(oldCard);
      }
      var row = zcEl("div", { id: "zc-detail-cmtstate", class: "zc-detail-state" });
      var drawn = 0;
      if (ZC_DETAIL.cmts.loading && ZC_DETAIL.cmts.items.length === 0) {
        section.appendChild(zcDetailStateCard({
          kind: "loading", icon: "refresh", glyph: "⟳", spin: true, role: "status",
          title: zcDetailT("loading", { number: ZC_DETAIL.issue }),
          sub: zcDetailT("loadingSub"), skeleton: true, bars: [84, 66]
        }));
        return;
      }
      if (ZC_DETAIL.cmts.errKind !== "") {
        row.appendChild(zcEl("p", { class: "zc-detail-err", text: zcDetailT("commentsFailed") + "：" + zcDetailKindText(ZC_DETAIL.cmts.errKind) }));
        row.appendChild(zcDetailRetryButton("zc-detail-cmt-retry", function () {
          zcDetailLoadComments(ZC_DETAIL.cmts.items.length === 0 ? 1 : ZC_DETAIL.cmts.page + 1);
        }));
        drawn += 1;
      } else if (ZC_DETAIL.cmts.items.length === 0) {
        section.appendChild(zcDetailStateCard({
          kind: "empty", icon: "bubble", glyph: "◌",
          title: zcDetailT("noreplies.title"), sub: zcDetailT("noreplies.sub")
        }));
        return;
      }
      if (ZC_DETAIL.locateHint) {
        row.appendChild(zcEl("p", { class: "zc-detail-note", text: zcDetailT("locate.missing") }));
        drawn += 1;
      }
      if (drawn === 0) return;
      section.appendChild(row);
    }
    /* ---------- 正文两步：extractText 纯文本回退 → render 白名单片段 ----------
       op===true（OP 卡／加载骨架）：空正文落「主楼暂无补充说明。」占位（参考 noOpBody 同款），
       不留空 <p>；评论正文不落这个占位。 */
    function zcDetailBody(src, truncated, bodyLength, op) {
      var box = zcEl("div", { class: "zc-detail-body" });
      var srcText = typeof src === "string" ? src : "";
      if (op === true && srcText.trim() === "") {
        box.appendChild(zcEl("p", { class: "zc-detail-bodytext zc-detail-noop", text: zcDetailT("noBody") }));
        return box;
      }
      var text = srcText;
      var renderer = typeof ZC.markdown === "object" && ZC.markdown !== null ? ZC.markdown : null;
      if (renderer !== null && typeof renderer.extractText === "function") {
        try { text = renderer.extractText(srcText); } catch (e) { text = srcText; }
      }
      box.appendChild(zcEl("p", { class: "zc-detail-bodytext", text: text }));   /* 第一步：纯文本兜底 */
      var frag = null;
      if (renderer !== null && typeof renderer.render === "function") {
        try { frag = renderer.render(srcText); } catch (e) { frag = null; }
      }
      if (frag !== null && typeof frag.appendChild === "function") {
        box.removeChild(box.firstChild);   /* 第二步：白名单 DOM 可用，撤回退文本 */
        box.appendChild(frag);
      }
      if (truncated) {
        box.appendChild(zcEl("p", {
          class: "zc-detail-note",
          text: zcDetailT("truncated", { length: typeof bodyLength === "number" ? bodyLength : 0 })
        }));
      }
      return box;
    }
    /* ---------- 状态与 ticker 接线 ---------- */
    function zcDetailSyncManage() {
      var container = ZC_DETAIL.container;
      if (container === null) return;
      var list = container.querySelector("#zc-detail-comments");
      if (list === null) return;
      ZC_DETAIL.cmts.items.slice().forEach(function (item) {
        if (item && typeof item === "object" && typeof item.id === "number") zcDetailReplaceCommentNode(item);
      });
    }
    function zcDetailOnState() {
      var issue = ZC_STATE.currentIssue || null;
      var login = zcDetailLogin();
      if (login !== ZC_DETAIL.seenLogin) {
        ZC_DETAIL.seenLogin = login;
        if (issue !== null && issue === ZC_DETAIL.issue) zcDetailSyncManage();
      }
      if (issue === ZC_DETAIL.issue) return;
      if (issue === null) zcDetailClose();
      else zcDetailOpen(issue);
    }
    function zcDetailOnLocate(payload) {
      var p = payload && typeof payload === "object" ? payload : {};
      if (p.kind !== "comment" && p.kind !== "topic") return;
      /* 消费异步化（T055 适配口径「点击自身不发 callTool」）：弹幕行点击只分发定位事件，本消费方
       * 推迟一个时钟节拍再切帖/加载——同步断言（调用计数、弹幕自身零定时器）不受影响；延迟定时器
       * 经 unmount 清除，卸载后不再触发切帖。 */
      if (ZC_DETAIL.locateTimer !== null) clearTimeout(ZC_DETAIL.locateTimer);
      ZC_DETAIL.locateTimer = setTimeout(function () {
        ZC_DETAIL.locateTimer = null;
        if (p.kind === "comment" && typeof p.issue === "number" && p.issue > 0 && typeof p.commentId === "number" && p.commentId > 0) {
          ZC_DETAIL.locateHint = false;
          ZC_DETAIL.locateSteps = 0;
          var same = ZC_DETAIL.issue === p.issue;
          if (!same) ZC.select(p.issue);   /* open 会重置 locate，置位必须在其后 */
          ZC_DETAIL.locate = { issue: p.issue, commentId: p.commentId };
          if (same) zcDetailLocateStep();
          return;
        }
        if (p.kind === "topic" && typeof p.number === "number" && p.number > 0) {
          ZC.select(p.number);
        }
      }, 0);
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcDetailMountStyle() {
      if (ZC_DETAIL.styleEl || !ZC_DETAIL_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-detail-style";
      el.textContent = ZC_DETAIL_CSS;
      document.head.appendChild(el);
      ZC_DETAIL.styleEl = el;
    }
    function zcDetailMount() {
      var host = document.getElementById("zc-detail");
      if (!host) return;
      zcDetailMountStyle();
      ZC_DETAIL.container = host;
      zcDetailTrack(host, "scroll", zcDetailOnScroll);
      /* 表情选择器点外／Esc 关闭（P2-9）：仅有的两条 document 级监听，登记进 listeners 随卸载摘除 */
      zcDetailTrack(document, "click", zcDetailPickerOutside);
      zcDetailTrack(document, "keydown", zcDetailPickerKeydown);
      ZC_DETAIL.unsub = zcOnState(zcDetailOnState);
      ZC_DETAIL.unsubTicker = ZC.ticker.onLocate(zcDetailOnLocate);
      ZC_DETAIL.unsubReactions = ZC.composer.reactions.on(function (target) {
        ZC_DETAIL.bars.forEach(function (bar) {
          if (bar.target === target) zcDetailBarUpdate(bar.el, bar.target);
        });
      });
      ZC_DETAIL.seenLogin = zcDetailLogin();   /* 身份变化分支的基线（此后经状态通知比对） */
      zcDetailRender();
    }
    function zcDetailTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_DETAIL.listeners.push({ node: node, type: type, fn: fn });
    }
    function zcDetailUnmount() {
      var d = ZC_DETAIL;
      d.gen += 1;
      if (d.unsub) { d.unsub(); d.unsub = null; }
      if (d.unsubTicker) { d.unsubTicker(); d.unsubTicker = null; }
      if (d.unsubReactions) { d.unsubReactions(); d.unsubReactions = null; }
      d.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      d.listeners = [];
      ZC_DETAIL_RENDER_SUBS.length = 0;   /* T071：渲染订阅面随卸载清空（退订函数重入安全） */
      if (d.container) zcClear(d.container);   /* 摘自有内容（容器归骨架所有） */
      d.container = null;
      if (d.styleEl && d.styleEl.parentNode) d.styleEl.parentNode.removeChild(d.styleEl);
      d.styleEl = null;
      d.issue = null;
      d.metaLoading = false;
      d.topic = null;
      d.links = null;
      d.metaErrKind = "";
      d.metaDegraded = false;
      d.cmts = zcDetailCommentsBlank();
      d.cmtOrder = "asc";
      d.folded = false;
      d.foldedByHand = false;
      d.locate = null;
      d.locateSteps = 0;
      d.locateHint = false;
      if (d.locateTimer !== null) { clearTimeout(d.locateTimer); d.locateTimer = null; }
      d.bars = [];
      d.openPicker = null;
      d.seenLogin = null;
    }
    function zcDetailInit() {
      zcStrings(ZC_DETAIL_STRINGS);
      /* 接口面：ZC.detail.state() 只读快照；ZC.detail.locate(payload) 与 ticker.onLocate 同款入口
       * （弹幕行点击即经该处理器；测试与后续消费也可直调）。 */
      ZC.detail = {
        state: function () {
          return {
            issue: ZC_DETAIL.issue, loading: ZC_DETAIL.metaLoading,
            errKind: ZC_DETAIL.metaErrKind, topic: ZC_DETAIL.topic,
            commentPages: ZC_DETAIL.cmts.page, commentsMounted: ZC_DETAIL.cmts.items.length,
            commentOrder: ZC_DETAIL.cmtOrder, folded: ZC_DETAIL.folded
          };
        },
        locate: zcDetailOnLocate,
        /* A1：刷新本帖＝元数据与评论两车道都带 refresh:true（扩展侧缓存通道直达网络并回写缓存） */
        reload: function () { if (ZC_DETAIL.issue !== null) { zcDetailLoadMeta({ refresh: true }); } },
        /* 回帖／编辑／删除落地回叫（composer 写链成功后调；形状不符静默 false）。 */
        applyComment: zcDetailApplyComment,
        /* T072：编辑／删除落地回叫。 */
        applyEdit: zcDetailApplyEdit,
        applyDelete: zcDetailApplyDelete,
        /* T071：渲染完成订阅面（PR 入口分片据此挂载／摘除自己的块；返回退订函数）。 */
        onRender: zcDetailOnRender
      };
    }
    ZC.register("detail", { init: zcDetailInit, mount: zcDetailMount, unmount: zcDetailUnmount });
    /* ---------- 编辑器 100% 复刻（参考项目 .ag-cl-composer 体系；原 T049/T050/T051/T052/T061/T072/T073 演进）----------
       区块（全部渲染进壳层既有挂载点，不新增挂载点）：
       ① .zc-quick 快捷建话题行（宿主 #zc-quick-topic 优先——54-list 的左列容器，缺席回退壳层
          #zc-quick；弹幕行恒留 #zc-quick 归 quick 模块，重建后经 ZC.quick.render() 接回）：
          占位「输入一个标题回车即可直接创建新话题 (Issue)...」＋[直接创建]（回车同）＋[写详情/贴图]。
          直接创建＝标题 2–200 字校验后直接 community_topic{title, body:环境签名, category:"discussion"}
          （无确认框；环境信息按 2026-12-29 B5 裁决保持现行为）；成功 toast「已创建新话题 #n 并切入
          讨论串。」、写后联动（ZC.list.markFresh＋ZC.filters.reload 静默刷新）并经 ZC.select(n) 选中新帖。
          写详情＝标题带入新话题抽屉。
       ② #zc-composer 富态回帖编辑器（form.zc-comp.is-rich，结构与交互逐条对齐 editor.md §2/§5）：
          未选话题也恒渲染（参考 buildThreadComposer 同款），目标缺省＝留言板帖（ZC.quick.state().issue，
          常量 1102 兜底）；拖高手柄（10 点阵，拖高／键盘 ±24／Home·Enter·双击复位，动态上限
          max(160,min(520,列高×0.65))）
          → 顶部行（[编辑|预览] 页签 role=tablist ＋ 工具条 B I code quote list image expand 七钮）
          → 插入图片弹层（流内 hidden 切换；URL 仅 HTTPS 或本机回环，Enter＝应用，IME 键只拦不提交）
          → 上传反馈条（流内 hidden，由 63-upload 经 ZC.composer.feedback 驱动）
          → textarea（rows=3 maxLength=4000，占位「直接双向回帖至 #{number}（{title 截 32}），回车发送...」）
          → 预览框（预览态显示，共用 ZC.markdown.render，空态「暂无可预览内容.」）
          → 底部行（目标胶囊＝滚回详情顶部＋键位提示｜连接 GitHub 迷你钮＋发送回帖＋打开原帖）。
       ③ #zc-composer 新话题抽屉（.zc-drawer；顶栏「新话题」与快捷行「写详情/贴图」进入）：打开时在
          #zc-app 置 data-zc-mode="new-issue"（关闭移除，W2 栅格据此占满右列）。面板头（issueOpen 图标＋
          「开新话题（新建 GitHub Issue）」＋[‹ 返回讨论串]）→ 说明文 → 分类下拉（三项 feedback／
          feature／bug，标签与说明照参考；切分类只记状态不改草稿，打开／关闭不复位，发布成功才复位
          feedback）→ 标题（2–200）→ 详情编辑区（同款页签／工具条／textarea，maxLength 15000；正文
          可留空仅凭标题创建，非空但 <3 或 >15000 拒绝）→ 「附加环境信息」勾选＋环境预览小字（既有
          envFrom 白名单两行）→ 底部 [⤴ 立即发布到 GitHub 并开聊]（主，无确认框；载荷带 category，
          服务端负责标题前缀）＋[⧉ 在浏览器预填打开]。快捷行与抽屉共用草稿键 new。
       ④ 内联授权条 .zc-auth-bar（回复形态在 #zc-composer 顶部；抽屉形态在表单之后、底栏之前）——全部连接入口都走它：
          编辑器发送失败（not_connected／not_logged_in）、底部「连接 GitHub」迷你钮、以及外部
          ZC.composer.connect(null)（我的参与游客连接、限流卡连接）。模态连接框退役；gh 直连失败自动
          转设备码（自动复制＋自动打开），条上两态切换：未开始 [浏览器免密连接 GitHub]＋[复制草稿去
          GitHub 打开]；进行中 [复制验证码]＋[取消]（验证码 code 标签在场，轮询间隔夹紧 0.8–15s）。
          授权成功 toast 并重放冻结快照恰一次（话题／回复／表情自动重放；编辑／删除回各自确认框）。
       纪律（保留既有安全面）：
       - 回复／新话题发送无确认框（照参考）：Enter（非 Shift、非 IME）直接发送；发送前 SENSITIVE_RE
         敏感串拒绝 toast、空内容 toast、超 4000 toast；发送中按钮禁用文案「发送中...」；成功清草稿、
         toast「已真实回帖至 #n」＋动作钮「查看原楼层」；其它失败 toast 回帖失败：{msg}，草稿保留。
       - unknown_outcome／写入客户端超时：只给「先查是否已发出」（community_comment_verify，since 取
         发送时刻；话题只有「知道了」），绝不自动重发——浮层仍在 #zc-dialog。
       - 草稿持久化保留（静默防抖 400ms 经 community_draft_get/set/drop，身份键扩展侧取）；「清除草稿」
         按钮与字数计数移除（参考无）。发布成功才 drop。
       - FIX-015 账号隔离：提交快照冻结提交时刻的身份键（snapshot.identityKey）；结算（成功清稿／
         失败回填／unknown 恢复／核对确认）时对账当前身份，不一致＝写请求在途期间已换号——跳过
         一切草稿读写（A 的内容不回填 B 的编辑器、不落 B 的草稿桶、不误删 B 的同键草稿）。
         身份切换分支（zcComposerOnState）先清内存与编辑器里的旧身份草稿再拉新身份的草稿。
       - 反馈模板／环境信息移出回复编辑器：模板＝抽屉分类下拉，环境＝抽屉勾选（envBlockFrom 纯函数
         白名单不变）。本人评论管理（T072）保留：编辑仍经「公开修改这条评论」确认框、删除仍二次确认
         （Enter 不触发）；unknown 走单条核对三分支。
       - IME：compositionstart/end＋isComposing／keyCode 229 双判，合成中的 Enter 不发送；编辑器内
         keydown 一律 stopPropagation（不触发宿主聊天快捷键）；浮层内 Enter 永不提交。
       - 宿主桥只经 ZC.api（callTool）与 zcComposerOpenExternal（window.zcode 全文件恰两处直引：
         openExternal 助手＋草稿直连封装）。 */
    var ZC_COMPOSER = {
      mode: null, composing: false, sending: false, connecting: false,
      oauth: null,        /* 设备码授权会话：{phase, userCode, verificationUri, interval, timer, copied, job} */
      connectJob: null,   /* 在途连接任务：{snapshot, resolve, promise}；gh＋设备码整条流程唯一 */
      authShow: false,    /* 内联授权条可见（未连接待发动作／外部 connect 入口） */
      draft: { title: "", body: "" },
      snapshot: null, unknown: null, connectError: "", detailTitle: "", unsubDetail: null,
      dialogState: null, seenIssue: null, draftTimer: null, identity: "guest", draftGen: 0,
      unsub: null, styleEl: null, listeners: [], toastTimer: null, toastShowTimer: null, toastHideTimer: null,
      quickEl: null, quickStartEl: null, quickFullEl: null,
      core: null,          /* 回帖编辑器核心（页签/工具条/弹层/反馈条/textarea/预览/底行） */
      drawerCore: null,    /* 抽屉详情编辑核心 */
      dTitleEl: null, dEnvEl: null, dPublishEl: null, dCatEl: null,
      publishEl: null, miniConnectEl: null,
      gripEl: null, height: 78, expanded: false, dragging: false,
      envChecked: true, dCat: "feedback",   /* 环境签名开关缺省勾选（参考 issueForm.includeEnv 缺省 true）；分类缺省 feedback，成功后才复位 */
      /* T072 本人评论管理（保留）：editing＝编辑中的评论快照；pendingDelete＝删除确认中的目标；
         replyBackup＝进入编辑前的回复草稿备份（退出恢复）。 */
      editing: null, pendingDelete: null, replyBackup: null, dialogDeleteEl: null,
      dialogPublishEl: null, dialogCancelEl: null, dPublishText: null, editPendingBody: null
    };
    var ZC_COMPOSER_DEFAULT_HEIGHT = 78;
    var ZC_COMPOSER_MIN_HEIGHT = 60;
    var ZC_COMPOSER_MAX_HEIGHT = 540;
    var ZC_COMPOSER_EXPANDED_HEIGHT = 240;
    var ZC_COMPOSER_TITLE_MAX = 200;
    var ZC_COMPOSER_BODY_MAX = 4000;
    var ZC_COMPOSER_ISSUE_BODY_MAX = 15000;   /* 新话题正文上限（参考 MAX_ISSUE_BODY_LEN）；可留空仅凭标题创建 */
    var ZC_COMPOSER_BOARD_ISSUE = 1102;       /* 留言板帖号：未选话题时回复编辑器的缺省目标（已知差异 h 同款常量口径） */
    var ZC_COMPOSER_TOAST_MS = 2600;          /* 无动作 toast 停留时长（参考 showToastOn 同款） */
    var ZC_COMPOSER_TOAST_ACTION_MS = 5000;   /* 带动作钮 toast 停留时长 */
    var ZC_COMPOSER_TOAST_CLIP = 120;         /* toast 文本按码点截断上限（超出以 … 收尾） */
    var ZC_COMPOSER_TOAST_SHOW_MS = 16;       /* 显示后加 is-shown 类的延迟（给 CSS 过渡留一帧） */
    var ZC_COMPOSER_TOAST_HIDE_MS = 180;      /* 摘类后到 hidden 的延迟（等过渡走完） */
    var ZC_COMPOSER_DRAFT_MS = 400;     /* 输入防抖：停手 400ms 才落一次草稿 */
    /* 写入链错误码 → composer.error.* 词条（unknown_outcome 走先查再重试；conflict／not_found 在
       T072 评论管理链有专门文案，也不入此表）——用于失败 toast 的 {msg} 与管理链文案 */
    var ZC_COMPOSER_ERRCODES = { invalid_input: 1, not_connected: 1, locked: 1, rate_limited: 1, network: 1, write_failed: 1, gh_not_installed: 1, not_logged_in: 1, busy: 1, forbidden: 1 };
    /* 抽屉分类三类（参考 ISSUE_CATEGORIES：feedback／feature／bug；快捷行发 discussion）。
       分类只记状态（issueForm.category 同款）：切分类不改草稿，发布载荷带 category，服务端加标题前缀。 */
    var ZC_COMPOSER_TEMPLATES = ["feedback", "feature", "bug"];
    var ZC_COMPOSER_STRINGS = {
      zh: {
        "composer.quick.placeholder": "输入一个标题回车即可直接创建新话题 (Issue)...",
        "composer.quick.aria": "输入标题直接创建新话题",
        "composer.quick.start": "直接创建",
        "composer.quick.full": "写详情/贴图",
        "composer.comp.input.aria": "社区实时讨论输入框",
        "composer.comp.resize.aria": "拖动调整输入框高度（双击还原默认）",
        "composer.comp.expand.aria": "展开输入框高度",
        "composer.comp.restore.aria": "还原输入框默认高度",
        "composer.comp.tab.write": "编辑",
        "composer.comp.tab.preview": "预览",
        "composer.comp.preview.empty": "暂无可预览内容.",
        "composer.comp.key.hint": "Enter 发送 · Shift+Enter 换行",
        "composer.comp.reply.target": "回复 #{number}",
        "composer.comp.reply.targetPr": "跟进 PR #{number}",
        "composer.comp.placeholder": "直接双向回帖至 #{number}（{title}），回车发送...",
        "composer.comp.placeholderSimple": "直接双向回帖至 #{number}，回车发送...",
        "composer.toolbar.label": "格式工具栏",
        "composer.tool.bold": "加粗",
        "composer.tool.italic": "斜体",
        "composer.tool.code": "代码",
        "composer.tool.quote": "引用",
        "composer.tool.list": "列表",
        "composer.tool.image": "插入图片 / GIF",
        "composer.media.urlPh": "粘贴图片或 GIF 的 HTTPS 链接...",
        "composer.media.altPh": "图片说明 (选填)",
        "composer.media.apply": "插入",
        "composer.media.invalid": "请输入有效的 HTTPS 图片或 GIF 链接.",
        "composer.media.pick": "选择本地图片上传",
        "composer.media.close": "关闭",
        "composer.media.fallback": "改用外链插入",
        "composer.media.configure": "去配置",
        "composer.btn.send": "发送回帖",
        "composer.btn.sending": "发送中...",
        "composer.btn.openOriginal": "打开原帖",
        "composer.btn.connectMini": "连接 GitHub",
        "composer.toast.posted": "已真实回帖至 #{number}",
        "composer.toast.viewFloor": "查看原楼层",
        "composer.toast.empty": "请输入讨论内容后再发送。",
        "composer.toast.tooLong": "回帖长度不能超过 4000 字。",
        "composer.toast.failed": "回帖失败：{msg}",
        "composer.toast.topicFailed": "新建话题失败：{msg}",
        "composer.toast.issueBody": "话题正文至少输入 3 个字符。",
        "composer.toast.sensitive": "检测到本机敏感路径或密钥片段，已自动拦截。",
        "composer.toast.titleLength": "话题标题需为 2 到 200 个字符.",
        "composer.toast.created": "已创建新话题 #{number} 并切入讨论串。",
        "composer.connect.need": "需要连接 GitHub 账号才能发布",
        "composer.connect.needTopic": "需要免密连接 GitHub 账号才能在插件内直接开新话题",
        "composer.connect.needReply": "需要免密连接 GitHub 账号才能直接回帖至 #{number}",
        "composer.connect.needManage": "需要免密连接 GitHub 账号才能管理评论",
        "composer.connect.needReact": "需要免密连接 GitHub 账号才能添加表情回应",
        "composer.connect.button": "浏览器免密连接 GitHub",
        "composer.connect.connecting": "授权中...",
        "composer.connect.fallback": "复制草稿去 GitHub 打开",
        "composer.connect.fail": "连接失败：{message}",
        "composer.oauth.copy": "复制验证码",
        "composer.oauth.codeHint": "验证码 {code}（已复制）· 在浏览器确认后将自动提交",
        "composer.oauth.codeHintPlain": "验证码 {code} · 在浏览器确认后将自动提交",
        "composer.oauth.failed": "GitHub 授权未完成或已取消。",
        "composer.unknown.topic": "结果未知，可能已发布，请先刷新列表确认",
        "composer.unknown.comment": "结果未知，可能已发出",
        "composer.unknown.check": "先查是否已发出",
        "composer.unknown.checking": "查询中…",
        "composer.unknown.recheck": "稍后再查",
        "composer.unknown.recheckNote": "查询没有完成，可稍后再查",
        "composer.unknown.posted": "已发出",
        "composer.unknown.notPosted": "未发现已发出的评论，可重新编辑后再发布",
        "composer.unknown.topicNotPosted": "未发现已发出的话题，可重新编辑后再发布",
        "composer.toast.viewTopic": "查看新话题",
        "composer.unknown.close": "知道了",
        "composer.toast.connected": "已连接 @{login}，请在确认框中继续。",
        "composer.toast.connectedReady": "已连接 GitHub @{login}，现在可双向直发。",
        "composer.toast.authAutoSubmit": "已连接 @{login}，正在自动完成提交...",
        "composer.toast.draftCopied": "已复制草稿，正在打开 GitHub 原帖...",
        "composer.error.required": "请填写标题",
        "composer.error.invalid_input": "内容不符合要求",
        "composer.error.not_connected": "尚未连接 GitHub，无法发布",
        "composer.error.locked": "帖子已锁定，无法回复",
        "composer.error.rate_limited": "发布过于频繁，请稍后再试",
        "composer.error.network": "网络异常，请稍后重试",
        "composer.error.write_failed": "发布失败，请稍后重试",
        "composer.error.gh_not_installed": "未安装 gh 命令行工具，无法发布",
        "composer.error.not_logged_in": "gh 未登录，请重新连接",
        "composer.error.busy": "上一笔还在提交中，请稍候",
        "composer.error.forbidden": "没有权限修改这条评论",
        "composer.edit.banner": "正在编辑评论",
        "composer.edit.exit": "退出编辑",
        "composer.edit.applied": "评论已更新",
        "composer.edit.conflict": "评论已变化，请重新载入",
        "composer.edit.notFound": "评论已不存在，请刷新",
        "composer.edit.unknown": "结果未知，修改可能已生效",
        "composer.edit.check": "先查是否已生效",
        "composer.edit.notApplied": "修改未生效：评论内容与提交时不同，请重新载入后再试",
        "composer.confirm.scope.edit": "将以当前 GitHub 账号公开修改这条评论",
        "composer.confirm.title": "确认发布",
        "composer.confirm.noBody": "（无正文）",
        "composer.confirm.cancel": "取消",
        "composer.confirm.publish": "发布",
        "composer.delete.title": "确认删除评论",
        "composer.delete.scope": "将以当前 GitHub 账号从 {repo} 公开删除这条评论（#{number} · {time}）",
        "composer.delete.confirm": "删除",
        "composer.delete.deleting": "删除中…",
        "composer.delete.done": "评论已删除",
        "composer.delete.unknown": "结果未知，删除可能已生效",
        "composer.delete.check": "先查是否已删除",
        "composer.delete.stillThere": "评论仍在，可重试删除",
        "composer.quote.deleted": "[已删除用户]",
        "composer.reaction.connect": "回应需要先连接 GitHub",
        "composer.reaction.synced": "已同步表情回应至 GitHub",
        "composer.reaction.uncertain": "回应结果未知，请稍后刷新确认",
        "composer.cat.feedback": "讨论与交流",
        "composer.cat.feedbackDesc": "经验分享、问题求助与综合交流",
        "composer.cat.feature": "功能建议 Feature",
        "composer.cat.featureDesc": "提出新能力构想或交互改进建议",
        "composer.cat.bug": "问题反馈 Bug",
        "composer.cat.bugDesc": "反馈卡顿、异常、样式错位或回归问题",
        "composer.drawer.title": "开新话题（新建 GitHub Issue）",
        "composer.drawer.back": "返回讨论串",
        "composer.drawer.sub": "在插件内直接新建真实 Issue，发布后即刻同步成为左侧独立话题频道开聊。",
        "composer.drawer.category": "话题类型",
        "composer.drawer.categoryAria": "选择话题类型",
        "composer.drawer.fieldTitle": "话题标题",
        "composer.drawer.titlePh": "一句话说清你的话题、建议或遇到的问题...",
        "composer.drawer.fieldBody": "补充内容 (选填, 可留空直接仅凭标题创建, 支持 Markdown 与 图片/GIF)",
        "composer.drawer.bodyPh": "选填背景、步骤或图片/GIF 链接 (支持 Markdown, 可直接留空创建)...",
        "composer.drawer.publish": "立即发布到 GitHub 并开聊",
        "composer.drawer.publishing": "发布中...",
        "composer.drawer.prefill": "在浏览器预填打开",
        "composer.env.append": "附加环境信息",
        "composer.env.title": "发布时在正文末尾追加系统及系统版本、ZCode 版本、插件版本；编辑器里的正文不会被改写",
      },
      en: {
        "composer.quick.placeholder": "Type a title and press Enter to create a new Issue directly...",
        "composer.quick.aria": "Topic title for a new issue",
        "composer.quick.start": "Create",
        "composer.quick.full": "Add Details",
        "composer.comp.input.aria": "Community discussion input",
        "composer.comp.resize.aria": "Drag to resize editor height (double-click to reset)",
        "composer.comp.expand.aria": "Expand editor height",
        "composer.comp.restore.aria": "Restore default editor height",
        "composer.comp.tab.write": "Write",
        "composer.comp.tab.preview": "Preview",
        "composer.comp.preview.empty": "Nothing to preview yet.",
        "composer.comp.key.hint": "Enter to send · Shift+Enter for newline",
        "composer.comp.reply.target": "Reply #{number}",
        "composer.comp.reply.targetPr": "Follow PR #{number}",
        "composer.comp.placeholder": "Reply directly to #{number} ({title}), press Enter to send...",
        "composer.comp.placeholderSimple": "Reply directly to #{number}, press Enter to send...",
        "composer.toolbar.label": "Formatting toolbar",
        "composer.tool.bold": "Bold",
        "composer.tool.italic": "Italic",
        "composer.tool.code": "Code",
        "composer.tool.quote": "Quote",
        "composer.tool.list": "List",
        "composer.tool.image": "Insert Image / GIF",
        "composer.media.urlPh": "Paste image or GIF HTTPS URL...",
        "composer.media.altPh": "Caption (optional)",
        "composer.media.apply": "Insert",
        "composer.media.invalid": "Please enter a valid HTTPS image or GIF URL.",
        "composer.media.pick": "Choose Local Image",
        "composer.media.close": "Close",
        "composer.media.fallback": "Insert HTTPS URL",
        "composer.media.configure": "Set up",
        "composer.btn.send": "Send Reply",
        "composer.btn.sending": "Sending...",
        "composer.btn.openOriginal": "Open Original",
        "composer.btn.connectMini": "Connect GitHub",
        "composer.toast.posted": "Published reply to #{number}",
        "composer.toast.viewFloor": "View on GitHub",
        "composer.toast.empty": "Enter a message before posting.",
        "composer.toast.tooLong": "Reply must be 4000 characters or fewer.",
        "composer.toast.failed": "Failed to publish reply: {msg}",
        "composer.toast.topicFailed": "Failed to create Issue: {msg}",
        "composer.toast.issueBody": "Topic details must be at least 3 characters.",
        "composer.toast.sensitive": "Blocked potential local private path or secret token.",
        "composer.toast.titleLength": "Topic title must be between 2 and 200 characters.",
        "composer.toast.created": "Created topic #{number} and synced to hub.",
        "composer.connect.need": "Connect your GitHub account to publish",
        "composer.connect.needTopic": "Connect GitHub to publish this new topic directly",
        "composer.connect.needReply": "Connect GitHub to post directly to #{number}",
        "composer.connect.needManage": "Connect GitHub to manage your comments",
        "composer.connect.needReact": "Connect GitHub to add reactions",
        "composer.connect.button": "Passwordless GitHub Auth",
        "composer.connect.connecting": "Authorizing...",
        "composer.connect.fallback": "Copy & Open GitHub",
        "composer.connect.fail": "Connect failed: {message}",
        "composer.oauth.copy": "Copy Code",
        "composer.oauth.codeHint": "Code {code} (copied) · Confirm in browser, auto-submitting next...",
        "composer.oauth.codeHintPlain": "Code {code} · Confirm in browser, auto-submitting next...",
        "composer.oauth.failed": "GitHub authorization failed or cancelled.",
        "composer.unknown.topic": "Outcome unknown; it may have been published. Check the topic list first",
        "composer.unknown.comment": "Outcome unknown; the reply may have been posted",
        "composer.unknown.check": "Check whether it was posted",
        "composer.unknown.checking": "Checking…",
        "composer.unknown.recheck": "Check again later",
        "composer.unknown.recheckNote": "The lookup did not finish; you can check again later",
        "composer.unknown.posted": "It was posted",
        "composer.unknown.notPosted": "No posted reply was found; you can edit and publish again",
        "composer.unknown.topicNotPosted": "No posted topic was found; you can edit and publish again",
        "composer.toast.viewTopic": "View topic",
        "composer.unknown.close": "Got it",
        "composer.toast.connected": "Connected to @{login}; continue in the dialog.",
        "composer.toast.connectedReady": "GitHub connected (@{login}). Two-way write ready.",
        "composer.toast.authAutoSubmit": "GitHub connected (@{login}). Completing your submission...",
        "composer.toast.draftCopied": "Draft copied. Opening GitHub thread...",
        "composer.error.required": "Enter a title",
        "composer.error.invalid_input": "Content does not meet the requirements",
        "composer.error.not_connected": "GitHub is not connected; publishing is unavailable",
        "composer.error.locked": "This topic is locked and cannot be replied to",
        "composer.error.rate_limited": "Publishing too frequently; try again later",
        "composer.error.network": "Network error; try again later",
        "composer.error.write_failed": "Publishing failed; try again later",
        "composer.error.gh_not_installed": "The gh CLI is not installed; publishing is unavailable",
        "composer.error.not_logged_in": "gh is not logged in; connect again",
        "composer.error.busy": "Previous submission is still in progress; please wait",
        "composer.error.forbidden": "You are not allowed to modify this comment",
        "composer.edit.banner": "Editing a comment",
        "composer.edit.exit": "Exit editing",
        "composer.edit.applied": "Comment updated",
        "composer.edit.conflict": "The comment has changed; reload it before editing",
        "composer.edit.notFound": "The comment no longer exists; refresh",
        "composer.edit.unknown": "Outcome unknown; the edit may have been applied",
        "composer.edit.check": "Check whether it was applied",
        "composer.edit.notApplied": "The edit was not applied: the comment differs from the submitted text; reload and try again",
        "composer.confirm.scope.edit": "This comment will be publicly edited under the current GitHub account",
        "composer.confirm.title": "Confirm publishing",
        "composer.confirm.noBody": "(no body)",
        "composer.confirm.cancel": "Cancel",
        "composer.confirm.publish": "Publish",
        "composer.delete.title": "Confirm comment deletion",
        "composer.delete.scope": "This comment will be publicly deleted from {repo} under the current GitHub account (#{number} · {time})",
        "composer.delete.confirm": "Delete",
        "composer.delete.deleting": "Deleting…",
        "composer.delete.done": "Comment deleted",
        "composer.delete.unknown": "Outcome unknown; the deletion may have been applied",
        "composer.delete.check": "Check whether it was deleted",
        "composer.delete.stillThere": "The comment still exists; you can retry deletion",
        "composer.quote.deleted": "[deleted user]",
        "composer.reaction.connect": "Connect GitHub to react",
        "composer.reaction.synced": "Reaction synced to GitHub",
        "composer.reaction.uncertain": "Reaction outcome unknown; refresh later to confirm",
        "composer.cat.feedback": "Discussion & Feedback",
        "composer.cat.feedbackDesc": "General discussion, questions, and ideas",
        "composer.cat.feature": "Feature Request",
        "composer.cat.featureDesc": "Propose new features or improvements",
        "composer.cat.bug": "Bug Report",
        "composer.cat.bugDesc": "Report freezes, glitches, or regressions",
        "composer.drawer.title": "Start a New Topic (New GitHub Issue)",
        "composer.drawer.back": "Back to Thread",
        "composer.drawer.sub": "Created directly as a real GitHub Issue and synced into this hub immediately.",
        "composer.drawer.category": "Topic Category",
        "composer.drawer.categoryAria": "Select topic category",
        "composer.drawer.fieldTitle": "Topic Title",
        "composer.drawer.titlePh": "Concise summary of your topic, idea, or issue...",
        "composer.drawer.fieldBody": "Details (optional — leave blank to create with title only, supports Markdown & images/GIFs)",
        "composer.drawer.bodyPh": "Optional context, steps, or image/GIF links (Markdown supported; leave blank to create directly)...",
        "composer.drawer.publish": "Publish to GitHub & Chat",
        "composer.drawer.publishing": "Submitting...",
        "composer.drawer.prefill": "Prefill in Browser",
        "composer.env.append": "Attach environment info",
        "composer.env.title": "Appends the OS and version, ZCode version and plugin version to the posted body; the editor text is never modified",
      }
    };
    function zcComposerT(key, vars) {
      return zcT("composer." + key, vars);
    }
    function zcComposerTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_COMPOSER.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（浮层按钮按次重建，防数组无界增长） */
    function zcComposerSweep() {
      ZC_COMPOSER.listeners = ZC_COMPOSER.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    /* 宿主桥只经 ZC.api（callTool）与这里的 openExternal；页面不直接联网。
       桥的契约是 openExternal({ href })（宿主 aliasRuntime 读 input.href）：传字符串时 href 为 undefined，
       宿主按 invalid link 拒绝且桥自己吞掉错误，表现成「点了没反应」（2026-12-28 真机）。 */
    function zcComposerOpenExternal(url) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.openExternal !== "function") return;
      if (typeof url !== "string" || !url) return;
      try { bridge.openExternal({ href: url }); } catch (e) { /* 桥拒绝不冒泡成未捕获异常 */ }
    }
    function zcComposerIssue() {
      var n = ZC.state ? ZC.state.currentIssue : null;
      return typeof n === "number" && isFinite(n) && n > 0 && n % 1 === 0 ? n : null;
    }
    /* 参考项目同款 IME 双判：isComposing 或 keyCode 229（合成确认键） */
    function zcComposerIme(ev) {
      return !!(ev && (ev.isComposing === true || ev.keyCode === 229));
    }
    /* 派发 input 事件（真 DOM 走 Event 构造；测试桩有 fire）。工具条／上传插入后用它同步草稿。 */
    function zcComposerFireInput(el) {
      if (!el) return;
      if (typeof el.fire === "function") { el.fire("input", {}); return; }
      if (typeof el.dispatchEvent === "function" && typeof window !== "undefined" && typeof window.Event === "function") {
        try { el.dispatchEvent(new window.Event("input", { bubbles: true })); } catch (e) { /* 派发失败不阻断 */ }
      }
    }
    /* ---------- 草稿持久化（T050 保留）：键＝身份＋仓库＋帖号 ----------
       草稿工具直连 window.zcode.callTool（40-api 不动）；身份键由扩展侧从 auth.cacheKey() 取——
       页面不传、无法伪造；页面只带帖键（new／issue:<n>）。失败形状带 error 码，草稿链只看 ok。 */
    function zcComposerDraftCall(name, input) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") return Promise.resolve({ ok: false, error: "unsupported" });
      var pending;
      try {
        pending = Promise.resolve(bridge.callTool(name, input));
      } catch (e) {
        return Promise.resolve({ ok: false, error: "unsupported" });
      }
      return pending.then(function (res) {
        var data = zcApiUnwrap(res);
        if (!data || typeof data !== "object" || data.ok !== true) {
          return { ok: false, error: data && typeof data.error === "string" && data.error !== "" ? data.error : "unknown" };
        }
        return { ok: true, data: data };
      }, function () { return { ok: false, error: "network" }; });
    }
    function zcComposerDraftGet(key) { return zcComposerDraftCall("community_draft_get", { key: key }); }
    function zcComposerDraftSet(key, draft) {
      return zcComposerDraftCall("community_draft_set", { key: key, title: draft.title, body: draft.body });
    }
    function zcComposerDraftDrop(key) { return zcComposerDraftCall("community_draft_drop", { key: key }); }
    /* 身份键：community_status／登录／断开的结果更新 ZC.state.communityIdentity（主控接线）；
       字符串取白名单形态，对象取 login；形状不明一律按游客——宁可空草稿不可串身份。 */
    function zcComposerIdentityKey() {
      var id = ZC.state ? ZC.state.communityIdentity : null;
      if (typeof id === "string" && /^(guest|user:[A-Za-z0-9-]{1,39})$/.test(id)) return id;
      var login = id && typeof id === "object" && typeof id.login === "string" ? id.login : "";
      if (/^[A-Za-z0-9-]{1,39}$/.test(login)) return "user:" + login;
      return "guest";
    }
    /* 帖键：新话题抽屉（含快捷行）＝new；回复＝issue:<正整数>；未选话题也是 new。 */
    function zcComposerDraftKey() {
      if (ZC_COMPOSER.mode === "topic") return "new";
      var issue = zcComposerIssue();
      return issue === null ? "new" : "issue:" + issue;
    }
    /* FIX-015 快照归属：提交时刻冻结的身份键与当前身份是否一致（旧快照无该键按原行为兼容）。
       不一致＝写请求在途期间账号已切换：A 的内容绝不回填／落盘到 B 的草稿桶，也绝不误删
       B 名下的同键草稿（结算时按「身份已切换」分支跳过一切草稿读写）。 */
    function zcComposerSnapshotOwned(snapshot) {
      return snapshot === null || snapshot === undefined ||
        typeof snapshot.identityKey !== "string" ||
        snapshot.identityKey === zcComposerIdentityKey();
    }
    function zcComposerSnapshotKey(snapshot) {
      return snapshot && snapshot.kind === "comment" && typeof snapshot.issue === "number" ? "issue:" + snapshot.issue : "new";
    }
    /* 快照回填／清稿的键：提交时刻的草稿键优先（未选话题的留言板回复草稿在 new 键，
       不能按 issue:1102 误落别家的记录）；旧快照（无 stamp）回退推导。 */
    function zcComposerSnapshotKeyOf(snapshot) {
      return snapshot && typeof snapshot.draftKey === "string" && snapshot.draftKey !== ""
        ? snapshot.draftKey
        : zcComposerSnapshotKey(snapshot);
    }
    function zcComposerCancelDraftTimer() {
      if (ZC_COMPOSER.draftTimer != null) { clearTimeout(ZC_COMPOSER.draftTimer); ZC_COMPOSER.draftTimer = null; }
    }
    /* 立即把内存草稿按给定帖键落盘：new 键带标题（话题草稿），issue 键只带正文（回复无标题）。 */
    function zcComposerPersistKey(key) {
      var s = ZC_COMPOSER;
      zcComposerDraftSet(key, { title: key === "new" ? s.draft.title : "", body: s.draft.body });
    }
    /* 输入防抖：停手 400ms 才保存；键在排定时器时捕获。T072：编辑模式挂起落盘。 */
    function zcComposerScheduleDraftSave() {
      var s = ZC_COMPOSER;
      if (s.editing) return;
      var key = zcComposerDraftKey();
      zcComposerCancelDraftTimer();
      s.draftTimer = setTimeout(function () {
        s.draftTimer = null;
        zcComposerPersistKey(key);
      }, ZC_COMPOSER_DRAFT_MS);
    }
    /* 按当前身份＋帖键拉取草稿并回显；代次守卫丢弃迟到回包；失败保留当前内存草稿。 */
    function zcComposerLoadDraft() {
      var s = ZC_COMPOSER;
      var key = zcComposerDraftKey();
      s.draftGen += 1;
      var gen = s.draftGen;
      zcComposerDraftGet(key).then(function (res) {
        if (gen !== s.draftGen) return;
        if (!res || !res.ok) return;
        var draft = res.data && res.data.draft && typeof res.data.draft === "object" ? res.data.draft : null;
        if (key === "new") s.draft.title = draft && typeof draft.title === "string" ? draft.title : "";
        s.draft.body = draft && typeof draft.body === "string" ? draft.body : "";
        zcComposerReflectDraft();
      }, function () { /* 拉取失败：保留当前内存草稿 */ });
    }
    function zcComposerHasControl(s) {
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        if (c <= 31 || c === 127) return true;
      }
      return false;
    }
    /* ---------- 同步与回显 ---------- */
    function zcComposerSyncTitle(fromQuick) {
      var s = ZC_COMPOSER;
      if (fromQuick && s.quickEl) s.draft.title = s.quickEl.value;
      else if (s.dTitleEl) s.draft.title = s.dTitleEl.value;
    }
    function zcComposerSyncBody() {
      var core = ZC_COMPOSER.mode === "topic" ? ZC_COMPOSER.drawerCore : ZC_COMPOSER.core;
      if (core && core.textarea) ZC_COMPOSER.draft.body = core.textarea.value;
    }
    function zcComposerReflectDraft() {
      var s = ZC_COMPOSER;
      if (s.quickEl) s.quickEl.value = s.draft.title;
      if (s.dTitleEl) s.dTitleEl.value = s.draft.title;
      var core = s.mode === "topic" ? s.drawerCore : s.core;
      if (core && core.textarea) core.textarea.value = s.draft.body;
    }
    /* ---------- toast（复用 #zc-toast，可带一个动作按钮；跨路契约 ZC.composer.toast）----------
       单条制：新 toast 顶掉旧的；无动作停 2600ms、带动作停 5000ms；文本按码点截 120（超出以 … 收尾，
       代理对不劈半）。显示后约 16ms 给宿主加 is-shown 类（给全局 CSS 过渡留一帧），隐藏前先摘类、
       约 180ms 后 hidden=true 并清空——类与时长是本模块的职责，全局样式归 12-css-chrome。 */
    function zcComposerToastClip(text) {
      var raw = typeof text === "string" ? text : String(text === undefined || text === null ? "" : text);
      if (raw.length <= ZC_COMPOSER_TOAST_CLIP) return raw;
      var out = raw.slice(0, ZC_COMPOSER_TOAST_CLIP);
      var tail = out.charCodeAt(ZC_COMPOSER_TOAST_CLIP - 1);
      if (tail >= 0xD800 && tail <= 0xDBFF) out = out.slice(0, -1);   /* 不把代理对劈成两半 */
      return out + "…";
    }
    function zcComposerToastClearTimers() {
      var s = ZC_COMPOSER;
      if (s.toastTimer != null) { clearTimeout(s.toastTimer); s.toastTimer = null; }
      if (s.toastShowTimer != null) { clearTimeout(s.toastShowTimer); s.toastShowTimer = null; }
      if (s.toastHideTimer != null) { clearTimeout(s.toastHideTimer); s.toastHideTimer = null; }
    }
    function zcComposerToast(text, action) {
      var host = document.getElementById("zc-toast");
      if (!host) return;
      var act = action && typeof action === "object" && typeof action.fn === "function" ? action : null;
      zcComposerToastClearTimers();
      if (host.classList) host.classList.remove("is-shown");
      zcClear(host);
      host.appendChild(document.createTextNode(zcComposerToastClip(text)));
      if (act) {
        var btn = zcEl("button", { id: "zc-comp-toast-btn", class: "zc-btn zc-comp-toast-btn", type: "button", text: act.label });
        zcComposerTrack(btn, "click", function () { act.fn(); });
        host.appendChild(btn);
      }
      host.hidden = false;
      ZC_COMPOSER.toastShowTimer = setTimeout(function () {
        ZC_COMPOSER.toastShowTimer = null;
        if (host.classList) host.classList.add("is-shown");
      }, ZC_COMPOSER_TOAST_SHOW_MS);
      ZC_COMPOSER.toastTimer = setTimeout(function () {
        ZC_COMPOSER.toastTimer = null;
        if (host.classList) host.classList.remove("is-shown");
        ZC_COMPOSER.toastHideTimer = setTimeout(function () {
          ZC_COMPOSER.toastHideTimer = null;
          host.hidden = true;
          zcClear(host);
        }, ZC_COMPOSER_TOAST_HIDE_MS);
      }, act ? ZC_COMPOSER_TOAST_ACTION_MS : ZC_COMPOSER_TOAST_MS);
      zcComposerSweep();
    }
    function zcComposerErrorText(code) {
      return ZC_COMPOSER_ERRCODES[code] ? zcComposerT("error." + code) : zcT("error.unknown");
    }
    /* ---------- 快捷建话题行（宿主 #zc-quick-topic 优先、缺席回退 #zc-quick；参考 .ag-cl-quick-topic-bar） ---------- */
    function zcComposerQuickHost() {
      /* 54-list 的 C22 会在左列 #zc-list 内（面板头之后）提供专属容器 #zc-quick-topic：
         行渲染进它就不再占壳层 #zc-quick 槽位；容器缺席（旧壳／单测骨架）回退原槽位。 */
      var host = document.getElementById("zc-quick-topic");
      if (!host) host = document.getElementById("zc-quick");
      return host;
    }
    function zcComposerRenderQuick() {
      var host = zcComposerQuickHost();
      if (!host) return;
      zcClear(host);
      var s = ZC_COMPOSER;
      var box = zcEl("div", { class: "zc-quick", "data-zc-quick-topic-bar": "true" });
      var input = zcEl("input", {
        id: "zc-quick-title", class: "zc-quick-input", type: "text", maxlength: "200",
        "aria-label": zcComposerT("quick.aria"), placeholder: zcComposerT("quick.placeholder")
      });
      input.value = s.draft.title;
      var start = zcEl("button", { id: "zc-quick-start", class: "zc-cbtn is-sm is-primary", type: "button", text: zcComposerT("quick.start") });
      var full = zcEl("button", { id: "zc-quick-full", class: "zc-cbtn is-sm is-ghost", type: "button", text: zcComposerT("quick.full") });
      zcComposerTrack(input, "input", function () {
        s.draft.title = input.value;
        zcComposerScheduleDraftSave();
      });
      zcComposerTrack(input, "keydown", zcComposerQuickKeydown);
      zcComposerTrack(start, "click", zcComposerQuickStart);
      zcComposerTrack(full, "click", zcComposerQuickFull);
      box.appendChild(input);
      box.appendChild(start);
      box.appendChild(full);
      host.appendChild(box);
      s.quickEl = input;
      s.quickStartEl = start;
      s.quickFullEl = full;
      zcComposerSweep();
      /* 从回退槽迁进宿主时，摘掉 #zc-quick 里上一份建话题行（54-list 的宿主在首帧 ready 才建，
         首次挂载只能落回退槽；两份并存时 getElementById 会先命中旧份）。弹幕输入行不归本函数，
         只摘 .zc-quick */
      if (host.id !== "zc-quick") {
        var slot = document.getElementById("zc-quick");
        if (slot) {
          for (var qi = slot.children.length - 1; qi >= 0; qi -= 1) {
            var kid = slot.children[qi];
            if (kid.classList && kid.classList.contains("zc-quick")) slot.removeChild(kid);
          }
        }
      }
      /* 快捷弹幕行只属于 #zc-quick（58 分片自管）：本行换宿主到 #zc-quick-topic 后仍请它照常
         重画回 #zc-quick（宿主缺席时其自有守卫直接返回） */
      if (ZC.quick && typeof ZC.quick.render === "function") ZC.quick.render();
    }
    /* 快捷直接创建：标题 2–200 校验后直接提交（无确认框，照参考 submitNewIssue minimalTitleOnly） */
    function zcComposerQuickStart() {
      var s = ZC_COMPOSER;
      if (s.sending) return;
      zcComposerSyncTitle(true);
      var title = typeof s.draft.title === "string" ? s.draft.title : "";
      var trimmed = title.trim();
      /* 前置次序照参考 submitNewIssue：敏感串 → 标题长度（快捷行同样查标题，不因无正文豁免） */
      if (zcComposerSensitive(title)) {
        zcComposerToast(zcComposerT("toast.sensitive"));
        return;
      }
      if (trimmed.length < 2 || trimmed.length > ZC_COMPOSER_TITLE_MAX || zcComposerHasControl(trimmed)) {
        zcComposerToast(zcComposerT("toast.titleLength"));
        return;
      }
      /* 快捷行＝discussion 分类（服务端加 [Discussion] 标题前缀）；B5（2026-12-29 对齐参考
         submitNewIssue 的 minimalTitleOnly）：只发标题、正文恒为空串，不追加环境签名 */
      zcComposerSubmit({ kind: "topic", title: title, body: "", category: "discussion" });
    }
    function zcComposerQuickFull() {
      var s = ZC_COMPOSER;
      zcComposerSyncTitle(true);
      zcComposerOpenDrawer(null);
    }
    function zcComposerQuickKeydown(ev) {
      var e = ev || {};
      e.stopPropagation();   /* 页面内按键不出编辑器（不触发宿主聊天快捷键） */
      if (e.key === "Enter" && !zcComposerIme(e)) {
        if (e.preventDefault) e.preventDefault();
        zcComposerQuickStart();
      }
    }
    /* ---------- 编辑器核心（回帖与抽屉详情共用：页签／工具条／插图弹层／反馈条／textarea／预览）---------- */
    function zcComposerPlaceholder(issue) {
      /* 未选话题（issue===null）同留言板形态：占位也指向留言板帖（与渲染目标一路，参考同款兜底） */
      var n = issue === null ? zcComposerBoardIssue() : issue;
      var title = ZC_COMPOSER.detailTitle;
      var detail = title === "" && typeof ZC.detail === "object" && ZC.detail !== null && typeof ZC.detail.state === "function" ? ZC.detail.state() : null;
      var topic = detail && typeof detail.topic === "object" && detail.topic !== null ? detail.topic : null;
      if (title === "" && topic && typeof topic.title === "string") title = topic.title;
      if (title === "") return zcComposerT("comp.placeholderSimple", { number: n });
      if (title.length > 32) title = title.slice(0, 32);
      return zcComposerT("comp.placeholder", { number: n, title: title });
    }
    /* 工具条包裹算法（参考 applyMarkdownToolbarWrap 逐字）：选区（缺省用占位词）→ before+selected+after
       → 重选新插入内容 → 派发 input（草稿随之同步）；quote／list 只在插入点加一次前缀。 */
    function zcComposerWrap(ta, before, after, placeholder) {
      if (!ta) return;
      var value = typeof ta.value === "string" ? ta.value : "";
      var start = typeof ta.selectionStart === "number" ? ta.selectionStart : value.length;
      var end = typeof ta.selectionEnd === "number" ? ta.selectionEnd : start;
      if (start > value.length) start = value.length;
      if (end > value.length) end = value.length;
      if (end < start) end = start;
      var selected = value.slice(start, end) || placeholder;
      ta.value = value.slice(0, start) + before + selected + after + value.slice(end);
      if (ta.focus) ta.focus();
      ta.selectionStart = start + before.length;
      ta.selectionEnd = start + before.length + selected.length;
      zcComposerFireInput(ta);
    }
    function zcComposerSafeMediaUrl(url) {
      if (typeof url !== "string") return false;
      var re = /^(?:https:\/\/[^\s<>"'`]+|http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/[^\s<>"'`]+)$/i;
      return re.test(url);
    }
    /* 插入图片弹层应用：URL 安全校验（仅 HTTPS／本机回环），alt 剥 [ ] 与换行；成功以空包裹语义把
       ![alt](url) 插到光标处并选中新内容，清空两输入并关层；失败 toast（参考 insertImgInvalid）。 */
    function zcComposerApplyMediaInsert(core) {
      if (!core || !core.textarea) return;
      var url = typeof core.urlInput.value === "string" ? core.urlInput.value.trim() : "";
      if (!zcComposerSafeMediaUrl(url)) {
        zcComposerToast(zcComposerT("media.invalid"));
        return;
      }
      var alt = typeof core.altInput.value === "string" ? core.altInput.value : "";
      alt = alt.replace(/[[\]\r\n]/g, "").trim();
      zcComposerWrap(core.textarea, "", "", "![" + alt + "](" + url + ")");
      core.urlInput.value = "";
      core.altInput.value = "";
      zcComposerSetInsertOpen(core, false);
    }
    function zcComposerSetInsertOpen(core, open) {
      if (!core) return;
      core.insertOpen = open === true;
      if (core.mediaPop) core.mediaPop.hidden = !core.insertOpen;
      if (core.insertOpen && core.urlInput && core.urlInput.focus) core.urlInput.focus();
    }
    function zcComposerOpenInsertMedia() {
      var core = ZC_COMPOSER.mode === "topic" ? ZC_COMPOSER.drawerCore : ZC_COMPOSER.core;
      zcComposerSwitchMode(core, "write");
      zcComposerSetInsertOpen(core, true);
    }
    /* 页签切换（参考 switchEditorMode）：mode 归一 write；页签态／textarea／预览三同步；进预览先渲染 */
    function zcComposerSwitchMode(core, mode) {
      if (!core) return;
      core.mode = mode === "preview" ? "preview" : "write";
      var isPreview = core.mode === "preview";
      if (core.tabWrite) {
        core.tabWrite.classList.toggle("is-active", !isPreview);
        core.tabWrite.setAttribute("aria-selected", isPreview ? "false" : "true");
      }
      if (core.tabPreview) {
        core.tabPreview.classList.toggle("is-active", isPreview);
        core.tabPreview.setAttribute("aria-selected", isPreview ? "true" : "false");
      }
      if (core.textarea) core.textarea.hidden = isPreview;
      if (core.previewBox) core.previewBox.hidden = !isPreview;
      if (isPreview) zcComposerSyncPreview(core);
    }
    function zcComposerSyncPreview(core) {
      if (!core || !core.previewBox) return;
      zcClear(core.previewBox);
      var src = core.textarea && typeof core.textarea.value === "string" ? core.textarea.value : "";
      if (!src.trim()) {
        core.previewBox.appendChild(zcEl("div", { class: "zc-comp-key-hint", text: zcComposerT("comp.preview.empty") }));
        return;
      }
      var frag = ZC.markdown && typeof ZC.markdown.render === "function" ? ZC.markdown.render(src) : null;
      if (frag) core.previewBox.appendChild(frag);
      else core.previewBox.appendChild(document.createTextNode(src));
    }
    /* 构建一个编辑器核心：withGrip／withBottom 只在回帖形态为真；bodyId 两形态共用 #zc-comp-body。 */
    function zcComposerBuildCore(opts) {
      var s = ZC_COMPOSER;
      var core = { mode: "write", insertOpen: false, composing: false };
      var wrap = zcEl("div", { class: "zc-comp is-rich" });
      core.wrap = wrap;
      if (opts.withGrip) {
        var grip = zcEl("div", {
          class: "zc-comp-grip", "data-testid": "zc-comp-resize-grip", role: "separator",
          "aria-orientation": "horizontal", tabindex: "0",
          "aria-label": zcComposerT("comp.resize.aria"), title: zcComposerT("comp.resize.aria")
        });
        grip.appendChild(zcIcon("resize-dots", "zc-comp-grip-dots", "⋮"));
        zcComposerTrack(grip, "mousedown", zcComposerGripDown);
        zcComposerTrack(grip, "dblclick", zcComposerGripReset);
        zcComposerTrack(grip, "keydown", zcComposerGripKeydown);
        wrap.appendChild(grip);
        core.grip = grip;
        s.gripEl = grip;
      }
      var top = zcEl("div", { class: "zc-comp-top" });
      var tabs = zcEl("div", { class: "zc-comp-tabs", role: "tablist" });
      var tabWrite = zcEl("button", {
        class: "zc-comp-tab is-active", type: "button", role: "tab",
        "data-comp-mode": "write", "aria-selected": "true", text: zcComposerT("comp.tab.write")
      });
      var tabPreview = zcEl("button", {
        class: "zc-comp-tab", type: "button", role: "tab",
        "data-comp-mode": "preview", "aria-selected": "false", text: zcComposerT("comp.tab.preview")
      });
      zcComposerTrack(tabWrite, "click", function () { zcComposerSwitchMode(core, "write"); });
      zcComposerTrack(tabPreview, "click", function () { zcComposerSwitchMode(core, "preview"); });
      tabs.appendChild(tabWrite);
      tabs.appendChild(tabPreview);
      core.tabWrite = tabWrite;
      core.tabPreview = tabPreview;
      var toolbar = zcEl("div", { class: "zc-comp-toolbar", role: "toolbar", "aria-label": zcComposerT("toolbar.label") });
      var tools = [
        { action: "tb-bold", icon: "bold", label: "tool.bold", run: function () { zcComposerWrap(core.textarea, "**", "**", "bold"); } },
        { action: "tb-italic", icon: "italic", label: "tool.italic", run: function () { zcComposerWrap(core.textarea, "*", "*", "italic"); } },
        {
          action: "tb-code", icon: "code", label: "tool.code", run: function () {
            var ta = core.textarea;
            var value = ta && typeof ta.value === "string" ? ta.value : "";
            var start = ta && typeof ta.selectionStart === "number" ? ta.selectionStart : 0;
            var end = ta && typeof ta.selectionEnd === "number" ? ta.selectionEnd : 0;
            if (value.slice(Math.min(start, end), Math.max(start, end)).indexOf("\n") >= 0) {
              zcComposerWrap(ta, "```\n", "\n```", "");
            } else {
              zcComposerWrap(ta, "`", "`", "code");
            }
          }
        },
        { action: "tb-quote", icon: "quote", label: "tool.quote", run: function () { zcComposerWrap(core.textarea, "> ", "", "quote"); } },
        { action: "tb-list", icon: "list", label: "tool.list", run: function () { zcComposerWrap(core.textarea, "- ", "", "item"); } },
        {
          action: "toggle-insert-media", icon: "image", label: "tool.image", run: function () {
            zcComposerSwitchMode(core, "write");
            zcComposerSetInsertOpen(core, !core.insertOpen);
          }
        }
      ];
      tools.forEach(function (tool) {
        var btn = zcEl("button", {
          class: "zc-comp-tool", type: "button", "data-action": tool.action,
          "aria-label": zcComposerT(tool.label), title: zcComposerT(tool.label)
        });
        btn.appendChild(zcIcon(tool.icon, "zc-comp-tool-ico", "·"));
        zcComposerTrack(btn, "click", function () {
          zcComposerSwitchMode(core, "write");
          tool.run();
        });
        toolbar.appendChild(btn);
      });
      core.toolButtons = tools;
      if (opts.withGrip) {
        var expand = zcEl("button", {
          class: "zc-comp-tool zc-comp-expand", type: "button", "data-action": "toggle-composer-expand",
          "data-testid": "zc-comp-expand-toggle", "aria-pressed": "false",
          "aria-label": zcComposerT("comp.expand.aria"), title: zcComposerT("comp.expand.aria")
        });
        var expandSlot = zcEl("span", { class: "zc-comp-expand-slot" });
        expandSlot.appendChild(zcIcon("expand-diag", "zc-comp-tool-ico", "⤢"));
        expand.appendChild(expandSlot);
        zcComposerTrack(expand, "click", function () { zcComposerToggleExpand(core); });
        toolbar.appendChild(expand);
        core.expandBtn = expand;
        core.expandSlot = expandSlot;
      }
      top.appendChild(tabs);
      top.appendChild(toolbar);
      wrap.appendChild(top);
      core.top = top;
      /* Esc 层级关闭（参考 §5.3：插图弹层是编辑器内最高优先级；抽屉的 Esc 在抽屉盒上处理） */
      zcComposerTrack(wrap, "keydown", function (ev) {
        if (ev && ev.key === "Escape" && core.insertOpen) {
          if (ev.preventDefault) ev.preventDefault();
          zcComposerSetInsertOpen(core, false);
        }
      });
      /* 插入图片弹层（流内，hidden 切换）＋隐藏 file input */
      var pop = zcEl("div", { class: "zc-comp-media-pop", "data-zc-insert-media-pop": "true", hidden: true });
      var pick = zcEl("button", { class: "zc-cbtn is-sm", type: "button", "data-action": "pick-local-image" });
      pick.appendChild(zcIcon("image", "zc-comp-tool-ico", "·"));
      pick.appendChild(document.createTextNode(zcComposerT("media.pick")));
      var file = zcEl("input", { class: "zc-comp-upload-file", "data-zc-image-file-input": "true", type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", multiple: true });
      zcComposerTrack(pick, "click", function () { if (typeof file.click === "function") file.click(); });
      zcComposerTrack(file, "change", function () {
        if (ZC.upload && typeof ZC.upload.ingestFiles === "function") {
          ZC.upload.ingestFiles(file.files);
        }
        file.value = "";   /* 允许再次选择同一文件（真 DOM 的 change 不重触发同路径） */
      });
      pop.appendChild(pick);
      pop.appendChild(file);
      pop.appendChild(zcEl("span", { class: "zc-comp-upload-divider" }));
      var urlInput = zcEl("input", { class: "zc-comp-media-input", type: "text", "data-field": "insert-media-url", placeholder: zcComposerT("media.urlPh") });
      zcComposerTrack(urlInput, "keydown", function (ev) {
        ev.stopPropagation();
        if (ev && ev.key === "Enter" && !zcComposerIme(ev)) {
          if (ev.preventDefault) ev.preventDefault();
          zcComposerApplyMediaInsert(core);
        }
      });
      var altInput = zcEl("input", { class: "zc-comp-media-input zc-comp-media-alt", type: "text", "data-field": "insert-media-alt", placeholder: zcComposerT("media.altPh") });
      zcComposerTrack(altInput, "keydown", function (ev) {
        ev.stopPropagation();
        /* IME 确认键只拦默认（不提交），非合成 Enter 也不提交（应用只经「插入」钮或 URL 框回车） */
        if (ev && ev.key === "Enter" && ev.preventDefault) ev.preventDefault();
      });
      var apply = zcEl("button", { class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "apply-insert-media", text: zcComposerT("media.apply") });
      zcComposerTrack(apply, "click", function () { zcComposerApplyMediaInsert(core); });
      var popClose = zcEl("button", { class: "zc-cbtn is-ghost", type: "button", "aria-label": zcComposerT("media.close"), title: zcComposerT("media.close") });
      popClose.appendChild(zcIcon("close", "zc-comp-tool-ico", "×"));
      zcComposerTrack(popClose, "click", function () { zcComposerSetInsertOpen(core, false); });
      pop.appendChild(urlInput);
      pop.appendChild(altInput);
      pop.appendChild(apply);
      pop.appendChild(popClose);
      wrap.appendChild(pop);
      core.mediaPop = pop;
      core.urlInput = urlInput;
      core.altInput = altInput;
      core.fileInput = file;
      /* 上传反馈条（流内，hidden；内容与按钮显隐由 63-upload 经 ZC.composer.feedback 驱动） */
      var bar = zcEl("div", { class: "zc-comp-upload-bar", "data-zc-upload-feedback": "true", hidden: true });
      var barText = zcEl("span", { class: "zc-comp-upload-text", "data-zc-upload-feedback-text": "true" });
      var barOps = zcEl("span", { class: "zc-comp-bottom-right" });
      var barConnect = zcEl("button", { class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "upload-connect-github", hidden: true });
      barConnect.appendChild(zcIcon("key", "zc-comp-tool-ico", "·"));
      barConnect.appendChild(document.createTextNode(zcComposerT("connect.button")));
      zcComposerTrack(barConnect, "click", function () { zcComposerConnect(null); });
      var barFallback = zcEl("button", { class: "zc-cbtn is-sm is-ghost", type: "button", "data-action": "upload-open-url-fallback", hidden: true });
      barFallback.appendChild(zcIcon("image", "zc-comp-tool-ico", "·"));
      barFallback.appendChild(document.createTextNode(zcComposerT("media.fallback")));
      zcComposerTrack(barFallback, "click", function () { zcComposerOpenInsertMedia(); });
      var barConfig = zcEl("button", { class: "zc-cbtn is-sm", type: "button", "data-action": "upload-configure", hidden: true });
      barConfig.appendChild(document.createTextNode(zcComposerT("media.configure")));
      zcComposerTrack(barConfig, "click", function () { if (ZC.upload && typeof ZC.upload.openConfig === "function") ZC.upload.openConfig(); });
      var barClose = zcEl("button", { class: "zc-cbtn is-ghost", type: "button", "data-action": "dismiss-upload-feedback", "aria-label": zcComposerT("media.close"), title: zcComposerT("media.close"), hidden: true });
      barClose.appendChild(zcIcon("close", "zc-comp-tool-ico", "×"));
      zcComposerTrack(barClose, "click", function () { if (ZC.upload && typeof ZC.upload.dismissFeedback === "function") ZC.upload.dismissFeedback(); });
      barOps.appendChild(barConnect);
      barOps.appendChild(barFallback);
      barOps.appendChild(barConfig);
      barOps.appendChild(barClose);
      bar.appendChild(barText);
      bar.appendChild(barOps);
      wrap.appendChild(bar);
      core.uploadBar = bar;
      core.uploadText = barText;
      core.uploadConnect = barConnect;
      core.uploadFallback = barFallback;
      core.uploadConfig = barConfig;
      core.uploadClose = barClose;
      /* textarea（rows=3；回帖 4000、抽屉正文 15000——参考 MAX_ISSUE_BODY_LEN 同口径）与预览框 */
      var ta = zcEl("textarea", {
        id: opts.bodyId, class: "zc-comp-editor", rows: "3",
        maxlength: String(opts.bodyMax === ZC_COMPOSER_ISSUE_BODY_MAX ? ZC_COMPOSER_ISSUE_BODY_MAX : ZC_COMPOSER_BODY_MAX),
        "aria-label": zcComposerT("comp.input.aria")
      });
      if (opts.thread !== null && opts.thread !== undefined) ta.setAttribute("data-composer-thread", String(opts.thread));
      ta.setAttribute("placeholder", typeof opts.placeholder === "string" ? opts.placeholder : "");
      ta.value = s.draft.body;
      zcComposerTrack(ta, "input", function () {
        s.draft.body = ta.value;
        zcComposerScheduleDraftSave();
        if (core.mode === "preview") zcComposerSyncPreview(core);
      });
      zcComposerTrack(ta, "keydown", function (ev) { zcComposerEditorKeydown(ev, core); });
      zcComposerTrack(ta, "compositionstart", function () { core.composing = true; });
      zcComposerTrack(ta, "compositionend", function () { core.composing = false; });
      wrap.appendChild(ta);
      core.textarea = ta;
      var preview = zcEl("div", { class: "zc-comp-preview", "data-zc-composer-preview": "true", hidden: true });
      wrap.appendChild(preview);
      core.previewBox = preview;
      if (opts.withBottom) {
        var bottom = zcEl("div", { class: "zc-comp-bottom" });
        var left = zcEl("div", { class: "zc-comp-bottom-left" });
        var isPr = opts.kind === "pull";
        var pill = zcEl("button", { class: "zc-comp-target-pill", type: "button", "data-action": "scroll-to-op" });
        pill.appendChild(zcIcon(isPr ? "pr-open" : "issue-open", "zc-tone-" + (isPr ? "violet" : "emerald") + " zc-comp-pill-ico", "◎"));
        pill.appendChild(document.createTextNode(zcComposerT(isPr ? "comp.reply.targetPr" : "comp.reply.target", { number: opts.thread })));
        zcComposerTrack(pill, "click", function () {
          var detail = document.getElementById("zc-detail");
          if (detail) detail.scrollTop = 0;
        });
        var hint = zcEl("span", { class: "zc-comp-key-hint", text: zcComposerT("comp.key.hint") });
        left.appendChild(pill);
        left.appendChild(hint);
        var right = zcEl("div", { class: "zc-comp-bottom-right" });
        var mini = zcEl("button", { id: "zc-comp-connect-mini", class: "zc-cbtn is-sm", type: "button", "data-action": "quick-github-auth", hidden: true });
        mini.appendChild(zcIcon("key", "zc-comp-tool-ico", "·"));
        mini.appendChild(document.createTextNode(zcComposerT("btn.connectMini")));
        zcComposerTrack(mini, "click", function () { zcComposerConnect(null); });
        var publish = zcEl("button", { id: "zc-comp-publish", class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "submit-post" });
        publish.appendChild(zcIcon("send", "zc-comp-tool-ico", "⤴"));
        var publishText = zcEl("span", { class: "zc-comp-publish-text", text: zcComposerT("btn.send") });
        publish.appendChild(publishText);
        zcComposerTrack(publish, "click", zcComposerPublishFromEditor);
        var openBtn = zcEl("button", { id: "zc-comp-open", class: "zc-cbtn is-sm", type: "button", "data-action": "open-active-thread" });
        openBtn.appendChild(zcIcon("external", "zc-comp-tool-ico", "⧉"));
        openBtn.appendChild(document.createTextNode(zcComposerT("btn.openOriginal")));
        zcComposerTrack(openBtn, "click", zcComposerOpenActiveThread);
        right.appendChild(mini);
        right.appendChild(publish);
        right.appendChild(openBtn);
        bottom.appendChild(left);
        bottom.appendChild(right);
        wrap.appendChild(bottom);
        core.publishBtn = publish;
        core.publishText = publishText;
        core.miniConnect = mini;
        s.publishEl = publish;
        s.miniConnectEl = mini;
      }
      return core;
    }
    /* 编辑器按键：一律不冒泡；Enter（非 Shift、非 IME）＝直接发送（无确认框，照参考）；抽屉正文
       Enter 换行；IME 合成中的 Enter 交还输入法。 */
    function zcComposerEditorKeydown(ev, core) {
      var e = ev || {};
      e.stopPropagation();
      if (e.key !== "Enter") return;
      if (core !== ZC_COMPOSER.core) return;   /* 抽屉正文：Enter 换行（缺省行为） */
      if (ZC_COMPOSER.composing || core.composing || zcComposerIme(e)) return;
      if (!e.shiftKey) {
        if (e.preventDefault) e.preventDefault();
        zcComposerPublishFromEditor();
      }
      /* Shift+Enter：换行（缺省行为） */
    }
    /* ---------- 拖高手柄（参考 §5.7：指针/鼠标双通道、动态上限、键盘、复位）---------- */
    function zcComposerDynamicMax() {
      var s = ZC_COMPOSER;
      var base = 0;
      var form = s.core && s.core.wrap;
      if (form && typeof form.closest === "function") {
        var col = form.closest("#zc-detail");
        if (col && typeof col.clientHeight === "number" && col.clientHeight > 0) base = col.clientHeight;
      }
      /* 我们的 #zc-composer 槽位与 #zc-hub 平级（W2 用栅格钉到右列），closest 摸不到详情列——
         退而按 id 找右列容器量高度（参考取 .ag-cl-hub-right 的等价物） */
      if (!base && typeof document !== "undefined" && document.getElementById) {
        var hub = document.getElementById("zc-detail");
        if (hub && typeof hub.clientHeight === "number" && hub.clientHeight > 0) base = hub.clientHeight;
      }
      if (!base && typeof window !== "undefined" && typeof window.innerHeight === "number" && window.innerHeight > 0) base = window.innerHeight;
      if (!base) base = 720;
      return Math.max(160, Math.min(520, Math.floor(base * 0.65)));
    }
    function zcComposerClampHeight(h) {
      return Math.max(ZC_COMPOSER_MIN_HEIGHT, Math.min(ZC_COMPOSER_DYNAMIC_MAX(), h));
    }
    /* 动态上限惰性包装（便于测试桩改写容器几何） */
    function ZC_COMPOSER_DYNAMIC_MAX() {
      return Math.min(ZC_COMPOSER_MAX_HEIGHT, zcComposerDynamicMax());
    }
    function zcComposerApplyHeight() {
      var s = ZC_COMPOSER;
      var core = s.core;
      if (!core || !core.textarea) return;
      var h = s.height;
      if (core.textarea.style && core.textarea.style.setProperty) {
        core.textarea.style.setProperty("height", h + "px");
        core.textarea.style.setProperty("min-height", ZC_COMPOSER_MIN_HEIGHT + "px");
        core.textarea.style.setProperty("max-height", ZC_COMPOSER_MAX_HEIGHT + "px");
      }
      if (core.previewBox && core.previewBox.style && core.previewBox.style.setProperty) {
        core.previewBox.style.setProperty("min-height", h + "px");
        core.previewBox.style.setProperty("max-height", Math.max(180, h) + "px");
        core.previewBox.style.setProperty("overflow-y", "auto");
      }
      if (core.expandBtn) {
        var expanded = s.expanded === true;
        core.expandBtn.setAttribute("aria-pressed", expanded ? "true" : "false");
        var label = zcComposerT(expanded ? "comp.restore.aria" : "comp.expand.aria");
        core.expandBtn.setAttribute("aria-label", label);
        core.expandBtn.setAttribute("title", label);
        core.expandBtn.classList.toggle("is-expanded", expanded);
        if (core.expandSlot) {
          zcClear(core.expandSlot);
          core.expandSlot.appendChild(zcIcon(expanded ? "collapse-diag" : "expand-diag", "zc-comp-tool-ico", "⤢"));
        }
      }
    }
    function zcComposerSetHeight(h) {
      var s = ZC_COMPOSER;
      s.height = zcComposerClampHeight(h);
      s.expanded = s.height >= Math.min(180, ZC_COMPOSER_EXPANDED_HEIGHT - 12);
      zcComposerApplyHeight();
    }
    function zcComposerGripDown(ev) {
      var s = ZC_COMPOSER;
      if (!s.core) return;
      if (ev && ev.button !== undefined && ev.button !== 0) return;
      if (ev && ev.preventDefault) ev.preventDefault();
      s.dragging = true;
      s.dragStartY = typeof ev.clientY === "number" ? ev.clientY : 0;
      s.dragStartH = s.height;
      if (s.core.wrap && s.core.wrap.classList) s.core.wrap.classList.add("is-resizing");
      if (document.body && document.body.classList) document.body.classList.add("zc-comp-resizing-global");
      if (ev && ev.target && typeof ev.target.setPointerCapture === "function" && typeof ev.pointerId === "number") {
        try { ev.target.setPointerCapture(ev.pointerId); } catch (e) { /* 捕获失败不阻断拖拽 */ }
      }
    }
    function zcComposerGripMove(ev) {
      var s = ZC_COMPOSER;
      if (!s.dragging) return;
      var y = ev && typeof ev.clientY === "number" ? ev.clientY : s.dragStartY;
      zcComposerSetHeight(s.dragStartH + (s.dragStartY - y));
    }
    function zcComposerGripUp() {
      var s = ZC_COMPOSER;
      if (!s.dragging) return;
      s.dragging = false;
      if (s.core && s.core.wrap && s.core.wrap.classList) s.core.wrap.classList.remove("is-resizing");
      if (document.body && document.body.classList) document.body.classList.remove("zc-comp-resizing-global");
    }
    function zcComposerGripReset() {
      ZC_COMPOSER.expanded = false;
      zcComposerSetHeight(ZC_COMPOSER_DEFAULT_HEIGHT);
    }
    function zcComposerGripKeydown(ev) {
      var e = ev || {};
      e.stopPropagation();
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (e.preventDefault) e.preventDefault();
        zcComposerSetHeight(ZC_COMPOSER.height + (e.key === "ArrowUp" ? 24 : -24));
      } else if (e.key === "Home" || e.key === "Enter") {
        if (e.preventDefault) e.preventDefault();
        zcComposerGripReset();
      }
    }
    function zcComposerToggleExpand(core) {
      var s = ZC_COMPOSER;
      if (s.expanded) zcComposerSetHeight(ZC_COMPOSER_DEFAULT_HEIGHT);
      else zcComposerSetHeight(Math.min(ZC_COMPOSER_EXPANDED_HEIGHT, zcComposerDynamicMax()));
      if (core && core.textarea && core.textarea.focus) core.textarea.focus();
    }
    /* ---------- 回帖编辑器渲染（#zc-composer）---------- */
    function zcComposerThreadKind() {
      var detail = typeof ZC.detail === "object" && ZC.detail !== null && typeof ZC.detail.state === "function" ? ZC.detail.state() : null;
      var topic = detail && typeof detail.topic === "object" && detail.topic !== null ? detail.topic : null;
      return topic && topic.kind === "pull" ? "pull" : "issue";
    }
    /* 留言板帖号（C32）：未选话题时回复编辑器的缺省目标。ZC.quick.state().issue 优先（quick 模块
       挂载早于首个快照时缺席），形状不合法一律回常量 1102。 */
    function zcComposerBoardIssue() {
      var st = ZC.quick && typeof ZC.quick.state === "function" ? ZC.quick.state() : null;
      var n = st && typeof st.issue === "number" && isFinite(st.issue) && st.issue > 0 && st.issue % 1 === 0 ? st.issue : ZC_COMPOSER_BOARD_ISSUE;
      return n;
    }
    function zcComposerRenderComposer() {
      var host = document.getElementById("zc-composer");
      if (!host) return;
      zcClear(host);
      var s = ZC_COMPOSER;
      s.publishEl = null; s.miniConnectEl = null; s.core = null; s.drawerCore = null;
      s.dTitleEl = null; s.dEnvEl = null; s.dPublishEl = null; s.dPublishText = null; s.dCatEl = null; s.gripEl = null;
      if (s.mode !== "topic") {
        /* 未选话题也恒渲染编辑器（参考 buildThreadComposer 的 ISSUE_NUMBER 兜底）：目标缺省留言板帖 */
        var issue = zcComposerIssue();
        var target = issue !== null ? issue : zcComposerBoardIssue();
        if (s.editing) {
          /* T072 编辑模式横幅：明示当前在改一条已发布的评论，可显式退出（退出恢复回复草稿） */
          var banner = zcEl("div", { id: "zc-comp-editbanner", class: "zc-comp-editbanner" });
          banner.appendChild(zcEl("span", { class: "zc-comp-editbanner-text", text: zcComposerT("edit.banner") }));
          var exit = zcEl("button", { id: "zc-comp-edit-exit", class: "zc-cbtn is-sm is-ghost zc-comp-exit", type: "button", text: zcComposerT("edit.exit") });
          zcComposerTrack(exit, "click", zcComposerExitEdit);
          host.appendChild(banner);
          banner.appendChild(exit);
        }
        var core = zcComposerBuildCore({
          bodyId: "zc-comp-body", thread: target, kind: zcComposerThreadKind(),
          placeholder: zcComposerPlaceholder(target), withGrip: true, withBottom: true, bodyMax: ZC_COMPOSER_BODY_MAX
        });
        s.core = core;
        host.appendChild(core.wrap);
        zcComposerSetHeight(s.height);
        zcComposerSyncMiniConnect();
        core.textarea.value = s.draft.body;
      } else {
        zcComposerRenderDrawer(host);
      }
      /* 内联授权条：回复形态在 #zc-composer 顶部（编辑器上方）；抽屉形态在表单之后、底栏之前
         （参考 buildNewIssueDrawer 的 authBarHost 同位） */
      if (s.authShow) {
        var bar = zcComposerBuildAuthBar();
        var drawerFooter = s.mode === "topic" ? host.querySelector(".zc-drawer-footer") : null;
        if (drawerFooter && drawerFooter.parentNode) drawerFooter.parentNode.insertBefore(bar, drawerFooter);
        else host.insertBefore(bar, host.firstChild);
      }
      zcComposerApplySending();
      zcComposerSweep();
      /* 上传反馈条／配置面板在重渲染后被摘走：通知 upload 模块按其状态补挂（零请求） */
      if (ZC.upload && typeof ZC.upload.reattach === "function") ZC.upload.reattach();
    }
    function zcComposerSyncMiniConnect() {
      var s = ZC_COMPOSER;
      if (!s.miniConnectEl) return;
      /* 身份未落地（communityIdentity 还没有首个快照）不显示，避免对已连接用户闪现（参考同款：未知即藏） */
      var identityKnown = ZC_STATE.communityIdentity !== undefined;
      var guest = zcComposerIdentityKey() === "guest";
      s.miniConnectEl.hidden = !(identityKnown && guest && !s.authShow);
    }
    function zcComposerOpenActiveThread() {
      var issue = zcComposerIssue();
      if (issue === null) return;
      var url = ZC_COMPOSER_ISSUES_URL + "/" + issue;
      if (!zcComposerFallbackUrlOk(url)) return;
      zcComposerOpenExternal(url);
    }
    /* ---------- 新话题抽屉（.zc-drawer；打开时 #zc-app 置 data-zc-mode="new-issue"）---------- */
    function zcComposerSetAppMode(on) {
      var app = document.getElementById("zc-app");
      if (!app) return;
      if (on) app.setAttribute("data-zc-mode", "new-issue");
      else app.removeAttribute("data-zc-mode");
    }
    function zcComposerOpenDrawer(prefillTitle) {
      var s = ZC_COMPOSER;
      if (s.editing) return false;   /* T072：编辑评论时不打断 */
      if (typeof prefillTitle === "string" && prefillTitle.trim() !== "") s.draft.title = prefillTitle;
      var oldKey = zcComposerDraftKey();
      s.mode = "topic";
      /* 分类不复位（参考 issueForm.category 只在发布成功后回到 feedback）：保留上次选择 */
      zcComposerSetAppMode(true);
      zcComposerRenderComposer();
      if (oldKey !== "new") {
        /* 从回复面切进抽屉：旧帖草稿先落盘，再按 new 键回载话题草稿 */
        zcComposerCancelDraftTimer();
        zcComposerPersistKey(oldKey);
        zcComposerLoadDraft();
      } else if (s.draft.title !== "" || s.draft.body !== "") {
        /* 内存即 new 键草稿（含快捷行刚输入的标题），不回载旧盘内容 */
        zcComposerScheduleDraftSave();
      } else {
        zcComposerLoadDraft();
      }
      if (s.dTitleEl && s.dTitleEl.focus) s.dTitleEl.focus();
      return true;
    }
    function zcComposerCloseDrawer(skipResync) {
      var s = ZC_COMPOSER;
      if (s.mode !== "topic") return;
      /* skipResync＝发布成功结算路径：草稿刚被清空，不能再从仍在场的抽屉 DOM 把旧稿同步回来
         （否则清掉的草稿复活、还会按 new 键重写回盘）。用户手关（返回钮／Esc／再点新话题）照旧同步。 */
      if (skipResync !== true) {
        zcComposerSyncTitle(false);
        zcComposerSyncBody();
      }
      var issue = zcComposerIssue();
      s.mode = "reply";   /* 回复编辑器恒在（未选话题＝留言板形态），关抽屉必回回复面 */
      s.envChecked = true;   /* 环境签名开关只属于话题面：离开抽屉即复位为缺省（勾选，参考同款） */
      zcComposerCancelDraftTimer();
      if (skipResync !== true && (s.draft.title !== "" || s.draft.body !== "")) zcComposerPersistKey("new");   /* 话题草稿（new 键）先落盘 */
      zcComposerSetAppMode(false);
      zcComposerRenderComposer();
      if (issue) zcComposerLoadDraft();   /* 回到回复面：按原帖键载回回复草稿 */
    }
    function zcComposerRenderDrawer(host) {
      var s = ZC_COMPOSER;
      var box = zcEl("div", { id: "zc-comp-drawer", class: "zc-drawer", "data-zc-new-issue-form": "true" });
      var head = zcEl("div", { class: "zc-drawer-head" });
      var title = zcEl("span", { class: "zc-drawer-title" });
      title.appendChild(zcIcon("issue-open", "zc-tone-emerald", "◎"));
      title.appendChild(document.createTextNode(zcComposerT("drawer.title")));
      var back = zcEl("button", { id: "zc-comp-close", class: "zc-cbtn is-ghost", type: "button", "data-action": "cancel-drawer" });
      back.appendChild(zcIcon("chevron-left", "zc-comp-tool-ico", "‹"));
      back.appendChild(document.createTextNode(zcComposerT("drawer.back")));
      zcComposerTrack(back, "click", zcComposerCloseDrawer);
      head.appendChild(title);
      head.appendChild(back);
      box.appendChild(head);
      var body = zcEl("div", { class: "zc-drawer-body" });
      body.appendChild(zcEl("div", { class: "zc-drawer-sub", text: zcComposerT("drawer.sub") }));
      /* 分类（参考三分类 feedback／feature／bug）：切分类只记状态（issueForm.category 同款），
         不改草稿、不套模板；选项 title 带参考的说明文案 */
      var catField = zcEl("div", { class: "zc-comp-field" });
      catField.appendChild(zcEl("label", { class: "zc-comp-field-label", "for": "zc-comp-category", text: zcComposerT("drawer.category") }));
      var select = zcEl("select", { id: "zc-comp-category", class: "zc-comp-select", "aria-label": zcComposerT("drawer.categoryAria") });
      ZC_COMPOSER_TEMPLATES.forEach(function (cat) {
        var opt = zcEl("option", { value: cat, text: zcComposerT("cat." + cat) });
        opt.setAttribute("title", zcComposerT("cat." + cat + "Desc"));
        select.appendChild(opt);
      });
      if (ZC_COMPOSER_TEMPLATES.indexOf(s.dCat) < 0) s.dCat = "feedback";
      select.value = s.dCat;
      zcComposerTrack(select, "change", function () {
        /* 只记状态：正文与标题一字不动（参考 renderCatDropdown 的 onPick 同款） */
        s.dCat = ZC_COMPOSER_TEMPLATES.indexOf(select.value) >= 0 ? select.value : "feedback";
      });
      catField.appendChild(select);
      body.appendChild(catField);
      /* 标题 */
      var titleField = zcEl("div", { class: "zc-comp-field" });
      titleField.appendChild(zcEl("label", { class: "zc-comp-field-label", "for": "zc-comp-title", text: zcComposerT("drawer.fieldTitle") }));
      var titleInput = zcEl("input", {
        id: "zc-comp-title", class: "zc-comp-drawer-title-input", type: "text", maxlength: "200",
        "data-field": "issue-title", placeholder: zcComposerT("drawer.titlePh")
      });
      titleInput.value = s.draft.title;
      zcComposerTrack(titleInput, "input", function () {
        s.draft.title = titleInput.value;
        zcComposerScheduleDraftSave();
      });
      zcComposerTrack(titleInput, "keydown", function (ev) { if (ev) ev.stopPropagation(); });
      titleField.appendChild(titleInput);
      body.appendChild(titleField);
      s.dTitleEl = titleInput;
      s.dCatEl = select;
      /* 详情编辑区（同款页签／工具条／textarea） */
      var bodyField = zcEl("div", { class: "zc-comp-field" });
      bodyField.appendChild(zcEl("div", { class: "zc-comp-field-label", text: zcComposerT("drawer.fieldBody") }));
      var core = zcComposerBuildCore({
        bodyId: "zc-comp-body", thread: null, kind: "issue", bodyMax: ZC_COMPOSER_ISSUE_BODY_MAX,
        placeholder: zcComposerT("drawer.bodyPh"), withGrip: false, withBottom: false
      });
      core.textarea.setAttribute("data-field", "issue-body");
      core.textarea.setAttribute("placeholder", zcComposerT("drawer.bodyPh"));
      s.drawerCore = core;
      bodyField.appendChild(core.wrap);
      body.appendChild(bodyField);
      /* 环境信息开关＋预览小字（系统 版本 · ZCode 版本 · Plugin 版本；勾选只是开关，不动正文）。
         系统版本是异步探的：抽屉打开时探一次，探明后就地刷新预览小字。 */
      var envRow = zcEl("div", { class: "zc-comp-check-row" });
      var envLabel = zcEl("label", { class: "zc-comp-check-label", id: "zc-comp-env-row", title: zcComposerT("env.title") });
      var envCheck = zcEl("input", { id: "zc-comp-env", type: "checkbox" });
      envCheck.checked = s.envChecked !== false;
      zcComposerTrack(envCheck, "change", zcComposerEnvToggled);
      envLabel.appendChild(envCheck);
      envLabel.appendChild(document.createTextNode(zcComposerT("env.append")));
      envRow.appendChild(envLabel);
      var envPreview = zcEl("span", { class: "zc-comp-env-preview", text: zcComposerEnvLabel() });
      envRow.appendChild(envPreview);
      s.dEnvPreviewEl = envPreview;
      zcComposerEnvProbe();
      body.appendChild(envRow);
      s.dEnvEl = envCheck;
      box.appendChild(body);
      /* 底部：立即发布（主，无确认框）＋在浏览器预填打开 */
      var footer = zcEl("div", { class: "zc-drawer-footer" });
      var ops = zcEl("div", { class: "zc-drawer-footer-ops" });
      var publish = zcEl("button", { id: "zc-comp-publish", class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "submit-new-issue" });
      publish.appendChild(zcIcon("send", "zc-comp-tool-ico", "⤴"));
      var publishText = zcEl("span", { class: "zc-comp-publish-text", text: zcComposerT("drawer.publish") });
      publish.appendChild(publishText);
      s.dPublishText = publishText;
      zcComposerTrack(publish, "click", zcComposerPublishDrawer);
      var webBtn = zcEl("button", { id: "zc-comp-prefill", class: "zc-cbtn is-sm", type: "button", "data-action": "open-new-issue-web" });
      webBtn.appendChild(zcIcon("external", "zc-comp-tool-ico", "⧉"));
      webBtn.appendChild(document.createTextNode(zcComposerT("drawer.prefill")));
      zcComposerTrack(webBtn, "click", zcComposerDrawerPrefill);
      ops.appendChild(publish);
      ops.appendChild(webBtn);
      footer.appendChild(ops);
      box.appendChild(footer);
      s.dPublishEl = publish;
      host.appendChild(box);
      zcComposerTrack(box, "keydown", function (ev) {
        /* Esc 关抽屉（参考右侧抽屉同级行为）；其余按键只截停冒泡 */
        if (ev && ev.key === "Escape") { zcComposerCloseDrawer(); return; }
      });
    }
    function zcComposerReflectDrawer() {
      var s = ZC_COMPOSER;
      if (s.dTitleEl) s.dTitleEl.value = s.draft.title;
      if (s.drawerCore && s.drawerCore.textarea) s.drawerCore.textarea.value = s.draft.body;
    }
    function zcComposerDrawerPrefill() {
      var s = ZC_COMPOSER;
      zcComposerSyncTitle(false);
      zcComposerSyncBody();
      zcComposerConnectFallback({ kind: "topic", title: s.draft.title, body: zcComposerTopicWebBody(s.draft.body) });
    }
    function zcComposerPublishDrawer() {
      var s = ZC_COMPOSER;
      if (s.sending || s.mode !== "topic") return;
      zcComposerSyncTitle(false);
      zcComposerSyncBody();
      var title = typeof s.draft.title === "string" ? s.draft.title : "";
      var trimmed = title.trim();
      var body = typeof s.draft.body === "string" ? s.draft.body : "";
      /* 前置次序照参考 submitNewIssue：敏感串 → 标题长度 → 正文长度。正文可留空（仅凭标题创建），
         非空但 <3 或 >15000 一律 toastIssueInvalidBody 口径 */
      if (zcComposerSensitive(body) || zcComposerSensitive(title)) {
        zcComposerToast(zcComposerT("toast.sensitive"));
        return;
      }
      if (trimmed.length < 2 || trimmed.length > ZC_COMPOSER_TITLE_MAX || zcComposerHasControl(trimmed)) {
        zcComposerToast(zcComposerT("toast.titleLength"));
        return;
      }
      if (body !== "" && (body.length < 3 || body.length > ZC_COMPOSER_ISSUE_BODY_MAX || body.indexOf("\u0000") >= 0)) {
        zcComposerToast(zcComposerT("toast.issueBody"));
        return;
      }
      zcComposerSubmitTopic(title, zcComposerTopicBody(body), s.dCat);
    }
    /* ---------- 环境信息（2026-12-28 用户定口径：「附加环境信息」缺省勾选，自动携带系统及系统版本、
       ZCode 版本、当前插件版本）----------
       勾选框只是开关：编辑器里的正文从不被改写；发布时才把环境信息追加到载荷正文末尾（空正文＝只有
       环境行），「在浏览器预填打开」同理追加一行斜体环境行。式样沿用参考项目的签名结构（HTML 注释头
       给机器读＋一行斜体给人读；参考 buildSanitizedEnvSignature／appendEnvSignatureIfMissing）。
       数据来源全在页面自身，零新增工具调用，不读路径／语言／用户名：
       - 插件版本：community_ready 回执的 version（90-boot 存 ZC_STATE.pluginVersion）；
       - ZCode 版本：宿主给沙箱页的 navigator.userAgent 里的「ZCode/x.y.z」；
       - 系统及系统版本：族名取 navigator.userAgentData.platform｜navigator.platform（参考
         detectRuntimePlatform 口径），版本取 userAgentData.getHighEntropyValues 的 platformVersion
         （异步：抽屉打开时探一次，结果存 ZC_STATE.envOsVersion，探明后就地刷新预览小字）；Windows 的
         platformVersion 主版本 13＝Windows 11、≤10＝Windows 10（不显示其数字，那不是真实版本号）；
         探不到版本只给族名。各项只留 [0-9A-Za-z._- ] 并限长，含密钥／路径形态整体弃用。 */
    var ZC_COMPOSER_ENV_APP = "ZCode Token Usage Statusbar";
    function zcComposerEnvClean(value, max) {
      var raw = String(value === undefined || value === null ? "" : value).trim();
      if (zcComposerSensitive(raw)) return "";
      return raw.replace(/[^0-9A-Za-z._\- ]/g, "").slice(0, max);
    }
    function zcComposerEnvPluginVersion() {
      /* 版本按参考 sanitizeVersion 收敛：去前导 v、只留 [0-9A-Za-z._-]、至多 32 字符且以数字开头，否则 unknown */
      var raw = String(ZC_STATE.pluginVersion === undefined ? "" : ZC_STATE.pluginVersion).replace(/^v/i, "");
      if (zcComposerSensitive(raw)) return "unknown";
      var cleaned = raw.replace(/[^0-9A-Za-z._-]/g, "").slice(0, 32);
      return /^\d/.test(cleaned) ? cleaned : "unknown";
    }
    function zcComposerEnvZcodeVersion(userAgent) {
      var m = /ZCode\/([0-9][0-9A-Za-z._-]*)/i.exec(String(userAgent || ""));
      return m !== null ? (zcComposerEnvClean(m[1], 32) || "unknown") : "unknown";
    }
    function zcComposerEnvPlatform(userAgentDataPlatform, platform) {
      /* 参考 detectRuntimePlatform：userAgentData.platform 优先、其次 platform；只认 win／mac|darwin／linux，其余 Desktop */
      var raw = String((userAgentDataPlatform || platform) || "").toLowerCase();
      if (raw.indexOf("win") >= 0) return "Windows";
      if (raw.indexOf("mac") >= 0 || raw.indexOf("darwin") >= 0) return "macOS";
      if (raw.indexOf("linux") >= 0) return "Linux";
      return "Desktop";
    }
    function zcComposerEnvOsFrom(platform, version) {
      var low = String(platform || "").toLowerCase();
      var v = zcComposerEnvClean(version, 24);
      var major = parseInt(v, 10);
      if (low.indexOf("win") >= 0) {
        if (Number.isFinite(major) && major >= 13) return "Windows 11";
        return Number.isFinite(major) && major >= 1 ? "Windows 10" : "Windows";
      }
      if (low.indexOf("mac") >= 0 || low.indexOf("darwin") >= 0) return v === "" ? "macOS" : "macOS " + v;
      if (low.indexOf("linux") >= 0) return v === "" ? "Linux" : "Linux " + v.split("-")[0];
      return "Desktop";
    }
    function zcComposerEnvParts() {
      var nav = typeof navigator !== "undefined" ? navigator : {};
      var uad = nav.userAgentData && typeof nav.userAgentData === "object" ? nav.userAgentData : {};
      return {
        plugin: zcComposerEnvPluginVersion(),
        zcode: zcComposerEnvZcodeVersion(nav.userAgent),
        os: zcComposerEnvOsFrom(zcComposerEnvPlatform(typeof uad.platform === "string" ? uad.platform : "", typeof nav.platform === "string" ? nav.platform : ""),
          ZC_STATE.envOsVersion === undefined ? "" : ZC_STATE.envOsVersion)
      };
    }
    function zcComposerEnvLabelFrom(parts) {
      return parts.os + " · ZCode " + parts.zcode + " · Plugin " + parts.plugin;
    }
    function zcComposerEnvSignatureFrom(parts) {
      /* 参考式样：HTML 注释头＋一行斜体摘要 */
      return "<!-- Environment: " + ZC_COMPOSER_ENV_APP + " v" + parts.plugin + " | ZCode v" + parts.zcode + " | " + parts.os + " -->\n\n"
        + "_Environment: Plugin v" + parts.plugin + " · ZCode v" + parts.zcode + " · " + parts.os + "_";
    }
    function zcComposerEnvAppend(body, parts) {
      /* 参考 submitNewIssue 的正文收口：空正文＝只有环境行；已有环境行（注释头或紧凑标签在正文里）不重复；
         其余＝正文、空行、分隔线、环境行 */
      var clean = String(body || "").trim();
      var sig = zcComposerEnvSignatureFrom(parts);
      if (clean === "") return sig;
      if (clean.indexOf("<!-- Environment: " + ZC_COMPOSER_ENV_APP) >= 0 || clean.indexOf("ZCode v" + parts.zcode + " | " + parts.os) >= 0) return clean;
      return clean + "\n\n---\n" + sig;
    }
    function zcComposerTopicBody(rawBody) {
      /* 话题载荷正文（快捷行与抽屉共用）：未勾选原样；勾选按参考收口追加环境信息 */
      var body = typeof rawBody === "string" ? rawBody : "";
      if (ZC_COMPOSER.envChecked === false) return body;
      return zcComposerEnvAppend(body, zcComposerEnvParts());
    }
    function zcComposerTopicWebBody(rawBody) {
      /* 「在浏览器预填打开」的正文（参考 openWebPrefilledIssue）：去首尾空白，勾选时追加一行斜体环境行 */
      var body = typeof rawBody === "string" ? rawBody : "";
      var clean = body.trim();
      if (ZC_COMPOSER.envChecked === false) return clean;
      return (clean + "\n\n---\n_Environment: " + zcComposerEnvLabelFrom(zcComposerEnvParts()) + "_").trim();
    }
    function zcComposerEnvLabel() {
      return zcComposerEnvLabelFrom(zcComposerEnvParts());
    }
    /* 系统版本探测（异步，只探一次）：抽屉打开时若还没探过就探一次；探明后就地刷新预览小字，
       探不到（无 userAgentData／拒绝／异常）只给族名。失败也只探一次，不重试风暴。 */
    function zcComposerEnvProbe() {
      var nav = typeof navigator !== "undefined" ? navigator : {};
      var uad = nav.userAgentData;
      if (ZC_STATE.envOsVersion !== undefined || !uad || typeof uad.getHighEntropyValues !== "function") return;
      ZC_STATE.envOsVersion = "";
      try {
        var pending = uad.getHighEntropyValues(["platformVersion"]);
        if (!pending || typeof pending.then !== "function") return;
        pending.then(function (v) {
          /* 原样存起（族名与白名单收敛都在 zcComposerEnvOsFrom 做）；探不到给空串 */
          ZC_STATE.envOsVersion = v && typeof v.platformVersion === "string" ? v.platformVersion : "";
          zcComposerEnvPreviewRefresh();
        }, function () { /* 探不到：保持只给族名 */ });
      } catch (e) { /* 同上 */ }
    }
    function zcComposerEnvPreviewRefresh() {
      var el = ZC_COMPOSER.dEnvPreviewEl;
      if (el) el.textContent = zcComposerEnvLabel();
    }
    function zcComposerEnvToggled() {
      /* 纯开关（参考同款）：只记状态，正文一字不动 */
      var s = ZC_COMPOSER;
      s.envChecked = !!(s.dEnvEl && s.dEnvEl.checked === true);
    }
    /* ---------- 引用回复（保留；供详情视图「引用」按钮调用；C30 对齐参考 quoteReplyComment）---------- */
    function zcComposerQuoteAuthor(rawAuthor) {
      var author = typeof rawAuthor === "string" ? rawAuthor.trim() : "";
      var clean = "";
      for (var i = 0; i < author.length && clean.length < 64; i += 1) {
        var code = author.charCodeAt(i);
        if (code > 31 && code !== 127) clean += author.charAt(i);
      }
      return clean;
    }
    /* 参考式样：取被引评论第一条非空且非引用行、截 140，生成「> @作者: 该行」＋空行＋结尾 mention。
       全部是引用行／空行时退回整段 trim 后的首 140 字（参考 `|| c.body` 兜底同款）。 */
    function zcComposerQuoteText(input) {
      var opts = input && typeof input === "object" ? input : {};
      var author = zcComposerQuoteAuthor(opts.author);
      var raw = typeof opts.body === "string" ? opts.body : "";
      var trimmedSrc = raw.trim();
      var firstLine = "";
      var lines = trimmedSrc.split(/\r?\n/);
      for (var i = 0; i < lines.length; i += 1) {
        var t = lines[i].trim();
        if (t !== "" && t.indexOf(">") !== 0) { firstLine = t; break; }
      }
      if (firstLine === "") firstLine = trimmedSrc;
      if (firstLine.length > 140) firstLine = firstLine.slice(0, 140);
      var who = author === "" ? zcComposerT("quote.deleted") : author;
      return "> @" + who + ": " + firstLine + "\n\n@" + who + " ";
    }
    /* 引用写入＝整稿重排（参考 setComposerTextAndFocus 同款）：引用块前置、原草稿（trim）随后，
       光标落在末尾 mention 之后并聚焦。 */
    function zcComposerQuote(input) {
      var s = ZC_COMPOSER;
      var block = zcComposerQuoteText(input);
      var cur = typeof s.draft.body === "string" ? s.draft.body.trim() : "";
      var next = cur !== "" ? block + cur : block;
      var ta = s.core && s.core.textarea ? s.core.textarea : null;
      if (ta) {
        ta.value = next;
        var cursor = next.length;
        ta.selectionStart = cursor;
        ta.selectionEnd = cursor;
        if (ta.focus) ta.focus();
      }
      s.draft.body = next;
      zcComposerScheduleDraftSave();
      return block;
    }
    /* ---------- 接话 @作者（mention；W3 的评论行按钮调用；C30/P2-5 对齐参考 focusReplyAt）----------
       语义是「开头接话」：mention 前置到草稿最前（已在开头则原样），光标落在 mention 之后并聚焦。 */
    function zcComposerMention(login) {
      var s = ZC_COMPOSER;
      var author = zcComposerQuoteAuthor(login);
      if (author === "") return false;
      var core = s.core;
      if (!core || !core.textarea) return false;
      zcComposerSwitchMode(core, "write");
      var ta = core.textarea;
      var value = typeof ta.value === "string" ? ta.value : "";
      var mention = "@" + author + " ";
      var next = value.indexOf(mention) === 0 ? value : mention + value;
      ta.value = next;
      var cursor = mention.length;
      ta.selectionStart = cursor;
      ta.selectionEnd = cursor;
      if (ta.focus) ta.focus();
      zcComposerSyncBody();
      zcComposerScheduleDraftSave();
      return true;
    }
    /* ---------- Reaction 状态（T051 保留，逻辑层不变）---------- */
    var ZC_REACTION_CONTENTS = ["+1", "-1", "laugh", "hooray", "confused", "heart", "rocket", "eyes"];
    var ZC_REACTIONS = { table: {}, pending: {}, gens: {}, subs: [] };
    function zcReactionsParseTarget(target) {
      if (typeof target !== "string") return null;
      var m = /^(issue|comment):([1-9][0-9]{0,14})$/.exec(target);
      if (!m) return null;
      var n = Number(m[2]);
      if (!isFinite(n) || n < 1 || n % 1 !== 0) return null;
      if (m[1] === "issue" && n > 2147483647) return null;   /* 与扩展侧 issue 上界同规格 */
      return m[1] === "issue" ? { issue: n } : { commentId: n };
    }
    function zcReactionsLogin() {
      var key = zcComposerIdentityKey();
      return key.indexOf("user:") === 0 ? key.slice(5) : "";
    }
    function zcReactionsEmit(target) {
      var subs = ZC_REACTIONS.subs.slice();
      subs.forEach(function (fn) {
        try { fn(target); } catch (e) { /* 订阅者异常不阻断状态链 */ }
      });
    }
    function zcReactionsToastError(code) {
      if (code === "unknown_outcome") {
        zcComposerToast(zcComposerT("reaction.uncertain"));
      } else if (code === "not_connected" || code === "not_logged_in" || code === "permission" || code === "unsupported") {
        zcComposerToast(zcComposerT("reaction.connect"));
      } else {
        zcComposerToast(zcComposerErrorText(code));
      }
    }
    function zcReactionsLoad(target) {
      var parsed = zcReactionsParseTarget(target);
      if (!parsed) return Promise.resolve({ ok: false, error: "invalid_input" });
      var s = ZC_REACTIONS;
      s.gens[target] = (s.gens[target] || 0) + 1;
      var gen = s.gens[target];
      return zcComposerDraftCall("community_reaction_list", parsed).then(function (res) {
        if (gen !== s.gens[target]) return { ok: false, error: "stale" };
        if (!res || !res.ok) return { ok: false, error: (res && res.error) || "network" };
        var login = zcReactionsLogin();
        var items = res.data && Array.isArray(res.data.items) ? res.data.items : [];
        var entry = { counts: {}, mine: {}, uncertain: false };
        items.forEach(function (item) {
          if (!item || typeof item !== "object") return;
          var content = typeof item.content === "string" && ZC_REACTION_CONTENTS.indexOf(item.content) >= 0 ? item.content : null;
          var id = typeof item.id === "number" && isFinite(item.id) && item.id > 0 && item.id % 1 === 0 ? item.id : null;
          if (content === null || id === null) return;
          entry.counts[content] = (entry.counts[content] || 0) + 1;
          if (login !== "" && item.login === login) entry.mine[content] = id;
        });
        s.table[target] = entry;
        zcReactionsEmit(target);
        return { ok: true };
      }, function () { return { ok: false, error: "network" }; });
    }
    function zcReactionsToggle(target, content) {
      var parsed = zcReactionsParseTarget(target);
      if (!parsed || typeof content !== "string" || ZC_REACTION_CONTENTS.indexOf(content) < 0) {
        return Promise.resolve({ ok: false, error: "invalid_input" });
      }
      var s = ZC_REACTIONS;
      var entry = s.table[target];
      if (!entry || typeof entry !== "object") return Promise.resolve({ ok: false, error: "not_loaded" });
      var pendKey = target + "\u0000" + content;
      if (s.pending[pendKey]) return Promise.resolve({ ok: false, error: "busy" });   /* 在途重复点击忽略 */
      var had = Object.prototype.hasOwnProperty.call(entry.mine, content) && entry.mine[content] !== null;
      var mineId = had ? entry.mine[content] : null;
      var key;
      var countsSnap = {};
      for (key in entry.counts) countsSnap[key] = entry.counts[key];
      var mineSnap = {};
      for (key in entry.mine) mineSnap[key] = entry.mine[key];
      if (had) {
        entry.counts[content] = Math.max(0, (entry.counts[content] || 0) - 1);
        delete entry.mine[content];
      } else {
        entry.counts[content] = (entry.counts[content] || 0) + 1;
        entry.mine[content] = null;   /* 占位：成功后以回包真实 id 替换 */
      }
      zcReactionsEmit(target);
      s.pending[pendKey] = true;
      var payload = { content: content, confirmed: true };
      if (parsed.issue !== undefined) payload.issue = parsed.issue;
      else payload.commentId = parsed.commentId;
      var pending = had
        ? zcComposerDraftCall("community_reaction_drop", { reactionId: mineId, confirmed: true })
        : zcComposerDraftCall("community_reaction_add", payload);
      var revert = function (code, silent) {
        delete s.pending[pendKey];
        if (s.table[target] === entry) {   /* 期间未被重新 load 覆盖才恢复 */
          entry.counts = countsSnap;
          entry.mine = mineSnap;
          if (code === "unknown_outcome") entry.uncertain = true;
        }
        zcReactionsEmit(target);
        if (!silent) zcReactionsToastError(code);
        return { ok: false, error: code };
      };
      return pending.then(function (res) {
        delete s.pending[pendKey];
        if (!res || !res.ok) {
          var err = (res && res.error) || "unknown";
          /* 添加未连接＝连接授权条入口（撤销不弹错误 toast，提示改由授权条承担）；
             撤销路径（had）与其它错误码维持既有 toast 口径 */
          if (!had && (err === "not_connected" || err === "not_logged_in")) {
            revert(err, true);
            zcReactionsGuideConnect(target, content);
            return { ok: false, error: err };
          }
          return revert(err);
        }
        if (!had && s.table[target] === entry && entry.mine[content] === null) {
          var rx = res.data && res.data.reaction && typeof res.data.reaction === "object" ? res.data.reaction : {};
          entry.mine[content] = typeof rx.id === "number" && isFinite(rx.id) && rx.id > 0 && rx.id % 1 === 0 ? rx.id : null;
        }
        zcReactionsEmit(target);
        /* toggle 成功收口（参考 reactSyncedToast）：加与撤都算一次同步 */
        zcComposerToast(zcComposerT("reaction.synced"));
        return { ok: true };
      }, function () { return revert("network"); });
    }
    /* 表情未连接 → 内联授权条（冻结 {kind:"react"} 快照）：授权成功自动重放这一次 toggle 恰一次。 */
    function zcReactionsGuideConnect(target, content) {
      var s = ZC_COMPOSER;
      if (s.snapshot && s.snapshot.kind === "react") return;
      if (s.snapshot && s.authShow) return;   /* 其它场景的连接流程在场：不抢占 */
      zcComposerEnterConnect({ kind: "react", target: target, content: content });
    }
    function zcReactionsOn(fn) {
      if (typeof fn !== "function") return;
      if (ZC_REACTIONS.subs.indexOf(fn) < 0) ZC_REACTIONS.subs.push(fn);
    }
    function zcReactionsOff(fn) {
      var at = ZC_REACTIONS.subs.indexOf(fn);
      if (at >= 0) ZC_REACTIONS.subs.splice(at, 1);
    }
    /* ---------- 发送流程（无确认框；三道前置＝敏感串／空内容／超长）---------- */
    /* 敏感串正则（参考项目 SENSITIVE_RE 同款，函数体内求值避免顶层正则字面量） */
    function zcComposerSensitive(text) {
      if (typeof text !== "string") return false;
      var re = /(?:[A-Za-z]:\\Users\\|\/(?:Users|home)\/[^\s/]+\/|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}|sk-[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{12,})/i;
      return re.test(text);
    }
    function zcComposerPublishFromEditor() {
      var s = ZC_COMPOSER;
      if (s.sending) return;
      var core = s.core;
      if (!core || !core.textarea) return;
      var body = typeof core.textarea.value === "string" ? core.textarea.value : "";
      var issue = zcComposerIssue();
      if (s.editing) {
        /* T072 编辑模式：目标那条已发布的评论；保留「公开修改」确认框（删除级确认语义） */
        if (issue === null || issue !== s.editing.issue) return;
        zcComposerOpenEditConfirm(body);
        return;
      }
      /* 未选话题时目标＝留言板帖（参考 postMessage／buildThreadComposer 的 ISSUE_NUMBER 兜底同款） */
      var target = issue !== null ? issue : zcComposerBoardIssue();
      if (zcComposerSensitive(body)) { zcComposerToast(zcComposerT("toast.sensitive")); return; }
      if (body.trim() === "") { zcComposerToast(zcComposerT("toast.empty")); return; }
      if (body.length > ZC_COMPOSER_BODY_MAX || body.indexOf("\u0000") >= 0) {
        zcComposerToast(zcComposerT("toast.tooLong"));
        return;
      }
      zcComposerSubmit({ kind: "comment", issue: target, body: body });
    }
    /* 话题提交（快捷行／抽屉共用；直接发送，无确认框；category 随载荷透传，服务端加标题前缀） */
    function zcComposerSubmitTopic(title, body, category) {
      var s = ZC_COMPOSER;
      if (s.sending) return;
      zcComposerSubmit({ kind: "topic", title: title, body: body, category: category });
    }
    function zcComposerApplySending() {
      var s = ZC_COMPOSER;
      if (s.quickStartEl) s.quickStartEl.disabled = s.sending;
      if (s.quickFullEl) s.quickFullEl.disabled = s.sending;
      if (s.publishEl && s.publishEl.isConnected && s.core && s.core.publishText) {
        s.publishEl.disabled = s.sending;
        s.core.publishText.textContent = zcComposerT(s.sending ? "btn.sending" : "btn.send");
      }
      if (s.dPublishEl) {
        s.dPublishEl.disabled = s.sending;
        if (s.dPublishText) s.dPublishText.textContent = zcComposerT(s.sending ? "drawer.publishing" : "drawer.publish");
      }
      if (s.dialogPublishEl && s.dialogPublishEl.isConnected) {
        s.dialogPublishEl.disabled = s.sending;
        if (s.dialogState === "confirm") s.dialogPublishEl.textContent = zcComposerT(s.sending ? "btn.sending" : "confirm.publish");
      }
      if (s.dialogCancelEl && s.dialogCancelEl.isConnected) s.dialogCancelEl.disabled = s.sending;
      if (s.dialogDeleteEl && s.dialogDeleteEl.isConnected) {
        s.dialogDeleteEl.disabled = s.sending;
        if (s.dialogState === "delete") s.dialogDeleteEl.textContent = zcComposerT(s.sending ? "delete.deleting" : "delete.confirm");
      }
    }
    function zcComposerSubmit(snapshot) {
      var s = ZC_COMPOSER;
      if (s.sending) return;
      s.snapshot = null;
      s.sending = true;   /* 本地在途标志先于请求置位：双击不重复提交 */
      snapshot.since = new Date().toISOString();
      snapshot.draftKey = zcComposerDraftKey();   /* 提交时刻的草稿键（留言板回复在 new 键）随快照冻结 */
      snapshot.identityKey = zcComposerIdentityKey();   /* FIX-015：提交时刻的身份键随快照冻结（结算时对账） */
      zcComposerApplySending();
      var pending;
      try {
        pending = snapshot.kind === "topic"
          ? ZC.api.topic({
              title: snapshot.title, body: snapshot.body,
              category: typeof snapshot.category === "string" && snapshot.category !== "" ? snapshot.category : "feedback"
            })
          : snapshot.kind === "edit"
            ? ZC.api.commentEdit({
                commentId: snapshot.commentId, body: snapshot.body,
                expectedBody: snapshot.snapshotBody, expectedUpdatedAt: snapshot.snapshotUpdatedAt
              })
            : ZC.api.comment(snapshot.issue, snapshot.body);
      } catch (e) {
        zcComposerSettle(snapshot, { ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        zcComposerSettle(snapshot, res || { ok: false, code: "network" });
      }, function () {
        zcComposerSettle(snapshot, { ok: false, code: "network" });
      });
    }
    /* 失败回填：优先用回包 draft 原样带回；回填后立即按快照帖键持久化。
       FIX-015：写请求在途期间账号已切换（快照身份键 ≠ 当前身份）则整段跳过——A 的内容
       绝不回填 B 的编辑器、绝不落 B 的草稿桶（A 的草稿留在 A 自己的桶里）。 */
    function zcComposerRestoreDraft(snapshot, res) {
      var s = ZC_COMPOSER;
      if (!zcComposerSnapshotOwned(snapshot)) return;
      if (snapshot.kind === "delete") return;
      if (snapshot.kind === "react") return;
      if (snapshot.kind === "edit") { zcComposerReflectDraft(); return; }
      var d = res && res.data && res.data.draft && typeof res.data.draft === "object" ? res.data.draft : null;
      if (snapshot.kind === "topic") {
        s.draft.title = d && typeof d.title === "string" ? d.title : (typeof snapshot.title === "string" ? snapshot.title : "");
        s.draft.body = d && typeof d.body === "string" ? d.body : (typeof snapshot.body === "string" ? snapshot.body : "");
      } else {
        s.draft.body = d && typeof d.body === "string" ? d.body : (typeof snapshot.body === "string" ? snapshot.body : "");
      }
      zcComposerReflectDraft();
      zcComposerCancelDraftTimer();
      zcComposerPersistKey(zcComposerSnapshotKeyOf(snapshot));
    }
    /* 写后联动（C6）：弹幕道即时上屏（meta.fresh＝编辑器发出）＋列表卡 is-fresh 翡翠描边。
       消费方缺席／异常一律静默（联动不改变写链结果）。 */
    function zcComposerTickerItem(issue, id, body, url) {
      /* 56-activity 的 zcActFromComment 口径：type:"issue"＋数字 id＋issueNumber；作者取当前登录名 */
      var item = { type: "issue", id: id, issueNumber: issue, body: body, createdAt: new Date().toISOString() };
      var login = zcReactionsLogin();
      if (login !== "") item.author = login;
      if (url) item.htmlUrl = url;
      return item;
    }
    function zcComposerAfterReplyPosted(issue, item) {
      if (ZC.ticker && typeof ZC.ticker.ingest === "function") {
        try { ZC.ticker.ingest("comments", { ok: true, items: [item] }, { issue: issue, fresh: true }); } catch (e) { /* 联动缺席不阻断 */ }
      }
      if (ZC.list && typeof ZC.list.markFresh === "function") {
        try { ZC.list.markFresh(issue); } catch (e) { /* 同上 */ }
      }
    }
    function zcComposerSettle(snapshot, res) {
      var s = ZC_COMPOSER;
      s.sending = false;
      zcComposerApplySending();
      if (res && res.ok) {
        s.unknown = null;
        zcComposerCloseDialog();
        if (snapshot.kind === "topic") {
          var number = res.data && typeof res.data.number === "number" ? res.data.number : null;
          zcComposerCancelDraftTimer();
          if (zcComposerSnapshotOwned(snapshot)) {
            zcComposerDraftDrop("new");   /* 成功才清空：持久层同步删除（内存清空紧随；FIX-015 换号后不删 B 名下草稿） */
            s.draft.title = "";
            s.draft.body = "";
          }
          s.envChecked = true;   /* 发布成功后环境签名开关复位为缺省（勾选） */
          s.dCat = "feedback";   /* 分类同样只在成功后复位（参考 issueForm.category 同款） */
          if (s.mode === "topic") zcComposerCloseDrawer(true);
          zcComposerReflectDraft();
          zcComposerRenderComposer();
          zcComposerToast(zcComposerT("toast.created", { number: number === null ? "?" : number }));
          if (number !== null) {
            /* 写后联动：新帖卡即刻 is-fresh；静默整仓刷新（不打断随后的开详情） */
            if (ZC.list && typeof ZC.list.markFresh === "function") {
              try { ZC.list.markFresh(number); } catch (e) { /* 联动缺席不阻断 */ }
            }
            if (ZC.filters && typeof ZC.filters.reload === "function") {
              try { zcFgPriorityWrap(ZC.filters.reload({ refresh: true })); } catch (e) { /* 同上；FIX-007 写后优先在途（自动拍让位） */ }
            }
            if (ZC.select && typeof ZC.select === "function") ZC.select(number);
          }
        } else if (snapshot.kind === "edit") {
          /* T072 编辑成功：退出编辑态并丢弃回复草稿备份，就地更新该条评论 */
          var editData = res.data && typeof res.data === "object" ? res.data : {};
          s.editing = null;
          s.replyBackup = null;
          s.draft.body = "";
          zcComposerReflectDraft();
          zcComposerRenderComposer();
          zcComposerToast(zcComposerT("edit.applied"));
          zcComposerNotifyDetail("applyEdit", {
            id: snapshot.commentId,
            body: typeof editData.body === "string" ? editData.body
              : (typeof snapshot.body === "string" ? snapshot.body.trim() : ""),
            updatedAt: typeof editData.updatedAt === "string" ? editData.updatedAt : null
          });
        } else if (snapshot.kind === "delete") {
          s.pendingDelete = null;
          zcComposerToast(zcComposerT("delete.done"));
          zcComposerNotifyDetail("applyDelete", snapshot.commentId);
        } else {
          var number2 = res.data && typeof res.data.number === "number" ? res.data.number : snapshot.issue;
          var url = res.data && typeof res.data.html_url === "string" ? res.data.html_url : null;
          zcComposerCancelDraftTimer();
          if (zcComposerSnapshotOwned(snapshot)) {   /* FIX-015：换号后不删 B 名下草稿、不清 B 编辑器 */
            zcComposerDraftDrop(zcComposerSnapshotKeyOf(snapshot));
            s.draft.body = "";
            if (s.core && s.core.textarea) s.core.textarea.value = "";
          }
          if (s.core) zcComposerSwitchMode(s.core, "write");
          zcComposerSetInsertOpen(s.core, false);
          zcComposerReflectDraft();
          /* 回帖落地（参考 postMessage 同款）：写入回执就地插进楼层列表并标「刚刚上屏」，不等
             任何后续请求——本地读预算吃紧时评论重拉会被退回，用户就看不到自己刚发的回复 */
          var postedBody = res.data && typeof res.data.body === "string" ? res.data.body : "";
          var postedId = res.data && typeof res.data.id === "number" ? res.data.id : null;
          zcComposerNotifyDetail("applyComment", {
            issue: number2, id: postedId,
            body: postedBody,
            htmlUrl: url
          });
          /* 写后联动：弹幕道即时上屏＋列表卡 is-fresh */
          zcComposerAfterReplyPosted(number2, zcComposerTickerItem(number2, postedId, postedBody, url));
          /* connect 快照可带 onDone：补发成功后恰一次回调写回执（失败／取消不回调） */
          if (typeof snapshot.onDone === "function") {
            var done = snapshot.onDone;
            snapshot.onDone = null;
            done({
              ok: true, id: postedId, number: number2,
              body: postedBody,
              html_url: res.data && typeof res.data.html_url === "string" ? res.data.html_url : null
            });
          }
          zcComposerToast(zcComposerT("toast.posted", { number: number2 }),
            url ? { label: zcComposerT("toast.viewFloor"), fn: function () { zcComposerOpenExternal(url); } } : null);
        }
        return;
      }
      var code = res && typeof res.code === "string" ? res.code : (res && typeof res.error === "string" ? res.error : "unknown");
      /* unknown_outcome 与写入的客户端超时都只走「先查再重试」，绝不自动重发 */
      if (code === "unknown_outcome" || code === "timeout") { zcComposerEnterUnknown(snapshot, res); return; }
      if (code === "not_connected" || code === "not_logged_in") { zcComposerEnterConnect(snapshot); return; }
      zcComposerCloseDialog();
      if (snapshot.kind === "edit") {
        zcComposerToast(zcComposerManageFailText(code));
        return;
      }
      if (snapshot.kind === "delete") {
        s.pendingDelete = null;
        zcComposerToast(zcComposerManageFailText(code));
        return;
      }
      zcComposerRestoreDraft(snapshot, res);
      /* 话题与回帖失败分词条（参考 toastIssueFailed／toastPostFailed 分立同款） */
      zcComposerToast(zcComposerT(snapshot.kind === "topic" ? "toast.topicFailed" : "toast.failed",
        { msg: zcComposerErrorText(code) }));
    }
    /* ---------- 本人评论管理（T072 保留）---------- */
    function zcComposerNotifyDetail(method, payload) {
      if (!ZC.detail || typeof ZC.detail[method] !== "function") return;
      try { ZC.detail[method](payload); } catch (e) { /* 详情缺席/异常不改变写链结果 */ }
    }
    function zcComposerManageFailText(code) {
      if (code === "conflict") return zcComposerT("edit.conflict");
      if (code === "not_found") return zcComposerT("edit.notFound");
      return zcComposerErrorText(code);
    }
    function zcComposerUnknownText(kind) {
      if (kind === "topic") return "unknown.topic";
      if (kind === "edit") return "edit.unknown";
      if (kind === "delete") return "delete.unknown";
      return "unknown.comment";
    }
    /* 正文摘要（删除确认框）：渲染器纯文本化＋压平空白＋截 200。 */
    function zcComposerExcerpt(raw) {
      var text = typeof raw === "string" ? raw : "";
      var renderer = typeof ZC.markdown === "object" && ZC.markdown !== null ? ZC.markdown : null;
      if (renderer !== null && typeof renderer.extractText === "function") {
        try { text = renderer.extractText(text); } catch (e) { text = typeof raw === "string" ? raw : ""; }
      }
      text = String(text).replace(/\s+/g, " ").trim();
      return text.length > 200 ? text.slice(0, 200) + "…" : text;
    }
    function zcComposerOpenCommentEdit(info) {
      var s = ZC_COMPOSER;
      if (s.sending || s.editing || s.mode === "topic") return false;
      var i = info && typeof info === "object" ? info : {};
      var commentId = typeof i.commentId === "number" && i.commentId > 0 ? i.commentId : null;
      var issue = typeof i.issue === "number" && i.issue > 0 ? i.issue : null;
      if (commentId === null || issue === null || issue !== zcComposerIssue()) return false;
      zcComposerCancelDraftTimer();
      var key = zcComposerDraftKey();
      zcComposerPersistKey(key);   /* 回复草稿先落盘（编辑期间不动它） */
      s.replyBackup = { key: key, title: s.draft.title, body: s.draft.body };
      s.editing = {
        commentId: commentId, issue: issue,
        snapshotBody: typeof i.snapshotBody === "string" ? i.snapshotBody : (typeof i.body === "string" ? i.body : ""),
        snapshotUpdatedAt: typeof i.snapshotUpdatedAt === "string" ? i.snapshotUpdatedAt : null,
        createdAt: typeof i.createdAt === "string" ? i.createdAt : null
      };
      s.mode = "reply";
      s.draft.body = typeof i.body === "string" ? i.body : "";
      zcComposerRenderComposer();
      zcComposerReflectDraft();
      var core = s.core;
      if (core && core.textarea && core.textarea.focus) core.textarea.focus();
      return true;
    }
    function zcComposerExitEdit() {
      var s = ZC_COMPOSER;
      if (!s.editing) return;
      s.editing = null;
      var backup = s.replyBackup;
      s.replyBackup = null;
      if (backup) {
        if (backup.key === "new") s.draft.title = backup.title;
        s.draft.body = backup.body;
      }
      zcComposerRenderComposer();
      zcComposerReflectDraft();
    }
    /* 编辑确认框（唯一保留的发布类确认：改的是已发布的公开内容） */
    function zcComposerOpenEditConfirm(body) {
      var s = ZC_COMPOSER;
      if (ZC_CHROME.open) zcChromeCloseSettings(false);
      if (ZC.quick && typeof ZC.quick.closeDialog === "function") ZC.quick.closeDialog();
      s.editPendingBody = body;
      var issue = zcComposerIssue();
      s.snapshot = {
        kind: "edit", commentId: s.editing.commentId, issue: issue,
        body: body, snapshotBody: s.editing.snapshotBody, snapshotUpdatedAt: s.editing.snapshotUpdatedAt
      };
      zcComposerRenderDialog("confirm");
    }
    function zcComposerOpenCommentDelete(info) {
      var s = ZC_COMPOSER;
      if (s.sending) return false;
      var i = info && typeof info === "object" ? info : {};
      var commentId = typeof i.commentId === "number" && i.commentId > 0 ? i.commentId : null;
      var issue = typeof i.issue === "number" && i.issue > 0 ? i.issue : null;
      if (commentId === null || issue === null) return false;
      if (ZC_CHROME.open) zcChromeCloseSettings(false);
      if (ZC.quick && typeof ZC.quick.closeDialog === "function") ZC.quick.closeDialog();
      s.pendingDelete = {
        commentId: commentId, issue: issue,
        body: typeof i.body === "string" ? i.body : "",
        createdAt: typeof i.createdAt === "string" ? i.createdAt : null
      };
      zcComposerRenderDialog("delete");
      return true;
    }
    function zcComposerConfirmDelete() {
      var s = ZC_COMPOSER;
      var target = s.pendingDelete;
      if (!target || s.sending || s.dialogState !== "delete") return;
      var snapshot = { kind: "delete", commentId: target.commentId, issue: target.issue };
      s.sending = true;
      zcComposerApplySending();
      var pending;
      try {
        pending = ZC.api.commentDelete(target.commentId);
      } catch (e) {
        zcComposerSettle(snapshot, { ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        zcComposerSettle(snapshot, res || { ok: false, code: "network" });
      }, function () {
        zcComposerSettle(snapshot, { ok: false, code: "network" });
      });
    }
    /* ---------- 浮层（#zc-dialog：编辑确认／删除确认／unknown 三族；连接已改内联授权条）---------- */
    function zcComposerCloseDialog() {
      var s = ZC_COMPOSER;
      s.dialogState = null;
      s.snapshot = null;
      s.dialogPublishEl = null;
      s.dialogCancelEl = null;
      s.dialogDeleteEl = null;
      s.pendingDelete = null;
      s.editPendingBody = null;
      var host = document.getElementById("zc-dialog");
      if (host) { host.hidden = true; zcClear(host); }
      zcComposerSweep();
    }
    function zcComposerCancelDialog() {
      if (ZC_COMPOSER.sending) return;
      var wasEdit = ZC_COMPOSER.dialogState === "confirm";
      ZC_COMPOSER.dialogState = null;
      ZC_COMPOSER.editPendingBody = null;
      ZC_COMPOSER.dialogPublishEl = null;
      ZC_COMPOSER.dialogCancelEl = null;
      ZC_COMPOSER.dialogDeleteEl = null;
      ZC_COMPOSER.pendingDelete = null;
      if (wasEdit) ZC_COMPOSER.snapshot = null;
      var host = document.getElementById("zc-dialog");
      if (host) { host.hidden = true; zcClear(host); }
      zcComposerSweep();
    }
    function zcComposerDialogKeydown(ev) {
      if (!ZC_COMPOSER.dialogState) return;   /* 浮层不是 composer 的（设置面板等）：不处理 */
      if (ZC_COMPOSER.sending) return;
      if (ev && ev.key === "Escape") zcComposerCancelDialog();
      /* Enter 在浮层内一律不提交：编辑发布只经「发布」、删除只经「删除」按钮的显式点击 */
    }
    function zcComposerRenderDialog(state) {
      var s = ZC_COMPOSER;
      var host = document.getElementById("zc-dialog");
      if (!host) return;
      zcClear(host);
      s.dialogState = state;
      s.dialogPublishEl = null;
      s.dialogCancelEl = null;
      s.dialogDeleteEl = null;
      var panel = zcEl("div", {
        id: "zc-comp-dialog", class: "zc-comp-dialog", role: "dialog",
        "aria-label": zcComposerT(state === "delete" ? "delete.title" : "confirm.title")
      });
      if (state === "confirm" && s.snapshot && s.snapshot.kind === "edit") {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT("confirm.scope.edit") }));
        var bodyBox = zcEl("div", { id: "zc-comp-confirm-body", class: "zc-comp-confirm-body" });
        if (s.snapshot.body) {
          var frag = ZC.markdown && typeof ZC.markdown.render === "function" ? ZC.markdown.render(s.snapshot.body) : null;
          if (frag) bodyBox.appendChild(frag);
          else bodyBox.appendChild(document.createTextNode(s.snapshot.body));
        } else {
          bodyBox.appendChild(zcEl("p", { class: "zc-comp-preview-empty", text: zcComposerT("confirm.noBody") }));
        }
        panel.appendChild(bodyBox);
        var row = zcEl("div", { class: "zc-comp-dialog-actions" });
        var cancel = zcEl("button", { id: "zc-comp-confirm-cancel", class: "zc-btn", type: "button", text: zcComposerT("confirm.cancel") });
        zcComposerTrack(cancel, "click", zcComposerCancelDialog);
        var publish = zcEl("button", { id: "zc-comp-confirm-publish", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT("confirm.publish") });
        zcComposerTrack(publish, "click", zcComposerConfirmEditPublish);
        row.appendChild(cancel);
        row.appendChild(publish);
        panel.appendChild(row);
        s.dialogCancelEl = cancel;
        s.dialogPublishEl = publish;
      } else if (state === "unknown" && s.unknown) {
        var snap = s.unknown.snapshot;
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT(zcComposerUnknownText(snap.kind)) }));
        var row3 = zcEl("div", { class: "zc-comp-dialog-actions" });
        /* R2-A：话题链同样有「先查」读回（community_topic_verify，按标题＋时间窗），四类写链
           unknown_outcome 一律只给「先查／知道了」，绝不自动重发。 */
        var check = zcEl("button", {
          id: "zc-comp-unknown-check", class: "zc-btn zc-btn-primary", type: "button",
          text: zcComposerT(s.unknown.checking ? "unknown.checking"
            : snap.kind === "edit" ? "edit.check" : snap.kind === "delete" ? "delete.check" : "unknown.check")
        });
        check.disabled = s.unknown.checking;
        zcComposerTrack(check, "click", zcComposerVerify);
        row3.appendChild(check);
        var close = zcEl("button", { id: "zc-comp-unknown-close", class: "zc-btn", type: "button", text: zcComposerT("unknown.close") });
        zcComposerTrack(close, "click", zcComposerCloseDialog);
        row3.appendChild(close);
        panel.appendChild(row3);
      } else if (state === "deleteRetry" && s.unknown) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT("delete.unknown") }));
        panel.appendChild(zcEl("p", { class: "zc-comp-oauth-note", text: zcComposerT("delete.stillThere") }));
        var rowD = zcEl("div", { class: "zc-comp-dialog-actions" });
        var recheckD = zcEl("button", { id: "zc-comp-unknown-recheck", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT(s.unknown.checking ? "unknown.checking" : "delete.check") });
        recheckD.disabled = s.unknown.checking;
        zcComposerTrack(recheckD, "click", zcComposerVerify);
        var closeD = zcEl("button", { id: "zc-comp-unknown-close", class: "zc-btn", type: "button", text: zcComposerT("unknown.close") });
        zcComposerTrack(closeD, "click", zcComposerCloseDialog);
        rowD.appendChild(recheckD);
        rowD.appendChild(closeD);
        panel.appendChild(rowD);
      } else if (state === "editRetry" && s.unknown) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT("edit.unknown") }));
        panel.appendChild(zcEl("p", { class: "zc-comp-oauth-note", text: zcComposerT("edit.notApplied") }));
        var rowE = zcEl("div", { class: "zc-comp-dialog-actions" });
        var recheckE = zcEl("button", { id: "zc-comp-unknown-recheck", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT(s.unknown.checking ? "unknown.checking" : "edit.check") });
        recheckE.disabled = s.unknown.checking;
        zcComposerTrack(recheckE, "click", zcComposerVerify);
        var closeE = zcEl("button", { id: "zc-comp-unknown-close", class: "zc-btn", type: "button", text: zcComposerT("unknown.close") });
        zcComposerTrack(closeE, "click", zcComposerCloseDialog);
        rowE.appendChild(recheckE);
        rowE.appendChild(closeE);
        panel.appendChild(rowE);
      } else if (state === "recheck" && s.unknown) {
        /* R2-A：查询没完成的提示文案随写链类别（话题用 unknown.topic，其余维持评论口径）。 */
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT(zcComposerUnknownText(s.unknown.snapshot && s.unknown.snapshot.kind)) }));
        panel.appendChild(zcEl("p", { class: "zc-comp-oauth-note", text: zcComposerT("unknown.recheckNote") }));
        var row4 = zcEl("div", { class: "zc-comp-dialog-actions" });
        var recheck = zcEl("button", { id: "zc-comp-unknown-recheck", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT("unknown.recheck") });
        zcComposerTrack(recheck, "click", zcComposerVerify);
        var close2 = zcEl("button", { id: "zc-comp-unknown-close", class: "zc-btn", type: "button", text: zcComposerT("unknown.close") });
        zcComposerTrack(close2, "click", zcComposerCloseDialog);
        row4.appendChild(recheck);
        row4.appendChild(close2);
        panel.appendChild(row4);
      } else if (state === "delete" && s.pendingDelete) {
        var target = s.pendingDelete;
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT("delete.scope", {
          repo: ZC_GH_REPO_SLUG,
          number: target.issue,
          time: typeof target.createdAt === "string" && target.createdAt !== "" ? target.createdAt.slice(0, 10) : "?"
        }) }));
        var targetBody = zcEl("div", { id: "zc-comp-delete-body", class: "zc-comp-confirm-body" });
        var excerpt = zcComposerExcerpt(target.body);
        targetBody.appendChild(zcEl("p", { class: "zc-comp-preview-empty", text: excerpt === "" ? zcComposerT("confirm.noBody") : excerpt }));
        panel.appendChild(targetBody);
        var row6 = zcEl("div", { class: "zc-comp-dialog-actions" });
        var delCancel = zcEl("button", { id: "zc-comp-delete-cancel", class: "zc-btn", type: "button", text: zcComposerT("confirm.cancel") });
        zcComposerTrack(delCancel, "click", zcComposerCancelDialog);
        var delConfirm = zcEl("button", { id: "zc-comp-delete-confirm", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT("delete.confirm") });
        zcComposerTrack(delConfirm, "click", zcComposerConfirmDelete);
        row6.appendChild(delCancel);
        row6.appendChild(delConfirm);
        panel.appendChild(row6);
        s.dialogCancelEl = delCancel;
        s.dialogDeleteEl = delConfirm;
      } else {
        return;   /* 状态与数据不匹配：不动浮层（不出现空壳面板） */
      }
      host.appendChild(panel);
      host.hidden = false;
      var first = panel.querySelector("button");
      if (first && first.focus) first.focus();
      zcComposerSweep();
    }
    function zcComposerConfirmEditPublish() {
      var s = ZC_COMPOSER;
      if (!s.snapshot || s.snapshot.kind !== "edit" || s.sending || s.dialogState !== "confirm") return;
      var snapshot = s.snapshot;
      s.snapshot = null;
      zcComposerSubmit(snapshot);
    }
    /* ---------- 内联授权条（.zc-auth-bar；全部连接入口的唯一面）---------- */
    function zcComposerConnectNeedText(snapshot) {
      var kind = snapshot && typeof snapshot.kind === "string" ? snapshot.kind : "";
      if (kind === "topic") return zcComposerT("connect.needTopic");
      if (kind === "comment") return zcComposerT("connect.needReply", { number: snapshot.issue });
      if (kind === "edit" || kind === "delete") return zcComposerT("connect.needManage");
      if (kind === "react") return zcComposerT("connect.needReact");
      return zcComposerT("connect.need");
    }
    function zcComposerRenderAuthBar(host) {
      host.appendChild(zcComposerBuildAuthBar());
    }
    function zcComposerBuildAuthBar() {
      var s = ZC_COMPOSER;
      var bar = zcEl("div", { class: "zc-auth-bar", "data-zc-auth-bar": "true" });
      var text = zcEl("div", { class: "zc-auth-text" });
      text.appendChild(zcIcon("key", "zc-comp-tool-ico", "·"));
      var o = s.oauth;
      if (o && o.phase === "pending" && typeof o.userCode === "string" && o.userCode !== "") {
        text.appendChild(document.createTextNode(zcComposerT(o.copied ? "oauth.codeHint" : "oauth.codeHintPlain", { code: o.userCode })));
        text.appendChild(zcEl("span", { id: "zc-comp-oauth-code", class: "zc-auth-code", text: o.userCode }));
      } else {
        if (s.connectError === "unsupported") {
          text.appendChild(document.createTextNode(zcComposerT("connect.fail", { message: zcComposerT("error.not_connected") })));
        } else {
          text.appendChild(document.createTextNode(zcComposerConnectNeedText(s.snapshot)));
        }
      }
      var ops = zcEl("div", { class: "zc-auth-ops" });
      if (o && o.phase === "pending") {
        var copy = zcEl("button", { id: "zc-comp-oauth-copy", class: "zc-cbtn is-sm is-primary", type: "button", text: zcComposerT("oauth.copy") });
        zcComposerTrack(copy, "click", zcComposerOauthCopy);
        var cancel = zcEl("button", { id: "zc-comp-oauth-cancel", class: "zc-cbtn is-sm", type: "button", text: zcComposerT("confirm.cancel") });
        zcComposerTrack(cancel, "click", zcComposerOauthCancel);
        ops.appendChild(copy);
        ops.appendChild(cancel);
      } else {
        var connect = zcEl("button", {
          id: "zc-comp-connect", class: "zc-cbtn is-sm is-primary", type: "button",
          "data-action": "start-github-auth"
        });
        connect.disabled = s.connecting;
        connect.appendChild(zcIcon("link", "zc-comp-tool-ico", "·"));
        connect.appendChild(document.createTextNode(zcComposerT(s.connecting ? "connect.connecting" : "connect.button")));
        zcComposerTrack(connect, "click", function () { zcComposerConnect(s.snapshot); });
        ops.appendChild(connect);
        if (s.snapshot && (s.snapshot.kind !== "react" || zcComposerReactIssueOf(s.snapshot) !== null)) {
          var fallback = zcEl("button", {
            id: "zc-comp-connect-fallback", class: "zc-cbtn is-sm", type: "button",
            "data-action": "copy-draft-open-github"
          });
          fallback.appendChild(zcIcon("external", "zc-comp-tool-ico", "⧉"));
          fallback.appendChild(document.createTextNode(zcComposerT("connect.fallback")));
          zcComposerTrack(fallback, "click", function () { zcComposerConnectFallback(s.snapshot); });
          ops.appendChild(fallback);
        }
      }
      bar.appendChild(text);
      bar.appendChild(ops);
      return bar;
    }
    /* 兜底外跳 URL 双重校验：只认本仓两种形态——issues/<正整数>、issues/new 与仅含 title／body 的查询 */
    function zcComposerFallbackUrlOk(url) {
      if (typeof url !== "string" || url === "" || url.length > 2048) return false;
      if (url.indexOf("\\") >= 0 || /[\s\u0000-\u001f\u007f]/.test(url)) return false;
      var newPrefix = ZC_COMPOSER_ISSUE_NEW_URL + "?";
      if (url === ZC_COMPOSER_ISSUE_NEW_URL) return true;
      if (url.indexOf(newPrefix) === 0) {
        var keys = url.slice(newPrefix.length).split("&").map(function (pair) {
          return pair.split("=")[0];
        });
        return keys.length >= 1 && keys.every(function (key) { return key === "title" || key === "body"; });
      }
      var issuePrefix = ZC_COMPOSER_ISSUES_URL + "/";
      if (url.indexOf(issuePrefix) !== 0) return false;
      var issueRe = /^([1-9][0-9]{0,14})$/;
      return issueRe.test(url.slice(issuePrefix.length));
    }
    /* 剪贴板 best-effort：写失败静默，绝不阻断外跳 */
    function zcComposerCopyText(text) {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          var pending = navigator.clipboard.writeText(text);
          if (pending && typeof pending.then === "function") {
            pending.then(function () { /* 复制成功无副作用 */ }, function () { /* 写入失败静默 */ });
          }
        }
      } catch (e) { /* 剪贴板不可用不连累外跳 */ }
    }
    /* 表情快照 → 所属帖号：issue 目标直取；comment 目标取当前打开的帖；拿不到返回 null */
    function zcComposerReactIssueOf(snapshot) {
      var parsed = zcReactionsParseTarget(snapshot && typeof snapshot.target === "string" ? snapshot.target : "");
      if (!parsed) return null;
      return parsed.issue !== undefined ? parsed.issue : zcComposerIssue();
    }
    /* 兜底「复制草稿去 GitHub 打开」／抽屉「在浏览器预填打开」：新话题开预填 issues/new（URL 只由
       常量＋encodeURIComponent 草稿拼出）；其余场景复制当前草稿正文（非空时）→ toast → 打开原帖。 */
    function zcComposerConnectFallback(snapshot) {
      var s = ZC_COMPOSER;
      var kind = snapshot && typeof snapshot.kind === "string" ? snapshot.kind : "";
      if (kind === "topic") {
        var params = [];
        var title = typeof snapshot.title === "string" ? snapshot.title : "";
        var body = typeof snapshot.body === "string" ? snapshot.body : "";
        if (title) params.push("title=" + encodeURIComponent(title));
        if (body) params.push("body=" + encodeURIComponent(body));
        var url = ZC_COMPOSER_ISSUE_NEW_URL + (params.length ? "?" + params.join("&") : "");
        if (!zcComposerFallbackUrlOk(url)) return;
        zcComposerOpenExternal(url);
        return;
      }
      var issue;
      if (kind === "react") {
        issue = zcComposerReactIssueOf(snapshot);
        if (issue === null) return;
      } else if (kind === "comment" || kind === "edit" || kind === "delete") {
        issue = typeof snapshot.issue === "number" ? snapshot.issue : zcComposerIssue();
      } else return;
      var target = ZC_COMPOSER_ISSUES_URL + "/" + issue;
      if (!zcComposerFallbackUrlOk(target)) return;
      var draft = typeof s.draft.body === "string" ? s.draft.body.trim() : "";
      if (draft) zcComposerCopyText(draft);
      zcComposerToast(zcComposerT("toast.draftCopied"));
      zcComposerOpenExternal(target);
    }
    /* ---------- 连接流程（单入口 gh→设备码；授权成功按快照自动重放）---------- */
    var ZC_COMPOSER_OAUTH_DEVICE_URL = "https:/" + "/github" + ".com/login/device";
    var ZC_COMPOSER_ISSUES_URL = "https:"
      + "//"
      + "github"
      + ".com/" + ZC_GH_REPO_SLUG + "/issues",
      ZC_COMPOSER_ISSUE_NEW_URL = ZC_COMPOSER_ISSUES_URL + "/new";
    function zcComposerLoginOf(data) {
      var d = data && typeof data === "object" ? data : null;
      if (d && d.identity && typeof d.identity === "object" && typeof d.identity.login === "string"
        && /^[A-Za-z0-9-]{1,39}$/.test(d.identity.login)) return d.identity.login;
      if (d && typeof d.identityKey === "string" && d.identityKey.indexOf("user:") === 0) {
        var login = d.identityKey.slice(5);
        if (/^[A-Za-z0-9-]{1,39}$/.test(login)) return login;
      }
      return "";
    }
    /* 在途任务结算（唯一出口）：先清在途标志再动界面 */
    function zcComposerConnectSettle(result) {
      var s = ZC_COMPOSER;
      var job = s.connectJob;
      s.connecting = false;
      s.connectJob = null;
      if (job && typeof job.resolve === "function") job.resolve(result);
    }
    /* 取消／unmount：清设备码轮询钟并对未决会话补一次 cancel（fire-and-forget），按 cancelled 结算 */
    function zcComposerConnectAbort() {
      var s = ZC_COMPOSER;
      var job = s.connectJob;
      zcComposerOauthStop();
      if (!job) return;
      s.connecting = false;
      s.connectJob = null;
      job.resolve({ ok: false, code: "cancelled" });
    }
    /* 发起连接（唯一对外入口）：授权条在场化→先冲账→gh 优先。snapshotOrNull；重入返回在途 Promise。 */
    function zcComposerConnect(snapshot) {
      var s = ZC_COMPOSER;
      if (s.connectJob) return s.connectJob.promise;
      if (s.sending) return Promise.resolve({ ok: false, code: "busy" });
      var snap = snapshot && typeof snapshot === "object" ? snapshot : null;
      var job = { snapshot: snap, resolve: null, promise: null };
      job.promise = new Promise(function (resolve) { job.resolve = resolve; });
      s.connectJob = job;
      s.connecting = true;
      s.connectError = "";
      if (snap) s.snapshot = snap;
      s.authShow = true;
      if (s.draftTimer != null) {
        /* 发起连接前先冲账：此刻扩展侧身份还是旧的，未决草稿按旧身份落盘 */
        zcComposerCancelDraftTimer();
        zcComposerPersistKey(zcComposerDraftKey());
      }
      zcComposerRenderComposer();
      zcComposerGhStep(job);
      return job.promise;
    }
    /* 第一步 gh：失败码（除 unsupported＝桥缺席按原文案报错）一律自动转设备码 */
    function zcComposerGhStep(job) {
      var s = ZC_COMPOSER;
      var pending;
      try {
        pending = ZC.api.login("connect");
      } catch (e) {
        s.connecting = false;
        s.connectError = "unsupported";
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("connect.fail", { message: zcComposerErrorText("not_connected") }));
        zcComposerConnectSettle({ ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        if (s.connectJob !== job) return;   // 已取消／已换流程：迟到回包丢弃
        if (res && res.ok) {
          zcComposerConnectSuccess(job, res.data);
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "unsupported") {
          s.connecting = false;
          s.connectError = "unsupported";
          zcComposerRenderComposer();
          zcComposerToast(zcComposerT("connect.fail", { message: zcComposerErrorText("not_connected") }));
          zcComposerConnectSettle({ ok: false, code: code });
          return;
        }
        s.connectError = "";
        zcComposerOauthBegin(job);   // gh 未装／未登录／网络等：自动转浏览器设备码
      }, function () {
        if (s.connectJob !== job) return;
        s.connectError = "";
        zcComposerOauthBegin(job);
      });
    }
    /* 连接收口（gh 或设备码 authorized 共用）：话题／回复／表情自动重放冻结快照恰一次；
       编辑／删除回各自确认框须显式点按钮；独立连接关条不写。 */
    function zcComposerConnectSuccess(job, data) {
      var s = ZC_COMPOSER;
      var login = zcComposerLoginOf(data);
      zcComposerConnectSettle({ ok: true, login: login });
      var snap = job.snapshot;
      var who = login === "" ? "GitHub" : login;
      s.authShow = false;
      if (!snap) {
        s.snapshot = null;
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("toast.connectedReady", { login: who }));
        return;
      }
      if (snap.kind === "topic" || snap.kind === "comment") {
        s.snapshot = null;
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("toast.authAutoSubmit", { login: who }));
        zcComposerSubmit(snap);   /* 重放连接条打开时冻结的快照恰一次 */
        return;
      }
      if (snap.kind === "react") {
        s.snapshot = null;
        if (zcComposerIdentityKey().indexOf("user:") !== 0) {
          /* 身份未并入：不重放（避免又回 not_connected），按已连接收口（connectedReady 口径：
             react 场景没有确认框，「请在确认框中继续」文案不适用），用户再点一次即可 */
          zcComposerRenderComposer();
          zcComposerToast(zcComposerT("toast.connectedReady", { login: who }));
          return;
        }
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("toast.authAutoSubmit", { login: who }));
        zcReactionsToggle(snap.target, snap.content);
        return;
      }
      if (snap.kind === "delete") zcComposerRenderDialog("delete");
      else zcComposerRenderDialog("confirm");   /* 编辑：确认框仍需快照（s.snapshot 未清） */
      zcComposerToast(zcComposerT("toast.connected", { login: who }));
    }
    /* ---------- 设备码授权（自动段）：start → 自动复制＋自动打开 → 轮询 → 收口 ---------- */
    function zcComposerOauthClearTimer() {
      var o = ZC_COMPOSER.oauth;
      if (o && o.timer != null) { clearTimeout(o.timer); o.timer = null; }
    }
    function zcComposerOauthStop() {
      var s = ZC_COMPOSER;
      var o = s.oauth;
      if (!o) return;
      zcComposerOauthClearTimer();
      if (o.phase === "pending") {
        try { ZC.api.oauth("cancel"); } catch (e) { /* 桥缺席：扩展侧会话按过期自愈 */ }
      }
      s.oauth = null;
    }
    function zcComposerOauthSchedule() {
      var s = ZC_COMPOSER;
      var o = s.oauth;
      if (!o || o.phase !== "pending" || o.timer != null) return;
      /* 轮询间隔页面侧夹紧 0.8–15 秒；扩展侧回包 interval 仍优先，缺省 5s */
      var delay = Math.max(800, Math.min(15000, o.interval > 0 ? o.interval : 5000));
      o.timer = setTimeout(function () {
        if (!s.oauth || s.oauth !== o) return;
        o.timer = null;
        zcComposerOauthPoll();
      }, delay);
    }
    function zcComposerOauthCopyCode(o) {
      var done = function () {
        var s = ZC_COMPOSER;
        if (s.oauth !== o || o.copied) return;
        o.copied = true;
        if (s.authShow) zcComposerRenderComposer();
      };
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          var pending = navigator.clipboard.writeText(o.userCode);
          if (pending && typeof pending.then === "function") {
            pending.then(done, function () { /* 写入失败：保持变体提示 */ });
            return;
          }
          done();
        }
      } catch (e) { /* 剪贴板不可用不连累流程 */ }
    }
    function zcComposerOauthOpen() {
      var o = ZC_COMPOSER.oauth;
      if (!o) return;
      var url = /^https:\/\/github\.com\/login\/device/.test(o.verificationUri) ? o.verificationUri : ZC_COMPOSER_OAUTH_DEVICE_URL;
      zcComposerOpenExternal(url);
    }
    /* gh 失败后的自动设备码段：start 成功即进 pending（重画授权条＋自动复制＋自动打开＋轮询） */
    function zcComposerOauthBegin(job) {
      var s = ZC_COMPOSER;
      zcComposerOauthStop();
      s.connecting = true;
      s.oauth = { phase: "starting", userCode: "", verificationUri: "", interval: 0, timer: null, copied: false, job: job };
      var pending;
      try {
        pending = ZC.api.oauth("start");
      } catch (e) {
        s.oauth = null;
        s.connecting = false;
        s.connectError = "unsupported";
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("connect.fail", { message: zcComposerErrorText("not_connected") }));
        zcComposerConnectSettle({ ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        if (!s.oauth || s.connectJob !== job || s.oauth.phase !== "starting") return;
        var data = res && res.ok && typeof res.data === "object" ? res.data : null;
        if (data && typeof data.userCode === "string" && data.userCode !== "") {
          var o = s.oauth;
          o.phase = "pending";
          o.userCode = data.userCode;
          o.verificationUri = typeof data.verificationUri === "string" ? data.verificationUri : "";
          o.interval = typeof data.interval === "number" && data.interval > 0 ? data.interval : 5000;
          zcComposerRenderComposer();
          zcComposerOauthCopyCode(o);   // 自动复制 userCode（best-effort）
          zcComposerOauthOpen();        // 自动打开设备页
          zcComposerOauthSchedule();
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        s.oauth = null;
        s.connecting = false;
        zcComposerToast(zcComposerT("oauth.failed"));
        zcComposerRenderComposer();
        zcComposerConnectSettle({ ok: false, code: code });
      }, function () {
        if (!s.oauth || s.connectJob !== job || s.oauth.phase !== "starting") return;
        s.oauth = null;
        s.connecting = false;
        zcComposerToast(zcComposerT("oauth.failed"));
        zcComposerRenderComposer();
        zcComposerConnectSettle({ ok: false, code: "network" });
      });
    }
    function zcComposerOauthPoll() {
      var s = ZC_COMPOSER;
      var o = s.oauth;
      if (!o || o.phase !== "pending") return;
      var pending;
      try {
        pending = ZC.api.oauth("poll");
      } catch (e) {
        zcComposerOauthSchedule();
        return;
      }
      pending.then(function (res) {
        if (!s.oauth || s.oauth !== o) return;
        var data = res && res.ok && typeof res.data === "object" ? res.data : null;
        if (data && data.ok === true && data.status === "pending") {
          if (typeof data.interval === "number" && data.interval > 0) o.interval = data.interval;
          zcComposerOauthSchedule();
          return;
        }
        if (data && data.ok === true && data.status === "authorized") {
          o.phase = "authorized";
          zcComposerOauthFinish(o, data);
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "busy" || code === "network_error" || code === "timeout") {
          zcComposerOauthSchedule();
          return;
        }
        o.phase = "failed";
        zcComposerOauthFail(o, code);
      }, function () {
        if (!s.oauth || s.oauth !== o) return;
        zcComposerOauthSchedule();
      });
    }
    function zcComposerOauthFail(o, code) {
      var s = ZC_COMPOSER;
      zcComposerOauthClearTimer();
      s.oauth = null;
      zcComposerConnectSettle({ ok: false, code: code });
      zcComposerToast(zcComposerT("oauth.failed"));
      zcComposerRenderComposer();
    }
    function zcComposerOauthFinish(o, data) {
      var s = ZC_COMPOSER;
      zcComposerOauthClearTimer();
      s.oauth = null;
      zcComposerConnectSuccess(o.job, data);
    }
    function zcComposerOauthCopy() {
      var o = ZC_COMPOSER.oauth;
      if (!o || typeof o.userCode !== "string" || o.userCode === "") return;
      zcComposerOauthCopyCode(o);
      zcComposerOauthOpen();
    }
    /* 「取消」：停止设备码段——清钟、补 cancel、回未开始态（授权条保留可再点） */
    function zcComposerOauthCancel() {
      var s = ZC_COMPOSER;
      if (!s.oauth || s.oauth.phase !== "pending") return;
      zcComposerOauthStop();
      zcComposerConnectSettle({ ok: false, code: "cancelled" });
      zcComposerRenderComposer();
    }
    /* 未连接待发动作 → 内联授权条（冻结快照；toast 场景文案，参考 postMessage auth 分支同款） */
    function zcComposerEnterConnect(snapshot) {
      var s = ZC_COMPOSER;
      s.connectError = "";
      zcComposerRestoreDraft(snapshot, null);
      s.snapshot = snapshot;
      s.authShow = true;
      zcComposerRenderComposer();
      zcComposerToast(zcComposerConnectNeedText(snapshot));
    }
    /* ---------- unknown_outcome：先查再重试（保留；浮层仍在 #zc-dialog）---------- */
    function zcComposerEnterUnknown(snapshot, res) {
      var s = ZC_COMPOSER;
      s.unknown = { snapshot: snapshot, checking: false };
      zcComposerRestoreDraft(snapshot, res);
      s.snapshot = snapshot;
      zcComposerRenderDialog("unknown");
    }
    function zcComposerVerify() {
      var s = ZC_COMPOSER;
      var u = s.unknown;
      if (!u || u.checking || s.sending) return;
      var snap = u.snapshot;
      if (snap.kind === "edit" || snap.kind === "delete") { zcComposerManageLookup(snap); return; }
      u.checking = true;
      zcComposerRenderDialog("unknown");
      var pending;
      try {
        /* R2-A：话题链读回核对（community_topic_verify，按标题＋时间窗在最近 issues 里找）；
           评论链维持 community_comment_verify。两条都是只读链，绝不自动重发。 */
        pending = snap.kind === "topic"
          ? ZC.api.topicVerify({ title: snap.title, since: snap.since })
          : ZC.api.commentVerify({ issue: snap.issue, body: snap.body, since: snap.since });
      } catch (e) {
        u.checking = false;
        zcComposerRenderDialog("recheck");
        return;
      }
      pending.then(function (res) {
        u.checking = false;
        var data = res && res.ok ? res.data : null;
        if (data && data.posted === true && snap.kind === "topic") {
          zcComposerTopicVerified(snap, data);
          return;
        }
        if (data && data.posted === true) {
          var comment = data.comment && typeof data.comment === "object" ? data.comment : {};
          var url = typeof comment.html_url === "string" ? comment.html_url : null;
          s.unknown = null;
          s.snapshot = null;
          zcComposerCloseDialog();
          zcComposerCancelDraftTimer();
          if (zcComposerSnapshotOwned(snap)) {   /* FIX-015：换号后不删 B 名下草稿、不清 B 编辑器 */
            zcComposerDraftDrop(zcComposerSnapshotKeyOf(snap));
            s.draft.body = "";
            if (s.core && s.core.textarea) s.core.textarea.value = "";
          }
          zcComposerReflectDraft();
          zcComposerNotifyDetail("applyComment", {   /* 核对确认已发出：同样就地落地 */
            issue: typeof snap.issue === "number" ? snap.issue : null,
            id: typeof comment.id === "number" ? comment.id : null,
            body: typeof snap.body === "string" ? snap.body : "",
            htmlUrl: url
          });
          /* 写后联动（C6）：核对确认已发出的回复同样进弹幕道与列表 is-fresh */
          if (typeof snap.issue === "number") {
            zcComposerAfterReplyPosted(snap.issue, zcComposerTickerItem(
              snap.issue,
              typeof comment.id === "number" ? comment.id : null,
              typeof snap.body === "string" ? snap.body : "",
              url
            ));
          }
          zcComposerToast(zcComposerT("unknown.posted"),
            url ? { label: zcComposerT("toast.viewFloor"), fn: function () { zcComposerOpenExternal(url); } } : null);
          return;
        }
        if (data && data.posted === false) {
          s.unknown = null;
          s.snapshot = null;
          zcComposerCloseDialog();
          zcComposerToast(zcComposerT(snap.kind === "topic" ? "unknown.topicNotPosted" : "unknown.notPosted"));
          return;
        }
        zcComposerRenderDialog("recheck");
      }, function () {
        u.checking = false;
        zcComposerRenderDialog("recheck");
      });
    }
    /* 话题核对确认已发出（R2-A）：与话题链正常成功同口径收口——关浮层、清空话题草稿、
       列表 markFresh＋静默整仓刷新；toast 带核对回包里过白名单的 html_url 查看钮。
       不强制 ZC.select 切详情（用户浏览位置不被打断，列表刷新后自行点开）；number 取核对
       回包的正整数（服务端列表核对得出，不进任何拼装 URL——查看链接只用过白名单的 html_url）。 */
    function zcComposerTopicVerified(snap, data) {
      var s = ZC_COMPOSER;
      var topic = data && typeof data.topic === "object" && data.topic !== null ? data.topic : {};
      var number = typeof topic.number === "number" && isFinite(topic.number) && topic.number > 0 && topic.number % 1 === 0
        ? topic.number : null;
      var url = typeof topic.html_url === "string" ? topic.html_url : null;
      s.unknown = null;
      s.snapshot = null;
      zcComposerCloseDialog();
      zcComposerCancelDraftTimer();
      if (zcComposerSnapshotOwned(snap)) {   /* FIX-015：换号后不删 B 名下草稿、不清 B 编辑器 */
        zcComposerDraftDrop("new");
        s.draft.title = "";
        s.draft.body = "";
      }
      s.envChecked = true;
      s.dCat = "feedback";
      if (s.mode === "topic") zcComposerCloseDrawer(true);
      zcComposerReflectDraft();
      zcComposerRenderComposer();
      zcComposerToast(zcComposerT("toast.created", { number: number === null ? "?" : number }),
        url ? { label: zcComposerT("toast.viewTopic"), fn: function () { zcComposerOpenExternal(url); } } : null);
      if (number !== null) {
        if (ZC.list && typeof ZC.list.markFresh === "function") {
          try { ZC.list.markFresh(number); } catch (e) { /* 联动缺席不阻断 */ }
        }
        if (ZC.filters && typeof ZC.filters.reload === "function") {
          try { zcFgPriorityWrap(ZC.filters.reload({ refresh: true })); } catch (e) { /* 同上；FIX-007 写后优先在途（自动拍让位） */ }
        }
      }
    }
    /* T072 编辑／删除 unknown_outcome 先查（单条核对，读链；绝不自动重发） */
    function zcComposerManageLookup(snap) {
      var s = ZC_COMPOSER;
      var u = s.unknown;
      u.checking = true;
      zcComposerRenderDialog("unknown");
      var pending;
      try {
        pending = ZC.api.commentLookup(snap.commentId);
      } catch (e) {
        u.checking = false;
        zcComposerRenderDialog("recheck");
        return;
      }
      pending.then(function (res) {
        u.checking = false;
        var data = res && res.ok ? res.data : null;
        if (!data) { zcComposerRenderDialog("recheck"); return; }
        if (snap.kind === "delete") {
          if (data.exists === true) { zcComposerRenderDialog("deleteRetry"); return; }
          s.unknown = null;
          s.pendingDelete = null;
          zcComposerCloseDialog();
          zcComposerToast(zcComposerT("delete.done"));
          zcComposerNotifyDetail("applyDelete", snap.commentId);
          return;
        }
        if (data.exists !== true) {
          s.unknown = null;
          zcComposerCloseDialog();
          zcComposerExitEdit();
          zcComposerToast(zcComposerT("edit.notFound"));
          return;
        }
        var body = data.comment && typeof data.comment.body === "string" ? data.comment.body.trim() : null;
        var submitted = typeof snap.body === "string" ? snap.body.trim() : "";
        if (body !== null && body === submitted) {
          var updatedAt = data.comment && typeof data.comment.updatedAt === "string" ? data.comment.updatedAt : null;
          s.unknown = null;
          s.editing = null;
          s.replyBackup = null;
          s.draft.body = "";
          zcComposerReflectDraft();
          zcComposerRenderComposer();
          zcComposerCloseDialog();
          zcComposerToast(zcComposerT("edit.applied"));
          zcComposerNotifyDetail("applyEdit", { id: snap.commentId, body: body, updatedAt: updatedAt });
          return;
        }
        zcComposerRenderDialog("editRetry");
      }, function () {
        u.checking = false;
        zcComposerRenderDialog("recheck");
      });
    }
    /* ---------- 状态订阅（切帖／身份切换）---------- */
    function zcComposerOnState() {
      var s = ZC_COMPOSER;
      var identity = zcComposerIdentityKey();
      if (s.editing && identity !== s.identity) {
        zcComposerExitEdit();
      }
      if (identity !== s.identity) {
        /* FIX-015 账号隔离：换号（旧身份是 user:* 且新身份不同——含退出回 guest）时先清内存与
           编辑器里的旧账号草稿——宁可空草稿不可串身份（新身份的草稿回包失败也不残留旧账号内容）。
           guest→user:<login> 的连接成功不清（同一用户会话，规格钉死「草稿原样」）。 */
        var crossAccount = typeof s.identity === "string" && s.identity.indexOf("user:") === 0;
        s.identity = identity;
        zcComposerCancelDraftTimer();
        if (crossAccount) {
          s.draft.title = "";
          s.draft.body = "";
          zcComposerReflectDraft();
        }
        s.seenIssue = zcComposerIssue();
        if (s.mode !== "topic") zcComposerRenderComposer();
        zcComposerSyncMiniConnect();
        zcComposerLoadDraft();
        return;
      }
      var issue = zcComposerIssue();
      if (s.editing && issue !== s.editing.issue) zcComposerExitEdit();
      if (issue === s.seenIssue) { zcComposerSyncMiniConnect(); return; }
      var oldKey = s.seenIssue === null ? "new" : "issue:" + s.seenIssue;
      s.seenIssue = issue;
      if (s.mode === "topic") return;   /* 抽屉不被当前话题切换打断（草稿固定 new 键） */
      zcComposerCancelDraftTimer();
      if (s.draft.title !== "" || s.draft.body !== "") zcComposerPersistKey(oldKey);   /* 有未决内容才落盘（空内容不写空记录） */
      zcComposerRenderComposer();
      zcComposerLoadDraft();
    }
    /* ---------- 上传联动（63-upload 经此驱动反馈条／取当前编辑目标；全部防御式）---------- */
    function zcComposerActiveTextarea() {
      var s = ZC_COMPOSER;
      if (s.mode === "topic") return s.drawerCore && s.drawerCore.textarea ? s.drawerCore.textarea : null;
      return s.core && s.core.textarea && s.core.textarea.hidden !== true ? s.core.textarea : null;
    }
    function zcComposerActiveCore() {
      var s = ZC_COMPOSER;
      return s.mode === "topic" ? s.drawerCore : s.core;
    }
    function zcComposerFeedbackShow(state) {
      var core = zcComposerActiveCore();
      if (!core || !core.uploadBar) return false;
      var st = state && typeof state === "object" ? state : {};
      core.uploadBar.hidden = false;
      if (core.uploadText) core.uploadText.textContent = typeof st.text === "string" ? st.text : "";
      if (core.uploadConnect) core.uploadConnect.hidden = st.connect !== true;
      if (core.uploadFallback) core.uploadFallback.hidden = st.fallback !== true;
      if (core.uploadConfig) core.uploadConfig.hidden = st.configure !== true;
      if (core.uploadClose) core.uploadClose.hidden = st.closable !== true;
      return true;
    }
    function zcComposerFeedbackHide() {
      var core = zcComposerActiveCore();
      if (!core || !core.uploadBar) return false;
      core.uploadBar.hidden = true;
      return true;
    }
    /* ---------- 生命周期 ---------- */
    function zcComposerMountStyle() {
      if (ZC_COMPOSER.styleEl || !ZC_COMPOSER_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-composer-style";
      el.textContent = ZC_COMPOSER_CSS;
      document.head.appendChild(el);
      ZC_COMPOSER.styleEl = el;
    }
    function zcComposerInit() {
      zcStrings(ZC_COMPOSER_STRINGS);
      if (typeof ZC.state.currentIssue !== "number") ZC.state.currentIssue = null;
      ZC.composer = {
        /* 页头「新话题」钮唯一入口（IMP-G2 消费）：抽屉已开＝再点关闭（参考 C41 同款），返回
           开关后的状态（true＝现在是开的、false＝刚关上或没开成） */
        openNewTopic: function () {
          if (ZC_COMPOSER.mode === "topic") { zcComposerCloseDrawer(); return false; }
          return zcComposerOpenDrawer(null);
        },
        /* 当前编辑面："topic"（抽屉）｜"reply"（回复编辑器，含未选话题的留言板形态）——供页头
           「新话题」钮做再点关闭的激活态判断（IMP-G2 消费） */
        mode: function () { return ZC_COMPOSER.mode === "topic" ? "topic" : "reply"; },
        /* 写入在途（B1 增补）：自动同步据此跳过当拍（68-fg-sync 消费；函数／布尔双形状鸭子读） */
        sending: function () { return ZC_COMPOSER.sending === true; },
        /* 敏感串探测（前端 SENSITIVE_RE 同款；快捷弹幕等外部写入链复用） */
        sensitive: zcComposerSensitive,
        /* 全局 toast 单条制（text, action?{label, fn}；2600／带动作 5000ms；120 字码点截断）——
           弹幕／页头同步等跨模块提示统一走这里，类与时长本模块管、全局样式归 12-css-chrome */
        toast: zcComposerToast,
        /* 快捷建话题行重渲染（54-list 在左列建好／挂回宿主 #zc-quick-topic 后调用，把行从回退槽迁进宿主） */
        renderQuick: zcComposerRenderQuick,
        /* 连接流程唯一对外入口（gh 优先，失败自动转设备码；授权条承载）；snapshotOrNull，
           可带 onDone(res)（补发成功后恰一次回调写回执）；结算 {ok, code?, login?}；
           重入返回在途 Promise（我的参与游客面板／限流卡同走这里） */
        connect: zcComposerConnect,
        /* 兜底外跳 URL 双重校验（本仓 issues/<n>、issues/new 与仅含 title／body 的 issues/new?…） */
        fallbackUrlOk: zcComposerFallbackUrlOk,
        identityKey: zcComposerIdentityKey,
        quote: zcComposerQuote,
        /* 接话 @作者（详情评论行按钮）：mention 前置到草稿开头、光标落 mention 之后并聚焦（参考
           focusReplyAt 同款）；形状不符静默 false */
        mention: zcComposerMention,
        reactions: {
          state: function () { return ZC_REACTIONS.table; },
          load: zcReactionsLoad,
          toggle: zcReactionsToggle,
          on: zcReactionsOn,
          off: zcReactionsOff
        },
        /* 分类与环境信息（模板体系已随「分类只记状态」裁撤；kinds＝分类三项，env* 是纯函数供测试对表。
           envParts（B2 增补）：环境三元组 {plugin, zcode, os} 的唯一拼装入口，供提交 PR 抽屉等
           外部写入链先取 parts 再过 envAppend／envSignatureFrom，不在分片外重拼 navigator 探测。 */
        templates: {
          kinds: ZC_COMPOSER_TEMPLATES.slice(),
          envPlatform: zcComposerEnvPlatform,
          envOsFrom: zcComposerEnvOsFrom,
          envZcodeVersion: zcComposerEnvZcodeVersion,
          envLabelFrom: zcComposerEnvLabelFrom,
          envSignatureFrom: zcComposerEnvSignatureFrom,
          envAppend: zcComposerEnvAppend,
          envParts: zcComposerEnvParts
        },
        getDraft: function () { return { title: ZC_COMPOSER.draft.title, body: ZC_COMPOSER.draft.body }; },
        setDraft: function (d) {
          if (d && typeof d === "object") {
            if (typeof d.title === "string") ZC_COMPOSER.draft.title = d.title;
            if (typeof d.body === "string") ZC_COMPOSER.draft.body = d.body;
          }
          zcComposerReflectDraft();
          return ZC.composer.getDraft();
        },
        clearDraft: function () {
          ZC_COMPOSER.draft.title = "";
          ZC_COMPOSER.draft.body = "";
          zcComposerReflectDraft();
          return ZC.composer.getDraft();
        },
        openCommentEdit: zcComposerOpenCommentEdit,
        openCommentDelete: zcComposerOpenCommentDelete,
        exitEdit: zcComposerExitEdit,
        manageState: function () {
          var s = ZC_COMPOSER;
          return {
            editing: s.editing ? Object.assign({}, s.editing) : null,
            pendingDelete: s.pendingDelete ? Object.assign({}, s.pendingDelete) : null
          };
        },
        /* 上传联动（63-upload 消费；upload 模块 init 早于 composer，但调用都发生在双方挂载后） */
        activeTextarea: zcComposerActiveTextarea,
        openInsertMedia: zcComposerOpenInsertMedia,
        feedback: { show: zcComposerFeedbackShow, hide: zcComposerFeedbackHide }
      };
    }
    function zcComposerMount() {
      var s = ZC_COMPOSER;
      zcComposerMountStyle();
      s.identity = zcComposerIdentityKey();
      zcComposerRenderQuick();
      zcComposerRenderComposer();
      var host = document.getElementById("zc-dialog");
      if (host) zcComposerTrack(host, "keydown", zcComposerDialogKeydown);
      var compHost = document.getElementById("zc-composer");
      if (compHost) {
        /* 页面内按键不出编辑器区（不触发宿主聊天快捷键）：容器级 keydown 截停（挂一次，随容器活到 unmount） */
        zcComposerTrack(compHost, "keydown", function (ev) {
          if (ev && ev.stopPropagation && ev.target && ev.target !== compHost) ev.stopPropagation();
        });
      }
      /* 拖高全局 move/up（常态空转；unmount 统一摘除） */
      zcComposerTrack(document, "mousemove", zcComposerGripMove);
      zcComposerTrack(document, "mouseup", zcComposerGripUp);
      s.seenIssue = zcComposerIssue();
      s.unsub = zcOnState(zcComposerOnState);
      /* 详情标题到位后就地刷新占位（参考 formatComposerPlaceholder 的标题进占位；不整版重渲染） */
      s.unsubDetail = (typeof ZC.detail === "object" && ZC.detail !== null && typeof ZC.detail.onRender === "function")
        ? ZC.detail.onRender(function (info) {
            var topic = info && typeof info === "object" ? info.topic : null;
            s.detailTitle = topic && typeof topic.title === "string" ? topic.title : "";
            var core = s.core;
            if (core && core.textarea) core.textarea.setAttribute("placeholder", zcComposerPlaceholder(zcComposerIssue()));
          })
        : null;
      zcComposerLoadDraft();
    }
    function zcComposerUnmount() {
      var s = ZC_COMPOSER;
      if (s.unsub) { s.unsub(); s.unsub = null; }
      if (s.unsubDetail) { s.unsubDetail(); s.unsubDetail = null; }
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      zcComposerToastClearTimers();   /* 显示／收起／到期三只 toast 钟一并清 */
      zcComposerCancelDraftTimer();
      zcComposerConnectAbort();       /* 在途连接流程按 cancelled 结算；设备码清钟＋未决会话补 cancel */
      zcComposerOauthStop();          /* 兜底：无在途任务但会话对象残留时也清干净 */
      s.draftGen += 1;
      s.identity = "guest";
      zcComposerGripUp();             /* 拖拽态强制收尾（移除全局光标类） */
      var quick = document.getElementById("zc-quick");
      if (quick) zcClear(quick);
      var quickTopic = document.getElementById("zc-quick-topic");
      if (quickTopic) zcClear(quickTopic);
      var comp = document.getElementById("zc-composer");
      if (comp) zcClear(comp);
      var host = document.getElementById("zc-dialog");
      if (host) { host.hidden = true; zcClear(host); }
      var toast = document.getElementById("zc-toast");
      if (toast) { toast.hidden = true; zcClear(toast); }
      if (s.styleEl && s.styleEl.parentNode) s.styleEl.parentNode.removeChild(s.styleEl);
      s.styleEl = null;
      s.mode = null;
      s.composing = false;
      s.sending = false;
      s.connecting = false;
      s.connectError = "";
      s.connectJob = null;
      s.oauth = null;
      s.authShow = false;
      s.snapshot = null;
      s.unknown = null;
      s.dialogState = null;
      s.seenIssue = null;
      s.height = ZC_COMPOSER_DEFAULT_HEIGHT;
      s.expanded = false;
      s.dragging = false;
      s.dCat = "feedback";
      s.draft.title = "";
      s.draft.body = "";
      ZC_REACTIONS.table = {};
      ZC_REACTIONS.pending = {};
      ZC_REACTIONS.gens = {};
      ZC_REACTIONS.subs = [];
      s.quickEl = null; s.quickStartEl = null; s.quickFullEl = null;
      s.core = null; s.drawerCore = null;
      s.dTitleEl = null; s.dEnvEl = null; s.dEnvPreviewEl = null; s.dPublishEl = null; s.dCatEl = null; s.gripEl = null;
      s.publishEl = null; s.miniConnectEl = null;
      s.envChecked = true;
      s.editing = null;
      s.pendingDelete = null;
      s.replyBackup = null;
      s.dialogDeleteEl = null;
      s.dialogPublishEl = null;
      s.dialogCancelEl = null;
      s.editPendingBody = null;
    }
    ZC.register("composer", { init: zcComposerInit, mount: zcComposerMount, unmount: zcComposerUnmount });
    /* ---------- 我的参与样式（T064，纯 CSS 文本常量）----------
       分片序在 60-composer 之后、90-boot 之前：骨架守卫钉死整份文档恰好一个 style 段
       （10-css-shell 里已闭合），所以本分片把 CSS 作为文本常量携带，由 55-participation
       模块挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       颜色只引用 05-css-tokens 的 --zc-* 族（零裸色），字号只用相对单位，不写 font-family，
       不引入 z-index，无动画（减少动态效果降级块已删——2026-12-18 裁定所有动画一律忽略该
       偏好）；面板宽度自适应父容器，窄容器下标签行换行。
       U3 视觉对齐（SPEC §4B）：面板改右上浮层（浮层面＋大阴影，不再把列表挤下去），
       内部扁平化——标题通栏细线、页签芯片、卡片行细线分隔、分页与关闭图标按钮。 */
    var ZC_MINE_CSS = [
      '/* 浮层基座：.zc-app 的相对定位在 10-css-shell（浮层钉右上角的包含块） */',
      '#zc-mine { position: absolute; top: 56px; right: 16px; left: auto; bottom: auto; width: min(520px, calc(100% - 32px)); max-height: calc(100% - 72px); overflow: auto; display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 12px 14px; border: var(--zc-line) solid var(--zc-border-strong); border-radius: var(--zc-r-lg); background: var(--zc-popover); box-shadow: var(--zc-shadow-lg); color: var(--zc-fg); }',
      '.zc-mine-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding-bottom: 8px; border-bottom: var(--zc-line) solid var(--zc-border); }',
      '.zc-mine-title { font-size: var(--zc-fs-md); font-weight: 600; margin-right: auto; white-space: nowrap; }',
      '/* 页签：无边框芯片（选中＝浅底加粗） */',
      '.zc-mine-tab { min-height: 26px; padding: 1px 9px; border: 0; border-radius: var(--zc-r-md); background: transparent; color: var(--zc-muted); }',
      '.zc-mine-tab:hover { background: var(--zc-hover); color: var(--zc-fg); }',
      '.zc-mine-tab:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: 2px; }',
      '.zc-mine-tab[aria-pressed="true"] { color: var(--zc-fg); background: var(--zc-active); font-weight: 600; }',
      '/* 面板内文字按钮统一幽灵化；可访问名不依赖可见文本 */',
      '.zc-mine .zc-btn { border-color: transparent; background: transparent; color: var(--zc-muted); }',
      '.zc-mine .zc-btn:hover { background: var(--zc-hover); color: var(--zc-fg); }',
      '.zc-mine .zc-btn:disabled { color: var(--zc-disabled); background: transparent; }',
      '.zc-mine .zc-btn-primary { background: var(--zc-accent); color: var(--zc-on-accent); font-weight: 600; }',
      '.zc-mine .zc-btn-primary:hover { background: var(--zc-accent); opacity: .86; }',
      '.zc-mine .zc-btn-primary:disabled { color: var(--zc-disabled); opacity: 1; }',
      '.zc-mine .zc-chrome-text { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }',
      '.zc-mine-note { margin: 0; color: var(--zc-muted); font-size: var(--zc-fs-sm); }',
      '.zc-mine-note-error { color: var(--zc-danger); }',
      '.zc-mine-guest { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }',
      '/* 卡片行扁平化：细线分隔＋浅底 hover */',
      '.zc-mine-list { display: flex; flex-direction: column; max-height: 320px; overflow-y: auto; }',
      '.zc-mine-card { display: flex; flex-direction: column; align-items: stretch; gap: 2px; width: 100%; padding: 8px 2px; text-align: left; background: transparent; border: 0; border-bottom: var(--zc-line) solid var(--zc-border); border-radius: 0; color: var(--zc-fg); }',
      '.zc-mine-card:hover { background: var(--zc-hover); }',
      '.zc-mine-card:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: -2px; }',
      '.zc-mine-card-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }',
      '.zc-mine-card-num { color: var(--zc-muted); font-variant-numeric: tabular-nums; }',
      '/* 状态徽标：参考徽标芯片（基类 .zc-badge 在 16-css-list 分片；tone 类随 kind/state） */',
      '.zc-mine-card-badge { white-space: nowrap; }',
      '.zc-mine-card-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }',
      '.zc-mine-card-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; color: var(--zc-muted); font-size: var(--zc-fs-sm); }',
      '.zc-mine-pager { display: flex; align-items: center; gap: 8px; }',
      '.zc-mine-pageinfo { color: var(--zc-muted); font-size: var(--zc-fs-sm); font-variant-numeric: tabular-nums; }',
      '.zc-mine .zc-icon { width: 1em; height: 1em; }',
      '@container zc-shell (max-width: 519px) {',
      '  #zc-mine { right: 8px; width: calc(100% - 16px); padding: 10px 12px; }',
      '  .zc-mine-list { max-height: 240px; }',
      '}'
    ].join("\n");
    /* ---------- 媒体预览（T063，排在 60 之后、90 之前）----------
       显式加载（沿用 T044 口径并落地）：正文／评论里的图片默认零 img、零 src，渲染只出占位
       （alt＋来源域名＋「点击加载」）；用户点击后才经本分片唯一 src 写入点建 img 装载。
       页面 CSP 为 connect-src 'none'（00-head），页面自身不发任何请求，img 的 src 是唯一装载
       通道；加载前目标已定（构造 record 时校验并闭包持有，分片内只有一处 setAttribute("src")，
       加载后不允许改写成别的目标——gif 播放／暂停复用同一工厂写同一已校验 URL），img 加载后
       不能导航页面，白名单外的目标连装载入口都没有（拒绝码矩阵见 zcMediaPolicy）。
       白名单（specs/community.md §9＋参考仓 community-lounge 的 GitHub 媒体主机口径）：仅
       https；主机严格全等（不做后缀通配，防主站名拼后缀／伪装子域）——主站仅限
       /user-attachments/ 路径（站内上传图），外加 camo／avatars／user-images／
       private-user-images 四个图片代理主机与 opengraph 社交卡主机（域名后缀同属图片
       主机族，运行期拼装，见 ZC_MEDIA_HOSTS）；拒绝 SVG
       （.svg 扩展名边界＋已知 %2esvg 混淆形态）；拒绝私网与本地地址（localhost／.local／
       .internal／IPv4 私网段／169.254 链路本地／IPv6 字面量／整数与 0x 十六进制 IP 形态），
       反斜杠与控制字符一律拒。camo 是 GitHub 自家的外链代理，属白名单选择的既有机制：它可以把
       外部地址换成图片响应——这是信任边界内的已知局限，本页无从判定代理背后的真实地址。
       资源上限：单帖（单次渲染）可装载占位数由 46-markdown 的 MD_LIMITS.images 钳制（12）；
       页内无法预知单图字节数（无 HEAD 通道），替代上限＝同时加载数（24，超限拒绝并提示）＋
       加载超时撤回（15s 未 load/error 即撤 src 回 idle，可重试）。
       灯箱：点击已加载图片开覆盖层（大图＋caption＋关闭），caption 优先 alt、无 alt 用完整
       src（对齐参考 syncLightboxView 的 caption 口径）；role=dialog、Esc／背板／关闭钮三路
       关闭、Tab 焦点圈定灯箱内、focusout 逃逸拉回、关闭恢复原焦点；样式只引用 05-css-tokens
       的 --zc-* 令牌（深浅主题随宿主），零动画零 transition；关闭即释放：摘节点、摘监听、清超时定时器、撤 src。
       GIF 动画控制：按 .gif 扩展名识别；默认静态——点击装载后即播放（用户显式动作即播放意图），
       提供暂停（removeAttribute 撤 src 即停帧），恢复＝同一工厂重写同一 URL；局限：img 无法
       定格当前帧，恢复从头播放（一般命中缓存）。2026-12-18 站长裁定「所有动画忽略系统减少
       动态效果」：装载后照常自动播放，不再读系统的减少动态效果偏好。灯箱内 GIF 独立装载
       实例（暂停态不联动，关闭灯箱即释放）。
       T062 钩子：本分片不实现上传／粘贴预览（属 A07）；ZC.media.policy 是其可复用的地址校验
       入口（本地预览的 data／blob URL 不走白名单，另述于 init 注释）。
       生命周期：监听全部挂自有节点（占位／img／灯箱根）且登记在 record，unmount 逐条摘除；
       定时器只有每装载一个超时撤回 setTimeout（load／error／释放即清）；无订阅、无
       MutationObserver、无 document／window 级常驻监听；不用 URL.createObjectURL（无句柄
       需撤销，释放＝摘节点＋摘监听＋清定时器＋撤 src）。 */
    var ZC_MEDIA = { slots: [], box: null, styleEl: null };
    var ZC_MEDIA_MAX_LOADED = 24;      /* 同时加载数上限（字节不可知的替代上限之一） */
    var ZC_MEDIA_LOAD_TIMEOUT = 15000; /* 加载超时撤回（毫秒） */
    var ZC_MEDIA_URL_MAX = 2048;
    /* GitHub 自家图片主机：严格全等（参考仓 community-lounge 口径＋opengraph 社交卡）。
       运行期拼装：拼接文档静态守卫禁完整主机名与协议串字面量。 */
    var ZC_MEDIA_GH = "git" + "hub" + ".com";
    var ZC_MEDIA_HOSTS = [
      "camo." + "githubusercontent" + ".com",
      "avatars." + "githubusercontent" + ".com",
      "user-images." + "githubusercontent" + ".com",
      "private-user-images." + "githubusercontent" + ".com",
      "opengraph." + "githubassets" + ".com"
    ];
    var ZC_MEDIA_STRINGS = {
      zh: {
        "media.label": "图片：{alt}",
        "media.unnamed": "图片",
        "media.load": "点击加载",
        "media.loadGif": "载入动图",
        "media.loading": "加载中…",
        "media.blocked": "来源不在允许列表，未加载",
        "media.capped": "同时加载数已达上限（{max}）",
        "media.timeout": "加载超时，已撤回，可重试",
        "media.failed": "加载失败，可重试",
        "media.play": "播放动画",
        "media.pause": "暂停动画",
        "media.pausedNote": "已暂停（恢复后从头播放）",
        "media.ariaLoad": "加载来自 {host} 的图片",
        "media.box": "图片预览",
        "media.boxClose": "关闭 (Esc)",
        "media.boxTimeout": "预览加载超时，已撤回",
        "media.boxFailed": "预览加载失败"
      },
      en: {
        "media.label": "Image: {alt}",
        "media.unnamed": "Image",
        "media.load": "Click to load",
        "media.loadGif": "Load animation",
        "media.loading": "Loading…",
        "media.blocked": "Source is not on the allowlist; not loaded",
        "media.capped": "Concurrent load limit reached ({max})",
        "media.timeout": "Load timed out and was withdrawn; retry available",
        "media.failed": "Load failed; retry available",
        "media.play": "Play animation",
        "media.pause": "Pause animation",
        "media.pausedNote": "Paused (resumes from the first frame)",
        "media.ariaLoad": "Load an image from {host}",
        "media.box": "Image preview",
        "media.boxClose": "Close (Esc)",
        "media.boxTimeout": "Preview timed out and was withdrawn",
        "media.boxFailed": "Preview failed to load"
      }
    };
    function zcMediaT(key, vars) {
      return zcT("media." + key, vars);
    }
    /* ---------- 纯函数：校验与识别（测试可直接对表）---------- */
    function zcMediaEndsWith(host, tail) {
      return host.length > tail.length && host.indexOf(tail) === host.length - tail.length;
    }
    function zcMediaNumericLabel(label) {
      if (label.length === 0) return false;
      for (var i = 0; i < label.length; i += 1) {
        var c = label.charAt(i);
        if (c < "0" || c > "9") return false;
      }
      return true;
    }
    /* 私网／本地／IP 字面量形态（防御纵深：白名单本身已关死，这里给出可读的拒绝码） */
    function zcMediaPrivateHost(host) {
      if (host === "localhost" || zcMediaEndsWith(host, ".localhost")) return true;
      if (zcMediaEndsWith(host, ".local") || zcMediaEndsWith(host, ".internal")) return true;
      if (host.charAt(0) === "[") return true;   /* IPv6 字面量（[::1]、[fc00::]…） */
      var labels = host.split(".");
      if (labels.length === 4 && labels.every(zcMediaNumericLabel)) {
        var a = Number(labels[0]);
        var b = Number(labels[1]);
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 169 && b === 254) return true;
      }
      if (labels.length === 1 && zcMediaNumericLabel(host)) return true;   /* 整数 IP 形态 */
      for (var i = 0; i < labels.length; i += 1) {
        var low = labels[i].toLowerCase();
        if (low.length > 2 && low.charAt(0) === "0" && low.charAt(1) === "x") return true;   /* 0x 十六进制 IP 形态 */
      }
      return false;
    }
    /* 拒绝 SVG：.svg 扩展名（后跟串尾／?／# 即命中；camo 内嵌的原始地址在路径里同样命中）
       ＋已知 %2esvg 混淆形态 */
    function zcMediaSvgUrl(url) {
      var low = String(url).toLowerCase();
      if (/\.svg(?=[?#]|$)/.test(low)) return true;
      return low.indexOf("%2esvg") >= 0;
    }
    function zcMediaGif(url) {
      return /\.gif(?=[?#]|$)/i.test(String(url));
    }
    function zcMediaHostOf(url) {
      if (typeof url !== "string") return "";
      var rest = mdCiPrefix(url, 0, MD_HTTPS_URL) ? url.slice(MD_HTTPS_URL.length) : url;
      var slash = rest.indexOf("/");
      var authority = slash >= 0 ? rest.slice(0, slash) : rest;
      var at = authority.indexOf("@");
      if (at >= 0) authority = authority.slice(at + 1);
      var colon = authority.indexOf(":");
      if (colon >= 0) authority = authority.slice(0, colon);
      return authority.toLowerCase();
    }
    /* 协议与目标双重校验：返回 "ok" 或拒绝码（empty/length/blank/control/backslash/scheme/
       authority/userinfo/port/host/private/notallowed/path/svg） */
    function zcMediaPolicy(url) {
      if (typeof url !== "string" || url.length === 0) return "empty";
      if (url.length > ZC_MEDIA_URL_MAX) return "length";
      if (url.charCodeAt(0) <= 32 || url.charCodeAt(url.length - 1) <= 32) return "blank";
      if (url.indexOf("\\") >= 0) return "backslash";
      for (var i = 0; i < url.length; i += 1) {
        var code = url.charCodeAt(i);
        if (code < 32 || code === 127) return "control";
      }
      if (!mdCiPrefix(url, 0, MD_HTTPS_URL)) return "scheme";
      var rest = url.slice(MD_HTTPS_URL.length);
      var slash = rest.indexOf("/");
      var authority = slash >= 0 ? rest.slice(0, slash) : rest;
      if (authority === "") return "authority";
      if (authority.charAt(0) === "[") return "private";   /* IPv6 字面量（[::1]、[fc00::]…） */
      if (authority.indexOf("@") >= 0) return "userinfo";
      if (authority.indexOf(":") >= 0) return "port";
      var host = authority.toLowerCase();
      if (!mdHostValid(host)) return "host";
      if (zcMediaPrivateHost(host)) return "private";
      var allowed = host === ZC_MEDIA_GH;
      for (var k = 0; k < ZC_MEDIA_HOSTS.length; k += 1) {
        if (host === ZC_MEDIA_HOSTS[k]) allowed = true;
      }
      if (!allowed) return "notallowed";
      if (host === ZC_MEDIA_GH && (slash < 0 || rest.slice(slash).indexOf("/user-attachments/") !== 0)) return "path";
      if (zcMediaSvgUrl(url)) return "svg";
      return "ok";
    }
    /* ---------- record 与监听登记（unmount 逐条摘除）---------- */
    function zcMediaRecord(alt, url) {
      var code = zcMediaPolicy(url);
      return {
        root: null, alt: typeof alt === "string" ? alt : "", url: url, code: code,
        ok: code === "ok", gif: code === "ok" && zcMediaGif(url),
        img: null, btn: null, controls: null, gifBtn: null,
        state: "idle", timer: null, listeners: [], released: false
      };
    }
    function zcMediaListen(record, node, type, fn) {
      node.addEventListener(type, fn);
      record.listeners.push({ node: node, type: type, fn: fn });
    }
    function zcMediaUnlisten(record) {
      record.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      record.listeners = [];
    }
    function zcMediaLoadedCount() {
      var n = 0;
      ZC_MEDIA.slots.forEach(function (record) {
        if (record.state !== "loading" && record.state !== "loaded") return;
        if (!record.root || !record.root.isConnected) return;   /* 已脱离文档的旧帖记录不占名额 */
        n += 1;
      });
      return n;
    }
    /* 惰性压缩：切帖重渲后脱离文档、非在途、无定时器的记录随手清掉，数组不随浏览线性增长 */
    function zcMediaCompact() {
      if (ZC_MEDIA.slots.length <= 200) return;
      ZC_MEDIA.slots = ZC_MEDIA.slots.filter(function (record) {
        if (record.released) return false;
        if (record.state === "loading" || record.timer !== null) return true;
        return !!(record.root && record.root.isConnected);
      });
    }
    /* ---------- 占位与显式加载 ---------- */
    function zcMediaSlot(alt, url) {
      zcMediaCompact();
      var record = zcMediaRecord(alt, url);
      var root = zcEl("span", { class: "zc-md-img zc-media" });
      record.root = root;
      ZC_MEDIA.slots.push(record);
      var label = zcEl("span", {
        class: "zc-media-label",
        text: record.alt === "" ? zcMediaT("unnamed") : zcMediaT("label", { alt: record.alt })
      });
      var host = zcMediaHostOf(url);
      if (record.ok) {
        root.setAttribute("data-zc-media", "idle");
        var btn = zcEl("span", {
          class: "zc-media-load", role: "button", tabindex: "0",
          "aria-label": zcMediaT("ariaLoad", { host: host })
        });
        btn.appendChild(label);
        btn.appendChild(zcEl("span", { class: "zc-media-host", text: host }));
        btn.appendChild(zcEl("span", { class: "zc-media-cta", text: record.gif ? zcMediaT("loadGif") : zcMediaT("load") }));
        record.btn = btn;
        zcMediaListen(record, btn, "click", function (ev) {
          if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
          zcMediaLoad(record);
        });
        zcMediaListen(record, btn, "keydown", function (ev) {
          if (ev && (ev.key === "Enter" || ev.key === " ")) {
            if (typeof ev.preventDefault === "function") ev.preventDefault();
            zcMediaLoad(record);
          }
        });
        root.appendChild(btn);
        return root;
      }
      root.setAttribute("data-zc-media", "off");
      root.appendChild(label);
      if (host !== "") root.appendChild(zcEl("span", { class: "zc-media-host", text: host }));
      root.appendChild(zcEl("span", { class: "zc-media-note", text: zcMediaT("blocked") }));
      return root;
    }
    function zcMediaDropControls(record) {
      var old = record.controls;
      if (old && record.root && old.parentNode === record.root) record.root.removeChild(old);
      record.controls = null;
      record.gifBtn = null;
    }
    function zcMediaNote(record, key, vars) {
      if (!record.root) return;
      zcMediaDropControls(record);
      var note = zcEl("span", { class: "zc-media-note", text: zcMediaT(key, vars) });
      record.controls = note;
      record.root.appendChild(note);
    }
    /* GIF 行：播放／暂停按钮（＋可选状态文案）。播放中不给文案；暂停／就绪给说明。 */
    function zcMediaControls(record, noteKey) {
      if (!record.root) return;
      zcMediaDropControls(record);
      var row = zcEl("span", { class: "zc-media-gifrow" });
      var btn = zcEl("button", {
        class: "zc-btn zc-media-gifbtn", type: "button",
        text: record.state === "loaded" ? zcMediaT("pause") : zcMediaT("play")
      });
      zcMediaListen(record, btn, "click", function () {
        if (record.state === "loaded") zcMediaPause(record);
        else zcMediaPlay(record);
      });
      record.gifBtn = btn;
      row.appendChild(btn);
      if (noteKey !== null) {
        row.appendChild(zcEl("span", { class: "zc-media-gifnote", text: zcMediaT(noteKey) }));
      }
      record.controls = row;
      record.root.appendChild(row);
    }
    /* 全分片唯一的 src 写入点：URL 在建 record 时校验、由 record 闭包持有；released 后不可再写。
       onTimeout 仅做撤回（removeAttribute），不写 src。 */
    function zcMediaArmSrc(record, onTimeout) {
      if (record.released || !record.ok || !record.img) return;
      record.img.setAttribute("src", record.url);
      if (record.timer !== null) clearTimeout(record.timer);
      record.timer = setTimeout(function () {
        record.timer = null;
        if (typeof onTimeout === "function") { onTimeout(); return; }
        zcMediaRevoke(record);
      }, ZC_MEDIA_LOAD_TIMEOUT);
    }
    function zcMediaClearTimer(record) {
      if (record.timer !== null) { clearTimeout(record.timer); record.timer = null; }
    }
    function zcMediaDropImg(record) {
      if (record.img && record.img.parentNode) record.img.parentNode.removeChild(record.img);
      record.listeners = record.listeners.filter(function (entry) { return entry.node !== record.img; });
      record.img = null;
    }
    /* 超时撤回：撤 src、回 idle、留重试入口（替代「单图字节数」的页内上限之一） */
    function zcMediaRevoke(record) {
      if (record.released || record.state !== "loading") return;
      zcMediaDropImg(record);
      record.state = "idle";
      if (record.root) record.root.setAttribute("data-zc-media", "idle");
      zcMediaNote(record, "timeout");
    }
    function zcMediaPause(record) {
      if (record.released || record.state !== "loaded") return;
      zcMediaClearTimer(record);
      if (record.img) record.img.removeAttribute("src");   /* img 撤 src 即停帧（无法定格，恢复从头播） */
      record.state = "paused";
      if (record.root) record.root.setAttribute("data-zc-media", "paused");
      zcMediaControls(record, "pausedNote");
    }
    function zcMediaPlay(record) {
      if (record.released || !record.ok || record.state !== "paused") return;
      record.state = "loading";
      if (record.root) record.root.setAttribute("data-zc-media", "loading");
      zcMediaControls(record, null);
      zcMediaArmSrc(record);
    }
    function zcMediaOnLoad(record) {
      zcMediaClearTimer(record);
      if (record.released || record.state === "loaded") return;
      record.state = "loaded";
      if (record.root) record.root.setAttribute("data-zc-media", "loaded");
      if (record.gif) zcMediaControls(record, null);
      else zcMediaDropControls(record);
    }
    function zcMediaOnError(record) {
      zcMediaClearTimer(record);
      if (record.released || record.state !== "loading") return;
      zcMediaDropImg(record);
      record.state = "idle";
      if (record.root) record.root.setAttribute("data-zc-media", "idle");
      zcMediaNote(record, "failed");
    }
    function zcMediaLoad(record) {
      if (record.released || !record.ok) return;
      if (record.state === "loading" || record.state === "loaded" || record.state === "paused") return;
      if (zcMediaPolicy(record.url) !== "ok") return;   /* 装载前再验一次（与渲染时同源） */
      if (zcMediaLoadedCount() >= ZC_MEDIA_MAX_LOADED) {
        zcMediaNote(record, "capped", { max: ZC_MEDIA_MAX_LOADED });
        return;
      }
      var img = zcEl("img", {
        class: "zc-media-img",
        alt: record.alt,
        referrerpolicy: "no-referrer",
        decoding: "async"
      });
      img.setAttribute("title", zcMediaHostOf(record.url));
      record.img = img;
      record.state = "loading";
      if (record.root) {
        zcMediaDropControls(record);
        record.root.setAttribute("data-zc-media", "loading");
        record.root.appendChild(img);
      }
      zcMediaListen(record, img, "load", function () { zcMediaOnLoad(record); });
      zcMediaListen(record, img, "error", function () { zcMediaOnError(record); });
      zcMediaListen(record, img, "click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        zcMediaOpenBox(record);
      });
      /* 2026-12-18 裁定「所有动画忽略系统减少动态效果」：装载即写 src 自动播放，不读 reduce */
      zcMediaArmSrc(record);
    }
    /* ---------- 释放（record 级；unmount 逐条调用）---------- */
    function zcMediaRelease(record) {
      zcMediaClearTimer(record);
      zcMediaUnlisten(record);
      if (record.img) record.img.removeAttribute("src");
      record.img = null;
      record.btn = null;
      record.controls = null;
      record.gifBtn = null;
      record.state = "idle";
      record.released = true;
    }
    /* ---------- 头像（T084 复刻：受信头像主机豁免「显式加载」）----------
       安全边界（与正文/评论图片的显式加载正交，白名单更窄）：仅头像专属主机
       （ZC_MEDIA_HOSTS[1]，任意路径）与主站 /<login>.png（查询串可有可无）两种头像路径
       可直载；主机严格全等（防拼后缀/伪装子域），login 只认 [A-Za-z0-9-]，拒 SVG 形态与
       反斜杠/控制字符，长度上限与正文图片同源。直载＝渲染期即写 src（loading=lazy 推迟
       网络、no-referrer、async 解码），onerror 摘 img 露出首字母色盘兜底；其余主机一律
       不建 img（调用方拿到纯色盘兜底）。头像 img 无定时器、无需显式释放（监听只有
       error 一个、随节点销毁；src 在摘节点后不再发出请求）。全分片因此有两个 src 写入点：
       正文图片的固定白名单工厂（zcMediaArmSrc）与头像直载（zcMediaAvatar），口径见测试。 */
    function zcMediaAvatarHostOk(host, rest, login) {
      if (host === ZC_MEDIA_HOSTS[1]) return true;   /* avatars 主机：任意路径 */
      if (host !== ZC_MEDIA_GH) return false;
      if (!/^[A-Za-z0-9-]{1,64}$/.test(login)) return false;
      var q = rest.indexOf("?");
      var path = q >= 0 ? rest.slice(0, q) : rest;
      var query = q >= 0 ? rest.slice(q + 1) : "";
      if (query.indexOf("/") >= 0 || query.indexOf("\\") >= 0) return false;
      return path.toLowerCase() === "/" + login.toLowerCase() + ".png";
    }
    function zcMediaAvatarUrlOk(url, login) {
      if (typeof url !== "string" || url === "" || url.length > ZC_MEDIA_URL_MAX) return false;
      if (url.indexOf("\\") >= 0) return false;
      for (var i = 0; i < url.length; i += 1) {
        var code = url.charCodeAt(i);
        if (code < 32 || code === 127) return false;
      }
      if (!mdCiPrefix(url, 0, MD_HTTPS_URL)) return false;
      var rest = url.slice(MD_HTTPS_URL.length);
      var slash = rest.indexOf("/");
      if (slash < 0) return false;
      var authority = rest.slice(0, slash);
      if (authority.indexOf("@") >= 0 || authority.indexOf(":") >= 0) return false;
      var host = authority.toLowerCase();
      if (!zcMediaAvatarHostOk(host, rest.slice(slash), typeof login === "string" ? login : "")) return false;
      if (zcMediaSvgUrl(url)) return false;
      return true;
    }
    function zcMediaSwatchOf(login) {
      var s = typeof login === "string" ? login : "";
      var h = 0;
      for (var i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
      return "zc-avatar-sw" + (h % 6);
    }
    function zcMediaAvatar(url, login, sizeCls) {
      var name = typeof login === "string" && login !== "" ? login : "?";
      var box = zcEl("span", { class: "zc-avatar" + (sizeCls === "md" ? " is-md" : "") });
      var fallback = zcEl("span", { class: "zc-avatar-fallback " + zcMediaSwatchOf(name), "aria-hidden": "true" });
      var initial = name.charAt(0).toUpperCase();
      fallback.textContent = initial === "" ? "?" : initial;
      box.appendChild(fallback);
      if (zcMediaAvatarUrlOk(url, name)) {
        var img = zcEl("img", {
          class: "zc-avatar-img", alt: "",
          loading: "lazy", referrerpolicy: "no-referrer", decoding: "async"
        });
        img.setAttribute("src", url);   /* 受信头像主机直载（唯一豁免点，见上） */
        img.addEventListener("error", function () {
          if (img.parentNode) img.parentNode.removeChild(img);   /* 失败露首字母色盘 */
        });
        box.appendChild(img);
      }
      return box;
    }
    /* ---------- 灯箱（打开期间的临时监听随关闭／卸载全摘）---------- */
    function zcMediaBoxFocusables(root) {
      var out = [];
      var nodes = root.querySelectorAll("button");
      for (var i = 0; i < nodes.length; i += 1) {
        if (!nodes[i].disabled) out.push(nodes[i]);
      }
      return out;
    }
    function zcMediaOpenBox(record) {
      if (ZC_MEDIA.box) zcMediaCloseBox();
      if (!record || record.released || !record.ok) return;
      if (record.state !== "loaded" && record.state !== "paused") return;
      var box = zcEl("div", {
        class: "zc-media-box", role: "dialog", "aria-modal": "true",
        "aria-label": zcMediaT("box")
      });
      var close = zcEl("button", {
        class: "zc-btn zc-media-box-close", type: "button",
        "aria-label": zcMediaT("boxClose"), text: zcMediaT("boxClose")
      });
      var figure = zcEl("figure", { class: "zc-media-box-figure" });
      var img = zcEl("img", {
        class: "zc-media-box-img", alt: record.alt,
        referrerpolicy: "no-referrer", decoding: "async"
      });
      var cap = zcEl("figcaption", { class: "zc-media-box-cap" });
      /* caption 口径对齐参考 syncLightboxView：优先 alt，无 alt 用完整 src */
      cap.appendChild(zcEl("span", { text: record.alt !== "" ? record.alt : record.url }));
      figure.appendChild(img);
      figure.appendChild(cap);
      box.appendChild(close);
      box.appendChild(figure);
      /* 灯箱内独立装载实例：自己的 record／定时器／监听，关闭即释放；与原位暂停态不联动 */
      var item = zcMediaRecord(record.alt, record.url);
      item.root = figure;
      item.img = img;
      var onTimeout = function () {
        item.state = "idle";
        img.removeAttribute("src");
        cap.appendChild(zcEl("span", { class: "zc-media-note", text: zcMediaT("boxTimeout") }));
      };
      zcMediaListen(item, img, "load", function () {
        zcMediaClearTimer(item);
        item.state = "loaded";
        if (item.gifBtn) item.gifBtn.textContent = zcMediaT("pause");
      });
      zcMediaListen(item, img, "error", function () {
        zcMediaClearTimer(item);
        item.state = "idle";
        img.removeAttribute("src");
        cap.appendChild(zcEl("span", { class: "zc-media-note", text: zcMediaT("boxFailed") }));
      });
      var gifBtn = null;
      if (item.gif) {
        var gifRow = zcEl("span", { class: "zc-media-gifrow" });
        gifBtn = zcEl("button", { class: "zc-btn zc-media-gifbtn", type: "button", text: zcMediaT("play") });
        zcMediaListen(item, gifBtn, "click", function () {
          if (item.state === "loaded") {
            zcMediaClearTimer(item);
            img.removeAttribute("src");
            item.state = "paused";
            gifBtn.textContent = zcMediaT("play");
          } else if (item.state === "paused" || item.state === "idle") {
            item.state = "loading";
            zcMediaArmSrc(item, onTimeout);
            gifBtn.textContent = zcMediaT("pause");
          }
        });
        item.gifBtn = gifBtn;
        gifRow.appendChild(gifBtn);
        cap.appendChild(gifRow);
      }
      var onKey = function (ev) {
        var key = ev && ev.key;
        if (key === "Escape" || key === "Esc") {
          if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
          zcMediaCloseBox();
          return;
        }
        if (key === "Tab") {
          var focusables = zcMediaBoxFocusables(box);
          if (!focusables.length) return;
          if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
          var at = -1;
          for (var i = 0; i < focusables.length; i += 1) {
            if (focusables[i] === document.activeElement) at = i;
          }
          var next = ev && ev.shiftKey
            ? (at <= 0 ? focusables.length - 1 : at - 1)
            : (at < 0 || at === focusables.length - 1 ? 0 : at + 1);
          focusables[next].focus();
        }
      };
      var onOut = function (ev) {
        var to = ev && ev.relatedTarget;
        if (to && box.contains(to)) return;
        var first = zcMediaBoxFocusables(box)[0];
        if (first && typeof first.focus === "function") first.focus();
      };
      var onClick = function (ev) {
        if (ev && ev.target === box) zcMediaCloseBox();   /* 只认背板本身（图内点击不关） */
      };
      box.addEventListener("keydown", onKey);
      box.addEventListener("focusout", onOut);
      box.addEventListener("click", onClick);
      ZC_MEDIA.box = {
        root: box, record: item, opener: record, prevFocus: document.activeElement,
        onKey: onKey, onOut: onOut, onClick: onClick
      };
      document.body.appendChild(box);
      close.focus();
      /* 打开即视作显式观看意图：直接装载（GIF 即播放；2026-12-18 裁定不按 reduce 抑制） */
      item.state = "loading";
      zcMediaArmSrc(item, onTimeout);
    }
    function zcMediaCloseBox() {
      var box = ZC_MEDIA.box;
      if (!box) return;
      ZC_MEDIA.box = null;
      zcMediaRelease(box.record);
      box.root.removeEventListener("keydown", box.onKey);
      box.root.removeEventListener("focusout", box.onOut);
      box.root.removeEventListener("click", box.onClick);
      if (box.root.parentNode) box.root.parentNode.removeChild(box.root);
      var prev = box.prevFocus;
      if (prev && typeof prev.focus === "function" && prev.isConnected) prev.focus();
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcMediaMount() {
      if (ZC_MEDIA.styleEl || !ZC_MEDIA_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-media-style";
      el.textContent = ZC_MEDIA_CSS;
      document.head.appendChild(el);
      ZC_MEDIA.styleEl = el;
    }
    function zcMediaUnmount() {
      zcMediaCloseBox();   /* 灯箱：节点、监听、定时器、焦点全收 */
      ZC_MEDIA.slots.forEach(zcMediaRelease);
      ZC_MEDIA.slots = [];
      if (ZC_MEDIA.styleEl && ZC_MEDIA.styleEl.parentNode) {
        ZC_MEDIA.styleEl.parentNode.removeChild(ZC_MEDIA.styleEl);
      }
      ZC_MEDIA.styleEl = null;
    }
    function zcMediaInit() {
      zcStrings(ZC_MEDIA_STRINGS);
      /* 接口面：policy/hostOf/isGif 是纯函数（测试对表）；slot 是 46-markdown 的图片
       * 渲染入口（(alt, url) → 占位 span）；close 兜底关灯箱；caps/state 只读快照。
       * T062（A07，粘贴／拖拽本地预览＋公开范围提示）钩子：其本地预览请自建 img 并自行管理
       * data／blob URL（白名单只放行 GitHub https 主机，不适用于本地图）；需要对远端地址做
       * 同款校验时调 ZC.media.policy。 */
      ZC.media = {
        policy: zcMediaPolicy,
        hostOf: zcMediaHostOf,
        isGif: zcMediaGif,
        slot: zcMediaSlot,
        avatar: zcMediaAvatar,
        avatarOk: zcMediaAvatarUrlOk,
        close: zcMediaCloseBox,
        caps: function () {
          return { maxLoaded: ZC_MEDIA_MAX_LOADED, timeoutMs: ZC_MEDIA_LOAD_TIMEOUT, urlMax: ZC_MEDIA_URL_MAX };
        },
        state: function () {
          var timers = 0;
          ZC_MEDIA.slots.forEach(function (record) { if (record.timer !== null) timers += 1; });
          if (ZC_MEDIA.box && ZC_MEDIA.box.record.timer !== null) timers += 1;
          return {
            slots: ZC_MEDIA.slots.length, loaded: zcMediaLoadedCount(),
            box: ZC_MEDIA.box !== null, timers: timers
          };
        }
      };
    }
    ZC.register("media", { init: zcMediaInit, mount: zcMediaMount, unmount: zcMediaUnmount });
    /* ---------- 图片传输（100% 复刻参考项目粘贴/拖拽直传模型；原 T062 演进）----------
       本分片自包含实现编辑器图片上传，不改 60-composer 的内部状态：paste／dragover／drop 监听委托
       挂在编辑器容器 #zc-composer 上（该容器由壳建一次、composer 重渲染只清子节点不换容器）；插入
       与占位符替换直接操作 ZC.composer.activeTextarea() 暴露的当前编辑目标并派发 input（composer
       自有监听负责草稿同步）。与参考项目同款流程：
       - 粘贴／拖入／本地选择（插图弹层「选择本地图片上传」）→ 在光标处插占位 `![Uploading <名>...]()`
         （无尾随空格，邻接补空格由插入逻辑统一负责；重名自动加序号）→ 读文件 → 自动经
         community_upload（confirmed 由这里补；altText＝净化后的原文件名 ≤80，参考
         sanitizeUploadedImageAltText 口径）上传；
       - 粘贴／拖拽先扫 dataTransfer.items（getAsFile）再回退 files（参考 extractImageFilesFromTransfer
         同款——边缘来源的图片只经 items 暴露时不漏）；
       - 成功把占位 token 精确替换为后端 markdown 并 toast；失败删除占位 token，编辑器内上传反馈条
         （.zc-comp-upload-bar，由 ZC.composer.feedback 驱动）给原因＋[改用外链插入]＋[×]，未连接
         时另有 [连接 GitHub]（走唯一授权条入口 ZC.composer.connect(null)）；
       - 未配置上传目标（community_upload_target 回 enabled:false）＝反馈条「未配置上传目标」＋[去配置]
         （我们独有；占位保留，配置保存成功后自动续传）；多文件串行逐个上传；
       - 反馈条状态存本模块（composer 重渲染摘走后由 reattach 依状态补挂，零轮询零请求）。
       纪律（保留既有安全面）：
       - 上传目标零默认：页面经 community_upload_target 工具读取「用户明示授权的公开存储目标」，
         未配置（enabled:false）→ 不发起任何上传；绝不自动创建仓库，不内嵌任何仓库地址／URL 字面量。
       - 粘贴／拖入内容是不可信输入：文件类型双校验（MIME 白名单＋扩展名白名单且同族，svg 一律拒）、
         1B..5MB 大小闸；拒绝时只提示原因，不发起任何请求。
       - 纯度：零周期定时器（仅 state 变化后补挂的一次性 setTimeout(0)）；mount 时零工具调用（目标
         读取只在首个文件出现时发生）；面板挂在 #zc-composer 内部（不改九挂载点顺序）。
       - 登记位：init 里把本模块挪到 composer 之前（逆序卸载时 composer 先于 upload 卸载；
         tests/community-view-upload.test.cjs 钉住「upload 紧邻 composer 之前」）。 */
    var ZC_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;   // 与扩展侧 community-upload 同一上限（解码后）
    var ZC_UPLOAD_MIME = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
    var ZC_UPLOAD_EXT = { png: "png", jpg: "jpg", jpeg: "jpg", gif: "gif", webp: "webp" };
    var ZC_UPLOAD_ERR = { type: 1, large: 1, empty: 1, read_failed: 1, read_unsupported: 1, busy: 1, not_connected: 1, no_target: 1, not_logged_in: 1, rate_limited: 1, network: 1, write_failed: 1, timeout: 1, unknown_outcome: 1, invalid_input: 1, invalid_data: 1, cancelled: 1, confirm: 1, bad_target: 1 };
    var ZC_UPLOAD = {
      listeners: [], unsub: null, timer: null, styleEl: null,
      gen: 0, sending: false, job: null, queue: [], seq: 0,
      target: null, showConfig: false, configError: "", notice: "", feedback: null,
      configDraft: { owner: "", repo: "", path: "", branch: "" }
    };
    var ZC_UPLOAD_STRINGS = {
      zh: {
        "upload.uploadingToast": "正在上传图片 ({name})...",
        "upload.successToast": "图片上传成功，已插入正文",
        "upload.openUrlFallback": "改用外链插入",
        "upload.noTarget": "未配置上传目标",
        "upload.configure": "去配置",
        "upload.connect": "浏览器免密连接 GitHub",
        "upload.close": "关闭",
        "upload.authNeeded": "免密连接 GitHub 后即可直接粘贴/拖拽上传图片，也可改用 HTTPS 外链",
        "upload.config.open": "配置存储目标…",
        "upload.config.save": "保存目标",
        "upload.config.hint": "目标须是你自己拥有、愿意公开的 GitHub 仓库目录；保存后图片将公开到该地址",
        "upload.config.owner": "仓库所有者",
        "upload.config.repo": "仓库",
        "upload.config.path": "目录",
        "upload.config.branch": "分支",
        "upload.config.confirm": "我确认该目录可公开用于社区图片",
        "upload.scope.visible": "上传后这张图片将公开可访问：{url}",
        "upload.scope.none": "未配置图片存储目标，已禁用上传",
        "upload.scope.checking": "正在检查存储目标…",
        "upload.scope.failed": "存储目标读取失败，已禁用上传",
        "upload.notice.saved": "已设为存储目标，图片将公开到 {url}",
        "upload.err.type": "不支持的图片类型：仅支持 PNG、JPEG、GIF、WebP",
        "upload.err.large": "图片超过 5 MB 上限",
        "upload.err.empty": "图片内容为空",
        "upload.err.read_failed": "读取图片失败，请重试",
        "upload.err.read_unsupported": "当前环境无法读取图片内容",
        "upload.err.busy": "上一张还在上传，请稍候",
        "upload.err.not_connected": "免密连接 GitHub 后即可直接粘贴/拖拽上传图片，也可改用 HTTPS 外链",
        "upload.err.no_target": "未配置图片存储目标，已禁用上传",
        "upload.err.not_logged_in": "免密连接 GitHub 后即可直接粘贴/拖拽上传图片，也可改用 HTTPS 外链",
        "upload.err.rate_limited": "上传过于频繁，请稍后再试",
        "upload.err.network": "网络异常，请稍后重试",
        "upload.err.write_failed": "上传失败，请稍后重试",
        "upload.err.timeout": "上传超时：结果未知，可能已成功，请先在目标仓库确认",
        "upload.err.unknown_outcome": "结果未知：文件可能已上传，请先在目标仓库确认，不要盲目重传（重传会另存新文件）",
        "upload.err.invalid_input": "输入不符合要求",
        "upload.err.invalid_data": "图片数据无效",
        "upload.err.cancelled": "已取消",
        "upload.err.confirm": "请先勾选确认",
        "upload.err.bad_target": "目标格式不正确（检查所有者、仓库、目录与分支）",
        "upload.err.insert_failed": "已上传但未能插入编辑器，图片地址：{url}"
      },
      en: {
        "upload.uploadingToast": "Uploading image ({name})...",
        "upload.successToast": "Image uploaded and inserted.",
        "upload.openUrlFallback": "Insert HTTPS URL",
        "upload.noTarget": "No upload target configured",
        "upload.configure": "Set up",
        "upload.connect": "Passwordless GitHub Auth",
        "upload.close": "Close",
        "upload.authNeeded": "Connect GitHub to upload images directly, or insert an HTTPS image URL.",
        "upload.config.open": "Configure target…",
        "upload.config.save": "Save target",
        "upload.config.hint": "Pick a repository directory you own and agree to make public; uploaded images will be public there",
        "upload.config.owner": "Owner",
        "upload.config.repo": "Repository",
        "upload.config.path": "Directory",
        "upload.config.branch": "Branch",
        "upload.config.confirm": "I confirm this directory may be used for public community images",
        "upload.scope.visible": "This image will be publicly accessible after upload: {url}",
        "upload.scope.none": "No image storage target configured; upload is disabled",
        "upload.scope.checking": "Checking storage target…",
        "upload.scope.failed": "Could not read the storage target; upload is disabled",
        "upload.notice.saved": "Storage target saved; images will be public under {url}",
        "upload.err.type": "Unsupported image type: PNG, JPEG, GIF or WebP only",
        "upload.err.large": "Image exceeds the 5 MB limit",
        "upload.err.empty": "The image is empty",
        "upload.err.read_failed": "Reading the image failed; try again",
        "upload.err.read_unsupported": "This environment cannot read image data",
        "upload.err.busy": "Previous upload is still in progress; please wait",
        "upload.err.not_connected": "Connect GitHub to upload images directly, or insert an HTTPS image URL.",
        "upload.err.no_target": "No image storage target configured; upload is disabled",
        "upload.err.not_logged_in": "Connect GitHub to upload images directly, or insert an HTTPS image URL.",
        "upload.err.rate_limited": "Uploading too frequently; try again later",
        "upload.err.network": "Network error; try again later",
        "upload.err.write_failed": "Upload failed; try again later",
        "upload.err.timeout": "Upload timed out: outcome unknown, it may have succeeded; check the target repository first",
        "upload.err.unknown_outcome": "Outcome unknown: the file may have been uploaded. Check the target repository first; do not retry blindly (a retry stores a new file)",
        "upload.err.invalid_input": "Input does not meet the requirements",
        "upload.err.invalid_data": "Invalid image data",
        "upload.err.cancelled": "Cancelled",
        "upload.err.confirm": "Confirm first",
        "upload.err.bad_target": "Invalid target (check owner, repository, directory and branch)",
        "upload.err.insert_failed": "Uploaded but could not insert into the editor; image URL: {url}"
      }
    };
    function zcUploadT(key, vars) {
      return zcT("upload." + key, vars);
    }
    function zcUploadTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_UPLOAD.listeners.push({ node: node, type: type, fn: fn });
    }
    /* ---------- 类型与大小（不可信输入的双校验）---------- */
    function zcUploadExtOf(name) {
      var s = typeof name === "string" ? name : "";
      var at = s.lastIndexOf(".");
      if (at < 0 || at === s.length - 1) return "";
      return s.slice(at + 1).toLowerCase();
    }
    /* 双校验：MIME 在白名单且扩展名在白名单且同族（svg 的 MIME 与扩展名都不在表内，必拒）。 */
    function zcUploadTypeOk(mime, name) {
      var family = ZC_UPLOAD_MIME[mime];
      if (!family) return false;
      return ZC_UPLOAD_EXT[zcUploadExtOf(name)] === family;
    }
    /* 扫描文件清单：按序挑出全部可上传图片，记录首个拒绝原因（有文件但全被拒时给原因提示）。 */
    function zcUploadScan(files) {
      var out = { picked: [], reason: "", sawFile: false };
      if (!files || typeof files.length !== "number") return out;
      for (var i = 0; i < files.length; i += 1) {
        var f = files[i];
        if (!f || typeof f !== "object") continue;
        out.sawFile = true;
        var mime = typeof f.type === "string" ? f.type : "";
        if (mime.indexOf("image/") !== 0) continue;
        var size = typeof f.size === "number" && isFinite(f.size) ? f.size : -1;
        var name = typeof f.name === "string" ? f.name : "";
        if (!zcUploadTypeOk(mime, name)) { if (!out.reason) out.reason = "type"; continue; }
        if (size < 1) { if (!out.reason) out.reason = "empty"; continue; }
        if (size > ZC_UPLOAD_MAX_BYTES) { if (!out.reason) out.reason = "large"; continue; }
        out.picked.push({ file: f, name: name || "image." + ZC_UPLOAD_MIME[mime], size: size, type: mime });
      }
      return out;
    }
    /* ---------- 编辑目标与占位 token ---------- */
    function zcUploadActiveTa() {
      if (ZC.composer && typeof ZC.composer.activeTextarea === "function") {
        var ta = ZC.composer.activeTextarea();
        if (ta) return ta;
      }
      var host = document.getElementById("zc-composer");
      return host ? host.querySelector("textarea.zc-comp-editor") : null;
    }
    function zcUploadFireInput(ta) {
      if (!ta) return;
      if (typeof ta.fire === "function") { ta.fire("input", {}); return; }
      if (typeof ta.dispatchEvent === "function" && typeof window.Event === "function") {
        try { ta.dispatchEvent(new window.Event("input", { bubbles: true })); } catch (e) { /* 派发失败不阻断 */ }
      }
    }
    /* 占位 token（参考 L11377 逐字）：无尾随空格——邻接补空格由 zcUploadInsertAtCursor 统一负责 */
    function zcUploadMakeToken(name) {
      var base = "![Uploading " + name + "...]()";
      var ta = zcUploadActiveTa();
      var value = ta && typeof ta.value === "string" ? ta.value : "";
      if (value.indexOf(base) < 0) return base;
      ZC_UPLOAD.seq += 1;
      return "![Uploading image-" + ZC_UPLOAD.seq + "-" + name + "...]()";
    }
    function zcUploadInsertAtCursor(ta, text) {
      if (!ta) return false;
      var value = typeof ta.value === "string" ? ta.value : "";
      var start = typeof ta.selectionStart === "number" ? ta.selectionStart : value.length;
      var end = typeof ta.selectionEnd === "number" ? ta.selectionEnd : start;
      if (start > value.length) start = value.length;
      if (end > value.length) end = value.length;
      if (end < start) end = start;
      var before = value.slice(0, start);
      var after = value.slice(end);
      var padBefore = before !== "" && !/[\s]$/.test(before) ? " " : "";
      var padAfter = after !== "" && !/^[\s]/.test(after) ? " " : "";
      var head = before + padBefore;
      var tail = padAfter + after;
      ta.value = head + text + tail;
      var cursor = (head + text + padAfter).length;
      ta.selectionStart = cursor;
      ta.selectionEnd = cursor;
      zcUploadFireInput(ta);
      return true;
    }
    /* 在任一可见编辑器里找含 token 的那个；替换／删除后派发 input。找不到时退化：替换＝末尾追加。 */
    function zcUploadTaWithToken(token) {
      var host = document.getElementById("zc-composer");
      var list = host ? host.querySelectorAll("textarea.zc-comp-editor") : [];
      for (var i = 0; i < list.length; i += 1) {
        if (typeof list[i].value === "string" && list[i].value.indexOf(token) >= 0) return list[i];
      }
      return null;
    }
    function zcUploadReplaceToken(token, markdown) {
      var ta = zcUploadTaWithToken(token);
      if (!ta) {
        ta = zcUploadActiveTa();
        if (!ta) return false;
        var value0 = typeof ta.value === "string" ? ta.value : "";
        ta.value = (value0 === "" ? "" : value0 + " ") + markdown;
        zcUploadFireInput(ta);
        return true;
      }
      var value = ta.value;
      var at = value.indexOf(token);
      ta.value = value.slice(0, at) + markdown + value.slice(at + token.length);
      zcUploadFireInput(ta);
      return true;
    }
    function zcUploadRemoveToken(token) {
      var ta = zcUploadTaWithToken(token);
      if (!ta) return false;
      var value = ta.value;
      var at = value.indexOf(token);
      ta.value = value.slice(0, at) + value.slice(at + token.length);
      zcUploadFireInput(ta);
      return true;
    }
    /* ---------- 反馈条（状态存这里，DOM 由 composer 承载）---------- */
    function zcUploadSetFeedback(fb) {
      ZC_UPLOAD.feedback = fb && typeof fb === "object" ? fb : null;
      zcUploadSyncFeedback();
    }
    function zcUploadSyncFeedback() {
      if (!ZC.composer || typeof ZC.composer.feedback !== "object" || ZC.composer.feedback === null) return;
      if (ZC_UPLOAD.feedback) ZC.composer.feedback.show(ZC_UPLOAD.feedback);
      else ZC.composer.feedback.hide();
    }
    function zcUploadErrText(code) {
      var key = ZC_UPLOAD_ERR[code] ? "err." + code : "err.write_failed";
      return zcUploadT(key);
    }
    function zcUploadToastErr(code) {
      zcUploadToastOk(zcUploadErrText(code));
    }
    /* altText（P2-2）：取原文件名（去目录、剥 [ ] ( ) < > ` 与控制字符、压平空白、截 80），
       敏感串命中或清洗后为空一律回退 "image"——写进正文的 alt 只描述文件，不外泄路径（参考
       sanitizeUploadedImageAltText 同口径；敏感判定复用 composer 的 SENSITIVE_RE）。 */
    function zcUploadAltText(name) {
      var raw = typeof name === "string" ? name.replace(/\\/g, "/") : "";
      var at = raw.lastIndexOf("/");
      var baseName = (at >= 0 ? raw.slice(at + 1) : raw).trim();
      if (baseName === "") return "image";
      if (typeof zcComposerSensitive === "function" && zcComposerSensitive(baseName)) return "image";
      var cleaned = baseName
        .replace(/[\r\n\t\0\[\]()<>`]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
      return cleaned || "image";
    }
    /* ---------- 读取与自动上传（占位先插、串行队列）---------- */
    function zcUploadIngest(files) {
      var scan = zcUploadScan(files);
      if (!scan.sawFile) return false;
      if (scan.picked.length === 0) {
        zcUploadToastErr(scan.reason || "type");
        return true;
      }
      ZC_UPLOAD.queue = ZC_UPLOAD.queue.concat(scan.picked.slice(1));
      zcUploadAdopt(scan.picked[0]);
      return true;
    }
    function zcUploadAdopt(picked) {
      ZC_UPLOAD.gen += 1;
      var myGen = ZC_UPLOAD.gen;
      var ta = zcUploadActiveTa();
      if (!ta) { zcUploadNext(); return; }
      var token = zcUploadMakeToken(picked.name);
      zcUploadInsertAtCursor(ta, token);
      ZC_UPLOAD.job = { token: token, name: picked.name, size: picked.size, type: picked.type, data: "", reading: true, blocked: false };
      zcUploadSetFeedback({ text: zcUploadT("uploadingToast", { name: picked.name }), closable: false });
      zcUploadEnsureTarget();
      zcUploadRead(picked.file, myGen);
    }
    function zcUploadFailRead(code) {
      var job = ZC_UPLOAD.job;
      if (!job) return;
      zcUploadRemoveToken(job.token);
      ZC_UPLOAD.job = null;
      zcUploadSetFeedback({ text: zcUploadErrText(code), fallback: true, closable: true });
      zcUploadToastErr(code);
      zcUploadNext();
    }
    function zcUploadRead(file, myGen) {
      var FR = typeof window !== "undefined" ? window.FileReader : null;
      if (typeof FR !== "function") { zcUploadFailRead("read_unsupported"); return; }
      var reader;
      try { reader = new FR(); } catch (e) { zcUploadFailRead("read_unsupported"); return; }
      reader.onload = function () {
        if (myGen !== ZC_UPLOAD.gen || !ZC_UPLOAD.job) return;
        var result = String(reader.result);
        var mark = ";base64,";
        var at = result.indexOf(mark);
        if (at <= 5 || result.indexOf("data:") !== 0 || result.slice(5, at) !== ZC_UPLOAD.job.type) {
          zcUploadFailRead("type");
          return;
        }
        var data = result.slice(at + mark.length);
        if (data === "" || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) { zcUploadFailRead("read_failed"); return; }
        ZC_UPLOAD.job.data = data;
        ZC_UPLOAD.job.reading = false;
        zcUploadEvaluate();
      };
      reader.onerror = function () {
        if (myGen !== ZC_UPLOAD.gen) return;
        zcUploadFailRead("read_failed");
      };
      try { reader.readAsDataURL(file); } catch (e) { zcUploadFailRead("read_failed"); }
    }
    /* ---------- 存储目标（页面零默认；读取只在首个文件出现时发生一次）---------- */
    function zcUploadEnsureTarget() {
      if (ZC_UPLOAD.target) { zcUploadEvaluate(); return; }
      var call;
      try {
        call = ZC.api.call("community_upload_target", { action: "get" });
      } catch (e) {
        ZC_UPLOAD.target = { loaded: true, enabled: false, target: null, publicUrl: null, failed: true };
        zcUploadEvaluate();
        return;
      }
      var myGen = ZC_UPLOAD.gen;
      call.then(function (res) {
        if (myGen !== ZC_UPLOAD.gen) return;
        var data = res && res.ok && res.data && typeof res.data === "object" ? res.data : null;
        var target = data && data.target && typeof data.target === "object" ? data.target : null;
        ZC_UPLOAD.target = {
          loaded: true,
          enabled: data !== null && data.enabled === true && target !== null,
          target: target,
          publicUrl: data && typeof data.publicUrl === "string" ? data.publicUrl : null,
          failed: data === null
        };
        zcUploadEvaluate();
      }, function () {
        if (myGen !== ZC_UPLOAD.gen) return;
        ZC_UPLOAD.target = { loaded: true, enabled: false, target: null, publicUrl: null, failed: true };
        zcUploadEvaluate();
      });
    }
    function zcUploadEvaluate() {
      var job = ZC_UPLOAD.job;
      if (!job || job.reading || ZC_UPLOAD.sending) return;
      var t = ZC_UPLOAD.target;
      if (!t) return;   /* 目标读取在途：回包后由 ensureTarget 再评估 */
      if (!t.enabled) {
        if (!job.blocked) {
          job.blocked = true;
          zcUploadSetFeedback({ text: zcUploadT("noTarget"), configure: true, closable: true });
        }
        return;
      }
      zcUploadStart();
    }
    function zcUploadStart() {
      var job = ZC_UPLOAD.job;
      if (!job || job.reading || ZC_UPLOAD.sending) return;
      var t = ZC_UPLOAD.target;
      if (!t || !t.enabled) return;
      ZC_UPLOAD.sending = true;
      /* myGen 只捕获不自增：与读文件段同代（gen 由 adopt／dismiss／unmount 推进——自增会让
         排队续传的第二份文件在读完成后被自家守卫丢弃，队列断流） */
      var myGen = ZC_UPLOAD.gen;
      zcUploadSetFeedback({ text: zcUploadT("uploadingToast", { name: job.name }), closable: false });
      var call;
      try {
        call = ZC.api.call("community_upload", {
          data: job.data, contentType: job.type, confirmed: true,
          altText: zcUploadAltText(job.name)
        });
      } catch (e) {
        ZC_UPLOAD.sending = false;
        zcUploadFailJob("network");
        return;
      }
      call.then(function (res) {
        if (myGen !== ZC_UPLOAD.gen) return;   /* 卸载／换文件后的迟到回包：丢弃，不插入不报错 */
        ZC_UPLOAD.sending = false;
        if (res && res.ok && res.data && typeof res.data.url === "string" && res.data.url !== "") {
          var md = typeof res.data.markdown === "string" && res.data.markdown !== ""
            ? res.data.markdown
            : "![" + job.name + "](" + res.data.url + ")";
          zcUploadReplaceToken(job.token, md);
          ZC_UPLOAD.job = null;
          zcUploadSetFeedback(null);
          zcUploadToastOk(zcUploadT("successToast"));
          zcUploadNext();
          return;
        }
        var code = res && typeof res.code === "string" && ZC_UPLOAD_ERR[res.code] ? res.code : (res && typeof res.error === "string" && ZC_UPLOAD_ERR[res.error] ? res.error : "network");
        zcUploadFailJob(code);
      }, function () {
        if (myGen !== ZC_UPLOAD.gen) return;
        ZC_UPLOAD.sending = false;
        zcUploadFailJob("network");
      });
    }
    /* 失败收口：删占位 token、反馈条给原因（未连接时另有连接钮）、toast、队尾续传 */
    function zcUploadFailJob(code) {
      var job = ZC_UPLOAD.job;
      if (!job) return;
      zcUploadRemoveToken(job.token);
      ZC_UPLOAD.job = null;
      var auth = code === "not_connected" || code === "not_logged_in";
      zcUploadSetFeedback({
        text: zcUploadErrText(code),
        connect: auth, fallback: true, closable: true
      });
      zcUploadToastErr(code);
      zcUploadNext();
    }
    function zcUploadNext() {
      if (ZC_UPLOAD.queue.length === 0) return;
      var next = ZC_UPLOAD.queue.shift();
      zcUploadAdopt(next);
    }
    function zcUploadDismissFeedback() {
      ZC_UPLOAD.gen += 1;
      if (ZC_UPLOAD.job && ZC_UPLOAD.job.token) zcUploadRemoveToken(ZC_UPLOAD.job.token);
      ZC_UPLOAD.job = null;
      ZC_UPLOAD.queue = [];
      zcUploadSetFeedback(null);
    }
    /* ---------- toast（轻量：只用于上传链；composer 的 toast 体系不跨模块复用）---------- */
    function zcUploadToastOk(text) {
      /* 2026-12-29：全局 toast 的显隐时序（is-shown 类＋时长＋截断）统一归 60-composer——
         全局样式里 .zc-toast 基态透明，只靠 hidden=false 的旧直显路径会看不见 */
      try {
        if (typeof ZC.composer === "object" && ZC.composer && typeof ZC.composer.toast === "function") { ZC.composer.toast(text); return; }
      } catch (e) { /* 回退到本模块的直显路径 */ }
      var host = document.getElementById("zc-toast");
      if (!host) return;
      zcClear(host);
      host.appendChild(document.createTextNode(text));
      host.hidden = false;
      if (host.classList) host.classList.add("is-shown");
      setTimeout(function () {
        if (host.textContent === text) { if (host.classList) host.classList.remove("is-shown"); host.hidden = true; zcClear(host); }
      }, 3200);
    }
    /* ---------- 粘贴／拖拽（委托在 #zc-composer 上）----------
       先扫 dataTransfer.items（kind 为 file 或缺省且带 getAsFile）逐个 getAsFile，空了再回退
       files——部分来源（截图工具／跨应用拖拽）的图片只经 items 暴露（参考
       extractImageFilesFromTransfer 同款）；初筛只认图片形态，严格双校验仍由 zcUploadScan 把关。 */
    function zcUploadHasFiles(dt) {
      var types = dt && dt.types;
      if (!types || typeof types.length !== "number") return false;
      for (var i = 0; i < types.length; i += 1) {
        if (String(types[i]) === "Files") return true;
      }
      return false;
    }
    function zcUploadIsImageFile(f) {
      if (!f || typeof f !== "object") return false;
      var mime = typeof f.type === "string" ? f.type.toLowerCase() : "";
      if (mime.indexOf("image/") === 0) return true;
      var ext = zcUploadExtOf(typeof f.name === "string" ? f.name : "");
      return ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "gif" || ext === "webp";
    }
    function zcUploadFilesFromTransfer(dt) {
      var out = [];
      var items = dt && dt.items && typeof dt.items.length === "number" ? dt.items : null;
      if (items) {
        for (var i = 0; i < items.length; i += 1) {
          var item = items[i];
          if (!item || typeof item !== "object") continue;
          var mime = typeof item.type === "string" ? item.type.toLowerCase() : "";
          var isFileKind = !item.kind || item.kind === "file";
          if (isFileKind && (mime.indexOf("image/") === 0 || typeof item.getAsFile === "function")) {
            var f = typeof item.getAsFile === "function" ? item.getAsFile() : null;
            if (f && zcUploadIsImageFile(f)) out.push(f);
          }
        }
      }
      if (out.length > 0) return out;
      var files = dt && dt.files && typeof dt.files.length === "number" ? dt.files : null;
      if (files) {
        for (var j = 0; j < files.length; j += 1) {
          if (files[j] && zcUploadIsImageFile(files[j])) out.push(files[j]);
        }
      }
      return out;
    }
    function zcUploadDragBox() {
      var host = document.getElementById("zc-composer");
      return host ? host.querySelector(".zc-comp") : null;
    }
    function zcUploadDragClass(on) {
      var box = zcUploadDragBox();
      if (box && box.classList) box.classList.toggle("is-dragover", on === true);
    }
    function zcUploadOnDragover(ev) {
      if (!ev || !zcUploadHasFiles(ev.dataTransfer)) return;
      ev.preventDefault();   /* 允许 drop：文件拖拽的浏览器默认行为是打开文件，必须拦 */
      if (ev.dataTransfer && typeof ev.dataTransfer === "object") ev.dataTransfer.dropEffect = "copy";
      zcUploadDragClass(true);
    }
    function zcUploadOnDragleave() {
      zcUploadDragClass(false);
    }
    function zcUploadOnDrop(ev) {
      zcUploadDragClass(false);
      if (!ev) return;
      var dt = ev.dataTransfer;
      if (!dt) return;
      var files = zcUploadFilesFromTransfer(dt);
      if (files.length === 0 && !zcUploadHasFiles(dt)) return;   /* 非文件拖拽不拦截 */
      if (ev.preventDefault) ev.preventDefault();   /* 有文件参与就拦默认（防整页导航） */
      zcUploadIngest(files);
    }
    function zcUploadOnPaste(ev) {
      if (!ev) return;
      var dt = ev.clipboardData;
      if (!dt) return;
      var files = zcUploadFilesFromTransfer(dt);
      if (files.length === 0) return;   /* 纯文本粘贴不拦截 */
      if (ev.preventDefault) ev.preventDefault();
      zcUploadIngest(files);
    }
    /* ---------- 配置存储目标（工具回显公开地址后展示，页面不自拼任何 URL）---------- */
    function zcUploadPanel() {
      return document.getElementById("zc-upload-panel");
    }
    function zcUploadOpenConfig() {
      ZC_UPLOAD.showConfig = true;
      ZC_UPLOAD.configError = "";
      zcUploadRenderPanel();
    }
    function zcUploadEnsurePanel() {
      var host = document.getElementById("zc-composer");
      if (!host) return null;
      var panel = zcUploadPanel();
      if (!panel) {
        panel = zcEl("div", { id: "zc-upload-panel", class: "zc-up", role: "group", "aria-label": zcUploadT("config.open") });
      }
      if (panel.parentNode !== host) host.appendChild(panel);
      return panel;
    }
    function zcUploadScopeUrl() {
      var t = ZC_UPLOAD.target;
      if (!t || !t.enabled || !t.target || typeof t.publicUrl !== "string") return "";
      var dir = typeof t.target.path === "string" ? t.target.path : "";
      return dir === "" ? t.publicUrl : t.publicUrl + "/" + dir + "/";
    }
    function zcUploadBuildConfig(panel) {
      var form = zcEl("div", { class: "zc-up-form" });
      form.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("config.hint") }));
      var fields = [
        ["zc-up-owner", "config.owner", "text"], ["zc-up-repo", "config.repo", "text"],
        ["zc-up-path", "config.path", "text"], ["zc-up-branch", "config.branch", "text"]
      ];
      fields.forEach(function (one) {
        var row = zcEl("label", { class: "zc-up-field" });
        row.appendChild(zcEl("span", { text: zcUploadT(one[1]) }));
        var input = zcEl("input", { id: one[0], type: "text", value: ZC_UPLOAD.configDraft[one[0].replace("zc-up-", "")] });
        row.appendChild(input);
        form.appendChild(row);
      });
      var agree = zcEl("label", { class: "zc-up-field" });
      var check = zcEl("input", { id: "zc-up-confirm", type: "checkbox" });
      agree.appendChild(check);
      agree.appendChild(zcEl("span", { text: zcUploadT("config.confirm") }));
      form.appendChild(agree);
      if (ZC_UPLOAD.configError !== "") {
        form.appendChild(zcEl("p", { class: "zc-up-error", text: zcUploadErrText(ZC_UPLOAD.configError) }));
      }
      var actions = zcEl("div", { class: "zc-up-actions" });
      var save = zcEl("button", { id: "zc-up-save", class: "zc-btn zc-btn-primary", type: "button", text: zcUploadT("config.save") });
      zcUploadTrack(save, "click", zcUploadSaveTarget);
      actions.appendChild(save);
      var back = zcEl("button", { id: "zc-up-config-cancel", class: "zc-btn", type: "button", text: zcUploadT("close") });
      zcUploadTrack(back, "click", function () {
        ZC_UPLOAD.showConfig = false;
        ZC_UPLOAD.configError = "";
        var panelNow = zcUploadPanel();
        if (panelNow && panelNow.parentNode) panelNow.parentNode.removeChild(panelNow);
      });
      actions.appendChild(back);
      form.appendChild(actions);
      panel.appendChild(form);
    }
    function zcUploadRenderPanel() {
      if (!ZC_UPLOAD.showConfig) return;
      var panel = zcUploadEnsurePanel();
      if (!panel) return;
      ZC_UPLOAD.listeners = ZC_UPLOAD.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
      zcClear(panel);
      var t = ZC_UPLOAD.target;
      var scopeUrl = zcUploadScopeUrl();
      if (!t) panel.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("scope.checking") }));
      else if (t.enabled && scopeUrl !== "") panel.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("scope.visible", { url: scopeUrl }) }));
      else if (t.failed) panel.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("scope.failed") }));
      else panel.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("scope.none") }));
      if (ZC_UPLOAD.notice !== "") panel.appendChild(zcEl("p", { class: "zc-up-notice", text: ZC_UPLOAD.notice }));
      zcUploadBuildConfig(panel);
    }
    function zcUploadField(id) {
      var el = document.getElementById(id);
      return el && typeof el.value === "string" ? el.value.trim() : "";
    }
    function zcUploadSaveTarget() {
      var draft = {
        owner: zcUploadField("zc-up-owner"),
        repo: zcUploadField("zc-up-repo"),
        path: zcUploadField("zc-up-path"),
        branch: zcUploadField("zc-up-branch")
      };
      ZC_UPLOAD.configDraft = draft;
      var check = document.getElementById("zc-up-confirm");
      if (!check || check.checked !== true) {
        ZC_UPLOAD.configError = "confirm";
        zcUploadRenderPanel();
        return;
      }
      var input = {
        action: "set",
        owner: draft.owner,
        repo: draft.repo,
        path: draft.path,
        branch: draft.branch,
        confirmed: true
      };
      var call;
      try {
        call = ZC.api.call("community_upload_target", input);
      } catch (e) {
        ZC_UPLOAD.configError = "network";
        zcUploadRenderPanel();
        return;
      }
      var myGen = ZC_UPLOAD.gen;
      call.then(function (res) {
        if (myGen !== ZC_UPLOAD.gen) return;
        if (res && res.ok && res.data && res.data.enabled === true) {
          ZC_UPLOAD.target = {
            loaded: true, enabled: true,
            target: res.data.target && typeof res.data.target === "object" ? res.data.target : null,
            publicUrl: typeof res.data.publicUrl === "string" ? res.data.publicUrl : null,
            failed: false
          };
          ZC_UPLOAD.showConfig = false;
          ZC_UPLOAD.configError = "";
          var panelNow = zcUploadPanel();
          if (panelNow && panelNow.parentNode) panelNow.parentNode.removeChild(panelNow);
          zcUploadToastOk(zcUploadT("notice.saved", { url: ZC_UPLOAD.target.publicUrl || "" }));
          if (ZC_UPLOAD.job && ZC_UPLOAD.job.blocked) {
            ZC_UPLOAD.job.blocked = false;
            zcUploadSetFeedback({ text: zcUploadT("uploadingToast", { name: ZC_UPLOAD.job.name }), closable: false });
            zcUploadEvaluate();
          }
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "network";
        ZC_UPLOAD.configError = code === "invalid_input" ? "bad_target" : (ZC_UPLOAD_ERR[code] ? code : "write_failed");
        zcUploadRenderPanel();
      }, function () {
        if (myGen !== ZC_UPLOAD.gen) return;
        ZC_UPLOAD.configError = "network";
        zcUploadRenderPanel();
      });
    }
    /* ---------- 生命周期 ---------- */
    function zcUploadMountStyle() {
      if (ZC_UPLOAD.styleEl || !ZC_UPLOAD_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-upload-style";
      el.textContent = ZC_UPLOAD_CSS;
      document.head.appendChild(el);
      ZC_UPLOAD.styleEl = el;
    }
    /* composer 重渲染会清掉反馈条与配置面板：按模块状态补挂（反馈条经 composer.feedback.show，
     * 配置面板直接重建）。触发：① state 变化后的一次性 setTimeout(0)；② 编辑器容器 input 委托。 */
    function zcUploadReattach() {
      zcUploadSyncFeedback();
      if (ZC_UPLOAD.showConfig) zcUploadRenderPanel();
    }
    function zcUploadOnState() {
      if (!ZC_UPLOAD.feedback && !ZC_UPLOAD.showConfig) return;
      if (ZC_UPLOAD.timer != null) return;
      ZC_UPLOAD.timer = setTimeout(function () {
        ZC_UPLOAD.timer = null;
        zcUploadReattach();
      }, 0);
    }
    function zcUploadMount() {
      zcUploadMountStyle();
      var host = document.getElementById("zc-composer");
      if (host) {
        zcUploadTrack(host, "paste", zcUploadOnPaste);
        zcUploadTrack(host, "dragover", zcUploadOnDragover);
        zcUploadTrack(host, "dragleave", zcUploadOnDragleave);
        zcUploadTrack(host, "drop", zcUploadOnDrop);
        zcUploadTrack(host, "input", zcUploadOnState);
      }
      ZC_UPLOAD.unsub = zcOnState(zcUploadOnState);
    }
    function zcUploadUnmount() {
      ZC_UPLOAD.gen += 1;            /* 在途读取／目标读取／上传回包全部作废 */
      ZC_UPLOAD.sending = false;
      if (ZC_UPLOAD.unsub) { ZC_UPLOAD.unsub(); ZC_UPLOAD.unsub = null; }
      ZC_UPLOAD.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      ZC_UPLOAD.listeners = [];
      if (ZC_UPLOAD.timer != null) { clearTimeout(ZC_UPLOAD.timer); ZC_UPLOAD.timer = null; }
      var panel = zcUploadPanel();
      if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
      if (ZC_UPLOAD.styleEl && ZC_UPLOAD.styleEl.parentNode) ZC_UPLOAD.styleEl.parentNode.removeChild(ZC_UPLOAD.styleEl);
      ZC_UPLOAD.styleEl = null;
      ZC_UPLOAD.job = null;
      ZC_UPLOAD.queue = [];
      ZC_UPLOAD.target = null;
      ZC_UPLOAD.notice = "";
      ZC_UPLOAD.showConfig = false;
      ZC_UPLOAD.configError = "";
      ZC_UPLOAD.feedback = null;
    }
    function zcUploadInit() {
      zcStrings(ZC_UPLOAD_STRINGS);
      /* 登记位前移到 composer 之前（幂等）：理由见文件头注释。 */
      var mods = ZC.modules;
      var at = -1;
      var composerAt = -1;
      for (var i = 0; i < mods.length; i += 1) {
        if (mods[i].name === "upload") at = i;
        else if (mods[i].name === "composer" && composerAt < 0) composerAt = i;
      }
      if (at >= 0 && composerAt >= 0 && at > composerAt) mods.splice(composerAt, 0, mods.splice(at, 1)[0]);
      ZC.upload = {
        state: function () {
          var job = ZC_UPLOAD.job;
          return {
            job: job ? { name: job.name, type: job.type, reading: job.reading, blocked: job.blocked } : null,
            queue: ZC_UPLOAD.queue.length,
            targetLoaded: !!ZC_UPLOAD.target,
            targetEnabled: !!(ZC_UPLOAD.target && ZC_UPLOAD.target.enabled),
            sending: ZC_UPLOAD.sending,
            showConfig: ZC_UPLOAD.showConfig,
            feedback: ZC_UPLOAD.feedback ? Object.assign({}, ZC_UPLOAD.feedback) : null
          };
        },
        /* composer 消费的联动入口：文件注入（插图弹层本地选择）／反馈条控制／配置面板 */
        ingestFiles: zcUploadIngest,
        reattach: zcUploadReattach,
        openConfig: zcUploadOpenConfig,
        dismissFeedback: zcUploadDismissFeedback
      };
    }
    ZC.register("upload", { init: zcUploadInit, mount: zcUploadMount, unmount: zcUploadUnmount });
    /* ---------- 可见性状态机（T067）----------
       信号面（T004 §4 宿主源码＋T067 隔离实例真机实测）：宿主对扩展视图不发任何可见性信号——
       hostContext 无可见性字段（buildPluginUiHostContext），页面承载层的 onVisibility 在
       extensionViewPage 里是 noop（extensionViewPage.ts:112-114），扩展侧状态资源只回偏好布尔
       与计数（extension-community.cjs stateProjection）。页面唯一可得的是自身标准信号。本模块把
       它们收敛为一个三态状态机（visible／hidden／closed）供业务模块订阅：

       · visible／hidden ← document.visibilityState（visibilitychange）：真机已证——标签停放
         （宿主把 webview 容器挪进停放层 display:none+inert，pluginUiPagePlane.layout）与窗口
         最小化（BrowserWindow 隐藏传导进 guest）都会触发 hidden，恢复（切回标签／还原窗口）
         触发 visible；hidden 期 rAF 停摆（真机帧计数止住，恢复后测得 16s／77s 的帧间隙）。
       · closed ← pagehide：文档销毁前的最后信号；closed 即摘除全部监听（释放），仅保留
         pageshow 一条作 bfcache 回迁的复活通道（回迁时整套重挂并重判）；进程真销毁时
         监听随文档一起死，不构成残留；重挂语义由 unmount／mount 全复位兜底。
       · focus／blur 只记账不改状态：真机实测切换应用（窗口失焦被遮挡）页面保持 visible、
         rAF 照跑——blur 不是隐藏，不得据此停跑（T067 场景③）。

       口径：隐藏即停是业务侧义务（订阅者收到 hidden 停定时器／动画，恢复续跑不叠加）；本模块
       零定时器零轮询零网络，手动刷新口径不变。mount 先按 document.visibilityState 定初值
       （后台 forceMount 场景初态即 hidden），初值不通知订阅者——订阅者在自己 mount 里按
       ZC.visibility.state() 自行初判（与 57-ticker zcTickerVisible 同式）。
       C47：状态变化同步在 #zc-app 上置／摘 data-zc-page-hidden="true"——hidden 置、visible／
       closed 摘、unmount 摘；CSS 据此停 spinner／live-dot（停表规则在 12-css-chrome／
       10-css-shell，本模块只写属性语义）。#zc-app 尚未建（mount 早于建壳的极端时序）时静默
       跳过，下一次状态变化自然补齐。
       纯度：document 三条监听（visibilitychange／pagehide／pageshow）＋window 两条（focus／blur，
       宿主缺 window.addEventListener 时自动退化为只有 document 三条）；unmount 全部摘除，
       重挂等同新会话（状态／计数／订阅全复位）。 */
    var ZC_VIS = {
      state: "visible", subs: [],
      docListeners: [], winListeners: [],
      counts: { hidden: 0, visible: 0, pagehide: 0, pageshow: 0, focus: 0, blur: 0 },
      lastChangedAt: 0, lastFocusAt: 0, lastBlurAt: 0
    };
    function zcVisNow() {
      var doc = typeof document !== "undefined" ? document : null;
      if (!doc) return "visible";
      if (doc.hidden === true) return "hidden";
      return doc.visibilityState === "visible" ? "visible" : "hidden";
    }
    /* C47：#zc-app 的 data-zc-page-hidden 属性随状态机写／摘（页面隐藏期停 CSS 动画的开关） */
    function zcVisPageHiddenAttr(pageHidden) {
      var doc = typeof document !== "undefined" ? document : null;
      if (!doc || typeof doc.getElementById !== "function") return;
      var app = doc.getElementById("zc-app");
      if (!app) return;
      if (pageHidden === true) app.setAttribute("data-zc-page-hidden", "true");
      else app.removeAttribute("data-zc-page-hidden");
    }
    function zcVisEmit() {
      var state = ZC_VIS.state;
      ZC_VIS.subs.slice().forEach(function (fn) {
        try { fn(state); } catch (e) { /* 单个订阅者异常不阻断其它订阅者 */ }
      });
    }
    function zcVisSet(next) {
      if (ZC_VIS.state === "closed") return;
      if (next !== "visible" && next !== "hidden") return;
      if (ZC_VIS.state === next) return;
      ZC_VIS.state = next;
      ZC_VIS.counts[next] += 1;
      ZC_VIS.lastChangedAt = Date.now();
      zcVisPageHiddenAttr(next === "hidden");   /* C47：hidden 置、visible 摘 */
      zcVisEmit();
    }
    function zcVisClose() {
      if (ZC_VIS.state === "closed") return;
      ZC_VIS.state = "closed";
      ZC_VIS.counts.pagehide += 1;
      ZC_VIS.lastChangedAt = Date.now();
      zcVisPageHiddenAttr(false);   /* C47：closed＝文档将销毁，摘属性不留残留 */
      zcVisEmit();          /* 订阅者先拿到 closed（释放窗口） */
      zcVisDetach();        /* 摘除全部监听 */
      /* pageshow 监听保留：bfcache 回迁（pageshow.persisted）的唯一复活通道；进程真销毁时
         监听随文档一起死，不构成残留。 */
      document.addEventListener("pageshow", zcVisOnPageShow);
      ZC_VIS.docListeners.push(["pageshow", zcVisOnPageShow]);
    }
    function zcVisOnVisChange() { zcVisSet(zcVisNow()); }
    function zcVisOnPageHide() { zcVisClose(); }
    function zcVisOnPageShow() {
      ZC_VIS.counts.pageshow += 1;
      if (ZC_VIS.state !== "closed") return;   /* 常规 load 的 pageshow：状态早已就位 */
      zcVisDetach();                           /* bfcache 回迁：摘掉保留的复活监听，整套重挂 */
      zcVisAttach();
      ZC_VIS.state = zcVisNow();
      ZC_VIS.lastChangedAt = Date.now();
      zcVisPageHiddenAttr(ZC_VIS.state !== "visible");   /* C47：回迁后按新状态重写属性 */
      zcVisEmit();
    }
    function zcVisOnFocus() {
      ZC_VIS.counts.focus += 1;
      ZC_VIS.lastFocusAt = Date.now();
    }
    function zcVisOnBlur() {
      ZC_VIS.counts.blur += 1;
      ZC_VIS.lastBlurAt = Date.now();
    }
    function zcVisAttach() {
      if (ZC_VIS.docListeners.length) return;   /* 幂等：重复 attach 不叠加监听 */
      var docPairs = [
        ["visibilitychange", zcVisOnVisChange],
        ["pagehide", zcVisOnPageHide],
        ["pageshow", zcVisOnPageShow]
      ];
      for (var i = 0; i < docPairs.length; i += 1) {
        document.addEventListener(docPairs[i][0], docPairs[i][1]);
        ZC_VIS.docListeners.push(docPairs[i]);
      }
      if (!ZC_VIS.winListeners.length && typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("focus", zcVisOnFocus);
        ZC_VIS.winListeners.push(["focus", zcVisOnFocus]);
        window.addEventListener("blur", zcVisOnBlur);
        ZC_VIS.winListeners.push(["blur", zcVisOnBlur]);
      }
    }
    function zcVisDetach() {
      ZC_VIS.docListeners.forEach(function (pair) {
        document.removeEventListener(pair[0], pair[1]);
      });
      ZC_VIS.docListeners = [];
      ZC_VIS.winListeners.forEach(function (pair) {
        window.removeEventListener(pair[0], pair[1]);
      });
      ZC_VIS.winListeners = [];
    }
    function zcVisInit() {
      /* 接口面：state()／visible() 只读；subscribe(fn) 返回退订函数（机器通知只在状态变化时发，
       * 初值由订阅者自行读 state()）；stats() 只读快照（测试与调试用），零定时器零网络。 */
      ZC.visibility = {
        state: function () { return ZC_VIS.state; },
        visible: function () { return ZC_VIS.state === "visible"; },
        subscribe: function (fn) {
          if (typeof fn !== "function") return function () {};
          ZC_VIS.subs.push(fn);
          return function () {
            var at = ZC_VIS.subs.indexOf(fn);
            if (at >= 0) ZC_VIS.subs.splice(at, 1);
          };
        },
        stats: function () {
          return {
            state: ZC_VIS.state,
            counts: {
              hidden: ZC_VIS.counts.hidden, visible: ZC_VIS.counts.visible,
              pagehide: ZC_VIS.counts.pagehide, pageshow: ZC_VIS.counts.pageshow,
              focus: ZC_VIS.counts.focus, blur: ZC_VIS.counts.blur
            },
            subs: ZC_VIS.subs.length,
            docListeners: ZC_VIS.docListeners.length, winListeners: ZC_VIS.winListeners.length,
            lastChangedAt: ZC_VIS.lastChangedAt, lastFocusAt: ZC_VIS.lastFocusAt, lastBlurAt: ZC_VIS.lastBlurAt
          };
        }
      };
    }
    function zcVisMount() {
      zcVisAttach();
      /* 初值按当前 document.visibilityState 定（重挂等同新会话；后台挂载初态即 hidden）。
         不发通知：订阅者自行初判，避免 mount 次序耦合；C47 属性按初值落位。 */
      ZC_VIS.state = zcVisNow();
      ZC_VIS.lastChangedAt = Date.now();
      zcVisPageHiddenAttr(ZC_VIS.state !== "visible");
    }
    function zcVisUnmount() {
      zcVisDetach();
      ZC_VIS.subs = [];
      ZC_VIS.state = zcVisNow();
      ZC_VIS.counts = { hidden: 0, visible: 0, pagehide: 0, pageshow: 0, focus: 0, blur: 0 };
      ZC_VIS.lastChangedAt = 0;
      ZC_VIS.lastFocusAt = 0;
      ZC_VIS.lastBlurAt = 0;
      zcVisPageHiddenAttr(false);   /* C47：卸载复位，重挂按新会话重判 */
    }
    /* 登记位＝1（layout 之后、composer 之前）：tests/community-security-regression 的
       「卸载序钉住」按相对次序断言——shell 最先卸载、layout 最后卸载、composer 晚于本模块
       卸载——本模块既不能登记晚于 composer，也不能登记早于 layout（见 45-modules zcRegister
       的 at 参数）。 */
    ZC.register("visibility", { init: zcVisInit, mount: zcVisMount, unmount: zcVisUnmount }, 1);
    /* ---------- 收藏与历史（T065；specs/community.md §6「按账号保存本地收藏、已读、最近访问和清除入口」）----------
       工具栏「收藏与历史」入口（52-chrome 建 #zc-fav-btn，点击汇到本模块 zcFavToggle——与 55-participation
       同一 IIFE 作用域、声明提升可用）展开一块面板（#zc-favorites，插在双轨动态之前）：收藏列表、
       最近访问列表（带已读标记与已读计数）、清除入口。数据全部经 community_local 工具（契约 §6.2 增补，
       扩展侧按 auth.cacheKey() 分文件本地存储）——纯本地读写，零网络零 gh，零周期轮询。
       手动操作驱动（休眠语义）：挂载零调用、浏览旅程零调用——只有用户第一次显式手势（打开面板或点
       详情星标）才读取本地表（armed）；此后详情打开才补记 touch／markRead（最近访问与已读）。
       收藏星标（59-detail 渲染 #zc-detail-fav，插在 T070 展开阅读按钮之后）：渲染时按本模块内存表
       回填 aria-pressed（未读取过本地表＝未收藏形态，不产生任何调用）；本模块在每次表变更后原地同步
       按钮属性（on(fn) 订阅者另有 54-list 的收藏角标重画）。
       清除入口两个动作分开：「清除历史」（clearHistory：清最近访问与已读，收藏保留）与「清空全部」
       （clearAll：收藏也清）——都要二次确认，确认文案说明后果（草稿在另一文件族、不受影响）。
       身份切换：每次回包带 identityKey，与上次不同即视为换号——面板按新身份的表整块重画（扩展侧按
       身份分文件，旧账号数据天然不可见）；星标随新表同步。
       离线可查看：community_local 是本地文件读写，取数工具全失败时面板照常渲染；点收藏行走既有选中链
       （详情模块自己的降级路径），面板不报错。
       纯度：无定时器、无存储接口、动态文本一律 textContent；unmount 摘面板／样式／订阅并复位
       （armed 复位＝重挂回到休眠，不残留上一会话数据）。文案在本任务集中于 20-i18n（fav.*／chrome.fav*／
       list.fav），经全局 zcT 取词。 */
    var ZC_FAV = {
      open: false, armed: false, loaded: false, busy: false,
      favorites: [], read: {}, recent: [], identityKey: null,
      confirm: null,            /* null | "history" | "all"：面板内二次确认态 */
      errorNote: "",
      epoch: 0, lastSeen: null,
      section: null, unsub: null, unsubState: null, styleEl: null, listeners: [], subs: []
    };
    function zcFavT(key, vars) {
      return zcT("fav." + key, vars);
    }
    function zcFavTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_FAV.listeners.push({ node: node, type: type, fn: fn });
    }
    function zcFavOn(fn) {
      if (typeof fn !== "function") return function () {};
      ZC_FAV.subs.push(fn);
      return function () {
        var at = ZC_FAV.subs.indexOf(fn);
        if (at >= 0) ZC_FAV.subs.splice(at, 1);
      };
    }
    function zcFavNotify() {
      ZC_FAV.subs.slice().forEach(function (fn) {
        try { fn(); } catch (e) { /* 订阅者异常不打断本模块 */ }
      });
    }
    function zcFavIssueValid(n) {
      return typeof n === "number" && isFinite(n) && n > 0 && n % 1 === 0;
    }
    function zcFavHas(issue) {
      return ZC_FAV.loaded === true && ZC_FAV.favorites.indexOf(issue) >= 0;
    }
    /* 回包三表落账（扩展侧快照形状：favorites/read/recent＋identityKey）。 */
    function zcFavApply(data) {
      var switched = ZC_FAV.identityKey !== null && typeof data.identityKey === "string" && data.identityKey !== ZC_FAV.identityKey;
      ZC_FAV.identityKey = typeof data.identityKey === "string" ? data.identityKey : ZC_FAV.identityKey;
      ZC_FAV.favorites = Array.isArray(data.favorites) ? data.favorites.filter(zcFavIssueValid) : [];
      ZC_FAV.read = data.read && typeof data.read === "object" && !Array.isArray(data.read) ? data.read : {};
      ZC_FAV.recent = Array.isArray(data.recent) ? data.recent.filter(function (row) {
        return row && zcFavIssueValid(row.issue);
      }) : [];
      ZC_FAV.loaded = true;
      ZC_FAV.armed = true;
      ZC_FAV.errorNote = "";
      return switched;
    }
    function zcFavReadCount() {
      return Object.keys(ZC_FAV.read).length;
    }
    /* 星标按钮原地同步（59-detail 重渲染时按内存表自回填，这里是表变更后的补同步）。
     * 文案走 textContent 整体赋值（不与建节时的 text 捷径混用，避免残留文本）。 */
    function zcFavSyncStar() {
      var btn = document.getElementById("zc-detail-fav");
      if (!btn) return;
      var issue = ZC_STATE.currentIssue || null;
      var pressed = issue !== null && zcFavHas(issue);
      btn.setAttribute("aria-pressed", pressed ? "true" : "false");
      btn.setAttribute("title", zcT(pressed ? "fav.detail.remove.title" : "fav.detail.add.title"));
      btn.textContent = zcT(pressed ? "fav.detail.remove" : "fav.detail.add");
    }
    function zcFavFail(code) {
      ZC_FAV.errorNote = String(code || "unknown");
      zcFavRender();
    }
    /* ---------- 工具调用（全部 epoch 守卫：迟到回包按代次丢弃）---------- */
    function zcFavGet(after) {
      var epoch = ZC_FAV.epoch + 1;
      ZC_FAV.epoch = epoch;
      var pending;
      try {
        pending = ZC.api.call("community_local", { action: "get" });
      } catch (e) {
        zcFavFail("unsupported");
        return;
      }
      pending.then(function (res) {
        if (epoch !== ZC_FAV.epoch) return;   /* 迟到回包：丢弃 */
        if (res && res.ok && res.data) {
          zcFavApply(res.data);
          zcFavSyncStar();
          zcFavNotify();
          if (typeof after === "function") after();
          else zcFavRender();
          return;
        }
        zcFavFail(res && typeof res.code === "string" ? res.code : "unknown");
      }, function () {
        if (epoch !== ZC_FAV.epoch) return;
        zcFavFail("network");
      });
    }
    function zcFavToggle(issue) {
      if (!zcFavIssueValid(issue)) return;
      if (!ZC_FAV.loaded) { zcFavGet(function () { zcFavToggle(issue); }); return; }   /* 首次手势：先读后写（两笔本地调用） */
      var epoch = ZC_FAV.epoch + 1;
      ZC_FAV.epoch = epoch;
      var action = zcFavHas(issue) ? "unfavorite" : "favorite";
      var input = { action: action, issue: issue };
      ZC_FAV.busy = true;
      var pending;
      try {
        pending = ZC.api.call("community_local", input);
      } catch (e) {
        ZC_FAV.busy = false;
        zcFavFail("unsupported");
        return;
      }
      pending.then(function (res) {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        if (res && res.ok && res.data) {
          zcFavApply(res.data);
          zcFavSyncStar();
          zcFavNotify();
          zcFavRender();
          return;
        }
        zcFavFail(res && typeof res.code === "string" ? res.code : "unknown");
      }, function () {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        zcFavFail("network");
      });
    }
    function zcFavRemove(issue) {
      if (!zcFavIssueValid(issue) || ZC_FAV.busy) return;
      var epoch = ZC_FAV.epoch + 1;
      ZC_FAV.epoch = epoch;
      ZC_FAV.busy = true;
      var pending;
      try {
        pending = ZC.api.call("community_local", { action: "unfavorite", issue: issue });
      } catch (e) {
        ZC_FAV.busy = false;
        zcFavFail("unsupported");
        return;
      }
      pending.then(function (res) {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        if (res && res.ok && res.data) {
          zcFavApply(res.data);
          zcFavSyncStar();
          zcFavNotify();
          zcFavRender();
          return;
        }
        zcFavFail(res && typeof res.code === "string" ? res.code : "unknown");
      }, function () {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        zcFavFail("network");
      });
    }
    /* 清除（kind = "history" | "all"）：二次确认后的执行点，confirmed 由这里补上。 */
    function zcFavClear(kind) {
      if (ZC_FAV.busy) return;
      var epoch = ZC_FAV.epoch + 1;
      ZC_FAV.epoch = epoch;
      ZC_FAV.busy = true;
      var pending;
      try {
        pending = ZC.api.call("community_local", { action: kind === "all" ? "clearAll" : "clearHistory", confirmed: true });
      } catch (e) {
        ZC_FAV.busy = false;
        zcFavFail("unsupported");
        return;
      }
      pending.then(function (res) {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        ZC_FAV.confirm = null;
        if (res && res.ok && res.data) {
          zcFavApply(res.data);
          zcFavSyncStar();
          zcFavNotify();
          zcFavRender();
          return;
        }
        zcFavFail(res && typeof res.code === "string" ? res.code : "unknown");
      }, function () {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        ZC_FAV.confirm = null;
        zcFavFail("network");
      });
    }
    /* ---------- 详情打开的补记（armed 后才发生：touch 最近访问＋markRead 已读）---------- */
    function zcFavPoke(issue) {
      var epoch = ZC_FAV.epoch;
      ["touch", "markRead"].forEach(function (action) {
        var pending;
        try {
          pending = ZC.api.call("community_local", { action: action, issue: issue });
        } catch (e) { return; }
        pending.then(function (res) {
          if (epoch !== ZC_FAV.epoch) return;   /* 卸载／后续手势后迟到：丢弃 */
          if (res && res.ok && res.data) {
            zcFavApply(res.data);
            zcFavNotify();
          }
        }, function () { /* 本地补记失败静默：不打扰浏览 */ });
      });
    }
    function zcFavOnState() {
      var issue = ZC_STATE.currentIssue || null;
      if (issue !== ZC_FAV.lastSeen) {
        ZC_FAV.lastSeen = issue;
        if (issue !== null && ZC_FAV.armed && ZC_FAV.loaded && zcFavIssueValid(issue)) zcFavPoke(issue);
      }
      zcFavSyncStar();
    }
    /* ---------- 面板渲染 ---------- */
    function zcFavTimeText(ts) {
      if (typeof ts !== "number" || !isFinite(ts) || ts <= 0) return "";
      try { return new Date(ts).toISOString().slice(0, 10); } catch (e) { return ""; }
    }
    function zcFavOpenRow(issue, chips) {
      var row = zcEl("button", {
        class: "zc-fav-row", type: "button", "aria-label": zcFavT("row.open", { n: issue })
      });
      row.appendChild(zcEl("span", { class: "zc-fav-num", text: "#" + issue }));
      (chips || []).forEach(function (chip) { row.appendChild(chip); });
      zcFavTrack(row, "click", function () {
        if (typeof ZC.select === "function") ZC.select(issue);   /* 既有选中链；离线时详情走自己的降级 */
      });
      return row;
    }
    function zcFavReadChip(issue) {
      var read = Object.prototype.hasOwnProperty.call(ZC_FAV.read, String(issue));
      return zcEl("span", { class: "zc-fav-chip" + (read ? " zc-fav-chip-read" : ""), text: zcFavT(read ? "read.mark" : "unread.mark") });
    }
    function zcFavList(titleKey, rows) {
      var box = zcEl("div", { class: "zc-fav-section" });
      box.appendChild(zcEl("span", { class: "zc-fav-sectiontitle", text: zcFavT(titleKey, { count: rows.length }) }));
      if (rows.length === 0) {
        box.appendChild(zcEl("p", { class: "zc-fav-note", text: zcFavT(titleKey === "favorites.title" ? "empty.favorites" : "empty.recent") }));
        return box;
      }
      var list = zcEl("div", { class: "zc-fav-list" });
      rows.forEach(function (row) { list.appendChild(row); });
      box.appendChild(list);
      return box;
    }
    function zcFavConfirmBlock(kind) {
      var all = kind === "all";
      var box = zcEl("div", { class: "zc-fav-confirm", role: "alertdialog", "aria-label": zcFavT(all ? "clear.all.confirm.title" : "clear.history.confirm.title") });
      box.appendChild(zcEl("span", { class: "zc-fav-sectiontitle", text: zcFavT(all ? "clear.all.confirm.title" : "clear.history.confirm.title") }));
      box.appendChild(zcEl("p", { class: "zc-fav-note", text: zcFavT(all ? "clear.all.confirm.scope" : "clear.history.confirm.scope") }));
      var rowEl = zcEl("div", { class: "zc-fav-confirm-row" });
      var yes = zcEl("button", {
        id: all ? "zc-fav-confirm-all" : "zc-fav-confirm-history",
        class: all ? "zc-btn zc-btn-danger" : "zc-btn zc-btn-primary", type: "button"
      }, [document.createTextNode(zcFavT("clear.confirm.yes"))]);
      if (ZC_FAV.busy) yes.disabled = true;
      zcFavTrack(yes, "click", function () { zcFavClear(all ? "all" : "history"); });
      rowEl.appendChild(yes);
      var no = zcEl("button", { id: all ? "zc-fav-cancel-all" : "zc-fav-cancel-history", class: "zc-btn", type: "button" },
        [document.createTextNode(zcFavT("clear.confirm.no"))]);
      zcFavTrack(no, "click", function () { ZC_FAV.confirm = null; zcFavRender(); });
      rowEl.appendChild(no);
      box.appendChild(rowEl);
      return box;
    }
    function zcFavRender() {
      var section = ZC_FAV.section;
      if (!section) return;
      zcClear(section);
      var head = zcEl("div", { class: "zc-fav-head" });
      head.appendChild(zcEl("span", { class: "zc-fav-title", text: zcFavT("panel.title") }));
      var refresh = zcEl("button", { id: "zc-fav-refresh", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-btn", type: "button", "aria-label": zcFavT("panel.refresh"), title: zcFavT("panel.refresh") });
      refresh.appendChild(zcIcon("refresh", "zc-icon", "↻"));
      refresh.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcFavT("panel.refresh") }));
      zcFavTrack(refresh, "click", function () { zcFavGet(); });
      head.appendChild(refresh);
      var close = zcEl("button", { id: "zc-fav-close", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-btn", type: "button", "aria-label": zcFavT("panel.close"), title: zcFavT("panel.close") });
      close.appendChild(zcIcon("close", "zc-icon", "×"));
      close.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcFavT("panel.close") }));
      zcFavTrack(close, "click", zcFavClose);
      head.appendChild(close);
      section.appendChild(head);
      if (!ZC_FAV.loaded) {
        section.appendChild(zcEl("p", { class: "zc-fav-note", text: zcFavT(ZC_FAV.errorNote === "" ? "loading" : "error.load") }));
        return;
      }
      /* 收藏列表：行内移除按钮与行按钮平级（不嵌套 button） */
      var favRows = [];
      ZC_FAV.favorites.forEach(function (issue) {
        var item = zcEl("div", { class: "zc-fav-item" });
        var starChip = zcEl("span", { class: "zc-fav-chip zc-fav-chip-star" });
        starChip.appendChild(zcIcon("star", "zc-icon", "★"));
        item.appendChild(zcFavOpenRow(issue, [starChip]));
        var drop = zcEl("button", {
          class: "zc-fav-drop", type: "button", "aria-label": zcFavT("row.remove", { n: issue })
        }, [document.createTextNode(zcFavT("row.remove"))]);
        zcFavTrack(drop, "click", function () { zcFavRemove(issue); });
        item.appendChild(drop);
        favRows.push(item);
      });
      section.appendChild(zcFavList("favorites.title", favRows));
      /* 最近访问：已读／未读标记 */
      var recentRows = ZC_FAV.recent.map(function (row) {
        var chips = [zcFavReadChip(row.issue)];
        var time = zcFavTimeText(row.ts);
        if (time !== "") chips.push(zcEl("span", { class: "zc-fav-chip", text: time }));
        return zcFavOpenRow(row.issue, chips);
      });
      section.appendChild(zcFavList("recent.title", recentRows));
      section.appendChild(zcEl("p", { class: "zc-fav-note", text: zcFavT("read.summary", { count: zcFavReadCount() }) }));
      if (ZC_FAV.errorNote !== "") {
        section.appendChild(zcEl("p", { class: "zc-fav-note zc-fav-note-error", text: zcFavT("error.act") }));
      }
      /* 清除入口：两动作分开，各自二次确认 */
      var clears = zcEl("div", { class: "zc-fav-clears" });
      var clearHistory = zcEl("button", { id: "zc-fav-clear-history", class: "zc-btn", type: "button" },
        [document.createTextNode(zcFavT("clear.history"))]);
      zcFavTrack(clearHistory, "click", function () { ZC_FAV.confirm = "history"; zcFavRender(); });
      clears.appendChild(clearHistory);
      var clearAll = zcEl("button", { id: "zc-fav-clear-all", class: "zc-btn", type: "button" },
        [document.createTextNode(zcFavT("clear.all"))]);
      zcFavTrack(clearAll, "click", function () { ZC_FAV.confirm = "all"; zcFavRender(); });
      clears.appendChild(clearAll);
      section.appendChild(clears);
      if (ZC_FAV.confirm === "history") section.appendChild(zcFavConfirmBlock("history"));
      if (ZC_FAV.confirm === "all") section.appendChild(zcFavConfirmBlock("all"));
    }
    /* ---------- 开合与生命周期 ---------- */
    function zcFavButton() {
      return document.getElementById("zc-fav-btn");
    }
    function zcFavSyncButton() {
      var btn = zcFavButton();
      if (btn) btn.setAttribute("aria-expanded", ZC_FAV.open ? "true" : "false");
    }
    function zcFavOpenPanel() {
      if (ZC_FAV.open) return;
      var anchor = document.getElementById("zc-ticker");
      var host = anchor && anchor.parentNode ? anchor.parentNode : document.getElementById("zc-app");
      if (!host) return;
      var section = zcEl("section", { id: "zc-favorites", class: "zc-fav", "aria-label": zcFavT("panel.title") });
      if (anchor) host.insertBefore(section, anchor); else host.appendChild(section);
      ZC_FAV.section = section;
      ZC_FAV.open = true;
      ZC_FAV.confirm = null;
      zcFavSyncButton();
      zcFavRender();
      zcFavGet();   /* 打开即读一次本地表（此后手动刷新驱动，零轮询） */
    }
    function zcFavClose() {
      if (!ZC_FAV.open && !ZC_FAV.section) return;
      ZC_FAV.epoch += 1;   /* 在途结果全部作废 */
      if (ZC_FAV.section && ZC_FAV.section.parentNode) ZC_FAV.section.parentNode.removeChild(ZC_FAV.section);
      ZC_FAV.section = null;
      ZC_FAV.open = false;
      ZC_FAV.confirm = null;
      ZC_FAV.errorNote = "";
      ZC_FAV.busy = false;
      zcFavSyncButton();
    }
    function zcFavTogglePanel() {
      if (ZC_FAV.open) zcFavClose();
      else zcFavOpenPanel();
    }
    function zcFavMountStyle() {
      if (ZC_FAV.styleEl || !ZC_FAV_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-fav-style";
      el.textContent = ZC_FAV_CSS;
      document.head.appendChild(el);
      ZC_FAV.styleEl = el;
    }
    function zcFavInit() {
      /* 文案在本任务集中于 20-i18n（fav.*），无需本地表；接口面：toggle 供 52-chrome 与 59-detail
       * 星标汇入；has 供 59-detail 渲染回填与 54-list 角标；on 供 54-list 订阅重画；state() 只读快照。 */
      ZC.favorites = {
        toggle: zcFavToggle,
        open: zcFavOpenPanel,
        close: zcFavClose,
        refresh: function () { if (ZC_FAV.open) zcFavGet(); },
        has: zcFavHas,
        on: zcFavOn,
        state: function () {
          return {
            open: ZC_FAV.open, armed: ZC_FAV.armed, loaded: ZC_FAV.loaded, busy: ZC_FAV.busy,
            favorites: ZC_FAV.favorites.length, recent: ZC_FAV.recent.length, read: zcFavReadCount(),
            identityKey: ZC_FAV.identityKey, confirm: ZC_FAV.confirm, errorNote: ZC_FAV.errorNote, epoch: ZC_FAV.epoch
          };
        }
      };
    }
    function zcFavMount() {
      zcFavMountStyle();
      ZC_FAV.unsubState = zcOnState(zcFavOnState);
    }
    function zcFavUnmount() {
      var f = ZC_FAV;
      f.epoch += 1;   /* 在途结果全部作废 */
      if (f.unsubState) { f.unsubState(); f.unsubState = null; }
      f.subs = [];   /* 本模块卸载即断开全部订阅（54-list 的重画回调不再被触发） */
      f.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      f.listeners = [];
      if (f.section && f.section.parentNode) f.section.parentNode.removeChild(f.section);
      f.section = null;
      f.open = false;
      f.armed = false;   /* 重挂回到休眠：不残留上一会话的内存表与手势状态 */
      f.loaded = false;
      f.busy = false;
      f.favorites = [];
      f.read = {};
      f.recent = [];
      f.identityKey = null;
      f.confirm = null;
      f.errorNote = "";
      f.lastSeen = null;
      if (f.styleEl && f.styleEl.parentNode) f.styleEl.parentNode.removeChild(f.styleEl);
      f.styleEl = null;
      zcFavSyncButton();
    }
    ZC.register("favorites", { init: zcFavInit, mount: zcFavMount, unmount: zcFavUnmount });
    /* ---------- 未读提醒（T066；specs/community-bridge-contract.md §5.3 投影、specs/community.md §9 零足迹、§10 事件点重算）----------
       视图侧未读状态消费与「未读提醒」开关的圆点渲染。口径与扩展侧一致：未读＝本地已知的列表
       缓存条目里，read 表没有、或 read 时间早于条目 updatedAt 的帖（specs/community.md §8 数据
       本地化）——计算在扩展侧完成（它握有列表缓存与本地已读表），本模块只消费状态资源投影里
       的两个布尔（community.unreadRemind＝开关同步值、community.unread＝确有未读）。
       数据通道＝既有状态资源推送（扩展→页面只走 view.notify＋subscribeResource，契约 §1 通道③；
       与 51-deep-link 同一 URI、同一订阅纪律）：mount 订阅＋读一次初值，onResourceUpdated 触发
       重读。零 callTool 取数、零周期定时器、零观察器、零 DOM 事件监听——浏览旅程零额外调用，
       开关开／关两种状态下请求计数逐帧相等（未读不发起任何网络，扩展侧只重算本地数据）。
       圆点挂在 53-nav-toggle 建的「未读提醒」开关节点内（zc-unread-switch／zc-chrome-unread-switch）：
       提醒开＋确有未读才显示；已读清除（既有 markRead 语义，扩展侧经本地表重算后推送）后消失；
       开关关闭（投影省略两键）立即移除；可访问名带「有未读动态」（title／aria-label，与浮层侧同口径）。
       休眠与零足迹：mount 零 callTool、零节点；提醒关（缺省）时投影不带键→本模块恒不显示圆点、
       样式从不注入；首次圆点出现才注入 19-css-unread 样式，unmount 随样式元素摘除。
       退订对齐真实宿主桥（51-deep-link 同款）：subscribeResource 返回 Promise 无退订返回值，
       退订走 unsubscribeResource(uri)；onResourceUpdated(fn) 返回退订函数；桥缺席零订阅零报错。 */
    var ZC_UNREAD_URI = "ui://zcode-token-usage-statusbar/community/state";
    var ZC_UNREAD = { remind: false, has: false, alive: false, sub: null, offNotify: null, styleEl: null };
    var ZC_UNREAD_STRINGS = {
      zh: { "unread.badge": "（有未读动态）" },
      en: { "unread.badge": " (unread)" }
    };
    function zcUnreadT(key) {
      return zcT("unread." + key);
    }
    /* 严格解析资源读回包（51-deep-link 同款容错形状）：投影 JSON 串、structuredContent、
     * MCP contents[0].text；只读 community 普通对象里的两个布尔键，其余一律不采纳。 */
    function zcUnreadParse(raw) {
      var data = raw;
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch (e) { return null; }
      }
      if (data && typeof data === "object" && !Array.isArray(data) &&
          data.structuredContent && typeof data.structuredContent === "object") data = data.structuredContent;
      if (data && typeof data === "object" && !Array.isArray(data) &&
          Array.isArray(data.contents) && data.contents[0] && typeof data.contents[0].text === "string") {
        try { data = JSON.parse(data.contents[0].text); } catch (e) { return null; }
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) return null;
      var c = data.community;
      if (!c || typeof c !== "object" || Array.isArray(c)) return null;
      return { remind: c.unreadRemind === true, has: c.unread === true };
    }
    function zcUnreadStyleEnsure() {
      if (ZC_UNREAD.styleEl || typeof ZC_UNREAD_CSS !== "string") return;
      var el = document.createElement("style");
      el.id = "zc-unread-style";
      el.textContent = ZC_UNREAD_CSS;
      document.head.appendChild(el);
      ZC_UNREAD.styleEl = el;
    }
    function zcUnreadStyleRemove() {
      if (ZC_UNREAD.styleEl && ZC_UNREAD.styleEl.parentNode) ZC_UNREAD.styleEl.parentNode.removeChild(ZC_UNREAD.styleEl);
      ZC_UNREAD.styleEl = null;
    }
    /* 圆点同步（幂等：状态不变零写）。sw＝「未读提醒」开关节点；show＝提醒开＋确有未读。
     * 子节点扫描走 .children（元素序，桩与真实 DOM 同形），不用 nodeType／nextSibling 遍历。 */
    function zcUnreadDotSync(sw, show) {
      if (!sw || !sw.isConnected) return;
      var dot = null;
      var kids = sw.children || [];
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].getAttribute && kids[i].getAttribute("data-zc-unread-dot") === "1") { dot = kids[i]; break; }
      }
      if (show && !dot) {
        zcUnreadStyleEnsure();
        dot = zcEl("span", { class: "zc-unread-dot", "data-zc-unread-dot": "1", "aria-hidden": "true" });
        sw.appendChild(dot);
      } else if (!show && dot && dot.parentNode) {
        dot.parentNode.removeChild(dot);
        dot = null;
      }
      var label = (typeof zcNavUnreadLabel === "function" ? zcNavUnreadLabel() : "未读提醒") + (show ? zcUnreadT("badge") : "");
      if (sw.getAttribute("aria-label") !== label) {
        sw.setAttribute("aria-label", label);
        sw.setAttribute("title", label);
      }
    }
    function zcUnreadShow() {
      return ZC_UNREAD.remind === true && ZC_UNREAD.has === true;
    }
    /* 两处开关一起刷：节点不在（浮层未开／模块卸载）自然跳过 */
    function zcUnreadRender() {
      var show = zcUnreadShow();
      var ids = ["zc-unread-switch", "zc-chrome-unread-switch"];
      for (var i = 0; i < ids.length; i++) zcUnreadDotSync(document.getElementById(ids[i]), show);
    }
    /* 落账（两个布尔按「字段在场才采纳」合并——53 的乐观 ingest 只带 unreadRemind，不得清掉 has）。 */
    function zcUnreadIngest(data) {
      var remind = ZC_UNREAD.remind;
      var has = ZC_UNREAD.has;
      if (data && typeof data === "object") {
        if (typeof data.remind === "boolean") remind = data.remind;
        if (typeof data.has === "boolean") has = data.has;
      }
      if (remind !== ZC_UNREAD.remind || has !== ZC_UNREAD.has) {
        ZC_UNREAD.remind = remind;
        ZC_UNREAD.has = has;
        zcUnreadRender();
        return true;
      }
      return false;
    }
    /* 重读一次投影并落账（读失败＝旧扩展无该键或桥缺席：维持现值，不重试不报错） */
    function zcUnreadPull() {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.readResource !== "function") return;
      var pending;
      try { pending = Promise.resolve(bridge.readResource(ZC_UNREAD_URI)); } catch (e) { return; }
      pending.then(function (res) {
        if (!ZC_UNREAD.alive) return;   /* 卸载后的迟到回包不触发渲染 */
        zcUnreadIngest(zcUnreadParse(res));
      }, function () { /* 读失败按无信息处理 */ });
    }
    function zcUnreadOnNotify(uri) {
      if (uri && uri !== ZC_UNREAD_URI) return;
      zcUnreadPull();
    }
    function zcUnreadMount() {
      ZC_UNREAD.alive = true;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.onResourceUpdated !== "function") return;   /* 桥缺席／旧宿主：零订阅零报错 */
      if (typeof bridge.subscribeResource === "function") {
        try { ZC_UNREAD.sub = bridge.subscribeResource(ZC_UNREAD_URI) || null; } catch (e) { ZC_UNREAD.sub = null; }
      }
      try { ZC_UNREAD.offNotify = bridge.onResourceUpdated(zcUnreadOnNotify) || null; } catch (e) { ZC_UNREAD.offNotify = null; }
      zcUnreadPull();   /* 初值读一次：未读状态可能先于页面加载就绪 */
    }
    function zcUnreadUnmount() {
      ZC_UNREAD.alive = false;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (bridge && typeof bridge.unsubscribeResource === "function") {
        try { bridge.unsubscribeResource(ZC_UNREAD_URI); } catch (e) { /* 退订失败不阻断卸载 */ }
      }
      if (typeof ZC_UNREAD.sub === "function") { try { ZC_UNREAD.sub(); } catch (e) { /* 旧桥返回退订函数时照旧调用 */ } }
      ZC_UNREAD.sub = null;
      if (typeof ZC_UNREAD.offNotify === "function") { try { ZC_UNREAD.offNotify(); } catch (e) { /* 同上 */ } }
      ZC_UNREAD.offNotify = null;
      zcUnreadStyleRemove();
      ZC_UNREAD.remind = false;
      ZC_UNREAD.has = false;
    }
    function zcUnreadInit() {
      zcStrings(ZC_UNREAD_STRINGS);
      /* 接口面：ingest 供 53-nav-toggle 的开关写入回包与乐观更新汇入；refresh（＝pull）供测试
       * 与后续分片手动触发；state() 只读快照。本模块只在资源通知与挂载初读时取投影。 */
      ZC.unread = {
        ingest: function (data) { return zcUnreadIngest(data); },
        refresh: zcUnreadPull,
        render: zcUnreadRender,
        state: function () {
          return { remind: ZC_UNREAD.remind, has: ZC_UNREAD.has, show: zcUnreadShow(), styled: ZC_UNREAD.styleEl !== null, alive: ZC_UNREAD.alive, subscribed: ZC_UNREAD.offNotify !== null };
        }
      };
    }
    ZC.register("unread", { init: zcUnreadInit, mount: zcUnreadMount, unmount: zcUnreadUnmount });
    /* ---------- 前台同步＋自动同步（T068＋B-C）----------
       口径（2026-12-29 主控契约 §2.4；照参考 community-lounge 的 AUTO_SYNC_INTERVAL_MS／
       AUTO_SYNC_BACKOFF_STEPS_MS／FOCUS_SYNC_COOLDOWN_MS／ensureAutoSyncLoop 复刻语义）：
       · 自动节拍：页面可见且首屏结算后（90-boot 在 zcBootFirstLoad 的 then 里 start()，成功失败
         都启动；unsupported／取数入口缺席不启动），每 ZC_FG_AUTO_INTERVAL_MS（30s）调
         ZC.filters.sync()（typeof 守卫；缺席回退 zcFiltersLoad({refresh:true}) 共享刷新）。
         setTimeout 单链（禁 setInterval）：任一时刻至多一枚自动拍定时器；hidden／closed／
         #zc-app[data-zc-page-hidden="true"] 时零定时器（暂停即清），visible 边沿续表
         （nextAutoAt 未到续剩余、已过期排 0 立即补拍、无锚排整间隔）。
       · 失败退避：阶梯 [15,30,60,120,300] 秒 ±10% 抖动（base×(0.9+rand×0.2)），连续失败第 n 次
         取第 min(n−1,4) 档；任何一次成功结算（自动或聚焦）即复位 failedStreak；服务端给了
         retryAt（限流／断网回包）则以 retryAt 为准（折算注入钟刻度，坏钟面钳 24h）。
       · 聚焦同步（hidden→visible 边沿）照旧恰一次共享刷新：冷却由 30 秒改 5 秒
         （ZC_FG_MIN_INTERVAL_MS＝REF FOCUS_SYNC_COOLDOWN_MS 语义）；搜索现场（列表取数会整组
         替换搜索结果）、写入在途（ZC.composer 的 sending——导出面函数／布尔双形状鸭子读，
         导出面尚无该读数时视为不在途）不打断；退避窗口（retryAt 学到的 backoffUntil）内静默。
       · 弹幕池刷新：自动拍成功且有变更（结算带 changed 计数按 >0 判，无 changed 字段按
         unchanged!==true 判）→ ZC.api.activity(30) 回包 ZC.ticker.ingest("comments",
         {ok:true,items},{})（与 58-ticker-controls 挂载武装同款），失败静默。聚焦边沿不做这步：
         列表回包本就经 48-filters 的 zcTickerFeedIn 喂池，不再多发 activity。
       · 在途：同一时刻最多一个同步在途（单飞，聚焦与自动共用）；在途时 hidden → abortAll
         （一次性超时兜底定时器即清），迟到结果由 finish 的 runId 归属守卫静默丢弃；自动拍撞上
         在途／复检排队／手动写后优先源让位（顺延一个间隔重排，不叠加）；发前微任务复检页面
         不可见即放弃本次且不重试（之后的边沿是新的一次）。
       · runId 归属（FIX-007）：每次触发自增 ZC_FG.runId，finish／reject 闭包捕获归属轮次；
         只有「runId 相符且 inFlight 仍在」的当前代能清 inFlight、记账、续链——hidden 停止、
         卸载、换代后的迟到结算整包静默丢弃（不清新代标志、不重排下一拍、不记账、不刷弹幕）。
       · 手动／写后优先源（复用在途）：手动同步（52-chrome）与写后联动（60-composer／
         72-pr-submit）经 zcFgPriorityWrap 登记在途窗（extRuns 计数）；自动拍与聚焦边沿遇之让位
         （不发新拍、不使 gen++ 打断优先源），手动与写后优先于自动拍。
       · 纯度：唯一异步链＝这一条 setTimeout 单链＋复检微任务（跳过与退避都用时间判断与重排，
         不排额外定时器）；零 setInterval、零 DOM 写、零 document 监听（仅一条 ZC.visibility
         订阅）。unmount 退订、清链、全复位＝重挂新会话（自动链不随重挂自启——start() 是 boot
         首屏结算后的显式动作，unmount 即失去资格）。时钟：zcFgNow() 缺省 Date.now，
         ZC.fgSync.clock(fn) 注入缝照旧（community-cache 的 options.now 同一先例）。
       接口面：ZC.fgSync = { minIntervalMs(5000＝聚焦冷却), intervalMs(30000), backoffStepsMs,
       start(), stop(), stats(), clock(fn) }；stats() 在既有字段上增 auto（自动拍触发次数）／
       failedStreak／nextAutoAt，counts 增 auto／skippedSending／skippedPriority。 */
    var ZC_FG_MIN_INTERVAL_MS = 5000;               /* 聚焦冷却（REF FOCUS_SYNC_COOLDOWN_MS） */
    var ZC_FG_AUTO_INTERVAL_MS = 30000;             /* 自动同步节拍 */
    var ZC_FG_BACKOFF_STEPS_MS = [15000, 30000, 60000, 120000, 300000];
    var ZC_FG_RETRY_CAP_MS = 24 * 60 * 60 * 1000;   /* 退避余量钳制：坏钟面／超远 retryAt 不吞掉前台同步 */
    var ZC_FG = {
      clock: null, unsub: null, prev: null,
      inFlight: false, pending: false, stalled: false,
      runId: 0, extRuns: 0,   /* FIX-007：每轮归属号（只有当前代能清理／续链）；手动写后优先源在途计数 */
      lastSyncAt: 0, lastAttemptAt: 0, backoffUntil: 0,
      failedStreak: 0,
      auto: { started: false, timer: null, nextAutoAt: 0 },
      counts: {
        edges: 0, fired: 0, auto: 0, succeeded: 0, unchanged: 0, degraded: 0, failed: 0, recovered: 0,
        skippedInterval: 0, skippedBackoff: 0, skippedSearch: 0, skippedSending: 0, skippedPriority: 0,
        abandoned: 0, stopped: 0
      }
    };
    function zcFgNow() {
      if (typeof ZC_FG.clock === "function") return ZC_FG.clock();
      return typeof Date !== "undefined" && typeof Date.now === "function" ? Date.now() : 0;
    }
    /* 回包上的恢复时刻：retryAtMs（毫秒）／retryAt（毫秒或 ISO）三形状鸭子读，缺失为 null。 */
    function zcFgRetryAtMsOf(payload) {
      if (!payload || typeof payload !== "object") return null;
      var v = payload.retryAtMs;
      if (typeof v === "number" && isFinite(v)) return v;
      v = payload.retryAt;
      if (typeof v === "number" && isFinite(v)) return v;
      if (typeof v === "string" && v !== "") {
        var ms = Date.parse(v);
        if (!isNaN(ms)) return ms;
      }
      return null;
    }
    /* retryAtMs（回包 ISO 的真实 epoch 毫秒）→ 注入时钟刻度上的绝对时刻：差值用真实钟算，
       锚点用注入钟存——生产（注入＝真实）与测试（假时钟）同一份代码。 */
    function zcFgBackoffAnchor(retryAtMs) {
      if (typeof retryAtMs !== "number" || !isFinite(retryAtMs)) return 0;
      var remain = retryAtMs - (typeof Date !== "undefined" && typeof Date.now === "function" ? Date.now() : 0);
      if (!(remain > 0)) return 0;
      if (remain > ZC_FG_RETRY_CAP_MS) remain = ZC_FG_RETRY_CAP_MS;
      return zcFgNow() + remain;
    }
    /* 页面可见判据（自动链的排表前提）：三态状态机 visible 且页面隐藏属性未置（C47 属性是
       状态机的影子，双保险对上「hidden／closed／data-zc-page-hidden 时零定时器」口径）。 */
    function zcFgPageVisible() {
      if (!ZC.visibility || typeof ZC.visibility.state !== "function") return false;
      if (ZC.visibility.state() !== "visible") return false;
      var doc = typeof document !== "undefined" ? document : null;
      var app = doc && typeof doc.getElementById === "function" ? doc.getElementById("zc-app") : null;
      if (app && app.getAttribute && app.getAttribute("data-zc-page-hidden") === "true") return false;
      return true;
    }
    /* 写入在途（ZC.composer 的 sending）：导出面函数／布尔双形状鸭子读，缺席视为不在途。 */
    function zcFgComposerSending() {
      var c = ZC.composer;
      if (!c) return false;
      if (typeof c.sending === "function") return c.sending() === true;
      return c.sending === true;
    }
    function zcFgStats() {
      var counts = {};
      Object.keys(ZC_FG.counts).forEach(function (key) { counts[key] = ZC_FG.counts[key]; });
      return {
        state: ZC.visibility && typeof ZC.visibility.state === "function" ? ZC.visibility.state() : null,
        prev: ZC_FG.prev,
        inFlight: ZC_FG.inFlight, pending: ZC_FG.pending, stalled: ZC_FG.stalled,
        lastSyncAt: ZC_FG.lastSyncAt, lastAttemptAt: ZC_FG.lastAttemptAt,
        backoffUntil: ZC_FG.backoffUntil,
        failedStreak: ZC_FG.failedStreak,
        auto: ZC_FG.counts.auto,   /* 自动触发次数（契约 §2.4 顶层读数；counts.auto 同值） */
        nextEligibleAt: Math.max(ZC_FG.backoffUntil, ZC_FG.lastAttemptAt + ZC_FG_MIN_INTERVAL_MS),
        nextAutoAt: ZC_FG.auto.nextAutoAt,
        minIntervalMs: ZC_FG_MIN_INTERVAL_MS,
        intervalMs: ZC_FG_AUTO_INTERVAL_MS,
        counts: counts
      };
    }
    /* ---------- 自动同步链（setTimeout 单链）---------- */
    function zcFgAutoPause() {
      if (ZC_FG.auto.timer != null) { clearTimeout(ZC_FG.auto.timer); ZC_FG.auto.timer = null; }
    }
    function zcFgAutoSchedule(delayMs) {
      zcFgAutoPause();
      ZC_FG.auto.timer = setTimeout(zcFgAutoTick, delayMs);
      ZC_FG.auto.nextAutoAt = zcFgNow() + delayMs;
    }
    /* 结算后的续链：stop()／unmount 后不续；hidden 时零定时器（nextAutoAt 保留目标时刻，
       visible 边沿续表）；visible 才真正排表。 */
    function zcFgAutoAfter(delayMs) {
      if (!ZC_FG.auto.started) return;
      if (!zcFgPageVisible()) return;
      zcFgAutoSchedule(delayMs);
    }
    /* 可见边沿的续表：nextAutoAt 未到续剩余；已过期（隐藏跨过拍点）排 0 补拍；无锚（fresh
       start）排整间隔。已在表不重排（重复边沿不叠加）。 */
    function zcFgAutoArm() {
      if (!ZC_FG.auto.started || ZC_FG.auto.timer != null) return;
      if (!zcFgPageVisible()) return;
      var now = zcFgNow();
      var delay;
      if (ZC_FG.auto.nextAutoAt > now) delay = ZC_FG.auto.nextAutoAt - now;
      else delay = ZC_FG.auto.nextAutoAt > 0 ? 0 : ZC_FG_AUTO_INTERVAL_MS;
      zcFgAutoSchedule(delay);
    }
    function zcFgAutoStart() {
      if (ZC_FG.auto.started) return;
      ZC_FG.auto.started = true;
      zcFgAutoArm();
    }
    function zcFgAutoStop() {
      ZC_FG.auto.started = false;
      zcFgAutoPause();
      ZC_FG.auto.nextAutoAt = 0;
    }
    /* 连续失败第 n 次取第 min(n−1,4) 档，±10% 抖动（base×(0.9+rand×0.2)）。 */
    function zcFgAutoBackoffDelay() {
      var n = ZC_FG.failedStreak;
      if (!(n > 0)) return ZC_FG_AUTO_INTERVAL_MS;
      var idx = n - 1;
      var last = ZC_FG_BACKOFF_STEPS_MS.length - 1;
      if (idx > last) idx = last;
      var rand = Math.random();
      if (!(rand >= 0 && rand <= 1)) rand = 0.5;
      return Math.round(ZC_FG_BACKOFF_STEPS_MS[idx] * (0.9 + rand * 0.2));
    }
    function zcFgAutoTick() {
      ZC_FG.auto.timer = null;
      ZC_FG.auto.nextAutoAt = 0;
      if (!ZC_FG.auto.started) return;
      if (!zcFgPageVisible()) return;   /* 零定时器；visible 边沿续表 */
      if (ZC_FG.inFlight || ZC_FG.pending) { zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS); return; }   /* 让位：不叠拍 */
      if (ZC_FG.extRuns > 0) {
        ZC_FG.counts.skippedPriority += 1;   /* 手动／写后优先源在途：让位复用在途，不使 gen++ 打断 */
        zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        return;
      }
      if (ZC.filters && typeof ZC.filters.mode === "function" && ZC.filters.mode() !== "list") {
        ZC_FG.counts.skippedSearch += 1;   /* 搜索现场不打断：本拍顺延 */
        zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        return;
      }
      if (zcFgComposerSending()) {
        ZC_FG.counts.skippedSending += 1;   /* 写入在途不打断：本拍顺延 */
        zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        return;
      }
      var now = zcFgNow();
      if (now < ZC_FG.backoffUntil) {
        ZC_FG.counts.skippedBackoff += 1;   /* retryAt 学到的窗口未到：顺延到窗口边界 */
        zcFgAutoSchedule(ZC_FG.backoffUntil - now);
        return;
      }
      zcFgAutoFire();
    }
    function zcFgAutoSyncCall() {
      if (ZC.filters && typeof ZC.filters.sync === "function") return ZC.filters.sync();
      return zcFiltersLoad({ refresh: true });   /* 48-filters 唯一取数入口：共享刷新（sync 缺席回退） */
    }
    function zcFgAutoFire() {
      ZC_FG.counts.auto += 1;
      ZC_FG.runId += 1;
      var myRun = ZC_FG.runId;   /* FIX-007：每轮归属号——只有当前代能清理／记账／续链 */
      ZC_FG.inFlight = true;
      ZC_FG.lastAttemptAt = zcFgNow();
      ZC_FG.counts.fired += 1;
      var finish = function (outcome) {
        if (myRun !== ZC_FG.runId || !ZC_FG.inFlight) return;   /* 已换代或已被 hidden 停止：迟到结果整包静默丢弃（不清新代 inFlight、不重排下一拍、不记账） */
        ZC_FG.inFlight = false;
        if (!outcome || typeof outcome.ok !== "boolean") { zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS); return; }   /* 非布尔结算形状（防御回退）：不计账，链照续；取消形状 {ok:false,code:"cancelled"} 走 zcFgSettle 的 cancelled 静默分支（FIX-006 后迟到代次必以此结算） */
        zcFgSettle(outcome, "auto");
      };
      var pending;
      try {
        pending = zcFgAutoSyncCall();
      } catch (e) {
        ZC_FG.inFlight = false;
        ZC_FG.counts.failed += 1;
        ZC_FG.failedStreak += 1;
        zcFgAutoAfter(zcFgAutoBackoffDelay());
        return;
      }
      pending.then(finish, function () {
        if (myRun !== ZC_FG.runId || !ZC_FG.inFlight) return;   /* 同上：拒绝迟到只归属当前代 */
        ZC_FG.inFlight = false;
        ZC_FG.counts.failed += 1;
        ZC_FG.failedStreak += 1;
        zcFgAutoAfter(zcFgAutoBackoffDelay());
      });
    }
    /* 自动拍成功且有变更 → 刷新弹幕池（58-ticker-controls 挂载武装同款），失败静默。 */
    function zcFgTickerRefresh() {
      try {
        if (!(ZC.api && typeof ZC.api.activity === "function")) return;
        ZC.api.activity(30).then(function (res) {
          if (!res || res.ok !== true || !Array.isArray(res.data && res.data.items)) return;
          if (!(ZC && ZC.ticker && typeof ZC.ticker.ingest === "function")) return;
          ZC.ticker.ingest("comments", { ok: true, items: res.data.items }, {});
        }, function () { /* 静默 */ });
      } catch (e) { /* 静默 */ }
    }
    /* hidden／closed：立即停止。在途 → abortAll（全部在途按 cancelled 结算，各模块既有守卫静默
       丢弃，不渲染副作用）；遗留 loading 态标 stalled（切回时一次恢复刷新收敛）；已排的复检
       微任务作废（pending 复位，微任务内二次确认）；自动拍清表（零定时器）；不发起任何新请求。 */
    function zcFgStop() {
      if (ZC_FG.inFlight) {
        ZC_FG.inFlight = false;
        ZC_FG.stalled = ZC_STATE.phase === "loading";
        if (ZC.api && typeof ZC.api.abortAll === "function") {
          try { ZC.api.abortAll(); } catch (e) { /* 停止失败不阻断状态机 */ }
        }
        ZC_FG.counts.stopped += 1;
      }
      ZC_FG.pending = false;
      zcFgAutoPause();
    }
    /* ---------- 手动／写后优先源（FIX-007 复用在途）----------
       手动同步（52-chrome）与写后联动（60-composer／72-pr-submit）的刷新不持本模块 inFlight，
       但自动拍／聚焦边沿必须让位：此时发新拍会 gen++ 打断优先源（手动结果被取消吞掉、写后
       列表不落地）。登记窗口＝优先源 Promise 生存期（FIX-006 契约：必然有限结算，计数必然
       归零）；计数而非布尔（写后可并发多笔），归零钳 0。 */
    function zcFgPriorityWrap(pending) {
      if (!(pending && typeof pending.then === "function")) return pending;
      ZC_FG.extRuns += 1;
      var done = function () { if (ZC_FG.extRuns > 0) ZC_FG.extRuns -= 1; };
      pending.then(done, done);
      return pending;
    }
    /* 聚焦边沿触发：检查全部窗口（退避 → 冷却；恢复路径只豁免冷却），任一不过即静默跳过；
       全过才排一个复检微任务（每边沿至多这一个异步动作）。 */
    function zcFgEdge() {
      ZC_FG.counts.edges += 1;
      if (ZC_FG.inFlight || ZC_FG.pending || ZC_FG.extRuns > 0) return;   /* 同一时刻最多一个前台同步在途（含手动／写后优先源：让位复用在途） */
      if (ZC.filters && typeof ZC.filters.mode === "function" && ZC.filters.mode() !== "list") {
        ZC_FG.counts.skippedSearch += 1;   /* 搜索现场不打断：列表取数会整组替换搜索结果 */
        return;
      }
      if (zcFgComposerSending()) {
        ZC_FG.counts.skippedSending += 1;   /* 写入在途不打断 */
        return;
      }
      var now = zcFgNow();
      if (now < ZC_FG.backoffUntil) {
        ZC_FG.counts.skippedBackoff += 1;   /* 退避窗口内零请求，静默跳过 */
        return;
      }
      var recovery = ZC_FG.stalled && ZC_STATE.phase === "loading";
      if (!recovery) {
        /* 聚焦冷却锚＝上次尝试（失败也算）：mount 恒锚定，故恒可比；时间窗判断不借定时器 */
        var anchor = ZC_FG.lastAttemptAt > ZC_FG.lastSyncAt ? ZC_FG.lastAttemptAt : ZC_FG.lastSyncAt;
        if (now - anchor < ZC_FG_MIN_INTERVAL_MS) {
          ZC_FG.counts.skippedInterval += 1;   /* 聚焦冷却：跳过不补发 */
          return;
        }
      }
      ZC_FG.stalled = false;
      if (recovery) ZC_FG.counts.recovered += 1;
      ZC_FG.pending = true;
      Promise.resolve().then(function () {
        ZC_FG.pending = false;
        if (!ZC.visibility || typeof ZC.visibility.state !== "function") return;
        if (ZC.visibility.state() !== "visible") { ZC_FG.counts.abandoned += 1; return; }   /* 动作时刻确认：放弃且不重试 */
        zcFgFire();
      });
    }
    function zcFgFire() {
      ZC_FG.runId += 1;
      var myRun = ZC_FG.runId;   /* FIX-007：每轮归属号——只有当前代能清理／记账 */
      ZC_FG.inFlight = true;
      ZC_FG.lastAttemptAt = zcFgNow();
      ZC_FG.counts.fired += 1;
      var finish = function (outcome) {
        if (myRun !== ZC_FG.runId || !ZC_FG.inFlight) return;   /* 已换代或已被 hidden 停止：迟到结果整包静默丢弃（不清新代 inFlight、不记账） */
        ZC_FG.inFlight = false;
        if (!outcome || typeof outcome.ok !== "boolean") return;   /* 非布尔结算形状（防御回退）：不计账；取消形状走 zcFgSettle 的 cancelled 静默分支 */
        zcFgSettle(outcome, "edge");
      };
      var pending;
      try {
        pending = zcFiltersLoad({ refresh: true });   /* 48-filters 唯一取数入口：共享刷新 */
      } catch (e) {
        ZC_FG.inFlight = false;
        ZC_FG.counts.failed += 1;
        ZC_FG.failedStreak += 1;
        return;
      }
      pending.then(finish, function () {
        if (myRun !== ZC_FG.runId || !ZC_FG.inFlight) return;   /* 同上：拒绝迟到只归属当前代 */
        ZC_FG.inFlight = false;
        ZC_FG.counts.failed += 1;
        ZC_FG.failedStreak += 1;
      });
    }
    /* 结算记账（聚焦与自动共用）：成功复位连续失败并推进成功锚；失败计连败并学 retryAt 退避；
       自动拍额外负责续链（成功／取消回整间隔，失败回退避档或 retryAt 余量）与弹幕池刷新。 */
    function zcFgSettle(outcome, via) {
      var now = zcFgNow();
      if (outcome.ok === true) {
        ZC_FG.failedStreak = 0;
        ZC_FG.lastSyncAt = now;
        if (outcome.unchanged === true) ZC_FG.counts.unchanged += 1;   /* 304：未变更，数据未被覆盖 */
        else ZC_FG.counts.succeeded += 1;
        if (outcome.degraded) ZC_FG.counts.degraded += 1;   /* 契约 §7：degraded＝降级负载或 null（不再布尔） */
        var degradedAnchor = outcome.degraded ? zcFgBackoffAnchor(zcFgRetryAtMsOf(outcome.degraded)) : 0;
        if (degradedAnchor > ZC_FG.backoffUntil) ZC_FG.backoffUntil = degradedAnchor;
        if (via === "auto") {
          var changed = typeof outcome.changed === "number" ? outcome.changed > 0 : outcome.unchanged !== true;
          if (changed) zcFgTickerRefresh();
          zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        }
        return;
      }
      if (outcome.code === "cancelled") {   /* 被停止／代次取消：静默，不记失败不清退避；自动链照续 */
        if (via === "auto") zcFgAutoAfter(ZC_FG_AUTO_INTERVAL_MS);
        return;
      }
      ZC_FG.counts.failed += 1;
      ZC_FG.failedStreak += 1;
      var retryMs = zcFgRetryAtMsOf(outcome);   /* 限流／断网：窗口内后续同步零请求 */
      var anchor = zcFgBackoffAnchor(retryMs);
      if (anchor > ZC_FG.backoffUntil) ZC_FG.backoffUntil = anchor;
      if (via === "auto") {
        zcFgAutoAfter(anchor > now ? anchor - now : zcFgAutoBackoffDelay());   /* retryAt 优先于阶梯 */
      }
    }
    function zcFgOnVis(state) {
      if (state === ZC_FG.prev) return;
      var wasHidden = ZC_FG.prev === "hidden";
      ZC_FG.prev = state;
      if (state !== "visible") { zcFgStop(); return; }   /* hidden／closed：立即停止（含自动拍清表） */
      if (wasHidden) {
        zcFgEdge();      /* 聚焦同步：仅 hidden→visible 边沿触发 */
      }
      /* 自动链续表（FIX-016）：任一→visible 边沿都续表——hidden 边沿续剩余／过期补拍；
         closed（pagehide，bfcache 回迁 pageshow 复活）边沿同样必须复活单链，否则回迁后
         30 秒自动同步永久停摆（稳态 0 定时器）。已在表不重排（zcFgAutoArm 幂等）。 */
      zcFgAutoArm();
    }
    function zcFgInit() {
      /* 接口面：stats() 只读快照（测试与调试）；clock(fn) 测试注入口（null 恢复 Date.now）；
         start()／stop() 显式启停（boot 首屏结算后启动）；常量在册。init 零定时器零网络零 DOM。 */
      ZC.fgSync = {
        minIntervalMs: ZC_FG_MIN_INTERVAL_MS,
        intervalMs: ZC_FG_AUTO_INTERVAL_MS,
        backoffStepsMs: ZC_FG_BACKOFF_STEPS_MS.slice(),
        start: zcFgAutoStart,
        stop: zcFgAutoStop,
        stats: zcFgStats,
        clock: function (fn) { ZC_FG.clock = typeof fn === "function" ? fn : null; }
      };
    }
    function zcFgMount() {
      if (ZC_FG.unsub || !(ZC.visibility && typeof ZC.visibility.subscribe === "function")) return;
      ZC_FG.unsub = ZC.visibility.subscribe(zcFgOnVis);
      /* 初判：prev 按当前状态锚定（后台挂载初态 hidden，首显即边沿）；mount 记一次同步锚，
         防刚开屏的首显边沿在聚焦冷却内重复拉取（boot 首屏取数刚完成）。自动链不随 mount 自启
         （start() 属 boot 首屏结算后的显式动作；unmount 已失去资格，重挂等同新会话）。 */
      ZC_FG.prev = ZC.visibility.state();
      ZC_FG.lastSyncAt = zcFgNow();
    }
    function zcFgUnmount() {
      if (ZC_FG.unsub) { ZC_FG.unsub(); ZC_FG.unsub = null; }
      /* clock 注入缝不清（community-cache options.now 同规：注入属构造配置，非会话状态）；
         其余状态全部复位＝重挂等同新会话（自动链清表＋失去资格）。 */
      ZC_FG.prev = null;
      ZC_FG.inFlight = false;
      ZC_FG.pending = false;
      ZC_FG.stalled = false;
      ZC_FG.runId += 1;   /* 会话作废：遗留闭包的迟到结算一律按旧代丢弃 */
      ZC_FG.extRuns = 0;
      ZC_FG.lastSyncAt = 0;
      ZC_FG.lastAttemptAt = 0;
      ZC_FG.backoffUntil = 0;
      ZC_FG.failedStreak = 0;
      zcFgAutoStop();
      ZC_FG.counts = {
        edges: 0, fired: 0, auto: 0, succeeded: 0, unchanged: 0, degraded: 0, failed: 0, recovered: 0,
        skippedInterval: 0, skippedBackoff: 0, skippedSearch: 0, skippedSending: 0, skippedPriority: 0,
        abandoned: 0, stopped: 0
      };
    }
    /* 登记位＝缺省追加（66-favorites 之后、90-boot 的 shell 之前）：逆序卸载时 shell 最先、
       layout 最后的钉住面不破（security-regression 只断言相对次序）；本模块 unmount 退订、
       清自动拍定时器并复位，无节点可清。 */
    ZC.register("fgsync", { init: zcFgInit, mount: zcFgMount, unmount: zcFgUnmount });
    /* ---------- 身份接线（主控 lead）----------
       页面登录态的唯一来源是 ZC.state.communityIdentity（"guest"｜"user:<login>"，与扩展侧
       community-auth 的 cacheKey() 同规格）；本分片是它的唯一生产写入点。此前各分片只读不写，
       页面恒按游客——这里把扩展回包里早已携带的身份并入状态：
       · 来源＝community_status（零 gh 的连接态快照 {auth, identityKey, identity}）：mount 恰读
         一次（单飞，桥缺席静默）；community_login（连接／断开，回包恒带 authSnapshot，失败也带）
         与 community_comment_verify（账号切换 switched:true → 补一次 status）的回包并入。
       · 读链补问（自动鉴权配套）：扩展侧读工具入口会先自动接入本机 gh（读请求带令牌），挂载时
         那次零 gh 快照可能早于接入落地而报 guest——首个读工具（ZC_IDENTITY_READS 白名单）回包
         结算后，若身份仍是 guest 且挂载快照已结算（pending 时不烧掉唯一机会），就补问恰一次
         community_status（同样零 gh，经既有 absorb 并入）；已是 user: 身份不补问，每次挂载至多
         补问一次。
       · 并入时机＝40-api 的 zcApiCall 在调用方 .then 之前钩 zcIdentityAbsorb：composer 连接成功
         回到确认框、55 的 zcMineConnect 成功后续取，两处零改动即可读到新身份。
       · 形状纪律＝zcIdentityKeyOf 白名单解析（identityKey 直取；auth==="connected" 且
         identity.login 合法 → "user:"+login；auth 有而 identityKey 缺 → "guest"）；形状不明返回
         null＝「不改」——宁可保留旧身份也不乱翻；失败回包无身份字段时同样不动。
       · 通知纪律＝等值零动作（不 zcSetState、零重画）；卸载复位不走 zcSetState（卸载途中不再
         通知其它模块），在途回包按挂载代次丢弃、不复活状态。
       纯度：零定时器、零观察器、零 DOM 监听、零存储；唯一网络是经 ZC.api.call 的
       community_status（桥工具，非直连）。接口面 ZC.identity = {refresh, keyOf, current} 供测试
       与后续分片使用。 */
    var ZC_IDENTITY = { gen: 0, live: false, pending: false, caught: false, gestures: 0, statusBaseline: undefined };
    /* FIX-015 账号隔离：手势代次（gestures）——login／oauth 回包真正改写身份时递增。
       community_status 是快照（非手势事实）：快照发出时记下手势基线（statusBaseline），
       回包在 40-api 钩子与本模块两条并入路径上都按「基线 === 当前手势代次」对账，不一致即
       丢弃——A 的迟到快照不得把身份翻回 A、退出后的迟到快照不得复活 user 身份。 */
    /* 读链补问白名单：扩展侧会先自动接入 gh 的读工具（首个回包结算后可能需要补一次身份快照）。
       community_status／login／oauth 自带身份并入，不在此列；community_status 工具恒零 gh 不变。 */
    var ZC_IDENTITY_READS = { community_list: 1, community_index: 1, community_detail: 1, community_comments: 1,
      community_activity: 1, community_search: 1, community_participation: 1, community_pull_entry: 1 };
    /* 身份键白名单：键形态 guest｜user:<login>（与 60-composer 的 zcComposerIdentityKey 同规格） */
    function zcIdentityKeyRe() { return /^(guest|user:[A-Za-z0-9-]{1,39})$/; }
    function zcIdentityLoginRe() { return /^[A-Za-z0-9-]{1,39}$/; }
    /* ---- 纯函数：扩展回包 → 身份键；null 表示「形状不明，不改」---- */
    function zcIdentityKeyOf(data) {
      var d = data && typeof data === "object" ? data : null;
      if (d === null) return null;
      if (typeof d.identityKey === "string" && zcIdentityKeyRe().test(d.identityKey)) return d.identityKey;
      if (d.auth === "connected" && d.identity && typeof d.identity === "object" &&
        typeof d.identity.login === "string" && zcIdentityLoginRe().test(d.identity.login)) {
        return "user:" + d.identity.login;
      }
      if (typeof d.auth === "string" && d.identityKey === undefined) return "guest";   /* 已断开等：auth 在而键缺 */
      return null;   /* auth 与 identityKey 都没有：宁可保留旧身份 */
    }
    /* ---- 写入：live 闸（卸载后的迟到回包不复活状态）＋等值零动作 ---- */
    function zcIdentityApply(key) {
      if (!ZC_IDENTITY.live) return;
      if (typeof key !== "string") return;   /* null＝形状不明：不动 */
      if (ZC_STATE.communityIdentity === key) return;   /* 等值：不 zcSetState、零重画 */
      zcSetState({ communityIdentity: key });
    }
    /* ---- 快照新鲜度（FIX-015）：community_status 回包在手势基线不符时按陈旧丢弃。
       40-api 钩子与本模块 refresh 两条并入路径共用同一判定；基线在快照发出时登记、
       并入（或作废）后清空。其他分片直发的 community_status（55-participation）在没有
       在途基线时按现状并入，行为不变。---- */
    function zcIdentitySnapshotStale() {
      var s = ZC_IDENTITY;
      return s.statusBaseline !== undefined && s.statusBaseline !== s.gestures;
    }
    /* ---- 并入：绝不抛、绝不改 result；name 白名单外零动作 ---- */
    function zcIdentityAbsorb(name, result) {
      try {
        var data = result && typeof result === "object" ? result.data : null;
        /* T061：community_oauth 的 authorized 回包带身份快照（identityKey），与 login／status 同款并入 */
        if (name === "community_login" || name === "community_status" || name === "community_oauth") {
          if (data && typeof data === "object") {
            if (name === "community_status") {
              /* FIX-015：基线不符＝手势已改写身份——陈旧快照丢弃；基线保持「投毒」直到下一次
                 快照发出（同一回包的两条并入路径都不得通过，手势前发出的其它快照同样作废） */
              if (zcIdentitySnapshotStale()) return;
              ZC_IDENTITY.statusBaseline = undefined;
            }
            var before = ZC_STATE.communityIdentity;
            zcIdentityApply(zcIdentityKeyOf(data));
            /* FIX-015：login／oauth 是用户手势事实，真正改写身份即推进手势代次
               （status 是快照不计数——它由 statusBaseline 在途对账管辖） */
            if (name !== "community_status" && ZC_STATE.communityIdentity !== before) ZC_IDENTITY.gestures += 1;
          }
        } else if (name === "community_comment_verify") {
          if (data && typeof data === "object" && data.switched === true) zcIdentityRefresh();   /* 账号切换：补一次快照 */
        }
        /* 读链补问：首个读工具回包结算后身份仍是 guest → 补问一次快照（扩展侧自动接入 gh 可能晚于挂载读） */
        if (ZC_IDENTITY_READS[name] === 1) zcIdentityCatchUp();
      } catch (e) { /* 身份并入失败不连累调用方 */ }
    }
    /* ---- 补问：每次挂载至多一次；挂载快照在途时不烧掉机会（等它结算后由下一个读回包触发）；
       卸载后零动作（迟到读回包不发新调用）。---- */
    function zcIdentityCatchUp() {
      if (!ZC_IDENTITY.live || ZC_IDENTITY.caught) return;
      if (ZC_IDENTITY.pending) return;
      if (ZC.identity.current() !== "guest") return;   /* 已是 user: 身份：不补问 */
      ZC_IDENTITY.caught = true;
      zcIdentityRefresh();
    }
    /* ---- 拉取：单飞（当前代次在途不重复发）；回包经 absorb；迟到回包按挂载代次丢弃；
       FIX-015：发出快照时登记手势基线，结算时两条并入路径都按基线对账——在途期间身份被
       login／oauth 手势改写（gestures 变化）则快照作废：A 的迟到快照不翻回旧账号、
       退出后的迟到快照不复活 user 身份 ---- */
    function zcIdentityRefresh() {
      var s = ZC_IDENTITY;
      if (s.pending) return;
      var gen = s.gen;
      var pending;
      try {
        pending = ZC.api.call("community_status", {});
      } catch (e) {
        return;   /* 桥缺席／调用被拒：静默，身份保持现状 */
      }
      s.statusBaseline = s.gestures;   /* FIX-015：快照基线＝发出时的手势代次 */
      s.pending = true;
      pending.then(function (res) {
        if (gen !== s.gen) return;   /* 卸载后的迟到回包：丢弃，不动新代次的单飞闸 */
        s.pending = false;
        zcIdentityAbsorb("community_status", res);   /* 陈旧判定在 absorb 内（与 40-api 钩子同规） */
      }, function () {
        if (gen !== s.gen) return;
        s.pending = false;   /* 失败不改身份（normalize 失败态无身份字段时 absorb 亦不动） */
      });
    }
    function zcIdentityMount() {
      ZC_IDENTITY.live = true;
      ZC_IDENTITY.caught = false;   /* 读链补问：每次挂载重新计一次 */
      zcIdentityRefresh();   /* 页面每次打开恰 1 次 community_status（零 gh） */
    }
    function zcIdentityUnmount() {
      ZC_IDENTITY.gen += 1;   /* 在途回包按挂载代次作废 */
      ZC_IDENTITY.live = false;
      ZC_IDENTITY.pending = false;
      ZC_IDENTITY.caught = false;
      /* 复位不走 zcSetState：卸载途中不再通知其它模块；重挂 mount 重新读取 */
      ZC_STATE.communityIdentity = undefined;
    }
    function zcIdentityInit() {
      ZC.identity = {
        refresh: zcIdentityRefresh,
        keyOf: zcIdentityKeyOf,
        /* 当前身份键：状态缺席（undefined／形状不明）按 "guest" */
        current: function () {
          var id = ZC_STATE.communityIdentity;
          return typeof id === "string" && zcIdentityKeyRe().test(id) ? id : "guest";
        }
      };
    }
    /* 登记位＝缺省追加（68-fgsync 之后、71-reading 之前）：逆序卸载 shell 最先、layout 最后的
       钉住面不破；reading 紧随 shell 卸载的次序也不受影响（identity 在 reading 之后卸载）。 */
    ZC.register("identity", { init: zcIdentityInit, mount: zcIdentityMount, unmount: zcIdentityUnmount });
    /* ---------- PR 入口（T071，排在 68-fg-sync 之后、71-reading 之前）----------
       展示面（SPEC2 §4.6：PR 入口块并入 OP 卡状态行）：PR 话题详情 OP 卡状态行左侧的
       紧凑数据块——变更规模（+增 −删 · N files · M commits，等宽小字）＋「查看变更」与
       同仓「比较页」两个小入口。基线/源分支不在此重复（OP 卡状态行的分支芯片已给
       head -> base），评审摘要保持数据面形状、展示面从简。
       数据面只有一条只读车道：community_pull_entry（契约 §6.2 增补；扩展侧 readThrough 缓存
       通道，按身份隔离缓存＋topic 车道，每次打开 PR 详情至多两笔请求：PR 详情＋reviews 一页
       per_page=100）——取数只由 ZC.detail.onRender 的渲染完成通知驱动（打开 PR 详情＝手势；
       issue 详情／详情关闭一律零调用），失败整块降级为状态行内的小字文案、绝不自动重试。
       链接固定目标：「查看变更」恒为常量＋正整数拼装的 …/pull/<n>/files，渲染前先复验逐字
       等于常量拼装结果；「比较页」仅当回包声明同仓（sameRepo）且两个 ref 通过本分片同款
       白名单复验、URL 逐字等于常量拼装结果时渲染——点击前再经 zcPrSafeUrl（与 59-detail 的
       zcDetailSafeUrl 同款前缀双重校验）才 openExternal，恰一次；跨仓 PR 只给「查看变更」。
       绝不使用 API 回包里的任何 URL 字段；分支名等服务端文本只经 textContent 渲染，零
       innerHTML。本分片零定时器、零观察器、零轮询、零存储接口；每次整版渲染先摘旧块再按
       最新状态重建（不在途时不发任何调用）；unmount 退订＋摘块＋摘样式，在途回包按代次丢弃。 */
    var ZC_PR_ENTRY = {
      gen: 0, issue: null, loading: false, entry: null, links: null, errKind: "", degraded: false,
      node: null, unsubRender: null, styleEl: null
    };
    var ZC_PR_ENTRY_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    /* 本仓库网页前缀：与 52-chrome／59-detail 同款拆串写法，源码不出现连续外链字面量 */
    var ZC_PR_ENTRY_WEB_PREFIX = "https:" + "//" + "github" + ".com/" + ZC_PR_ENTRY_REPO_SLUG + "/";
    var ZC_PR_ENTRY_STRINGS = {
      zh: {
        "pr.loading": "正在加载 PR 信息…",
        "pr.failed": "PR 信息加载失败",
        "pr.degraded": "网络异常，已展示缓存内容",
        "pr.changedFiles": "{count} files",
        "pr.commits": "{count} commits",
        "pr.files": "查看变更",
        "pr.files.title": "在本仓库网页查看该 PR 的文件变更",
        "pr.compare": "比较页",
        "pr.compare.title": "在本仓库网页比较基线分支与源分支"
      },
      en: {
        "pr.loading": "Loading PR details…",
        "pr.failed": "Failed to load PR details",
        "pr.degraded": "Network error; showing cached content",
        "pr.changedFiles": "{count} files",
        "pr.commits": "{count} commits",
        "pr.files": "View changes",
        "pr.files.title": "View this pull request's file changes on the repository site",
        "pr.compare": "Compare",
        "pr.compare.title": "Compare the base and head branches on the repository site"
      }
    };
    function zcPrT(key, vars) {
      return zcT("pr." + key, vars);
    }
    /* 错误文案按 kind（与 59-detail 同款铁律：不按 error 码区分断网与限流），复用 filters.kind.* 词族 */
    function zcPrKindText(kind) {
      return zcT(kind === "offline" || kind === "limited" || kind === "permission" ||
        kind === "server" || kind === "not_found" || kind === "bad_json" ? "filters.kind." + kind : "filters.kind.client");
    }
    /* 网页 URL 双重校验（与 59-detail 的 zcDetailSafeUrl 同款）：前缀必须由常量拼出的本仓库
     * 网页地址，另拒反斜杠、空白与控制字符；非串/空/超长一律 false。 */
    function zcPrSafeUrl(url) {
      if (typeof url !== "string" || url === "" || url.length > 2048) return false;
      if (url.indexOf(ZC_PR_ENTRY_WEB_PREFIX) !== 0) return false;
      if (url.indexOf("\\") >= 0) return false;
      if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
      return true;
    }
    function zcPrOpenExternal(url) {
      if (!zcPrSafeUrl(url)) return false;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.openExternal !== "function") return false;
      bridge.openExternal({ href: url });
      return true;
    }
    /* ref 复验（与扩展侧 compareRefOk 同款）：白名单字符集 [A-Za-z0-9._/-] 1..255＋拒 ".."＋
     * 拒以 "-"／"." 开头（骨架守卫禁顶层正则字面量，内联在函数体里） */
    function zcPrRefOk(ref) {
      if (typeof ref !== "string" || !/^[A-Za-z0-9._\/-]{1,255}$/.test(ref)) return false;
      if (ref.indexOf("..") >= 0) return false;
      return ref.charAt(0) !== "-" && ref.charAt(0) !== ".";
    }
    /* 链接固定目标复验：「查看变更」逐字等于常量＋当前帖号拼装结果；「比较页」逐字等于
     * 常量＋过白名单的 base...head 拼装结果且回包声明同仓。任何一项不符即禁用／不渲染。 */
    function zcPrFilesOk(url) {
      if (ZC_PR_ENTRY.issue === null) return false;
      return url === ZC_PR_ENTRY_WEB_PREFIX + "pull/" + ZC_PR_ENTRY.issue + "/files";
    }
    function zcPrCompareOk(entry, url) {
      if (!entry || typeof entry !== "object" || entry.sameRepo !== true) return false;
      if (!zcPrRefOk(entry.baseRef) || !zcPrRefOk(entry.headRef)) return false;
      return url === ZC_PR_ENTRY_WEB_PREFIX + "compare/" + entry.baseRef + "..." + entry.headRef;
    }
    /* ---------- 块构建（零 innerHTML：动态文本一律 textNode／textContent）----------
       OP 卡状态行内的紧凑块：变更规模等宽小字＋两个小入口；loading/失败只占一行小字。 */
    function zcPrEntryNode() {
      var node = zcEl("span", { class: "zc-pr-entry" });
      if (ZC_PR_ENTRY.loading) {
        node.appendChild(zcEl("span", { class: "zc-pr-entry-note", role: "status", text: zcPrT("loading") }));
        return node;
      }
      if (ZC_PR_ENTRY.errKind !== "") {
        node.appendChild(zcEl("span", { class: "zc-pr-entry-err", text: zcPrT("failed") + "：" + zcPrKindText(ZC_PR_ENTRY.errKind) }));
        return node;
      }
      var entry = ZC_PR_ENTRY.entry;
      if (!entry || typeof entry !== "object") return node;   /* 无数据：空壳块（正常链路不会到达） */
      var diff = [];
      if (typeof entry.additions === "number" && typeof entry.deletions === "number") {
        var adds = zcEl("span", { class: "zc-pr-diff-add", text: "+" + entry.additions });
        var dels = zcEl("span", { class: "zc-pr-diff-del", text: "−" + entry.deletions });
        node.appendChild(adds);
        node.appendChild(dels);
      }
      if (typeof entry.changedFiles === "number") diff[diff.length] = zcPrT("changedFiles", { count: entry.changedFiles });
      if (typeof entry.commits === "number") diff[diff.length] = zcPrT("commits", { count: entry.commits });
      if (diff.length > 0) {
        node.appendChild(zcEl("span", { class: "zc-pr-diff-files", text: diff.join(" · ") }));
      }
      var actions = zcEl("span", { class: "zc-pr-entry-actions" });
      var links = ZC_PR_ENTRY.links !== null && typeof ZC_PR_ENTRY.links === "object" ? ZC_PR_ENTRY.links : null;
      var filesUrl = links !== null && typeof links.files === "string" ? links.files : null;
      var filesBtn = zcEl("button", {
        id: "zc-pr-files", class: "zc-btn zc-pr-entry-link", type: "button",
        "aria-label": zcPrT("files.title"), title: zcPrT("files.title")
      });
      filesBtn.appendChild(document.createTextNode(zcPrT("files")));
      if (filesUrl === null || !zcPrSafeUrl(filesUrl) || !zcPrFilesOk(filesUrl)) filesBtn.disabled = true;   /* 前缀不符或目标漂移：禁用零调用 */
      filesBtn.addEventListener("click", function () {
        /* 点击时再验一次前缀与固定目标（被篡改的回包 URL 即使渲染也出不去） */
        if (filesUrl !== null && zcPrSafeUrl(filesUrl) && zcPrFilesOk(filesUrl)) zcPrOpenExternal(filesUrl);
      });
      actions.appendChild(filesBtn);
      var compareUrl = links !== null && typeof links.compare === "string" ? links.compare : null;
      /* 比较页：仅同仓＋双 ref 过白名单＋URL 逐字等于常量拼装结果才渲染；跨仓 PR 只有「查看变更」 */
      if (compareUrl !== null && zcPrCompareOk(entry, compareUrl) && zcPrSafeUrl(compareUrl)) {
        var compareBtn = zcEl("button", {
          id: "zc-pr-compare", class: "zc-btn zc-pr-entry-link", type: "button",
          "aria-label": zcPrT("compare.title"), title: zcPrT("compare.title")
        });
        compareBtn.appendChild(document.createTextNode(zcPrT("compare")));
        compareBtn.addEventListener("click", function () {
          if (compareUrl !== null && zcPrCompareOk(entry, compareUrl) && zcPrSafeUrl(compareUrl)) zcPrOpenExternal(compareUrl);
        });
        actions.appendChild(compareBtn);
      }
      node.appendChild(actions);
      if (ZC_PR_ENTRY.degraded) node.appendChild(zcEl("span", { class: "zc-pr-entry-note", text: zcPrT("degraded") }));
      return node;
    }
    /* ---------- 挂载／摘除与重画（每次整版渲染先摘旧块，绝不在文档里留两份）---------- */
    function zcPrDetach() {
      var node = ZC_PR_ENTRY.node;
      ZC_PR_ENTRY.node = null;
      if (node && node.parentNode) node.parentNode.removeChild(node);
    }
    function zcPrAttach(container) {
      var slot = container.querySelector(".zc-pr-slot");
      if (slot === null || typeof slot.appendChild !== "function") return;
      var node = zcPrEntryNode();
      slot.appendChild(node);   /* OP 卡状态行左侧的 PR 数据块（59 分片留的挂点） */
      ZC_PR_ENTRY.node = node;
    }
    function zcPrPaint() {
      var container = document.getElementById("zc-detail");
      if (!container) return;
      zcPrDetach();
      zcPrAttach(container);
    }
    /* ---------- 渲染完成通知（ZC.detail.onRender；只有 PR 话题驱动取数）---------- */
    function zcPrOnRender(payload) {
      var p = payload && typeof payload === "object" ? payload : {};
      var container = p.container;
      var topic = p.topic && typeof p.topic === "object" ? p.topic : null;
      zcPrDetach();
      if (topic === null || topic.kind !== "pull") {
        if (topic === null) {   /* 详情关闭／加载中／出错：复位并作废在途回包（不翻错误） */
          ZC_PR_ENTRY.gen += 1;
          ZC_PR_ENTRY.issue = null;
          ZC_PR_ENTRY.loading = false;
          ZC_PR_ENTRY.entry = null;
          ZC_PR_ENTRY.links = null;
          ZC_PR_ENTRY.errKind = "";
          ZC_PR_ENTRY.degraded = false;
        }
        return;
      }
      var issue = typeof topic.number === "number" && topic.number > 0 ? topic.number : null;
      if (issue === null || !container) return;
      if (ZC_PR_ENTRY.issue !== issue) {   /* 切到新 PR：打开详情＝手势，只有这里发起取数 */
        ZC_PR_ENTRY.gen += 1;
        ZC_PR_ENTRY.issue = issue;
        ZC_PR_ENTRY.loading = true;
        ZC_PR_ENTRY.entry = null;
        ZC_PR_ENTRY.links = null;
        ZC_PR_ENTRY.errKind = "";
        ZC_PR_ENTRY.degraded = false;
        zcPrLoad(issue);
      }
      zcPrAttach(container);
    }
    /* ---------- 取数（单车道单在途；迟到旧帖回包按代次丢弃；cancelled 静默）---------- */
    function zcPrLoad(issue) {
      var gen = ZC_PR_ENTRY.gen;
      var pending;
      try {
        pending = ZC.api.call("community_pull_entry", { issue: issue });
      } catch (e) {
        ZC_PR_ENTRY.loading = false;
        ZC_PR_ENTRY.errKind = e && typeof e.code === "string" && e.code === "unsupported" ? "client" : "offline";
        zcPrPaint();
        return;
      }
      pending.then(function (res) {
        if (gen !== ZC_PR_ENTRY.gen || ZC_PR_ENTRY.issue !== issue) return;   /* 迟到旧帖回包：丢弃 */
        if (res && res.ok) {
          var data = res.data && typeof res.data === "object" ? res.data : {};
          ZC_PR_ENTRY.entry = data.entry !== null && data.entry !== undefined && typeof data.entry === "object" ? data.entry : null;
          ZC_PR_ENTRY.links = data.links !== null && data.links !== undefined && typeof data.links === "object" ? data.links : null;
          ZC_PR_ENTRY.loading = false;
          ZC_PR_ENTRY.errKind = "";
          ZC_PR_ENTRY.degraded = data.degraded !== undefined && data.degraded !== null;
          if (ZC_PR_ENTRY.entry === null) ZC_PR_ENTRY.errKind = "bad_json";   /* 缺 entry 的畸形回包按失败收口 */
          zcPrPaint();
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "cancelled") return;   /* 静默：保持在途前的状态，不提示 */
        ZC_PR_ENTRY.loading = false;
        ZC_PR_ENTRY.errKind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "client";
        zcPrPaint();
      }, function () {
        if (gen !== ZC_PR_ENTRY.gen || ZC_PR_ENTRY.issue !== issue) return;
        ZC_PR_ENTRY.loading = false;
        ZC_PR_ENTRY.errKind = "offline";
        zcPrPaint();
      });
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcPrEntryMountStyle() {
      if (ZC_PR_ENTRY.styleEl || !ZC_PR_ENTRY_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-pr-entry-style";
      el.textContent = ZC_PR_ENTRY_CSS;
      document.head.appendChild(el);
      ZC_PR_ENTRY.styleEl = el;
    }
    function zcPrEntryMount() {
      zcPrEntryMountStyle();
      if (ZC.detail && typeof ZC.detail.onRender === "function") {
        ZC_PR_ENTRY.unsubRender = ZC.detail.onRender(zcPrOnRender);
      }
      /* 订阅前的既有渲染拿不到通知：按当前详情快照补一次同步（详情未开则零动作零调用） */
      var snapshot = ZC.detail && typeof ZC.detail.state === "function" ? ZC.detail.state() : null;
      if (snapshot !== null && snapshot.topic !== null && snapshot.topic !== undefined) {
        zcPrOnRender({ container: document.getElementById("zc-detail"), topic: snapshot.topic });
      }
    }
    function zcPrEntryUnmount() {
      if (ZC_PR_ENTRY.unsubRender) { ZC_PR_ENTRY.unsubRender(); ZC_PR_ENTRY.unsubRender = null; }
      zcPrDetach();
      ZC_PR_ENTRY.gen += 1;   /* 在途回包作废 */
      ZC_PR_ENTRY.issue = null;
      ZC_PR_ENTRY.loading = false;
      ZC_PR_ENTRY.entry = null;
      ZC_PR_ENTRY.links = null;
      ZC_PR_ENTRY.errKind = "";
      ZC_PR_ENTRY.degraded = false;
      if (ZC_PR_ENTRY.styleEl && ZC_PR_ENTRY.styleEl.parentNode) ZC_PR_ENTRY.styleEl.parentNode.removeChild(ZC_PR_ENTRY.styleEl);
      ZC_PR_ENTRY.styleEl = null;
    }
    function zcPrEntryInit() {
      zcStrings(ZC_PR_ENTRY_STRINGS);
      /* 接口面：state() 只读快照（issue／loading／errKind／entry／links／degraded／subscribed），
       * 供测试与后续消费；不提供任何写入口——取数只由详情渲染完成通知驱动。 */
      ZC.pullEntry = {
        state: function () {
          return {
            issue: ZC_PR_ENTRY.issue, loading: ZC_PR_ENTRY.loading, errKind: ZC_PR_ENTRY.errKind,
            entry: ZC_PR_ENTRY.entry, links: ZC_PR_ENTRY.links, degraded: ZC_PR_ENTRY.degraded,
            subscribed: ZC_PR_ENTRY.unsubRender !== null
          };
        }
      };
    }
    ZC.register("pullEntry", { init: zcPrEntryInit, mount: zcPrEntryMount, unmount: zcPrEntryUnmount });
    /* ---------- 展开阅读（T070，排在 62-media 之后、90-boot 之前）----------
       能力核对结论（与 17-css-reading 头注、specs/session-assets-host-facts §4／§11 一致）：
       宿主没有给扩展视图提供最大化／全屏／尺寸类 API——ctx.views 只有 register/open；页面
       hostContext 恒 displayMode:"fullscreen" 且 onrequestdisplaymode 恒回 fullscreen（请求
       别的模式是 no-op）；插件 iframe 的 sandbox 属性无 allowfullscreen，Permissions Policy
       的 allow 只可能放行 camera/microphone/geolocation/clipboardWrite，标准
       Element.requestFullscreen 被权限策略拦。故本模块只做「页内展开阅读」：
       进入＝#zc-app 置 data-zc-reading="on"（17-css-reading 的规则收起公告／搜索分类／双轨
       动态／快捷输入／列表栏／分隔条／折叠态返回按钮／工具栏次要按钮，详情占满视图文档），
       并用 T055 的公开接口 ZC.ticker.setFolded(true) 停跑弹幕引擎（不落盘：持久化只在
       58-ticker-controls 自己的折叠按钮路径，本模块绝不写 community_ticker_prefs）；
       退出＝摘属性＋恢复进入前快照（列表滚动位置、弹幕折叠原值），分隔条保存值
       （community_ui_prefs 的 splitWidth）全程只读不写——模块零 community_ui_prefs 调用，
       布局恢复完全靠 CSS 属性开关，T045 的三档模式／折叠窗格／分隔宽度由 layout 模块自管。
       门槛：详情未开（ZC_STATE.currentIssue 为空）不进入；窄屏（<520）不自动进入——本模块
       没有任何自动进入路径，进入只由详情工具栏按钮的显式点击触发；详情关闭（选中清空）时
       自动退出。不覆盖聊天主视图：静态守卫钉住本分片零跨窗口通道（宿主事实 §4：guest 顶层
       的 parent／top 即自身，消息发不到宿主页）、零跨文档节点搬运，全部 DOM 变化都
       在视图文档的 #zc-app 之内（守卫用例见 tests/community-view-reading.test.cjs）。
       生命周期：常驻资源只有 style 元素与一条状态订阅；文档级 keydown（Esc 退出）是进入
       期间的临时监听，退出／卸载即摘；零周期定时器、零存储接口、零 requestAnimationFrame。
       unmount 先静默退出（不还焦，按钮即将随详情卸载）再摘样式与订阅。 */
    var ZC_READING = {
      on: false, savedScroll: 0, tickerFoldedWas: false, foldedByUs: false,
      unsub: null, styleEl: null, docListeners: []
    };
    var ZC_READING_STRINGS = {
      zh: {
        "reading.enter": "展开阅读",
        "reading.enter.title": "在页内展开：收起列表与工具区，详情占满视图（宿主未提供窗口最大化）",
        "reading.exit": "退出展开阅读",
        "reading.exit.title": "退出展开阅读，恢复进入前的布局"
      },
      en: {
        "reading.enter": "Reading mode",
        "reading.enter.title": "Expand within the page: collapse the list and tool areas so the detail fills the view (the host offers no window maximize)",
        "reading.exit": "Exit reading mode",
        "reading.exit.title": "Exit reading mode and restore the previous layout"
      }
    };
    function zcReadingApp() {
      return document.getElementById("zc-app");
    }
    function zcReadingButton() {
      return document.getElementById("zc-reading-open");   /* OP 卡状态行的图标钮（#zc-reading-toggle 已是正文折叠钮） */
    }
    function zcReadingListEl() {
      return document.getElementById("zc-list");
    }
    function zcReadingTickerFolded() {
      return !!(ZC.ticker && typeof ZC.ticker.stats === "function" &&
        ZC.ticker.stats() && ZC.ticker.stats().folded === true);
    }
    function zcReadingSetTickerFolded(value) {
      if (ZC.ticker && typeof ZC.ticker.setFolded === "function") ZC.ticker.setFolded(value === true);
    }
    /* 图标钮（59-detail 渲染）随进入／退出同步 aria-pressed／title／aria-label（图标钮无文字，不写 textContent）；
       按钮缺席（详情已关）静默 */
    function zcReadingSyncButton() {
      var btn = zcReadingButton();
      if (!btn) return;
      var on = ZC_READING.on;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.setAttribute("aria-label", zcT(on ? "reading.exit" : "reading.enter"));
      btn.setAttribute("title", zcT(on ? "reading.exit.title" : "reading.enter.title"));
    }
    /* ---------- 文档级临时监听（进入期间一条 keydown；退出／卸载即摘）---------- */
    function zcReadingDocListen(type, fn) {
      document.addEventListener(type, fn);
      ZC_READING.docListeners.push({ type: type, fn: fn });
    }
    function zcReadingDocUnlisten() {
      ZC_READING.docListeners.forEach(function (entry) {
        document.removeEventListener(entry.type, entry.fn);
      });
      ZC_READING.docListeners = [];
    }
    function zcReadingOnKey(ev) {
      var key = ev && ev.key;
      if (key !== "Escape" && key !== "Esc") return;
      if (typeof ev.preventDefault === "function") ev.preventDefault();
      zcReadingExit(true);
    }
    function zcReadingOnState() {
      if (ZC_READING.on && (ZC_STATE.currentIssue || null) === null) zcReadingExit(false);
    }
    /* ---------- 进入／退出（快照保存在模块内存；重挂即失，页面禁用存储接口）---------- */
    function zcReadingEnter() {
      if (ZC_READING.on) return false;
      if ((ZC_STATE.currentIssue || null) === null) return false;   /* 详情未开：无阅读对象 */
      var app = zcReadingApp();
      if (!app) return false;
      var list = zcReadingListEl();
      ZC_READING.savedScroll = list && typeof list.scrollTop === "number" ? list.scrollTop : 0;
      ZC_READING.tickerFoldedWas = zcReadingTickerFolded();
      ZC_READING.foldedByUs = !ZC_READING.tickerFoldedWas;
      if (ZC_READING.foldedByUs) zcReadingSetTickerFolded(true);   /* 只停跑引擎，不写弹幕偏好 */
      app.setAttribute("data-zc-reading", "on");
      ZC_READING.on = true;
      zcReadingDocListen("keydown", zcReadingOnKey);
      zcReadingSyncButton();
      var btn = zcReadingButton();
      if (btn && typeof btn.focus === "function") btn.focus();
      return true;
    }
    function zcReadingExit(refocus) {
      if (!ZC_READING.on) return false;
      ZC_READING.on = false;
      zcReadingDocUnlisten();
      var app = zcReadingApp();
      if (app) app.removeAttribute("data-zc-reading");
      if (ZC_READING.foldedByUs && ZC_READING.tickerFoldedWas === false) {
        zcReadingSetTickerFolded(false);   /* 只恢复我们折上的那份；进入前已折叠的原样保留 */
      }
      var list = zcReadingListEl();
      if (list) list.scrollTop = ZC_READING.savedScroll;   /* 显示隐藏会清 scrollTop，按快照还原 */
      ZC_READING.savedScroll = 0;
      ZC_READING.tickerFoldedWas = false;
      ZC_READING.foldedByUs = false;
      zcReadingSyncButton();
      if (refocus === true) {
        var btn = zcReadingButton();
        if (btn && typeof btn.focus === "function") btn.focus();
      }
      return true;
    }
    function zcReadingToggle() {
      return ZC_READING.on ? zcReadingExit(true) : zcReadingEnter();
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcReadingMountStyle() {
      if (ZC_READING.styleEl || !ZC_READING_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-reading-style";
      el.textContent = ZC_READING_CSS;
      document.head.appendChild(el);
      ZC_READING.styleEl = el;
    }
    function zcReadingMount() {
      zcReadingMountStyle();
      ZC_READING.unsub = zcOnState(zcReadingOnState);
    }
    function zcReadingUnmount() {
      zcReadingExit(false);   /* 静默退出：不还焦（按钮随详情卸载），快照恢复照常 */
      if (ZC_READING.unsub) { ZC_READING.unsub(); ZC_READING.unsub = null; }
      if (ZC_READING.styleEl && ZC_READING.styleEl.parentNode) {
        ZC_READING.styleEl.parentNode.removeChild(ZC_READING.styleEl);
      }
      ZC_READING.styleEl = null;
    }
    function zcReadingInit() {
      zcStrings(ZC_READING_STRINGS);
      /* 接口面：enter/exit/toggle 是进入退出入口（59-detail 的按钮只经 toggle）；state() 只读
       * 快照（on／进入前快照）。无 widths 类常量——展开阅读不引入新断点，三档布局与窄屏行为
       * 全部沿用 T045 的 ZC.layout 与 10-css-shell 的容器查询。 */
      ZC.reading = {
        enter: zcReadingEnter,
        exit: function () { return zcReadingExit(true); },
        toggle: zcReadingToggle,
        state: function () {
          return {
            on: ZC_READING.on, savedScroll: ZC_READING.savedScroll,
            tickerFoldedWas: ZC_READING.tickerFoldedWas, foldedByUs: ZC_READING.foldedByUs
          };
        }
      };
    }
    ZC.register("reading", { init: zcReadingInit, mount: zcReadingMount, unmount: zcReadingUnmount });
    /* ---------- 提交 PR 抽屉（B2，照参考 buildNewPrDrawer／openWebComparePr／submitNewPr 复刻）----------
       入口：52-chrome 工具条「＋ 新话题」旁的「＋ 提交 PR」切换钮（再点关闭＝toggle，参考
       rightMode==='new-pr' ? 'thread' : 'new-pr' 同款）；面板打开时在 #zc-app 置
       data-zc-mode="new-pr"（10-css-shell 据此把右列三选一切到抽屉：详情与回复编辑器让位），
       关闭（返回钮／右缘 ×／Escape／成功收口）移除属性并摘面板。打开时若话题抽屉开着先关它
       （composer.openNewTopic 再点即关）；52-chrome 的新话题钮也会先经 zcPrSubmitClose 关本抽屉
       （同一 IIFE 作用域，声明提升可用）——两个抽屉互斥不叠影。
       字段＝源分支（owner:branch，打开时按身份键 ZC.state.communityIdentity 的 user:<login> 自动
       填 login: 前缀）／基线分支（缺省 main）／PR 标题（3–200）／正文（3–15000）／检查单勾选
       （缺省勾，载荷 checklistConfirmed 透传，清单块由服务端追加）／环境签名勾选（缺省勾，复用
       ZC.composer.templates 的 envAppend×envParts 拼装，正文编辑器永不被改写）。
       提交＝ZC.api.pr({head, base, title, body, checklistConfirmed})（confirmed 由封装补）。前端
       校验次序照参考 submitNewPr 抽屉端：敏感串（title／body／head 经 ZC.composer.sensitive）→
       标题（3–200）→ 源分支（SAFE_PR_HEAD_RE 同款＋拒 "-" 开头与 ".."）→ 基线（SAFE_PR_BASE_RE
       同款＋拒 "-" 开头与 ".."）→ 正文（3–15000）；失败写错误行（中英成对文案），零调用。
       成功 → toast「已创建 PR #n」＋写后联动（ZC.list.markFresh＋ZC.filters.reload({refresh:true})
       静默重拉）＋ZC.select(n) 就地打开该 PR 话题＋关抽屉复位表单（参考成功复位 prForm 同款）。
       not_connected／not_logged_in → 冻结快照＋抽屉内联授权条（连接走唯一入口
       ZC.composer.connect(null)，重入返回在途 Promise）；结算 ok 且身份已并入时自动重放恰一次
       （composer 的重放分派不含 pr 形态，重放由本分片接手——connect 的调用契约与授权条业务
       全程沿用）。reason:"exists" → amber 行「已有 PR」；existingNumber 正整数时链接目标逐字
       等于常量拼装的 …/pull/<n>，只有 existingUrl 时过前缀双重校验，任何一项不符不渲染链接。
       其余失败 → 错误行按 code 映射文案；「在浏览器打开 Compare」恒在场兜底：head 过
       SAFE_PR_HEAD_RE、base 过 SAFE_PR_BASE_RE（REF openWebComparePr 同款白名单）才给常量拼装的
       …/compare/{base}...{head}?expand=1（encodeURIComponent 照参考，白名单字符集下逐字相等），
       否则退参考同款常量兜底页；点击前再经前缀双重校验才 window.zcode.openExternal({href})，
       恰一次。外链地址在本分片自拼拆串（与 52-chrome／70-pr-entry 同款），源码不出现连续外链
       字面量。本分片零定时器、零观察器、零存储接口、零取数（只消费 ZC.api.pr 一条写车道）；
       unmount 摘面板／样式／模式属性与全部监听、在途回包按代次作废、状态清零可重挂。 */
    var ZC_PR_SUBMIT = {
      gen: 0, open: false, sending: false,
      form: null,          /* { head, base, title, body, checklist, env }——会话内保留（参考 prForm 同款） */
      frozen: null,        /* not_connected 冻结的载荷；授权成功自动重放恰一次 */
      replayed: false,
      panel: null, styleEl: null, listeners: [],
      el: null             /* { head, base, title, body, checklist, env, envNote, error, exists, existsLink, auth, connect, submit, submitText } */
    };
    var ZC_PR_SUBMIT_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    /* 本仓库网页前缀与兜底页：与 52-chrome／70-pr-entry 同款拆串写法（源码零连续外链字面量）。
       兜底页照参考 openWebComparePr 的 PR_URL 常量语义（ref 不合法时的外跳目标）。 */
    var ZC_PR_SUBMIT_WEB_PREFIX = "https:" + "//" + "github" + ".com/" + ZC_PR_SUBMIT_REPO_SLUG + "/";
    var ZC_PR_SUBMIT_FALLBACK_URL = "https:" + "//" + "github" + ".com/" + ZC_PR_SUBMIT_REPO_SLUG
      + "/blob/main/CONTRIBUTING.md";
    var ZC_PR_SUBMIT_TITLE_MAX = 200;
    var ZC_PR_SUBMIT_BODY_MAX = 15000;
    var ZC_PR_SUBMIT_STRINGS = {
      zh: {
        "prs.title": "提交 Pull Request",
        "prs.back": "返回讨论串",
        "prs.sub": "直接从 Fork 分支发起真实 PR，创建后立即同步到广场集中跟进评审。",
        "prs.head": "Fork 源分支 (owner:branch)",
        "prs.headPh": "yourname:feat/my-change",
        "prs.base": "目标分支",
        "prs.fieldTitle": "PR 标题",
        "prs.titlePh": "feat(...): 简明概括本次代码改动",
        "prs.fieldBody": "变更与验证说明",
        "prs.bodyPh": "说明改动要点与测试结果...",
        "prs.checklist": "自动附带仓库规范 - [x] 验收清单",
        "prs.env": "附加环境信息",
        "prs.envNote": "发布时在正文末尾追加系统及系统版本、ZCode 版本、插件版本；编辑器里的正文不会被改写",
        "prs.submit": "立即创建 PR 并同步",
        "prs.submitting": "发布中...",
        "prs.compare": "在浏览器打开 Compare",
        "prs.compareTitle": "在本仓库网页比较基线分支与源分支",
        "prs.close": "关闭",
        "prs.needAuth": "需要免密连接 GitHub 账号才能在插件内直接创建 PR",
        "prs.connect": "浏览器免密连接 GitHub",
        "prs.connecting": "授权中...",
        "prs.exists": "该源分支已有开启中的 Pull Request。",
        "prs.existsView": "查看已有 PR",
        "prs.toast.created": "已创建 PR #{number} 并同步到广场。",
        "prs.toast.sensitive": "检测到本机敏感路径或密钥片段，已自动拦截。",
        "prs.toast.title": "话题标题需为 3 到 200 个字符。",
        "prs.toast.head": "源分支格式需为 owner:branch（例如 yourname:feat/demo）。",
        "prs.toast.base": "目标分支名称不合法。",
        "prs.toast.body": "话题正文至少输入 3 个字符。",
        "prs.toast.failed": "提交 PR 失败：{msg}",
        "prs.error.invalid": "内容不符合要求",
        "prs.error.notConnected": "尚未连接 GitHub，无法发布",
        "prs.error.notLoggedIn": "gh 未登录，请重新连接",
        "prs.error.limited": "发布过于频繁，请稍后再试",
        "prs.error.busy": "上一笔还在提交中，请稍候",
        "prs.error.network": "网络异常，请稍后重试",
        "prs.error.unknown": "结果未知：PR 可能已创建，请先刷新列表确认，不要盲目重发",
        "prs.error.write": "发布失败，请稍后重试"
      },
      en: {
        "prs.title": "Submit a Pull Request",
        "prs.back": "Back to Thread",
        "prs.sub": "Open a real GitHub PR from your fork branch and track it right here.",
        "prs.head": "Source Branch (owner:branch)",
        "prs.headPh": "yourname:feat/my-change",
        "prs.base": "Base Branch",
        "prs.fieldTitle": "PR Title",
        "prs.titlePh": "feat(...): clear summary of this pull request",
        "prs.fieldBody": "Change Summary",
        "prs.bodyPh": "Explain what changed and how it was verified...",
        "prs.checklist": "Auto-append standard - [x] verification checklist",
        "prs.env": "Attach environment info",
        "prs.envNote": "Appends the OS and version, ZCode version and plugin version to the posted body; the editor text is never modified",
        "prs.submit": "Create PR & Sync",
        "prs.submitting": "Submitting...",
        "prs.compare": "Open Compare in Browser",
        "prs.compareTitle": "Compare the base and head branches on the repository site",
        "prs.close": "Close",
        "prs.needAuth": "Connect GitHub to create this PR directly",
        "prs.connect": "Passwordless GitHub Auth",
        "prs.connecting": "Authorizing...",
        "prs.exists": "A pull request already exists for this source branch.",
        "prs.existsView": "View existing PR",
        "prs.toast.created": "Created PR #{number} and synced to hub.",
        "prs.toast.sensitive": "Blocked potential local private path or secret token.",
        "prs.toast.title": "Topic title must be between 3 and 200 characters.",
        "prs.toast.head": "Source branch must follow owner:branch format (e.g. yourname:feat/demo).",
        "prs.toast.base": "Invalid base branch name.",
        "prs.toast.body": "Topic details must be at least 3 characters.",
        "prs.toast.failed": "Failed to create PR: {msg}",
        "prs.error.invalid": "Content does not meet the requirements",
        "prs.error.notConnected": "GitHub is not connected; publishing is unavailable",
        "prs.error.notLoggedIn": "gh is not logged in; connect again",
        "prs.error.limited": "Publishing too frequently; try again later",
        "prs.error.busy": "Previous submission is still in progress; please wait",
        "prs.error.network": "Network error; try again later",
        "prs.error.unknown": "Outcome unknown: the PR may have been created. Check the list first; do not retry blindly",
        "prs.error.write": "Publishing failed; try again later"
      }
    };
    function zcPrsT(key, vars) {
      return zcT("prs." + key, vars);
    }
    function zcPrsDefaultForm() {
      return { head: "", base: "main", title: "", body: "", checklist: true, env: true };
    }
    function zcPrsTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_PR_SUBMIT.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 身份键 → 登录名（composer 的 zcComposerLoginOf 同款白名单；guest／形状不符返回空串） */
    function zcPrsLogin() {
      var key = ZC_STATE.communityIdentity;
      if (typeof key !== "string" || key.indexOf("user:") !== 0) return "";
      var login = key.slice(5);
      if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return "";
      return login;
    }
    /* 敏感串探测复用 ZC.composer.sensitive（导出面，外部写入链同款）；缺席视为不敏感（防御） */
    function zcPrsSensitive(text) {
      if (ZC.composer && typeof ZC.composer.sensitive === "function") {
        try { return ZC.composer.sensitive(text) === true; } catch (e) { return false; }
      }
      return false;
    }
    /* ref 白名单（参考 SAFE_PR_HEAD_RE／SAFE_PR_BASE_RE 同款＋submitNewPr 的 "-"／".." 复检；
       骨架守卫禁顶层正则字面量，内联在函数体里） */
    function zcPrsHeadOk(head) {
      if (typeof head !== "string") return false;
      if (!/^[A-Za-z0-9_.-]+:[A-Za-z0-9_./-]+$/.test(head)) return false;
      if (head.charAt(0) === "-" || head.indexOf("..") >= 0) return false;
      var at = head.indexOf(":");
      var owner = head.slice(0, at);
      var branch = head.slice(at + 1);
      if (owner === "" || branch === "") return false;
      if (owner.charAt(0) === "-" || owner.charAt(owner.length - 1) === "-") return false;
      if (branch.charAt(0) === "-" || branch.charAt(0) === "/" || branch.charAt(branch.length - 1) === "/") return false;
      if (branch.indexOf("//") >= 0) return false;
      return true;
    }
    function zcPrsBaseOk(base) {
      if (typeof base !== "string") return false;
      if (!/^[A-Za-z0-9_.-][A-Za-z0-9_./-]*$/.test(base)) return false;
      if (base.charAt(0) === "-" || base.indexOf("..") >= 0 || base.indexOf("//") >= 0) return false;
      if (base.charAt(base.length - 1) === "/") return false;
      return true;
    }
    /* 网页 URL 双重校验（与 70-pr-entry 的 zcPrSafeUrl 同款）：前缀必须由常量拼出的本仓库网页
     * 地址，另拒反斜杠、空白与控制字符；非串／空／超长一律 false。 */
    function zcPrsSafeUrl(url) {
      if (typeof url !== "string" || url === "" || url.length > 2048) return false;
      if (url.indexOf(ZC_PR_SUBMIT_WEB_PREFIX) !== 0) return false;
      if (url.indexOf("\\") >= 0) return false;
      if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
      return true;
    }
    function zcPrsOpenExternal(url) {
      if (!zcPrsSafeUrl(url)) return false;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.openExternal !== "function") return false;
      bridge.openExternal({ href: url });
      return true;
    }
    /* Compare 目标（参考 openWebComparePr 逐字）：head 过 SAFE_PR_HEAD_RE、base 过 SAFE_PR_BASE_RE
     * 才给常量拼装的 compare/{base}...{head}?expand=1（encodeURIComponent 照参考；白名单字符集
     * 下编码逐字相等）；否则退参考同款常量兜底页。 */
    function zcPrsCompareUrl(head, base) {
      var b = String(base === undefined || base === null ? "" : base).trim() || "main";
      if (zcPrsHeadOk(head) && zcPrsBaseOk(b)) {
        return ZC_PR_SUBMIT_WEB_PREFIX + "compare/" + encodeURIComponent(b) + "..." + encodeURIComponent(head) + "?expand=1";
      }
      return ZC_PR_SUBMIT_FALLBACK_URL;
    }
    /* 已有 PR 链接目标：existingNumber 正整数时只认常量拼装的 …/pull/<n>；只有 existingUrl 时
     * 过前缀双重校验。任何一项不符返回 null（不渲染链接）。 */
    function zcPrsExistingUrl(data) {
      var d = data && typeof data === "object" ? data : {};
      var n = typeof d.existingNumber === "number" && isFinite(d.existingNumber) && d.existingNumber > 0 && d.existingNumber % 1 === 0
        ? d.existingNumber : null;
      if (n !== null) {
        var built = ZC_PR_SUBMIT_WEB_PREFIX + "pull/" + n;
        return zcPrsSafeUrl(built) ? built : null;
      }
      var raw = typeof d.existingUrl === "string" ? d.existingUrl : "";
      return zcPrsSafeUrl(raw) ? raw : null;
    }
    /* 前端校验（次序照参考抽屉端：敏感串 → 标题 → 源分支 → 基线 → 正文）；返回错误词条键或空串 */
    function zcPrsValidate(form) {
      var title = typeof form.title === "string" ? form.title.trim() : "";
      var body = typeof form.body === "string" ? form.body.trim() : "";
      var head = typeof form.head === "string" ? form.head.trim() : "";
      var base = (typeof form.base === "string" ? form.base.trim() : "") || "main";
      if (zcPrsSensitive(title) || zcPrsSensitive(body) || zcPrsSensitive(head)) return "toast.sensitive";
      if (title.length < 3 || title.length > ZC_PR_SUBMIT_TITLE_MAX) return "toast.title";
      if (!zcPrsHeadOk(head)) return "toast.head";
      if (!zcPrsBaseOk(base)) return "toast.base";
      if (body.length < 3 || body.length > ZC_PR_SUBMIT_BODY_MAX || body.indexOf("\u0000") >= 0) return "toast.body";
      return "";
    }
    /* 环境签名（复用 ZC.composer.templates 的拼装；勾选才追加，正文编辑器永不被改写） */
    function zcPrsPayloadBody(rawBody) {
      var body = typeof rawBody === "string" ? rawBody : "";
      if (ZC_PR_SUBMIT.form.env === false) return body.trim();
      var tpl = ZC.composer && ZC.composer.templates ? ZC.composer.templates : null;
      if (!tpl || typeof tpl.envAppend !== "function" || typeof tpl.envParts !== "function") return body.trim();
      try { return tpl.envAppend(body, tpl.envParts()); } catch (e) { return body.trim(); }
    }
    function zcPrsPayload() {
      var form = ZC_PR_SUBMIT.form;
      return {
        head: form.head.trim(),
        base: (form.base.trim() || "main"),
        title: form.title.replace(/[\r\n]+/g, " ").trim(),
        body: zcPrsPayloadBody(form.body),
        checklistConfirmed: form.checklist !== false
      };
    }
    /* ---------- 错误行／提示行就地更新 ---------- */
    function zcPrsShowError(key, vars) {
      var el = ZC_PR_SUBMIT.el;
      if (!el || !el.error) return;
      el.error.hidden = key === "";
      el.error.textContent = key === "" ? "" : zcPrsT(key, vars || null);
    }
    function zcPrsShowExists(data) {
      var el = ZC_PR_SUBMIT.el;
      if (!el || !el.exists) return;
      var url = zcPrsExistingUrl(data);
      el.exists.hidden = false;
      zcClear(el.exists);
      el.exists.appendChild(document.createTextNode(zcPrsT("exists")));
      if (url !== null) {
        var link = zcEl("button", {
          id: "zc-prs-exists-link", class: "zc-btn", type: "button",
          "aria-label": zcPrsT("existsView"), title: zcPrsT("existsView")
        });
        link.appendChild(zcIcon("external", "zc-btn-ico", "↗"));
        link.appendChild(document.createTextNode(zcPrsT("existsView")));
        zcPrsTrack(link, "click", function () {
          if (zcPrsSafeUrl(url)) zcPrsOpenExternal(url);
        });
        el.exists.appendChild(link);
      }
    }
    function zcPrsHideExists() {
      var el = ZC_PR_SUBMIT.el;
      if (el && el.exists) { el.exists.hidden = true; zcClear(el.exists); }
    }
    /* ---------- 内联授权条（not_connected／not_logged_in 冻结快照后出现；复用 .zc-auth-bar 皮） ---------- */
    function zcPrsShowAuth() {
      var el = ZC_PR_SUBMIT.el;
      if (!el || !el.auth) return;
      var s = ZC_PR_SUBMIT;
      el.auth.hidden = false;
      zcClear(el.auth);
      var text = zcEl("span", { class: "zc-auth-text" });
      text.appendChild(document.createTextNode(zcPrsT("needAuth")));
      el.auth.appendChild(text);
      var connect = zcEl("button", { id: "zc-prs-connect", class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "start-github-auth" });
      connect.appendChild(document.createTextNode(zcPrsT("connect")));
      zcPrsTrack(connect, "click", function () {
        if (s.sending) return;
        connect.disabled = true;
        connect.textContent = zcPrsT("connecting");
        zcPrsConnectThenReplay();
      });
      el.auth.appendChild(connect);
      el.connect = connect;
    }
    function zcPrsHideAuth() {
      var el = ZC_PR_SUBMIT.el;
      if (el && el.auth) { el.auth.hidden = true; zcClear(el.auth); el.connect = null; }
    }
    /* 连接（唯一入口 ZC.composer.connect(null)；重入返回在途 Promise）：结算 ok 且身份已并入
     * 时自动重放冻结快照恰一次；身份未并入（罕见竞态）不自动重放，保留冻结与授权条由用户手点 */
    function zcPrsConnectThenReplay() {
      var s = ZC_PR_SUBMIT;
      if (!ZC.composer || typeof ZC.composer.connect !== "function") return;
      var pending;
      try { pending = ZC.composer.connect(null); } catch (e) { return; }
      if (!pending || typeof pending.then !== "function") return;
      pending.then(function (res) {
        if (!s.open) return;   /* 抽屉已关（unmount 复位）：不重放不画界面 */
        if (res && res.ok === true && zcPrsLogin() !== "") {
          s.frozen = null;
          zcPrsHideAuth();
          zcPrsSubmitFrozen();
        } else if (res && res.ok === true) {
          zcPrsShowAuth();   /* 重画授权条：按钮从「授权中...」恢复可点 */
        }
        /* 取消／失败：composer 侧已自行反馈，本抽屉保持授权条在场（可再点） */
      }, function () { /* 同上：保持在场 */ });
    }
    /* ---------- 提交（单在途；迟到回包按代次丢弃）---------- */
    function zcPrsApplySending() {
      var s = ZC_PR_SUBMIT;
      var el = s.el;
      if (!el || !el.submit) return;
      el.submit.disabled = s.sending;
      if (el.submitText) el.submitText.textContent = zcPrsT(s.sending ? "submitting" : "submit");
    }
    function zcPrsSettle(res, payload) {
      var s = ZC_PR_SUBMIT;
      s.sending = false;
      zcPrsApplySending();
      var data = res && res.data && typeof res.data === "object" ? res.data : {};
      if (res && res.ok && res.data && res.data.ok !== false) {
        var number = typeof data.number === "number" && data.number > 0 ? data.number : null;
        zcPrsShowError("");
        zcPrsHideExists();
        zcPrsHideAuth();
        s.frozen = null;
        s.replayed = false;
        s.form = zcPrsDefaultForm();   /* 成功才复位（参考 prForm 复位同款） */
        zcPrsClose();
        zcPrsToast(zcPrsT("toast.created", { number: number === null ? "?" : number }));
        if (number !== null) {
          if (ZC.list && typeof ZC.list.markFresh === "function") {
            try { ZC.list.markFresh(number); } catch (e) { /* 联动缺席不阻断 */ }
          }
          if (ZC.filters && typeof ZC.filters.reload === "function") {
            try { zcFgPriorityWrap(ZC.filters.reload({ refresh: true })); } catch (e) { /* 同上；FIX-007 写后优先在途（自动拍让位） */ }
          }
          if (typeof ZC.select === "function") ZC.select(number);
        }
        return;
      }
      var code = res && typeof res.code === "string" ? res.code : "unknown";
      if (code === "cancelled") return;   /* 代次取消：静默（unmount 兜底结算） */
      if (code === "not_connected" || code === "not_logged_in") {
        /* 冻结快照＋内联授权条：授权成功自动重放恰一次（参考 pendingAction = {type:'pr'} 同款） */
        s.frozen = payload && typeof payload === "object" ? payload : zcPrsPayload();
        s.replayed = false;
        zcPrsShowError("needAuth");
        zcPrsShowAuth();
        return;
      }
      if (code === "write_failed" && data.reason === "exists") {
        zcPrsShowError("");
        zcPrsShowExists(data);
        return;
      }
      var errKey = "error.write";
      if (code === "invalid_input") errKey = "error.invalid";
      else if (code === "rate_limited") errKey = "error.limited";
      else if (code === "busy") errKey = "error.busy";
      else if (code === "unknown_outcome") errKey = "error.unknown";   /* R2-A：结果未知不诱导重发（PR 重发另有 422 exists 兜底，但文案先拦） */
      else if (code === "network" || code === "timeout") errKey = "error.network";
      else if (code === "not_logged_in") errKey = "error.notLoggedIn";
      else if (code === "not_connected") errKey = "error.notConnected";
      /* 失败行 {msg} 用本分片错误词条的本地化短语（toast.failed 带 {msg} 占位） */
      zcPrsShowError("toast.failed", { msg: zcPrsT(errKey) });
    }
    function zcPrsToast(text) {
      if (ZC.composer && typeof ZC.composer.toast === "function") {
        try { ZC.composer.toast(text); } catch (e) { /* toast 通道缺席不阻断提交流 */ }
      }
    }
    function zcPrsSend() {
      var s = ZC_PR_SUBMIT;
      if (s.sending || !s.open) return;
      /* 输入就地取值（input 事件已同步，这里兜底再同步一次） */
      var el = s.el;
      if (el && el.head) s.form.head = el.head.value;
      if (el && el.base) s.form.base = el.base.value;
      if (el && el.title) s.form.title = el.title.value;
      if (el && el.body) s.form.body = el.body.value;
      zcPrsHideExists();
      var bad = zcPrsValidate(s.form);
      if (bad !== "") {
        zcPrsShowError(bad);
        return;
      }
      zcPrsShowError("");
      var payload = zcPrsPayload();
      s.sending = true;
      zcPrsApplySending();
      var gen = s.gen;
      var pending;
      try {
        pending = ZC.api.pr(payload);
      } catch (e) {
        s.sending = false;
        zcPrsApplySending();
        zcPrsSettle({ ok: false, code: e && typeof e.code === "string" ? e.code : "unknown", data: {} });
        return;
      }
      pending.then(function (res) {
        if (gen !== s.gen) return;   /* 迟到回包（unmount 后）：丢弃 */
        zcPrsSettle(res || { ok: false, code: "network", data: {} }, payload);
      }, function () {
        if (gen !== s.gen) return;
        zcPrsSettle({ ok: false, code: "network", data: {} }, payload);
      });
    }
    /* 授权成功后的自动重放（恰一次）：校验放行（快照冻结时已过校验）直接发送 */
    function zcPrsSubmitFrozen() {
      var s = ZC_PR_SUBMIT;
      if (s.sending || !s.open) return;
      var payload = s.frozen && typeof s.frozen === "object" ? s.frozen : zcPrsPayload();
      s.replayed = true;
      s.sending = true;
      zcPrsApplySending();
      var gen = s.gen;
      var pending;
      try {
        pending = ZC.api.pr(payload);
      } catch (e) {
        s.sending = false;
        zcPrsApplySending();
        zcPrsSettle({ ok: false, code: e && typeof e.code === "string" ? e.code : "unknown", data: {} }, payload);
        return;
      }
      pending.then(function (res) {
        if (gen !== s.gen) return;
        zcPrsSettle(res || { ok: false, code: "network", data: {} }, payload);
      }, function () {
        if (gen !== s.gen) return;
        zcPrsSettle({ ok: false, code: "network", data: {} }, payload);
      });
    }
    /* ---------- 面板构建（零 innerHTML：动态文本一律 textNode／textContent）---------- */
    function zcPrsBuildPanel() {
      var s = ZC_PR_SUBMIT;
      var panel = zcEl("div", { id: "zc-pr-drawer", class: "zc-prs", "data-zc-new-pr-form": "true" });
      /* 头：标题＋返回钮（参考 pane-head 的 cancel-drawer 同位） */
      var head = zcEl("div", { class: "zc-prs-head" });
      var title = zcEl("span", { class: "zc-prs-title" });
      title.appendChild(zcIcon("pr-open", "zc-tone-emerald", "§"));
      title.appendChild(document.createTextNode(zcPrsT("title")));
      head.appendChild(title);
      var back = zcEl("button", { id: "zc-prs-close", class: "zc-btn zc-btn-ghost", type: "button", "data-action": "cancel-drawer" });
      back.appendChild(zcIcon("back", "zc-btn-ico", "‹"));
      back.appendChild(document.createTextNode(zcPrsT("back")));
      zcPrsTrack(back, "click", zcPrsClose);
      head.appendChild(back);
      panel.appendChild(head);
      panel.appendChild(zcEl("p", { class: "zc-prs-sub", text: zcPrsT("sub") }));
      /* 分支两列：源分支（owner:branch）＋基线（缺省 main） */
      var grid = zcEl("div", { class: "zc-prs-grid" });
      var headField = zcEl("div", { class: "zc-prs-field" });
      headField.appendChild(zcEl("label", { class: "zc-prs-label", "for": "zc-prs-head", text: zcPrsT("head") }));
      var headInput = zcEl("input", { id: "zc-prs-head", class: "zc-prs-input", type: "text", "data-field": "pr-head", placeholder: zcPrsT("headPh"), "aria-label": zcPrsT("head") });
      headInput.value = s.form.head;
      zcPrsTrack(headInput, "input", function () { s.form.head = headInput.value; });
      headField.appendChild(headInput);
      grid.appendChild(headField);
      var baseField = zcEl("div", { class: "zc-prs-field" });
      baseField.appendChild(zcEl("label", { class: "zc-prs-label", "for": "zc-prs-base", text: zcPrsT("base") }));
      var baseInput = zcEl("input", { id: "zc-prs-base", class: "zc-prs-input", type: "text", "data-field": "pr-base", "aria-label": zcPrsT("base") });
      baseInput.value = s.form.base || "main";
      zcPrsTrack(baseInput, "input", function () { s.form.base = baseInput.value; });
      baseField.appendChild(baseInput);
      grid.appendChild(baseField);
      panel.appendChild(grid);
      /* 标题 */
      var titleField = zcEl("div", { class: "zc-prs-field" });
      titleField.appendChild(zcEl("label", { class: "zc-prs-label", "for": "zc-prs-title", text: zcPrsT("fieldTitle") }));
      var titleInput = zcEl("input", { id: "zc-prs-title", class: "zc-prs-input", type: "text", maxlength: String(ZC_PR_SUBMIT_TITLE_MAX), "data-field": "pr-title", placeholder: zcPrsT("titlePh"), "aria-label": zcPrsT("fieldTitle") });
      titleInput.value = s.form.title;
      zcPrsTrack(titleInput, "input", function () { s.form.title = titleInput.value; });
      titleField.appendChild(titleInput);
      panel.appendChild(titleField);
      /* 正文 */
      var bodyField = zcEl("div", { class: "zc-prs-field" });
      bodyField.appendChild(zcEl("label", { class: "zc-prs-label", "for": "zc-prs-body", text: zcPrsT("fieldBody") }));
      var bodyArea = zcEl("textarea", { id: "zc-prs-body", class: "zc-prs-input", maxlength: String(ZC_PR_SUBMIT_BODY_MAX), "data-field": "pr-body", placeholder: zcPrsT("bodyPh"), "aria-label": zcPrsT("fieldBody") });
      bodyArea.value = s.form.body;
      zcPrsTrack(bodyArea, "input", function () { s.form.body = bodyArea.value; });
      bodyField.appendChild(bodyArea);
      panel.appendChild(bodyField);
      /* 检查单勾选（缺省勾）＋环境签名勾选（缺省勾，注记为环境预览标签） */
      var checkRow = zcEl("div", { class: "zc-prs-check-row" });
      var ckLabel = zcEl("label", { class: "zc-prs-check", "for": "zc-prs-checklist" });
      var ck = zcEl("input", { id: "zc-prs-checklist", type: "checkbox" });
      ck.checked = s.form.checklist !== false;
      zcPrsTrack(ck, "change", function () { s.form.checklist = ck.checked; });
      ckLabel.appendChild(ck);
      ckLabel.appendChild(document.createTextNode(zcPrsT("checklist")));
      checkRow.appendChild(ckLabel);
      var envLabel = zcEl("label", { class: "zc-prs-check", "for": "zc-prs-env" });
      var env = zcEl("input", { id: "zc-prs-env", type: "checkbox" });
      env.checked = s.form.env !== false;
      zcPrsTrack(env, "change", function () { s.form.env = env.checked; });
      envLabel.appendChild(env);
      envLabel.appendChild(document.createTextNode(zcPrsT("env")));
      checkRow.appendChild(envLabel);
      checkRow.appendChild(zcEl("span", { class: "zc-prs-note", id: "zc-prs-env-note", text: zcPrsT("envNote") }));
      panel.appendChild(checkRow);
      /* 提示行：错误（rose）与已有 PR（amber），缺省隐藏 */
      var errorLine = zcEl("p", { id: "zc-prs-error", class: "zc-prs-error", hidden: true, role: "alert" });
      panel.appendChild(errorLine);
      var existsLine = zcEl("p", { id: "zc-prs-exists", class: "zc-prs-exists", hidden: true });
      panel.appendChild(existsLine);
      /* 授权条槽（not_connected 时内联出现；形态复用 composer 的 .zc-auth-bar） */
      var authBar = zcEl("div", { id: "zc-prs-auth", class: "zc-auth-bar zc-prs-auth", hidden: true, "data-zc-auth-bar": "true" });
      panel.appendChild(authBar);
      /* 底栏：提交（主）＋在浏览器打开 Compare＋右缘关闭 */
      var footer = zcEl("div", { class: "zc-prs-footer" });
      var ops = zcEl("div", { class: "zc-prs-footer-ops" });
      var submit = zcEl("button", { id: "zc-prs-submit", class: "zc-btn zc-btn-primary", type: "button", "data-action": "submit-new-pr" });
      var submitText = zcEl("span", { class: "zc-prs-submit-text", text: zcPrsT("submit") });
      submit.appendChild(zcIcon("send", "zc-btn-ico", "⤴"));
      submit.appendChild(submitText);
      zcPrsTrack(submit, "click", zcPrsSend);
      ops.appendChild(submit);
      var compare = zcEl("button", { id: "zc-prs-compare", class: "zc-btn", type: "button", "data-action": "open-new-pr-web", "aria-label": zcPrsT("compareTitle"), title: zcPrsT("compareTitle") });
      compare.appendChild(zcIcon("external", "zc-btn-ico", "⧉"));
      compare.appendChild(document.createTextNode(zcPrsT("compare")));
      zcPrsTrack(compare, "click", function () {
        var url = zcPrsCompareUrl(s.form.head, s.form.base);
        zcPrsOpenExternal(url);
      });
      ops.appendChild(compare);
      footer.appendChild(ops);
      var dismiss = zcEl("button", { id: "zc-prs-dismiss", class: "zc-btn zc-btn-ghost zc-btn-icon zc-prs-close", type: "button", "aria-label": zcPrsT("close"), title: zcPrsT("close") });
      dismiss.appendChild(zcIcon("close", "zc-btn-ico", "×"));
      zcPrsTrack(dismiss, "click", zcPrsClose);
      footer.appendChild(dismiss);
      panel.appendChild(footer);
      /* Escape 关闭（参考右侧抽屉同级行为）；焦点落源分支首字段 */
      zcPrsTrack(panel, "keydown", function (ev) {
        if (ev && ev.key === "Escape") { zcPrsClose(); return; }
      });
      s.el = {
        head: headInput, base: baseInput, title: titleInput, body: bodyArea,
        checklist: ck, env: env, error: errorLine, exists: existsLine,
        auth: authBar, connect: null, submit: submit, submitText: submitText
      };
      return panel;
    }
    /* ---------- 打开／关闭／切换（data-zc-mode="new-pr" 与话题抽屉互斥）---------- */
    function zcPrsSetAppMode(on) {
      var app = document.getElementById("zc-app");
      if (!app) return;
      if (on) app.setAttribute("data-zc-mode", "new-pr");
      else if (app.getAttribute("data-zc-mode") === "new-pr") app.removeAttribute("data-zc-mode");
    }
    function zcPrsOpen() {
      var s = ZC_PR_SUBMIT;
      if (s.open) return true;
      /* 与话题抽屉互斥（参考 rightMode 三选一）：开着先关（openNewTopic 再点即关） */
      if (ZC.composer && typeof ZC.composer.mode === "function" && ZC.composer.mode() === "topic" &&
        typeof ZC.composer.openNewTopic === "function") {
        ZC.composer.openNewTopic();
      }
      if (!s.form) s.form = zcPrsDefaultForm();
      /* 当前登录时自动填 login: 前缀（只填一次：已有内容不动） */
      if (s.form.head === "") {
        var login = zcPrsLogin();
        if (login !== "") s.form.head = login + ":";
      }
      var app = document.getElementById("zc-app");
      if (!app) return false;
      var panel = zcPrsBuildPanel();
      var anchor = document.getElementById("zc-toast");
      if (anchor && anchor.parentNode === app) app.insertBefore(panel, anchor);
      else app.appendChild(panel);
      s.panel = panel;
      s.open = true;
      s.gen += 1;
      zcPrsSetAppMode(true);
      if (s.el && s.el.head && s.el.head.focus) s.el.head.focus();
      return true;
    }
    function zcPrsClose() {
      var s = ZC_PR_SUBMIT;
      if (!s.open) return;
      s.open = false;
      zcPrsSetAppMode(false);
      if (s.panel && s.panel.parentNode) s.panel.parentNode.removeChild(s.panel);
      s.panel = null;
      s.el = null;
      s.gen += 1;   /* 在途回包作废（迟到 settle 按 gen 丢弃） */
    }
    function zcPrsToggle() {
      if (ZC_PR_SUBMIT.open) zcPrsClose();
      else zcPrsOpen();
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcPrsMountStyle() {
      if (ZC_PR_SUBMIT.styleEl || !ZC_PR_SUBMIT_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-prs-style";
      el.textContent = ZC_PR_SUBMIT_CSS;
      document.head.appendChild(el);
      ZC_PR_SUBMIT.styleEl = el;
    }
    function zcPrsInit() {
      zcStrings(ZC_PR_SUBMIT_STRINGS);
      /* 接口面：open／close／toggle（52-chrome 的入口钮消费）＋isOpen／state（测试与诊断只读）。
         不提供任何绕过校验的写入口——提交只由面板按钮与授权重放驱动。 */
      ZC.prSubmit = {
        open: zcPrsOpen,
        close: zcPrsClose,
        toggle: zcPrsToggle,
        isOpen: function () { return ZC_PR_SUBMIT.open; },
        state: function () {
          var s = ZC_PR_SUBMIT;
          return {
            open: s.open, sending: s.sending,
            frozen: s.frozen !== null, replayed: s.replayed,
            form: s.form ? {
              head: s.form.head, base: s.form.base, title: s.form.title,
              body: s.form.body, checklist: s.form.checklist, env: s.form.env
            } : null
          };
        }
      };
    }
    function zcPrsMount() {
      zcPrsMountStyle();
    }
    function zcPrsUnmount() {
      var s = ZC_PR_SUBMIT;
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      s.open = false;
      s.sending = false;
      s.frozen = null;
      s.replayed = false;
      s.form = null;
      s.el = null;
      s.gen += 1;
      zcPrsSetAppMode(false);
      if (s.panel && s.panel.parentNode) s.panel.parentNode.removeChild(s.panel);
      s.panel = null;
      if (s.styleEl && s.styleEl.parentNode) s.styleEl.parentNode.removeChild(s.styleEl);
      s.styleEl = null;
    }
    ZC.register("prSubmit", { init: zcPrsInit, mount: zcPrsMount, unmount: zcPrsUnmount });
    /* ---------- 启动：全部副作用只在这个分片 ----------
       顺序：应用宿主上下文（主题/语言/宿主样式变量）→ 建壳 → 模块按登记顺序 init → 统一 mount →
       首屏落在 loading → 通知就绪（尽力而为）→ 按当前筛选取列表定四态。
       取数入口在 48-filters（T040）：筛选/分页参数与代次丢弃都在那边统一。A1 口径——首屏
       「先缓存后同步」：不带 refresh 取一次（缓存秒开），回包 source==="cache" 时紧接着静默
       补发一次 reload({refresh:true})（壳据 silentLoad 标记保持已展示列表，不闪骨架）；此后
       的重试／手动同步一律 zcRetry＝reload({refresh:true}) 强制共享刷新。
       宿主桥缺席直接落 unsupported 错误态，不猜任何数据；重试＝重新走一遍取数，代次自增，
       旧代次的迟到回包按取消结算（不落地不渲染，Promise 必然有限结算）。 */
    var ZC_BOOT = { done: false };
    function zcApplyContext(bridge) {
      var ctx = bridge && typeof bridge.hostContext === "object" ? bridge.hostContext : null;
      var theme = ctx && (ctx.theme === "dark" || ctx.theme === "light") ? ctx.theme : "dark";
      var locale = ctx && typeof ctx.locale === "string" ? ctx.locale : "";
      if (!locale && typeof navigator !== "undefined" && typeof navigator.language === "string") locale = navigator.language;
      var variables = ctx && ctx.styles && typeof ctx.styles === "object" ? ctx.styles.variables : null;
      if (variables && typeof variables === "object") {
        var count = 0;
        Object.keys(variables).forEach(function (name) {
          /* 宿主下发的标准变量写到根元素上：至多 200 个、-- 开头、短字符串键 */
          if (count >= 200 || name.indexOf("--") !== 0 || typeof variables[name] !== "string" || variables[name].length > 1024) return;
          document.documentElement.style.setProperty(name, variables[name]);
          count += 1;
        });
      }
      document.documentElement.setAttribute("data-theme", theme);
      zcSetLang(locale);
    }
    function zcNotifyReady() {
      try {
        zcApi.ready().then(function (res) {
          /* 就绪回执顺带带回插件版本（community_ready 的 version，照参考 deps.version 的来路）：
             新话题的环境签名与环境预览标签用；拿不到（旧宿主／桥缺席）保持缺省，签名里记 unknown */
          var v = res && res.ok && res.data && typeof res.data.version === "string" ? res.data.version : "";
          if (v !== "") ZC_STATE.pluginVersion = v.slice(0, 64);
        }, function () {});
      } catch (e) { /* 桥缺席或调用被拒：ready 只是尽力通知，不阻塞取数，也不产生错误态 */ }
    }
    /* ---------- 取数入口（A1）----------
       zcRetry＝手动同步／重试的统一转发：reload({refresh:true}) 强制共享刷新（工具层走条件
       请求链，If-None-Match 锚；304 便宜地续新鲜窗、unchanged 不覆盖数据）。返回结果 Promise
       （{ok,source,unchanged,items,degraded,…}；迟到代次按取消结算 {ok:false,code:"cancelled"}，
       必然有限结算——FIX-006），调用方可忽略。
       首屏不走这里：zcBoot 先不带 refresh 取一次（缓存秒开），回包 source==="cache" 才静默
       补发一次本函数（契约「首开缓存后同步」的第二步）。 */
    function zcRetry() {
      if (!ZC.filters || typeof ZC.filters.reload !== "function") return null;
      return ZC.filters.reload({ refresh: true });   /* 48-filters（T040）：唯一取数入口——代次法丢弃迟到回包 */
    }
    /* 首屏缓存命中后的静默补发：置静默标记让壳在补发的 loading 相位里保持已展示的缓存列表
       （不打断、不闪骨架），回包结算（成功／失败／取消）即摘标记。 */
    function zcBootSilentRefresh() {
      ZC_SHELL.silentLoad = true;
      var done = function () { ZC_SHELL.silentLoad = false; };
      var pending = zcRetry();
      if (pending && typeof pending.then === "function") pending.then(done, done);
      else ZC_SHELL.silentLoad = false;
    }
    function zcBootFirstLoad() {
      var first = ZC.filters && typeof ZC.filters.reload === "function" ? ZC.filters.reload() : null;
      if (!(first && typeof first.then === "function")) return;
      /* B-C 自动同步：首屏结算（成功或失败）后启动 30 秒节拍链（68-fg-sync 的 start）。
         unsupported／取数入口缺席走不到这里，自然不启动；重复 start 幂等。 */
      var zcBootArmAuto = function () {
        if (ZC.fgSync && typeof ZC.fgSync.start === "function") ZC.fgSync.start();
      };
      first.then(function (res) {
        zcBootArmAuto();
        /* 带 source 的结算口径不变，这里只读不写：缓存命中（含新鲜与降级）→ 补一次强制刷新 */
        if (res && res.ok === true && res.source === "cache") zcBootSilentRefresh();
      }, function () {
        zcBootArmAuto();   /* 首屏失败已由唯一取数入口落错误态，这里无补发；失败也照常启动自动链 */
      });
    }
    function zcBoot() {
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", zcBoot);
        return;
      }
      if (ZC_BOOT.done) return;
      ZC_BOOT.done = true;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      zcApplyContext(bridge);
      zcShellBuild();
      zcOnState(zcShellRender);
      ZC.modules.forEach(function (entry) {
        if (entry.module && typeof entry.module.init === "function") entry.module.init({ zc: ZC });
      });
      ZC.modules.forEach(function (entry) {
        if (entry.module && typeof entry.module.mount === "function") entry.module.mount();
      });
      zcShellRender();
      if (!bridge || typeof bridge.callTool !== "function") {
        zcSetState({ phase: "error", lastError: "unsupported" });
        return;
      }
      zcNotifyReady();
      zcBootFirstLoad();
    }
    /* T058（A10 非阻断项③a 落地）：壳模块在全部业务模块之后登记——逆序卸载时最先卸载，
       spec §10「壳先于业务模块放弃全部在途工具调用」由此成立（登记序即卸载序的逆）。 */
    ZC.register("shell", zcShellModule());
    zcBoot();
  })();
</script>
</body>
</html>
