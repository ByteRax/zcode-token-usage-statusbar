# 项目自定义图标（Project Custom Icons）

状态：冻结（SPEC_LOCK，2026-11-30）。关联 Issue #549（`Refs #549`）。取证依据：`specs/zcode-issue-549-goal-pack`（本地实施包，不入库）+ 运行证据目录 `host-evidence.md`/`plugin-seams.md`（仓库外）。基线 fork/main `372d5a48f8fdf63cf875ca98f921a530ac9fd3ad`（宿主 ZCode 4.0.0、官方源码 tag v4.0.0 实证）。

## 1. 范围

P0（本 PR 交付）：本地项目 Emoji/Lucide 图标选择（双 Tab+搜索+预览+恢复默认）、侧栏项目行、编辑项目弹窗入口、Composer 当前项目与候选、原生设置项目管理行、两类项目快捷菜单入口、插件设置总开关、跨窗口一致、持久化、热/冷版本错配降级、深浅主题/窄窗/键盘可达。

P1（本期全部**不实施**，后续独立任务）：F13 Lucide 预设色、F14 分类与最近使用、F15 集中管理、F16 新建项目即设置与远程项目。理由：P0 已是本仓库近年最大单体功能，2 轮审查预算内收敛优先；P1 各项均无用户不可恢复的缺口（P0 完整可用）。自然继承行为（非 P1 范围）：软删除项目恢复复用原 ID（宿主 `project-repository.ts:346-350` 实证），其图标映射按 ID 键控自动随之恢复；新 ID 不继承（显式规格）。

P2+：导入导出、图片上传、标签分组、自动推荐、WorkBuddy、手机远程——不做，永不向移动端 relay/WorkBuddy 下发图标数据。

## 2. 身份契约（最高风险项）

- Identity = `{host, id}` 二元组。`host` = 宿主行属性 `data-project-host` 的原值（本地恒 `"local"`，官方 `ProjectNode.tsx:93`）；`id` = `data-project-id` 原值（宿主 randomUUID，`project-repository.ts:326`）。P0 仅对 `host === "local"` 的项目提供写入口与图标渲染；远程行（图标槽承载连接状态 `RemoteConnectionStateIcon`）一律不动。
- 禁止把项目名、路径、首根、当前任务、显示名当作身份；禁止对 id 做 trim/lowercase/realpath 等归一化。任一属性缺失/为空/含控制字符 → 该行 fail-closed（不渲染自定义图标、不出现写入口）。
- 存储条目键控用条目对象 `{host,id}`，序列化为稳定 JSON；插件内部 map 键 = `JSON.stringify([host,id])`（避免 `:` 拼接碰撞）。同 id 跨 host 不串扰（宿主 `CONTRACT.md:23` 复合身份语义）。
- 同名/同路径不同项目、多 roots 顺序变化、改名、worktree 行（挂宿主项目的 `ManagedWorktreeCreatingRows`，无独立 project 行）均因按 ID 键控而天然正确；软删除不删映射（孤儿保留，恢复复用 ID 即显示；P1 才提供孤儿清理，本期无任何自动删除）。

## 3. 存储与主进程（唯一 owner）

### 3.1 文件

- 路径：`<运行目录>/project-icons.json`（运行目录解析与 `config.json` 同源，`inject-main.cjs` 既有 HERE 常量）。不硬编码 HOME、不跟随工作区、不是 quota-secrets.json。
- schema v1：

```json
{
  "schemaVersion": 1,
  "revision": 3,
  "enabled": true,
  "entries": [
    {"host": "local", "id": "<宿主项目ID>", "icon": "lucide:activity", "rev": 3}
  ]
}
```

- `revision`：全局单调递增（每次成功写 +1，从缺失文件首次写起为 1）。`entries[].rev`：该条目最后变更时的全局 revision。条件写用 `expectedRev`（整数 ≥0，或 `null`/缺省=期望该条目不存在）。
- `enabled` 缺省 true（文件不存在=空配置、功能可用、无任何条目）。首次合法修改才落盘。
- 上限：entries ≤4096；host/id/icon 单字段 ≤256 字符；文件 ≤1 MiB；超限拒绝**新增**（含 enable 之外的 set），不静默截断旧条目。
- 键卫生：entries 内 host/id 不得为空串、不得含控制字符；条目键必须是 own enumerable 白名单键（`host,id,icon,rev`）；反序列化后按白名单重建对象（防 `__proto__`/`constructor` 污染）；重复条目（同 host+id）取**最后一条**并在读取时去重（写入路径天然不会产生重复）。

