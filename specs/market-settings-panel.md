# 市场行情设置 · 状态条设置面板分区（D07′ 分册）
> **【2026-12-10 · V4.0 取代说明】本文件是 V3.x 的规格与决策记录，保留作脉络。V4.0 起行情模块的权威规格是 `specs/market-v4-workspace.md`（产品范围、ADR V4-01…V4-10、V4 配置 schema）与 `specs/market-v4-bridge-contract.md`（视图桥契约 A／B）；本文件与它们冲突处一律以这两份为准。** 面板的落盘文件与凭据写路径已改：配置 `market-v4-config.json`、凭据 `<dataPath>/market-v4/credentials.json`、面板→扩展的凭据请求文件 `market-v4-credential-request.json`／回执 `market-v4-credential-ack.json`，金十 Token 入口随金十退役移除；文件契约以 `specs/market-v4-bridge-contract.md` §8（契约 B）与 §4 的 `credential.set` 为准。面板本身的交互说明仍然有效。


> **状态：已实现（2026-12-05，浮层代际 v635，随 PR 合入后待发版）。** 本文件记录决定 **D07′（取代 D07）** 与「状态条设置面板
> 行情分区」的完整契约：市场行情的设置不再走宿主 `userConfig`，改落插件运行目录文件；状态条设置面板
> （浮层 ⚙）新增「市场行情」分区，与行情视图里的设置页读写同一份文件。上位契约：`specs/market-center.md`
> §4.4 / §4.5 / §5 与 `specs/market-architecture.md` §7；D07′ 范围内与本文件冲突时以本文件为准，其余仍以
> 总纲为准。实现落地后以源码与测试为准；改行为先改本文件。

## 1. 目标与决定

**背景**：维护者 2026-12-05 19:25 原话：「不要把设置放到那里面，帮我将设置改为放到 状态栏设置里面，类似
资源与性能中心」。起因是在插件自己的「状态条设置」面板里找不到「市场行情总开关」——它当时在宿主的
插件设置页里。

**决定 D07′（取代 D07）**：行情配置不再走宿主 `userConfig`（`ctx.settings.get / update / onDidChange`），
改走三个文件：

- 配置：`<运行目录>/market-config.json`（写入方：主进程桥 + 行情扩展，两个）；
- 状态：`<运行目录>/market-status.json`（写入方：行情扩展）；
- 凭据：`<扩展数据目录>/market/credential.json`（只由行情扩展读写）。

**为什么反转**：设置面板是渲染端浮层，与行情扩展（扩展宿主进程）不在同一进程——

- 扩展读不到渲染端 localStorage（「资源与性能中心」的设置能放 localStorage，是因为它的逻辑都在渲染端
  与主进程里；行情引擎与设置页动作都在扩展进程）；
- 宿主 `userConfig` 的 `onDidChange` 只在扩展进程内触发，浮层订阅不到，也没有「扩展在跑、引擎什么状态」
  的回传通道；
- 两个进程要看到同一份数据与彼此的状态，唯一落点是双方都能读写的运行目录文件。

**升级口径**：未发版、不做旧值迁移。此前在宿主插件设置里保存过的行情值不再读取（留在宿主配置里无害，
宿主按既有策略处理）；主进程是冷文件，升级后要完全退出并重启 ZCode。

## 2. 文件与互斥

运行目录定位沿用扩展现有逻辑：`process.env.ZUSAGE_PLUGIN_RUNTIME || ~/.zcode/zcode-token-usage-statusbar`
（`extension-main.cjs` 顶层已按此定位运行目录，消费 `ext-open-request.json` 的同一条链）；主进程侧用写
`ext-open-request.json` 的同一目录，两侧才落在同一处。扩展数据目录是 `ctx.extension.dataPath`（行情引擎的
`owner.json`、`auth` 已在那里）。

### 2.1 配置文件 `market-config.json`

- UTF-8；写入一律「同目录临时文件 + rename」原子替换；**不含凭据**；顶层 `"version": 1`。
- 写失败（临时文件写不出，或 rename 被拒——Windows 上目标被杀软 / 索引器瞬时占用、或带只读属性时会遇到）时
  清掉自己那份临时文件后原样抛出，运行目录不留残片；主进程桥与行情扩展两侧同款。
