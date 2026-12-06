# 会话资源中心（Session Assets V1）· 总纲与冻结接口

> **状态：Phase 0 实证完成，规格冻结；数据层已实现，唤起与绑定按[唤起分册](session-assets-invoke.md)落地，
> 界面、安全与性能分册随后续阶段补充。** 宿主事实与证据记号见
> [specs/session-assets-host-facts.md](session-assets-host-facts.md)；阶段原始证据（命令、行号、原始输出、计数）按
> `specs/raxbox-foundation.md` ADR-0003 留在仓库外，不入库。**右键入口在 P2 真机复验通过之前不得对用户启用。**
>
> 本文是跨模块契约的唯一真值。后续分册（数据、唤起、界面、安全与性能）在各阶段随实现补充，与本文冲突时以本文为准。
>
> 契约来源优先级（工作包 `raxbox-session-assets-goal`）：`GOAL.md` > `specs/03-security-performance.md` >
> `specs/02-architecture.md` > `specs/01-product.md` > `specs/04-ui.md` > 原型 HTML 与设计图。仓库 `AGENTS.md` 与
> scoped rules 更严时从仓库。原型里的文件、会话、数量全是示例，不进生产。

## 1. 范围

**V1 交付**：在宿主侧栏的项目菜单与任务菜单各加一项入口，打开原生扩展视图「会话资源中心」，只读地列出**该范围**内
会话真实产生过的文件资源（用户上传 / 粘贴的附件，可选显示提示词里的文件引用），支持筛选、网格 / 列表 /
时间线、详情、图片与文本预览、打开 / 定位 / 另存为 / 打开来源会话。新标签页启动器保留一个手动选择范围的原生入口。

**不在 V1**：远程 Host 的内容、消息级定位、批量导出、收藏、图片比较、重新添加附件、全文检索、项目目录扫描、
工具产出图片的收集（见 SA-05）、读取引用文件当前内容做预览（见 §6）、
多窗口定向打开（见 SA-09）。不改 `usage_mcp.py` 的现有工具契约，不改旧 `ext-open-request.json` 协议的语义，
不注册模型可调的 MCP 工具。

## 2. 决策记录（ADR 索引）

