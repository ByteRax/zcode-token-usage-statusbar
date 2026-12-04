# 宠物素材库（Pet Library）

状态：实施中（ZCode Pet v2，overlay 代际 v554 起）。依据：仓库外开发包 `zcode-pet-upgrade-final`（设计、素材与参考原型，不入库）与 P0 取证报告（仓库外证据目录）。本文是宠物库、第三方宠物（Sprite）接入与新增交互的正式规格；原生六类像素伙伴的既有契约见 [像素伙伴](pixel-mascot.md)，本文不删旧契约。

## 0. 相关规格

宠物库之上的新增能力（行为配置 sidecar、额度情绪与系统通知、环境与聊天、受信动画扩展、三 Tab 设置中心）分别见 [smart-pet-config.md](smart-pet-config.md)、[smart-pet-quota-notify.md](smart-pet-quota-notify.md)、[smart-pet-env-chat.md](smart-pet-env-chat.md)、[smart-pet-animations.md](smart-pet-animations.md)、[smart-pet-center-ui.md](smart-pet-center-ui.md)；长期约束见 [.zcode/rules/smart-pet.md](../.zcode/rules/smart-pet.md)。本文的宠物库、第三方宠物接入与旧 `config.json` 合同不因 3.0 改变（新键一律进 sidecar）。

## 1. 范围

本版交付：

- 「设置 → 像素伙伴」新增「我的宠物」与「添加宠物」：在线安装（Awesome Codex Pet 画廊、Petdex 画廊）与本地导入 ZIP；库内宠物可启用、替换、移除。
- Codex 宠物图集 V1（1536×1872，9 行）与 V2（1536×2288，11 行，含 16 向环视）的 Sprite 渲染，接入现有 actor 舞台、物理与生命周期。
- 新交互：悬停打招呼、拖拽方向动画、V2 环视、窗口内自由停放。
- 主进程长期库（用户级目录、崩溃安全、跨窗口一致）与受限下载链。

明确不做：随插件分发画廊素材（第三方/同人素材只由用户经安装命令下载到本机库；维护者授权的内置「智谱娘 · 小谱」是唯一例外，见 §2，v558 起修订）；执行任何安装命令（npx/curl/sh）；系统桌面悬浮窗；移动远控页/WorkBuddy 的宠物库 UI；per-pet 全局监听。（原「第三画廊 codex-pets.net 的下载」约束已随 v572 修订：现为正式第三渠道，见 §7/§8。）

## 2. 素材范围与许可

- 素材边界（v558 起修订，原为「仓库不含任何宠物素材」）：唯一内置素材是维护者授权公开分发的「智谱娘 · 小谱」（无许可证文件的粉丝二创，授权与责任记录见 THIRD_PARTY_NOTICES.md「智谱娘 · 小谱」节）；画廊宠物素材为 CC BY-NC 4.0（逐宠物），依旧只由用户经安装命令下载到本机库。
- 画廊 manifest 不含作者/许可证字段：作者取 id 的 `--<author>` 后缀，许可证显示「许可证未知」（UI 不假装已核实）。Petdex 无上游校验和，安装结果带 `no_upstream_checksum` 提示。
- 测试只用程序化合成的图集夹具（`tests/helpers/pet_atlas_fixture.py`）与小体积文本 fixture（`tests/fixtures/pet-gallery/`）。
- 参考实现 kimi-code-monitor（MIT）只迁移动画常量与帧表并重写，署名见 `THIRD_PARTY_NOTICES.md`。
- 文本 fixture 里的第三方内容只保留 awesome-codex-pet（代码 MIT）的四个小文件并逐文件登记指纹；画廊逐宠物 manifest（CC BY-NC 4.0）、petdex 安装脚本与 openai/skills 合同文档（许可证未标注）**原文不入库**，对应测试读合成样本（`*-sample.*`、`openai-codex-pet-contract.facts.md`），署名见 `THIRD_PARTY_NOTICES.md`。

## 3. 身份与键

- 内部键 `petKeyOf(provider, id)`：`acp-<id>`（awesome-codex-pet）、`petdex-<id>`、`cxp-<id>`（codex-pets.net，v572）、`local-<id>`；id 做 NFKC + 小写折叠；键正则 `^(acp|petdex|cxp|local)-[a-z0-9][a-z0-9_-]{0,118}$`。键是索引主键与目录名，永不由不可信文件名拼出。
- 同键同内容 = 幂等；同键不同内容 = `exists`，必须用户确认（`replaceApproved`）且既有包 revision 未变才覆盖。
- Petdex 的资源目录名不是身份（可能带哈希后缀）；身份以下载到的 `pet.json.id` 为准，与请求 slug 不符即 `id_mismatch`。

## 4. 存储（主进程唯一 owner）

