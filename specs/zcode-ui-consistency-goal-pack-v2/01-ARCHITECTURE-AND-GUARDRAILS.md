# 架构、兼容性与不可破坏契约

## 1. 事实源与范围

原包以 `8ee81a0`、`v505`、31 分片及静态计数作为快照；审查时读取的远端源码 VERSION 仍为 v505，但不保证执行时主线不变。Phase 0 重采当前 SHA、构建、规格、计数，绝不照抄原包数字或版本号。规则优先读取当前 `AGENTS.md`、`.zcode/rules/{overlay-ui,repo-workflow,tests,install-release}.md` 及相关 specs。所有新增/改变行为先写项目 spec；保持既有用户偏好与数据契约。

| 表面 | 生产事实源（执行前核实） | 约束 |
|---|---|---|
| Desktop | `src/overlay/[0-9][0-9]-*.js` → `overlay.js` → ZCode 插件副本 | Light DOM 作用域隔离；保留热更新/多实例 |
| Native extension | `plugins/zcode-token-usage-statusbar/extension-view-context.js`, `extension-view-insights.js` | 独立运行环境/主题与 API；不假定能共享桌面 IIFE |
| WorkBuddy | `wb-overlay.cjs` → WorkBuddy 插件副本 | PAGE_SCRIPT 注入、独立宿主、既有配置/能力；不跨用 ZCode 专用选择器 |
| Mobile remote | `src/mobile/`、`scripts/build_mobile_userscript.py` | 复用桌面产物，正式/调试变体一致；不再造一套 UI；不提交 `.user.js` / dist，不为普通桌面修改升移动版本 |
| Host-integrated | 工具行、上下文、额度、Git、模型选择器峰谷徽标、资源顶栏、项目菜单等 | 只修改本插件拥有的节点；宿主原生节点增强必须可还原 |

四种附着形态 in-card/pill/compact/topbar 与资源 A/B/C 皮肤是不同概念，支持矩阵按实际能力列出；不可把它们当四个独立宿主。没有的功能列 N/A，不补造业务（尤其工具/MCP 记录尚不存在时不虚构计费数据）。

## 2. 构建与共享方案

- `scripts/build_overlay.py` 当前以扁平字典序拼接分片，保持 `_CLOSURE_ANCHORS` 及双闭包边界、现有 VM 切片锚点，禁止在子目录放未被构建收录的 JS。建议按实际排序新增 `00-ui-a-tokens-and-icons.js`、`00-ui-b-primitives.js`，后续如需拆出 `00-ui-c-...` 须记录依赖顺序；不要用含义不清的未排序命名。验证新分片在外层 IIFE 开启后、实例闭包前加载，避免 TDZ、首次 boot 时序或额外全局变量。原语以纯函数/显式注入依赖为主；初始化不得自行启用定时器或 DOM 副作用。
- 生产根 `overlay.js` 和插件副本只通过现有构建/同步生成，不手工修改。`VERSION` 按当前 repo-workflow 和 overlay-ui 规则随实际提交递增，未提交迭代不涨；台账末项/声明/硬锁测试/相关实际版本说明一致，主控负责。若需一个 phase 多提交，逐提交确认规则，不把每期机械视作 v505+1。并行撞号基于合入顺序重排，测试重新冻结。
- 设计 Token 是**共同语义契约**，各宿主可有不同映射。首先评估单一开发期注册表 + 生成器是否适合所有宿主；可行时从一份规范生成各端兼容的嵌入片段，纳入现有 build/sync --check、生成物测试与 6 处分发清单检查；不可行时采用各端小适配器 + 静态契约对比（名称、语义、fallback、格式化黄金样本），禁止新增外部运行时依赖、跨宿主网络读取、隐式全局脚本依赖或让发布包缺少运行文件。不得仅为了共享 CSS 新增构建框架或大规模迁移。
- `docs/ui/`、实验截图、UI Lab、扫描脚本和私有日志不进入生产分发清单；通过仓库已有 manifest 校验和包测试验证，不仅检查 `release_unpack.py`。

## 3. 视觉基础与作用域

- 宿主优先：读 ZCode 开源源码（用户提供路径或可获取公开仓库）以及实际安装 app.asar 的只读副本/实际 computed styles，记录宿主版本、SHA/摘要、CSS 变量、字体/字号/图标、原生按钮与菜单尺寸、层叠上下文、主题切换。没有对应源或 asar 时清楚标记未核验，不自动下载未知二进制、不改 asar。以实际安装版本为第一手视觉证据。
- 三层 token：宿主变量映射 → `--zu-*` 语义层（surface/text/border/hover/focus/status/chart 等）→ 组件局部 token。根选择器按 Phase 0 实际枚举，包括门户浮层、弹框、资源中心及独立挂载节点；不向 `:root`/body/宿主类写全局覆盖；不盲信 theme class，显式深浅色 fallback，主题/字号实时跟随且无闪白。每 document/注入 generation 仅一个受控 token 样式表，销毁时只删除自己拥有的代际节点；多 pane 共享文档样式但实例状态隔离。
- 三套颜色语义独立：现有状态阈值和速率 10 档阈值/颜色/类名逐项保持，现有模型/项目稳定分类色保持；不能统一成同一种算法或修改业务阈值。色彩不能成为唯一状态信息，文本、图标、aria 标签配合。
- 图标统一语义、`currentColor`、viewBox、线宽（1.7 仅建议普通线性图标）、尺寸阶梯、对齐、装饰 `aria-hidden`；保留原生/品牌/特殊填充图标、动效和用户皮肤。字符串工厂 `zuIcon` 只接受注册名/受控类并转义，不注入任意 SVG/属性；缺失名安全回退并可测试。图标按钮独立可访问名称。
- 排版采用宿主 `--ui-font-size`、`--font-sans`、`--font-mono`；字号/行高/间距/边框/圆角/阴影/动效按语义定义，现有数据密度和字体缩放优先，禁止全局缩小字体解决溢出。数字 `tabular-nums` 不是稳定占位替代。受控媒体断点、SVG 坐标、几何算法、业务颜色是合理例外，不为消灭 px 生硬替换。
- z-index 是**语义层级+真实层叠上下文**，枚举 base/sticky/bar/dropdown/popover/modal/tooltip 七级，不假设数字大必定盖住宿主。实际测量宿主原生菜单/选择器、模态、顶栏、子浮层、多个 pane；按已验证层级保留必要特例，统一命名/理由/所有者，禁止通过全局超大 z-index 抢宿主焦点。

