# Magpie 网关额度适配器（`magpie`）

Magpie（yetone/magpie）在 ZCode 里写入自定义供应商：`providerId` / `providerName` 为 `magpie`，`baseUrl` 指向 Magpie 网关（默认 `http://127.0.0.1:3425`），`apiKey` 是网关 key；模型 id 形如 `<上游 provider>/<model>`（`r4coder/deepseek-v4.1-flash`、`codexapis/gpt-6-astra`）。

## 协议与凭据

- 只读 `GET <接口根>/v1/magpie/quotas`，`Authorization: Bearer <网关 key>`（网关同时接受 `x-api-key`，本适配器发 Bearer）；不跟随重定向（调度器 `redirect: "manual"`）。
- 接口根按序取：宿主供应商的 `baseUrl`（保留反代路径前缀，去掉末尾斜杠与结尾的 `/v1`）→ ⚙ 面板 magpie 行的 `sources.magpie.baseUrl`（没有宿主供应商、只在面板里启用时）→ 环境变量 `MAGPIE_ADDR` → 本机默认 `http://127.0.0.1:3425`。有宿主供应商时地址只认它的 `baseUrl`。
- 凭据：`MAGPIE_API_KEY` → `quota-secrets.json` 的 `sources.magpie.apiKey` → `provider_config.json` 里该供应商的 `access.apiKey`（env → secrets → 自动发现，与本仓其余适配器同一口径）。key 只发往上面取到的网关地址，不向第三方域发送；有宿主供应商时，env / secrets 里覆盖的 key 也发往该供应商的 `baseUrl`。默认地址是明文本机端口：网关没运行时，占着这个端口的本机进程会收到 key（宿主自己往同一地址发同一把 key 是同一个前提，属用户自己的配置选择）。
- 响应 `{ data: [Quota], object: "list" }`；每项是一个上游 provider 的订阅账号、套餐 key 或余额 key：
  `provider` / `name` / `kind` / `plan` / `windows[{name, used, remaining, resetsAt, amount, limit, unit, unlimited, text, group, notReadSince, balance}]` / `balance`（货币字符串）/ `until` / `last` / `lastServedAt` / `pin` / `error` / `readError` / `readDeferred`。字段语义以上游源码 `internal/provider/quotas.go`（`Quota` / `QuotaSpan`）为准。
- 凭据只留在内存；下发给渲染端的源 id 不含凭据派生内容（附属源 id 只由供应商与模型名派生）。`401/403` 按调度器 `auth_failed` 冻结到指纹变化；`429` 按 `Retry-After` 退避；坏响应 `parse_error`。

## 选卡（按当前模型）

- 监听到的模型 id 前缀 `<provider>/` 匹配响应项的 `provider`（大小写不敏感）。
- 路由组（`auto/…`、`group/…`）或该 provider 没有配额卡：返回 `null` → 调度器标 `unsupported`（「额度 暂不支持」），绝不拿别的 provider 的数字顶替。
- 同 provider 多账号 / 多 key：优先 `last: true`，否则取最近 `lastServedAt`，最后取首项。这是近似——上游文档的精确规则是查 accounts 接口、按 `pin` 对到「正在服务该模型的那一个账号」，多个账号时「没有唯一额度」；本适配器不额外请求 accounts，展示最近经网关应答的那张。
- 无模型上下文（例如旧引导层两参 `setProviders`）：只有网关全局仅一张卡时展示；多卡返回 `unsupported`，不按 `last:true` 猜，防错配别的套餐。
- 空卡列表同样返回 `null`（不判 `no_plan` 冻结；后续换模型/补配置可重查）。
- 源上下文只记上游前缀（`ctx.upstream`），不记完整模型 id：同一上游换模型上下文不变、不重查；换上游才换代重查。
- 同一供应商被多个 pane 用不同模型选中（2026-12-25 审查修复）：主进程收集全部在用模型（`modelHints[providerId]` 为数组，首个为主，至多 8 个），调度器对每个与主源上下文不同的模型另立附属源（上下文相同的模型共用一个附属源；id＝主源 id 加 `@` 与「供应商＋模型」的 12 位哈希，不含凭据），`view()` 透传映射 `byProviderModel`（键＝`providerId` + `\x1f` + `modelId`）与已分源的供应商名单 `modelSplitProviders`，两者只在真另立了源时发布。渲染端（overlay v887）：供应商在名单里时只认映射，查不到就不出 chip（回退会显示别的 pane 的额度）；不在名单里（旧主进程、适配器不认模型）走 `byProvider`。没有宿主模型标记的窗格照旧上报空选择，主进程收不到它的模型：该供应商已分源时这类窗格取不到映射就不出 chip（宁可不出，也不显示别的上游的额度，标记回来即恢复）；没分源时与升版前一致。退场的附属源当场作废并从状态表删除（在途请求中止、不留旧凭据、⚙ 行的手动重试不会再查它）。每个在用的上游各查一次同一接口（每轮 TTL 一次），不做同供应商共享响应。
- 额度消耗明细面板（`quota-detail-usage`）：渲染端不挑源、不传范围，只在本 pane 的模型命中分源映射（`byProviderModel` 里有「供应商＋模型」这个键）时才带上自己的 `modelId`，其余情形的请求与升版前逐字相同；主进程 `resolveModelUsageSource(providerId, modelId)` 按映射定源，明细跟着各 pane 自己的源走，没分源、模型不在映射里、旧渲染端不带模型时按供应商解析到主源。已知限制：用量行按供应商统计（Period Sync 协议如此），同一供应商下多个上游的用量会合并显示在各上游卡的周期里。

