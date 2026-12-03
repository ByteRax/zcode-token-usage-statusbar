# 只读性能观测（perf-observe）

渲染端只读观测分域规格。总规格见 [resource-performance-center.md](resource-performance-center.md)，冻结接口见 [resource-center-interfaces.md](resource-center-interfaces.md)（§B.5 的函数名与接线以它为准）；分域验收以本文 §H 与自动化回归为准。观测全部发生在渲染进程，**不进 IPC、不发遥测、不新增 CDP**；数据经 `zuRcStorePublish`（样本）与 `zuRcStoreEventPush`（事件时间线）入渲染端共享 store；状态/实验标签等 HTML 类名前缀 `zu-perf-`。

## §A 总开关与观测键

- 入口五函数照冻结接口 §B.5：
  - `zuPerfStart(opts)`——幂等；`opts = { collectSec, warnMs, badMs, observations: {…16 键} }`；装 observer/rAF/监听/hook。
  - `zuPerfStop()`——幂等；disconnect observer、`rafGen++` 断链、解绑全部监听、清 ring；`zuPerfStop` 后无自续链。
  - `zuPerfSync()`——读 `zuRcCfg()` 与总开关决定 start/stop；由 `zuRcSyncModules()` 调用，触发点有两个：帧到达与 600ms 对账拍（配置签名未变即返回，见冻结接口 §B.2）——总开关一关就不再有帧，没有对账拍兜底时观测停不掉。
  - `zuPerfSnapshot()`——纯数据快照；明细环未变化发 `[]`（version key）；「不支持/未检测/异常」为 null 并带 `supported/lost/detected` 位，绝不伪造 0。
  - `zuPerfMark(name, ms)`——插件自身任务插桩；永不抛。
- 总门：`cfg.enabled`（资源中心总开关，`zuRcMasterOn()`；2026-11-29 起与状态条「系统状态」格的开关 `state.show.sysmon` 分开）＋ `cfg.observe`（默认 true）；任一关闭即 `zuPerfStop`，依赖实时观测的保护（adaptive）随之暂停。聚合周期 `collectSec ∈ 1|3|5|10|30`（默认 5）；帧统计窗口恒为真实 30 秒，与聚合周期无关。
- **16 个观测键**（`cfg.observations`，默认 `frame longtask laf lafCtx dom scroll input session older switch pane browser internal jump` 开、`timer` `anchor` 关）：`frame` 帧间隔、`longtask` 主线程长任务、`laf` 长帧来源、`lafCtx` 长帧上下文、`dom` DOM/Heap、`scroll` 滚动、`input` 输入、`session` 多会话、`older` 补页、`switch` 会话切换、`pane` 侧栏与回前台、`browser` 浏览器面板、`internal` 插件任务插桩、`jump` 画面跳动与左栏（v0.4.6，只读）、`timer` 第三方定时器（实验）、`anchor` 滚动锚点（实验）。
- 结构约束：每 Renderer 至多**一条** PerformanceObserver（同实例两次 `observe`：`longtask` 与 `long-animation-frame`；capability 探测延迟首 observe＋try/catch，未知 type 抛错即 `supported=0`）、至多**一条** rAF 链（`rafGen` 代际防双链，旧回调 `gen` 失配自灭，防「隐藏窗口＋关/开观测」双链）。
- 移动远控页（`window.__zusageMobileMode`）不起观测器；定时器/监听/observer 全部登记进 `zuPerfStop()`；异步回调入口一律 `stale()` 自卫。

## §B 逐观测器口径

> 本节（含 §C 档位与 §E 字段）的算法与常量移植自 ck-ys/zcode-lagfix（MIT，Copyright (c) 2026 ck-ys），实现为本项目独立代码；常量为参考值，宿主契约失配时按 §D fail-closed。

