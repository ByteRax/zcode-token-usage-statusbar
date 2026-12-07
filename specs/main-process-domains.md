# 主进程业务域与代际热重载

主进程（`inject-main.cjs`）的业务能力拆成可热替换的「业务域」，由监督核按代际装配：改一个域、整组部署、
发布就绪清单，运行中的 ZCode 在同一个进程里换到新的一代，不用重启。本文是冷热分类、代际协议、部署通道
与验收口径的单一真相；`inject-main.cjs`、`main-supervisor.cjs` 头注释与各域文件头写的是代码旁的契约，
与本文冲突时先改本文再改代码。部署操作步骤见 [install-release.md](../docs/rules/install-release.md) §8。

## 1. 文件冷热分类

| 类别 | 文件 | 生效方式 |
|---|---|---|
| 冷文件 | `inject-main.cjs`（引导层）、`main-supervisor.cjs`（监督核）、`account-core.cjs`、`account-quota.cjs`、`account-remote.cjs` | 完全重启 ZCode；只报告待重启，不自行重启 |
| 主进程业务域 | `domain-<组>.cjs`（现有 `git`、`turn-text`、`release-notes`、`usage-detail`、`project-icons`、`market-settings`） | 整组部署＋就绪清单 → 监督核换代，零重启 |
| 主进程热换子模块 | `quota-client.cjs`、`model-puller.cjs`、`plugin-updater.cjs`、`plugin-release.cjs`、`plugin-storage.cjs`、`engine-patch.cjs`、`sysmon-client.cjs`、`mobile-relay.cjs`、`python-runtime.cjs`、`pet-library.cjs` | loader 按 mtime 轮询 `require.cache` 热换（既有机制） |
| 渲染端／Python | `overlay.js`、`turn-stats.js`、`zusage.py` 等 | 重注入／重启常驻进程（既有机制） |

主进程业务改动应落在域文件里：引导层只保留启动契约、稳定事件路由和各域的转发函数，监督核只管代际。
这两个冷文件本身变了才需要重启。域文件的冷热口径与热换子模块相同：同步时照记重启标记，监督核确认加载后才销账。

## 2. 三层结构

- **引导层** `inject-main.cjs`：`MAIN_DOMAINS` 登记每个域的 `id`、`files`、`services`（内核提供的服务白名单）、
  `deps`（内核依赖）、`drainMs`、`drainTimeout`；`LOADER_TRACKED` 列出启动指纹覆盖的文件。路由函数
  `domainInvoke`／`domainInvokeNow`／`domainSync` 恒转发给当前在用代，内核其余代码不直接引用域内函数。
- **监督核** `main-supervisor.cjs`（冷文件）：装配域、管代际事务、资源作用域（定时器、监听、watcher、子进程、
  在途操作）、落盘快照与证据。装配时域模块经 `new Function` 求值，`require` 被禁，依赖只能取自
  `__zusageBind(module)` 的严格白名单。
- **业务域** `domain-<组>.cjs`：顶层只有声明；`module.exports = { id, abi: 1, dependencies: [], stateVersion, create(context) }`；
  实例提供 `prepare`、`activate(scope)`、`health`、`quiesce`、`resume`、`exportState`／`importState`、`replay`、`dispose`、`api`。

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
- 热更显式关闭：文件部署、清单保留、不换代，重启后按规范路径装配。
- 体检 `/zusage-doctor` 的「主进程业务域」一行读 `evidence.json`：只有运行中的监督核有停用或降级的组才是 `[WARN]`。

## 8. 已知限制

- 覆盖范围：现有六个域。常驻查询泵、增强、账号管家只读部分、资源监控等仍在引导层里，改动它们仍要重启；
  新抽一个域的步骤与坑见 `tests.md` §1 与 `main-supervisor.cjs` 头注释。
- 既有热换子模块仍是 `require.cache` 热换，没有代际、排水与证据；把它们纳入监督核是后续工作。
- 敏感事务（安装更新、账号切换、核销、真实文件操作、asar 与远控补丁）不进域，保持冷语义。
- 等证据依赖监督核在热更节拍核对清单：窗口全部隐藏（非开发档）时会一直等，`deploy_hot.py` 如实报等不到。
