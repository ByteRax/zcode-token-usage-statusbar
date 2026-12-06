# 会话资源中心 · 界面分册（Phase 3）

阶段范围：把 P2 的临时最小视图页换成完整界面（全部状态、类型导航、筛选、网格 / 列表 / 时间线、缩略图与预览、
手动选择范围），并补上界面依赖的工具层与数据层增量。参考是工作包的 UI 规格、交互原型与九张设计图：对照的是
**状态与布局**，不是像素硬编码；宿主主题以真机为准（见 §2）。

上位契约：[总纲](session-assets.md)（范围、身份、协议、工具接口、错误码、安全不变量）与
[数据分册](session-assets-data.md)（worker 协议、筛选、投影、内容读取）。本分册只定「页面怎么做、工具怎么补」；
与总纲冲突时以总纲为准。唤起与绑定链路见[唤起分册](session-assets-invoke.md)，本阶段不改它。

## 1. 职责与边界

**本阶段交付**

- 视图页 `plugins/zcode-token-usage-statusbar/extension-view-assets.js` 的完整界面（分片源码在 `src/assets-view/`，见 §3）。
- 工具层增量（`plugins/zcode-token-usage-statusbar/extension-assets.cjs`）：`assets_targets` / `assets_select_scope` /
  `assets_thumbnail` / `assets_preview` 从占位改为实现，新增 `assets_request_grant`，快照补未绑定应答与能力位（§4）。
- 数据层加性扩展（`plugins/zcode-token-usage-statusbar/assets_query.py`）：三个筛选取值与两个投影字段（§5）。

**不在本阶段**：文件动作（打开 / 定位 / 另存为 / 导出元数据）与一次性票据、宿主内的会话跳转
（`assets_open_session`）、磁盘缓存、与基线的性能 A/B 对账（P4）；用户文档与配置示例（P5）。`capabilities.actions`
在 P3 恒为假，页面不渲染任何文件动作按钮（不摆假按钮）。

**不变的东西**：插件身份、命令、运行目录、更新链、解包白名单；右键入口与绑定协议；工具入参的严格形状
（除列出的字段外一律拒绝）；「只读、不上传、不交给模型」。

## 2. 宿主事实（本阶段实证）

细则与证据入口见[宿主事实分册](session-assets-host-facts.md) §11。对界面有决定性的四条：

1. **宿主不向沙箱页注入任何 CSS 变量**。仓库现有三个视图页引用的 `--color-background` 这类名字在沙箱里取不到值，
   实际靠 `data-theme` 对应的字面量回退值显示颜色。宿主真正下发的是 **MCP Apps 标准样式变量**，放在
   `hostContext.styles.variables`（七十余个键），要由页面自己写到根元素上。
2. **主题变化即时推送**：宿主根元素的类或样式一变，就推一次 host-context-changed；但**订阅回调不带参数**
   （`window.zcode.subscribe` 的回调对工具输入、主题变化等事件都一样是空参调用），`window.zcode.hostContext` 是
   活的取值器——页面在回调里从桥上现读再重写变量（§6）。
   zai 主题（深 `#161616` 底、浅 `#f8f8f8` 底）**没有品牌色**：下发的「info / ring」都是黑白。
3. **图片能力齐全**：沙箱 CSP 的 `img-src` 放行 `data:` 与 `blob:`（PNG 与 SVG 作为图片源都实测可显示）；
   Canvas 2D、`createImageBitmap`、IntersectionObserver、ResizeObserver 都可用。SVG 只作为 `<img>` 的源，不作为文档。
4. **页面发起的资源读取另有上限**（单次八 MiB 加 MIME 白名单）。本功能不用那条路径：字节经视图工具结果回页面，
   这条路径没有额外上限，上限由总纲 §7 自定。

5. **工具结果的形状**：页面调视图工具拿到的是 MCP 的调用结果——处理函数返回的对象在 `structuredContent` 里；
   处理函数抛异常时宿主回 `isError: true` 加一段文字（不带错误码）。所以工具层的处理函数一律不抛、只回
   `{error: {code, reason?}}`，页面把 `isError`、畸形应答与异常一律归一成 `unavailable`，不把那段文字显示给用户。
6. **隐藏着的节点 `focus()` 无效**（真机取证）：详情分片先于框架区订阅状态，它渲染的那一刻抽屉还是 `hidden` 的，
   在那里把焦点移进去是空操作——真机上焦点停在卡片上，而离线 DOM 桩的 `focus()` 无条件成功、用例全绿。
   现在详情只记意图，由框架区把抽屉显示出来之后落定（§19）；DOM 桩按真机建模（隐藏、禁用、不在文档里、不可聚焦的节点
   `focus()` 不生效），并有自检用例。桩同时建模焦点转移：`focus()` 对失去焦点的元素派发 `focusout`（冒泡，`relatedTarget`
   是新位置，落到 body 上时为空），被移除的节点正聚焦时焦点落到 body 并派发 `focusout`（2026-12-06 引擎实测：派发时
   `activeElement` 已是新位置）。

另：视图页的视口就是侧栏窗格（真机缺省约 415 × 743），布局必须先按这个尺寸成立（§10）。

## 3. 页面源码结构与构建

`src/assets-view/[0-9][0-9]-*.js` 按文件名序拼接为 `plugins/zcode-token-usage-statusbar/extension-view-assets.js`
（`scripts/build_assets_view.py`，`--check` 防漂移，由 `sync_plugin.py` 串联调用）。产物仍是宿主按纯文本读取的
单文件沙箱页面；`.js` 后缀只为在野旧版解包器的放行规则，它不是 JavaScript，不要对它做语法检查。
分片源码不进分发清单。

| 分片 | 内容 |
|---|---|
| `00-head.js` | `<!doctype html>`（文档第一行，保证标准模式）、文件头注释（说明产物不是 JavaScript、只读、不联网、图标由脚本生成）、`<head>`、`<style>` 起始 |
| `05-css-tokens.js` | Token 别名、深色缺省与浅色覆盖的设计色板（§6）、基础重置、图标与数字等原子类 |
| `06-css-shell.js` | 应用壳、头部、范围条、KPI、类型导航、筛选条、视图栏、横幅、主区、骨架屏、页脚、遮罩、帮助、提示、窄屏规则 |
| `07-css-items.js` | 条目区：卡片、列表行、时间线分组、虚拟化定位、文件占位图、类型色调 |
| `08-css-detail.js` | 详情栏（侧栏与抽屉两种形态）、引用列表、范围选择器 |
| `09-css-lightbox.js` | 预览浮层；其后是固定的页面尾：`</style></head><body><script>` 与 IIFE 起始 |
| `10-i18n-base.js` | 取词器（`saI18n`）：语言选择、三张文案表的惰性合并、缺键回退、占位替换、单复数 |
| `12-i18n-core.js`、`14-i18n-items.js`、`16-i18n-preview.js` | 各模块自己的文案表（`SA_I18N_CORE` / `SA_I18N_ITEMS` / `SA_I18N_PREVIEW`，键互不相交，中英键集相同） |
| `20-util.js` | 元素、图标、格式化、文件占位图、剪贴板、定时器等工具（`saUtil`） |
| `30-api.js` | 工具调用封装（`saApi`）：超时、归一、代际回显、过期丢弃、并发上限 |
| `35-store.js` | 页面状态与订阅（`saStore`） |
| `36-skeleton.js` | 骨架构建（`saSkeleton`）：§11 的整棵结构一次建好 |
| `40-filters.js` | 筛选模型与工具参数互转（`saFilters`） |
| `45-actions.js` | 页面动作与数据流（`saActions`） |
| `50-shell.js` | 框架区渲染、骨架屏、遮罩、页脚、帮助弹层、范围选择器（`saShell`） |
| `60-items.js` | 条目区三种布局、虚拟化、选择与键盘（`saItems`） |
| `65-detail.js` | 详情栏、引用列表、动作（`saDetail`） |
| `70-thumbs.js` | 缩略图管线（`saThumbs`） |
| `80-lightbox.js` | 预览浮层（`saLightbox`） |
| `90-boot.js` | 启动、宿主接线、生命周期收尾；IIFE 结束、`</script></body></html>` |

纪律（与 `src/overlay/` 同款）：全部脚本在**同一个 IIFE 作用域**里；分片顶层只允许 `var` / `function` 声明，且初始化
表达式只能是字面量——不产生任何副作用，副作用只出现在 `90-boot.js` 末尾那一次 `saBoot.start()` 里。跨分片访问一律在
函数体内。模块对象以 `sa` 开头（`saI18n`、`saUtil`、`saApi`、`saStore`、`saFilters`、`saActions`、`saShell`、`saSkeleton`、
`saItems`、`saDetail`、`saThumbs`、`saLightbox`、`saBoot`）；常量以 `SA_` 开头；类名一律 `sa-` 前缀；行为钩子一律
`data-sa-*` 属性。文件里**任何位置**都不得出现 `<svg` 这段文本（含注释）——图标一律用 `createElementNS` 程序生成
（§18、§21 的静态守卫）。产物不暴露任何全局调试钩子。

