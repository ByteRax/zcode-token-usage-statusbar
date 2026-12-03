# 账号管家

顶栏多账号快照 / 一键切换 / 各账号套餐额度。数据面与额度面在主进程 `account-core.cjs` / `account-quota.cjs`（vendored 自 jyhua/zcode-account-hub，MIT，见 `THIRD_PARTY_NOTICES.md`），界面在浮层 `src/overlay/05-account-hub-capsule.js`（顶栏胶囊 + 轻面板三视图，外层单例）与 `src/overlay/09-account-hub-settings.js`（⚙「数据与统计 → 账号管家」分区，实例级），动作白名单在 `inject-main.cjs` 的 account-hub 段。

## 1. 配置与默认关闭

- `account_hub_enabled`：布尔，缺省 `false`；只有严格 `true` 才启用，非布尔值按关闭处理。`account_hub_refresh_minutes`：整数 1～60，缺省 3。
- `remote_control_enabled`（布尔，缺省 `false`）与 `remote_control_account_id`（快照账号 ID 或 `current`，缺省 `current`）只服务移动端远控身份桥（§8），且仍受 `account_hub_enabled` 总门控；`ah_capsule_dot` / `ah_capsule_name` / `ah_capsule_tier`（布尔，缺省 `true`）与 `ah_capsule_bars`（0～3，越界与非法值夹取，缺省 3）是顶栏胶囊显示偏好，缺省组合即旧版全开行为。
- 关闭时零足迹：零 DOM、零计时器、零监听、零 IPC 请求、零文件读取。两个主进程模块加载期不读任何文件——宿主凭据路径取决于 `setting.json` 的 `dataBaseDir`，在本进程首次使用账号管家时才解析并缓存；胶囊的样式、胶囊与面板节点在首个启用帧到达时才创建，启用帧由主进程在浮层注入后与每次操作后推送，胶囊不自己发启动请求。
- 关闭功能会取消在途额度查询、撤销轮询及待启动的定时器。存储初始化失败时仍显示开关状态和原因，可从界面关闭。

## 2. 身份与快照

- 启用后从宿主实际凭据路径取当前账号，`setting.json` 仍从桌面主目录读取。账号身份以当前登录通道和完整用户 ID 为准，可从该通道的用户资料或登录令牌读取。身份不明时不保存快照、不共享查询缓存。已保存的有效旧 ID 继续可用。
- 保存同一账号会更新登录态并保留备注和已验证的查询 Key。缺少宿主 `config.json` 时仍可保存和切换。快照可包含已验证归属的旧版查询配置副本——保留宿主 `config.json` 里的原存储形态（密文原样、使用时才解密），不把解密后的长效 Key 落盘。切换只替换同一凭据文件里的账号登录字段及套餐家族字段，保留远端工作区凭据和全局供应商配置。未登录时仍可切入有效快照，且不会把空登录态记为可回滚账号。备注名去掉首尾空白后不超过 24 个字符（与输入框上限一致），非字符串一律拒绝。
- 残缺快照可在列表删除，同一账号可重新保存。对宿主已知会拒绝的快照（登录 JWT 过期、Z.ai 登录缺少 ZCode JWT 或缺少缓存用户资料），提示先重登再更新。

## 3. 切换事务