| 编号 | 决策 | 否决的备选与原因 |
|---|---|---|
| SA-01 | **目标传递 = 实例绑定握手**，不依赖 `ctx.views.open` 的参数。渲染端在安装版只取 `viewId`，scope 仅写日志（R01 成立）；因此目标是「扩展进程把某个视图实例绑到某个请求」，而不是「把 scope 传给视图」 | 给 `views.open` 臆造参数（宿主 schema 不接受）；会话作用域视图（实例 scope 实际来自渲染端焦点窗格，不是调用参数）；文件 `input`（只支持 `file.viewer`） |
| SA-02 | **归属权威 = 原生 sessions 门面**：`listProjects` / `listSessions({project, archived:"include"})`（游标翻页）/ `readSession({view:"summary"})`，外加成员级反向归属校验。V1 不做 tasks-index 回退：门面不可用即「不支持此版本」，不绕过授权 | 读 tasks-index 当权威（与门面双权威会漂移，且等于绕过授权拒绝/撤销）；按 cwd、项目名、活动会话、UI 文本推断（GOAL 禁止） |
| SA-03 | **FilePart 事实 = 本地 CLI SQLite 只读**：门面的 `messages` 视图只有文本、`readRows` 无 FilePart 结构。数据层只对门面给出的**显式会话 id 集合**读 `part`，逐行在 Python 侧解析，按列名取值并先做 `PRAGMA table_info` 能力校验 | 从消息文本里猜路径（GOAL 禁止追溯 shell 文本）；扫描项目目录；SQL `json_extract` 过滤（一行坏 JSON 让整条查询报错）；`SELECT *` 位置取值（不同安装的 `tasks` 列顺序不同） |
| SA-04 | **归档口径 = 门面 `archived`（宿主索引）**，默认含归档、可筛选；删除的会话被门面排除；子代理会话只经 CLI 库 `session.parent_id` 父链聚合（父在授权集合内才纳入），不进独立列表 | 用 CLI `session.time_archived` 当归档（实测不构成宿主归档）；把子代理当独立任务列出 |
| SA-05 | **默认集合 = artifact 附件与内嵌附件**（上传、粘贴、无 artifact 存储时内嵌 data URL 的附件），文件引用可选，工具产出暂不纳入。实证：真库的 FilePart 全部在用户提示消息里；工具产出的图片留在工具输出的引用中，不是 FilePart | 把 inline / local_ref 当默认资源（只是引用，原文件可变）；按文本或工具输出猜产出（GOAL 禁止） |
| SA-06 | **单一 app 作用域视图 `session-assets`**（项目 / 会话两种范围共用一个页面，由绑定决定）+ `sidePane.launcher` 一条手动入口。不加 `nav.primary`；旧视图与旧入口不动 | 两个 viewId（同一窗口同一时间只能各开一个标签，仍然需要绑定，徒增状态）；会话作用域视图（SA-01） |
| SA-07 | **菜单注入沿用「在 Finder 中打开」先例**：捕获阶段记录被右键的行、克隆原生项并剥掉宿主身份属性、testid / 结构签名锚点、键盘桥。项目菜单锚在 `virtual-project-worktrees` 之后、`virtual-project-edit` 之前；任务菜单锚在「前往配置」项之后、「查看调用轨迹」之前，锚点 = 多语言 i18n 文案表 + 结构签名。锚点缺失、来源行无效或宿主版本不识别时**不注入** | 按中文文案匹配（违反产品规格，且多语言下失效）；修改宿主菜单数据（无接口）；下标定位（多根项目条目数可变） |
| SA-08 | **文件动作执行面 = 主进程**：扩展进程校验资源与代际后写一次性动作票据文件，主进程经按启停管理的票据目录监听赎回（无定时器），再次校验定位符后用 Electron `shell` / `dialog` 执行，结果经扩展进程的 `view.notify` 回到页面。票据与路径不进页面，也不经浮层 | 扩展进程 `execFile` 打开（无保存对话框，且是命令拼接面）；页面把票据经 `postMessage` 交给浮层（沙箱页的 `window.parent` 不是宿主页，实测不可达）；主进程常驻轮询票据（新增永久轮询） |
| SA-09 | **多窗口 fail-closed**：主进程在入口点击时与回执投递前各按主桥既有的主窗口判定统计一次受信主窗口数，多于 1 时拒绝 `assets-open`（已落盘的改回 `multi_window` 并补写撤销请求）并提示改用启动器手动入口。绑定结果由浮层按「主进程读回的应答 + DOM 实例 id」复核，不一致即判未验证 | 用最后点击、FIFO、到达顺序或 focus 猜实例（GOAL 禁止）；宣称多窗口通过（宿主为单主窗口产品，无法实机证明） |
| SA-10 | **常驻查询 worker 归扩展进程**：`assets_query.py serve`（stdio JSON 行），首次绑定查询时惰性启动，无绑定实例且空闲超时后退出，停用即终止。复用 `pythonCandidates` 候选链与 `zusage.zcode_db_path`（库路径三端镜像的一端，含配置显式覆盖） | 每次工具调用起一个进程（无内存索引，翻页 / 预览重复全扫）；worker 归主进程（权威在扩展进程，要多一条跨进程通道）；写入磁盘缓存（派生数据落盘，带来失效与清理问题） |
| SA-11 | **缩略图在页面侧生成**：worker 先按文件头核对像素预算再返回有界原始字节，页面用 `createImageBitmap` + canvas 缩放并做内存 LRU；SVG / HTML 不解码为图片。P4 实测传输成本后可改主进程 `nativeImage`，但不得引入依赖 | 服务端缩放（Python 标准库与扩展进程都没有图像解码器）；引入 Pillow / sharp 等依赖；页面解码后才知像素（解码期内存已花掉） |
| SA-12 | **关闭即零足迹**：`session_assets_enabled` 缺省值在 P5 按验收结论冻结，P2–P4 期间缺省关。关闭、宿主不支持、授权被拒或零补丁模式下不注入菜单、不挂行捕获监听器、不启动 worker、不建目录监听、不写任何文件；启动器入口只在扩展原生可用时出现，并以未绑定态打开 | 常驻索引（产品规格要求未打开时 0 扫描）；关闭时仍写状态文件（违反零补丁模式约束） |
| SA-13 | **分发**：新文件只落插件顶层（`extension-assets.cjs`、`extension-view-assets.js`、`assets_query.py`），按 `extension-main.cjs` 先例登记为插件目录直跑的扩展模块，不进运行目录清单与冷 / 热清单；浮层分片 `src/overlay/05-session-assets-menu.js`；主桥只加一个受校验的 `assets-open` 动作（受理、落盘、有界等待应答并回执）与一个票据目录监听（`inject-main.cjs` 是冷文件，变更需完全重启）。回滚 = 关开关或撤销本功能 PR，不改任何宿主数据 | 放子目录或 `.html`（旧版解包器只放行顶层 `.py/.cjs/.js`）；进 `FILES`（会被独立安装转发）；新增 MCP 工具（模型可调，违背只读与最小权限） |

## 3. 模块地图与归属

| 路径 | 职责 | 阶段 |
|---|---|---|
| `plugins/zcode-token-usage-statusbar/assets_query.py` | 只读数据层：范围登记、FilePart 归类、去重、keyset 分页、artifact 解析、内容读取（标准库，Python 3.8+） | P1 |
| `plugins/zcode-token-usage-statusbar/extension-assets.cjs` | 挂载模块：视图注册、按实例绑定、门面权威校验、请求 / 应答 / 票据 / 结果文件、worker 生命周期、动作账本 | P2 |
| `plugins/zcode-token-usage-statusbar/extension-view-assets.js` | 原生视图页面（内容是自包含 HTML）：状态、网格 / 列表 / 时间线、筛选、详情、预览、页面侧缩略图 | P3 |
| `plugins/zcode-token-usage-statusbar/extension-main.cjs` | 只加一小段挂钩：激活事务内惰性 `require` 挂载模块并共享运行目录事件源，失败吞掉 | P2 |
| `src/overlay/05-session-assets-menu.js` | 渲染端入口：行身份捕获、菜单注入、键盘桥、`assets-open` 请求与回执复核 | P2 |
| `inject-main.cjs` | `assets-open`（来源校验、窗口计数、请求落盘、有界等待应答并回执）与票据目录监听（赎回、再校验、执行、写结果） | P2 / P4 |
| `tests/test_assets_*.py`、`tests/extension-assets.test.cjs`、`tests/extension-view-assets.test.cjs`、`tests/overlay-assets-menu.test.cjs`、`tests/assets-*.test.cjs` | 离线回归（名称以实际创建为准） | P1–P4 |
| `tests/helpers/session_assets_fixture.py` | 匿名合成夹具生成器（镜像真库 DDL 与 artifact 目录布局） | P0 |
| `specs/session-assets*.md` | 本组规格 | P0 起 |

共享入口、两份 manifest、分发清单只由主 Agent 串行整合。

## 4. 身份与归属模型（冻结）