**共享分片**（`00`、`05`–`09` 五个样式分片、`10`、`20`、`30`、`35`、`36`、`90`）由负责人维护；其余分片归各自模块，
互不相交。文案表是顶层字面量（`var SA_I18N_CORE = { zh: {...}, en: {...} };`），`saI18n.row` 第一次取词时把它们并进
总表——分片加载期没有任何登记调用。

**模块入口**（启动分片只认这些名字；新增入口要写进这里）：

| 入口 | 归属 | 职责 |
|---|---|---|
| `saSkeleton.build(doc)` / `saSkeleton.el(id)` / `saSkeleton.dispose()` | `36-skeleton.js` | 建 §11 的骨架并挂到 `doc.body`（幂等）、按 id 取节点、卸载 |
| `saActions.init()` / `saItems.init()` / `saDetail.init()` / `saThumbs.init()` / `saLightbox.init()` / `saShell.init()` | 各模块 | 各自挂监听、订阅状态；关闭时由同名 `dispose()` 全部解绑 |
| `saActions.start()` | `45-actions.js` | 取快照与首页；只在宿主就绪后调一次 |
| `saActions.onNotify(uri)` | `45-actions.js` | 状态通知的合并与重取（§9） |
| `saStore.subscribe(fn)` | `35-store.js` | `fn(state, changedKeys)`，同步通知；返回取消函数 |
| `saApi.*` | `30-api.js` | 工具调用；`saApi.abort()` 让在途回包全部作废并清掉超时定时器 |
| `saBoot.start()` / `saBoot.dispose()` | `90-boot.js` | 启动与关闭的唯一入口（§3 开头的顺序） |

页面脚本只使用下列浏览器接口（离线夹具照此实现，新增接口先补桩）：`document` 的 `createElement` / `createTextNode` /
`createElementNS` / `createDocumentFragment` / `getElementById` / `querySelector(All)` / `documentElement` / `body` /
`activeElement` / `hasFocus` / `title` / `execCommand` / `visibilityState` / `addEventListener`；节点上的 `appendChild` / `insertBefore` / `removeChild` / `remove` / `contains` /
`closest` / `querySelector(All)` / `parentElement` / `firstChild` / `lastChild` / `textContent` / `classList` / `hidden` /
`disabled` / `value` / `checked` / `type` / `title` / `id` / `className` / `setAttribute` / `getAttribute` / `removeAttribute` /
`hasAttribute` / `addEventListener` / `removeEventListener` / `focus` / `blur` / `select` / `getBoundingClientRect` /
`clientWidth` / `clientHeight` / `scrollHeight` / `scrollTop` / `style.setProperty`；全局的 `setTimeout` / `clearTimeout` /
`ResizeObserver` / `URL.createObjectURL` / `revokeObjectURL` / `atob` / `Blob` / `Image` / `createImageBitmap` /
`navigator.clipboard.writeText` / `window.zcode` / `window.addEventListener` / `window.innerWidth`。不使用 `innerHTML` 一类的
HTML 解析接口（§18）。

## 4. 工具层增量（扩展进程）

入参形状沿用总纲 §7；实现都在 `extension-assets.cjs` 的工具层。错误码只用总纲 §8 的集合，协议层的 `invalid_input`
不到页面（畸形入参一律回 `unavailable`，与既有工具同口径）。

### 4.1 快照的未绑定应答与能力位

- 未绑定的实例调 `assets_snapshot` **不再回错误**，改回 `{status: "unbound", scope: {kind: "", label: "", sessions: 0,
  membersComplete: true}, generation: 0, capabilities, entry, progress: null, counts: null}`。`entry.contextMenu` 为真表示运行目录里有主桥（不是零补丁模式）、
  右键入口可用；零补丁模式为假。页面据此决定未绑定遮罩写不写「也可以从右键菜单打开」。
- `capabilities.preview` 与 `capabilities.manualScope` 改为真；`actions` 在 P3 仍为假。
- 其余状态（含 `permission-denied`）的形状不变，只给 `scope` 加两个**加性**字段：`sessions`（成员会话数，整数；
  会话范围为 1，未绑定为 0）与 `membersComplete`（布尔；权威会话清单没取全——宿主列表中途失败或超过上限——时为假）。
  页面用前者显示「关联会话」指标，用后者显示「N+」与不完整提示；旧页面不读这两个键，不受影响。

### 4.2 `assets_targets`

入参 `{cursor?, project?, session?, parent?}`，后四个键互斥。不返回路径、工作区键或项目 id。

| 入参 | 行为 | 出参 |
|---|---|---|
| 无（或只带 `cursor`） | 项目列表，按宿主顺序 | `items: [{token, kind: "project", label, remote}]`、`nextCursor?` |
| `project: <项目令牌>` | 该项目的会话（含归档） | `items: [{token, kind: "session", label, archived}]`、`nextCursor?` |
| `session: <成员会话 id>` | 当前范围是项目范围且该会话是其成员时，为它铸一枚会话令牌 | `items: [会话令牌]` |
| `parent: true` | 当前范围是会话范围且它有所属项目时，为该项目铸一枚项目令牌 | `items: [项目令牌]` |

- 每页至多 60 条；游标与令牌都是**进程内句柄表**的随机 id（128 位随机数的十六进制，32 位小写），句柄表里才存页位置、
  项目 id、会话 id 与工作区键。令牌与游标本身不含任何标识——不编码、不签名、不可还原；页面拿到手的只是一个不透明字符串。
- **句柄表**只在扩展进程内存里：每条带到期时间（令牌十分钟、游标十分钟，按墙钟计，**不因使用续期**——反复浏览
  同一项目会重复铸造令牌），表满（一千条）时先清过期项、仍满则淘汰最旧的；扩展进程换代即全部失效。页面伪造、改写、
  把令牌当游标用（或反之）都只会得到 `expired`。
- 远程项目照列，标 `remote: true`（页面置灰并说明原因；真去选它是 `remote_unsupported`）。
- `session` 的成员资格按**绑定记录里的权威成员清单**判定，不从会话摘要反推（清单没取全时宁可 `scope_mismatch`）；
  通过后做一次权威读取——`readSession({view: "summary"})`——取 `workspacePath` 当工作区键（本机会话的工作区键
  就是它，总纲 §4），并双向核对该会话仍是本机 app 会话、仍归属当前项目。工作区键只进句柄表，不进给 worker 的
  成员清单（数据分册的成员校验拒绝路径类字段），也不进任何应答。
- 错误口径：**值不合形状**（类型不对、互斥键同给、`parent` 不是 `true`）→ `unavailable`；门面缺授权 → `denied`
  （门面调用本身会触发宿主的授权弹窗）；门面不可用 → `unavailable`；形状合法但前提不成立——`session` 不是成员、
  当前范围不是项目范围、`parent` 时当前范围不是会话范围或没有所属项目——→ `scope_mismatch`；句柄不存在、过期或
  类别不符 → `expired`。

### 4.3 `assets_select_scope {scopeToken}`

查句柄表、验到期 → 取回 Scope → **走与右键完全相同的权威校验**（唤起分册 §5.5）→ 绑定发起调用的那个实例：
代际自增、清空旧状态与旧 ID、`view.notify`。句柄先验明是令牌才消费，令牌用后即删（一次有效；校验没过同样作废）；
把游标误传给 `select_scope` 回 `expired`，但那个游标原样留着——「加载更多」不因为一次误传失效。不写应答文件（没有等待方）。
成功回 `{generation, status: "loading", scope}`——`loading` 是新范围的扫描还没开始时的诚实状态；页面不消费它，
以回包的 `generation` 为准重置并重取。
失败码：`expired`（句柄不存在或已过期）、`scope_mismatch`、`remote_unsupported`、`denied`、`unavailable`。
手动选择在多窗口下照常允许（它本来就是多窗口下的退路），不做窗口计数。

### 4.4 `assets_thumbnail {assetId, generation}` 与 `assets_preview {assetId, generation, mode, page?}`

- 都转 worker 的 `content`：`thumbnail` → `mode: "thumbnail"`；`preview` 的 `mode` ∈ `image / text / metadata`
  原样透传，`page` 接受但不落地（数据分册 §7 不分页）。
- 回包 = worker 应答去掉内部字段，加 `generation`：成功 `{generation, state: "ok", mode, …}`（`thumbnail` / `image` 带
  `data`（base64）/ `mime` / `sizeBytes` / `width` / `height`；`text` 带 `text` / `truncated` / `sizeBytes`；`metadata` 带
  `mime` / `sizeBytes` 与可选尺寸）；失败 `{generation, state: "<错误码>", reason?}`。`state` 与 `reason` 只能是数据分册 §7
  列出的，其余（含 worker 的 `stale_generation`、`timeout`、超限行）一律归一成 `unavailable`。
