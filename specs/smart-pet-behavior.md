# specs/smart-pet-behavior.md —— Pet 3.0 行为状态机（角色 C 第一轮）

冻结接口：`~/.zcode/goal-runs/smart-pet-3.0-20261203/interfaces.md` §1/§2/§3/§5/§7/§12（v1，2026-12-03）。
工作包依据：`specs/02-STATE.md` 全文、`specs/01-UI.md` §3、`contracts/reference-logic.cjs`（纯逻辑基线）。
本轮交付 `src/overlay/05-pet-behavior-core.js`（纯函数）与 `src/overlay/05-pet-behavior-runtime.js`（模块级单例
`zuPetBhv`）；**不改** `05-pixel-mascot.js`（第二轮接线由主 Agent 通知后按 `roles/C-integration.md` 执行）。

## 1. 身份与键（§1 冻结）

- `petKey` 校验正则（主进程/渲染端同款）：
  `/^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/`。
- `actorInstanceId = MY_GEN + "|" + stageKey + "|" + petKey`，只用于诊断/去重，不外发。
- actor → petKey 解析优先调用 D 的 `zuMascotActorPetKey(actor)`（typeof 守卫）；缺它时的兜底只做
  原生物种名→`native:<字母>` 映射（glm→g、clawd→c、cat→k、dragon→d、whale→w、minicrab→m）与
  sprite `entry.key` 直读；mini 三只在该兜底下共享 `native:m`（已知降级，集成后由 D 的函数消除）。
- 两套轮号不得混用：页面轮号 `turnId = data-turn-id`（`msg_*`）；`meta.turnId` 只来自
  `08-instance-bridge-and-subrate.js:862` 的既有生产点。缺 `sessionId`/`turnId` 的事件按「缺 ID」降级。

## 2. 相位基底与终态策略

- 基底全集：`idle|thinking|typing|building|subagent|compacting|result|waiting|success|error|interrupted|unknown`。
  `zuPetBhvPhaseBase(phase, rawPhase)`：`rawPhase==="pendingApproval"`→`waiting`；
  `rawPhase==="completedInterrupted"`→`interrupted`；`phase===null/undefined`→`idle`（无数据/仅挂载）；
  `phase===""`→`unknown`；六个已知工作相位与 `success/error` 原样；其它→`unknown`。
- 终态策略 `zuPetBhvTerminalPolicy(ev)` 照 `contracts/reference-logic.cjs` 的 `terminalPolicy`：
  - 守卫：`!ev || !ev.sessionId || !ev.turnId || ev.verified !== true` → `unknown`（不庆祝不通知）。
  - `phase==="interrupted"` → `interrupted`（取消无错误、不庆祝）。
  - Goal 上下文 DTO `{goalStatus, verifying, continuation}`（读不到 → `goal=null` = 普通轮）：
    goal 存在即 `scope:"goal"`；缺 `goalId`（宿主 `goal.targetId` 或 meta 提供）→ `unknown`。
    `verified`→`success`（一次）；`failed`、`notSatisfied`→`error`（一次）；`paused`→`interrupted`；
    `active|verifying|其它`→`phase==="success" ? "result" : phase`（goal 中间轮完成 ≠ 整个任务完成）。
    与参考实现的偏差只有一处：参考要求 `runId` 存在，本侧 run 代际由 reduce 的 `generation` 去重承担，
    不再要求 `runId`（有异议记 report）。
  - 普通轮（`scope:"turn"`）→ 原样返回 phase（调用方只把 `success/error` 当终态）。

## 3. 事件投影 `zuPetBhvReduce(store, ev)`

- store：`{sessions, sessionKeys, termKeys, termSeen}`（键均为无原型对象；LRU 有界：会话 32/窗口、
  终态键 256/窗口）。`zuPetBhvNewStore()` 构造。
