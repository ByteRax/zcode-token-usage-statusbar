    /* ---------- 弹幕区样式（照参考 b-wrap 跑马灯，纯 CSS 文本）----------
       分片序在 15-css-search 之后、20-i18n 之前：与 15-css-search 同一套做法——骨架守卫钉死整份
       文档恰好一个 style 段（10-css-shell 里已闭合），所以本分片把 CSS 作为文本常量携带，由
       57-ticker 模块挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重
       防重）。颜色只引用 05-css-tokens 的 --zc-cl-* 族，字号只用相对单位，不写 font-family，
       不引入 z-index。滚动全部走 CSS 无限关键帧（translate3d 0→-50%，池复制两份无缝循环，
       参考 ag-cl-marquee-track 同款）：动画只在宿主带 is-live 时起（57-ticker 的播放态统一
       写这一个 class），is-frozen／lane:hover 是 animation-play-state: paused 的软暂停
       （原地驻停），摘 is-live 即硬停归零（参考 data-cl-paused 语义）；--zc-b-dur 只装基准
       时长（速度走 WAAPI playbackRate，见 57-ticker 的 C11）。弹幕动画忽略系统减少动态效果
       （2026-12-18 站长裁定；参考在 reduce 下是暂停的（CL L5046–5053、L8466/8474/8491/9737），
       本插件按裁定照常滚动，详见 57-ticker）。
       版面：#zc-ticker 槽位是网格第 4 行（10-css-shell 落位）＝22px 网格线底的 stage：两条
       lane（每条 32px）居中，两侧 28px 渐隐由轨道的 ::before/::after 画；芯片 .zc-b-bubble＝
       头像 18＋[#n] 等宽徽标＋作者＋OWNER 徽标＋单行省略文本＋尾部 dock；dock（C06，参考
       L3360–3362 同款）默认 display:none、气泡 hover 才显形，内装「外链图标 #n」reply-pill；
       发射弹幕 is-danmaku-shot 高亮（参考同款：实线描边＋hover 底），克隆半份 is-clone
       关指针且不带 dock。 */
    var ZC_TICKER_CSS = [
      '/* 宿主只做定位与网格线底（块流堆叠说明行与轨道；display 不在此声明——<520 收弹幕的',
      '   display:none 写在 10-css-shell，同特异度下后注入的本分片会盖掉它） */',
      '#zc-ticker { position: relative; background-color: var(--zc-cl-bg-stage); background-image: linear-gradient(to right, var(--zc-cl-grid-line) 1px, transparent 1px), linear-gradient(to bottom, var(--zc-cl-grid-line) 1px, transparent 1px); background-size: 22px 22px; border-bottom: 1px solid var(--zc-cl-divider); min-width: 0; overflow: hidden; }',
      '.zc-ticker-track { position: relative; display: flex; flex-direction: column; gap: 5px; padding: 4px 0 6px; overflow: hidden; flex: 0 0 auto; }',
      '/* 两侧 28px 渐隐（贴在轨道上，不挡点击：pointer-events none） */',
      '.zc-ticker-track::before, .zc-ticker-track::after { content: ""; position: absolute; top: 0; bottom: 0; width: 28px; pointer-events: none; }',
      '.zc-ticker-track::before { left: 0; background: linear-gradient(to right, var(--zc-cl-bg-stage), transparent); }',
      '.zc-ticker-track::after { right: 0; background: linear-gradient(to left, var(--zc-cl-bg-stage), transparent); }',
      '.zc-ticker-lane { position: relative; height: 32px; display: flex; align-items: center; overflow: hidden; min-width: 0; }',
      '/* marquee 轨：内容复制两份无缝循环；基态动画关闭（未挂 is-live 时静止在起点），',
      '   播放态由宿主 class 单点驱动；慢道 delay -6s 与正道错峰（参考同款） */',
      '.zc-b-track { display: inline-flex; align-items: center; gap: 8px; padding-left: 14px; width: max-content; contain: layout style; animation: none; }',
      '#zc-ticker.is-live .zc-b-track { will-change: transform; backface-visibility: hidden; transform: translate3d(0, 0, 0); animation: zc-ticker-marquee var(--zc-b-dur, 42s) linear infinite; }',
      '.zc-ticker-lane.is-slow .zc-b-track { animation-delay: -6s; }',
      '/* 悬停软暂停（原地驻停）：宿主级 is-frozen（58 的 mouseenter/mouseleave）与 lane:hover 双通道 */',
      '#zc-ticker.is-frozen .zc-b-track, .zc-ticker-lane:hover .zc-b-track { animation-play-state: paused; }',
      '@keyframes zc-ticker-marquee { 0% { transform: translate3d(0, 0, 0); } 100% { transform: translate3d(-50%, 0, 0); } }',
      '/* 弹幕芯片：头像＋[#n] 等宽徽标＋作者＋OWNER 徽标＋单行省略文本（≤240px）＋尾部 dock；静态排在轨上随轨滚动 */',
      '.zc-b-bubble { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px 0 6px; border-radius: var(--zc-r-full); border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-card); color: var(--zc-cl-fg); white-space: nowrap; cursor: pointer; box-shadow: none; flex-shrink: 0; transition: border-color .12s ease, background-color .12s ease; }',
      '.zc-b-bubble:hover { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-surface-hover); }',
      '.zc-b-bubble:focus-visible { outline: 2px solid var(--zc-focus); outline-offset: 1px; }',
      '/* 尾部 dock（C06，参考 L3360–3362 同款）：默认隐藏、气泡 hover 显形；内装「外链图标 #n」pill＝在浏览器打开该楼层 */',
      '.zc-b-dock { display: none; align-items: center; gap: 4px; margin-left: 2px; padding-left: 6px; border-left: 1px solid var(--zc-cl-divider); }',
      '.zc-b-bubble:hover .zc-b-dock { display: inline-flex; }',
      '.zc-b-reply-pill { appearance: none; display: inline-flex; align-items: center; gap: 3px; height: 22px; padding: 0 7px; border-radius: 6px; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-bg-elev); color: var(--zc-cl-fg-2); font-size: .8em; font-weight: 500; line-height: 1; white-space: nowrap; flex-shrink: 0; cursor: pointer; }',
      '.zc-b-reply-pill:hover { border-color: var(--zc-cl-border-strong); background: var(--zc-cl-surface-hover); color: var(--zc-cl-fg); }',
      '.zc-b-dock-ico { width: .83em; height: .83em; }',
      '/* 发射弹幕高亮与克隆半份（参考 is-fresh／is-danmaku-shot 同款；克隆关指针、不吃 hover、不带 dock） */',
      '.zc-b-bubble.is-fresh { border-color: var(--zc-cl-emerald-border); }',
      '.zc-b-bubble.is-danmaku-shot { border-color: var(--zc-cl-fg); background: var(--zc-cl-surface-hover); }',
      '.zc-b-bubble.is-clone { cursor: default; }',
      '.zc-b-bubble.is-clone:hover { border-color: var(--zc-cl-border); background: var(--zc-cl-bg-card); }',
      '/* 头像 18：六色轮盘底（--zc-cl-avatar-N）＋首字母兜底；可信主机的头像图直接覆盖其上 */',
      '.zc-avatar { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; font-size: .688em; font-weight: 500; letter-spacing: -.02em; flex-shrink: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--zc-cl-text) 16%, transparent); background: var(--zc-cl-bg-elev); color: var(--zc-cl-bg-page); line-height: 1; user-select: none; }',
      '.zc-avatar.is-av-1 { background: var(--zc-cl-avatar-1); }',
      '.zc-avatar.is-av-2 { background: var(--zc-cl-avatar-2); }',
      '.zc-avatar.is-av-3 { background: var(--zc-cl-avatar-3); }',
      '.zc-avatar.is-av-4 { background: var(--zc-cl-avatar-4); }',
      '.zc-avatar.is-av-5 { background: var(--zc-cl-avatar-5); }',
      '.zc-avatar.is-av-6 { background: var(--zc-cl-avatar-6); }',
      '.zc-avatar-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 50%; display: block; }',
      '/* [#n] 等宽徽标与「作者」徽标（tone 随开合/合并/关闭/草稿） */',
      '.zc-b-badge { display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 6px; border-radius: var(--zc-r-full); font-size: .8em; font-weight: 500; line-height: 1; white-space: nowrap; flex-shrink: 0; border: 1px solid var(--zc-cl-border); background: var(--zc-cl-surface); color: var(--zc-cl-fg-2); }',
      '.zc-b-badge.is-mono { font-family: var(--font-mono, ui-monospace, monospace); }',
      '.zc-b-badge.is-emerald { background: var(--zc-cl-emerald-bg); border-color: var(--zc-cl-emerald-border); color: var(--zc-cl-emerald-fg); }',
      '.zc-b-badge.is-violet { background: var(--zc-cl-violet-bg); border-color: var(--zc-cl-violet-border); color: var(--zc-cl-violet-fg); }',
      '.zc-b-badge.is-rose { background: var(--zc-cl-rose-bg); border-color: var(--zc-cl-rose-border); color: var(--zc-cl-rose-fg); }',
      '.zc-b-badge.is-muted { background: var(--zc-cl-muted-bg); border-color: var(--zc-cl-muted-border); color: var(--zc-cl-fg-muted); }',
      '.zc-b-badge.is-owner { background: var(--zc-cl-owner-bg); border-color: var(--zc-cl-owner-border); color: var(--zc-cl-owner-fg); }',
      '.zc-b-badge-ico { width: .83em; height: .83em; }',
      '.zc-b-user { font-size: .88em; font-weight: 500; color: var(--zc-cl-fg); white-space: nowrap; flex-shrink: 0; }',
      '.zc-b-text { font-size: .904em; color: var(--zc-cl-fg-2); max-width: 240px; overflow: hidden; text-overflow: ellipsis; }'
    ].join("\n");
