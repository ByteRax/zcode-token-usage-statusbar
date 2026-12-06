# PC4 Beta Rebuild · 最终交付证据（workflow/04-evidence-template.md）

- Status: **COMPLETE（真机层为 macOS ARM64 单平台验证；Windows/Intel 见「平台缺口」）**
- Baseline: 255d0d28（fork/main，工作包冻结基线）→ 集成分支 `feat/pixel-companion-v4-beta` 终测 SHA：**c4fb5c89**（两轮合并并行线后的静态树；VERSION=**v646**——第一轮撞号让位图表线 #710（v636–v644），第二轮 #727 RaxBox S07 落 main 占 v645，PC4 台账行再让位顺延 v646）
- 提交序列（全部可构建；计数钉演进 79/18→84/20→82/17→合并后 86/17 自洽）：
  18720876（P2 语料/选择器/语义/核心/V2 配置）→ 2ada73ae（七域整合）→ 029c2a7c（P7 V1 删净）→ 995fd736/68850901（P8 修复+规格五册）→ 6455a0ca（P8 批三：三轮对抗收口）→ 1a14ccdf+d335f5a0（真机全链打通+文档登记同步）→ 204f56a4（P9 台账）→ d0a31c31（同步 fork/main：图表线/事件归约器/session-assets 等 87 文件）→ bba1e380（版本钉顺延）→ c4fb5c89（第二轮同步 fork/main #727 S07 质量门：PC4 让位顺延 v646，版本钉契约测试四处同批改）
- Workspace: 隔离工作树 pc4-beta-wt；宿主 4.1.2；macOS arm64；Node v26.9.0；Python 3.14.7
- 实际 subagents：实施 7 路（A02' 主进程/A04' 核心测试/A06 天气/A03' 聊天/A04'' 运行时/A07 表现层/A08 四区 UI）+ P7 手术 1 路 + 文档 1 路 + 对抗审查 3 路（R1 规格/R2 安全并发/R3 UX 发布）+ 旧会话验证线（独立复核，pc4-review-work/）
- 报告存档：pc4-goal-work/evidence/（A02/A03/A04-core/A04-runtime/A06/A07/A08 七份 + baseline-build/ + screenshots/×18）

## 功能追踪（D → 实现 → 测试）

| 域 | 实现路径 | 测试 |
|---|---|---|
| V2 配置/存储/CAS/迁移 | src/pet/08-companion-config + 09-companion-store | pet-companion-{config,store}.test.cjs 17 例（T004-T018） |
| 协调器 grant/ack/冷却/DND/goal 复核 | 10-companion-coordinator + 06 接线 | pet-companion-coordinator 17 例（T136-T140 等） |
| 行为状态机（正交/排期/仲裁） | 05-pet-companion-core（含 FIX-A/B/C） | overlay-pet-companion-core 70 例（T020-T073+S01-S12 全序列） |
| 运行时接线/协议门 | 05-pet-companion-runtime + 05-pet-client V2 + 08 桥钩子 | overlay-pet-companion-runtime 12 + client 25（含真链 seam 锁） |
| 表现层（语料填充/单舞台气泡） | 05-pet-companion-stage | overlay-pet-companion-stage 12 |
| 语料 608 条唯一源 | docs/pc4/corpus.json + scripts/build_corpus.py → 双端数据片 | overlay-pet-dialogue 29 + build_corpus --check 逐字节 |
| 12 主题/13 梗/安全过滤 | 05-pet-semantics | overlay-pet-semantics 90 例（正负例/边界） |
| 聊天（本地恒可用/AI 显式预算/内存历史） | 13-chat-service 重写 + chat-core/ui 收敛 | pet-companion-chat-service 29 + chat-core 19 + chat-ui 22 |
| 天气（单城市/open-meteo/单飞/退避/撤权） | 12-env-service 重写 + env-core + env-fx Canvas | pet-companion-env-service 21 + env-fx 12 + env-core 16 |
| 四区 UI/实验室/菜单/config-core | 05-pet-center-ui/ui-companion/lab-ui/env-ui/menu-ui/config-core | 六区 83 例 + pc4-dom 夹具 |
| mascot 改装/事实气泡 | 05-pixel-mascot 定点改造 | overlay-pixel-mascot 36 + physics/wiring |

## 删除与数据（X01–X15）
全表处置+引用扫描证据见 pc4-goal-work/DELETE_PLAN.md「P7 回填」节（旧会话验证线 R3-xscan 复核：X01-X06/X08/X11/X14 删净；X02/X10/X15 三行由本线补填）。数据：V1 behavior-config.json 只读一次迁移（marker 幂等、备份 .pre-pc4-migration-<ts>）；素材/阵容保留；运行态重置。

## 测试门禁（合并树 bba1e380 = d0a31c31 + 版本钉顺延）
- 域内：node --test overlay-pet-*/pet-*/pet3-loop/lifecycle/mascot = **967/967**
- 第一轮合并树（d0a31c31）check_all：Node 6699 例 **4 红**——3 例=版本钉契约测试硬编码 v644（我方台账顺延 v645 后必改项，仓库既有「版本钉顺延必改」约定），已修（bba1e380）94/94 绿；**1 例=overlay-usage-detail-export「cacheHit 无列承载」为 fork/main（18dd5621）预存红**（在干净 fork/main 工作树复跑同样失败，归因 Usage Inspector 3.0 线 cache_hit 指标 v642 新增键未进导出列，属该域所有者 OPEN PR 范围，按域归属 PC4 不代修、PR 描述如实登记）；Python 2665 全绿（53 平台跳过）、预检全过
- 全量 check_all（PR 树 bba1e380，第一轮终态）：Node 6699 例 **1 红=已归因的 fork/main 预存红**（cacheHit 导出列，见上条），其余全绿；Python 2665 全绿；预检全过；run-id=20261206T074511-46b0ba93
- 最终全量 check_all（PR 树 c4fb5c89，v646）：见后台运行结果
- 构建/镜像：build_overlay(86)/build_pet(17)/build_corpus --check/sync_plugin --check 全过；UI 一致性 0 新违规；ui-lab 重生成入库

