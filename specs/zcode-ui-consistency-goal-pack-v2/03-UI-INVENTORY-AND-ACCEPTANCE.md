# UI 清单、设计验收与证据矩阵

## 1. 全量库存（Phase 0 创建，逐期更新）

不只扫描文件名或截图。结合入口、构建分片、真实 DOM/样式、各模块开关/配置、spec、tests 和可达状态，建立每个 UI 面的 inventory 行：`surface, component_id, source, selector/entry, owner, spec, modes, theme, locale, data_states, interaction, widths, current_tokens, icon, existing_tests, baseline_screenshot, phase, status, exceptions`。每一行必须有证据链接或原因，未覆盖不能静默遗漏。分类至少如下（不存在/关闭/尚未实现的条目 N/A，并列实际查找依据）：

| 类别 | 全量核查对象 |
|---|---|
| 状态栏/Chip | 本轮、会话、今日、项目、子代理、工具、速度八态、上下文原生增强、Git、额度、重置卡、资源/系统监控、提示增强、状态轮播、更新/齿轮、折叠菜单及原生工具行 |
| 统计浮层 | 本轮/会话/今日/项目双 Tab/子代理/工具、额度/上下文/Git/速度 V3/资源监控/增强历史/更新日志/状态说明 |
| 复杂交互 | 模型筛选/搜索、月份导航、进度条、各历史/详情/拉取/配置弹框、长 prompt、排序拖拽、展开/折叠、菜单、原生项目入口 |
| 设置 | 状态栏/位置/皮肤/可见性/优先级、资源/性能、单位/语言、提示词增强供应商与测试、额度、更新、移动远控等实际分组 |
| 图表 | 速度柱/折线/热力日历、模型分布、资源指标进度/历史、额度/上下文轨道；扩展与 WorkBuddy 现有图表 |
| 其他端 | Context/Insights、WorkBuddy、移动远控正式/调试；原生集成区 |
| 状态 | 默认/hover/focus/active/disabled/loading/empty/error/stale/unavailable/estimated/partial/overflow/selected；0 与未知独立 |

## 2. 设计规范与验收口径

- 统一视觉语义而不是像素硬套：标题层级、分组/指标布局、SVG 对齐、数字/单位、交互状态、边框/阴影/滚动条、行间距、状态色。已有规范允许差异；真实宿主同类控件为参考。先批准代表性视觉样本（以现有设计与项目 spec 为基准；明显改变产品风格须单独确认，不以 Agent 主观评价替代），不创建全新主题、不新增装饰大卡片。
- 响应式：以真实容器/锚点为准，不只 `window.innerWidth`；按既有窗口/卡宽断点、迟滞和内容规则。主内容无意外横溢，长值可复制/展开/键盘访问，允许明确设计的可滚区域及已知既有裁切例外（说明理由），浮层钳制真实 viewport；缩放/DPI/系统字体不依赖特定机器。
- 交互：简单 tooltip 非交互、complex popover/dialog 可交互；保持原触发方式和 pin。只对真正 modal 建立合适 focus trap，关闭回焦至存活触发器，destroy 后不抢宿主焦点；非 modal 不阻挡宿主键盘。Tab/Shift+Tab、Enter/Space、ESC、箭头键、拖拽键盘等按控件语义，嵌套 ESC 先关最内层。遵守 `prefers-reduced-motion`，不加常驻动效。对比度按实际 computed 前景/背景（普通文本 4.5:1、必要非文本/大文本 3:1 作为目标，宿主/既有特殊状态不硬改阈值，低对比问题记录并修复能控制部分）；颜色非唯一信息。
- 数字格式化用黄金样本比较各端现有输出和语义；零、负值（仅合法）、NaN/null/Infinity、未知/过期、真实/估算、K/万、单位精度/币种、极大值/长名、英文/中文，数据语义不变；不得为美观把未知补零、把预计当实际或对不同时区数据错误合并。
- 图表：保留时间窗口和数据聚合、模型固定色与档位、不丢数值；统一轴线/网格/label/legend/hover 视觉原语、数值可达、无数据与真实 0、稀疏/密集适配、悬停不裁剪、键盘可访问。不要替换核心算法或引图表库。颜色变化限非业务视觉层。

## 3. 自动化矩阵（分层覆盖，不要求笛卡尔积）

Tier A 每期必测：当期改变的所有 UI 表面 + 共享组件的代表消费者；基线和候选使用同一宿主版本、相同窗口/主题/缩放/固定脱敏 fixtures。同一真实宿主中的宽/窄、深/浅、正常/空态/长值至少 pairwise；高风险专属契约逐条测试。Tier B 全量自动化：所有现有 check_all 用例，新增契约与图形布局断言、移动正式/调试构建一致；独立 Web/WorkBuddy 夹具与实际环境按能力运行。Tier C 跨平台最终覆盖：Windows/macOS（主要支持），Linux 只声明实际验证环境，远控真实浏览器、不同 ZCode 版本、WorkBuddy；未提供环境明示未验证，不得称全平台通过。