## 4. 必须保存的历史产品行为

- `specs/stat-tooltip-responsive.md`：本轮540、会话600、今日600、项目760；工具450（不命中四卡响应式选择器）；四卡 full/compact/narrow/tiny 依据实际内容宽，完整值可达、模型表五列/副行/卡片化、费用列配置、项目 Tab、grow-up/底边锚定、footer 和内滚规则不变；子代理680按现有规格。XS/S/M/L/XL 只作为新增界面默认尺寸，不覆盖现有值。其他速度 V3、资源中心、Git、额度、增强历史及原生扩展尺寸以当期规格为准。
- `specs/speed-chip-stable-slot.md`：速度格 6.6em、右 padding 0、右侧间距 +10px、八类 kind、原状态与展示分离、完整值可访问、已知裁切例外、折叠优先级、实时 hover 更新等不变。精简态宽度按原独立规则，不机械加统一 24px 高或固定图标。
- `specs/quota-chip-responsive.md` 与 `overlay-ui.md`：额度 L0/L1/L2/L3/L3I/hidden、迟滞、真实可用宽度测量；Git、状态条优先级、资源顶部标题簇几何及 A/B/C 皮肤保留，避免自指宽度黑洞。尊重宿主控件实际高度和密度，不为统一而加装饰边框。
- Hover/click (`zusage3.tipClick`)、焦点首击防抵消、子代理 pinned、`devKeepTip`、伪 mouseleave、滚动与外点关闭、嵌套菜单与 ESC 分层、旧代清理、标题对齐等见现行规则；只抽取共性，逐浮层适配，不重写所有触发链。
- `specs/speed-tooltip-v3.md`：所有时间范围、模型多选/搜索/月份导航、固定模型色、稀疏/密集热力图、真实 token 缺失不显示、原始速度分档、数值标注/hover 键盘、范围与计算窗口保持。
- 资源监控：系统/应用/插件口径以当前 spec 为准（例如 ZCode 应用范围键 `electron` 保留，不借 UI 改统计树或采样），设置即时生效、已有性能优化许可与版本门槛不变。设置保存/测试、提示词增强自定义供应商配置、历史、API Key 隐藏与旧响应竞态等保持。
- 远控：目标绑定、旧帧/失效状态、匿名化、配置能力验证、缺值不冒充 0、不同目标数据不串；不得扩大 wire/数据权限。

## 5. 性能、生命周期与安全红线

- 零新增外部运行时依赖；宿主数据库只读；不改变统计、计费、阈值、查询/采样周期、协议、配置键或权限。不得把正则统一格式化变成单位/币种/分母转换。保留已存在的 `0` 与未知/null/NaN/不可用/过期/估算差异；zh-CN/en、K/万、币种、时间精度以既有设置为准。
- 现有 `updateLive`/`track`/store 通知热路径禁止按历史/会话文本量做 O(n) 工作、重复生成全 HTML、整面重挂、每帧全局查找/getComputedStyle 布局抖动。原地更新优先；允许既有低频结构变化重建，但保护 focus、selection、scroll、hover anchor。样式注入、测量、格式化和 SVG 仅按变化执行，使用现有缓存与调度；不新增常驻定时器、scroll/resize/ResizeObserver 或无节流 MutationObserver，除非现行规则明确许可、证据充分且用户批准改变预算。共用一个 scroll 监听，全部生命周期可解绑。
- 多 pane/document/remote binding 独立，manager 只管理自己拥有的浮层和监听；destroy/reinject/导航/主题/会话切换不会泄漏、隐藏其它 pane 或误操作宿主。运行目录身份核对、备份、原子热部署、回读 generation，冲突/显式关闭热更即停，遵守 AGENTS §热更新；禁止自行安装/重启/覆盖用户热修。
- 所有模型名、项目名、工具名、历史 prompt、错误文本等不可信。复用已有转义函数、textContent、属性白名单和安全 DOM；禁直接拼未转义 HTML、任意 SVG/URL、eval、innerHTML 注入。日志和截图仅脱敏测试数据，不输出 API Key、真实 prompt、路径/用户身份/会话私密信息。调试/CDP 仅目标本地授权实例，不开启外网端口。
- 体积与性能以 Phase 0 同场景基线为准；原则净重复减少、生成物无无解释增长，不能靠删业务压字节。默认新增体积需解释且同等可比；超项目现有预算阻断，未定义预算采用 03 的测量/决策方法。不得为了绿测删除旧测试或扩大 skip、timeout/容差。