### 3.2 读写语义

- 读：文件缺失=空配置（不强制创建）；JSON 解析失败/截断/schemaVersion>1/根非对象 → **fail-closed**：保留原文件字节，状态标 `corrupt`（或 `unsupported-schema`），一切写动作返回 `corrupt` 错误，渲染端按「原生回退+设置页提示」降级；绝不按空配置覆盖。部分条目非法：整文件按 corrupt 处理（P0 不做条目级容错——避免静默丢条目语义）。
- 写（`set`/`reset`/`enable`）：单一进程内队列串行 + **锁文件互斥协议**（等价机制，D009；R1 审查后定稿参数）：
  1. `O_EXCL` 创建 `<file>.lock`，写入 `{pid,ts}`；被占则有界重试（40 次 × 100ms ≈ 4s，仍拿不到按 `busy` 返回）。接管判据=**锁主 pid 存活检查为主判据**（`kill(pid,0)` ESRCH 即死主，立即接管）+ 锁龄 30s 天花板兜底（只有年龄判据会把活写者的锁在等待里「等老」误接管——3s 阈值实测复现）。rename 接管后**重读锁内容核对本进程标记**，不是自己的标记（竞争者抢先）则回退重试，防双持锁。永不删除他人新鲜锁；释放时锁内容核对本进程标记才 `unlink`。
  2. 锁内重读最新文件并校验（与内存无关）；执行条件写：set/reset 按 `(host,id)` 匹配既有条目比对 `expectedRev`（期望存在而实际不存在/或 rev 不等 → `conflict`）；成功则更新该条目（或删除）并 `revision = max(revision, 受影响条目旧 rev) + 1`。**禁用态写门**：`enabled=false` 时 set/reset 一律 `disabled` 拒绝（enable 动作自身不受门控）。
  3. 稳定序列化（2 空格缩进、LF、UTF-8、键序固定 schemaVersion→revision→enabled→entries）→ 同目录临时文件（`.tmp.<pid>` 命名，写前清理本文件前缀的崩溃残留 tmp，写后 `rename` 原子替换）。
  4. 读侧：仅 `ENOENT` 视为「文件不存在=空配置」；其余读失败（EBUSY/EACCES 等）一律 fail-closed 按 `corrupt`，绝不当空配置继续（否则锁内写会覆盖真实文件清掉全部条目，R1 审查 B-MAJOR2）。
- 写失败（磁盘满/权限/IO）：保留旧文件与内存不变，返回 `io_error`，绝不假装成功。enable 为 false 时：写动作（set/reset/enable 之外的）一律 `disabled` 拒绝；`enable` 动作自身不受 enabled 门控。
- 主进程不注册 fs.watch（P0；外部手改文件在下一次读动作经 mtime 变化感知）；渲染端不直接读写该文件，无 localStorage 第二真值。

### 3.3 与既有配置的关系

- 不写 `config.json`（不走 `runtime_lock.py update_config`——该命令契约绑定 config.json 合并语义，不跨文件套用）；`enabled` 唯一真值在本文件（D006）。
- 不改动 `runtime_lock.py`；Node 侧锁协议是新增等价机制（有专测：并发串行、陈旧接管、所有权释放、崩溃残留恢复）。

## 4. IPC 契约（信任门内）

通道：渲染端 push `window.__zusagePluginRequests`（既有轮询泵，`inject-main.cjs:3527`，trustedSender 门 :380-388），回执 `window.__zusagePluginResult({id,...})`。**新增 4 个 action**（if 链插入，前缀委托先例 resmon-）：

| action | 请求载荷 | 成功回执 | 失败回执 |
|---|---|---|---|
| `project-icons-read` | `{}` | `{ok:true, protocol:1, enabled, revision, entries:[{host,id,icon,rev}], state:"ok"\|"corrupt"\|"unsupported-schema"}` | `{ok:false, error}` |
| `project-icon-set` | `{host,id,icon,expectedRev}` | `{ok:true, revision, entry:{host,id,icon,rev}}` | `{ok:false, error:"invalid"\|"conflict"\|"disabled"\|"corrupt"\|"unsupported-schema"\|"busy"\|"limit"\|"io_error"}` |
| `project-icon-reset` | `{host,id,expectedRev}` | `{ok:true, revision}` | 同上 |
| `project-icons-enable` | `{enabled:boolean, expectedRevision}` | `{ok:true, revision, enabled}` | 同上 |

