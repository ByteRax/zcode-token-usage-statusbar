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
