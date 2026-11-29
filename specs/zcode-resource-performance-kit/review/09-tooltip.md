# 09 · 六 Tab Tooltip（zuRcTip）独立审查

- 审查基线：快照 `/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.Bn9u8BAMS1/rc`（rsync 自活动树、除 .git），`file:line` 以快照为准。
- 对象：`src/overlay/05-resmon-tooltip.js`（1170 行）、`tests/overlay-resmon-tooltip.test.cjs`（19 例）；依赖只读：`05-resmon-store.js`、`05-resmon-registry.js`、`05-resmon-zz-boot.js`、`05-perf-observe.js`（并行修改中）、`sysmon-client.cjs`、`src/overlay/00-boot-state-i18n.js`。
- 全部测试经 `/tmp/rc-guard/run.py` 看门狗执行；基线 `node --test tests/overlay-resmon-tooltip.test.cjs` 19/19 绿；`python3 scripts/build_overlay.py --check` 通过。

## 结论

无 BLOCKER；1 项 MAJOR：默认配置下详情 Tab 对「顶栏已关」指标恒显「— 采集中…」（伪采样态，永远不会有数据）。

## BLOCKER

无。

## MAJOR

### M-1 详情 Tab 对顶栏关闭的指标恒显「采集中…」——noGate 绕过了展示门，但采样门是同一个开关

- 位置：`src/overlay/05-resmon-tooltip.js:128-147`（`zuRcTipView` noGate 强制 `metricOn`）、`:586-600`（系统 Tab 无条件渲染 GPU/温度/电池/进程/开机时长 kv）、`:606-628`（Electron Tab 同）；根因跨模块：`src/overlay/05-resmon-registry.js:220`（`zuRcRcBlock` 只上报 `cfg.metrics` 已启用 id）→ `sysmon-client.cjs:136-139`（`rcNeeds = metrics ∩ scopes` 决定采样与入帧，`:1883` packV2 同门）→ `src/overlay/00-boot-state-i18n.js:695-697`（Tooltip 打开 details=true 时 V1 cfg 才放宽 cpu/mem/disk，`zuRcRcBlock(state.sysmonCfg, details)` 不放宽 V2）→ store 侧 `05-resmon-store.js:276-279`（V2 已到 + 样本缺席 = `loading`「采集中…」）。
- 规格冲突：`specs/resource-center-ui.md:72` 明言 `metrics` 是「显示意愿｜否（顶部展示门；详情有需求才采集）」——展示门不参与采样；tooltip 分片头注释同样引用该语义。实现里采样门复用了展示门，且详情需求未回填采集块，两者矛盾。
- 实证（快照内探针，已删）：按生产形态只喂已启用指标（cpu/memory/storage/network × 三范围）的 V2 帧、默认配置（diskIo/gpu/temperature/battery/processes/uptime/performance 默认关）打开系统 Tab，GPU/温度/电池/「进程/开机时长」全部渲染为 `—` + 「采集中…」；表头状态词却是「实时」（`zuRcTipStatus` 只查 cpu/memory/storage/network，`05-resmon-tooltip.js:180-199`）——页内自相矛盾。总览行有门过滤不受影响；总览帧卡经视图门显「—」正确。
- 为什么是问题：默认配置开箱即现，5+ 行永久伪「采集中」，用户会一直等待不会来的数据；「— 不是 0」的状态语义（§B）被滥用了。M-1 的观测入口（performance:electron/plugin）走 05-perf-observe 本地 publish，不受此门影响，属另一条链。
- 修法（二选一，跨模块协调）：① `zuRcRcBlock(cfg, details)` 在 `details=true` 时上报全注册指标（符合 §D「详情有需求才采集」，改 registry+boot 各一行）；② tooltip 的 noGate 视图对「指标关 + 无样本」给「已关闭」而非「采集中…」（改 `zuRcTipView` 传 `metricOn` 真值进 ctx，store 按 ctx 区分）。

## MINOR

