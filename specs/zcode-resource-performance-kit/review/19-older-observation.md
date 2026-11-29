# 19 · 补页观测（older）三处改动 — 对抗式审查报告

审查对象：`src/overlay/05-perf-observe.js`（差分改「首行 id 变小」+ 切会话作废基线 + `zuPerfOlderWrapped`/快照 `wrapped`）、`src/overlay/05-perf-patches.js`（loadOlder 包装上报）、`src/overlay/05-resmon-tooltip.js`（事件值与详情文案）。工作方式：只读快照（`/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.iM6A9oiORr/rc`，活动工作树未动），全部测试经 `/tmp/rc-guard/run.py` 看门狗 + `--test-reporter=tap`。行号以含本轮 diff 的快照为准。

## 基线

- 契约：specs/perf-observe.md §B「补页观测」四条、§E `older` 行、§H P06；specs/perf-patches.md §G 末句。已全文读。
- 三文件基线测试：**119 pass / 0 fail**（observe 33 + patches 56 + tooltip 30）。
- 实现与规格逐条对表：§B 四条、§E v/ctx 形状、§G 上报字段、P06 全部落地；`zuRcSCleanObj`（05-resmon-store.js:20-34）保 boolean/number/≤128 字符串/嵌套 ≤3 层，`{ms,ok,rowsBefore,rowsAfter}` 与 `{trigger,mode}` 经清洗完整保留。

## MAJOR

### M1 切会话复位基线被 `observations.switch` 门控；MO 装载也不含 `older` —— 关掉 switch 后切会话误记补页
- 现象：复位语句在 `zuPerfSidCheck` 内（05-perf-observe.js:614），但该函数第一行 `if (!s || !s.opts.observations.switch || sid == null) return;`（:608）；且 `zuPerfMoWanted()` 只认 `frame||switch||session`（:536-539），仅开 `older` 时 MO 根本不装。
- 复现（快照实测，`tests/zz-review-older.test.cjs` V1）：`{older:true, switch:false}`，基线 5000 → 切到首行 1200 的会话 → 差分记出 `{firstChanged:1, smaller:1}` 假事件（断言"应为 0"失败，actual=1）。
- 危害：观测键彼此独立可配（设置页可单关 switch）；P06「切会话不误记」在这类配置下失效。默认配置不触发，故不评 BLOCKER。
- 修法：复位移出 switch 门（sidCheck 门控前，或 olderTick 内按 paneSid 现值变化自行复位），`zuPerfMoWanted()` 纳入 `older`；补「switch 关 + older 开」回归用例。

### M2 trigger 分类忽略显式参数 —— 规格 §B 明文「带显式参数的调用也算 unknown」，实现按时间窗/首调记 initial
- 现象：05-perf-patches.js:916-918 的 trigger 只看 `firstSeen` 与 `ZU_PATCH_STORE_PERF_AT/SCROLL_AT` 时间窗，不看 `arguments`。
- 复现（`tests/zz-review-older-patches.test.cjs` V2/V2b）：挂载窗内 `loadOlder(60)` → trigger=`initial`；首调即带参 `loadOlder(200)` → 同样 `initial`。规格（perf-observe.md §B trigger 条）要求两者皆 unknown。
- 危害：仅影响观测标签（initial 语义是"宿主冷启动自动补拉"），带参调用是显式行为，混入后 initial 桶被污染；包装路径当前生产走不到（验证名单为空），故 MAJOR 而非 BLOCKER。
- 修法：分类前 `if (arguments.length > 0) trigger = "unknown";`，补两条用例。

## MINOR

### m1 分屏布局变化使观测时间线翻转（无 sid 变化）→ 一次性误记 smaller
- `zuPerfProbeHost` 每拍取**文档序第一个** `[data-testid="v4-timeline"]`（:851-861）。关闭分屏/重排使另一 pane 的时间线成为第一时，首行 id 在两个会话间跳变；若变小即记 `{firstChanged:1,smaller:1}`。复现：V4（断言"不应记录"失败）。
- 修法：记 `scrollEl` 引用身份，元素更换拍作废基线（与 `!s.scrollEl` 清基线同款，:902）。

