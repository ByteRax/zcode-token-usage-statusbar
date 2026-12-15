# 市场行情中心 · 架构与生命周期细则（S1 冻结，Draft）
> **【2026-12-10 · V4.0 取代说明】本文件是 V3.x 的规格与决策记录，保留作脉络。V4.0 起行情模块的权威规格是 `specs/market-v4-workspace.md`（产品范围、ADR V4-01…V4-10、V4 配置 schema）与 `specs/market-v4-bridge-contract.md`（视图桥契约 A／B）；本文件与它们冲突处一律以这两份为准。** 本文件里仍然准确的部分（owner 选举 §5.2–5.7、网关帧与限流 §6、生命周期状态机 §7、事件循环卫生 §8、Windows fail-closed §5.8）继续有效；被取代的部分：§4 视图桥的工具、分节与动作表（以 V4 桥契约为准）、D07′／D32 的文件名与金十凭据档（`market-v4-*`、金十 BLOCKED）、§6.2 权限矩阵的 `mcp` 列与 `v:1`（协议 v=2、只有 `peer`）、§9 MCP 手动启用（已作废）。§3.8 的端点判定已就地补上 V4 的短目录回退。

> **状态：已实现（主干已合并、未发版；2026-12-06 随 V3.1 批次修订，ADR D17–D30；2026-12-07 随「默认源开启＋金十自备 Token」修订，ADR D32/D33/D34；2026-12-09 随「AI 解读草稿移除＋快讯行整行展开」批次（2026-12-07 线归位）修订，ADR D35）。** 上游真值：总纲 `specs/market-center.md`（§2 的 D01–D16 结论、
> §4 冻结接口、§6 预算、§7 错误码以总纲为准）；本文只做论证与实现级细化，冲突时改本文。
> 证据记法：`pub:` 宿主公开源码（zai-org/ZCode @ `a4b44451`）；`asar:` / `cli:` 已安装客户端
> 4.1.2（Electron 44.7.0）的 `app.asar` / `glm/zcode.cjs` 的 `LC_ALL=C grep -a` 命中；`repo:` 本仓。

## 1. 能力矩阵（S0 只读核验结论）

| # | 能力 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 视图 / 插槽 / 清单声明 | 已证实 | `asar:` 插槽目录原文 `"composer.status":{targets:["command"],scope:"session",maxItemsPerPlugin:1},"sidePane.launcher":{targets:["view"],scope:"workspace",maxItemsPerPlugin:5}`、`"nav.primary":{targets:["view","surface"],scope:"app",maxItemsPerPlugin:1}`；`pub:` docs/plugins/extension-host.md §16.2–16.4；`repo:` plugin.json 的 `scope:"app"` 视图与两插槽在 4.1.2 正常激活 |
| 2 | activate 10s 事务 / deactivate 1s | 已证实 | `pub:` extension-host/registry.ts:41（`ACTIVATION_TIMEOUT_MS=10_000`）、:107/:413（失败粘性 `failedReasons`）、index.ts:21（`DEACTIVATE_BUDGET_MS=1_000`）、contract.ts:34（Main 1.5s 强杀）；`asar:` 命中 `did not finish within`、`extension host exiting` |
| 3 | 视图 ↔ 扩展通信（工具 / 资源 / notify） | 已证实 | `pub:` extension-host.md §8、viewHost/viewServer 设计；`repo:` extension-main.cjs:709/773（`views.register` tools+resources）、:669/:675（`view.notify`）、:720（`onDidClose`）；`asar:` CSP `script-src 'self' 'unsafe-inline'` + `contentKind:"extension"`（内联脚本放行、远程脚本被拒） |
| 4 | 敏感配置 `sensitive:true` + `settings.*`（D07′ 起行情不再使用该通道，历史证据保留） | 已证实（写入链待 U1 实机） | `cli:` glm/zcode.cjs 命中 `plugin-secrets.json`（含 win32 分支）；`asar:` `readUserOptions`×13、`settings.update`×17；`pub:` extension-host.md §16.7、§18.1 H1；`pub:` packages/shared/src/zcode-protocol/index.ts:3102–3111（userConfig 选项 strict schema） |
| 5 | `workbench.startDraft` | 已证实；**「不覆盖」与 4.1.2 实机不符** | `asar:` 能力表原文 `"workbench.startDraft":{kind:"call",…,backend:"renderer",grant:"none"}`；`pub:` §18.1 H2（≤4000、新建预填草稿、不发送、不覆盖）；`asar:` `max(4000)` 零命中（常量混淆，以公开文档+schema 为准）；实机（ZCode 4.1.2，2026-12-04）：新任务页里输入框已有的未发送文本被整体替换、无处找回，见 §3.7 与 §10 U5 |
| 6 | 扩展进程 Node 能力 | 部分（U2 实机） | `repo:` extension-main.cjs:5–8（扩展进程已用 node:fs / child_process.execFile / os / path）；`pub:` runtime.ts（护栏仅 process.exit/console，无模块白名单）、§12.1（env 白名单；`asar:` `ZCODE_PROCESS_LABEL`×6）；`pub:` §12.1/H3（Electron 44 = Node 24.21，宿主在加载扩展前 `http.setGlobalProxyFromEnv()`，NODE_EXTRA_CA_CERTS 生效）；`net`/`crypto`/`TextDecoder("gbk")` 无拦截证据，行为未实机 |
| 7 | MCP 注册 / 启停 | 部分 | `pub:` adapters/src/plugins/mcp.ts:57/:204–217（`enabled` 布尔透传）、:248–255（spawn env 注入 `ZCODE_PLUGIN_DATA=dataPath`、`ZCODE_PLUGIN_ROOT=rootPath`）、:424–428（`${ZCODE_PLUGIN_DATA}` 占位解析）；`pub:` core/src/mcp/runtime/session.ts:45–55（`enabled===false` → `disabled`，不起进程、:115–121 不进工具表）；动态注册无通道（能力表无此行） |
| 8 | 多实例 owner 竞争 | 宿主无原语（自建） | `pub:` §3.1（扩展进程每 App 实例一个）+ 全文无跨实例锁/IPC；`asar:` 无相关符号。自建方案见本文 §6（socket/pipe bind 原子性当锁） |
| 9 | 与现有功能隔离 | 已证实 | `pub:` §2/§7.3（共进程但按插件事务隔离；未捕获异常只记日志不退进程）、registry.ts:404–417；反向风险（事件循环阻塞连累全进程）见本文 §8 |

### 1.1 逐项补充

- 插槽动态值：`text` ≤ 40、`tooltip` ≤ 200（`pub:` §6；超限 `slots.update` 同步抛 `invalid-input`）；`visible:false` 隐藏条目（`repo:` extension-main.cjs:572 在用）；`badge` 仅 `nav.primary` 渲染（A 不用）；动态值只在扩展进程内存，重启 / 停用清空（`pub:` §6、registry.ts:445 `clearValues`）。
- 视图作用域 `scope:"app"`：标签跨工作区保留、实例不随焦点会话重建（`pub:` §18.1 H5）。
- settings：`get()` → `{values}`（含敏感值）；`update({values?,clear?})` ≤64 键、键 ≤128 字符、字符串值 ≤16384 字符、同键不可既写又清；`onDidChange` 只在设置页保存 / `settings.update` 成功后触发，**直接改文件不触发**（`pub:` §16.8）。
- 设置页值归一：`packages/ui/src/settings/pluginConfigPatch.ts:35–44`——sensitive 空串=「不修改」、null=清除；number 经 `Number()` + `Number.isFinite` 校验。
- 网关目录 `<dataPath>/market/`：`dataPath` 由宿主在激活前 `mkdir -p`（`pub:` registry.ts:86–98、§18.1 H6）；本插件端点 `<dataPath>/market/gw.sock`（放不下时 `m.s`）的长度预算与超长降级见 §3.8。

### 1.2 公开源码（@ a4b44451）与已安装 4.1.2 的差异

| 项 | 公开源码 | 已安装 4.1.2 | 结论 |
|---|---|---|---|
| 插槽目录 / 能力表 | §16.3、§7.2 | 插槽五项与 `workbench.startDraft`、`env.get` 能力行逐字命中 | 一致 |
| `EXTENSION_API_VERSION` | `extension-host-protocol` 常量 | 字面量未命中（混淆） | 本插件 `engines.zcode:"^1.0.0"` 激活正常即为主版本兼容；P3+ 的 `grants.json` 命中（×1）说明已含授权层 |
| 草稿 4000 上限常量 | `WORKBENCH_DRAFT_TEXT_MAX_LENGTH`（§18.1 H2） | `max(4000)` / 正则均零命中 | schema 存在即能力存在；上限值以公开文档为准，U5 实测 |
| 沙箱 CSP | §8「复用插件沙箱」 | `script-src 'self' 'unsafe-inline'` | 允许内联脚本（HTML-in-.js 前提）；远程 / CDN 脚本被拒 |
| CLI 侧秘密存储 | plugin-compat「Sensitive Option Storage」 | `glm/zcode.cjs` 命中 `plugin-secrets.json`（`cRn=…`，win32 分支常量） | 一致；敏感值在 CLI 私有文件，不在桌面 asar |

## 2. ADR D01–D16（结论编号与总纲 §2 一致，此处补论证）

每条四段：**选择 / 备选 / 证据 / 代价**。

