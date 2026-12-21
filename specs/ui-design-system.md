# UI 设计系统（ZCodeBox Design System 1.0）

状态：Phase 1 起逐步落地；本文件是**已实现**契约的事实源，未实现部分在「分期与迁移状态」里明示，不提前写成现状。
适用范围：桌面浮层（`src/overlay/*.js` → `overlay.js`）、原生扩展两页（`extension-view-*.js`）、WorkBuddy（`wb-overlay.cjs`）、移动远控复用 UI（`src/mobile/`）与宿主集成节点（chip、原生按钮增强、资源顶栏、项目菜单项）。
与既有规格的关系：本文件只定义**公共语义层与公共原语**；各组件的尺寸、断点、迟滞、状态机、颜色阈值仍以各自规格为准（`stat-tooltip-responsive.md`、`speed-chip-stable-slot.md`、`quota-chip-responsive.md`、`speed-tooltip-v3.md`、`resource-performance-center.md`、`mobile-unified-overlay.md` 等）。冲突时以组件规格为准并在此登记为已知例外。

## 目标与不变量

目标：把分散在各分片的颜色、字号、圆角、阴影、图标、层级字面量收敛为**同一套语义名**，让桌面、扩展页、WorkBuddy、移动端在相同语义下呈现一致观感，并用静态棘轮阻止新增散落字面量。

不变量（任何一期都不得破坏）：

- **统一的是语义，不是像素**。不强求所有组件同高同宽同边框；统计卡 540/600/600/760、工具 450、子代理 680、速度格 6.6em（v746 起默认条非窄档 7.6em）、额度 L0–L3I、Git 展开测量、资源顶栏折叠等既有尺寸与算法逐项保留。
- **三套颜色语义互相独立**：状态阈值色、速率十档色（`TPS_BANDS`）、模型/项目稳定分类色不并入语义 Token，不改阈值与类名。
- **宿主优先**：桌面端 Token 一律映射宿主 `--color-*` / `--text-ui-*` / `--font-*` / `--radius-*` / `--shadow-*`；宿主没有的（间距、focus ring、muted）才由本系统定义。不发明宿主不存在的变量名。
- **无全局污染**：Token 只定义在插件自有根节点上，不写 `:root` / `body` / 宿主类；每个 document、每个注入代际只有一份 Token 样式表，旧代清理时只删自己拥有的节点。
- **Token 只是宿主变量的透传层，取值不变**：桌面颜色 Token 声明为 `var(宿主变量)`、不带自己的回退；消费处写成 `var(--zu-ui-c-<T>,var(--color-<host>,原回退))`。宿主变量可达时取宿主值；读不到时（移动远控页、Token 样式表尚未注入的根）Token 在计算值阶段无效，回落到该处原有的回退——任何一端渲染的都是迁移前的值。注册表里的 `fallback` 是跨端适配与文档的参考值，桌面样式表不下发它：v516 实测，无宿主变量的文档里 1040 处包装的内层回退与注册表回退值无一相同，带注册表回退会把它们全部盖掉（强调色由蓝变白、`inherit` 变固定色、透明输入框变深色填充）。
- **零新增运行时依赖**，不新增常驻定时器 / scroll / resize / ResizeObserver；热路径不做额外工作。
- 数字格式、统计口径、协议、配置键、默认值一律不变。

## 1. 宿主事实（ZCode 4.0.0，2026-11-30 实测）

- 主题：渲染端切 `html` 的类，深色 `dark` + `theme-zai-dark`，浅色 `theme-zai-light`（`packages/ui/src/useTheme.ts` 的 `applyTheme`）。
- 运行时自定义属性 487 个：`--color-*` 345、`--text-*` 26、`--radius-*` 7、`--shadow-*` 5、`--font-*` 6、`--font-weight-*` 4、`--ui-font-size` 1；**没有 spacing 变量，没有 `--color-ring`，没有 `--color-muted`**。
- `--ui-font-size` 由宿主设置页写在 `html` 内联样式，范围 12–20px，默认 14px；`--text-ui-*` 全部随之联动（2xs −5、xs −4、sm −2、caption −1、base 0、lg +2、xl +4）。
- 原生控件：按钮族高 28px、字号 14px、圆角 8px（`--radius-lg`）、1px 透明边框、无阴影；composer 输入 14/20。
- 宿主层级：`z-10`、`z-20`（composer 外壳）、`9999`（toast）、`2147483647`（验证码容器）；100–9998 之间为空。
- 各端主题来源不同：桌面浮层与宿主同文档，变量可达；扩展两页在沙箱里读不到宿主变量（`window.zcode.hostContext.theme` + `html[data-theme]` 分支 + 硬编码回退）；WorkBuddy 无主题检测、写死深色；移动远控页无宿主变量、无深浅切换。
- 引用宿主未定义的变量等于写死回退值：深色主题下看不出来，浅色主题下不会翻转。浮层曾引用而宿主没有定义的变量名与存量见 §11.3。

宿主升级后以上事实须重新核验（见「维护」）。

## 2. 语义 Token

### 2.1 命名

统一前缀 `--zu-ui-`，避开既有实例级几何变量（`--zu-pill-*`、`--zu-hm-*`、`--zu-sv-left-width`、`--zu-settings-height`、`--zu-rc-*`、`--zu3-cols`）。

