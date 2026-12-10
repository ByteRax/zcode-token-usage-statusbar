# 市场行情中心（Market Center V3.0）· 总纲与冻结接口
> **【2026-12-10 · V4.0 取代说明】本文件是 V3.x 的规格与决策记录，保留作脉络。V4.0 起行情模块的权威规格是 `specs/market-v4-workspace.md`（产品范围、ADR V4-01…V4-10、V4 配置 schema）与 `specs/market-v4-bridge-contract.md`（视图桥契约 A／B）；本文件与它们冲突处一律以这两份为准。** 主要取代关系：文件命名空间改 `market-v4-*`（配置／状态／锁／凭据请求与回执）与 `<dataPath>/market-v4/credentials.json`（下文 D07′ 及 §4.4 的 V3 文件名、键表作废）；网关协议 v=2、只剩 `peer` 角色（market MCP 与 `mcp` 角色随 NO_MCP 删除）；准入登记表 15 条三档（10 个免 key 源 APPROVED 默认开、tickflow／finnhub 需凭据默认关、bls／twelvedata／jin10 BLOCKED，D08／D32 的「四源」框架作废）；内置目录 126 项；`market_snapshot` 规范分节 11 个、动作约 30 个（下文 §4.3 的分节与 16 动作表作废）；自选 `version:4`、上限 200／高频 12／分组 24；交易时钟、日历多源合并与临近动态 TTL、预警状态机、全球扩展源均已实现（「不在本 PR」清单与 `marketStatus` 恒 unknown 的表述作废）。

> **状态：主干已合并、未发版。** 准入登记表里**新浪、腾讯、东财为 APPROVED（维护者决定，没有供应方书面许可），
> 金十为 BLOCKED**（2026-12-05 更新，记录见 `specs/market-data-contract.md` §6.0）。发请求要同时满足「模块已启用 +
> 数据源已启用 + 登记表 APPROVED + 存在有效需求」：默认总开关为关、数据源默认全关，默认状态下不会向任何真实上游发请求。
>
> 本文是跨模块契约的唯一真值。细则分册：架构与生命周期 `specs/market-architecture.md`、数据契约
> `specs/market-data-contract.md`、引擎内部 `specs/market-engine.md`、界面 `specs/market-ui.md`。
> 改任何冻结接口必须同时改本文、对应分册与契约测试，三者不一致以本文为准。
>
> 契约来源优先级（工作包 `zcode-market-center-goal-v3`，2026-12-03 版）：`SECURITY_RELEASE.md` >
> `ARCHITECTURE.md` / `DATA_CONTRACT.md` > `PRODUCT.md` > `DESIGN.md` > 原型 HTML 与截图。
> 仓库 `AGENTS.md` 与 scoped rules 更严时从仓库。原型里的行情、日历、快讯全是示例，不进生产。

## 1. 范围

**Release A（本 PR）**：原生扩展进程内的唯一行情引擎 + 本地网关；原生视图 `market`（总览 / 自选 / 行情 /
日历 / 快讯 / 设置 / 诊断）；`sidePane.launcher` 入口一条；`composer.status` 芯片一条；可选只读 MCP
`market_mcp.py`（7 个工具，默认关）。（2026-12-07 修订：「新建 AI 解读草稿」已整体移除。）
（2026-12-09 修订：`market_mcp.py` 与 `.mcp.json` 的 `market` server 已整体删除。）

**不在本 PR**：交易时钟、预警、全球市场扩展源、可选 Overlay 增强、宠物联动
（以上属 Release B，A 的门禁通过后另开 PR）；自定义协议 / 远控 / WorkBuddy / 移动端 / 独立安装（Release C
与其它宿主，只保留契约，不装模块）。不改宿主 `app.asar`，不改 `inject-main.cjs`、`overlay.js` 与
`src/overlay/*`，不改 `usage_mcp.py` 的现有工具契约。
（2026-12-06 修订，V3.1 批次）：`chart.ohlc` 自 2026-12-05 起引擎数据侧已答（指数日线，契约分册 §3）；
其**视图消费与能力感知投影**并入 V3.1 批次交付（P04，V31-14），MCP 消费仍属 B（2026-12-09 修订：MCP 服务已删除，消费方不复存在）。交易时钟与预警的
V3.1 处置：交易时钟维持 `marketStatus=unknown` 诚实口径（无授权日历源，ADR D27 同源约束），预警属
Release B 保持未实现、入口不展示。

## 2. 决策记录（ADR 索引）

完整论证（备选、证据位置、代价）见 `specs/market-architecture.md`。这里只列结论。

