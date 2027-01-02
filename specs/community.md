# 社区讨论（Community）· 产品规格

在插件内提供一个独立的「社区讨论」页面，浏览并参与 `ByteRax/zcode-token-usage-statusbar` 的 GitHub Issues／Pull Requests。原生 Extension View 承载页面，状态条 ⚙ 设置底部常驻入口，左侧导航入口默认隐藏、由用户在社区页自行开启。

证据基础：宿主契约（ParallelGoal evidence/T004）、参考项目索引（reports/reference.md，MIT）、设置入口定位（T005）、打开链现状（T006）、测试基线（T007）。跨进程契约细节见 [community-bridge-contract.md](community-bridge-contract.md)。

---

## 1. 分期与范围

| 期 | 任务 | 范围 |
|---|---|---|
| **V1–V3（核心）** | T001–T060 | 入口、视图、打开链、偏好与侧栏入口、GitHub 只读浏览、搜索筛选、详情、安全 Markdown、gh 认证、发帖／回复／Reaction、反馈模板、动态与双轨弹幕、快捷弹幕；**手动刷新，无周期网络轮询** |
| **V4（增强）** | T061–T074 | OAuth 设备授权、图片传输、媒体预览、我的参与、收藏与历史、未读提醒、可见性验证→前台同步、本地过滤、展开阅读、PR 入口、本人评论管理、更新日志关联 |

V4 任一项被外部条件阻塞（无本项目 OAuth Client ID、无图片存储目标、无法证明页面可见性）时，按卡片如实记 BLOCKED，不影响核心交付。V1–V3 永不启用周期性自动同步：宿主对扩展视图不发任何可见性信号（T004 §4），T067 证明可靠前保持手动刷新。

**非目标**：不替代 GitHub 网页；不增加第二个 `nav.primary`；不新增状态栏 Chip；不改宿主源码；不自动发帖、不自动把社区内容送进 Agent 上下文；不引入 npm 运行时依赖或 CDN 脚本。

---

## 2. 用户要求逐条映射

| # | 要求 | 实现与落点 | 任务 |
|---|---|---|---|
| 1 | 社区讨论默认隐藏左侧导航入口 | `community-preferences.cjs` 默认对象显式 `sidebarVisible: false`；Overlay 仅在该值为真时挂导航按钮 | T022、T026、T027 |
| 2 | 状态条设置底部、「反馈问题」右侧常驻「社区讨论」 | `src/overlay/06-instance-dom-and-styles.js` 底栏在 `.zu-settings-feedback` 之后插入 `<button type="button" class="zu-settings-community">` ＋ `L("社区讨论", "Community")`，与反馈按钮同格式、同一按钮组 | T015、T016 |
| 3 | 不改变原有反馈问题按钮行为 | 反馈分支（`09-instance-settings-and-notes.js:4358-4362`，`openHelpUrl(issuesUrl)`）不动；community 分支独立新增；既有顺序与分支断言保持绿 | T015、T017 |
| 4 | 点击：先关闭状态条设置，再打开独立社区页面 | 统一 `openCommunity`：先 `closeSettings(false)`，再 `requestHostAction("nativeContext","open-ext-view",{viewId:"community"},done)`；主进程白名单放行 → 扩展 `await ctx.views.open("community","app")` | T017、T018、T019 |
| 5 | 已打开时聚焦已有页面，不重复创建 | 宿主侧：同 view 重复 open 只聚焦固定标签 `extension-view:<全局viewId>`（T004 §3）；插件侧：Overlay 在途合并、主进程按窗口合并重复请求 | T014、T021 |
| 6 | 社区页面右上角「在左侧导航显示」开关 | 工具栏右侧开关（窄屏收进社区设置齿轮），调用偏好写工具 | T024 |
| 7 | 开关默认关闭 | 同 #1；缺字段／损坏 JSON／字符串 `"false"`／数字 `1` 一律按隐藏 | T022 |
| 8 | 开启后在「上下文洞察」下方显示社区讨论 | Overlay 精确匹配本插件 insights 条目 `data-extension-item="zcode-token-usage-statusbar/insights"`，其后挂独立 button；100 次 reconcile 仅一个 | T026、T027、T029 |
| 9 | 关闭后立即移除社区入口 | 偏好变更经最小布尔投影通知 Overlay，摘除自有节点与监听，无残留占位 | T025、T028 |
| 10 | 关闭导航不关闭正在浏览的社区页面 | 导航开关只影响入口挂载，不触碰视图实例 | T028 |
| 11 | 不清除聊天草稿和社区草稿 | `closeSettings(false)` 只摘设置面板（`state.arcDirty` 属面板内未保存态，不涉聊天 composer）；社区草稿按账号＋仓库＋帖号保存，仅成功发送后清空 | T017、T050 |
| 12 | 用户选择持久化，重启后恢复 | `<ctx.extension.dataPath>/community/preferences.json` 原子写，revision CAS；Overlay 启动只读偏好 | T023、T025 |
| 13 | 不新增任何状态栏 Chip | `slots` 与基线逐字节相同（守卫 `slots changed`）；唯一新入口是设置底栏按钮与可选导航按钮 | T012 |
| 14 | 不影响现有功能 | `grants` 不变、旧 views 不变、`nav.primary` 仍只有 insights；既有测试全绿，`check_all.py --quick` 退出码 0 | T012、T013、T057、T060 |
| 15 | 界面参考本地 antigravity-context-viewer 社区讨论页面 | 页面骨架、双轨弹幕、缓存分页按 reports/reference.md §3／§5／§6 的算法要点重写（MIT，保留版权声明）；仓库地址／#161／OAuth Client ID／IPC 通道名一律不沿用 | T011、T039–T056 |

---

## 3. 入口

### 3.1 设置底部按钮（常驻）

- 位置：⚙ 面板底栏 `.zu-settings-foot` 内，紧邻「反馈问题」右侧；纯文字，无 NEW 徽标、无图标。
- 样式：并入 `06:1693` 四按钮共享选择器组（`--zu-ui-c-*` Token＋宿主回退，回退值不改）；底栏 `flex-wrap: wrap`，窄面板允许同组换行。
- 行为：点击 → `closeSettings(false)`（不还焦点）→ 统一请求。门控不支持时（`done({ok:false,kind:"unsupported"})`）给解释，并提供用户主动访问原帖的选项；不自动外跳。
- v494「⚙ 设置面板不放扩展入口」针对的是洞察两颗快捷按钮；本入口是 2026-12-27 用户新增的明确要求，只对社区生效。

### 3.2 左侧导航入口（默认隐藏）

- 开启后：紧随本插件 insights 条目之后挂独立 `<button>`，复用 `openCommunity`，适配宿主主题与键盘焦点。
- 定位只认 `data-extension-item` 的完整插件全局 ID，禁止 `contains`、中文文本匹配、`nth-child`、React Fiber；找不到锚点则不挂。
- 关闭、销毁、热更新时移除自有节点与监听；不关页面、不退出、不清草稿。
- 重绘：优先复用 Overlay 更新节拍，必要时只观察导航局部容器并合并刷新；100 次 reconcile 仅一个节点，点击一次仅一个请求。

### 3.3 不做的入口

