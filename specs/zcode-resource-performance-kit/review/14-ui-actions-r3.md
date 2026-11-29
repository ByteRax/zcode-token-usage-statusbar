# 14 · UI 第三轮修复与主进程动作接线复审（14-ui-actions-r3）

审查基线：只读快照 `/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.nrgwGDG2L6/rc`（rsync 自活动树、除 .git），全部读、跑、变异在快照内；所有测试经 `/tmp/rc-guard/run.py --guard` 执行（Bash timeout 330000），无看门狗退出码 3。基线：5 个 resmon 测试文件 **140/140 通过**，`python3 scripts/build_overlay.py --check` 通过。变异后快照已全部还原并复跑确认。`file:line` 以快照为准。

## 结论

第二轮 UI 条款**全部真实销账**（见销账表）；动作合同逐字段一致、隐私红线在实现层通过。**新发现 1 项 MAJOR：M-1 的采样门放宽（fix A）缺触发接缝——Tooltip 打开/关闭不重发 `sysmon-sub`，放宽与收回在空闲窗口都不生效**（探针实证）。无 BLOCKER。

## 第二轮 UI 条款销账表

| 条款 | 状态 | 证据（快照 file:line） |
|---|---|---|
| 09 M-1 详情 Tab 恒显「采集中」 | ⚠️ 半修：模型侧已修，**触发接缝缺失**（本轮 MAJOR-1） | `zuRcRcBlock(cfg, details)` details=true 上报全 11 项（registry:220-236）；`00-boot-state-i18n.js:681,695-697` 挂 `cfg.rc`；hooks 测试 87-156 锁「recalc 被调时载荷正确」。但 `zuRcTipShow/zuRcTipHideNow`（tooltip:1036-1078）不调 `sysmonWantRecalc`，探针证明 0 次重算 0 次重发 |
| 09 MINOR-1 Electron Tab 上行速率重复 | ✅ | tooltip:639（netSub 只留「（部分）」）；用例 907 断言 `↑28 KB/s` 恰 1 次 |
| 09 MINOR-2 任务耗时三列未转义 | ✅ | tooltip:730-733（`zuRcEsc(ms(t.avg/t.p95/t.max))`）；用例 907 |
| 09 MINOR-3 `ZU_RC_TIP_SUB` 未声明 | ✅ | tooltip:21 顶层 `var` |
| 09 MINOR-4 双重转义 | ✅ | `zuRcTipTbl` 单向约定注释（tooltip:239-243）；`conflictTxt` 先拼原文出口一次转义（tooltip:787-790）。conflict signals 经 `zuPatchExternal` 归一为字符串 kind 列表（patch-registry:422-441），`s.id||s` 取到 kind，非 [object Object] |
| 09 MINOR-5 默认 Tab A/B 偏差 | ✅ | `zuRcTipDefaultTab` 先判 `cfg.skin !== "C"` 回 overview（tooltip:883-889）；用例 814 |
| 09 MINOR-6 详情趋势块缺指标选择器 | ✅ | 趋势块带 `data-zu-rc-trendmetric`（tooltip:444-448）；用例 927 |
| 09 MINOR-7 长任务卡不受 observe 门 | ✅ | tooltip:487-493（`!cfg.observe` → 「观测已暂停」不显残留计数）；用例 887 |
| 09 MINOR-8 停留年龄冻结 | ✅ | 1s 心跳 `zuRcTipAgeStart/Stop`（tooltip:1024-1035：unref、关闭/dispose 即清、stale/mobile 自停）；签名幂等在 `zuRcTipRender`（:966）；用例 849/872 |
| 09 测试缺口 M2/M3/M4/M6 | ✅ 各补 | M2 用例 887（started 快照桩 + observe=false 整页 warn）；M3 用例 849（document 监听表断言）；M4 用例 814；M6 用例 839（append 后 remove 再 show 不开） |
| 11 M-A Tooltip→设置子页接缝 | ✅ | 五子 Tab 带 `data-zu-rc-sub`（settings:903；用例 716 断言恰 5 个）；`zuRcSetOpenSub`（settings:1510-1532，幂等判据 `root.__zuRcSig`，settings:951/migrate 兜底 ：1522）；tooltip `zuRcTipOpenSettings` 直调（tooltip:1131-1147）；真实设置分片集成用例 716（面板开/未开两态、高亮=内容、resTab 裸串、幂等、报告子页可见），变异 4 证明其判别力 |
| 11 m-1 七动作零调用 | ✅ 全接线 | log-config settings:1230 / log-append :1305 / log-status :1333 / caps :1358 / migrate-read :1374 / probe :1407 / lagfix-scan boot:86；lagfix 静态证据经 `zuRcBootScan` 并入冲突门（report:911-930，null→按存在 fail-closed；boot:65-100 单在途 + 8s 兜底 unref） |
| 11 m-2 挂载瞬态双显/双空 | ✅ | `zuRcTopMountPulse` 挂载/隐藏/撤除全部 9 处决策点同步调 `zuRcMountSync`（topbar:112,118,187-189,211-236,263）；用例 1083 |
| 11 m-3 resTab 双编码写入 | ✅ | tooltip 与 settings 均写裸串（tooltip:1133 `lsSet`；settings:141-144 `zuRcSetTabSet`）；读侧双编码兼容保留（settings:131-139）；用例 716 + settings:1053 |
| 11 m-4 muted 枚举 | ✅ | `zuRcTopValCls` 白名单含 muted（topbar:727-729）；用例 1100 |
| 11 测试缺口 frame.sample 无判别力 | ✅ | 用例 topbar:1107（electron '18ms'/blue vs system '99ms'/green 双判别）；变异 5 证明可杀 |
| 第三轮回报 F（设置页接线） | ✅ | 见「已核对无问题项」2-4 |