| 编号 | 决策 | 否决的备选与原因 |
|---|---|---|
| D01 | 沿用分支 `feat/market-center-data-layer` 与 Draft PR #671，基线 `fork/main` `d092468e` | 另开 `feat/market-center-v3-*`：工作流规定已有 PR 则更新同一 PR |
| D02 | 引擎放**原生扩展宿主进程**，作为本插件扩展的一个模块 | 主进程热换模块（渲染端无法安全接入，且不是「唯一采集引擎」）；独立常驻子进程（违背 0 新增常驻进程）；MCP 进程内采集（会话级进程，没有常驻的需求方） |
| D03 | 产物 `market-engine.cjs` **只放插件目录**；源码 `src/market/{core,transport,providers,services,gateway,lifecycle}/NN-*.cjs`，固定拼接顺序 core→transport→providers→services→gateway→lifecycle | 放仓库根并登记 `FILES`：`FILES` 同时是独立安装的运行目录清单，会让不承诺行情的独立安装转发行情模块 |
| D04 | owner 竞争用 OS 级「监听原子」当锁：POSIX Unix domain socket（Windows 本阶段不启用引擎，放开时用 named pipe，架构分册 §5.8）；描述符与认证材料分文件放 `<dataPath>/market/` | PID 或过期时间判断可接管（PID 会重用）；租约代替锁；仅在有实证证明 socket/pipe 不可用时才评估 loopback + CSPRNG |
| D05 | 视图经宿主视图工具与资源连引擎：2 个工具 + 1 个资源 + `notify` 变更信号；非 owner 实例经网关只读代理（一次性请求 + 短需求租约，无推送） | 页面直连 socket（认证材料不得进视图）；扩展自管 McpServer |
| D06 | 入口：`sidePane.launcher` 一条 + `composer.status` 一条；**不加 `nav.primary`**；`market-side` 推迟到 B | 让 insights 让出 `nav.primary`（改变现有产品）；第二个视图（宿主没有停靠插槽语义） |
| D07′ | 配置不走宿主 `userConfig`：落运行目录 `market-config.json`（原生 JSON 类型），状态落 `market-status.json`，凭据落扩展数据目录 `market/credential.json`（0600）；状态条设置面板新增「市场行情」分区。完整契约 [specs/market-settings-panel.md](market-settings-panel.md)（2026-12-05 取代 D07） | 原 D07（宿主 `userConfig` + `settings.get/update/clear`）：维护者要求设置放进插件自己的状态条设置面板（「类似资源与性能中心」），而面板在渲染端、与行情扩展不同进程，宿主设置通道无法双向连通，只能落运行目录文件 |
| D08 | 四个候选源全部 BLOCKED（含金十），用户不能覆盖。**2026-12-05 修订**：维护者决定新浪 / 腾讯 / 东财 APPROVED——没有供应方书面许可；金十仍 BLOCKED（数据契约 §6.0） | 把金十标成「有条件通过」：条款正文未归档，真实协议也没用合法账号验证过 |
| D09 | 分时是价格序列（`chart.intraday` = `IntradayPoint`），不是 K 线；`chart.sparkline` 由同一数据源的 `chart.intraday` 降采样得到 | 用现价填开高低收冒充 OHLC；跨数据源拼接 |
| D10 | MCP：`.mcp.json` 第二个 server `market`，`enabled:false`；用户手动启用 + 引擎侧 `market_mcp_enabled` 双门禁。`enabled` 字段的语义只在 4.0+ 宿主上成立；旧宿主若忽略它，后果只是多起一个 `market_mcp.py` 进程（第二道门默认 false，不采集、不联网） | 扩展动态注册（宿主没有这个通道）；并入 `usage_mcp.py`（改现有契约且默认注册）；始终起进程、在工具里报错（模块关时仍有额外进程和模型 schema）。**2026-12-07 修订（ADR D34）：引擎侧 `market_mcp_enabled` 第二道门已删除**，只读工具由 `.mcp.json` 门与行情总开关控制。**2026-12-09 修订：`market` server 与 `market_mcp.py` 已整体删除，本决策随之作废** |
| D11 | `market-engine.cjs`、`extension-market.cjs`、`extension-view-market.js`（`market_mcp.py` 已于 2026-12-09 删除）按 `extension-main.cjs` 先例登记为**插件目录直跑的扩展模块**：不进运行目录清单与冷 / 热清单；扩展宿主下次启动生效 | 进 `FILES` / `COLD_FILES`（会被独立安装转发，或被当成主进程热换对象误报热更） |
| D12 | `extension-view-market.js` 对 UI 一致性棘轮**零新增指纹**：颜色 / 字号 / 字族只走宿主变量或 `var()` 回退位，图表用 canvas，不写内联 SVG，`z-index` < 1000 | 重新生成棘轮基线（每次变更都要独立审查，且会放宽门禁） |
| D13 | A 不自建代理；宿主代理与 CA 设置若能经宿主能力读到就用于传输，读不到则直连并在诊断页写明；SSRF 守卫不放松 | 忽略宿主代理（契约要求尊重） |
| D14 | Mock 只存在于测试：生产代码没有 mock 数据源，也不读环境变量开关；命令行只有离线 `--selftest` 与经网关的 `--health` | 保留 `JIN10_MOCK` 环境变量（mock 可能被当成真实数据） |
| D15 | 扩展进程事件循环卫生：引擎内不出现超过 50ms 的同步块；解析、解码、大 JSON 一律异步分片；定时器结算后自续约，没有按窗格的 `setInterval` | 同步解析（扩展进程被阻塞会被宿主整进程杀掉，连累 insights / context） |
| D16 | 工作包原型数据与截图只作设计参考 | 把原型数据或真实上游响应提交进仓库 |
| D17 | 快讯游标对外只交付不透明句柄字符串（`data.cursor` ≤64 ASCII，注册表 ≤128/30min LRU，ADR 详架构分册 §2；V3.1 P1-03/M12，2026-12-06） | 交付 `{providerId,queryHash,opaque}` 结构对象（外泄服务端绑定语义）；现状游标不出 `data`（投影恒 null、「加载更多」死） |
| D18 | 投影层 `error`+`data` 并存必须保留数据，overview 四区块独立降级不连坐（V3.1 P1-02，2026-12-06） | 维持「有错即丢 data」——last-good 保底与 stale 徽标链路全被卡死 |
| D19 | 手动刷新以完整 spec 透传（`service.refresh({scope,instrumentId?,range?})`，watchlist 刷配置自选、instrumentIds 入 params，V3.1 E03，2026-12-06） | 字符串 scope 丢参——自选手动刷新 owner 上恒 `invalid_data`、quote 范围空转 |
| D20 | BatchPlanner 按源×能力拆批：ids 分组到源、组间并行、组失败仅该组回退、输出按原序逐项信封（V3.1 P1-04，2026-12-06） | 「单源覆盖全部 ids 才批」——混合自选整批不可用，单项失败拖垮整批 |
| D21 | CLOSED 态真实上游超时按瞬败计数（连续 3 次→OPEN）；`recordInconclusive` 只留给半开与「没到上游」的本地结算（V3.1 P1-05，2026-12-06） | timeout→inconclusive——连续超时永不熔断 |
| D22 | 并发队列硬上限 64、waiter 可取消/到点即出队、reserve+计数同临界区、预算按真实 HTTP 计（httpAttempts 含重定向/翻页，providerExecutions 只进诊断）（V3.1 P1-06，2026-12-06） | 无界等待队列、按 execute 计预算漏计翻页与重定向 |
| D23 | 分时缓存键含 points、fresh 查询只接受 live 命中、批量逐项独立 timing/quality（V3.1 P1-07，2026-12-06） | 键漏 points（480 冒充 60）、delayed 缓存当 fresh 交付、批内最新时间代表全体 |
| D24 | 逐候选（源×凭据档）epoch fence：结算前逐一校验；单源禁用即中止该源在途（V3.1 M14，2026-12-06） | 链级坍缩 anon 档——混档链下 jin10 旧结果穿透 fence 写缓存发事件 |
| D25 | 配置锁 `{pid,token,createdAt}`+释放须 token 匹配+残留回收须证明无活动持有者；自选 `revision` 乐观并发、`watch.reorder` 带 `expectedRevision`（V3.1 E05，2026-12-06） | mtime>10s 即删（活锁被抢）、reorder 无版本（双窗口互相覆盖） |
| D26 | 凭据落盘事务 fail-closed：0600 临时文件+rename 原子写、写前 lstat 校验、chmod 失败删文件回错误（session-only 降级）；OS keychain 因宿主无 API 证据不采用（V3.1 M13，2026-12-06） | 就地 writeFileSync+chmod 静默忽略——中断留残缺、chmod 失败留明文 |
| D27 | `market_provider_consents` 逐源同意记录：启用即记录 `{admission,at}`，引擎第三道门要求记录匹配当前登记状态，不符 fail-closed 不联网（V3.1 E06，2026-12-06） | 双层门——准入状态变化后旧 enabled 无感联网（#694 场景） |
| D28 | 订阅供给修正：facade 过滤不可排程能力后接受、排程 batch 带 `instrumentIds`、E 发有界租约（60s/30s 续约）并合并 chip/view 需求（V3.1 P1-08/E01，2026-12-06） | E 层死值 demand + 整体拒绝——视图需求从未成功、排程 batch 全部 unavailable |
| D29 | 能力感知图表投影（`ranges[].supported` 由登记表推导）+ 日K视图消费（快照入参 `ohlc?:boolean`，能力缺失禁用带原因）（V3.1 E04 + V31-14，2026-12-06） | 投影恒 `supported:true`——页面禁用机制成死代码 |
| D30 | 报价单点离群守卫对齐 16 自然日（`quoteMaxAgeMs` 7→16，与序列守卫同源）（V3.1 M10 残留，2026-12-06） | 7 日口径在超长假尾段把最近收盘整行丢弃呈错误态 |
| D31 | 预警/像素伙伴/可选 Overlay 不在 V3.1 批次实施（Release B 授权与实机证据不可得；保持 Release A 形态，入口不展示）（2026-12-06） | 离线实验版 alert engine——无真机通知证据与用户 Release B 授权，新增无生产可用性的模块面 |

