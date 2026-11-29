# 05 · 只读观测能力移植设计

上游：`~/Workspace/AI/Python/_ref/zcode-lagfix` @ `520b224`（v0.4.5）。下文 `lagfix-observe.js:N` 均指 `plugins/zcode-lagfix/lagfix-observe.js`（6242 行），`smoke.mjs:N` 指 `tests/observe_smoke.mjs`（3852 行），`report.py:N` 指 `plugins/zcode-lagfix/lagfix_report.py`。目标仓库行号基于本 worktree（`.worktrees/resource-center`）。

## 1. 上游观测器逐项拆解

总开关 `observe`（默认 true，`lagfix-observe.js:273`）；阈值 `warnMs:50 / badMs:100 / collectSec:5`（`:288-290`）。整脚本是进程级 IIFE，单例守卫 `window.__lagfixObs`（`:178-180`）。数据出口是主进程每 `collectSec`（默认 5s）调一次的 `window.__lagfixCollect()`（`lagfix-main.cjs:226`，`lagfix-observe.js:5954` 起），返回一行 JSON；`window.__lagfixDiag`（`:6204`）为控制台只读摘要。

### 1.1 逐项表

| 能力 | 触发源/节奏 | 数据结构/窗口 | 统计与归因 | 关键行 |
|---|---|---|---|---|
| 帧间隔 | 单条 rAF 自续链 `rafTick`（`rafGen` 代际防双链，`:1428-1447`）；`document.hidden` 时不采样且 `rafLast=0` 重建基线（`:1488-1507`） | `frameRing.push({t,ms})`，`RING_MAX=3600`（30s×120Hz，v0.4.2 由 300 调高，`:186-190`） | `windowValues` 按真实时间窗过滤 `now-t<=WINDOW_MS(30000)`（`:1394-1400`）；`pctOf`：复制排序后取 `round((len-1)*p)` 索引（`:1402-1407`）；`frameStats={p50,p95,max,n}`（`:1415-1428`）+ `frameMaxAll`（attach/切会话以来） | `:1449-1486` |
| 提交速率 | `MutationObserver` 盯锚点 pane 的 `[data-projection-seq]`/`[data-session-id]` 属性（`attributeFilter`，`:2855-2860`）；sid 检查先于 seq（`:2801-2819`） | `state.ring` 同 `RING_MAX`；同值 seq 不计、暂停期只推进基线、首变（primed）不算间隔（`:2820-2836`） | `commitStats={p50,p95,n}`（`:1409-1413`）；间隔 `iv>0 && iv<60000` 才入环；`allTimeMax` 单列（`:2837-2843`） | `:2795-2862` |
| Long Task | `PerformanceObserver` `{entryTypes:["longtask"]}`，常驻创建（`:1516-1535`） | 仅周期计数 `longTaskCount` + `maxLongTaskMs`，无环 | collect `finally` 清周期计数（`:6179-6181`）；`LONG_TASK_MS=50` 常量（`:262`）；不支持则静默跳过 | `:1514-1535` |
| LoAF | `lafObserver.observe({type:"long-animation-frame", buffered:false})`（`:1607-1641`）；开关/暂停/自禁用都 `disconnect()`（`:1537-1543`） | `lafCount/lafMax` 周期口径；`lafDetail` 10 条 FIFO（`:1993-1995` 注释：10 条 FIFO）；明细门 `ms >= LAF_MIN_DETAIL_MS`（100ms，`:1538-1539` 注释） | 每条明细 `{t(Date.now), ms, styleMs, scripts[]}`：`styleMs`=所有脚本 `forcedStyleAndLayoutDuration` 求和（帧级对象无此字段，`:1565-1571`）；scripts 取 `sourceURL` basename、`invoker` 截 120、按耗时降序截前 5（`:1572-1583`） | `:1550-1641` |
| LoAF 上下文 | 纯查表：`lastNotifyAt/lastFlushAt`（`:414-415`，写点 `:5013/:5033` 节流包装）、`lastLafScrollAt`（`:1700`）、`lastCommitAt`（`:2824`） | `LAF_CTX_WINDOW_MS=1000`（`:206`） | `lafLagOf`：信号在帧开始前=`round(start-ts)`、帧内（含帧首）=0、帧后/未发生=null（`:820-826`）；`lafCtxOf` 在 flush/notify/scroll 里取滞后最小者，同 lag 取更早 ts，完全同毫秒按 flush→notify→scroll（`:831-860`）；输出 `src` + `sinceNotify/sinceFlush/sinceScroll/sinceCommit`；`lafCtxCounts` 按周期清零（`:6189-6190`） | `:811-860` |
| DOM/Heap | 低频：全局 DOM 每 60s（`:6031-6035`，`9k 节点全量计数本身就是可观测成本` 注释 `:6028-6029`）；滚动快照里再加成本闸 `domCostMs>5 → 60s` 降频（`:5773-5790`） | `domCount/domPeak`（峰值窗 30s，`:5791-5796`）；heap=`performance.memory.usedJSHeapSize/1048576` 四舍五入，不支持为 null（`:6037-6043`） | per-turn：`[data-v4-turn-unit="true"]` 计数（`:5798-5800`）；会话桶每 60s 采一次 `getElementsByTagName("*")` 长度+turn 数（`:2260-2286`） | `:5764-5811` |
| 滚动 | `document.addEventListener("scroll", …, true)` capture（scroll 不冒泡，`:1673-1675`）；选择器 `'[data-v4-timeline-scroll="true"]'`（`:1691`）；`SCROLL_HOLD_MS=200`（`:191`） | `scrollRing` `SCROLL_RING_MAX=3600`；只在滚动后 200ms 内的 rAF 帧入环（`:1463-1468`）；会话桶各有 `lastScrollAt+scrollRing`（`:1470-1477`） | `scrollSnapshot`：p95/max（30s）、`events/anyEvents`（周期清零）、`mismatch = anyEvents>0 && scrollEvents===0`（区分没人滚与选择器失配，`:5806`）；非时间线滚动只在会话 pane 子树或 document 级才计 `anyEvents`（`isSessionScrollTarget :1738-1746`）；插件自身 UI 排除（`isOwnUiScroll :1726-1734`，closest `#PANEL_ID/#STATS_ID`） | `:1679-1746` |
| 输入 | `keydown` capture，只认 `target.closest(".chat-composer-input-surface")`（`:1770-1772`）；不读按键内容，只记 `inputPendingAt=performance.now()`；连按只记第一个（最坏等待，`:1768`）；采样链未启动不记（`:1767`） | `inputRing` `INPUT_RING_MAX=3600`；rAF 里 `lag=round(t-inputPendingAt)`，d=0 也算有效，≥60s 丢弃（`:1492-1499`） | `inputSnapshot={p95,max,samples}`（`:5812-5818`）；中文 IME：keydown 不读 key/keyCode，合成中间态天然只计时间 | `:1765-1791` |
| 多会话 | `syncSessionPanes` 每次 collect/attach/看门狗跑：`querySelectorAll("[data-session-id]")`（`:2389`）；sessionMO 只盯属性 `[ATTR,SID_ATTR]` 且 `attributeOldValue:true`，目标集合不变不重挂（takeRecords 先补处理，`:2355-2380`） | 有界 5 桶 `SESSION_BUCKET_MAX=5`（`:193`）；LRU 按 `lastActive`（真实提交/滚动才更新，发现不算，`:2179-2197`）；淘汰并列按 `firstSeenAt` 再按 sid 字典序（`:2205-2207`）；发现路径（admit=false）满 5 不建桶不淘汰，防抖动（`:2226-2233`）；`sid` 为空或 `"draft"` 是占位不占名额（`:2161-2163`）；同值属性重写不算活跃（`:2298-2301/:2325-2330`） | `sessionSnapshot`：每桶 `{sid,visible,lastActive,frames,commitRate(=frames/dt，dt>=1 才算),mountedTurns,dom,scrollP95}`，按 lastActive 排序截 5（`:2469-2502`）；可见性 `checkVisibility({checkVisibilityCSS:true})` + 矩形非零（`:2240-2257`） | `:2117-2502` |
| loadOlder | store 方法包装（`makeProbedLoadOlder :1847-2000`）；`readLoadedRows` 只读 `store.state.snapshot.rows.window.length` 且必须 `Array.isArray`（`:2504-2512`） | `loadOlderDetail` `LOAD_OLDER_DETAIL_MAX=10`（`:195`）；`loadOlderRing` 同 RING_MAX | 明细字段 `{t(Date.now), ms, ok, rowsBefore, rowsAfter, trigger}`；trigger 分类：距最近时间线滚动 ≤2s=`scroll`、首调或距 attach ≤5s=`initial`、否则 `unknown`（`:2515-2521`，`LOAD_OLDER_SCROLL_WINDOW_MS=2000 :196`、`LOAD_OLDER_INITIAL_WINDOW_MS=5000 :197`）；resolve 记 ok=true（行数无变化靠 rowsBefore/After 体现，resolve≠加载成功）；reject/同步异常记 ok=false 且原样重抛；返回**原 promise** 不换引用（`:1968-1999`）；明细未变化发 `[]`（version key，`:2537-2547`） | `:1830-2115` |
| 侧栏 | `syncPaneProbe`：`'[data-workspace-side-frame="true"]'` + `closest('[data-panel]')`（`:1056-1057`）；MO 盯 frame 的 `aria-hidden` + panel 的 `class` 出现 `transition-[flex-grow]`（`:986-1011`）；双信号 150ms 去重（`PANE_SWITCH_DEDUPE_MS=150 :225`） | 开合后帧窗 `PANE_SWITCH_WINDOW_MS=800`（`:200`），ring 上限 240（`:1481`）；保护窗 `PANE_GUARD_MS=420`（`:199`） | `paneSnapshot={detected,open,panelPx,switches,switchP95,switchMax,guardHits}`（`:1244-1262`）；标记缺失 `detected=false, panelPx=null`，不猜选择器（`:2676-2686` smoke） | `:963-1295` |
| 回前台 | `visibilitychange` + `window blur/focus`（`:1136-1214`）；双信号 500ms 去重（`REFOCUS_DEDUPE_MS=500 :226`） | `hiddenMs` 在 visible 时结算（`:1148-1151`）；帧窗 `REFOCUS_WINDOW_MS=800`（`:224`），ring 上限 240 | `refocusSnapshot={hiddenMs,sinceVisibleMs,p95,max,flushes,guardHits}`（`:1266-1282`）；首次 focus（无前置 blur）不算回前台（`:2708` smoke） | `:1091-1124` |
| 会话切换 | sid 变化两个入口：attach 重挂（`:2775-2781`）与 MO 原地改 `data-session-id`（`:2801-2811`）；150ms 去重（`SWITCH_DEDUPE_MS=150 :214`）；A→B→A 往返合并为未切（pop，`:2624-2631`） | `switchRing` `SWITCH_RING_MAX=10`（`:213`）；记录字段 `{t, at, from/to(sid 截 8 位 :2553), domBefore/turnsBefore(仅缓存值), _f2[](原始毫秒), lafN2s/styleMs2s, lafN30s/styleMs30s, loN30s/loMs30s/loRows30s, settled, settledEarly}`（`:2650-2666`） | 2s 帧切片 live 累加（`accumSwitchFrames :2671-2682`）；30s 长帧/补页 live 累加（`:2683-2708`）；冻结走**缓存绝不扫 DOM**（early 路径，`:2568-2574` 注释：切换瞬间 O(DOM) 扫描本身就是几十 ms 长任务）；`settledEarly=1` 标截断（`:2634-2641`）；`switchSnapshot` 指纹未变发 `items:[]`（`:2727-2734`） | `:2568-2740` |
| 浏览器面板 v0.4.5 | 纯查表，无新监听：`readDocFocus`=`document.hasFocus()` 异常返回 null（`:5872-5881`）；`readWebviewPresence` 三段选择器（`:5883-5929`） | 1/0/null 三态：browser-use tab=`'[data-browser-use-tab-id]:not([aria-hidden="true"]) webview'`；人类 tab=`'[data-side-pane-content-slot] [data-slot="tabs-content"][data-state="active"] webview[data-testid="browser-webview"]'`；兜底 legacy=`'webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]'` 且要求 `getClientRects().length>0`；有 browser-use 标记但都未选中→0；异常→null | 归因分组在报告侧（`report.py:556-570,646-680`）：稳定组=`webview==1 && paneOpen===true && focus===true && 不在回前台窗口 && 距本窗切换>30s`（`REFOCUS_CLASSIFY_MS=3000 report.py:38`；`near_switch` 按窗口分桶 30s `report.py:633-643`）；回前台组=`focus===true && 0<=sinceVisibleMs<=3000` 不限浏览器；focus=false 独立组；`sinceVisibleMs` 缺失/null 不可判→不进稳定组单独计数（`report.py:661-680,731-733`）；旧样本无 webview 字段明示不回退 0（`report.py:576-586`）；LoAF 不能归 guest 内部 JS（`report.py:563-565`） | `:5872-5929` |
| T1 定时器（仅观测字段） | `recordTimer`（`:617-641`）：回调同步执行 ≥`TIMER_DIAG_MIN_MS=50`（`:263`）才记 | 明细 `{t(Date.now), ms, delay(原定间隔，无效为0), kind(timeout/interval), src(handler.name 截 80 或 "anonymous" :548-554), invoker(调用方帧 `basename:line:col` 截 120 :563-576)}`；`TIMER_DETAIL_MAX=10`（`:264`） | `timerSnapshot={supported,lost,epoch,count,max,detail}`（`:783-799`）；count/max 周期口径；自有栈（`lagfix-(observe|main)`）既不计次也不进明细（`:592`）；包装语义（不改调度/参数/返回/异常/clear）归另一路，本报告只认字段 | `:548-799` |
| 滚动锚点（候选） | 上游未实现（plan 03 §1 标「新增候选，不伪造上游已实现」） | — | — | 无 |