- 库根 `~/.zcode/zusage-pets/`（home 取 `ZCODE_DESKTOP_HOME_DIR || os.homedir()`，env `ZUSAGE_PETS_DIR` 供测试覆盖）。**不放运行目录**（独立卸载会整目录删除运行目录）、不放插件缓存、不放 app.asar；卸载插件不删除素材。
- 布局：`index.json`（权威索引，原子替换）、`config.json`、`packages/<key>/gen-<n>/`（不可变代际：manifest + 图集）、`tmp/stage-*/`（带 `.owner` 标记）、`index.json.lock`。
- 写序：校验完整 stage → rename 进代际目录 → 原子替换索引 → 通知 → 回收旧代际（索引无引用且超龄才删）。读者只会看到完整的旧索引或新索引。
- 并发：主进程内串行队列 + 跨进程锁（O_EXCL；主人进程已死或锁龄超 30s 才接管；只释放内容核对本进程的锁）。崩溃恢复幂等：只清自己命名空间下带标记且超龄的 stage、索引无引用且超龄的代际；索引损坏一律 fail-closed（`corrupt`），保留原字节不重建。
- Windows 权限与持久化（2026-12-04 每日巡检修订）：首建库根的 ACL 收紧走异步 PowerShell（照 account-core 的 issue #638 修法：同步冷启会冻结主进程；失败记日志继续、权限维持默认；每会话至多一次，同进程删库重建不重设）；stage→gen 目录 rename 与全部原子替换共用 EPERM/EBUSY/EACCES 有界重试；三条写链（索引/配置/内置状态）在 rename 前 fsync 源文件（尽力而为），防掉电留下半截索引触发永久 fail-closed。
- 上限（caps，常量带测试）：可见 actor 16（v557 起原 8，含 mini 变体）、包 50、编码素材总量 128 MiB；超限拒绝新增，不静默驱逐。

## 5. 配置

```json
{"schemaVersion":1,"revision":0,"enabledCustomIds":[],"placement":"composer","lookEnabled":true,"hoverEnabled":true,"radius":220,"scalePercent":100,"freePositions":{}}
```

- 权威在主进程 `config.json`，按 `revision` 做比较并交换（CAS）；跨窗口经推送同步。渲染端不写 localStorage 第二真值。
- 校验：`enabledCustomIds` ≤16 个合法键且不重复（v557 起原 8）；`placement` ∈ {`composer`,`free`}；`radius` 整数 100–500；`scalePercent` 整数 50–150；`freePositions` 键=合法键、值 `{nx,ny}` ∈ [0,1]、≤32 项；patch 出现其它键即 `invalid`。移除包时同步从 `enabledCustomIds` 剔除。
- 迁移：无 `config.json` = 默认值（首次读取写入），幂等；旧构建忽略该文件不会破坏它。

### 5.1 与原生阵容、master 的关系

- 六键 `mascotRoster`、`mascotMode`、`mascotEnabled`、`mascotHabitat` 的键名与形状不变，旧预设不含新宠物。
- master = `rosterAny || customAny`，经单一纯函数 `zuMascotMasterOf()` 重算；任何一处都不许只凭六键重算 master。
- 「全员休息」= 清原生阵容 + 清第三方宠物的启用选择 + master 关（沿用既有预设语义；第三方选择的清除经主进程配置 CAS 写入，失败在「我的宠物」卡提示并按实际状态回填）。应用其它旧预设只改原生阵容，不动第三方宠物的启用状态（第三方宠物继续在场）；启用第三方宠物 = master 开且不改六键；关闭最后一只可见宠物 = master 关。
- 可见 actor（含 mini 变体）超过 16 时拒绝启用并提示，不静默让其它宠物休息（v557 起上限 16，原 8）。原生阵容卡与第三方启用开关走同一纯函数 `zuMascotCapCheck(delta)`（`delta` 缺省 0，原生按 g/c/k/d/w 各 1 个、m 计 3 个 mini 变体，加已启用的第三方宠物数与 `delta`；启用新第三方宠前传 `1`）；第三方启用 `setConfig` 在途期间，尚未落盘的在途待增键一并计入 `zuMascotCapCheck` 且同键防重入，避免异步回执前再点原生或其它第三方宠物超 16；渲染端 `zuMascotActiveList()` 对跨窗/异步合流后的总可见数另设兜底上限 16（v557 起原 8），超出时截断尾部第三方宠物、保留原生阵容。

## 6. IPC 契约（信任门内）

分发：`req.action` 以 `pet-lib-`/`pet-config-` 开头 → `handlePetLibraryRequest`。键集严格白名单（多余键 `invalid`）；渲染端永不提供 URL、文件路径、目标目录、请求头或凭据。

| action | 入参 | 成功回执 |
|---|---|---|
| `pet-lib-list` | `{}` | `{ok, protocol:1, revision, packages, totalBytes, caps}` |
| `pet-config-get` | `{}` | `{ok, protocol:1, revision, config}` |
| `pet-config-set` | `{expectedRevision, patch}` | `{ok, protocol:1, revision, config}` |
| `pet-lib-resolve` | `{text, provider?}` | `{ok, protocol:1, plan}`（裸 slug 需二次确认 provider） |
| `pet-lib-import-local` | `{}` | 主进程弹原生文件选择器 → 先 `stat`（非普通文件或超过 16 MiB 直接回 `bad_zip`，不读入内存）→ `{ok, protocol:1, plan}` 或 `{ok, cancelled:true}` |
| `pet-lib-install` | `{token, replaceApproved?}` | `{ok, protocol:1, revision, package, taskId}` |
| `pet-lib-cancel` | `{taskId}` | `{ok, cancelled}` |
| `pet-lib-remove` | `{key, expectedRevision}` | `{ok, protocol:1, revision}`（`expectedRevision` 为客户端最近一次 `view` 帧的**库 `revision`**） |
| `pet-lib-get-asset` | `{key, sha256}` | `{ok, protocol:1, key, kind, mime, sha256, bytes, chunkBytes, chunks}` + 分块推送 |