- **D01 沿用分支与 Draft PR #671**。备选：另开 `feat/market-center-v3-*`——工作流规定已有 PR 则更新同一 PR（工作包 workflow/WORKFLOW.md「已有 PR 则更新同一 PR」；repo 规则禁止多 PR 并行同一变更）。证据：分支 `feat/market-center-data-layer` @ `f9a6b9d7`，基线 fork/main `d092468e`。代价：历史含数据层草案提交，审阅需按 §4 处置表区分复用与重做。
- **D02 引擎放原生扩展宿主进程**。备选：①主进程热换模块（`inject-main.cjs` 链）——渲染端接入要过 fail-closed 远端身份链，且不满足工作包「Extension Host 唯一采集引擎」；②独立常驻子进程——违背「0 新增常驻进程」；③MCP 进程内采集——CLI 会话级子进程，无常驻需求方且生命周期不可控。证据：§1 表 #2/#6/#9。代价：与其它扩展共进程，事件循环卫生成为硬约束（§9）；崩溃预算（5 分钟 3 次）共享。
- **D03 产物只放插件目录，源码 `src/market/{core,transport,providers,services,gateway,lifecycle}/NN-*.cjs` 固定序拼接**。备选：放仓库根并登记 `sync_plugin.py` `FILES`——`FILES` 同时是独立安装的运行目录清单（repo AGENTS.md §3），独立安装会转发行情模块，违反「独立安装不承诺行情」。证据：`repo:` sync_plugin.py 的 `FILES` 语义与 `PLUGIN_ONLY_FILES`、`_BUNDLE_BUILDERS`（已核实存在）；extension-main.cjs:2–4 的顶层 `.cjs` 先例。代价：产物在插件目录，需登记两份 `plugin.json` 的 `packageLayout.files`（有序）与 `release_unpack.py` `PLUGIN_FILES`（:29，已核实）。
- **D04 owner 锁 = OS 监听原子（POSIX：UDS；Windows：具名管道 `\\.\pipe\`，见 §5.8）**。备选：PID / 过期时间判断（PID 重用、时钟跳变均不可靠）；租约代替锁（只辅助失联检测）；loopback+CSPRNG（仅 socket/pipe 被实证不可用后才评估）。证据：§1 表 #8；`repo:` extension-main.cjs:53–75 的原子写 / 重试先例。代价：stale socket 与双实例竞态需要专门测试（§6、U4）。
- **D05 视图经宿主视图工具 / 资源连引擎；peer 经网关只读代理**。备选：页面直连 socket——认证材料不得进视图（总纲 §5.6，沙箱页面可被注入不可信文本）；扩展自管 McpServer（写法二）——无增量收益，丢宿主 tools/list 管理。证据：§1 表 #3；`pub:` §8 写法一。代价：快照整份重拉，用「单飞 + 通知合并」控制（§4.4）。
- **D06 入口不加 `nav.primary`**。备选：insights 让位——改变现有产品行为；`market-side` 第二视图——宿主没有停靠插槽语义（§1 表 #1），推迟 B。证据：`asar:` `nav.primary` `maxItemsPerPlugin:1`，`repo:` plugin.json 已被 insights 占用 1/1。代价：入口只剩 launcher + 芯片两条，发现性略降。
- **D07′ 配置与凭据走插件自己的文件（2026-12-05 反转，取代原 D07）：运行目录 `market-config.json`（原生 JSON 类型）+ `market-status.json`（模块 / 引擎 / 数据源状态，扩展写）+ 扩展数据目录 `market/credential.json`（0600，只由行情扩展读写）；完整契约见 `specs/market-settings-panel.md`**。反转原因：维护者 2026-12-05 要求把行情设置从宿主插件设置页搬进插件自己的状态条设置面板（「类似资源与性能中心」）。原 D07 的进程假设不成立：设置面板是渲染端浮层，与扩展宿主进程不同进程——扩展读不到渲染端 localStorage，宿主 `userConfig` 的 `onDidChange` 也只存在于扩展进程内，浮层既订阅不到、也拿不到「扩展在跑、引擎什么状态」的回传；两个进程要共享同一份数据与状态，落运行目录文件是唯一解。代价：自建跨进程互斥锁与损坏自愈（原宿主事务语义不再可用）；凭据从宿主敏感设置改为插件自管 0600 文件，用户可见的保管口径随之改写（「存在插件自己的私密文件里」）。
  - **历史（原 D07，已被上面取代）**：配置与凭据走宿主 `userConfig` + `settings.*`，凭据键 `sensitive:true`。备选：运行目录 `config.json` + `quota-secrets.json`——那是主进程链接缝，扩展进程不应读宿主凭据文件；直接读 secrets 文件——同上且越权。证据：§1 表 #4；jin10 参考的 `api_key` 漏标 `sensitive`（反例）。代价：凭据对共进程内其它扩展理论可读（`pub:` §7.3 已声明该边界），凭据不出扩展进程内存、不进日志 / 投影 / 导出。
- **D08 四源全部 BLOCKED（含金十）**（2026-12-05 修订：维护者决定新浪 / 腾讯 / 东财 APPROVED——没有供应方书面许可；金十仍 BLOCKED，数据契约 §6.0）。备选：金十「有条件通过」——条款正文未归档（LICENSE 之外另有数据权利声明），MCP `tools/list` 真实语义未用合法账号验证。证据：工作包 DATA_CONTRACT §准入（代码 MIT ≠ 数据权利）、REVIEW.md R07；`repo:` 旧草案 §9 亦未过门禁。代价：A 的 G16（≥2 真实源）当时保持阻塞（2026-12-05 三源准入后改为「部分完成」，见总纲 §10），模块默认无任何真实请求。
- **D09 分时 = `IntradayPoint` 价格序列，spark 由同一源分时降采样**。备选：现价填 OHLC（伪造，工作包 R05 否决）；跨源拼接（无等价性证明）。证据：工作包 DATA_CONTRACT「不伪造 OHLC/volume」。代价：A 无真 K 线，图表页标注「分时」。
- **D10 MCP 第二 server `market`，`enabled:false`，双门禁**。备选：动态注册——宿主无此通道（§1 表 #7）；并入 `usage_mcp.py`——改现有契约且默认注册；始终起进程在工具内报错——模块关时仍有进程与模型 schema（违背 G14）。证据：mcp.ts:217、session.ts:51–55（`enabled===false` 即 disabled，不起进程）。代价：见 §9.3（手动启用的运维成本）。**2026-12-07 修订（ADR D34）：引擎侧 `market_mcp_enabled` 第二道门已删除**，只读工具由 `.mcp.json` 门与行情总开关控制。**2026-12-09 修订：`market` server 与 `market_mcp.py` 已整体删除，本决策随之作废。**
- **D11 三件产物按 extension-main.cjs 先例登记为「插件目录直跑的扩展模块」**。备选：进 `FILES`/`COLD_FILES`——独立安装转发（同 D03）或被主进程热换链误报热更；扩展宿主不重读清单、Node 不卸载模块，更新生效路径 = 「重新加载扩展」或重启（`pub:` §12.1 计划重启）。证据：extension-main.cjs 顶层先例；D03 同源。代价：更新不即时生效，需写进发布说明。
- **D12 UI 棘轮零新增指纹**。备选：重生成基线——每次基线变更需独立审查且放宽门禁（repo specs/ui-design-system.md §7）。证据：`repo:` scripts/check_ui_consistency.py 扫描面含扩展两页；现有两视图零新增指纹先例。代价：颜色 / 字号 / 字族只走宿主变量或 `var()` 回退位，图表 canvas、无内联 SVG、`z-index`<1000。
- **D13 不自建代理；用宿主注入的网络环境**。备选：忽略宿主代理——违反总纲 §5.5。证据：`pub:` §12.1/H3——宿主监管器每次启动扩展进程前把设置页代理 / NoProxy / CA 翻译进 env 并 `http.setGlobalProxyFromEnv()`（Electron 44 Node 24.21 提供），自定义 CA 经 `NODE_EXTRA_CA_CERTS` 生效；扩展进程 `fetch`/`http(s)` 默认走该通道。代价：读不到显式代理状态（能力表无），诊断页只能写「跟随宿主网络设置」；SSRF 守卫（公网地址、逐跳重验）不因代理放松。
- **D14 Mock 只存在于测试**。备选：`JIN10_MOCK` 类环境变量——生产进程读到即可能把 mock 当真实数据；扩展进程 env 白名单虽不含它（`pub:` §12.1），防御仍按「生产代码无 mock 路径」。证据：工作包 SECURITY §1、DATA_CONTRACT「Mock 只用于测试」。代价：测试注入走 `deps.transport`/`deps.registry`（总纲 §4.1），无运行时开关。
- **D15 事件循环卫生**。备选：同步解析——扩展进程被阻塞 → 宿主 15s 存活探测超时 → **整进程被杀**，insights / context 一起重启（§1 表 #9）。证据：`pub:` §12.1 存活探测由事件循环回应；`repo:` extension-main.cjs:42 `sleepSync` 上限 ~100ms 是现有上限先例，本模块收紧到 50ms。代价：解析 / 解码必须分片（§9）。
- **D16 工作包原型数据与截图只作设计参考**。备选：把原型数据 / 真实上游响应提交进仓库——工作包明确禁止（DESIGN.md、SECURITY §8）。证据：工作包 README「HTML 仅模拟交互」。代价：QA 截图须真实渲染产物。
- **D17 快讯游标对外只交付不透明句柄字符串（2026-12-06，V3.1 工作包 P1-03/M12）**。备选：交付 `{providerId, queryHash, opaque}` 结构对象——把服务端绑定语义外泄给页面 / 模型消费方，且页面只需要「续页令牌」这一个能力；现状（游标不出 `data`、投影恒 null、「加载更多」永久禁用）是两头都没交付。决定：`data={items,hasMore,cursor,reset?}`，`cursor` 为服务层铸造 ≤64 字符不透明句柄，绑定注册表 ≤128 条 / TTL 30 分钟 / LRU，`clearCache()` 同步清，失效句柄回新首屏 + `reset:true` 不报错（数据契约 §3 NewsPage）。代价：注册表常驻 ≤128 条句柄（可忽略内存）。
- **D18 投影层 error+data 并存必须保留数据（2026-12-06，V3.1 工作包 P1-02）**。备选：维持「`error` 非空即丢弃 `data`」——引擎按总纲 §7 在全部候选失败时返回 last-good（`data` 非空 + `error` + `stale`），投影丢弃后页面既看不到保底值也看不到 stale 徽标，报价失败还把 overview 整节连坐清空。决定：各分节保留 `data` 并同时携带 `error` 与 `quality`；overview 四区块独立降级不连坐（架构分册 §4.1）。代价：页面要在「数据+错误」双态下渲染（`specs/market-ui.md` §2 状态表已有 stale/错误码条目，无新增形状）。
- **D19 手动刷新以完整 spec 透传（2026-12-06，V3.1 工作包 E03）**。备选：维持字符串 scope——引擎 `L.refresh({scope, instrumentId})` 到服务层只剩 `service.refresh("watchlist")`，`instrumentIds` 落在查询顶层被参数白名单拒绝，自选手动刷新在 owner 上恒 `invalid_data`、quote 范围 0 任务空转、peer 与 owner 行为分叉。决定：`service.refresh(spec)` 接受 `{scope, instrumentId?, range?}`，`watchlist` 刷新配置自选（非硬编码默认表），`instrumentIds` 一律入 `params`，owner / peer 同语义（架构分册 §4.2 refresh 行）。代价：服务层 refresh 需要知道当前配置自选——由 lifecycle 转发时携带，服务层不直接读配置文件。
- **D20 BatchPlanner 按源×能力拆批（2026-12-06，V3.1 工作包 P1-04）**。备选：维持「要求单源覆盖全部 ids 才进候选链」——混合自选（XAU+USDCNH+SPX）在无金十凭据时整批 `no-approved-provider`，单项失败拖垮整批；现状规格甚至把旧行为写成了契约。决定：规划器按「声明 batch ∧ 覆盖该资产」把 ids 分组到源，每组一次请求、组间并行、组失败只让该组回退（候选 3 按组计），输出按输入原序逐项信封（引擎分册 §2.6，契约分册 §1 quote.batch 行同步修订）。代价：路由器新增规划函数；旧「32 品种单请求」用例（MC-SVC-19）改写为同源分组不增加请求数。
- **D21 CLOSED 态真实上游超时按瞬败计数（2026-12-06，V3.1 工作包 P1-05）**。备选：维持 timeout→`recordInconclusive`——连续 3 次上游超时永不 OPEN，与引擎分册 §2.4「瞬时失败」清单自相矛盾。决定：`recordInconclusive` 只保留给半开/PROBING 的超时取消与「没到上游」的本地结算（排队取消、deadline-exhausted）；到上游的真实 timeout 在 CLOSED 态走 `recordFailure`。代价：无（实现向既有规格对齐）。
- **D22 并发队列上限、waiter 可取消到期、预算按真实 HTTP 计（2026-12-06，V3.1 工作包 P1-06）**。备选：维持无界等待队列 + 按 execute 计预算——排队中的取消要等闸位腾出才结算、无队列上限、翻页/重定向漏计让限额被低估。决定：队列硬上限 64（满即拒 `queue-full`）；waiter 携带 `deadlineAt`+`AbortSignal`，取消/到点即时出队结算；reserve 与计数同同步临界区；预算按 transport 逐 HTTP 计数（`httpAttempts` 含重定向/翻页），`providerExecutions` 单独只进诊断（引擎分册 §2.5/§2.8 修订）。代价：budget 计数从 execute 迁到 transport 回调点，jin10 翻页消耗预算变多（上限不变，属更诚实口径）。
- **D23 缓存键含 points、fresh 命中判定、批量逐项时效（2026-12-06，V3.1 工作包 P1-07）**。备选：维持分时键 `instrumentId|range` 与「命中不看 qualityRequirement」——480 点缓存会被 60 点请求命中并冒充、TTL 内 delayed 缓存被 fresh 查询当作新鲜交付、批量质量用批内最新时间代表全体。决定：键补 `points`（日K `limit` 已有）；fresh 查询只接受 live 命中否则视同未命中；批量逐项独立 timing/quality，批次信封只汇总最差状态（引擎分册 §2.1/§2.2/§2.6 修订）。代价：分时桶键维度 +1（条目上限按品种×limit 口径不变）。
- **D24 逐候选 epoch fence 与单源禁用中止（2026-12-06，V3.1 工作包 M14）**。备选：维持「链级坍缩凭据档」的 fence 快照——生产混档候选链（sina→tencent→jin10）坍缩为 `anon` 后，`setCredential("jin10")` 的 fence 查不到该键，jin10 在途旧结果照写缓存发事件；熔断记分也无代际校验。决定：每候选发起前记录实际源+实际档 epoch，结算前逐一校验；`applyConfig` 禁用单源即中止该源在途/排队（引擎分册 §2.6 修订）。代价：候选快照结构多两个 token，换取混档链的正确性。
- **D25 配置锁租约与自选乐观并发控制（2026-12-06，V3.1 工作包 E05）**。备选：维持「mtime>10s 即删」+ reorder 无版本——慢事务锁会被活持有着抢、两个窗口并发排序互相覆盖。决定：锁内容 `{pid, token, createdAt}`、释放须 token 匹配、残留回收须「mtime>10s 且（pid 已死或年龄>60s）+ inode 双 stat」；`market_watchlist.revision` 递增计数，`watch.reorder` 带 `expectedRevision`，冲突返回当前快照不落盘（设置面板分册 §2.2 修订）。代价：锁文件多两个字段、自选 schema 加一个键（缺省 0 前向兼容）。
- **D26 凭据落盘事务 fail-closed 加固（2026-12-06，V3.1 工作包 M13）**。备选：维持就地 `writeFileSync`+chmod 静默忽略——中断留残缺 JSON、chmod 失败留明文（fail-open）、symlink/弱权限穿透。决定：同目录 0600 临时文件+rename 原子写；写前 lstat 校验（普通文件/本用户/非链接/0600），写后回读校验；chmod 失败删文件回错误（session-only 降级，不写明文）；读路径同校验按未设置处理。OS keychain 因宿主无扩展可用 API 证据而不采用（设置面板分册 §2.4 修订）。代价：凭据写入在异常权限环境下会明确失败（fail-closed 是验收要求的行为）。
- **D27 逐源同意记录 consent 门（2026-12-06，V3.1 工作包 E06；2026-12-07 修订）**。备选：维持双层门（登记 APPROVED + 用户 enabled）——源准入状态变化后旧 `enabled:true` 无感联网（#694 场景）。决定：`market_provider_consents` 逐源记录 `{admission, at}`，启用源时同事务写入；引擎登记加第三道门——**有记录时** admission 必须等于当前登记状态（不符 fail-closed 不联网，设置页标「需重新确认」）；**记录缺失的 APPROVED 源放行**（2026-12-07 修订：已准入源改为默认开启，默认启用不经显式开关、没有记录，不能再当未同意挡掉；显式开关照旧写记录），BLOCKED 源缺记录照挡；BLOCKED 第一道门不变（设置面板分册 §2.1/§3 修订）。代价：未发版无存量用户，升级后开发环境已开启的源需重新开启一次。
- **D28 订阅需求供给修正（2026-12-06，V3.1 工作包 P1-08/E01）**。备选：维持 E 层恒 `visible`/`expiresAt:null`/七能力 demand + facade 整体拒绝不可排程能力 + 排程单 id 展开——视图需求对真引擎从未成功、排程的 quote.batch 全部 unavailable 并被误判停滞降频。决定：facade 过滤不可排程能力后接受；`collectDue` 给 `quote.batch` 传 `params.instrumentIds` 数组；E 发有界租约（60s/30s 续约）并在 `onDidClose` 停止；chip 与 view 需求挂载层合并；宿主无可见性事件如实记为能力缺口（引擎分册 §2.5 修订）。代价：视图关闭前的最后 30s 内需求仍有效（租约语义，可接受）。
- **D29 能力感知图表投影与日K视图消费（2026-12-06，V3.1 工作包 E04/M11 + V31-14）**。备选：维持投影 `ranges` 恒 `supported:true`——页面禁用机制是死代码，provider 不支持的周期照点照崩。决定：`quotes` 投影的 `ranges[].supported`（与 `reason`）由引擎登记表按「provider 声明 ∧ 覆盖该资产」推导；快照入参新增 `ohlc?:boolean`，带参时投影附 `ohlc` 块（契约分册 §3 OHLCBar 数据侧已答的形状）或 `ohlc:null + ohlcReason`；行情页「日K」切换按能力矩阵禁用并给原因（UI 分册 §3/§8 修订）。代价：投影需要读登记表能力（挂载层已有 ADMISSION 镜像链路）；OHLC 查询按需不排程（缓存 10 分钟，总纲 §6）。
- **D30 报价单点离群守卫对齐 16 自然日（2026-12-06，V3.1 工作包 M10 残留）**。备选：维持报价 `quoteMaxAgeMs=7` 自然日——超长假尾段最近收盘被整行丢弃呈错误态，与序列守卫 16 日口径分叉。决定：单点报价守卫放宽到 16 自然日，与 `provCheckIntradaySeries`/`provCheckOhlcSeries` 同源（契约分册「时间、单位」节修订）；超 16 日仍 `stale-time`。代价：无（仅放宽误杀）。
- **D31 预警/像素伙伴/可选 Overlay 不在 V3.1 批次实施（2026-12-06，Release B 范围）**。备选：离线实现 alert engine 实验版——工作包允许「无实际授权源或实机通知证据保持预警禁用/实验离线」，但本批次无人值守环境拿不到：真实授权行情源的系统通知实机证据（G23/V31-20 要求真机通知）、宠物事件总线的宿主联调、以及用户对 Release B 的显式交付授权；同时总纲明确「目标不是追求代码数量」。决定：本批次不新增预警/宠物/可选 Overlay 模块，保持 Release A 已合并形态（预警入口本就不展示，UI 分册 §1）；交易时钟维持 `marketStatus=unknown` 诚实口径。G23/V31-20/G24 按 BLOCKED/NOT_RUN 如实记录，V31-21 的 overlay 互斥半边按 NOT_APPLICABLE（无 overlay 存在）+ 原生 chip 半边实测收集。代价：V3.1 交付声明不含 Release B 能力（最终发布仍 HOLD，见总纲 §10）。
- **D32 已准入数据源默认开启 + 金十改用户自备 Token 准入（2026-12-07，维护者决定）**。备选：维持「四源默认全关＋金十 BLOCKED 等条款证据」——但维护者拍板开箱即用与金十可用性优先：三源已准入（维护者决定、无供应方书面许可）默认 `enabled:true`（文件显式值覆盖默认，手动关过的不动；总开关仍默认关，开总开关前零请求），金十按官方客户端模式凭用户自备 Token 准入（登记表 `APPROVED + needsCredential`，登记门加 `credentialGet`：无 Token 不登记不进路由链，`setCredential` 按指纹变化即刻重建入册/出册；扩展状态文件按生效准入呈现，未设 Token 面板开关禁用、徽标「未设置 Token」；⚙ 面板金十行内「如何申请 Token ↗」开 mcp.jin10.com/app/、凭据填写见 D33）。条款归档与真实 smoke 仍是待补项（契约分册 §6.4）。代价：默认姿态从「零请求」变为「开总开关即三源联网」；金十计费额度由用户自担。
- **D33 面板金十凭据写路径：主进程请求文件＋扩展执行事务（2026-12-07，设置面板分册 §2.4 修订）**。备选：①面板深链跳行情视图设置页——维护者拍板要「样式与扩展一致的内联输入＋两边状态一致」，跳页不满足；②主进程直接写凭据文件——0600/lstat/回读等 D26 落盘事务会在主进程复制一份安全关键代码，单源纪律破坏。决定：面板（密码框只写不读）→ 主进程 `market-credential-write`（形状校验 + 0600 原子写 `market-credential-request.json`）→ 行情扩展消费（复用视图 `credential.set|clear` 同一条内部路径：校验、落盘事务、`L.setCredential`、状态文件）→ 写 `market-credential-ack.json` → 主进程按 id 匹配、有界等待 5 秒（照 assets-open 口径）回面板。Token 只在请求文件短暂落盘（0600，扩展消费即删），不进配置/状态/日志；凭据状态唯一事实源仍是状态文件 `credentialSet`，面板与视图两边一致。代价：多一个请求/ack 文件握手与 ≤5 秒回执等待；凭据短暂途经运行目录（与凭据文件同级的暴露面）。
- **D34 删除 MCP 第二道门（2026-12-07，维护者决定）**。备选：保留 `market_mcp_enabled` 引擎侧门——多一道与宿主 `.mcp.json` 门叠加的开关，设置面多一行、引擎多一份门状态。决定：`market_mcp_enabled` 键与 `mcp.set_enabled` 动作删除（主进程/扩展白名单同步收口，旧配置文件里的存量键被读取方忽略、写回原样保留），网关 mcp 角色权限矩阵去掉 `disabled` 分支——只读行情工具此后只由宿主 `.mcp.json` 门与行情总开关控制（引擎关 → `no_owner`，永不采集）。代价：少一个「只关 MCP 不关芯片」的独立开关（此前无人使用此组合）。## 3. 宿主接口精确形状（实现者对照）

### 3.1 activate / deactivate 预算与边界

| 项 | 值 | 证据 |
|---|---|---|
| activate 预算 | 10 秒硬上限；事务内注册先缓存、成功一起生效；超时 / 抛错 → `failed` 粘性（本扩展进程内不再激活） | `pub:` registry.ts:41、:60、:388–392、:404–417 |
| activate 内允许 | 注册（commands/views/slots）、`settings.get`、`env.get`、`workbench.visibleSessions`、本地文件读（dataPath） | `pub:` §12.2；`repo:` extension-main.cjs:551–559 实测先例 |
| activate 内禁止 | 任何外网 I/O（总纲 §5.2）；引擎 `require` 与网关监听延迟到首次需求（§8.1） | 总纲 §5.2 + 本文 §8 |
| deactivate 预算 | 全部扩展共享 1 秒（`DEACTIVATE_BUDGET_MS`），Main 1.5 秒强杀；本模块必须在 ≤300ms 内完成（§7.3） | `pub:` index.ts:21、contract.ts:34 |
| 失败边界 | 市场模块任何异常吞在模块内 → 「模块禁用 + 原因」状态，`activate()` 不抛 | 总纲 §5.2 |

### 3.2 `ctx.views.register` / `view.notify` / 生命周期回调

```js
ctx.views.register(id, {
  entry: "./extension-view-market.js",        // 相对插件根；宿主每次打开视图时读取，内容是自包含 HTML
  onDidOpen(view) { /* 登记 demand；view 实例打开时调用，抛错则本次打开失败 */ },
  tools:  { market_snapshot: {...}, market_action: {...} },   // §5
  resources: { "ui://market/state": { mimeType: "application/json", read: async (call) => "…" } },
});
// view（ViewInstance）：
//   id/viewId/scope；sessionId?（app 视图为空）；notify(uri)（只发给订阅了该 uri 的页面）；
//   onDidClose(listener) → Disposable（标签关闭 / 扩展停用 / 宿主换代时回调）
```
证据：`pub:` §8 `ViewDefinition/ViewTool/ViewResource/ViewInstance` 定义；`repo:` extension-main.cjs:709–773。写法二（自管 McpServer）不采用（D05）。entry 路径校验：相对且不跳出插件根（`pub:` registry.ts:372–375 同款规则）。

### 3.3 `ctx.slots.update` 取值与限制

| 项 | 值 |
|---|---|
| 签名 | `ctx.slots.update(itemId, patch, scope?)`；itemId 必须在清单 `slots` 里声明（否则同步抛 `not-declared`） |
| patch | `{ text?, tooltip?, visible?, badge? }`；badge 仅 `nav.primary` 渲染（A 不使用） |
| 作用域 | `"app"` \| `{workspace}` \| `{sessionId}`；A 的芯片与入口固定 `"app"` |
| 限制 | `text` ≤ 40、`tooltip` ≤ 200（UTF-16 单元）；超限 zod 校验失败 → **同步抛** `ExtensionError code="invalid-input"`；`visible:false` 隐藏、`null` 清除覆盖 |
| 生命周期 | 动态值只在扩展进程内存；进程重启 / 停用 / 激活失败即清空，每次 activate 重打 |
| 本模块用法 | 全部 `try { … } catch { 诊断 }` 吞错（`repo:` extension-main.cjs:571–574 先例）；拼装规则保证不超限（§5.3） |

### 3.4 `ctx.settings.get / update / onDidChange` 确切签名

> **已由 D07′ 取代（2026-12-05）**：行情配置不再读 `ctx.settings.*`，改读运行目录 `market-config.json`
> 并监听其变化（本分册 §7.2 / §7.4，契约 `specs/market-settings-panel.md` §2.5 / §3）。本节保留作宿主
> 能力证据与历史。

```js
const { values } = await ctx.settings.get();
// values: Record<string, string | number | boolean>——本插件 user 层有效值，含敏感值；旧 CLI 只回非敏感值
await ctx.settings.update({ values?: Record<string, string|number|boolean>, clear?: string[] });
// 约束：values 与 clear 至少一项；同一键不可同时出现；values ≤64 键；键 ≤128 字符；字符串值 ≤16384 字符；
// 类型按清单 userConfig schema 校验（number 要有限数字，boolean 要布尔，其余要字符串），键不在 userConfig
// 里 → 抛 ExtensionError "invalid-input"；成功返回 undefined，随后 settings.onDidChange 触发
const d = ctx.settings.onDidChange((e) => { /* e.values 同 get() 形状 */ }); // → Disposable
// 注意：订阅后不推初始值（先 get）；直接改 config.json / plugin-secrets.json 不触发；
// 设置页保存与 settings.update 都走「成功信号 → 通知」同一条链
```
证据：`pub:` §16.7、§16.8、§18.1 H1 实现段；`repo:` jin10 extension-main.mjs 用法一致。

### 3.5 `userConfig` 清单 schema（宿主 strict 定义）

> **已由 D07′ 取代（2026-12-05）**：两份 `plugin.json` 不再声明 `userConfig`（清单契约测试锁定，
> `specs/market-settings-panel.md` §6）；本节保留作宿主 schema 证据。

`pub:` packages/shared/src/zcode-protocol/index.ts:3102–3111：

```ts
zcodePluginUserConfigOptionSchema = z.object({      // .strict() —— 只允许以下六个字段
  default:    <string|number|boolean>.optional(),
  description: z.string().optional(),
  required:   z.boolean().optional(),
  sensitive:  z.boolean().optional(),
  title:      z.string().optional(),
  type:       z.enum(["string","number","boolean","directory","file"]).optional(),
}).strict();
```

- **没有 `enum` 类型、没有 `placeholder` 字段**。jin10 参考清单里的 `placeholder` 不在此 schema 内，本插件清单不使用（设置页提示写进 `description`）。
- 类型支持：`string / number / boolean / directory / file`。`directory/file` 与本模块无关。

### 3.6 降级编码规则（宿主不支持的类型）

> **已随 §3.5 一并取代**：`market-config.json` 用原生 JSON 类型，无降级编码；「非法值该键回默认、
> 单键不扩大到整份关闭」的 fail-closed 语义保留（`specs/market-settings-panel.md` §2.1）。

| 总纲意图 | 宿主类型 | 编码与校验规则 |
|---|---|---|
| 枚举（`market_chip_mode`、`market_color_mode`） | `string` | 默认值写合法枚举串；扩展侧 `applyConfig` 做值域校验，非法值**该键回默认**并记诊断计数；不因单键非法扩大到整份关闭（宿主层类型校验仍生效） |
| 结构化对象（`market_watchlist`、`market_providers`、`market_routes`） | `string`（JSON 文本） | 写入：`JSON.stringify(obj)`（键序固定、无空格）；读取：`JSON.parse` 失败或顶层结构不符 → **该键回默认值且该键功能关闭**，其余键不受影响；单键 ≤ 16384 字符（settings.update 上限）自然约束 50 条自选 |
| 数值范围（`market_refresh_base_seconds` 30–120） | `number` | 宿主层只保证有限数字；范围由扩展侧 clamp 到 [30,120] 并记诊断 |
| 布尔异常值 | `boolean` | 宿主层拒收非布尔（settings.update 抛 invalid-input）；设置页同 |

### 3.7 `ctx.workbench.startDraft` 签名与失败返回

> 2026-12-07 修订：AI 解读草稿功能整体移除（视图按钮、`draft.create` 动作与 §4.7 组装规则），本节保留为宿主
> API 事实记录，插件代码不再调用 `startDraft`。

```js
await ctx.workbench.startDraft({ text, workspace? });   // → undefined
// text：去首尾空白后非空，≤4000 字符（与视图 mention insertText 同一上限）；workspace：WorkspaceRef 可选
// 失败：invalid-input（空 / 超长）｜host-unavailable（无窗口在听，或窗口关闭瞬间在途请求一起失败）｜
//       internal（目标工作区只读，Renderer 不新建草稿）——无超时，Renderer 接手即回执（不等草稿就绪）
// 行为（ZCode 4.1.2 实机，2026-12-04）：把文本填进当前工作区新任务的输入框，不自动发送、不新建会话；
//       但当前就在新任务页时，输入框里已有的未发送内容被整体替换、无处找回——公开文档写的「不覆盖」与实机不符。
//       宿主没有读取输入框的能力（能力表只有 composer.mention / composer.status），插件无从判断里面有没有字，
//       所以调用前必须由用户在页面上确认（§4.7）；确认之前不碰宿主。
```
证据：`pub:` §18.1 H2 实现段；`asar:` 能力表行；实机结论见 §10 U5。文本组装规则见 §4.7。

### 3.8 `ctx.extension.dataPath` 与 socket 路径长度预算

- 形态：`<CLI 插件存储根>/data/<插件键>/`，插件键是 `<id>@<市场名>`。宿主 4.1.2 隔离实例实测（2026-12-04）：
  `~/.zcode/cli/plugins/data/zcode-token-usage-statusbar@zusage-marketplace/`（46 字节；早先按 28 字节的裸 id 估算的
  余量作废）；宿主在 `activate` 前已 `mkdir -p`（`pub:` registry.ts:86–98）。与 MCP server 的 `${ZCODE_PLUGIN_DATA}`
  同值（§1 表 #7）。
- POSIX socket 路径按**字节**计（UTF-8：中文目录名每字 3 字节），不含结尾 NUL 的上限：macOS **103**、Linux **107**。
  取客户端里最严的一个：macOS 上 Node（宿主自带 v24.21，darwin 27 实测）104 字节仍可 `listen` / `connect`，
  但 MCP 服务是 Python，CPython 的 `socket` 对 ≥104 字节直接报 `AF_UNIX path too long`（实测 103 可连）——
  端点 104 字节时引擎与命令行都正常、唯独 MCP 连不上（真机实证）。放不下时 `listen` 直接报 `EINVAL`。
  预算表（以 `<home>` 展开后计）：

| 分量 | 字节 |
|---|---|
| `<home>`（示例 `/Users/smzdm`） | 12 |
| `/.zcode/cli/plugins/data/` | 25 |
| `zcode-token-usage-statusbar@zusage-marketplace` | 46 |
| `/market/` | 8 |
| `gw.sock` | 7 |
| 合计（示例 home） | **98** / 103 可用 |

  余量只有 5。**端点判定只有一个入口 `mktEndpointForDir(dir)`**（`lifecycle/00-owner.cjs`），三步按序：
  1. `<dir>/gw.sock` 放得下 → 用它；
  2. 放不下 → 改用短文件名 `<dir>/m.s`（省 4 字节，端点仍在本目录，余量 9）；
  3. （V4 增补，2026-12-10）仍放不下 → 回退到 `<回退根>/zm-<uid>-<sha256(dataPath)[0:12]>/`（回退根缺省是系统临时目录；
     目录 0700，校验 UID／mode／非 symlink／身份 hash）。同一 dataPath 的各实例算出同一路径，不同用户、不同 dataPath 互不相干；
     诊断 `platform.endpointKind:"short-dir-fallback"`、`dirKind:"short-dir"`；
  4. 仍放不下 → **不启用网关**：不建 `market/` 目录、不参选、不监听、不写任何文件，状态
     `role:"none" / status:"failed" / reason:"endpoint-too-long"`（诊断页 `notes` 可见）。不回退到 loopback，也不写半截路径。

  macOS 上 `<home>` ≤ 17 字节走 `gw.sock`、≤ 21 字节走 `m.s`、更长走第 3 步短目录回退（V4 之前到这一步直接是 `endpoint-too-long`）。
  真机取证要的是「数据目录全名」形态，所以隔离实例的 HOME 仍用 `/private/tmp/` 下的短 HOME，别让回退路径介入。
- Windows：**端点是具名管道**（2026-12-15 起，§5.8）。`\\.\pipe\zusage-market-<sha256(market 目录绝对路径)[0:16hex]>`，
  名字空间扁平、没有路径长度预算，本节的预算表与短目录回退都不适用（恒 `fits:true`）。描述符 / 认证材料仍落
  `<dataPath>/market/`。

## 4. 视图桥细则（总纲 §4.3 的落地）

### 4.1 工具 `market_snapshot`

- 入参：`{ section, params? }`。
  - `section ∈ {"overview","watchlist","quotes","calendar","news","settings","diagnostics"}`（白名单外 → `invalid-input`）。
  - `params` 按 section：`overview` `{}`（固定 4–6 资产）；`watchlist` `{}`；`quotes` `{ instrumentId, range?:"1h"|"4h"|"1d", ohlc?:boolean }`（`instrumentId` ≤128 字符，须在资产目录；`range` 缺省 `"1d"`；`ohlc:true` 时投影附日K块或 `ohlcReason`，ADR D29，按需查询不排程）；`calendar` `{ range:"today"|"tomorrow"|"week", minImportance?:1..5, keyword?:≤32 }`；`news` `{ cursor?:≤64（不透明续页句柄，D17） }`（快讯关键词只在页面本地过滤已加载内容与 `news.search` 动作，**不进 snapshot 入参**——2026-12-06 修订，旧白名单把 `keyword` 转发给必败的 `news.feed`）；`settings` `{}`；`diagnostics` `{}`。未知字段拒绝。
- 校验全部同步完成（zod 风格手写校验器，引擎内复用）；入参非法 → `{ error:{code:"invalid-input"} }`，不触引擎。
- 出参：对应分节投影（归一化后字段；≤512KB；含 `generation`、`at`、每项 `source/timing/quality`，形状随 `specs/market-data-contract.md` 与 `specs/market-ui.md` §8 的消费侧契约）。无 owner → `{ error:{code:"no_owner"} }`；模块关时 `settings` 与 `diagnostics` 两个分节**仍可读**（由挂载层的配置与状态直接生成，不碰引擎，带 `enabled:false`），其余分节 → `disabled`。
- **投影降级规则（ADR D18，2026-12-06）**：引擎回包 `error` 与非空 `data` 并存（last-good 降级、批量部分失败）时，各分节**必须保留 `data`** 并同时携带 `error` 与 `quality`（`freshness:"stale"`、warnings 原样）——「有错即丢数据」把可显示的降级数据当成无数据，卡死页面的 stale 徽标链路。overview 的四个区块（报价 / 图表 / 事件 / 快讯）各自独立降级：报价整批失败只影响报价卡（每张卡自带 error 徽标），不得整节连坐清空事件与快讯。图表分节消费的是**解包后**的对象形状 `{instrumentId, range, points}`（`chart.intraday` / `chart.sparkline` 的 `MarketResult.data` 本就是该对象，挂载层解包并逐点校验后交给页面；`Array.isArray(data)` 判对象形状恒假，是已废弃的旧口径）。

### 4.2 工具 `market_action`（页面唯一写路径）

返回一律 `{ ok:true, data? }` 或 `{ ok:false, error:{code,message?} }`；16 个动作逐个约束（`mcp.set_enabled` 已删，ADR D34；`draft.create` 已于 2026-12-07 随 AI 解读移除）：

| 动作 | 入参（全部有界） | 校验 / 失败码 |
|---|---|---|
| `watch.add` | `{ instrumentId }` ≤128，资产目录内 | 目录外 `unsupported`；超 50 条 `limit-exceeded` |
| `watch.remove` | `{ instrumentId }` | 不在自选 `invalid-input` |
| `watch.pin` | `{ instrumentId, pinned:boolean }` | 同上 |
| `watch.reorder` | `{ order:[instrumentId] }` ≤50 | 与现自选集合不等 `invalid-input` |
| `watch.group` | `{ instrumentId, group?:≤32 }` | — |
| `chip.set` | `{ mode, instrumentId? }` | mode ∈ `fixed/compact/hidden`；`events/rotate` → `unsupported`（A 降级） |
| `refresh` | `{ scope:"chip"|"watchlist"|"quote", instrumentId?, range? }` | 绕过 L2 TTL 不绕熔断 / 预算 / 并发；被拒 `rate_limit/budget`。**完整 spec 透传（ADR D19，2026-12-06）**：挂载层把 `{scope, instrumentId, range}` 原样传给引擎 `L.refresh`，引擎转交 `service.refresh(spec)`——`watchlist` 刷新**配置自选**（`market_watchlist.items`，非硬编码默认表），`quote` 刷新指定 `instrumentId`（含其当前 `range` 的图表），`chip` 刷新芯片品种；`instrumentIds` 一律入 `params`（查询顶层会被参数白名单拒绝）；owner 与 peer 路径同语义 |
| `settings.update` | `{ values: Record<string, string|number|boolean> }` ≤12 键 | D07′：扩展在配置锁内读改写运行目录 `market-config.json`，不再走宿主 `settings.update`；非法值按 `normalizeMarketConfig` 回默认并记诊断（[specs/market-settings-panel.md](market-settings-panel.md) §2） |
| `credential.set` | `{ token }`：首尾空白去掉后 8..4096 字符，且只含可见 ASCII（英文字母、数字、符号，无空格）——不合规回 `invalid-input`（上限 2026-12-13 从 256 放宽：同花顺 API Key 是约 900 字符的 JWE；同日补字符门：凭据要放进 HTTP 请求头，中文、全角、空格、换行发不出去，视图、面板、挂载、主进程域同一口径） | D07′：写入扩展数据目录 `market/credential.json`（0600，只由行情扩展读写）；成功后投影只含 `hasKey:true` |
| `credential.clear` | `{}` | D07′：删除 `market/credential.json` |
| `cache.clear` | `{}` | 清 L2 + last-good（last-good 清除需确认标志 `{confirm:true}`，缺省 `invalid-input`） |
| `settings.reset` | `{ confirm:true }` | 清行情键（不含凭据；凭据单独 clear）；缺确认 `invalid-input` |
| `news.more` | `{ cursor }` ≤64 | 游标只能来自同 provider/query/generation（总纲 DATA_CONTRACT） |
| `news.search` | `{ keyword:1..32, range? }` | 未实现远程搜索 → `unsupported`，仅本地缓存过滤 |
| `calendar.filter` | `{ range?, minImportance?, keyword? }` | 同 snapshot.calendar |
| `probe` | `{ providerId, capability }` | 用户显式触发、有界单次；冷却 60 秒内再点回 `rate_limit`（挂载层与引擎各记一次冷却）。只打指定的源：绕过熔断 OPEN 与 `quota` 暂停，不绕过 `auth` 冻结 / 限流冻结 / 预算；该源未准入 → `unsupported`；peer 实例按普通 query 代理（网关协议无 probe 动作）。细则见引擎分册 §2.4 |

- 需要引擎的动作（`refresh` / `cache.clear` / `probe`）在引擎不可用时，与查询入口共用一处口径（`engineAbsentCode()` / `engineAbsentError()`；动作入口的错误对象带 `message`，
页面据此把「引擎文件加载失败」与「数据源不支持」区分开，两者冻结表里同为 unsupported）：模块关闭 →
  `disabled`；引擎本身加载失败 → `unsupported`；模块已启用但引擎还没就绪（选举进行中 / 刚被取代 / 已软停）→ `no_owner`；引擎在
  而缺该方法才是 `unsupported`（2026-12-04 复审跟进，MC-EXT-05b）。

### 4.3 资源 `ui://market/state`