- 键与默认值（原生 JSON 类型，不再是 JSON 字符串）：

| 键 | 类型 / 默认 | 说明 |
|---|---|---|
| `market_enabled` | boolean / `false` | 总开关；关闭时引擎同步停止、取消全部在途、排程与订阅，保留自选与偏好 |
| `market_nav_enabled` | boolean / `true` | 「市场行情」入口：左侧主导航（渲染端注入，锚 nav-primary-slot-item）＋侧边面板启动页「扩展」分区（清单声明） |
| `market_chip_enabled` | boolean / `true` | 输入框行情芯片 |
| `market_chip_instrument` | string / `"commodity:spot:XAUUSD"` | 芯片品种（须在资产目录内） |
| `market_chip_mode` | string / `"fixed"` | `fixed` / `compact` / `detail` / `hidden`（v661：detail=标准文案＋当日高低，放不下自动回落 fixed） |
| `market_color_mode` | string / `"cn"` | `cn` 红涨绿跌，`intl` 绿涨红跌 |
| `market_refresh_base_seconds` | number / `30` | 芯片刷新间隔，30–120 |
| `market_providers` | object / 已准入三源默认 `{"enabled":true}`、金十默认 `false`（2026-12-07 维护者决定「已准入的数据源默认开启」，ADR D32；文件显式值覆盖默认，手动关过的不动） | `{"<源id>":{"enabled":布尔}}`，源 id 只认 `sina / tencent / eastmoney / jin10`；**没有**准入字段 |
| `market_routes` | object / `{}` | 每个能力的候选顺序；只能排已准入且声明了该能力的源 |
| `market_watchlist` | object / `{"version":1,"items":[],"highFreq":[],"groups":{},"revision":0}` | 最多 50 条，高频最多 12 条；只含偏好；`revision` 随每次自选变更递增（ADR D25 乐观并发控制，缺省 0） |
| `market_provider_consents` | object / `{}` | **逐源同意记录**（2026-12-06 新增，ADR D27）：`{"<源id>":{"admission":"APPROVED","at":<epochMs>}}`；不是授权本身，只记录「用户在哪个准入状态下显式开启了该源」 |

- 读取与归一（fail-closed，沿用扩展 `normalizeMarketConfig` 现有规则）：
  - 文件不存在、或解析出来不是对象 → 全默认（等价 `{"version":1}`）；
  - 缺键、类型或取值非法 → 该键回默认并记诊断，其余键不受影响；`market_enabled` 非法按关闭；
  - 读取方对 `market_providers` / `market_routes` / `market_watchlist` **同时容忍 JSON 字符串形态**（兼容期）；
  - `version` 缺失或不是 `1` → 整份按默认处理并记诊断；读取方不认识的键不回显、不从文件里删，**两个写入方
    写入时也原样保留**文件里不认识的顶层键（同口径，留作前向兼容）。
- **文件损坏（JSON 解析失败）不能被默默重建**：只读的一方（面板的 `market-config-get`）回 `corrupt:true`
  并提示；写入方发现坏文件，先把它改名为 `market-config.json.corrupt-<时间戳>` 留证，再写新文件（面板与
  视图各按自己的文案提示）。

### 2.2 互斥锁 `market-config.json.lock`

- 两个写入方（主进程桥、行情扩展）写配置前必须取锁：独占创建（`wx`），内容写 JSON
  `{pid, token, createdAt}`（2026-12-06 加固，ADR D25：旧内容只有 pid）——`token` 是取锁方随机
  ≥8 字节 hex，**释放只删自己的锁**（读回 token 与自己一致才 unlink；不一致说明锁已被别人持有，走重试）；
- 取锁间隔 25 毫秒，最多等 2 秒；**残留锁的回收要证明无活动持有者**（同 ADR D25，取代「mtime 超 10 秒
  即删」）：锁 mtime 超过 10 秒**且**（锁内 `pid` 已死——`ESRCH` 算死、`EPERM` 算活；**或**锁年龄超过
  60 秒租约上限）才删除重试；`pid` 存活且未超 60 秒 → 继续等（慢事务不被抢）；删除前双 `stat` 核对
  inode 未变（既有行为保留）。