- 「中止在途任务」两段语义（v613，G01 安装取消验收暴露的缺陷）：弹框在 parsing/installing 阶段被关闭（Esc/×/遮罩）或按下「取消」时，`petLibCancelTask` 先调 `zuPetClient.withdrawQueued()` 撤回**尚未被请求泵取走**的 `pet-lib-resolve` / `pet-lib-import-local` / `pet-lib-install` 队列条目（按 action 精确匹配本窗口 `window.__zusagePluginRequests`，同 `quota-providers` 先例；失焦窗口的泵可能数秒才取一拍，不撤回会出现「Esc 关了弹窗、安装仍装完」），再走既有 taskId 取消与 st.tasks 兜底扫描。边界：请求一旦被泵取走即无法撤回——主进程侧任务只能经 `pet-lib-cancel`（taskId 随首个 progress 帧回到弹框；弹框已关时无人再取消）；被撤回请求在客户端的 30s 看门不随之结算，会空转到超时（隐藏窗口挂起、迟到回执按 epoch 丢弃，有界）；taskId 未知的在途任务如实放行——在线任务靠分段超时自终止（每次网络抓取 20s 总限 / 30s 空闲，acp/petdex 两次串行抓取故单任务最坏约 2×20s+，解码每轮 15s 超时）；本地 ZIP ≤16 MiB 全程内存操作、无总时限定时器，自终止依赖字节上界 + 解码 15s 超时 + store 有界同步落盘（无流式写盘：字节全内存 → 每文件一次 writeFileSync 进 stage → 目录原子 rename → index 原子替换）；import-local 已弹出的文件选择对话框在途段无时限且占本窗并发槽，不引入跨窗口按 action 广播取消。
- `plan` 不含 URL/路径；`token` 不透明，绑定发起窗口、resolve 时记下的既有包 revision（不存在记 0）、10 分钟 TTL、单次消费。在途计划每窗口最多 4 个、全局 16 个，超出挤掉最早到期的那个（被挤掉的令牌再用 = `token_invalid`，重新 resolve 即可），签发时顺手清扫过期令牌。`plan.sameContent:true` 表示与既有包同内容（acp 以 index 记录的哈希/字节、本地导入以缓冲哈希判定；petdex 无校验和记录恒 `false`）：此时 `replaceRequested` 为 `false`，install 不下载、不写盘，直接幂等成功。install 时既有包 revision 与 resolve 记下的不同（含 resolve 后被别的窗口装上或删掉）一律 `conflict`。
- `pet-lib-remove` 的 `expectedRevision` 核对的是客户端最近一次 `view` 帧的**库 `revision`**（`index.json` 整体修订号，与 `pet-lib-list`、`view` 推送和成功回执里的 `revision` 字段一致）；不符即 `conflict`。包条目自身的 `rev` 只用于安装/替换的 ABA 判定（`existingRev`），两者不是同一字段。
- 失败信封 `{ok:false, error:<码>, stage?, httpStatus?, detail?}`；模块缺席 `{ok:false, kind:"unavailable", error:"restart required"}`；未知子动作 `kind:"unsupported"`。
- 主进程 → 渲染端推送 `window.__zusagePetLib({protocol:1, kind, …})`：`view`（库快照，广播可信主窗口）、`config`（广播）、`progress`（只发发起窗口，≥200ms 节流，总量未知时 `total:null`）、`chunk`/`chunk-end`（只发请求窗口，每块原始 256 KiB，逐块等待送达）。
  - 广播的扇出在装配处由 `electron.webContents` 派生，每个目标各自过 `petPush` 的可信主窗口门（远端页收不到）；装配方既没给 webContents 也没给 broadcast 时只推发起窗口，`status().broadcast` 如实为 `false`。petdex 两文件都没有字节数记录，下载进度全程 `total:null`（不拿首文件的 `Content-Length` 当总量）。
- 能力旗标：`pushPluginState` 带 `petLibrary:true`（仅模块已加载时）。旗标为 `false` → 零请求直接判不支持；没有旗标（旧冷主进程）→ 首次探测收到 `unknown action` / `kind:"unavailable"` 即判不支持，此后入口不渲染、不再发任何 `pet-*` 请求（不支持态下每文档只有这一次探测）。
  - 探测**不带看门定时器**：客户端是文档级单例，浮层实例的 `__zusageDispose` 清不到它的定时器，带看门的开机探测会让「销毁后零残留」的生命周期契约破防（v554 实测 22 个生命周期用例转红）。代价是探测没有超时——主进程不回执时不下结论（`supported` 保持 `null`），被动探测每文档只发一次；回执丢失由设置卡打开时的一次强制重探与主进程推送（推送即能力证据）兜底。带 30s 看门的只有用户动作与图集加载；当窗口隐藏（`document.hidden === true` 或 `document.visibilityState !== "visible"`，主进程按规则 28 暂停请求泵）时，看门挂起不判超时失败，按需监听一次 `visibilitychange` 并向 UI 发送中性挂起通知（「等待窗口回到前台…」），恢复可见后重新计 30s，结算或 `dispose()` 立即清理监听与定时器。