- `read()` 返回与 `market_snapshot("overview")` 同形的投影，≤512KB（按 UTF-8 字节计，不是字符串长度），超限按分节
  裁剪（先日历后快讯）：逐段减半、每段至少留 1 条；单条就超限时不截 JSON 文本，退成显式的「本节不可用」
  （`error.code=unavailable`、`message=projection too large`），由页面按错误降级。
- 页面订阅该 uri；引擎更新（订阅推送 / 缓存过期重算 / 状态变化）→ 扩展 `view.notify("ui://market/state")` → 页面单飞重拉。

### 4.4 通知合并（单飞）

同一实例同一时刻只允许一次在途 `market_snapshot` / `state` 读取；在途期间收到的 `resources/updated` 合并成读完后的一次（`pub:` §11 context-inspector 同款）。页面侧由现有测试方法锁定（`repo:` tests/extension-views.test.cjs:2 假 DOM + 假 `window.zcode`）。

### 4.5 芯片 text / tooltip 拼装规则（≤40 / ≤200）

- text 模板（按序拼装，UTF-16 单元计数，含空格）：

| 模式 | 模板 | 示例（字符数） |
|---|---|---|
| fixed 中文 | `{名称≤4} {价格} {±pct}` | `黄金 2,391.5 +0.42%`（17） |
| fixed 英文 | `{symbol≤6} {价格} {±pct}` | `XAUUSD 2,391.5 +0.42%`（21） |
| detail（v661） | fixed + ` 高{high} 低{low}`（英文 ` H L`）；40 字符放不下**整段回落 fixed**，不做中间态截断 | `黄金 2,391.5 +0.42% 高2,394.80 低2,380.20`（40） |
| compact | `{symbol≤6} {价格}` | `XAU 2,391.5`（11） |

  价格格式化：千分位、小数位按资产 `quoteUnit`（指数/贵金属 2、汇率 4，最多 12 字符，超出按 K/M 缩写）；涨跌 `+`/`-` 固定 6 字符内。**超限裁剪顺序**：去掉 `visible` 之外的可选段（ Compact 已最短），仍超 → 价格缩写 → 名称截到 2 字符 → 最后强制 `text.slice(0,40)`。模块关 → 不设 `text`（宿主不显示，`pub:` §6）。有数据但已过期（last-good）→ 价格后加 ` (旧)`。查询失败且没有 last-good → `{名称≤4} {中文短语}`，如 `黄金 无可用数据源`、`美元/日元 未配置数据源`，短语 ≤ 8 个字，细节进 tooltip。
