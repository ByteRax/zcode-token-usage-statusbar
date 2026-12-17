# 主题包按需分发：构建与发布工具（`scripts/theme_pkg.py`）

依据 `specs/theme-on-demand.md`（§3 包模型、§4 清单与信任根、§13 构建工具、§14 resident 口径）。
本工具替代已删除的 `scripts/build_theme_engine.py`：主题代码不再拼进主包 `theme-engine.js`，
而是作为独立签名包按需下载。纯 Python 3.8+ 标准库；压缩/解压与 vm 校验经子进程调 node；
Ed25519 为 RFC 8032 纯 Python 实现，与 Node `crypto` 双向互操作（`tests/test_theme_pkg.py` 锁定）。

## 1. 首批包（PACKAGES 声明在脚本内）

| 包 | 版本 | deps | 源 | 导出面 |
|---|---|---|---|---|
| `pixi` | 8.23.0 | 无 | `src/theme-engine/vendor/pixi.js/8.23.0/rax-pixi.iife.js` 原样＋顶部 MIT 许可注释＋11 名导出 | Application, Container, Sprite, Graphics, Texture, CanvasSource, Shader, RendererType, Rectangle, Mesh, Geometry |
| `fx` | 1.0.0 | pixi | `src/theme-engine/` 的 runtime→motion→integration→renderers（→shaders 若存在）层＋index.js（层序沿用原 LAYER_ORDER） | raxCreateThemeFxRuntime, raxCreateShaderLayer, raxCreateSurfaceRegistry |
| `snowtale` | 1.0.0 | pixi, fx, snowtale.schema | `src/overlay/05-theme-external.js`（与 Core 共享的外部冲突探测）去注释前置＋`src/theme-pack/snowtale/*.js` 按文件名序（含宿主几何网关 `05a-host-gate.js`，只属于包） | pkg（§3.3） |
| `snowtale.schema` | 1.0.0 | 无 | node vm 执行 `src/theme-pack/snowtale/01-config.js` 取 `zuSnowSettingsSpec()`，键排序紧凑 JSON | schema |
| `fixture.rain`（仅测试） | 1.0.0 | pixi, fx | `tests/fixtures/theme-pkg/fixture-rain/*.js` | pkg |

包工厂格式（§3.1）：单文件 `(function (__raxRequire, __raxExports) { "use strict"; … })` 表达式，
头部 `/* raxbox-theme-pkg <id>@<version> */`；依赖只经 `__raxRequire("<id>@<version>")` 取冻结导出。
源码缺失的包记入 `build-map.json` 的 `skipped` 并打印 `SKIP`，不阻塞其余包。
`fixture.*` 包/主题默认不进发布清单（`catalog --include-fixtures` 显式打开）。

`build --version <pkgId>=<主.次.修>` 可对单个包做版本前移（主题版本跟随入口包），
用于 T17/T27「只改雪场景、Pixi 不重下」的演练与真实发版。主题入口包的版本只在
`90-entry.js` 的一行 `var PKG_VERSION = "x.y.z";` 里声明（`pkg.version` 与 `activate` 的
`boot.version` 校验共用它）；构建时这一行被改写为本次构建版本，所以前移版本不必手改源码。
声明缺失或多于一处时构建失败（`entry_version_mismatch`），不产出会自拒的包。

`--no-backfill` 让 `build` 只读：跳过对 `src/overlay/05-theme-catalog.js` 与 `src/theme-contract.cjs`
里 `bytes` 的回填。对着真实仓库做只读构建（测试、发布演练）时一律带上它——工作树是否与构建结果
同步由 `tests/test_theme_pkg.py` 显式断言，不再由测试悄悄改写工作树。正常构建链不带它。
## 2. 子命令速查

