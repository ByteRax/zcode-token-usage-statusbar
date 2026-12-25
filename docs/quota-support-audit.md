# 额度支持审计矩阵

审计日期：2026-10-22（2026-10-24 增补 ZCode Start Plan 行；2026-11-15 增补 OpenCode Go 控制台 meters 实测；2026-11-17 增补 R4 Coder 行与模型价格补充；2026-11-20 增补 Ollama Cloud 行；2026-11-21 增补 StepFun Step Plan 行，外部贡献；2026-12-24 增补 Magpie 网关适配行）。范围：本仓库 main 开发线及本轮修复，不代表已发布、已安装或全部厂商已真账号验收。

## 结论与证据等级

- **v1.5.2 正式版 ≠ main 开发版**；开发源码、仓库插件副本、安装缓存、稳定运行文件须分别核对，不能以源码存在推断正式版可用。
- 原“自动支持”承诺已收窄：只对已知协议、明确凭据与可证明的账号归属适配；不是任意供应商、任意中转自动查账。
- **BigModel、当前 BX-GPT 的 sub2api `/v1/usage`、ZCode Start Plan（bigmodel 家族）、OpenCode Go 个人 Go 档（console meters + public usage 两链）、R4 Coder 个人套餐/钱包（`/v1/cli/key` + `/v1/cli/meta`）、StepFun Step Plan（官方 usage 端点，外部贡献者真账号）已本机真实账号实测**。其余源码转写适配按夹具验证理解，**不是真实账号验证**；即使未标 `unverified`，也不因此升级证据等级。2026-12-24 增补的 Magpie 网关适配已用本机真实网关（v0.1.7370）+ 真实 r4coder/codexapis 配额卡跑通 createQuotaClient 全链与模型前缀选卡；ZCode 桌面 chip 展示待完全重启复核（本轮同时改了冷引导层 `inject-main.cjs` 透传模型 id）。2026-12-25 审查修复（占位窗不当读数、同一供应商按上游分源、计数单位不按金额）后，在另一台本机真实网关复测同一全链通过。
- **sub2api 已接入自定义中转适配路径**，同源 `/v1/usage` 命中即停止 legacy 探测；尚未发布。
- 未新增任意域管理接口探测；自定义中转仅在配置地址同源内查询已知用量协议，不猜测管理凭据或跨域发送 key。

## 适配器等级（Tier 1 / Tier 2）与单源熔断

2026-11-29 增补。每个适配器对象带 `tier` 字段，取 `verified`（Tier 1）或 `experimental`（Tier 2）。注册表以 `src/quota/` 源码为准，下表是它的证据说明：**改等级先补证据再改表**。

- **判据**：Tier 1 = 该适配器已用**真实账号**跑通全链（真实 HTTP 响应 + 解析 + 源状态与视图），并在本矩阵留有日期；Tier 2 = 仅有夹具验证或源码转写证据，**未用真实账号验收**。等级是证据等级，不是功能开关：Tier 2 适配器照常解析、照常展示，只在 ⚙ 面板带一枚中性「实验性」徽标（不着警示色、不抑制任何操作）。
- **与 `unverified` 的关系**：既有 `unverified` 标记原样保留（适配器注释与既有测试引用它），`tier` 与它并存，是面向调度与展示的唯一等级字段。未标 `unverified` 不等于 Tier 1——夹具验证只是夹具验证。
- **`defaultOn`**：只影响「凭据存在即自动激活」这一条路径。`defaultOn: false` 的适配器仅凭 env 变量或 `quota-secrets.json` 里填了 key **不再自动激活**，需要在 ⚙ 面板显式打开该源。以下三类与 `defaultOn` 无关、行为逐字不变：用户显式启用的源（`sources.<id>.enabled === true`）；本分栏会话模型归属的源（primary 解析命中，照常进集合、照常随模型主显）；显式关闭的源（`enabled === false` 仍禁用）。
- **单源熔断**：调度器为每个源独立计数连续的 `network_error` / `parse_error`，达到 3 次即只暂停**该源**的自动查询 15 分钟；到期放行一次探测，再失败升档为 1 小时、6 小时（封顶）。成功、限流（429）、鉴权失败（401/403）与无订阅都把计数清零并走各自既有规则；⚙ 面板「立即重试」与凭据指纹变化立即清零并发请求。某源同步抛错只记到该源，不影响其余源。重置卡轮询器是独立链，不接熔断器。