## 3. 模块地图与归属

| 路径 | 职责 | 写入角色 |
|---|---|---|
| `src/market/core/` | 常量与限额、统一错误、时间工具、资产目录与登记、清洗与纯函数 | 03 Core |
| `src/market/transport/` | 受控出站传输（白名单、逐跳重验、DNS 守卫、大小上限、deadline / abort、`Retry-After` 采集）、GBK 解码 | 03 Core |
| `src/market/providers/` | 数据源登记（含准入门）、四个适配器及其 manifest | 04 Provider |
| `src/market/services/` | 缓存（L1 在途 / L2 TTL + LRU / last-good）、三态熔断、调度与需求、路由与服务门面、指标 | 03 Core |
| `src/market/gateway/` | 网关线上协议、服务端（socket / pipe）、一次性客户端 | 02 Host/Gateway |
| `src/market/lifecycle/` | owner 选举、描述符与认证材料、引擎装配、停用 1 秒内的同步 fence、命令行自检 | 02 Host/Gateway |
| `plugins/zcode-token-usage-statusbar/market-engine.cjs` | 拼接产物（由 `scripts/build_market.py` 从 `src/market/` 生成） | 主 Agent |
| `plugins/zcode-token-usage-statusbar/extension-main.cjs` | 只加一小段挂钩：激活事务内惰性 `require` 并调用挂载模块，失败吞掉 | 02 + 06 |
| `plugins/zcode-token-usage-statusbar/extension-market.cjs` | 挂载模块：视图 / 插槽 / 命令 / 配置归一 / 凭据 / 芯片文案 / MCP 开关；导出 `createMarketMount(ctx, deps)` | 02 + 06 |
| `plugins/zcode-token-usage-statusbar/extension-view-market.js` | 原生视图页面（内容是自包含 HTML） | 05 UI |
| `plugins/zcode-token-usage-statusbar/market_mcp.py` | 已删除（2026-12-09） | 06 Integration |
| `tests/market-*.test.cjs`、`tests/extension-view-market.test.cjs`（`tests/test_market_mcp.py` 已删除） | 离线回归 | 07 + 08 |
| `specs/market-*.md` | 本组规格 | 01 + 主 Agent |

