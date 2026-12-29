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
