# 状态条设置中心 V2（全局独立居中窗口）契约规格

状态：已冻结（对应 `VERSION = "v566"`）。

## 1. 背景与目标

新建会话时输入框在应用视口中垂直居中，旧版 `.panel.zu-settings` 按状态条/输入卡片上方可用高度（`anchorTop - 18`）与卡片宽度定位，导致设置窗口空间受限、导航文字被截断、且状态条临时隐藏（如流式遮挡、切精简档）或输入框位移时会连带收起或跳动。

本规格将 `.panel.zu-settings` 升级为**应用视口内全局独立居中的响应式设置窗口**，同时保持全部既有设置分区、偏好键、业务语义、i18n、更新红点、热重载与共享移动远控页的向后兼容。

## 2. 视觉与响应式尺寸契约（CSS px）

### 2.1 居中容器与视口安全区
- DOM 拓扑：document 级单例遮罩 `.zu-settings-backdrop` 与当前活动实例的 `.panel.zu-settings.zusage-panel` 同级直挂 `document.body`，打开时将遮罩插入活动 `panel` 正前方（`panel.parentNode.insertBefore(backdrop, panel)`）。
  - 两者共享层级 `z-index: var(--zu-ui-z-popover, 2147483646)`，确保 `panel` 恒在遮罩之上，且两者恒在所有 `z-modal`（`2147483647`）插件自有子弹窗（`zuConfirm`/`.zu-compact-dlg`、`.zu-mp-ov`、`.zu-rot-pk-dlg`、`.zu-qd-dlg`、`.zu-ud-dlg`、`.zu-pet-lib-dlg`、`.zu-pico-ov`、`.zusage-enhance-full`）之下。
  - `panel` 维持 `document.body` 直接子元素身份，不破坏依赖 `body.children` 查找 `.zusage-panel` 的既有契约；但**只在打开期间在文档里**——关闭态整树脱离文档（§4「关闭态脱离文档」）。
- 尺寸与边距公式（全部由 CSS 计算，不读状态条或输入框矩形）：
  - 横向边距：`W >= 720` 时每侧 `24px`；`W < 720` 时每侧 `12px`。面板宽 `P = min(1104px, max(0px, W - 2 * padX))`（原上限 `920px`，12-05 用户要求放大：宽 +20%）。
  - 纵向基础边距：`H >= 600` 时上下各 `40px`；`360 <= H < 600` 时上下各 `32px`；极矮视口 `H < 360` 时收敛为上下各 `12px` 并直接将 `--zu-set-top-safe` 固定为 `12px`，确保标题栏关闭按钮与底栏始终可达、不设置导致视口溢出的固定 `min-height`。
  - 顶部安全区：`topSafe = max(baseTop, titlebarSafe)`，其中 `titlebarSafe` 仅在窗口打开与 `window.resize` 时探测一次可见的宿主顶部标题栏/拖拽区（多采样点取最大值，兼容 ZCode 4.1.2 主区 `top=5..bottom=53` 外框偏移，上限 `56px`；未命中或极矮视口 `H < 360` 时移除内联 `--zu-set-titlebar`）。
  - 面板高 `Q = min(1036px, max(0px, H - topSafe - bottomSafe))`（原上限 `720px`，与宽度同批放大），在可用安全矩形内垂直水平居中。
- 打开/同步时清除可能残留的旧内联锚定属性（`top`、`left`、`width`、`height`、`--zu-settings-height`）。

### 2.2 导航三档断点
按面板实测宽度 `P` 切换（不再使用旧 `620px` 阈值），仅状态变化时更新类名：
- `P >= 760`：标准导航 `208px`（无附加类名）。
- `540 <= P < 760`：紧凑导航 `180px`（`.zu-nav-compact`）。
- `P < 540`：图标轨道 `52px`（`.zu-nav-icons`）；每个 `.zu-navitem` 携带 `title` 与 `aria-label` 以支持悬停/键盘/读屏辨识。