共享入口、两份 manifest、`.mcp.json`、分发清单与生成产物只由主 Agent 串行整合。

## 4. 冻结接口

### 4.1 服务 API（`services` 层导出，`lifecycle` 装配）

```js
mktCreateService(deps) → service
// deps（全部可注入，测试用 fake clock / 假传输 / 假登记表）：
//   now()          epoch ms
//   transport      (url, opts, call{signal, deadline}) → {statusCode, headers, stream, abort}
//   lookupImpl     DNS 解析注入
//   registry       { instruments, providers, routes }（已按准入门过滤）
//   budgetStore    可选 { load(), save(obj) }：本地日计数持久化
//   jitter         可选 () => number ∈ [0,1)（熔断抖动；测试注入 0）
//   log            { info, warn, error }（只接收已清洗文本）
//   onEvent        (evt) => void（订阅推送出口）
service.enable()                  // 幂等；不做网络
service.disable()                 // 同步：generation++，中止全部在途，清排程与需求；缓存冻结保留
service.subscribe(demand)         // → { subscriberId, generation, unsubscribe() } | null
service.unsubscribe(subscriberId)
service.query(query, opts?)       // → Promise<MarketResult>；opts = { signal, leaseMs }
service.refresh(scope)            // 手动刷新：绕过 L2 TTL，不绕过熔断 / 预算 / 并发
                                  // scope 是完整 spec {scope:"chip"|"watchlist"|"quote", instrumentId?, range?}（D19，2026-12-06）：
                                  // watchlist 刷新配置自选、quote 刷新指定资产（含 range 图表）、instrumentIds 入 params
service.health()                  // → HealthSnapshot
service.applyConfig(cfg)          // 校验后的配置；变更即代际 fence（只影响相关凭据档）
service.setCredential(profileId, value|null)
service.clearCache()              // 同步、幂等：清 L2 与 last-good；不动预算与熔断、不发请求
service.probe(providerId, capability)  // → Promise<MarketResult>；诊断探测（细则见引擎分册 §2.4）
service.dispose()                 // 同步、幂等：disable + 释放全部资源
// demand = { subscriberId, generation, visibility:"visible"|"background"|"hidden",
//            capabilities:[…], ids:[instrumentId…], priority:0|1, expiresAt: epochMs|null }
```

硬规则：`disable()` / `dispose()` 返回时不得留下任何定时器、socket、文件句柄或在途请求；旧 `generation`
的迟到结果既不写缓存也不发事件；凭据撤销只重置对应凭据档的代际，**不重置本地预算**。

跨层符号表（拼接作用域内的函数声明，名称冻结；层与层之间只允许引用这张表里的名字）：

| 层 | 对外符号 |
|---|---|
| core | `MKT_ERRORS` `MKT_PROTOCOL_VERSION` `mktErr(code, message, extra?)` `mktScrubText(text)` `mktScrubErr(err)` `mktIsOwn(table, key)` |
| transport | `mktCreateTransport({ lookupImpl?, proxy? })` → `transport(url, opts, call{signal, deadlineMs})` |
| providers | `MARKET_PROVIDER_ADMISSION`；`mktBuildRegistry({ config, admission })` → `{ instruments, providers, routes }` |
| services | `mktCreateService(deps)` → service |
| gateway / lifecycle | 只引用上表；gateway 只用 core |

### 4.1b 引擎对外 API（`market-engine.cjs` 的导出；挂载模块只用这一层）