### 1.2 阈值与文案原文

FRAME_TIERS 六档（`:2984-2991`）原文：`{max:20,label:"极流畅",color:"#2ea043"} / {max:35,"流畅","#3fb950"} / {max:50,"正常","#58a6ff"} / {max:80,"轻微","#d29922"} / {max:120,"卡","#f0883e"} / {max:Infinity,"很卡","#f85149"}`。颜色唯一口径 `thresholdColor`（`:3008-3013`）：`>=badMs→#f85149`、`>=warnMs→#d29922`、否则 `#3fb950`（默认 50/100，档位只定文案不染色）。判定 `verdictOf`（`:3014-3030`）：主线程占死（停顿>500ms）=「卡死」；30s 窗内 `recentMax>=300`=「刚卡过」；无有效帧时 `commitRate===0`=「空闲」否则「流畅」——**无有效帧不宣称流畅**的例外按上游语义是「有提交但无帧」。

### 1.3 隐私守卫（逐条）

- 脚本只留 basename：`lafBaseName` 去 query/hash，`data:`/`blob:` 返回空，认 `\` 并硬截 64（`:1550-1558`）。
- T1 只取 `handler.name`（截 80）与 `basename:line:col`（`:548-576`）；不读闭包/参数。
- 输入延迟：keydown 只记时间戳，从不读 `ev.key`/`value`（`:1765-1777`）。
- loadOlder 只读 `rows.window.length`，非数组一律 null（`:2504-2512`）；明细不含行内容/消息 id（`:2503` 注释）。
- 浏览器面板：只读 DOM 结构存在性，不读 `src`/标题/内容/历史（`:5874-5889` 注释）。
- sid 截 8 位再进报告（`:2553-2556`）；window/pane 匿名化在主进程/report 层。

### 1.4 启停与销毁

- rAF：`stopRaf` 仅 `rafRunning=false; rafGen++`（`:1444-1447`），旧回调凭 `gen!==rafGen` 自灭（`:1431-1435`）——防「隐藏窗口+关/开观测」双链（`:1424-1427` 注释）。
- PerformanceObserver：`setLafObserving(false)` 调 `disconnect()`，注释明言「常驻全局观察器不能只把输出置 null」（`:1537-1543`）；longtask 观察器创建后常驻（上游靠 `disable` 终态）。
- 监听按开关装卸：scroll（`:1748-1754`）、keydown（`:1779-1786`）真 add/remove；重复 add 同函数+capture 幂等（`:1747` 注释）。
- MO：attach 前先 `mo.disconnect()`（`:2752-2753`，防双 observer 计数翻倍）；sessionMO 只在目标集变化时重挂并 `takeRecords()` 补漏（`:2355-2380`）；`releasePaneProbe/releaseSessionProbe/releaseLoadOlderProbe` 全量断开（`:1013-1021/:2422-2428/:2094`）。
- 页面卸载清 DOM 痕迹与定时器（`onPageUnload :1793-1806`）；`disable()` 终态停一切并让 collect 返回廉价 payload（`:1301`、`:5962-5989`）；错误熔断 `err()` 计满 `ERR_LIMIT=50` 自禁（`:1297-1299`）。

## 2. 目标分片布局与生命周期

新分片 `src/overlay/05-perf-observe.js`：外层 IIFE 内、`spawnInstance` 之前的进程级模块（字典序在 `04-status-rotator-data.js` 之后、`05-project-open-folder.js` 之前——实现时以 `scripts/build_overlay.py` 的拼接序复核）。所有函数/变量带 `zuPerf` 前缀（`zuPerfStart/Stop/Snapshot/Mark`、`zuPerfFrameRing` 等），不与现有符号冲突。

- **单例与代际**：沿用 00 分片守卫形态（`00-boot-state-i18n.js:40-57`：`window.__zusageOverlay` 单例、`MY_GEN`、`stale()`、`FATAL=window.__zusageDiag`）。perf 模块每次注入只 init 一次；所有异步回调（rAF、observer、定时器）入口先 `if (zuPerfStale()) return`。
- **销毁**：05 分片按字典序在 03 之后执行，可安全包装既有 `window.__zusageDispose`（03:618 赋值 `disposeOverlay`）：`var prev=window.__zusageDispose; window.__zusageDispose=function(){ try{zuPerfStop();}finally{ if(prev)prev(); } }`——新代际注入时 00:43 调用的正是旧代的包装，旧代 perf 先停再走 disposeOverlay，零侵入 03/12。导航（宿主 SPA 换页）后宿主 React 重挂不销毁 JS 上下文，由 `stale()` + 宿主 `pagehide` 监听（对齐上游 `onPageUnload`）双保险。
- **每 Renderer 至多一条 PerformanceObserver**：结论=**单实例、两次 `observe({type})`**（`longtask` + `long-animation-frame`，同一实例可多次 observe 不同 type）。理由：单实例天然满足约束、一次 `disconnect()` 全停、回调节省一份闭包；capability 探测不用上游的独立 probe observer（`:1630-1640`，那是第二个实例），改为延迟首 observe + try/catch（observe 对未知 type 抛错），首次成功后置 `supported=1`。`element`/`layout-shift` 不接（上游未用，plan 03 §1 亦未列）。
- **至多一条 rAF 链**：单条 rAF 由 perf 模块独占（上游 `rafGen` 方案原样移植）；与 04-speed-v3 的绘图 rAF、12 分片 track 自调度互不相干（各自独立链，不合并——合并会让观测帧间隔混入插件自身帧回调耗时，破坏口径）。`document.hidden` 暂停采样并清 `rafLast`（后台不算长帧，P01）。
- **与主进程 V2 帧的分工**：帧/LoAF/滚动/输入/插件任务墙钟/会话桶/侧栏/回前台/浏览器 guest/T1 全部**只存在于渲染端**，写渲染端共享 store（plan 02 §Metric Registry：窗口事件按 `{metricId,values,quality,sampledAt}` 形状，`02-architecture-metrics.md:75`）；**不进**主进程 `__zusageSysmon` 帧（sysmon-client.cjs 不改）。Tooltip「性能/诊断」两 Tab 与诊断报告读渲染端 store；`zuPerfSnapshot()` 即该 store 的 observation 数据源。

## 3. 与既有 store 通知链的接线（规则 10/11）

上游提交速率依赖 DOM 属性 `[data-projection-seq]`；目标项目已有更优信号——store 通知本身。既有漏斗：

- `turn-stats.js:323` `subscribeStore(store, tracker, changed, options)`；`:348` `update()` 是**所有**订阅的统一入口（每条 store 通知恰一次）；`:331` `run(merged)` 实测成本并调 `changed(state)`；`:342` `flush()` 合并批尾部。
- 三处调用点：主桥 `08-instance-bridge-and-subrate.js:690`（回调内 `handle.snap/snapAt` 写点 `:697-699`）、子代理槽位 `:612`、确定性子观察器 `03-deterministic-turns-and-verbs.js:197`。

最小接线（不新增任何 `getState()`）：给 `subscribeStore` 的既有注入缝 `options`（`turn-stats.js:315-316` 注释已声明 options 是测试注入缝）加 `options.onNotify`，在 `update()` 顶部一行调用（缺省不调用，Node 测试零影响）：`if (onNotify) onNotify();`。perf 侧回调只做 `lastNotifyAt=performance.now(); notifyCount++`（µs 级，符合 overlay-ui §1 热路径预算）。逐 pane 归因在三个调用点各加一行 `onNotify: function(){ zuPerfCommit(sidKey); }`（sidKey=handle.sid）。**不**把上游的 DOM seq MO 作为主信号；ZCode store 只在状态变化时通知（通知≈提交，见 §9 待验证）。同值不计由 store 语义保证；若实测存在同值重发，再比对该通知读到的 `snapshot` 便宜字段去重——绝不为此多读一次 state（规则 11）。

## 4. 公共 API 草案

```js
zuPerfStart(opts)   // opts: {observe, warnMs=50, badMs=100, scrollDiag, inputLag,
                    //   sessionDiag, switchDiag, lafDiag, lafCtx, paneDiag,
                    //   timerDiag=false(实验), tasksDiag=true}
                    // 幂等；装 observer/rAF/监听/订阅 hook；返回 {gen}
