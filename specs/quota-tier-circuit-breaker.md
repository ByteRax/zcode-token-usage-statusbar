# 额度适配器分级与单源熔断

多源调度器的每一家适配器按实测证据标注等级，并在调度器里为**每个源**加独立的熔断器：一家持续失败时只暂停它自己的自动查询，不拖慢、不阻塞其它源。本规格只动「查不查、何时再查」与 ⚙ 面板的中性提示，不改任何额度口径、窗口分类、凭据契约与 fail-closed 规则（总不变量见根 [AGENTS.md](../AGENTS.md) §5 与 [quota.md](../docs/rules/quota.md)）。

## 1. 适配器等级（`tier`）

每个适配器对象新增 `tier` 字段，取值 `"verified"`（Tier 1）或 `"experimental"`（Tier 2）。等级是**证据等级**，不是功能开关：Tier 2 的适配器照常解析、照常展示，只在 ⚙ 面板带一枚中性徽标。依据是 [docs/quota-support-audit.md](../docs/quota-support-audit.md) 的实测矩阵，改等级先补证据再改表。

| 适配器 id | tier | `defaultOn` | 依据 |
|---|---|---|---|
| `bigmodel` | verified | false（不变） | 本机真实账号实测 |
| `zcode-start` | verified | false（不变） | 本机实测 |
| `opencode` | verified | true（不变） | 2026-11-15 实测 |
| `r4` | verified | true（不变） | 2026-11-17 实测 |
| `magpie` | verified | false | 2026-12-24 本机真实 Magpie 网关 + 真实 r4coder/codexapis 配额卡适配器全链实测；2026-12-25 审查修复后另一本机真实网关复测（桌面待完全重启复核） |
| `stepfun` | verified | true（不变） | 2026-11-21 外部贡献者真账号 |
| `custom` | verified | false（不变） | sub2api `/v1/usage` 全链实测 |
| `zai` | experimental | false（不变） | 源码/夹具证据，未真账号验收 |
| `bigmodel-team` / `zai-team` | experimental | false（不变） | 线上形状来自报告者抓包，未用团队账号复核 |
| `minimax` | experimental | **false**（原 true） | 未真账号实测 |
| `kimi` | experimental | **false**（原 true） | 未真账号实测 |
| `commandcode` | experimental | **false**（原 true） | 未真账号实测 |
| `qianwen` | experimental | **false**（原 true） | 未真账号实测 |
| `ollama` | experimental | **false**（原 true） | 未真账号实测 |
| `cline` | experimental | false（不变） | 未真账号实测 |
| `anthropic` | experimental | false（不变） | 未真账号实测 |
| `mimo` | experimental | false（不变） | 未真账号实测 |
| `volcano` | experimental | false（不变） | 未真账号实测 |
| `scnet` | experimental | false（不变） | 账本估算，非官方在线额度接口 |
| `deepseek` | experimental | true（不变） | 夹具验证，未真账号实测 |
| `openrouter` | experimental | true（不变） | 夹具验证，未真账号实测 |
| `siliconflow` | experimental | true（不变） | 夹具验证，未真账号实测 |

- 既有 `unverified` 标记保留不动（适配器注释与既有测试引用它），`tier` 与它并存；`tier` 是面向调度与展示的唯一等级字段。
- 复合源（id 形如 `<vendor>:<providerId>`，自定义中转为 `custom:<providerId>`）的 `tier` 取其适配器的等级（经 `adapterOf` 解析）；适配器没有 `tier` 时按 `"experimental"`。

### `defaultOn` 调整的边界

`defaultOn: false` 只影响「凭据存在即自动激活」这一条路径：仅凭 env 变量或 `quota-secrets.json` 里填了 key，不再自动激活，需要用户在 ⚙ 面板显式打开该源。`defaultOn` 同时决定 ⚙ 面板里该源开关的回显（未显式配置时复选框的默认态），所以也进入 §3 排序里的「勾选」一档。以下三类**不受影响**，改 `defaultOn` 前后行为逐字一致：