- worker 的应答有两种失败形态，工具层都要当失败转出：整帧抛错是 `ok: false` + `error: {code, reason}`；**内容层读不出来
  是 `ok: true` + `state: "<错误码>"`**（数据层把 `content` 的结果原样摊在应答上，不抛错）。只认前者等于把内容失败当成功
  回给页面——页面拿不到字节，只能按解码失败兜底（2026-12-06 真机取证：SVG 的缩略图位写着解码失败而不是「暂不支持这种
  图片格式」；当时离线用例的桩把内容失败写成了 `ok: false`，所以一直是绿的）。真实子进程用例钉住这一契约。
- worker 重启换代后，带着旧代际来的调用回 `{generation: <新代际>, state: "unavailable"}`：页面的代际回显照例发现
  代际不等，丢弃并整页重取（§9）。
- 每个实例同一时刻最多 3 个 `thumbnail` 在途、1 个 `preview` 在途；超出回 `busy`（页面自己也会限流，这是兜底）。
- worker 应答一行可达约 28 MiB（原图上限 20 MiB 的 base64）：读取侧按上限 + 1 字节有界读取，超限按
  `unavailable` 收口，不无限缓冲。

### 4.5 `assets_request_grant {}`（新增）

请宿主弹授权框：`ctx.grants.request()`（宿主 H12；宿主事实 §5）。**门面读取不会弹框**——未授权时宿主直接报
`not-granted`（2026-12-06 真机取证：原实现只做门面读取，点「去授权」只看到「未获得授权」）。随后用一次最小的门面读取
（`listProjects({})`）确认授权仍然有效：门面是授权的唯一权威。回 `{granted: true}` 或 `{granted: false}`（被拒 / 取消）；
授权框拿不到窗口（宿主报 `host-unavailable`）或门面故障 → `unavailable`；宿主没有 `grants.request`（较旧版本）时退回只做
门面读取（不弹框，只探测）；宿主能力缺失 → `unavailable/unsupported`。为真且该实例已绑定过范围时，对原范围重新做一次
权威校验并按换绑处理（代际自增、`view.notify`），页面随后重取即可恢复。模块不自己做授权界面、不写授权文件。

页面侧（`requestGrant` 动作）：`{granted: true}` → 整页重取；授权是在未绑定遮罩的选择器里申请的，重取后仍是未绑定就把
选择器重新打开（范围还在等人选），已绑定的实例重取后直接恢复、不开。`{granted: false}` → 提示「未获得授权」，选择器不关。
`unavailable` → 提示「无法弹出授权窗口：请到「新标签页 → 扩展」里授权」（宿主启动页给待授权的插件留一行
「需要授权 / 授权」，走同一只对话框），不重取。

### 4.6 能力帧与状态通知

`ext-status.json` 的 `sessionAssets` 键形状不变；授权被拒的既有处理（`revokeGrant()`）不变。

### 4.7 扫描推进（扩展进程自己做，页面不轮询）

worker 每次被调用只推进固定的一片扫描工作量（数据分册 §5）；没人调用，扫描就停在那里。页面只在收到通知时取数，
所以推进必须是扩展进程的责任：

- 工具层每次拿到带 `progress` 的应答（快照、列表、会话清单）后，若 `progress.state` 不是 `complete`，就为该 worker
  代理排一次推进：间隔约 40 毫秒后调用一次快照（只为推进扫描，结果丢弃），直到 `progress.state` 成为 `complete`、
  worker 出错或被取消。同一时刻每个 worker 代理至多一条推进链。
- 扫描完成时 `view.notify`（唤醒页面重取）；推进期间「已发现资源数」变化时也通知，但至多每秒一次。页面收到通知后
  按既有合并窗口重取，不自己起定时器。
- 推进链的定时器不阻塞进程退出；解绑、换代、授权被撤、实例停用、进程释放时立即清掉；用后的应答不再触发新的推进。
- 页面侧不变：扫描中显示已发现的内容与横幅，不转圈挡住列表（§8、§13）。

## 5. 数据层加性扩展（worker 的 `list`）

- `filter.timeFrom`：非负整数（毫秒时间戳）。匹配实体最近一次被引用的时间不早于它的资源。
- `filter.agent`：`"any"`（缺省）或 `"only"`（任一引用带 `agentRole`）。
- `filter.availability` 增加取值 `"unavailable"`：实体的可用性不是 `available`（其余取值不变）。
- Asset 投影增加两个字段 `sessionId` / `sessionTitle`（恒在；`sessionTitle` 可能是空串）：**选中引用**所属的根成员（界面上的「主会话」；
  选中引用的判定以数据分册 §5.8 为准——可用性最好的引用，并列取最新：
  卡片的会话行、列表的会话列、时间线按会话分组的依据）。同一条资源被多个会话引用时，其余会话只在引用列表里出现。
- 新键进入游标的筛选哈希；取值不合形状一律 `invalid_input`。排序不新增取值。

## 6. 主题、字号与字族

- **应用宿主变量**：启动时、就绪后与每次宿主通知（`window.zcode.subscribe` 的回调**不带参数**，与主题无关的事件
  也走它；回调入参一律不采信），从 `window.zcode.hostContext` 现读上下文，把 `styles.variables` 里 `--` 开头的
  字符串键（至多 200 个）逐个 `setProperty` 到 `document.documentElement`；同时把 `data-theme` 设为 `theme`
  （只认 `dark`，其余按浅色）。拿不到上下文时主题与语言保持现状（缺省深色、中文），不猜。`--font-sans` / `--font-mono` 是宿主的同名键，直接落下即生效。
- **字号**：页面声明 `--ui-font-size: var(--font-text-sm-size);`（宿主的界面字号设置随之变化），正文
  `font-size: var(--ui-font-size, 12px)`；其余一律相对单位。
- **别名**：`--sa-*` 每个别名都是 `var(<宿主标准变量>, <字面量>)`；字面量取本机实测值。深色是缺省一套
  （写在 `:root` 上——脚本执行前页面不闪白），`html[data-theme="light"]` 下另给一套。宿主给了变量就以宿主为准，
  没给（测试、旧宿主）才落到字面量。`color-scheme` 跟随 `data-theme`，下拉菜单与滚动条才与主题同色。

| 别名 | 宿主变量 | 深色回退 | 浅色回退 |
|---|---|---|---|
| `--sa-bg` | `--color-background-primary` | `#161616` | `#f8f8f8` |
| `--sa-card` | `--color-background-secondary` | `#202020` | `#ffffff` |
| `--sa-soft` | `--color-background-tertiary` | `#ffffff0d` | `#0d0d0d08` |
| `--sa-fg` | `--color-text-primary` | `#f3f3f3` | `#2d2d2d` |
| `--sa-muted` | `--color-text-secondary` | `#ffffff99` | `#2d2d2db3` |
| `--sa-faint` | `--color-text-tertiary` | `#ffffff66` | `#2d2d2d66` |
| `--sa-border` | `--color-border-primary` | `#ffffff1a` | `#0d0d0d1a` |
| `--sa-border-strong` | `--color-border-secondary` | `#ffffff26` | `#0d0d0d26` |
| `--sa-danger` | `--color-text-danger` | `#ff5c5c` | `#e03131` |
| `--sa-success` | `--color-text-success` | `#46bf72` | `#1e8a3e` |
| `--sa-warning` | `--color-text-warning` | `#ff8a30` | `#e07b00` |
| `--sa-thumb` | （无宿主变量）缩略图底 | `#252730` | `#eff1f5` |
| `--sa-scrim` | （无宿主变量）浮层遮罩 | `#08090cc9` | `#00000066` |

- **设计色板**（宿主不下发对应 token，取自原型与设计图）：写法与现有视图页的 `--mkt-accent: var(--color-primary, #4c6ef5)`
  同款——`var(<可覆盖的变量名>, <设计字面量>)`。强调色 `--sa-accent` 深色 `#80b4ff`、浅色 `#377de4`；强调底
  `--sa-accent-soft` 深色 `#263549`、浅色 `#edf4ff`；九类文件图标的色调 `--sa-tone-<type>` 取原型的色值。
- **UI 一致性棘轮**（`scripts/check_ui_consistency.py`，产物文件零基线）：颜色字面量只在 `var()` 回退位；
  `font-size` 只引用 `var(--ui-font-size` 或相对单位；`font-family` 以 `var(--font-sans` / `var(--font-mono` 开头；
  `z-index` 小于 1000；不出现内联 SVG 文本。

## 7. 文案与语言

- 语言只看 `hostContext.locale`：`"en-US"` 为英文，其余（含缺省）为中文，与浮层一致。切换即时：订阅回调里重渲染全部
  文案，不重取数据。
