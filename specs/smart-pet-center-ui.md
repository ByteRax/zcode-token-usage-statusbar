# specs/smart-pet-center-ui.md —— 像素伙伴「三 Tab 紧凑设置中心」与右键菜单组件（Pet 3.0 · 角色 B）

冻结接口：`zuPetCenter = { mount(sectionEl), sync(sectionEl), setTab("manage"|"preview"|"settings"), getTab(), stopPreview(), dispose() }`（05-pet-center-ui.js）与 `zuPetMenu = { open({anchorRect,title,subtitle,items,onSelect,opener,onClose?}): {close()}, close(restoreFocus), isOpen() }`（05-pet-menu-ui.js）。归属与边界见 `specs/pet-library.md`、`specs/pixel-mascot.md` 与目标接口 §0/§5/§12；本文只写 B 交付的 UI 契约，不覆盖上述冻结接口。

## 1. 分片与作用域

- 两个新分片均在 overlay 外层 IIFE（字典序：`05-pet-center-ui.js` → `05-pet-client.js` → `05-pet-library-ui.js` → `05-pet-menu-ui.js` → `05-pet-sprite.js`），顶层零副作用（只 var/function）；跨分片引用一律调用时解析 + `typeof` 守卫。
- 新类名前缀 `.zu-pet3-`；颜色/字号/字族/层级只写 Token 包装形态；文案一律 `L(zh,en)`；转义 `petLibEsc`/`zuEsc`；图标 `zuIcon`。右键菜单根 `.zu-pet3-menu` 是 **body 级根**：`ZU_UI_ROOTS`/no-drag/启动自清/`isOwnOverlay`/`OWN_LAYER_SEL`/tip 外点豁免/性能观测/§11 浮层表的登记由主 Agent 按 `roles/B-integration.md` 执行（JS 侧先带内联 `no-drag` 兜底，同 `.zu-pet-lib-dlg` 先例）。
- Tab 状态是渲染端内存态（`var zuPet3Tab`），**不写 localStorage 第二真值**（裁决 B1/B11）。

## 2. 三 Tab 结构与生命周期

- mascot 分区（06 静态骨架）内是：标题行（标题 + 互动指南，保留 `.zu-mascot-heading/.zu-mascot-guide`）→ `.zu-pet3-tabs`（role=tablist，三个 `.zu-pet3-tab`：宠物管理/动画预览/互动设置，`aria-selected` + `aria-controls`）→ 三个 `.zu-pet3-pane`（`data-pane="manage|preview|settings"`，非活动 `hidden`）。
- **默认管理**：`activateSettingsSec("mascot")`（09:54-104）与 `openSettings` 全新打开路径（09:3074-3133）都调 `zuPetCenter.setTab("manage")`（typeof 守卫，VM 切片沙箱无此分片时行为不变）。「关闭再开回管理」由 openSettings 的重置承载（closeSettings 在 06:3232，不在 B 可改区，见 B-report）。
- **语言重建**（09:3789 `buildPanel()`）：`syncPanel → zuPetCenter.sync(panel)`（09:2496 后新增，typeof 守卫）在重建后的全新 DOM 上重新接线并按内存 Tab 恢复 pane 显隐，但**不启动预览**；旧预览舞台随 innerHTML 重建脱离，`zuMascotTick` 的预览对账（05-pixel-mascot:2558-2560 detached→StopPreview）一拍内归还样式表，sync 亦主动调 `zuMascotStopPreview` 兜底。
- **setTab(t)**：写内存 Tab；从 preview 切走时执行「离开预览」清理（§5）；切到 preview 时经 `zuMascotMountPreview(stage)`（typeof 守卫）启动真实预览。**返回管理页不重启预览**。
- **stopPreview()**：`zuMascotStopPreview()` + 单宠过滤 MutationObserver 断开 + 未上场静态预览 adapter 释放 + 额度/睡眠/气泡 fixture 复位（`zuPetQuota.previewSet(null)`、`zuPetBhv.previewSet({sleepPhase:null})`，均 typeof 守卫）。
- **dispose()**：退订 `zuPetClient.subscribe`（boot 订阅，12:1568 旁 `zuPetCenterBoot()` 幂等启动；stale 代自清，同 `petLibOnPush` 纪律）、stopPreview、清 panel/section 引用。实例 dispose 链不在 B 可改区，依赖 closeSettings→StopPreview + sync 时换根自愈；跨代观察器残留为已知小限制（detach 后惰性、不持有活 DOM）。