1. 用户显式启用的源（`quota-secrets.json` 的 `sources.<id>.enabled === true`）照常激活——**绝不覆盖用户的显式开关**。
2. 本分栏会话模型归属的源（primary 解析，`byProvider` 命中）照常进集合，与 `defaultOn` 无关。
3. 显式关闭（`enabled === false`）仍然禁用。

## 2. 单源熔断器

### 状态所有者

熔断状态归调度器的每源状态对象（`states` 里的 `st`），与 `backoffIdx`/`nextAt`/`epoch` 同生命周期：随常驻主进程生灭、随源撤销（`deactivateSource`）与身份切换（`rememberProvider` 的 context 变化）清零；不进 `config.json`、不落盘；字段经 `view()` / `sourcesConfig()` 下发渲染端，不写日志。重置卡轮询器是独立链，**不接熔断器**，退避规则不变。

| 字段 | 含义 |
|---|---|
| `st.consecutiveFails` | 连续的 `network_error` / `parse_error` 结算次数 |
| `st.circuitUntil` | 熔断到期时刻（ms 时间戳）；0 表示未熔断 |

常量：`CIRCUIT_THRESHOLD = 3`，`CIRCUIT_MS = [15 分, 1 小时, 6 小时]`。

### 结算规则（`settleError` / `settleOk`）

- `network_error` / `parse_error`：`consecutiveFails += 1`。达到 3 次即熔断：`circuitUntil = now + CIRCUIT_MS[min(consecutiveFails − 3, 2)]`、`nextAt = circuitUntil`（15 分 → 1 小时 → 6 小时，封顶 6 小时），**不再走原退避阶梯**。未达 3 次时沿用原退避（`BACKOFF_MS` 阶梯、`parse_error` 的 30 分钟）。
- `rate_limited`（429）：`consecutiveFails = 0`，维持 `Retry-After`（钳 30s–10min）。
- `auth_failed`（401/403）/ `no_plan`：`consecutiveFails = 0`，维持现有「冻结到凭据指纹变化」。
- 其它结果（`unsupported`、`not_configured`、`disabled`）：`consecutiveFails = 0`，规则不变。其中 `not_configured` / `disabled` 不经 `settleError`（适配器不抛这两个 code，`tickSource` 对 `not_configured` 的短路也不动计数），计数在随后的 `deactivateSource` 里清零，效果等价。
- 成功（`settleOk`）：`consecutiveFails = 0`、`circuitUntil = 0`，熔断立即闭合，TTL 照旧。

### 调度规则（`tickSource`）

- 熔断期内（`consecutiveFails >= 3 && now < circuitUntil`）非强制拍直接返回，不发请求。这道门是显式的，不能只靠 `nextAt`：既有唤醒路径 `credentialsChanged` 会把 `nextAt` 置 0（重置卡的 poke 只动重置卡自己的状态，不碰额度源）。
- `circuitUntil` 过后放行**一次**探测（半开）：成功即闭合；再失败则按上式升档重开（1 小时 → 6 小时）。
- 凭据指纹变化（现有 `cred.fingerprint !== st.fingerprint` 分支）：`consecutiveFails = 0`、`circuitUntil = 0`——换 key 立即解冻。`credentialsChanged()` 会把熔断中的源一并唤醒（`nextAt = 0`），由该指纹分支判定：指纹变了立即发请求，没变被显式熔断门拦回——否则 env / secrets 凭据源换 key 后做不到「立即解冻」。
- 手动刷新（无参 `refresh()`，内部走 `tick(true)`；`refreshSource`；⚙ 面板「立即刷新」/「立即重试」）对目标源清零后立即发请求，绕过熔断与一切退避。
- 撤销（`deactivateSource`）、身份切换（`rememberProvider` 的 context 变化）与 SCNet 新账本到位（`noteSnapshotExtras`，等同数据源更换；仅当该源 `status` 为 `no_plan` 或 `network_error` 时）同样清零。
- 代际守卫（`ep !== st.epoch` 丢弃旧响应）不变。

