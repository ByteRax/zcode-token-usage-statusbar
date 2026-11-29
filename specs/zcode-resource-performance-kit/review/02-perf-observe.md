# 独立审查报告：渲染端只读性能观测模块（perf-observe / zuPerf）

- 审查对象快照：`/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.jLSL4Rq6Jc/rc`（活动树同提交基线；`file:line` 以快照为准）
- 依据：specs/perf-observe.md、specs/resource-performance-center.md（§2/§4/§7/§10）、specs/resource-center-interfaces.md（§B.5，line 227）、specs/perf-lag-reduction.md（规则 5/10/11/12/18/19/21）、plans/05、phase0/05-observe-port-design.md
- 测试：全部经 `/tmp/rc-guard/run.py` 看门狗；基线 `overlay-perf-observe(20) + overlay-lifecycle(38) + turn-stats(77 含 runtime-bridge 11) = 135+ 全绿`；变异 6 组（5 杀死、1 幸存＝测试缺口）

## 结论

无 BLOCKER；3 个 MAJOR（全部集中在 T1 实验链与「有提交无帧」判定口径，不破坏既有 Token/速度/费用/逐问统计链，不影响主链行为）。

## BLOCKER

无。

## MAJOR

### MAJ-1 无有效帧但有提交时判定为「流畅」，直接违反 specs/perf-observe.md §C

- 位置：`src/overlay/05-perf-observe.js:112-114`
- 原文：`if (!fs.n) { return (commitRate > 0) ? { zh: "流畅", en: "Smooth", color: "#3fb950" } : { zh: "空闲", ... }; }`
- 规格（specs/perf-observe.md line 77）：「无有效帧时 commitRate===0＝『空闲』，**否则不宣称流畅（有提交无帧不算流畅）**」。代码在 `fs.n===0 && commitRate>0` 时恰恰宣称「流畅」。真实触发场景：主线程被单个超长任务占死 ≥30s、rAF 一帧都没能落环，而 store 提交（MO 旁路计数）照常到达——此时 `fs.max==null` 连「卡死/刚卡过」分支都进不去，最终显示绿色「Smooth」。行内注释自认「按上游语义」，但本仓规格是验收权威。
- 修法：该分支改为非绿色中性态（如「无帧样本/未知」，`color` 用灰或 null），或直接按规格在 commitRate>0 时复用 tier==null 的未知呈现。
- 测试缺口：见 G1——现有 20 条用例无一覆盖此分支，变异幸存。

### MAJ-2 T1 记录契约断裂：补丁侧按冻结接口发 `{interval,name,loc}`，观测侧按 `{delay,src,invoker}` 收

- 位置：发送方 `src/overlay/05-perf-patches.js:895` `zuPerfTimerRecord({ t, mt, ms, interval: d, kind, name: zuPatchTimerSrcOf(handler), loc: caller.loc || "" })`；接收方 `src/overlay/05-perf-observe.js:812-819` 读 `Number(rec.delay)`、`rec.kind`、`rec.src`、`rec.invoker`。
- 冻结接口（specs/resource-center-interfaces.md:227）：`rec = { t, mt, ms, interval, name, loc }`——发送方是对的，接收方错。后果（逐字段实证）：`Number(undefined)→NaN→delay 恒 0`；`zuPerfTrunc(undefined)→""→src 恒 "anonymous"`；`invoker 恒 ""`。即 T1 明细与 `timer` 事件（line 825 的 `delay`）里**原定间隔、handler 名、调用方 basename:line:col 全部丢失**，观测实验产出的核心字段是占位假值。
- 修法：接收方按冻结接口改读 `rec.interval/rec.name/rec.loc`（一行映射），并让发送/接收共用同一常量名。
- 测试缺口：见 G2——`tests/overlay-perf-observe.test.cjs:626` 起的 T1 用例自己按接收侧字段名喂 `{delay:120, src, invoker}`，锁错了契约，真实发送方形状无测试覆盖。

### MAJ-3 `timer.supported` 恒 null、快照缺 `lost` 位：报告永远显示「T1 未采集」

