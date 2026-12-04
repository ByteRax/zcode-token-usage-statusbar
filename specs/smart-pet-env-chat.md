# smart-pet-env-chat · Pet 3.0 环境与聊天（角色 F，v1 · 2026-12-03）

规格基线：`interfaces.md` §2/§4/§5/§9/§11/§12（冻结）、工作包 `04-SERVICES.md` §3–§4、`05-CONFIG-SECURITY.md` §3、`01-UI.md` §2、`06-ACCEPTANCE.md` G07/G08、`review/REVIEW.md` R04/R05、`p0/terms-verification.md`。参考 dsh-pet（MIT, pin bea9f734）只借鉴纯逻辑；其明文 HTTP 定位、第三方 uapis 首选、无 429/体积/重定向/归因/预算/并发上限等点一律不移植。

## 1. 文件归属

| 文件 | 职责 |
|---|---|
| `src/pet/12-env-service.cjs` | 主进程环境服务：Open-Meteo 地名/天气 + ipwho.is 出口 IP 粗定位、同意门、缓存、并发与取消 |
| `src/pet/13-chat-service.cjs` | 主进程聊天服务：独立历史、预算、模型请求、净化、取消与超时 |
| `src/puller/03-prompt-enhance-and-exports.cjs` | 新增 `chatComplete(providerId, modelId, messages, opts)`（不改 `completePrompt`） |
| `src/overlay/05-pet-env-core.js` | 纯逻辑：WMO 表、Open-Meteo 视图严格校验、消歧、本地晴雨建议、状态文案 |
| `src/overlay/05-pet-env-ui.js` | 门面 `zuPetEnv`：同意流、查询、天气卡/气泡、署名 |
| `src/overlay/05-pet-chat-core.js` | 纯逻辑：输入校验、装配边界、本地台词（原创 zh/en）、状态模型 |
| `src/overlay/05-pet-chat-ui.js` | 门面 `zuPetChat`：文档级单例聊天浮窗 |

主进程分发挂钩（`src/pet/06-service.cjs` 扩展分发器、动作白名单表、inject-main 依赖注入）由 G/主 Agent 完成，见 `roles/F-integration.md`。

## 2. 环境服务（`petEnvCreate(ctx)` → `{handle(action,req,wc,reply), dispose(), caps(), sync(), chatContextSnapshot()}`）

### 2.1 网络（全部经既有 `petFetchBounded`，HTTPS 强制/host 白名单/防重绑定/手动重定向逐跳重验/≤256KiB/总时限 10s）

| 用途 | 固定 URL（GET） | route |
|---|---|---|
| 地名 | `https://geocoding-api.open-meteo.com/v1/search?name=<enc>&count=5&language=zh&format=json` | hosts `geocoding-api.open-meteo.com`，path `/v1/search` |
| 天气 | `https://api.open-meteo.com/v1/forecast?latitude=&longitude=&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&temperature_unit=celsius&wind_speed_unit=kmh&timezone=auto` | hosts `api.open-meteo.com`，path `/v1/forecast` |
| IP 粗定位 | `https://ipwho.is/?fields=success,city,region,country,country_code,latitude,longitude,timezone.id`（不带任何用户 IP 参数；`success` 必须显式列进 fields，见 §2.3） | hosts `ipwho.is`，path `/` |

用户只提供城市名/国家码；URL、headers、代理、cookie 一律不出渲染端。测试可注入 `ctx.fetchJson`（打桩零联网）或 `ctx.fetchBounded`。经分发器创建的服务（`petBhvExtSubCtx`）只认 `deps.petEnvFetchJson` 这一个测试注入位——生产 deps 不设它，恒走真实 `petFetchBounded`；回路测试 `tests/pet3-loop.test.cjs` 靠它做到零联网（v594）。

### 2.2 同意门（sidecar `weather.*`，`ctx.cfg()` 每次现读）

- `lookupConsent`（天气查询，手动城市与 IP 模式都需要）与 `ipConsent`（出口 IP 粗定位）各自独立、默认 false。`chatContextConsent` 单独门控聊天天气背景。
- 任一同意键从 true 变 false（每次 `handle()` 入口与 `sync()` 检测，G 在 bhv 帧时调 `sync()`）：`epoch` +1、中止全部在途、清空全部内存缓存。缓存只在内存；不持久化原始 IP/精确坐标；日志只记事件名与数字，不含 IP/坐标/城市外正文。
- 默认不启动任何查询；`pet-lib-env-get` 只读缓存与同意状态，零网络。

