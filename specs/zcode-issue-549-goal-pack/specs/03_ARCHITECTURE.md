# 03 · 技术架构、数据契约和防御式实现

## 3.1 架构与约束

目标仍是仓库的 Python 标准库 + 原生 JS + Electron CommonJS 注入架构；不引入 npm 前端项目、不修改 ZCode 原生数据库 schema、不 patch 官方项目业务逻辑。插件图标配置由可信主进程单一 owner 管理；各文档一个 renderer store，所有 surface adapter 同源。无需重做现有项目目录树；复用只读宿主投影与已验证身份，不调用宿主保存 API 改 icon 字段。

```text
宿主 project projection / verified DOM or fiber props (read-only)
       -> Identity resolver (host namespace + project id, fail closed)
       -> surface adapters (sidebar/editor/composer/management/menu)
       <-> renderer store / picker / settings (one per document)
       <-> existing trusted plugin request/reply bridge (fixed actions)
       <-> main authoritative store + transactional persistence
       -> fixed runtime/project-icons.json
```

当前仓库源码参考（先定位真实契约）：`src/overlay/05-project-open-folder.js`（菜单+project roots）、`00-boot-state-i18n.js`、`01-git-and-doc-tooltips.js`、`03-deterministic-turns-and-verbs.js`、`09-instance-settings-and-notes.js`、`12-instance-mount-and-boot.js`、`inject-main.cjs`、`runtime_lock.py`、`plugin-storage.cjs`。候选分片 `05-project-icon-{registry,store,picker,adapters,zz-boot}.js`（P1 管理可分片），实际名称和数量以构建序、现有约束及规模为准。确保顶层跨分片符号初始化顺序，独立于 spawnInstance；新分片不能引入不合规 `setInterval`，不可更改 status rotator 的契约来掩盖问题；处理构建器分片计数/闭包锚点等真实变化。新增独立分发文件须更新完整清单及包、安装、更新和解包测试；优先复用现有分发文件降低成本。主 Agent 负责 `VERSION` 代际台账、`overlay.js` 与副本生成，禁止直接手改生成文件。

## 3.2 身份解析契约（最高风险）

定义逻辑 Identity = `{ hostNamespace, projectId }`；hostNamespace 必须代表宿主已证实的身份域（包含必要的 profile/Host 标识，远程至少 Host/Membership 等足以区分实际目录投影），projectId 为真实宿主稳定不透明 ID。持久化键用确定性的无歧义编码（例如 JSON tuple），避免 `:` 拼接碰撞。不要把示例 `local:...` 当实际协议。验证字段类型、最大长度、空值、控制字符、prototype pollution 关键字与域合法性，禁止从显示名称/当前选中任务或路径字符串猜测；不要做 ID lower-case、trim、realpath 等会改变不透明身份的变换。

取证优先：稳定 data attribute + 归属上下文；宿主共享目录投影/明确 props；有限深度 React Fiber 的精确项目 props（仅在实际版本指纹确认，避免扫描整个树）；最后保持默认。`data-testid="virtual-project-row"`、`data-project-host`、`data-project-id`、`virtual-project-name`、`virtual-project-save`、`project-management-row`、`composer-project-menu` 是源码线索，不是直接确认的发行 DOM。若 Fiber 使用，要记录版本、props schema、最深上溯边界、宿主版本变化时的失败行为；不得调用 React 私有 setState、修改 props/store 或猴补宿主业务组件。无 Host 证据不能从 `data-project-id` 单独推断远程身份。当前 pane 活跃项目不可替代候选行身份。

P0 不支持身份不明确的路径映射写入。若目标宿主版本确实只能得到路径，先停在适配器不可用状态；允许在独立 spec 与测试证明同 Host 域内唯一、root 集合/主目录变更可迁移且多项目不碰撞后提供受控 legacy 方案，不得用首根当唯一键。Windows 大小写、UNC、长路径、符号链接、POSIX 路径、不同远端同 cwd 均只在路径兼容功能中处理，不对稳定 ID 作规范化。不得为获取身份写数据库、扫描任意文件系统或联网。

同名不同项目、同目录不同项目、多个 Host/不同 profile 同 projectId、多个 roots/根顺序、重命名/移动根、worktree、归档恢复原 ID vs 新 ID、虚拟列表 row A->B 必须有测试。编辑时保存目标 identity 和 picker generation，点击保存再确认当前绑定一致；如已换项目则取消旧提交，不自动重绑。软删除原 ID 的图标保留但不显示，恢复同 identity 再显示；新 ID 不继承。孤儿配置不得自动按“当前可见行”删除。P1 可显式清理孤儿，但需确知完整投影和用户确认。

## 3.3 配置文件（建议 v1，实施前在 spec 冻结）

配置文件从现有主进程实际 runtime 目录解析，固定文件名 `project-icons.json`，不硬编码 HOME、不跟随工作区路径、不使用 quota-secrets.json。示例为合成数据，最终字段由 Phase 0 证据确认：

