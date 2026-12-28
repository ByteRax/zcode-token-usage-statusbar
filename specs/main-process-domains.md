# 主进程业务域与代际热重载

主进程（`inject-main.cjs`）的业务能力拆成可热替换的「业务域」，由监督核按代际装配：改一个域、整组部署、
发布就绪清单，运行中的 ZCode 在同一个进程里换到新的一代，不用重启。本文是冷热分类、代际协议、部署通道
与验收口径的单一真相；`inject-main.cjs`、`main-supervisor.cjs` 头注释与各域文件头写的是代码旁的契约，
与本文冲突时先改本文再改代码。部署操作步骤见 [install-release.md](../docs/rules/install-release.md) §8。

## 1. 文件冷热分类

| 类别 | 文件 | 生效方式 |
|---|---|---|
| 冷文件 | `inject-main.cjs`（引导层）、`main-supervisor.cjs`（监督核）、`account-core.cjs`、`account-quota.cjs`、`account-remote.cjs`；主题域随行模块 `theme-contract.cjs`、`theme-json.cjs`、`theme-store.cjs`（引导层 `require` contract／store，json 由 store 间接 `require`，经 `deps` 注入 `theme` 域）、`theme-trust.cjs`（主题包信任根，由引导层 `require`；specs/theme-on-demand.md §4.3）与 `theme-store-worker.py`（由 `theme-store.cjs` 以 Python 子进程拉起；v799） | 完全重启 ZCode；只报告待重启，不自行重启 |
| 主进程业务域 | `domain-<组>.cjs`（现有 `git`、`turn-text`、`release-notes`、`usage-detail`、`project-icons`、`market-settings`、`stats-pump`、`resmon`、`enhance`、`quota-detail`、`settings`、`sysmon`、`supporters`、`theme`；其中 `domain-theme.cjs` 的运行副本由 `scripts/build_theme.py` 从 `src/domain-theme.cjs` 去注释生成，常驻体积按运行副本计，specs/theme-on-demand.md §14） | 整组部署＋就绪清单 → 监督核换代，零重启 |
| 主进程热换子模块 | `quota-client.cjs`、`model-puller.cjs`、`plugin-updater.cjs`、`plugin-release.cjs`、`plugin-storage.cjs`、`engine-patch.cjs`、`sysmon-client.cjs`、`mobile-relay.cjs`、`python-runtime.cjs`、`pet-library.cjs` | loader 按 mtime 轮询 `require.cache` 热换（既有机制） |
| 渲染端／Python | `overlay.js`、`turn-stats.js`、`zusage.py` 等（Pixi 与主题代码已改为独立签名包按需下载到数据目录、隔离世界执行，specs/theme-on-demand.md；主包渲染侧不再有引擎热文件） | 重注入／重启常驻进程（既有机制） |

主进程业务改动应落在域文件里：引导层只保留启动契约、稳定事件路由和各域的转发函数，监督核只管代际。
这两个冷文件本身变了才需要重启。域文件的冷热口径与热换子模块相同：同步时照记重启标记，监督核确认加载后才销账。

## 2. 三层结构

- **引导层** `inject-main.cjs`：`MAIN_DOMAINS` 登记每个域的 `id`、`files`、`services`（内核提供的服务白名单）、
  `deps`（内核依赖）、`drainMs`、`drainTimeout`；`LOADER_TRACKED` 列出启动指纹覆盖的文件。路由函数
  `domainInvoke`／`domainInvokeNow`／`domainSync` 恒转发给当前在用代，内核其余代码不直接引用域内函数。
- **监督核** `main-supervisor.cjs`（冷文件）：装配域、管代际事务、资源作用域（定时器、监听、watcher、子进程、
  在途操作）、落盘快照与证据。装配时域模块经 `new Function` 求值，`require` 被禁，依赖只能取自
  `__zusageBind(module)` 的严格白名单。子进程归代际跟踪：域自己 `kill` 过的用 `scope.releaseChild` 出册，作用域释放时
  只对没出册的兜底 `kill`——否则换代与退出会重复杀。
- **业务域** `domain-<组>.cjs`：顶层只有声明；`module.exports = { id, abi: 1, dependencies: [], stateVersion, create(context) }`；
  实例提供 `prepare`、`activate(scope)`、`health`、`quiesce`、`resume`、`exportState`／`importState`、`replay`、`dispose`、`api`。

常驻查询泵（`stats-pump`：db 活动戳、会话需求收集、常驻 python 进程、载荷处理与补推基线、按修订下发缓存、db 目录监听）是第一个
带跨请求状态、又被内核多处同步调用的域，接线与其余域不同：

