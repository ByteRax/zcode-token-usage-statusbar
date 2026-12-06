# 自动使用 5 小时额度重置卡（auto-reset-card）

状态：已落地。所有者：quota-client（主进程热换，判定与执行）；设置 UI、记录弹框与可观测性见 §6b（v613 起）。

## 0. 背景与目标

BigModel 个人套餐 5 小时窗口已用达到阈值、距自然重置还远、且手头有即将过期的 5 小时重置卡时，自动核销一张卡立即恢复额度，避免「卡到期作废 + 窗口耗尽干等」。

宿主先例（2026-12-04 逆向 `/Applications/ZCode.app/Contents/Resources/app.asar` 的 `BigModelUsageQuotaProvider`）：宿主桌面端自带「可重置额度」弹窗与 `useCodingPlanReset`，且存在 `coding-plan-reset-autoplay` 协调器（复用幂等键重试、用后轮询 status 确认 completed）。本功能是同一能力的**显式 opt-in** 插件版本，触发条件自定义。

## 1. 端点契约（宿主同族，全部复用现有 reset 链凭据）

- **核销**：`POST https://zcode.z.ai/api/v1/coding-plan/reset/use`
  - Headers 与现有 `reset/status` 完全同款（`resolveResetCred` 产物）：
    `Authorization: Bearer <zcodejwttoken>`、`X-Bigmodel-Authorization: <OAuth 裸 token>`、`Bigmodel-Target-Type: PERSONAL`、`content-type: application/json`。
  - Body：`{"idempotency_key":"<trim 后非空且 ≤64 字符>","reset_type":"FIVE_HOUR"}`。**无 recordId**——服务端自选卡（宿主 UI 语义为最快过期优先；插件不指定卡，选卡语义归服务端）。
  - 成功：信封 `code === 0` 或 `200`（`success !== false`）且 `data.used === true`（权威判定；宿主 schema 为 literal true，`used:false` 按失败处理）。
  - 超时 15s（对齐宿主 `qi=15e3`）；AbortController 随 dispose 中止。
  - `reset_type` 枚举仅 `FIVE_HOUR`/`WEEK`（宿主侧校验同款）；本功能 v1 只发 `FIVE_HOUR`。
  - 幂等键：每次「决定开火」生成 `crypto.randomUUID()`；**C 类不确定失败（超时/网络断）保留同一把键**退避后重试一次（宿主 autoplay 同款），确认成败后丢弃。
- **决策输入（两条既有链，不再依赖网页 bigmodel.cn 列表端点）**：
  - `GET bigmodel.cn/api/monitor/usage/quota/limit` → `windows.fiveHour = {percent, resetsAt}`；
  - `GET zcode.z.ai/api/v1/coding-plan/reset/status` → `fiveHour[]`（expireAt 升序）+ `lastUsedAt`（新增解析 `latest_five_hour_reset_history.used_at`，秒/毫秒自适应；服务端「上次核销」事实，冷却锚点）。

## 2. 配置（运行目录 config.json 顶层 `auto_reset_card`，缺省=关）

quota-client 自读 `runtimeDir/config.json`（只读；mtime+size 缓存，同毫秒等大小重写可能短暂读旧值、下次写入自愈；缺失/损坏/非对象一律按「关闭」fail-closed，不静默重建）。设置 UI 与写动作见 §6b（经 inject-main 白名单动作走 updateConfig 事务）。

| 键 | 含义 | 默认 | 范围 |
|---|---|---|---|
| `enabled` | 总开关，仅 `=== true` 生效 | `false` | bool |
| `min_used_percent` | 5h 已用百分比下限 | `1` | [1,100] 整数（v617 起 50 放宽到 10；v632 再放宽到 1，12-05 用户拍板；0 仍属阈值损坏 fail-closed） |
| `min_reset_remain_min` | 距自然重置需**大于**该分钟数（快重置就不烧卡） | `20` | [1,300] 整数（v621 起下限 0→1） |
| `max_card_expire_min` | 卡距到期需**小于**该分钟数 | `2` | [1,43200] 整数（v621 起下限 0→1，原「`0`=不限」语义随用户拍板移除；存量配置里的 0 属阈值损坏 fail-closed、绝不静默钳成 1 分钟） |
| `cooldown_min` | 核销成功后的本机冷却分钟数 | `10` | [1,300] 整数 |
| `high_water_poll_sec` | 高水位提频轮询下限（秒） | `60` | [30,600] 整数（v621 起下限 60→30；提频地板常量 `AUTO_POLL_FLOOR_MS` 同步 30s——地板写死 60s 会让 30s 成为假开关） |