1. **Electron Tab 上行速率重复渲染**：`05-resmon-tooltip.js:614-615` 先拼 `netSub = " · " + net.sub`，但 `zuRcTipVal(net)`（`:249-265`）已把 `view.sub` 渲染进 subs。探针证实 `↑28 KB/s` 出现 2 次（「↓180 KB/s · ↑28 KB/s · ↑28 KB/s（部分）」）。修法：`netSub` 只保留 `（部分）` 标注，去掉重复的 `net.sub`。
2. **任务耗时表三列未转义**：`05-resmon-tooltip.js:708-710` `t.avg/t.p95/t.max` 原样直插 `<td>`（任务名已 `zuRcEsc`）。数据经 `zuRcSCleanObj` 清洗、当前生产者为枚举名+数字，无可达攻击路径；但 store 头注释明言帧按不可信输入处理，此处是转义面唯一缺口。修法：`zuRcEsc(String(...))` 或经 `zuRcFmtMs`。
3. **`ZU_RC_TIP_SUB` 未声明**：`05-resmon-tooltip.js:985/993/994` 使用，顶层 `var` 声明区（`:7-20`）没有它。overlay.js 为非严格 IIFE（`overlay.js:40`，:15257 的 "use strict" 属补丁包装函数），退化为 window 隐式全局，跨代际残留；违背本分片「顶层只声明 var 与 function」的自约束。修法：补 `var ZU_RC_TIP_SUB = false;`。
4. **双重转义（当前恒等，潜在）**：`zuRcTipTbl`（`:239-243`）对调用方已 `zuRcEsc` 的 headers 再转义一次进 `data-label`；`zuRcTipPerf` 的 `conflictTxt`（`:771-773`）对内层 `zuRcEsc(signals)` 结果整体再转义。现有字符串均不含 `&<>"'` 故为恒等；一旦文案加入实体字符即显示 `&amp;`。修法：统一「调用方传原文、小件内统一转义」单向约定。
5. **默认 Tab 与 demo/规格偏差**：`zuRcTipDefaultTab`（`:883-888`）首循环对 `activeScope === "system"` 无视皮肤直接回 "system"；demo `getDefaultTab()` 是 `skin==='C'?cfg.active:'overview'`，plans/01 明言「A/B→总览」。A/B 用户（activeScope 残留 system）悬停默认落系统 Tab。修法：首循环并入 `cfg.skin === "C"` 条件。
6. **详情 Tab 趋势块缺趋势指标选择器**：demo `trendBlock`（demo/index.html:44）在 system/electron Tab 也有 `#trendMetric` 下拉；实现 `zuRcTipTrendBlock`（`:338-367`）只有 1/5/15 周期段，指标选择只在总览趋势有（`zuRcTipTrendOverview`）。属 demo 功能面收缩，规格 §B 未硬性要求，记为部分实现。
7. **总览长任务卡与帧卡observe门不一致**：帧卡经视图门控（观测关→「—」），长任务卡 `:483-487` 直读 `zuRcTipPerfSnap()`/本地样本，不受 `cfg.observe` 门控；若 perf-observe 停止后快照仍带旧 `longTask` 或 `zuRcSLocal` 残留，总览会在「观测暂停」下显示旧计数。取决于 05-perf-observe（并行修改中）的停止行为，见待验证假设。
8. **停留期间年龄冻结**：无时钟驱动重渲染（仅 store 通知驱动，`:1080-1083`），数据停更后 foot「最后样本 X 前」与过期子行年龄不再走动。规格未要求时钟，属已知取舍，建议设置页或报告侧不要复用同一假设。

## 测试缺口（变异未被杀死清单）

基线 19/19 绿后，在快照 `src/overlay/05-resmon-tooltip.js` 直改（`readOverlayPart` 直读分片，分片直改即生效），全部经看门狗跑：

| 变异 | 期望变红 | 实际 | 结论 |
|---|---|---|---|
| M1 去 `zuRcTipEvtDetail` 的 `zuRcEsc`（`:835`） | 诊断时间线用例 | `fail 1` | 已锁定 |
| M2 性能 Tab 去 `!cfg.observe` 门（`:730`） | 「观测关闭」用例 18 | `fail 0` | **缺口**：用例 18 未桩 `zuPerfSnapshot`，`perf` 为 null 走 `!perf` 早退，`!cfg.observe` 分支从未被测；应加「observe=false + started 快照桩」断言整页 warn |
| M3 dispose 去掉 `document.removeEventListener("pointerdown", …)`（`:991`） | dispose 无残留用例 13 | `fail 0` | **缺口**：只断言壳不在，未断言 document 监听表清空；测试 DOM 的 `listeners` Map 可直接断言 |
| M4 `zuRcTipDefaultTab` 兜底改 `"system"`（`:887`） | 任意 Tab 用例 | `fail 0` | **缺口**：测试全部显式传 tab，`tab` 缺省与默认 Tab 规则零覆盖（含上面的 A/B 偏差） |
| M5 总览去 `!cfg.metrics[id]` 行门（`:455`） | 真实联动用例 19 | `fail 2` | 已锁定 |
| M6 `zuRcTipShow` 去 `anchor.isConnected` 守卫（`:999`） | 任意用例 | `fail 0` | **缺口**：+N 菜单依赖的锚点失联合同无回归锁定；加「append 后 `remove()` 锚点再 show」断言不开 |

## 待验证假设