无 Chip、无 `nav.primary`、无 `sidePane.launcher`、无 composer.status；`plugin.json` 的 `slots` 不改。

会话头部也**不挂**图标钮：2026-12-28 曾按「右上角分享按钮左侧加一个图标」的要求做过一版（锚点＝宿主分享钮，类名与间距随宿主），当天由用户叫停并整体移除（用户原话「我怕用户误会」）。社区入口只有 §3.1 设置底栏按钮与 §3.2 可选的左侧导航两项，以后也不在宿主头部做锚点注入。

---

## 4. 视图

- 清单：`extension.contributes.views` 仅追加一条 `{id:"community", title:{zh-CN:"社区讨论", en-US:"Community"}, icon:"message-square", scope:"app"}`；`local id` 小写数字 `._-`，全局 ID `zcode-token-usage-statusbar/community`。
- 注册：`views.register("community", …)` 全插件只出现一次（`extension-community.cjs`），由 `extension-main.cjs` 引入并在 `activate` 注册、`deactivate` 释放；模拟激活两次无重复注册。
- 单例：同窗口重复打开聚焦已有标签、保留列表滚动位置与草稿；关闭标签后再开重新初始化；跨窗无监听窗 → `host-unavailable`。
- 页面：`plugins/zcode-token-usage-statusbar/extension-view-community.js` 是**沙箱 HTML 文档**（顶层 `.js` 后缀只为在野旧版解包器放行），由 `scripts/build_community_view.py` 把 `src/community-view/NN-*.js` 按文件名序拼接；同输入两次输出逐字节相同，缺分片失败，产物按 HTML 校验，不做 JS 语法检查。
- 联网边界：沙箱 CSP `connect-src 'none'`——页面**不直接联网**，所有 GitHub 数据经 `window.zcode.callTool` 调本视图注册的工具；工具只在视图实例内有效，不暴露给 Agent。
- 推送：扩展 → 页面只走 `view.notify`＋`zcode.subscribeResource`；页面 → 扩展只走 `callTool`。
- 主题：宿主颜色优先（`--color-*` 变量），深浅主题、`prefers-reduced-motion`、中文输入法必须测。
- 页面顺序（整页照参考项目 `antigravity-context-viewer` 社区页复刻）：页头（标题、帮助、同步状态、导航开关、新话题、设置）→ 公告（可收起）→ 搜索与五段筛选（全部／话题／PR／未关闭／已关闭，带计数；排序／标签／本地过滤／翻页收进「筛选」浮层，可暂停刷新）→ 双轨动态（气泡芯片＋控制条）→ 发弹幕行 → 左列（快捷建话题行＋话题／PR 卡片列表）与右列（详情：OP 卡、评论时间线、表情回应条）→ 右列底部固定的回复编辑器（拖高手柄、「编辑／预览」页签、七钮工具条、插图弹层、粘贴反馈条、底部行；回帖与新话题抽屉共用同一编辑器核心）。
- 响应式：整页 CSS Grid（左列 `minmax(340px,382px)`、右列 `1fr`，分栏固定不可拖）；≤880px 单列堆叠（列表限高 310px、新话题抽屉限高 `min(72vh, 640px)`），>880px 双列；<520 收弹幕（纯 CSS）；按面板实际容器宽度切换，不保存任何宽度（`community_ui_prefs` 零调用）。跨区契约挂在 `#zc-app` 属性上：`data-zc-mode="new-issue"`（右列换成新话题抽屉）、`data-zc-left="collapsed"`（收起左列，内存态；收起后右列的每张状态卡——未选中／加载／错误——顶行都带「展开话题列表」钮，OP 卡状态行同有，参考 `buildRightOfflineGuideCard`／`buildExpandLeftPaneBtn` 同款；未收起时整行不显示）、`data-zc-reading="on"`（展开阅读：收起公告／筛选／动态／快捷行／列表，详情与编辑器横跨两列；入口＝OP 卡状态行的 `#zc-reading-open`）。
- 列表容器（2026-12-28 真机修复：短标题卡只占半列、卡片彼此贴着、列表滚动后面板头被卡片盖住）：`#zc-list` 是纵向 flex 容器（参考 `.ag-cl-thread-list` 同款）——卡片是 `<button>`，外层 display 恒为 inline-block，放在块容器里会按内容收缩成参差宽度，做了 flex 项目才撑满列宽；参考容器的 `gap: 6px` 与 `padding: 8px 9px 14px` 映射成卡片外边距（相邻卡 6px、首卡上 8px、末卡下 14px、左右 9px）；吸顶面板头带 `z-index: 1`（16 分片唯一一处 z-index，卫生用例钉死「恰一处、值为 1、只在面板头规则里」：面板头与卡片都是定位元素，同层级按 DOM 序后画的卡片会盖住它；去掉卡片的 position 不行——头像等定位子元素会逃到上一层照样盖住）。
- 评论时间线与回帖落地（2026-12-28 真机修复：回帖成功后看不到回复）：回帖成功**不等任何后续请求**——写入回执经 `ZC.detail.applyComment` 就地插进时间线（参考 `postMessage` 同款），行带 `is-fresh`（翠绿描边＋左 2px 竖条）与「刚刚上屏」徽标，楼层号顺延、楼层头计数 +1、滚到新楼层（正序滚到底、「最新优先」滚到顶）；只动当前帖，形状不符静默 false；核对「已发出」路径同样落地。之后重拉带回同一条时合并进占位（服务端字段补全，楼层号与徽标保留，不重复挂、不重复计数），标记随切帖复位。显示不依赖网络的原因：本地读预算吃紧时评论重拉会被退回（续等两次仍抢不到令牌就亮「评论加载失败：请求受限」）。同一轮修掉的连带缺陷：① 空态卡清理选择器类名写错，旧的清不掉——无评论帖重复堆出两张空态卡、加载失败时空态卡与报错行同屏（现互斥，多轮空结果恰一张）；② 「刷新本帖」重画基础区后已加载楼层整体消失（评论车道只挂没见过的条目）——现按当前排序重挂；③ 详情头状态徽标借列表分类器判详情对象，已合并 PR 一律「未知」——现回退到详情对象自带的归一化 `state`。
- 右列滚动容器（2026-12-28 真机修复：「右侧列表无法滚动」）：`#zc-detail` 自身 `overflow-x: hidden; overflow-y: auto`——详情模块的滚动监听、回到底部浮胶囊、ticker 定位、发帖落地滚到新楼层都以它为滚动容器；参考项目的唯一滚动容器是右栏内层的 `.ag-cl-detail-scroll`（`overflow-y: auto`），复刻时误把参考外层 hub-right 的 `overflow: hidden` 抄到了 `#zc-detail` 上，于是程序能滚、鼠标滚轮滚不动（发帖落地自动滚到底后滚不回去）。

---

## 5. 打开链（摘要）

现状（T006）：Overlay `requestHostAction` → 主进程 `domain-market-settings.cjs` 白名单校验后原子写**单槽** `ext-open-request.json` `{id,viewId,sessionId,ts}` → 写盘即回 `ok:true`（＝accepted）→ 扩展 fs.watch＋10s 轮询消费，白名单二放行后分派，未命中静默丢，无显式分支的 viewId 落兜底 `else` **被当作 context 打开**。