- **Host**：V1 只支持 `zcode`，且只支持本机 Host（`hostId = "local"`）。其它 Host 或带远端身份的行一律「不支持」。
  本功能不是用量数据源：不注册、不扩展 [RaxBox Foundation](raxbox-foundation.md) 的 host registry，也不另造宿主判定或
  能力表；库路径与只读连接照 `zusage` 的既有只读入口（见 §9），WorkBuddy 宿主一律「不支持」。
- **项目身份** `{hostId, projectId}`；**会话身份** `{hostId, sessionId, workspaceKey}`，其中 `workspaceKey` 是宿主的工作区键
  （本机任务 = 工作目录，远端任务 = 工作区身份）。canonical 序列化用按键排序的 JSON，**不用分隔符拼字符串**。
- **Scope** 是结构化元组：项目范围 `{kind:"project", host, hostId, projectId}`；会话范围
  `{kind:"session", host, hostId, sessionId, workspaceKey}`。
- **行捕获**（渲染端）：document 捕获阶段的 `contextmenu` 与鼠标右键 / 触控 / 笔的 `pointerdown` 记录来源行，有效期与
  「在 Finder 中打开」同款，用一次即清，任何无关指针按下或导航即作废。
  - 项目行：来源必须在 `section[data-project-id][data-project-host="local"]` 内；非本机 Host 不注入。
  - 任务行：`[data-testid="task-item-<taskId>"][data-task-item-key]`，标签名不限（按分组视图里分组内的行是 `div`，
    其余视图是 `li`）。`taskId` 取 testid 后缀并必须符合会话 id 形状。工作区键只是**声明**，取自
    `data-task-item-key`，有两种形态：普通行是 `<workspaceKey>:<taskId>`（分隔符取**最后一个冒号**：工作区键是原样的
    工作目录或远端身份、自身可以含冒号，而会话 id 的形状里没有冒号）；按分组视图分组内的行同时带
    `data-grouped-task-key`，两个属性值相同，且是 `encodeURIComponent(<workspaceKey> + "\u0000" + <taskId>)`——
    先核对两属性相等，再用 `decodeURIComponent` 解码一次（解码失败即拒），解码值必须以 `"\u0000<taskId>"` 结尾且
    不含第二个 NUL。两种形态得到的 `workspaceKey` 都要经权威校验。置顶 / 最近更新 / 未读列表里的行不在项目
    section 内，**项目归属不得从 DOM 祖先推断**。
- **权威校验**（扩展进程，每个请求一次；见 SA-02）：
  1. 项目范围：`listProjects` 中必须存在同一 `projectId` 的本机项目；成员 = `listSessions({project, archived:"include"})`
     翻完所有游标页，得到显式会话集合（`sessionId`、`workspacePath`、`archived`、`title`、`status`、`updatedAt`）。
     **成员级反向校验**：每个成员自带的 `session.project.projectId` 必须等于请求的 `projectId`、`session.kind` 必须是
     本机 `app`，否则剔除该成员并把范围标 `partial`——同一目录下的两个项目不得看到对方的会话。成员数或成帧字节数超过
     数据层的上限（[数据分册](session-assets-data.md) §4）时截断并标 `partial`。
  2. 会话范围：`readSession({sessionId, view:"summary"})` 必须成功（未知会话宿主回 `forbidden`）；其
     `summary.session.workspacePath`（经同一工作区键规则）必须等于行捕获的 `workspaceKey`，否则 `scope_mismatch`。
     门面的 `summary.session` 只有 `workspacePath`、没有工作区身份字段：V1 只支持本机 Host，本机会话的工作区键
     就是 `workspacePath`（宿主在身份为空时同样取工作目录）。
     所属项目取 `summary.session.project`，为空表示「未归属项目」，只用于展示与「项目 → 会话」切换。
  3. 两种范围都要求门面返回的是本机 `app` 会话；远端来源一律 `remote_unsupported`。
- **子代理**：仅经 CLI 库 `session.parent_id` 父链聚合——父会话在授权集合内才纳入，逐级校验，带环与深度上限；
  作为会话的 `agentRole` 保留，不覆盖来源字段。fork 是独立任务，按其自身归属进入成员列表。CLI 库的 `session.project_id`
  只是目录 slug，**数据层不得把它当归属权威**。
- **授权**：门面读需要 `sessions.read`，由插件既有的 `sessions.write` 授权覆盖。未授权、被拒或被撤销时整体
  `permission-denied`：清空绑定、缓存与页面数据，不读取 CLI 库，不以本机替代数据充数。申请授权只在用户显式点击时发起。

## 5. 唤起与绑定协议（冻结）

参与方：渲染端浮层 → 主进程主桥 → 扩展进程 → 视图页面。渲染端入口、主桥动作与扩展进程挂载模块的细则见
[唤起分册](session-assets-invoke.md)；与本文冲突时以本文为准。

**载体**（全部是既有机制，锚点见宿主事实 §9；不新增任何跨进程通道）：

| 方向 | 载体 |
|---|---|
| 浮层 → 主进程 | 主桥既有的插件请求队列，按动作白名单分发 |
| 主进程 → 浮层 | 请求结果回执与状态推送（主进程在受信窗口内执行脚本调用浮层登记的回调） |
| 主进程 ↔ 扩展进程 | 运行目录根下的瞬态文件（原子写入）。扩展侧复用既有的运行目录 `fs.watch` 与 10 秒兜底节拍；主侧处理请求时按既有先例有界等待应答，并按启停管理一个目录监听 |
| 扩展进程 ↔ 页面 | 视图工具（每次调用自带 `call.view`）与 `view.notify` → 页面的订阅回调 |
| 宿主页 ↔ 页面 | **没有通道**：视图页在独立的 webview 沙箱里，它的 `window.parent` 是它自己，`postMessage` 到不了宿主页。页面不向浮层或主进程发消息，浮层与主进程也不向页面注入脚本 |