- **帧间隔**（`frame`）：
  - 单条 rAF 自续链；`document.hidden` 时不采样并清 `rafLast`（后台/睡眠不算长帧，恢复重建基线）。
  - **空载退避**（2026-11-30 空载治理；2026-12-04 消费面收窄）：帧链没有消费者且最近 `ZU_PERF_RAF_IDLE_MS`（5s）无任何交互时不排帧——退避条件 = 观测到的交互信号全静默（滚动 `lastScrollAt`、投影提交 `lastCommitAt`、会话切换 `lastSwitchAt` 均超过 5s，无输入待结算 `input.pendingAt`、无面板/回前台/切换帧窗在途）**且** `zuPerfFramesWanted()` 为假。逐帧数据的真实消费面（2026-12-04 起）：顶栏启用 `performance` 指标、Tooltip 打开（`zuRcTipIsOpen`）、⚙ 设置面板打开（`.zusage-panel.zu-settings.open` 在场）；**`cfg.patches` 不再算消费方**——补丁全部吃 LoAF/longtask 事件（storm/adaptive/T1 均经 PerformanceObserver 回调）与自有插桩，没有一个读帧环或逐帧序列（2026-12-04 全量核对 `05-perf-patches.js` 的 `zuPerf*` 触点），把「任一补丁开」当消费方会让补丁用户在静止期白跑 60Hz 帧链（真机 profile 0.57–0.69% 主线程）。配置读不到 `metrics` 键的切片沙箱仍按「有人消费」处理，不因读不到而停摆。交互（scroll / keydown / MO 的 seq 或 sid 变化）、切回可见、Tooltip 开合（帧到达的 store 通知最快下一帧；门面 600ms 对账拍盯 `zuRcTipIsOpen` 翻转沿，打开后 ≤600ms 恢复帧链）或采集拍兜底都会重查退避条件并在不成立时立即恢复；恢复首帧只重建基线（`rafLast=0`），退避时长绝不冒充长帧。退避期无人消费帧统计，`performance:electron` 样本按采集拍如实发布 `loading`；快照判定沿用「无帧 + 无提交 = 空闲」。rAF 回调因此从常驻 60/120Hz 降到空载趋近 0（每个采集周期至多一次兜底唤醒）。
  - 真实 30s 时间窗（`now−t ≤ 30000`）过滤，帧环为**双 `Float64Array` 定长环形**（`frameT`/`frameMs`，2026-11-30 起零每帧对象分配），上限 7200 样本（30s×240Hz，覆盖 plans/05 P01 的 240Hz；滚动 / 输入 / 提交环 3600、桶环 512 仍为对象环）；不用固定帧数伪装 30s。
  - **排帧回调零每帧分配**（2026-12-04）：`requestAnimationFrame` 的回调是模块级稳定函数（`zuPerfRafFire`），不再每帧新建闭包；排帧代际记在模块级 `zuPerfRafScheduledGen`，回调先比代际再清句柄——旧代迟到回调不动新链句柄，语义与原「句柄比对」一致。
  - 输出 P50/P95/mean/max/n 与「attach/切会话以来最长帧」单列；停顿 >500ms 单列判定（§C）。
- **投影提交**（并入 `frame` 口径呈现）：
  - 主信号是 store 通知——`turn-stats.js` 的 `subscribeStore` 的 `update()` 顶部调用 `window.__zuPerfNotify`（集成者添加，冻结接口 §B.5；设计包曾提 `options.onNotify` 注入缝，未采）。
  - 回调只做时间戳赋值与计数（µs 级）；同值不计由 store「仅状态变化才通知」语义保证，若实测存在同值重发才补去重，且不为此多读 `getState()`。
  - 间隔 `0<iv<60000` 入环；输出 `commit{p50,p95,n}` 与 allTimeMax 单列；提交≠帧率。