### 6.1 错误码

- parse：`empty` `too_long` `multiline` `control_char` `second_command` `unsupported_input` `bad_id` `unsupported_flag` `duplicate_flag` `bad_raw_base` `mixed_refs` `unsafe_url` `unsupported_host` `unsupported_provider` `ambiguous_pair` `script_too_large`
- fetch：`network` `timeout` `http_error` `too_large` `redirect_rejected`
- verify：`bad_json` `duplicate_json_key` `proto_key` `manifest_not_object` `manifest_conflict` `manifest_bad_field` `unknown_manifest_key` `unsafe_sheet_path` `bad_sprite_version` `manifest_atlas_mismatch` `bad_atlas` `id_mismatch` `hash_mismatch` `size_mismatch` `bad_image` `animated_image` `bad_zip`
- store：`exists` `conflict` `limit` `not_found` `corrupt` `unsupported_schema` `io_error`
- 任务/请求：`busy` `cancelled` `invalid` `token_expired` `token_invalid` `unsupported`

## 7. 解析与 provider

解析只在主进程做（渲染端只传 ≤4096 字符原文，入口另设 4 KB UTF-8 字节帽）。解析结果只是「typed plan」，**不含可执行语义**：任何输入都不会触发 shell、npx、npm、curl 或 eval。

- Awesome Codex Pet：`npx --yes @legeling/codex-pet[@x.y.z] install <pet-slug--author-slug> [--force] [--no-stats] [--raw-base <url>]`；`--raw-base` 只认 `main` 或完整 40 位提交号的 `raw.githubusercontent.com/legeling/awesome-codex-pet/<ref>`；历史 shell 写法（含 `--proto '=https' --tlsv1.2`）作为惰性语法识别；详情页 `https://codexpet.top/pets/<id>`。
- Petdex：`npx petdex[@x.y.z] install <slug>`、`petdex install <slug>`、`curl -sSf|-fsSL https://petdex.dev/install/<slug> | sh|bash`、详情页 `https://petdex.dev/[zh/]pets/<slug>`。安装脚本只当文本读（≤2 MiB），抽取 `assets.petdex.dev` 上同目录、同查询串、唯一一对资源；两种命名形态都认且后缀必须成对（`petjson.json`+`sprite.webp`、`petjson-v2.json`+`sprite-v2.webp`）。Petdex 清单声明的 `spritesheetPath` 是安装后的逻辑名（官方脚本 `curl … sprite-v2.webp -o "$PET_DIR/spritesheet.webp"`，2026-12-02 实抓 `https://petdex.dev/install/boba` 与 `/install/mochi`），所以校验按版本核对**下载文件名**（V2 ↔ `sprite-v2.webp`、V1 ↔ `sprite.webp`），且声明名扩展名必须与图集实际格式一致（`.webp` 配 WebP、`.png` 配 PNG，否则 `manifest_atlas_mismatch`），入库统一用声明名；acp 与本地 ZIP 仍要求声明名 == 实际文件名。
- Codex Pets（codex-pets.net，v572，用户指定第三渠道；npm `codex-pets` 0.3.0 源码实证）：`npx [-y|--yes] codex-pets[@latest|@x.y.z] add <slug>`、`codex-pets add <slug>`。resolve 两跳——`GET https://codex-pets.net/api/pets/<slug>/share-data`（`pet.id` 必须与请求 slug 严格一致）→ `downloadUrl`（只认同站绝对 https URL 或 `/` 开头相对路径，缺省 `/api/pets/<id>/download`，pathRe 锁 `/api/pets/<id>/download`）→ 单 ZIP（≤20 MiB）内恰 `pet.json` + `spritesheet.webp`（petZipRead 成对校验复用本地导入链）。无上游校验和 → `warnings=["no_upstream_checksum"]`（Petdex 同款）；`share-data.displayName/ownerName/spriteVersionNumber` 作展示元数据，图集版本仍按尺寸判定。
- 裸 slug → `requiresProviderConfirmation`，由用户在 UI 二选一后带 `provider` 重发。
- 其它形态与 codex-pets.net 的 URL/分享页写法（无 URL 结构证据，命令除外）→ `unsupported_provider`（提示复制画廊当前命令）；形如 `curl … <url> | sh|bash`（不含其它 shell 元字符）但 URL 主机不在允许列表时判 `unsupported_host`，缺少 `https://` 协议（含协议相对 `//host`）时判 `unsafe_url`，不落入 `second_command`；URL 合法但参数/形状没命中已识别形态（如非官方的 `-sSL`）→ `unsupported_input`（同是一条命令，不报 `second_command`）。
- manifest：拒绝重复 JSON 键、原型污染键、NaN/Infinity、未知顶层键、控制字符与双向控制符；`spritesheetPath` 只允许三个固定文件名；声明版本必须与实际图集尺寸一致（在线来源不一致即拒绝；缺版本的历史 V2 仅本地导入可显式规范化并提示 `legacy_v2_normalized`）。id 归一化是同款先例（#672，仅本地导入传 `opts.allowIdNormalize`）：id 不过 safePetId 时先归一 id 本身、再归一 displayName——NFKC → 小写 → 非 `[a-z0-9]` 连跑折叠为 `-` → 掐头尾 `-` → 截 128；结果仍须过 safePetId 全量校验（含 Windows 保留名），成功则采用归一 id、返回对象带 `idNormalized:true`、服务层转 warnings `id_normalized`，归一不出（id 缺失且 displayName 纯中文）仍 `manifest_bad_field`（petdex 全量 5407 份清单实测 248 只 id 违规：大写/空格/下划线/冒号/纯中文/缺失，此前一律拒杀）；在线三渠道（acp/petdex/codex-pets）不传该 opt、行为零变化，install 对 local 条目经 verifyAssetsWithHead 重校验时传同一 opts，归一化确定性保证 plan 与 install 的 id 一致、不触发 `id_mismatch`。