```js
module.exports = { VERSION, PROTOCOL_VERSION, PROVIDER_ADMISSION, createMarketLifecycle, connectGateway };
  // PROVIDER_ADMISSION：准入登记的只读快照，供挂载层在模块关闭、不启动引擎时显示数据源准入状态
createMarketLifecycle({ dataPath, now?, log?, budgetStore? }) → L
  // 宿主设置与传输不在这里注入：配置由挂载模块读宿主设置后用 L.applyConfig 下发；
  // 传输由 lifecycle 按跨层符号表在内部装配；登记表归服务所有——lifecycle 只把当前配置与准入表
  // 交给服务（MC-LC-29：此前 lifecycle 自建登记表注入、不交配置，服务不知道哪些源启用，候选链恒为空）。
L.activate(): Promise<void>      // 幂等、不抛；按配置决定参选 owner 还是做 peer
L.deactivate(): void             // 同步、幂等、≤300ms：fence、中止在途、关网关、清定时器
L.dispose(): void                // = deactivate + 释放模块级引用
L.state(): { role, enabled, generation, status, reason? }
  // role: "none"|"owner"|"peer"；status: "disabled"|"idle"|"starting"|"active"|"failed"|"unsupported"
L.applyConfig(cfg): void         // cfg = { enabled, providers:{id:{enabled}}, routes, refreshBaseSeconds }（mcpEnabled 已随第二道门移除，ADR D34）
                                 // routes 或启用状态变更即刻生效：服务按当前配置重建登记表（MC-SVC-46）；服务在就转交
                                 // （含选举中已装配、尚未自证为 owner 的那一拍）
L.query(query, opts?): Promise<MarketResult>
L.refresh({ scope:"chip"|"watchlist"|"quote", instrumentId? }): Promise<MarketResult[]>
L.subscribe(demand): handle|null；L.unsubscribe(subscriberId)
L.health(): HealthSnapshot | { role:"peer", …owner 的快照 } | { role:"none", … }
L.probe(providerId, capability): Promise<MarketResult>   // 诊断页「测试连接」，有界
L.setCredential(profileId, value|null): void             // owner：该凭据档代际 fence；peer：no-op
L.clearCache(): void             // 同步、幂等：清 L2 缓存与 last-good；不清预算、不动熔断、不发请求；peer / none 时 no-op
L.onEvent(cb): () => void        // cb({ type, at, generation, … })；dispose 后不再回调
                                 // generation = 选举代际（与 state().generation、描述符、网关握手同一个数）；
                                 // 已被替换的旧服务实例发出的迟到事件丢弃（引擎分册 §2.9）
connectGateway(endpoint, { auth, role, instanceId, timeoutMs }) → { hello, request, close }
```

### 4.2 网关线上协议（socket / pipe，一次性请求）

- 一个连接只处理一次握手和一次请求，应答后服务端关闭。每行一个 JSON（UTF-8，`\n` 结尾）。
- 握手请求 ≤ 4KB：`{"v":1,"auth":"<token hex>","role":"mcp"|"peer","instanceId":"<调用方标识>"}`
  握手应答：`{"v":1,"ok":true,"generation":n,"instanceId":"<owner>"}` 或
  `{"v":1,"ok":false,"error":"unauthorized"|"bad_version"|"busy"}`，然后关闭。
- 请求 ≤ 16KB：`{"id":"<id>","generation":n,"action":"query"|"health","query":MarketQuery?,"leaseMs":0..120000}`
  应答 ≤ 2MB：`{"id","generation","result":MarketResult|HealthSnapshot}` 或 `{"id","error":{code,message}}`。
- 权限：`mcp` 只能 `query`（限 7 个 MCP 工具用到的能力）与 `health`，不带需求租约；`peer` 另可带
  `leaseMs`。**网关不接受任何配置写、凭据写、订阅推送或通知动作。**
- 限流：并发连接 ≤ 8，每连接空闲 5 秒即关；畸形帧、超大帧、认证失败都是快拒绝并计数。
- 代际不符回 `stale_generation`；owner 身份丢失时监听立即关闭。
- 协议层错误（只在线上出现，不属于 16 个统一错误码）：`unauthorized` `bad_version` `busy` `bad_frame`
  `stale_generation` `no_owner` `timeout`。抛给上层调用方时映射为 `no_owner`（无 owner）或 `unavailable`
  加 `detail`（其余），不新造错误码。

### 4.3 视图桥（宿主视图工具 / 资源）

页面只用两个工具和一个资源，页面到扩展的写路径只有 `market_action`：

| 名称 | 入参（全部有界并校验） | 出参 |
|---|---|---|
| `market_snapshot` | `{ section:"overview"\|"watchlist"\|"quotes"\|"calendar"\|"news"\|"settings"\|"diagnostics", params }` | 对应分节投影 |
| `market_action` | `{ action, …args }`，动作白名单见下 | `{ ok, error?, data? }` |
| 资源 `ui://market/state` | 无 | 与 `market_snapshot("overview")` 同形的投影，≤ 512KB |