- 阈值三键（`min_used_percent`/`min_reset_remain_min`/`max_card_expire_min`）非法时 **fail-closed 暂停触发**并在状态标 `configError`，绝不静默回退默认值替用户按非预期阈值烧卡；`cooldown_min`/`high_water_poll_sec` 越界钳位到范围。
- **配置损坏必须可观测（v621，存量 `max_card_expire_min=0` 真机实证）**：损坏只改判定结果不推视图时，面板会停在旧帧、仍显「待命中」+ 旧值，用户不知道功能已停。契约：`maybeAutoReset` 把配置损坏当作一次判定照常落 `lastDecision`（`reason=config_error`），并排在退避早退**之前**——B/C 类退避窗（最长 10 分钟）内配置变坏时也走得到（v623；此前早退在前，退避窗内「最近决策」停在上一拍的结果）。帧不在这里另推：两个调用点结算后各有一次常规推帧（`settleOk` / `tickReset` 的 finally），视图字段都是现算的；损坏期间 `view().autoReset.cfg` 下发 5 个数值键的**原始配置值**（`autoRawCfg` 白名单，无其它字段）而非归一钳位值——钳位值（0 被钳成 1）会显一个「看起来合法」的数掩盖真实配置，原值配状态行「配置无效已暂停：在下方修正后保存。」才让用户一眼知道错在哪。
- **已移除的 `dry_run` 同样按配置损坏处理（v625）**：`dry_run`（试运行模式）自 v617 起整键移除、引擎不再读取。存量配置里留着 `dry_run: true` 且开关开着时，如果只是无视它，以为还在试运行的用户会真实烧卡——归一化判 `configError: "dry_run removed"`，与阈值损坏走同一套 fail-closed（判定 `config_error`、不提频、视图可见）。`dry_run: false` 不拦（本意就是真实模式）；开关关着时不判（功能本就没开，拨开那一刻才拦）；阈值同时损坏时先报 `threshold invalid`。出口只有一个：在设置里点「保存」——参数保存经主进程写动作时删掉这个存量键；只拨动开关不删，拨关再拨开仍是暂停，「恢复真实核销」只认显式的保存动作。

## 3. 触发决策（纯函数 `evaluateAutoReset`，全部可单测）

前置门控（任一不满足即返回对应 skip 原因，不发请求）：
1. `cfg.enabled === true` 且阈值合法。
2. `quotaOn() && resetOn()`（额度/重置卡两开关都开）。
3. BigModel 个人 OAuth：额度源 `bigmodel` 条目 `cred.source === "host"`（排除 env/secrets/apiKey 跨账号错配）；reset 链凭据非团队（`!cred.team`）且 oauth+jwt 齐全。
4. 新鲜度：额度条目 `status==="ok"` 且 `!stale` 且 `windows.fiveHour` 存在；reset status `status==="ok"` 且 `!stale`。

三条件（严格 AND，边界开闭固定）：
1. `Number.isFinite(percent) && percent >= cfg.min_used_percent`；
2. `resetsAt` 为有限数 且 `(resetsAt - now) > cfg.min_reset_remain_min * 60000`——刚重置完 `resetsAt` 缺失（`null`）时**恒不触发**；阈值下限为 1（v621 起，`0` 属配置损坏、见 §2），严格大于已排除已过期窗口（按 `reset_soon` 跳过）；
3. 存在卡满足 `expireAt - now > CARD_SAFETY_MS(5000)` 且 `expireAt - now < cfg.max_card_expire_min * 60000`（严格小于；`max_card_expire_min` 下限为 1，原「0=不限」分支已随 v621 移除）。

