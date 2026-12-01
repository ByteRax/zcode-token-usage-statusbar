# 统计卡视觉层级

适用：本轮、会话累计、今日合计、项目累计四类统计卡（`src/overlay/07-instance-render-and-tips.js` 里 `html(d)` 内联的三卡、`buildProjectTipHTML` 的项目卡，以及 `statCompactStyle` / `statGroupCore` 两段卡内联样式）。工具调用卡共用 `statCompactStyle` 骨架但**不在本规格范围**：`statGroupCore` 只注入四卡变体，tools 变体的样式串逐字节不变。宽度体系、四档模式、定位、保活与交互沿用 [stat-tooltip-responsive.md](stat-tooltip-responsive.md)（本规格自 v533 起替换它的 §4「字号标尺」与 §7「视觉零重构」两条，其余不变项继续生效）；大字号/长文本防护契约见 [stat-tooltip-large-text.md](stat-tooltip-large-text.md)，不放宽任何一条。设计参考：Issue #574 两轮 Review 与深浅色校正参考图（R-L1/R-D1 四卡五状态、R-L2/R-D2 四档与费用状态）；参考图只定层级关系，不锁定像素与数值。

## 1. 范围与不变量

- **只改视觉**：字段集合、取值与统计口径、门控（费用开关、耗时字段缺失、models 缺失、`stats_error`）、排序（Token 降序）、Tab / 展开 / 费用问号 / hover 与 click 模式、完整值 `title`、`\x01` 带样式 tip 协议、四档模式判定与断点全部不变。
- **行容器只追加语义组类**，不新增包装元素、不改既有类名（`zu-krow-total`、`--mid` / `--duo` / `--trio`、`zu-turn-l1/l2`、`zu-c-*`、`data-l`、`zu-md-sub`、`data-zu-pj-*` 原样保留）。
- **不新增监听器、定时器、Observer**；构建器保持纯字符串拼接，不做 DOM 量测（`html(d)` 每次渲染都急切重建四卡整串）。
- **静态棘轮**（[ui-design-system.md](ui-design-system.md) §7）：颜色字面量只允许出现在 `var(--x, 回退)` 的回退位；字号一律 `calc(var(--ui-font-size,14px) ± Npx)`；不扩 baseline、不加 exceptions、不新增注册表颜色 Token（注册表颜色项的宿主变量必须是 `--color-*`，缓存命中率色在宿主没有对应变量）。

## 2. 语义分组

| 行容器（四卡同型） | 组类 | 视觉 |
|---|---|---|
| 行一：总用量 / 输入 / 输出 | `zu-krow-total`（既有） | **核心区**：轻背景 + 圆角 + 内距 |
| 行二：请求次数 …（规模） | `zu-krow-scale`（新增） | **次级**：无底色，上方细水平线 + 留白 |
| 行三：平均耗时 …（耗时） | `zu-krow-timing`（新增） | **次级**：同行二；整行按既有门控收起时不留空盒 |
| 行四：平均输出速度 / 预估费用（全部项目模式含项目数量格） | `zu-krow-efficiency`（新增） | **效率区**：轻背景同核心区 |

- 分组底色沿用既有字面量：深色 `rgba(255,255,255,.06)`、浅色 `rgba(0,0,0,.045)`，成对出现；浅色规则沿用 07 既有双形态写法（`.zusage-tip-root.zu-light:has(.zu-stat-tip--<变体>)` 与 `.zu-stat-tip--<变体>.zu-light`），打开中切换主题时两种挂载形态都成立。
- 次级行的分隔线走语义边框 `var(--zu-ui-c-border,var(--color-border,…))`，不新增颜色字面量，不加彩色顶边、渐变、玻璃拟态或 Emoji。
- 费用关闭、耗时字段缺失时的单格 / 双格 / 三格重排（`--duo` only-child、`--trio`、今日卡 only-child）规则不变；分组背景随实际渲染的格数占满，不出现半空盒或空列。

## 3. 字号阶梯

以 `--ui-font-size`（缺省 14px）为基准联动，长值分桶沿用 `turnVBkt` 阈值（>10 字 → `zu-turn-l1`，>14 字 → `zu-turn-l2`），**组内恒 普通 ≥ 长1 ≥ 长2**；`.zu-stat-v` 的 nowrap + ellipsis + 完整值 `title` 三层承接不变。

| 元素 | 普通 | 长1 | 长2 |
|---|---|---|---|
| 总量（核心区首格） | +9px | +5px | +3px |
| 输入 / 输出（核心区第 2、3 格） | +5px | +3px | +1px |
| 次级行数值（规模 / 耗时） | +2px | 0 | −2px |
| 效率区数值（速度 / 费用） | +6px | +3px | +1px |
| KPI 标签 | −2px | — | — |
| 副行（缓存命中率 / 含思考）、页脚时间范围、表内副行 | −3px | — | — |
| 明细表表头 | −2px | — | — |