### 2.3 固定头尾、内容滚动与溢出渐隐
- 标题栏（`.zu-settings-head`）与底栏（`.zu-settings-foot`）标准高度 `48px`（`min-height: 48px`，极矮窗口允许紧凑），保持固定不随内容滚动；关闭按钮 `.zu-settings-close` 最小命中区 `36×36px`，保持 `-webkit-app-region: no-drag`。
- 底栏保留左侧「重启 ZCode」（`.zu-settings-relaunch`）与右侧状态文本、「联系与支持 · 领红包」（`.zu-settings-contact`，v650 起打开双码弹窗、v864 起三码弹窗，见 specs/contact-support.md）、「反馈问题」（`.zu-settings-feedback`）；**移除常驻滚动文字按钮 `.zu-settings-scroll`** 及其点击处理与文案。
- 右侧内容区（`.zu-settings-body`）为唯一常用纵向滚动容器，左侧导航仅在溢出时独立滚动；关键 flex 子节点均带 `min-height: 0; min-width: 0`。
- 仅当内容区存在真实剩余可滚动高度（`scrollHeight > clientHeight + 2` 且 `scrollHeight - clientHeight - scrollTop > 2`）时，在 `panel` 上挂 `.zu-settings-more` 以在下缘显示 `pointer-events: none` 的弱渐隐（`mask-image`），滚到底部或无溢出时自动移除，不遮挡最后一项或键盘焦点。

### 2.4 主题、遮罩与动效
- 配色全部复用现有 `--zu-ui-c-*` 与宿主语义变量包装契约；设置面板显式关闭 `backdrop-filter`（覆盖通用 `.panel` 的 blur，不修改 `.panel` 通用类）。
- 遮罩 `.zu-settings-backdrop` 禁止 `backdrop-filter: blur`，深色为等效黑 `28%`（`color-mix(in srgb, black 28%, transparent)`），浅色 `.zu-light` 为等效黑 `16%`（`color-mix(in srgb, black 16%, transparent)`），随 `applyTheme` 实时切换，不重建 DOM、不丢失输入或焦点。
- 打开过渡使用 `120ms`（`--zu-ui-dur-fast, 120ms`）仅 `opacity`/`transform` 动画，（全局规则，站长 2026-12-18 裁定：所有动画忽略系统「减少动态效果」，不再有 reduced-motion 降级。）

## 3. 文档级协调器、模态语义与入口统一

### 3.1 单活协调器（`zuSettingsCoord`）
- 作用域：外层 IIFE 内的 document 级单例，维护 `{ ownerId, gen, panel, gear, close, syncViewport, syncTheme, isSuspended, isModal }`，每 renderer/document 至多一套活动设置窗与遮罩。
- 跨分栏切换：其他分栏请求打开时，先对旧 owner 执行完整的 `close(false, "owner-switch")` 清理事务，再激活新 owner；不在实例间复制私有状态，不因新数据帧抢占 owner。
- 统一打开入口 `openSettings(opts)`：收编全部 8 处入口（齿轮点击、`chip.__zuOpen`/右键、`zuAhOpenCurrentSettings`、`openEnhSettings`、`openMascotSettings`、`zuQdIoObj.openSettings`、`openAcThresholdSettings`、`zuRcTipOpenSettings`）：
  - 维持「先挂回 `body`（关闭态面板不在文档，`!panel.parentNode && !panel.parentElement` 才补挂）→ 先 `.open` → `sysmonWantRecalc()` → `try syncPanel()`」顺序；若 `syncPanel()` 抛错，走完整 `closeSettings(false, "open-error")` 回滚，不留半开面板、遮罩或孤儿监听。
  - 普通打开（未指定 `section`）保留待重启红点自动落 `"update"` 并 `ackUpdateDots()`；显式指定 `section`（如账号管家、宠物、提示词增强、自动压缩阈值、额度明细）直接落目标分区。

- 通用分区中「自动压缩上下文阈值注入」与「独立压缩模型」使用同级卡片。阈值状态紧随阈值控件；「获取模型列表」与模型卡标题同排，窄屏允许换行。关闭阈值仅收起阈值数值行，不影响模型卡。
- `auto_compact_patch` 只控制阈值，关闭时阈值状态为 `off`，不影响压缩模型的选择与使用。阈值开启时预装受支持的摘要钩子，关闭时仅在指定模型时安装摘要补丁；二者都停用时还原引擎。已加载钩子的会话热读模型配置。`summaryModelSupported` 表示可以选模，不表示已安装。
- 仅当 `ENGINE_TARGETS` 对应条目登记了摘要补丁且原版引擎 SHA256 精确匹配时，才启用独立压缩模型。重复启动或升级时在内存中逆还原已知补丁后核验；仅靠版本号和唯一锚点匹配的引擎仍可使用阈值补丁，但不启用独立模型。已装的完整摘要补丁在原版指纹不符时移除，保留用户配置，阈值补丁按开关处理；补丁残缺时拒绝改写引擎。
- 压缩模型列表仅由「获取模型列表」按钮读取，进行中不重复请求，完成后可立即再次获取。按钮获取中禁用，成功后显示可选模型数量（不计「跟随会话模型」和额外回显项）；空列表与请求失败分别提示重新获取或重试，失败保留上次成功的列表。列表查询（`summary-list`）只回复请求窗口，不广播插件状态；成功写入模型、档位或阈值后仍向各窗口广播。打开或重开设置、状态同步和保存均不读取目录；保存沿用最近一次手动获取的列表。主进程模块单独热换导致目录失效后，界面需重新获取列表再选模，清空选择不受影响。未获取时仍回显已保存的模型及思考档位，并允许切回「跟随会话模型」。

