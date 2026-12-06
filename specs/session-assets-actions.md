# 会话资源中心 · 文件动作分册（Phase 4）

> **状态：随 P4 落库；实现以本文为准，与实现不符时回写本文。** 本文是
> [总纲](session-assets.md) §7「动作执行」（SA-08）在扩展进程、主进程与页面上的分册，覆盖安全规格「操作」一门：
> 打开只限真实文件及安全类型、另存为走宿主安全对话框、取消无残留、拷贝仅由用户明确触发。与总纲冲突时以总纲为准；
> 与源码、测试冲突时以源码为准并回写本文。数据层协议见[数据分册](session-assets-data.md)，页面约定见
> [界面分册](session-assets-ui.md)。
>
> 本文对总纲的补充：
>
> - 定位符新增 `file` 与 `collection` 两个加性字段，`content` 新增 `file` 模式（§3）。
> - 票据与结果文件的逐字段契约（§4）、主进程赎回的校验表与结果码（§5）。
> - 主桥能力用一次 `ping` 票据探测，不再靠「运行目录里有没有主桥文件」推断（§7）。
> - 新增工具 `assets_copy_path`，`assets_action_status` 的应答形状（§8）。

## 1. 职责与边界

**本分册交付**：对单个资源的「打开」「定位」「另存为」「复制路径」。

**执行面是主进程**（SA-08）：扩展进程只校验并写一次性票据，主进程读出即删、再校验一遍、用 Electron 的 `shell` /
`dialog` / `clipboard` 执行、把结果写回运行目录；页面只拿到不透明句柄和结果状态。路径与内容不进页面、不进浮层、不进日志。

**不做的事**：批量导出、删除、重命名、上传、打开外链、修改原附件（V1.1 / V2）。引用的核对（`check_reference`）不单独
暴露成工具：核对属于文件动作——定位符在动作时判定并给出 `file.changed`，页面据此问一次「要打开的是现在的文件」（界面
分册「页面自己不触发核对」同口径）。宿主内的会话跳转（`assets_open_session`）
与引用核对另见本阶段的其它分册。

**不变的东西**：插件身份、命令、运行目录、更新链、解包白名单；右键入口与绑定协议；既有视图。

## 2. 宿主事实（参考源码，固定 SHA；标「待真机确认」的条目在合并前对照隔离实例）

1. **扩展进程没有任何文件动作入口**：`ExtensionContext` 的本地成员只有日志、命令登记、槽位更新、视图登记与打开；
   能力表里没有 `shell` / `dialog` / 保存对话框 / 打开路径。所以动作只能在主进程执行。
2. **宿主自己的另存为**：`dialog.showSaveDialog(窗口, { defaultPath })` 之后直接 `writeFile`（没有临时文件加改名），字节上限
   50 MiB；取消发生在写盘之前；「是否覆盖」完全交给对话框。本分册在它之上加严：目标已存在时自己再确认一次，写入走
   「同目录临时文件 + 改名」（§5.4）。
3. **宿主自己的打开**：先取真实路径，按**平台**查可执行 / 脚本后缀表（ darwin / win32 / linux 各一张），命中则弹确认框
   （默认按钮与 Esc 都是取消），再 `shell.openPath`；没有路径拒绝清单；不看可执行位，网页类文件也不问。本分册的后缀表
   逐字取自同一份源码（Windows 另加 `py` / `pyw`），但命中即拒绝、不给确认（安全规格：可执行文件禁直接运行）；
   此外带可执行位的文件直接拒绝、网页类文件打开前先问一次（§5.3）。
4. **宿主的「定位」**在 darwin 上走 `open`，不是 `shell.showItemInFolder`（待真机确认新版本是否已改）。本分册直接用
   `shell.showItemInFolder`，不依赖宿主的实现。
5. **聊天附件芯片没有打开 / 定位 / 另存为**：附件芯片点击只做应用内预览；这三个动作只在助手消息的文件链接菜单与工作流
   产物按钮上。也就是说，附件类资源在本功能之外没有「系统打开」的宿主先例。
6. **附件的存储形态**：上传 / 粘贴的附件是 `zcode-artifact://` 引用，落在 artifact 根的会话目录里，容器是 **data-URL 文本**
   （图片 / 视频）或原始字节（小文本附件）；宿主对它们只提供分块预览，PDF / 视频另有一份供播放的派生缓存。宿主里
   「把产物物化成可打开的文件」的先例只有工作流产物：写到宿主临时目录下的固定子目录，临时文件加硬链接、上限 20 MiB，
   没有找到清理逻辑。
7. 宿主声明 Electron 44；本分册用到的 `shell.openPath` / `shell.showItemInFolder` / `dialog.showSaveDialog` /
   `dialog.showMessageBox` / `clipboard.writeText` 都是其稳定接口。

## 3. 数据层加性扩展（worker）

### 3.1 定位符 `locator {generation, assetId}`

既有应答不变（`kind` 为 `artifact` / `inline` / `reference` 及各自字段），新增两个加性字段：