- 两阶段确认：行内二次确认 → 主进程读目标快照入内存并回执 → `app.quit()` → 宿主确认退出。只有进入最终退出阶段（`quit` 事件）才写盘并安排重启；退出取消不写盘、不安排重启。
- 取消判定：宿主同步或异步确认框选了取消项、窗口 `close` 被阻止、页面阻止卸载，都算取消；受理后 30 秒内没有走到最终退出也按超时取消。切换受理即中止在途额度查询，待切换期间不起刷新；更新或安装进行中、有待替换的 asar 时不受理切换。
- 写盘顺序：待决记录（`last-switch.json` 的 `state:"pending"`）→ 备份当前登录态（`.last/snapshot.json`）→ 替换凭据文件的登录字段 → 跨套餐家族时同步 `providerFamilyDomain` → 终态记录。每一步写前读回比对，宿主或账号数据在途中被改动即中止。
- 任一步写入失败只恢复本次操作实际改动的文件（逆序）；自动恢复未完成时保留本次备份供回滚，重启仍会发生（用户已确认退出）。
- 写盘中途断电或被杀：下次启用时 `reconcile`——若登录态已换而套餐家族未同步，按已落盘的登录通道补齐 `providerFamilyDomain`（与切换的第三步同款），记录标 `interrupted`；两步都没写完或都已写完时只把待决记录收尾。对账自身出错（读盘被占、设置文件写到一半、写入被拒）时不收尾，下次启用再试，每次都提示「对账未完成」。
- Windows 上目标文件被杀软或索引器瞬时占用时，原子替换遇 `EPERM` / `EBUSY` / `EACCES` 短退避重试（5 次，25ms 递增），仍失败按写入失败处理。检测到数据目录变更时需先完成迁移重启。
- 已确认退出却最终没写盘的四个口子：宿主直接 `app.exit()`（不发 `quit` 事件，无从记录）、非零退出码、退出窗口内账号管家被关闭、更新或安装转为占用——都不 relaunch；后三种留一条失败记录，重启后设置分区显示「切换失败」。盘上仍有上次中断切换的待决记录时不覆盖它：它是下次启动对账的依据，失败提示让位。
- 最终退出时先停插件的常驻进程、监听与定时器（自动刷新的闭包按代际作废，退出中不再对账或刷新），再写盘。所有兜底与轮询定时器 `unref`，随待切换状态登记并由取消 / 退出统一清理；待切换被取消后不再登记新的兜底定时器。
- 手填 apiKey 长度上限 200 字符，超出在发请求前拒绝。

## 4. 文件权限

- 数据目录独立：`~/.zcode/zusage-accounts/`（`ZUSAGE_ACCOUNTS_DIR` 可覆盖，须为专用目录），与 zcode-account-hub 插件的数据互不读写。
- 只允许当前用户访问。Windows 上只在数据目录根设「仅当前用户」的可继承 ACL（路径经环境变量与 `-LiteralPath` 传入，脚本不含任何外部字符串；执行方式与次数见下条），子目录与文件靠继承，已有的快照、手填 Key、备份和缓存随之纳入保护；POSIX 目录 0700、文件 0600。
- ACL 的 PowerShell 在 profile 下的数据目录（默认 `~/.zcode/zusage-accounts`）异步执行（`execFile`），不阻塞主线程：同步冷启每次 1.5–2 秒，期间已发出的凭据读句柄关不上，宿主 OAuth 写 `credentials.json`（`renameWithRetry` 总预算约 1.55 秒）会全部 `EPERM`（issue #638）。这类目录默认继承用户 profile 的私有 ACL，收紧失败只记日志并继续（与 pet-library 同款取舍），也不在同一进程内重试——重试只会把主线程阻塞再放大一遍。`ZUSAGE_ACCOUNTS_DIR` 指向 profile 外时没有可继承的 ACL，仍走同步 fail-closed（收紧失败即拒绝使用账号管家），自定义目录须预置「仅当前用户」权限。这条同步收紧成功后才记账：持续失败期间每次使用账号数据都会重试一次（约 1.5–2 秒的同步冷启），直到成功或改回默认目录。
- 非主实例不初始化账号管家：宿主在入口顶部 `requestSingleInstanceLock()` 后对深链（`zcode://oauth/callback`）拉起的第二实例 `app.quit()`，但插件注入行在入口尾部仍会执行；`app.hasSingleInstanceLock()` 为 false 时所有账号管家路径按未启用降级（零定时器、零密钥预热、零凭据读取、零 ACL 子进程）。降级只在账号管家已启用时记一次日志（开关未开时不记）；宿主没暴露 `hasSingleInstanceLock` 或它抛错时按主实例放行。
- 不改动宿主文件（`credentials.json`、`setting.json`）的 ACL：替换它们的临时文件建在宿主目录内、继承宿主目录的权限，与宿主自己写出的文件同级保护。取舍：用户曾手工把某个宿主文件的权限收得比所在目录更严时，替换后回到目录默认权限（宿主自己重写该文件也是同样结果）。
- 对账补齐套餐家族前对 `setting.json` 做写前读回比对，宿主恰在此刻写设置就放弃本次补齐，下次启用再试。
- 数据目录不能是链接；账号数据文件必须是普通文件且硬链接数为 1；删除快照前先校验目录与目标文件。快照 ID 只允许 `[A-Za-z0-9_-]{1,80}`。
- 远控状态文件（`remote-control-state.json`）只含展示投影（`ok`/`reason`/`label`/`expiresAt`/`issuedAt` 与非敏感 `accountId`），不含 JWT 或凭据；`writeState` 在数据目录不可用时记日志继续（有意的 fail-open 例外，避免远控身份桥因权限问题整体不可用）。