动作白名单（16 个，与架构分册 §4.2 一致；`mcp.set_enabled` 已随第二道门删除（ADR D34）、`draft.create` 已于 2026-12-07 随 AI 解读移除）：`watch.add` `watch.remove` `watch.pin` `watch.reorder` `watch.group`
`chip.set` `refresh` `settings.update` `credential.set` `credential.clear` `cache.clear` `settings.reset`
`news.more` `news.search` `calendar.filter` `probe`。

引擎有更新时扩展调 `view.notify("ui://market/state")`，页面单飞重拉。投影只含归一化后的字段：
不含原始上游响应、不含凭据、不含请求头或 URL 查询串。

### 4.4 配置键（运行目录 `market-config.json`，原生 JSON 类型）

D07′ 起，配置不再走宿主 `userConfig`；文件 / 锁 / 状态文件 / 凭据的完整契约见
[specs/market-settings-panel.md](market-settings-panel.md) §2。键与默认值：

| 键 | 类型 / 默认 | 说明 |
|---|---|---|
| `market_enabled` | boolean / `false` | 总开关；关闭时取消全部在途、排程、订阅，保留自选与偏好 |
| `market_nav_enabled` | boolean / `true` | 是否显示 `sidePane.launcher` 入口 |
| `market_chip_enabled` | boolean / `true` | 芯片显示 |
| `market_chip_instrument` | string / `commodity:spot:XAUUSD` | 芯片品种（须在资产目录内） |
| `market_chip_mode` | string / `fixed` | `fixed` `compact` `hidden` |
| `market_watchlist` | object / `{"version":1,"items":[],"highFreq":[],"groups":{}}` | 最多 50 条，高频最多 12 条；只含偏好 |
| `market_providers` | object / 四源 `enabled:false` | 每源启用开关；**没有**准入字段 |
| `market_routes` | object / `{}` | 每个能力的候选顺序；只能排已准入且声明了该能力的源 |
| `market_refresh_base_seconds` | number / `30`（30–120） | 芯片刷新间隔；其余 TTL 按乘数派生 |
| `market_color_mode` | string / `cn` | `cn` 红涨绿跌，`intl` 绿涨红跌；健康色不随它交换 |

金十 Token 不再是配置键：凭据落扩展数据目录 `market/credential.json`（0600，只由行情扩展读写，
见 [specs/market-settings-panel.md](market-settings-panel.md) §2.4）。

未知的旧字段忽略。校验按键进行：某个键的类型或取值非法时，只有该键回到默认值并在诊断里计数，其余键不受
影响；`market_enabled` 本身非法按关闭处理。文件是原生 JSON 类型，无字符串编码层；读取方对
`market_providers` / `market_routes` / `market_watchlist` 容忍旧的 JSON 字符串形态（兼容期）。文件损坏时
改名留证再重建，不被默默覆盖（[specs/market-settings-panel.md](market-settings-panel.md) §2.1）。

### 4.5 清单贡献

- `contributes.views`：`market`（`scope:"app"`）。
- `contributes.commands`：`open-market`（打开市场行情）。模块关闭时入口隐藏，命令仍可用。
- `slots["sidePane.launcher"]`：`market` → `{ view:"market" }`；`slots["composer.status"]`：`market-chip`
  → `{ command:"open-market" }`，动态值 `text` ≤ 40 个 UTF-16 单元、`tooltip` ≤ 200，超出即截断，
  更新同步抛错时吞掉并记诊断。
- `contributes.userConfig`：**不声明**（D07′：配置走运行目录 `market-config.json`，
  [specs/market-settings-panel.md](market-settings-panel.md)；清单契约测试锁定不许加回）。

## 5. 安全与准入不变量

1. 网络默认关闭。只有同时满足「模块已启用 + 数据源已启用 + 登记表 APPROVED + 存在有效需求」才发请求。
   准入状态只来自受审登记表（`specs/market-data-contract.md` §准入 与 `providers/` 里的登记数据），
   配置里没有准入字段，用户不能手写绕过。Mock 只用于测试。
2. `activate()` 只做注册、读本地配置、登记视图；**零外网**，总预算 10 秒。任何失败都吞在市场模块内，
   保持「模块禁用 + 原因」状态，不让 `activate()` 抛错，不影响 insights / context / usage。
3. `deactivate()` 与 `dispose()` 同步完成 fence 与中止，不等待网络。旧 owner 必须失去监听才可能被接管；
   禁止删除仍存活 owner 的 socket。任何时刻最多一个上游采集器。
4. 凭据只存在于扩展进程内存与扩展数据目录 `market/credential.json`（0600，只有行情扩展读写，D07′）。
   不进普通配置（含 `market-config.json` / `market-status.json`）、缓存、日志、截图、渲染端、MCP 响应、
   命令行参数、URL 与 git。设置表单只显示掩码或「已设置」。错误信息不含原始请求头、URL 查询串与响应体。
5. 传输只走 HTTPS 且校验证书；域名 / 协议白名单、逐跳重验的重定向、公网地址守卫、响应体上限、全局预算。
   不向第三方转发凭据，不规避反爬 / 地域 / 额度限制。
6. 网关只允许本用户、带正确认证材料与协议版本的调用方；不监听 `0.0.0.0`，不提供文件路径、命令执行、
  URL 转发；认证材料不给视图。