- **同步转发**：内核留一组同名转发函数（`maybeSpawn`、`requestStatsWake`、`handlePayload`、`stopResident` 等），经 `pumpSync`
  同步转给在用代。域不在用（缺文件、装配失败、旧 loader、已释放）时转发回 `undefined`／`false`，不抛；域内抛错照常上抛
  （监督核的 `ready(id)` 用来区分这两种情况）。
- **留在引导层的**：窗口事实及其兜底修剪、推送出口与按窗口去重、宿主会话库路径解析（`dbFile`／`dbDir`，宠物素材库与系统状态
  采样器也在用）、额度子系统、热更节拍。泵在用时每轮查询前回调 `pruneDeadWindows`；泵不在用时引导层在 `maybeSpawn` 的节拍上
  自己扫——修剪不取决于业务域是否可用。系统状态订阅的清扫是其中一行转发（`sysmon` 域的 `pruneWindows`，域不在用时跳过）。
- **排水**（`drainMs` 5 秒，超时 `defer`）：等在途查询与页面会话需求收集自然结算，排水期不再开新查询，不杀查询，超时推迟换代。
  排新工作的定时器（补拉、db 事件节流、常驻重启、空闲回收、watcher 重挂）一律走代际门控定时器并记到期时刻：排水开始时把欠着的
  收进欠账，排水中新排的只记账，恢复（换代推迟或回退）按剩余延时补排，换代成功随旧代作废。已受理查询自己的看门狗与进程事件
  不经代际门控——排水期必须能结算。
- **跨代交接**（`exportState`／`importState`）：补推基线、去重键、按修订下发缓存、推送计数、远端重试表。常驻进程与一次性查询
  进程是本代资源：旧代释放时停掉，在途请求按有意作废结算、不通告；新代 `replay` 重新预热常驻进程并补拍一帧。

资源中心诊断（`resmon`：持久诊断日志、报告落盘、外部 lagfix 只读检测、Windows 消息泵探针）只经一条请求路由进出，
但有在途子进程与跨代状态：

- **留在引导层的**：路径脱敏 `resmonScrubPaths`（诊断日志、报告与 Fastfetch 日志共用同一份实现，域经依赖取用——脱敏规则
  不出两份）与稳定路由 `handleResmonRequest` 的信任门。`resmon-fastfetch-*` 不进域：内核同步转给 Fastfetch 处理器
  （manager 的同步闸门不许中间多一拍 await），域停用不牵连它。`original-fs`（读 `app.asar` 归档本体必须绕开 Electron 的
  归档感知 fs）由内核以服务提供，域内不能 `require`；采样器实例归 `sysmon` 域（随代重建），本域经内核的同步视图现读，
  `sysmon` 域不在用时为 `null`。
- **排水**（`drainMs` 3 秒，超时 `defer`）：等已受理的请求回完；探针一次可达数十秒，超时推迟换代、不杀探针。经路由进来的
  调用由监督核记为在途操作，域的 `quiesce` 返回 `scope.idle()`。
- **跨代交接**：日志配置与计数、归档身份缓存、探针频控表；在途探针表不交接（切换时必为空）。
- **子进程所有权**：探针子进程经代际跟踪的 `execFile` 起动；取消时域自己 `kill` 并 `scope.releaseChild` 出册，被替换或
  退出时在途探针按取消结算，只回执一次，迟到回调丢弃。

增强提示词与模型拉取分发（`enhance`：`model-pull-*`、`prompt-enhance(-v2)`、`enhance-context-*`、`enhance-history-*`、
`enhance-provider-*`、`enhance`／`suggest` 开关、`prompt-suggest` 与取消）是第一个带「发完即返回的在途工作」的域：

- **留在引导层的**：请求入口的同名路由（`pollPluginRequests` 的分支名不变）、取消的即时转发（`domainInvokeNow`：
  清理类动作不等在途的换代事务）、`pushPluginState` 每帧要读的两个同步视图（`enhanceProviderView`／`enhanceContextView`，
  域不在用时回「读不到」形状，不自动开启）、`enhanceEnabled`／`suggestEnabled`、配置缓存与 `modelPuller` 实例的归属
  （热模块，换实例时整体替换——域每次经取值函数现读，时序与抽取前一致）。
- **在途工作与排水**（`drainMs` 5 秒，超时 `defer`）：路由只跟踪处理器自己返回的 Promise；改写、探测、拉取这类发完即
  返回的工作由域登记进结算表，`quiesce` 等路由跟踪的在途调用与结算表一起排空。不打断在途请求；供应商保存
  （`runtime_lock.py --update-enhance-provider`）把覆盖整个子进程的 Promise 交给路由——写盘中途不回收子进程。
