# 会话资源中心 · 唤起与绑定分册（Phase 2）

> **状态：随 P2 落库；实现以本文为准，与实现不符时回写本文。** 本文是
> [总纲](session-assets.md) §5（唤起与绑定协议）、§7（视图工具接口）与 §11（兼容与零足迹）在渲染端入口、主桥与
> 扩展进程上的分册。与总纲冲突时以总纲为准；与源码、测试冲突时以源码为准并回写本文。宿主事实与锚点见
> [宿主事实](session-assets-host-facts.md) §1–§6、§9；数据层协议见[数据分册](session-assets-data.md)。
>
> 本文对总纲的补充（P2 收口时回写总纲）：
>
> - 主桥回执形状与状态码全集（§4.6）；插件状态帧新增 `sessionAssets` 字段（§2.3）。
> - worker 按绑定实例一对一，worker 重启等价于一次换绑（§5.9）。
> - 任务菜单只注入行右键菜单，不注入工作区头部的任务下拉（§3.3）；项目菜单的注入位置按产品规格
>   （`virtual-project-worktrees` 之后、`virtual-project-edit` 之前）。
> - 门面错误到错误码的映射（§5.5）。

## 1. 职责与边界

**参与方与文件**（总纲 §5；下表只列本分册新增的部分，旧 `ext-open-request.json` 协议一字不改）：

| 文件 | 写入方 → 读取方 | 内容 | 有效期 / 容量 |
|---|---|---|---|
| `assets-req-<seq>-<requestId>.json` | 主进程 → 扩展进程 | `{v, requestId, seq, createdAt, ttlMs, windowKey, scope}`；撤销请求 `scope` 为 `null` 并带 `revokeOf` | 15 秒 / 32 个 |
| `assets-ack-<requestId>.json` | 扩展进程 → 主进程 | `{v, requestId, state, instanceId?, error?, at}` | 60 秒 / 64 个；读到即删 |
| `assets-ticket-<ticket>.json` | 扩展进程 → 主进程 | 一次性动作票据（P4 启用，P2 不写） | 60 秒 / 64 个 |
| `assets-result-<ticket>.json` | 主进程 → 扩展进程 | 动作结果（P4 启用，P2 不写） | 60 秒 / 64 个 |

全部落在运行目录根下、全部原子写入（同目录临时文件 + 改名）。文件名是协议的一部分：

- `requestId`、`ticket`：32 位小写十六进制（128 位以上高熵随机，`crypto.randomBytes(16)`）。
- `seq`：十进制零填充到 12 位的主进程单调序号（字典序与数值序一致）。
- 读取方按严格正则筛文件名，不匹配的一律不读；写方写出的临时文件以 `.` 开头，不匹配文件名正则。

**P2 交付**：渲染端入口（行捕获、菜单注入、键盘桥、发起与复核）、主桥 `assets-open` 动作、扩展进程挂载模块
（视图注册、请求接收、权威校验、打开 / 重绑、应答、worker 生命周期、工具层的绑定与元数据部分）、清单与分发登记、
只用于验证绑定协议的最小视图页面。

**P2 不交付**：完整界面与预览、手动选择范围的界面与工具（P3）、文件动作与票据监听（P4）、⚙ 设置分区
（P5；P2–P4 期间只认配置文件）。

## 2. 开关、能力与零足迹

### 2.1 开关

`session_assets_enabled`：运行目录 `config.json` 顶层键，**严格等于 `true` 才启用**；缺省、`false`、非布尔值一律按关闭
处理（不重建、不改写配置）。P2–P4 期间缺省关，缺省值在 P5 按验收结论冻结（总纲 SA-12）。

三个进程各自读到开关，不互相推断：

| 进程 | 读法 | 时点 |
|---|---|---|
| 主进程 | `readCfg()` 之后取 `cfg.session_assets_enabled === true` | 每次读配置；随插件状态帧下发 |
| 渲染端 | 只认插件状态帧的 `sessionAssets`（§2.3），不自己读文件 | 每帧 |
| 扩展进程 | `readJsonSafe(<运行目录>/config.json)` 同款只读 | 挂载激活时一次；运行目录事件里 `config.json` 变化时重读 |

### 2.2 关闭时各方的足迹

| 方 | 关闭时 |
|---|---|
| 渲染端 | 不挂行捕获与键盘监听、不扫描菜单、不发起请求；已打开的菜单里不出现入口（能力门在运行中关闭时，已注入的入口一并移除） |
| 主进程 | `assets-open` 一律回 `unavailable/disabled`，不落盘、不等待；状态帧照常带 `sessionAssets`（`enabled:false`），刷新点不 stat、不推帧（§2.3） |
| 扩展进程 | 视图不注册（已注册的保持零工具调用）、启动器条目隐藏（能隐藏时）、不查宿主能力、不清文件、不处理请求文件、不启动 worker、不写任何文件、不记日志；只保留运行目录事件订阅（感知开关在运行期打开——轮询拍每 10 秒读一次 `config.json`，此外没有任何动作） |

零补丁模式（运行目录没有主桥）下扩展进程仍可原生激活：此时只有启动器入口，页面以未绑定态打开，不读请求文件
（运行目录可能不存在）。授权被拒或撤销不影响入口是否出现，只影响绑定与页面状态（§5.5、§5.10）。

### 2.3 插件状态帧

主进程在既有的插件状态对象上增加一个字段，随既有推送与去重链下发：

```json
"sessionAssets": {"enabled": true, "bridge": true, "extension": true}
```

- `enabled`：主进程读到的开关。
- `bridge`：恒 `true`——这个字段存在本身说明主桥版本含 `assets-open`。旧 loader 没有这个字段。
- `extension`：`ext-status.json` 新增的 `sessionAssets: true` 且文件新鲜（与既有 `quotaDetailLocateCaps` 同一款新鲜度判定）。
  扩展进程不支持（旧版插件、宿主缺门面）时为 `false`。

渲染端注入菜单的条件是三个都为 `true`；任一缺失或为 `false` 即不注入（fail-closed）。这三个值只是「是否值得显示入口」
的提示，不是信任锚：真正的校验在主进程（发送方、窗口计数）与扩展进程（权威校验）。