- 取不到 → 本次写入失败，返回 `{ok:false,error:{code:"busy"}}`；用完（成功或失败）立即删除；
- **自选变更带乐观并发控制**（同 ADR D25，V3.1 E05）：`market_watchlist` 增加 `revision` 整数键（归一化
  缺省 0，只增不清）；每次自选变更（add/remove/pin/group/reorder）在锁内 `revision+1` 落盘；`watch.reorder`
  必须带 `expectedRevision`——与当前不一致时**不落盘**，返回
  `{ok:false,error:{code:"conflict"},revision:<当前值>,watchlist:<当前自选>}` 让页面提示刷新后重试，不自动
  覆盖其他窗口的新项。两个写入方的行为一致并由共享用例契约锁定。
- 两个写入方各持一份**行为一致**的实现，由同一组用例描述（先写共享用例契约，再各侧实现）。

### 2.3 状态文件 `market-status.json`

行情扩展写；原子替换；节流 ≥1 秒；**不含凭据**（凭据只反映为 `credentialSet` 布尔）：

```json
{
  "version": 1,
  "updatedAt": 0,
  "pid": 0,
  "generation": 0,
  "module": { "enabled": false, "state": "" },
  "engine": { "state": "", "reason": null, "platform": "" },
  "providers": [{ "id": "sina", "admission": "APPROVED", "enabled": false }],
  "credentialSet": false
}
```

- `module.state`、`engine.state / reason` 沿用扩展现有 `moduleBrief()` 与 health 的口径；`platform` 照引擎
  只读诊断面给（POSIX 本机套接字 / 短目录回退；win32 具名管道 `pipe`，2026-12-15 起启用）。
- `generation` 是模块代际（`applyConfig` 等配置应用时递增的那一个）；消费方只用于判断状态新旧，
  不与选举代际比较。
- **关闭模块时也写一次**（面板才能显示「已关闭」而不是「扩展未运行」）。
- **停用（`deactivate`：插件停用 / 卸载 / 重载 / 宿主退出）时删除状态文件**：此后没人维护它，面板显示「行情扩展未运行」，
  不停留在停用前的状态。停用之后到达的迟到工作一律作废：在途的配置写入回执不再应用；**引擎启动在途时被停用**，启动收尾
  把这次激活停掉（停用那一刻还看不到它），不回到运行态、不订需求、不排定时器、不写状态文件。
- **Zero-Patch 模式（运行目录里没有 `inject-main.cjs`，状态条桥不在位）不写状态文件**：没有面板要看它，
  运行目录在激活后必须只有目录本身（`tests/extension-zero-patch.test.cjs` 守着这条零足迹契约）。
- 写失败静默：只记诊断计数，不拖累扩展主流程。

### 2.4 凭据文件 `<扩展数据目录>/market/credential.json`

- 权限 0600，内容 `{"jin10_token":"…"}`；**只由行情扩展读写**：
  - 视图动作 `credential.set`（首尾空白去掉后长度 8–4096、只含可见 ASCII）写入；`credential.clear` 删除；
  - 不进任何快照、状态文件、日志、诊断、投影与导出。
- **落盘事务加固（2026-12-06，ADR D26）**：
  - 原子写：同目录临时文件（`0600`）+ `rename`，不在最终路径上就地 `writeFileSync`（中断不留残缺 JSON）；
  - 写前校验（任一不过就不写，fail-closed）：`market/` 目录与 `credential.json`（如已存在）`lstat` 必须
    是本用户所有的普通目录/普通文件、非符号链接；已存在文件的 mode 必须 `0600`；
  - 写后校验：`stat` 回读 mode 与内容字节数；`chmod` 失败**不再静默忽略**——删除已写文件并返回失败
    （旧实现 chmod 失败仍留明文，是 fail-open 泄漏面）；
  - 写失败回执 `{ok:false,error:{code:"credential-store-failed"}}`，凭据只留在内存（session-only），不降级
    写明文；
  - 读路径同校验（非本用户 / 链接 / 弱权限 → 按未设置处理并记诊断，不读内容）；
  - 检测到旧明文放宽权限的存量文件：首次写入时按上述校验重建（先删旧文件再原子写）；不自动上传、不
    复制到其他位置。
  - OS keychain 评估记录：宿主未提供扩展可用的 keychain API 证据（架构分册 §10 U1 只证明过宿主
    `settings.*` 通道，D07′ 已弃用该通道），维持「插件自管 0600 文件 + 上述 fail-closed 加固」；未来拿到
    宿主安全存储能力再迁移（ADR 记录，不阻塞本版）。