### 2.3 查询语义（`pet-lib-env-query`：`mode`("ip"|"city")、`city`(≤80 码点，city 模式必填)、`country`(≤2，可选)、`latitude`/`longitude`(可选，成对；仅 city 模式点选候选时带，v594)）

- 同意缺失 → `consent_required`；键非法 → `invalid`；在途 ≥2 → `busy`。
- city 模式：地名缓存（7d/32 条，键=归一化城市+国家）→ 未命中走网络。消歧**严格同名+国家匹配**（归一化去「市/县/区/旗」后缀比较，country 给定时比对 `country_code`）：恰一条命中才采用；零命中且无结果 → `not_found`；其余一律 `ambiguous` + `candidates`（≤5：name/admin1/country/countryCode/latitude/longitude），不盲取第一项。
  - **候选点选（v594）**：渲染端点选某个候选后，用同一 `city`（+`country`）并带该候选的 `latitude`/`longitude` 重查。服务端按「归一化同名 + 坐标逐值相等、恰一条」认地点：先在该 geoKey 的**候选缓存**里找（发 `ambiguous` 时记下当时的候选，7d/32 条，键同地名缓存），命中即采用、不联网；未命中则联网取候选再按坐标找。找到 → 该候选为选定地点并写入地名缓存（之后只带城市名的查询在本进程内直接用它——右键菜单「查询天气」只带城市名；主进程重启后地名缓存丢失，由渲染端的点选记忆补上坐标，见 §5.2）；找不到（坐标对不上任何同名候选，如主进程重启后地名服务返回的候选变了）→ 不替用户改选：照旧 `ambiguous` + 候选，界面重新列出，用户重新点一次即覆盖点选记忆。`latitude`/`longitude` 只给一边、非有限数或越界（[-90,90] / [-180,180]）→ `invalid`；ip 模式带坐标 → `invalid`。撤销同意与 `dispose()` 同时清候选缓存。
- ip 模式：IP 城市缓存（6h，单条，只存城市级）→ 未命中走 ipwho.is；`success===true` 且 city 非空才采信；响应 `source:"ip"`、`approximate:true`（VPN/代理影响由 UI 标注「按网络粗估」）。
  - **`success` 必须列进 `fields`（v594 修复）**：ipwho.is 带 `fields` 时只返回列出的字段——不列 `success`，成功响应里就没有这个字段，上面的采信规则会把每次成功都判成 `unavailable`（此前 URL 正是没列，IP 粗定位从未成功过；测试夹具是手写的、多带了 `success`，一直假绿）。出错时接口无视 `fields` 回 `{success:false, message}`（保留地址 / 非法地址是 HTTP 200，路径不是 IP 是 404），照旧不采信。测试里的 ipwho.is 替身必须按这个语义写：只回列出的字段、出错才回 `success:false`（`tests/pet-env-service.test.cjs` 的 `ipwhoFake`）。
- 天气缓存 1h/32 条（键=纬经度 4 位小数+固定单位）。同 key 单飞共享；全局在途 ≤2。
- 手动刷新最短 60s：同地点 60s 内已有网络拉取且无新鲜缓存 → 有缓存回缓存（`cached:true`），无缓存回 `busy`+`retryAfterSec`。
- 失败分类：瞬态（network/timeout）退避 400ms 重试至多 1 次；权限/限流不重试——429 → `rate_limited`+`retryAfterSec`（`petFetchBounded` 不透出响应头，Retry-After 不可读时用保守默认 60s，见 report 已知差异）；HTTP 4xx/5xx/超限/重定向拒绝 → `unavailable`；DNS/传输 → `network`；总时限 → `timeout`。
- 缺字段=null（不用 0 冒充）；温度 [-90,60]°C、湿度 [0,100]%、风速 [0,500]km/h、WMO 整数 0..99、观测时间须可解析，越界/形状不对按缺失。经纬度只做 [-90,90]/[-180,180] 校验且不回渲染端。

### 2.4 回执（成功带 `protocol:1`）

