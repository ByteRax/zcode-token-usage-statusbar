# Magpie 网关额度适配器（`magpie`）

Magpie（yetone/magpie）在 ZCode 里写入自定义供应商：`providerId` / `providerName` 为 `magpie`，`baseUrl` 指向 Magpie 网关（默认 `http://127.0.0.1:3425`，可被 `MAGPIE_ADDR` 覆盖），`apiKey` 是网关 key；模型 id 形如 `<上游 provider>/<model>`（`r4coder/deepseek-v4.1-flash`、`codexapis/gpt-6-astra`）。

## 协议与凭据

- 只读 `GET <baseUrl>/v1/magpie/quotas`，`Authorization: Bearer <网关 key>`（网关同时接受 `x-api-key`，本适配器发 Bearer）。
- 响应 `{ data: [Quota], object: "list" }`；每项是一个上游 provider 的订阅账号、套餐 key 或余额 key：
  `provider` / `name` / `kind` / `plan` / `windows[{name, used, remaining, resetsAt, amount, limit, unit, unlimited, text, notReadSince, balance}]` / `balance`（货币字符串）/ `until` / `last` / `lastServedAt` / `pin` / `error`。字段语义以上游源码 `internal/provider/quotas.go`（`Quota` / `QuotaSpan`）为准。
- 凭据：`MAGPIE_API_KEY` → `quota-secrets.json` 的 `sources.magpie.apiKey` → `provider_config.json` 里该供应商的 `access.apiKey`。
- 只请求解析出的网关地址（无 provider 上下文时缺省 `http://127.0.0.1:3425` 或 `MAGPIE_ADDR`），不向第三方域发送 key。
- 凭据只留在内存；`401/403` 按调度器 `auth_failed` 冻结到指纹变化；`429` 按 `Retry-After` 退避；坏响应 `parse_error`。

## 选卡（按当前模型）

- 监听到的模型 id 前缀 `<provider>/` 匹配响应项的 `provider`（大小写不敏感）。
- 同 provider 多账号/多 key：优先 `last: true`，否则取最近 `lastServedAt`，最后取首项。
- 路由组（`auto/…`、`group/…`）或该 provider 没有配额卡：返回 `null` → 调度器标 `unsupported`（「额度 暂不支持」），绝不拿别的 provider 的数字顶替。
- 无模型上下文（例如旧引导层两参 `setProviders`）：只有网关全局仅一张卡时展示；多卡返回 `unsupported`，不按 `last:true` 猜，防错配别的套餐。
- 空卡列表同样返回 `null`（不判 `no_plan` 冻结；后续换模型/补配置可重查）。
- 源上下文只记上游前缀（`ctx.upstream`），不记完整模型 id：同一上游换模型上下文不变、不重查；换上游才换代重查。
- 同一供应商被多个 pane 用不同模型选中（2026-12-25 审查修复）：主进程收集全部在用模型（`modelHints[providerId]` 为数组，首个为主），调度器对每个与主源上下文不同的模型另立附属源（id＝主源 id 加 `@` 与上下文戳哈希，各查各的），`view()` 以 `byProviderModel`（键＝`providerId` + `\x1f` + `modelId`，只在真另立了源时发布）透传映射；渲染端（overlay v887）取源先查这张表，查不到再走 `byProvider`。各 pane 各看各的额度，不再「先上报的 pane 说了算」。

## 字段映射

- 窗口名归类：`5 hours` / `Session` → `fiveHour`；`1 day` / `Daily` → `daily`；`7 days` / `Weekly` → `weekly`；`30 days` / `Monthly` → `monthly`；无法归类的非周期窗（如 `Credits`）→ `plan` 通用池。同类多窗保留已用比例更高者。
- 不造百分比窗口的四种：`unlimited: true`、`text: true`（不是百分比读数）、带 `notReadSince`（窗口已重置、尚未重读：上游给的 `used=0`、`remaining=100` 只是路由占位，当读数会显示「已用 0%」）、带 `balance` 的钱包型窗口（上游明说此时 `used`/`remaining` 不是份额）。全部窗口都不可读时：有钱包 `balance` 回落余额卡，带 `error` 抛 `network_error`，否则返回只有 `label` 与 `kind: "plan"` 的空卡（不判 `unsupported`、不造 0%）。
- `used`/`remaining` 为百分比（`used` 缺失时用 `100 - remaining`），钳制到 `[0,100]`，保留一位小数 → `percent`；`resetsAt` 透传为 `resetsAt`。
- `amount` / `limit` 是「以 `unit` 计的计数」，只在 `unit` 是货币时写入 `used` / `total` / `remaining` / `currency`（三位货币码原样大写，`$`、`¥` 按 `parseCurrencyAmount` 同款折成 `USD`、`CNY`；`remaining = max(0, limit - amount)`）。`credits`、`tokens` 这类计数单位或没给 `unit` 时不写金额——渲染端会把它按货币拼成「credits 1200.00 / credits 5000.00」。
- `plan` 字符串 → `plan.productName`；`until` 的日期前缀 → `plan.validEnd`。
- 有窗口时输出 `kind: "plan"` 且不把钱包 `balance` 推到顶层（渲染端余额形态优先会挤掉窗口段）；无窗口才回退 `kind: "balance"`，`balance` 用现有 `parseCurrencyAmount` 解析（合法 `$0.00` 保留）。
- 选中项带 `error` 且无可展示数据时抛 `network_error` 退避，不伪装成 `no_plan` 冻结。