- **跨代交接**：增强历史（`saveHistory` 关闭时只在本进程内存里，换代不是重启）；在途表、写链与结算表不交接。
- **安全闸随域热换**：风险目标判别、URL 白名单、上下文策略与授权判定都在域里，健康检查拿这几条判定的真逻辑自检
  （§9），候选坏了宁可不上线。

套餐额度消耗明细（`quota-detail`：偏好读写、`quota-detail-local` 本机调用记录查询、`quota-detail-locate`／`grant` 与
扩展进程的文件握手、其余转交额度客户端）只迁「可读采样、展示」这一半：

- **留在引导层的**：`pushPluginState` 每帧要读的能力标记（同步视图 `quotaDetailLocateCaps`，
  域不在用时回「扩展不可用」形状，不自动放开定位与授权）、偏好真值 `quotaDetailPrefs`（状态帧与额度客户端的创建
  也要读）、额度客户端的归属（凭据、解密、自动续跑／核销不随本域搬迁，域经取值函数现读）、窗口销毁钩子里的
  一行转发（`forgetWindow`，走 `domainInvokeNow`）。请求入口走下面的前缀登记表（本域是首个消费者）。

请求路由登记（`DOMAIN_ACTION_PREFIXES`，H3b-3）：内核只留一张表（每项 `[前缀, 域组, 域不可用形状, 处理器抛错形状]`）
和 `pollPluginRequests` 白名单分支末尾的一条表驱动分支——按表转发 `domainInvoke(组, "handleRequest")`，域的 api
提供 `handleRequest` 别名（与原处理器同一函数）。前缀互不重叠、也不与白名单动作重叠；未知动作仍走
「unknown action」兜底；不按字符串动态执行（组名来自登记表、方法名恒为 `handleRequest`）。带固定前缀的新域
上线 = `MAIN_DOMAINS` 一行 + 登记表一行 + 域 api 的 `handleRequest`；域内加子动作不改内核。quota-detail 的
分发形状：域不可用回 `{ ok: false, status: "unavailable", reason: "restart_required" }`，处理器抛错回
`… reason: "internal"`（与抽取前一致）。
- **排水**（`drainMs` 3 秒，超时 `defer`）：`quiesce` 同时等路由跟踪的在途调用（偏好写、握手）与本机查询的在途表；
  看门狗与握手轮询绑定作用域的操作定时器（`opTimeout`），排水期照常有效。
- **跨代交接**：只有启动时刻（扩展状态文件「新鲜」判定的基准——换代不是重启）；在途表不交接（切换时必为空）。
- **子进程所有权**：域自己终止的查询（超限、超时、随窗销毁、退出）kill 一次并 `releaseChild` 出册；退出时 `dispose`
  先按「已终止」收尾，被回收的查询不回执。
- **健康检查只覆盖纯逻辑**：查询白名单键形、会话 id 形状、能力标记形状；处理器里的内联校验（4KB 上限、偏好枚举）
  由切片测试守，健康检查验不到。

⚙ 面板的纯配置开关（`settings`：`rate-line`、`restart-notice`、`quota-reset`、`auto-reset-card`、`session-assets`、
`insights-entry`、v907 起 `agent-heap` 写配置与 `agent-heap-status` 读状态）只迁「写配置 → 失效配置缓存 → 广播 →（可选）让额度客户端立即重评 → 回执」这一类：

- **留在引导层的**：请求入口的同名路由（两处，`pollPluginRequests` 的分支不变；域不可用时回
  `settings unavailable; fully restart ZCode to load them`）、偏好真值的读取（内核的 `readCfgCached`）、额度客户端的归属
  （域经取值函数现读）。牵动凭据、引擎补丁、手机中继、账号管家的开关（`quota`、`autocompact-*`、`mobile-relay`、
  `account-hub-*`、千问登录）不在此域，见 §8 冷理由表。
- **排水**（`drainMs` 3 秒，超时 `defer`）：经路由受理的配置写；域内无状态，没有定时器、子进程与监听，`quiesce` 返回
  `scope.idle()`。
- **健康检查拿真逻辑说话**：自动重置卡偏好的白名单只认五个自有键（它是渲染端补丁写进 `config.json` 的全部入口），
  已用额度门槛与界面校验／输入框下限／引擎归一化四层同值（下限 50）。

系统状态采样（`sysmon`：`sysmon-sub` 订阅簿记、多窗配置合并、按窗协商下发、帧分发，以及采样器实例
`sysmon-client.cjs` 的装配与生命周期）是第一个把内核原先持有的热模块单例搬进域的：