| 维度 | 最少覆盖 |
|---|---|
| 宿主与渲染 | 真实目标 ZCode Electron（当前实际版本和 generation）；Context/Insights；WorkBuddy；移动远控；非关键缺设备标 PARTIAL |
| 主题与密度 | 深/浅/切换，宿主字号至少默认与放大/缩小；in-card/pill/compact/topbar 可用形态，A/B/C 皮肤 |
| 宽度 | 360/680/800/1280 CSS px 代表窗口；实际卡宽 359/360/439/440/full 容差边缘；额度/Git/资源顶部迟滞、侧栏/分屏/长模型名；目标环境极窄可达宽度 |
| 语言与数据 | zh-CN/en、K/万、超长中英文/数字，0/null/NaN/缺失/过期/估算，单/多模型、零/少/大量样本 |
| 交互与生命周期 | hover/click 设置、devKeepTip、子代理 pinned、嵌套菜单、外点/ESC/回焦、键盘、滚动位置、主题切换、pane 切换、重挂/热更新、关闭、真实指针伪 leave |
| 安全与回归 | XSS 转义、密钥/历史文本不泄漏、匿名远控绑定、原生菜单不被覆盖、宿主 DOM/设置不被改变 |
| 性能 | idle/streaming/开浮层/切任务/多 pane/热重载/销毁；监听器、定时器、DOM、CPU、帧/主线程长任务、内存及构建体积 |

每个实际 case 输出 machine-readable row：`case_id, phase, surface, baseline_sha, head_sha, host_version, renderer_gen, os, viewport, container, scale, theme, locale, fixture_id, method, status, assertions, evidence, skip_reason`。状态限定 PASS/FAIL/BLOCKED/SKIP/N/A；证据必须可定位。N/A 是功能不存在的可证事实，SKIP 是环境或已有允许条件，二者均不是 PASS。必需且改动影响的场景 FAIL/BLOCKED/SKIP 阻止自动合并（只有用户明确批准替代验收才可调整）。

## 4. 每期门禁

| 阶段 | 不能省略的行为与视觉门禁 |
|---|---|
| 0 | 未修改基线的实机入口确认、宿主/远程/规则核对、静态/体积/性能基线；全量测试结果（既有失败独立记录） |
| 1 | 主题/图标/样式隔离、既有各色阈值不变、所有层级和原生菜单/弹框重叠、热重载/旧代清理、各端 Token 契约与扫描器反绕过 |
| 2 | 真实 pointer hover/click/pin/devKeepTip、多 pane/resize/外点/ESC、统计卡宽度与 grow-up、速度 V3 图表各范围/模型筛选/热力、WorkBuddy/扩展/移动数据格式与独立能力、生命周期/监听预算 |
| 3 | 所有 Chip 特殊尺寸与优先级/迟滞、设置焦点/滚动/表单事务、现有记录弹框筛选分页/三态/长文本/转义、原生控件交互、资源皮肤、移动复用 |
| 4 | UI Lab 与生产原语同源、完整视觉矩阵（按可达环境）、图像/语义/几何回归脚本、规则固化与分发验证、四期差异综合 review |

## 5. 截图与性能验收方法

- 优先复用 `renderer_live_check.cjs`、`scripts/deploy_hot.py`、`scripts/hot_evidence.cjs`、`scripts/resmon_live_accept.cjs`、`scripts/resmon_fixture_accept.sh` 等已存在框架，执行前读使用契约；不虚构 CLI 参数，不打开不安全 CDP 端口。真实运行实例须先识别目标 pane/窗口与实际加载文件/hash，确认 generation，取前后图和 computed styles/rect/ARIA，真实指针复现悬停；无头 Chromium/HTML fixture/合成事件只能提供补充证据，不称真机。修改前先取同场景基线，每一期独立验收，不等 Phase 4 才测。
- 可复现视觉对比：固定脱敏 fixture、相同版本/窗口/DPI/字体，冻结或遮罩时间/动态数值/动画（仅截图区域，不隐藏关键 UI）；将截图与 DOM 几何/可访问性/样式断言配对。基线绑定 SHA、宿主版本、平台、场景。若新增像素差异工具，使用现有或开发期零依赖能力，可在隔离环境选已有图像工具；记录尺寸、比较算法、遮罩和阈值，阈值按重复基线噪声校准并锁定，不随失败改大；有意设计变更要逐图解释/审批后生成新基线。仅截图不同不能证明 bug，仅几何通过也不能证明视觉一致。无法执行像素比对时明确标记待验收，不假装有基线。
- 几何断言：状态栏和宿主操作不互挤，Chip 同类基线/中心对齐；统计卡边界、横向溢出、footer、滚动区、可达完整值；菜单/弹框/子浮层不错误遮挡；响应断点可达与迟滞。采用实际 contract 容差与 CSS px；无历史预算的新断言先在基线校准，不能全局强行统一像素。
- 性能对比：同宿主/设备/数据/场景，warm-up 后至少 5 次相同脚本，记录 median 与 p95/采样范围和波动，区分 idle/streaming/切任务/开关浮层/销毁；不以 OS 总 CPU 单点替代插件主线程证据。复用 perf-lag 规则、resmon sampler/leak 工具；既有预算优先。建议以可重复基线噪声为容差，若无明确预算，默认超过基线 10% 且高于噪声的持续 CPU/耗时/长任务或内存增长为待定位阻断信号（该比例是建议的筛查阈值，不是项目既有 SLA；Phase 0 在不放宽原规则前提下记录实际判定）。零新增常驻计时器/监听预算不退化，反复 20 次开关/重挂后无持续增长、无旧代样式/DOM 残留。证据不足不得宣称性能持平。
- 体积：相同构建方式记录 `overlay.js` 原始字节与可选压缩字节、各端/移动包变化；不要为达标删业务。超基线必须有具体组件或生成物解释，优先去重；超现行预算或无解释增长阻断，审查后记录合理增量。

## 6. 视觉证据与隐私

只截插件区域、使用测试/脱敏数据、日志不输出真实 API Key/Prompt/项目路径/账号；不向第三方上传用户截图。保留可复现的脱敏证据到本任务目录；PR 中可写路径/摘要，若确需公开截图按 repo-workflow 的 screenshot prerelease 规则且另有明确授权，不改变 latest Release。不得提交未经审查的截图或原始 app.asar。
