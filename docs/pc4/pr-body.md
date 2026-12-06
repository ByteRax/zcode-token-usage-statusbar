# fix(pet): PC4 接线收口——九项阻断探针实证修复（chat/grant/天气撤权链生产可达）

## 背景

PR #728 合并的 PC4 Beta 重构经验证线七轮探针实证（R1→R7，报告存档 pc4-review-work/）存在九项接线阻断：生产 wire 上 chat 五动作全灭、grant 链 deny-all（陪伴自动发言不可达）、天气撤权链断、pc4-sleep/config.changed 两腿死代码、环境层天气类别与 degraded 降级不可达、冷却映射错档。本 PR 为验证线代收的修复批，逐项修复并以 R8 探针复验翻转（旧值→新值全录 R8-fix-verify.md）。

## 九项对照（R7 判定 → 修复 → R8 探针）

| # | R7 判定 | 修复 | R8 探针 |
|---|---|---|---|
| 1 | I-P2a chat 五动作 wire 全 invalid | 13-chat handle 入口剥传输键（action/requestId/protocol），烙键形状回归用例锁定 | [C1][C2][C3] invalid→ok；[C4] 保持 |
| 2 | grant 链 deny-all（meta 键门/事件平铺/presNum 无回退） | coordinator grant 键集收编 meta；pc4-event 入口平铺/包裹形状归一（白名单并集+显式包裹优先）；runtime presNum 加 identity 回退 | [G1][E1] invalid→ok；[G3] 生产发真值身份；grant 全链干净态可达 |
| 3 | weather-cancel 撤权链断 | 键表收 consent；actionCancel 接 req 调 syncAuth（撤权清数据停自动复位授权位） | [W1] invalid→ok（撤权代际/清城/停自动全断言） |
| 4 | N1 两残腿 | pc4-sleep 帧消费（intent 归一进引擎）；config.changed 收编 onMainEvent 白名单 | [F1-F3] 保持+消费闭环测试锁 |
| 5 | F-P1-1+F-P2 | mascot update 喂 view/scope（scope=pc4View effectScope；view=consent 门内低频 weather-get 快照缓存，撤权/清城/换城即弃）；env-fx 降级三闸（degraded/恒静态补帧走静态路径 dt=0；changed 改逐键值比较+昼夜桶；longStreak 只随真实动态帧清零；reduced-motion 不推进粒子） | 喂入契约用例+三闸用例全绿 |
| 6 | kindMinCooldown 错档 | 按 PC4_CD_BASE 基类映射（修掉 sedentary displayed 后 lateNight 误吃 30s） | 逐类 ±1ms 边界测试 |
| 7 | 补锁四缺+豁免登记 | K1 真洞补上（petdex-a.b 点号键形漏判→pc4ResolvePath 归类，混写两序测试）；S1 真实语料过门回归（docs/pc4/corpus.json 608 条 validateCorpus ok:true 断言）；S2 裸词摘除（负例锁死）；scene Token 金样恢复 40 项+wraps 适配显式 null；**specs/pc4-behavior.md §6 豁免正式登记**（C3/C5/R2-08/R2-09） | 目标测试 131/131 |
| 8 | 台账诚实面 | v646 行实证措辞改两段式如实（grant 出泡注 factSay 旁路、主链当时 deny-all）；新增 v647 收口行；VERSION 顺延 v647+三处版本钉同步 | 台账文案随 PR 可查 |
| 9 | FATAL 调试埋点 13 处 | 全部摘除（runtime 5/client 2/coordinator 1/bridge 2/core 3；core dbg 保留空函数维持调用点结构） | grep 全零+70/70 绿 |

## 测试与验证

- 域内：五路修复代理目标测试 **351/351 绿**（chat 31/env 22/coordinator 20/config+semantics+dialogue 131/runtime+client 41/env-fx+tokens+wraps 38/core 70——合跑数含交叉）；pet3-loop 6/6、lifecycle/seams/登记守护/mascot 合跑 201/201
- 构建：build_overlay(86 片)/build_pet(17 片)/build_corpus --check/sync_plugin --check 全过；UI 一致性棘轮 0 新违规（收敛 2=FATAL 摘除）
- 探针：R8 全套（probe5/7/8+R2-final 三探针改基线重跑）——R7 全部 wire 失败判定翻转，无新阻断
- 全量 check_all：见 PR comment 回填（run-id）

## 已知继承与未覆盖（如实登记）

- **F-A cacheHit 列锁红**：Usage Inspector 3.0 线（v642）在 zusage.py overview 新增 cache_hit 键未进导出列——fork/main 干净树同红，**非 PC4 引入不代修**，归该域所有者
- 真机 CDP 验收与真机证据入库：合入后首个跟进项（本轮为源级/VM 探针级验证）
- mascot→env-fx 喂入端无直接测试（env-fx 契约已锁，喂入端静态核对）

## 风险与回滚

Beta 无损降级不承诺（GOAL/工作包冻结裁决）；revert 本 PR 即回 v646 形态（未接线骨架）。九项修法全部经 R8 探针在真实分片源 VM 上实证翻转，无 mock 充数。

## 关联

- 验证线报告链：R1-SUMMARY → R2-early/formal-SUMMARY → R2-reverify×2 → R5/R6/R7 → R8-fix-verify（pc4-review-work/）
- 关联 PR #728（PC4 Beta 主体）；D0–D7 全冻结裁决对照见 CONTRACT_LOCK.md