## 字段映射

- 窗口名归类（上游不随窗口给协议窗长，只能看名字）：`5 hours` / `Session` → `fiveHour`；`1 day` / `Daily` / `Today` → `daily`；`7 days` / `Weekly` → `weekly`；`30 days` / `Monthly` → `monthly`；无法归类的非周期窗（如 `Credits`）→ `plan` 通用池。`group: true` 是用户自己起的名字，不当周期名解析，直接归 `plan`；「1M tokens」「200k credits」这类「数量级 + 计数单位」不是时长，先剔掉再找「数字 + 时间单位」。同类多窗保留已用比例更高者。
- 不造百分比窗口的四种：`unlimited: true`、`text: true`（不是百分比读数）、带 `notReadSince`（窗口已重置、尚未重读：上游给的 `used=0`、`remaining=100` 只是路由占位，当读数会显示「已用 0%」）、带 `balance` 的钱包型窗口（上游明说此时 `used`/`remaining` 不是份额）。全部窗口都属于这四种时：有钱包 `balance` 回落余额卡，带 `error` 抛 `network_error`，否则返回 `kind: "plan"`、标 `noReading: true` 的空卡（保留 `label`，有套餐名则带上 `plan`；不判 `unsupported`、不造 0%；tooltip「其他源」行显示「—」）。
- `used`/`remaining` 为百分比（`used` 缺失时用 `100 - remaining`），钳制到 `[0,100]`，保留一位小数 → `percent`；`resetsAt` 透传为 `resetsAt`。
- `amount` / `limit` 是「以 `unit` 计的计数」，只在 `unit` 是货币时写入 `used` / `total` / `remaining` / `currency`：`unit` 得是 ISO 4217 流通货币码（白名单，大小写不敏感）或 `$`、`¥`、`￥`、`€`、`£` 之一（折成 `USD`、`CNY`、`EUR`、`GBP`）；`remaining = max(0, limit - amount)`；`amount` 为 0 时被上游 omitempty 省略，有 `limit` 就按 0 计。`credits`、`tokens` 这类计数单位、不是货币码的三位字母（如 `pts`、`RMB`）或没给 `unit` 时都不写金额——渲染端会把它按货币拼成「credits 1200.00 / credits 5000.00」。
- `plan` 字符串 → `plan.productName`；`until` 的日期前缀 → `plan.validEnd`。
- 有窗口时输出 `kind: "plan"` 且不把钱包 `balance` 推到顶层（渲染端余额形态优先会挤掉窗口段）；无窗口才回退 `kind: "balance"`，`balance` 用现有 `parseCurrencyAmount` 解析（合法 `$0.00` 保留）。
- 卡带 `error` / `readError` 时，随卡带的窗口或余额是上一次读数的缓存：照常展示并标 `staleReading: true`，视图里折成 `stale`（渲染端按「过期」显示）；`error` 且无可展示数据时抛 `network_error` 退避，不伪装成 `no_plan` 冻结。`readDeferred`（这一次没发请求）不标。

## 主进程模型提示（`inject-main.cjs`）