**信任模型**：请求、应答、票据都是运行目录下的明文 JSON 文件，**不承担鉴权**——同一用户账号下的其它进程本就能直接读到
这些数据，不在威胁模型内。真正起作用的边界只有四道：(1) 主桥请求的发送方校验，只有受信主窗口能发起；(2) 扩展进程
对每个请求重做 §4 的权威校验——伪造的请求最多打开一个用户本来就能从启动器手动打开的范围；(3) 文件动作执行前
主进程对定位符的再校验；(4) 渲染端的实例复核，它发现的是「错配」，不是「伪造」。

1. **发起**：菜单项被激活时，浮层把捕获到的 Scope 经主桥动作 `assets-open` 发给主进程，附上浮层自己的本地序号。主进程用
   既有的主窗口判定与可信来源门校验发送方（主窗口 + 宿主本地页 + 主框架）、Scope 形状与长度，并在受信主窗口多于一个时
   以 `multi_window` 拒绝（SA-09）。
2. **请求记录**（主 → 扩展）：`<运行目录>/assets-req-<seq>-<requestId>.json`，原子写入，内容为
   `{v, requestId, seq, createdAt, ttlMs, windowKey, scope}`；`scope` 是 Scope 对象，或 `null`——`null` 只用于
   第 8 步的撤销请求，撤销请求另带 `revokeOf`（被撤销请求的 `requestId`）。`requestId` 是 128 位以上高熵随机；`seq` 是主进程单调递增的
   序号；`windowKey` 是主进程内存里为每个受信主窗口维护的归并键，只用于同窗归并，不作信任锚。单条 ≤4 KiB、TTL 15 s；
   这类文件最多 32 个——满了先删已过期或已有应答的，仍满则回 `busy`。文件落在运行目录根下，因为两侧既有的监听都只看
   这一层。主进程同一批取到的多个 `assets-open` 里，同一窗口只落盘最新的一个，其余就地回 `superseded`。
   不覆盖旧 `ext-open-request.json`。
3. **接收**（扩展进程）：复用运行目录既有的 `fs.watch` 与周期轮询兜底（不新增周期定时器），每次处理时读取全部未处理的
   请求并按 `seq` 排序；同一 `windowKey` 只处理最新的一条，其余直接写 `superseded`、不打开。过期即删，不写应答。
   撤销请求（`scope` 为 `null`）不做权威校验、不打开视图：只释放 `requestId` 等于 `revokeOf` 的那个绑定
   （同第 6 步的换绑清理，代际自增并 `view.notify`）；该窗口之后建立的其它绑定不受影响，没有匹配的绑定则忽略。
   不写应答。
   实例是否存活只以宿主的 `onDidOpen` / `onDidClose` 事件为准，不猜标签状态。
4. **权威校验**：§4。失败写 `failed` 与错误码，不打开视图。
5. **打开或重绑**：
   - 该视图当前没有存活实例：`ctx.views.open("session-assets", "app")`；随后的 `onDidOpen(view)` 绑定到**此刻该窗口
     最新的请求**（打开在途时又来了新请求，以新请求为准）；没有这样的请求则实例保持未绑定。
   - 已有且只有一个存活实例：不再收到 `onDidOpen`（宿主复用标签），由扩展直接重绑该实例，代际自增并用
     `view.notify` 通知页面重新取快照。
   - 存活实例多于一个：`ambiguous_instance`，不猜。
   - 已知取舍：打开请求在途期间，即使用户恰好从启动器打开了同一视图，这个唯一的实例也绑定到该请求；页面显著显示
     当前范围并提供切换。
   - 无论走哪条分支，绑定落定时把该窗口其余尚未应答的请求（撤销请求除外）一并写 `superseded`——含打开在途期间
     被新请求抢走绑定的那条，不让它们等到超时。
6. **绑定状态**：每个实例保存 `{requestId, instanceId, windowKey, scope, generation, grantRevision, membershipRevision,
   boundAt}`。页面每次工具调用都由宿主带上 `call.view`（与渲染端 DOM 的 `data-extension-view-instance` 同一个 id），
   扩展据此取绑定——**页面无法指定或覆盖 scope**。换绑先取消在途查询、清空旧对象与旧 ID，再代际自增；只接受同代际
   回包。归属变化与授权撤销都会使缓存与 ID 失效。
7. **应答**（扩展 → 主）：绑定落定后写 `<运行目录>/assets-ack-<requestId>.json`，
   `{v, requestId, state, instanceId?, error?, at}`，状态 `bound` / `failed` / `superseded`。应答是一次性的最终记录：
   写出后不再改写，主进程读到即删。
8. **回执**（主 → 浮层）：主进程处理 `assets-open` 时，落盘后有界等待该请求的应答（≤5 s、50 ms 节拍的短轮询，
   不阻止事件循环、结算即清理；到期前再做一次同步读取兜底），把校验过的应答内容作为这个请求的结果回给发起窗口；
   等不到回 `timeout`。浮层不发第二次请求，也不轮询。**投递前再数一次受信主窗口**：多于 1 个时不投递
   `bound`，以 `multi_window` 作为该请求的结果，并为该窗口补写一条撤销请求，让扩展进程释放这次绑定。