zuPerfStop()        // disconnect observer、rafGen++、解绑 scroll/keydown/pagehide/
                    //  visibilitychange/focus、清 rings 与 hooks；幂等
zuPerfSnapshot()    // 返回纯对象（见下），供 Tooltip 性能/诊断 Tab 与诊断报告；
                    // 明细环未变化发 []（version key，同上游 :5839-5857/:2537-2547）
zuPerfMark(name, ms) // 插件自身任务插桩：{count,totalMs,max,ring(最近30s),p95}
                    // 永不抛；墙钟≠CPU（plan 03 §1「插件内部任务」行）
```

`zuPerfSnapshot()` 返回结构与上游 collect payload（`:6046-6085`）字段对齐但按消费端重组：`frame{p50,p95,max,windowMax,allTimeMax,n}`、`commit{p50,p95,n}`、`longTask{count,max}`、`laf{supported,epoch,count,max,ctx{flush,notify,scroll,other},detail[]}`、`scroll{p95,max,events,anyEvents,mismatch,loadOlder*}`、`input{p95,max,samples}`、`dom/heapMB/domPeak`、`sessions[]`、`pane{}`、`refocus{}`、`switch{items[]}`、`browser{focus,webview}`、`timer{}`、`tasks{name:…}`、`gen`。所有「不支持/未检测/异常」为 `null` 并带 `supported/lost/detected` 位，绝不伪造 0。

## 5. 插件任务插桩点（zuPerfMark 落点）

| 任务 | 位置（本 worktree） | 插桩方式 |
|---|---|---|
| bridgeTick 100ms 心跳 | `08-instance-bridge-and-subrate.js:655`（interval `:923`） | 函数体首尾 perfMs 差值 |
| updateLive | `08:723` | 同上（只测不改行为） |
| subRunningList | `08:429` | 同上 |
| handleSnapshot 回源 | 已有 `FATAL.snapSrcMs`（`08:411-419`） | 复用，不重复插桩 |
| 子代理槽位回调 | `08:612`；`03:197` | 同上 |
| heavy 600ms 对账 | `12-instance-mount-and-boot.js:346`（interval `:1227`） | 同上 |
| track 几何帧 | `12:934` | 同上（与规则 19 门控共存，只计实跑帧） |
| coordinator 600ms tick | 06 分片协调器闭包（`06:233` 注释记载 coordLvl/coordRunAt；实现时 grep `coordLvl` 定位函数名） | 同上 |
| flush 合并批尾部 | `turn-stats.js:342` | 同上 |
| Tooltip 构建 | 07 分片 drawTip/liveTipRefresh（实现时 grep 定位） | 同上 |

自有插桩走**原调度**（不包宿主 setTimeout），与未来 T1 的自有栈排除（`lagfix-observe.js:592` 同款规则）互不归因。

## 6. 不迁移清单（plan 03「来源与范围」+ 本路 scope）

- 独立固定角标全套：`ensureBadge/positionBadge/composerSurface/ResizeObserver 跟随/renderOverlay/OVERLAY_TICK_MS 1s tick`（`:3219-3562`）——目标项目用 Tooltip「性能」Tab 承载，不新增常驻 UI 与每秒定时器。
- 安装器/补丁链：`lagfix-main.cjs` 的 asar 注入泵、`patch_install.py`、`install_monitor.py`、`tools/lagfix-probe.py`。
- 后台收尾器与更新器：`autoUpdateCheckOn/UPDATE_KEY/UPDATE_INTERVAL_MS`（`:267-269`）与面板更新分区——复用目标插件既有更新器。
- 设置面板框架：`buildPanel/NAV/switchEl/numberInput`（`:3721-4530`）——目标用既有 ⚙ 设置域。
- 日志写盘与预算清理（`logMaxMB`/轮转）：Phase 0 只做内存环 + `zuPerfSnapshot`，持久诊断日志独立立项。
- 缓解类行为（throttle/mask/hiddenSkip/实验四项/T1 包装本身）：plan 03 §2/§3 另路负责；本路连 `loadOlder` 包装也不装（只读阶段不碰 store 方法，P06 仅留上游测试映射）。

## 7. 宿主 4.0 待验证契约与降级

| 契约 | 来源行 | 降级（绝不伪造） |
|---|---|---|
| `[data-v4-timeline-scroll="true"]` 滚动容器 | `lagfix-observe.js:1691` | mismatch 单列；scroll.p95=null，Tab 显示「选择器失配」 |
| `[data-v4-turn-unit="true"]` | `:5799` | mountedTurns/turnsBefore/After=null |
| `.chat-composer-input-surface` | `:1772` | input 整段 null（「输入延迟不可用」），不挂 keydown |
| `[data-workspace-side-frame="true"]` + `closest('[data-panel]')` + `aria-hidden` + class `transition-[flex-grow]` | `:1056-1057,:989-996` | pane.detected=false；侧栏段显示「未检测到侧栏」 |
| `[data-projection-seq]`/`[data-session-id]`（或 4.0 等价投影序号属性） | `:178-179` | 本路主信号是 store 通知（§3），DOM 仅作旁证；两 attr 失配不影响提交计数 |
| store `state.snapshot.rows.window` 数组 | `:2504-2512` | readLoadedRows=null（rowsBefore/After 记 null） |
| 浏览器三段选择器（§1.1 浏览器行） | `:5890-5906` | webview=null（「浏览器归因不可用」），不得回退 0 |
| `document.hasFocus/hidden`、`performance.memory`、`checkVisibility` | `:5872-5881,:6037-6043,:2243` | 各自 null / heapMB=null / 退化 rect 判定 |
| `PerformanceObserver` 支持 longtask / long-animation-frame | `:1516,:1607` | supported=0，Tab 显示「未支持」；Long Task 不可用帧模拟（plan 03 §1） |

验证方法：全部在真机 CDP 按 AGENTS §6 走（`LC_ALL=C grep -a` 宿主 bundle 核对属性生产函数），不通过即走降级列并在诊断里写原因。

## 8. 测试映射（P01–P09）

| ID | 上游 smoke.mjs 段 | 目标新增单测（建议 `tests/overlay-perf-observe.test.cjs` + `tests/test_perf_observe_*.py` 不需要——纯渲染端走 Node VM） |
|---|---|---|
| P01 帧窗/高刷/hidden | 判定配色 `:359-368`；帧/滚动窗 `:584-603`；v0.4.2 口径规格 `docs/specs/v0.4.2-observability-accuracy.md §2` | 注入假 rAF+假时钟：>30s 样本不入窗、ring 封顶 3600、hidden 清基线、stop 后无自续链（双 rAF 变红） |
| P02 提交序号 | 订阅路由 `:421-441`；会话桶 `:1473+` | 桩 store 连发同值/跨 sid/draft：同值不计、身份隔离、占位 sid 不占桶 |
| P03 LongTask/LoAF | laf 快照 `:2828+`；观察器装卸 `:670-680` | VM 桩 PerformanceObserver 投喂 entry；未知 type 抛错→supported=0 |
| P04 滚动/输入 | 滚动与 mask `:533-631`（mismatch `:607-631`）；输入 `:1373-1410` | 合成 scroll/keydown：200ms 窗、自身 UI 排除、不读 key 内容、非输入框不计 |
| P05 多会话/切换 | 会话 `:1473+`；切换 `:1156-1348`（去重 `:1233-1252`、冻结 `:1323-1348`） | 假时钟 LRU 淘汰、5 桶上限、150ms 去重、A→B→A 合并、early 冻结零 DOM 扫描、指纹未变发 [] |
| P06 loadOlder | 包装 `:468-525` | 只读阶段不装包装；若后续移植，先测 `classifyLoadOlderTrigger` 等价物与原 promise/this/异常保留（上游用例即验收模板） |
| P07 侧栏/回前台 | `:2461-2812`（含 `:2708` 首次 focus 不算、`:2720-2722` 120ms 补发） | 桩 MO + visibilitychange：双信号去重、focus/hidden 分歧、标记缺失 detected=false |
| P08 浏览器 | `:3779-3838`（null 不冒泡/暂停 null/恢复重读/旧样本） | 桩 querySelector 三条路径：未选中→0、异常→null、legacy 需有布局盒 |
| P09 T1 字段 | `:3045-3120` | T1 包装归另一路；本路仅锁 `timerSnapshot` 字段 schema 与自有栈排除位 |

## 9. 待验证假设

1. ZCode 4.0 渲染端保留 `data-session-id` 及投影序号属性（上游实证止于 3.18.2）；store 通知「仅状态变化才发」未在 4.0 源码核对——若存在同值重发，§3 的去重补丁才需要。
2. `LAF_MIN_DETAIL_MS=100`、`LAF_DETAIL_MAX=10` 取自代码注释（`:1538-1539`、`:1993-1995`），未 grep 常量定义行，实现时复核。
3. `05-perf-observe.js` 分片名与既有 `05-` 前缀的字典序冲突需在 `scripts/build_overlay.py` 拼接序与 `sync_plugin.py` 清单中确认（AGENTS §2 登记处）。
4. 包装 `window.__zusageDispose` 的销毁链在移动端油猴构建（内嵌完整 overlay）中同样成立，未验证。
5. 通知回调挂 `onNotify` 的开销（µs 级）未实测；按 overlay-ui §1 预算需在真实流式会话复核。
6. 多窗口各为独立 renderer，「每 Renderer 一条 observer」与共享 store 按 windowId 归因的拆分依赖 plan 02 的窗口事件形状，未在本路核对宿主 4.0 多窗实现。