**刷新点**：插件状态帧只在事件发生时推送（注入、更新器状态变化、设置切换），而 `extension` 取自扩展进程写的
`ext-status.json`——浮层先注入、扩展后激活是常态，那一帧里 `extension` 必然为假。主进程在既有的热更节拍
（`hotTickBody`，2～5 秒；不新增定时器，不受 `hot_reload:false` 与窗口隐藏门控）里做刷新（`assetsFrameRefresh`）：
开关开着时每拍 stat 一次 `ext-status.json`（mtime + size），文件变了、或开关刚打开 / 刚关闭，才向全部受信窗口补推一帧；
开关关闭且上一帧也是关时不 stat、不推。运行期改 `config.json` 的开关由此在 2～5 秒内生效（扩展进程一侧靠运行目录
事件重读，§5.3；模块状态变化后它重写 `ext-status.json`，§5.1）。

## 3. 渲染端入口（`src/overlay/05-session-assets-menu.js`）

### 3.1 模块形态

进程级分片，字典序落在 `05-quota-*` 之后、`05-status-rotator-data.js` 之前，在实例闭包开启之前加载：顶层零副作用，
监听器与观察器由 12 分片 `spawnInstance` 末尾幂等启动（`zuSessionAssetsBoot()`），随代际释放（`zuSessionAssetsDispose()`）。
状态帧的变化由本分片启动时对 `window.__zusagePluginUpdate` 做一次性包装来感知（01 分片每代重写该入口；`dispose` 按引用
还原，入口已被新代接管时不碰），每次推帧后按能力门挂 / 摘监听与观察器。
与「在 Finder 中打开」同款：观察器只挂 `document.body` 的直属子节点（菜单 portal 进出才触发），不进热路径；
错误只计数到 `FATAL.sessionAssets*`，不弹错误界面。

### 3.2 行捕获

document 捕获阶段的 `contextmenu` 与 `pointerdown`（鼠标右键、触控、笔）记录来源行，与 `zuOpfRecord` 同时机、同纪律：

- 记录 `{kind, projectId?, host?, taskId?, workspaceKey?, at}`，有效期 8 秒，**用一次即清**；落在任何非目标行上的指针按下、
  以及任何不属于上述两类行的 `contextmenu`，都把记录清空。
- **项目行**：`target.closest('[data-testid="virtual-project-row"]')`，且该行在 `section[data-project-id][data-project-host]`
  内、`data-project-host` 逐字等于 `"local"`。`projectId` 取 section 的 `data-project-id`，必须是 1～200 字符的非空串、
  不含控制字符与代理项。项目归属**只取 section 属性**，不从 React fiber、路径或标题推断。
- **任务行**：`target.closest('[data-task-item-key]')`，其 `data-testid` 必须匹配 `^task-item-(.+)$`，捕获的 `taskId` 是
  testid 后缀并符合 `^(sess|session)_[A-Za-z0-9._-]{1,120}$`。`workspaceKey` 取自 `data-task-item-key`，两种形态
  （总纲 §4）：普通行按**最后一个冒号**切成 `<workspaceKey>:<taskId>` 且尾部必须等于 `taskId`（工作区键是原样的工作目录
  或远端身份，自身可以含冒号——Windows 盘符、带冒号的远端身份；会话 id 的形状里没有冒号）；带 `data-grouped-task-key` 的行
  两个属性值必须相等，解码一次 `decodeURIComponent`（失败即拒）后必须以 `"\u0000<taskId>"` 结尾且不含第二个 NUL。
  得到的 `workspaceKey` 是 1～4096 字符的串，不含控制字符与代理项——它只是**声明**，权威在扩展进程。
- 行在 `section[data-project-host]` 内且宿主不是 `"local"` 时不记录。置顶 / 最近更新 / 未读列表里的行不在项目 section 内，
  可以记录为任务行，但不得据此推断项目。
- 一次事件只记一行；项目行与任务行都不命中即清空记录。

### 3.3 菜单识别与注入位置

| 菜单 | 识别 | 来源行 | 注入位置 |
|---|---|---|---|
| 项目右键 | `[data-radix-menu-content][role="menu"]`，含 `virtual-project-context-*` 项、无 `aria-labelledby` | 有效期内的**项目行**捕获 | `virtual-project-worktrees` 项之后、`virtual-project-edit` 项之前（产品规格：Worktrees 后、编辑项目前）；模板取 `virtual-project-worktrees` 项 |
| 项目「…」 | 同上但带 `aria-labelledby`，按它找到触发器与所在项目行 | 触发器所在的**项目行**（本地） | 同上：`virtual-project-worktrees` 之后、`virtual-project-edit` 之前 |
| 任务右键 | 无 `aria-labelledby`；首项是 `task-group-move-menu`；「前往配置」恰好命中一枚；其后是「查看调用轨迹」项（形态 A：按项目 / 最近更新 / 按未读视图与置顶行），或菜单里没有「查看调用轨迹」且「前往配置」之后只隔分隔线就是末项「反馈问题」（形态 B：按分组视图分组内的行） | 有效期内未用的**任务行**捕获 | 「前往配置」项之后：形态 A 在「查看调用轨迹」之前，形态 B 在其后的分隔线之前 |

- **任务菜单的锚点是多语言文案表加结构签名**（总纲 SA-07）。文案表取宿主五种语言的三条键
  （`appHeader.goToProviderConfig`、`taskList.viewModelTrajectory`、`taskList.feedback`），不得只匹配中文：

  | 语言 | 前往配置 | 查看调用轨迹 | 反馈问题 |
  |---|---|---|---|
  | zh-CN | 前往配置 | 查看调用轨迹 | 反馈问题 |
  | en-US | Go to config | View model trajectory | Report issue |
  | ja-JP | 構成へ移動 | モデルの軌跡を表示 | 問題を報告 |
  | ko-KR | 구성으로 이동 | 모델 호출 기록 보기 | 문제 신고 |
  | ru-RU | К конфигурации | Траектория модели | Сообщить о проблеме |

  比对前把项的 `textContent` 去首尾空白；「前往配置」必须恰好命中一个 `[role="menuitem"]`。任务右键菜单有两种形态
  （宿主 4.1.2 实测，[宿主事实](session-assets-host-facts.md) §1）：形态 A「查看调用轨迹」恰好命中一个且在「前往配置」
  之后；形态 B 菜单里没有「查看调用轨迹」（命中数为零），「反馈问题」恰好命中一个、是菜单的末项、在「前往配置」之后，
  且两者之间只有分隔线等非菜单项节点。任一条件不成立即不注入。
