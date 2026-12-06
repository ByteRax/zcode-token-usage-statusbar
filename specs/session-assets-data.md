# 会话资源中心 · 数据分册（Phase 1）

> **状态：P1 实现、待门禁。** 本文是 [总纲](session-assets.md) 在数据层的分册：范围登记、FilePart 归类、去重、keyset 分页、
> artifact 解析、内容读取与常驻 worker 的进程间协议。与总纲冲突时以总纲为准；与源码、测试冲突时以源码为准并回写本文。
> 本文对总纲做了补充（均已回写总纲）：错误码增加 `invalid_input`（§8）；Asset 投影增加 `source`、AssetReference 增加
> `availabilityReason?`（§6）；游标绑定筛选、排序与代际而不绑修订号（§6）；成员数上限之外另有成帧字节上限（§4）。
> 宿主事实与锚点见 [宿主事实](session-assets-host-facts.md) §6、§7、§9。
>
> 实现是单文件 `plugins/zcode-token-usage-statusbar/assets_query.py`（标准库，Python 3.8+，插件目录直跑，不进运行目录，
> SA-10 / SA-13）。阶段证据、实测计数与审查台账按 [RaxBox Foundation](raxbox-foundation.md) ADR-0003 留在仓库外；
> 本文只写契约与规则，不写计数。

## 1. 职责与边界

- **输入**只有一种：扩展进程给出的**已授权成员会话清单**（权威校验在扩展进程，总纲 §4）。本层不做项目归属判断，不接收路径、
  SQL、URL 或会话 id 之外的标识。
- **读**：本地 CLI 库 `part` 中 `type = "file"` 的行、这些行所属的 `message` 行，以及 `session` 表的父子、删除、远端与清理标记。
  不读 `model_usage`（「无 token 会话」照样有资源），不读其它表，不读消息正文与其它 part，不扫描项目目录。
- **产出**：Asset / AssetReference 投影（不含路径）、有界的内容字节，以及只给扩展进程的定位符（§6）。
- **不做**：授权、归档权威（都来自成员清单）、页面渲染、文件动作执行（主进程，SA-08）、定时器（推进由请求驱动，§2）。

## 2. 进程形态与生命周期

- `python assets_query.py serve`：stdin 每行一个 JSON 请求，stdout 每行一个 JSON 应答，严格串行、单线程。分帧只认 LF
  （CRLF 行尾照样是一帧，单独的 CR 不是分帧符）。其它参数一律拒绝（用法提示、退出码 2）。stdin 读到 EOF 即退出 0。
  标准输入读不出或标准输出写不进（对端已退出、流已关闭）时没有可继续的会话：写一行
  `unavailable/stdin_unreadable` 或 `unavailable/stdout_unwritable` 诊断（`type` 只记异常类名）后同样退出 0，
  不让 traceback 落到 stderr。stderr 是尽力的诊断出口：它本身写不出（对端已关掉这条管道、流已关闭）时诊断行丢弃，
  不影响请求的应答。
- stderr 每个失败请求写一行脱敏诊断 `{"op": <登记过的 op 名或 null>, "code": <错误码>, "reason": <静态标记>, "type": <异常类型名或 null>}`，
  成功请求不写；不写路径、标题、内容，未知 op 的原文也不写（它是对端给的任意文本）。三条流钉 UTF-8；出站两条流（应答与诊断）行尾恒为 LF——Windows 文本模式会把 `\n`
  翻成 `\r\n`，两条流都是按行分帧的 JSON。
- 启动、空闲退出、停用终止都由扩展进程负责（它是父进程，持有句柄）；worker 不自设定时器，不写任何文件。
- 导入期零副作用：不打开数据库、不读 artifact 目录。首个 `open_scope` 才解析库路径、artifact 根并打开连接。
- **推进由请求驱动**：worker 没有定时器，索引在请求到达时分片推进（§5.2）。扩展进程在 `progress.state` 变成 `complete`
  之前自行按节拍发 `snapshot` 推进，建完再经 `view.notify` 通知页面（总纲 §6：页面不自行轮询）。
- 每个需要访问数据库的请求**各开一条短连接**（打开 → 干活 → 关闭），请求之间不持有读事务。连接一律经
  `zusage._open_ro_strict`（只读 URI + `PRAGMA query_only = ON` + 打开前存在性预检，无普通连接回落；宿主事实 §9），
  库路径经 `zusage.zcode_db_path()`（配置显式覆盖叠在三端镜像的默认解析之上，总纲 §9）。本层不为此改 `zusage.py`。

## 3. 进程间协议（扩展进程 ↔ worker）

请求 `{"id": <整数 ≥ 1>, "op": "<名>", …}`，应答 `{"id": <同一个>, "ok": true, …}` 或
`{"id": <同一个或 null>, "ok": false, "error": {"code": "<错误码>", "reason": "<静态短标记>"}}`。

- **帧上限按 op 分，按字节计**（不含行尾换行）：`open_scope` ≤ 8 MiB——成员清单随成员数线性增长，通用上限只够几百个成员；
  其余请求 ≤ 64 KiB（它们的字段都很短）。worker 直接读二进制流（不经按字符计的文本层），单次读入与累计保留都不超过
  上限 + 1 **字节**：超过 8 MiB 的行读入到上限 + 1 字节即判超长（恰好超一个字节的行会整行读入），其余部分按块读到
  行尾丢弃、不保留；帧字节拼接后按 UTF-8 解码一次，非法字节替换成 U+FFFD。
  超长 → `invalid_input/request_too_large`（`id` 为 null：此时不解析）。解析不出 JSON 的帧 → `invalid_input/invalid_json`
  （超过 64 KiB 的按超长拒绝）。畸形帧不带崩进程。
- 解析成功但不是对象 → `invalid_input/not_object`；`id` 不是正整数 → `invalid_input/bad_id`（`id` 为 null）；
  未知 `op`、出现未列出的键、缺必填键、类型不符 → `invalid_input`。未预料的异常 → `unavailable/internal_error`，
  原始文本不外传（可能含路径），stderr 只记异常类型名。
- 除 `ping` 外都要求已登记范围（否则 `scope_unbound/no_scope`），都带 `generation`：不是 1 ～ 2^31−1 的整数 →
  `invalid_input/bad_generation`；与当前代际不等 → `stale_generation/generation_mismatch`。
