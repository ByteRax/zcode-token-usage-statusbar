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
