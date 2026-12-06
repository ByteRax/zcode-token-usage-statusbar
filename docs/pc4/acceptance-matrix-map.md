# PC4 Beta 验收矩阵映射与销账追踪（acceptance-matrix-map）

- 生成日期：2026-12-06
- 基线：worktree `pc4-verify-wt` 提交 `18720876`（feat(pet): PC4 Beta 首批切片）
- 输入：`pixel-companion-4.0-beta-rebuild/tests/matrix.csv`（170 行，T001–T170）、`specs/07-acceptance.md`（G0–G8）、`workflow/02-pr-plan.md`（P0–P9）、本 worktree 实测
- 用途：实施线逐项销账的唯一追踪表。**只允许修改本文档的「状态 / 备注」两列与 §5 台账；禁止删除或重排矩阵行。**
- 本文唯一写入位置：`docs/pc4/acceptance-matrix-map.md`（pc4-verify-wt）。
- **时点快照声明**：本文是基线 `18720876` 时点的状态快照；main 此后已独立推进（含 P7 切换、P8 批三与实景证据入库），`landed`/`pending` 计数不代表 main 现状，销账进度以验收线最新记录为准。§3 的 F1/F2 已在 main 侧独立解决（见该节尾注）。

## §1 概览

### 1.1 按 Gate 分组

| Gate | 主题 | 行区间 | 项数 |
|---|---|---|---|
| G0 | 基线与许可 | T001–T003 | 3 |
| G1 | schema / 协议 / 配置唯一性 | T004–T019 | 16 |
| G2 | 行为与时间语义 | T020–T073 | 54 |
| G3 | 语料 / 任务 / 梗 / 聊天 | T074–T097 | 24 |
| G4 | 天气环境 | T098–T119 | 22 |
| G5 | UI / 实验室 | T120–T135 | 16 |
| G6 | 并发 / 生命周期 / 性能 / 安全 | T136–T154 | 19 |
| G7 | 删除 / 构建 / 非宠物回归 | T155–T162 | 8 |
| G8 | 真实平台及 PR 发布 | T163–T170 | 8 |
| 合计 | | | **170** |

### 1.2 按验证手段（matrix.csv `level` 列原文）

| 验证手段 | 项数 | 行区间 | 说明 |
|---|---|---|---|
| audit | 3 | T001–T003 | 审计落档，非自动化测试 |
| unit+integration | 62 | T004–T019、T074–T097、T098–T119 | 每行同时含单测断言与集成路径；落地时按行拆为 Node 单测（VM 切片）与主进程/注入集成测试 |
| fake-clock | 54 | T020–T073 | 全部可落在纯引擎单测：注入 now()/wall()/rng()，无真实定时器 |
| concurrency+performance | 19 | T136–T154 | 并发语义可单测（fake-clock 并发）；性能三行（T147–T149）需真机采样 |
| ui+electron | 16 | T120–T135 | Node VM 测试 + 真机 CDP 场景（ui_visual_accept 模式） |
| build+regression | 8 | T155–T162 | 构建校验命令 + 既有套件回归 + 真机补验 |
| release+real-platform | 8 | T163–T170 | 真机 / 截图 / 流程证据 |
| 合计 | **170** | | |

### 1.3 当前状态统计（本 worktree 实测，销账后更新本节）

| 状态 | 项数 | 行 |
|---|---|---|
| landed（验收手段已入库且当前可跑绿） | 8 | T074–T078、T080、T086、T156 |
| pending（待实施线补测试 / 补分片 / 补流程证据） | 159 | 其余全部 |
| blocked-平台（缺真机 runner） | 3 | T163、T164、T165 |

## §2 映射总表

约定：

- **状态**三值：`landed` = 验收手段已在本 worktree 入库且当前可执行（现成测试文件 / 构建校验 / 审计产出），指认到现有文件；`pending` = 验收手段尚未入库（测试未写、分片未落或流程未走），给建议产物名；`blocked-平台` = 仅缺真机 runner，写明所需资源。（销账后状态列按 §4 扩展为 `PASS`/`blocked`/`N/A`，属「当前态」与「销账态」两层词汇，不与三值混用。）
- **阶段**列：单一 P 值 = 该行销账所依赖的交付阶段；`P1/P3` 形式 = 测试可在前一阶段引擎切片起步，整行销账须待后一阶段接线完成。
- 测试命名沿用仓库命名法：主进程纯逻辑 `tests/pet-companion-*.test.cjs`，渲染端 `tests/overlay-pet-companion-*.test.cjs`，注入/主进程接线 `tests/inject-pet-companion-*.test.cjs`；真机 CDP 场景按 `scripts/ui_visual_accept.cjs` / `scripts/resmon_live_accept.cjs` 既有模式编写。
- G2 全部 54 行的首选载体是 **`tests/pet-companion-core.test.cjs`**（fake-clock 驱动 `src/overlay/05-pet-companion-core.js` 纯引擎，注入 now/wall/rng）；下表逐行只写用例焦点，避免重复文件名。