- 错误码取总纲 §8 的集合；`reason` 只能是本文列出的静态标记。**失败态不折成 0**：任何错误都不会变成 `ready` 加空列表。
- 应答里不出现文件系统路径、artifact URI、SQL。`locator` 是唯一返回路径的应答，只给扩展进程，不进页面。

| op | 入参（除列出的键外一律拒绝） | 出参 |
|---|---|---|
| `ping` | 无 | `v`（协议版本）、`py`（解释器主次版本） |
| `open_scope` | `generation`、`scope`、`sessions` | 同 `snapshot` |
| `snapshot` | `generation` | `status`、`scope`（仅 `kind` 与成员数）、`progress`、`revision`、`counts`、`diagnostics`、`refreshing` |
| `list` | `generation`、`filter?`、`sort?`、`cursor?`、`limit?` | `items`、`nextCursor`、`filteredCount`、`counts`、`complete`、`progress`、`revision` |
| `sessions` | `generation`、`cursor?`、`limit?` | `items`、`nextCursor`、`complete` |
| `detail` | `generation`、`assetId` | `asset` |
| `references` | `generation`、`assetId`、`cursor?`、`limit?` | `items`、`nextCursor` |
| `content` | `generation`、`assetId`、`mode` | §7 |
| `check_reference` | `generation`、`refId` | `exists`、`sizeBytes?`、`changed` |
| `locator` | `generation`、`assetId` | §6 |

`invalid_input` 之外的错误码与它们的 `reason`：

| 错误码 | `reason` |
|---|---|
| `scope_unbound` | `no_scope` |
| `scope_mismatch` | `scope_changed` |
| `stale_generation` | `generation_mismatch`、`unknown_asset`、`unknown_reference`（ID 在当前代际解析不到） |
| `remote_unsupported` | `not_local_host`、`remote_member` |
| `schema_unsupported` | `missing_table`、`missing_column` |
| `unavailable` | `database_not_found`、`database_locked`、`database_error`、`io_error`、`internal_error`、`not_authorized`、`part_unavailable`、`no_copy`、`no_embedded_preview`、`reference_only`、`read_failed`、`placeholder`、`invalid_data_url`、`invalid_uri`、`no_artifact_root`、`ambiguous_entry`、`not_regular_file`、`changed`、`relative_path`、`unc_path`、`device_path`、`unresolvable_path` |
| `denied` | §7.3 的拒绝标记、`outside_root` |
| `artifact_missing` | `artifact_missing`、`session_mismatch` |
| `local_missing` | `local_missing` |
| `too_large` | `too_large` |
| `unsupported_mime` | `mime_mismatch`、`not_image`、`not_text`、`unknown_image_format`、`invalid_dimensions` |

## 4. 范围登记（`open_scope`）

入参形状：

```json
{"op": "open_scope", "generation": 7,
 "scope": {"kind": "project", "host": "zcode", "hostId": "local", "projectId": "<宿主项目 id>"},
 "sessions": [{"sessionId": "sess_…", "title": "<会话标题>", "archived": false, "status": "idle", "updatedAt": 1790000000000}]}
```

- 会话范围：`scope.kind = "session"`，必带 `sessionId` 与 `workspaceKey`；`sessions` 恰好一条且 `sessionId` 等于 `scope.sessionId`。
  `workspaceKey` 只参与范围相等比较（刷新判定），不用于任何路径解析。
- 校验（任一不满足即整条拒绝，状态不变）：
  - `generation` 是 1 ～ 2^31−1 的整数；`scope` 是对象、键不超出 `kind` / `host` / `hostId` / `projectId` / `sessionId` /
    `workspaceKey`；`host = "zcode"` 且 `hostId = "local"`（否则 `remote_unsupported/not_local_host`）；`projectId`、
    `workspaceKey` 是 1 ～ 200 / 1 ～ 4096 字符的非空串，不含控制字符与代理项。
  - 每个 `sessionId` 符合 `^(sess|session)_[A-Za-z0-9._-]{1,120}\Z`（行尾锚是严格串尾，尾随换行不算；下同）；
    成员数 ≤ 20000；同一清单内不重复。
  - `title` 缺省或为 null 时置空串；是字符串则清洗（去掉控制 / 格式字符、折叠空白、截到 512 字符）；其它类型拒绝。
    `archived` 必须是布尔值。`status`、`updatedAt` 可选：`status` 是字符串（清洗后 ≤ 64 字符），`updatedAt` 是非负整数。
  - 成员对象不允许出现路径类字段。
- **成帧字节上限**：成员清单是一帧里唯一的变长部分。扩展进程在成帧前同时按成员数上限与帧字节上限截断并标 `partial`
  （总纲 §4 的「成员数超过上限时截断」在此按字节再判一次）；worker 侧两个上限都硬拒绝，不截断、不猜。
- **代际规则**：
  - 没有当前范围：接受任意代际。
  - 等于当前代际且 `scope` 的规范化 JSON 相等：**刷新**——在后台重建索引，建完前旧索引照常服务，建完原子替换；
    幸存实体的 `assetId` 不变（ID 只由代际与实体键决定），被移除的实体 ID 立即失效；修订号接着旧索引单调上走
    （页面按修订号判变化，回退会让它漏掉更新）。
  - 等于当前代际但 `scope` 不同：`scope_mismatch/scope_changed`。
  - 大于当前代际：**换绑**——先清空旧索引与全部 ID，再登记并从头扫描；修订号从头计。
  - 小于当前代际：`stale_generation/generation_mismatch`。
- 校验通过后先同步扫描一小段（预算 `OPEN_SLICE_MS`），再返回当前进度：小范围直接 `ready` / `empty`，大范围返回
  `loading` / `partial`。
- **成员解析**（每个成员读一行 `session`）：行不存在、`time_deleted` 非空、在 `session_purge` 里、`workspace_id` 非空
  ——四种都排除出数据读取，分别计入 `diagnostics.excludedSessions.{missing,deleted,purging,remote}`；会话范围遇到远端成员
  整体回 `remote_unsupported/remote_member`。`sessions` 应答仍列出被排除的成员并标 `excluded`，不让它静默消失。
