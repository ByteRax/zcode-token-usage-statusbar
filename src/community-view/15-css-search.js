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