- **项目菜单的两个锚点项必须都在**（`virtual-project-worktrees` 在前、`virtual-project-edit` 在后），否则不注入；
  既有「在 Finder 中打开」项随用户开关出现，不作锚点。多根项目的「查看文件」项数量可变，不按下标定位。
- **工作区头部的任务下拉不注入**：它针对的是焦点会话，没有可信行身份；带 `aria-labelledby` 的任务菜单一律不注入。
- 已注入的幂等判定用 `data-zusage-session-assets`；模板项克隆与外观沿用「在 Finder 中打开」的实现（剥掉宿主身份属性、
  `tabindex="-1"`、悬停自挂高亮）。**禁用态与高亮态属性（`aria-disabled` / `data-disabled` / `data-highlighted`）也必须
  剥掉**：宿主任务菜单挂载后的头几十毫秒里「前往配置」是禁用的（宿主随后才启用），克隆若照抄禁用属性，入口就一直
  禁用——`pointer-events:none`、字色变淡、点击落到菜单容器上（宿主 4.1.2 真机实测）。
- 文案：项目 `查看项目资源 / View project assets`，任务 `查看会话资源 / View session assets`（`L()`，随浮层语言）。
  项目菜单沿用模板项的图标位（宿主项目菜单项带图标）；任务菜单的原生项没有图标，不加强加的图标。
- **来源行与菜单的对应只靠一次交互**：右键菜单不回指触发行，捕获记录在菜单挂载之前由同一次按下写入（捕获阶段监听
  先于宿主打开菜单）；落在别处的按下会把记录清空（§3.2），所以「右键行 A → 关菜单 → 在有效期内右键别处」不会把 A 的
  范围送给别的菜单。键盘唤起的右键菜单（菜单键、`Shift+F10`）同样派发 `contextmenu`，目标是被聚焦的行。

### 3.4 激活

点击注入项（鼠标或键盘桥的 Enter / 空格）：

1. 重新确认 §2.3 的三个能力值仍为 `true`、浮层未失效（`stale()`）；任一不成立即无动作。
2. **消费行身份**（用一次即清）：右键菜单的身份来自捕获记录；「…」下拉没有捕获记录，身份在**注入时**从触发器所在的
   项目行取出并定格到注入项上（宿主重建菜单项后由下一次扫描重新定格）。按行种类组装 Scope：项目
   `{kind:"project", host:"zcode", hostId:"local", projectId}`；任务 `{kind:"session", host:"zcode", hostId:"local", sessionId: taskId,
   workspaceKey}`。组装后 `JSON.stringify` 不超过 2 KiB（按 UTF-8 字节计，与 §4.2 同口径）。
3. `pluginRequest("assets-open", {scope}, onAck)`，回执序号是浮层自己的 `requestId`（带本代际前缀的单调序号）。
   同一窗口只认最新一次发起：发起时把更早的在途请求在本地作废，迟到的旧回执一律忽略。
4. 向菜单派发 `Escape`（与「在 Finder 中打开」同款），宿主收菜单并把焦点还给触发行。

浮层不发第二次请求、不轮询、不重试。

### 3.5 回执复核

| 回执 | 浮层的处理 |
|---|---|
| `bound` + `instanceId` | 进入 DOM 复核（下） |
| `failed` + 原因码 | 中性提示，文案见 §3.6 |
| `superseded` | 静默（已被更新的一次发起取代） |
| `timeout` / `multi_window` / `busy` / `unavailable` | 中性提示 |

**DOM 复核**：收到 `bound` 后，在 ≤2 秒的有界窗口内每 50 毫秒核对一次（定时器 `unref`、结算即清理；不用 `rAF`，
后台窗口会被节流）：`[data-extension-view-id="<插件 id>@<市场>/<viewId>"]` **本视图**恰好一个窗格。属性值是宿主的
`tab.viewId`（`<插件 id>@<市场>/<viewId>`），**不带**标签 id 的 `extension-view:` 前缀——前缀与后缀都是常量（前缀
`zcode-token-usage-statusbar@`、后缀 `/session-assets`），市场名不写死。窗格刚入 DOM 时（宿主 `preparing` 阶段）
`data-extension-view-instance` 是空串，`mounted` 才写入；它逐字等于回执的 `instanceId` 才算数。

- 相等 → 绑定确认，浮层不再做任何事（视图已由扩展进程打开）。
- 超时仍不等 → `binding_unverified`：中性提示「未能确认打开的范围，请从启动器手动打开」，并计一次失败。浮层**不**自行
  打开视图、不补发请求。
- 时序（宿主 4.1.2 真机）：点击到请求落盘之间隔着主桥取插件请求的节拍（聚焦窗口每秒一拍、失焦但可见 5 秒一拍、
  全隐藏不取——`inject-main.cjs` 的 `pluginPollDue`，既有规则）；请求落盘到窗格入 DOM 约 0.1～0.35 秒。复核窗口从
  收到回执起算，与这个节拍无关。

### 3.6 提示文案

全部经 `L()`，不拼入任何来自 scope 的值（项目名、会话标题、路径都不进提示）：

| 原因 | 文案 |
|---|---|
| `denied`（授权未授予或被拒） | 需要会话读取授权后才能查看资源 / Session access is required to view assets |
| `scope_mismatch` | 该对象已不在当前归属内，请刷新侧栏后重试 / This item no longer belongs here; refresh the sidebar and retry |
| `remote_unsupported` | 远程会话的资源暂不支持 / Assets of remote sessions are not supported yet |
| `ambiguous_instance` / `binding_unverified` | 未能确认打开的范围，请从启动器手动打开 / Could not confirm which scope opened; open it from the launcher |
| `multi_window` | 多窗口下暂不支持从右键打开，请从启动器手动选择 / Right-click open is unavailable with multiple windows; use the launcher |
| `timeout` / `busy` | 资源中心正忙，请稍后重试 / The asset center is busy; try again shortly |
| `unavailable` | 资源中心不可用（需要较新的插件与主桥） / Asset center is unavailable (newer plugin and bridge required) |
| `unsupported-version` | 当前宿主版本不支持资源中心 / This host version does not support the asset center |