- tooltip 模板（三行，`\n` 分隔，≤200）：

```
黄金现货（新浪） 14:32:05
开 2,385.0 · 高 2,394.8 · 低 2,380.2
昨收 2,381.5 · 质量 ok · 新鲜度 delayed        （约 75 单元 ✓）
```

```
Gold spot (sina) 14:32:05
O 2,385.0 H 2,394.8 L 2,380.2
Prev 2,381.5 · quality ok · freshness delayed  （约 86 单元 ✓）
```

  行 2 缺字段跳过该段；行 3 的质量 / 新鲜度按总纲 §7 分轴，`unknown` 照写不美化。超 200 → 先去行 2。stale 时行 3 加 `· 已过期`，错误态行 3 换成脱敏错误码。

### 4.5.1 芯片交付通道（v2：状态文件载荷 + 浮层自绘，2026-12-07）

芯片不再经 `ctx.slots.update`（`composer.status`）交付：宿主插槽 tooltip 由 Radix 渲染，**任意 scroll 事件即全局关闭**；流式输出期间聊天时间线以 ~120ms 连续自动滚动，悬停气泡秒死（真机 CDP 探针实证：OPEN → 5ms scroll → 165ms CLOSE，指针未离触发器、触发器零 DOM 变动；流式停止时宿主自有控件气泡对照稳定存活）。宿主侧无逃生开关，插件通道内不可修复。