| 适配器 id | tier | `defaultOn` | 依据 |
|---|---|---|---|
| `bigmodel` | verified | false（不变） | 本机真实账号实测 |
| `zcode-start` | verified | false（不变） | 本机实测（bigmodel 家族） |
| `opencode` | verified | true（不变） | 2026-11-15 实测 |
| `r4` | verified | true（不变） | 2026-11-17 实测 |
| `magpie` | verified | false | 2026-12-24 本机真实 Magpie 网关 + 真实 r4coder/codexapis 配额卡适配器全链实测；2026-12-25 审查修复（占位窗不当读数、按上游分源、计数单位不按金额）后另一本机真实网关复测通过；ZCode 桌面待完全重启复核 |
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

## 实装、凭据与验证矩阵

“实装”指开发源码具有适配逻辑，不等于账号可访问、自动激活正确或桌面展示已实测。

| 对象 | 实装与缺失 | 自动凭据取得 / 额外权限 | 实测程度与解析、展示边界 |
|---|---|---|---|
| BigModel 个人 Coding 套餐 | monitor 额度 + 订阅元数据 | 可解密宿主 OAuth；**apiKey 模式连接**（provider `bigmodel-api[-N]`）读 `provider_config.json` 同家族 key（编码套餐 key 优先，baseUrl 须在 bigmodel.cn 域）；支持专用 env 覆盖，不需额外索取管理 key | **本机实测**；账号级套餐池；团队套餐仍不支持 |
| Z.ai Coding | 已有 Coding monitor 适配 | 宿主 Z.ai OAuth，或 apiKey 模式（`zai-api[-N]`）provider_config 同家族 key（baseUrl 须在 z.ai 域）；与 BigModel 凭据族区分 | 源码/夹具证据，不是真账号验收 |
| ZCode Start Plan（bigmodel/zai 免费档，如 1024 Dev Day 的 one_time 发放池） | **本轮新增（2026-10-24）**：`zcode.z.ai /api/v1/zcode-plan/billing/balance` 专用适配（`plans[]`/`balances[]` 归一，按 `meter=model_usage` 桶聚合为「套餐」分段——不按 period 过滤，到期语义） | 解密宿主凭据 `zcodejwttoken`（信封 `enc:v1`/`enc:v2` 自适应，按宿主语义重写解码；OAuth access_token 实测 401 不可用）；请求必须带 `X-Device-Mid`（读 credentials.json 同目录 telemetry-state.json / onboarding-record.json，缺失 fail-closed 不发请求）；可选 secrets 覆盖 | bigmodel 家族 Start Plan 已本机真实账号实测（HTTP 200 全链含源状态与视图，2026-10-24）；zai 家族 start-plan 同链未实测；monitor 与 subscription 端点**不含** Start Plan 数据，同账号编码套餐与 Start Plan 两池并存分源展示 |
| 重置卡徽标（bigmodel/zai 编码套餐，v135） | **本轮新增（2026-10-28）**：`zcode.z.ai/api/v1/coding-plan/reset/status` **只读**端点独立轮询（实测定案：ZCode API 基址，与宿主 OAuth token 端点同源；bigmodel.cn / api.z.ai 同路径实测 404 NOT_FOUND）；bigmodel 族另并行查网页控制台列表端点 `bigmodel.cn/api/biz/customer-package-reset/list?targetType=PERSONAL`（宿主 OAuth 裸 authorization，实测 200；补近 7 天过期卡与上次重置时间，status 无过期历史；失败静默降级）（status 2 分钟 TTL + 窗口恢复可见/悬停徽标 30 秒防抖软强刷 pokeReset（仅 ok 态，失败退避与凭据冻结族不唤醒）；bigmodel 个人链列表增强子链与 status 同节奏，同为 2 分钟 TTL 且同一轮落库（徽标张数读 status、tooltip 明细读 list）；独立退避/凭据指纹冻结；绝不调用 `/opportunity` 领取端点），`available_five_hour_resets`/`available_week_resets` 白名单解析、过期卡过滤，随快照顶层 `resets` 注入；UI 挂工具行内额度组左侧 `.zu-ctxrst`；同一账号在两族登录态下查到相同的卡时渲染端只计一次、明细合并为一组 | 解密宿主 OAuth access_token（裸 `X-Bigmodel-Authorization`）+ `zcodejwttoken`（Bearer），缺一 fail-closed 不发请求；`Bigmodel-Target-Type: PERSONAL` 写死，团队套餐不支持；**apiKey-only 用户无重置卡**（reset 端点是宿主登录态契约）；独立开关 `reset_badge_enabled`（缺省开），额度 chip 关闭时仍查询本端点 | 源码转写自宿主 3.16.3 客户端实现（响应形状未真账号实测，unverified）；zai 族端点同链未实测 |
| MiniMax Coding | 已有 remains 适配 | env / 本机 secrets / 已知官方域供应商配置 | 源码转写、夹具验证；剩余比例转已用比例；`weekly_status == 3` 不展示周窗 |
| Kimi Coding / Moonshot PAYG | Coding 额度；401 回落 PAYG 余额 | env / secrets / 已知官方域供应商配置 | 源码转写、夹具验证；remaining 口径与分转元须分别处理，不能假设所有 Coding key 有 PAYG 权限 |
| CommandCode | 已有订阅与用量适配 | 专用 key，env / secrets；非通用推理 key 自动发现保证 | 源码转写、夹具验证；需匹配订阅和统计周期；组织账号带 `orgId` 查询，个人订阅（whoami `org:null`）省略 `orgId` 走用户作用域 |
| Cline Pass | 已有用量窗口适配 | 专用 key，env / secrets | 源码转写、夹具验证；配置型源，凭据可读不等于一定激活 |
| Anthropic Pro / Max | OAuth 用量适配；不是普通 API 计费余额 | **必须显式 opt-in**；env / secrets，或**另读 `~/.claude/.credentials.json` 的 Claude OAuth**，属跨应用读取 | 源码转写、夹具验证；不是自动复用宿主推理 key；仅支持选定主窗口，不冒充子配额完整覆盖 |
| DeepSeek | 官方余额适配（端点 `/user/balance`，字段 `is_available` + `balance_infos[]` 三分余额） | env / secrets / 官方域供应商 key（baseUrl 须为 `api.deepseek.com`，`/v1`、`/anthropic` 路径变体同域命中） | 夹具验证，非真账号；有效零余额处理列入本轮修复：`total_balance="0.00"` 与 `is_available=false` 且 `balance_infos` 为空两种形态均按合法零余额显示，`is_available` 缺失且无条目仍按 parse_error |
| SiliconFlow | 官方用户余额适配 | env / secrets / 官方域供应商 key；国内外域须保持对应 | 夹具验证，非真账号；分域及 `totalBalance` 选择列入本轮修复，不能以赠额等单项冒充总余额 |
| OpenRouter | `/api/v1/credits` 账户余额适配 | **需 management key，不是普通推理 key**；使用 `OPENROUTER_MANAGEMENT_KEY` 或设置中的 Management Key，不自动将推理 key 发往 `/credits` | 夹具验证，非真账号；缺 `total_usage` 不得当 0；本轮修复严格检查响应完整性 |
| 小米 MiMo | 控制台套餐/余额协议适配 | **控制台 Cookie**，需 `userId` + `serviceToken`；env / secrets；**不是自动读取推理 API key** | 源码转写、夹具验证；Cookie 有效性、控制台协议与展示待真账号校准 |
| 火山 | 签名查询，双用量接口探测；baseUrl 为官方域 `ark.cn-beijing.volces.com` 且路径以 `/api/plan` 开头的自定义供应商随模型主显（`/api/v3` 按量版与伪装域不认领） | **AK/SK**，env / secrets，须具备对应查询权限；**不是自动读取推理 API key** | 源码转写、夹具验证；签名和 HTTP 200 错误信封均需校验；尚无真账号保证 |
| SCNet | 本地账本估算 / 外部快照输入 | 不要求在线凭据；需套餐 Credits、周期、模型映射等估算配置 | **不是官方在线额度接口**；抵扣表及本地记录覆盖影响准确性，展示必须标识估算 |
| sub2api | **本轮新增**：同源 `/v1/usage`，识别 key 用量/余额及订阅窗口 | 配置中转地址及其推理 key；不索取后台管理 key | 当前 BX-GPT 真站查询及最终运行文件的 createQuotaClient 全链均返回 status=ok、kind=plan、日/周/月 USD 窗口；remaining 不作为钱包余额 |
| OpenCode Go | **2026-11-15 实测**：主链 `https://opencode.ai/console/api/go/status` 的 `access.meters.{fiveHour,week,month}`（microcent 额度消耗，非账单金额；percent 由客户端按 used/limit 计算，保留两位小数；$12/$30/$60 三窗），兜底 `https://opencode.ai/zen/go/v1/usage` 三窗口（rolling→5 小时/weekly→周/monthly→月，仅整数百分比无金额）；两链同域，控制台失败静默回落。**口径（v447，issue #453）**：meters 是账号共享额度池（官方明示付费模型共用一个额度，各模型月度额度只是单模型整月的标价用量覆盖），渲染端原样展示、不按模型换算 | env `OPENCODE_API_KEY` / secrets `sources.opencode.apiKey` / 自定义供应商 baseUrl host 为 opencode.ai 且路径以 `/zen/go` 开头（两档命中；`/zen/v1` 按量版无用量 API，刻意不命中） | 个人 Go 档真实账号实测（2026-11-15，两链 HTTP 200；5 小时 0.67% 被 public 端点向下取整为 0%，控制台 meters 保留金额与两位小数）；Go Plus/Teams 未测；403=key 有效但无 Go 订阅（no_plan）、401=auth_failed |
| R4 Coder（r4.codes 中转） | **2026-11-17 新增**：自定义供应商 baseUrl host 为 `api.r4.codes`（含 `r4.codes`/`www.r4.codes` 同域）时零配置认领；并行只读 `GET /v1/cli/key`（limit/spent/held）+ `GET /v1/cli/meta`（plan total/remaining/limit_windows/expires、wallet）→ 套餐池 `windows.plan`、按时长映射 5 小时/日/周/月速率窗、`limit_usd>=0`（0 为合法零额度）时 `quotaSummary`、无套餐/限额时钱包回退；`ceiling_usd=null`（不限速）跳过，`limit_usd=null` 不造 Key 总额度；同时把 `/v1/models` 的 `deepseek-v4.1-flash` 三档补入内置价表（`r4/` 前缀 + 同步脚本 OVERRIDES），修正兜底均价高估 | 普通 `coder_` 推理 key（env `R4_API_KEY`/`R4_CODER_API_KEY`/`R4CODES_API_KEY`、secrets `sources.r4.apiKey`、provider_config）；无需 management key；三端点共享 60 req/min 桶，403 `STANDARD_KEY_REQUIRED`=auth_failed | **本机真实账号实测（2026-11-17）**：`/v1/cli/key`、`/v1/cli/meta`、`/v1/models` HTTP 200，`createQuotaClient` 全链 status=ok、kind=plan、Code Lite +1 套餐池/到期正确；`limit_windows` 当前可为空数组（速率窗不活跃）按空窗降级；团队/组织账号、`pricing_effective` 分时价与 `queued` 礼包未覆盖 |
| Magpie 网关（`providerId`/`providerName` = `magpie`） | **2026-12-24 新增**：Magpie ZCode 集成写入 providerId/providerName `magpie`、baseUrl=网关地址（缺省 `http://127.0.0.1:3425`，也可 `MAGPIE_ADDR`）、apiKey=网关 key；只读 `GET <baseUrl>/v1/magpie/quotas`（`Authorization: Bearer`，`x-api-key` 等价），响应 `{data:[{provider,name,kind,plan,windows,balance,until,last,lastServedAt,…}],object:"list"}`。当前模型 id 前缀 `<provider>/<model>` 匹配 `provider` 选卡（主进程把各 pane 在用的模型 id 作为第三参透传给适配器；源上下文只记上游前缀，同上游换模型不重查，换上游才换代重查；同一供应商被多个 pane 用不同上游的模型选中时按上游各立一个源、各 pane 各看各的额度，2026-12-25 审查修复）；同 provider 多账号取 `last:true`（最近经网关应答），无标记取最近 `lastServedAt`；路由组（`auto/…`、`group/…`）或该 provider 无配额卡时返回 unsupported，绝不拿别的 provider 数字顶替；无模型上下文时只在网关全局唯一一张卡的场景展示，多卡返回 unsupported（不按 last:true 猜，防旧引导层/固定来源错配别的套餐）。窗口名只用于归类（`5 hours`/`7 days`/`30 days`/`Daily`/`Session` 等 → fiveHour/daily/weekly/monthly，未知周期名落 plan 通用池；`unlimited`/`text` 跳过；`notReadSince`（窗口已重置、尚未重读，`used=0` 只是路由占位）与带 `balance` 的钱包型窗口同样不当读数，全部窗口都不可读时返回空卡而不判 unsupported），不携带协议窗长 → 周期引擎按本地近似；`used`/`remaining` 是百分比（`used` 缺失时用 `remaining` 补数），`amount`/`limit` 仅在 `unit` 为货币（ISO 4217 流通货币码白名单，`$`、`¥`、`￥`、`€`、`£` 折成 USD、CNY、EUR、GBP）时映射金额明细，`credits` 等计数单位与不是货币码的三位字母只显示百分比；卡带 `error`/`readError` 时随卡带的窗口照常给但标成旧读数（视图 `stale`）；额度消耗明细面板按本 pane 的模型 id 取源，同一供应商分了源时各 pane 的明细跟着各自的源（用量行本身仍按供应商统计）；有窗口时不把钱包 `balance` 推到顶层（避免余额卡挤掉窗口段），无窗口才回退 `balance`（合法 `$0.00` 保留）；`plan` 字符串 → `plan.productName`，`until` 日期 → `validEnd`；空卡列表/无匹配卡 → unsupported（不判 no_plan 冻结），卡内 `error` 且无可展示数据 → network_error 退避 | 网关 key 取 provider_config 的 `access.apiKey`（ZCode magpie 供应商）或 env `MAGPIE_API_KEY` / secrets `sources.magpie.apiKey`（优先 env→secrets→provider_config）；接口根按序取宿主供应商 baseUrl（保留反代路径前缀）、⚙ 面板 magpie 行的 `baseUrl`、`MAGPIE_ADDR`、本机默认 `http://127.0.0.1:3425`（明文本机端口）；有宿主供应商时 env/secrets 覆盖的 key 也发往它的 baseUrl；不发任何第三方域 | **本机真实 Magpie 网关（v0.1.7370）+ 真实 r4coder/codexapis 卡实测（2026-12-24）**：`createQuotaClient` 全链 status=ok；`r4coder/deepseek-v4.1-flash` → 月窗 60.9%（$42.62/$70.00，重置 2026-12-28）与 `Code Pro +4`；`codexapis/gpt-6-astra` → 余额 `$0.08`；模型提示切换即重查、同提示不重查、`auto/…` 与无卡 provider 不串显、多账号取 `last:true`、env/secrets/provider_config 优先级与 401 冻结均由夹具覆盖；**2026-12-25 审查修复后另一本机真实网关复测**（3 张卡、21 个模型、6 个上游前缀：三上游各立一源且映射正确，`unit` 为 `credits` 的窗口不再输出金额，修复前同一份数据输出 `currency: "credits"`）；ZCode 桌面 chip 待完全重启（冷引导层 `inject-main.cjs` 更新）复核 |
| 千问 AI 平台 Token Plan（issue #399） | **2026-11-19 新增**：自定义供应商 baseUrl host 为 `token-plan.maas.qianwenaiapi.com`（或 qianwenaiapi.com 域内 + `sk-sp-` key 前缀）时认领为 `qianwen:<providerId>` 复合源；推理网关是纯推理入口，额度走**平台设备码授权链**（t.qianwenai.com 设备码 → 浏览器授权 → cli.qianwenai.com 换控制台令牌（按 access 指纹缓存 20 分钟）→ cs-data.qianwenai.com 网关查 `per<N><Unit>Percentage` 周/月窗）；⚙ 面板「登录」按钮起流并轮询，登录态存 secrets `sources.qianwen.{token,tokenExpiresAt,account}`，手填 token 与 env `ZCODE_QIANWEN_ACCESS_TOKEN` 为降级通道 | 平台登录态（设备码授权，无 refresh token，过期重登）；`sk-sp-` 推理 key 只作认领信号不作凭据；凭据只发 qianwen 官方三域 | 源码转写自 magpie（MIT）与官方 `@qianwenai/qianwen-cli` 1.11.0 常量表，夹具验证（含双信封 complete 回复/BOM/数字类型宽容解析、错误文案不引 token）；**未真账号实测（unverified）**；阿里云百炼（`token-plan.*.maas.aliyuncs.com` AccessKey 签名链）与团队 seat 绝对 Credits 字段不认领不解析，窗口缺失按 parse_error 不显示 0% |
| Ollama Cloud（issue #410） | **2026-11-20 新增**：自定义供应商 baseUrl host 为 `ollama.com`（`https:` 必须，路径不参与判定，`/v1` 等宿主 baseUrl 变体同域命中；本地 `localhost:11434` 不命中）时零配置认领；只读 `GET https://ollama.com/api/balance`（Bearer）单端点两代套餐形状：新套餐 `included.{balance_usd,allowance_usd,period}` → 月度额度池窗（`period.until` 为可解析日期才带 resetsAt，缺失或非日期落「套餐」窗不冒充月窗）、旧套餐 `included.{session,weekly}.remaining_percent` 剩余制翻转为已用 → 5 小时/周窗（带 `resets_at`）、`purchased.balance_usd` 充值余额仅无窗口时退化为余额卡（有窗口时不进顶层 balance，渲染端余额形态优先会挤掉窗口段；负值视为无充值）；`allowance<=0` 无窗防除零，超支（`balance_usd<0` 或 `balance>allowance`）钳 [0,100]；`included`/`purchased` 全缺按 parse_error fail-closed，included 在但无任何可解析窗口且无充值按 ok 空窗（纯 PAYG 账号合法形态，不判 no_plan） | Ollama API key（env `OLLAMA_API_KEY`、secrets `sources.ollama.apiKey`、provider_config `access.apiKey`）；只发 ollama.com 官方域；限流 10 req/min（issue 报告者转述，未实测），429 按调度器 Retry-After 退避；⚙ 面板 keyUrl `ollama.com/settings/keys` | 源码转写自 magpie（MIT，其仓 issue #1888 同款端点）与官方 docs（docs.ollama.com/cloud/usage、/api/balance），夹具验证（两代形状/钳制/字符串数字/401 auth_failed/凭据三级优先/伪装域与本地端口拒绝）；**未真账号实测（unverified）**；旧套餐 session 窗映射 5 小时窗是近似（响应无时长字段），period 形状仅官方文档例证 |
| StepFun Step Plan（Token Plan 订阅 Credit 池） | **2026-11-21 新增（外部贡献）**：自定义供应商 baseUrl host 为 `api.stepfun.com`（https 必须）时零配置认领；只读 `GET https://api.stepfun.com/step_plan/v1/usage`（Bearer）——官方文档化端点（platform.stepfun.com/docs/zh/step-plan/usage），返回账号级套餐额度快照：`plan.name` / `plan.subscription.expires_at_ms` → 套餐名与订阅到期（validEnd 日历日）、`quota.credit_buckets[]`（total/remaining 为整数字符串、used_percent 为服务端已用%，缺失按 total/remaining 自算）→ 月度 Credit 池窗；`resets_at_ms`（月度发放重置，实测 Max 快照可不带）是真重置语义才进 resetsAt，绝不拿订阅到期冒充；非 subscription 桶兜底展示；无有效桶 → noPlan 冻结；remaining > total 按形状不一致 parse_error | StepFun 开放平台 API key（env `STEPFUN_API_KEY` / secrets `sources.stepfun.apiKey` / provider_config `access.apiKey`）；只发 api.stepfun.com 官方域；⚙ 面板 keyUrl `platform.stepfun.com/account-overview` | **本机真实账号实测（2026-11-20/21，外部贡献者）**：真实 key HTTP 200（Pro 37.1% 与 Max 1.6% 两档快照、套餐名/到期/窗口展示、createQuotaClient 全链 status=ok、桌面 chip「月 98%」剩余口径与 ⚙ 源面板列表均已验）；分时扣减（高峰 2 倍）是服务端结算规则不影响快照读数；加油包桶同构兜底为夹具验证（未实测）；401 auth_failed、空桶 no_plan、伪装域拒绝夹具验证；团队/组织账号未覆盖 |
| CLIProxyAPI | **无专用管理适配** | 管理 API 需要独立 **management key**，不能把推理 key 当管理权限 | 通用 OpenAI legacy 路径不等于支持其管理 API；不新增管理端探测——管理端**连续 5 次认证失败封禁 30 分钟**，识别（无密钥 GET `/v0/management/auth-files` 返回 401 missing management key）后一次补密钥或停手，绝不重试穷举 |
| new-api | **无专用适配** | 用户/管理访问令牌等不能由普通推理 key 默认推定 | 部分部署兼容 legacy 不能构成 new-api 全面支持承诺 |
| OpenHubs Pulse | **无适配，不排入** | 无 API key 通道：走 openhubs.zhidemai.com 聚合接口，浏览器 PKCE+Cookie 会话（客户端内无 Authorization/api_key）；会话 idle/absolute 双过期且无刷新令牌 | 适配需用户提供网页登录态 Cookie（比 key 敏感），与 env→secrets→provider_config 凭据契约不匹配 |
| 其他自定义中转 | 已有同源 OpenAI legacy 查询尝试；非万能识别器 | 仅配置地址及其 key；不猜测额外管理凭据 | 协议或字段不匹配按 unsupported / parse_error，不用 0 伪装成功 |