- **采样器实例归域所有**：首次需要时建立，域换代与退出时随代销毁（`dispose`）。渲染端经 `sysmon-sub` 声明兴趣
  （`want`、`cfg`、`projectPath`），帧经 pushOnce 同款信任门只推订阅窗口。
- **留在引导层的**：请求入口的同名路由（域不可用时回 `sysmon unavailable; fully restart ZCode to load it`）、
  `sysmon-refresh` 分支、规则 29 的隐藏档通知、Fastfetch 重新检测／组件换入的定向失效、热换循环里
  `sysmon-client.cjs` 的换入（`sysmonRebuildClient`：域停用时只看模块本身能否加载，不牵连销账）、窗口销毁钩子
  与兜底清扫的转发——都经内核的同步视图 `sysmonSync`（域不在用回 `undefined`，调用方各自按「采样器缺席」处理）
  或 `domainInvokeNow` 到达域；资源中心诊断读能力表也走这个视图。组件管理器实例（`fastfetch-manager.cjs`）
  仍归引导层，域经取值函数现读。
- **排水**（`drainMs` 1.5 秒，超时 `defer`）：处理器全是同步簿记，没有在途操作可等，`quiesce` 返回 `scope.idle()`。
- **跨代交接**：订阅表、各窗配置、项目卷、按窗协商记录、最近一次 want 的留档，外加「上一代有采样器实例」这一位——
  新代在 `activate` 里据此重建采样器并按现存订阅重放（渲染端的签名守卫不会重发订阅）。换代那一刻采样器重启一次：
  新实例立即真采一拍，与 `sysmon-client.cjs` 热换同一条路径；隐藏档真值在引导层，重建时经 `hiddenNow()` 对齐。
- **健康检查拿真逻辑说话**：渲染端可控的项目路径校验器（绝对路径、非空、≤4096、无控制字符）与五项内核接线。
  采样器模块缺席不算不健康——v358 的自愈路径正要靠本域在缺席期照常记账。

## 3. 代际事务

就绪清单（`.main-gen/ready/<组>.json`）触发一次事务：读规范路径字节并与清单摘要比对 → 静态守卫 → 编译求值 →
`create`／`prepare` → 等旧代在途操作排空（`quiesce`，上限 `drainMs`；缺省超时推迟，登记为 `fence` 的只读域超时放行）
→ 切换 → `health` → 提交（先落快照与 last-known-good，再消费清单，最后释放旧代）。任一步失败：旧代继续服务，
候选丢弃；切换之后才失败的，优先让旧代 `resume`，不行再用 last-known-good 快照重建。

排水期间有两类调用：普通 `invoke` 排在事务之后（成功走新代，回退走旧代）；窗口销毁这类清理走 `invokeNow`，
立即交给此刻的在用代——否则已销毁窗口的在途查询会一直拖到排水时限。路由拿到的 Promise 不等于操作的生命周期
（非 async 处理器挂完监听器就结算），域要等在途操作得自己 `scope.track(…)` 或在 `quiesce` 里返回自有等待表。
锁内读改写的写域必须推迟不能强切：换代打断会留下本进程的配置锁等别人按残留接管。

监督核只在热更节拍核对清单（缺省 5 秒，开发档 2 秒）；全部窗口隐藏且非开发档时暂停；`hot_reload` 显式
`false` 时不核对。更新器的可信同步走 `onRuntimeSynced` 钩子，先处理域清单并等结论，再热换主模块。

## 4. 部署通道

| 通道 | 谁在用 | 做什么 |
|---|---|---|
| `python3 -B scripts/deploy_hot.py --reason <原因> [--files …]` | 开发部署 | 整组写入 → 发布清单（`source=dev`）→ 等监督核证据 → 打印「已热加载为第 N 代（事务 …，同 PID …）」；`--report-json` 留逐组证据 |
| 更新器的可信同步（`overlay_install.py sync`） | 插件更新 | 运行文件全部写完后给动到的组发布清单（`source=deploy`），更新器随后调 `onRuntimeSynced`，换代与销账在同一个钩子里完成 |
| 手工覆盖规范路径 | 人 | 不发清单就不加载：监督核记「规范路径文件已变化但没有就绪清单」，如实算待重启 |

三条通道共用 `runtime_lock.publish_domain_ready`：清单列的是运行目录现有字节的摘要，调用方保证组内文件已全部写完。
整组规则：清单必须列出引导层登记的全组文件，所以同组有文件没写完、受保护、缺失或未登记时整组不部署、不发清单
（不部署半组）。域部署与可信同步共用 `plugin-runtime.lock`，同一时刻只有一个写入方；等证据在锁外进行。