- 载荷：`buildChipText` 产物 `{text, tooltip, mode, at}` 随 `market-status.json` 新增 `chip` 字段落盘（同内容零写放大）；主桥 `marketSettings` 帧整包携带到浮层，浮层不感知传输细节。
- 渲染：浮层在工具行 trailing 容器（模型选择触发按钮之前）挂 `.zu-mkt-chip`（视格对齐重置卡徽标）；悬停详情卡 `.zusage-mkt-tip` 由浮层自管生命周期（悬停门槛 + 延迟收起 + 卡内保活），**滚动不收**。
- 点击：经 `open-ext-view`（viewId `market`，主桥与扩展宿主白名单放行）打开行情视图，与 `open-market` 命令 / `sidePane.launcher` 入口同效。
- 回退位：清单 `composer.status` 的 `market-chip` 声明保留（插槽不再写入），供宿主修复后回退或非浮层环境兜底。

### 4.6 芯片更新频率

跟随 `market_refresh_base_seconds`（默认 30s）与需求状态（`hidden` 暂停、`background` TTL×4，总纲 §6）；v2 起经状态文件下发，写盘受状态文件 ≥1 秒节流约束，同内容零写放大。更新失败保留上一次 text（不闪空）。

### 4.7 AI 解读草稿组装（≤4000）

> **2026-12-07 移除**：AI 解读功能（快讯行「AI 解读」按钮、`draft.create` 动作、本节草稿组装规则与
> `limits.draftMaxChars` 投影字段）已整体删除；`buildDraftText` 的实现细节见 git 历史。宿主
> `workbench.startDraft`「会整体替换输入框未发送内容」的行为记录保留在 §3.7 与 §10 U5。

## 5. owner 选举算法（总纲 §2 D04 / §4.2 的实现规格）

### 5.1 目录与文件

| 路径（`<dataPath>/market/`） | 内容 | 权限 |
|---|---|---|
| 目录本身 | — | `0700`（创建时 `mkdir {mode:0o700}`；已存在则 `lstat` 核模式——不跟随符号链接，`market/` 是符号链接时判 `not_a_directory`、不启用也不 `chmod` 到链接目标；不符记诊断并 `chmod` 一次，失败 → 网关禁用，状态 `unconfigured`） |
| `owner.json` | `{v:1, protocolVersion:1, instanceId, generation, endpoint, startedAt, state:"owner"|"released"}` | `0600` 原子写（tmp + rename，`repo:` extension-main.cjs:53–75 同款重试） |
| `auth` | `authToken = randomBytes(32).toString("hex")`（`node:crypto`），owner 换代时重生成 | `0600`；同用户进程可读（mcp 子进程与 peer 扩展进程都是本用户） |
| `gw.sock`（超长回退 `m.s`，§3.8） | 监听端点 | — |

### 5.2 选举流程（扩展进程启动后首次需要引擎时执行）

1. `mkdir -p market/` + 权限核（§5.1）。
2. 读 `owner.json`；存在且 `state:"owner"` → **connect 探测** `endpoint`：握手成功且应答 `instanceId` 与描述符一致 → 现存 owner 存活，本实例转 **peer**（记住 endpoint + generation，不读 auth 文件——peer 握手也需 token：peer 与 mcp 同读 `auth`，见 §7.2）。
3. connect 得到**明确的「无监听」**（`ECONNREFUSED` / `ENOENT` / `ENOTSOCK`——普通文件永远不是监听者）→ 判 stale，进入参选。
4. 参选：`net.createServer().listen(endpoint)`。
   - 成功 → 成为 owner 候选，走 §5.3 确认。
   - `EADDRINUSE` → 竞态败者：回到 2（此刻必能 connect 成功或再次 stale）。stale 分支下若 bind 与 unlink 竞争失败，退避 250ms/500ms/1s 重试一轮，仍失败转 peer 重试循环（5s 周期，不采集）。
5. **stale 清理（唯一允许改动端点文件的路径，POSIX）**：文件存在但 `listen` 报 `EADDRINUSE` 时按下面顺序处理，任何一步不满足就放弃本轮、回到第 2 步：
   0. 端点路径上是一个**空目录**（上次进程在 §5.4 的「占位目录建好 → close → rmdir」之间退出留下的）→ `rmdir`（只删得掉空目录）后直接去 `listen`。
   1. `lstat(endpoint)` 记下 `inoX`（不跟随符号链接）；文件已不存在 → 直接去 `listen`；**不是 socket 文件**（普通文件 / 非空目录 / 符号链接）→ 判 `endpoint_blocked`：不动它，本次选举以 `{role:"none", reason:"endpoint_blocked"}` 结束（诊断页可见）。
   2. connect 探测，必须得到**明确的「无监听」**（`ECONNREFUSED` / `ENOENT` / `ENOTSOCK`）；其它错误码一律按「未知」处理，不动文件。
   3. `rename(endpoint, endpoint + ".stale." + instanceId)`（原子）。
   4. `stat` 改名后的文件：`ino === inoX` → 移走的确实是那份 stale 文件；`ino !== inoX` → 在第 1 步与第 3 步之间有别的参选者已经重新绑定了端点，我们移走的是一个**活着的监听者**的文件，它会在下一次自证（§5.4）时发现路径丢失并自行停止；`ENOENT` → 文件已被别人处理。三种情况都继续。
   5. 立即重试 `listen(endpoint)`：成功 → 进入 §5.3 的确认；`EADDRINUSE` → 本轮竞争失败，转第 2 步。
   6. 确认成为 owner 后删除自己留下的 `.stale.<instanceId>` 文件；其它 `.stale.*` 残留可在确认 owner 身份后清理（它们永远不会是存活 owner 的端点）。
   **绝不删除有监听者的 endpoint**——判定只认 connect 结果与 inode，不认文件 mtime / PID / 年龄。
6. peer 状态：不 bind、不写 `owner.json`；周期（5s）connect 探测；owner 失联（连续 2 次明确无监听）→ 回 4 参选。