本功能要求：

1. 两个白名单都显式加入 `community`，扩展侧在兜底 `else` 之前显式 `await ctx.views.open("community", "app")`——绝不落入 context、session、grant 分支。
2. `accepted` 只表示文件落地；`opened` 由扩展在 `views.open` 成功／失败后回传明确枚举（`not-declared`／`invalid-input`／`disposed`／`host-unavailable`／`internal`）；`ready` 由沙箱页面初始化后经绑定 view 实例的工具报告。
3. 社区专有请求与 ACK 用独立文件族或按 ID 分离的收件箱，不与 session／grant 单槽互覆；窗口可识别时按窗口路由，无法识别返回 `busy/unsupported`，不广播写操作。
4. 重复点击 500ms 内合并、在途复用；保留既有 10s 兜底与 15s 有效期，等待方上限 18s；迟到 ACK 不抢焦点、不误报。
5. 不支持时（`unsupported`／旧主进程 `unknown action`）明确提示，不自动浏览。

完整字段、错误码、时序与反例见 `specs/community-bridge-contract.md`。

---

## 6. 偏好与状态所有者

| 状态 | 唯一写入者 | 位置与同步 |
|---|---|---|
| `sidebarVisible`、`revision` | 扩展（`community-preferences.cjs`） | `<dataPath>/community/preferences.json` 原子替换；读返回 `{sidebarVisible:false, revision:0}`；写为 CAS `{expectedRevision, sidebarVisible}` 或字段级 patch `{expectedRevision, confirmed, patch:{sidebarVisible?,leftCollapsed?}}`（只改传入字段，契约 §5.2），冲突重读；写失败保留旧值；未知字段兼容；不记录任何账号凭证 |
| 导航入口挂载态 | Overlay | 只接收扩展经现有受控桥下发的最小布尔投影与 revision；缺失／损坏／类型错误 → 隐藏；跨窗口只接受更高 revision；恢复默认递增 revision |
| 草稿 | 扩展（按账号＋仓库＋帖号） | 成功发送才清空；切换账号不串草稿；失败保留 |
| GitHub 缓存 | 扩展 | 按仓库＋账号隔离，LRU／ETag／schema／过期／原子更新 |

禁止 Overlay 直接读磁盘、禁止自建公网服务、禁止页面经工具传用户数据、路径或凭证。

---

## 7. 游客与认证