## BLOCKER

无。

## MAJOR

### MAJOR-1 M-1 采样门放宽缺触发接缝：Tooltip 打开/关闭不重发 `sysmon-sub`，放宽与收回都靠无关事件搭车

- 位置：`src/overlay/05-resmon-tooltip.js:1036-1057`（`zuRcTipShow`）、`:1068-1078`（`zuRcTipHideNow`）、`:1080`（`zuRcTipWants` 返回 `{want,details}=open`）；消费方 `src/overlay/00-boot-state-i18n.js:668-699`（`sysmonWantRecalc` 内读 `zuRcWantsDetails()` 拼 sig，sig 变才重发 `sysmon-sub`）。
- 证据（快照内探针 `/tmp/rc-probe-tipresub.test.cjs`，真实 registry/store/tooltip 三分片装载，`sysmonWantRecalc` 计数桩）：`zuRcTipShow(anchor,'system','',true)` 与 `zuRcTipHideNow()` 后 **recalc 计数 0、sysmon-sub 0**，探针输出 `PROBE-RESULT: tooltip open/close produced 0 recalc calls and 0 sysmon-sub requests`。全仓 `sysmonWantRecalc` 调用点逐一核对（boot:206 主开关、registry:272 配置写、settings:1093、06/09 设置面板、11:1986/1993 compact chip 尾、08:781/1150/1219/1398 V1 chip/格 tooltip、12:1307 dispose）——**没有任何一条挂在 RC Tooltip 的开/关上**；`zuRcTick`（600ms）→ `zuRcTopSync/zuRcMountSync/zuRcSettingsLive` 均不含 recalc，`zuRcOnFrame` 也不含。
- 为什么是问题：fix A 的 sig 变化（`details` 0→1 → `cfg` 放宽 → rc.metrics 全 11 项）只在 `sysmonWantRecalc` **被调用时**才被计算和发送。默认 header 布局 + 顶栏挂载时 `want` 恒真，订阅常驻，rc 块停留在「已启用指标 + details:false」。后果两向：
  ① 打开：空闲窗口（无数据点 reapply、无 compact chip 渲染、无面板操作）下，默认关指标（gpu/temperature/battery/processes/uptime/diskIo）的详情行**永远「— 采集中…」**——第二轮 M-1 症状在其主用例（悬停看详情）原样复现；活跃时段也要等下一个无关渲染才生效，延迟无界。
  ② 关闭：即使放宽已生效，收回同样无人触发——GPU（5s）/温度（10s）/电池（30s）/进程（5s sys 组）等采集器在 Tooltip 关闭后继续运行，直到下一个无关 recalc（可能远超一个采集周期）。简报第 4 问「关闭后立即收回」不成立。
- 测试为何没拦住：hooks 用例 87-156 直接调 `sysmonWantRecalc` 并桩 `zuRcWantsDetails`，只锁「被调时载荷正确」；tooltip 测试把 `sysmonWantRecalc` 桩成空函数（tooltip test:212）。接缝本身零覆盖——与变异 1（打 `zuRcRcBlock` 本体会红）互补而非重复。
- 修法：`zuRcTipShow` 成功置 `ZU_RC_TIP_OPEN=true` 后、`zuRcTipHideNow` 置 false 后各调一次 `sysmonWantRecalc()`（typeof 守卫；sig 去重使幂等）；补「tooltip show/hide → recalc 计数 + sysmon-sub 重发/收回」用例。