```
python3 -B scripts/theme_pkg.py build --root . --out dist/theme [--compression br|gzip] [--version id=v]... [--no-backfill]
python3 -B scripts/theme_pkg.py catalog --root . --build-dir dist/theme --sequence N [--channel stable] --out catalog.json [--now <iso>]
python3 -B scripts/theme_pkg.py keygen --out <仓库外目录>
python3 -B scripts/theme_pkg.py sign --catalog catalog.json --key key.pem --key-id <id> --out stable.json
python3 -B scripts/theme_pkg.py verify --envelope stable.json --trust theme-trust.cjs [--now <iso>] [--state <dir>]
python3 -B scripts/theme_pkg.py dry-run --release-dir <dir> --trust theme-trust.cjs [--state <dir>] [--now <iso>] [--envelope stable.json]
python3 -B scripts/theme_pkg.py resident --root . --out dist/theme/resident.json
python3 -B scripts/theme_pkg.py check --root . [--build-dir dist/theme]
python3 -B scripts/theme_pkg.py release-inputs --root .          # release_tool.py preflight 调用
python3 -B scripts/theme_pkg.py dev-trust --out <仓库外路径> --key-id <id> --public-key <base64 SPKI> --catalog-url <url> --objects-url <url>
python3 -B scripts/theme_pkg.py rebuild-pixi-iife                # 授权环境显式重建 vendor（esbuild 0.28.2）
```

退出码：`0` 通过；`1` 校验拒绝（bad_signature／unknown_key／catalog_invalid／version_conflict／
expired_catalog／replayed_catalog／integrity_failed／too_large…）；`2` 用法或 IO 错误。
`catalog` 只消费 `build` 产物（build-map＋objects）；`verify`／`dry-run` 接受信封后把
`<sequence>.env` 原子落盘 `--state` 目录（模拟客户端接受状态），同序号同字节为幂等「已是最新」。

`check` 四节＋overlay 映射（开发期与 `check_all.py --quick` 只调它。仓库内信任文件自 2026-12-17 起是生产值，
`release-inputs` 在真仓库上必须绿；它红说明信任根或发布输入出了问题）：

- `vendor:` SHA256SUMS 钉值核对（本树无 vendor 时 SKIP，pixi 由工具 checkout 回退）；
- `deterministic:` 两次完整构建 build-map 与对象摘要逐字节相同；
- `build-map:` `dist/theme/build-map.json` 与重新构建一致；
- `main-package:` 无 `theme-engine.js`（根与 plugins 副本）；`overlay.js`／`inject-main.cjs`／
  `domain-theme.cjs`／`theme-store.cjs`／`theme-contract.cjs`／`theme-json.cjs`／`theme-trust.cjs`
  不含 `RaxPixi=(()=>`、`raxCreateSnowTaleScene`、`zuSnowCreateSimulation`、`raxCreateThemeFxRuntime`；
- `overlay-map:` `src/theme-engine/**`、`src/theme-pack/**` 无任何文件以名字或字节进入 overlay 分片集合。

`release-inputs` ＝ `check` ＋信任根严格性：根目录与 `plugins/zcode-token-usage-statusbar/` 两份
`theme-trust.cjs` 内容必须一致；不得 `placeholder: true`／`test: true`；`keyId`／`publicKey` 非空且
公钥是合法 SPKI，`keyId` 必须等于公钥的派生指纹（`keygen` 打印的 `suggestedKeyId`；对不上在发布期就拦，
否则要到首次下载才报 `unknown_key`）；所有源 URL 必须 https 且主机名非占位词（`<…>`、`YOUR_`、`*.invalid`；
URL 路径里的 `<assetName>`／`<channel>` 占位符按设计保留）。另扫描两份 `plugin.json` 的
`packageLayout.files`：列出 `theme-engine.js`、文件内容含引擎标记子串即拒绝。

## 3. 样板命令序列（keygen → build → catalog → sign → dev-trust → verify → dry-run）

演练序列：用一次性密钥，私钥只放仓库外临时目录（示例 `$WORK`），用后删除；生产密钥的保管见 §4.1。

