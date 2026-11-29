# 03 · zcode-lagfix 深度融合规格

## 来源与范围

上游 `ck-ys/zcode-lagfix`，参考 SHA `520b224f746583808b5f183ef4b6c990cbea024a`，README/manifest 标注 v0.4.5。核对最新可用源码与参考提交差异。MIT License，Copyright (c) 2026 ck-ys；目标项目 MIT Copyright (c) 2026 xhwx。实际移植时完整保留上游 copyright + MIT 许可文本、目标原版权，新增 THIRD_PARTY_NOTICES.md 与源码来源表，README 致谢。此设计包未复制上游实现代码，不是 lagfix 分发包。

必须阅读 `lagfix-observe.js`（核心）、`lagfix-main.cjs`（加载、日志、采集泵）、`lagfix_report.py`（诊断）、`patch_install.py`、`install_monitor.py`、`commands/lagfix.md`、`hooks/session-start.py`、`docs/specs/*`、`docs/releases/*`、`tests/observe_smoke.mjs`、`tests/report_session_diag.py`、`tests/log_budget.mjs`、`tests/peer_gate.py`、`tests/probe_latency.py`、`tools/lagfix-probe.py`。在独立参考目录阅读，不运行上游安装器。迁移算法、守卫、测试；不迁移独立固定角标、安装器、后台收尾器、更新器或设置框架。宿主 4.x 的 DOM/store/分页契约必须重新验证，不将老选择器或固定返回值当通用契约。上游 Windows/macOS，Linux 未验证。当前目标项目已有 perf-lag-reduction，甚至引用上游 T1 数据；不得重复治理。

## 1. 全部观测与归因能力（默认只读，除实验）

| 功能 | 采集 / 口径 | 验收重点 |
|---|---|---|
| 帧间隔 | rAF 真实 30s 滚动窗，P50/P95/mean/max/n，attach/切会话以来max单列 | 60/120/144/240Hz；有界ring且真实时间窗，后台/sleep不误判，禁用/热换无双rAF |
| 提交速率 | 可信 pane `data-projection-seq` 变化，通知/补发计数分别统计 | 同值不计，提交≠帧率；不读消息 |
| Long Task | PerformanceObserver longtask ≥50ms，次数、最长、总阻塞时长 | capability，不能用帧模拟 |
| LoAF | long-animation-frame ≥100ms，脚本basename、时长、强制布局、前5脚本、最近10事件 | host renderer ≠ guest；脚本路径脱敏 |
| LoAF上下文 | 距 notify/flush/scroll/commit 时差、paneOpen/panelQuiet | 时间相关分类，不等于因果 |
| DOM/Heap | 低频 DOM/turn 计数、JS Heap（支持时） | 不每帧遍历、不当独占内存 |
| 滚动 | 滚动后200ms帧P95/max，事件计数、dom/turn、loadOlder | 排除插件自身UI，选择器不匹配单列 |
| 输入 | keydown→下一rAF P95/max/n，中文IME | 代理值，不读取按键/文本，不阻止事件 |
| 多会话 | window+pane+匿名sid，有界5桶参考，visible/提交/DOM/turn/滚动 | draft迁移，隐藏pane，分屏共享，不能独占归属窗口帧 |
| loadOlder | 最近10次：结算、前后rows.window长度、增量、耗时、触发 | resolve ≠ 加载成功；无变化单列；启发式触发 |
| 侧栏 | 开合/宽度/次数/开合P95/max/guardHits | 真实侧栏结构，不猜选择器 |
| 回前台 | hiddenMs/sinceVisibleMs/frames/flushes/guardHits | document.hidden、hasFocus、BrowserWindow focus 分开 |
| 会话切换 | 2s帧P95，30s补页次数/行数/耗时/LoAF/布局、DOM/turn差 | 最近10次，真实切换，不能把重挂/draft误算；按窗口 |
| 浏览器面板 v0.4.5 | 只检测选中的 browser-use 或人类浏览器tab guest，focus/pane/refocus/switch | 未选中或其他webview不计，不读src/URL/标题/页面/历史 |
| 第三方定时器 T1 | 实验默认关；setTimeout/setInterval 同步回调≥50ms，回调名/原定间隔/basename:line:col，最近10条 | 不改调度、参数、返回/异常/clear语义；字符串/未知包装放行；不重复归因自有任务；关闭恢复 |
| 插件内部任务（融合增强） | 直接插桩 bridgeTick/heavy/coordinator/track/flush/采集/IPC/Tooltip | 墙钟耗时、次数、均值/P95/max；不等同CPU；不与T1重复 |
| 滚动锚点（新增候选） | 可选只读 scrollTop 异常位移、补页前后锚点差 | 默认关，不读正文、不强制滚动、不伪造上游已实现 |