## 解析、激活与展示问题

| 类别 | 审计事实 / 本轮状态 | 验收要求 |
|---|---|---|
| 本轮解析修复 | DeepSeek 有效 0 值、SiliconFlow 分域与 `totalBalance`、OpenRouter 缺 usage；由主智能体本轮修复，不列为最终遗留未修项 | 以最终 diff 和对应回归结果确认，不将“在修”写成“已发布” |
| 本轮新增接入 | sub2api 由主智能体接入，旧实现不足以表达其余额及订阅响应；OpenCode Go 为源码转写新适配（cc-switch，MIT），`/zen/go` 与 `/zen/go/v1` 两档命中，`/zen/v1` 按量版无用量 API 刻意不命中；2026-11-15 补控制台 meters 主链（精确金额/子 1% 用量）并保留 public usage 兜底；2026-11-17 R4 Coder 新增 `/v1/cli/key` + `/v1/cli/meta` 双端点适配与 `/v1/models` 三档价格补充 | 检查同源 URL、余额/订阅夹具和 chip 展示；OpenCode 检查三窗口/403 no_plan/401 auth_failed/控制台精确 meters 与回落夹具；R4 检查套餐池/5 小时窗/钱包回退/空窗口与 403 冻结夹具；个人 Go 档与 R4 Coder 真实账号已验 |
| env 激活缺口 | `resolveCred()` 能读 env 不代表调度器能激活；`activeSet()` 对多数源未用 env 建立上下文，配置型源还受 enabled 门控 | 本轮已修并测试：env-only 默认源、enabled+env 的 Cline、无 primary 均可取数；Anthropic 继续要求显式开启 |
| 源开关失效 | 默认源使用 `defaultOn || enabled`，显式 false 不能覆盖默认 true；primary 分支也未统一受源开关约束 | 本轮已修：primary 与后台源均尊重显式 false，关闭态不带旧额度；夹具验证无网络请求及勾选态回显 |
| 权限提示 | 自动发现 OpenRouter 推理 key 可能随后认证失败；管理权限要求与“发现凭据”是两件事 | 文案明确 management key，不承诺零配置成功 |
| 字段完整性 | 缺额度、usage、余额或窗口字段不是数值 0；合法零值也不能按缺失丢弃 | **响应字段不完整不补零**；解析失败 fail-closed；旧成功值如保留须标 stale |
| 展示归属 | 工具栏 chip 与浮窗主显跟随当前 pane 的 provider；状态栏格在排序卡「套餐额度」开关开且选了供应商时列当前＋所选，均为账号池/余额，不是单模型独享 | 源激活成功不等于 chip 必然主显；未完成请求的 fallback、切源、关闭后残留需桌面验收 |
| 验证边界 | VM / HTTP 夹具能检验解析与状态机，不能证明真实凭据、厂商权限或客户端挂载 | 除 BigModel、已验证的 BX-GPT/sub2api、ZCode Start Plan（bigmodel 家族）、OpenCode Go 个人 Go 档、R4 Coder（r4.codes 个人套餐/钱包）、StepFun（api.stepfun.com 官方 usage 端点）与 Magpie 网关（本机真实网关 + 真实 r4coder/codexapis 卡，适配器全链；桌面待完全重启复核）外，不得把夹具通过表述成真账号实测；本项目其余适配仍按夹具/源码证据理解；Go Plus/Teams、R4 团队/组织账号未测 |