- 校验（主进程）：发送者过 trustedSender；载荷键集严格白名单（action/requestId 之外的未知键按 invalid 拒绝，R1 落地）、类型严格（host/id 非空 string ≤256 无控制字符、icon 命中登记库校验集、expectedRev 为非负整数或 null、enabled 严格 boolean）；污染键（`__proto__` 等）按 invalid 拒绝。内部错误脱敏，不回显路径/载荷。
- **登记库校验集同源**（D008）：主进程持有紧凑校验集（lucide key 全集 + emoji 原串全集，无 path/无标签），渲染端分片持有完整登记库（含 path/标签/关键词）；一致性测试断言两处集合逐键相等（漂移即红）。
- 推送：写成功后主进程向全部可信窗口 executeJavaScript `window.__zusageProjectIcons({gen:revision, enabled, revision, entries})`（独立推送名，仿 `__zusageGitState` 先例）；渲染端按 gen 去重，旧 gen 丢弃。payload 封顶（entries ≤4096 条、无 P1 字段）。
- **版本握手**：旧主进程对未知 action 统一回 `ok:false`（`inject-main.cjs:3713` 实证）→ 渲染端判 `error:"unknown-action"`（主进程回执无 protocol 字段时同判）→ 进入「主进程不支持」降级：入口隐藏/置灰、设置页显示「需要更新/重启 ZCode 才能使用」，无重复请求风暴（探测结果缓存于 store）。
- mobile relay / WorkBuddy / MCP / CLI / `/usage` stdout：零接触（不加字段、不下发）。

## 5. 渲染端架构

### 5.1 分片与加载序

新增 4 个进程级分片（字典序落在 `05-perf-patches.js` 之后、`05-project-open-folder.js` 之前；顶层只允许 var/function 声明，跨分片访问在函数体内；不用 `setInterval`，周期自续约用 `setTimeout`+unref；块注释内禁 `*/`）：

| 分片 | 职责 |
|---|---|
| `05-project-icons-registry.js` | 登记库数据与查找：`zuPicoRegistry`（emoji/lucide 全量：key/value、双语标签、关键词、分类、lucide el 几何）、`zuPicoLookup(value)`、`zuPicoSearch(tab,query)`、`zuPicoValidateValue` |
| `05-project-icons-store.js` | 文档级单例 store：能力探测（`project-icons-read`，unknown-action → unsupported 缓存）、快照缓存（gen 去重）、订阅（surfaces/picker/settings）、动作封装（set/reset/enable 带超时与代际）、`__zusageProjectIcons` 推送接收 |
| `05-project-icons-glyph.js` | 字形渲染与 surface 适配器公共件：`zuPicoGlyphEl(value)`（emoji span / lucide svg createElementNS）、sidebar/composer/management 三个 adapter（detect/resolveIdentity/apply/restore，签名幂等）、对账观察器（仅配置非空时挂载） |
| `05-project-icons-ui.js` | 两个入口注入器 + picker：项目菜单项注入（复用 05-project-open-folder 的 portal 扫描/克隆手法）、编辑弹窗按钮注入、picker 弹层（草稿/Tab/搜索/键盘/焦点/主题） |

- 共享文件改动（主 Agent 单一合入）：`00-boot-state-i18n.js`（启动自清选择器加 `.zu-pico-*` 浮层类）、`06-instance-dom-and-styles.js`（VERSION→v508+台账）、`09-instance-settings-and-notes.js`（总开关 UI）、`10-instance-subpanel-and-composer.js`（isOwnOverlay/OWN_LAYER_SEL）、`12-instance-mount-and-boot.js`（dispose 链）、`inject-main.cjs`（存储+动作+推送）、CSS no-drag 规则（浮层根）。四处弹层登记对称性由 `AntiReworkContractTests` 校验。
- 零新增分发文件：全部经 `overlay.js`（构建拼接）与 `inject-main.cjs`（既有清单成员）分发；`sync_plugin.py` 后副本自动同步。

### 5.2 字形应用与还原（React 对抗）

