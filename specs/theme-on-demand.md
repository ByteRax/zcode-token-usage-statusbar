# RaxBox Theme Engine 按需下载与 SnowTale 独立热更新规格

状态：P1 定稿（2026-12-17，基线 `f2369b1e`，工作包 `RaxBox-Theme-OnDemand` 的 WORKFLOW／CONTRACT／RELEASE／VERIFY／cases.csv）。
本文件冻结跨模块接口：包模型、清单、锁与配置文档、主进程动作、隔离世界桥协议、错误分类、UI 状态机与用例映射。
实现与审查以本规格为准；确需变更先改本规格（在工作树内，本地不提交）。与 CONTRACT.md 的出入统一记在 §2。

## 0. 目标与不变量

目标：主插件包不再携带 Pixi 与 SnowTale 主题代码；常驻 Core 只保留目录、缩略图、设置入口、通用生命周期、存储、下载与外部冲突探测；
Pixi／FX／SnowTale 作为独立包按需下载到 `<data root>/raxbox-theme/assets`，在隔离世界执行，可单独发版、同 PID 热换、失败回滚。

不变量（任何阶段不得破坏）：

1. 默认主题 `builtin.native` 零网络、零引擎读取；未安装主题时启动与打开面板都不触发主题网络请求（T01）。
2. 下载内容只在隔离世界（`webContents.executeJavaScriptInIsolatedWorld`，world id `1010`）执行；主进程不 `require`／`eval`／`Function` 任何下载字节；下载内容拿不到 `window.zcode`、Node、插件请求队列或任意 IPC（RELEASE「隔离执行」、T25）。
3. 清单必须全部校验规则通过才允许安装；本地对象每次载入前重新核对实际字节与清单摘要链（T11、T12）。
4. 配置写入单次原子提交：提交前原版本始终可用；任何失败路径不修改活动锁（T14、T16、T18）。
5. 严禁削弱清单校验链（结构、时序、摘要与来源白名单）；生产构建拒绝测试信任根与占位地址（RELEASE §8）。
6. 禁止历史迁移与双轨：旧 `theme-engine.js` 交付链、主世界执行链、config v1 读取与迁移代码全部删除，不保留兼容分支；旧 v1 配置文件原样保留并走「重置主题配置」修复入口，不迁移。
7. 保留已发布的其他功能：状态条、额度、速度、统计、设置、插件更新链行为不变（T28）；PC4 宠物前景槽位让位逻辑保持。
8. 仓库规则：Python 3.8+ 标准库、原生 JS/CJS、不加运行时 npm 强依赖；不提交、不推送、不发布、不重启在用宿主。

## 1. 术语

| 术语 | 含义 |
|---|---|
| Core | 随主插件分发的常驻主题代码（overlay `05-theme-*` 残留分片、`theme-store.cjs`、`theme-contract.cjs`、`theme-json.cjs`、`domain-theme.cjs`、`theme-trust.cjs`） |
| 包（package） | 单文件 JS 工厂，`id@version` 唯一标识，原始字节按 `rawSha256` 寻址存放 |
| 主题（theme） | 目录里的可应用单元，指向入口包并声明依赖闭包；`builtin.native` 为常驻默认主题，不在目录内 |
| 锁（lock） | 一次成功应用钉住的包集合（主题、版本、每包摘要）；配置文档用 `lock.digest` 引用 |
| 隔离世界 | 与宿主主世界共享 DOM、JS 全局隔离的执行环境（world id `1010`） |
| 桥 | Core（主世界）与主题实例（隔离世界）之间带随机数的 `postMessage` 通道 |
| 操作（operation） | 一次 `prepare`（apply／update／redownload）的内存状态机，含进度、取消与一次性试用令牌 |

## 2. 与 CONTRACT.md 的出入记录

| 条款 | CONTRACT 原文 | 本规格 | 理由 |
|---|---|---|---|
| 宿主几何 | Core 提供「受限的 surface 快照」API 给主题 | **宿主几何读取与判定网关整体随 SnowTale 包分发**；Core 只保留外部冲突探测 `zuThemeExternalState`（约 1 KB，源码共用，构建器内联进包），用来沿用现网「检测到其他主题扩展时不可选」；宿主几何网关 `zuThemeReadWorkspaceGate` 不进 overlay（勘误 2026-12-17：Core 没有调用方，视图是否就绪由包内网关在挂载时判定） | `05-theme-host.js`＋`05-theme-host-watch.js` 共 58 KB，留在常驻侧必然超过 137000 B 上限（估算 152–159 KB）。隔离世界与主世界共享 DOM，包内直接读 DOM 不损失几何精度（H01–H32 用例原样迁入包测试） |
| 设置校验 | 「带校验的设置」 | 设置结构描述以纯数据 JSON 包（`snowtale.schema`）随主题分发，主进程据此校验，不执行主题代码即可写入 | 主进程不能执行下载代码；配置文档校验必须在主进程完成 |
| 重置入口 | 「展示默认主题及修复入口」 | 修复入口包括：重新下载（对象损坏）、回滚（提交后异常）、重置主题配置（文档不可用，旧文件备份保留） | 旧 v1／损坏文档若只能保留不能重置，面板将永久不可用 |
| 触发词 | 面板状态「☁ 应用／检查中／下载中 36%／校验中／正在应用／使用中」 | 照用，另加「已下载」「可更新」「已暂停（回滚）」三个展示态 | 回滚与已安装未启用需要可见状态 |

## 3. 包模型

### 3.1 包工厂格式

每个包是单文件 UTF-8 JS，形如：

```js
/* raxbox-theme-pkg <id>@<version> */
(function (__raxRequire, __raxExports) {
"use strict";
/* 源码按层序拼接，顶层函数互相可见 */
__raxExports.X = X;
})
```

- 包内通过 `__raxRequire("<id>@<version>")` 取依赖的导出对象（冻结），只能取清单 `deps` 里声明的依赖。
- 顶层不允许出现裸赋值到全局；构建工具用 Node `vm` 空沙箱加载校验「无全局泄漏、导出面正确」。
- `id`：`/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/`；`version`：严格 `主.次.修`（`/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/`）；主题 id 不得以 `builtin.` 开头。

### 3.2 首批包与依赖拓扑

| 包 | 版本 | deps | 内容 | 导出面 |
|---|---|---|---|---|
| `pixi` | `8.23.0` | 无 | `src/theme-engine/vendor/pixi.js/8.23.0/rax-pixi.iife.js` 原样（顶部加 MIT 许可注释）＋ 11 名导出 | `Application, Container, Sprite, Graphics, Texture, CanvasSource, Shader, RendererType, Rectangle, Mesh, Geometry` |
| `fx` | `1.1.0` | `pixi@8.23.0` | `src/theme-engine/` 下 runtime／motion／integration／renderers／shaders 及 FX 入口 | `raxCreateThemeFxRuntime`、`raxCreateShaderLayer`、`raxCreateSurfaceRegistry`、`raxCreateInstancedQuadBatch` |
| `snowtale` | `1.5.5` | `pixi@8.23.0`、`fx@1.1.0`、`snowtale.schema@1.1.1` | 雪场景引擎源＋原 overlay 雪专属分片＋场景宿主／设置界面／入口 | `pkg`（见 3.3） |
| `snowtale.schema` | `1.1.1` | 无 | 由 `src/theme-pack/snowtale/01-config.js` 的 `zuSnowSettingsSpec()` 生成的纯数据 | `schema`（见 7.3） |
| `frostrink` | `1.1.2` | `frostrink.schema@1.0.2` | 冰霜待机场景源＋原 overlay 雪专属分片同构（场景宿主／设置界面／入口） | `pkg`（见 3.3） |
| `frostrink.schema` | `1.0.2` | 无 | 由 `src/theme-pack/frostrink/01-config.js` 的 `zuFrostRinkSettingsSpec()` 生成的纯数据 | `schema`（见 7.3） |
| `fixture.rain`（仅测试） | `1.0.1` | `pixi@8.23.0`、`fx@1.1.0` | 夹具主题，用于共享依赖与并发用例；测试夹具的版本从本表（`scripts/theme_pkg.py` 的 PACKAGES）读取，不另存映射（`tests/helpers/theme-fixtures.cjs` `rainVersionFor`） | `pkg` |

主题 `snowtale`：`entry = "snowtale@1.5.5"`，`packages`＝其传递闭包。主题 `frostrink`：`entry = "frostrink@1.1.2"`（纯 Canvas2D，零 pixi/fx 依赖）。

版本沿革：主线已发布 `fx` 1.0.1 与 `snowtale` 1.0.1（PR #989，2026-12-18，生产目录序号 3）；`fx` 1.0.1→1.1.0 与
`snowtale` 1.0.1→1.2.0 是 SnowFX v2（`specs/snowtale-scene-v2.md` §9）的组合更新——场景包的新能力依赖 FX 的新导出，
所以依赖锁同时前移（自 1.0.0 起装的用户同样只补 fx 与 snowtale 两个对象）；同版本不同内容一律判 `version_conflict`，
内容变了必须升版本。1.2.1（全局规则：动画忽略系统「减少动态效果」）、1.2.2（宿主重读风暴回压）、1.2.3（输入框卡片角的形状跟
`corner-shape` 走）、1.2.4（SnowFX v2.1 R2，`specs/snowtale-scene-v2.md` §10；与前三批合流后一起发布）与 1.2.5（雪球直接拖拽与甩出砸散、伙伴下地面散心与搭梯子回檐口、摆件拖出输入框，
同文 §11–§13）都只改场景包，依赖锁不动。首批只有一个可下载主题。

### 3.3 主题入口导出面

```js
__raxExports.pkg = {
  hostApi: 1,                       // 与 Core 的桥协议主版本
  id: "snowtale", version: "1.3.2",
  meta: {
    capabilities: { required: ["dom", "canvas2d"], optional: ["audio"] },
    channels: ["foreground", "interaction"],
    settingsKey: "snowtale",
    statsMetrics: ["landedFlakes", "snowmenBuilt", "cleansCompleted"]
  },
  activate: function (boot) { return instance; }   // instance: { handle(message), dispose() }
};
```

`boot`（主进程拼装的脚本在隔离世界里组装后传入）：`{ instance, nonce, themeId, version, lockDigest, lang, tokens, post(message) }`。
`tokens` 是 overlay `ZU_TOKENS` 的纯数据拷贝（`scene`／`color` 两组），`lang` 取 `zh`／`en`：两者由渲染端 Core 随 `theme-load`／`theme-prepare` 请求传入，主进程校验形状（`tokens` 为纯对象，深度 ≤ 4、节点总数 ≤ 256——两顶层组＋全部键，现行 `ZU_TOKENS` 载荷为 88 节点（28 scene＋29 color＋29 fallback＋2 组）、值限定字符串／有限数／布尔／null，字符串 ≤ 64 字符）后以 JSON 字面量嵌进引导脚本，不另存常量。（2026-12-17 勘误：原上限 64 连现行载荷都拒，真机点「应用」即「操作失败」。）
主题代码不得假设任何插件主世界全局（`instances`、`state`、`pluginRequest`、`PC4_ENV_FX_SLOT`、`zuMascotEnvFx` 等）；这些输入全部经 `boot` 或桥消息提供。

### 3.4 源码布局