## 3. 宠物管理 Tab（默认）

第一张卡 = 既有「我的宠物」卡（`.zu-pet-card`，06 骨架整体保留：标题/计数/添加/状态区/内置横幅/列表/空态/本机说明，全部锚点类名与 `zuPetLibSyncPanel` 回填契约不变）。卡片新增：

- **工具行**：搜索框 `.zu-pet3-search`（名称/ID 子串，不区分大小写）+ 筛选 `.zu-pet3-filter`（select：全部/上场/休息/V1/V2）。变更即过滤并把页码重置为 0。
- **分页**：过滤后 ≤6 只时隐藏分页；>6 只每页 6（按库返回顺序的稳定排序），`.zu-pet3-pager`（上一页/页码文本「x / y 页」/下一页，aria-label 完整）。库变化（签名变化触发重绘/移除）后**钳页**。
- **过滤实现**：不重写列表 DOM——`zuPetLibSyncPanel` 按签名渲染全部条目后，sync 对 `.zu-pet-item` 按 `data-key` 计算「本页可见集」，非本页/不匹配条目置 `hidden`；过滤空集显示 `.zu-pet3-filtered-empty` 行（区别于库空态 `.zu-pet-empty`）。**缩略图只挂当前页**：本分片把 `petLibDrawThumbs` 包一层 `__zuPet3Paged` 包装（仅过滤 pkgs 到当前页后转调原实现；分片缺席时零影响），分页翻页时补调 `petLibDrawThumbs(card, allPkgs)`（包装内按页过滤）为新一页补图；adapter 由原函数画完即 dispose，本分片不持有引用（隐藏/翻页不滞留 adapter）。
- **行尾**：保留开关 `.zu-pet-act[data-act=toggle]`（aria-pressed，`zuPetLibPanelClick` 原委托处理）；原常驻「移除」按钮收进「更多」`.zu-pet3-more` 菜单（`zuPetMenu.open`）：设为主伙伴 / 单宠预览 / 角色人设 / 睡姿配置 / 移除 / 详情。移除走既有 `petLibRemoveAsk`（zuConfirm 确认）；单宠预览 = 记住 solo 键并 `setTab("preview")`。设为主伙伴/人设/睡姿依赖 `zuPetBhv`（§6 守卫）；详情 / 人设 / 睡姿打开下条的轻量对话框。
- **轻量对话框**（详情 / 角色人设 / 睡姿配置：`.zu-pet3-dlg` body 级单例，卡片 `.zu-pet3-dlgcard`；详情列出 ID / 来源 / 名称 / 作者 / 格式 / 许可证 / 大小，复用 `.zu-pet-lib-kv` 行样式、textContent 转义；v626 每日巡检 WDA-100 / WDA-101）：
  1. **Esc 可关**：对话框在场期间挂 document 捕获阶段的 Escape 监听——IME 组字态（`isComposing` / `keyCode 229`）不抢键；`.zu-compact-dlg` 确认框在上层时让位（Esc 归确认框）；关闭、`dispose`、热更旧代（`stale()`）三处摘除，同一时刻至多一个监听。对话框根登记在 `ZU_SET_CHILD_MODAL_SEL`，设置面板自己的 Escape 处理会因此整体让位——这里不接，键盘用户就关不掉它。已知边界：宿主原生弹窗（`[role="dialog"]`）恰好叠在本对话框之上时不让位——第一次 Esc 先关本对话框，再一次才归宿主；本对话框是带遮罩的模态，这种叠放很少见，而让位判定依赖 01 分片私有的宿主弹窗可见性逻辑，不在本分片复制一份。
  2. **初始焦点**：根挂到文档**之后**才落进卡片（详情 = ✕、人设 = textarea、睡姿 = 第一个选项）；挂载前调 `focus()` 不生效。
  3. **焦点回流**：关闭（✕ / 遮罩 / Esc / 保存 / 清除 / 选项）后把焦点还给 opener（行尾「更多」按钮），opener 已不在文档里就不还；单例重开（先关旧的再开新的）不回流。
  4. **人设草稿守卫**：textarea 现值与打开时不同（dirty）期间，Esc 与点遮罩不直接关，先经 `zuConfirm`（「放弃未保存的人设？」）确认，确认才关；「保存」「清除」是显式写操作，照旧直接关；确认通道缺席时退化为直接关，不困住用户。详情与睡姿没有草稿，Esc / 遮罩直接关。