| 族 | 前缀 | 取值来源 |
|---|---|---|
| 颜色 | `--zu-ui-c-*` | `var(--color-*, 深色回退值)` |
| 字号 | `--zu-ui-fs-*` | `var(--text-ui-*, calc(var(--ui-font-size,14px) ± Npx))` |
| 字族 / 字重 / 行高 | 不设中间 Token | 直接引用宿主 `--font-sans` / `--font-mono` / `--font-weight-*`（宿主变量名已是语义名，中间层只增加一层间接） |
| 间距 | `--zu-ui-sp-*` | 宿主无对应变量，本系统定义的 px 常量 |
| 圆角 | `--zu-ui-r-*` | `var(--radius-*, 回退值)` |
| 阴影 | `--zu-ui-sh-*` | 插件既有浮层阴影值 |
| 动效 | `--zu-ui-dur-*`、`--zu-ui-ease` | 本系统定义；全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」，不得新增 reduced-motion 降级 |
| 层级 | `--zu-ui-z-*` | §4 的七级语义值 |

### 2.2 颜色语义

注册表 `ZU_TOKENS.color` 是唯一事实源；每一项是 `{host: "宿主变量名或 null", fallback: "深色回退值"}`。

| Token | 宿主变量 | 语义 |
|---|---|---|
| `--zu-ui-c-bg` | `--color-background` | 页面底 |
| `--zu-ui-c-surface` | `--color-card` | 卡片 / 弹层底 |
| `--zu-ui-c-surface-alt` | `--color-popover` | 浮层 / 下拉底 |
| `--zu-ui-c-surface-hover` | `--color-hover` | 悬停底 |
| `--zu-ui-c-surface-active` | `--color-menu-hover` | 菜单项 / 选中悬停底 |
| `--zu-ui-c-text` | `--color-foreground` | 主文字 |
| `--zu-ui-c-text-subtle` | `--color-foreground-subtle` | 次要文字 |
| `--zu-ui-c-text-faint` | `--color-foreground-subtlest` | 最弱文字 / 占位 |
| `--zu-ui-c-text-inverse` | `--color-foreground-inverse` | 反色文字 |
| `--zu-ui-c-border` | `--color-border` | 边框 |
| `--zu-ui-c-border-hover` | `--color-border-hover` | 边框悬停 |
| `--zu-ui-c-input` | `--color-input` | 输入底 |
| `--zu-ui-c-input-border` | `--color-input-border` | 输入边框 |
| `--zu-ui-c-focus` | `--color-input-border-focused` | 焦点边（宿主无 ring，用它） |
| `--zu-ui-c-primary` | `--color-primary` | 主操作底 |
| `--zu-ui-c-on-primary` | `--color-primary-foreground` | 主操作上的文字 |
| `--zu-ui-c-success` | `--color-success` | 成功状态 |
| `--zu-ui-c-warning` | `--color-warning` | 警示状态 |
| `--zu-ui-c-danger` | `--color-destructive` | 危险 / 错误状态 |
| `--zu-ui-c-accent` | `--color-brand` | 强调色 |
| `--zu-ui-c-tooltip-bg` | `--color-tooltip` | tooltip 底 |
| `--zu-ui-c-tooltip-text` | `--color-tooltip-foreground` | tooltip 文字 |
| `--zu-ui-c-tooltip-tag-text` | `--color-tooltip-tag-foreground` | tooltip 内标签文字 |
| `--zu-ui-c-chart-1 … -chart-6` | `--color-usage-chart-1 … -6` | 图表序列色（非业务分类色）；宿主 ZCode 4.0.0 只定义了 6 个 |

约定：

- 回退值取**宿主深色主题的权威值**（不是历史源码里五花八门的旧回退值）；具体值写在注册表里，本表不重复。它只供跨端适配与文档参考，桌面 Token 声明不带它（见「目标与不变量」的透传约定）。
- 宿主不存在的变量不得出现在**新增代码**里：源码里既有的 `var(--color-error, …)` 一律按 `--zu-ui-c-danger` 理解。v516 的批量包装没有改写这类引用（它们现在恒取各自回退字面量，改成宿主变量会在桌面换色、需逐处核对对比度），连同其它宿主里不存在的变量名登记在 §11.3。
- 状态色只用于**状态语义**（成功 / 警示 / 危险），不代替速率档位色、上下文档位色等业务色。

### 2.3 字体、间距、圆角、阴影、动效

- 字号只引用宿主：`--zu-ui-fs-2xs/xs/sm/caption/base/lg/xl` ← `--text-ui-*`，回退 `calc(var(--ui-font-size,14px) ± Npx)`。禁止用统一缩小字号解决溢出。
- 字族、字重、行高不设中间 Token：字族直接写 `var(--font-sans, <既有回退栈>)` / `var(--font-mono, <既有回退栈>)`，保留既有回退栈与 `tabular-nums` 约定（见 `.zcode/rules/overlay-ui.md`）；字重直接引用 `--font-weight-*`。
- 间距：`--zu-ui-sp-1 … -8` = 4 / 6 / 8 / 10 / 12 / 16 / 20 / 24px。只供**新写的公共原语**使用；既有组件的间距不机械替换。
- 圆角：`--zu-ui-r-sm/md/lg/xl` ← `--radius-sm/md/lg/xl`。既有组件特例圆角（tooltip 10px、面板 12px 等）保持原值并登记为例外。
- 阴影：`--zu-ui-sh-popover`、`--zu-ui-sh-panel` 取插件现行浮层阴影值。
- 动效：`--zu-ui-dur-fast/base/slow` = 120 / 180 / 240ms，`--zu-ui-ease`；全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」，不得新增 reduced-motion 降级（`tests/ignore-reduced-motion.test.cjs` 守卫）。