- 状态条设置面板（2026-12-07 起）与行情视图设置页**都提供 Token 输入框**（同一份凭据，只写不读、
  不会回显）；面板侧写路径见 §3 的 `market-credential-write`（ADR D33）。两边状态都读状态文件
  `credentialSet`，保持一致。

### 2.5 扩展侧消费

行情扩展监听运行目录，`market-config.json` 变化即重读并 `applyConfig`；Windows 漏事件靠 10 秒轮询追平。
本进程写入（视图设置页）仍即时生效，不等文件事件。

- **复用扩展宿主既有的那一套**：经 `extension-main.cjs` 激活时，不另建 `fs.watch` 与周期定时器，而是订阅
  扩展宿主为 `ext-open-request.json` 已建的运行目录监听与 10 秒轮询（`onRuntimeDirEvent`）。扩展宿主全程
  **只有一个周期定时器、一个目录监听**——`tests/extension-phase1.test.cjs` 守着这条，行情设置不得把它变成两个。
- **单独创建挂载时才自建一套作为回退**（`createMarketMount(ctx, { runtimeDir })`，测试与跨层用例用这种直起方式）。
- **桥不在位时不监听、不轮询**（与上一节的状态文件同一判定：运行目录里有没有 `inject-main.cjs`；判定只在经
  宿主激活的路径上生效，单独直起挂载只出现在测试里、不判定）。

## 3. 主进程桥（`inject-main.cjs`）

动作前缀 `market-`，沿用现有「主窗 + 本地页」信任门。主进程是冷文件：本节动作随升级完全重启后才存在，
旧主进程上动作不存在（面板据此显示需重启提示）。

| 动作 | 入参 | 行为与回执 |
|---|---|---|
| `market-config-get` | — | 读配置与状态 → `{ok:true, config, exists, corrupt, status, statusAt, statusAlive}`；`status` 为状态文件内容或 `null`；`statusAt` 为状态文件时间戳（缺失为 `null`）；`corrupt` = 文件存在但 JSON 解析失败；`statusAlive` = 状态文件里的 pid 是否还活着（主进程 `process.kill(pid, 0)`：`ESRCH` 算没活着，`EPERM` 算活着；无状态文件为 `null`） |
| `market-config-set` | `{patch}` | ① 校验 patch（见下）② 取锁 → 读 → 合并 → 原子写 → 放锁 → `{ok:true, config}` |
| `market-config-reset` | — | 取锁 → 写 `{"version":1}` → 放锁 → `{ok:true, config}`；**不动凭据** |

- 回执里的 `config` 是「文件里的值叠在默认值上」的结果（缺键、非法键回默认；三个对象键的 JSON 字符串
  形态解析成对象；深度校验仍以扩展为准）。
- patch 校验（扩展归一化的子集）：
  - 未知键 → 列入 `invalidKeys` 并**整体拒绝**（不部分应用）；
  - 布尔键必须布尔；枚举键必须在集合内；数字键必须有限且 30–120，否则回 `invalid-input` 并指出键；
  - `market_providers` 必须是对象，键只能是 `sina / tencent / eastmoney / jin10`，值必须是 `{enabled: 布尔}`；
    **不要求四源齐全**——补丁按源合并，面板只带被点的那一个源，不会把别处刚改的源冲掉；
    **启用即写同意记录（ADR D27）**：某个源 `enabled:false→true` 落盘时，同一次写事务内把
    `market_provider_consents["<源id>"]` 写成 `{"admission":"<该源当前登记状态>","at":<epochMs>}`——
    记录「用户在该准入状态下显式开启」；关到 `false` 不删记录（保留历史），重新开启覆盖刷新；
  - `market_routes` 必须是对象（内容深度以扩展校验为准），整键替换；
  - `market_watchlist`（2026-12-06 Round-1 审查 F1 修订，ADR D25 补强）：**两条通用写面**（主进程桥
    `market-config-set` 与扩展 `settings.update`，含旧 JSON 字符串形态）接受它时**必须走与 `watch.*`
    动作同款的结构归一化，并丢弃调用方携带的 `revision` 字段**，落盘 `revision = (当前值或 0) + 1`——
    通用写面不得成为绕过 revision 维护的旁路（Round-1 复现：伪造 revision=9999 可通过 CAS）。非法结构
    按键级归一规则回默认（revision 同样 current+1）。`market-config-reset` 是显式重置语义，
    revision 随归一化缺省归零；