- **状态可见性**：真实启用状态走既有 `data-enabled` 与 aria-pressed；主伙伴星标由 `.zu-pet3-star`（primaryPetKey 命中行）承载，带 accessible label（aria-label「当前主伙伴」）；睡觉中状态读 `zuPetBhv.sleepState`（守卫缺失则不显示）。不用纯颜色表达状态（文本/星标/aria）。
- **窄卡头部（v613，G01-A08 修复）**：`.zu-pet3-petcard` 是 `zu-pet3card` 内容宽容器；容器 ≤520px 时头部改两行网格（标题与「添加宠物」同行、计数独占第二行），内置横幅 `order` 移到列表之后、过滤空态/分页/空态/本机说明之前——否则英文 + 125% 字号 + 窄内容区 + 横幅在场时头部换行三次（实测 +63px）加横幅三行（约 102px），首个素材行被顶出首屏（隔离实例实测 342px 内容宽：修前 firstRow bottom 640 > 正文底 572，无横幅对照即通过）。宽卡布局、全部锚点类名与 DOM 结构不变，纯 CSS 无 JS 分支；容器查询只动布局属性，不新增颜色/字号。
- **经典伙伴卡**（第二张卡，素材库之后）：标题「经典伙伴」+ 合计 `.zu-pet3-actor-total`（原生 g..w 各 1、mini 组按 3 计 + 已启用第三方，上限 16）；紧凑行式整卡按钮保留 `.zu-mascot-card[data-roster]`/`.zu-mascot-dot`/`.zu-mascot-pill` 锚点与 `aria-pressed`（09 委托与 syncPanel 回填不改），新修饰类 `.zu-pet3-classic` 把卡压成 36px 高的行式布局（色点 + 名称可截断 + 末端 `.zu-mascot-pill` 文本状态）。列数用容器查询：≥900px 6 列、540–899 3 列、320–539 2 列、<320 1 列（范围查询写法，`minmax(0,1fr)`，无 5+1；长英文名 ellipsis + `title` 完整名）。预设五键 `.zu-mascot-preset-btn[data-mpreset]` 原样保留（一行可换行），选中推导仍在 09:2815/syncPanel:2487；「全员休息」仍走 `zuPetLibRestAll`；不自动选新宠、不自动移除已启用宠。卡片名一律 `L(zh,en)`（v626 每日巡检 WDA-102：「Claude 蟹」此前写死，英文界面显示中文；预览对象下拉的同一处一并修正，英文名与 `ZU_MASCOT_NAMES_EN` 一致）。昼夜摆件开关移至「互动设置」Tab（锚点类名 `.zu-mascot-habitat-enable` 不变，09:3683 委托不变）。

## 4. 动画预览 Tab