- 引擎不再支持选模时，若已保存模型，保留切回「跟随会话模型」的入口，禁用获取和改档。另一窗口切换模型或修改档位后，不接受旧下拉框的编辑。成功获取的空列表也参与保存校验；刷新后档位已移除时，仍回显已保存的值，模型仍在列表中时允许改回默认。请求超时解除锁定，迟到回执不覆盖新状态。
- 目录按宿主桌面 home 的 `setting.json` 解析数据目录，遵循个人和内置 provider 配置路径覆盖。缺失文件按空配置处理，读取或解析失败不更新列表。开发安装与普通安装共用引擎读取的标准配置目录；新版摘要钩子发现 `.plugin-overlay-optout` 时不使用独立模型。

### 3.2 模态交互、焦点与子弹窗优先级
- 桌面模式（`!mobileMode`）：打开时挂载单例遮罩 `.zu-settings-backdrop` 阻断背景鼠标交互，设置 `aria-modal="true"`，并仅在打开期间绑定 document 级捕获相键盘监听：
  - **遮罩默认不点击关闭**：遮罩的 `mousedown`/`click` 仅阻断穿透，防止误触丢失表单草稿或测试状态；旧 document 外点关闭监听在桌面模态下不关闭设置窗。
- **上层弹窗优先与宿主防死锁**：
  - 当存在任一可见插件子弹窗（`.zu-compact-dlg`/`.zu-mp-ov`/`.zu-rot-pk-dlg`/`.zu-qd-dlg`/`.zu-ud-dlg`/`.zu-pet-lib-dlg`/`.zu-pico-ov`/`.zusage-enhance-full`，均位于 `z-modal` 高于设置窗）时，暂停设置窗的焦点陷阱与 `Escape` 捕获，由顶层窗口处理。
  - 当存在可见宿主原生模态/alertdialog（通常低于插件遮罩）或切入宿主原生设置页且非 `qdGrantBusy` 临时让位时，`track()` 在 `!composer` 早退、compact 早退与 `cardMode` 空闲门之前立即收起设置中心；若在 `track()` 收起前的极窄竞态内收到 `Escape`，协调器主动收起设置中心解除遮罩死锁。
  - **`Escape`（非 IME 组合态、非 `defaultPrevented`）**：`preventDefault()` + `stopPropagation()` + `stopImmediatePropagation()` + `closeSettings(true, "escape")`，不穿透给底层宿主（防止触发宿主停止生成）。
  - **`Tab` / `Shift+Tab`**：在活动设置面板内所有可见可聚焦元素之间循环（`preventDefault()` + `stopPropagation()` + `stopImmediatePropagation()`）。
  - **导航方向键（`ArrowUp`/`ArrowDown`/`Home`/`End`）**：仅当焦点在 `.zu-settings-nav` 内可见 `.zu-navitem` 上时在可见导航项间循环，不干扰表单输入与 IME。
  - **宿主授权临时让位（`qdGrantBusy`）**：调用 `zuSettingsCoord.setSuspended(ownerId, true)` 同时隐藏遮罩与面板并暂停焦点陷阱，授权回执后恢复。
- 移动远控模式（`mobileMode === true`）：复用同一居中响应式布局，但不强制挂桌面模态遮罩（`aria-modal="false"`），保留原非模态外点关闭与 `supportsFeature` 能力门控。
- 关闭与焦点恢复：`closeSettings(restoreFocus, reason)` 幂等执行全部资源清理（账号管家退订、提示词测试取消、额度排序复位、轮播/宠物预览停止、采样重算、移除 `.open`、复位 `qdGrantBusy` 让位期的 `display:none`、把面板整树从文档摘除、通知协调器隐藏遮罩并解绑键盘/resize/ResizeObserver），仅当 `restoreFocus !== false` 且 `previousPanelFocus`（回退 `gear`）仍连接且可见（兼容 `position: fixed` 入口）时恢复焦点。