- **Long Task**（`longtask`）：`longtask` ≥50ms；仅周期计数＋最长＋总阻塞时长，无环；不支持则静默跳过，**不能用帧数据模拟**。
- **LoAF 与上下文**（`laf`/`lafCtx`）：
  - `long-animation-frame` ≥100ms；明细 FIFO ≤10 条 `{t, ms, styleMs, scripts[], fn, type, preMs, renderMs}`——`styleMs`=各脚本 `forcedStyleAndLayoutDuration` 求和，scripts 取 `sourceURL` basename、invoker 截 120 字符、按耗时降序截前 5；v0.4.6 起补最贵脚本的函数名 `fn`（截 64）、触发类型 `type`（截 24），以及 `preMs`（帧起点→样式/布局开始）、`renderMs`（样式/布局→帧结束），`styleAndLayoutStart` 缺失/≤0/晚于帧结束时两段为 null（不猜）。
  - **周期计数是采集拍口径**（2026-12-04 起 snapshot 带累计）：`laf.count`/`laf.max`（同 `longtask.count/max/totalMs`）每个采集拍清零；快照新增 `laf.sinceStart` / `longTask.sinceStart` = 自本次 `zuPerfStart` 挂载以来的累计 `{count, max}`（longtask 另含 `totalMs`），只增不清、随 stop/start 重置。报告同时呈现「本周期」与「以来累计」两种口径，不再让「Long Task 0 次」与事件时间线自相矛盾。
  - 上下文查表：`LAF_CTX_WINDOW_MS=1000`；对每条长帧取与最近 notify/flush/scroll/commit 的时差——信号在帧开始前=`round(start−ts)`、帧内（含帧首）=0、帧后/未发生=null；同 lag 取更早，完全同毫秒按 flush→notify→scroll。
  - 输出 `src`＋`since*` 字段与周期计数；时间相关分类，不等于因果。
- **DOM/Heap**（`dom`）：
  - 全局 DOM 计数每 60s 低频（全量计数本身是可观测成本；单次成本 >5ms 自动维持 60s 档）；`domPeak` 取 30s 峰值窗。
  - heap=`performance.memory.usedJSHeapSize`（不支持为 null，不当独占内存）；per-turn 计数走宿主 turn 单元标记，失配记 null。
- **滚动**（`scroll`）：
  - `scroll` capture 监听（scroll 不冒泡）；只在滚动后 200ms（`SCROLL_HOLD_MS`）内的 rAF 帧入 `scrollRing`。
  - 输出滚动窗 P95/max、周期 `events/anyEvents`、`mismatch`（有人滚但选择器未命中 → 单列「选择器失配」，不与「没人滚」混淆）。
  - 插件自身 UI（closest 自身根）排除；非时间线滚动只在会话 pane 子树或 document 级计 `anyEvents`。
- **输入代理**（`input`）：
  - `keydown` capture 只认 composer 输入面选择器；只记 `performance.now()` 时间戳，**不读按键字符/文本**、不阻止事件；连按只记第一个（最坏等待）；采样链未启动不记。
  - rAF 链里 `lag=round(t−inputPendingAt)`，0 也有效、≥60s 丢弃；输出 P95/max/samples；中文 IME 不读 key，合成中间态天然只计时间。
- **多会话 5 桶**（`session`）：
  - `querySelectorAll("[data-session-id]")` 同步 pane 集合；MO 只盯属性变化、目标集不变不重挂、`takeRecords` 补漏、同值属性重写不算活跃。
  - 有界 `SESSION_BUCKET_MAX=5`，LRU 按 `lastActive`（真实提交/滚动才更新，发现不算）；淘汰并列按 `firstSeenAt` 再按 sid 字典序；发现路径满 5 不建桶不淘汰（防抖动）；`draft`/空 sid 是占位不占名额。
  - 可见性=`checkVisibility`＋矩形非零；每桶 `{sid, visible, lastActive, frames, commitRate, mountedTurns, dom, scrollP95}`；分屏共享同一 renderer，帧值不能独占归属某 pane。