- **选择器** `.zu-pet3-solo-sel`：默认「当前阵容」；可单选原生六宠（`native:g|c|k|d|w|m`，mini 组按 m*）与全部已收藏素材（含未启用，value=petKey）。solo 应用规则：目标在预览舞台阵容内（`.zu-mascot-actor[data-species]`）→ 隐藏其余 actor（真实预览 actor、同一套动画/物理；childList MutationObserver 在阵容重建后重新应用，离开预览即断开）；不在阵容（未启用素材/未上场原生）→ 在舞台内渲染**静态首帧**画布（sprite 走 `zuPetCreateSpriteAdapter` 画映射行首帧，原生走 `zuMascotDraw`），并显示「静态帧预览 · 未上场素材」标注——不把静帧假称完整动画。
- **对号口径（v590 真机缺陷）**：下拉的值是身份键（`native:g|c|k|d|w|m` 或库包键），舞台 actor 的 `data-species` 原生是**种类名**（`glm/clawd/cat/dragon/whale/cowboy/shades/wizard`）、第三方是库包键——两套名字。匹配一律经 `05-pixel-mascot.js` 的唯一映射表 `ZU_MASCOT_PETKEY_NATIVE`（种类名→键，本分片不另抄）：`native:<键>` 命中键相同的种类，`native:m` 命中 `m0|m1|m2` 全组；第三方按库包键相等。静态帧把键换回代表种类名再交给 `zuMascotDraw`（`m` 组取表里排最前的一只 `cowboy`）。用例里的 `data-species` 取自真代码（`zuMascotNativeList` / `zuMascotActorPetKey`），不手抄。
-**静态帧画框先挂上舞台，再取素材**（v590 真机缺陷）：`zuPetClient.loadAsset` 命中素材缓存时**同步**回执（用户先看过「宠物管理」页缩略图后的常态），回执里画布还没连上舞台（`isConnected` 为假）就按「画布已不在」放弃——旧实现先取素材、后 `appendChild` 画框，第三方素材的静态帧因此永远空白。该判断保留给「异步回执到达前用户已切走」的情形：迟到的回执不建 adapter、不画。
- **观察器回调必须幂等**（v590 真机缺陷）：回调只走 `petCenterSoloSync`，它只在「目标未上场且没有静态框」（补建）或「目标已上场而静态框还在」（撤掉）这两种状态与结构不一致时才改舞台子节点；回调里不得「先清框再重建」——那会改子节点、再次触发自己，页面陷入死循环（隔离实例：渲染进程 CPU 100%+）。
- **舞台**：`.zu-mascot-preview-stage` 保留（五处 09 调用点查询锚点），预览 Tab 内宽度跟随容器、基础高 128–160px；姿态按钮 31 枚 `.zu-mascot-pose-btn[data-pose]` **全部保留原值**，按分类分组（`data-zu-pet3-cat`）：日常（idle/idle-look/idle-wave/idle-laptop/walk）、工作（thinking/typing/building/compacting）、互动（music/conducting/happy/peek/notification/poke-left/poke-right/tickle/angry/chaseDot/drag/squash）、睡眠（sleeping/waking）、专属（glmCode/chroma/dragonFlame/slashPlan/slashLearnBulb/slashTeam）、余额（fixture，无原生姿态）。点击仍由 09:2855-2863 委托处理（aria-pressed 互斥 + `zuMascotMountPreview(stage,pose)`）。
- **余额六档 fixture**：滑块 `.zu-pet3-quota-slider`（0–100）→ `typeof zuPetQuota !== "undefined" && zuPetQuota.previewSet(usedPct)`，清除按钮 `previewSet(null)`。
- **睡眠模拟**：入睡/睡中/醒来三钮 → `zuPetBhv.previewSet({sleepPhase:"enter"|"loop"|"exit"})`（守卫），与原生 sleeping/waking 姿态按钮并存。
- **气泡样例**：下拉选气泡种类 + 固定样例文本，按钮触发 `zuPetBhv.previewSet({bubbleKind,bubbleText})`；样例区标注「模拟」，不发真实通知/天气/余额刷新/模型请求、不保存位置。
- 预览只在活动 Tab：离开 Tab/关闭设置/隐藏/语言重建立即停止并释放（§2）；依赖门面缺失时显示中性提示「该能力需更新主进程后可用」，不报错。

## 5. 互动设置 Tab

沿用 `.zu-settings-card`/settingRow/宿主 Token/主题/焦点/no-drag；宽区（容器查询 ≥680px）双列、窄区单列的 setting rows。三分区：