**在途选举可作废**（2026-12-04 复审跟进，MC-LC-24 / MC-LC-25）：`deactivate()`、`applyConfig({enabled:false})`、`dispose()` 都让
选举代次 `electionEpoch` +1。选举主流程每轮开头与每次探测返回后问一次调用方的作废谓词（`cancelled()`，引擎实现为「已 dispose 或
代次已变」），为真就以 `ELECTION_CANCELLED` 尽快收尾——不再探测、不重试、不再发起端点清理（清理六步内部不插入检查，由第 4 步的 inode 核对兜底）；bind 入口发现代次已变同样不装配、不占
端口；listen 成功的同一拍与选举返回处再各核一次代次。选举返回处统一走 §5.4 的退场流程：没落账时只是把 bind 入口已建好的服务
实例停掉；确认流程若已落账（监听 + owner 描述符），收掉监听并把自己的描述符写成 `released`，不留僵尸 owner。角色与启停状态
（role / status）保持调用方停用时留下的样子，没落账时 reason 也保持，已落账的记 `election_cancelled`。没有这一层时，停用只清得
掉已就绪的角色，清不掉在途选举：确认流程照常落账，模块已关却还在当 owner（僵尸 owner），新实例还会去依附它。
调用方在停用后立刻又 `activate()` 时等的是同一次在途启动，引擎据此在收尾后按新代次重新参选（`wanted` 标记：`activate` 置真，
`deactivate` / 关总开关置假）。**失去所有权后的回归循环（§5.2.6）直接调选举、不经过 `activate()`，三处守卫（循环入口、定时器触发、
收尾后是否再排）同样要看 `wanted`**——`deactivate()` 不改 `cfg.enabled`，只看 `cfg.enabled` 的回归循环会在停用后让引擎复活。

### 5.3 成为 owner 的前置条件（全部满足才开始任何采集）

1. `listen` 成功且 `server.listening === true`；
2. `owner.json` 原子写完成且回读 `instanceId` === 自己；
3. **inode 自守**（POSIX）：`fs.statSync(endpoint).ino` === listen 后立即记录的 `ino`（防描述符指向被替换的文件）；
4. 配置门通过：`market_enabled===true` 且源登记表存在 APPROVED 项（没有 APPROVED 项、或用户没有启用任何已准入的源 → 实际采集恒为零，网关与状态机仍运行）；
5. 认证材料已写盘（`auth` 0600）。
满足后状态置 `owner`，`generation` 取「旧描述符 generation + 1」（无旧文件则 1）。

### 5.4 所有权持续自证与失去

- **监听周期**：每次 accept 新连接批、**每次发起新一批上游请求前**、以及 30s 周期定时器，执行 `fs.statSync(endpoint)`：`ino` 变化或 `ENOENT` → 视为失去所有权。「发起新一批上游请求前」覆盖两条路径：引擎入口 `query / refresh / probe`，以及**服务层排程 / 订阅刷新**——路由器在每一笔上游请求发起前（预算计数之前）调用引擎注入的 `upstreamAllowed()`，不通过就按 `cancelled` 结算并停止本批，不计预算、不计熔断。
- **失去后的同步停止**（与 deactivate 同序，§7.3）：`generation++` → abort 全部在途 → 清排程 / 需求 → **监听退场（见下条）** → 描述符仅当仍是自己的时写 `state:"released"` → 状态回 `none`，随后按 §5.2.6 转 peer。旧 generation 的迟到结果一律丢弃（总纲 §4.1 硬规则）。
- **「绝不删除仍存活 owner 的 socket」的保证链**：唯一改动端点文件的入口是 §5.2.5（connect 证明无监听后改名并核对 inode）与监听退场；其余任何路径（升级、卸载、诊断）不得改动端点文件。
- **监听退场只有一个入口 `mktRetireEndpoint(endpoint, ino)`**（2026-12-04 实测修订：Node 的 `server.close()` 会让 libuv 按**绑定时的路径名** unlink 文件且不看 inode——被取代的旧 owner 一 close 就删掉继任者绑在同一路径的 socket，并引发连环接管）：
  1. 路径上已是别人的文件（`ino` 不是自己 listen 后记下的）→ **不 close**：只拆掉全部连接并 `unref` 监听句柄，句柄随进程退出回收（每个实例每次被取代最多遗留一个）。
  2. 路径仍是自己的（或已不存在）→ 先 `rename` 到私有名、核对 `ino` 后再 `unlink`（改名是原子的，stat 与 unlink 之间不可能误删别人的）；然后建一个**空目录**占住端点路径（此时任何 `listen` 都 `EADDRINUSE`），再 `server.close()`——libuv 的 unlink 落在目录上失败——`close()` 返回后同步 `rmdir`（unlink 在 `close()` 内同步发生，实测）。
  3. 描述符收尾同样只动自己的：回读 `instanceId === 自己 && state === "owner"` 才写 `released`；被取代时描述符已是继任者的，覆盖会让后来者以为无人参选。
- **极小窗口的如实说明**：§5.2.5 第 4 项的 `ino !== inoX` 情形下，被移走文件的监听者在下一次自证前可能仍有在途请求；但自证与发起新请求在同一同步段内且先自证后发起，所以它在自证失败前不会发起新的一批上游请求。跨进程不存在「先自证后发起」的原子性，理论上的最坏情形是多发一批请求后立即停止，不是持续双采集。

### 5.5 身份与无关性

- `instanceId` = `randomUUID()`，每扩展进程代际随机（`node:crypto`）；`generation` 单调递增持久化。全程**不读写 PID**——PID 重用不构成任何判据。
- 认证：握手 `auth` 字段与 `auth` 文件常数时间比对（`crypto.timingSafeEqual`）；换代即换 token，旧客户端下一次握手 `unauthorized`。

### 5.6 睡眠 / 恢复

Node 定时器在系统睡眠中暂停，恢复后集中到期 → 排程器把同 tick 到期任务**合并为一次**刷新集合，不补发积压（总纲 §6）。时间跳变检测：相邻两次 tick 的 `Date.now()` 差超过「预期间隔 + 60s」→ 判定睡眠恢复，重算下次时间基准。

### 5.7 并发启动 / 重载 / 崩溃

| 场景 | 行为 |
|---|---|
| 两实例同时参选 | `bind()` 原子性裁决唯一赢家；败者 `EADDRINUSE` → connect 握手成功转 peer。最坏竞态（多方同时清理同一份 stale 文件）：`rename` 与 `listen` 都是原子操作，端点路径上最终只有一个监听者；中途被移走文件的监听者按 §5.4 自证失败后同步停止。owner 的唯一定义是「当前持有端点路径上的监听者」 |
| 「重新加载扩展」/ 计划重启 | 旧进程走 dispose（1s 预算，§7.3）；新进程 `gen+1`、新 `instanceId`，走完整 §5.2。描述符 `generation` 继续递增，peer 看到新 generation 后重握手 |
| owner 进程崩溃 / 被杀 | socket 立即无监听；描述符残留（`state:"owner"` 但 connect 失败）→ 下一个参选者按 §5.2.5 接管，`generation+1`。peer 在途请求得 `ECONNRESET` → 按 `no_owner` 处理并触发本地重选举检查 |
| 描述符损坏 / 无法解析 | 视同不存在；connect 探测独立于描述符（探测的是 endpoint 本身） |

### 5.8 Windows：端点是具名管道（2026-12-15 起启用）

- **行为**：引擎在 Windows 上照常启动、参选、成为 owner / peer，数据面与 POSIX 完全一致。端点是具名管道
  `\\.\pipe\zusage-market-<sha256(market 目录规范形式)[0:16hex]>`（`lifecycle/00-owner.cjs` 的 `mktEndpointForDir`）：
  名字由目录的规范形式哈希得出（`mktCanonicalWinDir`：已存在的最深祖先取 `realpathSync.native`——真实大小写、8.3 短名展开、
  目录联接解析——余下分量接回去并整体小写），同一数据目录的短名 / 长名、大小写、斜杠方向、相对路径都算出同一个名字（靠它找到彼此；
  写法不同就算出不同名字的话会出现两个 owner），不同目录互不相干；描述符 `owner.json`、认证材料 `auth`、代际地板仍落在
  `<dataPath>/market/`，与 POSIX 同一套文件。
