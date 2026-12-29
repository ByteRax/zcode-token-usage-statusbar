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