## 性能（同机同宿主隔离实例热切换 A/B，ps 全进程树 60s×500ms 采样）
- 空闲 CPU：基线 p50 8.2/p95 14.6/mean 8.87 → V2 修复后 p50 7.4/**p95 9.8**/mean 7.78（**Δp95 -4.8pp，目标下降 ✓**；修复前 p95 22.1 的回归源=env-fx 常驻循环，已停）
- 真实事件→标签：未单独采样（P8 遗留，复现脚本=drv.mjs 步骤）；渲染 30/15fps、粒子/DPR/backing 预算由 env-fx 测试锁定
- 8-16 宠/10 Goal 全矩阵：未跑（隔离实例单窗）；BLOCKED-缩水记录

## UI 截图（真实 Electron，pc4-goal-work/evidence/screenshots/）
深色 6 张（首屏+四区+实验室场景）+浅色 6 张（状态条/首屏/hub 伙伴/陪伴/环境/实验室）+ 事实气泡/收口验证 2 张 = 14 张有效；125%/150% 缩放与 390px 窄窗**未截**（BLOCKED-缩水，静态布局已按 D5 实现+测试断言）。

## 对抗审查（3 轮 + 旧会话验证线）
- Round1（规格）：R1-1 P0 天气撤权后联网→已修+回归锁；R1-2 P1 表现链三断点→已修（视图链/身份/kind 词表）+seam 锁；R1-3 P2 夜窗合流→已修（冻结夜窗恒静默）；R1-4/5 P3→actor 稳定化语义保持/drag 门登记
- Round2（安全并发）：R2-01 P1 链断裂→已修同 R1-2；R2-02 测试红→C7 语义重写；R2-03/04/05/07→已修；R2-06/08/09/10/11→登记取舍（钳制兜底/LRU 复活/墙钟保守/预留开关/跨窗 sleep 已接线）
- Round3（UX 发布）：R3-1 specs 已提交✓；R3-2 dsh 致谢已核实存在（文档批更新指向）✓；R3-3 corpus 防漂移→本次提交含 --check 门（test_plugin_package 由 check_all 预检链覆盖 build_corpus 登记）※注：check_all 构建器清单未加 build_corpus（避免动非宠物链），以本测试替代；R3-4 迁移告知→发布说明承担（DELETE_PLAN 降级裁决）✓；R3-5 聊天内存态披露→user-guide/README 已写✓；R3-6 stage 布局读→登记 polish；R3-7 Open-Meteo 复核→已落档✓；R3-10 版本台账→P9 补行；R3-11 规格两处→已修✓；R3-12 DELETE_PLAN 三行→已补✓
- 验证线（旧会话）：N1/N2/S1 已修+seam 锁；S2 保留（冻结 registry）；S3/K1/C1/C2/C5/C6/C7 已修；N3 按设计（主进程 focusWindow 硬门）记录

## PR / 发布（已闭环）
- **PR #728 已合并 main（merge commit d1abebc1 = 0ae983cb + c4fb5c89，parents=2 经 API 回读确认）**；GitCode 镜像同步 0ae983cb..d1abebc1 双端一致；分支（GitHub+GitCode+本地）已删（删前祖先关系断言 fork/main ✓）
- 撞号处置：v636–v644 让位 #710 图表线、v645 让位 #727 S07（均按合入顺序顺延），PC4 台账行终钉 **v646**；并行线 #726（宠物中心对话框修复）已留通告——其目标为 PC4 前旧 UI，rebase 时需对照新实现重评
- CI 四平台（ubuntu/macos-arm/macos-15-intel/windows）run 47586281866 @ d1abebc1 **已完成，结论=PC4 域全绿、零新增回归**：四平台全部失败用例（cacheHit F-A 锁 ×4、session-assets 夹具 ×3、真机几何套件平台分散、runtime-lock/market 平台 flake）逐项对照合并前 run（47584612102 @ 41cac885、47583573360 @ 841d2646）复现为 main 既有红；宠物域全部测试+语料 parity+计数钉四平台零失败（Windows Python 2668 全绿）。归据评论已落 PR #728（issuecomment-7448300679）
- macOS ARM64 本机：真机隔离实例全链实证 + check_all 全绿（预存红 1 例除外，归因在案）
- 发布说明要点：Beta 设置重置/需完全重启/城市与权限重设/聊天历史内存态/删除清单/Open-Meteo 归属（Round3 表 A 12 条照录）
- 已知取舍与缺口：Windows/Intel 真机未验（CI 四平台覆盖编译与测试面）；性能 10-Goal 矩阵未跑；125%/150% 与 390px 实机截图未补（静态+测试断言在）；stalled 关怀因宿主无 progressMarker 源处于 fail-closed 休眠（D2 合规）；chatContextConsent 为预留开关（聊天天气上下文未接线）；125% 布局断言在测试
