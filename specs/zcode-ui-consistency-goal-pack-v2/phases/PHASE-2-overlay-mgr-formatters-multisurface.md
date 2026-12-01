# Phase 2：浮层/统计原语、格式化、多端及图表一致性（PR 2）

分支建议 `ui/phase2-overlay-mgr-formatters-multisurface-<run>`；Phase 1 远端合入且检查点通过。范围较大，按子波次逐类迁移，保留单 PR 屏障；若审计发现不安全的巨大改动，缩小为已验证的共性并列剩余债务，关键目标未达则阻断，不假完成。

## Waves

- R：A05 画现有浮层状态/所有权/监听图（01/06/07/08/10/11、资源与 V3 的实际入口），A06 核实多端格式 golden 与运行模式，A07 核查速度 V3/资源图表规格；主控更新 spec 和精确锁表。
- W1：A05 独占 `00-ui-b-primitives.js` 定义 overlay/统计基础原语；A06 先完成纯格式化 golden 与 API，若同文件则与 A05 串行或在经核验的独立 `00-ui-c-formatters.js` 实施（依赖排序需验证）；接口冻结后才消费。
- W2：A06 独占两个 extension 文件及 `wb-overlay.cjs`（明确测试 owner），多端移动构建/远控测试另行指定；A05 逐类迁移 01、07、08、10 中经审计确认的调用点；A07 可在互斥的 04-speed-v3-* 分片准备图表迁移，资源 tooltip 文件与 A05 协调排到后波次。06 共享样式最后由唯一写者收口。主控只在冻结后同步副本和基线。
- W3：A07 消费已冻结统计/图表 token，迁移资源图表/tooltip 中共性；A05 对未迁移浮层查漏补缺，冲突文件串行；A09/A10 逐类对比。主控按 02 集成、全量门禁。

## 交付

### A. 渐进式 Overlay Manager 与统计 Pattern

不是新建一个抢占所有宿主浮层的全局管理器。先明确 document-level 共享资源与 instance-level owner，定义注册/定位/更新/关闭/销毁 API 与触发器、子浮层、focus/pin/keepalive 状态、回调/生命周期。适配现有入口，先一类低风险 tooltip，再统计、复杂菜单、资源；重用 `zuChipHoverArm`、`positionTip`、现有 scroll 监听及伪 mouseleave/桥接规则，保留 `zusage3.tipClick`、子代理 pinned、devKeepTip、grow-up、首击焦点防抵消、旧代 cleanup。不要重复注册或让 ESC/外点错误关闭其它 pane/宿主弹框。定位处理真实锚点、边界、滚动、视口/高宽、方向，keepTop/底边固定按现有契约；局部子浮层不被裁剪，不新增 ResizeObserver/scroll/resize 监听。

公共标题/指标/Tab/分组/表格/进度条/空错加载/宽度语义采用已有结构渐进抽象；复用现有 `statKpi`、`statModelsTable` 等，优先提取重复样式，不把独有业务卡套统一模板导致信息丢失。保留本轮540、会话600、今日600、项目760、工具450、子代理680及其他实际尺寸/选择器/断点。新组件才使用 XS240/S320/M450/L680/XL760 默认档（可扩展 540/600 或按用途命名），不以这些档位强制迁移；高度和允许滚动行为从现有规格继承。

### B. 公共 Formatters 与多端契约

将已有格式函数做兼容 wrapper/纯函数，保持返回和未知值语义、既有 locale/currency/unit/settings。黄金测试覆盖 03。真实值、估算、无数据、0、stale/partial、首字延迟/耗时、速率档位以原始数值判断；不改统计算法、协议或源字段。对 Context/Insights、WorkBuddy 独立适配主题 token/字号、数字、图标、可用控件与 chart 样式；不要假装各端能力/字段相同。验证每个实际运行上下文无需外部脚本；生成器/嵌入片段及分发契约同源，或适配器与 golden 漂移测试。移动复用桌面产物，构建两个变体至临时目录并校验一致；回归 target binding、空态、过期、匿名化与配置能力。不得改移动发布版本或提交 dist。

### C. 图表一致性（补齐原包遗漏）

统一非业务样式的 axis/grid/label/legend/hover/focus/tooltip/进度轨道、圆角和字号适配；现有 V3 分片（`04-speed-v3-core/charts/heat/view/wire.js` 按真实命名核对）及资源/扩展/WorkBuddy 的图表均纳入 inventory。保留原始数值和颜色、时间选择/月份导航、模型多选、搜索、模型色映射、低数据量热力图压缩、数值显示条件和完整值可达。不得重新实现聚合/速度算法；缺 token 不补 0；不要新增图表运行库或扩大 DOM 更新频率。将 03 的图表测试覆盖最近/今天/近7天/本月/全部、空/少/密集、多模型与长名称、窄屏/主题/键盘/hover、筛选后状态。

## Gate 2

逐类真实 pointer 与键盘测试（非单纯合成事件），宽度/层级/锚点、pin/click/devKeepTip、子菜单、多 pane/cleanup 和性能监听预算；所有受影响图表及两扩展、WorkBuddy、移动构建/安全语义测试；多端格式 golden、静态棘轮、全量同步和 check_all。缺关键宿主/未覆盖消费者阻止自动合并；其他环境明示。按 02 合并。