- **consent 门（ADR D27，V3.1 E06；2026-12-07 修订）**：引擎登记一个源发真实请求的第三道门——「登记表
  APPROVED ∧ 用户 `enabled:true` ∧（无记录 **或** 同意记录 `admission` 等于该源**当前**登记状态）」。
  **记录缺失的 APPROVED 源放行**——已准入源自 2026-12-07 起默认开启，默认启用不经显式开关、没有记录；
  显式开启照旧写记录。**有记录但不符**（准入状态变化，如 APPROVED→BLOCKED→APPROVED 的旧记录）仍
  fail-closed 不联网：设置页该源标「准入状态已变化，需重新确认」，用户重新开启一次即刷新记录恢复；
  BLOCKED 的源无论如何都不登记（第一道门不变，用户不能覆盖）。主进程桥与扩展两个写入方都按同一规则
  维护记录。未发版无存量用户：现有开发环境里已开启的源在升级后需重新开启一次，规格如实记入升级说明。
- 推送：主进程监听运行目录，`market-config.json` 或 `market-status.json` 变化时读文件，向浮层推
  `{marketSettings:{config, status, statusAt, at}}`（走现有推送通道）。面板靠它跟进别处（视图设置页）的
  改动，不需要自己轮询。通道固定为 `pushPluginState`（`__zusagePluginUpdate` 插件状态通道，与 `quotaDetail` /
  `enginePatch` 同款），浮层在 `__zusagePluginUpdate` 里消费 `s.marketSettings`；**不走** `pushOnce`（那是用量
  快照通道 `__zusageUpdate`）。两侧的用例要各咬住这一端：主进程侧断言推给 `pushPluginState`，浮层侧用主进程
  真实推出的那一帧喂 `__zusagePluginUpdate`。

## 4. 状态条设置面板的「市场行情」分区

新浮层分片 `src/overlay/05-market-settings.js`：

- 分区 id `market`，分组 `data`，排在「资源与性能中心」之后；标题「市场行情」/"Market quotes"；
- 事件经 09 分片的面板级委托转交本分片，做法同资源与性能中心分区：09 分片在分区激活、点击、change、
  回填处调用 05 分片的函数并把面板节点传进去（如 `zuRcSettingsSync(panel)`）。`09-account-hub-settings.js`
  是实例级分区（代码在实例闭包里），位置不同，不要照它放。文案全过 `L()`；样式走设计 Token；
  **移动端远控页面不显示**；不新增挂 body 的浮层根（恢复默认用行内确认）。

**顶部状态行**：模块开 / 关、引擎状态、各源是否已准入、金十 Token 已设置 / 未设置。状态文件缺失或
`statusAlive === false` → 「行情扩展未运行」；主进程不认识 `market-config-*`（旧主进程）→
「需要重启 ZCode 后才能在这里改行情设置」；`corrupt === true` → 提示配置文件损坏、下次保存时自动重建。
动态拼接的文案（取值不合法时的键名清单、引擎原因）括号与分隔符随语言：中文「（a、b）」全角，英文
「 (a, b)」半角——与静态 `L()` 文案同口径。

**控件**：