- `quotaClient.setProviders(providerIds, pinnedSourceIds, modelHints)` 新增可选第三参：`providerId → modelId`，或 `modelId[]`（同供应商被多个 pane 用不同模型选中时为数组：去重、至多 8 个、首个为主）；旧调用不传时保持原行为。
- `syncQuotaProviders` 从各窗口 `windowQuotaSelections.panes` 用 `quotaNoteProviderModel` 收集每个 provider 的**全部在用** `modelId`（首个为主）；旧渲染器未上报时由 `quotaProvidersFromSnapshot` 从 `lastGoodPayload.session/recent` 的 `last.provider_id/model` 兼容收集。
- `resolvePrimary(providerId, modelId)` 把 `modelId` 作为第三参传给各适配器 `detect`；Magpie 适配器把上游前缀写入源上下文，上游变化触发 `rememberSource` 上下文换代并重查；固定来源也使用同一模型提示（取首个模型的上下文）。
- 其他适配器忽略第三参，上下文不随模型变：不另立源、不多查（附属源只在 `detect` 给出的上下文随模型不同时才立）。
- 混部安全：新渲染端配旧主进程（没有 `byProviderModel`）仍走 `byProvider`；旧引导层的两参调用没有模型提示，多卡网关显示「暂不支持」而不猜卡；新引导层配旧额度模块时数组提示被当作无效，同样退到「暂不支持」。明细请求只在命中分源映射时才带 `modelId`：主进程还没分源的窗口里（旧引导层没有模型提示），新渲染端先热更、明细域文件（`domain-quota-detail.cjs`，走域组热部署）后生效也不会多出键，请求与升版前逐字相同。主进程已分源且本 pane 命中映射时请求仍带 `modelId`——分源的前提是冷文件 `inject-main.cjs` 完全重启后生效，重启时明细域一并读新，正常部署碰不到「新渲染端配旧明细域」；只有运行目录只更新了一部分或回滚时才会出现，此时旧域整包回 `bad_request`，该代际内明细面板报不可用，等代际变化或浮层重载后恢复。明细域对坏形状的 `modelId` 与其余键同口径整包拒绝（上报侧的模型 id 校验较宽；含格式符的模型 id 能进映射却被明细域拒绝，概率极低）。

## ⚙ 注册表

- 宿主供应商已被专用适配器认领（官方域适配器、`magpie` 等）时，⚙ 数据源列表不再为它另立 `custom:<pid>` 行。那条行此前是死行：`resolvePrimary` 恒优先专用适配器，开启它也不会进入活动集合，只会在面板里重复出现。没被任何适配器认领的宿主中转照旧列出（v831 行为不变）。
- 有宿主供应商、面板里没打开 magpie 行时，源随当前会话照常查询（其余主显来源同此约定）；面板行显示的 `enabled: false` 只管「没有宿主供应商、仅凭 key 激活」这一条路径。面板里显式关掉（`sources.magpie.enabled === false`）则两条路径都停，视图报 `disabled`。

## 验证边界

- 本机真实 Magpie 网关（v0.1.7370）+ 真实 r4coder / codexapis 卡通过 `createQuotaClient` 全链：`r4coder/deepseek-v4.1-flash` → 月窗约 60.9%（$42.62 / $70.00，重置 2026-12-28）与 `Code Pro +4`；`codexapis/gpt-6-astra` → 余额 `$0.08`。
- `code4ai` 等未配置 Magpie 余额查询的 provider 在网关 `/v1/magpie/quotas` 没有卡，返回 `unsupported`（`magpie quota code4ai --json` 返回 `not configured · no balance endpoint known for it`）。
- 2026-12-25 审查修复后另一本机真实网关复测（3 张卡、21 个模型、6 个上游前缀，真实 `provider_config.json` + 真实网关，经 `createQuotaClient` 全链）：三个上游各立一源、映射正确；`unit` 为 `credits` 的窗口只输出百分比（修复前同一份数据输出 `currency: "credits"`）；窗口名 `Credits` / `MCP · Month` / `5 hours` / `1 day` / `7 days` / `30 days` 归类正确。这次样本里没有带 `notReadSince`、钱包型、`error` / `readError` 的卡，这几种只有夹具覆盖。
- 夹具覆盖：模型前缀切卡、换上游重查、同上游换模型不重查；同供应商多模型分源（上限与去重、附属源 id 各异且与 key 无关、在途请求不被重复上报打断、凭据轮换后跟着换地址与 key、退场即清、旧渲染端单源模式、固定来源）；不认模型的适配器不分源；明细面板按模型 id 取源（渲染端只报模型、主进程按映射定源、坏形状整包拒绝）；多账号 `last:true` 与 `lastServedAt`；路由组与无卡 provider 不串显；无模型上下文多卡不猜；四种非读数窗口与空卡、旧读数标记；窗口名归类（周期词、数量级、用户自定义 group）；货币码白名单与符号、金额为 0；接口根的四种来源；env/secrets/provider_config 优先级；401 冻结；渲染端按（供应商，模型）取源、已分源不回退、tooltip 其他源行的名称与「—」；主进程收集全部在用模型与旧渲染器快照兼容路径；⚙ 注册表不为已认领的宿主供应商立 `custom:<pid>` 行。
- ZCode 桌面 chip 与明细面板的展示需部署后复核：`inject-main.cjs` 是冷文件，要完全重启才生效（`domain-quota-detail.cjs` 走域组热部署，浮层按 mtime 热重载）；离线夹具不替代真账号 UI 验收。