### 强隔离

`tick()` 的逐源循环与 `activeSet()` 里对每个源的 `resolveCred` 调用都各自包 `try/catch`：任何一个源同步抛错，只记一条日志、按一次 `network_error` 结算记到**该源**，循环继续处理其余源。`refreshSource` / `tick(true)` 同样不外抛。一个源异常绝不让后面的源少跑一轮。

- 隔离路径（`tickSource`、`resolveCred` 的 `try/catch`）的异常原文不进状态、不进 `view()`：结算文案固定为 `internal error`。`resolveCred` 的异常信息可能夹带 provider_config 片段，凭据不得外泄。`fetchOne` 同步抛错走既有 `.catch`，原始 message 仍进 `lastError` → `view().error`，与此前一致。
- `activeSet()` 处在 `view()` 的推送路径内：它的隔离结算不触发 `onUpdate`（同步回调会递归重入），且只在「到期的那次尝试」计一次（`view()` 被高频调用，逐次累计会让计数随推送节奏而非尝试次数增长）；`tick()` 在循环后为这类结算补一次通知。
- **熔断期内的同步抛错不是一次请求尝试**：不结算、不升档，按熔断门同款拦回（`nextAt = circuitUntil`）。`credentialsChanged` 会把熔断中的源 `nextAt` 置 0，而下一拍先到 `resolveCred` 才到 `tickSource` 的熔断门（指纹要凭 `resolveCred` 的结果才算得出）——在这里结算会让没发请求的源一路升档到 6 小时。抛错时无从判定换没换 key，按指纹未变处理；到期后的半开探测那一次照常结算（再抛错即升档重开），手动刷新（`force`，`tickSource` 里先清零熔断）照常记一次。

### 接口（`view()`）

`view()` 的每个源条目（`sources` 与顶层镜像）新增 4 个字段，全部 additive，旧渲染端判空不渲染：

```js
{ tier: "verified" | "experimental", circuitOpen: true | false, circuitUntil: <ms>, consecutiveFails: <int> }
```

- `circuitOpen = consecutiveFails >= 3 && now < circuitUntil`；到期后半开探测期间为 `false`。
- `circuitUntil`：熔断期内是到期时刻；成功、手动刷新、凭据指纹变化、撤销、身份切换与任何非熔断结算后为 0；「已到期、尚未探测」的窗口内保留已过去的时刻戳（渲染端只在 `circuitOpen === true` 时读取它）。显式关闭的源（`enabled === false`）也带这 4 个字段。
- `sourcesConfig()`（⚙ 面板的源元数据）同带 `tier`，并额外带 `active`（该源当前在活动集合里，取自 `activeSet()` 的结果）与 3 个熔断字段——面板的熔断提示与列表排序（活动源最先，见 §3）需要 `active`；`enabled` 是开关回显（与面板复选框同款），推不出「在集」。熔断字段取该适配器下**正在熔断的任一源**，都不熔断时才取代表状态（「首个 ok 账户」）：复合源多账户时另一账户熔断，面板这一行同样要出提示与「立即重试」（按钮本来就刷新该厂商各账户），不能被 ok 的代表状态盖住；多个账户同时熔断时取到期最晚的那个（提示写的是「全部恢复」的时间，不会先显示一个较早的再跳变）；其余字段（状态、`fetchedAt` 等）仍取代表状态。
- 推送协议其余字段、`active`/`byProvider`、TTL、凭据指纹与 `onUpdate` 触发时机不变。额度仍只进桌面快照链，MCP/CLI/`/usage` 不加字段。

## 3. ⚙ 面板展示（09 分片）