- 字典分片各自 `Object.assign` 进 `SA_I18N.zh` / `SA_I18N.en`；`saI18n.t(key, params)` 做 `{name}` 占位替换，缺键回退英文、
  再回退键名，不抛错。键按模块分段：`core.*`、`items.*`、`preview.*`、`actions.*`（文件动作：按钮、在途、成功 / 取消、
  「文件变了」的三句、失败与原因句；同义的原因标记共用一句，标记到句子的映射在 `saActions`，细则见[文件动作分册](session-assets-actions.md) §9）。
- 文件名可截断，但 `title` 与 `aria-label` 给全文。数字一律 tabular。时间格式：中文「MM-DD HH:mm」（当年省略年份，
  今天只给时刻）；英文「Dec 5, 22:36」。
- 标签文案：类型（图片 / 文档 / 表格 / 压缩包 / 代码 / 媒体 / 网页 / 演示 / 其他）、来源（用户上传 / 用户粘贴 /
  文件引用 / 来源未知）、可用性（可用 / 缺失 / 无权限 / 已变动 / 未知 / 不支持）、完整性（历史快照 / 当前引用）。

## 8. 页面状态机

状态取自 `assets_snapshot` 的 `status` 与页面自身推导（`filtered-empty`、`stale`）。打开与切范围时**立即**上遮罩并清空
旧数据、选择、详情、缩略图与在途请求（§9 的 `epoch`），筛选与搜索词回到缺省（布局与排序保留——它们是视图偏好，
与范围无关）。

| 状态 | 进入条件 | 条目区 | 可用操作 |
|---|---|---|---|
| `unbound` | 快照 `status` 为 `unbound` | 遮罩：「选择要查看的范围」 | 选择范围；`entry.contextMenu` 为真时附「也可以从项目或任务行的右键菜单打开」 |
| `loading` | 扫描中且还没有任何条目 | 骨架 + 「已发现 N」 | 选择范围 |
| `partial` | 扫描中已有条目，或绑定本身不完整 | 数据 + 顶部横幅「仍在扫描，已发现 N」 | 全部 |
| `ready` | 扫描完成、有条目 | 数据 | 全部 |
| `empty` | 扫描完成、全范围为 0、没有生效筛选 | 空态「此范围内没有资源」 | 选择范围、刷新 |
| `filtered-empty` | 扫描完成、筛选结果为 0、有生效筛选 | 空态「没有匹配的资源」+ 清除筛选 | 全部 |
| `permission-denied` | 快照 `status` | 遮罩「需要会话读取授权」 | 去授权（§4.5）、选择范围 |
| `unsupported-version` | 快照 `status` | 遮罩「当前宿主版本不支持资源中心」 | 无（该状态下能力位为假；页面按能力位渲染入口，不为这个状态写特例） |
| `remote-unavailable` | 快照 `status` | 遮罩「远程会话的资源暂不支持查看」 | 选择范围 |
| `error` | 快照失败且没有可显示的旧数据 | 空态「加载失败」+ 原因 | 重试；`manualScope` 为真时另有选择范围 |
| `stale`（标志） | 列表或快照刷新失败，但仍有**同一代际**的旧数据 | 保留数据 + 横幅「刷新失败，显示的是上次结果」 | 重试 |

权限失效、换绑、代际变化、`stale_generation` 回包：一律立即清空，不保留旧数据。刷新（同代际）保留滚动位置与仍然
存在的选中项。

## 9. 数据流与取消

- 页面只经 `saApi` 调工具。返回统一形状：成功 `{ok: true, data}`，失败 `{ok: false, code, reason}`；调用异常、超时
  （页面侧每次 15 秒兜底，计时器结算即清）都归一成 `{ok: false, code: "timeout" | "unavailable"}`。
- **代际回显**：每次调用带 `state.generation`；回包的 `generation` 不等就丢弃并整页重取快照。
- **过期丢弃**：`saApi.epoch` 在代际变化、切范围、重置时自增；发起调用时记下当时的值，回包时不同即丢弃——不渲染、
  不入缓存。在途的调用本身无法中止（宿主没有中止接口），所以「取消」= 丢弃回包 + 不再为它做任何后续工作
  （缩略图不解码、不建对象地址）。
- **通知驱动**：`onResourceUpdated(STATE_URI)` → 至多 500 ms 合并一次 → 重取快照。代际变了：重置后取首页；没变：
  更新状态与计数，并且当状态从扫描中变为完成时静默重取首页（保留滚动与选中）。页面不自行轮询。
- **分页**：首页 60 条；滚到距末尾两屏以内取下一页；`cursor_mismatch` 时回到首页重取。筛选、排序、集合变化即清游标
  重取首页；布局切换不重取。
- **并发**：同一时刻在途上限——`assets_list` 1、`assets_snapshot` 1、`assets_detail` / `assets_references` 各 1、
  `assets_thumbnail` 3、`assets_preview` 1。上限为 1 的工具后来的调用顶掉先来的（先来的按 `cancelled` 结算，回包丢弃）；
  缩略图与预览对同一资源的重复请求合并成一次。
- 换绑、关闭、停用后：在途回包全部丢弃，缩略图队列清空，对象地址全部回收，观察器与监听器全部解绑。

## 10. 布局与响应式

应用壳占满视口（纵向 flex，`body` 不滚动）：框架区固定在上，**条目区独立滚动**（`#sa-scroll`），页脚固定在下。
断点按窗格宽度：宽 ≥ 1000、中 600–999、窄 < 600；落在根节点的 `data-sa-width` 上，CSS 只认它。例外是三处按容器实际
内容宽度判断的容器查询（都不改 `data-sa-width`）：列表的极窄收列（§13，条目区不足 300 像素时再收掉状态列）、范围条的
提示收起（见下，范围条内容宽不足 322 像素、即窗格不足 360 时收起「本地项目 · 含归档」）与指标卡的上下排（见下，指标区
内容宽不足 280 像素、即窗格不足 300 时）。宿主允许把窗格拖到约 240 像素，
那时窄屏的三条轨道把名称列挤到只剩三个字，提示胶囊也把范围名称挤到只剩省略号。验收宽度 320 / 450 / 760 / 1280 都不得出现整页横向滚动，
239（窗格最小宽度）下三种布局都要可用。

- 窄屏的框架区要矮（真机侧栏只有七百多像素高）：头部、范围条各一行，KPI 2×2 紧凑，类型导航单行横向滚动，
  筛选条只留搜索框、「筛选」开关与布局切换（其余筛选项折叠在开关后面）。目标是框架区不超过 330 像素。
- 范围条恒为一行（2026-12-06 实验室量过）：范围名称单行、放不下用省略号，完整名称在 `title` 里；提示胶囊
  `#sa-scope-hint` 不收缩，范围条内容宽不足 322 像素时整枚收起。此前名称可折行：27 个字符的项目名在 320 宽折成两行、
  300 宽折成三行，54 个字符的项目名把范围条撑到 190 像素高。头部标题同样不折行（239 宽时标题块 77 像素，六个字差一两像素）。
- KPI 四项：全部资源（小字：唯一资源数或「已发现 N」）、图片、其他附件、关联会话。前三项的数字取当前集合的全范围
  分类计数（快照里的 `counts`，筛选后取列表应答里的 `counts`）；关联会话取快照 `scope.sessions`，`scope.membersComplete`
  为假时显示「N+」。窄屏时每张卡横排（标签在左、数字在右）；指标区内容宽不足 280 像素（窗格拖到最小约 240）时改回
  上下排——横排放不下「图标 + 标签 + 数字」，中文标签折出孤字（2026-12-06 真机取证：「全部资 / 源」）。
- 类型导航：全部 / 图片 / 文档 / 表格 / 压缩包 / 代码 / 媒体 / 网页 / 演示 / 其他，数字是**当前集合**的全范围分类计数；
  筛选结果数另在视图栏给出。较窄时在导航内部横向滚动。
- 视图栏：「显示 N / M 个资源 · 布局 · K 个不可用」（K 与「不可用」筛选同口径：已知不可用，不含未知；§12）与「清除筛选」
  （没有生效筛选时不显示）。这句分两段，各自不折行、只在段间的「·」处换行：窗格拖到最窄时原先在任意字间折行，
  「不可用」被拆成「… · 1 个不可」加一个「用」（2026-12-06 真机取证）。
- 页脚单行、超出省略：左侧「本地资源索引 · 完整 / 部分会话未纳入 / 仍在扫描 / 刷新失败 / 暂时读不到」（加载中只有前半；
  扫描中与失败时文字前有一个状态点），右侧「更新于 HH:mm · 只读，不修改原文件」，没有可显示的更新时间时是「—」。
- 详情：宽屏为右侧 312 像素栏；中屏为右侧滑出的抽屉（宽至多 380 像素，带遮罩，焦点进入，Esc 关闭）；窄屏为全屏抽屉。
  根节点 `data-sa-detail="none | side | drawer"`。
- 浮层层级（都小于 1000）：抽屉遮罩 20、抽屉 21、范围选择器 30、预览浮层 40、提示 50；帮助弹层 30（与选择器同级，
  文档序在前，选择器打开时压在它上面）。