- 只增强已证实的槽位：侧栏行 `div[data-testid="virtual-project-row"]` 内、`virtual-project-toggle` 按钮之前的图标容器（含 svg 的第一个前置兄弟，官方 `ProjectNodeContent.tsx:252-271` 本地分支 `ProjectFolderIcon`）；composer 候选/当前项目行同法（`composer-project-menu` 内带 `data-project-id` 的项）；管理行 `project-management-row`（`data-project-id`+`data-host-id`）。
- 手法：自有节点**相邻插入**（原生节点后），原生节点可逆隐藏（记录原 inline `display` 后置 `"none"`，节点打 `data-zusage-pico-native="1"`）；不 replaceChild、不改 React props、不动 aria/未读点/拖拽/右键。签名 `host|id|value|generation` 相同不重写；行身份属性变化（复用/换绑）→ 先还原旧增强再重判。缺身份/value 非法/host≠local → 还原原生。
- 还原：摘自有节点、恢复原生 display、清自有标记。观察器仅挂已定位容器（侧栏树、管理列表、composer 弹层容器），body 直属 childList 仅用于 portal 发现（复用文档级单例观察器，250ms 节流+rAF）；**无配置（entries 空或 disabled）时不挂任何图标对账观察器**，仅保留菜单/编辑器入口注入所需的最小 portal 发现；搜索只在 picker 打开时运行。
- 生命周期：dispose/disable/热重载（`__zusageGen` 代际守卫）/窗口关闭全链清理；连续 10 次开关循环后插件自有 DOM 节点、监听器、观察器计数不增长（测试锁定）。

### 5.3 项目菜单入口（F09）

- 复用 05-project-open-folder 证据链：右键来源行记录（pointerdown button=2 + contextmenu 8s 窗口）、`[data-radix-menu-content][role="menu"]` 且含 `virtual-project-*` 的 body 直属 portal、菜单项克隆既有 menuitem 并剥 `data-testid/data-radix-collection-item/id/data-orientation`。
- 新菜单项「更改项目图标」（palette 线性 SVG 同构克隆源图标）：插在「编辑项目」之后；已设置时菜单内追加「恢复默认图标」（显式确认后单项目提交，走 `zuConfirm`）。身份取右键来源行；无身份/远程/禁用 → 不注入。
- 已知限制（记录）：克隆项无 `data-radix-collection-item`，Radix 方向键不经过（v486 同款取舍）——键盘可达性由编辑弹窗内入口承担（P0 键盘路径），菜单为鼠标快捷入口。
- 菜单关闭与 picker 打开顺序：点击菜单项先派发 Escape 收菜单（既有先例），下一拍再开 picker，避免两层浮层同收/点击穿透。

### 5.4 编辑弹窗入口与提交语义（F06，Mode B / D005）

> 宿主 DOM 事实（R1 审查+官方 v4.0.0 源码定谳）：侧栏行菜单项（`virtual-project-edit` 等）**只有 data-testid、不带任何身份属性**（ProjectNodeContent.tsx `ProjectMenuItems` 渲染）；composer 菜单项**同时带 `data-project-id` 与 `data-project-host`**（ProjectComposerMenu.tsx:416-417）。因此编辑弹窗的身份绑定链=「行内点击实时记录（closest data-project-id）→ 菜单扫描期记录的归属身份（zuPicoMenuIdent，8s 窗口）」，两源都失败即不出按钮。

- 注入：编辑弹窗（body portal 含 `[data-testid="virtual-project-name"]`）内，名称输入行同排末尾小图标按钮（16px，当前图标预览或中性图标；键盘可达、aria-label「更改项目图标/Change project icon」）。
- 身份绑定：触发链记录——侧栏行菜单「编辑」、右键菜单、管理行菜单、composer 菜单的编辑入口点击时记录来源行身份（8s 窗口，同 v486 手法）；弹窗出现时绑定最近记录身份。**绑定失败（无记录/超时/歧义）→ 按钮不出现**（fail-closed，不猜）。
- 提交模式 B（独立提交）：picker 内「应用图标」即对**已存在项目**提交 `project-icon-set`，按钮副文案明确「仅应用图标，不修改名称或文件夹」。未 Apply 的草稿在关闭时丢弃；用户之后取消宿主表单不回滚已应用图标。新建项目（无 ID）：弹窗内按钮不出现（无身份绑定失败自然隐藏），菜单入口不注入。
- 宿主保存与图标互不阻塞：图标写失败只影响图标（picker 内报错可重试），不触碰宿主表单状态。

