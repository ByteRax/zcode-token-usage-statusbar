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