- 排序证据：`ev.seq`（同会话单调，`seq <= lastSeq` 丢弃迟到/重复）与 `ev.generation`
  （跨代重建：换代即清会话活动状态、**不复播终态**——全局 `termSeen` 保留键，重放同键终态不再庆祝）。
- 缺排序证据（无 seq 且无 generation）：只投影可核验快照——`verified` 强制为 false → 终态策略 `unknown`；
  基底照常更新供工作泡显示。
- 终态一次性：`policy ∈ {success, error}` 时键 `sid:turnId:policy` 首见 → `celebrate=true` 并记账；
  已见 → `celebrate=false`。LRU 256，淘汰最旧后允许再次触发（有界语义，与 sprite 账本 256 同风格）。
- 返回 `{dropped?, base, policy, celebrate, waiting}`；`ev` 非法/缺 sessionId → `dropped:true`。

## 4. 气泡仲裁 `zuPetBhvPickBubble(state, candidates, now)` 与 DOM

- 状态 `{hidden, disposed, chatOpen, sleep}`：hidden/disposed/chatOpen 任一 → `null`（聊天面板打开压制全部自动泡）。
- 优先级（小者优先）：`waiting(0) > error(1) > success(2) > manual(3) > weather(4) > lowQuota(5) > work(6) > whisper(7) > click(8)`；
  睡眠（`sleep ≠ "awake"`）期间只 `dream(0)/wake(1)`，非睡眠反之排除。weather 不在冻结优先级清单内，
  按 02-STATE「主动天气查询与主动余额同类」插在 manual 之后（有异议记 report）。同分保持候选先后（稳定）。
- 过滤：未知 kind 忽略；`expiresAt !== null` 且 `<= now` 视为过期跳过。
- TTL 表（§7 冻结，ms）：`work/waiting` 常驻（null，状态结束即收）；`error/success/manual/weather` 10000；
  `lowQuota` 8000；`whisper` 5000；`click` 3000；`dream` 6000；`wake` 3000。单调时钟一律 `Date.now()`。
- 同类合并：`mergeKey` 相同的事件只更新文本，**不刷新 TTL/不重置计时**（不无限续期）；
  不同 mergeKey 的新事件正常替换并重新计 TTL。每舞台队列有界 ≤6，超出丢最旧。
- DOM（`05-pet-behavior-runtime.js`）：每舞台至多一个 `.zu-pet3-bubble`（舞台内元素，天然随舞台避让，
  不触发 body 级登记）；**贴可见头顶**（v590，用户反馈）：气泡底边停在发言伙伴可见头顶上方 6px——
  头顶取 `zuMascotHeadTop(actor)`（`05-pixel-mascot.js`：原生像素伙伴 = 最近一帧实际绘制的最上行
  `actor.drawnTop`，第三方图集伙伴 = 不透明包围盒顶 `geo().collisionOffsetY`，读不到按盒顶 0）；待机精灵
  只占 72×56 盒子的下半段，按盒顶放会飘在半空。气泡允许溢出到停靠舞台上方（舞台 `overflow:visible`，
  祖先链到会话滚动区才裁剪）；只有气泡顶会越出视口上沿（<8px）才下翻到伙伴下方——v580 及之前把舞台顶当
  上界，而停靠舞台只有伙伴盒子那么高，恒「上方放不下」下翻，气泡压在状态条上（2026-12-04 真机实测）。
  左右钳制在舞台内边距内；最大宽 260px；
  2 行截断（`-webkit-line-clamp:2`）；`textContent` 写文本，完整文本进 `title` 与 `aria-label`；
  `role="status"`。点击气泡 = 手动关闭，只清当前事件（队列其余与后续事件不受影响）。
  位置每拍读 rect（无 DOM 写），仅当锚点位移 >8px 时重排（工作泡常驻但不每拍改写；姿态切换带来的
  头顶升降不单独跟踪，下一次重排时取当时的 `drawnTop`）。