**当前进程支持什么**只认运行中的监督核自己落盘的 `.main-gen/evidence.json`（证据里的进程还在才算），不拿磁盘上的
新引导层冒称。没有运行中的监督核（ZCode 没开、旧 loader、监督核尚未随重启加载）时不发清单，文件照常部署，
启动时按规范路径装配。引导层登记的组文件集与运行中的监督核不一致（引导层已更新、进程未重启）时同样不发清单。

**来源保护**：域文件按基线（`HEAD`、`fork/main`、merge-base）甄别，另认 `.main-gen/deploy-origin.json` 记的
「本工作目录上次经本工具写进去的字节」——改完再部署不必先提交成基线。别的工作目录、整包同步、手工热修写进去的
字节照旧受保护，`deploy_hot.py` 不提供强制覆盖。

## 5. `.main-gen/` 目录

| 路径 | 内容 | 写入方 |
|---|---|---|
| `ready/<组>.json` | 就绪清单 `{schema:1, group, transactionId, epoch, source, files:[{name, sha256}]}` | `publish_domain_ready` |
| `<组>/<事务>/`、`<组>/lkg.json` | 已提交代的快照（每组保留 3 份）与 last-known-good 指针 | 监督核 |
| `evidence.json` | 监督核证据：`runtimeInstanceId`、`identity{pid, startedAt}`、`state`、`reload.allowed`、`groups{…}` | 监督核 |
| `deploy-origin.json` | 部署来源账（按工作目录分） | `deploy_hot.py` |

全部是插件自管的缓存，可重建；卸载浮层（`overlay_install.py remove`）会清掉整个目录。不手工往里放清单：
监督核启动时会清扫不属于任何登记组的清单，摘要与规范路径不一致的清单只会被等待或拒绝。

## 6. 验收口径

「热重载已验证」对业务域的含义是证据齐全，缺一项都只算「已部署、待验证」：

- `.main-gen/evidence.json` 里该组 `transactionId` 是这次的事务、`state` 为 `ACTIVE`、`generation` 前进；
- `identity.pid` 与 `runtimeInstanceId` 部署前后不变（同一个进程、同一次启动）；
- `lastOutcome.oldResources` 全 0（旧代的定时器、监听、watcher、子进程、在途操作全部回收）；
- 目标行为在真机上按预期变化。

`REJECTED`、`ROLLED_BACK`、`ROLLBACK_FAILED`、`DEFERRED_BUSY`、`WAITING_FILES` 与等不到结论都按失败计。
`deploy_hot.py` 的逐组报告对齐工作包的 `main-hot-evidence/1`（`deployed_digest` 与监督核的算法一致：文件名＋NUL＋
sha256，按登记顺序换行相连）。

自动化入口：`tests/main-supervisor.test.cjs`（机制）、`tests/inject-main-runtime.test.cjs`（内核接线）、各域切片测试、
`tests/test_main_gen_protocol.py` 与 `tests/test_main_gen_sync.py`（发布侧）、`tests/test_deploy_hot.py`（部署与证据，
含真 node 进程跑真实监督核的端到端）。

## 7. 兼容与降级

- 旧 loader（没有监督核的 `inject-main.cjs`）在运行：域文件只是惰性文件，不发清单、不换代；整包升级会换掉引导层，
  按既有规则提示完全重启。
- 引导层已更新、进程没重启：磁盘上的登记与运行中的不同，部署工具报「完全重启后生效」，不发清单。
- 域在启动时装配失败：只停用该域（路由回「不可用」的失败形状），其它域与宿主照常；规范路径损坏时回退
  last-known-good 快照并记 `RESTART_REQUIRED`。
- 常驻查询泵域不在用：不查询、不推统计帧，状态条拿不到统计；额度补推改用空壳基帧，额度不随统计消失
  （`tests/inject-quota-without-stats.test.cjs`）；窗口事实的修剪由引导层兜底。补上域文件并发清单后在原进程里上线。
- 资源中心诊断域不在用：`resmon-*` 动作回 `{ ok: false, error: "resmon unavailable" }`（域内抛错回 `resmon action failed`），
  `resmon-fastfetch-*` 照旧由内核处理；补上域文件并发清单后在原进程里上线。引导层的路径脱敏器失效时该域拒绝上线
  （健康检查不过），宁可不可用也不写未脱敏的日志。
- 增强域不在用：各动作按原有的「不可用」形状回执（模型拉取与改写 `model puller unavailable; fully restart ZCode to load it`、
  供应商与上下文动作 `restart required`、历史 `enhance history unavailable`、两个开关各自 `… settings unavailable`），
  取消不回执；状态帧里供应商设置按「读不到」、上下文策略按「不可读且不开启」；补上域文件并发清单后在原进程里上线。