### 5.5 Composer（F07）

- 当前项目 trigger 与候选逐项增强（`composer-project-menu` 内 `[data-project-id]` 项，`data-project-host==="local"`）；当前项目归属信任宿主 draft 绑定（不自建推断）。无项目/项目外/离线 → 原样。

### 5.6 设置页（F10）

- ⚙ 面板新增「自定义项目图标」开关（章节归属与 09 分片既有分区结构对齐，随实现落地；双语 `L()`），说明文案：「为本机项目设置 Emoji 或内置图标；关闭不会删除已保存设置」。
- 开=读配置+广播订阅+入口注入；关=还原全部增强、停对账观察器、停写入口，**保留映射数据**；重开=重读+重挂。未配置主进程（unknown-action）→ 开关置灰+「需要更新/重启 ZCode 才能使用」（relaunchSupported/insightsEntrySupported 先例）。开关状态不落 localStorage（真值在主进程文件）。

### 5.7 Picker（统一选择器，F01–F04）

- 结构：标题「项目图标」+当前项目名（ellipsis+title）+草稿预览；Tab「表情/图标」（role=tablist，箭头/Home/End）；搜索框（清空按钮、空态文案「没有找到匹配的图标」）；网格（emoji 区/图标区各自全量渲染——库 ≤450 项，无需虚拟化）；底部：状态行（错误/冲突提示）+「恢复默认 / 取消 / 应用」。宽 360px（视口减 24px 安全边距钳制），高 ≤min(460px, 视口高−32)，网格滚动。
- 草稿：选中只更新预览；Tab 切换保留草稿；搜索各 Tab 独立记忆但重开 picker 归零（不带上一项目搜索）；同一项目重复打开复用同一 picker 实例（document 单例，重开重绑身份）。
- 校验与渲染：值必须命中登记库（`zuPicoLookup`）；emoji 走 textContent 单一登记序列；lucide 用 createElementNS 构建固定根属性 svg（viewBox 0 0 24 24/currentColor/stroke 系），路径数据来自登记库常量；无 innerHTML/事件/外链注入面。
- 提交：Apply → `project-icon-set`（expectedRev 取 store 快照该条目 rev，无条目传 null）→ 成功：store 快照经推送更新→全 surface 对账→picker 关闭并还原触发元素焦点（不存在则 body）。失败分支：`conflict`→「此项目图标已在其他窗口更改，请重新载入后选择」（重读快照+草稿保留）；`disabled`/`corrupt`/`io_error`→友好文案+重试；超时/`unknown-action`→「需要更新/重启 ZCode」。提交中禁用 Apply（取消可用）；切换项目/关闭时丢弃迟到回执（代际校验）。
- 恢复默认（picker 内）：草稿置「默认」，Apply 实际执行 reset；无映射时该按钮禁用。菜单内恢复默认走显式确认（zuConfirm）后直接提交。
- 键盘/读屏：Tab 顺序=搜索→Tablist→网格→底部按钮；网格 roving tabindex（←→↑↓移动、Home/End 行首尾、Enter/Space 选中）；Escape 只关 picker（capture+stopPropagation，同压缩弹框协议），不动其后宿主编辑器；焦点回归触发元素；选中态=边框+勾选+`aria-pressed`；图标装饰 `aria-hidden`；aria-label 双语。触控可点；hover 提示非唯一标识。
- 主题/几何：配色全走宿主 `--color-*` 变量；字号 `var(--ui-font-size)`；深浅色自动；320px 视口不横向溢出、不遮关闭按钮；emoji 系统字体栈固定容器居中（不拉行高）；`-webkit-app-region:no-drag`。

## 6. 宿主能力矩阵与错配

| 场景 | 行为 |
|---|---|
| 新 overlay + 旧 main（未重启） | read 动作 unknown-action → unsupported 态：无写入口、无增强、设置页提示；无重复探测（缓存） |
| 新 main + 旧 overlay | 旧 overlay 无动作调用，文件不被触碰；推送无人消费 |
| 宿主 4.0.0（当前） | 完整功能 |
| 宿主未来内建图标（projects.icon 列） | 检测：行内已出现非原生图标槽标记时插件让位（apply 前检查槽内是否已有宿主自有图标节点——探测手段在实现期以真机证据固化，未证实前默认插件优先，记录为已知风险） |
| 远程项目/非桌面 | 不增强、不写入、不下发 |
| WorkBuddy/移动端 | 数据链完全隔离（无动作、无推送） |

