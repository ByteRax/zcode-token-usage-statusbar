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