- `pet-lib-env-get` → `{ok, view|null, fetchedAt, stale, source|null, approximate, consent:{lookup,ip,chatContext}}`。`source` 是缓存里最新那条视图的来源（`city` / `ip`，无视图为 `null`），`approximate` 与之同步；渲染端据此在面板重挂或渲染端热重载后恢复「按 IP 粗估」标注（v594 补：此前回执不带来源，IP 来源的缓存视图重开后被画成城市来源）。
- `pet-lib-env-query` → `{ok, view, fetchedAt, stale, cached, source:"city"|"ip", approximate}`
- view 形状（主进程与渲染端同契约）：`{city, admin1, country, countryCode, temperatureC, apparentC, humidityPercent, windKph, weatherCode, observedAt, timezone, fetchedAt, stale}`，不含经纬度/IP/原始响应。
- `pet-lib-env-cancel` → 中止本窗全部在途，`{ok, cancelled}`。
- `chatContextSnapshot()`：仅 `chatContextConsent===true` 且天气快照非 stale 且 1h 内 → `{approxCity, temperatureC, apparentC, humidityPercent, windKph, weatherCode, observedAt, approximate:true}`；否则 null。不触发刷新。

## 3. 聊天服务（`petChatCreate(ctx)` → `{handle, dispose, caps, cancelByWc, sync(), reserveAuto()}`）

### 3.1 存储（`<root>/chat/`，root=库根 `~/.zcode/zusage-pets/`；复用 05-config 的锁/原子替换惯例）

- 历史 `<root>/chat/<safePetKey>.json`（`safePetKey` = petKey 中 `[a-z0-9._-]` 以外字符替为 `_`）：`{schemaVersion:1, petKey, messages:[{role,text,at,source?,usage?,model?}], rounds, updatedAt}`；同目录 tmp（mode 0600）+ rename 原子写，读回校验。损坏 → 改名 `.corrupt-<时间戳>` 留证后从空开始（记日志，不当默认值覆盖原字节）。
- 上限：每宠 ≤200 轮（1 轮=1 问 1 答）/2MiB；全局 ≤20MiB——写盘前若全局超限，按文件 mtime 从最旧的非当前文件成对裁轮直至放下（容量淘汰语义，规格写明，非用户删除动作）。
- 预算 `<root>/chat-budget.json`：`{schemaVersion:1, date:"YYYY-MM-DD"（本地日期）, used, max}`；同锁内读→跨日清零→`used<max` 才预留（`used++`）→原子写；发起即计入（含超时/取消/失败，重启不丢）。`max` 取 `whisper.dailyMax`（0–100，默认 20）；`dailyMax===0` 时 AI 请求一律 `budget_exhausted`。
- 删除（`pet-lib-chat-delete`，`mode:"all"`）= 删文件并回执 `{ok}`；移除宠物不删历史（等待显式删除）。

### 3.2 动作与限额

- `pet-lib-chat-history`（petKey）→ `{ok, messages, rounds, bytes, budget}`。
- `pet-lib-chat-send`（petKey, text 1–4000 码点无控制字符, model 可选）→ `{ok, reply:{text, at, source:"model"|"local", usage|null, model}, budget:{date, used, max}, history:{rounds}}`。
- `pet-lib-chat-models`（只读，键集 `action/requestId`，v593）→ `{ok:true, protocol:1, models:[{providerId, modelId, providerName}]}`：把 `deps.chatModels()` 白名单原样透出给设置页「聊天模型」下拉（specs/smart-pet-center-ui.md §5）——**列表里的每一项都必然通过 `modelListed`**，下拉里选得到的就是聊天用得了的。只含这三个字段（不含 Key、Base URL、端点）；形状不合法的条目丢弃；`deps.chatModels` 缺失 → `{ok:false, error:"model_unavailable"}`。同步、零联网（白名单自身不联网）。
- 人设 ≤2000 码点（G 侧已验，服务侧再截）；上下文（system+历史+user）总字符 ≤24000，超出从最旧成对丢历史，user 恒保留。
- 模型来源（无隐式 fallback）：`chat.mode` follow=请求显式 `model`（渲染端取自会话快照）且必须是 `deps.chatModels()` 列表内的 provider/model；fixed=sidecar `chat.providerId/modelId`（未配置 → `model_unavailable`）。列表缺失或不命中 → `model_unavailable`。哨兵 `model:{providerId:"local"}` = 用户显式选择本地台词（独立来源，非 fallback）。`deps.chatComplete` 缺失 → `unavailable`（caps `supported:false, reason:"restart-required"`）。
- 请求：超时 60s（AbortController+定时器，结算即清+unref）、失败不自动重试、`maxTokens=cfg.chat.outputLimit`（64–1024，默认 512）；并发全局 ≤2、每 pet/窗口 1（超出 → `busy`）；窗口销毁/`pet-lib-chat-cancel`/`dispose`/配置变更（`sync()`）取消；迟到回执不落历史不回执。
- 净化：回复剔除 Markdown 围栏/链接/图片/HTML 标签/`[动作:x]`/`[图:x]`/裸 URL 后按纯文本保存与返回；仅含硬危险形态（`<script`、`javascript:`、控制字符 [\x00-\x08\x0b\x0c\x0e-\x1f\x7f]）→ `unsafe_reply` 拒绝（不落历史）。净化后为空 → `unavailable`。
- `usage` 仅在 chatComplete 可信返回（数字字段）时透出，否则 null。本地回复来源：服务侧原创 zh/en 小台词池（按用户文本是否含 CJK 选语言，确定性挑选）；渲染端 `05-pet-chat-core.js` 的台词池供本地模式预览与 C 的本地碎碎念。
- `consent_required`：保留给自动 AI 碎碎念的预留口（`reserveAuto()` 在 `whisper.autoAI!==true` 时返回），手动 `chat-send` 不经它（打字即明示授权）。
- 统计隔离：直连 HTTPS，不经宿主 agent，不写宿主库；usage 只透渲染端。