## 4. 生命周期、性能与清理登记

- **`hideBar()` 与真实销毁 / 宿主原生模态分离**：普通状态条临时隐藏（滚动/暂离/compact 切档/`dupSuppress`）不关闭设置中心；当宿主弹出原生模态框/alertdialog（`modalOpenCached()` 且非 `qdGrantBusy` 临时让位）或切入宿主原生设置页时，在 `track()` 顶部（早于 `!composer` 早退与 `cardMode` 空闲门）主动关闭设置中心，避免插件高 z-index 压住宿主原生对话框；实例真实 `dispose()` 与旧代 `stale()` 调用 `closeSettings(false)` 完成清理；全局 `disposeOverlay` 调用 `zuSettingsCoord.disposeAll()` 移除单例遮罩并解绑一切监听/observer/rAF。
- **零逐帧几何**：从 `12-instance-mount-and-boot.js` 的 `track()`（含 compact 早退分支与正常帧尾）彻底移除设置定位调用，并从 `cardMode` 空闲门放行条件中移除 `!panel.classList.contains("open")`（保留 `!subPopOpen() && !morePanel.classList.contains("open")`）。
- **事件驱动测量**：仅在打开与 `window.resize` 时执行标题栏探测与视口同步，`ResizeObserver`（rAF 合并）与内容 `scroll` 仅更新三档断点与溢出渐隐（不重跑 `detectTitlebarSafe`）；关闭后移除 `resize` 监听、`ResizeObserver` 与在途 `rAF`，100 次开关净增资源为 0。
- **自有遮罩九处登记对称**：`.zu-settings-backdrop` 同步登记到 `00-ui-a` `ZU_UI_ROOTS`、`00-boot` 启动自清、`06` 独立 `no-drag` 规则、`10` `isOwnOverlay`、`10` `OWN_LAYER_SEL`、`08` `tipOutsideDown`、`05-perf-observe` `ZU_PERF_OWN_UI_SEL`、`12` `dispose`/`disposeOverlay` 以及本规格；同时补齐 `09` 外点白名单与 `08` 中遗漏的 `.zu-pico-ov`。
- **关闭态脱离文档（挂载契约）**：面板子树只在打开期间是文档节点——`spawnInstance` 创建后不挂载；打开瞬间由 `openSettings`（`!panel.parentNode` 时 `document.body.appendChild(panel)`）挂回 `body` 末尾再置 `.open`；关闭（`closeSettings` 全部调用路径：齿轮 toggle、✕、Esc、owner-switch、宿主模态/原生设置页、dispose）在移除 `.open` 的同一处把面板整树摘离文档。约束：
  - 只改挂载关系，不改任何 sync / tick 函数的调用时机——关闭态下它们照常对脱离子树跑（`querySelector` / `classList` / 属性读写对脱离节点同样成立；`syncUpdate` 关闭态副作用如红点亮起后预取更新日志保持原样）；关闭态面板 `display:none` 与脱离文档对外部测量同为 0 尺寸，读数行为不变。
  - 「打开瞬间按内容自然高锁定高度」等几何读数都发生在挂回之后（`syncPanel` → `syncSettingsViewport` 链序不变）；遮罩由 `zuSettingsCoord.ensureBackdrop` 在已挂回的面板正前方插入，拓扑与 §2.1 一致。
  - 事件委托不变：全部监听在 `buildPanel` 期绑一次，挂回/摘除不重建节点、不重复绑定。
  - 全局 `.zusage-panel` 查询（05-perf-observe、05-resmon-tooltip、05-resmon-zz-boot、05-prompt-suggester）与 `00` 启动自清都只认 `.open` 态或在档节点，关闭态查不到面板不改变任何判定；面板挂回/摘除各是一次 `body` childList 变更，`hcObserver`（body 直属子节点）消费幂等，不形成自触发循环。
  - 回归锁：`tests/overlay-panel-detach.test.cjs`（创建/打开/关闭/dispose 的文档归属与单次触发、`zusage3.sec` 持久化）；真实浏览器侧由 `tests/overlay-pill-theme.test.cjs` 经公开路径取面板（夹具助手 `withSettings` / `readSettings` / `choose`：齿轮打开 → 操作/读取 → ✕ 关闭回关闭态基线），重注入、宿主 alertdialog 关面板、dispose 三条路径的「在档与否」按本契约断言（关闭态查不到面板，判关闭须凭打开时接住的节点引用）。