| test_id | gate | 验证目标（应存在的可执行物） | 验证方法 | 阶段 | 状态 | 备注 |
|---|---|---|---|---|---|---|
| T001 | G0 | 审计落档 `docs/pc4/g0-baseline.md`：真实 HEAD、MIT 归属、素材来源逐文件清单 | 固定 target/reference SHA 逐文件核对并入档 | P0 | pending | docs/pc4/ 现仅 corpus.json；对照 07-acceptance 硬门禁逐条记录 |
| T002 | G0 | `docs/pc4/g0-baseline.md` 能力清单节：事件桥/构建/通知/天气/模型能力逐项列实测证据 | 读宿主引擎与构建产物取证（bundle 用 LC_ALL=C grep -a），缺失能力列明 | P0 | pending | 禁止凭 DOM 文本猜测终态 |
| T003 | G0 | 隔离 worktree 记录：pc4-verify-wt 独立检出、git status 快照入 g0-baseline.md | 确认用户未提交改动不被 reset/覆盖并留档 | P0 | pending | 本 worktree 即隔离载体，落档即可销账 |
| T004 | G1 | `tests/pet-companion-config.test.cjs`：pc4Defaults 全 schema 经 pc4ValidateDoc 合法，天气/文本/通知 consent 全 false | 首次安装默认文档断言 | P1 | pending | 逻辑已落（src/pet/08-companion-config.cjs），测试缺（§3 F3） |
| T005 | G1 | `tests/pet-companion-store.test.cjs`：V1 有旧选项时一次性迁移，唯一 V2、无双读写、备份一次 | 造 V1 迁移夹具断言 | P1 | pending | 09-store 分片未落地 |
| T006 | G1 | 同上文件：迁移写入前/后中断，重启幂等、V2 原子、备份不重复 | 注入中断点后重启断言 | P1 | pending | 依赖 09-store |
| T007 | G1 | 同上文件：两窗同刻首建仅一个权威配置、revision 一致 | 并发首建竞争断言 | P1 | pending | 跨进程锁沿用 runtime_lock 模式 |
| T008 | G1 | 同上文件：V1 损坏只隔离宠物配置，V2 安全默认 | 坏 V1 夹具断言宿主配置不动 | P1 | pending | |
| T009 | G1 | `tests/pet-companion-config.test.cjs`：schemaVersion=3 fail closed、不覆盖未知数据 | 高版本文档只读写断言 | P1 | pending | pc4ValidateDoc 版本门已落码 |
| T010 | G1 | `tests/pet-companion-store.test.cjs`：截断/重复 JSON 键备份一次、告知重建、无半读 | 坏 V2 夹具断言 | P1 | pending | |
| T011 | G1 | `tests/pet-companion-config.test.cjs`：`__proto__`/constructor/未知字段/Infinity 拒绝不污染 | 恶意键注入断言 | P1 | pending | pc4NormalizePatch 危险段拒绝已落码，待测试锁 |
| T012 | G1 | `tests/pet-companion-store.test.cjs`：两窗同 expectedRevision 写入，一成功一 conflict、回读权威值 | CAS 冲突断言 | P1 | pending | |
| T013 | G1 | 同上文件：磁盘写/rename/锁失败时旧完整文档保留、UI 明确失败 | 注入 IO 失败断言 | P1 | pending | |
| T014 | G1 | `tests/pet-companion-config.test.cjs`：选预设再改 idle 一次 CAS、显示自定义、无 profile 双权威 | 预设补丁序列断言 | P1 | pending | patch 白名单已落码 |
| T015 | G1 | 同上文件：应用任意四预设后天气/文本/AI/通知权限不变 | 预设幂等断言 | P1 | pending | |
| T016 | G1 | 同上文件：fixed 模式缺 providerId/modelId 拒绝、已保存失效显示真实原因 | 跨字段校验断言 | P1 | pending | pc4ValidateDoc 跨字段已落码 |
| T017 | G1 | 同上文件：`native:glm`、越界/未安装 key 拒绝不改阵容 | PC4_PET_KEY_RE 断言 | P1 | pending | 正则已落码 |
| T018 | G1 | `tests/inject-pet-companion-cutover.test.cjs`：V2 renderer + V1 main（或反向）宠物暂停并提示完整重启、不双运行 | 混版本注入切片断言 | P7 | pending | 依赖 09/10 分片与切换 handshake |
| T019 | G1 | 同上文件：完整重启后事件/定时器只注册一次、运行态睡眠清空 | 重启 handshake 断言 | P7 | pending | |
| T020 | G2 | `tests/pet-companion-core.test.cjs`：work chatty 最短窗，15s 前无新 flavor、到期一次 | fake-clock 推进断言 | P1 | pending | 引擎已落码（05-pet-companion-core.js），测试缺（§3 F3） |
| T021 | G2 | 同上：seed max 40s 窗、不提前发 | fake-clock | P1 | pending | |
| T022 | G2 | 同上：quiet 90–240s 共享窗、不提前 | fake-clock | P1 | pending | |
| T023 | G2 | 同上：100 次 thinking/tool/typing/subagent 相位变化，真实标签及时、冷却内最多一条人格台词 | fake-clock 相位风暴 | P1 | pending | |
| T024 | G2 | 同上：持续 tool 至 deadline 只允许一次新台词 | fake-clock | P1 | pending | |
| T025 | G2 | 同上：工作台词后 2s verified success/error 真实终态更新、人格台词不越窗 | fake-clock | P1 | pending | |
| T026 | G2 | 同上：success flavor 后真实 error 不残留庆祝句 | fake-clock | P1 | pending | |
| T027 | G2 | 同上：阶段 success 且 wholeGoal=false 不庆祝 Goal 完成 | fake-clock | P1 | pending | |
| T028 | G2 | 同上：wholeGoal=true 且 verified 真实完成一次、不重复 | fake-clock | P1 | pending | |
| T029 | G2 | 同上：cancelled/paused 不假成功/错误庆祝 | fake-clock | P1 | pending | |
| T030 | G2 | 同上：相同 seq、较旧 generation、迟到终态丢弃不回放 | fake-clock 乱序序列 | P1 | pending | |
| T031 | G2 | 同上：chatty→quiet→chatty 重采样但不立即连续发言 | fake-clock 模式切换 | P1 | pending | |
| T032 | G2 | 同上：workMode=status 只真实标签+动作、无人格台词 | fake-clock | P1 | pending | 五档 workMode 已落码 |
| T033 | G2 | 同上：workMode=animation 有动作无工作气泡、仍感知 busy | fake-clock | P1 | pending | |
| T034 | G2 | 同上：workMode=off 无工作表现、宿主与通知不变 | fake-clock | P1 | pending | |
| T035 | G2 | 同上：waiting 审批标签优先、无闲聊/梗/关怀抢占 | fake-clock 候选竞争 | P1 | pending | |
| T036 | G2 | 同上：前台 idle 后台 Goal busy 不闲聊、标签不冒充后台 | fake-clock | P1 | pending | 后台 Goal 抑制 dream 已落码 |
| T037 | G2 | 同上：缺 host 信号（unknown 任务）不判完成/卡住/闲聊 | fake-clock | P1 | pending | 接线验收归 P3 |
| T038 | G2 | 同上：正常闲聊，用户 active、全任务 idle 5–8m 一条合格、首次可问候替换 | fake-clock | P3 | pending | idle 窗常量已落码 |
| T039 | G2 | 同上：活泼闲聊 seed min/max 3–7min | fake-clock | P3 | pending | |
| T040 | G2 | 同上：idleMode=off 无自动闲聊/启动问候 | fake-clock | P3 | pending | |
| T041 | G2 | 同上：customMin 2 或 120，区间 [n,n+3] 合法边界 | fake-clock 边界 | P3 | pending | floor/ceiling 常量已落码 |
| T042 | G2 | 同上：闲聊 deadline 前进入 tool，旧排期取消不在工作中发 | fake-clock | P3 | pending | |
| T043 | G2 | 同上：隐藏/失焦再回来重新采样、不补播 | fake-clock | P3 | pending | |
| T044 | G2 | 同上：窗口内切多个 session 不误判应用返回 | fake-clock + 事件序列 | P3 | pending | 接线归 inject-pet-companion-runtime |
| T045 | G2 | 同上：同 appSession 热更新多次，开机问候最多一次 | fake-clock | P3 | pending | |
| T046 | G2 | 同上：22:59:59.999→23:00→05:59→06:00 半开夜段、06:00 不补播 | fake-clock 墙钟边界 | P3 | pending | wall()/now() 双钟已落码 |
| T047 | G2 | 同上：时区/手动时间/DST 跳变，DND 重算、monotonic 冷却不倒退 | fake-clock 跳变 | P3 | pending | |
| T048 | G2 | 同上：暂停陪伴后工作事件/手动聊天，事实与手动不变 | fake-clock | P3 | pending | |
| T049 | G2 | 同上：无活动 120s 且任务空闲进入 doze、无梦话 | fake-clock | P3 | pending | |
| T050 | G2 | 同上：doze 期间推进 8m 不自动发言/唤醒 | fake-clock | P3 | pending | |
| T051 | G2 | 同上：用户活动或任务开始回 awake、无重复唤醒 | fake-clock | P3 | pending | |
| T052 | G2 | 同上：manual loop 中任务启动保持睡眠 | fake-clock | P3 | pending | |
| T053 | G2 | 同上：manual loop→用户 wake，exit→awake | fake-clock | P3 | pending | |
| T054 | G2 | 同上：合格手动睡眠+假时钟，梦话 15–30/30–60min、off 无 | fake-clock | P3 | pending | |
| T055 | G2 | 同上：醒宠工作中另一宠手动睡眠，无梦话覆盖 | fake-clock 双宠 | P3 | pending | |
| T056 | G2 | 同上：16 宠手动睡眠，应用级最多一个梦话、不唤醒 | fake-clock 全 roster | P3 | pending | |
| T057 | G2 | 同上：梦话关闭选趴睡，睡姿仍生效 | fake-clock + 配置 | P3 | pending | |
| T058 | G2 | 同上：连续在场 25min（间隔≤120s）候选一次、展示后重计 | fake-clock | P3 | pending | sedentary 常量已落码 |
| T059 | G2 | 同上：运行 Goal 25m 用户离开不报久坐 | fake-clock | P3 | pending | |
| T060 | G2 | 同上：离开或不活跃>120s 重置连续计时 | fake-clock | P3 | pending | |
| T061 | G2 | 同上：可信 progress marker 8m 不变且安全，一次 gap 关怀不改事实 | fake-clock | P3 | pending | |
| T062 | G2 | 同上：每 30s token/progress 无卡住 | fake-clock | P3 | pending | |
| T063 | G2 | 同上：progressSupported=false 禁卡住不猜测 | fake-clock | P3 | pending | |
| T064 | G2 | 同上：审批等待或无心跳长工具无卡住误判 | fake-clock | P3 | pending | |
| T065 | G2 | 同上：候选后 marker 变化取消过期关怀 | fake-clock | P3 | pending | |
| T066 | G2 | 同上：away=180s 不触发、180s+1ms 最多一次 | fake-clock 边界 | P3 | pending | returnAfterMs 常量已落码 |
| T067 | G2 | 同上：A 失焦 B 聚焦不算离开应用 | fake-clock | P3 | pending | |
| T068 | G2 | 同上：回来仍工作>60s 丢弃回归候选不重复问候 | fake-clock | P3 | pending | |
| T069 | G2 | 同上：23:00 后活跃 10min、lateNight=false 零深夜关怀 | fake-clock | P3 | pending | 深夜窗 23:00–06:00 冻结常量已落码 |
| T070 | G2 | 同上：lateNight=true 深夜 10min 在场工作，一次/夜、共享冷却 | fake-clock | P3 | pending | |
| T071 | G2 | 同上：lateNight=true 且 paused=true 不例外发言 | fake-clock | P3 | pending | |
| T072 | G2 | 同上：久坐 ack 后 8min 卡住再回归，15min 内不发新关怀 | fake-clock 共享冷却 | P3 | pending | |
| T073 | G2 | 同上：久坐/回归/卡住同刻合格只选一条、其余过期丢弃 | fake-clock 仲裁 | P3 | pending | |
| T074 | G3 | `scripts/build_corpus.py --check`（id 唯一+分类配额，实跑 exit=0）+ `tests/overlay-pet-dialogue.test.cjs`：validateCorpus 600 条合规用例 | 生成数据源检查 | P2 | landed | docs/pc4/corpus.json 608 条；overlay-pet-dialogue.test.cjs::validateCorpus 600-entry 用例 |
| T075 | G3 | build_corpus NFKC+casefold+标点归一精确重复拒绝 + 同测试：near-dup Jaccard>0.6 告警不失败 | 规范化+近重复检测 | P2 | landed | 两层校验均已入库（build 期整构建失败 + validateCorpus 用例） |
| T076 | G3 | `tests/overlay-pet-dialogue.test.cjs`：recent exclusion + recentMax 默认 20 只排尾部 | 连续 20 次已展示优先避开 | P2 | landed | pick::recent exclusion / recentMax window 两用例 |
| T077 | G3 | 同上：reproducible with fixed seed + build_corpus 确定性输出（无时间戳、排序稳定） | 固定 seed 相同序列、不固定每舞台同句 | P2 | landed | pick::reproducible 用例 + build 确定性纪律 |
| T078 | G3 | `scripts/build_corpus.py` 双端生成 05-pet-corpus-data.js / 16-corpus-data.cjs，--check 逐字节比对 | 修改唯一 corpus 双端一致、无手写第二词库 | P2 | landed | 实跑 build_corpus --check exit=0 |
| T079 | G3 | `tests/pet-companion-core.test.cjs`：切 6 人格 preset 只影响表达，不改冷却/频率 | preset 切换断言窗口常量不变 | P2 | pending | pick 人格硬过滤已 landed（dialogue::persona filter） |
| T080 | G3 | `tests/overlay-pet-semantics.test.cjs`：classifyTopic 12 主题中英正例循环、弱信号回落 general | 每主题样例分类与置信度 | P2 | landed | classifyTopic positive 循环 + weak-fallback 用例 |
| T081 | G3 | `tests/inject-pet-companion-runtime.test.cjs`：localTaskText=false 监听 spy 不读宿主正文、只结构化事件 | 权限关闭断言 0 正文读取 | P3 | pending | 权限门随 runtime（P3）落地 |
| T082 | G3 | 同上：分类在途撤权，结果/旧 scope 丢弃、无日志原文 | 授权撤销竞态断言 | P3 | pending | |
| T083 | G3 | 同上：sid/turn 变化旧主题不串会话 | scope 键隔离断言 | P3 | pending | |
| T084 | G3 | semantics filterSafeText 代码/URL/路径/secret 剥离（已 landed）+ runtime 隐藏思考/工具输出/其它会话不读取 | 文本边界不读取不匹配 | P2/P3 | pending | filterSafeText 四用例已 landed；事件源边界待 runtime |
| T085 | G3 | `tests/overlay-pet-semantics.test.cjs` 13 梗正例逐项（已 landed）+ P5 渲染端表现/安全降级场景 | 每梗 ≥2 正例正确触发且有表现或降级 | P2/P5 | pending | 触发侧 matchMeme positive 全 13 梗已锁定；表现/降级待 stage/anim |
| T086 | G3 | 同上：负例四类——词边界（dogecoin/sikes）、代码块、否定、引号 | 不误匹配断言 | P2 | landed | word-boundary negatives / code / negation / quoted 四用例 |
| T087 | G3 | semantics 最长别名/显式优先/registry priority 唯一（已 landed）+ core messageId 去重不重发 | 多关键词唯一+重复 messageId 不发 | P2/P3 | pending | 优先级三用例已 landed；messageId 去重待 pet-companion-core 测试 |
| T088 | G3 | `tests/pet-companion-core.test.cjs`：两条消息间隔 29s/30s 梗共享冷却边界、真实状态保持 | fake-clock 冷却边界 | P3 | pending | |
| T089 | G3 | 同上：tool 工作中触梗只附加道具、不抢工作姿态 | fake-clock + 效果断言 | P3 | pending | |
| T090 | G3 | `tests/overlay-pet-companion-stage.test.cjs`（或 CDP 场景）：第三方素材无专属 meme 时通用动作/道具/文字降级不空帧 | 素材降级断言 | P5 | pending | |
| T091 | G3 | `tests/pet-companion-chat.test.cjs`：chatCompleteFn 不存在/预算 0 时本地聊天可用、0 模型调用 | 离线路径断言 | P2 | pending | 基底：13-chat-service.cjs + tests/pet-chat-service.test.cjs（Pet 3.0） |
| T092 | G3 | 同上 + runtime：工作/idle/梦话/关怀/天气多自动场景 chatComplete 调用=0、预算不变 | 多场景 spy 断言 | P3 | pending | |
| T093 | G3 | 同上：明确选 AI 后 send 走真实模型白名单、预算扣一次 | 白名单域+预算断言 | P2 | pending | |
| T094 | G3 | 同上：fixed 模型失效给真实错误、无隐式 fallback/调用 | 失效路径断言 | P2 | pending | |
| T095 | G3 | 同上：余额 1 时两个 AI 发送原子预留、仅 1 有效请求 | 并发预留断言 | P2 | pending | |
| T096 | G3 | 同上：发送后切窗/删除/卸载取消并忽略迟到回包 | 取消代际断言 | P2 | pending | |
| T097 | G3 | 同上 + env：天气附言需独立授权且只附裁剪天气、无坐标/额外联网 | 同意矩阵+载荷断言 | P2/P4 | pending | |
| T098 | G4 | `tests/pet-companion-env.test.cjs`：启动/idle/开关页/自动偏好空城市天气 HTTP=0 | 网络 spy 全场景 | P4 | pending | 基底：12-env-service.cjs 同意门 + tests/pet-env-service.test.cjs（Pet 3.0）；PC4 天气重写待落地 |
| T099 | G4 | 同上：输入城市不授权时 query HTTP=0、明确权限提示 | 未授权路径断言 | P4 | pending | |
| T100 | G4 | 同上：非空城市+同意+点击搜索仅白名单地理编码、歧义不自动选择 | 白名单域断言 | P4 | pending | |
| T101 | G4 | 同上：同名城市多候选显示国家/行政区、选择唯一 placeId | 候选歧义断言 | P4 | pending | |
| T102 | G4 | 同上：4 窗同地点并发单飞一次有效请求、回执一致 | 并发单飞断言 | P4 | pending | 单飞已落码（12-env-service），待 PC4 接线测试 |
| T103 | G4 | 同上：1h 内重复查询复用缓存、不每窗刷新 | 缓存命中断言 | P4 | pending | |
| T104 | G4 | 同上：now=expiresAt 停实时效果、标历史数据 | 过期边界断言 | P4 | pending | |
| T105 | G4 | 同上：A 在途切 B，旧 A 立即失效、迟到回包丢弃 | 请求代际断言 | P4 | pending | |
| T106 | G4 | 同上：在途/已显示时 clear，city=null、取消请求、停自动效果 | 清除语义断言 | P4 | pending | |
| T107 | G4 | 同上：在途搜索/刷新时撤权，取消清缓存、回包不得恢复 | 撤权竞态断言 | P4 | pending | |
| T108 | G4 | 同上：连续失败限流/指数退避、不每 tick 重试 | 退避阶梯断言 | P4 | pending | 退避已落码（12-env-service） |
| T109 | G4 | 同上 + 构建扫描：无 IP 定位请求或入口 | 构建+网络 spy 断言 | P4 | pending | 与 T155 删除扫描联动（X 清单） |
| T110 | G4 | 同上：异常 URL/重定向/私网/超长 payload 拒绝、超时/大小限制生效 | SSRF 注入矩阵断言 | P4 | pending | |
| T111 | G4 | `tests/overlay-pet-companion-env.test.cjs`：WMO 雷/雪/雨/48/45、35C、40km/h 七类匹配、优先级正确 | 表驱动纯函数断言 | P4 | pending | 天气重写（P4）未落地 |
| T112 | G4 | 同上：null/NaN/undefined 温度风速不当 0、不假霜雾或热 | 缺值边界断言 | P4 | pending | |
| T113 | G4 | 同上：-5C 且晴不标 frost | 负例断言 | P4 | pending | |
| T114 | G4 | 同上 + CDP 场景：16 宠多舞台同窗口 ≤1 环境层、无独立循环 | DOM/循环计数断言 | P4/P5 | pending | |
| T115 | G4 | CDP 场景：工作降档帧率 ≤15、粒子 ≤1/3 | 真机帧率采样 | P5 | pending | |
| T116 | G4 | CDP 场景：动态天气后切窗/最小化循环 0、恢复不爆发 | 隐藏态循环计数 | P5 | pending | |
| T117 | G4 | CDP 场景：系统 reduce motion 静态无闪烁、文本可读 | 媒体查询模拟 | P5 | pending | |
| T118 | G4 | 真机 CDP：window 特效下输入/拖动/确认无拦截、宿主布局不变 | 指针穿透实测 | P5 | pending | 合成事件不动 hover 卡，按 tests.md §4 真机走查 |
| T119 | G4 | 审计：`docs/pc4/g0-baseline.md` 天气许可/署名附录、服务适用条件证据 | 天气页与分发核查入档 | P4 | pending | |
| T120 | G5 | `tests/overlay-pet-companion-ui.test.cjs`：伙伴/陪伴/环境/实验室四区唯一导航与控件归属 | VM 结构断言 + CDP 走查 | P6 | pending | UI 四区未落地 |
| T121 | G5 | 同上：应用预设后手动修改，选中与状态正确、不重复写 | 预设+编辑序列断言 | P6 | pending | |
| T122 | G5 | 同上：关闭 care.enabled 细项 disabled 保留值、仅一处编辑入口 | 依赖禁用断言 | P6 | pending | |
| T123 | G5 | 同上：梦话 off 仍可编辑睡姿 | 条件编辑断言 | P6 | pending | |
| T124 | G5 | 同上：天气 UI 六状态（无授权/空/候选/取消/失败/过期）清楚可恢复、不伪成功 | 状态机渲染断言 | P6 | pending | |
| T125 | G5 | 同上：已保存固定模型不在列表时显示已保存不可用、仍可选本地 | 失效展示断言 | P6 | pending | |
| T126 | G5 | 同上：AI 能力缺失时本地入口可用且标本地 | 能力降级断言 | P6 | pending | |
| T127 | G5 | 同上：右键清醒→睡觉→醒来合法菜单禁用/恢复、无多套入口 | 菜单状态断言 | P6 | pending | |
| T128 | G5 | 同上：IME/输入框/模态不吞宿主键、悬停 T/S 合法时触发 | 快捷键边界断言 | P6 | pending | |
| T129 | G5 | `tests/overlay-pet-companion-lab.test.cjs`：实验室模拟天气/AI/通知/睡眠/额度，真实 HTTP/模型/OS 通知/配置写=0 | 隔离 spy 断言 | P6 | pending | 实验室未落地 |
| T130 | G5 | 同上：按时间推进多阈值可复现、退出无监听器 | 快进+清理断言 | P6 | pending | |
| T131 | G5 | 同上：四区和菜单真实主题无硬编码不可读色、选中非仅颜色 | 主题断言 + check_ui_consistency 棘轮 | P6 | pending | 新色须经语义 Token，联动既有棘轮 |
| T132 | G5 | CDP 场景：390px、125%/150%、中英文无横向溢出、单主滚动 | 真机缩放走查 | P6 | pending | |
| T133 | G5 | CDP 场景：Tab/Esc/关闭弹窗焦点归还、不误触 | 键盘走查 | P6 | pending | |
| T134 | G5 | 同上：未上场/缓存命中/第三方静态诚实标静态、不冒充完整动画 | 预览标注断言 | P6 | pending | |
| T135 | G5 | 同上：编辑城市时 config push/CAS 失败草稿安全、冲突提示、权威回填 | 冲突注入断言 | P6 | pending | |
| T136 | G6 | `tests/pet-companion-grant.test.cjs`：两窗同时请求自动 grant 最多一个有效 | fake-clock 并发断言 | P5 | pending | grant 租约簿记已落码（companion-core） |
| T137 | G6 | 同上：重复 displayed ACK 只一次冷却与 recent 更新 | ACK 幂等断言 | P5 | pending | |
| T138 | G6 | 同上：ACK 丢失保守锁至租约+最短冷却、无旧重试 | 丢 ack 断言 | P5 | pending | 丢 ack=grantTtl+最短冷却裁决已落码 |
| T139 | G6 | 同上：grant 后 A 失焦 B 聚焦，A 撤下、旧 ACK 无效、B 不双发 | 焦点切换序列断言 | P5 | pending | |
| T140 | G6 | 同上：grant 后 stageGeneration 变拒绝旧 grant、不延长 TTL | 代际拒绝断言 | P5 | pending | |
| T141 | G6 | 同上：高频多 Goal/16 宠/4 窗候选有界队列、无发言风暴 | 上限压力断言 | P5 | pending | pendingCandidates=8 上限已落码 |
| T142 | G6 | 同上：preferred 手动睡眠备用醒，稳定备用不改偏好 | 主备切换断言 | P5 | pending | |
| T143 | G6 | 同上：全部下场/隐藏无自动发言 | 无舞台断言 | P5 | pending | |
| T144 | G6 | 同上：休眠恢复过期候选丢弃、不补播 | suspend/resume 序列断言 | P5 | pending | resume 全清已落码 |
| T145 | G6 | 同上：多次 hot reload 不重置应用级冷却、不双注册 | 热换序列断言（真机复核归 P8） | P5 | pending | |
| T146 | G6 | CDP 内存场景：20 次设置/预览开关+100 次切会话，DOM/Canvas/监听回基线、retained ≤5MiB | 真机 GC 后堆采样 | P8 | pending | 可借 overlay-lifecycle.test.cjs 计时器棘轮先行 |
| T147 | G6 | 真机性能：1/8/16 宠、10 Goal CPU p95 增量 ≤2pp、无隐藏天气循环 | 同环境前后对比采样（resmon_sampler_cost 模式） | P8 | pending | 基线实施前锁定，不放宽 |
| T148 | G6 | 真机性能：真实事件→可见标签 p95 ≤250ms、恶化 ≤100ms | CDP 事件回放计时 | P8 | pending | |
| T149 | G6 | 真机性能：全窗天气+工作无插件同步 >50ms 长任务、交互 p95 恶化 ≤10% | 长任务采样 | P8 | pending | |
| T150 | G6 | `tests/overlay-lifecycle.test.cjs` 棘轮扩展：无新增每宠定时器、不放宽 cap | 静态+运行计数断言 | P5 | pending | 既有计时器棘轮是现成载体 |
| T151 | G6 | `tests/inject-pet-companion-ipc.test.cjs`：伪造 sender/焦点/终态/revision 拒绝非法来源与字段 | 主进程白名单切片断言 | P5 | pending | 沿用 inject-main 白名单模式 |
| T152 | G6 | 既有 pet-zip/pet-store 套件回归 + PC4 清理路径新用例：恶意 zip/链接/遍历不越出宠物目录 | 路径注入矩阵断言 | P5 | pending | 下载链安全基底已 landed（Pet 3.0 套件在库） |
| T153 | G6 | `tests/overlay-pet-companion-ui.test.cjs` 补 XSS 节：台词/人设/城市/模型名文本转义 + `tests/pet-companion-config.test.cjs` 危险键拒绝 | 转义+拒绝双端断言 | P2/P5 | pending | pc4 危险键拒绝已落码；渲染端转义随 UI |
| T154 | G6 | 审计+测试：任务/模型/天气错误及日志无原文、密钥、坐标等敏感证据 | 日志样本脱敏检查 | P5 | pending | 坐标只在主进程（pc4SanitizeForRenderer 已落码） |
| T155 | G7 | `scripts/pc4_delete_scan.py` + `docs/pc4/delete-plan.md`：X01–X15 无可达引用、历史迁移例外记录 | 源码与生成产物引用扫描 | P7 | pending | DELETE_PLAN 未建（P0 产出缺位） |
| T156 | G7 | `sync_plugin.py --check` + build_overlay/quota/puller/sysmon/pet/corpus 各 `--check` 全绿，副本同步 | 真实构建与分发镜像 parity | P7 | landed | 本轮实跑 build_pet/build_overlay/build_corpus --check 均 exit=0；cutover 后须复跑 |
| T157 | G7 | 测试处置审计表（入 delete-plan.md）：修改/删除的旧断言关联 X ID 与替代 | 逐测试盘点、保留安全/真实状态覆盖 | P7 | pending | |
| T158 | G7 | `python3 -B scripts/check_all.py` 全绿：Token/工具/Goal/额度/输入框非宠物回归 | 全套回归 | P8 | pending | 当前被 §3 F1/F2 阻红（基线 18720876 时点；main 侧已解决，销账以最新基线复跑为准） |
| T159 | G7 | 既有 pet-parse/zip/image/fetch/store 套件回归 + 真机安装/加载/卸载走查 | 合法/恶意素材双路径 | P8 | pending | 安全基底已 landed；真机部分归 P8 |
| T160 | G7 | overlay-pet-physics-core / pet-anim-ext 套件回归 + CDP 拖拽/弹弓/碰撞、重复 animId 去重 | 物理动画实测 | P8 | pending | |
| T161 | G7 | pet-notify-service 套件回归 + 真机授权类别、verified Goal/错误/等待通知准确、不被人格冷却阻断 | 真实通知走查 | P8 | pending | |
| T162 | G7 | quota 套件回归 + CDP 额度 chip 来源切换/跨档/耗尽真实值、不被随机语料覆盖 | 额度事实走查 | P8 | pending | |
| T163 | G8 | Windows 真机 runner（自托管 Windows 实体机或可装宿主的 windows runner）跑真实宿主/并行 Goal/UI 证据 | 证据记录达性能/功能门禁 | P8 | blocked-平台 | 所需 runner：Windows 10/11 x64 + 真实宿主安装权限；本团队当前无此 runner |
| T164 | G8 | macOS ARM64 真机（本机 darwin/arm64 可充当）真实宿主/runner 证据、不用 headless 替代 | 证据记录 | P8 | blocked-平台 | 按任务约定先标平台类；本机即 ARM64 真机，落实 runner 后可转 pending 实测销账 |
| T165 | G8 | macOS Intel 真机 runner 证据记录；缺平台明确 BLOCKED | 证据记录 | P8 | blocked-平台 | 所需 runner：Intel Mac（如 GitHub macos-13 池或实体 Intel Mac）；本机 ARM64 不可替代 |
| T166 | G8 | 真机 Electron 截图包：四区深浅/窄窗/菜单/实验室/权限状态，主题与交互一致 | Electron/系统级截图（ui_visual_accept 模式） | P8 | pending | headless prototype 图不作验收 |
| T167 | G8 | 对抗流程记录：≥3 轮、最后连续 2 轮无阻断、最终 SHA 复测 | 修复/复核证据齐全 | P8 | pending | |
| T168 | G8 | CI/PR 规则核对：required checks/reviews/最新 base 全满足才按允许方式合并 | gh pr checks/view 取证 | P9 | pending | branch protection 未满足则保持 PR open，不绕过 |
| T169 | G8 | 合并证据：PR merged + 真实 commit 查询，报告真实 URL 与合并 SHA | 合并 API/commit 查询取证 | P9 | pending | 不伪造合并 SHA |
| T170 | G8 | 发布说明：Beta reset/重启/权限/删除与许可文档、版本、截图、真实缺口齐全 | 发布物核对 | P9 | pending | |