| 控件 | 写入 |
|---|---|
| 总开关（旁注「开启并启用数据源后才会联网」） | `market_enabled` |
| 侧栏入口开关 | `market_nav_enabled` |
| 输入框行情芯片开关 + 内容档位（极简＝compact 只价格 / 标准＝fixed 价格＋涨跌幅 / 详情＝detail 加高低 / 隐藏） | `market_chip_enabled` + `market_chip_mode` |
| 涨跌配色：红涨绿跌（中）/ 绿涨红跌（国际） | `market_color_mode` |
| 芯片刷新间隔（秒，30–120） | `market_refresh_base_seconds` |
| 逐个数据源开关（14 个已准入源；生效准入非 APPROVED 的禁用并标「未准入」——生效准入随凭据，2026-12-07；需凭据的源凭据未设时标题上带「需凭据」徽标，设好后收起、清除后恢复） | `market_providers`（逐源 `enabled`，见 market-ui 分册 §3 的合并规则） |
| 逐源行内凭据（需凭据的源各一行：金十、同花顺、TickFlow、Finnhub；样式同行情扩展设置页）：密码框「粘贴 Token（8–4096 字符）」＋「如何设置」（登记了官方页的源：金十、同花顺、TickFlow、Finnhub——后两家 2026-12-13 用户指定补上，地址取自官方来源：TickFlow 官网首页「管理 API Keys」→ `https://tickflow.org/dashboard/keys/`、Finnhub 官方文档「API Key under Dashboard」→ `https://finnhub.io/dashboard`，未登录都先到登录页；面板 `ZU_MKT_HELP_URLS` 与视图 `CRED_HELP_URLS` 两表一致；排在「保存」前面，凭据设置后常驻不收起——2026-12-13 用户指示）＋「保存」＋「清除」（只写不读；保存成功清空输入、失败保留草稿；去掉首尾空白后 <8 或 >4096 行内报长度错、含空格／换行／中文等非可见 ASCII 字符行内报 `Token 只能含英文字母、数字和符号（首尾空白会自动去掉）`，都不发请求；校验错误写两处——分区顶部的操作反馈，和这一行自己的状态字（按钮旁，报错色；与保存／清除的结果同一个位置——面板里滚到看得见某一行的「保存」时顶部那条已在可见范围外，2026-12-13 验收量出），改这一行的输入框、再次保存或清除后撤掉（改输入框时，顶部那一条只在它还是这次凭据报错时跟着撤——已被别的操作的反馈顶替就不动），分区 DOM 重建（切换界面语言、热重载后）后作废——面板关了再开不重建 DOM，草稿与报错都还在；上限 2026-12-13 从 256 放宽：同花顺 API Key 是约 900 字符的 JWE；同日补字符门——真机现场贴进去的是一段中文备注，只查长度会收下，之后每次请求都「网络异常」） | `market-credential-write`（ADR D33：主进程校验后落 0600 请求文件，行情扩展执行凭据落盘事务并回 ack，主进程有界等待 5 秒回执；凭据不进配置，旧主进程动作不存在 → 「需重启」提示） |
| 「恢复默认（行情设置）」带确认 | `market-config-reset` |

**说明行**：行情芯片的样式与品种在上方选择（品种选项来自自选顺序）；自选分组、预警、诊断在行情工作区里改；
需凭据的源的 Token 此处填写（只写不读），与行情视图的设置页是同一份凭据，状态以状态文件
`credentialSet` 为唯一事实源（面板徽标与视图 ✓ 两边一致）。

**数据获取**：面板打开 / 分区激活时请求一次 `market-config-get`，之后靠 §3 推送跟进；热重载后不依赖
内存里的旧值（重新 get）。

## 5. 行情视图里的设置页（保留）

- 动作名与参数（`settings.update` / `settings.reset` / `chip.set` / `credential.set|clear`，
  仍按 `values` 传补丁；`mcp.set_enabled` 已随第二道门删除，ADR D34），由扩展落到 `market-config.json`；
- 凭据提示文案改为「存在插件自己的私密文件里」；
- Zero-Patch 模式（没有状态条，asar 未注入）下，它仍是行情设置的唯一入口——扩展与视图不依赖注入链。

## 6. 清单与升级注意

- 两份 `plugins/zcode-token-usage-statusbar/.zcode-plugin/plugin.json` 与 `.claude-plugin/plugin.json`
  **去掉 `userConfig`**（原 12 个 `market_*` 键整体删除）；文字里凡叫人去「插件设置」改行情的说法同步改
  （用户指南、清单内说明）。