- **补页观测**（`older`）：
  - **空闲跳拍**（2026-11-30 空载治理）：距最近时间线滚动（`lastScrollAt`）与最近投影提交（`lastCommitAt`）都超过一个采集周期，且两者都已发生过（信号在场的差分观测才谈得上空闲——`frame` 观测关闭时 `lastCommitAt` 恒空，不跳）时，本拍跳过差分扫描（每拍一次全行 `querySelectorAll` + 逐行几何读取是采集拍最大的 DOM 成本）。基线（最小行 id / 锚行 / scrollTop）原样保留，恢复活动后的下一拍照常判差——时间线元素或所属会话在空闲期被换掉的情形由既有「基线作废」分支兜住，不误记。
  - 只读。项目桥包装层不转发 `loadOlder/loadAllOlder`（宿主契约），差分模式下观测侧拿不到 store 内部（`rows.window` / `state.loadingOlder`），只能看时间线 DOM。宿主时间线是视口虚拟列表（`@tanstack/react-virtual`，只渲染视口附近加缓冲的行；2026-11-29 真机：`scrollTop` 44511 时渲染出的首行在 34804px 处），**DOM 首行跟着视口走，不是已加载窗口的第一行**——「首行 `data-row-id` 变化 / 变小」本身证明不了补页，向上滚动同样会让首行 id 变小。
  - 差分口径一次补页要三件事同时成立，缺一不记：① 渲染出的行里出现了比上一拍更小的行 id；② 上一拍的「视口锚行」（视口顶下第一行）还在渲染；③ 锚行在滚动内容里的绝对位置下移了至少 16px（`ZU_PERF_OLDER_MIN_SHIFT_PX`）——用户滚动不改变这个位置，只有上方插入内容才会。切会话（时间线所属 pane 的 `data-session-id` 变了）、观测的时间线元素换了、行 id 不是数字串：基线作废、不记。宁可漏记：补页与滚动落在同一采集间隔内、补页太高把锚行挤出渲染区时不记。这是推断（q=`estimated`），事件带推断的插入高度 `px`，行数不可得。
  - 若 perf-patches §G 的包装可用，包装器每次真正调用原方法后上报 `zuPerfOlderWrapped({ t, mt, ms, ok, rowsBefore, rowsAfter, trigger })`，记最近 10 次——resolve 记 ok=true（行数无变化由 rows 前后体现，**resolve ≠ 加载成功**）、reject/同步异常记 ok=false 且原样重抛；pace 跳过（没碰原方法）的调用不上报。`rowsBefore` / `rowsAfter` 取 store 快照的已加载行数（`zuPatchReadLoadedRows`），读不到为 null。上报不改返回值：原 Promise 引用、this、异常对象原样。观测键 `older` 关着时包装器不做任何上报准备（`zuPerfOlderWanted`）。
  - trigger 分类：首调或距挂载 ≤5s=`initial`、距最近时间线滚动 ≤2s=`scroll`、否则 `unknown`（启发式触发单列）。**带显式参数的调用一律 `unknown`**（显式行为，不归进宿主自动补拉的桶）。滚动时刻只在 `pace` 补丁生效时才更新：只开 `backfill` 时滚动触发会记成 `unknown`。
  - 两种记录计入「切换后 30 秒补页次数」（`loN30s`）都按单调时钟判窗：差分记推断出的补页、包装只记 ok=true 的。
- **侧栏与回前台**（`pane`）：
  - 侧栏信号＝`aside[data-testid="sidebar"]` 宽度差分；上游 `[data-workspace-side-frame="true"]`＋aria-hidden 契约在当前宿主已失配，标记缺失即 `detected=false`，不猜选择器。
  - **宽度采样由 ResizeObserver 驱动**（2026-12-04 空载治理，此前每 250ms 轮询 `getBoundingClientRect().width`，真机 profile 0.43–0.57% 强制布局）：观测分片持有**一个** RO 实例（`s.paneRO`，归属观测器、`zuPerfStop` disconnect），盯当前侧栏元素；元素被宿主换掉（`!isConnected`）时下一采集拍重查选择器并重挂。宽度取 `entry.borderBoxSize[0].inlineSize`（与 `getBoundingClientRect().width` 同为 border-box 口径），缺席回退一次 rect 读取；差分阈值（>2px）、150ms 去重、800ms 帧窗语义不变。宿主无 `ResizeObserver`（切片沙箱 / 旧内核）时回退原 250ms 轮询（rAF 帧内 + 采集拍）。不新增全局 `resize` 监听。面板开合按钮（`terminal-toggle` / `side-pane-toggle`）按元素缓存（`isConnected` 失效才重查），每拍只读 `data-state` 属性（`getAttribute` 不触发布局）。
  - 开合双信号 150ms 去重、开合后 800ms 帧窗；输出 open/panelPx/switches/switchP95/guardHits。
  - 回前台＝`visibilitychange`＋window blur/focus，500ms 去重；`hiddenMs` 在 visible 时结算；800ms 帧窗；首次 focus（无前置 blur）不算回前台。
  - `hasFocus()` 与 `visibilityState` 分开呈现；他窗/他 app/guest 不可区分即三态化，未知样本丢弃、不视为 false。
