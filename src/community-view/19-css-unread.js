    /* ---------- 未读提醒样式（T066，纯 CSS 文本常量）----------
       分片序与 12–19 一族：CSS 作为文本常量携带，由 67-unread 模块在圆点首次出现时建 style
       元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重），卸载随 style 元素
       摘除——开关关闭（缺省）时本样式从不注入（零足迹）。颜色只引用 05-css-tokens 的
       --zc-* 族（零裸色），尺寸用 px 与相对单位，不写 font-family，不引入 z-index，
       零动画零 transition（减少动态效果降级规则已删——2026-12-18 裁定所有动画一律忽略该
       偏好）。圆点（.zc-unread-dot）挂在「未读提醒」开关节点内：
       焦点环与开关视觉态归 12-css-chrome。 */
    var ZC_UNREAD_CSS = [
      '.zc-unread-dot { display: inline-block; width: 8px; height: 8px; margin-left: 6px; border-radius: var(--zc-r-full); background: var(--zc-danger); flex: 0 0 auto; }',
      '.zc-chrome-row .zc-unread-dot { margin-left: 6px; }'
    ].join('\n');