- 卡标题字号不在本规格内，保持现状。
- KPI 标签四卡同型：今日卡「输入」标签补 `.zu-kpi-label` 外壳，与其它三卡一致（此前是裸文本，标签 nowrap 规则不覆盖它）；只包标签文字，不改标签顺序与图标。
- 速度数值仍按 `TPS_BANDS` 十档取色；模型表「均速」保持普通数值色，不着档位色。
- 禁止用整体缩小字号解决溢出；窄屏档位切换只改布局不改阶梯。

## 4. 缓存命中率文字

- 深色主题：沿用 `#4ade80`（在深色 tooltip 底上实测 6.7–8.1:1）。
- 浅色主题：命中文字改为**向主文字色加深的成功色**，只消费已登记 Token：
  `color-mix(in srgb, var(--zu-ui-c-success,var(--color-success,#4ade80)) <X>%, var(--zu-ui-c-text,var(--color-foreground,#f8f8f8)))`，`X` 实测定值 **49%**。两个回退字面量描述的是「宿主变量缺席」这一环境——此时 tooltip 底恒走深色回退（浅色形态没有自己的底色回退），所以成功色回退取深色规则原值 `#4ade80`、主文字回退取深色主题主文字 `#f8f8f8`，派生出的亮绿落在深底上仍达标。无头 Chrome 实测：宿主变量在时浅色 7.60:1、深色 6.76:1；缺席时浅色形态 13.10:1、深色 8.81:1。以后宿主成功色变化时须重测。
- 验收口径：用真实 Chromium 的 computed `color` 与**合成背景**（分组底色叠在 tooltip 底色上，含 opacity）按 WCAG 2.x 计算；「宿主变量存在（Zai Light：tooltip #f0f0f0 / success #1e8a3e）」与「宿主变量缺席（回退字面量）」两种环境都必须 ≥ 4.5:1；两条命中路径（`statKpi` 标签行的 `.hit`、今日卡 `.zu-stat-dsub .hit`）都覆盖。字重保持 600。
- `#15803d` 实测 4.40 / 3.98 不达标，不采用。

## 5. 明细表（模型表 `statModelsTable`、项目卡模型表 `pjRowsHTML`、项目明细表 `pjProjRowsHTML`）

- **列结构不变**：列序、列类、`data-l`、首列副行 HTML（narrow / tiny 承载速度与费用）、费用列随 `state.cost` 门控，全部原样；费用关闭不留空列、narrow / tiny 副行不带费用。
- **层级**：表头 −2px、字重 500、颜色沿用 tooltip 标签文字色；正文沿用基础字号；数字列（Token、请求、均速、费用）表头与正文一并右对齐并 `font-variant-numeric:tabular-nums`，名称列左对齐。
- **行**：正文行 `height:auto`（替代基础 32px 帽）配 2–4px 纵向内距；`tr:hover` 用语义悬停底 `var(--zu-ui-c-surface-hover,var(--color-hover,…))` 轻提亮。两条规则都限定四卡作用域，不波及 tools 卡的定宽四列表与 sticky 表头。
- **名称列预算**：full 模式下首列上限改为表宽的百分比（普通模型表约 32%，项目卡两表约 35%）；compact 维持 100px / 150px 帽；narrow 170px；tiny 解除——既有四档规则一个字节不动，full 规则按「特异性 + 文档序」压过变体帽。名称截断链（首列帽 + ellipsis + `fitModelNames` 缩字 ≥ 10px + `title` 全名）不变，任何档位无横向溢出。

## 6. 高度与滚动

- 常见「单模型、费用开、无思考副行」的常规场景，四卡自然高度相对 v530 的增量目标 ≤ 24px（14px 基准实测，非估算）；原本无需内滚的场景不得变成必滚。
- 模型明细双层结构（标题行固定、表体内滚、时间行钉底）、项目卡 `.tbody` 视口帽与 grow-up、根 `max-height` 钳制全部保持；出现滚动时滚动条可见，首末行与页脚可达。

## 7. 验收

- **自动化**（`tests/overlay-stat-visual-hierarchy.test.cjs` 与既有四卡测试）：四卡行容器带三个新组类、tools 变体样式串不含 `statGroupCore`；`statResponsiveCore()` 输出不变；阶梯解析后每组 普通 ≥ 长1 ≥ 长2；浅色命中规则为 Token 包装的 `color-mix` 且作用域含四卡与 `.zu-light` 双形态；表头 / 行 / 名称列规则均带四卡或变体前缀；`check_ui_consistency.py --check` 零新增指纹。
- **真实 Chromium 几何**：四卡（项目卡含双 Tab）× 深 / 浅 × 14 / 17 / 20px × 代表视口宽（320–1280，含 404 / 484 与理想宽 +12 边界两侧）× 费用开 / 关；记录 computed style、rect、scrollWidth / Height 与截图，对照同一方法的 v530 基线。对比度按 §4 口径实算。
- **非目标 UI**：tools 卡、速度卡、额度 chip 等用同一方法前后截图严格比对，零差异。
- **实机**：Electron 深浅主题、17 / 20px、高 DPI 与 Windows 属真机验收项，未执行时如实标注 NOT_VERIFIED。