- **子代理聚合**：对每个有效成员沿 `session.parent_id` 找 `task_type = "subagent_child"` 的子会话，递归、深度 ≤ 16、
  已访问集合防环；子会话同样不得已删除、清理中或远端。显式列出的成员即使同时是别的成员的子会话，也不被重复聚合。
  聚合来的引用记在**根成员**名下（`sessionId` 是根成员，它才是侧栏能导航的任务），`agentRole = "subagent"`。
  宿主没有把子代理的类型名写进会话库，所以不编造角色名。`selection_side_chat` 不聚合（独立的侧边对话），记为已知限制。
- `fork` 是独立任务，按成员清单进入；它继承来的消息带 `metadata.forkOrigin`，这类引用标 `inherited`。

## 5. 扫描、归类与索引

### 5.1 schema 能力校验

每次打开连接后对 `session`、`message`、`part`（以及存在时的 `session_purge`）做 `PRAGMA table_info`，按列名取值：

| 表 | 必需列 | 可选列（存在才用） |
|---|---|---|
| `session` | `id`、`parent_id`、`task_type`、`time_deleted` | `workspace_id` |
| `message` | `id`、`session_id`、`data` | `time_created` |
| `part` | `id`、`message_id`、`session_id`、`data` | `time_created` |
| `session_purge` | `session_id`（表缺席时跳过该检查，成员解析仍要求 `session` 行存在且有效） | — |

缺表或缺必需列 → `schema_unsupported`，不猜列、不按位置取值。本层只执行 `SELECT` 与 `PRAGMA table_info`，全部语句是源码里的
常量，值一律走参数绑定。

### 5.2 分片推进

- 扫描以**成员**为单位推进，每个需要索引的请求先推进一截：至少处理一个成员，直到本片墙钟预算 `SLICE_MS` 用完或全部完成。
  一个成员的查询不中途打断。两类超时同样处理——该成员记为超时、范围标 `partial`，不拖垮整个范围：
  - 单条语句超过 `STATEMENT_TIMEOUT_MS`（进度回调中断）；
  - **单个成员的墙钟预算 `MEMBER_BUDGET_MS`**（含聚合的子会话）。`instr` 预过滤只保证行里出现 `"file"` 子串，命中的行
    要在 Python 侧逐行解析，这部分耗时不归 SQLite 的进度回调管，所以在行批次之间另查一次墙钟。
  超时成员记入 `diagnostics.timedOutSessions`（最多列 `MAX_TIMED_OUT` 个；超出只把 `timedOutTruncated` 置真）。
  超时成员在预算用掉前已扫到的资源保留，没轮到的部分不出现。
- 首次登记期间新索引**边建边服务**：进度 `progress = {state: complete | scanning, doneSessions, totalSessions, discoveredAssets}`；
  范围状态：扫描未结束 → 有实体时 `partial`、没有时 `loading`；有成员超时 → 恒为 `partial`；扫描结束且无超时 → 有实体
  `ready`、没有 `empty`。`list` / `sessions` 带 `complete`（索引是否覆盖整个范围）。**扫描中不报 0、不报空**。
- `revision` 在索引内容变化时自增（每片、`check_reference` 写回、换入新索引）。刷新期间旧索引照常服务，`snapshot` 带
  `refreshing: true` 与新索引的进度。
- **失败不折成 0**：扫描中库打不开、被锁或 schema 不识别时索引进入失败态，此后每个请求都回该错误（`unavailable/*` 或
  `schema_unsupported/*`），同代际再次 `open_scope` 即重试。刷新失败时旧索引继续服务，错误只回给触发推进的那一次请求；
  旧索引自身就是失败态（上次登记没成）时，它此后报最新一次失败的原因。

### 5.3 part 行的读取与筛选

- 对每个成员或聚合子会话执行 `select id, message_id, time_created, data from part where session_id = ? and instr(data, '"file"') > 0 order by rowid`
  （没有 `time_created` 列的旧 schema 少选一列）。`instr` 预过滤是**必要条件**而不是类型判定：file part 的 JSON 必含字符串
  `"file"`（宿主用 `JSON.stringify` 序列化，不转义 ASCII 字母），所以被过滤掉的行不可能是 file part；命中的行仍然逐行在
  Python 侧 `json.loads` 并按 `type == "file"` 判定。不用 `json_extract`（一行坏 JSON 让整条查询报错）。
- 解析失败或不是对象的行计入 `diagnostics.unreadableParts`，不让范围失败；`type` 不是 `file` 的行直接丢弃。
- 取这些 part 所属的 `message` 行（按 id 批量、参数绑定）：
  - 消息行不存在（孤儿 part）→ `diagnostics.excludedParts.orphan`；
  - 消息属于别的会话 → `excludedParts.crossSession`；
  - `role = "user"` 且（没有 `semantics` 或 `semantics.origin = "real_user"`）才进入集合——这是实证过的全部形态；其它
    （`agent_runtime`、`system`、`migration`、`import` 或其它角色）计入 `excludedParts.nonUserMessage`，不进任何集合
    （来源未经证实，失败关闭）。消息行坏 JSON 计入 `diagnostics.unreadableMessages`。

### 5.4 归类

`storageKind`：先取 `metadata.storageKind`（`artifact` / `inline` / `local_ref` 原样采用），否则由 `url` 推：`zcode-artifact:` →
`artifact`，`data:` → `inline`，推不出为 `unknown`。宿主的另外两个取值 `remote_ref`（URL 附件）与 `metadata_only`（无路径的
占位）投影为 `unknown`。判定自上而下，先命中先定：