- **被舞台重填摘掉后的自愈（v590 实机发现）**：气泡是舞台的子节点，`zuMascotPopulateStage` 重填舞台时
  `innerHTML = ""` 会把它一并清掉（启动/热重载后配置帧到达、改缩放/阵容/摆放/环视/悬停等舞台键都会重填），
  而仲裁只认「同一事件已在显示」，同一个事件便不再画出来（2026-12-04 真机：热重载后工作泡消失，
  `bhvBubbles=1` 而 DOM 里没有气泡）。现在每拍核对 `active.el.parentNode === stageEl`，不成立即按原事件
  重建（TTL 不重置，不因重建续期；元素在位时不重建）。锚点由 `bhvAnchorActor` 解析：事件自带的 actor
  失活（`el.isConnected === false`）时**只在本舞台**按 `petKey` 找现役同键 actor（别的分栏/预览舞台有同键
  伙伴，拿它的 rect 会把气泡定位到舞台外），再退到主伙伴、首个 actor；都没有则不画。
- 颜色/字号/层级全部用注册表包装形态（`var(--zu-ui-c-*,var(--color-*,原回退))`、`--zu-ui-fs-*`、
  `--zu-ui-sh-*`），不写裸字面量。

## 5. 主伙伴

- `zuPetBhvPrimaryPet(preferred, roster)`：roster 项 `{key, enabled, sleeping}`；取 `enabled && !sleeping`
  中 preferred 命中者，否则稳定顺序第一个醒着已启用者；全睡/空 → `null`。偏好仍在睡**不写回**
  （`setPrimary` 只由用户显式触发）。
- 运行时 `primarySpeaker(rec)`：roster 取 `rec.actors`（present=enabled，sleeping=isManualAsleep），
  preferred = `cfg().primaryPetKey`。主伙伴只影响自动气泡/碎碎念/梦话归属，不改额度来源与阵容。

## 6. 睡眠（运行时）

- 状态 `sleepState(petKey)`：`awake|enter|loop|exit`。`enter` 1100ms → `loop`；`exit` 900ms → `awake`
  （tick 内推进，无定时器）。`isManualAsleep(actor)` 按 petKey 查表。
- `setSleep(petKey, asleep)`：乐观本地 + `pet-lib-sleep-set`（epoch 每次本地递增；旧回执/旧帧
  `epoch < local` 丢弃）。权威来源：`pet-lib-sleep-set` 回执与 `kind:"bhv"` 帧
  `{bhvRevision, sleep:{petKey:{state,epoch,at}}, primarySpeaker}`（经 `zuPetClient.subscribe` 收；
  主 Agent 合并 §11.3 之前收不到 → 只有本地态）。远端 asleep 采纳不重放入睡动画（直接 loop），
  远端唤醒走 exit。enter 阶段被叫醒直接回 awake（入睡被打断不播醒动画）。
- 主进程不可用（`zuPetClient.request` 缺失或动作 unsupported）：睡眠只在本地生效，
  `caps()` 标注 `sleepSync:false`（其余能力 false、`reason:"restart-required"`）。
- 睡眠 gating 属渲染最高层（低于 hidden/disposed，高于工作/气泡/碎碎念/梦话例外）；睡着宠物只出
  `dream/wake` 两种泡；不巡逻/环视/悬停接线在第二轮由 mascot 侧完成。重启默认 awake，不持久化。

## 7. 碎碎念与梦话

- 台词库 `ZU_PET_BHV_LINES` 全部原创 zh/en（idle 8+8、dream 6+6、click 6+6、work 六相位各 2+2），
  无营销、无催付费、无过度拟人；文案 zh/en 双语同源（`bhvL()` 经 `L()` 守卫）。
- `zuPetBhvLinePick(pool, salt)`：`pool[|salt| % len]`，相位进入时取 salt 定格，同相位内稳定不随机切换。
- 间隔：`normal` 8–15min、`lively` 3–7min、`quiet` 关（null）、`custom` ≥2min（[customMin, customMin+3]，
  customMin 下钳 2）；梦话 `sleep.dreamEnabled` 默认 [15,30]min（钳 5..120/10..180，max≤min 时 max=min+5）。