- **显示与位置**：停放位置（`.zu-pet-seg-btn`）、尺寸（`.zu-pet-range[data-ctl=scale]`+`.zu-pet-val`）、昼夜摆件（`.zu-mascot-habitat-enable`）、重置位置（`.zu-pet-reset`）。
- **交互与提醒**：工作状态与气泡（`work.enabled/work.bubble`）、悬停打招呼（`.zu-pet-chk[data-ctl=hover]`）、靠近时环视 + 半径（`.zu-pet-chk[data-ctl=look]`+`.zu-pet-range[data-ctl=radius]`+`.zu-pet-looknote`）、点击反馈（`physics.enabled` 等行为配置）、物理效果（预设/甩抛/重力开关摘要，详项在高级配置）、余额跨档提醒（`balance.enabled/lowThreshold`）、系统通知（`notification.enabled` + 类别 + `zuPetNotify.status()/test(cat,done)` 测试按钮）、本地碎碎念（`whisper.mode/customMin/dailyMax`）。
- **高级配置**（低频子项用可折叠 `<details>`）：物理预设 稳重/Q弹/欢乐（`physics.preset`）与精调（slingshot/collide/freeThrow/freeGravity，freeThrow/freeGravity 默认 off）、聊天与人设（`chat.mode/historyRounds/outputLimit`、自动 AI 开关与日上限；摘要行 `.zu-pet3-chat-status` 按已存的 chat 段显示模型来源，见下方「聊天模型」一个下拉选第 8 点；不显示 Key）、天气隐私（`weather.mode/city`、`lookupConsent/ipConsent`；`zuPetEnv.status()/query/cancel`；查询按钮与状态行，默认不启动查询）、睡眠梦话（`sleep.dreamEnabled/dreamMin/dreamMax/poseSet`）、气泡频率。
- **行为配置契约**：全部经 `zuPetBhv.cfg()/setCfg(patch,done)/onCfg(fn)`（flat 点路径，接口 §4）；`cfg()` 为 null（未加载）或门面缺失 → 控件 disabled 并显示「该能力需更新主进程后可用」/「等待行为配置加载…」中性提示，**保留控件值**。旧展示类配置（placement/scalePercent/hoverEnabled/lookEnabled/radius/freePositions）继续走 `petLibSetConfig`/`zuPetClient.setConfig`（沿用既有键与 CAS）；这些控件从 `.zu-pet-card` 移入本 Tab 后，`zuPetLibSyncPanel`（查询域限定 card）不再回填它们——由本分片 sync 以同款逻辑回填（值钳制、V1 禁用环视、`.zu-pet-ctl-row` 内 `.zu-pet-val` 实时读数），事件处理直接复用 `petLibCtlInput/petLibCtlChange`。`.zu-pet-seg-btn/.zu-pet-reset` 点击委托在 `zuPetLibPanelClick`（面板级），搬家不受影响。
-**「发送测试通知」（v591，用户反馈「点击后看不到，被设置弹框遮挡」）**：测试通知本身仍是主进程直发的**系统通知**（`pet-lib-notify-test`，绕过总开关与焦点门，见 specs/smart-pet-quota-notify.md §3），不改。设置页这一侧补三件事：
  1. **结果反馈**：按钮旁 `.zu-pet3-notify-result`（`role=status`）点击即显示「正在发送…」，回执后换成结果——`ok:true,shown:true`＝「已发送 · 请看屏幕右上角的系统通知」；`ok:true,shown:false`＝「系统没有显示这条通知」并提示到 「系统设置 › 通知」检查 ZCode 的通知样式、确认没有开专注模式；`unsupported`＝当前环境不支持；`unavailable`＝中性「需更新主进程」；其它错误（含看门狗超时）＝「没有收到回执，请重试」。只按回执形状说话，不把 `ok:true` 冒充「已显示」。
  2. **伙伴演出**：主舞台（`zuPetQuotaStageOf()` 解析到的 rec）的伙伴演出与该类别真实事件**同一种**气泡与语义动作——`goal`→`success`「搞定！」+`success`；`waiting`→`waiting`+`waiting`；`error`→`error`「这轮出错了」+`error`；`exhausted`→`lowQuota`+`balance-empty`（与额度「分文不剩」档同一语义动作）。气泡一律带显式 TTL（`waiting` 种类缺省不过期）与独立合并键 `notify-test:<类别>`，不与真实事件的气泡合并、不改任何行为配置。
  3. **临时让位**：只有演出确实排上（`zuPetBhv.say` 返回句柄）才把设置面板与遮罩临时隐藏 **4000ms**——只加 `.zu-pet3-peek`（`visibility:hidden`），面板保持打开态，分区 / Tab / 滚动位置都不动；到点移除并把焦点还给测试按钮。关闭设置（`closeSettings` 调 `zuPetCenter.endPeek()`）、重新打开（`sync`）、离开预览 / 销毁都会立即结束让位；让位期间重复点击只重置计时。没有主舞台或门面缺席时不让位（否则用户只会看到 4 秒空白），仍然给结果反馈。主舞台解析钩子 `zuPetQuotaStageOf` 由 `05-pet-quota-runtime.js` 声明（v591 实机缺陷：此前无人声明，`zuMascotBoot` 的 `typeof` 守卫永远不成立，钩子在真机上从未登记——余额变化提醒的伙伴气泡同样受累；`tests/overlay-mascot-behavior-wiring.test.cjs` 有不靠夹具预置的登记用例）。