- `collection`：实体所在集合，`default` 或 `references`。
- `file`：`{path, sizeBytes, changed}`——实体对应的**真实本地文件**。仅当实体有文件引用副本、路径通过数据分册 §7.3
  的路径策略、且此刻 `lstat` 是常规文件（最后一个组件不是符号链接）时给出。`sizeBytes` 是此刻的大小；`changed` 为
  「副本记录的大小与此刻的大小都已知且不等」。它是给「打开 / 定位 / 复制路径」优先用的目标：提示词里的文件引用即使
  内嵌了全文，用户要打开的也是磁盘上现在的那个文件，不是当时的快照。

纯引用实体（没有任何带内容的副本）的既有分支改为**读盘判定**：路径此刻不存在回 `local_missing`；是符号链接、目录或
其它非常规文件回 `unsupported/not_regular_file`（扩展进程映射成 `unavailable`）；被路径策略拒绝仍回 `denied`。
`kind: "reference"` 的 `path` 与 `file.path` 是同一个值。

### 3.2 内容读取 `content {mode: "file"}`

给「打开」与「另存为」准备附件的原始字节（没有 `file` 时用）：

| 副本 | 做法 |
|---|---|
| artifact | 按数据分册 §7.2 解容器，**整段解码**（不截断） |
| inline data URL | 整段解码 |
| inline 全文（小文本附件） | 内嵌全文按 UTF-8 编码 |
| 文件引用 | `unavailable/reference_only`（引用类一律走 `file`） |

上限 `FILE_MAX_BYTES`（32 MiB，worker 常量，调用方不能抬高），超限回 `too_large`。成功应答
`{state: "ok", mode: "file", data（base64）, mime, sizeBytes}`。**不做声明类型与魔数的核对**：字节原样给出——
另存为保存的就是当时的附件，类型不符由用户自己判断。

## 4. 票据与结果（扩展进程 ↔ 主进程）

**票据** `<运行目录>/assets-ticket-<ticket>.json`，`ticket` 是 128 位随机数的 32 位十六进制。原子写（同目录点开头的
临时文件 + 改名）。大小 ≤ 4 KiB，有效期 60 秒，单次有效。主进程自己写的结果临时文件以 `.assets-result.tmp.` 开头，主进程启动时把这类残留
（改名之前进程就没了的）一并清掉；别的写入方的临时文件不归它清。逐字段：

| 键 | 类型 | 说明 |
|---|---|---|
| `v` | 恒为 `1` | |
| `ticket` | 32 位十六进制 | 必须与文件名一致 |
| `action` | `open` / `reveal` / `export` / `copy-path` / `ping` | |
| `createdAt` / `ttlMs` | 整数毫秒 | `ttlMs` 恒为 60000 |
| `source` | `reference` / `staged` | `ping` 不带。`reference`：磁盘上的真实文件；`staged`：扩展进程落好的暂存文件 |
| `path` | 绝对路径字符串 | `ping` 不带。只在这张文件与扩展进程内存里存在。分隔符用宿主平台的原生形态：数据层 locator 给出的引用路径是统一正斜杠的规范形（数据分册 §7.3），Windows 上由扩展进程在写票据前换成反斜杠——否则过不了下面校验表「规范化后与自身逐字相同」那一行 |
| `sizeBytes` | 非负整数 | `ping` 不带。主进程据此再校验真实文件 |
| `suggestedName` | 文件名 | `ping` 不带。1～120 个 UTF-16 码元，不含路径分隔符与控制字符，不是 `.` / `..` |

除表内按键外出现任何键即不合规。`ping` 的键集是 `v, ticket, action, createdAt, ttlMs`，其余四种是全部九个。

**结果** `<运行目录>/assets-result-<ticket>.json`，主进程原子写、扩展进程读出即删：

`{v: 1, ticket, state: "succeeded" | "cancelled" | "failed", error?, reason?, at}`。`error` 是总纲 §8 的错误码，
`reason` 是本分册 §5.5 的细分标记。结果里不出现路径。

## 5. 主进程：票据赎回

代码在主进程入口的会话资源中心区块内（冷文件，更新后需要完全重启才生效）。

### 5.1 监听的启停

- 功能开关为真**且** `shell` / `dialog` / `clipboard` 可用时保持一个运行目录监听（`fs.watch`）；开关关闭即撤销。
  不新增定时器：启停由热更节拍每拍调用的一次同步完成（它本就每拍被调）。
- 监听报 `error` 后关闭，距上次重建不足 10 秒不再重建（防「报错 → 重建 → 报错」忙循环）。
- 刚建立监听时扫一遍目录里已有的票据（错过的事件兜底）；建立之后的**下一拍**再补扫一次——`fs.watch` 刚返回时
  登记未必已经生效，那一瞬落盘的文件事件可能丢（macOS 上实测：紧接着写约丢百分之几，隔 20 毫秒以上再写没有丢过），
  补扫只管「建立时那一遍扫描」与「登记生效」之间落盘的票据。此外**不**周期性扫描目录（稳态零扫描；补扫不另起定时器）。
- 事件只对文件名匹配票据正则的触发赎回。赎回串行（一次只执行一个动作；另存为的对话框开着时后面的票据排队，
  轮到时已过期就按过期结算）。

### 5.2 读出即删与校验表