| 形态 | 条件 | 集合 | `source` | `evidenceKind` | `integrity` |
|---|---|---|---|---|---|
| 任意 | `metadata.errorCode` 存在（宿主占位：附件没读成） | 引用 | `unknown` | reference | unknown |
| 任意 | `source.type = "resource"`（MCP 资源，不是本地文件） | 不进任何集合 | — | — | — |
| unknown | — | 不进任何集合 | — | — | — |
| artifact | 没有 `filename` 也没有 `source`（粘贴的图片） | 默认 | `paste` | captured | snapshot |
| artifact | 有 `filename` 且有 `source`（文件选择上传） | 默认 | `upload` | captured | snapshot |
| artifact | 其它组合 | 默认 | `unknown` | captured | snapshot |
| inline | `url` 是 `data:`（没有 artifact 存储时的内嵌附件） | 默认 | `upload` | captured | snapshot |
| inline | `url` 不是 `data:`、没有 `source`、`preview.truncated` 不为真（小文本全文内嵌） | 默认 | `upload` | captured | snapshot |
| inline | 有 `source`，且 `source.type` 是 `file` 或 `symbol`（提示词里的文件引用） | 引用 | `reference` | reference | mutable |
| inline | 没有 `source` 但 `preview.truncated` 为真（只有截断的预览） | 引用 | `reference` | reference | mutable |
| local_ref | 有 `source`（`file` / `symbol`）或 `url` 是路径 | 引用 | `reference` | reference | mutable |

占位保留元数据与原因（§5.7），放在需要用户显式打开的「引用」集合里，不污染默认集合；占位的 `storageKind` 投影为
`local-ref`（宿主记 `local_ref`）或 `unknown`。不进任何集合的行计入 `diagnostics.excludedParts.{unsupportedStorage, resourceSource}`。

**实体键**（去重依据，只存在于 worker 内存）：

| 形态 | 实体键 |
|---|---|
| artifact 且 `metadata.sha256` 合法 | `sha256:<hex>`（宿主记录的**原文件**哈希；保存副本可能已被缩放） |
| artifact 无合法哈希 | `artifact:<URI 会话 id>/<artifact id>` |
| inline data URL / inline 全文 | 解码后内容 ≤ 8 MiB 时 `sha256:<内容哈希>`；更大不强行合并，用 `part:<part id>` |
| 文件引用，`source.path` 或 `url` 是绝对路径 | `refpath:` + 规范化绝对路径的哈希（只做字符串规范化，不读盘、不解析符号链接） |
| 文件引用，相对路径 | `refpath:` + 哈希(会话 id + 原始相对路径)：同一会话内才合并（拿不到宿主当时的 cwd，不猜） |
| 文件引用，其它无法解析的形态 | `refpath:` + 哈希(原始字符串) |
| 文件引用，没有路径（`url` 与 `source.path` 都不是非空字符串） | `part:<part id>`（没有可合并的依据，各算各的） |
| 占位 | 有路径按路径规则，没有路径 `part:<part id>` |

`sha256` 接受 `sha256:<64 位小写十六进制>` 或裸的 64 位十六进制，统一成带前缀的键。同名不同哈希不合并；同哈希不同路径合并成
一个实体并保留全部引用与副本；不同范围之间永不合并、互不可见。

### 5.5 索引里的内存纪律

索引不保留 `part.data` / `message.data` 原文。每条引用只留：标识、时间、归类结果、实体键、定位符（artifact 的会话 id 与
artifact id；inline 的读取方式）、声明的元数据（mime、字节数、图片尺寸位）、引用类的外部路径字符串。内容一律在请求时按
`part id` 重新从库里读并按预算解码。随索引存活的缓存都有界：每个会话目录的条目名表（一次建索引对每个目录只枚举一次）、
每个实体的投影、排序结果（只留最近几份「筛选 + 排序」组合——搜索框每敲一个字就是一个新筛选）。

### 5.6 不透明 ID

`assetId`、`refId` 是以进程随机密钥对「种类 + 代际 + 实体键 / part id」做 HMAC-SHA256 后截断的 128 位十六进制串，带种类前缀
（`a` / `r`）。同一代际内确定、跨进程不可复现：换绑后旧 ID 必然解析不到（`stale_generation`）；同代际刷新时幸存实体保持
原 ID，页面可以保留滚动位置与选中。

### 5.7 可用性（扫描期只做存储层判定，不读文件内容）

| 形态 | 判定 | `availability` / `availabilityReason` |
|---|---|---|
| artifact | 目录枚举恰好一个普通文件条目（§7.2） | `available` |
| artifact | 零个命中，或会话目录、artifact 根不存在 / 不可解析 | `missing` / `artifact_missing` |
| artifact | 多个命中 | `unsupported` / `ambiguous_entry` |
| artifact | 条目是符号链接、目录或其它非常规文件 | `unsupported` / `not_regular_file` |
| artifact | 目录枚举遇到其它 OS 错误 | `unsupported` / `io_error` |
| artifact | URI 的会话 id 既不是 part 所属会话、也不是 `forkOrigin.sessionId`，或不在授权集合内 | `missing` / `session_mismatch` |
| artifact | URI 不合法 | `unsupported` / `invalid_uri` |
| inline data URL | 头部合法、base64 合法且声明字节数 ≤ 20 MiB（正文为空是 0 字节附件） | `available` |
| inline data URL | 超 20 MiB | `unsupported` / `too_large` |
| inline data URL | 头部不合法、正文长度不是 4 的倍数或 base64 非法 | `unsupported` / `invalid_data_url` |
| inline 全文 | `preview.text` 是非空字符串 | `available` |
| inline 全文 | 没有全文 | `missing` / `no_content` |
| 文件引用 | 缺省（不读盘） | `unknown` |
| 文件引用 | 路径落在拒绝清单（§7.3） | `denied` / §7.3 的拒绝标记 |
| 文件引用 | 相对路径、UNC、设备命名空间 | `unsupported` / `relative_path`、`unc_path`、`device_path` |
| 文件引用 | POSIX 宿主上的 Windows 路径（形态与 home 不同族） | `unsupported` / `cross_family_path` |
| 文件引用 | 没有路径或无法识别 | `unsupported` / `unresolvable_path` |
| 占位 | `errorCode` 是 `attachment_read_failed`（读取失败类） | `missing` / `read_failed` |
| 占位 | 其它 `errorCode`（不是文件、内容无效类） | `unsupported` / `placeholder` |
| 占位 | 带路径且落在拒绝清单 | `denied` / §7.3 的拒绝标记 |

实体的可用性取其引用里最好的一个：`available` > `unknown` > `changed` > `unsupported` > `missing` > `denied`
（「没权限」不显示成「无资源」）；并列时取最新的引用。内容层的问题（类型不符、超限、解不开）在读取时才暴露，按 §7 回具体
错误码。`changed` 只由 `check_reference` 写入（§8）。

### 5.8 投影