- 额度明细域不在用：所有子动作按原处理器对「旧热模块」的形状回执（`{ ok: false, status: "unavailable", reason: "restart_required" }`），
  不起 Python、不写握手文件、不碰配置；状态帧里偏好照常下发，能力标记按「扩展不可用」；补上域文件并发清单后
  在原进程里上线。
- 设置开关域不在用：六个动作一律回 `{ ok: false, error: "settings unavailable; fully restart ZCode to load them" }`，不碰配置；
  补上域文件并发清单后在原进程里上线。
- 系统状态采样域不在用：`sysmon-sub` 回 `{ ok: false, error: "sysmon unavailable; fully restart ZCode to load it" }`
  且不记账，`sysmon-refresh` 回 `sysmon not subscribed`，资源中心能力表回采样器不可用；规则 29、Fastfetch 定向失效、
  热换循环换入 `sysmon-client.cjs` 都按「采样器缺席」处理。补上域文件并发清单后在原进程里上线，但缺席期间的订阅
  没有记账：渲染端签名守卫不重发，要开关一次或重开窗口才恢复。
- 热更显式关闭：文件部署、清单保留、不换代，重启后按规范路径装配。
- 体检 `/zusage-doctor` 的「主进程业务域」一行读 `evidence.json`：只有运行中的监督核有停用或降级的组才是 `[WARN]`。

## 8. 已知限制

- 覆盖范围：现有十二个域。其余主进程改动按下面的冷理由表保留冷语义；新抽一个域的步骤与坑见
  `docs/rules/tests.md` §1、本文 §9 与 `main-supervisor.cjs` 头注释。
- **冷理由表**（不能证明安全隔离的一律保留冷语义；要迁先在规格补一条「边界与理由」，过 §9 的清单再动手）：

  | 段（仍在引导层或既有热模块） | 理由 |
  |---|---|
  | 账号管家（`handleAccountHubRequest`、`ahFrame`／`ahStartSwitch`／`ahApplyPendingSwitch`／`ahCancelSwitch`、`setAccountHubConfig`） | 切换要退出应用并写 pending journal 与登录文件；切换中途换代等于把「写盘中途的账号」悬在两代之间，远控写操作跨代不重放 |
  | 千问设备码登录（`handleQianwenSigninRequest`） | 与额度开关联动（关闭要中止登录），在途设备码轮询跨代不重放 |
  | 额度核销／自动续跑引擎侧（`setQuotaEnabled`、核销与续跑的引擎动作） | 关额度要中止千问登录；核销写运行目录、失败要回滚；busy 门已与监督核 `isBusy` 联动 |
  | 引擎补丁（`setAutoCompactPatch`／`handleAutoCompactConfig`、engine patch 本体） | `engine-patch` 对实际 asar／引擎文件补丁仍是冷语义 |
  | 手机中继（`setMobileRelayEnabled` 与装配） | 配对、账号身份、凭据与远控目标 fail-closed；远控写操作不重放 |
  | Fastfetch 安装／卸载／授权事务 | 真实文件操作＋原生确认框；管理器 `isBusy` 已计入监督核忙态，模块热换顺延 |
  | 素材票据（assets P2/P4 票据赎回与文件动作） | 真实打开／保存／复制路径操作需现有授权与窗口信任，跨代不重放 |
  | pending zip 清理、更新／安装链（`plugin-updater`／`plugin-release`／`plugin-storage` 及其装配） | 写运行目录与重启销账协议；热换基础设施（`hotReloadMainModulesOnce`）自身不进域 |
  | `quota-secrets.json` 写入 | 凭据写盘属敏感事务 |
  | 宠物素材库胶水（`initPetLibrary`／`handlePetLibraryRequest`／`petRunPython`，约 110 行/13 提交） | 逻辑本体 `pet-library.cjs` 已是热模块；胶水层收益不足以抵一次抽域的验证成本（评估结论：暂留冷，改动量上来再议） |
- 常驻查询泵有意留在引导层的部分：宿主会话库路径解析（另有使用方，不随泵停用）与额度子系统（持凭据，属敏感事务）。
- 既有热换子模块仍是 `require.cache` 热换，没有代际、排水与证据；把它们纳入监督核是后续工作。
- 敏感事务（安装更新、账号切换、核销、真实文件操作、asar 与远控补丁）不进域，保持冷语义。
- 等证据依赖监督核在热更节拍核对清单：窗口全部隐藏（非开发档）时会一直等，`deploy_hot.py` 如实报等不到。

## 9. 抽取有状态域的坑

抽常驻查询泵、资源中心诊断、增强区、额度明细、设置开关与系统状态采样时实测，下一次抽带状态的域（账号管家只读部分）前先过一遍：