## 3. 作用域、注入与代际

- Token 样式表由 `zuUiTokensCss()` 生成，选择器是**插件自有根节点清单** `ZU_UI_ROOTS`（类名数组，纯数据；新增 body 级浮层根时与 no-drag 联合规则、00 启动自清、`isOwnOverlay` / `OWN_LAYER_SEL` 同步登记），每个根上定义全部 `--zu-ui-*` 变量；根的后代自动继承。条根、设置面板、各 tooltip 根、弹框根、挂在宿主 DOM 里的 chip 与增强元素都必须在清单里。
- 清单与两条既有登记处保持同步：`06` 分片的 `-webkit-app-region:no-drag` 联合规则（body 级浮层根）、`00` 分片的启动自清选择器。新增 body 级浮层根时三处一起登记（`tests/overlay-settings.test.cjs` 的 no-drag 双断言、`AntiReworkContractTests` 的四处对称校验同样适用）。
- 每个 document 每代一份：`<style class="zu-ui-style">`，已存在则不重复注入。注入点由既有启动链显式调用（不在分片顶层产生副作用）；`00` 分片的启动自清**另起新语句**清理 `.zu-ui-style`，不改写既有清理行。
- 不写 `:root` / `body` / 宿主类；不修改任何宿主节点的 style。
- 颜色 Token 的声明只有透传一种形态：`--zu-ui-c-<T>: var(<宿主变量>)`。宿主变量在该文档里没有定义时，这个自定义属性在计算值阶段无效，消费处 `var(--zu-ui-c-<T>,<原表达式>)` 取原表达式（Chromium 158 无头实测）；因此 Token 样式表何时注入、宿主主题类何时挂上，都不改变任何一处的最终取值。
- 主题、字号切换由宿主变量驱动，无需监听；移动端与扩展页通过各端嵌入片段得到同名 Token（§6）。

## 4. z-index 语义阶梯

七级语义，值以**现行已验收契约**为准，本设计系统只命名、不调值：

| 级 | Token | 现值 | 现有归属 |
|---|---|---|---|
| base | `--zu-ui-z-base` | 1 | sticky 表头、pin 标记 |
| sticky | `--zu-ui-z-sticky` | 20 | 与宿主 composer 外壳同级 |
| bar | `--zu-ui-z-bar` | 50 | body 级 fixed 兜底状态条 |
| dropdown | `--zu-ui-z-dropdown` | 2147483000 | 资源中心菜单、WorkBuddy 兜底条 |
| popover | `--zu-ui-z-popover` | 2147483646 | 插件 tooltip 家族、`···` 面板、rotator 气泡 |
| modal | `--zu-ui-z-modal` | 2147483647 | 模态弹框、设置面板、det 错误横幅、fxTip / ctxBkdTip |
| tooltip | `--zu-ui-z-tooltip` | 2147483646 | 同 popover 级；须恒不高于同代 modal |

规则：新增或改写的层级声明必须引用 Token（带同值回退）；既有裸字面量进入静态棘轮基线，逐期收敛。宿主原生菜单 / hover-card / 模态的真实层级未在 Phase 0 打开实测（禁输入事件），列为待测项，实测前**不**调整任何现值。

## 5. 图标

- 注册表 `ZU_ICONS`：名字 → 24×24 viewBox 内部片段（线性、`currentColor`、线宽 1.7）。只接受注册名；缺失名回退固定的 `dot` 图标并可被测试断言。
- 工厂 `zuIcon(name, size, cls)`：输出 `<svg class="zu-ico …" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">`；`cls` 经转义；尺寸阶梯 12 / 14 / 16 / 20。不注入任意 SVG 或属性。
- 图标按钮必须有独立可访问名称（`aria-label` 或可见文字）；装饰图标 `aria-hidden`。
- 统计图表使用注册表的柱状与折线图标，按钮名称随语言提供，图标本身不承载操作名称。
- 例外（保持原样并登记）：品牌 / 特殊填充图标、业务动画、用户皮肤图标、克隆宿主 lucide 的菜单项（`05-project-open-folder.js`）。资源中心 `ZU_RC_ICONS` 收敛为 `ZU_ICONS` 的别名视图，**渲染结果逐字节不变**。

## 6. 跨端适配

Phase 1 留了两种候选方式；Phase 2 审计后**定为方式二**。理由：扩展页的发布是逐文件白名单、文件是以 `.js` 命名的 HTML；WorkBuddy 的界面是一段 `PAGE_SCRIPT` 字符串，改动必须升 `PAGE_VERSION` 且走独立同步链——生成器要挂两条同步链并新增登记，而实际消费面只有扩展页的几个语义变量与 WorkBuddy 的一套深色常量。

- **扩展两页**：在既有 `:root` 与 `html[data-theme="dark"]` 块之后新增 `--zu-ui-c-*` 别名，映射到页面既有语义变量（`--bg`、`--card`、`--fg`、`--muted`、`--border`；context 页另含 `--ok`、`--warn`、`--err`）。`--accent` 不映射：页面假定它是蓝色，而语义层的 `--zu-ui-c-primary` 在深色下是宿主的主操作色（白）。别名只新增声明，不改任何既有声明。
- **WorkBuddy**：在其根选择器上定义一套深色 `--zu-ui-c-*` 常量，值取它现有的字面量；不新增主题检测（那是新功能）。
- **移动远控页**：复用桌面产物，随桌面走，不另做。该页没有宿主变量，颜色 Token 全部无效，所有包装回落到各处原有回退，渲染与迁移前逐像素相同（v516）。要让移动端与桌面同色，需要单独立项决定回退口径，不在本设计系统里顺手改。
- **契约测试**：各端定义的 Token 名必须是 `ZU_TOKENS.color` 键集合的子集；各端格式化函数对共享样本的输出等于各自既有输出（§12）。任何一端改了名字或值，测试变红。
- 各端的既有行为差异是契约的一部分，不借「统一」之名改掉。

