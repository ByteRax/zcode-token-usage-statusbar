# 移动端远程控制页面的油猴脚本构建链

本规格服从 [远控页面复用桌面状态条](mobile-unified-overlay.md)。油猴脚本在远控页面运行完整的桌面 overlay，不再维护 chips 条、独立设置、图标或 CSS 子集。`src/mobile/` 仅负责传输、校验、偏好握手与诊断。

构建产物**不进 `main`**：两份脚本随正式 Release 作为资产分发，仓库只在发版时构建并上传。

## 文件与构建

| 文件 | 职责 |
|---|---|
| `src/mobile/00-meta.js` | UserScript 元数据（`@version`、`@downloadURL`、`@updateURL`） |
| `src/mobile/10-relay.js` | 代际清理、旧偏好迁移、RPC 解码、统计 |
| `src/mobile/20-overlay-loader.js` | socket 隔离的分片/顺序/握手、受限快照校验、嵌入 overlay 激活与接口适配 |
| `src/mobile/30-ws-hook.js` | 透明 WebSocket 包装、已有 `__zmWSList` 补挂、连接诊断脱敏 |
| `src/mobile/40-fallback-ui.js` | 仅调试面板、启动和 dispose；文件名保留，已无 fallback UI |
| `scripts/build_mobile_userscript.py` | 拼接油猴脚本分片，将 `build_overlay.assemble_bytes` 的完整输出编码为 JS 字符串嵌入，生成正式/调试两份产物 |
| `zusage-mobile.user.js` / `zusage-mobile.debug.user.js` | 正式/调试构建产物，**不入库**（`.gitignore`），不进插件 ZIP 与稳定运行目录 |

- 构建器默认输出到仓库根的 `dist/`（已忽略），`--out-dir <目录>` 指定其它输出目录；不再写项目根目录的两份同名文件。
- `--check [--out-dir <目录>]` 只读核对指定目录里两份产物与当前源码逐字节一致；不写文件。
- 两份产物保留各自 `@name`；各自的 `@downloadURL`、`@updateURL` 指向**最新正式 Release 的同名资产**：
  - 正式版 `https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/zusage-mobile.user.js`
  - 调试版 `https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/zusage-mobile.debug.user.js`
  - 调试版更新不会变成正式版。正式版与调试版共享 `@version`，版本号独立于桌面插件。脚本管理器按其设置检查并确认更新，不由桌面插件静默安装。

## 安装与同步

- 用户从最新正式 Release 的资产安装：README、插件 README 和用户指南提供上述可点击入口，不要求用户寻找插件缓存或本机源码。安装文档提醒使用支持当前中继协议的桌面插件。⚙「移动端远程控制」分区的「正式版脚本链接」与正式版地址逐字一致——它们是三处独立字面量（构建器 `RELEASE_URL`、`src/mobile/00-meta.js`、06 分片的输入框），由 `tests/test_mobile_userscript_build.py` 的交叉断言守住不漂移。
- 日常功能提交（包括改 `src/overlay/`）只同步适用的桌面产物和插件副本，**不构建、不暂存任何油猴产物**，也不升 `@version`。`sync_plugin.py` 和它的 `--check` 均不处理油猴脚本。日常接收端回归在内存或临时目录用当前源码构建，不需要发布快照。
- 每次正式发布桌面插件新版本时：递增 `@version`（新版本必须高于上一正式 tag 的脚本版本），`release_tool.py publish` **自动构建**两份产物并上传；版本源（`src/mobile/00-meta.js`）随 `release: vX.Y.Z` 提交。产物本身不提交。
- 油猴脚本不加入 `sync_plugin.py` 的 `FILES`、运行清单或插件包白名单；`release_unpack.py` 的文件集不变。

构建必须直接使用桌面构建函数（包含 VERSION 台账折叠），不能读可能滞后的根 `overlay.js`，也不能在运行时 fetch CDN。嵌入字符串经 JSON 解码还原后必须与桌面输出逐字节一致。旧桌面 `zm-*` 提取锚点已随 v378 清理删除；当前构建只依赖完整 overlay 输出，不得重新引入锚点提取路径。