- **游客模式**：未登录即可匿名只读（GitHub 匿名限流 60 次/小时，共享网络出口下容易用尽），打开页面不弹登录、不引导授权；网络错误继续显示已有数据与时间。限流时页面错误态显示额度文案与本地恢复时刻，游客另给「连接 GitHub」入口（连接成功自动重取）。
- **认证（核心）**：用户在页面主动点击连接后，扩展侧以固定参数调用 `gh`（`execFile`，不经 shell，不读取或打印明文凭证）取登录态；`gh` 可执行文件按「环境变量 `ZUSAGE_COMMUNITY_GH_PATH` → `PATH` 逐目录 → 常见安装位置（macOS `/opt/homebrew/bin`／`/usr/local/bin` 等）」解析（结果内存缓存，找不到负缓存 60 秒），解析不到回字面量 `gh`（ENOENT 照旧 `gh_not_installed`）；Mock 覆盖未安装、未登录、账号切换；日志无凭据；退出清理本插件会话。
- **OAuth 设备码授权（T061，已解锁落地）**：client_id 用 GitHub CLI 的公开 OAuth App 常量（公开客户端、无 client_secret、只申请 `public_repo`），环境变量 `ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID` 可覆盖（非 20 位十六进制回退常量）；参考项目只作实现参照，**不沿用其自有身份**。页面连接体验与参考项目对齐——连接引导是编辑器上方的内联授权条（`.zc-auth-bar`，挂在 `#zc-composer` 首位；模态连接对话框已随复刻移除），只有单一「连接 GitHub」入口与自动策略（`ZC.composer.connect(snapshotOrNull)`，gh 与设备码整条流程结算一次 `{ok, code?, login?}`、重入返回在途 Promise）：先走 gh（`community_login`），gh 已登录直接连上、不开浏览器；gh 失败（除桥缺席 `unsupported` 按原文案报错外）**自动**转入设备码流——`start` 成功即自动复制一次性代码到剪贴板（best-effort，失败静默）并自动打开设备页（`verificationUri` 只认 `https://github.com/login/device` 前缀，否则回落固定常量），提示「验证码 {code}（已复制）· 在浏览器确认后将自动提交」（剪贴板没写成功用不带「（已复制）」的变体），提示旁同显等宽 code 标签，进行中只提供「复制验证码」（复制并再开设备页）与「取消」（停止流程、补一次 `cancel`、清轮询钟、回授权条未开始态）；按扩展侧回包 `interval`（页面侧夹紧 0.8–15 秒，回包值仍优先）用 `setTimeout` 轮询（句柄登记，「取消」／卸载清零并对未决会话补 cancel；内联授权条不绑 Escape），`busy`／`network_error`／`timeout` 续轮，`denied`／`expired` 等失败一律 toast「GitHub 授权未完成或已取消。」并回授权条未开始态可再点；authorized 收口与参考项目「授权后自动提交」一致：发布直接发送、无确认框（见下条「发布与前置检查」），若当时未连接，授权条冻结这一次待发动作，授权成功后自动继续提交（话题／回复 toast「已连接 @{login}，正在自动完成提交...」并重放进授权条时冻结的那份快照恰一次，失败走既有失败处理）；表情反应同一条流程——点表情时扩展侧回 `not_connected`／`not_logged_in`（添加路径）则回滚乐观态并以「表情」为待发动作出内联授权条（提示「需要免密连接 GitHub 账号才能添加表情回应」，同一时间只允许一个待发表情，在途重复点击仍按 `busy` 口径忽略），授权成功 toast 后自动把这一次表情重放恰一次（重放前确认身份键已是 `user:<login>`，未并入就不重放），取消／卸载清掉待发动作、零写调用；编辑／删除（T072）仍须显式确认——授权成功回各自确认框、绝不自动重放（删除不可逆）；独立连接成功直接收起授权条并 toast「已连接 GitHub @{login}，现在可双向直发。」、零写调用（已选帖、草稿非空时同样零写、草稿原样）。连接引导提示按场景分款（新话题／回复／管理评论／表情，独立连接用通用款，文案与参考项目逐字对齐），主按钮「浏览器免密连接 GitHub」旁提供兜底「复制草稿去 GitHub 打开」：新话题开预填 `issues/new`（URL 只由常量＋`encodeURIComponent` 草稿拼出，空标题／空正文不带对应查询键，全空则不带查询串；协议＋目标双重校验只认本仓 `issues/<n>`、不带查询串的 `issues/new` 与仅含 `title`／`body` 的 `issues/new?…`），回复／编辑／删除与表情场景同一口径：当前草稿去首尾空白后非空时复制进剪贴板（best-effort）→ toast「已复制草稿，正在打开 GitHub 原帖...」→ 打开原帖 `issues/<n>`（表情：issue 目标直取，评论目标取所属帖号，拿不到就不显示兜底按钮）。`device_code` 只留在扩展侧内存。身份来源顺序＝OAuth 记录 > gh（community-auth 注入 oauth 依赖，已连接时零 gh 探测）；写链／上传链／读 transport 在有记录时走 Bearer 执行器（https 直连），无记录时 gh 链不变。存储＝`<dataPath>/community/oauth.json` 0600 原子写专用文件；公开客户端无法代用户撤销服务端授权——`disconnect` 只清本地记录，撤销需用户自行到 GitHub 设置 → Applications（用户文档说明，页面不保留撤销提示行）。
- **发布与前置检查（照参考项目复刻，发布无确认框）**：回复编辑器 Enter 直接发送、Shift+Enter 换行、Ctrl/Cmd+Enter 同样发送，点「发送」同路径；新话题两条入口——快捷建话题行（回车或「直接创建」只带标题直接创建）与新话题抽屉（「发布」直接创建；「在浏览器预填打开」兜底照旧）。三条路径的前置检查同序（参考 `submitNewIssue`／`postMessage`）：敏感串（标题与正文都查：`X:\Users\`、`/Users|home/…`、`gh[pousr]_`／`github_pat_`／`Bearer …`／`sk-…`／JWT 前缀；2026-12-29 起快捷弹幕同样先查，服务端另设第二道更宽的闸——任意邮箱、系统目录、8 位以上短 token，错误码 `sensitive`）→ 标题 2–200 且无控制字符 → 正文（2026-12-29 对齐参考：回帖非空且 ≤4000；新话题正文可为空或 3–15000，非空但不足 3 字或超限 toast「话题正文至少输入 3 个字符。」）；发布标题带分类前缀（`[Feedback]`／`[Feature]`／`[Bug]`，快捷行为 `[Discussion]`；已带 `[…]` 不重复，由服务端加）——分类三选一（讨论与交流／功能建议／问题反馈），切分类只记状态、不改草稿（模板自动改写已撤销，参考无此物）；IME 合成确认键（`isComposing` 或 keyCode 229）在编辑器、快捷行、插图 URL 框都不触发发送／创建／应用；被拒一律 toast、保留草稿、零写调用。**环境信息（2026-12-28 用户定口径：「附加环境信息」缺省勾选，自动携带系统及系统版本、ZCode 版本、当前插件版本）**：新话题抽屉的「附加环境信息」是纯开关，缺省勾选，编辑器正文从不被改写；发布时（快捷行与抽屉同口径）才把环境信息追加到载荷正文末尾——空正文＝只有环境信息，否则「正文（去首尾空白）＋空行＋分隔线＋环境信息」，已有不重复；式样沿用参考项目的签名结构（`<!-- Environment: ZCode Token Usage Statusbar v<插件版本> | ZCode v<ZCode 版本> | <系统 版本> -->` 加一行斜体摘要 `_Environment: Plugin v… · ZCode v… · <系统 版本>_`）。数据来源全在页面自身、零新增工具调用：插件版本来自 `community_ready` 回执并按参考 `sanitizeVersion` 收敛（非数字开头／密钥形态／含路径／缺失 → unknown）；ZCode 版本取沙箱页 `navigator.userAgent` 的 `ZCode/x.y.z`（没有 → unknown）；系统族名按参考 `detectRuntimePlatform`（只取族名），系统版本取 `userAgentData.getHighEntropyValues` 的 `platformVersion`（抽屉打开时异步探一次，探明后就地刷新预览小字；Windows 按主版本 13＝Windows 11、≤10＝Windows 10，不回显其数字；探不到只给族名）；各项只留 `[0-9A-Za-z._- ]` 并限长，含密钥／路径形态整体弃用。「在浏览器预填打开」勾选时追加一行 `_Environment: <系统 版本> · ZCode <版本> · Plugin <版本>_`。编辑／删除本人评论仍走确认框（删除不可逆）；快捷弹幕首次公开发送的显式确认保留。随复刻移除：发布确认框、字符计数、清空草稿钮、可拖分隔条与折叠窗格；保留：草稿持久化（静默）、`unknown_outcome` 先查。
- **读请求自动鉴权（对齐参考项目 `resolveLoungeReadAuth`）**：本机 gh 已登录时，读请求**不等用户点连接**——所有走读链通道的只读工具（列表／详情／评论／动态／搜索／我的参与／PR 入口／快捷帖核对）与 `community_comment_verify` 的入口先 `await auth.autoConnect()` 再取身份键：gh 探测成功即与手动「连接 GitHub」等价（`state = "connected"`、身份入会话、`cacheKey()`＝`user:<login>`、`status()` 报 connected），首笔读就带 `Authorization: Bearer <gh auth token>`，缓存／草稿／本地存储的身份桶随之一致（**探测必须先于 `cacheKey()` 落地**，绝不把带令牌取回的数据写进 `guest` 桶）。探测失败（gh 未安装／未登录／超时）读请求回匿名、不抛；既有 60 秒新鲜窗内复用上次探测结果、不重试风暴，并发首读共享同一次探测（在途去重）。`disconnect` 置本进程 `autoOff`：此后读请求回匿名、不再自动接入，直到用户再次显式连接或进程重启（不落任何持久化标志）。OAuth 记录在场时照旧走 OAuth 链、零 gh（读 transport 用记录令牌），autoConnect 不改变该优先级。写路径不变：发布／表情／编辑／删除仍须显式确认（confirmed 闸不动），`community_status` 工具恒零 gh（不主动拉起 gh）。页面身份同步：挂载时那次零 gh `community_status` 可能早于自动接入落地而报 guest——首个读工具回包结算后，若页面身份仍是 guest，补问恰一次 `community_status`（同样零 gh，经既有身份并入钩子吸收），让页面拿到 connected＋`user:<login>`；已是 `user:` 身份不补问。
- 草稿按身份隔离；缓存按 token 指纹隔离，账号切换不串数据。
- **页面登录态（身份接线，主控 lead）**：`ZC.state.communityIdentity` 是视图侧登录态唯一来源，形状为 `"guest"｜"user:<login>"`（与扩展侧 `community-auth` 的 `cacheKey()` 同规格）。唯一生产写入点是 `69-identity` 分片：页面挂载恰读 1 次 `community_status`（零 gh 的连接态快照）；`community_login`（连接／断开，回包恒带 auth 快照）与 `community_comment_verify`（`switched:true` 账号切换 → 补 1 次快照）的回包经 40-api 在调用方 `.then` 之前并入。并入按白名单解析（`identityKey` 直取；`auth:"connected"` 且 `identity.login` 合法 → `user:<login>`；断开归 `guest`；形状不明不改），等值零通知，失败回包保留旧身份；卸载复位为缺席且迟到回包不复活。

---

## 8. GitHub 数据

- 固定仓库 `ByteRax/zcode-token-usage-statusbar`，固定 `https://api.github.com`；工具输入只接受严格对象、正整数帖号、允许的分页与排序、正文长度——不接受任意 URL／路径／命令。
- Issues 列表含 PR（`pull_request` 标记），按更新时间降序、`state=all`，处理 `Link` 头与页间重复；closed ≠ merged，缺 `merged_at` 时按需查详情；draft／open／merged／unknown 均覆盖。
- 分段计数（`community_counts`，SPEC2 §5）：4 笔 `/search/issues`（`q` 只由常量拼装：`repo:<固定仓库> type:issue`｜`type:issue is:open`｜`type:pr`｜`type:pr is:open`，各 `per_page=1`）读响应体 `total_count` 当总数，派生 `all=issues+prs`、`open`=issue open＋pr open、`closed=all−open`（钳 ≥0）；走 search 预算桶（与全仓搜索、我的参与共用）；缓存键 `counts`、TTL 10 分钟；任一笔失败整体回失败（页面隐藏计数）。2026-12-28 真机定案：此前读 issues／pulls 列表端点的 `Link: rel="last"` 页码，但 GitHub 的 issues 列表端点在结果集大时只给 `rel="next"`（游标翻页）、不给 `last`，真机计数落成「全部 1／话题 0」，故改读搜索端点（搜索索引有秒级延迟，刚建的帖子可能几秒后才计入）。
- 评论分页含 review 行评论的区分；跨页重复与已删除作者安全处理，末条可定位。
- 外链（2026-12-29 参考对齐 allowAnyHttps）：形状合法的任意 https 链接渲染为可点链接，点击只经宿主 `openExternal({href})` 在浏览器打开；伪协议／userinfo／端口／超长仍拒绝、零可执行节点；原始 HTML 预处理＝注释剥除、`<br>` 换行、白名单主机的安全 `<img>` 走媒体占位、其余标签剥壳保内文（参考 `sanitizeMarkdownSource`）；仓库前缀白名单只用于扩展侧数据字段（html_url 等）。
- 上限：摘要 2000、详情 30、每帖评论缓存 200、文本 10MB、活动池 100、弹幕池 28（每道 ≤14、发射置顶 ≤6）；允许手动分页。
- 限流：按服务端重试窗口处理 403／429（2026-12-29 起 403 且正文命中限流措辞——secondary rate limit／abuse detection——同样按限流处理，参考同口径），区分断网与权限；带令牌的读遇 401 当次匿名降级重试并带 `authExpired` 标记（页面据此出「凭证已过期」专属视图）；假时钟验证退避；保留缓存并显示恢复时间。
- 缓存回源与失效（2026-12-29）：过期条目（TTL 外）的非 refresh 读走条件请求重验证（ETag→304 续新鲜窗／200 覆盖），失败回退缓存；手动同步、刷新本帖、首屏「先缓存后刷新」都带 refresh；话题／评论／表情／编辑／删除成功后失效对应 `list:*`／`comments:<n>:*`／`topic:<n>`／`counts`／我的参与键（参考 `invalidateLoungeCachesAfterWrite`）。
- 去重与取消：同键共享在途请求；切帖用 generation 丢弃过期结果；关闭实例注销引用并取消无订阅请求。
- **弹幕目标＝写死的「综合讨论厅」帖号**（`ZC_QK_HALL_ISSUE`，58-ticker-controls 顶部常量，参考项目 `ISSUE_NUMBER=161` 同款，2026-12-28 用户指示照参考实现）：发送不再需要绑定，绑定 UI（帖号输入＋绑定／解除）撤销；服务端偏好 `quickIssue` 与 `community_quick_issue` 工具保留为存储面（页面不再调用）。目标帖若被锁定或不存在，发送回包带错误并 toast，不再预检禁发。其余浏览、发帖、回复照常。