## 8. 下载与校验

- 传输：Node `https` + 自定义 `lookup`（解析出的全部地址逐个过公网判定，只把合规地址交给连接），TLS 校验默认开；重定向 ≤3 跳且每跳重验主机、路径与解析（`Location` 归一化前先做原始串预检，绝对与协议相对 `//` 形态均拒绝显式端口、点段、编码分隔符、fragment 与控制符）。不走系统代理（代理环境下下载失败属有意降级，与仓库既有联网链一致）。
  - **fake-ip 兼容**（v554 真机验收发现）：本机 TUN 代理（Clash / Mihomo / sing-box）的 fake-ip 模式会把一切域名解析到 `198.18.0.0/15`，严格公网判定下画廊安装必然失败。守卫只对这一个段单独放行：它不是内网编址、公网不可路由，端到端安全仍由 TLS 主机名校验保证；其余私网 / 回环 / 链路本地 / 组播 / 其它保留段照旧拒绝，解析结果混入任何其它非公网地址整条拒绝。
- 唯一联网目标：`api.github.com`（解析画廊 main 的提交号，钉住后续全部资源）、`raw.githubusercontent.com/legeling/awesome-codex-pet/<sha>/…`、`petdex.dev/install/<slug>`、`assets.petdex.dev`、`codex-pets.net/api/pets/<id>/share-data` 与 `/api/pets/<id>/download`（v572）。请求头只有固定 UA 与 Petdex 资产的固定 `Referer` 常量。
- 限额：总时限 20s、空闲 30s、index/manifest ≤256 KiB、脚本/HTML ≤2 MiB、图集 ≤16 MiB、单 ZIP ≤20 MiB（codex-pet-share）；流式累计超限即断；`content-length` 只作展示不作安全依据。并发：全局 2、每窗口 1（在途 resolve、本地导入与安装任务共用名额，超限回 `busy`，取消或出错时释放槽位）。在途 resolve 与本地导入按窗口登记：窗口销毁、主帧整页导航、模块热换或退出时同步中止，中止后迟到的结果不再签发令牌。
- 校验链：sha256、字节数、`pet.json.id` 与请求 id、声明版本、声明宽高逐项对账 → 头部解析（格式、尺寸、动画位：WebP 的 VP8X 动画位与 APNG 的 `acTL` 一律拒绝）→ 真实解码确认尺寸 → 落盘。失败保持旧宠物可用，不落盘；新包（resolve 时不存在，`expectedRev:0`）即使带 `replaceApproved:true` 也正常落盘，仅预期替换既有包（`expectedRev > 0`）而目标在下载期间被删时拒为 `conflict`。
  - 真实解码的分工（v554 真机验收修正）：PNG 用 Electron `nativeImage`；**WebP 不在 `nativeImage` 的支持范围（只有 PNG/JPEG），改由发起请求的可信窗口渲染进程用 Chromium 解码器（`createImageBitmap`）对账宽高**——主进程先过头部与声明尺寸，再把字节以 base64 嵌进 `executeJavaScript`（只嵌 base64 与固定 MIME，`userGesture=false`，位图读完宽高即 `close`）；窗口中途销毁 / 导航 / 15s 超时 / 宽高不符一律 `bad_image`，不静默退回只查头部。不新开窗口、不落盘、不走网络。修正前两画廊的 WebP 图集全部被拒（`bad_image decode`），单元测试因替身「什么都能解」而全绿。
