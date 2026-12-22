# ZCode 性能优化实施方案与评审结论

基线为当时本地工作区头的 18879c9d（feat/snowfx5-hybrid 上的 main 合入提交，非 origin/main 提交）。本文供接手者分批实施。附件的九项属于候选成本，优先级按触发范围、失败后果及可复现程度重排。源码位置均相对仓库根，行号以本次工作区为准。文中的计数目标是验收条件，尚无新版本实测结果。

## 交付顺序与边界

|批次|可独立交付的工作|进入下一步的条件|
|---|---|---|
|0|冻结对照版本，采集实际调用次数，复测 SnowTale|分清已部署版本、HEAD、工作区未提交版本，记录各自文件摘要|
|1|DOM-02 精确查询和 WB 挂载、DOM-07 重显、DOM-09 拖拽与滚动|行为差分一致，重复写入或监听计数下降|
|2|DOM-02 横幅过滤、DOM-03 宠物、DOM-04 按证据决定是否合并|多窗格、移除、热换和异常退出全部通过|
|3|DOM-01 折叠、DOM-05 自然宽、DOM-06 排版，逐项单独验收|布局快照和交互一致，实际布局耗时下降|
|4|DOM-07 样式、DOM-09 历史、DOM-08 已挂载长列表|只合入压测中能复现收益的路径|
|独立任务|Git 目录发现与并发分别交付，Python 费用内存优化按需做|独立测量和回滚，不与桌面 DOM 变更混验|

若目标是持续满核，先完成批次 0 的雪景归因。若目标是大目录切换卡顿，优先独立处理 Git。避免把九项全部标成 P0，或将观察器数量、源码调用点数量直接换算成 CPU 收益。

### 批次 0 · 复现和记录

1. 运行 git status -sb、git rev-parse HEAD 和 git worktree list。每个实施批次使用独立 worktree，记录依赖的已确认提交。当前主目录的 05-theme-center、06-instance-dom-and-styles、SnowTale 四个分片、相关测试、生成物和 UI 实验页存在并行改动。HEAD 单独检出不含这些改动。雪景以对应已确认版本为基线，再生成插件。运行目录含领先改动时停止该文件部署。
2. 在隔离实例记录宿主版本、平台、可见性、窗口尺寸、缩放、DPR、主题、宠物数、窗格数、会话节点数与数据量。对照和候选各预热 10 秒、交替跑 3 组，每组 30 秒。空闲、长回答流式、滚动、缩放、反复悬停分别记录。前台测性能，隐藏和恢复单测正确性。运行中的用户窗口仅只读取证。
3. 临时计数只覆盖目标函数，记录调用次数、实际扫描节点数、写入次数、长任务数、总耗时和单次 p95。用 Chromium Performance 核对 Layout、UpdateLayoutTree、脚本和帧时间。计数与耗时分轮采集，避免插桩污染。每行记录版本、场景、样本量、前后值、行为差异、证据路径。样本太少列原值。候选改善须超过基线轮间波动，关键场景退化或结果重叠时复测并暂缓合入。不要把读属性次数当作强制回流次数。
4. 视觉与语义采用同输入差分，覆盖深浅色、default／pill／compact、14／17／20px、单栏和分栏、焦点、键盘、隐藏恢复及连续两次热换。动画按相同种子与时间点对照。独立页面优先内置浏览器，宿主注入与热换用隔离真机 CDP，检查控制台和涉及的请求。禁止新增常驻全局 scroll／resize，交互不可只等 rAF，旧代回调校验失活状态并清理资源。依据 specs/perf-lag-reduction.md、docs/rules/overlay-ui.md。

## 九项 DOM 评审与实施卡

下文 00、01、02、05、06、09、11、12 指 src/overlay/ 下对应编号分片。测试名相对 tests/，同一批中每项都能单独撤回。

### DOM-01 · 缩小折叠探测范围，先保留兜底

12-instance-mount-and-boot.js:846、859、1702–1740、2297–2306、2386。syncBarOverflow 在 csMode 退出，只有 default 且 shrink === 2 才进入该探针。内嵌常规对账已有 250ms 限频，另有渲染后路径。附件所说的所有模式逐帧读取不成立。