---

## 9. 安全与隐私

- 社区内容一律视为不可信输入：Markdown 白名单解析（段落、代码、列表、引用、链接），禁用原始 HTML；恶意 SVG、`javascript:`、`file:`、深嵌套、超长输入不执行；预览与渲染共用同一渲染器。
- 链接协议与目标双重校验；外跳一律经 `window.zcode.openExternal({ href })`（宿主沙箱桥只读 `input.href`，传字符串会被当 invalid link 静默丢弃——2026-12-28 真机「点了没反应」的根因；全分片实参形状由 `community-security-regression.test.cjs` 静态守卫钉死）；参考项目的「联系作者」× 彩蛋不保留（按用户 2026-12-28 指示移除：详情头、评论行、回复框底行、抽屉页脚四处）；图片显式加载；不执行帖子中的代码、不自动调用工具、不把帖子送进 Agent 上下文。
- 凭据只写 0600 专用文件（`community/oauth.json`，临时文件＋rename 原子写、字段最小化），不进配置 JSON、草稿、ext-status、页面与日志；gh 链登录态仍由 gh 自持；读请求鉴权优先级＝OAuth 记录 token > gh 令牌（gh 已连接时 `gh auth token` 字面量参数子进程取，只在内存缓存、从不落盘/打印，401 即清缓存回匿名）> 匿名；错误内容与日志脱敏（`gho_`／`ghp_`／`github_pat_`／`Bearer …` 形态一律 `[REDACTED]`）。
- 所有发帖、回复、上传、OAuth、删除、授权测试必须替换 transport（Mock）；**不真实创建 Issue、不真实发送评论或 PR、不上传图片**。
- 源码守卫：社区相关 `.js/.cjs/.html` 中不得出现参考仓库 issues／pulls 地址、`#161`、`eval(`、`new Function(`、`shell: true`、明文 token 模式。

---

## 10. 性能与资源