冷却与互斥（任一命中即 skip `cooldown`/`frozen`/`busy`）：
- 本机：`now >= cooldownUntil`（成功核销后设 `now + cooldown_min*60000`）；
- 服务端：`lastUsedAt` 可解析时要求 `now - lastUsedAt >= cfg.cooldown_min * 60000`（热换/重启后内存冷却丢失仍有服务端事实兜底）；
- 未冻结（A 类错误或连续 3 次 C 类后冻结；凭据指纹变化或开关重开解冻）。开关边沿在 `autoKeepAliveBigmodel`（`activeSet()` 路径，`tick()` / `view()` 每拍必经，不依赖源结算成功）里认：观察到「开启变关闭」记一笔，下一次观察到「关闭变开启」即解冻——v623 起不再依赖关闭期间恰有一次成功结算；
- 无在途核销（单飞锁）。

## 4. 执行器（两段新鲜复核 + 单飞）

1. 任一链结算后评估命中 → 取单飞锁 → **实时**重查 `quota/limit` 与 `reset/status`（复用各自 fetch 路径，不走套餐 5min / 重置 2min 稳态缓存）→ 复跑 `evaluateAutoReset` → 仍命中才 POST `/use`。复核失败/不命中/凭据变化/dispose → 放弃并释放锁；**POST 前再重解析一次凭据并比对指纹**，变化按本地否决处理（弃键、不计失败）。
2. 成功：写冷却、记 `lastResult={ok:true,at,resetType:"FIVE_HOUR"}`（无凭据、无服务端 id）、立即 force 刷新额度与 reset 两条链并 `onUpdate()` 推送；此后由新鲜 status 看到卡数减少。`ok` 记录事件附 `bf`（重置前剩余%，=100−命中已用），成功后**首次新鲜 bigmodel 结算**补 `af`（重置后剩余%）——渲染端格式化为「剩余 bf% → af%」。
3. 失败分级：
   - **A 类（冻结）**：HTTP 401/403，或业务 msg 含 登录/token/凭据/鉴权。冻结至凭据指纹变化或开关重开；
   - **B 类（单卡状态）**：业务 msg 含 不可用/已使用/过期/不存在/刷新（2026-12-04 实测样本：「指定的重置次数不可用，请刷新后重试」）。不冻结，短退避 2min 并 force 刷 status 重判；
   - **C 类（网络/超时/429/未知）**：同幂等键退避重试一次；仍失败计连续失败，2 连续 C 类退避 10min，3 连续冻结止损。
5. 网页端点 `bigmodel.cn/api/biz/customer-package-reset/use` **不采用**（需 recordId/浏览器会话，无宿主授权先例）；实测其裸头可通、业务失败为 `HTTP 200 + code 400 + success:false`——该形状知识已用于分类器设计，链路不用它。

## 5. 保活与高水位提频

**保活（2026-12-04 真机实证的必需项）**：`activeSet()` 在 `auto_reset_card.enabled === true && quotaOn() && resetOn()` 且本机有 BigModel 个人 OAuth + `zcodejwttoken`（非团队）时，把裸 `bigmodel` 源并入轮询集并补 `{family:"bigmodel"}` 上下文——焦点 pane 切到别的模型（实测：切 MiniMax 后 bigmodel 被 `deactivateSource` 撤销、判定恒 `stale_data`）也继续轮询，否则「卡快到期就烧掉」静默失效。⚙ 显式禁用（`enabled:false`）、`quota_enabled`/`reset_badge_enabled` 关闭、团队模式、无宿主 OAuth 一律不保活；chip 主显仍跟随 pane 归属（`primaryId` 不变），保活只影响轮询集。

**高水位提频**