油猴脚本分片按 `[0-9][0-9]-*.js` 字典序拼接。杂名、空分片、非法 UTF-8、嵌入/调试占位符缺失或重复必须报错。先完成两变体组装再写产物。`--check` 只读核对两份产物。正式版沿用 `00-meta.js` 的 `@description`，调试版替换元数据头唯一的该字段，缺失或重复时构建失败。两版各用自己的 `@name`。正式版不创建调试 DOM/CSS 或调试按钮，调试版默认显示面板。

## 发布资产

正式 Release 恰含 4 份资产：插件 ZIP、`release-manifest.json`、`zusage-mobile.user.js`、`zusage-mobile.debug.user.js`。

- `release_tool.py publish`：构建产物到发布目录，`gh release create --draft` 只建草稿，4 份资产经 `gh release upload` 上传，草稿校验通过后 `gh release edit --draft=false` 转正；草稿回读断言资产集合恰为这 4 个名字（缺一或多一都不转正），并逐一下载比对字节。GitCode 镜像（`--gitcode-repo`）上传并回读同样的 4 份。
- 构建发生在 preflight 之前：构建失败时不发任何 `gh` 请求。preflight 额外要求构建输入已提交——`scripts/build_mobile_userscript.py`、`scripts/build_overlay.py` 与 `src/mobile/` 须与 HEAD 逐字节一致，`src/overlay/` 不得有未提交或未跟踪改动；产物改为发布时现建，不约束输入就会把未提交的源码发出去。preflight 还用仓库自己的 `build_overlay.assemble_bytes` 现场拼接分片，要求结果与两份 `overlay.js`（根目录与插件副本，即 ZIP 实际装的那份）逐字节一致——分片已提交但漏跑 `sync_plugin.py` 时，内嵌的 overlay 会与 ZIP 里的不一致，此时报 `overlay.js does not match the assembled src/overlay shards; run sync_plugin.py and commit`。
- `--dry-run` 同样构建：两份产物落在 `--manifest` 所在目录，预演对文件系统不再只读（仅此两份）。发布计划 JSON 带一个 `userscripts` 键（两份产物的绝对路径）。
- 更新器（`plugin-release.cjs`）按**精确文件名**挑选 ZIP 与清单，多出的资产不影响校验；有单测锁定「4 资产 Release 可被更新器接受」。
- `scripts/check_all.py` 不再对项目根的两份产物做语法检查，改为：在临时目录按当前源码构建，对构建结果跑 `node --check`，并跑一次 `--check`。
- `releases/latest/download/...` 只在包含脚本资产的 Release 发布之后才可下载；合并本改动到下一次正式发版之间，旧 Raw 地址与新的 Release 地址都不可用。**已安装旧脚本的用户不会自动迁移**：旧脚本的 `@updateURL` 是 Raw `main` 地址，移出后 404，需要从 Release 地址手动重装一次（设置页链接与文档是入口）。不带 `--prerelease` 的截图 Release 会顶掉 `releases/latest`，同样会打断这两个地址。

## 接收端契约

- 激活嵌入代码前设置 `window.__zusageMobileMode = true`。没有数据也激活桌面 overlay，调用空 `session`/`recent` 与 `mobile.state="waiting"`；不建立另一条状态栏。
- 有效帧必须满足 `zm=1`、`scopeKind ∈ {local,remote}`、`target.taskId=mine`、受限非空 `binding`。`snap.session.sid` 与 `snap.recent` 的唯一目标行 SID 必须同时等于目标。快照里的 `mine` 如有也须相等。
- 递归拒绝非空 `workspace_identity`/`workspaceIdentity` 与 `remote_target`/`remoteTarget`。远端数值快照允许 `remote=true`，远端目标行必须标记 `remote=true`。`today` 直接使用生产者给出的目标所属数据，不从浏览器或其它帧补算。
- 每个有效快照调用 `__zusageUpdate({...snap,mine:taskId,mobile:{taskId,binding,scopeKind,state:body.state||"ready"}})`，不修改原快照对象。
- `unavailable` 帧须有同样的目标绑定且无 `snap`/`chips`/`bySession`，向桌面接口发送空 `session`/`recent` 与 unavailable 状态，及时丢弃旧目标数字。
- 旧 chips-only 或 bySession 帧不转成假统计，只向同一接口发送空数据和 `state="upgrade"`。能力公告不替换数据、不刷新有效数据时间、不推进数据序号。
- URL 的 `sid` 是设备 SID，不参与聊天目标选择。