### 3.3 system 装配边界（数据边界声明，无工具）

```
<人设（≤2000 码点，可空）>
你是用户的桌面宠物伙伴，只能进行文字聊天。你没有工具，不能执行操作，不能读取主会话、文件或网络内容；不知道的事实就说不知道。（You are the user's desktop pet companion...)
【当下】外面<city><天气文案>，气温 x°C，体感 x°C，湿度 x%，风速 x km/h（粗估，可能不准）。这只是背景，不必主动提及。
```

天气行仅当 `chatContextSnapshot()` 返回非 null；不含 IP/坐标/路径/代码/凭据/设备身份。

## 4. `chatComplete`（`src/puller/03`，`createModelPuller` 闭包内）

- 签名 `chatComplete(providerId, modelId, messages, opts)`；`messages` 为 `{role:"system"|"user"|"assistant", content:string}[]`（主进程服务已校验；此处仅再验形状）；`opts.maxTokens`（默认 512）→ `max_tokens`；`opts.signal` 贯穿。
- 复用 `completePrompt` 的凭据序（v2 条目 key→GLr→zcode 会话 JWT/团队 PAT）、腿序与 open.bigmodel.cn 同账号端点降级（同一模型换端点，非跨模型 fallback）、`classifyProbeStatus`/`maskSecrets`/`readAnthropicStream`/`readEnhanceBody`/`enhanceUnwrapText`、逐腿 AbortController+30s 超时、`redirect:"error"`、usage 解析。
- 三协议请求体以 `messages` 数组替代固定两元素（openai `messages` / responses `input` / anthropic 去掉顶层 `system`、全量进 `messages`）；无 temperature。返回 `{ok, text, model, serverModel?, usage?}` / `{ok:false, kind, error?, status?}`，与 `completePrompt` 同形状。
- 在 `createModelPuller()` 返回对象上导出（闭包依赖 `fetchImpl`/`readProviderCfg`，无法进 `module.exports`；见 report 接口异议节）。
- `chatModelCandidates()`（宠物聊天的同步「可用模型白名单」，同一闭包内导出）：自定义 api-key 供应商 = `listProviders()` 列出且带 key 的 × 规则里已声明的模型（`personalModelIds/modelOrder`）；套餐源 = 凭据可用（`planListable`）才列出 × 宿主官方 GLM 规范名单，规范大小写与小写两种写法都收（会话快照里的写法不保证与规范一致）。条目 `{providerId, modelId, providerName}`——`providerName`（v593 起）是供应商显示名（自定义供应商的 `providerName`，套餐源为 `PLAN_SOURCES[].name`），取不到为空串，只供设置页下拉的分组标签；`modelListed` 只比对前两个键。白名单不保证端点开放该模型（由 `chatComplete` 的失败回执表达）。

## 5. 渲染端

### 5.1 `05-pet-env-core.js`（纯）