- 位置：`src/overlay/05-perf-observe.js:248`（`timer: { supported: null, ... }` 初始化后**全模块无任何赋值点**，`grep timer.supported` 仅 1205 读取）；`05-perf-observe.js:1205` 快照 `timer:{supported, count, max, epoch, detail}` 无 `lost` 字段。
- 规格：specs/perf-observe.md §B T1「`timerSnapshot={supported, lost, epoch, count, max, detail}`；关/暂停为 null；曾装后被宿主替换记 `lost`，与『没装上』（supported=0）分列」。phase0/05 line 27 同。
- 消费者实害：`src/overlay/05-resmon-report.js:406-414` 判 `tm.supported === true` 才输出采集结果——当前恒走 else，T1 装上并在记录时报告仍显示「T1 定时器归因：未采集（实验默认关闭，或宿主包装不可用）」；`tm.lost` 恒 0，丢代际不可见。
- 修法：T1 包装装卸点（`05-perf-patches.js` 的 `zuPatchTimerProbeSet`）经既有门面把 applied/lost 同步进观测状态（如 `zuPerfTimerRecord` 之外新增一个 capability 通知，或在 collect 拍对账 `zuPatchStatus()`），快照补 `lost` 字段。

## MINOR

1. **MO attributeFilter 只盯 `data-projection-seq`，原地改 sid 的切换检测延迟**（`05-perf-observe.js:558`；判定消费在 604-636）。规格 §B 切换入口含「MO 原地改 `data-session-id`」，但过滤器不含该属性——sid 变了而 seq 未变时不触发，要等下一次 seq 变更才被 `zuPerfSidCheck` 发现；>150ms 的延迟会让 A→B→A 合并窗失效、切次虚增。宿主实机是否「sid 变必伴 seq 变」未验证（见待验证假设）。建议 filter 加上 `data-session-id`。
2. **`performance:plugin` 无样本周期发布 `state:"ok", value:0`**（`05-perf-observe.js:1034-1051`，`maxP95` 初值 0）。任务在 30s 窗内无实跑时 p95 全 null，`value` 仍以 0 发布——总规格 §4「value null 表示未知，不是 0；有效 0 必须保留」。应发布 `value:null`（或 state 用 loading）。
3. **`track` 插桩把被空闲门挡掉的帧也计入**（`src/overlay/12-instance-mount-and-boot.js:1224` 外壳包装整函数 + `05-resmon-zz-boot.js:75-83` 壳对每次调用计墙钟）。规格 §F：「`track` 空闲门照旧，`zuPerfMark` **只计实跑帧**」。现壳对每次调度帧（含 ~0ms 的门控早退帧）都 `count++`，internal 的 track count/avg 被空闲帧稀释（p95/max 不受影响）。可在 track 体内实跑分支自行打点，或壳侧忽略 <0.5ms 样本。
4. **collect 拍尾部重排不校验 `zuPerfS === s`**（`05-perf-observe.js:1060`）。若拍体内发生同步 `zuPerfStop`（现仅错误熔断 `zuPerfBumpErr`→stop 一条路径，各子步骤均有内层 try/catch，概率低），1060 会在 stop 之后重挂孤儿定时器；与再次 `zuPerfStart` 叠加时该孤儿会以新代状态跑一拍并把 `s2.collectTimer` 清 0 而不清真实句柄，形成双倍拍频。建议 1060 前加 `if (zuPerfS !== s) return;`。

## 测试缺口（变异未被杀死清单）

| 变异 | 期望变红 | 实际 |
|---|---|---|
| MUT1：`zuPerfStop` 删 `s.perfObs.disconnect()`（分片） | `overlay-perf-observe`「启停幂等」 | 变红（fail 1）✔ 已杀 |
| MUT1-artifact：同一变异打在 `overlay.js` 产物 | `overlay-lifecycle.test.cjs`（读产物） | **38 pass / 0 fail，幸存**——产物级生命周期夹具完全不触碰 perf-observe 的 dispose；dispose 覆盖仅在分片级测试 |
| MUT2：删 `zuPerfStart` 幂等短路 | 「rAF 单链守卫」 | 变红 ✔ |
| MUT3：`zuPerfSync` 主开关恒 true | 「zuPerfSync：主开关关 → 不启动」 | 变红 ✔ |
| MUT4：`zuPerfRingPush` 去掉环形回绕（ring 无上限） | 「帧环封顶 7200」 | 变红 ✔ |
| MUT5：删 `__zuOwnListener` 直通（05-perf-patches.js） | `overlay-perf-patches.test.cjs:302`「自有订阅直通」 | 变红 ✔ |
| MUT6：「有提交无帧」分支改恒「空闲」 | 任意用例 | **20 pass / 0 fail，幸存**——MAJ-1 的分支无任何测试覆盖 |