`enabled && !frozen && !cooldown && percent >= min_used_percent - 8 && 存在(未过期卡 && 剩余 < max+60min)` 时，bigmodel 源结算 `nextAt = doneAt + max(AUTO_POLL_FLOOR_MS, cfg.high_water_poll_sec*1000)`（地板 30s，随配置下限同步；封顶不超 `TTL_MS`）；条件消失恢复套餐窗稳态节奏（2026-12-05 起为 5 分钟，随 `TTL_MS`）。只调 nextAt，**不新增常驻定时器**（实际节拍仍由既有 60s 兜底 tick 与活跃推送驱动）；其他源不受影响。

## 6. 状态下发与隐私

- 额度 view 顶层新增 `autoReset: {enabled, frozen, frozenReason, configError, cooldownSec, lastDecision, lastResult}`（`cooldownSec`=冷却剩余秒数，实现以 `autoResetView()` 为准）——纯摘要，**无凭据、无幂等键、无服务端 id**；渲染端判空不渲染（热文件先于后端部署时安全）。
- 决策/诊断日志只记状态码、分类与脱敏 msg 摘要（≤80 字符）；幂等键不进日志。

## 6b. 设置 UI（⚙「ZCode 增强」分区第三项）

- **位置**：⚙「ZCode 增强」分区，顺序=限额恢复自动续跑（v606 锁首位）→ 队列卡住自动执行 → **自动使用 5 小时重置卡（v613，本节）**——额度类自动化聚在 ZCode 增强，不放套餐额度分区（同 v606 迁区理由：不受 planQuota 特性门连带隐藏）。
- **控件**：开关行（`zu-auto-reset-card`）+ 参数卡（5 个数值输入：已用阈值%/距重置下限/卡到期上限/冷却分钟/提频秒 + 保存按钮）+ 状态行（待命/已关闭/已冻结:原因/冷却中 Ns + 最近决策或核销摘要）。开关关闭时参数卡置灰。配置因存量 `dry_run` 暂停时（v625，见 §2）：状态头只放短句「已暂停：点「保存」恢复」（开关行只有一行宽），原因与出口放在触发说明那一行——「配置里还留着已停用的试运行开关（dry_run），自动核销已暂停。点「保存」会清除它并恢复。」，此时不拼触发说明。
- **触发条件说明（v620，随参数实时变化）**：标题行说明不是固定文案，而是 `arcDescText` 按 5 个输入框的**当前值**（含未保存草稿）拼成的人话——「当 5 小时额度已用 X% 以上、距离5 小时窗口还超过 Y 分钟、且手头有 Z 分钟内要过期的重置卡时，自动用掉最早到期的那一张（三条都满足才会触发）。用完后 C 分钟内不再重复用；连续出错会自动暂停。」。刷新点两处：`syncAutoResetBlock` 尾部（回填后）与 `.zu-arc-num` change 委托（编辑中）；输入不完整（空/非数）显「请填写完整的触发条件」。
- **真值源与写入**：回填与状态行读**额度视图** `quota.autoReset`（随快照推送，含 `cfg` 数值摘要——v613 起视图追加 `{min_used_percent, min_reset_remain_min, max_card_expire_min, cooldown_min, high_water_poll_sec}` 加法字段（键与配置/输入属性同名，回填零映射））；写入走主进程动作 `auto-reset-card`（payload `{patch}`）：inject-main 按键白名单（仅 6 个配置键，未知键静默丢弃防渲染端先行加键被旧主进程卡死；只认白名单的自有键，`constructor` / `__proto__` 这类原型链名字不算——v623）+ 类型/范围校验（非法值**整包拒绝**、不部分落盘），与现有 `auto_reset_card` 深合并后经 `updateConfig` 事务整键替换，`cfgCache` 失效、广播、`quotaClient.tick()` 立即重评。参数保存（补丁含数值键）时顺带删掉存量 `dry_run` 键（v625，见 §2）；只含 `enabled` 的开关补丁不删。读路径不变（quota-client 自读 config.json，updateConfig 原子替换即 mtime 失效——读写零耦合，不注入回调）。
- **开关行交互**：乐观翻转 + 失败回滚（同 `quota-reset` 模式），真值以推送的 `autoReset.enabled` 为准；参数保存整包提交，成功后推送刷新回填。
- **回执即时生效（v631）**：写动作的成功回执带 `applied`（写入后的全量配置；实测 v613 起的旧主进程也带）。渲染端收到后先做形状校验（`enabled` 布尔 + 五个数值键齐全且为数，缺一不种、保持原行为），把 `enabled` 与 `cfg` 以不可变方式种进本实例缓存的额度视图（`frozen` / `cooldownSec` / `lastResult` / `log` 等引擎侧字段原样保留），参数保存另把 `configError` 清空（五键全量写且过界面校验，阈值 / 试运行两类损坏已消除；只拨开关的补丁不动 `configError`——v625「拨关再拨开仍是暂停」不变），随后立即重画状态头、参数锁与说明。面板因此不再等下一班数据帧（低频源 TTL 下滞后可达分钟级，12-05 用户实测拨开开关后「已关闭」挂了几秒）。旧主进程回执无 `applied`：行为与此前完全相同。
- **保存 / 开关反馈内联（v626）**：「保存」与开关的操作反馈——「操作已发出，等待确认…」（主进程回执前）、「已保存」、校验失败原因（「已用阈值 需为 1~100 的整数」）、「保存失败，请重试」——显示在开关行状态头**之后**的 `.zu-arc-feedback`（读作「· 待命中 · 判定 62% · 已保存」），**不写设置面板底部那条全局反馈行**（`.zu-settings-feedback-status` 由所有分区共用；12-05 用户要求）。两个节点互不覆盖：状态头由额度视图每帧刷新，反馈只描述最近一次点击。编辑任一参数即清空反馈（「已保存」不能挂在一堆未保存的改动旁边）。分隔与状态头内部同款「 · 」（反馈位不带外边距）。错误态带 `zu-feedback-error`，由通用错误色规则染红——反馈位自己的弱化色规则必须带 `:not(.zu-feedback-error)` 让位：通用规则只有一个类，优先级压不过「两个类」的规则（真机实测：不带 `:not` 时失败态挂上了错误类却仍是灰的）。
- **降级**：额度视图无 `autoReset` 字段（quota-client 未热换/太旧）→ 整块置灰「需更新插件」；视图有字段但动作返回 unknown（inject-main 冷文件未重启）→ 保存时置灰并提示「需完全重启 ZCode 后生效」（同 insights-entry 模式）。
- **冷文件**：inject-main.cjs 改动需完全重启；仅重启后写入动作可用，读/显示在热换后即工作。
- **记录日志弹框（排查用，v619 统计详情同款模态卡）**：参数卡挂「查看记录」按钮，唤起居中模态卡（背板点击/×关闭；图标+标题头、粘性表头表格「时间/事件/说明」、口径脚注「仅存本机内存（最多 30 条），重启清零」）；时间精确到秒。**节点挂 body**——设置面板容器带 transform（fixed 的 containing block）且 overflow:hidden，留在面板内会被困在面板盒并被裁掉；打开时迁挂 body、关面板收起、dispose 摘除（09 `arcLogDlgEl`）。节点带实例令牌 `__zuArcOwner`（= 设置面板的 `settingsOwnerId`）：查找、关面板收起、dispose 摘除都只认本实例的节点，多窗格多实例共享 body 时互不误删（v623）。关闭靠节点自绑的 click（点背板或 × 收起，监听只绑一次）与打开期间挂在 `document` 捕获阶段的 Escape 监听（关闭、关面板、dispose 时摘除——弹框是设置面板的子模态，面板自身的 Esc 处理会整体让位，弹框不接就没人关）；原生配色 `color-scheme` 随 `html.dark`。弹框根按文档级约定登记（与统计详情弹框 `.zu-ud-dlg` 同款）：`ZU_UI_ROOTS`、00 启动自清、no-drag（自有规则）、08 tip 外点豁免、09 inModal 豁免、10 `isOwnOverlay` 与 `OWN_LAYER_SEL`、05 性能观测自有 UI、01 设置面板子模态白名单、设计系统规格 §11 浮层表；颜色 Token 走宿主变量透传，**不在节点上手写 Token 声明**（v623；主题类切在 `html` 上，body 作用域继承得到深色值，真机实测）。未显式打开（`hidden !== false`）时同步是空操作——不渲染行、不补图标、不迁挂，迁挂与图标克隆都发生在真正打开那一步（v623：此前实例启动即克隆图标，图标源缺失时抛错会让整个浮层实例起不来）。数据源=quota-client 内存环形日志（`autoResetView().log` 加法字段，条目 `{at,k,p,x}`，核销成功条目附 `bf`/`af`——k=事件种类、p=当时 5h 已用%、x=短说明；v619 降噪后 kinds 只剩使用前后与异常：`hit` 判定命中（使用前）、`ok` 核销成功（使用后，附重置前/后剩余）、`veto` 复核/凭据否决、`fail` 失败分级、`freeze`/`thaw` 止损与解冻；三条件未达的节拍跳过（below_percent 等，每拍都跳）与 `fire` 不再记）。仅内存不落盘（重启清零；跨重启排查走主进程既有 LOG 行），无凭据、无幂等键、无服务端 id；时间含年、事件附目标卡到期时间、说明标注额度窗口（v633：日志条目新增 `ce`=选卡到期毫秒与 `w` 恒 `"5h"`，旧条目缺字段时渲染端按 5 小时额度降级；卡片数据无卡号，按到期时间指认；括号随语言——英文界面「 (card expiring YYYY-MM-DD HH:MM)」用半角，与静态 `L()` 文案同口径）；门控静默跳过（disabled/stale/cooldown/三条件未达）一律不记，防高频刷屏。