- ZIP（本地导入只收 `.zip`）：先 `stat` 再非阻塞 `open` + `fstat`，循环有界读至 EOF 或超过 16 MiB（超限回 `bad_zip`）；只信 central directory；根目录两文件或单一顶层目录两文件布局；拒绝 zip64、加密位、条目 >128、多余条目、重复名、大小写折叠冲突、危险路径、symlink/设备、CRC 不符、local/central 不一致、解压超限（单条 16 MiB、总量 32 MiB、压缩比 >100×）。`__MACOSX/` 前缀条目（AppleDouble 资源叉残留：目录条目与 `._*` 文件条目，前缀匹配不区分大小写，#672——petdex 官方 zip 由 macOS 用户打包、实测含 `__MACOSX/._pet.json`，曾整包误拒 `bad_zip`）在布局裁决中忽略：永不提取、不参与两文件布局裁决，但仍过结构校验（加密位/方法/超限/重复名命中任一依旧整包拒绝）；其余多余条目照旧拒绝，顶层名为 `__MACOSX` 的普通文件（无斜杠）不匹配前缀、仍按多余条目拒绝；忽略只认根级前缀，单一顶层目录布局下嵌套的 `<顶层目录>/__MACOSX/…` 仍按多余条目整包拒绝（实测语料均为根级）。
- 不发画廊安装统计，不存凭据。

## 9. 渲染端架构

分片（字典序加载，全部在 `06-instance-*` 之前，顶层零副作用）：

| 分片 | 职责 |
|---|---|
| `05-pet-client.js` | 文档级客户端单例 `zuPetClient`：探测能力、请求封装与超时、快照缓存、推送去重、分块重组与哈希复核 |
| `05-pet-library-ui.js` | 「我的宠物」卡、添加弹窗、文案映射 |
| `05-pet-sprite.js` | Sprite adapter、Animator、解码缓存（引用计数）、共享指针追踪、几何 |
| `05-pixel-mascot.js` | 既有 actor/物理/交互；新增 sprite 分支、悬停、拖拽方向、环视接线、自由停放 |

### 9.1 几何

- 格 192×208、8 列；`k = clamp(round(scalePercent×6/100), 3, 9)`，缩放 `k/16`，画布 `12k × 13k`（100% → 72×78，与原生 actor 同宽）。
- 脚底锚点取源坐标 (100, 182)；地面与叠塔只认锚点，不用逐帧包围盒底边（失败帧故意下沉 6px、跳跃帧离地），也不用整格。不透明包围盒用于命中与地面间距（运行时对 idle 首帧做一次 alpha 扫描，失败回退静态值）。
- 像素素材关闭平滑并整数定位；非像素素材保持平滑。解码后尺寸必须恰为两种合法图集之一。

### 9.2 Sprite adapter

- adapter 只返回绘制结果与几何，不拥有移动、碰撞、拖拽、叠塔与生命周期（这些仍在共享 actor）。
- 不自开 rAF/定时器：帧推进挂在既有 100ms 拍，帧或位置变化才重绘；解码缓存按 `petKey:sha256` 共享并引用计数，窗口关闭/销毁释放；换代后在途解码结果丢弃。
- 素材回执：`zuPetClient.loadAsset(key, sha256, done)` 在发请求前即按 `key:sha256` 登记在途会话与 waiters 队列，合并同键并发请求，重组完成或失败后统一广播全部 waiter 且只清一次定时器（`chunk-end` 进入异步 sha256 复核前先关闭分块接收并清掉看门，复核回调核对 `pendingAssets[ck] === pending` 槽位身份，防重复 `chunk-end` 或并发超时污染缓存与 waiter）；`done` 收结果对象 `{ok:true, blob, cached}` / `{ok:false, error}`。适配器解码完成时回调一次 `onReady(adapter)`（命中解码缓存时同步），失败时回调一次 `onError(code, adapter)`（带一次性与 dispose 守卫，同步/异步与共享槽多 waiter 均只通知存活方；`bad_atlas` 立即关闭异常位图）；缩略图在 `onReady`/`onError` 中用回调传入的适配器释放引用。解码落定时按实际图集高度钳制 `animator.version`（V1 位图不启用 V2 环视），`draw()` 兜底不越界。
- Animator 语义：悬停 300ms → 挥手（冷却 4s；点击或拖拽前清计时；仅 idle/running）；拖拽 12px 方向磁滞（右/左跑步、上挥手、下跳跃），停 250ms 定格；环视 16 向、半径 220（设置 100–500）、退出 +50、8px 死区；同一轮成功只庆祝一次（去重表有界）；拖拽中的成功待松手且同轮有效才播；隐藏/减少动态时不补播；系统「减少动态效果」下不播循环帧但展示当前基底姿态的静态首帧（`failed`/`waiting`/`running`/`idle` 对应行 col 0，与 `specs/pixel-mascot.md` 口径一致；`hidden` 仍冻结待机首帧 `{row:0,col:0}`）；帧截止按单调时间推进，不逐帧追赶。
- 状态映射：`thinking/typing/building/compacting/subagent → running`、`waiting → waiting`、`failed/error/ratelimit → failed`、`success → review 一次`、`abort → idle`；**缺数据不等于失败**。

### 9.3 宿主信号