```json
{
  "schemaVersion": 1,
  "revision": 3,
  "enabled": true,
  "entries": [
    {"hostNamespace": "fixture-local-profile", "projectId": "fixture-A", "icon": "lucide:activity", "entryRevision": 3},
    {"hostNamespace": "fixture-local-profile", "projectId": "fixture-B", "icon": "🧭", "entryRevision": 2}
  ],
  "recentIcons": ["lucide:activity", "🧭"]
}
```

- 仅持久化必要身份、图标、可选 P1 颜色、版本；不必保存真实项目名称/目录/连接凭据。`enabled` 可由现有 config transaction 持有；若采用独立文件持有，则该字段为唯一真值；不可两处同时写。上述 `recentIcons` 只在 P1 使用；默认配置等价于 enabled=true, entries=[]；不存在文件不强制创建，首次合法修改落盘。
- 条目用数组/Map 或 null-prototype 容器；序列化稳定且有重复键拒绝/去重的明确定义。数据上限建议 4096 条映射、1 MiB 文件、256/512 字符单身份字段（以实际宿主 ID 合理范围为准），单次请求有严格尺寸上限；测试极限、超限、空白、无效 schema、非法键、重复条目。超过上限拒绝新增而不是默默截断旧条目。只读取固定路径，不接受 renderer 传入文件名、路径、任意代码、写全量文件或 JSON merge patch。
- 读：缺失按空；语法损坏、截断、权限错误、不可识别未来 schema 时 fail closed，保留原件，标明不可用，不用默认空映射覆盖。部分无效条目只在安全、明确的规范化策略下显示默认；避免把丢失条目悄悄写掉。损坏文件的主动恢复必须由独立用户确认，不默认删除。未知未来版本不能降级覆写。旧插件不识别新文件不应受影响。
- 写：主进程单一队列 + 与同一运行目录多进程共享的经验证 OS 事务锁（复用项目安全锁机制，或采用有真实测试的等价机制）。只有同一个进程队列不足以应对多进程；在锁内重新读取最新有效文件、验证、合并本次单项操作、原子同目录写入/replace，验证临时文件/目录安全，防 symlink/path traversal，按项目权限规范保护。锁不能通过删锁文件解锁。限制重试/等待时间，失败保留旧文件。不要把不支持的 `runtime_lock.py update_config` 参数直接套到不同 JSON 文件；若扩展 helper，保持 Python 3.8、调用与清单一致性并加事务测试。
- 提交版本：全局 `revision` 单调递增，单项保存携带期望 entryRevision（无条目用明确 null/缺失状态；防删除再创建 ABA 可用基于全局 revision 的比较或独立 tombstone/变更版本，具体实现必须证实）。不相关项目写入可在最新快照上合并；同项目陈旧写入明确冲突，不吞改动。全部复位/禁用如采用批次操作必须条件校验快照 revision 和范围。只有持久化成功才更新内存、返回 ok、推送；内存更新/回执失败时恢复机制必须测试。
- 多窗口同步：沿用可信窗口枚举/桥推送；不能把其他 profile/远端/手机窗口当同一作用域。响应按 revision + store generation 去重，拒绝旧快照，重连补读；不要把项目图标数据挂进不必要的全量 usage 心跳或移动端 relay。窗口关闭、禁用、热更时取消订阅与过期请求。主进程版本不支持时禁用入口、保持原生，不通过 renderer localStorage 偷偷写第二份配置。
- 如果实际架构已有经验证适合跨窗口的同源配置存储，可在 spec 中选择更小实现，但必须满足上述单一真值、并发、耐久、权限、版本和回退门禁。若涉及冷文件，准确记录待重启，禁止伪称热生效。

## 3.4 IPC 及兼容契约（动作名为建议，按实际 bridge 冻结）

| action | payload | response |
|---|---|---|
| project-icons-read | requestId/协议能力 | ok + protocolVersion + enabled + revision + 有界快照（仅可信桌面） |
| project-icon-set | identity, icon, colorToken?, expectedEntryRevision, requestId | ok + committed revision/entry 或明确错误 |
| project-icon-reset | identity, expectedEntryRevision, requestId | ok + revision 或冲突/错误 |
| project-icons-enable | enabled:boolean, expectedRevision, requestId | ok + revision 或错误 |
| project-icons-reset-scope (P1) | 经确认 scope, expectedRevision, requestId | bounded transaction，成功数量准确 |

动作严格 allowlist、schema、受限响应，校验发送者为真实本地桌面可信窗口（参照 `trustedSender` 以及实际固定动作信任门，区分主 frame/外部网页/子窗口/远程控制），不暴露通用 eval/文件读写/SQL/RPC 调用。业务目标需来自已验证项目身份域；主进程若能安全获取可信目录投影则验证目标存在/归属，不能取得时明确只能修改独立有限映射且 renderer fail-closed，不宣称主进程已认证任意项目 ID。不得调用宿主项目保存/路径匹配来“校验”用户身份。非法类型、超长、未知 action、污染键、重复请求、禁用后写、过期 generation、跨 profile 访问等拒绝。错误码建议 unsupported, invalid, conflict, disabled, busy, corrupt, io_error；内部错误脱敏，避免打印 payload/真实路径。保存中迟到回复不得关闭不同项目 picker。