- **会话切换**（`switch`）：
  - sid 变化两个入口（attach 重挂、MO 原地改 `data-session-id`），150ms 去重，A→B→A 往返合并为未切；draft/空 sid 不算真实切换。
  - 切后 2s 帧切片 live 累加、30s 长帧/补页/DOM/turn 差 live 累加；**冻结期间走缓存绝不扫 DOM**（切换瞬间 O(DOM) 扫描本身就是长任务），截断记 `settledEarly`。
  - switchRing ≤10；指纹未变发 `[]`；重挂/draft 不误算成切换；按窗口归因。
- **浏览器 guest**（`browser`）：
  - 只检测**选中的** browser-use 或人类浏览器 tab 的 guest 结构存在性（webview 元素 computed display 非 none）；1/0/null 三态：无 webview→0、检测异常→null（不回退 0）、未选中 tab 不计、其他 webview 不计。
  - **面板确认关闭时短路**（2026-11-30 空载治理）：本拍 `pane.panelOpen === 0`（terminal / side-pane toggle 的 data-state 都读到 closed，且 pane 采样排在 browser 探测之前）时跳过逐 webview 的可见性布局读取，按标记存在性回 0/null——面板关闭下不可能有可见 guest；与原口径的唯一差异是「面板关但 DOM 里仍挂着隐藏的 active webview」这一本就不可见形态从 1 收敛为 0（不可见即 0 本就语义正确）。`panelOpen` 为 null（开关缺失）不短路。消费面探测（本条与空载退避共用 `zuPerfFramesWanted`，含一次设置面板 DOM 查询）带 250ms 结果缓存，同一拍内多次 kick 只付一次探测。
  - 面板关闭时 guest 缺席是常态；未检测 guest 不说明无卡顿。**不读 src/URL/标题/页面内容/历史**。
  - 归因分组在报告侧：稳定组＝webview==1 且面板开且文档有焦点且距回前台 >3s 且距本窗真实切换 >30s；回前台组＝0≤sinceVisibleMs≤3s 不限浏览器；旧样本无字段明示不可判，不视为 false；LoAF 不能归 guest 内部 JS。
- **插件任务插桩**（`internal`）：`zuPerfMark(name, ms)` 落点为插件自身周期任务（bridgeTick、heavy、coordinator、track 实跑帧、flush 合并批尾部、Tooltip 构建、采集/IPC 回调），输出墙钟 `{count, mean, p95, max, ring(最近30s)}`；墙钟≠CPU；自有插桩走原调度并带 `__zuOwnTask` 标记，与 T1 互不重复归因。
- **T1 记录入口**（实验，`observations.timer`）：
  - 只观测字段——同步回调 ≥50ms 才记 `{t, ms, delay(原定间隔，无效为 0), kind, src(handler.name 截 80 或 anonymous), invoker(basename:line:col 截 120)}`，最近 10 条。
  - 自有栈与 `__zuOwnTask` 既不计次也不进明细；`timerSnapshot={supported, lost, epoch, count, max, detail}`。
  - 关/暂停/自禁用为 null；曾装后被宿主替换记 `lost`，与「没装上」（supported=0）分列；不把 0 条说成没有卡顿。包装语义与还原见 [perf-patches.md](perf-patches.md) §B。