提示用浮层既有的轻提示组件，3 秒自动消失，无按钮。申请授权只在用户显式点击时发起，P2 不提供按钮（授权仍走既有入口）。

### 3.7 键盘桥

注入项不是 Radix 集合成员，宿主的方向键不会走到它。document 捕获阶段的 `keydown` 做三件事，其余按键一律不拦：

1. **接手**：焦点在我们项的**前一个宿主菜单项**上、按下 `ArrowDown`（该项是宿主项且高亮）→ 把高亮属性从宿主项移到
   我们项，`ourItem.focus()`，`preventDefault` + `stopPropagation`（不让宿主把焦点移到它自己的下一项）。
2. **交还**：焦点在我们项上 → `ArrowDown` 聚焦后一个宿主菜单项、`ArrowUp` 聚焦前一个宿主菜单项（`focus()` 即让宿主
   重新接管高亮），并拦下这次按键；到头没有对应项时保持不动。
3. **激活**：焦点在我们项上 → `Enter` / `" "` 触发与点击相同的路径（§3.4），并拦下按键。`Escape`、`Tab` 不拦。

菜单关闭后监听器仍在（进程级、随代际释放），但上面的分支都要求焦点在菜单内，菜单外的按键不受影响。

### 3.8 热重载

重注入后立即补一次扫描（跨代际存活的已开菜单），与「在 Finder 中打开」同款；作废上一代的在途回执回调与捕获记录。
新代首次启动先清掉文档里上一代留下的注入项（它们的监听属于旧闭包，点击不会有动作）再补扫：「…」下拉按触发器所在行
重新注入；右键菜单没有本代的捕获记录，不补（fail-closed）。同代重复启动不清。

## 4. 主桥（`inject-main.cjs`，冷文件）

### 4.1 动作接入

`pollPluginRequests` 的动作分发链增加一项：`req.action === "assets-open" && typeof req.requestId === "string"` →
`handleAssetsOpenRequest(req, wc)`，**不等待**（与用量明细、套餐明细同款 `.catch()` 兜底），5 秒的应答等待不阻塞泵的
后续请求。发送方可信性沿用该函数既有的门（主窗口状态 + 宿主本地页），不新增信任来源。

### 4.2 入参校验

`scope` 必须是对象，键不超出 `kind / host / hostId / projectId / sessionId / workspaceKey`，全部值是字符串：

- `kind ∈ {"project","session"}`；`host === "zcode"`；`hostId === "local"`。
- 项目范围必带 `projectId`（1～200 字符）；会话范围必带 `sessionId`（`^(sess|session)_[A-Za-z0-9._-]{1,120}$`）与
  `workspaceKey`（1～4096 字符），不带 `projectId`；项目范围不带 `sessionId` / `workspaceKey`。
- 所有字符串不含控制字符与代理项；序列化后 ≤2 KiB；请求对象除 `action / requestId / scope` 外不带其它键。

不满足即 `{ok:false, status:"bad_request", reason:"invalid_input"}`，不落盘。主进程**不解释** scope 的含义（不查项目、
不查会话、不读侧栏），它只做形状校验——归属权威只在扩展进程。

### 4.3 处理顺序

入参形状校验（§4.2）先于下面全部步骤：不合规一律 `bad_request`，与开关状态无关（畸形入参不进入任何后续判断）。

1. 开关未开 → `unavailable/disabled`，直接返回，不读运行目录。
2. 统计受信主窗口：`webContents.getAllWebContents()` 里同时满足 `isMainWindowState`、未销毁、`isLocalHostPage` 的个数。
   多于 1 → `multi_window`，不落盘。
3. **同批归并**：泵一批取走的请求里若有多条 `assets-open`，只有最后一条进入处理，其余立即回 `superseded`；
   同一窗口已有一条在等待应答时又来一条，旧的立即回 `superseded` 并结束等待。
4. **容量**：运行目录里 `assets-req-*` 已达 32 个 → 先删除已过期或已有应答的，仍满则 `busy`。
5. **落盘**：`{v:1, requestId, seq, createdAt:Date.now(), ttlMs:15000, windowKey:String(wc.id), scope}`。`seq` 取主进程
   内存里的单调计数（从 1 起，主进程生命周期内不回绕）；`windowKey` 只用于扩展进程的同窗归并，不作信任锚。
6. **等待应答**：≤5 秒、50 毫秒节拍的短轮询（定时器 `unref`，`finally` 里 `clearTimeout`），读
   `assets-ack-<requestId>.json`，读到即删。到期前再做一次同步读取兜底。等不到 → `timeout`。
7. **投递前再数一次窗口**（SA-09）：多于 1 个时不投递 `bound`，结果改回 `multi_window`，并为该窗口补写一条撤销请求
   （新的 `requestId` 与 `seq`，`scope: null`、`revokeOf` = 本次 `requestId`），让扩展进程释放这次绑定。
8. `deliverPluginRequest(wc, req.requestId, 结果)`。

应答文件的校验：`v === 1`、`requestId` 逐字相等、`state ∈ {bound, failed, superseded}`；`bound` 必须带
`instanceId`（UUID 形状）；`failed` 必须带 `error`（总纲 §8 的错误码之一）。不合规的应答按没有应答处理（继续等到超时），
不把畸形内容回给渲染端。

### 4.4 回执形状

```json
{"ok": true, "status": "bound", "instanceId": "<uuid>"}
{"ok": false, "status": "failed", "reason": "scope_mismatch"}
```

`status` 全集：`bound / failed / superseded / timeout / multi_window / busy / bad_request / unavailable`；只有 `bound` 带
`instanceId`，只有 `failed` 与 `unavailable` 带 `reason`。

### 4.5 日志与清理

- 日志只记 `requestId` 与状态码；不记 scope 字段（`workspaceKey` 在本机就是工作目录路径）、不记窗口标题。
- 开关开着时，每次处理 `assets-open` 顺带清理运行目录里已过期的应答与票据（读取方在自己的既有节拍里清理，
  不新增定时器）；开关关闭时处理在清理之前就返回，不读运行目录。