浏览器归因规则：稳定组=选中guest、面板打开、文档有焦点、距回前台>3s，且该样本归因开启；同窗口真实切换后30s候选排除。回前台组≤3s，无焦点独立，未知/旧样本/null不可视为false；未检测guest不说明无卡顿。P95为最近30s窗口，3秒排除只针对采样时间、仍可能包含之前尖峰；LoAF本采样周期，不能确定 guest 内部 JS。多窗口汇总说明样本混合，优先按窗过滤。采用真正时间窗，而不是固定帧数伪装30s；高刷环容量按支持范围设计。冻结期间Renderer无法刷新UI，恢复后呈现测得停顿。六档文字参考 FRAME_TIERS；颜色默认50/100ms统一阈值，历史峰只取近30秒；无有效帧不宣称流畅。frame P95 与系统 CPU 高低不等价。

## 2. 九项常规宿主性能保护

默认 **仅观测**，新增宿主行为不接管；原插件的性能治理不受影响。均衡仅在真实宿主通过安全性与收益验收后纳入常规项；大历史保护涉及目录语义，需显式选择。自定义逐项开关。参考参数不是当前宿主已确认值。

| ID / 上游键 | 规则 | 代价 / 约束 |
|---|---|---|
| throttle / throttleOn | 仅已验证的一参渲染 subscribe(listener)；120ms 默认（30–1000）；按 store 窗口 trailing 必达 | selector/未知签名直通；不改 store、消息、工具、顺序；插件统计用原通知旁路或安全统一策略，不能叠固定节流 |
| adaptive / adaptiveOn | 有效帧P95≥80/150ms时参考下限200/300ms，恢复迟滞 | 依赖 throttle+有效观测，不以过期数据自动降频 |
| switchGuard / switchGuardOn | 真实切换后10s参考250ms下限 | 不延迟身份、不显示旧会话 |
| hidden / hiddenSkipOn | 后台约1s一次，回前台补发 | 不暂停agent/网络/终态统计 |
| bigSession / bigSessionOn | ≥800行且部分已载，只拦安全自动 loadAllOlder；验证宿主 not-enough-queries 及重试契约 | 导航可能不完整；分享、导出、搜索、明确手动全载等必须放行；关闭后安全恢复，不能突发补拉 |
| mask / maskOffOnScroll | 滚动中仅消息层 mask-image，停滚约180ms恢复 | 不改布局/滚动位置，CSS选择器验证 |
| paneSwitch / paneSwitchGuardOn | 开合420ms窗口抑制经验证的过渡、mask、非必要布局测量 | 可能无开合动画；不影响其他组件 |
| paneHold / paneHoldOn | 面板常开参考300ms通知下限，轻量减少mask/几何计算 | 不移植原角标定位；不拦guest/终端/预览 |
| refocus / refocusGuardOn | 120ms合并后台积压，700ms参考400ms下限 | 不重复补发、不遮挡首屏、不丢焦点、再次hidden正确取消 |

同层策略合并取兼容最大下限（明确优先级/恢复），不串联多个 timeout；后台/回前台和手动配置的上界要明确。已有 turn-stats `subscribeStore` 处理成本<8ms同步、≥8ms合并至最新状态（以当前规则为准），不能被统一120ms粗暴替代。原缓存通知失效语义、短轮终态、工具/子代理/速度统计、取消/异常全部回归；不能保障则关闭宿主包装。`subscribe` 新增与移除、React重订阅、宿主替换、尾随最终、异常、旧 generation 必测。观察关闭后依赖帧数据的保护暂停；用户总关撤全部新增补丁，保留原插件优化。

## 3. 四项实验缓解 + T1（默认关）

- `loadOlderPaceOn` 大会话翻页降频：>3000行且近期滚动自动触发，参考间隔600ms，首调/挂载初5秒/明确其他调用豁免；记录 allowed/skipped 与全天累计。用户停在触发区可能需再滚；不可永久丢分页，不造成长期空白。必须验证当前宿主触发判定。
- `turnContentVisOn` 长回合渲染减负：content-visibility等仅作用屏外、非生成、适合的turn行块，高度占位，不改 DOM 消息内容，不折叠/隐藏信息；搜索、选择、复制、键盘、无障碍、锚点必测。
- `panelQuietOn` 面板进一步合并：依赖面板保护与通知合并，参考300→400ms；不复制旧角标3s定位。常开+长会话+滚动A/B。
- `switchBackfillPageOn` 切换后大页补页：真实切换后30s，无参loadOlder且≤3000行，参考60→120；显式传参/draft/超窗/超过阈值原样；先判断降频是否放行再决定请求页大小，与观测共用唯一loadOlder包装器；保留this/Promise/异常/加载状态，不改顺序、不跳行、不缓存。收益按每1000实际新增行归一化。
- `timerDiagOn` 第三方定时器只读实验：详见上表，未知包装身份则暂停。自身插桩使用原有调度，避免互相归因。

