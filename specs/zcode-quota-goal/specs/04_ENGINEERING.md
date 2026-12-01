# 工程实现与兼容策略

以下按公开插件架构提出改动地图。实际 checkout 为准，不能为了遵守示例而新增重复模块。先读规则、现有实现和测试，再由 G2 冻结具体路径。

| 现有区域 | 实施建议 |
|---|---|
| `zusage.py` / 现有统计库 | 复用 host resolver、SQLite 读连接、时间/身份查询、会话元数据；新增按需 quota detail action、SQL 聚合/分页与分类注册表（可提取独立 Python 模块，纳入同步清单）；不改既有 `--current`、CLI/MCP stdout、旧 tools 统计定义。 |
| `src/quota/*.cjs` | 扩展现有 provider 适配和调度（先判断宿主服务是否可安全复用），独立工具/MCP 类型；可信 auth/域/TTL/冻结不变，历史按需、缓存独立；新增 snapshot 成功钩子或复用已有存储层。 |
| `inject-main.cjs` | 仅在没有现成受控 action 时最小扩展白名单、schema、reply 路由、generation/owner；该文件可能是冷文件，先按规则评估。 |
| `src/overlay/*.js` | 按职责加入独立 quota-detail 分片，调用现有上下文增强挂点、i18n、设置和 dispose；不直接编辑生成文件；避免在初始化未完成时同步首调触发未赋值函数。 |
| `scripts/build_overlay.py` / `scripts/build_quota.py` / `sync_plugin.py` | 依现有生成/分发清单构建并同步，新增文件时核对真实入口和每个副本；只在相关链修改。 |
| `tests/` / `specs/` / `docs/` | 行为级单测、schema fixtures、兼容、E2E、使用说明、统计口径与 privacy；不提交实机数据库/日志。 |

## 1. 接入优先级

A. 当前宿主存在官方明确允许的 UI 插槽/typed service action，满足 scope/数据需要：复用。B. 现有插件已有运行 bridge、上下文增强和额度客户端：扩展它们；这是当前公开项目的首选可行路径，仍需实机验证。C. 新适配器仅在 A/B 不满足时按已有同域授权模式、已确认的只读契约增加。若无安全可信能力，显式不可用；不为此修改 asar、创建任意 IPC/eval/SQL、全局 monkey patch 或绕过官方 SDK 限制。

UI 挂载必须幂等，在原生 Popover 被重建、分栏切换、语言切换时重新识别。共用已有 mutation/reapply/监听预算；不每帧扫描 DOM，不解析不可信 HTML，不插入未转义会话/工具字符串；优先 textContent 或项目可信 escape。详情壳独立挂载、带代际标记和 no-drag，dispose 取消请求、卸载节点、恢复焦点/监听。宿主 re-render 不重复绑定，原生面板关闭不销毁详情；真正 owner/scope 变更则安全关闭或显式切换。热更后清理旧壳/缓存/所有注册 action 和 timer；用户禁用立即移除入口。

## 2. 主桥与能力门控

- 统一使用现有受控协议和 sender validation、window/pane/workspace/session owner guard。建议新增一组只读 action（概念名 quotaDetails.capabilities, summary, history, records, ranking, compare, snapshots）和受限 snapshot preferences/clear/export（仅自己的 store）。名称最终按当前 RPC 习惯；不要新建不受控 HTTP 服务/任意查询端口。Renderer 提交枚举和范围，不可提交 URL、SQL、headers、凭据、任意文件路径/命令。schema 校验长度/limit/date/scope/排序，主进程从可信 owner 解析身份，不信 renderer 提供的 scope。
- 请求身份：windowId/pane/scope/instance generation + requestId + account epoch + filterSignature；响应携带相同 token。关闭 dialog、切 tab/filter、scope/账号切换、window dispose、热更都取消或丢弃 stale。所有本机明细响应只返请求 owner，不进常规全局 snapshot、日志、CLI/MCP、remote relay。跨账号不可复用 history/summary/snapshot。账户不能仅凭 providerFamily/个人标签识别；scopeKey 必须稳定、非凭据、与已验证账号材料绑定。无法稳定区分账号时仅当前会话内临时快照，不落持久账户历史。
- 旧 bridge unknown action: 禁用/降级新功能，旧快照保持原样；旧 renderer 忽略新 optional fields。WorkBuddy / Web / SSH / mobile 默认不扩展敏感历史；只有实际证明安全身份和路径后逐步启用（不本轮强行开通）。共享 overlay 内加真实 capability/host guard，不仅检测 DOM 类名。远端不能偷读本地 DB 作远端会话明细，当前设备统计明确设备 scope，用户无意跨 workspace 不展示敏感记录。
- 现有 quota 系统停止/源禁用时，新详情不得旁路联网；本机查询是否允许按独立开关。禁止暴露 auth header values、secret 文件、raw error body；错误分类和有限安全提示即可。