## 7. 静态棘轮

`scripts/check_ui_consistency.py`（Python 标准库，3.8+）扫描生产源里的 CSS 字符串、HTML/SVG 模板与动态样式写入；生成物只做漂移检测、不重复计数。

扫描面：`src/overlay/*.js`、`plugins/zcode-token-usage-statusbar/extension-view-*.js`（内容是 HTML）、`wb-overlay.cjs`、`src/mobile/*.js` 的自有 UI。

规则（只实现能准确识别的类别，并在 checker 文档里写明盲区）：

| 规则 | 含义 | 合法例外 |
|---|---|---|
| `raw-color` | CSS 声明值里的 hex / `rgb()` / `hsl()` 字面量 | 位于 `var(--x, 回退值)` 回退位置；Token 注册表本身；业务色字典 |
| `font-size-raw` | `font-size:` 值未引用 `--ui-font-size` / `--text-ui-*` / `--zu-ui-fs-*` | 受控媒体断点、SVG 坐标等非文字用途 |
| `font-family-hardcoded` | `font-family:` 值未引用 `--font-sans` / `--font-mono` | Token 注册表本身 |
| `z-index-raw-high` | `z-index:` 值 ≥ 1000 的裸字面量 | Token 定义行 |
| `inline-svg` | 模板里直接出现 `<svg` | §5 登记的例外 |
| `root-selector` | 插件写入的 CSS 以 `:root` / `html` / `body` 为直接选择器 | 自有 HTML 文档（扩展页）的 `:root` |

逃逸防护：`src/overlay/` 与 `src/mobile/` 是**排他目录**（只应含被扫的分片）；目录里出现任何未被扫描的常规文件（如 `notes.txt`、`*.bak`、子目录里的文件）时，`--check`、`--update-baseline`、`--write-baseline` 一律失败——把违规挪进未扫文件不算收敛。extension 面所在目录还装着其它插件文件，不作排他目录。

棘轮语义：基线 `scripts/ui_consistency_baseline.json` 记录 schema、基线 SHA、规则版本、每端 / 文件 / 规则的计数与**逐条稳定指纹**（不含行号）。`--check` 默认只读：任何不在基线里的新指纹即失败；不允许「别处减少抵消新增」、不允许移到未扫文件来逃避、不允许整文件白名单；删除 / 重命名路径须迁移指纹且不得因此获得新额度。`--update-baseline` 默认只能收敛；规则升级导致计数变化时须在旧基线 SHA 与候选树上双跑并报告差值，经独立 review 后才能重置。基线与 checker 的每次变更都需独立 reviewer。

## 8. 验收

每个消费 Token 的表面在真实 Electron（隔离第二实例，加载被测 SHA）上验证：

- 深 / 浅主题切换、`--ui-font-size` 14 与 16：无闪白、无残留旧代样式表、宿主 DOM 的 computed style 不变。
- Token 样式表每 document 恰一份；热重载后旧代节点被清、新代重建；`document.querySelectorAll(".zu-ui-style").length === 1`。
- 迁移到 Token 的元素 computed 值等于对应宿主变量值（深色下）；夹具（无宿主变量）下等于注册表回退值。
- 图标：渲染结果与迁移前逐字节一致；缺失名回退可断言。
- 速率十档、状态阈值、模型分类色的既有测试逐项不变。
- 静态棘轮反绕过单测：增长 / 抵消 / 重命名 / 移端 / 注释误报 / 白名单扩大 / 规则升级 / 输出稳定。

## 9. 分期与迁移状态

| 期 | 内容 | 状态 |
|---|---|---|
| Phase 1 | 本规格；`00-ui-a-tokens-and-icons.js`（注册表、Token 样式表、`ZU_ICONS` / `zuIcon`、层级 Token）；静态棘轮 checker 与基线；代表消费者（资源中心图标字典、资源顶栏轨道、rotator 气泡）迁移 | 已合入（v509） |
| Phase 2 | `00-ui-b-primitives.js` 公共原语（行式行、行式 CSS、额度分段）与 4 个调用点；`00-ui-c-formatters.js` 格式化纯函数层与黄金样本；桌面低风险 wrapper；跨端 Token 小适配器与契约测试；图表非业务样式读 Token；浮层归属与状态契约、数字格式化契约入规格（§11、§12） | 已合入（v513） |
| Phase 3 | 桌面分片的宿主颜色引用全量经语义 Token（脚本批量包装，规则锁）；颜色 Token 改为只透传宿主变量（§9.1） | 已落地（v516）；结构性统一未做，列 §11.3 |
| Phase 4 | 同源 UI Lab（`docs/ui/ui-lab.html`，生成器 + `--check` 接入 `check_all.py`）、视觉回归脚本、设计系统入口文档、库存逐条迁移状态（§13） | 已落地（不改生产分片，无代际变更） |

迁移率按 UI 库存的适用条目计（排除 N/A），不以文件数或样式命中数冒充。未迁移的可接受业务差异在此登记理由。