- 未使用社区功能时：零社区 GitHub 请求、零社区专属轮询、零社区专属 MutationObserver；GitHub 服务只在首次需要时惰性创建。
- 社区页面隐藏后可能保活；**2026-12-29 B1 起（用户裁决对齐参考）**：页面可见且首屏结算后每 30 秒增量同步一次（`community_index sync`：issues `since` 取索引内最大 updated_at 前推 30 秒的稳定锚＋pulls 第 1 页，两车道都带 ETag 条件请求——无变更时 URL 稳定、304 不扣 GitHub 限额），失败按 [15,30,60,120,300] 秒 ±10% 退避（服务端 retryAt 优先），hidden／closed 零定时器；hidden→visible 边沿冷却 5 秒；搜索现场与写入在途跳过当拍。手动刷新、写后局部刷新、首开缓存后同步照旧；限流态的逐秒倒计时到点**一次性**自动重拉（恢复链路）。T067 已证页面能可靠感知自身隐藏／恢复（§10.1）。
- 监听器、定时器、网络请求、弹幕动画、页面资源全部支持释放；反复打开关闭 50 次资源归零；多窗口、侧栏折叠、宿主重渲染、主题切换、语言切换、插件热更新、过期请求、断网、限流、配置损坏均须验证。
- 弹幕引擎（2026-12-28 参考对齐）：**双道无缝跑马灯**（参考 `buildDualLaneTicker`／`syncPersistentTickerStage` 同款）——池复制两份进两道 CSS 无限关键帧轨道（translate3d 0→-50% linear infinite），正道时长 `max(30, n×6.2)s`、慢道 `max(38, n×7.4)s` 且 delay -6s 错峰，永不停摆、播完从头续滚；指纹（lang｜key:文本前 20 字）不变保留轨道不重启动画，变了整轨重建；悬停软暂停（`is-frozen`／lane:hover 的 play-state paused，原地驻停），全局暂停／折叠／页面隐藏＝摘 `is-live` 硬停归零（参考 `data-cl-paused` 语义）；速度四档折进时长（base÷speed）。**动画忽略系统「减少动态效果」**（2026-12-18 站长裁定「所有动画忽略 reduce」的全插件口径；参考在 reduce 下是**暂停**弹幕的——CSS `@media (prefers-reduced-motion: reduce)` 把 marquee 置 none、JS 四处并入暂停判定——本插件不跟、照常滚动；2026-12-29 十路审计更正了此前「参考同设置下照常滚动」的失实说法）。
- 弹幕内容（2026-12-28 参考对齐）：**全仓库最新评论**（评论正文＋所属帖号徽标，参考 recentComments 同款——数据源 `GET /repos/{o}/{r}/issues/comments?sort=created&direction=desc`），不只综合讨论厅；开帖芯片照旧来自列表回包。池序照参考 `buildTickerItems`：发射弹幕（≤6，最近在前，`is-fresh`/`is-danmaku-shot` 高亮）→ 全仓最新评论 → 开帖前 14，总数钳 28（每道 ≤14）。数据武装：控制条挂载时恰一次 `community_activity`（30 条，无缓存直读；带身份豁免本地读桶，游客占读桶一枚），失败静默、不重试不轮询；用户开帖的评论回包照旧自然喂池。所属帖号逐条解析（条目 issueNumber 优先、回退批次 meta.issue），两者皆无的条目逐条跳过。快捷弹幕 ingest 带 `meta.fresh`：条目置顶进池并把正本＋克隆对称插进第一道轨头（参考 `insertSymmetricDanmakuIntoTrack` 同款，不整轨重建不闪跳）。
- 弹幕数据源为生产喂数：列表（community_list 成功回包，48-filters）与评论（community_comments 成功回包，59-detail）经 25-util 的 zcTickerFeedIn 喂 ZC.ticker.ingest——非 ok／cancelled／降级（degraded）回包不喂；ingest 只进内存活动池，不发起任何请求；首次武装时弹幕控制条读一次 community_ticker_prefs 恢复偏好（每挂载至多一次，非取数）。
- 视图保活卸载路径由页面壳（T058 起 shell 在 90-boot 启动锚点前最后登记，逆序卸载时最先卸载）先于业务模块放弃全部在途工具调用（40-api abortAll：一次性超时兜底定时器即清，按 cancelled 结算、由各模块既有代次／epoch 守卫静默丢弃）；生产关闭视图为整文档销毁，强于该兜底。卸载序由 tests/community-security-regression.test.cjs 钉住（新登记模块须插在 layout 与 composer 之间，见 65-visibility 的登记位注释）。

### 10.1 可见性信号面（T067 实测结论）

宿主对扩展视图**不发任何可见性信号**（T004 §4：hostContext 无可见性字段、页面承载层 onVisibility 为 noop、扩展侧状态资源只回偏好布尔与计数）；页面唯一可得的是自身标准信号。T067 在隔离第二实例（app 副本＋合成 HOME＋独立 CDP 9385，不触真实宿主）真机实测，事件日志为证：

| 场景 | 页面收到的信号 | 结论 |
|---|---|---|
| 标签停放（切走侧栏标签，宿主把 webview 容器挪进停放层 display:none+inert） | `visibilitychange→hidden`，rAF 止住 | **已证**（真机日志） |
| 窗口最小化（BrowserWindow 隐藏传导进 guest） | `visibilitychange→hidden`（Electron 可能连发一对 hidden／visible 微抖，状态机按事件逐条收敛，终态正确） | **已证**（真机日志） |
| 恢复（切回标签／还原窗口） | `visibilitychange→visible`，rAF 恢复（实测帧间隙 2.7s／11.9s／16.2s／77.4s） | **已证**（真机日志） |
| 切换（切到其他应用，窗口失焦被遮挡） | **零 visibilitychange**，页面保持 visible、rAF 照跑；仅 `focus`／`blur`（且只在 webview 真正持有焦点时才发） | **已证（无信号）**：blur 不是隐藏，不得据此停跑 |
| 关闭（关侧栏标签） | guest 直接销毁，`pagehide` 不可观测（页面与日志同亡） | **不可知**：实现不依赖关闭信号，释放由文档销毁兜底（unmount 路径是「文档保活」场景的夹具证明） |

实现：`65-visibility.js` 把上述信号收敛为 `ZC.visibility` 三态状态机（visible／hidden／closed），零定时器零轮询零网络；`subscribe(fn)` 供业务模块订阅（弹幕已接：hidden 停、visible 续、closed 释放；恢复不叠加定时器）。mount 初值按 `document.visibilityState` 定（后台挂载初态即 hidden），初值不通知订阅者。focus／blur 只记账不改状态。夹具语义由 tests/community-visibility.test.cjs 钉住（含变异自证三项）。

仍未证明（不阻塞手动刷新口径）：多窗口落点与跨窗复用、停放节流的具体时序、Web／移动端宿主的可见性行为。

---

## 11. 版本范围与宿主能力

| 项 | 事实（T004） | 影响 |
|---|---|---|
| 已装宿主 | ZCode.app 4.2.1（CFBundleVersion 4.2.1.11467） | 实机验收对象 |
| 宿主源码仓 | v3.18.2（@fec975905a2a）；HOST.md 写 4.2.0 | 契约引用以源码仓 file:line 为据，实机差异在 T067 实测 |
| 扩展 API | EXTENSION_API_VERSION 1.4.0，插件 engines `^1.0.0` | 兼容 |
| `nav.primary` | 每插件 1，已被 insights 占用 | 不新增、不替换 |
| 视图单例 | 同 view 重复 open 聚焦固定标签 | 天然满足要求 #5 的宿主侧 |
| 图标 | `message-square` 存在；白名单外回退 PuzzleIcon | 现有 insights 的 `bar-chart-2` 实为 puzzle 兜底，非本任务范围 |
| 可见性 | 宿主 `onVisibility` 为 noop，页面仅自身 `visibilitychange`；T067 实测停放／最小化→hidden、恢复→visible、切换应用零信号、关闭即销毁（§10.1） | 不做周期同步；T068 前台同步不得把「切换应用失焦」当隐藏 |

不可验证能力（T067 实测后剩余）：多窗口落点、停放节流的具体时序、跨窗复用、实机 CSP／分区持久化、图标实渲染、点击合并与 10／15s 兜底时序（`visibilitychange` 是否触发已由 T067 证实：停放／最小化触发、切换应用不触发）。Web／移动端能力不足时走门控提示，不绕过。

---

## 12. 验收对照（ACCEPTANCE.md）

1. 新装／旧版升级／缺失配置／无效值四态启动：底栏「反馈问题」右侧常驻「社区讨论」，无新增 Chip、默认导航或占位；点击只开一个 app 右侧页签，聊天、反馈、归档、行情、性能、上下文、Git、TPS、额度、压缩不受影响。
2. 工具栏开关与齿轮共用同一偏好，开启后紧跟本插件 insights；双窗口、崩溃恢复、关页、热更、重启、语言与主题、125% 缩放、键盘焦点均测。
3. 页面顺序与断点见 §4；V1–V3 无周期网络轮询。
4. 数据口径见 §8；Mock 验证完整流程。
5. 安全见 §9。
6. 守卫为辅助校验，文案真假、测试覆盖、运行时安全、UI 效果由人工审查与实机验收负责。
7. L1–L3 由 verify 记录；L4 实机与 L5 部署需独立证据；未测标明待验。