- G2（非变异、契约级）：T1 用例按接收侧字段名自喂记录，发送方（冻结接口形状）→接收方的真实链路无测试；若补一条「按 `{interval,name,loc}` 喂入，断言 delay/src/invoker 正确落值」的用例即可杀掉 MAJ-2。
- G3：无任何用例断言 `timer.supported`/`lost` 会变为非 null，MAJ-3 无保护。

## 待验证假设

- 宿主（ZCode 4.0.0）在分栏内原地切会话时，`data-session-id` 变更是否总伴随同批次 `data-projection-seq` 变更（决定 MINOR-1 是实际缺陷还是纯防御项）。需真机 CDP 取证。
- `performance.memory.usedJSHeapSize` 在 Electron 44 渲染进程的可用性（快照已按 null 降级，无实机样本）。
- 240Hz 宿主下 frameRing+scrollRing 各 7200 条常驻（约 1–2MB/窗口）的实测内存占用是否如设计预期。

## 已核对无问题项

- **主链零行为改变**：`turn-stats.js` 与基线 diff 纯增量（`__zuPerfNotify` 顶部计数、flush 墙钟上报、`__zuOwnTask`/`__zuOwnListener` 标记、`budgetFloor(wait)` typeof 三重守卫），规则 5/10/11/12 的预算/合并/同步语义逐字未动；`timer.unref` 有 typeof 守卫；07/08/12/05-status-rotator 四个分片与基线 diff 各仅一行 `zuRcMarked` 包装（18b/19 的体内测量点未动）。
- **热路径开销**：`__zuPerfNotify` 仅赋值+自增（µs 级）；`zuPerfMark` 纯算术+ring push；rAF 每帧无 DOM 查询/几何读取（pane 采样 250ms 节流、DOM 全量计数 60s 节流，均在规格预算内）；无深拷贝、无整串构建。
- **直通与登记表**：`__zuOwnListener` 直通成立（MUT5 已验）；`budgetFloor` 在注册表缺席/旧代（`typeof window.__zuPatchRegistry?.budgetFloor === 'function'`）安全直跳。
- **生命周期**：stop 幂等撤 PO/MO/rAF/监听/定时器/全局 hook（MUT1/MUT2 已验）；dispose 链先停 perf 再走旧链；热重载经 `__zusageDispose` 首行整链拆除、`zuPerfArmDisposeChain` 同一性检查防重复包链；stale() 在 rAF/MO/collect/observer 回调入口自卫；移动模式 `__zusageMobileMode` 不挂载（有测试）；`pagehide` 全撤。
- **隐私**：keydown 只记 `performance.now()`，不读 key/value；LoAF 脚本只留 basename（data:/blob: 置空、截 64）、invoker 截 120；T1 只取 handler.name≤80 与 basename:line:col≤120、自身栈不计；sid 进事件走哈希、进快照截 8 位；webview 只读结构存在性；`FATAL.perf` 仅 `{on,t,err}` 数值；无 localStorage、无 CDP、无遥测；事件 store 上限 200 条、字符串入库截 128。
- **单例与降级**：PerformanceObserver 单实例双 observe、延迟首挂 + try/catch → supported=0 不模拟；全部 ring 有界（MUT4 已验）；heap/turns/滚动容器/输入面失配一律 null/`detected:0`，不伪造 0（`performance:plugin` 的 value=0 一处除外，见 MINOR-2）。
- **构建与测试**：`python3 scripts/build_overlay.py --check` 通过（分片↔产物逐字节一致）；`overlay-perf-observe` 20 + `overlay-lifecycle` 38 + `turn-stats*` 88 全绿（看门狗内运行，无看门狗 3 号退出码事件）。