## 顺序、握手与生命周期

- 分片按 socket、bridge、seq 隔离；旧序号、重复帧、切换后才完成的旧分片不能恢复旧数据。残片超过 60 秒清理，关闭连接立即清理。
- 配置只在同一 socket 收到有效 `zuUpCap>=2` 后发送；能力 45 秒过期。gen/ack、30 秒重试与偏好变化均按连接独立维护，断开或重新注入不能继承能力。
- 旧 `zusageMobilePrefs` 的 show/theme/just 只在对应 `zusage3.*` 键缺失时迁移。读取/上行桌面同名偏好，UI 只由桌面设置写入。
- 重新注入先调用前代 `__zmDispose`；移除本代 DOM、计时器、DOM/socket 监听与自有构造器包装，不关闭宿主 socket。保留并复用已有 `__zmWSList` 中仍存活的连接，重新握手。
- pagehide 释放本代消费者；bfcache pageshow 重新启动本代消费者，不重复包装或监听。显式 dispose 后不恢复。
- 绝不自动刷新页面。捕获不到连接时，控制台和调试面板提示手动刷新。调试 URL 仅保留协议、host 和 pathname，去除 userinfo/query/fragment，解析失败不回显原文。

## 验收

| 场景 | 期望与验证 |
|---|---|
| 产物不入库 | `git ls-files 'zusage-mobile*.user.js'` 为空；`.gitignore` 含两份产物与 `dist/` |
| 日常修改桌面浮层 | 普通同步重建桌面产物，普通 `--check` 通过；仓库根不出现 `.user.js` |
| 构建到指定目录 | 默认落 `dist/`；`--out-dir` 落指定目录；两份产物逐字节内嵌本次 `assemble_bytes`；元数据头两个地址为 Release 资产地址 |
| `--check` | 对刚构建的目录通过；手改产物后 `--check` 必须失败且不写文件 |
| 发布资产 | 发布预演的上传命令带 4 份资产；草稿回读断言 4 个文件名；缺任一份即拒绝发布；GitCode 段同样上传并回读 4 份 |
| 更新器兼容 | 4 资产 Release 的校验与安装通过；多出的资产名不参与 ZIP/清单匹配 |
| `check_all` | 临时目录构建 + 语法检查 + `--check` 通过；不在仓库根留产物 |
| 不带任何数据启动 | VM 行为测试确认 overlay 已激活、先启 mobile mode、收到 waiting，页面只挂载桌面 overlay 的 DOM |
| 本地→远端→不可用→恢复 | 始终复用同一 overlay 实例；接口只收到该目标专属快照或空态 |
| 目标不符、混入真实身份、缺绑定 | 不调用统计更新；有效零值照常透传 |
| 旧 chips-only、能力公告 | chips 只触发 upgrade；公告只更新同 socket 握手 |
| 乱序、迟到分片、跨 socket | 不回退目标，分片不混合，能力不共享 |
| 重复注入、dispose、pagehide | 消费者/计时器清理；新代补挂已有连接且不复用能力 |
| 正式/调试、连接 URL | 正式无调试 DOM/CSS，调试 URL 无敏感尾部，无 location.reload |

自动化运行 `node --test tests/mobile-userscript*.test.cjs` 与 `python3 -B -m unittest tests/test_mobile_userscript_build.py`，均在临时目录构建。UI 挂载、设置、tooltip 的真实 Chrome 验收由集成任务负责，VM 不代替实机视觉证据。