## 7. 与宿主 autoplay 的并发

宿主自己的 autoplay/用户手点与本插件可能同窗竞态：两段新鲜复核把窗口压到秒级，残余风险（双方同刻各烧一张）接受并在本节声明；核销后双方都从新鲜 status 收敛。

## 8. 非目标

周卡/WEEK、团队套餐、Z.ai 家族、`/opportunity` 自动申请、网页核销端点、远端/MCP/CLI 暴露。（设置 UI 已随 v613 落地，见 §6b。）

## 9. 验收场景（tests/quota-auto-reset.test.cjs）

1. 边界：percent 97/98/100；resetsAt null / 恰好等于阈值（不触发） / +1ms（触发）；卡剩余恰等于 `max_card_expire_min`（不触发） / −1ms（触发）；剩余 ≤5s 安全缓冲不触发；`max_card_expire_min=0`（存量配置）判阈值损坏 fail-closed、不触发；7 天内已过期卡（status fiveHour 里的过期条目）不触发。
2. 门控：enabled 缺省关；`quotaOn`/`resetOn` 任一关；quota cred source 非 host；团队 reset 凭据；数据 stale；配置损坏 fail-closed。
3. 冷却：本机冷却窗内 skip；`lastUsedAt` 2 分钟前 → 冷却内 skip；热换重建实例（内存冷却清零）后仅凭 `lastUsedAt` 仍拦截。
4. 执行器：缓存命中但实时复核已归零/卡已消失 → 不发 POST；成功路径 POST body 形状（idempotency_key 长度/两字段）、成功后 force 刷新两条链；信封 `{code:0,data:{used:true}}` 才算成功；`used:false`、code 400 业务错误按 B 类；401 冻结；超时同键重试一次后放弃。
5. 提频：高水位条件进出时 bigmodel nextAt 在 30s（`AUTO_POLL_FLOOR_MS`）与 TTL_MS 间切换，其他源 nextAt 不变。
6. 开关边沿与退避窗（v623）：先关后开且中间没有任何结算也解冻；B 类退避窗内配置变坏，强制结算后推到渲染端的帧带 `configError` 与 `config_error` 决策。
7. 已移除的 `dry_run`（v625）：开关开着且 `dry_run: true` 判配置损坏（视图 `configError` 为 `dry_run removed`、判定 `config_error`、不提频、绝不核销）；`dry_run: false` 与开关关着不拦；去掉该键即恢复。主进程写动作：参数保存清掉该键，只拨开关不清。渲染端：该原因下状态头为短句、触发说明位置显原因。
