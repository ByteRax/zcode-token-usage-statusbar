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