打开票据后按文件描述符核对（不跟随符号链接）：不是普通文件（目录、符号链接）或大小超过 4 KiB 的，删除、不读内容、不写结果；
读取量以打开时的大小为界。读出后立即删除，再按顺序校验；
任何一步不过都写 `failed`（表中「不写结果」的除外）并结束：

| 步骤 | 不合规时 | `error` / `reason` |
|---|---|---|
| JSON 解析、键集、类型、`v`、`ticket` 与文件名一致 | 形状不对 | `invalid_input` / `bad_ticket` |
| 时间：`createdAt` 不晚于当前 5 秒之后，且已过去的时间不超过 `ttlMs` | 过期或来自未来 | `expired` / `ticket_ttl` |
| 重放：最近 60 秒内赎回过的 `ticket` | 再次出现 | `expired` / `replayed`（重放记忆在读出时即登记、**只记通过形状与时效校验的票据**（畸形票重放本就会被拒，不占容量），**优先于**本表其余各步；容量至多 128 条，满员按合入顺序逐出最旧——容量本身是拒绝洪峰的防护，最早超出容量的票据因此失去重放保护） |
| 功能开关仍为真 | 中途被关闭 | 不写结果：关闭态不落任何文件（票据已在读出时删除，扩展进程同样已停） |
| 受信主窗口恰好一个（总纲 SA-09 的同一个计数） | 零个或多个 | `multi_window` |
| 路径字符串：长度 ≤ 4096、无控制字符、是绝对路径、规范化后与自身逐字相同（不含 `.` / `..` 段、无重复分隔符）、POSIX 不以 `//` 开头、Windows 不带 UNC / 设备命名空间 / 备用数据流 / 保留设备名 | 形状不对 | `denied` / `invalid_path` |
| `source` 为 `staged`：`path` 的**真实路径**必须等于 `<运行目录>/assets-staging/<ticket>/<name>` 的真实路径（任何一级被换成符号链接都对不上） | 越出暂存根 | `denied` / `outside_staging` |
| `source` 为 `reference`：路径不落在拒绝清单（数据分册 §7.3 的同一份清单，主进程留一份镜像，契约用例核对两边逐字相同；比较不分大小写，Windows 的每一段先去掉尾部的点与空格） | 命中 | `denied` / `deny_list` |
| `lstat`：存在 | 不存在 | `local_missing` |
| `lstat`：是常规文件，**不是符号链接**（目录、管道、套接字、设备同样拒绝） | 不是 | `unavailable` / `not_regular_file` |
| 大小：等于 `sizeBytes`，且不超过 `FILE_MAX_BYTES` | 变了 | `changed` / `size_mismatch` |
| | 超限 | `too_large` |

路径校验按平台各一套规则，实现上把 `path` 的实现作为入参，同一张用例表在 POSIX 与 win32 两套规则下各跑一遍
（工作包门禁的 Windows / macOS A/B；真机只有 macOS，见 §14）。表中「staged 真实路径」一行在 `lstat` 两行**之后**判：
末组件本身是符号链接时先报「不是常规文件」，两者的拒绝结果一致、只有原因标记不同。

### 5.3 执行

执行前取真实路径。`open` 在交给系统之前有两道门（都只在主进程；扩展进程只按后缀先拒一次）：

1. **可执行的一律拒绝** → `denied/executable_file`。两种命中：「路径本身」或「真实路径」的后缀落在本平台的
   可执行 / 脚本表里（§5.6）；或者 POSIX 上 `lstat` 的权限位里带任一可执行位（`mode & 0111`）——没有扩展名的二进制与
   脚本，后缀表看不到，系统会把它们交给终端运行。带 shebang 但没有可执行位的文本文件不算，照常交给编辑器。
2. **网页类文件先问一次**（§5.6 的网页类后缀：HTML / SVG 等）。交给系统默认应用就是执行其中的脚本，工作包约束
   「无确认不得执行 HTML / 脚本」：`dialog.showMessageBox`（警示、按钮「取消 / 打开」、默认与 Esc 都是取消），不选
   「打开」→ `cancelled`；对话框抛错也按 `cancelled`，不打开。其余动作（定位、另存为、复制路径）不执行内容，不问。

| 动作 | 做法 | 结果 |
|---|---|---|
| `ping` | 不碰文件 | `succeeded` |
| `open` | 过上面两道门之后 `shell.openPath(真实路径)` | 返回空串为 `succeeded`；否则 `unavailable/open_failed` |
| `reveal` | 只接受 `source: "reference"`（附件类没有原文件可定位：`denied/no_original_file`）；`shell.showItemInFolder(真实路径)` | 调用返回即 `succeeded`（接口不返回结果，不谎报失败） |
| `export` | §5.4 | |
| `copy-path` | 只接受 `source: "reference"`（staged 票据在票据形状层按 `bad_ticket` 拒）；`clipboard.writeText(真实路径)` | `succeeded` |

### 5.4 另存为

1. `dialog.showSaveDialog(主窗口, { defaultPath: suggestedName, properties: ["createDirectory", "showOverwriteConfirmation"] })`。
   默认名只取基本文件名、截到 120 个码元——与宿主一致。