9. **复核**（渲染端）：浮层只认本窗口最新一次发起（本地序号）的结果，更早的在途请求在本地作废，迟到的旧回执一律
   忽略。确认需要两条同时成立：回执为 `bound`；DOM 中本视图（按 `data-extension-view-id` 定位）恰好一个窗格，且它的
   `data-extension-view-instance` 等于回执的 `instanceId`。宿主先触发 `onDidOpen`、随后才由渲染端把实例属性写进 DOM
   （相隔几毫秒到二十毫秒量级），所以 DOM 核对在收到 `bound` 后的有界窗口内（≤2 s）重试，仍不等即
   `binding_unverified`，提示从启动器手动打开。
10. **生命周期**：标签关闭 → `onDidClose` → 释放绑定、取消 worker 任务；扩展进程换代 → 全部实例失效（宿主行为）；
    重启后磁盘上残留的请求一律过期，不重放（两侧都按各自的启动时刻丢弃更早的文件）。
11. **清理与容量**：四族文件都是瞬态的，全部原子写入（同目录临时文件 + 改名）。有效期与容量：请求 15 秒、最多 32 个；
    应答、票据、结果各 60 秒、各最多 64 个（应答的等待方最多等 5 秒，票据与结果由读取方在下一个节拍取回）。
    应答与结果文件由读取方读到即删；没被读走的（对端已超时或已退出）由读取方在自己的既有节拍里顺带清理——主进程在
    每次处理 `assets-open` 与每次票据监听回调时清理过期的应答与票据，扩展进程在每次运行目录事件与周期节拍时清理
    过期的请求与结果。容量满时只逐出已过有效期的文件；未过期的已满说明读取方失联，写入方停止写出并让对应操作回
    `busy`，不逐出未过期的文件。未被取回的结果由扩展进程在动作账本里按 `expired` 收口。两侧启动时各自删除全部
    上一代留下的四族文件。不为此新增定时器。

## 6. 数据契约（冻结）

**来源白名单**：只有 `part` 里 `type = "file"` 的结构化事实能进入资源集合。默认集合 = `storageKind` 为 `artifact` 的附件，
以及内嵌完整内容的附件（无 artifact 存储时宿主把 data URL 直接写进 part，或把小文本全文写进 part）。提示词里的文件引用
（带 `source` 的 inline、`local_ref`）属于「引用」，需用户显式打开「显示文件引用」才列出。工具产出的图片不是 FilePart，
在拿到结构化证据之前**不进入任何集合**。查询只选 `type = "file"` 的 part 行：同消息的其它 part（正文、推理、工具调用
与结果）不读、不解析；不扫描项目目录，不解析消息文本，不按 `model_usage` 推断附件。内嵌在 part 里的文本（附件全文或
宿主内嵌的预览文本）只在用户显式打开预览时经 `assets_preview` 有界返回页面，不写日志、不落盘、不交给模型。

**V1 不读取任何引用文件的当前内容**：引用的预览只用宿主内嵌在 part 里的预览文本；对引用指向的路径只做存在性与
改动核对（不读内容），且只在用户显式选择「查看当前文件」的动作里发生。

**来源**由结构化字段推出：用户消息里的 artifact 且带 `filename` 与 `source` 为 `upload`，不带为 `paste`；内嵌附件为
`upload`；文件引用为 `reference`；其余一律 `unknown`，不编造。fork 会话继承自父会话的消息带宿主的 `forkOrigin` 元数据，
这类引用标 `inherited`，UI 显示「继承自父会话」。子代理身份放 `agentRole`，不覆盖来源。

**实体键（去重）**：

| 形态 | 实体键 | 完整性 |
|---|---|---|
| artifact 且带 `sha256` | 该哈希（宿主记录的**原文件**哈希；图片可能已被宿主缩放后保存，所以它不代表保存副本的字节） | `snapshot`（宿主保存的副本，可能已缩放） |
| artifact 无哈希 | artifact URI 里的会话 id + artifact id | `snapshot` |
| 内嵌 data URL / 内嵌全文附件 | 解码后内容的哈希 | `snapshot` |
| 文件引用（inline 带 `source`、local_ref） | 规范化绝对路径的哈希；预览文本只是附带信息，不参与合并 | `mutable`，不冒充历史原件 |

同名不同哈希不合并；同哈希不同路径合并为一个实体、保留全部引用与可用副本；不同 scope 之间永不合并，也看不到彼此的引用。
归类的判定顺序、实体键的精确形状与可用性判定见[数据分册](session-assets-data.md) §5.4、§5.7。

**Asset**（页面可见投影，不含任何路径）：
`{assetId, type, name, mime?, sizeBytes?, contentHash?, storageKind, source, integrity, availability, availabilityReason?,
dimensions?, originalDimensions?, resized?, firstSeenAt, lastSeenAt, referenceCount, hasContent, sessionId?, sessionTitle?}`。

- `sessionId` / `sessionTitle`（界面分册 §5 的加性字段）：选中引用所属的根成员，只用于界面上的「主会话」展示与
  时间线分组；不是归属权威，同一条资源的其余引用只在引用列表里出现。
- `type` 互斥：`image / document / spreadsheet / archive / code / media / web / presentation / other`（先按 mime，再按扩展名表，
  都不中为 `other`）。`storageKind`：`artifact / inline / local-ref / unknown`。
- `name` 取安全 basename 或附件的 `filename`，缺失时用可识别占位（如 `image-<part 短 id>.png`），不含目录。
- `sizeBytes` 未知时缺省，不写 0；`availability` 见 §8。声明 mime 是 `image/*` 这类泛型时，以 data URL 头与魔数定出的具体类型为准。

**AssetReference**：`{refId, assetId, sessionId, sessionTitle, archived, source, agentRole?, inherited?, messageId?, partId,
time, evidenceKind: captured | reference, availability, availabilityReason?}`。`source`：`upload / paste / reference / unknown`；
Asset 的 `source` 与其它展示字段取自实体「可用性最好的那个引用」，`hasContent` 按全部引用算。

