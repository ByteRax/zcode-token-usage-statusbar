# 侧栏「归档管理」快捷按钮（v563）

在宿主项目侧栏工具条 `[data-testid="sidebar-search-toolbar"]` 里、「搜索」按钮（`sidebar-search-open`）**左侧**注入一枚同款 ghost 图标按钮；点击打开宿主设置页并直达「归档管理」分区。另在项目行「…」下拉菜单注入「归档管理」菜单项，点击除直达分区外还**锚定并展开对应项目的归档分组**。2026-12-03 用户需求，交付形态经确认：插件正式功能、默认显示（不加设置开关、不加功能入口）。纯渲染端：inject-main.cjs、快照协议、Python 零改动。

## 宿主侧事实（monorepo packages/ui，4.1.2 装机 asar 逐项核对）

- 工具条是普通 flex 容器（`flex min-w-0 shrink-0 items-center gap-1 px-2 pb-2`），子序为 标题（flex-1）→ grouped 占位 div → 搜索按钮 → 视图菜单（`ProjectSidebarListHeader.tsx`）。header 是 memo 组件，React 不清理非自建节点；侧栏在切设置页 / 折叠时整树卸载，返回工作区时重挂载。
- 「归档管理」设置分区 id 为 `archives`（`settingsPageConfig.ts`，`SettingsSectionId` 联合类型成员，不在 `HIDDEN_SETTINGS_SECTIONS`）。
- 打开范式（`App.tsx:760-766` 官方组合）：`setPendingSettingsSection(section)` + `openSettingsTab()`。意图机制（`lib/settingsNavigation.ts`）：
  - `setPendingSettingsSectionIntent` 写 `sessionStorage["zcode-settings-section-intent"] = section`（**纯字符串**，非 JSON），并在 `window` 上派发 `CustomEvent("zcode:settings-section-intent", {detail:{section}})`；
  - 设置页**挂载**时 `consumeInitialSettingsSection` 消费意图（显式意图覆盖「上次分区」偏好 `zcode-settings-last-section`），已开时由 `addPendingSettingsSectionListener` 监听同一事件即时切分区（监听器只读 `detail`，不消费存储）；
  - `openSettingsTab` 是 zustand store 方法，**无 window 级暴露**（preload `window.zcode` 无 openSettings）。
- 侧栏底部有常驻设置按钮 `[data-testid="task-settings-button"]`（`WorkspaceSidebarFooter.tsx`，`onClick = tabStore.openSettingsTab`）；`useAppKeyboard` 在 `window` 上挂 keydown **捕获**监听，宿主快捷键 ⌘,/Ctrl+, 触发 `openSettings`，**无 isTrusted 检查**（全 ui 包无键盘 isTrusted 过滤）。
- **归档分组与项目树同源**：设置页归档分组由 `buildArchiveGroups(tree)` 按 `tree.projects[].id` 分组（`archive-view.ts`），`ArchiveGroupCard` 把 `group.projectId` 烙成 `section[data-testid="archive-group"]` 的 `data-project-id`、host 烙成 `data-host-id`；侧栏项目行 fiber `memoizedProps.project.id` 是同一个 id（`ProjectNodeContent.tsx`）。折叠态是组件本地 `useState(false)`——**默认收起**，锚定时收起态需先点 `archive-group-toggle` 展开。

## 项目菜单入口（「…」下拉）