- **与 POSIX 的差异**（全部实测于 Windows 11 26300 / Node 26，2026-12-15）：
  | 项 | POSIX（socket 文件） | Windows（具名管道） |
  |---|---|---|
  | 端点预算（§3.8） | 103 / 107 字节，放不下回退短目录 | 管道名无长度限制，恒放得下，不走短目录回退 |
  | owner 锁 | `listen` 原子裁决，`EADDRINUSE` | 同：首 `listen` 者胜，后来者 `EADDRINUSE` |
  | 「明确的无监听」 | `ECONNREFUSED` / `ENOENT` / `ENOTSOCK` | `ENOENT`（已在判定表内） |
  | stale 清理（§5.2.5） | socket 文件残留，六步清理 | **不存在**：持有进程被杀后管道名立即消失；`server.close()` 之后要到在途连接全部销毁才放开（网关关停序排空 ≤500ms 后强拆，2026-12-15 实测）；`EADDRINUSE` 只可能是活 owner 或正在排空退场的前任，不动任何东西、回探测循环（退避 250 / 500 / 1000ms 盖得住排空窗） |
  | 监听退场（§5.4） | 改名挪位 + inode 核对 + 占位目录再 close | 直接 close：管道没有「路径上的文件被别人换掉」的攻击面，不存在旧 owner 误删继任者端点的风险 |
  | 所有权自证（§5.3.3 / §5.4） | `statSync(endpoint).ino === 记下的 ino` | 网关句柄仍在监听（`gateway.listening`）；保持同步判定，不改握手 |
  | 目录可信（§5.1） | 属主 + mode 位 0700 / 0o022 + symlink | 只核「每一级是真目录」（祖先里的 junction / 符号链接会跟随，只要目标仍是目录；`market/` 本身是链接则按 `not_a_directory` 不启用）：Node 在 Windows 上 lstat 的 mode 是合成值（目录恒 `0o666`、uid 恒 0）、`chmod` 不改变它、没有 `getuid`，POSIX 属主 / 权限位没有可读的事实源；访问控制由数据目录继承下来的 ACL 兜底——**前提是宿主把数据目录放在用户自己的目录下**，引擎在这台机器上不再对 `auth` / `owner.json` 做自身的权限校验 |
  | 路径逐级校验 | `resolve(dir).split("/")` | 按平台分隔符切分（`[\\/]+`），盘符拼成 `C:\` 开头的绝对路径 |
  | `endpointKind` 诊断 | `unix` / `short-name-fallback` / `short-dir-fallback` | `pipe` |
- **注意**：带盘符的文件路径在 Windows 上 `listen` 直接 `EACCES`（实测），不是「Node 把任意字符串都当管道名」——端点必须显式给 `\\.\pipe\` 名。
- **安全（管道名字空间全机共享）**：socket 文件待在本人 0700 的目录里，别的用户动不了；管道名却任何本机用户都能先占一个
  （名字可由目录路径算出）。握手第一帧就带认证材料，一连上就发等于把它送给占着名字的进程（2026-12-15 PR #949 安全审查）。
  所以 win32 上**交出认证材料之前先核对服务端确实持有认证材料**（challenge–response，§6.1「认证」行）：`gateway/20-client`
  的 `mktGwVerifyOwner` 先发一帧哑认证握手，把 `instanceId` 字段当随机 nonce；服务端回 `proof = HMAC(认证材料, nonce)`，
  对得上才在新连接上发真认证材料；对不上按「身份未核实」处理（选举 / peer 探测循环退避重探、代理请求与 `--health` 以
  `no_owner` 结算）。不用「比对某个身份标签」的办法：标签会被真 owner 告诉任何连上来的进程，录下来就能冒充；HMAC 应答
  换了 nonce 就作废，应答本身也不透露认证材料。对端在应答里自称的失败码不可信：只有 `bad_version` / `busy` 照旧归类，
  其余一律「身份未核实」（占着名字的进程伪造 `ENOENT` 骗不成「无监听」）。选举永远探测自己算出的名字，描述符里的
  `endpoint` 只用来核对；描述符没有 `instanceId` 时不探测、直接参选。
  **残余风险**：核身与真握手是两条连接——owner 恰在两连之间退场、且抢注者抢在第二连之前占住名字时，真认证材料仍会
  发给抢注者（毫秒级窗口，对方得常驻重试监听；泄的只是行情通道的认证材料；要彻底堵上得在同一条连接上升级握手，
  留作后续）；别的用户仍可以抢注名字让本用户的引擎起不来（本地 DoS，退避重探直到对方释放）；管道默认 DACL 与跨
  elevation 的可达性没有实机证据（§5.9）。同用户的恶意进程不在威胁模型内（它能直接读 `auth` 文件）。
- **测试**：`market-product` 的 `MC-PROD-01…07` / `W1` / `GEN-FLOOR` 在 Windows 上实跑（`W1` 只在 Windows 跑，锁定管道端点、peer 可连且先核身、错 token 拒绝、退场后管道消失）；`MC-LC-W1…W4` 只在 Windows 跑（名字先到先得、交出认证材料前先核身、目录写法归一与描述符端点核对、peer 的探测循环与代理请求同样先核身）；`MC-PROD-08 / 09`（端点路径预算）是 UDS 专属概念，Windows 上显式跳过。`market-lifecycle` / `market-gateway` 里 socket 文件 / inode 专属的用例（stale 六步、占位目录退场）在 Windows 上显式跳过并写明原因。
- **历史（2026-12-04 → 2026-12-15，已废止）**：此前 `startEngine()` 在端点预算判定之前先判平台，win32 直接落 `role:"none" / status:"failed" / reason:"platform-unsupported"`、零足迹。原因是 Release A 的选举 / stale 清理 / owner 自证全部建立在「端点是一个 socket 文件」上，当时没有 Windows 实机，按 fail-closed 处理。只删这道门是不够的：目录可信校验按 `/` 切 Windows 路径、mode 位判 `writable`、inode 自证恒假，引擎会落 `unconfigured` 或在第一个自证 tick 就停机——这也是当初把整条链按本节适配、而不是只删门的原因。

### 5.9 只能实机证明的点

| 平台 | 项 |
|---|---|
| POSIX | 0700 目录 / 0600 文件在扩展进程生效；socket 文件 `ino` 在监听期稳定；`ECONNREFUSED` 语义；App Sandbox / TCC 不拦截（扩展进程非沙箱，预期通过） |
| Windows | 管道 ACL 与跨 elevation 的可达性（同一用户的多实例已实测可达；提权 / 不同用户场景未测）；目录 ACL 兜底的实际效果（引擎不再核 mode 位） |

## 6. 网关细则（总纲 §4.2 落地）

### 6.1 帧与校验

| 规则 | 值 / 行为 |
|---|---|
| 编码 | 每行一个 JSON，UTF-8 严格解码（`TextDecoder("utf-8",{fatal:true})`，失败 → 快拒 `bad_frame`） |
| 长度 | 握手行 ≤4096 字节、请求行 ≤16384 字节、应答 ≤2MB；以 `\n` 结尾，收到第一个 `\n` 即截断判长；超限 → destroy 并计数 `frame_too_large` |
| 字段 | 白名单键 + 类型校验；未知键 / 类型不符 → `bad_frame`（不解析不转发） |
| 版本 | `v !== 2` → `{"v":2,"ok":false,"error":"bad_version"}` 后关闭（协议 v=2，V4.0 起） |
| 认证 | `auth` 与 `auth` 文件常数时间比对；失败 → `unauthorized` + 计数（连续失败不升级惩罚，快拒本身就是惩罚）。`unauthorized` 的应答带 `proof = HMAC-SHA256(认证材料, "zusage-market-gw-owner-proof/v1\|" + 握手里的 instanceId)`：服务端证知自己持有认证材料而不透露它，客户端据此在交出认证材料之前核对服务端身份（哑认证握手把 `instanceId` 当随机 nonce；win32 必需，§5.8；2026-12-15 起）。不带认证材料，也不带 `instanceId` 之类的身份标签；其余失败码的应答形状不变 |
| 代际 | 请求 `generation !== 当前` → 应答 `stale_generation`（客户端重读 `owner.json` 后重握手）；owner 身份丢失时监听立即关闭（§5.4） |

### 6.2 角色权限矩阵

| 动作 | `mcp` | `peer` |
|---|---|---|
| `query` | ✓（能力子集 = 7 工具所需：`quote.latest` `quote.batch` `chart.intraday` `instrument.search` `calendar.economic` `news.feed` `news.search`） | ✓（本实例登记表允许的任意能力） |
| `health` | ✓ | ✓ |
| `leaseMs`（需求租约） | ✗（忽略并按 0 处理） | ✓ 0..120000 |
| 配置写 / 凭据写 / 订阅推送 / 通知 | ✗ 不存在这些 action（协议层拒绝） | ✗ |

### 6.3 限流与计数

并发连接 ≤8（第 9 个连接立即 `busy` 应答后关闭）；每连接空闲 5s 定时器关（应答结算后 `clearTimeout` + `unref`）；快拒（`bad_frame` / `unauthorized` / `frame_too_large` / `busy`）各自计数，进 `health()` 的 `gateway` 诊断块。`unauthorized` 的应答带 `proof`（见上表「认证」行）；其余失败码的应答形状不变。

### 6.4 关闭顺序

单连接：应答写完 → `socket.end()` → `'close'` → 无 destroy 必要（一次性连接）。服务端关停（§5.4）：停 accept → 等在途应答 ≤500ms → 其余 destroy → 监听退场（§5.4：改名挪位 + 占位目录后 `server.close()`；被取代时不 close）→ 描述符 `released`（仅当仍是自己的）。任何阶段 owner 身份自证失败立即进入该序列。

## 7. 生命周期状态机

### 7.1 状态与转换

```
none ──(需求出现 + §5.2 参选胜)──────────────► owner
none ──(connect 现存 owner 成功)─────────────► peer
owner ─(§5.4 自证失守 / config off / deactivate)─► none（fence 后可转 peer）
peer ──(owner 连续失联 + 参选胜)─────────────► owner
peer ──(config off / deactivate)─────────────► none
```

### 7.2 `activate()` 步骤与耗时（总预算 10s，目标增量 P95 ≤100ms）

| 步 | 动作 | 上限 |
|---|---|---|
| 1 | 读 `market-config.json`（运行目录，一次文件读；D07′ 取代原 `settings.get()` RPC） | 100ms |
| 2 | 配置解析与校验（纯函数） | 10ms |
| 3 | `views.register` + `commands.register`（进激活事务） | 5ms |
| 4 | `slots.update`（入口 / 芯片可见性，按配置） | 5ms |
| 5 | 读 `owner.json` 存在性（可选，只影响状态标签；失败忽略） | 10ms |
| 6 | **不 require 引擎、不监听、不读凭据值**——惰性挂 `onDidOpen` / 首个 demand 回调 | — |
| 合计 | | **≤130ms**；任何一步异常 → 吞掉、记「模块禁用 + 原因」，继续 activate（不抛） |

引擎 `require("./market-engine.cjs")` 与 owner 选举发生在：`market_enabled===true` 且（芯片启用、视图 `onDidOpen` 或恢复的 demand 存在）首次触发时（MCP 第二道门已移除，ADR D34——引擎不再被该键触发）；选举全程异步，不占 activate 预算。

引擎每次启动与重选（`startEngine()`）先过端点预算判定（§3.8 第 3 步；Windows 的管道名恒放得下，§5.8）：
路径放不下就直接落 `none/failed/endpoint-too-long`，
不建目录、不参选；判定是纯计算，不重试、不占 I/O，下一次 demand 或配置变更到来时重新判定一次。

### 7.3 `deactivate()` 1s 内的同步序（目标 ≤300ms）

1. 摘除出口：停止 `view.notify`（实例集合清空由宿主 dispose 回调驱动）≤5ms；
2. `service.disable()`：`generation++`、全部 `AbortController.abort()`（同步）≤20ms；
3. 网关：停 accept → 在途应答 ≤500ms → 监听退场（§5.4：改名挪位 + 占位目录 → close；被取代时不 close）≤50ms 等待 + 同步发起；
4. 定时器清算单（§8.3）全部 clear ≤5ms；
5. `owner.json` 写 `state:"released"`（仅当描述符仍是自己的）≤50ms。
合计 ≤300ms « 1s；**不等待任何网络回包**。

### 7.4 事件驱动行为

| 事件 | 行为 |
|---|---|
| 视图打开（`onDidOpen`） | 确保 `market_enabled` 侧引擎已启动（惰性 require + 选举）；登记 demand `{subscriberId:instanceId+viewId, visibility:"visible", …}`；推首份快照 |
| 视图关闭（`onDidClose`） | `unsubscribe`；无其它需求 → 暂停采集（保留缓存）；**不** disable 模块（MCP/芯片可能是独立需求方） |
| 宿主失联（能力调用 `host-unavailable`） | 订阅暂停、缓存保留；扩展照常运行；重连后宿主自动重订能力（`pub:` §12.1），视图实例由 Renderer 按新代际重建 |
| 配置变更（D07′：监听运行目录 `market-config.json`，`fs.watch` 目录 + 轮询兜底；本进程写入仍即时 `applyConfig`，不等文件事件） | `applyConfig`：`market_enabled` false→走 §7.3 fence；凭据档变化只重置对应代际；（`market_mcp_enabled` 已随第二道门移除，ADR D34）|
| 清单变更（宿主要求计划重启） | 本模块无持久句柄需特殊处理；跟随宿主重启流程（`pub:` §12.1） |
| 扩展停用 / 释放（挂载层 `deactivate()`） | 引擎按 §7.3 停止；清定时器、退订需求、解除设置订阅，并释放 `market` 视图与 `open-market` 命令的注册句柄——停用或重载扩展后不留残余注册（`MC-EXT-08b` 锁定） |

### 7.5 peer 的只读代理与需求租约

- peer 不采集：视图 / MCP 的请求经网关 `query`（一次性）+ `leaseMs` 短租约（≤120s，视图打开期续租）。
- **无推送**：peer 页面数据靠租约期内的定时拉取（快照 TTL 对齐总纲 §6）；owner 变更 / 重启时 peer 收到 `stale_generation` → 重读描述符重握手。
- peer 的 `health()` 转发 owner 应答；owner 缺席 → `no_owner`。

## 8. 事件循环卫生与隔离（D15）

### 8.1 同步块上限

- 引擎内任何同步段 ≤50ms：GBK 解码按 ≤256KB 分片、`JSON.parse` 对 >1MB 响应改流式分片拼接、缓存淘汰批量 ≤64 条/片；分片间 `setImmediate` 让路。
- 禁止 `Atomics.wait` / 忙等（`repo:` extension-main.cjs:42 的 `sleepSync` 是旧模块先例，市场模块不得复制）。

### 8.2 异步解析

- 传输回调（`data` 事件）只做缓冲累积；解码 / 解析 / 归一化在 `abort` 检查点之后、`setImmediate` 分片里执行；
- 任何解析异常转 `MarketResult.error`（总纲 §7），不冒泡到宿主。

### 8.3 定时器归属与释放清单

| 定时器 | 归属 | 创建 | 释放 |
|---|---|---|---|
| 刷新排程（唯一 setTimeout 自续约） | services | 首个有效 demand | `disable()/dispose()`；回调结算后自续约，不叠加 |
| 网关连接空闲（5s） | gateway/每连接 | accept 时 | 应答结算即 clear + `unref()` |
| peer 探测（5s） / owner 自证（30s） | lifecycle | 进入对应状态 | 状态退出即 clear |
| 选举退避 | lifecycle | bind 失败 | 重试序列结束即 clear |

全部 `unref()`，`dispose()` 后零残留（总纲 §4.1 硬规则；`MC-LC` 用例断言）。

### 8.4 与 insights / context / usage 的隔离

1. **挂载边界**：activate 内每步 try/catch（§7.2），市场失败 → 模块禁用状态，不抛；
2. **惰性 require**：`market-engine.cjs` 只在首次需要时加载，加载失败（文件缺失 / 语法错）→ 状态 `disabled/reason=load_failed`，insights/context 不受影响（它们在各自事务里注册）；
3. **异常边界**：引擎导出的全部 Promise 入口自带 catch → `MarketResult`；引擎内部不注册 `process.on`（宿主已统一归因，`pub:` runtime.ts:112–119）；
4. **插槽吞错**：`slots.update` / `view.notify` 全部 try/catch（先例 extension-main.cjs:571–574）；
5. **资源上限**：内存载荷 ≤5MB、网关 ≤8 连接（总纲 §6），防止单模块耗尽共享进程；
6. **状态可见**：模块状态（`disabled/loading/owner/peer/failed` + 原因码）进视图 diagnostics 分节与 `health()`，排查不靠猜。

## 9. MCP 手动启用（D10）

### 9.1 宿主事实（已复核行号）

| 事实 | 位置 |
|---|---|
| 清单 server 的布尔 `enabled` 原样透传 | `pub:` apps/zcode-cli/packages/adapters/src/plugins/mcp.ts:204–217（`enabled: typeof server.enabled === "boolean" ? server.enabled : undefined`）；:57 为清单解析入口 |
| `enabled===false` → `disabled`（不起进程、不加 schema） | `pub:` apps/zcode-cli/packages/core/src/mcp/runtime/session.ts:45–55（`config.enabled === false \|\| config.servers?.[name]?.enabled === false \|\| status?.status === "disabled"`）；:70–71（「disabled by the user」文案）；:115–121（工具列表跳过 disabled） |
| spawn env 自动注入 | `pub:` mcp.ts:248–255——`ZCODE_PLUGIN_DATA: context.dataPath`、`ZCODE_PLUGIN_ROOT: context.loaded.rootPath`（另有 CLAUDE_* 别名与清单 env 合并）；:424–428——args/env/cwd 里 `${ZCODE_PLUGIN_DATA}` / `${ZCODE_PLUGIN_ROOT}` 占位解析 |
| 会话级生效 | server 由 CLI 在会话内拉起（`pub:` extension-host.md §12.1「扩展插件的 MCP 服务由 CLI 启动」）；启用 / 禁用 / 改配置 → **新会话**才体现 |

### 9.2 用户要做的步骤（发布说明原文素材）

1. 手动把**插件安装目录**里的 `.mcp.json` 中 `"market": { … "enabled": false }` 改为 `true`。宿主当前没有 per-server 的设置页开关（能力表与公开文档均无此能力），这是唯一的宿主侧启用方式。（2026-12-09 修订：`market` server 已整体删除，本节流程作废。）
3. 完全重启 ZCode（或至少新开会话）。`market_quote` 等 7 个只读工具出现；旧会话不出现、也不消失——schema 随会话固化。
4. 关闭：`.mcp.json` 关回 false，或行情总开关关闭。`.mcp.json` 关回 false 后旧会话的 schema 残留属宿主已知行为，工具调用会收到 `disabled` 错误或 `no_owner`（引擎关时），不会采集。

### 9.3 插件更新会还原 `.mcp.json`

宿主更新重物化插件目录（`plugin-updater.cjs` 覆盖包文件）→ `enabled:false` 被还原，需重新执行 §9.2 步骤 2。此成本在 README 与 Release 说明明示（MC-REL 文档断言）。`ZCODE_PLUGIN_DATA` 注入（§9.1）意味着 `market_mcp.py` **不需要**任何清单 env 配置即可拿到 dataPath（描述符 / auth 的读取路径）。（2026-12-09 修订：本节随 `market` server 删除而作废；`plugin-updater.cjs` 只覆盖不删除，用户插件目录里残留的旧 `market_mcp.py` 是无注册入口的惰性文件。）

### 9.4 门禁关系（2026-12-07 修订，ADR D34：引擎侧第二道门已移除）

| `.mcp.json` enabled | 行情总开关 | 结果 |
|---|---|---|
| false | 任意 | 无进程、无 schema（宿主层门） |
| true | 关 | 进程起、工具出现在 schema，但调用返回 `no_owner`，**永不触发采集** |
| true | 开 | 正常服务（只读、只查已登记源；`market_mcp_enabled` 键已删除，旧配置文件里的存量键被读取方忽略、写回原样保留） |

>（2026-12-09 修订：`market` server 与 `market_mcp.py` 已整体删除，本表与 §9.5 随之作废；网关 mcp 角色仅余协议面。）

### 9.5 未实测项（2026-12-09 修订：U6 随 market MCP 删除作废）

见 §10 U6：宿主 4.1.2 上 `enabled:false` 的实际行为、旧会话 schema 残留、`zcode-python` + `${ZCODE_PLUGIN_ROOT}` 对第二个 server 的解析。

## 10. 实机验证清单 U1–U6（隔离实例，S4 执行）

通用环境：按 `.zcode/rules/tests.md` §4 隔离实例配方启动第二实例（独立 HOME / `ZCODE_DATA_BASE_DIR`），`plugins.dirs`（或商店安装）指向本 PR 构建产物目录；不触碰日常实例与真实数据。每项先记录 App 版本与扩展进程 gen（扩展日志控制台）。

| # | 验什么 | 步骤 | 通过判据 | 失败处置 |
|---|---|---|---|---|
| U1 | 凭据写入 / 掩码 / 清除（D07′ 改版：Token 落扩展数据目录 `market/credential.json`） | 隔离实例装插件 → 行情视图设置页填金十 Token → 保存 → 再查看表单 → 清除 | 宿主 `plugin-secrets.json` 无该键；`<dataPath>/market/credential.json` 存在、权限 0600；表单只显示「已设置」；状态文件 `credentialSet` 为 true；清除后文件删除、`credentialSet` 翻 false | 任一步失败 → 凭据链降级：仅 session-only（内存持有，来源改为视图手动粘贴、不落盘），并在 D07′ 追加 ADR |
| U2 | 扩展进程 `net` 实听 + GBK + crypto | 隔离实例启用模块 → 打开市场视图 → 诊断分节读「环境自检」结果（引擎启动时执行一次：`TextDecoder("gbk").decode(内置样例)`、临时路径 `net.Server.listen/close`、`randomUUID()`、`timingSafeEqual`） | 四项自检全部 `ok` 且写进诊断；GBK 名称样例（黄金）解码正确；无新增 FATAL 日志 | UDS 监听失败 → 检查错误码；GBK 失败 → 维持 latin1 回退并在诊断标注（名称可能乱码，数值不受影响） |
| U3 | API 版本 / 图标白名单 / 插槽边界 | 观察 launcher 条目与芯片图标是否宿主白名单渲染（非通用插件图标）；芯片 text/tooltip 极端数据（超长名称）下不抛诊断错 | 图标正常；诊断无 `invalid-input` 计数；40/200 截断生效 | 图标回退 → 换白名单内名字（D12 不放宽）；边界抛错 → 修拼装规则 |
| U4 | 双实例 owner 竞争 | 两个隔离实例同 HOME 数据目录（同一 `<dataPath>`）各启用模块 → 读两实例诊断的 `owner` 状态 → 杀掉 owner 实例 → 观察 peer 接管 | 任意时刻恰一个 `owner`；接管后描述符 `generation+1`、`instanceId` 更新；胜者 bind 前无需删任何存活 socket（日志无 unlink 存活记录）；失去方 30s 自证触发同步停止 | 出现双 owner 或接管失败 → D04 降级评估 loopback+CSPRNG（需新 ADR） |
| U5 | startDraft 行为 | 输入框先打一段未发送文本 → 视图对一条快讯点「AI 解读」→ 点「仍然新建草稿」→ 检查新草稿内容 / 已有草稿与输入框 → 构造 >4000 文本再点 | 点「AI 解读」后输入框不变、出现替换提示与「复制 / 仍然新建」两个出口；点「仍然新建草稿」后新草稿预填 §4.7 文本（≤4000）、未发送、未新建会话；超长被截断带 `[已截断]`；失败时页面出现「复制」按钮 | 行为不符 → 以实机为准修 §4.7 并同步总纲与 UI 分册 |
| U6 | MCP 手动启用（ADR D34 后单门） | 按 §9.2 启用 `.mcp.json` → 新会话确认 7 工具 → 关行情总开关再调 `market_quote` | 新会话 7 工具出现；旧会话不出现；总开关关 → `no_owner`；全程无采集请求（诊断计数为 0）（2026-12-09 修订：本项作废——market MCP 已删除） | 4.1.2 行为与文档不符 → 以实机为准修 §9 并与总纲对齐 |

**U5 实机结论（ZCode 4.1.2 · macOS ARM64 · 隔离实例，2026-12-04；快讯用实验副本里的固定夹具，真实数据源未准入）**

| 判据 | 结果 | 实测 |
|---|---|---|
| 新草稿预填 §4.7 文本 | ✓（修复后要点「仍然新建草稿」） | 输入框出现「行情解读请求 + 引用块 + 结尾要求」，单条约 170 字符（实测 169 与 174 字符，上限 4000） |
| 未发送、未新建会话 | ✓ | 任务列表仍为空，请求表 0 行，文本留在输入框 |
| 每次确认恰好一次 `startDraft` | ✓ | 确认之前宿主日志 0 条；点「仍然新建草稿」后恰好一条 `workbench.startDraft requested … acked ok=true` |
| 已有输入框内容不变 | **✗（修复前）→ ✓（修复后，确认之前）** | 修复前：事先打在输入框里的未发送文本被整体替换，HOME 里任何文件都找不回；公开文档的「不覆盖」与实机不符。修复后：点「AI 解读」只出提示与两个出口，输入框不变；只有「仍然新建草稿」才替换 |
| 引用行时间可读 | **✗（修复前）→ ✓（修复后）** | 修复前草稿里写的是原始毫秒数 `1796379357725`；修复后是 `2026-12-04T11:25Z` |
| 引用块不被伪造的结束标记逃逸 | ✓ | 第二条夹具标题里的 `【引用块结束】` 在草稿里被中和成 `［引用块结束］`，真正的结束标记恰好一行，注入的指令文本留在 `> ` 引用行里 |
| 超长截断带 `[已截断]` | 未验 | 页面每次只带一条快讯（单条 ≤ 约 220 字符），够不到 4000 上限；截断由 MC-EXT-06b 的组装纯函数用例覆盖 |
| 「已有会话」视图下的行为 | 未验 | 隔离实例没有模型，起不了会话；只验了新任务页 |

宿主侧事实（不是缺陷，不改代码）：确认新建成功后，宿主把焦点交回输入框并收起侧栏视图——视图的 frame 还活着但
不可见。要为另一条快讯再建草稿，需要重新打开视图。

处置：按本表修 §3.7 / §4.7 并同步总纲 §5.7 与 UI 分册；是否干脆去掉「确认后新建」只留复制，待维护者决定。

**2026-12-07 追记**：AI 解读功能整体移除，上述待决事项随之了结；U5 行与本表保留为宿主 `startDraft`
行为的历史证据（该宿主事实对任何未来要用草稿能力的功能仍然有效）。

## 11. 升级与回滚

| 场景 | 行为 |
|---|---|
| 旧配置升级（无任何 `market_*` 键） | 全部取默认：`market_enabled=false` → 模块关闭；不迁移、不猜测旧字段（未知键忽略，总纲 §4.4） |
| 宿主插件设置里的旧行情值（D07′ 升级） | 不再读取、不迁移：留在宿主配置里无害；要在状态条设置面板「市场行情」分区重新打开；主进程是冷文件，升级后完全退出并重启 ZCode（`specs/market-settings-panel.md` §6） |
| 关闭总开关 | `disable()` fence（§7.3）：0 上游请求、0 排程、0 订阅；launcher 条目 `visible:false`、芯片不设 `text`；`open-market` 命令仍可用（总纲 §4.5）；自选与偏好保留在运行目录 `market-config.json`（D07′） |
| 回滚版本 | 常规 revert PR（不 reset main）；旧版本无行情代码即无采集；新版本写下的 `<dataPath>/market/` 文件对旧版本是惰性残留，不构成行为 |
| 卸载 | 清 `<dataPath>/market/` 下 `owner.json`、`auth`、凭据 `credential.json`、端点文件 `gw.sock` / `m.s`（仅当无监听者，§5.4 保证）与本地计数；不动 `dataPath` 其它文件；运行目录 `market-config.json` / `market-status.json` 不在卸载清单里，残留无害（重装读回，D07′） |
| 热更边界（D11） | `market-engine.cjs` / `extension-view-market.js` 更新后：扩展宿主下次启动生效；发布说明写明「更新后请『重新加载扩展』或重启 ZCode」（2026-12-09 修订：`market_mcp.py` 已整体删除） |

## 12. 与总纲的偏差申报（无冲突，仅提示）

1. 总纲 §4.4 的 `enum` 类型标注：宿主 schema 仅 `string/number/boolean/directory/file`（§3.5），分册按总纲尾注降级为 string + 扩展侧值域校验（§3.6）；总纲表格措辞是否同步由维护者定。
2. 总纲 §4.4「schema 校验失败时整份配置不生效并保持关闭」：分册按字面实现为「结构损坏的 JSON 键 → 该键回默认且该功能关闭，其余键不受影响」与「宿主层类型校验失败 → `settings.update` 抛错（该次写入不生效）」两层（后者是 D07′ 前的宿主通道；现在行情键不经宿主，非法值由扩展归一化回默认并记诊断）；若维护者意图是前者也整份关闭，需改总纲后再收紧。
3. jin10 参考清单的 `placeholder` 字段不在宿主 strict schema（§3.5），本插件清单不使用——不涉及总纲。