1. `05-perf-observe.js` / `05-perf-patch*.js` / `05-resmon-settings.js` / `05-resmon-topbar.js` / `05-resmon-report.js` 正被并行修改，本次按快照中间态只读：性能 Tab 依赖的 `perf.started/observations.frame/longTask.supported` 形状、观测关闭后快照是否回 `started:false` 并清 `zuRcSLocal` 旧样本（决定 MINOR 7 是否升级）、M-1 若按修法②处理时 performance 本地链的交互，均须待其定稿复核。
2. 诊断 timer 事件展开后显示 `ctx.src`（`:820`，截 40 字符）：生产者 `zuPerfTimerRecord` 存 `rec.name`（截 80）/`rec.loc`（截 120，tooltip 不渲染 loc）。T1 默认关；timer 名实际内容待 05-perf-patches 定稿确认不含路径/URL 片段。
3. A/B 皮肤 + `activeScope=system` 默认落系统 Tab（MINOR 5）是否为有意特判——若是，应在 plans/01 补记并改 demo 对照。
4. `zuRcTipStatus`/`zuRcTipShellHtml` 无 try 包裹，依赖 `state.sysmonCfg` 在顶栏可用前已完成归一化（00 分片 boot 顺序）；未构造出 cfg 为空的现实路径，未列为缺陷。

## 已核对无问题项

- **功能完整性**（对照 plans/01 Tooltip 六子节 + demo 六 Tab 函数）：壳与定位（450px/max-width−16/max-height−54、右缘对齐锚下+7、legacy 翻转、窄屏分组卡、禁横向滚动）、六 Tab 与禁用范围隐藏、当前 Tab 失效回总览、head 五件套、foot 采样节奏/质量/报告入口、pin 语义（hover 宽限 260ms / pin 立即 / 进入浮层保活 / 点 pin 切换）、Esc 优先级（设置>菜单>tooltip）、外点（`.zu-rc-root,.zu-rc-menu` 让位顶栏协议）、指标高亮（`ZU_RC_TIP_METRIC` + `.zu-rc-hl`）、刷新保留 Tab/周期/趋势选择/筛选/排序/展开/滚动/焦点——除 MINOR 5/6 外均为已实现。
- **数据真实性**：总览 10 行不含 performance、帧 P95 单次渲染（M5 变异证明门被锁定）；观测关闭性能 Tab 整页 warn、总览帧卡「—」不冒 0；`—`/不适用/共享进程/过期灰显+时长/`≈`/partial/错误+重试（`pluginRequest("sysmon-refresh",{})` 恰一次）语义齐全；格式化抽验 `8.6G / 16G`、`↓2.4 MB/s ↑460 KB/s`、`2d 5h`、`286 MB / 42 MB`、`52°C`；趋势断口两段折线、周期切换点数收窄、无样本不画假趋势、% 轴钳 100、混口径不并轴有注记、温度/电池非系统列「不适用」。
- **XSS/转义**：指标名/原因/来源/事件明细（`src`、窗口号）/进程类型/卷名/存储 label/任务名/option/title/aria-label/data-label 全走 `zuRcEsc`（M1 变异证明被锁定）；事件委托 `closest` 白名单只认 `data-zu-rc-*` 属性，无类名注入面（除 MINOR 2/4 两处）。
- **隐私**：无完整路径/URL/按键/正文/凭据；进程表仅 type+PID+CPU+工作集；进程数「显示 4 / 7（超出省略）」如实标注；时间线「本窗口 · 匿名会话 · 本地样本」「仅时间相关，不能自动归责」；`e.w` 截 6 字符。
- **生命周期/热路径**：body 级单例 + `-webkit-app-region:no-drag`；无 window scroll/resize 监听（重定位挂数据拍与交互后）；签名幂等不重建；焦点在浮层内冻结重建、失焦恢复；关闭态 `zuRcTipWants` 零采样意愿；dispose 摘壳+清 document 监听/订阅/定时器、可重建（M3 暴露的只是测试缺口，实现本身在）；关键交互同步落地不依赖 rAF（遮挡冻结可用）；样式内嵌壳内随壳摘除，全部 `.zu-rc-*` 命名空间。
- **合同**：`zuRcTipShow` 的 `anchor.isConnected` 守卫在场（`:999`，M6 证明无测试锁定但实现未破）；`zusage3.resTab` 写 `JSON.stringify`，快照内设置页 `zuRcSetTabGet` 已同时接受裸串与 JSON 串（`05-resmon-settings.js:120-128`），两侧一致；boot 门面 `__zusageRc.tip/tipHide` 与 dispose 链（`zuRcTipDispose` 在 `zuRcDispose` 首位）接线完整。
- **构建/分发**：`build_overlay.py --check` 通过（分片↔产物一致）；`sync_plugin.py --check` 未跑（简报允许，非本域必需）。