- **Asset**（总纲 §6 的字段，不含路径）。取值来自实体的「选中引用」（可用性最好的一个，并列取最新，同一毫秒取
  part id 较小者）：
  `type`、`name`、`mime?`、`sizeBytes?`、`storageKind`、`source`、`integrity` 来自它；`contentHash?` 只在实体键是内容哈希时
  给出；`firstSeenAt` / `lastSeenAt` / `referenceCount` / `hasContent`（有任一引用可用）按实体的全部引用算；
  `availability` / `availabilityReason?` 按 §5.7；`sessionId` / `sessionTitle` 同样取自选中引用（它所属根成员的 id 与
  标题），只供界面展示与分组（界面分册 §5），不是归属权威。
- `type` 先按 mime、再按扩展名表（§7.4），都不中为 `other`。`name` 取 `filename` 或 `url` 的安全 basename：去掉路径分隔符与
  控制 / 格式字符、折叠空白、截到 255 字符；缺失时用 `image-<part id 末 8 位>.<按 mime 推的扩展名>`，
  推不出扩展名用 `file-<part id 末 8 位>`。`sizeBytes` 只在 `metadata.sizeBytes` 是非负整数时给出（inline 附件没有声明时
  取解码长度），不写 0。声明 mime 归一成小写、去参数、≤ 128 字符，不合形状按缺失处理；inline data URL 没有声明或声明是
  `image/*` 时取 data URL 头里的类型。
- `dimensions` 只取 `metadata.image` 的 `width` / `height`（正整数才采信），`originalDimensions` 取 `originalWidth` /
  `originalHeight`，`resized` 取 `metadata.image.resized`。带 `source` 的 artifact 图片在真库里没有宽高位，此时不给
  `dimensions`；解码后的真实尺寸只经 `content` 的 `metadata` / 图片模式给出。
- **AssetReference**：`{refId, assetId, sessionId, sessionTitle, archived, source, agentRole?, inherited?, messageId, partId, time,
  evidenceKind, availability, availabilityReason?}`。`sessionId` 恒为根成员；`sessionTitle` 取成员清单里的标题；
  `time` 取 part 行的 `time_created`（毫秒，缺失时取消息行的）。
- 文本字段输出前剥掉控制字符与代理项；一切用户数据在页面侧转义（数据层只保证不带路径）。

### 5.9 列表、筛选、排序与游标

- `filter`：`collection`（`default` / `references`，缺省 `default`）、`type`、`source`、`storage`、`session`（必须是本范围的
  成员，形状不对或不是成员都拒绝）、`archived`（`include` / `exclude` / `only`，缺省 `include`）、`availability`
  （单个取值，另有 `unavailable` 表示已知不可用：`missing` / `denied` / `changed` / `unsupported`——`unknown` 是文件引用
  核对前的常态（§5.7、§8），不算不可用）、`timeFrom`（非负整数毫秒时间戳：实体最近一次被引用的时间
  不早于它）、`agent`（`any` 缺省 / `only`：任一引用带 `agentRole`）、`query`（名称的子串匹配，大小写不敏感，
  ≤ 200 字符，超出拒绝而不截断）。取值一律枚举校验，未知值 → `invalid_input`。
  `source` / `storage` / `session` / `archived` / `agent` 按「实体的任一引用满足」匹配。筛选先于分页。
  实体可用性（§5.7）只会取 `available` / `unknown` / `changed` / `unsupported` / `missing` / `denied`，不出 `remote`
  （远端成员整体排除，`remote` 只是排除原因）；页面侧的不可用白名单与上面四个取值逐字对齐。
- `sort`：`recent`（最近引用时间降序，缺省）、`name`（大小写折叠后升序）、`size`（字节数降序，未知在最后）、`type`。
- `limit`：1 ～ 60，缺省 60。**全序** = （排序键, `assetId`）；keyset 游标是「上一页最后一项的全序位置」。
- 游标是 base64url 的 JSON 加进程密钥的 HMAC 签名（签名不对或不合法 → `invalid_input/bad_cursor`——签名先验，
  没有有效签名的游标不进 JSON 解析器；载荷解不出同样是 `bad_cursor`；代际、筛选、排序或
  资源与当前请求不一致 → `invalid_input/cursor_mismatch`）。游标里不含实体键、标题或路径。三种游标：
  - `list`：`{v, g, f, s, k}`——`g` 代际、`f` 筛选条件的规范化哈希、`s` 排序、`k` 全序位置。**不绑修订号**：修订号在
    扫描期间每一片都变，绑了游标就翻不下去。索引增长（扫描中、刷新后）不使游标失效：位置之后的内容继续可读，位置之前
    新增的项等下次刷新从头才出现。
  - `references`：`{v, g, a, k}`——同款 keyset，`a` 是资源 id，`k` 是引用的全序位置（时间降序、part id）。
  - `sessions`：`{v, g, m, i}`——成员清单在一个索引内不变，但同代际刷新可能增删成员，所以除代际外还绑定成员清单的指纹
    `m`；清单变了即 `cursor_mismatch`（页面从头重取），不让偏移量 `i` 在变化的清单上静默跳项。
- 计数分两层：`list.counts` 是**所请求集合**在全范围内的计数 `{assets, referenceRows, byType, byAvailability, bySource}`
  （按实体计，各分项之和等于 `assets`；`referenceRows` 是引用行数），`filteredCount` 是筛选结果的实体数。
  `snapshot.counts` 是默认集合的同一份计数，另带 `references`（引用集合的实体数）。两者都是「已发现的」，`complete` 为假时
  页面标明仍在扫描。

## 6. 定位符（`locator`，只给扩展进程）

`locator {generation, assetId}` 返回该实体当前可用副本的定位符，供扩展进程写动作票据（SA-08）：
`{kind: "artifact", path, suggestedName, mime, sizeBytes}`（`sizeBytes` 是磁盘上容器文件的大小，主进程据此再校验真实文件）或
`{kind: "inline", partId, suggestedName, mime}` 或 `{kind: "reference", path, suggestedName, mime}`。