### 9.1 Phase 3（v516）：宿主颜色引用全量经语义 Token

范围裁决：Chip、设置、弹框的**外壳结构**（分区标题行、弹框标题 / 关闭 / 滚动区、Tab 与分段控件）本期不重写。Phase 2 的同类尝试已经证明这些结构各自被 VM 切片测试和既有规格锁定，重写后做不到逐字节不变；方案要求把这类项列为剩余债务。本期做的是可机械验证的共性：把桌面分片里每一处宿主颜色引用都接到语义 Token 上，取值逐处不变。

- **包装形态**：`var(--zu-ui-c-<T>,var(--color-<host>,…原回退…))`。内层原文逐字节保留（宿主变量与原回退都在），外层 Token 的宿主变量名与内层相同，所以宿主变量可达时取值与迁移前相同。
- **覆盖面**：注册表分片之外的全部桌面分片（原语分片 `00-ui-b` 自身也消费 Token）。v516 新增 973 处，连同此前已有的 67 处共 1040 处，分布在 20 个分片。
- **不做包装的位置**：注释与 VERSION 台账里的示例文本；宿主变量名对不上任何 Token 的引用（整段不包装，其回退位里也不单独包装）；配对前遇到字符串边界、工具无法识别的写法（当前为 0 处）。行尾是 `var(`、`var(" +` 这类跨行拼接会直接判为不可识别；把变量名或回退值拆到下一行等更隐蔽的跨行写法扫描器不识别，是已知限制（当前树没有这种写法）。
- **规则锁** `tests/overlay-ui-token-wraps.test.cjs`：Token 名与宿主变量合法且一一对应；每处包装的内层以该 Token 登记的宿主变量开头、内层不再套 Token；可映射而未包装的引用为 0；不可映射宿主变量的回退位里没有包装；每处包装都能被机械工具识别；分片里没有不带宿主回退的裸读；内层写法集合与快照逐项相同（157 对，见 §11.3）；颜色 Token 声明只透传宿主变量。
- **既有测试**：按源码原文断言的用例先经 `unwrapTokens` 规范化（剥一层包装）再按迁移前原文匹配，断言语义不变。
- **新增代码的约定**：新增宿主颜色引用一律写包装形态；新增一种内层写法要在规则测试的形态快照里登记。


## 10. 维护

- 改 UI 前先查本规格与 `ZU_TOKENS` / `ZU_ICONS`；新增颜色 / 字号 / 层级先加 Token 再消费。
- 宿主升级后重新核验 §1（主题类、变量清单、控件度量、层级），差异更新注册表的 `host` 映射与回退值。
- 新增 body 级浮层根：`ZU_UI_ROOTS`、no-drag 联合规则、启动自清三处同步。
- 新增规则或调整基线：先在基线 SHA 与候选树双跑，独立 review 后由维护者显式更新。
- 新增宿主颜色引用写成 `var(--zu-ui-c-<T>,var(--color-<host>,回退))`，不要写裸 `var(--color-…)`，也不要裸读 `var(--zu-ui-c-<T>)`（Token 失效时整条声明作废）；规则锁会拦住这两种写法。
- 给 Token 增加回退前先想清楚：一个 Token 的单一回退会盖掉全仓一百多种各处原有回退（见「目标与不变量」）。

## 11. 浮层归属与状态契约（Phase 2 登记的现状，不是新管理器）

设计系统不新建抢占式的全局浮层管理器；浮层的触发、保活、关闭与销毁仍归各自的既有规格。本节把现状登记成契约，新增浮层时照此复用共享资源。

桌面浮层共 37 个（下表四行之和；行内 chip 没有独立浮层的不计）：

| 归属 | 数量 | 成员 | 生命周期 |
|---|---|---|---|
| 文档级单例 | 21 | `01` 分片的 14 个 tooltip（rateTip、quotaTip、rstTip、tpsTip、spdLegendTip、spdHoverPortal、subTip、enhanceTip、updNoteTip、ehFull、fxTip、ctxBkdTip、gitTip、sysTip）、峰谷横幅、统计详情弹框（`.zu-ud-dlg`，`05-usage-detail-dialog.js`，specs/usage-detail-center.md）与宠物库「添加宠物」弹窗（`.zu-pet-lib-dlg`，`05-pet-library-ui.js`，specs/pet-library.md，v554）、宠物右键菜单（`.zu-pet3-menu`，子菜单 flyout `.zu-pet3-sub` 挂菜单根内，`05-pet-menu-ui.js`，specs/pc4-ui.md）、宠物轻对话框（`.zu-pet3-dlg`，`05-pet-center-ui.js`，PC4 四区 hub 挂其内、根带 `data-zu-hub` 标记，specs/pc4-ui.md）、宠物聊天浮窗（`.zu-pet3-chat`，`05-pet-chat-ui.js`，specs/pc4-dialogue.md，样式表 `style.zu-pet3-chat-style` 随代际自清）与 trace 固定任务面板（`.zu-trace-panel`，`05-perf-trace-panel-ui.js`，specs/raxbox-performance.md P3；HUD 图钉打开，随代创建挂 `body`） | 每代创建一份挂 `body`；`00` 启动自清清旧代；document 级监听先过 `stale()` |
| 实例级闭包 | 9 | 主统计 tip、子代理抽屉、设置面板、「···」面板、det 错误横幅、压缩确认框、模型拉取弹框、额度浮窗、自动核销记录弹框（`.zu-arc-logdlg`，`09` 分片，打开时迁挂 `body`、节点带实例令牌，specs/auto-reset-card.md §6b） | 随 `spawnInstance` 创建，`dispose` 整链解绑 |
| 进程级单例 | 5 | 资源中心 tooltip、资源中心菜单、词包弹框、额度消耗明细弹框（`.zu-qd-dlg`，`05-quota-detail-dialog.js`，specs/quota-usage-details.md；挂 `body`，其源码头注释里的「文档级单例」指挂在文档 body 上，不是本表的归属分类）、账号管家轻面板（`.zu-ah-root`，`05-account-hub-capsule.js`，specs/account-hub.md；顶栏胶囊本体是行内 chip，不计） | `06` 之前的分片模块变量 |
| 瞬态 | 2 | `zuConfirm`、项目图标选择浮层（`.zu-pico-ov`，`05-project-icons-ui.js`，specs/project-custom-icons.md） | 每次调用新建，用完即删 |