- 先按模式分别计数。优先消除重复优先级序列化。在 00:1409 初始化、06:4176 外部回填、09:4053 重置及 09:4654 原地改键处刷新同一签名或版本。检查所有写入口，引用相等无法识别原地改键。
- 在已有 trackRo 和 trackDirty 机制上补齐内容变化、字号／字族、字体加载完成、主题、档位和宿主重挂信号。RO 仅置脏，沿用原 clientWidth 取整口径。区分需完整重排与仅需检测溢出，避免每个流式字符都触发全折叠。不要提前退出整个 track。未覆盖外部 CSS 或无 RO 时保留原探针。先保留既有对账拍复核，只有证明失效源完备才跳过更多读取。
- 验收用 overlay-track-geometry.test.cjs。稳态非复核帧目标为折叠分支零新增样式读取。相同宽度换字族、等长宽窄字、优先级原地改写、窄变宽、隐藏恢复均与基线同拍或按原限频补账。保留 ov > 1、余量阈值 1 − FOLD_HYS、trackGuardDue、更多菜单定位和并入行焦点。

### DOM-02 · 三条链分开处理

- 05-quota-auto-resume.js:74、178、218、225。zuQarItem 先走已有 SID 白名单，再精确查 task-item-<sid>。zuQarMainSid 精确查 ZU_QR_MAIN_PANE_TESTID，即 v4-session-pane-workspace-main，再读取同节点 data-session-id。保留首匹配及缺失返回值。测试同时放入不同 SID 的侧栏项和主窗格。正常路径全页 [data-testid] 枚举为零。
- 05-chat-error-retry.js:415、508 与 05-quota-auto-resume.js:825、985。第一版保留 body 子树观察范围和原防抖，仅过滤可以证明无关的记录。处理目标位于横幅内的文本替换、新增和删除的整棵包装树、横幅自身、祖先移除、窗格替换、1302 属性进入和退出。额度同时覆盖 v4-session-quota-banner 和 conversation-credits-buy。未知记录沿原路径对账。批中任一相关即调度一次，避免每条记录重新遍历大型子树。检查扫描里依赖非横幅变化的待续跑状态，存在待处理项时保留必要对账。观察回调唤醒数与实际全页扫描数分开计。仅在确认覆盖全部窗格和宿主重挂信号后考虑换根。
- wb-overlay.cjs:1265–1291。实际锚点为首个 .cr-input-container。排除条内更新，当前条已脱离、锚点被移除或有新候选插入时沿用原帧合并。旧卡仍连接但前方新增卡时必须重选，fallback 能回迁。保留数据拍兜底和卸载清理。
- 验收用 overlay-chat-error-retry.test.cjs、overlay-quota-auto-resume.test.cjs、wb-overlay-injector.test.cjs。追加无关流式更新、包装节点整体替换、横幅文字后填、关闭零观察、恢复及双卡顺序变化。用桩记录倒计时与调用次数，禁止真实发送或切换用户会话。

### DOM-03 · 宠物按拍复用，保留逐拍可见性

05-pixel-mascot.js:1189、1269、3022、4753、4854–4868。AdjustStage 与 CheckPolite 都会查问询卡，可见舞台渲染也会执行避让。body 直属观察看不到嵌套问询卡。full=false 使用 liftHr，缺缓存仍可能完整测量。仅靠 RO 无法发现只移动或祖先透明度变化。

- 首先在同一同步总拍惰性共享问询卡候选列表，拍末释放，直调实时查。保留两处不同过滤条件和多栏水平重叠规则。只在实际 data-polite 值变化时写入，同步考虑其他写入方。物理步、菜单 hide／peek、贴顶阈值、宿主失效隐藏及恢复按原节奏处理。暂缓整秒才核验升层。若祖先读取仍高，先在无中间布局写入的同一测量阶段复用样式，跨拍不复用。
- 用 overlay-pixel-mascot.test.cjs 覆盖 1／8 只、多舞台、无卡和嵌套卡、透明祖先、同尺寸平移、菜单关闭当拍恢复。目标为稳定同步拍候选查询至多一次，属性同值零写，绝不以延迟隐藏换取计数。

### DOM-04 · 暂缓统一门户观察器

05-market-nav:205、05-project-icons-ui:592、05-project-open-folder:245、05-session-assets-menu:543、05-sidebar-archive-button:390、11:4663、12:2420 是七个注册点。11 是确认框等待期间的临时观察，12 按实例维护崩塌守卫、药丸重挂和徽标。全局过滤插件节点会漏掉 .zu-compact-dlg 移除，可能让取消 Promise 悬挂。