- 两形态都注入：**「…」下拉**（含 `virtual-project-edit`）走 `aria-labelledby` → 触发按钮 id → `closest('[data-testid="virtual-project-row"]')`；**右键 contextmenu**（无 labelledby，含 `virtual-project-context-files-*`）的来源行靠 document 捕获记录——`pointerdown`（右键/触控/笔按下，任何平台都早于菜单挂载）与 `contextmenu`（派发时机各平台不同；落在已开菜单里的不动记录，记录后补排一拍扫描）双路记行，8 秒有效期（v486 同款窗口）。两形态都经 React fiber 上溯（≤48 层）取 `memoizedProps.project` 的 `project.id` 与行 section 的 `data-project-host`。
- 菜单项克隆 `virtual-project-worktrees` 外观，剥 `data-testid`/`data-radix-collection-item`/`data-orientation`/`id`，图标 `zuIcon("archive", 16, "size-4")`，文案同按钮两语言词条；插在 `virtual-project-pin`（置顶）之前，缺锚则追加末尾。悬停走 `data-highlighted` 自挂/清残留（Radix 高亮只发给 collection 成员，v486 同款补齐）。
- 点击：`stopPropagation` + 向菜单派发 Escape 关闭（v486 同款，非 collection 成员宿主不会因选中收菜单）→ 走「打开链」直达分区，并携带 `project.id`+host 进入**分组锚定**。
- `project.id` 取不到（宿主改版/旧版）：仍注入菜单项，点击只开分区不锚定（降级明确、不猜测）；菜单打开期宿主重建 items 摘掉注入项则等下一拍补插。
- 瞬时菜单靠 1200ms 对账拍可能漏扫：补 body **直属子节点** MutationObserver（Radix portal 都在 body 直属层，聊天流不触发）+ rAF 去抖驱动同一条幂等 sync；dispose 随代际断开。

## 打开链（按钮/菜单项点击，按序降级）

1. **设置页已开**（同文档存在 `[data-testid="settings-page"]`）：只在 `window` 派发宿主的 `zcode:settings-section-intent` CustomEvent（`detail.section="archives"`），**不写存储**——监听器即时切分区；落存储反而会在用户关闭设置后再普通打开时被挂载消费、被带进归档管理（陈旧意图污染）。
2. **未开**：写 `sessionStorage["zcode-settings-section-intent"]="archives"`，再对 `[data-testid="task-settings-button"]` 调 `.click()`（React onClick 不校验 isTrusted）；SettingsPage 挂载消费意图直达。
3. **兜底**：齿轮按钮缺席（宿主改版）时合成官方快捷键 ⌘,（非 mac 为 Ctrl+,）`KeyboardEvent("keydown", {key:",", code:"Comma", bubbles:true})` 派发到 `window`；修饰键按住不会向输入框插字符。任一环节异常计 `FATAL.archOpenErr.n`，不弹错误 UI。

已开分支的 CustomEvent 构造失败（老 webview）降级走分支 2，属可接受残留：该环境下宿主自身的意图链同样不可用。

## 分组锚定（菜单项点击后）

- 携带 `{id, host}` 进入 15 秒待锚窗口；对账拍发现设置页已开且存在 `data-project-id` 匹配的 `archive-group`（多分组时优先 `data-host-id` 一致者）即**首锚**：`data-state !== "open"` 先点 toggle 展开（等 380ms 展开动画）再对分组 `scrollIntoView`（options 不可用回退布尔形态），随后转入 **8 秒宽限窗**——归档数据异步刷新会重挂分组并把展开态重置回收起，宽限期内对账拍发现分组又收起就重新展开并重滚；已展开则不动作（不反复滚动）。设置页被关或分组消失即提前结束宽限。
- 项目**没有已归档会话时分组天然不存在**：15 秒超时静默放弃属常态非错误，不计失败（归档分区本身已打开）。
- 设置页未开/分组未渲染时保留待锚任务等下一拍；待锚超时且设置页仍未出现时，若分支②写入的意图键仍在则一并清理（兜底链未成行的滞留意图防污染）；dispose 清待锚任务（含宽限）与滚动定时器。宽限期内用户主动收起会被再展开（用户意图是「展开对应的项目」，8 秒后停止，已知取舍）。

## 注入与对账（侧栏按钮）