**定位符**（路径、artifact URI）只存在于 worker 与扩展进程内存，不进任何列表、详情或页面；`assetId` / `refId` 是
以进程随机密钥对「代际 + 实体键」做 HMAC 得到的不透明 ID。不变量：代际全局单调递增，一个代际只属于一个绑定——
所以换绑后旧 ID 必然失效，跨范围或跨代际猜测得到 `stale_generation`。

**分页与增量**：后端产生稳定游标——列表与引用页是 keyset（全序位置），绑定筛选、排序与代际并被 worker 进程密钥签名；
不绑修订号（修订号在扫描期间每片都变，绑了游标就翻不下去），成员页的游标另绑定成员清单的指纹。排序键末尾附实体键保证
全序；筛选先于分页；筛选结果计数与全范围计数分开。扫描中的集合报 `partial` 与「已发现 N」，不报 0；刷新经 `view.notify`
通知，页面不自行轮询。worker 与扩展进程之间的协议、归类矩阵、内容读取口径见[数据分册](session-assets-data.md)。

## 7. 视图工具接口（冻结）

工具只对本页面可调用（宿主按实例路由），不注册成模型工具。除列出的字段外一律拒绝；`generation` 由页面回显，
与绑定代际不等即 `stale_generation`。传输上限：元数据页 ≤256 KiB，缩略图源字节 ≤2 MiB（这是送到页面的原图上限；
页面侧缩放后的成品缩略图 ≤128 KiB 是另一个度量），`assets_preview` 的文本（`mode: "text"`）≤64 KiB、原图字节（`mode: "image"`）≤20 MiB。

| 工具 | 入参 | 出参 |
|---|---|---|
| `assets_snapshot` | `{}` | `status`、`scope`（kind、展示标签，另有两个加性字段：成员会话数 `sessions` 与清单是否取全 `membersComplete`）、`generation`、`capabilities`、`progress`、`counts`；未绑定时回 `status: "unbound"` 与 `entry`（右键入口是否可用），不是错误 |
| `assets_list` | `{filter, sort, cursor?, limit ≤ 60, generation}` | `items`、`nextCursor`、`filteredCount`、`counts`、`complete`、`generation` |
| `assets_sessions` | `{cursor?, limit ≤ 60, generation}` | 当前项目的成员（标题、归档标志、状态）与下一页 |
| `assets_targets` | `{cursor?, project?, session?, parent?}`（四者互斥） | 可选范围的不透明令牌列表（手动选择用；不返回路径）；细则见界面分册 §4.2 |
| `assets_select_scope` | `{scopeToken}` | 用令牌重新走 §4 权威校验后代际自增并清空前态；不接任意路径或 id |
| `assets_detail` / `assets_references` | `{assetId, generation, cursor?}` | 范围内元数据 / 分页引用 |
| `assets_thumbnail` | `{assetId, generation}` | 有界原始字节（页面侧缩放）或占位原因 |
| `assets_preview` | `{assetId, generation, mode, page?}`，`mode` ∈ `text / image / metadata` | `text`：有界文本；`image`：原图字节；`metadata`：仅元信息。都声明是否 partial |
| `assets_request_grant` | `{}` | 发起一次最小门面读取（宿主在未授权时弹授权框）；`{granted}`。申请授权只由用户的显式点击触发 |
| `assets_open` / `assets_reveal` / `assets_export` / `assets_copy_path` | `{assetId, generation, viewCurrent?}` | 校验通过即登记动作并写一次性票据，回 `{actionRef}`；无任意路径（细则见[文件动作分册](session-assets-actions.md)） |
| `assets_open_session` | `{refId, generation}` | `{ok: true, generation, sessionId}`：refId 由扩展进程在透传 references 应答时登记的映射解析（换绑 / 解绑 / 拒绝态清空，至多 1024 条按最旧淘汰；查无 → `stale_generation/unknown_reference`），再经门面读一次目标会话确认授权与本机归属（拒绝 → `denied` 并进入拒绝态；非本机 → `scope_mismatch`），最后交宿主 `ctx.sessions.openSession`；宿主没有该入口 → `navigation_unsupported`（仅会话级，项目级没有导航目标） |
| `assets_refresh` | `{generation}` | 刷新回执、进度、修订号 |
| `assets_action_status` | `{actionRef}` | 已登记动作的真实结果：`pending` / `succeeded` / `cancelled` / `failed` 与错误码；不返回路径 |

**动作执行**（SA-08）：`assets_open` / `assets_reveal` / `assets_export` 只做校验并登记动作，向页面返回 `{actionRef}`
（不透明句柄），同时写票据 `<运行目录>/assets-ticket-<ticket>.json`——定位符只存在于扩展进程内存与这张文件里，
不进页面、不进浮层。票据是 128 位以上随机 id，有效期 60 秒，单次有效。主进程在功能启用期间保持一个票据目录监听
（`fs.watch`，无定时器，关闭即撤销），见到票据后读出即删，再校验定位符形状、所在根、真实文件类型与大小、受信主窗口
恰好一个，才用 Electron `shell` / `dialog` 执行，并把结果写入 `<运行目录>/assets-result-<ticket>.json`。扩展进程复用
运行目录监听取回结果，记入该实例的动作账本并 `view.notify`，页面经 `assets_action_status` 拿到真实结果（成功、取消或
具体原因），不展示假成功。取消另存为无残留；导出不覆盖已有文件；可执行文件与脚本不做直接「打开」。没有主桥
（零补丁模式）时 `capabilities.actions` 为假，页面禁用这些动作并说明原因。票据字段、主进程的校验表、暂存文件与主桥能力
探测见[文件动作分册](session-assets-actions.md)。