- 先测每次门户增删触发的真实查询和调度。若重复查询显著，只合并前五个常驻入口的公共候选判定，按消费者分发原始增删记录，保持批次顺序，异常隔离。其余两处保留原责任边界。订阅以独立句柄退订，首订建立、末退断开，换代撤销待执行帧。若下游工作量未降，保留独立观察器。
- overlay-lifecycle.test.cjs 加多实例、订阅中退订、单消费者异常、关闭功能、确认和取消只结算一次、body 深层消息不触发门户路径。验收看实际扫描数和零残留。

### DOM-05 · 自然宽只在同一只读阶段复用

11-instance-toolbar-chips.js:1624–1645。childElementCount、textContent.length、根 class 和 isConnected 组合仍会漏掉等长替换、孙节点换类、跨父移动和容器查询。读取 textContent 本身也遍历子树。

- 首先把自身缺口已达到 px 上限的短路移到 querySelectorAll 之前，保持原返回值，尤其是 w 已大于上限且 deficit 为零的分支。计数同轮同节点重复测量，存在重复才在该段只读预算内按节点、w 和样式输入复用，任何布局写入后丢弃。保留全部后代、absolute／fixed 排除和 maxWidth 规则。取消跨五轮强制命中指标。
- overlay-quota-multi-source-r2-browser.test.cjs 和 overlay-quota-multi-source-r2-probe.test.cjs 增加第 25 个以后裁剪盒、sr-only、孙节点换类、同长替换、缩放和连续收缩回展。对照自然宽、可见项、+N 与最终稳定帧，触顶路径零后代查询。

### DOM-06 · 读写分阶段，保留原字号序列

02-store-bridge-and-speed-v2.js:820、01-git-and-doc-tooltips.js:624、1962、2055。先批量读取可见节点，再批量清字号、获取初始字号、设 nowrap。按轮统一读溢出，统一为仍溢出的项写下一档，从 floor(initial) − 1 依次降到 10。保持 +1px 容差、零宽跳过、自然字号能放下时不写字号。共享弹性宽度导致结果不同的容器退回旧算法。10px 仍溢出沿用旧展示。比例估算不能保证最大适配字号。

quotaGroupPlace 保留最多三轮实测、72px 下限、上下选边和边距，复用最后一轮 th／tw。末尾重复读之间没有写入，删掉它不保证少一次 Layout。增强提示和更新说明先清旧高度约束、设置影响换行的宽度，再测自然高度并统一写位置。验证连续由小窗到大窗和反向变化。

用 overlay-stat-responsive.test.cjs、overlay-usage-inspector-31.test.cjs、overlay-usage-inspector-32.test.cjs 和 R2 浏览器用例。5 个以上混合中英文长短名、分数字号、17 项额度、边缘锚点对比最终字号、矩形、滚动与焦点。验收看 Layout 事件及耗时。

### DOM-07 · 先跳过重复内容，再决定样式迁移

01:305、324、396、534、1413、1591、2734、3244。优先复用已有幂等 HTML 写入工具或缓存最终双语 HTML，内容相同时仍执行显隐、定位、锚点和健康检查。清空内容或复用节点时同步失效。测试同内容重显零覆写，以及语言切换和换锚点。

样式抽离有明确冲突，overlay-ui-primitives.test.cjs:96–101 要求 rateTipHTML 含 GOLD_RATE，另有 quota／sub 的 zuRtCss 调用契约。若样式解析仍占主导，再逐模板核实动态插值、根选择器、级联顺序、变量回退与首次显示时机。仅迁静态规则，按文档和代际惰性挂载，清理仅移除本代节点。将原金样断言迁到实际注入 CSS 并保留逐字节比对，补两代交错清理和宿主无串色测试。运行 overlay-ui-primitives.test.cjs、overlay-dom-sync-writes.test.cjs、overlay-port-patches.test.cjs。禁止仅删断言。

### DOM-08 · 只改已连接且实测受益的列表

先检查 05-quota-detail-dialog、05-perf-hud-ui、05-usage-detail-dialog、src/market-view/64-settings-diagnostics 与 68-calendar-news-alerts 的连接时机。68:835–849 在循环结束才挂 page，跳过。05-usage-detail-dialog:1616–1643 的最近轮次表在返回 wrap 前构建，也跳过。全仓 appendChild 次数不能作为回流证据。