- **框架区不参与纵向收缩**：整列是纵向 flex，主区 `flex: 1 1 0`（基准为 0，只吃剩余空间）、类型导航 `flex: 0 0 auto`。
  主区若按内容高度参与分配，条目超过一屏时整列就是负空间，框架区里唯一压得动的横向滚动导航会被挤到十来个像素
  （真机取证，102 个资源），标签胶囊被裁、可点区域只剩一条缝。

## 11. 组件与 DOM 契约

```
#sa-app.sa-app[data-sa-layout][data-sa-width][data-sa-phase][data-sa-detail]（遮罩显示时另带 data-sa-masked）
  header.sa-header
    div.sa-heading（span.sa-logo 图标 + div.sa-heading-text > div#sa-title.sa-title , div#sa-sub.sa-sub）
    div.sa-actions
      button#sa-scope-btn.sa-btn.sa-btn-ghost[data-sa-action="scope-pick"]（图标 + span#sa-scope-btn-label.sa-btn-label）
      button#sa-refresh-btn.sa-btn.sa-btn-icon[data-sa-action="refresh"]
      button#sa-help-btn.sa-btn.sa-btn-icon[data-sa-action="help"]
  section.sa-scopebar（span.sa-scope-icon , span#sa-scope-kind.sa-pill.sa-pill-accent , span#sa-scope-name.sa-scope-name ,
    span#sa-scope-hint.sa-pill.sa-pill-muted）
  section#sa-kpis.sa-kpis > div.sa-kpi[data-sa-kpi=all|image|other|sessions] ×4
    （span.sa-kpi-label > span.sa-kpi-label-text , strong.sa-kpi-num.sa-num , span.sa-kpi-sub）
  nav#sa-tabs.sa-tabs > button.sa-tab[data-sa-type][aria-pressed] ×10（图标 + span.sa-tab-label + span.sa-tab-count.sa-num）
  section.sa-filterbar
    label.sa-search（图标 + input#sa-search.sa-search-input[type=search]）
    button#sa-filter-toggle.sa-btn[data-sa-action="filter-toggle"][aria-expanded][aria-controls="sa-filter-row"]
      （图标 + span#sa-filter-toggle-label.sa-btn-label + span#sa-filter-count.sa-badge.sa-num[hidden]）
    div#sa-layout-seg.sa-seg[role=group] > button.sa-seg-btn[data-sa-set-layout][aria-pressed] ×3（图标 + span.sa-seg-label）
  div#sa-filter-row.sa-filter-row[hidden]
    select#sa-f-session、#sa-f-source、#sa-f-time、#sa-f-status、#sa-f-archived、#sa-f-sort（.sa-select）
    label.sa-check ×2（input[type=checkbox]#sa-f-agent、#sa-f-refs + span.sa-check-label）
  div.sa-viewbar > span#sa-result.sa-result（span.sa-nowrap × 1–2，段间是文本节点「 · 」）, button#sa-clear.sa-btn.sa-btn-ghost[data-sa-action="clear-filters"][hidden]
  div#sa-banner.sa-banner[hidden][role=status]
    （span.sa-banner-icon , span#sa-banner-text , button#sa-banner-retry.sa-btn[data-sa-action="retry"][hidden]）
  main#sa-main.sa-main
    section#sa-scroll.sa-scroll[tabindex=0]（滚动容器）
      div#sa-canvas.sa-canvas（虚拟化的行都挂在这里）
    div#sa-overlay.sa-overlay[hidden]（骨架屏 / 空态 / 出错；与滚动区同格叠放）
    aside#sa-detail.sa-detail[hidden][aria-label]
      div.sa-detail-head（div#sa-detail-title , button#sa-detail-close.sa-btn.sa-btn-icon[data-sa-action="detail-close"]）
      div#sa-detail-body.sa-detail-body
  footer.sa-footer > span#sa-foot-left.sa-foot , span#sa-foot-right.sa-foot
  #sa-mask.sa-mask[hidden]（未绑定 / 无权限 / 不支持 / 远程；显示时除头部与遮罩外的直接子节点都不渲染）
    div.sa-mask-card（span.sa-mask-icon , div#sa-mask-title , div#sa-mask-text , div#sa-mask-actions）
  #sa-drawer-mask.sa-drawer-mask[hidden]（抽屉形态详情的遮罩，点击关闭）
#sa-help.sa-help[hidden][role=dialog]（div#sa-help-title , div#sa-help-lines , button#sa-help-close[data-sa-action="help-close"]）
#sa-picker.sa-picker[hidden][role=dialog][aria-modal=true] > div.sa-picker-dialog
  （div.sa-picker-head：button#sa-picker-back[data-sa-action="picker-back"]、div#sa-picker-title、div#sa-picker-sub、
   button#sa-picker-close[data-sa-action="picker-close"]；label.sa-search.sa-picker-search > input#sa-picker-query；
   div#sa-picker-list.sa-picker-list；div.sa-picker-foot：div#sa-picker-error、button#sa-picker-grant[data-sa-action="grant"]、
   button#sa-picker-more[data-sa-action="picker-more"]）
#sa-lightbox.sa-lightbox[hidden][role=dialog][aria-modal=true] > div#sa-lb-dialog.sa-dialog
  （div.sa-dialoghead：div.sa-dialoghead-text > (div#sa-lb-name , div#sa-lb-sub) , button#sa-lb-close[data-sa-action="lb-close"]；
   div#sa-lb-body.sa-lb-body[tabindex=0]；div.sa-dialogfoot：button#sa-lb-prev、#sa-lb-next、#sa-lb-zoom-out、
   span#sa-lb-zoom.sa-num、#sa-lb-zoom-in、#sa-lb-fit[data-sa-action="lb-fit"]、
   div#sa-lb-fileactions.sa-dialogfoot-group[hidden]（文件动作组：button#sa-lb-open[data-sa-action="file-open"]、
   #sa-lb-reveal[file-reveal]、#sa-lb-export[file-export]、#sa-lb-copypath[file-copypath]，各含一个 span.sa-btn-label，
   id 为 `<按钮 id>-label`）、#sa-lb-copy[data-sa-action="lb-copy"]）
#sa-toast.sa-toast[hidden][role=status]
```

骨架由 `saSkeleton.build()` 用 `createElement` 一次性建好（不解析 HTML）。结构、类名与钩子如下，样式分片与条目区
分片都按它写；改这里要同时改三处。

事件一律委托在 `#sa-app`（以及弹层各自的根）上，按 `data-sa-action` / `data-sa-id` / `data-sa-type` /
`data-sa-set-layout` / `data-sa-group` / `data-sa-token` 分发；行上的选择、键盘同理。动作名固定如下，新增要写进本节：

| 动作 | 位置 | 行为 |
|---|---|---|
| `scope-pick` | 头部按钮、遮罩 | 打开范围选择器（§17）；宿主不支持手动选择时不动 |
| `refresh` | 头部 | `assets_refresh`；转圈到通知到达或超时；遮罩显示时（未绑定 / 无权限 / 不支持 / 远程）按钮隐藏——没有可刷新的范围 |
| `help` / `help-close` | 头部、帮助弹层 | 开关帮助弹层 / 关闭 |
| `filter-toggle` | 筛选条 | 展开或折叠筛选行（首次展开时取会话选项） |
| `clear-filters` | 视图栏、空态 | 清筛选与搜索（保留布局）并重取首页 |
| `retry` | 空态、横幅、遮罩 | 重取快照与首页 |
| `grant` | 遮罩、选择器 | `assets_request_grant` 后重取 |
| `detail-close` | 详情、抽屉遮罩 | 关闭详情 |
| `preview` | 详情缩略图、详情按钮、条目 | 打开预览浮层（§15） |
| `copy-name` | 详情 | 复制文件名（§16） |
| `scope-session` / `scope-project` | 详情、引用行 | 切到该会话 / 该项目的范围（§17） |
| `refs-more` | 详情 | 引用列表取下一页 |
| `picker-back` / `picker-close` / `picker-more` / `picker-whole` | 范围选择器 | 返回上一级 / 关闭 / 取下一页 / 选中整个项目（§17） |
| `lb-close` / `lb-prev` / `lb-next` / `lb-zoom-in` / `lb-zoom-out` / `lb-fit` / `lb-copy` / `lb-retry` | 预览浮层 | §15 |
| `file-open` / `file-reveal` / `file-export` / `file-copypath` | 详情栏动作行、预览浮层工具栏 | 发起对应的文件动作（[文件动作分册](session-assets-actions.md) §8、§9） |
| `file-confirm` / `file-cancel` | 详情栏动作区 | 「文件变了」内联提问的确认 / 取消 |

条目行的选中、双击打开与时间线分组头的折叠不走 `data-sa-action`：选中与打开按 `data-sa-id` 分发，分组头按
`data-sa-group` 分发，布局切换按 `data-sa-set-layout` 分发，类型导航按 `data-sa-type` 分发；「取下一页」由滚动
接近末尾触发（§13），不是按钮。