## 8. 状态与错误码（冻结）

- 视图状态：`unbound`（仅绑定遮罩与手动选择）、`loading`、`partial`、`ready`、`empty`（明确完整 0）、`filtered-empty`、
  `permission-denied`、`unsupported-version`、`remote-unavailable`、`stale`、`error`、`closed`。
- 单资源可用性：`available / missing / denied / changed / unknown / remote / unsupported`。缺失资源保留引用并禁用内容动作；
  不可用不计零字节；「没权限」不显示成「无资源」。
- 错误码：`scope_unbound, scope_mismatch, stale_generation, denied, remote_unsupported, schema_unsupported,
  artifact_missing, local_missing, changed, unsupported_mime, too_large, busy, timeout, cancelled, unavailable,
  navigation_unsupported, ambiguous_instance, binding_unverified, multi_window, expired, invalid_input`。任何错误都不得转换成
  `ready` 加 0。`invalid_input` 只出现在扩展进程 ↔ worker 的协议层（畸形请求，数据分册 §3），不到页面。
- 切换范围或换绑时立即遮罩并清空旧数据、选择、图片对象与在途请求；同范围刷新保留滚动与有效选中；权限失效必须清空。

## 9. 安全不变量

- 所有用户数据进 DOM 前转义；SVG / HTML 不作为文档渲染，Markdown 只做文本回退；不注入 `javascript:` 等伪协议。
- 页面不得提供任意路径、任意 URL、SQL 或命令；外链只接受白名单 http(s) 且需用户显式确认，不预取。
- **artifact 解析管线**（镜像宿主 reader 并在四处加严）：
  1. 按 URL 语法分解 `zcode-artifact:` URI，对会话 id 与 artifact id 两个组件各做一次 `decodeURIComponent`（宿主写入时
     逐组件 `encodeURIComponent`，读取时先解码再匹配）；解码失败即拒绝。
  2. 会话 id 必须符合 `^(sess|session)_[A-Za-z0-9._-]{1,120}\Z`（**加严一**：宿主只查非空；字符类与宿主的
     `SESSION_ID_PATTERN` 相同，另加长度上限）。真库并存三种 id：`sess_<uuid>`、子代理会话 `sess_subagent_<agentId>`
     （如 `sess_subagent_agent_<uuid>`）与旧版 CLI 的 `session_<32 位十六进制>`；只认第一种会让旧形态会话的附件整体消失。
  3. artifact id 必须符合 `^tool-result-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z`
     （**加严二**：宿主不校验；宿主用 `crypto.randomUUID()` 生成，恒为小写带连字符）。
  4. 目录名经宿主同款清洗规则（非 `[a-zA-Z0-9._-]` 替换为 `_`、截断）后枚举目录，取名字包含 artifact id 的条目；
     **恰好一个**才继续，零个或多个都拒绝（**加严三**：宿主取第一个命中）。
  5. 条目必须是普通文件：符号链接、目录、FIFO、套接字、设备一律拒绝（**加严四**：宿主直接读）；打开后核对。
  6. URI 里的会话 id 必须等于该 part 所属会话，或等于该消息 `forkOrigin.sessionId`，且属于授权集合；否则按
     `artifact_missing` 处理，不去别的会话目录找。
  7. 附件是 data-URL 文本容器：头部读取有上限，base64 解码按 §10 的字节预算有界进行，解码后核对声明类型与魔数。
- **像素预算在 worker 执行**：发送字节前解析文件头（PNG IHDR、JPEG SOF、GIF 逻辑屏幕描述、WebP 的 VP8 / VP8L / VP8X）
  得到尺寸，超过 §10 的像素上限直接 `too_large`，不送到页面解码；解析不出的图片格式按 `unsupported_mime` 占位。
- **引用路径**：拒绝 UNC、设备命名空间、相对路径与路径穿越；解析真实路径后必须仍落在允许的根内。V1 不读取其内容，
  只做存在性与改动核对；落在拒绝清单内的路径标 `denied` 且没有任何动作。拒绝清单（P4 可扩充，不可缩减）：
  宿主自身的数据与凭据目录（`~/.zcode` 下除 artifact 解析器以外的全部）、操作系统钥匙串与凭据目录、`~/.ssh`、`~/.gnupg`、
  `~/.aws`、`~/.azure`、`~/.config/gcloud`、`~/.kube`、`~/.docker`，以及名为 `*.pem / *.key / *.p12 / *.pfx / id_rsa* /
  id_ed25519* / id_ecdsa* / .env* / .netrc / credentials / *.kdbx` 的文件和系统设备目录（`/dev`、`/proc`、`/sys`）。
- 图片按字节、像素、内存、时间四重预算，坏格式安全降级；ZIP / PDF / Office 只列元信息，不自动解包或执行。
- 不从本地资源自动上传或交给模型分析；凭据不进日志；日志只记 requestId 与错误码，不记路径与内容。
- 不修改宿主数据库与历史文件，不改原附件的 mtime 或内容。会话库连接复用 `zusage` 的严格只读工厂
  `_open_ro_strict`：路径取 `zusage.zcode_db_path()`，只读 URI 打开并置 `PRAGMA query_only=ON`，打开前核对库文件存在，
  失败按因抛出、不回落普通连接（普通连接可能触发 WAL 恢复写库）、不新建库。本功能读的是 `part` 行，不是用量数据：
  它是注册表之外、恒 zcode 的特性专用读（与 `_ud_open` 等既有入口同类），不经 `connect()` 分派、不建 `HostContext`，
  也不为此改 `zusage.py`。新入口登记进 `tests/test_ro_db_uri.py` 的逐入口矩阵。