对其余候选记录首次 append 时 isConnected、行数、循环内布局读取、观察器回调及总时长。仅对在线且不依赖逐行连接、焦点或读写顺序的容器试用 DocumentFragment。保留清空时机和事件绑定。0／1／30／大列表对照刷新、筛选、键盘和滚动。无可测收益则本项零改动。

### DOM-09 · 拖拽和历史分开交付

- 05-pixel-mascot.js:1298、2117、2179、2241、2494。沿用每只 actor 的闭包，成功进入拖拽后才绑定原 window move／up，统一结束及 cleanup 幂等解绑。保留捕获失败、取消、丢捕获、失焦、隐藏、销毁路径。先核对多指基线，避免全局单槽覆盖在拖对象。8 只空闲宠物新增拖拽监听为零，反复拖拽后恢复基线。其他环视监听单独计数。
- 01:3148 的滚动回调在 rateTipFor 为空时跳过隐藏写。scroll 本身不可取消，passive 仅用于声明意图，保留捕获和解绑配对。05-perf-patches:723 无实测收益可跳过。
- 01:2352–2383 的历史外壳保留输入节点，只更新列表、计数、供应商和联动模型选项等动态区。使用现有 zuHtmlSync 前核实表单属性与事件委托。测试中文输入法组合、选区、筛选联动、展开、空态和异步返回。05-account-hub-capsule:878 仅评估普通列表。密钥和详情清空路径禁止缓存敏感 HTML。运行 overlay-enhance-history-table.test.cjs、overlay-enhance-history-context.test.cjs、overlay-pixel-mascot.test.cjs、overlay-quota-chip.test.cjs。

## 上轮四项复审

### S1 · SnowTale 先复测，再优化长回答

历史证据见主工作区 docs/reports/lag-cpu-final-report-20261221.md，属于当时运行版本。当前 src/theme-pack/snowtale/05-host.js:696–710 已先检查屏外矩形。96 限制收录区域数，屏外候选仍逐个读矩形。06-host-watch.js:40–48 已有 100／150ms 基础限频和自适应退让。并行修改还触及 11-render、20-scene-host、42-scene，不能把旧 CPU 占比归给它们。

- 固定相同视口和长会话，依次对照关闭主题、启用已确认雪景版、启用候选版。统计 read 次数、每次候选和矩形读取数、祖先样式次数、Pixi 网格更新与三角化耗时。区分滚动、静止积雪和流式增长。先跑 host-watch-read-storm.test.cjs 和 theme-snowfx-41-render.test.cjs。
- 若仍由 DOM 主导，先对完全屏外且能证明裁剪范围的子树剪枝，保留原 DOM 顺序。对包含溢出内容、变换、定位后代或边界不确定的容器继续原扫描。对照顶部／中部／底部、虚拟历史重挂和代码块，逐项比对 readingZones、protectedRects 与表面快照。撤回上轮硬截断后改整列遮挡的建议，这会改变段落间留白。若 Pixi 主导，单独检查几何未变时是否仍重建，只有路径、变换相关输入和外观均一致才复用，动态积雪逐帧对照。

### G1 · Electron 主进程目录发现

domain-git.cjs:230–255 在首查明确返回 notrepo 后同步枚举。上轮模拟一万个目录得到一万次 stat 和一万次存在检查，属于调用计数。未测真实磁盘耗时。

- 优先复用注入的 fs，改用异步 readdir，按原 JS 名称排序。普通目录通过 Dirent 判定，符号链接和未知类型异步 stat，异步确认 .git 存在，目录与 worktree 指针文件均接受。若平台上 withFileTypes 会使单项异常导致整批失败，回退异步名称枚举与逐项 stat。固定少量工作协程拉取索引，结果按索引收集，跨多个父目录共享文件检查上限。全量计数后取前 32，保留 more。不要遇到第 32 个即返回。
- queryGitStatus 等待发现完成，保留零仓、单仓完整状态、多仓聚合及逐项失败跳过。inject-main.cjs:4527 的测试出口通过 domainSync 转发 discoverChildRepos。首批保留该同步契约，运行路径单独使用异步发现，两者共享排序和截取逻辑并做差分测试。换代检查 scope.alive，停止派发旧任务并完成在途结算。
- inject-git-multi.test.cjs、inject-git-status.test.cjs 增加 0／1／32／33、乱序完成、断链、权限失败、扫描中删除及换代。模拟慢盘期间主进程心跳能继续，发现路径同步文件调用为零。另测真实本地目录的事件循环延迟和首个结果时间。