- 按钮外观**整串复用宿主搜索按钮的 Tailwind 类**（同一文档内命中宿主编译产物，尺寸/悬停/禁用态同款），追加自有类 `zu-arch` 登记进 `00-ui-a` 的 `ZU_UI_ROOTS`（Token 声明与 tbr 标记同纪律）；不写任何自有颜色/字号/层级。图标经 `zuIcon("archive", 14, "size-3.5")` 工厂（新图标登记进 `ZU_ICONS`，lucide archive 同形；线宽 1.7 与插件其它图标一致，比宿主 lucide 1.5 略重，已知取舍）。文案 `L("归档管理", "Archive management")`（与宿主 `archives.nav` 两语言同文），挂 `title` + `aria-label`（原生 tooltip，非宿主 ControlHintTooltip，已知取舍）。
- 标记 `data-zusage-sidebar-arch="1"` + 代际 `data-zusage-arch-gen=<MY_GEN>`；对账拍扫全部工具条：缺则 `insertBefore(搜索按钮)`、位置漂移（`nextElementSibling !== 搜索按钮`）挪回、上一代残留摘除、语言切换后跟随更新 title/aria-label。找不到搜索按钮的工具条不插（fail-closed，位置语义优先）。
- 对账 `setTimeout` 自续约 1200ms（结算清句柄 + `unref`；**不用 setInterval**——statusRotator 具名切片对该段有计数契约），隐藏窗口只续约不干活（`zuDocHidden` 门）。顶层零副作用，由 12 分片 `spawnInstance` 末尾幂等启动（`mobileMode` 即退——远控页无宿主侧栏）；03 分片 `disposeOverlay` 清理链摘除本代按钮并停拍（typeof 守卫）。

## 已知边界

- 宿主未来改 `sidebar-search-toolbar` / `sidebar-search-open` / `task-settings-button` 任一 testid 或结构：按钮不再出现或点击链降级到快捷键兜底，不报错（fail-closed）。
- 菜单项依赖 `virtual-project-edit`/`virtual-project-context-files-*`/`virtual-project-worktrees`/`virtual-project-pin` 与行 fiber 形态：任一缺失不注入或降级不锚定；右键记录过期（8 秒）或未捕获到项目行时该次菜单不注入（再次右键即重新记录）。
- 设置页打开状态判定只认本窗口文档；宿主把设置页挪去独立窗口的版本会走分支 2（写意图 + 齿轮不可见 → 快捷键兜底聚焦已开窗口），届时再适配。
- 按钮无独立开关（用户拍板默认显示）；移除需改码发版。

## 验收场景

1. 工作区视图：搜索按钮左侧出现归档图标按钮，悬停有「归档管理」tooltip，外观与搜索按钮同款（尺寸/hover）。
2. 点击（设置未开）：设置页打开且落在「归档管理」分区；返回工作区后按钮仍在。
3. 设置已开（在其它分区）：点击后立即切到「归档管理」，不重挂设置页；此时返回工作区再普通点齿轮开设置：落在上次分区，**不是**归档管理（陈旧意图防护）。
4. 切设置页再返回：按钮自动补插；把按钮从 DOM 挪走/删除，至迟一个对账周期恢复。
5. 热重载：旧代按钮被摘除，新代按钮恰好一枚；语言切换 zh↔en 后至迟一个周期文案跟随。
6. 移动远控页与切片沙箱：不注入、无定时器无观察器。
7. 宿主旧版/改版（无齿轮、无工具条）：按钮不出现或点击无效但无报错，diag 计数递增。
8. 项目行「…」下拉出现「归档管理」项（置顶之前），悬停高亮与原生项一致；点击后菜单关闭、设置直达归档分区、对应项目分组展开并滚入视野；分组默认收起的项目同样先展开。
9. 无已归档会话的项目：菜单项点击后归档分区打开、无锚定动作、无报错。
10. 取不到 project.id（宿主改版模拟）：菜单项仍在、点击只开分区不锚定。
11. 项目行右键 contextmenu：出现「归档管理」项（置顶之前），点击后菜单关闭、直达归档分区并锚定展开对应分组；右键后立即再右键另一项目行，记录随新右键更新。