新 overlay + 旧 main：能力缺失不注册可写增强、无重复请求风暴；旧 overlay + 新 main：新状态字段可忽略、既有接口兼容；新新：完整工作；升级/回滚时不覆盖新 schema；无需因为旧 main 回执失败去修改真实 app.asar。兼容字段变更须检查移动端内嵌 overlay 构建路径并保证 desktop gate。

## 3.5 图标注册表与安全渲染

可独立维护静态图标 metadata（key、kind、中文/英文标签、关键词、分类、可信 SVG path/line/circle 等数据）；选择器、渲染、主进程验证使用同源定义或生成一致性检查，不复制漂移白名单。Lucide 仅允许严格 `lucide:` + kebab-case 且 key 在注册表；防 `__proto__`、`constructor` 等非 own key。渲染 SVG 通过 createElementNS 和受信任常量属性，或已审计的纯静态 markup；不得拼接用户输入到 innerHTML、style、on*、href、foreignObject 或动态 SVG。SVG path/attr 白名单，不含脚本、事件、外部资源或任意 CSS URL。Emoji 通过 textContent、单一已登记原始序列（包含 ZWJ/VS/keycap/肤色/旗帜测试），无需仅靠 Extended_Pictographic 正则；UTF-8/码点/字素/序列边界与长度可验证，禁止混杂普通文字、控制/Bidi/不可见攻击字符；对合法已登记 ZWJ/变体等勿误删。P1 颜色为有限 token 枚举，渲染从自有主题 token 映射；unknown 回退主题，主进程不接受未知 token。图标值无效/未知或无法渲染一律原生回退，不抛到宿主。

第三方资产来源核验（license、NOTICE、版本/commit/下载来源），不要直接复制 fork 的 TS/React 代码或整套资源；Lucide 取经核验的官方许可资源，仅构建精选本地子集，保留相应通知。Emoji 库与关键词若使用第三方 Unicode/CLDR 数据，核验相应条款；独立编辑关键词也记录来源/方式。THIRD_PARTY_NOTICES.md 及需要的分发位置按当前项目规则更新；无法核验则不引入该数据。没有运行时 CDN/遥测/新增外网请求。

## 3.6 DOM 适配与生命周期

每个 surface adapter 提供 detect/canBind/resolveIdentity/findNativeGlyph/apply/restore/dispose（名字可调整）；默认无能力、无 mapping 不触碰原生图标。只有实际已证实的 folder glyph 槽才增强，不以“第一个 svg”全局猜测；远程 status glyph 不是 folder slot。优先保留 React-owned 原生节点，用自有相邻/覆盖节点与可逆隐藏标记，精确保留原生节点原有样式/aria 及宿主后续更新；不要 replaceChild 导致 React 卸载 NotFoundError。真实宿主 re-render 若替换/更新节点，重新识别并安全移除旧增强；恢复原生时不盲目覆盖宿主后来设置的 style 或属性。使用 data-zusage-* 独立标记、WeakMap/WeakSet/有限 active set 按需追踪，记录签名 `(identity, value, color, native node, generation)`；同签名不写 DOM，row 复用需重算。缺失/变化不确定时 remove owned node、restore native、fail closed。

观察器仅针对已定位侧栏、管理列表、composer 容器及打开的 portal；body 直属 childList 仅用于 portal/根发现；不 observer 整个聊天树、不 subtree 全文档、不在 100ms live/rAF tracking/turn-stats 热路径增加扫描。用有限合批、dirty set、可见性门控、关闭时撤订阅；处理自身 DOM mutation 不自激。初始和容器替换、可见恢复、配置 commit、真实项目变化时对账；搜索渲染只在 picker open；隐藏时不运行不必要的工作，按当前 rules 可见性接口。选择器/popover 独立于现有 Tooltip 生命周期又遵循统一 modal/no-drag/焦点协议；不得用全局 stopPropagation 破坏宿主。事件监听、timer、observer、CSS 节点、IPC subscription、在途请求/回调必须登记 owner 并按 dispose/disable/window destroy 清理。全局 singleton 与 pane 实例分离；清理和重新挂载重复 10 次仍只有一份有效监听。

主进程加载/文件监听仅配置变化触发，避免每轮 token 更新重读图标文件；对存储大小、读取时间与事件数量测量。图标查找目标 O(1) map；变更只更新对应 identity 的已挂载节点，批量更新有界；首次扫描容器仅遍历可见项目行，picker 使用有界列表。100/500/1000 个合成项目压力测中关注已挂载/虚拟行数、回调、DOM 节点和渲染耗时。性能测试要求见 06，目标是无可测持续新增热路径成本，实际指标须有基线而不是编造。