- 主进程启动时删除上一代留下的四族文件（都早于本次启动，一律视为过期）。
- 票据目录监听（`zuAssetsTicketWatch*`，按启停管理的 `fs.watch`，先例 `zuMarketWatch*`）随 P4 的文件动作一起接入；
  P2 不写票据，因此不建监听。

## 5. 扩展进程挂载模块（`extension-assets.cjs`）

### 5.1 挂载与失败边界

`createAssetsMount(ctx, deps)`，与行情挂载模块同款：`extension-main.cjs` 在同一激活事务内、行情挂载之后惰性 `require`
并 `await activate()`；任何异常吞在模块内（「模块禁用 + 原因」，只记原因码），不得影响 `insights / context / usage`
与行情模块的注册与停用。`deactivate()` 同步、幂等、≤300 毫秒。

`deps`：`onRuntimeDirEvent`（运行目录事件源）、`onStatusChange`（状态变化回调，见 §2.3 刷新点）、`runtimeDir`、
`pythonCandidates`——入口把它自己 CLI 调用的候选链**函数**（`(runtimeDir) => string[][]`）原样传入，模块在每次启动
worker 时调用（之后改了 `python_path` 也读得到）；测试可以直接给数组。模块对形状归一：函数就调用、数组就用，拿不到
「数组的数组」就用平台缺省链，候选链永不成为抛出点（没有 deps 时才取入口导出）。两侧形状由真接缝回归锁定：
真实的入口 + 真实的模块、只替换 `child_process.spawn`。

与行情挂载同款的**清单声明门**：两份 `plugin.json` 都没有声明 `session-assets` 视图或启动器条目时模块完全静默
（`inactive`，零注册、零订阅）。开关关闭时激活只做两件事：隐藏启动器条目、订阅运行目录事件；宿主能力检测、清理上一代
文件、注册视图都留到开关打开时（激活时或运行期，`enableNow`）。

### 5.2 宿主能力检测

激活时逐项检测，任一缺失即模块禁用（原因 `unsupported-version`）：`ctx.sessions.listProjects / listSessions /
readSession`、`ctx.views.register / open`、`ctx.slots.update`、`deps.onRuntimeDirEvent`。禁用时视图不注册；启动器条目
能隐藏就隐藏（`ctx.slots.update("session-assets", {visible:false}, "app")`），隐藏不了时页面以「不支持此版本」打开。

### 5.3 注册与启动器

- 视图：`ctx.views.register("session-assets", {entry:"./extension-view-assets.js", onDidOpen, tools, resources})`，
  清单声明 `scope:"app"`。
- 启动器：清单的 `slots["sidePane.launcher"]` 有一条 `session-assets`；模块按开关设置它的可见性
  （开 → `visible:null` 恢复默认，关 → `visible:false`），并在运行目录事件里 `config.json` 变化时重算。不加 `nav.primary`。
  开关在运行期切换后模块调用 `deps.onStatusChange()`（激活结束时也调一次）。
- `onDidOpen(view)`：`view.id` 即实例 id。登记实例，订阅 `view.onDidClose`。此时按 §5.7 决定是否绑定。

### 5.4 请求接收

订阅 `onRuntimeDirEvent(listener)`：事件带文件名时，只有以 `assets-` 开头的文件名才触发处理；轮询拍的空文件名（漏事件
兜底）同样触发处理。处理是同步的、幂等的：

1. 列出运行目录里匹配 `^assets-req-(\d{12})-([0-9a-f]{32})\.json$` 的文件，按文件名里的 `seq` 数值升序。
2. 逐个读取并校验（`v === 1`；`requestId` 等于文件名里的那一段；`seq` 的数值等于文件名里那一段的数值——线上是主桥
   写的 12 位零填充串，整数也认；`createdAt` 是数字且不晚于当前时刻 5 秒以上；`ttlMs` 是 1～60000；`windowKey` 是
   1～64 字符的串）。畸形文件直接删除。包络合规但 `scope` 形状不对（与 §4.2 同一道门，控制字符与代理项口径一致）的请求
   删除并回 `failed/scope_mismatch`——不让对端等到超时。
3. `createdAt + ttlMs < now` 的请求已过期：删除，不写应答。
4. **撤销请求**（`scope` 为 `null`）不参与同窗归并：先于本批其它请求逐条执行——只释放 `requestId` 等于
   `revokeOf` 的那个绑定（总纲 §5 第 3 步），随即删除文件，不写应答。主进程在投递前发现多窗口而补写的撤销
   （§4.3 第 7 步），可能与同一窗口后来的一条请求落在同一批里；按 `seq` 归并会把它挤掉，被撤销的绑定就一直留着。
5. **同窗归并**：其余请求按 `windowKey` 分组，每组只有 `seq` 最大的那条进入处理，其余删除并写 `superseded` 应答。
6. 处理完（含写出应答）即删除请求文件；已处理过的 `requestId` 记在有界集合里（同一条被事件重放时不再处理）。

### 5.5 权威校验（总纲 §4）

每个非撤销请求校验一次，全部在扩展进程：

1. **门面调用**：`listProjects({})` → 项目；`listSessions({project, archived:"include", limit:200, cursor})` 翻完所有
   游标页 → 成员，其中 `project` 是 `listProjects` 回执里那个项目引用的**原样回放**（`{kind:"app", projectId,
   sourceServerId?}`，不自己拼）；`readSession({sessionId, view:"summary"})` → 会话。翻页有上限（页数与累计成员数取
   数据分册 §4 的上限），超限即截断并把范围标 `partial`。
2. **本机判定**（两种范围共用）：引用的 `sourceServerId` 缺席或等于 `"local"` 才是本机（宿主 `app-control/execution.ts`
   的字面量；隔离实例实测本机项目与会话都带 `sourceServerId:"local"`）。`kind` 不是 `"app"`、或 `sourceServerId` 是别的
   值，一律 `remote_unsupported`，不读 CLI 库。