7. 新闻与快讯是不可信文本：渲染一律 `textContent`，链接只允许白名单域的 `https`，没有链接就禁用跳转。
   不用 `innerHTML` 写入未转义内容，不加载远程脚本或 CDN。（2026-12-07 起 AI 解读草稿已移除；
   宿主草稿接口「会替换输入框未发送内容」的行为记录保留在架构分册 §3.7 / §10 U5。）
8. 第三方数据只在授权允许的范围内本地展示；不持久化行情载荷（A），不进 usage 数据库，没有遥测。

## 6. 预算与限额

| 项 | 值 |
|---|---|
| 候选数据源上限 | 3 |
| 单次查询总 deadline | 10 000 ms（含排队与解析） |
| 单请求超时 | min(5 000 ms, 剩余预算) |
| 并发 | 全局 4，单源 2（含 UI / 手动刷新；2026-12-09 修订：MCP 消费方已移除） |
| 最大响应体 | 2 MB；各源 manifest 更严者从其值 |
| 内存行情载荷 | ≤ 5 MB（L2 + last-good 合计，按序列化字节数记账） |
| L2 条目 | 报价 128 个品种、分时 32 个品种、日 K 32 条（按「品种 × limit」计，2026-12-05 起独立桶）、日历 4 份、快讯 4 页（每页 ≤ 200 条） |
| last-good | 每个 (能力, 资产) 1 份，计入 5 MB 总量；失败时不更新其时间戳 |
| 需求订阅数 | ≤ 64；过期即回收 |
| 自选 / 高频 | 50 / 12 |
| 批量报价 | 每次请求 ≤ 32 个资产 |
| `market_overview` 资产数 | ≤ 12 |
| 本地日预算（发起即计） | 全局 5 000 次 / 日；金十：报价 50、分时 30、搜索 30 / 日；免费源每能力 3 000 / 日；换日锚点为 UTC+8 自然日 0 点（这只是本地让位预算，不代表服务端余额） |
| 网关 | 握手 ≤ 4KB、请求 ≤ 16KB、应答 ≤ 2MB、并发连接 ≤ 8、空闲 5 秒 |
| 视图投影 | ≤ 512KB |
| 芯片 | `text` ≤ 40，`tooltip` ≤ 200 |
| MCP `market_news` | 每页 ≤ 50 条（2026-12-09 修订：MCP 服务已删除；限值现仅约束网关 mcp 协议角色） |

TTL 默认值（数据源准入记录里的条款更严时从其值）：

| 场景 | TTL |
|---|---|
| 芯片 | `market_refresh_base_seconds`（默认 30 秒） |
| 自选其余品种 | 120 秒 |
| 选中资产分时图 | 30 秒 |
| 迷你图 | 随分时图 |
| 经济日历 | 6 小时；有事件临近或刚公布时间隔减半（仍受预算与并发约束） |
| 快讯 | 5 分钟 |
| 快讯搜索 | 10 分钟 |

降频：窗口不可见（需求 `hidden`）暂停采集；后台（`background`）TTL × 4；连续 3 次刷新上游时间戳没有
前进，该资产间隔 × 2，上限 15 分钟，时间戳恢复前进立即还原；没有需求就暂停。睡眠恢复后合并排程，
不补发积压。

## 7. 错误码与质量分轴

统一错误码 16 个：`disabled` `no_owner` `unconfigured` `unsupported` `auth` `quota` `rate_limit` `timeout`
`network` `http` `parse` `invalid_data` `stale` `budget` `cancelled` `unavailable`。传输层的策略拒绝
（白名单外主机、私网地址、重定向被拒）归 `network`，细节只以脱敏的 `detail` 码附带。

| 情形 | `data` | `error` | `quality.status` / `freshness` |
|---|---|---|---|
| 新鲜成功 | 值 | `null` | `ok` 或 `partial` / `live` `delayed` `unknown` |
| L2 缓存命中（TTL 内） | 值（`fetchedAt` 为原始抓取时间） | `null` | 同上 |
| 全部候选失败，有 last-good | last-good（时间戳不更新） | 失败原因 | `partial` / `stale` |
| 全部候选失败，无 last-good | `null` | 失败原因 | `unavailable` / `unknown` |
| 合法空（当天无事件、无快讯） | `[]` | `null` | `ok` / `live` |
| 没有对应范围 | `null` | `unavailable` | `unavailable` / `unknown` |

休市不是故障：A 没有交易时钟，`marketStatus` 诚实地为 `unknown`，不得把休市报成 `stale` 或 `error`。

## 8. 测试编号与门禁映射

测试标题以 `[MC-<域>-<序号>]` 开头。门禁定义见工作包 `qa/acceptance.json`；每个门禁的最终状态以
运行状态文件里的证据为准，不在规格里写结论。