## MINOR

### m-A 诊断日志转发链不随已启用配置自恢复：重载/换代后静默断流，主进程仍显示「启用」

- 位置：`src/overlay/05-resmon-settings.js:1225-1249`（`zuRcSetLogConfig`），调用点仅 ：1031（预算）、:1048（开关）、:1081（保留）、:1094（主开关）；无任何装载期调用。`05-resmon-zz-boot.js:245-250` dispose 链调 `zuRcSetDispose` → `zuRcSetLogStop`。
- 为什么是问题：`diagnostics.log` 持久为 true 时，页面重载 / overlay 热更换代后无人重发 `resmon-log-config`，5s 转发链不再装配；而主进程 `resmonLogState.enabled` 是内存态、仍为 true（inject-main.cjs:1915-1917），维护诊断状态行如实显示「启用 · X MB …」（settings:1326-1356）——日志看起来开着，实际不再有任何行写入，直到用户再碰一次日志控件或主开关。功能活性缺陷，不冒数据。
- 修法：分区构建（或 `zuRcSetSync` 首次）时按 `zuRcSetLogWant()` 补一次 `zuRcSetLogConfig()`。

### m-B 转发批次被主进程显式拒答时游标已推进、批次静默丢失

- 位置：`src/overlay/05-resmon-settings.js:1256-1290`（`zuRcSetLogCollect` 逐行推进 `zuRcLogCursor`）→ `:1292-1307`（`zuRcSetLogSend` 回调只 `settle()`，`ok:false` 与 8s 超时同路：不重试、不计数）。主进程写失败（inject-main.cjs:1928-1930 `resmon log write failed`）时这批行永久丢失，且主进程 `dropped` 计数（:1746-1759）不含它，状态行无从体现。
- 为什么是问题：8s 超时丢弃是修复代理声明的设计；但显式拒答同路丢弃没有声明，用户开了日志却丢事件且无任何痕迹。低影响（best-effort 诊断日志），记 MINOR 供确认意图。
- 修法：`ok:false` 时不清游标（下一拍重试同批，主进程按行去重成本为零——行幂等）或至少本地计数。

## 测试缺口（变异记录）

基线 140/140 绿后，变异全部打快照分片源、经看门狗跑，跑完还原并复跑确认绿：

| 变异 | 期望变红 | 实际 | 结论 |
|---|---|---|---|
| 1. registry:222 `if (details) {` → `if (details && false) {`（去 details 分支） | registry「zuRcRcBlock…」+ hooks「sysmonWantRecalc × 真实注册表（M-1）」 | `fail 2/17` | 已锁定 |
| 2. settings:1267 事件行追加 `+ " src=" + String((e.ctx && e.ctx.src) || "")`（混入可含路径/URL 的 ctx 字段） | F1 隐私断言（settings test:1251「无 URL/路径/凭据痕迹」） | `58/58 全绿` | **缺口**：F1 夹具事件不带 `ctx`，`laf`/`timer` 事件的 `ctx.src/invoker`（可含脚本路径/URL，perf-observe:770,831）若被误转发无用例能红。建议夹具加一条 `ctx:{src:'/Users/x/y.js'}` 的事件锁「不转发 ctx」 |
| 3. tooltip `zuRcTipDispose` 去掉 `zuRcTipAgeStop()` | 「dispose 断言 document 监听表清空；年龄心跳一并撤」 | `fail 1/26`（not ok 22） | 已锁定 |
| 4. settings `zuRcSetOpenSub` 去掉 `zuRcSetRerender(root)`（不重渲染） | 「设置入口（真实设置分片集成）…M-A」 | `fail 1/84`（not ok 74） | 已锁定 |
| 5. registry:38 `sample: "electron"` → `"system"`（11 轮残留缺口） | topbar「集成：窗口帧段取 frame.sample」 | `fail 1/39`（not ok 39） | 已锁定（第三轮补的判别力成立） |

注：MAJOR-1 的接缝缺失用探针（非变异）证实——因为没有任何「调用方」可变异，缺口在用例与实现同时缺席。

## 待验证假设