- 调度只在 `tick(now)` 内推进（无 per-pet timer、无 setInterval）；门：可见（hidden 标志 +
  `zuDocHidden`）+ 窗口焦点 + 基底空闲（无 work/waiting/error 泡源）+ 醒着 + 主伙伴在场 +
  非菜单/聊天/预览舞台。工作/等待/飞行/对话中暂停，恢复后重新排期（`nextAt` 失效重臂），不补播。
- 梦话仅主动睡眠宠物；全局同一时刻至多一个梦话泡；不唤醒、不换动画、不通知。

## 8. 一次性动画请求

- `requestAnim(rec, petKey|null, animId, ttlMs)` 每舞台有界 8 条；`pickAnim(rec, actor, now)` 按
  优先级表（`error > success > waiting > manual > click > lowQuota`，同类取新）返回可用 animId|null。
- `pickAnimReq(rec, actor, now)` 同一选择，但返回请求对象 `{id, animId, kind, createdAt, expiresAt}`（无则 null）。
  每条请求带运行时自增的 `id`：消费方（C2 的 sprite 一次性动画）按 **请求 id** 记忆「已入场」，
  同一请求不每拍重入场，而同 animId 的新请求（TTL 内连点同一动作、额度同档连发）照常重播；
  `requestAnim` 对同 `(petKey, animId)` 的旧请求先出队再入新请求，同一时刻同动作至多一条在队。
- 一次性终态有效性 `zuPetBhvAnimUsable(req, ctx, now)`：过期丢弃；hidden/手动睡眠丢弃；
  终态请求 `turnKey` 与当前不一致丢弃；恢复窗 ≤10000ms（压制解除后 10s 内可恢复，过期丢弃）。

## 9. 配置缓存与意图队列

- 权威在主进程 sidecar `behavior-config.json`（G 实现）；渲染端 `cfg()` 返回缓存 doc 或 null
  （首次 `pet-lib-bhv-get` 成功前恒 null）。`onCfg(fn)` 订阅变化，返回退订。
- `setCfg(patch, done)`：扁平点路径意图队列——同路径最新值、不同路径并存；乐观应用到本地 doc 并
  广播订阅者；经 `pet-lib-bhv-set`（`expectedRevision`+`patch`）提交，CAS `conflict` 用回执
  `revision+doc` 重基后重发，最多重试 2 次（首次 + 2 重试 = 至多 3 次请求）；最终失败回滚受影响
  路径到本批首个乐观应用前的值、保留其它意图并回调 `{ok:false,error}`。
- 危险键拒绝：路径任一段为 `__proto__|constructor|prototype` → 抛错（`zuPetBhvMergeIntent` 同款）。
- `zuPetClient.request` 缺失（当前未合并 §11.3）→ 本地默认值模式：不发请求、`caps()` 为 null、
  `setCfg` 意图入队并回调 `{ok:false,error:"unsupported"}`；后续能力就绪时队列自动 flush。

## 10. 门面与生命周期（§5 冻结签名）

`zuPetBhv = { cfg, onCfg, setCfg, caps, sleepState, isManualAsleep, setSleep, setPrimary,
primarySpeaker, menuOpen, chatOpen, hidden, reduced, notifyPhase, say, requestAnim, pickAnim, pickAnimReq,
tick, previewSet, dispose }`。

- 模块级单例，顶层零副作用（IIFE 只闭包声明；`window.__zusageDiag` 只在函数体内原地追加
  `bhvBubbles`/`bhvAsleep` 字段，不替换对象、缺容器则跳过）。