帮助弹层四行：范围从哪来（右键行或手动选择）、只读（不修改原附件）、索引是本机的（不联网、不上传）、
文件操作（打开、定位、另存为、复制路径）在本机执行，不联网、不上传。Esc 或点击外部关闭，关闭后焦点回到帮助按钮。

## 12. 筛选、搜索、排序与分页

筛选状态是页面状态的 `filters` 一项；`saFilters.toParams(filters, sort, now)` 把它变成 `assets_list` 的入参
（`sort`、`limit` 与可选的 `filter`），缺省值不传。

| 控件 | 取值 | 映射 |
|---|---|---|
| 类型导航 | 全部或九类之一 | `filter.type` |
| 搜索 | 文件名子串 | `filter.query`（去首尾空白；超过 200 字符不发请求，提示过长）；输入后 250 ms 防抖 |
| 会话 | 全部或某个成员（只在项目范围出现） | `filter.session` |
| 来源 | 全部 / 上传 / 粘贴 / 引用 / 未知 | `filter.source` |
| 时间 | 全部 / 今天 / 近 7 天 | `filter.timeFrom`（本地零点 / 当前时刻减七天） |
| 状态 | 全部 / 可用 / 不可用 / 缺失 / 无权限 / 已变动 / 不支持 / 未知 | `filter.availability`（`unavailable` = 已知不可用） |
| 归档 | 全部（含归档）/ 仅未归档 / 仅已归档 | `filter.archived` = `include / exclude / only` |
| 仅子代理来源 | 开关，缺省关 | `filter.agent` = `only` |
| 显示文件引用 | 开关，缺省关 | `filter.collection` = `references` |
| 排序 | 最新优先 / 文件名称 / 大小 / 类型 | `sort` = `recent / name / size / type` |

- 「不可用」= 已知不可用的四种：缺失 / 无权限 / 已变动 / 不支持。`unknown` 是文件引用核对前的常态（数据分册 §5.7、§8：
  核对后没变也回到 unknown；页面自己不触发核对，核对属于文件动作），不算不可用——否则勾上「显示文件引用」后没核对过的
  引用全都显示成不可用（2026-12-06 真机取证：旧口径下视图栏把核对前的引用全计入「N 个不可用」）。未知的资源在网格里
  与可用资源同样挂引用数，在列表的状态列里写「未知」、不用警示色；视图栏的不可用计数与筛选用同一口径——页面侧是
  一张白名单 `saItems.unavailableKinds`（就是这四种），卡片 / 列表行的警示与视图栏计数都走它。不写成「不是 available
  也不是 unknown」：那样比数据层的表宽，数据层以后多出一种取值两边就分叉。
- 「筛选」开关上的徽标是生效的筛选项数（类型、搜索、两个开关都算）。折叠筛选行不改变已生效的筛选。
- 任一筛选或排序变化：清游标、取首页、回到滚动顶部；选中项不在新结果里就取消选中。
- 空结果时视图栏的「清除筛选」与空态里的按钮做同一件事。
- 会话下拉的选项来自 `assets_sessions`：筛选行第一次展开时取，至多取到 300 个成员；没取全时末项是一条例外的
  「其余成员未列出」说明项（不可选）。会话范围不出现这个下拉。

## 13. 条目区：网格 / 列表 / 时间线与虚拟化

三种布局都先摊平成**等高的行**，再只挂载滚动窗口附近的行（上下各过扫 600 像素）。行用绝对定位加
`transform: translateY()`，行高是 JS 常量（同时写进行内联的 `height`），CSS 不另记一套。

| 布局 | 行 | 行高 |
|---|---|---|
| 网格 | 每行 `perRow` 张卡片；`perRow` 由容器宽算出（卡片最小 140、最大 220 像素，间距 10） | 缩略图高（卡片宽 × 10 / 16）+ 86 |
| 列表 | 第 0 行是表头 `.sa-listhead`（名称 / 来源 / 会话 / 大小 / 时间 / 状态），之后每条一行 | 48（表头 32） |
| 时间线 | 分组头 + 组内每条一行 | 分组头 36 + 组间距 10，条目行 48；末尾哨兵行 36 |

- **时间线分组**：项目范围按「主会话」分组——分组键是 Asset 的 `sessionId`，显示名用 `sessionTitle`（标题不保证唯一，
  不能按标题分组；没有 `sessionId` 时退回按标题），组间按组内最新时间降序；会话范围按**日期**
  分组（数据契约里没有轮次序号，按日期是规格允许的回退），最新的一天在最前。组内沿用当前排序。分组可折叠。
- **卡片**（`.sa-card[data-sa-id][tabindex=0][role=button][aria-selected]`）：`.sa-thumb`（图片且可用时有
  `img.sa-thumb-img`——等比完整显示（`contain`），比例不是 16:10 的图在缩略图底色上留边、不裁切，
  否则是 `.sa-fileart` 占位：类型图标 + 扩展名）、左下角 `.sa-tag`（「N 次引用」，已知不可用时是
  「不可用」警示色；未知的引用与可用资源同样挂引用数，§12）、`.sa-meta`（`.sa-fname`、「大小 · 来源」、项目范围多一行会话标题、末行时间与「缺失」）。
- **列表行**（`.sa-listrow[data-sa-id]`）：`.sa-listfile`（类型图标 + `.sa-fname` + `.sa-listsub`「N 次引用」）与五列
  （`.sa-col-source / -session / -size / -date / -status`）。已知不可用的资源在次要行再挂一段带警示色的「· 缺失」
  （文案同状态列，原型同此）：状态列在中屏（时间线在中屏与窄屏）由样式收起，收起后行里否则没有任何提示；未知的引用
  不带（§12）。表头（`.sa-listhead`）的列类名与行逐列相同（「名称」多一个
  `.sa-col-name`，「时间」两边都是 `-date`）：按宽度隐藏列是按类名写的，表头必须跟着行同进同退。窄屏隐藏来源、会话、时间三列（轨道数随可见列数定为
  三条），中屏隐藏会话与状态。时间线的条目行与列表行同结构：不设会话列（会话就是分组头），状态列宽屏保留、
  中屏与窄屏由样式收起。
- **极窄收列**（2026-12-06 真机取证）：窗格拖到最小（239）时窄屏的三条轨道把名称列挤到约 50 像素，行里只剩「im…」。
  `#sa-scroll` 声明为尺寸容器，容器不足 300 像素时列表再收掉状态列、只留 名称 / 大小两条（与时间线的窄屏行同形）。
  这条规则复用窄屏前缀、与窄屏轨道规则同特异度，必须写在它之后。次要行 `.sa-listsub` 不折行（省略号）：行高是定值，
  折行会压到下一行上。
- **加载骨架**：`partial` / `loading` 且尚无条目时，状态层里放 12 个 `.sa-skel` 占位。
- **末尾哨兵**：还有下一页时最后是一行 `.sa-more`（「加载中…」或「已全部加载」不显示）。
- **选择**：单击或空格选中（同步到详情）；已选中时回车、双击或 `.sa-thumb` 上的回车打开预览；上下左右在条目间移动
  焦点（列表与时间线上下，网格四向；列表与时间线上 Home / End 到首尾）。选中项用 `--sa-accent` 描边；`.sa-selected`。
- 筛选、搜索、排序变化后滚动回顶部；同代际刷新保持滚动位置；选中项因滚动出窗而被卸载后，重新挂载时状态要对。

## 14. 缩略图

- **谁有缩略图**：`type` 为图片、可用、`hasContent` 的资源；其余一律占位。数据层只发 PNG / JPEG / GIF / WebP 的字节
  （SVG、BMP、AVIF、HEIC 等回 `unsupported_mime`），页面照实显示原因，不假装有图。动图只显示第一帧。
- **管线**：条目行挂载时 `saThumbs.attach(box, asset)` 登记；调度器同一时刻最多 3 个在途，可见优先（后挂载的先）；
  `assets_thumbnail` → base64 解码 → `createImageBitmap`（不可用时退回 `Image` 加临时对象地址）→ Canvas 缩到长边
  320 → `toBlob`（先 WebP 0.85；超过 128 KiB 降到 0.6，再超就把长边降到 200；仍超则占位「缩略图过大」）→ 对象地址 →
  写进卡片的 `img`。行卸载时 `detach`：排队中的取消，在途的回包只进缓存不落到任何卡片。
- **缓存**：按资源 id 记成功结果的对象地址，LRU 至多 240 张（正在卡片上显示的不淘汰，可临时超出，规模受虚拟化
  窗口约束）；淘汰、`reset()` 时立刻 `revokeObjectURL`。
  失败结果也短记（同一页面生命周期内不重试），记原因。
