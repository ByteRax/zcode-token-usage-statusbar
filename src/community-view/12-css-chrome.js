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