| 域前缀 | 覆盖 | 对应门禁 |
|---|---|---|
| `MC-CORE` | 资产身份、类型校验、清洗、时间 | G07 G10 |
| `MC-XPORT` | 白名单、重定向、DNS 守卫、大小上限、deadline | G10 |
| `MC-PROV` | 各源解析语义、字段缺失、游标绑定、manifest 精确能力 | G07 G08 |
| `MC-SVC` | SingleFlight、缓存与 last-good、熔断三态、并发与 deadline、预算、代际、诊断探测与清缓存 | G06 G08 G09 |
| `MC-PROD` | 真实产物集成（零桩）：导出形状、不启用数据源时的 fail-closed、准入快照与挂载层镜像一致、真套接字网关、命令行退出码、挂载层 + 真实引擎 | G01 G03 G06 G08 G10 G14 G15 G19 |
| `MC-GW` | 握手、权限、帧上限、代际、快拒绝 | G03 G10 |
| `MC-LC` | owner 选举、崩溃恢复、停用 1 秒、资源回收 | G03 G06 |
| `MC-EXT` | 挂载、插槽 40 / 200、配置、凭据、激活零外网 | G01 G04 G11 G14 G15 |
| `MC-VIEW` | 六页状态与操作、不可信文本渲染、零假按钮 | G12 G13 |
| `MC-MCP` | 7 个只读工具、`.mcp.json` 门 + 行情总开关（第二道门已删，ADR D34）、无 owner 不采集（2026-12-09 修订：套件 tests/test_market_mcp.py 已删，本行覆盖随之退役） | G14 |
| `MC-REL` | 分发清单、旧解包器契约、升级与回滚 | G19 G26 |
| `MC-E2E` | 隔离实例真机 | G01 G03 G11 G13 G15 G20 |

## 9. 分发、升级、回滚

- 四个新增的插件目录文件：`market-engine.cjs`（生成）、`extension-market.cjs`、`extension-view-market.js`、`market_mcp.py`（2026-12-09 修订：`market_mcp.py` 已整体删除，现存三个）。
- 登记点（以真实代码为准，改动后跑 `python3 sync_plugin.py --check` 与 `--verify-manifests`）：
  `sync_plugin.py` 的 `PLUGIN_ONLY_FILES` 与 `_BUNDLE_BUILDERS`、`release_unpack.py` 的 `PLUGIN_FILES`、
  两份 `plugin.json` 的 `packageLayout.files`（有序数组）、`overlay_install.py` 的 `NATIVE_VIEW_ENTRIES`、
  `scripts/check_all.py` 的 `SYNTAX_TARGETS`。
- 不登记：`FILES`、`COLD_FILES`、`RESTART_HASH_FILES`、`install.py` 与 `overlay_install.py` 的
  `RUNTIME_FILES`、`restart_notice.py`、`plugin-updater.cjs` 冷清单、`scripts/deploy_hot.py`（D11）。
- 升级：旧配置没有行情键 → 模块关闭。D07′ 起配置走运行目录 `market-config.json`；宿主插件设置里的
  旧行情值不再读取、不迁移（[specs/market-settings-panel.md](market-settings-panel.md) §6）。
  回滚：常规 revert PR，不 reset main；关闭总开关即可隔离。
- 卸载：只清本插件 `dataPath/market/` 下的描述符、认证材料与本地计数，不动其它数据。

## 10. 未验证项与阻塞

| 项 | 状态 | 说明 |
|---|---|---|
| 数据源准入 | **部分放开（维护者决定）** | 新浪 / 腾讯 / 东财已 APPROVED，没有供应方书面许可；金十仍 BLOCKED。记录见 `specs/market-data-contract.md` §6.0 |
| 真实数据验收（G16） | **部分完成** | 2026-12-05 在本机实验引擎上做过真实数据验证（新浪、腾讯两个真实源，跨商品 / 外汇 / 港股 / A 股；记录在 PR #682 正文「真实数据验证」）。按验收表逐条做的等价回退证明、以及真实宿主里的显示，都还没有做 |
| 三平台真机（G20）、24 小时运行（G18）、Windows 多 Goal 性能（G17） | 未做 | 本机只有 macOS ARM64 |
| 宿主实机项 U1–U6 | 部分（2026-12-04，macOS ARM64 隔离实例） | U1 敏感设置写入、U2 socket 实听、U4 双实例竞争、U5 草稿行为已做（U5 查出宿主会替换输入框，已改为先确认再新建）；U3 图标白名单未做；U6 MCP 手动启用（需要真实会话，隔离实例没有模型）未做——2026-12-09 修订：U6 随 market MCP 删除作废；逐项见 `specs/market-architecture.md` §10 |
| 远端 CI（G27） | 未做 | 仓库规则：不主动触发；PR 也不自动触发 CI |

## 11. 第三方与许可

品种代码表、各源字段序与坑点、金十上游语义移植自 `eacape/zcode-jin10-plugins`（MIT，Copyright (c) 2026
yong，参考提交 `c8e2f0bd`）；三态熔断骨架与「缺字段不伪造 0」参照 `ZhuLinsen/daily_stock_analysis`
（MIT，Copyright (c) 2026 ZhuLinsen，参考提交 `603c6efd`）。两者在本仓按零 npm 依赖重写，声明登记在
`THIRD_PARTY_NOTICES.md`。代码许可不等于数据权利：各源的数据授权以其准入记录为准。