- **占位与原因**：不可用资源「原文件不可用」；`unsupported_mime`「暂不支持这种图片格式」；`too_large`「图片过大」；
  `denied`「无权限」；`timeout` / `unavailable` / `busy`「缩略图暂不可用」；`artifact_missing`（列表之后文件没了）
  「原文件不可用」。**解码失败**（`createImageBitmap` 拒绝、回退路径 `Image` 触发 `error`）与契约外的码是
  「无法解码这张图片」：数据层只发 PNG / JPEG / GIF / WebP 的字节并核过魔数，解不开是内容的事，原文件在——2026-12-06
  真机取证：解码器抛的是 DOMException 而不是字符串错误码，曾落进「原文件不可用」的兜底，文件在、状态列写「可用」
  的卡片挂着「原文件不可用」。回退路径（宿主没有 `createImageBitmap`）只认 `onerror`：文件头完好、数据坏的图在那条
  路径上会落成一张空白缩略图而不是占位（宿主事实 §11）。工具回包的 base64 不合法（契约外；worker 的 base64 由标准库
  生成）时按 `unavailable` 占位「缩略图暂不可用」：`saUtil.b64ToBytes` 解不出回 null、不抛——缩略图与预览都是在 Promise
  回调里同步调它的，抛出去就是一条没人接的拒绝。
- 换绑、清空、关闭后队列与缓存全清。页面侧缩略图只在内存里，P3 不落盘。

## 15. 预览浮层

从详情或条目打开；打开时记下触发元素，关闭后焦点回去。浮层打开期间背景不可滚动。

- **图片**（`mode: "image"`）：`assets_preview` → base64 → Blob → 对象地址 → `img.sa-preview-img`。缩放 0.5–3 倍
  （按钮步进 0.25，滚轮步进 0.1，「适应」回到 1 倍 = 适应窗口，只缩不放：小于窗口的图保持原尺寸）；大于 1 倍时容器可滚动，按住拖拽平移
  （指针捕获）。同一时刻只保留一个对象地址，切换或关闭即回收。解不开的图（回包核过魔数）是失败态「无法解码这张图片」
  并立刻回收地址（§14 同一条口径），不写「原文件不可用」；「重试」保留。回包的 base64 不合法（契约外）同样写
  「无法解码这张图片」，不建对象地址（§14）。判定有两条：`img` 触发 `error`；`load` 之后拿
  这张已解码的 `<img>` 铸一次位图当探针，被拒绝就是解不开——只认 `error` 不够：Chromium 对文件头完好、数据坏的位图照样
  派发 `load`（画面空白、`img.decode()` 一直不结算），2026-12-06 真机取证时这种图的预览是一片空白、缩放工具栏照常可用。
  探针不把字节重新解码一遍，铸出的位图随手关掉，浮层关掉之后才到的拒绝不再写状态；宿主没有 `createImageBitmap` 时
  不探（宿主事实 §11）。状态提示替换内容区时工具栏跟着同步——没有图就没有缩放：解码失败后缩放、适应置灰
  （同日真机取证：提示换上来了，三个按钮看着还能点，点了没反应）。
- **文本**（`mode: "text"`）：`<pre class="sa-preview-text">` 只经 `textContent` 写入；显示截到前 100 行、每行前 200 列，
  超出时顶部说明「仅显示前 100 行」或「每行只显示前 200 列」；回包 `truncated` 为真时说明「内容较长，只显示前
  64 KB」。CSV 类（表格类型）另截到 20 列（列 = 逗号分隔的字段，不是 20 个字符）。HTML / Markdown / SVG 源码只作
  纯文本显示，绝不渲染。浮层打开期间背景不可滚动，由浮层结构（固定定位的遮罩层、焦点只在浮层内循环）保证。
- **其余类型**：文件属性预览——类型、大小与一句「此类文件暂不支持在线预览」，属性取自列表投影，不发请求
  （工具层的 `mode: "metadata"` 保留，P3 页面不调）。
- **前后切换**：在当前已加载条目里**可预览**的（图片可用，或文本类可用）之间移动；到头按钮置灰。
- **键盘**：Esc 关闭；← / → 切换；`+` / `-` 缩放；`0` 适应；Tab 在浮层内循环（焦点陷阱）。
- **焦点圈**：浮层开着时焦点不出浮层。键盘都在浮层根上监听，焦点一出去整圈键盘失灵，而鼠标把焦点弄丢有三条路
  （2026-12-06 真机取证，后台窗口与焦点仿真两种模式一致）：点置灰的按钮、点标题这类不可聚焦的地方、点「重试」
  （按钮随即被移除）——三条路都让焦点落到 body。所以浮层根上另听 `focusout`：焦点要落到浮层外面（`relatedTarget`
  不在浮层里，或是空）就拉回来，先回刚失去焦点的那个元素（它已被移除、置灰或藏起来时聚焦不上），不行就落到内容区
  （`tabindex=0`）；状态提示换掉内容区之后再补看一眼（被移除的聚焦节点不一定派发 `focusout`）。只在本页面仍有焦点
  （`document.hasFocus()`）时拉：焦点是去了宿主的别的文档（点了视图外面）时不拦。浮层关闭时主动把焦点送回触发元素，
  那时浮层已经不算开着，不拦。
- **复制文件名**：`navigator.clipboard.writeText`，失败时退回临时 `textarea` + `execCommand("copy")`，都失败给提示
  「剪贴板不可用」；成功给「已复制文件名」。不展示假成功。
- 不可用资源不能打开预览（按钮置灰并给原因）。
- **文件动作工具栏**（P4）：浮层脚部的动作组（打开 / 定位 / 另存为 / 复制路径）随 `capabilities.actions` 与当前资源
  显隐、启用，判定与详情栏同源（`saActions.fileGate`）；另存为待定期间该按钮的 label 与 title 显示「另存为对话框
  已打开，请选择保存位置」。复制文件名保持在工具栏末项——Tab 循环与焦点落点按它写。动作结果的提示与详情栏走同一条
  通道。从这里发起的动作被问「文件变了」时浮层先收起，问题在详情栏里（§16）。

## 16. 详情栏、引用与动作

选中条目后在详情栏显示：缩略图（点击打开预览）、文件名、类型与来源、属性表（大小、状态、完整性、时间、引用数）、
动作区、引用列表。

- **引用列表**：`assets_references` 每页 60，末尾「加载更多」；每行是会话标题、时间与标记（已归档 / 子代理 /
  继承自父会话）。只显示当前范围内的引用。行内另有「打开来源会话」图标按钮（`refs-open-session`，数据带 `refId`
  就渲染，不设能力门）：点击经 `assets_open_session {refId}` 跳转，成功提示「已跳转到来源会话。」，宿主没有
  会话导航入口（`navigation_unsupported`）提示「当前宿主不支持从资源跳转会话。」，其余错误按失败原因表；旧格式
  （没有 `refId`）的行不渲染按钮，行本身的「查看该会话的资源」行为不变。
- **动作**：快速预览（主按钮；`capabilities.preview` 且可用）、复制文件名、「查看该会话的资源」（项目范围；项目里
  该会话须是成员）或「查看所属项目」（会话范围），以及文件动作行（P4）：打开 / 定位 / 另存为 / 复制路径四个按钮，
  只有 `capabilities.actions` 为真才渲染；禁用与原因按[文件动作分册](session-assets-actions.md) §9 的启用矩阵
  （`saActions.fileGate`）：已知不可用（缺失 / 无权限 / 不支持）禁用并写原因；附件类（完整性不是「当前引用」）没有
  「定位」与「复制路径」，标题「保存在会话记录里，没有原文件」；同一资源有在途动作时四按钮全禁用，并在动作区下方
  显示在途文案（另存为在途显示「另存为对话框已打开，请选择保存位置」）。工具回 `changed` 时在动作区内联问一次
  （`.sa-ask`：问题句 + 「打开现在的文件」+「取消」），确认带 `viewCurrent: true` 重发，取消什么都不做；提问期间
  四按钮禁用；这个问题要看得见——浮层开着先收起，资源不在详情栏里先选进去，焦点落到「打开现在的文件」。
  `capabilities.actions` 为假时不渲染动作按钮，说明行按 `capabilities.actionsReason` 写原因（零补丁 / 探测中 /
  主桥够不着）；快照没给这个字段时（旧扩展进程）沿用「文件操作将在后续版本提供」。
- 关闭详情：关闭按钮（各形态）；抽屉形态另有 Esc 与点遮罩。焦点回到触发条目——开着详情换选中项时，回到最后
  选中的那个。
- 抽屉形态打开后焦点进入关闭按钮：详情先于框架区渲染，焦点要等框架区把抽屉显示出来之后才移（§2 第 6 条）。

## 17. 手动选择范围

- 入口：头部「切换范围」按钮、未绑定遮罩、详情里的两个切换动作。
- **选择器**两层：先列项目（`assets_targets`），点某一行进入它的会话列表（`assets_targets {project}`）；项目行上另有
  「查看整个项目」直接把项目选为范围。已加载的条目可按标题即时过滤（纯前端）。每层都有「加载更多」。