共享资源（新增浮层复用它们，不另起炉灶）：

- **唯一的 window 级 scroll 监听** `hideTipsOnScroll`（只收 rateTip；额度与 Git chip 滚动豁免）。元素级 scroll 另有三处：tpsTip 本体、主 tip、设置面板。
- **`zuChipHoverArm` / `zuChipHoverDisarm`**：chip 家族悬停门槛的模块级单槽。
- **`tipHoverSchedule` / `tipHoverFire` / `tipHoverCancel`**、`tipLeaveAt`（伪 mouseleave 甄别）、`focusTipAt`（首击防抵消）。
- **`positionTip`**：居中锚定、8px 钳制、keepTop、底边钳、左对齐标记、`data-zu-mode` 写入。
- **`modalOpen` / `isOwnOverlay` / `OWN_LAYER_SEL`**：面板外点与遮挡判定里的自有浮层豁免。
- **`__zuTipSig` / `__zuSig`**：内容签名幂等。凡「周期对账 + innerHTML 重写」的浮层必须走签名。
- **`devKeepTip`**：开发者常驻开关。

新增或改写浮层时的硬约束：

1. 原语若被 `updateLive`（100ms）、`track`（每帧）或 store 通知回调调用，必须是纯字符串拼接——零 DOM 查询、零布局读、无定时器与监听器。
2. 新增 body 级浮层根四处同步登记（§3）。
3. document 级监听一律先过 `stale()`；不新增 window 级 scroll / resize 监听。
4. 各浮层的触发方式、保活与关闭路径（外点、ESC 分层、伪 mouseleave、滚动豁免、blur 门、pinned）属于既有规格，不在「统一」范围内改写。
5. 被 VM 切片测试整段求值的源码行（如 `__tip = h.tips[i]`、`overlay-subagent-row` 的切片边界、`statKpi` 直调行）不得改写；在附近加逻辑另起语句。

### 11.1 公共原语（`00-ui-b-primitives.js`）

- `zuRtRow(label, valueHtml, cls)`：行式 tooltip 行。收**已转义**的 HTML，转义与 i18n 留在调用方。
- `zuRtCss(rootCls, dense)`：行式行的 CSS 文本；`dense=false` 是 rate 变体，`true` 是额度 / 子代理变体。
- `zuQuotaSegHtml(label, pct, bandCls)`：额度分段轨道的分段。

首批调用点：`quotaTipHTML`、`subRowTipHTML` 的 CSS、`quotaCandidates.segHtml`。验收标准是调用点输出串逐字节不变。

### 11.2 登记为事实原语（原位保留，不搬迁）

`statHead`、`statKpi`、`statModelsTable` 在 `07` 的实例助手区，五张统计卡共用，被 VM 切片测试直接调用；搬到模块级会让布局回归整体断链。它们是统计卡的既有事实原语。

### 11.3 剩余债务（Phase 2 未做）

统计卡标题行与项目卡头的统一、Tab 与分段控件六套、资源中心轨道与热力格、空态 / 错态 / 加载态、`statModelsTable` 参数化、rate 变体的行式外壳。每一项都因为「迁移后做不到逐字节相同」或「测试锁定太深」而搁置，不是遗漏。

Phase 3（v516）追加：

- **结构性统一未做**：设置分区的标题行外壳、弹框（模型拉取、词包编辑、额度明细、`zuConfirm`）的标题 / 关闭 / 滚动区外壳、Tab 与分段控件、Chip 外壳。各组件的尺寸、断点、迟滞与状态机仍以各自规格为准。
- **宿主变量名对不上 Token 的引用 135 处、19 个变量，未包装**。其中 11 个宿主里确实存在、只是注册表还没有对应 Token：`--color-popover-border` 64、`--color-surface-hover` 19、`--color-surface` 9、`--color-accent` 5、`--color-popover-foreground` 4、`--color-secondary` 3、`--color-selected` 2、`--color-card-border` 2、`--color-remote-foreground-muted` 2、`--color-tooltip-tag` 1、`--color-menu` 1。补 Token 时回退值取宿主深色权威值，并按 §2.2 核对语义。
- **宿主里不存在的变量名**：v516 时 8 个变量 23 处，恒取各自的回退字面量。v517 把语义明确的三种共 9 处迁到了 Token：`--color-fg` 1、`--color-fg-subtle` 3、`--color-muted-foreground` 5（资源中心报告类视图 `.zu-rc-repv` 与项目图标 picker 的文字色，改经 `c-text` / `c-text-subtle`；浅色主题下此前沿用深色回退值，Windows 巡检真机实测）。**仍恒取回退字面量的 14 处、5 个变量**：`--color-error` 5、`--color-background-secondary` 3、`--color-bg-subtle` 2、`--color-secondary-hover` 2、`--color-focus-ring` 2。`error` → danger、`focus-ring` → focus 可在逐处核对桌面对比度后迁到对应 Token；`background-secondary` / `bg-subtle` / `secondary-hover` 语义有歧义，先定口径。
- **同一个 Token 的内层回退写法不统一**：157 对里 `--zu-ui-c-border` 一个 Token 就有 21 种回退字面量、`--zu-ui-c-text-subtle` 16 种。这是迁移前各面板各自兜底、浅色主题覆盖行各写一套的原样保留；统一回退会改桌面取值，需按面板逐个验收。规则测试的形态快照是这份债务的完整清单。