## 5. 凭据与外联

- 解密统一走 quota-client 的宿主解密器（`makeHostDecryptor().decrypt`）：v1 / v2 信封分发与未知 `enc:*` 代际的拒绝只有一份实现；quota-client 模块在使用时才取，热换后跟随新实例。解不开按未配置处理，绝不把密文当令牌外发。
- 短时令牌、用量缓存和退避按登录账号及可确认的支付主体隔离（`accountKey` = 通道 + 用户 ID，`planKey` = 账号 + 家族 + 关联 + 支付主体）。已缓存令牌被服务拒绝时失效并最多重新签发一次。退避只限制签发，可用的已验证备用 Key 仍可使用；退避条目带凭据指纹，凭据变化（重新登录）即解冻。
- 发请求前先看 JWT：临期（60 秒内）或已过期的登录令牌不外发，按登录过期处理。
- 手填 Key 须先确认属于该账号、再用该 Key 查询验证，成功后才能替换旧值；手填 Key 只存本机快照目录，不随状态帧或重命名回执进入渲染端。短时令牌缓存是 0600 明文（约 3.7 小时过期）。创建长效 Key 只在用户二次确认后发生。免费套餐可用 ZCode 登录凭据独立查询，不受 BigModel 绑定限制。
- 外联只到官方域（`bigmodel.cn`、`api.z.ai`、`zcode.z.ai`），通道与 host 一一对应，不跨家族发送凭据；`redirect:"error"`、15 秒超时、响应体 4MB 上限，读体失败按网络错误、非 JSON 按 `parse_error`，不把异常响应当成「无订阅」「无额度」。

## 6. 额度归一化（与 quota-client 同口径）

- 订阅复用 `normalizeSubscriptionPlan`：只采信唯一的 `VALID && inCurrentPeriod === true`；`nextRenewTime` 非自动续费 = 当前权益结束日、自动续费 = 下次扣费日；绝不按 `billingCycle` 回退推算区间。明细列表里非当前期的条目原样展示 `valid`。订阅明细的价格单位是元：`actualPrice`（本次实付，可能是促销价）、`initialPrice`（列表价）、`renewPrice`（续费价）只在接口给的是数值时透传，详情视图里实付价（缺省回落到列表价）与续费价各占一行，不做 `/100`。
- 重置卡复用 `normalizeResetStatus`（秒 / 毫秒自适应），列表只展示未过期的卡。Start Plan 按 `server_time` 时钟判过期，只聚合 `meter = model_usage` 且未到期的桶。所有时间戳经 `secToMs` 归一，缺失为 `null`。
- 主口径以 `isBizOk` 且 `data` 为对象为准；`limits` 为空且无 `level` 视为无额度，走 MCP 今日额度与 Start Plan 兜底。
- 刷新失败保留同一凭据来源的上次成功摘要并标 `stale` 与 `error`，渲染端照常展示旧值并提示陈旧；来源变化后才清掉。自动刷新按所选间隔查询（越过缓存 TTL），禁止多轮重叠，兜底查询不重复请求同一端点。

## 7. 渲染端

- 来自主进程与上游接口的字符串（账号备注、标签、邮箱、套餐名、额度类型、周期、错误串）一律转义后进 `innerHTML`。
- 账号显示名：备注 > 昵称 > 登录邮箱。没填备注的快照里 `meta.label` 存的是指纹 label，而旧快照的指纹 label 按邮箱优先（手机号登录是 `xxx@phone.local`）——带 `@` 的旧值在有昵称时让位给昵称；备注本身含 `@` 时同样会被昵称顶替。
- 文案全部走双语字典：外层胶囊用启动层语言，设置分区用实例级 `L`。主进程生成的结果与错误文案暂为中文。
- 外层单例按代际拥有界面与监听：热重载只交接状态帧；请求回调表按代际，不把上一代的 `account-hub-*` 请求带入新代重发。胶囊与设置页的请求和回执使用独立的请求 ID，迟到或乱序的回执按序号丢弃；后台帧不重置正在编辑的内容；列表重绘后焦点回到对应按钮。
- 挂载对账拍走 `createVisibleInterval`。节点登记 `ZU_UI_ROOTS` 与启动自清。面板宽度 `min(380px, calc(100vw - 16px))`。
- 设置分区 v2 行式语言（对齐资源与性能中心）：分组标题 + 两列行 + 预设卡组，颜色与字号全走语义 Token。「额度刷新方案」四预设卡（省流=10、均衡=3 默认、实时=1、自定义）与间隔选择双向联动，间隔档位 1/3/5/10/15/20/30；「胶囊显示方案」三预设（简约=点+名、标准=全开、自定义）与四个单项控件。预设不是独立状态：点击只是幂等写入对应配置键，高亮由当前值推导（1/3/10 之外的间隔、不匹配简约/标准组合的四键即「自定义」）。
- 顶栏胶囊按 `ahFrame().settings.capsule` 渲染显示偏好：旧主进程无此字段时全开 3 条（向后兼容）；单项 `false` 即隐藏且不再写其文本，`bars` 夹取 0～3，全 0 条时额度条容器隐藏。
- 「移动端远程控制」分区的开关、账号选择与三态状态行（可用·签发时间 / 凭据过期·提示切换续期 / 快照缺失或无凭据）读取 `ahFrame().remote`（桥状态投影，不含任何凭据字段）；账号下拉由快照列表驱动，转义后重建。