- **同一 realm 的静默落名**：域模块由内核在其所在 realm 求值，域里没绑定、也没自己声明的自由名字不报错，而是落到内核的脚本级
  声明上——漏搬一个函数，调用会经内核的同名转发函数绕回域自己（栈溢出）；仍留在内核的函数会被按全局名误用。
  `tests/inject-main-runtime.test.cjs` 末尾的扫描按真实域文件把关；域内局部别名不要沿用内核变量名。
- **域停用不一定是红，也可能是空绿**：改成同名转发的函数在没接监督核的整份夹具里恒回 `undefined`，「某事不发生」类断言照旧
  通过。迁完后对这类夹具逐个 grep 转发名，靠它产生前置状态的用例一律接线。迁移断言时泵内状态走内核测试接缝
  （`statsState`／`statsSet`）；退出后代已释放、接缝回 `undefined`，改断言「域已不在用」。
- **绑定行解构的是白名单的成员**：`deps: { a, b }` 之后正文写 `a`，没有名为 `deps` 的变量；上下文隐式名（`opTimeout` 等）要显式解构。
- **跟着业务函数搬走的引导层杂务**：窗口事实修剪原先挂在泵的查询节拍里，泵停用后没人做。引导层保留原函数并加自己的兜底路径，
  用「域停用」形态的用例锁住。
- **重复 kill**：域在 `dispose` 里停了子进程，作用域释放又对在册的兜底一次（§2）。只数 `kill` 次数分不出「域自己收尾」
  与「被兜底回收」，验收要另找可观察证据（如资源中心的注销）。
- **验收用例的可观察点**：夹具的定时器不自己到点，按登记号触发；上一帧实耗是真实毫秒数，越过慢帧冷却门要先经接缝归零；
  载荷与 `spawn` 参数生在 vm realm，断言前 JSON 往返或展开；排水期的欠账要在「在途查询未结算」的同步段里观察。
- **有在途工作的域必须声明 `quiesce`**：监督核排水只等 `quiesce()` 返回的 Promise，没声明的域被当成没有在途工作、立即切换，
  在途操作随旧代 `dispose` 被取消。声明 `quiesce() { return scope.idle(); }`，并用「在途请求拖住换代」的用例证明（抽 resmon 时
  头注释写了排水语义、实例却漏了 `quiesce`，切片测试全绿，是内核级用例抓出来的）。
- **切片测试验不了域实例协议**：切片沙箱把域文件正文拼在内核切片后面直接调函数，`scope` 是桩、不经过监督核——
  `quiesce`、出册、健康检查、状态交接、域停用时的回执形状在这些测试里根本没被执行。每抽一个域，除迁移切片测试外，
  必须在 `tests/inject-main-runtime.test.cjs` 写内核级用例：请求经路由到达域、换代后行为变化与状态交接、在途请求拖住排水、
  退出回收、域缺失／损坏的回执形状、健康失败的回退。
- **健康检查拿真逻辑说话**：只查「函数还在不在」的健康检查是死代码（变异成恒过也没有测试变红）。挑这个域坏了最危险、
  又不落盘的那一两个判定做自检（resmon：路径脱敏依赖真的脱敏、日志文件名白名单认得合法名拒得掉非法名），回退用例用
  真的坏掉的候选，不要把探针改成恒 false。
- **登记点最容易漏的是 `LOADER_TRACKED`**：新域文件要登记十几处（`MAIN_DOMAINS`、`LOADER_TRACKED`、分发清单 `FILES`／
  `COLD`、发版与安装台账、语法检查清单、体量基线…），漏了 `LOADER_TRACKED` 不报错——启动销账不带它的摘要，换掉它的部署
  会被误判成无需重启。常驻守卫「内核装配的每个域文件都在 loader 重启契约里」按监督核证据里的组文件集对照。
- **路由只跟踪处理器返回的 Promise**：发完即返回的网络改写、探测、拉取覆盖不到。让域维护一张结算表（`enhanceTrack`），
  `quiesce` 同时等 `scope.idle()` 与结算表；不要为了排水把处理器的返回语义改成「等完成」——取消路径与一批直接
  `await` 处理器的切片测试都依赖发完即返回（改成等完成后，挂住的在途请求会让这些 await 永不返回）。
- **写盘事务要把覆盖整个子进程的 Promise 交给路由**：只靠作用域跟踪子进程不够——排水不等子进程，换代会在写盘中途把它回收。
- **热模块实例不能当值传**：`modelPuller` 这类热换时整体替换的变量，域里经取值函数现读（`modelPullerNow()`）；
  内联 `require("./plugin-updater.cjs")` 这种「每次取当前模块」的写法换成取值函数（`pluginUpdaterModule()`），
  不要在内核加载时把模块导出当值固定下来。