- **滚动锚点**（实验，`observations.anchor`，上游未实现）：可选只读 scrollTop 异常位移与补页前后锚点差；不读正文、不强制滚动、不伪造上游已实现。
- **画面跳动与左栏**（v0.4.6，`observations.jump`，只读，默认开）：
  - 画面跳动：时间线滚动容器相邻两次 scroll 事件的 `scrollTop` 相差 ≥120px（`JUMP_MIN_PX`），且前 200ms（`JUMP_INPUT_MS`）没有滚轮 / 触摸 / 指针 / 滚动键输入 → 记一次跳动。按顺序归入跟随输出（`data-following="true"`）、紧跟补页（距最近一次成功补页完成 ≤500ms）、回到底部（向下且距底部不足 8px）、其它；最近 10 次明细 `{t, px, kind}`。基线按容器各记一份（分屏两个时间线互不冲掉）。不改滚动位置、不拦截按键；`wheel`/`touchstart`/`pointerdown`/`keydown` 四个被动监听挂在捕获阶段，只在内存里写一个时间戳，不记录任何输入内容。
  - 左栏只读观测（并入 `jump`）：每次采集读一次 `[data-task-item-key]` 的顺序与左栏滚动位置，输出 `nav={reorder, moved, scrollJump, maxPx, detail}`——顺序与上次不同的次数、最少有多少条目换了相对位置（相邻两条换位记 1，虚拟列表因滚动换掉的条目不计）、滚动位置跳变（≥32px，一行）的次数。明细 `{t, moved, px}` 不含条目标识；不读标题、项目名或任何文本，不新增监听器 / 定时器。
- **插件自身回调计时**（v0.4.6，`self`，只读，随观测开）：经插件定时器通道调度的回调，单次同步耗时 ≥16ms（`SELF_MIN_MS`）记一条 `self={count, max, detail:[{t, ms, fn}]}`（环 10，只有函数名与毫秒数）；不改时机、参数、返回值，异常原样抛出。插件自己的定时回调改成具名函数（如合并刷新的补发回调 `throttledFlush`、遮罩自检的 `zuPatchMaskIdleCheck`），报告的「回调名前 3」才能按回调区分。
- **宿主版本**（v0.4.6，`host`，只读）：样本带主进程 `app.getVersion()`（截 32；读失败为 null，不影响注入），报告据此打印宿主版本。

## §C FRAME_TIERS 六档与颜色阈值

- 六档（阈值独立可调，文案参考上游）：≤20「极流畅」、≤35「流畅」、≤50「正常」、≤80「轻微」、≤120「卡」、>120「很卡」。
- **颜色唯一口径** `thresholdColor`：`≥badMs`→红、`≥warnMs`→黄、否则绿（默认 50/100ms，`cfg.thresholds.warnMs/badMs`，独立于资源阈值）；档位只定文案**不染色**；上游 GitHub 色板不采用，颜色用插件状态色（[resource-center-ui.md](resource-center-ui.md) §C）。历史峰只取近 30 秒。
- 判定：主线程停顿 >500ms＝「卡死」；30s 窗内 recentMax ≥300ms＝「刚卡过」；无有效帧时 commitRate===0＝「空闲」，否则不宣称流畅（有提交无帧不算流畅）。
- 帧冻结期间渲染端无法实时刷新 UI，恢复后呈现测得的停顿；frame P95 与系统 CPU 高低不等价。

## §D 宿主契约与 fail-closed

宿主＝ZCode 4.0.0（Electron 44，实测证据见 phase0/02 §8 表）；宿主升级须重新核对，**任一契约失配即走降级列，绝不伪造**。

| 能力 | 契约 | 失配时 fail-closed |
|---|---|---|
| 滚动容器 | `[data-testid="v4-timeline"]`（自身滚动） | 跳过滚动观测、`mismatch` 单列，不猜容器 |
| 投影序号 | pane 根 `data-projection-seq`（==snapshot.seq） | 属性缺席按旧宿主：提交计数走 store 通知主信号，DOM 仅旁证 |
| store 取得 | `__zusageGetExistingConversationStore(scope)`，scope 双键尝试 | 整体降级既有 DB 轮询链 |
| store 订阅 | `subscribe(cb)->unsubscribe`，一参、无参回调 | 返回值非函数立即 off 并放弃 |
| 行稳定属性 | `data-row-id` 恒有、`data-row-kind` 部分 | DOM/turn 计数降级 null，不显 0 |
| 会话身份 | pane 根 `data-session-id/generation/lifecycle` | 全缺按「会话未知」不归属，不借 last-session |
| 侧栏 | `aside[data-testid="sidebar"]` 宽度差分 | `detected=false`，侧栏观测禁用 |
| 面板开合 | `terminal-toggle`/`side-pane-toggle` 的 `data-state` | 用 aria 前缀＋面板容器出现兜底，再缺则禁用 |
| 浏览器 guest | `webview[data-testid="browser-webview"]`，选中=非 hidden | 面板关/无 webview→不检测不归因，绝不读 src |
| 前后台 | `visibilityState`/`hasFocus()`/blur/focus | 未知样本丢弃，不视为 false |
| 输入面 | composer 输入面选择器 | input 整段 null「输入延迟不可用」，不挂 keydown |
| turn 单元 | turn 行块标记 | mountedTurns=null |
| PerformanceObserver | longtask / long-animation-frame | `supported=0`，显「未支持」，不模拟 |
| 消息层遮罩 | `[data-v4-timeline-message-layer="true"]` 的 `mask-image` | 宿主已无遮罩（`none`）→ 遮罩补丁自检停用，不写属性、不挂定时器 |
| 左栏条目 | `[data-task-item-key]` + 滚动容器 `overflow-y` | 读不到顺序/滚动位置 → `nav` 明细为空，不猜 |
| 全屏侧板 | `side-pane-full-view-host` 覆盖主区 | 顶栏观测该模式单列或暂停 |