---

## 13. 文件与所有权总览

| 文件 | 所有者 | 说明 |
|---|---|---|
| `specs/community.md`、`specs/community-bridge-contract.md` | MAIN／A04 | 本规格与契约 |
| `scripts/build_community_view.py`、`src/community-view/`、`extension-view-community.js` | MAIN／A06（分片）／A07、A08、A09（各自分片） | 构建器为 MAIN 独占；分片按卡片分配；产物只由 MAIN 构建 |
| `.zcode-plugin/plugin.json`、`extension-main.cjs`、`extension-community.cjs` | MAIN | 清单、注册、分派 |
| `community-preferences.cjs`、`community-*.cjs`（GitHub／认证／弹幕数据） | A04／A05／A07 | 扩展侧服务 |
| `domain-market-settings.cjs`、打开请求桥两端 | MAIN／A04 | 白名单、收件箱、回执 |
| `src/overlay/06-*`、`09-*`、`05-sidebar-community-button.js`、`overlay.js` | A03（分片）／MAIN（产物） | 入口、事件、导航挂载 |
| `tests/community/*`、`tests/test_community_*.py` | 各任务 | 定向测试 |
| `sync_plugin.py`、`release_tool.py`、`scripts/deploy_hot.py`、`tests/test_plugin_package.py` | MAIN | 分发登记（新增文件必查） |

---

## 14. 2026-12-29 复刻审计整改（第二批，十路审计＋十路整改）

十路只读审计（报告 `/tmp/zc-parity-audit/report-01..10-*.md`，总表 `SUMMARY.md`）后的整改；下列条目覆盖前文相冲突处。

- **P0**：①手动同步／刷新本帖／首屏读命中缓存零网络 → 过期即重验证＋手动与首屏强制刷新；②写后不失效缓存 → 写后按键前缀失效；③快捷弹幕缺敏感串拦截＋服务端缺第二道 → 两道都补；④限流倒计时不走秒、到点不重试 → 1 秒链更新胶囊／韧性条／状态卡为 MM:SS，归零一次性重拉，隐藏即停。
- **鉴权与错误分类**：401 当次匿名降级重试；新 kind `auth`（「GitHub 登录凭证已过期」＋「重新免密连接 GitHub」）；403 二级限流按正文判定；连接／OAuth start 不占写预算。
- **韧性条**（参考 resilience bar）：页头之下常驻隐藏，限流／凭证过期／离线缓存回退三态显示消息＋「缓存于 {time}」＋连接／重试钮；胶囊增「离线 · 缓存 {time}」「凭证已过期 · 已降级只读」「配额受限 · MM:SS 后重置」。
- **页头**：同步钮带字「同步」＋开始／完成／304／失败 toast＋在途旋转；胶囊改按钮、点击开 `/issues`、title「点击在浏览器打开仓库 Issues 页面核对最新话题」、未同步「GitHub 暂未连通 · 点击前往仓库」；「新话题」再点关闭＋激活态；标题／横幅图标 bubbles；en「Community Hub」。
- **列表**：面板头与快捷建话题行同在吸顶组（行在左列内、面板头之下，参考同款；弹幕输入行仍为通栏）；再点已选卡收起详情；左列收起持久化（`community_settings.leftCollapsed`）；卡片 is-fresh 高亮（`ZC.list.markFresh`）；相对时间「刚刚」档、en 缩写、去 30 天上限；状态徽标恒英文；本地无匹配空态卡＋「查看全部」；深链滚到目标卡；加载阈值 240/80；搜索模式面板头计数用结果数。
- **详情**：评论每页 100、首页后自动续取其余页（≤15 页、代次守卫、失败即停）、去「加载更多评论」钮、绝对楼层号；排序跨帖保留；加载态带 #帖号 OP 骨架＋加载卡；楼层时间用创建时间；错误卡按类别换标题＋连接／「前往仓库查看」钮；图标补齐（折叠／刷新／引用）、表情 picker 点外关闭且仅图标；noOpBody「主楼暂无补充说明。」。
- **编辑器**：新话题正文 15000；引用格式单行＋结尾 @；分类三选一与标题前缀、模板改写撤销；未选话题时编辑器缺省发到留言板帖；话题失败 toast「新建话题失败：…」；表情成功 toast；写后联动（回复入弹幕池带 is-fresh、卡片 markFresh、建话题后静默刷新列表）；mention 前置；授权条在抽屉里位于表单之后。
- **弹幕**：气泡正本 `div[role=button]`、尾部 hover 外链 pill「↗ #n」；发送成功 toast＋「查看楼层」；未连接可发起→授权后自动补发；悬停暂停只挂轨道；手动暂停 pill 保持灰；调速走 playbackRate 不跳位；编辑器回复入池带 is-fresh；弹幕草稿经 `community_ticker_prefs.ticker.draft` 持久化；文本上限 160、正文上限 4000。
- **渲染**：段内软换行恒 `<br>`；任意 https 可点；HTML 预处理（见 §8）；代码块语言标注＋「复制代码」钮（clipboard 缺席不出钮）；`#帖号` 按钮定位、`@用户` 芯片；裸 GitHub 图链出媒体占位；灯箱「关闭 (Esc)」、caption 优先 alt；GIF 不再按减少动态效果抑制。
- **筛选／搜索**：回车输入法守卫；本地搜索命中 #帖号／标题／@作者／标签；输入框 type=text；磁性拇指悬停跟随；暂停钮图标 pause↔play；分段容器圆角 8；清空「清空」＋回焦；首键即时搜索。
- **骨架与样式**：toast 右下角 emerald 面、2600／5000ms、120 字截断、160ms 过渡，全站单入口 `ZC.composer.toast`；body 行高 1.42＋tabular-nums；≤640 搜索框通栏；`#zc-app[data-zc-page-hidden]` 停 spinner；列表状态卡骨架 88/74/62；状态卡文案对齐（「正在连接 GitHub 同步全仓库 Issues 与 PRs...」「GitHub 接口配额已达上限」「重新同步」「前往仓库查看」「免密连接 GitHub」）；筛空态「暂无匹配的话题或 PR」。
- **清理**：社区分片全部 `prefers-reduced-motion` 残块与分支摘除（守卫转绿）；更正「参考同设置下照常滚动」的失实说法（参考在减少动态效果下暂停弹幕，本插件按 2026-12-18 裁定照常滚动）。
- **测试桩**：`tests/helpers/assets-view-dom.cjs` 的 SNode 回链字段改不可枚举并补 `replaceChild`（断言失败时 Node 深度打印差分炸弹的根因，2026-11-28／12-29 两次事故定案）。
- **待用户裁决（未动）**：参考的 30 秒周期自动同步与全仓索引驻留架构、「提交 PR」、我方独有功能去留、上传去向（参考自动建公开仓）、快捷建话题行是否带环境信息——**已于同日裁决并落地，见 §15**。

---

## 15. 2026-12-29 B 项（用户裁决后落地：全仓索引驻留＋自动同步＋提交 PR＋控件撤除）