- **数值滑块跟 schema、带实时读数（v592，用户反馈「滑块无法拖动 / 100 太少」）**：行为配置的每个 `<input type=range>` 在回填时按渲染端 schema （`05-pet-config-core.js` 的 `ZU_PET_CFG_UI`）设 `min` / `max`，不手抄——`<input type=range>` 缺省 0–100，「输出预算 64–1024」「梦话最长间隔 10–180」这类滑块此前够不到合法值；顺序是先界后值（`value` 超出 `max` 会被浏览器钳到旧上界）。行内带 `.zu-pet3-val` 实时读数（`input` 即更新，回填时同步）。**「AI 碎碎念日上限」是依赖禁用规则的例外**：不再挂在 `whisper.autoAI` 下，随时可调——上限先设好，开启 AI 自动碎碎念后生效；上限范围 0–500（主进程 `08-behavior-config` 类型与 `13-chat-service` 回退判定同步，`specs/smart-pet-config.md`）。
- **「聊天模型」一个下拉选（v593，用户反馈「模型改为下拉框选择可选择的，可参考提示词增强中的配置来源」；用户选定「一个下拉选模型」）**：高级配置 › 聊天与人设里，原「聊天模型（跟随 / 固定）」下拉与「固定模型的供应商」「固定模型的模型名」两个手填框**合并为一个** `select.zu-pet3-modelsel`（不带 `data-bcfg`，不进通用 sel / text 的回填与写回；此前的手填两格必须逐字符对上主进程白名单且互相配套，否则聊天恒报 `model_unavailable`）：
  1. **选项**：第一项「跟随当前模型」（值 `follow`）；其后按供应商分组（`<optgroup label=供应商名>`，名为空则用供应商 id），组内按主进程返回顺序列出该供应商的全部可用模型。同一供应商内只差大小写的重复写法（套餐模型的规范大小写与小写）只保留先出现的规范写法。
  2. **写回**：选「跟随当前模型」→ 补丁 `{"chat.mode":"follow"}`（已存的 `chat.providerId/modelId` 原样保留，切回固定时不用重选）；选某个模型 → **一次**补丁 `{"chat.mode":"fixed","chat.providerId":…,"chat.modelId":…}`（一次 CAS 写，三键恒配套）。与其它行为配置走同一条 `zuPetBhv.setCfg` 链；校验失败按权威文档回填。
  3. **回填**：由 `chat.mode/providerId/modelId` 三键反推选中项。`mode=fixed` 而已存的一对不在当前列表里（供应商丢了 Key、列表尚未到达、旧版手填的值）→ 追加一组「已保存（不在可用列表）」把这一对原样显示出来，提示行说明聊天会报「模型不可用」；**不悄悄改写用户已存的配置**。
  4. **列表来源**：`zuPetClient.request("pet-lib-chat-models", …)`（specs/smart-pet-env-chat.md §3.2，同步零联网），模块级缓存 5 分钟。设置中心回填时发现缓存缺失或过期才发，同一时刻至多一条在途；回执到达后重建选项并回填。回执 `ok:false` 或超时 → 保留上次成功列表（若有）并提示读取失败；`model_unavailable` / `unsupported`（运行中的主进程没有这个能力）→ 提示「需更新主进程后可用」，此时下拉只剩「跟随当前模型」与已保存项，不发明任何选项。
  5. **提示行**（行内 `em.zu-pet3-modelsel-note`，随状态换）：默认「跟随当前会话的模型，或从可用模型里固定一个。」；读取中「正在读取可用模型…」；列表为空「没有可选的模型：需要带 API Key 的自定义供应商，或凭据可用的套餐；仍可跟随当前模型。」；已存固定模型不在列表「已保存的固定模型不在可用列表里，聊天会报模型不可用；请重新选择或改为跟随。」。
  6. 选项只在「列表内容 + 已存三键 + 语言」变化时重建（签名比对），避免每次回填都重建 `<select>`、把用户正打开的原生菜单关掉。供应商名与模型 id 是上游数据，一律经 `textContent` / `new Option()` 写入，不拼 HTML。
  7. 聊天浮窗底部的「跟随 / 固定 / 本地」快捷切换（`zuPetChat`）不变，仍只写 `chat.mode`。
  8. **摘要行**（`.zu-pet3-chat-status`，「聊天与人设」折叠标题下的第一行）按**已存的** chat 段说话：`mode=fixed` → 「聊天模型：<模型名>」（模型名为空的旧数据写「—」，不冒充跟随）；`mode=follow` → 「聊天模型：跟随当前会话」。聊天门面缺席 → 「该能力需更新主进程后可用」；行为配置未加载 → 「等待行为配置加载…」。此前这里读 `zuPetChat.status().model`，而该字段从不存在，摘要恒显「跟随当前会话」（v593 一并修正）。