```
src/theme-engine/            FX 包源码（vendor/、runtime/、motion/、integration/、renderers/、shaders/、index.js）
src/theme-pack/snowtale/     SnowTale 包源码（按文件名序：00-winter-shapes、01-config、02-core、03-runtime、04-coordinator、05-host、
                             05a-host-gate、06-host-watch、07-document、10-snow-physics、11-render、12-snow-audio、13-engine-bridge、14-snow-input、
                             15-snow-pack、16-wind-field、17-mpm-solver、18-mpm-patches、19-gpu-mpm、20-scene-host、21-settings-ui、
                             22-mpm-history、23-patch-finalize、24-mpm-auto-mode、25-snow-density、26-wave-mesh、27-dune-layers、28-cornice、
                             29-avalanche、30-plow-dynamics、31-mouse-snow、39-snow-display、40-scene-assets、41-scene-pile-mesh、42-scene、
                             43-decor-layout、44-snow-ladder、45-snow-flake-batch、46-snow-material、47-snow-paint-canvas、48-render-report、90-entry；
                             SnowFX 5.x／5.2 R2 新增分片的契约见 `specs/snowtale-scene-v2.md` §15）
src/overlay/05-theme-*.js    Core 常驻分片（按文件名序）：05-theme-catalog、05-theme-thumbnail、05-theme-external、05-theme-client、
                             05-theme-session、05-theme-draft、05-theme-stats、05-theme-center、05-theme-env-lease

SnowTale 包的源码序列＝`src/overlay/05-theme-external.js`（与 Core 共享的外部冲突探测，构建器去注释后内联在最前）＋`src/theme-pack/snowtale/*.js` 按文件名序；测试加载器按同一规则拼装。
`05-theme-stats.js`（统计去抖与准入队列）留在 Core：包只上报原始增量。
```

宿主几何网关 `05a-host-gate.js` 只属于包（Core 不调用，不进 overlay）；`zuThemeExternalState` 的源码只在 `05-theme-external.js`，包内不得另存副本（`tests/overlay-theme-gate.test.cjs` 静态看守）。

## 4. 清单与信任根

### 4.1 清单原始字节（UTF-8 JSON）

```json
{ "schema": 1, "channel": "stable", "sequence": 7,
  "issuedAt": "2026-12-17T00:00:00Z", "expiresAt": "2027-01-16T00:00:00Z",
  "themes": [ { "id": "snowtale", "version": "1.3.2", "hostApi": 1, "entry": "snowtale@1.3.2",
                "packages": ["pixi@8.23.0", "fx@1.1.0", "snowtale@1.3.2", "snowtale.schema@1.1.1"],
                "name": { "zh": "...", "en": "..." }, "rawBytes": 0, "compressedBytes": 0 } ],
  "packages": [ { "id": "pixi", "version": "8.23.0", "hostApi": 1, "deps": [],
                  "format": "iife-factory", "compression": "br", "assetName": "<rawSha256>.br",
                  "compressedBytes": 0, "compressedSha256": "<64 hex>", "rawBytes": 0, "rawSha256": "<64 hex>" } ] }
```

### 4.2 分发字节（下载到的文件）

下载、校验与落盘的都是清单原始字节本身——没有信封与签名层：GitHub Release 资产
`themes-catalog/<channel>.json` 就是清单字节，客户端按 §4.4 全部规则校验通过才接受。
清单用 `parseThemeJson(text, 262144)` 解析（重复键、原型键、非有限数、尾随数据一律拒绝），字节上限 262144 B。

### 4.3 信任根 `theme-trust.cjs`（运行目录文件，随主插件分发）

```js
module.exports = {
  schema: 1, channel: "stable",
  sources: [ { id: "github", redirectHosts: ["objects.githubusercontent.com"],
               catalog: "https://github.com/<owner>/<repo>/releases/download/themes-catalog/<channel>.json",
               objects: "https://github.com/<owner>/<repo>/releases/download/themes-objects/<assetName>" } ],
  test: false
};
```

- `<channel>`、`<assetName>` 是占位符，由主进程替换；主题下载地址只来自本文件。
- 仓库内跟踪的是**生产信任根**（2026-12-17 配置，上面代码块里的 `<owner>/<repo>` 只是示意）：发布源是本仓库 GitHub Release 的两个滚动标签
  `themes-catalog`（`<channel>.json` 清单）与 `themes-objects`（`<rawSha256>.<br|gz>`），`redirectHosts` 是 Release 资产 302 的落点。
  发布源与发布顺序见 `docs/theme-packages.md` §4。
- `placeholder: true`（占位态）或 `test: true`（开发信任文件）时下载通道为「未配置」（错误 `channel_unconfigured`），已安装主题照常离线运行。
- 开发与隔离实例用 `scripts/theme_pkg.py dev-trust` 生成 `test: true` 的信任文件到仓库外临时目录，部署隔离实例时覆盖运行目录里的这一份。
  内核测试夹具（`tests/helpers/kernel-fixture.cjs`）缺省给未配置替身而不是仓库里的真文件：夹具把真 `https` 模块交给主题域，带着生产信任根跑用例等于打开真实下载通道。
- `release_tool.py preflight` 调 `theme_pkg.py release-inputs`：占位态、`test: true`、非 https 源、占位主机名一律拒绝（T27）；仓库内是生产值，所以真仓库上这一步必须绿。

### 4.4 清单校验规则（`validateCatalog`，全部在主进程执行）

结构错误→整份清单拒绝；不支持类→仅该主题不可安装（`themes[i]` 记原因）。

| 规则 | 结果 |
|---|---|
| `schema !== 1`、`channel !== trust.channel`、`sequence` 非 ≥1 安全整数 | `catalog_invalid` |
| 时间不是 `YYYY-MM-DDTHH:MM:SSZ`；`expiresAt <= issuedAt`；`issuedAt > now + 5min` | `catalog_invalid` |
| 主题 id／包 `id@version`／`assetName` 重复或主题闭包里同一包 id 出现两个版本（歧义） | `catalog_invalid` |
| 依赖缺失、依赖环、入口不在 `packages`、`packages` 与依赖闭包不相等 | `catalog_invalid` |
| 摘要非 64 位小写十六进制；字节数非正安全整数；单包原始 > 8 MiB 或压缩后 > 8 MiB | `catalog_invalid` |
| `assetName` 不等于 `<rawSha256>.<br\|gz>` | `catalog_invalid` |
| 同一 `id@version` 在任一已接受清单（含本地保存的更低序号清单、活动锁、历史锁）里 `rawSha256` 不同 | `version_conflict`（同版本不同内容），整份拒绝 |
| `now > expiresAt` | `expired_catalog`（拦一切新安装——首装与更新都算；缓存清单过期后列表也不再提示「有更新」；已验证锁离线运行不受影响） |
| `sequence` 小于等于已接受的最高序号且字节不同，或序号相同但摘要不同 | `replayed_catalog` |
| 序号相同且摘要相同 | 幂等，视为「已是最新」，不重复落盘 |
| `format !== "iife-factory"`、`compression` 非 `br`／`gzip` | 该主题 `unsupported_format` |
| 包或主题 `hostApi` 不在 Core 支持列表 `[1]` | 该主题 `unsupported_host_api` |

最高序号与每序号清单落盘 `assets/catalog/<sequence>.json`，只在全部校验通过后原子写入；新序号高于旧序号时活动锁不变（T14）。

## 5. 下载与对象存储

数据根 `app.getPath("userData")/raxbox-theme`：

```
theme-config.json / theme-config.lock / theme-stats.json / theme-stats.lock   （沿用）
assets/staging/<随机>.part          下载与解压的临时文件，异常退出后可回收
assets/objects/<rawSha256>          原始包字节，内容寻址、不可变、0600
assets/locks/<lockDigest>.json      锁文件（含 digest）
assets/catalog/<sequence>.json      已接受清单的原始字节
```

下载规则（主进程自带下载器，依赖经 kernel services 注入 `https`、`zlib`、`crypto`）：

1. 只走 `https:`；每跳校验：无 userinfo、端口等于该源 URL 的端口（缺省即 443）、主机在该源 `redirectHosts` 或源自身主机白名单内；重定向 ≤ 3 跳；否则 `unsafe_redirect`。
   端口取自信任文件的源 URL：生产信任根恒为缺省端口；开发信任文件（`test: true`）可指向 `https://127.0.0.1:8443` 这类本地源，供隔离实例实测。
2. 不转发任何凭据、Cookie 或宿主请求头；固定 `User-Agent`；`Accept-Encoding: identity`。
3. 连接 30 s、总时长 60 s；响应 `Content-Length` 存在时必须等于 `compressedBytes`；流式写入 `staging`，边写边算摘要，超过 `compressedBytes` 立即中止（`too_large`）。
4. 完成后：字节数与 `compressedSha256` 相符，否则 `integrity_failed`，删临时文件。
5. 解压：`brotliDecompressSync(buf, { maxOutputLength: rawBytes })` 或 `gunzipSync` 同参；超限解压被拒绝（`too_large`）；解压后字节数与 `rawSha256` 相符，否则 `integrity_failed`。
6. 落对象：临时文件 → `fs.rename` 到 `objects/<rawSha256>`；目标已存在时重新核对其字节，不符则 `integrity_failed` 且不覆盖。
7. 同一 `compressedSha256` 的并发下载单飞：按摘要共享一个进行中的 Promise，引用计数；最后一个等待者取消时才中止。镜像源只在网络类错误（`offline`、`not_found`、超时、重置）时切换，校验类错误不切换、不重试。
8. 自动重试有界：单源网络错误最多重试 2 次，退避 1 s、3 s（虚拟时钟可驱动）；用户手动重试不受此限。
9. 下载前 `fs.statfsSync(数据根)` 预检可用空间 ≥ `compressedBytes + rawBytes + 16 MiB`；写入遇 `ENOSPC` 归 `no_space`。
10. 首次实际传输字节、缓存命中字节（为 0）由 `theme-prepare` 终态回执给出：`{ transferred, cached }`。

目录内所有路径由摘要、序号、锁摘要派生并经正则校验后才拼接；请求里的任何字符串都不得成为文件路径的一部分（T25）。
目录由域在首次落盘时**递归**创建、`0700`（数据根在首次应用前并不存在——磁盘零初始化；非递归 `mkdir` 在缺父链时报 `ENOENT`、在已存在时报 `EEXIST`，两者都会把首装／二次清单打成 `io_error`）；数据根若由域先建必须是私有目录（存储 worker 的 `private root` 检查），文件一律 `0600`。（2026-12-17 隔离实例实测勘误。）
空间预检在数据根未建时查最近的已存在祖先目录；查不到（平台不支持）则跳过，写入期的 `ENOSPC` 仍归 `no_space`。预检不过时不动网络：除已接受落盘的清单外不落任何文件。

可达性与清理：可达集＝活动锁 ∪ `previous` 锁 ∪ 其余锁文件引用的包 ∪ 进行中操作的目标包 ∪ 仍被窗口载入的锁（主进程按 `webContents` 记账）。勘误 2026-12-17：窗口载入记账只对活动锁有效——文档换锁（切回默认／更新提交／回滚／重置）时主进程即清掉旧锁的记账；渲染端会话在快照到达时销毁旧实例，而主进程收不到「卸载」消息，不清账则旧锁永远充当可达锚点（真机：切回原生后删除主题，面板承诺可释放的字节没有释放，还被误报成「与其他主题共用」）。
删除主题或更新完成后执行一次 GC：先删不可达锁文件，再删不可达对象；清单文件只在无任何锁引用其序号且序号低于当前最高序号时删除。
域启动时清扫 `staging`（仅当目录存在且无进行中操作，删除修改时间早于 1 小时的 `.part`）。

## 6. 锁与配置文档 v2

### 6.1 锁

```json
{ "schema": 1, "themeId": "snowtale", "version": "1.2.0", "hostApi": 1,
  "catalogSequence": 7, "catalogDigest": "<sha256 清单原始字节>",
  "packages": [ { "id": "pixi", "version": "8.23.0", "rawSha256": "...", "rawBytes": 0 } ],
  "digest": "<sha256(规范 JSON，不含 digest)>" }
```

规范 JSON：对象键按 UTF-16 码元序排序、无空白、数组保序；数字只允许安全整数。`digest` 是去掉 `digest` 字段后规范 JSON 的 sha256 十六进制。

载入前核对（每次 `theme-load`／试用都做，不看 mtime）：锁文件在、每个对象是常规文件（非符号链接）、字节数与 `rawSha256` 相符；
锁的 `catalogSequence` 清单在盘且 `catalogDigest` 与其字节相符、清单里对应 `id@version` 的 `rawSha256`／`rawBytes` 与锁一致。任一不符→`integrity_failed`，不执行、显示默认主题与修复入口（T12）。

### 6.2 配置文档

```json
{ "schemaVersion": 2, "revision": 3,
  "activeThemeId": "builtin.native" | "snowtale",
  "lock": null | { ...锁 },
  "previous": null | { ...锁 },
  "runtime": { "quality": "adaptive" | "balanced" | "eco" },
  "settings": { "snowtale": { ...33 键（SnowFX 4.1 起含 `aiWeatherEnabled`、`pointerWindEnabled`，见 §7） } }   /* 勘误 2026-12-17（I5）：原写 37 键，基线 snow 表与 defaults 实为 31 键，逐键对账见 tests/theme-pack-settings-contract（overlay-theme-foundation） */ }
```

精确键集；`builtin.native` ⇔ `lock === null`；非默认主题时 `lock.themeId === activeThemeId`；
`lock` 与 `previous` 不同时存在相同 `digest`；`settings` 的键必须来自静态目录里的主题 id，值是纯 JSON 对象；`revision` 单调递增安全整数。
文档用 `parseThemeJson` 往返校验。默认文档＝原生主题、`lock`／`previous` 为 `null`、`settings` 为空对象。

### 6.3 存储 API（`theme-store.cjs`，经 Python worker 文件锁 CAS 原子替换，沿用现有纪律）

```js
createThemeStore({ root, contract, python, clock })
  .get()                                                          → { ok, doc } | { ok: false, error, revision: null }
  .apply({ protocol: 1, expectedRevision, candidate })              // 仅改 runtime／settings，或切回默认主题
  .commit({ protocol: 1, expectedRevision, themeId, lock })         // 单次原子写入：activeThemeId+lock+previous+revision
  .rollback({ protocol: 1, expectedRevision })                     // previous ↔ lock 互换；无 previous → no_previous
  .reset({ confirmed: true })                                      // 旧文件备份为 theme-config.json.unsupported-<sha256>，写默认文档
  .stats(batch, clear)                                             // 沿用，指标名泛化
```

- `apply.candidate` 精确键 `{ activeThemeId, runtime, settings }`；`activeThemeId` 只能等于当前值或 `builtin.native`（切回默认时 `lock → previous`、`lock = null`）。
- `settings` 校验：键属于已安装主题（有锁即可查其 `snowtale.schema` 对象），值按该 schema 校验；查不到 schema → `invalid_config`。
- `commit` 用**当前文档**的 `runtime`／`settings` 组装候选（不采用下载开始时的快照），再跑 `contract.validate`，最后 CAS；`revision` 不等 → `revision_conflict`。
- `commit` 可带可选的 `settings`：文档里还没有该主题的设置键时写入（域在首次安装时传结构描述的 `defaults`）。试用事件里的 `settings` 同理取 `defaults`——包挂载按结构描述校验设置，键不全即 `invalid mount payload`（勘误 2026-12-17：此前首次安装提交的是空设置，真机新装必 fault）。
- 幂等：目标锁摘要已等于活动锁摘要时不写、直接成功。
- 候选组装后必须再过一次 `validate` 才进 worker。
- 统计：`delta` 为 1–16 个 `/^[a-z][A-Za-z0-9]{0,31}$/` 指标到非负安全整数的映射；清空代际、128 写手逐出沿用。

## 7. 设置结构描述（`snowtale.schema` 包内容）

```json
{ "schema": 1, "key": "snowtale",
  "fields": { "scope": { "type": "enum", "values": ["composer", "workspace", "window"] },
              "density": { "type": "number", "min": 40, "max": 950, "legacy": ["low", "medium", "high"] },
              "flakeSize": { "type": "number", "min": 0.55, "max": 1.65 },
              "buddyPuppy": { "type": "integer", "min": 0, "max": 3 }, "accumulation": { "type": "boolean" } },
  "defaults": { ...33 键 }, "stats": { "metrics": ["landedFlakes", "snowmenBuilt", "cleansCompleted"] } }