裁决口径（用户「继续做 B」）：B1 做、B2 做、B3 只撤纯多出来的可见控件（能力类全留）、B4 上传去向保留我方口径（不自动建公开仓）、B5 快捷行对齐参考、B6 宿主能力所限不做（悬浮卡／返回会话／lite mode／空闲休眠／远程图片／繁体）。

### 15.1 数据链：全仓索引（`community_index`，契约见 community-bridge-contract.md §6.2）
- 扩展侧按身份隔离驻留一份**全仓索引**（issues ≤25 页 ×100＋pulls ≤15 页 ×100，条目与 `community_list` 同一套装饰，PR 元数据由 pulls 车道并入，不再逐条补查），持久化进 community-cache（键 `index:snapshot`，重启后首屏秒开）。
- `load {page, force?}`：200 条一页；`force` 逐页 ETag 条件请求（全 304 回 `unchanged`，只重取变更页）；快照过期先回 `source:"cache"`，页面随即 force 刷新（A1「首屏缓存后同步」口径不变）。
- `sync`：`since` 取**索引内最大 updated_at 前推 30 秒**（不是取数时刻）——无变更时 URL 逐字稳定、ETag 命中 304、零 GitHub 限额消耗；变更按 number 就地更新／插入后按索引序重排；触顶（5 页取满）或游标丢失 → 整库重建回 `reloaded:true`。写后 `invalidateAfterWrite` 让索引标脏，下一次 load 先同步。
- 落盘节流（2026-12-29 重启复核时真机观察后补）：页面可见时每 30 秒一次 `sync`，仓库没动静也会把约 1 MB 的快照整份重写（缓存库 mtime 每 31 秒变一次）。现改为有变更立即落盘、无变更至多每 5 分钟落一次（只为续快照的新鲜窗，内存态照常前进）；无变更的节拍同样不重写未读投影。
- 页面侧（48-filters）：`reload()` 取首页＋余页拼 `ZC_FILTERS.all`；分类／标签／排序（updated／created／comments 降序）／计数全部本地完成（计数不再调 `community_counts`）；`ZC.filters.sync()` 增量并入（unchanged 零重画；reloaded 转重拉）；服务端分页控件撤除，统计改「共 N 条」，索引不完整时提示「仅收录前 N 条」；本地搜索搜全量索引，`repo:` 车道与不完整索引兜底仍走 `community_search`。自动同步触发的整取（索引为空的首取／reloaded 重拉）走静默载入：loading 相位不画骨架，错误卡／已展示列表原地保留。

### 15.2 自动同步（68-fg-sync＋90-boot）
可见且首屏结算后每 30 秒 `ZC.filters.sync()`（`setTimeout` 单链，禁 setInterval）；退避 [15,30,60,120,300] 秒 ±10%、第 min(n−1,4) 档、成功复位、`retryAt` 优先；聚焦冷却 5 秒；搜索现场／写入在途跳过；同步有变更 → `community_activity(30)` 刷弹幕池一次；hidden／closed／`data-zc-page-hidden` 零定时器。接口面 `ZC.fgSync = {minIntervalMs(5000), intervalMs(30000), backoffStepsMs, start, stop, stats, clock}`，`stats()` 顶层增 `auto／failedStreak／nextAutoAt`，`stats().counts` 增 `skippedSending／skippedPriority`（`skippedPriority`：手动／写后刷新在途时自动拍让位，FIX-007）。测试口径：稳态恰 1 枚定时器（既有「零残留定时器」断言一律计入这 1 枚；只验自身语义的用例用 `ZC.fgSync.stop()` 隔离）。

### 15.3 提交 PR（72-pr-submit＋21-css-pr-submit；后端 `community_pr`）
- 页面：工具栏「开新话题」旁「提交 PR」切换钮（两抽屉互斥）；抽屉＝源分支（`owner:branch`，已连接自动带 `login:`）／目标分支（缺省 main）／标题／说明／「自动附带仓库规范 [x] 验收清单」（缺省勾选）／「附加环境信息」（缺省勾选，复用编辑器环境签名拼装）／「立即创建 PR 并同步」／「在浏览器打开 Compare」（常量拼 `compare/{base}...{head}?expand=1`，ref 过白名单；非法时退参考同款常量兜底页 CONTRIBUTING.md）／关闭。校验次序：敏感串 → 标题（3–200）→ 源分支 → 目标分支 → 正文（3–15000）。成功 → toast「已创建 PR #n 并同步到广场」＋`ZC.select(n)`；未连接 → 内联授权条＋冻结快照，授权成功重放恰一次；`reason:"exists"` → 提示已有 PR＋链接；其余失败 → 错误行，Compare 兜底恒可用。
- 后端：校验与检查单照参考 `submitCommunityPr`／`validatePrHeadSpec`／`validatePrBaseSpec`／`ensurePrChecklistInBody`（`community-write.cjs` 导出四件纯函数）；敏感串第二道；正文经 0600 临时文件 `--input`（进程参数不含正文）；`unknown_outcome` 语义；写后失效＋索引标脏；422 经只读核对定性 `exists`。

### 15.4 控件撤除（B3）与对齐项
- 撤：弹幕控制条「折叠」钮与暂停图标钮（已存 `folded`／`paused` 偏好读回一律忽略，不能让用户卡死；筛选条「暂停双轨」是参考同款、唯一的全局暂停入口）；横幅自身「展开」小钮（工具栏帮助钮是参考同款入口，保留）；评论区头部常显「回到底部」钮（浮胶囊距底 >64px 才出现，保留）；`<520` 隐藏弹幕规则（窄屏弹幕照常显示）。
- B5：快捷建话题行只发标题、正文恒为空串、不带环境签名（参考 `minimalTitleOnly`）。
- B-F：评论并发取全——首页知道总页数后余页每 4 页一批、批内并行、在途 ≤4、按页序挂载（后页先回进缓冲，前驱补齐才上屏）、失败即停（重试从缺失最小页续取、已缓存页不重取）、15 页上限；总页数未知时退化为逐页串行。

### 15.5 验收中顺带修正：单列档（≤880）行高被压扁
真浏览器实测（实验室 480／700 宽）：应用恒 100vh，单列下行自然高度之和超出视口时，`auto` 行只拿到「最小贡献」——宿主 `overflow:hidden` 的 `#zc-ticker` 与滚动容器 `#zc-list` 自动最小尺寸为 0、`.zc-toolbar` 的 min-height 只有 48px——弹幕轨道、列表整块被裁到二十几像素，工具条换行后的第二排也被裁（第一批验收只量了 1400 宽，未暴露）。修正：行轨道取 `min-content`、弹幕宿主单列档放开 overflow（`#zc-app #zc-ticker` 抬特异度压过 17 分片的 hidden）、列表钉 310px、应用自身纵向滚动、toast 单列档改固定定位、提交 PR 抽屉单列档排到列表之后。

### 15.6 证据
- 六路实施报告 `/tmp/zc-parity-audit/impl-B-{A,B,C,D,E,F}.md`，契约 `SUMMARY-B.md`；社区全家族 1434/1434（看门狗）；QUICK PASS；变异 11/11 击杀（`gapmut-b.py`，M4／M11 另行单独复核为对题击杀）；真浏览器 `bcheck.cjs` 14/14＋`paritycheck.cjs` 16/16＋吸顶组滚动几何量测。