## §3 已知缺口（本 worktree 实测，2026-12-06，基线 18720876）

| 编号 | 缺口 | 证据（可复跑） | 建议修法 |
|---|---|---|---|
| F1 | `docs/ui/ui-lab.html` 与当前源码不同步，check_all 预检红 | `python3 -B scripts/ui_lab_build.py --check` 退出码 1，输出「docs/ui/ui-lab.html 与当前源码不同步」；该项在 `scripts/check_all.py:164` 预检链中 | 运行 `python3 -B scripts/ui_lab_build.py` 重新生成并随本轮提交；不要手改生成物 |
| F2 | `tests/test_plugin_package.py:204` 断言 17≠18 | `python3 -B -m unittest tests.test_plugin_package.PluginPackageTests.test_modular_pet_sources_assemble_byte_identically` → `AssertionError: 18 != 17`；`src/pet/` 实有 18 个分片（新增 08-companion-config.cjs、16-corpus-data.cjs）。注意 `python3 scripts/build_pet.py --check` 仍 exit=0（字节 parity 未破），仅分片计数断言过期 | 断言改 18 并同步该行及上方注释块的分片清点说明 |
| F3 | companion-core 与 08-companion-config 无配套测试入库 | `tests/` 下 PC4 测试仅 overlay-pet-dialogue.test.cjs 与 overlay-pet-semantics.test.cjs；`src/overlay/05-pet-companion-core.js`（约 54KB 纯引擎）与 `src/pet/08-companion-config.cjs`（约 22KB 配置纯逻辑）零配套测试 | 新增 `tests/pet-companion-core.test.cjs`（注入 now/wall/rng 的 fake-clock 全量语义，覆盖 G2 54 行与 T079/T088/T089/T136-T145 引擎侧）与 `tests/pet-companion-config.test.cjs`（defaults/validate/patch/sanitize，覆盖 T004/T009/T011/T014-T017） |