## §E 事件记录形状

事件时间线记录形状（冻结接口 §4.3）：`{t, mt, k, w, p, s, v, q, ctx}`——

- `t` epoch 毫秒；`mt` 同进程单调毫秒（跨进程单调值不得直接相减，主进程关联只用 epoch）；`k` 事件类别；`w/p/s` 匿名窗口/分栏/会话短标识；`v` 值对象；`q` 证据质量（`measured|correlated|sample|unavailable`）；`ctx` 上下文。
- 时间线有界（每类 ring 旧→新，明细类 ≤10 条）；只存渲染进程，不进帧不落盘（持久日志开启时经脱敏白名单，见总规格 §11）。

各 `k` 的 `v`/`ctx`：

| k | v | ctx |
|---|---|---|
| `frame` | `{p50, p95, max, n}`（周期聚合） | `{windowMax, allTimeMax, hidden}` |
| `longtask` | `{count, maxMs, totalMs}` | `{}` |
| `laf` | `{ms}` | `{styleMs, scripts, invoker, src, sinceNotify/sinceFlush/sinceScroll/sinceCommit}`；2026-12-04 起明细级长帧（≥100ms）的 ctx 另带 `fn` / `type`（最贵脚本函数名 / 触发类型，持久日志归因用；正则不合规时缺席） |
| `dom` | `{domCount, domPeak, heapMB}` | `{}`（heapMB 不支持为 null） |
| `scroll` | `{p95, max, events}` | `{mismatch, duringLoadOlder}` |
| `input` | `{lag}` | `{}`（不携带任何按键信息） |
| `session` | `{sid, visible, frames, commitRate, dom}` | `{buckets}`（≤5 桶摘要） |
| `older` | 差分：`{prepend:1, px}`（q=`estimated`，推断的向上补页与插入高度）；包装：`{ms, ok, rowsBefore, rowsAfter}`（q=`measured`） | 差分无 ctx；包装 `{trigger, mode:"wrapped"}` |
| `switch` | `{from, to}` | `{frameP95_2s, laf30s, loRows30s, settledEarly}` |
| `pane` | `{open, panelPx, switches}` | `{detected}` |
| `refocus` | `{hiddenMs, sinceVisibleMs, p95}` | `{flushes, guardHits}` |
| `browser` | `{focus, webview}` | `{sinceVisibleMs}`（webview ∈ 1/0/null） |
| `timer` | `{ms, delay, kind}` | `{src, invoker}`（实验键） |
| `task` | `{name, ms}` | `{}`（internal 插桩） |
| `jump` | `{px, kind}` | `{}`（kind ∈ follow/loadOlder/bottom/other） |
| `nav` | `{moved, px}` | `{}`（不含条目标识） |
| `anchor` | `{deltaPx}` | `{phase:"pre"\|"post"}`（实验键） |

## §F 与既有治理的关系