- **排序**：额度源列表里在用的源置顶，且已勾选的行不与「未勾选且不在用」的行混排。实现为 `rank = (active ? 2 : 0) + (enabled ? 1 : 0)`，按 rank 降序、序号兜底，实际得到四档：勾选且活动 > 仅活动 > 勾选但未进活动集合 > 其余。活动源（`active === true`，该源在活动集合里）不论开关是否勾选都排在未活动的源之前——内置 BigModel / Z.ai 行靠宿主登录态经账户复合源在用时，行上的开关可以是关的；活动源内部，开关为开的（含默认开启）排在开关关着的之前。已勾选但尚未进入活动集合的源（`enabled === true`，如默认开启但还没配密钥）排在关闭的行之前；各档内保持原有相对顺序。两种错误做法（2026-11-29 真机实证：本机唯一在用的是开关关着的 BigModel 行，六个默认开启的源都没配密钥）：只按 `active` 排，关闭的行会按原始序号插在勾选的行之间（mimo / volcano / scnet 插在 siliconflow 与 opencode 之间，ollama 插在 r4 与 stepfun 之间）；让勾选压过活动（勾选记 2、活动记 1），六个无密钥的默认源会排到唯一在用的 BigModel 行之上。旧主进程不带 `active` 时退化为「勾选的在前」；两个字段都不带时顺序与此前逐字一致。
- **展示期间冻结行序**：`syncQuotaSources()` 在面板打开且停在套餐额度分区期间记住行序（源 id 列表）。源成员不变、只是档位翻转时（勾选或取消勾选、配钥后进入活动集合）沿用既有行序，只更新行内内容——否则勾选后主进程一回推，该行就跳档，鼠标底下换成别的行，连着勾选两行容易误触相邻行。冻结只在展示期间成立：面板关闭或停在别的分区时，每次推送都按当下状态重排且不记序（每次插件推送都会重算排序，面板关着也走；行签名不变时不重绘，凭据输入框聚焦时也跳过重绘），所以关闭期间的档位翻转不会被旧序吞掉。清除冻结序的入口有四处：进入分区（`activateSettingsSec`，切到任何分区都清）、打开面板（齿轮点击分支，以及精简模式 chip 的「打开设置」/右键镜像路径）、面板关闭（`closeSettings`）。清掉之后要等一次列表重绘才看得到新顺序，而源列表只在 `syncPanel()` 里重建、内容不变的推送会被去重：两条打开路径都紧跟 `syncPanel()`，当场重排；导航切回套餐额度分区则由 `activateSettingsSec` 自己调一次 `syncQuotaSources()` 当场重排——不调的话切走再切回会停在旧的冻结序，直到下一次额度状态变化才纠正。除此之外的重排时机：首次展示、源成员增减、实例重建（新实例从空序开始）。
- **徽标**：`tier === "experimental"` 的源在名称旁显示中性徽标「实验性」/ `Experimental`（走 `L()` 双语）；Tier 1 不显示徽标。徽标不着警示色、不抑制任何操作。
- **熔断态**：`circuitOpen === true` 时该源状态区显示中性提示「连续查询失败，已暂停自动查询，将于 HH:mm 重试」（本地时间 `HH:mm` 取 `circuitUntil`）与一枚「立即重试」/ `Retry now` 按钮。按钮复用该源既有的强制刷新动作（`quota-src-refresh`），只在熔断态把文案换成「立即重试」；点击即清零并发起请求。熔断态下按钮**不受开关状态禁用**：熔断态也会出现在开关关着但在用的行上（如靠宿主登录态的内置 BigModel 行），此时点它就是对这一个源的手动刷新；离开活动集合的复合源不会立即撤销，`active === false` 的行同样可能带着可点的「立即重试」。只有查询进行中（`busy`）才禁用。非熔断态沿用既有规则（开关未勾选或查询进行中禁用）。显式关闭的源进不了熔断态（`activeSet()` 先把它撤销并清零计数）。
- **兼容**：字段缺失（旧主进程、旧 `quota-client.cjs`）时徽标与熔断提示都不渲染，按钮行为与此前逐字一致；列表顺序按上面「排序」段的退化规则（缺 `active` 时勾选的在前）。热文件可能先于冷文件部署，渲染端不得假设新字段存在。