- 轮身份 `turnKey = sessionId + ":" + turnId`（取渲染桥 tracker 的 turnId，与页面 `data-turn-id` 同源；不是数据库 `turn_id`）。成功庆祝按 turnKey 幂等，重挂/重绑不补庆祝；没有 turnId 的成功不庆祝。
- 等待确认：宿主只有「最后一个活动工具行 `pendingApproval`」的近似投影（多工具并行可能漏），本版据此映射 `waiting` 并在文档标注局限；超时/限流无信号，不推断。
- 取消（`completedInterrupted`）映射 `abort`：中性、不庆祝、不借失败姿态。

### 9.4 交互仲裁

优先级（高 → 低）：隐藏/销毁/减少动态 > 拖拽 > 错误/等待/一次性成功 > 悬停 > 任务姿态基底 > 环视 > idle/睡眠。拖拽期间底层状态照常更新，松手回落最新状态。`pointercancel`、`lostpointercapture`、窗口失焦、页面隐藏、销毁都走统一的结束拖拽出口并释放 capture，被取消的自由拖拽不落盘 `freePositions`。窗口失焦期间拒绝新的悬停与环视输入，恢复焦点后恢复正常。减少动态下悬停/环视/方向动画与帧循环禁用、工作态仅展示当前基底静态首帧，拖放可用。

### 9.5 自由停放

`placement:"free"` 对全部启用的宠物统一生效：每个可见主窗口每只一个 actor，窗口级舞台，不做叠塔物理，只在安全边界内（避开 48px 标题栏拖拽区、活动输入矩形、菜单与互动卡）。从 `composer` 切至 `free` 时沿用已记录的活动输入卡锚点并在锚点变化时对非拖拽 actor 重跑落点避让；多分栏下共享舞台只投射锚定会话姿态，次要分栏仅更新自身 `bySid` 状态（上限 32，超出淘汰最旧），不踩踏活跃态或中断庆祝；同会话直接 `success → success` 不触发庆祝。**只有第三方宠物（库键）的停放位置持久化**（`freePositions`，按窗口/布局归一化、不持久化窗口 ID）；原生宠物没有库键，会话内拖到哪停在哪，重启后回默认铺开。窗口缩放、DPI、分屏变化重新钳位；设置卡「重置位置」清空 `freePositions` 后调用全局 `zuMascotFreeReset()`（存在时）于下一拍重铺全部 actor（第三方配置取不到即落默认槽位），配置推送中 `freePositions` 键数由 `>0` 变为 `0` 时亦自动重铺；关闭后恢复输入卡舞台；预览与移动远控页不挂。

### 9.6 配置写入串行与意图队列

- 宿主插件请求通道按窗口状态周期轮询收取（有焦点 1s / 失焦可见 5s），同一拍内对「我的宠物」卡的连续操作若并发发出多条 `pet-config-set`，会携带相同 `expectedRevision` 导致后到请求 `conflict`。
- 渲染端 `05-pet-library-ui.js` 在 `petLibSetConfig` 之上维护单一在途槽与单槽待发意图（`petLibCfgInFlight` / `petLibCfgPending`）：同一时刻只允许一条 `pet-config-set` 在途；在途期间到来的新写入（宠物启停、停放位置、缩放/半径滑块松手、悬停/环视复选框、重置位置、弹窗「立即启用」、预设「全员休息」）不立即发送，仅保留最后一条意图函数，待在途请求结算（成功或失败均触发）后再基于当时最新的 `zuPetClient.get().config` 求值并发送。
- 宠物启停意图按「当前已落盘配置 + 在途/待发意图」推导目标态（启用或停用），发送时对最新 `enabledCustomIds` 做增量增删（目标态已满足时跳过冗余写入），从而保证连点两只不同宠物合并落盘、同一键快速连点最终与末次点击一致、排队期间不出现虚假 `conflict` 提示；仅真正失败的请求按既有口径提示并刷新。
- 上限校验与 `petLibInFlightAdds` 归属：启用第三方宠物时，若在途且在途操作未释放名额、当前键未在途待增，点击期保留一次 `zuMascotCapCheck(1)` 预检；所有延后到发送时的启用意图在发请求前仍按最新配置再执行一次 `zuMascotCapCheck(1)`（不通过则提示上限文案、不发请求）。`petLibInFlightAdds` 仅在真实发起启用请求前登记、该请求结算回调内（拉起下一条排队意图前）释放，排队中的意图不提前入表，保证原生花名册读取到的在途待增计数不失真。

## 10. 宿主能力矩阵与错配

| 场景 | 行为 |
|---|---|
| 旧冷主进程 + 新渲染端 | 没有旗标 → 首次探测即判不支持，入口不渲染、此后零请求；原生宠物照常 |
| 新主进程 + 旧渲染端 | 主进程不主动推送（无订阅者无害） |
| 模块文件缺席/加载失败 | 回执 `kind:"unavailable"`，UI 提示需完全重启 |
| 旧 loader（无热换循环） | 首次安装/更新需完全重启（与既有热模块引入时的语义一致） |

## 11. 性能预算

