# 渲染桥、窗口分栏归属与远端路由规则
改归属、身份或远端逻辑前先读本文件；判断不了归属时一律 fail-closed（不显示好过显示别人的数据）。

## 1. 桥（renderer_bridge.py）
- 已装兜底桥的资产字节再次漂移后剥桥推导不过、卸载 skipped-error——刻意 fail-closed，勿当 bug 修；等版本登记跟上后即可卸载。
- 宿主契约锚点：连接 key 无 sessionId 维度；draft 预热=pane 挂载即后台 createSession（store 在首发消息前已 cold 创建），`data-session-id` 可为字面量 `"draft"`。
- 引擎 bundle grep 恒加 `LC_ALL=C` 与 `-a`（NUL 会被当 binary 静默丢结果）；kebab-case 字段要同时搜 camelCase。
- 手工打桥前先 `cp` 备份 `app.asar`；`ensure_deployed` 链路不自动备份。
- store 包装快照缓存与宿主无限重渲染问题的因果链不成立，不得据此宣称修复；这层缓存只省重复深拷贝，解释不了「满核空转」类卡顿。
- 改 zuWrapStore 包装行为前先确认消费方（仅 overlay 与 turn-stats）。
- fiberSideIdOf 与 coordinator 局部副本 fiberSideIdOfPane 逐字同规（测试逐字比对）；detOwnerOf 与 sidePaneKeyOf 的侧聊识别是同规的两份实现，改一处同改另一处。

## 2. 窗口与分栏归属（inject-main + overlay）
- 状态条以本窗口/分栏 SID 为准，匹配不到的新会话显示零值，不借全局最近会话；隔离键包括 `workspaceIdentity`，同 SID 不代表同服务器数据。
- 身份读取须校验协议、字段、SID、paneId 与节点存活；无桥/读不到身份且本窗无任何远端证据（`remote_evidence === false`）时按本地记录显示；有远端证据或泵绑定为远端时 fail-closed，不借同 SID 本地快照或其它 pane 远端数据。
- 身份不在本窗可信 workspace IPC 或与 tasks 矛盾时不放行远端；当前节点改变或撤销后迟到载荷丢弃。
- 桌面 JSON 请求中的 `scopes: []` 禁止回退旧单通道；旧 CLI 的 SID/逗号列表兼容不能扩大成桌面的身份推断。
- workspace 远端证据是窗口级：窗口任一远端连接即让无桥本地 pane 保持零值——此取舍勿移除。
- 宿主 3.16 起所有传输连接握手后统一升级为 `remote:server:<id>:<path>`；`remote:wsl:` 等前缀仅 legacy。
- 改身份归属逻辑须同核 overlay sessionFor 与泵 scope_bindings 两侧语义。

## 3. 远端目标（remote.* 配置）
- 远端 scope 必须有可靠当前身份，归属未知或歧义时不猜服务器。`remote.auto` 与 `remote.enabled` 独立，彻底关闭需两者都为 false；手动目标通过 `identity`/`identities` 绑定并覆盖同身份自动目标，标签不作身份。
- 各目标分别维护 today、错误、缓存与恢复：失败不借本地/其它目标总量，保留同身份最近成功快照并标记过期；null/error 不等于成功，也不应清空最近成功显示。统计链恢复不等于插件替宿主重连 SSH。
- 远端只需手工部署匹配的 `zusage.py`、Python 和数据库读取权限，通道必须免交互；不解密复用宿主密码/私钥口令，不自动部署或登录。远端支持限桌面 JSON 查询链；MCP、`/usage`、逐问速率不自动跨机。
- 本机 sshd 远端验收后删净免密通道：密钥、authorized_keys、known_hosts、手动 target。

## 4. 验证
- 远端夹具按真实宿主 `panes:{}` 形状构造并贯通采集→IPC→JSON 请求→推送→选数全链；用错 schema 的全绿不算验收。
- 「桥不生效」先查客户端是否刚升级、渲染进程是否换新（asar 是 rename 替换，运行中进程不重载）。