### m2 「首行 id 变小」仍无法排除"已加载窗口内向上滚动"；规格"下界估计"措辞与 tooltip 断言过强
- 若宿主虚拟列表首行跟随视口（未真机核实），用户在已加载区间上滚后停在窗内，下一采集拍首行 id 变小 → 记为补页；此时差分不是下界而是双向失真。规格 §B 只论证了"首行换成更大 id（切会话、裁剪）不算"，未覆盖此向。tooltip 新文案「首行 id 变小：向上补页；行数不可得」把启发式说成因果（旧文案"只证首行变化，方向与行数不可得"更诚实）。
- 修法：文案改「首行 id 变小（推断为向上补页）」；真机核对 rows.window 与 DOM 首行关系后再定是否加滚动近期（2s）抑制。timelineMarker 行共享递增 id 空间，顶部标记增删方向与行加载一致，未见独立误记源（已排除项 12）。

### m3 A→B→A 合并后 `switchActive` 指向已 pop 的孤儿记录，loN30s 静默丢失
- :615-617 往返合并 pop 掉最后一条 switchRec，但 `switchActive`（:635 赋值）不回退；此后差分（:921）与包装（:944）的 `loN30s++` 写进不在 ring 里的记录，快照 `switch.items` 看不到。合并语义=「未切」，但 30s 尾窗计数随之蒸发。既有模式（lafN30s 同病），本轮包装路径新增第二个写入方。
- 修法：pop 时 `s.switchActive = s.switchRecs[s.switchRecs.length-1] || null`。

### m4 测试恒真断言：`readCalls`
- tests/overlay-perf-patches.test.cjs:1792/1800：`readCalls` 声明后无人写，「观测分片缺席不做上报准备」的"不读行数"意图没有插桩支撑，断言恒真。删掉，或给 `zuPatchReadLoadedRows` 上可计数替身再断言 0。

### m5 30 秒尾随窗按墙钟（Date.now），夹具推不动 → 出窗分支零覆盖
- 差分（:921）与包装（:944）都用 `Date.now() - switchActive.t ≤ 30000`；observe/patches 两套夹具的 `Date` 均为真实墙钟，`env.advance`/`agePerf` 只推单调钟。observe 测试注释已自认（"出窗分支不在此断言"）。常量 30000 改错或时钟源改换，现有测试全绿。修法：夹具注入可推动的 `Date.now`，或把窗口判定抽成可注入函数；补一条 >30s 不计数的用例。

## 建议

- s1 报告分片事件段读 `ev.kind||ev.type||…`（05-resmon-report.js:483）而 perf 事件字段是 `k`、数值在 `v`——perf 事件（含新增 older）在报告里全渲染成 `event：mt=…`。相邻既有问题，建议顺手兼容 `k`/`v`。
- s2 `ZU_PATCH_SCROLL_AT` 仅在 pace applied 时更新（:609）：backfill-only 配置下包装在装、上报在发，但 trigger 恒 initial(首调)/unknown。口径可接受，建议规格 §G 注明 trigger 分类与 pace 的耦合。
- s3 `older` 键关闭时包装器仍每次 `zuPatchNow()`+`zuPatchReadLoadedRows`+trigger 计算（observe 只在 `zuPerfOlderWrapped` 入口拦）。开销微小，可暴露共享查询短路。
- s4 补「数值相等但字符串不同（前导零 / >2^53 精度坍缩）→ 不记」的锁定用例：`zuPerfRowIdNum` 的 Number 折算单调，坍缩只会漏记不会反向误判（已证），现有用例未覆盖该边界。

## 已排除的怀疑（附依据）