`loadOlderPageLimitOn` 上游 v0.4.3 已退役（通用固定200行/自适应旧实验）；**不重新引入**，旧报告仅注明历史已退役。上游尚未解决 guest内部、宿主每次补页全量过滤、切换瞬间秒级帧、画面跳动；不得宣传为已修复。未验证或收益不足的实验保持关闭/不可用，不通过更改数据口径达标。

## 4. Patch Registry 与共存

注册 patchId/owner/generation/targetIdentity/originalReference/wrappedReference/requestedEnabled/appliedState/reason/appliedAt/restore；目标为验证过的具体实例，禁止未知原型。install前检查宿主接口与引用；关闭/热重载/导航/销毁/宿主替换时，只在 current===ownedWrapper 才恢复原引用，旧闭包通过 generation 直通/失效；清理 pending、listener、observer、rAF、CSS、临时属性。恢复必要尾随通知，已解除订阅不再回调。自禁用只变运行态，不永久覆盖用户配置。`loadOlder` 只观测也需检查包装所有权。

外部 `zcode-lagfix`：登记/asar marker/`window.__lagfixObs`/实际方法包装/待安装状态联合检测，未知时 fail closed；资源监控独立运行，新增宿主补丁暂停，不重复高开销观察器及定时器包装，不调用外部 off、不删除配置/日志、不自动卸载。用户明确授权导入白名单配置 → 显示映射/风险 → 用户安全停用/卸载旧插件（完全退出必要时）→ 核实原补丁不接管 → 用户显式启用本插件且通过能力检查。现有安装器单事务处理 asar，保留别的插件标记/锁/待收尾；遇外部 pending 避免覆盖，按实际 fingerprint 重打/失败保留原状。

## 5. 旧配置完整迁移表

读取 `lagfix.settings.v1` 或用户授权的 settings.json，严格验证布尔/枚举/范围，不导入无关字段，不自动开启宿主补丁。

| 上游字段 | 目标映射 | 上游默认（参考） |
|---|---|---|
| observe | 只读性能观测 | true |
| throttleOn / throttleMs | 渲染通知合并 / 基础窗口 | true /120 |
| adaptiveOn / switchGuardOn / hiddenSkipOn / bigSessionOn | 4项常规保护 | true |
| scrollDiagOn / sessionDiagOn / inputLagOn | 滚动/多会话/输入 | true |
| maskOffOnScroll | 滚动遮罩 | true |
| paneDiagOn | 侧栏回前台归因（含浏览器归因） | true |
| paneSwitchGuardOn / paneHoldOn / refocusGuardOn | 3项保护 | true |
| lafDiagOn / lafCtxOn | LoAF/上下文 | true |
| loadOlderPaceOn / turnContentVisOn / panelQuietOn | 3项实验 | false |
| timerDiagOn | T1实验观测 | false |
| switchDiagOn | 会话切换归因 | true |
| switchBackfillPageOn | 切换后大页补页 | false |
| logMaxMB / warnMs / badMs / collectSec | 预算/阈值/周期 | 50/50/100/5 |
| badgeText / badgeMode | 旧角标语义，提示适配不覆盖A/B/C | true/simple |
| autoUpdateCheckOn / lagfix.update.v1 | 不导入为自动联网，复用目标更新器 | false |
| loadOlderPageLimitOn / badgeVisible | 已退役，不恢复 | — |

## 6. 日志、报告、维护、诊断闭环

默认持久诊断日志关，最近15min内存趋势和有界事件。用户启用后建议50MB（20/50/100/200）、每文件5MB轮转、14天；仅本插件白名单日志、真实日期、普通文件、根目录非symlink/Junction，删除前lstat复核身份/大小，活动日志与最近10min写入不删，异常宁可超额。绝不删宿主DB、项目文件、其他插件日志。脱敏匿名window/pane/session，脚本basename及行列号；不读/写正文、按键字符、工具参数、API key、Cookie、URL、完整路径；导出前审查/脱敏预览，无遥测。既有目标项目用量DB只读不变。报告格式可参考 `lagfix_report.py`，状态分未注入/已注入未采样/有效/暂停/不兼容，按窗口/时间/场景过滤。

报告包含：环境/版本/能力、11指标及质量、帧/提交/长任务/LoAF、滚动/输入/DOM/Heap、多会话/补页/切换/侧栏/回前台/browser、T1/自有慢任务、补丁请求与生效状态、性能关联事件、资源监控自身开销、A/B及限制。事件关联显示资源样本时间差，不能用较旧CPU样本证明瞬时卡顿根因。只输出观察事实、相关指标、候选解释、证据不足与排查方向，不给虚构概率。

可新增 `/resource-monitor report|status|benchmark|restore`，按现有命令规范与冲突检查，不接管外部 `/lagfix`。Windows 外部 WM_NULL 探针为手动、有超时/取消、无注入/不读窗口内容，独立于rAF；macOS/Linux该方法不适用。不迁移常驻置顶窗。更新、重启提醒复用目标插件；未经授权不自动重启。验收门禁见 05。