- **关闭依赖时 disable 子控件但保留值**（如工作开关关 → 气泡/任务详情禁用；通知总开关关 → 类别禁用；环视关 → 半径禁用）。说明一行；详细帮助经可访问按钮/`title` 完整可读，不只 hover。

## 6. 能力守卫（门面缺席时的统一行为）

`zuPetBhv`/`zuPetQuota`/`zuPetNotify`/`zuPetEnv`/`zuPetChat` 全部 `typeof x !== "undefined" && x` 守卫；缺失时：设置行为行禁用+中性提示、预览 fixture 按钮禁用+提示、菜单项 disabled+reason（`aria-disabled` + `title`），**不抛错、不伪造状态**。行为配置未加载（`cfg()` null）视同等待态，`onCfg` 回调到达后重启用。

## 7. 右键菜单组件 `zuPetMenu`（05-pet-menu-ui.js）

- 文档级单例（同时最多一个，`open` 先关旧的）；根 `.zu-pet3-menu` 挂 body，`role="menu"`，标题 `.zu-pet3-menu-title` + 副标题 `.zu-pet3-menu-sub`（宠物名/状态/主伙伴），根的 `aria-label` = 标题 + 分隔符 + 副标题、分隔符随界面语言（中文 `，`、英文 `, `；v626 每日巡检 WDA-103，此前写死全角逗号），条目区受限高度（max-height：视口 − 锚点安全边距，单一滚动区）。
- items：`{ id, label, disabled?, reason?, danger?, sep?, children?: [{id,label,disabled?,reason?}] }`；disabled 条目 `role="menuitem"` + `aria-disabled="true"` + `title=reason`，选中忽略；`children` 为二级子菜单（播放动画分类），父项 `aria-haspopup="true"` + `aria-expanded`，子菜单 flyout 优先右侧、无空间左翻、仍钳窗口。「播放动画 ▸」子条目的 `label` 是动作显示名 `zuPetAnim.name(animId, langEn)`——按界面语言取中 / 英文名，不再显示内部 id；`id` 仍是 `anim:<动作 id>`（v601，specs/smart-pet-animations.md §9）。
- **定位**：按 `anchorRect`（指针事件传 `{left,top}` 即可）先右下，底部溢出上翻、右侧溢出左翻，四周 8px 安全钳制；窗口 resize 关闭。
- **键盘**：打开即聚焦根；↑/↓ 在可启用条目间循环，Home/End 首尾，→ 打开子菜单、← 关回，Enter/Space 选择，Esc 逐级关闭并归还焦点到 `opener`（`close(restoreFocus)`，restoreFocus=false 不归还），Tab 关闭；`contextmenu` key/Shift+F10 的**打开侧**接线属角色 C（本组件只要求以 anchorRect+opener 形式可被键盘打开）。
- **关闭路径**：选择、Esc、Tab、外部 pointerdown、window resize、`close()`；打开期间不丢失（不因面板重绘误关）；监听全部在 open 时挂、close 时摘；唯一的定时器是滚动条空闲计时（见下条，只在滚动过之后存在，close 时清）。
- **滚动条只在滚动时显示**（v590，用户反馈「滚动的时候出现，不滚动的时候隐藏」）：条目区 `.zu-pet3-menu-list` 与子菜单 `.zu-pet3-sub` 都是 `scrollbar-width:thin` 的单一滚动区，空闲时 `scrollbar-color: transparent transparent`（滑块与轨道全透明；轨道槽位与滚动/拖动行为不变）；滚动区收到 `scroll` 即给自己加 `.zu-pet3-scrolling`（滑块显示为 `--zu-ui-c-border`），最后一次 `scroll` 后 800ms 撤销；指针按在菜单内（拖滑块、按轨道）期间不因没有 `scroll` 而隐藏，`pointerup`/`pointercancel`（window 捕获）或窗口 `blur` 即视为松手并立即撤销；`close()` 清计时器与指针标记（根整棵摘除，滚动区随之释放）；旧代（`stale()`）的计时回调自行关闭菜单，不再操作 DOM。只写标准属性 `scrollbar-color`，**不写 `::-webkit-scrollbar`**（宿主 4.1.2 = Chromium 152 支持标准属性；一旦写了 webkit 伪元素，macOS 默认的悬浮滚动条会变成常驻占位条）。系统设为「始终显示滚动条」的机器（2026-12-04 实测：槽位 11px、常驻）上空闲不再有常驻条。
- **`onClose` 钩子**（集成期补，C2 接线用）：每条关闭路径在菜单摘除、焦点归还之后同步调用一次该实例的 `onClose`（无菜单时 `close()` 不调用；重复 `close()` 不重复；`open()` 内部替换旧单例时先调旧实例的钩子）。调用方据此即时归还「菜单打开期间让出的状态」，不必轮询 `isOpen()`；非函数忽略，钩子抛错不影响关闭。调用方要让位新菜单时应先 `isOpen()` 为真则 `close(false)`、再登记新让位、最后 `open()`——否则旧实例的还原会晚于新让位（同舞台两只伙伴时正好冲掉新让位）。
- **不接线宠物 actor**：右键事件接到菜单是角色 C 第二轮的工作（本分片不触碰 `05-pixel-mascot.js`）；C 的调用方式见 `roles/B-integration.md`。