## 4. 验收场景

| 场景 | 期望与验证 |
|---|---|
| 等级标注 | 每个适配器都有 `tier`，取值 ∈ {verified, experimental}；表内 7 个 verified，其余 experimental；`view()` 透传，复合源取适配器等级 |
| `defaultOn` 调整 | 5 个改 false 的源仅有 env/secrets key 时不再自动激活；显式 `enabled: true` 仍激活；作为 primary 仍进集合；显式关闭仍禁用；其余适配器激活条件不变 |
| 连续失败熔断 | 同源连续 3 次 `network_error` → 第 3 次后 `circuitOpen`，`circuitUntil ≈ now + 15 分`；期内 `tick()` 对该源零请求；到期后放行一次探测 |
| 升档与封顶 | 半开探测再失败 → 1 小时；再失败 → 6 小时；之后恒 6 小时 |
| 计数与闭合 | 成功一次即 `consecutiveFails = 0`、`circuitUntil = 0`；`rate_limited`/`auth_failed` 把计数清零并走各自既有规则；手动刷新/凭据指纹变化立即清零并发请求 |
| 强隔离 | 源 A 的 `resolveCred` 同步抛错 → 隔离结算记一次 network_error（文案固定 `internal error`）；`fetchOne` 同步抛错 → 走既有 `.catch` 记 network_error；两种情形下源 B 同一轮都照常发起请求；`tick()` 不外抛 |
| 强隔离 × 熔断 | 熔断中的源 `resolveCred` 同步抛错（`credentialsChanged` 唤醒后走 `view()` / `sourcesConfig()` / `tick()`）→ 不结算、不升档，`nextAt` 回到 `circuitUntil`，到期时刻不变；到期探测那次结算一次并升档（15 分 → 1 小时）；手动重试与 `refresh()` 整轮只记一次、不延续档位；全程对抛错源零请求、异常原文不出现在任何输出 |
| 面板 × 复合源 | 同适配器两个账户，代表状态 ok、另一个账户熔断 → `sourcesConfig()` 该行 `circuitOpen: true` 且带熔断账户的 `circuitUntil`，`status` 仍是代表状态的；第三个账户随后熔断（到期更晚）→ 取到期最晚的那个；「立即重试」清零该厂商全部账户 |
| 不误伤 | 两次失败一次成功交替 → 永不熔断；2 次失败不熔断（走原阶梯）；`auth_failed`/`no_plan` 永不触发熔断 |
| 面板 | 在用的源最先 → 已勾选未配钥 → 其余按原序（勾选且活动 > 仅活动 > 勾选未活动 > 其余）；experimental 源带「实验性」/`Experimental` 徽标且不着警示色；熔断态出现中性提示与「立即重试」，点击发强制刷新，开关未勾选但在用的行（`enabled: false` + `circuitOpen`）同样可点；字段缺失时不渲染徽标与提示（变异：删掉判空守卫，旧协议用例变红）；展示期间档位翻转不挪行、行内内容照常更新，成员增减才重排；未展示时（面板关闭或停在别的分区）每次推送按当下状态重排、不记序；首次展示、进入分区、打开面板、关闭面板、成员增减、实例重建都会重排；经真实注册的监听器再走一遍（导航点击委托、面板 Escape、齿轮点击、精简模式 chip 右键）：切回分区与两种重开面板都当场按当下档位重排（没有新推送），Escape 关闭后旧序丢弃；删掉任一清除点或删掉进入分区时的当场重绘，该行为用例变红 |
| 既有回归 | `tests/quota-*.test.cjs` 全部通过；退避阶梯、`Retry-After`、冻结解冻、重置卡链的既有用例逐字不变 |

自动化入口：`tests/quota-circuit-breaker.test.cjs`（调度器行为）、`tests/overlay-settings.test.cjs`（面板）。真实厂商的持续故障与解冻需桌面验收，VM 不代替实机证据。