- 宿主对未声明键的 `ctx.settings.update` 会抛 `invalid-input`；清单去掉 `userConfig` 后旧值的行为未知——
  **不做迁移、不读旧值**（未发版，无存量负担；旧值留在宿主配置里无害）。
- 升级后：此前在 ZCode 插件设置里保存过的行情开关不再生效，要在新面板重新打开；主进程是冷文件，
  必须完全退出并重启 ZCode。
- `market-config.json` / `market-status.json` / 锁文件是运行时生成物，**不进任何分发清单**
  （`FILES`、`PLUGIN_ONLY_FILES`、`packageLayout.files` 均不登记）。

## 7. 验收场景

1. 面板里开总开关 → 侧栏入口出现。
2. 面板里连点两个数据源 → 两个都保持（逐源合并，不互相冲掉）。
3. 视图设置页改芯片样式 → 面板显示同步（文件为事实源 + 推送）。
4. 两处同时写 → 后写者等锁、不丢更新（锁内完成读改写）。
5. 主进程是旧版 → 面板显示需重启且写入被拒（动作不存在 → 明确提示，不静默失败）。
6. 配置文件损坏 → 被改名保留（`market-config.json.corrupt-<时间戳>`）并提示，新文件从默认重建。
7. Windows 上文件监听漏事件 → 轮询兜底能追上（≤10 秒 + 写路径主动推送）。
8. Zero-Patch 模式下视图设置页照常可用（唯一入口）。
9. 凭据不出现在任何快照、状态文件、日志与诊断（`credentialSet` 只有布尔）。

## 8. 测试面清单

| 文件 | 新增 / 修改 | 要锁的行为 |
|---|---|---|
| `tests/overlay-market-settings.test.cjs` | 新 | 分区渲染与排序（`data` 组、资源与性能中心之后）；控件 → patch 映射（含逐源 `market_providers`、枚举与范围）；旧主进程提示；推送消费与热重载后重取；文案全过 `L()`；无凭据输入框；移动端不显示 |
| `tests/inject-market-settings.test.cjs` | 新 | `market-config-get / set / reset` 三动作；未知键 `invalidKeys` 整体拒绝；类型 / 枚举 / 范围校验指名键；锁取不到回 `busy`；原子写（rename 失败、临时文件写失败都回结构化错误、文件不变、不留临时文件与锁文件）与 corrupt 改名；`reset` 不动凭据；文件变化推 `marketSettings` |
| `tests/market-settings-roundtrip.test.cjs` | 新（跨层） | 主进程写 → 扩展读全链：两侧锁互斥下并发写不丢更新；三个对象键的 JSON 字符串形态兼容读；损坏文件改名后两侧都能继续 |
| `tests/extension-market.test.cjs` | 改 | 配置源从 `ctx.settings.*` 换成 `market-config.json`（读 + `fs.watch` 目录 + 轮询兜底）；`market-status.json` 写入（节流 ≥1 秒、关闭模块时也写、`credentialSet`、写失败不拖累）；`credential.set / clear` 落 0600 文件；`normalizeMarketConfig` 对原生类型与字符串形态双容忍；写失败（建不出锁 / rename 被拒 / 临时文件写失败）回结构化错误且不留临时文件与锁文件 |
| `tests/extension-view-market.test.cjs` | 改 | 设置页动作名与参数不变；凭据提示文案「存在插件自己的私密文件里」 |
| 插件清单契约（`tests/test_plugin_contract.py`、`tests/test_plugin_package.py`） | 改 | 两份 `plugin.json` 无 `userConfig`；`market-config.json` / `market-status.json` 不进任何分发清单 |
| `tests/test_test_file_layout.py` | 跑 | 新增测试文件的布局登记（新增测试文件后必跑） |

主进程是冷文件：「旧主进程」分支用动作缺失桩描述，不要求实机重启验证。面板分片与扩展监听新增的
定时器、`fs.watch`、监听器要有明确归属与停用验证（导航 / 热重载 / 窗口关闭后不残留，按 AGENTS §4
维护要求与既有计时器棘轮思路）。