1. **`ret.then(onOk,onErr)` 造成 unhandled rejection** — 排除。report 内层 try 吞一切、`zuPatchNow` 自带 try/catch（05-perf-patch-registry.js:47-53），派生 Promise 恒 resolve。变异 MUT-2（去掉 rejection handler）实测立即产生 `unhandledRejection` + 测试红——双 handler 是承重结构，非冗余。
2. **调用方多等一拍 / 返回值被改** — 排除。`.then` 挂在原 Promise 上，返回引用原样（测试断言 `ret1 === store.trace.ret`）；挂 handler 不延迟其它消费者。
3. **同步返回非 Promise / thenable** — 同步返回即报 ok=true（合理读法）；奇异 thenable 的 `then` getter 抛错属理论边界（宿主自身 await 也会炸），不改。
4. **`zuPatchReadLoadedRows(this)` 非 store this** — 排除，`store && store.state` 守卫 + try/catch，返回 null。
5. **pace 跳过路径上报** — 排除，`return Promise.resolve()`（:907）先于观测段；测试断言 recs 不增长。
6. **观测分片缺席开销** — 排除，`typeof zuPerfOlderWrapped === "function"` 一查，其余全跳；专用测试在。
7. **pace initialHit 与观测 trigger 判定分歧** — 排除。两处共用同一 `firstSeen` 变量（同一调用内），pn 与 t0 差微秒级；仅 5000ms 整点跨越的理论毛刺。
8. **`ZU_PATCH_STORE_PERF_AT`/`SCROLL_AT` 跨 store 串用** — 基本排除。store 引用单例（`ZU_PATCH_STORE_REF`），apply 时置值、teardown/关闭复位 -1（:1546/1552/1587）；首调豁免另有 per-wrap `callsSeen`。
9. **非数字 id 回退重新引入切会话误记** — 部分排除：切换被检出时复位先于一切（:614 在 dedupe return 之前，A→B→A 也复位）；残留误记只发生在 M1 的门控场景，已并入 M1。
10. **>2^53 精度丢失导致假"变小"** — 排除。Number 折算单调：真值 b>a 时折算后不可能 b'<a'，只会坍缩为相等→不记（漏记方向正确）。
11. **`zuPerfStop` 后迟到上报复活数据** — 排除。stop 置 `zuPerfS=null`（:278-281），`zuPerfOlderWrapped` 首行守卫挡下。
12. **timelineMarker 行造成独立误记源** — 排除（见 m2 末）。
13. **q=measured 但行数 null 名不副实** — 排除。§B 明文"读不到为 null"，measured 指向 ms/ok 本身。
14. **快照加 `wrapped` 字段破坏严格形状消费者** — 排除。全库无对 older 快照的 deepEqual 整形断言；消费者仅 tooltip `perf.older.events`（781-783），对条目按字段取值、缺字段显"—"，混环安全。
15. **明细环混放致下游读到 undefined** — 排除。消费者仅 tooltip（zuRcTipEvtVal/Detail 按 `ctx.mode` 分流）与「补页耗时」卡（`typeof last.ms === "number"` 判再取）；report/settings 走通用字段遍历。
16. **文案问题** — 除 m2 的「向上补页」断言过强外，三句新文案中英成对、`zuRcFmtMs(null)`→"—" 安全、`ZU_RC_TIP_EVT_NAMES.older` 在册；「行数没变不等于加载成功」「首调 / 刚挂载」如实。

## 变异清单与红绿

| # | 变异（快照内） | 结果 |
|---|---|---|
| MUT-1 | 删除 sidCheck:614 复位行 | 杀死（test 29「切会话不误记」红） |
| MUT-2 | 包装 `.then` 去 rejection handler | 杀死（test 55 红 + node `unhandledRejection`） |
| MUT-3 | `if (!numeric \|\| b < a)` → `if (!numeric)` | 杀死（test 28、27 红） |
| MUT-4 | `/^\d+$/` → `/\d+/` | 杀死（test 28 红） |
| MUT-5 | `ok: rec.ok === true` → `ok: !!rec.ok` | 杀死（test 30 红） |

5/5 被杀，无存活变异（等价变体 `b<=a` 未试杀——其行为差异恰是 s4 建议锁定的边界）。验证用例（预期红）：V1→M1、V2/V2b→M2、V4→m1 全部按预期失败，证实三条均为活缺陷。

## 测试计数

- 基线三文件（tap）：119 pass / 0 fail / 0 skipped。
- MUT-1/3/4/5 合跑 observe：33 tests，4 fail（27/28/29/30），余绿。
- MUT-2 单跑 patches：56 tests，1 fail（55）+ unhandledRejection。
- 审查用例文件（快照内，未回填活动树）：tests/zz-review-older.test.cjs、tests/zz-review-older-patches.test.cjs、tests/zz-review-harness.cjs。
- 测试后快照源码已还原为改动前基线（`diff -q` 校验 patches 一致、observe 无差异输出）；活动工作树全程未写。