```sh
WORK=$(mktemp -d) && cd "$WORK"
T=/path/to/repo/scripts/theme_pkg.py

# 1) 密钥（一次）：0600 私钥 + 打印公钥与建议 keyId
OUT=$(python3 -B "$T" keygen --out "$WORK")
PUB=$(echo "$OUT" | grep 'publicKey: ' | cut -d' ' -f2)
KID=$(echo "$OUT" | grep 'suggestedKeyId: ' | cut -d' ' -f2)

# 2) 构建对象（dist/theme/ 不进主包、不进 ZIP，默认被 .gitignore 忽略）
python3 -B "$T" build --root /path/to/repo --out "$WORK/dist"

# 3) 清单原始字节（只用 build 产物；sequence 单调递增）
python3 -B "$T" catalog --root /path/to/repo --build-dir "$WORK/dist" \
  --sequence 7 --out "$WORK/catalog.json"

# 4) 签名信封（签的是清单原始字节，不重序列化）
python3 -B "$T" sign --catalog "$WORK/catalog.json" --key "$WORK/theme-release-key.pem" \
  --key-id "$KID" --out "$WORK/stable.json"

# 5) 开发信任文件（隔离实例实测：https://127.0.0.1:8443/<assetName> 原样保留占位符）
python3 -B "$T" dev-trust --out "$WORK/dev-trust.cjs" --key-id "$KID" --public-key "$PUB" \
  --catalog-url "https://127.0.0.1:8443/stable.json" \
  --objects-url "https://127.0.0.1:8443/<assetName>"

# 6) 客户端视角校验（接受后信封落盘 state）
mkdir -p "$WORK/release/objects" && cp "$WORK/stable.json" "$WORK/release/" \
  && cp "$WORK/dist/objects/"* "$WORK/release/objects/"
python3 -B "$T" verify --envelope "$WORK/stable.json" --trust "$WORK/dev-trust.cjs" --state "$WORK/state"

# 7) 发布演练（模拟客户端逐对象核对＋打印 gh 命令清单，但不执行）
python3 -B "$T" dry-run --release-dir "$WORK/release" --trust "$WORK/dev-trust.cjs" --state "$WORK/state"
```

## 4. 发布标签策略

滚动发布两个标签，均不匹配插件更新器的 `vX.Y.Z` 模式（T32）：

- `themes-objects`：资产名＝`<rawSha256>.<br|gz>`，内容寻址不可变；先发布、逐源回读校验；
- `themes-catalog`：资产 `stable.json`（信封）；对象回读校验通过后再发布。

真实发布用 `release_tool.py preflight`（内部调 `release-inputs`）把关：占位／测试信任根、
非 https 源、主包引擎残留任一存在即拒绝。仓库内信任根自 2026-12-17 起是生产值（§4.1），真仓库上这一步必须绿。

### 4.1 生产密钥与信任根

- 信任根 `theme-trust.cjs`：根目录正本，`python3 -B sync_plugin.py` 同步到 `plugins/zcode-token-usage-statusbar/`，
  两份字节必须一致。`keyId`／`publicKey` 是发布密钥对的公钥部分，可以公开。`sources` 指向本仓库 GitHub Release 的
  两个滚动标签；`redirectHosts` 是 Release 资产 302 的落点 `release-assets.githubusercontent.com`
  （2026-12-17 对已发的 Release 资产实测；与 `plugin-release.cjs` 的 `downloadHosts` 是同一组主机），
  `objects.githubusercontent.com` 一并放行以兼容旧式跳转。GitCode 镜像未启用（资产直链格式未核实）。
- 私钥：发布负责人用 `keygen --out <仓库外目录>` 一次性生成，长期保管在本机仓库外目录（0600），
  **不得**进仓库、日志、证据目录、主包或 CI Secret（自动签名未配置）。私钥丢失或泄露＝作废该 `keyId`，走下面的换钥流程。
- 签名：`sign --catalog catalog.json --key <私钥路径> --key-id <信任根里的 keyId> --out stable.json`；
  `--key-id` 与信任根不一致时客户端报 `unknown_key`，清单整份拒绝。