## 8. 移动端远控身份桥

- 官方 Web 远控以「当前登录账号」的 JWT 注册中继设备；本桥让注册身份可配置（`account_hub_enabled` 且 `remote_control_enabled` 严格 `true`，`remote_control_account_id` 指向有效快照或 `current`）：手机登录所选快照账号即可远控本机，桌面任务的模型调用仍走当前登录账号，两条链互不影响。
- 实现是 `account-remote.cjs`（主进程冷模块，loader 顶层 `globalThis.__zusageRemoteLogin` 门内懒加载）+ `patch_install.py` 的 getLogin 定向补丁（宿主 bundle 装配点，见 [app.asar 安装规格](asar-install.md)）。纯拉取契约：无定时器无监听，只在宿主 getLogin 调用时工作；`account_hub_enabled` 非 `true` 时连模块都不加载。
- fail-open：未启用、账号缺失、快照损坏、凭据缺失或 JWT 过期（`exp` 存在且余量不足 5 分钟）一律返回 `undefined`，宿主原逻辑以当前登录账号兜底，绝不让远控停在 auth-required。桥任何路径都不抛错。
- 凭据边界：按快照解密只取 `{userId, zcodeJwt}`，60 秒内存缓存；删除快照、重捕快照、切换远控开关或账号即失效。`remote-control-state.json`（数据目录，0600）只落展示投影（`ok`/`reason`/`label`/时间戳），jwt 与 userId 绝不落盘；投影键与 `ahFrame().remote.state` 同一函数产出。JWT 只交给官方中继（`zcode.z.ai`）的设备配对，不进日志、遥测或任何第三方。
- zcode JWT 声明无 `exp`：过期判定按官方 token_version 吊销语义交由服务端；快照凭据过期后切到该账号一次即可续期（切换即重捕快照）。改动设置后需重开一次桌面「Web 远程控制」使 getLogin 重新装配生效。

## 9. 冷文件与分发

- 三个主进程模块（`account-core.cjs`、`account-quota.cjs`、`account-remote.cjs`）由 loader 顶层 `require`（`account-remote.cjs` 为懒加载首用），属冷文件：变更需完全退出 ZCode 后重启，并参与重启提示的确认。登记处：`sync_plugin.py`（`FILES`、`COLD_FILES`）、`release_tool.py`、`release_unpack.py`、`install.py`、插件的 `overlay_install.py` / `release_unpack.py` / `restart_notice.py` / `plugin-updater.cjs`、两份 `plugin.json` 的 `packageLayout.files`、`scripts/deploy_hot.py` 的冷清单。

## 10. 验收

跨账号标识、旧快照更新、凭据文件缺失及迁移路径、取消退出（同步与异步确认框）、切换和回滚、写入失败与恢复、写盘中断后的对账、权限（Windows ACL：默认目录每进程至多一次、profile 内失败不阻塞、宿主文件 ACL 不变）、非主实例不初始化账号管家、短时令牌隔离、手填 Key 归属和失败时保留旧值、JWT 临期不外发、退避随凭据指纹解冻、时间戳单位、订阅采信规则、Start Plan 过期过滤、失败保留陈旧值、自动刷新定时、加载期零文件读取、渲染端转义与双语、输入保留与重启提示销账；刷新方案与胶囊方案的预设高亮推导及幂等写入、旧主进程无 capsule 字段时全开、远控身份桥的 fail-open 各路径与状态文件无凭据、状态落盘按内容节流、IPC 新键的夹取与拒绝。远控身份桥在真机上的设备配对与切换续期需实机验收。