```

类型：`enum`、`boolean`、`number`（有限、区间内）、`integer`（区间内整数）。`legacy` 只允许出现在 `density` 上。
`zuSnowSettingsSpec()` 是唯一来源：包内 `validateSettings` 与主进程的通用 `validateSettings(schema, value)` 都从它派生（后者由 `theme-contract.cjs` 实现，按数据驱动）。

SnowFX 4.1（snowtale 1.3.0 / snowtale.schema 1.1.0，2026-12-21）：字段 31→33，新增 `aiWeatherEnabled`、`pointerWindEnabled`
（boolean；1.1.0 时默认 false——核实过 31 键里没有任何等义控制；**snowtale.schema 1.1.1（2026-12-21）起默认 true**，已存盘的显式取值不改写）。主进程校验仍精确键集（33）。**迁移**（`theme-contract.cjs`
`migrateSettings(schema, value)`，声明式迁移表 `SETTINGS_MIGRATIONS`）：旧版精确键集（31）校验通过 → **仅补** schema.defaults
里缺的两个键 → 新版精确校验（33）→ 原子保存（`theme-store.cjs` `migrate(schemas)`：文件锁内对当前字节 CAS 重算）。原值全保留；
出现未知键或非法值不静默吞掉（报 `corrupt_config` 类并保留原存盘字节）；同代重复迁移幂等；写回失败时原存盘不动、5s 节流重试。
回滚：逆迁移只剥**取缺省值**的新键，非缺省值保留并报 `incompatible`；旧包按锁内容寻址配旧 schema，旧校验器不会读到新键。
回归：`tests/theme-snowfx-41-schema-migration.test.cjs`（旧存盘／损坏／重复迁移／降级／下载失败／缓存不匹配）。

## 8. 主进程 `domain-theme.cjs`

冷层 `inject-main.cjs` 只保留最薄注入（服务映射加 `zlib`／`crypto`／`https`／`vm`、`themeServices` 构造、两个执行原语、窗口销毁回调），
全部主题业务在域内。旧 `THEME_ENGINE`／`deliverThemeEngine`／`loadThemeEngine`／热换块／`themeEngineCache` 整体删除。

### 8.1 请求动作（`pluginRequest`，全部带运行时校验，校验失败回 `invalid_request`）

| 动作 | 请求 | 成功回执 | 失败错误 |
|---|---|---|---|
| `theme-get` | `{}` | `{ ok, snapshot }` | `corrupt_config`／`unsupported_schema`（`revision: null`，文档保留） |
| `theme-apply` | `{ protocol: 1, expectedRevision, candidate }` | `{ ok, changed, snapshot }` | `revision_conflict`、`invalid_config`、`io_error` |
| `theme-reset-config` | `{ confirmed: true }` | `{ ok, snapshot }` | `io_error` |
| `theme-list` | `{}` | `{ ok, themes, operations, catalog, channel, diagnostics }`；`themes[]` 每项 `{ id, state, installedVersion, bytes, latest?, reclaimable, shared, failed?, rollback, held?, prefetched?, damaged? }`：`installedVersion`＝普通应用真正会用到的版本（与选锁同一口径，§17.1）；`failed`＝候选的失败记录；`held`＝最新候选是被用户主动回滚的版本 `{ version }`；`prefetched`＝已下载、未试运行的候选 `{ version }`；`damaged`＝归属可确认的坏锁数＋钉着坏清单的在用版本／最新候选数（§17.6、§17.7）；`reclaimable`＝删除该主题实际可释放的未压缩字节，`shared`＝它的依赖同时被别的主题／活动锁引用（删除时保留） | `io_error`（锁目录枚举不了，§17.11） |
| `theme-check` | `{ themeId }` | `{ ok, current, latest? }`（已装版本不比目录旧时 `latest` 为 `null`，与 `theme-list` 同口径；勘误 2026-12-19 #35） | `offline`、`not_installed`、`channel_unconfigured`、清单类错误 |
| `theme-prepare` | `{ protocol: 1, themeId, intent, expectedRevision, lang, tokens }`，`intent ∈ apply\|update\|redownload` | `{ ok, operationId }` | `busy`、`not_installed`、`channel_unconfigured`、清单类错误 |
| `theme-cancel` | `{ operationId }`；或 `{ themeId }`（取消本窗口该主题的在途操作——请求刚发出、面板还拿不到 `operationId` 时用；勘误 2026-12-19 #35） | `{ ok }` | `unknown_operation` |
| `theme-ready` | `{ operationId, token }` | `{ ok, snapshot }` | `unknown_operation`、`revision_conflict`、`io_error` |
| `theme-rollback` | `{ protocol: 1, expectedRevision }` | `{ ok, snapshot }` | `no_previous`、`integrity_failed`、`revision_conflict`、`io_error`（上一个锁的资源此刻读不出，§17.11） |
| `theme-load` | `{ themeId, lang, tokens }` | `{ ok, instance, nonce, lockDigest, version }` | `not_installed`、`integrity_failed`、`unsupported_host`、`init_failed`（非活动主题的锁留着失败记录：自动载入不替用户重试）、`io_error`（资源此刻读不出、健康记录读不出、锁目录枚举不了——§17.1、§17.10） |
| `theme-remove` | `{ protocol: 1, themeId, expectedRevision }` | `{ ok, snapshot?, freed }` | `revision_conflict`、`busy`、`io_error`、`not_installed` |
| `theme-sync` | `{}` | `{ ok, themes: [{ themeId, current, active, latest? }], skipped? }`；每域代至多受理一次（同代重复回 `skipped: true`；拉清单失败、以及其后任一主题操作以错误收场时门闩回滚，同代下次调用重跑——用户取消的操作不回滚；失败后的退避对**每一次**自动调用都生效，§17.5；勘误 2026-12-21：此前只回滚拉清单失败，清单同步成功后更新失败的主题会连停在旧版直到宿主重启）；先枚举已装主题再拉清单——没装过主题的用户零网络；`latest` 仅当目录版本比已装新（与 `theme-check` 同口径），目录已下架或 hostApi 不符的主题不带 | `offline`、`channel_unconfigured`、清单类错误（失败不置位，同代内可重试） |
| `theme-prefetch` | `{ protocol: 1, themeId, expectedRevision }` | `{ ok, operationId }`；操作走 `update` 状态机但 `install` 后即 `done`（`detail.prefetched`） | `busy`、清单类错误、`revision_conflict`（操作内报） |

勘误 2026-12-17：`theme-fault` 动作删除——它在主进程只计数、没有任何行为，fault 只留在渲染端诊断里由面板读取。被删除的主题若正是 `doc.previous`，不再作为回滚锚点：对象照常回收，此后 `theme-rollback` 回 `integrity_failed`（失败关闭，不复活用户已删除的主题）；仍被窗口载入或进行中操作持有的锁照旧不清理。
| `theme-stats-get/add/clear` | 沿用 | 沿用 | `io_error` |

- `snapshot`＝`theme-get` 成功体；任何成功的写操作后对所有主窗口 `broadcastTheme(snapshot)`（同一快照只广播一次）。
- `themeId` 校验 `/^(?!builtin\.)[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/` 且必须在静态目录或已安装锁里出现。
- `theme-prepare` 语义：`apply`＝已安装则直接核对→试用→提交，未安装先取清单；`update`＝用已验证的最新清单（无缓存清单则 `offline`）；`redownload`＝「校验并修复」——先核对锁与全部对象，完好即以 `done`＋`detail.same/checked` 收尾（不试用不提交），有损坏才重取缺失／损坏的对象并照旧试用＋提交（终态 `detail.repaired`）。面板入口统一叫「校验并修复」，内部意图不变（§16.5）。
- 同一窗口同时只允许一个操作（`busy`）；不同窗口可对同一主题并行，提交时先到先得，后到者命中幂等规则。

勘误 2026-12-19 #35（SnowFX v2.1 R2 验收演练，隔离实例实测——面板与域的四处行为）：
①`theme-check` 只在目录版本比已装的新时才报 `latest`（与 `theme-list` 同口径）。此前连更低的版本也报，面板又按字符串不等判断：撤回一次发布（更高序号、更低版本号）后卡片照样标「可更新」，点「更新并应用」却在 `resolve` 里按「已是最新」原地保持、什么都不说。面板改为按数值逐段比版本（与域的 `newer()` 同口径，只认 `x.y.z`）。域判「目录不比已装新」的 `update` 以 `done` 收尾并带 `detail.same`（完整性照验，不下载、不换锁），面板据此摘掉过期的「可更新」、状态行说「已是最新版本。」——检查过一次之后源站撤回发布时，记住的检查结果不会让「更新并应用」点了没反应。
②`theme-cancel` 增加按主题取消（`{ themeId }`）。面板刚发出 `theme-prepare`、主进程还没取走时没有 `operationId`，此前切回原生不会取消这次更新：更新在后台下载、落锁、起试用，到 `commit` 才因版本号对不上回 `revision_conflict`，卡片误报「配置已被其他窗口修改」。取消请求排在那条 `prepare` 之后，受理与取消在同一拍里先后处理。只认本窗口的在途操作（不同窗口可以对同一主题并行，各取消各的）；请求里没有 `operationId` 这个键才算「不带」，带了却对不上的仍按未知操作拒绝，别的窗口取消不了。
③操作在途期间的定向取件。从受理到试运行开始之前，域每 500 ms 取走发起窗口 `theme-` 前缀的请求进域（与 #32 内核的试运行定向取件同一个原语 `themeTakeRequests`、同一条回执路径；页内一次性 splice，同一条请求不会被两边各取一次）。此前切回原生时排队的 `theme-cancel` 要等内核的常规节拍（聚焦 1 s、失焦可见 5 s），下载先走完才被处理——结局正确（不提交、锁不变），但白下一趟。试运行一交给内核那份取件循环、操作结束即停；取走即必须分发（请求已从页面队列摘除，常规轮询不会再见到它）。
④面板重开时沿用同一客户端上一次「检查更新」的结果（按客户端记，页面存活期内有效；只在已装版本比它低时才标）。此前关面板即丢，重开后要等 `theme-list` 回来（失焦窗口最长 5 s）才重新标「可更新」。目录还没回来那一拍只有活动主题会标（已装版本取自快照里的锁）；非活动的已装主题等目录回来再标。

增补 2026-12-21（插件发版后自动把已装主题包更到最新）：插件更新必然伴随浮层重载或重启——浮层首份快照落地后调 `theme-sync`（每浮层代至多发起一次；域内每代也只答一次，多窗口不重复驱动），对带 `latest` 的主题串行驱动：活动主题走 `theme-prepare(update)` 全链（试运行＋提交，与手动「更新并应用」同一条路）；非激活主题走 `theme-prefetch`——`update` 状态机在 `install` 后即 `done`，不试运行不提交（提交的语义就是「应用」，绝不静默切换活动主题）；下次应用（`apply`／重载）自然用上预取的新版（R2 起按 §17.1 的偏好序选锁：没判失败、没被回滚的最新版本——通常就是它；用户回滚过的版本不会被普通应用隐式恢复），试运行照常兜底。下载／清单失败一律静默留待下次浮层起来重试；面板正在操作时 `busy` 拒绝同样静默让路；目录已下架或 hostApi 不符的主题不动（照常离线可用）。用户手动「检查更新」「更新并应用」不受影响。

### 8.2 操作状态机与进度

```
resolve → download → verify → install → trial → commit → done
```

推送 `window.__zusageThemeEvent({ type: "progress", operationId, themeId, intent, seq, stage, received, total, cancellable })`，
节流 ≤ 10 Hz，终态立即：`stage ∈ done | failed | cancelled`，失败带 `error`、`detail`（已脱敏）与 `transferred`／`cached`。
`resolve`／`verify`／`install`／`trial`／`commit` 阶段 `received === total`。

| 阶段 | 内容 | 可取消 |
|---|---|---|
| resolve | 读锁或取清单并校验；核对 `expectedRevision` 与当前一致，否则 `revision_conflict` | 是 |
| download | 缺失对象逐个下载（并发 ≤ 2） | 是（引用计数归零才真中止） |
| verify | 对目标锁的全部对象（含已存在的）重算摘要 | 是 |
| install | 原子写锁文件；确保清单在盘 | 是 |
| trial | 在发起窗口的隔离世界执行包并推送 `trial`；等 `theme-ready`，超时 8 s → `init_failed` | 是（取消即让渲染端销毁试用实例） |
| commit | `store.commit`（CAS）→ 广播 | 否 |

提交规则：`doc.revision === op.expectedRevision`，否则 `revision_conflict`（旧请求不得覆盖新设置，T05／T07）；
目标摘要已等于活动锁摘要→幂等成功；提交后操作记录保留 60 s 供面板查询，之后清除。
`theme-prefetch` 的操作（`pf` 标记）在 `install` 后即 `done`（`detail.prefetched`）：跳过 `trial`／`commit`，只落新锁与对象字节（见 §8.1 增补）。

### 8.3 隔离世界交付（主进程）

1. 选锁：`doc.activeThemeId === themeId` 取活动锁，否则取该主题按统一分类选出的版本（§17.1；失败记录与回滚保留见 §16.2、§17.4）。不是活动锁、又判失败的版本，`theme-load` 回 `init_failed`，不替用户重试。
2. 核对（§6.1）全部通过后，按依赖拓扑拼装脚本：引导头（位置卫兵＋`__raxDefine` 加载器＋桥端点）＋各包原文逐字嵌入（外部冲突探测已由构建工具内联在 `snowtale` 包里）＋入口 `activate(boot)`。
3. `vm.Script` 只编译不运行做语法校验，然后把**同一份内存字符串**交给 `wc.executeJavaScriptInIsolatedWorld(1010, [{ code, url: "zusage-theme://pkg" }], false)`，20 s 超时。
4. 包原文逐字嵌入：执行的字节就是核对过的字节；主进程不解析、不改写包内容。
5. 窗口 `destroyed`／`did-navigate`：清除该窗口的操作令牌、订阅与载入记账，卸载试用中的操作；迟到回执一律 `unknown_operation`（T08）。

### 8.4 推送到渲染端

- `window.__zusageThemeEvent(evt)`，`evt.type ∈ progress | trial`。`trial` 携带 `operationId, themeId, lockDigest, instance, nonce, token, settings, runtime`。
- `window.__zusageThemeSnapshot(snapshot)`：配置变更广播（沿用现有名字与节流）。

### 8.5 静态目录（Core 与主进程各一份，测试对账）

```js
var ZU_THEME_CATALOG = [
  { id: "snowtale", name: { zh: "SnowTale · 冬日物语", en: "SnowTale" },
    blurb: { zh: "输入框与工作区飘雪、积雪、雪人与铲雪车", en: "Snow, drifts, snowmen and plows on your workspace" },
    hostApi: 1, version: "1.3.2", packages: ["pixi@8.23.0", "fx@1.1.0", "snowtale@1.3.2", "snowtale.schema@1.1.1"],
    bytes: { raw: 0, compressed: 0 } } ];
```

`bytes` 由 `theme_pkg.py` 在构建后回填（仅用于面板「约 N MB」提示）。`theme-contract.cjs` 导出 `catalog()`，与 overlay 的 `ZU_THEME_CATALOG` 深相等（测试 `tests/theme-catalog.test.cjs`）。

`theme-list` 的 `themes[i]`：`{ id, state: builtin | available | installed | active | update, installedVersion, bytes, reclaimable, shared, latest? }`。

### 8.5.1 网关 `zuThemeReadWorkspaceGate(doc, win, mobile, busy)`

保持现网签名与返回形状：`{ verified, mobile, covered, modal, viewKind, external, appearance, reduceMotion, busy, capabilities, channels }`；
失败时 `{ verified: false }`。`verified` 要求：非移动端、页面可见、工作区根／壳／会话帧可见、自身与祖先无 inert／aria-hidden（唯一例外见下）、无可见模态遮挡（例外：遮挡候选落在 Radix 弹层壳 `[data-radix-popper-content-wrapper]` 内不算——宿主模型面板是 Popover 内容，默认 `role="dialog"`，命中清单会让 covered 挂起把画布藏掉＝主题消失，2026-12-24 真机 CDP 实证；壳内 alertdialog／aria-modal 同规则；真对话框直挂 body、不在壳里，照常算遮挡）。
**锚定弹层豁免（四处同一条判据，改一处必改全部：SnowTale 网关与 reader 的 `visible()`、FrostRink 网关与 `zuFrostRinkFindComposer`；`tests/overlay-theme-gate.test.cjs` 静态看守）**：宿主「选择模型」＝Popover `modal:true`，打开期间 aria-hidden 包的 `hideOthers` 给弹层以外的节点挂 `aria-hidden="true"`，并给自己处理过的节点加标记 `data-aria-hidden="true"`（撤销时一并移除）。只豁免「带这个标记」的 `aria-hidden` 祖先，且须有弹层壳在文档里（不要求壳可见：referenceHidden 时壳是 `visibility:hidden` 而 hideOthers 仍生效）；不带标记的 `aria-hidden`（宿主自己藏起来的视图）与 `inert`（真模态对话框）照旧算隐藏；被豁免的命中之外若还有更远的命中（例如 `inert`），继续往上判。2026-12-24 真机：被标的是输入壳与芯片的祖先（时间线根本身不被标），reader 不豁免则雪檐、芯片帽、地面整块退化成 dock 边条。已知残余：弹层期间宿主原本就 `aria-hidden` 的祖先也会带标记而被一并豁免（撤销后恢复；只在它有非零几何时才生效）。
与现网的唯一差异是能力名泛化：`capabilities = ["dom", "canvas2d"]`＋有 `AudioContext` 时加 `"audio"`（雪专属能力词由包侧在 resolve 时并入）。
`zuThemeExternalState(doc, win)` 保持现签名与返回值；`zuThemeClipLeavesArea` 是宿主读取专用，留在包的 `05-host.js`，不进网关。
该文件只含这两个函数，不得引用任何插件闭包名或雪专属词汇；Core 侧用小包装取 `ok = verified && external !== "possible_conflict"` 做下载前能力检查。

### 8.6 能力标记

`plugin-update` 里的 `themeEngine` 改为 `{ protocol: 2, hostApi: 1, channel: boolean }`，仅当信任文件、存储与域自检都就绪时下发；
渲染端 `zuThemeBoot` 只在 `protocol === 2` 时启动。

## 9. 渲染端 Core

### 9.1 会话状态机（`05-theme-session.js`）

```
requested(doc) ──► loading ──► ready ──► suspended ──► ready
                     │            │
                     ▼            ▼
                  failed      degraded（首帧超时或 fault）
```

| 事件 | 动作 |
|---|---|
| `snapshot`：活动主题＝原生 | 停实例、移除图层（摘除前打 `data-zu-theme-released`，勘误 #33）、释放槽位 |
| `snapshot`：活动主题＝T，已有 T 的活动实例 | 不重复载入 |
| `snapshot`：活动主题＝T，无实例 | `theme-load {themeId}` → 建隐藏图层 → `mount{mode:"live"}` → 首帧后揭开展示 |
| `trial` 推送 | 建隐藏试用图层与实例，`mount{mode:"trial"}`；首帧→`theme-ready{operationId, token}`（试用首帧不揭示图层）；`progress` 终态 `failed`／`cancelled` 立即销毁对应试用实例 |
| `progress` 终态 `done` | 等快照到达：快照的锁摘要等于试用锁才转正——发 `promote{}` 给包、揭开展示、旧实例销毁；快照没有切到该锁则销毁未转正的试用实例 |
| `fault` | 销毁实例、显示默认、记 `lastFault`（`status = failed`）；面板在该主题卡片给「回滚」（有上一个锁）或「回到默认」 |
| 负载变化 | `zuThemeSession.workChanged()` → 向实例发 `env { busy }`（去抖 150 ms）。`busy`＝任一 pane 在途：有实时统计看 `!complete`（失败／出错不算）；没有则看宿主会话快照的 `control`（`zuThemeControlBusy`）——`prewarming`／`running` 或 `activeWorks` 非空算在途，草稿与三种已结束算闲，拿不到 `control` 或不认识的阶段按忙；草稿会话（`data-session-id="draft"`、没有 store）按 draft 算闲（勘误 2026-12-19 #34） |
| 宠物占用前景槽位 | `suspend`；归还后 `resume` |
| `zuThemeStop`／清理 | `dispose` 全部实例、移除图层（同上，先打释放标记）、解绑监听 |

会话诊断 `zuThemeSession.status()`：`{ themeId, lockDigest, state, instances, lastFault }`。

勘误 2026-12-17（集成期发现，三处）：①**试用忽略遮挡**——插件自己的设置面板在网关遮挡清单里，而应用按钮就在面板里；试用实例若尊重遮挡就永远没有首帧，8 s 后 `init_failed`，主路径必挂。包在试用期间把 `covered`／`modal` 读作 false（`verified` 仍要求），首帧画在隐藏图层里；转正时 Core 发 `promote`，包恢复读遮挡，面板未关则下一拍挂起，观感与现网一致。②转正只认「快照锁摘要＝试用锁摘要」：只比主题 id 时，更新／重下同一主题期间任何一次快照广播都会把未提交的试用当成已转正。③试用期间的 progress 事件不得把试用视为已终结（只认 `done`）。④**同摘要重下**（重新下载在用主题、内容未变，2026-12-17 隔离宿主 #22）：提交不改文档，没有「新快照」可仲裁；而试用期间任何一次同摘要快照广播（面板在 prepare 回执后紧接着的 `theme-list` 就会带来一次）都满足「摘要相等」而提前转正——试用实例一变成 live，首帧就不再发 `theme-ready`，主进程 8 s 后报 `init_failed`，卡片挂假错误。补充规则：试用实例记下起跑时的提交锁摘要（`base`）；`base` 等于试用锁的试用只认操作 `done` 事件转正（`done` 到达当场转正），同摘要快照不构成转正依据。

### 9.2 桥协议

信封：`window.postMessage({ __raxTheme: NONCE, dir: "host" | "pkg", instance, type }, "*")`，其余字段平铺在同一对象上。
两侧都检查 `event.source === window`、`__raxTheme`／`dir`／`instance` 全等；`data` 只接受纯对象（先浅拷贝再读）。
只允许下表里的 `type`；其余丢弃并计数（进诊断）。`instance` 与 `nonce` 均为 32 位小写十六进制，由主进程生成。

| 方向 | type | 载荷 | 说明 |
|---|---|---|---|
| →包 | `hello` | `{}` | 握手；包回 `ready` |
| →包 | `mount` | `{ mode, layer, settings, runtime, env, generation }`，`mode ∈ live \| trial \| ui` | `layer` 是 Core 建的图层元素的引用——**实例 id 字符串**：Core 把实例 id 写在图层元素的 `data-zu-theme-instance` 属性上，包按 id 在共享 DOM 里查回同一个元素（勘误 2026-12-17：DOM 节点过不了 `postMessage` 的结构化克隆，浏览器抛 `DataCloneError`，带元素的 `mount` 根本到不了隔离世界）；`trial` 期间包忽略遮挡直到收到 `promote` |
| →包 | `env` | `{ busy, mobile, panelOpen, ai? }` | 仅主世界知道的事实。`ai`（SnowFX 4.1）只在实例 `ready` 回报版本 ≥1.3.0 时附带：`{ version:1, phase: idle／thinking／generating／tool／unknown, speedTps: 0..2000 或 null, contextRisk, quotaRisk: normal／warn／critical／unknown }`——只传归一化枚举与钳制后的速度，不传文本／会话 ID／账户／额度明细；速度 ≤4Hz 合并、3s 无样本回 null；旧包收到的仍是三键（旧包的 onEnv 也只摘三键） |
| →包 | `event` | `{ version:1, generation, seq, kind }`，`kind ∈ success／error／retry／inputPulse／submitPulse` | SnowFX 4.1 离散事件，不传文本；只投 aiOk 实例；`seq` 单调安全整数，Core 侧按类冷却（success 30s／error 10s／inputPulse 5Hz）；包侧校验信封、代际、seq、kind 与键数，旧代际／重复／乱序丢弃并计数；初始化快照不重播；`dispose` 后拒收。来源：success＝`control.phase` 的 `running→completedSuccess` 边沿，error＝`stats.state==="failed"` 上升沿，submitPulse＝`draft→running` 边沿；retry＝插件自己的自动重试模块（`05-chat-error-retry.js` `zuCerFire`）真的把重试发出去的那一刻（模块内状态，不读文本、不新增宿主 DOM 观测）；`inputPulse` 的 Core 产源**未接**（需要新增宿主 DOM 观测点，DECISIONS 禁止），kind 已进协议 |
| →包 | `invalidate` | `{}` | 立即重读宿主几何 |
| →包 | `promote` | `{}` | 试用转正：包从此恢复读遮挡并立即重读一次（勘误 2026-12-17） |
| →包 | `settings` | `{ settings, runtime }` | 活动中改设置 |
| →包 | `suspend`／`resume` | `{}` | 前景槽位让位／归还 |
| →包 | `ui` | `{ slot, settings, runtime, open, stats? }` | 把设置表单渲染进 Core 提供的 `[data-theme-settings-slot]`；`stats`＝`{ today, total }`（按 `meta.statsMetrics` 键），供包渲染统计卡（勘误 2026-12-17，I5：统计持久数据在主进程，包无读取通道，必须随 ui 下发）；`slot` 同样是实例 id 字符串（Core 写在槽元素的 `data-zu-theme-slot` 属性上，包按 id 查回——勘误 2026-12-17，同 `mount.layer`） |
| →包 | `statsView` | `{ stats: { today, total } }` | 统计晚到时只回填统计卡：Core 发 `ui` 不等统计往返（取件节拍 1–5 s，开面板槽位会空一阵），查到后再发本消息；包不得重建表单或改动草稿（勘误 2026-12-17 #25） |
| →包 | `dispose` | `{ reason }` | 拆除；实例随后移除自己的监听 |
| 包→ | `ready` | `{ hostApi, version }` | 握手完成 |
| 包→ | `status` | `{ phase, detail? }`，`phase ∈ mounting \| running \| suspended \| degraded` | 状态变化 |
| 包→ | `firstFrame` | `{ t }` | 首帧渲染完成（试用提交的唯一依据；试用实例的首帧不揭示图层，转正才揭示） |
| 包→ | `fault` | `{ code, detail? }` | 不可恢复；Core 销毁实例并显示默认 |
| 包→ | `stats` | `{ delta }` | 只收活动实例的统计 |
| 包→ | `edit` | `{ settings, runtime, valid }` | 设置表单草稿变化；`runtime`＝表单当前性能模式（勘误 2026-12-17，I5：quality 属 runtime，Core 需随草稿持久化） |
| 包→ | `statsClear` | `{}` | 设置界面「清空统计」确认后的主进程动作请求（勘误 2026-12-17，I5）；Core 调 theme-stats-clear 后随下一次 `ui` 回填 |

勘误补充（2026-12-17，I5）：包激活后在隔离世界的 `window` 上暴露只读诊断钩子 `window.__raxThemeDiag()`（主世界不可见，expando 按世界隔离），返回 `{ instances, tickers, listeners, textures, canvases, audioContexts, phase, scene, sceneReason, dropped }`（`scene`／`sceneReason`＝包内运行时状态，供隔离实例验收读取），供 T24 泄漏采样按执行上下文取数；dispose 后除 `instances=0` 外必须全零，钩子本身不算泄漏。

勘误 2026-12-17 #26（表单的样式与钩子归属，P5 视觉复审）：设置表单是包内容，它的样式（栅格、铲车样式伙伴卡、分区标题、表单底条）随包分发——包在渲染表单时把 `<style>` 一并写进槽位、随表单清空，不占插件的常驻预算；包内样式一律限定在包自己的根节点 `.zu-theme-form` 之下，不改宿主与其他分区。包的表单**不得复用中心（Core）的查询钩子**：`[data-theme-status]`（中心同步状态行，按属性全局取第一个）、`.zu-theme-actions`（中心唯一的吸底条）等——此前表单借了这两个名字，中心把同步状态写进了表单的底条、两条吸底条叠在一起（隔离宿主实测）。吸底条只有中心一条：吸底偏移按滚动容器的内容盒边算，`bottom:-20px`＋同值负下外边距才贴到容器底边并盖住 20px 内边距（同 `.zu-ep-footer`）。
勘误 2026-12-17 #30／#31（回滚后的实载实例，P6 真机取证）：①**首帧前任何实例都忽略遮挡**——「试用忽略遮挡」原先只写给试用实例；而回滚（以及任何实载重载）是 Core 直接按 `live` 重新载入，回滚按钮就在设置面板里、面板又在网关遮挡清单里，实载实例尊重遮挡就永远没有首帧：Core 停在 `loading`、卡片显示「使用中」，雪景要等用户关掉面板才回来（隔离宿主实测：关面板后 0.5 s 即 ready）。包改为首帧前把 `covered`／`modal` 读作 false——试用与实载都是；Core 在首帧前一直隐藏图层，这一帧用户看不见——首帧后恢复读遮挡（面板未关则下一拍挂起）；试用实例在转正前继续忽略，隐藏图层里不停帧。②**实载实例首帧到达时面板开着要补发 `ui`**——与转正路径的 #23 同一类：否则回滚后设置槽是空的，要重开面板表单才回来。

勘误 2026-12-17 #32（失焦窗口里的试运行，P6 隔离实例实测）：插件请求队列由内核按窗口状态轮询（规则 28：聚焦 1 s 一拍、失焦但可见 5 s 一拍、每拍 8 条），而「等 `theme-ready`，超时 8 s」是从推送 `trial` 起算的端到端时间。设置面板一打开就入队十几个别的域的请求，`theme-ready` 排在后面：一个 5 s 拍取不完就得再等 5 s，8 s 启动超时先到 → 面板误报「场景初始化失败」，迟到的回执再被回 `unknown_operation`。聚焦窗口（1 s 一拍）碰不到，所以此前真机序列时好时坏。修法在内核冷层（请求通道的节拍归内核管，域文件零改动）：`trial` 事件推出后，该窗口每 500 ms 只取走 `theme-` 前缀的请求，经原路 `domainInvoke("theme", "handleRequest")` 进域；该操作的终态进度一到即停，至多 24 拍（12 s，盖过 8 s）；窗口销毁、离开本地主页也停；同一窗口再次试运行以新的一次为准。**取走即必须分发**——请求已从队列摘除，常规轮询不会再见到它，取件在途时操作收尾也照常进域（迟到的 `theme-ready` 由域按一次性令牌回 `unknown_operation`）。该修复在冷文件 `inject-main.cjs`：需完全重启才生效，只热换域文件不生效（行为回到只等常规通道）。下载阶段的 `theme-cancel` 仍走常规通道（失焦时最多晚 5 s 受理），不在本次范围。

勘误 2026-12-17 #33（快速切换下的空壳图层，P6 隔离实例 100 次切换实测）：图层元素的所有权在 Core，但包的宿主监看里保留着一道 Theme Engine 2.0 时期的「重挂」——读数正常、图层不在文档里、实例未关闭，就把图层挂回宿主表面的父节点。监看沿祖先链观察到 `body`，所以 Core 销毁会话时的 `layer.remove()` 本身就是一次结构变更；而 `dispose` 是 `postMessage` 异步到包的，这一拍读数可能先于 `dispose` 到达：旧逻辑把已销毁实例的图层挂回去，随后包被销毁、清空子节点，留下一个空壳图层（窗口聚焦、每秒一次切换时约 75 次中一次；5 s 节拍下几乎撞不上）。旧引擎同一段重挂带一道 `registry.resolve(config.activeThemeId)` 的门，拆包时丢了。约定：**Core 摘除图层前先打 `data-zu-theme-released`**（`destroy()` 里 `dispose` 投递之后、`remove()` 之前）；包见到标记一律不重挂。宿主自己摘掉图层（实例仍在）时没有标记，照旧挂回。

勘误 2026-12-19 #34（忙闲判定里的阶段名；SnowFX v2.1 R2 验收期在隔离实例上发现）：pane 侧没有实时统计可看时，原判定是 `control.phase !== "idle" && control.phase !== "draft"`，而宿主的 `sessionPhaseSchema`（zcode-protocol-v4 snapshot.ts）只有 `draft`／`prewarming`／`running`／`completedSuccess`／`completedInterrupted`／`error`，从来没有 `idle`。于是已结束的会话只要拿不到可看的统计——重启后、切会话后（`bridge.turnId` 为空）、末轮 `turnHeader` 滑出尾窗——就一直按「忙」发 `env { busy: true }`，场景粒子预算 ÷3、不出自动雪橇与流星（隔离实例实测：同一设置 density 385 下非忙 385 片、忙 128 片；一个进程里连续三个多小时是忙态，切会话后才恢复）。隔离实例上的只读探针（断点停在 `updateLive` 的调用帧上求值一次，`results/busyprobe-*.json`）给出两种现场：① 新建任务的草稿视图——`instSid` 为 `draft`、没有可绑定的 store、`handle` 为空，「没绑定会话」被当成「不知道」按忙（修复前的行为；修复后草稿会话是唯一的例外，见下）；② 切到一个已结束的会话后，末轮 `turnHeader` 还在尾窗里、实时统计是完成态，判闲。已结束但末轮滑出尾窗的会话由端到端回归用例钉住（真机上没有造出这样的会话）。改为 `zuThemeControlBusy(control)`（05-theme-session）：草稿与三种已结束且 `activeWorks` 为空算闲，其余（`prewarming`／`running`、`activeWorks` 非空、不认识的阶段）算忙；拿不到 `control` 仍按忙，唯一的例外是草稿会话（`data-session-id="draft"` 且没有 `handle`）按宿主的 draft 阶段算闲。回归：`tests/overlay-bridge.test.cjs`「theme busy follows the host control phase」（经 `updateLive` 的端到端路径；未修时在「已结束的会话是闲」处红）、「theme busy: a draft conversation … is idle instead of "unknown"」（草稿视图；未修时红）与 `tests/overlay-theme-session.test.cjs` 的 `zuThemeControlBusy` 真值表。两条边界是刻意的：①后台 bash／workflow（`backgroundWorks` 里 `status` 为 `running` 的）不计入忙——它们不改时间线、不占场景的重读预算；后台子代理由实时统计分支（`synthesizeBackgroundStats`）判忙。②有可看的统计时统计优先（末轮 `turnHeader` 还在尾窗内时，即便 `activeWorks` 非空也按那一轮的完成态算），这是既有优先级，未改。`running` 在 `updateLive` 的现实路径上先被「思考中」合成分支接走。关闭「生成速度」开关（`state.rateLine`）的窗口不绑定会话，除草稿外仍恒为忙——这一点未改。

`stats.delta`：1–16 个 `/^[a-z][A-Za-z0-9]{0,31}$/` 指标到非负安全整数的映射。

### 9.3 统计准入

只收活动实例（`mode === "live"` 且未被取代）的 `stats`，沿用现有队列纪律：会话代际、清空代际、去抖落盘、128 写手逐出。
面板「统计」卡由包的设置界面按 `meta.statsMetrics` 自行渲染。

### 9.4 面板（`05-theme-center.js`）

结构（保留现有 `.zu-settings-section[data-sec="theme"]`）：

1. **总开关**：`checked = 活动主题 !== "builtin.native"`；操作进行中禁用并 `aria-busy`。开启时若未安装→`theme-prepare(apply)`；
   关闭＝切回默认（先取消本窗口该主题的操作——请求在途、还没有 `operationId` 的按主题取消，勘误 #35——再 `theme-apply` 原生）。未提交成功前开关不得显示为「使用中」（T04）。
2. **主题卡片**（静态目录逐张，原生主题固定第一张「默认」）：静态缩略图（data URL；WebP 360×144、≤ 2400 B——卡片按 5:2＋object-fit:cover 显示，只编码可见中段）、名称、简介、版本·体积行、状态行、操作行（主按钮、「自定义配置」按钮、⋯ 菜单）。检测到其他主题扩展占据前景（`zuThemeExternalState` 不是 `none`／`detected`）时「应用」与总开关禁用、点击不发请求（沿用现网不可选行为）；视图是否就绪不在 Core 判定。
3. **状态行**：未安装→「☁ 应用」；`resolve`→「检查中」；`download`→「下载中 36%」；`verify`→「校验中」；
   `install`／`trial`／`commit`→「正在应用」；已安装未启用→「已下载 · 应用」；使用中→「使用中」；可更新→菜单出现「更新并应用」；失败→错误类别文案＋「重试」。
   **版本·体积行**（2026-12-20 用户要求：「约 325 KB」前面追加主题版本号，「查看版本」随之取消）：`<版本> · 约 N KB`。已装版本优先；未安装时取检查更新结果与
   目录里的最新版本中序号更高的那个；体积还没回来（目录在途）或目录不带 bytes 时只写版本号——先「1.2.3」、目录到了补成「1.2.3 · 约 325 KB」，不换格式；
   版本不知道就只写体积；都没有时整行不显示。
4. **⋯ 菜单**：「检查更新」「更新并应用」（可更新时）「校验并修复」「删除」（后两项只对已安装主题显示；Theme Engine 3.1 前叫「重新下载」，§16.5）。删除当前主题先切回默认并确认成功；只删闲置资源，不删偏好。删除是两段式：第一次点状态行显示「确认删除：可释放约 N MB」（来自 `theme-list.reclaimable`），与其他主题共用依赖时追加「与其他主题共用的依赖会保留」，菜单项变「确认删除」。
5. **错误区**：离线／空间不足／校验失败／版本不支持／初始化失败五类文案分离线展示，各配重试或修复动作；目录过期、目录回放另立文案（勘误 2026-12-19 #35，全表见 §10）。
6. **主题设置＝「自定义配置」弹框**（2026-12-20 用户要求：设置不再平铺在卡片下面，以后主题多了页面放不下）。可下载主题的卡片上，
   主按钮右边有「自定义配置」按钮，只在该主题使用中时显示（已下载未启用、未安装时藏着）。点开＝挂在 body 的 `.zu-theme-cfg`（`role="dialog"`、
   `aria-modal`、`aria-label="<主题名> · 自定义配置"`，`z-index` 与 `.zu-rot-pk-dlg` 同层），里面是包渲染的表单（`[data-theme-settings-slot]`）＋
   底部的保存状态与冲突时的「将我的修改合入最新草稿」。卡片带 `.zu-settings`、不带 `.panel`：表单控件（开关、标签、焦点环）的样式挂在面板作用域下，
   复用它才和面板里长得一样，面板自身的定位与尺寸规则不命中。打开＝`session.openSettings(槽)`；关闭（✕／Escape／点遮罩／换主题含切回默认／
   关面板／切出主题分区）＝落盘设置草稿并撤表单（`dropSlot`），节点移除，焦点回到按钮。弹框在 `zuSettingsCoord` 的子弹窗名单里：开着时设置窗的
   Escape 与焦点圈让位，Escape 关弹框、Tab 留在弹框里由中心自己接。它是 body 直挂的文档级根，登记点各自单独成行带 `zu-theme-wire`（§14）：
   `ZU_UI_ROOTS`、启动自清、`01` 的子弹窗与自有弹窗两份名单、`05-perf-observe` 自有 UI、`08` tip 外点豁免、`09` 设置面板「面板外」判定、
   `10` 的 `isOwnOverlay` 与 `OWN_LAYER_SEL`；样式与 no-drag 在 `06` 的主题 CSS 块里。
7. **运行出错**：包上报 `fault` 后（会话 `state = failed`）该主题卡片的错误区显示「场景运行出错」，按钮为「回滚」（`theme-rollback`，有上一个锁时）或「回到默认」；切回默认后不再显示。
8. **重开面板**：按 `operationId` 从 `theme-list.operations` 恢复进行中的操作与进度（关闭面板不取消任务）；上次「检查更新」的结果按客户端沿用，不必等目录回来才标「可更新」（勘误 #35）。
9. 键盘可达：菜单与按钮都是原生 `<button>`，带 `aria-expanded`／`aria-haspopup`；窄屏（容器宽 < 480 px）卡片纵向堆叠、状态行换行。
10. 图层 `pointer-events: none`，主题画布不截获输入；关闭面板＝场景暂停（沿用：设置面板打开即 `covered`）。

## 10. 错误分类

| 错误码 | 类别 | 面板动作 |
|---|---|---|
| `offline`、`not_found`、`timeout` | 离线 | 重试 |
| `no_space` | 空间不足 | 重试 |
| `integrity_failed`、`catalog_invalid`、`version_conflict`、`too_large`、`unsafe_redirect` | 校验失败 | 重试／重新下载 |
| `unsupported_host_api`、`unsupported_format` | 版本不支持 | 检查插件更新 |
| `expired_catalog` | 目录过期 | 检查插件更新 |
| `replayed_catalog` | 目录回放 | 检查插件更新 |
| `init_failed` | 初始化失败 | 重试 |
| `rolled_back` | — | 说明即可（「能修复到的只有你回滚过的版本，没有替你切换。要用它，请手动更新或应用。」），不带按钮（§17.10） |
| `window_busy` | 环境繁忙 | 重试（冷层执行超时是环境问题，不记成版本失败，§17.10） |
| `revision_conflict` | 配置冲突 | 刷新 |
| `busy` | — | 按钮禁用 |
| `channel_unconfigured` | 未配置 | 提示升级插件 |
| `unsupported_schema`、`corrupt_config` | 配置不可用 | 重置主题配置 |
| `io_error`、`file_in_use` | 文件系统 | 重试 |
| `no_previous` | — | 回滚按钮禁用 |
| `invalid_request`、`unknown_theme`、`unknown_operation` | — | 不展示（诊断计数） |

勘误 2026-12-19 #35：`expired_catalog`、`replayed_catalog` 原与「版本不支持」同行，面板共用「当前插件版本不支持此主题。」——目录过期时与事实不符（隔离实例实测）。两者各成一类，文案为「主题目录已过期，请检查插件更新。」与「主题目录比已接受过的旧或内容不同，已忽略。」，动作不变。

`detail` 里不得出现本机绝对路径、令牌或会话文本；路径只报相对数据根的部分。

## 11. 安全不变量（审查清单）

1. 下载字节只在隔离世界执行；主进程对下载内容只做字节级校验、解压、落盘与逐字拼装。
2. 主进程不把任何下载字节交给 `require`／`vm.run*`／`eval`／`new Function`；语法校验只用 `vm.Script` 编译，不运行。
3. 包内拿不到 `window.zcode`、`__zusagePluginRequests`、`require`／`process`／`module`；桥只认 §9.2 的消息类型，未知类型丢弃。
4. 路径只由摘要、序号、锁摘要派生并经正则校验；请求里的任何字符串不进入文件路径。
5. `theme-ready` 令牌一次性、绑定窗口与操作；窗口销毁、导航、取消后迟到回执一律无效。
6. 每次载入重新核对对象字节与清单摘要；不看 mtime、不信任锁文件自述。
7. 信任文件占位态或 `test: true` 时下载通道关闭；`release_tool.py preflight` 拒绝测试信任根与占位地址。
8. 主题代码不得 weakening 宿主 CSP、证书或签名校验（下载器自带的逐跳校验同样不得放宽）。

## 12. 用例映射（cases.csv → 自动化测试）

| 用例 | 测试 | 层 |
|---|---|---|
| T01 | `tests/theme-assets-ops.test.cjs`「干净根：无网络、无对象读取」；`tests/overlay-theme-center.test.cjs` 面板首开零请求 | 主进程／渲染端 |
| T02 | `theme-assets-ops`「首次应用：下载缺失依赖、进度、首帧后仅提交一次」；`tests/inject-theme-delivery.test.cjs`「#32 试运行期间：窗口队列里的 theme- 请求 500 ms 内被取走并经原路进域回执」（失焦窗口的首帧回执） | 主进程／内核 |
| T03 | `theme-assets-ops`「断网重启后应用：传输 0 字节」＋`theme-store.test.cjs` 持久化 | 主进程 |
| T04 | `overlay-theme-center.test.cjs`「未安装时开关触发下载，未就绪不显示使用中」 | 渲染端 |
| T05 | `theme-assets-ops`「下载中切回默认并送达迟到回执」 | 主进程 |
| T06 | `theme-assets-ops`「双窗口共享下载，取消其一」 | 主进程 |
| T07 | `theme-assets-ops`「下载中 revision 变化」 | 主进程 |
| T08 | `theme-assets-ops`「窗口销毁／导航后无残留」＋`overlay-theme-session.test.cjs` 热重载解绑 | 两端 |
| T09 | `theme-assets-ops`「离线首次失败保留原主题，重试成功」 | 主进程 |
| T10 | `theme-assets-download.test.cjs`「超时、截断、重定向异常、有界重试」 | 主进程 |
| T11 | `theme-assets-catalog.test.cjs`「篡改清单字节、结构坏清单：不安装不执行」 | 主进程 |
| T12 | `theme-assets-ops`「等长同 mtime 替换：冷加载拒绝并给修复」 | 主进程 |
| T13 | `theme-assets-download.test.cjs`「错误摘要、超限解压、临时文件回收」 | 主进程 |
| T14 | `theme-assets-catalog.test.cjs`「过期、回放、依赖环、缺包、API 不匹配」 | 主进程 |
| T15 | `theme-assets-ops.test.cjs`「无空间、只读、文件占用」 | 主进程 |
| T16 | `theme-assets-ops.test.cjs`「各边界中断后重启只选完整版本」 | 主进程 |
| T17 | `theme-assets-ops.test.cjs`「只改雪场景：Pixi 不重下、同 PID 热换、设置保留」＋`test_theme_pkg.py` 两版本构建 | 主进程／Python |
| T18 | `theme-assets-ops.test.cjs`「引擎异常、首帧超时、提交失败、条件回滚」；`tests/theme-pack-first-frame-gate.test.cjs`（回滚后实载实例首帧前忽略遮挡，#30）；`overlay-theme-session.test.cjs`「面板开着时实载实例重新载入（回滚后）首帧到达即补发 ui」（#31）；`tests/inject-theme-delivery.test.cjs` 的 #32 系列（试运行期间的定向取件：起、停、上限、在途收尾、原语门） | 主进程／包／渲染端／内核 |
| T19 | `theme-assets-ops.test.cjs`「夹具主题共享 Pixi：删一方不破坏另一方与运行窗口」 | 主进程 |
| T20 | `tests/theme-pack-scene-host.test.cjs`「T20：WebGL2 不可用时 Canvas2D 回落照常出首帧」；`tests/theme-engine-runtime.test.cjs`「fx-runtime 在 WebGL 失败时回落 Canvas2D」「contextlost 经 canvas DOM 事件接线」 | 包 |
| T21 | `theme-geometry-contract`／`theme-plow-contact`（随包迁移）＋隔离实例几何取证 | 包／实机 |
| T22 | `theme-pack-*` 交互用例族（随包迁移）＋基线画面逐项对照 | 包／实机 |
| T23 | `overlay-theme-center.test.cjs`（深浅色、窄屏、键盘、进度、重试、取消、菜单）＋截图 | 渲染端／实机 |
| T24 | 隔离实例 100 次切换采样脚本；`tests/theme-pack-layer-remount.test.cjs`＋`overlay-theme-session.test.cjs`「销毁会话先给图层打释放标记再摘除」（#33：快速切换下不残留空壳图层） | 实机／包／渲染端 |
| T25 | `theme-assets-ops`「非法消息、任意路径、直接提交被拒」＋`overlay-theme-session.test.cjs` 桥校验＋隔离世界探针 | 两端／实机 |
| T26 | `test_plugin_package.py`／`test_release_integration.py`（ZIP 无引擎与雪专属逻辑、清洁安装） | Python |
| R2（§17） | `tests/theme-engine-31-r2.test.cjs`（R2 的主进程用例与收口审查补齐）；`tests/theme-r2-state-machine.test.cjs`（固定种子状态机：每步核对不变量，失败／回滚／跑过三张表与模型逐项比对）；`tests/theme-engine-31-r2-stack.test.cjs`（真存储＋真契约）；`tests/theme-engine-31-r2-pack.test.cjs`（T57：主题包资源 100 次创建／销毁配对） | 主进程／真栈／包 |
| T27 | `test_theme_pkg.py`（开发信任根两版本发布演练回读；生产构建拒绝测试信任根）；`test_release_integration.py` 在真仓库上要求 `release-inputs` 绿；`tests/inject-main-runtime.test.cjs`「按需交付：能力标记」钉仓库信任根为生产值（退回占位态即红） | Python／内核 |
| T28 | 既有非主题套件＋`scripts/check_all.py --quick` | 全量 |
| T29 | 隔离实例记录（首次下载、离线重启、热换、清理） | 实机 macOS |
| T30 | 隔离实例记录 | 实机 Windows（无机器时记 BLOCKED） |
| T31 | 隔离实例性能采样（帧时间 p95、内存、GPU 计数、首帧） | 实机 |
| T32 | `test_release_integration.py`「主题标签不进插件更新列表」＋`test_theme_pkg.py`「主题构建不动插件版本」 | Python |

## 13. 构建工具与登记变更

### 13.1 `scripts/theme_pkg.py`（替代 `scripts/build_theme_engine.py`）

| 子命令 | 作用 |
|---|---|
| `build --root . --out <dir> [--version id=v] [--no-backfill]` | 产出 `objects/<rawSha256>.br`（或 `.gz`）、`build-map.json`（源文件→包映射、各包 raw／compressed 字节与摘要）；回填静态目录 `bytes`（`--no-backfill` 跳过回填——只读构建用，测试对着真实仓库构建一律带它，工作树与构建结果是否同步由 `tests/test_theme_pkg.py` 显式断言，不再由测试悄悄改写工作树；勘误 2026-12-17 #26）；把入口包的 `var PKG_VERSION` 盖成本次版本（声明缺失或多于一处即 `entry_version_mismatch`，勘误 2026-12-17） |
| `catalog --root . --sequence N --channel stable --out catalog.json` | 生成清单原始字节（只用 `build` 的产物）；该文件即发布资产 `stable.json` |
| `dry-run --release-dir <dir> --trust …` | 模拟客户端：清单按 §4.4 全部规则校验、逐对象核对摘要与解压结果、依赖闭包；打印发布命令清单但不执行 |
| `resident --root . --out resident.json` | 生成 §14 的四桶 |
| `release-inputs --root .` | 供 `release_tool.py preflight` 调用：拒绝占位／测试信任根、非 https 源、主包里的主题包产物或 `theme-engine.js` |
| `dev-trust --out <仓库外路径> --catalog-url … --objects-url …` | 生成 `test: true` 的开发信任文件（指向本地 https 源） |
| `rebuild-pixi-iife` | 原 `build_theme_engine.py --rebuild-pixi-iife`（esbuild 0.28.2，校验 SHA256SUMS） |
| `check --root .` | 构建可复现、vendor 摘要、静态目录对账 |

构建产物目录 `dist/theme/` 不进主包、不进 ZIP、默认被 `.gitignore` 忽略。

### 13.2 登记变更（删除 `theme-engine.js`，新增 `theme-trust.cjs`）

- 删除：`release_tool.py` SYNC_FILES 与 preflight 现建核对、`sync_plugin.py` FILES、`install.py` RUNTIME_FILES、`overlay_install.py` RUNTIME_FILES、
  `release_unpack.py` PLUGIN_FILES、两份 `plugin.json` 的 `theme-engine.js`、`inject-main.cjs` 七处、`scripts/check_all.py` SYNTAX_TARGETS、
  `scripts/deploy_hot.py` RENDERER_FILES、`THIRD_PARTY_NOTICES.md` 对应条目改为「随主题包分发」。
- 新增运行目录文件 `theme-trust.cjs`：进上述全部分发清单与 `LOADER_TRACKED`。
- `sync_plugin.py` 的构建器清单：`build_theme_engine.py` 换成 `theme_pkg.py`（`--check` 只做一致性，不产出主包文件）。
- `release_tool.py preflight` 新增 `theme_release_inputs` 检查；`release_unpack.py` 白名单同步。
- mobile 油猴脚本继续排除 `05-theme` 前缀分片。

## 14. `resident.json` 与体积口径

`{"overlay": <B>, "store": <B>, "assets": <B>, "ui": <B>}`，总和 ≤ 137000 B，由 `theme_pkg.py resident` 生成：

| 桶 | 计入内容 | 口径 |
|---|---|---|
| overlay | `src/overlay/05-theme-*.js` 全部残留分片 | 逐分片去注释后的 UTF-8 字节精确求和；再用「排除 `05-theme` 对照构建」的产物字节差交叉验证，误差记录在生成日志 |
| store | `theme-store.cjs`、`theme-contract.cjs`、`theme-json.cjs`、`theme-store-worker.py` | 运行目录文件字节 |
| assets | `domain-theme.cjs`、`theme-trust.cjs` | 运行目录文件字节；`domain-theme.cjs` 源在 `src/`，运行副本由 `scripts/build_theme.py` 去注释生成（与存储族同口径） |
| ui | 静态缩略图 data URL 常量＋`06-instance-dom-and-styles.js` 里 `/* zu-theme-css-begin */ … /* zu-theme-css-end */` 标记之间的样式＋跨分片接线（**本次新增**的接线行，以 `/* zu-theme-wire */` 标记为准：`01` 子弹窗名单登记 ⋯ 菜单、`06` 关面板停中心、`09` 开面板建中心；
2026-12-20 起「自定义配置」弹框的登记点见 §9.4 第 6 条） | 生产变换后字节；接线行按标记行计 |

跨模块代码只计一次：外部冲突探测 `05-theme-external.js` 同时进 overlay 与包，只计 overlay；宿主几何网关不进 overlay。接线行按真值计——非主题分片里带 `/* zu-theme-wire */` 标记的行（去注释后字节）进 ui 桶；新增接线必须单独成行并带标记，不混进既有常量定义行（混进去又不带标记＝漏计；勘误 2026-12-17 #26）。各分片里早于本次的主题钩子行属基线存量、不在本次增量口径内（VERIFY「新增跨模块代码计入且只计一次」）；主进程接线（`inject-main.cjs`／`plugin-updater.cjs` 主题相关行）在日志里留痕，相对基线净减，不另计。构建映射 `build-map.json` 证明 `src/theme-engine/`、`src/theme-pack/` 没有任何文件进 `overlay.js`。

## 15. 已知限制与未做项（P5 复审后，2026-12-17）

以下各项都先复现、评估后判定不在本次修复（性能 P3 或属可接受设计），如实列出，后续版本再议：

1. `list()`／`accept` 每次全量扫描对象目录与锁文件（首装、二次清单、目录请求都走）：对象数是个位数到十几，现阶段可接受；主题数上去之前应改为目录摘要缓存。
2. 面板 `hostBlocked()` 每次 sync 读一次布局（外部冲突探测）：只在面板打开期间发生，P3。
3. 对象文件损坏按「缺失」处理：重新下载时直接覆盖损坏对象，不留取证副本（自修复优先于取证）。
4. 盘上清单不做超出摘要比对的复验：`chain()` 只核对 `catalogDigest` 与对象摘要，不重跑 §4.4 全部规则（2026-12-18 去签名层后同口径；渠道未开时列表照读盘上清单）。
5. 窗口载入账本按锁摘要登记（`cast()`）：同主题更新提交时，旧摘要的记账随文档换锁被清掉，新实例经 `theme-load` 重新登记；收到快照前仍在跑旧实例的窗口，其对象由文档的 `previous` 锚定，这期间 GC 不会回收。账本不按窗口逐个核对「旧实例是否已换掉」，依赖 `previous` 这条锚点。
6. 桥的随机数对主世界脚本可见：两个世界共享 DOM，`postMessage` 可被主世界监听。包不因此获得任何特权——包→Core 的消息只经 Core 校验后转为受校验的 `pluginRequest`，Core→包的消息只来自会话。
7. `chain()` 校验与 `bootScript` 交付之间存在 TOCTOU 窗口：交付时按摘要名重读对象文件、不再次核对内容。利用它需要在本机以同一用户身份、在毫秒级窗口内改写数据目录里的对象——等同已被攻陷的本地会话（此时插件本体同样可被替换），故不单独设防；后续可在交付前对读入字节复核 sha256（约 2 ms）彻底关窗。
8. 进程被 SIGKILL 时 store 根下的临时文件（`*.part` 之外的事务临时文件）没有清理入口，每次被杀最多遗留一个；对象层的 `.part` 在启动时回收。
9. 面板 P3：下载中没有独立「取消」按钮（关总开关即取消本窗口对该主题的操作；`theme-list` 的 `cancellable` 只对发起窗口为真）；「使用中 · 可更新」没有主按钮（⋯ 菜单里有「更新并应用」）；旧面板两条已发布提示未保留；原生卡片的强调边框恒在；状态行与按钮都写「使用中」；缩略图只有深色场景一张。
10. 未在真实环境验证的项：Windows（长路径、文件锁、首次下载、离线重启、热换、清理）；生产发布源的端到端真实下载——信任根与发布源已于 2026-12-17 配置为生产值，但两个滚动标签尚未首发，GitHub 真实网络下的清单拉取、对象下载与 302 跳转校验未实测（隔离实例的下载链是用 `test: true` 开发信任文件对本地 https 源验的）。失焦窗口里试运行被误报失败（5 s 一拍取不完 `theme-ready`）已在隔离实例复现并修复（勘误 #32）；修复后在最终构建上失焦状态重复应用 10/10，内核取走请求后约 0.1 s 到「使用中」（证据目录 P6-32，前后各有一次请求节拍的直接量测），生产宿主上尚未目视。
11. 失焦窗口里主题请求仍要等请求通道的下一拍（规则 28 既有设计，本次不改）：窗口可见但未聚焦时内核 5 s 才取一次请求，实测排队的主题请求等 3.9–4.0 s 才被取走；刚打开设置面板时面板自己的十几条请求排在前面（每拍取 8 条），头一下操作实测等过 15–23 s——期间卡片显示「正在应用」，不出错、不丢请求。真机上点击本身就让窗口聚焦（回到 1 s 一拍），只有「点完立刻切走」才会碰到；#32 修的是试运行开始之后那一段。取证时别用 `document.hasFocus()` 判断窗口是否失焦（CDP 重载后它恒报 true），看 System Events 的 `AXFocused`，或直接量请求节拍。

## 16. Theme Engine 3.1 勘误（2026-12-22，专项「按需下载、独立热更新、缓存一致性与运行时稳定性」）

本节冻结 3.1 的跨模块口径；与上文冲突处以本节为准。

### 16.1 统一资源锁读取与损坏恢复（R02／R03，§5、§6.1）

- 锁目录里每个 `<digest>.json` 只经 `scanLocks()` 进业务流程：常规文件、非符号链接、严格 JSON、结构自洽（`validateLock` 重算 digest）、文件名＝内容摘要。此前只比对 `digest` 字段：内容被改而字段保留的锁会带着坏结构进流程（版本冲突循环抛 `packages is not iterable`，所有主题的检查／首装全成 `version_conflict`；列表与 GC 抛错）。
- 不合格的锁先按**可信来源**重建：配置文档内嵌的 `lock`／`previous`、窗口已载入或在途操作手里的锁、盘上清单按 `mkLock` 重算；重建＝临时文件＋原子替换，回读复核通过才放行。文件名与内容摘要不一致的自洽内容归位到正确文件名。**缺失**的锁文件不重建（不复活已删除的主题）。
- 重建不了的隔离为坏锁：不进候选集合、不拖垮列表与别的主题；`theme-list.diagnostics.corruptLocks` 计数。本代对同一把坏锁（文件名、大小、修改时间与可信来源——域最近一次读配置是否成功、盘上清单各文件的名字／大小／修改时间——都没变）只试一次重建，读路径不再为它重读配置与清单；清单后来补回、同名重写，或配置从读不出恢复成可读，会再试一次（只记读没读得出、不记 revision：读不出时缺了最主要的可信来源；可读期间配置换锁不会让坏锁变得可修，写进配置的锁都先过了载入核对；读没读得出以试过之后的那次读为准——扫描开头的值可能是上一次读的旧值）；名不符的自洽副本只有在正确名字下的文件本身有效时才算多余，否则改名覆盖过去，盖好后同一次扫描里就不再算坏锁（`corruptLocks` 不依赖目录遍历顺序）。其正文里出现过的对象摘要保守视为仍被引用（GC 推迟回收、清单文件不清）；无人引用（不在文档、窗口、在途操作、每主题最新锁里）且修改时间早于 7 天的坏锁在 GC 时清走。配置读不出时 GC 什么都不删（失败关闭）：文档里的活动锁与回滚锚点都看不到，照常回收会把在用版本当成「不是每主题最新锁」删掉，配置恢复后主题载入即 `integrity_failed`。
- `chain()`（载入核对）追加：锁的包集合＝清单里该主题的依赖闭包（少一项会让未核对的对象绕过核对）、`hostApi` 一致；盘上锁损坏时就地按内存锁重建后回读。核对过的对象字节直接交给引导脚本逐字拼装，不再读盘（关掉 §15.7 的 TOCTOU 窗口，同一次操作内同一对象只读一遍、算一遍摘要）。
- 盘上清单回读时重跑全部结构规则（§4.4）：半截或被改坏的清单不再驱动更新、选锁与版本冲突判定；`update` 意图过 hostApi／格式闸门（与 `apply`、`check` 同口径），不再白下载全部对象并落一把必被载入核对拒绝的死锁。
- `install()` 复用同名锁的条件是盘上内容严格有效；写完回读验证。`wAtom` 被 SIGKILL 打断留下的 `.tmp-*` 在启动与 GC 时回收。

### 16.2 版本健康记录（R01）

- `assets/health.json`（`{ schema: 1, failed: { <身份>: { error, count, at } }, held: { <身份>: { at } }, sync: { fails, at } }`，身份＝`主题@版本:入口包 rawSha256`，与清单序号无关——锁摘要把 `catalogSequence`／`catalogDigest` 算了进去，按锁摘要记的回滚保留会在清单重新编号后失效；锁里找不到入口包时退回锁摘要）：状态记录与不可变资源摘要关联，不改被签名覆盖的内容。回读只认 `init_failed`／`integrity_failed` 两类错误码（其余当作没有记录，不下发任意文本）；`at` 晚于当前时间（时钟回拨）按过期。R2 起身份改为 `主题@版本:依赖闭包摘要`，另增 `good`（跑过的版本）、`unread`（读不出的锁的计时）两张表与「跑过」的序号计数 `n`——见 §17.1、§17.2、§17.11。
- `failed`：只认明确属于该版本的终态 `init_failed`／`integrity_failed`；取消、窗口销毁、网络、revision 冲突不记。7 天过期；试用首帧成功或提交成功即清除。选锁口径自 Theme Engine 3.1 R2 起见 §17.1（判失败的版本只经用户出手重试，不再「全部判失败就退回最高序号那把」自动选中）。自动同步对判失败的候选按次数退避（10 分钟→1 小时→24 小时）不再报 `latest`；手动「检查更新」「更新并应用」「重试」不受影响。
- `held`：用户主动回滚（`theme-rollback`）后被换下的版本记一笔，自动同步不立即把它更回去；手动更新**提交成功**才解除（试用首帧只清失败记录——试用期间被别的窗口的 revision 冲突打断时，保留仍在）。目录出现更新的版本时照常更新。R2 起 held 同时约束普通应用，回滚到的版本解除它自己的记录（§17.4）。
- `theme-list.themes[i]` 新增 `failed`（最新候选的失败记录 `{ error, count, version }`，仅当它与在用锁不同且未过期）与 `rollback`（`previous` 指向的锁在盘且自洽）。

### 16.3 卸载事务（R04，§6.3、§8.1）

- 新增 `store.prunePrevious({ protocol: 1, expectedRevision, themeId })`：`previous` 指向该主题时在文件锁内清空、revision 递增；不是该主题＝不改（`changed:false`）；revision 不等＝`revision_conflict`（带权威快照）。
- `theme-list.operations[i]` 带 `own`（是否本窗口发起）：面板只采纳本窗口的失败记录，且每条只采纳一次（主进程把失败记录留 60 秒，重试成功后不随重列复活）。
- `theme-remove` 顺序：复核 revision 与引用（活动主题、本主题在途操作、另一窗口正在删→`busy`）→ `prunePrevious` 事务 → **事务之后复查**（R2：主题已是活动主题、本主题有了新的在途操作、修订号不是事务回来的那一个——都不删；守卫覆盖全程；归属可确认的坏锁一并清走，只剩坏锁的主题也能卸载，§17.6）→ 逐个删锁（等事务期间锁已被别的窗口的 GC 删掉＝已删，照常收尾）→ GC（`freed`＝本次实际删掉、且属于该主题锁引用的对象字节数）→ 广播。任何一步之后进程异常退出，盘上都是自洽状态（配置先落盘；删到一半的主题仍是「已安装未启用」，再点一次删除即完成）。删除期间别的窗口对该主题的 `prepare`／`prefetch`／`load` 回 `busy`。
- 只有活动锁的文件丢了才按内存锁重建（崩溃丢文件的自愈）；`previous`／别的锁文件缺失＝主题已被删除，不复活——回滚遇 `previous` 文件读不出时：文件还在（半截／被改）先按文档里的锁重建再回滚（重建不了回 `integrity_failed`，不清回滚指针）；文件确实不在才有事务就清掉 `previous` 并回 `no_previous`，旧 store 下失败关闭、不写回锁文件。域启动时 `healPrevious()`：`previous` 指向的锁文件已不在盘上（旧版本卸载留下的悬空引用）即用事务清掉（文件还在哪怕半截，交给扫描重建，不清）；旧 store（未完全重启）没有这一步时 `previous` 原样保留、回滚照旧失败关闭。
- 主题存储族 `theme-store.cjs`、`theme-contract.cjs`、`theme-json.cjs`、`theme-store-worker.py` 是冷文件：引导层 `inject-main.cjs` 启动时一次性 `require` 成 `themeServices`，域换代不重载——改它们要完全重启才生效，域文件里对 store 的新方法做能力探测降级（`docs/rules/install-release.md` §8 的冷文件清单已含这几个文件）。
- GC 触发：成功换锁后延迟 30 秒（空闲账定时器，合并调度；排水期被撤掉的在 `resume()` 后补排）、正常卸载后、窗口销毁／导航、域启动、空间预检不过时先安全回收再判。启动时 `sweep()` 清理陈旧 `.part` 与各目录 `.tmp-*`。

### 16.4 取消、排水与多窗口（R06，§8.2）

- 等待 `themeExec` 期间被取消：BOOT 段之后不再投脚本体（没有实例要收拾）；若脚本体已执行（实例已建），把实例交给窗口后立即以 `cancelled` 收尾，会话收到终态当场销毁它。不注册令牌、不起 8 秒定时器。
- 共享航班的等待者各有自己的取消信号：本窗口取消立即离场，航班留给别的窗口；最后一个等待者取消才中止。重定向跳间被取消时新到的响应立即释放。操作收尾后不再推进度（终态只推一次）。
- 排水（域热换）：`quiesce()` 先取消未进提交段的操作再等在途操作走完；退避等待在排水期立即放行；监督核保留旧代继续服务时调 `resume()` 恢复退避。排水期在途取件取回的请求，除白名单里的只读与收尾动作（get／list／ready／cancel／diag／stats）外一律不进旧代，回 `unavailable`（面板按操作失败显示，用户可重试；不做自动重发）——写类请求（prepare／prefetch／remove／rollback／apply／reset-config）与会起异步工作的读类请求（load／check／sync）都在内（R2，收口审查：此前只列写类）。已结束操作的记录除 60 秒定时器外另按结束时间在读表前惰性回收（定时器可能被排水栅栏丢弃）。
- `theme-load` 等待执行期间窗口销毁时不记载入账；期间锁文件已不在盘上（主题被别的窗口卸载）时回 `not_installed` 并随回执交出实例 id，会话让那个已激活的实例自行销毁。

### 16.5 自动同步与面板（R05、R09，§9.4、§10）

- 清单拉取在途合并（并发首装、自动同步与手动检查撞车共用一次网络）。自动同步失败后按次数退避（30 秒→2 分钟→10 分钟→1 小时，记在 `health.sync`）：手动路径任何一次成功拉取都清掉退避。~~只拦新一代域的第一次自动同步；同代内重试照旧~~——R2 起每一次自动调用都受退避约束（§17.5）。
- 渲染端自动同步链：终态监听先于请求登记（终态早于回执不再白等 120 秒）；回执 15 秒仍无终态时查一次操作表，记录已是终态（或已不在表里）即放行，仍在途则等 120 秒兜底。
- 「校验并修复」（`redownload`）收尾前照旧过一遍载入核对（锁文件、清单摘要、闭包；对象在 verify 阶段核对）：核对不过按其错误码收尾，不会报「未发现损坏」而载入仍失败。锁文件算不算一处修复看两个时点：受理时已坏（途中被扫描或别的窗口重建也算），或收尾核对之前才坏（核对重建）。
- 面板：「重新下载」统一为「校验并修复」；结果照实说（「未发现损坏。」「已修复 N 项资源。」）；新候选试用失败时说「更新失败，继续使用 x。」（x＝在用版本；R2 起候选状态照实区分，见 §17.7）；状态行写明可更新到的版本；在途操作给「取消」（提交段与他窗操作不显示）；未安装主题不显示修复／删除；`busy`／`no_previous`／`not_installed` 不再以「操作失败（码）」露出；`busy` 只算本窗口的在途操作；目录没回来前总开关不凭静态目录猜已安装主题；面板关着时本窗口失败的操作重开仍见原因——主进程留着的记录显示一次并给重试（只采纳 `own` 记录、每条一次、按客户端记，经实时事件到达的失败同样登记）；`no_previous` 的文案是「没有可回滚的版本。」不带动作；激活菜单项时先把焦点放回 ⋯ 按钮再执行；他窗的提交段记录不算本窗在途；别的窗口删了主题后同 revision 的再广播触发重列；`rollback === false` 时场景出错只给「回到默认」。
- 评估自动更新开关：现有入口（总开关＋「检查更新」＋静默自动同步）已覆盖，不新增设置层级。

### 16.6 引导脚本分两段（R08，§8.3）

BOOT 里的 `instance`／`nonce` 每次随机，写进脚本体就让脚本体每次都是新字符串，冷层 `vm.Script` 的语法校验永远命中不了 V8 编译缓存（约 1.6 MB 同步编译约 25 ms，占一次载入主线程块的九成）。改为：先投一段极小脚本把 BOOT 写进隔离世界的 `window.__raxBoot`，再投与锁一一对应的固定脚本体（`var BOOT=window.__raxBoot;`，开头带形状断言：BOOT 缺失或 instance／nonce 不是 32 位十六进制即抛错）——同一把锁第二次起编译≈0 ms。本机实测（Node 26，对象按真机尺寸填充，n=40）：`theme-load` 主线程 P50 27.7→1.3 ms，其中 `vm.Script` 编译 25.2→0.6 ms；缓存命中的 `apply` 进程 CPU 39.2→5.4 ms。BOOT 段与脚本体之间窗口导航（`forget()`）就不再投脚本体。两段都经 `themeExec`（位置卫兵＋只编译不运行的语法校验＋执行同一份字符串）。按窗口串行投递（同窗的实载与试用不能交错，否则后到的脚本体可能读到另一段 BOOT）。

### 16.7 渲染端会话（R10，§9.1）

- `theme-load` 在途去重：同一把锁在载入时再来快照不重复发请求；回执晚到时若快照已换锁、或同主题已有实载实例，不再挂第二个 live（主进程每条 `theme-load` 都新建一个隔离世界实例，两个 live＝两份 Pixi、两个 GL 上下文一直跑），晚到实例收到 `dispose`。
- 回到默认清 `lastFault`；`done` 账只给有试用实例的操作记并随试用实例清；转正后旧草稿不回流；会话 `dispose` 先冲刷未落盘的统计增量。
- 主题包：snowtale 1.5.5——provider 的 run 释放时销毁它的 WebGPU 工厂（此前从不调用工厂的 `dispose`，改设置／几何重挂／热更每开一个新 run 就多留一个 GPU 设备），探测的异步续体在释放后不再申请设备、不自检；frostrink 1.1.2——首帧只认真正画出来的一帧，`dispose` 置空场景与宿主图层。回归：`tests/theme-engine-31-pack.test.cjs`。

### 16.8 本节未改、如实列出的项

- `dev-local.json`（数据根下的本地源码覆盖）仍是无开关的开发后门：本机可写数据根即能让隔离世界执行本地任意 JS。与 §15.7 同属「本机同用户改写数据目录＝已攻陷」的威胁模型，是否加显式开关待维护者决定。
- 盘上清单没有超出本机文件的真实性锚点（§4.2 去签名层的既定设计）：被改写且结构合法的清单能把更新导向「已发布对象」的错误角色，但只能引用信任源上确实存在的对象。
- 隐藏／最小化窗口里的试运行拿不到首帧仍会 `init_failed`（§15.10）：现在有失败记录的 7 天过期与退避、不阻断手动操作，但「暂缓判定」（页面隐藏时推迟 8 秒超时）需要新的渲染端→主进程动作，未做。
- 运行期故障（提交之后）没有自动回滚（§9.1 设计如此），面板给「回滚」。

## 17. Theme Engine 3.1 R2 勘误（2026-12-23，专项「版本一致性、健康状态、缓存回收、热更新与性能」）

本节冻结 R2 的跨模块口径；与上文冲突处以本节为准。外部审查的两个 P1——GC 删掉最近正常运行的版本却留下更新失败的版本、主动回滚后普通应用又选回被回滚的版本——根因相同：各入口各写一套「取最新」的规则（选锁滤失败、GC 只看序号、回滚记录只在自动同步里查）。R2 把它们收敛成同一份分类事实。

### 17.1 统一版本分类与选择（`classify`）

- **版本身份** `ident`＝`主题@版本:依赖闭包摘要`（入口包连同它必需的全部依赖包的「id@版本:字节摘要」排序后的 sha256，取前 32 位十六进制），不含清单序号与摘要：无关主题发版、清单重新编号，同一版本的健康记录与回滚记录都不失效；同版本换了必需依赖（FX／schema／运行时）就是另一个要重新验证的候选——审计实测：此前只看入口包字节，同版本换依赖的新闭包沿用旧的健康与回滚记录，更新、检查、同步也都不认它。
- **有更新**＝目录版本更新，或版本号相同但依赖闭包变了（版本号更低的不算）；`theme-check`、`theme-list`、`theme-sync`、`resolve(update)` 同口径。
- 渲染端自动同步链发起的更新带 `auto: true`（只许 `update` 意图）：域判过 `latest` 之后，候选若已被别的窗口判失败进了退避、用户刚回滚了它、或健康记录此刻读不出，不再试运行——原地核对后以 `detail.skipped: "cooling"` 收尾。自动同步链的预取（`theme-prefetch`）同样带 `auto: true`（见 §17.5）。
- 一个主题在盘上的锁按身份归并，每个版本只看序号最高那把（`top`）。**偏好顺序**（高的在前）：①未判失败且未被回滚的（含尚未试运行的预下载候选——应用时照常试运行把门）；②跑过但最近一次试用失败的；③没跑过、判失败的；④被用户回滚的。同级按清单序号。`selected`＝活动锁，否则偏好序第一；`healthy`＝最近一次记成「跑过」的版本（提交成功、或用户主动回滚到它；先后按只增不减的序号，不看墙钟时间——§17.11）；`newest`＝盘上序号最高的锁。
- 应用（`apply`）、启动载入（`theme-load`）、更新（`update`／`prefetch` 的基准）、检查（`theme-check`）、列表（`theme-list` 的 `installedVersion`）、自动同步（`theme-sync` 的 `current`）、GC、卸载共用 `classify`，不再各自排序、各自过滤。`update` 是用户明确点的「更新并应用」：以目录最新版本为目标，判失败／被回滚的版本也照走试运行；目录不比已装新时原地核对（＝对手上这把的重试）。
- **自动路径不替用户重试**：不是活动锁、又判失败的版本，`theme-load` 回 `init_failed`；自动同步对判失败的候选按次数退避不报 `latest`。出手应用才再试运行。
- `theme-load` 对活动锁直接走载入核对，不扫锁目录（主题在用时最高频的路径，R2 实测：0 次目录扫描、7 次摘要；3.1 为读锁 2 次、8 次摘要）。

### 17.2 健康记录：`good`（跑过的版本）

- `assets/health.json` 增一张 `good: { <身份>: { at, k } }`（`k`＝只增不减的先后序号，计数 `n` 一并落盘）：**提交成功才记**（`markGood`，同时解除该身份的失败与回滚记录）；用户主动回滚到的版本同样记（它就是最近跑过的版本，§17.11）。首帧、下载完成、落锁、预下载一律不记（I12）。
- 域启动时给配置文档里的活动锁与回滚锚点补记（`markRan`，只记不动别的记录——回滚锚点可以正是用户刚回滚掉的版本）：文档里的锁都是过了首帧＋提交才写进去的；3.1 R2 之前装的主题由此被 GC 保护。分类时文档里的锁即使没有记录也按「跑过」算。
- 健康文件读不出来（EACCES／EIO…，不是不存在）时不缓存空表、不落盘：这一代的改动排队，文件读得出来后按序补做再写（审计实测：首次读不出来就当空表，下一次写入会把回滚记录丢掉并落盘）。**读不出来期间读也失败关闭**（§17.10）：GC 不删别的主题的锁、非活动主题不做版本选择、自动同步不驱动。
- `failed` 记录的存活另认一半来源：最新清单上仍在发布的版本，即使没有锁在盘（下载／核对阶段就判失败的候选），记录也留着——退避不被 GC 清掉；版本不再发布后才清（§17.10）。
- 三张表（`failed`／`held`／`good`）各至多 64 条，超出丢最早的（`good` 按序号）；盘上锁与文档里都不再有的身份在 GC 时清掉——被回收的锁同一轮就清（连续两次回收结果一致）；卸载当场清掉这个主题的回滚与「跑过」记录；有坏锁在时不清——坏锁背后可能正是某条记录对应的版本；最新清单看不清（没有完好的清单、或还有读不出／不合格的清单）时失败记录不清（§17.11）。健康记录不授权任何资源执行：完整性、签名、主机兼容性验证始终优先。

### 17.3 GC 保护集与失败关闭

- **每个主题有界保留三把**：`selected`（选锁口径，与面板一致）、`healthy`（更新失败不挤掉最近成功运行的版本；用户主动回滚到的版本也在内）、`newest`（更新候选：失败／被回滚／预下载未试运行，留给手动重试与更新）。此外照旧保护活动锁、`previous`（被显式删除的主题除外）、仍被窗口载入的锁、进行中操作的目标锁。其余历史版本可回收。
- **读不了≠没有**：锁目录枚举失败（EACCES／EIO／EMFILE…，非 ENOENT）时 GC 什么都不删，卸载与主题列表回 `io_error`（列表回执的 `diagnostics.scanError` 可诊断）；对象目录枚举失败时对象一个不删；清单目录枚举失败时不接受新清单（`io_error`）、不清清单。
- **读不了≠坏锁**：单个锁文件瞬时读不了（EACCES／EIO／EBUSY…）记成 `unreadable`——GC 不删它（哪怕修改时间早于 7 天），它引用了什么不知道，所以这一轮不回收对象；下一次读得出来就自己恢复。可信来源（配置文档、已载入、在表的操作）里有同一把锁（文件名＝锁摘要）时就地重建，重建好这一轮就当好锁；重建不了记下归属（计入 `damaged`、卸载能清走）。一直读不出、也认不出来的：记下首次读不出的时间（`health.json` 的 `unread` 表），连续 7 天读不出且没人引用才当坏锁清走（§17.10）。只有「读得出来却不合格」的才是坏锁。列目录与读之间文件没了＝跳过；同名目录不是锁、不算坏锁、不动。
- 文件在不在分三种：在、确实不在（ENOENT）、说不好（其余 I/O 错误）。回滚与启动维护只在「确实不在」时清回滚指针；说不好按还在处理（失败关闭）。`theme-load` 收尾也只有文件确实没了才判「已被卸载」。坏锁的修改时间在未来（时钟回拨）不算「刚坏」。
- **引用集合不完整的坏锁**（正文截断到摘要之前、或读不出字节）还在时，这一轮不回收任何对象——不能证明安全就不删；包表能完整解析的坏锁，其声明的对象保留、其余无引用对象照常回收。有坏锁在时清单与健康记录都不清。无人引用的坏锁留 7 天。
- **坏清单**（读得出来却不合格的 `catalog/<序号>.json`）：没有锁引用它的，1 小时后回收（此前永远留着、每次扫描都要读一遍）。
- 锁删不掉（Windows 文件占用等）：这一轮它的对象与清单照旧当被引用，下一轮再删——不留一把内容自洽、对象却没了的悬空锁。
- 坏锁的可信归属按文件名在域代内保留：本代不再重试的坏锁沿用上次的结论（此前归属只活在一次扫描里，卸载时看到的坏锁没有归属、删不掉）。
- 排水期（域热换中途）窗口销毁不做 GC；`assets/` 根下的 `.tmp-*` 也在启动清扫之内。

### 17.4 主动回滚的版本选择意义（P1-02）

- 被回滚的版本在偏好序里排最后：只要盘上还有别的版本，普通应用就不选它（哪怕别的版本判过失败——那也只是再试运行一次）。盘上只剩它时，用户点应用＝明确重选。
- `theme-rollback` 换下的版本记 `held`；**回滚到的版本解除它自己的回滚与失败记录**（`markChosen`：它是用户此刻的选择——状态机实测 A、B 之间来回回滚后，刚回滚到的 A 一边正常运行、一边还挂着回滚记录，之后普通应用宁可选判过失败的 B）。
- 回滚记录只在两种情况下解除：用户明确重选该版本并提交成功（更新并应用），或它从盘上消失。清单重新编号不解除；普通应用不清除；回滚不是永久禁止更新——新版本 C 照常发现、照常更新。
- 提交后若「上一个锁」与刚提交的是同一个版本（清单重新编号后的旧序号锁、按新清单重算前的旧锁），用事务清掉这个无意义的锚点——回滚不该只在同版本的两把锁之间打转。

### 17.5 自动同步的退避

- 每一次自动调用都受 `health.sync` 退避约束（30 秒→2 分钟→10 分钟→1 小时），不再只拦新一代域的第一次：失败后门闩回滚，浮层重载／多窗口初始化的下一拍不再立刻打网络。自动同步驱动、随后以网络类错误（离线、404、超时）或 `io_error` 收场的更新与预取（请求带 `auto: true`）同样记一笔退避——只记在自动链发起的操作上，手动操作以网络类错误收场不占自动同步的退避（§17.10）。手动检查／更新／应用任何一次成功拉取都清掉退避（网络恢复后点一次检查即可续上）；回放／过期的清单不算恢复。退避记在盘上，跨域代与重启有效；`at` 在未来（时钟回拨）不退避。
- 没装过主题的 `theme-sync` 不占门（零网络、同代里后来装了主题照常受理）；活动锁的文件此刻读不出或不在时，主题仍算已装。
- 冷层在窗口里执行引导脚本超时（`exec_timeout`）回 `window_busy`：窗口一时没空是环境问题，不记成版本失败；面板给「重试」。

### 17.6 卸载、坏锁归属与修复

- `theme-remove`：`removing` 守卫覆盖全程；事务之后复查（活动主题、在途操作、修订号、域是否已进排水），任一不符即中止、不删；随后按现在的盘面重算要删的锁（等事务期间别的窗口拉回清单把坏锁重建好的那把也删）。锁目录枚举不了回 `io_error`。
- 清单目录枚举不了时「更新并应用」「校验并修复」如实回 `io_error`（不是离线）。空间预检时配置恰好读不出：回收做不了（失败关闭），陈旧的半截下载照清。
- **坏锁的可信归属**：重建时找到过摘要相同的可信锁（配置文档、窗口已载入、在途操作、盘上清单重算）才记 `themeId`；坏锁正文自报的 `themeId` 不采用。归属可确认的坏锁：`theme-list` 计入该主题的 `damaged`、该主题算「已安装」（可修复、可删除）；卸载时一并清走。归属无法确认的：隔离——不凭「看起来像」删除，GC 7 天后回收。
- 「校验并修复」（`redownload`）：盘上已没有可用的锁时按最新清单重算一把（对象都在就不下载），照旧试运行＋提交；受理那次扫描重建好的锁也算一处修复（`scanLocks().repairs`）。**修复不替用户重选**：能修到的版本若是用户回滚过的、且不在用——不试运行、不提交、不解除回滚记录，回 `rolled_back`（§17.10）。
- **锁钉着的清单文件坏了**：先按「同一主题版本、同一包集合」在盘上更新的合格清单上重算一把锁（对象是同一批）；同版本再没有完好的清单可依时，修复退到最新清单上的这个主题，把主题修到可用。重算的锁提交后，同一版本的旧序号锁不当回滚锚点（它钉的清单已坏，回滚对它只会 `integrity_failed`），用事务清掉。联网拉不到清单时如实报网络错误（离线修不了，不是完整性失败）。

### 17.7 面板（§9.4）

- 状态行按主进程的候选状态照实说：活动主题被回滚过的——「已回滚至 x · 可手动重试 y」；预下载候选——「使用中 · y 已下载，可应用」；已下载未启用且最新候选被回滚——「已跳过 y，可手动重试」；只剩坏锁——「资源损坏，可校验并修复」。
- `theme-list.diagnostics` 另给 `healthError`（健康记录此刻读不出）、`unreadableLocks` 与 `corrupt`（至多 8 条明细：文件名前 12 位、可信归属、类别 `unreadable`／`corrupt`、原因、引用是否完整）；上一个锁钉着坏清单或清单不在时 `rollback: false`（回滚对它只会 `integrity_failed`）。
- 在途：卸载请求发出后状态行「正在卸载…」、按钮与菜单禁用、不重复发；回滚在途「正在回滚…」、按钮收起、只发一条；点「取消」立即「正在取消…」并收起按钮，终态前不重复发。检查更新成功后重列，状态行的「可更新至」跟着新目录走。
- 实载失败按错误码给入口（`session.status().lastFault.code`）：`integrity_failed`→「场景资源损坏，可校验并修复。」（`redownload`）；瞬态码（`busy`、`unavailable`、`receipt_timeout`、`timeout`、`io_error`、`file_in_use`、`window_busy`）→「场景暂时没能载入，可以重试。」（会话 `retry()`：没有实载实例时重新走一遍快照仲裁）；其余照旧给「回滚」或「回到默认」。
- 主进程回 `rolled_back`（修复能修到的只有回滚过的版本）：错误区说明「能修复到的只有你回滚过的版本，没有替你切换。要用它，请手动更新或应用。」，不带按钮。
- 不在用的主题更新失败时说「更新失败，已安装的 x 仍可应用。」；失败的就是在用的那把锁本身才说「场景初始化失败。」。状态行保留一行高度（空着也不塌），进度变化不挤动按钮。
- `damaged > 0` 时错误区给「部分资源损坏，可校验并修复。」＋「校验并修复」（`redownload`）；盘上只剩判失败的版本时错误区说「场景初始化失败。」＋重试（走更新），不说「继续使用 x」。
- 版本·体积行、应用按钮、⋯ 菜单沿用；`installedVersion` 恒为普通应用真正会用到的版本。

### 17.8 主题包：本轮不改

- 写 T57（WebGPU 设备创建与销毁逐一配对）的探针时发现主线 `19-gpu-mpm.js` 的 `fail()` 直接丢掉 `device`／`resources` 引用而不销毁——自检途中抛错、WGSL 编译失败这些路径上，那份 GPUDevice 连同自检建的缓冲一直留到垃圾回收。
- **不在本线修**：并行线 SnowFX 5.2（PR #1048）重写了这个文件并修掉了同一处（`fail()` 与 `dispose()` 共用释放、当场销毁失效设备），已先于本线合并、snowtale 升到 1.5.6。按「后续分支已修复的，验证后保留现有实现，不得重复开发」——本线不动主题包；100 次创建／销毁配对用例（`tests/theme-engine-31-r2-pack.test.cjs`）随本线带进主线，在 SnowFX 5.2 之后的包上通过。

### 17.9 本节未改、如实列出的项

- 正式实例在提交之后的运行期故障没有上报主进程的动作（沿用 §9.1：面板给「回滚」）；用户回滚即记 `held`，普通应用不会再选回它。试运行在应用时把门：故障版本若再次被应用，试运行同样失败、记 `failed`。
- 提交的回执丢了（超时／`io_error`）而配置其实已经落盘：按当前文档认账，这次提交仍算成功（记「跑过」、照常广播）。连接阶段（响应头到达前）的取消只标记航班，请求要到响应或超时才真正停下（有界，等待方已立即离场）。
- 锁目录／对象目录／清单目录下不合名的文件（非 64 位十六进制名等）一律不动、不计数；同序号的清单文件被本机改写成「结构合法但内容不同」后，联网拉回的同一份会被判成回放而不落盘（本机改写数据目录＝已攻陷，§16.8）。
- 隐藏／最小化窗口里的试运行拿不到首帧仍会 `init_failed`（§16.8）。
- 常驻主题代码体积：200,645 → 224,495 B（预算 137,000，主线在 R2 之前就已超出；R2 新增 23,850 B——assets +19,704、overlay +4,146、store ±0、ui ±0，主要是 `classify`、GC 与卸载重写、坏锁与清单修复路径、健康记录缓存与盘上对齐，以及 §17.10／§17.11 的失败关闭与「读不出」计时）。主包 ZIP 3,239,235 → 3,246,195 B（+6,960 B），解压后 11,806,479 → 11,831,028 B（文件数 81 不变）。两组数字都在合并基线（主线 `aaecd602`）与本线终态提交上用 `release_tool.py build`、`scripts/theme_pkg.py resident` 本地实测（2026-12-23）。
- `getDoc()` 每次读两遍配置文件（`schemas()` 先读一次算缓存键、`themeStore.get(schemas())` 再读一次）是主线既有行为；要改 `theme-store.cjs`（冷文件，需完全重启），本轮不动。
- 域代内 `bootGen`（每个窗口号一条）与 `healthMut`（健康文件读不出期间每次改动一条）两张小表不设上限：前者受窗口数约束，后者只由用户动作触发。

### 17.10 三轮独立审查后的修复（2026-12-23）

三轮独立审查（事务与版本一致性／性能与资源生命周期／对抗性）在同一处挖出最重的一类问题：**健康记录文件读不出来时被当成「没有任何记录」**——启动维护的 GC 会把正常版本删掉、只留下失败版本，回滚记录与退避全部失效，自动同步会把用户回滚掉的版本更回去。R2 此前只给「写」做了排队保护。以下口径以本小节为准。

- **健康记录读不出期间，读也失败关闭**。GC 不删别的主题的任何锁（只删被显式卸载的主题）；非活动主题的应用、更新、修复与非活动载入一律回 `io_error`（说不清哪个版本失败过、被回滚过、跑过——不做版本选择）；自动同步这一轮不驱动（`skipped`），自动链驱动的更新让路。活动主题照常（活动锁来自配置文档，不靠健康记录）。读得出来后的**第一次读**就把积压的改动补做并落盘（此前要等下一次「有东西可写」的改动，其间进程一退出就丢）。`theme-list.diagnostics.healthError` 可诊断。
- **健康文件内容损坏**（能读、解析不了）时记录按空表用（应用照常，下一次写入覆盖坏文件——T34 保留）；但损坏那一刻盘上的锁这一代都留着（`corruptKeep`）：启动维护会立刻用空表把文件重写，只看「此刻是否损坏」的话保护窗口一闪而过。下一代按（已经重写的）记录来。运行中才发现被改坏的（这一代手里有完好的缓存）按缓存修回来，见 §17.11。那一刻锁目录枚举不了的，按「全留」记（不建成空集——收口审查）。
- **清单与对象的一次瞬时读不出不是缺失、也不是损坏**：按 `io_error`——不联网重下、不重算锁、不记版本失败（此前在用的健康版本会被记成 `integrity_failed` 留 7 天，自动载入拒绝一个完好的版本，离线时白跑一趟重下）。盘上有清单此刻读不出时修复不退到「最新清单上的版本」（说不清同版本的那份在不在）；最高序号的清单读不出时更新与修复回 `io_error`（不拿旧的当最新、不判「已是最新」）。锁目录枚举不了时非活动主题的载入、手动检查、修复同样回 `io_error`——不当成「没装」、不把已装的当没装报「可更新」、不按「没有可用的锁」重算；回滚时上一个锁的对象只是此刻读不出，也回 `io_error`（不记版本失败、不清回滚指针，§17.11）。
- **一直读不出的锁**：可信来源里有同一把锁时就地重建（见 §17.3）；重建不了记下归属。认不出来的记下首次读不出的时间（`health.json` 的 `unread: { <文件名>: { at } }`，至多 64 条）：不满 7 天一律留着——哪怕修改时间很旧（审计实测的 P1：锁文件一次瞬时读失败被当成坏锁删掉）；刚写的（修改时间在 7 天内）也留着；被配置文档、已载入、在途操作按文件名引用的永远留。此前这类锁既不像坏锁那样 7 天后清走、卸载也删不到，对象、清单、健康记录的回收从此永久停摆。
- **修复不替用户重选**：「校验并修复」能修到的版本若是用户主动回滚过的、且不在用（盘上可用的只有它，或要退到最新清单上的它）——不试运行、不提交、不解除回滚记录，回 `rolled_back`。它是明确重选的只有两条路：「更新并应用」与「应用」。
- **同步退避只记在自动链上**：以 `op.auto`（渲染端自动同步链的更新与预取都带 `auto: true`）为准，不再靠「门闩被哪条操作放开」间接判断（会错位：自动链第二条的网络失败漏记、手动失败误记）。
- **卸载与排水**：等清回滚锚点的事务期间域进了排水（换代中途），旧代回 `unavailable`、不动盘——新代可能已在应用同一主题；配置事务已落盘无妨，重试即完成。
- **同口径的内部收敛（不改行为）**：同一段同步代码里锁目录只枚举、全量扫一遍（`schemas()` 未命中时扫过的结果留给紧随其后的 `scanLocks()`，微任务一出本段同步代码即作废，写锁的函数也主动作废；活动主题的应用与更新不扫锁目录）；清单解析与结构校验按内容摘要缓存（至多 8 份，`cats()` 带回校验结果）；版本身份按锁摘要只算一次；`theme-load` 收尾与试运行设置各少读一次盘；`badTried`／`badWho` 随文件消失而清理；「有更新」「按主题分组」各收敛成一处。

### 17.11 收口审查与状态机实测补齐（2026-12-23）

R2 的四路独立审查与「让状态机的逐步不变量真正执行」之后的补齐。下列各条都有单测，逐条回退即红。

- **「最近一次跑过的版本」按只增不减的序号排，不看墙钟时间**：`good` 的每条带 `k`，每次记「跑过」取 `n + 1`（`n` 落盘；文件被改写得计数倒退时按表里最大的续）。此前比 `at`：系统时钟回拨之后最近跑通的版本反而排在前面，GC 挑中的「健康版本」是更早的那版——它钉着坏清单时永远清不掉（状态机实测）。
- **回滚到的版本记成「最近跑过的版本」**：用户主动回滚到哪版，哪版就是 GC 要保的那个（规格一直这么写，此前只解除它的记录、不记先后——盘上有更新的预下载版本时，刚回滚到的版本回收时被当成更早的历史版本清掉）。
- **记录丢失后的启动补记**：回滚锚点先记、当前锁后记——先后按序号排，当前在用的版本才是最近跑过的那个（反过来会把刚回滚掉的那版当成最近跑过的去保）。
- **被回收的锁，记录同一轮就清**：GC 按这一轮之后还留在盘上的锁清记录（此前按回收前的扫描结果清，要等下一轮——连续两次回收结果不一样）。
- **卸载当场清掉这个主题的回滚与「跑过」记录**，不等回收：盘上有修不好的坏锁时回收不清记录，旧记录会留到下次装回同一版本时再冒出来（用户回滚过的版本卸载重装后仍被当成「刚回滚过」）。失败记录照旧由回收按「是否仍在发布」处理。
- **最新清单看不清时不清失败记录**：盘上没有完好的清单、或还有读不出／不合格的清单时，说不清哪些版本仍在发布——此前唯一的清单被改坏后一次回收就把失败记录清空，清单补回来后自动同步又整包重下。记录有界（64 条）且过 7 天自然失效，留着无害。
- **读不出的三条路都如实回 `io_error`**：锁目录枚举不了时非活动主题的载入（此前回「没装」）、手动检查（此前把已装的当没装、照报「可更新」）、「校验并修复」（此前按「没有可用的锁」重算）；回滚时上一个锁的对象只是此刻读不出（此前回 `integrity_failed`，面板会引导去修当前主题）。
- **健康记录的缓存与盘上对齐**：每代记下自己最后一次读盘／写盘后的文件签名与内容摘要；请求入口发现签名变了、写盘前发现内容变了，就先与盘上对齐——别的代写过就采纳盘上的（换代中途新旧两代并存，旧代排水期里补记回滚、新代已经在写：此前各拿各的缓存写盘，旧代会盖掉新代写过的记录，新代也会盖掉旧代补记的回滚记录）；文件被改坏而本代手里有一份完好的缓存，就按缓存把它修回来，记录不丢（此前要等下一次写入碰巧整份重写才恢复）；读不出来就作废缓存、交回「读不出期间」的处理：要写的改动照常排队，读得出来后补做（此前写盘前核对时读不出来会抛出去：回滚请求回 `io_error` 而配置已落盘，回滚记录没排队、丢了——用例只覆盖过「新一代启动时就读不出」，没覆盖「这一代读过之后才读不出」）。回收开始前同样先对齐（回收多由定时器触发、不经请求入口；此前这一轮的记录清理会按换代前的缓存整份写回，盖掉别的代写的记录）。健康文件被外部删掉而本代手里的缓存不是空的，也按缓存修回来（本代只在记录清空时才自己删它；排水期的旧代不修——新代把记录清空、文件删掉之后，旧代采纳空表，不把换代前的旧记录救活）。今后改健康文件的格式要保持「合法 JSON、64 KiB 以内」：解析不了的新文件，会被仍在跑的旧版按它手里的缓存改回去。
- **主题列表遇到锁目录枚举不了回 `io_error`**（回执带 `diagnostics.scanError`）：面板沿用上一份列表（仍有在途操作时按既有 2 秒节拍有界重试，否则等下一次触发）；此前把已装的主题都报成「未安装」。
- **保护集不建成空集**：健康文件内容损坏、同一拍锁目录又枚举不了时，按「全留」记（此前建成空集且不再重建，「损坏那一代都留着」落空）。
- **面板五处**：卸载失败后的「重试」回到「确认删除」（此前落到通用错误行，重试发的是应用；主题已被别的窗口删掉时退出确认态，不卡住）；同主题别的操作的终态事件不再提前清掉回滚在途的标记；取消请求被主进程拒收（只回 `unknown_operation`：操作不存在、已结束、是别的窗口的、或已进提交段）或回执超时时撤掉「正在取消…」标记——操作还在跑，终态前还能再点（此前一直停在「正在取消…」、取消按钮收起到终态）；回滚失败后的「重试」仍是回滚（此前落成 `theme-prepare(apply)`，重放的是出错的当前版本；错误类别自带的意图如「校验并修复」照旧优先）；回滚回 `revision_conflict` 后点「刷新」清掉那条错误（此前它一直挡着会话故障的「回滚」入口，要关面板重开才回来）。
- **已知边角（未改，记在这里）**：主题列表因锁目录枚举不了而失败时，浮层启动链的补判要等终态事件（丢了才走 120 秒兜底），自动同步晚一会儿；被保护的历史锁（最近跑过的旧版本）钉着已损坏的清单时，面板只看在用版本与最新候选、不报「资源损坏」；应用它会得到 `integrity_failed`，走「校验并修复」恢复。回滚锚点钉着已损坏的清单时回滚按钮收起（`rollback: false`），锚点与那份坏清单要等换主题后才回收。请求入口只比健康文件的「修改时间：大小」：时间戳粒度粗的文件系统上（Windows 约 15.6 毫秒），别的代在同一粒度内写了同样大小的文件，这一次请求的读路径沿用旧缓存；写盘前按内容核对，不受影响。换代重叠期间旧代把记录表清空并删掉文件时（排水期会写记录的只有已在提交段的操作、在途自动同步和列表扫描的「读不出」计时，后两者都可能把表清空），新代可能按缓存把刚清掉的那条记录修回去（自动同步的退避记录，或一条「读不出」计时）。

状态机（`tests/theme-r2-state-machine.test.cjs`）此前「逐步核对不变量」的函数被一个同名操作函数顶掉、从未执行；现已改名让它真正执行，模型按本节各条补全（回滚记录按集合、换代补记、操作以版本故障收尾时记失败、三张表与模型逐项比对；锁文件真的不在盘上、之后又回到盘上的版本——按每一步收尾时的盘面判——不拿它的回滚与「跑过」记录去比，主进程可能清了、也可能没清；选锁期望按「记录还在」「已清」各算一次，对上任意一种即可；仍在发布的版本，失败记录照比），并固定时钟起点使同一颗种子可复现。20 个缺省种子约 2 秒；放大到 1000 个种子约 100 秒，验证全绿。

## 18. Theme Engine 2.0＋2.1 增补（2026-12-30，工作包 RaxBox/START.md；跨模块口径以本节为准）

**能力协商（ready 声明）**：包在 `ready { hostApi: 1, version }` 之外可声明 `caps: { ai?: 1, events?: 1, diag?: 1, link?: 1, policy?: 1, weather?: 1 }`（值＝该能力的协议版本，正安全整数）。Core 的已知表 `ZU_THEME_CAPS`（05-theme-session.js）逐键判定：值等于登记版本才授予，未知键／版本不符忽略并计 `drops.unknownCap`。无 `caps` 的旧包仅当 `themeId === "snowtale" && version >= 1.3.0` 沿旧规得 `{ ai, events }`，其余旧包零能力；首次协商授予至少一项能力才回放一次 `env`（零能力零新增帧，新 Core＋旧包＝旧契约）。Core 只读 `version`、无视多余 `caps` 键（旧 Core＋新包安全）。`event` 只投 `caps.events && mode === "live"` 的实例。

**按实例诊断**：同窗所有主题包跑在同一隔离世界、共享 `window`；包把诊断登记为 `window.__raxThemeDiags[boot.instance] = function(){ return row; }`（读取时现算，row＝`{ instance, themeId, version, mode, t, ...有界纯数据 }`），销毁只删自己的 instance 键与 themeId 键，单入口 `window.__raxThemeDiag()` 让渡给存活实例。`theme-diag` 请求新增 `{ instances: [{ instance, themeId }] }`（≤8 项），回执 `{ ok, t, diags: { [id]: row|null }, errors?, truncated? }`，逐行隔离、三级回退（instance 键 → themeId 键 → 单入口）标 `source`，≤16 KiB 封顶；`{}` 旧调用方形状不变。

**设置键与迁移**：每包新增键全部带 legacy 哨兵（snowtale 1.6.0：`weatherScene`／`buddyAutonomy`／`snowDetail`；frostrink 1.3.0：`playlistMode`＋`pl00Scene..pl13Scene`／`pl00W..`／`pl00D..`；obsidian 1.1.0：`palette2`／`lightFx`＋`lightIntensity`／`lightWidth`／`lightSpeed`／`lightSpread`／`lightSaturation`）。`migrateSettings` 补缺键取 `SETTINGS_MIGRATIONS[pack].add[k]` 的哨兵（旧用户升级不擅改）；新装首提交取 `schema.defaults`（新用户默认）。降级（目标锁 schema 更旧）：先把现用该主题完整设置原子写入 `assets/settings-snapshots/<themeId>/<lockDigest>.json`（≤8 份、≤32 KiB、0600），再投影到目标 schema 可表示字段（不可表示值落哨兵、新键剥除）并经 `validateSettings` 才进试用；重升时快照过目标 schema 校验才恢复并删快照；无安全投影路径 → `incompatible` 保持当前可用版本。`theme-rollback` 与 `theme-prepare` 的降级走同一条链。`theme-list` 回执新增 `settingsSchemas: { [themeId]: schema }` 与 `diagnostics.settingsSnapshots`。

**跨包联动（Core 低频仲裁）**：`caps.link` 的 live 实例间经 `linkReport`（包→Core）与 `link`（Core→包）传递，载荷 `{ version: 1, generation, seq, source, kind, ... }`，代际相等、seq 单调、键集精确、trial 不收不发：`rinkPhase`（FrostRink 为冰面唯一状态源，边沿上报 ≤4Hz，来源销毁／降级／fault／suspend → 消费者收 waiting）、`weatherSummary`（SnowTale 为天气源，只在变化时发 ≤2Hz：`scene／wind／light`）、`buddyTransfer`（offer→accepted→prepare→prepared→hide→hidden→commit→done，token 一次性、每步 2000ms 超时即 abort、同一时刻可见交接角色 ≤1；任一方可报 `transferAbort`；握手 kind 豁免速率门；接收方限 penguins／delivery 场景）。

**策略偏好**：五档 `auto|quality|eco|focus|static` 与联动开关存渲染端 localStorage（`zusage3.themePolicy`／`zusage3.themeLink`），**不写进主题文档 `runtime`**（旧 Core 的 `runtime.quality` 严格三值）。Core 按 `min(用户上限, 策略上限, 本地安全上限)` 向 `caps.policy` 的实例发 `policy { version, generation, seq, mode, level, reason }`（只在变化时发）；压力自适应未启用（无可靠全局耗时，禁常开诊断 IPC）。低电量输入（X20）：Core 惰性探测一次 `navigator.getBattery()`，`!charging && level <= 0.2` 记低电量，策略档升至 ≥2（reason `battery`，节能档起步）；平级优先序 `hidden > battery > focus > user > busy`——同为 2 档时低电量是更该让用户知道的原因；API 缺席／抛错／Promise 拒绝／对象形状不对一律静默无影响（策略照旧），`levelchange`／`chargingchange` 仅状态实际变化时触发重算，监听随 `dispose` 拆除。

**版本**：snowtale 1.5.17 → 1.6.0（snowtale.schema 1.1.1 → 1.2.0）；frostrink 1.2.2 → 1.3.0（frostrink.schema 1.0.3 → 1.1.0）；obsidian 1.0.7 → 1.1.0（obsidian.schema 1.0.1 → 1.1.0）。部署面：`domain-theme.cjs`／`overlay.js` 为热文件；`theme-contract.cjs`／`theme-store.cjs` 为冷文件（待完全重启）。