3. **项目范围**：`projects` 里必须有 `kind === "app"`、`projectId` 相等且本机的项目；请求的项目 id 存在但不是本机 →
   `remote_unsupported`，不存在 → `scope_mismatch`。成员 = 翻页得到的全部会话；逐个核对成员自带的
   `session.project.projectId` 等于请求的 `projectId`、`session` 是本机 `app` 会话，不满足的剔除；有剔除即 `partial`。
4. **会话范围**：`readSession({sessionId, view:"summary"})` 必须成功；`summary` 视图的回执与列表行同形
   （`{session:{kind, workspacePath, sessionId, project, …}, title, status, updatedAt, archived, …}`，[宿主事实](session-assets-host-facts.md) §5）。
   回执里 `session.workspacePath` 必须逐字等于请求的 `workspaceKey`，否则 `scope_mismatch`；`session` 必须是本机 `app`
   会话，否则 `remote_unsupported`。`workspaceKey` 不参与任何路径解析。
5. **错误映射**：门面抛错时按 `err.code` 映射——`not-granted` / `permission-denied` → `denied`（总纲 §8 的错误码；
   `permission-denied` 只是 §8 的视图状态名，不作为错误码出现在应答与工具错误里）；
   `forbidden`（宿主对未知会话的回复）→ `scope_mismatch`；`invalid-input` → `scope_mismatch`；
   `host-unavailable` → `unavailable`；其它 → `unavailable`。任何一步失败都不打开视图、不启动 worker。

校验通过得到绑定所需的成员清单：`[{sessionId, title, archived, status, updatedAt}]`（只保留数据分册 §4 允许的字段，
不带路径），以及展示标签（项目标题 / 会话标题，清洗后 ≤512 字符）。

### 5.6 打开或重绑

设 `instances` 为存活实例表（`instanceId → 实例记录`），`pending` 为「已校验、等待实例」的请求表（`windowKey → 请求`）。

| 存活实例数 | 处理 |
|---|---|
| 0 | 记入 `pending[windowKey]`（同窗已有则被这条取代，旧的一条回 `superseded`）；`await ctx.views.open("session-assets","app")`；失败 → 从 `pending` 撤掉并回 `failed/unavailable` |
| 1 | 直接重绑该实例：代际自增（§5.8），`view.notify`，回 `bound` |
| ≥2 | `failed/ambiguous_instance`，不猜 |

`onDidOpen(view)` 触发时（打开后几十毫秒）：`pending` 里**恰好一个** `windowKey` 有等待中的请求 → 把这个新实例绑到该
请求并写 `bound` 应答；多于一个 → 实例保持未绑定，全部回 `ambiguous_instance`；没有 → 实例保持未绑定（用户从启动器
手动打开的情形）。请求在 `pending` 里超过自身有效期仍未等到实例 → 丢弃，主进程那边等不到应答自然回 `timeout`。

**绑定落定时的收尾**：把同窗口其余尚未应答的请求（撤销请求除外）一律回 `superseded`。

**撤销请求**（`scope === null`）：不校验、不打开；只释放 `requestId === revokeOf` 的那个绑定——实例回到未绑定、代际自增、
`view.notify`、停掉它的 worker。不写应答。没有匹配的绑定则忽略。

### 5.7 绑定状态

每个实例记录 `{requestId, instanceId, windowKey, scope, generation, grantRevision, membershipRevision, boundAt, label, members,
partial}`。`generation` 取模块级的单调计数（每个绑定与每次换绑各取一个新值，扩展进程生命周期内不回绕）。

- 页面每次工具调用由宿主带上 `call.view`，扩展进程只用 `call.view.id` 查实例——**页面无法指定或覆盖 scope**。
- 换绑：先取消该实例的全部在途查询、清空旧对象与旧 ID、终止旧 worker（§5.9），再代际自增；只接受带当前代际的调用。
- 授权撤销：`sessionsGranted` 变为假（`extension-main` 在会话跳转被拒时调用模块的 `revokeGrant()`），或任一门面调用回
  `not-granted` 时，全部实例进入 `permission-denied`：清空绑定数据与成员清单、停 worker、代际自增、`view.notify`。
  不读 CLI 库，不以本机数据充数。**不做「被拒过就一直拒」的短路**：门面是授权的唯一权威，用户重新授权后下一次请求
  照常校验并绑定，不需要重启扩展。
- 入口**不**向模块注入 `isSessionsGranted`（模块的可选依赖之一，只有测试注入）：入口持久化的授权投影可能滞后
  （用户经宿主的其它入口重新授权时入口并不知道），按它短路会把已恢复的授权一直拒掉。入口已知被拒（会话跳转回
  `not-granted`）时走的是 `revokeGrant()`，只影响已绑定的实例，不影响之后的请求校验。

### 5.8 应答

`assets-ack-<requestId>.json`：`{v:1, requestId, state, instanceId?, error?, at}`，一次性最终记录，写出后不改写。
`bound` 带 `instanceId`；`failed` 带 `error`。写出前先确认该请求没有过期（过期不写）。

`error` 只取总纲 §8 的错误码全集，模块与主桥各持一张同样的表（跨层回归逐项核对）：主桥按它校验应答，表外的码
一律当「没有应答」——等满有界等待才回 `timeout`，提示跟着错、应答文件也没被读走；模块侧表外的码落盘前降为
`unavailable`。授权未授予或被拒写 `denied`；不要把视图状态名 `permission-denied` 当错误码写进应答（主桥不认，
浮层会等到超时才弹「资源中心正忙」）。

### 5.9 worker 生命周期（总纲 SA-10）

- worker 是 `assets_query.py serve` 子进程（stdio JSON 行，数据分册 §3），**按绑定实例一对一**：绑定落定时若该实例没有
  worker，不立即启动；第一次需要数据的工具调用才启动（惰性）。启动用 `pythonCandidates` 候选链逐个尝试，解释器须带
  `sqlite3` 且版本 ≥3.8（`ping` 应答为准）。
- 实例关闭、换绑、撤销、授权失效、模块停用：终止对应 worker（`kill`，不等待）。没有绑定实例时没有 worker。
- worker 意外退出或对 `ping` 无应答：该实例的下一次工具调用重新启动 worker，并按换绑处理（代际自增 + `view.notify`）——
  进程密钥随 worker 变化，旧 ID 必然失效，页面必须整页重取。