### 11.4 已接受债务：无归属根前缀的裸类选择器（2026-12-04 实测，不批量改写）

插件样式表里有一批不带归属记号（类名里没有 `zu-` / `zusage` / `data-zu` 任一记号）的类选择器。下面的探测按这一机械判据计数，所以清单里也含 tooltip 根 `.tip` 自身——它按约定是归属根之一（`.zcode/rules/overlay-ui.md` §1），不算撞名风险；其余 16 个才是真正的存量裸类：`.btn .dim .dot .eb .exc .hot .it .k .ok .panel .sep .tbody .ttab .ttabs .v .warm`。它们理论上可能与宿主或页面其它元素撞名，但真机只读探测的结论是**不构成实际冲突**：

- **探测方法**：从桌面分片与扩展样式规则里枚举「选择器首段为无归属根前缀裸类」的清单（构建期脚本扫 `src/overlay/*.js` 的规则串即可复现）；再在真实宿主页面（注入完整 overlay 的会话窗口，只读 CDP）对每个裸类跑 `document.querySelectorAll`，把命中元素逐个按「是否在插件自有子树内」归类。
- **结论**：上述裸类在真实页面上命中插件外元素 **0 个**；`[data-testid="chat-model-select-trigger"]` 的唯一非插件命中是宿主模型选择器触发按钮，属峰谷倍率徽标（specs/model-peak-factor-badge.md）的有意挂靠设计，不是撞名。
- **裁决**：批量给存量裸类加前缀没有实测收益，却要改几十处选择器与一批测试断言，违背「不为统一风格大规模重构」的维护约定。存量裸类列入已接受债务，**不批量改写**。
- **新增规则的约束**：新写的样式规则的类选择器必须带归属根（`.zusage-root` / `.zusage-panel` / `.tip` / `zu-*` 前缀类等），见 `.zcode/rules/overlay-ui.md` §1；只有整批存量清单按上法重新探测且出现真实撞名时，才允许按选择器逐条评估改写。


## 12. 数字格式化契约（Phase 2）

各端的格式化函数不同名也不同义：桌面约 20 个、WorkBuddy 8 个、扩展两页 14 个。统一的是「同一语义在公共层只有一份实现，各端的既有输出被黄金样本锁住」，不是把各端输出改成一样。

**公共纯函数层** `00-ui-c-formatters.js`（不读 state / document，开关显式入参）：`zuNumTrim2`、`zuNumScale(n, "cn" | "kmb" | "kmbRounded")`、`zuNumScaleRounded(n, zh)`、`zuMoney(usd, rate, { dp, guard, rawUsdDollars })`、`zuEsc(s, { quote, gt })`、`zuStampValid(ms)`、`zuPctOf(a, b)`。桌面的 `cnUnit`、`unit2`、`fmtMoney`、汇率气泡的 `money`、`fmtStartS` 是它们的薄 wrapper。

**必须保留的既有差异**（改任何一条都是行为变更，需单独裁决）：

1. 小于 1 万的小数呈现：桌面原样（`999.5`），WorkBuddy 与扩展页取整（`1000`）。
2. 桌面强制 K/M/B 先取整再除，与普通 K/M/B 直除并存于同一函数。
3. 扩展页的英文没有 B 档；桌面与 WorkBuddy 有。
4. 中文单位尾零：桌面去尾零（`1万`），WorkBuddy 与扩展页固定两位（`1.00万`）。
5. 费用精度：insights 页两位小数，context 页四位。
6. 金额空值三种呈现：WorkBuddy「—」、扩展页「-」、桌面由调用方守卫。
7. 汇率气泡的美元口径不截断小数。
8. 时长格式有 8 种方言，空值符有四种，没有可合并的对。
9. 无效时间戳三种呈现：「?」「--:--」「—」。
10. Git 计数的 `k` 小写去尾零是用户规格，与 token 的 `K` 大写一位小数并存。
11. 转义三种实体集，对应各端不同的信任边界。
12. 依赖 locale、时区、当前时钟的函数只能锁形状与固定环境值（测试钉 `TZ`）。
13. 请求计数格式绕过强制 K/M/B。
14. 速度格有独立量表，不与统计缩写共用。

**黄金样本**：`tests/overlay-formatters-golden.test.cjs`（桌面公共层与 wrapper）、`tests/extension-ui-tokens.test.cjs`、`tests/wb-ui-tokens.test.cjs`（各端）。样本值以 2026-11-30 的实测为准（审计记录约 1100 个输入输出）。

## 13. UI Lab 与视觉回归（Phase 4）

