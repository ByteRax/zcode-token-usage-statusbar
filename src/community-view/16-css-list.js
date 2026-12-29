    /* ---------- 话题列表样式（T042，纯 CSS 文本）----------
       分片序在 15-css-search 之后、20-i18n 之前：骨架守卫钉死整份文档恰好一个 style 段
       （10-css-shell 里已闭合），所以本分片把 CSS 作为文本常量携带，由 54-list 模块挂载时建
       style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       布局照参考整页左列（SPEC2 §4.5）：面板头 sticky 顶在列表滚动区上＋话题卡片
       （首行 tone 图标＋#n＋状态徽标＋置顶＋相对时间；标题两行截断；元信息行＝头像＋作者＋
       标签芯片＋评论数胶囊）＋加载更多宽按钮。#zc-list 本身是纵向 flex 容器（参考
       .ag-cl-thread-list 同款）：卡片是 <button>，外层 display 恒为 inline-block，放在块容器里
       会按内容收缩成参差宽度（2026-12-28 真机：短标题卡只占半列），做了 flex 项目才撑满列宽；
       参考容器的 gap: 6px 与 padding: 8px 9px 14px 在这里映射成卡片外边距（相邻卡 6px、
       首卡上 8px、末卡下 14px、左右 9px）。颜色只引用 05-css-tokens 的 --zc-cl-*／--zc-*
       族（颜色字面量只许出现在 var() 回退位），字号只用相对单位，不写 font-family，
       z-index 只有吸顶组 .zc-list-sticky 一处（面板头与快捷建话题行同组吸顶；组与卡片都是
       定位元素，同层级时按 DOM 序后画的卡片会盖住它；参考把面板头放在滚动区外没有这个问题，
       这里只能靠层级）；标签芯片颜色是运行期数据（内联 --zc-label-color 变量），
       CSS 端用 color-mix 上底与描边。is-fresh 翡翠描边标记本会话新发／新回帖（54 分片
       ZC.list.markFresh 登记的集合）；减少动态效果降级块已删（2026-12-18 裁定：所有动画
       一律忽略该偏好）。本分片同时承载列表／详情共用的基元
       （.zc-avatar／.zc-badge／.zc-label-chip／.zc-branch-chip／.zc-tone-*／.zc-ico）：
       list 模块登记序在 detail 之前，其样式元素先落 head，后挂的分片可安全叠加。 */
    var ZC_LIST_CSS = [
      /* ---------- 共用基元：头像／徽标／芯片／tone（参考 §15.2 同款）---------- */
      '.zc-ico { display: inline-block; flex-shrink: 0; width: 1em; height: 1em; vertical-align: middle; }',
      '.zc-avatar { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; font-size: .688em; font-weight: 500; letter-spacing: -.02em; flex-shrink: 0; overflow: hidden; border: 1px solid var(--zc-cl-border-strong, var(--zc-border-strong)); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg); }',
      '.zc-avatar.is-md { width: 24px; height: 24px; font-size: .784em; }',
      '.zc-avatar-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 50%; display: block; }',
      '.zc-avatar-fallback { line-height: 1; user-select: none; }',
      '.zc-avatar-sw0 { background: var(--zc-cl-emerald-bg); color: var(--zc-cl-emerald-fg); }',
      '.zc-avatar-sw1 { background: var(--zc-cl-violet-bg); color: var(--zc-cl-violet-fg); }',
      '.zc-avatar-sw2 { background: var(--zc-cl-rose-bg); color: var(--zc-cl-rose-fg); }',
      '.zc-avatar-sw3 { background: var(--zc-cl-amber-bg); color: var(--zc-cl-amber-fg); }',
      '.zc-avatar-sw4 { background: var(--zc-cl-blue-bg); color: var(--zc-cl-blue-fg); }',
      '.zc-avatar-sw5 { background: var(--zc-cl-muted-bg); color: var(--zc-cl-fg-muted); }',
      '.zc-badge { display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 6px; border-radius: var(--zc-r-full); font-size: .8em; font-weight: 500; line-height: 1; white-space: nowrap; flex-shrink: 0; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg-2); }',
      '.zc-badge.is-emerald { background: var(--zc-cl-emerald-bg); border-color: var(--zc-cl-emerald-border); color: var(--zc-cl-emerald-fg); }',
      '.zc-badge.is-violet { background: var(--zc-cl-violet-bg); border-color: var(--zc-cl-violet-border); color: var(--zc-cl-violet-fg); }',
      '.zc-badge.is-rose { background: var(--zc-cl-rose-bg); border-color: var(--zc-cl-rose-border); color: var(--zc-cl-rose-fg); }',
      '.zc-badge.is-amber { background: var(--zc-cl-amber-bg); border-color: var(--zc-cl-amber-border); color: var(--zc-cl-amber-fg); }',
      '.zc-badge.is-blue { background: var(--zc-cl-blue-bg); border-color: var(--zc-cl-blue-border); color: var(--zc-cl-blue-fg); }',
      '.zc-badge.is-muted { background: var(--zc-cl-muted-bg); border-color: var(--zc-cl-muted-border); color: var(--zc-cl-fg-muted); }',
      '.zc-badge.is-owner { background: var(--zc-cl-owner-bg); border-color: var(--zc-cl-owner-border); color: var(--zc-cl-owner-fg); font-weight: 500; }',
      '.zc-badge.is-mono { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }',
      '.zc-badge .zc-badge-ico, .zc-comment-count .zc-badge-ico { width: 10px; height: 10px; }',
      '.zc-tone-emerald { color: var(--zc-cl-emerald-fg); }',
      '.zc-tone-violet { color: var(--zc-cl-violet-fg); }',
      '.zc-tone-rose { color: var(--zc-cl-rose-fg); }',
      '.zc-tone-muted { color: var(--zc-cl-fg-muted); }',
      '.zc-label-chip { display: inline-flex; align-items: center; height: 17px; padding: 0 6px; border-radius: var(--zc-r-full); font-size: .784em; font-weight: 500; line-height: 1; white-space: nowrap; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg-2); max-width: 112px; overflow: hidden; text-overflow: ellipsis; flex-shrink: 0; }',
      '.zc-label-chip[style] { background: color-mix(in srgb, var(--zc-label-color) 16%, transparent); border-color: color-mix(in srgb, var(--zc-label-color) 42%, transparent); }',
      '.zc-branch-chip { display: inline-flex; align-items: center; gap: 3px; height: 17px; padding: 0 6px; border-radius: var(--zc-r-sm); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-inset); color: var(--zc-cl-fg-muted); font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .784em; max-width: 165px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.zc-x-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 24px; min-width: 26px; min-height: 24px; padding: 0; border-radius: var(--zc-r-md); border: 1px solid var(--zc-cl-x-btn-border); background: var(--zc-cl-x-btn-bg); color: var(--zc-cl-x-btn-fg); cursor: pointer; flex-shrink: 0; outline: none; box-shadow: none; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease; }',
      '.zc-x-btn:hover { background: var(--zc-cl-x-btn-hover-bg); border-color: var(--zc-cl-x-btn-hover-border); color: var(--zc-cl-x-btn-hover-fg); }',
      '.zc-x-btn:active { transform: scale(.97); }',
      /* ---------- 面板头（sticky 顶部，随列表滚动区收起）---------- */
      /* 吸顶组（2026-12-29 真机量测后的定案）：面板头与快捷建话题行同在一个 sticky 容器里，卡片从其下
         滚过；组整体吸顶，不依赖面板头的精确高度。本分片唯一一处 z-index 就在这里（卡片与吸顶组都是
         定位元素，同层级时按 DOM 序后画的卡片会盖住它）。 */
      '.zc-list-sticky { position: sticky; top: 0; z-index: 1; display: flex; flex-direction: column; flex-shrink: 0; background: var(--zc-cl-surface); }',
      '.zc-pane-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--zc-cl-divider); background: var(--zc-cl-surface); min-height: 38px; flex-shrink: 0; flex-wrap: wrap; }',
      '.zc-pane-title { display: inline-flex; align-items: center; gap: 6px; font-size: .944em; font-weight: 500; color: var(--zc-cl-fg); white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
      '.zc-pane-head-right { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }',
      '.zc-collapse-left-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border-radius: var(--zc-r-md); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); cursor: pointer; flex-shrink: 0; outline: none; box-shadow: none; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 110ms cubic-bezier(0.22, 1, 0.36, 1); }',
      '.zc-collapse-left-btn:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-collapse-left-btn:focus-visible { border-color: var(--zc-cl-border-strong); }',
      '.zc-collapse-left-btn:active { transform: scale(.89); }',
      /* ---------- C22 快捷建话题行宿主 #zc-quick-topic（本模块建在面板头之后、卡片之前；60 往里渲染）----------
         参考里这条横条在左列内部、面板头之下（CL L13083–13137），与面板头同为 sticky：top＝面板头高度
         （38px），层级同面板头（此处允许的 z-index:1）；垫 surface 底与分隔线，卡片从其下滚过不透底。 */
      '#zc-quick > .zc-quick { display: none; }',
      '#zc-list #zc-quick-topic .zc-quick { flex-shrink: 0; background: var(--zc-cl-surface); border-bottom: 1px solid var(--zc-cl-divider); }',
      /* ---------- P2-8 本地搜索无匹配空态卡（参考 state-card 同构：图标＋标题＋副文＋重置钮）---------- */
      '.zc-list-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 18px 12px 6px; text-align: center; }',
      '.zc-list-empty-title { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: .944em; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-list-empty-title .zc-list-empty-ico { width: 1em; height: 1em; }',
      '.zc-list-empty-sub { margin: 0; font-size: .848em; color: var(--zc-cl-fg-muted); }',
      /* ---------- 列表与卡片 ---------- */
      '#zc-list { background: var(--zc-cl-surface); display: flex; flex-direction: column; }',
      '.zc-thread-card { position: relative; display: flex; flex-direction: column; gap: 5px; margin: 0 9px; padding: 9px 10px 9px 12px; border-radius: 9px; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-card); color: var(--zc-cl-fg); cursor: pointer; text-align: left; outline: none; transition: background-color 120ms ease, border-color 120ms ease; font-size: inherit; }',
      '.zc-thread-card:first-of-type { margin-top: 8px; }',
      '.zc-thread-card + .zc-thread-card { margin-top: 6px; }',
      '.zc-thread-card:last-child { margin-bottom: 14px; }',
      '.zc-thread-card:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); }',
      '.zc-thread-card:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: -2px; }',
      '.zc-thread-card[aria-current="true"] { background: var(--zc-cl-selected-bg); border-color: var(--zc-cl-border-strong); box-shadow: inset 3px 0 0 var(--zc-cl-accent-bar); }',
      '.zc-thread-card.is-fresh { border-color: var(--zc-cl-emerald-border); }',
      '.zc-thread-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }',
      '.zc-thread-id-row { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex-wrap: wrap; }',
      '.zc-thread-num { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: .88em; font-weight: 500; color: var(--zc-cl-fg-2); }',
      '.zc-thread-time { font-size: .816em; color: var(--zc-cl-fg-muted); white-space: nowrap; flex-shrink: 0; }',
      '.zc-thread-title { font-size: .976em; font-weight: 500; color: var(--zc-cl-fg); line-height: 1.38; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }',
      '.zc-thread-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; margin-top: 1px; }',
      '.zc-thread-meta-left { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex-wrap: wrap; }',
      '.zc-thread-author { font-size: .848em; color: var(--zc-cl-fg-muted); max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.zc-comment-count { display: inline-flex; align-items: center; gap: 3px; font-size: .832em; color: var(--zc-cl-fg-muted); white-space: nowrap; flex-shrink: 0; padding: 1px 6px; border-radius: var(--zc-r-full); background: var(--zc-cl-inset); border: 1px solid var(--zc-cl-divider); }',
      '.zc-card-fav { display: inline-flex; color: var(--zc-cl-amber-fg); flex-shrink: 0; }',
      '.zc-card-fav .zc-icon, .zc-card-fav .zc-ico { width: 10px; height: 10px; }',
      /* ---------- 加载更多／尾部提示 ---------- */
      '.zc-load-more-btn { width: 100%; margin-top: 4px; height: 30px; justify-content: center; border: 1px solid var(--zc-cl-border); border-radius: var(--zc-r-md); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-weight: 500; font-size: .912em; }',
      '.zc-load-more-btn:hover { background: var(--zc-cl-surface-hover); border-color: var(--zc-cl-border-strong); color: var(--zc-cl-fg); }',
      '.zc-list-tail { margin: 8px 9px 0; padding: 2px 4px 14px; display: flex; flex-direction: column; gap: 6px; align-items: stretch; color: var(--zc-cl-fg-muted); font-size: .848em; text-align: center; }',
      '.zc-list-flag { padding: 0; border: 0; background: transparent; color: var(--zc-cl-fg-muted); text-align: center; }'
    ].join("\n");