- **空闲退出**：绑定实例连续 5 分钟没有工具调用 → 终止 worker（定时器 `unref`，停用时清理）；下次调用重启并按换绑处理。
- **扫描推进泵（界面分册 §4.7；数据分册 §2「推进由请求驱动」）**：worker 每次被调用只推进一片，没人调用扫描就停住；
  页面不轮询，推进由扩展进程负责。工具层每次拿到带 `progress` 且未完成的应答（快照 / 列表 / 会话清单 / 刷新）后，
  为该 worker 代理排一次推进——约 40 毫秒（间隔可注入）后调用一次 `snapshot`，只为推进扫描、结果丢弃，直到
  `progress.state` 成为 `complete`、worker 出错或链被清掉；同一时刻每个 worker 代理至多一条推进链。扫描完成时
  `view.notify`（唤醒页面重取）；推进期间「已发现资源数」变化时也通知，但至多每秒一次。定时器 `unref`，不阻塞
  进程退出；解绑、换代、授权被撤、实例停用、进程释放时立即清掉。
- 并发：每个 worker 同时在途的查询 ≤2（缩略图 ≤3，P3 接入），超出的排队；单次调用有超时（数据分册 §9 的单成员预算之上
  再加一个总超时），超时即取消（从队列移除；已在途的应答到达后丢弃）。worker 标准输出读行有界：一行上限约 28 MiB
  （原图上限 20 MiB 的 base64），按「上限 + 1 字节」收口，超限按头部 `id` 拒绝对应在途调用（`unavailable`）、
  其余读到行尾丢弃，不无限缓冲。
- worker 继承扩展进程的环境变量（候选链需要 `PATH`），不额外注入任何变量；它的 stdout / stderr 只进协议解析与错误
  计数，不写日志。

### 5.10 工具层

工具只对本页面可调用（宿主按实例路由），不注册成模型工具。入参除列出的字段外一律拒绝；`generation` 由页面回显。

| 工具 | 行为 |
|---|---|
| `assets_snapshot` | 未绑定 → `status: "unbound"` 的正常应答（带 `capabilities` 与 `entry`；P2 曾回 `scope_unbound`，界面分册 §4.1）；`permission-denied` 状态照实返回；否则确保 worker 与范围就绪（`open_scope`，成员清单来自绑定记录）并返回 `status / scope{kind,label} / generation / capabilities / progress / counts` |
| `assets_list`、`assets_sessions` | 透传 worker 的 `list` / `sessions`，带代际校验 |
| `assets_targets`、`assets_select_scope`、`assets_request_grant` | 手动选择范围与授权重试；令牌是不透明串、只在内存里保留；`select_scope` 重新走 §5.5 的权威校验，不接任意路径或 id。细则见界面分册 §4.2、§4.3、§4.5。令牌与游标存扩展进程的**进程内句柄表**（128 位随机十六进制 id；十分钟到期、表满一千条先清过期项再淘汰最旧、扩展进程换代即整体废弃）；成员会话的 `workspaceKey`（取宿主列表行的 `workspacePath`）只进句柄表，不进任何应答、也不进交给 worker 的成员清单。`select_scope` 绑定发起调用的那个实例（代际自增、清旧状态、`view.notify`），令牌用后即删、不写应答文件；多窗口下照常允许，不做窗口计数 |
| `assets_refresh` | 同代际同范围的 `open_scope`（数据分册 §4 的刷新语义），返回进度与修订号 |
| `assets_detail`、`assets_references` | 透传 |
| `assets_thumbnail`、`assets_preview` | 转 worker 的 `content`，回包去掉内部字段并带 `generation`；每实例在途上限见界面分册 §4.4 |
| `assets_open`、`assets_reveal`、`assets_export`、`assets_open_session` | 回 `unavailable/unsupported`（`capabilities.actions` 为假）；P4 接入 |
| `assets_action_status` | 未知 `actionRef` → `unavailable/unknown_action`；P3 不产生动作 |

- 入参 `generation` 与实例当前代际不等 → `stale_generation`；实例未绑定 → `scope_unbound`（`assets_snapshot` 除外）；
  授权失效 → `denied`（`assets_snapshot` 不抛错，改为返回状态 `permission-denied`）。
- `capabilities`：P3 起为 `{actions:false, preview:true, manualScope:true}`（P4 打开动作）。
- 通知：状态变化（绑定、换绑、进度、授权失效、扫描推进）时 `view.notify("ui://zusage/session-assets/state")`，页面经
  `window.zcode.subscribeResource` + `onResourceUpdated` 重取，不自行轮询。去抖 30 毫秒（与行情挂载同款）。

### 5.11 清理与容量

- **启动**：激活时删除运行目录里全部上一代的四族文件（都早于本次激活，不重放）。
- **每轮处理**：删除过期请求（15 秒）与过期结果（60 秒）；应答与票据由主进程读走，没被读走的由主进程清理。
- **容量**：应答、票据、结果各 ≤64 个，满时只逐出已过期的；未过期的已满说明对端失联，停止写出并让对应操作回 `busy`。
- 不为此新增周期定时器：全部挂在既有的运行目录事件与 10 秒轮询拍上。

### 5.12 停用

`deactivate()`：置停用标志 → 逐实例取消在途查询、终止 worker → 给仍在 `pending` 的请求写 `failed/unavailable` →
退订运行目录事件 → 释放视图注册与启动器可见性（恢复清单默认值）→ 清定时器。之后到达的请求文件不处理（主进程回 `timeout`）。

## 6. 视图页面

`extension-view-assets.js` 的内容是自包含 HTML（文件名 `.js` 只为兼容旧版解包器的放行规则）。P2 只放了一页用于验证
绑定协议的最小页；**P3 起换成完整界面，结构、状态机、组件与数据流见[界面分册](session-assets-ui.md)**，工具接口与
通知不变。页面侧不变的两条约束从 P2 延续：

- 全部动态文本经 `textContent` 写入；无外链、不加载外部资源；跟随 `hostContext` 的主题与语言。
- 页面样式过 UI 一致性棘轮（`scripts/check_ui_consistency.py` 会扫 `extension-view-*.js`，本文件从零计数）：颜色字面量
  只在 `var(--x, 回退)` 的回退位、字号只引用 `--ui-font-size` 或相对单位、字族以 `var(--font-sans` / `var(--font-mono`
  开头，写法与 `extension-view-market.js` 同款；不靠基线 `exceptions` 登记放行。