- 关闭宠物库或未启用自定义宠物时零新增监听、零定时器、零绘制。
- 环视追踪器在 document 级最多 1 个监听，仅在存在「可见 + 启用环视 + V2 + idle」宠物时挂载；监听数不随宠物数增长。
- 素材分块推送每块 256 KiB 且逐块等待送达，不在流式输出期间连发大脚本。
- 诊断探针 `window.__zusageDiag.pet`（原地更新）：监听/定时器/rAF/tick/绘制计数、actor 数、环视激活、解码缓存字节。验收口径：同机同任务下空闲增量 CPU ≤1 个百分点（记录采样方法），隐藏时无动画计时器。

## 12. 验收对账

| 场景 | 必须结果 |
|---|---|
| V1/V2 图集（真实 gallery fixtures + 合成夹具） | 实际解码、尺寸、版本一致、动作不裁切、未用格透明；V1 不访问额外行 |
| 现有六宠、旧配置、预设、移动远控 | 无数据丢失，默认与旧阵容不变，原生行为不退化 |
| 三画廊当前命令、历史写法、链接、slug、本地 ZIP | 不执行命令；可信下载、进度、取消、重试、署名正确 |
| 本地 ZIP 含 `__MACOSX/` 残留条目、清单 id 需归一化（大小写/空格/下划线/冒号/纯中文/缺失，#672） | 残留条目不提取、不参与布局裁决、整包可导入；id 归一成功带 `id_normalized` 提示安装，归一不出（id 缺失且 displayName 纯中文）仍 `manifest_bad_field` 拒绝 |
| 恶意命令、私网重定向、DNS 重绑定、伪 URL、ZIP 穿越/链接/重复/炸弹、假图、哈希不符 | 全部安全拒绝，无系统命令、无外发凭据、无落盘污染，旧宠物保留 |
| 两窗口并发安装/删除、重复、替换、崩溃 | 串行、幂等、原子回滚、重启恢复、只删目标 |
| 悬停、快路过、冷却、拖拽取消、16 扇区 | 无误触、无抖动、释放 capture；V1 正确降级 |
| 思考/工具/生成/压缩/等待/成功/失败/取消/切会话/多任务 | 状态映射准确、不重复庆祝、不跨会话、不因对账打断 |
| 输入卡按钮、队列、菜单、叠塔 5 层、自由位置、缩放/DPI | 不遮挡输入与宿主菜单，物理保留，停放/恢复正确 |
| 开关/切窗/预览反复、hidden/blur/减少动态 | 无残留监听/定时器/rAF/DOM；解码缓存释放 |
| 深浅主题、中英、窄屏、键盘焦点、50–150% | 与设计 Token 一致，无溢出，可操作 |
| 首装/更新/已装、网络失败、卸载豁免 | 原安装器结果优先级不变，不自动重启 |

## 13. 决策记录

- 素材范围取「仅本地导入」：同人角色授权未确认、画廊素材 CC BY-NC，均不可公开分发。
- 配置放主进程文件而不是 localStorage：需要跨窗口 CAS，且旧冷主进程必须能表达「不支持」。
- master 保持由有效选择派生（`rosterAny || customAny`）：现有设置页没有独立总开关，「全员休息」即既有的全关语义；不为本功能新增总开关。
- 传输选 Node https + 自定义解析绑定：Electron `net.request` 拿不到实际连接地址，无法满足防重绑定。
- 图集经分块推送而不是 `file://` 直读：宿主页的 CSP 与 file 加载行为未取证，分块推送不依赖它们。
- 破坏性确认（移除、替换）沿用既有 `zuConfirm`。

## 内置素材包（v558）

- 分发：素材字节以 base64 内嵌于 `src/pet/07-builtin-asset.cjs`（拼接进 `pet-library.cjs`，随包分发；旧版解包器只放行 `.py/.cjs/.js` 顶层文件，内嵌不触碰分发清单与解包契约）。素材来源、授权决定与联系渠道见 `THIRD_PARTY_NOTICES.md`。
- 种子安装：服务创建时（默认装配默认执行；测试与替代装配以 `builtinSeed: false` 显式关闭）幂等落库——
  - 幂等键：库内已存在同 key（`local-glm-girl`）的包一律不覆盖（含用户自己导入的同内容/异内容）；
  - 校验：先校验内嵌字节整体的 SHA-256（钉死常量），再比对 zip 内 manifest/atlas 的 SHA-256 与字节数（内容指纹即校验，不做渲染端真实解码——内置字节随发布链走、开发期已过全链验收）；
  - 标记：用户主动移除该 key 后写 `<库根>/builtin-state.json` 的 `removedKeys`，此后不再重播；文件读写原子（tmp+rename），损坏按无标记处理。
- 默认不启用：种子只落库不改 `enabledCustomIds`。横幅按 key 识别（store 不落来源字段）：用户自行导入同键包（内容相同键即相同）也会匹配横幅——行为等同启用该包，视为可接受边界。渲染端「我的宠物」卡在该 key 在库、未启用且未关闭提示时显示一键启用横幅（「内置宠物「…」已就绪」），启用走与列表开关完全相同的 toggle 路径（上限校验、在途防护同款）；关闭标记存 localStorage `zusage3.petBuiltinHint`，纯展示偏好。