- 无自开定时器/监听：一切周期工作在 `tick`（挂 `zuMascotTick` 100ms 拍）；唯一监听是
  `zuPetClient.subscribe`（dispose 退订）。`dispose()` 幂等：退订、清泡 DOM、清状态；
  再次调用任一入口自动复位复活（同文档热重载后由新一代脚本接管的同语义安全网）。
- `hidden(true)` 立即收全部活动泡并暂停排期；`notifyPhase` 只做投影与状态更新，泡/动画的实际消费
  在 `tick`（第二轮接线后生效）。
- `previewSet(o)`：存 `{petKey?, sleepPhase?, bubbleKind?, bubbleText?, animId?}`；`sleepState`/
  `pickAnim` 对匹配 `petKey` 的查询应用覆盖；预览舞台的泡由 B 经 `say(recPreview, …)` 自行注入，
  本门面不向真实舞台外发预览状态。

## 11. 测试

- `tests/overlay-pet-behavior-core.test.cjs`：§2/§3/§4/§5/§7/§8 纯函数全边界（终态矩阵、LRU 有界、
  迟到/重复、`__proto__` 拒绝、台词条数与无营销词抽检、间隔表、优先级/TTL/睡眠/过期）。
- `tests/overlay-pet-behavior-runtime.test.cjs`：vm 夹具（core+runtime 双分片、假 `zuPetClient`、
  假 `Date`、桩 DOM）——状态序列与庆祝一次、睡眠/唤醒/梦话门、碎碎念门控与排期（假时钟推 tick）、
  零遗留定时器、CAS 重试 ≤2、失败回滚保留其它意图、能力缺失守卫、bhv 帧应用与旧 epoch 丢弃、
  dispose 零残留、diag 原地更新。
- 新测试文件必过 `tests/test_test_file_layout.py`；vm 跨 realm 断言先展开；异步用例带超时。

## 12. 集成（第二轮，`roles/C-integration.md`）

接线点按 A4a §14 行号：`zuMascotTick`（hidden 收口 + `tick(now)`）、`zuMascotApplyPhase` 末尾
（`notifyPhase`）、`zuMascotRenderActor` 姿态级联顶部（睡眠 gating）、`onDown`（睡眠单击只唤醒、
不计连击）、`onContextMenu`（换 `zuPetMenu`，菜单打开 `menuOpen(rec,true)` 并取消拖拽）、
`zuMascotBindInput`（键盘 T/S 与开菜单键都在文档级 keydown 按**悬停 actor** 分发：T = 和我聊天，与菜单同名动作同义，睡着不响应，聊天门面缺席才退回本地碎碎念；S = 睡觉/醒来，与菜单共用 `setSleep`；`contextmenu` 键 / Shift+F10 走 actor 登记的 `menuKeyOpen`，opener 传打开前焦点元素。文本输入目标、修饰键、IME 与 modal 在场时不响应；modal 门**只认打开态**（`.zusage-panel.zu-settings.open` / 紧凑弹窗 / 宠物对话框）——设置面板开过一次后节点常驻 DOM，按节点在否判会让 T/S 永久失效。真机验收实证三处并 v579 修正：T 曾只出碎碎念与菜单文案不符、modal 门曾误匹配关闭态设置面板、开菜单键曾绑在不可聚焦的伙伴节点上收不到按键）、`zuMascotDisposeCore`/`onVisibilityResume`（hidden/dispose）。右键菜单的「查看额度」在无可查来源时、「查询天气」在未授权（指引去设置）/已授权但查询失败时都给中性提示泡，不静默无动作；菜单里的天气查询只在已授权时按配置发起；手动模式未设置城市时不出查询、提示去设置填城市（面板里点过一次「查询」即保存城市，v594）；回执 `ambiguous` 时提示去设置里选地点，不再一律说「天气暂时查不到」。IP 粗定位档但 IP 授权没开（回执 `consent_required`）时提示去天气与隐私里勾 IP 授权，不落「天气暂时查不到」（v594 补）。
本轮不改这些文件；片段已按当前源码变量名写好，可直接落地。