## 核对入口

- `quota-client.cjs`：适配器、凭据发现、`resolvePrimary()`、`activeSet()`、`tickSource()` 与源列表。
- `overlay.js`：源开关、凭据字段、chip/tooltip 的状态与归属展示。
- `inject-main.cjs`：额度快照、配置写入与刷新桥接；`zusage.py`：SCNet 本地估算输入。
- `tests/quota-client.test.cjs`、`tests/quota-r4.test.cjs`、`tests/quota-ollama.test.cjs`、`tests/quota-stepfun.test.cjs`、`tests/quota-magpie.test.cjs`、`tests/overlay-quota-chip.test.cjs`、`tests/test_token_pricing.py`：隔离夹具；不是实际厂商账号凭据测试。
- OpenRouter 官方文档：[Get remaining credits](https://openrouter.ai/docs/api/api-reference/credits/get-credits)（management key 要求及 `total_credits` / `total_usage` 字段）。

本矩阵描述开发版修复；真账号范围仅限上述接口，部署、重启与正式发布另行记录。

## 尚未承诺全自动的边界

- Z.ai Start Plan、CLIProxyAPI 管理协议、new-api 专用协议未在本轮新增，不能继续列入“已支持零配置”。
- 配置型源（Anthropic/Cline/MiMo/火山/SCNet）的后台查询与“当前自定义 provider 自动映射到此源”是两回事；缺 detect/显式绑定者不能承诺随模型主显，详见矩阵。火山已补 Ark Agent Plan 的 detect 认领（官方域 + `/api/plan` 前缀）；Anthropic（仅显式 opt-in）、Cline/MiMo/SCNet 仍无 detect，保持后台源。
- 供应商 key/baseURL 在 provider 不变时的即时失效/冻结恢复仍需完善；本轮不把一次成功查询外推成所有账号切换都已实机验证。
- Kimi PAYG 仍继承参考项目按金额猜分/元的启发式，低余额有单位误判风险，待明确厂商响应协议后修正；MiniMax weekly status=2 的参考实现存在分歧，不能无真实样本硬改。
- OpenRouter 改用管理密钥是权限正确性修复，不是新增零配置支持；SiliconFlow 410 为明确不可用提示，不是已恢复端点。
- OpenCode Go 个人 Go 档已做真实账号只读查询（2026-11-15）；Go Plus/Teams、`/zen/v1` 按量版仍不在覆盖范围，不能声称支持。
- R4 Coder 只覆盖个人套餐/Key 限额/钱包与 `/v1/models` 当前基础牌价；团队/组织账号、`pricing_effective` 分时价、`queued` 待生效礼包与逐笔 `grants` 未覆盖。

本轮验证：Node 全量回归与基线逐用例一致（无新增失败；opencode-quota 新增控制台 meters/回落/超时/父信号联动用例全绿；quota-r4 新增套餐池/5 小时窗/Key 限额/钱包回退/空上限/403 冻结/伪装域/凭据优先级/多窗钳制/时长阈值 10 例全绿；token_pricing 新增 R4 三档精确命中与成本用例全绿）；OpenCode Go 冻结语义与 BigModel 同款：403 判无订阅后同 key 购买订阅需 ⚙ 立即刷新或换 key 触发指纹变化；R4 Coder 的 403 同样冻结到凭据指纹变化。

## Issue #56：非默认数据目录与 key-only 规则

- 路径优先级：显式调用参数 → 宿主 `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` / `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` → `ZCODE_DATA_BASE_DIR/.zcode/v2` → 历史 desktopHome / OS HOME。凭据与监听目录采用同一解析结果，不再读迁移前 HOME 的陈旧副本。AES 密钥派生仍用 OS HOME，不因数据目录迁移而改变。
- 桌面主进程 env 没有 `ZCODE_*`（宿主只注入 CLI 子进程），注入侧由 `inject-main.cjs` 的 `resolveHostQuotaPaths()` 补齐（issue #205）：读 `<home>/.zcode/v2/setting.json` 的 `dataBaseDir`（setting.json 不跟随迁移，只采纳绝对路径，优先于 `ZCODE_DATA_BASE_DIR` env），builtin 回落打包副本 `resources/config/provider/zcode-builtin.json`；额度与 model-puller 共用，模板创建供应商（personal 配置只有 `templateId`）因此能回填 baseUrl。运行期改 dataBaseDir 需完全重启。
- builtin 与 personal 供应商配置按 providerId 合并，access/api 字段逐层继承，个人显式空 key 不复活内置 key；key-only 规则保留。只有精确内置 `minimax` ID 可使用国内默认域，国际 builtin 域优先，不能按供应商名称或模型名猜域。
- 配置缓存包含两文件路径、mtime 和 size；删除/无法 stat 时撤销缓存。配置变更重新判断全部已登记 provider 的归属、撤销旧凭据及迟到响应，非焦点窗格也不能继续展示旧额度。
- 读配置和监听位置已用 Windows 中文、空格、根目录、迁移 HOME 陈旧副本、同时间戳文件重建夹具验证；不等价于在反馈者 Windows 设备上实测。
- sub2api 同时支持真实 subscription 日/周/月额度、`quota_limited` Key 总额度和 5h/1d/7d 支出窗口，以及具有明确 balance 字段的钱包；Key 额度不标钱包，缺省 remaining 不补零。