- `ZU_PET_ENV_WMO`：0..99 中 28 个已知码 → `{zh,en,glyph}`（glyph 为纯文本字符，非 SVG/新图标）；未收录 → zh「未知天气」/en "Unknown"。
- `zuPetEnvViewFromOpenMeteo(json, place, fetchedAt)`：严格校验 open-meteo `current` 块，缺字段=null，越界按缺失；返回 §2.4 view 或 null。
- `zuPetEnvNormalizeCity(name)`、`zuPetEnvPickCandidate(results, city, country)`、`zuPetEnvCandidates(results)`（≤5）。
- `zuPetEnvAdvice(view, lang)`：只对当下（雨/雪/风/高温/低温），不预测未来。
- `zuPetEnvStatusText(state, lang)`：ok/loading/not_found/ambiguous/failed/consent/stale。
- `zuPetEnvChatContextFromView(view, nowMs)`：1h 内非 stale → 快照对象。

### 5.2 `05-pet-env-ui.js`（门面 `zuPetEnv`，模块级单例，顶层零副作用）

- `status()` / `query(mode, city, done, pick)` / `cancel(done)` / `cached()` / `showBubble(rec, petKey, view)` / `mountSettings(el)`。`pick`（v594，可选）是点选的候选对象（带 `latitude`/`longitude`），只在 city 模式透传进请求；缺省时请求形状不变。
- 首次查询前 `mountSettings` 渲染：数据使用说明（查询哪些服务、发什么、不发什么）、网络权限单独勾选（`weather.lookupConsent`）、IP 粗定位单独勾选（`weather.ipConsent`）、模式选择（IP 粗定位/手动城市）、手动城市输入（无需 IP）、查询按钮与状态行（**IP 粗定位模式下只隐藏城市输入框，「查询 / 取消」保留**，点查询发 `{mode:"ip"}`、不带城市与坐标、不写 sidecar——v594 修复：此前把整行一起隐藏，选了 IP 粗定位后面板里就没有按钮可点，只剩一句「未查询」）、署名 "Weather data by Open-Meteo.com"（CC BY 4.0）、撤销同意（清缓存+取消在途）。
- **挂载回填（v594 补）**：面板每次挂载（`mountSettings`——含启动时在文档外的那次，以及之后每次设置面板 DOM 重建）都按 sidecar 现值回填模式单选、两个授权勾选和已存城市（`zuPetBhv.cfg()` 每次现读，不发请求；预填输入框不算用户操作、不写 sidecar）；cfg 还没读到时先按手动城市，广播到达后同步。此前挂载写死「手动城市」而 cfg 订阅不重放现值——已是 IP 粗定位的用户重开面板看到的是手动城市、点查询按城市模式发。授权的本地镜像照旧由挂载时那次 `pet-lib-env-get` 的回执与 cfg 广播喂——启动即挂载并拉取授权，回执落地后右键菜单就判得对；回执落地前的极短窗口内、或回执失败（无重试）时仍是「未授权」，要等下次挂载或广播才补上（既有形态），本条不改。
- 同意写入经 `zuPetBhv.setCfg({"weather.lookupConsent":true}, done)`，`typeof zuPetBhv !== "undefined"` 守卫；默认不发起查询；查询经 `zuPetClient.request("pet-lib-env-query", …, done, 30000)`（`request` 方法由主 Agent 公开，缺 → 状态「需完全重启后可用」）。
- **城市落盘（v594）**：面板里点「查询」（手动城市模式）或点选候选时，输入框里的城市写入 sidecar `weather.city`（≤80 码点；与已存值相同不写）。右键菜单「查询天气」按这个键查——此前面板只把城市记在内存里，菜单恒以空城市查询被拒。面板回填时用已存城市预填输入框。
- **空城市（v594）**：city 模式城市为空（去空白后）不发请求，状态行「请先填写城市名。」（`no_city`），回执 `{ok:false,error:"no_city"}`；菜单路径据此给出「去设置里填城市」的指引。
- **结果卡（v594）**：有视图时在状态行下方渲染 `.zu-pet3-env-view`——与天气泡同源的 `zuPetEnvCardLines` 文本（地点 + 天气现象一行、气温 / 体感 / 湿度 / 风速一行、观测时间一行；IP 来源附「按 IP 粗估」），无视图时不占位；撤销同意随视图一起清空；面板重挂（`mountSettings`）时按当前视图重画（重绘签名随挂载复位，v594 补）。此前查完只有一句「已更新。」，天气本身要去气泡里找。
- **候选重查（v594）**：候选按钮点选后带坐标重查（§2.3 候选点选）；回执仍是 `ambiguous` 时重新列出候选（此前清空后不再画，用户面对同一句提示却无处可点）。
- **点选记忆（v594）**：点选候选时把「城市归一名 → "纬度,经度"」记进渲染端 `localStorage`（`zusage3.petEnvPick`，≤16 条、超出丢最早），门面 `pickFor(city)` 读回。面板再查同名城市、右键菜单按 `weather.city` 查询时都先带上这份坐标——主进程重启后不用再选一遍。它只是查询提示，不是配置：授权与城市名仍只在 sidecar（sidecar 键集是严格校验，不为它加键）。「撤销同意并清除缓存」同时清掉它（选错了地点也靠它重来）。
- **面板样式（v594）**：完整面板的行、药丸按钮、候选、结果卡由 06 的 `.zu-settings .zu-pet3-env-*` 规则承担（Token 包装写法同设置面板其它控件）；此前只有回退行有样式，完整面板按浏览器缺省渲染，「查询」「取消」粘成一串小字。
- `showBubble` 组装天气卡文本后经 `zuPetBhv.say(rec, actor, "weather", text, {ttlMs:10000, source:"weather"})` 守卫调用；IP 源附「按网络粗估，可能受 VPN 影响」。所有动态文本 `textContent`。