## 10. 预算

目标值（非实测；P4 以实机 A/B 对账，未实测不填数）：

| 项目 | 预算 |
|---|---|
| 未打开 | 0 新增扫描 / 轮询 / 常驻 worker；菜单只做身份捕获 |
| 热首屏 / 冷首屏 | p95 ≤500 ms / 首批 ≤1.5 s 或明确进度，不等待全量 |
| 规模夹具 | 10k 资源、100k 消息 part、多根 |
| 分页 | 缺省 60、最大 60，keyset |
| 查询 | 只读短事务；预算不含等待宿主写锁的时间（busy timeout 取只读连接工厂的既有值，不为此缩短——缩短会把宿主的并发写锁变成用户可见的错误），单批总超时 ≤5 s |
| worker | 全局查询并发 ≤2、缩略图 ≤3，可见优先 |
| 图片 | 输入缺省 ≤20 MiB，像素 ≤40 MP；data-URL 容器随字节上限按比例有界；超限占位 |
| 文本 | ≤64 KiB；CSV ≤100 行 / 20 列 |
| 生命周期 | 关闭、换绑、停用立即取消在途工作并回收 objectURL、observer、订阅 |
| 启用态常驻 | 主进程 1 个票据目录监听（`fs.watch`，无定时器）与浮层的菜单捕获监听器；0 扫描、0 worker |
| 瞬态文件 | 请求 ≤32 个、有效期 15 s；应答、结果、票据各 ≤64 个、有效期 60 s；只逐出已过期的 |
| 应答等待 | 主进程内每请求一次，≤5 s、50 ms 节拍，结算即清理 |
| 右键点击 → 视图打开 | P2 实测后冻结。已知组成：主桥请求节拍 + 请求落盘到实例属性出现（隔离实例实测约 70～180 ms）|

## 11. 兼容、降级与零足迹

| 情形 | 行为 |
|---|---|
| 开关关闭 | 不注入菜单、不挂行捕获监听器、无启动器入口、不启动 worker、不建目录监听、不写任何文件 |
| 宿主无 `ctx.sessions` / `ctx.views.register` | `unsupported-version`，不注入菜单 |
| 授权被拒或撤销 | `permission-denied`；清空绑定与数据；不读 CLI 库 |
| CLI 库 schema 不识别 | `schema_unsupported`；不猜测列 |
| 零补丁模式 | 无浮层与主桥：启动器入口可用（未绑定态），文件动作禁用并说明原因 |
| 远程 Host 的行 | 不注入；手动选中远程目标时 `remote_unsupported`，不本地回退 |
| 扩展进程换代 | 旧实例全部失效；页面按宿主行为重建后重新取快照 |
| 多窗口 | 入口拒绝并提示（SA-09） |

其它模块（上下文洞察、上下文组成、市场行情、状态条、性能中心）的既有契约不变。

## 12. 验收映射与已知阻塞

| 验收 | 阶段 | 证据类型 |
|---|---|---|
| Q01 项目右键 / 更多 / 多根 | P2、P5 | 隔离实例真机 + 真机截图 |
| Q02 非焦点 / 各视图 / 置顶 / 运行 | P2 | 真机 + 回归（按分组视图的行是 `div` + 百分号编码键，见 §4） |
| Q03 同 cwd、同名、跨 host 隔离 | P1、P2 | 夹具单测 + 隔离实例真机（门面成员级区分已在 Phase 0 实证，P2 必须复跑该对抗用例） |
| Q04 双窗口 | P2 | **阻塞**：宿主单主窗口，无法实机构造；以窗口计数守卫 + 单测覆盖逻辑隔离，如实标注。同窗快速切换与迟到回执由 §5.2–5.3、§5.9 覆盖 |
| Q05 已打开 / 重启 / 丢失 / 重复 / TTL / 队列满 | P2 | 单测 + 真机 |
| Q06 归档 / 移动 / 删除 / fork / 子代理 / 无授权 | P1、P2 | 夹具单测 + 隔离实例真机 |
| Q07 各类 URI 与缺失 | P1 | 夹具单测 |
| Q08 哈希聚合与可变引用 | P1 | 夹具单测 |
| Q09 仅证据资产、不扫项目 | P1 | 夹具单测 |
| Q10 筛选 / 排序 / 分页 | P1、P3 | 单测 |
| Q11 主题 / 语言 / 宽度 | P3、P5 | 真机截图（深浅、zh/en、320–1280） |
| Q12 预览 | P3、P4 | 真机 |
| Q13 打开 / 定位 / 另存为 / 来源会话 | P4 | 单测 + 真机（临时文件）：票据 → 主进程执行 → 结果经 `view.notify` 回到页面 |
| Q14 XSS 与恶意输入 | P3、P4 | 单测 + 真机 |
| Q15 路径攻击 | P1、P4 | 单测 |
| Q16 授权 / 远程 / 旧版 / 零补丁 | P2、P4 | 单测 + 真机 |
| Q17 规模与 A/B | P4 | 夹具压测 + 实机采样 |
| Q18 分发与更新链 | P5 | 清单校验 + 发布预演 |
| Q19 真实 Electron | P5 | mac arm64 真机；**mac Intel 与 Windows 缺机器，按阻塞如实记录** |
| Q20 其它模块回归 | 每阶段 | 全量 `check_all.py` |

阶段证据、审查台账与门禁 JSON 按仓库外独占目录存放；PR 只带脱敏摘要与公开 CI 链接。