- **不新增 `getState()` 读取**：提交计数挂在既有 `update()` 入口顶部，只做赋值与自增；绝不为此读 state、不深拷贝、不做 DOM 查询。
- **通知计数经 `window.__zuPerfNotify`**：这是观测与既有治理的唯一接触点；观测器不参与 `subscribeStore` 成本预算的判定，也不改变规则 5/10/11/12/18/19 任何行为（[perf-lag-reduction.md](perf-lag-reduction.md)）。
- 观测回调符合热路径预算，回调异常不得外溢到 store 通知链。
- 观测 rAF 链与 04-speed-v3 绘图 rAF、track 自调度**各自独立、不合并**（合并会让观测帧间隔混入插件自身回调耗时，破坏口径）；`track` 空闲门照旧，`zuPerfMark` 只计实跑帧。
- 进程内诊断只追加数值/短字符串字段（`perfErr` 等）到 `window.__zusageDiag`，原地更新，不替换闭包共享引用。

## §G 隐私守卫

- 脚本归因只留 basename（去 query/hash，`data:`/`blob:` 返回空，硬截 64）；T1 只取 handler.name（截 80）与 `basename:line:col`（截 120），不读闭包/参数/源码/堆栈全文。
- 输入只记时间戳代理值，从不读 `ev.key`/`value`/IME 组合内容；loadOlder 只读 `rows.window.length`，非数组一律 null，明细不含行内容/消息 id。
- 浏览器观测只读 DOM 结构存在性，不读 src/URL/标题/内容/历史；sid 截 8 位再进任何记录；window/pane 用匿名短标识。
- 会话正文、按键字符、工具参数、密钥、Cookie、URL、完整路径恒不进入事件、快照、报告与诊断；不新增 CDP 监听与遥测；用量数据库访问保持只读。

## §H 验收场景（P01–P09；级别：VM=切片单测，H=全源 harness，真=真机 CDP/Electron）

| ID | 通过条件 | 级别 |
|---|---|---|
| P01 | 30s 真实时间窗在 60/120/144/240Hz 下正确；ring 有界 7200（30s×240Hz）；hidden/睡眠暂停不计长帧、恢复重建基线；stop 后无自续链（双 rAF 检出）；空载退避：无消费者且 5s 无交互时 rAF 停排、交互/面板打开/采集拍兜底立即恢复且恢复首帧不记伪长帧；**补丁开启不构成帧链消费方**（2026-12-04：patches 全开 + 指标关 + Tooltip/面板关 → 链停排）；快照带 `longTask.sinceStart` / `laf.sinceStart` 累计且不随采集拍清零 | VM＋真 |
| P02 | 提交序号同值不计、跨 pane 身份隔离、draft 占位不占桶、多窗不串计数 | VM |
| P03 | longtask≥50 与 LoAF≥100 真实 EntryType 归因；未知 type → supported=0 显「未支持」，缺失显未知不显 0 | VM＋真 |
| P04 | 滚动 200ms 窗、插件自身 UI 排除、选择器失配单列；输入 IME 只计时间不读字符、非输入面不计、不干扰交互 | VM＋真 |
| P05 | 多会话 LRU 5 桶、DOM 低频与成本闸、切换 2s/30s 真实窗口、冻结零 DOM 扫描、A→B→A 合并 | VM |
| P06 | 差分只认「更小的行 id + 锚行下移」，向上滚动与切会话不误记；包装记录 resolve 无变化 / reject / 首次 / 显式参数分类正确，且保留 this / Promise / 异常 | H＋真（差分的滚动 / 补页真机场景未验） |
| P07 | 侧栏开合与回前台双信号去重、420/700ms 策略独立、focus 与 hidden 分歧三态、标记缺失 detected=false；RO 在场时宽度变化经 ResizeObserver 入样本且采集拍不再逐拍 rect 轮询、RO 缺席回退轮询、stop disconnect RO、按钮按缓存读属性 | VM＋真 |
| P08 | 浏览器选中/隐藏 tab/其他 webview/无焦点四态；稳定组排除 3s 回前台与 30s 同窗切换；旧样本 null；LoAF 不归 guest | VM＋真 |
| P09 | T1 字段 schema、自有任务不入明细不计数、0 条不冒充无卡顿（`supported`/`lost` 分列）；包装语义面归 perf-patches §H | VM |

无真机环境的用例如实标 `NOT_RUN`；真机输入/滚动驱动属写操作，须在授权环境按真机验收规则执行。