- **健康检查的样例要逐条规则对上**：风险目标判定里 `127.0.0.1` 另有私网段规则兜着，拿它当「HTTP 要算风险」的样例
  拦不住把 `u.protocol === "http:"` 删掉的坏候选；样例要选只走那一条规则的输入（公网主机的 http、只带用户名不带密码的地址）。
- **读源码做契约断言的切片测试**：实现搬走后，`assert.doesNotMatch(内核源, …)` 这类反向断言对内核恒真、变成空绿——
  要跟着改成读域文件；`assert.match` 类断言搬过去才不会红，容易漏的正是反向那几条。
- **切片从正文开始、不含绑定行**：切片测试的沙箱要直接给出绑定后的名字（服务与依赖都放沙箱顶层），照监督核的
  `deps` 形状再包一层是给不到正文的。绑定行本身由内核级用例验。
- **退出时的回执**：作用域回收子进程后它的 `close` 回调仍会跑。域要在 `dispose` 里先把在途标成「已终止」，否则
  退出途中会给还活着的窗口回一条「输出损坏」（旧内核退出时根本不管这些子进程，没有这个面）。
- **以 `Date.now()` 初始化的模块级常量是状态**：它决定「新鲜」判定，换代会悄悄改变行为——改成可交接的变量。
  可观察证据要把新旧两个时刻拉开：状态文件的时间戳落在「只对原启动时刻新鲜」的窗口里，换代前先等一小会儿。
- **操作定时器的排水期行为要有专门的用例**：排水期触发一次握手轮询、断言握手照常回执、换代不等超时直接完成。
  绑成受代际门控的普通定时器的变异只有这种用例拦得住。
- **坏候选要真能编译**：改坏常量时留下半截数组，候选在编译前就被拒绝（`REJECTED`），根本走不到健康检查。
  健康回退用例要把结局断言写清（`ROLLED_BACK`），别用「不是 ACTIVE」糊过去。
- **常驻守卫的同前缀误报**：域函数名是内核同步视图名的前缀时（`quotaDetailLocate`／`quotaDetailLocateCaps`），
  「内核不按全局名引用域内函数」的守卫要按整名判定。
- **抽多个同款小函数时别假设写法完全一样**：`if (enabled && quotaClient) tick` 与 `if (quotaClient) tick` 只差一个条件，
  按同一锚点、同一出现次数断言会在抽取脚本里失败；逐个读过再写差异清单。断言原行为前先核对处理器的条件分支
  （徽标开关只在拨开时让额度客户端重评），否则会把原行为当缺陷。
- **把内核持有的单例搬进域时，先决定「换代要不要重建」**：采样器的帧出口是创建时定死的闭包，跟着实例走。实例留给
  内核，就得让每一帧经内核转发，而且装配接线（Fastfetch 门面）永远是冷的；归域所有，则换代重建一次。选了后者就把
  重建做成已验证的那条路径（热换循环的停表 → 重建 → 重放），并在规格里写明换代那一刻的可观察变化。
- **vm 切片里的 `let` 是词法绑定，宿主侧读不到**：`fastfetchInitBlock` 切片自带 `let fastfetchManager`，夹具在宿主侧
  读 `sb.fastfetchManager` 恒为 `undefined`——取值函数要经 `vm.runInContext("fastfetchManager", ctx)` 求值。
  症状是端到端用例里采样器一直报「未安装」，而单元夹具全绿。
- **绑定行的层次写错，域整个停用**：内核依赖必须经 `deps: { … }` 解构，只有服务与隐式名直接解构。写错不是语法错，
  监督核只记一句「用到了白名单之外的依赖」，切片测试（名字放沙箱顶层）照样全绿——只有内核级夹具看得出来。
- **整份加载内核的旧夹具接上监督核后要补宿主全局**：`vm` 上下文不自带 `URL`／`AbortController`，用到它们的域
  （`enhance`）会在健康检查处停用；不补，「所有域照常装配」这个前提就是假的。
- **夹具里的「全部隐藏」会连带停掉请求通道**：窗口全部隐藏时内核不轮询请求；先对账成隐藏再发请求的用例收不到回执，
  发下一条请求前先把窗口恢复可见。
- **内核依赖的两种坏法要分开验**：登记里拿掉，绑定白名单当场拒绝（停用原因是「未登记的依赖」）；登记了但值坏了
  （`null`、非函数），才轮到健康检查的接线项。只验前一种，健康检查里的接线检查就是死代码。