### 5.3 `05-pet-chat-core.js`（纯）

- `zuPetChatValidateText(text)`：1–4000 码点、无控制字符。
- `zuPetChatPickModel(mode, cfg, sessModel)`：follow→sessModel、fixed→cfg.chat.{providerId,modelId}、`"local"` 哨兵透传；不可用返回 null。
- `zuPetChatLocalReply(text, lang)`：原创台词池（≥6 组 zh/en 对，无营销/催付费）确定性挑选，`source:"local"`。
- `zuPetChatSanitizeReply(text)` / `zuPetChatReplyDanger(text)`：与主进程同规则（文档为单一规则源，两侧各自实现并各自测试）。
- `zuPetChatErrorText(error, lang)`、`zuPetChatRoundsOptions()`（0/2/6/10/20）。

### 5.4 `05-pet-chat-ui.js`（门面 `zuPetChat`，文档级单例）

- `status()` / `open(petKey, anchorRect)` / `close()` / `send(petKey, text, done)` / `cancel()` / `history(petKey, done)` / `remove(petKey, done)` / `isOpen()` / `dispose()`。
- 浮窗：根节点 body 级、`position:fixed`（按 anchorRect 定位、视口钳制）、`z-index:var(--zu-ui-z-modal,…)`、`-webkit-app-region:no-drag`、`.zu-pet3-chat-*` 类名、自有 `<style>` 单例注入；**body 级根的三处登记（`ZU_UI_ROOTS`/no-drag 联合规则/启动自清）由主 Agent 在 `00-ui-a`/`06`/`00-boot` 完成**（见 F-integration.md）。
- **拖动（v595，用户选定「拖标题栏、只在本次运行记住」）**：标题栏是拖动把手（按钮除外），Pointer Events + `setPointerCapture`，监听器只挂在浮窗自己的节点上（拖动本身不挂 document / window 监听）；移动中整窗钳在视口内。位置记在模块状态，关闭再开沿用；渲染端热重载产生的新模块从默认定位开始（anchorRect，放不下换到左侧，视口钳制）。不写 localStorage、不跨重启。
- **调大小（v595）**：右下角把手拖动改宽高，最小 280×220、最大不超视口（与 CSS 的 `max-width` / `max-height` 同口径），改大小后位置重新钳制；大小同样只在本次运行记住；默认仍 340×440。
- **窗口缩放跟随（v595）**：浮窗开着期间挂 `resize` 监听——宿主窗口缩小 / 放大（最大化 → 半屏、拖边框）时把记住的大小与位置按新视口收回（收回即记住，再放大不自动变回）。不跟随的话，贴边的浮窗会整个跑到屏幕外、标题栏也拖不到（隔离实例实测）。监听只在浮窗开着时存在：没开不挂，关窗、dispose 即摘。
- 结构（v595 重排）：
  - 标题栏：「和 <宠物显示名> 聊天」（原生宠物经 `zuMascotDisplayName`，宠物键到物种的映射在 `zuPetChatKindOfPetKey`；第三方宠物与取不到名字时回「伙伴」）+ 模型名（过长省略）+「⋯」+「✕」。
  - 「⋯」菜单：浮窗内绝对定位的小面板（不新建 body 级根），放历史轮数下拉（0/2/6/10/20，写 `chat.historyRounds`）、模型来源下拉、清理历史（确认后 `pet-lib-chat-delete`）。点菜单外的任何位置（含浮窗内）、Esc、关窗都会收起；Esc 先收菜单、菜单没开才关窗。「点外面」的 document `pointerdown` 监听只在菜单开着时存在，收起即摘。
  - 历史滚动区：每条消息 = 元信息行（角色名 · 时间 HH:MM；用户是「我」，助手是宠物显示名；时间取不到就不显示）+ 正文；本地台词保留「本地台词」标注；长消息（>160 字或含换行）默认折叠为 5 行（正文按整行截断、带省略号）并在气泡右下角显示「展开 ▾」，点击气泡切换展开 / 收起（提示随之变「收起 ▴」、回到正文末尾）；只有长消息可折叠，短气泡点击无反应。
  - 输入区：textarea 高度随内容自适应（约 1–6 行），Enter 发送 / Shift+Enter 换行；一个动作按钮：空闲时「发送」（没有可发文本或能力缺失时禁用），回答中变「停止」（点击发 cancel）。
  - 状态行：左边状态文案（过长省略），右边「今日 AI x/y」（模型来源为「本地」时不显示——本地台词不消耗预算）。
  - 错误重试仍是用户主动再点发送；关闭恢复焦点并取消在途。