## 主进程模型提示（`inject-main.cjs`）

- `quotaClient.setProviders(providerIds, pinnedSourceIds, modelHints)` 新增可选第三参：`providerId → modelId`，或 `modelId[]`（同供应商被多个 pane 用不同模型选中时为数组：去重、至多 8 个、首个为主）；旧调用不传时保持原行为。
- `syncQuotaProviders` 从各窗口 `windowQuotaSelections.panes` 收集每个 provider 的**全部在用** `modelId`（首个为主）；旧渲染器未上报时从 `lastGoodPayload.session/recent` 的 `last.provider_id/model` 兼容收集。
- `resolvePrimary(providerId, modelId)` 把 `modelId` 作为第三参传给各适配器 `detect`；Magpie 适配器把上游前缀写入源上下文，上游变化触发 `rememberSource` 上下文换代并重查；固定来源也使用同一模型提示。
- 其他适配器忽略第三参，上下文不随模型变：不另立源、不多查（附属源只在 `detect` 给出的上下文随模型不同时才立）。
- 混部安全：新渲染端配旧主进程（没有 `byProviderModel`）仍走 `byProvider`；旧引导层的两参调用没有模型提示，多卡网关显示「暂不支持」而不猜卡。

## ⚙ 注册表

- 宿主供应商已被专用适配器认领（官方域适配器、`magpie` 等）时，⚙ 数据源列表不再为它另立 `custom:<pid>` 行。那条行此前是死行：`resolvePrimary` 恒优先专用适配器，开启它也不会进入活动集合，只会在面板里重复出现。没被任何适配器认领的宿主中转照旧列出（v831 行为不变）。

## 验证边界

- 本机真实 Magpie 网关（v0.1.7370）+ 真实 r4coder / codexapis 卡通过 `createQuotaClient` 全链：`r4coder/deepseek-v4.1-flash` → 月窗约 60.9%（$42.62 / $70.00，重置 2026-12-28）与 `Code Pro +4`；`codexapis/gpt-6-astra` → 余额 `$0.08`。
- `code4ai` 等未配置 Magpie 余额查询的 provider 在网关 `/v1/magpie/quotas` 没有卡，返回 `unsupported`（`magpie quota code4ai --json` 返回 `not configured · no balance endpoint known for it`）。
- 2026-12-25 审查修复后另一本机真实网关复测（3 张卡、21 个模型、6 个上游前缀，真实 `provider_config.json` + 真实网关，经 `createQuotaClient` 全链）：三个上游各立一源、`byProviderModel` 映射正确；`unit` 为 `credits` 的窗口只输出百分比（修复前同一份数据输出 `currency: "credits"`）；窗口名 `Credits` / `MCP · Month` / `5 hours` / `1 day` / `7 days` / `30 days` 归类正确。这次样本里没有带 `notReadSince` 或钱包型的窗口，这两种只有夹具覆盖。
- 夹具覆盖：模型前缀切卡/换上游重查/同上游换模型不重查、同供应商多模型分源与同上游合并、不认模型的适配器不分源、多账号 `last:true` 与 `lastServedAt`、路由组与无卡 provider 不串显、无模型上下文多卡不猜、窗口名归类/同名取高/零值/文本与不限窗/占位窗/钱包窗跳过、货币单位判定、env/secrets/provider_config 优先级、401 冻结；渲染端按（供应商，模型）取源与回退、主进程收集全部在用模型、⚙ 注册表不为已认领的宿主供应商立 `custom:<pid>` 行。
- ZCode 桌面 chip 展示需完全重启（冷文件 `inject-main.cjs`）后复核；离线夹具不替代真账号 UI 验收。
