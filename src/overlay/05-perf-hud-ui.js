  /* ---------- RaxBox Performance 2.0 · HUD V4.4 Turn Lens Compact 浮层内容 ----------
   * HUD 是速度格 tooltip 的内容：装进既有 .tip / tpsTip 容器，复用它们的悬停门槛、走廊保活、
   * 外点收起、Escape、定位与代际清理——不新建 body 级浮层根，不另起一套交互状态机。固定（pin）
   * 只做一件事：让既有收起链在「指针移开／失焦／窗口失焦」时不收（tip.__zuHudPinned）。
   * V4.4（Turn Lens Compact，specs/raxbox-performance.md §4–§22）：四区信息架构——顶部摘要、
   * 趋势图（每点一轮，最近/今天/7天/30天四档）、图例（精致微图元＋模型 chips）、本轮耗时。
   * 主图视觉＝保形平滑曲线（Fritsch–Carlson，core 出控制点）＋纵向渐变面积（0.24→0）＋模型
   * 身份色点（混合轮分段比例环）＋内嵌请求量微柱（绘图区内部底部，不占独立区）＋窗口均速
   * 虚线与轻参考线；极值须线不存在（§12 明确退役，纵轴不受轮内极值影响）。
   * Hover Lens：悬停零点击看轮内逐次波动（非交互覆盖层，不拦截指针、不重建主图）；点击多
   * 请求轮进入逐次下钻，再点请求锁定，Esc 先解锁再退下钻。悬停只改盖在折线上的少量元素，
   * 不重建 SVG、不重建浮层 DOM；指针移动合并到 requestAnimationFrame，命中序号不变不重算。
   * 本分片顶层零副作用；DOM 只在显式调用的函数里碰。颜色一律语义 Token 包装（模型身份色是
   * V3 调色板给的值，经 DOM API 写进行内样式）、字号走 Token 或 --ui-font-size 派生，SVG 用
   * createElementNS 建（源码里不写 svg 起始标签字面量——UI 棘轮按行计数，图标走 ZU_ICONS）。
   * V4.6（Compact 紧凑化，specs/raxbox-performance.md §8 V4.6）：外层 760×400 按视口四档、字号在 HUD 根上收一档、统计行与内容区
   * 定高（各状态同尺寸）、模型名与图例 chip 智能中间省略（zuHudFitName）、柱状图标签可叠排、绘图区顶部留白按真实高度换算。 */
  function zuHudEsc(s) { return zuEsc(s == null ? "" : s, { gt: true, quote: true }); }
  function zuHudCss() {
    var dim = "var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))", border = "var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)))";
    var bg = "var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717))", focus = "var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff))";
    var surface = "var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.06)))";
    return "<style>" +
      /* V4.6 紧凑化：双栏默认 760×400 CSS px，按视口分四档（≥1600 → 800×420；1280–1599 → 760×400；1024–1279 → 720×380；
       * 800–1023 → 680×360；更窄＝视口减 24px 边距），固定与未固定同宽。宽与双栏内容区高都是浮层上的自定义属性
       * （--zu-hud-w／--zu-hud-split-h／--zu-hud-split-min），内部各层只引用、不各写一套数；定位函数 zuHudPlace 按计算样式读
       * 同一份（样式与 JS 不各维护一套数）。最大高度不写死：定位函数按锚点上下可用空间写进 --zu-hud-max-h（没写过时仍是整视口）。
       * 三级高度策略（V4.7）：普通档 → 低高度档（data-zu-hud-low：说明行收起、双栏按剩余高度伸缩）→ 极低高度档（再加
       * data-zu-hud-min：浮层只占锚点一侧的可用高、主体内部滚动、标题栏吸顶）。 */
      ".tip:has(.zu-perf-hud){--zu-hud-w:760px;--zu-hud-split-h:225px;--zu-hud-split-min:150px;box-sizing:border-box;width:min(var(--zu-hud-w),calc(100vw - 24px))!important;max-width:min(var(--zu-hud-w),calc(100vw - 24px))!important;max-height:var(--zu-hud-max-h,calc(100vh - 12px))!important;overflow:hidden!important}" +
      "@media (min-width:1600px){.tip:has(.zu-perf-hud){--zu-hud-w:800px;--zu-hud-split-h:245px}}" +
      "@media (max-width:1279px){.tip:has(.zu-perf-hud){--zu-hud-w:720px;--zu-hud-split-h:205px}}" +
      "@media (max-width:1023px){.tip:has(.zu-perf-hud){--zu-hud-w:680px;--zu-hud-split-h:185px}}" +
      /* 浮层里包着 HUD 的tbody 带旧规则「最高 60vh、自己滚、常留滚动条槽」：矮窗口里它在里头一滚，底部耗时行就被藏掉；
       * 平时还在右侧白留一条滚动条槽（内容宽少 11px）。HUD 的高度与裁切由上面的 max-height 统一管，这里关掉它。 */
      ".tip:has(.zu-perf-hud) .tbody{max-height:none!important;overflow:visible!important;scrollbar-gutter:auto!important}" +
      /* V4.6 紧凑字号：在 HUD 根上把字号 Token 收一档（正文 12、说明 11、图表标签 10.5、标题 13，都从宿主 --ui-font-size 派生，
       * 用户改界面字号时同比跟随）；只在 .zu-perf-hud 作用域内生效，额度、Token、上下文、Git 等其它浮层与 body 级气泡不受影响。
       * V4.7 可读性下限：宿主字号调得比 13px 还小时，辅助文字不再跟着缩到 9px 以下（标签／说明 ≥10px、正文与模型名 ≥11px、标题 ≥12px、
       * 主值 ≥21px、统计数字 ≥14px）；往大调不设上限，照常跟随。 */
      ".zu-perf-hud{--zu-ui-fs-2xs:max(9px,calc(var(--ui-font-size,14px) - 4.5px));--zu-ui-fs-xs:max(10px,calc(var(--ui-font-size,14px) * 0.75));--zu-ui-fs-sm:max(10px,calc(var(--ui-font-size,14px) - 3px));--zu-ui-fs-caption:max(10.5px,calc(var(--ui-font-size,14px) - 2.5px));--zu-ui-fs-base:max(11px,calc(var(--ui-font-size,14px) - 2px));--zu-ui-fs-lg:max(12px,calc(var(--ui-font-size,14px) - 1px));--zu-ui-fs-xl:max(12px,calc(var(--ui-font-size,14px) - 1px));white-space:normal;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));line-height:1.33;font-size:var(--zu-ui-fs-base);padding-top:5px;font-variant-numeric:tabular-nums;display:flex;flex-direction:column;min-height:0;container-type:inline-size;container-name:zuhud}" +
      ".zu-perf-hud *{box-sizing:border-box}" +
      "/* 隐藏必须说了算：图例、耗时构成标题行都是 flex 容器，作者样式里的 display 会盖掉 UA 的 [hidden]{display:none} */" +
      ".zu-perf-hud [hidden]{display:none!important}" +
      ".zu-perf-hud .zu-hud-top{display:flex;align-items:center;gap:6px;min-width:0}" +
      ".zu-perf-hud .zu-hud-title{display:inline-flex;align-items:center;gap:5px;font-weight:600;font-size:var(--zu-ui-fs-lg);min-width:0}" +
      ".zu-perf-hud .zu-hud-title .zu-ico{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      "/* 聚合作用域标签：紧跟标题、低强调一行；放不下自己截断，不挤右侧门与四档 Tab */" +
      ".zu-perf-hud .zu-hud-agg-note{font-size:var(--zu-ui-fs-sm);white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-perf-hud .zu-hud-state{display:inline-flex;align-items:center;gap:4px;margin-left:auto;white-space:nowrap;font-size:var(--zu-ui-fs-sm)}" +
      ".zu-perf-hud .zu-hud-dot{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block;flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-c-success{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-perf-hud .zu-hud-c-warning{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
      ".zu-perf-hud .zu-hud-c-danger{color:var(--zu-ui-c-danger,var(--color-destructive,#ff8a73))}" +
      ".zu-perf-hud .zu-hud-c-info{color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))}" +
      ".zu-perf-hud .zu-hud-c-purple{color:var(--zu-ui-c-chart-3,var(--color-usage-chart-3,#7b5ce5))}" +
      ".zu-perf-hud .zu-hud-c-faint{color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-dim{color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-btn{cursor:pointer;background:none;border:1px solid " + border + ";border-radius:5px;min-height:20px;padding:1px 7px;font:inherit;font-size:var(--zu-ui-fs-sm);color:inherit;white-space:nowrap}" +
      "/* 宿主样式表带 svg{display:block} 一类的规则（12-18 真机实测）：按钮里的图标会被换到文字上一行、按钮高 34px——图标行内化并对齐基线 */" +
      ".zu-perf-hud .zu-hud-btn svg{display:inline-block;vertical-align:-2px}" +
      ".zu-perf-hud .zu-hud-btn:hover,.zu-perf-hud .zu-hud-btn:focus-visible{border-color:" + focus + "}" +
      ".zu-perf-hud .zu-hud-btn:focus-visible{outline:2px solid " + focus + ";outline-offset:1px}" +
      ".zu-perf-hud .zu-hud-btn[aria-pressed=\"true\"]{background:" + surface + "}" +
      "/* 顶部门：状态点、性能洞察图标（与 Pin 同尺寸对齐，§22）、图钉 */" +
      ".zu-perf-hud .zu-hud-pin,.zu-perf-hud .zu-hud-insight{display:inline-flex;align-items:center;justify-content:center;width:24px;height:20px;padding:0;border-color:transparent;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-pin[aria-pressed=\"true\"]{background:none;border-color:" + border + ";color:var(--zu-ui-c-success,var(--color-success,#40bd83))}" +
      ".zu-perf-hud .zu-hud-insight:hover,.zu-perf-hud .zu-hud-insight:focus-visible{border-color:" + border + ";color:inherit}" +
      "/* 模型条目（色点＋简称）：横向排列、色点与文字垂直居中（此前无规则，行内色点底边贴基线、看着偏下） */" +
      ".zu-perf-hud .zu-hud-lg-i,.zu-hud-lens .zu-hud-lg-i{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}" +
      ".zu-perf-hud .zu-hud-time{white-space:nowrap;flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-hero{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}" +
      ".zu-perf-hud .zu-hud-hero>div{min-height:calc(var(--zu-ui-fs-base) * 2 * 1.1)}" +   /* 「—」小号时也占满一行：统计行高不随有无速度变 */
      ".zu-perf-hud .zu-hud-val{font-size:max(21px,calc(var(--zu-ui-fs-base) * 2));line-height:1.1;font-weight:700;letter-spacing:-.02em;min-width:0;overflow-wrap:anywhere}" +
      ".zu-perf-hud .zu-hud-val.zu-hud-none{font-size:var(--zu-ui-fs-lg);font-weight:600;letter-spacing:0;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-unit{margin-left:5px;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-side{text-align:right;margin-left:auto;max-width:42%;min-width:0;padding-right:8px}" +   // 生成中等实时态的辅值与统计行分隔线留距（12-18 用户：贴线太近）
      ".zu-perf-hud .zu-hud-side b{font-weight:600}" +
      ".zu-perf-hud .zu-hud-side.zu-hud-side-dim b{font-weight:400;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-cap{display:flex;justify-content:space-between;gap:1px 8px;flex-wrap:wrap;margin:2px 0 0;min-width:0}" +
      ".zu-perf-hud .zu-hud-cap>span{min-width:0;overflow-wrap:anywhere}" +
      "/* 顶层提示行（固定节点，空时隐藏不占位） */" +
      ".zu-perf-hud .zu-hud-note{margin-top:4px;font-size:var(--zu-ui-fs-sm);min-width:0;overflow-wrap:anywhere}" +
      "/* line2 状态行常驻一行高：实时态有字、查看态空——空时 visibility 藏字不藏行，实时态↔查看态（悬停历史轮次）面板高度不跳（12-18 用户反馈） */" +
      ".zu-perf-hud .zu-hud-line2{min-height:1.33em}" +
      ".zu-perf-hud .zu-hud-cap .zu-hud-band{font-weight:600}" +
      "/* 趋势控制行：左侧标题（下钻时变「‹ 返回轮次」）；四档 Tab 已上移标题行最右（无外层边框，§10） */" +
      ".zu-perf-hud .zu-hud-back{border-color:transparent;padding-left:0;color:var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))}" +
      ".zu-perf-hud .zu-hud-tabs{display:inline-flex;gap:2px;flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-tab{padding:0 7px;border-color:transparent}" +
      ".zu-perf-hud .zu-hud-tab[aria-pressed=\"true\"]{border-color:" + border + "}" +
      "/* 模型图例行：左「均速图标+值 │ 请求数图标」、右模型 chips（§16 精致微图元＋竖线分隔） */" +
      "/* 绘图区：折线 SVG 铺满 .zu-hud-plot；左侧是纵轴刻度列（宽度按刻度文本自适应，js 里量）。数据点、比例环、准线、数值标签、Hover Lens 都是盖在上面的 HTML/SVG 元素（不随主 SVG 拉伸变形）。 */" +
      ".zu-perf-hud .zu-hud-chart{height:84px;margin:6px 0 0;position:relative;min-width:0;padding:0 0 14px 22px;outline:none}" +
      ".zu-perf-hud .zu-hud-chart-trend{padding-left:34px}" +
      ".zu-perf-hud .zu-hud-plot{position:absolute;left:22px;top:0;width:calc(100% - 22px);height:calc(100% - 14px)}" +
      ".zu-perf-hud .zu-hud-chart-trend .zu-hud-plot{left:34px;width:calc(100% - 34px)}" +
      ".zu-perf-hud .zu-hud-plot svg{position:absolute;left:0;top:0;display:block;width:100%;height:100%;overflow:visible}" +
      ".zu-perf-hud .zu-hud-chart:focus-visible .zu-hud-plot{outline:2px solid " + focus + ";outline-offset:2px;border-radius:4px}" +
      ".zu-perf-hud .zu-hud-pt{position:absolute;width:5px;height:5px;border-radius:50%;transform:translate(-50%,-50%);pointer-events:none}" +
      ".zu-perf-hud .zu-hud-pt.zu-hud-pt-last{width:10px;height:10px}" +
      ".zu-perf-hud .zu-hud-pt.zu-hud-pt-sel{width:12px;height:12px;box-shadow:0 0 0 2px white}" +   // 选中环：白色（2026-12-11 用户要求；此前取浮层底色，深色主题下看着是黑的）
      ".zu-perf-hud .zu-hud-plot svg.zu-hud-pring{position:absolute;width:14px;height:14px;transform:translate(-50%,-50%);pointer-events:none;overflow:visible}" +
      ".zu-perf-hud .zu-hud-xh{position:absolute;top:0;bottom:0;width:1px;background:currentColor;opacity:.28;pointer-events:none}" +
      "/* X 轴时间标签（每点真实完成时间，碰撞自动跳标）与 Y 轴刻度 */" +
      ".zu-perf-hud .zu-hud-ax{position:absolute;line-height:1;white-space:nowrap;pointer-events:none;color:" + dim + ";font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-perf-hud .zu-hud-ax-max{top:0;left:0}" +
      ".zu-perf-hud .zu-hud-ax-min{bottom:14px;left:0}" +
      ".zu-perf-hud .zu-hud-ax-x{bottom:0;transform:translateX(-50%)}" +
      "/* 数值标签（Adaptive Data Labels）：HTML 层盖在绘图区上——主 SVG 是 viewBox 100×100 + none 的拉伸坐标系，文字进去会变形。透明背景、不带单位、不抢曲线；最新点与选中点提亮 */" +
      ".zu-perf-hud .zu-hud-dl-holder{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:1;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px))}" +
      ".zu-perf-hud .zu-hud-dl{position:absolute;left:0;top:0;white-space:nowrap;line-height:1;pointer-events:none;user-select:none;font-weight:450;color:" + dim + ";text-shadow:0 0 2px " + bg + "}" +   // 极轻背景色光晕：压住穿过的参考线/面积，不成胶囊
      ".zu-perf-hud .zu-hud-dl.zu-hud-dl-last{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-weight:550}" +
      ".zu-perf-hud .zu-hud-dl.zu-hud-dl-on{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-weight:600}" +
      ".zu-hud-lens .zu-hud-lens-mini text{pointer-events:none;user-select:none;font-variant-numeric:tabular-nums}" +
      ".zu-perf-hud .zu-hud-chart-cap{margin-top:2px}" +
      "/* Hover Lens：轮次放大镜（§17）——可停留可点击（v761）；指针进出守卫见 zuHudWire 与本块 pointerleave */" +
      "/* Lens＝body 级 Portal（WP02）：fixed 视口坐标、不进 HUD 文档流、不被 overflow:hidden 裁剪 */" +
      ".zu-hud-lens{position:fixed;width:268px;max-width:min(268px,calc(100vw - 16px));padding:8px 10px;border-radius:8px;border:1px solid " + border + ";background:" + bg + ";color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));box-shadow:0 6px 18px color-mix(in srgb, black 28%, transparent);pointer-events:none;-webkit-app-region:no-drag;z-index:2147483647;font-size:var(--zu-ui-fs-sm);line-height:1.45}" +
      "/* V4.5：气泡不拦指针（pointer-events:none）——指针「进气泡」实际还在绘图区上，悬停不会冻住；点击落到绘图区即下钻／锁定 */" +
      ".zu-hud-lens .zu-hud-lens-h{display:flex;justify-content:space-between;gap:8px;font-weight:650}" +
      ".zu-hud-lens .zu-hud-lens-models{display:flex;flex-wrap:wrap;gap:4px 10px;margin:4px 0 0;color:" + dim + "}" +
      ".zu-hud-lens .zu-hud-lens-models .zu-hud-dot{width:6px;height:6px}" +
      ".zu-hud-lens .zu-hud-lens-mini{margin:6px 0 0}" +
      ".zu-hud-lens .zu-hud-lens-range{display:flex;justify-content:space-between;color:" + dim + ";font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));margin:2px 0 0}" +
      ".zu-hud-lens .zu-hud-lens-rows{margin:6px 0 0;border-top:1px solid " + border + ";padding-top:6px}" +
      ".zu-hud-lens .zu-hud-lens-row{display:flex;justify-content:space-between;gap:8px}" +
      ".zu-hud-lens .zu-hud-lens-row span:first-child{color:" + dim + ";min-width:0;overflow-wrap:anywhere}" +
      ".zu-hud-lens .zu-hud-lens-row span:last-child{font-weight:550;white-space:nowrap}" +
      ".zu-hud-lens .zu-hud-lens-foot{display:flex;justify-content:space-between;gap:8px;margin:6px 0 0;border-top:1px solid " + border + ";padding-top:6px;color:" + dim + "}" +
      ".zu-hud-lens .zu-hud-lens-slow{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
      "/* G14 极小视口分级：气泡高过视口安全区时降紧凑档（缩内边距/行高、隐迷你图）；同一份缓存 HTML 只换形态类 */" +
      ".zu-hud-lens.zu-hud-lens-compact{padding:5px 8px;line-height:1.3}" +
      ".zu-hud-lens.zu-hud-lens-compact .zu-hud-lens-mini-wrap{display:none}" +
      ".zu-hud-lens.zu-hud-lens-compact .zu-hud-lens-rows,.zu-hud-lens.zu-hud-lens-compact .zu-hud-lens-foot{margin-top:4px;padding-top:4px}" +
      "/* 本轮耗时：标题+条+总值一行，阶段图例次行（§21） */" +
      ".zu-perf-hud .zu-hud-timerow{display:grid;grid-template-columns:minmax(0,max-content) minmax(120px,1fr) auto;align-items:center;gap:8px;margin-top:6px;min-width:0;min-height:calc(var(--zu-ui-fs-base) * 1.33)}" +   // 定高＝一行标题：没有标题与总耗时的空态／错误态只剩进度条，不把面板缩短
      ".zu-perf-hud .zu-hud-timerow strong{white-space:nowrap}" +
      ".zu-perf-hud .zu-hud-timerow .zu-hud-timerow-bar{margin:0}" +
      ".zu-perf-hud .zu-hud-wall{white-space:nowrap;font-weight:650}" +
      "/* 固定尺寸骨架（§10.5）：读取中不折叠图表区；一排高低错落的灰白竖条作内容轮廓（Skeleton，" +
      "颜色走中性文字色而非图表绿——骨架是「还没内容」的占位，不该预支图表语义色），相位逐根错开 */" +
      ".zu-perf-hud .zu-hud-skel-bars{position:absolute;left:18%;right:18%;top:20%;bottom:42%;display:flex;align-items:flex-end;justify-content:space-between;pointer-events:none}" +
      ".zu-perf-hud .zu-hud-skel-bars i{width:12px;border-radius:6px;background:color-mix(in srgb, var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa)) 13%, transparent);animation:zuHudSkelPulse 1.3s ease-in-out infinite}" +
      ".zu-perf-hud .zu-hud-chart-skeleton::after{content:attr(data-zu-hud-skel);position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding-top:38px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:var(--zu-ui-fs-sm)}" +
      "@keyframes zuHudSkelPulse{0%,100%{opacity:.45}50%{opacity:1}}" +

      ".zu-perf-hud .zu-hud-seg{display:flex;gap:1px;height:7px;border-radius:3px;overflow:hidden;background:" + surface + ";margin:5px 0 0}" +
      ".zu-perf-hud .zu-hud-seg i{display:block;min-width:2px;height:100%;background:currentColor}" +
      ".zu-perf-hud .zu-hud-legend-seg{display:flex;flex-wrap:wrap;gap:2px 12px;margin-top:4px;font-size:var(--zu-ui-fs-sm)}" +
      ".zu-perf-hud .zu-hud-notice{border-left:3px solid currentColor;padding:0 6px;border-radius:4px;background:" + surface + ";color:" + dim + ";margin-top:calc(4px - (var(--zu-ui-fs-base) - var(--zu-ui-fs-sm)) * 1.33)}" +   // 紧凑化：与耗时图例行同高，空态／错误态不把面板撑高
      ".zu-perf-hud .zu-hud-notice.zu-hud-c-warning{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
      ".zu-perf-hud .zu-hud-sep{height:1px;background:" + border + ";margin:6px 0 0}" +
      "/* ---------- V4.5 双栏 ---------- */" +
      "/* 统计行：左＝主值＋说明（辅值、状态行、档位、会话均速、提示、时间行）；右＝五个辅助格。进行中状态只出主值与辅值（辅助格隐藏）。 */" +
      /* V4.6：统计行定高（66px＝主值一行＋状态行＋档位行），主值区纵向居中；各状态（完成／等待／思考／生成／读取中）行高一致 */
      ".zu-perf-hud .zu-hud-stats{display:grid;grid-template-columns:calc(clamp(200px,33%,280px) - 1px) repeat(5,minmax(0,1fr));align-items:center;min-width:0;height:calc(var(--zu-ui-fs-base) * 4.86 + 7.7px);margin:8px 0 0}" +   /* 定高＝主值一行＋状态行＋档位行＋余量：12px 正文时恰是 66px，字号调大跟着长 */
      ".zu-perf-hud .zu-hud-stats.zu-hud-live{grid-template-columns:minmax(0,1fr) minmax(0,auto)}" +
      ".zu-perf-hud .zu-hud-main{min-width:0;padding:0 4px;display:flex;flex-direction:column;justify-content:center;overflow:hidden}" +
      ".zu-perf-hud .zu-hud-main .zu-hud-cap{margin:0;flex-wrap:nowrap;overflow:hidden}" +
      ".zu-perf-hud .zu-hud-main .zu-hud-cap>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-perf-hud .zu-hud-time{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-perf-hud .zu-hud-stat{min-width:0;text-align:center;padding:0 3px;border-left:1px solid " + border + "}" +
      ".zu-perf-hud .zu-hud-stat small{display:block;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));color:" + dim + ";white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-perf-hud .zu-hud-stat b{display:block;font-size:max(14px,calc(var(--zu-ui-fs-base,calc(var(--ui-font-size,14px) + 0px)) + 4px));font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-perf-hud .zu-hud-stats.zu-hud-live .zu-hud-stat{display:none}" +
      /* 双栏内容区：定高（随视口档位，总高不随模型数与状态变），只有榜单滚动；左栏 clamp(200px, 33%, 280px) */
      ".zu-perf-hud .zu-hud-split{display:grid;grid-template-columns:clamp(200px,33%,280px) minmax(0,1fr);height:var(--zu-hud-split-h,225px);min-height:0;min-width:0;margin-top:6px;border-top:1px solid " + border + "}" +
      ".zu-perf-hud .zu-hud-aside,.zu-perf-hud .zu-hud-art{display:flex;flex-direction:column;min-width:0;min-height:0}" +
      ".zu-perf-hud .zu-hud-aside{padding:5px 8px 2px 0;border-right:1px solid " + border + "}" +
      ".zu-perf-hud .zu-hud-art{padding:6px 0 2px 10px;position:relative}" +
      ".zu-perf-hud .zu-hud-rank-h,.zu-perf-hud .zu-hud-art-h{display:flex;align-items:center;gap:4px;min-width:0;flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-rank-h strong{font-weight:650;white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-perf-hud .zu-hud-search{flex:1 1 auto;min-width:36px;width:0;box-sizing:border-box;background:" + surface + ";border:1px solid transparent;border-radius:5px;padding:1px 6px;font:inherit;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:inherit;cursor:text;outline:none}" +
      ".zu-perf-hud .zu-hud-search:focus{border-color:" + focus + "}" +
      ".zu-perf-hud .zu-hud-search::placeholder{color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-rank-cols{display:grid;grid-template-columns:minmax(0,1fr) 46px 42px;gap:4px;align-items:center;padding:1px 6px 1px 20px;background:" + surface + ";font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));color:" + dim + ";flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-rank-cols .zu-hud-btn{padding:0;font-size:inherit;border-color:transparent;color:inherit;min-width:0}" +
      ".zu-perf-hud .zu-hud-rank-cols .zu-hud-btn[aria-pressed=\"true\"]{color:inherit;font-weight:650}" +
      ".zu-perf-hud .zu-hud-rank-list{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-gutter:stable;padding:2px 2px 2px 0}" +
      ".zu-perf-hud .zu-hud-rank-row{display:block;width:100%;box-sizing:border-box;text-align:left;background:none;border:0;border-radius:5px;padding:2px 5px;cursor:pointer;color:inherit;font:inherit;white-space:normal;line-height:1.25}" +
      ".zu-perf-hud .zu-hud-rank-row:hover,.zu-perf-hud .zu-hud-rank-row.zu-hud-lit{background:" + surface + "}" +
      ".zu-perf-hud .zu-hud-rank-row:focus-visible{outline:2px solid " + focus + ";outline-offset:-1px}" +
      ".zu-perf-hud .zu-hud-rank-row[aria-pressed=\"true\"]{background:var(--zu-rk-tint," + surface + ")}" +   // 选中／比较成员：身份色 16% 浅底（预览 .item.on + --c 的效果；12-18 用户反馈）
      ".zu-perf-hud .zu-hud-rk-data{display:grid;grid-template-columns:minmax(0,1fr) 46px 42px;gap:4px;align-items:center;text-align:right}" +
      ".zu-perf-hud .zu-hud-rk-data>span:first-child{display:flex;align-items:center;gap:4px;min-width:0;text-align:left}" +
      /* V4.6 模型名智能中间省略：全名节点常驻 DOM（读屏、搜索、测试读到的都是全名），放不下时换成「家族…后缀」的适配文本；
       * 适配文本与切换都在 zuHudFitNames 里按真实像素宽度算，不在指针移动或每拍刷新时重量 */
      ".zu-perf-hud .zu-hud-rk-nm{flex:1 1 0;min-width:0;overflow:hidden}" +
      ".zu-perf-hud .zu-hud-rk-name{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}" +
      ".zu-perf-hud .zu-hud-rk-fit{display:none;white-space:nowrap;font-weight:500}" +
      ".zu-perf-hud .zu-hud-rk-nm.zu-hud-rk-clip .zu-hud-rk-name{display:none}" +
      ".zu-perf-hud .zu-hud-rk-nm.zu-hud-rk-clip .zu-hud-rk-fit{display:block}" +
      ".zu-perf-hud .zu-hud-rk-em{font-style:normal;flex:0 0 max(14px,2ch);font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));color:" + dim + ";text-align:right}" +   /* 序号列：取「14px 与两位数字宽」的较大者——默认档仍是 14px；大字号下跟着两位数变宽、所有行一致（写死 14px 时两位数会把这一行撑宽，名字格比别的行窄） */
      ".zu-perf-hud .zu-hud-rk-data b{font-weight:550}" +
      ".zu-perf-hud .zu-hud-rk-track{display:block;position:relative;height:3px;margin:2px 0 0 18px;border-radius:2px;background:" + border + "}" +
      ".zu-perf-hud .zu-hud-rk-fill{display:block;height:100%;border-radius:2px}" +
      ".zu-perf-hud .zu-hud-rank-foot{display:flex;justify-content:space-between;align-items:center;gap:6px;flex:0 0 auto;min-height:18px;margin-top:2px;padding-top:2px;border-top:1px solid " + border + ";font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));color:" + dim + ";white-space:nowrap;min-width:0}" +
      ".zu-perf-hud .zu-hud-rank-foot>span{min-width:0;overflow:hidden;text-overflow:ellipsis;display:inline-flex;align-items:center;gap:4px}" +
      ".zu-perf-hud .zu-hud-rank-foot .zu-hud-btn{font-size:inherit;padding:0 2px;border-color:transparent;color:" + dim + ";min-width:0}" +
      ".zu-perf-hud .zu-hud-rank-empty{padding:8px 6px;color:" + dim + ";font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
      ".zu-perf-hud .zu-hud-art-h b{font-weight:650;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".zu-perf-hud .zu-hud-segc{display:inline-flex;gap:1px;flex:0 0 auto}" +
      ".zu-perf-hud .zu-hud-segc .zu-hud-btn{padding:0 6px;border-color:transparent}" +
      ".zu-perf-hud .zu-hud-segc .zu-hud-btn[aria-pressed=\"true\"]{border-color:" + border + "}" +
      ".zu-perf-hud .zu-hud-art-h .zu-hud-btn[disabled]{opacity:.45;cursor:not-allowed}" +
      ".zu-perf-hud .zu-hud-sp{flex:1 1 auto;min-width:0}" +
      ".zu-perf-hud .zu-hud-art-h .zu-hud-back{padding:1px 4px 1px 0}" +
      ".zu-perf-hud .zu-hud-lg{display:flex;align-items:center;gap:2px;flex:0 0 auto;min-width:0;min-height:18px;margin-top:2px;overflow:hidden;white-space:nowrap}" +
      ".zu-perf-hud .zu-hud-lg .zu-hud-chip{display:inline-flex;align-items:center;gap:4px;flex:0 1 auto;min-width:0;max-width:min(230px,32%);padding:0 6px;border-color:transparent;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px))}" +
      ".zu-perf-hud .zu-hud-lg .zu-hud-chip>span{min-width:0;overflow:hidden;text-overflow:ellipsis}" +
      "/* 折并项「其他 N 个」与整行说明「全部模型 · 加权均速」：不可点、不进 Tab 序 */" +
      ".zu-perf-hud .zu-hud-chip-more{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;padding:1px 6px;white-space:nowrap;font-size:var(--zu-ui-fs-sm,calc(var(--ui-font-size,14px) - 2px));color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-lg .zu-hud-chip[aria-pressed=\"true\"],.zu-perf-hud .zu-hud-lg .zu-hud-chip.zu-hud-lit{border-color:" + border + "}" +
      ".zu-perf-hud .zu-hud-art .zu-hud-chart{flex:1 1 auto;min-height:0;margin-top:2px}" +
      ".zu-perf-hud .zu-hud-art-foot{display:flex;justify-content:space-between;gap:8px;flex:0 0 auto;min-height:16px;margin-top:2px;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));color:" + dim + ";white-space:nowrap;min-width:0}" +
      ".zu-perf-hud .zu-hud-art-foot>span{min-width:0;overflow:hidden;text-overflow:ellipsis}" +
      /* 柱状图：柱是 HTML 层（宽度由 CSS 按格数算，窗口缩放不用重量；圆角不随 SVG 拉伸变形），从零基线起 */
      ".zu-perf-hud .zu-hud-bars{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:0}" +
      ".zu-perf-hud .zu-hud-plot>svg{z-index:1}.zu-perf-hud .zu-hud-pt,.zu-perf-hud .zu-hud-pring,.zu-perf-hud .zu-hud-xh{z-index:2}" +
      ".zu-perf-hud .zu-hud-bar{position:absolute;bottom:0;transform:translateX(-50%);width:min(20px,calc(100% / var(--zu-hud-n,1) * 0.63));border-radius:2px 2px 0 0;background:currentColor;pointer-events:none}" +
      ".zu-perf-hud .zu-hud-bar.zu-hud-bar-dim{opacity:.45}" +   // 瞬时聚焦变暗：0.2 在深色主题下近黑、读着像坏掉（12-18 用户截图），提到 0.45 保住「次要」语义又看得见
      "/* 未被强调的单模型点／柱：中性灰（悬停或聚焦恢复身份色） */" +
      ".zu-perf-hud .zu-hud-bar.zu-hud-bar-neutral,.zu-perf-hud .zu-hud-pt.zu-hud-pt-neutral{background:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
      "/* 聚合档（桶）无筛选：桶是多个模型的合计，不属于任何一个身份色——折线、点、柱统一中性灰（预览口径）；筛选态与比较模式才用身份色 */" +
      ".zu-perf-hud .zu-hud-timerow .zu-hud-bodysub{font-weight:400;color:" + dim + "}" +
      ".zu-perf-hud .zu-hud-tt{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".zu-perf-hud .zu-hud-rank-toggle{display:none}" +
      /* 低高度档：收起说明行与后几个辅助格，统计行收到一主值高，内容区按剩余高度伸缩（下限 150、上限＝当前档位的内容区高） */
      ".zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-cap,.zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-note,.zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-line2,.zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-stats .zu-hud-stat:nth-child(n+6){display:none}" +
      ".zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-val{font-size:calc(var(--zu-ui-fs-base) * 1.5)}" +
      ".zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-stats{height:calc(var(--zu-ui-fs-base) * 2.2 + 9.6px);margin-top:4px;grid-template-columns:calc(clamp(200px,33%,280px) - 1px) repeat(4,minmax(0,1fr))}" +   /* 一主值高；辅助格四格（最新／最高／最低／请求·模型合并格）。本规则特异度高于窄容器的分档规则、会压过它，所以内容宽 ≤439 另有一条同特异度规则收成四列 */
      ".zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-stats .zu-hud-stat:nth-child(5) b::after{content:\" · \" attr(data-zu-hud-v2)}" +
      ".zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-stats .zu-hud-stat:nth-child(5) small::after{content:\" · \" attr(data-zu-hud-l2)}" +
      ".zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-split{height:clamp(var(--zu-hud-split-min,150px),calc(var(--zu-hud-max-h,9999px) - var(--zu-hud-chrome,120px)),var(--zu-hud-split-h,225px))}" +   /* 与 zuHudPlace 同一个 clamp：下限、上限都取浮层上的档位属性 */
      /* 极低高度档（V4.7）：连「外框＋双栏下限」都放不下——浮层限高＝锚点这一侧的可用高（不盖锚点），主体在浮层里内部滚动，标题栏吸顶（图钉／洞察一直在），滚轮不穿透到宿主 */
      ".tip:has(.zu-perf-hud[data-zu-hud-min=\"1\"]){display:flex!important;flex-direction:column}" +
      ".tip:has(.zu-perf-hud[data-zu-hud-min=\"1\"]) .tbody{flex:1 1 auto;min-height:0;overflow-y:auto!important;overscroll-behavior:contain;scrollbar-width:thin}" +
      ".zu-perf-hud[data-zu-hud-min=\"1\"]{overflow-x:clip}" +   /* 主体成了滚动容器：图表末端探出的刻度不再把它撑出一条横向滚动条（普通档由浮层的 overflow:hidden 兜，不裁焦点轮廓） */
      ".zu-perf-hud[data-zu-hud-min=\"1\"] .zu-hud-top{position:sticky;top:0;z-index:6;background:" + bg + "}" +
      /* 渐进收起（按 HUD 内容宽，V4.7）：680／720／760 档（内容宽 650–759）左栏 36%、数字列 44／40；不足约 650 → 请求数与模型数并成一格、排行的占比值列收起
       * （「占比」排序入口留着：按占比排序时主列就是占比，数值仍看得到）、左栏 37%；不足约 540 → 左栏变同高的排行覆盖页；不足约 440 → 辅助格只留
       * 最新／最高／合并计数（最低格收起，速度数字不被截）。标准桌面四档（内容宽 ≥652）全部是全量。 */
      "@container zuhud (min-width:650px) and (max-width:759px){.zu-perf-hud .zu-hud-split{grid-template-columns:36% minmax(0,1fr)}.zu-perf-hud .zu-hud-stats{grid-template-columns:calc(36% - 1px) repeat(5,minmax(0,1fr))}.zu-perf-hud .zu-hud-rank-cols,.zu-perf-hud .zu-hud-rk-data{grid-template-columns:minmax(0,1fr) 44px 40px}}" +   /* 680／720／760 档：五格统计与双数值列都在，左栏 36%、数字列各收 2px——实测 652 宽下名字列约 104px */
      "@container zuhud (max-width:649px){.zu-perf-hud .zu-hud-split{grid-template-columns:37% minmax(0,1fr)}.zu-perf-hud .zu-hud-stats{grid-template-columns:calc(clamp(200px,37%,280px) - 1px) repeat(4,minmax(0,1fr))}.zu-perf-hud .zu-hud-stats .zu-hud-stat:nth-child(6){display:none}.zu-perf-hud .zu-hud-stats .zu-hud-stat:nth-child(5) b::after{content:\" · \" attr(data-zu-hud-v2)}.zu-perf-hud .zu-hud-stats .zu-hud-stat:nth-child(5) small::after{content:\" · \" attr(data-zu-hud-l2)}.zu-perf-hud .zu-hud-rank-cols{grid-template-columns:minmax(0,1fr) 46px 32px}.zu-perf-hud .zu-hud-rk-data{grid-template-columns:minmax(0,1fr) 46px}.zu-perf-hud .zu-hud-rk-data .zu-hud-share{display:none}.zu-perf-hud .zu-hud-rank-cols .zu-hud-btn{padding:0}}" +   /* 表头仍三列：占比值列收起了，「占比」排序入口照在 */
      "@container zuhud (max-width:539px){.zu-perf-hud .zu-hud-split{display:block;position:relative}.zu-perf-hud .zu-hud-aside{display:none;position:absolute;inset:0;z-index:5;background:" + bg + ";padding:5px 8px 2px;border-right:0}.zu-perf-hud .zu-hud-art{padding-left:0;height:100%}.zu-perf-hud[data-zu-hud-rank-open=\"1\"] .zu-hud-aside{display:flex}.zu-perf-hud .zu-hud-rank-toggle{display:inline-flex}.zu-perf-hud .zu-hud-art-h .zu-hud-segc-gran{display:none}}" +
      "@container zuhud (max-width:439px){.zu-perf-hud .zu-hud-stats{grid-template-columns:minmax(0,1.4fr) repeat(3,minmax(0,1fr))}.zu-perf-hud[data-zu-hud-low=\"1\"] .zu-hud-stats{grid-template-columns:calc(clamp(200px,33%,280px) - 1px) repeat(3,minmax(0,1fr))}.zu-perf-hud .zu-hud-stats .zu-hud-stat:nth-child(4),.zu-perf-hud .zu-hud-stats .zu-hud-stat:nth-child(6){display:none}.zu-perf-hud .zu-hud-top{flex-wrap:wrap;row-gap:4px}.zu-perf-hud .zu-hud-tabs{margin-left:auto}.zu-perf-hud .zu-hud-main .zu-hud-cap{flex-wrap:wrap}}" +
      "@media (max-width:480px){.zu-perf-hud .zu-hud-side{max-width:100%;text-align:left;margin-left:0}" +
      "}}" +
      "</style>";
  }
  function zuHudHeroClass(m) {
    return "zu-hud-val" + (m.bandCls ? " " + m.bandCls : "") + (m.heroColor ? " zu-hud-c-" + m.heroColor : "") + (m.hero === "—" ? " zu-hud-none" : "");
  }
  function zuHudAxText(v) { return typeof v !== "number" || !isFinite(v) ? "" : v >= 10 ? String(Math.round(v)) : v >= 1 ? v.toFixed(1) : v.toFixed(2); }
  /* 档位说明的类：速度档位类（与主值同一个速度色）优先，其次是状态语气色 */
  function zuHudCapClass(m) { return m.capCls ? m.capCls + " zu-hud-band" : (m.capTone ? "zu-hud-c-" + m.capTone : ""); }
  function zuHudBodyHtml(body) {
    if (!body) return "";
    var out = "", i;
    if (body.kind === "segment") {
      /* WP01：条已上移到标题行（timerow），这里只出阶段图例；极小段由 Hover 看真实数值 */
      if (!body.segments.length) {
        out = '<div class="zu-hud-legend-seg"><span class="zu-hud-dim">' + zuHudEsc(body.empty || L("暂无已完成轮次", "no completed turn yet")) + "</span></div>";
        return out;
      }
      out = '<div class="zu-hud-legend-seg">';
      for (i = 0; i < body.segments.length; i++) out += '<span class="zu-hud-c-' + body.segments[i].color + '"><i class="zu-hud-dot" aria-hidden="true"></i> ' + zuHudEsc(body.segments[i].label) + " " + zuHudEsc(body.segments[i].text) + "</span>";
      if (body.partial) out += '<span class="zu-hud-dim" title="' + zuHudEsc(L("部分请求或工具缺起止时间，构成不完整", "Some requests or tools lack timestamps; the breakdown is incomplete")) + '">ⓘ*</span>';
      out += "</div>";
      return out;
    }
    return '<div class="zu-hud-notice' + (body.tone ? " zu-hud-c-" + body.tone : "") + '">' + zuHudEsc(body.text || "") + "</div>";
  }
  function zuHudPinLabel(pinned) { return pinned ? L("取消固定性能浮层", "Unpin performance panel") : L("固定性能浮层", "Pin performance panel"); }
  function zuHudRangeLabel(range) {
    var r = ZU_HUD_RANGE_LABEL[range] || ZU_HUD_RANGE_LABEL.recent;
    return L.apply(null, r);
  }
  /* 模型 chips（行内色点+完整模型名，截短简称已退役）；title 给供应商与完整模型名 */
  function zuHudChipsHtml(models, cls, withKey) {
    var h = "", i;
    for (i = 0; i < models.length && i < ZU_HUD_LEGEND_MAX; i++) {
      h += '<span class="' + (cls || "zu-hud-lg-i") + '" title="' + zuHudEsc((models[i].provider ? models[i].provider + " / " : "") + models[i].name) + '"' +
        (withKey ? ' data-key="' + zuHudEsc(models[i].key) + '" tabindex="0"' : "") + '><i class="zu-hud-dot"' +
        (models[i].color ? ' style="background:' + zuHudEsc(models[i].color) + '"' : "") + ' aria-hidden="true"></i>' + zuHudEsc(models[i].name) + "</span>";
    }
    return h;
  }
  function zuHudHtml(m) {
    var color = m.color ? " zu-hud-c-" + m.color : "";
    var pinLabel = zuHudPinLabel(m.pinned);
    var h = '<div class="zu-perf-hud" data-zu-hud-state="' + zuHudEsc(m.state) + '" data-zu-hud-view="' + zuHudEsc(m.view || "state") +
      '" data-zu-hud-enrich="' + zuHudEsc(m.enrich) + '" data-zu-hud-pinned="' + (m.pinned ? "1" : "0") + '" role="group" aria-label="' +
      zuHudEsc(L("生成性能", "Generation performance")) + '">' + zuHudCss();
    /* 标题行：左侧＝标题＋聚合作用域标签；右侧＝状态、洞察、图钉，最右为时间尺度四档 Tab（下钻时隐藏） */
    var drill = m.chart.mode === "drill", i;
    h += '<div class="zu-hud-top"><span class="zu-hud-title">' + zuIcon("performance", 16, "zu-hud-ico") + "<span data-zu-hud-f=\"title\">" + zuHudEsc(m.title) + '</span></span>' +
      '<span class="zu-hud-dim zu-hud-agg-note" data-zu-hud-f="scope"' + (m.scope ? "" : " hidden") + '></span>' +
      '<span class="zu-hud-state' + color + '" aria-live="polite"><i class="zu-hud-dot" aria-hidden="true"></i><span data-zu-hud-f="stateLabel">' + zuHudEsc(m.label) + "</span></span>" +
      '<button type="button" class="zu-hud-btn zu-hud-insight" data-zu-hud-act="center" data-zu-hud-f="insight"' + (m.center ? "" : " hidden") +
      ' aria-label="' + zuHudEsc(L("打开性能洞察", "Open performance insights")) + '" title="' + zuHudEsc(L("打开性能洞察", "Open performance insights")) + '">' + zuIcon("chartLine", 14) + "</button>" +
      '<button type="button" class="zu-hud-btn zu-hud-pin" data-zu-hud-act="pin" data-zu-hud-f="pin" aria-pressed="' + (m.pinned ? "true" : "false") +
      '" aria-label="' + zuHudEsc(pinLabel) + '" title="' + zuHudEsc(pinLabel) + '">' + zuIcon("pin", 14) + "</button>" +
      '<span class="zu-hud-tabs" data-zu-hud-f="tabs"' + (drill ? " hidden" : "") + '>';
    for (i = 0; i < ZU_HUD_RANGES.length; i++) {
      var rg = ZU_HUD_RANGES[i];
      h += '<button type="button" class="zu-hud-btn zu-hud-tab" data-zu-hud-act="range-' + rg + '" data-zu-hud-f="tab-' + rg + '" aria-pressed="' + (m.range === rg ? "true" : "false") + '">' + zuHudEsc(zuHudRangeLabel(rg)) + "</button>";
    }
    h += '</span></div>';
    /* V4.5 统计行：左＝主值＋说明（辅值、状态行、档位、会话均速、提示、时间行），右＝五个辅助格
     * （最新／最高／最低／请求数／模型数；进行中状态与比较模式隐藏辅助格，沿用主值＋辅值） */
    h += '<div class="zu-hud-stats' + (m.stats ? "" : " zu-hud-live") + '" data-zu-hud-f="stats"><div class="zu-hud-main">' +
      '<div class="zu-hud-hero"><div><span class="' + zuHudHeroClass(m) + '" data-zu-hud-f="hero">' + zuHudEsc(m.hero) + '</span><span class="zu-hud-unit" data-zu-hud-f="unit">' + zuHudEsc(m.unit) + '</span></div>' +
      '<div class="zu-hud-side" data-zu-hud-f="side"' + (m.sideV ? "" : " hidden") + '><b data-zu-hud-f="sideV">' + zuHudEsc(m.sideV) + '</b><br><span class="zu-hud-dim" data-zu-hud-f="sideL">' + zuHudEsc(m.sideL) + "</span></div></div>" +
      '<div class="zu-hud-dim zu-hud-line2" data-zu-hud-f="line2">' + zuHudEsc(m.line2) + "</div>" +
      '<div class="zu-hud-cap"><span' + (zuHudCapClass(m) ? ' class="' + zuHudCapClass(m) + '"' : "") + ' data-zu-hud-f="cap">' + zuHudEsc(m.cap) + '</span><span class="zu-hud-dim" data-zu-hud-f="cap2">' + zuHudEsc(m.cap2) + "</span></div>" +
      '<div class="zu-hud-note zu-hud-dim" data-zu-hud-f="note"' + (m.note ? "" : " hidden") + ">" + zuHudEsc(m.note) + "</div>" +
      '<span class="zu-hud-dim zu-hud-time" data-zu-hud-f="time"' + (m.time ? "" : " hidden") + ">" + zuHudEsc(m.time) + "</span>" +
      "</div>";
    for (i = 0; i < 5; i++) h += '<div class="zu-hud-stat" data-zu-hud-f="stat-' + i + '" hidden><small data-zu-hud-f="statL-' + i + '"></small><b data-zu-hud-f="statV-' + i + '"></b></div>';
    h += "</div>";
    /* V4.5 双栏内容区：左＝模型排行（标题、搜索、对比、排序表头、榜单、最近使用与定位）；右＝图表
     * （标题、排行开关（窄屏）、返回、图种与粒度、图例 chips、绘图区、窗口均速与时间跨度） */
    var searchLabel = L("搜索模型", "Search models");
    h += '<div class="zu-hud-split" data-zu-hud-f="split"><aside class="zu-hud-aside" data-zu-hud-f="aside">' +
      '<div class="zu-hud-rank-h"><strong data-zu-hud-f="rankTitle"></strong>' +
      '<input type="text" class="zu-hud-search" data-zu-hud-f="search" data-zu-hud-act="search" autocomplete="off" spellcheck="false" aria-label="' + zuHudEsc(searchLabel) + '" placeholder="' + zuHudEsc(searchLabel) + '">' +
      '<button type="button" class="zu-hud-btn zu-hud-cmp" data-zu-hud-act="compare" data-zu-hud-f="cmpBtn" aria-pressed="false">' + zuHudEsc(L("对比", "Compare")) + "</button>" +
      '<button type="button" class="zu-hud-btn zu-hud-rank-toggle" data-zu-hud-act="rank-toggle" data-zu-hud-f="rankClose" aria-label="' + zuHudEsc(L("关闭排行", "Close model rank")) + '" title="' + zuHudEsc(L("关闭排行", "Close model rank")) + '">' + zuIcon("x", 14) + "</button>" +
      "</div>" +
      '<div class="zu-hud-rank-cols"><span>' + zuHudEsc(L("模型", "Model")) + "</span>" +
      '<button type="button" class="zu-hud-btn" data-zu-hud-act="sort-speed" data-zu-hud-f="sortSpeed" aria-pressed="true"></button>' +
      '<button type="button" class="zu-hud-btn zu-hud-share" data-zu-hud-act="sort-share" data-zu-hud-f="sortShare" aria-pressed="false"></button></div>' +
      '<div class="zu-hud-rank-list" data-zu-hud-f="rankList" role="listbox" aria-label="' + zuHudEsc(L("模型排行", "Model rank")) + '"></div>' +
      '<div class="zu-hud-rank-foot" data-zu-hud-f="rankFoot"><span data-zu-hud-f="rankLast"></span><button type="button" class="zu-hud-btn" data-zu-hud-act="locate" data-zu-hud-f="locate" aria-label="' + zuHudEsc(L("定位最近使用的模型", "Locate the most recently used model")) + '" hidden></button></div>' +
      "</aside>" +
      '<article class="zu-hud-art" data-zu-hud-f="art">' +
      '<div class="zu-hud-art-h"><button type="button" class="zu-hud-btn zu-hud-rank-toggle" data-zu-hud-act="rank-toggle" data-zu-hud-f="rankOpenBtn" aria-pressed="false">' + zuHudEsc(L("排行", "Rank")) + "</button>" +
      '<button type="button" class="zu-hud-btn zu-hud-back" data-zu-hud-act="back" data-zu-hud-f="back"' + (drill ? "" : " hidden") + ">‹ " + zuHudEsc(L("返回轮次", "Back to turns")) + "</button>" +
      '<b data-zu-hud-f="ct">' + zuHudEsc(m.ct) + "</b>" +
      /* 图种／粒度按钮组用独立类名 zu-hud-segc：不能叫 zu-hud-seg——那是底部耗时进度条（高 8px、溢出隐藏），撞名会把按钮裁成一条缝 */
      '<span class="zu-hud-sp"></span><span class="zu-hud-segc" role="group" aria-label="' + zuHudEsc(L("图表类型", "Chart type")) + '">' +
      '<button type="button" class="zu-hud-btn" data-zu-hud-act="kind-bars" data-zu-hud-f="kind-bars" aria-pressed="false">' + zuIcon("chartBars", 13) + " " + zuHudEsc(L("柱状", "Bars")) + "</button>" +
      '<button type="button" class="zu-hud-btn" data-zu-hud-act="kind-trend" data-zu-hud-f="kind-trend" aria-pressed="false">' + zuIcon("activity", 13) + " " + zuHudEsc(L("趋势", "Trend")) + "</button>" +
      '<button type="button" class="zu-hud-btn" data-zu-hud-act="compare" data-zu-hud-f="kind-compare" aria-pressed="false">' + zuHudEsc(L("对比", "Compare")) + "</button></span>" +
      '<span class="zu-hud-segc zu-hud-segc-gran" role="group" aria-label="' + zuHudEsc(L("粒度", "Granularity")) + '" data-zu-hud-f="gran"' + (m.range === "recent" && !drill ? "" : " hidden") + ">" +
      '<button type="button" class="zu-hud-btn" data-zu-hud-act="gran-turn" data-zu-hud-f="gran-turn" aria-pressed="true">' + zuHudEsc(L("轮次", "Turns")) + "</button>" +
      '<button type="button" class="zu-hud-btn" data-zu-hud-act="gran-request" data-zu-hud-f="gran-request" aria-pressed="false">' + zuHudEsc(L("请求", "Requests")) + "</button></span>" +
      "</div>" +
      '<div class="zu-hud-lg" data-zu-hud-f="modelsLine"' + (m.legendRow && (m.legendRow.items.length || m.legendRow.all || m.legendRow.rest > 0) ? "" : " hidden") + "></div>" +
      /* 请求趋势图可聚焦（方向键切换选择），role=slider 把「第几个选择」暴露给读屏
       * tabindex/role 不写死在初串：loading 态的 HUD 不可 Tab 进入（V4.1 纪律），由 zuHudSync 按图种补/撤 */
      '<div class="zu-hud-chart' + (m.chart.color ? " zu-hud-c-" + m.chart.color : "") + '" data-zu-hud-f="chart"' + (m.chart.mode === "none" ? " hidden" : "") +
      ' aria-label="' + zuHudEsc(L("性能趋势", "Performance trend")) + '">' +
      '<span class="zu-hud-ax zu-hud-ax-max" data-zu-hud-f="axMax" aria-hidden="true"></span><span class="zu-hud-ax zu-hud-ax-min" data-zu-hud-f="axMin" aria-hidden="true"></span>' +
      '<div class="zu-hud-plot" data-zu-hud-f="plot"></div></div>' +   /* Lens＝body 级 Portal（WP02），不进 HUD 文档流 */
      '<div class="zu-hud-chart-cap zu-hud-dim" data-zu-hud-f="chartCap"' + (m.chart.cap && m.chart.mode === "none" ? "" : " hidden") + ">" + zuHudEsc(m.chart.cap) + "</div>" +
      '<div class="zu-hud-art-foot"><span data-zu-hud-f="avgLine"></span><span data-zu-hud-f="rangeText"></span><span data-zu-hud-f="asOf" hidden></span></div>' +
      "</article></div>";
    /* 底部耗时（WP01 稳定同行布局）：标题（V4.5 起带所述轮／请求的身份与请求数）｜进度条｜总值 grid 同行，阶段图例次行；标题文案随选择变化 */
    h += '<div class="zu-hud-sep"></div><div class="zu-hud-timerow"><span class="zu-hud-tt" data-zu-hud-f="tt"><strong data-zu-hud-f="bodyTitle"></strong> <span class="zu-hud-bodysub" data-zu-hud-f="bodySub"' + (m.bodySub ? "" : " hidden") + ">" + zuHudEsc(m.bodySub) + "</span></span>" +
      '<div class="zu-hud-seg zu-hud-timerow-bar" data-zu-hud-f="barRow" role="img" aria-label="' + zuHudEsc(L("耗时构成", "Time breakdown")) + '"></div>' +
      '<span class="zu-hud-wall" data-zu-hud-f="wall"></span></div><div data-zu-hud-f="body">' + zuHudBodyHtml(m.body) + "</div>";
    h += "</div>";
    return h;
  }
  function zuHudFields(root) {
    var f = root.__zuHudFields;
    if (f && f.__root === root) return f;
    f = { __root: root };
    var els = root.querySelectorAll("[data-zu-hud-f]"), i;
    for (i = 0; i < els.length; i++) f[els[i].getAttribute("data-zu-hud-f")] = els[i];
    root.__zuHudFields = f;
    return f;
  }
  function zuHudText(el, text) {
    var t = String(text == null ? "" : text);
    if (el && el.textContent !== t) el.textContent = t;
  }
  function zuHudHidden(el, hide) {
    if (!el) return;
    if (!!el.hidden !== !!hide) el.hidden = !!hide;
  }
  /* 归一坐标 → 绘图区百分比（左右 XPAD%、上下 YPAD%）。 */
  function zuHudPtAt(chart, p) {
    var yp = chart.ypad > 0 ? chart.ypad : ZU_HUD_YPAD, v = chart.hi > chart.lo && p.y != null ? (p.y - chart.lo) / (chart.hi - chart.lo) : 0.5;   // ypad：紧凑化后按绘图区真实高度换算的顶部留白（没写过时用缺省）
    var xp = ZU_HUD_XPAD;
    return { x: xp + p.x * (100 - 2 * xp), y: yp + (1 - v) * (100 - 2 * yp) };
  }
  /* 图形签名：数据点（x/y/key/t/reqs/bar/segs）＋轴界＋均速＋标签——语义字段全进签名，
   * 悬停/锁定/下钻只改类名与覆盖层，不进签名（不重建 SVG）。 */
  function zuHudChartSig(chart) {
    return chart.mode + "/" + (chart.kind || "") + "#" + chart.n + "#" + (chart.avg ? chart.avg.tps.toFixed(2) : "na") + "#" + chart.min.toFixed(2) + "#" + chart.max.toFixed(2) + "#" + chart.lo.toFixed(2) + "#" + chart.hi.toFixed(2) + "#" +
      chart.pts.map(function (p) { return p.x.toFixed(3) + ":" + (p.y == null ? "na" : p.y.toFixed(2)) + ":" + (p.key || "") + ":" + (p.t || 0) + ":" + (p.reqs | 0) + ":" + (p.bar == null ? "na" : p.bar.toFixed(3)) + ":" + (p.segs ? p.segs.map(function (s) { return s.key + "@" + s.frac.toFixed(3) + "=" + (s.color || ""); }).join("~") : "-"); }).join(",") + "#" +
      chart.xLabels.map(function (l) { return l.x.toFixed(3) + "=" + l.text; }).join("|") + "#y" + (chart.ypad || 0) +
      (chart.compare ? "#" + chart.compare.map(function (se) { return se.key + ":" + se.pts.map(function (q) { return q.y == null ? "na" : q.y.toFixed(2); }).join(","); }).join(";") : "");
  }
  function zuHudChartOf(chart) {
    var tl = zuHudIsNum(chart.lo) ? chart.lo : 0, th = zuHudIsNum(chart.hi) ? chart.hi : 0;
    if (!(th > tl)) { var tb = zuHudBounds(chart.min, chart.max); tl = tb.lo; th = tb.hi; }
    return { mode: chart.mode, kind: chart.kind, compare: chart.compare, n: chart.n, pts: chart.pts, min: chart.min, max: chart.max, lo: tl, hi: th,
      avg: chart.avg, xLabels: chart.xLabels, barsOff: chart.barsOff, maxReqs: chart.maxReqs, range: chart.range, ypad: chart.ypad };   // ypad 必须带上：主 SVG 的曲线／面积／均速线与 HTML 的点、柱、标签走同一个坐标换算
  }
  /* 主图 SVG（重写）：参考线（底 0.12／中发丝 0.07）＋窗口均速虚线（0.32，dash 2 3）＋内嵌
   * 请求量微柱（底对齐、高≤18% 绘图区、opacity .27）＋保形平滑曲线（分段拼 path，缺失断开）
   * ＋纵向渐变面积（0.24→0，实例独立渐变 ID）。全部 createElementNS。签名相同就整体跳过。 */
  function zuHudSpark(container, chart) {
    if (!container) return;
    var c = zuHudChartOf(chart), sig = zuHudChartSig(c);
    if (container.__zuHudSparkSig === sig) return;
    container.__zuHudSparkSig = sig;
    var kids = container.children ? Array.prototype.slice.call(container.children) : [];
    for (var k = kids.length - 1; k >= 0; k--) if (String(kids[k].tagName).toLowerCase() === "svg") container.removeChild(kids[k]);
    if (chart.mode === "none" || !chart.pts.length) return;
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    var gradId = "zuHudGrad" + (zuHudGradSeqGlobal = (typeof zuHudGradSeqGlobal === "undefined" ? 0 : zuHudGradSeqGlobal) + 1);   // 模块级单调：多实例同文档不撞 ID
    var defs = document.createElementNS(ns, "defs");
    var grad = document.createElementNS(ns, "linearGradient");
    grad.setAttribute("id", gradId);
    grad.setAttribute("x1", "0"); grad.setAttribute("y1", "0"); grad.setAttribute("x2", "0"); grad.setAttribute("y2", "1");
    var stop1 = document.createElementNS(ns, "stop");
    stop1.setAttribute("offset", "0"); stop1.setAttribute("stop-color", "currentColor"); stop1.setAttribute("stop-opacity", "0.24");
    var stop2 = document.createElementNS(ns, "stop");
    stop2.setAttribute("offset", "1"); stop2.setAttribute("stop-color", "currentColor"); stop2.setAttribute("stop-opacity", "0");
    grad.appendChild(stop1); grad.appendChild(stop2); defs.appendChild(grad); svg.appendChild(defs);
    function line(y, opacity, dash) {
      var ln = document.createElementNS(ns, "line");
      ln.setAttribute("x1", "0"); ln.setAttribute("x2", "100"); ln.setAttribute("y1", String(y)); ln.setAttribute("y2", String(y));
      ln.setAttribute("stroke", "currentColor"); ln.setAttribute("stroke-width", "1");
      ln.setAttribute("vector-effect", "non-scaling-stroke");
      ln.setAttribute("opacity", String(opacity));
      if (dash) ln.setAttribute("stroke-dasharray", dash);
      svg.appendChild(ln);
      return ln;
    }
    line(100, 0.12);          // 底部参考线（微柱与它对齐）
    line(50, 0.07);           // 中间发丝参考线
    var avgLine = null;
    if (chart.avg && zuHudIsNum(chart.avg.tps) && chart.avg.tps >= c.lo && chart.avg.tps <= c.hi) {
      var q = zuHudPtAt(c, { x: 0, y: chart.avg.tps });
      avgLine = line(q.y, 0.32, "2 3");   // 窗口均速虚线（与图例数值同源）
    }
    /* 微柱：底对齐最低参考线，中心对齐点 X；下钻模式不画（chart.barsOff） */
    if (!chart.barsOff) {
      for (k = 0; k < chart.pts.length; k++) {
        var bp = chart.pts[k];
        if (bp.bar == null || !(bp.bar > 0)) continue;
        /* 没有速度数值的「轮」不画微柱（2026-12-11 用户要求，与圆点、时间刻度同一口径）。汇总档里有请求、但还没有
         * 有效速度的桶（比如正在进行的这一小时）照旧保留微柱与刻度——那是基线就有的读法（core：有请求无有效速度的桶保留柱） */
        if (chart.mode === "turns" && (bp.y == null || !isFinite(bp.y))) continue;
        var hgt = bp.bar * ZU_HUD_BAR_FRAC * 100;
        var rect = document.createElementNS(ns, "rect");
        rect.setAttribute("x", (zuHudPtAt(c, bp).x - 1).toFixed(2));
        rect.setAttribute("y", (100 - hgt).toFixed(2));
        rect.setAttribute("width", "2");
        rect.setAttribute("height", hgt.toFixed(2));
        rect.setAttribute("rx", "0.6");
        rect.setAttribute("fill", "currentColor");
        rect.setAttribute("opacity", ZU_HUD_BAR_OPACITY);
        rect.setAttribute("data-zu-hud-bar", String(k));
        svg.appendChild(rect);
      }
    }
    /* V4.5 比较模式：每个模型一条折线，只连相邻的连续有效点（稀疏样本只画实点、不跨空档连线）；
     * 颜色＝模型身份色（图例同一份顺延结果）。 */
    if (chart.compare) {
      var cmpColors = {};
      for (k = 0; k < chart.legend.length; k++) cmpColors[chart.legend[k].key] = chart.legend[k].color;
      for (var cs = 0; cs < chart.compare.length; cs++) {
        var run = [];
        for (k = 0; k <= chart.compare[cs].pts.length; k++) {
          var cp = k < chart.compare[cs].pts.length ? chart.compare[cs].pts[k] : null;
          if (cp && cp.y != null && isFinite(cp.y)) { run.push(zuHudPtAt(c, { x: cp.x, y: cp.y })); continue; }
          if (run.length >= 2) {
            var cd = "M" + run[0].x.toFixed(2) + " " + run[0].y.toFixed(2);
            for (var q4 = 1; q4 < run.length; q4++) cd += "L" + run[q4].x.toFixed(2) + " " + run[q4].y.toFixed(2);
            var cpath = document.createElementNS(ns, "path");
            cpath.setAttribute("d", cd);
            cpath.setAttribute("fill", "none"); cpath.setAttribute("stroke", cmpColors[chart.compare[cs].key] || "currentColor");
            cpath.setAttribute("stroke-width", "1.7"); cpath.setAttribute("stroke-linejoin", "round"); cpath.setAttribute("stroke-linecap", "round"); cpath.setAttribute("vector-effect", "non-scaling-stroke");
            svg.appendChild(cpath);
          }
          run = [];
        }
      }
    }
    /* 曲线与面积：有效点连成一条（y=null 的空桶/空速点只跳过不切断——跨空档直连，点层照旧在
     * 实际点上），段内 ≥3 点走保形曲线、2 点直线、1 点只画点（HTML 点层负责）。面积整条闭合到 100。
     * V4.5：柱状图与比较模式不画这条合计折线（柱是 HTML 层；比较线在上面）。 */
    var segs = [], cur = [];
    for (k = 0; chart.kind !== "bars" && !chart.compare && k < chart.pts.length; k++) {
      var p = chart.pts[k];
      if (p.y != null && isFinite(p.y)) cur.push(p);
    }
    if (cur.length) segs.push(cur);
    for (k = 0; k < segs.length; k++) {
      var seg = segs[k];
      if (seg.length < 2) continue;
      var mapped = seg.map(function (p) { var q = zuHudPtAt(c, p); return { x: q.x, y: q.y }; });
      var mon = zuHudMonotone(mapped);
      var dPath = "M" + mapped[0].x.toFixed(2) + " " + mapped[0].y.toFixed(2);
      if (mon) {
        for (var si = 0; si < mon.length; si++) {
          dPath += "C" + mon[si].cx1.toFixed(2) + " " + mon[si].cy1.toFixed(2) + " " + mon[si].cx2.toFixed(2) + " " + mon[si].cy2.toFixed(2) + " " + mon[si].x.toFixed(2) + " " + mon[si].y.toFixed(2);
        }
      } else {
        dPath += "L" + mapped[1].x.toFixed(2) + " " + mapped[1].y.toFixed(2);
      }
      var path = document.createElementNS(ns, "path");
      path.setAttribute("d", dPath);
      path.setAttribute("fill", "none"); path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "1.7"); path.setAttribute("stroke-linejoin", "round"); path.setAttribute("stroke-linecap", "round"); path.setAttribute("vector-effect", "non-scaling-stroke");
      var area = document.createElementNS(ns, "path");
      area.setAttribute("d", dPath + "L" + mapped[mapped.length - 1].x.toFixed(2) + " 100L" + mapped[0].x.toFixed(2) + " 100Z");
      area.setAttribute("fill", "url(#" + gradId + ")"); area.setAttribute("stroke", "none");
      svg.appendChild(area); svg.appendChild(path);
    }
    container.appendChild(svg);
  }
  /* 底部图例（§16 精致微图元）：左＝均速图标+文案+值、竖线分隔、请求数图标；右＝模型 chips。
   * 下钻：均速文案换「本轮均速」，请求数与竖线隐藏不占位；模型图例 >1 才显示。 */
  /* 横坐标（0..1，相对绘图区）→ 最近的选择序号；点等距铺开并留 XPAD 内边距，单点恒为 0。 */
  function zuHudNearest(chart, x01) {
    if (!chart || !chart.n) return -1;
    if (chart.n === 1) return 0;
    var u = (x01 - ZU_HUD_XPAD / 100) / (1 - 2 * ZU_HUD_XPAD / 100);
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    return Math.round(u * (chart.n - 1));
  }
  /* 悬停贴线门（2026-12-12 用户要求「挨着折线才显示气泡」）：命中只看横坐标，所以绘图区里任何高度都会选中
   * 最近的点——鼠标在图里但离线很远时也出气泡。这里按指针横坐标在折线上线性插值出线的纵坐标，指针离线
   * 超过 ZU_HUD_HOVER_BAND 就当没悬停（与移出绘图区同一表现：气泡/竖线/大数字回到最新或锁定的那一轮）。
   * 宽容带取 16px：点本身 6–10px，线起伏大时不必精确压线；只按有速度数值的点插值，空档两侧各自取端点。 */
  var ZU_HUD_HOVER_BAND = 16;
  function zuHudNearCurve(plot, chart, clientX, clientY) {
    if (!chart || chart.mode === "none" || !chart.pts || !chart.pts.length) return false;
    var r = plot.__zuHudRect;
    if (!r) r = plot.__zuHudRect = plot.getBoundingClientRect();
    if (!(r.width > 0)) return false;
    /* 指针横坐标换算到与点同一坐标系：点按 zuHudPtAt 落在去掉左右各 XPAD% 的绘图区里，这里必须先扣掉同样的内边距
     * （V4.5 修：此前直接拿绘图区比例与点坐标比，差一个 XPAD 的横向偏移——单栏矮图上只差约 4px，双栏图变高、
     * 斜率变陡后差到约 10px，贴着第一个点上方的悬停会被判成离线远） */
    var fx = ((clientX - r.left) / r.width - ZU_HUD_XPAD / 100) / (1 - 2 * ZU_HUD_XPAD / 100), py = clientY - r.top, pts = chart.pts, i, lo = -1, hi = -1;
    for (i = 0; i < pts.length; i++) {
      var q = pts[i];
      if (q.y == null || !isFinite(q.y) || q.cov === "uncovered") continue;
      if (q.x <= fx && (lo < 0 || q.x > pts[lo].x)) lo = i;
      if (q.x >= fx && (hi < 0 || q.x < pts[hi].x)) hi = i;
    }
    if (lo < 0 && hi < 0) return false;
    var yOf = function (pt) { return zuHudPtAt(chart, pt).y / 100 * r.height; };   // 相对绘图区顶部的像素
    var lineY;
    if (lo >= 0 && hi >= 0 && pts[lo].x !== pts[hi].x) {
      var t = (fx - pts[lo].x) / (pts[hi].x - pts[lo].x);
      lineY = yOf(pts[lo]) * (1 - t) + yOf(pts[hi]) * t;
    } else lineY = yOf(pts[lo >= 0 ? lo : hi]);   // 指针在所有点之外的左右留白：按端点的纵坐标
    return Math.abs(py - lineY) <= ZU_HUD_HOVER_BAND;
  }
  function zuHudIndexAt(plot, clientX) {
    var chart = plot.__zuHudChart;
    if (!chart || chart.mode === "none") return -1;
    var r = plot.__zuHudRect;
    if (!r) r = plot.__zuHudRect = plot.getBoundingClientRect();
    if (!(r.width > 0)) return -1;
    var x = (clientX - r.left) / r.width;
    /* 没有速度数值的「轮」不参与悬停（它在图上什么都没画）：落到它那一列时取横向上最近的有数值的点。
     * 下钻的「—」请求 2026-12-14 起不画点、但整列悬停保留（数据层在）；汇总档留了微柱的空速桶照旧按横坐标命中 */
    var pts = chart.pts, hit = zuHudNearest(chart, x < 0 ? 0 : x > 1 ? 1 : x), xf = (x < 0 ? 0 : x > 1 ? 1 : x);
    if (chart.mode !== "turns" || hit < 0 || !pts[hit] || (pts[hit].y != null && isFinite(pts[hit].y))) return hit;
    var bestI = -1, bestD = Infinity;
    for (var hi = 0; hi < pts.length; hi++) {
      if (pts[hi].y == null || !isFinite(pts[hi].y) || pts[hi].cov === "uncovered") continue;
      var hd = Math.abs(pts[hi].x - xf);
      if (hd < bestD) { bestD = hd; bestI = hi; }
    }
    return bestI;
  }
  /* V4.5：筛选与比较集合只保留仍在本范围里的（切档、回包换代后）。数据到位的那一拍就核对：回包走 zuHudResync
   * 不经过 zuHudPrepare，只在装配里核对会等到下一拍才清——切档后有一拍还画着上一个范围的筛选（12-17 实测今天档）。
   * 旧信封（名单来自 models[].n，≤8＋other）不核对。改了状态返回 true，调用方就地再投影一次（只一次，不循环）。 */
  function zuHudValidateSel(hud, m) {
    var ents = m && m.chart && m.chart.rankEntries;
    if (!hud || !ents || !m.rank || !m.rank.loaded || m.rank.legacy) return false;
    var has = function (k) { for (var i = 0; i < ents.length; i++) if (ents[i] && zuHudKeyOf(ents[i].provider_id, ents[i].model_id) === k) return true; return false; };
    var changed = false;
    if (hud.filterKey && !has(hud.filterKey)) { hud.filterKey = ""; zuHudNote(hud, "lost"); changed = true; }
    if ((hud.compareIds || []).length) {
      var kept = hud.compareIds.filter(has);
      if (kept.length !== hud.compareIds.length) { hud.compareIds = kept; zuHudNote(hud, "dropped"); changed = true; }
    }
    return changed;
  }
  /* 就地重算：用最近一次装配好的输入、换一个选择再投影一次，只同步变化的节点（不重画浮层、不重查） */
  function zuHudResync(hud, el) {
    if (!hud || !hud.input || typeof zuHudModel !== "function") return false;
    var root = null;
    if (el && el.classList && el.classList.contains("zu-perf-hud")) root = el;
    else if (el && el.querySelector && el.querySelector(".zu-perf-hud")) root = el.querySelector(".zu-perf-hud");
    else if (el && el.closest) root = el.closest(".zu-perf-hud");
    if (!root) return false;
    var input = hud.input;
    input.now = Date.now(); input.selId = hud.selId; input.selLock = !!hud.selLock; input.lockId = hud.lockId;
    input.hoverIdx = hud.hoverIdx; input.range = hud.range; input.drillId = hud.drillId; input.evicted = false;
    zuHudInputState(hud, input);   // V4.5：筛选、比较、图种、粒度、搜索、排序与一次性提示
    var h0 = typeof root.offsetHeight === "number" ? root.offsetHeight : -1;   // WP05：高度没变就不重锚（悬停不引起 HUD 重新定位）
    hud.model = zuHudModel(input);
    if (zuHudValidateSel(hud, hud.model)) { zuHudInputState(hud, input); hud.model = zuHudModel(input); }   // 筛选／比较集合按本范围核对一次
    var ok = zuHudSync(root, hud.model, hud);
    if (ok && typeof hud.reposition === "function") {
      var h1 = typeof root.offsetHeight === "number" ? root.offsetHeight : -1;
      var pf = root.__zuHudFields;
      if (pf && pf.plot) pf.plot.__zuHudRect = null;   // 几何缓存每拍都作废（便宜）：高度没变但位置变了（滚动/缩放）也不能用旧矩形
      if (h1 !== h0) hud.reposition();                  // WP05：只有高度变了才重锚，悬停不引起 HUD 重新定位
    }
    return ok;
  }
  function zuHudHover(hud, plot, idx) {
    if (!hud || !hud.model || !hud.model.chart) return;
    if (idx < 0) {   // 指针移出绘图区：有锁定就回到锁定的对象，没有就回到最新
      if (hud.hoverIdx < 0) return;
      hud.hoverIdx = -1; hud.selId = hud.lockId; hud.focusModel = "";
    } else {
      var pts = hud.model.chart.pts;
      if (!pts || !pts[idx] || (hud.hoverIdx === idx && hud.selId === zuHudPointSelId(hud.model.chart, idx))) return;
      hud.hoverIdx = idx; hud.selId = zuHudPointSelId(hud.model.chart, idx);
      /* V4.5：所述点能认出单一模型（单模型轮／请求点／筛选态）就瞬时聚焦它——左栏行与图例 chip 高亮，不改统计、排序、滚动 */
      hud.focusModel = pts[idx] && pts[idx].key && !hud.model.chart.compare ? pts[idx].key : "";
    }
    zuHudResync(hud, plot);
  }
  function zuHudPointSelId(chart, idx) {
    var p = chart.pts[idx];
    if (!p) return "";
    if (chart.mode === "drill" || chart.mode === "requests") return p.req && String(p.req.id) || "";
    if (chart.mode === "turns") return p.turn && p.turn.id || "";
    return "";
  }
  function zuHudLockAt(hud, plot, idx) {
    var chart = hud && hud.model && hud.model.chart ? hud.model.chart : null;
    if (!chart || idx < 0 || !chart.pts[idx]) return false;
    if (chart.mode === "turns") {
      var turn = chart.pts[idx].turn;
      if (turn && turn.reqs + (turn.subReqs || 0) > 1) {   // 多请求轮（主+子）：点击=下钻（§20.2）
        hud.drillId = turn.id; hud.selId = ""; hud.lockId = ""; hud.selLock = false; hud.hoverIdx = -1;
        return zuHudResync(hud, plot) !== false;
      }
    }
    var id = zuHudPointSelId(chart, idx);
    if (!id) return false;   // 没有可点对象（汇总档的桶点）：什么都没动
    hud.lockId = hud.lockId === id ? "" : id;
    hud.selLock = !!hud.lockId; hud.selId = hud.lockId || id;
    return zuHudResync(hud, plot) !== false;   // 返回动没动：键盘处理按它决定要不要武装「合成离开不收」的守卫
  }
  /* 当前所述选择的序号：指针悬停 → 已选（锁定）→ 最新。只读运行态，不触发布局。 */
  function zuHudCurIdx(hud) {
    var chart = hud && hud.model && hud.model.chart ? hud.model.chart : null;
    if (!chart || !chart.n) return -1;
    if (hud.hoverIdx >= 0 && chart.pts[hud.hoverIdx]) return hud.hoverIdx;
    var i = hud.selId ? -1 : -1;
    for (var k = 0; k < chart.pts.length; k++) if (zuHudPointSelId(chart, k) === String(hud.selId || "")) { i = k; break; }
    return i >= 0 ? i : chart.n - 1;
  }
  function zuHudArrow(hud, plot, dir, toEnd) {
    var chart = hud && hud.model ? hud.model.chart : null;
    if (!chart || chart.mode === "none" || !chart.n) return false;
    var cur = zuHudCurIdx(hud);
    var idx = toEnd ? (dir > 0 ? chart.n - 1 : 0) : Math.max(0, Math.min(chart.n - 1, (cur < 0 ? chart.n - 1 : cur) + dir));
    /* 没有速度数值的轮在图上什么都没画（鼠标也悬停不到它）：方向键同样迈过去。到头键往回收到最近的有效点；
     * 那个方向上走到头也没碰到有速度的轮（或整张图都没有）就不动——也不把悬停落到看不见的点上 */
    for (var probe = idx, hop = toEnd ? -dir : dir; chart.mode === "turns" && chart.pts[probe] && (chart.pts[probe].y == null || !isFinite(chart.pts[probe].y)); ) {
      if (probe + hop < 0 || probe + hop > chart.n - 1) return false;
      probe += hop;
    }
    idx = probe;
    var same = hud.hoverIdx === idx;   // 所述点原本就是它（已在最右再按右键、已在最新再按 End）：没动
    hud.hoverIdx = idx; hud.selId = zuHudPointSelId(chart, idx);
    if (hud.lockId) hud.lockId = zuHudPointSelId(chart, idx) || hud.lockId;
    var ok = zuHudResync(hud, plot);
    return same ? false : ok;   // 调用方按「动没动」决定要不要武装「合成离开不收」的守卫
  }
  /* Esc 分层（§20.2＋V4.5）：窄屏排行覆盖页 → 锁定 → 下钻 → 比较模式 → 筛选 → 搜索 → 既有收起链。
   * zuHudHasLayers 给两个入口的捕获监听用：有任何一层在就先由这里接住 Esc（浮层不收）。 */
  function zuHudHasLayers(hud) {
    return !!(hud && (hud.rankOpen || hud.lockId || hud.selLock || hud.drillId || hud.compareOn || hud.filterKey || hud.query));
  }
  function zuHudClearSel(hud, root) {
    if (!hud) return false;
    if (hud.rankOpen) { hud.rankOpen = false; return zuHudResync(hud, root); }
    if (hud.lockId || hud.selLock) { hud.selId = ""; hud.lockId = ""; hud.selLock = false; hud.hoverIdx = -1; return zuHudResync(hud, root); }
    if (hud.drillId) { hud.drillId = ""; hud.selId = ""; hud.hoverIdx = -1; return zuHudResync(hud, root); }
    if (hud.compareOn) { hud.compareOn = false; return zuHudResync(hud, root); }
    if (hud.filterKey) { hud.filterKey = ""; return zuHudResync(hud, root); }
    if (hud.query) return zuHudSetQuery(hud, root, "");
    if (!hud.selId && hud.hoverIdx < 0) return false;
    hud.selId = ""; hud.hoverIdx = -1;
    return zuHudResync(hud, root);
  }
  /* V4.5 运行态 → 装配输入（就地重算与每拍装配共用）：一次性提示只在停留时长内有效。 */
  function zuHudInputState(hud, input) {
    var now = Date.now();
    input.filterKey = hud.filterKey || ""; input.compareOn = !!hud.compareOn; input.compareIds = hud.compareIds || [];
    input.chartKind = hud.chartKind || ""; input.gran = hud.gran || "turn"; input.query = hud.query || ""; input.rankSort = hud.rankSort || "speed";
    input.rankOpen = !!hud.rankOpen; input.gen = hud.gen | 0;
    input.rankNote = hud.rankNote && now - (hud.rankNoteAt || 0) < ZU_HUD_RANK_NOTE_MS ? hud.rankNote : "";
  }
  function zuHudNote(hud, n) { hud.rankNote = n; hud.rankNoteAt = Date.now(); }
  function zuHudResetSel(hud) {
    if (hud) { hud.selId = ""; hud.lockId = ""; hud.selLock = false; hud.hoverIdx = -1; hud.selGen = (hud.selGen | 0) + 1; hud.rankOpen = false; hud.locateAt = 0; hud.focusModel = ""; }
    if (typeof zuHudLensHide === "function") zuHudLensHide();   // 浮层收起：Lens 一并藏（Portal 在 body 级，不随 HUD DOM 消亡）
  }
  /* 时间尺度切换 / 返回主图（主浮层与精简 chip 的浮层共用）。范围切换＝「图表语义」切换，
   * 失效锁定与下钻一并释放（§20：范围切换按明确规则释放失效锁定）；「性能洞察」由实例侧处理。 */
  function zuHudOverviewEntry(hud, range) {
    /* 目标档的合法数据位：没有就给固定 loading 位（渲染端画骨架），绝不借用其它档的数据 */
    if (!hud.overviews) hud.overviews = {};
    if (!hud.overviews[range]) hud.overviews[range] = { state: "loading", data: null, at: 0, pending: false, reqAt: 0, seq: 0, coverage: null, asOfMs: null };
    return hud.overviews[range];
  }
  /* G04 完整下钻（每拍至多取一页）：预览被采样的轮按需读全量逐次请求。分页＝游标续传
   * （cursor_expired 就地作废重读首页）；竞态＝会话代次 hud.gen ＋ 本条目请求序号 seq
   * 双重核对，迟到/换代回包一律丢弃；条目回包身份核验（turn/session 必须匹配）防串轮。 */
  function zuHudDrillEnsure(hud, sid, turn, now) {
    if (!hud.drills) hud.drills = {};
    var tid = String(turn.id);
    var e = hud.drills[tid];
    /* 回传条目本体（state/done/items 原位更新）：模型当拍读到的引用在回包 resync 后仍可见 */
    if (!e) e = hud.drills[tid] = { turnId: tid, state: "loading", items: [], cursor: null, done: false, pending: false, reqAt: 0, seq: 0, reason: "" };
    /* 每拍至多一页；出错才吃 1s 退避（成功续页不吃——用户正等全量，页数本就有界） */
    if (!e.pending && !e.done && (e.state !== "error" || now - (e.reqAt || 0) >= 1000)) {
      var seq = (e.seq = (e.seq | 0) + 1);
      var gen = hud.gen | 0;
      e.pending = true; e.reqAt = now;
      /* G07：query_id 过内核白名单（^[A-Za-z0-9_.:-]{1,64}$）——轮 id 先净化再拼；
       * 回包身份核验用同一个净化值（信封回显 query_id，串轮回包在入口拦下）。 */
      var qid = ("hud-drill-" + tid).replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 64);
      var q = { schema_version: 1, scope: { kind: "turn", session_id: sid, turn_id: tid },
        limit: 200, tz_offset_min: -new Date().getTimezoneOffset(), query_id: qid };
      if (e.cursor) q.cursor = e.cursor;
      try {
        pluginRequest("perf-requests", { query: q }, function (reply) {
          if ((hud.gen | 0) !== gen) return;             // 会话换代：迟到回包整包丢弃
          var cur = hud.drills[tid];
          if (!cur || cur.seq !== seq) return;           // 已有更新的请求：旧回包丢弃
          cur.pending = false;
          var perf = reply && reply.perf;
          if (reply && reply.ok === true && perf && perf.op === "requests" && perf.ok === true &&
              perf.query_id === qid &&
              perf.data && Array.isArray(perf.data.items)) {
            var ok = true, k;
            for (k = 0; k < perf.data.items.length; k++) {
              var it = perf.data.items[k];
              if (!it) { ok = false; break; }
              /* 主会话的行仍严格校验（防跨轮串页的 fail-closed 护栏）；确认子会话的行
               * （2026-12-14 入轮）带子会话自己的 session_id/turn_id，凭内核只在该轮作用域
               * 下发的 is_child+source 标记放行。按会话分区：本会话行必须 turn_id 相符——
               * HUD 主会话本身是子会话时（parent_id 非空）它的主行也带 is_child，不能凭标记跳过校验 */
              if (it.session_id === sid) {
                if (it.turn_id !== tid) { ok = false; break; }
              } else if (!(it.is_child && it.source === "sub")) { ok = false; break; }
            }
            if (ok) {
              for (k = 0; k < perf.data.items.length; k++) cur.items.push(perf.data.items[k]);
              cur.state = "ready"; cur.reason = "";
              if (perf.next_cursor && cur.items.length < 2000) cur.cursor = perf.next_cursor;
              else { cur.done = true; cur.cursor = null; cur.capped = !!(perf.next_cursor); }   // R1-P3：封顶时如实标注（>2000 请求的轮不再冒充全量）
            } else { cur.state = "error"; cur.reason = "alien_rows"; cur.cursor = null; cur.items.length = 0; }
          } else {
            var code = (perf && perf.error && perf.error.code) || (reply && reply.reason) || "error";
            if (code === "cursor_expired") {   // 窗内数据变了：整段作废重读（下一拍从首页开始）
              cur.items.length = 0; cur.cursor = null; cur.done = false; cur.state = "loading"; cur.reason = "";
            } else { cur.state = "error"; cur.reason = String(code); cur.cursor = null; cur.items.length = 0; }   // R1-P2：中段错误重读首页，旧页不残留（防图点成倍重复）
          }
          if (hud.root) zuHudResync(hud, hud.root);   // 回包即刷（§10.4）
        });
      } catch (err) { e.pending = false; e.state = "error"; e.reason = "request_failed"; }
    }
    return e;
  }
  function zuHudComparePick(hud, root, key) {
    var r = zuHudCompareToggle(hud.compareIds || [], key);
    hud.compareIds = r.ids;
    if (r.note) zuHudNote(hud, r.note);
    return zuHudResync(hud, root);
  }
  /* 动作（主浮层与精简 chip 的浮层共用；el 是被点的控件，模型键从它的 data-zu-hud-key 读回）。
   * V4.5 新增：pick（排行行／图例 chip——普通模式点选筛选、再点恢复；比较模式进出集合）、clear-filter、
   * sort-speed／sort-share、compare、kind-bars／kind-trend、gran-turn／gran-request、rank-toggle、locate。 */
  function zuHudAct(hud, root, act) {
    if (act === "back" && hud) { hud.drillId = ""; hud.selId = ""; hud.lockId = ""; hud.selLock = false; hud.hoverIdx = -1; return zuHudResync(hud, root); }
    if (act === "search") return false;   // 搜索框自己处理 input／compositionend／Esc（见 zuHudWireSearch），不接管点击
    var srcEl = arguments[3], actEl = srcEl && srcEl.closest ? srcEl.closest("[data-zu-hud-act]") : srcEl;   // 点中的可能是行里的文字／色点：键挂在控件本体上
    var key = zuHudKeyOfEl(actEl || srcEl);
    if (act === "pick" && hud && key) {
      if (hud.compareOn) return zuHudComparePick(hud, root, key);
      hud.filterKey = hud.filterKey === key ? "" : key;
      return zuHudResync(hud, root);
    }
    if (act === "clear-filter" && hud && hud.filterKey) { hud.filterKey = ""; return zuHudResync(hud, root); }
    if ((act === "sort-speed" || act === "sort-share") && hud) {
      var srt = act === "sort-share" ? "share" : "speed";
      if (hud.rankSort === srt) return false;
      hud.rankSort = srt;
      return zuHudResync(hud, root);
    }
    if (act === "compare" && hud) {
      hud.compareOn = !hud.compareOn;
      /* 初选＝最近使用与请求最多（两者相同只一个）；不足两个时右栏引导补选 */
      if (hud.compareOn && !(hud.compareIds || []).length && hud.model && hud.model.rank && hud.model.rank.loaded && !hud.model.rank.legacy) {
        hud.compareIds = Object.keys(zuHudEmphasis(hud.model.chart.rankEntries || [], hud.model.rank.lastKey));   // 范围级全部身份：搜索词不改变初选
      }
      return zuHudResync(hud, root);
    }
    if ((act === "kind-bars" || act === "kind-trend") && hud) {
      var kd = act === "kind-bars" ? "bars" : "trend";
      if (hud.chartKind === kd && !hud.compareOn) return false;
      hud.chartKind = kd; hud.compareOn = false;
      return zuHudResync(hud, root);
    }
    if ((act === "gran-turn" || act === "gran-request") && hud) {
      var gr = act === "gran-request" ? "request" : "turn";
      if (hud.gran === gr) return false;
      if (gr === "request" && !(hud.model && hud.model.chart.granOk)) return false;   // 门不过（置灰）：点了不动
      hud.gran = gr; hud.selId = ""; hud.lockId = ""; hud.selLock = false; hud.hoverIdx = -1;
      return zuHudResync(hud, root);
    }
    if (act === "rank-toggle" && hud) { hud.rankOpen = !hud.rankOpen; return zuHudResync(hud, root); }
    if (act === "locate" && hud) {
      if (hud.query) hud.query = "";   // 搜索排除了目标行：先清搜索再定位（明确可见，不悄悄滚到别处）
      hud.locateAt = Date.now();
      return zuHudResync(hud, root);
    }
    var m = /^range-(recent|today|7d|30d)$/.exec(String(act || ""));
    if (m && hud) {
      if (hud.range === m[1]) return false;
      hud.range = m[1]; hud.drillId = ""; hud.selId = ""; hud.lockId = ""; hud.selLock = false; hud.hoverIdx = -1;
      /* V4.5：筛选与比较集合跨档保留，仍在本范围里的才留——数据到位后由 zuHudPrepare 核对，丢失的清掉并提示 */
      /* F04 Tab 原子切换：数据作用域/统计粒度/图表快照与选中态同一拍更新——hud.input 会被
       * zuHudResync 复用，range 换了 overview 还指着上一档就会闪现上一范围的数据。 */
      if (hud.input) {
        hud.input.range = hud.range;
        hud.input.overview = hud.range === "recent" ? null : zuHudOverviewEntry(hud, hud.range);
        /* 汇总请求原本只在周期装配（zuHudPrepare）里发起；下面的 zuHudResync 只重算模型、不走它——
         * 请求要等下一拍才发出（2026-12-12 实测：点击到请求入队 212–249ms）。切档是用户动作：
         * 这一拍直接调「发起汇总请求」那一小块（命中 30 秒缓存或在途时它什么都不做）。 */
        if (hud.input.enrichWant) zuHudOverviewEnsure(hud, hud.input, Date.now());
      }
      return zuHudResync(hud, root);
    }
    return false;
  }
  /* 绘图区的监听：每个绘图区元素只接一次（随浮层 DOM 一起销毁）。指针移动合并到下一帧，且只在命中序号变化时才重算。 */
  function zuHudWire(plot, hud) {
    if (plot.__zuHudWired) return;
    plot.__zuHudWired = true;
    var frame = 0, pendingX = 0, pendingY = 0, gen = 0;
    function apply() {   // 离线太远（贴线门不过）＝没悬停；点击与键盘换点不走这道门（仍是按横坐标命中）
      frame = 0; if (gen !== (hud.selGen | 0)) return;
      var idx = zuHudIndexAt(plot, pendingX), hit = idx >= 0 ? plot.__zuHudChart.pts[idx] : null;
      /* 贴线门只管有线可挨的点：下钻的「—」请求列（2026-12-14 起不画点）与汇总档留了微柱的空速桶本身就是悬停对象，按横坐标命中即可。
       * V4.5：只有折线图走这道门——柱状图与比较模式按横坐标命中整列（指针按 x 命中整列） */
      if (hit && hit.y != null && isFinite(hit.y) && plot.__zuHudChart.kind === "trend" && !plot.__zuHudChart.compare && !zuHudNearCurve(plot, plot.__zuHudChart, pendingX, pendingY)) idx = -1;
      zuHudHover(hud, plot, idx);
    }
    plot.addEventListener("pointerenter", function () { plot.__zuHudRect = null; });
    plot.addEventListener("pointermove", function (e) {
      pendingX = e.clientX; pendingY = e.clientY; gen = hud.selGen | 0;
      if (!frame) frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(apply) : (apply(), 0);
    });
    plot.addEventListener("pointerleave", function (e) {
      if (frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      frame = 0;
      if (typeof zuHudLensHold === "function" && zuHudLensHold("plot", function () { zuHudHover(hud, plot, -1); }, e.clientX, e.clientY)) return;   // 指针进了气泡：悬停保持，真离开气泡再清
      zuHudHover(hud, plot, -1);   // 真离开：有锁定就回到锁定的对象、没有回到最新；瞬时聚焦一并清
    });
    plot.addEventListener("click", function (e) { zuHudLockAt(hud, plot, zuHudIndexAt(plot, e.clientX)); });
    var focusEl = plot.parentNode || plot;
    focusEl.addEventListener("keydown", function (e) {
      /* 输入法合成中不处理任何按键（图例 chips／排行行是按钮，不是输入框，这里只是兜底） */
      if (e.isComposing) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); zuHudArrow(hud, plot, e.key === "ArrowRight" ? 1 : -1); }
      else if (e.key === "Home") { e.preventDefault(); e.stopPropagation(); zuHudArrow(hud, plot, -1, true); }
      else if (e.key === "End") { e.preventDefault(); e.stopPropagation(); zuHudArrow(hud, plot, 1, true); }
      else if ((e.key === " " || e.key === "Enter") && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); zuHudLockAt(hud, plot, zuHudCurIdx(hud)); }
      else if (e.key === "Escape" && zuHudClearSel(hud, plot)) { e.preventDefault(); e.stopPropagation(); }
    });
    focusEl.addEventListener("focusout", function () {
      if (hud.focusModel) { hud.focusModel = ""; zuHudResync(hud, plot); }
      if (hud.lockId || hud.drillId || !hud.selId) return;
      hud.selId = ""; hud.hoverIdx = -1; zuHudResync(hud, plot);
    });
  }
  /* 文本量宽（有界、单例）：每套字体只量一次「数字」与「小数点」的步进（tabular-nums 下每个数字同宽），
   * 标签宽＝各字符步进之和——量测与渲染同一字体口径，也不在 pointermove 里重量。无 canvas 的沙箱退回
   * 与 X 轴标签同口径的估算（0.6em/字符）。 */
  var ZU_HUD_MEASURE = { cv: null, ctx: null, font: "", digit: 0, dot: 0 };
  function zuHudTextMeasurer(fontCss) {
    var m = ZU_HUD_MEASURE;
    if (m.font !== fontCss) { m.font = fontCss; m.digit = 0; m.dot = 0; }
    if (!(m.digit > 0)) {
      var px = (String(fontCss).match(/(\d+(?:\.\d+)?)px/) || [])[1] || 10, ctx = null;   // 字号按 px 词元取：串首可能是字重
      try {
        if (!m.cv && typeof document !== "undefined" && document.createElement) {
          m.cv = document.createElement("canvas");
          m.ctx = m.cv && typeof m.cv.getContext === "function" ? m.cv.getContext("2d") : null;
        }
        ctx = m.ctx;
      } catch (e) { ctx = null; }
      if (ctx && typeof ctx.measureText === "function") {
        try {
          ctx.font = fontCss;
          /* 渲染端是 tabular-nums（等宽数字），而 canvas 不吃 font-variant-numeric：量 0–9 取最大步进，
           * 才是等宽数字的真实宽度（只量 "0" 在比例数字字体下会低估，标签就会互相压或越界） */
          for (var di = 0; di < 10; di++) { var dw = ctx.measureText(String(di)).width; if (dw > m.digit) m.digit = dw; }
          m.dot = ctx.measureText(".").width;
        } catch (e2) { m.digit = 0; m.dot = 0; }
      }
      if (!(m.digit > 0)) { m.digit = px * 0.6; m.dot = px * 0.3; }
      if (!(m.dot > 0)) m.dot = m.digit * 0.5;
    }
    return function (text) {
      var s = String(text), w = 0;
      for (var i = 0; i < s.length; i++) w += s.charAt(i) === "." ? m.dot : m.digit;
      return w;
    };
  }
  /* 柱状图数值标签的排数（V4.6）：点很多、一格容不下一枚「000.0」标签（标签宽＋间距 > 格宽）时叠成两排，否则一排。
   * 排数同时决定绘图区顶部要留多高（zuHudSync 里换算 chart.ypad）与布局算法的叠排上限——两处同一公式。 */
  function zuHudLabelRows(chart, plotW, labelPx) {
    if (!chart || chart.kind !== "bars" || chart.compare || !(chart.n > 1) || !(plotW > 0)) return 1;
    return Math.min(2, Math.ceil(chart.n * (labelPx * 3 + 4) / plotW));
  }
  /* 标签字体口径：字号默认取渲染端计算值（跟随宿主 --ui-font-size，量宽与渲染同源），传了 px 就用固定值
   * （迷你图 SVG 文本的 font-size 是属性值，不走继承）；字重传该层用到的最大字重，量宽偏保守不压字。 */
  function zuHudLabelFont(el, px, weight) {
    var fam = "sans-serif", cs = null;
    try {
      if (el && typeof getComputedStyle === "function") {
        cs = getComputedStyle(el);
        if (cs && cs.fontFamily) fam = cs.fontFamily;
      }
    } catch (e) { cs = null; }
    if (!(px > 0) && cs) { var f = parseFloat(cs.fontSize); if (f > 0) px = f; }
    if (!(px > 0)) px = 10;
    return { px: px, css: (weight || 400) + " " + px + "px " + fam };
  }
  /* 主图数值标签层（HTML）：只读布局结果，按签名闸重建——数据/几何/绘图区尺寸/字号变了才重排；
   * 悬停与锁定只改类名（zuHudLabelsSelSync），不重算布局、不重量宽、不动数据点、不发请求。 */
  function zuHudLabelsSync(plot, chart, sig) {
    var holder = plot.__zuHudDls;
    if (!holder) {
      holder = plot.__zuHudDls = document.createElement("div");
      holder.className = "zu-hud-dl-holder";
      holder.setAttribute("aria-hidden", "true");
      plot.appendChild(holder);
    }
    if (!chart || chart.mode === "none" || !chart.pts) {   // 空档/骨架：排队的 rAF 重试链也不许把旧标签画回来
      holder.innerHTML = ""; holder.__zuHudSig = null; holder.__zuHudObstacles = null;
      return;
    }
    var w = plot.clientWidth, h = plot.clientHeight;
    if (!(w > 0) || !(h > 0)) {   // 还没布局：按 0 宽落位会把标签全判成冲突，这拍不画（与 X 轴标签同一处理）
      holder.__zuHudTries = (holder.__zuHudTries | 0) + 1;
      if (holder.__zuHudTries <= 60 && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(function () { if (plot.__zuHudChart) zuHudLabelsSync(plot, plot.__zuHudChart, zuHudChartSig(plot.__zuHudChart)); });
      }
      return;
    }
    holder.__zuHudTries = 0;
    var font = zuHudLabelFont(holder, 0, 600);
    var lsig = (sig || zuHudChartSig(chart)) + "@" + (w | 0) + "x" + (h | 0) + "@" + font.px;
    if (holder.__zuHudSig === lsig) return;
    holder.__zuHudSig = lsig;
    holder.innerHTML = "";
    var inPts = [], bars = [], i, n = chart.pts.length;
    for (i = 0; i < n; i++) {
      var p = chart.pts[i];
      /* 与点层同口径：不画点的位置不出标签，也不留「点」的障碍（未读取的桶、无有效速度的点/轮——下钻的「—」请求 2026-12-14 起同样不画：悬在中线的占位点读着像一个速度） */
      var noSpeed = p.y == null || !isFinite(p.y), drawn = p.cov !== "uncovered" && !noSpeed;
      var barDrawn = !chart.barsOff && p.bar > 0 && !(chart.mode === "turns" && noSpeed);   // 微柱层画不画这根柱，这里就留不留它的障碍（zuHudSpark 同口径）
      if (!drawn && !barDrawn) continue;
      var q = zuHudPtAt(chart, p), px = q.x / 100 * w, py = q.y / 100 * h;
      if (drawn) {
        /* 圆点占位半径：混合模型比例环 7 / 选中 5 / 其余 4（比普通圆点 3 多留 1px——悬停把圆点放大到 5
         * 并加 2px 背景环时，已落位的标签仍不贴环） */
        var rad = p.segs ? 8 : (i === chart.selIdx ? 7 : (i === chart.pts.length - 1 ? 6 : 4));   // 比例环 8／选中 7／最新 6（紧凑后最新点直径 10）／其余 4
        inPts.push({ id: i, x: px, y: py, value: p.y, radius: rad, selected: i === chart.selIdx });
      }
      if (barDrawn) {   // 请求量微柱也算障碍（2% 宽、底对齐）：标签不压柱
        var bw = w * 0.02, bh = p.bar * ZU_HUD_BAR_FRAC * h;
        bars.push({ left: px - bw / 2, top: h - bh, right: px + bw / 2, bottom: h });
      }
    }
    if (chart.compare) {   // V4.5 比较模式：各模型自己的点也是障碍——合计点自己的数值标签不去压它们（12-17 实测最新点的标签被比较点盖住）
      for (i = 0; i < chart.compare.length; i++) for (var cj2 = 0; cj2 < chart.compare[i].pts.length; cj2++) {
        var cp3 = chart.compare[i].pts[cj2];
        if (cp3.y == null || !isFinite(cp3.y)) continue;
        var cq3 = zuHudPtAt(chart, cp3), cx3 = cq3.x / 100 * w, cy3 = cq3.y / 100 * h;
        bars.push({ left: cx3 - 4, top: cy3 - 4, right: cx3 + 4, bottom: cy3 + 4 });
      }
    }
    if (chart.kind === "bars" && !chart.compare) {   // V4.5 柱状：大柱本身也是障碍——放不下的标签宁可藏起来，不许印进柱身（12-17 用户实测：灰字印在灰柱上没法读）
      var bbw = Math.min(20, w / Math.max(1, chart.n) * 0.63), bj;   // 与样式 .zu-hud-bar 同一上限 20px
      for (bj = 0; bj < chart.pts.length; bj++) {
        var bpt = chart.pts[bj];
        if (bpt.cov === "uncovered" || bpt.y == null || !isFinite(bpt.y)) continue;
        var bq5 = zuHudPtAt(chart, bpt), bx5 = bq5.x / 100 * w;
        bars.push({ left: bx5 - bbw / 2, top: bq5.y / 100 * h, right: bx5 + bbw / 2, bottom: h });
      }
    }
    holder.__zuHudObstacles = bars;   // 给核对用：障碍条数应等于实际画出来的「无标签的点」＋微柱（柱状另加大柱）
    var pri = zuHudLabelPriority(inPts);
    for (i = 0; i < inPts.length; i++) inPts[i].priority = pri[i];
    var res = zuHudLayoutDataLabels(inPts, { left: 0, top: 0, right: w, bottom: h },
      { measure: zuHudTextMeasurer(font.css), fontPx: font.px, gap: 4, pad: 2, obstacles: bars, stack: zuHudLabelRows(chart, w, font.px) - 1 });   // 柱状图单排放不下时往上再叠一排（V4.6；顶部留白已按排数留足）
    for (i = 0; i < res.length; i++) {
      if (!res[i].visible) continue;
      var sp = document.createElement("span");
      sp.className = "zu-hud-dl";
      sp.setAttribute("data-zu-hud-i", String(res[i].id));   // chart.pts 下标（跳过不画的点后 inPts 下标会错位，id 才是同一坐标系）
      sp.textContent = res[i].text;
      sp.style.left = res[i].x.toFixed(1) + "px";
      sp.style.top = res[i].y.toFixed(1) + "px";
      sp.style.transform = res[i].anchor === "middle" ? "translateX(-50%)" : (res[i].anchor === "end" ? "translateX(-100%)" : "none");
      holder.appendChild(sp);
    }
  }
  /* 选中/最新态只改类名：悬停不重排、不重建标签节点（布局结果已含标签框，取用即可）。 */
  function zuHudLabelsSelSync(plot, chart) {
    var holder = plot.__zuHudDls;
    if (!holder || !holder.querySelectorAll) return;
    var labs = holder.querySelectorAll(".zu-hud-dl"), k, last = chart.pts.length - 1;
    for (k = 0; k < labs.length; k++) {
      var pi = parseInt(labs[k].getAttribute("data-zu-hud-i") || "", 10);
      if (!(pi >= 0)) continue;
      var want = "zu-hud-dl" + (pi === last && chart.mode !== "drill" ? " zu-hud-dl-last" : "") + (pi === chart.selIdx ? " zu-hud-dl-on" : "");
      if (labs[k].getAttribute("class") !== want) labs[k].setAttribute("class", want);
    }
  }
  /* 数据点、比例环、准线、数值标签、X 轴标签、Hover Lens：数据变了才重建（签名闸）；
   * 选择变化只改类名与位置。X 轴标签碰撞跳标：放一遍 DOM 逐个量，与已接受的重叠就藏。 */
  function zuHudPlotSync(plot, chart, hud) {
    if (!plot || chart.mode === "none") {   // 空档/骨架：把上一张图留下的数据面摘净，数据回来按签名重建
      zuHudLensHide();
      /* 骨架/空档同样要摘净旧数据面：切档读取中时旧点与 X 标签残留会叠在「读取中…」骨架上（丑之源）。
       * xh 十字线与标签 holder 是常驻节点（引用保留），只藏线、清内容。 */
      if (plot) {
        var olds = plot.querySelectorAll(".zu-hud-pt,.zu-hud-pring,.zu-hud-bars"), oi;
        for (oi = olds.length - 1; oi >= 0; oi--) plot.removeChild(olds[oi]);
        plot.__zuHudDotsSig = null;   // 下次有数据强制重建点层
        var xs = plot.__zuHudAxXs;
        if (xs) { xs.innerHTML = ""; xs.__zuHudSig = ""; }
        if (plot.__zuHudXh) zuHudHidden(plot.__zuHudXh, true);
        /* 数值标签层同理：摘掉上一张图留下的标签（本层随主图点层走） */
        if (plot.__zuHudDls) { plot.__zuHudDls.innerHTML = ""; plot.__zuHudDls.__zuHudSig = null; plot.__zuHudDls.__zuHudObstacles = null; }
        /* 当前图表的引用一并作废：数值标签与 X 标签各有一条「等布局量出尺寸再画」的延迟重绘链，回来时靠这个引用
         * 决定画不画——留着上一张图的，它们就会把上一张图的标签与刻度画到骨架上 */
        plot.__zuHudChart = null;
      }
      return;
    }
    if (hud) plot.__zuHudHud = hud;
    if (plot.__zuHudHud) zuHudWire(plot, plot.__zuHudHud);
    var sig = zuHudChartSig(chart);
    if (plot.__zuHudDotsSig !== sig) {
      plot.__zuHudDotsSig = sig; plot.__zuHudRect = null;
      for (var old = plot.querySelectorAll(".zu-hud-pt,.zu-hud-pring,.zu-hud-bars"), i = old.length - 1; i >= 0; i--) plot.removeChild(old[i]);
      var colors = {}, j;
      for (j = 0; j < chart.legend.length; j++) colors[chart.legend[j].key] = chart.legend[j].color;
      var ns = "http://www.w3.org/2000/svg";
      var cmp = chart.compare;   // V4.5 比较模式：每个模型一条序列、每格各画自己的点
      if (chart.kind === "bars" && !cmp) {   // V4.5 柱状图：HTML 层，从零基线起到点的纵坐标；宽度由 CSS 按格数算（窗口缩放不用重量）
        var bhold = document.createElement("div");
        bhold.className = "zu-hud-bars"; bhold.setAttribute("aria-hidden", "true");
        bhold.style.cssText = "--zu-hud-n:" + Math.max(1, chart.n);   // 柱宽＝格子宽的 63%（上限 20px），由 CSS 按格数算
        for (j = 0; j < chart.pts.length; j++) {
          if (chart.pts[j].cov === "uncovered" || chart.pts[j].y == null || !isFinite(chart.pts[j].y)) continue;
          var bq = zuHudPtAt(chart, chart.pts[j]);
          var bel = document.createElement("i");
          bel.className = "zu-hud-bar"; bel.setAttribute("data-zu-hud-i", String(j));
          bel.style.left = bq.x.toFixed(2) + "%"; bel.style.height = (100 - bq.y).toFixed(2) + "%";
          bhold.appendChild(bel);
        }
        plot.appendChild(bhold);   // 层序由样式里的 z-index 定：柱在最底，参考线、均速虚线、点与标签都盖在柱上
      }
      if (cmp) {
        for (j = 0; j < cmp.length; j++) for (var cj = 0; cj < cmp[j].pts.length; cj++) {
          var cp2 = cmp[j].pts[cj];
          if (cp2.y == null || !isFinite(cp2.y)) continue;
          var cq = zuHudPtAt(chart, cp2);
          var cdot = document.createElement("i");
          cdot.className = "zu-hud-pt"; cdot.setAttribute("data-zu-hud-i", String(cj)); cdot.setAttribute("data-zu-hud-s", String(j)); cdot.setAttribute("aria-hidden", "true");
          cdot.style.left = cq.x.toFixed(2) + "%"; cdot.style.top = cq.y.toFixed(2) + "%";
          plot.appendChild(cdot);
        }
      } else for (j = 0; j < chart.pts.length; j++) {
        /* 没有速度数值的点一律不画（2026-12-11 用户要求；此前只管未读取的桶与桶空值，轮/下钻的空速点
         * 画成悬在中线的占位点、读着像一个速度）。时间刻度、微柱、悬停同样略过，数据层照旧保留——
         * 最新一轮没数值时，顶部仍如实讲这一轮，不能换成更早一轮冒充「最近完成」。
         * 2026-12-14 用户报「逐次图上点不在折线上」：同款占位问题在下钻复现（线跨空档直连、点悬在中线），
         * 下钻的「—」请求点同样不画（请求行细目在悬停/数据层仍在，只是没有速度就不占一个假点）。 */
        if (chart.pts[j].cov === "uncovered" || chart.pts[j].y == null || !isFinite(chart.pts[j].y)) continue;
        var q = zuHudPtAt(chart, chart.pts[j]);
        if (chart.pts[j].segs) {   // 混合模型比例环（§14）：SVG 圆弧分段，先画环再叠点
          var ring = document.createElementNS(ns, "svg");
          ring.setAttribute("class", "zu-hud-pring"); ring.setAttribute("viewBox", "0 0 14 14");
          ring.setAttribute("aria-hidden", "true");
          ring.style.left = q.x.toFixed(2) + "%"; ring.style.top = q.y.toFixed(2) + "%";
          var acc = 0, R = 6, Cc = 2 * Math.PI * R, si;
          for (si = 0; si < chart.pts[j].segs.length; si++) {
            var sg = chart.pts[j].segs[si];
            var arc = document.createElementNS(ns, "circle");
            arc.setAttribute("cx", "7"); arc.setAttribute("cy", "7"); arc.setAttribute("r", String(R));
            arc.setAttribute("fill", "none");
            arc.setAttribute("stroke", sg.color || "var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))");
            arc.setAttribute("stroke-width", "2");
            arc.setAttribute("stroke-dasharray", (sg.frac * Cc).toFixed(2) + " " + (Cc - sg.frac * Cc).toFixed(2));
            arc.setAttribute("stroke-dashoffset", (-acc * Cc).toFixed(2));
            arc.setAttribute("transform", "rotate(-90 7 7)");
            ring.appendChild(arc);
            acc += sg.frac;
          }
          plot.appendChild(ring);
        }
        var dot = document.createElement("i");
        dot.className = "zu-hud-pt"; dot.setAttribute("data-zu-hud-i", String(j)); dot.setAttribute("aria-hidden", "true");
        dot.style.left = q.x.toFixed(2) + "%"; dot.style.top = q.y.toFixed(2) + "%";
        var col = chart.pts[j].key ? colors[chart.pts[j].key] : "";
        dot.style.background = col || "currentColor";   // 桶点无 key：兜底与折线同色，免得透明点只剩选中环（空心黑点）
        plot.appendChild(dot);
      }
      if (!plot.__zuHudXh) {
        plot.__zuHudXh = document.createElement("i"); plot.__zuHudXh.className = "zu-hud-xh"; plot.__zuHudXh.setAttribute("aria-hidden", "true"); plot.appendChild(plot.__zuHudXh);
      }
    }
    plot.__zuHudChart = chart;
    zuHudLabelsSync(plot, chart, sig);
    /* V4.5 模型强调：能认出单一模型的点／柱默认只给「最近使用」「请求最多」（筛选态＝所选；比较态＝集合内）身份色，
     * 其余画中性灰；悬停／聚焦该模型时恢复身份色。只改行内样式与类名（不重建、不改命中区域）。 */
    var colorsNow = {}, ci;
    for (ci = 0; ci < chart.legend.length; ci++) colorsNow[chart.legend[ci].key] = chart.legend[ci].color;
    var emph = chart.emph || null, foc = chart.focusModel || "", hasCmp = !!chart.compare;
    var litOf = function (k2) { return !k2 || hasCmp || !emph || !!emph[k2] || foc === k2; };
    var dots = plot.querySelectorAll(".zu-hud-pt"), k, sel = chart.selIdx;
    for (k = 0; k < dots.length; k++) {   // 当前所述点高亮；最新点加大；锁定双环由外层 box-shadow 呈现
      /* R1-P2：点的 pts 序号随身携带（data-zu-hud-i）——uncovered 桶不建点后，dots 的
       * 元素序与 pts 序不再一致，按元素序对 selIdx 会把选中环套到错误的点上。 */
      var pi = parseInt(dots[k].getAttribute("data-zu-hud-i") || "", 10);
      if (!(pi >= 0)) continue;
      var sj = parseInt(dots[k].getAttribute("data-zu-hud-s") || "", 10);
      var dkey = hasCmp ? (chart.compare[sj] ? chart.compare[sj].key : "") : (chart.pts[pi] ? chart.pts[pi].key || "" : "");
      var dlit = litOf(dkey), dneutral = !dkey && !hasCmp && chart.mode === "turns";   // 混合轮不属于任何一个身份色：点画中性灰（比例环仍讲构成）；桶模式由图表根的 neutral 类统一管
      var dbg = !dkey ? (dneutral ? "" : "currentColor") : (dlit ? (colorsNow[dkey] || "currentColor") : "");
      if ((dots[k].style.background || "") !== dbg) dots[k].style.background = dbg;
      var on = pi === sel, last = pi === chart.pts.length - 1 && chart.mode !== "drill";
      var want = "zu-hud-pt" + (last ? " zu-hud-pt-last" : "") + (on ? " zu-hud-pt-sel" : "") + ((dkey && !dlit) || dneutral ? " zu-hud-pt-neutral" : "");
      if (dots[k].getAttribute("class") !== want) dots[k].setAttribute("class", want);
      var op = foc ? (hasCmp ? (dkey !== foc ? "0.45" : "") : (chart.pts[pi] && chart.pts[pi].dim ? "0.45" : "")) : "";   // 瞬时聚焦：视觉聚焦非过滤（0.45 与柱同档）
      if ((dots[k].style.opacity || "") !== op) dots[k].style.opacity = op;
    }
    var bars = plot.querySelectorAll(".zu-hud-bar");
    for (k = 0; k < bars.length; k++) {
      var bi2 = parseInt(bars[k].getAttribute("data-zu-hud-i") || "", 10);
      var bkey = chart.pts[bi2] ? chart.pts[bi2].key || "" : "", blit = litOf(bkey), bneutral = !bkey && !hasCmp && chart.mode === "turns";   // 混合轮的柱画中性灰（12-17 实测 50 模型夹具整排绿柱）
      var bbg = bkey && blit && colorsNow[bkey] ? colorsNow[bkey] : "";
      if ((bars[k].style.background || "") !== bbg) bars[k].style.background = bbg;
      var bwant = "zu-hud-bar" + ((bkey && !blit) || bneutral ? " zu-hud-bar-neutral" : "") + (foc && bkey && bkey !== foc ? " zu-hud-bar-dim" : "");
      if (bars[k].getAttribute("class") !== bwant) bars[k].setAttribute("class", bwant);
    }
    zuHudLabelsSelSync(plot, chart);
    var xh = plot.__zuHudXh, pt = sel >= 0 ? chart.pts[sel] : null;
    if (!xh) return;
    if (!pt) { zuHudHidden(xh, true); zuHudLensHide(); return; }
    var pos = zuHudPtAt(chart, pt);
    xh.style.left = pos.x.toFixed(2) + "%"; zuHudHidden(xh, false);
    zuHudXLabelsSync(plot, chart);
    zuHudLensSync(plot, chart, sel, colors);
  }
  /* X 轴时间标签：真实完成时间逐点标注（§15.1）。选标用估算文本宽做贪心（首尾强制保留、
   * 首尾内移对齐不裁剪、中间冲突跳过）；不依赖 DOM 量宽——真机上 24/30 个标签的密档一次算定。 */
  function zuHudXLabelsSync(plot, chart) {
    var holder = plot.__zuHudAxXs, i;
    if (!holder) {
      holder = plot.__zuHudAxXs = document.createElement("div");
      holder.className = "zu-hud-ax-x-holder";
      holder.style.cssText = "position:absolute;left:0;right:0;bottom:-14px;height:14px;pointer-events:none";
      plot.appendChild(holder);
    }
    var w = plot.clientWidth;
    if (!(w > 0)) {
      /* 还没布局（HUD 刚建、浮层未显示）：按 0 宽度落位会把所有标签塌到左边并误丢中间标签，
       * 所以这拍不画、不写签名，等布局出来后下一帧重画（有限次，避免隐藏态空转）。 */
      holder.__zuHudTries = (holder.__zuHudTries | 0) + 1;
      if (holder.__zuHudTries <= 60 && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(function () { if (plot.__zuHudChart) zuHudXLabelsSync(plot, plot.__zuHudChart); });
      }
      return;
    }
    holder.__zuHudTries = 0;
    /* 没有速度数值的「轮」不出时间刻度（与圆点/微柱同一口径）。汇总档照旧全出：未读取的桶保留刻度——图上那条
     * 空档要读得出时间范围；有请求但还没有有效速度的桶也保留（基线就有的读法） */
    var xl = [], all = chart.xLabels, cps = chart.pts;
    for (i = 0; i < all.length; i++) {
      var cp = cps[i];
      if (cp && chart.mode === "turns" && cp.y == null) continue;
      xl.push(all[i]);
    }
    /* 刻度字号随 HUD 字号 Token 走（xs＝max(10px, 正文 × 0.75)）：估算步进跟着算，字号调大后标签不会贴在一起（V4.7：16px 字号下
     * 「11/30」「12/2」曾挤成一串）；没有计算样式的沙箱按 10px 估 */
    var fsx = 10;
    try { if (typeof getComputedStyle === "function") { var bpx = parseFloat(getComputedStyle(plot).fontSize); if (bpx > 0) fsx = Math.max(10, bpx * 0.75); } } catch (eFs) { fsx = 10; }
    var sig = xl.map(function (l) { return l.x.toFixed(3) + "=" + l.text; }).join("|") + "@" + (w | 0) + "@" + fsx;
    if (holder.__zuHudSig === sig) return;
    holder.__zuHudSig = sig;
    holder.innerHTML = "";
    if (chart.mode === "none" || !xl.length) return;
    chart = { xLabels: xl };   // 下方按 chart.xLabels 取值：换成过滤后的清单（不动模型；mode 已在上面判过）
    chart.xLabels = xl;
    var n = chart.xLabels.length;
    var half = function (i2) { return (chart.xLabels[i2].text.length * (fsx * 0.62) + 2 + 4) / 2; };   // 近似文本半宽（tabular 数字 0.62em/字符＋2px 总余量＋相邻标签间 4px 空隙；标点更窄，恒保守于真实）
    var keep = new Array(n);
    for (i = 0; i < n; i++) keep[i] = false;
    keep[0] = true; keep[n - 1] = true;
    /* 链式贪心：间距按「实际渲染位置」判定——首尾内移后用内移坐标，避免首标签内移后
     * 与第二个保留标签挤在一起（真机 pin 宽下 00:00/02:00、11/11/11/14 同源问题）。 */
    /* 首尾贴边只针对图上的首尾点。没有速度数值的轮被滤掉之后，留下来的首/尾刻度可能对应图中间的点——
     * 那就按它自己的横向位置落（不出绘图区），不能再拽到左右边缘：否则刻度会画在离它的圆点很远的地方 */
    var natLeft = function (i2) { return Math.max(half(i2), Math.min(w - half(i2), chart.xLabels[i2].x * w)); };
    var firstPt = xl[0] === all[0], tailPt = xl[n - 1] === all[all.length - 1];
    var firstLeft = firstPt ? Math.min(half(0), w / 4) : natLeft(0);
    var tailLeft = tailPt ? Math.max(w - half(n - 1), w * 3 / 4) : natLeft(n - 1);
    var prevRight = firstLeft + half(0);
    for (i = 1; i < n - 1; i++) {
      var leftPx = chart.xLabels[i].x * w;
      if (leftPx - half(i) > prevRight) { keep[i] = true; prevRight = leftPx + half(i); }
    }
    if (tailLeft - half(n - 1) < prevRight) {   // 尾强制保留：与左边保留的标签相压时，从右往左逐个让位
      /* 保留的标签彼此不压，所以逐个对尾枚判就行。首枚不再被拽到左缘之后，首尾之间可能没有中间标签可撤
       * （有速度的轮挤在一个标签宽以内）：那就留最新的尾枚、首枚让位，不能让两枚刻度叠在一起 */
      for (i = n - 2; i >= 0; i--) if (keep[i] && tailLeft - half(n - 1) < (i === 0 ? firstLeft : chart.xLabels[i].x * w) + half(i)) keep[i] = false;
    }
    for (i = 0; i < n; i++) {
      if (!keep[i]) continue;
      var sp = document.createElement("span");
      sp.className = "zu-hud-ax zu-hud-ax-x";
      sp.textContent = chart.xLabels[i].text;
      var leftPx = chart.xLabels[i].x * w;
      if (n === 1) leftPx = chart.xLabels[i].x >= 0.5 ? tailLeft : firstLeft;   // 单槽：按点的实际位置落位（x=1 的单桶不能贴左；滤过之后只剩中间一枚时 firstLeft/tailLeft 已是它自己的位置）
      else if (i === 0) leftPx = firstLeft;
      else if (i === n - 1) leftPx = tailLeft;
      sp.style.left = leftPx.toFixed(1) + "px";
      holder.appendChild(sp);
    }
  }
  /* Lens Portal（WP02）：body 级单例，同一渲染文档内复用；owner=当前所有者 plot。 */
  var ZU_HUD_LENS = null;   // { el, plot, cache, order }
  var ZU_HUD_LENS_CACHE_MAX = 24;   // WP05 有界：最多留 24 个点的拼装结果，超出按先进先出丢
  /* 气泡走廊（V4.7）：气泡是 body 级、pointer-events:none，比绘图区高得多——紧凑布局下它的中心常在绘图区之外、甚至伸出浮层上沿。
   * 指针从绘图区移进气泡，对绘图区是 pointerleave、对浮层是 mouseleave，照旧会「清悬停→气泡消失」和「浮层延迟收起」。
   * 这里把气泡矩形视同还在原处：离开时若指针落在气泡里，就登记一个释放回调并挂一个临时的 document mousemove 跟踪；
   * 指针真离开气泡（且不在绘图区里）时逐个回调，回到绘图区则作废（绘图区自己的监听接管）。跟踪器只在持住期间存在。 */
  function zuHudLensAt(x, y) {
    var L = ZU_HUD_LENS;
    if (!L || !L.el || L.el.hidden) return false;
    var r = L.rect;   // 定位时按写下去的 left/top 与量得的宽高记下——document 的 mousemove 每拍都会问到，这里不读布局（HUD-07）
    if (!r) { if (!L.el.getBoundingClientRect) return false; r = L.el.getBoundingClientRect(); }   // 没经过定位（沙箱、测试直接摆的气泡）：现量
    return x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2;
  }
  function zuHudLensIsFrame(el) { var tag = el && el.tagName ? String(el.tagName).toUpperCase() : ""; return tag === "IFRAME" || tag === "FRAME" || tag === "WEBVIEW"; }   // 子文档的三种载体（与 08 分片 v99 的过滤口径一致）
  function zuHudLensHold(owner, onRelease, x, y) {
    if (!zuHudLensAt(x, y)) return false;
    /* 指针底下是子文档（iframe/frame）就不持住：父文档收不到它的 mousemove，跟踪器永远等不到「离开气泡」，浮层就收不掉——
     * 照原来的路走（清悬停、浮层按宽限收起）。气泡不拦指针，elementFromPoint 给的是它底下的元素 */
    var under = typeof document !== "undefined" && document.elementFromPoint ? document.elementFromPoint(x, y) : null;
    if (under && zuHudLensIsFrame(under)) return false;
    var L = ZU_HUD_LENS;
    L.hold = L.hold || {}; L.hold[owner] = onRelease;
    L.lastX = x; L.lastY = y;   // 最近一次已知的指针位置：释放回调要靠它判「指针在哪」（藏起、挪位这些不是指针触发的释放没有事件坐标）
    if (!L.track) {
      L.track = function (e) { zuHudLensTrack(e.clientX, e.clientY); };
      /* 持住期间指针进了子文档、或离开了窗口：父文档不再有 mousemove——靠这两条边界事件立刻释放（捕获阶段：冒泡路会被宿主截断） */
      L.guard = function (e) {
        if (e.type === "mouseover" ? zuHudLensIsFrame(e.target) : e.type === "mouseleave") zuHudLensRelease(true, e.clientX, e.clientY);
      };
      document.addEventListener("mousemove", L.track, true);
      document.addEventListener("mouseover", L.guard, true);
      (document.documentElement || document).addEventListener("mouseleave", L.guard);
    }
    return true;
  }
  function zuHudLensRelease(fire, x, y) {
    var L = ZU_HUD_LENS;
    if (!L || !L.hold) return;
    if (!(x >= 0)) { x = L.lastX; y = L.lastY; }   // 没给坐标（气泡藏起、挪位）：用最近一次已知的指针位置，回调照常能判指针在不在浮层上
    var holds = L.hold; L.hold = null;
    if (L.track) {
      document.removeEventListener("mousemove", L.track, true);
      if (L.guard) { document.removeEventListener("mouseover", L.guard, true); (document.documentElement || document).removeEventListener("mouseleave", L.guard); L.guard = null; }
      L.track = null;
    }
    if (!fire) return;
    var run = function () { for (var k in holds) { try { holds[k](x, y); } catch (e) { } } };
    if (typeof Promise === "function" && typeof Promise.resolve === "function") Promise.resolve().then(run);   // 微任务：等当前这次同步走完再回调（回调里会重同步，不能嵌进去）
    else run();
  }
  function zuHudLensTrack(x, y) {
    ZU_HUD_LENS.lastX = x; ZU_HUD_LENS.lastY = y;
    if (!zuHudLensAt(x, y)) {
      var L = ZU_HUD_LENS, plot = L.plot, r = L.plotRect, inPlot = false;
      if (!r && plot && plot.getBoundingClientRect) r = plot.getBoundingClientRect();
      if (r) inPlot = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      zuHudLensRelease(!inPlot, x, y);
    }
  }
  /* 气泡挪了位（键盘换点、数据拍让点横移、浮层重定位）：持住期间指针若已不在新矩形里，立刻释放——不等下一次 mousemove（指针不动就等不到） */
  function zuHudLensMoved() {
    var L = ZU_HUD_LENS;
    if (L && L.hold && !zuHudLensAt(L.lastX, L.lastY)) zuHudLensRelease(true, L.lastX, L.lastY);
  }
  function zuHudLensHide() {
    zuHudLensRelease(true);   // 气泡真藏了：持住的离开回调照常兑现（指针不在绘图区里）
    if (!ZU_HUD_LENS) return;
    ZU_HUD_LENS.rect = null;
    if (!ZU_HUD_LENS.el.hidden) ZU_HUD_LENS.el.hidden = true;
  }
  /* WP05 缓存键＝来源（模式＋范围）＋点身份＋点详情签名＋当日（跨日换格式）。
   * F11：签名用「点自己的详情字段」（轮/请求/桶的 id＋数值＋模型构成＋截断位＋覆盖位），
   * 不再用主图几何签名——同速不同 TTFT、预览/覆盖修订这类「几何不变内容变」必须换新。 */
  function zuHudLensPointSig(pt) {
    var t = pt.turn, r = pt.req, s;
    if (r) {
      /* G15：请求签名补模型身份（模型行/点色都取自它） */
      s = ["r", r.id, r.at, r.tps, r.ttft_ms, r.gen_ms, r.output_tokens, r.status,
        r.provider_id, r.model_id, r.sub ? 1 : 0, r.is_child ? 1 : 0, r.source || ""];
    } else if (t) {
      /* G15：签名覆盖 Lens 实际渲染的全部字段——reqEligible（有效样本行）、
       * 全部预览条目（迷你图＋橙环计数逐点算，不再只签末条） */
      s = ["t", t.id, t.at, t.tps, t.reqs, t.reqEligible, t.wallMs, t.ttftP50, t.spdGen, t.totalOut, t.reqsTruncated ? 1 : 0,
        t.subReqs | 0, t.subTruncated ? 1 : 0,
        t.previewTruncated ? 1 : 0, t.preview && t.preview.length, t.partial ? 1 : 0];
      if (t.models) for (var i = 0; i < t.models.length; i++)
        s.push(t.models[i].provider_id, t.models[i].model_id, t.models[i].n);
      if (t.preview) for (var p2 = 0; p2 < t.preview.length; p2++) {
        var pp = t.preview[p2];
        s.push(pp.id, pp.at, pp.tps, pp.ttft_ms, pp.sub ? 1 : 0);
      }
    } else {
      s = ["b", pt.t, pt.reqs, pt.y, pt.eligible, pt.cov, pt.ongoing ? 1 : 0];
      /* 汇总气泡的模型行与迷你图进签名：同值的两个回包若细分序列不同，不能命中旧缓存 */
      if (pt.models) for (var sm = 0; sm < pt.models.length; sm++) s.push(pt.models[sm].model_id, pt.models[sm].n);
      if (pt.samples) for (var ss = 0; ss < pt.samples.length; ss++) s.push(pt.samples[ss].from_ms, pt.samples[ss].weighted_tps);
    }
    return s.join("\x1f");
  }
  /* 所述点是谁（模式＋范围＋点身份）：气泡定位拿它区分「周期拍重算同一个点」与「换点了」 */
  function zuHudLensSelKey(chart, pt) {
    var id = chart.mode === "drill" ? (pt.req ? pt.req.id : "") : (pt.turn ? pt.turn.id : pt.t);
    return chart.mode + "\x1f" + (chart.range || "") + "\x1f" + (id == null ? "" : String(id));
  }
  function zuHudLensKey(plot, chart, pt) {
    var lang = (typeof state !== "undefined" && state && state.lang) || "zh";
    return zuHudLensSelKey(chart, pt) + "\x1f" + zuHudLensPointSig(pt) + "\x1f" + lang + "\x1f" + zuHudDayStart(new Date());
  }
  /* Hover Lens（§17）：悬停零点击看轮内细节。悬停不查询、
   * 不发 IPC、不重建主图；内容按当前所述点现拼（≤20 轮 × 有界字段，纯字符串），命中缓存则整段复用。
   * V4.5 起气泡不拦指针（pointer-events:none）：按所述点定位、自动避边；v761 的「可停留可点击、让开指针」
   * 整套退役——指针移到气泡所在位置时仍落在绘图区上，悬停不冻、点击照旧下钻／锁定。 */
  function zuHudLensSync(plot, chart, sel, colors) {
    if (!ZU_HUD_LENS) {
      var el = document.createElement("div");
      el.className = "zu-hud-lens";
      el.hidden = true;
      el.setAttribute("aria-hidden", "true");
      /* V4.5：气泡不拦指针（样式里 pointer-events:none），所以这里不挂任何指针监听——「进气泡」时指针其实
       * 还在绘图区上，悬停不会冻住；点击也落到绘图区（下钻／锁定照旧，见 zuHudWire 的 click）。 */
      (document.body || document.documentElement).appendChild(el);
      ZU_HUD_LENS = { el: el, plot: null, cache: {}, order: [], sel: null };   // sel＝上次完整定位时所述点是谁
    }
    if (ZU_HUD_LENS.plot !== plot) { ZU_HUD_LENS.el.hidden = true; ZU_HUD_LENS.rect = null; ZU_HUD_LENS.plot = plot; ZU_HUD_LENS.sel = null; }   // 换所有者先藏（同文档单所有者）
    var lens = ZU_HUD_LENS.el;
    /* 气泡挂 body、不在实例样式树的 .zu-light 组里：随面板同步，档位色/浅色深化才跟主题走 */
    var lightOn = !!(plot.closest && plot.closest(".zu-light"));
    if (lightOn && !lens.classList.contains("zu-light")) lens.classList.add("zu-light");
    if (!lightOn && lens.classList.contains("zu-light")) lens.classList.remove("zu-light");
    var pt = sel >= 0 ? chart.pts[sel] : null;
    if (!pt || pt.cov === "uncovered" || (!chart.hovering && !chart.locked)) { zuHudLensHide(); return; }
    var key = zuHudLensKey(plot, chart, pt);
    var h = ZU_HUD_LENS.cache[key];
    if (h == null) {
      h = zuHudLensBuild(chart, pt, colors, plot);
      if (!h) { zuHudLensHide(); return; }
      ZU_HUD_LENS.cache[key] = h;
      ZU_HUD_LENS.order.push(key);
      if (ZU_HUD_LENS.order.length > ZU_HUD_LENS_CACHE_MAX) delete ZU_HUD_LENS.cache[ZU_HUD_LENS.order.shift()];
    }
    if (lens.__zuHudHtml !== h) { lens.innerHTML = h; lens.__zuHudHtml = h; }
    /* 定位（V4.5 简化）：首选「点之上」（气泡别再挡住左右的邻点）。气泡底边停在点上方 10px，横向以点为中心、
     * 碰到视口边就整体横移（横移不算溢出——点贴着窗口右缘时气泡仍在点上方，而不是跳到左侧压住邻点）。
     * 点贴着图顶、气泡底边高过绘图区顶边时，气泡就摆在图顶上方（气泡不拦指针，不需要尾巴与让位）。
     * 上方放不下（点离视口顶不足一个气泡高，窗口太矮）才退回 F10 候选评分：候选「上/下/左/右」按
     * 「视口外溢出面积最小 → 与锚点距离最近」取最优，最后钳进视口 8px 安全边距——
     * 气泡比视口高的极端窗口不再硬裁剪。 */
    var pos = zuHudPtAt(chart, pt);
    var rect = plot.getBoundingClientRect();
    lens.hidden = false;
    var vw = (typeof window !== "undefined" && window.innerWidth) || rect.right + 8, vh = (typeof window !== "undefined" && window.innerHeight) || rect.bottom + 8;   // 沙箱无 window：退绘图区矩形
    var MG = 8;   // 视口安全边距
    /* G14 极小视口分级：量出的高度超过视口安全区就降紧凑档（缩内边距/行高、隐迷你图）。
     * 摘档判据量的是「正常档」的高度（临时摘类量完再决定）——量 compact 态会在
     * 「compact 可容、normal 超阈」的窗口里每拍加/摘交替翻形态（R1-P2）。同一份缓存 HTML。 */
    var wasCompact = lens.classList.contains("zu-hud-lens-compact");
    if (!wasCompact && lens.offsetHeight > vh - 2 * MG) lens.classList.add("zu-hud-lens-compact");
    else if (wasCompact) {   // R1-P2：摘档判据量「正常档」高度（临时摘类量完再决定），非紧凑档每拍不重测（v761 恢复既有形式）
      lens.classList.remove("zu-hud-lens-compact");
      if (lens.offsetHeight > vh - 2 * MG) lens.classList.add("zu-hud-lens-compact");
    }
    var lw = lens.offsetWidth, lh = lens.offsetHeight;
    var vx = rect.left + pos.x / 100 * rect.width, vy = rect.top + pos.y / 100 * rect.height;
    /* 指针停在气泡里、所述点没变（周期拍重算）：纵向不动。按指针重锚会把气泡底边抬到指针上方 10px——气泡从
     * 静止的指针底下跳走、随即被当成「移出折线范围」收起，「可停留」就只能停一个周期。
     * 两类例外照旧完整定位：换点了（绘图区跟手，要让开指针；气泡上横移已不换点）；指针只探进气泡底边 10px 以内——那多半是指针
     * 上移时刚被气泡盖住（气泡是按它先前的位置摆的），抬到指针上方才算让开 */
    var bottom = vy - 10;   // 气泡底边：点上方 10px；点贴着图顶时改为图顶上方 10px
    if (bottom < rect.top) bottom = rect.top - 10;
    var best = null;
    if (bottom - lh >= MG) {
      best = { x: vx - lw / 2, y: bottom - lh };
    } else {
      var cands = [
        { x: vx - lw / 2, y: vy - 10 - lh },
        { x: vx - lw / 2, y: vy + 10 },
        { x: vx - lw - 10, y: vy - lh / 2 },
        { x: vx + 10, y: vy - lh / 2 }
      ];
      var bestScore = Infinity;
      for (var ci = 0; ci < cands.length; ci++) {
        var cd = cands[ci];
        var ox = Math.max(0, MG - cd.x) + Math.max(0, cd.x + lw - (vw - MG));
        var oy = Math.max(0, MG - cd.y) + Math.max(0, cd.y + lh - (vh - MG));
        var ovArea = ox * lh + oy * lw;   // 溢出面积近似：横向溢出条 × 全高 + 纵向溢出条 × 全宽
        var dist = Math.abs(cd.x + lw / 2 - vx) + Math.abs(cd.y + lh / 2 - vy);
        var score = ovArea * 1000 + dist;   // 先看溢出（×1000 绝对优先），再取更近者
        if (score < bestScore) { bestScore = score; best = cd; }
      }
    }
    lens.style.left = Math.max(MG, Math.min(best.x, vw - lw - MG)).toFixed(1) + "px";
    lens.style.top = Math.max(MG, Math.min(best.y, vh - lh - MG > MG ? vh - lh - MG : MG)).toFixed(1) + "px";
    /* 气泡与绘图区的矩形按刚写下去的定位记下（不多读一次布局）：气泡走廊按坐标认指针时用 */
    ZU_HUD_LENS.rect = { left: parseFloat(lens.style.left), top: parseFloat(lens.style.top), right: 0, bottom: 0 };
    ZU_HUD_LENS.rect.right = ZU_HUD_LENS.rect.left + lw; ZU_HUD_LENS.rect.bottom = ZU_HUD_LENS.rect.top + lh;
    ZU_HUD_LENS.plotRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    ZU_HUD_LENS.sel = zuHudLensSelKey(chart, pt);
    zuHudLensMoved();
  }
  /* 气泡迷你图（轮气泡与汇总气泡共用）：valid＝有效点 [{x:0..1, y, key}]，avg＝{tps} 均速线，slow＝要不要给偏慢点画橙环。
   * 2026-12-11 从轮气泡里抽出来——汇总气泡也要有同一张迷你图（用户：三种气泡规则要一样）。 */
  function zuHudLensMiniSvg(valid, avg, colors, plot, slow) {
    var lo = Infinity, hi2 = -Infinity, pi, mq3;
    for (pi = 0; pi < valid.length; pi++) { if (valid[pi].y < lo) lo = valid[pi].y; if (valid[pi].y > hi2) hi2 = valid[pi].y; }
    if (!(hi2 > lo)) { lo -= 1; hi2 += 1; }
    var ns = "http://www.w3.org/2000/svg";
    var mini = document.createElementNS(ns, "svg");
    mini.setAttribute("class", "zu-hud-lens-mini"); mini.setAttribute("width", "248"); mini.setAttribute("height", "44");
    mini.setAttribute("viewBox", "0 0 248 44");
    mini.setAttribute("aria-hidden", "true");
    var mg = document.createElementNS(ns, "linearGradient");
    var mid = "zuLensGrad" + (plot.__zuHudLensSeq = (plot.__zuHudLensSeq | 0) + 1);
    mg.setAttribute("id", mid); mg.setAttribute("x1", "0"); mg.setAttribute("y1", "0"); mg.setAttribute("x2", "0"); mg.setAttribute("y2", "1");
    var ms1 = document.createElementNS(ns, "stop");
    ms1.setAttribute("offset", "0"); ms1.setAttribute("stop-color", "currentColor"); ms1.setAttribute("stop-opacity", "0.24");
    var ms2 = document.createElementNS(ns, "stop");
    ms2.setAttribute("offset", "1"); ms2.setAttribute("stop-color", "currentColor"); ms2.setAttribute("stop-opacity", "0");
    mg.appendChild(ms1); mg.appendChild(ms2);
    var mdefs = document.createElementNS(ns, "defs"); mdefs.appendChild(mg); mini.appendChild(mdefs);
    var mapP = function (p) { return { x: 34 + p.x * 210, y: 6 + (1 - (p.y - lo) / (hi2 - lo)) * 32 }; };
    var mtx = function (v, y, sz, op) {   // Y 轴数值（9px 弱化文本，只占左列、不压曲线区）
      var mt = document.createElementNS(ns, "text");
      mt.setAttribute("x", "2"); mt.setAttribute("y", String(y));
      mt.setAttribute("font-size", String(sz || 9)); mt.setAttribute("fill", "currentColor"); mt.setAttribute("fill-opacity", String(op || 0.55));
      mt.textContent = typeof v === "string" ? v : String(Math.round(v));
      return mt;
    };
    mini.appendChild(mtx(hi2, 9));
    mini.appendChild(mtx(lo, 41));
    mini.appendChild(mtx("t/s", 26, 8, 0.4));   // 纵轴单位：借用左列刻度区的空档，不新增标题行、不加高
    var mp = valid.map(mapP), mon = zuHudMonotone(mp), md = "M" + mp[0].x.toFixed(1) + " " + mp[0].y.toFixed(1);
    if (mon) for (pi = 0; pi < mon.length; pi++) md += "C" + mon[pi].cx1.toFixed(1) + " " + mon[pi].cy1.toFixed(1) + " " + mon[pi].cx2.toFixed(1) + " " + mon[pi].cy2.toFixed(1) + " " + mon[pi].x.toFixed(1) + " " + mon[pi].y.toFixed(1);
    else md += "L" + mp[1].x.toFixed(1) + " " + mp[1].y.toFixed(1);
    if (avg) {
      var my = 6 + (1 - (avg.tps - lo) / (hi2 - lo)) * 32;
      var mln = document.createElementNS(ns, "line");
      mln.setAttribute("x1", "34"); mln.setAttribute("x2", "244"); mln.setAttribute("y1", my.toFixed(1)); mln.setAttribute("y2", my.toFixed(1));
      mln.setAttribute("stroke", "currentColor"); mln.setAttribute("stroke-width", "1"); mln.setAttribute("stroke-dasharray", "2 3"); mln.setAttribute("opacity", "0.32");
      mini.appendChild(mln);
    }
    var marea = document.createElementNS(ns, "path");
    marea.setAttribute("d", md + "L" + mp[mp.length - 1].x.toFixed(1) + " 42L" + mp[0].x.toFixed(1) + " 42Z");
    marea.setAttribute("fill", "url(#" + mid + ")");
    mini.appendChild(marea);
    var mpath = document.createElementNS(ns, "path");
    mpath.setAttribute("d", md); mpath.setAttribute("fill", "none"); mpath.setAttribute("stroke", "currentColor");
    mpath.setAttribute("stroke-width", "1.5"); mpath.setAttribute("stroke-linecap", "round");
    mini.appendChild(mpath);
    for (pi = 0; pi < valid.length; pi++) {
      var mc = document.createElementNS(ns, "circle");
      var mq = mapP(valid[pi]);
      mc.setAttribute("cx", mq.x.toFixed(1)); mc.setAttribute("cy", mq.y.toFixed(1)); mc.setAttribute("r", "2.6");
      mc.setAttribute("fill", (colors || {})[valid[pi].key] || "currentColor");
      if (slow && avg && valid[pi].y < avg.tps * ZU_HUD_SLOW_FRAC) {   // 轮内偏慢：橙描边环（§17.3，文案说的视觉标记真实存在）
        mc.setAttribute("r", "3.4");
        mc.setAttribute("stroke", "var(--zu-ui-c-warning,var(--color-warning,#ff8a30))");
        mc.setAttribute("stroke-width", "1.4");
        mc.setAttribute("fill-opacity", "0.55");
      }
      mini.appendChild(mc);
    }
    /* 迷你图数值标签（与主图同一套布局）：每个实际绘制的有效请求点标它自己的 tps——不拿轮均速
     * 重复标注、不按请求总数伪造点；左列（Y 轴刻度与单位）留给刻度，标签不许压它。 */
    var mlab = [], mq3;
    for (pi = 0; pi < valid.length; pi++) { mq3 = mapP(valid[pi]); mlab.push({ id: pi, x: mq3.x, y: mq3.y, value: valid[pi].y, radius: 4.1 }); }
    var mpri = zuHudLabelPriority(mlab);
    for (pi = 0; pi < mlab.length; pi++) mlab[pi].priority = mpri[pi];
    var mfont = zuHudLabelFont(ZU_HUD_LENS ? ZU_HUD_LENS.el : null, 9, 450);
    var mres = zuHudLayoutDataLabels(mlab, { left: 34, top: 0, right: 248, bottom: 44 },
      { measure: zuHudTextMeasurer(mfont.css), fontPx: 9, gap: 3, pad: 2 });
    if (mres.length) {
      var mgrp = document.createElementNS(ns, "g");
      mgrp.setAttribute("class", "zu-hud-mini-data-labels");
      for (pi = 0; pi < mres.length; pi++) {
        if (!mres[pi].visible) continue;
        var mlt = document.createElementNS(ns, "text");
        mlt.setAttribute("class", "zu-hud-mini-data-label");
        mlt.setAttribute("x", mres[pi].x.toFixed(1));
        mlt.setAttribute("y", (mres[pi].y + 9 * 0.8).toFixed(1));   // 基线＝文本框顶 + 0.8em
        mlt.setAttribute("font-size", "9"); mlt.setAttribute("font-weight", "450");
        mlt.setAttribute("fill", "currentColor"); mlt.setAttribute("fill-opacity", "0.82");
        mlt.setAttribute("stroke", "var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717))");   // 极轻背景色描边垫在字下面（paint-order），压住穿过的曲线/均速线
        mlt.setAttribute("stroke-width", "1.5"); mlt.setAttribute("stroke-opacity", "0.8"); mlt.setAttribute("paint-order", "stroke"); mlt.setAttribute("stroke-linejoin", "round");
        if (mres[pi].anchor !== "start") mlt.setAttribute("text-anchor", mres[pi].anchor);
        mlt.textContent = mres[pi].text;
        mgrp.appendChild(mlt);
      }
      mini.appendChild(mgrp);
    }
    return mini;
  }
  /* Lens 内容拼装（纯字符串＋迷你 SVG）：按当前所述点现拼，不查询、不发 IPC；命中缓存时整段跳过。 */
  function zuHudLensBuild(chart, pt, colors, plot) {
    var h = "", i;
    function row(label, value, cls) {
      return '<div class="zu-hud-lens-row"><span>' + zuHudEsc(label) + '</span><span' + (cls ? ' class="' + cls + '"' : "") + ">" + zuHudEsc(value == null ? "—" : value) + "</span></div>";
    }
    if (chart.mode === "drill" && pt.req) {
      var rq = pt.req, reqTps = zuHudIsNum(rq.tps) ? rq.tps.toFixed(1) + L(" t/s", " t/s") : "—";
      /* 三种气泡头部时间统一全格式 yyyy-MM-dd HH:mm:ss（2026-12-11 用户要求；未知时间如实「—」） */
      h += '<div class="zu-hud-lens-h"><span>' + zuHudEsc(zuHudFullStamp(rq.at || rq.completed_at)) + '</span><span class="zu-hud-dim">' + zuHudEsc((rq.sub || rq.is_child || rq.source === "sub") ? L("子代理请求", "subagent request") : L("单次请求", "request")) + "</span></div>";
      h += '<div class="zu-hud-lens-models"><span class="zu-hud-lg-i"><i class="zu-hud-dot" style="background:' + zuHudEsc((colors || {})[(rq.provider_id || "") + "\x1f" + (rq.model_id || "")] || "") + '"></i>' + zuHudEsc(rq.model_id || L("模型未知", "unknown model")) + "</span></div>";
      h += '<div class="zu-hud-lens-rows">' + row(L("生成速度", "Speed"), reqTps,
        zuHudIsNum(rq.tps) && typeof tpsBand === "function" ? (tpsBand(rq.tps) || {}).cls || "" : "") +
        row(L("出字前等待", "First-char wait"), rq.ttft_ms ? zuHudSec(rq.ttft_ms) : null) +
        row(L("生成耗时", "Generation"), rq.gen_ms ? zuHudSec(rq.gen_ms) : null) +
        row(L("有效输出", "Output"), zuHudIsNum(rq.output_tokens) ? String(rq.output_tokens) : null) +
        "</div>";
    } else if (chart.mode === "buckets") {
      h += '<div class="zu-hud-lens-h"><span>' + zuHudEsc(zuHudFullStamp(pt.t)) + '</span><span class="zu-hud-dim">' + zuHudEsc(chart.range === "today" ? L("小时汇总", "hourly") : L("日汇总", "daily")) + "</span></div>";
      /* 模型行与迷你图（2026-12-11 用户要求：三种气泡规则一样）。模型、桶内细分速度序列由内核随桶带出
       * （models 一律有；samples＝日桶的小时点／小时桶的 5 分钟点，有速度样本才画）。旧信封没有就是空，不出这两块。 */
      if (pt.models && pt.models.length) {
        var bpairs = [];
        for (var bmi = 0; bmi < pt.models.length; bmi++) bpairs.push({ provider: pt.models[bmi].provider_id, model: pt.models[bmi].model_id });
        var bleg = zuHudLegend(bpairs), bmore = pt.modelsOther ? "+" + pt.modelsOther : "";
        h += '<div class="zu-hud-lens-models">' + zuHudChipsHtml(bleg) + (bmore ? '<span class="zu-hud-dim">' + zuHudEsc(bmore) + "</span>" : "") + "</div>";
      }
      var bspan = chart.range === "today" ? 3600000 : 86400000, bvalid = [];
      if (pt.samples && pt.samples.length) {
        for (var bsi = 0; bsi < pt.samples.length; bsi++) {
          var bs = pt.samples[bsi], bx = (bs.from_ms - pt.t) / bspan;
          if (zuHudIsNum(bs.weighted_tps) && bx >= 0 && bx <= 1) bvalid.push({ x: bx, y: bs.weighted_tps, key: null, at: bs.from_ms });
        }
      }
      if (bvalid.length >= 2) {
        var bmini = zuHudLensMiniSvg(bvalid, zuHudIsNum(pt.y) ? { tps: pt.y } : null, colors, plot, false), bwrap = document.createElement("div");
        bwrap.appendChild(bmini);
        h += '<div class="zu-hud-lens-mini-wrap">' + bwrap.innerHTML + '<div class="zu-hud-lens-range"><span>' + zuHudEsc(zuHudPreciseClock(bvalid[0].at)) + "</span><span>" + zuHudEsc(zuHudPreciseClock(bvalid[bvalid.length - 1].at)) + "</span></div></div>";
      }
      h += '<div class="zu-hud-lens-rows">' + row(L("加权均速", "Weighted avg"), zuHudIsNum(pt.y) ? pt.y.toFixed(1) + L(" t/s", " t/s") : null) +
        row(L("请求数", "Requests"), String(pt.reqs | 0)) +
        row(L("有效速度样本", "Valid speed samples"), String(pt.eligible | 0)) +
        (pt.cov === "partial" ? row(L("统计覆盖", "Coverage"), L("部分（有界扫描截断）", "partial (bounded scan)")) : "") +
        "</div>";
      if (pt.ongoing) h += '<div class="zu-hud-lens-foot"><span>' + zuHudEsc(L("当前时段统计中", "period still counting")) + "</span></div>";
    } else if (pt.turn) {
      var t = pt.turn;
      h += '<div class="zu-hud-lens-h"><span>' + zuHudEsc(zuHudFullStamp(t.at)) + '</span><span class="zu-hud-dim">' + zuHudEsc(L("本轮 ", "turn · ") + ((t.reqsTruncated || t.subTruncated) ? "≥ " : "") + (t.reqs | 0) + (t.subReqs ? "+" + (t.subReqs | 0) : "") + L(" 次请求", " request(s)")) + "</span></div>";
      var pairs = [], pi;
      for (pi = 0; pi < t.models.length; pi++) pairs.push({ provider: t.models[pi].provider_id, model: t.models[pi].model_id });
      h += '<div class="zu-hud-lens-models">' + zuHudChipsHtml(zuHudLegend(pairs)) + "</div>";
      /* 轮内迷你图（§17.2）：多请求且 ≥2 个有效样本才画；保形曲线＋渐变＋本轮均速线；
       * 独立小坐标系（viewBox 保持比例，preserveAspectRatio 默认 meet 不拉伸成椭圆）。
       * 左列 32px 给 Y 轴数值（左上＝图内峰值、左下＝图内最低值，整数、弱化色）——光一条曲线没标尺看不懂（用户口径）。 */
      var dp = zuHudDrillPoints(t), valid = [];
      for (pi = 0; pi < dp.length; pi++) if (dp[pi].y != null) valid.push(dp[pi]);
      if (valid.length >= 2 && (t.reqs | 0) + (t.subReqs | 0) > 1) {
        var avg = t.tps != null && zuHudIsNum(t.tps) ? { tps: t.tps } : null;   // 迷你图均速线＝全轮真值（与「轮均生成速度」行同源）
        var mini = zuHudLensMiniSvg(valid, avg, colors, plot, true);
        var mwrap = document.createElement("div");
        mwrap.appendChild(mini);
        /* F12：迷你图首尾用秒级时刻——同一分钟内的请求能分先后 */
        var rng = '<div class="zu-hud-lens-range"><span>' + zuHudEsc(zuHudPreciseClock(valid[0].req.at || valid[0].req.completed_at)) + "</span><span>" + zuHudEsc(zuHudPreciseClock(valid[valid.length - 1].req.at || valid[valid.length - 1].req.completed_at)) + "</span></div>";
        h += '<div class="zu-hud-lens-mini-wrap">' + mwrap.innerHTML + rng + "</div>";
      }
      h += '<div class="zu-hud-lens-rows">' + row(L("轮均生成速度", "Turn avg"), zuHudIsNum(t.tps) ? t.tps.toFixed(1) + L(" t/s", " t/s") : null,
        zuHudIsNum(t.tps) && typeof tpsBand === "function" ? (tpsBand(t.tps) || {}).cls || "" : "") +   /* 数值取项目通用档位色（2026-12-14 用户要求；.ok/.zu-* 是全局规则，气泡内同样生效） */
        row(L("出字前等待", "First-char wait"), t.ttftP50 ? zuHudSec(t.ttftP50) : null) +
        row(L("生成耗时合计", "Generation total"), t.spdGen ? zuHudSec(t.spdGen) : null) +
        row(L("有效输出", "Output"), t.totalOut != null ? String(t.totalOut) : null) +
        row(L("本轮总耗时", "Turn wall time"), t.wallMs ? zuHudSec(t.wallMs) : null) +
        (t.subReqs ? row(L("子代理请求", "Subagent requests"), String(t.subReqs | 0)) : "") +
        row(L("有效速度样本", "Valid speed samples"), (t.reqEligible | 0) + "/" + ((t.reqs | 0) + (t.subReqs | 0))) +
        "</div>";
      /* 轮内偏慢标记（§17.3）：请求速度 < 本轮加权 × 0.8，仅可比样本；有才解释 */
      var slow = 0;
      for (pi = 0; pi < dp.length; pi++) {
        if (dp[pi].y != null && zuHudIsNum(t.tps) && t.tps > 0 && dp[pi].y < t.tps * ZU_HUD_SLOW_FRAC) slow++;
      }
      if (slow) h += '<div class="zu-hud-lens-foot"><span class="zu-hud-lens-slow">' + zuHudEsc(L("橙环提示：轮内偏慢", "slower-than-turn markers")) + " " + slow + '</span><span>' + zuHudEsc((t.reqs | 0) + (t.subReqs | 0) > 1 ? L("点击展开逐次 ›", "click to expand ›") : "") + "</span></div>";
      if (t.reqsTruncated || t.subTruncated) h += '<div class="zu-hud-lens-foot"><span>' + zuHudEsc(L("该轮超出读取预算，仅统计前 1000 次请求", "turn beyond the read budget; first 1000 requests counted")) + "</span></div>";
      else if ((t.reqs | 0) + (t.subReqs | 0) > 1 && !slow) h += '<div class="zu-hud-lens-foot"><span></span><span>' + zuHudEsc(L("点击展开逐次 ›", "click to expand ›")) + "</span></div>";   // 补位：没有橙环提示行才补展开提示（防重复；「预览有界」披露行已按用户口径删除）
    }
    return h;
  }
  /* ---------- V4.5 定位（两个入口同一实现，只作用于含 .zu-perf-hud 的容器；配额等其它 tip 不走这里）----------
   * 按实际锚点矩形与视口算上下可用高度：整块放得下的一侧优先，都放不下取较大一侧；扣 8px 安全距、保持 8px
   * 指针走廊（原两入口都是悬空 8px）。最大高度写进容器自定义属性 --zu-hud-max-h（样式规则读它；没写过＝整视口）。
   * 可用高度比浮层自然高小时进低高度档（data-zu-hud-low）：收起说明行、内容区按剩余高度伸缩（样式里的 clamp 与定位
   * 读同一对档位属性 --zu-hud-split-min／--zu-hud-split-h；--zu-hud-chrome＝低高度档下内容区以外的高度，进档后每拍重量）。
   * 连低高度档的最小高都放不下时进极低高度档（data-zu-hud-min，V4.7）：浮层限高＝锚点这一侧的可用高（不盖锚点，
   * 盖住会让浮层反复开关）、主体内部滚动、标题栏吸顶——洞察与图钉始终可达，底部耗时不被裁掉。每次同步都重测（开窗、缩放、换档、换字号、侧栏开合后的下一拍自然覆盖）；
   * 档位与限高先写、再读一次真实浮层高来摆位；不起定时器、不加 scroll／resize 监听、不用观察器。
   * 浮层是固定定位的覆盖层，不改宿主布局——任何档位都不挤压输入框与发送／停止按钮。 */
  var ZU_HUD_PLACE_GAP = 8, ZU_HUD_PLACE_SAFE = 8;
  /* 档位尺寸的事实来源是样式：浮层上的 --zu-hud-split-h（本档双栏上限，随视口四档变）与 --zu-hud-split-min（下限），低高度档的
   * clamp 与这里的定位都读这两个属性，不各维护一套常量。下面两个值只是读不到计算样式时（VM 沙箱）的兜备值。 */
  var ZU_HUD_SPLIT_MIN_FALLBACK = 150, ZU_HUD_SPLIT_MAX_FALLBACK = 245;
  /* 浮层自己的内边距与边框：浮层是 border-box，限高含这一圈，所以「浮层高」＝HUD 内容高＋这一圈。按计算样式读，
   * 不依赖布局、浮层隐藏时也读得到。（12-17 实测：少算这 22px 会让浮层比定位算出的高 22px——上沿多探出、下沿压进
   * 速度格顶部 14px，低高度档底部被裁 22px。） */
  function zuHudTipFrame(tipEl) {
    var cs = typeof window.getComputedStyle === "function" ? window.getComputedStyle(tipEl) : null;
    if (!cs) return 0;
    var px = function (v) { var n = parseFloat(v); return isFinite(n) ? n : 0; };
    return px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
  }
  function zuHudCssPx(cs, name, dflt) {
    var v = cs && typeof cs.getPropertyValue === "function" ? parseFloat(cs.getPropertyValue(name)) : NaN;
    return isFinite(v) && v > 0 ? v : dflt;
  }
  /* 低高度档的外框高（标题行＋收起的统计行＋底部耗时＋浮层内边距与边框）＝HUD 内容高 − 双栏高。每拍重量、自校正：
   * 它只用来判「放不放得下低高度档」和给 CSS 的 clamp 报外框，真正摆位按排出来的真实浮层高（见下）。 */
  function zuHudLowChromeOf(root, f, frame) {
    var splitH = f && f.split && f.split.getBoundingClientRect ? f.split.getBoundingClientRect().height : 0, total = root.scrollHeight;
    return total > splitH ? Math.max(0, total - splitH + frame) : 0;
  }
  /* 几何模型（V4.7）：
   *   needH     普通档自然高（按当前档位与字号；低高度态下按布局环境签名缓存，签名变了就临时按普通档重量一次）
   *   avail     锚点一侧的可用高（上方或下方，取放得下的一侧，都放不下取较大一侧；已扣 8px 间距与安全边距）
   *   lowChrome 低高度档的外框高   splitMin／splitMax 本档双栏的下限与上限（读样式）
   * 三级：needH ≤ avail → 普通档；needH > avail 且 avail ≥ lowChrome + splitMin → 低高度档（双栏 clamp 到剩余高度）；
   * 再放不下 → 极低高度档（限高就是这一侧的可用高，装不下的部分在浮层里内部滚动）。三级都不盖锚点——盖住速度格会让
   * 指针落到浮层上、状态条判「鼠标已离开」而收浮层，露出速度格后又弹，无限反复（V4.7 实测能把页面卡死）。
   * 写完档位与限高后读一次真实浮层高，按它摆位——锚点间距恒为 8px，不靠估算（估算值只决定进哪一级）。
   * 每次同步（含开窗、缩放、换档、换字号后的下一拍）重算，值没变不写；不起定时器、不加 scroll／resize 监听、不用观察器。
   * 浮层是固定定位的覆盖层，不改宿主布局。 */
  function zuHudPlace(tipEl, anchor, align) {
    if (!tipEl || !anchor || !anchor.getBoundingClientRect || anchor.isConnected === false) return false;
    var root = tipEl.querySelector ? tipEl.querySelector(".zu-perf-hud") : null;
    if (!root || !tipEl.style || typeof tipEl.style.setProperty !== "function") return false;
    var r = anchor.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight, f = root.__zuHudFields;
    var cs = typeof window.getComputedStyle === "function" ? window.getComputedStyle(root) : null;   // 自定义属性沿继承链读得到浮层上的档位值
    var frame = zuHudTipFrame(tipEl);
    var splitMax = zuHudCssPx(cs, "--zu-hud-split-h", ZU_HUD_SPLIT_MAX_FALLBACK), splitMin = Math.min(splitMax, zuHudCssPx(cs, "--zu-hud-split-min", ZU_HUD_SPLIT_MIN_FALLBACK));
    var low = root.getAttribute("data-zu-hud-low") === "1", mode0 = (low ? "1" : "0") + (root.getAttribute("data-zu-hud-min") === "1" ? "1" : "0");
    /* 布局环境签名：浮层宽（档位）、本档双栏上限、HUD 字号与字族。低高度态下不重量自然高，但签名变了（跨断点、换档、改字号、
     * 换字体、主题改了字号）就必须重算——否则窗口放大后还按旧档位的自然高判，会一直回不到普通档 */
    var envSig = Math.round(tipEl.offsetWidth) + "|" + splitMax + "|" + (cs ? cs.fontSize + "|" + cs.fontFamily : "");
    if (!low) { tipEl.__zuHudNeedH = root.scrollHeight + frame; tipEl.__zuHudNeedSig = envSig; }
    else {
      if (tipEl.__zuHudNeedSig !== envSig || !(tipEl.__zuHudNeedH > 0)) {   // 只在签名变化的那一拍：临时按普通档量一次自然高，量完立刻还原
        var min0 = root.getAttribute("data-zu-hud-min");
        root.setAttribute("data-zu-hud-low", "0"); if (min0 != null) root.removeAttribute("data-zu-hud-min");
        tipEl.__zuHudNeedH = root.scrollHeight + frame;
        root.setAttribute("data-zu-hud-low", "1"); if (min0 != null) root.setAttribute("data-zu-hud-min", min0);
        tipEl.__zuHudNeedSig = envSig;
      }
      var lc = zuHudLowChromeOf(root, f, frame);
      if (lc > 0) { tipEl.__zuHudLowChrome = lc; tipEl.__zuHudLowChromeSig = envSig; }
    }
    var needH = tipEl.__zuHudNeedH > 0 ? tipEl.__zuHudNeedH : 0, chromeMeasured = tipEl.__zuHudLowChrome > 0 && tipEl.__zuHudLowChromeSig === envSig;   // 外框高是某一档、某一字号下量的：布局环境变了就当没量过（先按估算判，落盘后重量重判）
    /* 没量过低高度外框（这次开窗还没进过低高度档）：按「自然高 − 本档双栏上限 − 说明行等约 35px」估。宁可略小——略小只是间距短
     * 1～2px，略大会把放得下的低高度档误判成极低档、白闪一下滚动条。落盘后马上重量、按真值重判（见下）。 */
    var lowChrome = chromeMeasured ? tipEl.__zuHudLowChrome : Math.max(120, needH - splitMax - 35);
    var above = r.top - 2 * ZU_HUD_PLACE_GAP, below = vh - r.bottom - 2 * ZU_HUD_PLACE_GAP, tw = tipEl.offsetWidth;
    var side = needH <= above ? "above" : (needH <= below ? "below" : (above >= below ? "above" : "below"));
    var avail = Math.floor(side === "above" ? above : below);
    var lowNow = needH > avail && avail >= lowChrome + splitMin, whole = needH > avail && !lowNow, lowOrMin = lowNow || whole;
    var maxH = avail;   // 三级的限高都是这一侧的可用高（极低高度档也只占这一侧，不盖锚点）
    /* 写：档位与限高先落盘 */
    if (tipEl.style.getPropertyValue("--zu-hud-max-h") !== maxH + "px") tipEl.style.setProperty("--zu-hud-max-h", maxH + "px");
    if (lowOrMin && tipEl.style.getPropertyValue("--zu-hud-chrome") !== lowChrome + "px") tipEl.style.setProperty("--zu-hud-chrome", lowChrome + "px");
    zuHudAria(root, "data-zu-hud-low", lowOrMin ? "1" : "0");
    zuHudAria(root, "data-zu-hud-min", whole ? "1" : "0");
    if (lowOrMin && !chromeMeasured) {   // 第一次进低高度／极低档：档位已落盘，这一拍就量得到真实外框——估得不准按真值重判一次（有界：只此一遍）
      var lc2 = zuHudLowChromeOf(root, f, frame);
      if (lc2 > 0) {
        tipEl.__zuHudLowChrome = lc2; tipEl.__zuHudLowChromeSig = envSig; lowChrome = lc2;
        var lowNow2 = needH > avail && avail >= lowChrome + splitMin, whole2 = needH > avail && !lowNow2, lowOrMin2 = lowNow2 || whole2;
        if (lowOrMin2 && tipEl.style.getPropertyValue("--zu-hud-chrome") !== lowChrome + "px") tipEl.style.setProperty("--zu-hud-chrome", lowChrome + "px");   // 样式里的 clamp 认这个值：估的换成量的
        if (lowOrMin2 !== lowOrMin || whole2 !== whole) {
          zuHudAria(root, "data-zu-hud-low", lowOrMin2 ? "1" : "0");
          zuHudAria(root, "data-zu-hud-min", whole2 ? "1" : "0");
          lowOrMin = lowOrMin2; whole = whole2;
        }
      }
    }
    /* 读：按刚落盘的档位与限高排出来的真实浮层高（布局完成后的一次有界校正） */
    var th = tipEl.getBoundingClientRect().height;
    if (!(th > 0)) th = lowOrMin ? lowChrome + Math.max(splitMin, Math.min(splitMax, avail - lowChrome)) : needH;   // 没排出来（沙箱）：退回估算
    var left = align === "center" ? r.left + r.width / 2 - tw / 2 : r.left;
    left = Math.max(ZU_HUD_PLACE_SAFE, Math.min(left, vw - tw - ZU_HUD_PLACE_SAFE));
    var top = side === "above" ? r.top - th - ZU_HUD_PLACE_GAP : r.bottom + ZU_HUD_PLACE_GAP;
    top = Math.max(ZU_HUD_PLACE_SAFE, Math.min(top, vh - th - ZU_HUD_PLACE_SAFE));
    tipEl.style.left = Math.round(left) + "px";
    tipEl.style.top = Math.round(top) + "px";
    /* 档位刚变（普通↔低高度↔极低）：绘图区高度随之变了，而图表的留白、点与标签是按上一拍的高度排的——补一拍同步按新高度重排，
     * 不等下一个统计心跳（否则切档后最多半秒里标签与点错位）。只在这一拍档位真变了时做一次，重入时不再触发。 */
    if ((lowOrMin ? "1" : "0") + (whole ? "1" : "0") !== mode0 && root.__zuHudHud && !root.__zuHudPlaceResync) {
      root.__zuHudPlaceResync = true;
      try { zuHudResync(root.__zuHudHud, root); } catch (e) { }
      root.__zuHudPlaceResync = false;
    }
    return true;
  }
  /* 浮层收起：清掉限高与量测值（下一次打开重新量；同一个 .tip 容器随后装别的格子的内容时不带这些值）。 */
  function zuHudUnplace(tipEl) {
    if (!tipEl || !tipEl.style || typeof tipEl.style.removeProperty !== "function") return;
    tipEl.style.removeProperty("--zu-hud-max-h");
    tipEl.style.removeProperty("--zu-hud-chrome");
    tipEl.__zuHudNeedH = 0; tipEl.__zuHudLowChrome = 0; tipEl.__zuHudNeedSig = ""; tipEl.__zuHudLowChromeSig = "";
    /* 档位属性一并清掉：极低档靠样式表的 display:flex!important 把浮层变成纵向 flex 容器，它压得过收起时写的内联 display:none——
     * 属性还在，浮层就收不掉（残留在屏幕上、盖住速度格、拦点击）。收起＝回普通档 */
    var root = tipEl.querySelector ? tipEl.querySelector(".zu-perf-hud") : null;
    if (root) { zuHudAria(root, "data-zu-hud-low", "0"); zuHudAria(root, "data-zu-hud-min", "0"); }
  }
  /* 精简 chip 的浮层（tpsTip）定位：V4.5 起与主浮层同一实现（贴 chip 左缘），按上下可用高度选边并限高。 */
  function zuHudPlaceTps(tipEl, anchor) {
    return zuHudPlace(tipEl, anchor, "left");
  }
  function zuHudSetPressed(el, on) {
    if (el && el.getAttribute("aria-pressed") !== (on ? "true" : "false")) el.setAttribute("aria-pressed", on ? "true" : "false");
  }
  function zuHudAria(el, name, value) {
    if (el && el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
  /* ---------- V4.5 排行、图例按钮、搜索与双向高亮 ---------- */
  /* 模型键里有 \x1f 与任意模型名：落属性前 encodeURIComponent，读回时解码。 */
  function zuHudKeyAttr(key) { try { return encodeURIComponent(String(key || "")); } catch (e) { return ""; } }
  function zuHudKeyOfEl(el) {
    var v = el && el.getAttribute ? el.getAttribute("data-zu-hud-key") : "";
    if (!v) return "";
    try { return decodeURIComponent(v); } catch (e) { return ""; }
  }
  function zuHudToneOf(i) { return i === 1 ? "success" : i === 2 ? "warning" : ""; }
  /* 同名不同供应商（两家都有 Model-01）的显示名：模型名在前，后面带供应商的尾部——区分度在尾部（…-b），截断也留得住；
   * 全名在 title。名字唯一就不带。 */
  function zuHudShortProvider(p) { return p.length > 16 ? "\u2026" + p.slice(-14) : p; }
  function zuHudRankName(r) { return r.dup ? r.name + " \u00b7 " + zuHudShortProvider(r.provider) : r.name; }
  /* 排行行：名次（比较模式下是勾选框）、身份色点、模型名、均速与占比、同一零基线的条；选中／比较成员行
   * 有身份色 16% 浅底（--zu-rk-tint，预览 .item.on + --c 的效果）。名称一律经 zuHudEsc；每行是按钮
   * （Tab／Enter／Space），aria-pressed 表示筛选选中。 */
  function zuHudRankRowsHtml(m) {
    var rk = m.rank, cmp = !!(m.compare && m.compare.on), by = rk.sort === "share";
    var h = "", i, r, maxT = 0, maxS = 0;
    for (i = 0; i < rk.rows.length; i++) {
      r = rk.rows[i];
      if (r.tps != null && r.tps > maxT) maxT = r.tps;
      if (r.share != null && r.share > maxS) maxS = r.share;
    }
    for (i = 0; i < rk.rows.length; i++) {
      r = rk.rows[i];
      var v = by ? (r.share == null ? "—" : r.share.toFixed(1) + "%") : (r.tps == null ? "—" : r.tps.toFixed(1));
      var alt = by ? (r.tps == null ? "—" : r.tps.toFixed(1)) : (r.share == null ? "—" : r.share.toFixed(1) + "%");
      var frac = by ? (maxS > 0 && r.share != null ? r.share / maxS : 0) : (maxT > 0 && r.tps != null ? r.tps / maxT : 0);
      var spT = r.share == null ? "—" : r.share.toFixed(1) + "%", tpT = r.tps == null ? "—" : r.tps.toFixed(1);
      /* title 与无障碍名称（V4.7）：都带原始完整模型名、供应商、均速与占比——占比值列在窄容器里收起、模型名适配后全名节点
       * display:none 而适配文本 aria-hidden，没有这两处读屏与悬停就都拿不到完整信息。选中状态由 aria-pressed／aria-selected 承担。 */
      var title = (r.provider ? r.provider + " / " : "") + r.name + " · " + L("请求 ", "requests ") + r.requests +
        (r.eligible ? " · " + L("有效 ", "valid ") + r.eligible : "") + " · " + L("占比 ", "share ") + spT;
      var aria = L("第 ", "# ") + (i + 1) + L(" 名，", ", ") + r.name + (r.provider ? L("，", ", ") + L("提供商 ", "provider ") + r.provider : "") +
        "，" + L("平均速度 ", "average speed ") + tpT + L("，请求占比 ", ", request share ") + spT;
      var on = cmp ? r.inCompare : r.selected;   // 比较模式：在集合里的行是勾选态；普通模式：被筛选的那一行
      h += '<button type="button" class="zu-hud-btn zu-hud-rank-row' + (r.isLast ? " zu-hud-rk-last" : "") + '" role="option" data-zu-hud-act="pick"' + (r.isLast ? ' data-zu-hud-last="1"' : "") + (r.color ? ' style="--zu-rk-tint:color-mix(in srgb, ' + zuHudEsc(r.color) + ' 16%, transparent)"' : "") + ' data-zu-hud-key="' + zuHudEsc(zuHudKeyAttr(r.key)) +
        '" data-zu-hud-rk="' + i + '" aria-pressed="' + (on ? "true" : "false") + '" aria-selected="' + (on ? "true" : "false") + '" aria-label="' + zuHudEsc(aria) + '" title="' + zuHudEsc(title) + '">' +
        '<span class="zu-hud-rk-data"><span><em class="zu-hud-rk-em">' + (cmp ? (r.inCompare ? "✓" : "□") : String(i + 1)) + "</em>" +
        '<i class="zu-hud-dot"' + (r.color ? ' style="background:' + zuHudEsc(r.color) + '"' : "") + ' aria-hidden="true"></i><span class="zu-hud-rk-nm"><span class="zu-hud-rk-name">' + zuHudEsc(zuHudRankName(r)) + '</span><span class="zu-hud-rk-fit" aria-hidden="true"></span></span></span>' +
        '<b>' + zuHudEsc(v) + '</b><span class="zu-hud-share">' + zuHudEsc(alt) + "</span></span>" +
        '<span class="zu-hud-rk-track" aria-hidden="true">' + (frac > 0 ? '<span class="zu-hud-rk-fill" style="width:' + (frac * 100).toFixed(1) + "%" + (r.color ? ";background:" + zuHudEsc(r.color) : "") + '"></span>' : "") + "</span></button>";
    }
    if (h) return h;
    return '<div class="zu-hud-rank-empty">' + zuHudEsc(!rk.loaded ? (rk.fail ? (m.chart.cap || L("性能域读不到数据", "performance data unavailable")) : L("读取中…", "loading"))
      : (rk.query ? L("无匹配模型", "No matching model") : L("这个范围内还没有请求", "No requests in this range"))) + "</div>";
  }
  /* 右栏图例行（V4.5，预览口径）：最多 3 枚 chips（比较模式＝比较集合；筛选态＝所选那个；否则＝最近使用＋请求最多），
   * 每枚是按钮（点选＝按它筛选、再点恢复；比较模式＝进出集合），显示完整模型名与身份色。其余模型折成不可点的
   * 「其他 N 个」，筛选态追加「恢复全部 ×」；聚合档无筛选时整行是一句「全部模型 · 加权均速」。 */
  function zuHudLegendHtml(m) {
    var row = m.legendRow;
    if (!row) return "";
    if (row.all) return '<span class="zu-hud-lg-i zu-hud-dim">' + zuHudEsc(L("全部模型 · 加权均速", "all models · weighted avg")) + "</span>";
    var h = "", i, l;
    for (i = 0; i < row.items.length; i++) {
      l = row.items[i];
      var nm = l.dup ? l.name + " \u00b7 " + zuHudShortProvider(l.provider) : (l.key === "\x1fother" ? L("其他", "other") : l.name);
      h += '<button type="button" class="zu-hud-btn zu-hud-chip" data-zu-hud-act="pick" data-zu-hud-key="' + zuHudEsc(zuHudKeyAttr(l.key)) +
        '" aria-pressed="' + (row.compare || row.filtered ? "true" : "false") + '" title="' + zuHudEsc((l.provider ? l.provider + " / " : "") + l.name) + '"><i class="zu-hud-dot"' +
        (l.color ? ' style="background:' + zuHudEsc(l.color) + '"' : "") + ' aria-hidden="true"></i><span>' + zuHudEsc(nm) + "</span></button>";
    }
    if (row.filtered) h += '<button type="button" class="zu-hud-btn zu-hud-chip zu-hud-chip-clear" data-zu-hud-act="clear-filter" title="' + zuHudEsc(L("恢复全部模型", "Show all models")) + '">' + zuHudEsc(L("恢复全部 ×", "All ×")) + "</button>";
    else if (row.rest > 0) h += '<span class="zu-hud-chip-more"><i class="zu-hud-dot" aria-hidden="true"></i>' + zuHudEsc(L("其他 ", "other ") + row.rest + L(" 个", "")) + "</span>";
    return h;
  }
  var ZU_HUD_RANK_NOTE_TEXT = { full: ["最多 3 个，请先取消一个", "Up to 3; deselect one first"], last: ["至少保留一个", "Keep at least one"],
    lost: ["筛选的模型不在这一档，已恢复全部", "The filtered model is not in this range; showing all"],
    dropped: ["有的模型不在这一档，已移出比较", "Some compared models are not in this range; removed"] };
  function zuHudSetFocus(hud, key, root) {
    if (!hud || hud.focusModel === key) return;
    hud.focusModel = key;
    zuHudResync(hud, root || hud.root);
  }
  /* 榜单与图例行各接一次监听（随浮层 DOM 销毁）：悬停／聚焦某行或某枚 chip → 瞬时聚焦该模型（纯视觉，不改统计、排序、滚动）。 */
  function zuHudWireFocus(el, hud, sel) {
    if (!el || el.__zuHudFocusWired) return;
    el.__zuHudFocusWired = true;
    var rowOf = function (t) { return t && t.closest ? t.closest(sel) : null; };
    var hover = null;
    el.addEventListener("pointerover", function (e) {
      var row = rowOf(e.target);
      if (!row || row === hover) return;
      hover = row;
      zuHudSetFocus(hud, zuHudKeyOfEl(row));
    });
    el.addEventListener("pointerleave", function () { hover = null; zuHudSetFocus(hud, ""); });
    el.addEventListener("focusin", function (e) { var row = rowOf(e.target); if (row) zuHudSetFocus(hud, zuHudKeyOfEl(row)); });
    el.addEventListener("focusout", function (e) { if (!e.relatedTarget || !el.contains(e.relatedTarget)) zuHudSetFocus(hud, ""); });
  }
  function zuHudSetQuery(hud, root, q) {
    if (!hud) return false;
    var v = String(q == null ? "" : q);
    if (hud.query === v) return false;
    hud.query = v;
    return zuHudResync(hud, root || hud.root);
  }
  /* 搜索框：支持输入法（合成中不应用、也不处理任何快捷键；compositionend 才应用），框内 Esc 先清查询。 */
  function zuHudWireSearch(el, hud, root) {
    if (!el || el.__zuHudSearchWired) return;
    el.__zuHudSearchWired = true;
    el.__zuHudIme = false;
    el.addEventListener("compositionstart", function () { el.__zuHudIme = true; });
    el.addEventListener("compositionend", function () { el.__zuHudIme = false; zuHudSetQuery(hud, root, el.value); });
    el.addEventListener("blur", function () { if (el.__zuHudIme) el.__zuHudIme = false; });   // 宿主怪癖兜底（01 同款）：compositionend 不派发时复位，豁免不卡死整个元素生命周期
    el.addEventListener("input", function () { if (!el.__zuHudIme) zuHudSetQuery(hud, root, el.value); });
    el.addEventListener("keydown", function (e) {
      if (e.isComposing || el.__zuHudIme) return;
      if (e.key === "Escape" && hud && hud.query) { e.preventDefault(); e.stopPropagation(); zuHudSetQuery(hud, root, ""); }
    });
  }
  /* 就地刷新：只改文本、类名、hidden、折线点与数据点的属性，不替换任何节点——焦点、选择、
   * 指针命中的按钮都留在原地。hud 可省略（省略时绘图区的交互拿不到运行态）。 */
  /* ---------- 模型名智能中间省略（V4.6 立、V4.7 加固）----------
   * 优先完整显示；放不下时保留家族（首个词，或首词＋紧跟的短型号词）与尽量长的后缀（从词边界起量），都放不下才按字素收缩家族。
   * 量宽走 canvas（单例），每套字体一个量尺；结果按「字体签名｜适配算法版本｜全名｜可用宽度」有界缓存（HUD-02：字体一变键就变）。
   * 榜单级适配（HUD-05）：同一榜单里适配文本撞车的几行，按全名字典序最小的一行保留基础适配，其余换「家族…差异词…后缀」
   * （差异词＝与同组其它全名第一个不同的词，如版本号），仍撞车再退回「头…尾」均衡截断；适配方案按「模型集合」记住，排序、搜索
   * （HUD-06）：榜单行是按钮，全名节点常驻 DOM 但适配后 display:none、适配文本又 aria-hidden——按钮另给一句完整的 aria-label。
   * 读取纪律（HUD-07）：两级缓存——先按「榜单内容签名＋字体签名＋字素切分器是否可用」判断要不要重量（一次 getComputedStyle，
   * 不碰布局），要重量才读一次可用宽度（同一张网格的行宽相同，只读一行），不再逐行读 clientWidth；不在 pointermove、
   * 不在每拍刷新里重量。 */
  var ZU_HUD_FIT = { cv: null, ctx: null, act: null, actCtx: null, map: {}, order: [], max: 800, fonts: {}, epoch: 0, seg: null, segOk: null };
  var ZU_HUD_FIT_VER = 4;   // 适配算法版本：进了缓存键，改算法不会读到旧结果（v4：可用宽度先按 0.5px 向下取整再适配）
  var ZU_HUD_FIT_PROBE = "1px zu-hud-fit-probe";   // 建档前的置位值：回读不等于它，才知道字体赋值真的生效（引擎对字体串只忽略、不报错）
  /* 字体资源到位、换字体、主题换了字号（document.fonts 的 loadingdone）：所有量尺、适配结果与当前激活的字体签名作废，下一拍同步按新字体重量 */
  function zuHudFontsChanged() { ZU_HUD_FIT.epoch++; ZU_HUD_FIT.map = {}; ZU_HUD_FIT.order = []; ZU_HUD_FIT.fonts = {}; ZU_HUD_FIT.act = null; ZU_HUD_FIT.actCtx = null; }
  /* 字体签名：族、字号、字重、样式、字距＋字体纪元——任何一项变了键就变。字重取元素的真实计算值（榜单名是 500、图例 chip 继承宿主的字重，
   * 不能共用一个兜底字重），读不到计算样式或样式没报字重才用调用方给的兜底值。font-stretch 不进签名：canvas 不吃它，HUD 也没设；
   * tabular-nums canvas 同样不吃，由量尺的数字步进补差 */
  function zuHudFitFont(el, weight) {
    var cs = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
    var px = cs ? parseFloat(cs.fontSize) || 0 : 0; if (!(px > 0)) px = 12;
    var fam = cs && cs.fontFamily ? cs.fontFamily : "sans-serif", style = cs && cs.fontStyle ? cs.fontStyle : "normal", ls = cs && cs.letterSpacing && cs.letterSpacing !== "normal" ? cs.letterSpacing : "0px";
    var wt = cs && cs.fontWeight ? cs.fontWeight : (weight || 500);
    return { px: px, letterSpacing: ls, css: style + " " + wt + " " + px + "px " + fam,
      key: style + "|" + wt + "|" + px + "|" + fam + "|" + ls + "|" + ZU_HUD_FIT.epoch };
  }
  /* 让共享 context 切到 st 这套字体。已是这套（签名、context 实例、回读的字体与字距都对得上）零赋值返回——回读每次量之前都做，canvas 被外部重置
   * （宽高被重新赋值会让字体、字距回到默认）时激活签名不会跟着脱节。否则赋值后回读核对：引擎对字体串只忽略不报错，不回读会把「还停在上一套
   * 字体」当成已激活。切不过去时清掉激活签名、返回 false（失败不记成成功，下次再试）。字距只核对赋值后的回读值前后一致，
   * 不探测引擎是否真的吃了这个赋值（Chromium 支持 letterSpacing；忽略它的引擎量不出字距，与此前的行为相同）。 */
  function zuHudFitActivate(ctx, st) {
    if (!ctx) return false;
    if (ZU_HUD_FIT.actCtx === ctx && ZU_HUD_FIT.act === st.key && st.set !== undefined && ctx.font === st.set && ctx.letterSpacing === st.setLs) return true;
    try {
      if (st.set === undefined) { ctx.font = ZU_HUD_FIT_PROBE; if (ctx.font !== ZU_HUD_FIT_PROBE) { ZU_HUD_FIT.act = null; ZU_HUD_FIT.actCtx = null; return false; } }   // 连置位都没生效（引擎忽略一切字体串）：就此停下，免得把停在上一套字体的回读当成「赋值生效」
      ctx.font = st.css;
      if (typeof ctx.letterSpacing === "string") ctx.letterSpacing = st.letterSpacing || "0px";   // Chromium 支持；不支持的引擎字距恒 0，键里仍带着
    } catch (e) { ZU_HUD_FIT.act = null; ZU_HUD_FIT.actCtx = null; return false; }
    var now = ctx.font, lsNow = ctx.letterSpacing;   // 没有 letterSpacing 的引擎两头都是 undefined，照样相等
    if (st.set === undefined) { if (now === ZU_HUD_FIT_PROBE) { ZU_HUD_FIT.act = null; ZU_HUD_FIT.actCtx = null; return false; } st.set = now; st.setLs = lsNow; }
    else if (now !== st.set || lsNow !== st.setLs) { ZU_HUD_FIT.act = null; ZU_HUD_FIT.actCtx = null; return false; }
    ZU_HUD_FIT.actCtx = ctx; ZU_HUD_FIT.act = st.key; return true;
  }
  /* 数字步进：按 st 的字体量 0–9。HUD 用 tabular-nums（等宽数字），canvas 量的是比例数字：逐个数字按「最宽数字」的步进补差，否则带版本号的
   * 适配文本（Model-01…x、deep…v4.1…flash）会被量窄、落进 DOM 后溢出被样式截掉一截（V4.7 实测） */
  function zuHudFitDigits(ctx, st) {
    var max = 0, w = {};
    try { for (var dg = 0; dg < 10; dg++) { var dw = ctx.measureText(String(dg)).width; w[dg] = dw; if (dw > max) max = dw; } } catch (e) { return false; }
    st.digitMax = max; st.digitW = w; st.epoch = ZU_HUD_FIT.epoch; return true;
  }
  /* 每套字体一个量尺，共用一块 canvas（全页只建一次）。量之前先确认 context 已切到这套字体：各套量尺交替使用时，上一套把 ctx.font／letterSpacing
   * 改走了，缓存命中的量尺直接量会用到别人的字体。没有 canvas（VM 沙箱）、切不过去都返回 null，留给样式的尾部省略号兜底；取不到 context
   * 不记档，下次再试。 */
  function zuHudFitMeasurer(font) {
    var st = ZU_HUD_FIT.fonts[font.key];
    if (!st) {
      try {
        if (typeof document !== "undefined" && document.createElement) {
          if (!ZU_HUD_FIT.cv) ZU_HUD_FIT.cv = document.createElement("canvas");   // 只建一次；建不起来下次再试
          if (ZU_HUD_FIT.cv && !ZU_HUD_FIT.ctx && typeof ZU_HUD_FIT.cv.getContext === "function") ZU_HUD_FIT.ctx = ZU_HUD_FIT.cv.getContext("2d");   // 取不到 context：留着 canvas，下次只重试这一步
        }
      } catch (e) { ZU_HUD_FIT.ctx = null; }
      var ctx = ZU_HUD_FIT.ctx;
      if (!ctx || typeof ctx.measureText !== "function") { ZU_HUD_FIT.ctx = null; return null; }   // 没有 canvas、或取到的 context 没有 measureText：丢掉它，下次重试 getContext
      st = { key: font.key, css: font.css, letterSpacing: font.letterSpacing, set: undefined, epoch: -1, digitMax: 0, digitW: null, m: null };
      if (!zuHudFitActivate(ctx, st) || !zuHudFitDigits(ctx, st)) return null;   // 建不起来的不进缓存
      st.m = function (t) {
        var cx = ZU_HUD_FIT.ctx;
        if (!zuHudFitActivate(cx, st)) return NaN;   // 切不过去：量不了（NaN 让所有「放得下」的判断为假）
        if (st.epoch !== ZU_HUD_FIT.epoch) zuHudFitDigits(cx, st);   // 旧纪元的量尺在新纪元里又被用到：数字步进按现在的字体资源重量
        var w; try { w = cx.measureText(t).width; } catch (e) { return NaN; }   // 量的时候抛了：同切不过去，交给上一步的不适配路径，不往上冒
        for (var i = 0; i < t.length; i++) { var cd = t.charCodeAt(i) - 48; if (cd >= 0 && cd <= 9 && st.digitMax > st.digitW[cd]) w += st.digitMax - st.digitW[cd]; }
        return w;
      };
      var keys = Object.keys(ZU_HUD_FIT.fonts);
      if (keys.length >= 8) delete ZU_HUD_FIT.fonts[keys[0]];   // 有界
      ZU_HUD_FIT.fonts[font.key] = st;
    }
    return zuHudFitActivate(ZU_HUD_FIT.ctx, st) ? st.m : null;
  }
  /* 按字素切分（HUD-05 Unicode）：代理对、组合序列、ZWJ 连写的 emoji 不被切开；没有 Intl.Segmenter 时退回按码点（仍不切代理对） */
  function zuHudGraphemes(text) {
    if (ZU_HUD_FIT.segOk === null) {
      try { ZU_HUD_FIT.seg = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : false; } catch (e) { ZU_HUD_FIT.seg = false; }
      ZU_HUD_FIT.segOk = !!ZU_HUD_FIT.seg;
    }
    if (ZU_HUD_FIT.seg) { var out = []; for (const x of ZU_HUD_FIT.seg.segment(text)) out.push(x.segment); return out; }   // Segments 是可迭代对象（没有 forEach）
    return Array.from(text);
  }
  function zuHudTokens(text) {   // 词（连续的非分隔符字符）及其在原串里的起点；分隔符＝空白 - . /
    var toks = [], re = /[^\s\-.\/]+/g, mt;
    while ((mt = re.exec(text))) toks.push({ s: mt.index, t: mt[0] });
    return toks;
  }
  /* 单个名字的适配：放得下返回全名；否则 家族…最长后缀 → 家族按字素收缩＋末词 → 只剩家族开头… → 只剩省略号（宽度连省略号都容不下）。
   * 除了最后一种，返回的文本一定量得进 avail（measure(out) ≤ avail）。 */
  function zuHudFitName(measure, text, avail, fontKey) {
    var q = Math.floor(avail * 2 + 1e-6), room = q / 2;   // 可用宽度按 0.5px 向下取整：同一格里的两个宽度共用一份结果，窄的那个也放得进（＋1e-6 容浮点噪声）
    var key = "f" + ZU_HUD_FIT_VER + "\x1f" + (fontKey || "") + "\x1f" + text.length + ":" + text + "\x1f" + q, hit = ZU_HUD_FIT.map[key];
    if (hit !== undefined) return hit;
    var out = text, EL = "\u2026", bad = false, fit = function (t) { var w = measure(t); if (!(typeof w === "number" && isFinite(w))) { bad = true; return false; } return w <= room; };   // 量尺切不过去时交回非有限值：按放不下算，且这一次的结果不进缓存（见下）
    if (!fit(text)) {
      out = EL;
      var toks = zuHudTokens(text);
      if (toks.length && fit(EL)) {
        var k, suf, fam = toks[0].t, best = null;
        /* 家族两种取法：只取首词；或首词＋紧跟的短词（≤4 字符，如型号／版本号 Model-01、GLM-5.3）。每种取法配「放得下的最长后缀」
         * （后缀从词边界起量），按保住的词数多者胜，打平取只留首词的那种（deepseek-v4.1-flash → deepseek…flash） */
        for (var fi = 0; fi < 2; fi++) {
          var fk = fi === 0 ? 1 : (toks.length > 2 && toks[1].t.length <= 4 && toks[1].t.indexOf(EL) < 0 ? 2 : -1);
          if (fk < 0) continue;
          var f2 = text.slice(0, toks[fk - 1].s) + toks[fk - 1].t;
          for (k = fk; k < toks.length; k++) {
            suf = text.slice(toks[k].s).replace(/^[\s\-.\u2026]+/, "");
            if (!suf) continue;
            if (fit(f2 + EL + suf)) { var score = fk + (toks.length - k); if (!best || score > best.score) best = { text: f2 + EL + suf, score: score }; break; }
          }
        }
        if (best) out = best.text;
        if (out === EL) {   // 家族＋末词也放不下：家族按字素二分收缩，末词保留
          var g = zuHudGraphemes(fam), last = toks[toks.length - 1].t, lo = 0, hi = g.length, mid, n = 0;
          var head = function (c) { return g.slice(0, c).join(""); };
          if (fit(EL + last)) { while (lo <= hi) { mid = (lo + hi) >> 1; if (fit(head(mid) + EL + last)) { n = mid; lo = mid + 1; } else hi = mid - 1; } out = head(n) + EL + last; }
          else { lo = 1; while (lo <= hi) { mid = (lo + hi) >> 1; if (fit(head(mid) + EL)) { n = mid; lo = mid + 1; } else hi = mid - 1; } out = head(n) + EL; }
        }
      }
    }
    if (bad) return text;   // 量不了的那一次不适配、返回全名（留给样式的尾部省略号兜底），也不写缓存：否则这次的结果会被当成正常结果一直复用
    if (ZU_HUD_FIT.order.length >= ZU_HUD_FIT_MAX) { delete ZU_HUD_FIT.map[ZU_HUD_FIT.order.shift()]; }   // 有界：先进先出
    ZU_HUD_FIT.map[key] = out; ZU_HUD_FIT.order.push(key);
    return out;
  }
  var ZU_HUD_FIT_MAX = 800;
  /* 撞车消解：full 与同组其它全名（peers）适配后相同——取「与所有 peers 的公共词前缀之后、公共词后缀之前」的那一段作差异段
   * （deepseek-v4.1-flash-provider-a 与 …v4.2…／…v4.3… 的差异段是 v4.1），组「家族…差异段…公共后缀」：家族按字素收缩到放得下，
   * 公共后缀从长到短试；没有差异段（只差在字素内部）或都放不下返回 null */
  function zuHudFitDistinct(measure, full, peers, avail, fontKey) {
    var toks = zuHudTokens(full), EL = "\u2026", k, p;
    if (!toks.length) return null;
    var pt = peers.map(zuHudTokens), lead = 0, tail = 0;
    for (k = 0; k < toks.length; k++) { var same = true; for (p = 0; p < pt.length; p++) if (!pt[p][k] || pt[p][k].t !== toks[k].t) { same = false; break; } if (!same) break; lead++; }
    for (k = 0; k < toks.length - lead; k++) { var same2 = true; for (p = 0; p < pt.length; p++) { var o = pt[p][pt[p].length - 1 - k]; if (!o || o.t !== toks[toks.length - 1 - k].t) { same2 = false; break; } } if (!same2) break; tail++; }
    if (lead + tail >= toks.length) return null;
    var lastMid = toks[toks.length - 1 - tail], mStart = toks[lead].s;
    if (lead > 0 && toks[lead - 1].t.length <= 3) mStart = toks[lead - 1].s;   // 差异段前面紧挨着一个短词（v4.1 里的 v4）：一起带上，读着才是完整的版本号
    var mid = full.slice(mStart, lastMid.s + lastMid.t.length);
    var g = zuHudGraphemes(toks[0].t), fit = function (t) { return measure(t) <= avail; }, head = function (c) { return g.slice(0, c).join(""); };
    for (var e = toks.length; e >= toks.length - tail; e--) {
      var suf = e > toks.length - tail ? full.slice(toks[toks.length - tail].s, toks[e - 1].s + toks[e - 1].t.length) : "";
      var lo = 0, hi = g.length, n = -1, m2, cand;
      while (lo <= hi) { m2 = (lo + hi) >> 1; cand = head(m2) + EL + mid + (suf ? EL + suf : ""); if (fit(cand)) { n = m2; lo = m2 + 1; } else hi = m2 - 1; }
      if (n >= 0) { var txt = head(n) + EL + mid + (suf ? EL + suf : ""); if (txt !== full) return txt; }
    }
    return null;
  }
  /* 均衡截断：头一半、尾一半，按字素二分到放得下 */
  function zuHudFitBalanced(measure, full, avail) {
    var g = zuHudGraphemes(full), EL = "\u2026", a = 0, b = g.length, mid, best = full;
    while (a <= b) { mid = (a + b) >> 1; var cand = g.slice(0, Math.ceil(mid / 2)).join("") + EL + g.slice(g.length - (mid >> 1)).join(""); if (cand.length < full.length && measure(cand) <= avail) { best = cand; a = mid + 1; } else b = mid - 1; }
    return best;
  }
  /* 让位文本：与 peers 取差异段 → 「头…尾」均衡截断 → 两头各再收一个字素，取第一个没被别人用掉（owner 里没有）且放得下的；都撞返回 null */
  function zuHudFitUnique(measure, full, peers, avail, fontKey, owner) {
    var has = function (t) { return Object.prototype.hasOwnProperty.call(owner, t); };
    var d = zuHudFitDistinct(measure, full, peers, avail, fontKey);
    if (d && !has(d)) return d;
    var g = zuHudGraphemes(full), EL = "\u2026", n = g.length;
    for (var drop = 0; drop < n; drop++) {
      var keep = n - drop, cand = g.slice(0, Math.ceil(keep / 2)).join("") + EL + g.slice(n - (keep >> 1)).join("");
      if (cand !== full && measure(cand) <= avail && !has(cand)) return cand;
    }
    return null;
  }
  /* 跑一遍适配：rows＝[{ nm（量宽度的行内格）, el（写适配文本的节点）, full, clip（切换 zu-hud-rk-clip 的节点，可无） }]，同一张网格行宽相同。 */
  function zuHudFitApply(rows, fontKey, measure, width) {
    var base = {}, byFull = {}, full, i;
    for (i = 0; i < rows.length; i++) { full = rows[i].full; if (byFull[full] === undefined) { byFull[full] = zuHudFitName(measure, full, width, fontKey); base[full] = []; } base[full].push(i); }
    var groups = {};
    for (full in base) { var t0 = byFull[full]; if (t0 !== full) (groups[t0] = groups[t0] || []).push(full); }
    var fits = {};
    for (var t in groups) {
      if (groups[t].length < 2) continue;   // 没撞车（只有它一个适配成这个文本）：保留基础适配
      var mem = groups[t].slice().sort();
      var used = {};
      for (i = 0; i < mem.length; i++) {   // 组里每一行都试差异段方案（各带自己的版本号），放不下或与已用的文本相同再退回均衡截断
        var f1 = mem[i], others = mem.filter(function (x) { return x !== f1; });
        var d = zuHudFitDistinct(measure, f1, others, width, fontKey), bal = d && !used[d] ? d : zuHudFitBalanced(measure, f1, width);
        var txt = used[bal] && d && !used[d] ? d : bal;
        used[txt] = 1; fits[f1] = txt;
      }
    }
    for (full in base) if (fits[full] === undefined) fits[full] = byFull[full];
    /* 整表查重：消歧只在撞车组里做，差异段或均衡截断退回来的结果仍可能撞上别行（同组的均衡截断、别组的基础适配）——
     * 后来者让位（见 zuHudFitUnique），同一张表里的适配文本互不相同 */
    var owner = {};
    for (i = 0; i < rows.length; i++) {
      var fu = rows[i].full, tx = fits[fu];
      if (Object.prototype.hasOwnProperty.call(owner, tx) && owner[tx] !== fu) { var alt = zuHudFitUnique(measure, fu, [owner[tx]], width, fontKey, owner); if (alt) { tx = alt; fits[fu] = alt; } }
      owner[tx] = fu;
    }
    for (i = 0; i < rows.length; i++) {   // 写：只改适配文本与类名
      var it = rows[i], txt2 = fits[it.full], clip = txt2 !== it.full;
      if (clip) { if (it.el.textContent !== txt2) it.el.textContent = txt2; }
      else if (it.el.__zuHudFitDirty) it.el.textContent = it.full;
      it.el.__zuHudFitDirty = clip;
      if (it.clip && it.clip.classList.contains("zu-hud-rk-clip") !== clip) it.clip.classList.toggle("zu-hud-rk-clip", clip);
    }
    return fits;
  }
  /* 左栏榜单：全名节点常驻（.zu-hud-rk-name），适配文本写进 .zu-hud-rk-fit。sig＝这一拍的榜单签名（内容、排序、筛选、比较态都算），
   * setSig＝榜单当前行集合的签名（不含排序；搜索会过滤行，所以含不含搜索取决于命中多少）。适配方案按行集合记在榜单上：排序后同一模型显示不变。 */
  function zuHudFitNames(list, sig, setSig, filtered, env) {
    if (!list || !list.querySelectorAll || !list.querySelector) return;
    if (!sig) { list.__zuHudFitSig = ""; return; }
    var font = zuHudFitFont(list.querySelector(".zu-hud-rk-name") || list, 500);
    zuHudGraphemes("");   // 字素切分器是否可用也进签名（首次调用后不再变）
    var stamp = sig + "@" + font.key + "#" + ZU_HUD_FIT.segOk + "@" + (env || "na");   // 布局环境（视口宽、极低档）变了也重适配——只读视口宽与档位属性，不读布局
    var rows = list.__zuHudFitRows;
    /* 缓存的行节点已被换掉：重建榜单时若焦点在被点的行上，移除节点会同步派发 focusout → zuHudSetFocus 重入一次同步，里层先重建并落了字、
     * 记下签名；外层的赋值接着完成又换了一批节点，签名却与里层相同——只看签名会直接跳过，新节点没有适配文本。节点脱离开了文档就重收重落
     * （isConnected 是属性读，不碰布局） */
    var stale = !!(rows && rows.length && rows[0].nm && rows[0].nm.isConnected === false);
    if (list.__zuHudFitSig === stamp && !stale) return;   // 布局环境没变：直接复用（没有读布局）
    if (stale || !rows || list.__zuHudFitRowsSig !== sig) {   // 榜单内容变了：行节点重新收一次（只遍历 DOM，不读布局）
      var nms = list.querySelectorAll(".zu-hud-rk-nm"); rows = [];
      for (var i = 0; i < nms.length; i++) { var fullEl = nms[i].querySelector(".zu-hud-rk-name"), fitEl = nms[i].querySelector(".zu-hud-rk-fit"); if (fullEl && fitEl) rows.push({ nm: nms[i], el: fitEl, full: fullEl.textContent, clip: nms[i], fitEl: fitEl, fullEl: fullEl }); }
      list.__zuHudFitRows = rows; list.__zuHudFitRowsSig = sig;
    }
    if (!rows.length) { list.__zuHudFitSig = stamp; return; }
    var width = rows[0].nm.clientWidth;   // 读：同一张网格行宽相同，只读一行
    if (!(width > 0)) { list.__zuHudFitSig = ""; return; }   // 榜单还藏着（窄屏覆盖页没开）：这一拍不量、签名清空，显示后的下一拍再算（行节点被换过而签名没变时，不清会被当成已适配）
    var measure = zuHudFitMeasurer(font);
    if (!measure) return;                 // 没有 canvas、或这一拍切不过去：留给样式里的尾部省略号兜底；签名不记，下一拍再试
    list.__zuHudFitSig = stamp;
    var avail = Math.max(0, width - 0.5), plan = list.__zuHudFitPlan, usePlan = plan && plan.font === font.key && plan.width === width && setSig && plan.setSig === setSig;   // 行集合没变就复用（排序、搜索命中全部行都是）；搜索后榜单只剩匹配行＝行集合变了，按匹配到的行重新定方案
    if (usePlan && rows.every(function (r) { return typeof plan.fits[r.full] === "string"; })) {   // 模型集合没变（只是排序或搜索变了）：按记住的方案落字，不重量
      for (var j = 0; j < rows.length; j++) { var it = rows[j], txt = plan.fits[it.full], clip = txt !== it.full;
        if (clip) { if (it.el.textContent !== txt) it.el.textContent = txt; } else if (it.el.__zuHudFitDirty) it.el.textContent = it.full;
        it.el.__zuHudFitDirty = clip; if (it.clip.classList.contains("zu-hud-rk-clip") !== clip) it.clip.classList.toggle("zu-hud-rk-clip", clip); }
      return;
    }
    /* 整表适配包一层：量到非有限值（量尺切不过去）就按放不下算，这一次不记方案、不记签名——否则「全名」会被当成记住的方案，
     * 之后同一集合只换排序时按它落字、不再重量；签名清空后下一拍重做 */
    var bad = false, m2 = function (t) { var w = measure(t); if (!(typeof w === "number" && isFinite(w))) { bad = true; return NaN; } return w; };
    var fits = zuHudFitApply(rows, font.key, m2, avail);
    if (bad) { list.__zuHudFitSig = ""; return; }
    if (!filtered && setSig) list.__zuHudFitPlan = { setSig: setSig, font: font.key, width: width, fits: fits };
  }
  /* 右栏图例 chips：单枚最宽 32%，放不下同样换「家族…后缀」（title 另给供应商与全名）。可用宽度＝这枚 chip 的宽度上限
   * （min(230px, 行宽 32%)）减去色点、间距与内边距——不拿 chip 当前的外框当可用宽度：整行放不下时 flex 会把它压扁，
   * 适配后它又随文字收窄，拿当前外框量会一拍比一拍窄；按上限量，签名才稳定、短名字也不会被无故截短 */
  function zuHudFitChips(row, sig, env) {
    if (!row || !row.querySelectorAll || !row.querySelector) return;
    if (!sig) { row.__zuHudFitSig = ""; return; }
    var first = row.querySelector(".zu-hud-chip span");
    if (!first) { row.__zuHudFitSig = ""; return; }
    var font = zuHudFitFont(first, 500), stamp = sig + "@" + font.key + "@" + (env || "na");
    if (row.__zuHudFitSig === stamp) return;
    var rowW = row.clientWidth;
    if (!(rowW > 0)) return;   // 行还藏着（没排版宽度）：这一拍不量也不记签名，显示后的下一拍再算
    var chips = row.querySelectorAll(".zu-hud-chip");
    if (!(row.__zuHudChipChrome >= 0)) row.__zuHudChipChrome = Math.max(0, chips[0].clientWidth - first.clientWidth);
    var measure = zuHudFitMeasurer(font);
    if (!measure) return;   // 没有 canvas、或这一拍切不过去：签名不记，下一拍再试
    row.__zuHudFitSig = stamp;
    var avail = Math.max(0, Math.min(230, rowW * 0.32) - row.__zuHudChipChrome - 0.5);
    var rows = [];   // 与榜单同一套适配（zuHudFitApply）：放不下的换「家族…后缀」，同家族多版本适配后撞车的整行一起消歧，不出两枚同文 chip
    for (var i = 0; i < chips.length; i++) {
      var sp = chips[i].querySelector("span");
      if (!sp) continue;
      if (sp.__zuHudFull === undefined) sp.__zuHudFull = sp.textContent;
      rows.push({ el: sp, full: sp.__zuHudFull, clip: null });
    }
    var bad = false, m2 = function (t) { var w = measure(t); if (!(typeof w === "number" && isFinite(w))) { bad = true; return NaN; } return w; };
    zuHudFitApply(rows, font.key, m2, avail);
    if (bad) row.__zuHudFitSig = "";   // 量到非有限值：这一次不记签名，下一拍重做（同 zuHudFitNames）
  }
  function zuHudSync(container, m, hud) {
    if (!container || !m) return false;
    var root = container.classList && container.classList.contains("zu-perf-hud") ? container
      : (container.querySelector ? container.querySelector(".zu-perf-hud") : null);
    if (!root) return false;
    var f = zuHudFields(root), i;
    if (hud) { hud.root = root; root.__zuHudHud = hud; }   // 记下运行态：档位变化后定位函数要补一拍同步
    zuHudAria(root, "data-zu-hud-state", m.state);
    zuHudAria(root, "data-zu-hud-view", m.view || "state");
    zuHudAria(root, "data-zu-hud-enrich", m.enrich);
    var wasPinned = root.getAttribute("data-zu-hud-pinned") === "1";
    zuHudAria(root, "data-zu-hud-pinned", m.pinned ? "1" : "0");
    if (wasPinned !== !!m.pinned && f.plot) f.plot.__zuHudRect = null;
    var color = m.color ? " zu-hud-c-" + m.color : "";
    if (f.title) zuHudText(f.title, m.title);
    if (f.stateLabel && f.stateLabel.parentNode) {
      var cls = "zu-hud-state" + color;
      if (f.stateLabel.parentNode.className !== cls) f.stateLabel.parentNode.className = cls;
      zuHudText(f.stateLabel, m.label);
    }
    if (f.pin) {
      var pinLabel = zuHudPinLabel(m.pinned);
      zuHudSetPressed(f.pin, m.pinned); zuHudAria(f.pin, "aria-label", pinLabel); zuHudAria(f.pin, "title", pinLabel);
    }
    zuHudHidden(f.insight, !m.center);
    zuHudAria(root, "data-zu-hud-kind", m.chart.kind || "");
    zuHudAria(root, "data-zu-hud-rank-open", m.rankOpen ? "1" : "0");
    zuHudAria(root, "data-zu-hud-filter", m.filterKey ? "1" : "0");
    zuHudAria(root, "data-zu-hud-fp", m.fp || "");
    /* V4.5 右栏图例行：只列强调的几枚（items 来自 m.legendRow，与着色同一份强调集合），签名闸重建 */
    var row = m.legendRow || null;
    var ml = !!(row && (row.items.length || row.all || row.rest > 0));
    if (ml && f.modelsLine) {
      var sig = row.items.map(function (l) { return l.key + "=" + l.name + "=" + l.color; }).join("|") + "#" + row.rest + "#" + row.all + "#" + row.filtered + "#" + row.compare;
      if (f.modelsLine.__zuHudSig !== sig) {
        f.modelsLine.__zuHudSig = sig;
        f.modelsLine.innerHTML = zuHudLegendHtml(m);
        f.modelsLine.__zuHudFitSig = "";   // 换了节点就作废适配签名：赋值中途若被重入的同步抢先适配并记了签名（被点的 chip 有焦点时同步派发 focusout，同 zuHudFitNames 的说明），外层这批新 chip 会被跳过、显示全名被样式硬裁
        f.modelsLine.__zuHudChipChrome = -1;   // chips 重建：色点与内边距占的宽度重新量
      }
      var chips = f.modelsLine.querySelectorAll(".zu-hud-chip"), ck;
      for (ck = 0; ck < chips.length; ck++) {   // 瞬时聚焦只改类名（不重建，聚焦中的 chip 不丢焦点）
        var ccn = "zu-hud-btn zu-hud-chip" + (chips[ck].getAttribute("data-zu-hud-act") === "clear-filter" ? " zu-hud-chip-clear" : "") + (m.chart.focusModel && zuHudKeyOfEl(chips[ck]) === m.chart.focusModel ? " zu-hud-lit" : "");
        if (chips[ck].className !== ccn) chips[ck].className = ccn;
      }
      if (hud) zuHudWireFocus(f.modelsLine, hud, ".zu-hud-chip");
    }
    zuHudHidden(f.modelsLine, !ml);
    /* 适配签名带布局环境（视口宽决定浮层档位与列宽；极低档多一条滚动条）：跨断点后的当拍就按新宽度重适配，不留一拍旧文本。只读视口宽与档位属性 */
    var fitEnv = (typeof window !== "undefined" && window && window.innerWidth ? Math.round(window.innerWidth) : "na") + "|" + (root && root.getAttribute && root.getAttribute("data-zu-hud-min") === "1" ? 1 : 0);
    if (ml && f.modelsLine) zuHudFitChips(f.modelsLine, (f.modelsLine.__zuHudSig || "") + "#" + ml, fitEnv);   // V4.6：放不下的 chip 换「家族…后缀」（行已显示、量得到宽度）
    /* V4.5 验收反馈（12-18 用户：悬停出气泡时面板高度变化）：实时态有 line2/cap2 两行、查看态没有，
     * 悬停历史轮次时面板在两种布局间跳。这两行改「空时 visibility:hidden 占位」——高度恒定，
     * 文字照旧隐藏；低高度档仍由下方规则 display:none 整行收掉。 */
    if (f.line2) { var l2v = !!m.line2; if (f.line2.style.visibility !== (l2v ? "visible" : "hidden")) f.line2.style.visibility = l2v ? "visible" : "hidden"; }
    zuHudText(f.line2, m.line2);
    /* 聚合作用域标签（标题行标题右侧）：只在聚合档读到作用域时有值 */
    if (f.scope) { zuHudHidden(f.scope, !m.scope); zuHudText(f.scope, m.scope || ""); }
    zuHudHidden(f.time, !m.time); zuHudText(f.time, m.time); zuHudAria(f.time, "title", m.timeFull || "");
    if (f.hero) { zuHudText(f.hero, m.hero); var hc = zuHudHeroClass(m); if (f.hero.className !== hc) f.hero.className = hc; }
    if (f.cap) { var capCls = zuHudCapClass(m); if (f.cap.className !== capCls) f.cap.className = capCls; }
    zuHudText(f.unit, m.unit);
    if (f.side) { var sc = "zu-hud-side" + (m.sideTone ? " zu-hud-side-" + m.sideTone : ""); if (f.side.className !== sc) f.side.className = sc; }
    zuHudHidden(f.side, !m.sideV); zuHudText(f.sideV, m.sideV); zuHudText(f.sideL, m.sideL);
    zuHudText(f.cap, m.cap);
    if (f.cap2) { var c2v = !!m.cap2; if (f.cap2.style.visibility !== (c2v ? "visible" : "hidden")) f.cap2.style.visibility = c2v ? "visible" : "hidden"; }
    zuHudText(f.cap2, m.cap2);
    if (f.note) { zuHudHidden(f.note, !m.note); zuHudText(f.note, m.note || ""); }
    /* V4.5 统计行：辅助格（最新／最高／最低／请求数／模型数）；进行中状态与比较模式只出主值与辅值 */
    var showStats = !!(m.stats && !(m.compare && m.compare.on));
    if (f.stats) { var stc = "zu-hud-stats" + (showStats ? "" : " zu-hud-live"); if (f.stats.className !== stc) f.stats.className = stc; }
    for (i = 0; i < 5; i++) {
      if (!f["stat-" + i]) break;
      var lab = m.statsLabels && m.statsLabels[i] ? m.statsLabels[i] : null, raw = null, sv = "";
      if (m.stats && lab) {
        raw = i === 0 ? m.stats.latest : i === 1 ? m.stats.hi : i === 2 ? m.stats.lo : i === 3 ? m.stats.reqs : m.stats.models;
        sv = i < 3 ? (zuHudIsNum(raw) ? raw.toFixed(1) : "—") : (zuHudIsNum(raw) ? zuHudTokText(raw, null) : "—");
      }
      zuHudHidden(f["stat-" + i], !showStats);
      zuHudText(f["statL-" + i], lab ? L(lab[0], lab[1]) : "");
      zuHudText(f["statV-" + i], sv);
      if (i === 3 && m.stats && lab) {   // V4.7 窄屏／低高度档把请求数与模型数并成一格：模型数的值与标签挂在请求数格上，由样式的 ::after 显示
        var lab4 = m.statsLabels && m.statsLabels[4] ? m.statsLabels[4] : null, raw4 = m.stats.models;
        var sv4 = lab4 && zuHudIsNum(raw4) ? zuHudTokText(raw4, null) : "—";
        zuHudAria(f["statV-3"], "data-zu-hud-v2", sv4); zuHudAria(f["statL-3"], "data-zu-hud-l2", lab4 ? L(lab4[0], lab4[1]) : "");
      }
      var svc = raw == null || sv === "—" ? "" : "zu-hud-c-" + zuHudToneOf(i);
      if (f["statV-" + i].className !== svc) f["statV-" + i].className = svc;
    }
    /* 右栏标题、返回、图种与最近档粒度；时间尺度 Tab 选中态（下钻时隐藏 Tab） */
    var drill = m.chart.mode === "drill";
    zuHudHidden(f.tabs, drill);
    zuHudHidden(f.back, !drill);
    for (i = 0; i < ZU_HUD_RANGES.length; i++) {
      var rg = ZU_HUD_RANGES[i];
      if (f["tab-" + rg]) zuHudSetPressed(f["tab-" + rg], m.range === rg);
    }
    zuHudText(f.ct, m.ct || "");
    zuHudSetPressed(f["kind-bars"], m.chart.kind === "bars");
    zuHudSetPressed(f["kind-trend"], m.chart.kind === "trend");
    zuHudSetPressed(f["kind-compare"], m.chart.kind === "compare");
    var granOn = m.range === "recent" && !drill && m.chart.mode !== "none";
    zuHudHidden(f.gran, !granOn);
    if (f["gran-turn"]) zuHudSetPressed(f["gran-turn"], m.chart.gran !== "request");
    if (f["gran-request"]) {
      zuHudSetPressed(f["gran-request"], m.chart.gran === "request");
      var gDis = !m.chart.granOk;
      if (f["gran-request"].disabled !== gDis) f["gran-request"].disabled = gDis;
      zuHudAria(f["gran-request"], "title", gDis ? L("逐次明细只对最近的轮完整，可点轮下钻", "Per-request detail is complete only for recent turns; click a turn to drill down") : L("每点一请求", "one point per request"));
    }
    zuHudText(f.avgLine, m.chart.avg && zuHudIsNum(m.chart.avg.tps) ? "— " + (m.filterKey ? L("模型均速 ", "model avg ") : m.chart.mode === "drill" ? L("本轮均速 ", "turn avg ") : L("窗口均速 ", "window avg ")) + m.chart.avg.tps.toFixed(1) + L(" t/s", " t/s") : "");
    zuHudText(f.rangeText, m.chart.rangeText || "");
    if (f.asOf) { zuHudHidden(f.asOf, !m.asOf); zuHudText(f.asOf, m.asOf || ""); zuHudAria(f.asOf, "title", m.asOfFull || ""); }   // V4.5 验收反馈：截至时间在右栏脚右下角
    zuHudHidden(f.bodySub, !m.bodySub); zuHudText(f.bodySub, m.bodySub || "");
    /* 左栏排行：标题、对比按钮、排序表头、搜索回填、榜单（签名闸重建、保留滚动位置）、最近使用与一次性提示 */
    var rk = m.rank, cmpOn = !!(m.compare && m.compare.on), cmpPend = !!(m.compare && m.compare.pending);
    zuHudText(f.rankTitle, rk ? (rk.single ? L("模型", "Model") : L("模型排行 · ", "Models · ") + rk.count) : L("模型排行", "Models"));
    if (f.cmpBtn) { zuHudText(f.cmpBtn, cmpOn ? m.compare.ids.length + "/3 ✓" : L("对比", "Compare")); zuHudSetPressed(f.cmpBtn, cmpOn || cmpPend); }
    if (f.sortSpeed) { zuHudText(f.sortSpeed, rk && rk.sort === "speed" ? L("均速 ↓", "avg ↓") : L("均速", "avg")); zuHudSetPressed(f.sortSpeed, !rk || rk.sort === "speed"); zuHudAria(f.sortSpeed, "aria-label", L("按均速排序", "Sort by average speed")); }
    if (f.sortShare) { zuHudText(f.sortShare, rk && rk.sort === "share" ? L("占比 ↓", "share ↓") : L("占比", "share")); zuHudSetPressed(f.sortShare, !!(rk && rk.sort === "share")); zuHudAria(f.sortShare, "aria-label", L("按请求占比排序", "Sort by request share")); }
    if (f.search) {
      if (hud) zuHudWireSearch(f.search, hud, root);
      if (!f.search.__zuHudIme && f.search.value !== m.query) f.search.value = m.query;   // 输入法合成中不回写，别打断组词（审查 12-18）
    }
    if (f.rankList) {
      var rsig = rk ? rk.rows.map(function (r) { return r.key + "," + r.tps + "," + r.share + "," + r.selected + "," + r.inCompare + "," + r.color + "," + r.isLast + "," + !!r.dup; }).join("|") + "#" + rk.sort + "#" + rk.loaded + "#" + !!rk.fail + "#" + rk.query + "#" + cmpOn + "#" + (m.chart.avg ? m.chart.avg.tps : "") : "none";
      var rset = rk ? rk.rows.map(function (r) { return r.key; }).join(",") + "#" + !!rk.loaded + "#" + !!rk.fail : "";   // 行集合签名：排序、比较不改它，搜索会过滤行（命中全部行时不变）
      if (f.rankList.__zuHudSig !== rsig) {
        var st0 = f.rankList.scrollTop;
        f.rankList.innerHTML = rk ? zuHudRankRowsHtml(m) : "";
        f.rankList.__zuHudSig = rsig;
        f.rankList.scrollTop = st0;
        if (hud) zuHudWireFocus(f.rankList, hud, ".zu-hud-rank-row");
      }
      var rrows = f.rankList.querySelectorAll(".zu-hud-rank-row"), rr;
      for (rr = 0; rr < rrows.length; rr++) {   // 瞬时聚焦只改类名（聚焦中的行不丢焦点、不滚动）
        var rcn = "zu-hud-btn zu-hud-rank-row" + (rrows[rr].getAttribute("data-zu-hud-last") === "1" ? " zu-hud-rk-last" : "") + (m.chart.focusModel && zuHudKeyOfEl(rrows[rr]) === m.chart.focusModel ? " zu-hud-lit" : "");
        if (rrows[rr].className !== rcn) rrows[rr].className = rcn;
      }
      zuHudFitNames(f.rankList, rsig, rset, !!(rk && rk.query), fitEnv);   // 放不下的模型名换「家族…后缀」（榜单签名、字体、可用宽度都没变就整段跳过；方案按行集合记住）
      zuHudAria(f.rankList, "aria-multiselectable", cmpOn ? "true" : "false");   // 比较模式＝可多选的列表
      if (hud && hud.locateAt) {   // 定位：只滚左栏榜单，把「最近使用」那一行滚到视野中部（页面与右栏都不动）
        hud.locateAt = 0;
        var lrow = f.rankList.querySelector('[data-zu-hud-last="1"]');
        if (lrow && lrow.getBoundingClientRect && f.rankList.getBoundingClientRect) {
          var lrr = lrow.getBoundingClientRect(), llr = f.rankList.getBoundingClientRect();
          if (lrr.height) f.rankList.scrollTop = Math.max(0, f.rankList.scrollTop + (lrr.top - llr.top) - Math.max(0, (f.rankList.clientHeight - lrr.height) / 2));
        }
      }
    }
    if (f.rankLast) {   // 两个常驻节点（说明文字＋定位按钮）分别按签名更新；定位按钮平时隐藏
      var note = m.compare && m.compare.note ? m.compare.note : "", lastRow = rk && rk.lastRank >= 0 ? rk.rows[rk.lastRank] : null;
      var lastHtml = "", locLabel = "";
      if (rk && rk.loaded && rk.count === 1 && rk.rows.length === 1) {
        lastHtml = zuHudEsc(L("样本 ", "samples ") + rk.rows[0].requests + L(" 次请求", " requests") + " · " + L("有效 ", "valid ") + rk.rows[0].eligible);
      } else if (note && ZU_HUD_RANK_NOTE_TEXT[note]) {
        lastHtml = '<span class="zu-hud-rank-note">' + zuHudEsc(L(ZU_HUD_RANK_NOTE_TEXT[note][0], ZU_HUD_RANK_NOTE_TEXT[note][1])) + "</span>";
      } else if (rk && rk.loaded && rk.lastKey) {
        var lr = lastRow || null, lastTxt = zuHudEsc(L("最近使用 ", "last used ") + (lr ? zuHudRankName(lr) : (rk.lastName || L("模型未知", "unknown model"))));
        lastHtml = (rk.lastColor ? '<i class="zu-hud-dot" style="background:' + zuHudEsc(rk.lastColor) + '" aria-hidden="true"></i>' : "") + lastTxt;
        if (!rk.single) locLabel = lr ? L("第 ", "# ") + (rk.lastRank + 1) + L(" 名 ↗", " ↗") : L("清除搜索并定位 ↗", "Clear search & locate ↗");
        if (!lr) zuHudAria(f.rankLast, "title", rk.lastName || "");
      }
      if (f.rankLast.__zuHudSig !== lastHtml) { f.rankLast.__zuHudSig = lastHtml; f.rankLast.innerHTML = lastHtml; }
      if (f.locate) { zuHudHidden(f.locate, !locLabel); zuHudText(f.locate, locLabel); }
    }
    if (f.chart) {
      var skel = m.chart.mode === "none" && m.chart.skeleton;
      var cc = "zu-hud-chart" + (m.chart.color ? " zu-hud-c-" + m.chart.color : "") + (m.chart.mode === "none" ? "" : " zu-hud-chart-trend") + (m.chart.kind === "bars" ? " zu-hud-chart-bars" : "") +
        (skel ? " zu-hud-chart-skeleton" : "");
      if (f.chart.className !== cc) f.chart.className = cc;
      if (skel) {
        f.chart.setAttribute("data-zu-hud-skel", L("读取中…", "loading"));
        if (!f.chart.__zuHudSkelBars) {   // 骨架竖条组：一排高低错落占位（复用同一组节点，幂等）
          var sb = document.createElement("i");
          sb.className = "zu-hud-skel-bars"; sb.setAttribute("aria-hidden", "true");
          var bh = [10, 18, 14, 26, 20, 30, 16, 12];
          for (var si = 0; si < bh.length; si++) {
            var sbi = document.createElement("i");
            sbi.style.height = bh[si] + "px"; sbi.style.animationDelay = (si * 0.12).toFixed(2) + "s";
            sb.appendChild(sbi);
          }
          f.chart.__zuHudSkelBars = sb;
        }
        if (f.chart.__zuHudSkelBars.parentNode !== f.chart) f.chart.appendChild(f.chart.__zuHudSkelBars);
      } else {
        if (f.chart.getAttribute("data-zu-hud-skel") !== null && typeof f.chart.removeAttribute === "function") f.chart.removeAttribute("data-zu-hud-skel");
        if (f.chart.__zuHudSkelBars && f.chart.__zuHudSkelBars.parentNode === f.chart) f.chart.removeChild(f.chart.__zuHudSkelBars);
      }
      /* V4.6 紧凑化：绘图区变矮后，固定 12% 的顶部留白（140px 高时约 17px）放不下最高点的数值标签（要点占位半径 8＋间距 4＋
       * 一字高＋2px 余量），标签会整排藏掉。按真实像素需要把顶部留白换算成百分比写回 chart.ypad（下限仍是 12%）；它进了图形签名，
       * 绘图区高度变了整张图按新留白重画——与纵轴界、点、命中、标签同一套坐标 */
      var ph = f.plot.clientHeight;
      if (ph > 0) {
        var basePx = typeof getComputedStyle === "function" ? parseFloat(getComputedStyle(f.plot).fontSize) || 12 : 12, labPx = basePx * 0.75;   // VM 沙箱没有 getComputedStyle：按 12px 基准
        var rows = m.chart.mode === "none" ? 1 : zuHudLabelRows(m.chart, f.plot.clientWidth, labPx);
        var needTop = 8 + 4 + labPx + 2 + (rows - 1) * (labPx + 3), yp = Math.max(ZU_HUD_YPAD, Math.ceil(needTop / ph * 1000) / 10);
        if (m.chart.ypad !== yp) m.chart.ypad = yp;
      }
      zuHudSpark(f.plot, m.chart);
      zuHudPlotSync(f.plot, m.chart, hud);
      if (m.chart.mode !== "none") {
        if (f.chart.getAttribute("tabindex") !== "0") f.chart.setAttribute("tabindex", "0");
        zuHudAria(f.chart, "role", "slider"); zuHudAria(f.chart, "aria-label", L("性能趋势", "Performance trend"));
        if (f.chart.getAttribute("aria-hidden") !== null && typeof f.chart.removeAttribute === "function") f.chart.removeAttribute("aria-hidden");
        zuHudAria(f.chart, "aria-valuemin", "1");
        zuHudAria(f.chart, "aria-valuemax", String(Math.max(1, m.chart.n))); zuHudAria(f.chart, "aria-valuenow", String(m.chart.selIdx + 1));
        zuHudAria(f.chart, "aria-valuetext", (m.time || "") + "，" + (m.hero === "—" ? "" : m.hero + " " + m.unit));
      } else {
        if (f.chart.getAttribute("tabindex") !== null && typeof f.chart.removeAttribute === "function") f.chart.removeAttribute("tabindex");
        if (f.chart.getAttribute("role") === "slider" && typeof f.chart.removeAttribute === "function") f.chart.removeAttribute("role");
        zuHudAria(f.chart, "aria-hidden", "true");
      }
    }
    var axOn = m.chart.mode !== "none" && m.chart.n > 0;   // 骨架（none+skeleton）刻度仍藏
    zuHudHidden(f.axMax, !axOn); zuHudHidden(f.axMin, !axOn);
    if (axOn) {
      var c = zuHudChartOf(m.chart);
      zuHudText(f.axMax, zuHudAxText(c.hi)); zuHudText(f.axMin, zuHudAxText(c.lo));
      /* D8 动态轴宽：按刻度文本实际宽自适应左轨（≥1000 t/s 的四位数不压绘图区）；Hover 期间签名不变不重算 */
      if (f.axMax && f.chart && typeof f.axMax.offsetWidth === "number" && f.plot) {
        var need = Math.max(f.axMax.offsetWidth, f.axMin ? f.axMin.offsetWidth : 0) + 8;
        var cur = parseFloat(f.chart.style.paddingLeft) || (m.chart.mode === "none" ? 22 : 34);
        if (Math.abs(need - cur) > 2 && f.axMax.offsetWidth > 0) {
          f.chart.style.paddingLeft = Math.ceil(need) + "px";
          if (f.plot && f.plot.__zuHudDls && typeof zuHudLabelsSync === "function") zuHudLabelsSync(f.plot, m.chart);   // 绘图区宽度变了：标签按新宽立刻重排（否则要等下一拍）
        }
      }
    }
    zuHudHidden(f.chart, m.chart.mode === "none" && !m.chart.skeleton);   // 骨架保留固定高度（§10.5）
    zuHudHidden(f.chartCap, !(m.chart.cap && m.chart.mode === "none" && !m.chart.skeleton)); zuHudText(f.chartCap, m.chart.cap);   // 骨架自带居中提示，不重复出一行
    if (m.chart.mode === "none" && typeof zuHudLensHide === "function") zuHudLensHide();
    zuHudText(f.bodyTitle, m.bodyTitle || "");
    if (f.tt) zuHudAria(f.tt, "title", ((m.bodyTitle || "") + " " + (m.bodySub || "")).trim());   // 窄屏单行省略时悬停给全文
    if (f.barRow) {
      var barHtml = "", bi;
      if (m.body && m.body.kind === "segment" && m.body.segments.length) {
        var bt = 0;
        for (bi = 0; bi < m.body.segments.length; bi++) bt += m.body.segments[bi].ms;
        for (bi = 0; bi < m.body.segments.length; bi++) barHtml += '<i class="zu-hud-c-' + m.body.segments[bi].color + '" style="flex:' + Math.max(2, Math.round(m.body.segments[bi].ms / bt * 1000)) + '"></i>';
      }
      if (f.barRow.__zuHudBarSig !== barHtml) { f.barRow.innerHTML = barHtml; f.barRow.__zuHudBarSig = barHtml; }
    }
    zuHudText(f.wall, m.body && m.body.kind === "segment" ? (m.body.wallText || "") : "");
    if (f.body) {
      var html = zuHudBodyHtml(m.body);
      if (root.__zuHudBodySig !== html) { f.body.innerHTML = html; root.__zuHudBodySig = html; }
    }
    if (f.plot && f.chart && !f.chart.hidden) f.plot.__zuHudRect = null;
    return true;
  }
  function zuHudActName(el) {
    try {
      var hit = el && el.closest ? el.closest("[data-zu-hud-act]") : null;
      return hit ? String(hit.getAttribute("data-zu-hud-act") || "") : "";
    } catch (e) { return ""; }
  }
  function zuHudInTip(container, el) {
    try { return !!(container && el && container.querySelector && container.querySelector(".zu-perf-hud") && container.contains(el)); } catch (e) { return false; }
  }
  function zuHudFocusables(root) {
    var out = [], els = root && root.querySelectorAll ? root.querySelectorAll("button.zu-hud-btn,input.zu-hud-search") : [], i;
    for (i = 0; i < els.length; i++) if (!els[i].hidden && !els[i].disabled) out.push(els[i]);
    return out;
  }
  /* 报错横幅：按会话 id 认领（横幅所在窗格的 data-session-id）；有界复询，不做全量持续观察。 */
  function zuHudBanner(hud, sid, now) {
    if (!hud) return null;
    if (!sid || sid === "draft") { hud.banner = null; return null; }
    var interval = (hud.banner || hud.errOn) ? ZU_HUD_BANNER_FAST_MS : ZU_HUD_BANNER_SLOW_MS;
    if (hud.bannerSid === sid && now - hud.bannerAt < interval) return hud.banner || null;
    hud.bannerAt = now; hud.bannerSid = sid;
    var found = null;
    try {
      var list = document.querySelectorAll('[data-testid="chat-error-banner"]'), i;
      for (i = 0; i < list.length; i++) {
        var pane = list[i].closest ? list[i].closest("[data-session-id]") : null;
        if (!pane || pane.getAttribute("data-session-id") !== sid) continue;
        var code = String(list[i].getAttribute("data-error-code") || "");
        found = { code: code, cls: zuHudErrorClass(code) };
        break;
      }
    } catch (e) { found = null; }
    hud.banner = found;
    return found;
  }
  /* 请求级明细：经主进程性能域一次性查询。缓存期内不发请求；过期后后台刷新——刷新期间继续显示上一次的数据
   * （不闪回降级态）；失败退避 30 秒不频繁重试；会话已切换或有更新请求在途的回包丢弃。 */
  function zuHudEnrichView(hud) {
    return { state: hud.enrich, reason: hud.enrichReason, data: hud.enrich === "ready" ? hud.enrichData : null,
      at: hud.enrichAt || 0, asOfMs: hud.enrichAsOfMs || 0 };
  }
  function zuHudEnrich(hud, sid, now, remote) {
    if (!hud) return { state: "none", reason: "", data: null };
    if (hud.enrichSid !== (sid || "")) {
      hud.enrichSid = sid || ""; hud.enrich = "none"; hud.enrichReason = ""; hud.enrichAt = 0; hud.enrichReqAt = 0;
      hud.enrichNextAt = 0; hud.enrichPending = false; hud.enrichData = null;
    }
    if (!sid || sid === "draft") { hud.enrich = "unsupported"; hud.enrichReason = "no_session"; return zuHudEnrichView(hud); }
    if (remote) { hud.enrich = "unavailable"; hud.enrichReason = "remote_scope"; return zuHudEnrichView(hud); }
    if (hud.enrichPending) {
      if (now - hud.enrichReqAt < ZU_HUD_ENRICH_TIMEOUT_MS) return zuHudEnrichView(hud);
      hud.enrichPending = false;
      hud.enrichNextAt = now + ZU_HUD_ENRICH_TTL_MS * 3;
      if (hud.enrich !== "ready") { hud.enrich = "error"; hud.enrichReason = "timeout"; }
      return zuHudEnrichView(hud);
    }
    if (now < hud.enrichNextAt) return zuHudEnrichView(hud);
    /* G17 兼容降级非粘住：bad_output 触发的 snapshot 回退只持续 5 分钟——它可能是瞬时
     * 坏包而非「不认识 recent」；到期自动再试 recent（仍是能力缺失就再降级，自愈探测）。
     * 真能力信号（unsupported/unknown_action/unknown op 文案）不带冷却，保持整会话粘住。 */
    if (hud.recentUnsupported && hud.recentUnsupportedUntil && now >= hud.recentUnsupportedUntil) {
      hud.recentUnsupported = false; hud.recentUnsupportedUntil = 0;
    }
    var seq = (hud.enrichSeq = (hud.enrichSeq || 0) + 1);
    hud.enrichPending = true; hud.enrichReqAt = now;
    if (hud.enrich !== "ready") hud.enrich = "loading";
    /* F07：默认走 perf recent（轻量投影，冷打开不再拉全库基线/时间桶）；旧域/旧内核
     * 不认识 recent（unsupported/unknown op）时回退 perf-snapshot 并记住，不再反复试。 */
    var reqAction = hud.recentUnsupported ? "perf-snapshot" : "perf-recent";
    try {
      pluginRequest(reqAction, { sessionId: sid, tzOffsetMin: -new Date().getTimezoneOffset() }, function (reply) {
        if (seq !== hud.enrichSeq || hud.enrichSid !== sid) return;
        var perf = reply && reply.perf;
        /* §10.6：收到回包那一刻才是「收到时间」——用请求发起的 now 会让长查询刚回来就过期 */
        var at = Date.now();
        /* 旧域（枚举不认 recent）→ unsupported/unknown_action；旧内核（unknown op 退出 2）
         * 经域折成 bad_output——首试 recent 拿到 bad_output 也按「不认识 recent」回退。
         * 若真是内核对新旧动作都坏，snapshot 同样失败，终态仍是 error，不 worse。
         * G17：bad_output 与真能力信号分流——前者带 5 分钟冷却（见上方到期重试），
         * 后者整会话粘住（能力事实不随拍变化）。 */
        if (!hud.recentUnsupported &&
            ((reply && reply.ok === false && (reply.status === "unsupported" || reply.reason === "unknown_action")) ||
             (perf && perf.ok === false && perf.error && /unknown op/.test(String(perf.error.message || ""))))) {
          hud.recentUnsupported = true;   // 旧域/旧内核：本次会话内直接用完整 snapshot，不再撞 recent
          hud.recentUnsupportedUntil = 0;
          hud.enrichPending = false;
          hud.enrichNextAt = 0;           // 下一拍立即用 snapshot 重发
          return;
        }
        if (!hud.recentUnsupported && reply && reply.ok === false && reply.reason === "bad_output") {
          hud.recentUnsupported = true;          // 先降级保数据面
          hud.recentUnsupportedUntil = now + 300000;   // 5 分钟后自动重试 recent（非永久停留旧 snapshot）
          hud.enrichPending = false;
          hud.enrichNextAt = 0;           // 下一拍立即用 snapshot 重发
          return;
        }
        hud.enrichPending = false;
        if (reply && reply.ok === true && perf && perf.v === 1 && perf.ok === true && perf.data && perf.data.session_id === sid) {
          hud.enrichAt = at;   /* F09：enrichAt＝最近一次「有效数据」的到达时刻；失败不顶掉它，note 才不把失败时刻说成数据时刻 */
          hud.enrich = "ready"; hud.enrichData = perf.data; hud.enrichAsOfMs = perf.as_of_ms || 0; hud.enrichReason = ""; hud.enrichNextAt = at + ZU_HUD_ENRICH_TTL_MS;
        } else {
          /* WP03 SWR（R08）：已有合法快照时刷新失败不清空——保留图表与底部耗时，退避重试 */
          hud.enrichNextAt = at + ZU_HUD_ENRICH_TTL_MS * 3;
          var hadSnapshot = hud.enrich === "ready" && hud.enrichData != null;
          if (hadSnapshot) {
            hud.enrichReason = "refresh_failed";   // 数据保留、状态保持 ready；轻量陈旧由 reason 承载
          } else if (reply && reply.ok === false && reply.status === "unavailable") {
            hud.enrich = "unavailable"; hud.enrichReason = String(reply.reason || "restart_required");
          } else if (reply && reply.ok === true && perf && perf.v === 1 && perf.ok === false) {
            hud.enrich = "unsupported"; hud.enrichReason = String(perf.error && perf.error.code || "unsupported");
          } else if (reply && typeof reply.error === "string") {
            hud.enrich = "unavailable"; hud.enrichReason = /unknown action/.test(reply.error) ? "unknown_action" : "error";
          } else {
            hud.enrich = "error"; hud.enrichReason = "bad_reply";
          }
        }
      });
    } catch (e) {
      hud.enrichPending = false; hud.enrich = "error"; hud.enrichReason = "request_failed";
      hud.enrichAt = now; hud.enrichNextAt = now + ZU_HUD_ENRICH_TTL_MS * 3;
    }
    return zuHudEnrichView(hud);
  }
  /* 每拍装配：把实例侧给的真实视图补成核心投影的完整输入（横幅、明细、状态计时、请求选择、
   * 时间尺度与下钻）。实例侧只管传「它知道的」，这里不做任何新的观测。 */
  /* 发起（或复用）当前档的汇总请求：30 秒内已有结果、或在途、或 5 秒内刚问过 → 什么都不做；否则发一条
   * perf-overview，并把条目本体挂到 input.overview。周期装配（zuHudPrepare）与切 Tab（zuHudAct）共用——
   * 2026-12-12 之前只有周期装配调它，点击切档后要等下一拍才发请求。 */
  function zuHudOverviewEnsure(hud, input, now) {
      var ov = zuHudOverviewEntry(hud, input.range);
      var ovFresh = ov && ov.state === "ready" && now - (ov.at || 0) < 30000;
      /* 回包真的丢了（回调被 32 条上限挤掉／窗口走了）不能永久卡住：超过域看门狗还没回就当未挂起 */
      if (ov.pending && now - (ov.reqAt || 0) > ZU_HUD_OV_TIMEOUT_MS) ov.pending = false;
      if (!ovFresh && !ov.pending && now - (ov.reqAt || 0) > 5000) {
        var ovSpec = input.range === "today" ? { granularity: "hour", days: 1 } : { granularity: "day", days: input.range === "7d" ? 7 : 30 };
        var ovScope = input.range === "today" ? { kind: "project", session_id: input.sid } : { kind: "all" };
        /* 代次与范围都按请求发出那一刻记：切 Tab 会推进全局序号、而 zuHudResync 会就地改
         * hud.input.range（同一对象），回包里再读 input.range 会落到别档——那一档的 pending
         * 再没人清，切回来就永远停在读取中。 */
        var ovSeq = (ov.seq = (ov.seq | 0) + 1);
        var ovRange = input.range;
        var ovEntry = ov;                       /* 本档条目本体：会话换代清空 overviews 后必然失配 */
        var ovGen = hud.gen | 0;
        var ovGran = ovSpec.granularity;
        var ovQid = "hud-" + ovRange;           /* G07：回包必须携带本次请求的 query_id（信封回显） */
        ov.pending = true; ov.reqAt = now;
        if (ov.state !== "ready") ov.state = "loading";
        try {
          pluginRequest("perf-overview", { query: { schema_version: 1, scope: ovScope, granularity: ovSpec.granularity, days: ovSpec.days, tz_offset_min: -new Date().getTimezoneOffset(), query_id: ovQid } }, function (reply) {
            /* 三重身份验证（F03）：会话/数据源代次 → 本档条目本体 → 本档请求代次 */
            if ((hud.gen | 0) !== ovGen) return;
            var cur = hud.overviews[ovRange];
            if (!cur || cur !== ovEntry || cur.seq !== ovSeq) return;   // 本档已换对象／已有更新的请求：迟到回包丢弃
            var perf = reply && reply.perf;
            /* 回包身份核验（G07 补强）：op、粒度、query_id 都必须是本次请求的——
             * 信封回显 query_id，跨档/跨粒度的回包（含域缓存串键）在这里拦下 */
            if (reply && reply.ok === true && perf && perf.op === "overview" && perf.ok === true &&
                perf.data && Array.isArray(perf.data.buckets) && perf.data.bucket === ovGran &&
                perf.query_id === ovQid) {
              cur.state = "ready"; cur.data = perf.data;
              cur.coverage = perf.coverage || null; cur.asOfMs = perf.as_of_ms || null;
            } else { cur.state = "error"; cur.reason = reply && (reply.reason || (perf && perf.error && perf.error.code)) || "error"; }
            cur.pending = false; cur.at = Date.now();
            if (hud.root) zuHudResync(hud, hud.root);   // 回包即刷（§10.4 不等统计心跳）
          });
        } catch (e) { ov.pending = false; ov.state = "error"; }
      }
      input.overview = ov;   // 引用本体：回包更新后同一对象可见
  }
  function zuHudPrepare(hud, input) {
    if (!hud) return input;
    var st = input.stats || null, sess = input.sess || {}, now = input.now, sv = input.speedView || null;
    input.banner = zuHudBanner(hud, input.sid, now);
    input.runningSubagents = st && Array.isArray(st.runningSubagents) ? st.runningSubagents.length : 0;
    input.hasReasoning = !!(st && Array.isArray(st.kinds) && st.kinds.indexOf("reasoning") >= 0);
    input.enrich = input.enrichWant ? zuHudEnrich(hud, input.sid, now, input.remote) : (hud.enrich === "ready" ? zuHudEnrichView(hud) : { state: "none", reason: "", data: null, asOfMs: 0 });
    /* 选择（V4.1/V4.4）：换会话清全部；范围变化清锁定与下钻；下钻的轮滑出窗口（快照里
     * 找不到）就退出下钻；锁定的对象滑出窗口释放并提示一次。明细没到位时窗口未知，不判淘汰。 */
    if (hud.selSid !== (input.sid || "")) {
      hud.selSid = input.sid || "";
      hud.gen = (hud.gen | 0) + 1;   /* F03：会话（＝数据源）换代——在途 overview 回包按代次丢弃 */
      zuHudResetSel(hud); hud.drillId = ""; hud.range = "recent"; hud.evictedAt = 0;
      /* V4.5：筛选、比较集合、搜索、图种与粒度都跟着会话走（换会话不带着上一个会话的筛选） */
      hud.filterKey = ""; hud.compareOn = false; hud.compareIds = []; hud.query = ""; hud.chartKind = ""; hud.gran = "turn"; hud.rankOpen = false; hud.rankNote = "";
      hud.overviews = {};   // 跨作用域隔离：换会话清全部 overview 缓存
      hud.drills = {};      // G04：下钻全量列表同样按会话隔离
    }
    input.range = hud.range; input.drillId = hud.drillId;
    /* WP04 自适应作用域：今天＝当前项目（project 由 session 解析）、7天/30天＝全部项目；
     * 最近＝recent/snapshot。overview 走域缓存（TTL 5s）/单飞；客户端 30s 内复用缓存。
     * 查询身份（F03）：会话/数据源换代推进 hud.gen，请求发出那一刻把「代次＋本档条目本体
     * ＋本档代次」都按值捕获——回包必须三项全对才落账，跨会话迟到回包永远进不来。 */
    if (input.range !== "recent" && input.enrichWant) zuHudOverviewEnsure(hud, input, now);
    else input.overview = null;
    if ((hud.lockId || hud.selId || hud.drillId) && input.enrich.state === "ready") {
      var pool = zuHudPool(input.enrich), turns = zuHudTurnList(input.enrich);
      if (hud.drillId) {
        var still = false, i, dTurn = null;
        for (i = 0; i < turns.length; i++) if (turns[i].id === hud.drillId) still = true;
        if (!still) { hud.drillId = ""; hud.selId = ""; hud.lockId = ""; hud.selLock = false; }
        else for (i = 0; i < turns.length; i++) if (turns[i].id === hud.drillId) dTurn = turns[i];
        /* G04 完整下钻：预览只是确定性摘要——被采样的轮按需读全量逐次请求
         * （perf-requests turn 作用域、游标分页、代次＋序号双竞态防护）。
         * G06 契约补全：回包可能被渲染端 32 条回调表挤掉或随窗丢失——在途超过
         * 看门狗时限就放行重试（与 overview 档同一时限），分页不悬挂。 */
        if (dTurn && (dTurn.previewTruncated || (dTurn.reqs | 0) + (dTurn.subReqs | 0) > dTurn.preview.length)) {
          var dEntry = hud.drills && hud.drills[String(dTurn.id)];
          if (dEntry && dEntry.pending && now - (dEntry.reqAt || 0) > ZU_HUD_OV_TIMEOUT_MS) dEntry.pending = false;
          input.drillFull = zuHudDrillEnsure(hud, input.sid, dTurn, now);
        }
      }
      var keep = hud.lockId || hud.selId;
      if (keep) {
        var found = false;
        for (i = 0; i < turns.length && !found; i++) {
          if (turns[i].id === keep) { found = true; break; }
          for (var j = 0; j < turns[i].preview.length; j++) if (String(turns[i].preview[j].id) === keep) { found = true; break; }
        }
        /* 预览瘦身（2026-12-14：只有最新 5 轮带 preview）后，旧轮的请求只在下钻全量列表里——
         * drillId 仍指向池内轮时，再到已读的全量列表找，否则锁定/悬停下一拍被清（审查 MAJOR-N1） */
        if (!found && hud.drillId && hud.drills && hud.drills[String(hud.drillId)]) {
          var dItems = hud.drills[String(hud.drillId)].items || [];
          for (var d3 = 0; d3 < dItems.length && !found; d3++) if (String(dItems[d3].id) === String(keep)) found = true;
        }
        if (!found) { hud.evicted = !!hud.lockId; if (hud.lockId) hud.evictedAt = now; hud.lockId = ""; hud.selLock = false; hud.selId = ""; }
      }
    }
    input.evictedAt = hud.evictedAt || 0;
    /* V4.5：筛选与比较集合只保留仍在本范围里的（切档、回包换代后）；数据已到位才核对，旧信封没有 model_stats 就不核对 */
    var rgData = input.range === "recent" ? (input.enrich.state === "ready" && input.enrich.data ? input.enrich.data : null)
      : (input.overview && input.overview.state === "ready" && input.overview.data ? input.overview.data : null);
    if (rgData && Array.isArray(rgData.model_stats)) {
      var inRange = function (k) {
        for (var hi2 = 0; hi2 < rgData.model_stats.length; hi2++) {
          var e2 = rgData.model_stats[hi2];
          if (e2 && zuHudKeyOf(e2.provider_id, e2.model_id) === k) return true;
        }
        return false;
      };
      if (hud.filterKey && !inRange(hud.filterKey)) { hud.filterKey = ""; zuHudNote(hud, "lost"); }
      if ((hud.compareIds || []).length) {
        var kept = hud.compareIds.filter(inRange);
        if (kept.length !== hud.compareIds.length) { hud.compareIds = kept; zuHudNote(hud, "dropped"); }
      }
    }
    zuHudInputState(hud, input);
    input.selId = hud.selId; input.selLock = !!hud.selLock; input.lockId = hud.lockId; input.hoverIdx = hud.hoverIdx; input.evicted = hud.evicted;
    input.focusModel = hud.focusModel || "";
    hud.evicted = false; hud.input = input;
    var frameTps = sess.last ? zuHudPos(sess.last.tps) : 0;
    var ed = input.enrich.state === "ready" && input.enrich.data ? input.enrich.data : null;
    input.hasData = zuHudPos(sess.avg_tps) > 0 || frameTps > 0 || !!(ed && (ed.latest_request || ed.turn ||
      (ed.requests && ed.requests.n > 0) ||
      (ed.session && ((ed.session.requests | 0) > 0 || (ed.session.turns | 0) > 0))));
    var key = input.turnKey || "";
    if (key !== hud.turnKey) { hud.turnKey = key; hud.state = ""; }
    zuHudErrorTrack(hud, input.banner, key);
    var stateKey = zuHudDecide(input);
    /* 轮刚跑完回到「最近完成」：让请求级明细立刻过期，新完成的轮下一次装配就进趋势（刷新期间照常显示旧数据） */
    if (stateKey === "idle" && hud.state && hud.state !== "idle" && hud.enrich === "ready" && !hud.enrichPending) {
      hud.enrichNextAt = 0;
      /* G08 两级缓存协同失效：轮完成＝底库有新落库——聚合档的渲染端 30s 新鲜度一并归零，
       * 活动档下一拍就重拉（域缓存 TTL 5s 兜住其余层级；不在途的档才归零，不轰炸）。 */
      for (var ovK in hud.overviews) {
        var ovE = hud.overviews[ovK];
        if (ovE && !ovE.pending) ovE.at = 0;
      }
    }
    if (stateKey !== hud.state) { hud.state = stateKey; hud.since = stateKey === "idle" ? 0 : now; }
    input.since = hud.since; input.errCount = hud.errCount; input.errCls = hud.errCls; input.errCode = hud.errCode;
    return input;
  }
