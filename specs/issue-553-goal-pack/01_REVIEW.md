# 二次审查记录 / 设计修订

## 证据基线

- Issue #553（开放，提交 2026-11-30；原始参考 commit `8ee81a0aeb0a42643a822c01b1bd241f5ab9b8d8`）。维护者回复“good idea，下一版支持上”。
- 初次审查读取到 main 树 SHA `372d5a48f8fdf63cf875ca98f921a530ac9fd3ad`；第二次按 main 读取关键文件，未将所有后续读取锁定到同一 SHA。路径行号是定位提示，不是永久契约。
- 本次只读 GitHub 源码与文档，未执行目标仓库测试、未访问用户本地宿主、未修改 repo、未核验实际安装包。Agent 必须重新获取 base SHA 并验证。

## 已见证据与问题

| ID | 等级 | 源码证据 / 风险 | 强制处置 |
|---|---|---|---|
| R01 | P0 | `specs/prompt-enhance.md` 仍规定只发送草稿 | 先更新规格：显式 opt-in、可见范围、默认关闭、供应商授权。旧用户行为不变 |
| R02 | P0 | `src/overlay/02-store-bridge-and-speed-v2.js` 的 `zuTryBindStore` 在带 want 时先匹配 `__base__`，其他既有路径可能按 SID 取首个命中；统计归属口径不能直接外发 | 新采集路径验证 pane/sid/规范化 scope/remote/store 唯一归属，不改变既有统计回退；远端未知拒绝 |
| R03 | P0 | `src/overlay/08-instance-bridge-and-subrate.js` `handleSnapshot` 存有 2/4/8 秒缓存与深拷贝成本记录；`rows.window` 可能窗口化 | 点击时获取一致且当前的证据；只允许证明新鲜的缓存或一次有界读取，不按统计快照猜历史；禁止新增轮询/全局扫描 |
| R04 | P0 | `src/overlay/11-instance-toolbar-chips.js` `onEnhanceClick` 现在同步读取草稿后才发 IPC；增加异步采集会出现 R1/R2、取消、draft 晋升、换代竞态 | 采集开始即冻结代际与身份，所有 await 后复验，回填闸保持不变 |
| R05 | P0 | `src/puller/03-prompt-enhance-and-exports.cjs` 有 BigModel `zcode.z.ai` -> `open.bigmodel.cn` 的 401/path 双路由降级，以及实际凭据/地址解析路径 | 按实际 `buildRequest` 目的地对每条网络腿做门控；已授权双腿可用，未授权腿禁止；草稿路径的原有降级语义不被破坏 |
| R06 | P0 | 同文件 `runAttempts` 对上游响应正文 `maskSecrets` 后保留 `detail`；`inject-main.cjs` catch 使用 `e.message` | 历史请求错误正文可能原样回显历史，单纯遮 key 不够。上下文路径所有错误/log/diagnostics 仅固定码与安全元数据，不泄漏正文/凭据 |
| R07 | P0 | 当前 `enhanceProviderVersion:1`、`capability:1`；主/渲染/puller 可热更错位 | 增量协商 context 专属 capability，不覆盖现有 version 语义；请求必须获真实使用元数据，旧端绝不能假成功 |
| R08 | P0 | `src/overlay/09-instance-settings-and-notes.js` 的 `epTestStart` 与聊天共用 `prompt-enhance*` 动作，测试可传 form | 明确 source；测试和旧消息无上下文；主进程对 test/form 携带 context 拒绝，不能因当前聊天可读而自动采集 |
| R09 | P0 | 现有 `enhanceMentionPlan`/`enhanceMentionBuild` 依赖 `⟦N:...⟧` 和原结构快照 | 历史的占位符不能作为当前引用；历史可读引用不带 URI/数据；不更改当前草稿回填规则与重复引用行为 |
| R10 | P1 | 当前 `ENHANCE_DRAFT_MAX=20000`，`ENHANCE_MAX_TOKENS=2048`；三协议请求单 user content | 分开历史预算和草稿预算，验证最终字节；容量未知保守；现有输出完整性判断、语言、引用规则不回退 |
| R11 | P1 | `inject-main.cjs` 的 enhance history 白名单现有原/增强文本、usage、时长 | 新字段只允许受限元数据；旧记录标未知；保存历史关闭遵循旧语义；不持久化原始上下文 |
| R12 | P0 | `.zcode/rules/bridge-remote.md` 明确桥代际、hash、唯一锚点、遗留代原字节 | 优先复用现有桥；确需扩展时验证并升级代际，兼容静态与动态桥、移除与安装，严禁直接修改用户 app.asar |
| R13 | P0 | `.zcode/rules/tests.md` 记录过测试子进程孤儿导致 408GiB 内存问题 | 全量必须守卫；潜在挂死单测也用 `check_all.py --guard`；不单杀 runner、不并行多个全量 |
| R14 | P0 | `.zcode/rules/repo-workflow.md` 约束 worktree、远程拓扑、显式 add、PR `Refs`、授权 | 单独 worktree、显式提交、取最新远端、不得自动合并/关 issue/发版；远端写操作回读 |
| R15 | P1 | 主进程冷文件、分片产物及副本同步、版本台账 | 只改源分片/根正本，单一集成者 sync；不以热更 `__zusageGen` 代替冷文件加载证明 |

## 推荐范围与非目标

P0：安全数据源、消息角色过滤、轮次预算、提示词构建、端到端协议、配置授权、取消/回填、全部强制测试。P1：设置/工具提示/历史元数据、中英/主题/窄屏、文档与真机。单次上下文预览/手动选择历史/智能检索/自动总结留后续，不加入本次，失败时不借其他数据补全。

参考入口：
- https://github.com/ByteRax/zcode-token-usage-statusbar/issues/553
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/AGENTS.md
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/specs/prompt-enhance.md
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/src/overlay/11-instance-toolbar-chips.js
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/src/puller/03-prompt-enhance-and-exports.cjs
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/.zcode/rules/tests.md