1. MAJOR-1 的实际感知延迟取决于无关 recalc 的发生频率：活跃流式期间数据点 reapply（08:1150）可能数秒一次（搭车生效），空闲可无限期。静态推断，未真机 CDP 验证。
2. pre-v180 旧主进程对 unknown action 是否回执未验证（快照无旧版）：不回执时 log-config 回调不达，转发链会持续以 8s 兜底节奏向不存在的 sink 发批（有界浪费、无挂起）；v180+ 回执 `{ok:false,"unknown action"}` 触发 `zuRcSetLogStop`（inject-main.cjs:3375-3377 + settings:1236），降级成立。
3. m-1→F2 场景（渲染端 localStorage 已清、主进程 `~/.zcode/zcode-lagfix/settings.json` 在）的真实发生率未测；链路本身已验（镜像→`zuRcSetMigrateRaw`→预览/导入）。

## 已核对无问题项

1. **动作合同逐字段一致**（渲染端发出 vs inject-main.cjs:1907-1969 逐字段校验）：`resmon-log-config` enabled:boolean + budgetMB∈[20,50,100,200]（RESMON_LOG_BUDGETS :1602 与渲染端白名单同集）+ retentionDays 1-30 整数（渲染端 Math.round+clamp 后必为安全整数）；`resmon-log-append` ≤20 行×200 字符 vs 主进程 ≤50×512（:1604）；`resmon-probe` timeoutMs 1000∈[50,2000]，渲染端 1s 频控=主进程 RESMON_PROBE_MIN_INTERVAL_MS（:1639），`error:"windows-only"` 精确匹配（:1877）；`resmon-log-status` 返回形状逐字段被消费（enabled/bytes/files/dropped/retentionDays）；`resmon-caps` 并集帧优先（settings:499 `Object.assign({}, mainCaps, store.caps)`）；`resmon-migrate-read` 仅 `{source:"lagfix-settings"}`；主进程异常路径 `handleResmonRequest(...).catch` 兜底回执（:3273）。
2. **三态降级不冒数据不留挂起**：各回调 `stale()` 守卫 + 元素重查（logstat/caps/migrate/probe）；`resmon-log-send`/probe/scan 各 8s 兜底（结算即清 + unref）；probe 8s 超时显「探测超时」；caps 拒答保持「需完全重启」现状；migrate 镜像拒答维持「未检测到」。
3. **隐私边界（重点核）**：转发行字段逐枚举=`"evt "+e.k`（12 个固定 kind，perf-observe:424-985）+ 时钟 + ms 数字 + q∈{measured,estimated}；`"patch "+patchId（13 键枚举）+" "+appliedState（8 枚举）`；**不含 `e.ctx`**（laf/timer 的 src/invoker 可含路径——未转发，但无测试锁，见缺口 2）；`zuRcSetLogLine` 再做非可打印 ASCII 替换 + 200 截断（主进程行上限 512、控制字符/URL/凭据整行丢弃兜底）。迁移镜像：`res.settings`（≤64KB 任意 JSON）逐值 `zuRcEsc(zuRcScrub(zuRcRepShortVal(val)))`（40 截断→脱敏→转义，report:690-752,681-688）；apply 走白名单规则写 `zusage3.sysmonCfg`（report:774-826），全仓无任何 `lagfix.settings.v1` 写点。
4. **采样门成本**：details 只放宽 `metrics`，不触碰 `observations`（T1 timer / anchor 默认关不被打开，registry:220-236 + V1 回退放宽仅 cpu/mem/disk，00:692）；intervals 原样；`performance:*` 无主进程采集器（接口 A.4 镜像/渲染端发布），上报无害。
5. **生命周期**：1s 心跳仅打开期存在（unref、HideNow/dispose/stale/mobile 即清、签名幂等）；状态行 5s 节流、caps 60s+`hasV2` 门、mirror 单次、scan 单在途+8s；probe 1s 频控+8s 兜底、DOM 重查不写死节点；dispose 链（boot:245-250）覆盖 set/patch/perf/store；心跳与转发定时器均有 unref。
6. **M-A 集成与入口**：面板未开→gear.click 复用既有开启链、已开→不再点 gear/不再点导航；`zuRcSetOpenSub` 双形态（子 Tab 名/子页名）、`__zuRcSig` 幂等、焦点经 fid 回归；「诊断报告」落维护诊断 Tab（内容含报告入口，报告子页一步可达），与 09 轮描述的 `sub="maintenance"` 语义一致。
7. **构建/分发**：`build_overlay.py --check` 通过（分片↔产物一致）；`node --check` 级语法由测试装载覆盖；基线与还原后均 140/140。

## 待验证假设汇总

见上节。无新增。