- 副本按「可用性最好、最新」依次尝试；每个副本都过**读取时授权复核**（§7），不过的副本跳过。
- 调用时重新做一遍 §7.2 的解析与安全打开检查（解析结果不缓存；扫描期的可用性只用来排序，不作为可打开的依据）。
- 引用类路径须通过 §7.3：被拒回 `denied`，不出路径。
- 失败只用三种错误码：`artifact_missing`（零命中或会话绑定不符）、`unavailable`（多命中、非常规文件、根不可用、IO、
  未授权）、`denied`；没有任何可用副本时 artifact 回 `artifact_missing`、引用回 `local_missing`。

## 7. 内容读取

`content {generation, assetId, mode}`，`mode` ∈ `thumbnail` / `image` / `text` / `metadata`。不分页（总纲 `assets_preview` 的
`page?` 在本层不落地）：文本只给有界前缀，是否完整由 `truncated` 与完整 `sizeBytes` 声明。先挑副本：可用引用优先、同可用性
取最新的；artifact 引用走 §7.2 的容器解码，inline 引用重新读 part 行解码。**读取时授权复核**：副本的来源会话、artifact 的
URI 会话都必须仍在授权集合里，否则跳过该副本（artifact 回 `artifact_missing`，其余回 `unavailable`），不去别的会话目录找。
上限是 worker 的常量，页面不能抬高：

| mode | 上限 | 成功应答 |
|---|---|---|
| `thumbnail` | 解码后 ≤ 2 MiB，且通过像素检查 | `state:"ok"`、`mode`、`data`（base64）、`mime`、`sizeBytes`、`width`、`height` |
| `image` | 解码后 ≤ 20 MiB，像素 ≤ 40 MP | 同上 |
| `text` | 有界前缀 ≤ 64 KiB | `state:"ok"`、`mode`、`text`、`truncated`、`sizeBytes`（完整字节数） |
| `metadata` | 只读文件头窗口 | `state:"ok"`、`mode`、`mime`、`sizeBytes`（完整字节数）、`width?`、`height?` |

- **有界读取**：`text` 与 `metadata` 不读整个文件——artifact 容器只读头部窗口与正文前缀，inline 只解前缀；完整字节数按
  容器 / 正文长度换算。前缀可能切在多字节字符中间，截断处丢掉残缺的尾字符。`truncated` 为真表示还有没返回的内容。
  有界模式只校验前缀与正文末尾 4 个字符（填充只能出现在最末尾）；填充出现在中段的畸形容器要有界读取发现不了，
  整段解码（缩略图 / 图片模式）时才拒。
- 失败时 `{state: "<错误码>", reason?, mode}`，不返回部分字节冒充成功；`state` 只用总纲 §8 的错误码：
  `unsupported_mime`（声明类型与魔数不符、图片格式认不出、二进制内容请求文本、非 UTF-8 文本）、`too_large`（字节或像素
  超限）、`artifact_missing`、`denied`、`unavailable`（其余原因）。
- **文本模式的口径**：只给 `text/*`（`text/html` 与 `image/svg+xml` 除外——页面只做纯文本回退，这两类走「在外部打开」）
  与 `application/json`；内容必须是 UTF-8 且控制字符占比很低。内嵌的预览文本超过 64 KiB 时同样只给前缀。
- 引用类的 `text` 只返回宿主内嵌在 part 里的预览文本（`truncated` 原样透传），**不读引用文件的当前内容**（总纲 §6）；
  引用类请求图片模式回 `unavailable/reference_only`，没有内嵌预览回 `unavailable/no_embedded_preview`；占位回
  `unavailable/read_failed` 或 `unavailable/placeholder`；路径被拒回 `denied`。小文本全文内嵌附件请求图片模式回
  `unsupported_mime/not_image`。

### 7.1 artifact 根

artifact 根与库路径来源不同（宿主事实 §7），本层按宿主自己的链条派生，调用方可注入 `home` 与环境（缺省是进程的 home）：

1. 环境变量 `ZCODE_STORAGE_DIR`；
2. 否则 `<home>/.zcode/cli/config.json` 的 `storage.dir`；
3. 否则 `~/.zcode`。

`~/` 按 `home` 展开；值是相对路径时**不解析**（拿不到宿主进程的 cwd），artifact 根记为不可用，所有 artifact 引用
`missing` 且 `diagnostics.artifactRoot = "unresolvable"`。得到存储根之后按宿主规则取
`basename == "cli" ? 根 : 根/cli` 再接 `artifacts`。不从库路径反推。

### 7.2 artifact 解析管线（镜像宿主 reader，五处加严）

1. 按 URL 语法分解 `zcode-artifact:` URI，会话 id 与 artifact id 两个组件各 `decodeURIComponent` 一次（Python：
   `urllib.parse.unquote`，先确认是合法的百分号编码——`%` 后面不是两位十六进制即拒绝）；解码失败即拒绝。URI 长度 ≤ 1024
   字符（加严五：宿主不限长；超长的按不合法处理，不进任何解析）。
2. 会话 id 符合 `^(sess|session)_[A-Za-z0-9._-]{1,120}\Z`（加严一：宿主只查非空）。
3. artifact id 符合 `^tool-result-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z`（加严二：宿主不校验）。
4. 会话目录名经宿主同款清洗（非 `[a-zA-Z0-9._-]` 换成 `_`、截到 120 个 UTF-16 码元；按码元逐个替换，增补平面字符占两个码元），
   枚举目录，取名字**包含** artifact id 的条目；恰好一个才继续，零个或多个都拒绝（加严三：宿主取第一个命中）。
5. 条目必须是普通文件：符号链接、目录、FIFO、套接字、设备一律拒绝（加严四：宿主直接读）。
6. URI 的会话 id 必须等于 part 所属会话或该消息的 `forkOrigin.sessionId`，且属于授权集合；否则 `artifact_missing`，不去别的
   会话目录找。
7. 打开前核对条目类型与大小，`O_NOFOLLOW` 打开后 `fstat` 再核对是普通文件、且与之前看到的是同一个 inode，并核对解析后的真实
   路径仍在 artifact 根内（防会话目录本身是符号链接）。没有 `O_NOFOLLOW` 的平台（Windows）以打开后的 `fstat` 与真实路径
   核对为准。
8. 附件是 data-URL 文本容器：头部（≤ 512 字节）解析 `data:<mime>;base64,`，按容器文件大小先判预算（不超预算才读），
   base64 严格解码（长度是 4 的倍数、字符集合合法、填充只在末尾），解码后核对声明类型与魔数（§7.4）。