冷文件：`inject-main.cjs` 变更需完全退出并重启 ZCode 才生效——PR/文档/issue 回复均写明。

## 7. 性能预算

- 硬门禁：未配置/禁用=零对账观察器、零周期任务、零周期 IPC（仅 menu/编辑器入口的 portal 发现，事件驱动）；空闲时无自续约任务在跑；关闭/重载 10 次循环无 DOM/监听/观察器累积；同签名零 DOM 写；聊天流式热路径（updateLive/turn-stats ingest/track）零新增调用；100/500/1000 合成项目压测无卡死/爆内存/死循环；单项变更只更新对应行。
- 观察器形状：portal 发现=body 直属 childList 单例（复用）+250ms 节流+rAF；容器对账=容器级 observer（侧栏树/管理列表/composer 弹层），childList+attributes(过滤 data-project-* 前缀)，签名门去抖；自身 DOM 变更不触发自激（自有节点带 `data-zusage-pico-*`，observer 回调内跳过）。
- 主进程：读缓存 + mtime 失效；写队列串行；广播仅在成功写后；无文件监听。

## 8. 资产与许可

- Lucide 数据：官方 lucide-static（ISC）构建期提取，逐字节保留 path 数据；`THIRD_PARTY_NOTICES.md` 登记 ISC 许可全文与来源版本；渲染分片头部声明来源。不引入 lucide-react/npm 依赖；不使用运行时 CDN。
- Emoji：手工策展白名单（值+双语标签+关键词），记录策展方式；全部过 RGI_Emoji 校验；不含非白名单任意粘贴值（picker 无自由输入，搜索只筛白名单）。
- 不复制 fork 的 TS/React 代码；fork 仅作语义参考（Apache-2.0，已核对无新增第三方依赖）。

## 9. 验收对账

- F01–F12（P0）逐条对照 02_PRODUCT_UI §2.1 表；T01–T25 按 06_TEST_ACCEPTANCE §6.2 执行并填 `10_EVIDENCE_MATRIX.tsv`（仓库外）。T23（Windows x64 4.0.0 报告环境）本机无 Windows → 如实 NOT_RUN/BLOCKED；T24（macOS）走隔离第二实例配方（tests.md §4）+ 真机 CDP 只读核验 DOM 形态。
- 关键回归文件（新增）：`tests/overlay-project-icons-registry.test.cjs`（含 D008 一致性断言）、`tests/overlay-project-icons-store.test.cjs`、`tests/overlay-project-icons-surfaces.test.cjs`（字形应用/还原/身份重绑与菜单/编辑器注入合并覆盖）、`tests/overlay-project-icons-picker.test.cjs`、`tests/overlay-project-icons-settings.test.cjs`（接线与四处登记对称）、`tests/inject-project-icons.test.cjs`（存储/锁/条件写/回执）。
- 文档：`docs/user-guide.md`、README 三语功能与限制、`config.example.json` 不涉及（无新配置键）；`THIRD_PARTY_NOTICES.md`。

## 10. 决策记录（本 spec 内）

| ID | 决策 | 依据 |
|---|---|---|
| D004 | 主进程逻辑进 inject-main.cjs，零新增分发文件 | A01 §8：两产物均在 FILES；旧主进程本就无法路由新 action |
| D005 | 编辑弹窗 Mode B 独立提交 | A02 C：保存链 onSaved→onClose 无全局成功事件，Mode A 的「宿主保存成功」不可靠观察 |
| D006 | enabled 存 project-icons.json 单一真值 | 03 §3.3 允许项；避免 config.json 双真值 |
| D008 | 登记库双份+一致性测试（渲染全量/主进程紧凑校验集） | 03 §3.5 同源或一致性检查；主进程不能 require 渲染分片 |
| D009 | Node 侧锁文件协议（O_EXCL+陈旧接管+所有权释放+有界重试） | 03 §3.3「有真实测试的等价机制」；单写者由单实例锁保证，多进程防御仍有测试 |
| D010 | P1 全部暂缓（F13–F16），软删除恢复的 ID 语义为 P0 自然行为 | 见 §1 |
