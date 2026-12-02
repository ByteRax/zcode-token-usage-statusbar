# 移动端远程控制页面复用桌面状态栏

## 产品规则

- 远控页面只使用桌面 `overlay.js` 的状态条、图标、样式、tooltip、设置和挂载逻辑；页面无需独立的 chips 条或设置面板。构建时将当前桌面分片生成的同一份代码嵌入正式版与调试版油猴脚本，禁止依赖 CDN main 取得另一代 UI。
- 远控接收端只负责官方中继旁听、重组、校验、显示偏好握手和受限快照适配。旧宿主只发送 chips 时显示“请更新桌面插件”，不渲染另一种状态栏。
- 本地与 WSL/SSH 均下发目标专属数值投影快照。真实工作区身份和路径仅留在主进程查询/验证，不能进入 wire；模型、工具与子代理名称沿用现有匿名化规则。保留已有目标 taskId 绑定，新增随机 `binding` 区分同 SID 不同身份及连接代次。
- wire 数据形态为 `{zm:1,target:{taskId},mine,scopeKind,binding,snap,ts,zuUpCap,cfgGen}`；不可用帧携带相同目标绑定及 `state:"unavailable"`，无 snap/chips。`binding` 只在当前目标/桥有效，目标或身份改变时重新生成；不能用路径哈希作为标识。
- 桌面 overlay 新增受限的远控快照上下文 `mobile:{taskId,binding,scopeKind,state}`。该模式仅在远控接收端显式启用时消费，使用快照中唯一匹配行；页面当前 SID 与目标不同则同一桌面条显示等待数据，不能使用旧 today 或其它会话。普通桌面 scope/sessionFor 语义保持。
- 移动上下文中缺失的统计不可伪造 0；指标确有数值 0 时才可展示 0。查询失败、旧帧、缺身份与目标变化均不能展示本地或其它目标替身。速度历史及远端 today 缓存不能跨 binding 继承。
- 超限时先裁剪投影内的可选明细，仍超限发送目标不可用状态；禁止把本地帧改成 remote 或回退 chips 条。
- 数据收到后超过 30 秒没有新统计，或载荷时间戳已超过 30 秒，通过同一桌面条进入不可用空态；能力公告不续期，新鲜的同 binding 快照可恢复。桥和来源接管时清残片并拒绝退役来源，禁止迟到旧片恢复上一目标。
- 调试面板只保留路径级连接 URL，移除 userinfo、query、fragment；正式版不创建调试面板。脚本注入、导航和热替换不得重复注册消费者。

无目标 ID 的旧格式帧可显示升级提示。旧帧显式目标与当前分栏不符时，仍显示当前会话的等待态。升级提示不提供会话统计。

远控页面的中继开关按平台功能隐藏（specs/statusbar-cross-platform-architecture.md B 阶段）：`supportsFeature("manageRelayPush")` 在远控页面为否，「推送状态栏数据到远控页」设置行与只读说明整体不渲染，本端管理开关归一化为关闭并保存到本端专属键 `zusage3.featureEnabled.manageRelayPush`（值 `"0"`，不进入偏好上行；存储拒写时内存仍关并留诊断，下次启动重新归一化）。旧版「禁用复选框 + 只读说明」形态已退役；页面对 `mobile-relay` 的管理请求数恒为零，桌面端开关与配置写入不受影响。该分区仍保留「正式版脚本链接」（独立功能项 `mobileScriptLink`，两端都支持，可复制）。

平台函数由各端编号分片定义同名实现，启动时绑定一次：桌面绑定本地实现；手机 `loadOverlay` 在插入的脚本节点上临时挂 `{apiVersion, functions}`（含 `supportsFeature`、`prepareFrame`、`selectView`、`publishPaneDemand`、`startLiveSpeed`、`onDisplayPrefsChanged` 的手机实现），overlay 启动同步取走并校验后存本代闭包，loader 在 `finally` 移除临时属性与节点。已有 `__zusageMobileMode` 继续标识页面模式。移动必需函数共六项，缺适配器、契约版本不符或缺任一必需函数时 fail-closed：按不支持处理（关内存、跳过偏好落盘——临时丢失实现不是产品隐藏配置），帧链保持等待/不可用口径。本地 `apiVersion` 只用于页面 loader 与同包 overlay，中继协议不变。取数与速度按 C 阶段收敛：帧级预处理走两端各自的 `prepareFrame`（桌面粘性与今日量缓存；手机交付前复检，交付时已过有效窗口的帧立即按 unavailable 空态交付），分栏渲染取数走 `selectView`（桌面 sessionFor/身份匹配 + 远端今日量按主机选取；手机承接原 mobileContext 的目标核对，空态 `session/today` 为 null，`scopeKey` 驱动换聊天/换绑定清理），分栏关注走 `publishPaneDemand`（手机留空，移动模式不写桌面泵全局），流式估速走 `startLiveSpeed`（手机空清理函数、零桌面心跳）；`00` 分片 `mobileContext` 仅剩 `__zusageUpdate` 移动分支的换目标清缓存键与 spdFrame 诊断消费，`12` 分片 `mobileEmpty` 空态判定与 render 取数同源（走平台 selectView）。共享设置写入显示偏好后合并通知 `onDisplayPrefsChanged`，由远控 loader 回读六个允许上行的显示字段，并按连接分别处理代际确认与重试。

## 状态所有者

- 宿主 `mobileTaskView` 与唯一 live stash bridge：当前可见目标及桥代际的可信来源。
- `inject-main.cjs`：桌面窗口、工作区及任务证据校验和实时目标复验；不得通过删除信任门绕过真实故障。
- `mobile-relay.cjs`：真实 SID+identity 查询、数值投影、匿名 binding、目标专属下行；目标撤销保留宿主原有零查询规则。
- `src/mobile/`：连接级配置/顺序/分片状态、帧校验与本端平台函数（功能清单、偏好握手、C 阶段四接口的手机实现）；只调用桌面渲染接口。
- `src/overlay/`：唯一的状态条/UI、移动上下文空态与共享功能归一化（`supportsFeature` 消费端：设置行、导航分区、请求入口）；远控接收端复用该渲染代码，取数经平台 `selectView`/`prepareFrame` 消费手机实现。
- `scripts/build_mobile_userscript.py`：嵌入与桌面构建逐字节相同的 overlay，产出两变体。

## 验收

1. Chrome 远控页面在本地 → WSL → 本地切换时均只出现 `.zusage-root`，不存在 `.zm-root`；设置/tooltip 由同一桌面代码创建。
2. 切换期间或查询失败显示同一 UI 的等待/不可用状态；没有上一目标 today、速度或其它会话数据。
3. 远端帧的 `snap` 包含目标统计及对应主机的今日、项目聚合。编码帧包含实际会话 ID，但不含工作区路径、真实工作区身份、标题、正文或凭据。同 SID 不同工作区身份使用不同 `binding`。
4. 旧帧/迟到分片、能力公告、重连、disable 与多桥歧义均不能恢复旧目标数据；配置上行仍必须获得同 socket 的能力确认。
5. 自动化覆盖生产者投影、接收端验证、桌面移动上下文与构建一致性。真实 Chrome 记录帧摘要、DOM 数量、可见值与控制台；冷文件只安全部署并报告待重启，不自行重启客户端。

## 待实机验证

`tests/inject-mobile-bridge.test.cjs` 覆盖宿主状态报告的动态 WSL 项目。仍需在当前构建的真实 Chrome 远控页面验收本地 → WSL → 本地切换。