## 8. CSS 与验收

- 新样式并入 06 mascot CSS 块之后；菜单/对话框样式不挂 `.zu-settings` 作用域（body 级根）。容器查询只用于固定 `minmax(0,1fr)` 网格或纯布局降级（经典卡列数、管理列表 1/2 列 ≥680px、互动设置双列、宠物卡头部两行 `zu-pet3card` ≤520px），边界用范围查询互补写法（OUI:121 规则）。减动效组置于块尾。
- `check_ui_consistency.py --check` 全过（无新增裸颜色/字号/字族/层级）；`ui_lab_build.py` 重新生成 `docs/ui/ui-lab.html`。
- 行为验收（G01 UI 行）：管理 Tab 标题/添加按钮/空库提示首屏可见；分页/搜索/筛选作用于真实计数；无 5+1；全部旧预设与 data-pose 入口可达；预览只在活动 Tab；菜单定位/键盘/Esc/焦点还原；对话框 Esc 可关、初始焦点落在卡片内、关闭后焦点回到「更多」、人设草稿未保存时先确认；依赖关闭子控件禁用且值保留；能力缺失中性提示；窄卡（内容宽 ≤520px）头部两行、内置横幅不把首个素材行挤出首屏。
- **DOM 集合不是数组（v590 真机缺陷）**：`el.children` 是 `HTMLCollection`，没有 `slice/map/forEach`。`petCenterClearChildren` 曾写 `el.children.slice()`，真实浏览器里抛 `TypeError` 并被 `zuPetCenter.sync` 调用处的守卫吞掉：「预览对象」下拉恒空（0 个选项）、`sync` 自 `petCenterSyncPreview` 中断（其后的预览 fixture 禁用态与互动设置回填都不执行）、`petCenterWire` 里天气隐私面板挂不上；迷你 DOM 夹具把 `children` 做成数组，单测全绿。约定：对 DOM 集合一律先 `Array.prototype.slice.call(coll)` 再用；宠物各分片静态纪律禁止对 `.children` 直接用数组方法（`tests/overlay-pet-center-ui.test.cjs`）；涉及集合操作的用例用 HTMLCollection 形状的 `children`（`withHtmlCollectionChildren`）。`sync` 各步之间不互相吞错：任何一步抛错都会让后面的回填整段失效，真机验收要覆盖「下拉有选项 / 互动设置有值」这类结果，而不只看面板能打开。