### G2 · Git 子进程并发

domain-git.cjs:159、248、273、339。每个父目录最多 6 个子仓任务，外层并行。上轮数字是多目录同时饱和时的推算。先用延迟 execFile 桩记录实际峰值和尾延迟。

- 在 gitExec 单次执行边界共享每代最多 6 个许可，涵盖 status、diff、元目录解析。每条命令完成或同步抛错都释放许可，不在等待子任务的父函数持有许可。排队按先入先出，保留进程启动后的 8 秒超时。排水时结算未启动项，旧代不再启动命令，保留手动刷新回执、失败快照和去重。检查队列等待对原请求超时的影响。
- 用上述 Git 测试增加两个父目录各 8 个仓、手动刷新重入、执行失败、超时与热换。整代同时执行峰值 ≤6，所有请求恰好结算一次，排序与 stale 标志一致，记录最后结果耗时。若交互等待恶化，先调整调度再合入。

### T1 · 保留费用口径，仅在内存有压力时实施

token_rate.py:330–347、555、577、728–758 的统计和费用查询过滤范围不同。token_pricing.py:535–560 对每个输入组独立钳零、拆缓存、舍入八位再累加。举例，两个同模型请求的输入量分别为 0 和 10，缓存读取分别为 10 和 0，逐行裸输入合计 10，先合并则为 0。因此撤回上轮按模型 SQL 汇总的建议。

- 保留两条 SQL 与顺序，仅将 _turn_cost 的 fetchall 和 groups 列表改为游标迭代。先取一行识别空结果并返回 None，首行和余行按原字段默认值送入 merge_model_costs。缺价格、缺 provider／cache_creation 列和异常保持原处理。该优化只降低 Python 临时对象峰值。
- tests/test_token_rate.py 覆盖空结果与实际零费用、混合来源、旧库、负值、缓存超输入、多供应商及小额舍入。与原实现逐字段精确对比，使用合成大轮次和 tracemalloc 比较峰值。无明显改善则保留原代码。

## 每批验证、部署与回退

1. 先在隔离树对原实现运行目标用例，新增能复现问题的最小用例，记录基线。每项只改源分片及关联测试。涉及版本标识时由合成负责人核对当前规则和并行版本分配，避免多批重复改同一处。不要直接编辑生成物。
2. 在确认源树干净且只含本批预期差异后执行适用命令。下面以第一批为例，其他批次替换为对应测试名。Python 费用批使用 python3 -B -m unittest discover -s tests -p 'test_token_rate.py'。检查生成物差异和未跟踪文件。quick 返回 0 才通过，5 表示未通过并停止升级，其他错误先查根因。日常不跑全套、gate 或发版检查。

~~~sh
python3 -B sync_plugin.py
python3 -B sync_plugin.py --check
node --check overlay.js
node --check wb-overlay.cjs
node --test tests/overlay-quota-auto-resume.test.cjs tests/wb-overlay-injector.test.cjs tests/overlay-dom-sync-writes.test.cjs tests/overlay-pixel-mascot.test.cjs tests/overlay-quota-chip.test.cjs
python3 -B scripts/check_all.py --quick
~~~

3. 仅实施运行链变更时按 docs/rules/install-release.md §8 先比较来源基、运行副本与本批文件，记录可恢复副本。以仅改 overlay.js 为例，先执行 python3 -B scripts/deploy_hot.py --dry-run --files overlay.js，确认范围后执行 python3 -B scripts/deploy_hot.py --reason dom-perf --files overlay.js。Git 按 domain-git.cjs 所属整组部署。WB 走独立注入验证，市场视图核对实际合成产物及加载方式，不能用 overlay 热更代替。遇保护、来源冲突或运行目录领先停止对应部署。
4. 同一渲染进程无导航且 window.__zusageGen 递增，主进程域同 PID、ACTIVE、旧资源归零，Python 核对常驻子进程替换。至少等待一个实际轮询周期。逐文件记录仓库和插件副本、运行目录、热更新证据、目标行为、冷文件待重启或未验证原因。禁止自行重启宿主。
5. 发生错会话、重复动作、计费差异、视觉偏移、旧代残留或可复现性能退化时立即停止该项。只撤本批对应补丁，按已验证来源重新合成并核对运行目录无后续写入，再走同一受保护部署和验收路径。存在并行写入时保留现场，禁止整树回退。记录失败场景和最后通过版本。
