    /* ---------- 展开阅读样式（T070，纯 CSS 文本）----------
       分片序与 12–19 一样在骨架 style 段闭合之后：CSS 作为文本常量携带，由 71-reading 模块
       挂载时建 style 元素写入（textContent 赋值，不走 innerHTML；重复挂载先查重防重）。
       能力差异（T070 核对结论，代码侧记录）：宿主未给扩展视图提供最大化／setViewSize 类 API
       （extensionViewPage 恒 displayMode:"fullscreen"、onrequestdisplaymode 恒回 fullscreen；
       插件 iframe 的 sandbox 属性无 allowfullscreen、Permissions Policy 只可能放行
       camera/microphone/geolocation/clipboardWrite，Element.requestFullscreen 被策略拦），
       所以「展开阅读」只在视图文档内部收窄噪声区：全部规则挂在 #zc-app[data-zc-reading="on"]
       作用域上，绝不向宿主聊天主视图插入节点或覆盖层级（视图页与宿主页无任何 DOM 通道）。
       收起面：公告、搜索／分类、双轨动态、快捷输入、列表栏、分隔条、折叠态「返回列表」按钮、
       工具栏次要按钮（我的参与／新话题／同步）；保留：标题与同步状态 pill、设置齿轮、详情、
       回复编辑器、toast／dialog。详情占满：整页是 .zc-app 的两列网格（SPEC2 §3，hub／quick 槽位
       display:contents），阅读态让详情与编辑器横跨两列（单列档本就通栏）；发弹幕行与快捷建话题行
       随列表一起收起。入口＝OP 卡状态行的「展开阅读」图标钮（#zc-reading-open，59-detail 渲染）。
       颜色零字面量（强调态只引用 05-css-tokens 的 --zc-* 族），字号只用相对单位，
       不写 font-family，不引入 z-index，零动画零 transition（不含任何系统「减少动态效果」
       判定，裁定同款）。 */
    var ZC_READING_CSS = [
      '#zc-app[data-zc-reading="on"] #zc-banner, #zc-app[data-zc-reading="on"] #zc-filters, #zc-app[data-zc-reading="on"] #zc-ticker, #zc-app[data-zc-reading="on"] #zc-qk-row, #zc-app[data-zc-reading="on"] #zc-quick .zc-quick, #zc-app[data-zc-reading="on"] #zc-list { display: none; }',
      '#zc-app[data-zc-reading="on"] #zc-detail { grid-column: 1 / -1; }',
      '#zc-app[data-zc-reading="on"] #zc-composer { grid-column: 1 / -1; }',
      '#zc-app[data-zc-reading="on"] #zc-mine-btn, #zc-app[data-zc-reading="on"] #zc-new-topic, #zc-app[data-zc-reading="on"] #zc-sync-btn { display: none; }'
    ].join("\n");