2. 用户取消（或没有返回路径）→ `cancelled`。**到这里为止磁盘上没有任何新文件。**
3. 目标路径校验：形状规则与引用路径是同一个函数（绝对、规范化、结尾不带分隔符、长度与控制字符；Windows 不带备用数据流、
   不含保留设备名、拒绝设备命名空间），只多放开 UNC 路径——目标是用户在系统面板里选的，Windows 上直接选网络共享是正常
   用法；`\\.\`、`\\?\` 开头的设备命名空间仍拒绝；`lstat` 目标——是符号链接或目录 → `denied/unsafe_destination`；
   目标与源是同一个文件（设备号加 inode，或真实路径相同）→ `denied/same_file`。
4. 目标已存在且是普通文件 → **自己再确认一次**：`dialog.showMessageBox`（警示、按钮「取消 / 替换」、默认与 Esc 都是取消），
   不选「替换」→ `cancelled`。不依赖各平台保存面板自带的覆盖提示是否出现（待真机确认，§14）；在自带提示的平台上用户会
   被问两次，这是有意的取舍。
5. 写入：在目标所在目录新建点开头的临时文件（独占创建、权限仅本人），从源文件读（打开后 `fstat` 再核对是常规文件、
   inode 与大小同票据），写满后落盘、改名覆盖目标；目标原先存在时沿用它的权限位。改名之前发现目标**新出现**（对话框
   期间被别处创建、没经过确认）→ `denied/unsafe_destination`，不覆盖。任何一步失败：删除临时文件 →
   `unavailable/write_failed`。改名替换的是目录项本身，不会顺着符号链接写穿。

### 5.5 结果码全集

| `state` | `error` | `reason` | 页面怎么说 |
|---|---|---|---|
| `succeeded` | | | 各动作的成功提示 |
| `cancelled` | | | 「已取消」（另存为面板取消、覆盖确认取消、网页类文件确认取消） |
| `failed` | `invalid_input` | `bad_ticket` | 操作没有完成 |
| `failed` | `expired` | `ticket_ttl` / `replayed` | 主桥没有响应 |
| `failed` | `multi_window` | | 多个主窗口 |
| `failed` | `denied` | `invalid_path` / `outside_staging` / `deny_list` | 这个位置不能从这里操作 |
| `failed` | `local_missing` | | 原文件不在了 |
| `failed` | `unavailable` | `not_regular_file` | 不是普通文件 |
| `failed` | `changed` | `size_mismatch` | 文件变了 |
| `failed` | `too_large` | | 超过上限 |
| `failed` | `denied` | `executable_file` | 可执行文件不直接打开 |
| `failed` | `denied` | `no_original_file` | 保存在会话记录里，没有原文件 |
| `failed` | `denied` | `unsafe_destination` / `same_file` | 这个位置不能从这里操作 |
| `failed` | `unavailable` | `write_failed` / `open_failed` | 按 §9 原因表（各有专属句） |
| `failed` | `unavailable` | `internal` | 操作没有完成（执行链意外抛错时的兜底） |

（扩展进程的结果校验白名单另收 `disabled`：主进程在关闭态不写结果，该标记只是入口防御，实际不会出现在结果文件里。）

### 5.6 可执行 / 脚本后缀表

逐字取自宿主的同名清单（§2 第 3 条），按平台各一张，只在对应平台生效；Windows 另加 `py` / `pyw`（装了 Python 的
机器上双击就是运行，宿主清单里没有）。比较前基本文件名先做 NFKC 归一、去掉结尾的点与空格、转小写（宿主只做首尾
两步；不去掉结尾的点与空格，`x.command.` 交不出扩展名）。

- darwin：`app command tool terminal scpt scptd applescript workflow action pkg mpkg fileloc inetloc webloc mobileconfig
  jar osax prefpane`
- win32：`exe com bat cmd ps1 psm1 vbs vbe js jse wsf wsh hta lnk url scr pif msi msp reg cpl inf appref-ms
  settingcontent-ms jar py pyw`
- linux：`desktop sh run appimage jar`

扩展进程留同一张表（在写票据之前就拒绝，页面能立刻得到原因），主进程再查一遍；契约用例核对两处逐字相同，并等于
上面三张。

**网页类后缀**（打开之前先问一次，§5.3；只在主进程用，取法同上）：`html htm xhtml xht shtml svg svgz mht mhtml webarchive`。
与可执行表不相交：命中可执行表的是直接拒绝，不问。

### 5.7 日志纪律

只记票据号与结果码（`LOG("assets-action", ticket, "-> 状态[: 原因]")`）；不记路径、文件名、窗口标题；系统接口返回的
错误串可能含路径，不进日志。

## 6. 暂存文件（扩展进程）

附件类资源（`kind` 为 `artifact` / `inline`、且没有 `file`）没有可直接打开的真实文件，由扩展进程把 §3.2 的字节落成暂存文件：

- 目录 `<运行目录>/assets-staging/<ticket>/<suggestedName>`，目录权限仅本人（0o700），文件 0o600；先写同目录临时文件再改名。
- `suggestedName` 再收紧一次：只取基本文件名（去掉两侧的路径分隔符）、不超过 120 个码元、控制字符与无法成 UTF-8 的
  代理项替换成 `_`、冒号替换成 `_`（Windows 的盘符 / 备用数据流语法）、不是 `.` / `..`。
- **另存为用的暂存在结果到达后立即删除**（成功、取消、失败都删）；打开用的暂存保留给系统应用读取，下次有动作时顺带
  清理超过 60 分钟的，最多保留 8 份（超出按最旧删）。
- 激活时清掉上一代留下的整个暂存目录；关闭开关时删除整个暂存目录；零补丁与关闭态不建目录。
- 不新增定时器：清理只在「新建暂存」「激活」「关闭」三个时机做。

## 7. 主桥能力探测

`capabilities.actions` 不能靠「运行目录里有没有主桥文件」推断：插件更新后文件是新的、宿主里跑着的还是旧主进程（冷文件要
完全重启才换代），那时票据写了没人赎回。做法是一次往返：

- 激活时：零补丁 → `zero`；否则 `unknown`。
- 页面第一次取快照时 `unknown` → 写一张 `ping` 票据，转 `probing`；之后每次快照计数，连续 3 次快照还没等到结果 →
  `stale`。收到 `ping` 的**任何合形结果**（含 `failed`：结果文件只出自主进程校验过的赎回链，排队过期、被拒同样是
  桥活着的证据）转 `ok` 并通知视图重取。
- 快照的 `capabilities` 增加 `actionsReason`：`zero_patch`（零补丁）、`bridge_probing`（探测中）、`bridge_unavailable`
  （旧主进程或主桥没响应）。`actions` 只在 `ok` 时为真。
- 用户点「刷新」时 `stale` 退回 `unknown`，下一次快照再探一次（唯一的重试入口，不加定时器）。

## 8. 工具接口（扩展进程，页面可见）

除列出的字段外一律拒绝；`generation` 由页面回显，校验同既有工具（实例、代际、成员资格）。

| 工具 | 入参 | 成功 | 失败（`error: {code, reason?}`） |
|---|---|---|---|
| `assets_open` / `assets_reveal` / `assets_export` / `assets_copy_path` | `{assetId, generation, viewCurrent?}` | `{ok: true, actionRef, action, generation}` | 见下表 |
| `assets_action_status` | `{actionRef}` | `{ok: true, actionRef, action, status, error?, generation}`，`status` ∈ `pending` / `succeeded` / `cancelled` / `failed`；`error` 是 `{code, reason?}` 对象（与动作工具的失败同形），`cancelled/scope_changed` 只带 `reason` | 未知、过期或不属于本实例：`expired` |

`assets_copy_path` 是新增工具；工作包架构稿里的 `confirmedAction?` 在本文落地为 `viewCurrent`。

**写票据之前的同步失败**（页面立刻拿到结果，不产生动作）：

| 情形 | `code` / `reason` |
|---|---|
| 开关关闭、零补丁、探测中、旧主进程 | `unavailable` / `disabled`、`zero_patch`、`bridge_probing`、`bridge_unavailable` |
| `capabilities.actions` 为假 | `unavailable` / `actions_unsupported` |
| 实例未绑定、代际不符 | `scope_unbound`、`stale_generation` |
| 定位符：附件没了 | `artifact_missing` |
| 定位符：引用文件不在了 | `local_missing` |
| 定位符：被路径策略拒绝 | `denied`（带数据分册 §7.3 的 `deny_*` 标记） |
| 定位符：相对路径 / UNC / 设备命名空间（数据层的内部码 `unsupported` 带数据分册 §7.3 的形态标记，不出 worker） | `unavailable` 带同一个标记（`relative_path` / `unc_path` / `device_path`） |
| 定位符：非常规文件 | `unavailable` / `not_regular_file` |
| `file.changed` 为真且没有 `viewCurrent` | `changed` / `view_current_required` |
| 打开：后缀命中可执行 / 脚本表 | `denied` / `executable_file` |
| 打开：定位不到任何可用目标 | `unavailable` / `no_target` |
| 定位、复制路径：资源没有真实文件（附件类） | `unavailable` / `no_original_file` |
| 原始字节超限 | `too_large` |
| 在途动作已达上限（每个实例 4 个） | `busy` |

**动作账本**：`actionRef` 是 128 位随机句柄，登记在进程内句柄表（类型 `action`，只读不消费）。条目记票据号、动作、所属实例、
代际、状态与结果。待定动作超过 65 秒没有结果：另存为以外的按 `failed` 结算，`error.code` 为 `timeout`、不带原因标记
（另存为的对话框可以开很久，等主进程的结果，其待定条目保留 60 分钟——与暂存的保留时长对齐）；账本条目在定稿 10 分钟后
删除（另存为的待定条目 60 分钟）。**条目的删除只发生在账本清扫**：状态查询不按句柄期删条目（句柄期 10 分钟比另存为的
60 分钟先到，先删会把「面板刚关、结果在途」误报成 expired）。超过 60 分钟仍未到的结果不再有人认领（扩展进程忽略），
暂存留待下一次清理性时机（至多 60 分钟 / 8 份 / 激活或关闭）。实例释放（页面关掉）不在下面的作废清单里：已被读走的动作照常入账，只是不再有页面来取，
账本过期兜底。

**换绑、解绑、拒绝态、关闭开关**：这些实例上还没被赎回的待定动作（票据文件还在）立即作废——删票据与暂存、结算
`cancelled/scope_changed`；已被主进程读走的留给主进程收尾（另存为可能正开着对话框，暂存不能删），结果到达后照常入账，
只是不再有页面来取。

## 9. 页面

**入口**：详情栏（三种形态都有）的动作行与预览浮层的工具栏。卡片与列表行不加入口（避免误触）。

**按钮与启用条件**（四种资源形态 × 四个动作）：

| 条件 | 打开 | 定位 | 另存为 | 复制路径 |
|---|---|---|---|---|
| `capabilities.actions` 为假 | **不渲染**动作按钮，详情栏的说明行按 `actionsReason` 写原因（浮层里整组不显示） | 同左 | 同左 | 同左 |
| 已知不可用（`missing` / `denied` / `changed` / `unsupported` 四种里除 `changed` 外） | 禁用并写原因 | 同左 | 同左 | 同左 |
| 资源 `integrity` 不是 `mutable`（附件类） | 启用 | **禁用**：「保存在会话记录里，没有原文件」 | 启用 | **禁用**，同定位 |
| 资源 `integrity` 为 `mutable`（文件引用） | 启用 | 启用 | 启用 | 启用 |
| 同一资源有在途动作 | 禁用并显示「正在处理…」 | 同左 | 同左 | 同左 |

不摆假按钮：条件不满足时按钮要么禁用并说明原因，要么不渲染——本分册取「能力位为假不渲染、其余禁用并写原因」。
动作工具不进页面侧的并发上限表：页面按资源串行（同一资源一次只放一个动作），实例级的 4 个上限由扩展进程兜底回 `busy`。

**已变动的文件**：工具回 `changed` 时页面在详情栏的动作区里内联问一次「文件在磁盘上已经改变。要打开的是现在的文件。」，
用户确认后带 `viewCurrent: true` 重发；取消则什么都不做。提问期间同一资源的四个按钮都禁用。问题必须看得见：从预览浮层的
工具栏发起时先收起浮层（它是模态的，会盖住详情栏）；那份资源不在详情栏里时（浮层里前后切换过）先选进去；焦点落到
「打开现在的文件」。

**等待与结果**（页面不长轮询）：

- 结果靠视图通知到达（主进程写结果 → 扩展进程收讫 → 通知）。兜底两类触发：窗口重新获得焦点或重新可见（用户从系统
  对话框回来）、以及至多 6 次递增间隔的短查询（250 毫秒起翻倍）与 65 秒处的一次长查询。所有查询定时器在动作定稿、
  换绑、关闭时清零。
- 结果用现有的提示条：成功用弱提示，失败写具体原因（§5.5 与 §8 的映射，不用「操作成功」之类的泛化文案）；取消给
  一句「已取消」，唯一例外是因范围切换被作废的动作（`cancelled` + `scope_changed`）给专属句「范围已经切换，这次操作
  已取消。」。提示里不出现路径。状态查询本身超时/失败不按终态收口：保持待定并停掉短查询链，安排一次 30 秒后的补偿查询；补偿也失败才收口
  （超时落「主桥没有响应」，其余按原因表与兜底句）；补偿得到 pending 同样停在待定，终态靠视图通知与焦点兜底。
- 另存为待定期间按钮位置显示「另存为对话框已打开，请选择保存位置」。

**文案**（中英两套逐键对齐；键名前缀 `actions.`）：`open` 打开 / Open；`reveal` 在文件管理器中显示 / Reveal in File
Manager；`export` 另存为… / Save As…；`copyPath` 复制路径 / Copy Path；`pending` 正在处理… / Working…；
`pendingExport` 另存为对话框已打开，请选择保存位置 / The save dialog is open — choose where to save；
`ok.open` 已用默认应用打开 / Opened with the default app；`ok.reveal` 已在文件管理器中显示 / Revealed in the file
manager；`ok.export` 已保存 / Saved；`ok.copyPath` 路径已复制 / Path copied；`cancelled` 已取消 / Cancelled；
`changed.question` 文件在磁盘上已经改变。要打开的是现在的文件。/ The file on disk has changed. This opens the
file as it is now.；`changed.confirm` 打开现在的文件 / Open current file；`fail` 操作没有完成 / The action didn't complete。

原因文案按**句子**建键（`actions.reason.<句子>`；同义的标记共用一句），标记到句子的映射在 `saActions` 的
`SA_ACTION_REASON`；表外的标记按 `fail` 兜底，`code` 为 `denied` 而标记未知时落安全文案。`assets_action_status` 回
`expired`（条目已清理）按 `fail` 收口：那一刻分不清「没完成」与「完成了但结果拿不到」，不悬着、不谎报成功。

| 标记 | 中文 | 英文 |
|---|---|---|
| `zero_patch` | 当前是零补丁安装，不能操作文件。完整安装后可用。 | File actions need the full install — zero-patch mode can't touch files. |
| `bridge_probing` | 正在确认文件操作是否可用，请稍后再试。 | Still checking whether file actions are available — try again shortly. |
| `bridge_unavailable`、`timeout`、`ticket_ttl`、`replayed` | 主桥没有响应。更新插件后请完全退出，再重新打开 ZCode。 | The main bridge isn't responding. Fully quit and reopen ZCode after updating. |
| `multi_window` | 开着多个主窗口时不能操作文件。 | File actions aren't available while multiple main windows are open. |
| `invalid_path`、`outside_staging`、`deny_list`、`unsafe_destination`、`same_file`、`relative_path`、`unc_path`、`device_path`、数据分册 §7.3 的 `deny_*` 标记 | 出于安全，这个位置不能从这里操作。 | For safety, this location can't be used from here. |
| `local_missing` | 原文件已经不在磁盘上了。 | The original file is no longer on disk. |
| `not_regular_file` | 这不是普通文件，不能打开。 | This isn't a regular file, so it can't be opened. |
| `size_mismatch`、`view_current_required` | 文件在磁盘上已经改变。 | The file on disk has changed. |
| `too_large` | 文件超过可处理的大小上限。 | The file is over the size limit. |
| `executable_file` | 出于安全，可执行文件和脚本不从这里直接打开。可以另存为，或在文件管理器里打开。 | For safety, executables and scripts aren't opened from here. Save a copy, or open it from the file manager. |
| `no_original_file` | 这个附件保存在会话记录里，没有对应的原文件。可以另存为。 | This attachment lives in the session record — there's no original file. Use Save As instead. |
| `artifact_missing` | 附件内容已经不在了。 | The attachment content is gone. |
| `write_failed` | 没能写入所选位置。 | Couldn't write to the chosen location. |
| `open_failed` | 系统没能打开它。 | The system couldn't open it. |
| `busy` | 正在处理其它操作，请稍后再试。 | Another action is still running — try again shortly. |
| `scope_changed` | 范围已经切换，这次操作已取消。 | The scope changed, so the action was cancelled. |
| `actions_unsupported`、`disabled`、`bad_ticket`、`no_target` 及表外标记 | 操作没有完成。 | The action didn't complete. |

（数据层的 `unsupported` 可用性来自多种内部原因——占位实体、地址解不开、读取失败、路径解不出——这些资源的禁用句是
「此类文件暂不支持这样操作。」，不用「不是普通文件」。工具键 `actions.changed.cancel` 与 `actions.reason.no_file` 也在
界面键集内（取消按钮与附件类禁用标题）。旧扩展进程的快照没有 `actionsReason` 字段时，说明行沿用「文件操作将在后续
版本提供。」作兜底。）

（`disabled` 只出现在扩展进程的同步失败里：主进程在关闭态不写结果。）

## 10. 安全不变量（本分册新增，合并在总纲 §9 之上）

1. 页面不提供、也拿不到任何路径：工具入参只有 `assetId` / `generation` / `viewCurrent` / `actionRef`；应答与通知里没有路径。
2. 主进程**只信自己校验过的文件**：票据里的路径要过 §5.2 全表；暂存文件必须在暂存根内；引用文件必须是常规文件、不在拒绝清单。
3. 打开永不执行、不经确认不跑脚本：本平台的可执行 / 脚本后缀直接拒绝（两道：扩展进程、主进程；路径与真实路径各查
   一次）；POSIX 上带可执行位的文件直接拒绝（主进程）；网页类文件必须经用户在主进程的确认框里选「打开」（默认取消）。
4. 另存为永不静默覆盖：目标已存在必须经主进程自己的确认框；写入是临时文件加改名；取消不留任何文件。
5. 只读：不改原附件、不改引用文件的内容与修改时间（读用只读打开；源与目标相同直接拒绝）。
6. 零足迹：开关关闭时没有监听、没有暂存目录、不写任何文件；启用态只有 1 个目录监听、0 定时器，稳态 0 周期扫描
   （只有建立监听之后的下一拍补扫一次）。
7. 日志里只有票据号与结果码。

## 11. 兼容

| 情形 | 行为 |
|---|---|
| 零补丁（运行目录没有主桥） | `actionsReason: "zero_patch"`，四个动作禁用并说明原因；不写票据、不建暂存目录 |
| 旧主进程 + 新扩展进程（更新后没完全重启） | `ping` 没人应答 → `bridge_unavailable`，动作禁用并提示完全重启；点「刷新」可重探 |
| 新主进程 + 旧扩展进程 | 主进程的监听空转，不产生任何文件 |
| 旧 loader（没有本分册的主进程代码）更新到本版本 | 新增文件都在既有分发清单内（本分册不新增分发文件）；主进程入口是冷文件，需要完全重启 |
| 受信主窗口不是恰好一个 | `multi_window`，不执行 |
| 宿主重启 | 启动清理删除上一代的票据、结果与暂存目录；账本随扩展进程消失 |

## 12. 测试锚点（名字以此为准）

- 数据层：`ScopeIndex.locator`（`file` / `collection`）、`ScopeIndex.content` 的 `file` 模式、常量 `FILE_MAX_BYTES`。
- 扩展进程：工具 `assets_open` / `assets_reveal` / `assets_export` / `assets_copy_path` / `assets_action_status`；
  票据文件名与形状；暂存目录的建立与清理；`ping` 探测的三态。
- 主进程：`assetsActionsSupported`、`assetsTicketWatchSync`、`assetsTicketWatchClose`、`assetsTicketValid`、
  `assetsPathCheck`、`assetsDestCheck`、`assetsDenyCheck`、`assetsFileCheck`、`assetsIsExecutablePath`、`assetsRedeemTicket`、
  `assetsRunAction`、`assetsExportFile`、`assetsWriteResult`、`assetsPathExt`；常量 `ASSETS_EXEC_EXTENSIONS`、
  `ASSETS_ACTIVE_EXTENSIONS`、`ASSETS_DENY_*`。
- 契约用例：两处可执行后缀表逐字相同并等于 §5.6；网页类后缀等于 §5.6 且与可执行表不相交；主进程的拒绝清单镜像与
  数据层常量逐字相同；结果码与原因标记都在本分册的表内。

## 13. 验收映射

| 验收 | 证据类型 |
|---|---|
| Q13 文件夹 / 复制 / 另存为、取消 | 单测（含取消零残留、不覆盖无确认）+ 隔离实例真机（系统对话框由测试桩替答，见 §14） |
| Q15 任意路径、符号链接 / junction / UNC / 设备 / 编码、跨 scope 猜 ID | 单测：主进程校验表的正反例；票据被篡改与重放；`assetId` 不属于本实例 → `stale_generation`；暂存与赎回之间换文件 → `changed` |
| Q16 旧扩展 / 零补丁 | 单测：三态探测；零补丁不写任何文件 |
| 无执行 / 无上传 | 单测：可执行后缀两道拒绝、可执行位拒绝、网页类文件先问且默认取消；没有任何网络调用（静态守卫） |
| Windows / macOS A/B | 同一张路径用例表在 POSIX 与 win32 两套规则下各跑一遍；真机只有 macOS（§14） |

## 14. 已知取舍与待确认

1. **系统应用的真实拉起没有在无人值守下验证**：隔离实例里「打开」「定位」会让这台机器上的预览、访达真的弹出窗口，
   所以真机用测试桩在 Electron 调用边界替答（记录被调用的接口与参数形状、不真的启动系统应用）；另存为的保存面板同样
   由桩替答。接口边界之前的全链路（票据、校验、落盘、原子写、取消零残留、结果回传、页面提示）是真实执行的。
   真实拉起留给用户在自己机器上点一次确认。
2. **覆盖确认会问两次**（在自带覆盖提示的平台上）：有意的，见 §5.4。
3. **Windows 没有真机**：路径规则只有离线的 A/B 用例；`shell.showItemInFolder` 在 Windows 上的行为未实测。
4. **打开用的暂存文件会留在插件运行目录**（至多 8 份、60 分钟，下次有动作或下次启动时清），比宿主自己的派生缓存
   （没有清理）保守，但不是零。
5. **附件类资源没有「定位」**：它们在磁盘上只有宿主的内部容器，给用户看只会误导。需要原文件时走另存为。
6. **`.html` / `.svg` 等能带脚本的文档：打开之前问一次**（宿主自己不问）——工作包约束「无确认不得执行 HTML / 脚本」。
   默认取消；用户选「打开」之后交给系统默认应用，脚本在那个应用（通常是浏览器）里运行。清单只收「网页」这一类格式，
   XML / XSL 等没有收：它们多数由编辑器打开，宿主也不拦。
7. **与宿主清单的两处出入**：Windows 另加 `py` / `pyw`；比较前多去掉结尾的点与空格。两处都只收紧。
8. **超过 20 MiB 的内嵌附件四个动作都禁用**：扫描期它的可用性是「不支持 / 超限」（内嵌数据 20 MiB 上限），页面按
   「已知不可用」整行禁用；`file` 模式的 32 MiB 上限虽然够得着，也不为它破例——列表里的警示与动作区必须同一口径。
9. **还没探测过主桥时（`unknown`）按「主桥够不着」给原因**：三值枚举里没有「未探测」，就近归类；下一次快照就会探。
10. **拒绝清单是纯字符串判定**（数据分册 §7.3 同一口径）：目录型拒绝不识别「中间组件是符号链接」的绕过
    （`~/work/l` 指向 `~/.ssh` 时，字面路径不命中清单）——文件名规则（`id_rsa`、`.pem` 等）不受影响；
    文件本身的常规文件与符号链接判定照做。要收紧可在主进程对真实路径再过一次清单，留作后续加严候选。
11. **可执行 / 网页类判定只看文件名与（POSIX 的）可执行位，不做内容嗅探**：macOS 上无扩展名的 HTML 可能被
    LaunchServices 按内容判型用浏览器打开、Windows 上无扩展名的 PE 交给 ShellExecute——两类都沿袭宿主行为
    （宿主同样只查后缀），待真机证实后在验收记录里如实记结论。
12. **拒绝清单的覆盖面是产品判断**（R1 审查建议）：`credentials.json` 等常见凭据名不在清单内；清单加严要两侧
    （数据层与主进程镜像）同步并更新契约用例，留作后续候选，不在本阶段扩。