F1/F2 修复前，`check_all.py` 相关门禁（含 T158）不得标 PASS；F1/F2/F3 均是实施线 P1 起步即应处理的前置项。

> main 侧尾注（2026-12-06）：F1/F2 已在 main 独立解决——main 上 `ui-lab.html` 与源码同步、`test_plugin_package.py` 断言 17 与实际分片数一致、`ui_lab_build --check` 绿；本文 F1/F2 仅描述基线 `18720876` 时点状态。原针对二者的门禁修复提交（80714805）在 rebase 时弃用，勿再引入。

## §4 销账规则

1. **PASS 标注格式**：状态列改 `PASS`，并在备注列追加一行式台账：
   `<test_id> PASS | 命令（可复跑全路径） | exit=0 | 销账时 worktree HEAD SHA | 日期`。
   多命令（构建校验+测试+CDP 场景）逐一列出，缺任一不得标 PASS。真机/CDP 行另附截图或采样文件路径（落 `dist/`，不入库）。性能行（T147–T149）必须附 p50/p95 原始值与同环境基线对照，不得只写「达标」。
2. **blocked 与 N/A 的区别**：
   - `blocked` = 外部条件缺失（无真机 runner、无真实账号、无网络授权等），行本身仍须执行；必须写明所需资源与剩余步骤，条件具备后转 pending 并销账。
   - `N/A` = 该行场景在本平台/宿主版本客观不适用（例如平台无该能力且按规格属「不可用降级」）；必须给出来源证据（引擎取证/规格条目），不得用作跳过验收的借口。
   - `blocked` ≠ `N/A` ≠ `FAIL`；三者不得混标。
3. **禁止删除矩阵行**：170 行固定不变，test_id 不可重编、不可合并；场景确属作废只能标 `N/A` 并在备注写理由与证据。新增派生测试只写入「验证目标/备注」，不新增 test_id。
4. **联动纪律**：任一行标 PASS 前重跑受影响门禁（改动面见仓库 AGENTS.md §6 对照表）；F1/F2 未修复前禁止标 PASS 任何依赖 `check_all` / 分片计数断言的行；G2 各行在 `tests/pet-companion-core.test.cjs` 入库前一律不得销账。