- 换钥：新 `keygen` → 改两份 `theme-trust.cjs` → 随主插件发版。信任根是冷文件，用户完全重启 ZCode 后才用新根；
  旧信任根的客户端验不了新密钥签的清单，所以换钥后先让带新信任根的插件版本铺开，过渡期继续用旧钥签清单。
- 改信任根要过四桶预算：`theme-trust.cjs` 整个文件计 assets 桶（§5），当前 589 B，四桶合计 136,942 B／137,000 B。

### 4.2 发布顺序

1. `build --root .` → `catalog --sequence <N>`（高于客户端已接受的最高序号）→ `sign`；
2. 先发 `themes-objects`：上传全部 `<rawSha256>.<br|gz>`，逐个回读核对摘要（资产名内容寻址，重复上传无害）；
3. `dry-run --release-dir <dir> --trust theme-trust.cjs` 在本地按客户端口径过一遍，它打印的 `gh release …` 命令就是发布清单；
4. 对象回读校验通过后再发 `themes-catalog`：`stable.json` 是同名覆盖（`--clobber`）；
5. 最后才发主插件。顺序反了会出现「插件已到、清单 404」的窗口：面板拉清单得到 `not_found`（网络类错误，可重试），已安装主题不受影响。

## 5. resident 体积口径（§14）

`resident --root . --out resident.json` 产出精确四键 `{"assets","overlay","store","ui"}`，预算 137000 B；
旁写 `resident.json.log` 记录交叉验证与注记：

- overlay：`src/overlay/05-theme-*.js`（缩略图除外）逐分片去注释后 UTF-8 字节求和；用
  `build_overlay.assemble_bytes` 带／不带 `exclude_prefixes=("05-theme",)` 的字节差交叉验证，误差入日志；
- store：`theme-store.cjs`、`theme-contract.cjs`、`theme-json.cjs`、`theme-store-worker.py` 文件字节（运行目录副本；`domain-theme.cjs` 同为由 `src/domain-theme.cjs` 去注释生成的运行副本，计 assets 桶）；
- assets：`domain-theme.cjs`、`theme-trust.cjs` 文件字节；
- ui：`05-theme-thumbnail.js` 去注释字节＋`06-instance-dom-and-styles.js` 中
  `/* zu-theme-css-begin */ … /* zu-theme-css-end */` 之间字节＋跨分片接线行（非主题分片里以
  `/* zu-theme-wire */` 收尾的行，去注释后字节）；主进程接线只在日志里留痕（相对基线净减，不另计）。

## 6. 与其他模块的集成点

- `src/overlay/05-theme-catalog.js`：`build` 把主题闭包的 raw/compressed 总和回填进 `bytes: { raw, compressed }`
  （文件不存在时跳过并提示；主进程 `theme-contract.cjs` 导出的 `catalog()` 须与之深相等）。
- `theme-trust.cjs`：本工具只读（verify/release-inputs）；生成用 `dev-trust`（仅仓库外）。
- `sync_plugin.py` 构建器清单需把 `build_theme_engine.py` 换成 `theme_pkg.py check`（§13.2，登记代理）。
- 包内源码来自 `src/theme-engine/`（fx）与 `src/theme-pack/snowtale/`＋`src/overlay/05-theme-external.js`
  （snowtale）；这些目录由主题域代理维护，本工具不改动它们。

## 7. 测试与已知边界

定向测试：`python3 -B -m unittest tests.test_theme_pkg`（Ed25519 与 Node 互操作、§4.4 全部
校验规则、T27 两版本演练、resident 四桶、release-inputs/dev-trust 拒绝项、真实 pixi 体积记录）。

边界：build 期的 vm 校验是「求值＝工厂函数＋沙箱零泄漏」，不执行包体（Pixi 初始化需要浏览器
全局，真实包体执行级校验由夹具包在测试里完成，见 `tests/fixtures/theme-pkg/`）。
真实 pixi 包体积（IIFE 904,217 B）：Brotli 202,142 B、gzip 255,360 B——Brotli 显著更优，
故 pixi 及默认压缩取 `br`（记录见 `dist/theme/sizes.json`，不入库）。
