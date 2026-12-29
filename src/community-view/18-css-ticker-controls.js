    /* ---------- 弹幕说明行与发弹幕行样式（照参考 b-meta／b-send-bar，纯 CSS 文本）----------
       分片序在 17-css-ticker 之后、20-i18n 之前：与 15-css-search／17-css-ticker 同一套做法——
       骨架守卫钉死整份文档恰好一个 style 段（10-css-shell 里已闭合），本分片把 CSS 作为文本
       常量携带，由 58-ticker-controls 模块挂载时建 style 元素写入（textContent 赋值，不走
       innerHTML；重复挂载先查重防重）。颜色只引用 05-css-tokens 的 --zc-cl-* 族，字号只用
       相对单位，不写 font-family，不引入 z-index，无位移动画（基础层全局禁过渡兜底）。
       版面：.zc-tcbar＝弹幕区说明行（左＝计数 hint＋上弹幕指引灰字；右＝速度四档组（选中
       黑白反转）＋暂停提示 pill：缺省灰／悬停驻停 amber，手动暂停只换文案不变色——参考仅
       悬停态 amber（L3218），C10 删去手动暂停的琥珀着色；折叠／暂停图标钮已撤，B3 2026-12-29，
       对应 pause↔play 图标互换规则一并删除）；#zc-qk-row＝发
       弹幕行（网格第 5 行，落位在 10-css-shell——弹幕区之后、主区之前；<520 收弹幕只藏弹幕
       区，本行保持可用）。 */
    var ZC_TICKER_CONTROLS_CSS = [
      '/* 说明行（挂 #zc-ticker 内、persist 标记；网格落位随宿主第 4 行） */',
      '.zc-tcbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 14px 2px; font-size: .848em; color: var(--zc-cl-fg-muted); flex-wrap: wrap; min-width: 0; }',
      '.zc-tc-meta-left { display: inline-flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 280px; flex-wrap: wrap; }',
      '.zc-tc-hint { display: inline-flex; align-items: center; gap: 5px; min-width: 0; white-space: nowrap; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-tc-hint-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
      '.zc-tc-guide { font-size: .981em; color: var(--zc-cl-fg-muted); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.zc-tc-meta-right { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }',
      '.zc-tc-btn { min-height: 24px; padding: 1px 7px; border-color: transparent; background: transparent; color: var(--zc-cl-fg-muted); font-size: .92em; }',
      '.zc-tc-btn:hover { background: var(--zc-cl-hover); color: var(--zc-cl-fg); }',
      '/* 速度四档组：内衬 2px 卡底容器，选中档黑白反转（primary-bg/fg）；速度恒可点（动画忽略减少动态效果，裁定同款） */',
      '.zc-tc-speed { font-size: .8em; font-weight: 500; font-variant-numeric: tabular-nums; height: 19px; min-height: 19px; padding: 0 6px; border-radius: 5px; border: none; }',
      '.zc-tc-speed:hover { color: var(--zc-cl-fg); background: var(--zc-cl-hover); }',
      '.zc-tc-speed[aria-pressed="true"] { background: var(--zc-cl-primary-bg); color: var(--zc-cl-primary-fg); font-weight: 500; }',
      '.zc-tc-speeds { display: inline-flex; align-items: center; gap: 1px; padding: 2px; border-radius: 7px; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-card); }',
      '/* 暂停提示 pill（缺省灰／悬停驻停 amber；手动暂停只换文案不着色，参考仅悬停态 amber） */',
      '.zc-tc-pause-pill { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-card); color: var(--zc-cl-fg-muted); font-size: .8em; white-space: nowrap; flex-shrink: 0; }',
      '.zc-tc-pause-pill.is-hover { border-color: var(--zc-cl-amber-border); background: var(--zc-cl-amber-bg); color: var(--zc-cl-amber-fg); }',
      '/* 发弹幕行（#zc-quick 内，网格第 5 行；绑定控件长在这一行自己身上） */',
      '#zc-qk-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 4px 14px 7px; background: transparent; border: 0; min-width: 0; }',
      '.zc-qk-input { flex: 1 1 140px; min-width: 0; height: 26px; min-height: 26px; padding: 0 10px; font: inherit; font-size: .896em; color: var(--zc-cl-fg); background: var(--zc-cl-bg-card); border: 1px solid var(--zc-cl-border); border-radius: 7px; transition: border-color .12s ease, background-color .12s ease; }',
      '.zc-qk-input::placeholder { color: var(--zc-cl-fg-muted); }',
      '.zc-qk-input:hover { border-color: var(--zc-cl-border-strong); }',
      '.zc-qk-input:focus-visible { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-bg-elev); outline: none; }',
      '.zc-qk-send { height: 26px; min-height: 26px; padding: 0 10px; font-size: .88em; }',
      '.zc-qk-send-ico { width: .9em; height: .9em; }',
      '.zc-qk-reason { color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-sm); }',
      '.zc-qk .zc-btn:disabled { color: var(--zc-disabled); }',
      '.zc-qk-bind { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin-left: auto; color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-sm); }',
      '.zc-qk-bind .zc-btn { min-height: 24px; padding: 1px 7px; border-color: transparent; background: transparent; color: var(--zc-cl-fg-muted); font-size: var(--zc-fs-sm); }',
      '.zc-qk-bind .zc-btn:hover { background: var(--zc-cl-hover); color: var(--zc-cl-fg); }',
      '.zc-qk-issue { width: 88px; min-height: 26px; padding: 2px 8px; font: inherit; color: var(--zc-cl-fg); background: var(--zc-cl-bg-card); border: 1px solid var(--zc-cl-border); border-radius: 7px; }',
      '.zc-qk-issue:focus-visible { border-color: var(--zc-cl-border-strong); outline: none; }',
      '.zc-qk-bound { max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '/* 快捷建话题行不在本分片：它挂在左列 #zc-list 内的 #zc-quick-topic（54-list 建宿主），样式单一来源＝14-css-composer（参考恒显该行） */',
      '@container zc-shell (max-width: 519px) { .zc-qk-bind { margin-left: 0; flex-basis: 100%; } }'
    ].join("\n");