## 3. 数据访问与性能

1. 以 DB 层 `GROUP BY`, `COUNT`, 有界查询、参数化条件实现 summary、distribution、ranking；完整汇总独立于当前页或 topN，分页游标稳定 `(timestamp,id)`，不要读取整表到 renderer 排序。若 timestamp expression 导致全表扫，评估已有索引和可拆分查询，不能写宿主 schema。分页/聚合在 worker/现有 Python 常驻服务中执行，主进程无同步大 IO；低超时、取消、缓存、最大 page/export 行数、只取列、查询计划（EXPLAIN QUERY PLAN）与性能采样。避免每次 UI hover 查询或向 renderer 定时广播整个历史。
2. 已有 quota TTL/singleflight/retreat/auth freeze 作为唯一调度源；历史不同 scope/filter 独立缓存并限制并发，单飞合并相同范围。显式刷新也遵守不可绕过的 429 retry-after/安全策略（现有 force 语义需审计，不能擅自加新旁路）；窗口隐藏/关闭不启动第二套轮询。保留同 scope 最近成功但标 stale。快照持久化使用原子事务/锁，限定数据大小、保留周期、并发不重复写、降级旧版本。只写插件自己的 store。
3. 性能目标为提案：无额外后台轮询/DB 查询（入口未打开且快照仅复用现有响应时），同 scope 同 query 至多一条 in-flight；100k 合成记录测试中默认首屏有界 20 行，p95 本地分页/聚合建议 <500ms（按测试机器记录实际），renderer 交互 p95 <100ms，无明显布局抖动。测量前后 CPU、内存、查询次数、请求数、p50/p95、运行数据规模；无实测不承诺百分比收益。若基线达不到目标，记录原因和有界降级方案，不能改宿主 DB 索引。

## 4. 安全、持久化、文档

- 账号/设备数据在本机保存，不上传到分析服务。最小字段、稳定脱敏 scope ID、数据导出手动、CSV 公式转义（= + - @、前导空白/控制字符）、避免目录穿越，限制导出体积；不要包含 prompt/result/raw errorMessage、凭据和绝对路径。快照清理只针对当前账号/明确范围，使用既有确认 UI（如 `zuConfirm`），不可删除 tool_usage。
- 复用项目配置事务/监听、默认值读取与迁移，设置 UI 与真正行为一致。保持原先默认 quota source、颜色档位、压缩、上下文、其他统计和速度不变。依赖尽量零增量（Python stdlib + native JS/CJS）；新增依赖需必要性和许可核验。
- 提供 docs/spec 对每种数据源、范围、分类、计费未验证、历史覆盖、重置、查询安全、平台支持、禁用/清理/回滚说明。若本轮发现可复用宿主约束/踩坑，按项目规则增量记录在 rules/AGENTS.md/docs，不堆重复经验。

## 5. 构建、运行与回滚

按当前项目规则执行 Python/Node 语法检查、测试、`scripts/build_overlay.py`/`scripts/build_quota.py`、`sync_plugin.py` 和真实存在的 manifest 验证参数（当前公开规则提示 `--verify-manifests`，执行前确认）。检查生成文件 hash/构建确定性和各副本、同步 diff 仅本轮；不要将单文件产物手动打补丁。保持插件 manifest/发布渠道身份，不强制升版本或发版。运行目录与源码/副本分别比对，先备份受影响热文件、保护运行热修和用户修改，按项目允许方式原子部署，检查实际 loader generation/日志/请求行为证明生效。`inject-main.cjs` 等冷变更须标「待完整重启」，不得模拟热生效。回滚：关闭功能/恢复本次备份、恢复配置新增字段而保留用户其他设置；不得删宿主 DB 或还原整个 git 工作树。必要时保持原有功能并禁用新入口。