- **选定**：`assets_select_scope {scopeToken}` → 成功后页面重置到新代际与新范围（与被右键打开完全同一条路径）；
  失败按码给提示：`expired`「选择已过期，请重新选择」、`remote_unsupported`「远程项目暂不支持」、`denied`
  「需要会话读取授权」（并给「去授权」）、其余「无法切换到该范围」。
- **详情里的切换**：项目范围里 `assets_targets {session}` 直接拿到会话令牌后选定（不开选择器）；会话范围里
  `assets_targets {parent: true}` 拿项目令牌，前提不成立时提示「该会话未归属项目」。
- 远程项目行置灰并标「远程」，不可点。
- **失败与空结果分开写**：请求失败（`denied` / `expired` / 其余）时列表区留空，说明只在底栏的错误行（没授权时另有
  「去授权」）；加载成功但一条都没有时列表区写「没有可选的范围」、底栏收起（空结果不是错误）；已加载的条目被搜索词筛空
  才是「没有匹配的项」。（2026-12-06 真机取证：没授权时列表区写「没有匹配的项」、底栏写「需要会话读取授权」，两句互相打架；
  修前空结果还会在底栏用错误色再写一遍。）
- 未绑定遮罩：`entry.contextMenu` 为假（零补丁模式）时不写右键那句。

## 18. 安全与 XSS

- 动态文本只经 `textContent` / `createTextNode`。页面脚本**禁止**出现：`innerHTML`、`outerHTML`、`insertAdjacentHTML`、
  `insertAdjacentElement`、`insertAdjacentText`（节点只经工具函数建与挂，三种 `insertAdjacent*` 都绕开那个入口）、
  `srcset`（图片只设 `src`，不留第二个地址来源）、`document.write`、`srcdoc`、`eval`、`new Function`、字符串形式的
  `setTimeout` / `setInterval`、`import()`、`<iframe>` / `<object>` / `<embed>` / `<base>` / `<link>` 的创建。
- 属性只经 `setAttribute` 写，值要么是程序常量或枚举，要么是不可透明的资源 id；用户数据只进 `title` / `aria-label`。
- 图片的 `src` 只可能是本页用工具回包字节建出的 `blob:` 对象地址；页面不接受任何来自数据的 URL，不设置 `href`，
  P3 不打开外链。
- 不用 `postMessage`、不联网、不写 `localStorage` / IndexedDB / Cookie；折叠记忆等只留在内存。
- 不把资源内容写进控制台或日志。
- 必测的恶意输入（§21）：含 `"><img src=x onerror=…>` 的文件名、`<script>` 文本、`javascript:` 伪协议、`data:` 文本、
  HTML / SVG / Markdown 源码、控制字符与双向覆盖字符、超长名（255 字符）、同形字。

## 19. 键盘与无障碍

- 焦点环：`:focus-visible` 两像素 `--sa-accent` 外描边，所有可操作元素可达。
- 条目区自身可聚焦（`tabindex=0`），内部条目按 Tab 顺序到达；方向键只在条目区内有焦点时接管。
- 弹层（详情抽屉、范围选择器、预览）打开时焦点进入、Tab 在内循环、Esc 关闭、关闭后焦点归还。
  - 详情抽屉是模态的：Tab / Shift+Tab 只在抽屉内可操作的元素之间循环，到不了遮罩后面的列表与框架区；
    宽屏侧栏不是模态的，不抢焦点、不拦 Tab。
  - 预览关闭时的落点在关闭那一刻才定：触发元素本身；它聚焦不了（详情缩略图是个 `div`）或已被重画掉时，
    退到详情关闭按钮，再退到选中的条目——不让焦点掉到 `body`。
- 图标一律 `aria-hidden`；纯图标按钮给 `aria-label`；状态变化经 `role=status` 的区域播报（横幅、提示）。

## 20. 性能预算与量测（目标值，未实测不填数）

| 项 | 目标 |
|---|---|
| 首屏 | 两次调用（快照 + 首页）；扫描中给骨架与「已发现 N」 |
| 条目区挂载 | 视口加过扫范围内的行；滚动、筛选、折叠不产生超过 50 ms 的长任务 |
| 缩略图 | 并发 3、LRU 240 张、单张不超过 128 KiB |
| 预览 | 同时只有 1 个原图对象地址；关闭即回收 |
| 生命周期 | 换绑、关闭后 0 定时器、0 观察器、0 对象地址残留 |

量测方法：开发侧用本地浏览器打开「实验室页」（把产物页放进 iframe、配一个假的 `window.zcode` 与合成数据；不入库、
不是守卫测试），在 10k 资源夹具下记首屏、滚动与筛选的耗时与长任务；真机以隔离实例为准。与基线的 A/B 对账在 P4。

## 21. 测试与验收映射

**离线回归**（进全量检查，三平台都跑）

- 页面：产物页的 `<script>` 段放进 vm，配专用的极小 DOM 桩与假的 `window.zcode`
  （`tests/helpers/assets-view-dom.cjs`、`tests/helpers/assets-view-harness.cjs`）。覆盖：状态机逐态的表现；
  代际回显与过期丢弃（切范围时晚到的旧回包不渲染）；通知驱动的重取与节流；筛选 → 工具参数映射与游标重置；
  虚拟化只挂载窗口内的行、布局切换不重取、折叠记忆按代际隔离；详情与引用分页；缩略图的并发上限、失败原因、
  LRU 与对象地址回收；预览的缩放边界、前后切换、焦点陷阱与归还；恶意文件名渲染后 DOM 里没有新元素、没有属性注入；
  换绑后零残留；抽屉打开后焦点进入、Tab 在内循环、预览关闭后的焦点落点，以及 DOM 桩 `focus()` 语义的自检；
  文件动作（`tests/extension-view-assets-actions.test.cjs`）：启用矩阵、工具入参形状、「文件变了」的内联提问（含从
  浮层发起）、终态提示与原因句、查询调度与清零、浮层工具栏、窄屏规则、语言与主题、恶意文件名不进提示。
- 静态守卫：产物页不出现 §18 的禁用 API 与 `<svg` 文本；分片顶层只有声明；UI 一致性棘轮对产物页零命中；
  `build_assets_view.py --check` 与分发登记一致。
- 工具层：`tests/extension-assets*.test.cjs` 覆盖新增与改动的工具和快照未绑定应答（令牌查表、过期与重用、
  权威校验被复用、工作区键不外泄、并发上限、读行上限、错误码归一、授权重试后恢复、扫描推进泵的启停与清理）。
- 数据层：三个筛选取值与两个投影字段的用例，游标绑定新键。

**真机**（隔离实例、合成数据；细则与证据在仓库外）

| 门禁 | 场景 | 证据 |
|---|---|---|
| 深浅主题 / 窄屏 | 深色与浅色各一套；宽 320 / 450 / 760 / 1280；中文与英文 | 截图 + 关键几何断言（无横向滚动、框架区高度） |
| 交互原型比对 | 项目网格 + 详情、项目列表、会话列表、会话时间线、图片预览、窄屏图片分类、搜索无匹配、原文件缺失，逐一与原型同名状态对照 | 对照表 + 截图 |
| 实际数据 | 真实宿主里上传的图片与文档（含缺失、不可用、恶意文件名） | 截图 + 计数 |
| 分页 / 搜索 / 空态 / 缺失 | 超过一页的资源翻页、搜索、各类空态、缺失占位 | 日志 + 截图 |
| 无 XSS | 恶意文件名与恶意文本附件在页面里只是文本 | 截图 + DOM 断言 |
| 取消 | 切范围时在途的列表 / 缩略图 / 预览不落地；关闭后无残留 | 日志 + 资源计数 |
| 宿主样式变量 | 页面根元素上出现宿主变量且随主题切换即时变化 | 探针输出 |

验收矩阵里落在本阶段的条目：Q10（筛选 / 排序 / 分页）、Q11（主题 / 语言 / 宽度）、Q12 的预览部分、Q14 的页面侧；
Q12 的文件打开与 Q13 在 P4，Q17 的 A/B 在 P4。

## 22. 已知取舍

- 时间筛选、「仅子代理」、复合的「不可用」与「主会话」字段是本阶段对数据层的加性扩展；总纲 §6 的 Asset 形状
  相应补两个可选字段。
- 会话标题不在搜索范围内（数据层的关键词只匹配文件名）；会话下拉至多列 300 个成员。
- 会话范围的时间线按日期分组而不是按轮次：轮次序号不在数据契约里，补它要读消息结构，超出「只读 file part 行」
  的白名单。
- SVG / BMP / AVIF / HEIC 没有缩略图，动图只有第一帧（数据层不发这些字节，页面不绕过）。
- 文件动作、宿主内会话跳转、磁盘缓存、性能 A/B 在 P4。
- 现有三个视图页不消费宿主样式变量（只靠回退值显示颜色），不在本阶段范围，已单独报告。