- 文本一律 `textContent`；长消息默认折叠为 5 行、点击展开完整；不读主会话、无工具/图片/语音/附件；手机远控不新增桌宠 UI（`document.body.classList.contains("zu-mobile")` 等既有形态不挂——以守卫简化为：仅桌面注入链调用时创建）。
- 能力缺失（caps.chat.supported=false 或 `zuPetClient.request` 缺失）：输入禁用+「需完全重启后可用」状态行。
- 无周期定时器；不加 scroll 监听；拖动 / 调大小过程中实时夹紧，浮窗关着时的视口变化在下次 open 时收回。
- 浮窗几何与宠物名映射是 `05-pet-chat-core.js` 的纯函数（`zuPetChatFitPos` / `zuPetChatFitSize` / `zuPetChatKindOfPetKey` / `zuPetChatTimeLabel`），UI 与测试共用。

## 6. 验收场景（对应 G07/G08 的自动化部分）

- 环境：首次/撤销/不授权、IP/手动/同名消歧（含 v594 候选点选：坐标重查、候选缓存命中零联网、缓存丢失后联网再找、越界/单边坐标 invalid、撤销清候选缓存；渲染端↔主进程回路见 `tests/pet3-loop.test.cjs`）、VPN 标注、正常/失败/缺字段/超时/429/重定向/体积超限/非白名单 host/私网目标、缓存过期/切城/单飞/全局 ≤2/最短 60s、cancel/epoch、响应不含 IP/坐标。
- 聊天：手动/本地、预算上限与重启（重新读文件）后仍计数、跨窗并发、模型来源与不可用、输出 cap 透传、多轮/0 轮、超长/注入、timeout/取消/切模（sync 中止）/删除、历史有界、原子写（tmp+rename 形状）、迟到回执丢弃、无隐式 fallback、`unsafe_reply`。
- puller：messages 装配（三协议）、max_tokens、取消、同账号端点降级腿、`completePrompt` 既有用例全部不变。
- 渲染端（vm 夹具）：同意门/默认不查询/状态与失败文案/署名/天气卡字段/浮窗转义与关闭取消/能力缺失守卫。
- 实机（BLOCKED，本次不部署不重启）：真机浮窗观感、真实模型烟测、ipwho.is 面板里的真实点击（v594 修 fields 后：用中性测试 IP 的路径形式实测了 `fields` 语义与成功 / 保留地址 / 非法地址三种返回形状并录进夹具；产品实际用的出口 IP 形式只做过一次结构性核对——只看返回键名与类型，不记录取值）。