## 7. 清单与分发登记

- 两份 `plugin.json`（`.zcode-plugin`、`.claude-plugin`）同步：`extension.contributes.views` 增加
  `{id:"session-assets", title:{zh-CN,en-US}, icon, scope:"app"}`；`slots["sidePane.launcher"]` 增加一条
  `{id:"session-assets", icon, title, target:{view:"session-assets"}}`。不加 `nav.primary`，不改 `composer.status`。
- `extension-assets.cjs`、`extension-view-assets.js` 按 `extension-market.cjs` / `extension-view-*.js` 的先例登记为插件目录
  直跑的扩展模块：分发清单、发布包文件集、两份 `release_unpack.py` 的放行规则（顶层 `.cjs` / `.js` 已放行，不放宽）、
  影响规则、`AGENTS.md` 路径规则行。`assets_query.py` 的登记已在 P1 完成。
- `src/overlay/05-session-assets-menu.js` 拼入 `overlay.js`；分片计数与拼接校验随之更新，`VERSION` 顺延并记台账。
- `inject-main.cjs` 是冷文件：变更需完全重启才生效。旧 loader 上没有 `sessionAssets.bridge`，渲染端不注入入口。

## 8. 兼容、降级与版本矩阵

| 情形 | 行为 |
|---|---|
| 开关关闭 | §2.2 |
| 旧 loader（主进程没有 `assets-open`） | 状态帧没有 `sessionAssets` → 不注入入口；启动器入口可用（未绑定态） |
| 扩展进程不支持（宿主缺 `ctx.sessions` / `ctx.views.register` / `ctx.slots`） | `ext-status.json` 没有 `sessionAssets` → 不注入入口；视图不注册；启动器能隐藏就隐藏 |
| 旧版扩展进程（插件未更新到含本模块的版本） | 同上 |
| 零补丁模式 | 无浮层无主桥：只有启动器入口，未绑定态；不读请求文件、不写任何文件 |
| 授权被拒或撤销 | 入口照常；请求回 `failed/denied`，浮层提示需要会话读取授权；页面状态 `permission-denied` 并清空数据 |
| 远程 Host 的项目行 | 不记录、不注入；远程任务行经权威校验回 `remote_unsupported` |
| 多窗口 | 主进程两道窗口计数，`multi_window`；提示改用启动器 |
| 扩展进程换代（插件更新 / 重载） | 旧实例全部失效（宿主行为）；磁盘上残留的请求不重放 |
| 注入期间宿主改版（锚点缺失） | 该类菜单不注入，其它入口不受影响 |

其它模块（上下文洞察、上下文组成、市场行情、状态条、性能中心）的既有契约不变；`ext-open-request.json` /
`ext-open-ack.json` 协议与语义不变。

## 9. P2 门禁场景

| 场景 | 证据 |
|---|---|
| 项目右键 / 「…」/ 多根：入口出现、位置正确、点击打开的项目范围 = 被右键的项目 | 离线回归 + 隔离实例真机 + 截图 |
| 任务右键：范围 = 被右键的行，不是焦点会话；按项目 / 最近更新 / 按未读 / 按分组各视图；置顶行 | 离线回归（两种键形态）+ 隔离实例真机 |
| 头部任务下拉不出现入口 | 离线回归 + 真机 |
| 非 `local` 宿主的项目行、来源行过期（>8 秒）、用一次即清 | 离线回归 |
| 锚点缺失（任一条件不成立）不注入 | 离线回归 |
| 连点：同批多条只有最后一条处理，其余 `superseded`；旧回执被忽略 | 离线回归 |
| 同窗换绑：已有实例时代际自增、旧 ID `stale_generation`、`view.notify` | 离线回归 + 真机 |
| 已打开标签时再右键：不触发 `onDidOpen`，直接重绑 | 真机 |
| 重启：上一代文件不重放 | 离线回归 |
| TTL / 容量：过期删除、满了回 `busy`、只逐出过期的 | 离线回归 |
| 关闭标签：`onDidClose` 释放绑定、停 worker | 离线回归 + 真机 |
| 键盘：上下键走到入口、Enter 打开、Escape 关闭、焦点回到触发行 | 真机（可见窗口）+ 离线回归（桥的分支） |
| 授权：未授权回 `failed/denied`、页面 `permission-denied`，不读 CLI 库；撤销后清空 | 离线回归 + 真机 |
| 同 cwd 两个项目互不可见（门面成员级区分） | 离线回归 + 隔离实例真机（P0 对抗用例复跑） |
| 多窗口 | **阻塞**：宿主单主窗口，无法实机构造；窗口计数守卫 + 离线回归，如实标注 |
| 开关关闭零足迹、旧 loader、零补丁模式 | 离线回归 |
| 入口点击 → 视图打开的耗时 | 真机实测后写入总纲 §10 |

## 10. 已知阻塞与取舍

- **多窗口定向无法证明**（总纲 SA-09）：以两道窗口计数与离线回归覆盖逻辑，不宣称多窗口通过。
- **键盘桥依赖 Radix 的焦点行为**（焦点即高亮）：真机可见窗口验证；宿主改版后失效的表现是「方向键跳过入口」，
  不影响宿主自身菜单。
- **任务菜单锚点含文案表**：宿主新增语言时该语言下不注入（fail-closed），需要随宿主更新表。
- **打开在途期间的已知取舍**：见总纲 §5.5。
- **投递之后的窗口变化不再复核**：`bound` 已投递后才出现的第二个受信窗口，两道窗口计数都拦不到；视图标签落在
  哪个窗口由宿主对 `views.open` 的广播决定，插件侧无法复核。宿主 4.1.2 没有「新建窗口」入口，真机无法构造。
- **已关闭窗口的在途记录**：扩展进程不知道窗口存活性，等实例的在途记录按自身有效期（≤15 秒）保留。新窗口在
  这段时间内发起时，两条记录并存，新实例保持未绑定并回 `ambiguous_instance`（不猜）；过期后重试即恢复。