### 7.3 文件引用的路径策略（只做字符串判断，不读盘）

拒绝 UNC（`\\server\share`、`//server/share`）、设备命名空间（`\\?\`、`\\.\`）、相对路径，原因分别是 `unc_path`、`device_path`、
`relative_path`。规范化只做字符串处理：Windows 盘符路径把反斜杠折成正斜杠、盘符大写；POSIX 与 Windows 各自 `normpath`；
不解析符号链接、不访问文件系统。落在拒绝清单内 → `denied`，没有任何动作；清单按总纲 §9：宿主数据目录 `~/.zcode`（原因
`deny_host_data`）、操作系统钥匙串与凭据目录及 `~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.azure`、`~/.config/gcloud`、`~/.kube`、
`~/.docker`（`deny_sensitive_dir`，Windows 的凭据目录按环境变量解析）、系统设备目录 `/dev` `/proc` `/sys`（`deny_device_dir`），
以及名为 `*.pem`、`*.key`、`*.p12`、`*.pfx`、`*.kdbx`、`id_rsa*`、`id_ed25519*`、`id_ecdsa*`、`.env*`、`.netrc`、`credentials`
的文件（`deny_sensitive_file`）。文件名匹配大小写不敏感（失败安全的方向）；路径前缀按目录边界比较（`~/.ssh-x` 不算 `~/.ssh`）。
Windows 路径另按系统打开时的实际解释比对：每个路径段末尾的点与空格会被系统吞掉（`.ssh.\id_rsa.` 就是
`.ssh\id_rsa`，目录段与 home、凭据目录的比对键同样归一）；盘符之后还带冒号的路径只会是备用数据流
（`notes.txt:hidden`、`key.pem::$DATA`），读到的是流而不是那个文件，按 `unsupported/invalid_path` 拒绝。
路径形态与宿主 home 不同族时：POSIX 宿主上的 Windows 路径没有任何解释能让它落到真实文件，宿主在 POSIX 上也不会写出
这种路径，按 `unsupported/cross_family_path` 拒绝；Windows 宿主上不带盘符的根相对路径（`/users/w/…`）由系统按当前
盘符解析，拒绝清单按 home 所在的盘符理解后比对（凭据目录同理，段尾的点与空格同样归一）——省掉盘符不能绕过
拒绝清单，不在清单里的照常放行。

### 7.4 mime、魔数与类型

- 魔数：PNG、JPEG、GIF、WebP（RIFF…WEBP）、PDF（`%PDF-`）、ZIP（只认本地文件头 `PK\x03\x04`；空归档与分卷标记出现在文件
  中段，不当魔数）。其余认不出。
- 图片尺寸只解析 PNG（IHDR）、JPEG（SOF0/1/2/9/10/14 等）、GIF（逻辑屏幕描述，宽在前）、WebP（VP8 / VP8L / VP8X）。
  解析不出的图片格式（SVG、BMP、AVIF、HEIC 等）不发送字节：`unsupported_mime` 占位；宽或高为 0 同样拒绝。
- 生效类型：魔数认得出以魔数为准；认不出用声明 mime。声明与魔数矛盾（例如声明 `image/png` 而内容不是图片）→
  `unsupported_mime/mime_mismatch`。**只有** `application/octet-stream`、`image/*` 与缺失是「只信魔数」的泛型声明；
  `text/plain` 是具体声明——声明是文本而魔数是别的族同样算矛盾。
- 类型表（先 mime 后扩展名）：image = `image/*`；media = `audio/*`、`video/*`；web = `text/html`、`application/xhtml+xml`；
  presentation = `application/vnd.ms-powerpoint`、`…presentationml.*`，扩展名 `ppt pptx odp key`；spreadsheet =
  `application/vnd.ms-excel`、`…spreadsheetml.*`、`text/csv`，扩展名 `xls xlsx csv ods numbers`；archive = `zip` / `tar` / `gzip` /
  `bzip2` / `xz` / `7z` / `rar` 族、扩展名 `zip tar gz tgz bz2 xz 7z rar`；code = `text/x-*`、`application/json` 与常见源码扩展名
  （`py js ts tsx jsx java c h cpp hpp cs go rs rb php swift kt scala sh bash zsh ps1 sql yaml yml toml xml css scss less vue svelte json`）；
  document = `application/pdf`、Word 族、`text/markdown`、`text/plain` 及 `md txt rtf doc docx odt pages epub log pdf`；其余 `other`。
  宿主把多数文本文件标成 `text/plain`，所以 `text/plain` 与 `application/octet-stream` 在类型表里先看扩展名、都不中才算
  document / other。

## 8. `check_reference`（显式动作，只 stat 不读）

对引用类资源做存在性与改动核对：`exists`、`sizeBytes?`、`changed`（当前大小与 part 记录的 `sizeBytes` 都已知且不等为真；
相等**不等于**未改动，只是没有证据）。只接受引用类且带路径的 `refId`（否则 `invalid_input/not_a_reference`），同样过读取时
授权复核。结果写回该引用的可用性（不存在 → `missing/local_missing`；不是普通文件 → `unsupported/not_regular_file`，此时
`exists` 为真；大小变了 → `changed`；没变 → 回到 `unknown`），修订号自增，下次刷新清除。被拒绝的路径一律回 `denied`，不 stat；
相对路径、UNC、设备命名空间回 `unavailable` 加对应原因，也不 stat。

## 9. 预算与上限（常量，P4 以实机对账）

| 项 | 值 |
|---|---|
| 请求帧 | 除 `open_scope` 外 ≤ 64 KiB；`open_scope` ≤ 8 MiB；按字节计 |
| 分页 | 缺省 60、最大 60 |
| 扫描片 | `SLICE_MS` 120；登记首片 `OPEN_SLICE_MS` 250；单条语句 `STATEMENT_TIMEOUT_MS` 5000；单个成员 `MEMBER_BUDGET_MS` 5000 |
| 成员 | ≤ 20000；子代理递归深度 ≤ 16；超时成员列表 ≤ 100 |
| 内容 | 缩略图源 2 MiB；原图 20 MiB、40 MP；文本 64 KiB；元信息读头 64 KiB |
| 容器 | 头部 512 字节；按解码预算反推容器上限，超限不读 |
| 内嵌合并 | 内容 ≤ 8 MiB 才按内容哈希合并 |
| 缓存 | 排序结果只留最近 8 份「筛选 + 排序」 |
| 连接 | `zusage._open_ro_strict`（busy timeout 取工厂的既有值；单批墙钟由 `STATEMENT_TIMEOUT_MS`、`MEMBER_BUDGET_MS` 与分片预算约束） |

## 10. Python 接口（测试锚点，名字以此为准）

常量 `PROTOCOL`、`SESSION_ID_RE`、`ARTIFACT_ID_RE`、`OP_NAMES`、`ASSET_TYPES` 与 §9 的各预算常量；异常 `AssetsQueryError`
（`code`、`reason`）。纯函数：

| 函数 | 语义 |
|---|---|
| `sanitize_path_segment(value)` | 宿主同款的段清洗 |
| `parse_artifact_uri(uri)` | 返回 `(session_id, artifact_id)`，不合法返回 `None` |
| `resolve_artifact_root(env=None, home=None)` | §7.1；不可解析返回 `None` |
| `classify_reference_path(path, home=None, env=None)` | `{"state": ok / denied / unsupported, "path": 规范化或 None, "reason": …}` |
| `normalize_mime(raw)` / `asset_type_for(mime, name)` | mime 归一 / 九类之一 |
| `safe_display_name(raw, fallback_prefix, part_id, mime)` | §5.8 的名称规则 |
| `sniff_mime(head)` / `image_dimensions(head)` | 魔数 / 像素尺寸，认不出 `None` |
| `parse_data_url_header(head)` | `(mime 或 None, 正文起始偏移)`，不合法 `None` |
| `resolve_artifact_entry(root, session_id, artifact_id)` | §7.2 第 1～5 步：`{"state", "reason", "path"}` |
| `open_regular_file(path, root=None, expect=None)` | §7.2 第 7 步：返回 `(fd, fstat 结果)`，调用方负责关闭 |
| `decode_container(path, max_bytes, root=None, truncate=False)` | §7.2 第 7～8 步；`truncate=True` 是有界前缀读取（`truncated`、完整 `sizeBytes`） |
| `classify_file_part(part, part_id, origin_session_id, fork_origin_session_id=None, is_authorized=None, home=None, env=None)` | §5.4 一个 file part 的归类 |

有状态：`Worker`（协议分发；构造参数注入库路径解析函数、artifact 根、`home`、`env` 与各预算）、`ScopeIndex`（范围与索引；
成员墙钟预算读的时钟是类属性 `_clock`，测试可换）、`serve(stdin, stdout, stderr, worker=None)`（读循环；帧的读入与解析在
`_read_frame` / `_parse_frame`）、`main(argv)`。测试经 `tests/helpers/py_test_support.py` 的 `load_module` 载入模块，
公共底座是 `tests/helpers/session_assets_case.py`，数据库一律用 `tests/helpers/session_assets_fixture.py` 的合成库。

## 11. P1 门禁场景

| 场景 | 期望 |
|---|---|
| 同一目录上的两个项目 | 两份不相交的成员清单各自成索引；同内容资源在两边是不同 ID，各自只看到自己范围的引用；拿 A 的 ID 查 B 回 `stale_generation` |
| 归档 | 成员的 `archived` 透传到引用；缺省含归档，`archived` 筛选生效 |
| 无 token | 没有 `model_usage` 行的会话资源照常列出 |
| artifact / data / inline 全文 / 文件引用 | 归类、来源、完整性与集合符合 §5.4；同哈希多引用合成一个实体，同名不同哈希不合并，引用类标 mutable |
| 删除 / 清理中 / 远端 | 列在成员清单里也不读，计入诊断并在 `sessions` 里标 `excluded` |
| 移动 | 同代际刷新后，不在新成员清单里的会话资源消失、ID 解析不到；幸存实体 ID 不变；旧成员页游标 `cursor_mismatch` |
| 子代理 | 父在授权集合内才聚合，记在根成员名下并带 `agentRole`；环与超深链不失控；`selection_side_chat` 不聚合；显式成员不被重复聚合 |
| fork | `inherited` 标记；artifact 的会话绑定（含 `forkOrigin.sessionId` 不在授权集合时的 `session_mismatch`） |
| unknown 与 empty | schema 不识别、库打不开、artifact 根不可用都报明确错误或 `missing`，绝不折成 0；坏 JSON 行计入诊断；超时成员 → `partial` |
| 分页 | keyset 无重复无遗漏；游标绑定代际/筛选/排序并被签名；扫描中与刷新后游标仍可用；引用页游标在刷新增删引用后不跳项不重复 |
| 解析器拒绝矩阵 | URI 编码攻击、scheme 前缀整串比较、超长 URI、会话 id / artifact id 形状、多命中、符号链接、目录、占位文件、容器超限、base64 非法、类型不符、像素超限 |
| 路径策略 | UNC / 设备 / 相对路径 / 拒绝清单 / 目录边界 / Windows 盘符大小写 / Windows 逐段尾点空格 / 备用数据流 / 跨族路径与不带盘符的根相对路径 |
| 参数化 | 会话 id 含引号与通配符不影响结果；源码里没有拼出来的 SQL |
| 只读连接 | 库路径含 `#` / `%` / 中文时仍打开目标库，URI 是 `as_uri()` 形状，目录里不新建文件 |
| worker 协议 | 畸形帧、多余键、代际不符、未登记、stdout 只有应答、stderr 不含路径；帧上限按 op 分，超长行之后下一条照常 |
| 体量防护 | 单个成员的解析耗时计入墙钟预算；排序缓存有界；超时成员列表有界 |

回归文件：`tests/test_assets_resolver.py`（解析器与路径策略的拒绝矩阵）、`tests/test_assets_scope.py`（范围、成员、聚合、
隔离、体量防护）、`tests/test_assets_index.py`（归类、去重、可用性、列表与内容、模块静态契约）、`tests/test_assets_serve.py`
（worker 协议）；合成夹具的自检在 `tests/test_session_assets_fixture.py`，只读连接的逐入口矩阵在 `tests/test_ro_db_uri.py`。
