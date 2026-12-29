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