开发预览与回归比对都是**开发工具**：`docs/ui/` 与 `tests/speed-tooltip-host/` 不在任何分发清单里（`tests/test_ui_lab_build.py` 锁定），不进插件包与稳定运行目录。操作指南在 [docs/ui/DESIGN.md](../docs/ui/DESIGN.md)，本节只记契约。

### 13.1 同源 UI Lab

- 页面 `docs/ui/ui-lab.html` 由 `scripts/ui_lab_build.py` 生成（手写源在 `docs/ui/src/`），**不手抄任何生产实现**：Token / 图标 / 原语 / 格式化由页面把 `src/overlay/00-ui-*` 三个分片当普通脚本加载后原样列出；状态条与浮层是把仓库根 `overlay.js`（独立打开时先注入 `turn-stats.js`，与生产同序）注入 QA 宿主复刻页 `tests/speed-tooltip-host/host.html` 后的真实渲染。
- 生成器产出三类会变的内容：被 Lab 加载的生产文件的 SHA-256（页面标签区展示）、QA 复刻页的全部 `<style>`（画廊取宿主主题变量）、五种界面状态的数据帧。
- 数据帧只能来自**合成用量库**：生成器按冻结时钟（`fixed_now`，TZ=UTC）造库，再在环境被清空的子进程里走真实查询链路 `zusage.main(['json', …])` 取帧；写出前断言帧里只有合成会话，任何一处对不上就终止。原因：查询库的默认库路径是模块导入时按当时 HOME 固定下来的模块量，在当前进程里先导入再改 HOME 会读到真实库。子进程的净化环境在 Windows 上另带指向同一临时目录的 `USERPROFILE`、透传 `SystemRoot`、把 `TEMP` / `TMP` 钉到合成目录：那里的 `Path.home()` 不读 `HOME`（先 `USERPROFILE`，再 `HOMEDRIVE`+`HOMEPATH`），只给 `HOME` 时取帧子进程在导入查询库时就抛 `Could not determine home directory`（2026-12-01 Windows 实证：`check_all` 的一致性段因此整段中断，硬闸用例还因子进程启动即失败而假绿）。
- 确定性：时钟冻结、修订号字段钉成定值，同样的源码重复生成逐字节相同；`--check` 重新生成并与仓库里的文件比较，已接入 `check_all.py` 的一致性段——改了被 Lab 加载的任何文件而没重新生成就红。
- 复刻页的浮层加载器：Electron harness 把占位符整体替换成绝对 URL（既有行为不变）；占位符原样保留 = 独立打开，从 `?ov=` 取，缺省回落到仓库根。UI Lab 外壳经 `postMessage`（`zuLab: 1`）控制舞台的主题 / 字号 / 帧 / 浮层，桥在复刻页里、不含界面实现。
- 局限：舞台用合成事件打开浮层，只供人眼预览；复刻页没有真实宿主的渲染桥，速度格与依赖它的速度 V3 卡不渲染；资源中心顶栏需要真实采样帧。

### 13.2 视觉回归

- `scripts/ui_visual_accept.cjs --before <旧 overlay.js> --after <新 overlay.js>`：在无头 Chrome 里把同一页面（复刻页 + 合成帧）前后两版各渲染一遍并比对；`--calibrate` 用同一版跑两遍量本机噪声底。零第三方依赖（Node 内置 WebSocket 直连 CDP，自带 PNG 解码 / 差异图编码）。
- 判定三层，从强到弱：行为断言（真实指针 / 键盘事件：打开设置后焦点在面板内、Esc 关闭、导航项 `aria-current`、模态遮罩的焦点处理）→ 插件元素 16 项计算样式与盒子逐键相等 → 像素（相等 / 最大通道差不超过阈值的抗锯齿噪声 / 不同；解不开图记「像素未验证」，不算通过）。阈值与已知例外写死在脚本里，不随失败放宽，也不保存或改写基线图。
- 已知合法例外：轮播预览行（`.zu-rot-prev-row` 下，JS 定时器驱动的文本）的几何差记 `PASS-DYNAMIC`。已知缺口（`.zu-mp-ov` 遮罩里的 `.zu-mp-modal` 卡片声明了 `aria-modal="true"`，但遮罩无 Tab 焦点循环与焦点归还）只要求前后两版一致，不判失败；需要真实渲染桥的速度类场景与断言记 N/A。
- 检出边界：只改包装内层回退字面量的改动检不出（宿主变量可达时回退不参与渲染，属透传设计的必然结果）；Token 映射错位一类改动在计算样式层与像素层同时报出并产出差异图。复刻页到不了的界面（速度格与 V3 卡、需要套餐数据的额度 / 重置卡、从宿主项目菜单进入的项目图标弹层）不在覆盖面内。
- 这是**夹具证据**，不是真机证据；没有 Chrome 的环境明确报「未验证」。Chrome 按 `CHROME_PATH` → macOS 应用包 → Windows 的 `Program Files` / `Program Files (x86)` / `LocalAppData` 固定安装位置依次探测（不读注册表），`--chrome` 可显式指定。能进 `check_all.py` 的只有生成物同源校验与纯函数单测（`tests/ui-visual-diff.test.cjs`、`tests/ui-lab.test.cjs`），像素比对本身在有 Chrome 的机器上手动跑。

### 13.3 库存的逐条结论

Phase 0 库存每个 UI 条目的最终状态（migrated / deferred / unchanged-compatible）与证据在 [docs/ui/MIGRATION-STATUS.md](../docs/ui/MIGRATION-STATUS.md)，口径见 §9。

